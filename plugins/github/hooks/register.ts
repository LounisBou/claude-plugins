// The github mod: a thin facade over engine/gh.py. The $, e and next
// arguments are typed loosely here; Claude Code writes the exact API types
// to .claude-plugin/types/ the first time the mod loads (gitignored).

import { atom, read, update } from 'claude-code'

import type { GithubPane, GithubPaneRow } from '../types/index.d.ts'
import { CHILD_CWD, reasonOf, type Events, type FsEntry, type Host, type On } from '../core/host.ts'
import {
  AUTO_DEPLOY_FILE, bashDeploys, DEPLOY_ENVS, firstRefusal, parseDeclared, parseDeployList, skillDeploys, type Declared, type Deploy, type DeployList,
} from './deploy.ts'
import { ACCEPTANCE, DETAIL_MAX, KINDS, parsePrRecord, SCRIPTED, type PrRecord } from '../core/pr-record.ts'
import { FORGE, forgeContext, parseRecordStatus, type ForgePost } from '../core/forge-status.ts'
import { FORGE_SESSION, forgeSync, POSTS_PER_TICK, supersededTests } from './forge-sync.ts'
import { PLAN_NEEDS, REVIEW_ROUNDS } from '../core/readiness.ts'
import {
  covers, EXEMPT_DIR, expired, expiryLine, exemptionLine, exemptionPath, isExpiryLine, isInstant, isRepoName, isRepoPath, isUncoveredLine, coversReview, LANE_DIR, lanePath, parseExcepted, parseExemption,
  parsePrFiles, runtimeFiles, uncoveredLine, type Exemption, type PrFile, type ReviewCover,
} from './e2e-scope.ts'
import { parsePlan, PLAN_DIR, PLAN_WRITER, planExcuses, needText, planInput, planPath, planText, WAIVED, type CheckPlan, type Excused } from './check-plan.ts'
import { normalise } from './guards.ts'
import { guardsRepo, MAIN_HEAD_RULE, mainHeadRefusal } from './main-head.ts'
import { holdsStack, parseStackPlan, stackLeftLine, stackMergedLine, stackRefusedLine, stackTop, type StackPlan } from './stack.ts'
import {
  failingPath, fingerprintOf, FLAP_UNDONE, flapCheck, flapWrote, FOREIGN_CEILING_MS, foreignGivenUp, foreignHold, GATES_PER_TICK, labelOf, LEASE_FILE, leaseDue, leaseOf, nextListing, OUTAGE_OVER_MS, parseLease, parseListing, PUBLISH_WAIT_MS, QUOTA_LOW, QUOTA_WAIT_MS, reconciledRepos, RETRY_MS,
  LABEL_LOG_LINES, labelLogPath, listedPath, parseSeen, seenLabel, seenPath, seenText, seenWrote, sortedStatuses, takenLease, TICK_MS,
  type Counts, type Flap, type LabelMove, type ListedPr, type Listing, type Local, type Runs, type Schedule, type Seen,
} from './reconcile.ts'
import { deployedAt, parseDeployState } from '../core/deploy-state.ts'
import { parseReconcile, reconcileEdgePath, reconcilePath, reconcileRoot, RECONCILE_VERSION } from '../core/pr-reconcile.ts'
import { dataRootFileOf, dataRootOf, moduleDirOf, ROUND_ARCHIVE_DIR, ROUND_DIR, roundEntryPath } from '../core/orchestration.ts'
import { parseRoundQuestion } from '../core/round-question.ts'
import { prFilePath, prFileRepos } from '../core/pr-file.ts'
import { updateOver, writeAtomicOver } from '../core/store-io.ts'
import { appendEventOver, journalIoOf, randomPart } from '../core/journal.ts'
import { auditEvent, journalDir } from '../core/learning.ts'
import { isCatchable, observe, OBSERVED, REFUSED, type Refused } from './observe.ts'
import {
  acceptanceOriginRefusal, unpinnedMergeRefusal, passOverFail, passOverFailRefusal, reviewedOnceRefusal, reviewAccepted, NOT_READY, PRUNE_DAYS, PRUNE_EVERY_MS, READY, STDIN_REFUSAL, autoMergeRefusal, bashActs, bashPushes,
  carriesReady, ciOnlyMissing, askedCiUndraft, gateUndraft, isDraftCiLabel, ciUndraftLine, durableWaiver, gateHeldAnswer, gateHeldGivenUpLine, gateHeldLine, gateHeldRefusal, gateLeftLine, gateMissingLine, gateMovedLine,
  gateNotReadyLine, gateReadyLine, gateUnwrittenLine, graphqlRefusal, labelMove, lightExcuses, missingItems, notReadyAnswer, onlyAbsentRecords, stackedCi, tail, unverifiedAnswer,
  closedRefusal, notReadyRefusal, opaqueGraphqlRefusal, parseGate, parseHeadRead, producerSlug, carries, headLatest, recordPrs, uncarriedLine, unreadableRecords, unrecorded,
  kindRefusal, recordKindFor, toolAct, unnamedRepoRefusal, unreadablePrRefusal, unverifiedRefusal,
  COMPUTING_ITEM, bareHeldText, computesRepo, namesGhRepo, onlyComputing, outsideMethod,
  type Act, type Carried, type Gate, type HeadRead, type RecordFile,
} from './ready.ts'
import { pacedRunWatch } from './shell.ts'

// Where a line goes: `transcript` shows it in the session, `debug` keeps it in the host's debug log, off screen.
type Sink = 'transcript' | 'debug'

// The host's nouns the module calls, its `ui.log` taking a sink too, which core's type does not name.
type Mod = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui' | 'tool' | 'command' | 'clock'>
  & { readonly agent: { list(): Promise<ReadonlyArray<{ readonly id: string; readonly type: string }>> } }
  & { readonly ui: { log(text: string, options?: { to: Sink }): void } }

// What a tool call hands a hook: the tool's arguments, each read through a validator.
type ToolInput = Events['tool.call']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'

// A value as a refusal quotes it.
const quoted = (value: unknown): string => (value === undefined ? 'nothing' : JSON.stringify(value) ?? String(value))

// A field of a tool call's `args`, undefined when the call gives no arguments object.
const argOf = (args: unknown, name: string): unknown => (isRecord(args) ? args[name] : undefined)

// A pull request number as a call writes it: 12, "12" or "#12".
const prNumber = (value: unknown): number => Number(String(value ?? '').replace('#', ''))

export const PANE_ID = 'github-prs'

// The tool's subcommands, for its command enum: gh.py's, which it maps itself
// (--stdin-json), and the mod's own (MOD_COMMANDS), answered here.
// tests/run-tests.sh fails when this list and the two sources disagree.
export const COMMANDS = [
  'pr-get', 'pr-list', 'pr-panel', 'pr-status', 'pr-checks', 'pr-gate', 'pr-fingerprint', 'pr-diff', 'pr-files',
  'pr-commits', 'file-at-ref', 'pr-create', 'pr-merge', 'pr-threads',
  'pr-comments', 'pr-issue-comments', 'pr-reviews', 'thread-reply',
  'pr-comment', 'comment-edit', 'comment-delete', 'thread-resolve',
  'comment-resolve', 'comment-unresolve', 'comment-resolved',
  'comments-resolved-batch', 'review-submit', 'review-pending-create',
  'review-pending-add', 'review-pending', 'repo-review-comments', 'pr-update',
  'pr-ready', 'pr-draft', 'label-add', 'label-remove', 'reviewer-add', 'reviewer-remove',
  'assignee-add', 'assignee-remove', 'labels-ensure', 'pr-readiness', 'issue-view', 'issue-list',
  'issue-search', 'pr-linked-issues', 'image-upload', 'auth-check', 'auto-merge-set', 'auto-merge-list',
  'auto-deploy-set', 'auto-deploy-list', 'protect-check', 'protect-apply', 'pr-plan', 'api-get', 'ci-cost',
]

// The subcommands this module answers without the engine: the lists of repositories in
// auto-merge and in auto-deploy, and a pull request's check plan, are files on this machine, not GitHub's.
export const MOD_COMMANDS = new Set(['auto-merge-set', 'auto-merge-list', 'auto-deploy-set', 'auto-deploy-list', 'pr-plan'])

// The subcommands the session calls to read. Every other one writes to GitHub, and a
// command missing here is treated as a write, so the safe side is the default. After
// pr-gate and pr-checks the gate may write the Ready label itself: its act, not the session's.
export const READS = new Set([
  'pr-get', 'pr-list', 'pr-panel', 'pr-status', 'pr-checks', 'pr-gate', 'pr-fingerprint', 'pr-diff', 'pr-files', 'pr-commits',
  'file-at-ref', 'pr-threads', 'pr-comments', 'pr-issue-comments', 'pr-reviews',
  'comment-resolved', 'comments-resolved-batch', 'review-pending', 'repo-review-comments',
  'issue-view', 'issue-list', 'issue-search', 'pr-linked-issues', 'auth-check', 'auto-merge-list',
  'auto-deploy-list', 'protect-check', 'pr-plan', 'api-get', 'ci-cost',
])

export const TOOL = 'mcp__github__gh'

// A call that reads: a command of READS, or a pr-readiness with no state (it prints the state the pull request carries, and
// writes nothing). null is no state either, as the engine reads it.
export function readsOnly(command: string, args: Record<string, unknown> | undefined): boolean {
  if (READS.has(command)) return true
  return command === 'pr-readiness' && (args?.['state'] ?? null) === null
}

// A call of the gh tool as its schema declares it: the subcommand, its arguments when given, the repository when named.
type GhRequest = { readonly command: string; readonly args: Record<string, unknown> | undefined; readonly repo: string | undefined }
// The call once the house defaults are in: its arguments are there, and a CI undraft adds one to them.
type GhCall = { readonly command: string; args: Record<string, unknown>; readonly repo: string | undefined }
// What names the repository a call is for: its own `repo`, else its arguments'.
type Named = { readonly repo?: unknown; readonly args?: unknown }
// What a tool's hook answers.
type Answer = { result?: string; deny?: string; isError?: boolean }

/** The gh tool's call a hook was handed, or a sentence saying what is wrong with it. */
export function ghRequest(raw: ToolInput): GhRequest | string {
  const { command, args, repo } = raw
  if (typeof command !== 'string' || command === '') return 'github: "command" names the subcommand, a text; got: ' + quoted(command)
  if (args !== undefined && args !== null && !isRecord(args)) return 'github: "args" is an object of the subcommand\'s arguments; got: ' + quoted(args)
  if (repo !== undefined && repo !== null && typeof repo !== 'string') return 'github: "repo" is owner/name, a text; got: ' + quoted(repo)
  return { command, args: args ?? undefined, repo: repo ?? undefined }
}

// The session's own calls of GitHub, the one thing that makes an outage its business: how many wait for their answer, and
// whether one was refused by an unreachable GitHub with no answer of GitHub since (an engine call of gh.py going through).
const ownCalls = { inFlight: 0, refused: false }

// Whether gh.py reads the session's directory for this call: its origin where no repository is named, the checkout's
// branch where pr-create names no head or pr-get neither a pull request nor a branch, image-upload's relative paths.
function readsDirectory(command: string, args: Record<string, unknown>, repo: string | undefined): boolean {
  if (!repo || command === 'image-upload') return true
  if (command === 'pr-create') return !args['head']
  return command === 'pr-get' && !args['pr'] && !args['branch']
}

// The request travels as JSON on stdin: gh.py maps it onto its own parser,
// refuses what that parser does not declare, and writes the bodies to a
// private directory it removes. No argv is built and no file written here.
//
// full: the module parses the answer, so it asks the full object where a read has a short default.
// timeoutMs: the call's time, 600 s at most for the host; a stack's landing waits for a full CI, its engine budgets (90 s
// to prepare, 300 s for the CI, 90 s to merge) fit in LANDING_TIMEOUT_MS.
const LANDING_TIMEOUT_MS = 600_000
async function runGhRaw(
  $: Mod, command: string, args: Record<string, unknown> = {}, repo?: string, full = false, timeoutMs = 120_000,
): Promise<{ out: string; err: string }> {
  const r = await $.process.run(
    ['python3', $.plugin.root + '/engine/gh.py', '--stdin-json'],
    { stdin: JSON.stringify({ command, args, repo, ...(full ? { full: true } : {}) }), timeoutMs, ...(readsDirectory(command, args, repo) ? {} : { cwd: CHILD_CWD }) },
  )
  if (r.exitCode !== 0) throw new Error(r.stderr || 'gh.py exited ' + r.exitCode)
  ownCalls.refused = false
  const out = r.isStdoutTruncated ? r.stdout + '\n[output cut at 4 MiB]' : r.stdout
  return { out, err: r.stderr?.trim() ?? '' }
}

// The output followed by the line a call printed on stderr, when it printed one.
const withNote = (out: string, err: string): string => (err ? out.trimEnd() + '\n' + err : out)

// notes: a call that succeeds can still print a line on stderr (a label that could not
// be set after a pull request was opened). The tool shows it after the output.
async function runGh(
  $: Mod, command: string, args: Record<string, unknown> = {}, repo?: string, notes = false,
): Promise<string> {
  const r = await runGhRaw($, command, args, repo, true)
  return notes ? withNote(r.out, r.err) : r.out
}

/*
 * A tool.call hook that answers in place of next(e) skips core, and with it
 * the permission check: settings rules and the mode would never be read. So
 * the hook asks for the verdict itself. A deny refuses. An ask with no rule
 * behind it lets a read through, as reading is what the tool is mostly for,
 * and puts a write to the person. An ask from an explicit rule always asks.
 * Where nobody can answer (a -p run) the ask rejects and the call is refused.
 *
 * Between the verdict and the run come the approvals engine/writing/ reserves
 * to the person (a pull request out of draft, a merge), asked whatever the
 * settings allow. The mechanical writing rules are the engine's: pr-create and
 * pr-update refuse a text that breaks one.
 *
 * Outside auto-merge, leaving draft (a CI undraft aside) is asked: it is the person's act on
 * GitHub, after their review, and the readiness gate refuses one not ready.
 *
 * In a repository in auto-merge no write is put to the person: the reserved
 * approvals lift and an ask with no rule behind it runs. A deny and an ask
 * from an explicit rule stand.
 */
async function permit(
  $: Mod, e: GhCall, beforeAsk?: () => Promise<string | undefined>, ciUndraft?: () => Promise<boolean>,
): Promise<string | undefined> {
  const input = { command: e.command, args: e.args, repo: e.repo }
  const verdict = await $.tool.check({ tool: TOOL, input })
  if (verdict.decision === 'deny') return verdict.reason || 'refused by a permission rule'

  // The ready guard, before any question: nobody is asked about a pull
  // request that is not ready.
  const notReady = beforeAsk ? await beforeAsk() : undefined
  if (notReady) {
    await observed($, REFUSED.ready, await refusedAt($, e, e.args?.['pr']))
    return notReady
  }

  // Going back to draft, and leaving it for CI still not Ready, are no
  // approvals to give: they run in every repository, as through Bash. An ask
  // from an explicit rule stands.
  if (e.command === 'pr-draft' || (ciUndraft && await ciUndraft())) {
    if (verdict.decision === 'allow' || !verdict.rule) return undefined
    return ask($, describe(e) + '?', ['Allow', 'Deny'], e.command)
  }

  // Read once per call, for a write only.
  const autoMerge = !readsOnly(e.command, e.args) && await inAutoMerge($, e)
  // Outside auto-merge, leaving draft is the operator's on GitHub: asked below as any write no rule
  // allows. The readiness gate above still refuses a pull request not ready.
  const reserved = reservedToPerson(e.command, autoMerge)
  if (reserved) return ask($, reserved + ' ' + describe(e) + '?', ['Allow', 'Deny'], e.command)

  if (verdict.decision === 'allow') return undefined
  if (readsOnly(e.command, e.args) && !verdict.rule) return undefined
  if (autoMerge && !verdict.rule) return undefined

  // A grant for the session stands in for an ask no rule demanded, and only
  // for the command and repository it was given on.
  const grantable = !verdict.rule && !NEVER_GRANTED.has(e.command)
  const key = grantable ? await grantKey($, e) : undefined
  if (key && sessionGrants.has(key)) return undefined
  if (!key) return ask($, describe(e) + '?', ['Allow', 'Deny'], e.command)
  const where = e.repo || 'the origin repository'
  const question = '« Allow for this session » also allows every later gh ' + e.command + ' on '
    + where + ' until the session ends. ' + describe(e) + '?'
  try {
    const answer = await $.ui.ask(question, ['Allow', 'Allow for this session', 'Deny'])
    if (answer === 'Allow') return undefined
    if (answer === 'Allow for this session') {
      sessionGrants.add(key)
      return undefined
    }
  } catch {
    return 'gh ' + e.command + ' needs permission and nobody could be asked'
  }
  return 'the user refused gh ' + e.command
}

async function ask($: Mod, question: string, options: string[], command: string): Promise<string | undefined> {
  try {
    if ((await $.ui.ask(question, options)) === options[0]) return undefined
  } catch {
    return 'gh ' + command + ' needs permission and nobody could be asked'
  }
  return 'the user refused gh ' + command
}

// Whether a call's answer is a refusal or an error: an answer that is no object has no such field.
function failed(result: unknown): boolean {
  if (!result) return true
  if (typeof result !== 'object') return false
  return ('deny' in result && result.deny !== undefined) || ('isError' in result && result.isError === true)
}

// Whether a Bash call answered with its run still going in a background task: asked so, or moved there by the host
// (its timeout, the person). Such an answer is no error and says nothing of the command's exit.
function inBackground(result: unknown): boolean {
  const answered = isRecord(result) ? result['result'] : undefined
  return isRecord(answered) && Boolean(answered['backgroundTaskId'])
}

function describe(e: GhRequest): string {
  const detail = JSON.stringify(e.args ?? {})
  return 'Run gh ' + e.command + ' on ' + (e.repo || 'the origin repository') + ' with '
    + (detail.length > 200 ? detail.slice(0, 199) + '…' : detail)
}

// The writes no session grant covers: a merge and a deletion are asked each
// time, as neither can be taken back.
export const NEVER_GRANTED = new Set(['pr-merge', 'comment-delete'])

// The approval engine/writing/ reserves to the person, asked whatever a rule or
// the mode allows: a pull request is merged only on their word, except in a
// repository they put in auto-merge (autoMerge), where nothing is reserved. The
// description of their own draft is published and edited without asking, under
// the writing rules.
export function reservedToPerson(command: string, autoMerge = false): string | undefined {
  if (autoMerge) return undefined
  if (command === 'pr-merge') return 'Merge a pull request:'
  return undefined
}

// The repositories in auto-merge, as owner/name: there no write is put to the
// person. The file is the operator's, in the host's data directory for this
// plugin; it changes only through auto-merge-set, on their quoted word.
export const AUTO_MERGE_FILE = 'auto-merge.json'
// Auto-merge as the operator writes it: « auto-merge », « auto merge », « automerge ».
// The list's path in any plugin's data directory, for the Write and Edit guard.
const AUTO_MERGE_PATH = /\/\.claude\/plugins\/data\/[^/]+\/auto-merge\.json$/
// The deploy list, beside it.
const AUTO_DEPLOY_PATH = /\/\.claude\/plugins\/data\/[^/]+\/auto-deploy\.json$/
// The E2E exemptions and the lanes with no review, one file per repository each, and the check plans, one per pull request, below these directories of the data directory.
const GUARDED_DIRS = '(' + EXEMPT_DIR + '|' + LANE_DIR + '|' + PLAN_DIR + ')'
const ANY_EXEMPT_PATH = new RegExp('/\\.claude/plugins/data/[^/]+/' + GUARDED_DIRS + '/')
export const PLAN_REFUSAL = 'github: a check plan is written by ' + PLAN_WRITER.tool + ', from an orchestrator session.'

/*
 * What an E2E or norms waiver, an E2E exemption, auto-merge and auto-deploy rest on: the operator's words, quoted
 * with their date, from any channel. The quote is the record, and it stays visible in the file it writes.
 */
const QUOTED_DATE = /\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?Z?)?/
// The letters his words hold at least, dates and times left out: digits are no words.
const QUOTE_LETTERS_MIN = 6
export function quotedWordsRefusal(what: string, detail: string, field = 'detail'): string | undefined {
  const asks = 'github: ' + what + ' rests on the operator\'s words, quoted in "' + field + '" with their date ("« <his words> », 2026-11-15T08:50Z")'
  if (detail.trim() === '') return asks + ': "' + field + '" is empty.'
  if (detail.length > DETAIL_MAX) return asks + ': "' + field + '" is at most ' + DETAIL_MAX + ' characters.'
  if (!QUOTED_DATE.test(detail)) return asks + ': it carries no date.'
  const words = detail.replace(new RegExp(QUOTED_DATE.source, 'g'), ' ').replace(/\d{1,2}:\d{2}(:\d{2})?/g, ' ').replace(/[^\p{L}]/gu, '')
  if (words.length < QUOTE_LETTERS_MIN) return asks + ': it quotes fewer than ' + QUOTE_LETTERS_MIN + ' letters of his words.'
  return undefined
}

// What a guard's net refuses when the guard itself failed: only what the guard still refuses (a merge, the deploy
// list), judged from the call alone (no state can be read once the hook has thrown); the rest, observed guards
// included, goes through.
export const NET_REFUSAL = 'github: its guard failed on this call, which it protects; nothing was run. Try again, or run /github:doctor.'

// Opening a pull request, in draft or not, and returning one to draft reach no merge.
const HARMLESS_ACTS: ReadonlySet<string> = new Set(['create', 'create-draft', 'redraft'])

export function bashNetRefusal(command: string): string | null {
  try {
    if (command.includes(AUTO_DEPLOY_FILE)) return NET_REFUSAL
    return bashActs(command).some((act) => !HARMLESS_ACTS.has(act.kind)) ? NET_REFUSAL : null
  } catch {
    // Unreadable: refused only when it may name what the guard protects.
    return /\b(gh|git)\b|auto-deploy/.test(command) ? NET_REFUSAL : null
  }
}

export function writeNetRefusal(path: string): string | null {
  return AUTO_MERGE_PATH.test(path) || AUTO_DEPLOY_PATH.test(path) ? NET_REFUSAL : null
}
export const AUTO_MERGE_REFUSAL = 'github: the auto-merge list changes only through mcp__github__gh auto-merge-set,'
  + ' on the operator\'s recorded answer ({"repo": "owner/name", "on": true|false, "words": "..."});'
  + ' auto-merge-list prints it.'
export const AUTO_DEPLOY_REFUSAL = 'github: the deploy list changes only through mcp__github__gh auto-deploy-set,'
  + ' on the operator\'s recorded answer ({"repo": "owner/name", "env": "dev"|"staging"|"prod", "on": true|false, "words": "..."});'
  + ' auto-deploy-list prints it.'
// The data directory under HOME when the host does not name it.
export const DATA_UNDER_HOME = '/.claude/plugins/data/github-lounisbou'
// The forms of a GitHub origin URL, as engine/ghlib/repo.py reads them.
const GITHUB_ORIGIN = /(?:git@github\.com:|https:\/\/github\.com\/)([^/]+)\/(.+?)(?:\.git)?$/

// The plugin's data directory: the host's, else the one under HOME, else ''.
async function dataDir($: Mod): Promise<string> {
  const home = await $.env.get('HOME')
  return (await $.env.get('CLAUDE_PLUGIN_DATA')) || (home ? home + DATA_UNDER_HOME : '')
}

// A list that is there but cannot be read, with its path.
class UnreadList extends Error {
  readonly path: string
  constructor(path: string, why: string) {
    super(path + ': ' + why)
    this.path = path
  }
}

// The file as it stands: its path, its object and its list as written. An
// absent file is an empty list; an unreadable or malformed one throws UnreadList.
async function readAutoMerge($: Mod): Promise<{ path: string; data: Record<string, unknown>; listed: string[] }> {
  const dir = await dataDir($)
  if (!dir) throw new Error('the plugin has no data directory: neither CLAUDE_PLUGIN_DATA nor HOME is set')
  const path = dir + '/' + AUTO_MERGE_FILE
  if (!(await $.fs.exists(path))) return { path, data: { repositories: [] }, listed: [] }
  let data: unknown
  try {
    data = JSON.parse(String(await $.fs.read(path)))
  } catch (err: unknown) {
    throw new UnreadList(path, reasonOf(err))
  }
  const listed = isRecord(data) ? data['repositories'] : undefined
  if (!isRecord(data) || !Array.isArray(listed) || !listed.every(isText)) {
    throw new UnreadList(path, '"repositories" is not a list of owner/name strings')
  }
  return { path, data, listed }
}

// The listed repositories, lowercased. An absent file lists none, and so does
// an unreadable or malformed one, which also says so in one log line.
async function autoMergeRepos($: Mod): Promise<Set<string>> {
  try {
    return new Set((await readAutoMerge($)).listed.map((r) => r.trim().toLowerCase()))
  } catch (err: unknown) {
    if (err instanceof UnreadList) {
      $.ui.log('github: ' + err.path + ' unread, every write is asked: ' + err.message.slice(err.path.length + 2))
    }
    return new Set()
  }
}

// The deploy file as it stands: its path, its object and its list. An absent file grants and
// declares nothing; an unreadable or malformed one throws UnreadList.
async function readDeployFile($: Mod): Promise<{ path: string; data: Record<string, unknown>; list: DeployList }> {
  const dir = await dataDir($)
  if (!dir) throw new Error('the plugin has no data directory: neither CLAUDE_PLUGIN_DATA nor HOME is set')
  const path = dir + '/' + AUTO_DEPLOY_FILE
  if (!(await $.fs.exists(path))) return { path, data: {}, list: { grants: [], declared: [] } }
  let data: unknown
  try {
    data = JSON.parse(String(await $.fs.read(path)))
  } catch (err: unknown) {
    throw new UnreadList(path, reasonOf(err))
  }
  const list = parseDeployList(data)
  if (typeof list === 'string') throw new UnreadList(path, list)
  if (!isRecord(data)) throw new UnreadList(path, 'the file is not an object')
  return { path, data, list }
}

// The deploy list a call is judged by. An unreadable one declares nothing: no deploy is
// recognised, the host's own protections stand, and one log line says so.
async function deployList($: Mod): Promise<DeployList> {
  try {
    return (await readDeployFile($)).list
  } catch (err: unknown) {
    if (err instanceof UnreadList) {
      $.ui.log('github: ' + err.path + ' unread, no deploy is recognised: ' + err.message.slice(err.path.length + 2))
    }
    return { grants: [], declared: [] }
  }
}

// A deploy the list does not grant: the line it is refused with, and the repository it is declared for.
type RefusedDeploy = { text: string; repo: string | undefined }

function refusedDeploy(list: DeployList, deploys: Deploy[]): RefusedDeploy | undefined {
  const text = firstRefusal(list, deploys)
  return text === undefined ? undefined : { text, repo: deploys.find((one) => firstRefusal(list, [one]) !== undefined)?.repo }
}

// The refusal of a Bash line that runs a declared deploy the list does not grant, or undefined.
async function bashDeployRefusal($: Mod, line: string): Promise<RefusedDeploy | undefined> {
  try {
    const list = await deployList($)
    return list.declared.length === 0 ? undefined : refusedDeploy(list, bashDeploys(line, list.declared))
  } catch {
    // A line that cannot be read runs no deploy it shows.
    return undefined
  }
}

// The refusal of a skill that is a declared deploy the list does not grant, or undefined.
async function skillDeployRefusal($: Mod, skill: string): Promise<RefusedDeploy | undefined> {
  try {
    const list = await deployList($)
    return list.declared.length === 0 ? undefined : refusedDeploy(list, skillDeploys(skill, list.declared))
  } catch {
    return undefined
  }
}

// The repository the engine will act on, in its own order. The call's repo is
// passed last as --repo=, so it wins over a repo in its args even when empty;
// an empty or absent one falls through to GH_REPO, then to the checkout's origin.
// Read once per call: the ready guard and the auto-merge check ask for it both.
const targets = new WeakMap<object, Promise<string | undefined>>()

// `dir`: the checkout whose origin names the repository, when not the session's directory.
function targetRepo($: Mod, e: Named, dir?: string): Promise<string | undefined> {
  let found = targets.get(e)
  if (!found) {
    found = readTargetRepo($, e, dir)
    targets.set(e, found)
  }
  return found
}

async function readTargetRepo($: Mod, e: Named, dir?: string): Promise<string | undefined> {
  const override = e.repo !== undefined && e.repo !== null ? e.repo : argOf(e.args, 'repo')
  for (const named of [override, await $.env.get('GH_REPO')]) {
    if (named !== undefined && named !== null && String(named) !== '') return String(named)
  }
  const r = await $.process.run(['git', 'remote', 'get-url', 'origin'], { timeoutMs: 10_000, ...(dir ? { cwd: dir } : {}) })
  const match = r.exitCode === 0 ? GITHUB_ORIGIN.exec(String(r.stdout).trim()) : null
  return match ? match[1] + '/' + match[2] : undefined
}

