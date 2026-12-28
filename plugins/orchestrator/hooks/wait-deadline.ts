// hooks/wait-deadline.ts
// The deadline of a launched session's wait. Its `status: waiting` or `blocked` line carries one (stop-gate.ts
// waitDeadline, refused without by guards.ts); a turn with no status line that ends on background work still running is a
// wait too, written here with a default deadline: the latest timeout of the commands still running, else two hours. Past
// the deadline with no turn since, the module brings the wait to the session's orchestrator. Every session's turn end
// also leaves in its shown file what it waits on and until when (`awaits`), which the pane draws while nobody works.
import { hostStopOf, waitPatch } from './relay.ts'
import { hostTasks, instantOf, waitDeadline } from './stop-gate.ts'
import { reportStatus } from '../core/method.ts'
import { fieldsOf, messageOf, type Host, type On } from './host.ts'
import { logLine } from './module-io.ts'
import { roleOf } from './session-name.ts'
import { orchestratorOn, parseWaitRecord, publishShown, selfOf, stopAtTail, storeOf, waitKey, writeWait, type Awaits, type WaitRecord } from './supervision.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock'>

const BACKGROUND_WAIT_MS = 2 * 60 * 60 * 1000
// The first try again of a passed deadline that could not be delivered, then twice as long each time.
const RETRY_MS = 60_000
// The host cuts a task's command past this many characters: two commands are told apart on what both keep.
const COMMAND_KEPT = 1000
const WAKES_SHOWN = 200

type Memory = {
  /** The latest main turn to start: an earlier one's end, run after it, notes nothing it waited on. */
  turn: unknown
  /** When each background command's own timeout ends, by its command: the host's task list carries no timeout. */
  timeouts: Map<string, number>
  /** The work the host listed in flight at the last stop. */
  inFlight: readonly string[]
  /** The same work, each by its description: what the pane shows. */
  shown: readonly string[]
  /** The timer that still counts: a later turn or arming drops it. */
  armed: object | null
}

const keyOf = (command: string): string => command.trim().slice(0, COMMAND_KEPT)

async function readWait($: Held, sessionId: string): Promise<WaitRecord | null> {
  return parseWaitRecord(String(await $.fs.read(`${await storeOf($)}/${waitKey(sessionId)}`).catch(() => '')))
}

// The deadline of the wait on a status line the session carries; undefined when it carries none, or its passing was sent.
function deadlineOf(wait: WaitRecord | null): number | undefined {
  if (wait?.waiting !== 'waiting' && wait?.waiting !== 'blocked') return undefined
  return wait.overdue_sent === wait.blocks ? undefined : waitDeadline(wait.blocks ?? '')
}

// The wait noted as sent, in the store: a reloaded or resumed session sends it no second time. A note that fails is a log
// line, never a second send from this timer.
async function noteSent($: Held, sessionId: string, blocks: string | null): Promise<void> {
  try {
    const wait = await readWait($, sessionId)
    if (wait) await writeWait($, sessionId, { ...wait, overdue_sent: blocks })
  } catch (err) {
    await logLine($, 'wait-deadline', `the sent deadline not noted: ${messageOf(err)}`)
  }
}

// The latest instant the timeouts of the commands still running end at; null when none says one.
function latestEnd(memory: Memory, now: number): number | null {
  const ends = memory.inFlight.map(task => memory.timeouts.get(keyOf(task)) ?? 0).filter(end => end > now)
  return ends.length > 0 ? Math.max(...ends) : null
}

const UNTIL_TAIL = /\s*[—–;]\s*until\s+\S+$/i

// What ended a turn that no answer did: the host's own line on the transcript, else the text of the end. Null for an answer.
async function failureOf($: Held, sessionId: string, reason: unknown, answer: string): Promise<string | null> {
  if (reason !== 'error') return null
  const stop = await stopAtTail($, sessionId).catch(() => null) ?? hostStopOf(answer)
  return stop?.text ?? 'an API error'
}

// What a turn that ended waits on: what made it fail, its status line's own words and deadline, else the work still running.
function awaitsOf(memory: Memory, answer: string, now: number, failure: string | null): Awaits {
  const since = new Date(now).toISOString()
  // Nothing resumes it: without this line an orchestrator logged out was said to wait on nothing (2026-12-28).
  if (failure !== null) return { since, on: `its last turn failed: ${failure}`.replace(/\s+/g, ' ').slice(0, WAKES_SHOWN), until: null }
  const status = reportStatus(answer)
  if (status !== null && status.status !== 'done') {
    const until = waitDeadline(status.reason)
    return { since, on: `${status.status} — ${status.reason.replace(UNTIL_TAIL, '')}`, until: until === undefined ? null : instantOf(until) }
  }
  if (memory.shown.length === 0) return { since, on: null, until: null }
  const end = latestEnd(memory, now)
  return { since, on: memory.shown.join(', ').replace(/\s+/g, ' ').slice(0, WAKES_SHOWN), until: end === null ? null : instantOf(end) }
}

