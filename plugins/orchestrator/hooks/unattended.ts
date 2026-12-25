// hooks/unattended.ts
// The pull requests of an orchestration's own record that nobody attends (core's pr-ledger.ts, docs/contracts.md): read against the
// machine's pull request file (pr-file.ts) at each orchestrator turn end, said in its next turn's
// context, published on its row for the pane and the coordinator's facts, and read again when it
// declares itself done or deferred, the one refusal they make, and by the module's tick, which wakes
// the orchestrator on a pull request merged, closed or entering the anomaly. Every read is bounded;
// one that fails is said, never a refusal.
import {
  archiveOf, defectRowsLine, everyAgentOf, findingRows, findingRowsLine, finishedBuildLine, isLedgerMarked, ledgerLines, outsideGoalRows, prKey, prStatesOf, READY_LABEL, readyRows, readyRowsLine, unattended, unattendedLine, unstaffedDefects,
  withArchived, withoutLines, type GoalsCount, type LedgerLine, type OpenPr, type ReadyRow, type Unattended,
} from '../core/pr-ledger.ts'
import { isTemporary, updateOver } from '../core/store-io.ts'
import { closedDeliveries, RESUMABLE_MS } from './closed-delivery.ts'
import { launcherOf, RECORDS_DIR, recordsRegistryPath } from '../core/orchestration.ts'
import { tabsOf, isDegradedPass, isOwnRecord, listing, liveNames, orchestrationOf, ownerOf, withDeadline, type DeclaredWait } from './stop-gate.ts'
import { parseSessionRow, publishUnattended, sessionKey, sessionNameOf, storeOf, type UnattendedView } from './supervision.ts'
import { goalsFileOf } from '../skills/orchestrator/scripts/lib/record-paths.ts'
import { parseGoals } from '../skills/orchestrator/scripts/lib/goals-file.ts'
import { standingDown } from './succession-standing.ts'
import { fieldsOf, messageOf, type FsEntry, type Host, type On } from './host.ts'
import { CHILD_CWD, dataDir, logLine, storeIo } from './module-io.ts'
import { fileWanted, readPrFile, refreshPrFile, releaseRead } from './pr-file.ts'
import { prsOfRepo, repoGone, type FilePr, type PrFile } from './pr-file-format.ts'
import { readyHeadsOf } from './ready-agent.ts'
import { hasOwed } from './review-close.ts'
import type { RecordText } from './row-owner.ts'

// The nouns a reading holds.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'tool'>

// The bound of one reading: the machine file's refresh, the launcher's list, the records and the archive writes.
export const UNATTENDED_BOUND_MS = 20_000

// The bound of the one look at github's auto-merge list, inside it: a list that does not answer leaves the pull requests as they were.
export const AUTO_MERGE_BOUND_MS = 5_000

// `autoMerge`: github's auto-merge list as read for this reading (empty when no pull request carries Ready, or when it could not be read).
// `ready`: the open rows whose blocker has fallen (`none`, or an `until` past) that no live agent and no open pull request holds; `readyLine` says them.
// `defectLine`: the open defect rows that need a worker now (core's `unstaffedDefects`).
// `findingLine`: the open findings, which call no worker: the operator rules on them.
// `goals`: the goals of the session's records as their goals.md files count them, null when none is read; `outside`: the open rows that name no goal;
// `finishedLine`: those rows once every goal is met or ruled out, for his ruling.
// `ended`: the session's own lines whose pull request the file reads merged or closed, each with its record; `kept`: its lines still open; `records`: its records, each with its path and its text.
// `live`: the names the launcher lists running (every one a line names when its listing could not be read);
// `tabs`: the tabs it lists running, by name, on the whole machine, each with its tty and whether it is idle (none when its listing was not read or could not be);
// `listed`: whether that listing was read, so an agent it does not list is gone.
// `wanted`: whether the sweep asks the file to hold a repository (`prs.wanted`).
// `orchestration`: the one the session's name says it runs, whose records these are.
// `openKeys`: the session's lines still open on the forge as `owner/name#n`, attended or not: the deck lists them.
// `atReady`: the lines still open whose pull request carries Ready and whose agent, put on it last or before, the launcher lists running: the module closes that agent once it is done (close-agent.ts). `readyHeads`: the head each open pull request carries Ready at.
// `forge`: the file's current reading of each of the session's lines still open, by `owner/name#n`: its head, its base and its `mergeable`.
export type Reading = {
  list: Unattended[]; toMerge: Unattended[]; autoMerge: ReadonlySet<string>; unread: string[]; line: string | null; ready: ReadyRow[]; readyLine: string | null; defectLine: string | null; findings: ReadyRow[]; findingLine: string | null
  goals: GoalsCount | null; outside: ReadyRow[]; finishedLine: string | null
  ended: Ended[]; kept: LedgerLine[]; atReady: LedgerLine[]; readyHeads: ReadonlyMap<string, string>; records: RecordText[]; live: ReadonlySet<string>; tabs: ReadonlyMap<string, readonly { tty: string; idle: boolean }[]>; listed?: boolean; wanted: boolean
  openKeys: string[]; forge: ReadonlyMap<string, FilePr>; orchestration: string | null
}
// `seen`: when the file first saw it merged or closed, absent from a file that does not say.
export type Ended = { line: LedgerLine; state: 'MERGED' | 'CLOSED'; path: string; seen?: string | undefined }