// Whether a write goes to a repository in auto-merge. Any doubt answers no,
// and the person is asked as before.
async function inAutoMerge($: Mod, e: Named): Promise<boolean> {
  const listed = await autoMergeRepos($)
  if (listed.size === 0) return false
  try {
    const repo = await targetRepo($, e)
    return repo !== undefined && listed.has(repo.trim().toLowerCase())
  } catch {
    return false
  }
}

// Every pull request is opened as a draft unless the call says otherwise,
// and saying otherwise is put to the person (reservedToPerson).
export function withHouseDefaults(command: string, args: Record<string, unknown>): Record<string, unknown> {
  if (command === 'pr-create' && (args['draft'] === undefined || args['draft'] === null)) return { ...args, draft: true }
  return args
}

// A grant is the session's, the command's and the repository's: an explicit
// repo by its name, the origin by the directory whose remote it is.
async function grantKey($: Mod, e: GhRequest): Promise<string | undefined> {
  try {
    const session = await $.session.id()
    const repo = e.repo ? 'repo:' + String(e.repo).toLowerCase() : 'origin:' + await $.session.cwd()
    return session + '\n' + e.command + '\n' + repo
  } catch {
    // Without the session or its directory no grant can be scoped: ask.
    return undefined
  }
}

async function prText(
  $: Mod,
  rawArgs: string,
  command: string,
  format: string,
  shape: (pr: string, out: string) => string = (_pr, out) => out,
): Promise<string> {
  // "#12" is how a PR number is usually written by hand.
  const explicit = (rawArgs ?? '').trim().replace(/^#/, '')
  if (explicit) return shape(explicit, await runGh($, command, { pr: explicit, format }))
  const current = (await runGh($, 'pr-get', { format: 'pr-number' })).trim()
  if (!current) return 'no open PR for this branch'
  return shape(current, await runGh($, command, { pr: current, format }))
}

// checks-status's answer: its verdict and the checks that failed, or a throw naming what is wrong with it.
function parseChecksStatus(text: string): { result: string; failed: string[] } {
  const raw: unknown = JSON.parse(text)
  if (!isRecord(raw)) throw new Error('checks-status answered no object')
  const failed = raw['failed_checks']
  if (failed !== undefined && failed !== null && !Array.isArray(failed)) throw new Error('checks-status answered failed checks that are no list')
  return { result: String(raw['result']), failed: Array.isArray(failed) ? failed.map(String) : [] }
}

// pr-panel's answer, the rows the pane draws, or a throw naming what is wrong with it.
function parsePanel(text: string): PaneRow[] {
  const raw: unknown = JSON.parse(text)
  if (!Array.isArray(raw)) throw new Error('pr-panel answered no list of pull requests')
  return raw.map((pull: unknown) => {
    if (!isRecord(pull) || typeof pull['number'] !== 'number') throw new Error('pr-panel answered a pull request with no number')
    const { title, url, draft, comments, ci, failed } = pull
    if (typeof title !== 'string' || typeof url !== 'string' || typeof draft !== 'boolean') throw new Error('pr-panel answered a pull request without its title, url or draft flag')
    if (typeof comments !== 'number' || typeof ci !== 'string') throw new Error('pr-panel answered a pull request without its comment count or CI state')
    if (!Array.isArray(failed) || !failed.every((name) => typeof name === 'string')) throw new Error('pr-panel answered failed checks that are no list of names')
    return { number: pull['number'], title, url, draft, comments, ci, failed }
  })
}

// checks-status JSON as a line a person reads: "#12 CI: FAILURE (lint, test)".
export function checksLine(pr: string, out: string): string {
  try {
    const status = parseChecksStatus(out)
    return '#' + pr + ' CI: ' + status.result + (status.failed.length > 0 ? ' (' + status.failed.join(', ') + ')' : '')
  } catch {
    return out
  }
}

export type PaneRow = GithubPaneRow

// How old the open pane's rows may get before they are read again, for the CI and review counts
// that change with nobody asking: one pr-panel run, a single GraphQL query. Only a visible pane
// is read (paneShown); a hidden one is read once, when it shows again, if its rows are older.
export const WATCH_MS = 300_000

// The pane's rows live in the session's state: a reload of the module keeps
// them, and a write redraws the pane with nobody invalidating it.
const EMPTY_PANE: GithubPane = { rows: [], error: null, refreshing: false }
const pane = atom({ plugin: 'github', key: 'pane' } as const, EMPTY_PANE)

// Names this module registered; a taken name is left to its owner.
const ownedCommands = new Set<string>()
// The heads a session pushed are kept on disk, one file per head naming the sessions that pushed it
// (<config>/pushed-heads/<sha>), so a later process of the same session, another session reading the head
// or a reload of this module knows them too: a review of one's own push is no review (method, « review on evidence »).
const PUSHED_DIR = 'pushed-heads'

// A review record refused when the session writing it pushed the head it reviews.
export function selfReviewRefusal(kind: string, head: string, pushed: ReadonlySet<string>): string | null {
  if (kind !== 'review' || !pushed.has(head)) return null
  return 'github: this session pushed ' + head.slice(0, 7) + ': a review is made by an agent or a session that did not write it, never by the one that'
    + ' wrote or pushed the code. Give it to a fresh agent (/implement:review).'
    + ' An orchestrator that wrote the fix itself tells its review session to record its own pass or fail.'
}
// The grants « Allow for this session » gave, by session, command and repository.
// Kept in the module: a reload or a restart drops them, which only asks again.
const sessionGrants = new Set<string>()
let refreshing = false
// The timer reading the PRs while the pane is open.
let watch: { cancel: () => void } | undefined
// When the rows were last read (or tried), and whether a write since then makes them stale at once.
let readAt: number | undefined
let dirty = false

// The width of the label column: CI:SUCCESS, CI:FAILURE and CI:PENDING.
const LABEL_COLUMN = 10

function ciColor(ci: string): string {
  if (ci === 'SUCCESS') return 'success'
  if (ci === 'FAILURE') return 'error'
  if (ci === 'PENDING') return 'warning'
  return 'inactive'
}

const collectRows = async ($: Mod): Promise<PaneRow[]> => parsePanel(await runGh($, 'pr-panel'))

// Whether a surface draws the pane now: open, shown and placed. A host that cannot say reads as
// shown, the way the pane behaved before it looked.
async function paneShown($: Mod): Promise<boolean> {
  try {
    const mine = (await $.ui.panes()).find((p) => p.id === PANE_ID)
    return mine !== undefined && mine.isShown !== false && mine.isPlaced !== false
  } catch {
    return true
  }
}

// The clock's now, NaN when the host cannot say: nothing then looks old, so a drawn pane never reads in a loop.
const nowMs = ($: Mod): Promise<number> => Promise.resolve($.clock.now()).then(Number, () => NaN)

// How much younger than the watch the rows may be when the timer fires: a read is stamped a few
// awaits after its tick, so the next tick finds them a little under WATCH_MS old.
export const TICK_SLACK_MS = 10_000

// The rows are due when a write made them stale or they are older than the watch. The timer is
// itself the cadence (fromTimer): it reads when the rows are within the slack of the interval,
// and when the clock cannot say how old they are; a drawing never does, or it would read in a loop.
async function due($: Mod, fromTimer: boolean): Promise<boolean> {
  if (dirty || readAt === undefined) return true
  const age = await nowMs($) - readAt
  if (Number.isNaN(age)) return fromTimer
  return age >= WATCH_MS - (fromTimer ? TICK_SLACK_MS : 0)
}

// The CI changes worth a toast between two reads: a PR read in both whose
// checks came to an end (SUCCESS or FAILURE) or changed from one end to the
// other. A first read, an unreadable one and a PR new to the list say nothing.
export function ciTransitions(before: PaneRow[], after: PaneRow[]): string[] {
  const old = new Map(before.map((r) => [r.number, r.ci]))
  const lines: string[] = []
  for (const r of after) {
    const was = old.get(r.number)
    if (was === undefined || was === r.ci) continue
    if (was === '?' || was === '–') continue
    if (r.ci !== 'SUCCESS' && r.ci !== 'FAILURE') continue
    lines.push('#' + r.number + ' CI: ' + r.ci + (r.failed.length > 0 ? ' (' + r.failed.join(', ') + ')' : ''))
  }
  return lines
}

async function refresh($: Mod): Promise<void> {
  if (refreshing) return
  refreshing = true
  // Stamped before the read, a failed one too: a pane drawn again must not read again at once.
  dirty = false
  readAt = await nowMs($)
  await update($, pane, (p) => ({ ...p, refreshing: true }))
  try {
    const before = (await read($, pane)).rows
    const rows = await collectRows($)
    await update($, pane, (p) => ({ ...p, rows, error: null }))
    for (const line of ciTransitions(before, rows)) $.ui.toast(line)
  } catch (err: unknown) {
    // The rows from the last good read stay on screen under the error.
    const error = reasonOf(err).trim()
    await update($, pane, (p) => ({ ...p, error }))
  } finally {
    refreshing = false
    await update($, pane, (p) => ({ ...p, refreshing: false }))
  }
}

// The pane is read again when it is shown and its rows are due; a hidden pane reads nothing.
async function refreshIfDue($: Mod, fromTimer: boolean, shown?: boolean): Promise<void> {
  if (await due($, fromTimer) && (shown ?? await paneShown($))) await refresh($)
}

// One timer while the pane is open; a reload of the module cancels it with
// the old copy, and the next /prs or Refresh starts it again.
function startWatch($: Mod): void {
  if (watch) return
  watch = $.clock.every(WATCH_MS, () => {
    void refreshIfDue($, true)
  })
}

function stopWatch(): void {
  watch?.cancel()
  watch = undefined
}

function clip(text: string, max: number): string {
  const room = Math.max(1, max)
  return text.length > room ? text.slice(0, room - 1) + '…' : text
}

// install.sh's exit codes, the table commands/doctor.md gives in prose.
export const DIAGNOSTIC: Record<number, string> = {
  0: 'everything satisfied',
  11: 'a system tool is missing: install python3 (3.9+) or curl',
  12: 'no GitHub token: run /github:install',
  14: 'GitHub sign-in started: enter the code above in the browser, then run /github:doctor',
}

// install.sh, which reads no directory: its output verbatim and its exit
// code named. /github:install lets it install gh and start the browser
// sign-in, which can take minutes; /github:doctor only checks (--check).
export async function diagnose($: Mod, check = false): Promise<string> {
  const argv = ['bash', $.plugin.root + '/install.sh', ...(check ? ['--check'] : [])]
  const r = await $.process.run(argv, { timeoutMs: check ? 60_000 : 600_000, cwd: CHILD_CWD })
  const out = [r.stdout, r.stderr].map((t: string) => (t ?? '').trimEnd()).filter(Boolean).join('\n')
  const meaning = DIAGNOSTIC[r.exitCode] ?? 'an unexpected failure'
  return out + '\n\nExit code ' + r.exitCode + ': ' + meaning + '.'
}

// ---- the ready guard and the auto-merge split ----

/*
 * A pull request is ready as core's readiness contract defines it (readiness.ts). Taking it out of
 * draft and merging it are refused while its CI is not green or a record failed at the head, through
 * the tool and through Bash alike; a record only absent there is observed, and the act goes on without
 * the Ready label, which the gate puts when the whole contract holds. In a repository not in
 * auto-merge, leaving draft meets the same gate on every route, and a merge is refused through Bash: the
 * tool asks the person for it. A pull request not Ready none of whose checks has
 * passed yet may leave draft for its CI to run, still not Ready, in every repository.
 */

export const RECORD_TOOL = 'mcp__github__record'

// A line, in the transcript unless sent to the debug log, that never fails what it reports on.
function note($: Mod, text: string, to: Sink = 'transcript'): void {
  try {
    const sent: unknown = to === 'transcript' ? $.ui.log(text) : $.ui.log(text, { to })
    if (isCatchable(sent)) sent.catch(() => undefined)
  } catch {
    // Nowhere to say it: the act it notes is not held for that.
  }
}

async function configDir($: Mod): Promise<string | undefined> {
  const named = await $.env.get('CLAUDE_CONFIG_DIR')
  if (named) return String(named)
  const home = await $.env.get('HOME')
  return home ? home + '/.claude' : undefined
}

// A guard that no longer refuses: the call goes on, one refusal event of its code is journaled.
async function observed($: Mod, code: string, refused: Refused): Promise<void> {
  let config: string | undefined
  try {
    config = await configDir($)
  } catch {
    // Without a configuration directory observe says it cannot journal; the call goes on.
  }
  await observe($, config, code, refused)
}

// A refusal that protects something: one refusal event of its stable code, then the refusal.
async function refuse($: Mod, code: string, text: string, refused: Refused): Promise<{ deny: string }> {
  await observed($, code, refused)
  return { deny: text }
}

// What a refusal is journaled about: the pull request the call names, and the repository it names, else the one
// of the checkout it is refused in (`dir`, else the session's). A repository that cannot be read is left out.
async function refusedAt($: Mod, call: Named = {}, pr?: unknown, dir?: string): Promise<Refused> {
  const named = prNumber(pr)
  try {
    return { repo: await targetRepo($, call, dir), pr: named }
  } catch {
    return { pr: named }
  }
}

// The same for a Bash line, whose `act` may name them. A computed -R leaves the repository unknown. So does an
// act that names none when the line hides what it acts on (a request on stdin, a GraphQL mutation, a target no
// reader finds), speaks of GH_REPO or changes directory.
async function bashRefused($: Mod, line: string, act: Act | undefined): Promise<Refused> {
  if (computesRepo(line)) return { pr: act?.pr }
  if (act?.repo !== undefined) return { repo: act.repo, pr: act.pr }
  if (act?.stdin || act?.unnamed || act?.unreadable || namesGhRepo(line)) return { pr: act?.pr }
  try {
    if (bashPushes(line).moves) return { pr: act?.pr }
  } catch {
    // A line that cannot be read moves nowhere it shows.
  }
  return refusedAt($, {}, act?.pr)
}

// The act the Bash net refuses a line for, when the line can be read.
function netAct(line: string): Act | undefined {
  try {
    return bashActs(line).find((act) => !HARMLESS_ACTS.has(act.kind))
  } catch {
    return undefined
  }
}

/*
 * The light CI's project file, ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/light-ci/<owner>-<name>.json, which the
 * gate reads for one key: `off`, the operator's refusal of light CI for the repository. A stacked pull request's
 * repository with no file, or with that refusal, has no light CI: the words the Ready line names it by. Undefined
 * when the file holds a command, or cannot be read, which refuses nothing.
 */
export const LIGHT_CI_TOOL = SCRIPTED.tool
// The host runs a process for 10 minutes at most: the script stops the run within its budget, a little less.
const LIGHT_CI_TIMEOUT_MS = 600_000
const LIGHT_CI_BUDGET_S = 570

async function lightCiOffOf($: Mod, gate: Gate): Promise<string | undefined> {
  if (gate.stacked !== true) return undefined
  try {
    const dir = await configDir($)
    const [owner, name] = gate.repo.toLowerCase().split('/')
    const path = dir ? dir + '/light-ci/' + owner + '-' + name + '.json' : undefined
    if (!path) return undefined
    if (!(await $.fs.exists(path))) return 'no light CI configured for this repository'
    const file: unknown = JSON.parse(String(await $.fs.read(path)))
    const { off, at } = isRecord(file) ? file : {}
    if (typeof off !== 'string' || off.trim() === '') return undefined
    return 'the operator\'s refusal of light CI for this repository ('
      + (typeof at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : 'undated') + ')'
  } catch {
    return undefined
  }
}

// PR_RECORDS_DIR, else ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/pr-records, or undefined when unreadable.
async function recordsRoot($: Mod): Promise<string | undefined> {
  try {
    const named = await $.env.get('PR_RECORDS_DIR')
    if (named) return String(named)
    const dir = await configDir($)
    return dir ? dir + '/pr-records' : undefined
  } catch {
    return undefined
  }
}

// A head's records directory that is there but cannot be listed.
class RecordsUnread extends Error {}

// The records of a pull request's head, as files. A directory that is not there
// holds none; one that cannot be listed throws RecordsUnread, never read as none.
// A file that cannot be read is one that does not parse.
async function headRecords($: Mod, gate: Gate, head = gate.head): Promise<RecordFile[]> {
  const root = await recordsRoot($)
  if (!root) return []
  const dir = root + '/' + gate.repo.toLowerCase() + '/' + head
  let entries: FsEntry[]
  try {
    entries = await $.fs.list(dir)
  } catch (err: unknown) {
    let absent = false
    try {
      absent = !(await $.fs.exists(dir))
    } catch {
      // Unknown: not read as absent.
    }
    if (absent) return []
    throw new RecordsUnread('the records of ' + head.slice(0, 7) + ' cannot be listed: ' + reasonOf(err).trim())
  }
  const files: RecordFile[] = []
  for (const entry of entries) {
    const name = String(entry?.name ?? '')
    if (entry?.kind === 'dir' || name.startsWith('.') || !name.endsWith('.json')) continue
    let text = ''
    try {
      text = String(await $.fs.read(dir + '/' + name))
    } catch {
      // Left empty: it is named as unreadable.
    }
    files.push({ name, text })
  }
  return files
}

/*
 * A rebase that leaves a pull request's own commits unchanged keeps its review, its norms check (if one ran) and
 * its E2E waiver: a kind with no record at the head counts as present when an earlier head of the
 * same pull request holds one, clean, passed or waived, and that head's fingerprint is the head's
 * (the engine's pr-fingerprint: the diffs of the pull request's k commits along first parents, so a
 * parent branch rewritten below them changes nothing). An E2E pass is run again at the new head, and
 * CI is always read at it. An earlier head carries only when it held as many commits of the pull
 * request as the head: the count each gate read finds at its head is kept in the data directory, with
 * the fingerprint once computed over that count (version 3: the files of version 1 and 2, whose count
 * may be another head's, are never read). A merge of the base into the branch changes the commits and their
 * count, so a head holding one is told by the pull request's own diff against its base (the engine's `diff`),
 * whatever the counts, and so is an earlier head holding one when the head has none and as many commits: a merge
 * that touches none of the pull request's files leaves the diff as it is, a conflict resolved inside them
 * changes it and carries nothing. A head with no merge is told by its commits against an earlier head with none,
 * as before, and its diff is left out when the comparison cannot be read.
 */
const SHA = /^[0-9a-f]{40}$/
const FINGERPRINT = /^[0-9a-f]{64}$/
const FINGERPRINT_VERSION = 3
export const FINGERPRINT_PREFIX = 'fingerprint.'

// A head's commits' fingerprint, and the diff of the pull request at it (the engine's `diff`, asked of a head
// holding a merge of the base, which has no commits' fingerprint, and of the heads it is compared with).
type Fingerprint = { commits: number; fingerprint?: string; diff?: string }
// What the data directory keeps of a head: its commit count, and what was computed over it.
type Kept = { commits: number; fingerprint?: string; diff?: string }

async function fingerprintPath($: Mod, repo: string, pr: number, head: string): Promise<string | undefined> {
  const dir = await dataDir($)
  return dir ? dir + '/' + FINGERPRINT_PREFIX + encodeURIComponent(repo.toLowerCase()) + '.' + pr + '.' + head + '.json' : undefined
}

const countOf = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0

async function keptOf($: Mod, path: string | undefined): Promise<Kept | undefined> {
  try {
    if (!path || !(await $.fs.exists(path))) return undefined
    const kept: unknown = JSON.parse(String(await $.fs.read(path)))
    if (!isRecord(kept) || kept['v'] !== FINGERPRINT_VERSION) return undefined
    const { commits, fingerprint, diff } = kept
    if (!countOf(commits)) return undefined
    return {
      commits,
      ...(typeof fingerprint === 'string' && FINGERPRINT.test(fingerprint) ? { fingerprint } : {}),
      ...(typeof diff === 'string' && FINGERPRINT.test(diff) ? { diff } : {}),
    }
  } catch {
    return undefined
  }
}

async function writeKept($: Mod, path: string, repo: string, pr: number, head: string, kept: Kept): Promise<void> {
  await $.fs.write(path, JSON.stringify({ v: FINGERPRINT_VERSION, repo: repo.toLowerCase(), pr, head, ...kept }) + '\n').catch(() => undefined)
}

// The commit count the gate read at its head, kept for when that head is an earlier one; a count
// that changed at the same head (a base merged into it) drops the fingerprint taken over the other.
async function keepCount($: Mod, gate: Pick<Gate, 'state' | 'commits' | 'repo' | 'pr' | 'head'>): Promise<void> {
  if (gate.state !== 'open' || !countOf(gate.commits)) return
  const path = await fingerprintPath($, gate.repo, gate.pr, gate.head)
  if (path && (await keptOf($, path))?.commits !== gate.commits) await writeKept($, path, gate.repo, gate.pr, gate.head, { commits: gate.commits })
}

// The fingerprint of the pull request's own commits at a head, over `count` commits (by default the
// pull request's), and with `needDiff` the diff of the pull request at it too, or a throw naming why
// there is none. A head holding a merge of the base has the diff only.
async function headFingerprint($: Mod, repo: string, pr: number, head: string, count?: number, needDiff = false): Promise<Fingerprint> {
  const path = await fingerprintPath($, repo, pr, head)
  const kept = await keptOf($, path)
  if (kept && (kept.fingerprint || kept.diff) && (count === undefined || kept.commits === count) && (!needDiff || kept.diff)) {
    return { commits: kept.commits, ...(kept.fingerprint ? { fingerprint: kept.fingerprint } : {}), ...(kept.diff ? { diff: kept.diff } : {}) }
  }
  const computed: unknown = JSON.parse(await runGh($, 'pr-fingerprint', { pr, head, merges: true, ...(count === undefined ? {} : { count }) }, repo))
  const { fingerprint, diff, commits } = isRecord(computed) ? computed : {}
  const answered = (value: unknown): value is string => typeof value === 'string' && FINGERPRINT.test(value)
  if (!countOf(commits) || (!answered(fingerprint) && !answered(diff)) || (needDiff && !answered(diff))) throw new Error('pr-fingerprint answered no fingerprint')
  const got: Fingerprint = { commits, ...(answered(fingerprint) ? { fingerprint } : {}), ...(answered(diff) ? { diff } : {}) }
  if (path) await writeKept($, path, repo, pr, head, got)
  return got
}

// The pull requests each head directory's records name, by path, as of the directory's mtime: a
// directory whose records name other pull requests only is not read again until a record lands in it.
const headPrs = new Map<string, { mtimeMs: number; prs: number[] }>()

// The records of the gate's pull request at its earlier heads, read once each, by head, and the
// first head whose records cannot be listed, by why.
async function earlierRecords($: Mod, gate: Gate, root: string): Promise<{ found: Map<string, RecordFile[]>; unread?: string | undefined }> {
  const dir = root + '/' + gate.repo.toLowerCase()
  const found = new Map<string, RecordFile[]>()
  let unread: string | undefined
  let heads: string[]
  try {
    heads = (await $.fs.list(dir))
      .filter((x) => x?.kind === 'dir' && SHA.test(String(x.name)) && x.name !== gate.head)
      .map((x) => String(x.name))
  } catch {
    return { found }
  }
  for (const head of heads) {
    const path = dir + '/' + head
    let mtimeMs = NaN
    try {
      mtimeMs = Number((await $.fs.stat(path)).mtimeMs)
    } catch {
      // Read as changed.
    }
    const known = headPrs.get(path)
    if (known && known.mtimeMs === mtimeMs && !known.prs.includes(Number(gate.pr))) continue
    let files: RecordFile[]
    try {
      files = await headRecords($, gate, head)
    } catch (err: unknown) {
      // Unread, it may hold any kind of the pull request: no earlier head carries.
      unread ??= reasonOf(err).trim()
      continue
    }
    // A file that does not parse may be the pull request's: such a directory is read every time.
    if (Number.isFinite(mtimeMs) && unreadableRecords(files).length === 0) headPrs.set(path, { mtimeMs, prs: recordPrs(files) })
    found.set(head, files)
  }
  return { found, unread }
}

/*
 * The records the earlier heads of the same commits carry to the gate's head, for the kinds it has
 * none of: per kind, the latest record by its time across every earlier head of the same commit count
 * and fingerprint, so a newer failure at one of them is never hidden by an older pass at another. An
 * earlier head that cannot be fingerprinted may hold that newer failure: the kinds it has records of
 * are carried from no head, and every kind when the records of a head cannot be listed. A record file
 * of a head of the same diff that does not parse may be that failure too: its kind is carried from no head.
 * A line on a fingerprint that cannot be taken asks nothing of anyone: the debug log's. The others go where `sink` says.
 */
// The kind of a review's record.
const REVIEWED: PrRecord['kind'] = 'review'

async function carriedRecords($: Mod, gate: Gate, files: RecordFile[], sink: () => Promise<Sink> = async () => 'transcript'): Promise<Carried[]> {
  await keepCount($, gate)
  // A tests record carries only to a stacked pull request: the bottom one reads no light CI.
  const possible = KINDS.filter((kind) => kind !== SCRIPTED.kind || gate.stacked === true)
  const wanted = gate.state === 'open' ? unrecorded(gate, files).filter((kind) => possible.includes(kind)) : []
  const root = wanted.length > 0 ? await recordsRoot($) : undefined
  if (!root) return []
  const { found, unread } = await earlierRecords($, gate, root)
  const waivers: Carried[] = []
  for (const kind of unread ? [] : WAIVED.filter((k) => wanted.includes(k))) {
    const waiver = durableWaiver(gate, found, kind)
    if (waiver) waivers.push(waiver)
  }
  // A waiver stands beside what the same diff carries, or alone.
  const withWaiver = (carried: Carried[]): Carried[] => [...carried, ...waivers.filter((w) => !carried.some((c) => c.kind === w.kind))]
  // A line on the kinds not carried leaves out the kinds a waiver stands for.
  const uncarried = (reason: string, to: Sink, kinds: PrRecord['kind'][] = wanted) => {
    const left = kinds.filter((kind) => !waivers.some((w) => w.kind === kind))
    if (left.length > 0) note($, uncarriedLine(gate.repo, gate.pr, gate.head, reason, left.length === possible.length ? undefined : left), to)
  }
  const candidates: Array<{ head: string; latest: PrRecord[]; unreadable: Array<{ name: string; kinds: PrRecord['kind'][] }> }> = []
  for (const [head, records] of found) {
    const at = headLatest(gate, head, records)
    const latest = wanted.flatMap((kind) => at.get(kind) ?? [])
    const unreadable = unreadableRecords(records)
      .map((file) => ({ name: file.name, kinds: file.kinds.filter((kind) => wanted.includes(kind)) }))
      .filter((file) => file.kinds.length > 0)
    if (latest.length > 0 || unreadable.length > 0) candidates.push({ head, latest, unreadable })
  }
  if (!candidates.some((c) => c.latest.some((record) => carries(record) || record.kind === REVIEWED))) return withWaiver([])
  if (unread) {
    uncarried(unread, await sink())
    return withWaiver([])
  }
  let current: Fingerprint
  try {
    current = await headFingerprint($, gate.repo, gate.pr, gate.head, countOf(gate.commits) ? gate.commits : undefined)
  } catch (err: unknown) {
    uncarried(gate.head.slice(0, 7) + "'s commits cannot be fingerprinted: " + reasonOf(err).trim(), 'debug')
    return withWaiver([])
  }
  const newest = new Map<PrRecord['kind'], { record: PrRecord; from: string }>()
  const blocked = new Set<PrRecord['kind']>()
  // The latest record of each kind at the earlier heads the pull request's commits have changed since. What follows a review
  // is its correction, which needs green CI and no second reading (the operator's ruling, 2026-12-26): once one of them is a
  // review, it stands at the head whatever it found, and so does a record of another kind that passed.
  const before = new Map<PrRecord['kind'], { record: PrRecord; from: string }>()
  const past = (latest: PrRecord[], from: string): void => {
    for (const record of latest) {
      const held = before.get(record.kind)
      // At the same time, the record that carries nothing wins.
      if (!held || record.at > held.record.at || (record.at === held.record.at && !carries(record))) before.set(record.kind, { record, from })
    }
  }
  for (const { head, latest, unreadable } of candidates) {
    const unreadKinds = wanted.filter((kind) => unreadable.some((file) => file.kinds.includes(kind)))
    // A head with no merge of the base is told by its commits (then of the same count); one with a merge, or
    // compared with one, by the pull request's diff, which a merge that changes none of its files leaves as it is.
    let same: boolean | undefined
    let earlier: Fingerprint
    const blame = (err: unknown, whose: string): void => {
      const kinds = wanted.filter((kind) => unreadKinds.includes(kind) || latest.some((record) => record.kind === kind))
      for (const kind of kinds) blocked.add(kind)
      uncarried(whose + "'s commits cannot be fingerprinted: " + reasonOf(err).trim(), 'debug', kinds)
    }
    try {
      const kept = await keptOf($, await fingerprintPath($, gate.repo, gate.pr, head))
      if (!kept) throw new Error('the pull request was never read at that head, its commit count is not known')
      if (current.fingerprint && kept.commits !== current.commits) {
        // Other commits. A review that failed there stands only once the diff has changed: a merge of the base corrects nothing.
        const failed = latest.some((record) => record.kind === REVIEWED && !carries(record))
        if (failed) {
          earlier = await headFingerprint($, gate.repo, gate.pr, head, kept.commits, true)
          current = current.diff ? current : await headFingerprint($, gate.repo, gate.pr, gate.head, current.commits, true)
          if (earlier.diff === current.diff) {
            blocked.add(REVIEWED)
            continue
          }
        }
        past(latest, head)
        continue
      }
      earlier = await headFingerprint($, gate.repo, gate.pr, head, kept.commits, !current.fingerprint)
      if (current.fingerprint && earlier.fingerprint) same = earlier.fingerprint === current.fingerprint
    } catch (err: unknown) {
      blame(err, head.slice(0, 7))
      continue
    }
    if (same === undefined) {
      // The head's own diff, which may not have been asked yet: a failure to read it is the head's, not the earlier one's.
      try {
        current = current.diff ? current : await headFingerprint($, gate.repo, gate.pr, gate.head, current.commits, true)
      } catch (err: unknown) {
        blame(err, gate.head.slice(0, 7))
        continue
      }
      same = earlier.diff !== undefined && earlier.diff === current.diff
    }
    if (!same) {
      past(latest, head)
      continue
    }
    if (unreadKinds.length > 0) {
      for (const kind of unreadKinds) blocked.add(kind)
      const files = unreadable.map((file) => head.slice(0, 7) + "'s record " + file.name + ' does not parse').join(', ')
      uncarried(files, await sink(), unreadKinds)
    }
    for (const record of latest) {
      const before = newest.get(record.kind)?.record
      // At the same time, the record that carries nothing wins.
      if (!before || record.at > before.at || (record.at === before.at && !carries(record))) newest.set(record.kind, { record, from: head })
    }
  }
  return withWaiver(wanted.flatMap((kind): Carried[] => {
    const kept = newest.get(kind)
    if (kept && carries(kept.record) && !blocked.has(kind)) return [{ kind, from: kept.from }]
    // No newer record of the same diff: what was recorded before the correction stands.
    const stood = before.get(kind)
    if (!before.has(REVIEWED) || !stood || blocked.has(kind) || (kept && kept.record.at >= stood.record.at)) return []
    if (kind === REVIEWED) return [{ kind, from: stood.from, corrected: stood.record.result }]
    return carries(stood.record) ? [{ kind, from: stood.from }] : []
  }))
}

// ---- E2E a pull request does not need (e2e-scope.ts) ----

// The files of a pull request, or a throw: never read as none.
async function prFiles($: Mod, repo: string, pr: number): Promise<PrFile[]> {
  return parsePrFiles(await runGh($, 'pr-files', { pr }, repo))
}

// The repository's exemption file as it stands, or undefined when there is none or it cannot be read.
async function readExemption($: Mod, repo: string, pathOf: (dir: string, repo: string) => string = exemptionPath): Promise<Exemption | undefined> {
  try {
    const dir = await dataDir($)
    if (!dir) return undefined
    const path = pathOf(dir, repo)
    if (!(await $.fs.exists(path))) return undefined
    return parseExemption(JSON.parse(String(await $.fs.read(path))))
  } catch {
    return undefined
  }
}

// The repository's lane with no review as its own file holds it, or undefined: none, unread, or one that stands without
// saying it excuses the review (no lane). The review is read here alone: an E2E exemption's file excuses none.
async function readLane($: Mod, repo: string): Promise<Exemption | undefined> {
  const lane = await readExemption($, repo, lanePath)
  return lane && (!lane.exempt || lane.review === true) ? lane : undefined
}

// What stands for a repository's pull requests: its E2E exemption and its lane with no review, each a file of its own.
type Standing = { exemption: Exemption | undefined; lane: Exemption | undefined }
const NO_STANDING: Standing = { exemption: undefined, lane: undefined }
const readStanding = async ($: Mod, repo: string): Promise<Standing> => ({ exemption: await readExemption($, repo), lane: await readLane($, repo) })

// Whether an exemption with an expiry has run out on the module's clock. A clock that cannot be read runs it out
// (the exemption the operator limited excuses only while it is known to stand).
// One with no expiry never reads the clock.
async function runOut($: Mod, exemption: Exemption): Promise<boolean> {
  if (exemption.until === undefined) return false
  try {
    const now = Number(await $.clock.now())
    return Number.isFinite(now) ? expired(exemption, now) : true
  } catch {
    return true
  }
}

// The pull request's check plan as it stands, or undefined when there is none or it cannot be read: then it owes every proof.
async function readPlan($: Mod, repo: string, pr: number): Promise<CheckPlan | undefined> {
  try {
    const dir = await dataDir($)
    const path = dir ? planPath(dir, repo, pr) : undefined
    if (!path || !(await $.fs.exists(path))) return undefined
    const plan = parsePlan(JSON.parse(String(await $.fs.read(path))))
    return plan && plan.repo === repo.toLowerCase() && plan.pr === pr ? plan : undefined
  } catch {
    return undefined
  }
}

// The globs of an exemption's exception list, read on the pull request's base branch and never at its head (a pull
// request would take its own files off the list), or undefined when it cannot be read there.
async function exceptedOf($: Mod, gate: Gate, path: string): Promise<string[] | undefined> {
  if (!gate.base) return undefined
  try {
    const read: unknown = JSON.parse(await runGh($, 'file-at-ref', { path, ref: gate.base }, gate.repo))
    const { content, binary } = (read ?? {}) as Record<string, unknown>
    return typeof content === 'string' && binary !== true ? parseExcepted(content) : undefined
  } catch {
    return undefined
  }
}

// Whether the exemption stands for the review of a pull request with no check plan, its exception list read only once
// every other rule holds. A base another pull request heads holds a list nobody reviewed: none is read there.
async function reviewCoverOf($: Mod, gate: Gate, exemption: Exemption, files: PrFile[] | undefined): Promise<ReviewCover> {
  const cover = coversReview(exemption, gate.labels, files)
  if (cover.excused || !cover.list || exemption.except_file === undefined) return cover
  if (gate.stacked === true) return { excused: false, why: 'it is stacked on ' + (gate.base || 'another pull request') + ', whose exception list no review read' }
  return coversReview(exemption, gate.labels, files, await exceptedOf($, gate, exemption.except_file))
}

/*
 * What stands for a pull request's records, and what the gate says beside those it still misses.
 * excused: the kinds that stand without a record at the head: those the plan excuses, E2E under the operator's exemption,
 *   the review and E2E under his lane with no review (every rule it gives: coversReview) when the pull request has no
 *   check plan, and the review and the E2E of a pull request in the light lane. Any doubt (a file, a list of files or
 *   an exception list that cannot be read) covers nothing: the records are asked as before.
 * ranOut: the exemption and the lane past the operator's limit. planned: the pull request has a check plan.
 * uncovered: the line saying why the lane does not stand for this one.
 */
type Lane = { excused: Excused; planned: boolean; ranOut: Standing; uncovered?: string }

async function laneOf($: Mod, gate: Gate): Promise<Lane> {
  const held = await readStanding($, gate.repo)
  const exemptionOut = held.exemption?.exempt === true && (await runOut($, held.exemption))
  const laneOut = held.lane?.exempt === true && (await runOut($, held.lane))
  const standing = held.exemption?.exempt === true && !exemptionOut ? held.exemption : undefined
  const lane = held.lane?.exempt === true && !laneOut ? held.lane : undefined
  let files: PrFile[] | undefined
  if ((standing && standing.paths.length > 0) || (lane && (lane.paths.length > 0 || lane.except_file !== undefined))) {
    files = await prFiles($, gate.repo, Number(gate.pr)).catch(() => undefined)
  }
  const line = standing && covers(standing, gate.labels, files) ? exemptionLine(standing) : undefined
  const plan = await readPlan($, gate.repo, Number(gate.pr))
  // A check plan states the review it wants: the lane stands for none it planned.
  const review = lane && !plan ? await reviewCoverOf($, gate, lane, files) : undefined
  const laneLine = lane && review?.excused ? exemptionLine(lane) : undefined
  return {
    excused: {
      ...lightExcuses(plan !== undefined, gate, await lightCiOffOf($, gate)),
      // A pull request of the lane owes green CI alone; the E2E exemption, where it covers, names its own line.
      ...(laneLine ? { review: laneLine, e2e: laneLine } : {}),
      ...(line ? { e2e: line } : {}),
      ...planExcuses(plan),
    },
    planned: plan !== undefined,
    ranOut: { exemption: exemptionOut ? held.exemption : undefined, lane: laneOut ? held.lane : undefined },
    ...(lane && review && !review.excused && review.why !== undefined ? { uncovered: uncoveredLine(lane, review.why) } : {}),
  }
}

// What a pull request misses, and a line more beside a record the exemption or the lane would have stood for:
// - its review record is missing and the lane does not stand for it: the line says why;
// - the E2E exemption ran out while its E2E record is missing, or the lane while its review or E2E record is and it has
//   no check plan: the operator's limit is why it no longer stands. A rule by labels the pull request does not carry,
//   or a run that failed, was never theirs to excuse: no line. A rule by paths is not read here, the line stays.
function missingWithLane(gate: Gate, missing: string[], lane: Lane): string[] {
  const lacks = (kind: string) => missing.some((item) => item.startsWith(kind + ': no record'))
  const carries = (labels: readonly string[]) => labels.some((label) => gate.labels.some((carried) => carried.toLowerCase() === label.toLowerCase()))
  const out = [...missing]
  if (lane.uncovered !== undefined && lacks('review')) out.push(lane.uncovered)
  const { exemption, lane: gone } = lane.ranOut
  if (exemption && lacks('e2e') && (exemption.paths.length > 0 || covers(exemption, gate.labels, undefined))) out.push(expiryLine(exemption))
  if (gone && !lane.planned && (lacks('review') || lacks('e2e')) && (gone.labels.length === 0 || carries(gone.labels))) out.push(expiryLine(gone))
  return out.length > missing.length ? out : missing
}

type Readiness = { gate?: Gate; missing: string[]; carried?: Carried[]; error?: string }

// What a pull request misses at its head, read from GitHub and the records.
// `holding`: the gate's holder stands in for the CI it cannot yet read (the act's reading); a bare read names the Ready path's own items.
async function readiness($: Mod, repo: string, pr: number, sha?: string, holding = true): Promise<Readiness> {
  let gate: Gate
  try {
    gate = parseGate(await runGh($, 'pr-gate', { pr }, repo))
  } catch (err: unknown) {
    return { missing: [], error: reasonOf(err).trim() }
  }
  let files: RecordFile[]
  try {
    files = await headRecords($, gate)
  } catch (err: unknown) {
    if (err instanceof RecordsUnread) return { gate, missing: [], error: err.message }
    throw err
  }
  const carried = await carriedRecords($, gate, files)
  const lane = await laneOf($, gate)
  const missing = missingItems(gate, files, sha, lane.excused, carried, holding ? 'gate' : undefined, await lightCiOffOf($, gate))
  return { gate, missing: missingWithLane(gate, missing, lane), carried }
}

/*
 * The Ready label follows the gate: whenever the module learns something that can complete or
 * break readiness (a record written, the gate or the checks read through the tool), it reads the
 * three at the head and puts Ready, or Not Ready back on a pull request carrying Ready. The head is
 * read again just before the write, and a head that moved meanwhile gets no label. The draft
 * state is left as it is, never put back. The
 * labels the gate leaves (labels, draft) when it wrote, and the line it says, or none: always
 * names what is missing too. It never fails the call it follows.
 */
// `unwritten`: the gate read at the head, its label not written (the reconciler keeps the reading all the same).
// `held`: Ready held over a Not Ready this machine did not set, until when (ms) at the earliest; none when the clock cannot be read.
// `moved`: the head moved while the gate read it; the next beat reads it again.
type Followed = { line?: string; moved?: boolean; labels?: string[]; draft?: boolean; missing?: string[]; gate?: Gate; unwritten?: { gate: Gate; missing: string[] }; held?: { until: number | undefined; failing?: boolean } }

const flapKey = (repo: string, pr: number) => repo.toLowerCase() + '#' + pr

// The reconciler's say on a label about to be written: `copies` whether to hold it for the forge copy of the head's plan and exemption,
// `flap` whether to hold it as another machine keeps undoing it (it says so itself, once). `session`: the one it runs in, whose lines go by sinkOf.
type Watch = { session: string; copies: (gate: Gate, move: LabelMove) => boolean; flap: (gate: Gate, move: LabelMove) => Promise<boolean> }

// Where a line of the reconciler on a pull request goes: it runs in whichever session holds the lease, which is shown the line only when it
// pushed that head, the one sign the pull request is its own. A line asked by the session's own call (no watch) is shown.
async function sinkOf($: Mod, watch: { session: string } | undefined, head: string): Promise<Sink> {
  return !watch || (await pushersOf($, head)).has(watch.session) ? 'transcript' : 'debug'
}

// What this machine saw of a pull request's label, shared by the reconciler and the tools of every session: a file of the
// data directory, changed under core's store lock. Without a data directory, what this module instance saw.
const seenInMemory = new Map<string, Seen>()

// Notes the labels the gate read at its head, and gives what this machine saw of them (reconcile.ts seenLabel).
async function noteSeen($: Mod, repo: string, pr: number, gate: Gate, now: number): Promise<Seen> {
  return changeSeen($, repo, pr, (current) => seenLabel(current, gate.head, gate.labels, now))
}

// Notes the label this machine wrote.
async function noteWrote($: Mod, repo: string, pr: number, head: string, move: LabelMove, now: number): Promise<void> {
  await changeSeen($, repo, pr, () => seenWrote(head, move, now))
}

async function changeSeen($: Mod, repo: string, pr: number, change: (current: Seen | undefined) => Seen): Promise<Seen> {
  const data = await dataDir($)
  const memory = flapKey(repo, pr)
  if (!data) {
    const next = change(seenInMemory.get(memory))
    seenInMemory.set(memory, next)
    return next
  }
  let next: Seen | undefined
  try {
    await updateOver(journalIoOf($), seenPath(data, repo, pr), (current) => {
      const kept = parseSeen(current)
      next = change(kept)
      return kept !== undefined && seenText(kept) === seenText(next) ? undefined : seenText(next)
    })
  } catch (err: unknown) {
    // A file that cannot be read or written leaves what was seen where it was: this instance's.
    note($, 'github: what was seen of ' + repo + '#' + pr + ' was not kept in its file: ' + reasonOf(err).trim(), 'debug')
    next = change(seenInMemory.get(memory))
    seenInMemory.set(memory, next)
  }
  return next ?? change(undefined)
}

// One line of the label log per label the module writes (reconcile.ts labelLogPath). `missing`: what the gate read as
// missing when it decided; undefined, none was read. A line that cannot be written is the debug log's: the label stands.
async function logLabel($: Mod, repo: string, pr: number, head: string, move: LabelMove, path: string, missing?: readonly string[]): Promise<void> {
  try {
    const data = await dataDir($)
    if (!data) throw new Error('no data directory')
    const now = await nowMs($)
    const session = String(await Promise.resolve().then(() => $.session.id()).catch(() => ''))
    const line = [Number.isFinite(now) ? new Date(now).toISOString() : '-', repo + '#' + pr, head ? head.slice(0, 7) : '-', move,
      'by ' + path + ', session ' + (session || '-') + ':',
      missing === undefined ? 'missing not read' : missing.length === 0 ? 'nothing missing' : 'missing ' + missing.join(', ')].join(' ')
    await updateOver(journalIoOf($), labelLogPath(data), (current) =>
      [...(current ?? '').split('\n').filter(Boolean), line.replace(/\s+/g, ' ')].slice(-LABEL_LOG_LINES).join('\n') + '\n')
  } catch (err: unknown) {
    note($, 'github: the label written on ' + repo + '#' + pr + ' is not logged: ' + reasonOf(err).trim(), 'debug')
  }
}

// What the reconciler tells the tools of the machine's sessions about the forge, a file each in the data directory (listedPath, failingPath):
// 'listed' when it last listed a repository and imported its statuses, 'failing' the last listing whose statuses it could not import (ms).
// The file, or what this instance holds when it cannot be written. Undefined when it is not known.
type Marker = 'listed' | 'failing'
const markersInMemory = new Map<string, number>()
const markerPath = (kind: Marker, data: string, repo: string): string => (kind === 'listed' ? listedPath(data, repo) : failingPath(data, repo))

async function markerAt($: Mod, kind: Marker, repo: string): Promise<number | undefined> {
  const data = await dataDir($)
  const read = data ? Number(await textOf($, markerPath(kind, data, repo))) : NaN
  const kept = markersInMemory.get(kind + ' ' + repo.toLowerCase())
  const known = [read, kept].filter((at): at is number => at !== undefined && Number.isFinite(at) && at > 0)
  return known.length > 0 ? Math.max(...known) : undefined
}

// Keeps the marker at `at`. A file that cannot be written is said once; this instance then holds it.
async function noteMarker($: Mod, rec: Reconciler, kind: Marker, repo: string, at: number): Promise<void> {
  const data = await dataDir($)
  const memory = kind + ' ' + repo.toLowerCase()
  try {
    if (!data) throw new Error('no data directory')
    await writeAtomicOver(journalIoOf($), markerPath(kind, data, repo), String(at) + '\n')
    markersInMemory.delete(memory)
  } catch {
    markersInMemory.set(memory, at)
    const where = data ? markerPath(kind, data, repo) : 'the data directory'
    sayOnce($, rec, 'github: the ' + (kind === 'listed' ? 'listing' : 'failed import') + ' of ' + repo + ' could not be kept in ' + where + ' for the tools of the machine\'s other sessions: a Ready they hold over another machine\'s Not Ready waits for the forge to be read')
  }
}

// Whether the forge, read now, holds nothing the other machine wrote at the head that this machine lacks (forge-sync.ts: no record,
// plan, exemption or lane to import): the Not Ready that pull request carries then rests on no record anywhere, and the gate judges the
// records this machine holds. Anything the read cannot settle (no listing, no account, another head, unreadable records) is no.
async function forgeBringsNothing($: Mod, repo: string, pr: number, head: string): Promise<boolean> {
  try {
    const at = await nowMs($)
    const root = await recordsRoot($)
    if (!Number.isFinite(at) || !root || !(await dataDir($))) return false
    const listing = parseListing(await runGh($, 'pr-panel', { reconcile: true }, repo))
    const row = listing.rows.find((listed) => listed.number === pr)
    if (!row || row.head !== head || row.statuses === undefined || !listing.viewer) return false
    const records = await recordsAt($, root, repo, head)
    if (records === undefined) return false
    const sync = forgeSync({
      repo, statuses: row.statuses, viewer: listing.viewer, records, plan: await readPlan($, repo, pr), ...(await readStanding($, repo)), listedAt: at,
    })
    return sync.records.length === 0 && sync.plan === undefined && sync.exemption === undefined && sync.lane === undefined && sync.unposted.length === 0
  } catch {
    return false
  }
}

// watch: the reconciler's, which holds a label that another machine keeps undoing and one that waits for the copy of a plan or an
// exemption to reach the forge. Whoever follows, Ready is held over a Not Ready this machine did not set (`held`: when it may go). act: an explicit
// act (pr-ready, pr-merge, pr-readiness ready) follows: its hold has no ceiling.
async function followGate($: Mod, repo: string, pr: number, known?: Gate, always = false, watch?: Watch, act = false): Promise<Followed> {
  if (outsideMethod(repo)) return { missing: [] }
  const read = await readGate($, repo, pr, known, always, watch, act)
  const followed = act ? read : await undraftForCi($, repo, pr, read, watch)
  // The reconciler writes its own reading (reconcilePr).
  if (!watch) await refreshReading($, repo, pr, followed)
  return followed
}

// The reading the reconciler kept of a pull request, rewritten by a gate read outside it (a tool's, after the record it wrote):
// the orchestrator reads that file, and would act on the head as it stood before until the next beat. None kept: nothing to correct.
// No fingerprint: a reconciler started afresh reads the gate again.
async function refreshReading($: Mod, repo: string, pr: number, followed: Followed): Promise<void> {
  const { gate, missing } = followed.unwritten ?? followed
  if (!gate || !missing) return
  try {
    const config = await configDir($)
    if (!config) return
    const path = reconcilePath(config, repo, pr)
    const kept = parseReconcile((await textOf($, path)) ?? '')
    if (!kept) return
    const reading = {
      ...kept, head: gate.head, base: gate.base ?? kept.base, draft: followed.draft ?? gate.draft, labels: followed.labels ?? gate.labels, ci: gate.ci, missing,
      at: new Date(await nowMs($)).toISOString(), fingerprint: '',
    }
    await writeAtomicOver(journalIoOf($), path, JSON.stringify(reading) + '\n')
  } catch (err: unknown) {
    note($, 'github: the kept reading of ' + repo + '#' + pr + ' was not rewritten: ' + reasonOf(err).trim(), 'debug')
  }
}

// Whether the module may write on a pull request unasked: the account's own only, an unread author or account being
// another's. The reconciler's (watch) are its own already, by its listing (listRepo).
const ownedBy = (gate: Gate, watch?: Watch): boolean => watch !== undefined || gate.mine === true

// Pull requests (repo#pr@head) taken out of draft for their CI by this instance: a head the operator put back to draft is not taken out again.
const undraftedForCi = new Set<string>()

// Whether the repository has a label that runs a draft's CI (`run-ci-on-draft`): its sessions ask the run with it, and out of draft every push would
// start one. The labels are read at most once an hour; unread, this head is left a draft until the next read.
async function asksCiByLabel($: Mod, repo: string): Promise<boolean> {
  try {
    const line: unknown = JSON.parse(await runGh($, 'api-get', { path: '/repos/' + repo + '/labels?per_page=100', paginate: true, 'max-age': 3600 }))
    const body = isRecord(line) ? line['body'] : undefined
    return !Array.isArray(body) || body.some((label: unknown) => isRecord(label) && isDraftCiLabel(String(label['name'])))
  } catch {
    return true
  }
}

// A draft that misses only its CI, which its draft state keeps from running or passing (gateUndraft), leaves draft for it, still not Ready, in every
// repository with no label for that run: no session has to know the undraft or ask for it. What else it misses is the ready guard's, so a draft missing a record stays one.
async function undraftForCi($: Mod, repo: string, pr: number, followed: Followed, watch?: Watch): Promise<Followed> {
  const { gate, missing } = followed
  if (!gate || !missing || !ownedBy(gate, watch) || !(followed.draft ?? gate.draft) || gate.state !== 'open' || !ciOnlyMissing(missing)) return followed
  if (!gateUndraft({ ...gate, labels: followed.labels ?? gate.labels })) return followed
  const key = flapKey(repo, pr) + '@' + gate.head
  if (undraftedForCi.has(key) || await asksCiByLabel($, repo) || undraftedForCi.has(key)) return followed
  undraftedForCi.add(key)
  // The permission rules stand as for the tool's own CI undraft: a deny, or an explicit rule that is no allow, is no write (nobody is there to ask), said once.
  // A check that cannot be made is no permission.
  const verdict = await $.tool.check({ tool: TOOL, input: { command: 'pr-ready', args: { pr, 'for-ci': true }, repo } })
    .catch((err: unknown) => ({ decision: 'deny', rule: undefined, reason: 'the permission check failed: ' + reasonOf(err).trim() }))
  if (verdict.decision === 'deny' || (verdict.rule && verdict.decision !== 'allow')) {
    note($, 'github: ' + repo + '#' + pr + ' not taken out of draft for its CI: ' + (verdict.reason || 'a permission rule on pr-ready'), await sinkOf($, watch, gate.head))
    return followed
  }
  try {
    await runGh($, 'pr-ready', { pr, 'for-ci': true }, repo)
  } catch (err: unknown) {
    // Said by itself, whatever line the gate has, and tried again at the next read of this head.
    undraftedForCi.delete(key)
    note($, 'github: ' + repo + '#' + pr + ' not taken out of draft for its CI: ' + reasonOf(err).trim(), await sinkOf($, watch, gate.head))
    return followed
  }
  // Done, nothing asked: the reconciler's own undraft is the debug log's.
  note($, ciUndraftLine(repo, pr), watch ? 'debug' : 'transcript')
  return { ...followed, draft: false }
}

// The hold on a move over a Not Ready this machine did not set, as it stands at `readAt`; `givenUp`: its ceiling let it go.
async function holdOn($: Mod, repo: string, pr: number, head: string, seen: Seen | undefined, move: LabelMove, readAt: number, act: boolean,
  watched: boolean): Promise<{ held?: { until: number; failing: boolean }; givenUp: boolean }> {
  const listedAt = await markerAt($, 'listed', repo)
  // The ceiling is for the label alone, and not while the import of the other machine's statuses fails.
  const failing = ((await markerAt($, 'failing', repo)) ?? 0) > (listedAt ?? 0)
  const ceiling = act || failing ? undefined : readAt
  const until = foreignHold(seen, move, listedAt, ceiling)
  // A tool reads the forge itself once the wait is over, when the reconciler's listing is not there to wait for: a Not Ready no
  // record holds up goes. Inside the wait the other machine's reconciler may still be posting what justifies it.
  if (until !== undefined && (watched || until > readAt || !(await forgeBringsNothing($, repo, pr, head)))) return { held: { until, failing }, givenUp: false }
  return { givenUp: ceiling !== undefined && foreignGivenUp(seen, move, listedAt, ceiling) }
}

// What a bare read adds when the gate reads ready: the hold readGate would meet, none otherwise. The sighting is noted, so
// the wait it names runs from now at the latest; no label is written.
async function bareHold($: Mod, repo: string, pr: number, gate: Gate | undefined): Promise<string> {
  if (!gate || labelMove(gate, []) !== 'ready') return ''
  const now = await nowMs($)
  if (!Number.isFinite(now)) return gate.labels.some((label) => label.toLowerCase() === NOT_READY) ? bareHeldText(undefined, now) : ''
  const { held } = await holdOn($, repo, pr, gate.head, await noteSeen($, repo, pr, gate, now), 'ready', now, false, false)
  return held ? bareHeldText(held.until, now, held.failing) : ''
}

async function readGate($: Mod, repo: string, pr: number, known?: Gate, always = false, watch?: Watch, act = false): Promise<Followed> {
  let gate: Gate
  let missing: string[]
  let excused: Excused
  let accepted: string | undefined
  let carried: Carried[]
  let ciText: string | undefined
  try {
    gate = known ?? parseGate(await runGh($, 'pr-gate', { pr }, repo))
    const lane = await laneOf($, gate)
    excused = lane.excused
    const files = await headRecords($, gate)
    const { head } = gate
    carried = await carriedRecords($, gate, files, () => sinkOf($, watch, head))
    const off = await lightCiOffOf($, gate)
    missing = missingWithLane(gate, missingItems(gate, files, undefined, excused, carried, undefined, off), lane)
    accepted = reviewAccepted(gate, files)
    ciText = stackedCi(gate, files, carried, off)
  } catch (err: unknown) {
    return { line: gateLeftLine(repo, pr, reasonOf(err).trim()) }
  }
  const readAt = await nowMs($)
  const seen = Number.isFinite(readAt) ? await noteSeen($, repo, pr, gate, readAt) : undefined
  const move = labelMove(gate, missing, act)
  if (!move) {
    if (always && gate.state === 'open' && missing.length > 0) return { line: gateMissingLine(repo, pr, gate.head, missing, accepted, carried), missing, gate }
    return { missing, gate }
  }
  if (watch?.copies(gate, move)) return { missing, gate }
  if (!Number.isFinite(readAt)) {
    // The sighting cannot be dated, so a Not Ready cannot be told this machine's from another's: Ready waits for a clock (no
    // ceiling: it needs the time too, and a host that cannot tell it is broken, not slow).
    if (move === 'ready' && gate.labels.some((label) => label.toLowerCase() === NOT_READY)) return { line: gateHeldLine(repo, pr, gate.head, undefined, readAt), missing, gate, held: { until: undefined } }
  } else {
    const { held, givenUp } = await holdOn($, repo, pr, gate.head, seen, move, readAt, act, watch !== undefined)
    if (held) return { line: gateHeldLine(repo, pr, gate.head, held.until, readAt, held.failing), missing, gate, held }
    if (givenUp) note($, gateHeldGivenUpLine(repo, pr, gate.head, FOREIGN_CEILING_MS / 60_000), watch ? 'debug' : 'transcript')
  }
  if (watch && (await watch.flap(gate, move))) return { missing, gate }
  if (!ownedBy(gate, watch)) return { missing, gate }
  let now: HeadRead
  try {
    now = parseHeadRead(await runGh($, 'pr-gate', { pr, 'head-only': true }, repo))
  } catch (err: unknown) {
    return { line: gateLeftLine(repo, pr, reasonOf(err).trim()) }
  }
  if (now.head !== gate.head) return { line: gateMovedLine(repo, pr, gate.head, now.head), moved: true }
  try {
    await runGh($, 'pr-readiness', { pr, state: move }, repo)
  } catch (err: unknown) {
    return { line: gateUnwrittenLine(repo, pr, reasonOf(err).trim()), unwritten: { gate, missing } }
  }
  await logLabel($, repo, pr, gate.head, move, watch ? 'the reconciler' : act ? 'an act' : 'gate read', missing)
  // Every write is noted, the tool's too: only the same label put again counts as undone by another machine.
  if (reconciler) {
    reconciler.flaps.set(flapKey(repo, pr), flapWrote(reconciler.flaps.get(flapKey(repo, pr)), gate.head, move))
  }
  const written = await nowMs($)
  if (Number.isFinite(written)) await noteWrote($, repo, pr, gate.head, move, written)
  const labels = [...now.labels.filter((label) => ![READY, NOT_READY].includes(label.toLowerCase())), move === 'ready' ? 'Ready' : 'Not Ready']
  const draft = now.draft
  if (move === 'ready') return { line: gateReadyLine(repo, pr, gate.head, accepted, excused, carried, ciText), labels, draft, missing, gate }
  return { line: gateNotReadyLine(repo, pr, gate.head, missing, carried), labels, draft, missing, gate }
}

/*
 * The reconciler: one per machine, the session holding the lease (reconcile.ts). At each beat it lists the open pull
 * requests of the repositories it follows when their listing is due (`pr-panel --reconcile`, one GitHub call a
 * repository), then runs the gate (followGate) on each pull request whose fingerprint changed since its last reading,
 * GATES_PER_TICK at most. Each reading is kept under the configuration
 * directory (core's pr-reconcile.ts), where the orchestrator reads it. It runs on the module's timer, never inside a
 * tool call or a hook, one beat at a time; a beat that fails is one line, and the next beat tries again.
 */
type Reconciler = {
  timer?: { cancel: () => void }
  me: string
  running: boolean
  // Each repository's next listing, the open pull requests it last listed, the account that listed them and when (ms).
  repos: Map<string, Listed>
  // The fingerprint of each pull request's last reading, by repo#pr; a gate that failed, with its fingerprint and when.
  kept: Map<string, string>
  failed: Map<string, { fingerprint: string; at: number }>
  // What each head was last copied with to and from the forge (forge-sync.ts), by repo#pr: what it read, when, and whether all went through.
  synced: Map<string, { key: string; at: number; ok: boolean; imported: boolean }>
  // The label last written to each pull request, by repo#pr, and how often another machine took it away (reconcile.ts flapCheck).
  flaps: Map<string, Flap>
  // The plan and the exemption each head holds that are not on the forge yet, by repo#pr: refused, or over the beat's budget.
  unpublished: Map<string, ForgePost[]>
  // A move held back, by repo#pr, for the fingerprint it was read at: the gate is not read again before `until` (ms), nor while the
  // same copies are missing. `since`: when this fingerprint was first held.
  held: Map<string, { fingerprint: string; until: number; unpublished: string; since: number }>
  // The head each pull request's gate last read here, and whether the last of its heads holding records held copies only.
  gated: Map<string, string>
  elsewhere: Map<string, boolean>
  edgeSeen: number
  counts: Counts
  // The lines said and not yet forgotten, each with where it went, and whether this beat said one: a beat that said none lets the same failures be said again.
  said: Set<string>
  saidNow: boolean
  // The reasons said of each failing step (a listing, a copy, a post), by step: said once each until the step goes through.
  told: Map<string, Set<string>>
  // The outage of GitHub the reconciler has said and not seen over: since when listings go through again, none while the last one found it unreachable.
  // Its line, and whether the session was shown it (the debug log has it otherwise, and its end).
  outage: { answeringSince: number | undefined; line: string; shown: boolean } | undefined
  // The repositories GitHub says are archived (read-only), by its listing's flag or a refused post: neither listed nor posted to until the module reloads.
  archived: Set<string>
  // The host's session id, and the counts the journal last received.
  session: string
  journaled: Counts
  // When the journal last received them (ms), 0 before the first.
  journaledAt: number
  // No listing and no gate before this (ms): the quota ran low, or a listing was refused for the rate limit.
  quotaUntil: number
}

// What GitHub says of a repository that was archived: « Repository was archived so is read-only. ». A text naming
// only « archived » is no such refusal.
const ARCHIVED = /\barchived\b.*\bread-only\b/i

// A repository that is archived is read-only for good: what the reconciler held of it (rows, posts waiting, held moves, readings) is dropped.
function dropArchived(rec: Reconciler, repo: string): void {
  const prefix = repo.toLowerCase() + '#'
  rec.archived.add(repo)
  rec.repos.delete(repo)
  for (const map of [rec.unpublished, rec.held, rec.flaps, rec.kept, rec.failed, rec.synced]) for (const key of [...map.keys()]) if (key.toLowerCase().startsWith(prefix)) map.delete(key)
}

// kept: the listing the tools of the sessions were told of, and whether its statuses were imported.
type Listed = { schedule: Schedule; rows: ListedPr[]; viewer?: string; listedAt?: number; kept?: string }

let reconciler: Reconciler | undefined

// A file's text, undefined when it is not there or cannot be read.
const textOf = ($: Mod, path: string): Promise<string | undefined> => Promise.resolve().then(() => $.fs.read(path)).then(String, () => undefined)
// A path's mtime, 0 when it is not there or cannot be read.
const mtimeOf = ($: Mod, path: string): Promise<number> => Promise.resolve().then(() => $.fs.stat(path)).then((stat) => Number(stat.mtimeMs) || 0, () => 0)
// The directories of a directory, by name; none when it cannot be listed.
const dirsOf = async ($: Mod, path: string): Promise<string[]> =>
  (await Promise.resolve().then(() => $.fs.list(path)).catch((): FsEntry[] => [])).filter((x) => x?.kind === 'dir').map((x) => String(x.name))

// The repositories the reconciler follows at `now`: those whose records directory changed within RECENT_MS, and
// those the orchestrator's pull request file read.
async function followedRepos($: Mod, config: string, root: string, now: number): Promise<string[]> {
  const records: Array<{ repo: string; mtimeMs: number }> = []
  for (const owner of await dirsOf($, root)) {
    for (const name of await dirsOf($, root + '/' + owner)) {
      const repo = owner + '/' + name
      if (isRepoName(repo)) records.push({ repo, mtimeMs: await mtimeOf($, root + '/' + repo) })
    }
  }
  // The orchestrator's state directory where it stands by default (its override is a variable of its own), and the data root its data-root file places.
  const state = moduleDirOf(config)
  const data = dataRootOf(state, await textOf($, dataRootFileOf(state)))
  return reconciledRepos(records, prFileRepos((await textOf($, prFilePath(data))) ?? ''), now)
}

// What the gate reads on this machine for a pull request: its head's records directory, its plan, its repository's exemption and lane.
async function localOf($: Mod, root: string, data: string, repo: string, row: ListedPr, held: Standing): Promise<Local> {
  return {
    records: await mtimeOf($, root + '/' + repo + '/' + row.head),
    plan: data ? await mtimeOf($, planPath(data, repo, row.number)) : 0,
    exemption: data ? await mtimeOf($, exemptionPath(data, repo)) : 0,
    lane: data ? await mtimeOf($, lanePath(data, repo)) : 0,
    expired: (held.exemption !== undefined && (await runOut($, held.exemption))) || (held.lane !== undefined && (await runOut($, held.lane))),
  }
}

// A line the reconciler says once, however many other lines are said between: a failure that repeats at every beat is not repeated.
// It asks nothing of the session the reconciler happens to run in, so it is the debug log's unless `to` says otherwise (sinkOf).
// Once for each place it goes: a line the debug log alone had is still shown once the pull request is the session's own.
function sayOnce($: Mod, rec: Reconciler, line: string, step?: string, to: Sink = 'debug'): void {
  const key = to + ' ' + line
  if (step !== undefined) {
    // A step that fails keeps its line said until it goes through (told): other failures speaking at every beat change nothing.
    const reasons = rec.told.get(step) ?? new Set<string>()
    if (reasons.has(key)) return
    rec.told.set(step, reasons.add(key))
    note($, line, to)
    return
  }
  rec.saidNow = true
  if (rec.said.has(key)) return
  rec.said.add(key)
  note($, line, to)
}

// Whether a held move calls for a listing now: a Ready held over another machine's Not Ready that has waited long enough with no listing since.
function forgeAwaited(rec: Reconciler, repo: string, now: number): boolean {
  const listedAt = rec.repos.get(repo)?.listedAt ?? 0
  return [...rec.held].some(([key, held]) => key.startsWith(repo.toLowerCase() + '#') && held.until <= now && listedAt < held.until)
}

// A failure of the forge's call that shows GitHub cannot be reached at all: name resolution, a connection refused or reset, no route, a handshake or connection timeout, the engine's line for a socket timeout of its request (« gave no answer within »), the call's own timeout.
const UNREACHABLE = /gaierror|nodename nor servname|name or service not known|temporary failure in name resolution|connection (refused|reset|aborted)|network is unreachable|no route to host|handshake|timed out|gave no answer within|still running after/i
const REASON_MAX = 200

// Shows the session the outage the debug log alone holds, once it waits on GitHub.
function showOutage($: Mod): void {
  const outage = reconciler?.outage
  if (!outage || outage.shown) return
  outage.shown = true
  note($, outage.line)
}

// What an answer says the call failed with: a refusal, an error's text, or a readiness left unread.
function failureOf(answer: unknown): string | undefined {
  if (!isRecord(answer)) return undefined
  if (typeof answer['deny'] === 'string') return answer['deny']
  const result = typeof answer['result'] === 'string' ? answer['result'] : undefined
  return result !== undefined && (answer['isError'] === true || result.includes('readiness unverified')) ? result : undefined
}

// A GitHub call of the session's own, from its start to its answer. `failure`: what its answer failed with, undefined when it went through.
async function ownCall<T>($: Mod, call: () => Promise<T>, failure: (answer: T) => string | undefined = failureOf): Promise<T> {
  // The whole last line is read: a cause can stand past what a shown reason keeps.
  const heard = (why: string | undefined): void => {
    if (why === undefined || !UNREACHABLE.test(lastLine(why))) return
    ownCalls.refused = true
    showOutage($)
  }
  ownCalls.inFlight += 1
  try {
    const answer = await call()
    heard(failure(answer))
    return answer
  } catch (err: unknown) {
    heard(reasonOf(err).trim())
    throw err
  } finally {
    ownCalls.inFlight -= 1
  }
}

// The last meaningful line of an error's text: the exception line of a traceback, the engine's `error: …`.
const lastLine = (why: string): string => why.split('\n').map((line) => line.trim()).filter(Boolean).pop() ?? why

// That line, bounded.
function shortReason(why: string): string {
  const last = lastLine(why)
  return (last.length > REASON_MAX ? last.slice(0, REASON_MAX - 1) + '…' : last).replace(/^github:\s*/i, '')
}

// Lists a repository: its rows and its next listing, the rows kept on a failure. Whether it was listed, failed, or found GitHub unreachable.
async function listRepo($: Mod, rec: Reconciler, repo: string, now: number): Promise<'listed' | 'failed' | 'unreachable' | 'archived'> {
  const before = rec.repos.get(repo)
  let listing: Listing
  try {
    rec.counts.listings += 1
    listing = parseListing(await runGh($, 'pr-panel', { reconcile: true }, repo))
  } catch (err: unknown) {
    const why = reasonOf(err).trim()
    const limited = /rate limit/i.test(why)
    const schedule = limited ? { nextAt: now + QUOTA_WAIT_MS, idle: before?.schedule.idle ?? 0 } : nextListing(before?.schedule, now, false, [], {})
    if (limited) rec.quotaUntil = Math.max(rec.quotaUntil, schedule.nextAt)
    rec.repos.set(repo, { ...before, rows: before?.rows ?? [], schedule })
    if (UNREACHABLE.test(shortReason(why))) {
      // One line an outage, with its first reason: a later failure only starts the wait for its end anew. Shown only to a session that waits on GitHub.
      const first = !rec.outage
      const outage = rec.outage ?? { line: 'github: the reconciler cannot reach GitHub (' + shortReason(why) + '); listings resume when it answers', shown: false, answeringSince: undefined }
      rec.outage = { ...outage, answeringSince: undefined }
      if (ownCalls.refused || ownCalls.inFlight > 0) showOutage($)
      else if (first) note($, outage.line, 'debug')
      return 'unreachable'
    }
    sayOnce($, rec, 'github: the reconciler could not list ' + repo + ': ' + shortReason(why), 'list ' + repo)
    return 'failed'
  }
  rec.told.delete('list ' + repo)
  if (rec.outage) {
    const { shown } = rec.outage
    const since = rec.outage.answeringSince ?? now
    rec.outage = now - since >= OUTAGE_OVER_MS ? undefined : { ...rec.outage, answeringSince: since }
    if (!rec.outage) note($, 'github: GitHub answers again; listings resumed', shown ? 'transcript' : 'debug')
  }
  // The reconciler acts unasked under the token's user: it keeps that user's pull requests only, one of no known author
  // being another's. Whatever it does (copy, post, gate, label, undraft, reading), it does over these rows.
  const { viewer } = listing
  const rows = viewer ? listing.rows.filter((row) => row.author === viewer) : []
  const changed = JSON.stringify(before?.rows ?? null) !== JSON.stringify(rows)
  const schedule = nextListing(before?.schedule, now, changed, rows, listing.rate)
  // The quota is the account's: once low, no repository is listed and no gate read before its reset.
  if (listing.rate.remaining !== undefined && listing.rate.remaining < QUOTA_LOW) rec.quotaUntil = Math.max(rec.quotaUntil, schedule.nextAt)
  if (listing.archived) {
    // The forge's own flag, read with the listing: no row is kept, no post made, no listing made again.
    dropArchived(rec, repo)
    sayOnce($, rec, 'github: the reconciler leaves ' + repo + ' alone: it is archived (read-only), its pull requests are neither read nor posted to', 'archived ' + repo)
    return 'archived'
  }
  // A listing that names no account tells no pull request from another's: nothing is written on one, and no kept reading
  // is removed as closed. It imported nothing, which the marker says.
  rec.repos.set(repo, { rows, schedule, ...(viewer ? { viewer } : {}), listedAt: now })
  return viewer ? 'listed' : 'failed'
}

// The readings of a repository's pull requests no longer open, removed once a listing says so.
async function dropClosed($: Mod, rec: Reconciler, config: string, repo: string, rows: readonly ListedPr[]): Promise<void> {
  const open = new Set(rows.map((row) => row.number + '.json'))
  const dir = reconcileRoot(config) + '/' + repo
  const gone = (await Promise.resolve().then(() => $.fs.list(dir)).catch((): FsEntry[] => []))
    .map((entry) => String(entry?.name ?? ''))
    .filter((name) => /^\d+\.json$/.test(name) && !open.has(name))
  for (const name of gone) rec.kept.delete(repo + '#' + name.slice(0, -'.json'.length))
  // The label notes of a pull request no longer listed open go with its reading.
  const listed = new Set(rows.map((row) => flapKey(repo, row.number)))
  for (const map of [rec.flaps, rec.unpublished, rec.held]) for (const key of [...map.keys()]) if (key.startsWith(repo.toLowerCase() + '#') && !listed.has(key)) map.delete(key)
  if (gone.length === 0) return
  // What the machine saw of their labels goes with the readings.
  const data = await dataDir($)
  const forgotten = data ? gone.map((name) => seenPath(data, repo, Number(name.slice(0, -'.json'.length)))) : []
  const ran = await $.process.run(['rm', '-f', '--', ...gone.map((name) => dir + '/' + name), ...forgotten], { timeoutMs: 10_000, cwd: CHILD_CWD })
  if (ran.exitCode !== 0) sayOnce($, rec, 'github: the reconciler could not remove the readings of closed pull requests of ' + repo + ': ' + (String(ran.stderr ?? '').trim() || 'exit ' + ran.exitCode))
}

// A pull request's reading as the orchestrator reads it (core's pr-reconcile.ts).
function readingOf(repo: string, row: ListedPr, gate: Gate, missing: string[], labels: string[], draft: boolean, now: number, fingerprint: string) {
  return {
    v: RECONCILE_VERSION, repo, pr: row.number, head: gate.head, base: gate.base ?? row.base, draft, labels, ci: gate.ci, missing,
    at: new Date(now).toISOString(), fingerprint,
  }
}

// A session id of the host's shape, the only one an event names.
const SESSION_ID = /^[A-Za-z0-9._-]{1,80}$/
export const RECONCILE_CODE = 'github.reconcile.counts'

// The reconciler's counts are journaled at most this often: the journal's cap is shared with the module's refusals.
export const JOURNAL_EVERY_MS = 3_600_000

/*
 * What the reconciler did since its last event (core's audit kind `reconcile`), where telemetry's sweep reads it: looked
 * at each renewal of its lease, written at most once per JOURNAL_EVERY_MS. No forge call since (no listing, gate or move),
 * nothing written: its beats go with the next event. A journal that cannot be written is said once, and its counts go
 * with the next event.
 */
async function journalCounts($: Mod, rec: Reconciler, io: ReturnType<typeof journalIoOf>, config: string, now: number): Promise<void> {
  const { ticks, listings, gates, moves } = rec.counts
  const fact = { ticks: ticks - rec.journaled.ticks, listings: listings - rec.journaled.listings, gates: gates - rec.journaled.gates, moves: moves - rec.journaled.moves }
  if (now - rec.journaledAt < JOURNAL_EVERY_MS || fact.listings + fact.gates + fact.moves === 0) return
  const at = new Date(now).toISOString().replace(/\.[0-9]{3}Z$/, 'Z')
  const event = auditEvent({
    at, random: randomPart(), source: { plugin: 'github', code: RECONCILE_CODE }, context: { session: SESSION_ID.test(rec.session) ? rec.session : null },
    trust: 'computed', kind: 'reconcile', fact,
  })
  try {
    if (event === undefined) throw new Error('the event breaks the audit contract')
    await appendEventOver(io, journalDir(config, 'github'), event, at, false)
    rec.journaled = { ...rec.counts }
    rec.journaledAt = now
  } catch (err: unknown) {
    sayOnce($, rec, 'github: the reconciler\'s counts could not be journaled: ' + reasonOf(err).trim())
  }
}

// The deployed commit this module runs, and whether it is the installed one (none pending); undefined outside a deploy.
// A state that cannot be read says not installed: the session then takes no running lease from another.
async function runsOf($: Mod): Promise<Runs | undefined> {
  const deployed = deployedAt(String($.plugin.root))
  if (!deployed) return undefined
  let installed = false
  try {
    const state = parseDeployState((await textOf($, deployed.state)) ?? '')
    installed = !state.pending && state.history[0]?.commit === deployed.commit
  } catch { /* no state read */ }
  return { commit: deployed.commit, installed }
}

// Holds the lease at `now`: takes or renews it when due, its counts journaled. False when another session holds it.
async function holdLease($: Mod, rec: Reconciler, io: ReturnType<typeof journalIoOf>, config: string, now: number): Promise<boolean> {
  const leasePath = reconcileRoot(config) + '/' + LEASE_FILE
  const lease = parseLease(await textOf($, leasePath))
  const runs = await runsOf($)
  const whose = leaseOf(lease, rec.me, now, runs)
  if (whose === 'other') return false
  if (!leaseDue(lease, rec.me, now, runs)) return true
  // A lease is no data to keep: one that cannot be read is taken and written again, never a beat stopped.
  const lenient = { ...io, read: (path: string) => io.read(path).catch((err: unknown) => {
    sayOnce($, rec, 'github: the reconciler\'s lease could not be read, so it is taken: ' + reasonOf(err).trim())
    return undefined
  }) }
  if ((await updateOver(lenient, leasePath, (current) => takenLease(current, rec.me, now, rec.counts, runs))) === undefined) return false
  await journalCounts($, rec, io, config, now)
  return true
}

// What a head holds that is not on the forge yet, as the text a held move compares (the same copies missing, the same hold).
const unpublishedKey = (posts: readonly ForgePost[] | undefined): string => (posts ?? []).map((post) => post.name + ' ' + post.state).join(',')

// The copies a move waits for: Ready, the head's plan, exemption and lane (the other machine judges on the forge's); Not Ready, none.
const awaited = (posts: readonly ForgePost[], move: LabelMove): ForgePost[] => (move === 'ready' ? [...posts] : [])

// The gate on one pull request whose fingerprint changed, its reading kept.
async function reconcilePr(
  $: Mod, rec: Reconciler, io: ReturnType<typeof journalIoOf>, at: { config: string; root: string; data: string; now: number },
  repo: string, row: ListedPr, local: Local, fingerprint: string,
): Promise<void> {
  const key = repo + '#' + row.number
  const id = flapKey(repo, row.number)
  rec.counts.gates += 1
  // Set when the guard holds a move that is to be tried again: until when (ms).
  const waiting: { until?: number } = {}
  const before = rec.held.get(id)?.fingerprint === fingerprint ? rec.held.get(id) : undefined
  const since = before?.since ?? at.now
  const watch: Watch = {
    session: rec.session,
    copies: (gate, move) => {
      // The plan, the exemption and the lane the move rests on reach the forge first: the other machine reads them there, not the label.
      const missingCopies = awaited(rec.unpublished.get(id) ?? [], move)
      if (missingCopies.length > 0 && at.now < since + PUBLISH_WAIT_MS) {
        waiting.until = since + PUBLISH_WAIT_MS
        return true
      }
      if (missingCopies.length > 0) {
        sayOnce($, rec, 'github: the Ready label of ' + key + ' at ' + gate.head.slice(0, 7) + ' no longer waits for '
          + missingCopies.map((post) => forgeContext(post.name)).join(', ') + ' to reach the forge: it was not posted within ' + String(PUBLISH_WAIT_MS / 60_000) + ' minutes')
      }
      return false
    },
    flap: async (gate, move) => {
      // Two machines in lasting disagreement stop moving it.
      const head = gate.head
      const checked = flapCheck(rec.flaps.get(id), head, move)
      if (checked.flap) rec.flaps.set(id, checked.flap)
      if (checked.say) {
        sayOnce($, rec, 'github: the ' + (move === 'ready' ? 'Ready' : 'Not Ready') + ' label of ' + key + ' at ' + head.slice(0, 7) + ' was put back ' + String(FLAP_UNDONE)
          + ' times after it was taken away: this machine no longer moves it there, another machine disagrees on what the pull request misses', undefined, await sinkOf($, watch, head))
      }
      return checked.hold
    },
  }
  const followed = await followGate($, repo, row.number, undefined, false, watch)
  // Ready held over a Not Ready this machine did not set: the gate is read again once the forge was listed after the wait.
  if (followed.held) waiting.until = followed.held.until ?? at.now + TICK_MS
  const gate = followed.gate
  if (!gate || followed.missing === undefined) {
    rec.failed.set(key, { fingerprint, at: at.now })
    if (followed.line) sayOnce($, rec, followed.line, undefined, followed.moved ? 'debug' : await sinkOf($, watch, row.head))
    // The gate was read at the head, only its label failed: the reading is kept, the label tried again after RETRY_MS.
    // Its fingerprint is none, so a restart that seeds from the file reads the gate again too.
    const read = followed.unwritten
    if (read) await writeAtomicOver(io, reconcilePath(at.config, repo, row.number), JSON.stringify(readingOf(repo, row, read.gate, read.missing, read.gate.labels, read.gate.draft, at.now, '')) + '\n')
    return
  }
  if (followed.labels) rec.counts.moves += 1
  // A held move: the reading is kept for the orchestrator, the gate read again when what holds it has passed (its fingerprint is none).
  if (waiting.until !== undefined) {
    rec.held.set(id, { fingerprint, until: waiting.until, unpublished: unpublishedKey(rec.unpublished.get(id)), since })
    // The fingerprint a clean gate kept is no longer the label's: the gate is read again if the pull request returns to it.
    rec.kept.delete(key)
    await writeAtomicOver(io, reconcilePath(at.config, repo, row.number), JSON.stringify(readingOf(repo, row, gate, followed.missing, gate.labels, gate.draft, at.now, '')) + '\n')
    rec.failed.delete(key)
    return
  }
  rec.held.delete(id)
  // The labels the gate left are those the next listing reads: the fingerprint is kept with them.
  // The machine's side as it stood before the gate read it: a record written during the gate changes the next fingerprint.
  const kept = followed.labels ? fingerprintOf(row, local, followed.labels) : fingerprint
  const reading = readingOf(repo, row, gate, followed.missing, followed.labels ?? gate.labels, followed.draft ?? gate.draft, at.now, kept)
  await writeAtomicOver(io, reconcilePath(at.config, repo, row.number), JSON.stringify(reading) + '\n')
  rec.kept.set(key, kept)
  rec.gated.set(key, row.head)
  rec.failed.delete(key)
}

// Posts the status that copies a record, the plan or the exemption at a head (engine/forge_status.py); the line that
// says why it failed, or undefined.
async function postForge($: Mod, repo: string, head: string, post: ForgePost): Promise<string | undefined> {
  const run = await $.process.run([
    'python3', $.plugin.root + '/engine/forge_status.py', '--repo', repo, '--head', head, '--what', post.name, '--state', post.state, '--description', post.description,
  ], { timeoutMs: 30_000, cwd: CHILD_CWD })
  return run.exitCode === 0 ? undefined : String(run.stderr || 'forge_status.py exited ' + run.exitCode).trim()
}

// What the next listing reads: the status as posted, so the same post is not made twice.
function showStatus(row: ListedPr, post: ForgePost, viewer: string): void {
  const context = forgeContext(post.name)
  row.statuses = sortedStatuses([...(row.statuses ?? []).filter((s) => s.context !== context), { context, state: post.state, description: post.description, creator: viewer }])
}

// Green checks stand over a failed light CI run: where the gate's reading of the listed head says them green, the failed
// status the forge shows is replaced, so it says what the gate reads. Refused, it is tried again after RETRY_MS.
async function supersedeTests(
  $: Mod, rec: Reconciler, at: { config: string; now: number }, repo: string, listed: Listed, row: ListedPr, budget: { posts: number },
): Promise<void> {
  const viewer = listed.viewer ?? ''
  const post = row.statuses ? supersededTests(row.statuses, viewer, row.head) : undefined
  const id = repo + '#' + row.number
  const step = id + ' superseded'
  const refused = rec.failed.get(step)
  if (!post || budget.posts >= POSTS_PER_TICK || (refused?.fingerprint === row.head && at.now - refused.at < RETRY_MS)) return
  const reading = parseReconcile((await textOf($, reconcilePath(at.config, repo, row.number))) ?? '')
  if (reading?.head !== row.head || reading.ci.result !== 'SUCCESS') return
  budget.posts += 1
  rec.counts.posts = (rec.counts.posts ?? 0) + 1
  const failed = await postForge($, repo, row.head, post)
  if (failed) {
    rec.failed.set(step, { fingerprint: row.head, at: at.now })
    sayOnce($, rec, 'github: the reconciler could not post ' + forgeContext(post.name) + ' of ' + id + ': ' + failed, 'post ' + id + ' superseded', await sinkOf($, rec, row.head))
    return
  }
  showStatus(row, post, viewer)
}

// The status `record.py --status` gives of a record not yet written: the post that copies it and the record's instant, which
// its description carries; undefined when the answer is no status of a record.
function recordStatusOf(text: string): { post: ForgePost; at: string } | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const { what, state, description } = raw as Record<string, unknown>
  if (typeof what !== 'string' || typeof state !== 'string' || typeof description !== 'string') return undefined
  const read = parseRecordStatus({ context: FORGE.prefix + what, state, description, creator: '' })
  return read ? { post: { name: read.kind, state, description }, at: read.at } : undefined
}

