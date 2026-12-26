// Generated from packages/core/src by `npm run core`: edit the source, never this copy.
// The pull request ledger, owned by the orchestrator: lines of its dispatch record, beside the
// dispatch rows, one per open pull request, each saying who is on it. The forge stays the source
// of which pull requests are open; the ledger says only whether someone attends each. A line moves
// to the archive beside the record once its pull request is merged or closed. Read by the
// orchestrator's dispatch record, its hooks module (the turn-end line, the declared wait, the
// pane) and the coordinator's facts, through what the module stores.

import { roleOf } from './names.ts'

/** The mark and version a ledger line carries, its three statuses, and the archive's name. */
export const PR_LEDGER_CONTRACT = {
  version: 1,
  mark: 'pr',
  statuses: ['working', 'waiting', 'parked'],
  archive_suffix: '.archive.jsonl',
} as const

export const LEDGER_VERSION = PR_LEDGER_CONTRACT.version

/** How many agents put to work on a pull request before its last one a working line keeps. */
export const LEDGER_EARLIER_KEPT = 8

/** A wait not set again within this long no longer attends its pull request. */
export const UNATTENDED_AFTER_MS = 30 * 60 * 1000

/** working: an agent is on it; waiting: it waits on what `on` names; parked: the operator put it off. */
export type LedgerStatus = 'working' | 'waiting' | 'parked'

export interface LedgerLine {
  readonly v: number
  readonly ledger: 'pr'
  readonly repo: string
  readonly pr: number
  readonly status: LedgerStatus
  /** working: the agent's session name. */
  readonly agent?: string
  /**
   * working: the agents put to work on it before `agent`, the newest first, each once (a reviewer
   * put on the line of an implementer still running leaves the implementer here): while any runs,
   * the pull request is attended.
   */
  readonly earlier?: readonly string[]
  /**
   * Any status: the agents put to work on it before that `agent` and `earlier` no longer name, the newest first,
   * each once (a wait drops the agents that attend it, never the ones its Ready or its end closes).
   */
  readonly worked?: readonly string[]
  /** waiting: what it waits on. */
  readonly on?: string
  /** parked: the operator's words, dated. */
  readonly ruling?: string
  /** When this status began. */
  readonly since: string
  /** When the line was last set. */
  readonly updated: string
}

/**
 * What a caller sets: the pull request, its status, and the one detail that status takes. `review` puts a
 * review session on it, which takes from the line nothing of what attends it: a line gone to a wait takes back
 * the agents it kept, as it keeps a working line's.
 */
export type LedgerSet =
  | { readonly repo: string; readonly pr: number; readonly status: 'working'; readonly agent: string; readonly review?: true }
  | { readonly repo: string; readonly pr: number; readonly status: 'waiting'; readonly on: string }
  | { readonly repo: string; readonly pr: number; readonly status: 'parked'; readonly ruling: string }

/** An open pull request as the forge lists it, with the names of its labels and its `mergeable` state when the caller read them. */
export interface OpenPr {
  readonly repo: string
  readonly pr: number
  readonly labels?: readonly string[]
  readonly mergeable?: string
}

/**
 * What an unattended pull request waits on the operator for: `ready` (it carries `Ready`: his merge),
 * `hold` (it carries `On Hold`: his own pause), `record` (its line says it waits on him, `on` his words).
 */
export interface WaitsOnOperator {
  readonly why: 'ready' | 'hold' | 'record'
  readonly on?: string
}

/**
 * An open pull request of the orchestration's own lines no agent holds, and since when: its line's last setting (a wait on the operator: since the wait began). With
 * `waits` it rests on the operator's gesture; without, it is in anomaly (Not Ready, no agent, no wait, or in conflict: `conflict`).
 */
export interface Unattended {
  readonly repo: string
  readonly pr: number
  readonly since: string | null
  readonly waits?: WaitsOnOperator
  readonly conflict?: true
}

const REPO_PART = /^[A-Za-z0-9_.-]+$/
const DETAIL: Readonly<Record<LedgerStatus, 'agent' | 'on' | 'ruling'>> = { working: 'agent', waiting: 'on', parked: 'ruling' }

function isRepo(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const parts = value.split('/')
  return parts.length === 2 && parts.every(part => REPO_PART.test(part) && part !== '.' && part !== '..')
}

const isStatus = (value: unknown): value is LedgerStatus => PR_LEDGER_CONTRACT.statuses.some(status => status === value)
const filled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** `<owner/name>#<n>`, the name a pull request goes by in every reading. */
export function prKey(repo: string, pr: number): string {
  return `${repo}#${pr}`
}

