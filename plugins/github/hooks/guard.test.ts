// The ready guard, the auto-merge split, the label following the head, the
// records guard and the record tool, through the module as the session runs
// it: the tool's calls, Bash, Write, and the engine stubbed per scenario.
import { expect, mock as hostMock, test } from 'claude-code/testing'
import type { Engine, NounEvents, Reply, TestOn } from 'claude-code/testing'
import { STDIN_REFUSAL } from './ready.js'
import { bashNetRefusal, DATA_UNDER_HOME, writeNetRefusal } from './register.ts'
import { FOREIGN_CEILING_MS, FOREIGN_WAIT_MS } from './reconcile.ts'
import { parseLearningEvent } from '../core/learning.ts'
// The tests that set the clock themselves, by their event registry: the other worlds get a clock, and their Not Ready is this machine's.
const clocked = new WeakSet<object>()
const mock = { ...hostMock, clock: (on: TestOn, options?: { readonly now?: number }) => (clocked.add(on), hostMock.clock(on, options)) }
// The choices a consent question offered, which an old consent file still holds.
const CONSENT_GRANT = 'Accorder'
import { dialogOf, fieldsOf } from '../core/host.ts'

const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/\/$/, '')
const HEAD = '0123456789abcdef0123456789abcdef01234567'
const MOVED = 'fedcba9876543210fedcba9876543210fedcba98'
const RECORDS = '/cfg/pr-records'
const HEAD_DIR = RECORDS + '/acme/thing/' + HEAD
// The E2E command a pass or a fail rests on: the world runs it with exit 0.
const AUTO_MERGE = '/data/auto-merge.json'
const AUTO_DEPLOY = '/data/auto-deploy.json'
const EXEMPTION = '/data/e2e-exempt/acme/thing.json'
// The repository's lane with no review, a file of its own beside its E2E exemption.
const LANE_FILE = '/data/review-exempt/acme/thing.json'
const PLAN = '/data/check-plans/acme/thing/12.json'

let sessions = 0

type World = {
  // pr-gate's answer: an object, raw text, or a failing exit with this stderr.
  gate?: unknown
  gateFails?: string
  // The line pr-gate and pr-checks print on stderr while they succeed (the Actions runs unread).
  readStderr?: string
  labels?: string[]
  ci?: Record<string, unknown>
  // The records at the head, by file name; omitted: the four pass.
  records?: Record<string, string>
  // pr-get's pull requests, by branch ('' for the current one).
  pulls?: Record<string, unknown[]>
  autoMerge?: string[]
  // pr-gate's mergeability of the head against its base, carried into the gate answer when given.
  mergeable?: boolean | null
  mergeable_state?: string
  // The deploy list file, as written (an object) or as raw text.
  deployList?: unknown
  // git's answers, by its argv after git.
  git?: Record<string, { exitCode: number; stdout: string; stderr?: string }>
  // git's answers in another directory than the session's, by that directory, then by argv after git.
  gitIn?: Record<string, Record<string, { exitCode: number; stdout: string }>>
  verdict?: { decision: string; rule?: unknown; reason?: string }
  // The verdict of a call of the tool by its command, ahead of `verdict`.
  verdictOf?: Record<string, { decision: string; rule?: unknown; reason?: string }>
  answer?: string
  // What the Bash tool answers.
  bashResult?: unknown
  // The Bash tool, or the read of the session's directory, fails with this text: each read when it is called.
  bashThrows?: string
  cwdThrows?: string
  // What record.py answers when it fails: its exit code and stderr.
  recordFails?: { exitCode: number; stderr: string }
  // What record.py answers when it writes, its status read and posted first: its exit code and stderr.
  recordWriteFails?: { exitCode: number; stderr: string }
  // What record.py --status prints in place of the status of the record.
  recordStatus?: string
  // The files and directories $.fs sees beside the records, by path.
  tree?: Record<string, { kind: 'file' | 'dir'; mtimeMs: number; text?: string }>
  // The move that puts a new auto-merge.json in place fails with this stderr.
  mvFails?: string
  // pr-readiness fails with this stderr.
  readinessFails?: string
  // Whether the pull request is a draft; omitted, it is not: the gate puts no Ready on a draft.
  draft?: boolean
  // The heads pr-gate answers, one per read, the last one repeated.
  heads?: string[]
  // The head's records directory is there but cannot be listed, with this error.
  listFails?: string
  // A stat that fails with this text, whatever the path.
  statFails?: string
  // Every write of the journal fails with this text.
  journalFails?: string
  // The branch whose pull request (#12) pr-get answers with its labels as they stand.
  branch?: string
  // Every git run fails in the host itself, with this error.
  gitThrows?: string
  // pr-files' answer: the pull request's files, or a failing exit with this stderr.
  files?: Array<Record<string, unknown>>
  filesFails?: string
  // The repository's E2E exemption file, as written (an object) or as raw text.
  exemption?: unknown
  // The repository's lane with no review, as its own file holds it.
  lane?: unknown
  // The pull request's title and base branch as pr-gate answers them; omitted, it says neither (a stacked one is on feat-a).
  title?: string
  base?: string
  // file-at-ref's answer: the file's text, or null for a failing exit.
  fileAtRef?: string | null
  // The pull request's check plan file, as written.
  plan?: unknown
  // The pull request's Not Ready was written by this machine, as the machine's sighting of its label keeps it.
  ownLabel?: boolean
  // pr-create's answer, as the engine prints it.
  created?: string
  // With forgeStatuses: the listed row is of another head, the listing names no account, or it fails with this stderr.
  forgeHead?: string
  forgeNoViewer?: boolean
  panelFails?: string
  // pr-panel --reconcile's answer: the forge's statuses at the head, by the account that reads; omitted, it answers nothing readable.
  forgeStatuses?: Array<{ context: string; state: string; description: string; creator: string }>
  // No clock is answered: the module cannot read the time.
  noClock?: boolean
  // What pr-fingerprint answers, by head, over two commits; a head absent fails with this error, or a merge's.
  fingerprints?: Record<string, string>
  fingerprintFails?: string
  // The heads holding a merge of the base, and the diff of the pull request by head, answered to `merges`.
  merged?: string[]
  diffs?: Record<string, string>
  // The pull request's commit count pr-gate answers; omitted, none.
  commits?: number
  // A head directory that is there but cannot be listed.
  unlistable?: string
  // Whether pr-gate reads the pull request stacked (on feat-a); omitted, it says nothing of it.
  stacked?: boolean
  // What pr-gate says of the author being the account that reads; omitted, it is; null, the engine could not read it.
  mine?: boolean | null
  // What light_ci.py answers; with a result, it writes a tests record of that result at the head, by light-ci.
  lightCi?: { exitCode: number; stdout: string; stderr: string; result?: string }
  // What engine/forge_status.py answers on stderr when it fails; omitted, it posts.
  forgeFails?: string
  // The default branch api-get reads of a repository; omitted, api-get answers as any other call.
  defaultBranch?: string
  // The names of the repository's labels, none when omitted; null: they cannot be read.
  repoLabels?: string[] | null
}

// A command the session ran: its argv, and for the engine the request it read on stdin.
type GuardRun = { readonly argv: readonly string[]; readonly command?: string | undefined; readonly repo?: unknown; readonly args?: Readonly<Record<string, unknown>> | undefined }

function runOf(e: NounEvents['process.run']): GuardRun {
  const request = fieldsOf(JSON.parse(e.init?.stdin ?? '{}')) ?? {}
  const command = request['command']
  return { argv: e.argv, command: typeof command === 'string' ? command : undefined, repo: request['repo'], args: fieldsOf(request['args']) }
}

type Seen = {
  pull?: Pull
  runs: GuardRun[]; asked: string[]; logs: string[]; writes: Array<{ path: string; text: string }>; bash: string[]; skills: string[]
  // The files of the plugin's data directory, by path.
  files: Record<string, string>
  // The context each prompt entered with.
  contexts: string[][]
  // The paths $.fs read, in order.
  reads: string[]
  // The input of each permission check the tools asked.
  checks: unknown[]
  // The code of each refusal event the module journaled: one per guard it observed and let the call through.
  journal: string[]
  // The text of each of those events.
  events: string[]
}

const JOURNAL = '/cfg/github/journal/'

function record(kind: string, result: string, at = '2026-11-01T10:00:00Z', over: Record<string, unknown> = {}): [string, string] {
  const name = kind + '.' + at.replace(/[-:]/g, '') + '.p-' + kind + '.json'
  const body = { v: 1, repo: 'acme/thing', pr: 12, head: HEAD, kind, result, producer: 'p-' + kind, detail: '', session: '', at, ...over }
  return [name, JSON.stringify(body)]
}

const FOUR = Object.fromEntries([record('review', 'pass'), record('norms', 'pass'), record('e2e', 'pass')])

// The pull request's state as the engine leaves it: its labels and its draft move with pr-readiness and pr-draft.
type Pull = { labels: string[]; draft: boolean; reads: number }

function gateOf(w: World, pull?: Pull) {
  const heads = w.heads ?? [HEAD]
  const head = pull ? heads[Math.min(pull.reads++, heads.length - 1)] : HEAD
  return w.gate ?? {
    repo: 'acme/thing', pr: 12, state: 'open', draft: pull?.draft ?? w.draft ?? false, head, labels: pull?.labels ?? w.labels ?? ['Not Ready'],
    ...(w.commits === undefined ? {} : { commits: w.commits }),
    ...(w.title === undefined ? {} : { title: w.title }),
    ...(w.base === undefined ? {} : { base: w.base }),
    ...(w.stacked === undefined ? {} : { stacked: w.stacked, base: 'feat-a' }),
    ...(w.mergeable === undefined ? {} : { mergeable: w.mergeable }),
    ...(w.mergeable_state === undefined ? {} : { mergeable_state: w.mergeable_state }),
    ci: { result: 'SUCCESS', failed: [], running: 0, skipped: [], total: 1, ...(w.ci ?? {}) },
    ...(w.mine === null ? {} : { mine: w.mine ?? true }),
  }
}

async function world($: Engine, on: TestOn, w: World = {}): Promise<Seen> {
  const seen: Seen = { runs: [], asked: [], logs: [], writes: [], bash: [], skills: [], files: {}, contexts: [], reads: [], checks: [], journal: [], events: [] }
  if (w.autoMerge !== undefined) seen.files[AUTO_MERGE] = JSON.stringify({ repositories: w.autoMerge })
  if (w.deployList !== undefined) seen.files[AUTO_DEPLOY] = typeof w.deployList === 'string' ? w.deployList : JSON.stringify(w.deployList)
  if (w.plan !== undefined) seen.files[PLAN] = JSON.stringify(w.plan)
  if (w.ownLabel) seen.files['/data/label-seen/acme/thing/12.json'] = JSON.stringify({ v: 1, head: HEAD, label: 'not-ready', own: true, since: 0 })
  if (w.exemption !== undefined) seen.files[EXEMPTION] = typeof w.exemption === 'string' ? w.exemption : JSON.stringify(w.exemption)
  if (w.lane !== undefined) seen.files[LANE_FILE] = JSON.stringify(w.lane)
  // A test that sets no clock reads the label of its pull request as this machine's own, unless the world says it is not.
  const own = w.ownLabel ?? (!clocked.has(on) && !w.noClock)
  // Such a world keeps the machine's sightings out of what its test reads of the files, the writes and the runs.
  const defaulted = !clocked.has(on)
  if (defaulted && !w.noClock) hostMock.clock(on, { now: RECEIVED })
  const hidden: Record<string, string> = {}
  const quiet = (path: unknown): boolean => defaulted && String(path).includes('/label-seen/')
  const filesOf = (path: unknown): Record<string, string> => (quiet(path) ? hidden : seen.files)
  const session = 'guard-session-' + ++sessions
  const records: Record<string, string> = { ...(w.records ?? FOUR) }
  const pull: Pull = { labels: [...(w.labels ?? ['Not Ready'])], draft: w.draft ?? false, reads: 0 }
  seen.pull = pull
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/cfg', CLAUDE_PLUGIN_DATA: '/data', HOME: '/home/x' }
  const tree = w.tree ?? {}
  on('session.start', () => ({ cwd: '/work' }))
  on('session.id', () => ({ value: session }))
  on('session.cwd', () => (w.cwdThrows ? { deny: w.cwdThrows } : { value: '/work' }))
  on('tool.register', () => ({ value: undefined }))
  on('command.register', () => ({ value: undefined }))
  on('tool.check', (_$, e) => {
    seen.checks.push(e.input)
    if (e.tool === 'AskUserQuestion' || e.tool === 'Read') return { decision: 'allow' }
    const command = String(fieldsOf(e.input)?.['command'] ?? '')
    return w.verdictOf?.[command] ?? w.verdict ?? { decision: 'allow' }
  })
  on('tool.call', { tool: 'Read' }, (_$, e) =>
    ({ result: { type: 'text', file: { filePath: e['file_path'], content: '', numLines: 222, startLine: 1, totalLines: 222 } } }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_$, e) => {
    const question = dialogOf(e).question
    seen.asked.push(question)
    return { result: { questions: e['questions'], answers: { [question]: w.answer ?? 'Allow' } } }
  })
  on('tool.call', { tool: 'Bash' }, (_$, e) => {
    if (w.bashThrows) throw new Error(w.bashThrows)
    seen.bash.push(String(e['command']))
    return w.bashResult ?? { result: { stdout: '', stderr: '', interrupted: false } }
  })
  on('tool.call', { tool: 'Skill' }, (_$, e) => {
    seen.skills.push(String(e['skill']))
    return { result: { success: true, commandName: e['skill'] } }
  })
  for (const tool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']) on('tool.call', { tool }, () => ({ result: 'written' }))
  on('env.get', (_$, e) => ({ value: env[e.name] }))
  on('prompt.submit', (_$, e) => {
    seen.contexts.push([...(e.context ?? [])])
    return { text: e.text }
  })
  on('ui.log', (_$, e) => {
    seen.logs.push(e.text)
    return { value: undefined }
  })
  on('fs.exists', (_$, e) => ({ value: e.path in tree || e.path in seen.files || (!!w.listFails && e.path === HEAD_DIR) }))
  on('fs.stat', (_$, e) => w.statFails ? { deny: w.statFails }
    : e.path in tree ? { value: { kind: tree[e.path]?.kind, size: 0, mtimeMs: tree[e.path]?.mtimeMs, isLink: false } } : { deny: 'ENOENT ' + e.path })
  on('fs.list', (_$, e) => {
    if (e.path === HEAD_DIR && w.listFails) return { deny: w.listFails }
    if (e.path === w.unlistable) return { deny: 'EACCES ' + e.path }
    if (e.path === HEAD_DIR) {
      return { value: Object.keys(records).map((name) => ({ name, kind: 'file', size: 1, isLink: false })) }
    }
    const below = Object.keys(tree).filter((p) => p.startsWith(e.path + '/') && !p.slice(e.path.length + 1).includes('/'))
    if (e.path in tree) return { value: below.map((p) => ({ name: p.slice(e.path.length + 1), kind: tree[p]?.kind, size: 0, isLink: false })) }
    return { deny: 'ENOENT ' + e.path }
  })
  on('fs.read', (_$, e) => {
    seen.reads.push(e.path)
    if (e.path in filesOf(e.path)) return { value: filesOf(e.path)[e.path] }
    if (own && e.path === '/data/label-seen/acme/thing/12.json') return { value: JSON.stringify({ v: 1, head: HEAD, label: 'not-ready', own: true, since: 0 }) }
    if (tree[e.path]?.text !== undefined) return { value: tree[e.path]?.text }
    if (e.path.startsWith(HEAD_DIR + '/')) {
      const name = e.path.slice(HEAD_DIR.length + 1)
      if (name in records) return { value: records[name] }
    }
    return { deny: 'ENOENT ' + e.path }
  })
  on('fs.write', (_$, e) => {
    if (e.path.startsWith(JOURNAL)) {
      if (w.journalFails) return { deny: w.journalFails }
      seen.journal.push(String(fieldsOf(fieldsOf(JSON.parse(e.text))?.['source'])?.['code']))
      seen.events.push(e.text)
      return { value: undefined }
    }
    if (quiet(e.path)) {
      hidden[e.path] = e.text
      return { value: undefined }
    }
    seen.writes.push({ path: e.path, text: e.text })
    if (e.path.startsWith('/data/')) seen.files[e.path] = e.text
    return { value: undefined }
  })
  on('process.run', (_$, e) => {
    if (e.argv[0] === 'sh' && e.argv[2] === 'set -C; echo "$$" > "$1"') {
      // The list's lock, taken with noclobber: refused while the file is there.
      const lock = String(e.argv[4])
      if (!quiet(lock)) seen.runs.push({ argv: e.argv })
      if (lock in filesOf(lock) || lock in tree) return { value: { exitCode: 1, stdout: '', stderr: 'sh: cannot overwrite existing file' } }
      filesOf(lock)[String(lock)] = '4242\n'
      return { value: { exitCode: 0, stdout: '', stderr: '' } }
    }
    // The machine's sightings of labels are locked and moved by the same commands: kept out of the runs a test reads.
    if (e.argv[0] === 'sh' && quiet(e.argv[4])) {
      const lock = String(e.argv[4])
      if (lock in hidden) return { value: { exitCode: 1, stdout: '', stderr: 'sh: cannot overwrite existing file' } }
      hidden[lock] = '4242\n'
      return { value: { exitCode: 0, stdout: '', stderr: '' } }
    }
    if (e.argv[0] === 'sleep') {
      seen.runs.push({ argv: e.argv })
      return { value: { exitCode: 0, stdout: '', stderr: '' } }
    }
    // The journal's event moves into place: no act of the session.
    if (e.argv[0] === 'mv' && String(e.argv[3]).startsWith(JOURNAL)) return { value: { exitCode: 0, stdout: '', stderr: '' } }
    if (e.argv[0] === 'mv' || e.argv[0] === 'rm' || e.argv[0] === 'mkdir') {
      const [from, to] = e.argv.slice(-2)
      if (!quiet(to) && !quiet(e.argv[2])) seen.runs.push({ argv: e.argv })
      if (e.argv[0] === 'mv') {
        if (w.mvFails && !quiet(to)) return { value: { exitCode: 1, stdout: '', stderr: w.mvFails } }
        filesOf(to)[String(to)] = filesOf(from)[String(from)] ?? ''
        delete filesOf(from)[String(from)]
      }
      if (e.argv[0] === 'rm') {
        delete filesOf(to)[String(to)]
        delete tree[String(to)]
      }
      return { value: { exitCode: 0, stdout: '', stderr: '' } }
    }
    const stdin = runOf(e)
    seen.runs.push(stdin)
    if (e.argv[0] === 'git' && w.gitThrows) return { deny: w.gitThrows }
    if (e.argv[0] === 'git') {
      const cwd = e.init?.cwd
      const answers = cwd !== undefined && cwd !== '/work' ? w.gitIn?.[cwd] : w.git
      const answer = answers?.[e.argv.slice(1).join(' ')]
      return { value: answer ? { stderr: '', ...answer } : { exitCode: 1, stdout: '', stderr: 'no' } }
    }
    if (String(e.argv[1] ?? '').endsWith('/engine/record.py')) {
      if (w.recordFails) return { value: { stdout: '', ...w.recordFails } }
      // The record lands among the head's records, as its writer puts it there.
      const option = (name: string) => e.argv[e.argv.indexOf(name) + 1]
      // An acceptance keeps its producer and the detail that names the failed record it answers.
      const acceptance = option('--result') === 'accepted' ? { producer: option('--producer'), detail: option('--detail') } : {}
      const [name, text] = record(String(option('--kind')), String(option('--result')), '2026-11-02T10:00:00Z', { producer: 'session-e2e', ...acceptance })
      // Asked for its status first, it writes nothing and gives the post that copies the record on the forge.
      if (e.argv.includes('--status')) {
        if (w.recordStatus !== undefined) return { value: { exitCode: 0, stdout: w.recordStatus, stderr: '' } }
        const { kind, result, producer, at } = JSON.parse(text) as { kind: string; result: string; producer: string; at: string }
        const state = result === 'fail' ? 'failure' : 'success'
        return { value: { exitCode: 0, stdout: JSON.stringify({ description: 'v1 ' + at + ' ' + result + ' ' + producer, state, what: kind }) + '\n', stderr: '' } }
      }
      if (w.recordWriteFails) return { value: { stdout: '', ...w.recordWriteFails } }
      records[name] = text
      return { value: { exitCode: 0, stdout: HEAD_DIR + '/e2e.20261102T100000Z.session-e2e.json\n', stderr: '' } }
    }
    if (String(e.argv[1] ?? '').endsWith('/engine/forge_status.py') && w.forgeFails) {
      return { value: { exitCode: 1, stdout: '', stderr: w.forgeFails } }
    }
    if (String(e.argv[1] ?? '').endsWith('/engine/light_ci.py')) {
      const answer = w.lightCi ?? { exitCode: 0, stdout: '', stderr: '' }
      if (answer.exitCode === 0 && answer.result) {
        const [name, text] = record('tests', answer.result, '2026-11-02T10:00:00Z', { producer: 'light-ci', detail: 'npm test — exit 0 — 9s' })
        records[name] = text
      }
      return { value: { exitCode: answer.exitCode, stdout: answer.stdout, stderr: answer.stderr } }
    }
    if (stdin.command === 'pr-gate') {
      if (w.gateFails) return { value: { exitCode: 3, stdout: '', stderr: w.gateFails } }
      const gate = gateOf(w, pull)
      return { value: { exitCode: 0, stdout: typeof gate === 'string' ? gate : JSON.stringify(gate), stderr: w.readStderr ?? '' } }
    }
    if (stdin.command === 'pr-create' && w.created !== undefined) return { value: { exitCode: 0, stdout: w.created, stderr: '' } }
    // Only the listing the reconciler reads (pr-panel --reconcile) of the repository answers; the pane's read does not.
    if (stdin.command === 'pr-panel' && w.forgeStatuses && stdin.args?.['reconcile'] === true && stdin.repo === 'acme/thing') {
      if (w.panelFails) return { value: { exitCode: 1, stdout: '', stderr: w.panelFails } }
      const row = { number: 12, draft: false, head: w.forgeHead ?? HEAD, base: 'main', labels: ['Not Ready'], rollup: 'SUCCESS', statuses: w.forgeStatuses }
      return { value: { exitCode: 0, stdout: JSON.stringify({ ...(w.forgeNoViewer ? {} : { viewer: 'operator' }), rows: [row], rate: { remaining: 4000 } }), stderr: '' } }
    }
    if (stdin.command === 'file-at-ref' && w.fileAtRef === null) return { value: { exitCode: 3, stdout: '', stderr: 'error: HTTP 404' } }
    if (stdin.command === 'file-at-ref' && w.fileAtRef !== undefined) return { value: { exitCode: 0, stdout: JSON.stringify({ content: w.fileAtRef, binary: false }), stderr: '' } }
    if (stdin.command === 'pr-files' && w.filesFails) return { value: { exitCode: 3, stdout: '', stderr: w.filesFails } }
    if (stdin.command === 'pr-files' && w.files) return { value: { exitCode: 0, stdout: JSON.stringify(w.files), stderr: '' } }
    if (stdin.command === 'pr-fingerprint') {
      const head = String(stdin.args?.['head'])
      const fingerprint = w.fingerprints?.[head]
      const merged = w.merged?.includes(head) === true
      const diff = stdin.args?.['merges'] === true ? w.diffs?.[head] : undefined
      if (merged ? !diff : !fingerprint) return { value: { exitCode: 1, stdout: '', stderr: w.fingerprintFails ?? 'error: commit 1234567 is a merge' } }
      return { value: { exitCode: 0, stdout: JSON.stringify({ head, commits: stdin.args?.['count'] ?? 2, ...(merged ? {} : { fingerprint }), ...(diff ? { diff } : {}) }), stderr: '' } }
    }
    if (stdin.command === 'pr-checks' && w.readStderr) return { value: { exitCode: 0, stdout: 'ok', stderr: w.readStderr } }
    if (stdin.command === 'pr-readiness' && w.readinessFails) return { value: { exitCode: 3, stdout: '', stderr: w.readinessFails } }
    // A bare pr-readiness prints the state the pull request carries and writes nothing.
    if (stdin.command === 'pr-readiness' && (stdin.args?.['state'] ?? null) === null) {
      return { value: { exitCode: 0, stdout: pull.labels.includes('Ready') ? 'ready' : pull.labels.includes('Not Ready') ? 'not-ready' : 'none', stderr: '' } }
    }
    if (stdin.command === 'pr-readiness') pull.labels = [stdin.args?.['state'] === 'ready' ? 'Ready' : 'Not Ready']
    if (stdin.command === 'pr-draft') pull.draft = true
    if (stdin.command === 'pr-get' && w.branch !== undefined && (stdin.args?.['branch'] ?? '') === w.branch) {
      return { value: { exitCode: 0, stdout: JSON.stringify([{ number: 12, labels: pull.labels.map((name) => ({ name })) }]), stderr: '' } }
    }
    if (stdin.command === 'api-get' && String(stdin.args?.['path']).includes('/labels')) {
      if (w.repoLabels === null) return { value: { exitCode: 1, stdout: '', stderr: 'HTTP 502' } }
      return { value: { exitCode: 0, stdout: JSON.stringify({ path: stdin.args?.['path'], status: 0, body: (w.repoLabels ?? []).map((name) => ({ name })) }) + '\n', stderr: '' } }
    }
    if (stdin.command === 'api-get' && w.defaultBranch !== undefined) {
      return { value: { exitCode: 0, stdout: JSON.stringify({ path: stdin.args?.['path'], status: 0, body: { default_branch: w.defaultBranch } }) + '\n', stderr: '' } }
    }
    if (stdin.command === 'pr-get') {
      return { value: { exitCode: 0, stdout: JSON.stringify(w.pulls?.[String(stdin.args?.['branch'] ?? '')] ?? []), stderr: '' } }
    }
    return { value: { exitCode: 0, stdout: 'ok', stderr: '' } }
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  for (const name of ['commits.md', 'pull-requests.md', 'comments.md', 'references.md']) {
    await $.tool.call({ tool: 'Read', file_path: ROOT + '/engine/writing/' + name })
  }
  return seen
}

const gh = (command: string, args: Record<string, unknown>, repo = 'acme/thing') =>
  ({ tool: 'mcp__github__gh', command, args, repo })
const bash = (command: string) => ({ tool: 'Bash', command })
const commands = (seen: Seen) => seen.runs.map((r) => r.command ?? r.argv.join(' '))
const gates = (seen: Seen) => seen.runs.filter((r) => r.command === 'pr-gate').length
// No record at all: review, norms and E2E missing, CI green.
const NO_RECORDS = { records: {} }
// A review that failed at the head, beside an E2E that passed.
const REVIEW_FAILED = { records: Object.fromEntries([record('review', 'fail'), record('e2e', 'pass')]) }
const REVIEW_FAILED_ITEM = 'review: fail at 0123456 by p-review'

// The four sections a description ends with.
const SECTIONS = '**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none'
// A description that keeps the writing rules, quoted for a shell line.
const BODY_OK = '"Adds the reset.\n\n**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none"'

const REFUSAL_END = ' What Ready needs is core\'s readiness contract (core/readiness.ts).'

// ---- the tool ----

test('refused by the person, the gate is read once and nothing runs', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'], answer: 'Deny', autoMerge: ['acme/thing'], verdict: { decision: 'ask', rule: 'mcp__github__gh' } })
  await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(gates(seen)).toBe(1)
  expect(commands(seen)).toEqual(['pr-gate'])
})

test('a not-ready pr-ready outside auto-merge is refused before anyone is asked', async ($, on) => {
  const seen = await world($, on, REVIEW_FAILED)
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out.deny).toBe('github: pr-ready refused on acme/thing#12 at 0123456: not ready. Missing: ' + REVIEW_FAILED_ITEM + '.' + REFUSAL_END)
  expect(seen.asked.length).toBe(0)
  expect(commands(seen)).toEqual(['pr-gate'])
})


test('a ready pr-ready outside auto-merge goes through, never asked', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'] })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.asked.length).toBe(0)
  expect(seen.journal).toEqual([])
  expect(commands(seen)).toEqual(['pr-gate', 'pr-ready'])
})

test('pr-readiness ready on a Ready pull request the gate reads not ready takes Ready off and answers Not Ready', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, labels: ['Ready'] })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out.deny).toBeUndefined()
  expect(out.isError).toBeUndefined()
  expect(out.result).toStartWith('github: acme/thing#12 carries Not Ready at 0123456, Ready not put: not ready. Missing: review')
  expect(seen.runs.filter((r) => r.command === 'pr-readiness').every((r) => r.args?.['state'] === 'not-ready')).toBe(true)
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a bare pr-readiness answers the state carried and what is missing, and writes no label', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, labels: ['Not Ready'] })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12 }))
  expect(out.result).toStartWith('not-ready; Missing: review')
  expect(seen.runs.filter((r) => r.command === 'pr-readiness').every((r) => r.args?.['state'] === undefined)).toBe(true)
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a bare pr-readiness on a pull request the gate reads ready says so, names what puts a label behind it, and writes no label', async ($, on) => {
  const seen = await world($, on, { labels: ['Not Ready'] })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12 }))
  expect(out).toEqual({ result: 'not-ready; the gate reads it ready: pr-gate puts the label' })
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a bare pr-readiness on a pull request that carries Ready and the gate reads ready names nothing to put', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'] })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12 }))
  expect(out).toEqual({ result: 'ready; the gate reads it ready' })
  expect(seen.pull?.labels).toEqual(['Ready'])
})

test('a bare pr-readiness whose gate cannot be read answers it unverified, no error', async ($, on) => {
  const seen = await world($, on, { gateFails: 'error: rate limited', labels: ['Ready'] })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12 }))
  expect(out).toEqual({ result: 'ready; readiness unverified: error: rate limited' })
  expect(seen.pull?.labels).toEqual(['Ready'])
})

for (const [label, w, missing] of [
  ['CI failed', { ci: { result: 'FAILURE', failed: ['lint'], total: 2 } }, 'Missing: CI failed: lint'],
  ['CI still running', { ci: { result: 'PENDING', running: 1, total: 2 } }, 'Missing: CI still running'],
  ['mergeability being computed', { mergeable: null, mergeable_state: 'unknown' }, 'mergeability unknown'],
] as const) {
  test('a bare pr-readiness names what the ready act misses, never the gate ready, when ' + label, async ($, on) => {
    const seen = await world($, on, { ...w, labels: ['Not Ready'] })
    const out = await $.tool.call(gh('pr-readiness', { pr: 12 }))
    expect(String(out.result)).toContain(missing)
    expect(String(out.result)).not.toContain('the gate reads it ready')
    expect(seen.pull?.labels).toEqual(['Not Ready'])
  })
}

test('a bare pr-readiness with a null state is read the same way and writes no label', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'], ...NO_RECORDS })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: null }))
  expect(out.result).toStartWith('ready; Missing: review')
  expect(seen.asked.length).toBe(0)
  expect(seen.pull?.labels).toEqual(['Ready'])
})

test('a bare pr-readiness is a read for the permission check: an ask without a rule is not asked', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, labels: ['Not Ready'], verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12 }))
  expect(out.deny).toBeUndefined()
  expect(seen.asked.length).toBe(0)
})

test('a pr-readiness with a state stays a write for the permission check: an ask without a rule is asked', async ($, on) => {
  const seen = await world($, on, { labels: ['Not Ready'], verdict: { decision: 'ask' } })
  await $.tool.call(gh('pr-readiness', { pr: 12, state: 'not-ready' }))
  expect(seen.asked.length).toBeGreaterThan(0)
})

test('pr-readiness ready whose CI is not green answers with CI named, no error', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'PENDING', running: 1 } })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out).toEqual({ result: 'github: acme/thing#12 carries Not Ready at 0123456, Ready not put: not ready. Missing: CI still running.' })
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('pr-readiness ready on a pull request the gate reads ready puts Ready', async ($, on) => {
  const seen = await world($, on)
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out.deny).toBeUndefined()
  expect(commands(seen)).toContain('pr-readiness')
  expect(seen.pull?.labels).toEqual(['Ready'])
})

test('pr-readiness ready whose gate cannot be read answers it unverified, no error', async ($, on) => {
  const seen = await world($, on, { gateFails: 'error: rate limited' })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out).toEqual({ result: 'github: acme/thing#12, Ready not put: readiness unverified: error: rate limited' })
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('pr-readiness ready refused by a permission rule stays refused: only the gate\'s verdict is an answer', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, verdict: { decision: 'deny', reason: 'no labels here' } })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out).toEqual({ deny: 'no labels here' })
  expect(gates(seen)).toBe(0)
})

/*
 * One readiness contract: pr-readiness ready, pr-ready and pr-merge read the same head through the
 * same function, so where one is held the others are, for the same missing conditions. On
 * claude-plugins at one head, pr-readiness ready put Ready while pr-ready and pr-merge refused it.
 * A record absent at the head is the one difference: the label is not put, the acts go through.
 */
for (const [label, w, missing] of [
  ['a failed review', REVIEW_FAILED, 'Missing: ' + REVIEW_FAILED_ITEM + '.'],
  // A check that passed beside them: no CI undraft, which pr-ready may run on a pull request none of whose checks passed.
  ['CI still running', { ci: { result: 'PENDING', running: 1, total: 2 } }, 'Missing: CI still running.'],
  ['CI failed', { ci: { result: 'FAILURE', failed: ['lint'], total: 2 } }, 'Missing: CI failed: lint.'],
] as const) {
  test('pr-readiness ready, pr-ready and pr-merge hold the same head for the same reason: ' + label, async ($, on) => {
    await world($, on, { ...w, autoMerge: ['acme/thing'] })
    const answer = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
    expect(answer.result).toEndWith('Ready not put: not ready. ' + missing)
    for (const command of ['pr-ready', 'pr-merge']) {
      const out = await $.tool.call(gh(command, { pr: 12 }))
      expect(out.deny).toBe('github: ' + command + ' refused on acme/thing#12 at 0123456: not ready. ' + missing + REFUSAL_END)
    }
  })
}

test('pr-readiness not-ready is let through with the gate unread', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, labels: ['Ready'] })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'not-ready' }))
  expect(out.deny).toBeUndefined()
  expect(commands(seen)).toEqual(['pr-readiness'])
  expect(gates(seen)).toBe(0)
})

test('in auto-merge a merge whose records are only absent goes through, Ready never put', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, autoMerge: ['acme/thing'], verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.asked.length).toBe(0)
  expect(seen.journal).toEqual([])
  expect(commands(seen)).toEqual(['pr-gate', 'pr-merge'])
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('in auto-merge a merge whose review failed at the head is refused before anyone is asked, nothing run', async ($, on) => {
  const seen = await world($, on, { ...REVIEW_FAILED, autoMerge: ['acme/thing'], verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out.deny).toBe('github: pr-merge refused on acme/thing#12 at 0123456: not ready. Missing: ' + REVIEW_FAILED_ITEM + '.' + REFUSAL_END)
  expect(seen.asked.length).toBe(0)
  expect(seen.journal).toEqual(['github.ready.held'])
  expect(commands(seen)).toEqual(['pr-gate'])
})

test('in auto-merge a merge with a record absent and CI failed is refused, both named, nothing observed', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, autoMerge: ['acme/thing'], ci: { result: 'FAILURE', failed: ['lint'] }, verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out.deny).toBe('github: pr-merge refused on acme/thing#12 at 0123456: not ready. Missing: review: no record at'
    + ' 0123456, e2e: no record at 0123456, CI failed: lint.' + REFUSAL_END)
  expect(seen.journal).toEqual(['github.ready.held'])
  expect(commands(seen)).toEqual(['pr-gate'])
})

test('a merge is not refused for a mergeability GitHub is still computing', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], mergeable: null, mergeable_state: 'unknown', verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(commands(seen)).toEqual(['pr-gate', 'pr-merge'])
})

test('a merge of a head that conflicts with its base is still refused', async ($, on) => {
  const dirty = await world($, on, { autoMerge: ['acme/thing'], mergeable: false, mergeable_state: 'dirty', verdict: { decision: 'ask' } })
  const refused = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(refused.deny).toBe('github: pr-merge refused on acme/thing#12 at 0123456: not ready. Missing: conflict with base.' + REFUSAL_END)
  expect(commands(dirty)).toEqual(['pr-gate'])
})

test('a merge of a pull request carrying Ready whose records are absent goes through, Ready taken off', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, labels: ['Ready'], autoMerge: ['acme/thing'] })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.journal).toEqual([])
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

for (const state of ['merged', 'closed'] as const) {
  test('a merge of a pull request already ' + state + ' is refused as ' + state + ', not as not ready', async ($, on) => {
    const gate = { repo: 'acme/thing', pr: 12, state, draft: false, head: HEAD, labels: ['Not Ready'],
      ci: { result: 'SUCCESS', failed: [], running: 0, skipped: [], total: 1 } }
    const seen = await world($, on, { gate, autoMerge: ['acme/thing'], verdict: { decision: 'ask' } })
    const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
    expect(out.deny).toBe('github: pr-merge refused on acme/thing#12 at 0123456: the pull request is already ' + state + '.')
    expect(seen.asked.length).toBe(0)
  })
}

