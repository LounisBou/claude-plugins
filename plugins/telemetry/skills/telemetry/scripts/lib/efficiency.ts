// What the dispatch records say of the method's efficiency: the time an executable row spends with no
// agent, the rounds a pull request takes, the defects that escaped, what the reviews found, and what a
// row costs. Read from the rows alone, as their writers keep them. Pure.
import { untilOf } from '../../../../core/pr-ledger.ts'
import { num, record, text } from './manifest.ts'

export type Row = Record<string, unknown>

const NA = (why: string): string => `n/a — ${why}`
const SEVERITIES = ['critical', 'important', 'minor'] as const
/** A class is listed apart from this many costed rows. */
const CLASS_MIN = 5

export const median = (xs: readonly number[]): number | undefined => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length === 0 ? undefined : s.length % 2 === 1 ? s[(s.length - 1) / 2] : ((s[s.length / 2 - 1] ?? 0) + (s[s.length / 2] ?? 0)) / 2
}
export const span = (ms: number): string => (ms < 2 * 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`)

const objects = (value: unknown): Row[] => (Array.isArray(value) ? value.map(record) : [])
/** The pull requests a row names, each as `owner/name#N` in lower case. */
export const prsOf = (row: Row): string[] => objects(row['prs']).flatMap(pr => text(pr['pr'])?.toLowerCase() ?? [])

/** The longest stretch an open or closed row was executable with no agent, the running one included; undefined for a row that is not timed. */
export function longestUnheld(row: Row, now: number): number | undefined {
  const kept = num(row['unheld_max_ms'])
  if (kept === undefined) return undefined
  const since = Date.parse(text(row['phase_since']) ?? '')
  const until = untilOf(text(row['blocker']) ?? '')
  // A dated blocker that fell with no write since: the row has been executable from its date.
  const from = row['phase'] === 'unheld' ? since : row['phase'] === 'blocked' && text(row['deferred']) === undefined && until !== undefined && until < now ? Math.max(since, until) : NaN
  return Number.isFinite(from) ? Math.max(kept, now - from) : kept
}

/** Figure 1: of the rows given, how many stayed executable with no agent longer than the target. */
export function unheldFigure(rows: readonly Row[], now: number, targetMs: number): string {
  const longest = rows.flatMap(row => longestUnheld(row, now) ?? [])
  if (longest.length === 0) return NA('no row of the week carries its wait times: a row is timed from its opening, from this change on')
  return `${longest.filter(ms => ms > targetMs).length} of ${longest.length} rows stayed executable with no agent over ${span(targetMs)}, longest ${span(Math.max(...longest))} (target none; an agent that died and was left on its row counts as present)`
}

/** The lines the closed rows of the week say of the method. */
export function rowLines(closed: readonly Row[]): string[] {
  const out = ['', `efficiency, the ${closed.length} dispatch rows closed in the week`]
  if (closed.length === 0) return [...out, `  ${NA('no row closed')}`]

  const timed = closed.filter(row => num(row['blocked_ms']) !== undefined)
  out.push(`  time open: ${timed.length === 0 ? NA('no closed row carries its wait times yet') : `over ${timed.length} timed rows, blocked median ${span(median(timed.map(r => num(r['blocked_ms']) ?? 0)) ?? 0)}, executable with no agent median ${span(median(timed.map(r => num(r['unheld_ms']) ?? 0)) ?? 0)}`}`)

  const reviewed = closed.filter(row => prsOf(row).length > 0)
  const prs = reviewed.reduce((n, row) => n + prsOf(row).length, 0)
  const rounds = reviewed.map(row => num(row['rounds']) ?? 0)
  out.push(`  review rounds per pull request: ${prs === 0 ? NA('no closed row names a pull request') : `${(rounds.reduce((a, b) => a + b, 0) / prs).toFixed(2)} (${prs} pull requests of ${reviewed.length} rows: ${rounds.filter(n => n === 0).length} rows with no round, ${rounds.filter(n => n === 1).length} with one, ${rounds.filter(n => n >= 2).length} with two or more)`}`)

  const sources = closed.map(row => row['from']).filter(from => from !== undefined)
  const defects = sources.filter(from => typeof from === 'object' && from !== null).map(record)
  out.push(`  escaped defects: ${sources.length === 0 ? NA('no closed row says where its defect came from') : `${defects.length} rows came from a pull request (${defects.filter(d => d['reviewed'] === true).length} reviewed, ${defects.filter(d => d['reviewed'] === false).length} not reviewed, ${defects.filter(d => typeof d['reviewed'] !== 'boolean').length} unknown), ${sources.length - defects.length} from none`}`)

  const reads = closed.flatMap(row => objects(row['reads']))
  const found = (key: string): string => SEVERITIES.map(s => `${s} ${reads.reduce((n, read) => n + (num(record(read[key])[s]) ?? 0), 0)}`).join(', ')
  out.push(`  review yield: ${reads.length === 0 ? NA('no closed row records a review reading') : `${reads.length} readings, kept ${found('kept')}; set aside ${found('set_aside')}; ${reads.filter(read => read['kept'] === null).length} failed with no finding named`}`)

  const costed = closed.filter(row => (num(row['cost_usd']) ?? 0) > 0 && row['cost_incomplete'] !== true)
  const usd = (rows: readonly Row[]): string => `$${(median(rows.map(r => num(r['cost_usd']) ?? 0)) ?? 0).toFixed(2)}`
  const grouped = (key: (row: Row) => string | undefined): string[] => {
    const groups = new Map<string, Row[]>()
    for (const row of costed) {
      const name = key(row)
      if (name !== undefined) groups.set(name, [...(groups.get(name) ?? []), row])
    }
    return [...groups].sort(([, a], [, b]) => b.length - a.length).map(([name, rows]) => `${name} ${usd(rows)} (${rows.length})`)
  }
  const classes = grouped(row => text(row['class'])).filter(part => Number(/\((\d+)\)$/.exec(part)?.[1]) >= CLASS_MIN)
  out.push(`  cost per row: ${costed.length === 0 ? NA('no closed row holds a complete cost') : `median ${usd(costed)} over ${costed.length} of ${closed.length} rows${classes.length === 0 ? '' : `; by class: ${classes.join(', ')}`}`}`)
  const launched = grouped(row => {
    const launch = record(row['launch'])
    const pair = [text(launch['model']) ?? text(launch['tier']), text(launch['effort'])].filter(x => x !== undefined)
    return pair.length === 0 ? undefined : pair.join('/')
  })
  out.push(`  cost per row by launch setting: ${launched.length === 0 ? NA('no costed row carries the settings of its launch: the launcher writes them from this change on') : launched.join(', ')}`)
  return out
}