/** The pull request a `<owner/name>#<n>` names, or undefined. */
export function parsePrRef(text: string): { repo: string; pr: number } | undefined {
  const match = /^([^#\s]+)#([1-9][0-9]*)$/.exec(text.trim())
  if (match === null || !isRepo(match[1])) return undefined
  return { repo: match[1], pr: Number(match[2]) }
}

/** Whether a record's line carries the ledger's mark: never a dispatch row, even when it breaks the shape. */
export function isLedgerMarked(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) && (raw as Record<string, unknown>)['ledger'] === PR_LEDGER_CONTRACT.mark
}

/** The line `raw` holds, or undefined when it breaks the shape. */
export function parseLedgerLine(raw: unknown): LedgerLine | undefined {
  if (!isLedgerMarked(raw)) return undefined
  const r = raw as Record<string, unknown>
  const { v, repo, pr, status, since, updated } = r
  if (v !== LEDGER_VERSION || !isRepo(repo) || typeof pr !== 'number' || !Number.isInteger(pr) || pr < 1) return undefined
  if (!isStatus(status) || typeof since !== 'string' || typeof updated !== 'string') return undefined
  const key = DETAIL[status]
  const detail = r[key]
  if (!filled(detail)) return undefined
  const earlier = status === 'working' && Array.isArray(r['earlier']) ? r['earlier'].filter(filled) : []
  const worked = Array.isArray(r['worked']) ? r['worked'].filter(filled) : []
  return { v, ledger: 'pr', repo, pr, status, [key]: detail, ...(earlier.length > 0 ? { earlier } : {}), ...(worked.length > 0 ? { worked } : {}), since, updated }
}

/** The ledger lines of a record's text, the last one of each pull request standing; rows and broken lines left out. */
export function ledgerLines(text: string): LedgerLine[] {
  const byKey = new Map<string, LedgerLine>()
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      continue
    }
    const read = parseLedgerLine(value)
    if (read === undefined) continue
    const key = prKey(read.repo, read.pr)
    byKey.delete(key)
    byKey.set(key, read)
  }
  return [...byKey.values()]
}

const stamp = (at: Date): string => at.toISOString().replace(/\.[0-9]{3}Z$/, 'Z')

/** The line a setting writes at `now`: its start kept while the same status and detail hold. */
export function ledgerLineOf(set: LedgerSet, now: Date, previous?: LedgerLine): LedgerLine {
  const key = DETAIL[set.status]
  const detail = (set as unknown as Record<string, string>)[key] ?? ''
  const same = previous !== undefined && previous.status === set.status && previous[key] === detail
  const at = stamp(now)
  // A working line put on another agent keeps the one before it, and those it kept, the new one left out.
  const before = set.status !== 'working' ? [] : previous?.status === 'working' ? [previous.agent ?? '', ...(previous.earlier ?? [])]
    : set.review === true ? previous?.worked ?? [] : []
  const earlier = [...new Set(before.filter(agent => agent !== '' && agent !== detail))].slice(0, LEDGER_EARLIER_KEPT)
  // Every agent the line named before that the new one no longer names, whatever the status: kept until the pull request ends.
  const named = new Set([set.status === 'working' ? detail : '', ...earlier])
  const worked = [...new Set(previous === undefined ? [] : everyAgentOf(previous))].filter(agent => !named.has(agent)).slice(0, LEDGER_EARLIER_KEPT)
  return {
    v: LEDGER_VERSION, ledger: 'pr', repo: set.repo, pr: set.pr, status: set.status, [key]: detail, ...(earlier.length > 0 ? { earlier } : {}),
    ...(worked.length > 0 ? { worked } : {}), since: same ? previous.since : at, updated: at,
  }
}

function keyOfText(raw: string): string | undefined {
  try {
    const value: unknown = JSON.parse(raw)
    if (!isLedgerMarked(value)) return undefined
    const r = value as Record<string, unknown>
    return typeof r['repo'] === 'string' && typeof r['pr'] === 'number' ? prKey(r['repo'], r['pr']) : undefined
  } catch {
    return undefined
  }
}

/** A record's text without the ledger lines of the pull requests named; every other line as it was. */
export function withoutLines(text: string, keys: readonly string[]): string {
  const out = text.split('\n').filter(raw => raw.trim() !== '' && !keys.includes(keyOfText(raw) ?? ''))
  return out.map(raw => `${raw}\n`).join('')
}

/** A record's text with `line` as its pull request's one line, after the rest. */
export function withLine(text: string, line: LedgerLine): string {
  return `${withoutLines(text, [prKey(line.repo, line.pr)])}${JSON.stringify(line)}\n`
}

/*
 * The text with `agent` taken out of every line's earlier and worked lists: put to work by the orchestrator on a
 * pull request, it no longer works on the others. Every line keeps its place and its other fields; a
 * list left empty goes.
 */
export function withoutEarlier(text: string, agent: string): string {
  return text.split('\n').map(raw => {
    if (keyOfText(raw) === undefined) return raw
    const line = JSON.parse(raw) as Record<string, unknown>
    let changed = false
    for (const field of ['earlier', 'worked']) {
      const list = line[field]
      if (!Array.isArray(list) || !list.includes(agent)) continue
      changed = true
      const kept = list.filter(other => other !== agent)
      if (kept.length > 0) line[field] = kept
      else delete line[field]
    }
    return changed ? JSON.stringify(line) : raw
  }).join('\n')
}

/** The archive beside a record: `<record>.archive.jsonl`, the record's own `.jsonl` dropped first. */
export function archiveOf(record: string): string {
  return `${record.replace(/\.jsonl$/, '')}${PR_LEDGER_CONTRACT.archive_suffix}`
}

