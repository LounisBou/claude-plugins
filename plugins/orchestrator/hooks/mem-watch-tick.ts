// hooks/mem-watch-tick.ts
// The memory watch's reading in each orchestrator's and the coordinator's session (mem-watch.ts says what it reads):
// every minute, one short line in the module's log per machine, its own session told when the state changes and every
// 30 minutes while an alert or a refusal lasts, and the operator pushed once per change, by whichever session reads first.
import { roleOf } from '../core/names.ts'
import { withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { messageOf, type Host, type On } from './host.ts'
import { culpritsOf, figuresOf, gib, limitsOf, readProcs, readReading, REFUSED_FILE, stateOf, type Probe, type State } from './mem-watch.ts'
import { configDir, logLine, moduleDir, storeIo } from './module-io.ts'
import { sessionNameOf } from './supervision.ts'

/** About a minute; not 60 s exactly, the period of the module's other timers, which their tests pick by it. */
export const MEM_TICK_MS = 59_000
/** While an alert or a refusal lasts, it is said again this often, not at every reading: each line wakes every orchestrator. */
export const MEM_REPEAT_MS = 30 * 60_000
const STATE_FILE = 'mem-watch.json'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool'>
type Machine = { state: State; pushedState: State; pushedAt: number; loggedAt: number; refusedSeen: string }
type Memory = { armed: { sessionId: string } | null; told: { state: State; at: number }; before: Map<number, number> | null }

function probeOf($: Held, config: string): Probe {
  return {
    config,
    run: argv => $.process.run(argv, { timeoutMs: 10_000 }).then(done => ({ code: done.exitCode, stdout: String(done.stdout) })),
    read: path => $.fs.read(path).then(text => String(text), () => null),
  }
}

/** One reading of this session's: the log line, its own line when due, and the operator's push when the machine's is due. */
export async function memTick($: Held, memory: Memory, now: number = Date.now()): Promise<void> {
  const probe = probeOf($, await configDir($))
  const reading = await readReading(probe)
  if (reading === null) return
  const env = {
    ORCHESTRATOR_MEMWATCH_ALERT_LEVEL: await $.env.get('ORCHESTRATOR_MEMWATCH_ALERT_LEVEL'),
    ORCHESTRATOR_MEMWATCH_REFUSE_LEVEL: await $.env.get('ORCHESTRATOR_MEMWATCH_REFUSE_LEVEL'),
    ORCHESTRATOR_MEMWATCH_ALERT_SWAP_GIB: await $.env.get('ORCHESTRATOR_MEMWATCH_ALERT_SWAP_GIB'),
    ORCHESTRATOR_MEMWATCH_REFUSE_SWAP_GIB: await $.env.get('ORCHESTRATOR_MEMWATCH_REFUSE_SWAP_GIB'),
  }
  const limits = limitsOf(env, reading.memBytes)
  const state = stateOf(reading, limits)
  // The processes are read only while not calm; the first such reading is told at the next, with what grew in between.
  const before = memory.before
  const procs = state === 'calm' ? [] : await readProcs(probe)
  memory.before = state === 'calm' ? null : new Map(procs.map(proc => [proc.pid, proc.kb]))
  const settling = state !== 'calm' && before === null
  const dir = await moduleDir($)
  const refused = String(await $.fs.read(`${dir}/${REFUSED_FILE}`).catch(() => '')).trim().split('\n').pop() ?? ''
  const io = storeIo($)
  // The machine's file: one log line a minute and one push per change, whichever session reads first.
  const machine = await withLockOver(io, `${dir}/${STATE_FILE}`, async () => {
    let held: Machine = { state: 'calm', pushedState: 'calm', pushedAt: 0, loggedAt: 0, refusedSeen: '' }
    try {
      held = { ...held, ...JSON.parse((await io.read(`${dir}/${STATE_FILE}`)) ?? '{}') }
    } catch { /* a file that is no state starts again */ }
    const log = now - held.loggedAt >= MEM_TICK_MS - 5_000
    const newRefusal = refused !== '' && refused !== held.refusedSeen
    const push = (!settling && (state !== held.pushedState || (state !== 'calm' && now - held.pushedAt >= MEM_REPEAT_MS))) || newRefusal
    await writeAtomicOver(io, `${dir}/${STATE_FILE}`, JSON.stringify({
      state, pushedState: push ? state : held.pushedState, pushedAt: push ? now : held.pushedAt, loggedAt: log ? now : held.loggedAt, refusedSeen: refused,
    }))
    return { log, push, newRefusal }
  })
  if (machine.log) await logLine($, 'mem-watch', `level ${reading.level} swap ${gib(reading.swapBytes)} ${state}`)
  const own = !settling && (state !== memory.told.state || (state !== 'calm' && now - memory.told.at >= MEM_REPEAT_MS))
  if (!own && !machine.push) return
  const head = state === 'calm' ? 'memory calm again' : state === 'alert' ? 'memory alert' : 'memory critical: new spawns, resumes and rotations are refused'
  const culprits = state === 'calm' ? '' : ` ${await culpritsOf(procs, before, probe)}.`
  const line = `[module] ${head}: ${figuresOf(reading, limits)}.${culprits}${machine.newRefusal ? ` Refused: ${refused}` : ''}`
  if (own) {
    memory.told = { state, at: now }
    await $.prompt.submit({ text: line })
  }
  if (machine.push) {
    try {
      // The phone shows 200 characters: the state, the figures and the first culprits, the refusal first when there is one.
      const short = `${machine.newRefusal ? 'spawn refused, ' : ''}${head}: pressure ${reading.level}, swap ${gib(reading.swapBytes)}.${culprits}`
      const answer: unknown = await $.tool.call({ tool: 'PushNotification', message: short.slice(0, 200), status: 'proactive' })
      await logLine($, 'mem-watch', `pushed (${JSON.stringify(answer)?.slice(0, 120)}): ${short.slice(0, 200)}`)
    } catch (err) {
      await logLine($, 'mem-watch', `no push: ${messageOf(err)}`)
    }
  }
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
  const memory: Memory = { armed: null, told: { state: 'calm', at: 0 }, before: null }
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