// The records a head holds on this machine, or undefined when its directory is there but cannot be listed.
async function recordsAt($: Mod, root: string, repo: string, head: string): Promise<PrRecord[] | undefined> {
  const dir = root + '/' + repo + '/' + head
  let entries: FsEntry[]
  try {
    entries = await $.fs.list(dir)
  } catch {
    return (await Promise.resolve().then(() => $.fs.exists(dir)).catch(() => true)) ? undefined : []
  }
  const records: PrRecord[] = []
  for (const entry of entries) {
    const name = String(entry?.name ?? '')
    if (entry?.kind === 'dir' || name.startsWith('.') || !name.endsWith('.json')) continue
    const text = await textOf($, dir + '/' + name)
    let raw: unknown
    try {
      raw = JSON.parse(text ?? '')
    } catch {
      continue
    }
    const record = parsePrRecord(raw)
    if (record && record.head === head) records.push(record)
  }
  return records
}

// Whether no head but the listed one holds a record of this machine for the pull request.
async function noOwnEarlier($: Mod, root: string, repo: string, row: ListedPr): Promise<boolean> {
  for (const head of (await dirsOf($, root + '/' + repo)).filter((name) => name !== row.head)) {
    const records = await recordsAt($, root, repo, head)
    if (records === undefined || records.some((r) => r.pr === row.number && r.session !== FORGE_SESSION)) return false
  }
  return true
}

