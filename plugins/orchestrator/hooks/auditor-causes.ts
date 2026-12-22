// hooks/auditor-causes.ts
// What wakes a watching auditor, over plain values (auditor-tick.ts reads them): a question of the
// orchestrator it audits left open, that whole orchestration at rest with open work, a defect with
// no agent nor date, a merged fix with no proof in real use, a launched session at rest, the cost
// per call or the share of calls over BIG_CONTEXT of the day before above the 7 days' level. Each is
// said once by its key, then again at each REMIND_MS while it stands, but a merged fix, a rest and a
// cost drift, said once, and a defect, said again only once it was gone for REMIND_MS and came back. Every wake
// ends with the state of each session of the audited orchestration. The auditor's own product pass is
// reminded in that same wake, at each merge and at least every PASS_MS (productPass).
import { BIG_CONTEXT } from '../core/usage-cost.ts'
import { atWord, heldByDate, isDefectClass, isLedgerMarked, isReadingClass, prKey, type LedgerLine, type PrStates, type ReadyRow } from '../core/pr-ledger.ts'
import { instantOf, orchestrationOf, waitDeadline } from './stop-gate.ts'
import { fieldsOf } from './host.ts'
import type { Asked } from './question.ts'

export const QUESTION_MS = 15 * 60_000
export const IDLE_MS = 20 * 60_000
export const DEFECT_MS = 15 * 60_000
export const REMIND_MS = 60 * 60_000
/** A closed row owes its proof this long: older ones are the history, never said. */
export const PROOF_ROWS_MS = 24 * 60 * 60_000
const PROOF_KEY = 'proof:'
const DEFECT_KEY = 'defect:'
const REST_KEY = 'rest:'
const QUESTION_KEY = 'question:'
const QUESTION_WAIT_KEY = 'question-wait:'
const COST_KEY = 'cost:'
// The keys told for good, never by the hour.
const ONCE = [PROOF_KEY, REST_KEY, QUESTION_WAIT_KEY, COST_KEY]

/** `told`: what a reading is told by when that is not its key: the same finding whose key moved says nothing new. */
export type Finding = { key: string; text: string; told?: string }

const minutes = (ms: number): string => `${Math.floor(ms / 60_000)} min`

/*
 * The open questions `audited` asked on this machine, open QUESTION_MS or more; one he claimed in its tab is being
 * answered. While its orchestrator waits on the operator (`waiting`), a question is told once, never again by the
 * hour: the operator is the one to answer it. A new question is told as any other.
 */
export function questionFindings(asked: readonly Asked[], audited: string, now: number, waiting = false): Finding[] {
  return asked.filter(entry => entry.status === 'open' && !entry.claimed && !entry.origin
    && orchestrationOf(entry.sender.name) === orchestrationOf(audited) && now - Date.parse(entry.at) >= QUESTION_MS)
    .map(entry => ({
      key: `${QUESTION_KEY}${entry.id}`,
      ...(waiting ? { told: `${QUESTION_WAIT_KEY}${entry.id}` } : {}),
      text: `question ${entry.id} « ${entry.subject} » open for ${minutes(now - Date.parse(entry.at))}`,
    }))
}

/** A session of the orchestration as its host record reads it: `since`, when its status began. */
export type Rest = { status: 'idle' | 'busy' | null; since?: number | undefined }

/*
 * The whole orchestration at rest: every session read is idle, and the last to rest did IDLE_MS ago
 * or more, while `work` is open. A session whose status or instant is unread says no rest. The key is
 * the instant the rest began: a turn of any of them starts another one. It is told by the open work
 * (`told`), so a turn that changed nothing of it is no new finding. An orchestrator whose declared wait
 * is held (`waiting`: it waits on the operator) is at rest by his word, not idle.
 */
export function idleFinding(sessions: readonly Rest[], work: readonly string[], now: number, waiting = false): Finding | null {
  if (waiting) return null
  const rested = sessions.flatMap(one => (one.status === 'idle' && one.since !== undefined ? [one.since] : []))
  if (rested.length === 0 || rested.length !== sessions.length || work.length === 0) return null
  const since = Math.max(...rested)
  if (now - since < IDLE_MS) return null
  return { key: `idle:${since}`, told: `idle:${work.join(',')}`, text: `the orchestrator and its agents all idle for ${minutes(now - since)} with open work (${work.join(', ')})` }
}