// The open pull requests of a repository as the machine's file holds them, for their labels and their
// merge state (`Ready`, `On Hold`, `CONFLICTING`): the reading looks its own lines up in them, and lists
// no other. Undefined when the file holds no current reading of the repository.
export function openOf(file: PrFile | undefined, repo: string, now: number): OpenPr[] | undefined {
  return prsOfRepo(file, repo, now)?.filter(pr => pr.state === 'OPEN').map(pr => ({
    repo, pr: pr.pr, labels: pr.labels, ...(pr.mergeable === null ? {} : { mergeable: pr.mergeable }),
  }))
}

// The repositories github's auto-merge list names, lowercased, read through github's own `auto-merge-list`. Empty when the
// list names none, cannot be read, or the call fails or hangs past AUTO_MERGE_BOUND_MS (said in the log): a Ready pull request then stays the operator's, as it was.
export async function autoMergeOf($: Held): Promise<ReadonlySet<string>> {
  const unread = async (why: string): Promise<ReadonlySet<string>> => {
    await logLine($, 'unattended', `github's auto-merge list unread (${why}): no Ready pull request is left off the operator's line`)
    return new Set()
  }
  let seen: unknown
  try {
    seen = await withDeadline($.tool.call({ tool: 'mcp__github__gh', command: 'auto-merge-list' }), AUTO_MERGE_BOUND_MS)
  } catch (err) {
    return unread(messageOf(err))
  }
  const answer = isDegradedPass(seen) ? undefined : fieldsOf(seen)
  if (answer === undefined) return unread(isDegradedPass(seen) ? `no answer within ${AUTO_MERGE_BOUND_MS} ms` : 'no answer')
  if (answer['isError'] === true || answer['deny'] !== undefined) return unread(String(answer['result'] ?? answer['deny'] ?? 'refused').slice(0, 200))
  return new Set(String(answer['result'] ?? '').split('\n').map(name => name.trim().toLowerCase()).filter(name => /^[\w.-]+\/[\w.-]+$/.test(name)))
}

// The refusal of a done or deferred wait while a pull request is in anomaly: what to do instead.
export function unattendedRefusal(line: string): string {
  return `Not done: ${line}. Put a worker on each and record it (dispatch-record.sh pr <record> <owner/name>#<n> --working "<worker>"), `
    + 'record what it waits on (--waiting "<what>"), or the operator\'s ruling that parks it (--parked "<his words, dated>").'
}

export async function readOr($: Host<'fs'>, path: string): Promise<string> {
  return String(await $.fs.read(path).catch(() => ''))
}

// The records a session registered (`<state>/records/<id>`, one path a line).
export async function registered($: Host<'fs'>, state: string, sessionId: string): Promise<string[]> {
  return (await readOr($, recordsRegistryPath(state, sessionId))).split('\n').map(line => line.trim()).filter(Boolean)
}

// How many links one path is resolved through: a cycle of links ends here.
const LINKS_FOLLOWED = 8

// The real path `stat` gives of a path, or null: none given, or the path unread.
async function statReal($: Host<'fs'>, path: string): Promise<string | null> {
  try {
    return (await $.fs.stat(path, { resolve: true })).realPath ?? null
  } catch {
    return null
  }
}

