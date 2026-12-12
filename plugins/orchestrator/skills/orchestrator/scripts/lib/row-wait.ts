// Where an open row's time goes: blocked on something, executable with no agent on it, or held by one.
// A row carries `phase` and `phase_since` while open, and the time of each phase it has left:
// `blocked_ms`, `unheld_ms` and the longest single unheld stretch, `unheld_max_ms`. The weekly report
// (telemetry) reads them. A row opened without a `phase` is never tracked: its past is unknown.
//
// An agent that died and was left on its row counts as present: only the row is read.
import { untilOf } from '../../../../core/pr-ledger.ts'

export type Phase = 'blocked' | 'unheld' | 'held'

type Row = Record<string, unknown>

const PHASES: readonly Phase[] = ['blocked', 'unheld', 'held']
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.[0-9]{3}Z$/, 'Z')
const isDeferred = (row: Row): boolean => typeof row['deferred'] === 'string' && row['deferred'] !== ''
const blockerOf = (row: Row): string => (typeof row['blocker'] === 'string' ? row['blocker'] : 'none')

/** The phase of an open row at `now`: a deferred one waits on the operator, a dated blocker falls by the clock. */
export function phaseOf(row: Row, now: number): Phase {
  const blocker = blockerOf(row)
  const until = untilOf(blocker)
  if (isDeferred(row) || (blocker !== 'none' && (until === undefined || until > now))) return 'blocked'
  return typeof row['agent'] === 'string' && row['agent'] !== '' ? 'held' : 'unheld'
}

/** The fields a row is opened with: its tracking starts here. */
export function openWait(row: Row, now: number): Row {
  return { phase: phaseOf(row, now), phase_since: iso(now), blocked_ms: 0, unheld_ms: 0, unheld_max_ms: 0 }
}

function spend(row: Row, phase: Phase, ms: number): void {
  const add = (key: string): void => { row[key] = (typeof row[key] === 'number' ? row[key] : 0) + ms }
  if (phase === 'blocked') add('blocked_ms')
  if (phase !== 'unheld') return
  add('unheld_ms')
  row['unheld_max_ms'] = Math.max(typeof row['unheld_max_ms'] === 'number' ? row['unheld_max_ms'] : 0, ms)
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
  if (next === phase) {
    after['phase'] = phase
    after['phase_since'] = iso(since)
    return
  }
  spend(after, phase, now - since)
  if (next === undefined) {
    delete after['phase']
    delete after['phase_since']
    return
  }
  after['phase'] = next
  after['phase_since'] = iso(now)
}
