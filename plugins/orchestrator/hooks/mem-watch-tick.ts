// hooks/mem-watch-tick.ts
// The memory watch's reading in each orchestrator's and the coordinator's session (mem-watch.ts says what it reads):
// every minute, one short line in the module's log per machine, and, on the same rule for the session's own line and
// the operator's push (`decide`), a rise said at its first reading, a fall only once it has held three readings, and
// a state said again no sooner than 30 minutes. The push goes first, by whichever session of the machine reads first,
// and is given back when the host did not send it; the line is submitted without waiting on the session to be idle.
import { roleOf } from '../core/names.ts'
import { withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { fieldsOf, messageOf, type Host, type On } from './host.ts'
import { culpritsOf, culpritsText, figuresOf, gib, limitsOf, pushText, readProcs, readReading, REFUSED_FILE, stateOf, type Probe, type State } from './mem-watch.ts'
import { configDir, logLine, moduleDir, storeIo } from './module-io.ts'
import { sessionNameOf } from './supervision.ts'

/** About a minute; not 60 s exactly, the period of the module's other timers, which their tests pick by it. */
export const MEM_TICK_MS = 59_000
/** A state is said again no sooner than this: each line wakes every orchestrator, and each push rings the phone. */
export const MEM_REPEAT_MS = 30 * 60_000
/** A fall (refusal to alert, anything to calm) is said only once it has held this many readings. */
export const MEM_HOLD_READINGS = 3
const STATE_FILE = 'mem-watch.json'
const RANK: Record<State, number> = { calm: 0, alert: 1, refuse: 2 }

/** What was said: the state, when, how many readings in a row fell below it, and when each state was last said. */
export type Told = { state: State; at: number; below: number; said: Partial<Record<State, number>> }
export const NOTHING_TOLD: Told = { state: 'calm', at: 0, below: 0, said: {} }

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool'>
type Machine = { push: Told; loggedAt: number; refusedSeen: string }
export type Memory = { armed: { sessionId: string } | null; told: Told; before: Map<number, number> | null }

/** What is said of a reading in `seen`: a rise at once, a fall once it held, the same state every 30 minutes. */
export function decide(told: Told, seen: State, now: number): { told: Told; say: boolean } {
  const due = (state: State) => now - (told.said[state] ?? -Infinity) >= MEM_REPEAT_MS
  const to = (say: boolean): { told: Told; say: boolean } => ({ told: { state: seen, at: now, below: 0, said: say ? { ...told.said, [seen]: now } : told.said }, say })
  if (RANK[seen] > RANK[told.state]) return to(due(seen))
  if (RANK[seen] < RANK[told.state]) return told.below + 1 < MEM_HOLD_READINGS ? { told: { ...told, below: told.below + 1 }, say: false } : to(due(seen))
  const again = seen !== 'calm' && due(seen)
  return { told: again ? { ...told, at: now, below: 0, said: { ...told.said, [seen]: now } } : { ...told, below: 0 }, say: again }
}

function toldOf(value: unknown): Told {
  const fields = fieldsOf(value)
  const state = fields?.['state']
  return state === 'calm' || state === 'alert' || state === 'refuse'
    ? { state, at: Number(fields?.['at']) || 0, below: Number(fields?.['below']) || 0, said: (fieldsOf(fields?.['said']) ?? {}) as Told['said'] }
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

function probeOf($: Held, config: string, machine: string): Probe {
  return {
    config, machine,
    run: argv => $.process.run(argv, { timeoutMs: 10_000 }).then(done => ({ code: done.exitCode, stdout: String(done.stdout) })),
    read: path => $.fs.read(path).then(text => String(text), () => null),
  }
}

// The line to this session, not awaited: the host takes a prompt once the session is idle. One the host drops or
// refuses is not counted as told, so the next reading says it again.
function submitLine($: Held, memory: Memory, told: Told, previous: Told, text: string): void {
  void (async () => $.prompt.submit({ text }))()
    .then(taken => (taken && typeof taken === 'object' && 'drop' in taken && taken.drop ? `the host dropped it: ${String(taken.drop)}` : null), (err: unknown) => messageOf(err))
    .then(async failed => {
      if (failed === null) return
      if (memory.told === told) memory.told = previous
      await logLine($, 'mem-watch', `line not submitted, said again at the next reading: ${failed}`)
    })
    .catch(() => undefined)
}

/** One reading of this session's: the minute's log line, the operator's push when the machine's is due, its own line when due. */
export async function memTick($: Held, memory: Memory, now: number = Date.now()): Promise<void> {
  const host = await $.process.run(['hostname', '-s'], { timeoutMs: 5_000 }).catch(() => null)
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
  memory.before = state === 'calm' ? null : new Map(procs.map(proc => [proc.pid, proc.kb]))
  const refused = String(await $.fs.read(`${dir}/${REFUSED_FILE}`).catch(() => '')).trim().split('\n').pop() ?? ''
  const io = storeIo($)
  // The machine's file: one log line a minute, and the push claimed by the first session that reads it due.
  const machine = await withLockOver(io, path, async () => {
    const held = await readMachineFile($, path)
    const log = now - held.loggedAt >= MEM_TICK_MS - 5_000
    const pushed = decide(held.push, state, now)
    const newRefusal = refused !== '' && refused !== held.refusedSeen
    const push = pushed.say || newRefusal
    await writeAtomicOver(io, path, JSON.stringify({ push: pushed.told, loggedAt: log ? now : held.loggedAt, refusedSeen: refused }))
    return { log, push, newRefusal, held, claimed: pushed.told }
  })
  if (machine.log) await logLine($, 'mem-watch', `level ${reading.level} swap ${gib(reading.swapBytes)} ${state}`)
  const previous = memory.told
  const own = decide(previous, state, now)
  memory.told = own.told
  if (!own.say && !machine.push) return
  const head = state === 'calm' ? 'memory calm again' : state === 'alert' ? 'memory alert' : 'memory critical, spawns, resumes and rotations refused'
  const culprits = state === 'calm' ? null : await culpritsOf(procs, before, probe)
  if (machine.push) {
    const text = `${machine.newRefusal ? 'spawn refused, ' : ''}${pushText(head, reading, limits, culprits?.biggest ?? [], probe.machine)}`
    let failed: string | null
    try {
      const answer = fieldsOf(await $.tool.call({ tool: 'PushNotification', message: text, status: 'proactive' }))
      const result = fieldsOf(answer?.['result'])
      failed = result?.['pushSent'] === true ? null : String(answer?.['deny'] ?? result?.['disabledReason'] ?? answer?.['text'] ?? 'no answer')
    } catch (err) {
      failed = messageOf(err)
    }
    if (failed === null) await logLine($, 'mem-watch', `pushed: ${text}`)
    else {
      // Given back while this claim is still the file's: the next reading, here or in another session, pushes again.
      await withLockOver(io, path, async () => {
        const current = await readMachineFile($, path)
        if (current.push.at !== machine.claimed.at || current.push.state !== machine.claimed.state) return
        await writeAtomicOver(io, path, JSON.stringify({ push: machine.held.push, loggedAt: current.loggedAt, refusedSeen: machine.held.refusedSeen }))
      })
      await logLine($, 'mem-watch', `no push, tried again at the next reading: ${failed}: ${text}`)
    }
  }
  if (own.say) submitLine($, memory, own.told, previous, `[module] ${probe.machine}: ${head}: ${figuresOf(reading, limits)}.${culprits === null ? '' : ` ${culpritsText(culprits)}.`}`)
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
    if (role === 'orchestrator' || role === 'coordinator') arm($, memory, sessionId)
  } catch (err) {
    await logLine($, 'mem-watch', `not armed: ${messageOf(err)}`)
  }
}

export function register(on: On<Held>): void {
  const memory: Memory = { armed: null, told: NOTHING_TOLD, before: null }
  on('session.start', {}, async ($, e, next) => {
    await armSupervisor($, memory)
    return next(e)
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