/** An archive's text with `lines` appended, each stamped with the time it was archived. */
export function withArchived(archive: string, lines: readonly LedgerLine[], now: Date): string {
  const head = archive === '' || archive.endsWith('\n') ? archive : `${archive}\n`
  return head + lines.map(line => `${JSON.stringify({ ...line, archived: stamp(now) })}\n`).join('')
}

/** An instant to the minute, in UTC: `2026-11-14T10:00Z`; `?` for none. */
export function minuteOf(iso: string | null): string {
  if (iso === null) return '?'
  const at = Date.parse(iso)
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 16) + 'Z' : '?'
}

/** A line's status in the operator's words. */
export function statusText(line: LedgerLine, at: (iso: string | null) => string = minuteOf): string {
  if (line.status === 'working') return `en cours (worker ${line.agent ?? '?'})`
  if (line.status === 'waiting') return `attend ${line.on ?? '?'} depuis ${at(line.since)}`
  return "mise en attente par l'opérateur"
}

/** The label of a pull request the operator may merge, and the one he puts to pause it. */
export const READY_LABEL = 'Ready'
export const NOT_READY_LABEL = 'Not Ready'

/** Ready read from a pull request's labels: `Not Ready` beside it (the gate swapping them) wins. */
export function carriesReady(labels: readonly string[] | undefined): boolean {
  const has = (label: string) => (labels ?? []).some(name => name.trim().toLowerCase() === label.toLowerCase())
  return has(READY_LABEL) && !has(NOT_READY_LABEL)
}
export const HOLD_LABEL = 'On Hold'

const hasLabel = (open: OpenPr, label: string): boolean => (open.labels ?? []).some(name => name.trim().toLowerCase() === label.toLowerCase())

/** The agents a working line names: its agent, then those put to work on it before; none for any other status. */
export function agentsOf(line: LedgerLine): string[] {
  return line.status === 'working' ? [line.agent ?? '', ...(line.earlier ?? [])].filter(agent => agent !== '') : []
}

/** Every agent a line names, whatever its status: a working line's agent, those put to work on it before; the ones its Ready or its end closes. */
export function everyAgentOf(line: LedgerLine): string[] {
  return [...new Set([line.status === 'working' ? line.agent ?? '' : '', ...(line.earlier ?? []), ...(line.worked ?? [])])].filter(agent => agent !== '')
}

/** Whether a wait's words name the operator: his merge, his gesture, his ruling. */
export function waitsOnOperator(on: string | undefined): boolean {
  return /(?<![\p{L}])(operator|opérateur|operateur|ton|toi|his|him)(?![\p{L}])/iu.test(on ?? '')
}

/** A wait set again within UNATTENDED_AFTER_MS: its pull request is still attended. */
export function isFreshWait(line: LedgerLine, now: number): boolean {
  const updated = Date.parse(line.updated)
  return line.status === 'waiting' && Number.isFinite(updated) && now - updated <= UNATTENDED_AFTER_MS
}

/**
 * The pull requests of the orchestration's own lines that are open and that no agent holds: no live
 * agent on it and no wait set again within UNATTENDED_AFTER_MS, and not parked by the operator. The
 * lines are the only source: an open pull request no line names is nobody's and is not looked at.
 * Each is told apart: one that rests on the operator (carrying `Ready` or `On Hold`, or whose line waits on
 * him, even freshly) comes with `waits`; the rest, Not Ready with no agent and no recorded wait, are in anomaly.
 * One the forge reads `CONFLICTING` (`UNKNOWN`, computed late, counts nothing) is in anomaly whatever it waits on: `conflict`.
 * A pull request carrying `Ready` alone, in a repository `autoMerge` names (lowercased `owner/name`, from github's auto-merge list), is the
 * orchestrator's to merge, not the operator's: it is left out. A repository the list does not name keeps it.
 */
export function unattended(input: {
  readonly open: readonly OpenPr[]
  readonly lines: readonly LedgerLine[]
  readonly live: ReadonlySet<string>
  readonly now: number
  readonly autoMerge?: ReadonlySet<string>
}): Unattended[] {
  const byKey = new Map(input.open.map(open => [prKey(open.repo, open.pr), open]))
  const left: Unattended[] = []
  for (const line of input.lines) {
    const open = byKey.get(prKey(line.repo, line.pr))
    if (open === undefined || line.status === 'parked') continue
    const onHim = line.status === 'waiting' && waitsOnOperator(line.on)
    if (!onHim) {
      if (line.status === 'working' && agentsOf(line).some(agent => input.live.has(agent))) continue
      if (isFreshWait(line, input.now)) continue
    }
    const conflict = open.mergeable === 'CONFLICTING'
    const why: WaitsOnOperator | undefined = conflict ? undefined : onHim ? { why: 'record', ...(line.on === undefined ? {} : { on: line.on }) }
      : hasLabel(open, HOLD_LABEL) ? { why: 'hold' }
        : carriesReady(open.labels) ? { why: 'ready' }
          : undefined
    if (why?.why === 'ready' && input.autoMerge?.has(line.repo.toLowerCase()) === true) continue
    left.push({ repo: line.repo, pr: line.pr, since: onHim ? line.since : line.updated, ...(why === undefined ? {} : { waits: why }), ...(conflict ? { conflict } : {}) })
  }
  return left
}

