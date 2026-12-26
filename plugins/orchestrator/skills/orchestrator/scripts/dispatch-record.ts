// dispatch-record — one row per dispatch, and the signal the routing rule needs. Its subcommands,
// what each records and refuses, and why, are documented in the header of dispatch-record.sh, the
// launcher every caller runs.
//
// Every write of the record and the registry goes through core's store: a lock,
// one rename, no temporary file left behind; the owner claim is core's store too (claimOwner). The
// session-name shape and the session's orchestration are core's (names.ts, session-orchestration.ts).
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { orchForm, parseSessionName } from '../../../core/names.ts'
import { isAgent } from '../../../hooks/row-owner.ts'
import { openTodos, todoItems, todoPath } from '../../../hooks/todo-format.ts'
import { sessionOrchestration } from '../../../core/session-orchestration.ts'
import { recordsRegistryPath } from '../../../core/orchestration.ts'
import { configDir, setting, type Env } from '../../../core/paths.ts'
import { orchestratorRoots } from '../../../core/roots.ts'
import { claimOwner, createOnly, firstLineOf, readText, releaseOwner, update } from '../../../core/store.ts'
import { isEntry, processIo, run, type Io, type Run } from './lib/process.ts'
import { goalsFileOf, ownerFileOf, planNotePath } from './lib/record-paths.ts'
import { parseGoals } from './lib/goals-file.ts'
import { openWait, settleWait } from './lib/row-wait.ts'
import { laneOf, linesOutsideTests, mergedLines, objects, overPrs, SEVERITIES, trialLines, yieldLines, type Lane, type MergedPr } from './lib/yield.ts'
import { auditRun, fullHead, pointerOf, scriptJournal, writeAudit, writeEscape, type Journal } from './lib/audit.ts'
import { AUDIT_CONTRACT, prRefsOf, type Edge, type Facts, type Step } from '../../../core/learning.ts'
import { archiveOf, everyAgentOf, FINDING_CLASS, heldByDate, isDefectClass, isLedgerMarked, isReadingClass, ledgerLineOf, ledgerLines, parsePrRef, prKey, statusText, untilOf, withArchived, withLine, withoutEarlier, withoutLines, type LedgerSet } from '../../../core/pr-ledger.ts'
import { parsePrRecord } from '../../../core/pr-record.ts'
import { parseQuota, planOfConfig, QUOTA_DIR } from '../../../core/quota.ts'

export const USAGE =
  'usage: dispatch-record.sh {open|round|review|verdict|fixed|surface|audit|ready|close|defer|undefer|seen|finish|blocker|note|agent|escaped|cost|facts|summary|yield|goals|pr|pr-archive} <record> [...] (see header)'

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const WRITES = new Set(['open', 'round', 'review', 'verdict', 'fixed', 'surface', 'audit', 'ready', 'close', 'defer', 'undefer', 'seen', 'finish', 'blocker', 'note', 'agent', 'escaped', 'cost', 'facts'])

/**
 * What an open row waits on before it can start: nothing; a pull request merged, another row closed,
 * the release installed on this machine (each checked on its artifact by the takeover, succession.ts);
 * a moment, `until <ISO UTC time>`, that falls by the clock; or a measure, `measure <what>`, that never
 * falls by itself: the orchestrator sets it to `none` or closes the row. The `until` time is checked by
 * `untilOf` (core), so a time that does not exist is refused here.
 */
export const BLOCKER = /^(none|PR [A-Za-z0-9._-]+\/[A-Za-z0-9._-]+#[0-9]+ merged|row [0-9]+ closed|release installed|until \S+|measure \S[^\r\n]*)$/
const BLOCKER_FORMS = '`none`, `PR <owner/repo>#<n> merged`, `row <n> closed`, `release installed`, `until <ISO UTC time> — <reason>` or `measure <what>`'
// The blocker as the record takes it: a form of BLOCKER, and for `until` a time that exists.
const blockerValid = (blocker: string): boolean => (blocker.startsWith('until ') ? BLOCKER.test(blocker) && untilOf(blocker) !== undefined : BLOCKER.test(blocker))
// A row nobody works on is never parked on a measure, which never falls: nobody would take it. A planned reading is one.
const isParkedDefect = (blocker: string, klass: unknown, agent: unknown): boolean => blocker.startsWith('measure ') && !isReadingClass(klass) && (typeof agent !== 'string' || agent === '')
const PARKED_DEFECT = 'a row with no worker takes no `measure` blocker and no date, a planned reading (class `measure`, `investigation` or `proof`) aside: put a worker on it in this turn, the measure its first phase (its blocker `none`); it waits only on an artifact the module reads, `PR <owner/repo>#<n> merged`, `row <n> closed` or `release installed`'
// A row nobody launched takes no date, whatever its class: only the operator's deferral (`defer`) and a reading planned at an instant do.
const isDatedDefect = (blocker: string, row: Record<string, unknown>): boolean =>
  untilOf(blocker) !== undefined && !heldByDate({ ...row, blocker: 'until 2999-01-01T00:00:00Z' }, 0)
// A date is written with why it was chosen, `until <ISO UTC time> — <reason>`: the reason is recorded apart, in `why`.
const DATED = /^(until \S+)(?: —(.*))?$/s
// A reason no moment brings: a measure of the machine or a figure, or a question of the operator's by its id.
const MEASURED = /\b(?:swap|memory|mémoire|ram|load|disk|disque|measure|mesure|p\d{2})\b|\d\s*(?:%|(?:[kmg]i?[bo]|tb|ms)\b)|[<>≤≥]\s*\d|\bq-[0-9a-f]{8}\b/i
/** A blocker as written, its reason taken off a dated one. */
function datedParts(value: string): { readonly blocker: string; readonly why: string } {
  const match = DATED.exec(value)
  return match === null ? { blocker: value, why: '' } : { blocker: match[1] ?? '', why: (match[2] ?? '').replace(/\s+/g, ' ').trim() }
}
/** Why a dated blocker is refused, undefined when it is taken: `measurable`, the row may take a `measure` blocker. */
function datedFault(blocker: string, why: string, measurable: boolean): string | undefined {
  if (!blocker.startsWith('until ')) return undefined
  if (why === '') return `a dated blocker is written with its reason, \`until <ISO UTC time> — <reason>\`, got: ${blocker}`
  if (measurable && MEASURED.test(why)) return `this reason names a measure or an answer of his, which no date brings: set \`measure <what>\`, got: ${blocker} — ${why}`
  return undefined
}
// The writes of the pull request ledger (core's pr-ledger.ts): lines of the record that are no rows.
const LEDGER_WRITES = new Set(['pr', 'pr-archive'])
const GOAL_WRITES = new Set(['init', 'plan', 'met', 'rule-out', 'defer', 'reopen'])
const GOAL_SUBS = ['init', 'status', 'plan', 'met', 'rule-out', 'defer', 'reopen', 'check']

/** The command is over, with this exit code; what it had to say is already said. */
export class Exit {
  readonly code: number

  constructor(code: number) {
    this.code = code
  }
}

export interface Deps {
  readonly io: Io
  readonly env: Env
  /** Runs `gh` and `python3`; `stderr: 'inherit'` passes their own messages through. */
  readonly run: Run
  /** Runs a child on this process's own streams and returns its exit status (`goals`). */
  readonly passThrough: (argv: readonly [string, ...string[]]) => Promise<number>
  readonly now: () => Date
  /** The command that runs goals.ts, its arguments to follow. */
  readonly goals: readonly [string, ...string[]]
  readonly routingPy: string
  /** Takes each fact a write leaves for the audit trail (lib/audit.ts); none, nothing is written. */
  readonly journal?: Journal
}

export type Row = Record<string, unknown>

// ----- values read the way jq reads them -----

/** jq's truthiness: everything but null and false (and a key that is absent). */
const truthy = (value: unknown): boolean => value !== undefined && value !== null && value !== false

/** `a // b`. */
const or = <T>(value: unknown, fallback: T): unknown => (truthy(value) ? value : fallback)

const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row)[key] : undefined

/** A value as `jq -r` prints it, and as `\(…)` interpolates it. */
export function text(value: unknown): string {
  if (typeof value === 'string') return value
  return value === undefined ? 'null' : JSON.stringify(value)
}

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const asNumber = (value: unknown): number => (typeof value === 'number' ? value : 0)

/** jq's order of values, enough for the keys a summary sorts on: null, booleans, numbers, strings. */
export function order(a: unknown, b: unknown): number {
  const rank = (v: unknown): number => (v === undefined || v === null ? 0 : v === false ? 1 : v === true ? 2 : typeof v === 'number' ? 3 : typeof v === 'string' ? 4 : Array.isArray(v) ? 5 : 6)
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
  return 0
}

/** jq's `round`, half away from zero. */
const round = (n: number): number => Math.sign(n) * Math.round(Math.abs(n))
const tenth = (n: number): number => round(n * 10) / 10

/** jq's `a + b` on the strings and nulls a key is built of. */
const plus = (...parts: unknown[]): string => parts.map(p => (p === undefined || p === null ? '' : text(p))).join('')

/** `group_by(f)`: groups in the order of their keys, rows in their own order within one. */
export function groupBy<T>(rows: readonly T[], key: (row: T) => unknown): T[][] {
  const groups: { key: unknown; rows: T[] }[] = []
  for (const row of rows) {
    const k = key(row)
    const group = groups.find(g => order(g.key, k) === 0 && text(g.key) === text(k))
    if (group === undefined) groups.push({ key: k, rows: [row] })
    else group.rows.push(row)
  }
  return groups.sort((a, b) => order(a.key, b.key)).map(g => g.rows)
}

// ----- the record -----

/** The rows of a record's text, one JSON object per line; throws on a line that is none. */
export function parseRecord(content: string): Row[] {
  return content.split('\n').filter(line => line.trim() !== '').map(line => {
    const value: unknown = JSON.parse(line)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('a record line that is no object')
    return value as Row
  })
}

const serialize = (rows: readonly Row[]): string => rows.map(row => `${JSON.stringify(row)}\n`).join('')

/** A class's former name, still read on the rows written under it. */
const FORMER_CLASSES: Readonly<Record<string, string>> = { 'n-bis': 'corrective' }

const currentClass = (name: string): string => (Object.hasOwn(FORMER_CLASSES, name) ? FORMER_CLASSES[name] ?? name : name)

const withCurrentClass = (row: Row): Row => (typeof row['class'] === 'string' ? { ...row, class: currentClass(row['class']) } : row)

/** The settings an agent was launched with, from `--setting <key>=<value>` pairs: undefined when a word is none. */
export function launchOf(words: readonly string[]): Record<string, string> | undefined {
  const settings: Record<string, string> = {}
  for (let k = 0; k < words.length; k += 2) {
    const match = /^([a-z][a-z_]{0,29})=([^\r\n]{1,80})$/.exec(words[k] === '--setting' ? words[k + 1] ?? '' : '')
    if (match === null) return undefined
    settings[match[1] ?? ''] = match[2] ?? ''
  }
  return settings
}

