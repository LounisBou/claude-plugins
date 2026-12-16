// The yield data of a dispatch row, what sizing the review is decided on: its readings and the table
// `dispatch-record.sh yield` prints. Pure: dispatch-record.ts reads the files and runs the commands.
//
// A row carries, each written at a step of its own: `spend` (the accounts' quotas at its dispatch),
// `reads` (one per verdict, with what it kept and set aside by severity), `fixes` (its correction
// rounds), `prs`, `lines` and `lane` (its pull requests, their lines outside tests and the lane the
// readiness contract puts them in), `from` (a defect row: the pull request the defect came from, or `none`).
import { isDefectClass } from '../../../../core/pr-ledger.ts'
import { LIGHT_LINES, READINESS_CONTRACT, trialDrawn } from '../../../../core/readiness.ts'

type Row = Record<string, unknown>

// A finding's severity as a review states it, or `unknown` when nothing states it.
export const SEVERITIES = ['critical', 'important', 'minor', 'unknown'] as const
export type Counts = Record<(typeof SEVERITIES)[number], number>

export const LANES = ['light', 'one-pass', 'full'] as const
export type Lane = (typeof LANES)[number]

const object = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {})
export const objects = (value: unknown): Row[] => (Array.isArray(value) ? value.map(object) : [])
const numberOf = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined)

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
 * The lane of a pull request: its noted plan's review rounds, else the contract's own review when a record shows one,
 * else its size when none names it. Null when nothing says it: no line count, or records unread.
 */
