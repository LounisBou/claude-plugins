// hooks/remote-row.ts
// An orchestrator's store row, carried to a coordinator on another machine. The pane
// and /orchestrator:status read the local store alone, so an orchestrator whose session
// runs elsewhere never showed. Its module leaves the row under its data root at each turn's end
// (`left-rows/<name>.json`), the coordinator's machine reads it there over ssh (remote-pull.ts),
// and the row lands in the coordinator's store (`remote-rows/<name>`): no turn on either side
// spends a token on it. Pure on purpose: the handlers hold the $ (supervision.ts) and pass their
// reads in here.
import { roleOf } from './session-name.ts'
import { watchNumberOf } from '../core/orchestration.ts'
import { isTemporary } from '../core/store-io.ts'
import type { AgentView, Awaits, ProseQuestion, SessionRow, Shown } from './supervision.ts'
import { confirmsTakeover, type HeldQuestion, type WaitKind } from './relay.ts'

// The row's fixed head, which its reader checks (parseRemoteRow): nothing a person or a model
// writes by chance.
export const ROW_MARKER = '[module-row] '

// How long a remote row is drawn after its last reading. It carries no pid, so its
// session's life cannot be read; an orchestrator waiting on the operator takes no turn and
// sends no refresh, and the store's one-hour rule would drop it exactly while it waits.
// The pane's age says how old the reading is.
export const REMOTE_STALE_AFTER_MS = 24 * 60 * 60 * 1000

// A row left for the pull is stamped again once it is half the stale bound old (supervision.ts
// refreshLeftRow): a live orchestrator whose state holds still is never dropped as stale.
export const ROW_REFRESH_MS = REMOTE_STALE_AFTER_MS / 2

// The receiver's caps: a line past them is refused whole, never cut.
export const ROW_TEXT_CAP = 2048
const NAME_CAP = 120
export const BLOCKS_CAP = 200   // what a row's and an ask's blocks are cut to (remote-round.ts)
const MACHINE_CAP = 64
const STAMP_CAP = 40
const NUMBER_CAP = 100_000_000
const REPO_CAP = 140
const PR_CAP = 150

// The operator questions a row lists as held open, at most this many: a wait file vouches for one.
export const HELD_CAP = 1

// What a row's and an ask's blocks are cut to: a control character a space, then BLOCKS_CAP. The
// receiver refuses a line holding a control character, and the question a row says it holds is
// matched to its entry by these very words.
export function cleanBlocks(blocks: string): string {
  return blocks.replace(/[\u0000-\u001f]/g, ' ').slice(0, BLOCKS_CAP)
}

// The pull requests a row lists, at most this many: the sender cuts to it, the receiver
// refuses a row past it.
export const PRS_CAP = 20

// A repository as the store row holds it (`owner/name`), and a pull request in flight
// (`owner/name#<n>`): the receiver's shape, which the sender also checks before it sends.
const REPO_SHAPE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
const PR_SHAPE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+#[1-9][0-9]{0,8}$/
// An account as the pane names it (`plan 2`), cut to its cap.
const ACCOUNT_CAP = 40
const ACCOUNT_SHAPE = /^[A-Za-z0-9 _.-]+$/

// A home server's socket name as the launcher makes it (iterm_agent.py home_socket): what a row
// carries so that the coordinator's machine can open a view of it (remote-view.ts), and the one
// text of a row that reaches a command line there, so nothing else passes.
export const HOME_SHAPE = /^orch-[0-9a-f]{8}$/

// The home server a session runs in, by its $TMUX (`<socket path>,<server pid>,<session index>`):
// the socket's own name when it is a home server's, else null — a plain tab, or any other server.
export function homeOf(tmux: string | undefined): string | null {
  const socket = (tmux ?? '').split(',')[0] ?? ''
  const name = socket.slice(socket.lastIndexOf('/') + 1)
  return HOME_SHAPE.test(name) ? name : null
}