/** A row id as `--argjson` reads it: a JSON number, else no id of any row. */
export function parseId(id: string): number | undefined {
  try {
    const value: unknown = JSON.parse(id)
    return typeof value === 'number' ? value : undefined
  } catch {
    return undefined
  }
}

/** The next row id: one above the highest. */
export function nextId(rows: readonly Row[]): number {
  return rows.length === 0 ? 1 : Math.max(...rows.map(row => asNumber(row['id']))) + 1
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

// ----- Markdown, minus its code -----

/** The length of the run of `ch` at `i` (0-based). */
function runOf(s: string, i: number, ch: string): number {
  let j = i
  while (s.charAt(j) === ch) j++
  return j - i
}

/** A line without its inline code spans, each replaced by a blank; an unmatched run stays literal. */
function stripSpans(s: string): string {
  let out = ''
  let i = 0
  while (i < s.length) {
    // A backtick preceded by a backslash is an escaped literal, and opens no span.
    if (s.charAt(i) !== '`' || (i > 0 && s.charAt(i - 1) === '\\')) {
      out += s.charAt(i)
      i++
      continue
    }
    const n = runOf(s, i, '`')
    let k = i + n
    let found = false
    while (k < s.length) {
      if (s.charAt(k) === '`') {
        const m = runOf(s, k, '`')
        if (m === n) {
          found = true
          break
        }
        k += m
      } else k++
    }
    if (found) {
      out += ' '
      i = k + n
    } else {
      out += s.slice(i, i + n)
      i += n
    }
  }
  return out
}

/**
 * The text minus what Markdown renders as code: fenced blocks (``` or ~~~, closed by a fence of
 * the same character at least as long, or by the end of the text) and inline code spans. Indented
 * code blocks are not handled, nor a fence inside a list item or a blockquote, nor a code span
 * running over two lines: an `<img` in those still counts.
 */
export function withoutCode(markdown: string): string[] {
  const out: string[] = []
  let fence: { ch: string; len: number } | undefined
  for (const line of markdown.split('\n')) {
    const t = line.replace(/^ ? ? ?/, '')
    const c = t.charAt(0)
    if (fence !== undefined) {
      const n = runOf(t, 0, fence.ch)
      if (c === fence.ch && n >= fence.len && /^[ \t\r]*$/.test(t.slice(n))) fence = undefined
      continue
    }
    if (c === '`' || c === '~') {
      const n = runOf(t, 0, c)
      if (n >= 3 && !(c === '`' && t.slice(n).includes('`'))) {
        fence = { ch: c, len: n }
        continue
      }
    }
    out.push(stripSpans(line))
  }
  return out
}

/** The images a pull request's description carries: Markdown ones and HTML ones, code left out. */
export function countShots(body: string): number {
  const image = /!\[[^\]\n]*\]\([^)\n]+\)|<img[ \t\r\v\f]/gi
  return withoutCode(body).reduce((n, line) => n + (line.match(image)?.length ?? 0), 0)
}

// ----- the command -----

interface Context {
  readonly cmd: string
  readonly record: string
  readonly deps: Deps
  readonly goalsFile: string
  readonly ownerFile: string
  writing: boolean
  claimed: boolean
  /** The write is of a session that is not the record's owner: accepted, registered under nobody. */
  foreign: boolean
  registerAbsent: boolean
  /** The row the write touched, once known: the dispatch event names it. */
  row: string | null
  /** The write found its work already done and wrote nothing: no dispatch event is published. */
  unchanged: boolean
}

function die(ctx: Context, message: string): never {
  ctx.deps.io.err(`ERROR: ${message}\n`)
  throw new Exit(1)
}

const warn = (ctx: Context, message: string): void => ctx.deps.io.err(`WARNING: ${message}\n`)
const say = (ctx: Context, line: string): void => ctx.deps.io.out(`${line}\n`)
const stamp = (ctx: Context): string => ctx.deps.now().toISOString().replace(/\.[0-9]{3}Z$/, 'Z')

/** The record and the row, as the journal names them. */
function rowFact(ctx: Context, id: string | null): { record: string | null; row: number | null } {
  return { record: pointerOf(resolve(ctx.record), ctx.deps.env), row: id === null ? null : parseId(id) ?? null }
}

/** A step of the row, written to the audit trail once the write it marks is done. */
function noteStep(ctx: Context, sub: string, id: string, step: Step, edge: Edge, head?: string): void {
  writeAudit(ctx.deps.journal, auditRun(ctx.deps.env, ctx.deps.now()), 'step', `orchestrator.dispatch.${sub}`,
    { step, edge, ...rowFact(ctx, id), result: null }, { subject: { head: fullHead(head) } })
}

/** A link of the row (or of the record's goals) to a session, a pull request or a goal. */
function noteLink(ctx: Context, code: string, id: string | null, link: Partial<Facts['link']>, subject: { repo?: string; pr?: number } = {}): void {
  writeAudit(ctx.deps.journal, auditRun(ctx.deps.env, ctx.deps.now()), 'link', code,
    { ...rowFact(ctx, id), session: null, goal: null, prs: [], ...link }, { subject })
}

const CLASS = new RegExp(AUDIT_CONTRACT.patterns.class)
const MODEL = new RegExp(AUDIT_CONTRACT.patterns.model)
const WORD = new RegExp(AUDIT_CONTRACT.patterns.result)
const fitting = (value: unknown, pattern: RegExp): string | null => (typeof value === 'string' && pattern.test(value) ? value : null)
const among = <T extends string>(values: readonly T[], value: unknown): T | null => values.find(v => v === value) ?? null
/** The value of the last `name` flag of `argv`. */
const flagOf = (argv: readonly string[], name: string): string | undefined => {
  const at = argv.lastIndexOf(name)
  return at < 0 ? undefined : argv[at + 1]
}

/**
 * Publishes a write that succeeded as a `dispatch` event (core's audit contract, version 3): the
 * subcommand, the row with the class and the pair it runs on, a one-word verdict (`verdict`'s
 * result, or `close`'s verdict when it is one plain word), the head a `--head` names in full. A
 * value the contract does not take is written null, so the event is never lost for it. A read
 * (`summary`, `goals status|check`) publishes nothing, nor does a write that found its work already
 * done (`unchanged`), nor `agent` and `facts`, which the contract's subcommands do not name.
 */
function publish(ctx: Context, argv: readonly string[]): void {
  const goalWrite = ctx.cmd === 'goals' && GOAL_WRITES.has(argv[2] ?? '')
  const sub = WRITES.has(ctx.cmd) || LEDGER_WRITES.has(ctx.cmd) || goalWrite ? among(AUDIT_CONTRACT.dispatch_subs, ctx.cmd) : null
  if (sub === null) return
  let row: Row = {}
  if (ctx.row !== null) {
    const n = parseId(ctx.row)
    try {
      row = withCurrentClass(parseRecord(readText(ctx.record) ?? '').find(r => !isLedgerMarked(r) && r['id'] === n) ?? {})
    } catch { /* the record moved under the write: the row's pair is left unknown */ }
  }
  const verdict = ctx.cmd === 'verdict' ? flagOf(argv, '--result') : ctx.cmd === 'close' ? flagOf(argv, '--verdict')?.trim() : undefined
  writeAudit(ctx.deps.journal, auditRun(ctx.deps.env, ctx.deps.now()), 'dispatch', `orchestrator.dispatch.${sub}`, {
    sub,
    ...rowFact(ctx, ctx.row),
    class: fitting(row['class'], CLASS),
    tier: among(AUDIT_CONTRACT.tiers, row['tier']),
    model: fitting(row['model'], MODEL),
    effort: among(AUDIT_CONTRACT.efforts, row['effort']),
    verdict: fitting(verdict, WORD),
  }, { subject: { head: fullHead(flagOf(argv, '--head')) } })
}

/** The record's dispatch rows: its ledger lines are no rows. */
function readRows(ctx: Context): Row[] {
  try {
    return parseRecord(readText(ctx.record) ?? '').filter(row => !isLedgerMarked(row))
  } catch {
    return die(ctx, `could not read ${ctx.record}`)
  }
}

/** The row `id` names, after `requireRow` said there is exactly one. */
function rowOf(ctx: Context, id: string): Row {
  const n = parseId(id)
  return readRows(ctx).find(row => row['id'] === n) ?? {}
}

function requireRow(ctx: Context, sub: string, id: string): void {
  if (!isFile(ctx.record)) die(ctx, `${sub}: no such record: ${ctx.record}`)
  const n = parseId(id)
  if (n === undefined || readRows(ctx).filter(row => row['id'] === n).length !== 1) die(ctx, `${sub}: no row with id ${id} in ${ctx.record}`)
}

/**
 * Rewriting the whole file keeps ONE row per dispatch: a record appending an event per round would
 * make every read a reduction over history, and the history is not the fact. Under the record's
 * lock, in one rename.
 */
function rewrite(ctx: Context, id: string, change: (row: Row) => void): void {
  const n = parseId(id)
  try {
    update(ctx.record, current => {
      const rows = parseRecord(current ?? '')
      for (const row of rows) {
        if (row['id'] !== n) continue
        const before = { ...row }
        change(row)
        settleWait(before, row, ctx.deps.now().getTime())
      }
      return serialize(rows)
    })
  } catch {
    die(ctx, `could not update ${ctx.record}`)
  }
}

/** The options of a subcommand: each flag in `valued` takes the next word, each in `bare` none. */
function options(ctx: Context, sub: string, args: readonly string[], valued: readonly string[], bare: readonly string[] = []): [string, string][] {
  const found: [string, string][] = []
  for (let k = 0; k < args.length; k++) {
    const flag = args[k] ?? ''
    if (bare.includes(flag)) found.push([flag, ''])
    else if (valued.includes(flag)) found.push([flag, args[++k] ?? ''])
    else die(ctx, `${sub}: unknown option ${flag}`)
  }
  return found
}

const last = (found: readonly [string, string][], flag: string): string => found.filter(([f]) => f === flag).at(-1)?.[1] ?? ''

/** Either side may abbreviate the other; the shorter one must still identify a commit. */
function sameCommit(ctx: Context, a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  if (short.length < 7) die(ctx, `ready: head ${short} is too short to identify a commit (7 characters at least)`)
  return long.startsWith(short)
}

/**
 * A record's owner is the orchestration whose stop gate and pane answer for its rows: the first
 * orchestration to write it, until a takeover passes it on. It refuses no write: any session that
 * takes up the project's work, of another orchestration or of none, writes its rows (the operator,
 * 2026-12-26: « le travail doit pouvoir être repris par n'importe quel agent avec ou sans rôle »).
 * Such a write leaves the owner as it is, and registers nothing under the writer.
 */
