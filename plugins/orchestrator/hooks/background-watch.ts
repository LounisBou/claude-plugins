// hooks/background-watch.ts
// A command left in the background that says nothing is told by itself, to the session then to the coordinator, who
// tells the operator (anomaly.ts). Seen
// 2027-01-01: two commands of a subagent had waited 37 hours for a line that could not come, 30 of them after its
// report, and its row only said « waiting on 2 shells » (the operator: « 37 heures pour se rendre compte d'un
// problème ??? C'est inadmissible ! »). A loop that only waits is ended after 30 minutes, and its end wakes whoever
// started it, an agent at rest included. Any other command is never stopped: a server is silent and right. The line is
// not rewritten to carry its own end: the host then asks for a permission it had (tried 2027-01-01). A command is alive
// while a process writes its output or errors to its output file, and silent since that file's last write.
import { fieldsOf, messageOf, type Host, type On, type Timer } from './host.ts'
import { CHILD_CWD, logLine } from './module-io.ts'
import { demandOf } from './machine-queue.ts'
import { tellAnomaly } from './anomaly.ts'
import { sessionNameOf } from './supervision.ts'
import type { BackgroundRun } from '../types/index.d.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'prompt' | 'clock' | 'state' | 'tool'>

const RUNS = { plugin: 'orchestrator', key: 'backgroundRuns' } as const
/** Not a minute sharp, the period of another timer of the module. */
export const WATCH_MS = 62_000
/** Silent this long, the session that started it is told; twice that and an agent's, the coordinator is. */
export const SILENT_SECONDS = 30 * 60
const READ_MS = 30 * 1000
/** How long a loop that only waits is left: of 186 in four days, 14 went past it. */
export const LONGEST_WAIT_SECONDS = 30 * 60

/** The seconds a line may wait when it does nothing else, or those it gives in WAIT_MAX; 0 for a command that works. */
export function waitOf(line: string): number {
  if (!/\b(while|until)\b[\s\S]*\bsleep\b/.test(line) || demandOf(line) !== 'light') return 0
  return Number(/\bWAIT_MAX=(\d+)/.exec(line)?.[1]) || LONGEST_WAIT_SECONDS
}

const ENDED_TEXT = 'This wait ran out of time without what it waits for, and was ended. See whether that can still come before you wait again; WAIT_MAX=<seconds>; at the head of the command makes it longer.'

// The processes that write to an output file, not one that only reads it.
const WRITERS = 'PATH="$PATH:/usr/sbin:/usr/bin:/bin"; writers() { lsof -a -d 1,2 -t -- "$1" 2>/dev/null; }'
const ENDER = `${WRITERS}; pids=$(writers "$1"); [ -n "$pids" ] && printf '%s\\n' "$2" >> "$1" && kill $pids`
// For each output file, the seconds since its last write, or `ended` when no process writes to it.
const READER = `${WRITERS}
for f; do if writers "$f" >/dev/null; then perl -e 'print time - (stat $ARGV[0])[9], "\\n"' "$f"; else echo ended; fi; done`

/** The silence of each run in seconds, null for one that ended; an answer not understood says nothing of any. */
export async function silences($: Held, runs: readonly BackgroundRun[]): Promise<(number | null)[]> {
  const { exitCode, stdout } = await $.process.run(['sh', '-c', READER, 'silences', ...runs.map(run => run.path)], { timeoutMs: READ_MS, cwd: CHILD_CWD })
  const lines = String(stdout).trim().split('\n')
  if (exitCode !== 0 || lines.length !== runs.length) throw new Error(`the reader exited ${exitCode}, ${lines.length} of ${runs.length}`)
  return lines.map(line => (/^\d+$/.test(line) ? Number(line) : null))
}

/** Ends a wait: the reason in its output, which the host gives with the end, then its processes. */
export async function endWait($: Held, run: BackgroundRun): Promise<void> {
  const { exitCode } = await $.process.run(['sh', '-c', ENDER, 'end-wait', run.path, ENDED_TEXT], { timeoutMs: READ_MS, cwd: CHILD_CWD })
  await logLine($, 'background-watch', `${run.id} waited ${run.wait} s, ${exitCode === 0 ? 'ended' : `not ended (${exitCode})`}`)
}

