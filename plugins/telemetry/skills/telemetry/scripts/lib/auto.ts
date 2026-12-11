// The automatic export, run from a session's end: at most once a UTC day, retried after a failure
// no sooner than RETRY_MS, never two at once on a machine, said once when the repository is unset,
// and once a UTC day in each session when it has been failing for over NOTICE_AFTER_MS.
// A session's end starts it detached so it is not held; the detached run is the one that pushes.
import { join } from 'node:path'
import { readText, update, writeAtomic } from '../../../../core/store.ts'
import { exportExclusive, REPO_VARIABLE, type ExportOptions, type ExportResult } from './export.ts'

/** After a failed export the next automatic one waits this long. */
export const RETRY_MS = 3_600_000

/** A failing automatic export is said once it has failed for this long. */
export const NOTICE_AFTER_MS = 86_400_000

/** The attempts since the last export that finished. */
export interface Failing {
  /** When the first of them was tried, in ms since the epoch. */
  readonly since: number
  readonly attempts: number
  /** Why the last one failed, as the export's first line said it: a step and a count, never a value of the store. */
  readonly reason: string
  /** The sessions that showed it on the last UTC day it was shown: a new day starts the list again. */
  readonly told?: { readonly day: string; readonly sessions: readonly string[] }
}

export interface AutoState {
  /** The UTC day of the last export that finished, null before any. */
  readonly exported_day: string | null
  /** When the last export was tried, in ms since the epoch. */
  readonly attempted_at: number | null
  /** Whether the unset repository was said already. */
  readonly unset_noticed: boolean
  /** Absent while the last attempt finished. */
  readonly failing?: Failing
}

export interface AutoOptions extends ExportOptions {
  readonly now: () => number
  /** Run the export here; otherwise hand it to `detach` and return. */
  readonly foreground: boolean
  readonly detach: () => void
}

const NONE: AutoState = { exported_day: null, attempted_at: null, unset_noticed: false }
const statePath = (stateDir: string): string => join(stateDir, 'auto.json')
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** The state in `raw`, or none when it is absent or no state. */
function parseState(raw: string | undefined): AutoState {
  if (raw === undefined) return NONE
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    const day = value['exported_day']
    const at = value['attempted_at']
    const failing = (typeof value['failing'] === 'object' && value['failing'] !== null ? value['failing'] : {}) as Record<string, unknown>
    const { since, attempts, reason } = failing
    const told = (typeof failing['told'] === 'object' && failing['told'] !== null ? failing['told'] : {}) as Record<string, unknown>
    const sessions = Array.isArray(told['sessions']) ? told['sessions'].filter((session): session is string => typeof session === 'string') : []
    return {
      exported_day: typeof day === 'string' ? day : null,
      attempted_at: typeof at === 'number' && Number.isFinite(at) ? at : null,
      unset_noticed: value['unset_noticed'] === true,
      ...(typeof since === 'number' && typeof attempts === 'number' && typeof reason === 'string'
        ? { failing: { since, attempts, reason, ...(typeof told['day'] === 'string' ? { told: { day: told['day'], sessions } } : {}) } }
        : {}),
    }
  } catch {
    return NONE
  }
}

export const readAuto = (stateDir: string): AutoState => parseState(readText(statePath(stateDir)))

/** Edits the state file under its lock. */
function change(stateDir: string, edit: (state: AutoState) => AutoState): void {
  update(statePath(stateDir), current => `${JSON.stringify(edit(parseState(current)))}\n`)
}

/** An export run by command finished: nothing is failing any more. The day's automatic export stays due. */
export function clearFailing(stateDir: string): void {
  if (readAuto(stateDir).failing !== undefined) change(stateDir, ({ failing, ...state }) => state)
}

/** Whether an automatic export is due at `now`: the day is not the one exported, and the last try is old enough. */
export function isDue(state: AutoState, now: number): boolean {
  return state.exported_day !== dayOf(now) && (state.attempted_at === null || now - state.attempted_at >= RETRY_MS)
}