// The row as it travels: the pane's own fields, the machine it was measured on, and the
// repository and the pull requests in flight its orchestrator watches — no path, no model,
// no pid, no environment value.
export type RemoteRow = {
  name: string
  role: 'orchestrator'
  context_tokens: number
  context_percent: number
  window: number
  waiting: Extract<WaitKind, 'operator' | 'done'> | null
  blocks: string | null
  waiting_since: string | null
  updated_at: string
  machine: string
  repo: string | null
  prs: string[]
  // The operator questions its orchestrator still holds open, whatever it is doing: a question
  // absent from the latest row is no longer held. Null when the sender does not say (a row of an
  // older release, a wait file that vouches for nothing): unknown, never « none open ».
  held: HeldQuestion[] | null
  // The home server its orchestrator runs in (HOME_SHAPE), carried only when it runs in one: a row
  // without it is the fifteen fields a receiver that knows no home still reads.
  home?: string
  // The session's account (its plan, as the pane names it) and its live agent count, read by its sender from its
  // own facts (supervision.ts fleetOf): null for a value the sender could not read, and for a sender of an older release.
  account: string | null
  agents: number | null
  // What the session shows the pane beside its row (supervision.ts Shown), read from the file the sender leaves
  // beside the line (SHOWN_LEFT_DIR) and kept apart from it (REMOTE_SHOWN_DIR): never a field of the line, which
  // a receiver of an earlier release refuses whole once it holds a field it does not know.
  shown?: Shown
  // What the workers of the session show the pane (RemoteWorker), read from the file the sender leaves beside the line
  // (WORKERS_LEFT_DIR) and kept apart from it (REMOTE_WORKERS_DIR), for the same reason as `shown`.
  workers?: readonly RemoteWorker[]
}

// The ten fields 0.58 and 0.59 sent, still accepted as no repository and no pull request; the twelve that
// followed, as no word on the questions held; the thirteen of the release in service, carrying the questions
// held and no account; and the fifteen since, carrying the account and the agent count too, sixteen with the
// home server.
const OLD_FIELDS = ['name', 'role', 'context_tokens', 'context_percent', 'window', 'waiting', 'blocks', 'waiting_since', 'updated_at', 'machine'] as const
const PRS_FIELDS = [...OLD_FIELDS, 'repo', 'prs'] as const
const FIELDS = [...PRS_FIELDS, 'held'] as const
const ACCOUNT_FIELDS = [...FIELDS, 'account', 'agents'] as const
const HOME_FIELDS = [...ACCOUNT_FIELDS, 'home'] as const

// A session's account and live agent count as a remote row carries them (supervision.ts fleetOf).
export type Fleet = { account: string | null; agents: number | null }

// Where an orchestrator leaves what its session shows the pane (prose questions, what it waits on), under its data
// root, one file per name beside its row (ROWS_LEFT_DIR), and where the coordinator's machine keeps it, in its store.
// A directory an earlier release never reads: the row's line is the sixteen fields it still reads.
export const SHOWN_LEFT_DIR = 'left-shown'
export const REMOTE_SHOWN_DIR = 'remote-shown'
const SHOWN_TEXT_CAP = 240
const SHOWN_PROSE_CAP = 3
const SHOWN_ON_CAP = 200
const SHOWN_TEXT_LINE_CAP = 2048
const oneLine = (text: string, cap: number): string => text.replace(/[\u0000-\u001f]/g, ' ').slice(0, cap)

// The shown file as it travels, null when it holds nothing to show.
export function shownOf(shown: Shown | null): Shown | null {
  if (!shown) return null
  const prose = (shown.prose ?? []).filter(one => one.text !== '').slice(-SHOWN_PROSE_CAP).map(one => ({ at: one.at.slice(0, STAMP_CAP), text: oneLine(one.text, SHOWN_TEXT_CAP) }))
  const awaits = shown.awaits ? { since: shown.awaits.since.slice(0, STAMP_CAP), on: shown.awaits.on === null || shown.awaits.on === '' ? null : oneLine(shown.awaits.on, SHOWN_ON_CAP), until: shown.awaits.until === null ? null : shown.awaits.until.slice(0, STAMP_CAP) } : null
  const fast = shown.fast === true
  return prose.length === 0 && awaits === null && !fast ? null : { ...(prose.length > 0 ? { prose } : {}), ...(awaits ? { awaits } : {}), ...(fast ? { fast } : {}) }
}