// The rows of the records' texts: any other line is none.
function rowsOf(texts: readonly string[]): Record<string, unknown>[] {
  return texts.flatMap(text => text.split('\n')).flatMap(raw => {
    let row: Record<string, unknown> | undefined
    try {
      row = fieldsOf(JSON.parse(raw))
    } catch {
      return []
    }
    return row === undefined || isLedgerMarked(row) ? [] : [row]
  })
}

// An open row the operator did not put off and that no date still to come holds (a row nobody launched is held by none).
function isDue(row: Record<string, unknown>, now: number, states?: PrStates): boolean {
  return row['state'] === 'open' && !row['deferred'] && !heldByDate(row, now, states)
}

/** The open rows that name an agent, the open rows nobody launched but planned readings, and the pull request lines, but those the operator put off or that wait on a date still to come. */
export function openWork(texts: readonly string[], lines: readonly LedgerLine[], now: number = Date.now(), states?: PrStates): string[] {
  const rows = rowsOf(texts).flatMap(row => (
    isDue(row, now, states) && ((typeof row['agent'] === 'string' && row['agent'].trim() !== '') || !isReadingClass(row['class'])) ? [`row ${String(row['id'])}`] : []))
  return [...rows, ...lines.filter(line => line.status !== 'parked').map(line => prKey(line.repo, line.pr))]
}

/** The defects still there DEFECT_MS after their first reading; `seen`, the first reading of each one still there. */
export function defectFindings(defects: readonly ReadyRow[], seen: Readonly<Record<string, number>>, now: number): { findings: Finding[]; seen: Record<string, number> } {
  const next: Record<string, number> = {}
  const findings: Finding[] = []
  for (const defect of defects) {
    const key = `${DEFECT_KEY}${defect.id}:${defect.keyword}`
    const first = seen[key] ?? now
    next[key] = first
    if (now - first >= DEFECT_MS) findings.push({ key, text: `defect ${defect.keyword} (row ${defect.id}) with no agent nor date for ${minutes(now - first)}` })
  }
  return { findings, seen: next }
}