function guardOwner(ctx: Context): void {
  if (setting(ctx.deps.env, 'CLAUDE_CODE_SESSION_ID') !== undefined) {
    const me = sessionOrchestration(ctx.deps.env)
    // No owner yet, or an empty file: claim now, before the write, so of two first writers one claim stands.
    const { owner, claimed } = me !== '' && isDir(dirname(ctx.record))
      ? claimOwner(ctx.ownerFile, me, orchForm)
      : { owner: orchForm(firstLineOf(ctx.ownerFile)), claimed: false }
    if (claimed) ctx.claimed = true
    ctx.foreign = owner !== '' && me !== owner
  }
  ctx.writing = true
}

/** Whether this session belongs to the orchestration that owns the record: the owner's successor too. */
function readsOwnRecord(ctx: Context): boolean {
  if (!isFile(ctx.ownerFile)) return false
  const owner = orchForm(firstLineOf(ctx.ownerFile))
  return owner !== '' && sessionOrchestration(ctx.deps.env) === owner
}

const recordThere = (ctx: Context): boolean => isFile(ctx.record) || (ctx.registerAbsent && isDir(dirname(ctx.record)))

/**
 * A write registers the record under the session, and so does a read by its owner (a successor
 * taking over reads it first); a read by anyone else leaves the register alone, so a summary never
 * makes a session answer for rows it did not write. Never fails the command.
 */
function registerRecord(ctx: Context): void {
  if (ctx.foreign || (!ctx.writing && !readsOwnRecord(ctx))) return
  const session = setting(ctx.deps.env, 'CLAUDE_CODE_SESSION_ID')
  if (session === undefined || !recordThere(ctx)) return
  try {
    const abs = join(realpathSync(dirname(ctx.record)), basename(ctx.record))
    const list = recordsRegistryPath(stateRoot(ctx.deps.env), session)
    update(list, current => {
      const text = current ?? ''
      return text.split('\n').includes(abs) ? text : `${text}${abs}\n`
    })
  } catch {
    // Registering never fails a command.
  }
}

/** The first write that succeeds names the record's owner; the file is created or left alone. */
function claimRecord(ctx: Context): void {
  if (!ctx.writing || existsSync(ctx.ownerFile) || !recordThere(ctx)) return
  const me = sessionOrchestration(ctx.deps.env)
  if (me !== '') createOnly(ctx.ownerFile, `${me}\n`)
}

/** On every exit: a failed write gives back the claim it made; the record is registered, then claimed. */
function finish(ctx: Context, code: number): void {
  if (code !== 0 && ctx.claimed) releaseOwner(ctx.ownerFile, sessionOrchestration(ctx.deps.env), orchForm)
  registerRecord(ctx)
  if (code === 0) claimRecord(ctx)
}

/**
 * The scripts' data root (the records registry, the round, the to-do lists, the chains, the pull
 * request file), the one the module's dataDir resolves too, so the registry the gate reads and this
 * script writes agree: the directory the protected root's data-root file names, else that root.
 */
export function stateRoot(env: Env): string {
  return orchestratorRoots(env, setting(env, 'HOME')).dataRoot
}

/** The protected root, what runs and is trusted: the one a brief prints as its state directory, `models.json` and `routing/` among its files. */
export function protectedRoot(env: Env): string {
  return orchestratorRoots(env, setting(env, 'HOME')).protectedRoot
}

// ----- the yield data (lib/yield.ts says what a row carries) -----

/** The bound of the one network read of a write: past it, the lines stay unknown and the write goes on. */
const FILES_BOUND_MS = 5000
// The bound of the listing of a repository's merged pull requests, several pages of the forge's search.
const MERGED_BOUND_MS = 60_000

const fileText = (path: string): string | undefined => {
  try {
    return readText(path)
  } catch {
    return undefined
  }
}