/*
 * These merges ran when CI was left to GitHub alone. The gate now reads CI at the head: a merge
 * whose CI failed or still runs is refused, CI named.
 */
for (const [state, ci, item] of [['failed', { result: 'FAILURE', failed: ['lint'] }, 'CI failed: lint'], ['still runs', { result: 'PENDING', running: 1 }, 'CI still running']] as const) {
  test('in auto-merge a merge whose CI ' + state + ' is refused: Ready needs CI green', async ($, on) => {
    const seen = await world($, on, { autoMerge: ['acme/thing'], ci, verdict: { decision: 'ask' } })
    const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
    expect(out.deny).toBe('github: pr-merge refused on acme/thing#12 at 0123456: not ready. Missing: ' + item + '.' + REFUSAL_END)
    expect(seen.asked.length).toBe(0)
    expect(commands(seen)).toEqual(['pr-gate'])
  })
}

test('in auto-merge a ready merge runs with no question, the gate putting Ready on it first', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.asked.length).toBe(0)
  expect(commands(seen)).toEqual(['pr-gate', 'pr-gate', 'pr-readiness', 'pr-merge'])
  expect(seen.runs.find((r) => r.command === 'pr-readiness')?.args).toEqual({ pr: 12, state: 'ready' })
})

// No route merges a pull request whose CI is not green or whose record failed: the Ready label lands
// before the merge runs, or the merge is refused and the pull request keeps Not Ready. A pull request
// that misses only records absent at its head is merged without the label.
const MERGE_ACTS = [
  ['tool', gh('pr-merge', { pr: 12 })],
  ['Bash', bash('gh pr merge 12 -R acme/thing --squash --match-head-commit ' + HEAD)],
] as const

for (const [route, call] of MERGE_ACTS) {
  for (const [label, w] of [
    ['a failed review', REVIEW_FAILED],
    ['CI failed', { ci: { result: 'FAILURE', failed: ['lint'] } }],
    ['CI still running', { ci: { result: 'PENDING', running: 1 } }],
  ] as const) {
    test('a ' + route + ' merge in auto-merge never runs without Ready: ' + label + ' refuses it and Not Ready stays', async ($, on) => {
      const seen = await world($, on, { ...w, autoMerge: ['acme/thing'] })
      const out = await $.tool.call(call)
      expect(out.deny).toContain('not ready')
      expect(actRan(seen, route, 'pr-merge')).toBe(0)
      expect(seen.pull?.labels).toEqual(['Not Ready'])
    })
  }

  test('a ' + route + ' merge in auto-merge with no record at the head runs, and Not Ready stays', async ($, on) => {
    const seen = await world($, on, { ...NO_RECORDS, autoMerge: ['acme/thing'] })
    const out = await $.tool.call(call)
    expect(out.deny).toBeUndefined()
    expect(actRan(seen, route, 'pr-merge')).toBe(1)
    expect(seen.journal).toEqual([])
    expect(seen.pull?.labels).toEqual(['Not Ready'])
  })

  test('a ' + route + ' merge in auto-merge of a ready pull request runs once the gate put Ready', async ($, on) => {
    const seen = await world($, on, { autoMerge: ['acme/thing'] })
    const out = await $.tool.call(call)
    expect(out.deny).toBeUndefined()
    expect(actRan(seen, route, 'pr-merge')).toBe(1)
    expect(seen.pull?.labels).toEqual(['Ready'])
  })
}

test('a merge pinned to a head that moved is refused', async ($, on) => {
  await world($, on, { autoMerge: ['acme/thing'] })
  const out = await $.tool.call(gh('pr-merge', { pr: 12, sha: MOVED }))
  expect(out.deny).toContain('the head moved: ' + MOVED + ' given, ' + HEAD + ' on GitHub')
})

test('a merge pinned by a short prefix of the head runs, pinned to the full head; a wrong prefix is refused', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  const out = await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD.slice(0, 7) }))
  expect(out.deny).toBeUndefined()
  expect(seen.runs.find((r) => r.command === 'pr-merge')?.args?.['sha']).toBe(HEAD)
  const wrong = await $.tool.call(gh('pr-merge', { pr: 12, sha: MOVED.slice(0, 7) }))
  expect(wrong.deny).toContain('the head moved: ' + MOVED.slice(0, 7) + ' given, ' + HEAD + ' on GitHub')
})

// A push between the gate's read and the merge must not merge a head nobody checked.
test('a tool merge with no sha is pinned to the head the gate checked', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out.deny).toBeUndefined()
  expect(seen.runs.find((r) => r.command === 'pr-merge')?.args?.['sha']).toBe(HEAD)
})

for (const [command, flag] of [
  ['gh pr merge 12 -R acme/thing --squash', '--match-head-commit '],
  ['python3 /plugins/github/engine/gh.py pr-merge 12 --repo acme/thing', '--sha '],
  ['gh api -X PUT repos/acme/thing/pulls/12/merge', '-f sha='],
] as const) {
  test('a ready Bash merge pinning no head is refused with the flag that pins the gated one: ' + flag.trim(), async ($, on) => {
    const seen = await world($, on, { autoMerge: ['acme/thing'] })
    const out = await $.tool.call(bash(command))
    expect(out.deny).toContain('refused on acme/thing#12: pin the head the gate checked, ' + flag + HEAD + '.')
    expect(seen.bash).toEqual([])
  })
}

for (const [command, flag] of [
  ['gh pr merge 12 -R acme/thing --squash --match-head-commit ' + HEAD.slice(0, 7), '--match-head-commit '],
  ['python3 /plugins/github/engine/gh.py pr-merge 12 --repo acme/thing --sha ' + HEAD.slice(0, 7), '--sha '],
  ['gh api -X PUT repos/acme/thing/pulls/12/merge -f sha=' + HEAD.slice(0, 7), '-f sha='],
] as const) {
  test('a Bash merge pinned by a prefix of the head is refused with the full head to pin: ' + flag.trim(), async ($, on) => {
    const seen = await world($, on, { autoMerge: ['acme/thing'] })
    const out = await $.tool.call(bash(command))
    expect(out.deny).toContain('refused on acme/thing#12: pin the head the gate checked, ' + flag + HEAD + '.')
    expect(seen.bash).toEqual([])
  })
}

test('a Bash merge through gh api pinned to a head that moved is refused', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  const out = await $.tool.call(bash('gh api -X PUT repos/acme/thing/pulls/12/merge -f sha=' + MOVED))
  expect(out.deny).toContain('the head moved: ' + MOVED + ' given, ' + HEAD + ' on GitHub')
  expect(seen.bash).toEqual([])
})


for (const [where, autoMerge] of [['outside auto-merge', []], ['in auto-merge', ['acme/thing']]] as const) {
  test('a pull request opened out of draft goes through ' + where + ', a draft too', async ($, on) => {
    const seen = await world($, on, { autoMerge: [...autoMerge] })
    const out = await $.tool.call(gh('pr-create', { title: 'fix: x', draft: false }))
    expect(out).toEqual({ result: 'ok' })
    expect(seen.journal).toEqual([])
    expect(seen.asked.length).toBe(0)
    const draft = await $.tool.call(gh('pr-create', { title: 'fix: x' }))
    expect(draft).toEqual({ result: 'ok' })
    expect(seen.journal).toEqual([])
  })
}

test('an unreadable readiness refuses with the engine error', async ($, on) => {
  await world($, on, { gateFails: 'error: rate limited' })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out.deny).toBe('github: readiness of acme/thing#12 unverified: error: rate limited')
})

test('a deny rule still refuses first, and the guard reads nothing', async ($, on) => {
  const seen = await world($, on, { verdict: { decision: 'deny', reason: 'denied by rule', rule: 'mcp__github__gh' } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out.deny).toBe('denied by rule')
  expect(seen.runs).toEqual([])
})

// ---- a failure of the guard itself ----

// A pr-gate answer with no repository: reading the records at its head throws
// inside the guard.
const BROKEN_GATE = {
  pr: 12, state: 'open', draft: false, head: HEAD, labels: ['Not Ready'],
  ci: { result: 'SUCCESS', failed: [], running: 0, skipped: [], total: 1 },
}

for (const [route, call] of [['Bash', bash('gh pr merge 12 -R acme/thing --squash')], ['tool', gh('pr-merge', { pr: 12 })]] as const) {
  test('a guard that throws on a ' + route + ' merge reads as unverified readiness', async ($, on) => {
    const seen = await world($, on, { gate: BROKEN_GATE, autoMerge: ['acme/thing'] })
    const out = await $.tool.call(call)
    const ran = route === 'Bash' ? seen.bash.length : commands(seen).filter((c) => c === 'pr-merge').length
    expect(String(out.deny)).toStartWith('github: readiness of acme/thing#12 unverified: ')
    expect(ran).toBe(0)
  })
}

// A Bash merge outside auto-merge is refused on the list alone, before any
// readiness read, so a guard that would throw on the read changes nothing. An undraft
// reads the readiness first, as a CI undraft passes outside auto-merge: when that read
// throws, the guard's failure handler refuses it on the list.
test('a Bash merge outside auto-merge is refused on the list before any readiness read', async ($, on) => {
  const seen = await world($, on, { gate: BROKEN_GATE, autoMerge: ['acme/other'] })
  const out = await $.tool.call(bash('gh pr merge 12 -R acme/thing --squash'))
  expect(out.deny).toContain('github: gh pr merge refused on acme/thing: this repository is not in auto-merge')
  expect(seen.bash.length).toBe(0)
  expect(commands(seen)).toEqual([])
})


test('a Bash undraft outside auto-merge whose guard throws is refused as an unverified readiness', async ($, on) => {
  const seen = await world($, on, { gate: BROKEN_GATE, autoMerge: ['acme/other'] })
  const out = await $.tool.call(bash('gh pr ready 12 -R acme/thing'))
  expect(String(out.deny)).toStartWith('github: readiness of acme/thing#12 unverified: ')
  expect(seen.bash.length).toBe(0)
  expect(seen.journal).toEqual(['github.ready.held'])
  expect(seen.logs).toEqual([])
})


for (const [where, autoMerge] of [['outside auto-merge', 'acme/other'], ['in auto-merge', 'acme/thing']] as const) {
  test('a Bash pull request opened out of draft ' + where + ' goes through, whatever the readiness read gives', async ($, on) => {
    const seen = await world($, on, { gate: BROKEN_GATE, autoMerge: [autoMerge] })
    const line = 'gh pr create -R acme/thing -t "fix: x" -b ' + BODY_OK
    const out = await $.tool.call(bash(line))
    expect(out.deny).toBeUndefined()
    expect(seen.bash).toEqual([line])
    expect(seen.journal).toEqual([])
    expect(commands(seen)).toEqual([])
  })
}

// ---- leaving draft for CI ----

test('a Not Ready pull request whose CI is not green leaves draft through the tool, still Not Ready', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, autoMerge: ['acme/thing'], ci: { result: 'PENDING', skipped: ['test'] } })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.runs.find((r) => r.command === 'pr-ready')?.args).toEqual({ pr: 12, 'for-ci': true })
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
})

test('a CI undraft through the tool passes outside auto-merge too, with no question', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, verdict: { decision: 'ask' }, answer: 'Deny', ci: { result: 'PENDING', skipped: ['test'] } })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.asked).toEqual([])
  expect(seen.runs.find((r) => r.command === 'pr-ready')?.args).toEqual({ pr: 12, 'for-ci': true })
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
  expect(seen.journal).toEqual([])
})


test('an undraft outside auto-merge that is no CI undraft goes through when ready, never asked', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'], answer: 'Allow' })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.asked).toHaveLength(0)
  expect(seen.journal).toEqual([])
  expect(commands(seen)).toEqual(['pr-gate', 'pr-ready'])
})

test('an undraft outside auto-merge of a pull request not ready is still refused by the gate', async ($, on) => {
  const seen = await world($, on, { ...REVIEW_FAILED })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out.deny).toContain('github: pr-ready refused on acme/thing#12 at 0123456: not ready.')
  expect(seen.journal).toEqual(['github.ready.held'])
  expect(commands(seen)).toEqual(['pr-gate'])
})

test('a Bash CI undraft passes outside auto-merge too, with one line', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, ci: { result: 'FAILURE', failed: ['test'] } })
  const out = await $.tool.call(bash('gh pr ready 12 -R acme/thing'))
  expect(out.deny).toBeUndefined()
  expect(seen.bash).toEqual(['gh pr ready 12 -R acme/thing'])
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
  expect(seen.journal).toEqual([])
})

test('going back to draft is always let through and moves no label', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, labels: ['Ready'] })
  const out = await $.tool.call(bash('gh pr ready 12 -R acme/thing --undo'))
  expect(out.deny).toBeUndefined()
  expect(seen.runs.map((r) => r.command)).toEqual([])
  const tool = await $.tool.call(gh('pr-draft', { pr: 12 }))
  expect(tool).toEqual({ result: 'ok' })
  expect(gates(seen)).toBe(0)
})

test('going back to draft through the tool is not asked outside auto-merge', async ($, on) => {
  const seen = await world($, on, { verdict: { decision: 'ask' }, answer: 'Deny' })
  const out = await $.tool.call(gh('pr-draft', { pr: 12 }, 'acme/other'))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.asked).toEqual([])
  expect(commands(seen)).toEqual(['pr-draft'])
})

test('a pull request that carries Ready, or whose CI is green, is no CI undraft', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, autoMerge: ['acme/thing'] })
  const green = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(green).toEqual({ result: 'ok' })
  expect(seen.runs.find((r) => r.command === 'pr-ready')?.args).toEqual({ pr: 12 })
  expect(seen.logs.some((l) => l.includes('out of draft to run CI'))).toBe(false)
  expect(seen.journal).toEqual([])
})

// ---- the undraft against CI ----

const UNDRAFT_ACTS = [
  ['tool', gh('pr-ready', { pr: 12 })],
  ['Bash', bash('gh pr ready 12 -R acme/thing')],
] as const

// Whether the act itself ran: the engine's command, or the Bash line.
const actRan = (seen: Seen, route: string, command: string) =>
  route === 'Bash' ? seen.bash.length : commands(seen).filter((c) => c === command).length

for (const [route, call] of UNDRAFT_ACTS) {
  // This undraft ran when CI was left to GitHub alone: a Ready label with CI not green is now taken
  // off by the gate, which refuses the act, still no CI undraft.
  test('a ' + route + ' undraft of a pull request carrying Ready with CI not green is no CI undraft, refused and Ready taken off', async ($, on) => {
    const seen = await world($, on, { labels: ['Ready'], autoMerge: ['acme/thing'], ci: { result: 'PENDING', running: 1 } })
    const out = await $.tool.call(call)
    expect(seen.logs.some((l) => l.includes('out of draft to run CI'))).toBe(false)
    expect(out.deny).toContain('not ready. Missing: CI still running')
    expect(actRan(seen, route, 'pr-ready')).toBe(0)
    expect(seen.pull?.labels).toEqual(['Not Ready'])
  })

  test('a ' + route + ' undraft of a pull request carrying Ready with no review and CI not green is refused, never a CI undraft', async ($, on) => {
    const seen = await world($, on, { ...NO_RECORDS, labels: ['Ready'], autoMerge: ['acme/thing'], ci: { result: 'PENDING', running: 1 } })
    const out = await $.tool.call(call)
    expect(out.deny).toContain('refused on acme/thing#12 at 0123456: not ready. Missing: review: no record at 0123456, e2e: no record at 0123456, CI still running')
    expect(actRan(seen, route, 'pr-ready')).toBe(0)
    expect(seen.journal).toEqual(['github.ready.held'])
    expect(seen.pull?.labels).toEqual(['Not Ready'])
  })

  test('a ' + route + ' undraft in auto-merge with no record at the head and CI green runs', async ($, on) => {
    const seen = await world($, on, { ...NO_RECORDS, labels: [], autoMerge: ['acme/thing'] })
    const out = await $.tool.call(call)
    expect(out.deny).toBeUndefined()
    expect(actRan(seen, route, 'pr-ready')).toBe(1)
    expect(seen.journal).toEqual([])
  })
}

/*
 * The gate puts Ready before a merge or an undraft; when it cannot say whether it did (the label could
 * not be written, the head moved while it read), the act is refused as an unverified readiness and
 * nothing runs: never a pass on a label the gate could not put.
 */
for (const [route, call, command] of [
  ...MERGE_ACTS.map(([route, call]) => [route, call, 'pr-merge'] as const),
  ...UNDRAFT_ACTS.map(([route, call]) => [route, call, 'pr-ready'] as const),
]) {
  for (const [label, w, error] of [
    ['the Ready label cannot be written', { readinessFails: 'error: forbidden' }, 'label not written: error: forbidden'],
    ['the head moves while the gate reads it', { heads: [HEAD, MOVED] }, 'the head moved from 0123456 to fedcba9 while the gate read it'],
  ] satisfies Array<[string, World, string]>) {
    test('a ' + route + ' ' + command + ' in auto-merge is refused, nothing run, when ' + label, async ($, on) => {
      const seen = await world($, on, { ...w, autoMerge: ['acme/thing'] })
      const out = await $.tool.call(call)
      expect(out.deny).toContain('github: readiness of acme/thing#12 unverified: ')
      expect(out.deny).toContain(error)
      expect(actRan(seen, route, command)).toBe(0)
      expect(seen.asked.length).toBe(0)
      expect(seen.pull?.labels).toEqual(['Not Ready'])
    })
  }
}


// ---- Bash ----


test('a Bash merge outside auto-merge is refused with the tool call to make, an undraft goes on to the gate', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'] })
  const merge = await $.tool.call(bash('gh pr merge 12 -R acme/thing --squash'))
  expect(merge.deny).toBe('github: gh pr merge refused on acme/thing: this repository is not in auto-merge, so a merge'
    + ' needs the operator\'s explicit word. When they gave it, run mcp__github__gh pr-merge {"pr": 12}'
    + ' on acme/thing: it checks that the pull request is ready, then asks them in the conversation.')
  const api = await $.tool.call(bash('gh api -X PUT repos/acme/thing/pulls/12/merge'))
  expect(api.deny).toContain('not in auto-merge')
  expect(seen.bash).toEqual([])
  expect(seen.journal).toEqual(['github.ready.held', 'github.ready.held'])
  const ready = await $.tool.call(bash('gh pr ready 12 -R acme/thing'))
  expect(ready.deny).toBeUndefined()
  expect(seen.bash).toEqual(['gh pr ready 12 -R acme/thing'])
  expect(seen.journal).toEqual(['github.ready.held', 'github.ready.held'])
})

test('a Bash merge without a repository is refused, so is a GraphQL merge', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  const out = await $.tool.call(bash('gh pr merge 12 --squash'))
  expect(out.deny).toBe('github: gh pr merge refused: name the repository with -R owner/name.')
  const graphql = await $.tool.call(bash('gh api graphql -f query=\'mutation{mergePullRequest(input:{pullRequestId:"x"}){clientMutationId}}\''))
  expect(graphql.deny).toContain('github: gh api graphql refused')
  expect(seen.bash).toEqual([])
})

test('a ready Bash merge in auto-merge passes', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], labels: ['Ready'] })
  const out = await $.tool.call(bash('gh pr merge 12 -R acme/thing --squash --match-head-commit ' + HEAD))
  expect(out.deny).toBeUndefined()
  expect(seen.bash.length).toBe(1)
  expect(seen.logs).toEqual([])
})

// This merge ran when CI was left to GitHub alone: Ready now needs CI green, so it is refused.
test('a Bash merge in auto-merge whose CI failed is refused: Ready needs CI green', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], ci: { result: 'FAILURE', failed: ['lint'] } })
  const out = await $.tool.call(bash('gh pr merge 12 -R acme/thing --squash'))
  expect(out.deny).toBe('github: gh pr merge refused on acme/thing#12 at 0123456: not ready. Missing: CI failed: lint.' + REFUSAL_END)
  expect(seen.bash.length).toBe(0)
})

test('a not-ready Bash merge in auto-merge is refused, --auto too', async ($, on) => {
  const seen = await world($, on, { ...REVIEW_FAILED, autoMerge: ['acme/thing'] })
  const refused = await $.tool.call(bash('gh pr merge 12 -R acme/thing --squash'))
  expect(refused.deny).toBe('github: gh pr merge refused on acme/thing#12 at 0123456: not ready. Missing: ' + REVIEW_FAILED_ITEM + '.' + REFUSAL_END)
  const auto = await $.tool.call(bash('gh pr merge 12 -R acme/thing --auto'))
  expect(auto.deny).toContain('github: gh pr merge refused on acme/thing#12 at 0123456: not ready.')
  expect(seen.bash.length).toBe(0)
})

test('a not-ready Bash undraft in auto-merge, out of CI undraft, is refused', async ($, on) => {
  const seen = await world($, on, { ...REVIEW_FAILED, autoMerge: ['acme/thing'], labels: [] })
  const out = await $.tool.call(bash('gh pr ready 12 -R acme/thing'))
  expect(out.deny).toContain('not ready')
  expect(seen.bash.length).toBe(0)
})

test('a Bash merge whose readiness cannot be read is refused', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], gateFails: 'error: boom' })
  const out = await $.tool.call(bash('gh pr merge 12 -R acme/thing'))
  expect(out.deny).toBe('github: readiness of acme/thing#12 unverified: error: boom')
  expect(seen.bash.length).toBe(0)
})

test('a Bash merge of the current branch\'s pull request reads it with pr-get', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], labels: ['Ready'], pulls: { '': [{ number: 12 }] } })
  await $.tool.call(bash('gh pr merge -R acme/thing'))
  expect(commands(seen)).toEqual(['pr-get', 'pr-gate'])
  expect(seen.runs[0]?.repo).toBe('acme/thing')
  expect(seen.runs[1]?.args).toEqual({ pr: 12 })
})


test('a Bash pull request opened out of draft goes through outside auto-merge', async ($, on) => {
  const seen = await world($, on)
  const line = 'gh pr create -R acme/thing -t "fix: x" -b ' + BODY_OK
  const out = await $.tool.call(bash(line))
  expect(out.deny).toBeUndefined()
  expect(seen.bash).toEqual([line])
  expect(seen.journal).toEqual([])
})


test('a Bash gh pr create --draft=false goes through outside auto-merge, like one with no --draft', async ($, on) => {
  const seen = await world($, on)
  const body = '"Adds the reset.\n\n**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none"'
  for (const flag of ['--draft=false', '--draft=0']) {
    const out = await $.tool.call(bash('gh pr create -R acme/thing ' + flag + ' -t "fix: x" -b ' + body))
    expect(out.deny, flag).toBeUndefined()
  }
  expect(seen.bash.length).toBe(2)
  expect(seen.journal).toEqual([])
  for (const flag of ['--draft=true', '--draft']) {
    const out = await $.tool.call(bash('gh pr create -R acme/thing ' + flag + ' -t "fix: x" -b ' + body))
    expect(out.deny, flag).toBeUndefined()
  }
  expect(seen.journal).toEqual([])
})


test('a Bash pull request opened out of draft goes through in auto-merge too', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  const line = 'gh pr create -R acme/thing -t "fix: x" -b ' + BODY_OK
  const out = await $.tool.call(bash(line))
  expect(out.deny).toBeUndefined()
  expect(seen.bash).toEqual([line])
  expect(seen.journal).toEqual([])
})


test('a Bash pull request opened out of draft with no repository named goes through', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  const line = 'gh pr create -t "fix: x" -b ' + BODY_OK
  const out = await $.tool.call(bash(line))
  expect(out.deny).toBeUndefined()
  expect(seen.bash).toEqual([line])
  expect(seen.journal).toEqual([])
})

// The engine run through Bash, as the github-curl skill runs it.
const ENGINE = 'python3 /plugins/github/engine/gh.py'

test('a Bash merge through gh.py is refused outside auto-merge, as gh pr merge is', async ($, on) => {
  const seen = await world($, on)
  const out = await $.tool.call(bash(ENGINE + ' pr-merge 12 --repo acme/thing --method squash'))
  expect(out.deny).toBe('github: gh.py pr-merge refused on acme/thing: this repository is not in auto-merge, so a merge'
    + ' needs the operator\'s explicit word. When they gave it, run mcp__github__gh pr-merge {"pr": 12} on'
    + ' acme/thing: it checks that the pull request is ready, then asks them in the conversation.')
  expect(seen.bash.length).toBe(0)
})

test('a Bash merge through gh.py in auto-merge meets the ready guard', async ($, on) => {
  const seen = await world($, on, { ...REVIEW_FAILED, autoMerge: ['acme/thing'] })
  for (const command of [ENGINE + ' --repo=acme/thing pr-merge 12', '/plugins/github/engine/gh.py pr-merge 12 --repo acme/thing']) {
    const out = await $.tool.call(bash(command))
    expect(out.deny, command).toContain('github: gh.py pr-merge refused on acme/thing#12 at 0123456: not ready.')
  }
  expect(seen.bash.length).toBe(0)
})

test('a Bash merge or undraft through gh.py with no --repo is refused', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  for (const command of [ENGINE + ' pr-merge 12', ENGINE + ' pr-ready 12']) {
    const out = await $.tool.call(bash(command))
    expect(out.deny, command).toBe('github: gh.py ' + command.split(' ')[2] + ' refused: name the repository with --repo owner/name.')
  }
  expect(seen.bash.length).toBe(0)
})



test('a Bash undraft through gh.py passes for CI with --for-ci, any other meets the gate', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, ci: { result: 'PENDING', skipped: ['test'] } })
  const forCi = await $.tool.call(bash(ENGINE + ' pr-ready 12 --for-ci --repo acme/thing'))
  expect(forCi.deny).toBeUndefined()
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
  const ready = await $.tool.call(bash(ENGINE + ' pr-ready 12 --repo acme/thing'))
  expect(ready.deny).toContain('github: gh.py pr-ready refused on acme/thing#12 at 0123456: not ready.')
  expect(seen.journal).toEqual(['github.ready.held'])
  expect(seen.bash.length).toBe(1)
})

test('a Bash pr-create through gh.py without --draft goes through outside auto-merge, with --draft too', async ($, on) => {
  const seen = await world($, on)
  const out = await $.tool.call(bash(ENGINE + ' pr-create --repo acme/thing --title "fix: x"'))
  expect(out.deny).toBeUndefined()
  expect(seen.bash.length).toBe(1)
  expect(seen.journal).toEqual([])
  const draft = await $.tool.call(bash(ENGINE + ' pr-create --repo acme/thing --title "fix: x" --draft'))
  expect(draft.deny).toBeUndefined()
  expect(seen.bash.length).toBe(2)
  expect(seen.journal).toEqual([])
})

test('a Bash merge through gh.py with a global --repo or python -W before the script is read as a merge', async ($, on) => {
  const seen = await world($, on)
  for (const command of [
    'python3 "$GH" --repo acme/thing pr-merge 12',
    'python3 "$GH" -R acme/thing pr-merge 12',
    'python3 -W ignore /plugins/github/engine/gh.py pr-merge 12 --repo acme/thing',
  ]) {
    const out = await $.tool.call(bash(command))
    expect(out.deny, command).toContain('github: gh.py pr-merge refused on acme/thing: this repository is not in auto-merge')
  }
  expect(seen.bash.length).toBe(0)
})

test('a Bash gh.py act whose pull request number cannot be read is refused, never read against the current branch', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], pulls: { '': [{ number: 12 }] } })
  for (const command of [
    ENGINE + ' pr-merge {} --repo acme/thing',
    ENGINE + ' pr-merge "$PR" --repo acme/thing',
    ENGINE + ' pr-ready {} --repo acme/thing',
  ]) {
    const out = await $.tool.call(bash(command))
    expect(out.deny, command).toBe('github: gh.py ' + command.split(' ')[2] + ' refused: the pull request number cannot be read from the command.'
      + ' Write it as a number, or run the tool\'s mcp__github__gh call with {"pr": <n>}.')
  }
  expect(seen.bash.length).toBe(0)
  expect(commands(seen)).toEqual([])
})

test('a Bash merge whose pull request is a shell expansion is refused, never read against the current branch', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], pulls: { '': [{ number: 12 }] } })
  for (const command of [
    'gh api repos/acme/thing/pulls/$PR/merge -X PUT',
    'gh api repos/acme/thing/pulls/${PR}/merge -X PUT',
    'gh api repos/$REPO/pulls/12/merge -X PUT',
  ]) {
    const out = await $.tool.call(bash(command))
    expect(out.deny, command).toBe('github: gh api refused: the pull request number cannot be read from the command.'
      + ' Write it as a number, or run the tool\'s mcp__github__gh call with {"pr": <n>}.')
  }
  for (const command of [
    'gh pr merge $(gh pr list -q .[0].number) -R acme/thing',
    'gh pr merge `gh pr list -q .[0].number` -R acme/thing',
    'gh pr ready $(gh pr list -q .[0].number) -R acme/thing',
  ]) {
    const out = await $.tool.call(bash(command))
    expect(out.deny, command).toBe('github: ' + command.split(' ').slice(0, 3).join(' ') + ' refused: the pull request number cannot be read from the command.'
      + ' Write it as a number, or run the tool\'s mcp__github__gh call with {"pr": <n>}.')
  }
  expect(seen.bash.length).toBe(0)
  expect(commands(seen)).toEqual([])
})

test('a Bash undraft through gh.py for CI passes in auto-merge too, still Not Ready', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, autoMerge: ['acme/thing'], ci: { result: 'PENDING', skipped: ['test'] } })
  const out = await $.tool.call(bash(ENGINE + ' pr-ready 12 --for-ci --repo acme/thing'))
  expect(out.deny).toBeUndefined()
  expect(seen.bash.length).toBe(1)
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
})

test('a text quoting a gh.py act passes with nothing read', async ($, on) => {
  const seen = await world($, on)
  for (const line of [
    'echo "python3 engine/gh.py pr-merge 12 --repo acme/thing"',
    'cat <<EOF\npython3 engine/gh.py pr-merge 12 --repo acme/thing\nEOF',
    'git commit -m "fix: stop running python3 engine/gh.py pr-merge 12 twice"',
  ]) {
    const out = await $.tool.call(bash(line))
    expect(out.deny, line).toBeUndefined()
  }
  expect(seen.runs).toEqual([])
})

test('gh.py reads that act on nothing pass the ready guard unread, a --stdin-json request from Bash is refused', async ($, on) => {
  const seen = await world($, on)
  await $.tool.call(bash(ENGINE + ' pr-get --format pr-number'))
  await $.tool.call(bash(ENGINE + ' pr-readiness 12 not-ready --repo acme/thing'))
  const stdin = await $.tool.call(bash('printf %s \'{"command":"pr-merge","args":{"pr":12}}\' | ' + ENGINE + ' --stdin-json'))
  expect(stdin.deny).toBe(STDIN_REFUSAL)
  expect(seen.bash.length).toBe(2)
  expect(commands(seen)).toEqual([])
})

test('a --stdin-json request from Bash is refused in auto-merge too', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'] })
  const line = 'python3 ' + ROOT + '/engine/gh.py --stdin-json < request.json'
  expect(((await $.tool.call(bash(line)))).deny).toBe(STDIN_REFUSAL)
  expect(seen.bash).toEqual([])
})

test('a Bash draft opened gets no label', async ($, on) => {
  const seen = await world($, on, { bashResult: { result: { stdout: 'https://github.com/acme/thing/pull/31\n', stderr: '', interrupted: false } } })
  await $.tool.call(bash('gh pr create --draft -t "fix: x" -b "Adds the reset.\n\n**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none"'))
  expect(seen.runs.filter((r) => r.command)).toEqual([])
})

test('a Bash pull request opened out of draft gets no label', async ($, on) => {
  const seen = await world($, on, { bashResult: { result: { stdout: 'https://github.com/acme/thing/pull/31\n', stderr: '', interrupted: false } } })
  const out = await $.tool.call(bash('gh pr create -t "fix: x" -b "Adds the reset.\n\n**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none"'))
  expect(out.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  expect(seen.runs.filter((r) => r.command)).toEqual([])
})

test('commands that only look like an act pass with nothing read', async ($, on) => {
  const seen = await world($, on)
  for (const line of ['gh pr merge 12 -R acme/thing --disable-auto', 'git commit -m "run gh pr merge later"', 'gh pr view 12']) {
    const out = await $.tool.call(bash(line))
    expect(out.deny, line).toBeUndefined()
  }
  expect(seen.runs).toEqual([])
})

// ---- the label follows the head ----

test('a push to the branch of a Ready pull request puts Not Ready back, a Not Ready one is left', async ($, on) => {
  const seen = await world($, on, {
    git: { 'remote get-url origin': { exitCode: 0, stdout: 'git@github.com:acme/thing.git\n' } },
    pulls: { feat: [{ number: 12, labels: [{ name: 'Ready' }] }], other: [{ number: 13, labels: [{ name: 'Not Ready' }] }] },
  })
  await $.tool.call(bash('git push origin feat'))
  expect(seen.runs.filter((r) => r.command === 'pr-readiness').map((r) => [r.repo, r.args])).toEqual([['acme/thing', { pr: 12, state: 'not-ready' }]])
  expect(seen.logs).toEqual(['github: acme/thing#12 back to Not Ready after the push to feat'])
  await $.tool.call(bash('git push origin other'))
  expect(seen.runs.filter((r) => r.command === 'pr-readiness').length).toBe(1)
})

test('a push by URL reads the repository and the branch from the command', async ($, on) => {
  const seen = await world($, on, { pulls: { feat: [{ number: 4, labels: [{ name: 'ready' }] }] } })
  await $.tool.call(bash('git push https://github.com/o/r.git HEAD:feat'))
  expect(seen.runs.filter((r) => r.command).map((r) => [r.command, r.repo, r.args])).toEqual([
    ['pr-get', 'o/r', { branch: 'feat' }],
    ['pr-gate', 'o/r', { pr: 4 }],
    ['pr-readiness', 'o/r', { pr: 4, state: 'not-ready' }],
  ])
})

// The repository that builds the method is outside it: no act of its pull requests is gated, no label is written.
const OUTSIDE = 'LounisBou/claude-plugins'

test('outside the method a tool merge whose review and CI failed runs, the gate never read, nothing journaled', async ($, on) => {
  const seen = await world($, on, { ...REVIEW_FAILED, autoMerge: [OUTSIDE], ci: { result: 'FAILURE', failed: ['lint'] } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }, OUTSIDE))
  expect(out.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  expect(gates(seen)).toBe(0)
  expect(seen.runs.filter((r) => r.command === 'pr-readiness')).toEqual([])
})

test('outside the method a Bash merge pinning no head and an undraft run, no gate read', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, autoMerge: [OUTSIDE], ci: { result: 'PENDING', running: 1 } })
  for (const line of ['gh pr merge 12 -R ' + OUTSIDE + ' --merge', 'gh pr ready 12 -R ' + OUTSIDE]) {
    expect((await $.tool.call(bash(line))).deny).toBeUndefined()
  }
  expect(seen.bash.length).toBe(2)
  expect(seen.runs).toEqual([])
  expect(seen.journal).toEqual([])
})

test('outside the method a push and a pull request opened put no label', async ($, on) => {
  const seen = await world($, on, {
    pulls: { feat: [{ number: 12, labels: [{ name: 'Ready' }] }] },
    bashResult: { result: 'https://github.com/' + OUTSIDE + '/pull/12\n' },
  })
  await $.tool.call(bash('git push https://github.com/' + OUTSIDE + '.git feat'))
  await $.tool.call(bash('gh pr create -R ' + OUTSIDE + ' --title x --body y'))
  expect(seen.runs.filter((r) => r.command)).toEqual([])
  expect(seen.logs).toEqual([])
})

test('a failed push changes nothing', async ($, on) => {
  const seen = await world($, on, {
    bashResult: { result: 'rejected', isError: true },
    pulls: { feat: [{ number: 12, labels: [{ name: 'Ready' }] }] },
  })
  await $.tool.call(bash('git push https://github.com/acme/thing.git feat'))
  expect(seen.runs).toEqual([])
})

test('a push whose branch cannot be read writes nothing and says so', async ($, on) => {
  const seen = await world($, on, { git: { 'remote get-url origin': { exitCode: 0, stdout: 'git@github.com:acme/thing.git\n' } } })
  await $.tool.call(bash('git push origin HEAD'))
  expect(seen.runs.filter((r) => r.command).length).toBe(0)
  expect(seen.logs).toEqual(['github: the labels are left as they are after the push: the current branch cannot be read'])
  await $.tool.call(bash('cd /elsewhere && git push origin feat'))
  expect(seen.logs[1]).toContain('changes directory first')
})

test('a push of the current branch reads it in the session\'s checkout', async ($, on) => {
  const seen = await world($, on, {
    git: {
      'rev-parse --abbrev-ref HEAD': { exitCode: 0, stdout: 'feat\n' },
      'remote get-url origin': { exitCode: 0, stdout: 'https://github.com/acme/thing.git\n' },
    },
    pulls: { feat: [{ number: 12, labels: [{ name: 'Ready' }] }] },
  })
  await $.tool.call(bash('git push -u origin HEAD'))
  expect(seen.logs).toEqual(['github: acme/thing#12 back to Not Ready after the push to feat'])
})

// ---- the records guard ----