// A launched session's turn with no status line, its work still running: that wait written with its default deadline.
async function writeBackgroundWait($: Held, memory: Memory, now: number): Promise<void> {
  const sessionId = await $.session.id()
  const { name, pid } = await selfOf($, sessionId)
  if (roleOf(name) !== 'worker') return
  const until = instantOf(latestEnd(memory, now) ?? now + BACKGROUND_WAIT_MS)
  const running = memory.inFlight.join(', ').replace(/\s+/g, ' ').slice(0, WAKES_SHOWN)
  const before = await readWait($, sessionId)
  const patch = waitPatch(before, { kind: 'waiting', blocks: `background work — wakes: ${running} — until ${until}`, question: '' }, new Date(now).toISOString())
  await writeWait($, sessionId, { ...before, relayed: before?.relayed ?? null, ...patch, name, pid })
}

// The wait past its deadline, sent to the session's orchestrator; false when it could not be and a later try may.
async function bring($: Held): Promise<boolean> {
  const sessionId = await $.session.id()
  const wait = await readWait($, sessionId)
  if (deadlineOf(wait) === undefined) return true
  const { name, tty } = await selfOf($, sessionId)
  const to = name === null ? null : await orchestratorOn($, tty, name, 'deadline')
  const text = `[module] ${name} is past its wait's deadline — status: ${wait?.waiting} — ${wait?.blocks}\nreply with SendMessage to: ${name}`
  const sent = to === null ? null : await $.session.send({ to, text })
  if (sent?.isDelivered) await noteSent($, sessionId, wait?.blocks ?? null)
  else await logLine($, 'wait-deadline', `${name ?? sessionId}: its passed deadline was not delivered: ${sent?.reason ?? 'no orchestrator found'}`)
  return sent?.isDelivered === true
}

function countDown($: Held, memory: Memory, delay: number, retry: number = RETRY_MS): void {
  const mine = {}
  memory.armed = mine
  $.clock.after(delay, async () => {
    if (memory.armed !== mine) return
    let brought = false
    try {
      brought = await bring($)
    } catch (err) {
      await logLine($, 'wait-deadline', messageOf(err))
    }
    if (!brought && memory.armed === mine) countDown($, memory, retry, retry * 2)
  })
}

// Armed from the wait file, at a turn's end and at a start: a reloaded or resumed session sees no turn end of its own.
async function arm($: Held, memory: Memory): Promise<void> {
  const until = deadlineOf(await readWait($, await $.session.id()))
  if (until !== undefined) countDown($, memory, Math.max(0, until - Date.now()))
}

export function register(on: On<Held>): void {
  const memory: Memory = { turn: null, timeouts: new Map(), inFlight: [], shown: [], armed: null }

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e['run_in_background'] === true && typeof e['timeout'] === 'number') memory.timeouts.set(keyOf(String(e['command'] ?? '')), Date.now() + e['timeout'])
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'wait-deadline', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('classic.Stop', {}, async ($, e, next) => {
    memory.inFlight = hostTasks(e.background_tasks, e.session_crons) ?? []
    memory.shown = hostTasks(e.background_tasks, e.session_crons, 'description') ?? []
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'wait-deadline', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) {
      memory.turn = fieldsOf(e)?.['turnId'] ?? null
      memory.armed = null
      // The session works again: it waits on nothing.
      try {
        await publishShown($, await $.session.id(), shown => (shown.awaits ? { awaits: null } : null))
      } catch (err) {
        await logLine($, 'wait-deadline', `what it waited on is not cleared: ${messageOf(err)}`)
      }
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'wait-deadline', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('session.start', {}, async ($, e, next) => {
    try {
      await arm($, memory)
    } catch (err) {
      await logLine($, 'wait-deadline', `not armed: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'wait-deadline', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    // Every end leaves the session at rest, an interrupted one too.
    if (!e.agentId) {
      try {
        const sessionId = await $.session.id()
        const answer = String(e.answer ?? '')
        const awaits = awaitsOf(memory, answer, Date.now(), await failureOf($, sessionId, e.reason, answer))
        await publishShown($, sessionId, () => (memory.turn === null || memory.turn === e.turnId ? { awaits } : null))
      } catch (err) {
        await logLine($, 'wait-deadline', `what it waits on is not noted: ${messageOf(err)}`)
      }
    }
    if (!e.agentId && e.reason !== 'aborted' && e.isAborted !== true) {
      try {
        const answer = String(e.answer ?? '')
        const silent = (e.reason ?? 'answer') === 'answer' && reportStatus(answer) === null && hostStopOf(answer) === null
        if (silent && memory.inFlight.length > 0) await writeBackgroundWait($, memory, Date.now())
        await arm($, memory)
      } catch (err) {
        await logLine($, 'wait-deadline', `not armed: ${messageOf(err)}`)
      }
      memory.inFlight = []
      memory.shown = []
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'wait-deadline', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