/** The foreground work: holds the export lock without waiting, re-reads the state under it, exports, records. */
export function exportDue(options: AutoOptions): ExportResult {
  const { stateDir, now } = options
  let started: number | undefined
  const due = (): boolean => {
    if (!isDue(readAuto(stateDir), now())) return false
    started = now()
    // Counted as it starts: a run that is killed, or throws, is a failed attempt all the same.
    change(stateDir, state => ({ ...state, attempted_at: now(), failing: { ...state.failing, since: state.failing?.since ?? now(), attempts: (state.failing?.attempts ?? 0) + 1, reason: 'the run did not finish' } }))
    return true
  }
  let result: ReturnType<typeof exportExclusive>
  try {
    result = exportExclusive(options, { waitMs: 0, when: due })
  } catch (error) {
    // A run that throws still leaves its dated end in the log.
    if (started !== undefined) writeAtomic(join(stateDir, 'export.log'), `${endLine(started, now(), 'threw')}\n`)
    throw error
  }
  // Another export running, or the day already done by it: nothing to say.
  if (result.busy || result.skipped === true) return { lines: [], code: 0 }
  change(stateDir, ({ failing, ...state }) => (result.code === 0
    ? { ...state, exported_day: dayOf(now()) }
    : { ...state, failing: { since: now(), attempts: 1, ...failing, reason: (result.lines[0] ?? '').slice(0, 120) } }))
  writeAtomic(join(stateDir, 'export.log'), `${[...result.lines, endLine(started ?? now(), now(), `exit ${result.code}`)].join('\n')}\n`)
  return { lines: result.lines, code: result.code }
}

/** The dated last line of export.log: how the run ended, its duration and the process's peak resident memory. */
export function endLine(started: number, ended: number, how: string): string {
  const peak = Math.round(process.resourceUsage().maxRSS / 1024)
  return `export: ended ${new Date(ended).toISOString()}, ${how}, ${((ended - started) / 1000).toFixed(1)} s, maxRSS ${peak} MiB`
}

/**
 * The line that tells the operator the automatic export has been failing for over a day, once a UTC
 * day in each session that writes, so every tab he looks at carries it (the state says which showed
 * it that day); undefined otherwise.
 */
export function failingNotice(stateDir: string, now: number, session: string): string | undefined {
  const day = dayOf(now)
  const shown = (failing: Failing): readonly string[] => (failing.told?.day === day ? failing.told.sessions : [])
  const due = ({ failing }: AutoState): boolean => failing !== undefined && now - failing.since > NOTICE_AFTER_MS && !shown(failing).includes(session)
  if (!due(readAuto(stateDir))) return undefined
  const told: { failing?: Failing } = {}
  change(stateDir, state => {
    if (!due(state) || state.failing === undefined) return state
    told.failing = state.failing
    return { ...state, failing: { ...state.failing, told: { day, sessions: [...shown(state.failing), session] } } }
  })
  return told.failing === undefined ? undefined : `telemetry: export failing since ${dayOf(told.failing.since)}, ${told.failing.attempts} attempts: ${told.failing.reason}`
}

/** One automatic export attempt: silent unless it has something to say, and it says unset once. */
export function runAuto(options: AutoOptions): ExportResult {
  const { stateDir, repo, now } = options
  const state = readAuto(stateDir)
  if (repo === undefined) {
    if (state.unset_noticed) return { lines: [], code: 0 }
    change(stateDir, s => ({ ...s, unset_noticed: true }))
    return { lines: [`telemetry: ${REPO_VARIABLE} is not set; the events stay local and nothing is pushed (said once)`], code: 0 }
  }
  if (state.unset_noticed) change(stateDir, s => ({ ...s, unset_noticed: false }))
  if (!isDue(state, now())) return { lines: [], code: 0 }
  if (!options.foreground) {
    options.detach()
    return { lines: [], code: 0 }
  }
  return exportDue(options)
}