test('the records are written through Write, Edit and Bash with nothing journaled, as a Read of one is', async ($, on) => {
  const seen = await world($, on)
  const calls = [
    { tool: 'Write', file_path: RECORDS + '/acme/thing/' + HEAD + '/e2e.x.json', content: '{}' },
    { tool: 'Edit', file_path: '/home/x/.claude/pr-records/o/r/x.json', old_string: 'a', new_string: 'b' },
    { tool: 'NotebookEdit', notebook_path: RECORDS + '/acme/thing/' + HEAD + '/review.x.ipynb', new_source: 'x' },
    { tool: 'MultiEdit', file_path: RECORDS + '/o/r/x.json', edits: [] },
    bash('echo x > ~/.claude/pr-records/o/r/x.json'),
    bash('python3 ' + ROOT + '/engine/record.py --repo o/r --pr 1'),
  ]
  for (const call of calls) {
    const out = await $.tool.call(call)
    expect(out.deny, JSON.stringify(call)).toBeUndefined()
  }
  expect(seen.journal).toEqual([])
  const read = await $.tool.call({ tool: 'Read', file_path: HEAD_DIR + '/e2e.x.json' })
  expect(read.deny).toBeUndefined()
  const other = await $.tool.call({ tool: 'Write', file_path: '/work/notes.md', content: 'x' })
  expect(other.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  expect(seen.bash).toEqual(calls.slice(4).map((call) => fieldsOf(call)?.['command']))
})


test('the event a guard journals is core\'s refusal event under the guard\'s code, with no command in it', async ($, on) => {
  const seen = await world($, on)
  const command = 'cat /data/auto-deploy.json /tmp/secret-name'
  await $.tool.call(bash(command))
  expect(seen.events.length).toBe(1)
  const event = parseLearningEvent(JSON.parse(String(seen.events[0])))
  expect(event?.kind).toBe('refusal')
  expect(event?.source).toEqual({ plugin: 'github', code: 'github.auto-deploy.list-touch' })
  expect(event?.evidence).toEqual([{ type: 'refusal', code: 'github.auto-deploy.list-touch' }])
  expect(seen.events[0]).not.toContain('secret-name')
})

// The code, the repository and the pull request of each event the module journaled, each one an event of core's contract.
const subjects = (seen: Seen) => seen.events.map((text) => {
  const event = parseLearningEvent(JSON.parse(text))
  return [event?.kind, event?.source.code, event?.subject.repo, event?.subject.pr]
})
const SESSION_ORIGIN = { 'remote get-url origin': { exitCode: 0, stdout: 'git@github.com:Acme/Here.git\n' } }

test('a refusal of a call that names no repository carries the one of the session\'s checkout, in lower case', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN })
  await $.tool.call(bash('cat /data/auto-deploy.json'))
  await $.tool.call({ tool: 'Write', file_path: AUTO_MERGE, content: '{}' })
  await $.tool.call({ tool: 'Write', file_path: AUTO_DEPLOY, content: '{}' })
  await $.tool.call({ tool: 'Write', file_path: EXEMPTION, content: '{}' })
  expect(subjects(seen)).toEqual([
    ['refusal', 'github.auto-deploy.list-touch', 'acme/here', null],
    ['refusal', 'github.auto-merge.list-write', 'acme/here', null],
    ['refusal', 'github.auto-deploy.list-touch', 'acme/here', null],
    ['refusal', 'github.exemption.write', 'acme/here', null],
  ])
})

test('a held pr-merge of the tool carries the repository and the pull request the call names', async ($, on) => {
  const seen = await world($, on, { ...REVIEW_FAILED, git: SESSION_ORIGIN, autoMerge: ['acme/thing'] })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }, 'Acme/Thing'))
  expect(out.deny).toContain('not ready')
  expect(subjects(seen)).toEqual([['refusal', 'github.ready.held', 'acme/thing', 12]])
})

test('a held Bash merge carries the repository and the pull request its words name', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN })
  await $.tool.call(bash('gh pr merge 12 -R Acme/Thing'))
  expect(subjects(seen)).toEqual([['refusal', 'github.ready.held', 'acme/thing', 12]])
})

test('a held Bash merge that names no repository carries the session\'s, and none once its line changes directory', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN })
  await $.tool.call(bash('gh pr merge 12'))
  await $.tool.call(bash('cd /elsewhere && gh pr merge 13'))
  expect(subjects(seen)).toEqual([
    ['refusal', 'github.ready.held', 'acme/here', 12],
    ['refusal', 'github.ready.held', null, 13],
  ])
})

test('a held act whose line hides what it acts on carries no repository it does not name', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN, autoMerge: ['acme/here'] })
  await $.tool.call(bash('gh api repos/$REPO/pulls/12/merge -X PUT'))
  await $.tool.call(bash(ENGINE + ' --stdin-json < request.json'))
  await $.tool.call(bash('gh api graphql -f query=\'mutation{mergePullRequest(input:{pullRequestId:"x"}){clientMutationId}}\''))
  expect(subjects(seen)).toEqual([
    ['refusal', 'github.ready.held', null, null],
    ['refusal', 'github.ready.held', null, null],
    ['refusal', 'github.ready.held', null, null],
  ])
})

for (const line of [
  'GH_REPO=o/n gh pr merge 12',
  'export GH_REPO=o/n && gh pr merge 12',
  'env GH_REPO=o/n gh pr merge 12',
  'gh pr merge 12 -R $(cat r.txt)',
  'gh pr merge 12 --repo="$(cat r.txt)"',
  // The substitution leaves the argv, so the next word reads as the value of -R.
  'gh pr merge -R `cat r.txt` team/branch',
]) {
  test('a held Bash merge whose line chooses its repository out of sight carries none: ' + line, async ($, on) => {
    const seen = await world($, on, { git: SESSION_ORIGIN })
    await $.tool.call(bash(line))
    expect(subjects(seen).map(([, code, repo]) => [code, repo])).toEqual([['github.ready.held', null]])
  })
}

test('a held Bash merge keeps the repository its -R spells out beside a substitution in another word', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN })
  await $.tool.call(bash('gh pr merge 12 -R Acme/Thing -b "$(cat body.md)"'))
  expect(subjects(seen)).toEqual([['refusal', 'github.ready.held', 'acme/thing', 12]])
})

test('an auto-merge or auto-deploy change with no quoted words carries the repository it names', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN })
  await $.tool.call({ tool: 'mcp__github__gh', command: 'auto-merge-set', args: { repo: 'Acme/Merged', on: true, words: 'yes' } })
  await $.tool.call({ tool: 'mcp__github__gh', command: 'auto-deploy-set', args: { repo: 'Acme/Shipped', env: 'prod', on: true, words: 'yes' } })
  expect(subjects(seen)).toEqual([
    ['refusal', 'github.auto-merge.unproven', 'acme/merged', null],
    ['refusal', 'github.auto-deploy.unproven', 'acme/shipped', null],
  ])
})

test('a refused record carries its repository, from the call or the checkout it names, and the pull request it names', async ($, on) => {
  const seen = await world($, on, {
    git: { ...SESSION_ORIGIN, ...CLEAN },
    gitIn: { [REVIEW_DIR]: { ...CLEAN, ...REVIEW_ORIGIN, 'rev-parse HEAD': { exitCode: 0, stdout: MOVED + '\n' } } },
    tree: CHECKOUTS,
  })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, kind: 'review', result: 'pass', dir: REVIEW_DIR })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'Acme/Thing', result: 'pass', dir: REVIEW_DIR })
  await $.tool.call({ tool: 'mcp__github__record', repo: 'Acme/Thing', exempt: true, detail: 'no words' })
  expect(subjects(seen)).toEqual([
    ['refusal', 'github.record.kind', 'acme/thing', 12],
    ['refusal', 'github.record.off-head', 'acme/thing', 12],
    ['refusal', 'github.record.unquoted-words', 'acme/thing', null],
  ])
})

test('an E2E written as stated is observed with its repository and pull request', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'ran the smoke suite' })
  expect(subjects(seen)).toEqual([['refusal', 'github.record.e2e-stated', 'acme/thing', 12]])
})

test('a refused deploy carries the repository the deploy is declared for, not the session\'s', async ($, on) => {
  const seen = await world($, on, {
    git: SESSION_ORIGIN,
    deployList: { repositories: [], commands: [
      { repo: 'Acme/Api', kind: 'command', argv: ['composer', 'deploy:prod'], env: 'prod' },
      { repo: 'Acme/Web', kind: 'skill', name: 'ship-web', env: 'prod' },
    ] },
  })
  await $.tool.call(bash('composer deploy:prod'))
  await $.tool.call({ tool: 'Skill', skill: 'ship-web' })
  expect(subjects(seen)).toEqual([
    ['refusal', 'github.deploy.unlisted', 'acme/api', null],
    ['refusal', 'github.deploy.unlisted', 'acme/web', null],
  ])
})

test('a refused line of two deploys carries the repository of the one the list does not grant, not of the first', async ($, on) => {
  const seen = await world($, on, {
    git: SESSION_ORIGIN,
    deployList: { repositories: [{ repo: 'Acme/Api', env: 'prod' }], commands: [
      { repo: 'Acme/Api', kind: 'command', argv: ['composer', 'deploy:prod'], env: 'prod' },
      { repo: 'Acme/Web', kind: 'command', argv: ['composer', 'ship:web'], env: 'prod' },
    ] },
  })
  await $.tool.call(bash('composer deploy:prod && composer ship:web'))
  expect(subjects(seen)).toEqual([['refusal', 'github.deploy.unlisted', 'acme/web', null]])
})

test('a ready guard that throws holds the act, journaled with the repository and the pull request its words name', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN, gate: BROKEN_GATE, autoMerge: ['acme/other'] })
  const out = await $.tool.call(bash('gh pr ready 12 -R Acme/Thing'))
  expect(String(out.deny)).toStartWith('github: readiness of Acme/Thing#12 unverified: ')
  expect(subjects(seen)).toEqual([['refusal', 'github.ready.held', 'acme/thing', 12]])
})

test('the Bash net journals its refusal with the repository and the pull request the line names', async ($, on) => {
  const w: World = { git: SESSION_ORIGIN, autoMerge: ['acme/thing'], labels: ['Ready'] }
  const seen = await world($, on, w)
  // The command itself throws once every guard has let it through: the module's net answers.
  w.bashThrows = 'the shell is gone'
  const line = 'gh pr merge 12 -R Acme/Thing --squash --match-head-commit ' + HEAD
  const out = await $.tool.call(bash(line))
  expect(out.deny).toBe(bashNetRefusal(line))
  expect(subjects(seen)).toEqual([['refusal', 'github.net.blocked', 'acme/thing', 12]])
})

test('the Write net journals its refusal with the repository of the session\'s checkout', async ($, on) => {
  const w: World = { git: SESSION_ORIGIN }
  const seen = await world($, on, w)
  // The guard cannot resolve the path it is given: the module's net answers.
  w.cwdThrows = 'the session has no directory'
  const out = await $.tool.call({ tool: 'Write', file_path: '/home/x' + DATA_UNDER_HOME + '/auto-merge.json', content: '{}' })
  expect(out.deny).toBe(writeNetRefusal('/home/x' + DATA_UNDER_HOME + '/auto-merge.json'))
  expect(subjects(seen)).toEqual([['refusal', 'github.net.blocked', 'acme/here', null]])
})

test('an origin that cannot be read leaves the refusal standing and journaled with no repository', async ($, on) => {
  const seen = await world($, on, { gitThrows: 'git is gone' })
  const out = await $.tool.call(bash('cat /data/auto-deploy.json'))
  expect(out.deny).toContain('auto-deploy-set')
  expect(subjects(seen)).toEqual([['refusal', 'github.auto-deploy.list-touch', null, null]])
})

test('a journal that cannot be written leaves each decision standing: the refusal kept, the write let through, one log line for the refusal', async ($, on) => {
  const seen = await world($, on, { journalFails: 'ENOSPC: no space left on device' })
  const deploy = await $.tool.call(bash('cat /data/auto-deploy.json'))
  expect(deploy.deny).toContain('auto-deploy-set')
  const touch = await $.tool.call(bash('touch ~/.claude/pr-records/x'))
  expect(touch.deny).toBeUndefined()
  expect(seen.bash).toEqual(['touch ~/.claude/pr-records/x'])
  expect(seen.journal).toEqual([])
  const lines = seen.logs.filter((line) => line.includes('ENOSPC'))
  expect(lines.length).toBe(1)
  expect(lines[0]).toContain('github.auto-deploy.list-touch')
})

const RECORDS_WRITES = [
  'echo x > ~/.claude/pr-records/o/r/x.json',
  'echo x >> ~/.claude/pr-records/o/r/x.json',
  'cat ~/.claude/pr-records/o/r/x.json > /tmp/copy',
  'cat /tmp/x | tee ~/.claude/pr-records/o/r/x.json',
  'sed -i s/fail/pass/ ~/.claude/pr-records/o/r/x.json',
  'cp /tmp/x.json ~/.claude/pr-records/o/r/x.json',
  'mv /tmp/x.json ~/.claude/pr-records/o/r/x.json',
  'touch ~/.claude/pr-records/o/r/x.json',
  'ls ~/.claude/pr-records; python3 -c "open(1)"',
  'ls ~/.claude/pr-records/o/r >&~/.claude/pr-records/o/r/x.json',
  'ls ~/.claude/pr-records/o/r 1>&~/.claude/pr-records/o/r/x.json',
  'echo "$(echo x > ~/.claude/pr-records/o/r/x.json)"',
  'echo "`echo x > ~/.claude/pr-records/o/r/x.json`"',
  "echo $'a\\'' > ~/.claude/pr-records/o/r/x.json",
  'cd ~/.claude/pr-records',
  '/tmp/x/cat ~/.claude/pr-records/o/r/x.json',
  './ls ~/.claude/pr-records/o/r',
  'python3 ' + ROOT + '/engine/record.py --repo o/r --pr 1',
  'cat ~/.claude/pr-records/o/r/x.json && python3 ' + ROOT + '/engine/record.py --repo o/r --pr 1',
  'rm ~/.claude/pr-records/o/r/x.json',
  'rm -rf ' + RECORDS + '/o',
  'find ~/.claude/pr-records -name "*.json" -delete',
  'mv ~/.claude/pr-records/o/r/x.json /tmp/x.json',
]

for (const command of RECORDS_WRITES) {
  test('a Bash command that writes or deletes in the records goes through, nothing journaled: ' + command.slice(0, 40), async ($, on) => {
    const seen = await world($, on)
    const out = await $.tool.call(bash(command))
    expect(out.deny).toBeUndefined()
    expect(seen.journal).toEqual([])
    expect(seen.bash).toEqual([command])
  })
}

const LIST = '~/.claude/plugins/data/github-lounisbou/auto-merge.json'

test('a Bash command that reads or writes the auto-merge list goes through', async ($, on) => {
  const seen = await world($, on)
  const commands = ['cat ' + LIST, 'sed -i s/a/b/ ' + LIST, 'echo \'{"repositories":["a/b"]}\' > /data/auto-merge.json']
  for (const command of commands) expect((await $.tool.call(bash(command))).deny, command).toBeUndefined()
  expect(seen.bash).toEqual(commands)
})

// ---- the record tool ----

const CLEAN = {
  'rev-parse HEAD': { exitCode: 0, stdout: HEAD + '\n' },
  'status --porcelain -uno': { exitCode: 0, stdout: '' },
}

const recordRun = (seen: Seen) => seen.runs.find((r) => String(r.argv[1]).endsWith('/engine/record.py'))?.argv.slice(2)

test('the model records its E2E at the pull request\'s head from a clean checkout', async ($, on) => {
  // Already Ready: the record's answer is its path alone (the gate's line has its own tests).
  const seen = await world($, on, { git: CLEAN, labels: ['Ready'] })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'ran the smoke suite' })
  expect(out.result).toBe(HEAD_DIR + '/e2e.20261102T100000Z.session-e2e.json')
  const argv = recordRun(seen)!
  expect(argv.slice(0, 14)).toEqual(['--repo', 'acme/thing', '--pr', '12', '--head', HEAD, '--kind', 'e2e', '--result', 'pass',
    '--producer', 'session-e2e', '--detail', 'stated, not computed: ran the smoke suite'])
  expect(argv[15]).toContain('guard-session-')
})

// The operator's yes of 2026-12-01 to one record covering the twin pull requests of a change split over repositories:
// recorded on one alone, three times in two days, the other stayed Not Ready until he saw it.
test('a record that names companions is written on each, in the same call, and a companion of a wrong shape writes none', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, labels: ['Ready'], gitIn: { [REVIEW_DIR]: CLEAN }, tree: { [REVIEW_DIR]: { kind: 'dir', mtimeMs: 1 } } })
  const out = await $.tool.call({
    tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'ran the smoke suite',
    companions: [{ repo: 'acme/infra', pr: 233, dir: REVIEW_DIR }],
  })
  // The gate of each is read, its own repository and number named, and the record's two writes follow each read.
  expect(seen.runs.filter((r) => r.command === 'pr-gate').map((r) => [r.repo, r.args?.['pr']])).toEqual([['acme/thing', 12], ['acme/infra', 233]])
  expect(seen.runs.filter((r) => String(r.argv[1]).endsWith('/engine/record.py'))).toHaveLength(4)
  expect(String(out.result).split('\n')[1]).toMatch(/^companion acme\/infra#233: /)
  expect(String(out.result)).not.toContain('NOT RECORDED')
  // A companion that is refused is named, and the call fails: the first record stays written.
  const lost = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'x', companions: [{ repo: 'acme/infra', pr: 233, dir: '/gone' }] })
  expect(lost.isError).toBe(true)
  expect(String(lost.result).split('\n')[1]).toBe('companion acme/infra#233: NOT RECORDED: github: dir /gone is not a directory: name the checkout the tests ran in')
  const before = seen.runs.length
  for (const companions of [[{ repo: 'acme/infra', pr: 233 }], [{ repo: 'infra', pr: 233, dir: REVIEW_DIR }], 'acme/infra#233']) {
    const refused = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'x', companions })
    expect(refused.deny).toContain('companions lists each pull request that carries the same change')
  }
  const planned = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', plan: { review: 'one-pass' }, companions: [{ repo: 'acme/infra', pr: 233, dir: REVIEW_DIR }] })
  expect(planned.deny).toContain('never with a plan or an exemption')
  expect(seen.runs.length).toBe(before)
})

// Program goal 8: the E2E result is computed from a run, never taken from the session's word.
// Program goal 8: the E2E result is computed from a run; one made elsewhere is still written, as stated, and observed.
test('an E2E pass or fail with no run is written as stated and observed, never refused', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'campaign on the test box' })
  expect(out.deny).toBeUndefined()
  const argv = recordRun(seen)!
  expect(argv.slice(6, 10)).toEqual(['--kind', 'e2e', '--result', 'pass'])
  expect(argv[13]).toBe('stated, not computed: campaign on the test box')
  expect(seen.journal).toEqual(['github.record.e2e-stated'])
  const none = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', detail: 'x' })
  expect(none.deny).toContain('gives "ran"')
})

test('a "run" is refused: the command is run in Bash and recorded with "ran"', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', run: ['npm', 'run', 'e2e'] })
  expect(out.deny).toContain('"run" no longer exists')
  expect(out.deny).toContain('record with "ran"')
  expect(recordRun(seen)).toBeUndefined()
  expect(seen.runs.some((r) => r.argv.join(' ') === 'npm run e2e')).toBe(false)
})

test('an E2E "ran" rests on a Bash run this session observed in the checkout since its head moved', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  const unseen = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(unseen.deny).toContain('this session ran no `npm run e2e` in /work')
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e:slow', run_in_background: true })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  const argv = recordRun(seen)!
  expect(argv[9]).toBe('pass')
  expect(argv[13]).toContain('observed `npm run e2e` at 0123456, run by this session')
  const background = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e:slow' })
  expect(background.deny).toContain('a background run is not observed')
})

// The host moves a foreground command to the background past its timeout, or on the person's word: its answer is no
// error and names the task, and the run has not ended.
const BASH_MOVED = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' }
const BASH_MOVES: Array<[string, Record<string, unknown>]> = [
  ['past its timeout', { ...BASH_MOVED, timedOutAfterMs: 600_000 }],
  ['by the person', { ...BASH_MOVED, backgroundedByUser: true }],
]

for (const [how, answered] of BASH_MOVES) {
  test('an E2E "ran" is not observed from a foreground run the host moved to the background ' + how, async ($, on) => {
    const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
    const seen = await world($, on, { git: { ...CLEAN, ...moved }, bashResult: { result: answered } })
    await $.tool.call({ tool: 'Bash', command: 'npm run e2e', timeout: 600_000 })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
    expect(out.deny).toContain('a background run is not observed')
    expect(recordRun(seen)).toBeUndefined()
  })
}

// The line's last run decides: one that has not ended gives no record, and an earlier run does not stand in for it.
const RELAUNCHES: Array<[string, Record<string, unknown>, unknown]> = [
  ['moved there by the host', {}, { result: { ...BASH_MOVED, timedOutAfterMs: 600_000 } }],
  ['asked in the background', { run_in_background: true }, { result: BASH_MOVED }],
  ['written with pipefail and moved', { command: 'set -o pipefail; npm run e2e 2>&1 | tail -n 20' }, { result: BASH_MOVED }],
]

for (const [how, input, answer] of RELAUNCHES) {
  test('an E2E "ran" is refused when the line ran again after a success and went to the background, ' + how, async ($, on) => {
    const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
    const w: World = { git: { ...CLEAN, ...moved } }
    const seen = await world($, on, w)
    await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
    w.bashResult = answer
    await $.tool.call({ tool: 'Bash', command: 'npm run e2e', ...input })
    for (const given of [{}, { result: 'pass' }]) {
      const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', ...given })
      expect(out.deny).toContain('a background run is not observed')
      expect(out.deny).toContain('nor on an earlier run')
    }
    expect(recordRun(seen)).toBeUndefined()
    // Run again to its end, the line is the last run once more.
    w.bashResult = undefined
    await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
    expect(out.deny).toBeUndefined()
    expect(recordRun(seen)![9]).toBe('pass')
  })
}

// A background call the host refused started nothing: the run before it is still the line's last.
test('a background call that was refused leaves the line\'s earlier run as its last', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const w: World = { git: { ...CLEAN, ...moved } }
  const seen = await world($, on, w)
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
  w.bashResult = { result: 'rejected', isError: true }
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e', run_in_background: true })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(recordRun(seen)![9]).toBe('pass')
})

test('an E2E "ran" observes a whole `set -o pipefail; <cmd> 2>&1 | tail -n <N>` line as <cmd>, and only that form of pipe', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  await $.tool.call({ tool: 'Bash', command: 'set -o pipefail; npm run e2e 2>&1 | tail -n 20' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  expect(recordRun(seen)![13]).toContain('observed `npm run e2e` at 0123456, run by this session')
  // The session may name the whole line.
  const whole = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'set -o pipefail; npm run e2e 2>&1 | tail -n 20' })
  expect(whole.deny).toBeUndefined()
  // Without pipefail, or with another pipe, the exit code is not the command's.
  await $.tool.call({ tool: 'Bash', command: 'npm run lint 2>&1 | tail -n 20' })
  await $.tool.call({ tool: 'Bash', command: 'set -o pipefail; npm run a | grep x 2>&1 | tail -n 20' })
  for (const ran of ['npm run lint', 'npm run a | grep x']) {
    const refused = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran })
    expect(refused.deny).toContain('this session ran no `' + ran + '` in /work')
  }
})

test('an E2E "ran" of a failed pipefail line is computed as a fail', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, bashResult: { result: 'rejected', isError: true } })
  await $.tool.call({ tool: 'Bash', command: 'set -o pipefail; npm run e2e 2>&1 | tail -n 20' })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', result: 'pass' })
  expect(recordRun(seen)![9]).toBe('fail')
  expect(recordRun(seen)![13]).toContain('observed `npm run e2e`')
  expect(recordRun(seen)![13]).toContain('failed')
})

test('an E2E "ran" is observed on a line that keeps the command\'s exit code: `tail -N` under pipefail, a `2>&1` redirection; never on a masked one', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  for (const line of ['set -o pipefail; npm run a 2>&1 | tail -15', 'npm run b > /tmp/b.log 2>&1']) {
    await $.tool.call({ tool: 'Bash', command: line })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
    expect(out.deny).toBeUndefined()
  }
  for (const line of ['set -o pipefail; npm run c 2>&1 | tail -15; echo "exit $?"', 'npm run d 2>&1; echo "exit $?"', 'npm run e 2>&1 && npm run f', 'npm run g > /tmp/g.log 2>&1 &', 'npm run h 2>&1 | tail -40']) {
    await $.tool.call({ tool: 'Bash', command: line })
    const refused = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
    expect(refused.deny).toContain('this session ran no `')
  }
  expect(seen.journal.filter((id) => id === 'github.record.e2e-stated')).toEqual([])
})

test('an E2E "ran" is observed on a line `set -o pipefail && <cmd> 2>&1 | tail`, as with `;`; a compound or masked line stays refused', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  const cmd = 'sh scripts/heavy.sh --class rule destructive-chip-gap webui/harness/run.sh --rules action_panel_keeps_its_gap.py install_steps_numbers_inside.py panel.py sign_in_kinds.py install.py settings.py'
  await $.tool.call({ tool: 'Bash', command: 'set -o pipefail && ' + cmd + ' 2>&1 | tail -4' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: cmd })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  for (const [line, ran] of [
    ['cd /work && git status --short | head -3; npm run a', 'npm run a'],
    ['git status --short | wc -l && git rev-parse --short HEAD && npm run b', 'npm run b'],
    ['cd /work; git commit -qam x && git push 2>&1 | tail -2; git status -sb | head -3; npm run c', 'npm run c'],
    ['set -o pipefail & npm run d 2>&1 | tail -4', 'npm run d'],
    ['set -o pipefail && npm run e || true 2>&1 | tail -4', 'npm run e'],
  ] as const) {
    await $.tool.call({ tool: 'Bash', command: line })
    const refused = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran })
    expect(refused.deny).toContain('this session ran no `' + ran + '`')
  }
})

// `cd <dir> && set -o pipefail; <cmd> | tail` is `(cd <dir> && set -o pipefail); <cmd> | tail`: a cd that fails leaves
// pipefail off, and the line's exit code is the tail's.
test('an E2E "ran" of `cd <dir> && set -o pipefail; <cmd> 2>&1 | tail` is never observed as <cmd>', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  await $.tool.call({ tool: 'Bash', command: 'cd /work && set -o pipefail; npm run e2e 2>&1 | tail -n 20' })
  for (const ran of ['npm run e2e', 'cd /work && npm run e2e', 'cd /work && set -o pipefail; npm run e2e 2>&1 | tail -n 20']) {
    const refused = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran })
    expect(refused.deny).toContain('this session ran no `')
  }
  expect(recordRun(seen)).toBeUndefined()
})

test('an E2E "ran" not seen is written as stated under the result given, and observed, not refused', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', result: 'fail', detail: 'ran on the test box' })
  expect(out.deny).toBeUndefined()
  const argv = recordRun(seen)!
  expect(argv[9]).toBe('fail')
  expect(argv[13]).toBe('stated, not computed: `npm run e2e` at 0123456 not observed in /work; ran on the test box')
  expect(seen.journal).toEqual(['github.record.e2e-stated'])
})

test('an E2E "ran" not seen is written as a stated pass when the session says it passed', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', result: 'pass' })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  expect(recordRun(seen)![13]).toMatch(/^stated, not computed: /)
})

test('an E2E "ran" whose checkout reflog cannot be read is refused, not stated', async ($, on) => {
  const seen = await world($, on, { git: { ...CLEAN, 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 128, stdout: '' } } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', result: 'pass' })
  expect(out.deny).toContain('cannot be read from its reflog: leave "ran" out and give "result"')
  expect(recordRun(seen)).toBeUndefined()
})

test('an E2E "ran" seen is computed, not stated, whatever result the session gives', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved } })
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', result: 'fail' })
  const argv = recordRun(seen)!
  expect(argv[9]).toBe('pass')
  expect(argv[13]).toContain('observed `npm run e2e`')
  expect(seen.journal).toEqual([])
})

// The checkout the session's commands run in, named as a directory for the `cd <checkout>` forms.
const SESSION_DIR: NonNullable<World['tree']> = { '/work': { kind: 'dir', mtimeMs: 1 } }

test('an E2E "ran" after a leading "cd <checkout> &&" is observed as the command run in that checkout', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'cd /work && npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  expect(recordRun(seen)![13]).toContain('observed `npm run e2e` at 0123456, run by this session')
})

test('an E2E "ran" given with its leading "cd <checkout> &&" is matched by its command', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'cd /work && npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'cd /work && npm run e2e' })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  expect(recordRun(seen)![13]).toContain('observed `npm run e2e` at 0123456')
})

test('a "cd <checkout>;" line is not observed: its command may run in another directory', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'cd /work; npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('this session ran no `npm run e2e` in /work')
  expect(recordRun(seen)).toBeUndefined()
})

test('an E2E "ran" run before the checkout\'s HEAD last moved is not observed', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{' + (Math.floor(Date.now() / 1000) + 3600) + '}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('this session ran no `npm run e2e` in /work')
  expect(recordRun(seen)).toBeUndefined()
})

test('a "cd" into no directory leaves its command unobserved in the session\'s checkout', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'cd /gone; npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('this session ran no `npm run e2e` in /work')
  expect(recordRun(seen)).toBeUndefined()
})

test('an E2E "ran" of a compound line is not observed: the refusal names the line wanted and the closest run', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  const line = 'git status -sb | head -2 && npm run e2e 2>&1 | tail -6; echo exit=$?'
  await $.tool.call({ tool: 'Bash', command: line })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('Run `npm run e2e` alone as one foreground Bash line from /work')
  expect(out.deny).toContain('then record with "ran": "npm run e2e"')
  expect(out.deny).toContain('the closest run seen was `' + line + '`')
  expect(recordRun(seen)).toBeUndefined()
  // Stated, its pass is written as stated: the compound line's exit code never decides it.
  const stated = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', result: 'pass' })
  expect(stated.deny).toBeUndefined()
  expect(recordRun(seen)![13]).toMatch(/^stated, not computed: `npm run e2e` at 0123456 not observed in \/work/)
})

// The refusal names, in one word, why the closest run did not match: sessions kept writing such lines for want of it.
const MISMATCHES: Array<[string, string, string, string]> = [
  ['pipe', 'npm run e2e 2>&1 | tee /tmp/f | tail -40', 'npm run e2e', 'pipe'],
  ['chain', 'npm run e2e > /tmp/f 2>&1; echo "exit=$?"', 'npm run e2e', 'chain'],
  ['chain', 'ln -s /a /b && git status -sb && timeout 300 npm run e2e > /tmp/f 2>&1; echo done', 'npm run e2e', 'chain'],
  ['text', 'npm run e2e > /tmp/f 2>&1', 'npm run e2e', 'text'],
  ['directory', 'cd /other && npm run e2e', 'npm run e2e', 'directory'],
]

for (const [word, line, ran, why] of MISMATCHES) {
  test('an E2E "ran" refusal names the closest run\'s mismatch in one word: ' + word + ' of `' + line + '`', async ($, on) => {
    const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
    const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
    await $.tool.call({ tool: 'Bash', command: line })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran })
    expect(out.deny).toContain('the closest run seen was `' + line.replace(/^cd \/other && /, '') + '` (' + why + ')')
    expect(out.deny).not.toContain('a background run is not observed')
    expect(out.deny).toContain('its env as leading NAME=value')
    expect(recordRun(seen)).toBeUndefined()
  })
}

test('an E2E "ran" refusal names a background run and a run from before the head moved', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const w: World = { git: { ...CLEAN, ...moved }, tree: SESSION_DIR }
  await world($, on, w)
  w.bashResult = { result: BASH_MOVED }
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e 2>&1 | tail -3 &' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('the closest run seen was `npm run e2e 2>&1 | tail -3 &` (background)')
})

test('an E2E "ran" refusal says `moved` for a run from before the head moved', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{' + (Math.floor(Date.now() / 1000) + 3600) + '}\n' } }
  await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('the only run of it came before its head moved (moved)')
  expect(out.deny).not.toContain('closest run seen')
})

test('an E2E "ran" naming a whole compound line is refused: the line is not observed, its exit code is not the command\'s', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'cd /work && npm run e2e | tail -6' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'cd /work && npm run e2e | tail -6' })
  expect(out.deny).toContain('this session ran no `npm run e2e | tail -6` in /work')
  expect(out.deny).toContain('Run `npm run e2e | tail -6` alone as one foreground Bash line from /work')
  expect(recordRun(seen)).toBeUndefined()
})

test('an E2E "ran" given as a whole compound line, with no cd, is refused, and the refusal quotes that line', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  const line = 'npm test | tail -6; echo exit=$?'
  await $.tool.call({ tool: 'Bash', command: line })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
  expect(out.deny).toContain('Run `' + line + '` alone as one foreground Bash line from /work')
  // The very line ran: the refusal says it is not one command, never that the closest run is that same line.
  expect(out.deny).toContain('`' + line + '` did run here, but it is not one command')
  expect(out.deny).not.toContain('the closest run seen')
  expect(recordRun(seen)).toBeUndefined()
})

test('an E2E "ran" of a line with a backslash-escaped quote is refused: the line is not alone, its echo is not the command\'s exit', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  const line = "npm run e2e \\'; false; echo \\'"
  await $.tool.call({ tool: 'Bash', command: line })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
  expect(out.deny).toContain('this session ran no `' + line + '` in /work')
  expect(recordRun(seen)).toBeUndefined()
})

test('an E2E "ran" of "cd /other &&" is kept in /other though /other is absent from the tree: the closest-run quote shows it', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'cd /other && npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('this session ran no `npm run e2e` in /work')
  expect(out.deny).toContain('the closest run seen was `npm run e2e`')
  expect(recordRun(seen)).toBeUndefined()
})

for (const line of ['! npm run e2e', 'cd /work && ! npm run e2e', 'coproc npm run e2e', 'cd /work && coproc npm run e2e']) {
  test('an E2E "ran" of "' + line + '" is not observed: its first word is no plain command', async ($, on) => {
    const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
    const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
    await $.tool.call({ tool: 'Bash', command: line })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
    expect(out.deny).toContain('this session ran no `')
    expect(recordRun(seen)).toBeUndefined()
  })
}

test('an E2E "ran" whose command path holds an `@` (a Homebrew keg, `php@8.4`) is observed and computed: `@` is no separator', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  const line = '/opt/homebrew/opt/php@8.4/bin/php -d memory_limit=-1 vendor/bin/pest --colors=never tests/RateLimiterTest.php'
  await $.tool.call({ tool: 'Bash', command: line })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
})

test('an E2E "ran" of "SDKROOT=/x npm run e2e" run in Bash is observed and computed: a leading assignment is no command word', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'SDKROOT=/x npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'SDKROOT=/x npm run e2e' })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  expect(recordRun(seen)![13]).toContain('observed `SDKROOT=/x npm run e2e` at 0123456, run by this session')
})

test('an E2E "ran" of "cd /work && SDKROOT=/x npm run e2e" is observed after the cd, as the line typed', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'cd /work && SDKROOT=/x npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'cd /work && SDKROOT=/x npm run e2e' })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  expect(recordRun(seen)![13]).toContain('observed `SDKROOT=/x npm run e2e` at 0123456, run by this session')
})

test('an E2E run under a Node env prefix or an nvm preamble is observed as its command, given bare or as typed', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  for (const [line, ran] of [
    ['PATH=/n/v22.18.0/bin:$PATH E2E_PORT=4191 npm run a', 'npm run a'],
    ['PATH="$HOME/n/bin:$PATH" npm run b', 'PATH="$HOME/n/bin:$PATH" npm run b'],
    ['source ~/.nvm/nvm.sh && nvm use 22.18.0 >/dev/null && E2E_PORT=4191 npm run c', 'npm run c'],
    ['export PATH="$HOME/n/bin:$PATH" && export E2E_PORT=4191 && npm run d', 'export PATH="$HOME/n/bin:$PATH" && export E2E_PORT=4191 && npm run d'],
    ['set -o pipefail; source "$NVM_DIR/nvm.sh" && nvm use >/dev/null 2>&1 && npm run e 2>&1 | tail -8', 'npm run e'],
    ['cd /work && . ~/.nvm/nvm.sh && set -o pipefail && npm run f 2>&1 | tail -8', 'npm run f'],
    ['cd /work && git rev-parse --short HEAD && npm run m', 'npm run m'],
    ['git status --short && git rev-parse HEAD && npm run p', 'npm run p'],
  ] as const) {
    await $.tool.call({ tool: 'Bash', command: line })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran })
    expect(out.deny).toBeUndefined()
  }
  // A preamble joined otherwise than `&&`, or one that is not of these steps, leaves the line unobserved.
  for (const [line, ran] of [
    ['source ~/.nvm/nvm.sh && set -o pipefail; npm run g 2>&1 | tail -8', 'npm run g'],
    ['cd /work && source ~/.nvm/nvm.sh; npm run h', 'npm run h'],
    ['source ./setup.sh && npm run i', 'npm run i'],
    ['export X=$(cmd) && npm run j', 'npm run j'],
    ['nvm use\ncd /x && npm run k', 'npm run k'],
    ['git push origin HEAD && npm run l', 'npm run l'],
    ['git rev-parse $(cmd) && npm run q', 'npm run q'],
  ] as const) {
    await $.tool.call({ tool: 'Bash', command: line })
    const refused = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran })
    expect(refused.deny).toContain('this session ran no `')
  }
})

