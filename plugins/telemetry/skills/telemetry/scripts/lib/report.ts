// The weekly report: what a week of the machine cost and delivered, computed from what is recorded
// and nothing else. Read-only. It reads the day files of the store, the orchestrator's dispatch
// records, round files and measure files, the deploy state (`installed.json`), GitHub through `gh`, and
// the tooling checkout's own `npm run prompts` and `npm run rules` (their `--json`); a figure none of them holds
// prints `n/a` and says why, never an estimate. Days are Paris days (the operator's), the store's
// are UTC. Time is injected.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DEPLOY_MARKETPLACE, DEPLOY_STATE_FILE, DEPLOYS_DIR, parseDeployState, type DeployState } from '../../../../core/deploy-state.ts'
import { journalDir, journalEntryOf, JOURNAL_FOLD_FILE, LEARNING_CONTRACT, parseJournalEvent } from '../../../../core/learning.ts'
import { currentRole, ROLES } from '../../../../core/names.ts'
import { MEASURE_DIR, MODULE_DIR, parseMeasure, RECORDS_DIR, ROUND_ARCHIVE_DIR, ROUND_DIR } from '../../../../core/orchestration.ts'
import { setting } from '../../../../core/env.ts'
import { moduleDirUnder } from '../../../../core/roots.ts'
import { parseRoundQuestion } from '../../../../core/round-question.ts'
import { median, prsOf, rowLines, span, unheldFigure, waitsOf, type FellAt, type Row } from './efficiency.ts'
import { num, record, text } from './manifest.ts'
import { Spend } from './spend.ts'
import type { Others } from './machines.ts'
import { dayFiles, eventsDir } from './store.ts'
import { readPrices, UnitCosts, type Merged } from './unitcosts.ts'


/* What each figure of the target is held to.
 * `contextTokens` is the context gate, where the orchestrator's module compacts a session in place: a turn that
 * ends above it is one the relief did not hold. Under 200,000 it read about half of an orchestrator's turns every
 * week, by construction (a session relieved at 300,000 lives between 75,000 and 300,000).
 * `firstCallTokens` is what a launch loads before the session reads anything. Measured 2026-12-23 on a session
 * with no plugin at all: 27,000 tokens, the host's own; with the plugins an orchestrator is launched with, in
 * service, a median of 48,000. Under 30,000 every launch of every week read above the target.
 */
export const TARGETS = { contextTokens: 300_000, generationMs: 2 * 3_600_000, firstTurnTokens: 60_000, lineToMergeMs: 3_600_000, toolSpendPercent: 20, unheldMs: 15 * 60_000, mergeToServiceMs: 2 * 3_600_000, firstCallTokens: 50_000 } as const

/** A cold rewrite: a turn's first call, after an idle gap, that wrote at least this many tokens to the prompt cache and wrote more than it read. */
export const COLD_REWRITE = { minWriteTokens: 10_000 } as const
/** The idle-gap buckets a cold rewrite is counted in, in minutes: under the first bound, up to the second included, above it. Around the cache's one-hour lifetime. */
export const IDLE_BUCKETS_MIN = [55, 65] as const

export interface GhResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}
export type Gh = (args: readonly string[]) => GhResult
/** `npm run -s <script> -- --json` run in a checkout: its status and what it printed. */
export type Check = (checkout: string, script: string) => GhResult

export interface ReportInput {
  readonly config: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly now: number
  /** The first of the seven Paris days; the seven ending today when absent. */
  readonly week: string | undefined
  /** The repositories the tool is made in; when empty, the deployed catalogue's, else the working directory's. */
  readonly tools: readonly string[]
  readonly cwd: string
  readonly gh: Gh
  /** Runs one of the tooling checkout's report scripts; the checkout is `cwd`. */
  readonly check: Check
  /** The `owner/name` a directory's git remote names. */
  readonly repositoryAt: (dir: string) => string | undefined
  /** This machine's name, as the export names it. */
  readonly machine?: string
  /** The other machines' day files, as the logs repository holds them; this machine alone when absent. */
  readonly others?: Others
}

/** The options of `report`, or what is wrong with them. */
export function parseOptions(args: readonly string[]): { week: string | undefined; tools: string[] } | string {
  const tools: string[] = []
  let week: string | undefined
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const value = args[i + 1]
    if (flag === '--week' && value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && addDays(value, 0) === value) week = value
    else if (flag === '--tool' && value !== undefined && /^[\w.-]+\/[\w.-]+$/.test(value)) tools.push(value)
    else return `${[flag, value].filter(x => x !== undefined).join(' ')}: expected --week <YYYY-MM-DD> or --tool <owner/name>`
  }
  return { week, tools }
}

const PARIS = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' })
const PARIS_MINUTE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const parisDay = (ms: number): string => PARIS.format(ms)
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const dayOf = (iso: string | undefined): string | undefined => (iso === undefined || !Number.isFinite(Date.parse(iso)) ? undefined : parisDay(Date.parse(iso)))

const pct = (part: number, whole: number): string => `${whole > 0 ? Math.round((100 * part) / whole) : 0} %`
const usd = (x: number): string => `$${x.toFixed(2)}`
const tok = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`)
const NA = (why: string): string => `n/a — ${why}`
const sum = (o: unknown): number => Object.values(record(o)).reduce<number>((n, v) => n + (num(v) ?? 0), 0)

interface Pending {
  day: string
  plugin: boolean
  hook: boolean
  /** What decided it: `plugin:<name>`, `hook`, `user`, and so on. */
  by: string | undefined
}
interface Session {
  /** The other machine it ran on; undefined for this one. */
  machine: string | undefined
  cwd: string | undefined
  project: string | undefined
  role: string | undefined
  /** The plan whose account the session ran on, the last its events name. */
  plan: string | undefined
  /** The window's per-turn costs, by the plan the session ran on at each turn. */
  planTurns: Map<string, number>
  /** The highest cumulative cost seen before the window, and up to its end. */
  before: number
  upTo: number | undefined
  /** The highest cumulative cost seen so far and when: a later event below it is a restart (a resumed session). */
  peak: { cost: number; at: number } | undefined
  restarted: boolean
  /** The per-turn costs of the window's turns: their sum, how many carried one, and whether one carried none. */
  turnCost: number
  turnCosted: number
  turnUncosted: boolean
  /** An event of the session fell in the window. */
  inside: boolean
  tokens: number
  life: number | undefined
  firstContext: number | undefined
  /** The session began in the window: its start is there, and it was not running then. */
  began: boolean
  /** A turn of the session ended and the session has not ended since, as read so far. */
  ran: boolean
  /** Launched by the orchestrator rather than by the operator. */
  spawned: boolean
  seenBefore: boolean
  live: boolean
  targets: Set<string>
  refused: Pending[]
  summarized: { day: string; all: number; plugin: number; hook: number; by: string[] } | undefined
}

const isPlugin = (decider: string | undefined): boolean => (decider ?? '').startsWith('plugin')
/** A hook of the settings (the operator's or the project's), which is no plugin of the tool. */
const isHook = (decider: string | undefined): boolean => decider === 'hook'

/** The roles a refusal is counted under, in the order the report prints them: the session names' roles, then `other` for any session of another role or of none. */
export const REFUSAL_ROLES: readonly string[] = [...Object.values(ROLES), 'other']
const roleOfRefusal = (role: string | undefined): string => REFUSAL_ROLES.find(r => r === role) ?? 'other'
const PLUGIN_NAME = new RegExp(LEARNING_CONTRACT.patterns.plugin)

/** The events of the store, folded into what the report needs. */
function gather(input: ReportInput, start: string, end: string, skipped: { n: number }, unit: UnitCosts, spend: Spend) {
  const sessions = new Map<string, Session>()
  const questions = new Map<string, number>()
  const turns: { session: string; tokens: number }[] = []
  /** The week's turns of the sessions' own loops, by who opened them. */
  const openers = new Map<string, number>()
  /** The waits of the week's answered questions. */
  const answered: number[] = []
  const calls = new Map<string, Map<string, Call>>()
  /** Each other machine's last event, as an ISO instant. */
  const reach = new Map<string, string>()
  const store = eventsDir(join(input.config, 'telemetry'))
  const files: { machine: string | undefined; read: () => string | undefined }[] = [
    ...dayFiles(store).map(name => ({ machine: undefined, read: () => readFileSync(join(store, name), 'utf8') })),
    ...(input.others?.machines ?? []).flatMap(m => m.days.map(name => ({ machine: m.machine, read: () => m.read(name) }))),
  ]
  for (const file of files) {
    const body = file.read()
    if (body === undefined) {
      skipped.n++
      continue
    }
    for (const line of body.split('\n')) {
      let e: Record<string, unknown>
      try {
        e = record(JSON.parse(line))
      } catch {
        if (line.trim() !== '') skipped.n++
        continue
      }
      const kind = text(e['event'])
      const id = text(e['session'])
      const day = dayOf(text(e['ts']))
      if (kind === undefined || id === undefined || day === undefined) continue
      // A turn end written by a module just loaded again in its session carries the session's whole cumulative cost
      // as its own, its collector's baseline lost: its own cost is what it adds to the highest figure seen before.
      const seen = sessions.get(id)?.peak?.cost
      const whole = num(e['cost_usd'])
      if (kind === 'turn_end' && seen !== undefined && seen > 0 && whole !== undefined && whole >= seen && num(e['turn_cost_usd']) === whole) e['turn_cost_usd'] = Math.round((whole - seen) * 1e9) / 1e9
      unit.add(e, day)
      spend.add(e, day)
      if (file.machine !== undefined && (text(e['ts']) ?? '') > (reach.get(file.machine) ?? '')) reach.set(file.machine, text(e['ts']) ?? '')
      const s = sessions.get(id) ?? { machine: file.machine, cwd: undefined, project: undefined, role: undefined, plan: undefined, planTurns: new Map<string, number>(), before: 0, upTo: undefined, peak: undefined, restarted: false, turnCost: 0, turnCosted: 0, turnUncosted: false, inside: false, tokens: 0, life: undefined, firstContext: undefined, began: false, ran: false, spawned: false, seenBefore: false, live: false, targets: new Set<string>(), refused: [], summarized: undefined }
      sessions.set(id, s)
      s.cwd = text(e['cwd']) ?? s.cwd
      s.project = text(e['project']) ?? s.project
      s.role = currentRole(text(e['role']) ?? '') || s.role
      s.plan = text(e['plan']) ?? s.plan
      if (kind === 'api_call') {
        // A subagent's call is its own loop's: it makes no turn of the session.
        if (e['agent'] !== undefined) continue
        // A call read by the live writer and again by a backfill is one: it is keyed by its message.
        const call = callOf(e)
        if (call !== undefined) (calls.get(id) ?? calls.set(id, new Map()).get(id))?.set(call.message, call)
        continue
      }
      const inWindow = day >= start && day <= end
      // A start written after a turn ended, the session not ended since, is a module loaded again in a running session: no new session.
      const reloaded = kind === 'session_start' && s.ran
      if (kind === 'turn_end' && e['agent'] === undefined) s.ran = true
      else if (kind === 'session_end') s.ran = false
      if (day < start) s.seenBefore = true
      if (kind === 'tool_call') s.live = true
      const cost = num(e['cost_usd'])
      if (cost !== undefined && day <= end) {
        const at = Date.parse(text(e['ts']) ?? '')
        // A later event under the highest cost so far is a restart of the host's cumulative figure, not a late line.
        // A host that reads turns ending together out of order may look like one: the session is then summed from
        // its per-turn costs, which are exact, or n/a, never a wrong figure.
        if (s.peak !== undefined && cost < s.peak.cost && at > s.peak.at) s.restarted = true
        if (s.peak === undefined || cost >= s.peak.cost) s.peak = { cost, at }
        if (day < start) s.before = Math.max(s.before, cost)
        s.upTo = Math.max(s.upTo ?? 0, cost)
      }
      if (!inWindow) continue
      s.inside = true
      if (kind === 'session_start' && !reloaded) {
        s.began = true
        s.spawned ||= e['spawned'] === true
      }
      const waited = kind === 'question' ? num(e['wait_ms']) : undefined
      // A round question withdrawn or closed has a wait too, and no answer.
      if (waited !== undefined && (e['source'] === 'ask_user' || e['status'] === 'answered')) answered.push(waited)
      if (kind === 'turn_end') {
        // A turn with no figure of its own (the host gave none) leaves a sum of the window's turns incomplete.
        const turnCost = num(e['turn_cost_usd'])
        if (turnCost === undefined) s.turnUncosted = true
        else {
          s.turnCost += turnCost
          s.turnCosted++
          // A turn is spent on the plan the session runs on then: a session resumed on the other plan splits.
          s.planTurns.set(s.plan ?? 'unknown', (s.planTurns.get(s.plan ?? 'unknown') ?? 0) + turnCost)
        }
        const context = num(e['context_tokens'])
        if (context !== undefined) turns.push({ session: id, tokens: context })
        const opener = text(e['agent']) === undefined ? text(e['opened_by']) : undefined
        if (opener !== undefined) openers.set(opener, (openers.get(opener) ?? 0) + 1)
        s.firstContext ??= context
      } else if (kind === 'tool_call') {
        if (e['outcome'] === 'refused') s.refused.push({ day, plugin: isPlugin(text(e['decided_by'])), hook: isHook(text(e['decided_by'])), by: text(e['decided_by']) })
        const target = record(e['target'])
        if (text(target['repo']) !== undefined && num(target['pr']) !== undefined) s.targets.add(`${text(target['repo'])}#${num(target['pr'])}`.toLowerCase())
      } else if (kind === 'question' && e['source'] === 'ask_user') {
        questions.set(day, (questions.get(day) ?? 0) + 1)
      } else if (kind === 'session_end' || kind === 'session_summary') {
        s.tokens = Math.max(s.tokens, sum(e['totals']))
        const started = Date.parse(text(e['started']) ?? '')
        const life = kind === 'session_end' ? num(e['duration_ms']) : Date.parse(text(e['ended']) ?? '') - started
        if (life !== undefined && Number.isFinite(life)) s.life = life
        if (kind === 'session_summary') {
          const refusals = Object.entries(record(e['refusals']))
          s.summarized = { day, all: refusals.reduce((n, [, v]) => n + (num(v) ?? 0), 0), plugin: refusals.reduce((n, [k, v]) => n + (isPlugin(k) ? (num(v) ?? 0) : 0), 0), hook: refusals.reduce((n, [k, v]) => n + (isHook(k) ? (num(v) ?? 0) : 0), 0), by: refusals.filter(([, v]) => (num(v) ?? 0) > 0).map(([k]) => k) }
        }
      }
    }
  }
  return { sessions, questions, turns, calls, answered, openers, reach }
}

