// What the week spent, call by call, and what opened and prolonged its turns: the weighted tokens of
// each Paris day with their share over 300 000 of context, by role and by model; the turns a plugin's
// message opened, by cause; the turns' ends a stop hook refused; and the `declare_wait` calls that
// repeated the session's previous one. Read from the store's events alone, this machine's. Pure.
import { recordOfEntry } from '../../../../core/usage-cost.ts'
import { num, record, text } from './manifest.ts'

/** A call reading more context than this is counted apart. */
export const BIG_CONTEXT = 300_000

interface Call {
  day: string
  session: string
  prompt: string
  model: string
  weighted: number
  context: number
}

/** What a call costs in input-token equivalents: the one weighting of the machine's spend. */
export function weightedOf(e: Record<string, unknown>): { weighted: number; context: number; model: string } | undefined {
  const read = recordOfEntry({ type: 'assistant', timestamp: text(e['ts']), message: { id: text(e['message']), model: text(e['model']), usage: e['usage'] } })
  if (read === null) return undefined
  const { input, output, cache_read, cache_write, hour, model } = read.record
  return { weighted: input + 0.1 * cache_read + 1.25 * (cache_write - hour) + 2 * hour + 5 * output, context: input + cache_read + cache_write, model: model.replace(/^claude-/, '') }
}

const NA = (why: string): string => `n/a — ${why}`
const millions = (n: number): string => `${(n / 1e6).toFixed(n < 1e7 ? 2 : 0)}M`
const share = (part: number, whole: number): string => `${whole > 0 ? (100 * part / whole).toFixed(1) : '0.0'} %`
const sumBy = <T>(items: readonly T[], key: (item: T) => string, value: (item: T) => number): [string, number][] => {
  const sums = new Map<string, number>()
  for (const item of items) sums.set(key(item), (sums.get(key(item)) ?? 0) + value(item))
  return [...sums].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
}

export class Spend {
  private readonly calls = new Map<string, Call>()
  private readonly turns: { day: string; session: string; prompt: string; by: string; cause: string | undefined; refusals: number }[] = []
  private readonly waits: { day: string; session: string; at: string; hash: string }[] = []

  /** One event of the store, with its Paris day. */
  add(e: Record<string, unknown>, day: string): void {
    const session = text(e['session'])
    if (session === undefined) return
    if (e['event'] === 'api_call') {
      const message = text(e['message'])
      const cost = weightedOf(e)
      // A call read by the live writer and again by a backfill is one, keyed by its message.
      if (message !== undefined && cost !== undefined) this.calls.set(message, { day, session, prompt: e['agent'] === undefined ? text(e['prompt']) ?? '' : '', ...cost })
    } else if (e['event'] === 'turn_end' && text(e['opened_by']) !== undefined) {
      this.turns.push({ day, session, prompt: text(e['prompt']) ?? '', by: text(e['opened_by']) ?? '', cause: text(e['cause']), refusals: num(e['stop_refusals']) ?? 0 })
    } else if (e['event'] === 'tool_call' && text(record(e)['wait_hash']) !== undefined) {
      this.waits.push({ day, session, at: text(e['ts']) ?? '', hash: text(e['wait_hash']) ?? '' })
    }
  }

  lines(input: { days: readonly string[]; machine: string; roleOf: (session: string) => string }): string[] {
    const inWeek = new Set(input.days)
    const calls = [...this.calls.values()]
    const out = ['', `spend by day, weighted tokens (input + 0.1 cache read + 2 cache write 1 h + 1.25 cache write 5 min + 5 output), machine ${input.machine} only: each machine's store holds its own calls`]
    for (const day of input.days) {
      const today = calls.filter(c => c.day === day)
      if (today.length === 0) {
        out.push(`  ${day}  ${NA('no api_call event')}`)
        continue
      }
      const total = today.reduce((n, c) => n + c.weighted, 0)
      const big = today.filter(c => c.context > BIG_CONTEXT)
      const split = (key: (c: Call) => string): string => sumBy(today, key, c => c.weighted).map(([name, w]) => `${name} ${millions(w)} (${share(w, total)})`).join(', ')
      out.push(`  ${day}  ${millions(total)}, ${today.length} calls; over ${BIG_CONTEXT / 1000}k of context ${share(big.length, today.length)} of calls, ${share(big.reduce((n, c) => n + c.weighted, 0), total)} of tokens`,
        `              by role: ${split(c => input.roleOf(c.session))}`, `              by model: ${split(c => c.model)}`)
    }

    const turns = this.turns.filter(t => inWeek.has(t.day))
    const unrecorded = 'no turn of the week records what opened it: recorded from this change on'
    if (turns.length === 0) out.push(`turns a plugin's message opened, by cause: ${NA(unrecorded)}`, `turn ends a stop hook refused: ${NA(unrecorded)}`)
    else {
      const spent = new Map<string, number>()
      for (const c of calls) if (c.prompt !== '') spent.set(`${c.session}|${c.prompt}`, (spent.get(`${c.session}|${c.prompt}`) ?? 0) + c.weighted)
      const opened = turns.filter(t => t.by === 'module')
      const counts = sumBy(opened, t => t.cause ?? 'other', () => 1)
      const cost = new Map(sumBy(opened, t => t.cause ?? 'other', t => spent.get(`${t.session}|${t.prompt}`) ?? 0))
      out.push(`turns a plugin's message opened, by cause: ${opened.length} of ${turns.length} turns${counts.length === 0 ? '' : ` — ${counts.map(([cause, n]) => `${cause} ${n} (${millions(cost.get(cause) ?? 0)})`).join(', ')}`}`)
      out.push(`turn ends a stop hook refused: ${turns.reduce((n, t) => n + t.refusals, 0)} over ${turns.length} turns`)
    }

    const waits = [...this.waits].sort((a, b) => (a.session + a.at < b.session + b.at ? -1 : 1))
    const declared = waits.filter(w => inWeek.has(w.day))
    const repeated = waits.filter((w, i) => inWeek.has(w.day) && waits[i - 1]?.session === w.session && waits[i - 1]?.hash === w.hash).length
    out.push(`declare_wait: ${declared.length === 0 ? NA('no declare_wait call of the week records its arguments\' hash: recorded from this change on') : `${declared.length} calls, ${repeated} identical to the session's previous one`}`)
    return out
  }
}