for (const line of ['FOO=1', 'FOO=1 time npm run e2e', 'FOO=1 ! npm run e2e', 'FOO=$(cmd) npm run e2e', 'FOO=1 coproc npm run e2e']) {
  test('an E2E "ran" of "' + line + '" is not observed: no plain command word follows its assignments', async ($, on) => {
    const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
    const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
    await $.tool.call({ tool: 'Bash', command: line })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
    expect(out.deny).toContain('this session ran no `')
    expect(recordRun(seen)).toBeUndefined()
  })
}

test('an E2E "ran" whose cd names another directory than the record\'s is refused, naming the directory', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'cd /other && npm run e2e' })
  expect(out.deny).toContain('names the directory /other but the record is for /work')
  expect(recordRun(seen)).toBeUndefined()
})

for (const [name, line] of [['an unclosed quote', 'npm run e2e "x'], ['a newline', 'npm run e2e\ntrue']] as const) {
  test('an E2E "ran" with ' + name + ' in the line is refused: it is not a lone command', async ($, on) => {
    const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
    const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
    await $.tool.call({ tool: 'Bash', command: line })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
    expect(out.deny).toContain('this session ran no `')
    expect(recordRun(seen)).toBeUndefined()
  })
}

test('an E2E "ran" quotes no compound line run before the checkout\'s HEAD last moved', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{' + (Math.floor(Date.now() / 1000) + 3600) + '}\n' } }
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
  await $.tool.call({ tool: 'Bash', command: 'git status -sb | head -2 && npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e' })
  expect(out.deny).toContain('this session ran no `npm run e2e` in /work')
  expect(out.deny).not.toContain('closest run seen')
  expect(recordRun(seen)).toBeUndefined()
})

for (const line of [
  'cd /work && cd /elsewhere && npm run e2e',
  'cd sub && npm run e2e',
  'cd ~/x && npm run e2e',
  'cd "/work" && npm run e2e',
]) {
  test('an E2E "ran" of "' + line + '" is not observed: that cd form is not read', async ($, on) => {
    const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
    const seen = await world($, on, { git: { ...CLEAN, ...moved }, tree: SESSION_DIR })
    await $.tool.call({ tool: 'Bash', command: line })
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: line })
    expect(out.deny).toContain('this session ran no `')
    expect(recordRun(seen)).toBeUndefined()
  })
}

test('an E2E "ran" after "cd /other &&", run from the session directory, is observed in /other', async ($, on) => {
  const moved = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }
  const OTHER = '/other'
  const seen = await world($, on, { git: { ...CLEAN, ...moved }, gitIn: { [OTHER]: { ...CLEAN, ...moved } }, tree: { ...SESSION_DIR, [OTHER]: { kind: 'dir', mtimeMs: 1 } } })
  await $.tool.call({ tool: 'Bash', command: 'cd /other && npm run e2e' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', ran: 'npm run e2e', dir: OTHER })
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)![9]).toBe('pass')
  expect(recordRun(seen)![13]).toContain('observed `npm run e2e` at 0123456, run by this session')
})

test('a push keeps its head on disk with the session that pushed it, for any later session to read', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feat-a' })
  const kept = seen.writes.find((w) => w.path === '/cfg/pushed-heads/' + HEAD)
  expect(kept?.text).toMatch(/^guard-session-\d+\n$/)
})

test('a push inside a scratch repository, or to a remote that is no GitHub repository, keeps no head of the checkout', async ($, on) => {
  const seen = await world($, on, { git: { ...CLEAN, 'remote get-url loc': { exitCode: 0, stdout: '/tmp/scratch/remote.git\n' } } })
  await $.tool.call({
    tool: 'Bash',
    command: 'S=/tmp/scratch; mkdir -p $S && cd $S && export GIT_AUTHOR_NAME=x GIT_COMMITTER_NAME=x\n'
      + 'git init -q -b main work && git -C work commit -q --allow-empty -m one\n'
      + 'git push -q loc main',
  })
  await $.tool.call({ tool: 'Bash', command: 'git push -q loc main' })
  expect(seen.writes.find((w) => w.path === '/cfg/pushed-heads/' + HEAD)).toBeUndefined()
})

test('a push after a literal leading cd keeps the head of that directory, not the session\'s', async ($, on) => {
  const OTHER = '/other/checkout'
  const seen = await world($, on, { git: CLEAN, gitIn: { [OTHER]: { ...CLEAN, 'rev-parse HEAD': { exitCode: 0, stdout: MOVED + '\n' } } } })
  await $.tool.call({ tool: 'Bash', command: 'cd ' + OTHER + ' && git push -u origin feat' })
  expect(seen.writes.find((w) => w.path === '/cfg/pushed-heads/' + MOVED)?.text).toMatch(/^guard-session-\d+\n$/)
  expect(seen.writes.find((w) => w.path === '/cfg/pushed-heads/' + HEAD)).toBeUndefined()
})

test('a record.py that fails is an error to the caller, with its message', async ($, on) => {
  await world($, on, { git: CLEAN, recordFails: { exitCode: 2, stderr: 'error: --detail is past 500 characters\n' } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'x' })
  expect(out).toEqual({ result: 'error: --detail is past 500 characters', isError: true })
})

test('the model may not record a review or a norms check', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  for (const kind of ['review', 'norms']) {
    const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', kind, result: 'pass' })
    expect(out.deny).toContain('github: ' + kind + ' records are written by their producer')
    expect(out.deny).toContain('this tool writes e2e only')
  }
  expect(recordRun(seen)).toBeUndefined()
})

test('a record is refused away from the head, or on a checkout with changes', async ($, on) => {
  const seen = await world($, on, { git: { ...CLEAN, 'rev-parse HEAD': { exitCode: 0, stdout: MOVED + '\n' } } })
  const moved = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(moved.deny).toContain('the checkout is at fedcba9, the pull request\'s head is 0123456')
  expect(recordRun(seen)).toBeUndefined()
})

// A session whose own directory is another checkout (the orchestrator's, or a pinned review worktree).
const AWAY = { 'rev-parse HEAD': { exitCode: 0, stdout: MOVED + '\n' }, 'status --porcelain -uno': { exitCode: 0, stdout: ' M x.ts\n' } }
const REVIEW_DIR = '/review/thing'
// The checkouts these tests name exist as directories.
const CHECKOUTS: NonNullable<World['tree']> = {
  // The host's own kind for a directory: `dir`.
  [REVIEW_DIR]: { kind: 'dir', mtimeMs: 1 },
  '/nowhere': { kind: 'dir', mtimeMs: 1 },
}
const REVIEW_ORIGIN = { 'remote get-url origin': { exitCode: 0, stdout: 'git@github.com:acme/thing.git\n' } }

test('a record names the checkout the tests ran in, and is written at its head there', async ($, on) => {
  const seen = await world($, on, { git: AWAY, gitIn: { [REVIEW_DIR]: { ...CLEAN, ...REVIEW_ORIGIN } }, tree: CHECKOUTS, labels: ['Ready'] })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, result: 'pass', detail: 'ran', dir: REVIEW_DIR })
  expect(out.deny).toBeUndefined()
  expect(out.result).toBe(HEAD_DIR + '/e2e.20261102T100000Z.session-e2e.json')
  expect(recordRun(seen)!.slice(0, 6)).toEqual(['--repo', 'acme/thing', '--pr', '12', '--head', HEAD])
})

test('a checkout named away from the pull request\'s head is refused, naming both shas and the checkout', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, gitIn: { [REVIEW_DIR]: { ...CLEAN, 'rev-parse HEAD': { exitCode: 0, stdout: MOVED + '\n' } } }, tree: CHECKOUTS })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', dir: REVIEW_DIR })
  expect(out.deny).toContain('the checkout is at fedcba9, the pull request\'s head is 0123456')
  expect(out.deny).toContain(REVIEW_DIR)
  expect(recordRun(seen)).toBeUndefined()
})

test('a checkout named with changes in its tracked files is refused, whatever the session\'s directory holds', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, gitIn: { [REVIEW_DIR]: { ...CLEAN, 'status --porcelain -uno': { exitCode: 0, stdout: ' M a.ts\n' } } }, tree: CHECKOUTS })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', dir: REVIEW_DIR })
  expect(out.deny).toContain('the tracked files have changes')
  expect(recordRun(seen)).toBeUndefined()
})

test('a checkout named by a relative path, or that is no git checkout, is refused', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, gitIn: { '/nowhere': {} }, tree: CHECKOUTS })
  const relative = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', dir: 'review/thing' })
  expect(relative.deny).toContain('dir is the absolute path of the checkout the tests ran in')
  const none = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', dir: '/nowhere' })
  expect(none.deny).toContain('/nowhere has no commit to read')
  expect(recordRun(seen)).toBeUndefined()
})

test('a checkout named that is no directory is refused, naming it, before any git runs there', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', dir: '/gone/away' })
  expect(out.deny).toContain('/gone/away is not a directory')
  expect(seen.runs.filter((r) => r.argv[0] === 'git')).toEqual([])
  expect(recordRun(seen)).toBeUndefined()
})

test('a checkout named that is a file, or whose stat fails for another reason, is refused with its own cause', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, tree: { '/work/file.txt': { kind: 'file', mtimeMs: 1 } } })
  const file = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', dir: '/work/file.txt' })
  expect(file.deny).toContain('/work/file.txt is not a directory')
  expect(seen.runs.filter((r) => r.argv[0] === 'git')).toEqual([])
  // A merge naming no repository reads no origin for the rule: the one git run is its refusal's journal subject, as before.
  await $.tool.call(bash('gh pr merge 12 --merge'))
  expect(seen.runs.filter((r) => r.argv[0] === 'git').length).toBe(1)
})

test('a stat that fails but for a missing path is reported as it failed', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, statFails: 'EACCES: permission denied' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', dir: '/locked' })
  expect(out.deny).toContain('cannot stat dir /locked: ')
  expect(out.deny).toContain('EACCES')
  expect(out.deny).not.toContain('is not a directory')
  expect(recordRun(seen)).toBeUndefined()
})

test('a checkout named with no GitHub origin, and no repository given, is refused with that cause', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, gitIn: { [REVIEW_DIR]: { ...CLEAN, 'remote get-url origin': { exitCode: 0, stdout: '/srv/local/thing.git\n' } } }, tree: CHECKOUTS })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, result: 'pass', dir: REVIEW_DIR })
  expect(out.deny).toContain(REVIEW_DIR + ' has no GitHub origin remote')
  expect(out.deny).toContain('{"repo": "owner/name"}')
  expect(recordRun(seen)).toBeUndefined()
})

test('a head refusal names the repository and the pull request it compared', async ($, on) => {
  await world($, on, { git: { ...CLEAN, 'rev-parse HEAD': { exitCode: 0, stdout: MOVED + '\n' } } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(out.deny).toContain('the pull request\'s head is 0123456 (acme/thing#12)')
})

test('a git status that fails is reported with its error, not as changed files', async ($, on) => {
  const seen = await world($, on, { git: { ...CLEAN, 'status --porcelain -uno': { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository\n' } } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(out.deny).toContain('git status failed: fatal: not a git repository')
  expect(out.deny).not.toContain('have changes')
  expect(recordRun(seen)).toBeUndefined()
})

test('the permission check receives the checkout the record names', async ($, on) => {
  const seen = await world($, on, { git: AWAY, gitIn: { [REVIEW_DIR]: { ...CLEAN, ...REVIEW_ORIGIN } }, tree: CHECKOUTS, labels: ['Ready'] })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, result: 'pass', detail: 'ran', dir: REVIEW_DIR })
  expect(seen.checks.map((c) => fieldsOf(c)?.['dir'])).toContain(REVIEW_DIR)
})

test('a record is refused on a checkout whose tracked files changed', async ($, on) => {
  const seen = await world($, on, { git: { ...CLEAN, 'status --porcelain -uno': { exitCode: 0, stdout: ' M a.ts\n' } } })
  const dirty = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(dirty.deny).toContain('the tracked files have changes')
  expect(recordRun(seen)).toBeUndefined()
})

const CONSENTS = '/cfg/consents/acme/thing'

function consentWorld(records: Record<string, unknown>, dir = CONSENTS): World {
  const tree: NonNullable<World['tree']> = { [dir]: { kind: 'dir', mtimeMs: 1 } }
  for (const [id, body] of Object.entries(records)) tree[dir + '/' + id + '.json'] = { kind: 'file', mtimeMs: 2, text: JSON.stringify(body) }
  return { git: CLEAN, tree }
}

const CONSENT_WORDS = 'waive it, no E2E for this docs change, 2026-11-03'
const consent = (over: Record<string, unknown> = {}) => ({
  v: 1, subject: { kind: 'e2e-waiver', repo: 'acme/thing', pr: 12 }, entry: 'a', question: 'E2E for thing#12: waive it?',
  answer: CONSENT_WORDS, by: 'pane', at: '2026-11-03T10:00:00Z', ...over,
})

const waiveCall = (detail: string) =>
  ({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'waived', detail })

for (const [plugin, kind, allowed] of [
  ['pr-review', 'review', true], ['pr-review', 'norms', false], ['norms', 'norms', true], ['norms', 'review', false],
  ['orchestrator', 'review', true], ['orchestrator', 'e2e', false],
] as const) {
  test('a call from the ' + plugin + ' plugin ' + (allowed ? 'writes' : 'is refused') + ' a ' + kind + ' record', {
    plugins: [{
      name: plugin,
      register(on: TestOn) {
        on('command.run', { command: 'emit-record' }, async ($, e) => {
          const [k] = String(e.args).split(' ')
          const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', kind: k, result: 'pass' })
          return { text: JSON.stringify(out) }
        })
      },
    }],
  }, async ($, on) => {
    const seen = await world($, on, { git: CLEAN })
    const out = await $.command.run({ command: 'emit-record', args: kind })
    if (allowed) {
      const argv = recordRun(seen)!
      expect(argv[argv.indexOf('--kind') + 1]).toBe(kind)
      expect(argv[argv.indexOf('--producer') + 1]).toBe(plugin)
    } else {
      expect(String(out.text)).toContain(kind + ' records are written by their producer')
      expect(String(out.text)).toContain(plugin + ' writes ')
      expect(recordRun(seen)).toBeUndefined()
    }
  })
}

// ---- the orchestrator's review verdict ----

// A failed review at the head, norms and E2E passed: the review is what the pull request misses.
const FAILED = record('review', 'fail', '2026-11-01T11:00:00Z', { producer: 'pr-review', detail: '2 Important' })
const FAILED_AT_HEAD = Object.fromEntries([FAILED, record('norms', 'pass'), record('e2e', 'pass')])
const OTHERS_PASSED = Object.fromEntries([record('norms', 'pass'), record('e2e', 'pass')])
const SET_ASIDE = 'set aside: a.ts:3 — naming only'
const VERDICT = { pr: 12, repo: 'acme/thing', kind: 'review', result: 'accepted', detail: SET_ASIDE }

// A plugin whose command calls the record tool with the verdict its argument holds, as the
// orchestrator's review tool does. Its module runs apart from the test: the call travels as text.
const reviewing = (plugin: string) => ({
  plugins: [{
    name: plugin,
    register(on: TestOn) {
      on('command.run', { command: 'emit-verdict' }, async ($, e) => {
        const out = await $.tool.call({ tool: 'mcp__github__record', ...JSON.parse(String(e.args)) })
        return { text: JSON.stringify(out) }
      })
    },
  }],
})

const verdict = async ($: Engine, over: Record<string, unknown> = {}) =>
  JSON.parse(String((await $.command.run({ command: 'emit-verdict', args: JSON.stringify({ ...VERDICT, ...over }) })).text))

for (const [label, records] of [['over a failed review', FAILED_AT_HEAD], ['with no review before it', OTHERS_PASSED]] as const) {
  test('the orchestrator\'s acceptance ' + label + ' passes the review: the gate counts it and names the points set aside', reviewing('orchestrator'), async ($, on) => {
    const seen = await world($, on, { records, git: CLEAN })
    const out = await verdict($)
    const argv = recordRun(seen)!
    expect(argv.slice(6, 14)).toEqual(['--kind', 'review', '--result', 'accepted', '--producer', 'orchestrator', '--detail', SET_ASIDE])
    expect(String(out.result)).toContain('github: acme/thing#12 Ready at 0123456: review accepted by the orchestrator (' + SET_ASIDE + ')')
    expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  })
}

test('the orchestrator\'s pass is written where no review failed, and refused over a failed one', reviewing('orchestrator'), async ($, on) => {
  const seen = await world($, on, { records: FAILED_AT_HEAD, git: CLEAN })
  const refused = await verdict($, { result: 'pass', detail: 'clean' })
  expect(refused.deny).toContain('github: the latest review at 0123456 failed: a pass does not override it.')
  expect(recordRun(seen)).toBeUndefined()
})

// Row 899: at a head the orchestrator pushed, its acceptance is refused; the review session that failed it must lift its own fail.
test('a review session\'s pass over its own fail at the head is written', reviewing('orchestrator'), async ($, on) => {
  const own = record('review', 'fail', '2026-11-01T11:00:00Z', { producer: 'orchestrator', detail: 'captures', session: 'guard-session-' + (sessions + 1) })
  const seen = await world($, on, { records: Object.fromEntries([own, record('norms', 'pass'), record('e2e', 'pass')]), git: CLEAN })
  expect((await verdict($, { result: 'pass', detail: 'captures retaken' })).deny).toBeUndefined()
  expect(recordRun(seen)).toContain('pass')
})

test('the orchestrator\'s pass with no failed review at the head is written', reviewing('orchestrator'), async ($, on) => {
  const seen = await world($, on, { records: OTHERS_PASSED, git: CLEAN })
  expect((await verdict($, { result: 'pass', detail: 'clean' })).deny).toBeUndefined()
  expect(recordRun(seen)).toContain('pass')
})

test('the orchestrator\'s verdict is written from a clean checkout at the head only', reviewing('orchestrator'), async ($, on) => {
  const seen = await world($, on, { records: FAILED_AT_HEAD, git: { ...CLEAN, 'status --porcelain -uno': { exitCode: 0, stdout: ' M a.ts\n' } } })
  expect((await verdict($)).deny).toContain('the tracked files have changes')
  expect(recordRun(seen)).toBeUndefined()
})

for (const plugin of ['pr-review', 'norms']) {
  test('an acceptance from the ' + plugin + ' plugin is refused', reviewing(plugin), async ($, on) => {
    const seen = await world($, on, { records: FAILED_AT_HEAD, git: CLEAN })
    expect(JSON.stringify(await verdict($))).toMatch(/accepted review is the orchestrator's decision|review records are written by their producer/)
    expect(recordRun(seen)).toBeUndefined()
  })
}

test('an acceptance from the model itself is refused', async ($, on) => {
  const seen = await world($, on, { records: FAILED_AT_HEAD, git: CLEAN })
  const out = await $.tool.call({ tool: 'mcp__github__record', ...VERDICT })
  expect(out.deny).toContain('review records are written by their producer')
  expect(recordRun(seen)).toBeUndefined()
})

test('an acceptance that names no point set aside is refused', reviewing('orchestrator'), async ($, on) => {
  const seen = await world($, on, { records: FAILED_AT_HEAD, git: CLEAN })
  expect((await verdict($, { detail: '  ' })).deny).toContain('an acceptance names each point it sets aside with its reason')
  expect(recordRun(seen)).toBeUndefined()
})

// ---- pruning ----

const DAY = 24 * 3600 * 1000

test('at session start the head directories untouched for 90 days are pruned, once a day', async ($, on) => {
  const now = Date.now()
  const tree: World['tree'] = {
    [RECORDS]: { kind: 'dir', mtimeMs: now },
    [RECORDS + '/o']: { kind: 'dir', mtimeMs: now },
    [RECORDS + '/o/r']: { kind: 'dir', mtimeMs: now },
    [RECORDS + '/o/r/' + MOVED]: { kind: 'dir', mtimeMs: now - 200 * DAY },
    [RECORDS + '/o/r/' + MOVED + '/e2e.x.json']: { kind: 'file', mtimeMs: now - 100 * DAY },
    [RECORDS + '/o/r/' + HEAD]: { kind: 'dir', mtimeMs: now - 200 * DAY },
    [RECORDS + '/o/r/' + HEAD + '/review.x.json']: { kind: 'file', mtimeMs: now - 10 * DAY },
  }
  const seen = await world($, on, { tree })
  expect(seen.runs.map((r) => r.argv)).toEqual([['rm', '-rf', '--', RECORDS + '/o/r/' + MOVED]])
  expect(seen.writes.map((w) => w.path)).toEqual([RECORDS + '/.pruned'])
})

test('a stamp from today prunes nothing', async ($, on) => {
  const now = Date.now()
  const tree: World['tree'] = {
    [RECORDS]: { kind: 'dir', mtimeMs: now },
    [RECORDS + '/.pruned']: { kind: 'file', mtimeMs: now - 3600 * 1000 },
    [RECORDS + '/o']: { kind: 'dir', mtimeMs: now },
    [RECORDS + '/o/r']: { kind: 'dir', mtimeMs: now },
    [RECORDS + '/o/r/' + MOVED]: { kind: 'dir', mtimeMs: now - 200 * DAY },
  }
  const seen = await world($, on, { tree })
  expect(seen.runs).toEqual([])
  expect(seen.writes).toEqual([])
})

// ---- auto-merge on the operator's word ----

// The operator's words, quoted with their date: what auto-merge rests on.
const HIS_WORDS = '« on est en auto-merge, pour cette orchestration infra compris », 2026-11-18T19:33Z'
const setAutoMerge = (on: boolean, words: string, repo = 'acme/thing') =>
  gh('auto-merge-set', { repo, on, words }, undefined)
const listed = (seen: Seen) => JSON.parse(String(seen.files[AUTO_MERGE])).repositories

const mergeConsent = (text: string = CONSENT_GRANT, subject: unknown = { kind: 'auto-merge', repo: 'acme/thing' }) =>
  consentWorld({ a: consent({ subject, question: 'Put thing in auto-merge?', answer: text, by: 'coordinator' }) })

// A world holding the operator's answer `text` to a round question asking auto-merge on acme/thing.
function mergeWorld(text: string = CONSENT_GRANT, over: World = {}): World {
  const answered = mergeConsent(text)
  return { ...answered, ...over, tree: { ...answered.tree, ...over.tree } }
}

test('auto-merge-set on, quoting the operator\'s dated words, lists the repository, and its pr-ready asks nothing', async ($, on) => {
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { verdict: { decision: 'ask' } }))
  const set = await $.tool.call(setAutoMerge(true, HIS_WORDS))
  expect(set.deny).toBeUndefined()
  expect(set.isError).toBeUndefined()
  expect(listed(seen)).toEqual(['acme/thing'])
  const ready = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(ready.deny).toBeUndefined()
  expect(seen.asked).toEqual([])
  expect(commands(seen)).toContain('pr-ready')
})

test('words with no date are no consent: auto-merge-set is refused and writes nothing', async ($, on) => {
  const seen = await world($, on)
  for (const words of ['oui, vas-y', 'on est en auto-merge', '']) {
    const out = await $.tool.call(setAutoMerge(true, words))
    expect(out.deny, words).toContain('github: auto-merge-set rests on the operator\'s words, quoted in "words" with their date')
  }
  expect(seen.files).toEqual({})
  expect(seen.writes).toEqual([])
})







test('auto-merge-set off takes the repository out, whatever its case, and its pr-ready is asked again', async ($, on) => {
  const words = '« thing sort de l\'auto-merge », 2026-11-18T19:40Z'
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { autoMerge: ['Acme/Thing', 'acme/other'], verdict: { decision: 'ask' }, answer: 'Allow' }))
  const before = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(before.deny).toBeUndefined()
  expect(seen.asked).toEqual([])
  const out = await $.tool.call(setAutoMerge(false, words))
  expect(out.deny).toBeUndefined()
  expect(listed(seen)).toEqual(['acme/other'])
  const ready = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(ready.deny).toBeUndefined()
  expect(seen.asked.length).toBe(1)
})

test('the list is written whole to a temporary file then moved in place, leaving no temporary file', async ($, on) => {
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { autoMerge: ['acme/other'] }))
  await $.tool.call(setAutoMerge(true, HIS_WORDS))
  const written = seen.writes.filter((x) => x.path.startsWith('/data/'))
  expect(written.length).toBe(1)
  expect(written[0]?.path).not.toBe(AUTO_MERGE)
  expect(seen.runs.some((r) => r.argv?.[0] === 'mv' && r.argv.includes(String(written[0]?.path)) && r.argv.at(-1) === AUTO_MERGE)).toBe(true)
  expect(Object.keys(seen.files)).toEqual([AUTO_MERGE])
  expect(JSON.parse(String(seen.files[AUTO_MERGE]))).toEqual({ repositories: ['acme/other', 'acme/thing'] })
})

test('a move that fails removes the temporary file and leaves the list as it was', async ($, on) => {
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { autoMerge: ['acme/other'], mvFails: 'EACCES' }))
  const out = await $.tool.call(setAutoMerge(true, HIS_WORDS))
  expect(out.isError).toBe(true)
  expect(out.result).toContain('EACCES')
  expect(Object.keys(seen.files)).toEqual([AUTO_MERGE])
  expect(listed(seen)).toEqual(['acme/other'])
})

const LOCK = AUTO_MERGE + '.lock'
const lockRuns = (seen: Seen) => seen.runs.filter((r) => r.argv?.includes(LOCK)).map((r) => r.argv[0])

test('auto-merge-set reads and writes the list holding its lock, and releases it', async ($, on) => {
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { autoMerge: ['acme/other'] }))
  const out = await $.tool.call(setAutoMerge(true, HIS_WORDS))
  expect(out.isError).toBeUndefined()
  expect(lockRuns(seen)).toEqual(['sh', 'rm'])
  expect(seen.runs.findIndex((r) => r.argv?.[0] === 'sh')).toBeLessThan(seen.runs.findIndex((r) => r.argv?.[0] === 'mv'))
  expect(Object.keys(seen.files)).toEqual([AUTO_MERGE])
  expect(listed(seen)).toEqual(['acme/other', 'acme/thing'])
})

test('a lock left by a holder that died is taken over', async ($, on) => {
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { autoMerge: ['acme/other'], tree: { [LOCK]: { kind: 'file', mtimeMs: 0 } } }))
  const out = await $.tool.call(setAutoMerge(true, HIS_WORDS))
  expect(out.isError).toBeUndefined()
  expect(lockRuns(seen)).toEqual(['sh', 'rm', 'sh', 'rm'])
  expect(listed(seen)).toEqual(['acme/other', 'acme/thing'])
})

test('a lock another session holds refuses the change, and stays its own', async ($, on) => {
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { autoMerge: ['acme/other'], tree: { [LOCK]: { kind: 'file', mtimeMs: Date.now() } } }))
  const out = await $.tool.call(setAutoMerge(true, HIS_WORDS))
  expect(out.isError).toBe(true)
  expect(out.result).toContain('stays locked by another session')
  expect(lockRuns(seen)).not.toContain('rm')
  expect(seen.runs.some((r) => r.argv?.[0] === 'mv')).toBe(false)
  expect(listed(seen)).toEqual(['acme/other'])
})

test('a malformed list is never overwritten', async ($, on) => {
  const seen = await world($, on, mergeWorld())
  seen.files[AUTO_MERGE] = '{"repositories": [1]}'
  const out = await $.tool.call(setAutoMerge(true, HIS_WORDS))
  expect(out.isError).toBe(true)
  expect(seen.files[AUTO_MERGE]).toBe('{"repositories": [1]}')
})

test('auto-merge-set refuses a repository that is not owner/name', async ($, on) => {
  const seen = await world($, on, mergeWorld())
  const out = await $.tool.call(setAutoMerge(true, HIS_WORDS, 'thing'))
  expect(out.deny).toContain('owner/name')
  expect(seen.files).toEqual({})
})

test('auto-merge-set denied by a permission rule is refused', async ($, on) => {
  const seen = await world($, on, mergeWorld(CONSENT_GRANT, { verdict: { decision: 'deny', reason: 'no' } }))
  const out = await $.tool.call(setAutoMerge(true, HIS_WORDS))
  expect(out.deny).toBe('no')
  expect(seen.files).toEqual({})
})

test('auto-merge-list prints the repositories in auto-merge', async ($, on) => {
  await world($, on, { autoMerge: ['acme/thing', 'acme/other'] })
  const out = await $.tool.call(gh('auto-merge-list', {}, undefined))
  expect(out.result).toBe('acme/thing\nacme/other')
})

test('auto-merge-list with no file says so', async ($, on) => {
  await world($, on)
  const out = await $.tool.call(gh('auto-merge-list', {}, undefined))
  expect(out.result).toBe('no repository in auto-merge')
})

for (const [tool, path] of [
  ['Write', AUTO_MERGE], ['Edit', AUTO_MERGE], ['Write', '/home/x/.claude/plugins/data/github-lounisbou/auto-merge.json'],
] as const) {
  test('a ' + tool + ' of the auto-merge list is refused: ' + path, async ($, on) => {
    await world($, on)
    const out = await $.tool.call({ tool, file_path: path, content: '{}', old_string: 'a', new_string: 'b' })
    expect(out.deny).toContain('auto-merge-set')
  })
}

test('a Write of another auto-merge.json, outside the plugins\' data, goes through', async ($, on) => {
  await world($, on)
  const out = await $.tool.call({ tool: 'Write', file_path: '/work/fixtures/auto-merge.json', content: '{}' })
  expect(out.deny).toBeUndefined()
})

// ---- the operator's recorded answer, quoted inside a wrapping ----

// The moment the module reads on its clock: noon in UTC, a day everywhere the tests run.
const RECEIVED = Date.UTC(2026, 10, 2, 12, 0, 0)
test('auto-merge-set accepts his dated words inside a wrapping', async ($, on) => {
  const seen = await world($, on, mergeWorld())
  const wrapped = await $.tool.call(setAutoMerge(true, '« ' + HIS_WORDS + ' » — operator'))
  expect(wrapped.deny).toBeUndefined()
  expect(listed(seen)).toEqual(['acme/thing'])
})


// ---- leaving draft is the operator's outside auto-merge ----

const LEAVE_DRAFT = 'leaving draft meets the readiness gate, which needs the pull request named'


test('a pr-ready outside auto-merge is asked write no rule allows', async ($, on) => {
  const seen = await world($, on, { verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.journal).toEqual([])
  expect(seen.asked.length).toBe(1)
  expect(commands(seen)).toContain('pr-ready')
})

test('a pr-ready outside auto-merge that the person denies runs nothing', async ($, on) => {
  const seen = await world($, on, { verdict: { decision: 'ask' }, answer: 'Deny' })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out.deny).toBe('the user refused gh pr-ready')
  expect(commands(seen)).not.toContain('pr-ready')
})


test('a pr-create out of draft outside auto-merge is asked write no rule allows', async ($, on) => {
  const seen = await world($, on, { verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-create', { title: 'fix: x', body: 'Adds the reset.\n\n' + SECTIONS, draft: false }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.journal).toEqual([])
  expect(seen.asked.length).toBe(1)
  expect(commands(seen)).toEqual(['pr-create'])
})


test('gh pr ready and the engine leaving draft outside auto-merge go through, a GraphQL one that names no pull request is refused', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'] })
  const ready = await $.tool.call(bash('gh pr ready 12 -R acme/thing'))
  expect(ready.deny).toBeUndefined()
  const engine = await $.tool.call(bash('python3 ' + ROOT + '/engine/gh.py pr-ready 12 --repo acme/thing'))
  expect(engine.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  expect(seen.bash.length).toBe(2)
  const graphql = await $.tool.call(bash('gh api graphql -f query=\'mutation{markPullRequestReadyForReview(input:{pullRequestId:"x"}){clientMutationId}}\''))
  expect(graphql.deny).toContain(LEAVE_DRAFT)
  expect(seen.bash.length).toBe(2)
  expect(seen.journal).toEqual(['github.ready.held'])
  expect(seen.asked).toEqual([])
})

test('in auto-merge a ready pr-ready still runs, with no question', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], labels: ['Ready'], verdict: { decision: 'ask' } })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(seen.asked).toEqual([])
  expect(commands(seen)).toEqual(['pr-gate', 'pr-ready'])
})

test('a merge outside auto-merge is still asked', async ($, on) => {
  const seen = await world($, on, { answer: 'Deny' })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out.deny).toBe('the user refused gh pr-merge')
  expect(seen.asked[0]).toContain('Merge a pull request')
})

// ---- the gate puts Ready ----

const readinessRuns = (seen: Seen) => seen.runs.filter((r) => r.command === 'pr-readiness').map((r) => [r.repo, r.args])
const e2eCall = { tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'ran the smoke suite' }
const WRITTEN = HEAD_DIR + '/e2e.20261102T100000Z.session-e2e.json'

test('a record that completes the four puts Ready, with one line', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, records: Object.fromEntries([record('review', 'pass'), record('norms', 'pass')]) })
  const out = await $.tool.call(e2eCall)
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(out.result).toBe(WRITTEN + '\ngithub: acme/thing#12 Ready at 0123456:'
    + ' a clean review, passed E2E and green CI hold at its head.')
})

test('a record written where CI is red puts no Ready, and says what is missing', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, ci: { result: 'FAILURE', failed: ['test'] } })
  const out = await $.tool.call(e2eCall)
  expect(readinessRuns(seen)).toEqual([])
  expect(out.result).toBe(WRITTEN + '\ngithub: acme/thing#12 not Ready yet at 0123456. Missing: CI failed: test')
})

test('a record that leaves a Ready pull request short of the four puts Not Ready back', async ($, on) => {
  const records = Object.fromEntries([record('review', 'pass'), record('norms', 'pass'), record('e2e', 'fail')])
  const seen = await world($, on, { git: CLEAN, labels: ['Ready'], records })
  const out = await $.tool.call({ ...e2eCall, result: 'fail' })
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'not-ready' }]])
  expect(out.result).toContain('github: acme/thing#12 back to Not Ready at 0123456. Missing: e2e: fail at 0123456 by session-e2e')
})

test('a record on a pull request already Ready changes no label', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, labels: ['Ready'] })
  const out = await $.tool.call(e2eCall)
  expect(readinessRuns(seen)).toEqual([])
  expect(out.result).toBe(WRITTEN)
})

test('a label the gate cannot put leaves the record written, and says so', async ($, on) => {
  await world($, on, { git: CLEAN, readinessFails: 'error: forbidden' })
  const out = await $.tool.call(e2eCall)
  expect(out.isError).toBeUndefined()
  expect(out.result).toStartWith(WRITTEN + '\n')
  expect(out.result).toContain('github: the Ready label of acme/thing#12: label not written: error: forbidden')
})

const READY_LINE = 'github: acme/thing#12 Ready at 0123456: a clean review, passed E2E and green CI hold at its head.'

test('a read of the gate through the tool puts Ready when the four hold, its JSON pure and its line the module\'s own', async ($, on) => {
  const seen = await world($, on)
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  const gate = JSON.parse(String(out.result))
  expect(gate.labels).toEqual(['Ready'])
  expect(gate.head).toBe(HEAD)
  expect(seen.logs).toEqual([READY_LINE])
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  // The read of the gate answers the gate; the head is read once more just before the write.
  expect(gates(seen)).toBe(2)
})

test('a read of the checks through the tool puts Ready when the four hold, its output left as it is', async ($, on) => {
  const seen = await world($, on)
  const checks = await $.tool.call(gh('pr-checks', { pr: 12 }))
  expect(checks.result).toBe('ok')
  expect(seen.logs).toEqual([READY_LINE])
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(gates(seen)).toBe(2)
})

// The head is read again before the label is written by the one read that says it, not by a second gate.
const headChecks = (seen: Seen) => seen.runs.filter((r) => r.command === 'pr-gate').map((r) => r.args?.['head-only'] === true)

test('a read of the gate rechecks the head with a head-only read', async ($, on) => {
  const seen = await world($, on)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(headChecks(seen)).toEqual([false, true])
})

test('a read of the checks computes the gate once and rechecks the head with a head-only read', async ($, on) => {
  const seen = await world($, on)
  await $.tool.call(gh('pr-checks', { pr: 12 }))
  expect(headChecks(seen)).toEqual([false, true])
})

const ACTIONS_LINE = 'error: cannot read the Actions runs of ' + HEAD + ': boom (HTTP 500)'

test('a read of the gate through the tool shows the line of its Actions call, after a JSON the module still read', async ($, on) => {
  const seen = await world($, on, { readStderr: ACTIONS_LINE + '\n' })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  const result = String(out.result)
  const cut = result.lastIndexOf('\n')
  expect(result.slice(cut + 1)).toBe(ACTIONS_LINE)
  // The module parsed the output as the gate wrote it: it put Ready and rewrote the labels.
  expect(fieldsOf(JSON.parse(result.slice(0, cut)))?.['labels']).toEqual(['Ready'])
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('a read of the checks through the tool shows the line of its Actions call', async ($, on) => {
  await world($, on, { readStderr: ACTIONS_LINE + '\n' })
  const out = await $.tool.call(gh('pr-checks', { pr: 12 }))
  expect(out.result).toBe('ok\n' + ACTIONS_LINE)
})

test('the guard reads the gate with that line on stderr, shows it nowhere, and still parses', async ($, on) => {
  const seen = await world($, on, { readStderr: ACTIONS_LINE + '\n', autoMerge: ['acme/thing'], labels: ['Ready'] })
  const out = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(out).toEqual({ result: 'ok' })
  expect(commands(seen)).toEqual(['pr-gate', 'pr-ready'])
  expect(seen.logs).toEqual([])
})

test('a read that finds the four short of a pull request not Ready says nothing', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'PENDING', running: 1 } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(out.result).not.toContain('github:')
  expect(readinessRuns(seen)).toEqual([])
})