/*
 * The path with its links resolved, or the path itself when it cannot be: two spellings of one file name one record. A link
 * in a directory above the file is resolved too, each directory from the root down, for a `stat` that resolves only a path
 * that is itself a link.
 */
export async function realOf($: Host<'fs'>, path: string, depth: number = 0): Promise<string> {
  const whole = await statReal($, path)
  if (whole !== null && whole !== path) return whole
  if (depth >= LINKS_FOLLOWED) return path
  const parts = path.split('/')
  for (let k = 2; k < parts.length; k++) {
    const dir = parts.slice(0, k).join('/')
    const real = await statReal($, dir)
    if (real !== null && real !== dir) return realOf($, `${real}/${parts.slice(k).join('/')}`, depth + 1)
  }
  return path
}

// The records of the session's orchestration: those the session registered, and those another session of this
// machine registered that name the orchestration as their owner (`<record>.owner`). A successor that never read
// or wrote the record has registered none, and still answers for its project's pull requests. A record
// registered under two spellings of its path (a directory reached through a link) is one, kept under the first.
export async function projectRecords($: Host<'fs'>, state: string, sessionId: string, own: string | null): Promise<string[]> {
  const found: string[] = []
  const real = new Set<string>()
  const add = async (path: string): Promise<void> => {
    const at = await realOf($, path)
    if (real.has(at)) return
    real.add(at)
    found.push(path)
  }
  for (const path of await registered($, state, sessionId)) await add(path)
  if (own === null) return found
  const mine = recordsRegistryPath(state, sessionId)
  const dir = `${state}/${RECORDS_DIR}`
  const listed: readonly { name: string; kind: string }[] = await $.fs.list(dir).catch(() => [])
  for (const entry of listed.filter(one => one.kind === 'file')) {
    if (`${dir}/${entry.name}` === mine) continue
    for (const path of (await readOr($, `${dir}/${entry.name}`)).split('\n').map(line => line.trim()).filter(Boolean)) {
      if (!found.includes(path) && ownerOf(await readOr($, `${path}.owner`)) === own) await add(path)
    }
  }
  return found
}

// The lines of the records a session registered, each with its record and its text; `own` keeps only
// those its orchestration owns, as the turn end reads them.
export async function linesOf($: Host<'fs'>, records: readonly string[], own: string | null): Promise<{ path: string; text: string; lines: LedgerLine[] }[]> {
  const read: { path: string; text: string; lines: LedgerLine[] }[] = []
  for (const path of records) {
    if (!isOwnRecord(ownerOf(await readOr($, `${path}.owner`)), own)) continue
    const text = await readOr($, path)
    read.push({ path, text, lines: ledgerLines(text) })
  }
  return read
}

// The entries of a directory, none when it is not there; any other failure throws.
export async function entriesOf($: Host<'fs'>, dir: string): Promise<readonly FsEntry[]> {
  try {
    return await $.fs.list(dir)
  } catch (err) {
    if (/ENOENT/.test(messageOf(err))) return []
    throw new Error(`nothing judged, ${dir} unread: ${messageOf(err)}`)
  }
}

// The text of a file its directory listed; a read that fails throws.
export async function listedText($: Host<'fs'>, path: string): Promise<string> {
  try {
    return String(await $.fs.read(path))
  } catch (err) {
    throw new Error(`nothing judged, ${path} unread: ${messageOf(err)}`)
  }
}

// The text of a file that may not be there: '' then; a read that fails otherwise throws.
export async function presentText($: Host<'fs'>, path: string): Promise<string> {
  try {
    return String(await $.fs.read(path))
  } catch (err) {
    if (/ENOENT/.test(messageOf(err))) return ''
    throw new Error(`nothing judged, ${path} unread: ${messageOf(err)}`)
  }
}

/*
 * The orchestration's records read whole, for a close (projectRecords and linesOf above read a failure as nothing): those
 * this session registered, owned by it or by none, and those another registered that name it. Any read that fails throws.
 */