const namesIn = (path: string): string[] => {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

const jsonOf = (path: string): unknown => {
  try {
    return JSON.parse(fileText(path) ?? '')
  } catch {
    return undefined
  }
}

/** The quotas the status lines keep, one per account, and the plan this session runs on; undefined when there is none. */
function spendOf(ctx: Context): Row | undefined {
  const home = setting(ctx.deps.env, 'HOME') ?? ''
  const dir = join(protectedRoot(ctx.deps.env), QUOTA_DIR)
  const quotas = namesIn(dir).filter(name => name.endsWith('.json')).flatMap(name => {
    const quota = parseQuota(jsonOf(join(dir, name)))
    return quota === null ? [] : [{ plan: planOfConfig(quota.config, home), five_hour: quota.five_hour, seven_day: quota.seven_day, read_at: quota.at }]
  })
  return quotas.length === 0 ? undefined : { plan: planOfConfig(configDir(ctx.deps.env, home), home), quotas, at: stamp(ctx) }
}

/** github's pull request records: PR_RECORDS_DIR, else `pr-records` under the configuration directory. */
function recordsRoot(ctx: Context): string {
  return setting(ctx.deps.env, 'PR_RECORDS_DIR') ?? join(configDir(ctx.deps.env), 'pr-records')
}

/** The pull requests of a repository github's records hold a review of, at any head; null when they hold nothing of it. */
function reviewedPrs(ctx: Context, repo: string): ReadonlySet<number> | null {
  const dir = join(recordsRoot(ctx), ...repo.toLowerCase().split('/'))
  const heads = namesIn(dir)
  if (heads.length === 0) return null
  const found = heads.flatMap(head => namesIn(join(dir, head)).map(name => name.endsWith('.json') ? parsePrRecord(jsonOf(join(dir, head, name))) : undefined))
  return new Set(found.flatMap(record => record?.kind === 'review' && typeof record.pr === 'number' ? [record.pr] : []))
}

const reviewedOf = (ctx: Context, repo: string, pr: number): boolean | null => reviewedPrs(ctx, repo)?.has(pr) ?? null

/**
 * Whether github's records hold, at `head` (either side may abbreviate it), a review of result pass or fail
 * posted by a session other than this one: the review session's own verdict, which no word of the
 * session that reports it replaces. Outside any session (the operator's shell) any such record counts.
 */
function reviewPostedAt(ctx: Context, head: string): boolean {
  const root = recordsRoot(ctx)
  const me = setting(ctx.deps.env, 'CLAUDE_CODE_SESSION_ID')
  const wanted = head.toLowerCase()
  return namesIn(root).some(owner => namesIn(join(root, owner)).some(name => {
    const repo = join(root, owner, name)
    return namesIn(repo).some(at => (at.startsWith(wanted) || wanted.startsWith(at)) && namesIn(join(repo, at)).some(file => {
      const record = file.endsWith('.json') ? parsePrRecord(jsonOf(join(repo, at, file))) : undefined
      return record?.kind === 'review' && (record.result === 'pass' || record.result === 'fail') && record.session !== me
    }))
  }))
}

/** A pull request's lines outside tests, read on the forge, and its lane, from its plan's note (review.ts), else its size when it left unreviewed. */
async function prFacts(ctx: Context, ref: string): Promise<{ pr: string; lines: number | null; lane: Lane | null }> {
  const { repo, pr } = parsePrRef(ref) ?? die(ctx, `${ctx.cmd}: a pull request <owner/name>#<n> is required, got: ${ref}`)
  const read = await ctx.deps.run(
    ['gh', 'api', '--paginate', `repos/${repo}/pulls/${pr}/files?per_page=100`, '--jq', '.[]|[.additions,.deletions,.filename]|@tsv'],
    { signal: AbortSignal.timeout(FILES_BOUND_MS) },
  )
  const lines = read.status === 0 ? linesOutsideTests(read.stdout) : null
  const planned = field(jsonOf(planNotePath(stateRoot(ctx.deps.env), repo, pr)), 'rounds')
  return { pr: ref, lines, lane: laneOf(typeof planned === 'number' ? planned : undefined, lines, reviewedOf(ctx, repo, pr)) }
}

/** Reads each pull request and keeps it on the row, with the row's lines and lane over all of them. */
async function keepPrs(ctx: Context, id: string, refs: readonly string[]): Promise<void> {
  const read: Awaited<ReturnType<typeof prFacts>>[] = []
  for (const ref of refs) read.push(await prFacts(ctx, ref))
  if (read.length === 0) return
  rewrite(ctx, id, row => {
    const held = objects(row['prs'])
    const same = (a: unknown, b: string): boolean => String(a).toLowerCase() === b.toLowerCase()
    // A figure a later read cannot take (the forge unread) keeps the one already on the row.
    const merged: Row[] = read.map(r => {
      const before = held.find(h => same(h['pr'], r.pr))
      return { pr: r.pr, lines: r.lines ?? before?.['lines'] ?? null, lane: r.lane ?? before?.['lane'] ?? null }
    })
    const prs: Row[] = [...held.filter(h => !read.some(r => same(h['pr'], r.pr))), ...merged]
    Object.assign(row, { prs }, overPrs(prs))
  })
}

/** The pull requests `words` say merged (`<ref> merged`): a reference by the repository's name alone takes its owner from the ledger. */
function mergedIn(lines: ReturnType<typeof ledgerLines>, words: string): string[] {
  return prRefsOf(words).filter(ref => words.includes(`${ref} merged`)).flatMap(ref => {
    if (parsePrRef(ref) !== undefined) return [ref]
    const [name = '', number = ''] = ref.split('#')
    const line = lines.find(l => l.repo.split('/')[1]?.toLowerCase() === name.toLowerCase())
    return line === undefined ? [] : [`${line.repo}#${number}`]
  })
}

/**
 * The pull requests a row's note says merged, kept on the row with their lane as the note is written: a row closed
 * long after its merge had no lane meanwhile. One whose lane is known is not read again.
 */
async function keepMerged(ctx: Context, id: string, note: string): Promise<void> {
  const row = rowOf(ctx, id)
  const lines = [ctx.record, archiveOf(ctx.record)].flatMap(path => ledgerLines(fileText(path) ?? ''))
  const known = new Set(objects(row['prs']).filter(pr => typeof pr['lane'] === 'string').map(pr => String(pr['pr']).toLowerCase()))
  const source = String(field(row['from'], 'pr') ?? '').toLowerCase()
  await keepPrs(ctx, id, [...new Set(mergedIn(lines, note))].filter(ref => !known.has(ref.toLowerCase()) && ref.toLowerCase() !== source))
}

/**
 * The pull requests of a row being closed: those a review named (`facts`, `surface`); with none, those the ledger
 * says its agent worked on, when that agent is on no other row; with none, those the closing words say merged.
 * Never the one its defect came from. A row none of these names keeps its lines unknown.
 */
function rowPrs(ctx: Context, row: Row, words: string): string[] {
  const lines = [ctx.record, archiveOf(ctx.record)].flatMap(path => ledgerLines(fileText(path) ?? ''))
  const source = String(field(row['from'], 'pr') ?? '').toLowerCase()
  const notSource = (refs: readonly string[]): string[] => refs.filter(ref => ref.toLowerCase() !== source)
  const surfacePr = field(row['surface'], 'pr')
  let found = notSource([...objects(row['prs']).map(pr => String(pr['pr'])), ...(typeof surfacePr === 'string' && surfacePr !== '' ? [surfacePr] : [])])
  const agent = typeof row['agent'] === 'string' ? row['agent'] : ''
  if (found.length === 0 && agent !== '' && readRows(ctx).filter(r => r['agent'] === agent).length === 1) {
    found = notSource(lines.filter(line => everyAgentOf(line).includes(agent)).map(line => prKey(line.repo, line.pr)))
  }
  if (found.length === 0) found = notSource(mergedIn(lines, words))
  return [...new Map(found.map(ref => [ref.toLowerCase(), ref])).values()]
}

/** `--from`: the pull request a defect came from, with whether it left unreviewed, or `none`. */
async function fromOf(ctx: Context, ref: string): Promise<unknown> {
  if (ref === 'none') return 'none'
  const parsed = parsePrRef(ref) ?? die(ctx, `${ctx.cmd}: --from takes <owner/name>#<n> or none, got: ${ref}`)
  return { ...await prFacts(ctx, ref), reviewed: reviewedOf(ctx, parsed.repo, parsed.pr) }
}

/** `facts`: what a review round knows that its verdict does not say: its pull requests, and what it kept and set aside, by severity. */
async function facts(ctx: Context, id: string, args: readonly string[]): Promise<void> {
  const found = options(ctx, 'facts', args, ['--head', '--pr', '--kept', '--set-aside'])
  const head = last(found, '--head')
  const refs = found.filter(([flag]) => flag === '--pr').map(([, value]) => value)
  const counted = (name: string): Record<string, number> => {
    const counts: Record<string, number> = {}
    for (const [flag, value] of found) {
      if (flag !== name) continue
      if (!SEVERITIES.some(severity => severity === value)) die(ctx, `facts: ${name} is ${SEVERITIES.join(', ')}, got: ${value}`)
      counts[value] = (counts[value] ?? 0) + 1
    }
    return counts
  }
  const kept = counted('--kept')
  const aside = counted('--set-aside')
  rewrite(ctx, id, row => {
    // The reading the verdict just wrote: the last one of that head.
    const read = objects(row['reads']).findLast(r => r['head'] === head)
    if (read === undefined) return
    // A fail that names nothing kept says nothing of what it found; a pass or an acceptance keeps nothing.
    read['kept'] = read['result'] === 'fail' && Object.keys(kept).length === 0 ? null : kept
    read['set_aside'] = aside
  })
  await keepPrs(ctx, id, refs)
}

/** The ids of the goals the record's goals.md lists; none when it cannot be read. */
function goalIds(ctx: Context): string[] {
  try {
    return parseGoals(readText(ctx.goalsFile) ?? '', ctx.goalsFile).rows.map(row => row.id)
  } catch {
    return []
  }
}

/** The goal a row is given, a goals.md id: refused when the file lists no such goal. */
function goalOf(ctx: Context, sub: string, given: string): string {
  const ids = goalIds(ctx)
  if (!ids.includes(given)) die(ctx, `${sub}: ${given} is no goal of ${ctx.goalsFile} (${ids.join(', ') || 'it lists none'})`)
  return given
}

const oneLine = (words: string): string => words.replace(/\s+/g, ' ').trim()

async function open(ctx: Context, args: readonly string[]): Promise<void> {
  const found = options(ctx, 'open', args, ['--class', '--tier', '--model', '--effort', '--label', '--blocker', '--from', '--seen', '--goal', '--done'], ['--cascade', '--explore'])
  // The row's definition of done, written at its opening: the goal it serves and what is true when it is finished.
  const done = oneLine(last(found, '--done'))
  const asked = currentClass(last(found, '--class'))
  // A defect nobody saw happen is a reading's finding: it calls no worker, the operator rules on it.
  const seen = last(found, '--seen').trim()
  const klass = isDefectClass(asked) && seen === '' ? FINDING_CLASS : asked
  const tier = last(found, '--tier')
  const model = last(found, '--model')
  const effort = last(found, '--effort')
  const label = last(found, '--label')
  const written = found.some(([f]) => f === '--blocker') ? last(found, '--blocker').trim() : undefined
  const { blocker, why } = written === undefined ? { blocker: undefined, why: '' } : datedParts(written)
  // A deliberate bet one tier below the table's row, or one notch below the class's pair: marked,
  // so the summary tells an economy from a cost on the row itself.
  const cascade = found.some(([f]) => f === '--cascade')
  const explore = found.some(([f]) => f === '--explore')
  if (klass === '') die(ctx, 'open: --class is required')
  if (tier === '' && model === '') die(ctx, 'open: --tier or --model is required')
  if (tier !== '' && !['deep', 'standard', 'light'].includes(tier)) die(ctx, `open: unknown tier: ${tier} (expected deep, standard or light)`)
  if (effort !== '' && !EFFORTS.includes(effort)) die(ctx, `open: unknown effort: ${effort} (expected low, medium, high, xhigh or max)`)
  if (effort !== '' && model === '') die(ctx, 'open: --effort needs --model')
  if (explore && model === '') die(ctx, 'open: --explore needs --model')
  if (blocker !== undefined && !blockerValid(blocker)) die(ctx, `open: --blocker takes ${BLOCKER_FORMS}, got: ${blocker}`)
  if (blocker !== undefined && (isParkedDefect(blocker, klass, undefined) || isDatedDefect(blocker, { class: klass }))) die(ctx, `open: ${PARKED_DEFECT}, got: ${blocker}`)
  const fault = blocker === undefined ? undefined : datedFault(blocker, why, !isParkedDefect('measure ', klass, undefined))
  if (fault !== undefined) die(ctx, `open: ${fault}`)
  // The spec's goals are written before the first dispatch, or done is measured against the plan alone.
  if (!isFile(ctx.goalsFile)) die(ctx, `open: no goals.md beside ${ctx.record}: write the spec's goals first, dispatch-record.sh goals ${ctx.record} init --spec <path>|none`)
  // No row is left without an end (the operator, 2026-12-26): its sentence is written by who opens it.
  if (done === '') die(ctx, 'open: --done is required: one sentence of what is true when the row is finished, --done "<…>"')
  const goal = last(found, '--goal').trim() === '' ? '' : goalOf(ctx, 'open', last(found, '--goal').trim())
  const unplanned = (await ctx.deps.run([...ctx.deps.goals, 'unplanned', ctx.goalsFile])).stdout.split('\n').filter(g => g !== '')
  for (const goal of unplanned) warn(ctx, `${goal} is in no phase and not ruled out: plan it or put it to the operator`)
  if (unplanned.length > 0) warn(ctx, (await ctx.deps.run([...ctx.deps.goals, 'line', ctx.goalsFile])).stdout.replace(/\n+$/, ''))
  const from = found.some(([f]) => f === '--from') ? await fromOf(ctx, last(found, '--from')) : undefined
  const spend = spendOf(ctx)
  let id = 0
  try {
    update(ctx.record, current => {
      const content = current ?? ''
      id = nextId(parseRecord(content))
      const row: Row = { id, opened: stamp(ctx), class: klass, tier, label, rounds: 0, state: 'open', verdict: '', cascade }
      if (model !== '') Object.assign(row, { model, effort, explore, cost_usd: 0, sessions: [], cost_incomplete: false })
      if (blocker !== undefined) row['blocker'] = blocker
      if (why !== '') row['why'] = why
      if (from !== undefined) row['from'] = from
      if (seen !== '') row['seen'] = seen
      if (goal !== '') row['goal'] = goal
      row['done'] = done
      if (spend !== undefined) row['spend'] = spend
      Object.assign(row, openWait(row, ctx.deps.now().getTime()))
      return `${content}${content === '' || content.endsWith('\n') ? '' : '\n'}${JSON.stringify(row)}\n`
    })
  } catch {
    die(ctx, `could not update ${ctx.record}`)
  }
  ctx.row = String(id)
  say(ctx, String(id))
  if (klass !== asked) {
    warn(ctx, `row ${id} is a finding, not a ${asked}: nothing says it was seen to happen, so it calls no worker and the operator rules on it. Seen in service, at a trial or by a red test, or ordered by him: dispatch-record.sh seen ${ctx.record} ${id} "<what was seen, where, when, or his dated words>" (or open with --seen)`)
    return
  }
  // A row with no goal is not refused: it counts outside the goals. A goals.md that lists no goal has none to name.
  if (goal === '' && goalIds(ctx).length > 0) {
    warn(ctx, `row ${id} names no goal of goals.md (it counts outside the goals): dispatch-record.sh finish ${ctx.record} ${id} --goal <G> (or open with it)`)
  }
  noteStep(ctx, 'open', String(id), 'implement', 'start')
}

function review(ctx: Context, id: string, args: readonly string[]): void {
  const found = options(ctx, 'review', args, ['--head', '--norms'])
  const head = last(found, '--head')
  const norms = last(found, '--norms')
  if (head === '') die(ctx, 'review: --head is required')
  // Norms is on demand: --norms is given only when a norms check ran, `tool`, or the project ships
  // none, `none`, and nothing else: `none` is a fact about the PROJECT.
  if (norms !== '' && norms !== 'tool' && norms !== 'none') die(ctx, `review: unknown norms value: ${norms} (expected tool, or none when the project ships no norms check)`)
  // Only the LAST review is kept: the question `ready` asks is about the head in front of it now.
  // It raises no `rounds`: the review verdict tool counts the round, once, on the row naming the pull request.
  const at = stamp(ctx)
  rewrite(ctx, id, row => {
    row['review'] = { head, norms, at }
  })
  noteStep(ctx, 'review', id, 'review', 'end', head)
}

// The results a verdict takes: the review record's own (hooks/review.ts writes both).
const RESULTS = ['pass', 'fail', 'accepted']
/** The few words of a verdict: one line the orchestrator reads, never the findings themselves. */
export const VERDICT_WORDS_MAX = 120

/**
 * `verdict`: level 1 of a review, the only one the orchestrator reads. The verdict, its few words
 * and the path of the review session's findings index (level 2, one line per finding, each
 * pointing at its detail file, level 3) go in the row's review; a new review round voids it, a
 * correction keeps it, and it counts no round.
 */
function verdict(ctx: Context, id: string, args: readonly string[]): void {
  const found = options(ctx, 'verdict', args, ['--head', '--result', '--words', '--findings'], ['--reviewed'])
  const reviewed = found.some(([flag]) => flag === '--reviewed')
  const head = last(found, '--head')
  const result = last(found, '--result')
  const words = last(found, '--words').trim()
  const findings = last(found, '--findings')
  if (head === '') die(ctx, 'verdict: --head is required')
  if (head.length < 7) die(ctx, `verdict: head ${head} is too short to identify a commit (7 characters at least)`)
  if (!RESULTS.includes(result)) die(ctx, `verdict: --result is ${RESULTS.join(', ').replace(/, (?=[^,]*$)/, ' or ')}, got: ${result || 'nothing'}`)
  if (words === '') die(ctx, 'verdict: --words "<a few words>" is required')
  if (words.includes('\n') || words.length > VERDICT_WORDS_MAX) die(ctx, `verdict: --words is one line of at most ${VERDICT_WORDS_MAX} characters: the findings stay in their index`)
  if (findings !== '' && !findings.startsWith('/')) die(ctx, `verdict: --findings is the absolute path of the review's findings index, got: ${findings}`)
  // Every verdict, an acceptance too, answers a review session's reading: the row takes it only once github holds
  // that session's pass or fail at this head, so the guard on a delivery never lifts on the word of the session that reports it.
  if (!reviewPostedAt(ctx, head)) {
    die(ctx, `verdict: no review session has posted a pass or a fail at ${head}: have a review session (\`Review: <subject>\`) record its verdict at that head with the review tool (mcp__orchestrator__review), then write this one, ${result} included; the session that reports a verdict is not the one that posts it`)
  }
  const reviewedHead = text(or(field(rowOf(ctx, id)['review'], 'head'), ''))
  const unreviewed = reviewedHead === ''
  // `--reviewed`: the verdict is the review of its head (the review tool's), so a row whose review
  // is of another head, or of none, gets a review at this one, as `review` would write it.
  // The same commit either side may abbreviate, as `ready` reads it: a stored head too short to name one is another head.
  const replaced = reviewed && !(reviewedHead.length >= 7 && sameCommit(ctx, reviewedHead, head))
  if (unreviewed && !reviewed) warn(ctx, `verdict: row ${id} has no review recorded: recording the verdict anyway`)
  const at = stamp(ctx)
  rewrite(ctx, id, r => {
    // One reading per verdict, never replaced: `facts` completes it.
    r['reads'] = [...objects(r['reads']), { head, result, index: findings === '' ? null : findings, at }]
    const held = field(r, 'review')
    const object = typeof held === 'object' && held !== null && !Array.isArray(held) ? (held as Row) : {}
    // The review of another head is replaced whole: its correction round answered that head, not this one.
    if (replaced) {
      for (const key of Object.keys(object)) delete object[key]
      Object.assign(object, { head, norms: '', at })
    }
    // The rounds the row counted when the verdict fell: a pass at 1 is a first-pass success.
    object['verdict'] = { head, result, words, findings: findings === '' ? null : findings, rounds: asNumber(r['rounds']), at }
    r['review'] = object
  })
  if (replaced) noteStep(ctx, 'review', id, 'review', 'end', head)
  say(ctx, `row ${id}: ${result} — ${words} — findings: ${findings || 'none'}`)
}

function fixed(ctx: Context, id: string, args: readonly string[]): void {
  const head = last(options(ctx, 'fixed', args, ['--head']), '--head')
  if (head === '') die(ctx, 'fixed: --head is required')
  const row = rowOf(ctx, id)
  const previous = text(or(field(field(row['review'], 'fixed'), 'head'), ''))
  // One head's correction round is counted once, whoever writes it first: the review tool or a hand.
  if (head.length >= 7 && previous.length >= 7 && sameCommit(ctx, previous, head)) {
    say(ctx, `row ${id}: already fixed at ${previous}, nothing counted`)
    ctx.unchanged = true
    return
  }
  if (text(or(field(row['review'], 'head'), '')) === '') warn(ctx, `fixed: row ${id} has no review recorded: the correction round should answer a review round, recording it anyway`)
  if (previous !== '') warn(ctx, `fixed: row ${id} already has its correction round at ${previous}: recording a second one anyway`)
  const at = stamp(ctx)
  rewrite(ctx, id, r => {
    r['rounds'] = asNumber(r['rounds']) + 1
    // The rounds that are corrections, no review reading owed for them.
    r['fixes'] = asNumber(r['fixes']) + 1
    const reviewed = field(r, 'review')
    const object = typeof reviewed === 'object' && reviewed !== null && !Array.isArray(reviewed) ? (reviewed as Row) : {}
    object['fixed'] = { head, at }
    r['review'] = object
  })
  noteStep(ctx, 'fixed', id, 'correction', 'end', head)
}

function surface(ctx: Context, id: string, args: readonly string[]): void {
  let kind = ''
  let pr = ''
  let reason = ''
  for (let k = 0; k < args.length; k++) {
    const flag = args[k] ?? ''
    if (flag !== '--ui' && flag !== '--minor' && flag !== '--none') die(ctx, `surface: unknown option ${flag}`)
    if (kind !== '') die(ctx, 'surface: give one of --ui, --minor or --none')
    if (flag === '--ui') [kind, pr] = ['ui', args[++k] ?? '']
    else if (flag === '--minor') [kind, reason] = ['minor', args[++k] ?? '']
    else kind = 'none'
  }
  if (kind === '') die(ctx, 'surface: give one of --ui <owner/repo>#<n>, --minor <reason> or --none')
  if (kind === 'ui' && !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+#[0-9]+$/.test(pr)) die(ctx, `surface: --ui takes the pull request as <owner/repo>#<number>, got: ${pr || 'nothing'}`)
  if (kind === 'minor' && reason === '') die(ctx, 'surface: --minor needs the reason the operator will read')
  const at = stamp(ctx)
  rewrite(ctx, id, row => { row['surface'] = { kind, pr, reason, at } })
  if (kind === 'ui') noteLink(ctx, 'orchestrator.dispatch.surface', id, {}, { repo: pr.slice(0, pr.indexOf('#')), pr: Number(pr.slice(pr.indexOf('#') + 1)) })
}

function audit(ctx: Context, id: string, args: readonly string[]): void {
  let head = ''
  let images = ''
  const defects: string[] = []
  for (let k = 0; k < args.length; k++) {
    const flag = args[k] ?? ''
    const value = args[k + 1] ?? ''
    if (flag === '--head') head = value
    else if (flag === '--images') images = value
    else if (flag === '--defect') {
      if (value === '') die(ctx, 'audit: --defect needs the defect, as the operator will read it')
      defects.push(value)
    } else die(ctx, `audit: unknown option ${flag}`)
    k++
  }
  if (head === '') die(ctx, 'audit: --head is required')
  if (head.length < 7) die(ctx, `audit: head ${head} is too short to identify a commit (7 characters at least)`)
  if (!/^[1-9][0-9]*$/.test(images)) die(ctx, `audit: --images takes the number of images the screenshots agent audited, got: ${images || 'nothing'}`)
  const at = stamp(ctx)
  rewrite(ctx, id, row => { row['audit'] = { head, images: Number(images), defects, at } })
}

async function ready(ctx: Context, id: string, args: readonly string[]): Promise<void> {
  const head = last(options(ctx, 'ready', args, ['--head']), '--head')
  if (head === '') die(ctx, 'ready: --head is required')
  const row = rowOf(ctx, id)
  const reviewed = text(or(field(row['review'], 'head'), ''))
  const fixedHead = text(or(field(field(row['review'], 'fixed'), 'head'), ''))
  // The surface first, before any reading of the heads: a pull request with no screenshot is not
  // ready whatever was reviewed, and the no-review warning below must not let it by.
  const surfaceOf = row['surface']
  const kind = text(or(field(surfaceOf, 'kind'), ''))
  const pr = text(field(surfaceOf, 'pr'))
  let surfaceLine = ''
  if (kind === '') die(ctx, `ready: row ${id} does not say whether its pull request changes a frontend surface: record it with \`surface\` (--ui <owner/repo>#<n>, --minor <reason> or --none)`)
  if (kind === 'ui') {
    const at = pr.lastIndexOf('#')
    const read = await ctx.deps.run(['gh', 'pr', 'view', pr.slice(at + 1), '-R', at === -1 ? pr : pr.slice(0, at), '--json', 'body', '-q', '.body'])
    if (read.status !== 0) die(ctx, `ready: could not read the description of ${pr}: its screenshots are unverified, not ready`)
    // A markdown image or an HTML one, which is what an uploaded attachment becomes; code is text.
    const shots = countShots(read.stdout.replace(/\n+$/, ''))
    if (shots === 0) die(ctx, `ready: ${pr} changes a frontend surface and its description carries no screenshot: not ready`)
    // Counted is not looked at: the screenshots agent's audit of every image, at a head the rules
    // below accept, with no defect seen.
    const recorded = row['audit']
    if (!truthy(recorded)) die(ctx, `ready: no audit of the images on ${pr} is recorded: the screenshots agent audits each one, and the audit is recorded with \`audit <record> ${id} --head <sha> --images <n>\`: not ready`)
    const aHead = text(field(recorded, 'head'))
    const aImages = asNumber(field(recorded, 'images'))
    if (![head, reviewed, fixedHead].some(h => h !== '' && sameCommit(ctx, aHead, h))) {
      die(ctx, `ready: the images on ${pr} were audited at ${aHead}, head is ${head}: audit them again at the head in front of you`)
    }
    if (aImages < shots) die(ctx, `ready: the audit covers ${aImages} image(s), the description of ${pr} carries ${shots}: audit every image`)
    const defects = asList(field(recorded, 'defects'))
    if (defects.length > 0) die(ctx, `ready: the audit of ${pr} recorded ${defects.length} defect(s): ${defects.map(text).join('; ')}. Fix each one, retake the capture, and audit again: not ready`)
    surfaceLine = `${shots} screenshot(s) on ${pr}, audited clean at ${aHead}`
  } else if (kind === 'minor') {
    surfaceLine = `frontend change ruled minor: ${text(field(surfaceOf, 'reason'))} - tell the operator this reason with the ready`
  } else if (kind === 'none') {
    surfaceLine = 'no frontend surface'
  }
  // The review at the head and the `Ready` label are the github ready gate's, never this pre-check's.
  say(ctx, `ready: row ${id}: ${surfaceLine}`)
}

async function cost(ctx: Context, id: string, args: readonly string[]): Promise<void> {
  const found = options(ctx, 'cost', args, ['--session'], ['--recount'])
  const session = last(found, '--session')
  // A row written before the `unpriced` list, incomplete with a figure already counted, cannot say
  // which of its sessions was the unpriced one: the caller names it.
  const force = found.some(([f]) => f === '--recount')
  if (session === '') die(ctx, 'cost: --session is required')
  const row = rowOf(ctx, id)
  const sessions = asList(or(row['sessions'], []))
  const legacyUnpriced = row['unpriced'] === undefined || row['unpriced'] === null
  // A session counted while its model had no price is counted again once it has one; a session
  // counted with a figure is never counted twice.
  let recount = !sessions.includes(session) ? 'new'
    : asList(or(row['unpriced'], [])).includes(session) ? 'recount'
    : legacyUnpriced && row['cost_incomplete'] === true && or(row['cost_usd'], 0) === 0 ? 'recount'
    : 'counted'
  if (force) {
    if (!(legacyUnpriced && row['cost_incomplete'] === true && sessions.includes(session))) {
      die(ctx, `cost: --recount is for a row written before the unpriced list, incomplete, that counts session ${session}; row ${id} is not one`)
    }
    recount = 'named'
  }
  // What each priced session was counted for: a session counted again once it grew (a resumed one closed
  // again) adds the difference. A session counted before this was kept is left as it is.
  const counts = (row['session_usd'] ?? {}) as Record<string, unknown>
  const before = recount === 'counted' ? counts[session] : undefined
  const already = `cost: session ${session} is already counted on row ${id} (a row written before the unpriced list takes --recount naming its unpriced session)`
  if (recount === 'counted' && typeof before !== 'number') {
    warn(ctx, already)
    ctx.unchanged = true
    return
  }
  // The launcher's close and the module both write a session's cost: one row of the record counts it.
  const elsewhere = recount === 'new' ? readRows(ctx).find(other => asList(other['sessions']).includes(session)) : undefined
  if (elsewhere !== undefined) {
    warn(ctx, `cost: session ${session} is already counted on row ${text(elsewhere['id'])}, not counted again on row ${id}`)
    ctx.unchanged = true
    return
  }
  const measured = await ctx.deps.run(['python3', ctx.deps.routingPy, 'cost', '--session', session, '--json'], { stderr: 'inherit' })
  if (measured.status !== 0) die(ctx, `cost: could not measure session ${session}`)
  let usd: unknown
  try {
    usd = or(field(JSON.parse(measured.stdout), 'cost_usd'), null)
  } catch {
    die(ctx, `could not update ${ctx.record}`)
  }
  if (usd !== null && typeof usd !== 'number') die(ctx, `could not update ${ctx.record}`)
  if (typeof before === 'number' && (usd === null || usd <= before)) {
    warn(ctx, already)
    ctx.unchanged = true
    return
  }
  if (usd === null) warn(ctx, `cost: session ${session} has an unpriced model: row ${id} is marked cost_incomplete`)
  rewrite(ctx, id, r => {
    // The legacy reading (incomplete, nothing counted, no list) names every counted session
    // unpriced, so the list is seeded from the sessions on the first recount; --recount names it.
    const seeded = recount === 'named' ? [session]
      : asList(or(r['unpriced'], r['cost_incomplete'] === true && or(r['cost_usd'], 0) === 0 ? asList(or(r['sessions'], [])) : []))
    r['unpriced'] = seeded
    r['sessions'] = [...asList(or(r['sessions'], [])).filter(s => s !== session), session]
    const others = seeded.filter(s => s !== session)
    if (usd === null) {
      r['unpriced'] = [...others, session]
      r['cost_incomplete'] = true
    } else {
      r['unpriced'] = others
      r['cost_usd'] = asNumber(or(r['cost_usd'], 0)) + usd - asNumber(before)
      r['cost_incomplete'] = others.length > 0
      r['session_usd'] = { ...(r['session_usd'] as Record<string, unknown> | undefined), [session]: usd }
    }
  })
  say(ctx, `cost: row ${id} +${text(usd === null ? null : usd - asNumber(before))} (session ${session})`)
  noteLink(ctx, 'orchestrator.dispatch.cost', id, { session })
}

// ----- what a close or a postponement must show -----

const NO_OCCURRENCE = /\b(?:0|no|zero|zéro|aucune?)\s+(?:new\s+|nouvelle\s+)?occurrences?\b|faute d['’]occurrence|\bno recurrence\b|\bnot seen again\b/i
const DETECTOR = /\bdetector:\s*\S/i


/** A row's words and the ones the command adds to them. */
const withNote = (row: Row, words = ''): string => `${typeof row['note'] === 'string' ? row['note'] : ''}\n${words}`

/** Nothing seen is a fact only of what was looked at: words that claim no occurrence name it. */
function guardOccurrence(ctx: Context, words: string): void {
  if (NO_OCCURRENCE.test(words) && !DETECTOR.test(words)) {
    die(ctx, `${ctx.cmd}: these words claim no occurrence: name what was read for it in them, \`detector: <what was read>\`; with nothing that measures the defect, the row is neither closed nor put off on it`)
  }
}

async function close(ctx: Context, id: string, args: readonly string[]): Promise<void> {
  const found = options(ctx, 'close', args, ['--verdict', '--from'])
  const verdict = last(found, '--verdict')
  if (verdict === '') die(ctx, 'close: --verdict is required')
  const held = rowOf(ctx, id)
  const words = withNote(held, verdict)
  guardOccurrence(ctx, words)
  const from = found.some(([f]) => f === '--from') ? await fromOf(ctx, last(found, '--from')) : undefined
  const closed = stamp(ctx)
  rewrite(ctx, id, row => Object.assign(row, { state: 'closed', verdict, closed }, from === undefined ? {} : { from }))
  const row = rowOf(ctx, id)
  // The end criterion written at the opening, said again beside the verdict that closes the row.
  if (truthy(row['done'])) say(ctx, `row ${id} was to be finished when: ${text(row['done'])}`)
  if (row['from'] === undefined && isDefectClass(row['class'])) {
    warn(ctx, `close: row ${id} does not say where its defect came from: close it again with --from <owner/name>#<n>, the pull request that brought it, or --from none`)
  }
  await keepPrs(ctx, id, rowPrs(ctx, row, verdict).filter(ref => parsePrRef(ref) !== undefined))
  noteLink(ctx, 'orchestrator.dispatch.close', id, { prs: prRefsOf(verdict) })
}

/** The pull requests a repository merged in a period, on the forge; null when it cannot be read. */
async function mergedPrs(ctx: Context, repo: string, since: string, until: string): Promise<MergedPr[] | null> {
  const read = await ctx.deps.run(
    ['gh', 'pr', 'list', '-R', repo, '--state', 'merged', '--limit', '1000', ...(since ? ['--search', `merged:>=${since}`] : []), '--json', 'number,additions,deletions,mergedAt',
      '--jq', '.[]|[.number,.additions+.deletions,.mergedAt]|@tsv'],
    { signal: AbortSignal.timeout(MERGED_BOUND_MS) },
  )
  if (read.status !== 0) return null
  return read.stdout.split('\n').filter(line => line !== '').map(line => line.split('\t'))
    .filter(([, , at = '']) => at >= since && (until === '' || at < until))
    .map(([number, lines]) => ({ number: Number(number), lines: Number(lines) }))
}

/** `yield`: the table of what each class and lane found and cost, over a period, then each `--repo`'s merged pull requests. Reads only. */
async function yieldReport(ctx: Context, args: readonly string[]): Promise<void> {
  const found = options(ctx, 'yield', args, ['--since', '--until', '--repo'])
  const repos = found.filter(([flag]) => flag === '--repo').map(([, value]) => value)
  for (const repo of repos) if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) die(ctx, `yield: --repo takes <owner/name>, got: ${repo || 'nothing'}`)
  for (const [flag, value] of found) {
    if (flag !== '--repo' && !/^\d{4}-\d{2}-\d{2}(T[0-9:]+Z)?$/.test(value)) die(ctx, `yield: ${flag} takes a date, YYYY-MM-DD or an ISO UTC time, got: ${value || 'nothing'}`)
  }
  if (!isFile(ctx.record)) return say(ctx, `dispatch-record: no record at ${ctx.record}`)
  const [rows, since, until] = [readRows(ctx).map(withCurrentClass), last(found, '--since'), last(found, '--until')]
  for (const line of yieldLines(rows, since, until)) say(ctx, line)
  for (const repo of repos) {
    const merged = await mergedPrs(ctx, repo, since, until)
    if (merged === null) say(ctx, `merged pull requests of ${repo}: the forge could not be read`)
    else for (const line of [...mergedLines(rows, repo, merged, reviewedPrs(ctx, repo), since, until), ...trialLines(rows, repo, merged, since, until)]) say(ctx, line)
  }
}

/**
 * A row still open, as a successor reads it: deferred with the ruling it waits on, or open; then
 * its blocker when it waits on something, its note of judgment, and the verdict line of its review.
 */
export function openLine(row: Row, short = false): string {
  const line = truthy(row['deferred'])
    ? `deferred=${text(row['id'])} label=${text(row['label'])} ruling=${text(row['deferred'])}`
    : `open=${text(row['id'])} label=${text(row['label'])}`
  const blocker = typeof row['blocker'] === 'string' && row['blocker'] !== 'none' ? ` blocker=${row['blocker']}` : ''
  const agent = typeof row['agent'] === 'string' && row['agent'] !== '' ? ` agent=${row['agent']}` : ''
  const note = typeof row['note'] === 'string' && row['note'] !== '' ? ` note=${row['note']}` : ''
  const v = field(row['review'], 'verdict')
  // Short, as a takeover prints it: the verdict's result at its head; its words and findings stay in the record.
  const verdict = !truthy(v) ? '' : short ? ` verdict=${text(field(v, 'result'))}@${text(field(v, 'head')).slice(0, 7)}` : ` verdict=${text(field(v, 'result'))}@${text(field(v, 'head')).slice(0, 7)} — ${text(field(v, 'words'))} — findings=${text(or(field(v, 'findings'), 'none'))}`
  return `${line}${blocker}${agent}${note}${verdict}`
}

const isOpen = (row: Row): boolean => row['state'] === 'open'

/** A row's group: its pair when it has one, its tier otherwise, so tier rows read as they did. */
export function keyOf(row: Row): string {
  if (truthy(row['model'])) {
    const effort = text(or(row['effort'], ''))
    return plus('pair=', row['model'], '/', effort === '' ? 'default' : effort)
  }
  return plus('tier=', row['tier'])
}

const bare = (key: string): string => key.replace(/^(tier|pair)=/, '')

interface Group {
  readonly klass: unknown
  readonly key: string
  readonly rows: Row[]
}

function groups(rows: readonly Row[]): Group[] {
  return groupBy(rows, row => plus(row['class'], ' ', keyOf(row)))
    .map(g => ({ klass: g[0]?.['class'], key: keyOf(g[0] ?? {}), rows: g }))
    .sort((a, b) => order(a.klass, b.klass) || order(a.key, b.key))
}

/** The statistics of a record: per class and key, escapes, cascades, explorations, then the open rows. */
export function summaryLines(recorded: readonly Row[]): string[] {
  const rows = recorded.map(withCurrentClass)
  const lines: string[] = []
  const all = groups(rows).map(g => {
    const n = g.rows.length
    const avg = n === 0 ? 0 : g.rows.reduce((sum, row) => sum + asNumber(row['rounds']), 0) / n
    const costs = g.rows.filter(row => row['state'] === 'closed' && !truthy(row['cost_incomplete']) && asNumber(or(row['cost_usd'], 0)) > 0).map(row => asNumber(row['cost_usd']))
    return { ...g, n, avg, costs, closed: g.rows.filter(row => row['state'] === 'closed').length }
  })
  for (const g of all) {
    const costAvg = g.costs.length > 0 ? ` cost_avg=${round((g.costs.reduce((a, b) => a + b, 0) / g.costs.length) * 10000) / 10000}` : ''
    lines.push(`class=${text(g.klass)} ${g.key} dispatches=${g.n} closed=${g.closed} rounds_avg=${tenth(g.avg)}${costAvg}`)
  }
  for (const g of all.filter(g => g.avg > 1)) lines.push(`signal=${text(g.klass)} at ${bare(g.key)} averages ${tenth(g.avg)} rounds: the drop did not pay, revert it for this class`)
  const isEscaped = (row: Row): boolean => row['escaped'] === true
  const escapes = all.filter(g => g.rows.some(isEscaped))
  for (const g of escapes) lines.push(`escapes=${text(g.klass)} at ${bare(g.key)}: ${g.rows.filter(isEscaped).length} of ${g.n} rows had a defect found later`)
  for (const g of escapes) lines.push(`signal=double-read ${text(g.klass)} at ${bare(g.key)}: an approval missed a defect. Give the next round a SECOND reader with a different lens, and keep a finding only when both see it`)
  // A cascade pays when it closes in one round: the attempt cost nothing beyond itself. Below
  // half, the retries cost more than the tier they saved, which is the whole test.
  const cascades = groups(rows.filter(row => row['cascade'] === true)).map(g => ({ ...g, paid: g.rows.filter(row => row['rounds'] === 0).length }))
  for (const g of cascades) lines.push(`cascade=${text(g.klass)} at ${bare(g.key)}: ${g.paid} of ${g.rows.length} paid`)
  for (const g of cascades.filter(g => g.rows.length >= 2 && g.paid * 2 < g.rows.length)) {
    lines.push(`signal=stop cascading ${text(g.klass)} at ${bare(g.key)}: ${g.paid} of ${g.rows.length} paid, the retries cost more than the tier saved`)
  }
  // Exploration: one that cost a corrective round or let a defect escape freezes its class for
  // the build; three that closed in one round promote the lower pair.
  const explored = groupBy(rows.filter(row => row['explore'] === true && row['state'] === 'closed'), row => row['class'])
  const costly = (row: Row): boolean => asNumber(row['rounds']) > 1 || row['escaped'] === true
  for (const g of explored.filter(g => g.some(costly))) lines.push(`frozen=${text(g[0]?.['class'])}`)
  for (const g of explored.filter(g => !g.some(costly))) {
    for (const pair of groupBy(g, keyOf).filter(p => p.length >= 3)) lines.push(`promote=${text(pair[0]?.['class'])} ${keyOf(pair[0] ?? {}).replace(/^pair=/, '')}`)
  }
  // The rows still open are work: deferred, in flight, or lost. A successor reads them as such.
  lines.push(...rows.filter(isOpen).map(row => openLine(row)))
  return lines
}

function summary(ctx: Context, args: readonly string[]): void {
  let onlyOpen = false
  let idsOnly = false
  let labelIds = ''
  for (let k = 0; k < args.length; k++) {
    const flag = args[k] ?? ''
    if (flag === '--open') onlyOpen = true
    else if (flag === '--ids') idsOnly = true
    else if (flag === '--label') {
      const value = args[k + 1] ?? ''
      if (!/^[0-9]+(,[0-9]+)*$/.test(value)) die(ctx, 'summary: --label needs the row ids, comma-separated (--label 3,7)')
      labelIds = value
      k++
    } else die(ctx, `summary: unknown argument ${flag} (expected --open, --ids or --label <id>[,<id>...])`)
  }
  if ((idsOnly || labelIds !== '') && !onlyOpen) die(ctx, 'summary: --ids and --label read the open rows: add --open')
  if (idsOnly && labelIds !== '') die(ctx, 'summary: --ids and --label are two readings: run one, then the other')
  if (!isFile(ctx.record)) {
    say(ctx, `dispatch-record: no record at ${ctx.record}`)
    return
  }
  const rows = readRows(ctx)
  const open = rows.filter(isOpen)
  if (idsOnly) {
    say(ctx, `open=${open.filter(row => !truthy(row['deferred'])).length}`)
    say(ctx, `deferred=${open.filter(row => truthy(row['deferred'])).length}`)
    say(ctx, `ids: ${open.map(row => text(row['id'])).join(' ')}`)
    return
  }
  if (labelIds !== '') {
    const ids = labelIds.split(',').map(Number)
    for (const row of rows.filter(row => ids.includes(asNumber(row['id'])) && typeof row['id'] === 'number' && isOpen(row))) say(ctx, openLine(row))
    // A row asked for that is closed or absent is a stale hand-over: said, never printed.
    for (const gone of ids.filter(i => !open.some(row => row['id'] === i))) warn(ctx, `summary: row ${gone} is not open in ${ctx.record}`)
    return
  }
  for (const line of onlyOpen ? open.map(row => openLine(row)) : summaryLines(rows)) say(ctx, line)
  // The operator's requests are kept in the owner's own list, which nobody else reads once that session has ended.
  const owner = orchForm(firstLineOf(ctx.ownerFile))
  if (!onlyOpen || owner === '' || owner === sessionOrchestration(ctx.deps.env)) return
  const asked = openTodos(todoItems(readText(todoPath(stateRoot(ctx.deps.env), owner)) ?? '')).length
  if (asked > 0) warn(ctx, `${asked} open request(s) of the operator are in the list of ${owner}: once it runs no more, the session that takes up its work takes them, \`todo\` take with from "${owner}"`)
}

async function goals(ctx: Context, args: readonly string[]): Promise<void> {
  const sub = args[0] ?? ''
  if (sub === '') die(ctx, 'goals: a subcommand is required (init, status, plan, met, rule-out, defer, reopen or check)')
  if (!GOAL_SUBS.includes(sub)) die(ctx, `goals: unknown subcommand: ${sub} (expected init, status, plan, met, rule-out, defer, reopen or check)`)
  ctx.registerAbsent = true
  if (sub === 'init') mkdirSync(dirname(ctx.record), { recursive: true })
  const code = await ctx.deps.passThrough([...ctx.deps.goals, sub, ctx.goalsFile, ...args.slice(1)])
  if (code === 0 && sub === 'met') {
    const evidence = args.filter((_, k) => args[k - 1] === '--evidence')
    noteLink(ctx, 'orchestrator.goals.met', null, { goal: args[1] ?? null, prs: prRefsOf(evidence.join(' ')) })
  }
  throw new Exit(code)
}

/** Rows that change by one fixed step. */
const STEPS: Readonly<Record<string, (row: Row) => void>> = {
  round: row => { row['rounds'] = asNumber(row['rounds']) + 1 },
  undefer: row => { delete row['deferred'] },
  escaped: row => { row['escaped'] = true },
}

/** The pull request a ledger command names, or the command dies saying what it takes. */
function prOf(ctx: Context, sub: string, ref: string): { repo: string; pr: number } {
  if (ref === '') die(ctx, `${sub}: a pull request <owner/name>#<n> is required`)
  return parsePrRef(ref) ?? die(ctx, `${sub}: a pull request <owner/name>#<n> is required, got: ${ref}`)
}

/** `pr`: sets the pull request's one line in the ledger, its start kept while its status holds. */
function setPr(ctx: Context, args: readonly string[]): void {
  const { repo, pr } = prOf(ctx, 'pr', args[0] ?? '')
  const found = options(ctx, 'pr', args.slice(1), ['--working', '--review', '--waiting', '--parked'])
  const only = found.length === 1 ? found[0] : undefined
  if (only === undefined) die(ctx, 'pr: give one of --working "<worker>", --waiting "<what>" or --parked "<the operator\'s words, dated>"')
  const [flag, value] = only
  if (value.trim() === '') die(ctx, `pr: ${flag} needs its text`)
  const detail = value.trim()
  const set: LedgerSet = flag === '--working' || flag === '--review' ? { repo, pr, status: 'working', agent: detail, ...(flag === '--review' ? { review: true as const } : {}) }
    : flag === '--waiting' ? { repo, pr, status: 'waiting', on: detail } : { repo, pr, status: 'parked', ruling: detail }
  let written = ''
  try {
    update(ctx.record, current => {
      const previous = ledgerLines(current ?? '').find(line => line.repo === repo && line.pr === pr)
      const line = ledgerLineOf(set, ctx.deps.now(), previous)
      written = `${prKey(repo, pr)} ${statusText(line)}`
      // The agent put to work here no longer works on the record's other pull requests.
      return withLine(set.status === 'working' ? withoutEarlier(current ?? '', detail) : current ?? '', line)
    })
  } catch {
    die(ctx, `could not update ${ctx.record}`)
  }
  say(ctx, written)
}

/** `pr-archive`: moves the pull request's line to the archive beside the record, the archive written first. */
function archivePr(ctx: Context, args: readonly string[]): void {
  const { repo, pr } = prOf(ctx, 'pr-archive', args[0] ?? '')
  if (args.length > 1) die(ctx, `pr-archive: unexpected argument ${args[1]}`)
  const key = prKey(repo, pr)
  const line = ledgerLines(isFile(ctx.record) ? readText(ctx.record) ?? '' : '').find(l => l.repo === repo && l.pr === pr)
  if (line === undefined) {
    // A line archived before this call is done, not missing: the archive tells the two apart.
    const archive = archiveOf(ctx.record)
    const archived = isFile(archive) && ledgerLines(readText(archive) ?? '').some(l => l.repo === repo && l.pr === pr)
    if (archived) {
      ctx.unchanged = true
      return say(ctx, `already archived ${key}`)
    }
    die(ctx, `pr-archive: ${key} has no line in ${ctx.record}`)
  }
  // The module closes a pull request's agent from its line once it is merged or closed, then archives the line itself.
  // Archived by hand at the merge (seen 2026-11-30, three times), the line was gone before the module read the merge,
  // and its agent stayed open 86 to 150 minutes.
  if (line.status === 'working') {
    die(ctx, `pr-archive: ${key} is still worked on by ${line.agent ?? 'an agent'}: the module closes that agent once the pull request is merged or closed, then archives the line itself. Leave it.`)
  }
  try {
    update(archiveOf(ctx.record), current => withArchived(current ?? '', [line], ctx.deps.now()))
    update(ctx.record, current => withoutLines(current ?? '', [key]))
  } catch {
    die(ctx, `could not move ${key} to ${archiveOf(ctx.record)}`)
  }
  say(ctx, `archived ${key}`)
}

async function dispatch(ctx: Context, argv: readonly string[]): Promise<void> {
  const { cmd } = ctx
  if (WRITES.has(cmd) || LEDGER_WRITES.has(cmd) || (cmd === 'goals' && GOAL_WRITES.has(argv[2] ?? ''))) guardOwner(ctx)
  const rest = argv.slice(2)
  if (cmd === 'pr') return setPr(ctx, rest)
  if (cmd === 'pr-archive') return archivePr(ctx, rest)
  if (cmd === 'open') return open(ctx, rest)
  if (cmd === 'summary') return summary(ctx, rest)
  if (cmd === 'yield') return yieldReport(ctx, rest)
  if (cmd === 'goals') return goals(ctx, rest)
  if (!WRITES.has(cmd)) die(ctx, `unknown subcommand: ${cmd} (expected open, round, review, verdict, fixed, surface, audit, ready, close, defer, undefer, seen, finish, blocker, note, agent, escaped, cost, summary, goals, pr or pr-archive)`)
  const id = argv[2] ?? ''
  if (id === '') die(ctx, `${cmd}: a row id is required`)
  requireRow(ctx, cmd, id)
  ctx.row = id
  const args = argv.slice(3)
  const step = STEPS[cmd]
  if (step !== undefined) {
    rewrite(ctx, id, step)
    if (cmd === 'round') noteStep(ctx, 'round', id, 'correction', 'start')
    const record = rowFact(ctx, id).record
    if (cmd === 'escaped') writeEscape(ctx.deps.journal, auditRun(ctx.deps.env, ctx.deps.now()), 'orchestrator.dispatch.escaped', record === null ? [] : [{ type: 'record', path: record }])
    return
  }
  if (cmd === 'review') return review(ctx, id, args)
  if (cmd === 'verdict') return verdict(ctx, id, args)
  if (cmd === 'fixed') return fixed(ctx, id, args)
  if (cmd === 'surface') return surface(ctx, id, args)
  if (cmd === 'audit') return audit(ctx, id, args)
  if (cmd === 'ready') return ready(ctx, id, args)
  if (cmd === 'cost') return cost(ctx, id, args)
  if (cmd === 'facts') return facts(ctx, id, args)
  if (cmd === 'close') return close(ctx, id, args)
  // blocker and note change an open row: what it waits on, and the judgment a successor needs on it.
  if (cmd === 'seen') {
    // What was seen, where and when, or the operator's dated words: a finding becomes a defect, which is fixed.
    const said = (args[0] ?? '').trim()
    if (args.length !== 1 || said === '') die(ctx, "seen: give what was seen, where and when, or the operator's dated words, one argument")
    if (rowOf(ctx, id)['state'] !== 'open') die(ctx, `seen: row ${id} is not open`)
    rewrite(ctx, id, row => {
      row['seen'] = said
      if (row['class'] === FINDING_CLASS) row['class'] = 'defect'
    })
    return
  }
  if (cmd === 'finish') {
    // The row's definition of done, given or changed after its opening.
    const found = options(ctx, 'finish', args, ['--goal', '--done'])
    const given = (flag: string): boolean => found.some(([f]) => f === flag)
    if (found.length === 0) die(ctx, 'finish: give --goal <G>|none, --done "<what is true when the row is finished>", or both')
    if (rowOf(ctx, id)['state'] !== 'open') die(ctx, `finish: row ${id} is not open`)
    const named = last(found, '--goal').trim()
    const goal = !given('--goal') || named === 'none' ? '' : goalOf(ctx, 'finish', named)
    const done = oneLine(last(found, '--done'))
    if (given('--done') && done === '') die(ctx, 'finish: --done takes what is true when the row is finished, one sentence')
    rewrite(ctx, id, row => {
      if (goal !== '') row['goal'] = goal
      else if (given('--goal')) delete row['goal']
      if (done !== '') row['done'] = done
    })
    return
  }
  if (cmd === 'blocker' || cmd === 'note') {
    if (rowOf(ctx, id)['state'] !== 'open') die(ctx, `${cmd}: row ${id} is not open`)
    if (args.length !== 1) die(ctx, cmd === 'blocker' ? `blocker: give the row's blocker, one of ${BLOCKER_FORMS}` : 'note: give the note, one argument ("" removes it)')
    // One line: the note is printed on its row's line of `summary --open` and of the takeover.
    const written = (args[0] ?? '').replace(/\s+/g, ' ').trim()
    const { blocker: value, why } = cmd === 'blocker' ? datedParts(written) : { blocker: written, why: '' }
    if (cmd === 'blocker' && !blockerValid(value)) die(ctx, `blocker: ${BLOCKER_FORMS}, got: ${value}`)
    if (cmd === 'blocker' && (isParkedDefect(value, rowOf(ctx, id)['class'], rowOf(ctx, id)['agent']) || isDatedDefect(value, rowOf(ctx, id)))) die(ctx, `blocker: row ${id}: ${PARKED_DEFECT}, got: ${value}`)
    if (cmd === 'blocker' && truthy(rowOf(ctx, id)['deferred']) && untilOf(value) === undefined) die(ctx, `blocker: row ${id} is deferred, its blocker is its revisit date: until <ISO UTC time> — <reason> (undefer it to give it another blocker), got: ${value}`)
    // A deferred row takes its date alone, a parked defect no measure: neither is sent toward one.
    const row = rowOf(ctx, id)
    const fault = cmd === 'blocker' ? datedFault(value, why, !truthy(row['deferred']) && !isParkedDefect('measure ', row['class'], row['agent'])) : undefined
    if (fault !== undefined) die(ctx, `blocker: row ${id}: ${fault}`)
    if (cmd === 'note') guardOccurrence(ctx, value)
    else if (untilOf(value) !== undefined) guardOccurrence(ctx, withNote(row, why))
    rewrite(ctx, id, row => {
      if (cmd === 'note' && value === '') delete row['note']
      else row[cmd] = value
      if (cmd !== 'blocker') return
      if (why === '') delete row['why']
      else row['why'] = why
    })
    return cmd === 'note' ? keepMerged(ctx, id, value) : undefined
  }
  // agent: the session working the open row, a fact the launcher writes at the spawn of its brief's row; `"" <name>` takes
  // that name off the row if it still holds it (the module's close of a finished worker), and prints `kept` when it does not.
  if (cmd === 'agent') {
    if (rowOf(ctx, id)['state'] !== 'open') die(ctx, `agent: row ${id} is not open`)
    if (truthy(rowOf(ctx, id)['deferred'])) die(ctx, `agent: row ${id} is deferred: undefer it first`)
    const name = args[0] ?? ''
    if (name === '' && args.length === 2) {
      let kept = false
      rewrite(ctx, id, row => {
        if (isAgent(row['agent'], args[1] ?? '')) delete row['agent']
        else kept = true
      })
      if (kept) say(ctx, `kept: row ${id} does not name ${args[1]}`)
      return
    }
    const launch = launchOf(args.slice(1))
    if (launch === undefined || args.length === 0 || parseSessionName(name)?.role !== 'worker') die(ctx, `agent: give the session's name, one argument, \`Work: <subject>\`, got: ${args.join(' ')}`)
    // The dispatch is the first session put on the row: its spend replaces the one read at `open`.
    const spend = rowOf(ctx, id)['agent'] === undefined ? spendOf(ctx) : undefined
    return rewrite(ctx, id, row => {
      row['agent'] = name
      if (spend !== undefined) row['spend'] = spend
      if (Object.keys(launch).length > 0) row['launch'] = launch
    })
  }
  // defer: the operator ruled « later » on an open row: it stays open, with his words and a revisit date.
  if (rowOf(ctx, id)['state'] !== 'open') die(ctx, `defer: row ${id} is not open`)
  const found = options(ctx, 'defer', args, ['--ruling', '--until'])
  const ruling = last(found, '--ruling')
  if (ruling.replace(/\s/g, '') === '') die(ctx, 'defer: --ruling "<the operator\'s words, dated>" is required')
  // The blocker is the revisit date: on that date the row goes back to the operator, relaunched or dropped. A defect nobody
  // launched takes no date by `blocker`: his deferral gives it here, `--until "until <ISO UTC time> — <reason>"`.
  const given = found.some(([f]) => f === '--until') ? datedParts(last(found, '--until').trim()) : undefined
  if (given !== undefined) {
    if (untilOf(given.blocker) === undefined) die(ctx, `defer: --until takes \`until <ISO UTC time> — <reason>\`, got: ${last(found, '--until')}`)
    const fault = datedFault(given.blocker, given.why, false)
    if (fault !== undefined) die(ctx, `defer: row ${id}: ${fault}`)
  }
  const blocker = given?.blocker ?? rowOf(ctx, id)['blocker']
  if (typeof blocker !== 'string' || untilOf(blocker) === undefined) die(ctx, `defer: row ${id} needs a revisit date first: dispatch-record.sh defer <record> ${id} --ruling "<his words>" --until "until <ISO UTC time> — <reason>"`)
  guardOccurrence(ctx, withNote(rowOf(ctx, id), ruling))
  // A deferred row has no agent: a stale one would hide it from the ready rows once its date falls.
  return rewrite(ctx, id, row => {
    row['deferred'] = ruling
    delete row['agent']
    if (given === undefined) return
    row['blocker'] = given.blocker
    row['why'] = given.why
  })
}

/** Runs `argv`; returns the exit code. */
export async function main(argv: readonly string[], deps: Deps): Promise<number> {
  const cmd = argv[0] ?? ''
  const record = argv[1] ?? ''
  if (cmd === '') {
    deps.io.err(`ERROR: ${USAGE}\n`)
    return 1
  }
  if (record === '') {
    deps.io.err(`ERROR: ${cmd}: a record path is required\n`)
    return 1
  }
  const ctx: Context = {
    cmd, record, deps,
    goalsFile: goalsFileOf(record),
    ownerFile: ownerFileOf(record),
    writing: false, claimed: false, foreign: false, registerAbsent: false, row: null, unchanged: false,
  }
  let code = 0
  try {
    await dispatch(ctx, argv)
  } catch (error) {
    if (!(error instanceof Exit)) throw error
    code = error.code
  }
  finish(ctx, code)
  if (code === 0 && !ctx.unchanged) publish(ctx, argv)
  return code
}

/* node:coverage ignore next 16 */
if (isEntry(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url))
  const { spawn } = await import('node:child_process')
  process.exitCode = await main(process.argv.slice(2), {
    io: processIo,
    env: process.env,
    run,
    passThrough: ([command, ...args]) => new Promise(done => {
      spawn(command, args, { stdio: 'inherit' }).on('error', () => done(127)).on('close', status => done(status ?? 1))
    }),
    now: () => new Date(),
    goals: [process.execPath, '--no-warnings', join(here, 'goals.ts')],
    routingPy: resolve(here, '../../model-routing/scripts/routing.py'),
    journal: scriptJournal(process.env, () => new Date(), line => processIo.err(`${line}\n`)),
  })
}
