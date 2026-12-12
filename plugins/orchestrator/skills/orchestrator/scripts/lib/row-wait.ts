// Where an open row's time goes: blocked on something, executable with no agent on it, or held by one.
// A row carries `phase` and `phase_since` while open, and the time of each phase it has left:
// `blocked_ms`, `unheld_ms` and the longest single unheld stretch, `unheld_max_ms`. The weekly report
// (telemetry) reads them. A row opened without a `phase` is never tracked: its past is unknown.
//
// A blocker that carries no date (a pull request merged, a row closed, a release, a measure) falls with
// no write. A blocked row names it in `phase_on`, and each such stretch it leaves is kept in `waits`
// (`on`, `from`, `to`, and `free`, the unheld time that followed it at once), so the report ends the
// wait when it knows the condition came true. A row with an agent is held, whatever such a blocker says.
//
// An agent that died and was left on its row counts as present: only the row is read.
import { untilOf } from '../../../../core/pr-ledger.ts'

export type Phase = 'blocked' | 'unheld' | 'held'

type Row = Record<string, unknown>

const PHASES: readonly Phase[] = ['blocked', 'unheld', 'held']
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.[0-9]{3}Z$/, 'Z')
const isDeferred = (row: Row): boolean => typeof row['deferred'] === 'string' && row['deferred'] !== ''
const blockerOf = (row: Row): string => (typeof row['blocker'] === 'string' ? row['blocker'] : 'none')

/** The undated condition a deferred-free row waits on, if any. */
const waitsOn = (row: Row): string | undefined => {
  const blocker = blockerOf(row)
  return isDeferred(row) || blocker === 'none' || untilOf(blocker) !== undefined ? undefined : blocker
}

/** The phase of an open row at `now`: a deferred one waits on the operator, a dated blocker falls by the clock. */
export function phaseOf(row: Row, now: number): Phase {
  const until = untilOf(blockerOf(row))
  if (isDeferred(row) || (until !== undefined && until > now)) return 'blocked'
  if (typeof row['agent'] === 'string' && row['agent'] !== '') return 'held'
  return blockerOf(row) === 'none' || until !== undefined ? 'unheld' : 'blocked'
}

/** The fields a row is opened with: its tracking starts here. */
export function openWait(row: Row, now: number): Row {
  const phase = phaseOf(row, now)
  const on = phase === 'blocked' ? waitsOn(row) : undefined
  return { phase, phase_since: iso(now), ...(on === undefined ? {} : { phase_on: on }), blocked_ms: 0, unheld_ms: 0, unheld_max_ms: 0 }
}

function spend(row: Row, phase: Phase, ms: number): void {
  const add = (key: string): void => { row[key] = (typeof row[key] === 'number' ? row[key] : 0) + ms }
  if (phase === 'blocked') add('blocked_ms')
  if (phase !== 'unheld') return
  add('unheld_ms')
  row['unheld_max_ms'] = Math.max(typeof row['unheld_max_ms'] === 'number' ? row['unheld_max_ms'] : 0, ms)
}

/** Keeps the stretch `[since, now]` of the phase that ends where an undated wait needs it. */
function keep(row: Row, phase: Phase, on: unknown, since: number, now: number): void {
  const waits: unknown[] = Array.isArray(row['waits']) ? row['waits'] : []
  if (phase === 'blocked' && typeof on === 'string') row['waits'] = [...waits, { on, from: iso(since), to: iso(now) }]
  const last = waits.at(-1) as Row | undefined
  if (phase === 'unheld' && last?.['to'] === iso(since)) row['waits'] = [...waits.slice(0, -1), { ...last, free: now - since }]
}

/**
 * Accounts on `after` the phase `before` was in, when a write ended it. A dated blocker that fell with
 * no write ended at its date; any other wait ends at the write that records it.
 */
export function settleWait(before: Row, after: Row, now: number): void {
  let phase = PHASES.find(p => p === before['phase'])
  let since = typeof before['phase_since'] === 'string' ? Date.parse(before['phase_since']) : NaN
  if (phase === undefined || !Number.isFinite(since)) return
  const until = untilOf(blockerOf(before))
  if (phase === 'blocked' && !isDeferred(before) && until !== undefined && until > since && until < now) {
    spend(after, phase, until - since)
    since = until
    phase = phaseOf(before, now)
  }
  const next = after['state'] === 'closed' ? undefined : phaseOf(after, now)
  const on = next === 'blocked' ? waitsOn(after) : undefined
  if (next === phase && on === before['phase_on']) {
    after['phase'] = phase
    after['phase_since'] = iso(since)
    return
  }
  spend(after, phase, now - since)
  keep(after, phase, before['phase_on'], since, now)
  delete after['phase_on']
  if (next === undefined) {
    delete after['phase']
    delete after['phase_since']
    return
  }
  after['phase'] = next
  after['phase_since'] = iso(now)
  if (on !== undefined) after['phase_on'] = on
}