export async function wholeRecords($: Host<'env' | 'fs'>, self: string, orchestration: string | null): Promise<{ path: string; text: string; lines: LedgerLine[] }[]> {
  const state = await dataDir($)
  const dir = `${state}/${RECORDS_DIR}`
  const mine = recordsRegistryPath(state, self)
  const found = new Map<string, { path: string; text: string; lines: LedgerLine[] }>()
  for (const entry of await entriesOf($, dir)) {
    if (entry.kind !== 'file' || isTemporary(entry.name)) continue
    const registry = `${dir}/${entry.name}`
    for (const path of (await listedText($, registry)).split('\n').map(line => line.trim()).filter(Boolean)) {
      const owner = ownerOf(await presentText($, `${path}.owner`))
      if (!isOwnRecord(owner, orchestration) || (registry !== mine && owner !== orchestration)) continue
      const text = await presentText($, path)
      found.set(path, { path, text, lines: ledgerLines(text) })
    }
  }
  return [...found.values()]
}

// Moves lines to the archive beside their record: the archive written first, so a move cut short
// leaves the line in both, never in neither.
export async function archive($: Held, path: string, lines: readonly LedgerLine[]): Promise<void> {
  const io = storeIo($)
  await updateOver(io, archiveOf(path), current => withArchived(current ?? '', lines, new Date()))
  await updateOver(io, path, current => withoutLines(current ?? '', lines.map(line => prKey(line.repo, line.pr))))
}