// The file left for the pull: the row's name and what it shows, one line.
export function leftShownText(name: string, shown: Shown): string {
  return JSON.stringify({ name, ...shown }) + '\n'
}

// What a receiver takes of such a file: the name of an orchestrator and what it shows, within the caps
// (at most SHOWN_PROSE_CAP questions of one line each and the wait), nothing else; null for any other.
export function parseLeftShown(object: Record<string, unknown>): { name: string; shown: Shown } | null {
  const { name, ...shown } = object
  if (typeof name !== 'string' || name.length === 0 || name.length > NAME_CAP || roleOf(name) !== 'orchestrator' || /[\u0000-\u001f]/.test(name)) return null
  if (JSON.stringify(object).length > SHOWN_TEXT_LINE_CAP || !shownShaped(shown)) return null
  return { name, shown }
}

function shownShaped(shown: unknown): shown is Shown {
  if (!shown || typeof shown !== 'object' || Array.isArray(shown)) return false
  const o = shown as Record<string, unknown>
  const stamp = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= STAMP_CAP && Number.isFinite(Date.parse(v))
  const line = (v: unknown, cap: number) => typeof v === 'string' && v.length > 0 && v.length <= cap && !/[\u0000-\u001f]/.test(v)
  if (Object.keys(o).some(key => key !== 'prose' && key !== 'awaits' && key !== 'fast') || Object.keys(o).length === 0) return false
  if ('fast' in o && o['fast'] !== true) return false
  if ('prose' in o && !(Array.isArray(o['prose']) && o['prose'].length > 0 && o['prose'].length <= SHOWN_PROSE_CAP
    && o['prose'].every((one: ProseQuestion) => !!one && typeof one === 'object' && Object.keys(one).length === 2 && stamp(one.at) && line(one.text, SHOWN_TEXT_CAP)))) return false
  if ('awaits' in o) {
    const w = o['awaits'] as Awaits | null
    if (!w || typeof w !== 'object' || Object.keys(w).length !== 3 || !stamp(w.since)) return false
    if (w.on !== null && !line(w.on, SHOWN_ON_CAP)) return false
    if (w.until !== null && !stamp(w.until)) return false
  }
  return true
}

