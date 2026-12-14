// hooks/resume.ts
// A keeper's turn dead on the connection: the machine slept mid-response, or woke before its network.
// What was served into it (a to-do due, a watch's finding, a message) is counted told, and nothing else
// starts the session again: the module takes it up, RESUME_AFTER_MS after the dead turn, further apart
// while turns keep dying, one relaunch pending at most, until a turn ends otherwise. The failure is the
// host's own class of it, never its words. An agent's dead turn is its orchestrator's to take up (the
// stop the relay reports). A session stopped on his order, and the successor of a succession he holds,
// are sent nothing, both read when the relaunch is due.
import { CHILD_CWD, logLine, writeAtomic } from './module-io.ts'
import { resumeKey, storeOf } from './supervision.ts'
import { standingDown } from './succession-standing.ts'
import { whoAmI } from './todo.ts'
import { DECLARATIONS, type Declarations } from './wait.ts'
import { messageOf, type Host, type On } from './host.ts'

type Held = Parameters<typeof whoAmI>[0] & Host<'prompt' | 'clock'>

/** The wait before each relaunch of dead turns in a row; the last one holds for every one after. */
export const RESUME_AFTER_MS = [60_000, 120_000, 300_000] as const

export const RESUME_TEXT = '[module] Your last turn died on an API error: the machine slept, or the network was away. Take your work up again now: '
  + 'serve what was due and what you were told meanwhile, and read again the sessions you follow.'

// The relaunches of one session: the one pending, the relaunches armed since a turn last ended
// otherwise, the turns started, which tells a dead turn another one has followed already, and the
// session's declared waits, a stop on his order among them, and whether the store keeps a relaunch owed.
type Memory = { pending: object | null; armed: number; turns: number; declarations: Declarations; kept: boolean }

// The relaunch owed, kept in the store: the instant it is due and the relaunches armed so far. A reload of the module drops
// its timer and its memory; the session's start reads this and arms the relaunch again.
async function keep($: Held, memory: Memory, sessionId: string, due: number, armed: number): Promise<void> {
  memory.kept = true
  try {
    await writeAtomic($, `${await storeOf($)}/${resumeKey(sessionId)}`, `${JSON.stringify({ due, armed })}\n`)
  } catch (err) {
    await logLine($, 'resume', `the relaunch owed is not kept: ${messageOf(err)}`)
  }
}

// The file of a relaunch removed; a removal that fails is said, the file then stays for the next start to judge.
async function forget($: Held, sessionId: string): Promise<void> {
  try {
    const done = await $.process.run(['rm', '-f', `${await storeOf($)}/${resumeKey(sessionId)}`], { timeoutMs: 5000, cwd: CHILD_CWD })
    if (done.exitCode !== 0) await logLine($, 'resume', `the relaunch owed is not cleared: rm exited ${done.exitCode}`)
  } catch (err) {
    await logLine($, 'resume', `the relaunch owed is not cleared: ${messageOf(err)}`)
  }
}

// Nothing is owed any more: the turn that started or ended, the relaunch sent or refused.
async function settled($: Held, memory: Memory): Promise<void> {
  if (!memory.kept) return
  memory.kept = false
  try {
    await forget($, await $.session.id())
  } catch (err) {
    await logLine($, 'resume', `the relaunch owed is not cleared: ${messageOf(err)}`)
  }
}

// What the store keeps of a relaunch owed, or null.
function owedOf(text: string): { due: number; armed: number } | null {
  try {
    const read: unknown = JSON.parse(text)
    if (typeof read !== 'object' || read === null) return null
    const { due, armed } = read as { due?: unknown; armed?: unknown }
    return typeof due === 'number' && Number.isFinite(due) && typeof armed === 'number' && Number.isInteger(armed) && armed > 0 ? { due, armed } : null
  } catch {
    return null
  }
}

// One relaunch armed when none is: a timer no longer the one pending sends nothing. `owed`: the one a reload found kept.
async function arm($: Held, memory: Memory, sessionId: string, name: string, owed?: { due: number; armed: number }): Promise<void> {
  if (memory.pending !== null) return
  const mine = {}
  memory.pending = mine
  if (owed) memory.armed = owed.armed
  const wait = owed ? Math.max(0, owed.due - Date.now()) : RESUME_AFTER_MS[Math.min(memory.armed++, RESUME_AFTER_MS.length - 1)]!
  await keep($, memory, sessionId, owed ? owed.due : Date.now() + wait, memory.armed)
  $.clock.after(wait, async () => {
    if (memory.pending !== mine) return
    memory.pending = null
    try {
      if (await $.session.id() !== sessionId) return
      // The successor of a succession he holds rests, and a stop on his order ends on his word alone.
      const held = await standingDown($, sessionId, async () => name)
      if (held || memory.declarations.standing()?.kind === 'stopped') {
        await logLine($, 'resume', `session ${sessionId} not relaunched: ${held ? 'its succession is held' : 'it stopped on his order'}`)
        await settled($, memory)
        return
      }
      const taken: unknown = await $.prompt.submit({ text: RESUME_TEXT })
      if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the relaunch: ${String(taken.drop)}`)
      await settled($, memory)
      await logLine($, 'resume', `session ${sessionId} relaunched`)
    } catch (err) {
      await logLine($, 'resume', messageOf(err))
      await arm($, memory, sessionId, name)
    }
  })
  await logLine($, 'resume', `session ${sessionId}: a turn died on the connection, relaunched in ${wait / 1000} s`)
}

export function register(on: On<Held>, declarations: Declarations = DECLARATIONS): void {
  const memory: Memory = { pending: null, armed: 0, turns: 0, declarations, kept: false }

  on('classic.StopFailure', {}, async ($, e, next) => {
    try {
      if (!e.agent_id && e.error === 'server_error') {
        const turns = memory.turns
        const sessionId = await $.session.id()
        const me = await whoAmI($)
        if (me !== null && turns === memory.turns) await arm($, memory, sessionId, me.name)
      }
    } catch (err) {
      await logLine($, 'resume', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resume', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A turn runs: its own end says whether a relaunch is owed.
  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) {
      memory.pending = null
      memory.turns++
      await settled($, memory)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resume', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId && e.reason !== 'error') {
      memory.pending = null
      memory.armed = 0
      await settled($, memory)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resume', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A reload empties the module's memory and drops its timer, and the host's session start fires at one: the relaunch
  // still owed, kept in the store, is armed again.
  on('session.start', {}, async ($, e, next) => {
    try {
      const sessionId = await $.session.id()
      const text = String(await $.fs.read(`${await storeOf($)}/${resumeKey(sessionId)}`).catch(() => ''))
      if (text === '') return next(e)
      const owed = owedOf(text)
      // A relaunch that missed its time by more than the shortest wait was answered, or belongs to a session since gone:
      // it is no longer owed, and the start of a resumed session is not met with a prompt about a turn long past.
      const stale = owed !== null && owed.due + RESUME_AFTER_MS[0] < Date.now()
      const me = owed === null || stale ? null : await whoAmI($)
      if (owed !== null && !stale && me !== null) await arm($, memory, sessionId, me.name, owed)
      else {
        await logLine($, 'resume', `session ${sessionId}: the relaunch kept is dropped: ${owed === null ? 'unreadable' : stale ? 'past its time' : 'the session has no name'}`)
        await forget($, sessionId)
      }
    } catch (err) {
      await logLine($, 'resume', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resume', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