// The reading of an orchestrator session; null for any other session.
export async function readUnattended($: Held, sessionId: string, now: number = Date.now()): Promise<Reading | null> {
  const row = parseSessionRow(await readOr($, `${await storeOf($)}/${sessionKey(sessionId)}`))
  if (row?.role !== 'orchestrator' || !row.name) return null
  const state = await dataDir($)
  const own = await linesOf($, await projectRecords($, state, sessionId, orchestrationOf(row.name)), orchestrationOf(row.name))
  // Only the repositories the session's dispatch record names, read in the machine's file, refreshed
  // first when it is older than its interval; a turn end refreshes it too when the sweep wants
  // repositories read (`prs.wanted`), whatever its own record holds.
  // The session's own lines are the only pull requests listed (core's `unattended`): any other is nobody's.
  const repos = [...new Set(own.flatMap(record => record.lines.map(line => line.repo)))]
  const wanted = await fileWanted($, state, now)
  if (repos.length > 0 || wanted) await refreshPrFile($, now)
  const file = repos.length > 0 ? await readPrFile($) : undefined
  const open: OpenPr[] = []
  const unread: string[] = []
  for (const repo of repos) {
    // A repository the forge says no longer exists is neither read nor unread: its lines are held closed (the file's pull requests).
    if (repoGone(file, repo, now)) continue
    // A file whose last refresh failed holds the pull requests of an earlier read: unknown now.
    const listed = openOf(file, repo, now)
    if (listed === undefined) unread.push(repo)
    else open.push(...listed)
  }
  // A failed refresh is said once by the file's own log line; a repository not in it yet, here.
  if (unread.length > 0 && file?.error === undefined) await logLine($, 'unattended', `pull requests unread for ${unread.join(', ')}: not in the machine's file yet`)
  // A line whose pull request the file reads merged or closed has ended: told and archived by the module's tick.
  const states = new Map((file?.prs ?? []).map(pr => [prKey(pr.repo, pr.pr), pr]))
  const ended: Ended[] = []
  const kept: LedgerLine[] = []
  for (const record of own) {
    for (const line of record.lines) {
      const { state, ended: endedAt } = states.get(prKey(line.repo, line.pr)) ?? {}
      if (state === 'MERGED' || state === 'CLOSED') ended.push({ line, state, path: record.path, seen: endedAt })
      else kept.push(line)
    }
  }
  // The launcher's listing names the agents running, read once and only when a line names one, a
  // row is ready or a defect row may be nobody's; one that cannot be read takes every agent a line
  // names for running, so no pull request is called unattended on a read that failed, and names no
  // row ready.
  let seen: ReadonlySet<string> | null | undefined
  let tabs: ReadonlyMap<string, readonly { tty: string; idle: boolean }[]> = new Map()
  let listed = false
  const running = async (): Promise<ReadonlySet<string> | null> => {
    if (seen !== undefined) return seen
    const launched = await $.process.run(['bash', launcherOf($.plugin.root), 'list'], { timeoutMs: UNATTENDED_BOUND_MS, cwd: CHILD_CWD }).catch(() => null)
    const rows = launched && launched.exitCode === 0 ? listing(String(launched.stdout ?? '')) : null
    seen = rows === null ? null : liveNames(rows)
    if (rows !== null) tabs = tabsOf(rows)
    listed = rows !== null
    if (seen === null) await logLine($, 'unattended', "the launcher's listing unread: every worker a line names is taken for running, no row is named ready")
    return seen
  }
  const named = new Set([...kept, ...ended.map(e => e.line)].flatMap(everyAgentOf))
  // A close owed at a review's verdict (review-close.ts) reads the listing too: its tab is where the session is closed; and so does
  // a closed row that names an agent, which the module closes once idle (ledger.ts, the backstop).
  const live = named.size > 0 || hasOwed(sessionId) ? await running() ?? named : named
  if (own.some(record => namesClosedAgent(record.text))) await running()
  // github's list is asked only when a pull request carries Ready: nothing else leaves the operator's line by it.
  const autoMerge = open.some(pr => (pr.labels ?? []).some(name => name.trim().toLowerCase() === READY_LABEL.toLowerCase())) ? await autoMergeOf($) : new Set<string>()
  // A worker closed on its delivery attends the head it delivered while it can be resumed: no anomaly until then.
  const delivered = new Set((await closedDeliveries($, orchestrationOf(row.name))).filter(one => now - Date.parse(one.at) < RESUMABLE_MS).map(one => one.head))
  const list = unattended({ open, lines: kept, live, now, autoMerge })
    .filter(u => u.waits !== undefined || u.conflict === true || !delivered.has(states.get(prKey(u.repo, u.pr))?.sha ?? ''))
  const toMerge = autoMerge.size === 0 ? [] : unattended({ open, lines: kept, live, now }).filter(u => u.waits?.why === 'ready' && autoMerge.has(u.repo.toLowerCase()))
  const texts = own.map(record => record.text)
  // The pull requests' states the machine's file reads, for a row whose fix merged.
  const filePrs = (file ?? await readPrFile($))?.prs ?? []
  const prStates = prStatesOf(filePrs)
  const release = await releaseRead($, filePrs)
  // The rows a reading names with nobody on them: none when no row could be, none when the listing is unread.
  const nobodyOn = async (read: typeof readyRows): Promise<ReadyRow[]> => {
    const rows = { texts, lines: kept, now, states: prStates, ...(release === undefined ? {} : { release }) }
    if (read({ ...rows, live: new Set() }).length === 0) return []
    const agents = await running()
    return agents === null ? [] : read({ ...rows, live: agents })
  }
  const ready = await nobodyOn(readyRows)
  const defectLine = defectRowsLine(await nobodyOn(unstaffedDefects))
  // The head each of the session's open lines carries Ready at, whoever runs on it: acted on once per head, so an agent resumed
  // for a fix on a pull request still Ready is not closed mid-fix. Running agents are read on the launcher's own
  // listing only: one that failed names no agent to close.
  // Only a current reading names a head Ready: a file whose refresh failed, or that is older than READING_KEPT_MS, keeps the labels of an
  // earlier read, and a Ready the gate took off since is no Ready to announce, nor a merge to order.
  const readyHeads = readyHeadsOf(repos.flatMap(repo => prsOfRepo(file, repo, now) ?? []))
  const agents = kept.some(line => readyHeads.has(prKey(line.repo, line.pr))) ? await running() : null
  const atReady = kept.filter(line => everyAgentOf(line).some(name => agents?.has(name) === true) && readyHeads.has(prKey(line.repo, line.pr)))
  // A repository the forge did not list is unknown, not closed: its lines stay listed until the file reads them merged or closed.
  const openNow = new Set(open.map(pr => prKey(pr.repo, pr.pr)))
  const openKeys = kept.filter(line => unread.includes(line.repo) || openNow.has(prKey(line.repo, line.pr))).map(line => prKey(line.repo, line.pr))
  const keptKeys = new Set(kept.map(line => prKey(line.repo, line.pr)))
  const forge = new Map(repos.filter(repo => !unread.includes(repo)).flatMap(repo => prsOfRepo(file, repo, now) ?? [])
    .filter(pr => pr.state === 'OPEN' && keptKeys.has(prKey(pr.repo, pr.pr))).map(pr => [prKey(pr.repo, pr.pr), pr] as const))
  const findings = findingRows({ texts })
  const goals = await goalsOf($, own.map(record => record.path))
  const outside = goals === null ? [] : outsideGoalRows({ texts })
  return { goals, outside, finishedLine: finishedBuildLine(goals, outside), list, toMerge, autoMerge, unread, line: unattendedLine(list, unread), ready, readyLine: readyRowsLine(ready), defectLine, findings, findingLine: findingRowsLine(findings), ended, kept, atReady, readyHeads, records: own, live, tabs, listed, wanted, openKeys, forge, orchestration: orchestrationOf(row.name) }
}