const shown = (run: BackgroundRun): string => `${run.id} (${run.command})`

export function silentText(run: BackgroundRun, seconds: number): string {
  return `[module] The background command ${shown(run)}${run.agent ? `, started by your agent ${run.agent},` : ''} has written nothing for ${Math.round(seconds / 60)} min. `
    + 'See whether what it waits for can still come: if not, stop it and go on; if it can, or if it is a server you need, leave it. This is said once.'
}

export const leftText = (runs: readonly BackgroundRun[]): string =>
  `Still running in the background, started by you: ${runs.map(shown).join('; ')}. Your work is handed back: stop each one nobody needs.`

type Memory = { runs: BackgroundRun[]; timer: Timer | null; looking: boolean }

const keep = ($: Held, memory: Memory, runs: BackgroundRun[]): Promise<unknown> => {
  memory.runs = runs
  return $.state.set(RUNS, runs)
}

async function look($: Held, memory: Memory, now: number): Promise<void> {
  if (memory.looking || memory.runs.length === 0) return
  memory.looking = true
  try {
    const seen = memory.runs
    const silent = await silences($, seen)
    const told = new Map<string, 0 | 1 | 2>()
    for (const [i, run] of seen.entries()) {
      const seconds = silent[i] ?? null
      if (seconds === null) continue
      let step = run.told
      if (run.wait > 0 && now - run.at >= run.wait * 1000) await endWait($, run)
      else if (run.wait === 0 && step === 0 && seconds >= SILENT_SECONDS) {
        await $.prompt.submit({ text: silentText(run, seconds) })
        await logLine($, 'background-watch', `${run.id} silent ${seconds} s, told`)
        step = 1
      } else if (run.wait === 0 && step === 1 && run.agent && seconds >= 2 * SILENT_SECONDS) {
        await tellAnomaly($, `an agent of the session « ${await sessionNameOf($, await $.session.id()) ?? 'unnamed'} » left a command running that has written nothing for ${Math.round(seconds / 60)} min (${run.about || run.id}).`)
        step = 2
      }
      told.set(run.id, step)
    }
    // A command started meanwhile was not read: it stays.
    await keep($, memory, memory.runs.flatMap(run => {
      const step = told.get(run.id)
      return step !== undefined ? [{ ...run, told: step }] : seen.includes(run) ? [] : [run]
    }))
  } catch (err) {
    await logLine($, 'background-watch', messageOf(err))
  } finally {
    memory.looking = false
  }
}

export function register(on: On<Held>, clock: () => number = Date.now): void {
  const memory: Memory = { runs: [], timer: null, looking: false }
  on('session.start', {}, async ($, e, next) => {
    memory.runs = ((await $.state.get(RUNS))?.value as BackgroundRun[] | undefined ?? []).slice()
    memory.timer?.cancel()
    memory.timer = $.clock.every(WATCH_MS, () => void look($, memory, clock()))
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const out = await next(e)
    const { backgroundTaskId: id, backgroundOutputPath: path } = fieldsOf(fieldsOf(out)?.['result']) ?? {}
    if (typeof id !== 'string' || typeof path !== 'string') return out
    const line = String(e['command'] ?? '')
    const command = line.replace(/\s+/g, ' ').slice(0, 100)
    await keep($, memory, [...memory.runs, { id, path, command, about: String(e['description'] ?? '').slice(0, 100), agent: e.agentId ?? '', wait: waitOf(line), at: clock(), told: 0 }])
    return out
  }).catch(async (_$, e, next) => next(e))

  // An agent's last act: what it leaves running is named to it while it can still stop it.
  on('tool.call', { tool: 'SubagentHandback' }, async ($, e, next) => {
    const out = await next(e)
    const mine = memory.runs.filter(run => run.agent !== '' && run.agent === e.agentId)
    if (mine.length === 0 || typeof out !== 'object' || out === null || 'deny' in out) return out
    const silent = await silences($, mine)
    const left = mine.filter((_, i) => silent[i] !== null)
    if (left.length === 0) return out
    const told = out as { context?: readonly string[] }
    return { ...told, context: [...(told.context ?? []), leftText(left)] } as typeof out
  }).catch(async (_$, e, next) => next(e))
}