/** The start of the line that names what waits on the operator, and of the one that names the anomalies. */
export const WAITS_HEAD = 'Attend ton geste'
export const ANOMALY_HEAD = 'En anomalie'

/** A line of the unattended reading: `anomaly` when it should alarm, else what waits on the operator. */
export interface UnattendedPart {
  readonly anomaly: boolean
  readonly text: string
}

/** What a pull request that rests on the operator waits for, short: `Ready`, `en pause`, `attend <on> depuis <t>`. */
function waitsState(u: Unattended, at: (iso: string | null) => string): string {
  if (u.waits?.why === 'ready') return 'Ready'
  if (u.waits?.why === 'hold') return 'en pause'
  return `attend ${(u.waits?.on ?? '?').replace(/\s+/g, ' ').trim()} depuis ${at(u.since)}`
}

/** What is wrong with a pull request in anomaly, short: `en conflit`, `sans worker depuis <t>`. */
function anomalyState(u: Unattended, at: (iso: string | null) => string): string {
  return u.conflict ? 'en conflit' : `sans worker depuis ${at(u.since)}`
}

/**
 * The reading's lines: « Attend ton geste : <repo>#<n> (Ready), <repo>#<n> (en pause), <repo>#<n> (attend <on> depuis <t>) »
 * for what rests on the operator, « En anomalie : <repo>#<n> (sans worker depuis <t>), … » for the pull requests Not Ready
 * with no agent and no recorded wait (« <repo>#<n> (en conflit) » for one the forge reads in conflict), then the repositories whose open pull requests the forge did not list, said unknown
 * on the anomaly line; none for what is empty.
 */
export function unattendedParts(list: readonly Unattended[], unread: readonly string[], at: (iso: string | null) => string = minuteOf): UnattendedPart[] {
  const waits = list.filter(u => u.waits !== undefined)
  const anomalies = list.filter(u => u.waits === undefined)
  const alarm: string[] = []
  if (anomalies.length > 0) alarm.push(anomalies.map(u => `${prKey(u.repo, u.pr)} (${anomalyState(u, at)})`).join(', '))
  if (unread.length > 0) alarm.push(`inconnues pour ${unread.join(', ')} (forge illisible)`)
  return [
    ...(waits.length === 0 ? [] : [{ anomaly: false, text: `${WAITS_HEAD} : ${waits.map(u => `${prKey(u.repo, u.pr)} (${waitsState(u, at)})`).join(', ')}` }]),
    ...(alarm.length === 0 ? [] : [{ anomaly: true, text: `${ANOMALY_HEAD} : ${alarm.join(' ; ')}` }]),
  ]
}

/**
 * A line of the reading as the pane draws it, under the label of its group (`label` is empty after the
 * group's first line). `anomaly` alarms. `text` is the words of the line: the pull requests of a group
 * (`wraps`: a line too long for its room wraps), or the one pull request of a line (not `wraps`: the
 * caller cuts `on`, what it waits on, to the room left, so `time`, last, always shows).
 */
export interface UnattendedPaneLine {
  readonly anomaly: boolean
  readonly label: string
  readonly text: string
  readonly wraps: boolean
  readonly on?: string
  readonly time?: string
}

/** A pull request as the pane names it, its repository without its owner: `back-office#817`. */
const shortRef = (u: Unattended): string => `${u.repo.slice(u.repo.lastIndexOf('/') + 1)}#${u.pr}`

/**
 * The reading as the pane draws it, grouped by state, each group under its label: `Ready` and `En pause`
 * each name their pull requests on one line, `Attend` one pull request to a line with what it waits on
 * and the time last; then, alarmed, `En conflit` (one line), `Sans worker` (one pull request to a line,
 * the time last) and `Inconnues`, the repositories the forge did not list. None for what is empty.
 */
export function unattendedPaneLines(list: readonly Unattended[], unread: readonly string[], at: (iso: string | null) => string = minuteOf): UnattendedPaneLine[] {
  const by = (pick: (u: Unattended) => boolean): Unattended[] => list.filter(pick)
  const group = (anomaly: boolean, label: string, members: readonly Unattended[]): UnattendedPaneLine[] =>
    members.length === 0 ? [] : [{ anomaly, label, text: members.map(shortRef).join(' · '), wraps: true }]
  const each = (anomaly: boolean, label: string, members: readonly Unattended[], on: (u: Unattended) => string | undefined): UnattendedPaneLine[] =>
    members.map((u, i) => {
      const what = on(u)?.replace(/\s+/g, ' ').trim()
      return { anomaly, label: i === 0 ? label : '', text: shortRef(u), wraps: false, ...(what ? { on: what } : {}), time: at(u.since) }
    })
  const anomalies = by(u => u.waits === undefined)
  return [
    ...group(false, 'Ready', by(u => u.waits?.why === 'ready')),
    ...group(false, 'En pause', by(u => u.waits?.why === 'hold')),
    ...each(false, 'Attend', by(u => u.waits?.why === 'record'), u => u.waits?.on ?? '?'),
    ...group(true, 'En conflit', anomalies.filter(u => u.conflict)),
    ...each(true, 'Sans worker', anomalies.filter(u => !u.conflict), () => undefined),
    ...(unread.length === 0 ? [] : [{ anomaly: true, label: 'Inconnues', text: `${unread.join(', ')} (forge illisible)`, wraps: true }]),
  ]
}