// Whether a record's text holds a closed row whose `agent` field names an agent.
function namesClosedAgent(text: string): boolean {
  return text.split('\n').some(raw => {
    try {
      const row: unknown = JSON.parse(raw)
      if (typeof row !== 'object' || row === null || Array.isArray(row) || isLedgerMarked(row)) return false
      const { state, agent } = row as Record<string, unknown>
      return state === 'closed' && typeof agent === 'string' && agent.trim() !== ''
    } catch {
      return false
    }
  })
}

// The reading within its bound; null when it ran out or broke, said in the log.
export async function boundedReading($: Held, sessionId: string, now: number = Date.now()): Promise<Reading | null> {
  try {
    const done = await withDeadline(readUnattended($, sessionId, now), UNATTENDED_BOUND_MS)
    if (!isDegradedPass(done)) return done
    await logLine($, 'unattended', `the reading did not finish within ${UNATTENDED_BOUND_MS} ms`)
  } catch (err) {
    await logLine($, 'unattended', `the reading failed: ${messageOf(err)}`)
  }
  return null
}

// The pull requests of the record that wait on the operator's merge: Ready, or a line that says it waits on him.
// One he put On Hold is his own pause, not a merge waiting.
export function waitingOnMerge(list: readonly Unattended[]): Unattended[] {
  return list.filter(u => u.waits?.why === 'ready' || u.waits?.why === 'record')
}

// The refusal of a done while pull requests wait on the operator's merge: merge them where the repository is in
// auto-merge (the session's own merge, done before it ends), else declare an operator wait, which needs no `ask` and no
// blocks: the module names them in it (wait.ts, MERGES_ONLY).
export function mergeRefusal(line: string): string {
  return `Not done: ${line}. Merge each one in a repository in auto-merge; otherwise declare an operator wait without blocks, which the module fills with them (no \`ask\` is needed for it).`
}

// What the declared wait asks before it takes a done or a deferred: the refusal while a pull request
// is in anomaly (no agent, not Ready, no wait of its own, or in conflict), else, for a done alone, while
// one waits on the operator's merge (`waitingOnMerge`), else null.
export async function holdsDone($: Held, wait: DeclaredWait): Promise<string | null> {
  if (wait.kind !== 'done' && wait.kind !== 'deferred') return null
  const reading = await boundedReading($, await $.session.id())
  const anomalies = reading?.list.filter(u => u.waits === undefined) ?? []
  if (anomalies.length > 0) return unattendedRefusal(unattendedLine(anomalies, []) ?? '')
  const merging = wait.kind === 'done' ? [...waitingOnMerge(reading?.list ?? []), ...(reading?.toMerge ?? [])] : []
  return merging.length > 0 ? mergeRefusal(unattendedLine(merging, []) ?? '') : null
}

// What an operator wait is refused while a row of the record is ready and nobody is on it (an open row, its blocker fallen, no
// live agent, no open pull request): the rows named, then the way out. A merge is never awaited (references/phases.md): the rows
// start at once, stacked on the branch heads they need, and a row that cannot start for a measured reason carries it as its blocker.
// The rows the operator put off (their date come) are for him to rule on, not for a dispatch: they do not hold a wait. Null when none.
export const READY_REFUSAL_MAX = 600
export function readyRefusal(reading: Reading | null): string | null {
  const named = readyRowsLine((reading?.ready ?? []).filter(row => row.deferred !== true))
  if (named === null) return null
  return `An operator wait parks work that can start. ${named.slice(0, READY_REFUSAL_MAX)}. Dispatch them now, stacked on the branch heads they need: a merge is never awaited. `
    + 'A row you cannot start for a measured reason carries it as its blocker (`dispatch-record.sh blocker <id> "measure …"` or `until …`; a row with no worker takes neither, a planned reading aside): declare the wait once it does.'
}