/** What the report reads of an `api_call` event: when it began, its prompt, and what it read and wrote of the prompt cache. */
interface Call {
  message: string
  prompt: string
  start: number
  end: number
  read: number
  write: number
  /** Everything it read: the fresh input and both sides of the cache. */
  context: number
}

function callOf(e: Record<string, unknown>): Call | undefined {
  const [message, prompt, start] = [text(e['message']), text(e['prompt']), Date.parse(text(e['ts']) ?? '')]
  if (message === undefined || prompt === undefined || !Number.isFinite(start)) return undefined
  const usage = record(e['usage'])
  const end = Date.parse(text(e['end']) ?? '')
  const [read, write] = [num(usage['cache_read_input_tokens']) ?? 0, num(usage['cache_creation_input_tokens']) ?? 0]
  return { message, prompt, start, end: Number.isFinite(end) ? Math.max(start, end) : start, read, write, context: (num(usage['input_tokens']) ?? 0) + read + write }
}

/**
 * The cold-rewrite line, computed from the calls' times: a turn is the calls of a session under one
 * prompt, its first call's idle gap runs from the end of the session's previous call to its start
 * (the session's first call has none), and the first calls of the window that wrote at least
 * `COLD_REWRITE.minWriteTokens` and more than they read are counted per session role with the tokens
 * they wrote, by the gap's bucket.
 */
function coldRewrites(calls: ReadonlyMap<string, ReadonlyMap<string, Call>>, roleOf: (session: string) => string, inWindow: (start: number) => boolean): string {
  const [low, high] = IDLE_BUCKETS_MIN
  const bucket = (ms: number): number => (ms < low * 60_000 ? 0 : ms <= high * 60_000 ? 1 : 2)
  const labels = [`<${low} min`, `${low}-${high} min`, `>${high} min`]
  const roles = new Map<string, { firsts: number; cold: { count: number; tokens: number }[] }>()
  for (const [session, byMessage] of calls) {
    let previous: Call | undefined
    for (const call of [...byMessage.values()].sort((a, b) => a.start - b.start)) {
      if (previous !== undefined && previous.prompt !== call.prompt && inWindow(call.start)) {
        const role = roleOf(session)
        const r = roles.get(role) ?? { firsts: 0, cold: labels.map(() => ({ count: 0, tokens: 0 })) }
        roles.set(role, r)
        r.firsts++
        const cold = r.cold[bucket(Math.max(0, call.start - previous.end))]
        if (cold !== undefined && call.write >= COLD_REWRITE.minWriteTokens && call.write > call.read) {
          cold.count++
          cold.tokens += call.write
        }
      }
      previous = call
    }
  }
  if (roles.size === 0) return NA('no api_call event in the week holds a turn after an idle gap (a past week: `telemetry.ts backfill --calls <transcript>...`)')
  const parts = [...roles].sort(([a], [b]) => (a < b ? -1 : 1)).map(([role, r]) => {
    const count = r.cold.reduce((n, c) => n + c.count, 0)
    const written = r.cold.reduce((n, c) => n + c.tokens, 0)
    return `${role} ${count} of ${r.firsts} (${tok(written)} written; ${r.cold.map((c, i) => `${labels[i]} ${c.count} (${tok(c.tokens)})`).join(', ')})`
  })
  return `${parts.join('; ')} — a turn's first call after an idle gap that wrote ≥ ${tok(COLD_REWRITE.minWriteTokens)} and more than it read, per session role`
}

/** The time each session role spent between a turn's last call and the next turn's first, over the turns that began in the week. */
function idleBetweenTurns(calls: ReadonlyMap<string, ReadonlyMap<string, Call>>, roleOf: (session: string) => string, inWindow: (start: number) => boolean): string {
  const gaps = new Map<string, number[]>()
  for (const [session, byMessage] of calls) {
    let previous: Call | undefined
    for (const call of [...byMessage.values()].sort((a, b) => a.start - b.start)) {
      if (previous !== undefined && previous.prompt !== call.prompt && inWindow(call.start)) gaps.set(roleOf(session), [...(gaps.get(roleOf(session)) ?? []), Math.max(0, call.start - previous.end)])
      previous = call
    }
  }
  if (gaps.size === 0) return NA('no api_call event of the week holds a turn after an earlier one')
  return [...gaps].sort(([a], [b]) => (a < b ? -1 : 1)).map(([role, xs]) => `${role} median ${span(median(xs) ?? 0)} over ${xs.length} gaps (total ${span(xs.reduce((a, b) => a + b, 0))})`).join('; ')
}

/** The files of a directory of the orchestrator's module, read by `parse`; a file `parse` refuses is left out. */
function filesOf<T>(dir: string, parse: (body: string) => T, skipped: { n: number }, suffix = ''): { name: string; value: T }[] {
  let names: string[]
  try {
    // A directory also holds files of other kinds (the measure directory's `.brief` pointers): no damage.
    names = readdirSync(dir).filter(name => name.endsWith(suffix))
  } catch {
    return []
  }
  return names.flatMap(name => {
    try {
      const body = readFileSync(join(dir, name), 'utf8')
      // The module empties the measure file of a closed session: that is no damage.
      return body.trim() === '' ? [] : [{ name, value: parse(body) }]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EISDIR') skipped.n++
      return []
    }
  })
}
const json = (body: string): unknown => JSON.parse(body)