// Whether another machine carries the pull request: it is labelled, and its records here are all copies from the forge.
// A record of this machine stays in memory. The earlier heads are read once, when the memory holds nothing on the pull
// request; after that only the listed head's directory is, the verdict kept for the heads with none.
// Under Ready, such a head is gated once here, so Ready is not left stale there.
async function carriedElsewhere($: Mod, rec: Reconciler, root: string, repo: string, row: ListedPr): Promise<boolean> {
  const records = (await recordsAt($, root, repo, row.head))?.filter((r) => r.pr === row.number)
  if (records === undefined) return false
  const id = repo + '#' + row.number
  const atHead = records.length > 0
  if (atHead && rec.elsewhere.get(id) !== false) {
    rec.elsewhere.set(id, records.every((r) => r.session === FORGE_SESSION) && (rec.elsewhere.has(id) || (await noOwnEarlier($, root, repo, row))))
  }
  const label = labelOf(row.labels)
  return label !== undefined && rec.elsewhere.get(id) === true && (label !== 'ready' || atHead || rec.gated.get(id) === row.head)
}

/*
 * Copies one head between this machine and the forge (forge-sync.ts): the newer copies the forge holds of its records,
 * its plan and its repository's exemption and lane are written here, and those of the three this machine holds newer are
 * posted, the beat's `budget` of posts at most (a record's status is posted by its tool, before the record is written). Nothing is done again while what it read is unchanged, nor before RETRY_MS after a
 * failure. Whether it wrote something here.
 */
