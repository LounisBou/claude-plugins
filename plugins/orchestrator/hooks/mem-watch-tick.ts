// hooks/mem-watch-tick.ts
// The memory watch's reading in each orchestrator's and the coordinator's session (mem-watch.ts says what it reads):
// every minute, one short line in the module's log per machine, and, on one rule for the coordinator's line and the
// operator's push (`decide`), a rise said at its first reading, a fall only once it has held three readings, and a
// state said again no sooner than 30 minutes. The push says a state again while it holds, the line only a change. The
// push goes first, by whichever session of the machine reads first, and is given back when the host did not send it;
// the line, the coordinator's alone, is submitted without waiting on the session to be idle; but a refusal, it is kept
// for its next prompt when the session has been at rest past its cache.
// At each reading over a limit, said or not, the growing orphans of a session's working directory and its steady ones
// past their age are ended (`endOrphans`): one line in the module's log each, and a clause in the line and the push
// that reading sends.
import { roleOf } from '../core/names.ts'
import { withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { fieldsOf, messageOf, type Host, type On } from './host.ts'
import {
  culpritsOf, culpritsText, endedText, endOrphans, figuresOf, gib, limitsOf, pushText, readProcs, readReading, REFUSED_FILE, stateOf, steadyOf, targetsText,
  type Ended, type Probe, type Proc, type State, type Target,
} from './mem-watch.ts'
import { CHILD_CWD, configDir, logLine, moduleDir, storeIo, writeAtomic } from './module-io.ts'
import { atRestPastCache, sessionKey, sessionNameOf } from './supervision.ts'

/** About a minute; not 60 s exactly, the period of the module's other timers, which their tests pick by it. */
export const MEM_TICK_MS = 59_000
/** A state is said again no sooner than this: each line wakes the coordinator, and each push rings the phone. */
export const MEM_REPEAT_MS = 30 * 60_000
/** A fall (refusal to alert, anything to calm) is said only once it has held this many readings. */
export const MEM_HOLD_READINGS = 3
const STATE_FILE = 'mem-watch.json'
const RANK: Record<State, number> = { calm: 0, alert: 1, refuse: 2 }
/** What the log and the line call an orphan the watch designates. */
const kindOf = (one: Target): string => (one.steady ? 'steady' : 'growing')

/*
 * What was said: the state, when, the lower state readings fall to and how many in a row (`pending`, `below`), the
 * state last said (`last`), and when each state was last said.
 */
export type Told = { state: State; at: number; below: number; pending: State | null; last: State; said: Partial<Record<State, number>> }
export const NOTHING_TOLD: Told = { state: 'calm', at: 0, below: 0, pending: null, last: 'calm', said: {} }

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool'>
type Machine = { push: Told; loggedAt: number; refusedSeen: string }
/** `lines`: how many lines this session submitted, so a drop answered late knows whether a later line was said. */
export type Memory = { armed: { sessionId: string } | null; told: Told; before: Map<number, Proc> | null; lines: number; coordinator: boolean }

/*
 * What is said of a reading in `seen`: a rise above the state last said at once, a fall once three readings of the
 * lower state held, and a state already said no sooner than 30 minutes after. `repeats`: a state that holds is said again;
 * without it, only a change the 30 minutes held back, once they are over.
 */
export function decide(told: Told, seen: State, now: number, repeats = true): { told: Told; say: boolean } {
  const due = (state: State) => now - (told.said[state] ?? -Infinity) >= MEM_REPEAT_MS
  const to = (say: boolean): { told: Told; say: boolean } => ({
    told: { state: seen, at: now, below: 0, pending: null, last: say ? seen : told.last, said: say ? { ...told.said, [seen]: now } : told.said }, say,
  })
  if (RANK[seen] > RANK[told.state]) return to(RANK[seen] > RANK[told.last] || due(seen))
  if (RANK[seen] < RANK[told.state]) {
    const below = told.pending === seen ? told.below + 1 : 1
    return below < MEM_HOLD_READINGS ? { told: { ...told, below, pending: seen }, say: false } : to(due(seen))
  }
  const again = due(seen) && (repeats ? seen !== 'calm' : seen !== told.last)
  return { told: again ? { ...told, at: now, below: 0, pending: null, last: seen, said: { ...told.said, [seen]: now } } : { ...told, below: 0, pending: null }, say: again }
}

function toldOf(value: unknown): Told {
  const fields = fieldsOf(value)
  const state = fields?.['state']
  return state === 'calm' || state === 'alert' || state === 'refuse'
    ? {
      ...NOTHING_TOLD, state, at: Number(fields?.['at']) || 0, below: Number(fields?.['below']) || 0,
      pending: ['calm', 'alert', 'refuse'].includes(String(fields?.['pending'])) ? fields?.['pending'] as State : null,
      last: ['calm', 'alert', 'refuse'].includes(String(fields?.['last'])) ? fields?.['last'] as State : state,
      said: (fieldsOf(fields?.['said']) ?? {}) as Told['said'],
    }
    : NOTHING_TOLD
}

async function readMachineFile($: Held, path: string): Promise<Machine> {
  try {
    const fields = fieldsOf(JSON.parse(String(await $.fs.read(path))))
    return { push: toldOf(fields?.['push']), loggedAt: Number(fields?.['loggedAt']) || 0, refusedSeen: String(fields?.['refusedSeen'] ?? '') }
  } catch {
    return { push: NOTHING_TOLD, loggedAt: 0, refusedSeen: '' }
  }
}

// The line kept for the coordinator's next prompt, in a file so a reload of the module does not lose it, with the state
// it names; empty once said.
async function keptPath($: Held): Promise<string> {
  return `${await moduleDir($)}/store/mem-news/${sessionKey(await $.session.id())}`
}

async function readKept($: Held, path: string) {
  return fieldsOf(await $.fs.read(path).then(text => JSON.parse(String(text)) as unknown).catch(() => null))
}

function probeOf($: Held, config: string, machine: string): Probe {
  return {
    config, machine,
    run: argv => $.process.run(argv, { timeoutMs: 10_000, cwd: CHILD_CWD }).then(done => ({ code: done.exitCode, stdout: String(done.stdout) })),
    read: path => $.fs.read(path).then(text => String(text), () => null),
  }
}

// The line to this session, not awaited: the host takes a prompt once the session is idle. One the host drops or
// refuses, however late, puts back what was said before it while no later line was submitted, so the next reading
// says it again.
function submitLine($: Held, memory: Memory, previous: Told, text: string): void {
  memory.lines++
  const line = memory.lines
  void (async () => $.prompt.submit({ text }))()
    .then(taken => (taken && typeof taken === 'object' && 'drop' in taken && taken.drop ? `the host dropped it: ${String(taken.drop)}` : null), (err: unknown) => messageOf(err))
    .then(async failed => {
      if (failed === null) return
      const later = memory.lines !== line
      if (!later) memory.told = { ...memory.told, state: previous.state, below: 0, pending: null, last: previous.last, said: previous.said }
      await logLine($, 'mem-watch', `line not submitted${later ? ', a later line was' : ', said again at the next reading'}: ${failed}`)
    })
    .catch(() => undefined)
}

/*
 * One reading of this session's: the minute's log line, the growing orphans of a session's directory ended while not
 * calm, the operator's push when the machine's is due, the coordinator's own line when its state changed.
 */
export async function memTick($: Held, memory: Memory, now: number = Date.now()): Promise<void> {
  const host = await $.process.run(['hostname', '-s'], { timeoutMs: 5_000, cwd: CHILD_CWD }).catch(() => null)
  const probe = probeOf($, await configDir($), String(host?.stdout ?? '').trim() || 'this machine')
  const reading = await readReading(probe)
  const dir = await moduleDir($)
  const path = `${dir}/${STATE_FILE}`
  if (reading === null) {
    await logLine($, 'mem-watch', `no reading: \`${['sysctl', '-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage', 'hw.memsize'].join(' ')}\` failed or was not whole`)
    return
  }
  const env = {
    ORCHESTRATOR_MEMWATCH_ALERT_LEVEL: await $.env.get('ORCHESTRATOR_MEMWATCH_ALERT_LEVEL'),
    ORCHESTRATOR_MEMWATCH_REFUSE_LEVEL: await $.env.get('ORCHESTRATOR_MEMWATCH_REFUSE_LEVEL'),
    ORCHESTRATOR_MEMWATCH_ALERT_SWAP_GIB: await $.env.get('ORCHESTRATOR_MEMWATCH_ALERT_SWAP_GIB'),
    ORCHESTRATOR_MEMWATCH_REFUSE_SWAP_GIB: await $.env.get('ORCHESTRATOR_MEMWATCH_REFUSE_SWAP_GIB'),
  }
  const limits = limitsOf(env, reading.memBytes)
  const state = stateOf(reading, limits)
  // The processes are read only while not calm; what grew is measured against the reading before, from the second on.
  const before = memory.before
  const procs = state === 'calm' ? [] : await readProcs(probe)
  memory.before = state === 'calm' ? null : new Map(procs.map(proc => [proc.pid, proc]))
  const refused = String(await $.fs.read(`${dir}/${REFUSED_FILE}`).catch(() => '')).trim().split('\n').pop() ?? ''
  const io = storeIo($)
  // The machine's file: one log line a minute, and the push claimed by the first session that reads it due.
  const machine = await withLockOver(io, path, async () => {
    const held = await readMachineFile($, path)
    const log = now - held.loggedAt >= MEM_TICK_MS - 5_000
    const pushed = decide(held.push, state, now)
    // A refusal is pushed, and tried again, while memory is not calm and for 30 minutes after it at most.
    const refusedAt = Date.parse(refused.split(' ')[0] ?? '')
    const newRefusal = refused !== '' && refused !== held.refusedSeen && state !== 'calm' && !(now - refusedAt >= MEM_REPEAT_MS)
    const push = pushed.say || newRefusal
    await writeAtomicOver(io, path, JSON.stringify({ push: pushed.told, loggedAt: log ? now : held.loggedAt, refusedSeen: refused }))
    return { log, push, newRefusal, held, claimed: pushed.told }
  })
  if (machine.log) await logLine($, 'mem-watch', `level ${reading.level} swap ${gib(reading.swapBytes)} ${state}`)
  const kept = await keptPath($)
  // A module just loaded has said nothing: it starts from the state of the line still kept, so what changed since is said.
  const previous = memory.told === NOTHING_TOLD ? toldOf(await readKept($, kept)) : memory.told
  const own = decide(previous, state, now, false)
  memory.told = own.told
  // Named at every reading over a limit, not only one that is said: what is ended does not wait on a line being due.
  const culprits = state === 'calm' ? null : await culpritsOf(procs, before, probe)
  const steady = culprits === null ? [] : await steadyOf(procs, culprits.growing, probe)
  const { ended, unsent } = culprits === null ? { ended: [], unsent: [] } : await endOrphans(culprits.growing, procs, (await $.env.get('HOME')) ?? '', ms => $.clock.sleep(ms), probe, steady)
  for (const one of ended) await logLine($, 'mem-watch', `${kindOf(one)} orphan of a session directory: ${endedText([one])}`)
  // In the log only: nothing was ended, so the line and the push say nothing of them.
  for (const kind of ['growing', 'steady']) {
    const these = unsent.filter(one => kindOf(one) === kind)
    if (these.length > 0) await logLine($, 'mem-watch', `${kind} orphan of a session directory, not signalled: the module's own process could not be read: ${targetsText(these)}`)
  }
  if (!own.say && !machine.push) return
  const head = state === 'calm' ? 'memory calm again' : state === 'alert' ? 'memory alert' : 'memory critical, spawns, resumes and rotations refused'
  if (machine.push) {
    const text = pushText(head, reading, limits, culprits?.biggest ?? [], probe.machine, machine.newRefusal ? 'spawn refused, ' : '', ended)
    let failed: string | null
    try {
      const answer = fieldsOf(await $.tool.call({ tool: 'PushNotification', message: text, status: 'proactive' }))
      const result = fieldsOf(answer?.['result'])
      failed = result?.['pushSent'] === true ? null : String(answer?.['deny'] ?? result?.['disabledReason'] ?? answer?.['text'] ?? 'no answer')
    } catch (err) {
      failed = messageOf(err)
    }
    if (failed === null) await logLine($, 'mem-watch', `pushed: ${text}`)
    else if (state === 'calm') await logLine($, 'mem-watch', `no push: ${failed}: ${text}`)
    else {
      // Given back while this claim is still the file's and memory is not calm: the next reading pushes again.
      await withLockOver(io, path, async () => {
        const current = await readMachineFile($, path)
        if (current.push.at !== machine.claimed.at || current.push.state !== machine.claimed.state) return
        await writeAtomicOver(io, path, JSON.stringify({ push: machine.held.push, loggedAt: current.loggedAt, refusedSeen: machine.held.refusedSeen }))
      })
      await logLine($, 'mem-watch', `no push, tried again at the next reading: ${failed}: ${text}`)
    }
  }
  if (!own.say) return
  const id = await $.session.id()
  const session = await sessionNameOf($, id) ?? id
  if (!memory.coordinator) return logLine($, 'mem-watch', `${state} not said to ${session}: not the coordinator`)
  const orphans = (kind: string, these: readonly Ended[]): string => (these.length === 0 ? '' : ` ${kind} orphans of a session directory: ${endedText(these)}.`)
  const line = `[module] ${probe.machine}: ${head}: ${figuresOf(reading, limits)}.${culprits === null ? '' : ` ${culpritsText(culprits)}.`}`
    + `${orphans('Growing', ended.filter(one => !one.steady))}${orphans('Steady', ended.filter(one => one.steady))}`
  // A later state replaces the one kept: the state it names no longer holds.
  // A refusal wakes a coordinator at rest too: no orchestrator is told, and a test a live worker runs is stopped by nobody else.
  const rested = state !== 'refuse' ? await atRestPastCache($, id, now) : 0
  // One that cannot be kept is submitted.
  if (rested && await writeAtomic($, kept, JSON.stringify({ state, line })).then(() => true, () => false)) {
    return logLine($, 'mem-watch', `${state} kept for ${session}'s next prompt (at rest ${Math.floor(rested / 60_000)} min)`)
  }
  await writeAtomic($, kept, '').catch(err => logLine($, 'mem-watch', messageOf(err)))
  submitLine($, memory, previous, line)
}

function arm($: Held, memory: Memory, sessionId: string): void {
  const mine = { sessionId }
  memory.armed = mine
  $.clock.after(MEM_TICK_MS, async () => {
    if (memory.armed !== mine) return
    await memTick($, memory).catch(err => logLine($, 'mem-watch', messageOf(err)))
    if (memory.armed === mine) arm($, memory, sessionId)
  })
}

// Armed at the start and at each turn end of an orchestrator or the coordinator, once per session.
async function armSupervisor($: Held, memory: Memory): Promise<void> {
  try {
    const sessionId = await $.session.id()
    if (memory.armed?.sessionId === sessionId) return
    const role = roleOf(await sessionNameOf($, sessionId))
    if (role !== 'orchestrator' && role !== 'coordinator') return
    memory.coordinator = role === 'coordinator'
    arm($, memory, sessionId)
  } catch (err) {
    await logLine($, 'mem-watch', `not armed: ${messageOf(err)}`)
  }
}

export function register(on: On<Held>): void {
  const memory: Memory = { armed: null, told: NOTHING_TOLD, before: null, lines: 0, coordinator: false }
  on('session.start', {}, async ($, e, next) => {
    await armSupervisor($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'mem-watch', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('prompt.submit', {}, async ($, e, next) => {
    const path = await keptPath($)
    const line = (await readKept($, path))?.['line']
    if (typeof line !== 'string') return next(e)
    await writeAtomic($, path, '')
    return next({ ...e, context: [...(e.context ?? []), line] })
  }).catch(async ($, e, next) => {
    await logLine($, 'mem-watch', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId) await armSupervisor($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'mem-watch', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