/** The reading's parts as text, one per line; null when there is none. */
export function unattendedLine(list: readonly Unattended[], unread: readonly string[], at: (iso: string | null) => string = minuteOf): string | null {
  const parts = unattendedParts(list, unread, at)
  return parts.length === 0 ? null : parts.map(part => part.text).join('\n')
}

/**
 * An open dispatch row ready to start: its number, its keyword (the label's first word) and its subject,
 * the label said in plain words (`subjectOf`). A row the operator deferred is listed once its `until`
 * date has come (`deferred`): it goes back to him, relaunched or dropped.
 */
export interface ReadyRow {
  readonly id: number
  readonly keyword: string
  readonly subject: string
  readonly deferred?: true
}

/** The most a subject keeps of its text, cut at a word with « … ». */
const SUBJECT_MAX = 90

/** A subject's loose end: spaces and commas, and a dash that stands apart (` —`), never a dash inside a word. */
const LOOSE_END = /(?:\s+[—–-]+)?[\s,]*$/u

/**
 * What a row's label is about, in plain words: past its lead (up to its first `:` before a space, whatever
 * its words: `KEYWORD:`, `M7 SOURCE:`, `3-bis C:`), up to where its detail starts
 * (a `:` before a space or at the end, a `;`, or a `(` after a space; a `:` in a URL or a time stays), at most
 * SUBJECT_MAX characters cut at a word; '' for a label with no words.
 */