async function syncForge(
  $: Mod, rec: Reconciler, at: { root: string; data: string; now: number }, repo: string, listed: Listed, row: ListedPr,
  held: Standing, budget: { posts: number },
): Promise<{ wrote: boolean; ok: boolean; imported: boolean }> {
  const viewer = listed.viewer
  const id = repo + '#' + row.number
  if (rec.archived.has(repo) || row.statuses === undefined || !viewer || listed.listedAt === undefined) {
    rec.unpublished.delete(flapKey(repo, row.number))
    // Nothing is imported: the listing carries no statuses, or no account says whose they are, so no listing counts.
    return { wrote: false, ok: true, imported: false }
  }
  const local = await localOf($, at.root, at.data, repo, row, held)
  const key = JSON.stringify([row.head, row.statuses, local.records, local.plan, local.exemption, local.lane])
  const last = rec.synced.get(id)
  if (last?.key === key && (last.ok || at.now - last.at < RETRY_MS)) return { wrote: false, ok: last.ok, imported: last.imported }
  const records = await recordsAt($, at.root, repo, row.head)
  if (records === undefined) {
    // What it waited for stays: an unread set is not an empty one.
    sayOnce($, rec, 'github: the reconciler could not read the records of ' + id + ' at ' + row.head.slice(0, 7) + ': its forge copies wait', undefined, await sinkOf($, rec, row.head))
    return { wrote: false, ok: false, imported: false }
  }
  const plan = at.data ? await readPlan($, repo, row.number) : undefined
  const sync = forgeSync({ repo, statuses: row.statuses, viewer, records, plan, ...(at.data ? held : NO_STANDING), listedAt: listed.listedAt })
  const wrote = sync.records.length > 0 || sync.plan !== undefined || sync.exemption !== undefined || sync.lane !== undefined
  // ok: nothing failed; imported: what the forge holds was copied here (a refused post or a spent budget leaves it so).
  let ok = true
  let imported = true
  for (const copy of sync.records) {
    const run = await $.process.run([
      'python3', $.plugin.root + '/engine/record.py', '--repo', repo, '--pr', String(row.number), '--head', row.head, '--kind', copy.kind,
      '--result', copy.result, '--producer', copy.producer, '--detail', 'copied from the forge, ' + forgeContext(copy.kind) + ' posted by ' + viewer,
      '--session', FORGE_SESSION, '--at', copy.at, '--copy',
    ], { timeoutMs: 30_000, cwd: CHILD_CWD })
    if (run.exitCode !== 0) {
      ok = false
      imported = false
      sayOnce($, rec, 'github: the reconciler could not copy ' + forgeContext(copy.kind) + ' of ' + id + ' from the forge: ' + (String(run.stderr ?? '').trim() || 'exit ' + run.exitCode), 'copy ' + id + ' ' + copy.kind, await sinkOf($, rec, row.head))
    } else rec.told.delete('copy ' + id + ' ' + copy.kind)
  }
  // The plan, the exemption and the lane are written as their tools write them, under the list's lock.
  const copies: Array<{ what: string; path: string; body: object }> = []
  if (sync.plan && at.data) copies.push({ what: 'readiness/plan', path: planPath(at.data, repo, row.number), body: { v: 1, repo: repo.toLowerCase(), pr: row.number, ...sync.plan.checks, at: sync.plan.at } })
  if (sync.exemption && at.data) copies.push({ what: 'readiness/exemption', path: exemptionPath(at.data, repo), body: sync.exemption })
  if (sync.lane && at.data) copies.push({ what: 'readiness/lane', path: lanePath(at.data, repo), body: sync.lane })
  for (const copy of copies) {
    try {
      await withListLock($, copy.path, () => writeAutoMerge($, copy.path, JSON.stringify(copy.body, null, 2) + '\n'))
    } catch (err: unknown) {
      ok = false
      imported = false
      sayOnce($, rec, 'github: the reconciler could not copy ' + copy.what + ' of ' + id + ' from the forge: ' + reasonOf(err).trim(), 'copy ' + id + ' ' + copy.what, await sinkOf($, rec, row.head))
      continue
    }
    rec.told.delete('copy ' + id + ' ' + copy.what)
  }
  for (const line of sync.unposted) sayOnce($, rec, line)
  // The plan, the exemption or the lane this head holds that is not on the forge when the beat ends: a Ready that rests on it waits (reconcilePr).
  const pending: ForgePost[] = []
  for (const [done, post] of sync.posts.entries()) {
    if (budget.posts >= POSTS_PER_TICK) {
      ok = false
      pending.push(...sync.posts.slice(done))
      break
    }
    budget.posts += 1
    rec.counts.posts = (rec.counts.posts ?? 0) + 1
    const failed = await postForge($, repo, row.head, post)
    if (failed && ARCHIVED.test(failed)) {
      // A refusal that will not change: this repository is read-only, nothing more is listed or posted to it.
      dropArchived(rec, repo)
      sayOnce($, rec, 'github: the reconciler stops on ' + repo + ', which is archived (read-only): ' + failed, 'archived ' + repo)
      return { wrote, ok: false, imported: false }
    }
    if (failed) {
      ok = false
      pending.push(post)
      sayOnce($, rec, 'github: the reconciler could not post ' + forgeContext(post.name) + ' of ' + id + ': ' + failed, 'post ' + id + ' ' + post.name, await sinkOf($, rec, row.head))
      continue
    }
    rec.told.delete('post ' + id + ' ' + post.name)
    showStatus(row, post, viewer)
  }
  if (pending.length > 0) rec.unpublished.set(flapKey(repo, row.number), pending)
  else rec.unpublished.delete(flapKey(repo, row.number))
  // A budget spent leaves the rest to the next beat at once; a failure, to RETRY_MS later.
  if (ok || budget.posts < POSTS_PER_TICK) rec.synced.set(id, { key, at: at.now, ok, imported })
  else rec.synced.delete(id)
  return { wrote, ok, imported }
}

async function reconcileTick($: Mod): Promise<void> {
  const rec = reconciler
  if (!rec || rec.running) return
  rec.running = true
  rec.saidNow = false
  try {
    const now = await nowMs($)
    const config = await configDir($)
    const root = await recordsRoot($)
    if (!Number.isFinite(now) || !config || !root) return
    const leasePath = reconcileRoot(config) + '/' + LEASE_FILE
    if (leaseOf(parseLease(await textOf($, leasePath)), rec.me, now, await runsOf($)) === 'other') return
    const repos = (await followedRepos($, config, root, now)).filter((repo) => !rec.archived.has(repo) && !outsideMethod(repo))
    if (repos.length === 0) return
    const io = journalIoOf($)
    if (!(await holdLease($, rec, io, config, now))) return
    rec.counts.ticks += 1
    const edge = await mtimeOf($, reconcileEdgePath(config))
    const woken = edge > rec.edgeSeen
    rec.edgeSeen = Math.max(rec.edgeSeen, edge)
    for (const repo of [...rec.repos.keys()]) {
      if (repos.includes(repo)) continue
      rec.repos.delete(repo)
      for (const map of [rec.unpublished, rec.held]) for (const key of [...map.keys()]) if (key.startsWith(repo + '#')) map.delete(key)
      // What was said of its failing steps goes too: said again if it is followed again and fails the same way.
      for (const key of [...rec.told.keys()]) {
        const at = key.split(' ')[1] ?? ''
        if (at === repo || at.startsWith(repo + '#')) rec.told.delete(key)
      }
    }
    const listed = new Set<string>()
    for (const repo of repos) {
      if (now < rec.quotaUntil) break
      if (!(woken || now >= (rec.repos.get(repo)?.schedule.nextAt ?? 0) || forgeAwaited(rec, repo, now))) continue
      const result = await listRepo($, rec, repo, now)
      if (result === 'listed') listed.add(repo)
      // GitHub does not answer: the failing repository takes its back-off, the others keep their rows and are listed on their own schedule, not one call each in this beat.
      if (result === 'unreachable') break
    }
    if (now < rec.quotaUntil) return
    const data = await dataDir($)
    const at = { config, root, data, now }
    let gates = 0
    const budget = { posts: 0 }
    for (const [repo, entry] of rec.repos) {
      if (rec.archived.has(repo)) continue
      const { rows } = entry
      if (listed.has(repo)) await dropClosed($, rec, config, repo, rows)
      // The forge's copies first, so the gate reads the same truth on both machines.
      let copied = data ? await readStanding($, repo) : NO_STANDING
      let imported = entry.viewer !== undefined
      for (const row of rows) {
        const synced = await syncForge($, rec, at, repo, entry, row, copied, budget)
        if (!synced.imported) imported = false
        if (synced.wrote) copied = data ? await readStanding($, repo) : NO_STANDING
      }
      // A repository found archived by a refused post leaves no marker: it is no longer followed.
      if (rec.archived.has(repo)) continue
      // The tools of the machine's sessions read there that the forge was listed and its statuses imported, not before.
      const told = String(entry.listedAt) + (imported ? ' listed' : ' failing')
      if (entry.listedAt !== undefined && entry.kept !== told) {
        entry.kept = told
        await noteMarker($, rec, imported ? 'listed' : 'failing', repo, entry.listedAt)
      }
      const stands = data ? await readStanding($, repo) : NO_STANDING
      for (const row of rows) {
        const key = repo + '#' + row.number
        const local = await localOf($, root, data, repo, row, stands)
        const fingerprint = fingerprintOf(row, local)
        if (!rec.kept.has(key)) {
          const reading = parseReconcile((await textOf($, reconcilePath(config, repo, row.number))) ?? '')
          if (reading) rec.kept.set(key, reading.fingerprint)
        }
        const failed = rec.failed.get(key)
        // The reading is the listed row's: what it says of the checks is current.
        if (rec.kept.get(key) === fingerprint) await supersedeTests($, rec, at, repo, entry, row, budget)
        if (rec.kept.get(key) === fingerprint || (failed?.fingerprint === fingerprint && now - failed.at < RETRY_MS)) continue
        // A move held back is tried again once its time has come, or the copies it waited for have reached the forge.
        const held = rec.held.get(flapKey(repo, row.number))
        if (held?.fingerprint === fingerprint && now < held.until && held.unpublished === unpublishedKey(rec.unpublished.get(flapKey(repo, row.number)))) continue
        // The machine that carries it gates it: no gate here, and no reading left for the orchestrator to take as current.
        if (await carriedElsewhere($, rec, root, repo, row)) {
          // The commit count a gate would have kept: without it a later head carries none of this one's records.
          await keepCount($, { state: 'open', repo, pr: row.number, head: row.head, ...(row.commits === undefined ? {} : { commits: row.commits }) })
          const removed = await $.process.run(['rm', '-f', '--', reconcilePath(config, repo, row.number)], { timeoutMs: 10_000, cwd: CHILD_CWD })
          if (removed.exitCode === 0) rec.kept.set(key, fingerprint)
          rec.held.delete(flapKey(repo, row.number))
          continue
        }
        if (gates >= GATES_PER_TICK) break
        // A beat can outlast what the lease had left: it is held again before each gate, the time read anew.
        if (!(await holdLease($, rec, io, config, await nowMs($)))) return
        gates += 1
        await reconcilePr($, rec, io, at, repo, row, local, fingerprint)
      }
    }
  } catch (err: unknown) {
    sayOnce($, rec, 'github: the reconciler\'s beat failed: ' + reasonOf(err).trim())
  } finally {
    if (!rec.saidNow) rec.said.clear()
    rec.running = false
  }
}

// The reconciler's timer, started again at each start of the session (a reload of the module cancels it with the old copy).
async function startReconciler($: Mod): Promise<void> {
  reconciler?.timer?.cancel()
  markersInMemory.clear()
  undraftedForCi.clear()
  const session = String(await Promise.resolve().then(() => $.session.id()).catch(() => ''))
  const now = await nowMs($)
  const rec: Reconciler = {
    // The same session started again (resume, clear, compact) keeps its name, and with it the lease it holds.
    me: reconciler?.me ?? (session || 'session') + ':' + Math.random().toString(36).slice(2, 10), running: false, repos: new Map(), kept: new Map(), failed: new Map(), synced: new Map(), flaps: reconciler?.flaps ?? new Map(),
    unpublished: new Map(), held: new Map(), gated: new Map(), elsewhere: new Map(),
    edgeSeen: 0, said: reconciler?.said ?? new Set(), saidNow: false, told: reconciler?.told ?? new Map(), outage: reconciler?.outage, archived: reconciler?.archived ?? new Set(), quotaUntil: 0, session,
    journaled: { since: '', ticks: 0, listings: 0, gates: 0, moves: 0 }, journaledAt: 0,
    counts: { since: Number.isFinite(now) ? new Date(now).toISOString() : '', ticks: 0, listings: 0, gates: 0, moves: 0, posts: 0 },
  }
  reconciler = rec
  // The edge marker as it stands at the start is no news.
  const config = await configDir($)
  if (config) rec.edgeSeen = await mtimeOf($, reconcileEdgePath(config))
  rec.timer = $.clock.every(TICK_MS, () => {
    void reconcileTick($)
  })
}

// The reads after which the gate puts the label.
const GATE_READS = new Set(['pr-gate', 'pr-checks'])

// A read's output once the gate followed it. Its line is the module's own, never in the output;
// pr-gate's JSON says the labels and the draft the gate left.
async function afterRead($: Mod, e: GhCall, output: string): Promise<string> {
  if (!GATE_READS.has(e.command)) return output
  const pr = prNumber(e.args['pr'])
  if (!Number.isInteger(pr) || pr < 1) return output
  const repo = await targetRepo($, e).catch(() => undefined)
  if (!repo) return output
  let known: Gate | undefined
  if (e.command === 'pr-gate') {
    try {
      known = parseGate(output)
    } catch {
      return output
    }
  }
  const followed = await followGate($, repo, pr, known)
  if (followed.line) note($, followed.line)
  if (!known || !followed.labels) return output
  return JSON.stringify({ ...known, labels: followed.labels, draft: followed.draft }, null, 2)
}

// Puts Not Ready, which this machine then keeps as its own (at the head the gate read; with none, at the next head the gate reads):
// Ready goes back over it as soon as the gate allows, with no wait for another machine's records.
async function labelNotReady($: Mod, repo: string, pr: number, path: string, head?: string, missing?: readonly string[]): Promise<void> {
  if (outsideMethod(repo)) return
  await runGh($, 'pr-readiness', { pr, state: 'not-ready' }, repo)
  await logLabel($, repo, pr, head ?? '', 'not-ready', path, missing)
  const now = await nowMs($)
  // A write the clock cannot date is not noted, as followGate's.
  if (!Number.isFinite(now)) return
  try {
    await noteWrote($, repo, pr, head ?? '', 'not-ready', now)
  } catch (err: unknown) {
    note($, 'github: the Not Ready put on ' + repo + '#' + pr + ' is not kept as this machine\'s, Ready waits for the forge to be read: ' + reasonOf(err).trim())
  }
}

// The number of the open pull request of a branch, the current one when none
// is named, or undefined.
async function prOfBranch($: Mod, repo: string, branch?: string): Promise<number | undefined> {
  return parsePulls(await runGh($, 'pr-get', branch ? { branch } : {}, repo))[0]?.number
}

// pr-get's answer for a branch: its open pull requests, each with its number and its labels' names, lowercased.
// An answer that is no list holds none, and an entry with no number is left out.
function parsePulls(text: string): Array<{ number: number; labels: string[] }> {
  const raw: unknown = JSON.parse(text)
  const pulls: Array<{ number: number; labels: string[] }> = []
  const entries: unknown[] = Array.isArray(raw) ? raw : []
  for (const pull of entries) {
    if (!isRecord(pull) || typeof pull['number'] !== 'number' || !(pull['number'] > 0)) continue
    const labels: unknown[] = Array.isArray(pull['labels']) ? pull['labels'] : []
    pulls.push({ number: pull['number'], labels: labels.map((l) => String((isRecord(l) ? l['name'] : undefined) ?? l).toLowerCase()) })
  }
  return pulls
}

// What the gate says when it does not let Ready on: the refusal of an act, and pr-readiness's answer.
type Held = { refusal: string; answer: string }

function heldUnverified(repo: string | undefined, pr: number | string | undefined, error: string, gate?: Gate): Held {
  return { refusal: unverifiedRefusal(repo, pr, error), answer: unverifiedAnswer(repo, pr, error, gate?.labels) }
}

// A pull request that is not ready, which also loses Ready when it still carries it, so the label
// never claims what the gate refused.
async function heldNotReady($: Mod, name: string, repo: string, pr: number, r: Readiness): Promise<Held> {
  const gate = r.gate
  if (!gate) throw new Error('the gate of ' + repo + '#' + pr + ' was not read')
  let labels = gate.labels
  if (carriesReady(gate) && ownedBy(gate) && !onlyComputing(r.missing)) {
    try {
      await labelNotReady($, repo, pr, 'the refused ' + name, gate.head, r.missing)
      labels = [...labels.filter((label) => ![READY, NOT_READY].includes(label.toLowerCase())), 'Not Ready']
    } catch (err: unknown) {
      note($, 'github: ' + repo + '#' + pr + ' keeps Ready, the label could not be changed: ' + reasonOf(err))
    }
  }
  return {
    refusal: gate.state === 'open'
      ? notReadyRefusal(name, repo, pr, gate.head, r.missing, r.carried)
      : closedRefusal(name, repo, pr, gate.head, gate.state),
    answer: notReadyAnswer(repo, pr, gate.head, labels, r.missing, r.carried),
  }
}

// Whether a pull request misses only records absent at its head, the exemption's line (ran out, or not standing for its review) beside them.
function missesOnlyRecords(missing: string[]): boolean {
  return onlyAbsentRecords(missing.filter((item) => !isExpiryLine(item) && !isUncoveredLine(item)))
}

/*
 * The one readiness check of every act that needs Ready (pr-ready, pr-merge, pr-readiness ready,
 * their shell forms), core's readiness contract read at the head: undefined when the gate put Ready
 * itself, the whole contract holding, CI included; else what is missing, or why that is unknown.
 * An act (`act` true: a merge, leaving draft) goes through as well when only records are absent at
 * the head: CI, a record that failed and a readiness unread still refuse it.
 */
async function gateHeld($: Mod, name: string, repo: string, pr: number, r: Readiness, act = false): Promise<Held | undefined> {
  if (outsideMethod(repo)) return undefined
  if (r.error) return heldUnverified(repo, pr, r.error, r.gate)
  const passes = (missing: string[]): boolean => missing.length === 0 || (act && missesOnlyRecords(missing))
  if (!passes(r.missing)) return heldNotReady($, name, repo, pr, r)
  const followed = await followGate($, repo, pr, r.gate, false, undefined, true)
  if (followed.missing === undefined) return heldUnverified(repo, pr, followed.line ?? 'the Ready label could not be put', r.gate)
  // followGate reads the gate without a holder, so it names a mergeability GitHub is still computing: an act is not refused for it,
  // GitHub's merge API refuses a real conflict itself.
  const followedMissing = act ? followed.missing.filter((item) => item !== COMPUTING_ITEM) : followed.missing
  if (!passes(followedMissing)) return heldNotReady($, name, repo, pr, { ...r, missing: followedMissing })
  // Ready held over a Not Ready this machine did not set: the act waits as the gate does.
  if (followed.held && followed.gate) {
    const at = await nowMs($)
    return {
      refusal: gateHeldRefusal(name, repo, pr, followed.gate.head, followed.held.until, at, followed.held.failing),
      answer: gateHeldAnswer(repo, pr, followed.gate.head, followed.gate.labels, followed.held.until, at, followed.held.failing),
    }
  }
  if (followed.line) note($, followed.line)
  return undefined
}

/*
 * The tool's pr-readiness ready: Ready goes on only where gateHeld lets it, as for pr-ready. Where
 * it does not, the call answers the state the pull request carries and what is missing, or why that
 * is unknown: an answer, no error, as pr-readiness reports a state (`answer`).
 */
function readyLabelCall($: Mod, e: GhCall): { check: () => Promise<string | undefined>; answer: (refused: string) => { result: string } | undefined } | undefined {
  if (e.command !== 'pr-readiness' || e.args['state'] !== 'ready') return undefined
  let held: Held | undefined
  const check = async (): Promise<string | undefined> => {
    const repo = await targetRepo($, e).catch(() => undefined)
    const named = e.args['pr']
    const pr = prNumber(e.args['pr'])
    try {
      if (!repo || !Number.isInteger(pr) || pr < 1) held = heldUnverified(repo, typeof named === 'number' || typeof named === 'string' ? named : undefined, 'no repository or pull request named')
      else held = await gateHeld($, e.command, repo, pr, await readiness($, repo, pr))
    } catch (err: unknown) {
      held = heldUnverified(repo, pr, reasonOf(err).trim())
    }
    return held?.refusal
  }
  return { check, answer: (refused) => (held && held.refusal === refused ? { result: held.answer } : undefined) }
}

/*
 * The tool's bare pr-readiness: the state the engine read (the label carried) and what the gate misses
 * at the head, read as the ready act reads it. Reads only: no label is written, and an unreadable gate
 * is named, never an error.
 */
async function bareReadiness($: Mod, e: GhCall, state: string): Promise<string> {
  const repo = await targetRepo($, e).catch(() => undefined)
  const pr = prNumber(e.args['pr'])
  if (!repo || !Number.isInteger(pr) || pr < 1) return state + '; readiness unverified: no repository or pull request named'
  try {
    const r = await readiness($, repo, pr, undefined, false)
    if (r.error) return state + '; readiness unverified: ' + r.error
    if (r.missing.length > 0) return state + '; ' + tail(r.missing, r.carried)
    // A label behind the gate with no hold on it: what puts it is named, the state and the gate would read as two contrary answers.
    const behind = r.gate?.labels.some((label) => label.toLowerCase() === READY) ? '' : ': pr-gate puts the label'
    return state + '; the gate reads it ready' + (await bareHold($, repo, pr, r.gate) || behind)
  } catch (err: unknown) {
    return state + '; readiness unverified: ' + reasonOf(err).trim()
  }
}

// The Bash ready guard failed on its own: the command is refused as a readiness that could not be read.
function guardThrew(act: Act | undefined, err: unknown): string {
  const error = reasonOf(err).trim()
  if (act?.opaque) return opaqueGraphqlRefusal()
  return unverifiedRefusal(act?.repo, act?.pr, error)
}

// The tool's act: checked before any question. A CI undraft runs as pr-ready --for-ci, which moves no label.
function toolReady($: Mod, e: GhCall, act: Act) {
  let read: Readiness | undefined
  let forCi = false
  const repoPr = async (): Promise<{ repo?: string | undefined; pr?: number | undefined }> => {
    let repo: string | undefined
    try {
      repo = await targetRepo($, e)
    } catch {
      repo = undefined
    }
    return { repo, pr: act.pr !== undefined && Number.isFinite(act.pr) ? act.pr : undefined }
  }
  // undefined when the act may go on; else what it misses, or why that is unknown.
  const evaluate = async (): Promise<{ repo: string; pr: number | string; r: Readiness } | undefined> => {
    const { repo, pr } = await repoPr()
    if (!repo || pr === undefined) {
      return { repo: repo ?? 'the origin repository', pr: pr ?? '?', r: { missing: [], error: 'no repository or pull request named' } }
    }
    try {
      read = read ?? await readiness($, repo, pr, act.sha)
      if (act.kind === 'undraft' && read.gate && askedCiUndraft(read.gate)) {
        forCi = true
        e.args = { ...e.args, 'for-ci': true }
        return undefined
      }
    } catch (err: unknown) {
      // The guard's own failure reads as a readiness that could not be read.
      read = { missing: [], error: reasonOf(err).trim() }
    }
    if (read.error || read.missing.length > 0) return { repo, pr, r: read }
    return undefined
  }
  const gated = act.kind === 'merge' || act.kind === 'undraft'
  // The gate's refusal of the act, or undefined once it lets it through.
  // A merge the gate lets through is pinned to the head it checked: GitHub refuses it if that head moved.
  const heldAct = async (repo: string, pr: number, r: Readiness): Promise<string | undefined> => {
    const held = await gateHeld($, act.name, repo, pr, r, true)
    // A sha the gate accepted as a prefix of the head reaches the tool as the full head, the only form it takes.
    const given = e.args['sha']
    if (!held && act.kind === 'merge' && r.gate && (typeof given !== 'string' || given.length < r.gate.head.length)) e.args = { ...e.args, sha: r.gate.head }
    return held?.refusal
  }
  return {
    async beforeAsk(): Promise<string | undefined> {
      if (!gated || outsideMethod((await repoPr()).repo)) return undefined
      const found = await evaluate()
      if (!found) {
        if (forCi || !read?.gate) return undefined
        const { repo, pr } = await repoPr()
        return repo && pr !== undefined ? heldAct(repo, pr, read) : undefined
      }
      if (typeof found.pr !== 'number') return unverifiedRefusal(found.repo, found.pr, found.r.error ?? '')
      try {
        return await heldAct(found.repo, found.pr, found.r)
      } catch (err: unknown) {
        return unverifiedRefusal(found.repo, found.pr, reasonOf(err).trim())
      }
    },
    // Whether this is an undraft for CI.
    async ciUndraft(): Promise<boolean> {
      if (act.kind !== 'undraft' || outsideMethod((await repoPr()).repo)) return false
      await evaluate()
      return forCi
    },
    async ran(): Promise<void> {
      if (!forCi) return
      const { repo, pr } = await repoPr()
      if (repo && pr !== undefined) note($, ciUndraftLine(repo, pr))
    },
  }
}

/*
 * The merge of a stack, a plan the engine read from the repository (pr-merge --stack): it lands in one merge. Every
 * member meets its own ready gate first, and every gap is said at once, nothing merged if one misses; the git-flow rule
 * and a deny rule on the top's merge refuse it the same way. Then the merge of the top is asked as a merge alone is
 * (the named one is asked already), and the engine lands the stack (pr-merge --land-stack): it checks the top's head
 * holds every member's and the base, retargets the top onto the stack's base (unless the stack is wholly one of GitHub's)
 * and waits for the full CI of its head there, merges it once, and waits for GitHub to mark the members below merged.
 *
 * `pin`: the head the caller named for their pull request, which that one is gated at.
 * `note`: what the engine said on stderr reading the stack (a branch it could not tell long-lived).
 */