test('a read of a Ready pull request whose CI turned red puts Not Ready back', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'], ci: { result: 'FAILURE', failed: ['lint'] } })
  const out = await $.tool.call(gh('pr-checks', { pr: 12 }))
  expect(out.result).toBe('ok')
  expect(seen.logs).toEqual(['github: acme/thing#12 back to Not Ready at 0123456. Missing: CI failed: lint'])
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'not-ready' }]])
})

// ---- a pull request that is not the account's own ----

const unasked = (seen: Seen) => commands(seen).filter((c) => c === 'pr-readiness' || c === 'pr-ready')

for (const [whose, mine] of [['of another author', false], ['whose author or account is unread', null]] as const) {
  for (const [path, w, call] of [
    ['a pr-gate read of a draft awaiting its CI', { labels: [], ci: { result: 'PENDING', skipped: ['test'] } }, gh('pr-gate', { pr: 12 })],
    ['a pr-checks read of a Ready one whose CI failed', { labels: ['Ready'], ci: { result: 'FAILURE', failed: ['lint'] } }, gh('pr-checks', { pr: 12 })],
    ['a record that completes the proofs', { git: CLEAN }, e2eCall],
    ['a merge refused on a Ready one', { ...REVIEW_FAILED, labels: ['Ready'], autoMerge: ['acme/thing'] }, gh('pr-merge', { pr: 12 })],
    ['a push to the branch of a Ready one', { pulls: { feat: [{ number: 12, labels: [{ name: 'Ready' }] }] } }, bash('git push https://github.com/acme/thing.git feat')],
  ] as const) {
    test('a pull request ' + whose + ' gets no label and no undraft from ' + path, async ($, on) => {
      const seen = await world($, on, { ...(w as World), mine })
      await $.tool.call(call)
      expect(unasked(seen)).toEqual([])
    })
  }
}

test('on a pull request of another author a merge puts no Ready, and the label a session asks for is written', async ($, on) => {
  const seen = await world($, on, { mine: false, autoMerge: ['acme/thing'] })
  await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(commands(seen)).toContain('pr-merge')
  expect(unasked(seen)).toEqual([])
  await $.tool.call(gh('pr-readiness', { pr: 12, state: 'not-ready' }))
  await $.tool.call(gh('label-add', { pr: 12, names: ['bug'] }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'not-ready' }]])
  expect(commands(seen)).toContain('label-add')
})

test('the label left unwritten while the account was unread is written at the next read that names it', async ($, on) => {
  const w: World = { mine: null }
  const seen = await world($, on, w)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  w.mine = true
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

// ---- the gate takes a draft out of draft for its CI ----

test('a read of a draft with every record at its head and its CI not run takes it out of draft for the CI, still Not Ready', async ($, on) => {
  const seen = await world($, on, { draft: true, ci: { result: 'PENDING', skipped: ['test'] } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.runs.find((r) => r.command === 'pr-ready')?.args).toEqual({ pr: 12, 'for-ci': true })
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
})

test('a draft with no check at all, in a repository that has CI, leaves draft for it at the read', async ($, on) => {
  const seen = await world($, on, { draft: true, ci: { result: 'PENDING', total: 0 } })
  await $.tool.call(gh('pr-checks', { pr: 12 }))
  expect(commands(seen).filter((c) => c === 'pr-ready')).toEqual(['pr-ready'])
})

test('a read of a draft whose only failures are the draft state\'s own takes it out of draft for the CI', async ($, on) => {
  const seen = await world($, on, { draft: true, ci: { result: 'FAILURE', failed: ['wip-check / wip-check'], total: 1, draft_failed: true } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.runs.find((r) => r.command === 'pr-ready')?.args).toEqual({ pr: 12, 'for-ci': true })
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
})

test('a draft stays one in a repository that has a label to run its CI, and while the labels are unread', async ($, on) => {
  const w: World = { draft: true, ci: { result: 'PENDING', skipped: ['test'] }, repoLabels: ['bug', 'run-ci-on-draft'] }
  const seen = await world($, on, w)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  w.repoLabels = null
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
  w.repoLabels = ['bug', 'draft', 'ci']
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).toContain('pr-ready')
})

test('a read of a draft that fails for a reason of its own leaves it a draft', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'FAILURE', failed: ['tests'], total: 1 } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
})

test('a read of a draft whose CI is green leaves it a draft', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'SUCCESS', total: 1 } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
})

test('a deny rule on pr-ready stops the gate\'s own undraft, said once', async ($, on) => {
  const seen = await world($, on, { draft: true, ci: { result: 'PENDING', skipped: ['test'] }, verdictOf: { 'pr-ready': { decision: 'deny', reason: 'refused by a rule' } } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
  expect(seen.logs.filter((l) => l.includes('not taken out of draft for its CI: refused by a rule'))).toHaveLength(1)
})

test('an explicit ask rule on pr-ready stops the gate\'s own undraft too', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'PENDING', skipped: ['test'] }, verdictOf: { 'pr-ready': { decision: 'ask', rule: 'mcp__github__gh(pr-ready)' } } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
})

test('an explicit allow rule on pr-ready lets the gate\'s own undraft through', async ($, on) => {
  const seen = await world($, on, { draft: true, ci: { result: 'PENDING', skipped: ['test'] }, verdictOf: { 'pr-ready': { decision: 'allow', rule: 'mcp__github__gh(pr-ready)' } } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).toContain('pr-ready')
})

test('a draft carrying neither label that misses only its CI leaves draft for it at a tool read', async ($, on) => {
  const seen = await world($, on, { draft: true, labels: [], ci: { result: 'PENDING', total: 0 } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.runs.find((r) => r.command === 'pr-ready')?.args).toEqual({ pr: 12, 'for-ci': true })
  expect(seen.logs).toEqual(['github: acme/thing#12 out of draft to run CI, still not Ready'])
})

test('a read of a draft that misses its review leaves it a draft', async ($, on) => {
  const seen = await world($, on, { ...NO_RECORDS, ci: { result: 'PENDING', skipped: ['test'] } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
  expect(seen.logs.some((l) => l.includes('out of draft to run CI'))).toBe(false)
})

test('a read of a draft one of whose checks passed leaves it a draft', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'PENDING', running: 1, total: 2 } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
})

test('a read of a pull request already out of draft is untouched', async ($, on) => {
  const seen = await world($, on, { draft: false, ci: { result: 'PENDING', skipped: ['test'] } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).not.toContain('pr-ready')
})

test('a head the plugin took out of draft and the operator put back to draft is not taken out again', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'PENDING', skipped: ['test'] } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await $.tool.call(gh('pr-draft', { pr: 12 }))
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen).filter((c) => c === 'pr-ready')).toEqual(['pr-ready'])
})

test('a merged pull request keeps its labels when read', async ($, on) => {
  const gate = { repo: 'acme/thing', pr: 12, state: 'merged', draft: false, head: HEAD, labels: ['Ready'],
    ci: { result: 'SUCCESS', failed: [], running: 0, skipped: [], total: 1 } }
  const seen = await world($, on, { gate })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

// ---- the Ready label by hand ----

test('a Ready label put by hand on a pull request not ready runs, on every route: the gate alone decides readiness', async ($, on) => {
  const seen = await world($, on, { ci: { result: 'FAILURE', failed: ['test'] }, gateFails: 'error: never read' })
  for (const call of [
    gh('label-add', { pr: 12, label: ['Ready'] }),
    bash('gh pr edit 12 --add-label Ready'),
    bash('gh issue edit 12 -R acme/thing --add-label ready'),
    bash('gh api --method POST repos/acme/thing/issues/12/labels -f \'labels[]=Ready\''),
    bash('gh api -X PATCH repos/acme/thing/pulls/12 -f labels=\'["Ready"]\''),
    bash('python3 ' + ROOT + '/engine/gh.py label-add 12 Ready --repo acme/thing'),
  ]) {
    const out = await $.tool.call(call)
    expect(out.deny).toBeUndefined()
  }
  expect(seen.bash.length).toBe(5)
  // No pr-gate: the label reads no readiness.
  expect(commands(seen).filter((c) => !c.startsWith('git '))).toEqual(['label-add'])
})

test('a push still puts Not Ready back on a pull request the gate made Ready', async ($, on) => {
  const seen = await world($, on, {
    git: { 'remote get-url origin': { exitCode: 0, stdout: 'git@github.com:acme/thing.git\n' } },
    branch: 'feat',
  })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Ready'])
  await $.tool.call(bash('git push origin feat'))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }], ['acme/thing', { pr: 12, state: 'not-ready' }]])
  expect(seen.pull?.labels).toEqual(['Not Ready'])
  expect(seen.logs).toEqual([READY_LINE, 'github: acme/thing#12 back to Not Ready after the push to feat'])
})

// The records norms and pr-review write come through the record tool's own handler, called from
// their modules: a norms module here calls it as such a call reaches it, its caller a plugin.
test('a norms record written from the norms module puts Ready through the record tool\'s handler', {
  plugins: [{
    name: 'norms',
    register(on: TestOn) {
      on('command.run', { command: 'emit-norms' }, async ($) => {
        const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', kind: 'norms', result: 'pass' })
        return { text: JSON.stringify(out) }
      })
    },
  }],
}, async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  const out = await $.command.run({ command: 'emit-norms', args: '' })
  const argv = recordRun(seen) ?? []
  expect(argv[argv.indexOf('--kind') + 1]).toBe('norms')
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(out.text).toContain('github: acme/thing#12 Ready at 0123456')
})

// ---- the routes around leaving draft and around the gate ----


test('a pr-create out of draft outside auto-merge is asked write', async ($, on) => {
  const seen = await world($, on, { verdict: { decision: 'ask' }, answer: 'Allow' })
  const call = gh('pr-create', { title: 'fix: x', body: 'no sections', draft: false }, 'geonativefr/thing')
  const out = await $.tool.call(call)
  expect(out).toEqual({ result: 'ok' })
  expect(seen.journal).toEqual([])
  expect(seen.asked.length).toBe(1)
  expect(commands(seen)).toEqual(['pr-create'])
})


test('gh pr ready --undo=false leaves draft outside auto-merge, --undo=true goes back to draft', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'] })
  const out = await $.tool.call(bash('gh pr ready 12 -R acme/thing --undo=false'))
  expect(out.deny).toBeUndefined()
  expect(seen.bash).toEqual(['gh pr ready 12 -R acme/thing --undo=false'])
  expect(seen.journal).toEqual([])
  const back = await $.tool.call(bash('gh pr ready 12 -R acme/thing --undo=true'))
  expect(back.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  expect(readinessRuns(seen)).toEqual([])
})

const ORIGIN = { 'remote get-url origin': { exitCode: 0, stdout: 'git@github.com:acme/thing.git\n' } }
const OPAQUE = 'gh api graphql -F query=@mutation.graphql'

test('a GraphQL query the command does not show is refused outside auto-merge', async ($, on) => {
  const seen = await world($, on, { git: ORIGIN, autoMerge: ['acme/other'] })
  for (const line of [OPAQUE, 'gh api /graphql --input body.json', 'gh api https://api.github.com/graphql -f query="$Q"']) {
    const out = await $.tool.call(bash(line))
    expect(String(out.deny), line).toStartWith('github: gh api graphql refused: its query cannot be read from the command')
  }
  expect(seen.bash).toEqual([])
})

test('a GraphQL query the command does not show is refused in auto-merge as an unverified readiness', async ($, on) => {
  const seen = await world($, on, { git: ORIGIN, autoMerge: ['acme/thing'] })
  const out = await $.tool.call(bash(OPAQUE))
  expect(out.deny).toBe('github: readiness of acme/thing#? unverified: the GraphQL query cannot be read from the command')
  expect(seen.bash).toEqual([])
})

test('a GraphQL query the command does not show is refused when the guard fails to read the origin', async ($, on) => {
  const seen = await world($, on, { gitThrows: 'spawn failed', autoMerge: ['acme/thing'] })
  const out = await $.tool.call(bash(OPAQUE))
  expect(String(out.deny)).toStartWith('github: gh api graphql refused: its query cannot be read from the command')
  expect(seen.bash).toEqual([])
})

for (const [route, call] of UNDRAFT_ACTS) {
  test('a ' + route + ' undraft of a Not Ready pull request one of whose checks passed is no CI undraft, refused by the gate outside auto-merge', async ($, on) => {
    const seen = await world($, on, { ci: { result: 'FAILURE', failed: ['test'], total: 2 } })
    const out = await $.tool.call(call)
    expect(String(out.deny)).toContain('not ready. Missing: CI failed: test')
    expect(actRan(seen, route, 'pr-ready')).toBe(0)
    expect(seen.logs.some((l) => l.includes('out of draft to run CI'))).toBe(false)
  })
}

const CI_PENDING = { result: 'PENDING', running: 0, skipped: ['test'], total: 1 }

test('a pull request the plugin took out of draft for its CI stays out of draft when the gate writes Ready', async ($, on) => {
  const w: World = { ci: CI_PENDING }
  const seen = await world($, on, w)
  await $.tool.call(gh('pr-ready', { pr: 12 }))
  seen.pull!.draft = false
  w.ci = {}
  seen.runs.length = 0
  seen.logs.length = 0
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).toEqual(['pr-gate', 'pr-gate', 'pr-readiness'])
  expect(seen.logs).toEqual([READY_LINE])
  const gate = JSON.parse(String(out.result))
  expect([gate.draft, gate.labels]).toEqual([false, ['Ready']])
})

test('a pull request the operator took out of draft gets Ready and stays out of draft', async ($, on) => {
  const seen = await world($, on, { draft: false })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(commands(seen)).toEqual(['pr-gate', 'pr-gate', 'pr-readiness'])
  expect(seen.logs).toEqual([READY_LINE])
  const gate = JSON.parse(String(out.result))
  expect([gate.draft, gate.labels]).toEqual([false, ['Ready']])
})

test('a head that moves while the gate reads it gets no label, and the line says so', async ($, on) => {
  const seen = await world($, on, { heads: [HEAD, MOVED] })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  expect(JSON.parse(String(out.result)).labels).toEqual(['Not Ready'])
  expect(seen.logs).toEqual(['github: the Ready label of acme/thing#12 is left as it is: the head moved from 0123456 to'
    + ' fedcba9 while the gate read it, no label written.'])
})

test('records that cannot be listed leave the label as it is, never Not Ready, and say so', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'], listFails: 'EACCES: permission denied' })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  expect(seen.logs).toHaveLength(1)
  expect(seen.logs[0]).toStartWith('github: the Ready label of acme/thing#12 is left as it is: the records of 0123456 cannot be listed: ')
  expect(seen.logs[0]).toContain('EACCES: permission denied')
})

// A merge in auto-merge: refused with what the pull request misses at its head, unless only records are absent there.
async function mergeProbe($: Engine): Promise<Reply> {
  return $.tool.call(gh('pr-merge', { pr: 12 }))
}

// pr-readiness ready: its result answers everything the pull request misses at its head, absent records included.
async function missingProbe($: Engine): Promise<Reply> {
  return $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
}

test('records that cannot be listed are an unverified readiness to the guard', async ($, on) => {
  await world($, on, { autoMerge: ['acme/thing'], listFails: 'EACCES: permission denied' })
  const out = await mergeProbe($)
  expect(String(out.deny)).toStartWith('github: readiness of acme/thing#12 unverified: the records of 0123456 cannot be listed: ')
  expect(out.deny).toContain('EACCES: permission denied')
})

test('a head with no records directory holds none: a Ready pull request goes back to Not Ready', async ($, on) => {
  const gate = { repo: 'acme/thing', pr: 12, state: 'open', draft: true, head: MOVED, labels: ['Ready'], mine: true,
    ci: { result: 'SUCCESS', failed: [], running: 0, skipped: [], total: 1 } }
  const seen = await world($, on, { gate })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'not-ready' }]])
  expect(seen.logs[0]).toContain('back to Not Ready at fedcba9. Missing: review: no record at fedcba9')
})

test('a record written on a closed pull request moves no label and says nothing more', async ($, on) => {
  const gate = { repo: 'acme/thing', pr: 12, state: 'closed', draft: false, head: HEAD, labels: ['Not Ready'],
    ci: { result: 'FAILURE', failed: ['test'], running: 0, skipped: [], total: 1 } }
  const seen = await world($, on, { git: CLEAN, gate })
  const out = await $.tool.call(e2eCall)
  expect(out.result).toBe(WRITTEN)
  expect(readinessRuns(seen)).toEqual([])
})

test('a read the gate does not follow reads no gate: another read, no pull request, no repository, a gate it cannot parse', async ($, on) => {
  const seen = await world($, on)
  expect(await $.tool.call(gh('pr-get', { branch: 'feat' }))).toEqual({ result: '[]' })
  expect(await $.tool.call(gh('pr-checks', {}))).toEqual({ result: 'ok' })
  expect(await $.tool.call(gh('pr-checks', { pr: 'x' }))).toEqual({ result: 'ok' })
  expect(await $.tool.call(gh('pr-checks', { pr: 12 }, ''))).toEqual({ result: 'ok' })
  expect(gates(seen)).toBe(0)
  expect(seen.logs).toEqual([])
})

test('a pr-gate answer that does not parse is given back as it is, with no second read', async ($, on) => {
  const seen = await world($, on, { gate: 'not json' })
  expect(await $.tool.call(gh('pr-gate', { pr: 12 }))).toEqual({ result: 'not json' })
  expect(gates(seen)).toBe(1)
  expect(readinessRuns(seen)).toEqual([])
})

// ---- E2E a pull request does not need ----

const TWO = Object.fromEntries([record('review', 'pass'), record('norms', 'pass')])
const EXEMPT = {
  v: 1, repo: 'acme/thing', exempt: true, paths: [], labels: [], detail: 'no E2E on thing, 2026-11-13', session: 's', at: '2026-11-13T10:00:00Z',
}
const EXEMPT_LINE = 'github: acme/thing#12 Ready at 0123456: a clean review, no E2E needed'
  + ' (E2E exemption of acme/thing, 2026-11-13: no E2E on thing, 2026-11-13) and green CI hold at its head.'

test('a pull request of a repository the operator exempted is Ready with no E2E record, its line naming the exemption', async ($, on) => {
  const seen = await world($, on, { records: TWO, exemption: EXEMPT })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs).toEqual([EXEMPT_LINE])
})

for (const [label, exemption] of [
  ['no exemption', undefined], ['a revoked exemption', { ...EXEMPT, exempt: false }], ['an exemption file that does not parse', '{'],
  ['an exemption of another shape', { ...EXEMPT, v: 2 }],
] as const) {
  test('with ' + label + ' a pull request with no E2E record stays Not Ready, as before', async ($, on) => {
    const seen = await world($, on, { records: TWO, exemption, autoMerge: ['acme/thing'] })
    await $.tool.call(gh('pr-gate', { pr: 12 }))
    expect(readinessRuns(seen)).toEqual([])
    const missing = await missingProbe($)
    expect(missing.result).toContain('Missing: e2e: no record at 0123456')
  })
}

test('an exemption by label or by paths does not cover a pull request without the label and with a file outside the paths', async ($, on) => {
  const ruled = { ...EXEMPT, labels: ['no-e2e'], paths: ['docs/'] }
  const seen = await world($, on, { records: TWO, exemption: ruled, files: [{ filename: 'docs/a.md' }, { filename: 'src/a.ts' }] })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

test('an exemption by paths covers a pull request whose files all match, and none whose files cannot be read', async ($, on) => {
  const ruled = { ...EXEMPT, paths: ['docs/'] }
  const seen = await world($, on, { records: TWO, exemption: ruled, files: [{ filename: 'docs/a.md' }, { filename: 'docs/b.svg' }] })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('an exemption by paths covers nothing when the files cannot be read', async ($, on) => {
  const seen = await world($, on, { records: TWO, exemption: { ...EXEMPT, paths: ['docs/'] }, filesFails: 'error: rate limited' })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

test('an exemption by label covers a pull request carrying it', async ($, on) => {
  const seen = await world($, on, { records: TWO, exemption: { ...EXEMPT, labels: ['no-e2e'] }, labels: ['Not Ready', 'No-E2E'] })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

// ---- an exemption the operator limited in time ----

// The clock reads RECEIVED (2026-11-02T12:00:00Z): one exemption ends a day after, one a day before.
const AHEAD = '2026-11-03T12:00:00Z'
const BEHIND = '2026-11-01T12:00:00Z'

test('an exemption whose expiry is ahead covers a pull request, its line naming the expiry', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  // The test's subject is the expiry, not the Not Ready's origin: this machine wrote it.
  const seen = await world($, on, { records: TWO, exemption: { ...EXEMPT, until: AHEAD }, ownLabel: true })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs).toEqual([EXEMPT_LINE.replace('2026-11-13:', '2026-11-13, until ' + AHEAD + ':')])
})

for (const [label, until] of [['an expiry behind', BEHIND], ['an expiry that is now', '2026-11-02T12:00:00Z']] as const) {
  test('an exemption with ' + label + ' covers nothing: the gate asks E2E again and says why in one line', async ($, on) => {
    mock.clock(on, { now: RECEIVED })
    const seen = await world($, on, { records: TWO, exemption: { ...EXEMPT, until }, autoMerge: ['acme/thing'] })
    await $.tool.call(gh('pr-gate', { pr: 12 }))
    expect(readinessRuns(seen)).toEqual([])
    const missing = await missingProbe($)
    expect(missing.result).toContain('Missing: e2e: no record at 0123456')
    expect(missing.result).toContain('E2E exemption of acme/thing expired at ' + until + ': it no longer excuses E2E')
    expect(String(missing.result).split('expired at').length).toBe(2)
    // The expiry line beside the absent record is no reason of its own: the merge is observed.
    expect(await $.tool.call(gh('pr-merge', { pr: 12 }))).toEqual({ result: 'ok' })
    expect(seen.journal).toEqual(['github.ready.held'])
  })
}

test('the gate takes a Ready pull request back to Not Ready on an expired exemption, its one line saying why', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { records: TWO, exemption: { ...EXEMPT, until: BEHIND }, labels: ['Ready'], draft: false })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'not-ready' }]])
  expect(seen.logs.join('\n')).toContain('E2E exemption of acme/thing expired at ' + BEHIND)
})

test('an exemption whose expiry cannot be read exempts nothing', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  // The Not Ready is this machine's: the gate alone says no.
  const seen = await world($, on, { records: TWO, exemption: { ...EXEMPT, until: 'tomorrow' }, autoMerge: ['acme/thing'], ownLabel: true })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

test('a failed E2E record holds a pull request of an exempted repository', async ($, on) => {
  const seen = await world($, on, { records: { ...TWO, ...Object.fromEntries([record('e2e', 'fail')]) }, exemption: EXEMPT })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

// ---- the lane with no review, a file apart from the E2E exemption: green CI is enough ----

const LANE = { ...EXEMPT, paths: ['webui/'], review: true, detail: '« la CI verte suffit pour fusionner », 2026-12-23T13:10Z' }
const LANE_NAMED = 'Review exemption of acme/thing (paths webui/), 2026-11-13: « la CI verte suffit pour fusionner », 2026-12-23T13:10Z'
const NORMS = Object.fromEntries([record('norms', 'pass')])
// A pull request of the lane as pr-gate reads it: a fix, on develop.
const SCREEN = { title: 'fix(webui): a screen', base: 'develop' }
const INSIDE = [{ filename: 'webui/a.vue' }, { filename: 'webui/src/b.ts' }]
const UNCOVERED = 'Review exemption of acme/thing does not cover its review: '

test('a pull request whose files all lie in the paths of an exemption that excuses the review is Ready on green CI, with no record', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, lane: LANE, files: INSIDE })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs).toEqual(['github: acme/thing#12 Ready at 0123456: no review needed (' + LANE_NAMED + '), no E2E needed (' + LANE_NAMED + ') and green CI hold at its head.'])
})

// What the gate answers of a pull request the exemption excuses the E2E of and not the review: the review it misses, and why in one line.
async function uncovered($: Engine, seen: Seen): Promise<string> {
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  const missing = String((await missingProbe($)).result)
  expect(missing).toContain('review: no record at 0123456')
  expect(missing.split('does not cover its review').length).toBeLessThanOrEqual(2)
  return missing
}

test('a pull request with a file outside those paths owes its review, and the gate names the file beside the missing record', async ($, on) => {
  const files = [{ filename: 'webui/a.vue' }, { filename: 'src/a.py' }, { filename: 'webui/b.vue', previous_filename: 'core/b.vue' }, { filename: 'c.py' }, { filename: 'd.py' }]
  const seen = await world($, on, { ...SCREEN, records: NORMS, lane: LANE, files, autoMerge: ['acme/thing'] })
  const missing = await uncovered($, seen)
  expect(missing).toContain('e2e: no record at 0123456')
  expect(missing).toContain(UNCOVERED + 'outside its paths, src/a.py, core/b.vue, c.py and 1 more')
  // The line beside the absent records is no reason of its own: the merge is observed, as with no exemption.
  expect(await $.tool.call(gh('pr-merge', { pr: 12 }))).toEqual({ result: 'ok' })
  expect(seen.journal).toEqual(['github.ready.held'])
})

test('with its review recorded, a pull request outside those paths gets no line about them', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, records: TWO, lane: LANE, files: [{ filename: 'src/a.py' }], autoMerge: ['acme/thing'] })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  const missing = await missingProbe($)
  expect(missing.result).toContain('e2e: no record at 0123456')
  expect(missing.result).not.toContain('does not cover its review')
})

test('files that cannot be read cover nothing and name nothing', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, records: NORMS, lane: LANE, filesFails: 'error: rate limited', autoMerge: ['acme/thing'] })
  expect(await uncovered($, seen)).not.toContain('does not cover its review')
})

test('an exemption from E2E alone leaves the review owed, as before', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, records: NORMS, exemption: { ...LANE, review: undefined }, files: INSIDE, autoMerge: ['acme/thing'] })
  const missing = await uncovered($, seen)
  expect(missing).not.toContain('e2e: no record')
  expect(missing).not.toContain('does not cover its review')
})

for (const [where, filename] of [['inside', 'webui/a.vue'], ['outside', 'src/a.py']] as const) {
  test('a check plan stands over the exemption: the review it plans is owed, with a file ' + where + ' the paths', async ($, on) => {
    const plan = { ...planOf({ need: 'required' }), review: { need: 'required', reason: '', max: 1 } }
    const seen = await world($, on, { ...SCREEN, records: NORMS, lane: LANE, files: [{ filename }], plan, autoMerge: ['acme/thing'] })
    expect(await uncovered($, seen)).not.toContain('does not cover its review')
  })
}

test('a failed review holds a pull request the exemption covers', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, records: Object.fromEntries([record('review', 'fail')]), lane: LANE, files: INSIDE })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

test('an exemption that excused the review and ran out says it no longer does, beside the review it left owed', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const e2e = Object.fromEntries([record('e2e', 'pass')])
  const seen = await world($, on, { ...SCREEN, records: { ...NORMS, ...e2e }, lane: { ...LANE, until: BEHIND }, files: INSIDE, autoMerge: ['acme/thing'] })
  const missing = await uncovered($, seen)
  expect(missing).toContain('Review exemption of acme/thing expired at ' + BEHIND + ': it no longer excuses the review or E2E')
  expect(await $.tool.call(gh('pr-merge', { pr: 12 }))).toEqual({ result: 'ok' })
})

// The lane as the operator bounds it: paths and a label, both owed, and a list of what stays under review, kept by the repository.
// The two decisions of one repository, each its scope: E2E excused under the harness, the lane over the screens and the harness.
const HARNESS = { ...EXEMPT, paths: ['webui/harness/**'], detail: '« exemption E2E permanente pour le harness », 2026-12-23T10:51Z' }
const SCREENS = { ...LANE, paths: ['webui/design/**', 'webui/harness/**'], labels: ['screen-lane'] }
const TWO_SCOPES = { ...SCREEN, records: NORMS, exemption: HARNESS, lane: SCREENS, autoMerge: ['acme/thing'] }

test('a lane beside an E2E exemption of another scope widens neither: an unlabelled screen pull request owes its E2E and its review', async ($, on) => {
  const seen = await world($, on, { ...TWO_SCOPES, files: [{ filename: 'webui/design/src/a.vue' }] })
  const missing = await uncovered($, seen)
  expect(missing).toContain('e2e: no record')
  expect(missing).toContain(UNCOVERED + 'it carries none of its labels (screen-lane)')
})

test('beside that lane an unlabelled pull request under the E2E exemption\'s paths is excused from E2E as before, and owes its review', async ($, on) => {
  const seen = await world($, on, { ...TWO_SCOPES, files: [{ filename: 'webui/harness/run.ts' }] })
  const missing = await uncovered($, seen)
  expect(missing).not.toContain('e2e: no record')
  expect(missing).toContain(UNCOVERED + 'it carries none of its labels (screen-lane)')
})

test('a pull request of that lane owes neither its review nor its E2E: Ready on green CI, each line naming what stands for it', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, exemption: HARNESS, lane: SCREENS, files: [{ filename: 'webui/design/src/a.vue' }], labels: ['Not Ready', 'screen-lane'] })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  const named = 'Review exemption of acme/thing (labels screen-lane, paths webui/design/**, webui/harness/**)'
  expect(seen.logs.join('\n')).toContain('no review needed (' + named)
  expect(seen.logs.join('\n')).toContain('no E2E needed (' + named)
})

test('a pull request of that lane under the E2E exemption\'s paths keeps the E2E exemption\'s line for its E2E', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, exemption: HARNESS, lane: SCREENS, files: [{ filename: 'webui/harness/run.ts' }], labels: ['Not Ready', 'screen-lane'] })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs.join('\n')).toContain('no review needed (Review exemption of acme/thing')
  expect(seen.logs.join('\n')).toContain('no E2E needed (E2E exemption of acme/thing (paths webui/harness/**)')
})

test('a review left in an E2E exemption\'s file excuses no review: the lane is read in its own file alone', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, records: NORMS, exemption: LANE, files: INSIDE, autoMerge: ['acme/thing'] })
  const missing = await uncovered($, seen)
  expect(missing).not.toContain('e2e: no record')
  expect(missing).not.toContain('does not cover its review')
})

test('a lane\'s file that stands without saying it excuses the review is no lane: nothing is excused', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, records: NORMS, lane: { ...LANE, review: undefined }, files: INSIDE, autoMerge: ['acme/thing'] })
  const missing = await uncovered($, seen)
  expect(missing).toContain('e2e: no record')
  expect(missing).not.toContain('does not cover its review')
})

const LANE_LIST = '.github/lane-except.txt'
const BOUND = { ...LANE, labels: ['screen-lane'], except_file: LANE_LIST }
const LANE_LABELS = ['Not Ready', 'Screen-Lane']
const EXCEPTED = '# what may delete a file\n\nwebui/src/rm/**\n'
const listReads = (seen: Seen) => seen.runs.filter((run) => run.command === 'file-at-ref').map((run) => [run.repo, run.args])

test('a labelled pull request inside the paths, none of its files on the exception list read on its base branch, is Ready on green CI', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, lane: BOUND, files: INSIDE, labels: LANE_LABELS, fileAtRef: EXCEPTED })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs.join('\n')).toContain('no review needed (Review exemption of acme/thing (labels screen-lane, paths webui/)')
  // The list is the base branch's, never the head's.
  expect(listReads(seen)[0]).toEqual(['acme/thing', { path: LANE_LIST, ref: 'develop' }])
})

test('the same pull request with a file the exception list names owes its review, the file and the list named', async ($, on) => {
  const files = [...INSIDE, { filename: 'webui/src/rm/purge.ts' }]
  const seen = await world($, on, { ...SCREEN, records: NORMS, lane: BOUND, files, labels: LANE_LABELS, fileAtRef: EXCEPTED, autoMerge: ['acme/thing'] })
  const missing = await uncovered($, seen)
  expect(missing).toContain(UNCOVERED + 'webui/src/rm/purge.ts is in its exception list ' + LANE_LIST)
  // A lane that does not stand excuses nothing: E2E is owed as the review is, unless the E2E exemption covers it.
  expect(missing).toContain('e2e: no record')
})

test('without one of its labels the review is owed, the label named, and the exception list is not read', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, records: NORMS, lane: BOUND, files: INSIDE, fileAtRef: EXCEPTED, autoMerge: ['acme/thing'] })
  expect(await uncovered($, seen)).toContain(UNCOVERED + 'it carries none of its labels (screen-lane)')
  expect(listReads(seen)).toEqual([])
})

test('a title that opens a feature is covered like any other', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, title: 'feat(webui): a new screen', lane: BOUND, files: INSIDE, labels: LANE_LABELS, fileAtRef: EXCEPTED })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

for (const [label, fileAtRef] of [['that cannot be read', null], ['that is empty', '# nothing yet\n'], ['whose read answers no file', undefined]] as const) {
  test('an exception list ' + label + ' on the base branch excuses no review, and the gate says so', async ($, on) => {
    const seen = await world($, on, { ...SCREEN, records: NORMS, lane: BOUND, files: INSIDE, labels: LANE_LABELS, ...(fileAtRef === undefined ? {} : { fileAtRef }), autoMerge: ['acme/thing'] })
    expect(await uncovered($, seen)).toContain(UNCOVERED + 'its exception list ' + LANE_LIST + ' cannot be read on its base branch, or is empty')
  })
}

test('a base branch pr-gate does not name reads no exception list: the review is owed', async ($, on) => {
  const seen = await world($, on, { title: SCREEN.title, records: NORMS, lane: BOUND, files: INSIDE, labels: LANE_LABELS, fileAtRef: EXCEPTED, autoMerge: ['acme/thing'] })
  expect(await uncovered($, seen)).toContain('cannot be read on its base branch')
  expect(listReads(seen)).toEqual([])
})

test('a stacked pull request owes its review: its base holds an exception list no review read', async ($, on) => {
  const seen = await world($, on, { ...SCREEN, stacked: true, records: { ...NORMS, ...Object.fromEntries([record('tests', 'pass', '2026-11-01T10:00:00Z', { producer: 'light-ci' })]) },
    lane: BOUND, files: INSIDE, labels: LANE_LABELS, fileAtRef: EXCEPTED, autoMerge: ['acme/thing'] })
  expect(await uncovered($, seen)).toContain(UNCOVERED + 'it is stacked on feat-a, whose exception list no review read')
  expect(listReads(seen)).toEqual([])
})

const exemptCall = (exempt: boolean, detail: string, over: Record<string, unknown> = {}) =>
  ({ tool: 'mcp__github__record', repo: 'acme/thing', exempt, detail, ...over })
const exemptionOf = (seen: Seen) => JSON.parse(String(seen.files[EXEMPTION]))
const HIS_EXEMPTION = 'plus de dérogation E2E sur thing pour docs/ et no-e2e, 2026-11-13'
test('the operator\'s quoted, dated words exempt a repository through the record tool, with its rules, and revoke it: no consent record is read', async ($, on) => {
  const seen = await world($, on)
  const set = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { paths: ['docs/'], labels: ['no-e2e'] }))
  expect(set.deny).toBeUndefined()
  expect(set.result).toBe('github: acme/thing exempt from E2E for its pull requests carrying no-e2e or whose files all match docs/')
  expect(exemptionOf(seen)).toMatchObject({ v: 1, repo: 'acme/thing', exempt: true, paths: ['docs/'], labels: ['no-e2e'], detail: HIS_EXEMPTION })
  const revoke = await $.tool.call(exemptCall(false, HIS_EXEMPTION))
  expect(revoke.result).toBe('github: acme/thing no longer exempt from E2E')
  expect(exemptionOf(seen)).toMatchObject({ exempt: false, paths: [], labels: [] })
  expect(recordRun(seen)).toBeUndefined()
  expect(Object.keys(seen.files).filter((path) => path.includes('/consents/'))).toEqual([])
})

// A question of the orchestrator's round as `ask` stores it, settled `by` whoever closed it.
const QUESTION = 'q-his-1'
const roundFile = (id: string, archived = false) => '/cfg/claude-orchestrator/round/' + (archived ? 'archive/' : '') + id + '.json'
const asked = (status: string, by?: string) => JSON.stringify({
  v: 2, id: QUESTION, at: '2026-12-23T13:00:00Z', status, sender: { session: 's-1', name: 'Orch: thing', role: 'orchestrator', machine: 'box' },
  subject: 'Lane', context: 'c', ask: 'q ?', choices: [{ letter: 'A', text: 'a' }, { letter: 'B', text: 'b' }], recommended: 'A', why: 'w', blocks: 'b',
  ...(by ? { answer: { text: 'A', by, at: '2026-12-23T13:10:22Z', settler: 'Coord' } } : {}),
})
const LANE_SET = { paths: ['webui/'], review: true, question: QUESTION }

