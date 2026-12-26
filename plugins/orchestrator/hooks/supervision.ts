// hooks/supervision.ts
// The shared store: one row per live session — the figures the gauge measured,
// the name the walk read, the repository of the working directory — written by
// this file's own session.measure handler and removed by its session.end, one
// file per key under the module's state root. The supervision pane below reads
// the same rows, opened on the person's word (/supervision or the supervision
// tool's `open`), the first of the tabs of tabs.ts, and left as he
// left it: the role keeps whether its pane is open (paneStatePath),
// so a successor puts it as it was — open stays open, what he closed stays closed — and nothing
// else opens it, on a start, a turn or a wake. In a coordinator session it lists the orchestrators,
// auditors and coordinators, and its « Questions » tab shows the first question of its round
// (round.ts); in an orchestrator session, it lists that orchestrator's own agents, read from the
// launcher's chain and the host's session records; in any other role its command opens the questions alone.
// The commands hold no $ of
// the writing side and read the same files through their own $, with what commands.ts imports
// from here: the row parser, the liveness rule, the urgency sort, and the readers of a session's
// own name and agents (selfOf, recordedName, chainAgents).
//
// The config dir, the state root, the log line, the store's I/O and the gate's
// thresholds are module-io.ts's; this file spells its own origin read and its
// own transcript-window reader, while the figures
// cross as a plain import (currentReading, no $ argument) and the name runs
// over the walk's pure core with readers built here.
import { readRemoteSessions, withRemoteSessions, REMOTE_SESSIONS_DIR, type RemoteSession } from './remote-session.ts'
import { currentReading } from './gauge.ts'
import { askerOf, readingOfAgent } from './review-close.ts'
import { parseChain } from '../core/chain-entries.ts'
import { verdictOf } from '../core/verdict.ts'
import { tripGate } from './gauge-core.ts'
import {
  roleOf, walkName, hostBasenames, hostRecordOf, blockArgv, bytesOfBase64,
  type ReadRecord, type HostNames,
} from './session-name.ts'
import { withDeadline, isDegradedPass, chainEntries, chainOwner, watchNumberOf, hostTasks } from './stop-gate.ts'
import { isTemporary, STORE_CONTRACT, staleTemporaries, removeArgv, withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { drawThread, stopThread, threadWindow } from './op-question-pane.ts'
import { fitsWindow, keptPresses, lostPress, ownWindow, type Piece } from './window.ts'
import { foldDrawn, foldOf, type Fold, type FoldAgent } from './agents-fold.ts'
import { ASKED_PANE, cardsWindow, drawCards, FOR_YOU_PANE, readWaiting, stopCounts, waitingCounts } from './for-you-pane.ts'
import { keepOnePane, ownPane, PANE_ID, PANE_IDS, paneTitle, shownTab, underBar, withBar, type TabId } from './tabs.ts'
import { drawRequests, requestsWindow, stopRequests } from './requests-pane.ts'
import {
  declaredWait, parseStatus, waitPatch, clearedWait, fingerprint, relayText, deliveredHead, gateText, noStatusText, noStatusKey, heldReport, deliveryBrief, namesWork, readDeliveryFacts, factsLine, coordinatorOf, chainOwnerTty, waitLabel, waitParts, localMinute, openQuestions,
  hostStopOf, stopInTail, stopKey, stopText, type HostStop, type KeptGate, type WaitKind,
  confirmsTakeover,
} from './relay.ts'
import { armInboxDue, closedWithOwnAnswer, resendReplies } from './remote-asked.ts'
import { ENTRIES_LEFT_DIR, PULL_BOUND_MS, pullRemoteAsked, sshAddress } from './remote-pull.ts'
import { planWithdrawal } from './settle.ts'
import { SESSION_ENDED, answerAskedFromPane, askedAsEntry, clearFailed, closeRound, deliverHeldAnswers, moveAsked, nameMovedAsked, reopenAsked, takeBackAsked, withdrawAsked, withdrawAskedIds, askedGroups, askedLines, askedLook, parseAsked, readAsked, type Asked } from './question.ts'
import { entryFingerprint, roundEntry, roundEntryId, roundPath, plainText, textSpans, prPieces, repositoryOwners, isDue, dueText, isRoundKind, type RoundAnswer, type RoundDelivery, type RoundEntry } from './round.ts'
import {
  remoteRowOf, deliveryOf, isPeerOrigin, parseRemoteRow, type Fleet,
  remoteKey, replicaDrawn, withRemote, isRemoteStale, isDeadRow, REMOTE_ROWS_DIR, REMOTE_SEEN_DIR, homeOf, successorOf, shownOf, leftShownText, parseLeftShown, remoteShownKey, REMOTE_SHOWN_DIR, SHOWN_LEFT_DIR, parseSuccessor, machineLabel, prsInFlight, prShaped, capPrs, ROW_MARKER, REMOTE_STALE_AFTER_MS, ROW_REFRESH_MS,
  seenKey, ROWS_LEFT_DIR, rowLeftName, fastLeftName, workersOf, leftWorkersText, parseLeftWorkers, remoteWorkersKey, withRemoteWorkers, workerViews, WORKERS_LEFT_DIR,
  type RemoteRow, type RemoteWorker, type LearntSuccessor,
} from './remote-row.ts'
import { leftEntry, parseLeftEntry } from './remote-round.ts'
import { newViewsMemory, openView, syncViews, type ViewHome } from './remote-view.ts'
import { targetOf, homeArgv, stateArgv, windowOf, panesArgv, panesOf, stateAfterPr, stateAfterTurn, stateAfterMeasure, TMUX_TIMEOUT_MS, type TabState, type TabTarget } from './tab-state.ts'
import { deckOf, deckLists, deckText, deckIsNews, DECK_FILE, type Deck, type DeckUsage } from './deck.ts'
import { newBook, settle, ingest, rewind, forget, usageOf, appendedArgv, consumedOf, COST_RULE, type Price, type Prices, type UsageBook } from './usage.ts'
import { heldSuccessions, landFlightsOf, standingDown } from './succession-standing.ts'
import { CHILD_CWD, configDir, dataDir, gateEnv, logLine, moduleDir, stateDir, storeIo, writeAtomic } from './module-io.ts'
import { configDirOf } from '../core/env.ts'
import { unattendedPaneLines, type Unattended, type UnattendedPaneLine } from '../core/pr-ledger.ts'
import { isDeckUsage, parseDeck } from '../core/deck.ts'
import { ciGatePath, ROUND_DIR } from '../core/orchestration.ts'
import { currentRole, currentSessionName, orchForm } from '../core/names.ts'
import { planOfConfig } from '../core/quota.ts'
import { fieldsOf, messageOf, type Events, type FsEntry, type Host, type On, type SessionSendResult, type Timer, type UiOpenResult } from './host.ts'
import { DECLARATIONS, type Declarations } from './wait.ts'
import { followRename } from './held-name.ts'
import type { DeclaredWait } from './stop-gate.ts'

// The host's nouns this file calls.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'ui' | 'tool' | 'prompt' | 'command'>

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string'
const isFigure = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const ROLES: Record<NonNullable<SessionRow['role']>, true> = { orchestrator: true, worker: true, auditor: true, coordinator: true }
const isRole = (value: unknown): value is NonNullable<SessionRow['role']> => typeof value === 'string' && Object.hasOwn(ROLES, value)
// Every kind a session's wait takes (relay.ts), the type holding the list whole.
const WAITS: Record<WaitKind, true> = { operator: true, done: true, delivered: true, blocked: true, question: true, waiting: true }
const isWaitKind = (value: unknown): value is WaitKind => typeof value === 'string' && Object.hasOwn(WAITS, value)

// A record of the host's session registry (`<config>/sessions/<pid>.json`), its session id set.
type RegistryRecord = { sessionId: string; name: unknown; pid: unknown; startedAt: unknown }
function registryRecord(text: string): RegistryRecord | null {
  const read: unknown = JSON.parse(text)
  if (!isRecord(read) || !isText(read['sessionId']) || read['sessionId'] === '') return null
  return { sessionId: read['sessionId'], name: read['name'], pid: read['pid'], startedAt: read['startedAt'] }
}

// A price the cost rule (usage.ts COST_RULE) reads: every rate a finite number, and a tier's threshold one too.
const RATE_NAMES = COST_RULE.terms.map(term => term.rate)
function isPrice(value: unknown): value is Price {
  if (!isRecord(value) || !RATE_NAMES.every(name => isFigure(value[name]))) return false
  const above = value['above']
  return above === undefined || above === null
    || (isRecord(above) && isFigure(above['tokens']) && RATE_NAMES.every(name => above[name] === undefined || isFigure(above[name])))
}

// One row per live session, the store's whole schema. `pid` is the session's host
// process — the row lives while it does.
export type SessionRow = {
  role: 'orchestrator' | 'worker' | 'auditor' | 'coordinator' | null
  name: string | null
  pid?: string | null
  // The session's tty, the walk's: an agent's orchestrator is the chain naming it.
  tty?: string | null
  // The session's window, `<session>:@N.%N`, when it runs in a home session (the deck's focus).
  tmux?: string | null
  // The session's configuration directory, which names its account (fleetOf), and the owner its launcher
  // writes on the chain entries of the agents it spawns (chainOwner): both read by the session's own module, so
  // the coordinator's pane counts a session's agents as an orchestrator's own pane does.
  config?: string | null
  chain_owner?: string | null
  repo: string | null
  context_percent: number
  context_tokens: number
  window: number
  model: string
  busy: boolean
  updated_at: string
  // An orchestrator's last turn ended on its machine line (relay.ts): waiting on the
  // operator, with what it blocks, or done — an agent's, on its status line; since when;
  // and the fingerprint of the last one reported up, so none is reported twice. Never
  // in the row's own file: they live in the session's wait file (WaitRecord), written
  // apart (writeWait), and a read merges them in (withWait).
  waiting?: WaitKind | null
  blocks?: string | null
  waiting_since?: string | null
  relayed?: string | null
  // A row received from an orchestrator on another machine (remote-row.ts): its machine.
  machine?: string | null
  // A remote row's account and live agent count, as its sender read them (remote-row.ts); null when it could not.
  account?: string | null
  agents?: number | null
  // The session's own token use (usage.ts), published by its own read (readOwnUsage) and kept
  // by the measure's merge: the deck takes every session's from here. Absent until the first
  // read completes; null when its transcript is not found.
  usage?: DeckUsage | null
  // An orchestrator's pull requests nobody attends, read at its last turn end (unattended.ts): the
  // line its context and the coordinator's facts say, and the list the pane draws in local time.
  unattended?: UnattendedView | null
  // The questions the session wrote to the operator instead of asking them with `ask` (prose.ts), and what it waits
  // on since its last turn ended, null while a turn runs (wait-deadline.ts). Never in the row's own file: they live in
  // the session's shown file, and a read merges them in (withShown).
  prose?: Shown['prose']
  awaits?: Shown['awaits']
  fast?: Shown['fast']
}

// What a session says of itself for the pane, in its own file (`shown/<id>`).
// `fast`: the operator's « voie rapide » is on (todo.ts showFast); written only when true.
export type Shown = { prose?: readonly ProseQuestion[]; awaits?: Awaits | null; fast?: true | undefined }
export type ProseQuestion = { at: string; text: string }
// `on`: what would wake it, null when nothing says; `until`: its deadline, null when none is announced.
export type Awaits = { since: string; on: string | null; until: string | null }

// `open`: the pull requests its dispatch record's lines hold that the forge reads open, as `owner/name#n`, whoever
// has a watch on them: the deck lists them beside the ones its own ci-watch files cover, so a successor keeps its predecessor's.
// `findings`: the record's open findings (core's `findingRows`), for the operator to rule on in « Décisions ».
// `goals`: the build's goals as its goals.md counts them (met, all, still to reach), and its open rows that name none (`outside`).
export type UnattendedView = {
  at: string; line: string | null; prs: readonly Unattended[]; unread: readonly string[]; open?: readonly string[]; findings?: readonly { id: number; subject: string }[]
  goals?: { met: number; total: number; left: number; outside: number }
}

// A row lives while its session's host process does: a session idle for hours —
// waiting on a long agent phase, on a CI watch — is still there, and one that
// ended without its end event (a crash, a kill) is gone the moment its pid is.
// A row written before rows carried a pid falls back to the old rule: no
// measure for an hour, no row.
export const STALE_AFTER_MS = 60 * 60 * 1000

// One process as the machine's listing shows it: its state flags and its tty
// (`??` when it has none), both null when the listing carried the pid alone.
export type ProcessState = { stat: string | null; tty: string | null }
// The listing, by pid: the pids it shows, each with its state.
export type ProcessTable = ReadonlyMap<string, ProcessState>

// The rule above as a function, pure and exported: the commands read the same
// store through their own $ (the fence forbids sharing the reader) and judge
// every row by this same rule. `alive` is the process table the caller read
// (livePidsArgv, livePids); null when that read failed, and a read that failed
// knows nothing of any pid: the row is kept, never judged dead on no evidence.
export function isStale(row: SessionRow, now: number, alive: ProcessTable | null = new Map()): boolean {
  if (row.pid) return alive !== null && !runsLive(alive, String(row.pid), row.tty)
  const at = Date.parse(row.updated_at)
  return !Number.isFinite(at) || now - at > STALE_AFTER_MS
}

// Whether `pid` still runs a session, the one reading the deck, the pane and the
// commands share. A pid in the table is not enough: a host whose tab was closed
// under the terminal's session-keeping daemon stays listed for days, exiting and
// never reaped (`?Es`, tty `??`), and its row read as a live orchestrator nine
// hours stale. A pid is live when it is listed, neither exiting (an `E` among
// its flags) nor a zombie (state `Z`), and, when the row recorded a tty, still
// on that tty: a tty lost (`??`) or another one is a session whose tab is gone.
// A row with no tty recorded is not judged on its tty: a session started off a
// terminal runs without one. A listing that carried the pid alone judges by the
// pid alone.
export function runsLive(table: ProcessTable, pid: string, tty?: string | null): boolean {
  const listed = table.get(pid)
  if (!listed) return false
  const flags = (listed.stat ?? '').replace(/^\?+/, '')
  if (flags.startsWith('Z') || flags.includes('E')) return false
  if (!tty || listed.tty === null) return true
  return listed.tty === tty.replace(/^\/dev\//, '')
}

// One ps listing every process on the machine with its state and tty, run when
// a row names a pid at all; the caller looks its pids up. Never `ps -p <the
// rows' pids>`: its exit and its output depend on the pids asked — one it
// refuses (macOS: « process id too large ») fails the whole call with nothing
// printed — so a single bad row made every live row read as dead, and the store
// reader removed them all.
export function livePidsArgv(pids: readonly string[]): string[] | null {
  return pids.some(pid => /^\d+$/.test(pid)) ? ['ps', '-A', '-o', 'pid=,stat=,tty='] : null
}

// The process table out of that ps's result, or null when the read failed: no
// result (it rejected, it timed out), a degraded pass, a non-zero exit, or a
// listing with no pid in it — ps lists itself, so an honest one is never empty.
// Null is « unknown », never « none alive »: a caller deletes nothing on it. A
// line carrying the pid alone (a listing asked for `pid=` only) has no state.
export function livePids(result: unknown): Map<string, ProcessState> | null {
  if (!isRecord(result) || result['exitCode'] !== 0) return null
  const table = new Map<string, ProcessState>()
  for (const line of String(result['stdout'] ?? '').split('\n')) {
    const [pid, stat, tty] = line.trim().split(/\s+/)
    if (pid !== undefined && /^\d+$/.test(pid)) table.set(pid, { stat: stat ?? null, tty: tty ?? null })
  }
  return table.size === 0 ? null : table
}

// The first tab's name: what it lists, by the role the pane was opened in.
const PANE_TITLES = { coordinator: 'Sessions', orchestrator: 'Workers' } as const

// The one command that opens or closes the panes, registered by the module under its bare name.
export const SUPERVISION_COMMAND = 'supervision'
// Whether the host refused the name: a command of that name is then someone else's, run as written.
let commandRefused = false

// The tool that opens or closes the same pane on the operator's plain words, called by the
// session's main thread; a subagent is refused it, as it is the rename.
export const SUPERVISION_TOOL = 'supervision'
export const PANE_MAIN_THREAD_ONLY = "only the session's main thread opens or closes the supervision pane"
const PANE_ROLES_ONLY = 'The supervision pane opens in a coordinator session (« Coord: … ») or an orchestrator session (« Orch: … ») alone.'

// The sort's one law: a row past the rotation gate outranks every row below
// it, however full each side is; within a side, the fill descends. The floor
// is any number no honest fill reaches, added to the fill so the order stays
// one comparison.
const GATE_URGENCY_FLOOR = 1000

// How often a coordinator's session reads its round for questions just due, urgent or with
// the pane closed meanwhile, rather than at the operator's next word. A one-shot clock, armed
// again by each reading.
const ROUND_WAKE_MS = 30000

// What a start or a turn end that could not tell whether this session is the coordinator logs:
// its reading then asks again (wakeTick).
const UNTOLD_LINE = 'round wake: not told yet whether this session is the coordinator; its reading asks again'

// The answer to a question asked with `ask` sent to another machine and not acknowledged is sent
// again by that same reading once its last send is this old, ANSWER_SENDS sends at most, then
// failed, both ways (remote-asked.ts).
export const ANSWER_RESEND_MS = 30000
export const ANSWER_SENDS = 3

// A coordinator's pane render that takes longer than this is logged with its duration: its reads
// are bounded one by one, and a pane held past this is one the operator sees frozen.
const PANE_RENDER_BOUND_MS = 5000

// The bound on the render's read of the origin remote (repoOf): a git that hangs costs the pane
// its links, never the render.
const REPO_READ_MS = 2000

// How often an open pane redraws on its own. A render is raised by a measure of
// this session, and a supervisor mostly waits: without a clock its rows — the
// others' fills, their ages — froze at its own last turn.
const PANE_REFRESH_MS = 20000

// How often an open coordinator's pane looks at its round. The host offers no watch on a
// file: the clock stats the round's directory, whose mtime every write moves (the module, the
// `settle` and the senders' sessions all rename a file into it), and redraws only
// when it moved, so a question settled elsewhere leaves the pane within this delay for one
// stat a tick.
const PANE_ROUND_POLL_MS = 2000

// The pane's last option under a question's choices where the surface draws no text field
// (mobile): no state changes, the operator types his answer in a tab. Its hotkey is no
// choice's letter (A to E).
const OTHER_KEY = 'other'
const OTHER_HOTKEY = 'o'

// The action over the line of the answers not delivered, which clears them. No letter is A to E.
const CLEAR_KEY = 'clear-failed'
const CLEAR_HOTKEY = 'x'

// The words the coordinator's pane draws, in one table: the operator reads them at a glance, so
// each says one thing and says it the same way wherever it is drawn. Where the surface draws a
// text field, the last option is that field (`other`): its text answers the entry.
const WORDS = {
  questions: 'Questions for you',
  pending: 'pending',
  none: 'none',
  sessions: 'Sessions',
  noSession: 'no live session',
  self: 'this session',
  fast: 'voie rapide',
  status: 'Status',
  blocks: 'Blocks',
  other: 'Other answer',
  otherBelow: 'Other answer: type it below',
  otherInSession: 'Other answer: in the session',
  otherPlaceholder: 'type another answer',
  send: 'send',
  choose: 'Choose',
  recommended: 'recommended',
  prose: 'Not asked with ask — answer in the tab of',
  dialog: 'Asked in a dialog — answer in the tab of',
  nobodyWorks: 'Nobody works — waiting on:',
  notDelivered: 'not delivered',
  clearNotDelivered: 'clear « not delivered »',
  openHere: 'open here',
  delivering: 'being delivered',
  sentAgain: 'sent again to',
} as const
const OTHER_LABEL = WORDS.other

// How many rows tall the « Other answer » field is drawn, label included: a longer text scrolls
// within it. The host's terminal field wraps its text, and places its caret, at the pane's whole
// width less its label and its hint, whatever padding the boxes around it take: indented, its
// lines were wider than its room, cut with « … », the caret rows below them. It is drawn at the
// pane's left edge, and over the module's window no scroll track is drawn while it is, the box
// holding it the pane's whole width: the width it wraps at is the one it has.
const ANSWER_ROWS = 4

// The mark of the recommended choice and of the recommendation's line.
const STAR = '★'

// The colour of inline code in a question's text, its backticks dropped.
const CODE_COLOR = 'background'

// How long after a draw the ring is asked again where the host refused it from inside the draw, an element not drawn yet,
// and how long after a ring lands on a tab's name the pane is drawn again, its bar at the host's new offset.
const SCROLL_AFTER_DRAW_MS = 150

// How long the heights measured are gathered before the pane is drawn with them.
const MEASURED_DRAW_MS = 5

// How long after a move of the module's own window the draws read nothing.
const OWN_MOVE_QUIET_MS = 2000

// The picker's own last option where the surface draws one: picking it moves the ring to the
// text field, so the arrows reach the free answer as they reach a choice. No letter is A to E.
const OTHER_VALUE = 'other'

// The address of an entry's text field, which the ring is sent to and watched leaving.
const answerKey = (id: string) => `answer:${id}`

// The width of the label column a wait's lines sit in (« Status », « Blocks »): the longer
// label and a gap, so what a long blocks text wraps under is its own first character.
const WAIT_LABEL_COLUMN = 8

// The columns the scroll track takes on the pane's right edge, the track and a gap; the content
// keeps clear of them. Drawn only once the body is known to scroll.
export const TRACK_COLUMNS = 2

// The cells of the track drawn on the body's right edge over a tree taller than its window: one
// per window row, true where the thumb is, its length the window's share of the tree and its
// place the window's. Null when the tree fits.
export function scrollTrack(offset: number, bodyRows: number, contentRows: number): boolean[] | null {
  if (bodyRows < 1 || contentRows <= bodyRows) return null
  const thumb = Math.max(1, Math.round((bodyRows * bodyRows) / contentRows))
  const travel = Math.min(1, Math.max(0, offset / (contentRows - bodyRows)))
  const start = Math.round(travel * (bodyRows - thumb))
  return Array.from({ length: bodyRows }, (_, row) => row >= start && row < start + thumb)
}

// That track as it is drawn: over the tree's right edge, at the window's own rows (the offset).
export function trackBox(el: Pick<ReturnType<Host<'ui'>['ui']['resolve']>, 'Box' | 'Text'>, offset: number, track: readonly boolean[]) {
  return el.Box({
    position: 'absolute', top: offset, right: 0, width: 1, flexDirection: 'column',
    children: track.map(thumb => el.Text(thumb ? { color: 'suggestion', children: '█' } : { dimColor: true, children: '│' })),
  })
}

// A line cut into rows of at most `width` cells at its spaces, a word longer than a row cut
// where the row ends: the key line pinned to the window's bottom takes as many rows as this
// gives, so it is drawn whole over the rows it covers.
export function wrapWords(text: string, width: number): string[] {
  const rows: string[] = []
  let row = ''
  for (let word of text.split(' ')) {
    while (word.length > width) {
      if (row !== '') rows.push(row)
      rows.push(word.slice(0, width))
      word = word.slice(width)
      row = ''
    }
    if (row === '') row = word
    else if (row.length + 1 + word.length <= width) row = `${row} ${word}`
    else {
      rows.push(row)
      row = word
    }
  }
  if (row !== '' || rows.length === 0) rows.push(row)
  return rows
}

// The store's root under the module's own directory (module-io.ts, moduleDir): one file per key.
export async function storeOf($: Host<'env'>): Promise<string> {
  return `${await moduleDir($)}/store`
}

// The key is the session's own: one file per session id, so two sessions
// writing at once write two files and neither merge can lose the other's row.
// The id is sanitised: the key names a file, and an id is host-generated but
// never trusted as a path.
export function sessionKey(id: string): string {
  return `sessions/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The row parser, the measure-file doctrine: $.fs.write is not atomic, so a
// line caught mid-write is data that parses to nothing; a row without a stamp
// is no row either — staleness cannot be judged of it, and what the end
// handler truncates must not outlive its session as a phantom.
export function parseSessionRow(text: string): SessionRow | null {
  let read: unknown
  try {
    read = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(read) || !isText(read['updated_at'])) return null
  // Each field read through its type: a field of another type reads as the empty row's.
  const field = <T>(key: string, check: (value: unknown) => value is T, fallback: T): T => {
    const value = read[key]
    return check(value) ? value : fallback
  }
  const optional = <K extends keyof SessionRow>(key: K, check: (value: unknown) => value is NonNullable<SessionRow[K]> | null): Partial<SessionRow> => {
    const value = read[key]
    return check(value) ? { [key]: value } : {}
  }
  const isUnattended = (value: unknown): value is UnattendedView | null => value === null || (isRecord(value) && isText(value['at']) && isTextOrNull(value['line'])
    && Array.isArray(value['prs']) && value['prs'].every(pr => isRecord(pr) && isText(pr['repo']) && isFigure(pr['pr']) && isTextOrNull(pr['since'])
      && (pr['waits'] === undefined || (isRecord(pr['waits']) && ['ready', 'hold', 'record'].includes(String(pr['waits']['why'])) && (pr['waits']['on'] === undefined || isText(pr['waits']['on'])))))
    && Array.isArray(value['unread']) && value['unread'].every(isText)
    && (value['open'] === undefined || (Array.isArray(value['open']) && value['open'].every(isText)))
    && (value['findings'] === undefined || (Array.isArray(value['findings']) && value['findings'].every(one => isRecord(one) && isFigure(one['id']) && isText(one['subject']))))
    && (value['goals'] === undefined || (isRecord(value['goals']) && ['met', 'total', 'left', 'outside'].every(key => isFigure((value['goals'] as Record<string, unknown>)[key])))))
  // A role stored under its other value reads as the role it means.
  const role = isText(read['role']) ? currentRole(read['role']) : null
  return {
    role: isRole(role) ? role : null,
    name: field('name', isText, null),
    repo: field('repo', isText, null),
    context_percent: field('context_percent', isFigure, 0),
    context_tokens: field('context_tokens', isFigure, 0),
    window: field('window', isFigure, 0),
    model: field('model', isText, ''),
    busy: read['busy'] === true,
    updated_at: read['updated_at'],
    ...(isTextOrNull(read['pid']) ? { pid: read['pid'] } : isFigure(read['pid']) ? { pid: String(read['pid']) } : {}),
    ...optional('tty', isTextOrNull),
    ...optional('tmux', isTextOrNull),
    ...optional('config', isTextOrNull),
    ...optional('chain_owner', isTextOrNull),
    ...optional('waiting', (value): value is WaitKind | null => value === null || isWaitKind(value)),
    ...optional('blocks', isTextOrNull),
    ...optional('waiting_since', isTextOrNull),
    ...optional('relayed', isTextOrNull),
    ...optional('machine', isTextOrNull),
    ...optional('usage', (value): value is DeckUsage | null => value === null || isDeckUsage(value)),
    ...optional('unattended', isUnattended),
  }
}

// The session's wait, in its own file beside its row (`waits/<id>`): no write of the row
// touches it, so the measure's read-merge-write of the row can never put an older wait
// back over a newer one — a lost wait was the very defect the relay ends. The name and
// the pid ride along for the coordinator's facts, which read this file alone.
// `pending`, `pending_key` and `relayed_id` are the outbox of an entry sent to a coordinator on another
// machine: no code writes them, and relay.ts reads `pending_key` as a fingerprint already reported.
// `unanswered` is the instant of an agent's delivery its orchestrator has not answered, null once it has:
// no later turn takes it away (succession-quiet.ts reads it).
// `overdue_sent` holds the words of the wait whose passed deadline was sent to the orchestrator (wait-deadline.ts).
export type WaitRecord = Pick<SessionRow, 'waiting' | 'blocks' | 'waiting_since' | 'relayed'> & { name: string | null; pid: string | null; last_waiting?: WaitKind | null; pending?: string | null; pending_key?: string | null; relayed_id?: string | null; unanswered?: string | null; overdue_sent?: string | null; delivered_head?: string | null; relayed_at?: string | null }

export function waitKey(id: string): string {
  return `waits/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// An agent's gate crossing reported (`gates/<id>`, « reported » or empty): the measure's gate
// reports are its one writer, one at a time (reportGate), so it never races the relay's wait file.
export function gateKey(id: string): string {
  return `gates/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The successor an orchestrator learnt from its « takeover confirmed » (`successors/<id>`,
// remote-row.ts): the receive path is its one writer, and it goes with the session's row.
export function successorKey(id: string): string {
  return `successors/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// What an agent was last told of its orchestrator (`told/<agent session>`: the orchestrator's session
// and the instant, in ms), written by whichever side told it first; it goes with the agent's row.
export function toldKey(id: string): string {
  return `told/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// Whether a successor's inherited agents are all told (`inherit/<session>`: `{"done": bool}`): written
// when the session sends its « takeover confirmed », rewritten once every one is told; none for a
// session that never took a predecessor's place. It goes with the session's row.
export function inheritKey(id: string): string {
  return `inherit/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// What the module's tick already told the session of its pull requests (`woken/<session>`, a JSON list of
// prWake's keys): kept so a reload of the module, which empties its memory, tells none again. It goes with the
// session's row.
export function wokenKey(id: string): string {
  return `woken/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The relaunch of a turn dead on the connection that is still owed (`resume/<session>`: the instant it is due and the relaunches
// armed since a turn last ended otherwise, resume.ts): kept so a reload of the module, which drops its timer, takes it up again.
// It goes with the session's row.
export function resumeKey(id: string): string {
  return `resume/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The launch the launcher refused and the operator was not asked about yet (`refused/<session>`, a JSON
// `{line, at, dir}`, guards.ts): kept so a reload of the module, which empties its memory, still holds the turn end.
// It goes with the session's row.
export function refusedKey(id: string): string {
  return `refused/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The mark of a rest told, as installs before the session ended itself wrote it (`rested/<its session>`): written no
// more, and what is left of them goes with the session's row.
export function restedKey(id: string): string {
  return `rested/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The rows an orchestrator was told had reached their date (`due/<its session>`, one a line, row-due.ts); it goes
// with the session's row.
export function dueKey(id: string): string {
  return `due/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

// The pause a session was asked for (`paused/<id>`: `{"at": ISO}`), written by its receive path when
// the coordinator's word or its orchestrator's reaches it. Its move into a home session writes it too,
// with `moved`: that one speaks for the end the move makes, not for a later one (PAUSE_HOLD_MS).
// Unlike the other keys it does not go with the session's row: its end reads it, and the questions it
// holds by name read it after.
export function pausedKey(id: string): string {
  return `paused/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

export function parseWaitRecord(text: string): WaitRecord | null {
  try {
    return waitRecordOf(JSON.parse(text))
  } catch {
    return null
  }
}

// A wait file's value, each field read through its type.
function waitRecordOf(read: unknown): WaitRecord | null {
  if (!isRecord(read)) return null
  // A field kept only when the file holds it, of its type: the merge (mergeWait) tells a field absent from one null.
  const kept = <K extends keyof WaitRecord>(key: K, check: (value: unknown) => value is WaitRecord[K]): Partial<WaitRecord> => {
    const value = read[key]
    return Object.hasOwn(read, key) && check(value) ? { [key]: value } : {}
  }
  const kind = (value: unknown): value is WaitKind | null => value === null || isWaitKind(value)
  return {
    name: isText(read['name']) ? read['name'] : null,
    pid: isText(read['pid']) ? read['pid'] : isFigure(read['pid']) ? String(read['pid']) : null,
    ...kept('waiting', kind),
    ...kept('last_waiting', kind),
    ...kept('blocks', isTextOrNull),
    ...kept('waiting_since', isTextOrNull),
    ...kept('relayed', isTextOrNull),
    ...kept('pending', isTextOrNull),
    ...kept('pending_key', isTextOrNull),
    ...kept('relayed_id', isTextOrNull),
    ...kept('unanswered', isTextOrNull),
    ...kept('overdue_sent', isTextOrNull),
    ...kept('delivered_head', isTextOrNull),
    ...kept('relayed_at', isTextOrNull),
  }
}

// A row as the readers show it: the wait file's fields over the row's.
export function withWait(row: SessionRow, waitText: string): SessionRow {
  const wait = parseWaitRecord(waitText)
  if (!wait) return row
  // A cleared wait keeps its blocks and start for the next same wait; readers see none.
  const waiting = wait.waiting === 'operator' || wait.waiting === 'done' ? wait.waiting : null
  const on = waiting !== null
  return { ...row, waiting, blocks: on ? wait.blocks ?? null : null, waiting_since: on ? wait.waiting_since ?? null : null, relayed: wait.relayed ?? null }
}

async function readWait($: Host<'env' | 'fs'>, id: string): Promise<WaitRecord | null> {
  const read = parseWaitRecord(String(await $.fs.read(`${await storeOf($)}/${waitKey(id)}`).catch(() => '')))
  seenWaits.set(id, read)
  return read
}

// What this process last read or wrote of each wait file: the base of its next write's merge.
const seenWaits = new Map<string, WaitRecord | null>()

// A write of a wait file merged with what another process wrote since this one read it: the
// file has writers in several processes (its session's relay, the coordinator's hooks forgetting
// a fingerprint, the coordinator's `settle`), and a write computed from an older read put back
// a fingerprint another had just forgotten. A field this write leaves as it read it, and that the
// file now holds otherwise, keeps the file's value; every other field is this write's.
export function mergeWait(seen: WaitRecord | null | undefined, now: WaitRecord | null, record: WaitRecord): WaitRecord {
  if (!seen || !now) return record
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const merged: Record<string, unknown> = { ...record }
  const [wasOf, isOf, mineOf] = [seen, now, record].map(r => new Map<string, unknown>(Object.entries(r)))
  for (const key of new Set([...Object.keys(record), ...Object.keys(now), ...Object.keys(seen)])) {
    const [was, is, mine] = [wasOf?.get(key), isOf?.get(key), mineOf?.get(key)]
    if (same(mine, was) && !same(is, was)) {
      if (is === undefined) delete merged[key]
      else merged[key] = is
    }
  }
  return waitRecordOf(merged) ?? record
}

// Written under the file's lock, merged (mergeWait), through a temporary file and one rename —
// $.fs.write is not atomic, and a wait caught mid-write would read as none.
export async function writeWait($: Host<'clock' | 'env' | 'fs' | 'process'>, id: string, record: WaitRecord): Promise<void> {
  const path = `${await storeOf($)}/${waitKey(id)}`
  const io = storeIo($)
  await withLockOver(io, path, async () => {
    const merged = mergeWait(seenWaits.get(id), parseWaitRecord((await io.read(path)) ?? ''), record)
    await writeAtomicOver(io, path, JSON.stringify(merged) + '\n')
    seenWaits.set(id, merged)
  })
}

// How a wait held for a permission dialog starts: what tells it from a declared one.
export const DIALOG_BLOCKS = 'permission dialog: '

/** The question a wait's `blocks` says is asked in a dialog of the session's tab, '' when it names none; null for any other wait. */
export function askedInDialog(blocks: string | null | undefined): string | null {
  const found = blocks?.startsWith(DIALOG_BLOCKS) ? /^AskUserQuestion(?: (.*))?$/.exec(blocks.slice(DIALOG_BLOCKS.length)) : null
  return found ? found[1] ?? '' : null
}

// An orchestrator parked on a permission dialog waits on the operator (permission-wait.ts): its wait
// says so, read by the pane on this machine and left with its row for a coordinator elsewhere.
export async function holdDialogWait($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string, name: string, pid: string | null, blocks: string): Promise<void> {
  const before = await readWait($, sessionId)
  const patch = waitPatch(before, { kind: 'operator', blocks, question: '' }, new Date().toISOString())
  await writeWait($, sessionId, { ...before, relayed: before?.relayed ?? null, ...patch, name, pid })
  await leaveOwnRow($, sessionId)
}

// The dialog answered: its wait cleared, unless another wait took its place.
export async function endDialogWait($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string, blocks: string): Promise<void> {
  const wait = await readWait($, sessionId)
  if (wait?.waiting !== 'operator' || wait.blocks !== blocks) return
  await writeWait($, sessionId, clearedWait(wait))
  await leaveOwnRow($, sessionId)
}

// A round entry read again and written under its lock, so its writers on this machine — the pane
// answering, its sender withdrawing or moving it, a delivery's outcome, the coordinator's script
// closing it — never write over each other's change: `change` is handed the entry as it stands
// (null when there is none, or it does not parse) and answers the entry to write, or null to
// leave it. Answers what was written.
async function changeEntry($: Host<'clock' | 'fs' | 'process'>, path: string, change: (entry: RoundEntry | null) => RoundEntry | null | Promise<RoundEntry | null>): Promise<RoundEntry | null> {
  const io = storeIo($)
  return withLockOver(io, path, async () => {
    const next = await change(parseRoundEntry((await io.read(path)) ?? ''))
    if (next) await writeAtomicOver(io, path, JSON.stringify(next) + '\n')
    return next
  })
}

// writeSession reads the key's file, merges the patch over what it finds and
// writes it back stamped: per-key writes do not collide across sessions, and
// the stamp the row is judged stale by is the write's own unless the patch
// carries one (the measure handler passes the reading's own time). A key is
// written by its own session alone, at its measure and its start (writeOwnRow), one
// write at a time with the readings that follow it (onOwnRow). The relay writes its own file (writeWait).
// The row is written atomically (writeAtomic): a reader never meets a row caught mid-write.
// Answers whether no row stood at the key before.
export async function writeSession($: Host<'clock' | 'env' | 'fs' | 'process'>, id: string, patch: Partial<SessionRow>): Promise<boolean> {
  return onOwnRow(async () => {
    const path = `${await storeOf($)}/${sessionKey(id)}`
    const held = parseSessionRow(String(await $.fs.read(path).catch(() => '')))
    const base: SessionRow = held ?? {
      role: null, name: null, repo: null,
      context_percent: 0, context_tokens: 0, window: 0,
      model: '', busy: false, updated_at: '',
    }
    const row: SessionRow = { ...base, ...patch, updated_at: patch.updated_at ?? new Date().toISOString() }
    await writeAtomic($, path, JSON.stringify(row) + '\n')
    return held === null
  })
}

// The row has three writers in its own session's process, the measure, the usage read
// (publishUsage) and the turn end's reading of the pull requests nobody attends
// (publishUnattended): their read-merge-writes run one after the other, so none puts back a
// field another just wrote. The shown file's writes (publishShown) wait in the same line.
let ownRowWrites: Promise<unknown> = Promise.resolve()
function onOwnRow<T>(work: () => Promise<T>): Promise<T> {
  const run = ownRowWrites.then(work, work)
  ownRowWrites = run.catch(() => undefined)
  return run
}

// The usage read's answer, into the session's own row: the row's stamp is the measure's and
// stays; a row gone meanwhile (the session ended) is not written again, nor one that carries
// no usage and gets none (the deck reads both as null).
async function publishUsage($: Host<'clock' | 'env' | 'fs' | 'process'>, id: string, usage: DeckUsage | null): Promise<void> {
  await onOwnRow(async () => {
    const path = `${await storeOf($)}/${sessionKey(id)}`
    const row = parseSessionRow(String(await $.fs.read(path).catch(() => '')))
    if (row && (usage || row.usage)) await writeAtomic($, path, JSON.stringify({ ...row, usage }) + '\n')
  })
}

// The turn end's reading of the pull requests nobody attends, into the session's own row: the
// row's stamp is the measure's and stays; a row gone meanwhile (the session ended) is not written again.
export async function publishUnattended($: Host<'clock' | 'env' | 'fs' | 'process'>, id: string, view: UnattendedView): Promise<void> {
  await onOwnRow(async () => {
    const path = `${await storeOf($)}/${sessionKey(id)}`
    const row = parseSessionRow(String(await $.fs.read(path).catch(() => '')))
    if (row) await writeAtomic($, path, JSON.stringify({ ...row, unattended: view }) + '\n')
  })
}

export function shownKey(id: string): string {
  return `shown/${id.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

export function parseShown(text: string): Shown {
  let read: unknown
  try {
    read = JSON.parse(text)
  } catch {
    return {}
  }
  if (!isRecord(read)) return {}
  const { prose, awaits, fast } = read
  const isProse = (value: unknown): value is ProseQuestion => isRecord(value) && isText(value['at']) && isText(value['text'])
  const isAwaits = (value: unknown): value is Awaits => isRecord(value) && isText(value['since']) && isTextOrNull(value['on']) && isTextOrNull(value['until'])
  return {
    ...(Array.isArray(prose) ? { prose: prose.filter(isProse) } : {}),
    ...(isAwaits(awaits) ? { awaits } : {}),
    ...(fast === true ? { fast } : {}),
  }
}

// A row with what its session's shown file says.
async function withShown($: Host<'env' | 'fs'>, id: string, row: SessionRow): Promise<SessionRow> {
  return { ...row, ...parseShown(String(await $.fs.read(`${await storeOf($)}/${shownKey(id)}`).catch(() => ''))) }
}

// A write of the session's own shown file, one at a time; `change` answers null to leave it.
// An orchestrator's row left for a coordinator on another machine carries it (leaveOwnRow), so a change leaves the row again.
export async function publishShown($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, id: string, change: (held: Shown) => Shown | null): Promise<void> {
  let changed = false
  await onOwnRow(async () => {
    const path = `${await storeOf($)}/${shownKey(id)}`
    const held = parseShown(String(await $.fs.read(path).catch(() => '')))
    const patch = change(held)
    if (patch) await writeAtomic($, path, JSON.stringify({ ...held, ...patch }) + '\n')
    changed = patch !== null
  })
  if (!changed) return
  const left = await withDeadline(leaveOwnRow($, id), RELAY_BOUND_MS).catch(err => logLine($, 'supervision', `row: ${messageOf(err)}`))
  if (isDegradedPass(left)) await logLine($, 'supervision', `row: did not finish within ${RELAY_BOUND_MS} ms`)
}

// One row per live session: every file under the store's sessions directory,
// minus the dead (isStale) and the unreadable (a line caught mid-write). The
// files of the dead and the empty ones are removed as they are met — $.fs has
// no remove, rm does — so the store does not grow with every session the
// machine ever ran.
/**
 * Every session open here and on the other machines, read once: the one source of the supervision's tabs and of the deck.
 * `rows` holds them all, those of the other machines with their `machine`.
 */
export type OpenSessions = { local: Record<string, SessionRow>; remote: RemoteRow[]; sessions: RemoteSession[]; rows: Record<string, SessionRow>; alive: StoreRead['alive'] }
export async function readOpenSessions($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>): Promise<OpenSessions> {
  const { rows: local, alive } = await readStore($)
  const remote = await readRemoteRows($)
  const now = Date.now()
  const sessions = await readRemoteSessions($, now)
  return { local, remote, sessions, alive, rows: withRemoteSessions(withRemoteWorkers(withRemote(local, remote, now, REMOTE_STALE_AFTER_MS), remote), sessions) }
}

export async function readSessions($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>): Promise<Record<string, SessionRow>> {
  return (await readStore($)).rows
}

// The files a session keeps beside its row, which go with it: at its own end (deleteSession) and at the sweep of
// its row judged dead (readStore). The successor it learnt is apart: a row not known dead keeps it.
async function besideRow($: Host<'env'>, id: string): Promise<string[]> {
  const store = await storeOf($)
  return [waitKey, gateKey, toldKey, inheritKey, wokenKey, resumeKey, refusedKey, restedKey, shownKey, dueKey].map(key => `${store}/${key(id)}`)
}

// The same read, with the process table it judged the rows by beside them (`alive`, null when that
// read failed, and no table at all when no row named a pid and none was read).
export type StoreRead = { rows: Record<string, SessionRow>; alive: ProcessTable | null | undefined }

async function readStore($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>): Promise<StoreRead> {
  const dir = `${await storeOf($)}/sessions`
  let entries: { name: string; kind: string; mtimeMs?: number }[]
  try {
    entries = await $.fs.list(dir)
  } catch {
    return { rows: {}, alive: undefined }   // no store yet: nothing was ever written
  }
  const read: [string, string, SessionRow | null][] = []
  // A temporary file is a row write in flight (writeAtomic): no second row, and removed only once
  // it is older than any write takes (staleTemporaries), or a live writer's rename fails.
  const stale = staleTemporaries(dir, entries, Date.now())
  for (const entry of entries) {
    if (!entry || entry.kind !== 'file' || isTemporary(entry.name)) continue
    // A row listed that cannot be read is unknown to this read, never an empty one: its session's own end removes it
    // between the listing and the read, before it hands its questions on.
    const text = await $.fs.read(`${dir}/${entry.name}`).then(String, () => null)
    if (text === null) continue
    const row = parseSessionRow(text)
    const waits = `${await storeOf($)}/waits/${entry.name}`
    read.push([entry.name, text, row && await withShown($, entry.name, withWait(row, String(await $.fs.read(waits).catch(() => ''))))])
  }
  const argv = livePidsArgv(read.map(([, , row]) => String(row?.pid ?? '')))
  const alive = argv ? livePids(await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)) : undefined
  const rows: Record<string, SessionRow> = {}
  const dead: string[] = []
  // Each row judged dead, with the successor its session learnt: read before the sweep removes it.
  const gone = new Map<string, LearntSuccessor | null>()
  const now = Date.now()
  for (const [name, text, row] of read) {
    if (row && !isStale(row, now, alive)) {
      rows[`sessions/${name}`] = row
      continue
    }
    if (text === '' || row) {
      // A row with no pid removed for idleness alone is not known dead: its sender may live on,
      // and keeps the successor it learnt for its own later end.
      const known = text === '' || !!row?.pid
      if (known) gone.set(`sessions/${name}`, parseSuccessor(String(await $.fs.read(`${await storeOf($)}/successors/${name}`).catch(() => ''))))
      dead.push(`${dir}/${name}`, ...await besideRow($, name))
      if (known) dead.push(`${await storeOf($)}/successors/${name}`)
    }
  }
  // A liveness read that failed removes nothing: its rows are drawn as alive
  // and the next read that answers sweeps the dead. Removing on it wiped the
  // whole store at every render the pane drew.
  // A temporary file a dead writer left is removed whatever the liveness read gave.
  const removed = [...stale, ...(alive !== null ? dead : [])]
  if (removed.length > 0) await $.process.run(removeArgv(...removed), { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => undefined)
  if (alive !== null && gone.size > 0) await sweepGoneSenders($, gone)
  return { rows, alive }
}

// The entries a session left open and no session end closed (a killed host, a tab closed with no
// clean end, an end past its bound): every open entry of this machine, of the relay or asked with
// `ask`, whose sender's row this read has just judged dead and removed is withdrawn, on the read
// every reader makes — the sender `co round` prints as « sender gone » — or, its sender having
// learnt a successor, moved to that successor, as the sender's own end would have done. Only a row
// removed here is judged: a session not yet measured (a successor an entry was moved to) has no
// row and is not gone. An entry naming no session, or from another machine, is not judged. A sweep
// that fails is one log line and the read goes on.
async function sweepGoneSenders($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, removed: ReadonlyMap<string, LearntSuccessor | null>): Promise<void> {
  try {
    const senders = new Set<string>()
    const asked: Asked[] = []
    const round = await readRound($, (text) => {
      const entry = parseAsked(text)
      if (entry) asked.push(entry)
    })
    for (const entry of [...round.map(read => read.entry), ...asked.map(askedAsEntry)]) {
      if (entry.status === 'open' && entry.session !== '' && !entry.origin && removed.has(sessionKey(entry.session))) senders.add(entry.session)
    }
    for (const sessionId of senders) {
      const successor = removed.get(sessionKey(sessionId)) ?? null
      const settled = successor
        ? await moveToSuccessor($, sessionId, successor)
        : await withdrawEnded($, sessionId)
      await tellSettled($, settled, Date.now() + RELAY_BOUND_MS)
    }
  } catch (err) {
    await logLine($, 'supervision', `round: ${messageOf(err)}`)
  }
}

// The session's own row goes with it: removed, or — rm failing — replaced by an empty file in one
// rename (a link planted at the row is replaced, its target untouched), which the row parser reads
// as no row and the next read removes.
export async function deleteSession($: Host<'clock' | 'env' | 'fs' | 'process'>, id: string): Promise<void> {
  const path = `${await storeOf($)}/${sessionKey(id)}`
  const store = await storeOf($)
  const done = await $.process.run(['rm', '-f', path, `${store}/${successorKey(id)}`, ...await besideRow($, id)], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
  if (!done || done.exitCode !== 0) await writeAtomic($, path, '')
}

// The reading's age, the pane row's last element: how long ago the row's own
// measure stamped it. A stamp that parses to nothing names no age; a live
// session idle for hours reads in hours, the largest bucket.
export function ageLabel(updated_at: string, now: number): string | null {
  const at = Date.parse(updated_at)
  if (!Number.isFinite(at)) return null
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h`
}

export type PaneRow = {
  label: string
  urgency: number
  // The store key of the row's session, what a round entry's session is matched to.
  key: string
  // The label's pieces, for the block the coordinator's pane draws: the name, what comes
  // before the fill, the fill with its gate words, the age and the wait, the wait split into
  // its status words and what it blocks.
  role: SessionRow['role']
  name: string
  head: string
  fill: string
  // The fill alone, « 42% »: the figure the commands' tables align.
  percent: string
  past: boolean
  age: string | null
  wait: string | null
  status: string | null
  blocked: string | null
  waiting: WaitKind | null
  // The pull requests nobody attends its last turn end read, in local time, one to a line; null when none.
  unattended: UnattendedPaneLine[] | null
}

// A row's unattended pull requests as the pane says them, in local time, each group under its label: « Ready »,
// « En pause » and « Attend », then those that alarm, « En conflit », « Sans worker » and « Inconnues ».
export function unattendedOfRow(row: SessionRow): UnattendedPaneLine[] | null {
  const lines = row.unattended ? unattendedPaneLines(row.unattended.prs, row.unattended.unread, localMinute) : []
  return lines.length === 0 ? null : lines
}

// A line cut to `room` cells with an ellipsis, never wrapped; whole when the room is not told.
export function cutLine(text: string, room: number): string {
  return room > 0 && text.length > room ? `${text.slice(0, room - 1)}…` : text
}

// The width of the label column of the unattended lines (the longest label, « Sans worker », and a gap).
const UNATTENDED_LABEL_COLUMN = 12

// A line's words as drawn in `room` cells: a group of pull requests as it is, for the host to wrap; one
// pull request with what it waits on cut to the room left, so that its time, last, stays whole.
export function unattendedText(line: UnattendedPaneLine, room: number): string {
  if (line.wraps) return line.text
  const tail = line.time === undefined ? '' : ` · ${line.time}`
  const left = room - line.text.length - tail.length - 2
  const on = line.on === undefined ? '' : room <= 0 ? `  ${line.on}` : left < 1 ? '' : `  ${cutLine(line.on, left)}`
  return `${line.text}${on}${tail}`
}

// The pane's rows, the store read end to end and sorted by rotation urgency:
// the sessions past the gate first (they are the rotation's next moves), then
// the rest, each side by fill descending. The label carries what the design
// names — the name, the role, the fill against the gate, the reading's age —
// with the gate the gauge's own double gate, so a session past it by tokens
// alone on a wide window is marked past it here too.
export function paneRows(rows: Record<string, SessionRow>): PaneRow[] {
  const now = Date.now()
  return Object.entries(rows)
    .map(([key, row]) => {
      // A row with no measure yet (written at its first turn's start, its updated_at empty) draws no
      // figure and no age, and sorts after every measured row, as an unmeasured agent does.
      const measured = row.updated_at !== ''
      const past = measured && tripGate(row.context_percent, row.context_tokens, row.window).tripped
      const name = row.name ?? 'unnamed'
      const head = [row.role ?? 'no role', ...(row.fast ? [WORDS.fast] : []), ...(row.machine ? [`remote ${row.machine}`] : [])].join(' · ')
      const percent = measured ? `${row.context_percent}%` : ''
      const fill = measured ? `${percent}${past ? ' past the gate' : ''}` : ''
      const age = measured ? ageLabel(row.updated_at, now) : null
      const wait = waitLabel(row)
      const split = waitParts(row)
      const parts = [name, head, fill]
      if (age !== null) parts.push(age)
      if (wait !== null) parts.push(wait)
      return {
        label: parts.filter(part => part !== '').join(' · '), urgency: measured ? (past ? GATE_URGENCY_FLOOR : 0) + row.context_percent : -1,
        key, role: row.role, name, head, fill, percent, past, age, wait, status: split?.status ?? null, blocked: split?.blocks ?? null,
        waiting: wait !== null ? row.waiting ?? null : null,
        unattended: unattendedOfRow(row),
      }
    })
    .sort((a, b) => b.urgency - a.urgency)
}

// One agent of this orchestrator as the pane reads it: the host's own record of
// the session on the agent's tty — its name, its status — and the store's row
// of that session for the figures, null while no measure has written one.
export type AgentView = { name: string | null; status: 'idle' | 'busy' | null; row: SessionRow | null }

// The orchestrator's pane rows: its agents under the store rows' own law — past
// the gate first, then the fill descending, an unmeasured agent last. The label
// carries the name, the status, the fill against the gate and the reading's age.
export function agentPaneRows(agents: readonly AgentView[]): { label: string; name: string; rest: string; urgency: number }[] {
  const now = Date.now()
  return agents
    .map(agent => {
      const name = agent.name ?? agent.row?.name ?? 'unnamed'
      // The label cut in two, the name the pane draws bold and what follows it.
      const row = (parts: string[], urgency: number) => ({ label: [name, ...parts].join(' · '), name, rest: ` · ${parts.join(' · ')}`, urgency })
      const parts = [agent.status ?? (agent.row?.awaits ? 'idle' : 'status unknown')]
      if (!agent.row) return row([...parts, 'not measured yet'], -1)
      const past = tripGate(agent.row.context_percent, agent.row.context_tokens, agent.row.window).tripped
      parts.push(`${agent.row.context_percent}%${past ? ' past the gate' : ''}`)
      const age = ageLabel(agent.row.updated_at, now)
      if (age !== null) parts.push(age)
      const wait = waitLabel(agent.row)
      if (wait !== null) parts.push(wait)
      return row(parts, (past ? GATE_URGENCY_FLOOR : 0) + agent.row.context_percent)
    })
    .sort((a, b) => b.urgency - a.urgency)
}

// What an orchestration waits on while none of its sessions works, the orchestrator first: a line for each session
// that says what would wake it, and until when. Null while one works, before the orchestrator's first turn ended, and
// once it is done.
export function standstillLines(own: SessionRow | null, agents: readonly Pick<AgentView, 'name' | 'status' | 'row'>[], now: number = Date.now()): string[] | null {
  if (!own?.awaits || own.waiting === 'done' || agents.some(agent => agent.status === 'busy')) return null
  const lines = [{ name: own.name, row: own as SessionRow | null }, ...agents].flatMap(({ name, row }) => {
    if (!row) return []
    const who = name ?? row.name ?? 'unnamed'
    const wait = waitLabel(row)
    if (wait !== null) return [`${who} · ${wait}`]
    if (!row.awaits?.on) return []
    const { on, since, until } = row.awaits
    const when = until === null ? `no end announced, since ${localMinute(since)}`
      : `${Date.parse(until) < now ? 'was due at' : 'until'} ${localMinute(until)}`
    return [`${who} · ${on} · ${when}`]
  })
  return lines.length > 0 ? lines : [`no session said what would wake it, since ${localMinute(own.awaits.since)}`]
}

// The questions the listed sessions wrote in prose or ask in a dialog of their tab, the oldest first, each under a head
// saying where to answer it.
export function proseNotices(rows: readonly (SessionRow | null)[]): { head: string; text: string }[] {
  return rows.flatMap(row => {
    const dialog = row?.waiting === 'operator' ? askedInDialog(row.blocks) : null
    const asked = [
      ...(row?.prose ?? []).map(one => ({ ...one, says: WORDS.prose })),
      ...(dialog !== null ? [{ at: row?.waiting_since ?? '', text: dialog, says: WORDS.dialog }] : []),
    ]
    return asked.map(one => ({ at: one.at, head: `${one.says} ${row?.name ?? 'unnamed'}${row?.machine ? ` on ${row.machine}` : ''}${one.at ? ` (${localMinute(one.at)})` : ''}`, text: one.text }))
  })
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map(({ head, text }) => ({ head, text }))
}

// The agents of the orchestrator on `tty`: the launcher's chain entries its own
// tab wrote (the owner is the terminal session's id, the turn end's rule — no
// owner, no entry counted: a recycled tty's occupant would be), each read
// through the process on the agent's tty to the host's record of it, and that
// session's store row. An entry no live session answers for is an agent gone.
async function agentViews($: Host<'env' | 'fs' | 'process'>, tty: string): Promise<AgentView[]> {
  const owner = await chainOwner($)
  if (!owner) return []
  return (await withAgentWaits($, await chainAgents($, tty, owner))).map(({ name, status, row }) => ({ name, status, row }))
}

// Each agent's row with its wait: an agent parked on a permission dialog waits on the operator (permission-wait.ts).
async function withAgentWaits<A extends { row: SessionRow | null; sessionId: string }>($: Host<'env' | 'fs'>, agents: readonly A[]): Promise<A[]> {
  const store = await storeOf($)
  return Promise.all(agents.map(async agent =>
    ({ ...agent, row: agent.row && withWait(agent.row, String(await $.fs.read(`${store}/${waitKey(agent.sessionId)}`).catch(() => ''))) })))
}

// The pids on an agent's tty.
type PidsOn = (tty: string) => Promise<readonly string[]>

// What a read that must say its failures is told them by: a file there and unread, a listing refused.
export type Unread = (what: string) => void

/** The text of `path`, '' when it cannot be read; one that is there all the same is told to `unread`. */
export async function readNoted($: Host<'fs'>, path: string, unread?: Unread): Promise<string> {
  try {
    return String(await $.fs.read(path))
  } catch (err) {
    if (unread && await $.fs.exists(path).catch(() => true)) unread(`${path}: ${messageOf(err)}`)
    return ''
  }
}

// Asked of ps, one listing a tty. A tty with no process exits non-zero and says nothing; a tty gone says so.
export function pidsAsked($: Host<'process'>, unread?: Unread): PidsOn {
  return async tty => {
    const ps = await $.process.run(['ps', '-t', tty, '-o', 'pid='], { cwd: CHILD_CWD })
    if (ps.exitCode !== 0) {
      const said = String(ps.stderr ?? '').trim()
      if (said !== '' && !said.includes('No such file or directory')) unread?.(`ps -t ${tty}: ${said}`)
      return []
    }
    return String(ps.stdout ?? '').split('\n').map((line: string) => line.trim().split(/\s+/)[0] ?? '').filter((pid: string) => /^\d+$/.test(pid))
  }
}

// Read in a process table already taken: the pids it shows on that tty that still run a session (runsLive).
const pidsListed = (table: ProcessTable): PidsOn => async tty =>
  [...table].filter(([pid, state]) => state.tty === tty && runsLive(table, pid, tty)).map(([pid]) => pid)

// The live agents of the chain kept under `tty` (those `owner` launched, or every one when null),
// each by the record of the session on its tty that the host keeps in `config`.
export async function chainAgents($: Host<'env' | 'fs' | 'process'>, tty: string, owner: string | null,
  host: { config: string; pidsOn: PidsOn } | null = null, unread?: Unread): Promise<(AgentView & { sessionId: string; startedAt: number | null; since?: number | undefined })[]> {
  const { config, pidsOn } = host ?? { config: await configDir($), pidsOn: pidsAsked($, unread) }
  const state = await dataDir($)
  const chain = await readNoted($, `${state}/chains/${tty.split('/').pop()}.jsonl`, unread)
  const views: (AgentView & { sessionId: string; startedAt: number | null; since?: number | undefined })[] = []
  for (const entry of chainEntries(chain)) {
    if (owner !== null && entry.owner !== owner) continue
    for (const pid of await pidsOn(entry.tty.replace(/^\/dev\//, ''))) {
      const record = hostRecordOf(await readNoted($, `${config}/sessions/${pid}.json`, unread))
      if (!record || !record.sessionId) continue
      const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(record.sessionId)}`).catch(() => '')))
      // The host's record says the agent lives: its row is shown whatever its age.
      views.push({ name: record.name, status: record.status, row: row && await withShown($, record.sessionId, row), sessionId: record.sessionId, startedAt: record.startedAt ?? null, since: record.since })
      break
    }
  }
  return views
}

// The accounts by the launcher's `--plan` numbers, over core's naming of a configuration directory.
const ACCOUNTS: Readonly<Record<string, string>> = { plan1: 'plan 1', plan2: 'plan 2' }

// A session's account and live agent count, read from its own facts at this drawing (the pane and the sender of
// a remote row alike). A remote row carries what its sender read. A local row reads its configuration directory
// (its row's, else the one its process was started with: envConfigOf), its tty (its row's, else its pid's on the
// process table) and the chain of that tty: its entries of the owner its row names. With no owner named, the
// chain's entries count only when one owner wrote them all: another owner's on a recycled tty is not this session's.
// The agents are those alive at this drawing, each session once, over the process table this drawing read; none is
// no count. A value the facts do not carry is null (no pid, no environment, no tty, a listing that failed, an agent
// list not read within the bound): drawn as nothing and logged, never as « ? ».
async function fleetOf($: Host<'env' | 'fs' | 'plugin' | 'process'>, row: SessionRow, home: string, table: ProcessTable | null | undefined, seen: Set<string>): Promise<Fleet & { views?: readonly FoldAgent[] }> {
  if (row.machine) return gapsLogged($, row, { account: row.account ?? null, agents: row.agents ?? null }, seen)
  const config = row.config || await envConfigOf($, row, home)
  const account = config ? ACCOUNTS[planOfConfig(config, home)] ?? null : null
  const tty = row.tty || (row.pid && table ? table.get(String(row.pid))?.tty ?? null : null)
  let agents: number | null = null
  let views: readonly FoldAgent[] | undefined
  if (config && tty && table && (row.chain_owner || (await chainOwnersOf($, tty)).size <= 1)) {
    const listed = await withDeadline(chainAgents($, tty, row.chain_owner ?? null, { config, pidsOn: pidsListed(table) }), await sideReadBoundMs($))
    if (!isDegradedPass(listed)) {
      agents = new Set(listed.map(agent => agent.sessionId)).size
      views = await withAgentWaits($, listed)
    }
  }
  return { ...await gapsLogged($, row, { account, agents }, seen), ...(views ? { views } : {}) }
}

// The configuration directory a session runs on, read from the environment of its pid: the CLAUDE_CONFIG_DIR its
// process was started with, that one variable taken from the process listing and nothing else kept. Absent, the
// host's default directory. Null when the environment cannot be read (no pid, a listing that failed or named no
// process): never read as absent.
// The environment is what `ps eww` shows after the command line `ps ww` shows (the words come first, the environment
// follows): only that rest is searched, its last assignment is the process's own (the reading of the pane's facts
// and of the iTerm agents' launcher). An empty value is the default directory. A rest that is empty, or a listing
// that failed, is an environment not read: null.
async function envConfigOf($: Host<'process'>, row: SessionRow, home: string): Promise<string | null> {
  if (!row.pid || !/^\d+$/.test(String(row.pid))) return null
  const pid = String(row.pid)
  const words = await commandLineOf($, ['ps', 'ww', '-o', 'command=', '-p', pid])
  const withEnv = await commandLineOf($, ['ps', 'eww', '-o', 'command=', '-p', pid])
  if (words === null || withEnv === null || !withEnv.startsWith(words)) return null
  const environment = withEnv.slice(words.length)
  if (environment.trim() === '') return null
  const named = [...environment.matchAll(/(?:^|\s)CLAUDE_CONFIG_DIR=(\S*)/g)].at(-1)?.[1]
  return named || configDirOf({}, home)
}

// The command line a `ps` listing shows, trimmed; null when the listing failed or did not answer.
async function commandLineOf($: Host<'process'>, argv: string[]): Promise<string | null> {
  const listed = await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
  if (!isRecord(listed) || listed['exitCode'] !== 0) return null
  return String(listed['stdout'] ?? '').trim()
}

// The distinct owners of the entries the launcher kept under `tty` (none when the chain is not there).
async function chainOwnersOf($: Host<'env' | 'fs'>, tty: string): Promise<Set<string>> {
  const state = await dataDir($)
  const chain = String(await $.fs.read(`${state}/chains/${tty.split('/').pop()}.jsonl`).catch(() => ''))
  return new Set(chainEntries(chain).map(entry => entry.owner))
}

// The figures a fleet reads, `plan 2 · 3 workers`: each one read, joined; none when neither is.
function fleetText(fleet: Fleet): string {
  const count = fleet.agents === null || fleet.agents === 0 ? null : `${fleet.agents} worker${fleet.agents === 1 ? '' : 's'}`
  return [fleet.account, count].filter((part): part is string => part !== null).join(' · ')
}

// One log line per field a fleet could not read, naming the session and the field, once per `seen` (the pane's memory,
// the pane draws at every tick); the fleet is returned as it is.
async function gapsLogged($: Host<'env' | 'fs' | 'plugin' | 'process'>, row: SessionRow, fleet: Fleet, seen: Set<string>): Promise<Fleet> {
  const missing = [fleet.account === null ? 'account' : null, fleet.agents === null ? 'agents' : null].filter((field): field is string => field !== null)
  for (const field of missing) {
    const key = `${row.name ?? row.pid ?? 'session'}|${field}`
    if (seen.has(key)) continue
    seen.add(key)
    await logLine($, 'supervision', `fleet: ${row.name ?? 'session'} ${field} not read: ${row.machine ? `not sent by its machine ${row.machine}` : 'its own facts carry none'}`)
  }
  return fleet
}

// The line an agent is sent when its orchestrator's successor confirmed the takeover.
export function successorText(successor: { name: string; session: string | null }): string {
  return `[module] Your orchestrator is now ${successor.name}${successor.session ? ` (session ${successor.session})` : ''}: it confirmed the takeover. Send your reports, questions and deliveries to it; the previous one takes no more.`
}

// What an agent was last told of its orchestrator, or null when the store holds nothing.
type Told = { session: string; at: number }
function parseTold(text: string): Told | null {
  try {
    const value = JSON.parse(text) as { session?: unknown; at?: unknown }
    return typeof value.session === 'string' && typeof value.at === 'number' ? { session: value.session, at: value.at } : null
  } catch {
    return null
  }
}

// One agent sent the line that names its orchestrator now, and the fact recorded once it was
// delivered: a refused or failed send is one log line, the agent left untold for the next try.
async function tellAgent($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, agent: { name: string | null; sessionId: string }, successor: { name: string; session: string | null }, text = successorText(successor)): Promise<boolean> {
  let sent: { isDelivered: boolean; reason?: string | undefined } | null | undefined
  try {
    sent = await $.session.send({ to: { sessionId: agent.sessionId }, text })
  } catch (err) {
    sent = { isDelivered: false, reason: messageOf(err) }
  }
  if (!sent?.isDelivered) {
    await logLine($, 'supervision', `successor: ${agent.name ?? agent.sessionId} not told: ${sent?.reason ?? 'no answer'}`)
    return false
  }
  try {
    await writeAtomic($, `${await storeOf($)}/${toldKey(agent.sessionId)}`, JSON.stringify({ session: successor.session ?? '', at: Date.now() }) + '\n')
  } catch (err) {
    await logLine($, 'supervision', `successor: ${agent.name ?? agent.sessionId} told, not recorded: ${messageOf(err)}`)
  }
  return true
}

async function toldOf($: Host<'env' | 'fs'>, agentSession: string): Promise<Told | null> {
  return parseTold(String(await $.fs.read(`${await storeOf($)}/${toldKey(agentSession)}`).catch(() => '')))
}

// The line an agent told of a successor is sent when that succession is cancelled.
export function keptText(name: string, session: string): string {
  return `[module] Your orchestrator is still ${name} (session ${session}): the succession announced to you is cancelled. Send your reports, questions and deliveries to it.`
}

/*
 * Under his hold, the predecessor takes back what it handed over: the turn's hand-over, the
 * successor it learnt, the open questions moved to it, and the agents told of it, in its own chain
 * or in the one the launcher handed on. Run after its `succession.sh hold` and at each of its turn
 * ends: what is already back is left as it is. Nothing is done with no held succession of its own.
 */
export async function takeBack($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, sessionId: string, declarations: Declarations): Promise<void> {
  const held = await heldSuccessions($, sessionId)
  const first = held[0]
  if (first === undefined) return
  declarations.takeBack(sessionId)
  const store = await storeOf($)
  const name = parseSessionRow(String(await $.fs.read(`${store}/${sessionKey(sessionId)}`).catch(() => '')))?.name ?? first.flight.name
  if (await readSuccessor($, sessionId)) {
    await $.process.run(['rm', '-f', `${store}/${successorKey(sessionId)}`], { timeoutMs: 5000, cwd: CHILD_CWD })
    await logLine($, 'supervision', 'succession held: the successor learnt is forgotten')
  }
  for (const { path, entry } of await readRound($)) {
    if (entry.movedFrom !== sessionId || entry.status !== 'open') continue
    try {
      await changeEntry($, path, fresh => {
        if (!fresh || fresh.status !== 'open' || fresh.movedFrom !== sessionId) return null
        const { movedFrom: _moved, ...rest } = fresh
        return { ...rest, session: sessionId, from: name }
      })
    } catch (err) {
      await logLine($, 'supervision', `round: ${messageOf(err)}`)
    }
  }
  await takeBackAsked($, sessionId, name)
  const seen = new Set<string>([sessionId])
  for (const tty of held.flatMap(one => [one.flight.from, one.flight.to])) {
    for (const agent of await chainAgents($, tty, null)) {
      if (seen.has(agent.sessionId) || roleOf(agent.name) !== 'worker') continue
      seen.add(agent.sessionId)
      const told = await toldOf($, agent.sessionId)
      if (told !== null && told.session !== sessionId) await tellAgent($, agent, { name, session: sessionId }, keptText(name, sessionId))
    }
  }
}

/*
 * At a successor's « takeover confirmed », the agents of the chain are told who their orchestrator
 * is now: the chain the launcher handed to the successor's tty, and what is left under this
 * session's own. An agent the successor's own session was already recorded as telling is not told twice.
 */
async function tellAgentsSuccessor($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string, successor: { name: string; session: string | null }): Promise<void> {
  const own = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  const theirs = successor.session ? parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(successor.session)}`).catch(() => ''))) : null
  const ttys = [...new Set([theirs?.tty, own?.tty].flatMap(tty => (tty ? [tty] : [])))]
  const told = new Set<string>([sessionId, ...(successor.session ? [successor.session] : [])])
  for (const tty of ttys) {
    for (const agent of await chainAgents($, tty, null)) {
      if (told.has(agent.sessionId) || roleOf(agent.name) !== 'worker') continue
      told.add(agent.sessionId)
      if (successor.session !== null && (await toldOf($, agent.sessionId))?.session === successor.session) continue
      await tellAgent($, agent, successor)
    }
  }
}

const inheritOf = async ($: Host<'env' | 'fs'>, session: string): Promise<{ done: boolean } | null> => {
  try {
    const value = JSON.parse(String(await $.fs.read(`${await storeOf($)}/${inheritKey(session)}`).catch(() => ''))) as { done?: unknown }
    return typeof value.done === 'boolean' ? { done: value.done } : null
  } catch {
    return null
  }
}

// The sessions whose inherited agents a pass is telling now: a pass past its bound runs on, and no
// second one starts beside it, so an agent is never sent the line twice.
const telling = new Set<string>()

/*
 * A successor's own module tells the agents it inherited, the case the predecessor's never could:
 * it died or was closed before it received « takeover confirmed ». The session is a successor from
 * the moment it sends that message itself (`inherit/<session>`, written then). The facts are the
 * chain its tty holds, kept by its own tab's owner, and the host's record of each agent's start: an
 * agent that started before this session is inherited. One line each, recorded under
 * `told/<agent session>`; an agent the predecessor's module told already (it recorded its successor's
 * session, or the instant after this session started) is passed. A line the send did not reach leaves
 * the session pending: the next measure runs the pass again, and nothing runs after every agent is told.
 */
async function tellInheritedAgents($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string, name: string, pid: string, tty: string): Promise<void> {
  if (telling.has(sessionId)) return
  telling.add(sessionId)
  try {
    // The successor of a held succession tells nobody: the agents stay its predecessor's.
    if (await standingDown($, sessionId, async () => name)) return
    const config = await configDir($)
    const owner = await chainOwner($)
    const started = hostRecordOf(String(await $.fs.read(`${config}/sessions/${pid}.json`).catch(() => '')))?.startedAt
    if (!owner || started === undefined) {
      await logLine($, 'supervision', `successor: inherited workers not read: ${owner ? 'no start in the host record' : 'no chain owner'}`)
      return
    }
    let pending = false
    for (const agent of await chainAgents($, tty, owner)) {
      if (agent.sessionId === sessionId || roleOf(agent.name) !== 'worker' || agent.startedAt === null || agent.startedAt >= started) continue
      const told = await toldOf($, agent.sessionId)
      if (told !== null && (told.session === sessionId || (told.session === '' && told.at >= started))) continue
      if (!(await tellAgent($, agent, { name, session: sessionId }))) pending = true
    }
    await writeAtomic($, `${await storeOf($)}/${inheritKey(sessionId)}`, JSON.stringify({ done: !pending }) + '\n')
  } finally {
    telling.delete(sessionId)
  }
}

// The bound on this file's side reads — the name walk, the origin read — the
// guards' own deadline convention inherited at the Task 9 review's word: well
// inside the ten seconds a handler owns, so a read that cannot answer in time
// is quietly no name (no repository), never a late row or a held measure. The
// operator's env knob turns it, milliseconds like its name says.
async function sideReadBoundMs($: Host<'env'>): Promise<number> {
  const raw = await $.env.get('ORCHESTRATOR_SIDE_READ_MS')
  const n = raw === undefined ? NaN : Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 2000
}

// The session's name under the side-read bound, this file's own walk over its
// own readers (the per-file convention the fence leaves no way around), its tty
// kept — the pane of an orchestrator reads its agents from the chain its own tty
// names — and its host pid, the row's life. Every read carries the bound as its
// timeout, so a walk that loses the race stops with it instead of running on
// behind the next one; `known` false then, and the row keeps the name it had. `late` says the walk
// ran out of its bound, or left the name unknown after a process the host refused (one past its
// timeout, or one that could not start) or once its bound was spent, which a later try may beat;
// `known` false from a walk that answered in time (a foreign tty, a headless run) is an answer.
async function walkWithinBound($: Host<'env' | 'fs' | 'process'>, sessionId: string):
Promise<{ tty: string | null; name: string | null; pid: string | null; known: boolean; late: boolean }> {
  const bound = await sideReadBoundMs($)
  const until = Date.now() + bound
  const left = () => Math.max(1, until - Date.now())
  let refused = false
  const config = await configDir($)
  const readRecord: ReadRecord = async (pid: string) => {
    try {
      return String(await $.fs.read(`${config}/sessions/${pid}.json`))
    } catch {
      return null
    }
  }
  const hostNames: HostNames = async () => {
    const host = (await $.env.get('ORCHESTRATOR_HOST_CLI')) ?? 'claude'
    let resolved: string | null = null
    try {
      const found = await $.process.run(['sh', '-c', 'command -v -- "$1"', 'sh', host], { timeoutMs: left(), cwd: CHILD_CWD }).catch((err: unknown) => {
        refused = true
        throw err
      })
      const path = found.exitCode === 0 ? String(found.stdout ?? '').trim() : ''
      if (path.startsWith('/')) resolved = (await $.fs.stat(path, { resolve: true })).realPath ?? path
    } catch { /* unresolved: the spelled name alone */ }
    return hostBasenames(host, resolved)
  }
  const walked = await withDeadline(walkName(
    (argv: readonly string[]) => $.process.run(argv, { timeoutMs: left(), cwd: CHILD_CWD }).catch((err: unknown) => {
      refused = true
      throw err
    }),
    async (path: string) => (await $.fs.stat(path)).size,
    (path: string, index: number) => readBlock($, path, index, left()),
    await transcriptPathOf($, sessionId),
    readRecord,
    hostNames,
    sessionId,
  ), bound)
  return isDegradedPass(walked) ? { tty: null, name: null, pid: null, known: false, late: true } : { ...walked, late: !walked.known && (refused || Date.now() >= until) }
}

/*
 * What the host's records of the session carry (`<config>/sessions/<pid>.json`, found by its id), read from files alone,
 * no process: what a walk that did not finish on a loaded machine could not say, and a session whose row is not written
 * yet. Its name, null when no record names it, and the pids of the records that carry the id, each the name of its
 * file: a host that was killed leaves its record behind, and a session resumed runs in another process. `entry`: what
 * it was started from (a terminal, the desktop application, a program), null when unsaid.
 */
export async function recordedSelf($: Host<'env' | 'fs'>, sessionId: string): Promise<{ name: string | null; pids: string[]; entry: string | null }> {
  const dir = `${await configDir($)}/sessions`
  let name: string | null = null
  let entry: string | null = null
  const pids: string[] = []
  for (const file of await $.fs.list(dir).catch((): FsEntry[] => [])) {
    if (file.kind !== 'file' || !file.name.endsWith('.json')) continue
    const record = hostRecordOf(String(await $.fs.read(`${dir}/${file.name}`).catch(() => '')))
    if (record?.sessionId !== sessionId) continue
    name ??= record.name
    entry ??= record.entry ?? null
    const pid = file.name.slice(0, -'.json'.length)
    if (/^\d+$/.test(pid)) pids.push(pid)
  }
  return { name, pids, entry }
}

/*
 * The pid of the session's host among those its records name: the one whose process the listing shows running, when it
 * is the only one. None when the listing failed, when none runs or when two do: a row with a pid is judged by it, and
 * a pid that is not its host's has the store's read remove the row, with the questions its session asked, at every
 * measure. A row with no pid keeps them, and is judged by its age.
 */
async function soleLivePid($: Host<'env' | 'process'>, pids: readonly string[]): Promise<string | null> {
  const argv = livePidsArgv(pids)
  const alive = argv ? livePids(await $.process.run(argv, { timeoutMs: await sideReadBoundMs($), cwd: CHILD_CWD }).catch(() => null)) : null
  const live = alive === null ? [] : pids.filter(pid => runsLive(alive, pid))
  return live.length === 1 ? live[0]! : null
}

/**
 * A session of the desktop application, on no terminal, as the host's record holds it, or null for any other: a run a
 * program or an agent's shell started has a record too, and is named by nobody.
 */
export async function desktopSelf($: Host<'env' | 'fs'>, sessionId: string): Promise<{ name: string | null; pids: string[] } | null> {
  const recorded = await recordedSelf($, sessionId)
  return recorded.entry === 'claude-desktop' ? recorded : null
}

/** The name of that record alone. */
export async function recordedName($: Host<'env' | 'fs'>, sessionId: string): Promise<string | null> {
  return (await recordedSelf($, sessionId)).name
}

// The session's own row: its identity, read by a walk (a walk that did not finish leaves the name,
// role, pid and tty as they were, a row holding no name or no pid taking the host record's; a session
// on no terminal, the desktop application's, is named by that record at each measure), its window, configuration directory, chain owner and repository,
// and, when a reading is given, its figures. Written at each measure, and at the first turn's start
// of a session with no row yet (turnStartRow), so a session shows in the pane from its first turn.
// Returns the walk, which the measure reads on.
async function writeOwnRow($: Held, sessionId: string, reading: NonNullable<ReturnType<typeof currentReading>> | null, repo: string | null) {
  // The side reads run bounded: a walk that cannot answer in time is quietly no new name — the
  // figures still land, and the next measure names the row.
  const walked = await walkWithinBound($, sessionId)
  const held = !walked.late ? null : parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  // The record is read for what the row lacks: with neither pid nor tty, no reading of the rests lists its session.
  const recorded = walked.known || (walked.late && held?.name && held.pid) ? null : walked.late ? await recordedSelf($, sessionId) : await desktopSelf($, sessionId)
  const named = walked.late && held?.name ? null : recorded?.name ?? null
  const hostPid = walked.pid || held?.pid || !recorded ? null : await soleLivePid($, recorded.pids)
  const first = await writeSession($, sessionId, {
    ...(walked.known ? { role: roleOf(walked.name), name: walked.name } : named !== null ? { role: roleOf(named), name: named } : {}),
    ...(walked.pid ? { pid: walked.pid } : hostPid !== null ? { pid: hostPid } : {}),
    ...(walked.tty ? { tty: walked.tty } : {}),
    tmux: await windowAddress($),
    config: await configDir($),
    chain_owner: (await chainOwner($)) || null,
    repo,
    // Without a reading the row holds no measure: its figures stay the parser's and its updated_at is
    // empty, so the pane draws neither a percentage nor an age for it (paneRows).
    ...(reading ? {
      context_percent: reading.context_percent,
      context_tokens: reading.context_tokens,
      window: reading.context_window,
      model: reading.model,
      busy: false,
      updated_at: reading.updated_at,
    } : { updated_at: '' }),
  })
  // A row written where none stood is the session's first, or one a read of the store removed, judging dead a session
  // that lives: the questions that read withdrew are open again.
  if (first) await reopenOwnAsked($, sessionId)
  const name = walked.known ? walked.name : named
  if (name) await followRename($, sessionId, name)
  return walked
}

// The questions asked with `ask` that the end of this session, or a read of the store that judged it dead, withdrew:
// open again, the session running. Bounded, and a failure is one log line.
async function reopenOwnAsked($: Held, sessionId: string): Promise<void> {
  try {
    const reopened = await withDeadline(reopenAsked($, sessionId), RELAY_BOUND_MS)
    if (isDegradedPass(reopened)) await logLine($, 'supervision', `reopen: did not finish within ${RELAY_BOUND_MS} ms`)
  } catch (err) {
    await logLine($, 'supervision', `reopen: ${messageOf(err)}`)
  }
}

// The session's repository, read once it answers and kept in the module's cache (`ownRepo`), not at every
// measure or turn start. A read that did not answer is no repository, and the next read asks again.
type OwnRepo = { read: Promise<string | null | undefined> | null }
async function originOf($: Held, ownRepo: OwnRepo): Promise<string | null> {
  const origin = await withDeadline((async () => {
    const repo = await (ownRepo.read ??= repoRead($))
    if (repo === undefined) ownRepo.read = null
    return repo ?? null
  })(), await sideReadBoundMs($))
  return isDegradedPass(origin) ? null : origin
}

// A session's first turn starts with no row of its own in the store (the measure writes it at the
// turn's end): its row is written here, once, from the same identity read. A row already there is
// left to the measure, so a turn start costs no walk after the first.
async function turnStartRow($: Held, ownRepo: OwnRepo): Promise<void> {
  const sessionId = await $.session.id()
  const existing = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  if (existing !== null) return
  await writeOwnRow($, sessionId, currentReading(), await originOf($, ownRepo))
  await refreshDeck($)
}

// A session's start with no prompt (a `--resume`) takes no turn, so turnStartRow never runs and the pane lists no session
// until its first turn. Its row is written at the start: none yet, or the predecessor's (the pid of the process it was
// measured in is no longer this one's, and the pane's next read would sweep it). A row of this very process, a reload in
// the middle of a turn, keeps its figures and its age.
async function startRow($: Held): Promise<void> {
  const sessionId = await $.session.id()
  const existing = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  if (existing !== null) {
    const walked = await walkWithinBound($, sessionId)
    if (!existing.pid || !walked.pid || String(existing.pid) === String(walked.pid)) return
  }
  await writeOwnRow($, sessionId, currentReading(), await originOf($, { read: null }))
  await refreshDeck($)
}

// What a coordinator's « Sessions » is drawn from.
type SessionsRead = {
  blocks: PaneRow[]; fleet: Map<string, string>; owners: Map<string, string>; none: string; prose: { head: string; text: string }[]
  asked: Asked[]; pending: number; failed: { entry: RoundEntry; reason: string }[]; delivering: Asked[]; still: Map<string, string[]>; folds: Map<string, Fold>
  away: Map<string, ViewHome>
}

// The pane as the module remembers it: what it was opened to list, and its clock, started by
// the open and cancelled by any close. A coordinator's pane also keeps the questions whose
// « other answer » was pressed (their ids: the hint is drawn under them), the questions whose
// answer is in flight, so a second press on one does nothing, and
// the entry whose « Other answer » was picked, its text field drawn until the ring leaves it.
export type PaneMemory = {
  opened: { role: 'coordinator' | 'orchestrator'; tty: string | null; name: string; pid: string | null } | null
  ticker: { cancel(): void } | null
  other: Set<string>
  writing: string | null
  answering: Set<string>
  // The tab last drawn.
  tab?: TabId
  // The entry whose recommended choice was last asked the focus: once per entry and per showing of its tab, never at a redraw.
  focusedFor?: string | null
  // The tab just shown, until its first draw, which brings the ring to its name, unless its picker took it.
  turned?: TabId | null
  // The draws started: a tab whose reading is slow has several at once.
  draws?: number
  // The tab and window last drawn, the window's place apart; the last reading of « Sessions » in them.
  window?: { shape: string } | undefined
  // When the window of the module's own last moved, or a height was told: the draws shortly after change the layout alone.
  movedAt?: number | undefined
  reading?: { at: number; read: SessionsRead } | undefined
  // The element the ring last landed on.
  ring?: string | undefined
  // The clock's ticks since the pane was last drawn, and the round directory's mtime that draw
  // read: the clock redraws when the first reaches PANE_REFRESH_MS or the second moves.
  ticksSinceDraw?: number
  roundSeen?: number | null
  // The role's pane put as it was left, once per module life (restorePane).
  restored?: boolean
  // The fleet gaps logged in this pane's life, each once (fleetOf).
  gaps?: Set<string>
}

function freshPane(): PaneMemory {
  return { opened: null, ticker: null, other: new Set(), writing: null, answering: new Set() }
}

// The pane opened, by his word or to put it as its role left it: the role it lists, its title, its
// clock, the role's state and, for a coordinator's, its record.
async function openPane($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, pane: PaneMemory, role: 'coordinator' | 'orchestrator', tty: string | null, pid: string | null, name: string): Promise<UiOpenResult | undefined> {
  pane.opened = { role, tty, name, pid }
  await keepPaneState($, name, true)
  const placed = await putPane($, role)
  startTicker($, pane)
  if (role === 'coordinator') {
    if (await pickerDrawn($)) await keepPaneRecord($, pid, tty, 'the pane opened')
    else await recordPaneClosed($).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`))
  }
  return placed
}

// The pane put there, one already shown kept as it is. Opened, it asks for the keys, which the host
// grants only over an empty prompt, never taking text the operator is typing, on the tab to read
// first: Questions when a question waits to be answered in it, so its picker answers at once, and in
// a session with no first tab; the first otherwise.
async function putPane($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, role: 'coordinator' | 'orchestrator' | null): Promise<UiOpenResult | undefined> {
  if (await keepOnePane($)) return undefined
  const asks = role === null || (role === 'coordinator' && (await readWaiting($)).entries.some(entry => entry.answerable))
  stopTabs()
  return $.ui.open({ id: PANE_ID, title: paneTitle(asks ? ASKED_PANE : PANE_ID), focus: true })
}

// A pane the host shows already, opened by no call of this one: the module takes it as its own, so
// that it draws its role's list on its clock, and writes its record when the one there is dead.
async function takeShownPane($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, pane: PaneMemory, role: 'coordinator' | 'orchestrator', tty: string | null, pid: string | null, name: string): Promise<void> {
  pane.opened = { role, tty, name, pid }
  await keepPaneState($, name, true)
  await putPane($, role)
  if (!pane.ticker) startTicker($, pane)
  $.ui.invalidate('ui.render')
  if (role !== 'coordinator') return
  if (!(await pickerDrawn($))) await recordPaneClosed($).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`))
  else if ((await paneRecordState($)) === 'dead') await keepPaneRecord($, pid, tty, 'the pane shown had no live record')
}

function startTicker($: Host<'clock' | 'env' | 'fs' | 'ui'>, pane: PaneMemory): void {
  // No round read yet: an absent round is no move, and a draw that throws before reading it
  // leaves nothing that moves at every tick.
  pane.roundSeen = null
  pane.ticker?.cancel()
  pane.ticker = $.clock.every(PANE_ROUND_POLL_MS, () => paneTick($, pane))
}

// One tick of the pane's clock: a pane never drawn, or drawn PANE_REFRESH_MS ago, is redrawn;
// a coordinator's is also redrawn when its round's directory moved since the last draw, the move
// recorded at once, so a draw that fails is retried once per move, never at every tick.
function paneTick($: Host<'env' | 'fs' | 'ui'>, pane: PaneMemory): void {
  if (pane.ticksSinceDraw === undefined || ++pane.ticksSinceDraw * PANE_ROUND_POLL_MS >= PANE_REFRESH_MS) {
    $.ui.invalidate('ui.render')
    return
  }
  if (pane.opened?.role !== 'coordinator') return
  roundMtime($).then(mtime => {
    if (mtime === pane.roundSeen) return
    pane.roundSeen = mtime
    drawFresh($, pane)
  })
}

// A draw asked by a press or by a change of the data shows what changed: the quiet after a move of the module's own window
// (OWN_MOVE_QUIET_MS) is for the move's draws alone, not for these.
function drawFresh($: Host<'ui'>, pane: PaneMemory): void {
  pane.movedAt = undefined
  $.ui.invalidate('ui.render')
}

// « open here »: the view of a remote orchestrator opened on this Mac, what came of it said, the pane drawn again. The
// press does not wait for it: a check over ssh and an opening take longer than a handler may.
function openHere($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'ui'>, pane: PaneMemory, row: ViewHome): void {
  void openView($, row, views)
    .catch((err: unknown) => `the view of ${row.name} could not be opened: ${messageOf(err)}`)
    .then(async said => {
      await $.ui.toast(said)
      drawFresh($, pane)
    })
    .catch((err: unknown) => logLine($, 'views', messageOf(err)))
}

// The round directory's mtime, or null when it cannot be read (never written, or gone).
async function roundMtime($: Host<'env' | 'fs'>): Promise<number | null> {
  try {
    const stat = await $.fs.stat(`${await dataDir($)}/${ROUND_DIR}`)
    return typeof stat?.mtimeMs === 'number' ? stat.mtimeMs : null
  } catch {
    return null
  }
}

// The pane open at the host, and its close by the command or the tool: the clock stops and a
// coordinator's record goes with it.
async function paneShown($: Host<'ui'>): Promise<boolean> {
  return (await ownPane($)) !== undefined
}

// The one rule of a coordinator's record: it holds the round's questions back from the tab while, and
// only while, the pane with their picker is drawn, whichever of its tabs is shown: the bar counts them.
async function pickerDrawn($: Host<'ui'>): Promise<boolean> {
  const there = await ownPane($)
  return there !== undefined && there.isPlaced !== false
}

// The clocks of the tabs' contents and of the bar's counts, stopped with the pane.
function stopTabs(): void {
  stopThread(true)
  stopRequests(true)
  stopCounts()
  cardsWindow.reset()
  sessionsWindow.reset()
  questionsWindow.reset()
}

// The coordinator's « Sessions » and « Questions », read from their top.
const sessionsWindow = ownWindow('sessions', 'top')
const questionsWindow = ownWindow('questions', 'top')

// The window the module keeps over a tab (window.ts); an orchestrator's « Workers » is the host's to scroll.
const keptWindow = (tab: TabId | undefined, isCoordinator: boolean) =>
  tab === 'op-questions' ? threadWindow
    : tab === 'requests' ? requestsWindow
      : tab === FOR_YOU_PANE ? cardsWindow
        : tab === ASKED_PANE ? (isCoordinator ? questionsWindow : cardsWindow)
          : tab === PANE_ID && isCoordinator ? sessionsWindow
            : undefined

// That of the tab shown, once drawn in it.
function shownWindow(pane: PaneMemory) {
  const own = keptWindow(pane.tab, pane.opened?.role === 'coordinator')
  return own?.isOn() ? own : undefined
}

// A line of the host's debug log, stamped, so that a press lost can be set beside the draws around it.
function trace($: Host<'ui'>, at: number, said: string): void {
  try {
    $.ui.log(`orchestrator ${new Date(at).toISOString()} ${said}`, { to: 'debug' })
  } catch { /* the trace never takes the press or the draw with it */ }
}

// The ring on the shown tab's name: a click leaves it on another's, which the host draws lit. Asked at the press and once
// the tab is drawn, the host keeping the ring by its rank among elements that changed.
async function ringTab($: Host<'ui'>, id: string, tab: TabId): Promise<void> {
  await Promise.resolve($.ui.focus({ requestId: id, key: `tab:${tab}` })).catch(() => undefined)
}

// The host's `start`, which the shared type does not name.
async function toTop($: Host<'ui'>, id: string): Promise<void> {
  await $.ui.scroll({ to: 'start' as 'end', in: id })
}

// Another tab shown: the pane's title names it, the one before stops its clock, and the window goes
// to its top, then to the picker or to the thread's end as the tab's own draw asks. Nothing is
// submitted to the session.
async function showTab($: Host<'ui'>, pane: PaneMemory, id: string, tab: TabId): Promise<void> {
  if (tab === pane.tab) return
  stopThread(false)
  stopRequests(false)
  cardsWindow.reset()
  sessionsWindow.reset()
  questionsWindow.reset()
  pane.focusedFor = null
  pane.ring = `tab:${tab}`
  await ringTab($, id, tab)
  await $.ui.open({ id, title: paneTitle(tab) })
  await toTop($, id)
  pane.turned = tab
  $.ui.invalidate('ui.render')
}

async function closePanes($: Host<'ui'>): Promise<void> {
  stopTabs()
  for (const pane of await $.ui.panes()) if (PANE_IDS.includes(pane.id)) await $.ui.close({ id: pane.id })
}

async function closeShown($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, pane: PaneMemory, name: string): Promise<void> {
  pane.ticker?.cancel()
  pane.ticker = null
  await keepPaneState($, name, false)
  await closePanes($)
  await recordPaneClosed($).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`))
}

// Whether a role's pane is open is the role's, not the session's: `<state>/pane-open-<name>`, the
// name without its reference, which a successor carries, is there while the pane is open and gone
// once he closed it. The host's panes end with the session that drew them; this file is what lets
// the successor's first turn put the pane as it was (restorePane). Only his word writes it — the
// command, the tool, his ✕ — never the close the host makes when a session ends.
function paneStatePath(state: string, name: string): string {
  return `${state}/pane-open-${orchForm(name).replace(/[^A-Za-z0-9._-]/g, '_')}`
}

async function keepPaneState($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>, name: string, open: boolean): Promise<void> {
  const path = paneStatePath(await dataDir($), name)
  try {
    if (open) await writeAtomic($, path, 'open\n')
    else {
      const done = await $.process.run(removeArgv(path), { timeoutMs: 5000, cwd: CHILD_CWD })
      if (done.exitCode !== 0) throw new Error(`${path} was not removed`)
    }
  } catch (err) {
    await logLine($, 'supervision', `pane: the pane's state could not be kept: ${messageOf(err)}`)
  }
}

// The pane put as its role left it, once, at the start of a session whose role has one, else at its
// first turn start that reads its name: when
// the state says open, opened where the host shows no pane, taken as the module's own where it
// shows one (a module started over). A session that is neither coordinator nor orchestrator, and
// a role whose pane he closed, are left as they are.
async function restorePane($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, pane: PaneMemory): Promise<void> {
  if (pane.restored) return
  const { tty, name, pid } = await walkWithinBound($, await $.session.id())
  // A walk that did not answer is tried again at the next turn's start.
  if (name === null) return
  pane.restored = true
  const role = roleOf(name)
  const shown = await paneShown($)
  if (role !== 'coordinator' && role !== 'orchestrator') {
    // The tabs of a release before become the one pane, drawn again by this module.
    if (shown) {
      await keepOnePane($)
      $.ui.invalidate('ui.render')
    }
    return
  }
  if (shown) await takeShownPane($, pane, role, tty, pid, name)
  else if (await $.fs.exists(paneStatePath(await dataDir($), name))) await openPane($, pane, role, tty, pid, name)
}

// The coordinator's pane as `coordinator.sh round` reads it, `<state>/pane.json`: the session
// whose pane is open, its host pid and the tty of its tab, the script holding the pane open while
// that pid still runs a session on that tty. Without it every question is due in the tab at once,
// there being no pane to answer it in.
export type PaneRecord = { session: string; pid: string; tty?: string | null; at: string }

async function panePath($: Host<'env'>): Promise<string> {
  return `${await dataDir($)}/pane.json`
}

// A record that could not be written is said, and holds up nothing else.
async function keepPaneRecord($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, pid: string | null, tty: string | null, why: string): Promise<void> {
  await recordPaneOpen($, pid, tty, why).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`))
}

// A pane whose pid is unknown is not recorded: a record naming none is no pane to the script.
async function recordPaneOpen($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, pid: string | null, tty: string | null, why: string): Promise<void> {
  if (!pid) {
    await logLine($, 'supervision', 'pane: no host pid read for this session; the pane is not recorded open')
    return
  }
  const record: PaneRecord = { session: await $.session.id(), pid, ...(tty ? { tty } : {}), at: new Date().toISOString() }
  await writeAtomic($, await panePath($), JSON.stringify(record) + '\n')
  await logLine($, 'supervision', `pane: recorded open, pid ${pid}${tty ? ` on ${tty}` : ''}: ${why}`)
}

// The record of this session's pane, when it is this session's: another coordinator's is left.
async function readPaneRecord($: Host<'env' | 'fs' | 'session'>): Promise<PaneRecord | null> {
  try {
    const read: unknown = JSON.parse(String(await $.fs.read(await panePath($))))
    if (!isRecord(read) || !isText(read['session']) || !isText(read['pid']) || !isText(read['at']) || !isTextOrNull(read['tty'] ?? null)) return null
    const tty = read['tty']
    const record: PaneRecord = { session: read['session'], pid: read['pid'], at: read['at'], ...(isTextOrNull(tty) ? { tty } : {}) }
    return record.session === await $.session.id() ? record : null
  } catch {
    return null
  }
}

async function recordPaneClosed($: Host<'env' | 'fs' | 'plugin' | 'process' | 'session'>): Promise<void> {
  if (!(await readPaneRecord($))) return
  const done = await $.process.run(['rm', '-f', await panePath($)], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
  if (!done || done.exitCode !== 0) await logLine($, 'supervision', `pane: the record ${await panePath($)} could not be removed`)
  else await logLine($, 'supervision', 'pane: the record removed with this session\'s pane')
}

// The pane record's process, whichever session wrote it: `live`, its pid still runs a session;
// `dead`, a record absent, unreadable or naming no pid, which asks no listing, or one whose pid
// the machine's listing does not hold, or holds as exiting or a zombie, or on another tty than the
// record's (a host whose tab was closed stays listed for days under the terminal's session-keeping
// daemon: runsLive's rule); `unknown`, the listing failed. Only a `dead` record is written over.
async function paneRecordState($: Host<'env' | 'fs' | 'process'>): Promise<'live' | 'dead' | 'unknown'> {
  let pid: string
  let tty: string | null = null
  try {
    const record: unknown = JSON.parse(String(await $.fs.read(await panePath($))))
    pid = String(isRecord(record) ? record['pid'] ?? '' : '')
    if (isRecord(record) && isText(record['tty'])) tty = record['tty']
  } catch {
    return 'dead'
  }
  const argv = livePidsArgv([pid])
  if (!argv) return 'dead'
  const alive = livePids(await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null))
  if (alive === null) return 'unknown'
  return runsLive(alive, pid, tty) ? 'live' : 'dead'
}

// The coordinator's pane as `coordinator.sh round` judges it (its paneOpen): a live record alone.
// A listing that failed is no pane, as the script's own ps failing is.
async function paneIsOpen($: Host<'env' | 'fs' | 'process'>): Promise<boolean> {
  return (await paneRecordState($)) === 'live'
}

// Whether a coordinator is live on this machine, from coordinator.sh's record (<state>/coordinator.json):
// one that names a coordinator whose process still runs a session on its recorded tty (runsLive).
// What cannot be told is live, since a coordinator read as gone loses its questions to another
// session: a record that exists and cannot be read, one naming no pid, a listing that failed.
// No record, or an empty one, is none.
export async function coordinatorRuns($: Host<'env' | 'fs' | 'process'>): Promise<boolean> {
  const path = `${await stateDir($)}/coordinator.json`
  let text: string
  try {
    text = String(await $.fs.read(path))
  } catch {
    return await $.fs.exists(path).catch(() => true)
  }
  if (!coordinatorOf(text)) return false
  // coordinatorOf parsed this text: it is an object, or its name would be none.
  const record = JSON.parse(text) as Record<string, unknown>
  const pid = String(record['pid'] ?? '')
  const tty = isText(record['tty']) ? record['tty'] : null
  const argv = livePidsArgv([pid])
  if (!argv) return true
  const alive = livePids(await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null))
  return alive === null || runsLive(alive, pid, tty)
}

// Whether this machine's coordinator reads the store itself, so that nothing is left for a pull from another machine and
// no inbox is read: a record naming a coordinator whose process runs (coordinatorRuns). A record left by a coordinator
// whose process ended (a reboot) is none: its orchestrators' rows and answers would wait for nobody. A record that cannot
// be read is none too: a row left or an inbox read for nobody costs nothing.
export async function coordinatorReadsHere($: Host<'env' | 'fs' | 'process'>): Promise<boolean> {
  const text = String(await $.fs.read(`${await stateDir($)}/coordinator.json`).catch(() => ''))
  return coordinatorOf(text) !== null && await coordinatorRuns($)
}

// The record follows the pane this host shows, both ways. A coordinator's pane the module draws,
// with its record gone, or naming another session whose process is known to run no more, is
// recorded again: there is one record for the machine, and a second session of the role (two
// successors started together) writes over it and removes it as its own when it ends. Another
// session's is left while its process runs, or while the listing cannot say.
//
// A record that says open while this host draws no tab with the picker (pickerDrawn) is removed: the
// pane went with no close of the module's (the host's own, a tab or a session gone, a clear that gave
// the session another id), and a record left behind held every question back from the tab for as long
// as the host process lived. Only the record this session or this host wrote is judged, another live
// coordinator's is its own; a host that cannot say which panes it shows leaves the record, said in
// the log. Read at each wake, each turn and each start, so that `coordinator.sh round` never reads
// a pane that is not there.
async function reconcilePaneRecord($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui'>): Promise<void> {
  let record: unknown = null
  let text = ''
  try {
    text = String(await $.fs.read(await panePath($)))
    record = JSON.parse(text)
  } catch {
    // No record, or one that cannot be read: it names no pane.
  }
  const drawn = shownPane.opened?.role === 'coordinator' ? shownPane.opened : null
  if (!isRecord(record) && !drawn) return
  try {
    if (await pickerDrawn($)) {
      // A pane whose pid was not read at its open was said then: nothing to record it with.
      if (drawn?.pid && (!isRecord(record) || (record['session'] !== await $.session.id() && (await paneRecordState($)) === 'dead'))) {
        await keepPaneRecord($, drawn.pid, drawn.tty, 'the pane shown had no live record')
      }
      return
    }
    if (!isRecord(record)) return
    const pid = String(record['pid'] ?? '')
    const mine = record['session'] === await $.session.id()
    const self = mine || pid === '' ? null : await recordedCoordinator($)
    const own = mine || (typeof self === 'object' && self !== null && String(self.pid ?? '') === pid)
    if (!own) return
    // An open that finished while this ran wrote a new record: it is the pane's, not removed.
    if (String(await $.fs.read(await panePath($)).catch(() => '')) !== text) return
    const done = await $.process.run(['rm', '-f', await panePath($)], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
    if (!done || done.exitCode !== 0) await logLine($, 'supervision', `pane: the record ${await panePath($)} could not be removed`)
    else await logLine($, 'supervision', 'pane: the record said open while the host shows no pane; removed')
  } catch (err) {
    await logLine($, 'supervision', `pane: the record could not be checked: ${messageOf(err)}`)
  }
}

// The entries the coordinator was woken for, `<state>/round-woken.json`, a JSON list of ids: in
// the state directory, not the host's state of one session, so that neither a reload of the
// module nor a successor coordinator wakes twice for one entry. A file absent or unreadable is
// none woken for.
async function wokenPath($: Host<'env'>): Promise<string> {
  return `${await dataDir($)}/round-woken.json`
}

async function readWoken($: Host<'env' | 'fs'>): Promise<string[]> {
  return readIds($, await wokenPath($))
}

export async function readIds($: Host<'fs'>, path: string): Promise<string[]> {
  try {
    const ids: unknown = JSON.parse(String(await $.fs.read(path)))
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

// Ids added to a list file under its lock, the list read again first: two coordinators at a
// succession write the same lists, and a list written from an older read lost the other's ids.
// Only the ids `keep` holds stay (the round's present entries), so the list never outgrows it.
async function addIds($: Host<'clock' | 'fs' | 'process'>, path: string, ids: readonly string[], keep: (id: string) => boolean): Promise<void> {
  const io = storeIo($)
  await withLockOver(io, path, async () => {
    let listed: string[] = []
    try {
      const read: unknown = JSON.parse((await io.read(path)) ?? '[]')
      if (Array.isArray(read)) listed = read.filter((id): id is string => typeof id === 'string')
    } catch { /* a list that does not parse is none */ }
    const next = [...new Set([...listed.filter(keep), ...ids])]
    await writeAtomicOver(io, path, JSON.stringify(next) + '\n')
  })
}

// An entry entered again under the id of one that was settled, forgotten as shown: the marks of the
// coordinator's lists were the earlier entry's, and would close the new one as told when withdrawn.
async function forgetShown($: Host<'clock' | 'env' | 'fs' | 'process'>, id: string): Promise<void> {
  const state = await dataDir($)
  for (const path of [await wokenPath($), `${state}/round-listed.json`]) {
    if ((await readIds($, path)).includes(id)) await addIds($, path, [], kept => kept !== id)
  }
}

// An entry the coordinator was shown: one its `coordinator.sh round` printed open
// (`<state>/round-listed.json`, the script's own record) or one the module woke it for. Read by
// the files, never by its model's memory: a question it presented and then saw settled
// elsewhere was asked a second time (the operator's report of 2026-10-25).
async function shownToCoordinator($: Host<'env' | 'fs'>, id: string): Promise<boolean> {
  return (await readWoken($)).includes(id) || (await readIds($, `${await dataDir($)}/round-listed.json`)).includes(id)
}

// The reason an entry withdrawn by the operator's prompt in its sender's own tab records.
const TAB_ANSWER = "answered in the sender's own tab"

// An entry settled in the pane or at its sender's turn end, closed by the module itself when the
// coordinator on this machine was shown it: the answer it was closed with.
export type Settled = { entry: RoundEntry; answer: RoundAnswer }

// The notice that an entry the coordinator was shown is settled and already closed: where and
// how, worded by the answer it was closed with. One line, no command to run, no operator text.
export function settledText(entry: RoundEntry, answer: RoundAnswer): string {
  const reason = answer.text.replace(/^withdrawn: /, '')
  const [where, how] = answer.tab !== undefined ? [`in ${answer.tab}'s tab`, 'answered there']
    : answer.by === 'pane' ? ['in the pane', `answered at ${answer.at}`]
    : answer.by === 'tab' || reason === TAB_ANSWER ? [`in ${entry.from}'s tab`, answer.typed ? `answered there: "${answer.typed.replace(/\s*\n\s*/g, ' ')}"` : 'answered there']
    : reason.startsWith('superseded by ') ? ['superseded', `by ${reason.slice('superseded by '.length)}, present that one`]
    : reason === SESSION_ENDED ? ['', 'session ended']
    : ['', reason.replace(/\s*\n\s*/g, ' ').trim() || 'withdrawn by its sender']
  return `[module] Settled${where ? ` ${where}` : ''}: ${entry.from}'s question since ${entry.since} (entry ${entry.id}) — ${how}. `
    + 'Already closed: drop it, never ask or relay it again, present the next.'
}

// Whether the entry is closed by the module when settled: the coordinator on this machine was
// shown it. A coordinator elsewhere never reads this round.
export async function closesItself($: Host<'env' | 'fs'>, id: string): Promise<boolean> {
  return !!(await coordinatorAddress($))?.local && await shownToCoordinator($, id)
}

// Whether the coordinator on this machine is the session the module runs in: the address is its
// session id, else the process its record names is, in the host's registry, this session.
async function coordinatorIsSelf($: Host<'env' | 'fs'>, to: CoordinatorTo, own: string): Promise<boolean> {
  if (typeof to !== 'string') return to.sessionId === own
  try {
    const record: unknown = JSON.parse(String(await $.fs.read(`${await stateDir($)}/coordinator.json`)))
    const pid = isRecord(record) ? String(record['pid'] ?? '') : ''
    if (!/^\d+$/.test(pid)) return false
    return registryRecord(String(await $.fs.read(`${await configDir($)}/sessions/${pid}.json`)))?.sessionId === own
  } catch {
    return false
  }
}

// A settled notice to this very session, which the host refuses as a message: submitted to it, as
// the pane's answers are. Not awaited: the host takes a prompt once the session is idle, and this
// may run in a hook of a turn. A prompt dropped or refused is one log line.
function submitSettledNotice($: Host<'env' | 'fs' | 'plugin' | 'process' | 'prompt'>, id: string, text: string): void {
  void (async () => $.prompt.submit({ text }))()
    .then(taken => taken && typeof taken === 'object' && 'drop' in taken && taken.drop ? `the host dropped it: ${String(taken.drop)}` : null,
      (err: unknown) => messageOf(err))
    .then(failed => failed === null ? undefined : logLine($, 'supervision', `round: the settled notice of ${id} was not submitted to this session: ${failed}`))
    .catch(() => undefined)
}

// The settled entries told to the coordinator on this machine, one message each, while time is
// left before `until`: a notice that does not fit, is refused or throws is one log line.
export async function tellSettled($: Host<'env' | 'fs' | 'plugin' | 'process' | 'prompt' | 'session'>, settled: readonly Settled[], until = Infinity): Promise<void> {
  if (settled.length === 0) return
  let to: CoordinatorTo
  let name: string
  let own: string
  let isSelf: boolean
  try {
    const coordinator = await coordinatorAddress($)
    if (!coordinator?.local) return
    to = coordinator.to
    name = coordinator.name
    own = await $.session.id()
    isSelf = await coordinatorIsSelf($, to, own)
  } catch (err) {
    await logLine($, 'supervision', `round: ${messageOf(err)}`)
    return
  }
  const asker = isSelf ? own : typeof to === 'string' ? null : to.sessionId
  for (const { entry, answer } of settled) {
    // A question the coordinator asked itself: its answer reaches it as the asker, never as a notice.
    if (entry.session === asker || entry.from === name) continue
    if (isSelf) {
      submitSettledNotice($, entry.id, settledText(entry, answer))
      continue
    }
    try {
      // No bound given, the caller's own deadline holds the sends.
      const left = until - Date.now()
      const send = () => sendTo($, to, settledText(entry, answer))
      const sent = left === Infinity ? await send() : left > 0 ? await withDeadline(send(), left) : null
      if (!sent || isDegradedPass(sent)) await logLine($, 'supervision', `round: no time left to tell ${addressLabel(to)} that ${entry.id} is settled`)
      else if (!sent.isDelivered) await logLine($, 'supervision', `round: the settled notice of ${entry.id} was not delivered to ${addressLabel(to)}: ${sent.reason ?? 'no answer'}`)
    } catch (err) {
      await logLine($, 'supervision', `round: ${messageOf(err)}`)
    }
  }
}

// The round's reading, ROUND_WAKE_MS from now, one chain at a time: `timer` is the one armed, and
// an arm while it is pending arms nothing; `generation` moves when the session ends, so a reading
// already running then arms no next one. `told` once a start or a turn end read this session as
// the recorded coordinator: until then each reading asks it again, and reads the round only once
// it is (wakeTick).
export type WakeMemory = { timer: { cancel(): void } | null; generation: number; told: boolean }

// The reading armed for this session as a start or a turn end read it: none for a session told it
// is no coordinator, the one that asks for a session not told yet.
function armFor($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'prompt' | 'session' | 'ui'>, wake: WakeMemory, self: CoordinatorSelf): void {
  if (self === 'none') return
  if (self !== 'untold') wake.told = true
  armWake($, wake)
}

function armWake($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'prompt' | 'session' | 'ui'>, wake: WakeMemory): void {
  if (wake.timer) return
  const generation = wake.generation
  // A host whose clock answers no timer leaves one that cancels nothing: the reading still runs once.
  let timer: Timer = { cancel: () => undefined }
  const armed = $.clock.after(ROUND_WAKE_MS, () => wakeTick($, wake, timer, generation))
  const cancel = isRecord(armed) ? armed['cancel'] : undefined
  if (typeof cancel === 'function') timer = { cancel: () => { Reflect.apply(cancel, armed, []) } }
  wake.timer = timer
}

function stopWake(wake: WakeMemory): void {
  wake.generation++
  wake.timer?.cancel()
  wake.timer = null
  wake.told = false
}

// One reading: the questions just due, the answers to send again to another machine, the remote
// rounds read over ssh (remote-pull.ts), then the remote views. A failure of any is one log line,
// and the next reading still comes. A timer no longer the one armed reads nothing. A session not
// told yet is asked first, bounded as a start asks it: one told no coordinator ends the chain, one
// still untold reads nothing and is asked again at the next reading, and one that ended while it
// was asked reads nothing.
async function wakeTick($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'prompt' | 'session' | 'ui'>, wake: WakeMemory, timer: unknown, generation: number): Promise<void> {
  if (wake.timer !== timer) return
  wake.timer = null
  if (!wake.told) {
    let self: CoordinatorSelf = 'untold'
    try {
      const asked = await withDeadline(recordedCoordinator($), RELAY_BOUND_MS)
      if (!isDegradedPass(asked)) self = asked
    } catch (err) {
      await logLine($, 'supervision', `round wake: ${messageOf(err)}`)
    }
    if (wake.generation !== generation || self === 'none') return
    if (self === 'untold') {
      armWake($, wake)
      return
    }
    wake.told = true
  }
  try {
    await wakeForDue($)
  } catch (err) {
    await logLine($, 'supervision', `round wake: ${messageOf(err)}`)
  }
  try {
    await resendReplies($)
  } catch (err) {
    await logLine($, 'supervision', `round resend: ${messageOf(err)}`)
  }
  // The questions of the orchestrators on another machine, read over ssh whatever account they run on,
  // bounded: an unreachable machine holds no wake.
  try {
    const pulled = await withDeadline(signal => pullRemoteAsked($, Date.now(), signal), PULL_BOUND_MS)
    if (isDegradedPass(pulled)) await logLine($, 'supervision', `round pull: did not finish within ${PULL_BOUND_MS} ms`)
  } catch (err) {
    await logLine($, 'supervision', `round pull: ${messageOf(err)}`)
  }
  try {
    await syncViews($, await readRemoteRows($), views, { discover: true, listHomes: true })
  } catch (err) {
    await logLine($, 'views', messageOf(err))
  }
  if (wake.generation === generation) armWake($, wake)
}

// The host's clock, read through $ so a render's duration is the host's measure; a $ that carries
// no clock reading (an older host) reads the process's own.
async function clockNow($: Host<'clock'>): Promise<number> {
  try {
    const now = Number(await $.clock.now())
    return Number.isFinite(now) ? now : Date.now()
  } catch {
    return Date.now()
  }
}

// The open entries moved to a successor at a succession (`movedFrom`) whose session has no row yet
// but that the host runs: its registry (`<config>/sessions/<pid>.json`) names the session, and
// that pid is live in the read's process table. A successor's first row is written at its first
// measure, minutes after the move (2026-11-04: 3 min 15 s), and its questions are drawn and due
// meanwhile. A move whose successor's session was not resolved names none: then a record of the
// successor's name, other than its predecessor's, stands for it. A process table that could not be
// read judges no record dead, as the store's read keeps its rows. One moved by name alone that no
// live record takes is closed (closeUnhosted). The answer is the entries' ids.
async function hostedSuccessors($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, entries: readonly RoundEntry[], rows: Record<string, SessionRow>, alive: StoreRead['alive'], asked: ReadonlySet<string> = new Set()): Promise<Set<string>> {
  // Open, or answered while its asker was away and the send by name refused: both wait for the session of that name.
  const wanted = entries.filter(entry => (entry.status === 'open' || (entry.status === 'answered' && entry.session === '' && entry.delivery?.state === 'failed')) && entry.movedFrom && !entry.origin && !(entry.session !== '' && sessionKey(entry.session) in rows))
  if (wanted.length === 0) return new Set()
  // A question asked with `ask` moved by name alone takes the session of the record that hosts it.
  const named = new Map<string, string>()
  const { hosted, sessionOf, pausedAt, listed } = await hostsOf($, wanted, alive, asked)
  for (const entry of wanted) {
    const session = sessionOf.get(entry.id)
    if (entry.session === '' && hosted.has(entry.id) && session !== undefined) named.set(entry.id, session)
  }
  try {
    await nameMovedAsked($, named)
    await deliverHeldAnswers($, named)
  } catch (err) {
    await logLine($, 'supervision', `round: ${messageOf(err)}`)
  }
  if (listed !== null) {
    // Left open meanwhile: a session asked to pause, until the coordinator records it sleeping
    // (PAUSE_HOLD_MS) and for as long as that record lists it, or one of its auditors, by name.
    const sleeping = await sleepingNames($)
    const waiting = (entry: RoundEntry) => sleeping.has(withoutReference(entry.from)) || Date.now() - (pausedAt.get(entry.movedFrom ?? '') ?? -Infinity) < PAUSE_HOLD_MS
    await closeUnhosted($, wanted.filter(entry => entry.status === 'open' && entry.session === '' && !hosted.has(entry.id) && !waiting(entry)), asked)
  }
  return hosted
}

// The reading half of hostedSuccessors, which writes nothing: which of `wanted`, entries moved to a successor, a record the
// host runs takes (`hosted`), the session that record names for each of `asked`, and the pauses and records read.
export async function hostsOf($: Host<'env' | 'fs' | 'process'>, wanted: readonly RoundEntry[], alive: StoreRead['alive'], asked: ReadonlySet<string>): Promise<{ hosted: Set<string>; sessionOf: Map<string, string>; pausedAt: Map<string, number>; listed: readonly unknown[] | null }> {
  const hosted = new Set<string>()
  const sessionOf = new Map<string, string>()
  // A paused session wakes as the session it was (the host resumes its id): its own record takes
  // what it held, which a successor's never does.
  const pausedAt = new Map<string, number>()
  for (const entry of wanted) {
    if (entry.session !== '' || !entry.movedFrom || pausedAt.has(entry.movedFrom)) continue
    const read = parseJson(String(await $.fs.read(`${await storeOf($)}/${pausedKey(entry.movedFrom)}`).catch(() => '')))
    const at = isRecord(read) ? Date.parse(String(read['at'])) : NaN
    if (Number.isFinite(at)) pausedAt.set(entry.movedFrom, at)
  }
  const takes = (entry: RoundEntry, record: RegistryRecord) => entry.session !== ''
    ? record.sessionId === entry.session
    : record.sessionId === entry.movedFrom ? pausedAt.has(entry.movedFrom) : sameName(record.name, entry.from)
  const dir = `${await configDir($)}/sessions`
  const pids = new Map<string, string[]>()
  const listed: { name: string; kind: string }[] | null = await $.fs.list(dir).catch(() => null)
  for (const file of listed ?? []) {
    if (!file || file.kind !== 'file' || !file.name.endsWith('.json')) continue
    try {
      const record = registryRecord(String(await $.fs.read(`${dir}/${file.name}`)))
      if (record === null || !/^\d+$/.test(String(record.pid ?? ''))) continue
      const ids = wanted.filter(entry => takes(entry, record)).map(entry => entry.id)
      for (const id of ids) if (asked.has(id)) sessionOf.set(id, record.sessionId)
      if (ids.length > 0) pids.set(String(record.pid), [...(pids.get(String(record.pid)) ?? []), ...ids])
    } catch { /* a record being written, or gone: not this one */ }
  }
  const argv = livePidsArgv([...pids.keys()])
  const table = alive !== undefined ? alive
    : argv === null ? new Map<string, ProcessState>()
    : livePids(await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null))
  for (const [pid, ids] of pids) if (table === null || runsLive(table, pid)) for (const id of ids) hosted.add(id)
  return { hosted, sessionOf, pausedAt, listed }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// A name without the reference the host appends to it (« Orch: belt [abc] » is « Orch: belt »).
function withoutReference(name: string): string {
  return name.replace(REFERENCED, '')
}

// The names the coordinator's sleeping record lists, orchestrators and their auditors, without their
// references. A record that cannot be read lists none: a pause held on it alone is withdrawn once
// PAUSE_HOLD_MS is past.
async function sleepingNames($: Host<'env' | 'fs'>): Promise<Set<string>> {
  const names = new Set<string>()
  const all = parseJson(String(await $.fs.read(`${await stateDir($)}/sleeping.json`).catch(() => '')))
  for (const one of Array.isArray(all) ? all : []) {
    if (!isRecord(one)) continue
    if (typeof one['name'] === 'string') names.add(withoutReference(one['name']))
    for (const auditor of Array.isArray(one['auditors']) ? one['auditors'] : []) {
      if (isRecord(auditor) && typeof auditor['name'] === 'string') names.add(withoutReference(auditor['name']))
    }
  }
  return names
}

// The entries moved to a successor by its name alone that no session of that name runs: no
// session's end, no store read and no withdrawal matches an entry naming no session, so they are
// withdrawn here, by the sender, as a gone sender's are. Judged only on a registry listed: a
// listing that failed closes nothing, and a process table that could not be read takes every
// record of that name as live.
async function closeUnhosted($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, orphans: readonly RoundEntry[], asked: ReadonlySet<string> = new Set()): Promise<void> {
  if (orphans.length === 0) return
  try {
    const ids = new Set(orphans.map(entry => entry.id))
    const why = SESSION_ENDED
    const settled = await withdrawStale($, '', why, entry => !ids.has(entry.id))
    const gone = await withdrawAskedIds($, orphans.filter(entry => asked.has(entry.id)).map(entry => entry.id), why)
    await tellSettled($, [...settled, ...await shownAsked($, gone, why)], Date.now() + RELAY_BOUND_MS)
  } catch (err) {
    await logLine($, 'supervision', `round: ${messageOf(err)}`)
  }
}

// What a session that ended, or died, with no successor left open: its entries of the relay and its
// questions asked with `ask`, each withdrawn by it. Answers those the coordinator here was shown.
async function withdrawEnded($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, sessionId: string): Promise<Settled[]> {
  const settled = await withdrawStale($, sessionId, SESSION_ENDED)
  const asked = await withdrawAsked($, sessionId, SESSION_ENDED)
  return [...settled, ...await shownAsked($, asked, SESSION_ENDED)]
}

// The questions asked with `ask` withdrawn by their asker that the coordinator here was shown,
// as the settled notices tell them: each closed by its asker, why.
async function shownAsked($: Host<'env' | 'fs'>, withdrawn: readonly Asked[], why: string): Promise<Settled[]> {
  const told: Settled[] = []
  for (const entry of withdrawn) {
    if (await closesItself($, entry.id)) told.push({ entry: askedAsEntry(entry), answer: { text: `withdrawn: ${why}`, by: 'sender', at: entry.answer?.at ?? new Date().toISOString() } })
  }
  return told
}

// The questions just due, read in the coordinator's own session: one wake submitted to it for
// those it was not woken for yet, the pane open as the script reads it. A question whose sender
// has ended has no one left to answer, as in the pane. A replica of a question asked on another
// machine is woken for with the pane closed only, urgent or not (the operator's ruling,
// 2026-12-25). The ids woken for are read again just
// before the submit, another session may have woken for some meanwhile, and recorded only once
// the host took it: a submit that fails or is dropped is tried again at the next reading. The
// ids kept are those the round still holds, so the list never outgrows it.
async function wakeForDue($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'prompt' | 'session' | 'ui'>): Promise<void> {
  await reconcilePaneRecord($)
  const store = await readStore($)
  const local = store.rows
  const round = await readRound($)
  const relayed = round.map(found => found.entry).filter(entry => entry.kind === 'done')
  // The questions asked with `ask`, due as the relay's entries are, read through them only; one
  // claimed by his prompt in its asker's tab has left the pane, and is not due until that turn's
  // end, while its id stays one the round holds.
  const asked = await readAsked($)
  const read = [...relayed, ...asked.filter(entry => !entry.claimed).map(askedAsEntry)]
  const paneOpen = await paneIsOpen($)
  const present = new Set([...read.map(entry => entry.id), ...asked.map(entry => entry.id)])
  const now = Date.now()
  const hosted = await hostedSuccessors($, read, local, store.alive, new Set(asked.map(entry => entry.id)))
  // A replica is due as the pane draws it (replicaDrawn) and with the pane closed only: open, the pane shows it and
  // he answers there. The rows measured elsewhere are read only then.
  const replicas = asked.filter(entry => entry.origin !== undefined && entry.status === 'open')
  const remote = replicas.length > 0 && !paneOpen ? await readRemoteRows($) : []
  const merged = withRemoteWorkers(withRemote(local, remote, now, REMOTE_STALE_AFTER_MS), remote)
  const drawn = new Set(replicas.filter(entry => !paneOpen && replicaDrawn(entry.sender, entry.origin!.machine, merged)).map(entry => entry.id))
  // A question the coordinator asked itself is never due to it: it holds it in its own turn already.
  const own = await $.session.id()
  const dueBeside = (woken: readonly string[]) => (entry: RoundEntry) =>
    entry.session !== own && (sessionKey(entry.session) in local || hosted.has(entry.id) || drawn.has(entry.id)) && !woken.includes(entry.id) && isDue(entry, now, paneOpen)
  if (!read.some(dueBeside(await readWoken($)))) return
  const woken = (await readWoken($)).filter(id => present.has(id))
  const due = read.filter(dueBeside(woken))
  if (due.length === 0) return
  const text = dueText(due)
  // The wake brings the session nothing new: what it declared it waits on stands through the turn it opens.
  DECLARATIONS.keepsThrough(text)
  const taken = await $.prompt.submit({ text })
  if (taken && typeof taken === 'object' && 'drop' in taken && taken.drop) {
    await logLine($, 'supervision', `round wake: the host dropped the wake: ${String(taken.drop)}`)
    return
  }
  await addIds($, await wokenPath($), due.map(entry => entry.id), id => present.has(id))
}

// The pane is never opened here: it opens on his word (the command, the tool) or as its role left
// it (restorePane, at a session's or a turn's start). What the end of a turn does for a coordinator is check the pane's record against the host (reconcilePaneRecord)
// and say what the session is to its round's wake (recordedCoordinator), which arms it.
async function atTurnEnd($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui'>): Promise<CoordinatorSelf> {
  const self = await recordedCoordinator($)
  if (typeof self === 'object') await reconcilePaneRecord($)
  return self
}

// This session to the round's wake: the recorded coordinator, with its tty and host pid; `none`,
// told it is not that coordinator; `untold`, nothing tells yet what it is, and it is asked again.
type CoordinatorSelf = { tty: string | null; pid: string | null } | 'none' | 'untold'

// This session's tty and host pid when its role reads `coordinator` while the coordinator's
// record names one. The role is the row's; a row that names neither a role nor a name is a
// measure whose own walk did not answer (session.measure), and tells nothing. A first turn can
// end before the first measure writes the row: then the name is walked, bounded, and a walk that
// does not answer is `untold`, never `none` — a coordinator idle after its takeover had no reading
// of its round until its next turn (the operator's report of 2026-11-21). A row that carries no
// pid has its pid walked the same way, its role kept.
async function recordedCoordinator($: Host<'env' | 'fs' | 'process' | 'session'>): Promise<CoordinatorSelf> {
  const sessionId = await $.session.id()
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  const told = row !== null && (row.role !== null || row.name !== null)
  let role = told ? row.role : null
  let tty = row?.tty ?? null
  let pid = row?.pid ?? null
  if (told && role !== 'coordinator') return 'none'
  if (!told || !pid) {
    const walked = await walkWithinBound($, sessionId)
    if (walked.known) {
      if (!told) role = roleOf(walked.name)
      tty = tty ?? walked.tty
      pid = walked.pid
    } else if (!told) return 'untold'
  }
  if (role !== 'coordinator') return 'none'
  if (!coordinatorOf(String(await $.fs.read(`${await stateDir($)}/coordinator.json`).catch(() => '')))) return 'none'
  return { tty, pid }
}

// The work in flight the host listed at this session's last stop (classic.Stop: its background
// tasks and scheduled wake-ups), taken by the relay of the turn's end that follows it: an agent
// that ends a turn to wait on its subagents or background work is not idle, and its orchestrator
// is not woken for it. Null when the host listed nothing at all.
let inFlightAtStop: readonly string[] | null = null

// The relay's memory of this session's turns (relayTurnEndTried): the turns started, the keys it
// delivered with the count of deliveries at each (`seq` the last), the keys being sent, and the
// turn whose end last wrote its key to the wait. A held turn end reads them to know whether its
// session moved on. A reload forgets it, with the held turn ends. `answered` and `worked` are the
// turn's: its orchestrator wrote to an agent that had delivered, and a tool other than SendMessage ran.
// The rest are turns counted: `asked` when a word of its orchestrator, or any prompt but a peer's, last came, `told` when
// another agent's did, `toolAt` when a tool last ran, `saidAt` the last turn whose end was sent. A word or a work that
// `saidAt` does not cover is still owed, however many turns ended unsent since. A reload owes: `asked` is not before it.
let relayMemory = freshRelayMemory()
function freshRelayMemory() {
  return { turns: 0, seq: 0, sent: new Map<string, number>(), sending: new Set<string>(), markedAt: 0, answered: false, worked: false, asked: 0, told: -1, toolAt: 0, saidAt: 0 }
}

// The coordinator's round reading, module memory that register and registerWake share: a reload
// starts it afresh, the host having dropped the old environment's timers with it.
let wake: WakeMemory = { timer: null, generation: 0, told: false }
// The remote views' retries, lines said and homes seen (remote-view.ts), for the module's life.
const views = newViewsMemory()

/** The remote views' memory forgotten, as at a module load. */
export function forgetViews(): void {
  views.backoff.clear()
  views.said.clear()
  views.homes.clear()
}

// The pane's memory, module memory that register and the record's reconciliation share, started
// afresh by register like the wake's.
let shownPane: PaneMemory = freshPane()

// The temporary files a writer killed between its write and its rename left (writeAtomic): the
// directories below, not every one the module writes in, are listed at a session's start, which spawns nothing, and those
// older than core's STALE_MS are removed in one process, none when there are none. The readers of
// the store and of the round sweep their own directory at each read the same way.
export const WRITTEN_DIRS = ['sessions', 'waits', 'gates', 'successors', 'woken', 'shown', REMOTE_ROWS_DIR, REMOTE_SEEN_DIR, REMOTE_SHOWN_DIR, REMOTE_SESSIONS_DIR]
export async function sweepTemporaries($: Host<'env' | 'fs' | 'process'>): Promise<string[]> {
  const store = await storeOf($)
  const state = await dataDir($)
  const now = Date.now()
  const stale: string[] = []
  // The protected root too, where the coordinator's scripts replace their records.
  for (const dir of new Set([...WRITTEN_DIRS.map(name => `${store}/${name}`), store, await stateDir($), state, `${state}/${ROUND_DIR}`])) {
    stale.push(...staleTemporaries(dir, await $.fs.list(dir).catch(() => []), now))
  }
  if (stale.length > 0) await $.process.run(removeArgv(...stale), { timeoutMs: 5000, cwd: CHILD_CWD })
  return stale
}

// The round's reading armed when the module loads — the host's session.start fires at a reload
// too — so a reload with no turn after it still wakes the coordinator. Mounted beside the
// supervision rather than in it, whose register holds no start handler. Bounded, as the first
// start is awaited.
export function registerWake(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    try {
      const swept = await withDeadline(sweepTemporaries($), RELAY_BOUND_MS)
      if (isDegradedPass(swept)) await logLine($, 'supervision', `sweep: did not finish within ${RELAY_BOUND_MS} ms`)
    } catch (err) {
      await logLine($, 'supervision', `sweep: ${messageOf(err)}`)
    }
    try {
      // A start not told in time is untold: its reading asks again.
      const self = await withDeadline(recordedCoordinator($), RELAY_BOUND_MS)
      if (isDegradedPass(self)) await logLine($, 'supervision', `round wake: did not finish within ${RELAY_BOUND_MS} ms`)
      else if (typeof self === 'object') await reconcilePaneRecord($)
      else if (self === 'untold') await logLine($, 'supervision', UNTOLD_LINE)
      armFor($, wake, isDegradedPass(self) ? 'untold' : self)
    } catch (err) {
      await logLine($, 'supervision', `round wake: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

// The timers are the module's memory: at each start, a reload's too, an orchestrator's row is left
// for the pull, and a session with a reason to read its inbox arms that timer, so a session that
// takes no turn is still heard.
export function registerRetries(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    try {
      const sessionId = await $.session.id()
      await armInboxDue($, sessionId)
      const sent = await withDeadline(leaveOwnRow($, sessionId), RELAY_BOUND_MS)
      if (isDegradedPass(sent)) await logLine($, 'supervision', `row: did not finish within ${RELAY_BOUND_MS} ms`)
    } catch (err) {
      await logLine($, 'supervision', `retries: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

// The supervision tool registered at each start, mounted beside the supervision like the wake:
// a registration, never an open. Every session gets it, the tool.call refusing those that
// supervise nothing, so a role read later than the start is never missed. A reload's start too:
// it empties the module's memory under a pane the host still shows, which is taken back at once,
// so that it is drawn with no turn after.
export function registerPaneTool(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    try {
      await $.tool.register({
        name: SUPERVISION_TOOL,
        isDeferred: false,
        description: 'Opens or closes the supervision pane, when the operator says to start, launch or open the supervision, or to end, stop or close it. Only in a coordinator or an orchestrator session.',
        inputSchema: {
          type: 'object',
          properties: { action: { type: 'string', enum: ['open', 'close'] } },
          required: ['action'],
        },
      })
    } catch (err) {
      // A start never fails on the tool: the command still opens the pane.
      await logLine($, 'supervision', `supervision tool not registered: ${messageOf(err)}`)
    }
    try {
      await $.command.register({ name: SUPERVISION_COMMAND, description: 'Open or close the supervision pane and your questions' })
      commandRefused = false
    } catch (err) {
      commandRefused = true
      await logLine($, 'supervision', `/${SUPERVISION_COMMAND} not registered: ${messageOf(err)}`)
    }
    try {
      if (await paneShown($)) {
        const taken = await withDeadline(restorePane($, shownPane), RELAY_BOUND_MS)
        if (isDegradedPass(taken)) await logLine($, 'supervision', `pane: did not finish within ${RELAY_BOUND_MS} ms`)
      }
    } catch (err) {
      await logLine($, 'supervision', `pane: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

// The window's state written at the session's start, fresh or resumed, as a turn's end would write
// it: a session that takes no turn (a `--resume` that is only re-homed) shows its state all the
// same, never an empty tab. Only a window that shows none is written: a reload (the host's
// session.start fires at one too) in the middle of a turn keeps its `busy`, and a window a pull
// request's read put at `review` or `over` keeps that. The role's pane it left open is put back too (restorePane), the
// session taking no turn. Mounted beside the supervision like the wake and the pane's tool, whose
// register holds no start handler. Bounded, as the first start is awaited; outside a home session
// nothing is written, and a failure is logged and never fails the start.
export function registerStartState(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    // A resume of the same id: the end of the process it replaces withdrew the questions it had open.
    await reopenOwnAsked($, await $.session.id())
    try {
      const shown = await withDeadline(showStartState($), RELAY_BOUND_MS)
      if (isDegradedPass(shown)) await logLine($, 'supervision', `tab-state: did not finish within ${RELAY_BOUND_MS} ms`)
    } catch (err) {
      await logLine($, 'supervision', `tab-state: ${messageOf(err)}`)
    }
    // A `--resume` with no prompt takes no turn, so no turn's start writes its own row (startRow) or puts its role's pane back:
    // the row first, so the pane drawn lists the session.
    try {
      const written = await withDeadline(startRow($), RELAY_BOUND_MS)
      if (isDegradedPass(written)) await logLine($, 'supervision', `row: did not finish within ${RELAY_BOUND_MS} ms`)
    } catch (err) {
      await logLine($, 'supervision', `row: ${messageOf(err)}`)
    }
    try {
      const restored = await withDeadline(restorePane($, shownPane), RELAY_BOUND_MS)
      if (isDegradedPass(restored)) await logLine($, 'supervision', `pane: did not finish within ${RELAY_BOUND_MS} ms`)
    } catch (err) {
      await logLine($, 'supervision', `pane: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

// A start's write, only on a window that shows no state yet: its own pane is read from the
// server's panes, the way showPrStates reads them.
async function showStartState($: Host<'env' | 'fs' | 'plugin' | 'process' | 'session'>): Promise<void> {
  const tab = await tabOf($)
  if (!tab) return
  const listed = await $.process.run(panesArgv(tab.bin, tab.target.socket), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
  if (!listed || listed.exitCode !== 0) throw new Error(`tmux exited ${listed?.exitCode ?? 'without answer'} listing the panes`)
  if (panesOf(String(listed.stdout ?? '')).some(pane => pane.pane === tab.target.pane && pane.shown !== '')) return
  await showTurnEnd($)
}

// `declarations`: the waits this session's turns declared and its successor's spawn (wait.ts), which the turn's end reads.
export function register(on: On<Held>, declarations: Declarations = DECLARATIONS): void {
  // Module memory: the role the pane was opened in, the tty its agents are read
  // from — the render lists what the open asked for — and the open pane's clock.
  // A reload forgets it: its start takes a shown pane back (registerPaneTool), else a turn's start
  // or the tool's open (takeShownPane), the pane asking to be opened again until then.
  const pane = shownPane = freshPane()
  // This session's own repository, read once it answers: its owner names the pull requests the
  // pane links. A read that did not answer is no answer, and the next render reads it again.
  const ownRepo: { read: Promise<string | null | undefined> | null } = { read: null }
  // Whether the last render went past its bound: a slow render is said once per crossing of it.
  let renderSlow = false
  const stopTicker = () => {
    pane.ticker?.cancel()
    pane.ticker = null
  }
  // The coordinator's round read for questions just due, armed by a start (registerWake) or a turn
  // end that does not find it told no coordinator.
  wake = { timer: null, generation: 0, told: false }
  relayMemory = freshRelayMemory()

  // The engine allows one no-matcher registration per event, and the gauge
  // owns session.measure's and session.end's: this domain observes the same
  // events beside it, declared by an empty matcher — a partial of e with no
  // field named, so every measure and every end reaches the store. The chain
  // still answers in registration order, which register pins (the gauge
  // first, or the row runs one measure behind).
  on('session.measure', {}, async ($, e, next) => {
    try {
      // The gauge mounted before this domain answers first in the chain, so
      // the reading is this measure's own — fresh, never one measure behind
      // (register pins the order). Without one the gauge itself failed,
      // already said in its own log: no row is written on top of figures
      // nobody has.
      const reading = currentReading()
      if (reading) {
        const sessionId = e.sessionId ?? await $.session.id()
        const walked = await writeOwnRow($, sessionId, reading, await originOf($, ownRepo))
        // The window's tab shows the gate crossed, or left.
        await showGate($, reading)
        // A successor whose pass left an agent untold goes on with it, only while that holds.
        if (walked.known && walked.tty && walked.pid && roleOf(walked.name) === 'orchestrator' && (await inheritOf($, sessionId))?.done === false) {
          const done = await withDeadline(tellInheritedAgents($, sessionId, walked.name!, walked.pid, walked.tty), RELAY_BOUND_MS)
          if (isDegradedPass(done)) await logLine($, 'supervision', `successor: workers not told within ${RELAY_BOUND_MS} ms`)
        }
        // An agent's measure past its gate: its orchestrator told once per crossing.
        if (walked.known && walked.tty && roleOf(walked.name) === 'worker') {
          const done = await withDeadline(reportGate($, sessionId, walked.name!, walked.tty, reading), RELAY_BOUND_MS)
          if (isDegradedPass(done)) await logLine($, 'supervision', `gate: did not finish within ${RELAY_BOUND_MS} ms`)
        }
      }
    } catch (err) {
      // A row that cannot be written, or a gate report that failed, never blocks the
      // measure: the next one writes it.
      await logLine($, 'supervision', messageOf(err))
    }
    // The deck follows the row just written (writeDeck): a new fill is what its keys draw.
    await refreshDeck($)
    return next(e)
  }).catch(async ($, e, next) => {
    // The registered net the plan's every-handler rule asks validate to see:
    // the measure is let through, the state dir says why, and next is
    // replay-safe in a catch, called or not.
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A session that sends « takeover confirmed » itself is the successor taking a predecessor's place:
  // the agents of the chain it was handed are told who their orchestrator is, even if the
  // predecessor never receives the word. Once per session: the claim is written before the first send.
  on('session.send', {}, async ($, e, next) => {
    const out = await next(e)
    try {
      if (e.agentId || e.origin?.kind !== 'model' || !confirmsTakeover(e.text ?? '')) return out
      const sessionId = await $.session.id()
      if ((await inheritOf($, sessionId)) !== null) return out
      const walked = await walkWithinBound($, sessionId)
      if (!walked.known || !walked.tty || !walked.pid || roleOf(walked.name) !== 'orchestrator') return out
      await writeAtomic($, `${await storeOf($)}/${inheritKey(sessionId)}`, JSON.stringify({ done: false }) + '\n')
      const done = await withDeadline(tellInheritedAgents($, sessionId, walked.name!, walked.pid, walked.tty), RELAY_BOUND_MS)
      if (isDegradedPass(done)) await logLine($, 'supervision', `successor: workers not told within ${RELAY_BOUND_MS} ms`)
    } catch (err) {
      await logLine($, 'supervision', `successor: ${messageOf(err)}`)
    }
    return out
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('session.end', {}, async ($, e, next) => {
    const sessionId = e.sessionId ?? await $.session.id()
    // Read before the row goes: the successor's file goes with it.
    let successor: LearntSuccessor | null = null
    // The name it ended under: the same name, taken by a session that runs or wakes, carries its questions on.
    let named: LearntSuccessor | null = null
    try {
      stopWake(wake)
      successor = await readSuccessor($, sessionId)
      await landFlightsOf($, sessionId)
      const ended = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
      if (!successor && ended?.name) named = await heldByName($, sessionId, ended.name)
      await deleteSession($, sessionId)
      await forgetLeftRow($, ended?.name)
      await leaveProposal($, sessionId, null)
      await recordPaneClosed($)
    } catch (err) {
      // The end is never held on the store's own failure; it is said.
      await logLine($, 'supervision', messageOf(err))
    }
    // What the host's end bound leaves, shared by the round and the deck after it.
    let until = Date.now() + Math.min(RELAY_BOUND_MS, next.budget?.remainingMs ?? RELAY_BOUND_MS)
    try {
      // A question whose sender has ended has no one left to answer it, unless a successor took
      // it over: then it is the successor's. After the row is gone, and bounded by what the
      // host's own end bound leaves: a slow round never starves the store's deletion.
      // Every write first, then the notices in what is left of it.
      const bound = Math.min(RELAY_BOUND_MS, next.budget?.remainingMs ?? RELAY_BOUND_MS)
      until = Date.now() + bound
      const done = await withDeadline(successor
        ? moveToSuccessor($, sessionId, successor)
        : named
        ? moveToSuccessor($, sessionId, named, true)
        : withdrawEnded($, sessionId), bound)
      if (isDegradedPass(done)) await logLine($, 'supervision', `round: did not finish within ${bound} ms`)
      else await tellSettled($, done, until)
    } catch (err) {
      await logLine($, 'supervision', `round: ${messageOf(err)}`)
    }
    // The ended session leaves the deck, in what the round left of the bound.
    const left = until - Date.now()
    if (left > 0) await refreshDeck($, left)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The end of a main-loop turn that answered: an orchestrator's wait written to its
  // row and, once per wait, entered in the round of a coordinator on this machine or
  // reported to one elsewhere — an agent's state to its orchestrator (relayTurnEnd). Here
  // rather than at classic.Stop: a stop the gate refuses goes on in the same turn, so
  // the message a stop carries is not always the turn's last word, and the gate's own
  // deadline is not this report's to spend; turn.complete fires once the turn is over,
  // with its final answer. Bounded, and never holds the turn's end.
  on('classic.Stop', {}, async ($, e, next) => {
    inFlightAtStop = hostTasks(e.background_tasks, e.session_crons)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('tool.call', {}, async ($, e, next) => {
    // A SendMessage is no work: the relay's own send of the turn before is one, and so is a word of acknowledgment.
    if (!e.agentId && e['tool'] !== 'SendMessage') {
      relayMemory.worked = true
      relayMemory.toolAt = relayMemory.turns
    }
    return next(e)
  }).catch(async ($, e, next) => next(e))
  on('prompt.submit', {}, async ($, e, next) => {
    // The host's own receipts come unclassified and meta: nobody's word.
    const nobodys = isPeerOrigin(e.origin) && (e.origin?.kind !== 'unclassified' || fieldsOf(e)?.['isMeta'] === true)
    if (!e.agentId && !nobodys) relayMemory.asked = relayMemory.turns
    return next(e)
  }).catch(async ($, e, next) => next(e))
  on('turn.complete', {}, async ($, e, next) => {
    // A turn that only took its orchestrator's word in: read now, before the next message.
    const acknowledges = relayMemory.answered && !relayMemory.worked
    // Another agent's word opened the turn (one that came during the turn before may be this one's), and nothing asked of the
    // session nor done by it since its last end sent: whatever the turn says was said. A word come during that end's turn was not in it.
    const restates = relayMemory.told >= relayMemory.turns - 1 && relayMemory.asked < relayMemory.saidAt && relayMemory.toolAt <= relayMemory.saidAt
    if (!e.agentId) relayMemory.answered = relayMemory.worked = false
    try {
      // A turn the person interrupted is his; any other end is read, a stop the host wrote included.
      if (!e.agentId && e.reason !== 'aborted' && e.isAborted !== true) {
        const inFlight = inFlightAtStop
        inFlightAtStop = null
        const sessionId = await $.session.id()
        const back = await withDeadline(takeBack($, sessionId, declarations).catch(err => logLine($, 'supervision', `succession held: ${messageOf(err)}`)), RELAY_BOUND_MS)
        if (isDegradedPass(back)) await logLine($, 'supervision', `succession held: not taken back within ${RELAY_BOUND_MS} ms`)
        const declared = { wait: declarations.current(), handedOver: declarations.handedOver(sessionId) }
        const held = { turn: relayMemory.turns, acknowledges, restates }
        const done = await withDeadline(relayTurnEndTried($, { answer: declarations.reportedWith(String(e.answer ?? '')), turnId: e.turnId, inFlight, reason: e.reason ?? 'answer', declared, held }), RELAY_BOUND_MS)
        if (isDegradedPass(done)) await logLine($, 'supervision', `relay: session ${sessionId}'s try 1 ${UNFINISHED}`)
        // The wait just written is what the pane shows: the row left for the pull follows it.
        const left = await withDeadline(leaveOwnRow($, sessionId), RELAY_BOUND_MS)
        if (isDegradedPass(left)) await logLine($, 'supervision', `row: did not finish within ${RELAY_BOUND_MS} ms`)
      }
    } catch (err) {
      await logLine($, 'supervision', `relay: ${messageOf(err)}`)
    }
    // The wait the relay just wrote, or none, is what the window's tab shows.
    if (!e.agentId) await showTurnEnd($)
    try {
      if (!e.agentId) {
        const done = await withDeadline(atTurnEnd($), RELAY_BOUND_MS)
        if (isDegradedPass(done)) await logLine($, 'supervision', `pane: did not finish within ${RELAY_BOUND_MS} ms`)
        else if (done === 'untold') await logLine($, 'supervision', UNTOLD_LINE)
        armFor($, wake, isDegradedPass(done) ? 'untold' : done)
      }
    } catch (err) {
      await logLine($, 'supervision', `pane: ${messageOf(err)}`)
    }
    // The wait the relay just wrote, or cleared, is what the deck's keys show.
    if (!e.agentId) await refreshDeck($)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A turn starts: the session works again, and a wait its row carried is over.
  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) await showTabState($, 'busy')
    // The model's turn may run `coordinator.sh round`, which reads the pane's record: a record of a
    // pane that is gone is dropped before it does.
    if (!e.agentId) await reconcilePaneRecord($).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`))
    // A successor's first turn puts the pane as its role left it.
    if (!e.agentId) {
      const restored = await withDeadline(restorePane($, pane), RELAY_BOUND_MS).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`))
      if (isDegradedPass(restored)) await logLine($, 'supervision', `pane: did not finish within ${RELAY_BOUND_MS} ms`)
    }
    // A session's first turn shows it in the pane: its row is written at the turn's start (turnStartRow).
    if (!e.agentId) {
      const started = await withDeadline(turnStartRow($, ownRepo), RELAY_BOUND_MS).catch((err: unknown) => logLine($, 'supervision', `row: ${messageOf(err)}`))
      if (isDegradedPass(started)) await logLine($, 'supervision', `row: did not finish within ${RELAY_BOUND_MS} ms`)
    }
    // A turn end held for a try again sees its session moved on.
    if (!e.agentId) relayMemory.turns++
    try {
      const sessionId = await $.session.id()
      const wait = await readWait($, sessionId)
      if (wait?.waiting) {
        await writeWait($, sessionId, clearedWait(wait))
        await refreshDeck($)
      }
      // A closing proposal says nothing is left to do: the session working again ends it, and its turn's
      // end enters a new one if it still is done. Only a session whose row may enter the round reads it.
      const row = e.agentId ? null : parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
      if (!e.agentId && (row?.name == null || entersRound(roleOf(row.name)))) {
        const until = Date.now() + RELAY_BOUND_MS
        const done = await withDeadline(withdrawStale($, sessionId, WORKS_AGAIN, entry => entry.kind !== 'done'), RELAY_BOUND_MS)
        if (isDegradedPass(done)) await logLine($, 'supervision', `round: did not finish within ${RELAY_BOUND_MS} ms`)
        else await tellSettled($, done, until)
      }
    } catch (err) {
      await logLine($, 'supervision', `relay: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A peer's delivery, read before it is queued. Between machines the module sends nothing by peer:
  // the pull and the inbox carry its lines (remote-pull.ts), and a machine line an earlier release
  // still sends is consumed, read by no model. A successor's « takeover confirmed » teaches an
  // orchestrator who holds its open questions once it hands over or ends. Anything else passes
  // through untouched.
  on('session.receive', {}, async ($, e, next) => {
    const read = await readDelivery($, e, declarations)
    return isPassed(read) ? next(read.passed) : read
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // /supervision, a toggle of the one pane, in every session.
  on('command.run', { command: SUPERVISION_COMMAND }, async ($, e, next) => {
    if (commandRefused) return next(e)
    const sessionId = await $.session.id()
    const walked = await walkWithinBound($, sessionId)
    const { tty, pid } = walked
    // A walk too late on a loaded machine names nothing: the host's record does, or a coordinator would be taken for neither.
    const name = walked.name ?? (walked.late ? await recordedName($, sessionId) : null)
    const role = roleOf(name)
    if (name === null || (role !== 'coordinator' && role !== 'orchestrator')) {
      if (await paneShown($)) {
        await closePanes($)
        return { text: 'Questions pane closed.' }
      }
      const placed = await putPane($, null)
      if (placed && placed.isPlaced === false) return { text: `Questions pane opened, not drawn yet: ${placed.reason}.` }
      return { text: `Questions pane opened; type /${SUPERVISION_COMMAND} again to close it.` }
    }
    // A toggle: the same command closes what it opened. A kept pane waiting undrawn (opened unasked on a narrow
    // terminal) is on no screen: closed, then opened again by his word, which the host draws at any width.
    const there = await ownPane($)
    if (there) {
      await closeShown($, pane, name)
      if (there.isPlaced !== false) return { text: 'Supervision pane closed.' }
    }
    const placed = await openPane($, pane, role, tty, pid, name)
    if (placed && placed.isPlaced === false) return { text: `Supervision pane opened, not drawn yet: ${placed.reason}.` }
    return { text: `Supervision pane opened; tabs: ${PANE_TITLES[role]}, Questions, Réponses, Décisions, Demandes; type /${SUPERVISION_COMMAND} again to close it.` }
  }).catch(async ($, _e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return { text: 'The supervision pane could not be opened or closed: the orchestrator plugin itself failed.' }
  })

  // The same pane on the operator's plain words: the model calls the tool with `open` or
  // `close` where he types no command. Not a toggle — the word says which.
  on('tool.call', { tool: `mcp__orchestrator__${SUPERVISION_TOOL}` }, async ($, e) => {
    if (e.agentId) return { result: PANE_MAIN_THREAD_ONLY, isError: true }
    const action = e['action']
    if (action !== 'open' && action !== 'close') return { result: 'action is "open" or "close"', isError: true }
    const { tty, name, pid } = await walkWithinBound($, await $.session.id())
    const role = roleOf(name)
    if (name === null || (role !== 'coordinator' && role !== 'orchestrator')) return { result: PANE_ROLES_ONLY, isError: true }
    const there = await ownPane($)
    if (action === 'close') {
      // His word is kept even when the pane was already gone (his ✕ before it).
      if (there) await closeShown($, pane, name)
      else await keepPaneState($, name!, false)
      return { result: there ? 'Supervision pane closed.' : 'The supervision pane is not open.' }
    }
    if (there && there.isPlaced !== false) {
      await takeShownPane($, pane, role, tty, pid, name)
      return { result: 'The supervision pane is already open.' }
    }
    // A kept pane waiting undrawn is on no screen: closed, then opened again by his word, as the command does.
    if (there) await closeShown($, pane, name)
    const placed = await openPane($, pane, role, tty, pid, name)
    if (placed && placed.isPlaced === false) return { result: `Supervision pane opened, not drawn yet: ${placed.reason ?? 'no reason given'}.` }
    return { result: 'Supervision pane opened.' }
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return { result: "the supervision pane could not be opened or closed; the module's log says why", isError: true }
  })

  // The pane closed, by its ✕ or its key or by the module or the host: its clock stops with it and
  // its record goes. A tab of a release before closed beside the pane kept is no close of it. His ✕ is his word and
  // the role keeps it closed; the close the host makes when a session ends is not, and leaves the
  // role's state for the successor.
  on('ui.close', { id: [...PANE_IDS] }, async ($, e, next) => {
    if ((await $.ui.panes()).some(open => PANE_IDS.includes(open.id) && open.id !== e.id)) return next(e)
    stopTicker()
    stopTabs()
    const byHim = fieldsOf(fieldsOf(e)?.['origin'])?.['kind'] === 'person'
    await recordPaneClosed($).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`))
    if (byHim) {
      const name = pane.opened?.name ?? (await walkWithinBound($, await $.session.id())).name
      if (name !== null) await keepPaneState($, name, false)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The body's window moving at the person's wheel or keys. A window of the module's own takes the move, answered
  // here, with no `next`; the host's goes on. A plugin's own move never reaches here.
  on('ui.scroll', { component: 'Pane', requestId: [...PANE_IDS] }, async ($, e, next) => {
    const own = shownWindow(pane)
    if (own) {
      own.move(e.by)
      pane.movedAt = await clockNow($)
      $.ui.invalidate('ui.render')
      return {}
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A press in the pane. One the host holds no closure for, its drawing replaced meanwhile, runs the last drawing's.
  on('ui.press', { component: 'Pane', requestId: [...PANE_IDS] }, async ($, e, next) => {
    const at = clockNow($)
    const draws = pane.draws
    // What a press on a card changes is read from where he is.
    if (!e.element.startsWith('tab:')) shownWindow(pane)?.hold()
    // A click leaves the ring on what it pressed, and the host says nothing of it.
    pane.ring = e.element
    let lost = ''
    try {
      return await next(e)
    } catch (err) {
      const run = lostPress(e.element, messageOf(err))
      if (!run) throw err
      lost = `, no handler held: the last drawing's run`
      run()
      return { element: e.element }
    } finally {
      trace($, await at, `ui.press ${e.element} on draw ${draws ?? 0}${lost}`)
    }
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    // A closure already run is not run again.
    return next.called ? { element: e.element } : next(e)
  })

  // The heights measure.ts tells: the pane is drawn once for those that come together.
  let measureDue = false
  on('ui.message', { component: 'Pane', requestId: [...PANE_IDS] }, async ($, e, next) => {
    if (shownWindow(pane)?.measured(e.data) && !measureDue) {
      measureDue = true
      pane.movedAt = await clockNow($)
      $.clock.after(MEASURED_DRAW_MS, () => {
        measureDue = false
        $.ui.invalidate('ui.render')
      })
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The pane's ring leaving the text field, for the picker or off the pane: the field goes
  // with it, so that Tab from a choice never reaches it, until « Other answer » is picked again.
  // The ring landing on an element: over a window of the module's own it is brought into view by the module. With the
  // host's window (« Workers »), the host moves it to a tab's name and tells the module nothing of that move, so the
  // pane is drawn again once it has, its bar at the window's new top.
  on('ui.focus', { component: 'Pane', requestId: [...PANE_IDS] }, async ($, e, next) => {
    // A window of the module's own is moved before the ring, so that both are in the draw that follows.
    const own = shownWindow(pane)
    own?.follow(e.element !== undefined && !e.element.startsWith('tab:') ? e.element : null)
    const result = await next(e)
    if (isRecord(result) && result['deny']) return result
    if (pane.writing !== null && e.element !== answerKey(pane.writing)) {
      pane.writing = null
      $.ui.invalidate('ui.render')
    }
    const key = pane.ring = e.element
    if (own) {
      pane.movedAt = await clockNow($)
      $.ui.invalidate('ui.render')
    } else if (key !== undefined) $.clock.after(SCROLL_AFTER_DRAW_MS, () => $.ui.invalidate('ui.render'))
    return result
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The render of the pane: the bar over the tab its title names. The first tab and a coordinator's
  // questions are drawn here, one reading for both, the others by their own file. The matcher names
  // the render envelope's component and requestId — the pane's id — so they are drawn in this
  // plugin's pane alone and never in another plugin's.
  on('ui.render', { component: 'Pane', requestId: [...PANE_IDS] }, async ($, whole, next) => {
    const here = whole.requestId ?? PANE_ID
    const tab = pane.tab = shownTab(here, fieldsOf(whole.props)?.['title'])
    const nth = pane.draws = (pane.draws ?? 0) + 1
    const asking = tab === ASKED_PANE
    const e = underBar(whole)
    const window = { shape: JSON.stringify({ ...whole.props, scroll: whole.props?.scroll?.bodyRows }) }
    const started = await clockNow($)
    // The module's window moved, or a height told: the sessions are not read for it. The host draws again more than once
    // for one move, its extra draws coming after the move's own.
    const isMove = !asking && pane.movedAt !== undefined && started - pane.movedAt < OWN_MOVE_QUIET_MS
    if (pane.window && pane.window.shape !== window.shape) pane.reading = undefined
    pane.window = window
    trace($, started, `ui.render ${tab} draw ${nth}`)
    try {
      // The store at draw time: the gauge's invalidate after every measure and
      // the pane's own clock re-raise this render. Display only.
      pane.ticksSinceDraw = 0
      let rows: { label: string; name: string; rest: string; urgency: number }[] = []
      let blocks: PaneRow[] = []
      // Each listed session's account and live agent count (fleetOf), by its block's key, read at this drawing.
      let fleet = new Map<string, string>()
      let failed: { entry: RoundEntry; reason: string }[] = []
      let delivering: Asked[] = []
      let pending = 0
      // The open questions asked with `ask` (question.ts), drawn from their fields.
      let asked: Asked[] = []
      let owners = new Map<string, string>()
      let none = 'this pane is fed no more: type /supervision to close it, then again to open it'
      let ownUnattended: UnattendedPaneLine[] | null = null
      let ownFast = false
      let prose: { head: string; text: string }[] = []
      // What each orchestration where nobody works waits on, by its orchestrator's block key.
      let still = new Map<string, string[]>()
      // Each orchestrator's workers, folded under its block (agents-fold.ts), by the block's key.
      let folds = new Map<string, Fold>()
      // The remote orchestrators with a home server and no view the last tick saw, by their block's key: « open here ».
      let away = new Map<string, ViewHome>()
      const coordinator = pane.opened?.role === 'coordinator'
      const counts = await waitingCounts($)
      const framed = (content: unknown, isWindow = false) => {
        // A draw of the tab before, still running at the press, is not the one waited for, nor its picker this tab's.
        // Nor is one with a later draw started: asked between the two, the ring lands on what is still on screen.
        // The host moves the window, telling nothing, to what the ring lands on: the ring is asked with its window at the
        // top, which the ring kept by its rank may have left. Over a window of the module's own it has nothing to move.
        if (pane.turned === tab && nth === pane.draws) {
          pane.turned = null
          if (!(asking && pane.focusedFor)) $.clock.after(SCROLL_AFTER_DRAW_MS, async () => {
            if (!isWindow) await toTop($, here).catch(() => undefined)
            await ringTab($, here, tab)
          })
        }
        return withBar($.ui.resolve(whole), whole, {
          shown: tab, counts, first: pane.opened ? PANE_TITLES[pane.opened.role] : tab === PANE_ID ? PANE_TITLES.coordinator : null,
          press: to => void showTab($, pane, here, to).catch((err: unknown) => logLine($, 'supervision', `pane: ${messageOf(err)}`)),
        // Not with the ring on the content: at each draw the host brings that element into what it can scroll.
        }, content, isWindow, pane.ring?.startsWith('tab:') ?? true) as ReturnType<typeof next>
      }
      // A tab that fails says so under its bar, the others one press away.
      const other = (content: Promise<unknown>) => content.catch(async (err: unknown) => {
        await logLine($, 'supervision', `${tab} not drawn: ${messageOf(err)}`)
        return $.ui.resolve(whole).Text({ color: 'error', children: `Onglet non dessiné : ${messageOf(err)}` })
      }).then(drawn => framed(drawn, keptWindow(tab, coordinator) !== undefined && fitsWindow(whole)))
      if (tab === 'op-questions') return other(drawThread($, e))
      if (tab === 'requests') return other(drawRequests($, e, isMove))
      if (tab === FOR_YOU_PANE) return other(drawCards($, e, FOR_YOU_PANE, started, isMove))
      // Only a coordinator's questions are answered from here: elsewhere they are read, as cards.
      if (asking && !coordinator) return other(drawCards($, e, ASKED_PANE, started))
      // « Sessions » drawn again for the window's move alone, at each tick of the wheel, reads nothing: readings of every
      // session at once slow each other until the bar is seconds behind the window, and a draw that reads holds the host
      // with no closure to run for its clicks until it ends, so the click that follows a wheel would be lost (host 2.1.336,
      // 2026-12-09); the pane's clock reads. A reading older than the clock leaves is no screen's.
      if (coordinator && isMove && pane.reading && started - pane.reading.at < 2 * PANE_REFRESH_MS) {
        ({ blocks, fleet, owners, none, prose, asked, pending, failed, delivering, still, folds, away } = pane.reading.read)
      } else if (coordinator) {
        const { local, remote, rows: merged, alive } = await readOpenSessions($)
        // The workers a remote orchestrator's sender read, by its row's key: the agents its standstill lines name.
        const crews = new Map(remote.map(row => [remoteKey(row.name), workerViews(row)] as const))
        // Every session the deck lists but the implementer agents, which are there while they wait on the operator
        // (a permission dialog); the pane's own marked as itself.
        const supervised = Object.entries(merged).filter(([, row]) => (row.role === null ? Boolean(row.name) && Boolean(row.tty || row.machine) : row.role !== 'worker' || row.waiting === 'operator'))
        const ownKey = sessionKey(await $.session.id())
        blocks = paneRows(Object.fromEntries(supervised)).map(row => (row.key === ownKey ? { ...row, head: `${row.head} (${WORDS.self})` } : row))
        const home = (await $.env.get('HOME') ?? '').replace(/\/+$/, '')
        pane.gaps ??= new Set()
        fleet = new Map(await Promise.all((asking ? [] : supervised).map(async ([key, row]) => {
          const read = await fleetOf($, row, home, alive, pane.gaps ?? new Set())
          // A remote row's sender read its agents: the wait it carries is the one of an orchestration that stands still.
          const lines = row.role !== 'orchestrator' ? null : read.views ? standstillLines(row, read.views) : row.machine ? standstillLines(row, crews.get(key) ?? []) : null
          if (lines !== null) still.set(key, lines)
          const fold = row.role !== 'orchestrator' ? null : await foldOf($, key, row.name, read.views, row.machine ? remote.find(one => remoteKey(one.name) === key) : undefined, await sideReadBoundMs($))
          if (fold !== null) folds.set(key, fold)
          return [key, fleetText(read)] as const
        })))
        const viewed = new Set([...views.seen?.values() ?? []].map(view => view.socket))
        away = new Map(supervised.flatMap(([key, row]) => {
          const far = row.role === 'orchestrator' ? remote.find(one => remoteKey(one.name) === key) : undefined
          return far?.home !== undefined && !viewed.has(far.home) ? [[key, far] as const] : []
        }))
        // Every session's, the workers' among them.
        prose = proseNotices(Object.values(merged))
        const repo = await (ownRepo.read ??= repoRead($))
        if (repo === undefined) ownRepo.read = null
        owners = repositoryOwners([repo ?? null, ...Object.values(merged).flatMap(row => [row.repo, ...(row.unattended?.prs.map(u => u.repo) ?? [])])])
        none = WORDS.noSession
        // Stat before the read: a write landing between the two is seen by the next tick.
        pane.roundSeen = await roundMtime($)
        // A question asked with `ask` is drawn while its asker has a live row on this machine, as an entry is.
        // One moved to a successor by its name alone is drawn while a live record of that name hosts it.
        // A replica of one asked on another machine, unless a live row of its asker's name was measured elsewhere (replicaDrawn).
        const allAsked = await readAsked($)
        const hostedAsked = await hostedSuccessors($, allAsked.map(askedAsEntry), local, alive, new Set(allAsked.map(entry => entry.id)))
        const localAsked = allAsked.filter(entry => entry.origin !== undefined
          ? replicaDrawn(entry.sender, entry.origin.machine, merged)
          : sessionKey(entry.sender.session) in local || hostedAsked.has(entry.id))
        asked = askedGroups(localAsked).flat()
        pending = asked.length
        // An answer to a question asked with `ask` not delivered, while its asker has a row here;
        // none for an entry its sender withdrew, whose answer nobody waits for any more (a
        // withdrawal by the coordinator not delivered stays drawn: its asker still waits), and none
        // the operator cleared, nor for a stored one its owner closed with the answer given here.
        failed = localAsked.filter(entry => !(entry.status === 'withdrawn' && entry.answer?.by === 'sender') && (entry.status === 'answered' || entry.origin !== undefined) && entry.delivery?.state === 'failed' && entry.delivery.cleared === undefined && !closedWithOwnAnswer(entry))
          .map(entry => ({ entry: askedAsEntry(entry), reason: entry.delivery!.reason ?? 'no answer' }))
        // A replica's answer on its way to its owner's machine, until the owner acknowledges it.
        delivering = localAsked.filter(entry => entry.origin !== undefined && (entry.delivery?.state === 'pending' || entry.delivery?.state === 'sent'))
        if (!asking) pane.reading = { at: await clockNow($), read: { blocks, fleet, owners, none, prose, asked, pending, failed, delivering, still, folds, away } }
      } else if (pane.opened?.role === 'orchestrator') {
        // Bounded like every side read: an agent list that cannot be read in
        // time draws as none, never a held render.
        const views = pane.opened.tty ? await withDeadline(agentViews($, pane.opened.tty), await sideReadBoundMs($)) : []
        rows = isDegradedPass(views) ? [] : agentPaneRows(views)
        none = isDegradedPass(views) ? 'the workers could not be read in time' : 'no worker running'
        // Its own pull requests nobody attends, read at its last turn end, above its agents.
        const sessionId = await $.session.id()
        const read = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
        const own = read && await withShown($, sessionId, read)
        ownUnattended = own ? unattendedOfRow(own) : null
        ownFast = own?.fast === true
        const agents = isDegradedPass(views) ? [] : views
        const waited = own && withWait(own, String(await $.fs.read(`${await storeOf($)}/${waitKey(sessionId)}`).catch(() => '')))
        const lines = isDegradedPass(views) ? null : standstillLines(waited, agents)
        if (lines !== null) still.set(sessionId, lines)
      }
      const scroll: { offset: number; bodyRows: number } | undefined = e.props?.scroll
      // « Sessions » and « Questions » in a window the module keeps (window.ts), the bar being above it. Where the surface
      // has no window to give (no scroll, a pane narrower than its track) they are drawn whole, as the other tabs are.
      const isOwn = keptWindow(tab, coordinator) !== undefined && fitsWindow(whole) && scroll !== undefined
      const el = isOwn ? keptPresses($.ui.resolve(e)) : $.ui.resolve(e)
      const columns: number = e.props?.bodyColumns ?? 0
      // One line of the unattended reading: its label in a column of its own, its words beside it, a
      // group wrapping under its first character and one pull request cut to the line, never wrapped.
      // `used`: the columns the line's container takes before it, beside the scroll track.
      const unattendedRow = (line: UnattendedPaneLine, used: number, say: (words: string, style: object, outer: object) => unknown): unknown => {
        const tint = line.anomaly ? { color: 'warning' } : {}
        return el.Box({
          flexDirection: 'row',
          children: [
            el.Box({ width: UNATTENDED_LABEL_COLUMN, flexShrink: 0, children: [el.Text({ ...tint, children: line.label })] }),
            el.Box({ flexGrow: 1, flexShrink: 1, children: [say(unattendedText(line, columns > 0 ? columns - TRACK_COLUMNS - used - UNATTENDED_LABEL_COLUMN : 0), tint, line.wraps ? {} : { wrap: 'truncate-end' })] }),
          ],
        })
      }
      // A question written in prose or asked in a dialog: its head, then the sentence under it. A standstill: its head, then its lines.
      const proseBox = (one: { head: string; text: string }, say: (words: string) => unknown): unknown => el.Box({
        flexDirection: 'column',
        children: [el.Text({ color: 'warning', children: one.head }), el.Box({ paddingLeft: 2, children: [say(one.text)] })],
      })
      const stillBox = (lines: readonly string[], say: (words: string) => unknown): unknown => el.Box({
        flexDirection: 'column',
        children: [el.Text({ color: 'warning', children: WORDS.nobodyWorks }), ...lines.map(line => el.Box({ paddingLeft: 2, children: [say(line)] }))],
      })
      if (!coordinator) {
        const plain = (words: string) => el.Text({ children: words })
        return framed(el.Box({
          flexDirection: 'column',
          children: [
            ...(ownFast ? [el.Text({ color: 'warning', children: WORDS.fast })] : []),
            ...[...still.values()].map(lines => stillBox(lines, plain)),
            ...(ownUnattended !== null ? ownUnattended.map(said => unattendedRow(said, 0, (words, style, outer) => el.Text({ ...style, ...outer, children: words }))) : []),
            ...(rows.length === 0
              ? [el.Text({ children: none })]
              // The default text colour with the name bold; a row past the gate is warning, each
              // piece carrying the colour itself.
              : rows.map(row => {
                const tint = row.urgency >= GATE_URGENCY_FLOOR ? { color: 'warning' } : {}
                return el.Text({ children: [el.Text({ ...tint, bold: true, children: row.name }), el.Text({ ...tint, children: row.rest })] })
              })),
          ],
        }))
      }
      // Every piece below is drawn with the rows it takes at the content's width: the host tells
      // the tree's height only at the person's own `ui.scroll` (never at a plugin's), so until a
      // move measured this very content, the count is the module's, and it is the drawn rows'
      // sum — the card's border, padding, indents and blank lines counted as drawn.
      const width = columns - TRACK_COLUMNS
      const rowsOf = (text: string, at: number) => width > 0 ? text.split('\n').reduce((sum, line) => sum + wrapWords(line, Math.max(1, at)).length, 0) : 0
      type Drawn = { node: unknown; rows: number; stop?: Piece['stop']; isOpen?: boolean; id?: string }
      // A text drawn with the marks it carried — inline code in its colour, bold, italic — and each
      // pull request it names a link of its own, `style` the whole text's, `outer` the props of the line itself.
      const rich = (text: string, style: object = {}, outer: object = {}) => el.Text({ ...outer, children: textSpans(text).flatMap(span => linked(span.text).map(piece => el.Text({
        ...style,
        ...(span.code ? { color: CODE_COLOR } : {}),
        ...(span.bold ? { bold: true } : {}),
        ...(span.italic ? { italic: true } : {}),
        children: piece,
      }))) })
      const linked = (text: string): unknown[] => typeof el.Link === 'function'
        ? prPieces(text, owners).map(piece => (typeof piece === 'string' ? piece : el.Link({ href: piece.href, children: piece.text })))
        : [text]
      // A text as it takes rows. The host does not tell whether its surface draws a hyperlink as
      // such: where it does not, it writes the URL after the link's text, so each link is counted
      // with its URL, the conservative count.
      const takesRows = (text: string): string => typeof el.Link === 'function'
        ? prPieces(plainText(text), owners).map(piece => (typeof piece === 'string' ? piece : `${piece.text} ${piece.href}`)).join('')
        : plainText(text)
      // Each listed session is a block: one line, a dot in its state's colour, its bold name and
      // its figures in the normal colour. A wait adds a Status line and, on the operator, a Blocks
      // line, each label in a column of its own so a long text wraps under its own first
      // character. A blank line between two blocks.
      const block = (row: PaneRow, i: number): Drawn => {
        const state = row.waiting === 'operator' ? 'warning' : row.waiting === 'done' ? 'success' : 'suggestion'
        const figures = fleet.get(row.key)
        const head = figures ? `${row.head} · ${figures}` : row.head
        const line = el.Text({
          children: [
            el.Text({ color: state, children: '●' }),
            el.Text({ children: ' ' }),
            el.Text({ bold: true, children: row.name }),
            el.Text({ children: row.fill === '' ? ` · ${head}` : ` · ${head} · ` }),
            ...(row.fill === '' ? [] : [el.Text(row.past ? { color: 'error', children: row.fill } : { children: row.fill })]),
            ...(row.age !== null ? [el.Text({ children: ` · ${row.age}` })] : []),
          ],
        })
        const labelled = (label: string, text: unknown): unknown => el.Box({
          flexDirection: 'row',
          paddingLeft: 2,
          children: [
            el.Box({ width: WAIT_LABEL_COLUMN, flexShrink: 0, children: [el.Text({ children: `${label}:` })] }),
            el.Box({ flexGrow: 1, flexShrink: 1, children: [text] }),
          ],
        })
        const textWidth = width - 2 - WAIT_LABEL_COLUMN
        const unattendedWidth = width - 2 - UNATTENDED_LABEL_COLUMN
        const waits = still.get(row.key)
        const fold = folds.get(row.key)
        const far = away.get(row.key)
        const openButton = far ? el.Button({ key: `open:${row.key}`, label: WORDS.openHere, variant: 'primary', onPress: () => openHere($, pane, far) }) : null
        const workers = fold ? foldDrawn(el, row.key, fold, () => drawFresh($, pane), openButton) : null
        // « open here » shares the workers' button's row, the first of their fold, which ends the block; with no worker it is that row.
        const last = workers ?? (openButton ? { node: el.Box({ paddingLeft: 2, children: [openButton] }), rows: 1, head: undefined } : null)
        return {
          ...(last ? { isOpen: fold?.open ?? false, stop: { keys: [...(openButton ? [`open:${row.key}`] : []), ...(fold ? [`workers:${row.key}`] : [])], fromEnd: last.rows, node: last.head ?? last.node } } : {}),
          node: el.Box({
            flexDirection: 'column',
            ...(i > 0 ? { marginTop: 1 } : {}),
            children: [
              line,
              ...(row.status !== null ? [labelled(WORDS.status, el.Text({ color: state, children: row.status }))] : []),
              ...(row.blocked !== null ? [labelled(WORDS.blocks, rich(row.blocked))] : []),
              ...(waits ? [el.Box({ paddingLeft: 2, flexDirection: 'column', children: [stillBox(waits, rich)] })] : []),
              ...(row.unattended !== null ? [el.Box({ paddingLeft: 2, flexDirection: 'column', children: row.unattended.map(said => unattendedRow(said, 2, rich)) })] : []),
              ...(last ? [last.node] : []),
            ],
          }),
          rows: (i > 0 ? 1 : 0)
            + (width > 0 ? last?.rows ?? 0 : 0)
            + rowsOf(`● ${row.name} · ${head}${row.fill === '' ? '' : ` · ${row.fill}`}${row.age !== null ? ` · ${row.age}` : ''}`, width)
            + (row.status !== null ? rowsOf(row.status, textWidth) : 0)
            + (row.blocked !== null ? rowsOf(takesRows(row.blocked), textWidth) : 0)
            + (waits ? rowsOf(WORDS.nobodyWorks, width - 2) + waits.reduce((sum, line) => sum + rowsOf(takesRows(line), width - 4), 0) : 0)
            + (row.unattended ?? []).reduce((sum, said) => sum + (said.wraps ? rowsOf(takesRows(said.text), unattendedWidth) : width > 0 ? 1 : 0), 0),
        }
      }
      const listed: Drawn[] = blocks.length === 0 ? [{ node: el.Text({ children: none }), rows: rowsOf(none, width) }] : blocks.map(block)
      // A waiting row whose question asked with `ask` the pane holds, drawn or next in line, is not one
      // the operator is left without.
      const askedHere = new Set(asked.map(entry => sessionKey(entry.sender.session)))
      // A worker is drawn only while it waits on the operator (a permission dialog): it is one of those who wait for him.
      const waits = blocks.filter(row => (row.role === 'orchestrator' || row.role === 'worker') && row.waiting === 'operator' && !askedHere.has(row.key) && askedInDialog(row.blocked) === null)
      const waiting = waits.length
      const noun = waits.every(row => row.role === 'orchestrator') ? 'orchestrator' : 'session'
      const waitsFor = `${waiting} ${noun}${waiting === 1 ? ' waits' : 's wait'} for you: ask the coordinator`
      const says = waiting === 0 ? WORDS.none : asked.length > 0 ? waitsFor : `${WORDS.none} in the pane — ${waitsFor}`
      // Where the surface draws a picker, the choices are one Select: it holds the arrows while it
      // has the ring, where a focused pane taller than its body scrolls on them, and a click only
      // gives it the ring — a stray click answers nothing. Its last option leads to the text
      // field. Elsewhere (mobile, a tap the only way) one Button per choice.
      const Select = el.Select
      const picker = Select !== undefined
      // The first question asked with `ask` takes the controls: its picker, its choices, its field.
      const answering: Asked | null = asking ? asked[0] ?? null : null
      const answeringPick = answering === null ? null : (answering.choices.find(c => c.letter === answering.recommended) ?? answering.choices[0])?.letter ?? null
      const focus = answering === null || answeringPick === null ? null : picker ? `choices:${answering.id}` : `choice:${answeringPick}`
      const focusFor = answering?.id ?? null
      // The key line, dim, above the window: once the pane holds the keys, how to give them is no
      // longer said.
      const keyLine = answering === null ? null : picker
        ? `${e.props?.isFocused ? '' : 'ctrl+x tab or a click: give the pane the keys · '}arrows: move · Enter: choose · Esc: back to the prompt`
        : 'ctrl+x tab: give the pane the keys · arrows or Tab: move · Enter: choose · a letter: pick it · Esc: back to the prompt'
      const pinnedRows = keyLine !== null && width > 0 ? wrapWords(keyLine, width) : []
      if (focusFor !== null && focus !== null && pane.focusedFor !== focusFor) {
        // Once per question: the ring to its first choice for a pane already holding the keys, and the window to it, so a
        // question drawn below the rows shows its choice. Never awaited, so the draw never waits on itself, and a refusal
        // (the pane holds no keys yet) is not an error.
        pane.focusedFor = focusFor
        if (isOwn) questionsWindow.follow(focus)
        // From inside the draw the host refuses an element not drawn yet, and a pane that kept the keys through a
        // reload takes no autoFocus: refused, it is asked once more after the draw. The host tells the module nothing of
        // a ring the module asked: it is noted here, and the pane drawn again with it, the arrows now the picker's.
        const ring = () => $.ui.focus({ requestId: here, key: focus })
        const landed = () => {
          pane.ring = focus
          $.ui.invalidate('ui.render')
        }
        try {
          Promise.resolve(ring()).then(done => {
            if (!fieldsOf(done)?.['deny']) landed()
            else $.clock.after(SCROLL_AFTER_DRAW_MS, () => void Promise.resolve().then(ring).then(again => fieldsOf(again)?.['deny'] ? undefined : landed()).catch(() => undefined))
          }).catch(() => undefined)
        } catch {
          // A host without the call: the autoFocus mark still starts the ring.
        }
      } else if (isOwn && answering !== null && focus === null && pane.focusedFor !== answering.id) {
        // No picker to take the ring: the window is brought to the field once per showing, so a text typed in it is in
        // view again where a reload put the window back at the top.
        pane.focusedFor = answering.id
        questionsWindow.follow(answerKey(answering.id))
      }
      // An answer not delivered is one line at the section's foot, every one of them in it, so a
      // notice never stands between the title and the next question.
      const answerTo = (entry: RoundEntry) => `the answer to ${entry.from}${entry.origin ? ` on ${entry.origin.machine}` : ''} (blocks: ${entry.blocks})`
      const noticeText = `${WORDS.notDelivered}: ${failed.map(notice => `${notice.reason} — ${answerTo(notice.entry)}`).join(' · ')}`
      // An answer on its way to another machine, dim, until its sender acknowledges it; one sent
      // again after a failure says to whom.
      const onItsWay = (entry: Asked): string => {
        const { state, attempts, again } = entry.delivery!
        const to = again ? `${WORDS.sentAgain} ${entry.sender.name}` : null
        if (state === 'pending') return to ?? 'not sent yet'
        return `${to === null ? 'sent' : `${to},`} ${attempts} of ${ANSWER_SENDS}, not acknowledged yet`
      }
      const deliveringText = `${WORDS.delivering}: ${delivering.map(entry => `${answerTo(askedAsEntry(entry))} — ${onItsWay(entry)}`).join(' · ')}`
      // The action clearing the lines not delivered the operator no longer wants, all those drawn at once.
      const clearAction = (): Drawn => {
        const ids = failed.map(notice => notice.entry.id)
        const button = el.Button({
          key: CLEAR_KEY, label: WORDS.clearNotDelivered, hotkey: CLEAR_HOTKEY,
          onPress: () => clearFailed($, ids)
            .catch(err => logLine($, 'supervision', `round: ${messageOf(err)}`))
            .finally(() => $.ui.invalidate('ui.render')),
        })
        const rows = rowsOf(WORDS.clearNotDelivered, width)
        return { id: 'clear', node: button, rows, stop: { keys: [CLEAR_KEY], fromEnd: 1, node: button } }
      }
      const notices: Drawn[] = [
        ...(delivering.length === 0 ? [] : [{ id: 'delivering', node: el.Text({ dimColor: true, children: deliveringText }), rows: rowsOf(deliveringText, width) }]),
        ...(failed.length === 0 ? [] : [clearAction(), { id: 'failed', node: el.Text({ color: 'error', children: noticeText }), rows: rowsOf(noticeText, width) }]),
      ]
      const title = pending === 0 ? WORDS.questions : `${WORDS.questions} — ${pending} ${WORDS.pending}`
      // The first question asked with `ask`, the only one drawn, each line from a field of the object.
      const askedDrawn = askedLines(asked)
      const askedPieces: Drawn[] = askedDrawn.map(line => ({
        node: el.Box({ paddingLeft: line.indent, children: [rich(line.text, askedLook(line.look))] }),
        rows: rowsOf(takesRows(line.text), width - line.indent),
      }))
      // His answer to the question asked with `ask` the controls are under, once at a time: the
      // object answered by the pane, its asker sent the answer, the coordinator that was shown it
      // told it is settled, as for an entry, the pane drawn again. A question the pane's own
      // session asked is told by its answer, submitted to that session: no second notice.
      const answerAsked = (id: string, text: string): Promise<void> => {
        if (pane.answering.has(id)) return Promise.resolve()
        pane.answering.add(id)
        return (async () => {
          const shown = await shownToCoordinator($, id)
          const done = await answerAskedFromPane($, id, text)
          if (done === null || done.answer === null) return
          forgetDraft(pane, id)
          const own = done.sender.session !== '' && done.sender.session === await $.session.id()
          if (shown && !own) await $.prompt.submit({ text: settledText(askedAsEntry(done), { text: done.answer.text, by: 'pane', at: done.answer.at }) })
        })()
          .catch(err => logLine($, 'supervision', `round: ${messageOf(err)}`))
          .finally(() => {
            pane.answering.delete(id)
            $.ui.invalidate('ui.render')
          })
      }
      // Whether this draw holds the « Other answer » field: the field takes the pane's whole width,
      // so no scroll track is drawn beside it (see ANSWER_ROWS).
      let fieldDrawn = false
      // The controls under that question's lines, as the card draws its own: a picker of its letters
      // and « Other answer » where the surface has one, a Button per choice elsewhere, then the field.
      const askedControls = (entry: Asked): Drawn[] => {
        const indent = 4
        const at = width - indent
        const pick = (letter: string) => answerAsked(entry.id, `${letter} : ${entry.choices.find(c => c.letter === letter)!.text}`)
        const choosingAsked = entry.choices.length > 0
        // A control drawn at the pane's edge (`edge`) rather than under the question's indent.
        const controls: (Drawn & { keys: string[]; edge?: true })[] = []
        if (choosingAsked && Select) {
          controls.push({
            node: Select({
              key: `choices:${entry.id}`,
              label: WORDS.choose,
              options: [
                ...entry.choices.map(c => ({ value: c.letter, label: c.letter === entry.recommended ? `${c.letter} (${WORDS.recommended})` : c.letter })),
                { value: OTHER_VALUE, label: WORDS.otherBelow },
              ],
              value: answeringPick!,
              autoFocus: true,
              onSelect: (value: string) => {
                if (value !== OTHER_VALUE) return pick(value)
                pane.writing = entry.id
                // The host tells the module nothing of a ring the module asks: the field is brought into view here.
                questionsWindow.follow(answerKey(entry.id))
                $.ui.invalidate('ui.render')
                return Promise.resolve($.ui.focus({ requestId: here, key: answerKey(entry.id) })).catch(() => undefined)
              },
            }),
            rows: 1 + (e.props?.isFocused ? entry.choices.length + 1 : 0),
            keys: [`choices:${entry.id}`],
          })
        } else if (choosingAsked) {
          for (const c of entry.choices) {
            const label = `[${c.letter}] ${plainText(c.text)}${c.letter === entry.recommended ? `  ${STAR}` : ''}`
            const key = `choice:${c.letter}`
            controls.push({
              node: el.Button({ key, label, hotkey: c.letter.toLowerCase(), ...(key === focus ? { autoFocus: true } : {}), onPress: () => pick(c.letter) }),
              rows: rowsOf(label, at),
              keys: [key],
            })
          }
        }
        if (typeof el.Input === 'function') {
          if (!(picker && choosingAsked && pane.writing !== entry.id)) {
            fieldDrawn = true
            controls.push({
              node: el.Input({
                key: answerKey(entry.id),
                label: OTHER_LABEL,
                placeholder: WORDS.otherPlaceholder,
                submitLabel: WORDS.send,
                rows: ANSWER_ROWS,
                onSubmit: (value: string) => (value.trim() === '' ? undefined : answerAsked(entry.id, value)),
              }),
              rows: ANSWER_ROWS,
              keys: [answerKey(entry.id)],
              edge: true,
            })
          }
        } else {
          const note = `type your answer in this tab, or in ${entry.sender.name}'s tab`
          const noted = pane.other.has(entry.id)
          controls.push({
            node: el.Box({
              flexDirection: 'column',
              children: [
                el.Button({ key: OTHER_KEY, label: WORDS.otherInSession, hotkey: OTHER_HOTKEY, onPress: () => { pane.other.add(entry.id); $.ui.invalidate('ui.render') } }),
                ...(noted ? [el.Text({ color: 'suggestion', children: note })] : []),
              ],
            }),
            rows: 1 + (noted ? rowsOf(note, at) : 0),
            keys: [OTHER_KEY],
          })
        }
        // Over the module's window the field is the pane's whole width, which is where the host wraps its text, the
        // content being narrower by the track's columns.
        return controls.map(control => {
          const node = el.Box({ paddingLeft: control.edge ? 0 : indent, ...(control.edge && isOwn ? { width: columns, flexShrink: 0 } : {}), children: [control.node] })
          return { node, rows: control.rows, stop: { keys: control.keys, fromEnd: 1, node } }
        })
      }
      // The controls go right under the lines of the question they answer: its Blocks line, the first.
      const answeredEnd = answering === null ? -1 : askedDrawn.findIndex(line => line.look === 'label')
      if (answering !== null && answeredEnd >= 0) askedPieces.splice(answeredEnd + 1, 0, ...askedControls(answering))
      const section: Drawn[] = [
        { id: 'title', node: el.Text({ bold: true, color: 'suggestion', children: title }), rows: rowsOf(title, width) },
        // Beside the questions asked with `ask`, the line still counts the orchestrators waiting with none drawn.
        ...((askedPieces.length === 0 && prose.length === 0) || waiting > 0 ? [{ id: 'says', node: el.Text({ children: says }), rows: rowsOf(says, width) }] : []),
        ...(askedPieces.length === 0 ? [] : [{
          id: 'asked',
          node: el.Box({ flexDirection: 'column', children: askedPieces.map(piece => piece.node) }),
          rows: askedPieces.reduce((sum, piece) => sum + piece.rows, 0),
        }]),
        ...prose.map((one, n) => ({ id: `prose:${n}`, node: proseBox(one, rich), rows: rowsOf(one.head, width) + rowsOf(takesRows(one.text), width - 2) })),
        ...notices,
      ]
      const heading: Drawn = { id: 'heading', node: el.Text({ bold: true, children: WORDS.sessions }), rows: rowsOf(WORDS.sessions, width) }
      const piece = (one: Drawn, id: string): Piece => ({ id, form: String(one.rows), rows: one.rows, isOpen: one.isOpen ?? false, node: one.node, ...(one.stop ? { stop: one.stop } : {}) })
      if (isOwn && !asking) {
        const ids = ['heading', ...(blocks.length === 0 ? ['none'] : blocks.map(row => row.key))]
        return framed(sessionsWindow.draw(el, [heading, ...listed].map((one, n) => piece(one, ids[n]!)), scroll.bodyRows, width), true)
      }
      // The key line, above the window, which is the rows it leaves.
      const keys = keyLine === null ? [] : [el.Box({ flexDirection: 'column', flexShrink: 0, children: pinnedRows.map(row => el.Text({ dimColor: true, children: row })) })]
      if (isOwn) {
        // The question's lines are one piece, each control of its own, the ring brought to it by its key.
        const asks: Drawn[] = []
        let lines: Drawn[] = []
        const closeLines = () => {
          if (lines.length > 0) asks.push({ id: `asked:${asks.length}`, node: el.Box({ flexDirection: 'column', children: lines.map(line => line.node) }), rows: lines.reduce((sum, line) => sum + line.rows, 0) })
          lines = []
        }
        for (const one of askedPieces) {
          if (!one.stop) lines.push(one)
          else {
            closeLines()
            asks.push({ ...one, id: `control:${one.stop.keys[0]}` })
          }
        }
        closeLines()
        const pieces = section.flatMap(one => one.id === 'asked' ? asks : [one]).map(one => piece(one, one.id!))
        const windowed = questionsWindow.draw(el, pieces, Math.max(1, scroll.bodyRows - pinnedRows.length), width, fieldDrawn, pane.ring?.startsWith('choices:') ? pane.ring : null)
        return framed(el.Box({ flexDirection: 'column', children: [...keys, windowed] }), true)
      }
      const flow = asking ? [el.Box({ flexDirection: 'column', children: section.map(one => one.node) })] : [heading, ...listed].map(one => one.node)
      return framed(el.Box({
        flexDirection: 'column',
        children: [...flow, ...(keyLine !== null ? [el.Text({ dimColor: true, children: keyLine })] : [])],
      }))
    } catch (err) {
      // A pane that fails to draw never blocks the render: the engine draws its own.
      await logLine($, 'supervision', messageOf(err))
      return next(whole)
    } finally {
      const took = await clockNow($) - started
      if (took > PANE_RENDER_BOUND_MS && !renderSlow) await logLine($, 'supervision', `pane: the render took ${took} ms, past its bound of ${PANE_RENDER_BOUND_MS} ms`)
      renderSlow = took > PANE_RENDER_BOUND_MS
    }
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

// The bound on the whole relay at a turn's end: the row and wait reads, the wait's
// write, the coordinator's record and the send queued. Well inside a handler's ten seconds.
const RELAY_BOUND_MS = 5000

// The waits before each try again of a turn end's relay, one try more than waits: a walk or a store
// read that lost the race to a loaded machine is tried for about four minutes, then given up, said.
const RELAY_RETRY_MS = [15000, 30000, 60000, 120000]

// A try past its bound goes on: what it comes to is said when it answers.
const UNFINISHED = `did not finish within ${RELAY_BOUND_MS} ms: it goes on, and a failure is said when it answers`

// The turn end a relay holds: the turn it ended (relayMemory.turns then) and the host's stop its
// first read found, kept so a later try never reads a transcript a newer turn has moved on.
type HeldTurnEnd = { turn: number; stop?: HostStop | null; deliveredAt?: string; acknowledges?: boolean; restates?: boolean }

/*
 * No orchestrator to send a turn end to: the reason, which is tried again (a successor's row may not be written yet).
 * A session a live session that is no orchestrator launched (review-close.ts askerOf) has none to find: it sends
 * nothing and no try follows, its verdict being handed by the review tool. Seen 2026-12-24: the review sessions of
 * geonative-api#2106, launched by a session of no role, 13 turn ends that waited on their own readers, each tried up
 * to five times, 53 lines « no orchestrator found » and four « the turn end is not sent ».
 */
async function noOrchestrator($: Host<'env' | 'fs' | 'plugin' | 'process'>, sessionId: string, name: string, tty: string | null): Promise<string | null> {
  const asker = await askerOf($, sessionId).catch(() => null)
  if (asker === null) return `no orchestrator found for ${name} on ${tty ?? 'an unknown tty'}`
  await logLine($, 'supervision', `relay: ${name} sends nothing: ${asker.name} launched it, which is no orchestrator`)
  return null
}

type RelayArgs = { answer: string; turnId: unknown; inFlight: readonly string[] | null; reason: string; declared: { wait: DeclaredWait | null; handedOver: boolean }; held: HeldTurnEnd }

// A turn end's relay, tried again while a try says why it sent nothing (relayTurnEnd): each failed
// try is one log line naming the session and the reason, the next one armed on the clock after its
// wait, the turn end held in this closure only, whatever turns the session takes meanwhile. A try
// that throws fails the same way. The last one failed says the tries are exhausted. A try that
// sends marks the wait relayed, so a later one finds it relayed and sends nothing; once a turn has
// started since the held end, a try writes no wait of its own and sends no key this module already
// delivered (relayMemory). Bounded per try by the caller at the first, by RELAY_BOUND_MS at the
// next, a try past it going on.
async function relayTurnEndTried($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, args: RelayArgs, attempt = 1): Promise<void> {
  const sessionId = await $.session.id().catch(() => 'unknown')
  let why: string | null
  try {
    why = await relayTurnEnd($, args.answer, args.turnId, args.inFlight, args.reason, args.declared, args.held)
  } catch (err) {
    why = `session ${sessionId}: ${messageOf(err)}`
  }
  if (why === null) return
  const tries = RELAY_RETRY_MS.length + 1
  const wait = RELAY_RETRY_MS[attempt - 1]
  if (wait === undefined) {
    await logLine($, 'supervision', `relay: ${why} — try ${attempt} of ${tries}: tries exhausted, the turn end is not sent`)
    return
  }
  try {
    $.clock.after(wait, async () => {
      const done = await withDeadline(relayTurnEndTried($, args, attempt + 1), RELAY_BOUND_MS)
      if (isDegradedPass(done)) await logLine($, 'supervision', `relay: session ${sessionId}'s try ${attempt + 1} ${UNFINISHED}`)
    })
  } catch (err) {
    await logLine($, 'supervision', `relay: ${why} — try ${attempt} of ${tries}, and the next try cannot be armed: ${messageOf(err)}`)
    return
  }
  await logLine($, 'supervision', `relay: ${why} — try ${attempt} of ${tries}, again in ${wait / 1000} s`)
}

// The bound on each read of a delivery's facts (git's three and gh's one, run at once): inside the relay's.
const FACTS_BOUND_MS = 3000

// The gate's last answer ci-watch kept for a pull request, under the state root it shares with the
// scripts: a file it has not written is no reading.
function keptGate($: Host<'env' | 'fs'>): KeptGate {
  return async (repo, pr) => {
    const path = ciGatePath(await dataDir($), repo, String(pr))
    return await $.fs.exists(path) ? String(await $.fs.read(path)) : null
  }
}

// Whether a session of this role puts its operator questions into the round: an orchestrator, a
// coordinator and an auditor do, as one rule for every turn's end.
export function entersRound(role: string | null): boolean {
  return role === 'orchestrator' || role === 'coordinator' || role === 'auditor'
}

// The session's name, host pid and tty, with its row: the row's (the measure's walk named it), else
// a walk of its own when the row names no role, or an agent without its tty. `late`: that walk ran
// out of its bound.
export async function selfOf($: Host<'env' | 'fs' | 'process'>, sessionId: string): Promise<{ row: SessionRow | null; name: string | null; pid: string | null; tty: string | null; late: boolean }> {
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  if (row?.role && (row.role !== 'worker' || row.tty)) return { row, name: row.name, pid: row.pid ?? null, tty: row.tty ?? null, late: false }
  const walked = await walkWithinBound($, sessionId)
  return walked.known
    ? { row, name: walked.name, pid: walked.pid ?? row?.pid ?? null, tty: walked.tty ?? row?.tty ?? null, late: false }
    : { row, name: row?.name ?? null, pid: row?.pid ?? null, tty: row?.tty ?? null, late: walked.late }
}

// A session at rest this long has lost its prompt cache, and a turn rewrites it whole: a line that asks nothing of it
// waits for its next prompt. Not in a turn by its own host record, and its rest read from its last model call
// (lastCallAt): the record's status changes with no call made, so it dates the rest only when no call is read.
// Answers the rest once past that, else 0.
export const COLD_MS = 60 * 60_000

// The transcript's end read for the last model call: the entries a host writes after one reach 150 KB.
const CALL_TAIL_BYTES = 524288

// When the session's transcript holds its last model reply, undefined when none is read. Not its mtime: the host
// appends titles, modes and attachments with no call.
async function lastCallAt($: Host<'env' | 'fs' | 'process'>, sessionId: string): Promise<number | undefined> {
  const path = await transcriptPathOf($, sessionId)
  if (path === '') return undefined
  const tail = await $.process.run(['tail', '-c', String(CALL_TAIL_BYTES), path], { timeoutMs: FACTS_BOUND_MS, cwd: CHILD_CWD }).catch(() => null)
  for (const text of tail?.exitCode === 0 ? String(tail.stdout ?? '').split('\n').reverse() : []) {
    try {
      const line = JSON.parse(text) as { type?: unknown; isSidechain?: unknown; timestamp?: unknown; message?: { model?: unknown } } | null
      const at = Date.parse(String(line?.timestamp))
      if (line?.type === 'assistant' && line.isSidechain !== true && line.message?.model !== '<synthetic>' && !Number.isNaN(at)) return at
    } catch { /* the tail's first line is cut */ }
  }
  return undefined
}

export async function atRestPastCache($: Host<'env' | 'fs' | 'process'>, sessionId: string, now: number): Promise<number> {
  const read = async (path: string) => String(await $.fs.read(path).catch(() => ''))
  const pid = parseSessionRow(await read(`${await storeOf($)}/${sessionKey(sessionId)}`))?.pid
  const record = pid ? hostRecordOf(await read(`${await configDir($)}/sessions/${pid}.json`)) : null
  const rested = record?.since !== undefined && record.status !== 'busy' ? now - (await lastCallAt($, sessionId) ?? record.since) : 0
  return rested > COLD_MS ? rested : 0
}

// A turn's end, read and reported. The role comes from the session's row (the measure's
// walk named it), else from a walk of its own. An orchestrator's closing proposal goes to the
// coordinator: an entry of its round when it runs on this machine, else a file left for the pull
// of its machine (leaveProposal), with the row; an agent's status line to its orchestrator, found in the launcher's chains or
// else in the orchestrator its launch recorded (orchestratorOn), never in the turn's text; any
// other role, nothing.
// No line: a wait the session carried is cleared; nobody is sent anything: an agent that stays at rest is told to its
// orchestrator past the bound (resting.ts). Where that cannot serve (sendsSilence), its orchestrator is sent one report
// for the turn, with its last text cut at the cap, unless that very turn was already (key `no-status:<turn id>`). A line: written to the
// session's wait file, then reported unless this very one was already — the fingerprint
// is kept only once the entry is in place or the send is delivered. Nobody to send to: nothing
// is sent. A write that fails or a send refused is one log line; the turn's end is never held
// on it. The row itself is never written here.
// An operator wait waits on questions asked with `ask`, already in the round as their own objects:
// its wait is written, so its row shows it waiting, and no entry is entered or sent.
// An agent's turn without a status line that ended with work still in flight (`inFlight`, what the
// host listed at the stop) is no idle agent: nothing is sent; its next turn's end reports.
// An agent's turn the host ended in its own words (its limit or spend text, an API error: relay.ts stopInTail,
// read on the transcript's tail, else, the transcript unread, on the answer's wording) is sent as one stop line (relayStop), work in
// flight or not: nothing resumes it. Any other end that is no answer is read for that alone.
// Returns why this try sent nothing when a later one may (its own name not read in time, no
// orchestrator found, the send refused), for relayTurnEndTried; null when nothing is left to send.
// Each agent branch that sends nothing on purpose says so in one line.
export async function relayTurnEnd($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, answer: string, turnId: unknown, inFlight: readonly string[] | null = null, reason: string = 'answer',
  declared: { wait: DeclaredWait | null; handedOver: boolean } = { wait: null, handedOver: false }, held: HeldTurnEnd = { turn: relayMemory.turns }): Promise<string | null> {
  const sessionId = await $.session.id()
  // The deliveries counted when this try starts: one of its state made since, by another try, is its own.
  const seq = relayMemory.seq
  // The transcript's stop read at the first try that can, before the name, which a later try after
  // a new turn could no longer find there; a read that failed is read again while no new turn
  // started: after one, the tail is that turn's, whose own end sends its stop.
  const worded = hostStopOf(answer)
  const tailed = reason !== 'answer' || answer.trim() === '' || worded !== null
  if (tailed && held.stop === undefined && !movedOn(held)) {
    const read = await stopAtTail($, sessionId)
    if (read !== undefined) held.stop = read
  }
  const { row, name, pid, tty, late } = await selfOf($, sessionId)
  if (!name && late) return `session ${sessionId}'s own name was not read in time`
  const role = roleOf(name)
  const orchestrating = entersRound(role)
  if (!name || (!orchestrating && role !== 'worker')) {
    await logLine($, 'supervision', `relay: ${name ?? `session ${sessionId}`} sends nothing: not an agent`)
    return null
  }
  const nothing = async (why: string) => {
    if (role === 'worker') await logLine($, 'supervision', `relay: ${name} sends nothing: ${why}`)
    return null
  }
  if (role === 'worker') {
    const stop = tailed ? (held.stop === undefined ? worded : held.stop) : null
    if (stop) return relayStop($, sessionId, name, pid, tty, stop, turnId, held)
  }
  if (reason !== 'answer') return nothing(`its turn ended on ${reason}, and no stop was read`)
  // An agent's text goes up held to the verdict limit; an orchestrator's to the coordinator is never cut here.
  const whole = answer
  if (role === 'worker') answer = heldReport(answer)
  const wait = orchestrating ? declaredWait(declared.wait, answer) : parseStatus(answer)
  const before = await readWait($, sessionId)
  const relayed = before?.relayed ?? null
  // The id of the entry a remote coordinator acknowledged, kept while its fingerprint is.
  const relayedId = relayed !== null ? before?.relayed_id ?? null : null
  // A session that spawned its successor, once that successor confirmed the takeover: it holds the work, and the questions.
  const successor = role === 'orchestrator' && declared.handedOver ? await readSuccessor($, sessionId) : null
  if (successor) await handOver($, sessionId, successor)
  if (!wait && orchestrating) {
    // A try made after a turn started changes nothing: the wait and the proposal are that turn's.
    if (movedOn(held)) return null
    if (before?.waiting) await writeWait($, sessionId, { ...clearedWait(before), relayed, relayed_id: relayedId, name, pid })
    await leaveProposal($, sessionId, null)
    return null
  }
  // An agent's delivery is stamped at its turn's end, once for every try; any other end carries what was there, an
  // answered delivery's acknowledgment too.
  const unanswered = role === 'worker' && wait?.kind === 'delivered' && !(held.acknowledges && before?.unanswered === null)
    ? held.deliveredAt ??= new Date().toISOString() : before?.unanswered
  const patch = wait
    ? { ...waitPatch(before, wait, new Date().toISOString()), ...(unanswered === undefined ? {} : { unanswered }) }
    : before?.waiting ? clearedWait(before) : null
  if (patch && !movedOn(held)) await writeWait($, sessionId, { ...patch, relayed, relayed_id: relayedId, name, pid })
  if (orchestrating && !movedOn(held)) {
    await leaveProposal($, sessionId, wait?.kind === 'done' && patch ? roundEntry(sessionId, name, wait, patch.waiting_since!, new Date().toISOString()) : null)
  }
  // A state after a delivery told, in a turn that only took another agent's word in, is that delivery said again. Left
  // unsent, it still closes its session, and asks no second answer: only then is the wait given back what the send told.
  const restates = held.restates === true && typeof before?.relayed_at === 'string' && !namesWork(whole)
  const saidAgain = async (why: string) => {
    if (restates && before && patch && !movedOn(held)) {
      await writeWait($, sessionId, { ...patch, ...(before.unanswered === null ? { unanswered: null } : {}), delivered_head: before.delivered_head ?? null, relayed_at: before.relayed_at ?? null, relayed, relayed_id: relayedId, name, pid })
    }
    return nothing(why)
  }
  if (orchestrating && wait?.kind === 'operator') return null
  if (!wait && inFlight !== null && inFlight.length > 0) return nothing('its work is still in flight')
  if (!wait && !await sendsSilence($, name, tty, whole)) return nothing('no status line: told once it has rested past its bound')
  const key = wait ? fingerprint(wait) : noStatusKey(turnId, answer)
  let coordinator: Awaited<ReturnType<typeof coordinatorAddress>> = null
  if (role === 'worker' && movedOn(held) && relayMemory.sent.has(key)) return nothing('this state was relayed already')
  if (relayed === key) {
    // The fingerprint of a question whose entry the coordinator closed (its answer comes by a
    // message, which forgets nothing) or archived blocks nothing: only an entry still open does.
    if (!orchestrating || !wait || wait.kind !== 'done') return saidAgain('this state was relayed already')
    coordinator = await coordinatorAddress($)
    if (!coordinator?.local || await entryIsOpen($, roundEntryId(sessionId, wait))) return null
  } else if (orchestrating) {
    coordinator = await coordinatorAddress($)
  }
  // A coordinator on this machine reads its round: the wait is entered there, and its model
  // is not woken for it. The fingerprint is kept once the entry is in place, as a delivery's.
  if (coordinator?.local && wait && patch && !movedOn(held)) {
    const entry = roundEntry(sessionId, name, wait, patch.waiting_since!, new Date().toISOString())
    // A closing proposal entered again after its withdrawal reuses its id: the coordinator was not shown this one.
    await forgetShown($, entry.id)
    await changeEntry($, roundPath(await dataDir($), entry.id), () => entry)
    await writeWait($, sessionId, { ...patch, relayed: key, name, pid })
    return null
  }
  // A coordinator elsewhere reads the proposal and the row this machine left for its pull: nothing is sent.
  if (orchestrating) return null
  // A turn end with no status line writes no wait of its own: until it is sent, the send before it dates nothing, and
  // its delivery closes nothing (resting.ts).
  if (!wait && before && !movedOn(held)) await writeWait($, sessionId, { ...clearedWait(before), relayed_at: null, name, pid })
  const to = await orchestratorOn($, tty, name, 'relay')
  if (!to) return noOrchestrator($, sessionId, name, tty)
  /*
   * The figure is the host's own at this turn's end: the row is written by the measure, which
   * runs after the turn ends, so it still holds the turn before's figure (a gate crossed in this
   * turn went unsaid). The row answers only when the host has no figure.
   */
  const now = await $.session.usage().then(u => u.context, () => null)
  const figure = now && typeof now.tokens === 'number' && now.tokens > 0 && typeof now.percent === 'number'
    ? { tokens: now.tokens, percent: now.percent }
    : row && row.context_tokens > 0 ? { tokens: row.context_tokens, percent: row.context_percent } : null
  const context = figure ? `${figure.tokens.toLocaleString('en-US')} (${figure.percent}%)` : null
  /*
   * A delivery's facts are read on the repository, not taken from its report (relay.ts readDeliveryFacts),
   * in the session's own checkout: the module runs in another directory, and a read there said FALSE
   * CLAIM of clean deliveries (2026-11-15). A checkout the host does not name gives no facts line,
   * said in the log.
   */
  const checkout = wait?.kind === 'delivered' ? await $.session.root().then(root => root || $.session.cwd()).catch(() => '') : ''
  if (wait?.kind === 'delivered' && !checkout) await logLine($, 'supervision', `relay: ${name}'s checkout is unread: its delivery goes without facts`)
  const read = checkout
    ? await readDeliveryFacts((argv, timeoutMs) => $.process.run(argv, { timeoutMs: timeoutMs ?? FACTS_BOUND_MS, cwd: checkout }), whole, keptGate($))
    : null
  const facts = read && factsLine(read)
  const head = read && deliveredHead(read, before?.delivered_head ?? null)
  if (read && !head) await logLine($, 'delivered', `${name} records no head, so it is not closed on this delivery: ${facts}`)
  // A head told already is said again, or carries an answer: its own words are then its news, as they are when no head was read to vouch for it.
  const again = head !== null && head === before?.delivered_head
  if (again && restates) return saidAgain(`its delivery at ${head.slice(0, 7)} was told already, and only another agent wrote since`)
  const text = wait ? relayText(name, wait, patch!.waiting_since!, context, facts, head === null || again ? null : deliveryBrief(whole)) : noStatusText(name, context, answer)
  // Checked and taken with no wait between: two tries of one state never both send it. One that
  // finds it being sent tries again later; one that finds it delivered since it started sends nothing.
  if ((relayMemory.sent.get(key) ?? 0) > seq) return nothing('this state was relayed already')
  if (relayMemory.sending.has(key)) return `${name}'s same state is being sent by another try`
  relayMemory.sending.add(key)
  let sent: Awaited<ReturnType<typeof $.session.send>>
  try {
    sent = await $.session.send({ to, text })
    if (sent?.isDelivered) relayMemory.saidAt = Math.max(relayMemory.saidAt, held.turn)
    if (sent?.isDelivered) await markRelayed($, sessionId, { ...(patch ?? before), ...(head ? { delivered_head: head } : {}) }, key, name, pid, held)
  } finally {
    relayMemory.sending.delete(key)
  }
  if (sent?.isDelivered) return null
  return `not delivered to ${addressLabel(to)}: ${sent?.reason ?? 'no answer'} (${name}'s turn end)`
}

/*
 * Whether an agent's turn with no status line is sent at once all the same: its words carry a delivery's verdict line;
 * resting.ts never judges a resident agent; delivered.ts closes a review session only once a turn after its verdict is sent.
 */
async function sendsSilence($: Host<'env' | 'fs' | 'plugin' | 'process'>, name: string, tty: string | null, words: string): Promise<boolean> {
  if (verdictOf(words) !== null) return true
  const read = async (path: string) => String(await $.fs.read(path).catch(() => ''))
  const filesOf = async (dir: string) => (await $.fs.list(dir).catch(() => [])).map(entry => entry.name)
  const chains = `${await dataDir($)}/chains`
  for (const file of await filesOf(chains)) {
    if (file.endsWith('.jsonl') && parseChain(await read(`${chains}/${file}`)).some(one => one.resident && one.tty === tty)) return true
  }
  const prompts = `${await stateDir($)}/prompts`
  return await readingOfAgent(name.replace(REFERENCED, '').trim(), prompts, await filesOf(prompts), read) !== null
}

// The bytes of the transcript's end read for a stop the host wrote: its last lines, never the whole file.
const STOP_TAIL_BYTES = 65536

// The stop the session's transcript ends on (relay.ts stopInTail), null when it ends on none.
// Undefined when the transcript could not be read.
async function stopAtTail($: Host<'env' | 'fs' | 'process'>, sessionId: string): Promise<HostStop | null | undefined> {
  const path = await transcriptPathOf($, sessionId)
  if (path === '') return undefined
  const tail = await $.process.run(['tail', '-c', String(STOP_TAIL_BYTES), path], { timeoutMs: FACTS_BOUND_MS, cwd: CHILD_CWD }).catch(() => null)
  return tail && tail.exitCode === 0 ? stopInTail(String(tail.stdout ?? '')) : undefined
}

// An agent stopped by the host, told to its orchestrator in one line, once per stop (relay.ts
// stopKey in the wait file's `relayed`); a wait it carried is cleared. Nobody to tell, or a send
// refused, is the reason returned for a later try (relayTurnEndTried), which clears no wait once its
// session moved on (markRelayed).
async function relayStop($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui'>, sessionId: string, name: string,
  pid: string | null, tty: string | null, stop: HostStop, turnId: unknown, held: HeldTurnEnd): Promise<string | null> {
  const before = await readWait($, sessionId)
  const key = stopKey(turnId, stop)
  if (before?.relayed === key || (movedOn(held) && relayMemory.sent.has(key))) {
    await logLine($, 'supervision', `relay: ${name} sends nothing: this stop was relayed already`)
    return null
  }
  // A stop not yet sent dates nothing, as a turn end with no status line (relayTurnEnd).
  if (before && !movedOn(held)) await writeWait($, sessionId, { ...before, relayed_at: null, name, pid })
  const to = await orchestratorOn($, tty, name, 'relay')
  if (!to) return noOrchestrator($, sessionId, name, tty)
  const sent = await $.session.send({ to, text: stopText(name, stop) })
  if (!sent?.isDelivered) return `not delivered to ${addressLabel(to)}: ${sent?.reason ?? 'no answer'} (${name}'s stop)`
  await markRelayed($, sessionId, before?.waiting ? clearedWait(before) : before ?? {}, key, name, pid, held)
  return null
}

// Whether a turn has started since the held turn end: its wait is no longer the session's.
function movedOn(held: HeldTurnEnd): boolean {
  return relayMemory.turns !== held.turn
}

// A message of its orchestrator answers an agent's delivery: no other turn does, and the module's own lines answer nothing.
export async function answerDelivery($: Host<'clock' | 'env' | 'fs' | 'process' | 'session'>, e: Events['session.receive']): Promise<void> {
  if (e.agentId || !isPeerOrigin(e.origin) || typeof e.text !== 'string') return
  const { fromName, body } = deliveryOf(e.text)
  if (fromName !== null && roleOf(fromName) !== 'orchestrator') relayMemory.told = relayMemory.turns
  else relayMemory.asked = relayMemory.turns
  if (fromName === null || roleOf(fromName) !== 'orchestrator' || body.trimStart().startsWith('[module]')) return
  const sessionId = await $.session.id()
  const wait = await readWait($, sessionId)
  if (wait && wait.unanswered !== undefined) relayMemory.answered = true
  if (wait?.unanswered) await writeWait($, sessionId, { ...wait, unanswered: null })
}

// A turn end delivered: its key kept in memory, and written to the wait over `own` (the turn's
// own wait); once a turn has started since, over the wait read now, and only when no newer turn
// end wrote its key. Read after the send, so a send that outlasts a turn's start finds it. A write
// that fails is one line, and never a try again: what was delivered is never sent twice.
async function markRelayed($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>, sessionId: string, own: Partial<WaitRecord>, key: string,
  name: string, pid: string | null, held: HeldTurnEnd): Promise<void> {
  relayMemory.sent.set(key, ++relayMemory.seq)
  if (relayMemory.markedAt > held.turn) return
  relayMemory.markedAt = held.turn
  try {
    const over = movedOn(held) ? await readWait($, sessionId) : own
    // `relayed_at` dates the send: a review session is closed only after one made past its verdict (delivered.ts). A null
    // read once a turn has started is a later end's, still unsent: this earlier send leaves it.
    const dated = movedOn(held) && over?.relayed_at === null ? {} : { relayed_at: new Date().toISOString() }
    await writeWait($, sessionId, { ...(over ?? {}), relayed: key, ...dated, name, pid })
  } catch (err) {
    await logLine($, 'supervision', `relay: ${name}'s turn end was sent, its relayed mark not written: ${messageOf(err)}`)
  }
}

// The session's open entries moved to the successor that confirmed the takeover, within the bound.
async function handOver($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, sessionId: string, successor: LearntSuccessor): Promise<void> {
  const until = Date.now() + RELAY_BOUND_MS
  const done = await withDeadline(moveToSuccessor($, sessionId, successor), RELAY_BOUND_MS)
  if (isDegradedPass(done)) await logLine($, 'supervision', `round: did not finish within ${RELAY_BOUND_MS} ms`)
  else await tellSettled($, done, until)
}

// A question's « other answer » forgotten: its field and its note to answer in the session.
function forgetDraft(pane: PaneMemory, key: string): void {
  pane.other.delete(key)
  if (pane.writing === key) pane.writing = null
}

// Whether the round holds the entry of that id, open: a file absent, or in any other status, is not.
async function entryIsOpen($: Host<'env' | 'fs'>, id: string): Promise<boolean> {
  return parseRoundEntry(String(await $.fs.read(roundPath(await dataDir($), id)).catch(() => '')))?.status === 'open'
}

// A settled entry's fingerprint forgotten in its sender's wait file, so the same question asked
// again is entered again: the file is re-read and written back with `relayed` null only when it
// still holds that entry's own fingerprint (a later wait may have replaced it).
export async function forgetRelayed($: Host<'clock' | 'env' | 'fs' | 'process'>, entry: RoundEntry): Promise<void> {
  const now = await readWait($, entry.session)
  if (now && now.relayed === entryFingerprint(entry)) await writeWait($, entry.session, { ...now, relayed: null })
}

// The session's own name by its walk alone (its host's record, its launch name, its last rename):
// the name of a session whose row is not written yet, or was written by a walk that did not finish.
// `known` is false when the walk did not finish, the whole of it (the transcript's place included)
// held to the side-read bound, and a name null with `known` true is a session found unnamed.
export async function walkedName($: Host<'env' | 'fs' | 'process'>, sessionId: string): Promise<{ known: boolean; name: string | null }> {
  const walked = await withDeadline(walkWithinBound($, sessionId), await sideReadBoundMs($))
  return isDegradedPass(walked) ? { known: false, name: null } : { known: walked.known, name: walked.name }
}

// The role of the session: the name its row holds, else the name its walk reads.
export async function sessionRole($: Host<'env' | 'fs' | 'process'>, sessionId: string): Promise<string | null> {
  return roleOf(await sessionNameOf($, sessionId))
}

// The session's name: the one its row holds, else the one its walk reads, else, from a walk that did not finish, the host record's.
export async function sessionNameOf($: Host<'env' | 'fs' | 'process'>, sessionId: string): Promise<string | null> {
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  if (row?.name != null) return row.name
  const walked = await walkWithinBound($, sessionId)
  return walked.name ?? (walked.late ? await recordedName($, sessionId) : null)
}

// Whether the session is an orchestrator.
export async function isOrchestratorSession($: Host<'env' | 'fs' | 'process'>, sessionId: string): Promise<boolean> {
  return (await sessionRole($, sessionId)) === 'orchestrator'
}

// Why a closing proposal is withdrawn when its session's next turn starts.
export const WORKS_AGAIN = 'its sender works again'
// Why a closing proposal is withdrawn at its sender's hand-over, never moved to the successor.
export const HANDED_ON = 'its sender handed over: the successor works on'

// The open entries of a session withdrawn by their sender: a closing proposal once its session starts
// a turn again (WORKS_AGAIN) or hands over (HANDED_ON), every open entry of a session that ended, or
// that died with no successor learnt. Each leaves the pane and its count.
// `why` is the withdrawal's answer text; `kept` the entries left open. An entry the
// coordinator on this machine was shown is closed instead, its answer « withdrawn: <why> », and returned so the caller tells it once
// every write is done. Each withdrawal is one log line; one that cannot be written is one too,
// and the relay goes on.
async function withdrawStale($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, sessionId: string, why: string, kept?: (entry: RoundEntry) => boolean): Promise<Settled[]> {
  const settled: Settled[] = []
  for (const { path, entry } of await readRound($)) {
    if (entry.session !== sessionId || entry.status !== 'open' || kept?.(entry)) continue
    try {
      const shown = await closesItself($, entry.id)
      const at = new Date().toISOString()
      // Read again under the lock: a move to a successor or an answer in between is never overwritten.
      const done = await closeRound($, path, current => {
        const fresh = parseRoundEntry(current ?? '')
        return !fresh || fresh.status !== 'open' || fresh.session !== sessionId ? null : planWithdrawal(fresh, why, at, shown)
      }, { session: sessionId, name: entry.from, role: 'orchestrator' }, at, () => logLine($, 'supervision', `round: withdrawn by the sender: ${entry.id}`))
      if (done === null || 'error' in done) continue
      const answer = done.plan.entry['answer']
      if (shown && isRoundAnswer(answer)) settled.push({ entry, answer })
    } catch (err) {
      await logLine($, 'supervision', `round: ${messageOf(err)}`)
    }
  }
  return settled
}

// Every entry of the round on this machine, each with the file it was read from. A file that
// does not parse to an entry is skipped, never repaired; a temporary file is no entry yet. A
// directory that exists and cannot be listed is said in the log and read as empty; one never
// written is no failure — nothing was ever asked. `other` is handed the text of each file that is
// no entry, so a caller that also wants the questions asked with `ask` reads each file once.
export async function readRound($: Host<'env' | 'fs' | 'plugin' | 'process'>, other?: (text: string) => void): Promise<{ path: string; entry: RoundEntry }[]> {
  const dir = `${await dataDir($)}/${ROUND_DIR}`
  let listed: readonly { name: string; kind: string; mtimeMs?: number }[]
  try {
    listed = await $.fs.list(dir)
  } catch (err) {
    if (await $.fs.exists(dir).catch(() => true)) await logLine($, 'supervision', `round: cannot list ${dir}: ${messageOf(err)}`)
    return []
  }
  const stale = staleTemporaries(dir, listed, Date.now())
  if (stale.length > 0) await $.process.run(removeArgv(...stale), { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => undefined)
  const read: { path: string; entry: RoundEntry }[] = []
  for (const file of listed) {
    if (!file || file.kind !== 'file' || !file.name.endsWith('.json') || isTemporary(file.name)) continue
    const text = String(await $.fs.read(`${dir}/${file.name}`).catch(() => ''))
    const entry = parseRoundEntry(text)
    if (entry) read.push({ path: `${dir}/${file.name}`, entry })
    else other?.(text)
  }
  return read
}

const ROUND_STATUSES: readonly RoundEntry['status'][] = ['open', 'answered', 'withdrawn', 'closed']

// An entry file read back: the JSON of one entry, each field of its type, or nothing.
export function parseRoundEntry(text: string): RoundEntry | null {
  try {
    return roundEntryOf(JSON.parse(text))
  } catch {
    return null
  }
}

const ANSWER_BYS: readonly RoundAnswer['by'][] = ['pane', 'coordinator', 'tab', 'sender', 'message']
const isStatus = (value: unknown): value is RoundEntry['status'] => ROUND_STATUSES.some(status => status === value)

// An entry's answer, each field of its type, or undefined when it is none.
function roundAnswerOf(read: unknown): RoundAnswer | undefined {
  if (!isRecord(read)) return undefined
  const { text, by, at } = { text: read['text'], by: ANSWER_BYS.find(known => known === read['by']), at: read['at'] }
  if (!isText(text) || by === undefined || !isText(at)) return undefined
  const extra: Partial<RoundAnswer> = {}
  for (const key of ['author', 'evidence', 'typed', 'record', 'tab'] as const) {
    const value = read[key]
    if (value === undefined) continue
    if (!isText(value)) return undefined
    extra[key] = value
  }
  return { text, by, at, ...extra }
}

export function isRoundAnswer(value: unknown): value is RoundAnswer {
  return roundAnswerOf(value) !== undefined
}

// An entry's value, each field of its type, or nothing.
function roundEntryOf(e: unknown): RoundEntry | null {
  if (!isRecord(e)) return null
  const { id, from, session, since, question, at, blocks, recommendation, kind, status } = {
    id: e['id'], from: e['from'], session: e['session'], since: e['since'], question: e['question'], at: e['at'],
    blocks: e['blocks'], recommendation: e['recommendation'], kind: e['kind'], status: e['status'],
  }
  if (!isText(id) || !isText(from) || !isText(session) || !isText(since) || !isText(question) || !isText(at)) return null
  if (!isTextOrNull(blocks) || !isTextOrNull(recommendation) || !isRoundKind(kind) || !isStatus(status)) return null
  const choicesRead = e['choices']
  if (!Array.isArray(choicesRead)) return null
  const choices: RoundEntry['choices'] = []
  for (const c of choicesRead) {
    if (!isRecord(c) || !isText(c['letter']) || !isText(c['text'])) return null
    choices.push({ letter: c['letter'], text: c['text'] })
  }
  const answer = e['answer'] === null || e['answer'] === undefined ? null : roundAnswerOf(e['answer'])
  if (answer === undefined) return null
  const originRead = e['origin']
  const origin = originRead === undefined ? undefined
    : isRecord(originRead) && isText(originRead['machine']) && isText(originRead['address'])
      ? { machine: originRead['machine'], address: originRead['address'] }
      : null
  if (origin === null) return null
  const delivery = deliveryOfEntry(e['delivery'], origin !== undefined)
  if (delivery === null) return null
  const movedFrom = e['movedFrom']
  if (movedFrom !== undefined && !isText(movedFrom)) return null
  return {
    id, from, session, kind, since, blocks, question, choices, recommendation, status, at, answer,
    ...(e['urgent'] === true ? { urgent: true as const } : {}),
    ...(movedFrom !== undefined ? { movedFrom } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(delivery !== undefined ? { delivery } : {}),
  }
}

// An entry's delivery, when it carries one, its fields of their type and no other, the reason a
// text: beside an origin, its state one of a remote answer's and no answer stamp; without one, its
// state one of an answer's on this machine and the stamp of the answer it carries. Undefined when
// it carries none, null when it is malformed.
const DELIVERY_STATES: readonly RoundDelivery['state'][] = ['pending', 'sent', 'acked', 'failed']
const LOCAL_DELIVERY_STATES: readonly RoundDelivery['state'][] = ['pending', 'delivered', 'failed']
function deliveryOfEntry(d: unknown, remote: boolean): RoundDelivery | null | undefined {
  if (d === undefined) return undefined
  if (!isRecord(d)) return null
  const state = (remote ? DELIVERY_STATES : LOCAL_DELIVERY_STATES).find(known => known === d['state'])
  const { at, attempts, answerAt, reason } = { at: d['at'], attempts: d['attempts'], answerAt: d['answerAt'], reason: d['reason'] }
  const shaped = state !== undefined && (remote ? answerAt === undefined : isText(answerAt))
  if (!shaped || !isText(at) || typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 0) return null
  if (reason !== undefined && !isText(reason)) return null
  if (!Object.keys(d).every(key => ['state', 'at', 'attempts', 'answerAt', 'reason'].includes(key))) return null
  return { state, at, attempts, ...(isText(answerAt) ? { answerAt } : {}), ...(reason !== undefined ? { reason } : {}) }
}

// Where an orchestrator's reports go: the coordinator registered on this machine (coordinator.sh's
// record); null when none is, a coordinator elsewhere reading what this machine leaves for its
// pull (remote-pull.ts). A name recorded
// without its reference may be another session's too, one the host keeps for its remote control
// say, and the host refuses a send to a name several carry: the coordinator on this machine is
// then addressed by the session id the host's registry gives it.
export type CoordinatorTo = string | { sessionId: string }
export async function coordinatorAddress($: Host<'env' | 'fs'>): Promise<{ to: CoordinatorTo; name: string; local: true } | null> {
  const recordText = String(await $.fs.read(`${await stateDir($)}/coordinator.json`).catch(() => ''))
  const local = coordinatorOf(recordText)
  return local ? { to: REFERENCED.test(local) ? local : (await registeredSession($, local, recordText)) ?? local, name: local, local: true } : null
}

// A name that carries its session's reference, « Coord: ops [abc] »: no other session has it.
export const REFERENCED = / \[[^\]\s]+\]$/

// The session id of the one session on this machine that the host's registry (its sessions
// directory, one record per process) names so, the process the coordinator's record names when
// several do; null when none or several, or when the registry cannot be read. `exclude` is a
// session id left out of the candidates, and `pid` the process to choose among several, over
// the record's own.
async function registeredSession($: Host<'env' | 'fs'>, name: string, recordText: string, options: { exclude?: string; pid?: string | null } = {}): Promise<{ sessionId: string } | null> {
  let pid: string | null = options.pid ?? null
  try {
    const read: unknown = JSON.parse(recordText)
    const recorded = isRecord(read) ? read['pid'] : undefined
    if (pid === null && recorded !== undefined && recorded !== null && String(recorded) !== '') pid = String(recorded)
  } catch { /* coordinatorOf read it already */ }
  const dir = `${await configDir($)}/sessions`
  const named: { pid: string; sessionId: string }[] = []
  try {
    for (const file of await $.fs.list(dir)) {
      if (!file || file.kind !== 'file' || !file.name.endsWith('.json')) continue
      try {
        const record = registryRecord(String(await $.fs.read(`${dir}/${file.name}`)))
        if (record !== null && sameName(record.name, name) && record.sessionId !== options.exclude) named.push({ pid: String(record.pid ?? ''), sessionId: record.sessionId })
      } catch { /* a record being written, or gone: not this one */ }
    }
  } catch {
    return null
  }
  const chosen = named.length > 1 && pid !== null ? named.filter(record => record.pid === pid) : named
  const [only] = chosen
  return chosen.length === 1 && only ? { sessionId: only.sessionId } : null
}

// Two session names are one name in the house shape: a session that ran as `Orch : x` is `Orch: x` now.
function sameName(registered: unknown, name: string): boolean {
  return typeof registered === 'string' && currentSessionName(registered) === currentSessionName(name)
}

// A name the host refuses as several sessions' is sent once more to the one the refusal places on
// this machine, by its reference, when it names exactly one.
async function sendTo($: Host<'session'>, to: CoordinatorTo, text: string): Promise<SessionSendResult> {
  const sent = await $.session.send({ to, text })
  if (sent?.isDelivered || typeof to !== 'string') return sent
  const here = String(sent.reason ?? '').split('\n').flatMap(line => line.match(/^\s*(.+ \[[^\]\s]+\]) — .*\bon this machine\b/)?.[1] ?? [])
  const [only] = here
  return here.length === 1 && only !== undefined && only !== to ? $.session.send({ to: only, text }) : sent
}

// A recipient as a log line names it.
function addressLabel(to: CoordinatorTo): string {
  return typeof to === 'string' ? to : `session ${to.sessionId}`
}

// A successor's « takeover confirmed », recorded by an orchestrator only, over any successor
// recorded before it: its session id when this machine's registry names it alone, else its name
// and address. At « takeover confirmed » the predecessor and its successor carry one name, so
// the receiving session's own record is left out of the candidates, and the process id the
// reply address carries (`uds:/…/<pid>.sock`) chooses among the several that remain.
async function learnSuccessor($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, learnt: LearntSuccessor): Promise<LearntSuccessor | null> {
  const sessionId = await $.session.id()
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  if (roleOf(row?.name ?? null) !== 'orchestrator') return null
  const session = (await registeredSession($, learnt.name, '', { exclude: sessionId, pid: successorPid(learnt) }))?.sessionId ?? null
  await writeAtomic($, `${await storeOf($)}/${successorKey(sessionId)}`, JSON.stringify({ ...learnt, session }) + '\n')
  await logLine($, 'supervision', `round: successor learnt: ${learnt.name}${session ? ` (session ${session})` : ''}`)
  return { ...learnt, session }
}

// The process id a successor's reply address carries (`uds:/…/<pid>.sock`), or none.
function successorPid(successor: LearntSuccessor): string | null {
  return successor.from?.match(/\/(\d+)\.sock$/)?.[1] ?? null
}

export async function readSuccessor($: Host<'env' | 'fs'>, sessionId: string): Promise<LearntSuccessor | null> {
  return parseSuccessor(String(await $.fs.read(`${await storeOf($)}/${successorKey(sessionId)}`).catch(() => '')))
}

// The name a session that ended with no successor learnt passes its open questions on to, or null
// when they are withdrawn: a session of that name stands in the registry besides it (a succession
// of an auditor or a coordinator, which confirms no takeover; an orchestrator's successor is the one
// it learnt), or it was asked to pause (pausedKey): its wake is a session of that name. A session
// ended for good, with neither, withdraws them.
async function heldByName($: Host<'env' | 'fs'>, sessionId: string, name: string): Promise<LearntSuccessor | null> {
  const text = String(await $.fs.read(`${await storeOf($)}/${pausedKey(sessionId)}`).catch(() => ''))
  const mark = parseJson(text)
  const pastMove = isRecord(mark) && mark['moved'] === true && !(Date.now() - Date.parse(String(mark['at'])) < PAUSE_HOLD_MS)
  const paused = text !== '' && !pastMove
  if (!paused && (roleOf(name) === 'orchestrator' || !(await registeredSession($, name, '', { exclude: sessionId })))) return null
  return { name: currentSessionName(name), from: null, session: null, at: new Date().toISOString() }
}

// The session's open entries rewritten in place for its successor: its session and name become
// theirs and the status stays open. The successor's own fingerprint is left as it is. Each move
// is one log line; one that cannot be written is one too, and the others go on. A closing
// proposal is withdrawn instead (HANDED_ON): the one settlement the coordinator is told of.
async function moveToSuccessor($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, sessionId: string, successor: LearntSuccessor, byName = false): Promise<Settled[]> {
  // A successor the registry did not name alone at its « takeover confirmed » is looked up again:
  // its record may have landed since. One still unnamed is drawn on its name (hostedSuccessors).
  // A move by name alone (`byName`, heldByName) names no session: the one that takes it is judged live.
  const session = byName ? '' : successor.session ?? (await registeredSession($, successor.name, '', { exclude: sessionId, pid: successorPid(successor) }))?.sessionId ?? ''
  // A closing proposal is never handed on: the successor works, so the orchestration is not done.
  const settled = await withdrawStale($, sessionId, HANDED_ON, entry => entry.kind !== 'done')
  for (const { path, entry } of await readRound($)) {
    if (entry.session !== sessionId || entry.status !== 'open' || entry.kind === 'done') continue
    try {
      const written = await changeEntry($, path, fresh =>
        !fresh || fresh.status !== 'open' || fresh.session !== sessionId ? null : { ...fresh, session, from: successor.name, movedFrom: sessionId })
      if (written) await logLine($, 'supervision', `round: moved to the successor ${successor.name}: ${entry.id}`)
    } catch (err) {
      await logLine($, 'supervision', `round: ${messageOf(err)}`)
    }
  }
  // The questions asked with `ask` follow, their asker now the successor.
  await moveAsked($, sessionId, { session, name: successor.name })
  return settled
}

// The host name, read once per module load: the machine label a row carries.
let machine: string | null = null
export async function machineOf($: Host<'process'>): Promise<string> {
  if (machine === null) {
    const run = await $.process.run(['hostname', '-s'], { timeoutMs: 2000, cwd: CHILD_CWD }).catch(() => null)
    machine = machineLabel(run?.exitCode === 0 ? String(run.stdout ?? '') : '')
  }
  return machine
}

// The pull requests in flight of one session, read from the state dir's ci-watch directory.
// Every file name listed (at most CI_WATCH_LIST_CAP) is kept, so a base log is seen wherever it
// sits in the listing; the watches owned are looked for among at most CI_WATCH_READ_CAP still in
// flight, the newest first. One search names the owner files that hold the session's id: a read of
// each is a call to the host, and their sum passed the deck's bound on a loaded machine. A
// directory that cannot be read means no pull request, never a failure.
const CI_WATCH_LIST_CAP = 4096
const CI_WATCH_READ_CAP = 256
async function prsOf($: Host<'env' | 'fs' | 'plugin' | 'process'>, sessionId: string, repo: string | null): Promise<string[]> {
  const dir = `${await dataDir($)}/ci-watch`
  const entries: { name: string; kind: string; mtimeMs?: number }[] = await $.fs.list(dir).catch(() => [])
  const files = entries.slice(0, CI_WATCH_LIST_CAP).filter(entry => entry?.kind === 'file')
  const names = files.map(entry => entry.name)
  const listed = new Set(names)
  const watches = files
    .filter(entry => watchNumberOf(entry.name) !== null && !listed.has(entry.name.replace(/\.log$/, '-base.log')))
    .sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
    .slice(0, CI_WATCH_READ_CAP)
  if (watches.length === 0) return []
  const found = await $.process.run(['grep', '-rlxF', '--include=*.log.session', '-e', sessionId, dir], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
  // grep answers 1 when no file holds the id: a search that failed is said, or the list it empties reads as no watch.
  if (!found || found.exitCode > 1) await logLine($, 'supervision', `pull requests: the owner search of ${dir} failed: the watches of session ${sessionId} may be left out`)
  const owned = new Set(String(found?.stdout ?? '').split('\n').map(path => path.slice(path.lastIndexOf('/') + 1)))
  const owners = new Map(watches.filter(entry => owned.has(`${entry.name}.session`)).map(entry => [entry.name, sessionId]))
  return prsInFlight(names, owners, sessionId, repo)
}

// The pull requests an orchestrator's row lists: those its own ci-watch files cover, and the open ones its
// dispatch record holds (the row's `unattended.open`, set at its last turn end), each once, as `owner/name#n`,
// sorted and cut to the row's cap. A successor owns none of its predecessor's watches; the record is what it keeps.
async function pullRequestsOf($: Host<'env' | 'fs' | 'plugin' | 'process'>, sessionId: string, row: SessionRow): Promise<string[]> {
  return capPrs([...await prsOf($, sessionId, row.repo), ...(row.unattended?.open ?? []).filter(prShaped)])
}

// An orchestrator's row, for a coordinator on another machine (remote-row.ts): left under its data
// root (leaveRow), where that machine's pull reads it, at each turn's end and start with the figures
// the host has at that instant. A coordinator on this machine reads the store itself.
export async function leaveOwnRow($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string): Promise<void> {
  const store = await storeOf($)
  const stored = parseSessionRow(String(await $.fs.read(`${store}/${sessionKey(sessionId)}`).catch(() => '')))
  if (stored?.role !== 'orchestrator') return
  const read = await withShown($, sessionId, stored)
  if (await coordinatorReadsHere($)) return
  const prs = await pullRequestsOf($, sessionId, read)
  const listed = livePids(await $.process.run(['ps', '-A', '-o', 'pid=,stat=,tty='], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null))
  const fleet = await fleetOf($, read, (await $.env.get('HOME') ?? '').replace(/\/+$/, ''), listed, new Set())
  const waitText = String(await $.fs.read(`${store}/${waitKey(sessionId)}`).catch(() => ''))
  const fill = await hostFill($)
  // The reading is the one of this instant: its stamp is now, not the last measure's.
  const measured = { ...read, updated_at: new Date().toISOString(), ...(fill ? { context_tokens: fill.tokens, context_percent: fill.percent, window: fill.window } : {}) }
  // The home server it runs in travels too: the coordinator's machine opens its view (remote-view.ts).
  // What it waits on while none of its agents works: the receiver says an orchestration stands still on it, so an
  // agent busy or not read (a list that did not finish) leaves it out; its questions in prose travel all the same.
  const standing = fleet.views !== undefined && !fleet.views.some(agent => agent.status === 'busy')
  const shown: Shown = { ...(read.prose ? { prose: read.prose } : {}), ...(standing && read.awaits ? { awaits: read.awaits } : {}), ...(read.fast ? { fast: true } : {}) }
  const row = remoteRowOf(withWait(measured, waitText), await machineOf($), prs, openQuestions(parseWaitRecord(waitText)), fleet, homeOf(await $.env.get('TMUX')))
  if (row) {
    await leaveRow($, row)
    await leaveShown($, row.name, shownOf(shown))
    await leaveWorkers($, row.name, workersOf(fleet.views ?? [], standing))
  }
}

// The workers file left again from the agents read now, with no turn of the orchestrator: a worker's wait on the operator
// ends at its own tab, and nothing tells its idle orchestrator. A coordinator on this machine reads the store: nothing is left.
async function refreshLeftWorkers($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string, own: SessionRow, name: string): Promise<void> {
  if (await coordinatorReadsHere($)) return
  const read = await withShown($, sessionId, own)
  const listed = livePids(await $.process.run(['ps', '-A', '-o', 'pid=,stat=,tty='], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null))
  const fleet = await fleetOf($, read, (await $.env.get('HOME') ?? '').replace(/\/+$/, ''), listed, new Set())
  const standing = fleet.views !== undefined && !fleet.views.some(agent => agent.status === 'busy')
  await leaveWorkers($, name, workersOf(fleet.views ?? [], standing))
}

// What the workers of the orchestrator show the pane, left beside its row for the pull (WORKERS_LEFT_DIR), a file of its own
// as for leaveShown. No worker to show, or none read, removes the file. A failure is one log line: the next turn's end leaves it again.
async function leaveWorkers($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>, name: string, workers: readonly RemoteWorker[]): Promise<void> {
  const path = `${await dataDir($)}/${WORKERS_LEFT_DIR}/${rowLeftName(name)}`
  if (workers.length === 0) {
    if (await $.fs.exists(path).catch(() => false)) await $.process.run(['rm', '-f', path], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
    return
  }
  await writeAtomic($, path, leftWorkersText(name, workers)).catch((err: unknown) => logLine($, 'supervision', `row: what its workers show not left for the pull: ${messageOf(err)}`))
}

// What the workers of a remote orchestrator show the pane, read on its machine, kept beside its row in this store
// (REMOTE_WORKERS_DIR). None removes the file.
export async function keepRemoteWorkers($: Host<'clock' | 'env' | 'fs' | 'process'>, name: string, workers: readonly RemoteWorker[] | null): Promise<void> {
  const path = `${await storeOf($)}/${remoteWorkersKey(name)}`
  if (workers === null) {
    if (await $.fs.exists(path).catch(() => false)) await $.process.run(removeArgv(path), { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
    return
  }
  await writeAtomic($, path, JSON.stringify({ workers }) + '\n')
}

// What the session shows the pane, left beside its row for the pull (SHOWN_LEFT_DIR), a file of its own: the row's
// line is the one a coordinator of an earlier release reads, and it refuses a line with a field it does not know.
// Nothing to show removes the file. A failure is one log line: the next turn's end leaves it again.
async function leaveShown($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>, name: string, shown: Shown | null): Promise<void> {
  const { fast, ...rest } = shown ?? {}
  await leaveShownFile($, rowLeftName(name), name, Object.keys(rest).length > 0 ? rest : null)
  await leaveShownFile($, fastLeftName(name), name, fast ? { fast } : null)
}

async function leaveShownFile($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>, file: string, name: string, shown: Shown | null): Promise<void> {
  const path = `${await dataDir($)}/${SHOWN_LEFT_DIR}/${file}`
  if (shown === null) {
    if (await $.fs.exists(path).catch(() => false)) await $.process.run(['rm', '-f', path], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
    return
  }
  await writeAtomic($, path, leftShownText(name, shown)).catch((err: unknown) => logLine($, 'supervision', `row: what it shows not left for the pull: ${messageOf(err)}`))
}

// What a remote orchestrator shows the pane, read on its machine, kept beside its row in this store
// (REMOTE_SHOWN_DIR): a directory no earlier release reads. None removes the file.
export async function keepRemoteShown($: Host<'clock' | 'env' | 'fs' | 'process'>, name: string, shown: Shown | null): Promise<void> {
  const path = `${await storeOf($)}/${remoteShownKey(name)}`
  if (shown === null) {
    if (await $.fs.exists(path).catch(() => false)) await $.process.run(removeArgv(path), { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
    return
  }
  await writeAtomic($, path, JSON.stringify(shown) + '\n')
}

// The row left where the coordinator's machine reads it over ssh (remote-pull.ts). A write that
// fails is one log line: the next turn's end leaves it again.
async function leaveRow($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>, row: RemoteRow): Promise<void> {
  const path = `${await dataDir($)}/${ROWS_LEFT_DIR}/${rowLeftName(row.name)}`
  await writeAtomic($, path, JSON.stringify(row) + '\n').catch((err: unknown) => logLine($, 'supervision', `row: not left for the pull: ${messageOf(err)}`))
}

/*
 * The row this orchestrator left for the pull, stamped again when it is older than ROW_REFRESH_MS: an
 * idle session measures no turn, and a row past the stale bound is no longer read, nor anything
 * waiting for it carried. Run on the inbox's timer, which a session whose coordinator is not on
 * this machine keeps armed (remote-asked.ts): module code, no turn.
 */
export async function refreshLeftRow($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, now = Date.now()): Promise<void> {
  const sessionId = await $.session.id()
  const own = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  if (own?.role !== 'orchestrator' || !own.name) return
  const path = `${await dataDir($)}/${ROWS_LEFT_DIR}/${rowLeftName(own.name)}`
  const left = parseRemoteRow(`${ROW_MARKER}${String(await $.fs.read(path).catch(() => ''))}`)
  if (left === null) return
  // What its workers show changes with no turn of its own (a dialog answered at the worker's tab): read again at each tick.
  await refreshLeftWorkers($, sessionId, own, own.name)
  if (now - Date.parse(left.updated_at) < ROW_REFRESH_MS) return
  await writeAtomic($, path, JSON.stringify({ ...left, updated_at: new Date(now).toISOString() }) + '\n')
    .catch((err: unknown) => logLine($, 'supervision', `row: the left row not stamped again: ${messageOf(err)}`))
}

/*
 * The closing proposal of a session whose coordinator is not on this machine, left under its data
 * root for that coordinator's pull (remote-pull.ts), one file per entry: written while its wait is
 * the proposal, and every other file of the session's removed, so that none is left once its wait
 * is no longer one. A coordinator on this machine reads its round: nothing is left. A write that
 * fails is one log line.
 */
async function leaveProposal($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>, sessionId: string, entry: RoundEntry | null): Promise<void> {
  if (await coordinatorReadsHere($)) return
  const dir = `${await dataDir($)}/${ENTRIES_LEFT_DIR}`
  const own = `${sessionId.replace(/[^A-Za-z0-9._-]/g, '_')}-`
  const kept = entry === null ? null : `${entry.id}.json`
  for (const file of await $.fs.list(dir).catch((): FsEntry[] => [])) {
    if (file.kind !== 'file' || !file.name.startsWith(own) || file.name === kept) continue
    await $.process.run(['rm', '-f', `${dir}/${file.name}`], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
  }
  if (entry === null) return
  await writeAtomic($, `${dir}/${kept}`, JSON.stringify(leftEntry(entry, await machineOf($))) + '\n')
    .catch((err: unknown) => logLine($, 'supervision', `relay: the closing proposal not left for the pull: ${messageOf(err)}`))
}

// The entries left on another machine this module said it enters nowhere, each said once.
const refusedEntries = new Set<string>()

/*
 * A closing proposal an orchestrator of another machine left for the pull (leaveProposal), entered
 * in this round with where it came from, and the pane and deck drawn again. The same proposal read
 * again, its wait's start unchanged, is never entered twice, whatever became of it since. One that
 * is no closing proposal of this release's shape is said once and entered nowhere.
 */
export async function enterLeftEntry($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, machine: string, object: Record<string, unknown>): Promise<void> {
  const left = parseLeftEntry(object)
  if (left === null || left.entry.kind !== 'done') {
    const key = `${machine}:${String(object['id'])}`
    if (!refusedEntries.has(key)) await logLine($, 'supervision', `round: an entry left on ${machine} is no closing proposal this module reads (${String(object['id']).slice(0, 80)}): entered nowhere`)
    refusedEntries.add(key)
    return
  }
  const path = roundPath(await dataDir($), left.entry.id)
  // Its entry settled and archived (round-archive) is the same proposal still: never entered again.
  const archived = [path, ...ARCHIVE_DIRS.map(dir => path.replace(/\/([^/]+)$/, `/${dir}/$1`))]
  for (const at of archived) {
    if (parseRoundEntry(String(await $.fs.read(at).catch(() => '')))?.since === left.entry.since) return
  }
  await changeEntry($, path, () => ({ ...left.entry, origin: { machine: left.machine, address: sshAddress(machine) } }))
  await logLine($, 'supervision', `round: entered from ${left.machine}: ${left.entry.id}`)
  await refreshDeck($)
  $.ui.invalidate('ui.render')
}

// Where round-archive moves a settled entry, under the round: closed and answered, then withdrawn.
const ARCHIVE_DIRS = ['archive', 'archive/withdrawn']

// The words a closing proposal its sender took back is withdrawn with.
export const TAKEN_BACK = 'its sender took it back'

/*
 * The closing proposals of `machine` entered here and still open whose file is no longer left there
 * (`left`, the ids its pull read whole): taken back by their sender (leaveProposal), at a turn that
 * no longer waits on them or at its session's end, so withdrawn by it, as one on this machine is, and
 * told to the coordinator here when it was shown them. Each once: a withdrawn entry is no longer open.
 */
export async function withdrawTakenBack($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, machine: string, left: ReadonlySet<string>): Promise<void> {
  const from = sshAddress(machine)
  const gone = (entry: RoundEntry) => entry.status === 'open' && entry.kind === 'done' && entry.origin?.address === from && !left.has(entry.id)
  const sessions = new Set((await readRound($)).filter(({ entry }) => gone(entry)).map(({ entry }) => entry.session))
  for (const session of sessions) {
    await tellSettled($, await withdrawStale($, session, TAKEN_BACK, entry => !gone(entry)), Date.now() + RELAY_BOUND_MS)
  }
  if (sessions.size > 0) $.ui.invalidate('ui.render')
}

// The row an orchestrator left for the pull goes at its session end, unless a live session of that
// name still runs here: a later session of an older module would be written requests it drops.
async function forgetLeftRow($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, name: string | null | undefined): Promise<void> {
  if (!name || Object.values(await readSessions($)).some(row => row.name === name)) return
  await $.process.run(['rm', '-f', `${await dataDir($)}/${ROWS_LEFT_DIR}/${rowLeftName(name)}`, `${await dataDir($)}/${SHOWN_LEFT_DIR}/${rowLeftName(name)}`, `${await dataDir($)}/${SHOWN_LEFT_DIR}/${fastLeftName(name)}`, `${await dataDir($)}/${WORKERS_LEFT_DIR}/${rowLeftName(name)}`], { timeoutMs: 5000, cwd: CHILD_CWD })
}

// A remote row written into the store under its lock. `onlyNewer`: kept only when no row of that
// name is held stamped as late or later, as a row read over ssh again and again is.
export async function keepRemoteRow($: Host<'clock' | 'env' | 'fs' | 'process'>, row: RemoteRow, onlyNewer = false): Promise<void> {
  const path = `${await storeOf($)}/${remoteKey(row.name)}`
  const io = storeIo($)
  await withLockOver(io, path, async () => {
    if (onlyNewer) {
      const held = parseRemoteRow(`${ROW_MARKER}${await io.read(path) ?? ''}`)
      if (held && Date.parse(held.updated_at) >= Date.parse(row.updated_at)) return
    }
    await writeAtomicOver(io, path, JSON.stringify(row) + '\n')
  })
}

/*
 * The rows read on `machine` that its orchestrators no longer leave there: a session that ends
 * there takes its left files with it (forgetLeftRow), so a close or a pause on that machine writes
 * no end here but this one, which the pull's whole reading says. Only a row first read over this
 * machine's pull (seenOn) is ended, with what it showed: one written here by other means is not
 * this reading's to judge. `left` holds every name read there, stale or not.
 */
export async function endGoneRows($: Host<'clock' | 'env' | 'fs' | 'process' | 'ui'>, machine: string, left: ReadonlySet<string>): Promise<void> {
  const store = await storeOf($)
  const entries: { name: string; kind: string }[] = await $.fs.list(`${store}/${REMOTE_ROWS_DIR}`).catch(() => [])
  const io = storeIo($)
  let ended = 0
  for (const entry of entries.slice(0, REMOTE_READ_CAP)) {
    if (!entry || entry.kind !== 'file' || isTemporary(entry.name) || entry.name.endsWith(STORE_CONTRACT.lock_suffix)) continue
    const path = `${store}/${REMOTE_ROWS_DIR}/${entry.name}`
    const row = parseRemoteRow(`${ROW_MARKER}${String(await $.fs.read(path).catch(() => ''))}`)
    if (row === null || left.has(row.name)) continue
    const seen: unknown = await $.fs.read(`${store}/${seenKey(row.name)}`).then(text => JSON.parse(String(text)), () => null)
    if (!isRecord(seen) || seen['machine'] !== machine) continue
    await withLockOver(io, path, () => io.run(removeArgv(path, `${store}/${remoteShownKey(row.name)}`, `${store}/${remoteWorkersKey(row.name)}`))).catch(() => null)
    ended++
  }
  if (ended > 0) $.ui.invalidate('ui.render')
}

// The context fill as the host states it at this instant, none when it states none.
async function hostFill($: Host<'session'>): Promise<{ tokens: number; percent: number; window: number } | null> {
  try {
    const { context } = await $.session.usage()
    const { tokens, percent, window } = context ?? {}
    return typeof tokens === 'number' && tokens > 0 && typeof percent === 'number' && typeof window === 'number' && window > 0 ? { tokens, percent, window } : null
  } catch {
    return null
  }
}

// What the pane says of an answer its sender's tab had settled first.
export const ALREADY_ANSWERED = 'already answered in its own tab'

// The rows received from other machines, each checked again as it is read; only a dead one
// (isDeadRow) is removed, and one this release cannot read stays, never returned. A row met not live
// is read again under the lock its writer takes (keepRemoteRow), and removed only when it is dead then:
// a sender's newer row landing between the first read and the removal, or a read that failed once,
// never loses a live row.
const REMOTE_READ_CAP = 64
export async function readRemoteRows($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>): Promise<RemoteRow[]> {
  const dir = `${await storeOf($)}/${REMOTE_ROWS_DIR}`
  const entries: { name: string; kind: string }[] = await $.fs.list(dir).catch(() => [])
  const rows: RemoteRow[] = []
  const now = Date.now()
  const live = (text: string | undefined) => {
    const row = text === undefined ? null : parseRemoteRow(`${ROW_MARKER}${text}`)
    return row && !isRemoteStale(row, now, REMOTE_STALE_AFTER_MS) ? row : null
  }
  const io = storeIo($)
  for (const entry of entries.slice(0, REMOTE_READ_CAP)) {
    if (!entry || entry.kind !== 'file' || isTemporary(entry.name) || entry.name.endsWith(STORE_CONTRACT.lock_suffix)) continue
    const path = `${dir}/${entry.name}`
    const row = live(await io.read(path).catch(async (err: unknown) => {
      await logLine($, 'supervision', `remote row ${entry.name} not read: ${messageOf(err)}`)
      return undefined
    }))
    if (row) { rows.push(row); continue }
    const kept = await withLockOver(io, path, async () => {
      const text = await io.read(path)
      const again = live(text)
      if (!again && text !== undefined && isDeadRow(text, now, REMOTE_STALE_AFTER_MS)) await io.run(removeArgv(path))
      return again
    }, { tries: 5 }).catch(() => null)
    if (kept) rows.push(kept)
  }
  return withRemoteWorkersRead($, await withRemoteShown($, rows))
}

// The rows with what each shows the pane, from its file beside them in the store (keepRemoteShown); a file that
// cannot be read or is not what a row shows leaves its row as it is.
async function withRemoteShown($: Host<'env' | 'fs'>, rows: readonly RemoteRow[]): Promise<RemoteRow[]> {
  const store = await storeOf($)
  return Promise.all(rows.map(async row => {
    const text = String(await $.fs.read(`${store}/${remoteShownKey(row.name)}`).catch(() => ''))
    let object: unknown
    try { object = JSON.parse(text) } catch { return row }
    const read = isRecord(object) ? parseLeftShown({ name: row.name, ...object }) : null
    return read ? { ...row, shown: read.shown } : row
  }))
}

// The rows with the workers each one's orchestrator shows, from its file beside them in the store (keepRemoteWorkers); a file
// that cannot be read or is not what a row's workers show leaves its row as it is.
async function withRemoteWorkersRead($: Host<'env' | 'fs'>, rows: readonly RemoteRow[]): Promise<RemoteRow[]> {
  const store = await storeOf($)
  return Promise.all(rows.map(async row => {
    const text = String(await $.fs.read(`${store}/${remoteWorkersKey(row.name)}`).catch(() => ''))
    let object: unknown
    try { object = JSON.parse(text) } catch { return row }
    const read = isRecord(object) ? parseLeftWorkers({ name: row.name, ...object }) : null
    return read ? { ...row, workers: read.workers } : row
  }))
}

// The machine's deck (deck.ts): the store, the remote rows, the round (its entries and its questions
// asked with `ask`), the chains and the sleepers read once and written to the data root's
// deck.json, only when it is news against
// the file as it stands, whichever session wrote it last: every session of the machine computes
// the same view of the same store, so a view another one already wrote is not written again, and
// the stamp's refresh (DECK_REFRESH_MS) is the machine's, not each session's. Bounded by its
// callers and never a failure of theirs: a deck that cannot be written is one log line, and the
// next change writes it.
export async function writeDeck($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>): Promise<void> {
  const state = await dataDir($)
  const open = await readOpenSessions($)
  const { local, remote, sessions } = open
  const chainDir = `${state}/chains`
  const listed: readonly { name: string; kind: string; mtimeMs?: number }[] = await $.fs.list(chainDir).catch(() => [])
  const chains = []
  for (const entry of listed) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.jsonl')) continue
    chains.push({ name: entry.name, mtimeMs: entry.mtimeMs ?? 0, text: String(await $.fs.read(`${chainDir}/${entry.name}`).catch(() => '')) })
  }
  const prs = new Map<string, string[]>()
  for (const [key, row] of Object.entries(local)) {
    if (row.role === 'orchestrator') prs.set(key, await pullRequestsOf($, key.slice('sessions/'.length), row))
  }
  const asked: Asked[] = []
  const entries = await readRound($, text => {
    const entry = parseAsked(text)
    if (entry) asked.push(entry)
  })
  const now = Date.now()
  const deck = deckOf({
    machine: await machineOf($), now, local, chains, prs,
    remote, sessions,
    // The relay's entries and the questions asked with `ask`, each its own object in the round; one
    // his prompt claimed in its asker's tab is gone from the round, as the pane and the wake read it.
    round: [...entries.map(read => read.entry), ...asked.filter(entry => !entry.claimed).map(askedAsEntry)],
    waiting: (await readWaiting($, { open, asked })).entries,
    sleepingText: String(await $.fs.read(`${await stateDir($)}/sleeping.json`).catch(() => '')),
    gate: await gateEnv($),
  })
  const path = `${state}/${DECK_FILE}`
  if (!deckIsNews(deck, writtenDeck(String(await $.fs.read(path).catch(() => ''))), now)) return
  await writeAtomic($, path, deckText(deck))
}

// The deck a file holds, with the time it was generated, or null when it holds none of this version.
function writtenDeck(text: string): { deck: Deck; at: number } | null {
  const deck = parseDeck(text)
  const at = Date.parse(deck?.generated_at ?? '')
  return deck && Number.isFinite(at) ? { deck, at } : null
}

// The session's own usage (usage.ts): its transcript and its subagents', never another
// session's, booked in module memory across reads so each one reads only the bytes appended
// since the last. The read runs detached from the hook that starts it (refreshDeck), one at a
// time per process: no hook waits on it, the deck written meanwhile carries the rows as they
// stand, and when the read completes it publishes the usage in the session's row and writes
// the deck again. A hook arriving while one runs starts none: the next hook's read takes
// whatever was appended meanwhile.
type OwnBook = { id: string; main: string | null | undefined; missedAt: number; book: UsageBook }
let ownBook: OwnBook | null = null
let usageRead: Promise<void> | null = null
const USAGE_READ_MS = 60 * 1000
// A transcript not found is looked for again after this long, never on every read: a session's
// first hook can run before the host has written its transcript.
export const TRANSCRIPT_RETRY_MS = 60 * 1000

// Starts the read when none runs, and answers the running one: its promise never rejects. A
// hook never awaits it; a test does, with its own clock.
export function refreshUsage($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, clock: () => number = Date.now): Promise<void> {
  if (!usageRead) {
    usageRead = readOwnUsage($, clock)
      .then(async published => { if (published) await writeDeck($) })
      .catch(err => logLine($, 'supervision', `deck: usage: ${messageOf(err)}`))
      .finally(() => { usageRead = null })
  }
  return usageRead
}

// One read: the session's row says whether its usage is read, by the deck's own condition
// (deck.ts, deckLists: what the deck lists is read); its transcript is
// found once, and a miss is looked for again at most once per TRANSCRIPT_RETRY_MS, so a read
// in between never lists the projects directory. False when the session has no row or one the
// deck does not list; else true, its usage published (publishUsage).
async function readOwnUsage($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, clock: () => number): Promise<boolean> {
  const id = String(await $.session.id())
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(id)}`).catch(() => '')))
  if (!row || !deckLists(row)) return false
  if (!ownBook || ownBook.id !== id) ownBook = { id, main: undefined, missedAt: 0, book: newBook() }
  const own = ownBook
  if (own.main === null && clock() - own.missedAt >= TRANSCRIPT_RETRY_MS) own.main = undefined
  if (own.main === undefined) {
    own.main = (await transcriptPathOf($, id)) || null
    if (!own.main) own.missedAt = clock()
    if (!own.main) await logOnce($, `transcript ${id}`, 'missing', `deck: no transcript found for session ${id}: its usage is null`)
  }
  await publishUsage($, id, own.main ? await bookOwn($, own, own.main) : null)
  return true
}

// The appended lines of the main transcript and of every subagent's, booked. A main
// transcript that cannot be read (deleted, unreadable) is usage null: its book and its path
// are dropped, and the next read looks for it again.
async function bookOwn($: Host<'env' | 'fs' | 'plugin' | 'process'>, own: OwnBook, main: string): Promise<DeckUsage | null> {
  const now = Date.now()
  const { prices, text } = await readPrices($)
  try {
    const size = (await $.fs.stat(main)).size
    if (typeof size !== 'number') throw new Error('no size')
  } catch (err) {
    await logOnce($, `main ${own.id}`, main, `deck: the transcript ${main} cannot be read (${messageOf(err)}): its usage is null`)
    own.main = undefined
    own.book = newBook()
    return null
  }
  logged.delete(`main ${own.id}`)
  const book = own.book
  settle(book, now, prices, text)
  const subagents = `${main.slice(0, -'.jsonl'.length)}/subagents`
  const listed: readonly { name: string; kind: string }[] = await $.fs.list(subagents).catch(() => [])
  const paths = [main, ...listed.filter(e => e.kind === 'file' && e.name.endsWith('.jsonl')).map(e => `${subagents}/${e.name}`).sort()]
  for (const path of [...book.files.keys()]) if (!paths.includes(path)) forget(book, path)
  for (const path of paths) {
    try {
      await readAppended($, book, path)
      logged.delete(`file ${path}`)
    } catch (err) {
      const message = messageOf(err)
      await logOnce($, `file ${path}`, message, `deck: usage of ${path}: ${message}`)
    }
  }
  if (book.malformed > 0) await logOnce($, `malformed ${own.id}`, String(book.malformed), `deck: ${book.malformed} malformed lines dropped from the transcripts of session ${own.id}`)
  return usageOf(book, now)
}

// routing/prices.json under the state directory. Missing or no JSON object: no prices, every
// period's cost null and its tokens still counted, said once per text the file holds.
async function readPrices($: Host<'env' | 'fs' | 'plugin' | 'process'>): Promise<{ prices: Prices; text: string }> {
  const path = `${await stateDir($)}/routing/prices.json`
  let text: string | null = null
  try {
    text = String(await $.fs.read(path))
  } catch { /* missing: said below */ }
  if (text === null) {
    await logOnce($, 'prices', '', `deck: no ${path}: every cost is null`)
    return { prices: {}, text: '' }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed)) {
      logged.delete('prices')
      // An entry the rule cannot price prices nothing, as usage.ts prices it.
      return { prices: Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, Price] => isPrice(entry[1]))), text }
    }
  } catch { /* said below */ }
  await logOnce($, 'prices', text, `deck: ${path} is no JSON object: every cost is null`)
  return { prices: {}, text }
}

// What the usage read last said per topic: a condition is logged when it starts or changes,
// never again on every read while it lasts, and forgotten when it ends.
const logged = new Map<string, string>()
async function logOnce($: Host<'env' | 'plugin' | 'process'>, topic: string, fingerprint: string, message: string): Promise<void> {
  if (logged.get(topic) === fingerprint) return
  logged.set(topic, fingerprint)
  await logLine($, 'supervision', message)
}

// The lines appended to one transcript since the book's offset; a file shorter than it was
// rewritten and is read again from its first byte.
async function readAppended($: Host<'fs' | 'process'>, book: UsageBook, path: string): Promise<void> {
  const size = (await $.fs.stat(path)).size
  if (typeof size !== 'number') throw new Error('no size')
  if (size < (book.files.get(path)?.offset ?? 0)) rewind(book, path)
  const offset = book.files.get(path)?.offset ?? 0
  if (size === offset) return
  const run = await $.process.run(appendedArgv(path, offset, size - offset), { timeoutMs: USAGE_READ_MS, cwd: CHILD_CWD })
  const read = run?.exitCode === 0 ? consumedOf(String(run.stdout ?? '')) : null
  if (!read) throw new Error(`the reader exited ${run?.exitCode}`)
  ingest(book, path, offset, read.text, read.consumed)
}

export async function refreshDeck($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, bound = RELAY_BOUND_MS): Promise<void> {
  // Detached: the hook goes on, and the read writes the row and the deck again when it is done.
  void refreshUsage($)
  try {
    const done = await withDeadline(writeDeck($), bound)
    if (isDegradedPass(done)) await logLine($, 'supervision', `deck: did not finish within ${bound} ms`)
  } catch (err) {
    await logLine($, 'supervision', `deck: ${messageOf(err)}`)
  }
}

// The deck and the row left for a remote coordinator said again, for a change of the session's row that no turn end made
// (the module's tick, ledger.ts): bounded, and never a failure of the caller's.
export async function refreshRowAndDeck($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'ui' | 'prompt'>, sessionId: string): Promise<void> {
  try {
    const sent = await withDeadline(leaveOwnRow($, sessionId), RELAY_BOUND_MS)
    if (isDegradedPass(sent)) await logLine($, 'supervision', `row: did not finish within ${RELAY_BOUND_MS} ms`)
  } catch (err) {
    await logLine($, 'supervision', `row: ${messageOf(err)}`)
  }
  await refreshDeck($)
}

// The orchestrator an agent reports to, and the path that found it, said in the log under
// `what`. First the orchestrator the launch recorded (ORCHESTRATOR_REPORTS_TO), without its
// reference: the session of the host's registry that bears that name and runs live (runsLive,
// so a host that is exiting does not count), the one started last when several do, so a
// replacement wins over the session it replaced. Then, when that is unset or finds none, the
// chain that names the agent's tty (chainOwnerTty) and the live orchestrator row measured on
// that chain's tty, the latest if two; a chain whose owner tty holds no live session at all
// leaves the entry orphaned, one log line (a live session of another role or of none launched
// the agent: nothing is said). A pid the process table cannot be read for is never judged
// dead. Null when neither path finds one.
export async function orchestratorOn($: Host<'env' | 'fs' | 'plugin' | 'process'>, tty: string | null, agent: string, what: string): Promise<CoordinatorTo | null> {
  const dir = `${await dataDir($)}/chains`
  const listed: readonly { name: string; kind: string; mtimeMs?: number }[] = tty ? await $.fs.list(dir).catch(() => []) : []
  const chains = []
  for (const entry of listed) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.jsonl')) continue
    chains.push({ name: entry.name, mtimeMs: entry.mtimeMs ?? 0, text: String(await $.fs.read(`${dir}/${entry.name}`).catch(() => '')) })
  }
  let alive: ReturnType<typeof livePids> | undefined
  const live = async (pid: unknown): Promise<boolean> => {
    if (pid === null || pid === undefined || !/^\d+$/.test(String(pid))) return true
    if (alive === undefined) alive = livePids(await $.process.run(['ps', '-A', '-o', 'pid=,stat=,tty='], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null))
    return alive === null || runsLive(alive, String(pid))
  }
  const recorded = String((await $.env.get('ORCHESTRATOR_REPORTS_TO')) ?? '').trim()
  const bare = recorded.replace(REFERENCED, '').trim()
  if (bare) {
    const registry = `${await configDir($)}/sessions`
    let chosen: { sessionId: string; startedAt: number } | null = null
    for (const file of await $.fs.list(registry).catch(() => [])) {
      if (!file || file.kind !== 'file' || !file.name.endsWith('.json')) continue
      try {
        const record = registryRecord(String(await $.fs.read(`${registry}/${file.name}`)))
        if (record === null || record.name !== bare) continue
        const startedAt = Number(record.startedAt) || 0
        if ((!chosen || startedAt > chosen.startedAt) && await live(record.pid)) chosen = { sessionId: record.sessionId, startedAt }
      } catch { /* a record being written, or gone: not this one */ }
    }
    if (chosen) {
      await logLine($, 'supervision', `${what}: ${agent} on ${tty ?? 'an unknown tty'} goes to ${bare} (session ${chosen.sessionId}) by the launch record`)
      return { sessionId: chosen.sessionId }
    }
    await logLine($, 'supervision', `${what}: ${agent} was launched for ${recorded}, and no live session bears the name ${bare}`)
  }
  const rows = `${await storeOf($)}/sessions`
  const orchestrators = new Map<string, SessionRow>()
  const others: SessionRow[] = []
  for (const entry of await $.fs.list(rows).catch(() => [])) {
    // A row write in flight (writeAtomic) is no orchestrator of its own.
    if (entry.name.includes('.tmp-')) continue
    const row = parseSessionRow(String(await $.fs.read(`${rows}/${entry.name}`).catch(() => '')))
    if (!row?.name || !row.tty) continue
    if (row.role !== 'orchestrator') {
      others.push(row)
      continue
    }
    const held = orchestrators.get(row.tty)
    if ((!held || row.updated_at > held.updated_at) && await live(row.pid)) orchestrators.set(row.tty, row)
  }
  const owner = tty ? chainOwnerTty(chains, tty, ownerTty => orchestrators.has(ownerTty)) : null
  const found = owner ? orchestrators.get(owner) ?? null : null
  if (found?.name) {
    await logLine($, 'supervision', `${what}: ${agent} on ${tty} goes to ${found.name} by the chain on ${owner}`)
    return found.name
  }
  const stale = tty ? chainOwnerTty(chains, tty) : null
  if (!stale) return null
  // A live session that is no orchestrator sits on the chain's tty: it launched the agent, and the entry is not orphaned.
  for (const row of others) if (row.tty === stale && await live(row.pid)) return null
  await logLine($, 'supervision', `${what}: the chain on ${stale} names ${tty} and has no live owner: the entry is orphaned`)
  return null
}

type GateReading = { context_tokens: number; context_percent: number; context_window: number }

// Each session's gate reports, one at a time, each within its bound: two measures never both find
// the crossing unsent. A report past its bound gives its place to the next one and writes nothing after
// it: a line it delivers late is sent again, one line twice rather than a crossing left unsaid.
const gateRuns = new Map<string, Promise<void>>()

const gateMark = async ($: Host<'fs'>, path: string): Promise<string> => String(await $.fs.read(path).catch(() => '')).trim()

function gateRun($: Host<'env' | 'plugin' | 'process'>, sessionId: string, name: string, bound: number, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const run = (gateRuns.get(sessionId) ?? Promise.resolve()).then(() => withDeadline(work, bound))
  gateRuns.set(sessionId, run.then(() => undefined, () => undefined))
  return run.then(async done => {
    if (isDegradedPass(done)) await logLine($, 'supervision', `gate: a report of ${name} did not finish within ${bound} ms: the next one goes on`)
  })
}

// An agent's measure against the gate its session runs under (the gauge's thresholds, read from
// this session's environment): past it, its orchestrator is sent the figures once, marked `reported`
// when they are delivered, else sent again at the next measure. The agent itself is submitted nothing:
// the gate's line stands beside its next prompt (guards.ts). Back under it, the mark is cleared for
// the next crossing. The mark, a fixed name of the data root, is put in place by a rename.
export async function reportGate($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string, name: string, tty: string,
  reading: GateReading, bound = RELAY_BOUND_MS): Promise<void> {
  await gateRun($, sessionId, name, bound, signal => gateReport($, sessionId, name, tty, reading, signal))
}

async function gateReport($: Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>, sessionId: string, name: string, tty: string,
  reading: GateReading, signal: AbortSignal): Promise<void> {
  const path = `${await storeOf($)}/${gateKey(sessionId)}`
  const past = tripGate(reading.context_percent, reading.context_tokens, reading.context_window, await gateEnv($)).tripped
  const mark = await gateMark($, path)
  if (signal.aborted) return
  if (!past) {
    if (mark !== '') await writeAtomic($, path, '')
    return
  }
  // `sent`: the mark of a version that also told the agent.
  if (mark === 'reported' || mark === 'sent' || !await sendGate($, tty, name, reading) || signal.aborted) return
  await writeAtomic($, path, 'reported\n')
}

// The orchestrator's line of an agent's gate crossing; whether it was delivered.
async function sendGate($: Host<'env' | 'fs' | 'plugin' | 'process' | 'session'>, tty: string, name: string,
  reading: { context_tokens: number; context_percent: number }): Promise<boolean> {
  const to = await orchestratorOn($, tty, name, 'gate')
  if (!to) {
    await logLine($, 'supervision', `gate: no orchestrator found for ${name} on ${tty}`)
    return false
  }
  const sent = await $.session.send({ to, text: gateText(name, reading.context_tokens, reading.context_percent) })
  if (!sent?.isDelivered) await logLine($, 'supervision', `gate: not delivered to ${addressLabel(to)}: ${sent?.reason ?? 'no answer'}`)
  return sent?.isDelivered === true
}

// What each window of a home session shows, kept by the window it is written on (the server's
// socket and the pane): the home mark read once, the state last written, whether the context is
// past its gate, and whether a failure was already said.
type TabMemory = { home: boolean | null; window: string | null; shown: TabState | null; past: boolean; said: boolean; misses: number }
const tabs = new Map<string, TabMemory>()

// This session's window, when it runs in a home session. The mark is read once per window: a
// session carries it from the moment it is made. Outside tmux nothing is run; in a tmux session
// without the mark, the one read. A read that fails is said once and tried again at the next
// change; a second failure marks the window not-home for the session's life, so a hung or
// absent tmux costs two processes, not one per event. The hook goes on.
async function tabOf($: Host<'env' | 'plugin' | 'process'>): Promise<{ target: TabTarget; bin: string; memory: TabMemory } | null> {
  const target = targetOf(await $.env.get('TMUX'), await $.env.get('TMUX_PANE'))
  if (!target) return null
  const bin = (await $.env.get('ORCHESTRATOR_TMUX')) || 'tmux'
  const key = `${target.socket}|${target.pane}`
  let memory = tabs.get(key)
  if (!memory) {
    memory = { home: null, window: null, shown: null, past: false, said: false, misses: 0 }
    tabs.set(key, memory)
  }
  if (memory.home === null) {
    try {
      const read = await $.process.run(homeArgv(bin, target), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
      if (!read || read.exitCode !== 0) throw new Error(`tmux exited ${read?.exitCode ?? 'without answer'} reading the home mark`)
      memory.window = windowOf(String(read.stdout ?? ''))
      memory.home = memory.window !== null
      memory.said = false
    } catch (err) {
      memory.misses += 1
      if (memory.misses >= 2) memory.home = false
      await tabFailure($, memory, messageOf(err))
      return null
    }
  }
  return memory.home ? { target, bin, memory } : null
}

async function tabFailure($: Host<'env' | 'plugin' | 'process'>, memory: TabMemory, message: string): Promise<void> {
  if (memory.said) return
  memory.said = true
  await logLine($, 'supervision', `tab-state: ${message}`)
}

// The state written on the window, only when it is not the one already shown.
async function showTabState($: Host<'env' | 'plugin' | 'process'>, state: TabState): Promise<void> {
  const tab = await tabOf($).catch(() => null)
  if (!tab || tab.memory.shown === state) return
  try {
    const set = await $.process.run(stateArgv(tab.bin, tab.target, state), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
    if (!set || set.exitCode !== 0) throw new Error(`tmux exited ${set?.exitCode ?? 'without answer'} writing ${state}`)
    tab.memory.shown = state
    tab.memory.said = false
  } catch (err) {
    tab.memory.shown = null
    await tabFailure($, tab.memory, messageOf(err))
  }
}

// The windows of the agents whose pull request was read: merged or closed, their work is over and
// their orchestrator owes their close (`over`); an open one that carries Ready turns a delivery's
// window from « under review » to « done », and one that lost it back (stateAfterPr). Asked by the
// orchestrator's turn end, which reads each idle agent's pull request: no poller of its
// own. The agents are named by the ttys of their panes, found on the server this session runs in;
// each state stands until the window's own session writes its next. A session outside a home
// session shows nothing; a failure is said once (until a write of this session's own succeeds) and
// the gate goes on.
export async function showPrStates($: Host<'env' | 'plugin' | 'process'>, reads: readonly { tty: string; pr: { state: string; ready?: boolean | undefined } }[]): Promise<void> {
  if (reads.length === 0) return
  try {
    const tab = await tabOf($)
    if (!tab) return
    const listed = await $.process.run(panesArgv(tab.bin, tab.target.socket), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
    if (!listed || listed.exitCode !== 0) throw new Error(`tmux exited ${listed?.exitCode ?? 'without answer'} listing the panes`)
    const panes = panesOf(String(listed.stdout ?? ''))
    for (const { tty, pr } of reads) {
      const window = panes.find(pane => pane.tty === tty)
      const next = window ? stateAfterPr(window.shown, pr) : null
      if (!window || !next) continue
      // One window that cannot be written (its pane closed since the list) leaves the others to be.
      try {
        const set = await $.process.run(stateArgv(tab.bin, { socket: tab.target.socket, pane: window.pane }, next), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
        if (!set || set.exitCode !== 0) throw new Error(`tmux exited ${set?.exitCode ?? 'without answer'} writing ${next} on ${window.pane}`)
      } catch (err) {
        await tabFailure($, tab.memory, messageOf(err))
      }
    }
  } catch (err) {
    const tab = await tabOf($).catch(() => null)
    if (tab) await tabFailure($, tab.memory, messageOf(err))
    else await logLine($, 'supervision', `tab-state: ${messageOf(err)}`)
  }
}

// The address of this session's window when it runs in a home session, else null.
async function windowAddress($: Host<'env' | 'plugin' | 'process'>): Promise<string | null> {
  try {
    return (await tabOf($))?.memory.window ?? null
  } catch {
    return null
  }
}

// A turn ended: the questions the session has open, else the wait it left, else the gate, else rest.
async function showTurnEnd($: Host<'env' | 'fs' | 'plugin' | 'process' | 'session'>): Promise<void> {
  try {
    const tab = await tabOf($)
    if (!tab) return
    const sessionId = await $.session.id()
    const wait = await readWait($, sessionId)
    const asked = (await readAsked($)).some(entry => entry.sender.session === sessionId && entry.status === 'open')
    await showTabState($, stateAfterTurn(wait?.waiting, tab.memory.past, asked))
  } catch (err) {
    await logLine($, 'supervision', `tab-state: ${messageOf(err)}`)
  }
}

// Writes the state of another session's window, on the server that session runs in: its row's pane
// address (`tmux:<socket path>:<pane id>`, chainOwner). Each orchestration has a home server of its own and pane
// ids repeat between servers, so the caller's server is never used. A session with no window is left as it is.
export async function setSessionWindow($: Host<'env' | 'fs' | 'plugin' | 'process'>, sessionId: string, state: TabState): Promise<void> {
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  const pane = /^tmux:(.+):(%\d+)$/.exec(row?.chain_owner ?? '')
  if (!row?.tmux || !pane) return
  const bin = (await $.env.get('ORCHESTRATOR_TMUX')) || 'tmux'
  await $.process.run(stateArgv(bin, { socket: pane[1]!, pane: pane[2]! }, state), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => undefined)
}

// A measure: the gate's side remembered for the turn's end, and shown at once on a window at rest.
// The memory does not say what the window shows (a reload empties it): an open question keeps ✋.
async function showGate($: Host<'env' | 'fs' | 'plugin' | 'process' | 'session'>, reading: { context_percent: number; context_tokens: number; context_window: number }): Promise<void> {
  try {
    const tab = await tabOf($)
    if (!tab) return
    tab.memory.past = tripGate(reading.context_percent, reading.context_tokens, reading.context_window, await gateEnv($)).tripped
    const next = stateAfterMeasure(tab.memory.shown, tab.memory.past)
    if (!next) return
    const sessionId = await $.session.id()
    const asked = (await readAsked($)).some(entry => entry.sender.session === sessionId && entry.status === 'open')
    await showTabState($, asked ? 'asks' : next)
  } catch (err) {
    await logLine($, 'supervision', `tab-state: ${messageOf(err)}`)
  }
}

// $.fs.read carries no range and refuses past 4 MiB, so the walk's transcript
// window comes from dd (blockArgv), as bytes — this file's own reader, the
// per-file convention: the engine fences $ to the file that received it, so
// guards.ts's identical reader cannot be imported, and each domain spells its
// own over its own $. A caller in another file hands its $ in as an argument,
// as it does to every other function of this file it calls.
export async function readBlock($: Host<'process'>, path: string, index: number, timeoutMs: number): Promise<Uint8Array> {
  const { exitCode, stdout } = await $.process.run(blockArgv(path, index), { timeoutMs, cwd: CHILD_CWD })
  if (exitCode !== 0) throw new Error(`dd exited ${exitCode} on ${path}`)
  return bytesOfBase64(String(stdout ?? ''))
}

// The transcript, found the gauge's own way (the guards' reader, spelled over
// this file's $): by session id under the projects directory. A miss returns
// '': the rename fallback then names nothing, and the launch name stands alone.
export async function transcriptPathOf($: Host<'env' | 'fs'>, sessionId: string): Promise<string> {
  try {
    const projects = `${await configDir($)}/projects`
    for (const entry of await $.fs.list(projects)) {
      if (entry.kind !== 'dir') continue
      const candidate = `${projects}/${entry.name}/${sessionId}.jsonl`
      if (await $.fs.exists(candidate)) return candidate
    }
  } catch { /* no projects directory: no transcript to name */ }
  return ''
}

// The session's repository (`owner/name`), this file's own one-line read of
// the origin remote — the per-file convention again: no other
// file's reader holding $ can be imported. The read runs in the session's
// project root, which a shell `cd` does not move (the current directory does); null
// when there is no origin: a session outside any checkout reports no
// repository, never a failure. Bounded (REPO_READ_MS): it runs in the pane's
// render, and a git that hangs held the render for the host's default 30 s.
// Undefined when git gave no answer — it could not run, or was ended at its bound
// before it said anything — a value the render does not keep. No origin, or no checkout, is git's
// own answer: its `error:` or `fatal:` line.
async function repoRead($: Host<'process' | 'session'>): Promise<string | null | undefined> {
  try {
    const root = await $.session.root().then(root => root || $.session.cwd())
    const remote = await $.process.run(['git', 'remote', 'get-url', 'origin'], { timeoutMs: REPO_READ_MS, cwd: root })
    if (remote.exitCode !== 0) return /^(?:error|fatal):/m.test(String(remote.stderr ?? '')) ? null : undefined
    return /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(String(remote.stdout ?? '').trim())?.[1] ?? null
  } catch {
    return undefined
  }
}

// A peer's delivery as the module reads it (the session.receive handler of `register`): the result
// of a line the module consumes, or `{ passed }` with the event a model is to read.
async function readDelivery($: Held, e: Events['session.receive'], declarations: Declarations): Promise<unknown> {
  try {
    if (!e.agentId && isPeerOrigin(e.origin) && typeof e.text === 'string') {
      const delivery = deliveryOf(e.text)
      // A machine line sent by a module of an earlier release: the pull and the inbox carry them now,
      // and what that release sends by peer alone (a question, an answer) reaches nothing here.
      if (EARLIER_LINE.test(delivery.body)) {
        await logLine($, 'supervision', `receive: a machine line of an earlier release from ${delivery.fromName ?? delivery.from ?? 'no sender'}, dropped, entered nowhere: no peer line is read now, and the pull carries what its machine leaves only once it runs this release (${delivery.body.trim().slice(0, 40)})`)
        return { consumed: 'orchestrator: a machine line of an earlier release, dropped' }
      }
      // Asked to pause, by the coordinator for an orchestrator or by an orchestrator for its auditor:
      // its end is a sleep, and the questions it holds wait for the session of its name that wakes.
      if (PAUSE_WORD.test(delivery.body)) {
        await writeAtomic($, `${await storeOf($)}/${pausedKey(await $.session.id())}`, JSON.stringify({ at: new Date().toISOString() }) + '\n')
      }
      const successor = successorOf(delivery, Date.now())
      // Under his hold, a « takeover confirmed » hands nothing over: no successor is learnt.
      const refused = successor !== null && (await heldSuccessions($, await $.session.id())).length > 0
      if (refused) await logLine($, 'supervision', 'receive: « takeover confirmed » under his hold: no successor learnt')
      const taken = successor && !refused ? await learnSuccessor($, successor) : null
      if (taken) {
        const sessionId = await $.session.id()
        await tellAgentsSuccessor($, sessionId, taken)
        // A session that spawned this successor hands it the work and the questions now.
        if (declarations.handedOver(sessionId)) await handOver($, sessionId, taken)
      }
    }
  } catch (err) {
    await logLine($, 'supervision', `receive: ${messageOf(err)}`)
  }
  return { passed: e }
}

// The heads of the lines earlier releases send between machines by peer: rows, question events and
// their acknowledgments, and the coordinator's hello. None reaches a model.
const EARLIER_LINE = /^\s*\[module-(?:row|q|q-ack|coordinator)\] /

// The two words that ask a pause: the coordinator's to an orchestrator, an orchestrator's to its
// auditors (skills/coordination/references/orchestrators.md, skills/orchestrator/references/pause-opening-move.md).
const PAUSE_WORD = /\basks you to pause\b|\byour orchestrator pauses\b/i

// How long a paused session's questions wait for the coordinator to record it sleeping, which
// follows the close of its tab.
const PAUSE_HOLD_MS = 15 * 60 * 1000

function isPassed(read: unknown): read is { passed: Events['session.receive'] } {
  return typeof read === 'object' && read !== null && 'passed' in read
}