export function subjectOf(label: string): string {
  const words = label.trim()
  const lead = /:(?:\s+|$)/u.exec(words)
  const subject = lead === null ? words : words.slice(lead.index + lead[0].length)
  return atWord(subject.split(/:(?=\s|$)|;|\s\(/u)[0] ?? '')
}

/** A text on one line, its loose end dropped, at most `max` characters cut at a word with « … ». */
export function atWord(text: string, max: number = SUBJECT_MAX): string {
  const words = text.replace(/\s+/g, ' ').trim().replace(LOOSE_END, '')
  const chars = Array.from(words)
  if (chars.length <= max) return words
  const cut = chars.slice(0, max).join('')
  const space = cut.lastIndexOf(' ')
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(LOOSE_END, '')}…`
}

/** The subject of a worker's session name, under either prefix of the role, lowercased; null for any other name. */
function agentSubject(name: string | undefined): string | null {
  const trimmed = (name ?? '').trim()
  const match = roleOf(trimmed) === 'worker' ? /^[^:]*: (.+?)(?: \[[^\]]*\])?$/u.exec(trimmed) : null
  return match?.[1] === undefined ? null : match[1].toLowerCase()
}

/**
 * The instant (ms) a row's blocker `until <ISO UTC time>` waits for, to the second, `Z` only; undefined
 * for any other blocker and for a time that does not exist (`2026-02-30T00:00:00Z`).
 */
export function untilOf(blocker: string): number | undefined {
  const match = /^until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)$/.exec(blocker)
  if (match === null) return undefined
  const at = Date.parse(match[1] ?? '')
  return Number.isNaN(at) || new Date(at).toISOString() !== match[1]?.replace('Z', '.000Z') ? undefined : at
}

/**
 * Whether a blocker is fallen on the clock alone: `none`, or an `until` whose time has passed. A
 * `measure` never falls by itself, and the forms checked on an artifact (`PR … merged`, `row … closed`,
 * `release installed`) are the takeover's to check, so none of them is fallen here.
 */
export function blockerFallen(blocker: unknown, now: number): boolean {
  if (blocker === 'none') return true
  const at = typeof blocker === 'string' ? untilOf(blocker) : undefined
  return at !== undefined && at <= now
}

/** Whether a blocker has fallen, read on its artifact: fallen, still standing, or not readable now. */
export type Fall = 'fallen' | 'standing' | 'unread'

/** The facts a blocker is checked against: the record's rows, a pull request's state on the forge, the installed copy. */
export interface Artifacts {
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  /** `MERGED`, `OPEN` or `CLOSED`; undefined when the forge cannot be read. */
  readonly prState: (repo: string, pr: number) => string | undefined
  /** `notInstalled`'s line: '' when it cannot be read. */
  readonly installed: () => string
  /** The clock an `until` is read on, in ms; the current time when absent. */
  readonly now?: number
}

/** A blocker checked on its artifact. A `measure` never falls by itself: the orchestrator sets it to `none` or closes the row. */
export function fallOf(blocker: string, facts: Artifacts): Fall {
  if (blocker === 'none') return 'fallen'
  const at = untilOf(blocker)
  if (at !== undefined) return at <= (facts.now ?? Date.now()) ? 'fallen' : 'standing'
  if (/^measure \S/.test(blocker)) return 'standing'
  const row = /^row ([0-9]+) closed$/.exec(blocker)
  if (row) {
    const found = facts.rows.find(r => r['id'] === Number(row[1]))
    return found === undefined ? 'unread' : found['state'] === 'closed' ? 'fallen' : 'standing'
  }
  const pr = /^PR ([^#\s]+)#([0-9]+) merged$/.exec(blocker)
  if (pr) {
    const state = facts.prState(pr[1] ?? '', Number(pr[2]))
    return state === undefined ? 'unread' : state === 'MERGED' ? 'fallen' : 'standing'
  }
  if (blocker === 'release installed') {
    const line = facts.installed()
    return line === '' ? 'unread' : line.startsWith('0 ') ? 'fallen' : 'standing'
  }
  return 'unread'
}

/**
 * The open rows ready with nobody on them: a fallen blocker (`blockerFallen`, at `now`), and neither a live
 * agent (`live`, the session names the launcher lists running) nor an open pull request (`lines`, the ledger's)
 * on the row. A row names its agent in its `agent` field, written by the launcher at the spawn of its brief
 * (`dispatch-record.sh agent`): the agent holds the row while a live session bears that name, and the pull
 * requests it is put on (`agent`, `earlier`) hold it too; a row whose note names a pull request, `<repo>#<n>` of
 * a line, is held by it. A row the operator deferred is listed, flagged `deferred`, only once its `until` blocker
 * has passed; with any other blocker it is never listed. `texts` are the dispatch records' texts; the ledger's
 * lines and any other line are no row.
 */
export function readyRows(input: RowsRead): ReadyRow[] {
  const now = input.now ?? Date.now()
  return unheldRows(input).flatMap(row => {
    const { blocker } = row
    // A finding is the operator's to rule on: it is ready for no worker.
    if (row['class'] === FINDING_CLASS) return []
    // A date still to come holds the row, but a defect nobody launched (`heldByDate`).
    if (!blockerFallen(blocker, now) && (typeof blocker !== 'string' || untilOf(blocker) === undefined || heldByDate(row, now))) return []
    // A deferred row comes back on its date, an `until`: any other blocker is no date.
    if (isPutOff(row) && (typeof blocker !== 'string' || untilOf(blocker) === undefined)) return []
    return [namedRow(row)]
  })
}

/** What a reading of the rows takes: the records' texts, the ledger's lines and the sessions the launcher lists running. */
export interface RowsRead {
  readonly texts: readonly string[]
  readonly lines: readonly LedgerLine[]
  readonly live: ReadonlySet<string>
  readonly now?: number
  /** The pull requests' states the machine's file reads: what a row's `PR <ref> merged` blocker is read by (`awaits`). */
  readonly states?: PrStates
  /** What `release installed` is read by: without it a row waiting on one is read as waiting on nothing. */
  readonly release?: ReleaseRead
}

/** The last install on this machine, and when the file first saw each pull request merged or closed, keyed as `PrStates`. */
export interface ReleaseRead {
  readonly installedAt: number
  readonly endedAt: ReadonlyMap<string, number>
}

type OpenRow = Record<string, unknown> & { readonly id: number }

const isPutOff = (row: Record<string, unknown>): boolean => typeof row['deferred'] === 'string' && row['deferred'].trim() !== ''

/** The classes of a row whose work is a reading planned at an instant: a measure, an investigation, a proof. */
const READING_CLASSES: ReadonlySet<unknown> = new Set(['measure', 'investigation', 'proof'])

/** A row whose class is a reading planned at an instant (measure, investigation, proof), not work to launch. */
export const isReadingClass = (klass: unknown): boolean => READING_CLASSES.has(klass)

/** The state (`OPEN`, `MERGED`, `CLOSED`) of pull requests by `<owner/name>#<n>`, lower case: what the machine's pull request file reads. */
export type PrStates = ReadonlyMap<string, string>

/** The states of the pull requests a pull request file lists. */
export function prStatesOf(prs: readonly { readonly repo: string; readonly pr: number; readonly state: string }[]): PrStates {
  return new Map(prs.map(one => [prKey(one.repo, one.pr).toLowerCase(), one.state]))
}

// A reference as a row writes it, the owner left out or not, read in a map keyed as `PrStates`; undefined when it does not hold it.
function readRef<T>(ref: string, read: ReadonlyMap<string, T>): T | undefined {
  const key = ref.toLowerCase()
  if (read.has(key)) return read.get(key)
  if (key.includes('/')) return undefined
  const found = [...read].filter(([name]) => name.slice(name.indexOf('/') + 1) === key)
  return found.length === 1 ? found[0]?.[1] : undefined
}

// The pull requests a row records (`prs`, `surface`).
function recordedPrs(row: Record<string, unknown>): string[] {
  return [...(Array.isArray(row['prs']) ? row['prs'] : []).map(one => (typeof one === 'object' && one !== null ? (one as Record<string, unknown>)['pr'] : undefined)),
    typeof row['surface'] === 'object' && row['surface'] !== null ? (row['surface'] as Record<string, unknown>)['pr'] : undefined].filter(filled)
}

/**
 * Whether the date of an open row's `until` blocker, still to come, holds it. A row nobody launched (no agent,
 * not put off by the operator), of whatever class, is held by no date, unless it is a reading planned at an instant
 * (class measure, investigation or proof); a row with any other blocker is held by none. A row whose pull request
 * merged is closed, never held for a proof (the operator's ruling, 2026-12-22).
 */
export function heldByDate(row: Record<string, unknown>, now: number): boolean {
  const until = typeof row['blocker'] === 'string' ? untilOf(row['blocker']) : undefined
  if (until === undefined || until <= now) return false
  const launched = typeof row['agent'] === 'string' && row['agent'].trim() !== ''
  return READING_CLASSES.has(row['class']) || launched || isPutOff(row)
}

/** The rows of one record's text: any other line, the ledger's included, is none. */
export function rowsIn(text: string): Record<string, unknown>[] {
  return text.split('\n').flatMap(raw => {
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      return []
    }
    return typeof value !== 'object' || value === null || Array.isArray(value) || isLedgerMarked(value) ? [] : [value as Record<string, unknown>]
  })
}