/** The refusals the learning journals hold, each with its guard source and its Paris day: `<config>/<plugin>/journal/*.json`, read as the learning plugin reads them. */
function journalRefusals(config: string, skipped: { n: number }): { found: { plugin: string; code: string; day: string | undefined }[]; journals: Set<string>; since: Map<string, string> } {
  const found: { plugin: string; code: string; day: string | undefined }[] = []
  const journals = new Set<string>()
  /** A journal that has dropped events (its fold file holds them): the time of the oldest it keeps. */
  const since = new Map<string, string>()
  let plugins: string[]
  try {
    plugins = readdirSync(config)
  } catch (error) {
    // No configuration directory holds no journal; one that cannot be read is a gap the heading counts.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') skipped.n++
    return { found, journals, since }
  }
  for (const name of plugins.filter(n => PLUGIN_NAME.test(n))) {
    const dir = journalDir(config, name)
    if (!existsSync(dir)) continue
    journals.add(name)
    let files: string[]
    try {
      files = readdirSync(dir)
    } catch {
      skipped.n++
      continue
    }
    const oldest = files.flatMap(f => journalEntryOf(f)?.at ?? []).sort()[0]
    if (files.includes(JOURNAL_FOLD_FILE) && oldest !== undefined) since.set(name, oldest)
    for (const file of files.filter(f => f.endsWith('.json') && f !== JOURNAL_FOLD_FILE)) {
      try {
        const event = parseJournalEvent(JSON.parse(readFileSync(join(dir, file), 'utf8')))
        if (event === undefined) skipped.n++
        else if (!('fact' in event) && event.kind === 'refusal') found.push({ plugin: event.source.plugin, code: event.source.code, day: dayOf(event.at) })
      } catch {
        skipped.n++
      }
    }
  }
  return { found, journals, since }
}

/** A record's real path, so that a link to it is the same record; a path that does not resolve keeps its spelling, as a record that is gone holds no row. */
function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** A dispatch row with its times in ms, `closed` for a closed one only. */
interface DispatchRow {
  readonly row: Row
  /** The record that holds it: a row id is unique within one. */
  readonly record: string
  /** When that record was last written. */
  readonly written: number
  readonly opened: number
  readonly closed: number | undefined
}

/** A record nothing wrote for this long is no longer worked: its open rows are said apart. */
export const RECORD_IDLE_MS = 30 * 24 * 3_600_000

/** The rows of every dispatch record the registry points at, the ledger lines left out. */
function dispatchRows(module: string, skipped: { n: number }): DispatchRow[] {
  const paths = new Set<string>()
  for (const { value } of filesOf(join(module, RECORDS_DIR), body => body, skipped)) {
    for (const path of value.split('\n')) if (path.trim() !== '') paths.add(realPath(path.trim()))
  }
  const rows: DispatchRow[] = []
  for (const path of paths) {
    let body = ''
    let written = 0
    try {
      body = readFileSync(path, 'utf8')
      written = statSync(path).mtimeMs
    } catch { /* a record that is gone holds no row */ }
    for (const line of body.split('\n')) {
      try {
        const row = record(JSON.parse(line))
        const [opened, closed] = [Date.parse(text(row['opened']) ?? ''), Date.parse(text(row['closed']) ?? '')]
        if (row['state'] === 'closed' && Number.isFinite(opened) && Number.isFinite(closed)) rows.push({ row, record: path, written, opened, closed })
        else if (row['state'] === 'open' && Number.isFinite(opened)) rows.push({ row, record: path, written, opened, closed: undefined })
      } catch { /* a line that is no row */ }
    }
  }
  return rows
}

/** A compaction, read from two turn ends in a row: a context of `COMPACTED_FROM` tokens or more that fell to `COMPACTED_TO` of itself or less. */
const COMPACTED_FROM = 100_000
const COMPACTED_TO = 0.6

/**
 * The compactions of the week, by role, with the median context before and after: what the relief in place of an
 * orchestrator, the host's own compaction and `/compact` leave in the turn ends, in the order the store holds them.
 */
export function compactionLine(turns: readonly { session: string; tokens: number }[], roleOf: (session: string) => string): string {
  const last = new Map<string, number>()
  const byRole = new Map<string, { before: number[]; after: number[] }>()
  for (const turn of turns) {
    const before = last.get(turn.session)
    if (before !== undefined && before >= COMPACTED_FROM && turn.tokens <= COMPACTED_TO * before) {
      const seen = byRole.get(roleOf(turn.session)) ?? { before: [], after: [] }
      seen.before.push(before)
      seen.after.push(turn.tokens)
      byRole.set(roleOf(turn.session), seen)
    }
    last.set(turn.session, turn.tokens)
  }
  const all = [...byRole.values()].reduce((n, seen) => n + seen.before.length, 0)
  const each = [...byRole].sort((a, b) => b[1].before.length - a[1].before.length || (a[0] < b[0] ? -1 : 1))
    .map(([role, seen]) => `${role} ${seen.before.length} (median ${tok(median(seen.before) ?? 0)} → ${tok(median(seen.after) ?? 0)})`).join(', ')
  return `  compactions: ${all} read in the week's turn ends (a context of ${tok(COMPACTED_FROM)} or more that fell to ${COMPACTED_TO * 100} % of itself or less)${all === 0 ? '' : `: ${each}`}`
}

/**
 * Two figures of drift, said and never judged: who opens the turns (him, or a plugin's module: `opened_by`, read from the
 * transcript, opening.ts), and how many rows
 * stand open against how many the week opened and closed.
 */
export function driftLines(openers: ReadonlyMap<string, number>, rows: readonly { row: Record<string, unknown>; opened: number; closed: number | undefined; record?: string; written?: number }[], inWindow: (day: string) => boolean, now = 0): string[] {
  const all = [...openers.values()].reduce((n, count) => n + count, 0)
  const his = openers.get('operator') ?? 0
  const byPlugins = openers.get('module') ?? 0
  const each = [...openers].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([by, count]) => `${by} ${count}`).join(', ')
  const opened = rows.filter(r => inWindow(parisDay(r.opened)))
  const classes = new Map<string, number>()
  for (const r of opened) classes.set(text(r.row['class']) ?? 'no class', (classes.get(text(r.row['class']) ?? 'no class') ?? 0) + 1)
  const byClass = [...classes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([name, count]) => `${name} ${count}`).join(', ')
  // The open rows of the records nothing wrote for a month: a list no session works, counted apart from the live one.
  const idle = rows.filter(r => r.closed === undefined && r.written !== undefined && now - r.written > RECORD_IDLE_MS)
  const apart = idle.length === 0 ? '' : ` (${idle.length} of them in ${new Set(idle.map(r => r.record)).size} records nothing wrote for ${Math.round(RECORD_IDLE_MS / (24 * 3_600_000))} days)`
  return [
    'drift',
    `  turns by who opened them: ${all === 0 ? NA('no turn_end of the week says who opened it') : `${his} by him, ${byPlugins} by a plugin's module, of ${all} (${each})`}`,
    `  dispatch rows: ${rows.filter(r => r.closed === undefined).length} open now${apart}; the week opened ${opened.length}${opened.length === 0 ? '' : ` (${byClass})`} and closed ${rows.filter(r => r.closed !== undefined && inWindow(parisDay(r.closed))).length}`,
  ]
}