const laneOf = (seen: Seen) => JSON.parse(String(seen.files[LANE_FILE]))

test('the record tool writes the lane with no review to a file of its own, and refuses it with no scope or as anything but a boolean', async ($, on) => {
  const seen = await world($, on)
  seen.files[roundFile(QUESTION)] = asked('answered', 'pane')
  const set = await $.tool.call(exemptCall(true, HIS_EXEMPTION, LANE_SET))
  expect(set.deny).toBeUndefined()
  expect(set.result).toBe('github: acme/thing exempt from the review and E2E for its pull requests whose files all match webui/,'
    + ' on his answer to q-his-1; its E2E exemption is as it was')
  expect(laneOf(seen)).toMatchObject({ v: 1, repo: 'acme/thing', exempt: true, paths: ['webui/'], labels: [], review: true, question: QUESTION, detail: HIS_EXEMPTION })
  expect(seen.files[EXEMPTION]).toBeUndefined()
  const worded = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { paths: ['webui/'], review: 'yes' }))
  expect(worded.deny).toContain('"review" is true for the lane with no review')
  const unbound = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { review: true }))
  expect(unbound.deny).toContain('an exemption from the review names its scope')
  // The E2E exemption: `review` left out, or false, writes its own file and none of the lane's.
  await $.tool.call(exemptCall(true, HIS_EXEMPTION, { review: false, paths: ['docs/'] }))
  expect(exemptionOf(seen)).toMatchObject({ exempt: true, paths: ['docs/'] })
  expect(exemptionOf(seen)).not.toHaveProperty('review')
  expect(laneOf(seen)).toMatchObject({ exempt: true, paths: ['webui/'], review: true })
})

test('the lane and the E2E exemption are revoked each alone, on his quoted words, the other left as it was', async ($, on) => {
  const seen = await world($, on, { exemption: { ...EXEMPT, paths: ['webui/harness/**'] } })
  seen.files[roundFile(QUESTION)] = asked('answered', 'pane')
  await $.tool.call(exemptCall(true, HIS_EXEMPTION, { ...LANE_SET, labels: ['screen-lane'] }))
  const before = seen.files[EXEMPTION]
  // The lane's revocation names no question, no scope: his words alone.
  const unquoted = await $.tool.call(exemptCall(false, 'stop', { review: true }))
  expect(unquoted.result ?? unquoted.deny).toContain('an exemption from the review rests on the operator\'s words')
  expect(laneOf(seen).exempt).toBe(true)
  const lane = await $.tool.call(exemptCall(false, HIS_EXEMPTION, { review: true }))
  expect(lane.result).toBe('github: acme/thing has no lane with no review any more; its E2E exemption is as it was')
  expect(laneOf(seen)).toMatchObject({ exempt: false, paths: [], labels: [] })
  expect(laneOf(seen)).not.toHaveProperty('review')
  expect(laneOf(seen)).not.toHaveProperty('question')
  expect(seen.files[EXEMPTION]).toBe(before)
  // The E2E exemption's revocation leaves the lane's file as it stands.
  await $.tool.call(exemptCall(true, HIS_EXEMPTION, { ...LANE_SET, labels: ['screen-lane'] }))
  const standing = seen.files[LANE_FILE]
  const e2e = await $.tool.call(exemptCall(false, HIS_EXEMPTION))
  expect(e2e.result).toBe('github: acme/thing no longer exempt from E2E')
  expect(exemptionOf(seen)).toMatchObject({ exempt: false })
  expect(seen.files[LANE_FILE]).toBe(standing)
  // An exception list goes with a lane that is granted, not with its revocation.
  expect((await $.tool.call(exemptCall(false, HIS_EXEMPTION, { review: true, except_file: '.github/lane-except.txt' }))).deny).toContain('"except_file" goes with "review": true')
})

test('the record tool writes the exception list of a lane with no review, and refuses it without the review or as no path of the repository', async ($, on) => {
  const seen = await world($, on)
  const alone = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { paths: ['webui/'], except_file: '.github/lane-except.txt' }))
  expect(alone.deny).toContain('"except_file" goes with "review": true')
  for (const bad of ['/etc/passwd', '../lane.txt', 'a b.txt', 7]) {
    const out = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { paths: ['webui/'], review: true, except_file: bad }))
    expect(out.deny, String(bad)).toContain('"except_file" is the path of a file in the repository')
  }
  expect(seen.files[EXEMPTION]).toBeUndefined()
  expect(seen.files[LANE_FILE]).toBeUndefined()
  seen.files[roundFile(QUESTION, true)] = asked('answered', 'tab')
  const set = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { ...LANE_SET, labels: ['screen-lane'], except_file: '.github/lane-except.txt' }))
  expect(set.result).toBe('github: acme/thing exempt from the review and E2E for its pull requests carrying screen-lane and whose files all match webui/,'
    + ' and the files .github/lane-except.txt names on the base branch, on his answer to q-his-1; its E2E exemption is as it was')
  expect(laneOf(seen)).toMatchObject({ exempt: true, review: true, except_file: '.github/lane-except.txt', paths: ['webui/'], labels: ['screen-lane'] })
  expect(seen.files[EXEMPTION]).toBeUndefined()
})

test('an exemption from the review rests on a question he answered himself: none named, unknown, open, withdrawn or settled by another is refused', async ($, on) => {
  const seen = await world($, on)
  const call = (over: Record<string, unknown> = {}) => $.tool.call(exemptCall(true, HIS_EXEMPTION, { ...LANE_SET, ...over }))
  for (const none of [undefined, 7, 'the one of this morning', '../q-his-1']) {
    expect((await call({ question: none })).deny, String(none)).toContain('rests on his own answer to a question asked with ask')
  }
  expect((await call()).deny).toContain('question q-his-1 is no answer of his an exemption from the review rests on: this machine holds no such question.')
  seen.files[roundFile(QUESTION)] = asked('open')
  expect((await call()).deny).toContain('it is still open')
  seen.files[roundFile(QUESTION)] = asked('withdrawn', 'sender')
  expect((await call()).deny).toContain('it was withdrawn')
  for (const other of ['coordinator', 'message']) {
    seen.files[roundFile(QUESTION)] = asked('answered', other)
    expect((await call()).deny, other).toContain('it was settled by ' + other + ', not by him in his pane or in the asker\'s tab')
  }
  seen.files[roundFile(QUESTION)] = 'not json'
  expect((await call()).deny).toContain('this machine holds no such question')
  expect(seen.files[EXEMPTION]).toBeUndefined()
  expect(seen.files[LANE_FILE]).toBeUndefined()
  // An exemption from E2E alone names no question, as before.
  expect((await $.tool.call(exemptCall(true, HIS_EXEMPTION, { paths: ['docs/'] }))).deny).toBeUndefined()
})

test('an exemption with no rule covers every pull request of the repository', async ($, on) => {
  const seen = await world($, on)
  const set = await $.tool.call(exemptCall(true, HIS_EXEMPTION))
  expect(set.result).toBe('github: acme/thing exempt from E2E for all its pull requests')
  expect(exemptionOf(seen).exempt).toBe(true)
})

test('an exemption is refused without a repository or with rules that are not lists of names', async ($, on) => {
  const seen = await world($, on)
  const unnamed = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { repo: 'thing' }))
  expect(unnamed.deny).toContain('{"repo": "owner/name"}')
  const ruled = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { paths: 'docs/' }))
  expect(ruled.deny).toContain('"paths" and "labels" are lists')
  expect(seen.files[EXEMPTION]).toBeUndefined()
})

test('an exemption with no expiry is written as before, with no until in the file', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on)
  const out = await $.tool.call(exemptCall(true, HIS_EXEMPTION))
  expect(out.result).toBe('github: acme/thing exempt from E2E for all its pull requests')
  expect(exemptionOf(seen)).not.toHaveProperty('until')
})

test('an exemption with a limit rests on the operator\'s quoted, dated words, with no consent record', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on)
  const out = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { paths: ['docs/'], labels: ['no-e2e'], until: AHEAD }))
  expect(out.deny).toBeUndefined()
  expect(out.result).toBe('github: acme/thing exempt from E2E for its pull requests carrying no-e2e or whose files all match docs/ until ' + AHEAD)
  expect(exemptionOf(seen)).toMatchObject({ exempt: true, until: AHEAD, detail: HIS_EXEMPTION })
  expect(Object.keys(seen.files).filter((path) => path.includes('/consents/'))).toEqual([])
})

const SEEN_FILE = '/data/label-seen/acme/thing/12.json'
const LISTED_FILE = '/data/label-seen/acme/thing/.listed'
const FAILING_FILE = '/data/label-seen/acme/thing/.failing'

test('a pr-gate read does not put Ready over a Not Ready this machine did not set before the forge was listed after the wait', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, {})
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  expect(seen.logs.join('\n')).toContain('the Not Ready it carries was not set by this machine')
  expect(JSON.parse(seen.files[SEEN_FILE] ?? '{}')).toMatchObject({ head: HEAD, label: 'not-ready', own: false, since: RECEIVED })
  // The wait is over, the forge was last listed before it: still held, until a listing follows.
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  seen.files[LISTED_FILE] = String(RECEIVED)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  seen.files[LISTED_FILE] = String(RECEIVED + FOREIGN_WAIT_MS + 500)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  // What the tool wrote is its own.
  expect(JSON.parse(seen.files[SEEN_FILE] ?? '{}')).toMatchObject({ label: 'ready', own: true })
})

test('a Not Ready another session of this machine wrote is undone by a pr-gate read at once', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: true })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('a bare pr-readiness names the hold of a Ready held over a Not Ready this machine did not set, and writes no label', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, {})
  const out = await $.tool.call(gh('pr-readiness', { pr: 12 }))
  expect(String(out.result)).toStartWith('not-ready; the gate reads it ready, Ready held: the Not Ready it carries was not set by this machine')
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12 }]])
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a mergeability GitHub is still computing takes no Ready off, on a gate read nor on pr-readiness ready', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { labels: ['Ready'], mergeable: null, mergeable_state: 'unknown' })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(readinessRuns(seen)).toEqual([])
  expect(seen.pull?.labels).toEqual(['Ready'])
})

test('each label the module writes is logged with its path, its head and what was missing', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { labels: ['Ready'], records: TWO })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  const log = seen.files['/data/label-seen/.writes.log'] ?? ''
  expect(log).toContain(new Date(RECEIVED).toISOString() + ' acme/thing#12 ' + HEAD.slice(0, 7) + ' not-ready by gate read, session guard-session-')
  expect(log).toContain(': missing ')
  expect(log.trimEnd().split('\n')).toHaveLength(1)
})

test('pr-readiness ready, pr-ready and pr-merge are held over a Not Ready this machine did not set, and go once the forge was listed after the wait', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'] })
  const asked = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(String(asked.result)).toContain('Ready not put: the Not Ready it carries was not set by this machine')
  const undraft = await $.tool.call(gh('pr-ready', { pr: 12 }))
  expect(undraft.deny).toContain('pr-ready refused on acme/thing#12')
  expect(undraft.deny).toContain('not set by this machine')
  const merge = await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))
  expect(merge.deny).toContain('not set by this machine')
  expect(readinessRuns(seen)).toEqual([])
  expect(commands(seen)).not.toContain('pr-ready')
  expect(commands(seen)).not.toContain('pr-merge')
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  seen.files[LISTED_FILE] = String(RECEIVED + FOREIGN_WAIT_MS + 500)
  await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(readinessRuns(seen)).toContainEqual(['acme/thing', { pr: 12, state: 'ready' }])
  // The act goes too, no longer refused.
  expect((await $.tool.call(gh('pr-ready', { pr: 12 }))).deny).toBeUndefined()
  expect(commands(seen)).toContain('pr-ready')
})

test('a clock the module cannot read holds the explicit acts too, naming it', async ($, on) => {
  const seen = await world($, on, { noClock: true })
  const asked = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(String(asked.result)).toContain('the clock cannot be read')
  expect((await $.tool.call(gh('pr-ready', { pr: 12 }))).deny).toContain('pr-ready refused on acme/thing#12')
  expect(readinessRuns(seen)).toEqual([])
})

test('the Not Ready the gate puts back on a Ready pull request through pr-readiness is this machine\'s own, at the head it read', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, labels: ['Ready'], records: TWO })
  await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(seen.pull?.labels).toEqual(['Not Ready'])
  expect(JSON.parse(seen.files[SEEN_FILE] ?? '{}')).toMatchObject({ head: HEAD, label: 'not-ready', own: true })
})

test('with the last listing whose statuses were imported older than the wait, Ready stays held, and goes at FOREIGN_CEILING_MS with a line saying so', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false })
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  expect(seen.logs.join('\n')).toContain('the forge is not known to be listed since the wait')
  await clock.advance(FOREIGN_CEILING_MS)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs.join('\n')).toContain('no listing of the forge followed the wait within 10 minutes')
})

test('with no listing whose statuses were imported known, Ready stays held past FOREIGN_CEILING_MS', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_CEILING_MS + FOREIGN_WAIT_MS)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

test('while the import of the other machine\'s statuses fails, Ready stays held past FOREIGN_CEILING_MS, on the label and on the acts, the line saying why', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'] })
  // The last import that went through is older than the wait, a listing since could not import.
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  seen.files[FAILING_FILE] = String(RECEIVED)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_CEILING_MS + FOREIGN_WAIT_MS)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  expect(seen.logs.join('\n')).toContain('cannot be imported here')
  const asked = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(String(asked.result)).toContain('cannot be imported here')
  expect((await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))).deny).toContain('cannot be imported here')
  expect(readinessRuns(seen)).toEqual([])
  // An import that went through after the failure ends it: the listing counts again.
  seen.files[LISTED_FILE] = String(RECEIVED + FOREIGN_CEILING_MS + FOREIGN_WAIT_MS)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('the ceiling never releases pr-readiness ready, pr-ready or pr-merge: a stale listing keeps them held', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'] })
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_CEILING_MS + FOREIGN_WAIT_MS)
  expect(String((await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))).result)).toContain('Ready not put')
  expect((await $.tool.call(gh('pr-ready', { pr: 12 }))).deny).toContain('not set by this machine')
  expect((await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))).deny).toContain('not set by this machine')
  expect(readinessRuns(seen)).toEqual([])
  expect(commands(seen)).not.toContain('pr-ready')
  expect(commands(seen)).not.toContain('pr-merge')
})

// The forge's copy of a record, as the reconciler's listing carries it.
const forgeCopy = (context: string, state: string, at: string, body: string) => ({ context, state, description: 'v1 ' + at + ' ' + body, creator: 'operator' })
// What this machine holds at the head (FOUR): the other machine's copy of it, as the forge keeps it.
const SAME_ON_FORGE = [forgeCopy('readiness/review', 'success', '2026-11-01T10:00:00Z', 'pass p-review')]
// A review failed on the other machine after this machine's pass, posted before its Not Ready.
const FAILED_ON_FORGE = [forgeCopy('readiness/review', 'failure', '2026-11-02T10:00:00Z', 'fail p-other')]

const panelReads = (seen: Seen) => seen.runs.filter((r) => r.command === 'pr-panel' && r.args?.['reconcile'] === true && r.repo === 'acme/thing').length

test('a Not Ready no record holds up, here or on the forge, does not hold Ready nor the merge, though the reconciler has not listed since the wait', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'], forgeStatuses: SAME_ON_FORGE })
  // The last listing is hours old, as the operator's was: the hold has no listing to wait for.
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  // Inside the wait the other machine may still be posting its record: no forge read, Ready held.
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  expect(panelReads(seen)).toBe(0)
  // The wait over, the forge read brings nothing: Ready goes.
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(panelReads(seen)).toBe(1)
})

test('the merge of a pull request carrying a Not Ready no record holds up goes once the wait is over, the last listing being hours old', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'], forgeStatuses: [] })
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  const merge = await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))
  expect(merge.deny).toBeUndefined()
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(commands(seen)).toContain('pr-merge')
  expect(panelReads(seen)).toBeGreaterThan(0)
})

test('a Not Ready the other machine recorded on the forge still holds Ready and the merge, whatever the age of the last listing', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'], forgeStatuses: FAILED_ON_FORGE })
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  expect(String((await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))).result)).toContain('not set by this machine')
  const merge = await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))
  expect(merge.deny).toContain('not set by this machine')
  expect(merge.deny).toContain('try again after it')
  expect(readinessRuns(seen)).toEqual([])
  expect(commands(seen)).not.toContain('pr-merge')
  expect(panelReads(seen)).toBeGreaterThan(0)
})

// What the other machine holds on the forge besides a record: a plan or an exemption newer than this machine's, or a status
// dated ahead of the clock (not imported, so not judged): each keeps the hold.
const PLAN_ON_FORGE = [forgeCopy('readiness/plan', 'success', '2026-11-02T10:00:00Z', 'e2e=none norms=none review=required')]
const EXEMPTION_ON_FORGE = [forgeCopy('readiness/exemption', 'success', '2026-11-02T10:00:00Z', '{"e":true,"p":[],"l":[]}')]
const AHEAD_ON_FORGE = [forgeCopy('readiness/review', 'failure', '2026-11-03T12:00:00Z', 'fail p-other')]
const HELD_CASES: Array<[string, Record<string, unknown>]> = [
  ['a plan newer on the forge', { forgeStatuses: PLAN_ON_FORGE }],
  ['an exemption newer on the forge', { forgeStatuses: EXEMPTION_ON_FORGE }],
  ['a status dated ahead of the clock', { forgeStatuses: AHEAD_ON_FORGE }],
  ['a record newer than this machine\'s', { forgeStatuses: [forgeCopy('readiness/review', 'success', '2026-11-02T09:00:00Z', 'pass p-other')] }],
  ['a listed row of another head', { forgeStatuses: SAME_ON_FORGE, forgeHead: MOVED }],
  ['a listing naming no account', { forgeStatuses: SAME_ON_FORGE, forgeNoViewer: true }],
  ['a listing that fails', { forgeStatuses: SAME_ON_FORGE, panelFails: 'error: 502' }],
]
for (const [label, over] of HELD_CASES) {
  test('the hold stays with ' + label + ', the forge read leaving Ready over a Not Ready no record of this machine explains', async ($, on) => {
    const clock = mock.clock(on, { now: RECEIVED })
    const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'], ...over })
    seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
    await $.tool.call(gh('pr-gate', { pr: 12 }))
    await clock.advance(FOREIGN_WAIT_MS + 1000)
    expect((await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))).deny).toContain('not set by this machine')
    expect(readinessRuns(seen)).toEqual([])
  })
}

test('a failing import of the forge\'s statuses does not hold a Not Ready the direct read finds no record behind, and holds one it finds a record behind', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const empty = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'], forgeStatuses: SAME_ON_FORGE })
  empty.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  empty.files[FAILING_FILE] = String(RECEIVED)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(empty)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('a failing import still holds a Not Ready the forge holds a record of', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'], forgeStatuses: FAILED_ON_FORGE })
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  seen.files[FAILING_FILE] = String(RECEIVED)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  expect((await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))).deny).toContain('cannot be imported here')
  expect(readinessRuns(seen)).toEqual([])
})

test('a forge whose listing cannot be read leaves the hold as it was', async ($, on) => {
  const clock = mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, autoMerge: ['acme/thing'] })
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await clock.advance(FOREIGN_WAIT_MS + 1000)
  expect((await $.tool.call(gh('pr-merge', { pr: 12, sha: HEAD }))).deny).toContain('not set by this machine')
  expect(readinessRuns(seen)).toEqual([])
})

const CREATED = 'acme/thing#12 https://github.com/acme/thing/pull/12 head ' + HEAD + ' labels none'

test('a pull request the tool opens carries no label, and none is this machine\'s to keep: the first gate read puts Ready at once', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, created: CREATED, records: FOUR, labels: [] })
  seen.files[LISTED_FILE] = String(RECEIVED - 3_600_000)
  await $.tool.call(gh('pr-create', { title: 'fix: x', body: 'Adds the reset.\n\n' + SECTIONS }))
  expect(seen.files[SEEN_FILE]).toBeUndefined()
  expect(readinessRuns(seen)).toEqual([])
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('a clock the module cannot read holds Ready over a Not Ready, with a line', async ($, on) => {
  const seen = await world($, on, { noClock: true })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
  expect(seen.logs.join('\n')).toContain('the clock cannot be read')
})

test('a pull request a Bash command opens carries no label: the first gate read puts Ready at once', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on, { ownLabel: false, labels: [], bashResult: { result: { stdout: 'https://github.com/acme/thing/pull/12\n', stderr: '', interrupted: false } } })
  await $.tool.call(bash('gh pr create --draft -t "fix: x" -b "Adds the reset.\n\n**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none"'))
  expect(seen.files[SEEN_FILE]).toBeUndefined()
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

// The operator's case at the gate: until 2026-11-16T11:00:00Z (Paris noon), it excuses E2E before that instant and nothing at it.
const OPERATOR_UNTIL = '2026-11-16T11:00:00Z'
for (const [label, now, covered] of [
  ['one second before', Date.UTC(2026, 10, 16, 10, 59, 59), true], ['at', Date.UTC(2026, 10, 16, 11, 0, 0), false],
  ['a day after', Date.UTC(2026, 10, 17, 11, 0, 0), false],
] as const) {
  test('the operator\'s exemption until ' + OPERATOR_UNTIL + ' ' + (covered ? 'covers' : 'covers nothing') + ' a pull request ' + label + ' it', async ($, on) => {
    mock.clock(on, { now })
    // The test's subject is the expiry, not the Not Ready's origin: this machine wrote it.
    const seen = await world($, on, { records: TWO, exemption: { ...EXEMPT, until: OPERATOR_UNTIL }, autoMerge: ['acme/thing'], ownLabel: true })
    await $.tool.call(gh('pr-gate', { pr: 12 }))
    if (covered) {
      expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
    } else {
      expect(readinessRuns(seen)).toEqual([])
      const missing = await missingProbe($)
      expect(missing.result).toContain('Missing: e2e: no record at 0123456')
      expect(missing.result).toContain('E2E exemption of acme/thing expired at ' + OPERATOR_UNTIL)
    }
  })
}

// The operator's own sentence, quoted with its date: the exemption until the Paris noon of 2026-11-16 (11:00 UTC).
test('the operator\'s sentence « Dispense valable jusqu\'au 16/11/2026 12h00 heure de Paris », quoted and dated, exempts a repository until 11:00 UTC', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const repo = 'geonativefr/geo-git-flow'
  const until = '2026-11-16T11:00:00Z'
  const words = '« Accorder la dispense de geo-git-flow et fusionner les PRS. Dispense valable jusqu\'au 16/11/2026 12h00 heure de Paris ! » — operator, 2026-11-15T08:06:00Z'
  const seen = await world($, on)
  const out = await $.tool.call(exemptCall(true, words, { repo, until }))
  expect(out.deny).toBeUndefined()
  expect(out.result).toBe('github: ' + repo + ' exempt from E2E for all its pull requests until ' + until)
  expect(JSON.parse(String(seen.files['/data/e2e-exempt/' + repo + '.json']))).toMatchObject({ repo, exempt: true, until, detail: words })
})

test('an expiry that is past, unreadable or given to a revocation is refused', async ($, on) => {
  mock.clock(on, { now: RECEIVED })
  const seen = await world($, on)
  const past = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { until: BEHIND }))
  expect(past.deny).toContain('already past')
  const now = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { until: '2026-11-02T12:00:00Z' }))
  expect(now.deny).toContain('already past')
  for (const until of ['tomorrow', '2026-11-03', '2026-11-03T12:00:00+01:00', '2026-02-31T00:00:00Z', 7]) {
    const bad = await $.tool.call(exemptCall(true, HIS_EXEMPTION, { until }))
    expect(bad.deny, String(until)).toContain('"until" is the instant the exemption ends')
  }
  const revoked = await $.tool.call(exemptCall(false, HIS_EXEMPTION, { until: AHEAD }))
  expect(revoked.deny).toContain('revoked with no "until"')
  expect(seen.files[EXEMPTION]).toBeUndefined()
})

// The limits of «quoted with its date», at their edges: accepted forms, one by one.
const QUOTED_FORMS: Array<[string, string]> = [
  ['the documented time with no seconds', '« plus de dérogation », 2026-11-15T08:50Z'],
  ['a date alone', 'plus de dérogation E2E, 2026-11-15'],
  ['six letters', 'abcdef 2026-11-15'],
  ['500 characters', 'plus de dérogation E2E, 2026-11-15 '.padEnd(500, 'x')],
]
for (const [why, detail] of QUOTED_FORMS) {
  test('a quote with ' + why + ' stands for an E2E waiver and an exemption', async ($, on) => {
    const seen = await world($, on, { git: CLEAN })
    expect(((await $.tool.call(waiveCall(detail)))).deny).toBeUndefined()
    expect(((await $.tool.call(exemptCall(true, detail)))).deny).toBeUndefined()
    expect(recordRun(seen)).toBeDefined()
  })
}

test('a recorded « Accorder » of the E2E waiver does not stand for an unquoted detail', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, ...consentWorld({ a: granted() }) })
  const out = await $.tool.call(waiveCall(''))
  expect(out.deny).toContain('an E2E waiver rests on the operator\'s words, quoted in "detail" with their date')
  expect(recordRun(seen)).toBeUndefined()
})

// What «quoted with its date» means for an exemption and for a waiver: words, and a date.
const UNQUOTED: Array<[string, string]> = [
  ['an empty detail', ''],
  ['a blank detail', '   \n '],
  ['words with no date', 'plus de dérogation E2E sur thing'],
  ['a date with no words', '2026-11-13'],
  ['a date with a few characters', 'ok, 2026-11-13T10:00:00Z'],
  ['digits for words', '12345678 2026-11-13'],
  ['two dates and no words', '2026-11-13, 2026-11-13'],
  ['a time and no words', '2026-11-13 08:50:00 UTC'],
  ['501 characters', 'plus de dérogation E2E sur thing, 2026-11-13 '.padEnd(501, 'x')],
  ['a detail past the record\'s limit', 'plus de dérogation E2E sur thing, 2026-11-13 ' + 'x'.repeat(500)],
]
for (const [why, detail] of UNQUOTED) {
  test('an exemption is refused with ' + why + ', and a revocation too: nothing is written', async ($, on) => {
    const seen = await world($, on, { exemption: EXEMPT })
    const set = await $.tool.call(exemptCall(true, detail, { repo: 'acme/other' }))
    expect(set.deny).toContain('an E2E exemption rests on the operator\'s words, quoted in "detail" with their date')
    const revoke = await $.tool.call(exemptCall(false, detail))
    expect(revoke.deny).toContain('rests on the operator\'s words, quoted in "detail" with their date')
    expect(seen.files['/data/e2e-exempt/acme/other.json']).toBeUndefined()
    expect(exemptionOf(seen).exempt).toBe(true)
  })
}

test('an exemption of a repository named with a dot segment is refused before any file is written', async ($, on) => {
  const seen = await world($, on)
  for (const repo of ['../auto-merge', 'o/..', './thing', '.../x']) {
    const out = await $.tool.call(exemptCall(true, 'plus de dérogation E2E sur ' + repo + ', 2026-11-13', { repo }))
    expect(out.deny, repo).toContain('{"repo": "owner/name"}')
  }
  expect(seen.files).toEqual({})
})

const LABELLED = { ...EXEMPT, labels: ['no-e2e'] }


test('a label an exemption names goes through like another label, on or off, nothing journaled', async ($, on) => {
  const seen = await world($, on, { exemption: LABELLED })
  const added = await $.tool.call(gh('label-add', { pr: 12, label: ['bug', 'No-E2E'] }))
  expect(added.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  const removed = await $.tool.call(gh('label-remove', { pr: 12, name: 'no-e2e' }))
  expect(removed.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  const other = await $.tool.call(gh('label-add', { pr: 12, label: ['bug'] }))
  expect(other.deny).toBeUndefined()
  expect(seen.journal).toEqual([])
  expect(seen.runs.filter((r) => r.command).map((r) => r.command)).toEqual(['label-add', 'label-remove', 'label-add'])
})

test('the exemption files are written through Write and Edit, each observed, and through Bash, deletion included, unobserved', async ($, on) => {
  const seen = await world($, on)
  const calls = [
    { tool: 'Write', file_path: EXEMPTION, content: '{}' },
    { tool: 'Edit', file_path: '/home/x/.claude/plugins/data/github-lounisbou/e2e-exempt/o/r.json', old_string: 'a', new_string: 'b' },
  ]
  for (const call of calls) {
    const out = await $.tool.call(call)
    expect(out.deny, JSON.stringify(call)).toBeUndefined()
  }
  expect(seen.journal).toEqual(calls.map(() => 'github.exemption.write'))
  const commands = ['echo {} > /data/e2e-exempt/acme/thing.json', 'rm -r "$CLAUDE_PLUGIN_DATA/e2e-exempt"', 'find /data/e2e-exempt -delete', 'cat /data/e2e-exempt/acme/thing.json']
  for (const command of commands) expect((await $.tool.call(bash(command))).deny, command).toBeUndefined()
  expect(seen.journal.length).toBe(calls.length)
  expect(seen.bash).toEqual(commands)
})

const noneCall = (detail?: string) =>
  ({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'not-applicable', ...(detail === undefined ? {} : { detail }) })
const DOCS_ONLY = [{ filename: 'README.md' }, { filename: 'plugins/github/tests/run-tests.sh' }, { filename: '.github/workflows/ci.yml' }]

test('E2E not applicable on a pull request whose files hold no runtime is recorded without the operator', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, records: TWO, files: DOCS_ONLY })
  const out = await $.tool.call(noneCall('documentation and tests only'))
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)).toContain('not-applicable')
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('E2E not applicable on a pull request that changes code is refused, naming the files', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, files: [...DOCS_ONLY, { filename: 'hooks/register.ts' }, { filename: 'package.json' }] })
  const out = await $.tool.call(noneCall('documentation only'))
  expect(out.deny).toBe('github: E2E is not applicable only to a pull request whose files hold no runtime;'
    + ' acme/thing#12 changes hooks/register.ts, package.json.')
  expect(recordRun(seen)).toBeUndefined()
})

test('E2E not applicable is refused without its reason', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, files: DOCS_ONLY })
  for (const detail of [undefined, '  ']) {
    const bare = await $.tool.call(noneCall(detail))
    expect(bare.deny).toContain('its reason in "detail"')
  }
  expect(recordRun(seen)).toBeUndefined()
})

test('E2E not applicable is refused when the files of the pull request cannot be read', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, filesFails: 'error: rate limited' })
  const out = await $.tool.call(noneCall('documentation only'))
  expect(out.deny).toContain('the files of acme/thing#12 cannot be read: error: rate limited')
  expect(recordRun(seen)).toBeUndefined()
})

test('E2E not applicable is refused when the pull request lists no files yet', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, files: [] })
  const out = await $.tool.call(noneCall('documentation only'))
  expect(out.deny).toContain('the files of acme/thing#12 cannot be read: pr-files answered no files')
  expect(recordRun(seen)).toBeUndefined()
})

test('E2E not applicable is refused when the head moves while the files are read', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, files: DOCS_ONLY, heads: [HEAD, MOVED] })
  const out = await $.tool.call(noneCall('documentation only'))
  expect(out.deny).toContain('the head moved from 0123456 to fedcba9')
  expect(recordRun(seen)).toBeUndefined()
})

// ---- records carried across a rebase that leaves the diff unchanged ----

const OLD = 'abcdef0123456789abcdef0123456789abcdef01'
const OLD_DIR = RECORDS + '/acme/thing/' + OLD
const SAME = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)
const fingerprintRuns = (seen: Seen) => seen.runs.filter((r) => r.command === 'pr-fingerprint')
  .map((r) => r.args?.['head'] + (r.args?.['count'] === undefined ? '' : ' x' + r.args?.['count']))
// Each world's earlier head directory has a new mtime, as a directory a record lands in does.
let earlierMtime = 0
const fingerprintFile = (head: string) => '/data/fingerprint.acme%2Fthing.12.' + head + '.json'

// The earlier head's records as the store holds them, beside the current head's directory, and the
// commit count a gate read found at that head (none when null).
function earlier(records: Array<[string, string]>, dir = OLD_DIR, commits: number | null = 2): NonNullable<World['tree']> {
  const tree: NonNullable<World['tree']> = {
    [RECORDS + '/acme/thing']: { kind: 'dir', mtimeMs: 0 },
    [dir]: { kind: 'dir', mtimeMs: ++earlierMtime },
  }
  if (commits !== null) {
    const head = dir.slice(dir.lastIndexOf('/') + 1)
    tree[fingerprintFile(head)] = { kind: 'file', mtimeMs: 0, text: JSON.stringify({ v: 3, repo: 'acme/thing', pr: 12, head, commits }) }
  }
  for (const [name, text] of records) tree[dir + '/' + name] = { kind: 'file', mtimeMs: 0, text }
  return tree
}
const at = (kind: string, result: string, over: Record<string, unknown> = {}, when = '2026-11-01T10:00:00Z') =>
  record(kind, result, when, { head: OLD, ...over })