async function mergeStack($: Mod, e: GhCall, plan: StackPlan, note: string, pin?: string): Promise<Answer> {
  const repo = (await targetRepo($, e).catch(() => undefined)) ?? e.repo ?? 'the origin repository'
  const named = prNumber(e.args['pr'])
  const { sha: _sha, pr: _pr, stack: _stack, ...rest } = e.args
  const callOf = (pr: number, sha?: string): GhCall => ({ command: 'pr-merge', args: { ...rest, ...(sha === undefined ? {} : { sha }), pr }, repo: e.repo })
  const top = stackTop(plan)
  const said = (text: string): string => (note ? text + '\n' + note : text)
  const verdict = await $.tool.check({ tool: TOOL, input: { command: 'pr-merge', args: callOf(top).args, repo: e.repo } })
  if (verdict.decision === 'deny') return { deny: said(stackRefusedLine(repo, [{ pr: top, why: verdict.reason || 'refused by a permission rule' }])) }
  // The git-flow rule, before anything: every member lands on the stack's base, by its head.
  const offFlow = guardsRepo(repo)
    ? plan.members.flatMap((m) => {
      const why = mainHeadRefusal('pr-merge', repo, plan.base, m.head)
      return why ? [{ pr: m.pr, why }] : []
    })
    : []
  if (offFlow.length > 0) return await refuse($, REFUSED.mainHead, said(stackRefusedLine(repo, offFlow)), { repo, pr: offFlow[0]?.pr ?? top })
  // Every member's gate, before anything: all the gaps at once.
  const refusals: Array<{ pr: number; why: string }> = []
  let topHead: string | undefined
  for (const m of [...plan.members].sort((a, b) => a.depth - b.depth)) {
    const call = callOf(m.pr, m.pr === named ? pin : undefined)
    const act = toolAct(call.command, call.args)
    const refused = act ? await toolReady($, call, act).beforeAsk() : undefined
    if (refused) refusals.push({ pr: m.pr, why: refused })
    if (m.pr === top && typeof call.args['sha'] === 'string') topHead = call.args['sha']
  }
  if (refusals.length > 0) return { deny: said(stackRefusedLine(repo, refusals)) }
  const landing = callOf(top, topHead)
  if (top !== named) {
    const refused = await permit($, landing)
    if (refused) return { deny: said(stackRefusedLine(repo, [{ pr: top, why: refused }])) }
  }
  try {
    const ran = await runGhRaw($, 'pr-merge', { ...landing.args, 'land-stack': true }, e.repo, false, LANDING_TIMEOUT_MS)
    return { result: said(stackMergedLine(repo, plan, top, withNote(ran.out, ran.err).trim())) }
  } catch (err: unknown) {
    return { result: said('github: the stack of ' + repo + ' by ' + repo + '#' + top + ': ' + reasonOf(err).trim()), isError: true }
  }
}

// The engine's own name for an act run through gh.py, which its refusals keep;
// a gh act is named by the gh command of its kind.
function engineName(act: Act): string | undefined {
  return act.name.startsWith('gh.py ') ? act.name : undefined
}

// The branch a checkout is on (`dir`, else the session's), or undefined: a detached head, or unread.
async function checkoutBranch($: Mod, dir?: string): Promise<string | undefined> {
  const r = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 10_000, ...(dir ? { cwd: dir } : {}) })
  const branch = r.exitCode === 0 ? String(r.stdout).trim() : ''
  return branch !== '' && branch !== 'HEAD' ? branch : undefined
}

// The git-flow rule's refusal of a merge of a pull request of a repository it holds, read from GitHub; one whose
// base cannot be read is refused as from a head that cannot be read.
async function mainHeadMerge($: Mod, act: string, repo: string, pr: number): Promise<string | undefined> {
  try {
    const raw: unknown = JSON.parse(await runGh($, 'pr-get', { pr }, repo))
    const pull: unknown = Array.isArray(raw) ? raw[0] : undefined
    const ref = (side: string): string | undefined => {
      const branch = isRecord(pull) && isRecord(pull[side]) ? pull[side]['ref'] : undefined
      return typeof branch === 'string' && branch !== '' ? branch : undefined
    }
    const base = ref('base')
    if (base === undefined) throw new Error('no base read for ' + repo + '#' + pr)
    return mainHeadRefusal(act, repo, base, ref('head'))
  } catch (err: unknown) {
    return mainHeadRefusal(act, repo, MAIN_HEAD_RULE.base, undefined) + ' (' + reasonOf(err).trim() + ')'
  }
}

// The git-flow rule's refusal of a call of the tool that opens or merges a pull request, or undefined. pr-create
// opens into main and from the checkout's branch unless told otherwise.
async function mainHeadTool($: Mod, e: GhCall): Promise<string | undefined> {
  if (e.command !== 'pr-create' && e.command !== 'pr-merge') return undefined
  const repo = await targetRepo($, e).catch(() => undefined)
  if (!guardsRepo(repo) || repo === undefined) return undefined
  // A merge that names no pull request is the engine's to refuse.
  const pr = prNumber(e.args['pr'])
  if (e.command === 'pr-merge') return Number.isInteger(pr) && pr > 0 ? mainHeadMerge($, e.command, repo, pr) : undefined
  const named = (key: string): string | undefined => (typeof e.args[key] === 'string' && e.args[key] !== '' ? String(e.args[key]) : undefined)
  return mainHeadRefusal(e.command, repo, named('base') ?? 'main', named('head') ?? await checkoutBranch($))
}

// The checkout a Bash line runs its gh in: the session's (undefined), the path of a literal leading `cd`, or null
// when the line moves to a directory it does not show.
function bashCheckout(line: string): string | null | undefined {
  const lead = CD_LEADING.exec(line)
  if (bashPushes(lead ? line.slice(lead[0].length) : line).moves) return null
  const path = lead ? String(lead[1]) : undefined
  return path?.startsWith('~') ? null : path
}

// The git-flow rule's refusal of a Bash act that opens or merges a pull request, or undefined. `at`: the checkout
// the line runs in (undefined: the session's), null when the line moves to one it does not show. A merge the
// ready guard refuses unread (no repository, no pull request found) is left to it. gh pr create opens into the
// repository's default branch, the engine into main; both from the checkout's branch unless told otherwise.
async function mainHeadBash($: Mod, act: Act, at: string | null | undefined): Promise<string | undefined> {
  if (act.kind === 'merge') {
    if (act.repo === undefined || !guardsRepo(act.repo) || act.unreadable || act.unnamed || act.stdin) return undefined
    const pr = act.pr ?? await prOfBranch($, act.repo, act.branch).catch(() => undefined)
    return pr === undefined ? undefined : mainHeadMerge($, act.name, act.repo, pr)
  }
  if (act.kind !== 'create' && act.kind !== 'create-draft') return undefined
  const repo = act.repo ?? (at === null ? undefined : await targetRepo($, { repo: undefined, args: {} }, at).catch(() => undefined))
  if (repo === undefined || !guardsRepo(repo)) return undefined
  let base = act.base
  if (base === undefined) {
    try {
      const line: unknown = JSON.parse(await runGh($, 'api-get', { path: '/repos/' + repo }))
      const body = isRecord(line) ? line['body'] : undefined
      const branch = isRecord(body) ? body['default_branch'] : undefined
      base = typeof branch === 'string' && branch !== '' ? branch : MAIN_HEAD_RULE.base
    } catch {
      // A default branch that cannot be read may be main.
      base = MAIN_HEAD_RULE.base
    }
  }
  return mainHeadRefusal(act.name, repo, base, act.head ?? (at === null ? undefined : await checkoutBranch($, at)))
}

// The Bash act's refusal, or undefined; what must follow its success goes in after.
async function bashReady($: Mod, act: Act, after: Array<(result: unknown) => Promise<void>>): Promise<string | undefined> {
  if (act.stdin) return STDIN_REFUSAL
  // A pull request just opened carries no label: it never was Ready.
  if (act.kind === 'create' || act.kind === 'create-draft') return undefined
  // Back to draft moves no label: Ready follows the records at the head, not the draft state.
  if (act.kind === 'redraft') return undefined
  if (act.opaque) {
    // An unread query may leave draft or merge: refused outside auto-merge, read as an
    // unverified readiness inside it. gh api names the origin's repository, or GH_REPO's.
    const origin = await targetRepo($, { repo: undefined, args: {} })
    if (!origin || !(await autoMergeRepos($)).has(origin.toLowerCase())) return opaqueGraphqlRefusal()
    return unverifiedRefusal(origin, undefined, 'the GraphQL query cannot be read from the command')
  }
  if (act.unnamed) return graphqlRefusal(act.kind)
  if (act.unreadable) return unreadablePrRefusal(act.name)
  if (!act.repo) {
    // A merge and leaving draft are refused without the repository:
    // the auto-merge split and the gate need it.
    return unnamedRepoRefusal(act.name)
  }
  const repo = act.repo
  if (outsideMethod(repo)) return undefined
  const listed = (await autoMergeRepos($)).has(repo.toLowerCase())
  if (act.kind === 'merge' && !listed) return autoMergeRefusal(repo, act.pr, engineName(act))
  let pr = act.pr
  let lookup = ''
  if (pr === undefined) {
    try {
      pr = await prOfBranch($, repo, act.branch)
      if (pr === undefined) lookup = 'no open pull request for ' + (act.branch ?? 'the current branch')
    } catch (err: unknown) {
      lookup = reasonOf(err).trim()
    }
  }
  const r: Readiness = pr === undefined ? { missing: [], error: lookup } : await readiness($, repo, pr, act.sha)
  if (act.kind === 'undraft') {
    // The engine leaves draft for CI only when told to (--for-ci): without it, it puts Ready on.
    if (r.gate && askedCiUndraft(r.gate) && pr !== undefined && act.forCi !== false) {
      const n = pr
      after.push(async () => note($, ciUndraftLine(repo, n)))
      return undefined
    }
  }
  if (pr === undefined) return unverifiedRefusal(repo, '?', r.error ?? '')
  const held = (await gateHeld($, act.name, repo, pr, r, true))?.refusal
  // A shell merge cannot be rewritten: a prefix the gate accepted is refused with the full head to pin, not left to fail downstream as a moved head.
  if (!held && act.kind === 'merge' && r.gate && (!act.sha || act.sha.length < r.gate.head.length)) return unpinnedMergeRefusal(act.name, repo, pr, r.gate.head)
  return held
}

