// The yield data of a dispatch row, what sizing the review is decided on: its readings and the table
// `dispatch-record.sh yield` prints. Pure: dispatch-record.ts reads the files and runs the commands.
//
// A row carries, each written at a step of its own: `spend` (the accounts' quotas at its dispatch),
// `reads` (one per review index: the findings it lists by severity, the points set aside), `prs`,
// `lines` and `lane` (its pull requests, their lines outside tests and the lane the readiness contract
// puts them in), `from` (a defect row: the pull request the defect came from, or `none`).
import { LIGHT_LINES, READINESS_CONTRACT } from '../../../../core/readiness.ts'

type Row = Record<string, unknown>

export const SEVERITIES = ['critical', 'important', 'minor'] as const
export type Counts = Record<(typeof SEVERITIES)[number], number>

export const LANES = ['light', 'one-pass', 'full'] as const
export type Lane = (typeof LANES)[number]

const object = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {})
export const objects = (value: unknown): Row[] => (Array.isArray(value) ? value.map(object) : [])
const numberOf = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined)

/** The findings a review index lists, one numbered line each (`<n>. [severity] …`), by severity. */
export function countFindings(index: string): Counts {
  const counts: Counts = { critical: 0, important: 0, minor: 0 }
  for (const match of index.matchAll(/^\s*\d+\.\s*\[(critical|important|minor)\b/gim)) counts[match[1]!.toLowerCase() as keyof Counts]++
  return counts
}

const APART = READINESS_CONTRACT.light.apart.map(pattern => new RegExp(pattern))

/** The lines changed outside the files the readiness contract sets apart, from `<additions>\t<deletions>\t<path>` lines; null when a line is none of those. */
export function linesOutsideTests(listing: string): number | null {
  let lines = 0
  for (const line of listing.split('\n').filter(l => l !== '')) {
    const match = /^(\d+)\t(\d+)\t(.+)$/.exec(line)
    if (match === null) return null
    if (!APART.some(pattern => pattern.test(match[3]!))) lines += Number(match[1]) + Number(match[2])
  }
  return lines
}

/**
 * The lane of a pull request: its plan's review rounds when it has a plan, else its size; null when neither says. A
 * small one a review record names, with no plan noted, had a plan this machine did not note: unknown, never light.
 */
export function laneOf(planRounds: number | undefined, lines: number | null, reviewed: boolean): Lane | null {
  if (planRounds !== undefined) return planRounds === 1 ? 'one-pass' : 'full'
  if (lines === null) return null
  if (lines > LIGHT_LINES) return 'full'
  return reviewed ? null : 'light'
}

/** A row's lines and lane over its pull requests: the sum and the heaviest, each null when one is unknown. */
export function overPrs(prs: readonly Row[]): { lines: number | null; lane: Lane | null } {
  const lines = prs.map(pr => numberOf(pr['lines']))
  const lanes = prs.map(pr => LANES.indexOf(pr['lane'] as Lane))
  return {
    lines: lines.every(n => n !== undefined) ? lines.reduce<number>((a, b) => a + (b ?? 0), 0) : null,
    lane: lanes.every(at => at >= 0) ? LANES[Math.max(...lanes)] ?? null : null,
  }
}

const namesPr = (row: Row, ref: string): boolean =>
  [...objects(row['prs']).map(pr => pr['pr']), object(row['surface'])['pr']].some(pr => typeof pr === 'string' && pr.toLowerCase() === ref.toLowerCase())

const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length
const rounded = (n: number, digits = 1): number => Math.round(n * 10 ** digits) / 10 ** digits
/** `<mean> (<rows counted>/<rows>)`, or `-` when no row says it. */
const averaged = (values: readonly (number | undefined)[], digits = 1): string => {
  const known = values.filter(v => v !== undefined)
  return known.length === 0 ? '-' : `${rounded(mean(known), digits)} (${known.length}/${values.length})`
}

const costOf = (row: Row): number | undefined => {
  const usd = numberOf(row['cost_usd'])
  return usd !== undefined && usd > 0 && row['cost_incomplete'] !== true ? usd : undefined
}
// The 7-day share of the account the dispatching session runs on.
const sevenDayOf = (row: Row): number | undefined => {
  const spend = object(row['spend'])
  const own = objects(spend['quotas']).find(quota => quota['plan'] === spend['plan'])
  return numberOf(object(own?.['seven_day'])['used_percentage'])
}

const findingsOf = (rows: readonly Row[]): string => {
  const counted = rows.filter(row => objects(row['reads']).some(read => read['found'] !== null && read['found'] !== undefined))
  if (counted.length === 0) return '- | -'
  const reads = counted.flatMap(row => objects(row['reads']))
  const found = SEVERITIES.map(s => reads.reduce((n, read) => n + (numberOf(object(read['found'])[s]) ?? 0), 0))
  const aside = reads.reduce((n, read) => n + Object.values(object(read['set_aside'])).reduce<number>((a, b) => a + (numberOf(b) ?? 0), 0), 0)
  return `${found.join('/')} (${counted.length}/${rows.length}) | ${aside}`
}

/**
 * The yield table of the rows opened from `since` on and before `until` (ISO prefixes, '' for no
 * bound), one line per class and lane, then each escape and what could not be counted.
 */
export function yieldLines(all: readonly Row[], since: string, until: string): string[] {
  const rows = all.filter(row => {
    const opened = String(row['opened'] ?? '')
    return opened >= since && (until === '' || opened < until)
  })
  const escapes = rows.filter(row => typeof object(row['from'])['pr'] === 'string')
  // A row's review let a defect through when it is marked so, or a defect row names its pull request.
  const escaped = new Set(rows.filter(row => row['escaped'] === true))
  for (const defect of escapes) {
    const ref = String(object(defect['from'])['pr'])
    for (const row of rows) if (row !== defect && namesPr(row, ref)) escaped.add(row)
  }
  const keyOf = (row: Row): string => `${String(row['class'])} | ${String(row['lane'] ?? '?')}`
  const out = [
    `yield of ${rows.length} rows opened ${since ? `since ${since}` : 'from the first'}${until ? ` before ${until}` : ''}; rounds, lines, cost and 7d % are means, findings, set aside and escapes totals; (n/m): rows that say it, of the group's`,
    '| class | lane | rows | closed | rounds | lines | critical/important/minor | set aside | cost USD | escapes | 7d % at dispatch |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const key of [...new Set(rows.map(keyOf))].sort()) {
    const group = rows.filter(row => keyOf(row) === key)
    out.push(`| ${key} | ${group.length} | ${group.filter(row => row['state'] === 'closed').length} | ${averaged(group.map(row => numberOf(row['rounds'])))} | ${averaged(group.map(row => numberOf(row['lines'])), 0)} | ${findingsOf(group)} | ${averaged(group.map(costOf), 2)} | ${group.filter(row => escaped.has(row)).length} | ${averaged(group.map(sevenDayOf), 0)} |`)
  }
  for (const defect of escapes) {
    const from = object(defect['from'])
    const reviewed = from['reviewed'] === true ? 'reviewed' : from['reviewed'] === false ? 'left unreviewed' : 'review unknown'
    out.push(`escape: row ${String(defect['id'])} from ${String(from['pr'])} (lane ${String(from['lane'] ?? '?')}, ${reviewed})`)
  }
  const without = (test: (row: Row) => boolean): number => rows.filter(test).length
  out.push(`not counted, of ${rows.length}: no lane ${without(row => typeof row['lane'] !== 'string')}, no lines ${without(row => numberOf(row['lines']) === undefined)}, reviewed with no findings count ${without(row => (numberOf(row['rounds']) ?? 0) > 0 && objects(row['reads']).every(read => !read['found']))}, no cost ${without(row => costOf(row) === undefined)}, no spend ${without(row => sevenDayOf(row) === undefined)}`)
  return out
}