const CLEAN_OLD = [at('review', 'pass'), at('norms', 'pass'), at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' })]

test('a rebase that leaves the diff unchanged carries the review, the norms check and the E2E waiver: Ready on green CI', async ($, on) => {
  const seen = await world($, on, { records: {}, tree: earlier(CLEAN_OLD), fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs).toEqual([READY_LINE.slice(0, -1)
    + ' (review carried from abcdef0, norms carried from abcdef0, e2e carried from abcdef0).'])
  // Each head is fingerprinted once, the earlier one over the head's commit count: the second read takes both from the data directory.
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(fingerprintRuns(seen)).toEqual([HEAD, OLD + ' x2'])
})

test('a directory named like a record file, in an earlier head, is no unreadable record: the rebase still carries', async ($, on) => {
  const tree = { ...earlier(CLEAN_OLD), [OLD_DIR + '/nested.json']: { kind: 'dir' as const, mtimeMs: 0 } }
  await world($, on, { records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
})

test('a rebase that leaves the diff unchanged carries the orchestrator\'s acceptance of the review', async ($, on) => {
  const accepted = at('review', 'accepted', { producer: 'orchestrator', detail: 'set aside: a.ts:3 — naming only' }, '2026-11-01T11:00:00Z')
  const tree = earlier([at('review', 'fail'), accepted, at('norms', 'pass'), at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' })])
  await world($, on, { records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
})

// The operator's ruling of 2026-12-26: what follows a review is its correction, which needs green CI and no second reading.
const STANDS = (result: string): string => 'review of abcdef0 (' + result + ') stands, corrected since'

test('commits pushed after a review need no second review: the review stands, Ready on green CI', async ($, on) => {
  const seen = await world($, on, { records: {}, tree: earlier(CLEAN_OLD), fingerprints: { [HEAD]: SAME, [OLD]: OTHER } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs.join('\n')).toContain(STANDS('pass') + ', norms carried from abcdef0, e2e carried from abcdef0')
})

test('with no review before them, commits that change the diff carry no record but the operator\'s E2E waiver', async ($, on) => {
  const tree = earlier([at('norms', 'pass'), at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' })])
  const seen = await world($, on, { records: {}, labels: ['Ready'], tree, fingerprints: { [HEAD]: SAME, [OLD]: OTHER } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs).toEqual(['github: acme/thing#12 back to Not Ready at 0123456. Missing: review: no record at 0123456;'
    + ' e2e carried from abcdef0'])
})

test('an E2E that failed before the correction does not stand with the review: it is run again', async ($, on) => {
  const tree = earlier([at('review', 'fail'), at('norms', 'pass'), at('e2e', 'fail')])
  await world($, on, { records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: OTHER } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  const out = await missingProbe($)
  expect(out.result).toContain('Missing: e2e: no record at 0123456; ' + STANDS('fail') + ', norms carried from abcdef0')
})

test('a review that failed stands once the commits have changed since: the correction needs green CI, no second review', async ($, on) => {
  const tree = earlier([at('review', 'fail'), at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' })])
  const seen = await world($, on, { records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: OTHER } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs.join('\n')).toContain(STANDS('fail'))
})

test('a review that failed is not corrected by other commits of the same diff: a squash or a merge of the base changes nothing', async ($, on) => {
  const tree = earlier([at('review', 'fail'), at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' })], OLD_DIR, 3)
  await world($, on, { records: {}, commits: 2, tree, fingerprints: { [HEAD]: SAME, [OLD]: OTHER }, diffs: { [HEAD]: SAME, [OLD]: SAME } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  const out = await missingProbe($)
  expect(out.result).toContain('Missing: review: no record at 0123456')
  expect(out.result).not.toContain('stands')
})

test('an E2E pass at the earlier head is carried with the review and norms', async ($, on) => {
  const tree = earlier([at('review', 'pass'), at('norms', 'pass'), at('e2e', 'pass')])
  await world($, on, { records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
})

test('a review that failed last at the earlier head is not carried, nor is a kind already recorded at the head', async ($, on) => {
  const tree = earlier([at('review', 'pass'), at('review', 'fail', {}, '2026-11-01T11:00:00Z'), at('norms', 'pass'), at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' })])
  const seen = await world($, on, {
    records: Object.fromEntries([record('e2e', 'fail')]), labels: ['Ready'], tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME },
  })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs).toEqual(['github: acme/thing#12 back to Not Ready at 0123456. Missing: review: no record at 0123456,'
    + ' e2e: fail at 0123456 by p-e2e; norms carried from abcdef0'])
})

test('a review failed at a later head of the same diff is not carried from an earlier head where it passed', async ($, on) => {
  const LATER = '1111111111111111111111111111111111111111'
  const tree = {
    ...earlier(CLEAN_OLD),
    ...earlier([at('review', 'fail', { head: LATER }, '2026-11-01T11:00:00Z')], RECORDS + '/acme/thing/' + LATER),
  }
  await world($, on, { autoMerge: ['acme/thing'], records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME, [LATER]: SAME } })
  const out = await missingProbe($)
  expect(out.result).toContain('Missing: review: no record at 0123456; norms carried from abcdef0, e2e carried from abcdef0.')
})

test('a second gate read with the records unchanged still reads Ready with the same carried kinds', async ($, on) => {
  const seen = await world($, on, { records: {}, tree: earlier(CLEAN_OLD), fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs).toEqual([READY_LINE.slice(0, -1)
    + ' (review carried from abcdef0, norms carried from abcdef0, e2e carried from abcdef0).'])
})

test('a head whose commits cannot be fingerprinted (a merge in the pull request) carries nothing but the E2E waiver, and says so in one line', async ($, on) => {
  const seen = await world($, on, { records: {}, labels: ['Ready'], tree: earlier(CLEAN_OLD), fingerprints: { [OLD]: SAME } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs).toEqual([
    'github: acme/thing#12: no review, norms record carried to 0123456: 0123456\'s commits cannot be fingerprinted: error: commit 1234567 is a merge',
    'github: acme/thing#12 back to Not Ready at 0123456. Missing: review: no record at 0123456;'
      + ' e2e carried from abcdef0',
  ])
})

// A head that merged the base: its commits cannot be told apart from the base's, its diff against the base can.
test('a head that merged the base carries the records of the head before the merge when the pull request\'s diff is unchanged', async ($, on) => {
  const seen = await world($, on, {
    records: {}, commits: 3, tree: earlier(CLEAN_OLD), merged: [HEAD], fingerprints: { [OLD]: SAME }, diffs: { [HEAD]: SAME, [OLD]: SAME },
  })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs).toEqual([READY_LINE.slice(0, -1)
    + ' (review carried from abcdef0, norms carried from abcdef0, e2e carried from abcdef0).'])
  // The earlier head is read over its own commit count, not the head's.
  expect(fingerprintRuns(seen)).toEqual([HEAD + ' x3', OLD + ' x2'])
})

test('a head that merged the base with a conflict resolved in its files keeps the review of before: it stands', async ($, on) => {
  const seen = await world($, on, {
    records: {}, commits: 3, tree: earlier(CLEAN_OLD), merged: [HEAD], fingerprints: { [OLD]: SAME }, diffs: { [HEAD]: OTHER, [OLD]: SAME },
  })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs.join('\n')).toContain(STANDS('pass'))
})

test('a head that merged the base carries from an earlier head that merged it too, whatever their commit counts', async ($, on) => {
  const seen = await world($, on, {
    records: {}, commits: 4, tree: earlier(CLEAN_OLD, OLD_DIR, 3), merged: [HEAD, OLD], diffs: { [HEAD]: SAME, [OLD]: SAME },
  })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(fingerprintRuns(seen)).toEqual([HEAD + ' x4', OLD + ' x3'])
})

test('a head with no merge carries from an earlier head that merged the base, of as many commits, when the diffs are the same', async ($, on) => {
  const seen = await world($, on, {
    records: {}, tree: earlier(CLEAN_OLD), merged: [OLD], fingerprints: { [HEAD]: SAME }, diffs: { [HEAD]: SAME, [OLD]: SAME },
  })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(fingerprintRuns(seen)).toEqual([HEAD, OLD + ' x2'])
})

test('an earlier head whose kept fingerprint holds no diff is asked again for it when the head merged the base', async ($, on) => {
  const tree = earlier(CLEAN_OLD)
  tree[fingerprintFile(OLD)] = { kind: 'file', mtimeMs: 0, text: JSON.stringify({ v: 3, repo: 'acme/thing', pr: 12, head: OLD, commits: 2, fingerprint: SAME }) }
  const seen = await world($, on, { records: {}, commits: 3, tree, merged: [HEAD], fingerprints: { [OLD]: SAME }, diffs: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(fingerprintRuns(seen)).toEqual([HEAD + ' x3', OLD + ' x2'])
  expect(JSON.parse(String(seen.files[fingerprintFile(OLD)]))).toEqual({ v: 3, repo: 'acme/thing', pr: 12, head: OLD, commits: 2, fingerprint: SAME, diff: SAME })
})

test('a head whose own diff cannot be read is blamed, not the earlier head that merged the base', async ($, on) => {
  const seen = await world($, on, {
    records: {}, labels: ['Ready'], tree: earlier(CLEAN_OLD), merged: [OLD], fingerprints: { [HEAD]: SAME }, diffs: { [OLD]: SAME },
  })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs[0]).toBe('github: acme/thing#12: no review, norms record carried to 0123456: 0123456\'s commits cannot be fingerprinted: pr-fingerprint answered no fingerprint')
})

test('a head that merged the base keeps the review of an earlier head with another diff, and the norms check that passed there', async ($, on) => {
  const seen = await world($, on, {
    records: {}, commits: 3, tree: earlier(CLEAN_OLD), merged: [HEAD], fingerprints: { [OLD]: SAME }, diffs: { [HEAD]: SAME, [OLD]: OTHER },
  })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs.join('\n')).toContain(STANDS('pass') + ', norms carried from abcdef0')
})

test('the records of another pull request with the same diff are never carried, nothing is fingerprinted', async ($, on) => {
  const tree = earlier(CLEAN_OLD.map(([name]) => at(String(name.split('.')[0]), name.startsWith('e2e') ? 'waived' : 'pass', { pr: 13, detail: 'no E2E, 2026-11-01' })))
  const seen = await world($, on, { records: {}, labels: ['Ready'], tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs[0]).toContain('Missing: review: no record at 0123456, e2e: no record at 0123456')
  expect(fingerprintRuns(seen)).toEqual([])
})

test('a refused merge names the records carried beside what is missing', async ($, on) => {
  const tree = earlier([at('review', 'pass'), at('norms', 'pass')])
  await world($, on, { autoMerge: ['acme/thing'], records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME }, ci: { result: 'FAILURE', failed: ['lint'] } })
  const out = await mergeProbe($)
  expect(out.deny).toContain('Missing: e2e: no record at 0123456, CI failed: lint; review carried from abcdef0, norms carried from abcdef0.')
})

test('an earlier head whose commits cannot be fingerprinted carries nothing, and says so in one line', async ($, on) => {
  const seen = await world($, on, {
    records: {}, labels: ['Ready'], tree: earlier(CLEAN_OLD), fingerprints: { [HEAD]: SAME },
    fingerprintFails: 'error: abcdef0 has fewer than 2 commits along its first parents',
  })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs[0]).toBe('github: acme/thing#12: no review, norms record carried to 0123456: abcdef0\'s commits cannot be fingerprinted:'
    + ' error: abcdef0 has fewer than 2 commits along its first parents')
  expect(seen.logs[1]).toContain('Missing: review: no record at 0123456')
})

test('a kept fingerprint of another version is computed again, and a kept count is fingerprinted once', async ($, on) => {
  const seen = await world($, on, { records: {}, tree: earlier(CLEAN_OLD), fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  seen.files[fingerprintFile(HEAD)] = JSON.stringify({ v: 2, fingerprint: OTHER, commits: 2 })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(fingerprintRuns(seen)).toEqual([HEAD, OLD + ' x2'])
  expect(JSON.parse(String(seen.files[fingerprintFile(OLD)]))).toEqual({ v: 3, repo: 'acme/thing', pr: 12, head: OLD, commits: 2, fingerprint: SAME })
})

test('an earlier head of more commits whose top ones are the head\'s keeps its passed review and norms check, and is not fingerprinted', async ($, on) => {
  const seen = await world($, on, {
    records: {}, commits: 2, tree: earlier(CLEAN_OLD, OLD_DIR, 3), fingerprints: { [HEAD]: SAME, [OLD]: SAME },
  })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs.join('\n')).toContain(STANDS('pass') + ', norms carried from abcdef0, e2e carried from abcdef0')
  expect(fingerprintRuns(seen)).toEqual([HEAD + ' x2'])
})

test('the commit count a gate read finds at its head is kept for when it is an earlier head', async ($, on) => {
  const seen = await world($, on, { commits: 4 })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(seen.files[fingerprintFile(HEAD)]))).toEqual({ v: 3, repo: 'acme/thing', pr: 12, head: HEAD, commits: 4 })
})

test('an earlier head whose commit count was never read carries nothing of the kinds it holds, and says so', async ($, on) => {
  const seen = await world($, on, { records: {}, labels: ['Ready'], tree: earlier(CLEAN_OLD, OLD_DIR, null), fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs[0]).toBe('github: acme/thing#12: no review, norms record carried to 0123456: abcdef0\'s commits cannot be fingerprinted:'
    + ' the pull request was never read at that head, its commit count is not known')
  expect(fingerprintRuns(seen)).toEqual([HEAD])
})

test('a review failed at a later head that cannot be fingerprinted is not carried from an earlier head where it passed', async ($, on) => {
  const LATER = '1111111111111111111111111111111111111111'
  const tree = {
    ...earlier(CLEAN_OLD),
    ...earlier([at('review', 'fail', { head: LATER }, '2026-11-01T11:00:00Z')], RECORDS + '/acme/thing/' + LATER),
  }
  const seen = await world($, on, { autoMerge: ['acme/thing'], records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await missingProbe($)
  expect(out.result).toContain('Missing: review: no record at 0123456; norms carried from abcdef0, e2e carried from abcdef0.')
  expect(seen.logs[0]).toBe('github: acme/thing#12: no review record carried to 0123456: 1111111\'s commits cannot be fingerprinted:'
    + ' error: commit 1234567 is a merge')
})

test('an earlier head whose records cannot be listed lets no earlier head carry, and says so', async ($, on) => {
  const LATER = '1111111111111111111111111111111111111111'
  const tree = { ...earlier(CLEAN_OLD), ...earlier([], RECORDS + '/acme/thing/' + LATER) }
  const seen = await world($, on, {
    records: {}, labels: ['Ready'], tree, unlistable: RECORDS + '/acme/thing/' + LATER, fingerprints: { [HEAD]: SAME, [OLD]: SAME, [LATER]: SAME },
  })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs[0]).toBe('github: acme/thing#12: no record carried to 0123456: the records of 1111111 cannot be listed:'
    + ' github: $.fs.list: EACCES ' + RECORDS + '/acme/thing/' + LATER)
  expect(seen.logs[1]).toContain('Missing: review: no record at 0123456, e2e: no record at 0123456')
  expect(fingerprintRuns(seen)).toEqual([])
})

test('a review record that does not parse at the head is not carried over from an earlier head, and is named', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], records: { 'review.20261102T100000Z.p-review.json': '{"v": 1, "kind": "rev' }, tree: earlier(CLEAN_OLD), fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await mergeProbe($)
  expect(out.deny).toContain('Missing: review: no record at 0123456, unreadable record review.20261102T100000Z.p-review.json;'
    + ' norms carried from abcdef0, e2e carried from abcdef0.')
  expect(fingerprintRuns(seen)).toEqual([HEAD, OLD + ' x2'])
})

test('a record that does not parse at the head and whose name gives no kind lets no kind be carried', async ($, on) => {
  const seen = await world($, on, { autoMerge: ['acme/thing'], records: { 'stray.json': 'not json' }, tree: earlier(CLEAN_OLD), fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const out = await mergeProbe($)
  expect(out.deny).toContain('Missing: review: no record at 0123456, e2e: no record at 0123456, unreadable record stray.json.')
  expect(fingerprintRuns(seen)).toEqual([])
})

test('a review record that does not parse at a later head of the same diff is not carried over from an earlier head, read after read', async ($, on) => {
  const LATER = '1111111111111111111111111111111111111111'
  const tree = {
    ...earlier(CLEAN_OLD),
    ...earlier([['review.20261101T110000Z.p-review.json', '']], RECORDS + '/acme/thing/' + LATER),
  }
  const seen = await world($, on, { autoMerge: ['acme/thing'], records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME, [LATER]: SAME } })
  for (const read of [1, 2]) {
    const out = await missingProbe($)
    expect(out.result).toContain('Missing: review: no record at 0123456; norms carried from abcdef0, e2e carried from abcdef0.')
    expect(seen.logs[read - 1]).toBe('github: acme/thing#12: no review record carried to 0123456:'
      + ' 1111111\'s record review.20261101T110000Z.p-review.json does not parse')
  }
})

test('an earlier head whose records name only other pull requests is read once, until a record lands in it', async ($, on) => {
  const tree = earlier([at('review', 'pass', { pr: 13 })])
  const seen = await world($, on, { records: {}, tree, fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  const oldReads = () => seen.reads.filter((path) => path.startsWith(OLD_DIR + '/')).length
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(oldReads()).toBe(1)
  expect(fingerprintRuns(seen)).toEqual([])
  const [name, text] = at('norms', 'pass')
  tree![OLD_DIR + '/' + name] = { kind: 'file', mtimeMs: 0, text }
  tree![OLD_DIR] = { kind: 'dir', mtimeMs: ++earlierMtime }
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  // Read again once it changed: the new record names the pull request, so it is fingerprinted.
  expect(oldReads()).toBe(3)
  expect(fingerprintRuns(seen)).toEqual([HEAD, OLD + ' x2'])
})

test('the daily pruning removes the fingerprints kept past 90 days with the old records', async ($, on) => {
  const now = Date.now()
  const tree: World['tree'] = {
    [RECORDS]: { kind: 'dir', mtimeMs: now },
    '/data': { kind: 'dir', mtimeMs: now },
    [fingerprintFile(OLD)]: { kind: 'file', mtimeMs: now - 100 * DAY },
    [fingerprintFile(HEAD)]: { kind: 'file', mtimeMs: now - 10 * DAY },
    '/data/auto-merge.json': { kind: 'file', mtimeMs: now - 100 * DAY },
  }
  const seen = await world($, on, { tree })
  expect(seen.runs.map((r) => r.argv)).toEqual([['rm', '-rf', '--', fingerprintFile(OLD)]])
})

// ---- the check plan of a pull request, and its durable waiver ----

const planOf = (e2e: Record<string, string>, norms: Record<string, string> = { need: 'required', reason: '' }) => ({
  v: 1, repo: 'acme/thing', pr: 12, e2e: { reason: '', ...e2e }, norms: { reason: '', ...norms }, review: { need: 'full', reason: '' }, at: '2026-11-14T09:00:00Z',
})
const planCall = (plan: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  ({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', plan, ...over })
// The plan as the orchestrator's review tool sends it: a call from that plugin, its answer as text.
const planned = async ($: Engine, plan: unknown) =>
  JSON.parse(String((await $.command.run({ command: 'emit-verdict', args: JSON.stringify({ pr: 12, repo: 'acme/thing', plan }) })).text))
const ONLY_REVIEW = Object.fromEntries([record('review', 'pass')])

test('a pull request whose plan needs no E2E is Ready with no E2E record, its line naming the plan\'s reason', async ($, on) => {
  const seen = await world($, on, { records: TWO, plan: planOf({ need: 'none', reason: 'docs only' }) })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
  expect(seen.logs).toEqual(['github: acme/thing#12 Ready at 0123456: a clean review, no E2E needed'
    + ' (check plan, 2026-11-14: docs only) and green CI hold at its head.'])
})

test('a plan that needs no norms check and screenshots in place of E2E leaves the review alone required', async ($, on) => {
  const plan = planOf({ need: 'screenshots', reason: 'a colour change' }, { need: 'none', reason: 'one CSS line' })
  const seen = await world($, on, { records: ONLY_REVIEW, plan })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.logs).toEqual(['github: acme/thing#12 Ready at 0123456: a clean review, no norms check needed (check plan, 2026-11-14:'
    + ' one CSS line), no E2E needed (check plan, 2026-11-14: desktop and mobile screenshots in its place, a colour change) and green CI hold at its head.'])
})

test('a plan that gives the review one pass is Not Ready with no review record', async ($, on) => {
  const plan = { ...planOf({ need: 'required' }), review: { need: 'required', reason: '', max: 1 } }
  const seen = await world($, on, { records: OTHERS_PASSED, plan })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

test('a plan that gives the review one pass is Ready once the review record passes', async ($, on) => {
  const plan = { ...planOf({ need: 'required' }), review: { need: 'required', reason: '', max: 1 } }
  const seen = await world($, on, { records: { ...OTHERS_PASSED, ...ONLY_REVIEW }, plan })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('a plan file that still gives the review none leaves it owed', async ($, on) => {
  const plan = { ...planOf({ need: 'required' }), review: { need: 'none', reason: 'a typo' } }
  const seen = await world($, on, { records: OTHERS_PASSED, plan })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

test('a plan that requires a review of two rounds stays Not Ready with no review record', async ($, on) => {
  const plan = { ...planOf({ need: 'required' }), review: { need: 'required', reason: '', max: 2 } }
  const seen = await world($, on, { records: OTHERS_PASSED, plan })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})

for (const [label, w] of [
  ['a plan that requires E2E', { records: TWO, plan: planOf({ need: 'required' }) }],
  ['a failed run under a plan that needs no E2E', { records: { ...TWO, ...Object.fromEntries([record('e2e', 'fail')]) }, plan: planOf({ need: 'none', reason: 'docs only' }) }],
  ['a plan that does not parse', { records: TWO, plan: planOf({ need: 'maybe' }) }],
] as const) {
  test('with ' + label + ' a pull request with no passed E2E stays Not Ready', async ($, on) => {
    const seen = await world($, on, w)
    await $.tool.call(gh('pr-gate', { pr: 12 }))
    expect(readinessRuns(seen)).toEqual([])
  })
}

test('the record tool writes the plan, posts it on the pull request, and the gate reads it at once', reviewing('orchestrator'), async ($, on) => {
  const seen = await world($, on, { records: TWO })
  const out = await planned($, { e2e: 'none: docs only', norms: 'required' })
  expect(out.deny).toBeUndefined()
  expect(out.result).toContain('github: check plan of acme/thing#12: e2e none, norms required, review required: max 3')
  expect(out.result).toContain('Ready at 0123456')
  expect(JSON.parse(String(seen.files[PLAN]))).toMatchObject({ v: 1, repo: 'acme/thing', pr: 12, e2e: { need: 'none', reason: 'docs only' }, norms: { need: 'required', reason: '' } })
  const comment = seen.runs.find((r) => r.command === 'pr-comment')
  expect(comment?.args?.['pr']).toBe(12)
  expect(comment?.args?.['body']).toContain('- e2e: none — docs only')
  expect(recordRun(seen)).toBeUndefined()
})

test('pr-plan answers the pull request\'s check plan as it stands, its number with or without #, with no engine run', async ($, on) => {
  const seen = await world($, on, { plan: { ...planOf({ need: 'required' }), review: { need: 'required', reason: '', max: 2 } } })
  const out = await $.tool.call(gh('pr-plan', { pr: 12 }))
  expect(JSON.parse(String(out.result))).toMatchObject({ repo: 'acme/thing', pr: 12, review: { need: 'required', max: 2 } })
  const hashed = await $.tool.call(gh('pr-plan', { pr: '#12' }))
  expect(JSON.parse(String(hashed.result)).review.max).toBe(2)
  expect(seen.runs).toEqual([])
})

test('pr-plan says when the pull request has no check plan, or one that does not parse', async ($, on) => {
  await world($, on, { plan: planOf({ need: 'maybe' }) })
  expect(((await $.tool.call(gh('pr-plan', { pr: 12 })))).result).toBe('no check plan for acme/thing#12')
  expect(((await $.tool.call(gh('pr-plan', { pr: 13 })))).result).toBe('no check plan for acme/thing#13')
  expect(((await $.tool.call(gh('pr-plan', {})))).isError).toBe(true)
})

test('pr-plan reads a former full plan file as a required review of the cap\'s rounds', async ($, on) => {
  await world($, on, { plan: planOf({ need: 'required' }) })
  expect(JSON.parse(String(((await $.tool.call(gh('pr-plan', { pr: 12 })))).result)).review).toEqual({ need: 'required', reason: '', max: 3 })
})

test('a plan is refused when a need is unknown, and taken without reasons', reviewing('orchestrator'), async ($, on) => {
  const seen = await world($, on)
  for (const plan of [{ e2e: 'required', norms: 'screenshots: x' }, { e2e: 'maybe' }, { review: 'maybe' }, []]) {
    expect((await planned($, plan)).deny).toContain('github: a check plan is')
  }
  expect(seen.files[PLAN]).toBeUndefined()
  expect((await planned($, { e2e: 'none', norms: 'none' })).deny).toBeUndefined()
  expect(JSON.parse(String(seen.files[PLAN])).e2e).toEqual({ need: 'none', reason: '' })
})

test('a new plan replaces the previous one, whatever it requires', reviewing('orchestrator'), async ($, on) => {
  const seen = await world($, on, { plan: planOf({ need: 'none', reason: 'docs only' }) })
  const stricter = await planned($, { e2e: 'required', norms: 'required' })
  expect(stricter.deny).toBeUndefined()
  expect(JSON.parse(String(seen.files[PLAN])).e2e.need).toBe('required')
  const lighter = await planned($, { e2e: 'none: changed my mind', norms: 'none: small', review: 'one-pass: small' })
  expect(lighter.deny).toBeUndefined()
  expect(JSON.parse(String(seen.files[PLAN])).e2e.need).toBe('none')
})

test('an E2E waiver is refused when the plan needs no E2E: nothing was planned to waive', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, plan: planOf({ need: 'none', reason: 'docs only' }) })
  const words = 'no E2E for this docs change, 2026-11-02'
  await ($).prompt.submit({ text: words, origin: { kind: 'composer' }, wait: false })
  const out = await $.tool.call(waiveCall(words))
  expect(out.deny).toContain('needs no E2E (none: docs only): a waiver lifts only a check the plan requires')
  expect(recordRun(seen)).toBeUndefined()
})

test('the operator\'s waiver at an earlier head stands for a later head of another diff', async ($, on) => {
  const waived = earlier([at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' })])
  const seen = await world($, on, { records: TWO, tree: waived, fingerprints: { [HEAD]: SAME, [OLD]: OTHER } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([['acme/thing', { pr: 12, state: 'ready' }]])
})

test('a failed run after the waiver at an earlier head voids it for the later heads', async ($, on) => {
  const failedLater = earlier([at('e2e', 'waived', { detail: 'no E2E, 2026-11-01' }), at('e2e', 'fail', {}, '2026-11-01T11:00:00Z')])
  const seen = await world($, on, { records: TWO, tree: failedLater, fingerprints: { [HEAD]: SAME, [OLD]: OTHER } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(readinessRuns(seen)).toEqual([])
})


test('the plan files are written through Write, observed, and through Bash, deletion included, unobserved', async ($, on) => {
  const seen = await world($, on)
  expect(((await $.tool.call({ tool: 'Write', file_path: PLAN, content: '{}' }))).deny).toBeUndefined()
  expect(seen.journal).toEqual(['github.exemption.write'])
  expect(((await $.tool.call(bash('touch "$CLAUDE_PLUGIN_DATA/check-plans/acme/12.json"')))).deny).toBeUndefined()
  expect(((await $.tool.call(bash('rm -rf "$CLAUDE_PLUGIN_DATA/check-plans/acme"')))).deny).toBeUndefined()
  expect(seen.journal).toEqual(['github.exemption.write'])
})

// ---- who writes the plan ----

test('a plan from the model itself, as an implementer would send it, is refused and writes nothing', async ($, on) => {
  const seen = await world($, on)
  const out = await $.tool.call(planCall({ e2e: 'none: docs only' }))
  expect(out.deny).toBe('github: a check plan is written by mcp__orchestrator__review, from an orchestrator session.')
  expect(seen.files[PLAN]).toBeUndefined()
})

for (const plugin of ['pr-review', 'norms', 'implement']) {
  test('a plan from the ' + plugin + ' plugin is refused', reviewing(plugin), async ($, on) => {
    const seen = await world($, on)
    expect((await planned($, { e2e: 'none: docs only' })).deny).toContain('mcp__orchestrator__review')
    expect(seen.files[PLAN]).toBeUndefined()
  })
}

// ---- the operator's waiver: his answer to one question, from any channel ----

const WAIVER_Q = 'Dispense d\'E2E pour acme/thing#12 : the plan required E2E for its API change, now reverted to docs only'
const askWaiver = ($: Engine, question = WAIVER_Q, labels = ['Accorder', 'Refuser']) => $.tool.call({
  tool: 'AskUserQuestion',
  questions: [{ question, header: 'E2E', multiSelect: false, options: labels.map((label) => ({ label, description: label })) }],
})
const consentWrites = (seen: Seen) => seen.writes.filter((w) => w.path.startsWith(CONSENTS + '/dialog-')).map((w) => JSON.parse(w.text))
// What the dialog's answer leaves, the module's date being its clock's.
const granted = (over: Record<string, unknown> = {}) => consent({ answer: 'Accorder', ...over })


test('a waiver dialog records nothing: a waiver rests on his quoted, dated words', async ($, on) => {
  const seen = await world($, on, { answer: 'Accorder' })
  await askWaiver($)
  await askWaiver($, WAIVER_Q, ['Accorder', 'Plus tard'])
  await askWaiver($, 'Merge acme/thing#12 ?')
  expect(consentWrites(seen)).toEqual([])
})



for (const [label, records] of [
  ['a « Refuser »', { a: consent({ answer: 'Refuser' }) }],
  ['a « Refuser » after an « Accorder »', { a: granted(), b: consent({ entry: 'b', answer: 'Refuser', at: '2026-11-04T10:00:00Z' }) }],
  ['an « Accorder » of another pull request', { a: granted({ subject: { kind: 'e2e-waiver', repo: 'acme/thing', pr: 13 } }) }],
  ['an answer that is no choice of the question', { a: consent() }],
  ['an « Accorder »', { a: granted() }],
] as const) {
  test('with ' + label + ' the E2E is not waived', async ($, on) => {
    const seen = await world($, on, { records: TWO, labels: ['Ready'], ...consentWorld(records) })
    await $.tool.call(gh('pr-gate', { pr: 12 }))
    expect(seen.logs).toEqual(['github: acme/thing#12 back to Not Ready at 0123456. Missing: e2e: no record at 0123456'])
  })
}



// ---- the operator's quoted words, with their date: from any channel, no consent record ----

const QUOTED = 'operator, 2026-11-03: ' + CONSENT_WORDS
const NO_CONSENT_FILE = (seen: Seen) => Object.keys(seen.files).filter((path) => path.includes('/consents/'))

test('an E2E waiver quoting the operator\'s dated words is written as given, with no consent record', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  const out = await $.tool.call(waiveCall(QUOTED))
  expect(out.deny).toBeUndefined()
  const argv = recordRun(seen)!
  expect(argv[argv.indexOf('--kind') + 1]).toBe('e2e')
  expect(argv[argv.indexOf('--result') + 1]).toBe('waived')
  expect(argv[argv.indexOf('--detail') + 1]).toBe(QUOTED)
  expect(NO_CONSENT_FILE(seen)).toEqual([])
})

test('an E2E waiver is written over a recorded « Refuser »: his later words, quoted, stand', async ($, on) => {
  const seen = await world($, on, consentWorld({ a: consent({ answer: 'Refuser' }) }))
  const out = await $.tool.call(waiveCall(QUOTED))
  expect(out.deny).toBeUndefined()
  expect(recordRun(seen)).toBeDefined()
})

for (const [why, detail] of UNQUOTED) {
  test('an E2E waiver with ' + why + ' is refused, and says what to quote', async ($, on) => {
    const seen = await world($, on)
    const out = await $.tool.call(waiveCall(detail))
    expect(out.deny).toContain('github: an E2E waiver rests on the operator\'s words, quoted in "detail" with their date')
    expect(recordRun(seen)).toBeUndefined()
  })
}

// ---- the operator's waiver of required norms: the same question, naming the check ----

const NORMS_Q = 'Dispense de normes pour acme/thing#12 : the plan required the norms check, the repository has no CONTRIBUTING.md'
// A plan that requires norms and needs no E2E: the review alone is recorded at the head.
const NORMS_REQUIRED = planOf({ need: 'none', reason: 'docs only' })
const normsAnswer = (answer: string, over: Record<string, unknown> = {}) =>
  consent({ subject: { kind: 'norms-waiver', repo: 'acme/thing', pr: 12 }, question: NORMS_Q, answer, ...over })
const NORMS_MISSING = 'github: acme/thing#12 back to Not Ready at 0123456. Missing: norms: no record at 0123456'



for (const [label, records] of [
  ['his « Refuser »', { a: normsAnswer('Refuser') }],
  ['an « Accorder » of the E2E only', { a: granted() }],
  ['his « Accorder »', { a: normsAnswer('Accorder') }],
] as const) {
  test('norms required by the plan with ' + label + ' stay missing', async ($, on) => {
    const seen = await world($, on, { records: ONLY_REVIEW, plan: NORMS_REQUIRED, labels: ['Ready'], ...consentWorld(records) })
    await $.tool.call(gh('pr-gate', { pr: 12 }))
    expect(seen.logs).toHaveLength(1)
    expect(seen.logs[0]).toStartWith(NORMS_MISSING)
    expect(seen.logs[0]).not.toContain('norms waived')
  })
}


test('a norms waiver quoting the operator\'s dated words is written as given, with no consent record', reviewing('norms'), async ($, on) => {
  const seen = await world($, on, { plan: NORMS_REQUIRED, git: CLEAN })
  const out = await verdict($, { kind: 'norms', result: 'waived', detail: QUOTED })
  expect(out.deny).toBeUndefined()
  const argv = recordRun(seen)!
  expect(argv[argv.indexOf('--kind') + 1]).toBe('norms')
  expect(argv[argv.indexOf('--detail') + 1]).toBe(QUOTED)
  expect(NO_CONSENT_FILE(seen)).toEqual([])
})

test('a norms waiver with no quoted words is refused', reviewing('norms'), async ($, on) => {
  const seen = await world($, on, { plan: NORMS_REQUIRED, ...consentWorld({ a: normsAnswer('Accorder') }) })
  const out = await verdict($, { kind: 'norms', result: 'waived', detail: '' })
  expect(out.deny).toContain('github: a norms waiver rests on the operator\'s words, quoted in "detail" with their date')
  expect(recordRun(seen)).toBeUndefined()
})

// ---- the deploy list ----

const INFRA = 'acme/infra'
const DEPLOYS = [
  { repo: INFRA, kind: 'command', argv: ['composer', 'deploy:api:prod'], env: 'prod' },
  { repo: INFRA, kind: 'command', argv: ['composer', 'deploy:api:staging'], env: 'staging' },
  { repo: INFRA, kind: 'skill', name: 'infra-deploy-prod', env: 'prod' },
  { repo: 'acme/site', kind: 'workflow', workflow: 'deploy.yml', input: 'environment' },
]
const deployList = (...grants: Array<[string, string]>) =>
  ({ repositories: grants.map(([repo, env]) => ({ repo, env })), commands: DEPLOYS })
const STAGING_ONLY = { deployList: deployList([INFRA, 'staging']) }
const PROD_DEPLOY = 'cd ~/infra && composer deploy:api:prod -- 1.2.3 > /tmp/log 2>&1'
const AUTO_DEPLOY_WORDS = '« infra passe en auto-deploy », 2026-11-18T19:35Z'
const setDeploy = (on: boolean, words: string, env = 'prod', extra: Record<string, unknown> = {}, repo = INFRA) =>
  gh('auto-deploy-set', { repo, env, on, words, ...extra }, undefined)
const deployGrants = (seen: Seen) => JSON.parse(String(seen.files[AUTO_DEPLOY])).repositories

test('a deploy of a repository the list does not grant for that environment is refused, and never runs', async ($, on) => {
  const seen = await world($, on, STAGING_ONLY)
  const out = await $.tool.call(bash(PROD_DEPLOY))
  expect(out.deny).toContain('acme/infra is not in the deploy list for prod')
  expect(out.deny).toContain('auto-deploy-set')
  expect(out.deny).not.toContain('\n')
  expect(seen.bash).toEqual([])
})

test('a deploy the list grants is not refused, whatever else the line does', async ($, on) => {
  const seen = await world($, on, STAGING_ONLY)
  const out = await $.tool.call(bash('composer deploy:api:staging'))
  expect(out.deny).toBeUndefined()
  expect(seen.bash).toEqual(['composer deploy:api:staging'])
})

test('a workflow, a skill and a script are refused the same way, and a deploy of no declared path is not read', async ($, on) => {
  const seen = await world($, on, STAGING_ONLY)
  const flow = await $.tool.call(bash('gh workflow run deploy.yml -f environment=prod'))
  expect(flow.deny).toContain('acme/site is not in the deploy list for prod')
  const skill = await $.tool.call({ tool: 'Skill', skill: 'infra-deploy-prod' })
  expect(skill.deny).toContain('acme/infra is not in the deploy list for prod')
  expect(seen.skills).toEqual([])
  const undeclared = await $.tool.call(bash('./scripts/other-deploy.sh prod'))
  expect(undeclared.deny).toBeUndefined()
  expect(seen.bash).toEqual(['./scripts/other-deploy.sh prod'])
})

test('a listed skill runs', async ($, on) => {
  const seen = await world($, on, { deployList: deployList([INFRA, 'prod']) })
  const out = await $.tool.call({ tool: 'Skill', skill: 'infra-deploy-prod' })
  expect(out.deny).toBeUndefined()
  expect(seen.skills).toEqual(['infra-deploy-prod'])
})

test('the list only denies: a granted deploy and an undeclared prod path both stay with the host\'s own decision', async ($, on) => {
  await world($, on, { deployList: deployList([INFRA, 'prod']), verdict: { decision: 'ask' } })
  for (const line of [PROD_DEPLOY, 'ssh deploy@api.prod.example.net ./release.sh']) {
    expect(((await $.tool.check({ tool: 'Bash', input: { command: line } }))).decision, line).toBe('ask')
  }
})

test('a deploy whose environment the call does not name is refused', async ($, on) => {
  const seen = await world($, on, STAGING_ONLY)
  const out = await $.tool.call(bash('gh workflow run deploy.yml'))
  expect(out.deny).toContain('its environment is none of dev, staging, prod')
  expect(seen.bash).toEqual([])
})

test('with no grant in the file every declared deploy is refused', async ($, on) => {
  const none = await world($, on, { deployList: { commands: DEPLOYS } })
  expect(((await $.tool.call(bash('composer deploy:api:staging')))).deny).toContain('not in the deploy list for staging')
  expect(none.bash).toEqual([])
})

test('a list that cannot be read lists nothing and says so in one line, and a deploy meets the host\'s decision', async ($, on) => {
  const seen = await world($, on, { deployList: '{not json' })
  const out = await $.tool.call(bash('composer deploy:api:prod'))
  expect(out.deny).toBeUndefined()
  expect(seen.logs.some((l) => l.includes('auto-deploy.json') && l.includes('unread'))).toBe(true)
})

// A world holding the operator's answer `text` to a round question asking auto-deploy of acme/infra on `env`.
function deployWorld(text: string = CONSENT_GRANT, env = 'prod', over: World = {}): World {
  const answered = consentWorld({
    a: consent({ subject: { kind: 'auto-deploy', repo: INFRA, env }, question: 'Auto-deploy infra on ' + env + '?', answer: text, by: 'coordinator' }),
  }, '/cfg/consents/acme/infra')
  return { ...answered, ...over, tree: { ...answered.tree, ...over.tree } }
}

test('auto-deploy-set grants one environment of a repository on the operator\'s quoted, dated words', async ($, on) => {
  const seen = await world($, on, deployWorld(CONSENT_GRANT, 'prod', STAGING_ONLY))
  const set = await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS, 'prod'))
  expect(set.deny).toBeUndefined()
  expect(set.isError).toBeUndefined()
  expect(deployGrants(seen)).toEqual([{ repo: INFRA, env: 'staging' }, { repo: INFRA, env: 'prod' }])
  expect(JSON.parse(String(seen.files[AUTO_DEPLOY])).commands).toEqual(DEPLOYS)
  expect(((await $.tool.call(bash(PROD_DEPLOY)))).deny).toBeUndefined()
})

test('words with no date are no consent: a list change is refused and writes nothing', async ($, on) => {
  const seen = await world($, on, STAGING_ONLY)
  for (const words of ['oui', CONSENT_GRANT, 'infra passe en auto-deploy']) {
    const out = await $.tool.call(setDeploy(true, words))
    expect(out.deny, words).toContain('github: auto-deploy-set rests on the operator\'s words, quoted in "words" with their date')
  }
  expect(deployGrants(seen)).toEqual([{ repo: INFRA, env: 'staging' }])
  expect(seen.writes).toEqual([])
})








test('auto-deploy-set on adds the declared commands on his dated words too', async ($, on) => {
  const seen = await world($, on, deployWorld())
  const declared = { kind: 'script', path: 'scripts/deploy.sh' }
  const out = await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS, 'prod', { commands: [declared] }))
  expect(out.deny).toBeUndefined()
  expect(JSON.parse(String(seen.files[AUTO_DEPLOY])).commands).toContainEqual({ repo: INFRA, ...declared })
})

// Two answers to the same question: the newest one is the operator's word.





test('auto-deploy-set off takes the environment out, and the deploy is refused again', async ($, on) => {
  const seen = await world($, on, deployWorld(CONSENT_GRANT, 'prod', { deployList: deployList([INFRA, 'staging'], [INFRA, 'prod']) }))
  expect(((await $.tool.call(setDeploy(false, AUTO_DEPLOY_WORDS, 'prod')))).deny).toBeUndefined()
  expect(deployGrants(seen)).toEqual([{ repo: INFRA, env: 'staging' }])
  expect(((await $.tool.call(bash(PROD_DEPLOY)))).deny).toContain('not in the deploy list for prod')
})

test('auto-deploy-set off says a repository that was not in the list was not, the commands it declares written all the same', async ($, on) => {
  const seen = await world($, on, deployWorld())
  const declared = { kind: 'script', path: 'scripts/deploy.sh' }
  const out = await $.tool.call(setDeploy(false, AUTO_DEPLOY_WORDS, 'prod', { commands: [declared] }))
  expect(out.result).toBe(INFRA + ' was not in auto-deploy on prod')
  expect(JSON.parse(String(seen.files[AUTO_DEPLOY])).commands).toContainEqual({ repo: INFRA, ...declared })
})

test('auto-deploy-set names a repository and an environment, and says in or out', async ($, on) => {
  const seen = await world($, on, deployWorld())
  expect(((await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS, 'prod', {}, 'infra')))).deny).toContain('owner/name')
  expect(((await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS, 'production')))).deny).toContain('"env"')
  expect(((await $.tool.call(gh('auto-deploy-set', { repo: INFRA, env: 'prod', words: AUTO_DEPLOY_WORDS }, undefined)))).deny).toContain('{"on": true}')
  expect(seen.writes).toEqual([])
})

test('auto-deploy-set adds the commands a repository declares as its deploys, and refuses a malformed one', async ($, on) => {
  const seen = await world($, on, deployWorld())
  const declared = { kind: 'script', path: 'scripts/deploy.sh' }
  expect(((await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS, 'prod', { commands: [declared] })))).deny).toBeUndefined()
  expect(JSON.parse(String(seen.files[AUTO_DEPLOY])).commands).toEqual([{ repo: INFRA, ...declared }])
  const bad = await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS, 'prod', { commands: [{ kind: 'cron' }] }))
  expect(bad.deny).toContain('"script", a "workflow" or a "skill"')
  expect(JSON.parse(String(seen.files[AUTO_DEPLOY])).commands).toEqual([{ repo: INFRA, ...declared }])
})

test('auto-deploy-set holds the file\'s lock, and releases it', async ($, on) => {
  const seen = await world($, on, deployWorld(CONSENT_GRANT, 'prod', STAGING_ONLY))
  await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS))
  expect(seen.runs.filter((r) => r.argv?.includes(AUTO_DEPLOY + '.lock')).map((r) => r.argv[0])).toEqual(['sh', 'rm'])
})

test('a malformed deploy list is never overwritten', async ($, on) => {
  const seen = await world($, on, deployWorld(CONSENT_GRANT, 'prod', { deployList: '{"repositories": [1]}' }))
  const out = await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS))
  expect(out.isError).toBe(true)
  expect(seen.files[AUTO_DEPLOY]).toBe('{"repositories": [1]}')
})

test('auto-deploy-set denied by a permission rule is refused', async ($, on) => {
  const seen = await world($, on, deployWorld(CONSENT_GRANT, 'prod', { verdict: { decision: 'deny', reason: 'no' } }))
  expect(((await $.tool.call(setDeploy(true, AUTO_DEPLOY_WORDS)))).deny).toBe('no')
  expect(seen.writes).toEqual([])
})

test('auto-deploy-list prints each environment granted', async ($, on) => {
  await world($, on, { deployList: deployList([INFRA, 'staging'], ['acme/site', 'dev']) })
  expect(((await $.tool.call(gh('auto-deploy-list', {}, undefined)))).result).toBe('acme/infra staging\nacme/site dev')
})

test('auto-deploy-list says when no repository is in auto-deploy', async ($, on) => {
  await world($, on)
  expect(((await $.tool.call(gh('auto-deploy-list', {}, undefined)))).result).toBe('no repository in auto-deploy')
})

test('the deploy list is refused to Write, Edit and Bash, and a read of it is not', async ($, on) => {
  const seen = await world($, on, STAGING_ONLY)
  for (const tool of ['Write', 'Edit']) {
    const out = await $.tool.call({ tool, file_path: AUTO_DEPLOY, content: '{}' })
    expect(out.deny, tool).toContain('the deploy list changes only through mcp__github__gh auto-deploy-set')
  }
  const home = await $.tool.call({ tool: 'Write', file_path: '/home/x/.claude/plugins/data/github-lounisbou/auto-deploy.json', content: '{}' })
  expect(home.deny).toContain('auto-deploy-set')
  for (const line of ['echo \'{}\' > /data/auto-deploy.json', 'cd ~/.claude/plugins/data/github-lounisbou && jq . auto-deploy.json > x && mv x auto-deploy.json']) {
    expect(((await $.tool.call(bash(line)))).deny, line).toContain('auto-deploy-set')
  }
  expect(seen.bash).toEqual([])
  expect(((await $.tool.call(bash('grep -n auto-deploy.json README.md')))).deny).toBeUndefined()
})

// ---- the light CI of a stacked pull request ----

const LIGHT_CI_FILE = '/cfg/light-ci/acme-thing.json'
const lightCiRun = (seen: Seen) => seen.runs.find((r) => String(r.argv[1]).endsWith('/engine/light_ci.py'))
const PENDING = { ci: { result: 'PENDING', running: 1 } }
const READY_BEFORE_CI = READY_LINE.slice(0, READY_LINE.indexOf(' green CI'))
// A repository whose light CI the operator configured: its stacked pull requests need their tests.
const LIGHT_CI_ON = { [LIGHT_CI_FILE]: { kind: 'file' as const, mtimeMs: 0, text: JSON.stringify({ command: ['npm', 'test'] }) } }

test('a stacked pull request with neither a tests record nor its checks green is not ready, and the gate names the light CI', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true, tree: LIGHT_CI_ON })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out).toEqual({ result: 'github: acme/thing#12 carries Not Ready at 0123456, Ready not put: not ready. Missing: tests: no record at'
    + ' 0123456 and its checks not green: stacked on feat-a, run mcp__github__light_ci {"action": "run", "pr": 12} from a clean checkout of its head.' })
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a light CI run rewrites the reading the reconciler kept at once: no reader holds the head as it stood before its record', async ($, on) => {
  const READING = '/cfg/pr-reconcile/acme/thing/12.json'
  const seen = await world($, on, { ...PENDING, stacked: true, tree: LIGHT_CI_ON, lightCi: { exitCode: 0, stdout: 'tests pass', stderr: '', result: 'pass' } })
  seen.files[READING] = JSON.stringify({
    v: 1, repo: 'acme/thing', pr: 12, head: HEAD, base: 'feat-a', draft: true, labels: ['Not Ready'], ci: { result: 'PENDING', running: 1, failed: [] },
    missing: ['tests: no record at 0123456'], at: '2026-11-01T09:00:00.000Z', fingerprint: 'before the record',
  })
  await $.tool.call({ tool: 'mcp__github__light_ci', action: 'run', pr: 12, repo: 'acme/thing' })
  const written = seen.writes.filter((write) => write.path.startsWith(READING)).map((write) => JSON.parse(write.text))
  expect(written.map((reading) => [reading.head, reading.missing, reading.labels, reading.fingerprint])).toEqual([[HEAD, [], ['Ready'], '']])
})

test('a stacked pull request is ready on its review and the light CI\'s tests passed at its head, CI still pending', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true, tree: LIGHT_CI_ON, records: { ...FOUR, ...Object.fromEntries([record('tests', 'pass', '2026-11-01T10:00:00Z', { producer: 'light-ci' })]) } })
  const out = await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(JSON.parse(String(out.result)).labels).toEqual(['Ready'])
  expect(seen.logs).toEqual([READY_BEFORE_CI + ' passed local tests (light-ci) hold at its head.'])
})

test('a tests record from another producer stands for nothing on a stacked pull request', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true, tree: LIGHT_CI_ON, records: { ...FOUR, ...Object.fromEntries([record('tests', 'pass')]) } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a stacked pull request with no tests record is ready on its checks green, and the line says green CI', async ($, on) => {
  const seen = await world($, on, { stacked: true, tree: LIGHT_CI_ON })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Ready'])
  expect(seen.logs).toEqual([READY_LINE])
})

test('a failed tests run, or a failed check, keeps a stacked pull request not ready over the other', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true, tree: LIGHT_CI_ON, records: { ...FOUR, ...Object.fromEntries([record('tests', 'fail', '2026-11-01T10:00:00Z', { producer: 'light-ci', detail: 'npm test — exit 1 — 4s' })]) } })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out.result).toEndWith('Missing: tests: fail at 0123456 by light-ci, npm test — exit 1 — 4s.')
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a stacked pull request whose checks are green at its head is ready over a failed local run', async ($, on) => {
  const seen = await world($, on, { stacked: true, tree: LIGHT_CI_ON, records: { ...FOUR, ...Object.fromEntries([record('tests', 'fail', '2026-11-01T10:00:00Z', { producer: 'light-ci', detail: 'npm test — exit 1 — 4s' })]) } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Ready'])
})

test('a failed local run keeps a stacked pull request of a repository with no CI at all not ready', async ($, on) => {
  const seen = await world($, on, { stacked: true, tree: LIGHT_CI_ON, ci: { result: 'NONE' },
    records: { ...FOUR, ...Object.fromEntries([record('tests', 'fail', '2026-11-01T10:00:00Z', { producer: 'light-ci', detail: 'npm test — exit 1 — 4s' })]) } })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out.result).toEndWith('Missing: tests: fail at 0123456 by light-ci, npm test — exit 1 — 4s.')
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a stacked pull request of a repository with no light CI file is ready on its review when no check runs at its head, the line saying so', async ($, on) => {
  const seen = await world($, on, { stacked: true, ci: { result: 'NONE', total: 0, running: 0 } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Ready'])
  expect(seen.logs).toEqual([READY_BEFORE_CI + ' no light CI configured for this repository hold at its head.'])
})

test('a stacked pull request of a repository with no light CI file is not ready while its check runs, CI still running', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out.result).toEndWith('Missing: CI still running.')
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a check that failed at a stacked pull request\'s head blocks it though its tests passed, and the gate refuses its merge', async ($, on) => {
  await world($, on, { stacked: true, tree: LIGHT_CI_ON, autoMerge: ['acme/thing'], ci: { result: 'FAILURE', failed: ['lint'] },
    records: { ...FOUR, ...Object.fromEntries([record('tests', 'pass', '2026-11-01T10:00:00Z', { producer: 'light-ci' })]) } })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }))
  expect(out.deny).toBe('github: pr-merge refused on acme/thing#12 at 0123456: not ready. Missing: CI failed: lint.' + REFUSAL_END)
})

test('the bottom pull request is unchanged: a tests record stands for no CI, and its merge waits on GitHub\'s check', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: false, records: { ...FOUR, ...Object.fromEntries([record('tests', 'pass', '2026-11-01T10:00:00Z', { producer: 'light-ci' })]) } })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out).toEqual({ result: 'github: acme/thing#12 carries Not Ready at 0123456, Ready not put: not ready. Missing: CI still running.' })
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a record on a light-lane stacked pull request no workflow starts on keeps it Ready: it owes no review', async ($, on) => {
  const seen = await world($, on, {
    gate: {
      repo: 'acme/thing', pr: 12, state: 'open', draft: false, head: HEAD, labels: ['Ready'], stacked: true, base: 'feat-a', changed: 130, mine: true,
      ci: { result: 'NONE', total: 0, running: 0, failed: [], skipped: [], unstarted: true },
    },
    tree: LIGHT_CI_ON,
    records: Object.fromEntries([record('tests', 'pass', '2026-11-01T10:00:00Z', { producer: 'light-ci' }), record('e2e', 'pass')]),
    git: CLEAN,
  })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'ran the smoke suite' })
  expect(String(out.result)).not.toContain('Missing:')
  expect(seen.runs.filter((run) => run.command === 'pr-readiness')).toEqual([])
})