/** The deploy state of the catalogue under the configuration directory, or why there is none. */
function deployState(config: string): { state: DeployState } | { why: string } {
  const path = join(config, DEPLOYS_DIR, DEPLOY_MARKETPLACE, DEPLOY_STATE_FILE)
  try {
    return { state: parseDeployState(readFileSync(path, 'utf8')) }
  } catch (error) {
    return { why: (error as NodeJS.ErrnoException).code === 'ENOENT' ? `no deploy state (${path})` : `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * Figure 2 for the deployed repository: from a pull request's merge to the first install of a commit
 * that holds it, a commit of main holding every merge made before its own.
 */
function mergeToService(state: DeployState, listed: readonly Record<string, unknown>[], inWindow: (day: string | undefined) => boolean): string {
  const mergedAt = new Map<string, number>()
  for (const pr of listed) {
    const commit = text(record(pr['mergeCommit'])['oid'])
    if (commit !== undefined) mergedAt.set(commit, Date.parse(text(pr['mergedAt']) ?? ''))
  }
  const installs = state.history.map(entry => ({ at: Date.parse(entry.at), holds: mergedAt.get(entry.commit) })).sort((a, b) => a.at - b.at)
  const delays: number[] = []
  let waiting = 0
  for (const pr of listed.filter(row => inWindow(dayOf(text(row['mergedAt']))))) {
    const merged = Date.parse(text(pr['mergedAt']) ?? '')
    const install = installs.find(i => i.holds !== undefined && i.holds >= merged && i.at >= merged)
    if (install === undefined) waiting++
    else delays.push(install.at - merged)
  }
  if (delays.length === 0) return NA(waiting === 0 ? 'no pull request of it merged in the week' : `none of the ${waiting} merged in the week is in an install this machine records`)
  return `${state.repo} on this machine: median ${span(median(delays) ?? 0)}, longest ${span(Math.max(...delays))} over ${delays.length} pull requests merged in the week, ${waiting} not installed yet (target ≤ ${span(TARGETS.mergeToServiceMs)}; other repositories: n/a, no log records their deploys)`
}

/** Figure 8 between installs: the prompt tokens of the commit installed when the week began, or of its first install, against its last. */
function promptTokensFigure(state: DeployState, start: string, end: string): string {
  const weighed = state.history.flatMap(entry => (entry.promptTokens === undefined ? [] : [{ day: dayOf(entry.at) ?? '', at: Date.parse(entry.at), tokens: entry.promptTokens }])).sort((a, b) => a.at - b.at)
  const within = weighed.filter(w => w.day >= start && w.day <= end)
  const [first, last] = [weighed.filter(w => w.day < start).at(-1) ?? within[0], within.at(-1)]
  if (first === undefined || last === undefined) return NA('no install of the week records its prompt tokens: the deploy records them from this change on')
  const net = last.tokens - first.tokens
  return `${first.tokens} → ${last.tokens}, net ${net > 0 ? '+' : ''}${net} over the week's ${within.length} installs (target net ≤ 0; briefs and hook text are not counted)`
}

function ghJson(gh: Gh, args: readonly string[], limit: number): unknown[] | string {
  const r = gh([...args, '--limit', String(limit)])
  if (r.status !== 0) return `gh ${args.slice(0, 2).join(' ')} ${args[3] ?? ''} failed: ${r.stderr.trim().split('\n')[0] ?? ''}`.trim()
  try {
    const value: unknown = JSON.parse(r.stdout)
    if (!Array.isArray(value)) return 'gh answered something else than a list'
    return value.length >= limit ? `the listing reached its limit of ${limit}, the week may be cut` : value
  } catch {
    return 'gh answered no JSON'
  }
}

/** Scheduled runs are read this far back to date a red streak. */
const NIGHTS_READ = 100

/**
 * Why a run that is not green is not: its jobs that failed or were cut while running, apart from those that never ran
 * (no step: the forge gave them no runner, seen on six of ten nights in December 2026, each time on macOS). Nothing
 * when its jobs cannot be read.
 */
function notGreen(gh: Gh, repo: string, run: Record<string, unknown>): string {
  const id = num(run['databaseId'])
  if (id === undefined) return ''
  const r = gh(['run', 'view', String(id), '-R', repo, '--json', 'jobs'])
  if (r.status !== 0) return ''
  let jobs: Record<string, unknown>[]
  try {
    const listed: unknown = record(JSON.parse(r.stdout))['jobs']
    if (!Array.isArray(listed)) return ''
    jobs = listed.map(record)
  } catch {
    return ''
  }
  // The gate job, named as the workflow, fails with the others: it is not one of them.
  const ended = jobs.filter(j => j['name'] !== 'ci' && (j['conclusion'] === 'failure' || j['conclusion'] === 'cancelled' || j['conclusion'] === 'timed_out'))
  const unrun = ended.filter(j => Array.isArray(j['steps']) && j['steps'].length === 0).length
  const failed = ended.length - unrun
  return failed + unrun === 0 ? '' : ` (${failed} jobs failed, ${unrun} got no runner)`
}

/** The last completed scheduled run of a repository's main and, when not green (cancelled included), why and the first night after the last green one. */
function lastNight(gh: Gh, repo: string): string {
  const r = gh(['run', 'list', '-R', repo, '--branch', 'main', '--workflow', 'ci.yml', '--event', 'schedule', '--json', 'conclusion,status,createdAt,databaseId', '--limit', String(NIGHTS_READ)])
  if (r.status !== 0) return NA(`gh run list failed: ${r.stderr.trim().split('\n')[0] ?? ''}`)
  let listed: unknown
  try {
    listed = JSON.parse(r.stdout)
  } catch {
    return NA('gh answered no JSON')
  }
  if (!Array.isArray(listed)) return NA('gh answered something else than a list')
  // gh lists the newest first; a run still going has no conclusion yet.
  const runs = listed.map(record).filter(x => x['status'] === 'completed')
  const [last] = runs
  if (last === undefined) return NA('no completed scheduled run')
  const day = (run: Record<string, unknown> | undefined): string => dayOf(text(run?.['createdAt'])) ?? 'n/a'
  const said = `${text(last['conclusion']) ?? 'no conclusion'} on ${day(last)}`
  if (last['conclusion'] === 'success') return said
  const green = runs.findIndex(x => x['conclusion'] === 'success')
  return `${said}${notGreen(gh, repo, last)}, red since ${day(runs[(green === -1 ? runs.length : green) - 1])}${green === -1 ? ` or earlier (no green one in the ${runs.length} listed)` : ''}`
}

/** The runs of a repository read for its lines of the week: gh lists a thousand at most for one span of days. */
export const CI_RUNS_READ = 1000
/** The workflows a repository's lines of CI detail, the heaviest in minutes first. */
export const CI_WORKFLOWS = 4
/** The pages of a repository's issue events read for what started its runs again: a hundred events each, the newest first. */
export const CI_EVENT_PAGES = 30
/** A run is started by the pull request event it follows by at most the first, or precedes by the second (both dated to the second). */
const CI_EVENT_AFTER_MS = 30_000
const CI_EVENT_BEFORE_MS = 1_000
/** Events as near a run as its nearest, to this, are told apart by their cause, not by their distance. */
const CI_EVENT_TIE_MS = 5_000
/** The labels named for the runs a label started, the most runs first. */
const CI_LABELS = 3
const CI_RUN_FIELDS = 'workflowName,event,conclusion,createdAt,startedAt,updatedAt,headSha,headBranch'
/** What `gh api` keeps of a page of issue events: how many it holds, its oldest, and the events that start a pull request's runs with no new commit. */
const CI_EVENTS_JQ = '{n: length, oldest: (.[-1].created_at // null), kept: [.[] | select(.event == "labeled" or .event == "unlabeled" or .event == "ready_for_review" or .event == "reopened" or .event == "closed") | {at: .created_at, pr: .issue.number, event, label: (.label.name // null)}]}'

/** One span of a repository's runs as gh lists them, or why there is none. */
function runsListed(gh: Gh, repo: string, created: string): Record<string, unknown>[] | string {
  const r = gh(['run', 'list', '-R', repo, '--created', created, '--json', CI_RUN_FIELDS, '--limit', String(CI_RUNS_READ)])
  if (r.status !== 0) return `gh run list failed: ${r.stderr.trim().split('\n')[0] ?? ''}`
  try {
    const listed: unknown = JSON.parse(r.stdout)
    return Array.isArray(listed) ? listed.map(record) : 'gh answered something else than a list'
  } catch {
    return 'gh answered no JSON'
  }
}

/** The week's runs: one listing, or a listing a day when the week holds more than one answers. `cut`: a day held more still, its newest are read. */
function weekRuns(gh: Gh, repo: string, start: string, end: string): { runs: Record<string, unknown>[]; cut: boolean } | string {
  const whole = runsListed(gh, repo, `${start}..${end}`)
  if (typeof whole === 'string' || whole.length < CI_RUNS_READ) return typeof whole === 'string' ? whole : { runs: whole, cut: false }
  const runs: Record<string, unknown>[] = []
  let cut = false
  for (let day = start; day <= end; day = addDays(day, 1)) {
    const listed = runsListed(gh, repo, day)
    if (typeof listed === 'string') return listed
    cut ||= listed.length >= CI_RUNS_READ
    runs.push(...listed)
  }
  return { runs, cut }
}

/** An event of a pull request that starts its runs with no new commit: its opening at a head another one ran, a reopening, leaving draft, its closing, a label put or taken off. */
interface PullEvent { readonly at: number; readonly pr: number; readonly cause: CiCause; readonly label: string | undefined; readonly off?: boolean }
/** What starts a run again at one head, in the order a run is given one when several events stand as near: a workflow runs on a label only when it says so. */
const CI_CAUSES = ['opened', 'reopened', 'leaving draft', 'closing', 'by a label'] as const
const CI_CAUSE_OF: Readonly<Record<string, CiCause>> = { ready_for_review: 'leaving draft', reopened: 'reopened', closed: 'closing', labeled: 'by a label', unlabeled: 'by a label' }
type CiCause = typeof CI_CAUSES[number]

/** Those events since `since` (ms), read a page at a time until one is older; `back`: the pages ran out first, the day they reach. */
function pullEvents(gh: Gh, repo: string, since: number): { events: PullEvent[]; back: string | undefined } | string {
  const events: PullEvent[] = []
  for (let page = 1; page <= CI_EVENT_PAGES; page++) {
    const r = gh(['api', `repos/${repo}/issues/events?per_page=100&page=${page}`, '--jq', CI_EVENTS_JQ])
    if (r.status !== 0) return `gh api failed: ${r.stderr.trim().split('\n')[0] ?? ''}`
    let body: Record<string, unknown>
    try {
      body = record(JSON.parse(r.stdout))
    } catch {
      return 'gh answered no JSON'
    }
    for (const kept of Array.isArray(body['kept']) ? body['kept'].map(record) : []) {
      const [at, pr, event] = [Date.parse(text(kept['at']) ?? ''), num(kept['pr']), text(kept['event'])]
      const cause = CI_CAUSE_OF[event ?? '']
      if (!Number.isFinite(at) || pr === undefined || cause === undefined) continue
      events.push({ at, pr, cause, label: cause === 'by a label' ? text(kept['label']) : undefined, off: event === 'unlabeled' })
    }
    const oldest = Date.parse(text(body['oldest']) ?? '')
    if ((num(body['n']) ?? 0) < 100 || !Number.isFinite(oldest) || oldest < since) return { events, back: undefined }
    if (page === CI_EVENT_PAGES) return { events, back: dayOf(text(body['oldest'])) }
  }
  return { events, back: undefined }
}

/** The pull requests of each head branch, among those updated since `start`, and the opening of each. */
function pullsByBranch(gh: Gh, repo: string, start: string): { by: Map<string, number[]>; opened: PullEvent[] } | string {
  const listed = ghJson(gh, ['pr', 'list', '-R', repo, '--state', 'all', '--search', `updated:>=${start}`, '--json', 'number,headRefName,createdAt'], 1000)
  if (typeof listed === 'string') return listed
  const by = new Map<string, number[]>()
  const opened: PullEvent[] = []
  for (const pull of listed.map(record)) {
    const [branch, number, at] = [text(pull['headRefName']), num(pull['number']), Date.parse(text(pull['createdAt']) ?? '')]
    if (branch === undefined || number === undefined) continue
    by.set(branch, [...(by.get(branch) ?? []), number])
    if (Number.isFinite(at)) opened.push({ at, pr: number, cause: 'opened', label: undefined })
  }
  return { by, opened }
}

interface CiRun { readonly workflow: string; readonly pull: boolean; readonly conclusion: string | undefined; readonly created: number; readonly minutes: number | undefined; readonly head: string; readonly branch: string; readonly again: boolean }

const ciMinutes = (runs: readonly CiRun[]): string => `${Math.round(runs.reduce((sum, run) => sum + (run.minutes ?? 0), 0))} min`

/**
 * What a repository's CI ran from `start` to `end`, in figures with no threshold. The first line: its runs, those of pull
 * requests, those cancelled, the median duration of those that finished, and the pull request runs past the first of a
 * workflow at one head (started again with no new commit). Then a line a workflow, the heaviest in minutes first: its
 * runs, its minutes, and its runs again at one head by what started them, read from the pull requests' events: a label
 * (the labels named, a readiness gate's among them), leaving draft, a reopening, a closing, a pull request opened at a
 * head another one ran, anything else (a re-run request, an edit). A week of more runs than gh lists at once is read a day at a time.
 * The bill is the github tool's `ci-cost`.
 */
export function ciLines(gh: Gh, repo: string, start: string, end: string): string[] {
  const read = weekRuns(gh, repo, start, end)
  if (typeof read === 'string') return [NA(read)]
  if (read.runs.length === 0) return ['no run']
  // A pull request run past the first of its workflow at one head is one again, the oldest read first.
  const heads = new Set<string>()
  const runs: CiRun[] = read.runs.map(x => ({ x, created: Date.parse(text(x['createdAt']) ?? '') })).sort((a, b) => a.created - b.created).map(({ x, created }) => {
    const [minutes, conclusion] = [(Date.parse(text(x['updatedAt']) ?? '') - Date.parse(text(x['startedAt']) ?? '')) / 60_000, text(x['conclusion'])]
    const ended = conclusion === 'success' || conclusion === 'failure' || conclusion === 'cancelled'
    const [workflow, pull, head] = [text(x['workflowName']) ?? '', text(x['event'])?.startsWith('pull_request') === true, text(x['headSha']) ?? '']
    const again = pull && heads.has(`${workflow}\n${head}`)
    if (pull) heads.add(`${workflow}\n${head}`)
    return { workflow, pull, conclusion, created, minutes: ended && Number.isFinite(minutes) && minutes >= 0 ? minutes : undefined, head, branch: text(x['headBranch']) ?? '', again }
  })
  const middle = median(runs.flatMap(x => (x.minutes !== undefined && x.conclusion !== 'cancelled' ? [x.minutes] : [])))
  const count = runs.filter(x => x.again).length
  const out = [[
    `${runs.length} runs${read.cut ? ` (a day holds more than the ${CI_RUNS_READ} gh lists: its newest)` : ''}`,
    `${runs.filter(x => x.pull).length} of pull requests`,
    `${runs.filter(x => x.conclusion === 'cancelled').length} cancelled`,
    middle === undefined ? 'none finished' : `median ${middle.toFixed(1)} min`,
    `${count} again at one head`,
  ].join(', ')]
  const since = Date.parse(`${start}T00:00:00Z`) - 86_400_000
  const pulls = count === 0 ? { by: new Map<string, number[]>(), opened: [] } : pullsByBranch(gh, repo, addDays(start, -1))
  const events = count === 0 ? { events: [], back: undefined } : typeof pulls === 'string' ? pulls : pullEvents(gh, repo, since)
  const workflows = [...new Set(runs.map(x => x.workflow))].map(name => ({ name, own: runs.filter(x => x.workflow === name) }))
    .sort((a, b) => b.own.reduce((sum, x) => sum + (x.minutes ?? 0), 0) - a.own.reduce((sum, x) => sum + (x.minutes ?? 0), 0) || a.name.localeCompare(b.name))
  for (const { name, own } of workflows.slice(0, CI_WORKFLOWS)) {
    const repeated = own.filter(x => x.again)
    let line = `  ${name === '' ? 'unnamed workflow' : name}: ${own.length} runs, ${ciMinutes(own)}`
    if (repeated.length > 0) line += `; ${repeated.length} again at one head, ${ciMinutes(repeated)}: ${typeof events === 'string' || typeof pulls === 'string' ? NA(`what started them, ${typeof events === 'string' ? events : ''}`) : startedBy(own.filter(x => x.pull), pulls.by, [...pulls.opened, ...events.events])}`
    out.push(line)
  }
  if (workflows.length > CI_WORKFLOWS) out.push(`  ${workflows.length - CI_WORKFLOWS} lighter workflows not listed`)
  if (typeof events !== 'string' && events.back !== undefined) out.push(`  the events of its pull requests are read back to ${events.back}: an older run counts as other`)
  return out
}

/**
 * A workflow's runs again at one head by what started each: an event of its pull request that stands near, one a run
 * while there are enough, the first run of a head taking its own. Of several as near as the nearest, a cause the workflow
 * shows it runs on (a run of its own with no other cause near) comes first, then the first cause of CI_CAUSES, then the
 * nearest, then a label put before one taken off: more workflows run on the first.
 */
function startedBy(runs: readonly CiRun[], pulls: ReadonlyMap<string, number[]>, events: readonly PullEvent[]): string {
  const far = (run: CiRun, e: PullEvent): number => Math.abs(run.created - e.at)
  const nearOf = (run: CiRun, from: readonly PullEvent[]): PullEvent[] => {
    const nearest = Math.min(...from.map(e => far(run, e)))
    return from.filter(e => far(run, e) <= nearest + CI_EVENT_TIE_MS)
  }
  const candidates = new Map(runs.map(run => {
    const numbers = pulls.get(run.branch) ?? []
    return [run, events.filter(e => numbers.includes(e.pr) && run.created - e.at <= CI_EVENT_AFTER_MS && e.at - run.created <= CI_EVENT_BEFORE_MS)] as const
  }))
  const shown = new Set<CiCause>()
  for (const [run, near] of candidates) {
    const causes = new Set(nearOf(run, near).map(e => e.cause))
    if (causes.size === 1) for (const cause of causes) shown.add(cause)
  }
  const taken = new Set<PullEvent>()
  const causes = new Map<string, CiRun[]>()
  const labels = new Map<string, number>()
  for (const [run, near] of candidates) {
    const free = near.some(e => !taken.has(e)) ? near.filter(e => !taken.has(e)) : near
    const [event] = nearOf(run, free).sort((x, y) => Number(shown.has(y.cause)) - Number(shown.has(x.cause)) || CI_CAUSES.indexOf(x.cause) - CI_CAUSES.indexOf(y.cause)
      || far(run, x) - far(run, y) || Number(x.off === true) - Number(y.off === true))
    if (event !== undefined) taken.add(event)
    if (!run.again) continue
    const cause = event?.cause ?? 'other'
    causes.set(cause, [...(causes.get(cause) ?? []), run])
    if (event?.label !== undefined) labels.set(event.label, (labels.get(event.label) ?? 0) + 1)
  }
  const named = [...labels].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
  const labelled = `${named.slice(0, CI_LABELS).map(([label, n]) => `${label} ${n}`).join(', ')}${named.length > CI_LABELS ? `, ${named.length - CI_LABELS} more` : ''}`
  return [...causes].sort((x, y) => y[1].length - x[1].length || x[0].localeCompare(y[0]))
    .map(([cause, own]) => `${own.length} ${cause}, ${ciMinutes(own)}${cause === 'by a label' ? ` (${labelled})` : ''}`).join('; ')
}

/** The JSON a script of the checkout printed, or why there is none. A script that fails with figures still prints them: only a missing or unparsable answer is n/a. */
function checkJson(input: ReportInput, script: string): Record<string, unknown> | string {
  const r = input.check(input.cwd, script)
  try {
    const value: unknown = JSON.parse(r.stdout)
    if (Array.isArray(value) || typeof value !== 'object' || value === null) return `npm run ${script} answered something else than an object`
    return record(value)
  } catch {
    return `npm run ${script} in ${input.cwd} printed no JSON${r.stderr.trim() === '' ? '' : `: ${r.stderr.trim().split('\n')[0]}`}`
  }
}

/** The three lines the checks that report, not block, add to the week: prompt budgets, duplicates, rules held by prose alone. */
function checkLines(input: ReportInput): string[] {
  const prompts = checkJson(input, 'prompts')
  const rules = checkJson(input, 'rules')
  const lines: string[] = []
  const budgets = typeof prompts === 'string' ? undefined : Object.entries(record(prompts['budgets'])).map(([plugin, b]) => ({ plugin, tokens: num(record(b)['tokens']), budget: num(record(b)['budget']) }))
  if (typeof prompts === 'string') lines.push(`prompt budgets: ${NA(prompts)}`)
  else if (budgets === undefined || budgets.length === 0 || budgets.some(b => b.tokens === undefined)) lines.push(`prompt budgets: ${NA('npm run prompts listed no plugin or a plugin without its tokens')}`)
  else {
    const figure = (b: (typeof budgets)[number]): string => `${b.plugin} ${b.tokens}/${b.budget ?? 'no budget'}`
    const over = budgets.filter(b => b.budget === undefined || (b.tokens ?? 0) > b.budget)
    const within = budgets.filter(b => !over.includes(b))
    lines.push(`prompt budgets: ${over.length === 0 ? `all ${budgets.length} ${budgets.length === 1 ? 'plugin' : 'plugins'} within their budget` : `${over.length} of ${budgets.length} ${budgets.length === 1 ? 'plugin' : 'plugins'} over their budget (${over.map(figure).join(', ')})`}${within.length === 0 ? '' : `${over.length === 0 ? ' ' : '; within: '}(${within.map(figure).join(', ')})`}`)
  }
  const dupes = typeof prompts === 'string' ? undefined : record(prompts['duplicates'])
  const [count, ceiling] = [num(dupes?.['count']), num(dupes?.['ceiling'])]
  if (typeof prompts === 'string') lines.push(`duplicates: ${NA(prompts)}`)
  else if (count === undefined || ceiling === undefined) lines.push(`duplicates: ${NA('npm run prompts gave no count or no ceiling')}`)
  else lines.push(`duplicates: ${count} ${count === 1 ? 'sentence' : 'sentences'} said more than once, ceiling ${ceiling}: ${count > ceiling ? 'over' : 'within'}`)
  const plugins = typeof rules === 'string' ? undefined : (Array.isArray(rules['plugins']) ? rules['plugins'].map(record) : undefined)
  if (typeof rules === 'string') lines.push(`rules held by prose alone: ${NA(rules)}`)
  else if (plugins === undefined || plugins.length === 0 || plugins.some(p => num(p['rules']) === undefined || num(p['left']) === undefined)) lines.push(`rules held by prose alone: ${NA('npm run rules gave no counts per plugin')}`)
  else {
    const total = (key: string): number => plugins.reduce((n, p) => n + (num(p[key]) ?? 0), 0)
    const left = plugins.filter(p => (num(p['left']) ?? 0) > 0).map(p => `${text(p['plugin']) ?? '?'} ${num(p['left'])}`)
    lines.push(`rules held by prose alone: ${total('left')} of ${total('rules')} (held by code ${total('byCode')}, named by an eval ${total('byEval')})${left.length === 0 ? '' : `; by plugin: ${left.join(', ')}`}`)
  }
  return lines
}

/**
 * The week's spend by the plan whose account each session ran on: a session's cost is split over the
 * plans in proportion to its per-turn costs on each, so the plans add up to the spend; a session with no
 * costed turn in the window counts under its last plan, one whose events name none `unknown`. The events
 * say `plan1`, the lines `compte 1`, as the pane and the status bar do.
 */
export function planLines(kept: readonly { s: { plan: string | undefined; planTurns: ReadonlyMap<string, number>; tokens: number }; cost: number | undefined }[]): string[] {
  const plans = new Map<string, { cost: number; tokens: number; sessions: number }>()
  for (const { s, cost } of kept) {
    const rises = [...s.planTurns].filter(([, spent]) => spent > 0)
    const risen = rises.reduce((n, [, rise]) => n + rise, 0)
    const shares: [string, number][] = risen > 0 ? rises.map(([plan, rise]) => [plan, rise / risen]) : [[s.plan ?? 'unknown', 1]]
    for (const [name, part] of shares) {
      const p = plans.get(name) ?? { cost: 0, tokens: 0, sessions: 0 }
      plans.set(name, { cost: p.cost + (cost ?? 0) * part, tokens: p.tokens + s.tokens * part, sessions: p.sessions + 1 })
    }
  }
  const all = [...plans.values()].reduce((n, p) => n + p.cost, 0)
  return ['  by account (the one each session ran on; a session that ran on two counts on both)', ...[...plans].sort(([, a], [, b]) => b.cost - a.cost || b.sessions - a.sessions)
    .map(([name, p]) => `  ${name.replace(/^plan(?=[12]$)/, 'compte ').padEnd(36)} ${pct(p.cost, all).padEnd(12)} ${usd(p.cost).padStart(9)} ${tok(p.tokens).padStart(7)}  ${p.sessions} ${p.sessions === 1 ? 'session' : 'sessions'}`)]
}

export function report(input: ReportInput): string[] {
  const start = input.week ?? addDays(parisDay(input.now), -6)
  const end = addDays(start, 6)
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i))
  const inWindow = (day: string | undefined): boolean => day !== undefined && day >= start && day <= end
  const module = moduleDirUnder(input.config, input.env['ORCHESTRATOR_MODULE_DIR'])
  const deploy = deployState(input.config)
  const deployed = 'state' in deploy ? deploy.state.repo : undefined
  const tools = input.tools.length > 0 ? input.tools : [deployed ?? input.repositoryAt(input.cwd)].filter((r): r is string => r !== undefined)
  const skipped = { n: 0 }
  // The prices are the orchestrator's (its protected root's routing/prices.json): the cost rule is core's usage-cost.ts.
  const priceFile = join(setting(input.env, 'ORCHESTRATOR_STATE_DIR') ?? join(input.config, MODULE_DIR), 'routing', 'prices.json')
  const priced = readPrices(priceFile)
  const unit = new UnitCosts('prices' in priced ? priced.prices : undefined, addDays(start, -1), end)
  const spend = new Spend()
  const { sessions, questions, turns, calls, answered, openers, reach } = gather(input, start, end, skipped, unit, spend)
  const isTool = (name: string): boolean => tools.some(t => t.toLowerCase() === name.toLowerCase())
  const remotes = new Map<string, string | undefined>()
  const repositoryAt = (dir: string): string | undefined => (remotes.has(dir) ? remotes.get(dir) : remotes.set(dir, input.repositoryAt(dir)).get(dir))
  const out: string[] = [`weekly report ${start} → ${end} (Europe/Paris), tool: ${tools.join(', ') || NA('not run in a repository and no --tool')}`]
  const here = input.machine ?? 'this one'
  const others = input.others?.machines ?? []
  const active = (machine: string | undefined): number => [...sessions.values()].filter(s => s.inside && s.machine === machine).length
  if (input.others !== undefined) {
    const read = others.map(m => `${m.machine} ${active(m.machine)} sessions (the logs repository, its events up to ${reach.has(m.machine) ? `${parisDay(Date.parse(reach.get(m.machine) ?? ''))} ${PARIS_MINUTE.format(Date.parse(reach.get(m.machine) ?? ''))}` : 'none'})`)
    out.push(`machines: ${[`${here} ${active(undefined)} sessions (its store)`, ...read].join('; ')}${input.others.note === undefined ? '' : ` — ${input.others.note}`}`)
    if (others.length > 0) out.push(`  read on ${here} alone, from its own files: the refusals by guard source, the dispatch rows, the round's questions and the installs (figures 5, 7, 8 and 10)`)
  }

  // Spend: a session's cost in the week is its cumulative cost at the week's end less before it; a
  // resumed session whose cumulative cost restarted lower is summed from its per-turn costs, else n/a.
  const kept: { s: Session; cost: number | undefined }[] = []
  let restartedSummed = 0
  let restartedUnknown = 0
  for (const s of sessions.values()) {
    let cost: number | undefined
    // A session whose cumulative cost restarted lower: its spend is real, only unknown, so it stays counted.
    if (s.restarted) cost = s.turnCosted > 0 && !s.turnUncosted ? s.turnCost : undefined
    // A session seen before the week with no cost before it has no baseline: its cost is unknown, not all of the week's.
    else cost = s.upTo === undefined || (s.seenBefore && s.before === 0) ? undefined : s.upTo - s.before
    if (s.tokens === 0 && (cost ?? 0) === 0 && !(s.restarted && s.inside)) continue
    if (s.restarted && cost === undefined) restartedUnknown++
    else if (s.restarted) restartedSummed++
    kept.push({ s, cost })
  }
  // The checkouts that exist: the directories of the kept sessions that name a repository through git.
  const checkouts = new Map<string, string>()
  for (const { s } of kept) {
    // A directory of another machine names nothing here, or another checkout.
    const repo = s.cwd === undefined || s.machine !== undefined ? undefined : repositoryAt(s.cwd)
    if (s.cwd !== undefined && repo !== undefined) checkouts.set(s.cwd, repo)
  }
  const unattributed = { gone: 0, ambiguous: 0, none: 0, elsewhere: 0 }
  let byAncestry = 0
  let byPulls = 0
  // A pull request target is kept in lower case: a repository is named as the tools, the sessions and the checkouts spell it.
  const spelt = new Map<string, string>()
  for (const name of [...tools, ...kept.flatMap(({ s }) => (s.project?.includes('/') ? [s.project] : [])), ...checkouts.values()]) {
    if (!spelt.has(name.toLowerCase())) spelt.set(name.toLowerCase(), name)
  }
  const attribute = (s: Session): string | undefined => {
    // A session no directory attributes (an orchestrator run from its data directory, a scratch directory) belongs to
    // the one repository whose pull requests it names, when they all agree; one that names several stays unattributed.
    const orNamed = (why: keyof typeof unattributed): string | undefined => {
      const repos = new Set([...s.targets].map(target => target.slice(0, target.lastIndexOf('#'))))
      const [repo] = repos
      if (repos.size !== 1 || repo === undefined) {
        unattributed[why]++
        return undefined
      }
      byPulls++
      return spelt.get(repo) ?? repo
    }
    if (s.project?.includes('/')) return s.project
    if (s.machine !== undefined) return orNamed('elsewhere')
    if (s.cwd === undefined) return orNamed('none')
    const direct = checkouts.get(s.cwd)
    if (direct !== undefined) return direct
    // A directory that names no repository (a deleted worktree): the repository of the nearest known checkout
    // above it; else of the checkouts below the nearest directory that holds some, when they all agree.
    const ancestors: string[] = []
    for (let dir = dirname(s.cwd); dir !== dirname(dir); dir = dirname(dir)) ancestors.push(dir)
    const above = ancestors.map(dir => checkouts.get(dir)).find(repo => repo !== undefined)
    if (above !== undefined) {
      byAncestry++
      return above
    }
    for (const dir of ancestors) {
      const below = new Set([...checkouts].filter(([path]) => path.startsWith(`${dir}/`)).map(([, repo]) => repo))
      if (below.size === 0) continue
      if (below.size > 1) return orNamed('ambiguous')
      byAncestry++
      return [...below][0]
    }
    return orNamed('gone')
  }
  const groups = new Map<string, { cost: number; tokens: number }>()
  const prCost = new Map<string, number>()
  let known = 0
  let unnamed = 0
  for (const { s, cost } of kept) {
    if (cost !== undefined) known++
    const project = attribute(s)
    const g = groups.get(project ?? 'unattributed') ?? { cost: 0, tokens: 0 }
    groups.set(project ?? 'unattributed', { cost: g.cost + (cost ?? 0), tokens: g.tokens + s.tokens })
    const [only, ...more] = s.targets
    if (cost === undefined) continue
    if (only !== undefined && more.length === 0) prCost.set(only, (prCost.get(only) ?? 0) + cost)
    else unnamed += cost
  }
  const counted = kept.length
  const share = (pick: (g: { cost: number; tokens: number }) => number): string => {
    const all = [...groups.values()].reduce((n, g) => n + pick(g), 0)
    if (all === 0) return NA('none known in the week')
    const of = (keep: (name: string) => boolean): number => [...groups].reduce((n, [name, g]) => n + (keep(name) ? pick(g) : 0), 0)
    const [tool, other] = [of(isTool), of(name => name !== 'unattributed' && !isTool(name))]
    return `tool ${pct(tool, all)}, product ${pct(other, all)}, unattributed ${pct(all - tool - other, all)}`
  }
  out.push('', `spend (cost known for ${known} of ${counted} sessions; tokens are the whole-session totals of those that ended in the week)`)
  out.push(`  cost    ${share(g => g.cost)}`, `  tokens  ${share(g => g.tokens)}`)
  const spent = [...groups.values()].reduce((n, g) => n + g.cost, 0)
  const toolShare = (100 * [...groups].reduce((n, [name, g]) => n + (isTool(name) ? g.cost : 0), 0)) / spent
  const unattributedShare = (100 * (groups.get('unattributed')?.cost ?? 0)) / spent
  // The tool's real share lies between what is attributed to it and that plus everything unattributed. The cap is suspended: the line informs.
  const [low, upper] = [Math.round(toolShare), Math.round(toolShare + unattributedShare)]
  const cap = `${TARGETS.toolSpendPercent} % cap (suspended)`
  const verdict = low > TARGETS.toolSpendPercent ? `above the ${cap}` : upper <= TARGETS.toolSpendPercent ? `within the ${cap}` : `the range straddles the ${cap}`
  out.push(spent === 0 || tools.length === 0 ? `  cap     ${NA(tools.length === 0 ? 'no tool repository' : 'no cost known in the week')}` : `  cap     tool ${low} % of the week's spend (range ${low}–${upper} %: ${Math.round(unattributedShare)} % unattributed), cost known for ${known} of ${counted} sessions: ${verdict}`)
  const left = unattributed.gone + unattributed.ambiguous + unattributed.none + unattributed.elsewhere
  if (left > 0 || byAncestry > 0 || byPulls > 0) {
    const why = [[unattributed.gone, 'directory names no repository, no known checkout around it'], [unattributed.ambiguous, 'directory names no repository, the checkouts around it name several'], [unattributed.none, 'no directory and no project'], [unattributed.elsewhere, 'ran on another machine and names no project']] as const
    out.push(`  attribution: ${byAncestry} by the ancestry of a directory that names no repository${byPulls > 0 ? `, ${byPulls} by the one repository whose pull requests the session names` : ''}; ${left} left unattributed${left > 0 ? ` (${why.filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`).join('; ')})` : ''}`)
  }
  if (restartedSummed + restartedUnknown > 0) out.push(`  restarted: ${restartedSummed + restartedUnknown} resumed sessions whose cumulative cost restarted lower: ${restartedSummed} summed from their per-turn costs, ${restartedUnknown} n/a`)
  for (const [name, g] of [...groups].sort(([, a], [, b]) => b.cost - a.cost || b.tokens - a.tokens)) {
    out.push(`  ${name.padEnd(36)} ${(isTool(name) ? 'tool' : name === 'unattributed' ? 'unattributed' : 'product').padEnd(12)} ${usd(g.cost).padStart(9)} ${tok(g.tokens).padStart(7)}`)
  }
  out.push(...planLines(kept))

  // Pull requests merged in the week: delay from GitHub, cost from the sessions that name only that one.
  // GitHub names ignore case, and a pull request target is kept in lower case: a repository spelt two ways is listed once,
  // as the first of the tools, the groups and the targets spells it.
  const repos: string[] = []
  for (const r of [...tools, ...[...groups.keys()].filter(g => g.includes('/')), ...[...prCost.keys()].map(k => k.split('#')[0] ?? '')]) {
    if (r !== '' && !repos.some(known => known.toLowerCase() === r.toLowerCase())) repos.push(r)
  }
  const delays: number[] = []
  /** When each listed pull request merged, `owner/name#N` in lower case. */
  const mergedAt = new Map<string, number>()
  /** The deployed repository's listing, or why there is none. */
  let ofDeployed: Record<string, unknown>[] | string = 'its merged pull requests were not listed'
  const mergedByDay = new Map<string, number>()
  let unlisted = 0
  out.push('', 'pull requests merged (created → merged, cost of the sessions that name that one pull request)')
  for (const repo of repos) {
    const isDeployed = repo.toLowerCase() === deployed?.toLowerCase()
    const listed = ghJson(input.gh, ['pr', 'list', '-R', repo, '--state', 'merged', '--search', `merged:>=${addDays(start, -1)}`, '--json', `number,createdAt,mergedAt${isDeployed ? ',mergeCommit' : ''}`], 1000)
    if (isDeployed) ofDeployed = typeof listed === 'string' ? listed : listed.map(record)
    if (typeof listed === 'string') {
      unlisted++
      out.push(`  ${repo}: ${NA(listed)}`)
      continue
    }
    for (const row of listed.map(record)) {
      const at = Date.parse(text(row['mergedAt']) ?? '')
      if (Number.isFinite(at)) mergedAt.set(`${repo}#${num(row['number'])}`.toLowerCase(), at)
    }
    for (const row of listed.map(record).filter(r => inWindow(dayOf(text(r['mergedAt'])))).sort((a, b) => (num(a['number']) ?? 0) - (num(b['number']) ?? 0))) {
      const delay = Date.parse(text(row['mergedAt']) ?? '') - Date.parse(text(row['createdAt']) ?? '')
      if (Number.isFinite(delay)) delays.push(delay)
      const mergedDay = dayOf(text(row['mergedAt']))
      if (mergedDay !== undefined) mergedByDay.set(mergedDay, (mergedByDay.get(mergedDay) ?? 0) + 1)
      const spent = prCost.get(`${repo}#${num(row['number'])}`.toLowerCase())
      out.push(`  ${repo}#${num(row['number'])}  ${(Number.isFinite(delay) ? span(delay) : 'n/a').padStart(8)}  ${spent === undefined ? 'cost n/a' : usd(spent)}`)
    }
  }
  if (delays.length === 0) out.push('  none listed')
  out.push(`  cost of sessions that name no pull request or several: ${usd(unnamed)}${prCost.size === 0 ? ' (no tool call of the week names its pull request: the per-pull-request cost is n/a)' : ''}`)

  // Questions and refusals per day.
  // Both forms of a round file, by core's reader: the one `ask` writes and the one the relay writes.
  const round = [...filesOf(join(module, ROUND_DIR), json, skipped), ...filesOf(join(module, ROUND_DIR, ROUND_ARCHIVE_DIR), json, skipped)]
    .flatMap(f => { const question = parseRoundQuestion(f.value); return question?.kind === 'operator' && inWindow(dayOf(question.at)) ? [{ at: question.at, blocks: text(record(f.value)['blocks']) }] : [] })
  const refusals = new Map<string, { all: number; plugin: number; hook: number }>()
  /** The plugins the events name as having refused a call. */
  const deciders = new Set<string>()
  const byRole = new Map<string, { all: number; plugin: number; hook: number }>(REFUSAL_ROLES.map(role => [role, { all: 0, plugin: 0, hook: 0 }]))
  for (const s of sessions.values()) {
    // A session with live calls counts them on their days; one with only a summary counts its lifetime refusals on the day it ended.
    const counted = s.live || s.summarized === undefined ? s.refused.map(r => ({ day: r.day, all: 1, plugin: r.plugin ? 1 : 0, hook: r.hook ? 1 : 0, by: r.by === undefined ? [] : [r.by] })) : [s.summarized]
    const role = byRole.get(roleOfRefusal(s.role)) ?? { all: 0, plugin: 0, hook: 0 }
    for (const c of counted) {
      const d = refusals.get(c.day) ?? { all: 0, plugin: 0, hook: 0 }
      refusals.set(c.day, { all: d.all + c.all, plugin: d.plugin + c.plugin, hook: d.hook + c.hook })
      role.all += c.all
      role.plugin += c.plugin
      role.hook += c.hook
      for (const by of c.by) if (by.startsWith('plugin:')) deciders.add(by.slice('plugin:'.length))
    }
  }
  out.push('', 'day         questions  refusals  by a plugin  by a settings hook')
  for (const day of days) {
    const asked = round.filter(r => dayOf(r.at) === day).length + (questions.get(day) ?? 0)
    out.push(`${day}  ${String(asked).padStart(9)}  ${String(refusals.get(day)?.all ?? 0).padStart(8)}  ${String(refusals.get(day)?.plugin ?? 0).padStart(11)}  ${String(refusals.get(day)?.hook ?? 0).padStart(18)}`)
  }

  // Refusals per guard source, from the learning journals (the only place a guard's code is kept), and per role, from the events.
  const sources = new Map<string, { plugin: string; code: string; count: number }>()
  const journaled = journalRefusals(input.config, skipped)
  for (const r of journaled.found) {
    if (!inWindow(r.day)) continue
    const key = `${r.plugin} ${r.code}`
    sources.set(key, { plugin: r.plugin, code: r.code, count: (sources.get(key)?.count ?? 0) + 1 })
  }
  out.push('', 'refusals by guard source (the learning journals: plugin and guard code)')
  for (const { plugin, code, count } of [...sources.values()].sort((a, b) => b.count - a.count || (a.plugin + a.code < b.plugin + b.code ? -1 : 1))) {
    out.push(`  ${plugin.padEnd(14)} ${code.padEnd(44)} ${String(count).padStart(5)}`)
  }
  if (sources.size === 0) out.push('  none in the journals for the week')
  // Coverage: a plugin keeps a journal or not, so the table holds the codes of those that do; the role table counts every refusal the events hold.
  const noJournal = [...deciders].filter(name => !journaled.journals.has(name)).sort()
  out.push(`  coverage: this table counts ${[...sources.values()].reduce((n, c) => n + c.count, 0)} refusals, the role table ${[...byRole.values()].reduce((n, d) => n + d.all, 0)}; no journal for ${noJournal.length === 0 ? 'any plugin that refused' : noJournal.join(', ')}`)
  for (const [plugin, at] of [...journaled.since].sort()) {
    if (parisDay(Date.parse(at)) >= start) out.push(`  period: ${plugin} is counted from ${parisDay(Date.parse(at))} ${PARIS_MINUTE.format(Date.parse(at))} (Paris) only: its journal keeps a bounded number of events and has dropped the earlier ones`)
  }
  out.push('', 'role          refusals  by a plugin  by a settings hook')
  for (const [role, d] of byRole) out.push(`${role.padEnd(12)}  ${String(d.all).padStart(8)}  ${String(d.plugin).padStart(11)}  ${String(d.hook).padStart(18)}`)

  out.push('', `cold rewrites: ${coldRewrites(calls, session => sessions.get(session)?.role ?? 'other', start => inWindow(parisDay(start)))}`)

  const rows = dispatchRows(module, skipped)
  const closedRows = rows.flatMap(r => (r.closed === undefined ? [] : [{ row: r.row, record: r.record, opened: r.opened, closed: r.closed, rounds: num(r.row['rounds']) }]))
  const mergedPrs: Merged = repos.length === 0 ? { why: 'no repository to list the pull requests of' } : unlisted === repos.length ? { why: 'gh listed no repository\'s pull requests' } : { byDay: mergedByDay, unlisted }
  out.push(...unit.lines({ days, prices: 'prices' in priced ? priced.prices : undefined, noPrices: 'why' in priced ? priced.why : '', merged: mergedPrs, rows: closedRows.length === 0 ? undefined : closedRows, dayOf: parisDay }))

  // The figures of the target, in its order.
  const roleTurns = new Map<string, number[]>()
  for (const t of turns) {
    const role = sessions.get(t.session)?.role ?? 'other'
    roleTurns.set(role, [...(roleTurns.get(role) ?? []), t.tokens])
  }
  const high = turns.filter(t => t.tokens > TARGETS.contextTokens).length
  const orchestrators = [...sessions].filter(([, s]) => s.role === 'orchestrator')
  const livesOf = (role: string): number[] => [...sessions].flatMap(([, s]) => (s.role === role && s.life !== undefined && Number.isFinite(s.life) ? [s.life] : []))
  const lives = livesOf('orchestrator')
  // The other roles that hold a mission across sessions: a short life there is a succession every few minutes.
  const otherLives = ['auditor', 'coordinator'].flatMap(role => { const xs = livesOf(role); return xs.length === 0 ? [] : [`${role} median ${span(median(xs) ?? 0)} over ${xs.length}`] })
  const starts = new Map<string, number>()
  for (const { name, value } of filesOf(join(module, MEASURE_DIR), json, skipped, '.json')) {
    const measured = parseMeasure(JSON.stringify(value))
    if (measured?.start !== undefined && inWindow(dayOf(measured.start.at))) starts.set(name.replace(/\.json$/, ''), measured.start.tokens)
  }
  const firsts = orchestrators.flatMap(([id, s]) => { const f = starts.get(id) ?? (s.began ? s.firstContext : undefined); return f === undefined ? [] : [f] })
  const closedInWeek = closedRows.filter(l => inWindow(parisDay(l.closed)))
  const lines = closedInWeek.map(l => l.closed - l.opened)
  // Figure 6: a row is merged once its last pull request is; an open row counts only when all of them are.
  const toMerge = rows.flatMap(r => {
    const prs = prsOf(r.row)
    const found = prs.flatMap(pr => mergedAt.get(pr) ?? [])
    if (found.length === 0 || (r.closed === undefined && found.length < prs.length)) return []
    const last = Math.max(...found)
    return inWindow(parisDay(last)) ? [Math.max(0, last - r.opened)] : []
  })
  // Figure 10: what an orchestrator a launcher started read on its first call.
  const launched = orchestrators.flatMap(([id, s]) => {
    const first = s.began && s.spawned ? [...(calls.get(id)?.values() ?? [])].sort((a, b) => a.start - b.start)[0] : undefined
    return first === undefined ? [] : [first.context]
  })
  // A row's undated blocker ended when the row it names closed, or when the pull request it names merged.
  const closedAt = new Map(closedRows.map(r => [`${r.record}#${num(r.row['id'])}`, r.closed]))
  const waitsAt = (r: DispatchRow) => {
    const fellAt: FellAt = on => {
      const row = /^row (\d+) closed$/.exec(on)
      const pr = /^PR (\S+#\d+) merged$/.exec(on)
      return row !== null ? closedAt.get(`${r.record}#${row[1]}`) : pr !== null ? mergedAt.get((pr[1] ?? '').toLowerCase()) : undefined
    }
    return waitsOf(r.row, input.now, fellAt) ?? []
  }
  const closedWaits = rows.filter(r => r.closed !== undefined && inWindow(parisDay(r.closed))).flatMap(waitsAt)
  // The open rows say where they stand now: they count in the week that holds today.
  const timed = [...closedWaits, ...(end >= parisDay(input.now) ? rows.filter(r => r.closed === undefined).flatMap(waitsAt) : [])]

  out.push(...spend.lines({ days, machines: [here, ...others.map(m => m.machine)], roleOf: session => sessions.get(session)?.role ?? 'other' }))
  out.push(...rowLines(closedInWeek.map(l => l.row), closedWaits))
  out.push(`  operator wait: ${answered.length === 0 ? NA('no answered question of the week records its wait') : `${answered.length} answered questions, median ${span(median(answered) ?? 0)}, total ${span(answered.reduce((a, b) => a + b, 0))} (the waits of questions open at once add up)`}`)
  out.push(`  sessions idle between turns: ${idleBetweenTurns(calls, session => sessions.get(session)?.role ?? 'other', start => inWindow(parisDay(start)))}`)

  const asked = round.flatMap(r => (r.blocks === undefined ? [] : [r.blocks]))
  const repeated = asked.filter((b, i) => asked.indexOf(b) < i).length
  const merged = median(delays)
  const lineMedian = median(lines)
  const mergeMedian = median(toMerge)
  const runs = tools.map(repo => [repo, ghJson(input.gh, ['run', 'list', '-R', repo, '--branch', 'main', '--created', `>=${addDays(start, -1)}`, '--json', 'conclusion,createdAt'], 500)] as const)
  const failed = runs.find(([, r]) => typeof r === 'string')
  const onMain = runs.flatMap(([, r]) => (typeof r === 'string' ? [] : r.map(record).filter(x => inWindow(dayOf(text(x['createdAt']))))))
  const figures: string[] = [
    turns.length === 0 ? NA('no turn_end event with a context fill in the week') : `${high} of ${turns.length} turns above ${tok(TARGETS.contextTokens)} (${pct(high, turns.length)}), peak ${tok(turns.reduce((n, t) => Math.max(n, t.tokens), 0))}; ${[...roleTurns].map(([role, xs]) => `${role} ${xs.filter(x => x > TARGETS.contextTokens).length}/${xs.length} median ${tok(median(xs) ?? 0)}`).join(', ')}`,
    `${lives.length === 0 ? NA('no orchestrator session ended in the week') : `median ${span(median(lives) ?? 0)} over ${lives.length} orchestrator sessions (target ≥ ${span(TARGETS.generationMs)})`}${otherLives.length === 0 ? '' : `; ${otherLives.join(', ')}`}`,
    firsts.length === 0 ? NA('no orchestrator start in a measure file and no turn_end of one') : `median ${tok(median(firsts) ?? 0)} over ${firsts.length} orchestrator sessions (target ≤ ${tok(TARGETS.firstTurnTokens)})`,
    merged === undefined && lineMedian === undefined ? NA('no pull request merged and no line closed in the week') : `pull request ${merged === undefined ? NA('none merged') : `median ${span(merged)} over ${delays.length}${unlisted > 0 ? `, ${unlisted} repository listing(s) n/a` : ''}`}; row → merge ${mergeMedian === undefined ? NA('no row names a pull request merged in the week') : `median ${span(mergeMedian)} over ${toMerge.length}`} (target ≤ ${span(TARGETS.lineToMergeMs)}); row open → close ${lineMedian === undefined ? NA('none closed') : `median ${span(lineMedian)} over ${lines.length}`}`,
    round.length === 0 ? NA('no operator question in round/ for the week') : `${repeated} of ${round.length} questions repeat an earlier one's blocks line, exact match (a floor; target 0)`,
    tools.length === 0 ? NA('no tool repository') : failed !== undefined && typeof failed[1] === 'string' ? NA(`${failed[0]}: ${failed[1]}`) : onMain.length === 0 ? NA('no run of main in the week') : `${onMain.filter(x => x['conclusion'] === 'success').length} green, ${onMain.filter(x => x['conclusion'] === 'failure').length} red runs on main (target 0 red)`,
    unheldFigure(timed, TARGETS.unheldMs, addDays(start, -1)),
    'why' in deploy ? NA(deploy.why) : typeof ofDeployed === 'string' ? NA(`${deploy.state.repo}: ${ofDeployed}`) : mergeToService(deploy.state, ofDeployed, inWindow),
    launched.length === 0 ? NA('no launched orchestrator of the week has a recorded first call') : `median ${tok(median(launched) ?? 0)} over ${launched.length} sessions, ${launched.filter(n => n > TARGETS.firstCallTokens).length} above ${tok(TARGETS.firstCallTokens)} (target ≤ ${tok(TARGETS.firstCallTokens)})`,
    'why' in deploy ? NA(deploy.why) : promptTokensFigure(deploy.state, start, end),
  ]
  const names = ['context height', 'life of an orchestrator session', 'first turn of a new session', 'delay line → merge', 'a question reaches him once', 'main green', 'row without an agent', 'merge → in service', 'first call of a launched orchestrator', 'prompt tokens loaded, install to install']
  const numbered = figures.map((f, i) => `${i + 1} ${names[i] ?? ''}: ${f}`)
  // Under « main green »: the night's run, which no pull request nor push waits for.
  const night = tools.length === 0 ? NA('no tool repository') : tools.map(repo => `${repo} ${lastNight(input.gh, repo)}`).join('; ')
  numbered.splice(6, 0, `  last scheduled CI on main: ${night}`)
  out.push('', ...numbered)
  out.push('', ...driftLines(openers, rows, day => inWindow(day), input.now), compactionLine(turns, session => sessions.get(session)?.role ?? 'other'))
  // The repositories the week's sessions worked in, the tool's included: what their CI ran.
  out.push('', ...[...spelt.values()].sort().flatMap(repo => { const [first, ...rest] = ciLines(input.gh, repo, start, end); return [`CI of ${repo}: ${first ?? ''}`, ...rest] }))
  out.push('', ...checkLines(input))
  if (skipped.n > 0) out[0] += ` (${skipped.n} unreadable event lines or files left out)`
  return out
}