// The reading as the session's row says it, written when it differs from what the row holds (true when it wrote): the
// module's tick keeps the row's pull requests current while the session waits, with no turn end to do it.
export async function republish($: Held, sessionId: string, reading: Reading): Promise<boolean> {
  const row = parseSessionRow(await readOr($, `${await storeOf($)}/${sessionKey(sessionId)}`))
  const held = row?.unattended
  const same = held !== undefined && held !== null && held.line === reading.line
    && JSON.stringify([held.prs, held.unread, held.open, held.findings ?? [], held.goals ?? null]) === JSON.stringify([reading.list, reading.unread, reading.openKeys, forPaneOf(reading).findings ?? [], forPaneOf(reading).goals ?? null])
  if (row === null || same) return false
  await publishUnattended($, sessionId, { at: new Date().toISOString(), line: reading.line, prs: reading.list, unread: reading.unread, open: reading.openKeys, ...forPaneOf(reading) })
  return true
}

// The open findings and the build's goals as the session's row carries them, for the operator's pane; no field when there is none.
const forPaneOf = (reading: Reading): Pick<UnattendedView, 'findings' | 'goals'> => ({
  ...(reading.findings.length === 0 ? {} : { findings: reading.findings.map(row => ({ id: row.id, subject: row.subject !== '' ? row.subject : row.keyword })) }),
  ...(reading.goals === null ? {} : { goals: { ...reading.goals, outside: reading.outside.length } }),
})

// The goals of the records' goals.md files, counted together: null when no file is read.
async function goalsOf($: Held, records: readonly string[]): Promise<GoalsCount | null> {
  const count: GoalsCount = { met: 0, total: 0, left: 0 }
  let read = false
  for (const path of new Set(records.map(goalsFileOf))) {
    try {
      if (!(await $.fs.exists(path))) continue
      const { rows } = parseGoals(String(await $.fs.read(path)), path)
      count.met += rows.filter(row => row.status === 'met').length
      // Left to reach: whatever is neither met nor ruled out, a status the file does not know included.
      count.left += rows.filter(row => row.status !== 'met' && row.status !== 'ruled-out').length
      count.total += rows.length
      read = true
    } catch (err) {
      await logLine($, 'unattended', `the goals of ${path} could not be read: ${messageOf(err)}`)
    }
  }
  return read ? count : null
}

// The lines each turn end leaves for the next turn's context, by session.
const pending = new Map<string, string[]>()

export function register(on: On<Held>): void {
  // The lines the last reading of each session had: a line met again is no news, the pane and the
  // refusal of a done still carry it, so the context says only what changed since the turn before.
  const lastRead = new Map<string, string[]>()
  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId) return next(e)
    try {
      const sessionId = await $.session.id()
      const reading = await boundedReading($, sessionId)
      if (reading !== null) {
        // Each line is told apart: a change of one never says the others again.
        const read = [reading.line, reading.readyLine, reading.defectLine, reading.findingLine, reading.finishedLine].flatMap(text => (text ?? '').split('\n').filter(said => said !== ''))
        const before = lastRead.get(sessionId) ?? []
        lastRead.set(sessionId, read)
        // A change leaves the new lines only, beside the lines an earlier turn end left that no prompt has said yet and that still hold.
        const owed = [...(pending.get(sessionId) ?? []).filter(text => read.includes(text)), ...read.filter(text => !before.includes(text))]
        if (owed.length === 0) pending.delete(sessionId)
        else pending.set(sessionId, owed)
        await publishUnattended($, sessionId, { at: new Date().toISOString(), line: reading.line, prs: reading.list, unread: reading.unread, open: reading.openKeys, ...forPaneOf(reading) })
      }
    } catch (err) {
      await logLine($, 'unattended', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'unattended', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The line the last turn end left, said once beside the next prompt.
  on('prompt.submit', {}, async ($, e, next) => {
    try {
      const sessionId = await $.session.id()
      const said = pending.get(sessionId)
      // The successor of a succession he holds is pushed to nothing: its lines wait for his release.
      if (said !== undefined && !await standingDown($, sessionId, () => sessionNameOf($, sessionId))) {
        pending.delete(sessionId)
        return next({ ...e, context: [...(e.context ?? []), ...said] })
      }
    } catch (err) {
      await logLine($, 'unattended', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'unattended', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