test('the same record with the repository\'s light CI off still owes the review', async ($, on) => {
  await world($, on, {
    gate: {
      repo: 'acme/thing', pr: 12, state: 'open', draft: false, head: HEAD, labels: ['Ready'], stacked: true, base: 'feat-a', changed: 130, mine: true,
      ci: { result: 'NONE', total: 0, running: 0, failed: [], skipped: [], unstarted: true },
    },
    tree: { [LIGHT_CI_FILE]: { kind: 'file', mtimeMs: 0, text: JSON.stringify({ off: 'non, pas pour ce projet', at: '2026-11-14T18:30:00Z' }) } },
    records: Object.fromEntries([record('tests', 'pass', '2026-11-01T10:00:00Z', { producer: 'light-ci' }), record('e2e', 'pass')]),
    git: CLEAN,
  })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass', detail: 'ran the smoke suite' })
  expect(String(out.result)).toEndWith('back to Not Ready at 0123456. Missing: review: no record at 0123456')
})

test('a stacked pull request of a repository whose light CI the operator refused is ready on its review when no check runs at its head, the line saying so with its date', async ($, on) => {
  const seen = await world($, on, { stacked: true, ci: { result: 'NONE', total: 0, running: 0 },
    tree: { [LIGHT_CI_FILE]: { kind: 'file', mtimeMs: 0, text: JSON.stringify({ off: 'non, pas pour ce projet', at: '2026-11-14T18:30:00Z' }) } } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Ready'])
  expect(seen.logs).toEqual([READY_BEFORE_CI + ' the operator\'s refusal of light CI for this repository (2026-11-14) hold at its head.'])
})

test('a stacked pull request of a repository whose light CI the operator refused is not ready while its check runs, CI still running', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true,
    tree: { [LIGHT_CI_FILE]: { kind: 'file', mtimeMs: 0, text: JSON.stringify({ off: 'non, pas pour ce projet', at: '2026-11-14T18:30:00Z' }) } } })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out.result).toEndWith('Missing: CI still running.')
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a Ready pull request that conflicts with its base moves to Not Ready, and the answer names the conflict', async ($, on) => {
  const seen = await world($, on, { labels: ['Ready'], mergeable: false, mergeable_state: 'dirty' })
  const out = await $.tool.call(gh('pr-readiness', { pr: 12, state: 'ready' }))
  expect(out.result).toEndWith('Missing: conflict with base.')
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a light CI file that cannot be read refuses nothing', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true,
    tree: { [LIGHT_CI_FILE]: { kind: 'file', mtimeMs: 0, text: '{"off": ' } } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Not Ready'])
})

test('a rebase that leaves a stacked pull request\'s diff unchanged carries its tests record', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true, records: {},
    tree: { ...LIGHT_CI_ON, ...earlier([...CLEAN_OLD, at('tests', 'pass', { producer: 'light-ci' })]) }, fingerprints: { [HEAD]: SAME, [OLD]: SAME } })
  await $.tool.call(gh('pr-gate', { pr: 12 }))
  expect(seen.pull?.labels).toEqual(['Ready'])
  expect(seen.logs[0]).toContain('passed local tests (light-ci) hold at its head')
  expect(seen.logs[0]).toContain('tests carried from abcdef0')
})

test('the model may not record tests through the record tool, which names the light CI', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', kind: 'tests', result: 'pass' })
  expect(out.deny).toBe('github: tests records are written by mcp__github__light_ci alone, from the run of the project\'s command: this tool writes e2e only.')
  expect(recordRun(seen)).toBeUndefined()
})

test('light_ci run runs the script in the checkout named with the session, then the gate follows its record', async ($, on) => {
  const seen = await world($, on, { ...PENDING, stacked: true, tree: { ...CHECKOUTS, ...LIGHT_CI_ON }, gitIn: { [REVIEW_DIR]: REVIEW_ORIGIN },
    lightCi: { exitCode: 0, stdout: 'tests pass at 0123456 of acme/thing#12: npm test — exit 0 — 9s; output /tmp/x.log; record /r.json\n', stderr: '', result: 'pass' } })
  const out = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'run', pr: 12, dir: REVIEW_DIR })
  const run = lightCiRun(seen)!
  expect(run.argv.slice(2, 6)).toEqual(['run', '--pr', '12', '--session'])
  expect(run.argv[6]).toContain('guard-session-')
  expect(run.argv.slice(7)).toEqual(['--budget', '570'])
  expect(out.result).toBe('tests pass at 0123456 of acme/thing#12: npm test — exit 0 — 9s; output /tmp/x.log; record /r.json\n'
    + READY_BEFORE_CI + ' passed local tests (light-ci) hold at its head.')
  expect(seen.pull?.labels).toEqual(['Ready'])
})

const forgeRun = (seen: Seen) => seen.runs.filter((r) => String(r.argv[1]).endsWith('/engine/forge_status.py')).map((r) => r.argv.slice(2))
const flagOf = (argv: readonly string[], name: string) => argv[argv.indexOf(name) + 1]

test('a record the tool writes is posted to the forge at its head at once', async ($, on) => {
  const written = HEAD_DIR + '/e2e.20261102T100000Z.session-e2e.json'
  const [, text] = record('e2e', 'pass', '2026-11-02T10:00:00Z', { producer: 'session-e2e' })
  const seen = await world($, on, { git: CLEAN, labels: ['Ready'], tree: { [written]: { kind: 'file', mtimeMs: 1, text } } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(out.result).toBe(written)
  const posts = forgeRun(seen)
  expect(posts).toHaveLength(1)
  expect(['--repo', '--head', '--what', '--state', '--description'].map((name) => flagOf(posts[0] ?? [], name)))
    .toEqual(['acme/thing', HEAD, 'e2e', 'success', 'v1 2026-11-02T10:00:00Z pass session-e2e'])
})

test('a record whose status the forge refuses is not written, and the answer names the refusal', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, forgeFails: 'error: cannot post readiness/e2e at 0123456: HTTP 403: Resource not accessible by integration' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(out.isError).toBe(true)
  expect(out.result).toMatch(new RegExp('^github: the e2e record of acme/thing#12 \\(pass: stated, not computed: \\) is not written: '
    + 'the forge refused its status \\(error: cannot post readiness/e2e at 0123456: HTTP 403: Resource not accessible by integration\\)\\. Record it again once the forge takes it\\.$'))
  expect(seen.runs.filter((r) => String(r.argv[1]).endsWith('/engine/record.py')).map((r) => r.argv.includes('--status'))).toEqual([true])
  expect(readinessRuns(seen)).toEqual([])
})

test('a record\'s status reaches the forge before the record is written, at the instant the status gives', async ($, on) => {
  const seen = await world($, on, { git: CLEAN })
  await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  const steps = seen.runs.filter((r) => /\/engine\/(record|forge_status)\.py$/.test(String(r.argv[1]))).map((r) => {
    const argv = r.argv.map(String)
    if (argv[1]?.endsWith('/forge_status.py')) return 'post ' + flagOf(argv, '--what')
    return argv.includes('--status') ? 'status' : 'write at ' + flagOf(argv, '--at')
  })
  expect(steps).toEqual(['status', 'post e2e', 'write at 2026-11-02T10:00:00Z'])
})

test('a record whose status record.py does not give is not posted nor written, and the answer says what it gave', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, recordStatus: '{"what": "e2e", "state": "success"}\n' })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(out).toEqual({ result: 'github: record.py --status gave no status to post: {"what": "e2e", "state": "success"}', isError: true })
  expect(forgeRun(seen)).toEqual([])
  expect(seen.runs.filter((r) => String(r.argv[1]).endsWith('/engine/record.py')).map((r) => r.argv.includes('--status'))).toEqual([true])
})

test('a record whose write fails once its status is posted is an error that says the status is on the forge', async ($, on) => {
  const seen = await world($, on, { git: CLEAN, recordWriteFails: { exitCode: 1, stderr: 'error: cannot write the record: disk full\n' } })
  const out = await $.tool.call({ tool: 'mcp__github__record', pr: 12, repo: 'acme/thing', result: 'pass' })
  expect(out).toEqual({ result: 'error: cannot write the record: disk full (its status is on the forge: the reconciler copies it here)', isError: true })
  expect(forgeRun(seen)).toHaveLength(1)
  expect(readinessRuns(seen)).toEqual([])
})

test('light_ci run leaves its record\'s post to the script: the module posts nothing', async ($, on) => {
  const [name] = record('tests', 'pass', '2026-11-02T10:00:00Z')
  const line = 'tests pass at 0123456 of acme/thing#12: npm test — exit 0 — 9s; output /tmp/x.log; record ' + HEAD_DIR + '/' + name + '\n'
  const seen = await world($, on, { ...PENDING, stacked: true, tree: { ...CHECKOUTS, ...LIGHT_CI_ON }, gitIn: { [REVIEW_DIR]: REVIEW_ORIGIN },
    lightCi: { exitCode: 0, stdout: line, stderr: '', result: 'pass' } })
  const out = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'run', pr: 12, dir: REVIEW_DIR })
  expect(forgeRun(seen)).toEqual([])
  expect(out.result).toBe(line + READY_BEFORE_CI + ' passed local tests (light-ci) hold at its head.')
})

test('light_ci run that writes nothing is an error with its line, and the gate is not read', async ($, on) => {
  const seen = await world($, on, { lightCi: { exitCode: 1, stdout: '', stderr: 'error: acme/thing has no light CI: no /cfg/light-ci/acme-thing.json\n' } })
  const out = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'run', pr: 12, repo: 'acme/thing' })
  expect(out).toEqual({ result: 'error: acme/thing has no light CI: no /cfg/light-ci/acme-thing.json', isError: true })
  expect(gates(seen)).toBe(0)
})

test('light_ci status answers the script\'s line; a call with no action, no pull request or a bad repository is refused', async ($, on) => {
  const seen = await world($, on, { lightCi: { exitCode: 0, stdout: 'acme/thing: off: non, 2026-11-14; /cfg/light-ci/acme-thing.json\n', stderr: '' } })
  const status = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'status', repo: 'acme/thing' })
  expect(status).toEqual({ result: 'acme/thing: off: non, 2026-11-14; /cfg/light-ci/acme-thing.json' })
  expect(lightCiRun(seen)!.argv.slice(2)).toEqual(['status', '--repo', 'acme/thing'])
  const none = await $.tool.call({ tool: 'mcp__github__light_ci' })
  expect(none.deny).toContain('takes {"action": "run", "pr": <n>} or {"action": "status"}')
  const noPr = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'run' })
  expect(noPr.deny).toBe('github: name the pull request: {"action": "run", "pr": <n>}')
  const badRepo = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'status', repo: 'thing' })
  expect(badRepo.deny).toBe('github: repo is owner/name, got: thing')
  const relative = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'status', dir: 'co' })
  expect(relative.deny).toBe('github: dir is the absolute path of the checkout, got: co')
})

test('light_ci refused by a permission rule runs nothing', async ($, on) => {
  const seen = await world($, on, { verdict: { decision: 'deny', reason: 'no light CI here' } })
  const out = await $.tool.call({ tool: 'mcp__github__light_ci', action: 'run', pr: 12 })
  expect(out.deny).toBe('no light CI here')
  expect(lightCiRun(seen)).toBeUndefined()
})

// ---- the subject of each refusal of the record tool ----

// Each call names its repository, which is not the session checkout's: a subject read from anywhere else shows.
const NAMED = { repo: 'Acme/Thing' }
const DIRTY = { ...CLEAN, 'status --porcelain -uno': { exitCode: 0, stdout: ' M a.ts\n' } }
const MOVED_AT = { 'log -g -1 --date=unix --format=%gd HEAD': { exitCode: 0, stdout: 'HEAD@{1000}\n' } }

// Each of these refusals comes after the repository and the pull request are checked.
const CHECKED_REFUSALS: Array<[string, World, { tool: string } & Record<string, unknown>]> = [
  ['waiver-unplanned', { git: CLEAN, plan: planOf({ need: 'none', reason: 'docs only' }) }, { ...waiveCall('no E2E for this docs change, 2026-11-02'), ...NAMED }],
  ['unquoted-words', { git: CLEAN }, { ...waiveCall(''), ...NAMED }],
  ['gate-unread', { git: CLEAN, gateFails: 'error: boom' }, { ...e2eCall, ...NAMED }],
  ['dirty-checkout', { git: DIRTY }, { ...e2eCall, ...NAMED }],
  ['runtime-not-applicable', { git: CLEAN, files: [{ filename: 'hooks/register.ts' }] }, { ...noneCall('documentation only'), ...NAMED }],
  ['e2e-unrun', { git: { ...CLEAN, ...MOVED_AT } }, { tool: 'mcp__github__record', pr: 12, ran: 'npm run e2e', ...NAMED }],
]

for (const [code, w, call] of CHECKED_REFUSALS) {
  test('the record refusal ' + code + ' carries the repository and the pull request of the record', async ($, on) => {
    const seen = await world($, on, { ...w, git: { ...SESSION_ORIGIN, ...w.git } })
    await $.tool.call(call)
    expect(subjects(seen)).toEqual([['refusal', 'github.record.' + code, 'acme/thing', 12]])
  })
}

for (const [code, plugin, records, over] of [
  // Refused before the repository is checked: the call's own words.
  ['kind', 'norms', FOUR, { exempt: true, kind: undefined, result: undefined }],
  ['acceptance-writer', 'pr-review', FAILED_AT_HEAD, {}],
  ['pass-over-fail', 'orchestrator', FAILED_AT_HEAD, { result: 'pass' }],
] as const) {
  test('the record refusal ' + code + ' of the ' + plugin + ' plugin carries the repository and the pull request of the call', reviewing(plugin), async ($, on) => {
    const seen = await world($, on, { records, git: { ...SESSION_ORIGIN, ...CLEAN } })
    await verdict($, { ...NAMED, ...over })
    expect(subjects(seen)).toEqual([['refusal', 'github.record.' + code, 'acme/thing', 12]])
  })
}

test('the record refusal self-review carries the repository and the pull request of the record', reviewing('pr-review'), async ($, on) => {
  const tree: NonNullable<World['tree']> = {}
  const seen = await world($, on, { git: { ...SESSION_ORIGIN, ...CLEAN }, tree })
  await $.tool.call(bash('git push origin feat-a'))
  const kept = '/cfg/pushed-heads/' + HEAD
  tree[kept] = { kind: 'file', mtimeMs: 1, text: String(seen.writes.find((one) => one.path === kept)?.text) }
  await verdict($, { ...NAMED, result: 'pass' })
  expect(subjects(seen)).toEqual([['refusal', 'github.record.self-review', 'acme/thing', 12]])
})

// The host says which agent calls and of what type: the review of a fresh reviewer counts in the session that pushed the head.
const AGENTS = [{ id: 'a-coder', type: 'implement:coder' }, { id: 'a-reviewer', type: 'implement:reviewer' }, { id: 'a-other', type: 'general-purpose' }]

async function pushedBy($: Engine, on: Parameters<typeof world>[1], agentId?: string, records: World['records'] = {}) {
  // An event of the host that core does not type.
  ;(on as unknown as (event: string, hook: () => unknown) => void)('agent.list', () => ({ value: AGENTS }))
  const tree: NonNullable<World['tree']> = {}
  const seen = await world($, on, { git: { ...SESSION_ORIGIN, ...CLEAN }, tree, records })
  await $.tool.call({ ...bash('git push origin feat-a'), ...(agentId === undefined ? {} : { agentId }) })
  const kept = '/cfg/pushed-heads/' + HEAD
  tree[kept] = { kind: 'file', mtimeMs: 1, text: String(seen.writes.find((one) => one.path === kept)?.text) }
  return seen
}
const agentReview = ($: Engine, agentId: string, over: Record<string, unknown> = {}) =>
  $.tool.call({ tool: 'mcp__github__record', pr: 12, kind: 'review', result: 'pass', detail: 'nothing kept', agentId, ...NAMED, ...over })

for (const pusher of [undefined, 'a-coder']) {
  test('a reviewer agent records the review of a head pushed by ' + (pusher ?? 'its session'), async ($, on) => {
    const seen = await pushedBy($, on, pusher)
    const out = await agentReview($, 'a-reviewer')
    expect(out.deny).toBeUndefined()
    const written = seen.runs.map((run) => run.argv.join(' ')).filter((line) => line.includes('/engine/record.py'))
    expect(written.length > 0 && written.every((line) => line.includes('--kind review --result pass --producer implement '))).toBe(true)
  })
}

for (const failer of ['another session', 'an agent of its own session'] as const) {
  test('no reviewer agent passes a head whose review ' + failer + ' failed; it may fail it again', async ($, on) => {
    const session = failer === 'another session' ? 'elsewhere' : 'guard-session-' + (sessions + 1)
    const failed = Object.fromEntries([record('review', 'fail', '2026-11-01T11:00:00Z', { producer: 'implement', session })])
    const seen = await pushedBy($, on, undefined, failed)
    expect(String((await agentReview($, 'a-reviewer')).deny)).toContain('no second agent passes it at the same head')
    expect(recordRun(seen)).toBeUndefined()
    expect((await agentReview($, 'a-reviewer', { result: 'fail' })).deny).toBeUndefined()
  })
}

test('a reviewer agent that pushed the head itself, or an agent of another type, records no review', async ($, on) => {
  await pushedBy($, on, 'a-reviewer')
  expect(String((await agentReview($, 'a-reviewer')).deny)).toContain('that did not write it')
  expect(String((await agentReview($, 'a-other')).deny)).toContain('review records are written by their producer')
  expect(String((await agentReview($, 'a-other')).deny)).toContain('/implement:review')
  expect(String((await agentReview($, 'a-coder')).deny)).toContain('review records are written by their producer')
})

test('a record refused before its repository is checked carries the one the call names, ahead of the origin of its dir', async ($, on) => {
  const seen = await world($, on, { git: SESSION_ORIGIN, gitIn: { [REVIEW_DIR]: REVIEW_ORIGIN }, tree: CHECKOUTS })
  await $.tool.call(planCall({ e2e: 'none: docs only' }, { repo: 'Acme/Named', dir: REVIEW_DIR }))
  expect(subjects(seen)).toEqual([['refusal', 'github.record.plan-writer', 'acme/named', 12]])
})

// ---- the git-flow rule: into main of the operator's git-flow repositories, a release or a hotfix only ----

const FLOW = 'geonativefr/front-office'
const FLOW_ORIGIN = { 'remote get-url origin': { exitCode: 0, stdout: 'git@github.com:' + FLOW + '.git\n' } }
const onBranch = (branch: string) => ({ ...FLOW_ORIGIN, 'rev-parse --abbrev-ref HEAD': { exitCode: 0, stdout: branch + '\n' } })
const pullOf = (base: string, head: string) => ({ '': [{ number: 12, base: { ref: base }, head: { ref: head } }] })
const FLOW_REFUSED = 'github.main-head.refused'

test('a pr-create into main of a git-flow repository from a head that is no release or hotfix is refused before the engine', async ($, on) => {
  const seen = await world($, on, { git: onBranch('feat/login') })
  for (const args of [{ head: 'feat/x' }, {}, { head: 'release/1.2' }, { head: 'release/v1.2.3' }, { head: 'hotfix/' }, { head: 'develop', base: 'main' }]) {
    const out = await $.tool.call(gh('pr-create', { title: 'fix: x', ...args }, FLOW))
    expect(out.deny, JSON.stringify(args)).toContain('github: pr-create into main of ' + FLOW + ' from ')
    expect(out.deny, JSON.stringify(args)).toContain('comes from release/X.Y.Z or hotfix/* only')
  }
  expect(commands(seen)).not.toContain('pr-create')
  expect(seen.journal).toEqual(Array(6).fill(FLOW_REFUSED))
})

test('a pr-create into main of a git-flow repository from a release or a hotfix, into another base, or of another repository goes through', async ($, on) => {
  const seen = await world($, on, { git: onBranch('release/4.10.0') })
  for (const [args, repo] of [
    [{ head: 'release/1.2.3' }, FLOW], [{ head: 'hotfix/login' }, 'GeonativeFR/infra'], [{}, FLOW],
    [{ head: 'feat/x', base: 'develop' }, FLOW], [{ head: 'feat/x' }, 'acme/thing'],
  ] as const) {
    const out = await $.tool.call(gh('pr-create', { title: 'fix: x', ...args }, repo))
    expect(out.deny, JSON.stringify(args)).toBeUndefined()
  }
  expect(commands(seen).filter((command) => command === 'pr-create').length).toBe(5)
  // The head pr-create opens from when the call names none: the checkout's branch, read.
  expect(commands(seen)).toContain('git rev-parse --abbrev-ref HEAD')
  expect(seen.journal).toEqual([])
})

test('a pr-merge into main of a git-flow repository is refused for a feature head, before any merge', async ($, on) => {
  const refused = await world($, on, { pulls: pullOf('main', 'feat/x'), autoMerge: [FLOW] })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }, FLOW))
  expect(out.deny).toContain('github: pr-merge into main of ' + FLOW + ' from feat/x refused')
  expect(commands(refused)).toEqual(['pr-get'])
  expect(refused.journal).toEqual([FLOW_REFUSED])
})

for (const [base, head] of [['main', 'release/2.0.0'], ['main', 'hotfix/x'], ['develop', 'feat/x']]) {
  test('a pr-merge of ' + head + ' into ' + base + ' of a git-flow repository passes the rule, to the ready gate', async ($, on) => {
    const seen = await world($, on, { pulls: pullOf(String(base), String(head)), autoMerge: [FLOW] })
    const out = await $.tool.call(gh('pr-merge', { pr: 12 }, FLOW))
    expect(String(out.deny ?? '')).not.toContain('git-flow')
    expect(commands(seen).slice(0, 2)).toEqual(['pr-get', 'pr-gate'])
    expect(seen.journal).not.toContain(FLOW_REFUSED)
  })
}

test('a pr-merge of a git-flow repository whose pull request cannot be read is refused', async ($, on) => {
  const seen = await world($, on, { autoMerge: [FLOW] })
  const out = await $.tool.call(gh('pr-merge', { pr: 12 }, FLOW))
  expect(out.deny).toContain('from a head that cannot be read refused')
  expect(seen.journal).toEqual([FLOW_REFUSED])
})

test('a Bash gh pr create, gh.py pr-create, gh pr merge or gh api merge into main of a git-flow repository from a feature is refused', async ($, on) => {
  const seen = await world($, on, { git: onBranch('feat/login'), pulls: pullOf('main', 'feat/x'), autoMerge: [FLOW], defaultBranch: 'main' })
  for (const line of [
    'gh pr create -R ' + FLOW + ' -B main -H feat/x -t "fix: x" -b ' + BODY_OK,
    'gh pr create --draft -t "fix: x" -b ' + BODY_OK,
    ENGINE + ' pr-create --repo ' + FLOW + ' --title "fix: x" --draft',
    'gh pr merge 12 -R ' + FLOW + ' --merge --match-head-commit ' + HEAD,
    'gh api -X PUT repos/' + FLOW + '/pulls/12/merge -f sha=' + HEAD,
  ]) {
    const out = await $.tool.call(bash(line))
    expect(out.deny, line).toContain(' into main of ' + FLOW + ' from ')
  }
  expect(seen.bash).toEqual([])
  expect(seen.journal).toEqual(Array(5).fill(FLOW_REFUSED))
})

test('a Bash gh pr create into a git-flow repository from a release, a hotfix, or into its default branch develop goes through', async ($, on) => {
  const seen = await world($, on, { git: onBranch('feat/login'), defaultBranch: 'develop' })
  const lines = [
    'gh pr create -R ' + FLOW + ' -B main -H release/1.2.3 -t "fix: x" -b ' + BODY_OK,
    'gh pr create -R ' + FLOW + ' --base main --head hotfix/login -t "fix: x" -b ' + BODY_OK,
    'gh pr create -t "fix: x" -b ' + BODY_OK,
    ENGINE + ' pr-create --repo ' + FLOW + ' --title "fix: x" --base develop',
  ]
  for (const line of lines) expect((await $.tool.call(bash(line))).deny, line).toBeUndefined()
  expect(seen.bash).toEqual(lines)
  // gh pr create with no base opens into the default branch, read.
  expect(commands(seen)).toContain('api-get')
  expect(seen.journal).toEqual([])
})

test('the rule reads the origin only for an opening that names no repository: no other Bash line pays a git run', async ($, on) => {
  const seen = await world($, on, { git: onBranch('feat/login') })
  for (const line of ['git status', 'npm test', 'gh pr view 12', 'gh pr merge 12 -R acme/thing --merge', 'gh pr create -R acme/thing -t "fix: x" -b ' + BODY_OK, ENGINE + ' pr-create --repo acme/thing --title "fix: x"']) {
    await $.tool.call(bash(line))
  }
  expect(seen.runs.filter((r) => r.argv[0] === 'git')).toEqual([])
  // A merge naming no repository reads no origin for the rule: the one git run is its refusal's journal subject, as before.
  await $.tool.call(bash('gh pr merge 12 --merge'))
  expect(seen.runs.filter((r) => r.argv[0] === 'git').length).toBe(1)
})