// A remote row's shown file under the store: `remote-shown/<the name, sanitised>`.
export function remoteShownKey(name: string): string {
  return `${REMOTE_SHOWN_DIR}/${name.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// Where an orchestrator leaves what its workers show the pane, under its data root, one file per name beside its row, and
// where the coordinator's machine keeps it, in its store: directories an earlier release never reads, as for SHOWN_LEFT_DIR.
export const WORKERS_LEFT_DIR = 'left-workers'
export const REMOTE_WORKERS_DIR = 'remote-workers'
const WORKERS_CAP = 12
const WORKERS_LINE_CAP = 16 * 1024

// One worker of an orchestrator as its row carries it: its name and what the pane draws of it, from its wait on the
// operator (a permission dialog), the questions it wrote in prose and what it waits on while its orchestration stands still.
// A worker that shows none of them is not carried.
export type RemoteWorker = Shown & { name: string; wait?: { since: string | null; blocks: string } }

// The workers an orchestrator's pane lists, read from its agents (supervision.ts fleetOf), the ones waiting on the operator
// first, cut to WORKERS_CAP. `standing`: none of its agents works, which alone makes what a worker waits on worth saying.
export function workersOf(agents: readonly Pick<AgentView, 'name' | 'row'>[], standing: boolean): RemoteWorker[] {
  const out: RemoteWorker[] = []
  for (const { name: agentName, row } of agents) {
    const name = oneLine(agentName ?? row?.name ?? '', NAME_CAP)
    if (!row || name === '') continue
    const shown = shownOf({ prose: row.prose ?? [], awaits: standing && row.awaits?.on ? row.awaits : null })
    const wait = row.waiting === 'operator' ? { since: row.waiting_since ? String(row.waiting_since).slice(0, STAMP_CAP) : null, blocks: cleanBlocks(row.blocks ?? '') } : null
    if (wait === null && shown === null) continue
    out.push({ name, ...(wait ? { wait } : {}), ...(shown ?? {}) })
  }
  out.sort((a, b) => Number(b.wait !== undefined) - Number(a.wait !== undefined) || a.name.localeCompare(b.name))
  const kept = out.slice(0, WORKERS_CAP)
  while (kept.length > 0 && leftWorkersText('x'.repeat(NAME_CAP), kept).length > WORKERS_LINE_CAP) kept.pop()
  return kept
}

// The file left for the pull: the orchestrator's name and its workers, one line.
export function leftWorkersText(name: string, workers: readonly RemoteWorker[]): string {
  return JSON.stringify({ name, workers }) + '\n'
}

// What a receiver takes of such a file: an orchestrator's name and at most WORKERS_CAP workers within the caps, nothing
// else; null for any other.
export function parseLeftWorkers(object: Record<string, unknown>): { name: string; workers: RemoteWorker[] } | null {
  const { name, workers } = object
  if (Object.keys(object).length !== 2 || typeof name !== 'string' || name.length === 0 || name.length > NAME_CAP || roleOf(name) !== 'orchestrator' || /[\u0000-\u001f]/.test(name)) return null
  if (JSON.stringify(object).length > WORKERS_LINE_CAP || !Array.isArray(workers) || workers.length === 0 || workers.length > WORKERS_CAP || !workers.every(workerShaped)) return null
  return { name, workers: workers as RemoteWorker[] }
}

function workerShaped(worker: unknown): worker is RemoteWorker {
  if (!worker || typeof worker !== 'object' || Array.isArray(worker)) return false
  const { name, wait, ...shown } = worker as Record<string, unknown>
  if (typeof name !== 'string' || name.length === 0 || name.length > NAME_CAP || /[\u0000-\u001f]/.test(name)) return false
  if (wait === undefined && Object.keys(shown).length === 0) return false
  if (wait !== undefined) {
    const w = wait as Record<string, unknown> | null
    if (!w || typeof w !== 'object' || Object.keys(w).length !== 2) return false
    if (w['since'] !== null && !(typeof w['since'] === 'string' && w['since'].length > 0 && w['since'].length <= STAMP_CAP && Number.isFinite(Date.parse(w['since'])))) return false
    if (typeof w['blocks'] !== 'string' || w['blocks'].length > BLOCKS_CAP || /[\u0000-\u001f]/.test(w['blocks'])) return false
  }
  return Object.keys(shown).length === 0 || shownShaped(shown)
}

// A remote row's workers file under the store: `remote-workers/<the name, sanitised>`.
export function remoteWorkersKey(name: string): string {
  return `${REMOTE_WORKERS_DIR}/${name.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The workers of a remote row as the store rows the pane draws: no measure, so no figure and no age, the account of
// their orchestrator, and the machine they run on.
export function workerRows(row: RemoteRow): SessionRow[] {
  return (row.workers ?? []).map(worker => ({
    role: 'worker', name: worker.name, repo: null,
    context_percent: 0, context_tokens: 0, window: 0, model: '', busy: false, updated_at: '',
    waiting: worker.wait ? 'operator' : null, blocks: worker.wait?.blocks ?? null, waiting_since: worker.wait?.since ?? null,
    machine: row.machine, account: row.account, agents: 0,
    ...(worker.prose ? { prose: worker.prose } : {}),
    ...(worker.awaits ? { awaits: worker.awaits } : {}),
  }))
}

// The workers of a remote row as the agents of its orchestrator the standstill lines read (supervision.ts standstillLines).
export function workerViews(row: RemoteRow): Pick<AgentView, 'name' | 'status' | 'row'>[] {
  return workerRows(row).map(one => ({ name: one.name, status: null, row: one }))
}

// The rows with the workers of every remote orchestrator drawn in them added, each under its orchestrator's key; one whose
// name a row already carries is left out (local wins).
export function withRemoteWorkers(rows: Record<string, SessionRow>, remote: readonly RemoteRow[]): Record<string, SessionRow> {
  const names = new Set(Object.values(rows).map(row => row.name))
  const out = { ...rows }
  for (const row of remote) {
    const key = remoteKey(row.name)
    if (rows[key]?.machine !== row.machine) continue
    for (const worker of workerRows(row)) {
      if (names.has(worker.name)) continue
      out[`${key}/${(worker.name ?? '').replace(/[^A-Za-z0-9._-]/g, '_')}`] = worker
    }
  }
  return out
}

// Whether the replica of a question asked on another machine is drawn: the round entry its owner's
// machine keeps in step says it is open, and the status bar counts it, so it is drawn whether a row of
// its asker travels or not (a coordinator registered on that machine stops its orchestrators leaving
// theirs; an auditor's never travels). Only a live row of its asker's name measured on another machine
// hides it.
export function replicaDrawn(asker: { name: string; role: string }, machine: string, rows: Readonly<Record<string, SessionRow | undefined>>): boolean {
  const own = rows[remoteKey(asker.name)]
  return own === undefined || own.machine === machine
}

// A machine label as the pane shows it: the host name's own letters, cut, never empty.
export function machineLabel(raw: string): string {
  const label = (raw.trim().split('.')[0] ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, MACHINE_CAP)
  return label || 'unknown'
}

// The row out of the session's store row (its wait merged in) and the pull requests in
// flight (prsInFlight, and the record's open ones, supervision.ts pullRequestsOf): null for any session that is no named orchestrator — only an
// orchestrator's row travels. The repository is the store row's own, or none when it is not
// the receiver's shape.
export function remoteRowOf(row: SessionRow | null, machine: string, prs: readonly string[] = [], held: readonly HeldQuestion[] | null = null, fleet: Fleet = { account: null, agents: null }, home: string | null = null): RemoteRow | null {
  if (!row || row.role !== 'orchestrator' || !row.name || roleOf(row.name) !== 'orchestrator') return null
  const on = row.waiting === 'operator' || row.waiting === 'done'
  const out: RemoteRow = {
    name: row.name.slice(0, NAME_CAP),
    role: 'orchestrator',
    context_tokens: clampInt(row.context_tokens),
    context_percent: Math.max(0, Math.min(100, Number(row.context_percent) || 0)),
    window: clampInt(row.window),
    waiting: on ? row.waiting as 'operator' | 'done' : null,
    blocks: on && row.blocks ? String(row.blocks).slice(0, BLOCKS_CAP) : null,
    waiting_since: on && row.waiting_since ? String(row.waiting_since).slice(0, STAMP_CAP) : null,
    updated_at: String(row.updated_at).slice(0, STAMP_CAP),
    machine: machineLabel(machine),
    repo: repoShaped(row.repo) ? row.repo : null,
    prs: prs.filter(prShaped).slice(0, PRS_CAP),
    held: held === null ? null : held.slice(0, HELD_CAP).map(question => ({ since: question.since.slice(0, STAMP_CAP), blocks: cleanBlocks(question.blocks) })),
    account: accountShaped(fleet.account) ? fleet.account : null,
    agents: fleet.agents === null ? null : clampInt(fleet.agents),
  }
  if (home !== null && HOME_SHAPE.test(home)) out.home = home
  // The receiver refuses a line past its cap whole, so the pull requests are dropped from the
  // end of the sorted list until the line fits: the row is sent, with fewer of them.
  while (out.prs.length > 0 && rowText(out).length > ROW_TEXT_CAP) out.prs.pop()
  return out
}

function repoShaped(repo: unknown): repo is string {
  return typeof repo === 'string' && repo.length <= REPO_CAP && REPO_SHAPE.test(repo)
}

export function prShaped(pr: unknown): pr is string {
  return typeof pr === 'string' && pr.length <= PR_CAP && PR_SHAPE.test(pr)
}

function accountShaped(account: unknown): account is string {
  return typeof account === 'string' && account.length > 0 && account.length <= ACCOUNT_CAP && ACCOUNT_SHAPE.test(account)
}

function clampInt(n: unknown): number {
  const v = Math.floor(Number(n) || 0)
  return Math.max(0, Math.min(NUMBER_CAP, v))
}

// The pull requests in flight of one session, from the ci-watch directory's listing: each
// `<slug>-pr<n>.log` whose owner file (its text, trimmed, in `owners`) names the session,
// unless its `<slug>-pr<n>-base.log` is listed too (the watch found the pull request
// merged). A slug is `owner_name` with the repository's own characters; `here` is the
// repository argument, and none leaves the pull request out. Unique, sorted, cut to the cap.
export function prsInFlight(names: readonly string[], owners: ReadonlyMap<string, string>, sessionId: string, repo: string | null): string[] {
  const listed = new Set(names)
  const found = new Set<string>()
  for (const name of names) {
    const n = watchNumberOf(name)
    if (n === null || owners.get(name) !== sessionId) continue
    const slug = name.slice(0, name.length - `-pr${n}.log`.length)
    if (listed.has(`${slug}-pr${n}-base.log`)) continue
    const pr = prOf(slug, n, repo)
    if (pr !== null) found.add(pr)
  }
  return capPrs(found)
}

// The pull requests of a row: each once, sorted, cut to the cap.
export function capPrs(prs: Iterable<string>): string[] {
  return [...new Set(prs)].sort().slice(0, PRS_CAP)
}

// A slug and a number as `owner/name#<n>`, or null when the slug names no repository: the
// owner is what precedes the first underscore, the name what follows it, underscores and all.
function prOf(slug: string, n: string, repo: string | null): string | null {
  let address: string | null = null
  if (slug === 'here') address = repo
  else if (slug.indexOf('_') > 0) address = slug.replace('_', '/')
  const pr = address === null ? null : `${address}#${n}`
  return prShaped(pr) ? pr : null
}

export function rowText(row: RemoteRow): string {
  return ROW_MARKER + JSON.stringify(row)
}

// A delivery's text as the receiver reads it: the cross-session envelope the host wraps a
// peer's message in, when there is one — its sender's address and name — and the body
// inside it. No envelope: the text is the body, and the sender is unknown.
export type Delivery = { from: string | null; fromName: string | null; body: string }

const ENVELOPE = /^\s*<cross-session-message\b([^>]*)>\n?([\s\S]*?)\n?<\/cross-session-message>\s*$/

export function deliveryOf(text: string): Delivery {
  const wrapped = ENVELOPE.exec(text)
  if (!wrapped) return { from: null, fromName: null, body: text }
  const attrs: Record<string, string> = {}
  for (const [, key, value] of (wrapped[1] ?? '').matchAll(/([A-Za-z][\w-]*)="([^"]*)"/g)) {
    if (key !== undefined && value !== undefined) attrs[key] = value
  }
  return { from: attrs['from'] || null, fromName: attrs['from-name'] || null, body: wrapped[2] ?? '' }
}

// The deliveries a peer sends: another session's message, its model's or its module's.
// A person's own prompt, a relay's webhook or a routine is never read as one.
export function isPeerOrigin(origin: unknown): boolean {
  const kind = (origin as { kind?: unknown } | null)?.kind
  return kind === 'peer' || kind === 'peer-send-message' || kind === 'unclassified'
}

// The receiver's whole check: the marker, the cap, the exact field set (the fifteen with or without the
// home, the thirteen, the twelve, or the ten of 0.58 and 0.59 read as no repository and no pull request — one of the
// two new fields alone is refused), each field's type and bounds, an orchestrator's name. Anything
// else is null.
export function parseRemoteRow(body: string): RemoteRow | null {
  const text = body.trim()
  if (!text.startsWith(ROW_MARKER) || text.length > ROW_TEXT_CAP) return null
  let raw: unknown
  try {
    raw = JSON.parse(text.slice(ROW_MARKER.length))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const keys = Object.keys(o)
  const carriesHome = sameKeys(keys, HOME_FIELDS)
  const carriesAccount = carriesHome || sameKeys(keys, ACCOUNT_FIELDS)
  const carriesHeld = carriesAccount || sameKeys(keys, FIELDS)
  const carriesPrs = carriesHeld || sameKeys(keys, PRS_FIELDS)
  if (!carriesPrs && !sameKeys(keys, OLD_FIELDS)) return null
  const str = (v: unknown, cap: number) => typeof v === 'string' && v.length > 0 && v.length <= cap
  const num = (v: unknown, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max
  const stamp = (v: unknown) => str(v, STAMP_CAP) && Number.isFinite(Date.parse(v as string))
  if (!str(o['name'], NAME_CAP) || roleOf(o['name'] as string) !== 'orchestrator' || o['role'] !== 'orchestrator') return null
  if (!num(o['context_tokens'], NUMBER_CAP) || !num(o['window'], NUMBER_CAP) || !num(o['context_percent'], 100)) return null
  if (!str(o['machine'], MACHINE_CAP) || !/^[A-Za-z0-9_-]+$/.test(o['machine'] as string)) return null
  if (!stamp(o['updated_at'])) return null
  if (o['waiting'] === null) {
    if (o['blocks'] !== null || o['waiting_since'] !== null) return null
  } else {
    if (o['waiting'] !== 'operator' && o['waiting'] !== 'done') return null
    if (o['blocks'] !== null && !str(o['blocks'], BLOCKS_CAP)) return null
    if (o['waiting_since'] !== null && !stamp(o['waiting_since'])) return null
  }
  if (carriesPrs) {
    if (o['repo'] !== null && !repoShaped(o['repo'])) return null
    if (!Array.isArray(o['prs']) || o['prs'].length > PRS_CAP || !o['prs'].every(prShaped)) return null
  }
  if (carriesHeld && o['held'] !== null && !heldShaped(o['held'])) return null
  if (carriesAccount && o['account'] !== null && !accountShaped(o['account'])) return null
  if (carriesAccount && o['agents'] !== null && !(typeof o['agents'] === 'number' && Number.isInteger(o['agents']) && num(o['agents'], NUMBER_CAP))) return null
  if (carriesHome && (typeof o['home'] !== 'string' || !HOME_SHAPE.test(o['home']))) return null
  if (/[\u0000-\u001f]/.test(String(o['name']) + String(o['blocks'] ?? ''))) return null
  return {
    ...(o as unknown as RemoteRow),
    repo: carriesPrs ? o['repo'] as string | null : null,
    prs: carriesPrs ? o['prs'] as string[] : [],
    held: carriesHeld ? o['held'] as HeldQuestion[] | null : null,
    account: carriesAccount ? o['account'] as string | null : null,
    agents: carriesAccount ? o['agents'] as number | null : null,
  }
}

// The questions a row holds: at most HELD_CAP, each a start and one line of blocks within their caps.
function heldShaped(held: unknown): held is HeldQuestion[] {
  return Array.isArray(held) && held.length <= HELD_CAP && held.every(question => {
    const q = question as Record<string, unknown> | null
    return !!q && typeof q === 'object' && Object.keys(q).length === 2
      && typeof q['since'] === 'string' && q['since'].length > 0 && q['since'].length <= STAMP_CAP && Number.isFinite(Date.parse(q['since']))
      && typeof q['blocks'] === 'string' && q['blocks'].length <= BLOCKS_CAP && !/[\u0000-\u001f]/.test(q['blocks'])
  })
}

function sameKeys(keys: readonly string[], fields: readonly string[]): boolean {
  return keys.length === fields.length && fields.every(f => keys.includes(f))
}

// The directory of the store the remote rows are kept in. Every session of a machine shares the store
// and runs the release it loaded, and the releases that read `remote/` remove a row they cannot read:
// none of them reads this one.
export const REMOTE_ROWS_DIR = 'remote-rows'

// The directory the earlier releases write. Read, never changed, for what was received before the switch
// or by a coordinator still on such a release. Goes once none is left.
export const OLD_REMOTE_ROWS_DIR = 'remote'

// The row every reader takes from a file of that directory: none when `current`, the file names of
// `remote-rows/`, holds its name, nor for a write in flight, a row not read or one past the stale
// bound. `used` says each row taken.
export function oldRemoteRow(file: string, text: string, current: ReadonlySet<string>, now: number, used: (line: string) => void): RemoteRow | null {
  if (current.has(file) || isTemporary(file)) return null
  const row = parseRemoteRow(`${ROW_MARKER}${text}`)
  if (!row || isRemoteStale(row, now, REMOTE_STALE_AFTER_MS)) return null
  used(`the remote row of ${row.name} is read from store/${OLD_REMOTE_ROWS_DIR}/, which an earlier release writes`)
  return row
}

// A remote row's file under the store: `remote-rows/<the name, sanitised>`.
export function remoteKey(name: string): string {
  return `${REMOTE_ROWS_DIR}/${name.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// Where the pull keeps, one file per name, that a session's row was once read on another machine:
// `{ "name", "machine", "at" }`, the first reading's. Kept past its row: a request for that name, its
// row gone stale or dead, waits for the pull that reads its row again, never a message (todo.ts).
export const REMOTE_SEEN_DIR = 'remote-seen'

export function seenKey(name: string): string {
  return `${REMOTE_SEEN_DIR}/${name.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// Where an orchestrator leaves its row, under its data root, one file per name: the coordinator's
// machine reads it there over ssh (remote-pull.ts).
export const ROWS_LEFT_DIR = 'left-rows'

// The second shown file, for `fast` alone: an earlier release refuses whole a file holding a field it does not know.
// rowLeftName writes no `~`, so no row's file takes this name.
export function fastLeftName(name: string): string {
  return rowLeftName(name).replace(/\.json$/, '~fast.json')
}

export function rowLeftName(name: string): string {
  return `${name.replace(/[^A-Za-z0-9._-]/g, '_')}.json`
}

// A remote row as a store row the pane draws: no pid, so it is judged by its stamp alone
// (the store's stale rule), and labelled with the machine it runs on.
export function asSessionRow(row: RemoteRow): SessionRow {
  return {
    role: 'orchestrator', name: row.name, repo: null,
    context_percent: row.context_percent, context_tokens: row.context_tokens, window: row.window,
    model: '', busy: false, updated_at: row.updated_at,
    waiting: row.waiting, blocks: row.blocks, waiting_since: row.waiting_since,
    machine: row.machine,
    account: row.account, agents: row.agents,
    ...(row.shown?.prose ? { prose: row.shown.prose } : {}),
    ...(row.shown?.awaits ? { awaits: row.shown.awaits } : {}),
    ...(row.shown?.fast ? { fast: true } : {}),
  }
}

// The local rows with the remote ones added: a remote row whose name a live local row
// carries is dropped (local wins), and so is one past the stale bound — never drawn live.
export function withRemote(local: Record<string, SessionRow>, remote: readonly RemoteRow[], now: number, staleAfterMs: number): Record<string, SessionRow> {
  const names = new Set(Object.values(local).map(row => row.name))
  const rows = { ...local }
  for (const row of remote) {
    if (names.has(row.name) || isRemoteStale(row, now, staleAfterMs)) continue
    rows[remoteKey(row.name)] = asSessionRow(row)
  }
  return rows
}

export function isRemoteStale(row: RemoteRow, now: number, staleAfterMs: number): boolean {
  const at = Date.parse(row.updated_at)
  return !Number.isFinite(at) || now - at > staleAfterMs
}

// Whether the sweep removes a stored row, by its file's text: only one whose update time is read and
// past the stale bound. A row this release cannot read may be another release's live one: it stays.
export function isDeadRow(text: string, now: number, staleAfterMs: number): boolean {
  let stored: unknown
  try {
    stored = JSON.parse(text)
  } catch {
    return false
  }
  const updated = (stored as { updated_at?: unknown } | null)?.updated_at
  return typeof updated === 'string' && now - Date.parse(updated) > staleAfterMs
}

// The successor an orchestrator learnt from its « takeover confirmed » (`store/successors/<id>`):
// its name, its address as the envelope gave it, and its session id when this machine's
// registry names it alone.
export type LearntSuccessor = { name: string; from: string | null; session: string | null; at: string }

// A delivery from an orchestrator whose first line confirms the takeover names the successor;
// anything else names none. The session id is resolved by the caller, which holds the $.
export function successorOf(delivery: Delivery, now: number): LearntSuccessor | null {
  const name = delivery.fromName?.trim() ?? ''
  if (!name || name.length > NAME_CAP || roleOf(name) !== 'orchestrator' || !confirmsTakeover(delivery.body)) return null
  const from = delivery.from && delivery.from.length <= 200 && /^(?:uds|bridge):\S+$/.test(delivery.from) ? delivery.from : null
  return { name, from, session: null, at: new Date(now).toISOString() }
}

export function parseSuccessor(text: string): LearntSuccessor | null {
  try {
    const s = JSON.parse(text) as LearntSuccessor
    return s && typeof s.name === 'string' && roleOf(s.name) === 'orchestrator' && (s.session === null || typeof s.session === 'string') ? s : null
  } catch {
    return null
  }
}