// `<repo>#<n> merged` or `merged <repo>#<n>`, the words a row's note and closing words say a merge in
// (dispatch-record.ts), the owner left out.
const MERGED = [/([A-Za-z0-9._-]+#\d+) merged\b/g, /\bmerged (?:[A-Za-z0-9._-]+\/)?([A-Za-z0-9._-]+#\d+)/g]

const mergesOf = (row: Record<string, unknown>): string[] => {
  const words = [row['note'], row['verdict']].filter(word => typeof word === 'string').join('\n')
  return MERGED.flatMap(said => [...words.matchAll(said)].flatMap(match => match[1] ?? []))
}

/** The longest the auditor goes without being reminded of its product pass. */
export const PASS_MS = 4 * 60 * 60_000

/** The last reminder of the product pass: its instant, and the merges the records held by then. */
export type Pass = { at: number; merged: string[] }

/*
 * Due at a merge `last` does not hold, or PASS_MS after it. An auditor with no `last` yet, a successor
 * too, is reminded at once when the records hold a merge, else PASS_MS from now.
 */
export function productPass(texts: readonly string[], last: Pass | undefined, now: number): { findings: Finding[]; pass: Pass } {
  const before = last ?? { at: now, merged: [] }
  const merged = rowsOf(texts).flatMap(mergesOf)
  if (now - before.at < PASS_MS && merged.every(one => before.merged.includes(one))) return { findings: [], pass: before }
  return {
    findings: [{
      key: `pass:${now}`,
      text: `product pass due (at each merge, and every ${PASS_MS / 3_600_000} h): before any pull request, open its screens, desktop and phone, on real data; with no screen, use the product for real`,
    }],
    pass: { at: now, merged: [...new Set([...before.merged, ...merged])] },
  }
}

/*
 * The merged fixes that lack, for one of `machines`, the dated line `proof <machine> <YYYY-MM-DD…>`
 * in the row's note or closing words: a due open row, or one closed less than PROOF_ROWS_MS ago. Which
 * machines the fix concerns is the auditor's to judge. Keyed by the row, its state and its pull
 * requests: said at the merge, and again only at the close.
 */
export function proofFindings(texts: readonly string[], machines: readonly string[], now: number): Finding[] {
  return rowsOf(texts).flatMap(row => {
    const closed = row['state'] === 'closed' && now - Date.parse(String(row['closed'])) < PROOF_ROWS_MS
    if (!isDefectClass(row['class']) || !(closed || isDue(row, now))) return []
    const words = [row['note'], row['verdict']].filter(word => typeof word === 'string').join('\n')
    const merged = [...new Set(mergesOf(row))].sort()
    const proved = [...words.matchAll(/\bproof ([A-Za-z0-9_-]+) \d{4}-\d{2}-\d{2}/gi)].map(match => match[1]?.toLowerCase())
    const missing = machines.filter(machine => !proved.includes(machine.toLowerCase()))
    if (merged.length === 0 || missing.length === 0) return []
    return [{
      key: `${PROOF_KEY}${String(row['id'])}:${String(row['state'])}:${merged.join(',')}`,
      text: `fix merged (${merged.join(', ')}, row ${String(row['id'])}, ${String(row['state'])}) with no dated proof of real use for ${missing.join(', ')}: `
        + 'check it on each the fix concerns; the row\'s note or closing words hold one « proof <machine> <UTC date>: <what was seen> » per machine',
    }]
  })
}

// A finding told stays told for REMIND_MS, a merged fix's and a rest's for good, by its `told` (its
// key when it has none), whether the reading still shows it or not: a read that missed it once says
// it again no sooner. A defect's REMIND_MS runs from the last reading that showed it.
export function toSay(findings: readonly Finding[], told: Readonly<Record<string, number>>, now: number): { due: Finding[]; told: Record<string, number> } {
  const toldBy = (finding: Finding): string => finding.told ?? finding.key
  const standing = new Set(findings.map(toldBy).filter(key => key.startsWith(DEFECT_KEY)))
  const kept = Object.fromEntries(Object.entries(told)
    .filter(([key, at]) => ONCE.some(once => key.startsWith(once)) || standing.has(key) || now - at < REMIND_MS)
    .map(([key, at]): [string, number] => [key, standing.has(key) ? now : at]))
  // A question told under its waiting key or its own counts as told under the other, for the hour.
  const sibling = (key: string): string | null => key.startsWith(QUESTION_KEY) ? QUESTION_WAIT_KEY + key.slice(QUESTION_KEY.length)
    : key.startsWith(QUESTION_WAIT_KEY) ? QUESTION_KEY + key.slice(QUESTION_WAIT_KEY.length) : null
  const toldAsSibling = (key: string): boolean => {
    const other = sibling(key)
    return other !== null && other in kept && now - (kept[other] ?? 0) < REMIND_MS
  }
  const due = findings.filter(finding => !(toldBy(finding) in kept) && !toldAsSibling(toldBy(finding)))
  return { due, told: { ...kept, ...Object.fromEntries(due.map(finding => [toldBy(finding), now])) } }
}

/** The days compared, and how far above the level of the 7 days before a figure must stand to be told. */
export const COST_LEVEL_DAYS = 7
export const COST_DRIFT = 1.2
/** Fewer calls than this on the day read, or in the 7 days before it, is no figure to compare. */
export const COST_MIN_CALLS = 100

/** One Paris day of this machine's calls: their count, their weighted tokens (core's `weightedOf`) and the calls over BIG_CONTEXT. */
export type DayFigures = { day: string; calls: number; weighted: number; big: number }

const PARIS = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' })

/** The Paris day (`YYYY-MM-DD`) of an instant, `days` days later when given. */
export function parisDay(at: number, days = 0): string {
  const day = PARIS.format(new Date(at))
  return days === 0 ? day : new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

const thousands = (n: number): string => `${Math.round(n / 1000)}k`
const percent = (part: number, whole: number): string => `${(100 * part / whole).toFixed(1)} %`

/*
 * The morning reading of the spend: the cost per call (weighted tokens over calls) and the share of
 * calls over BIG_CONTEXT of `day`, each against the same figure over the COST_LEVEL_DAYS days before
 * it taken together. Told once for the day, when either stands COST_DRIFT times above its level; no
 * figure is compared on fewer than COST_MIN_CALLS calls at either end.
 */
export function costFindings(days: readonly DayFigures[], day: string, machine: string): Finding[] {
  const read = days.find(one => one.day === day)
  const before = new Set(Array.from({ length: COST_LEVEL_DAYS }, (_, i) => parisDay(Date.parse(`${day}T12:00:00Z`), -1 - i)))
  const level = days.filter(one => before.has(one.day)).reduce((sum, one) => ({ calls: sum.calls + one.calls, weighted: sum.weighted + one.weighted, big: sum.big + one.big }), { calls: 0, weighted: 0, big: 0 })
  if (read === undefined || read.calls < COST_MIN_CALLS || level.calls < COST_MIN_CALLS) return []
  const per = { read: read.weighted / read.calls, level: level.weighted / level.calls }
  const big = { read: read.big / read.calls, level: level.big / level.calls }
  const drifts: string[] = []
  if (per.read > COST_DRIFT * per.level) drifts.push(`cost per call ${thousands(per.read)} weighted tokens against ${thousands(per.level)}`)
  if (big.read > COST_DRIFT * big.level) drifts.push(`calls over ${thousands(BIG_CONTEXT)} of context ${percent(read.big, read.calls)} against ${percent(level.big, level.calls)}`)
  if (drifts.length === 0) return []
  return [{ key: `${COST_KEY}${day}`, text: `spend drift on ${machine}, ${day} (${read.calls} calls) above the level of the ${COST_LEVEL_DAYS} days before it (${level.calls} calls): ${drifts.join('; ')}` }]
}

/** A session of the orchestration at a wake: its rest, the wait its own file declares, and whether it is at rest past the bound. */
export type SessionState = Rest & {
  name: string; resting?: boolean; waiting?: string | null | undefined; blocks?: string | null | undefined; waiting_since?: string | null | undefined
}

const BLOCKS_MAX = 160

const span = (ms: number): string => {
  const total = Math.floor(Math.max(0, ms) / 60_000)
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, '0')}`
}

/** A launched session not working (resting.ts `restingSessions`), said once for each rest, by the instant it began. */
export function restingFindings(resting: readonly { session: string; name: string; since: number; waiting: string | null }[], now: number): Finding[] {
  return resting.map(one => ({ key: `${REST_KEY}${one.session}:${one.since}`, text: `${one.name} has not been working for ${span(now - one.since)} (${one.waiting ?? 'no status line'})` }))
}

// A turn clears the wait, so a busy session's is none. A host in neither state is in no turn: a background shell kept.
function stateLine(session: SessionState, now: number): string {
  const name = `- ${session.name}${session.resting ? ' (at rest past the bound)' : ''}`
  const state = `${session.status ?? 'in no turn'}${session.since === undefined ? '' : ` for ${span(now - session.since)}`}`
  if (session.status === 'busy') return `${name}: ${state}.`
  if (!session.waiting) return `${name}: ${state}, no wait declared.`
  const since = Date.parse(session.waiting_since ?? '')
  const wait = `wait declared ${session.waiting}${Number.isNaN(since) ? '' : ` for ${span(now - since)}`}`
  const blocks = atWord(session.blocks ?? '', BLOCKS_MAX)
  // The deadline ends the wait's line: a cut that drops it gives it back, since a wait read without it cannot be judged.
  const deadline = waitDeadline(session.blocks ?? '')
  const until = deadline === undefined || blocks.includes(instantOf(deadline)) ? '' : ` — until ${instantOf(deadline)}`
  return `${name}: ${state}, ${wait}${blocks === '' ? '.' : `: ${blocks}${until}`}`
}

/** `sessions`: null when one of them could not be read, said so rather than part of them given. */
export function wakeText(audited: string, findings: readonly Finding[], sessions: readonly SessionState[] | null = null, now: number = Date.now()): string {
  return [`[module] You watch ${audited}:`, ...findings.map(finding => `- ${finding.text}.`),
    `Send ${audited} your finding on each in this turn. Rule a question only where the operator's delegation lets you, else raise it.`,
    ...(sessions === null ? ['Its sessions: not read.'] : ['Its sessions on this machine now:', ...sessions.map(session => stateLine(session, now))])].join('\n')
}

/** What was told and first seen, each an instant by key; `none`, the findings last said as none due; `cost`, the last Paris day whose spend was read; `pass`, the last product pass reminded. */
export type Memory = { told: Record<string, number>; seen: Record<string, number>; none?: string; cost?: string; pass?: Pass }

export function parseMemory(text: string): Memory {
  let read: Record<string, unknown> | undefined
  try {
    read = fieldsOf(JSON.parse(text))
  } catch { /* no memory kept yet, or a file that is none */ }
  const instants = (value: unknown): Record<string, number> => Object.fromEntries(Object.entries(fieldsOf(value) ?? {})
    .flatMap(([key, at]): [string, number][] => (typeof at === 'number' ? [[key, at]] : [])))
  const none = read?.['none']
  const cost = read?.['cost']
  const { at, merged } = fieldsOf(read?.['pass']) ?? {}
  const pass = typeof at === 'number' && Array.isArray(merged) ? { at, merged: merged.filter(one => typeof one === 'string') } : undefined
  return { told: instants(read?.['told']), seen: instants(read?.['seen']), ...(typeof none === 'string' ? { none } : {}), ...(typeof cost === 'string' ? { cost } : {}), ...(pass ? { pass } : {}) }
}