// Whether the release holding a row's fix is installed: each pull request it records merged, and an install since.
function releaseFall(row: Record<string, unknown>, states: PrStates, release: ReleaseRead | undefined): Fall {
  const refs = recordedPrs(row)
  const known = refs.map(ref => readRef(ref, states))
  if (release === undefined || refs.length === 0 || known.includes(undefined)) return 'unread'
  if (known.includes('OPEN')) return 'standing'
  const merged = refs.filter((_, k) => known[k] === 'MERGED').map(ref => readRef(ref, release.endedAt))
  if (merged.length === 0 || merged.includes(undefined)) return 'unread'
  return release.installedAt >= Math.max(...merged.map(Number)) ? 'fallen' : 'standing'
}

// Whether the chain of `row N closed` blockers from `row` comes back on a row it passed: none of those ever closes.
function closesNever(row: Record<string, unknown>, rows: readonly Record<string, unknown>[]): boolean {
  const passed = new Set<unknown>()
  for (let at: Record<string, unknown> | undefined = row; at !== undefined && at['state'] === 'open';) {
    if (passed.has(at['id'])) return true
    passed.add(at['id'])
    const on: string | undefined = /^row ([0-9]+) closed$/.exec(String(at['blocker']))?.[1]
    at = rows.find(one => one['id'] === Number(on))
  }
  return false
}

// Whether what an open row's blocker waits on is read as still to come: a row open, a pull request open, a release not
// installed. A `measure` or a date is no such wait, and what cannot be read, or can no longer happen, holds nothing.
function awaits(row: Record<string, unknown>, rows: readonly Record<string, unknown>[], input: RowsRead): boolean {
  const { blocker } = row
  if (typeof blocker !== 'string') return false
  const states = input.states ?? new Map<string, string>()
  if (blocker === 'release installed') return releaseFall(row, states, input.release) === 'standing'
  if (!/^(row|PR) /.test(blocker) || closesNever(row, rows)) return false
  const prState = (repo: string, pr: number): string | undefined => {
    const state = readRef(prKey(repo, pr), states)
    return state === 'CLOSED' ? undefined : state
  }
  return fallOf(blocker, { rows, prState, installed: () => '' }) === 'standing'
}

// The open rows of the records that neither a live agent nor an open pull request holds.
function unheldRows(input: RowsRead): OpenRow[] {
  const alive = [...input.live].flatMap(name => agentSubject(name) ?? [])
  const unheld: OpenRow[] = []
  for (const text of input.texts) {
    for (const row of rowsIn(text)) {
      const { id, state, note } = row
      if (typeof id !== 'number' || state !== 'open') continue
      const held = (typeof note === 'string' ? note : '').toLowerCase()
      const agent = agentSubject(typeof row['agent'] === 'string' ? row['agent'] : undefined)
      if (agent !== null && alive.includes(agent)) continue
      if (input.lines.some(line => (agent !== null && agentsOf(line).some(name => agentSubject(name) === agent)) || new RegExp(`(?<![a-z0-9._-])${(line.repo.split('/')[1] ?? '').replace(/\./g, '\\.')}#${line.pr}(?![0-9])`, 'i').test(held))) continue
      unheld.push({ ...row, id })
    }
  }
  return unheld
}

function namedRow(row: OpenRow): ReadyRow {
  const words = typeof row['label'] === 'string' ? row['label'].trim() : ''
  const keyword = /^[^\s:]+/u.exec(words)?.[0] ?? ''
  return { id: row.id, keyword: keyword === '' ? 'no keyword' : keyword, subject: subjectOf(words), ...(isPutOff(row) ? { deferred: true as const } : {}) }
}

/**
 * The class of a row that is a reading's finding: a defect read in code, in an audit or a review, that nobody saw
 * happen. It calls no worker and holds no wait: the operator rules on it (his word, 2026-12-25).
 */
export const FINDING_CLASS = 'finding'

/** The open findings of the records, each by its subject. */
export function findingRows(input: Pick<RowsRead, 'texts'>): ReadyRow[] {
  return input.texts.flatMap(text => rowsIn(text)).flatMap(row => {
    const { id } = row
    return typeof id === 'number' && row['state'] === 'open' && row['class'] === FINDING_CLASS ? [namedRow({ ...row, id })] : []
  })
}