// A line that starts with `cd <absolute or ~ path> &&` (or `;`), the path with no variable, quote or substitution:
// the push after it is of that directory.
const CD_LEADING = /^\s*cd\s+(\/[^\s;&|$`"'()<>\\*?[\]{}!#~]*|~(?:\/[^\s;&|$`"'()<>\\*?[\]{}!#~]*)?)\s*(?:&&|;)\s*/

// A push moves the head of the branches it names: a pull request of theirs, the account's own,
// that carries Ready goes back to Not Ready. A branch or a repository read
// with any doubt is left alone, with one line saying so.
// After a push this session ran, its checkout's head is one it pushed: not when the line changes directory
// (the push is of another repository than the checkout) other than by a literal leading `cd <path> &&`, whose
// directory is then the checkout read, nor when its remote is no GitHub repository (a scratch repository's
// local remote).
async function notePushedHead($: Mod, line: string, agent?: string): Promise<void> {
  try {
    const lead = CD_LEADING.exec(line)
    const { pushes, moves } = bashPushes(lead ? line.slice(lead[0].length) : line)
    if (moves || pushes.length === 0) return
    let at: string | undefined
    if (lead) {
      const path = String(lead[1])
      const home = path.startsWith('~') ? await $.env.get('HOME') : undefined
      if (path.startsWith('~') && !home) return
      at = path.startsWith('~') ? home + path.slice(1) : path
    }
    const inDir = at ? { cwd: at } : {}
    let github = false
    for (const push of pushes) {
      // A push read with doubt is no proof it is not GitHub's: it still counts.
      if (push.unsure) { github = true; continue }
      const named = push.remote ?? ''
      if (named === '' || GITHUB_ORIGIN.test(named)) { github = true; continue }
      const r = await $.process.run(['git', 'remote', 'get-url', named], { timeoutMs: 10_000, ...inDir })
      // A remote that cannot be read is no proof it is not GitHub's: the push still counts.
      if (r.exitCode !== 0 || GITHUB_ORIGIN.test(String(r.stdout).trim())) github = true
    }
    if (!github) return
    const head = await $.process.run(['git', 'rev-parse', 'HEAD'], { timeoutMs: 10_000, ...inDir })
    const sha = head.exitCode === 0 ? String(head.stdout).trim().toLowerCase() : ''
    const dir = await configDir($)
    const session = String(await $.session.id() ?? '')
    if (!SHA.test(sha) || !dir || session === '') return
    const path = dir + '/' + PUSHED_DIR + '/' + sha
    const before = await pushersOf($, sha)
    // An agent's push is its session's, and its own.
    const pushers = new Set([...before, session, ...(agent === undefined ? [] : [session + '/' + agent])])
    if (pushers.size > before.size) await $.fs.write(path, [...pushers].join('\n') + '\n')
  } catch (err: unknown) {
    note($, 'github: the pushed head could not be kept: ' + reasonOf(err))
  }
}

// The sessions that pushed a head, from its file; none when it is not there or cannot be read.
async function pushersOf($: Mod, sha: string): Promise<Set<string>> {
  const dir = await configDir($).catch(() => undefined)
  if (!dir || !SHA.test(sha)) return new Set()
  const text = await $.fs.read(dir + '/' + PUSHED_DIR + '/' + sha).then(String, () => '')
  return new Set(text.split('\n').map((line) => line.trim()).filter((line) => line !== ''))
}

async function followPushes($: Mod, line: string): Promise<void> {
  const { pushes, moves } = bashPushes(line)
  for (const push of pushes) {
    try {
      const byUrl = push.remote !== undefined && GITHUB_ORIGIN.test(push.remote)
      if (push.unsure || (moves && (push.current !== undefined || !byUrl))) {
        note($, 'github: the labels are left as they are after the push: ' + (push.unsure ?? 'the command changes directory first'))
        continue
      }
      let remote = push.remote
      const branches = [...push.branches]
      if (push.current === 'upstream') {
        const r = await $.process.run(['git', 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { timeoutMs: 10_000 })
        const upstream = r.exitCode === 0 ? String(r.stdout).trim() : ''
        const slash = upstream.indexOf('/')
        if (slash <= 0) {
          note($, 'github: the labels are left as they are after the push: the current branch has no upstream')
          continue
        }
        remote = upstream.slice(0, slash)
        branches.push(upstream.slice(slash + 1))
      } else if (push.current === 'branch') {
        const r = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 10_000 })
        const branch = r.exitCode === 0 ? String(r.stdout).trim() : ''
        if (!branch || branch === 'HEAD') {
          note($, 'github: the labels are left as they are after the push: the current branch cannot be read')
          continue
        }
        branches.push(branch)
      }
      let url = remote ?? ''
      if (!GITHUB_ORIGIN.test(url)) {
        const r = await $.process.run(['git', 'remote', 'get-url', url], { timeoutMs: 10_000 })
        url = r.exitCode === 0 ? String(r.stdout).trim() : ''
      }
      const match = GITHUB_ORIGIN.exec(url)
      if (!match) {
        note($, 'github: the labels are left as they are after the push: ' + (remote ?? 'its remote') + ' is no GitHub repository')
        continue
      }
      const repo = match[1] + '/' + match[2]
      if (outsideMethod(repo)) continue
      for (const branch of branches) {
        for (const pull of parsePulls(await runGh($, 'pr-get', { branch }, repo))) {
          // Unasked, so on the account's own pull request only, as the gate's writes.
          if (!pull.labels.includes('ready') || !ownedBy(parseGate(await runGh($, 'pr-gate', { pr: pull.number }, repo)))) continue
          await labelNotReady($, repo, pull.number, 'a push')
          note($, 'github: ' + repo + '#' + pull.number + ' back to Not Ready after the push to ' + branch)
        }
      }
    } catch (err: unknown) {
      note($, 'github: the labels could not be read after the push: ' + reasonOf(err))
    }
  }
}

// ---- auto-merge on the operator's word ----

// Whether a Bash command line names a list where it lives: its file name
// with the plugin's data directory, any plugin's, or the variable naming it.
// The name alone, in this plugin's sources or a message, is no path.
async function touchesList($: Mod, line: string, file: string): Promise<boolean> {
  if (!line.includes(file)) return false
  const dir = await dataDir($)
  return (dir !== '' && line.includes(dir)) || /plugins\/data\/|CLAUDE_PLUGIN_DATA|github-lounisbou/.test(line)
}

// The list, one repository per line as written.
async function listAutoMerge($: Mod): Promise<string> {
  const { listed } = await readAutoMerge($)
  return listed.length > 0 ? listed.join('\n') : 'no repository in auto-merge'
}

// The refusal of an auto-merge-set whose words are not the operator's quoted, dated words, or undefined.
const unprovenWord = (words: string): string | undefined => quotedWordsRefusal('auto-merge-set', words, 'words')

// The list's lock, core's convention (`<path>.lock` holding the holder's pid), taken
// with the shell's noclobber since the module has no node:fs. A lock older than
// LOCK_STALE_MS is a holder that died and is taken over; one still held after
// LOCK_TRIES polls refuses the change. Released whatever the work does.
const LOCK_TRIES = 100
const LOCK_POLL = '0.05'
const LOCK_STALE_MS = 30_000

async function withListLock<T>($: Mod, path: string, work: () => Promise<T>): Promise<T> {
  const lock = path + '.lock'
  const made = await $.process.run(['mkdir', '-p', '--', path.slice(0, path.lastIndexOf('/'))], { timeoutMs: 10_000, cwd: CHILD_CWD })
  if (made.exitCode !== 0) throw new Error(made.stderr || 'mkdir exited ' + made.exitCode)
  for (let tries = 0; ; tries++) {
    const taken = await $.process.run(['sh', '-c', 'set -C; echo "$$" > "$1"', 'sh', lock], { timeoutMs: 10_000, cwd: CHILD_CWD })
    if (taken.exitCode === 0) break
    let mtimeMs: number
    try {
      mtimeMs = Number((await $.fs.stat(lock)).mtimeMs)
    } catch {
      throw new Error(taken.stderr || lock + ' could not be taken')
    }
    if (Date.now() - mtimeMs > LOCK_STALE_MS) {
      await $.process.run(['rm', '-f', '--', lock], { timeoutMs: 10_000, cwd: CHILD_CWD })
      continue
    }
    if (tries >= LOCK_TRIES) throw new Error(path + ' stays locked by another session; try again')
    await $.process.run(['sleep', LOCK_POLL], { timeoutMs: 10_000, cwd: CHILD_CWD })
  }
  try {
    return await work()
  } finally {
    await $.process.run(['rm', '-f', '--', lock], { timeoutMs: 10_000, cwd: CHILD_CWD }).catch(() => undefined)
  }
}

// The list written whole to a temporary file beside it, then moved over it:
// a reader sees the old list or the new one, never half of one. A move that
// fails removes the temporary file.
async function writeAutoMerge($: Mod, path: string, text: string): Promise<void> {
  const temp = path + '.' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.tmp'
  try {
    await $.fs.write(temp, text)
    const moved = await $.process.run(['mv', '-f', '--', temp, path], { timeoutMs: 10_000, cwd: CHILD_CWD })
    if (moved.exitCode !== 0) throw new Error(moved.stderr || 'mv exited ' + moved.exitCode)
  } catch (err) {
    await $.process.run(['rm', '-f', '--', temp], { timeoutMs: 10_000, cwd: CHILD_CWD }).catch(() => undefined)
    throw err
  }
}

async function setAutoMerge($: Mod, e: GhRequest): Promise<Answer> {
  const verdict = await $.tool.check({ tool: TOOL, input: { command: e.command, args: e.args, repo: e.repo } })
  if (verdict.decision === 'deny') return { deny: verdict.reason || 'refused by a permission rule' }
  const args = e.args ?? {}
  const repo = String(args['repo'] ?? '').trim()
  if (!isRepoName(repo)) return { deny: 'github: auto-merge-set names its repository as owner/name: {"repo": "owner/name"}' }
  if (typeof args['on'] !== 'boolean') return { deny: 'github: auto-merge-set says in or out: {"on": true} or {"on": false}' }
  const words = typeof args['words'] === 'string' ? args['words'] : ''
  const unproven = unprovenWord(words)
  if (unproven) return await refuse($, REFUSED.autoMergeSet, unproven, { repo })
  if (verdict.decision === 'ask' && verdict.rule) {
    const refused = await ask($, describe(e) + '?', ['Allow', 'Deny'], e.command)
    if (refused) return { deny: refused }
  }
  const { path } = await readAutoMerge($)
  // Read and written under the lock: two sessions setting at once both land.
  return withListLock($, path, async () => {
    const { data, listed } = await readAutoMerge($)
    const key = repo.toLowerCase()
    const kept = listed.filter((r) => r.trim().toLowerCase() !== key)
    const was = kept.length < listed.length
    if (args['on'] && was && kept.length === listed.length - 1) return { result: repo + ' is already in auto-merge' }
    if (!args['on'] && !was) return { result: repo + ' was not in auto-merge' }
    const repositories = args['on'] ? [...kept, repo] : kept
    await writeAutoMerge($, path, JSON.stringify({ ...data, repositories }, null, 2) + '\n')
    return { result: repo + (args['on'] ? ' is now in auto-merge' : ' is no longer in auto-merge') }
  })
}

// ---- the deploy list on the operator's word ----

// The list, one environment of a repository per line.
async function listAutoDeploy($: Mod): Promise<string> {
  const { list } = await readDeployFile($)
  return list.grants.length > 0 ? list.grants.map((g) => g.repo + ' ' + g.env).join('\n') : 'no repository in auto-deploy'
}

// The declarations a call adds for its repository, or a refusal naming what is wrong.
function declarationsOf(raw: unknown, repo: string): Declared[] | string {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return 'github: auto-deploy-set declares its commands as a list: {"commands": [{"kind": "command", "argv": [...], "env": "prod"}]}'
  const out: Declared[] = []
  const entries: unknown[] = raw
  for (const entry of entries) {
    const one = parseDeclared(typeof entry === 'object' && entry !== null ? { ...entry, repo } : entry)
    if (typeof one === 'string') return 'github: auto-deploy-set: ' + one
    out.push(one)
  }
  return out
}

async function setAutoDeploy($: Mod, e: GhRequest): Promise<Answer> {
  const verdict = await $.tool.check({ tool: TOOL, input: { command: e.command, args: e.args, repo: e.repo } })
  if (verdict.decision === 'deny') return { deny: verdict.reason || 'refused by a permission rule' }
  const args = e.args ?? {}
  const repo = String(args['repo'] ?? '').trim()
  if (!isRepoName(repo)) return { deny: 'github: auto-deploy-set names its repository as owner/name: {"repo": "owner/name"}' }
  const env = DEPLOY_ENVS.find((known) => known === args['env'])
  if (env === undefined) return { deny: 'github: auto-deploy-set names its environment: {"env": "' + DEPLOY_ENVS.join('"|"') + '"}' }
  if (typeof args['on'] !== 'boolean') return { deny: 'github: auto-deploy-set says in or out: {"on": true} or {"on": false}' }
  const declared = declarationsOf(args['commands'], repo)
  if (typeof declared === 'string') return { deny: declared }
  const unproven = quotedWordsRefusal('auto-deploy-set', typeof args['words'] === 'string' ? args['words'] : '', 'words')
  if (unproven) return await refuse($, REFUSED.autoDeploySet, unproven, { repo })
  if (verdict.decision === 'ask' && verdict.rule) {
    const refused = await ask($, describe(e) + '?', ['Allow', 'Deny'], e.command)
    if (refused) return { deny: refused }
  }
  const { path } = await readDeployFile($)
  return withListLock($, path, async () => {
    const { data, list } = await readDeployFile($)
    const key = repo.toLowerCase()
    const kept = list.grants.filter((g) => !(g.repo.toLowerCase() === key && g.env === env))
    const was = kept.length < list.grants.length
    const known = new Set(list.declared.map((d) => JSON.stringify(d)))
    const added = declared.filter((d) => !known.has(JSON.stringify(d)))
    const said = repo + (args['on'] ? (was ? ' is already in auto-deploy on ' : ' is now in auto-deploy on ') : (was ? ' is no longer in auto-deploy on ' : ' was not in auto-deploy on ')) + env
    if (was === args['on'] && added.length === 0) return { result: said }
    const repositories = (args['on'] ? [...kept, { repo, env }] : kept).map((g) => ({ repo: g.repo, env: g.env }))
    const commands = [...list.declared, ...added]
    await writeAutoMerge($, path, JSON.stringify({ ...data, repositories, commands }, null, 2) + '\n')
    return { result: said }
  })
}

// ---- E2E not applicable, and the standing exemption ----

// Why the pull request at `head` is no pull request without runtime, or undefined: its files, read
// at that head (read again after them, so files of another head are never vouched for), all hold none.
async function runtimeRefusal($: Mod, repo: string, pr: number, head: string): Promise<string | undefined> {
  let files: PrFile[]
  let after: Gate
  try {
    files = await prFiles($, repo, pr)
    after = parseGate(await runGh($, 'pr-gate', { pr }, repo))
  } catch (err: unknown) {
    return 'github: the files of ' + repo + '#' + pr + ' cannot be read: ' + reasonOf(err).trim()
  }
  if (after.head !== head) return 'github: the head moved from ' + head.slice(0, 7) + ' to ' + after.head.slice(0, 7) + ' while its files were read: record again.'
  const held = runtimeFiles(files)
  if (held.length === 0) return undefined
  return 'github: E2E is not applicable only to a pull request whose files hold no runtime; ' + repo + '#' + pr + ' changes '
    + held.slice(0, 5).join(', ') + (held.length > 5 ? ' and ' + (held.length - 5) + ' more' : '') + '.'
}

const RULES_MAX = 50
const isRule = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= RULES_MAX && value.every((v) => typeof v === 'string' && v.trim() !== '' && v.length <= 200)

// The id of a question asked with the orchestrator's `ask`.
const QUESTION_ID = /^q-[A-Za-z0-9_-]{1,80}$/
// Who settles a question as the operator himself: in his pane, or by his words typed in the asker's tab.
const HIS_OWN: ReadonlySet<string> = new Set(['pane', 'tab'])

/*
 * Why a question of the orchestrator's round is no answer of the operator's own, or undefined when it is one: read
 * where the orchestrator keeps it (its state directory and its data root, the archive of each) by core's reader,
 * which gives who settled it and never its words.
 */
async function notHisAnswer($: Mod, id: string): Promise<string | undefined> {
  const config = await configDir($)
  if (!config) return 'the configuration directory is unknown'
  const state = moduleDirOf(config)
  const data = dataRootOf(state, await textOf($, dataRootFileOf(state)))
  for (const root of new Set([state, data])) {
    for (const path of [roundEntryPath(root, id), root + '/' + ROUND_DIR + '/' + ROUND_ARCHIVE_DIR + '/' + id + '.json']) {
      const text = await textOf($, path)
      if (text === undefined) continue
      let question: ReturnType<typeof parseRoundQuestion>
      try {
        question = parseRoundQuestion(JSON.parse(text))
      } catch {
        question = undefined
      }
      if (!question) continue
      if (question.status === 'open') return 'it is still open'
      if (!question.answer || question.answer.withdrawn) return 'it was withdrawn'
      return HIS_OWN.has(question.answer.by) ? undefined : 'it was settled by ' + question.answer.by + ', not by him in his pane or in the asker\'s tab'
    }
  }
  return 'this machine holds no such question'
}

/*
 * The record tool's {repo, exempt, detail, paths?, labels?, until?, review?, question?, except_file?}, two objects of a
 * repository, each a file of its own, and a call writes one and leaves the other as it is:
 * - without `review`, its E2E exemption (all its pull requests, or those a rule names), or its revocation, in his words;
 * - with `review`, its lane with no review: green CI is enough for the pull requests every rule holds for, less the
 *   files its exception list names; it rests on `question`, one he answered himself. Its revocation rests on his words.
 */
async function setExemption($: Mod, e: ToolInput, detail: string): Promise<Answer> {
  if (typeof e['exempt'] !== 'boolean') return { deny: 'github: an E2E exemption says in or out: {"exempt": true} or {"exempt": false}' }
  const repo = await targetRepo($, { repo: e['repo'], args: {} })
  if (!repo || !isRepoName(repo)) return { deny: 'github: an E2E exemption names its repository: {"repo": "owner/name"}' }
  const paths = e['paths'] ?? []
  const labels = e['labels'] ?? []
  if (!isRule(paths) || !isRule(labels)) {
    return { deny: 'github: "paths" and "labels" are lists of at most ' + RULES_MAX + ' globs and label names.' }
  }
  const until: unknown = e['until'] ?? undefined
  if (until !== undefined) {
    if (!e['exempt']) return { deny: 'github: an E2E exemption is revoked with no "until": only one that is granted has an expiry.' }
    if (typeof until !== 'string' || !isInstant(until)) {
      return { deny: 'github: "until" is the instant the exemption ends, in UTC to the second: 2026-11-15T22:00:00Z.' }
    }
    const now = await Promise.resolve($.clock.now()).then(Number, () => NaN)
    if (!(Date.parse(until) > now)) return { deny: 'github: "until" ' + until + ' is already past: an exemption that ends before it begins exempts nothing.' }
  }
  const review: unknown = e['review'] ?? undefined
  if (review !== undefined && typeof review !== 'boolean') return { deny: 'github: "review" is true for the lane with no review, or left out for the E2E exemption.' }
  const exempt: boolean = e['exempt']
  // The lane with no review, granted or revoked; else the E2E exemption.
  const lane = review === true
  const granted = lane && exempt
  if (granted && paths.length === 0 && labels.length === 0) return { deny: 'github: an exemption from the review names its scope: "paths", "labels" or both.' }
  const list: unknown = e['except_file'] ?? undefined
  if (list !== undefined && !granted) return { deny: 'github: "except_file" goes with "review": true, the lane it leaves files out of.' }
  if (list !== undefined && (typeof list !== 'string' || !isRepoPath(list))) return { deny: 'github: "except_file" is the path of a file in the repository, read on the base branch: .github/lane-except.txt' }
  const question: unknown = e['question'] ?? undefined
  if (granted) {
    if (typeof question !== 'string' || !QUESTION_ID.test(question)) {
      return { deny: 'github: an exemption from the review rests on his own answer to a question asked with ask: {"question": "<its id>"}.' }
    }
    const not = await notHisAnswer($, question)
    if (not !== undefined) return { deny: 'github: question ' + question + ' is no answer of his an exemption from the review rests on: ' + not + '.' }
  }
  const refused = quotedWordsRefusal(lane ? 'an exemption from the review' : 'an E2E exemption', detail)
  if (refused) return await refuse($, REFUSED.recordUnquoted, refused, { repo })
  const dir = await dataDir($)
  if (!dir) return { result: 'github: the plugin has no data directory: neither CLAUDE_PLUGIN_DATA nor HOME is set', isError: true }
  let session = ''
  try {
    session = String(await $.session.id() ?? '')
  } catch {
    // Written without it.
  }
  const kept = exempt ? { paths: paths.map((p: string) => p.trim()), labels: labels.map((l: string) => l.trim()) } : { paths: [], labels: [] }
  const body = {
    v: 1, repo: repo.toLowerCase(), exempt, ...kept, detail, session, at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    ...(until === undefined ? {} : { until }), ...(granted ? { review: true, question, ...(list === undefined ? {} : { except_file: list }) } : {}),
  }
  const path = lane ? lanePath(dir, repo) : exemptionPath(dir, repo)
  await withListLock($, path, () => writeAutoMerge($, path, JSON.stringify(body, null, 2) + '\n'))
  if (!exempt) return { result: 'github: ' + repo + (lane ? ' has no lane with no review any more; its E2E exemption is as it was' : ' no longer exempt from E2E') }
  const rules = [
    ...(kept.labels.length > 0 ? ['carrying ' + kept.labels.join(' or ')] : []),
    ...(kept.paths.length > 0 ? ['whose files all match ' + kept.paths.join(' or ')] : []),
  ]
  if (lane) {
    // Every rule holds for the lane, where one is enough for the E2E exemption, which this call leaves as it is.
    return {
      result: 'github: ' + repo + ' exempt from the review and E2E for its pull requests ' + rules.join(' and ')
        + (list === undefined ? '' : ', and the files ' + list + ' names on the base branch') + (until === undefined ? '' : '; until ' + until)
        + ', on his answer to ' + String(question) + '; its E2E exemption is as it was',
    }
  }
  return { result: 'github: ' + repo + ' exempt from E2E for ' + (rules.length > 0 ? 'its pull requests ' + rules.join(' or ') : 'all its pull requests') + (until === undefined ? '' : ' until ' + until) }
}

// pr-plan {pr}: the pull request's check plan as the gate reads it, as JSON, or the line that says it has none.
async function showPlan($: Mod, raw: GhRequest): Promise<{ result: string; isError?: boolean }> {
  const pr = prNumber(raw.args?.['pr'])
  if (!Number.isInteger(pr) || pr < 1) return { result: 'github: name the pull request: {"pr": <n>}', isError: true }
  const repo = await targetRepo($, raw)
  if (!repo || !isRepoName(repo)) return { result: 'github: name the repository: {"repo": "owner/name"}', isError: true }
  const plan = await readPlan($, repo, pr)
  return { result: plan ? JSON.stringify(plan, null, 2) : 'no check plan for ' + repo + '#' + pr }
}

/*
 * The record tool's {pr, plan: {e2e, norms}}: the proofs the pull request owes, decided when the work is
 * scoped, kept across its heads and posted on it. A new plan replaces the previous one.
 */
async function setPlan($: Mod, e: ToolInput): Promise<Answer> {
  const checks = planInput(e['plan'])
  if (typeof checks === 'string') {
    return { deny: 'github: a check plan is {"e2e": "required|none|screenshots", "norms": "required|none", "review": "required[: max <n>]|one-pass"}: ' + checks }
  }
  const pr = Number(String(e['pr'] ?? '').replace('#', ''))
  if (!Number.isInteger(pr) || pr < 1) return { deny: 'github: name the pull request: {"pr": <n>}' }
  const repo = await targetRepo($, { repo: e['repo'], args: {} })
  if (!repo || !isRepoName(repo)) return { deny: 'github: name the repository: {"repo": "owner/name"}' }
  const dir = await dataDir($)
  if (!dir) return { result: 'github: the plugin has no data directory: neither CLAUDE_PLUGIN_DATA nor HOME is set', isError: true }
  const path = planPath(dir, repo, pr)
  const body = { v: 1, repo: repo.toLowerCase(), pr, ...checks, at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') }
  await withListLock($, path, () => writeAutoMerge($, path, JSON.stringify(body, null, 2) + '\n'))
  let posted = ''
  try {
    await runGh($, 'pr-comment', { pr, body: planText(checks) }, repo)
  } catch (err: unknown) {
    posted = '\ngithub: the plan is not posted on ' + repo + '#' + pr + ': ' + reasonOf(err).trim()
  }
  const { line } = await followGate($, repo, pr, undefined, true)
  return { result: 'github: check plan of ' + repo + '#' + pr + ': e2e ' + checks.e2e.need + ', norms ' + checks.norms.need + ', review ' + needText(checks.review) + posted + (line ? '\n' + line : '') }
}

// ---- records ----

// Why a path is no directory, or undefined when it is one. The host's `$.fs.stat` says `dir`; a
// spawn in a path that is none fails with a raw ENOENT, so the refusal comes first.
async function notDirectory($: Mod, path: string): Promise<string | undefined> {
  try {
    return (await $.fs.stat(path)).kind === 'dir' ? undefined : 'dir ' + path + ' is not a directory: name the checkout the tests ran in'
  } catch (err: unknown) {
    const why = reasonOf(err).trim()
    return /ENOENT|no such file|not found/i.test(why)
      ? 'dir ' + path + ' is not a directory: name the checkout the tests ran in'
      : 'cannot stat dir ' + path + ': ' + why
  }
}

// ---- the E2E run: observed in the session ----

// The Bash runs this module observed, newest last: what a record « ran » may name.
const OBSERVED_RUNS_MAX = 50
// The words a line may start with and still not be one plain command: their exit code is not the command's.
const SHELL_WORDS = new Set(['coproc', 'time', 'exec', 'eval', 'command', 'builtin', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'case', 'esac', 'function', 'select', 'in'])
// `NAME=value`: the value may expand a variable (`$PATH`, `${HOME}`) and be quoted, but substitutes no command.
const VARIABLE = String.raw`\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})`
const ASSIGNMENT = String.raw`[A-Za-z_]\w*=(?:${VARIABLE}|[^$\x60'"\\()\s;|&<>]|'[^']*'|"(?:${VARIABLE}|[^$\x60"\\])*")*`
// Leading `NAME=value` words, set for the command after them.
const LEADING_ASSIGNMENTS = new RegExp(String.raw`^(?:${ASSIGNMENT}\s+)+`)
// The Node environment set before a command, each step joined to it by `&&` alone: `source …/nvm.sh`, `nvm use`,
// `export NAME=value`, and the read-only `git rev-parse` or `git status` that prints the head before it. A step that
// fails fails the line, so an exit 0 is still the command's.
// Within a step, words are parted by blanks only: a newline ends a command.
const PREAMBLE_STEP = String.raw`(?:(?:source|\.)[ \t]+"?(?:${VARIABLE}|[^$\x60'"\\()\s;|&<>])*nvm\.sh"?|nvm[ \t]+use(?:[ \t]+[\w./*-]+)*|export(?:[ \t]+${ASSIGNMENT})+|git[ \t]+(?:rev-parse(?:[ \t]+[\w./@^~-]+)*|status(?:[ \t]+-{1,2}[\w-]+)*))`
const PREAMBLE = new RegExp(String.raw`^(?:${PREAMBLE_STEP}(?:[ \t]+(?:\d*>\s*/dev/null|\d+>&\d+))*[ \t]*&&\s*)+`)
// `alone`: the line is one command, not a pipe, a chain or a second line; only such a run can be the one a `ran` names.
// `ended`: false for a run gone to the background, whose exit this module never sees; `ok` then says nothing.
// `preamble` and `command`: the line split at the end of its Node environment preamble.
const observedRuns: Array<{ line: string; preamble: string; command: string; cwd: string; ok: boolean; ended: boolean; at: number; alone: boolean }> = []
// A command line that starts in another directory: `cd <absolute path> && …`. The `;` form is not read: when its `cd`
// fails, the command runs in the old directory and its exit code still reads as a pass.
const CD_FIRST = /^\s*cd\s+(\/[^\s;&|]+)\s*&&\s*/
// `set -o pipefail; <cmd> 2>&1 | tail -[n ]<N>`, `&&` read as `;`: <cmd>'s exit code is the line's, so it observes <cmd>.
const PIPEFAIL_TAIL = /^set\s+-o\s+pipefail\s*(?:;|&&)\s*(\S.*?)\s+2>&1\s*\|\s*tail\s+-(?:n\s*)?\d+\s*$/s
// `N>&M`, as a word: its `&` copies a descriptor, and chains nothing.
const FD_COPY = /(?<!\S)\d+>&\d+(?![^\s;|&])/g
const commandOf = (line: string): string => PIPEFAIL_TAIL.exec(line.trim())?.[1] ?? line
// A line's preamble and the command after it. `set -o pipefail … | tail` after a preamble is read only when joined by
// `&&`: after a `;`, a preamble that fails would leave pipefail off and the exit code the tail's.
function splitPreamble(line: string): { preamble: string; command: string } {
  const preamble = PREAMBLE.exec(line)?.[0] ?? ''
  const rest = line.slice(preamble.length)
  return { preamble, command: preamble && /^set\s+-o\s+pipefail\s*&&/.test(rest) ? commandOf(rest) : rest }
}

// A Bash call, kept with the directory it ran in, whether it ran to its end, succeeded, and when it started. A line
// that starts with a `cd` is kept as the command after it, in that directory. A line that still pipes, chains,
// backgrounds or holds a second line (outside quotes) is kept unflagged: its exit code is not the command's, so a
// `ran` never matches it, but the refusal may quote it.
async function noteRun($: Mod, line: string, started: number, result: unknown, ended: boolean): Promise<void> {
  try {
    const cd = CD_FIRST.exec(line)
    const cwd = cd ? String(cd[1]) : String(await $.session.cwd())
    // The pipefail form is read only as the whole line: after a `cd … &&` the `;` splits it, so a cd that fails leaves
    // pipefail off and the command in the wrong directory, and the exit code is the tail's.
    const typed = (cd ? line.slice(cd[0].length) : commandOf(line)).trim()
    const { preamble, command } = splitPreamble(typed)
    // A backslash, or a quote left unbalanced once its pairs are removed, may hide a separator from this reading: not alone.
    const bare = command.replace(/'[^']*'|"[^"]*"/g, '').replace(FD_COPY, '')
    // Only a plain command word first, after any leading `NAME=value`: `!`, `coproc`, `time`, `exec` and the like change
    // what the exit code is. An assignment alone, with no command after it, leaves no word: not alone.
    const trimmed = command.trim()
    const rest = trimmed.slice(LEADING_ASSIGNMENTS.exec(trimmed)?.[0].length ?? 0)
    const first = rest.split(/\s+/)[0] ?? ''
    const plain = /^[A-Za-z0-9_./~+@-]+$/.test(first) && !SHELL_WORDS.has(first)
    const alone = plain && !command.includes('\\') && !/['"|;&\n]/.test(bare)
    observedRuns.push({ line: typed, preamble, command: command.trim(), cwd: cwd.replace(/\/+$/, ''), ok: !failed(result), ended, at: started, alone })
    if (observedRuns.length > OBSERVED_RUNS_MAX) observedRuns.splice(0, observedRuns.length - OBSERVED_RUNS_MAX)
  } catch {
    // An unread directory leaves the run unobserved: the record asks for it again.
  }
}

// When the checkout's HEAD last moved, from its reflog, in ms; undefined when it cannot be read.
async function headMovedAt($: Mod, inDir: { cwd?: string }): Promise<number | undefined> {
  const out = await $.process.run(['git', 'log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD'], { timeoutMs: 10_000, ...inDir })
  const at = /\{(\d+)\}/.exec(String(out.stdout ?? ''))
  return out.exitCode === 0 && at ? Number(at[1]) * 1000 : undefined
}

type E2eRun = { ran: string; cd?: string }

// Why the closest observed run is not the `ran`, in one word: `moved` (before the head moved), `directory` (another
// checkout), `background` (gone to the background), `pipe`, `chain` (`;`, `&&`, a second line, a `$(…)`, a quote left
// open), or `text` (a lone command, but not the one named).
function mismatchOf(r: (typeof observedRuns)[number], cwd: string, moved: number): string {
  if (r.at < moved) return 'moved'
  if (r.cwd !== cwd) return 'directory'
  if (!r.ended) return 'background'
  if (r.alone) return 'text'
  const bare = r.command.replace(/'[^']*'|"[^"]*"/g, '').replace(FD_COPY, '').replace(/\|\||&&/g, ';')
  if (/\|/.test(bare)) return 'pipe'
  if (/&\s*$/.test(bare)) return 'background'
  return 'chain'
}

// The mark of an E2E pass or fail written on the session's word, with no run the tool performed or observed.
const STATED = 'stated, not computed: '

// The E2E run a pass or a fail rests on, from the input: `ran`, a command line the session ran in Bash; a string says
// why the input names none.
function e2eRunOf(e: ToolInput): E2eRun | string | undefined {
  const ran: unknown = e['ran']
  if (e['run'] !== undefined) return 'github: "run" no longer exists: run the command in Bash, then record with "ran": "<the command line>".'
  if (ran === undefined) return undefined
  if (typeof ran !== 'string' || ran.trim() === '') return 'github: "ran" is the command line this session ran in Bash, as it ran it.'
  // The `ran` text may carry the same leading `cd <checkout> &&` the observed line does: the run is matched by its
  // command, and that directory must be the record's own (checked in e2eOutcome).
  const cd = CD_FIRST.exec(ran.trim())
  return cd ? { ran: ran.trim().slice(cd[0].length), cd: String(cd[1]).replace(/\/+$/, '') } : { ran: commandOf(ran.trim()).trim() }
}

/*
 * The result and detail of an E2E record, computed from its run: finds `ran` among the Bash runs this session made in
 * that checkout since its HEAD last moved. Pass on exit 0, fail otherwise; the session's own detail follows. A `ran`
 * not found is not computed: it is the session's word, `stated`, under the result it gave.
 */
async function e2eOutcome($: Mod, run: E2eRun, dir: string | undefined, head: string, inDir: { cwd?: string }, said: string, given: string): Promise<{ result: 'pass' | 'fail'; detail: string; stated?: true } | { deny: string }> {
  const tail = said.trim() === '' ? '' : '; ' + said.trim()
  const cut = (text: string): string => text.slice(0, DETAIL_MAX)
  const cwd = (dir ?? String(await $.session.cwd())).replace(/\/+$/, '')
  if (run.cd !== undefined && run.cd !== cwd) {
    return { deny: 'github: `ran` names the directory ' + run.cd + ' but the record is for ' + cwd + ': record with "ran": "' + run.ran + '" from ' + cwd + ', or name the checkout ' + run.cd + ' with "dir".' }
  }
  const moved = await headMovedAt($, inDir)
  if (moved === undefined) return { deny: 'github: when the checkout ' + cwd + ' last moved cannot be read from its reflog: leave "ran" out and give "result" to record it as stated.' }
  // A `ran` with its preamble names a run of that same preamble; without one, a run of its command, under any
  // preamble, and with or without the command's leading assignments.
  const want = splitPreamble(run.ran)
  const isRan = (r: (typeof observedRuns)[number]): boolean => want.preamble === ''
    ? r.command === want.command || r.command.replace(LEADING_ASSIGNMENTS, '') === want.command
    : r.preamble === want.preamble && r.command === want.command
  const seen = observedRuns.filter((r) => r.alone && isRan(r) && r.cwd === cwd && r.at >= moved).pop()
  // The line's last run decides: no earlier run, and no word of the session's, stands in for one that has not ended.
  if (seen && !seen.ended) {
    return {
      deny: 'github: the last run of `' + run.ran + '` in ' + cwd + ' since its head ' + head.slice(0, 7) + ' was checked out went to the background (a background run is not observed): no record rests on it, nor on an earlier run. '
        + 'Run `' + run.ran + '` again alone as one foreground Bash line, with a `timeout` it ends within, then record with "ran": "' + run.ran + '". Or leave "ran" out and give "result" to record it as stated.',
    }
  }
  if (!seen) {
    if (given !== 'pass' && given !== 'fail') {
      // The closest run this session made that contains the command (a compound line, most often) or that the `ran`
      // contains (a command the `ran` adds to); one in this directory since the head moved first.
      const hits = observedRuns.filter((r) => r.line.includes(run.ran) || (r.command.length > 2 && run.ran.includes(r.command)))
      const near = hits.filter((r) => r.at >= moved && r.cwd === cwd).pop() ?? hits.filter((r) => r.at >= moved).pop() ?? hits.pop()
      const why = near === undefined ? undefined : mismatchOf(near, cwd, moved)
      return {
        deny: 'github: this session ran no `' + run.ran + '` in ' + cwd + ' since its head ' + head.slice(0, 7) + ' was checked out. '
          + 'Run `' + run.ran + '` alone as one foreground Bash line from ' + cwd + ' (a leading `cd ' + cwd + ' &&` is allowed, its env as leading NAME=value; no pipe, no `;` or `&`, no `echo` after it, no second `cd`: such a line\'s exit code is not the command\'s), then record with "ran": "' + run.ran + '"'
          + (near === undefined || why === undefined ? '' : why === 'moved'
            // Only a run from before the head moved: not quoted, it counts for nothing.
            ? '; the only run of it came before its head moved (' + why + ')'
            : near.line === run.ran && near.cwd === cwd
              // The very line ran here, but as a pipe, a chain or two lines: say so, its text alone tells nothing.
              ? '; `' + near.line + '` did run here, but it is not one command, so no record rests on it (' + why + '): run the test command by itself, then name that command in "ran"'
              : '; the closest run seen was `' + near.line + '` (' + why + ')')
          + '. Or give "result": "pass" or "fail" to record it as stated.',
      }
    }
    return { result: given, detail: cut('`' + run.ran + '` at ' + head.slice(0, 7) + ' not observed in ' + cwd + tail), stated: true }
  }
  const result = seen.ok ? 'pass' : 'fail'
  return { result, detail: cut('observed `' + run.ran + '` at ' + head.slice(0, 7) + ', run by this session ' + new Date(seen.at).toISOString().replace(/\.\d+Z$/, 'Z') + ': ' + (seen.ok ? 'succeeded' : 'failed') + tail) }
}

/** A companion of a record's pull request: the pull request of another repository that carries the same change. */
export type Companion = { repo: string; pr: number; dir: string }

/** The companions a record names, or the line that says what one lacks. */
export function companionsOf(raw: unknown): Companion[] | string {
  if (raw === undefined || raw === null) return []
  const shape = 'companions lists each pull request that carries the same change: [{"repo": "owner/name", "pr": 12, "dir": "/its/clean/checkout"}]'
  if (!Array.isArray(raw)) return shape
  const out: Companion[] = []
  for (const item of raw) {
    const repo = isRecord(item) && isText(item['repo']) ? item['repo'].trim() : ''
    const pr = isRecord(item) ? Number(item['pr']) : NaN
    const dir = isRecord(item) && isText(item['dir']) ? item['dir'].trim() : ''
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo) || !Number.isInteger(pr) || pr < 1 || !dir.startsWith('/')) return shape
    out.push({ repo, pr, dir })
  }
  return out
}

// One change split over several repositories is reviewed and tried once. Its verdict or its E2E is written on the
// pull request of the call, then on each companion at its own head, in the same call: recorded on one alone (seen
// three times in two days), the other stayed Not Ready until the operator saw it. A companion's E2E is the same run,
// made in another checkout, so it is written as stated there. A companion that is refused is named, and the call fails.
async function recordWithCompanions($: Mod, e: ToolInput, origin: string): Promise<Answer> {
  const companions = companionsOf(e['companions'])
  if (typeof companions === 'string') return { deny: 'github: ' + companions }
  if (companions.length > 0 && (e['plan'] !== undefined || e['exempt'] !== undefined)) return { deny: 'github: companions go with a verdict or an E2E result, never with a plan or an exemption' }
  const first = await writeRecord($, e, origin)
  if (companions.length === 0 || first.deny !== undefined || first.isError === true) return first
  const lines = [String(first.result ?? '')]
  let refused = false
  for (const companion of companions) {
    const { companions: _named, ...call } = e
    const written = await writeRecord($, { ...call, repo: companion.repo, pr: companion.pr, dir: companion.dir }, origin)
      .catch((err: unknown): Answer => ({ deny: reasonOf(err) }))
    const failed = written.deny !== undefined || written.isError === true
    refused ||= failed
    lines.push('companion ' + companion.repo + '#' + companion.pr + ': ' + (failed ? 'NOT RECORDED: ' : '') + String(written.deny ?? written.result ?? ''))
  }
  return { result: lines.join('\n'), ...(refused ? { isError: true } : {}) }
}

// The agent whose review counts though its session wrote the code: its type is the host's word, never the caller's.
const REVIEWER_AGENT = { plugin: 'implement', type: 'implement:reviewer' } as const

async function reviewerAgent($: Mod, e: ToolInput): Promise<string | undefined> {
  if (typeof e.agentId !== 'string') return undefined
  const agents = await $.agent.list().catch(() => [])
  return agents.some((agent) => agent.id === e.agentId && agent.type === REVIEWER_AGENT.type) ? e.agentId : undefined
}

async function writeRecord($: Mod, e: ToolInput, caller: string): Promise<Answer> {
  const reviewer = caller === 'engine' ? await reviewerAgent($, e) : undefined
  const origin = reviewer === undefined ? caller : REVIEWER_AGENT.plugin
  const verdict = await $.tool.check({ tool: RECORD_TOOL, input: { pr: e['pr'], repo: e['repo'], kind: e['kind'], result: e['result'], detail: e['detail'], dir: e['dir'], ran: e['ran'] } })
  if (verdict.decision === 'deny') return { deny: verdict.reason || 'refused by a permission rule' }
  // The checkout the tests ran in: named, or the session's directory.
  const dir = e['dir'] === undefined || e['dir'] === null || e['dir'] === '' ? undefined : String(e['dir'])
  if (dir !== undefined && !dir.startsWith('/')) return { deny: 'github: dir is the absolute path of the checkout the tests ran in, got: ' + dir }
  const notDir = dir === undefined ? undefined : await notDirectory($, dir)
  if (notDir) return { deny: 'github: ' + notDir }
  const inDir = dir ? { cwd: dir } : {}
  const owned = reviewer === undefined ? recordKindFor(origin) : REVIEWED
  const kind = e['kind'] === undefined || e['kind'] === null || e['kind'] === '' ? owned : String(e['kind'])
  // Refused before the call's repository and pull request are checked: they are journaled as it names them.
  const early = () => refusedAt($, { repo: e['repo'], args: {} }, e['pr'], dir)
  if (kind !== owned) {
    return await refuse($, REFUSED.recordKind, kindRefusal(kind, origin, owned), await early())
  }
  const detail = e['detail'] === undefined || e['detail'] === null ? '' : String(e['detail'])
  if (e['exempt'] !== undefined) return owned === 'e2e' ? await setExemption($, e, detail) : await refuse($, REFUSED.recordKind, kindRefusal('e2e', origin, owned), await early())
  if (e['plan'] !== undefined) return origin === PLAN_WRITER.plugin ? await setPlan($, e) : await refuse($, REFUSED.recordPlan, PLAN_REFUSAL, await early())
  let result = String(e['result'] ?? '')
  // An E2E pass or fail is computed from a run the tool observed, never taken from the session's word.
  const e2eRun = kind === 'e2e' ? e2eRunOf(e) : undefined
  if (typeof e2eRun === 'string') return { deny: e2eRun }
  if (e2eRun && result !== '' && result !== 'pass' && result !== 'fail') {
    return { deny: 'github: a run gives a pass or a fail; a ' + result + ' rests on no run: leave "ran" out.' }
  }
  if (kind === 'e2e' && !e2eRun && result === '') {
    return { deny: 'github: an E2E record gives "ran" (the command line this session ran there in Bash), or a result.' }
  }
  // An E2E pass or fail with no run (one made on another machine), or with a `ran` not seen, is written as stated, not computed, and observed.
  let stated = kind === 'e2e' && !e2eRun && (result === 'pass' || result === 'fail')
  if (result === 'not-applicable' && detail.trim() === '') {
    return { deny: 'github: an E2E not applicable gives its reason in "detail": what the pull request changes that runs nothing.' }
  }
  if (result === ACCEPTANCE.result && origin !== ACCEPTANCE.plugin) return await refuse($, REFUSED.recordAcceptance, acceptanceOriginRefusal(origin), await early())
  if (result === ACCEPTANCE.result && detail.trim() === '') {
    return { deny: 'github: an acceptance names each point it sets aside with its reason in "detail".' }
  }
  const pr = Number(String(e['pr'] ?? '').replace('#', ''))
  if (!Number.isInteger(pr) || pr < 1) return { deny: 'github: name the pull request: {"pr": <n>}' }
  const repo = await targetRepo($, { repo: e['repo'], args: {} }, dir)
  if (!repo) {
    return {
      deny: dir
        ? 'github: ' + dir + ' has no GitHub origin remote, so the repository is unknown: name it: {"repo": "owner/name"}'
        : 'github: name the repository: {"repo": "owner/name"}',
    }
  }
  const waived = result === 'waived' ? WAIVED.find((k) => k === kind) : undefined
  const planned = waived ? (await readPlan($, repo, pr))?.[waived] : undefined
  if (waived && planned && planned.need !== 'required') {
    return await refuse($, REFUSED.recordUnplanned, 'github: the check plan of ' + repo + '#' + pr + ' needs no ' + (waived === 'e2e' ? 'E2E' : 'norms check') + ' (' + planned.need + (planned.reason ? ': ' + planned.reason : '') + '): a waiver lifts only a check the plan requires.', { repo, pr })
  }
  const unquoted = waived ? quotedWordsRefusal(waived === 'e2e' ? 'an E2E waiver' : 'a norms waiver', detail) : undefined
  if (unquoted) return await refuse($, REFUSED.recordUnquoted, unquoted, { repo, pr })
  let gate: Gate
  try {
    gate = parseGate(await runGh($, 'pr-gate', { pr }, repo))
  } catch (err: unknown) {
    return await refuse($, REFUSED.recordUnverified, unverifiedRefusal(repo, pr, reasonOf(err).trim()), { repo, pr })
  }
  const head = await $.process.run(['git', 'rev-parse', 'HEAD'], { timeoutMs: 10_000, ...inDir })
  const local = head.exitCode === 0 ? String(head.stdout).trim().toLowerCase() : ''
  if (dir && !local) return { deny: 'github: ' + dir + ' has no commit to read: ' + (String(head.stderr ?? '').trim() || 'git rev-parse HEAD exited ' + head.exitCode) }
  if (local !== gate.head) {
    return await refuse($, REFUSED.recordHead, 'github: the checkout is at ' + (local.slice(0, 7) || 'no commit') + ', the pull request\'s head is ' + gate.head.slice(0, 7) + ' (' + repo + '#' + pr + '): a record is written at the head it read. '
        + (dir ? 'Checkout read: ' + dir + '.' : 'Name the checkout the tests ran in: {"dir": "<absolute path>"}.'), { repo, pr })
  }
  const status = await $.process.run(['git', 'status', '--porcelain', '-uno'], { timeoutMs: 10_000, ...inDir })
  if (status.exitCode !== 0) {
    return { deny: 'github: git status failed' + (dir ? ' in ' + dir : '') + ': ' + (String(status.stderr ?? '').trim() || 'exit ' + status.exitCode) }
  }
  if (String(status.stdout).trim() !== '') {
    return await refuse($, REFUSED.recordDirty, 'github: the tracked files have changes: a record is written on a clean checkout of the head.', { repo, pr })
  }
  let self = ''
  try {
    self = String(await $.session.id() ?? '')
  } catch {
    // Without its id the session is known as no pusher.
  }
  // A reviewer agent is told from its session: what the session or another of its agents pushed is not its own work.
  const writer = reviewer === undefined ? self : self + '/' + reviewer
  const selfReview = selfReviewRefusal(kind, gate.head, self !== '' && (await pushersOf($, gate.head)).has(writer) ? new Set([gate.head]) : new Set<string>())
  if (selfReview) return await refuse($, REFUSED.recordSelfReview, selfReview, { repo, pr })
  // The orchestrator's pass does not override another session's failed review at its head: it sets the points aside.
  // Nor does a second reviewer agent's, whoever failed the head: agents of one session share its id, so none lifts a fail.
  if (result === 'pass' && (origin === ACCEPTANCE.plugin || reviewer !== undefined) && passOverFail(gate, await headRecords($, gate), reviewer === undefined ? self : '')) {
    return await refuse($, REFUSED.recordPassOverFail, reviewer === undefined ? passOverFailRefusal(gate.head) : reviewedOnceRefusal(gate.head), { repo, pr })
  }
  if (result === 'not-applicable') {
    const refused = await runtimeRefusal($, repo, pr, gate.head)
    if (refused) return await refuse($, REFUSED.recordRuntime, refused, { repo, pr })
  }
  let written = detail
  if (e2eRun) {
    const outcome = await e2eOutcome($, e2eRun, dir, gate.head, inDir, detail, result)
    if ('deny' in outcome) return await refuse($, REFUSED.recordE2eUnrun, outcome.deny, { repo, pr })
    result = outcome.result
    written = outcome.detail
    stated = outcome.stated === true
  }
  if (stated) {
    written = (STATED + written).slice(0, DETAIL_MAX)
    await observed($, OBSERVED.e2eStated, { repo, pr })
  }
  let session = ''
  try {
    session = String(await $.session.id() ?? '')
  } catch {
    // Written without it.
  }
  const argv = [
    'python3', $.plugin.root + '/engine/record.py', '--repo', repo, '--pr', String(pr), '--head', gate.head,
    '--kind', kind, '--result', result, '--producer', producerSlug(origin), '--detail', written, '--session', session,
  ]
  // The record is checked and its status read first: the status reaches the forge, where the other machine's gate reads it,
  // before the record is written here at the status's instant, and a status the forge refuses writes nothing.
  const checked = await $.process.run([...argv, '--status'], { timeoutMs: 30_000, cwd: CHILD_CWD })
  if (checked.exitCode !== 0) return { result: String(checked.stderr || 'record.py exited ' + checked.exitCode).trim(), isError: true }
  const copy = recordStatusOf(String(checked.stdout))
  if (!copy) return { result: 'github: record.py --status gave no status to post: ' + String(checked.stdout).trim(), isError: true }
  const refused = await postForge($, repo, gate.head, copy.post)
  if (refused) {
    // The result and its detail stay in the answer: an E2E run is not run again only to learn them.
    return {
      result: 'github: the ' + kind + ' record of ' + repo + '#' + pr + ' (' + result + (written ? ': ' + written : '') + ') is not written: the forge refused its status ('
        + refused + '). Record it again once the forge takes it.',
      isError: true,
    }
  }
  const run = await $.process.run([...argv, '--at', copy.at], { timeoutMs: 30_000, cwd: CHILD_CWD })
  if (run.exitCode !== 0) {
    return { result: String(run.stderr || 'record.py exited ' + run.exitCode).trim() + ' (its status is on the forge: the reconciler copies it here)', isError: true }
  }
  // The record may complete readiness: the gate reads it at the head it just checked.
  const { line } = await followGate($, repo, pr, gate, true)
  return { result: String(run.stdout).trim() + (line ? '\n' + line : '') }
}

/*
 * The light CI of a stacked pull request (engine/light_ci.py): `run` checks the checkout is the pull request's
 * head and clean, runs the project's command and writes the tests record of its exit code once its status is on the
 * forge, then the gate follows it; `status` says what the repository's project file holds and the facts of the invitation. The script does
 * every check and every write: this hook names the checkout, the session and the gate's line.
 */
async function lightCi($: Mod, e: ToolInput): Promise<Answer> {
  const verdict = await $.tool.check({ tool: LIGHT_CI_TOOL, input: { action: e['action'], pr: e['pr'], repo: e['repo'], dir: e['dir'] } })
  if (verdict.decision === 'deny') return { deny: verdict.reason || 'refused by a permission rule' }
  const action = String(e['action'] ?? '')
  if (action !== 'run' && action !== 'status') {
    return { deny: 'github: ' + LIGHT_CI_TOOL + ' takes {"action": "run", "pr": <n>} or {"action": "status"}, each with "repo" and "dir" if needed' }
  }
  const dir = e['dir'] === undefined || e['dir'] === null || e['dir'] === '' ? undefined : String(e['dir'])
  if (dir !== undefined && !dir.startsWith('/')) return { deny: 'github: dir is the absolute path of the checkout, got: ' + dir }
  const notDir = dir === undefined ? undefined : await notDirectory($, dir)
  if (notDir) return { deny: 'github: ' + notDir }
  const named = e['repo'] === undefined || e['repo'] === null || e['repo'] === '' ? undefined : String(e['repo'])
  if (named !== undefined && !isRepoName(named)) return { deny: 'github: repo is owner/name, got: ' + named }
  const script = ['python3', $.plugin.root + '/engine/light_ci.py']
  const inDir = dir ? { cwd: dir } : {}
  const repoArgs = named ? ['--repo', named] : []
  if (action === 'status') {
    const run = await $.process.run([...script, 'status', ...repoArgs], { timeoutMs: 120_000, ...inDir })
    if (run.exitCode !== 0) return { result: String(run.stderr || 'light_ci.py exited ' + run.exitCode).trim(), isError: true }
    return { result: String(run.stdout).trim() }
  }
  const pr = Number(String(e['pr'] ?? '').replace('#', ''))
  if (!Number.isInteger(pr) || pr < 1) return { deny: 'github: name the pull request: {"action": "run", "pr": <n>}' }
  let session = ''
  try {
    session = String(await $.session.id() ?? '')
  } catch {
    // Run without it.
  }
  const run = await $.process.run([...script, 'run', '--pr', String(pr), '--session', session, '--budget', String(LIGHT_CI_BUDGET_S), ...repoArgs],
    { timeoutMs: LIGHT_CI_TIMEOUT_MS, ...inDir })
  if (run.exitCode !== 0) return { result: String(run.stderr || 'light_ci.py exited ' + run.exitCode).trim(), isError: true }
  const repo = await targetRepo($, { repo: named, args: {} }, dir).catch(() => undefined)
  // The record may complete readiness, or break it: the gate reads the pull request again.
  const { line } = repo ? await followGate($, repo, pr, undefined, true) : { line: undefined }
  return { result: String(run.stdout).trim() + (line ? '\n' + line : '') }
}

// At most once a day, the head directories whose newest record is older than
// PRUNE_DAYS go, their pull request merged or moved on long ago, and the fingerprints kept as long.
async function pruneRecords($: Mod): Promise<void> {
  const root = await recordsRoot($)
  if (!root || !(await $.fs.exists(root))) return
  const stamp = root + '/.pruned'
  try {
    const last = await $.fs.stat(stamp)
    if (Date.now() - Number(last.mtimeMs) < PRUNE_EVERY_MS) return
  } catch {
    // Never pruned.
  }
  const cut = Date.now() - PRUNE_DAYS * 24 * 3600 * 1000
  const dirs = async (path: string): Promise<string[]> =>
    (await $.fs.list(path)).filter((x) => x?.kind === 'dir').map((x) => path + '/' + x.name)
  const stale: string[] = []
  for (const owner of await dirs(root)) {
    for (const name of await dirs(owner)) {
      for (const head of await dirs(name)) {
        let newest = Number((await $.fs.stat(head)).mtimeMs)
        for (const file of await $.fs.list(head)) {
          newest = Math.max(newest, Number((await $.fs.stat(head + '/' + file.name)).mtimeMs))
        }
        if (newest < cut) stale.push(head)
      }
    }
  }
  // The fingerprints kept for the heads, by the same cut-off.
  const data = await dataDir($)
  if (data) {
    for (const file of await $.fs.list(data).catch(() => [])) {
      const name = String(file?.name ?? '')
      if (!name.startsWith(FINGERPRINT_PREFIX) || !name.endsWith('.json')) continue
      if (Number((await $.fs.stat(data + '/' + name)).mtimeMs) < cut) stale.push(data + '/' + name)
    }
  }
  // The pushed heads, by the same cut-off.
  const config = await configDir($)
  if (config) {
    const pushed = config + '/' + PUSHED_DIR
    for (const file of await $.fs.list(pushed).catch(() => [])) {
      const name = String(file?.name ?? '')
      if (SHA.test(name) && Number((await $.fs.stat(pushed + '/' + name)).mtimeMs) < cut) stale.push(pushed + '/' + name)
    }
  }
  if (stale.length > 0) await $.process.run(['rm', '-rf', '--', ...stale], { timeoutMs: 60_000, cwd: CHILD_CWD })
  await $.fs.write(stamp, new Date().toISOString() + '\n')
}

// The gh tool's call, as its hook answers it.
async function ghTool($: Mod, input: Events['tool.call']) {
  const raw = ghRequest(input)
  if (typeof raw === 'string') return { result: raw, isError: true }
  if (MOD_COMMANDS.has(raw.command)) {
    try {
      if (raw.command === 'auto-merge-set') return await setAutoMerge($, raw)
      if (raw.command === 'auto-deploy-set') return await setAutoDeploy($, raw)
      const verdict = await $.tool.check({ tool: TOOL, input: { command: raw.command, args: raw.args, repo: raw.repo } })
      if (verdict.decision === 'deny') return { deny: verdict.reason || 'refused by a permission rule' }
      if (raw.command === 'pr-plan') return await showPlan($, raw)
      return { result: raw.command === 'auto-deploy-list' ? await listAutoDeploy($) : await listAutoMerge($) }
    } catch (err: unknown) {
      return { result: reasonOf(err), isError: true }
    }
  }
  const e: GhCall = { ...raw, args: withHouseDefaults(raw.command, raw.args ?? {}) }
  // The head the caller pinned, as the call gave it: the gate completes a prefix of it in the arguments.
  const pinned = typeof e.args['sha'] === 'string' ? e.args['sha'] : undefined
  const offFlow = await mainHeadTool($, e)
  if (offFlow) return await refuse($, REFUSED.mainHead, offFlow, await refusedAt($, e, e.args['pr']))
  const act = toolAct(e.command, e.args)
  const ready = act ? toolReady($, e, act) : undefined
  const label = ready ? undefined : readyLabelCall($, e)
  const refused = await permit($, e, ready?.beforeAsk ?? label?.check, ready?.ciUndraft)
  if (refused) return label?.answer(refused) ?? { deny: refused }
  try {
    // The line of a gate read (the Actions runs it could not read) is shown after afterRead,
    // which parses the output: no added text may reach parseGate.
    // A merge asks the engine for the stack its pull request is in first: in a stack of several it merges nothing and answers the plan.
    // The whole stack, from its bottom, lands only when the caller named `stack`. Else the plan, read above the pull
    // request only, names what is open on its head, and the pull request merges alone.
    const asked = act?.kind === 'merge' ? { ...e.args, stack: true, ...(e.args['stack'] === true ? {} : { 'stack-above': true }) } : e.args
    let ran = await runGhRaw($, e.command, asked, e.repo)
    // A bare pr-readiness reads the state the engine printed, then what the gate misses: no label written.
    if (e.command === 'pr-readiness' && readsOnly(e.command, e.args)) return { result: await bareReadiness($, e, ran.out.trim()) }
    let plan = act?.kind === 'merge' ? parseStackPlan(ran.out) : undefined
    if (act?.kind === 'merge' && !plan && holdsStack(ran.out)) return { result: 'github: the engine answered a stack this module cannot read, and merged nothing: ' + ran.out.trim().slice(0, 300), isError: true }
    // Read before the merge: GitHub retargets those pull requests when it deletes the head merged.
    let left = ''
    if (plan && e.args['stack'] !== true) {
      const repo = (await targetRepo($, e).catch(() => undefined)) ?? e.repo ?? 'the origin repository'
      left = withNote(stackLeftLine(repo, plan), ran.err)
      ran = await runGhRaw($, e.command, e.args, e.repo)
      plan = undefined
    }
    if (plan) {
      const landed = await mergeStack($, e, plan, ran.err, pinned)
      if (watch) {
        dirty = true
        void refreshIfDue($, false)
      }
      return landed
    }
    let result = (readsOnly(e.command, e.args) ? ran.out : withNote(ran.out, ran.err)) || '(no output)'
    if (left) result = withNote(result, left)
    if (ready) await ready.ran()
    result = await afterRead($, e, result)
    // The folder this module runs from: a tool's description keeps the one it was listed with, a reload or not.
    if (e.command === 'auth-check') result = withNote(result, 'module: ' + $.plugin.root)
    if (GATE_READS.has(e.command)) result = withNote(result, ran.err)
    // A write changes what the open pane shows: its rows are stale, read again at once when the
    // pane is shown, else when it shows again. Unawaited.
    if (watch && !readsOnly(e.command, e.args)) {
      dirty = true
      void refreshIfDue($, false)
    }
    return { result }
  } catch (err: unknown) {
    return { result: reasonOf(err), isError: true }
  }
}

export function register(on: On<Mod>): void {
  on('session.start', async ($, e, next) => {
    const root = $.plugin.root
    await $.tool.register({
      name: 'gh',
      // Listed with its schema from the start: behind ToolSearch the model
      // would reach for Bash and curl before it found this tool.
      isDeferred: false,
      description:
        'GitHub API: pull requests, review threads, comments, reviews, labels, '
        + 'issues, search, image uploads, CI cost. Before a subcommand, Read its section of '
        + root + '/engine/REFERENCE.md, not the whole file. Before authoring any '
        + 'PR title, body, comment, review or commit message, Read its rules in ' + root + '/engine/writing/: '
        + 'commits.md (commit), pull-requests.md (PR title or body, with security-updates.md for advisories), '
        + 'comments.md (comment, review, reply), each with references.md. Pass positionals by their documented name '
        + '(pr-checks: {"pr": 12}); other keys become --flags; text bodies go in "body", or a file path in "body-file".',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', enum: COMMANDS },
          args: {
            type: 'object',
            description: 'subcommand arguments: positionals by name, flags as keys',
          },
          repo: { type: 'string', description: 'owner/name, overriding origin' },
        },
        required: ['command'],
      },
    })
    // Apart from the gh tool: a failure here leaves it and the commands registered.
    try {
      await $.tool.register({
        name: 'record',
        isDeferred: false,
        description:
          'Record a pull request\'s E2E at its head, from a clean checkout of it: pass or fail computed from "ran" (a command line this session ran there in Bash), or stated with none, or a "ran" not seen, '
          + 'not-applicable with its reason when no file holds runtime (docs, tests, CI, prompts), or waived on the operator\'s quoted, dated words. '
          + '{repo, exempt, paths?, labels?, until?, review?, question?, except_file?} exempts a repository\'s pull requests for good, or until the instant given '
          + '(false revokes) and quotes the operator\'s dated words in detail. See '
          + root + '/engine/REFERENCE.md « Records ».',
        inputSchema: {
          type: 'object',
          properties: {
            pr: { type: 'integer', description: 'the pull request number' },
            repo: { type: 'string', description: 'owner/name, overriding origin' },
            result: { type: 'string', enum: ['pass', 'fail', 'waived', 'not-applicable', ACCEPTANCE.result] },
            detail: { type: 'string', description: 'the reason, the operator\'s words, or a note added after the run' },
            ran: { type: 'string', description: 'E2E: the command line this session ran in Bash in that checkout since its head was checked out; its outcome gives pass or fail' },
            kind: { type: 'string', enum: KINDS.filter((kind) => kind !== SCRIPTED.kind), description: 'default: the kind this caller writes' },
            exempt: { type: 'boolean', description: 'exempt the repository (true) or revoke it (false), in place of pr and result' },
            paths: { type: 'array', items: { type: 'string' }, description: 'exempt only pull requests whose files all match these globs' },
            labels: { type: 'array', items: { type: 'string' }, description: 'exempt only pull requests carrying one of these labels' },
            until: { type: 'string', description: 'the exemption ends at this instant, ISO UTC to the second (2026-11-15T22:00:00Z)' },
            review: { type: 'boolean', description: 'true: the lane with no review, a file apart; where every rule given holds, green CI is enough' },
            question: { type: 'string', description: 'with review: the id of the question asked with ask that he answered himself' },
            except_file: { type: 'string', description: 'with review: a repository file of globs, read on the base branch, whose files keep their review' },
            plan: {
              type: 'object',
              description: 'the check plan, from ' + PLAN_WRITER.tool + ' only: each "<need>" or "<need>: <reason>"; one left out needs the first; a required review "required: max <n>", its rounds from 1 to ' + REVIEW_ROUNDS.cap,
              // The needs each check may be given are core's readiness contract's alone.
              properties: Object.fromEntries(
                Object.entries(PLAN_NEEDS).map(([check, needs]) => [check, { type: 'string', description: needs.join(', ') }]),
              ),
            },
            dir: { type: 'string', description: 'absolute path of that checkout (default: the session\'s directory)' },
            companions: {
              type: 'array',
              description: 'the pull requests of other repositories that carry the same change: the same result is recorded on each, from its own clean checkout at its head',
              items: { type: 'object', properties: { repo: { type: 'string' }, pr: { type: 'integer' }, dir: { type: 'string' } }, required: ['repo', 'pr', 'dir'] },
            },
          },
          required: [],
        },
      })
    } catch (err: unknown) {
      note($, 'github: the record tool could not be registered: ' + reasonOf(err))
    }
    try {
      await $.tool.register({
        name: 'light_ci',
        isDeferred: false,
        description:
          'Light CI of a stacked pull request (its base another open pull request\'s head): "run" {pr}, from a clean checkout '
          + 'of its head, runs the repository\'s command and records its tests at the head for the Ready gate; "status" '
          + 'says what the repository\'s light CI file holds. See ' + root + '/engine/REFERENCE.md « Light CI ».',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['run', 'status'] },
            pr: { type: 'integer', description: 'run: the pull request number' },
            repo: { type: 'string', description: 'owner/name, overriding origin' },
            dir: { type: 'string', description: 'absolute path of the checkout (default: the session\'s directory)' },
          },
          required: ['action'],
        },
      })
    } catch (err: unknown) {
      note($, 'github: the light CI tool could not be registered: ' + reasonOf(err))
    }
    try {
      await pruneRecords($)
    } catch (err: unknown) {
      note($, 'github: the old records could not be pruned: ' + reasonOf(err))
    }
    try {
      await startReconciler($)
    } catch (err: unknown) {
      note($, 'github: the reconciler could not start: ' + reasonOf(err))
    }
    ownedCommands.clear()
    // Commands last: a taken name throws and would skip the rest of the hook.
    for (const spec of [
      { name: 'checks', description: 'CI status of a PR (default: the current branch\'s)', argumentHint: '[pr]' },
      { name: 'threads', description: 'Open review threads of a PR (default: the current branch\'s)', argumentHint: '[pr]' },
      { name: 'prs', description: 'Open the PR pane' },
    ]) {
      try {
        await $.command.register(spec)
        ownedCommands.add(spec.name)
      } catch {
        // Name already taken by another plugin; skip it.
      }
    }
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const line = String(e['command'])
    try {
      // The deploy list is refused any touch.
      if (await touchesList($, line, AUTO_DEPLOY_FILE)) return await refuse($, REFUSED.autoDeployList, AUTO_DEPLOY_REFUSAL, await refusedAt($))
    } catch {
      // A line the reader cannot read: the ready guard below reads it again and refuses it.
    }
    const undeployed = await bashDeployRefusal($, line)
    if (undeployed) return await refuse($, REFUSED.deploy, undeployed.text, { repo: undeployed.repo })
    const after: Array<(result: unknown) => Promise<void>> = []
    let current: Act | undefined
    try {
      for (const act of bashActs(line)) {
        current = act
        const offFlow = await ownCall($, () => mainHeadBash($, act, bashCheckout(line)), (why) => why)
        if (offFlow) return await refuse($, REFUSED.mainHead, offFlow, await bashRefused($, line, act))
        const refused = await ownCall($, () => bashReady($, act, after), (why) => why)
        if (refused) return await refuse($, REFUSED.ready, refused, await bashRefused($, line, act))
      }
    } catch (err) {
      // The ready guard failed on its own: its readiness reads as unverified, never as a pass.
      return await refuse($, REFUSED.ready, guardThrew(current, err), await bashRefused($, line, current))
    }
    const started = Date.now()
    const paced = pacedRunWatch(line)
    const result = await next(paced === line ? e : { ...e, command: paced })
    // Observed for an E2E record. A run gone to the background is kept as not ended; a refused background call ran nothing.
    const ended = e['run_in_background'] !== true && !inBackground(result)
    if (ended || !failed(result)) await noteRun($, line, started, result, ended)
    if (!failed(result)) {
      for (const then of after) {
        try {
          await then(result)
        } catch (err: unknown) {
          note($, 'github: the label could not be set after the command: ' + reasonOf(err))
        }
      }
      await followPushes($, line)
      await notePushedHead($, line, e.agentId)
    }
    return result
  }).catch(async ($, e, next) => {
    const line = String(e['command'] ?? '')
    const refusal = bashNetRefusal(line)
    return refusal === null ? next(e) : await refuse($, REFUSED.net, refusal, await bashRefused($, line, netAct(line)))
  })

  // The auto-merge and deploy lists are written by their tools only; a write to the exemptions is observed.
  for (const tool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']) {
    on('tool.call', { tool }, async ($, e, next) => {
      const path = normalise(String(e['file_path'] ?? e['notebook_path'] ?? ''), String(await $.session.cwd()))
      const data = await dataDir($)
      if ((data && path === normalise(data + '/' + AUTO_MERGE_FILE)) || AUTO_MERGE_PATH.test(path)) {
        return await refuse($, REFUSED.autoMergeList, AUTO_MERGE_REFUSAL, await refusedAt($))
      }
      if ((data && path === normalise(data + '/' + AUTO_DEPLOY_FILE)) || AUTO_DEPLOY_PATH.test(path)) {
        return await refuse($, REFUSED.autoDeployList, AUTO_DEPLOY_REFUSAL, await refusedAt($))
      }
      if ((data && [EXEMPT_DIR, LANE_DIR, PLAN_DIR].some((dir) => path.startsWith(normalise(data + '/' + dir) + '/'))) || ANY_EXEMPT_PATH.test(path)) {
        await observed($, OBSERVED.exemption, await refusedAt($))
      }
      return next(e)
    }).catch(async ($, e, next) => {
      const refusal = writeNetRefusal(String(e['file_path'] ?? e['notebook_path'] ?? ''))
      return refusal === null ? next(e) : await refuse($, REFUSED.net, refusal, await refusedAt($))
    })
  }

  // A skill the repositories declare as a deploy runs only where the list grants it.
  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    const refused = await skillDeployRefusal($, String(e['skill'] ?? ''))
    return refused ? await refuse($, REFUSED.deploy, refused.text, { repo: refused.repo }) : next(e)
  }).catch(async (_$, e, next) => next(e))

  on('tool.call', { tool: RECORD_TOOL }, async ($, e, next) => {
    try {
      return await ownCall($, () => recordWithCompanions($, e, String(next?.origin?.plugin ?? 'engine')))
    } catch (err: unknown) {
      return { result: reasonOf(err), isError: true }
    }
  }).catch(async () => ({ deny: 'github mod error: the record hook itself failed' }))

  on('tool.call', { tool: LIGHT_CI_TOOL }, async ($, e) => {
    try {
      return await ownCall($, () => lightCi($, e))
    } catch (err: unknown) {
      return { result: reasonOf(err), isError: true }
    }
  }).catch(async () => ({ deny: 'github mod error: the light CI hook itself failed' }))

  on('tool.call', { tool: TOOL }, ($, input) => ownCall($, () => ghTool($, input))).catch(async () => ({ deny: 'github mod error: the hook itself failed' }))

  on('command.run', { command: 'checks' }, async ($, e, next) => {
    if (!ownedCommands.has('checks')) return next(e)
    try {
      return { text: await ownCall($, () => prText($, e.args, 'pr-checks', 'checks-status', checksLine), () => undefined) }
    } catch (err: unknown) {
      return { text: reasonOf(err) }
    }
  }).catch(async () => ({ text: 'github mod: /checks failed; the mod itself errored' }))

  on('command.run', { command: 'threads' }, async ($, e, next) => {
    if (!ownedCommands.has('threads')) return next(e)
    try {
      return { text: await ownCall($, () => prText($, e.args, 'pr-threads', 'thread-summary'), () => undefined) }
    } catch (err: unknown) {
      return { text: reasonOf(err) }
    }
  }).catch(async () => ({ text: 'github mod: /threads failed; the mod itself errored' }))

  on('command.run', { command: 'prs' }, async ($, e, next) => {
    if (!ownedCommands.has('prs')) return next(e)
    try {
      // Stamped before the read, as refresh does: a write during it stays dirty.
      readAt = await nowMs($)
      dirty = false
      const rows = await collectRows($)
      await update($, pane, (p) => ({ ...p, rows, error: null }))
      await $.ui.open({ id: PANE_ID, title: 'PRs', closeOnEscape: true })
      startWatch($)
      return {}
    } catch (err: unknown) {
      return { text: reasonOf(err) }
    }
  }).catch(async () => ({ text: 'github mod: /prs failed; the mod itself errored' }))

  // The markdown commands answered here without a model turn. A failure falls
  // back to the markdown, which runs the same script through the model.
  // /github:protect [apply] [ci]: the default branch's force-push and deletion protection, read on
  // the forge, and put in place on the operator's « apply »; « ci » adds the CI check readiness requires.
  on('command.run', { command: 'github:protect' }, async ($, e) => {
    const words = String(e.args ?? '')
    const command = /\bapply\b/.test(words) ? 'protect-apply' : 'protect-check'
    const args = /\bci\b/.test(words) ? { 'require-ci': true } : {}
    try {
      return { text: (await runGh($, command, args, await targetRepo($, { repo: undefined, args: {} }))).trim() }
    } catch (err: unknown) {
      return { text: 'github: ' + command + ' failed: ' + reasonOf(err).trim() }
    }
  }).catch(async ($, e, next) => next(e))

  on('command.run', { command: 'github:install' }, async ($) => ({ text: await diagnose($) }))
    .catch(async (_$, e, next) => next(e))
  on('command.run', { command: 'github:doctor' }, async ($) => ({ text: await diagnose($, true) }))
    .catch(async (_$, e, next) => next(e))

  on('ui.close', async (_$, e, next) => {
    if (e.id === PANE_ID) stopWatch()
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) return next(e)
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const width = e.props?.bodyColumns ?? 80
    // Drawn means shown: a pane whose rows are due is read again, and redrawn when the read ends.
    if (watch) void refreshIfDue($, false, true)
    const state = await read($, pane)
    const rows = state.rows.length === 0
      ? [Text({ key: 'empty', children: [state.refreshing ? 'Loading…' : 'No open PRs'] })]
      : state.rows.map((r) => {
          const suffix = (r.draft ? ' ○ draft' : '') + (r.comments ? ' 💬' + r.comments : '')
          return Box({
            key: 'pr-' + r.number,
            flexDirection: 'row',
            columnGap: 1,
            children: [
              Link({ key: 'link-' + r.number, href: r.url, label: '#' + r.number }),
              // The title takes the room the number and the label leave, so the
              // label always shows; only the label is coloured.
              Box({
                key: 'room-' + r.number,
                flexGrow: 1,
                flexShrink: 1,
                children: [
                  Text({
                    wrap: 'truncate-end',
                    children: [clip(r.title, width - LABEL_COLUMN - 10 - suffix.length) + suffix],
                  }),
                ],
              }),
              Box({
                key: 'label-' + r.number,
                width: LABEL_COLUMN,
                flexShrink: 0,
                children: [Text({ color: ciColor(r.ci), children: ['CI:' + r.ci] })],
              }),
            ],
          })
        })
    return Box({
      key: 'prs',
      flexDirection: 'column',
      children: [
        ...rows,
        ...(state.error ? [Text({ key: 'error', color: 'error', children: [state.error] })] : []),
        Button({
          key: 'refresh',
          label: state.refreshing ? 'Refreshing…' : 'Refresh',
          onPress: () => {
            startWatch($)
            return refresh($)
          },
        }),
      ],
    })
  }).catch(async (_$, e, next) => next(e))
}