export function laneOf(planRounds: number | undefined, lines: number | null, reviewed: boolean | null): Lane | null {
  if (planRounds !== undefined) return planRounds === 1 ? 'one-pass' : 'full'
  if (lines === null || reviewed === null) return null
  return reviewed || lines > LIGHT_LINES ? 'full' : 'light'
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

const isStated = (value: unknown): boolean => typeof value === 'object' && value !== null

/**
 * What a reviewed row kept and set aside, from the last full reading of each head; undefined when a round of it has
 * none: a head with no full reading, or fewer readings than the rounds it counted outside its corrections.
 */
export function readingsOf(row: Row): { kept: Counts; aside: number } | undefined {
  const reads = objects(row['reads'])
  const rounds = (numberOf(row['rounds']) ?? 0) - (numberOf(row['fixes']) ?? 0)
  if (reads.length === 0 || reads.length < rounds) return undefined
  const full = new Map<unknown, Row>()
  for (const read of reads) if (isStated(read['kept']) && isStated(read['set_aside'])) full.set(read['head'], read)
  if (reads.some(read => !full.has(read['head']))) return undefined
  const kept: Counts = { critical: 0, important: 0, minor: 0, unknown: 0 }
  let aside = 0
  for (const read of full.values()) {
    for (const s of SEVERITIES) kept[s] += numberOf(object(read['kept'])[s]) ?? 0
    aside += Object.values(object(read['set_aside'])).reduce<number>((a, b) => a + (numberOf(b) ?? 0), 0)
  }
  return { kept, aside }
}

const isReviewed = (row: Row): boolean => (numberOf(row['rounds']) ?? 0) > 0 || objects(row['reads']).length > 0

/** The `critical/important/minor | set aside` cells of a group, over its rows whose rounds are all read. */
const findingsCells = (rows: readonly Row[]): string => {
  const counted = rows.flatMap(row => readingsOf(row) ?? [])
  if (counted.length === 0) return '- | -'
  const sum = (s: keyof Counts): number => counted.reduce((n, c) => n + c.kept[s], 0)
  const unknown = sum('unknown')
  return `${sum('critical')}/${sum('important')}/${sum('minor')}${unknown > 0 ? ` +${unknown} unknown` : ''} (${counted.length}/${rows.length}) | ${counted.reduce((n, c) => n + c.aside, 0)}`
}

const fromPr = (row: Row): string | undefined => {
  const pr = object(row['from'])['pr']
  return typeof pr === 'string' ? pr : undefined
}

/** The one row that delivered a pull request: of those naming it, one whose review was read there, else the first. */
function deliveredBy(all: readonly Row[], ref: string, defect: Row): Row | undefined {
  const naming = all.filter(row => row !== defect && fromPr(row)?.toLowerCase() !== ref.toLowerCase() && namesPr(row, ref))
  return naming.find(row => objects(row['reads']).length > 0) ?? naming[0]
}

/**
 * The yield table of the rows opened from `since` on and before `until` (ISO prefixes, '' for no
 * bound), one line per class and lane, then each escape and what could not be counted. A defect row
 * counts against the row that delivered its source, whenever the defect itself was opened.
 */
export function yieldLines(all: readonly Row[], since: string, until: string): string[] {
  const inPeriod = (row: Row): boolean => {
    const opened = String(row['opened'] ?? '')
    return opened >= since && (until === '' || opened < until)
  }
  const rows = all.filter(inPeriod)
  const named = new Map<Row, number>()
  const escapeLines: string[] = []
  for (const defect of all) {
    const ref = fromPr(defect)
    if (ref === undefined) continue
    const source = deliveredBy(all, ref, defect)
    if (source === undefined ? !inPeriod(defect) : !inPeriod(source)) continue
    if (source !== undefined) named.set(source, (named.get(source) ?? 0) + 1)
    const from = object(defect['from'])
    const reviewed = from['reviewed'] === true ? 'reviewed' : from['reviewed'] === false ? 'left unreviewed' : 'review unknown'
    escapeLines.push(`escape: row ${String(defect['id'])} from ${ref} (lane ${String(from['lane'] ?? '?')}, ${reviewed}), on ${source === undefined ? 'no row' : `row ${String(source['id'])}`}`)
  }
  // A row marked `escaped` with no defect row naming its pull request is one escape.
  const escapesOf = (row: Row): number => named.get(row) ?? (row['escaped'] === true ? 1 : 0)
  const keyOf = (row: Row): string => `${String(row['class'])} | ${String(row['lane'] ?? '?')}`
  const out = [
    `yield of ${rows.length} rows opened ${since ? `since ${since}` : 'from the first'}${until ? ` before ${until}` : ''}; rounds, lines, cost and 7d % are means, findings (kept), set aside and escapes totals; (n/m): rows that say it, of the group's`,
    '| class | lane | rows | closed | rounds | lines | critical/important/minor | set aside | cost USD | escapes | 7d % at dispatch |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const key of [...new Set(rows.map(keyOf))].sort()) {
    const group = rows.filter(row => keyOf(row) === key)
    out.push(`| ${key} | ${group.length} | ${group.filter(row => row['state'] === 'closed').length} | ${averaged(group.map(row => numberOf(row['rounds'])))} | ${averaged(group.map(row => numberOf(row['lines'])), 0)} | ${findingsCells(group)} | ${averaged(group.map(costOf), 2)} | ${group.reduce((n, row) => n + escapesOf(row), 0)} | ${averaged(group.map(sevenDayOf), 0)} |`)
  }
  const without = (test: (row: Row) => boolean): number => rows.filter(test).length
  out.push(...escapeLines)
  out.push(`not counted, of ${rows.length}: no lane ${without(row => typeof row['lane'] !== 'string')}, no lines ${without(row => numberOf(row['lines']) === undefined)}, reviewed with partial or no findings ${without(row => isReviewed(row) && readingsOf(row) === undefined)}, no cost ${without(row => costOf(row) === undefined)}, no spend ${without(row => sevenDayOf(row) === undefined)}, closed defects with no origin ${without(row => row['state'] === 'closed' && isDefectClass(row['class']) && row['from'] === undefined)}`)
  return out
}

/** A merged pull request as the forge lists it: its number and the lines it changed, tests included. */
export interface MergedPr {
  readonly number: number
  readonly lines: number
}

/**
 * The rate of escapes over every pull request a repository merged in a period, read on the forge: no row has to carry
 * its lane for one to be counted. By what the review records say of it (`reviewed`, null when they hold nothing of the
 * repository) and by size, then how many defect rows name no origin, which no rate counts.
 */
export function mergedLines(all: readonly Row[], repo: string, merged: readonly MergedPr[], reviewed: ReadonlySet<number> | null, since: string, until: string): string[] {
  const defects = new Map<number, number>()
  for (const row of all) {
    const ref = fromPr(row)?.toLowerCase()
    const pr = ref?.startsWith(`${repo.toLowerCase()}#`) ? Number(ref.split('#')[1]) : undefined
    if (pr !== undefined) defects.set(pr, (defects.get(pr) ?? 0) + 1)
  }
  const out = [
    `merged pull requests of ${repo}: ${merged.length}, read on the forge; lines with tests; a defect is a row whose origin (--from) names the pull request`,
    '| review | size | pull requests | lines | with a defect | defects | defects per 1000 lines |',
    '|---|---|---|---|---|---|---|',
  ]
  for (const review of reviewed === null ? ['unknown'] : ['left unreviewed', 'reviewed']) {
    for (const [size, fits] of [[`up to ${LIGHT_LINES}`, (n: number) => n <= LIGHT_LINES], [`over ${LIGHT_LINES}`, (n: number) => n > LIGHT_LINES]] as const) {
      const group = merged.filter(pr => fits(pr.lines) && (reviewed === null || reviewed.has(pr.number) === (review === 'reviewed')))
      if (group.length === 0) continue
      const lines = group.reduce((n, pr) => n + pr.lines, 0)
      const hit = group.filter(pr => defects.has(pr.number)).length
      const found = group.reduce((n, pr) => n + (defects.get(pr.number) ?? 0), 0)
      out.push(`| ${review} | ${size} | ${group.length} | ${lines} | ${hit} (${Math.round((100 * hit) / group.length)} %) | ${found} | ${lines === 0 ? '-' : ((1000 * found) / lines).toFixed(2)} |`)
    }
  }
  const opened = all.filter(row => isDefectClass(row['class']) && String(row['opened'] ?? '') >= since && (until === '' || String(row['opened'] ?? '') < until))
  out.push(`defect rows opened in the period: ${opened.length}, ${opened.filter(row => fromPr(row) !== undefined).length} naming their origin, ${opened.filter(row => row['from'] === undefined).length} saying nothing of it`)
  return out
}

/**
 * The light-lane trial's two halves over a repository's merged pull requests of at most LIGHT_LINES lines (with tests, as the table above counts
 * them): those the draw owes one review and those it owes none, each with its defects per 1000 lines. The draw is core's `trialDrawn`,
 * recomputed from the reference at the trial's start, so no record of it is read.
 */
export function trialLines(all: readonly Row[], repo: string, merged: readonly MergedPr[], since: string | undefined, until: string | undefined): string[] {
  const { from, until: end } = READINESS_CONTRACT.light.trial
  // The merged list is the period's: read only inside the trial's window, else a pull request merged before the draw counts in a half.
  if (since === undefined || until === undefined || Date.parse(since) < Date.parse(from) || Date.parse(until) > Date.parse(end)) {
    return [`light-lane trial of ${repo}: read it with --since and --until inside its window, ${from} to ${end}`]
  }
  const defects = new Map<number, number>()
  for (const row of all) {
    const ref = fromPr(row)?.toLowerCase()
    if (ref?.startsWith(`${repo.toLowerCase()}#`)) defects.set(Number(ref.split('#')[1]), (defects.get(Number(ref.split('#')[1])) ?? 0) + 1)
  }
  const out = [
    `light-lane trial of ${repo}: merged pull requests of up to ${LIGHT_LINES} lines, drawn (one review owed) or not (none owed)`,
    '| half | pull requests | lines | with a defect | defects | defects per 1000 lines |',
    '|---|---|---|---|---|---|',
  ]
  for (const drawn of [true, false]) {
    const group = merged.filter(pr => pr.lines <= LIGHT_LINES && trialDrawn(repo, pr.number, Date.parse(from)) === drawn)
    const lines = group.reduce((n, pr) => n + pr.lines, 0)
    const found = group.reduce((n, pr) => n + (defects.get(pr.number) ?? 0), 0)
    out.push(`| ${drawn ? 'drawn, review owed' : 'not drawn, none owed'} | ${group.length} | ${lines} | ${group.filter(pr => defects.has(pr.number)).length} | ${found} | ${lines === 0 ? '-' : ((1000 * found) / lines).toFixed(2)} |`)
  }
  return out
}