/** « Constats de lecture non lancés, à faire trancher par l'opérateur en une question : <subject> (ligne <id>) ; … »; null when none. */
export function findingRowsLine(list: readonly ReadyRow[]): string | null {
  if (list.length === 0) return null
  return `Constats de lecture non lancés, à faire trancher par l'opérateur en une question : ${list.map(row => `${row.subject !== '' ? row.subject : row.keyword} (ligne ${row.id})`).join(' ; ')}`
}

/** The open rows that name no goal of their build (`goal`, a goals.md id): outside its goals. A finding is the operator's already. */
export function outsideGoalRows(input: Pick<RowsRead, 'texts'>): ReadyRow[] {
  return input.texts.flatMap(text => rowsIn(text)).flatMap(row => {
    const { id, goal } = row
    const named = typeof goal === 'string' && goal.trim() !== ''
    return typeof id === 'number' && row['state'] === 'open' && row['class'] !== FINDING_CLASS && !named ? [namedRow({ ...row, id })] : []
  })
}

/**
 * What is true when a row is finished: the sentence its opening wrote (`done`), or, for a row opened before one was
 * required, the end its class has: a reading is reported, any other work is merged.
 */
export function rowEnd(row: Record<string, unknown>): string {
  const said = typeof row['done'] === 'string' ? row['done'].trim() : ''
  if (said !== '') return said
  return isReadingClass(row['class']) ? 'its reading is reported' : 'its pull request is merged'
}

/** A build's goals as counted: those met, all of them, and those still to reach (open or deferred). */
export type GoalsCount = { met: number; total: number; left: number }

/** How many rows a line names by their subject before it counts the rest. */
export const OUTSIDE_NAMED_MAX = 5

/**
 * « Chantier terminé : buts <m>/<n> atteints. Lignes hors but encore ouvertes, à faire trancher par l'opérateur en une
 * question : <subject> (ligne <id>) ; … »; null while a goal is still to reach, with no goal at all, or with no row outside them.
 */
export function finishedBuildLine(goals: GoalsCount | null, outside: readonly ReadyRow[]): string | null {
  if (goals === null || goals.total === 0 || goals.left > 0 || outside.length === 0) return null
  const named = outside.slice(0, OUTSIDE_NAMED_MAX).map(row => `${row.subject !== '' ? row.subject : row.keyword} (ligne ${row.id})`)
  const rest = outside.length - named.length
  return `Chantier terminé : buts ${goals.met}/${goals.total} atteints. Lignes hors but encore ouvertes, à faire trancher par l'opérateur en une question : ${named.join(' ; ')}${rest > 0 ? ` ; et ${rest} autre(s)` : ''}`
}

/** The classes of a row whose work is a defect. */
const DEFECT_CLASSES: ReadonlySet<unknown> = new Set(['defect', 'fix', 'bugfix'])

export const isDefectClass = (klass: unknown): boolean => DEFECT_CLASSES.has(klass)

/**
 * The open defect rows that need a worker now: neither a live agent nor an open pull request holds the row (as
 * `readyRows` reads it), no date still to come holds it (`heldByDate`: a defect nobody launched takes none), what its
 * blocker waits on is not read as still to come (`awaits`), and the operator has not deferred it. A `measure` holds
 * none of them: a defect is fixed, never parked.
 */
export function unstaffedDefects(input: RowsRead): ReadyRow[] {
  const now = input.now ?? Date.now()
  return input.texts.flatMap(text => {
    const rows = rowsIn(text)
    return unheldRows({ ...input, texts: [text] })
      .filter(row => isDefectClass(row['class']) && !isPutOff(row) && !heldByDate(row, now) && !awaits(row, rows, input))
      .map(namedRow)
  })
}

/**
 * « Défauts sans worker ni date : <keyword> (ligne <id>) ; … »; null when none. One line, each row by its
 * keyword: the fact, and no order.
 */
export function defectRowsLine(list: readonly ReadyRow[]): string | null {
  if (list.length === 0) return null
  return `Défauts sans worker ni date : ${list.map(row => `${row.keyword} (ligne ${row.id})`).join(' ; ')}`
}

/**
 * « Sujets prêts sans worker : <subject> (ligne <id>) ; … », then, for the deferred rows whose date has come,
 * « Sujets différés à leur date de réexamen : … — à demander à l'opérateur : relancer ou abandonner »; null when none.
 * Each row leads with its subject, the line the operator is told, its id after it for the session that dispatches it;
 * a label with no words is named by its keyword.
 */
export function readyRowsLine(list: readonly ReadyRow[]): string | null {
  const named = (rows: readonly ReadyRow[]): string =>
    rows.map(row => `${row.subject !== '' ? row.subject : row.keyword} (ligne ${row.id})`).join(' ; ')
  const ready = list.filter(row => row.deferred !== true)
  const due = list.filter(row => row.deferred === true)
  const lines = [
    ...(ready.length === 0 ? [] : [`Sujets prêts sans worker : ${named(ready)}`]),
    ...(due.length === 0 ? [] : [`Sujets différés à leur date de réexamen : ${named(due)} — à demander à l'opérateur : relancer ou abandonner`]),
  ]
  return lines.length === 0 ? null : lines.join('\n')
}

