// hooks/tests/stop-gate.test.ts
// An orchestrator's turn end: the deadline race, the parsers of the launcher's listing and the
// chain, the refusals of a declared done or deferred wait, and the handler over a faked $ — every
// field the classic.Stop event really carries pinned by a test that fails under the wrong spelling.
// The stop always passes, nothing journalled: what stays is what the turn end does — the module's
// tick on the busy agents and the pull requests, the idle agents' windows, and the sweep.
import { expect, test } from 'claude-code/testing'
import {
  withDeadline, isDegradedPass,
  deferredRows, listing, ownAgents, hostStatusOf, openRows, watchNumberOf, pullRequestOf,
  checkWakeDone, chainEntries, isSuccessorSpawn, hostTasks,
  NOTICE_TTL_MS, busyWake, parseGoalsCheck, goalsPaths, NOTHING_WAKES, type DeclaredWait,
  orchestrationOf, ownerOf, isOwnRecord, recordsWithOpenRows,
  waitLine, unansweredQuestions, questionsLeft, launchRefusal, refusedLaunchLeft, proseQuestionLeft,
} from '../stop-gate.ts'
import { gateAnnouncement, register as registerGuards } from '../guards.ts'
import { register as registerRefusedWrites } from '../refused-writes.ts'
import { deleteSession } from '../supervision.ts'
import { oweRound, owedOf, settleOwed } from '../review-close.ts'
import { register as registerRedTests, LIGHT_CI } from '../red-tests.ts'
import { register as registerWait, ASK_FIRST, Declarations, parseDeclaration } from '../wait.ts'
import { HELD_DELIVERY } from '../relay.ts'
import { WAIT_TOOL } from '../../core/orchestration.ts'
import { prFilePath, PR_FILE_VERSION } from '../../core/pr-file.ts'
import { journalled, logLineOf, blockOf, prQueryRun } from './fakes.ts'
import { capture, hookOf, hooksOn, hostOf } from '../../core/capture.ts'
import { fieldsOf, type Events, type Hook, type Host, type Matcher, type Noun, type ProcessRunInit, type ToolSpec } from '../../core/host.ts'

// The host a hook under test is handed: every noun, those a fake does not set throwing.
type World = Host<Noun>
type StopEvent = Events['classic.Stop']
// The chain beneath a hook: it answers what it is handed.
type Pass = (x: unknown) => Promise<unknown>
const through: Pass = async x => x
// A decision's or an answer's fields, as a test reads them.
type Read = { readonly case?: unknown; readonly reason?: unknown; readonly warn?: unknown; readonly detail?: unknown; readonly block?: unknown; readonly result?: unknown; readonly isError?: unknown }
const fieldsIn = (value: unknown): Read => fieldsOf(value) ?? {}
import { VERDICT_LIMIT } from '../../core/verdict.ts'

// A question block in the decide shape, the text a turn's message may still carry around its wait.
const ASKED = ['**Question 1 of 1**', '_Subject_ : the report', '- **A** : yes', '- **B** : no'].join('\n')

// A question this session asked with `ask` (question.ts), open in the round.
const askedHere = (over: object = {}) => JSON.stringify({
  v: 2, id: 'q-a1b2c3-1', sender: { session: 'a1b2c3', name: 'Orch: belt', role: 'orchestrator', machine: 'box-1' },
  subject: 'the report', context: 'what is known', ask: 'Which one?', choices: [], recommended: null, why: null,
  blocks: 'the mode', status: 'open', at: '2026-11-14T10:00:00Z', answer: null, seq: 1, ...over,
})
const ASKED_HERE = askedHere()


// --- the decision shapes -----------------------------------------------------------------

test('a CI read that exceeds its time bound degrades to pass-and-log', async () => {
  const slow = new Promise((resolve) => setTimeout(resolve, 250))
  const outcome = await withDeadline(slow, 10)
  expect(isDegradedPass(outcome) && outcome.decision).toBe('pass')
})

test('the read that wins the race is answered as itself, and the degraded pass is told apart', async () => {
  const outcome = await withDeadline(Promise.resolve('the launcher said'), 10)
  expect(outcome).toBe('the launcher said')
  expect(isDegradedPass(outcome)).toBe(false)
  expect(isDegradedPass(await withDeadline(new Promise(() => undefined), 10))).toBe(true)
})

test('work given a deadline is cancelled at the deadline, never left to write later', async () => {
  const wrote: string[] = []
  let seen: AbortSignal | null = null
  const outcome = await withDeadline(async (signal: AbortSignal) => {
    seen = signal
    await new Promise(resolve => setTimeout(resolve, 60))
    if (!signal.aborted) wrote.push('late')
    return 'finished'
  }, 10)
  expect(isDegradedPass(outcome)).toBe(true)
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(seen!.aborted).toBe(true)
  expect(wrote).toEqual([])
  // Within its deadline the work is answered as itself, its signal never aborted.
  let kept: AbortSignal | null = null
  expect(await withDeadline(async (signal: AbortSignal) => { kept = signal; return 'in time' }, 50)).toBe('in time')
  expect(kept!.aborted).toBe(false)
  // A failure of the work is the work's own, not a degraded pass.
  await expect(withDeadline(async () => { throw new Error('the read broke') }, 50)).rejects.toThrow('the read broke')
})

// --- the ported parsers ------------------------------------------------------------------

test('the listing parses the launcher rows and drops the marks', () => {
  const rows = listing('w1/t1 | /dev/ttys001 | a title | Orch: belt | self\nw1/t2 | /dev/ttys002 | ⠋ Agent: belt | Agent: belt-p3 | hidden\nnot a row\n')
  expect(rows).toEqual([
    { tty: '/dev/ttys001', title: 'a title', name: 'Orch: belt' },
    { tty: '/dev/ttys002', title: '⠋ Agent: belt', name: 'Agent: belt-p3' },
  ])
})

test('a chain file with one corrupt line reads as empty', () => {
  // The launcher's chain_read empties the whole file on one bad line (its writes are
  // atomic, so a bad line means the file is not a chain), and the remains of a
  // non-atomic write must not anchor on a stranger's surviving entry.
  expect(chainEntries('{"tab_id":"T1","tty":"/dev/ttys002","owner":"17"}\nnot json\n{"tab_id":"T2","tty":"/dev/ttys003","owner":"17"}\n')).toEqual([])
  expect(chainEntries('{"tab_id":"T1","tty":"/dev/ttys002"}\n{"tty":"/dev/ttys003"}\n'))
    .toEqual([{ tab_id: 'T1', tty: '/dev/ttys002', owner: '', resident: false }])
})

test('own agents are the owner entries that still run one, an idle resident left out', () => {
  const rows = listing('w1/t2 | /dev/ttys002 | ⠋ Agent: belt | Agent: belt-p3\nw1/t3 | /dev/ttys003 | ✳ Agent: idle | Agent: idle-p3\nw1/t4 | /dev/ttys004 | ✳ Agent: resident | Agent: resident-p3\nw1/t5 | /dev/ttys005 | a plain shell | (host default)\n')
  const entries = [
    { tab_id: 'T1', tty: '/dev/ttys002', owner: '17', resident: false },
    { tab_id: 'T2', tty: '/dev/ttys003', owner: '17', resident: false },
    { tab_id: 'T3', tty: '/dev/ttys004', owner: '17', resident: true },
    { tab_id: 'T4', tty: '/dev/ttys005', owner: '17', resident: false },
    { tab_id: 'T5', tty: '/dev/ttys006', owner: 'someone-else', resident: false },
  ]
  expect(ownAgents(rows, entries, '17')).toEqual([
    { label: 'Agent: belt-p3', state: 'busy', tty: '/dev/ttys002' },
    { label: 'Agent: idle-p3', state: 'idle', tty: '/dev/ttys003' },
  ])
  // With no owner known, no entry is counted: a recycled tty's occupant would be.
  expect(ownAgents(rows, entries, '')).toEqual([])
  // The host's own status outranks the glyph, which lags a turn's start: a tab still
  // reading ✳ whose session the host records busy is busy.
  const busy = ownAgents(rows, entries, '17', new Map([['/dev/ttys003', 'busy' as const]]))
  expect(busy.find(a => a.tty === '/dev/ttys003')?.state).toBe('busy')
})

test("the host's session record is read for its status alone", () => {
  expect(hostStatusOf('{"pid":77,"status":"busy","statusUpdatedAt":1}')).toBe('busy')
  expect(hostStatusOf('{"pid":77,"status":"idle"}')).toBe('idle')
  expect(hostStatusOf('{"pid":77,"status":"compacting"}')).toBeNull()
  expect(hostStatusOf('{"pid":77}')).toBeNull()
  expect(hostStatusOf('torn')).toBeNull()
})

test('a pull request is read from the branch and the answer, or not at all', () => {
  expect(pullRequestOf('feat/belt', '{"number":160,"state":"OPEN"}')).toEqual({ number: '160', state: 'OPEN' })
  expect(pullRequestOf(null, '{"number":160,"state":"OPEN"}')).toBeNull()
  // Ready is the label of that name; an answer with no labels says nothing of it.
  expect(pullRequestOf('feat/belt', '{"number":160,"state":"OPEN","labels":[{"name":"Ready"}]}')).toEqual({ number: '160', state: 'OPEN', ready: true })
  expect(pullRequestOf('feat/belt', '{"number":160,"state":"OPEN","labels":[{"name":"ready-ish"}]}')).toEqual({ number: '160', state: 'OPEN', ready: false })
  expect(pullRequestOf('feat/belt', '{"number":160,"state":"OPEN","labels":[]}')).toEqual({ number: '160', state: 'OPEN', ready: false })
  // The repository comes from the address the answer carries.
  expect(pullRequestOf('feat/belt', '{"number":160,"state":"OPEN","url":"https://github.com/acme/app/pull/160"}')).toEqual({ number: '160', state: 'OPEN', repo: 'acme/app' })
  expect(pullRequestOf('feat/belt', null)).toBeNull()
  expect(pullRequestOf('feat/belt', 'not json')).toBeNull()
})

test('open rows are the records still open, one per register path', () => {
  expect(openRows([
    '{"id":"r-12","label":"the report row","state":"open"}\n{"id":"r-13","state":"closed"}\n',
    'not json\n{"id":"r-14","state":"open"}\n',
  ])).toEqual(['r-12 (the report row)', 'r-14 (no label)'])
})

test('the pull request number is the log name, the base watches apart', () => {
  expect(watchNumberOf('here-pr160.log')).toBe('160')
  expect(watchNumberOf('owner_repo-pr12.log')).toBe('12')
  expect(watchNumberOf('here-pr160-base.log')).toBeNull()
  expect(watchNumberOf('notes.txt')).toBeNull()
})

// --- the refusals of a declared done or deferred wait (wait.ts) -----------------------------

test('a declared done is refused on open rows, and taken with none', () => {
  expect(checkWakeDone({ deferred: [] })).toBeNull()
  expect(checkWakeDone({ deferred: ['r-12 (the report row)'] })).toEqual({
    case: 'not-done',
    reason: 'Not done: row r-12 (the report row) is open. Dispatch it, close it, or say what blocks it'
      + ' — or, if the operator deferred it, set its revisit date (dispatch-record.sh blocker <record> <id> "until <ISO UTC time> — <reason>"), record his ruling with dispatch-record.sh defer <record> <id> --ruling "<his words, dated>" '
      + 'and declare a deferred wait.',
  })
})

// --- the wiring --------------------------------------------------------------------------

const HOME = '/tmp/h'
const STATE = `${HOME}/.claude/claude-orchestrator`
const RECORD = '/tmp/h/rec/round.jsonl'
const STAMP = `${STATE}/sweep.stamp`
const PROJECTS = `${HOME}/.claude/projects`
const TRANSCRIPT = `${HOME}/elsewhere/s-stop.jsonl`
const LAUNCHER = '/plugins/orch-root/skills/iterm-agents/scripts/iterm-agent.sh'
const WORKSPACE = '/plugins/orch-root/skills/orchestrator/scripts/workspace.sh'
const GOALS_SH = '/plugins/orch-root/skills/orchestrator/scripts/goals.sh'
const GOALS_FILE = '/tmp/h/rec/goals.md'

const BUSY_ROW = 'w1/t2 | /dev/ttys002 | ⠋ Agent: belt | Agent: belt-p3'
const IDLE_ROW = 'w1/t3 | /dev/ttys003 | ✳ Agent: idle | Agent: idle-p3'
const OWNED = '{"tab_id":"T1","tty":"/dev/ttys002","owner":"17"}\n'

// The paths that hang off the state root: the shell gate kept them under one root and the
// override moves them as one. The module's own log is not among them — it stays in the
// config dir, which is exactly what the override test below pins.
function statePaths(root: string) {
  return {
    root,
    chain: `${root}/chains/ttys001.jsonl`,
    register: `${root}/records/a1b2c3`,
    heads: `${root}/stop-gate/a1b2c3.mheads`,
    stamp: `${root}/sweep.stamp`,
    ci: `${root}/ci-watch`,
    ignored: `${root}/ignored-checks`,
  }
}

type Setup = {
  transcript?: string
  noLaunchName?: boolean
  launchName?: string
  chain?: string
  listing?: string
  records?: string[]
  heads?: string | undefined
  ciLogs?: Record<string, { mtimeMs: number; text: string }>
  ps?: string
  agentCwd?: string
  agentBranch?: string
  // The agent's checkout HEAD, as `git rev-parse HEAD` prints it.
  agentHead?: string
  prAnswer?: string
  workspace?: string
  top?: string
  env?: Record<string, string>
  hangListing?: boolean
  failCiList?: boolean
  stampMtimeMs?: number
  sweep?: { exitCode: number; stdout: string; stderr: string }
  hangSweep?: boolean
  // Called as the sweep starts, which then never answers: the machine going to sleep.
  sleepSweep?: () => void
  sweepStartFail?: boolean
  origin?: string
  ignoredText?: string
  failIgnoredRead?: boolean
  failLogRead?: boolean
  hangHeadsWrite?: boolean
  hostRecord?: string
  agentRow?: string
  // The answer of `gh pr view <ref>` by its first argument (a branch, or the number of another pull request), over prAnswer.
  prByRef?: Record<string, string>
  // The panes the home server lists (`<tty> <pane id> <state>` a line), read by the tab-state write.
  panes?: string
  selfBin?: string
  goals?: { exitCode: number; stdout: string } | 'hang'
  goalsShown?: string
  round?: Record<string, string>
  // The session rows of the store (store/sessions/<name>), by file name.
  sessions?: Record<string, string>
  roundHang?: 'list' | 'read'
  // The to-do list of the session (todo.ts), read from the module's todo directory.
  todos?: string
  // The owner file of the register's record, and further registered records beside it, each
  // with its text, its owner file and its goals.md reading.
  recordOwner?: string
  shared?: { path: string; text: string; owner?: string; goals?: { exitCode: number; stdout: string } }[]
  // The busy agent's host process on ttys002 (its pid), and further files read by path.
  busyAgentPid?: string
  files?: Record<string, string>
  // The forge's open pull requests by repository, answering the machine file's query (prQueryRun): the
  // records registry then lists this session's register, and the file written is read back.
  forge?: Record<string, string>
  // A record another session of the machine registered (its predecessor's, `records/p9z8`), with its text and its owner file.
  predecessor?: { path: string; text: string; owner?: string }
}

function fakeDollar(setup: Setup): { dollar: World; written: string[]; ran: string[]; wrote: Record<string, string>; stamp: { atRun?: string | undefined }; inits: Record<string, ProcessRunInit | undefined> } {
  const inits: Record<string, ProcessRunInit | undefined> = {}
  const written: string[] = []
  const ran: string[] = []
  const wrote: Record<string, string> = {}
  const stamp: { atRun?: string | undefined } = {}
  const env: Readonly<Record<string, string>> = {
    HOME, ITERM_SESSION_ID: 'w0t0:2:17',
    ORCHESTRATOR_HOST_CLI: 'hostcli', ...(setup.env ?? {}),
  }
  // The fake serves whatever root the module resolves: the default config-dir root, or the
  // override's when the setup sets one.
  const S = statePaths(env['ORCHESTRATOR_STATE_DIR'] ?? STATE)
  const plugin = { name: 'orchestrator', root: '/plugins/orch-root' }
  const dollar = hostOf({
    // The launcher's scripts are found under the engine's $.plugin.root: the
    // environment above deliberately carries no CLAUDE_PLUGIN_ROOT, as live.
    plugin,
    session: { id: async () => 'a1b2c3' },
    env: { get: async (name: string) => env[name] },
    fs: {
      read: async (p: string) => {
        if (p === S.chain) return setup.chain ?? ''
        if (p === S.register) return [...(setup.records ? [RECORD] : []), ...(setup.shared ?? []).map(r => r.path)].map(r => `${r}\n`).join('')
        if (p === RECORD) return (setup.records ?? [])[0] ?? ''
        if (p === `${RECORD}.owner` && setup.recordOwner !== undefined) return `${setup.recordOwner}\n`
        if (p === `${S.root}/records/p9z8` && setup.predecessor !== undefined) return `${setup.predecessor.path}\n`
        for (const record of [...(setup.shared ?? []), ...(setup.predecessor ? [setup.predecessor] : [])]) {
          if (p === record.path) return record.text
          if (p === `${record.path}.owner` && record.owner !== undefined) return `${record.owner}\n`
        }
        if (p === S.heads) return setup.heads ?? ''
        if (p === S.ignored) {
          if (setup.failIgnoredRead) throw new Error('EACCES: permission denied')
          if (setup.ignoredText !== undefined) return setup.ignoredText
          // Absent: the same answer a missing file gives.
          throw new Error(`ENOENT: ${p}`)
        }
        if (p === `${HOME}/.claude/sessions/77.json` && setup.hostRecord !== undefined) return setup.hostRecord
        if (setup.files?.[p] !== undefined) return setup.files[p]
        // The refused launch the module keeps in the session's store file, as it was written.
        if (p.startsWith(`${S.root}/store/refused/`) && wrote[p] !== undefined) return wrote[p]!
        if (setup.forge !== undefined && wrote[p] !== undefined) return wrote[p]!
        if (p === `${S.root}/stop-gate/a1b2c3.goals` && setup.goalsShown !== undefined) return setup.goalsShown
        if (p.startsWith(`${S.root}/store/sessions/`) && setup.sessions?.[p.slice(`${S.root}/store/sessions/`.length)] !== undefined) return setup.sessions[p.slice(`${S.root}/store/sessions/`.length)]!
        if (setup.roundHang === 'read' && (p.startsWith(`${S.root}/round/`))) return new Promise(() => undefined)
        const asked = p.startsWith(`${S.root}/round/`) ? setup.round?.[p.slice(S.root.length + 7)] : undefined
        if (asked !== undefined) return asked
        if (p.startsWith(`${S.root}/todo/`) && setup.todos !== undefined) return setup.todos
        if (p.startsWith(`${S.ci}/`)) {
          // The owner file is read before its log: the log's own read is the one that fails.
          if (setup.failLogRead && !p.endsWith('.session')) throw new Error('EIO: the log cannot be read')
          return setup.ciLogs?.[p.slice(S.ci.length + 1)]?.text ?? ''
        }
        throw new Error(`ENOENT: unread: ${p}`)
      },
      write: async (p: string, text: string) => {
        if (p === S.heads && setup.hangHeadsWrite) return new Promise(() => undefined)
        wrote[p] = text
      },
      stat: async (p: string) => {
        if (p === TRANSCRIPT && setup.transcript !== undefined) {
          return { kind: 'file', size: setup.transcript.length, mtimeMs: 0, isLink: false }
        }
        if (p === S.stamp && setup.stampMtimeMs !== undefined) {
          return { kind: 'file', size: 12, mtimeMs: setup.stampMtimeMs, isLink: false }
        }
        throw new Error('ENOENT')
      },
      list: async (p: string) => {
        if (p === S.ci) {
          if (setup.failCiList) throw new Error('the ci-watch directory cannot be read')
          return Object.entries(setup.ciLogs ?? {}).map(([name, log]) => (
            { name, kind: 'file', size: log.text.length, mtimeMs: log.mtimeMs, isLink: false }
          ))
        }
        if (p === PROJECTS) return []
        if (p === `${S.root}/records` && (setup.forge !== undefined || setup.predecessor !== undefined)) {
          return [...(setup.forge !== undefined ? ['a1b2c3'] : []), ...(setup.predecessor ? ['p9z8'] : [])].map(name => ({ name, kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false }))
        }
        if (p === `${HOME}/.claude/sessions` && setup.hostRecord !== undefined) return [{ name: '77.json', kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false }]
        if (p === `${S.root}/store/sessions`) return Object.keys(setup.sessions ?? {}).map(name => ({ name, kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false }))
        if (p === `${S.root}/round`) {
          if (setup.roundHang === 'list') return new Promise(() => undefined)
          return Object.entries(setup.round ?? {}).map(([name, text]) => ({ name, kind: 'file', size: text.length, mtimeMs: 0, isLink: false }))
        }
        return []
      },
      exists: async (p: string) => (p === GOALS_FILE && setup.goals !== undefined)
        || (setup.shared ?? []).some(record => record.goals !== undefined && p === `${record.path.replace(/\/[^/]*$/, '')}/goals.md`),
    },
    process: {
      run: async (argv: readonly string[], init?: ProcessRunInit) => {
        inits[argv.join(' ')] = init
        const line = logLineOf(argv)
        if (line !== null) {
          written.push(line)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        const block = blockOf(argv, () => setup.transcript ?? '')
        if (block !== null) return { exitCode: 0, stdout: block, stderr: '' }
        ran.push(argv.join(' '))
        // The store's rename (core's renameArgv, `mv -f <temporary> <path>`): the file lands on its name.
        if (argv[0] === 'mv') { wrote[argv[3]!] = wrote[argv[2]!]!; return { exitCode: 0, stdout: '', stderr: '' } }
        if (setup.forge !== undefined) {
          const asked = prQueryRun(argv, repo => setup.forge?.[repo] ?? null)
          if (asked !== null) return asked
          if (argv[0] === 'sh' && String(argv[2] ?? '').includes('set -C')) return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'tmux') {
          const answer = argv[3] === 'display-message' ? '1|home:@3.%7\n' : argv[3] === 'list-panes' ? setup.panes ?? '' : ''
          return { exitCode: 0, stdout: answer, stderr: '' }
        }
        if (argv[0] === 'sh') {
          return { exitCode: 0, stdout: '123 ttys001\n', stderr: '' }
        }
        if (argv[0] === 'ps' && argv[1] === '-t' && argv[2] === 'ttys001') {
          // The session's own process, as the listing prints it.
          const bin = setup.selfBin ?? 'hostcli'
          return { exitCode: 0, stdout: setup.noLaunchName ? `  501 ${bin}\n` : `  501 ${bin} --name ${setup.launchName ?? 'Orch: belt'}\n`, stderr: '' }
        }
        if (argv[0] === 'ps' && argv[1] === '-t' && argv[2] === 'ttys002' && setup.busyAgentPid) return { exitCode: 0, stdout: `${setup.busyAgentPid}\n`, stderr: '' }
        if (argv[0] === 'ps' && argv[1] === '-t' && argv[2] === 'ttys003') {
          // The idle agent's host process: its pid, then its working directory.
          return { exitCode: 0, stdout: setup.agentRow ?? '   77 hostcli\n', stderr: '' }
        }
        if (argv[0] === 'ps') return { exitCode: 0, stdout: setup.ps ?? '1 ??\n', stderr: '' }
        if (argv[0] === 'lsof') {
          return { exitCode: 0, stdout: `p77\nn${setup.agentCwd ?? '/tmp/h/work/belt'}\n`, stderr: '' }
        }
        if (argv[0] === 'git' && argv[3] === 'remote') {
          return setup.origin ? { exitCode: 0, stdout: `${setup.origin}\n`, stderr: '' } : { exitCode: 128, stdout: '', stderr: 'no origin' }
        }
        if (argv[0] === 'git' && argv[3] === 'symbolic-ref') {
          return setup.agentBranch ? { exitCode: 0, stdout: setup.agentBranch, stderr: '' } : { exitCode: 1, stdout: '', stderr: '' }
        }
        if (argv[0] === 'git' && argv[3] === 'rev-parse' && argv[4] === 'HEAD' && argv[2] === '/tmp/h/work/belt') {
          return setup.agentHead ? { exitCode: 0, stdout: `${setup.agentHead}\n`, stderr: '' } : { exitCode: 128, stdout: '', stderr: '' }
        }
        if (argv[0] === 'git' && argv[3] === 'rev-parse') {
          return argv[2] === '/tmp/h/work/repo' && setup.top
            ? { exitCode: 0, stdout: `${setup.top}\n`, stderr: '' }
            : { exitCode: 128, stdout: '', stderr: '' }
        }
        if (argv[0] === 'gh') {
          const byRef = setup.prByRef?.[argv[3] ?? '']
          if (byRef !== undefined) return { exitCode: 0, stdout: byRef, stderr: '' }
          // Another pull request, asked by its number in its repository, has only the answer given for it.
          if (argv[4] === '-R') return { exitCode: 1, stdout: '', stderr: 'no answer' }
          return setup.prAnswer ? { exitCode: 0, stdout: setup.prAnswer, stderr: '' } : { exitCode: 1, stdout: '', stderr: 'no answer' }
        }
        if (argv[0] === 'bash' && argv[1] === LAUNCHER) {
          if (setup.hangListing) return new Promise(() => undefined)
          return { exitCode: 0, stdout: setup.listing ?? '', stderr: '' }
        }
        if (argv[0] === 'bash' && argv[1] === WORKSPACE && argv[2] === 'sweep') {
          // The stamp as it stood when the sweep began: it must already be written.
          stamp.atRun = wrote[S.stamp]
          if (setup.sweepStartFail) return Promise.reject(new Error('spawn bash ENOENT'))
          if (setup.hangSweep) return new Promise(() => undefined)
          if (setup.sleepSweep !== undefined) {
            setup.sleepSweep()
            return new Promise(() => undefined)
          }
          return { exitCode: setup.sweep?.exitCode ?? 0, stdout: setup.sweep?.stdout ?? '', stderr: setup.sweep?.stderr ?? '' }
        }
        if (argv[0] === 'bash' && argv[1] === WORKSPACE) return { exitCode: 0, stdout: setup.workspace ?? '', stderr: '' }
        if (argv[0] === 'bash' && argv[1] === GOALS_SH) {
          const sharedGoals = (setup.shared ?? []).find(record => `${record.path.replace(/\/[^/]*$/, '')}/goals.md` === argv[3])
          if (sharedGoals?.goals) return { exitCode: sharedGoals.goals.exitCode, stdout: sharedGoals.goals.stdout, stderr: '' }
          if (setup.goals === 'hang') return new Promise(() => undefined)
          return { exitCode: setup.goals?.exitCode ?? 2, stdout: setup.goals?.stdout ?? '', stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, written, ran, wrote, stamp, inits }
}

// `declarations`: given, the guards share it with the caller, as the host shares the wait module's.
type Guards = {
  'classic.Stop': Hook<World, Events['classic.Stop']>
  'prompt.submit': Hook<World, Events['prompt.submit']>
  // The guard on Bash, the last tool call it registers.
  'tool.call': Hook<World, Events['tool.call']>
  'session.start': Hook<World, Events['session.start']>
}
function mounted(declarations: Declarations = new Declarations()): { handlers: Guards; matchers: { 'classic.Stop': Matcher | undefined } } {
  const hooks = capture<World>(on => registerGuards(on, declarations))
  const stopHook = hookOf(hooks, 'classic.Stop')
  const handlers: Guards = {
    'classic.Stop': stopHook.handler,
    'prompt.submit': hookOf(hooks, 'prompt.submit').handler,
    'tool.call': hooksOn(hooks, 'tool.call').filter(h => h.matcher?.['tool'] === 'Bash').at(-1)!.handler,
    'session.start': hookOf(hooks, 'session.start', {}).handler,
  }
  return { handlers, matchers: { 'classic.Stop': stopHook.matcher } }
}

const stopEvent = (over: Record<string, unknown> = {}): StopEvent => ({
  session_id: 'a1b2c3',
  transcript_path: TRANSCRIPT,
  cwd: '/tmp/h/work/repo',
  stop_hook_active: false,
  last_assistant_message: 'stopped.',
  ...over,
})

// A stop through the handler: `observed` would be what a refusal's log line said, and none is ever written.
async function stop(handler: Guards['classic.Stop'], dollar: World, e: StopEvent) {
  return observing(dollar, async (seen, pass) => handler(seen, e, pass))
}

// Runs `through` over a $ whose log lines and journal are read: a stop that passes journals nothing.
async function observing(dollar: World, through: (dollar: World, pass: Pass) => Promise<unknown>) {
  let passed: unknown = null
  const lines: string[] = []
  const fx = journalled({ ...dollar, process: { ...dollar.process, run: async (argv: readonly string[], init?: ProcessRunInit) => {
    const line = logLineOf(argv)
    if (line !== null) lines.push(line)
    return init === undefined ? dollar.process.run(argv) : dollar.process.run(argv, init)
  } } })
  const answer = await through(fx.dollar, async (x: unknown) => { passed = x; return x })
  // The reason a refusal would have given, read off its log line: none is ever written.
  const mark = '| stop gate: let through: '
  const held = lines.find(line => line.includes(mark))
  const observed = held === undefined ? undefined : held.slice(held.indexOf(mark) + mark.length)
  expect(observed).toBeUndefined()
  expect(fx.journal()).toEqual([])
  return { answer, passed, observed }
}

test('the stop gate mounts on classic.Stop with no matcher', () => {
  const { handlers, matchers } = mounted()
  expect(typeof handlers['classic.Stop']).toBe('function')
  expect(matchers['classic.Stop']).toBeUndefined()
})

test('a stop already refused this turn is left alone, nothing read', async () => {
  const { handlers } = mounted()
  const { dollar, ran } = fakeDollar({})
  const e = stopEvent({ stop_hook_active: true })
  const { answer, passed } = await stop(handlers['classic.Stop'], dollar, e)
  expect(passed).toBe(e)
  expect(answer).toBe(e)
  expect(ran.length).toBe(0)
})

test('a session that is no orchestrator stops untouched, the launcher never asked', async () => {
  const { handlers } = mounted()
  const { dollar, ran } = fakeDollar({ launchName: 'Agent: belt' })
  const e = stopEvent({})
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(ran.filter(l => l.includes('iterm-agent.sh')).length).toBe(0)
})

// His ruling of 2026-11-18 (the sweep, P1): the turn end observes nothing. Whatever is left open — rows,
// goals, to-dos, a pending check, an idle agent — the stop passes with no reason logged and no escape
// journalled, for an orchestrator, an auditor and an agent alike. His A of 2026-11-27
// (q-fb4f5a6c-68d-mwz7e562-sbhn) replaces it for one case alone, held by the tests of « a turn end
// with nothing to wake the session » below: an orchestrator, an auditor or a coordinator that
// declared no wait and has nothing of its own running is refused once.
test('a stop always passes, no reason logged and nothing journalled, whatever is left open', async () => {
  const { handlers } = mounted()
  const todo = `${JSON.stringify({ v: 1, id: 1, opened: '2026-11-14T15:00:00Z', label: 'item 1', state: 'open', verdict: '', words: 'his words', said_at: '2026-11-14T14:58:00Z', from: 'Coord: general' })}\n`
  const open = {
    records: ['{"id":"r-12","label":"the report row","state":"open"}\n'], todos: todo,
    listing: IDLE_ROW, chain: '{"tab_id":"T1","tty":"/dev/ttys003","owner":"17"}\n',
    agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', prAnswer: '{"number":160,"state":"OPEN"}',
    ciLogs: { 'here-pr160.log': { mtimeMs: 1, text: 'build\tfail\t9\tu\n' }, 'here-pr160.log.session': { mtimeMs: 1, text: 'a1b2c3\n' } },
  }
  const ends = [
    { launchName: 'Orch: belt', message: 'waiting: done' },
    { launchName: 'Orch: belt', message: 'Stopped.' },
    { launchName: 'Audit: belt', message: 'The report is written.' },
    { launchName: 'Agent: belt-p3', message: 'w'.repeat(VERDICT_LIMIT + 20) },
  ]
  for (const { launchName, message } of ends) {
    const fx = fakeDollar({ ...open, launchName })
    // A command of its own still runs for an orchestrator and an auditor; nothing does for the agent.
    const running = launchName.startsWith('Agent:') ? [] : [{ type: 'shell', status: 'running', command: 'npm test' }]
    const e = stopEvent({ last_assistant_message: message, background_tasks: running, session_crons: [] })
    const out = await stop(handlers['classic.Stop'], fx.dollar, e)
    expect(out.answer).toBe(e)
    expect(out.passed).toBe(e)
    expect(fx.written.filter(l => /stop gate: (?:let through|check|warn)|names no report file|open to-do/.test(l))).toEqual([])
  }
})

// --- a turn end with nothing to wake the session ------------------------------------------

const RESTING = ['Orch: belt', 'Audit: belt', 'Coord: general']
const REST_CHAIN = '{"tab_id":"T1","tty":"/dev/ttys003","owner":"17"}\n'
const AT_REST = { background_tasks: [], session_crons: [] }

// The stop's answer as the host reads it, the chain beneath answering what it is handed unless `below` says.
async function endTurn(handlers: Guards, dollar: World, over: Record<string, unknown> = AT_REST, below?: object) {
  const e = stopEvent(over)
  return fieldsIn(await handlers['classic.Stop'](dollar, e, async x => below ?? x))
}

test('an orchestrator, an auditor or a coordinator ending a turn with no wait and nothing running is refused toward ask', async () => {
  for (const launchName of RESTING) {
    // Nothing spawned, then an agent of its own that is idle: neither wakes the session.
    for (const spawned of [{}, { listing: IDLE_ROW, chain: REST_CHAIN }]) {
      const { dollar } = fakeDollar({ launchName, ...spawned })
      expect((await endTurn(mounted().handlers, dollar)).block).toBe(NOTHING_WAKES)
    }
    // A task the host lists as settled runs no more.
    const { dollar } = fakeDollar({ launchName })
    const settled = { background_tasks: [{ type: 'shell', status: 'completed', command: 'npm test' }], session_crons: [] }
    expect((await endTurn(mounted().handlers, dollar, settled)).block).toBe(NOTHING_WAKES)
  }
  for (const named of ['`ask`', '`declare_wait` operator', '`declare_wait` done']) expect(NOTHING_WAKES).toContain(named)
})

// Seen 2026-12-11 ~20:2xZ: an orchestrator refused three times with to-dos dated for the next morning, which
// the module's beat wakes it on. A wait date ahead wakes the session; one passed does not.
test('a turn end with a to-do of its own whose wait date is ahead is let through, one with only passed dates is refused', async () => {
  const dated = (until: number) => JSON.stringify({
    v: 1, id: 1, opened: '2026-11-14T15:00:00Z', label: 'item 1', state: 'open', verdict: '', words: 'his words', said_at: '2026-11-14T14:58:00Z', from: 'Coord: general',
    waits: { on: 'rows due', why: 'dated rows', until: new Date(until).toISOString(), deadline: new Date(until + 3_600_000).toISOString() },
  }) + '\n'
  const ahead = fakeDollar({ launchName: 'Orch: belt', todos: dated(Date.now() + 3_600_000) })
  expect((await endTurn(mounted().handlers, ahead.dollar)).block).toBeUndefined()
  expect(ahead.written.some(line => line.includes('stop gate: passes on to-do 1 dated '))).toBe(true)
  const passed = fakeDollar({ launchName: 'Orch: belt', todos: dated(Date.now() - 7_200_000) })
  expect((await endTurn(mounted().handlers, passed.dollar)).block).toBe(NOTHING_WAKES)
})

// Seen 2026-12-01: a worker's question to the operator was written in its orchestrator's window alone and
// waited ten hours; the turn ended because other agents worked. Its idle agent's question, neither answered
// by a message (any turn of the agent clears its wait) nor put to him with `ask` since, holds the turn's end once.
test("an orchestrator's turn end is refused once while an idle agent's question is neither answered nor asked", async () => {
  const agentRow = JSON.stringify({ role: 'worker', name: 'Agent: idle-p3', tty: '/dev/ttys003', repo: null, context_percent: 1, context_tokens: 1, window: 1, model: 'm', busy: false, updated_at: '2026-11-14T09:00:00Z' })
  const waits = (waiting: string) => ({ [`${STATE}/store/waits/w-1`]: JSON.stringify({ name: 'Agent: idle-p3', pid: null, waiting, blocks: 'oui Films', waiting_since: '2026-11-14T09:30:00Z' }) })
  const working = { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] }
  const end = async (waiting: string, round: Record<string, string> = {}) => {
    const { dollar } = fakeDollar({ launchName: 'Orch: belt', listing: IDLE_ROW, chain: REST_CHAIN, sessions: { 'w-1': agentRow }, files: waits(waiting), round })
    return (await endTurn(mounted().handlers, dollar, working)).block
  }
  expect(await end('question')).toBe(questionsLeft([{ label: 'Agent: idle-p3', blocks: 'oui Films' }]))
  expect(await end('question')).toContain('`ask`')
  // Put to the operator with `ask` after the agent asked: carried. An `ask` of before it carries nothing.
  expect(await end('question', { 'q-a1b2c3-1.json': ASKED_HERE })).toBeUndefined()
  expect(await end('question', { 'q-a1b2c3-1.json': askedHere({ at: '2026-11-14T09:00:00Z' }) })).toBe(questionsLeft([{ label: 'Agent: idle-p3', blocks: 'oui Films' }]))
  // A delivery, or a wait any turn of the agent cleared, holds nothing.
  for (const waiting of ['delivered', 'blocked']) expect(await end(waiting)).toBeUndefined()
  expect(unansweredQuestions([{ label: 'Agent: b', state: 'busy', tty: '/dev/ttys003' }],
    new Map([['/dev/ttys003', { waiting: 'question', blocks: 'x', waiting_since: '2026-11-14T09:30:00Z' }]]), [], 'a1b2c3')).toEqual([])
})

// Seen 2026-12-07: a worker's turn had ended while a command it started still ran (the host's status `shell`); the gate
// read its title's idle glyph and refused its orchestrator's turn end, although that command would wake the worker.
async function endOnCommand(restMs: number, waiting?: string, round: Record<string, string> = {}, blocks = 'oui Films') {
  const row = JSON.stringify({ role: 'worker', name: 'Agent: idle-p3', tty: '/dev/ttys003', repo: null, context_percent: 1, context_tokens: 1, window: 1, model: 'm', busy: false, updated_at: '2026-11-14T09:00:00Z' })
  const wait = JSON.stringify({ name: 'Agent: idle-p3', pid: null, waiting, blocks, waiting_since: '2026-11-14T09:30:00Z' })
  const { dollar } = fakeDollar({
    launchName: 'Orch: belt', listing: IDLE_ROW, chain: REST_CHAIN, sessions: { 'w-1': row }, round,
    files: waiting === undefined ? {} : { [`${STATE}/store/waits/w-1`]: wait },
    hostRecord: JSON.stringify({ pid: 77, sessionId: 'w-1', status: 'shell', statusUpdatedAt: Date.now() - restMs }),
  })
  return (await endTurn(mounted().handlers, dollar)).block
}

test("an own agent resting on a command of its own lets its orchestrator's turn end", async () => {
  expect(await endOnCommand(NOTICE_TTL_MS - 60_000)).toBeUndefined()
})

test('a command that has run past the bound wakes nobody: a server never ends', async () => {
  expect(await endOnCommand(NOTICE_TTL_MS + 60_000)).toBe(NOTHING_WAKES)
})

test('an agent resting on a command still has its question told, and one blocked is not waited for', async () => {
  expect(await endOnCommand(60_000, 'question')).toBe(questionsLeft([{ label: 'Agent: idle-p3', blocks: 'oui Films' }]))
  // Carried, the question holds nothing more: the command wakes the agent.
  expect(await endOnCommand(60_000, 'question', { 'q-a1b2c3-1.json': ASKED_HERE })).toBeUndefined()
  // Blocked with no deadline, it waits on its orchestrator, not on its command.
  expect(await endOnCommand(60_000, 'blocked')).toBe(NOTHING_WAKES)
})

// Seen 2026-12-08: a worker ended `blocked — … — wakes: the end of its background command — until …`, and its
// orchestrator's turn end was refused.
test('an agent blocked on its own command until an instant still to come lets the turn end, one past it does not', async () => {
  const blockedUntil = (ms: number) => endOnCommand(60_000, 'blocked', {}, `the suite — wakes: the end of its command — until ${new Date(Date.now() + ms).toISOString().slice(0, 19)}Z`)
  expect(await blockedUntil(600_000)).toBeUndefined()
  expect(await blockedUntil(-600_000)).toBe(NOTHING_WAKES)
})

// A watched auditor's record, on the tty the session runs on (auditor-watch.ts).
const watchFile = (record: object) => ({ [`${STATE}/auditors/ttys001.watch.json`]: JSON.stringify({ tty: '/dev/ttys001', ...record }) })

test('a watched auditor ending a turn with no wait is not refused: the module wakes it', async () => {
  const { dollar } = fakeDollar({ launchName: 'Audit: belt', files: watchFile({ audited: 'Orch: belt' }) })
  expect((await endTurn(mounted().handlers, dollar)).block).toBeUndefined()
})

test('an auditor whose watch the operator stopped, or that watches none, is refused and offered done; so is any other role', async () => {
  const sessions = [
    { launchName: 'Audit: belt', files: watchFile({ audited: 'Orch: belt', stopped: '2026-12-01T09:00:00.000Z' }) },
    { launchName: 'Audit: belt', files: watchFile({}) },
    { launchName: 'Orch: belt', files: watchFile({ audited: 'Orch: other' }) },
    { launchName: 'Coord: general', files: watchFile({ audited: 'Orch: other' }) },
  ]
  for (const setup of sessions) {
    const { dollar } = fakeDollar(setup)
    expect((await endTurn(mounted().handlers, dollar)).block).toBe(NOTHING_WAKES)
  }
})

test('a wait declared in the turn lets the stop pass, one of an earlier turn does not', async () => {
  const waits: DeclaredWait[] = [{ kind: 'operator', blocks: 'the mode', asked: ['q-1'] }, { kind: 'done', blocks: '' }, { kind: 'deferred', blocks: '2 items' }]
  for (const launchName of RESTING) {
    for (const wait of waits) {
      const declarations = new Declarations()
      declarations.declare(wait)
      const { dollar } = fakeDollar({ launchName })
      const { handlers } = mounted(declarations)
      expect((await endTurn(handlers, dollar)).block).toBeUndefined()
      declarations.turnStarted()
      expect((await endTurn(handlers, dollar)).block).toBe(NOTHING_WAKES)
    }
  }
})

// The wait module's own hooks over `declarations`: a turn's start, and what reaches the session, as the host raises them.
function waitHears(declarations: Declarations) {
  const hooks = capture<World>(on => registerWait(on, declarations))
  const { dollar } = fakeDollar({})
  return {
    start: (text: string, over: { agentId?: string } = {}) => {
      // The host's event carries the turn's text, which the module's type of it does not name.
      const event: { agentId?: string; text: string; turnId: string } = { text, turnId: 't', ...over }
      return hookOf(hooks, 'turn.start', {}).handler(dollar, event, async x => x)
    },
    prompt: (origin: object, over: object = {}) => hookOf(hooks, 'prompt.submit', {}).handler(dollar, { origin, text: 'go on', ...over }, async x => x),
    receive: (below: object, over: object = {}) => hookOf(hooks, 'session.receive', {}).handler(dollar, { origin: { kind: 'peer' }, text: 'a report', ...over }, async () => below),
  }
}

const ROUND_WAKE = '[module] A question of the round is now due in this tab: Orch: low. Run coordinator.sh round.'
// The host frames a module's prompt under the plugin's name.
const framed = (text: string) => `The orchestrator plugin sent a message: ${text}`

// A wait declared in one turn, then a turn opened by the wake the module said brings nothing new.
function declaredEarlier(wait: DeclaredWait): Declarations {
  const declarations = new Declarations()
  declarations.declare(wait)
  declarations.keepsThrough(ROUND_WAKE)
  declarations.turnStarted(framed(ROUND_WAKE))
  return declarations
}

const OWN_PROMPT = { kind: 'plugin', name: 'orchestrator' }
const WAITS_ON_ASKED: DeclaredWait = { kind: 'operator', blocks: 'the mode', asked: ['q-a1b2c3-1'] }
const STANDING: DeclaredWait[] = [WAITS_ON_ASKED, { kind: 'operator', blocks: 'acme/app#1', asked: [] }, { kind: 'done', blocks: '' }, { kind: 'deferred', blocks: '2 items' }]
const ASKED_ROUND = { 'q-a1b2c3-1.json': ASKED_HERE }

// Seen 2026-12-08: a reload emptied the module's memory under an orchestrator whose question was open, and the end of the
// next turn was refused, the wait to declare again.
test('a reload under a session at rest on its open question keeps its wait: the next turn end passes', async () => {
  const end = async (waiting: string | null, round: Record<string, string> = ASKED_ROUND) => {
    const declarations = new Declarations()
    const stored = JSON.stringify({ name: 'Orch: belt', pid: null, waiting, blocks: 'the mode', waiting_since: '2026-11-14T10:00:00Z' })
    const { dollar } = fakeDollar({ launchName: 'Orch: belt', round, files: { [`${STATE}/store/waits/a1b2c3`]: stored } })
    await hookOf(capture<World>(on => registerWait(on, declarations)), 'session.start', {}).handler(dollar, {} as never, async x => x)
    expect(declarations.current()).toBeNull()
    await waitHears(declarations).start('[module] acme/app#1 merged.')
    return (await endTurn(mounted(declarations).handlers, dollar)).block
  }
  expect(await end('operator')).toBeUndefined()
  // No question open any more, or no wait of the operator's at the reload: nothing to take back.
  expect(await end('operator', {})).toBe(NOTHING_WAKES)
  expect(await end(null)).toBe(NOTHING_WAKES)
})

test('in a turn the round wake opened, the last declared wait still stands: the stop passes, and the wait is that turn\'s own', async () => {
  for (const launchName of RESTING) {
    for (const wait of STANDING) {
      const declarations = new Declarations()
      declarations.declare(wait)
      const hears = waitHears(declarations)
      const { handlers } = mounted(declarations)
      // Two wakes in a row, each its own turn.
      for (const turn of [1, 2]) {
        declarations.keepsThrough(ROUND_WAKE)
        await hears.start(framed(ROUND_WAKE))
        expect([turn, declarations.current()]).toEqual([turn, null])
        // A subagent's run, the module's own wake as it is submitted, a subagent's prompt, a line the module consumes.
        await hears.start('search the tree', { agentId: 'sub-1' })
        await hears.prompt(OWN_PROMPT)
        await hears.prompt({ kind: 'composer' }, { agentId: 'sub-1' })
        await hears.receive({ consumed: 'orchestrator: a row' })
        await hears.receive({ text: 'for a subagent' }, { agentId: 'sub-1' })
        const { dollar } = fakeDollar({ launchName, round: ASKED_ROUND })
        expect((await endTurn(handlers, dollar)).block).toBeUndefined()
        expect(declarations.current()).toEqual(wait)
      }
    }
  }
})

test('a turn the round wake did not open ends the standing wait, a module wake that brings news among them, but an operator wait on open questions', async () => {
  const opened = [
    '[module] acme/app#1 merged', '[module] acme/app#1 en anomalie (sans worker depuis 10:00) — reattach a worker, refresh its wait, or ask',
    '[module] acme/app#1 is Ready now: the Ready gate passes at its head.', '[module] A to-do of your list is due:', 'a report', '',
  ]
  for (const text of opened) {
    for (const wait of STANDING) {
      const declarations = new Declarations()
      declarations.declare(wait)
      await waitHears(declarations).start(framed(text))
      const { dollar } = fakeDollar({ round: ASKED_ROUND })
      expect([text, (await endTurn(mounted(declarations).handlers, dollar)).block]).toEqual([text, wait === WAITS_ON_ASKED ? undefined : NOTHING_WAKES])
    }
  }
})

// Seen 2026-12-01: an orchestrator he had ordered to stop could declare no wait (no question asked, work left, nothing put
// off), and each of its turns' ends was refused.
const STOPPED: DeclaredWait = { kind: 'stopped', blocks: '« tu arrêtes » 10:44' }

test('a stop on his order stands through every turn the module opens, and ends on what else reaches the session', async () => {
  const declarations = new Declarations()
  declarations.declare(STOPPED)
  const hears = waitHears(declarations)
  const { handlers } = mounted(declarations)
  for (const text of ['[module] acme/app#1 merged', '[module] A to-do of your list is due:', ROUND_WAKE]) {
    await hears.prompt(OWN_PROMPT)
    await hears.start(framed(text))
    expect([text, declarations.current()]).toEqual([text, null])
    expect([text, (await endTurn(handlers, fakeDollar({}).dollar)).block]).toEqual([text, undefined])
    expect(declarations.current()).toEqual(STOPPED)
  }
  // His word, a peer's line or a delivery its model reads: the stop is to be declared again, or the work taken back.
  for (const arrives of [() => hears.prompt({ kind: 'composer' }), () => hears.prompt({ kind: 'peer' }), () => hears.receive({ text: 'a report' })]) {
    declarations.declare(STOPPED)
    await arrives()
    await hears.start('reprends')
    expect((await endTurn(handlers, fakeDollar({}).dollar)).block).toBe(NOTHING_WAKES)
  }
})

test('an entry queued behind a turn before it declared its wait is not forgotten: its own turn is refused, even with the wake behind it', async () => {
  const declarations = new Declarations()
  const hears = waitHears(declarations)
  await hears.prompt({ kind: 'peer' }, { turnId: 't1' })
  declarations.declare({ kind: 'done', blocks: '' })
  await hears.start('a report')
  expect((await endTurn(mounted(declarations).handlers, fakeDollar({}).dollar)).block).toBe(NOTHING_WAKES)
  // The wake submitted, another turn opening first: the wake's own turn finds nothing kept.
  declarations.declare({ kind: 'done', blocks: '' })
  declarations.keepsThrough(ROUND_WAKE)
  await hears.start('a report')
  await hears.start(framed(ROUND_WAKE))
  expect((await endTurn(mounted(declarations).handlers, fakeDollar({}).dollar)).block).toBe(NOTHING_WAKES)
})

test('his own words that reach the session during the wake\'s turn end the standing wait: the stop is refused', async () => {
  for (const origin of [{ kind: 'composer' }, { kind: 'bridge' }]) {
    const declarations = declaredEarlier(WAITS_ON_ASKED)
    await waitHears(declarations).prompt(origin)
    const { dollar } = fakeDollar({ round: ASKED_ROUND })
    expect((await endTurn(mounted(declarations).handlers, dollar)).block).toBe(NOTHING_WAKES)
  }
})

test('an operator wait on its open questions stands whatever else reaches the session, and is that turn\'s own while something runs', async () => {
  const news: Array<(hears: ReturnType<typeof waitHears>) => Promise<unknown>> = [
    ...[{ kind: 'peer' }, { kind: 'task-notification' }, { kind: 'plugin', name: 'github' }].map(origin => (hears: ReturnType<typeof waitHears>) => hears.prompt(origin)),
    hears => hears.receive({ text: 'a report' }),
    hears => hears.receive({ consumed: HELD_DELIVERY }),
  ]
  const running = { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] }
  for (const launchName of RESTING) {
    for (const [arrives, tasks] of [...news.map(one => [one, AT_REST] as const), [news[0]!, running] as const]) {
      const declarations = new Declarations()
      declarations.declare(WAITS_ON_ASKED)
      const hears = waitHears(declarations)
      await arrives(hears)
      await hears.start('a report')
      const { dollar } = fakeDollar({ launchName, round: ASKED_ROUND })
      expect((await endTurn(mounted(declarations).handlers, dollar, tasks)).block).toBeUndefined()
      expect(declarations.current()).toEqual(WAITS_ON_ASKED)
    }
  }
})

test('an operator wait that changed stands no longer: a question answered in the tab, another asked, or a row ready with nobody on it', async () => {
  const orchestrator = JSON.stringify({ role: 'orchestrator', name: 'Orch: belt', repo: 'acme/app', context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() })
  const changed: Setup[] = [
    { round: { 'q-a1b2c3-1.json': askedHere({ claimed: { typed: 'A', at: '2026-11-14T10:05:00Z' } }) } },
    { round: { ...ASKED_ROUND, 'q-a1b2c3-2.json': askedHere({ id: 'q-a1b2c3-2', subject: 'another' }) } },
    { round: ASKED_ROUND, sessions: { a1b2c3: orchestrator }, records: ['{"id":6,"state":"open","label":"SIX: nobody on it","blocker":"none"}\n'] },
  ]
  for (const setup of changed) {
    const declarations = new Declarations()
    declarations.declare(WAITS_ON_ASKED)
    declarations.turnStarted('a report')
    expect((await endTurn(mounted(declarations).handlers, fakeDollar(setup).dollar)).block).toBe(NOTHING_WAKES)
  }
})

test('a delivery held to be told with others ends the standing wait, though consumed', async () => {
  const declarations = declaredEarlier({ kind: 'done', blocks: '' })
  await waitHears(declarations).receive({ consumed: HELD_DELIVERY })
  const { dollar } = fakeDollar({ round: ASKED_ROUND })
  expect((await endTurn(mounted(declarations).handlers, dollar)).block).toBe(NOTHING_WAKES)
})

test('a turn\'s end is reported with its own words, a kept wait with those it was first reported with', () => {
  const declarations = new Declarations()
  const said = (answer: string) => declarations.reportedWith(answer)
  expect([said('status: question — a'), said('status: done — b')]).toEqual(['status: question — a', 'status: done — b'])
  declarations.declare({ kind: 'done', blocks: '' })
  expect(said('All done.')).toBe('All done.')
  const wakes = () => {
    declarations.keepsThrough(ROUND_WAKE)
    declarations.turnStarted(ROUND_WAKE)
  }
  // A wake's turn that keeps nothing (something of its own runs) says its own words, and leaves the first ones.
  wakes()
  expect(said('A command runs.')).toBe('A command runs.')
  wakes()
  declarations.keep()
  expect(said('Nothing new.')).toBe('All done.')
  declarations.turnStarted('a report')
  expect(said('Working.')).toBe('Working.')
  declarations.declare({ kind: 'done', blocks: '' })
  expect(said('Done again.')).toBe('Done again.')
  // A wait whose own turn ended unreported has no first words: the kept turn's are its own.
  declarations.declare({ kind: 'done', blocks: '' })
  wakes()
  declarations.keep()
  expect(said('Still done.')).toBe('Still done.')
})

test('a standing operator wait ends once a question it waits on is settled', async () => {
  const two: DeclaredWait = { kind: 'operator', blocks: 'both', asked: ['q-a1b2c3-1', 'q-a1b2c3-2'] }
  const rounds: Array<[DeclaredWait, Record<string, string>]> = [
    [WAITS_ON_ASKED, {}],
    [WAITS_ON_ASKED, { 'q-a1b2c3-1.json': askedHere({ status: 'answered' }) }],
    [WAITS_ON_ASKED, { 'q-a1b2c3-1.json': askedHere({ status: 'withdrawn' }) }],
    // One another session holds now is not this one's to wait on.
    [WAITS_ON_ASKED, { 'q-a1b2c3-1.json': askedHere({ sender: { session: 'z9y8', name: 'Orch: other', role: 'orchestrator', machine: 'box-1' } }) }],
    [two, ASKED_ROUND],
  ]
  for (const [wait, round] of rounds) {
    const { dollar } = fakeDollar({ round })
    expect((await endTurn(mounted(declaredEarlier(wait)).handlers, dollar)).block).toBe(NOTHING_WAKES)
  }
  // A round that does not answer in time says nothing of the question: nothing is refused.
  const hung = fakeDollar({ roundHang: 'list', env: { ORCHESTRATOR_STOP_GATE_DEADLINE: '0.2' } })
  expect((await endTurn(mounted(declaredEarlier(WAITS_ON_ASKED)).handlers, hung.dollar)).block).toBeUndefined()
})

test('something the session started that still runs lets the stop pass: a command, a monitor, a subagent, a wake-up, a busy agent', async () => {
  const running = [
    { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] },
    { background_tasks: [{ type: 'monitor', status: 'running', description: 'the deploy log' }], session_crons: [] },
    { background_tasks: [{ type: 'subagent', status: 'running', description: 'search' }], session_crons: [] },
    { background_tasks: [], session_crons: [{ schedule: '0 * * * *' }] },
  ]
  for (const launchName of RESTING) {
    for (const tasks of running) {
      const { dollar } = fakeDollar({ launchName })
      expect((await endTurn(mounted().handlers, dollar, tasks)).block).toBeUndefined()
    }
    const { dollar } = fakeDollar({ launchName, listing: BUSY_ROW, chain: OWNED })
    expect((await endTurn(mounted().handlers, dollar)).block).toBeUndefined()
  }
})

test('a session that handed over to its successor is not refused', async () => {
  for (const launchName of RESTING) {
    const declarations = new Declarations()
    declarations.handOver('a1b2c3')
    const { dollar } = fakeDollar({ launchName })
    expect((await endTurn(mounted(declarations).handlers, dollar)).block).toBeUndefined()
  }
})

test('an agent, a review session and a session of no role are never refused', async () => {
  for (const launchName of ['Agent: belt-p3', 'Agent: review belt', 'belt']) {
    const { dollar } = fakeDollar({ launchName })
    expect((await endTurn(mounted().handlers, dollar)).block).toBeUndefined()
  }
})

test('what cannot be read refuses nothing: no task list from the host, no launcher listing, no chain owner', async () => {
  for (const launchName of RESTING) {
    const silent = fakeDollar({ launchName })
    expect((await endTurn(mounted().handlers, silent.dollar, {})).block).toBeUndefined()
    const unlisted = fakeDollar({ launchName, hangListing: true, env: { ORCHESTRATOR_STOP_GATE_DEADLINE: '0.05' } })
    expect((await endTurn(mounted().handlers, unlisted.dollar)).block).toBeUndefined()
    // A chain with entries and no owner to tell them by: whether one of them runs is unread.
    const unowned = fakeDollar({ launchName, listing: BUSY_ROW, chain: OWNED, env: { ITERM_SESSION_ID: '' } })
    expect((await endTurn(mounted().handlers, unowned.dollar)).block).toBeUndefined()
  }
})

test('a refusal another hook beneath also gives is said with this one, never in its place', async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({})
  expect((await endTurn(handlers, dollar, AT_REST, { block: 'theirs' })).block).toBe(`theirs\n\n${NOTHING_WAKES}`)
  expect((await endTurn(handlers, dollar, { ...AT_REST, stop_hook_active: true })).block).toBeUndefined()
})

test('with no chain owner and no chain entry, nothing of its own runs: refused', async () => {
  for (const launchName of RESTING) {
    const { dollar } = fakeDollar({ launchName, env: { ITERM_SESSION_ID: '' } })
    expect((await endTurn(mounted().handlers, dollar)).block).toBe(NOTHING_WAKES)
  }
})

test('a turn is refused once: the stop after the refusal passes, logged once, and the next turn is refused again', async () => {
  for (const launchName of RESTING) {
    const { handlers } = mounted()
    const { dollar, written } = fakeDollar({ launchName })
    const passes = () => written.filter(line => line.includes('stop gate: the stop after the refusal passes')).length
    expect((await endTurn(handlers, dollar)).block).toBe(NOTHING_WAKES)
    expect(passes()).toBe(0)
    expect((await endTurn(handlers, dollar, { ...AT_REST, stop_hook_active: true })).block).toBeUndefined()
    expect(passes()).toBe(1)
    expect((await endTurn(handlers, dollar, { ...AT_REST, stop_hook_active: true })).block).toBeUndefined()
    expect(passes()).toBe(1)
    expect((await endTurn(handlers, dollar)).block).toBe(NOTHING_WAKES)
  }
})

test('the turn end\'s acts wait for the stop that passes: none at the refusal, all at the stop after it', async () => {
  const { handlers } = mounted()
  const world = prWorld([9])
  expect((await endTurn(handlers, world.dollar)).block).toBe(NOTHING_WAKES)
  expect(world.timers).toEqual([])
  expect(world.ran.filter(line => line.includes('workspace.sh sweep'))).toEqual([])
  await endTurn(handlers, world.dollar, { ...AT_REST, stop_hook_active: true })
  expect(world.timers.map(t => t.ms)).toEqual([0])
  expect(world.ran.filter(line => line.includes('workspace.sh sweep')).length).toBe(1)
})

test('an auditor\'s or a coordinator\'s stop does none of an orchestrator\'s acts: no tick armed, no sweep', async () => {
  for (const launchName of ['Audit: belt', 'Coord: general']) {
    // A busy agent of its own, which arms an orchestrator's tick.
    const world = busyWorld(0)
    const busy = fakeDollar({ launchName, listing: BUSY_ROW, chain: OWNED })
    expect((await endTurn(mounted().handlers, { ...world.dollar, process: busy.dollar.process })).block).toBeUndefined()
    expect(world.timers).toEqual([])
    // A launcher that fails, where an orchestrator's stop still sweeps.
    const failing = fakeDollar({ launchName })
    const run = (argv: readonly string[], init?: ProcessRunInit) => argv[1] === LAUNCHER
      ? Promise.resolve({ exitCode: 1, stdout: '', stderr: 'no terminal' }) : failing.dollar.process.run(argv, init)
    expect((await endTurn(mounted().handlers, { ...failing.dollar, process: { ...failing.dollar.process, run } })).block).toBeUndefined()
    expect([...busy.ran, ...failing.ran].filter(line => line.includes('workspace.sh sweep'))).toEqual([])
  }
})

test('a busy own agent releases the stop, no pull request read for it', async () => {
  const { handlers } = mounted()
  const { dollar, ran } = fakeDollar({ listing: BUSY_ROW, chain: OWNED })
  const e = stopEvent({})
  const { answer, passed } = await stop(handlers['classic.Stop'], dollar, e)
  expect(passed).toBe(e)
  expect(answer).toBe(e)
  expect(ran.filter(l => l.startsWith('gh')).length).toBe(0)
})

// A busy own agent releases the stop, and arms the busy wake: its host record (busy since its
// turn's start) is read when the timer fires, and the session's own (pid 501) when there is one.
function busyWorld(busyFor: number, drops = 0) {
  const since = Date.now() - busyFor
  const files: Record<string, string> = {
    [`${HOME}/.claude/sessions/88.json`]: JSON.stringify({ pid: 88, sessionId: 's-agent', status: 'busy', statusUpdatedAt: since }),
  }
  const fx = fakeDollar({ listing: BUSY_ROW, chain: OWNED, busyAgentPid: '88', files })
  const timers: { ms: number; fire: () => unknown; cancelled: boolean }[] = []
  const submitted: string[] = []
  const dollar = {
    ...fx.dollar,
    clock: { ...fx.dollar.clock, after: (ms: number, fire: () => unknown) => {
      const timer = { ms, fire, cancelled: false }
      timers.push(timer)
      return { cancel: () => { timer.cancelled = true } }
    } },
    prompt: { ...fx.dollar.prompt, submit: async ({ text }: { text: string }) => {
      if (drops-- > 0) return { drop: 'the session is busy' }
      submitted.push(text)
      return undefined
    } },
  } as unknown as World
  return { dollar, timers, submitted, ran: fx.ran, files }
}

test('a busy own agent past the bound wakes its orchestrator once, with a line naming it, its time and its fill', async () => {
  const { handlers } = mounted()
  const w = busyWorld(NOTICE_TTL_MS + 5 * 60_000)
  const e = stopEvent({})
  expect((await stop(handlers['classic.Stop'], w.dollar, e)).passed).toBe(e)
  const before = w.ran.length
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual(['[module] Agent: belt-p3 busy 2h05 in one turn — read its tree'])
  // Local reads only: the tick runs no forge call.
  expect(w.ran.slice(before).filter(l => l.startsWith('gh'))).toEqual([])
  // Armed again at the next bound of the same turn, and the same bound never told twice.
  expect(w.timers.length).toBe(1)
  expect(w.timers[0]!.ms).toBeGreaterThan(NOTICE_TTL_MS - 6 * 60_000)
  expect(w.timers[0]!.ms).toBeLessThanOrEqual(NOTICE_TTL_MS - 5 * 60_000)
  await stop(handlers['classic.Stop'], w.dollar, e)
  await w.timers.pop()!.fire()
  expect(w.submitted.length).toBe(1)
})

test('a busy own agent under the bound wakes nothing: the timer waits for the bound', async () => {
  const { handlers } = mounted()
  const w = busyWorld(60 * 60_000)
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual([])
  expect(w.timers.length).toBe(1)
  expect(w.timers[0]!.ms).toBeLessThanOrEqual(60 * 60_000)
  expect(w.timers[0]!.ms).toBeGreaterThan(59 * 60_000)
})

test('the busy wake waits while the session is in a turn of its own, then wakes it at its end', async () => {
  const { handlers } = mounted()
  const w = busyWorld(NOTICE_TTL_MS + 5 * 60_000)
  const own = `${HOME}/.claude/sessions/501.json`
  w.files[own] = JSON.stringify({ pid: 501, sessionId: 'a1b2c3', status: 'busy', statusUpdatedAt: 1 })
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  // The wake stands across the session's turns: nothing cancels it but the next arm.
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual([])
  expect(w.timers.map(t => t.ms)).toEqual([60_000])
  w.files[own] = JSON.stringify({ pid: 501, sessionId: 'a1b2c3', status: 'idle', statusUpdatedAt: 2 })
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual(['[module] Agent: belt-p3 busy 2h05 in one turn — read its tree'])
})

test('a stop that arms the tick while a busy session\'s tick writes its log keeps its own arm, not the minute-later one', async () => {
  const { handlers } = mounted()
  const w = busyWorld(NOTICE_TTL_MS + 5 * 60_000)
  w.files[`${HOME}/.claude/sessions/501.json`] = JSON.stringify({ pid: 501, sessionId: 'a1b2c3', status: 'busy', statusUpdatedAt: 1 })
  let stopped = false
  const run = w.dollar.process.run
  const dollar = { ...w.dollar, process: { ...w.dollar.process, run: async (...args: Parameters<typeof run>) => {
    if (!stopped && logLineOf(args[0])?.includes('module tick: pid 501 busy')) {
      stopped = true
      await stop(handlers['classic.Stop'], dollar, stopEvent({}))
    }
    return run(...args)
  } } } as World
  await stop(handlers['classic.Stop'], dollar, stopEvent({}))
  await w.timers.shift()!.fire()
  expect(stopped).toBe(true)
  expect(w.timers.filter(t => !t.cancelled).map(t => t.ms)).toEqual([0])
})

test('a busy wake the host drops is tried again a minute later, its bound still untold', async () => {
  const { handlers } = mounted()
  const w = busyWorld(NOTICE_TTL_MS + 5 * 60_000, 1)
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual([])
  expect(w.timers.map(t => t.ms)).toEqual([60_000])
  await w.timers.shift()!.fire()
  expect(w.submitted.length).toBe(1)
})

// An orchestrator whose record holds the line of acme/app#9, the forge answering the machine file's query.
function prWorld(open: number[], drops = 0, over: Parameters<typeof fakeDollar>[0] = {}) {
  const fx = fakeDollar({
    records: [OPEN_PR_LINE('Agent: nine')], recordOwner: 'Orch: belt',
    sessions: { a1b2c3: JSON.stringify({ role: 'orchestrator', name: 'Orch: belt', repo: 'acme/app', context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() }) },
    forge: { 'acme/app': JSON.stringify(open.map(number => ({ number, createdAt: '2026-11-15T06:00:00Z' }))) },
    ...over,
  })
  const timers: { ms: number; fire: () => unknown; cancelled: boolean }[] = []
  const submitted: string[] = []
  const dollar = {
    ...fx.dollar,
    clock: { ...fx.dollar.clock, after: (ms: number, fire: () => unknown) => {
      const timer = { ms, fire, cancelled: false }
      timers.push(timer)
      return { cancel: () => { timer.cancelled = true } }
    } },
    prompt: { ...fx.dollar.prompt, submit: async ({ text }: { text: string }) => {
      if (drops-- > 0) return { drop: 'the session is busy' }
      submitted.push(text)
      return undefined
    } },
  } as unknown as World
  return { dollar, timers, submitted, ran: fx.ran, wrote: fx.wrote, written: fx.written }
}

test('a pull request of the orchestration merged outside the session wakes it at the tick, its agent no longer running, the line archived', async () => {
  const { handlers } = mounted()
  const w = prWorld([])
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  expect(w.timers.map(t => t.ms)).toEqual([0])
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual(['[module] acme/app#9 merged.'])
  expect(w.ran.filter(l => l.startsWith('gh api graphql')).length).toBe(1)
  expect(w.wrote[`${RECORD.replace(/\.jsonl$/, '')}.archive.jsonl`]).toContain('"pr":9')
  // Nothing open left to watch: the tick is not armed again.
  expect(w.timers).toEqual([])
})

test('an open pull request entering the anomaly wakes the orchestrator once; nothing changed wakes nothing, read again an interval later', async () => {
  const { handlers } = mounted()
  const w = prWorld([9])
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  await w.timers.shift()!.fire()
  // Agent: nine is no running agent: the pull request is in anomaly, told once.
  expect(w.submitted).toEqual(['[module] acme/app#9 en anomalie (sans worker depuis 2026-11-15T07:00Z) — reattach a worker, refresh its wait, or ask'])
  expect(w.timers.map(t => t.ms)).toEqual([60_000])
  await w.timers.shift()!.fire()
  expect(w.submitted.length).toBe(1)
  expect(w.timers.map(t => t.ms)).toEqual([60_000])
})

// Seen 2026-12-02 (row 729): a delivery filed « waiting for the operator's test » lacked its review and its E2E, and its
// orchestrator, a dev server still running, ended its turn and idled 25 minutes. Only its orchestrator gives those records:
// its turn end is held once whatever it runs, and the tick wakes it once per head.
test('an orchestrator whose waiting pull request misses its review and its E2E is held at its turn end though a task runs, and woken at the tick', async () => {
  const head = 'a'.repeat(40)
  const waiting = JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr: 9, status: 'waiting', on: "le test de l'opérateur", since: '2026-11-15T07:00:00Z', updated: '2026-11-15T07:00:00Z' })
  const reading = JSON.stringify({
    v: 1, repo: 'acme/app', pr: 9, head, base: 'main', draft: false, labels: ['Not Ready'], ci: { result: 'SUCCESS', running: 0, failed: [], unverified: [], checks: [] },
    missing: ['review: no record at aaaaaaa', 'e2e: no record at aaaaaaa'], at: '2026-11-15T07:00:00Z', fingerprint: 'f',
  })
  const { handlers } = mounted()
  const w = prWorld([9], 0, {
    records: [`${waiting}\n`],
    forge: { 'acme/app': JSON.stringify([{ number: 9, createdAt: '2026-11-15T06:00:00Z', mergeable: 'MERGEABLE', sha: head }]) },
    files: { [`${HOME}/.claude/pr-reconcile/acme/app/9.json`]: reading },
  })
  const devServer = { background_tasks: [{ type: 'shell', status: 'running', command: 'yarn dev --port 5029' }], session_crons: [] }
  const held = await endTurn(handlers, w.dollar, devServer)
  expect(String(held.block)).toContain('acme/app#9 at aaaaaaa (review: no record at aaaaaaa; e2e: no record at aaaaaaa)')
  // The stop after the refusal passes, and the tick it arms wakes the session once for this head.
  expect((await endTurn(handlers, w.dollar, { ...devServer, stop_hook_active: true })).block).toBeUndefined()
  await w.timers.shift()!.fire()
  expect(w.submitted.length).toBe(1)
  expect(w.submitted[0]).toContain('[module] acme/app#9 lacks review: no record at aaaaaaa; e2e: no record at aaaaaaa at aaaaaaa.')
  await w.timers.shift()!.fire()
  expect(w.submitted.length).toBe(1)
})

// Seen 2026-12-03 (row 771): a pull request whose line waited on the operator held every turn end of its orchestrator.
test('a pull request whose records wait on the operator or a date holds one turn end, through a reload, and no operator wait; a date passed holds each one', async () => {
  const head = 'a'.repeat(40)
  const line = (status: object) => JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr: 9, since: '2026-11-15T07:00:00Z', updated: '2026-11-15T07:00:00Z', ...status })
  const row = (blocker: string) => JSON.stringify({ id: 1, state: 'open', blocker, prs: [{ pr: 'acme/app#9' }] })
  const reading = JSON.stringify({
    v: 1, repo: 'acme/app', pr: 9, head, base: 'main', draft: false, labels: [], ci: { result: 'SUCCESS', running: 0, failed: [] },
    missing: ['e2e: fail at aaaaaaa by session-e2e'], at: '2026-11-15T07:00:00Z', fingerprint: 'f',
  })
  const devServer = { background_tasks: [{ type: 'shell', status: 'running', command: 'yarn dev' }], session_crons: [] }
  const world = (record: string) => prWorld([9], 0, {
    records: [`${record}\n`],
    forge: { 'acme/app': JSON.stringify([{ number: 9, createdAt: '2026-11-15T06:00:00Z', mergeable: 'MERGEABLE', sha: head }]) },
    files: { [`${HOME}/.claude/pr-reconcile/acme/app/9.json`]: reading },
  })
  const heldTwice = async (record: string) => {
    const w = world(record)
    const first = (await endTurn(mounted().handlers, w.dollar, devServer)).block
    // A module mounted anew, as a reload leaves it, at the next turn's end.
    return { w, held: [first !== undefined, (await endTurn(mounted().handlers, w.dollar, devServer)).block !== undefined] }
  }

  const onHim = await heldTwice(line({ status: 'waiting', on: "la réponse de l'opérateur" }))
  expect(onHim.held).toEqual([true, false])
  const waits = capture<World>(on => registerWait(on, new Declarations()))
  const declared = await hookOf(waits, 'tool.call', { tool: `mcp__orchestrator__${WAIT_TOOL}` }).handler(onHim.w.dollar, { tool: `mcp__orchestrator__${WAIT_TOOL}`, kind: 'operator', blocks: 'the merge of acme/app#9' } as never, through as never)
  expect(String(fieldsIn(declared).result)).not.toContain('cannot park')

  const anomaly = line({ status: 'working', agent: 'Agent: gone' })
  expect((await heldTwice(`${anomaly}\n${row('until 2099-01-01T00:00:00Z')}`)).held).toEqual([true, false])
  expect((await heldTwice(`${anomaly}\n${row('measure the answer')}`)).held).toEqual([true, false])
  expect((await heldTwice(`${anomaly}\n${row('until 2026-01-01T00:00:00Z')}`)).held).toEqual([true, true])
})

// A light CI run failed 8 tests, GitHub's checks turned green, the gate read the pull request ready and nobody was held: the
// session that ran it and the orchestrator of the pull request are held on the failure, whatever the gate reads.
test('a light CI that failed holds the turn end once and the operator wait, until replayed green, a new head or a question that names it', async () => {
  const head = 'a'.repeat(40)
  const dir = `${HOME}/.claude/pr-records/acme/app/${head}`
  const tests = (result: string, at: string) => JSON.stringify({ v: 1, repo: 'acme/app', pr: 9, head, kind: 'tests', result, producer: 'light-ci', detail: 'npm test — exit 1', session: '', at })
  const green = JSON.stringify({
    v: 1, repo: 'acme/app', pr: 9, head, base: 'feat/base', draft: true, labels: ['Ready'], ci: { result: 'SUCCESS', running: 0, failed: [], unverified: [], checks: [] },
    missing: [], at: '2026-11-15T07:00:00Z', fingerprint: 'f',
  })
  const files: Record<string, string> = {
    [`${HOME}/.claude/pr-reconcile/acme/app/9.json`]: green,
    [`${dir}/tests.1.light-ci.json`]: tests('fail', '2026-11-15T07:00:00Z'),
    [`${dir}/tests.1.light-ci.output`]: '/tmp/light-ci-9.log\n',
  }
  let records = ['tests.1.light-ci.json', 'tests.1.light-ci.output']
  const other = 'b'.repeat(40)
  const otherDir = `${HOME}/.claude/pr-records/acme/app/${other}`
  let replayed: string[] = []
  const listing = (dollar: World): World => ({ ...dollar, clock: { ...dollar.clock, sleep: async () => undefined }, fs: { ...dollar.fs, list: async (p: string) => (p === dir
    ? records.map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false }))
    : p === otherDir ? replayed.map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) : dollar.fs.list(p)) } }) as World
  const w = prWorld([9], 0, { forge: { 'acme/app': JSON.stringify([{ number: 9, createdAt: '2026-11-15T06:00:00Z', mergeable: 'MERGEABLE', sha: head }]) }, files })
  const dollar = listing(w.dollar)
  const waits = capture<World>(on => registerWait(on, new Declarations()))
  const declare = async () => fieldsIn(await hookOf(waits, 'tool.call', { tool: `mcp__orchestrator__${WAIT_TOOL}` }).handler(dollar, { tool: `mcp__orchestrator__${WAIT_TOOL}`, kind: 'operator', blocks: 'the merge' } as never, through as never))
  const observed = capture<World>(on => registerRedTests(on))
  const ran = async (tool: string, input: object, result: string) => {
    await hooksOn(observed, 'tool.call').find(h => h.matcher?.['tool'] === tool)?.handler(dollar, { tool, ...input } as never, (async () => ({ result })) as never)
  }

  // The orchestrator of the pull request: its turn end is refused once, naming the failure and its log.
  const { handlers } = mounted()
  const devServer = { background_tasks: [{ type: 'shell', status: 'running', command: 'yarn dev' }], session_crons: [] }
  const held = String((await endTurn(handlers, dollar, devServer)).block)
  expect(held).toContain('acme/app#9 at aaaaaaa')
  expect(held).toContain('/tmp/light-ci-9.log')
  expect((await endTurn(handlers, dollar, devServer)).block).toBeUndefined()
  // Its operator wait stays refused, the refusal saying the way out.
  expect(String((await declare()).result)).toContain('naming acme/app#9 and aaaaaaa')
  // A question that names the pull request alone keeps the hold; one that names the failure lifts it.
  await ran('mcp__orchestrator__ask', { question: 'Merge app#9?' }, 'Asked as q-0')
  expect(String((await declare()).result)).toContain('light CI')
  await ran('mcp__orchestrator__ask', { question: 'Merge app#9 at aaaaaaa over its failed light CI?' }, 'Asked as q-1')
  expect(String((await declare()).result)).not.toContain('light CI')

  // A worker whose own run failed is refused once too, told a way out it can take: `ask` refuses a worker.
  const agentFiles: Record<string, string> = {}
  // Its row names its role: a session with none is walked, and found none is remembered for the tests that follow.
  const row = JSON.stringify({ role: 'worker', name: 'Agent: nine', repo: 'acme/app', context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() })
  const agent = prWorld([], 0, { forge: { 'acme/app': '[]' }, launchName: 'Agent: nine', sessions: { a1b2c3: row }, files: agentFiles })
  const worker = listing(agent.dollar)
  await hooksOn(observed, 'tool.call').find(h => h.matcher?.['tool'] === LIGHT_CI)?.handler(worker, { tool: LIGHT_CI, action: 'run', pr: 12 } as never, (async () => ({ result: `tests fail at bbbbbbb of acme/app#12: npm test — exit 1; output /tmp/light-ci-12.log; record ${otherDir}/tests.1.light-ci.json` })) as never)
  const told = String((await endTurn(mounted().handlers, worker)).block)
  expect(told).toContain('/tmp/light-ci-12.log')
  expect(told).toContain('telling the session that launched you')
  expect(told).not.toContain('`ask`')
  expect((await endTurn(mounted().handlers, worker)).block).toBeUndefined()
  // The failure kept is lifted once its pull request is merged or closed: no replay nor new head will come.
  const waited = async () => String(fieldsIn(await hookOf(waits, 'tool.call', { tool: `mcp__orchestrator__${WAIT_TOOL}` }).handler(worker, { tool: `mcp__orchestrator__${WAIT_TOOL}`, kind: 'operator', blocks: 'the merge' } as never, through as never)).result)
  expect(await waited()).toContain('telling the session that launched you')
  for (const state of ['MERGED', 'CLOSED']) {
    agentFiles[prFilePath(STATE)] = JSON.stringify({ v: PR_FILE_VERSION, at: null, tried: '2026-11-15T09:00:00Z', prs: [{ repo: 'acme/app', pr: 12, state }] })
    expect(await waited()).not.toContain('light CI')
  }

  // The session that ran it is held too, until the head is replayed green.
  await ran(LIGHT_CI, { action: 'run', pr: 12 }, `tests fail at bbbbbbb of acme/app#12: npm test — exit 1; output /tmp/light-ci-12.log; record ${HOME}/.claude/pr-records/acme/app/${other}/tests.1.light-ci.json`)
  expect(String((await declare()).result)).toContain('/tmp/light-ci-12.log')
  files[`${otherDir}/tests.2.light-ci.json`] = tests('pass', '2026-11-15T08:00:00Z').replace(head, other)
  replayed = ['tests.2.light-ci.json']
  expect(String((await declare()).result)).not.toContain('light CI')

  // A pass recorded at the head by another session lifts it too, and so does a new head.
  files[`${HOME}/.claude/pr-reconcile/acme/app/9.json`] = green
  delete w.wrote[Object.keys(w.wrote).find(p => p.endsWith('/red-tests/a1b2c3.json')) ?? '']
  expect(String((await declare()).result)).toContain('/tmp/light-ci-9.log')
  files[`${dir}/tests.2.light-ci.json`] = tests('pass', '2026-11-15T08:00:00Z')
  records = [...records, 'tests.2.light-ci.json']
  expect(String((await declare()).result)).not.toContain('light CI')
  records = ['tests.1.light-ci.json']
  files[`${HOME}/.claude/pr-reconcile/acme/app/9.json`] = green.replace(head, 'c'.repeat(40))
  expect(String((await declare()).result)).not.toContain('light CI')
})

// Mutation: `resumeKey(id)` removed from deleteSession's removals (supervision.ts): the file of a relaunch owed stays and this test falls.
test('a deleted session takes its kept relaunch with it', async () => {
  const w = prWorld([9], 0)
  await deleteSession(w.dollar, 'a1b2c3')
  expect(w.ran.some(line => line.startsWith('rm -f ') && line.includes('/store/resume/a1b2c3'))).toBe(true)
})

// Seen 2026-11-30 (row 592): the same failing heads told to one session twice, a `/reload-plugins` between the
// two. A reload runs `register` again (a new module memory) and ends no session.
test('what the tick told stays told through a reload of the module, a dropped wake after it included, and goes with the session', async () => {
  const w = prWorld([9], 0)
  const tickAfterReload = async (dollar: World) => {
    w.timers.length = 0
    await stop(mounted().handlers['classic.Stop'], dollar, stopEvent({}))
    await w.timers.shift()!.fire()
  }
  await tickAfterReload(w.dollar)
  expect(w.submitted.length).toBe(1)
  await tickAfterReload(w.dollar)
  expect(w.submitted.length).toBe(1)
  // A line still owed to the session: the wake that says it is dropped, then taken, and the anomaly is not told with it.
  const path = Object.keys(w.wrote).find(p => p.endsWith('/store/woken/a1b2c3')) ?? ''
  w.wrote[path] = JSON.stringify([...JSON.parse(w.wrote[path] ?? '[]') as string[], 'owed [module] a close owed'])
  let drops = 1
  const dropping = { ...w.dollar, prompt: { ...w.dollar.prompt, submit: async (said: { text: string }) =>
    drops-- > 0 ? { drop: 'the session is busy' } : (w.dollar.prompt.submit as (p: { text: string }) => Promise<unknown>)(said) } } as unknown as World
  await tickAfterReload(dropping)
  await w.timers.shift()!.fire()
  expect(w.submitted.slice(1)).toEqual(['[module] a close owed'])
  await deleteSession(w.dollar, 'a1b2c3')
  expect(w.ran.some(line => line.startsWith('rm -f ') && line.includes('/store/woken/a1b2c3'))).toBe(true)
})

// Seen 2026-12-03 (row 716): a /reload-plugins empties the module's memory, the tick with it, and only a stop armed it
// again: an idle orchestrator read no busy agent and no pull request until its next stop. The host's session start,
// fired at a reload too, arms it from what the stop reads.
// Mutation: the `session.start` handler removed from `register` (guards.ts): no timer is armed and these tests fall.
test('a reload arms the tick of an idle orchestrator whose pull requests are watched, before any stop: its first tick tells an anomaly', async () => {
  const w = prWorld([9])
  await mounted().handlers['session.start'](w.dollar, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
  expect(w.timers.map(t => t.ms)).toEqual([0])
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual(['[module] acme/app#9 en anomalie (sans worker depuis 2026-11-15T07:00Z) — reattach a worker, refresh its wait, or ask'])
})

// Seen 2026-12-03 (row 745): an idle orchestrator took no turn after a newer install, so the reload asked at a
// turn's end never came, and the session ran the old commit. Its tick asks it, on the prompt's conditions.
test('an idle orchestrator whose tick runs asks the reload of a newer installed commit, with no turn after the install', async () => {
  const RUNNING = 'a'.repeat(40)
  const INSTALLED = 'b'.repeat(40)
  const state = JSON.stringify({
    version: 1, repo: 'owner/name', marketplace: 'lounisbou', skipped: [], pending: false, plugins: {},
    history: [{ commit: INSTALLED, at: '2026-01-01T00:00:00Z' }, { commit: RUNNING, at: '2026-01-01T00:00:00Z' }],
  })
  // An orchestrator's generation that has lived: 170,000 tokens held.
  const lived = JSON.stringify({ context_tokens: 170000, context_window: 1000000, context_percent: 17, model: 'a-model', updated_at: 't' })
  const w = prWorld([9], 0, { files: { '/cfg/deploys/lounisbou/installed.json': state, [`${HOME}/.claude/claude-orchestrator/measure/a1b2c3.json`]: lived } })
  const base = w.dollar
  const commands: string[] = []
  const dollar = {
    ...base,
    plugin: { root: `/cfg/deploys/lounisbou/${RUNNING}/plugins/orchestrator` },
    process: { ...base.process, run: async (argv: readonly string[], init?: ProcessRunInit) => (
      argv[0] === 'diff' ? { exitCode: 1, stdout: `Files /cfg/deploys/lounisbou/${RUNNING}/plugins/orchestrator/hooks/guards.ts and /cfg/deploys/lounisbou/${INSTALLED}/plugins/orchestrator/hooks/guards.ts differ\n`, stderr: '' }
        : base.process.run(argv, init)
    ) },
    command: { run: async ({ command }: { command: string }) => { commands.push(command); return {} } },
  } as unknown as World
  await mounted().handlers['session.start'](dollar, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
  expect(w.timers.map(t => t.ms)).toEqual([0])
  await w.timers.shift()!.fire()
  expect(commands).toEqual(['reload-plugins'])
})

test('a reload arms the tick of an orchestrator whose agent is busy, which tells the bound once past', async () => {
  const w = busyWorld(NOTICE_TTL_MS + 5 * 60_000)
  await mounted().handlers['session.start'](w.dollar, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
  expect(w.timers.map(t => t.ms)).toEqual([0])
  await w.timers.shift()!.fire()
  expect(w.submitted.length).toBe(1)
})

test('a start arms no tick when nothing is watched or no agent is busy, nor for a session that is not an orchestrator', async () => {
  const none = prWorld([], 0, { records: [''] })
  await mounted().handlers['session.start'](none.dollar, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
  expect(none.timers).toEqual([])
  const worker = fakeDollar({ launchName: 'Agent: belt' })
  const timers: unknown[] = []
  const dollar = { ...worker.dollar, clock: { ...worker.dollar.clock, after: () => { timers.push(1); return { cancel: () => undefined } } } } as unknown as World
  await mounted().handlers['session.start'](dollar, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
  expect(timers).toEqual([])
})

// Mutation: the start's `standingDown` check removed (guards.ts): the held successor's start arms the tick and this test falls.
test('a start arms no tick for the successor of a succession he holds, as a turn end does not, and arms it for the session that keeps the orchestration', async () => {
  for (const [session, rests] of [['s-predecessor', true], ['a1b2c3', false]] as const) {
    const w = prWorld([9])
    const held = successionDir(w.dollar, {
      'Orch: belt.hold.json': JSON.stringify({ v: 1, words: 'hold it', at: 'T' }),
      'Orch: belt.flight.json': JSON.stringify({ ...SUCCESSOR_FLIGHT, session }),
    })
    await mounted().handlers['session.start'](held, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
    expect(w.timers.map(t => t.ms)).toEqual(rests ? [] : [0])
  }
})

// Mutation: the start's `roleOf(name) !== 'orchestrator'` check removed (guards.ts): an agent whose record names pull requests arms the tick.
test('a start arms no tick for an agent, whatever the record it reads names', async () => {
  const agent = prWorld([9], 0, { launchName: 'Agent: belt', recordOwner: '' })
  await mounted().handlers['session.start'](agent.dollar, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
  expect(agent.timers).toEqual([])
  // The same world with the name of an orchestrator arms it: the record is read, only the role stood in the way.
  const orchestrator = prWorld([9], 0, { launchName: 'Orch: belt', recordOwner: '' })
  await mounted().handlers['session.start'](orchestrator.dollar, { cwd: '/tmp/h/work/repo' } as Events['session.start'], through)
  expect(orchestrator.timers.map(t => t.ms)).toEqual([0])
})

// The module armed anew, as a reload leaves it: its first tick fires.
async function tickAfterReload(w: ReturnType<typeof prWorld>, dollar: World = w.dollar) {
  w.timers.length = 0
  await stop(mounted().handlers['classic.Stop'], dollar, stopEvent({}))
  await w.timers.shift()!.fire()
}

test('a wake dropped before a reload is not kept as told: the reloaded module tells it', async () => {
  const w = prWorld([9], 1)
  await tickAfterReload(w)
  expect(w.submitted).toEqual([])
  await tickAfterReload(w)
  expect(w.submitted).toEqual(['[module] acme/app#9 en anomalie (sans worker depuis 2026-11-15T07:00Z) — reattach a worker, refresh its wait, or ask'])
})

test('a close that fails after the wake is kept with what was told: a module reloaded then still says it', async () => {
  const w = prWorld([], 0, {
    records: [`${JSON.stringify({ id: 9, state: 'closed', label: 'row 9', agent: 'Agent: idle-p3' })}\n`],
    listing: IDLE_ROW, chain: IDLE_OWNED,
    sessions: {
      a1b2c3: JSON.stringify({ role: 'orchestrator', name: 'Orch: belt', tty: '/dev/ttys001', updated_at: new Date().toISOString() }),
      's-idle': JSON.stringify({ role: 'agent', name: 'Agent: idle-p3 [a1b2c3]', tty: '/dev/ttys003', updated_at: new Date().toISOString() }),
    },
    hostRecord: JSON.stringify({ pid: 77, sessionId: 's-idle', cwd: '/tmp/h/work/belt', status: 'idle', name: 'Agent: idle-p3' }),
    files: { [`${STATE}/store/waits/s-idle`]: JSON.stringify({ waiting: 'delivered', blocks: 'row 9', waiting_since: '2026-11-15T07:00:00Z', name: 'Agent: idle-p3', pid: '77' }) },
  })
  const run = w.dollar.process.run
  const failing = { ...w.dollar, process: { ...w.dollar.process, run: async (argv: readonly string[], init?: ProcessRunInit) =>
    argv[1] === LAUNCHER && argv[2] === 'close' ? { exitCode: 1, stdout: '', stderr: 'ERROR: close: refused: another window' } : run(argv, init) } } as unknown as World
  await tickAfterReload(w, failing)
  expect(w.submitted.length).toBe(1)
  await tickAfterReload(w, failing)
  expect(w.submitted[1]).toContain("the launcher's close failed: ERROR: close: refused: another window")
})

// A /clear gives the session a new id under the same module, with no session start.
test('after a change of session id what was told is kept under the new id, and a reload under it tells nothing again', async () => {
  const row = JSON.stringify({ role: 'orchestrator', name: 'Orch: belt', repo: 'acme/app', context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() })
  const w = prWorld([9], 0, { sessions: { a1b2c3: row, d4e5f6: row } })
  let session = 'a1b2c3'
  const cleared = { ...w.dollar, session: { ...w.dollar.session, id: async () => session } } as unknown as World
  await tickAfterReload(w, cleared)
  session = 'd4e5f6'
  await w.timers.shift()!.fire()
  expect(Object.keys(w.wrote).some(path => path.endsWith('/store/woken/d4e5f6'))).toBe(true)
  await tickAfterReload(w, cleared)
  expect(w.submitted.length).toBe(1)
})

test('the tick that finds the pull requests of the record moved puts them on the session\'s row and in the deck, with no turn ended', async () => {
  const { handlers } = mounted()
  const w = prWorld([9])
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  await w.timers.shift()!.fire()
  const rowPath = Object.keys(w.wrote).find(path => path.endsWith('/store/sessions/a1b2c3'))
  expect(JSON.parse(w.wrote[rowPath ?? ''] ?? '{}').unattended?.open).toEqual(['acme/app#9'])
  const deckPath = Object.keys(w.wrote).find(path => path.endsWith('/deck.json'))
  expect(JSON.parse(w.wrote[deckPath ?? ''] ?? '{}').orchestrators?.find((o: { name: string }) => o.name === 'Orch: belt')?.prs).toEqual(['acme/app#9'])
})

test('with no pull request of its own, the tick keeps the file current while a reader wants it: one call an interval', async () => {
  const { handlers } = mounted()
  const w = prWorld([], 0, { records: [''], files: { [`${STATE}/prs.wanted`]: `acme/web ${new Date().toISOString()}\n` }, forge: { 'acme/web': '[]' } })
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  expect(w.timers.map(t => t.ms)).toEqual([0])
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual([])
  expect(w.ran.filter(l => l.startsWith('gh api graphql')).length).toBe(1)
  expect(w.timers.map(t => t.ms)).toEqual([60_000])
})

// The review session of acme/app#12 as the launcher leaves it, owed a close by the orchestrator session `a1b2c3`.
async function oweReviewSession(): Promise<void> {
  const prompts = `${STATE}/prompts`
  const files: Record<string, string> = {
    [`${STATE}/store/sessions/s-rev`]: JSON.stringify({ role: 'agent', name: 'Agent: review 12 r1 [a1b2c3]', tty: '/dev/ttys007', updated_at: '2026-11-15T07:00:00.000Z' }) + '\n',
    [`${prompts}/launch-Agent--review-12-r1-1795386718957.sh`]: '#!/bin/sh\ncd /w && export ORCHESTRATOR_BRIEF=/briefs/review.md && exec sh\n',
    '/briefs/review.md': [
      '# app — review: the delivery', '', 'You are the REVIEW agent for this round. You read; you never implement.', '',
      '4. The delivery: pull request 12 (the implementer\'s report, `/b/report.md`), branch `fix/x`, head `0123456789`, base `origin/main`',
    ].join('\n'),
  }
  const $ = hostOf({
    plugin: { root: '/plugins/orch-root' },
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    fs: {
      read: async (p: string) => { const text = files[p]; if (text !== undefined) return text; throw new Error(`ENOENT: ${p}`) },
      list: async (dir: string) => Object.keys(files).filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 0, isLink: false })),
    },
    process: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) },
  })
  const line = await oweRound($, { session: 'a1b2c3', pr: 12, round: async () => ({ repo: 'acme/app', head: '0123456789abcdef0123456789abcdef01234567' }) })
  expect(line).not.toBeNull()
}

// Mutation: `|| hasOwed(sessionId)` removed from `tick.watch` (guards.ts): the first stop arms no tick and this test falls.
test('the tick keeps running after the turn that recorded a verdict while a review session\'s close is owed, and stops once it is settled', async () => {
  owedOf('a1b2c3').forEach(settleOwed)
  const { handlers } = mounted()
  // No ledger line, no reader of the pull request file: nothing else keeps the tick.
  const none = prWorld([], 0, { records: [''] })
  await stop(handlers['classic.Stop'], none.dollar, stopEvent({}))
  expect(none.timers).toEqual([])
  await oweReviewSession()
  expect(owedOf('a1b2c3').length).toBe(1)
  const owing = prWorld([], 0, { records: [''] })
  await stop(handlers['classic.Stop'], owing.dollar, stopEvent({}))
  expect(owing.timers.map(t => t.ms)).toEqual([0])
  owedOf('a1b2c3').forEach(settleOwed)
  const settled = prWorld([], 0, { records: [''] })
  await stop(handlers['classic.Stop'], settled.dollar, stopEvent({}))
  expect(settled.timers).toEqual([])
})

// Mutation: `onClosedRow` removed from `tick.watch` (guards.ts): the first stop arms no tick and this test falls.
test('with no ledger line, an idle agent of its own done on a closed row arms the tick, which closes it, then stops', async () => {
  const { handlers } = mounted()
  const world = (state: string) => prWorld([], 0, {
    records: [`${JSON.stringify({ id: 8, state, label: 'row 8', agent: 'Agent: idle-p3' })}\n`],
    listing: IDLE_ROW, chain: IDLE_OWNED,
    sessions: {
      a1b2c3: JSON.stringify({ role: 'orchestrator', name: 'Orch: belt', tty: '/dev/ttys001', updated_at: new Date().toISOString() }),
      's-idle': JSON.stringify({ role: 'agent', name: 'Agent: idle-p3 [a1b2c3]', tty: '/dev/ttys003', updated_at: new Date().toISOString() }),
    },
    hostRecord: JSON.stringify({ pid: 77, sessionId: 's-idle', cwd: '/tmp/h/work/belt', status: 'idle', name: 'Agent: idle-p3' }),
    files: { [`${STATE}/store/waits/s-idle`]: JSON.stringify({ waiting: 'delivered', blocks: 'row 8', waiting_since: '2026-11-15T07:00:00Z', name: 'Agent: idle-p3', pid: '77' }) },
  })
  const open = world('open')
  await stop(handlers['classic.Stop'], open.dollar, stopEvent({}))
  expect(open.timers).toEqual([])
  const closed = world('closed')
  await stop(handlers['classic.Stop'], closed.dollar, stopEvent({}))
  expect(closed.timers.map(t => t.ms)).toEqual([0])
  await closed.timers.shift()!.fire()
  expect(closed.submitted).toEqual(['[module] row 8 (rec) is closed: its worker Agent: idle-p3 is done: the module closes it now (session s-idle, resumable within the hour).'])
  expect(closed.ran.filter(l => l.startsWith(`bash ${LAUNCHER} close`))).toEqual([`bash ${LAUNCHER} close --tty /dev/ttys003 --expect-title Agent: idle-p3`])
})

test('a pull request wake the host drops is tried again a minute later, told then, and its line archived only once told', async () => {
  const { handlers } = mounted()
  const w = prWorld([], 1)
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual([])
  expect(Object.keys(w.wrote).some(p => p.endsWith('.archive.jsonl'))).toBe(false)
  expect(w.timers.map(t => t.ms)).toEqual([60_000])
  await w.timers.shift()!.fire()
  expect(w.submitted).toEqual(['[module] acme/app#9 merged.'])
  expect(Object.keys(w.wrote).some(p => p.endsWith('.archive.jsonl'))).toBe(true)
})

test('the busy wake tells each bound of a turn once, and a new turn afresh', () => {
  const told = new Map<string, number>()
  const agent = (key: string, since: number) => ({ label: 'Agent: a', key, since })
  expect(busyWake([agent('s 0', 0)], told, NOTICE_TTL_MS - 1)).toEqual({ lines: [], next: NOTICE_TTL_MS })
  expect(busyWake([agent('s 0', 0)], told, NOTICE_TTL_MS).lines).toEqual(['[module] Agent: a busy 2h00 in one turn — read its tree'])
  expect(busyWake([agent('s 0', 0)], told, NOTICE_TTL_MS + 1)).toEqual({ lines: [], next: 2 * NOTICE_TTL_MS })
  expect(busyWake([agent('s 0', 0)], told, 2 * NOTICE_TTL_MS).lines.length).toBe(1)
  // A new turn: the old one's bounds are dropped, and its own first bound is told.
  expect(busyWake([agent('s 9', 9)], told, 9 + NOTICE_TTL_MS).lines.length).toBe(1)
  expect([...told.keys()]).toEqual(['s 9'])
})

const OPEN_PR_LINE = (agent: string) => `${JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr: 9, status: 'working', agent, since: '2026-11-15T07:00:00Z', updated: '2026-11-15T07:00:00Z' })}\n`

// The stop's read of an idle agent's pull request moves the agent's window in the home session: over
// when the pull request is merged or closed, done or review by its Ready label for a delivery.
const HOME_ENV = { TMUX: '/tmp/home.sock,4242,0', TMUX_PANE: '%1' }
// In a home session the owner of a chain entry is the pane (`tmux:<socket>:<pane id>`), not the iTerm2 tab.
const HOME_CHAIN = '{"tab_id":"T1","tty":"/dev/ttys003","owner":"tmux:/tmp/home.sock:%1"}\n'
const AGENT_CHAIN = '{"tab_id":"T1","tty":"/dev/ttys003","owner":"17"}\n'
const stateWrites = (ran: readonly string[]) => ran.filter(c => c.startsWith('tmux ') && c.includes(' set-option '))
// The agent's checkout HEAD, and the head commit of its branch's pull request: the same commit, as an own pull request has.
const HEAD = 'abc1234'
const atHead = (answer: string) => JSON.stringify({ ...JSON.parse(answer), headRefOid: HEAD })
async function stopOn(prAnswer: string, panes: string, env: Record<string, string> = HOME_ENV) {
  const { handlers } = mounted()
  const fx = fakeDollar({ listing: IDLE_ROW, chain: env === HOME_ENV ? HOME_CHAIN : AGENT_CHAIN, agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', agentHead: HEAD, prAnswer: atHead(prAnswer), panes, env })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({}))
  return stateWrites(fx.ran)
}

test('the window of an idle agent whose pull request is merged or closed shows over, once', async () => {
  const over = ['tmux -S /tmp/home.sock set-option -w -t %9 @state over']
  expect(await stopOn('{"number":160,"state":"MERGED","labels":[]}', '/dev/ttys002 %8 idle\n/dev/ttys003 %9 done\n')).toEqual(over)
  expect(await stopOn('{"number":160,"state":"CLOSED","labels":[]}', '/dev/ttys003 %9 review\n')).toEqual(over)
  expect(await stopOn('{"number":160,"state":"MERGED"}', '/dev/ttys003 %9 over\n')).toEqual([])
})

// A long-lived branch: the checkout's HEAD is past the head of the old merged pull request its name answers.
const OLD_MAIN_PR = '{"number":1747,"state":"MERGED","labels":[],"headRefOid":"cbce845"}'

test('a checkout whose HEAD is not the head of its branch\'s merged pull request keeps its window', async () => {
  const { handlers } = mounted()
  const fx = fakeDollar({ listing: IDLE_ROW, chain: HOME_CHAIN, agentCwd: '/tmp/h/work/belt', agentBranch: 'main\n', agentHead: '9b173df', prByRef: { main: OLD_MAIN_PR }, panes: '/dev/ttys003 %9 done\n', env: HOME_ENV })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({}))
  expect(stateWrites(fx.ran)).toEqual([])
})

test('an agent whose HEAD is the head of its merged pull request shows over', async () => {
  const { handlers } = mounted()
  const merged = '{"number":160,"state":"MERGED","labels":[],"headRefOid":"abc1234"}'
  const fx = fakeDollar({ listing: IDLE_ROW, chain: HOME_CHAIN, agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', agentHead: 'abc1234', prAnswer: merged, panes: '/dev/ttys003 %9 done\n', env: HOME_ENV })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({}))
  expect(stateWrites(fx.ran)).toEqual(['tmux -S /tmp/home.sock set-option -w -t %9 @state over'])
})

test('a branch that moved past its old pull request still counts the pull requests its record entrusts to it', async () => {
  const { handlers } = mounted()
  const merged = '{"number":9,"state":"MERGED","labels":[],"headRefOid":"f00ba12"}'
  const fx = fakeDollar({ listing: IDLE_ROW, chain: HOME_CHAIN, agentCwd: '/tmp/h/work/belt', agentBranch: 'main\n', agentHead: '9b173df', prByRef: { main: OLD_MAIN_PR, '9': merged }, records: [LEDGER(9)], panes: '/dev/ttys003 %9 done\n', env: HOME_ENV })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({}))
  expect(stateWrites(fx.ran)).toEqual(['tmux -S /tmp/home.sock set-option -w -t %9 @state over'])
})

test('the window of a delivery moves between review and done by the Ready label of its open pull request', async () => {
  const ready = '{"number":160,"state":"OPEN","labels":[{"name":"enhancement"},{"name":"Ready"}]}'
  const notReady = '{"number":160,"state":"OPEN","labels":[{"name":"enhancement"}]}'
  expect(await stopOn(ready, '/dev/ttys003 %9 review\n')).toEqual(['tmux -S /tmp/home.sock set-option -w -t %9 @state done'])
  expect(await stopOn(notReady, '/dev/ttys003 %9 done\n')).toEqual(['tmux -S /tmp/home.sock set-option -w -t %9 @state review'])
  // An agent at rest on no delivery, a window already right, and an answer with no labels stay as they are.
  // The label's case does not matter, as at the github ready gate.
  expect(await stopOn('{"number":160,"state":"OPEN","labels":[{"name":"ready"}]}', '/dev/ttys003 %9 review\n')).toEqual(['tmux -S /tmp/home.sock set-option -w -t %9 @state done'])
  expect(await stopOn(ready, '/dev/ttys003 %9 idle\n')).toEqual([])
  expect(await stopOn(ready, '/dev/ttys003 %9 done\n')).toEqual([])
  expect(await stopOn('{"number":160,"state":"OPEN"}', '/dev/ttys003 %9 review\n')).toEqual([])
})

// An agent holding several pull requests is ready only when each open one carries Ready: the branch's
// own, and the others the dispatch record entrusts to it (its `working` lines).
const LEDGER = (...prs: number[]) => prs.map(pr => JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr, status: 'working', agent: 'Agent: idle-p3', since: '2026-11-15T07:00:00Z', updated: '2026-11-15T07:00:00Z' })).join('\n') + '\n'
const branchPr = (state: string, ready: boolean) => `{"number":160,"state":"${state}","url":"https://github.com/acme/app/pull/160","headRefOid":"${HEAD}","labels":[${ready ? '{"name":"Ready"}' : ''}]}`
const otherPr = (state: string, ready: boolean) => `{"number":9,"state":"${state}","labels":[${ready ? '{"name":"Ready"}' : ''}]}`
async function stopWithTwo(branch: string, other: string | undefined, shown: string) {
  const { handlers } = mounted()
  const fx = fakeDollar({
    listing: IDLE_ROW, chain: HOME_CHAIN, agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', agentHead: HEAD, prAnswer: branch,
    prByRef: other === undefined ? {} : { '9': other }, records: [LEDGER(160, 9)], panes: `/dev/ttys003 %9 ${shown}\n`, env: HOME_ENV,
  })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({}))
  return { writes: stateWrites(fx.ran), read9: fx.ran.some(c => c.startsWith('gh pr view 9 -R acme/app')), read160: fx.ran.some(c => c.startsWith('gh pr view 160')) }
}

test('an agent with two pull requests shows ready only when both carry Ready, merged ones set aside', async () => {
  const toReview = ['tmux -S /tmp/home.sock set-option -w -t %9 @state review']
  const toDone = ['tmux -S /tmp/home.sock set-option -w -t %9 @state done']
  const toOver = ['tmux -S /tmp/home.sock set-option -w -t %9 @state over']
  // One Ready and one not: not ready, so a window that shows ✓ goes back under review, and one under review stays.
  const mixed = await stopWithTwo(branchPr('OPEN', true), otherPr('OPEN', false), 'done')
  expect(mixed.writes).toEqual(toReview)
  expect(mixed.read9).toBe(true)
  // The branch's own pull request is read once, never again for its ledger line.
  expect(mixed.read160).toBe(false)
  expect((await stopWithTwo(branchPr('OPEN', true), otherPr('OPEN', false), 'review')).writes).toEqual([])
  expect((await stopWithTwo(branchPr('OPEN', false), otherPr('OPEN', true), 'done')).writes).toEqual(toReview)
  // Both Ready: ready.
  expect((await stopWithTwo(branchPr('OPEN', true), otherPr('OPEN', true), 'review')).writes).toEqual(toDone)
  // One merged and the other open and not Ready: not over, not ready. Open and Ready: ready.
  expect((await stopWithTwo(branchPr('MERGED', true), otherPr('OPEN', false), 'done')).writes).toEqual(toReview)
  expect((await stopWithTwo(branchPr('MERGED', false), otherPr('OPEN', true), 'review')).writes).toEqual(toDone)
  // Everything merged or closed: over.
  expect((await stopWithTwo(branchPr('MERGED', true), otherPr('CLOSED', false), 'done')).writes).toEqual(toOver)
  // The other one cannot be read: nothing is known, so nothing moves.
  expect((await stopWithTwo(branchPr('OPEN', true), undefined, 'review')).writes).toEqual([])
  expect((await stopWithTwo(branchPr('MERGED', true), undefined, 'done')).writes).toEqual([])
})

test('a tmux that fails, or a pane the server does not list, never fails the stop: said once in the log, nothing written', async () => {
  const merged = '{"number":160,"state":"MERGED","labels":[]}'
  // The agent's tty is not among the panes: nothing is written.
  expect(await stopOn(merged, '/dev/ttys009 %3 done\n')).toEqual([])
  // The pane list fails: the stop passes, the log says so.
  const { handlers } = mounted()
  const down = fakeDollar({ listing: IDLE_ROW, chain: HOME_CHAIN, agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', agentHead: HEAD, prAnswer: atHead(merged), panes: '/dev/ttys003 %9 done\n', env: HOME_ENV })
  const failing = { ...down.dollar, process: { ...down.dollar.process, run: async (argv: readonly string[], init?: ProcessRunInit) =>
    argv[0] === 'tmux' && argv[3] === 'list-panes' ? { exitCode: 1, stdout: '', stderr: 'no server' } : init === undefined ? down.dollar.process.run(argv) : down.dollar.process.run(argv, init) } }
  const out = await stop(handlers['classic.Stop'], failing as World, stopEvent({}))
  expect(out.answer).toBe(out.passed)
  expect(down.written.filter(l => l.includes('tab-state: tmux exited 1 listing the panes')).length).toBe(1)
  expect(stateWrites(down.ran)).toEqual([])
})

test('outside a home session the stop writes no window state, and no tmux is called', async () => {
  const { handlers } = mounted()
  const fx = fakeDollar({ listing: IDLE_ROW, chain: AGENT_CHAIN, agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', prAnswer: '{"number":160,"state":"MERGED","labels":[]}', panes: '/dev/ttys003 %9 done\n' })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({}))
  expect(fx.ran.filter(c => c.startsWith('tmux '))).toEqual([])
})

test('the transcript is read from the event, not by hunting the projects directory', async () => {
  // The rename lives outside the projects directory: only the event's transcript_path
  // reaches it, the fallback the prompt gate needs would not.
  const renamed = ['{"type":"assistant","message":{"role":"assistant","content":"an answer"}}', '{"type":"custom-title","customTitle":"Orch: round 3"}'].join('\n') + '\n'
  const { handlers } = mounted()
  const named = fakeDollar({ transcript: renamed, noLaunchName: true })
  const read = await stop(handlers['classic.Stop'], named.dollar, stopEvent({}))
  expect(read.answer).toBe(read.passed)
  // Named an orchestrator by the rename, the session's agents are read off the launcher's listing.
  expect(named.ran.some(l => l.includes('iterm-agent.sh list'))).toBe(true)
  const unnamed = fakeDollar({ noLaunchName: true })
  const quiet = await stop(handlers['classic.Stop'], unnamed.dollar, stopEvent({ transcript_path: '' }))
  expect(quiet.answer).toBe(quiet.passed)
  expect(quiet.observed).toBeUndefined()
  expect(unnamed.written.length).toBe(1)
  expect(unnamed.ran.some(l => l.includes('iterm-agent.sh list'))).toBe(false)
})

test('a read that cannot answer in time lets the stop pass and says so', async () => {
  const { handlers } = mounted()
  const { dollar, written } = fakeDollar({ hangListing: true, env: { ORCHESTRATOR_STOP_GATE_DEADLINE: '0.05' } })
  const e = stopEvent({})
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(written.length).toBe(1)
  expect(written[0]).toContain('| guards |')
  expect(written[0]).toContain('unread')
})

// --- the sweep -----------------------------------------------------------------------------

// A passing, scoped stop: the blocks line releases check 1 and no ci-watch log exists,
// so the stop reaches the sweep at its final exit.
const PASSING = { last_assistant_message: ASKED + '\nwaiting: operator — blocks: the report' }
// Fifteen minutes old: past the default interval, inside a longer override.
const OLD_STAMP = Date.now() - 15 * 60 * 1000
const sweepLine = (ran: readonly string[]) => ran.find(l => l.includes(' sweep --deadline'))

test('a sweep that ran within the interval is not run again', async () => {
  const { handlers } = mounted()
  const { dollar, ran, wrote, written } = fakeDollar({ stampMtimeMs: Date.now() })
  const { answer, passed } = await stop(handlers['classic.Stop'], dollar, stopEvent(PASSING))
  expect(answer).toBe(passed)
  expect(sweepLine(ran)).toBeUndefined()
  expect(wrote[STAMP]).toBeUndefined()
  expect(written.filter(l => l.includes('sweep')).length).toBe(0)
})

test('a due sweep runs once, writes the shared stamp first, and logs its deletions', async () => {
  const { handlers } = mounted()
  const fx = fakeDollar({
    stampMtimeMs: OLD_STAMP,
    sweep: { exitCode: 0, stdout: 'deleted /tmp/h/work/repo/belt\nkept /tmp/h/work/repo/pin: dirty\n', stderr: '' },
  })
  const { answer, passed } = await stop(handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
  expect(answer).toBe(passed)
  // The shell gate's own stamp file, shared: epoch seconds and a newline, before the run.
  expect(Object.keys(fx.wrote)).toContain(STAMP)
  expect(fx.wrote[STAMP]).toMatch(/^\d{10}\n$/)
  expect(fx.stamp.atRun).toBe(fx.wrote[STAMP])
  expect(sweepLine(fx.ran)).toContain(`bash ${WORKSPACE} sweep --deadline`)
  expect(fx.written.some(l => l.includes('sweep deleted /tmp/h/work/repo/belt'))).toBe(true)
  expect(fx.written.some(l => l.includes('kept'))).toBe(false)
})

test('the stamp, a fixed name of the data root, is renamed into place: a link planted at it is replaced, never written through', async () => {
  const { handlers } = mounted()
  const fx = fakeDollar({ stampMtimeMs: OLD_STAMP })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
  expect(fx.ran.some(l => l.startsWith(`mv -f ${STAMP}.tmp-`) && l.endsWith(` ${STAMP}`))).toBe(true)
  expect(fx.stamp.atRun).toMatch(/^\d{10}\n$/)
})

test('a due sweep logs what it pushed and the reason a checkout stays when first written, never the kept lines of a checkout (those of a scratchpad are logged)', async () => {
  const { handlers } = mounted()
  const fx = fakeDollar({
    stampMtimeMs: OLD_STAMP,
    sweep: {
      exitCode: 0,
      stdout: 'pushed feat/x of /tmp/h/work/repo/x\ndeleted /tmp/h/work/repo/x\nkept /tmp/h/work/repo/y: the tree is dirty (no live orchestrator or worker)\n',
      stderr: 'workspace: ledger: /tmp/h/work/repo/y stays: the tree is dirty (orchestrator Orch: P, agent none)\nworkspace: other\n',
    },
  })
  const { answer, passed } = await stop(handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
  expect(answer).toBe(passed)
  expect(fx.written.some(l => l.includes('sweep pushed feat/x of /tmp/h/work/repo/x'))).toBe(true)
  expect(fx.written.some(l => l.includes('sweep ledger: /tmp/h/work/repo/y stays: the tree is dirty (orchestrator Orch: P, agent none)'))).toBe(true)
  expect(fx.written.some(l => l.includes('kept') || l.includes('other'))).toBe(false)
})

test('a sweep whose journal cannot be written says why in the log, once, whatever the removals it stopped', async () => {
  const { handlers } = mounted()
  const refusal = (what: string): string => `workspace: sweep: /d/sweep.log not written, ${what} is not removed: /d is a link: refused\n`
  const fx = fakeDollar({ stampMtimeMs: OLD_STAMP, sweep: { exitCode: 0, stdout: '', stderr: refusal('/w/a') + refusal('/w/b') } })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
  expect(fx.written.filter(l => l.includes('sweep: /d/sweep.log not written, /w/a is not removed: /d is a link: refused'))).toHaveLength(1)
  expect(fx.written.some(l => l.includes('/w/b'))).toBe(false)
})

test('work a sweep keeps is added to its orchestrator’s next prompt, and the checkout marked told only once the line is there', async () => {
  const news = `${HOME}/.claude/claude-orchestrator/store/news/sessions/sid-7`
  const told = `bash ${WORKSPACE} told /tmp/h/work/repo/y`
  const setup: Setup = { stampMtimeMs: OLD_STAMP, files: { [news]: 'an older line' }, sweep: { exitCode: 0, stdout: '', stderr: 'workspace: tell sid-7\t/tmp/h/work/repo/y\tthe tree is dirty\n' } }
  const fx = fakeDollar(setup)
  await stop(mounted().handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
  expect(fx.wrote[news]).toBe('an older line\n[module] workspace sweep: /tmp/h/work/repo/y stays, the sweep never removes it: the tree is dirty')
  expect(fx.ran.indexOf(told) > fx.ran.findIndex(l => l.startsWith(`mv -f ${news}.tmp-`))).toBe(true)
  // A line that cannot be written leaves the checkout untold, and is said.
  const failing = fakeDollar(setup)
  const write = failing.dollar.fs.write
  failing.dollar.fs.write = async (path: string, text: string) => {
    if (path.startsWith(news)) throw new Error('ENOSPC')
    return write(path, text)
  }
  await stop(mounted().handlers['classic.Stop'], failing.dollar, stopEvent(PASSING))
  expect(failing.ran.includes(told)).toBe(false)
  expect(failing.written.some(l => l.includes('sweep could not tell of /tmp/h/work/repo/y'))).toBe(true)
})

test('a sweep’s log says where it stopped, one that overran or rejected too, never where an earlier one did', async () => {
  const at = (began: number) => ({ [`${STATE}/sweep.at`]: `${began} scratchpads /tmp/s/000000000001\n1 scratchpads /tmp/s/000000000001\n` })
  const own = at(Date.now() + 60_000)
  const said = async (setup: Setup) => {
    const fx = fakeDollar({ stampMtimeMs: OLD_STAMP, ...setup })
    await stop(mounted().handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
    return fx.written.some(l => l.includes('sweep stopped at scratchpads /tmp/s/000000000001'))
  }
  expect(await said({ files: own })).toBe(true)
  expect(await said({ files: own, hangSweep: true, env: { ORCHESTRATOR_STOP_GATE_DEADLINE: '5' } })).toBe(true)
  expect(await said({ files: own, sweepStartFail: true })).toBe(true)
  expect(await said({ files: at(1) })).toBe(false)
})

test('a sweep that overruns lets the stop answer on time, said once, the stamp already written', async () => {
  const { handlers } = mounted()
  const fx = fakeDollar({
    stampMtimeMs: OLD_STAMP, hangSweep: true, env: { ORCHESTRATOR_STOP_GATE_DEADLINE: '5' },
  })
  const e = stopEvent(PASSING)
  const started = Date.now()
  const { answer } = await stop(handlers['classic.Stop'], fx.dollar, e)
  expect(answer).toBe(e)
  expect(Date.now() - started).toBeLessThan(10000)
  expect(fx.written.filter(l => l.includes('did not finish within')).length).toBe(1)
  // The stamp was written before a run that never answers: the next stop will not retry it.
  expect(fx.stamp.atRun).toMatch(/^\d{10}\n$/)
})

test('a sweep the machine slept through is said to be cut at the wake, never as a slow one', async () => {
  const real = Date
  let slept = 0
  // Started in a DarkWake, the Mac asleep seconds later: the deadline is seen passed at the next wake, 16 minutes on.
  const fx = fakeDollar({ stampMtimeMs: OLD_STAMP, sleepSweep: () => { slept = 16 * 60_000 }, env: { ORCHESTRATOR_STOP_GATE_DEADLINE: '5' } })
  globalThis.Date = class extends real { static override now = () => real.now() + slept } as DateConstructor
  try {
    await stop(mounted().handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
  } finally {
    globalThis.Date = real
  }
  expect(fx.written.some(l => l.includes('did not finish within'))).toBe(false)
  expect(fx.written.some(l => /sweep error the machine slept 9[67][0-9]s: its deadline fired at the wake, not a slow sweep/.test(l))).toBe(true)
})

test('no time left in the deadline skips the sweep silently', async () => {
  const { handlers } = mounted()
  const { dollar, ran, wrote, written } = fakeDollar({
    stampMtimeMs: OLD_STAMP, env: { ORCHESTRATOR_STOP_GATE_DEADLINE: '2' },
  })
  const { answer, passed } = await stop(handlers['classic.Stop'], dollar, stopEvent(PASSING))
  expect(answer).toBe(passed)
  expect(sweepLine(ran)).toBeUndefined()
  expect(wrote[STAMP]).toBeUndefined()
  expect(written.filter(l => l.includes('sweep')).length).toBe(0)
})

test('the interval is read from the environment, a longer one holding the sweep back', async () => {
  const { handlers } = mounted()
  const { dollar, ran, wrote } = fakeDollar({ stampMtimeMs: OLD_STAMP, env: { ORCHESTRATOR_SWEEP_INTERVAL: '1200' } })
  const e = stopEvent(PASSING)
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(sweepLine(ran)).toBeUndefined()
  expect(wrote[STAMP]).toBeUndefined()
})

test('a session outside the orchestration runs no sweep', async () => {
  const { handlers } = mounted()
  const { dollar, ran, wrote } = fakeDollar({ stampMtimeMs: OLD_STAMP, launchName: 'Agent: belt' })
  const e = stopEvent(PASSING)
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(sweepLine(ran)).toBeUndefined()
  expect(wrote[STAMP]).toBeUndefined()
})

test('a stop the gate could not read through still sweeps — the shell gate\'s own finally', async () => {
  const { handlers } = mounted()
  const { dollar, ran, wrote } = fakeDollar({ stampMtimeMs: OLD_STAMP, failCiList: true })
  const e = stopEvent(PASSING)
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(sweepLine(ran)).toBeDefined()
  expect(wrote[STAMP]).toMatch(/^\d{10}\n$/)
})

test('a sweep’s log says why a scratchpad stays, once, and nothing of the other items it keeps', async () => {
  const { handlers } = mounted()
  const scratch = '/private/tmp/claude-501/s/114460940323'
  const held = `${scratch}: it holds a git repository: ${scratch}/scratchpad/repo: it has uncommitted or untracked files`
  const sweep = { exitCode: 0, stdout: `kept /tmp/h/work/repo/pin: no pull request for this pin\nkept ${held}\n`, stderr: '' }
  const said: string[] = []
  for (let n = 0; n < 2; n++) {
    const fx = fakeDollar({ stampMtimeMs: OLD_STAMP, sweep })
    await stop(handlers['classic.Stop'], fx.dollar, stopEvent(PASSING))
    said.push(...fx.written.filter(l => l.includes('sweep kept')))
  }
  expect(said.length).toBe(1)
  expect(said[0]).toContain(`stop gate: sweep kept ${held}`)
})

test('a sweep that fails is said with its first stderr line', async () => {
  const { handlers } = mounted()
  const { dollar, written } = fakeDollar({
    stampMtimeMs: OLD_STAMP,
    sweep: { exitCode: 3, stdout: '', stderr: 'kept /tmp/h/work/repo/pin: no pull request\nand more\n' },
  })
  const e = stopEvent(PASSING)
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(written.some(l => l.includes('sweep error exit 3: kept /tmp/h/work/repo/pin: no pull request'))).toBe(true)
  expect(written.some(l => l.includes('and more'))).toBe(false)
})

// --- fix round 2: the scope of the telling, the record's codec, the dropped lines ------

test('a stop without ITERM_SESSION_ID is told that no chain entry is counted', async () => {
  const { handlers } = mounted()
  const { dollar, written } = fakeDollar({ env: { ITERM_SESSION_ID: '' } })
  const e = stopEvent(PASSING)
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(written.some(l => l.includes('ITERM_SESSION_ID is not set: no chain entry is counted'))).toBe(true)
})

test('a sweep that cannot start is said with its own failure', async () => {
  const { handlers } = mounted()
  const { dollar, written } = fakeDollar({ stampMtimeMs: OLD_STAMP, sweepStartFail: true })
  const e = stopEvent(PASSING)
  const { answer } = await stop(handlers['classic.Stop'], dollar, e)
  expect(answer).toBe(e)
  expect(written.some(l => l.includes('sweep error spawn bash ENOENT'))).toBe(true)
  expect(written.some(l => l.includes('did not finish within'))).toBe(false)
})

// --- the state root's override ----------------------------------------------------------------

test('the state root follows ORCHESTRATOR_STATE_DIR, the module\'s own log staying in the config dir', async () => {
  // The launcher's dispatch tool and ci-watch honor the override before the config dir; the
  // module resolves the same root, and what the turn end writes under it moves as one: the sweep
  // stamp. The module's own log is config-dir-bound and moves with nothing. Without the override
  // every test above pins the config-dir root; this one pins the branch the override selects.
  const { handlers } = mounted()
  const OVER = '/tmp/h/over'
  const swept = fakeDollar({ env: { ORCHESTRATOR_STATE_DIR: OVER }, stampMtimeMs: OLD_STAMP })
  const passed = await stop(handlers['classic.Stop'], swept.dollar, stopEvent(PASSING))
  expect(passed.answer).toBe(passed.passed)
  expect(passed.observed).toBeUndefined()
  expect(swept.wrote[`${OVER}/sweep.stamp`]).toMatch(/^\d{10}\n$/)
  expect(Object.keys(swept.wrote).every(p => p.startsWith(OVER))).toBe(true)
  expect(swept.written.every(l => l.includes('| guards |'))).toBe(true)
})

// --- fix round 3: the gh read, the identity rule, the succession, the block, the watch ----

const IDLE_OWNED = '{"tab_id":"T1","tty":"/dev/ttys003","owner":"17"}\n'

test("the idle agent's pull request is read with one --json argument, in the agent's checkout", async () => {
  // gh reads a second word after --json as a second positional and exits 1: every idle
  // agent read as having no pull request, and « Stand it down » never fired.
  const { handlers } = mounted()
  const fx = fakeDollar({
    listing: IDLE_ROW, chain: IDLE_OWNED,
    agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', prAnswer: '{"number":160,"state":"OPEN"}',
  })
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({}))
  const gh = 'gh pr view feat/belt --json number,state,labels,url,headRefOid'
  expect(fx.ran).toContain(gh)
  expect(fx.inits[gh]?.cwd).toBe('/tmp/h/work/belt')
  expect(fx.inits[gh]?.timeoutMs).toBeGreaterThan(0)
})

test('the agent on a tty is found by its host record, or by the basename of an absolute host path', async () => {
  // HOST_CLI an absolute path and the agent typed as a bare name: the old pattern
  // matched only the exact path and found no agent process on the tty.
  const { handlers } = mounted()
  const pr = { agentCwd: '/tmp/h/work/belt', agentBranch: 'feat/belt\n', prAnswer: '{"number":160,"state":"MERGED"}' }
  // Found, the agent's checkout is read and its pull request asked of the forge.
  const gh = 'gh pr view feat/belt --json number,state,labels,url,headRefOid'
  const bare = fakeDollar({ ...pr, listing: IDLE_ROW, chain: IDLE_OWNED, agentRow: '   77 hostcli --resume x\n', selfBin: '/opt/homebrew/bin/hostcli', env: { ORCHESTRATOR_HOST_CLI: '/opt/homebrew/bin/hostcli' } })
  await stop(handlers['classic.Stop'], bare.dollar, stopEvent({}))
  expect(bare.ran).toContain(gh)
  const wrapped = fakeDollar({ ...pr, listing: IDLE_ROW, chain: IDLE_OWNED, agentRow: '   77 /usr/bin/node /x/cli.js\n', hostRecord: '{"pid":77,"sessionId":"s-a","status":"idle"}' })
  await stop(handlers['classic.Stop'], wrapped.dollar, stopEvent({}))
  expect(wrapped.ran).toContain(gh)
  // A process on the tty that is neither is no agent: nothing is asked of the forge.
  const stranger = fakeDollar({ ...pr, listing: IDLE_ROW, chain: IDLE_OWNED, agentRow: '   77 vim notes.md\n' })
  await stop(handlers['classic.Stop'], stranger.dollar, stopEvent({}))
  expect(stranger.ran).not.toContain(gh)
})

// The successor's spawn, run through Bash without error, is the hand-over the turn's end reads (supervision.ts).
test('the successor spawn run without error hands over, one that failed hands nothing over', async () => {
  const declarations = new Declarations()
  const { handlers } = mounted(declarations)
  const fx = fakeDollar({})
  const spawn = { tool: 'Bash', tool_use_id: 't9', command: 'bash iterm-agent.sh spawn --successor' }
  await handlers['tool.call'](fx.dollar, spawn, async () => ({ isError: true, result: 'never started', text: 'Exit code 1' }))
  expect(declarations.handedOver('a1b2c3')).toBe(false)
  await handlers['tool.call'](fx.dollar, spawn, async () => ({ result: { stdout: 'spawned' } }))
  expect(declarations.handedOver('a1b2c3')).toBe(true)
})

// Seen 2026-12-15: an orchestrator whose auditor launch the launcher refused did the audit by a read-only subagent and
// told the operator it was done. A refusal in its Bash output holds its turn end once, until it asks him with `ask`.
test("a launch the launcher refused holds an orchestrator's or a coordinator's turn end once, until it asks the operator", async () => {
  const refusal = 'ERROR: spawn: no free window for an auditor'
  const refused = { isError: true, text: 'Exit code 1', result: { stderr: `Tell the operator now, quoting the refusal.\n${refusal}` } }
  const launch = { tool: 'Bash', tool_use_id: 't1', command: 'bash /p/skills/iterm-agents/scripts/iterm-agent.sh spawn --title "Audit: x"' }
  const working = { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] }
  const end = async (launchName: string, run: (handlers: Guards, dollar: World) => Promise<void>, round: Record<string, string> = {}) => {
    const { dollar } = fakeDollar({ launchName, round })
    const { handlers } = mounted()
    await run(handlers, dollar)
    return (await endTurn(handlers, dollar, working)).block
  }
  const fails = async (handlers: Guards, dollar: World) => { await handlers['tool.call'](dollar, launch, async () => refused) }
  for (const launchName of ['Orch: belt', 'Coord: general']) {
    expect(await end(launchName, fails)).toBe(refusedLaunchLeft(refusal))
  }
  // Told once: the next turn end passes.
  const { dollar } = fakeDollar({ launchName: 'Orch: belt' })
  const { handlers } = mounted()
  await fails(handlers, dollar)
  expect((await endTurn(handlers, dollar, working)).block).toBe(refusedLaunchLeft(refusal))
  expect((await endTurn(handlers, dollar, working)).block).toBeUndefined()
  // Asked the operator after the refusal: nothing held. An `ask` of before it carries nothing.
  const later = askedHere({ at: new Date(Date.now() + 60_000).toISOString() })
  expect(await end('Orch: belt', fails, { 'q-a1b2c3-1.json': later })).toBeUndefined()
  expect(await end('Orch: belt', fails, { 'q-a1b2c3-1.json': ASKED_HERE })).toBe(refusedLaunchLeft(refusal))
  // A launch that went through, or a refusal in a worker's session, holds nothing.
  expect(await end('Orch: belt', async (h, d) => { await h['tool.call'](d, launch, async () => ({ result: { stdout: '/dev/ttys010' } })) })).toBeUndefined()
  expect(await end('Agent: p1', fails)).toBeUndefined()
  // Only the launcher's own refusal counts: a file that quotes it is no refusal.
  expect(launchRefusal('grep -rn "ERROR: spawn:" docs', refused)).toBeNull()
  expect(launchRefusal(launch.command, refused)).toBe(refusal)
})

// Seen 2026-12-15 (the reading of the guard's first fix): the refusal was kept in memory, so a /reload-plugins between it and the turn end
// forgot it; only calls naming the launcher were read; and a refusal the same spawn then went through (rerun with --trust) still held.
test('a refused launch survives a reload of the module, is read from any script, and is cleared by the same spawn gone through', async () => {
  const refusal = 'ERROR: spawn: refused: the directory is not trusted; pass --trust'
  const refused = { isError: true, text: 'Exit code 1', result: { stderr: refusal } }
  const spawn = 'bash /p/skills/iterm-agents/scripts/iterm-agent.sh spawn --dir /w/prose --title "Work: prose"'
  const working = { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] }
  const call = (command: string) => ({ tool: 'Bash', tool_use_id: 't1', command })
  const run = async (handlers: Guards, dollar: World, command: string, out: object) => { await handlers['tool.call'](dollar, call(command), async () => out) }
  // A reload between the refusal and the turn end: a fresh module over the same store.
  const { dollar } = fakeDollar({ launchName: 'Orch: belt' })
  await run(mounted().handlers, dollar, spawn, refused)
  expect((await endTurn(mounted().handlers, dollar, working)).block).toBe(refusedLaunchLeft(refusal))
  // The refusal another script surfaced is read too; a script that quotes it in a clean output is not.
  expect(launchRefusal('bash /p/scripts/brief.sh send --row 3', refused)).toBe(refusal)
  expect(launchRefusal('bash /p/scripts/succession.sh start', { result: { stdout: 'done' } })).toBeNull()
  const other = fakeDollar({ launchName: 'Orch: belt' })
  await run(mounted().handlers, other.dollar, 'bash /p/scripts/workspace.sh open', refused)
  expect((await endTurn(mounted().handlers, other.dollar, working)).block).toBe(refusedLaunchLeft(refusal))
  // The same --dir spawned again and gone through clears it; another --dir does not.
  const rerun = fakeDollar({ launchName: 'Orch: belt' })
  const { handlers } = mounted()
  await run(handlers, rerun.dollar, spawn, refused)
  await run(handlers, rerun.dollar, spawn.replace('/w/prose', '/w/elsewhere'), { result: { stdout: '/dev/ttys021' } })
  await run(handlers, rerun.dollar, `${spawn} --trust`, { result: { stdout: '/dev/ttys021' } })
  expect((await endTurn(handlers, rerun.dollar, working)).block).toBeUndefined()
  const kept = fakeDollar({ launchName: 'Orch: belt' })
  await run(handlers, kept.dollar, spawn, refused)
  await run(handlers, kept.dollar, spawn.replace('/w/prose', '/w/elsewhere'), { result: { stdout: '/dev/ttys021' } })
  expect((await endTurn(handlers, kept.dollar, working)).block).toBe(refusedLaunchLeft(refusal))
  // A succession names no --dir: its own retry gone through clears it, a command that only says `spawn` does not.
  const succession = 'bash /p/skills/iterm-agents/scripts/iterm-agent.sh spawn --successor --prompt p'
  for (const [retry, left] of [[succession, undefined], ['grep -n spawn launcher.ts', refusedLaunchLeft(refusal)]] as const) {
    const bare = fakeDollar({ launchName: 'Orch: belt' })
    const { handlers: held } = mounted()
    await run(held, bare.dollar, succession, refused)
    await run(held, bare.dollar, retry, { result: { stdout: '/dev/ttys021' } })
    expect((await endTurn(held, bare.dollar, working)).block).toBe(left)
  }
  // So does the coordinator's.
  const coordination = 'bash /p/skills/iterm-agents/scripts/iterm-agent.sh spawn --coordinator-successor --title "Coord: all" --prompt p'
  const coord = fakeDollar({ launchName: 'Coord: all' })
  const { handlers: coordinating } = mounted()
  await run(coordinating, coord.dollar, coordination, refused)
  await run(coordinating, coord.dollar, coordination, { result: { stdout: '/dev/ttys021' } })
  expect((await endTurn(coordinating, coord.dollar, working)).block).toBeUndefined()
})

// Seen 2026-12-15: an orchestrator ended its turn with « Voulez-vous autoriser ce réveil unique ? » in prose; the gate let it
// pass (it rested on a to-do dated ahead) and only the pane flagged it. The gate now holds that turn end once.
test("a question put to the operator in prose holds an orchestrator's, a coordinator's or an auditor's turn end once, a worker's never", async () => {
  const working = { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] }
  const prose = 'Le réveil est prêt.\n\nVoulez-vous autoriser ce réveil unique ?'
  const question = 'Voulez-vous autoriser ce réveil unique ?'
  const end = async (launchName: string, message: string, round: Record<string, string> = {}) => {
    const { dollar } = fakeDollar({ launchName, round })
    return (await endTurn(mounted().handlers, dollar, { ...working, last_assistant_message: message })).block
  }
  for (const launchName of ['Orch: belt', 'Coord: general', 'Audit: belt']) expect(await end(launchName, prose)).toBe(proseQuestionLeft([question]))
  // A worker's answer goes to its launcher, never to the operator.
  expect(await end('Agent: p1', prose)).toBeUndefined()
  // No question, or a question asked with `ask` whose block the message shows or restates: nothing held.
  expect(await end('Orch: belt', 'Le réveil est prêt.')).toBeUndefined()
  const stored = askedHere({ ask: question })
  expect(await end('Orch: belt', prose, { 'q-a1b2c3-1.json': stored })).toBeUndefined()
  expect(await end('Orch: belt', 'Ma question reste ouverte : voulez-vous autoriser ce réveil unique ?', { 'q-a1b2c3-1.json': stored })).toBeUndefined()
  // Once: the stop after the refusal passes, the next turn's end is held again.
  const { dollar } = fakeDollar({ launchName: 'Orch: belt' })
  const { handlers } = mounted()
  const over = { ...working, last_assistant_message: prose }
  expect((await endTurn(handlers, dollar, over)).block).toBe(proseQuestionLeft([question]))
  expect((await endTurn(handlers, dollar, { ...over, stop_hook_active: true })).block).toBeUndefined()
  expect((await endTurn(handlers, dollar, over)).block).toBe(proseQuestionLeft([question]))
})

// Seen 2026-12-22: « Pour que le banc démarre, il me manque toujours : … » ended an orchestrator's turn over a to-do dated
// ahead, with no question open; the operator read it as nothing asked of him.
test('a need stated to the operator with no question of the session open holds its turn end once', async () => {
  const working = { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] }
  const stated = 'Le banc n\'a pas encore eu lieu.\n\nPour que le banc démarre, il me manque toujours :\n- la photo du câblage ;\n- le poste d\'Arthur.'
  const need = 'Pour que le banc démarre, il me manque toujours : la photo du câblage ; le poste d\'Arthur.'
  const end = async (launchName: string, message: string, round: Record<string, string> = {}) => {
    const { dollar } = fakeDollar({ launchName, round })
    return (await endTurn(mounted().handlers, dollar, { ...working, last_assistant_message: message })).block
  }
  for (const launchName of ['Orch: belt', 'Coord: general', 'Audit: belt']) expect(await end(launchName, stated)).toBe(proseQuestionLeft([need]))
  // A worker's report goes to its launcher, never to the operator.
  expect(await end('Agent: p1', stated)).toBeUndefined()
  // With a question of the session's open, he has something to answer; answered or another session's, he has not.
  expect(await end('Orch: belt', stated, { 'q-a1b2c3-1.json': ASKED_HERE })).toBeUndefined()
  const answered = askedHere({ status: 'answered', answer: { text: 'A', by: 'pane', at: '2026-11-14T11:00:00Z', settler: 'Orch: belt' } })
  expect(await end('Orch: belt', stated, { 'q-a1b2c3-1.json': answered })).toBe(proseQuestionLeft([need]))
  const theirs = askedHere({ sender: { session: 'other', name: 'Orch: other', role: 'orchestrator', machine: 'box-1' } })
  expect(await end('Orch: belt', stated, { 'q-a1b2c3-1.json': theirs })).toBe(proseQuestionLeft([need]))
  // A need that recalls a question still open, its id written as code too, is that question's.
  const recall = 'Il me faut votre réponse à `q-a1b2c3-1`.'
  expect(await end('Coord: general', recall, { 'q-a1b2c3-1.json': theirs })).toBeUndefined()
  expect(await end('Coord: general', recall, { 'q-a1b2c3-1.json': answered })).toBe(proseQuestionLeft(['Il me faut votre réponse à ….']))
})

// Row 1016, seen 2026-12-16: a question already asked with `ask`, recalled reworded, was held as a new one.
test('a recall of a question still open does not hold the turn end; a new question beside it still does', async () => {
  const end = async (launchName: string, message: string, stored: object) => {
    const { dollar } = fakeDollar({ launchName, round: { 'q-a1b2c3-1.json': askedHere(stored) } })
    return (await endTurn(mounted().handlers, dollar, { last_assistant_message: message })).block
  }
  // The session's own question holds quoted words, which its recall may quote too.
  const own = { ask: 'Veux-tu choisir une fois « Continue, and don\'t ask again » dans une telle boîte, ou laisser la ligne 967 corriger le lanceur ?' }
  const reworded = 'Question en attente, reprise telle quelle : pour les reprises bloquées, voulez-vous choisir une fois « Continue, and don\'t ask again » (A) ou attendre la correction de la boîte à la ligne 967 (B) ?'
  expect(await end('Orch: belt', reworded, own)).toBeUndefined()
  // Another session's, recalled by the coordinator under its asker's name, or by its id.
  const theirs = { sender: { session: 'cbd0e2', name: 'Orch: firmware', role: 'orchestrator', machine: 'box-1' }, ask: 'Comment change-t-on la méthode de mise en service des firmwares ?' }
  const named = 'J\'attends ta réponse à Orch: firmware : quelle méthode adopter pour mettre en service les firmwares (A, B ou C) ?'
  const byId = 'Ta réponse à `q-a1b2c3-1` est-elle prête ?'
  for (const recall of [named, byId]) {
    expect(await end('Coord: general', recall, theirs)).toBeUndefined()
    // Once settled, it is no longer open: the same words ask anew.
    expect(await end('Coord: general', recall, { ...theirs, status: 'answered' })).toContain('asks the operator in prose')
  }
  // Another session's question reworded without its name, or its name on another question, is a new one.
  for (const fresh of ['Quelle méthode adopter pour mettre en service les firmwares ?', 'Voulez-vous que je relance Orch: firmware ?']) {
    expect(await end('Coord: general', fresh, theirs)).toBe(proseQuestionLeft([fresh]))
  }
})

test('the successor spawn is the launcher\'s spawn with --successor alone', () => {
  expect(isSuccessorSpawn('bash /p/skills/iterm-agents/scripts/iterm-agent.sh spawn --successor --title "Orch: x"')).toBe(true)
  expect(isSuccessorSpawn('python3 -I /p/iterm_agent.py spawn --successor')).toBe(true)
  expect(isSuccessorSpawn('bash /p/iterm-agent.sh spawn --title "Agent: x"')).toBe(false)
  expect(isSuccessorSpawn('bash /p/iterm-agent.sh list # --successor')).toBe(false)
  expect(isSuccessorSpawn('grep -n successor notes.md')).toBe(false)
})

// --- the spec's goals (goals.md beside a registered record) --------------------------------

// A build was declared done against its plan while the plan had moved three of the spec's
// five goals « after the build ». The done branch now reads goals.sh check over each goals.md
// beside a registered record, and refuses while a goal is open or the file does not hold.
const goalsAnswer = (over: Record<string, unknown> = {}) => JSON.stringify({
  ok: false, open: ['G3'], unplanned: ['G3'], faults: [], notes: [], rows: 5, met: 3, ruled_out: 1,
  table: '| id | status |\n| G3 | open |', ...over,
})

test('the refusal names open goals and faults in their own texts, after the rows', () => {
  const open = checkWakeDone({ deferred: [], goalsOpen: ['G3', 'G4'] })
  expect(open?.reason).toBe('Not done against the spec: G3, G4 open. Dispatch the work that meets it and record its evidence '
    + '(dispatch-record.sh goals <record> met <G> --evidence …), or put it to the operator when he has not ruled, '
    + 'with an operator wait that blocks on <G> — or, if he deferred it, record his ruling with '
    + 'dispatch-record.sh goals <record> defer <G> --ruling "<his words, dated>" and declare a deferred wait.')
  const faulty = checkWakeDone({ deferred: [], goalsFaults: ['G1 met without evidence on disk: x does not exist', '4 rows, the spec\'s Goals list 5'] })
  expect(faulty?.reason).toBe("goals.md is not a record of the spec: G1 met without evidence on disk: x does not exist; 4 rows, the spec's Goals list 5.")
  const all = checkWakeDone({ deferred: ['r-1 (x)'], goalsOpen: ['G3'], goalsFaults: ['G4 ruled out without the operator\'s words'] })!
  const at = (needle: string) => all.reason.indexOf(needle)
  expect(at('row r-1 (x) is open')).toBeGreaterThanOrEqual(0)
  expect(at('Not done against the spec: G3')).toBeGreaterThan(at('row r-1 (x) is open'))
  expect(at('goals.md is not a record')).toBeGreaterThan(at('Not done against the spec'))
  expect(checkWakeDone({ deferred: [], goalsOpen: [], goalsFaults: [] })).toBeNull()
})

test('goals.sh check --json is parsed, and anything else is no reading', () => {
  expect(parseGoalsCheck('/r/goals.md', goalsAnswer())?.open).toEqual(['G3'])
  expect(parseGoalsCheck('/r/goals.md', 'Traceback')).toBeNull()
  expect(parseGoalsCheck('/r/goals.md', '{"ok":false,"error":"cannot read"}')).toBeNull()
  expect(goalsPaths(['/a/rec.jsonl', '/a/other.jsonl', '/b/rec.jsonl', ''])).toEqual(['/a/goals.md', '/b/goals.md'])
})

// --- what a turn truly waits on ------------------------------------------------------------

// The host's own list of the session's background work, carried on the stop (the deck reads it).
const SHELL_TASK = { id: 'b1', type: 'shell', status: 'running', description: 'deploy', command: 'bash deploy.sh' }

test('the host task list names each task by what it runs, and is null when the host gives none', () => {
  expect(hostTasks(undefined, [])).toBe(null)
  expect(hostTasks('x', undefined)).toBe(null)
  expect(hostTasks([], undefined)).toEqual([])
  expect(hostTasks([SHELL_TASK, { id: 'a', type: 'subagent', status: 'running', description: 'search' }, { id: 'm', type: 'monitor', status: 'running', description: '' }, null], [{ schedule: '0 9 * * *' }, {}]))
    .toEqual(['bash deploy.sh', 'search', 'monitor', 'a scheduled wake-up (0 9 * * *)', 'a scheduled wake-up'])
})

// The host's list carries a status per task and only promises a string: a task it lists as
// finished wakes nothing. A status not known to be terminal, or none, still counts.
test('the host task list leaves out a completed, failed, killed or stopped task', () => {
  const settled = ['completed', 'failed', 'killed', 'stopped'].map(status => ({ ...SHELL_TASK, status, command: `bash ${status}.sh` }))
  expect(hostTasks(settled, [])).toEqual([])
  expect(hostTasks([...settled, { ...SHELL_TASK, status: 'pending' }, { id: 'a', type: 'subagent', description: 'search' }], []))
    .toEqual(['bash deploy.sh', 'search'])
})

// --- work the operator deferred: the ending « waiting: deferred — <n> items » ------------------

// The operator ruled G5 and G6 « later, when I am on mini-tech »: the session had nothing left
// to do, and the gate's only ending for open work was a question to him, which raised an alert
// for a question that did not exist. A ruling that defers work is recorded (dispatch-record.sh
// defer, goals … defer), and the ending that fits is its own machine line, never a question.
const DEFERRED_ROW = '{"id":5,"label":"the mini-tech row","state":"open","deferred":"2026-10-29: later"}\n'
const DEFERRED_GOALS = { exitCode: 1, stdout: goalsAnswer({ open: [], deferred: ['G5', 'G6'], unplanned: [], table: '| G5 | deferred |' }) }

test('open rows that carry a ruling are the deferred ones, still open', () => {
  const texts = [DEFERRED_ROW + '{"id":6,"label":"live","state":"open"}\n{"id":7,"label":"old","state":"closed","deferred":"x"}\n']
  expect(openRows(texts)).toEqual(['5 (the mini-tech row)', '6 (live)'])
  expect(deferredRows(texts)).toEqual(['5 (the mini-tech row)'])
})

test('a deferred ending passes when every open row and goal is deferred, and nothing else is left', () => {
  const left = { deferred: ['5 (the mini-tech row)'], deferredRows: ['5 (the mini-tech row)'], goalsOpen: [], goalsDeferred: ['G5', 'G6'], ending: 'deferred' as const }
  expect(checkWakeDone(left)).toBeNull()
})

test('a deferred ending is refused while an open row or goal is not deferred, naming it', () => {
  const left = { deferred: ['5 (a)', '6 (live)'], deferredRows: ['5 (a)'], goalsOpen: ['G4'], goalsDeferred: ['G5'], ending: 'deferred' as const }
  const held = checkWakeDone(left)!
  expect(held.reason).toContain('row 6 (live) is open')
  expect(held.reason).not.toContain('row 5 (a)')
  expect(held.reason).toContain('Not done against the spec: G4 open')
  expect(held.reason).toContain('record his ruling with dispatch-record.sh defer')
  expect(held.reason).toContain('goals <record> defer <G>')
  expect(held.reason).toContain('declare a deferred wait')
})

test('a deferred ending with nothing deferred is refused: the done line fits', () => {
  const held = checkWakeDone({ deferred: [], ending: 'deferred' })!
  expect(held.reason).toContain('Nothing is deferred')
  expect(held.reason).toContain('declare done')
})

test('a done ending is refused on deferred work, which names the deferred line', () => {
  const held = checkWakeDone({ deferred: ['5 (a)'], deferredRows: ['5 (a)'], goalsDeferred: ['G5'] })!
  expect(held.reason).toBe('Not done: row 5 (a), G5 deferred by the operator, still open. Declare a deferred wait, not done.')
  // An open row that is not deferred keeps its own reason beside it.
  const both = checkWakeDone({ deferred: ['5 (a)', '6 (b)'], deferredRows: ['5 (a)'] })!
  expect(both.reason).toContain('row 6 (b) is open')
  expect(both.reason).toContain('row 5 (a) deferred by the operator')
})

test('a faulty goals file refuses the deferred ending too', () => {
  const held = checkWakeDone({ deferred: [], goalsDeferred: ['G5'], goalsFaults: ['G5 deferred without the operator\'s words'], ending: 'deferred' })!
  expect(held.reason).toBe("goals.md is not a record of the spec: G5 deferred without the operator's words.")
})

test('the goals reading carries the goals the operator deferred', () => {
  expect(parseGoalsCheck('/r/goals.md', DEFERRED_GOALS.stdout)?.deferred).toEqual(['G5', 'G6'])
  expect(parseGoalsCheck('/r/goals.md', goalsAnswer())?.deferred).toEqual([])
})

// The ids after « waiting: deferred — » are compared with the deferred items: a line that names
// nothing of what is put off, or not all of it, is no record of what the session ended on.
test('a deferred ending passes only when its ids name every deferred item, rows by number, goals as G<n>', () => {
  const left = { deferred: ['5 (a)'], deferredRows: ['5 (a)'], goalsDeferred: ['G5', 'G6'], ending: 'deferred' as const }
  expect(checkWakeDone({ ...left, ids: '5, G5, G6' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: '5 G5 G6' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: 'row 5, g5, G6' })).toBeNull()
  const none = checkWakeDone({ ...left, ids: 'nothing' })!
  expect(none.case).toBe('not-done')
  expect(none.reason).toContain('missing row 5, G5, G6')
  expect(none.reason).toContain('unknown nothing')
  const part = checkWakeDone({ ...left, ids: '5, G5, G9' })!
  expect(part.reason).toContain('missing G6')
  expect(part.reason).not.toContain('missing row 5')
  expect(part.reason).toContain('unknown G9')
})

// The short form: the count of deferred rows, and of deferred goals when there are any.
test('the short deferred line passes when its counts are the records\' deferred rows and goals', () => {
  const left = { deferred: ['5 (a)', '7 (b)'], deferredRows: ['5 (a)', '7 (b)'], goalsDeferred: ['G5', 'G6', 'G8'], ending: 'deferred' as const }
  expect(checkWakeDone({ ...left, ids: '2 rows G3' })).toBeNull()
  expect(checkWakeDone({ ...left, goalsDeferred: [], ids: '2 rows' })).toBeNull()
  expect(checkWakeDone({ ...left, deferred: ['5 (a)'], deferredRows: ['5 (a)'], goalsDeferred: [], ids: '1 row' })).toBeNull()
})

test('the short deferred line with a wrong count is refused, the message giving the right line', () => {
  const left = { deferred: ['5 (a)', '7 (b)'], deferredRows: ['5 (a)', '7 (b)'], goalsDeferred: ['G5', 'G6'], ending: 'deferred' as const }
  const wrongRows = checkWakeDone({ ...left, ids: '3 rows G2' })!
  expect(wrongRows.case).toBe('not-done')
  expect(wrongRows.reason).toContain('the right count is 4 items.')
  expect(checkWakeDone({ ...left, ids: '2 rows' })!.reason).toContain('the right count is 4 items.')
  expect(checkWakeDone({ ...left, ids: '5, 7, G5, G6' })).toBeNull()
})

// The taught form: one count of the deferred items, rows and goals together.
test('the items line passes when its count is the deferred rows and goals together', () => {
  const left = { deferred: ['5 (a)', '7 (b)'], deferredRows: ['5 (a)', '7 (b)'], goalsDeferred: ['G5', 'G6'], ending: 'deferred' as const }
  expect(checkWakeDone({ ...left, ids: '4 items' })).toBeNull()
  expect(checkWakeDone({ ...left, deferred: ['5 (a)'], deferredRows: ['5 (a)'], goalsDeferred: ['G5'], ids: '2 items' })).toBeNull()
})

test('the items line with a wrong count is refused, the message giving the total', () => {
  const left = { deferred: ['5 (a)', '7 (b)'], deferredRows: ['5 (a)', '7 (b)'], goalsDeferred: ['G5', 'G6'], ending: 'deferred' as const }
  const wrong = checkWakeDone({ ...left, ids: '2 items' })!
  expect(wrong.case).toBe('not-done')
  expect(wrong.reason).toContain('A deferred wait must give the number of deferred rows and goals together')
  expect(wrong.reason).toContain('the right count is 4 items.')
  expect(checkWakeDone({ ...left, ids: '2 rows G2' })).toBeNull()
})

// Every window of a tmux server inherits the server's ITERM_SESSION_ID, so the owner of a
// chain entry cannot be read from it there: the pane names the session.
const TMUX_ENV = { ITERM_SESSION_ID: 'w0t0:2:17', TMUX: '/private/tmp/tmux-501/orch,4242,0' }
const TMUX_OWNED = '{"tab_id":"tmux:/private/tmp/tmux-501/orch:@1","tty":"/dev/ttys002","owner":"tmux:/private/tmp/tmux-501/orch:%3"}\n'

test('an entry owned by a tmux pane is counted for that pane only, not for a sibling sharing the server\'s ITERM_SESSION_ID', async () => {
  const { handlers } = mounted()
  // Counted, the agent's session is read on its tty; not counted, its tty is never read.
  const status = 'ps -t ttys002 -o pid='
  const own = fakeDollar({ listing: BUSY_ROW, chain: TMUX_OWNED, env: { ...TMUX_ENV, TMUX_PANE: '%3' } })
  const mine = stopEvent({})
  expect((await stop(handlers['classic.Stop'], own.dollar, mine)).answer).toBe(mine)
  expect(own.ran).toContain(status)
  const sibling = fakeDollar({ listing: BUSY_ROW, chain: TMUX_OWNED, env: { ...TMUX_ENV, TMUX_PANE: '%4' } })
  const theirs = stopEvent({})
  expect((await stop(handlers['classic.Stop'], sibling.dollar, theirs)).answer).toBe(theirs)
  expect(sibling.ran).not.toContain(status)
})

// --- a dispatch record belongs to one orchestration ------------------------------------------

// A record was read by every session that had touched it, and its open rows and goals.md were
// the session's to answer for whoever opened them. The owner file beside the record
// (`<record>.owner`, written by dispatch-record.sh) names the orchestration; the gate reads a
// record that is its session's own, or has no owner yet, and no other.
test('an orchestration is its name without the reference, in the house shape', () => {
  expect(orchestrationOf('Orch: Shipping')).toBe('Orch: Shipping')
  expect(orchestrationOf('Orch: Shipping [a1b2c3]')).toBe('Orch: Shipping')
  expect(orchestrationOf('Orch: belt')).toBe('Orch: belt')
  expect(orchestrationOf('  Orch:  belt  ')).toBe('Orch: belt')
  expect(orchestrationOf('Agent: belt')).toBeNull()
  expect(orchestrationOf(null)).toBeNull()
})

test('an orchestration reads the former « Orch : x » the current way, and only a name core reads as one', () => {
  expect(orchestrationOf('Orch : belt [a1b2c3]')).toBe('Orch: belt')
  expect(orchestrationOf('Orch:belt')).toBe('Orch: belt')
  expect(orchestrationOf('Orch: ' + 'a'.repeat(25))).toBe('Orch: ' + 'a'.repeat(25))
  expect(orchestrationOf('Orch: ' + 'a'.repeat(26))).toBeNull()
  expect(ownerOf('Orch : other\n')).toBe('Orch: other')
})

test('an owner file names its owner on its first line, and a blank file names nobody', () => {
  expect(ownerOf('Orch: other\n')).toBe('Orch: other')
  expect(ownerOf('Orch: other [a1b2c3]\nignored\n')).toBe('Orch: other')
  expect(ownerOf('\n  \n')).toBeNull()
  expect(ownerOf('')).toBeNull()
})

test('an owner line that is no orchestration name is the owner as written', () => {
  expect(ownerOf('o-1234\n')).toBe('o-1234')
})

test('a record is the session\'s own when it has no owner or the owner is the session\'s orchestration', () => {
  expect(isOwnRecord(null, 'Orch: belt')).toBe(true)
  expect(isOwnRecord('Orch: belt', 'Orch: belt')).toBe(true)
  expect(isOwnRecord('Orch: other', 'Orch: belt')).toBe(false)
  expect(isOwnRecord('Orch: belt', null)).toBe(false)
  expect(isOwnRecord(null, null)).toBe(true)
})

test('the records that hold an open row not deferred are the ones the refusal names', () => {
  const live = '{"id":1,"label":"a","state":"open"}\n'
  const putOff = '{"id":2,"label":"b","state":"open","deferred":"2026-11-03: later"}\n'
  const closed = '{"id":3,"label":"c","state":"closed"}\n'
  expect(recordsWithOpenRows(['/r/a.jsonl', '/r/b.jsonl', '/r/c.jsonl'], [live, putOff, closed])).toEqual(['/r/a.jsonl'])
})

test('the refusals name the record or the goals file they read, when they are given', () => {
  const rows = checkWakeDone({ deferred: ['5 (a)'], rowRecords: ['/r/dispatch.jsonl'] })!
  expect(rows.reason).toContain('Not done: row 5 (a) is open in /r/dispatch.jsonl. Dispatch it')
  const many = checkWakeDone({ deferred: ['5 (a)', '6 (b)'], rowRecords: ['/r/x.jsonl', '/s/y.jsonl'] })!
  expect(many.reason).toContain('Not done: rows 5 (a), 6 (b) are open in /r/x.jsonl, /s/y.jsonl. Dispatch them')
  const goals = checkWakeDone({ deferred: [], goalsOpen: ['G3'], goalsRecords: ['/r/goals.md'] })!
  expect(goals.reason).toContain('Not done against the spec: G3 open in /r/goals.md. Dispatch the work')
})

// The turn end reads the ledger of its orchestration's records alone: a record another owns arms no tick.
test('the ledger the turn end reads is its orchestration\'s own records alone', async () => {
  const { handlers } = mounted()
  const foreign = prWorld([9], 0, { recordOwner: 'Orch: other' })
  await stop(handlers['classic.Stop'], foreign.dollar, stopEvent({}))
  expect(foreign.timers).toEqual([])
  const own = prWorld([9], 0, { recordOwner: 'Orch: belt [a1b2c3]' })
  await stop(handlers['classic.Stop'], own.dollar, stopEvent({}))
  expect(own.timers.map(t => t.ms)).toEqual([0])
})

// --- the declared wait (hooks/wait.ts) ---------------------------------------------------------

// The declarations each wait mounting holds: the gate chained after it reads the same ones.
type Waits = {
  'session.start': Hook<World, Events['session.start']>
  'turn.start': Hook<World, Events['turn.start']>
  'tool.call': Hook<World, Events['tool.call']>
  'turn.complete': Hook<World, Events['turn.complete']>
}
// A property of a registered tool's input schema.
const propertyOf = (spec: ToolSpec | undefined, name: string) => fieldsOf(fieldsOf(spec?.inputSchema?.['properties'])?.[name])
const WAITS = new WeakMap<Waits, Declarations>()
function waitMounted(): Waits {
  const declarations = new Declarations()
  const hooks = capture<World>(on => registerWait(on, declarations))
  const handlers: Waits = {
    'session.start': hookOf(hooks, 'session.start', {}).handler,
    'turn.start': hookOf(hooks, 'turn.start', {}).handler,
    'tool.call': hookOf(hooks, 'tool.call', { tool: `mcp__orchestrator__${WAIT_TOOL}` }).handler,
    'turn.complete': hookOf(hooks, 'turn.complete', {}).handler,
  }
  WAITS.set(handlers, declarations)
  return handlers
}

// The stop as the gate reads it: the declarations of the wait module beside it, read directly.
async function chainedStop(wait: Waits, dollar: World, e: StopEvent) {
  const gate = mounted(WAITS.get(wait)).handlers['classic.Stop']
  return observing(dollar, async (seen, pass) => gate(seen, e, pass))
}

// A declaration through the tool, and its answer as it came.
const declare = async (wait: Waits, dollar: World, input: object) =>
  fieldsIn(await wait['tool.call'](dollar, { tool: `mcp__orchestrator__${WAIT_TOOL}`, ...input }, through))
const turnStarts = (wait: Waits, dollar: World) => wait['turn.start'](dollar, {}, through)
const NOTHING_RUNS = { background_tasks: [], session_crons: [] }

test('a declaration is validated: a known kind, and what it blocks where the kind needs it', () => {
  expect(parseDeclaration({ kind: 'operator', blocks: '  G3:\n the scope ' }, [{ id: 'q-1', blocks: 'x' }])).toEqual({ wait: { kind: 'operator', blocks: 'G3: the scope', asked: ['q-1'] } })
  expect(parseDeclaration({ kind: 'deferred', blocks: '2 items' })).toEqual({ wait: { kind: 'deferred', blocks: '2 items' } })
  expect(parseDeclaration({ kind: 'done', blocks: 'whatever' })).toEqual({ wait: { kind: 'done', blocks: '' } })
  expect(parseDeclaration({ kind: 'stopped', blocks: '« tu arrêtes » 10:44' })).toEqual({ wait: { kind: 'stopped', blocks: '« tu arrêtes » 10:44' } })
  expect(parseDeclaration({ kind: 'stopped' })).toEqual({ error: 'a stopped wait names in blocks his order to stop, in his words, with its time' })
  expect(waitLine({ kind: 'stopped', blocks: '« tu arrêtes » 10:44' })).toBe('waiting: stopped on his order — « tu arrêtes » 10:44')
  expect(parseDeclaration({ kind: 'operator', blocks: 'G1', urgent: true }, [{ id: 'q-1', blocks: 'x' }])).toEqual({ wait: { kind: 'operator', blocks: 'G1', urgent: true, asked: ['q-1'] } })
  expect(parseDeclaration({ kind: 'operator', blocks: 'G1', urgent: false }, [{ id: 'q-1', blocks: 'x' }])).toEqual({ wait: { kind: 'operator', blocks: 'G1', asked: ['q-1'] } })
  for (const bad of [{}, { kind: 'later' }, { kind: 'operator' }, { kind: 'deferred', blocks: ' ' }, { kind: 'deferred', blocks: 3 }, { kind: 'deferred', blocks: 'x'.repeat(301) }, { kind: 'done', urgent: true }, { kind: 'operator', blocks: 'G1', urgent: 'yes' }]) {
    expect('error' in parseDeclaration(bad)).toBe(true)
  }
})

test('an operator wait carries no consent subject: consent rests on his quoted, dated words', () => {
  const asked = [{ id: 'q-1', blocks: 'x' }]
  expect(parseDeclaration({ kind: 'operator', blocks: 'G1', consent_kind: 'e2e-waiver', consent_repo: 'acme/thing', consent_pr: 12 }, asked)).toEqual({ wait: { kind: 'operator', blocks: 'G1', asked: ['q-1'] } })
})

test('the declare_wait tool is registered at every start, and refused to a subagent and on a bad input', async () => {
  const wait = waitMounted()
  const tools: ToolSpec[] = []
  const { dollar } = fakeDollar({})
  dollar.tool = { ...dollar.tool, register: async spec => { tools.push(spec) } }
  await wait['session.start'](dollar, { cwd: '/tmp/h/work/repo' }, through)
  expect(tools.map(t => [t.name, t.isDeferred])).toEqual([[WAIT_TOOL, false]])
  expect(propertyOf(tools[0], 'consent_kind')).toBe(undefined)
  expect((await declare(wait, dollar, { kind: 'done', agentId: 'a-1' })).isError).toBe(true)
  expect((await declare(wait, dollar, { kind: 'soon' })).isError).toBe(true)
  // Neither is a declaration.
  expect(WAITS.get(wait)?.current()).toBeNull()
})


test('a declared done is refused on the open rows, and taken once none is', async () => {
  const wait = waitMounted()
  // The declaration itself refuses a done while a row is open (wait.ts holdsRecord): the row here opens after it.
  const none = fakeDollar({})
  expect((await declare(wait, none.dollar, { kind: 'done' })).isError).toBeUndefined()
  const open = fakeDollar({ records: ['{"id":"r-12","label":"the report row","state":"open"}\n'] })
  expect(String((await declare(waitMounted(), open.dollar, { kind: 'done' })).result)).toContain('row r-12 (the report row) is open')
})

test('a successor that registered no record is held to the open rows of the record its orchestration owns', async () => {
  // Orch: Blitz's successor of 2026-11-18 (session 160a0bed) declared done at 13:01Z with 5 rows open: its own
  // registry was empty, the record registered by its predecessors alone, and the declaration did not read it.
  const rows = '{"id":"r-12","label":"the report row","state":"open"}\n'
  const taken = fakeDollar({ predecessor: { path: '/tmp/h/rec/blitz.jsonl', text: rows, owner: 'Orch: belt' } })
  expect(String((await declare(waitMounted(), taken.dollar, { kind: 'done' })).result)).toContain('row r-12 (the report row) is open')
  // A record another orchestration owns is not this one's to answer for.
  const foreign = fakeDollar({ predecessor: { path: '/tmp/h/rec/blitz.jsonl', text: rows, owner: 'Orch: other' } })
  expect((await declare(waitMounted(), foreign.dollar, { kind: 'done' })).isError).toBeUndefined()
})

test('a declared deferred wait is refused when nothing is deferred, and passes on the right count', async () => {
  const wait = waitMounted()
  // The declaration itself refuses a deferred wait when nothing is deferred (wait.ts holdsRecord): the ruling here goes after it.
  const none = fakeDollar({})
  expect(String((await declare(waitMounted(), none.dollar, { kind: 'deferred', blocks: '1 items' })).result)).toContain('Nothing is deferred')
  const put = fakeDollar({ records: ['{"id":"r-12","label":"the report row","state":"open","deferred":"later, 2026-11-08"}\n'] })
  expect((await declare(wait, put.dollar, { kind: 'deferred', blocks: '1 items' })).isError).toBeUndefined()
})

test('a wait declared in an earlier turn is stale and never read', async () => {
  const wait = waitMounted()
  const { dollar } = fakeDollar({})
  await declare(wait, dollar, { kind: 'done' })
  expect(WAITS.get(wait)?.current()).toEqual({ kind: 'done', blocks: '' })
  await turnStarts(wait, dollar)
  expect(WAITS.get(wait)?.current()).toBeNull()
  // A subagent's turn starting is not the session's: the declaration stands.
  await declare(wait, dollar, { kind: 'done' })
  await wait['turn.start'](dollar, { agentId: 'a-1' }, through)
  expect(WAITS.get(wait)?.current()).toEqual({ kind: 'done', blocks: '' })
})

test('the turn\'s end passes the answer on unchanged: its readers read the declaration itself', async () => {
  const wait = waitMounted()
  const { dollar } = fakeDollar({ round: { 'q-a1b2c3-1.json': ASKED_HERE }, records: [
    '{"id":"r-1","label":"one","state":"open","deferred":"later, 2026-11-08"}\n{"id":"r-2","label":"two","state":"open","deferred":"later, 2026-11-08"}\n',
  ] })
  expect((await declare(wait, dollar, { kind: 'deferred', blocks: '2 items' })).isError).toBeUndefined()
  let seen = ''
  const shown = await wait['turn.complete'](dollar, { reason: 'answer', answer: 'Watching.' }, async x => { seen = String(x.answer); return { text: x.answer } })
  expect(seen).toBe('Watching.')
  expect(shown).toEqual({ text: 'Watching.' })
})

// --- an agent's message to its orchestrator -------------------------------------------------

// Auto mode refuses a call whose input a hook changed after it judged it (« gave no verdict »), so
// no hook rewrites a SendMessage: the message goes as written, whatever its length or sender.
test("no hook is mounted on SendMessage: an agent's long message to its orchestrator goes as written", () => {
  const hooks = capture<World>(on => registerGuards(on, new Declarations()))
  expect(hooksOn(hooks, 'tool.call').filter(h => h.matcher?.['tool'] === 'SendMessage')).toEqual([])
})

// --- an operator wait waits on the questions asked with `ask` (hooks/wait.ts, hooks/guards.ts) ------------

test('an operator wait waits on the questions asked with ask: their blocks unless it names its own, none asked refused', () => {
  const asked = [{ id: 'q-1', blocks: 'the mode' }, { id: 'q-2', blocks: 'acme/app#1' }]
  expect(parseDeclaration({ kind: 'operator' }, asked)).toEqual({ wait: { kind: 'operator', blocks: 'the mode; acme/app#1', asked: ['q-1', 'q-2'] } })
  expect(parseDeclaration({ kind: 'operator', blocks: 'G1', urgent: true }, asked)).toEqual({ wait: { kind: 'operator', blocks: 'G1', urgent: true, asked: ['q-1', 'q-2'] } })
  expect(parseDeclaration({ kind: 'operator', blocks: 'G1', question: ASKED }, asked)).toEqual({ wait: { kind: 'operator', blocks: 'G1', asked: ['q-1', 'q-2'] } })
  const none = parseDeclaration({ kind: 'operator', blocks: 'G1' }, [])
  expect('error' in none && none.error).toBe(ASK_FIRST)
  expect('error' in parseDeclaration({ kind: 'tool' }, asked)).toBe(true)
})

test('a turn that asked with ask and declared its wait without question passes the stop, first stop and re-fired alike', async () => {
  const wait = waitMounted()
  const fx = fakeDollar({ round: { 'q-a1b2c3-1.json': ASKED_HERE } })
  const declared = await declare(wait, fx.dollar, { kind: 'operator' })
  expect(declared).toEqual({ result: 'Wait declared: waiting: operator — blocks: the mode. End the turn now.' })
  const first = await chainedStop(wait, fx.dollar, stopEvent({ last_assistant_message: 'J\'attends votre choix.', ...NOTHING_RUNS }))
  expect(first.answer).toBe(first.passed)
  expect(first.observed).toBeUndefined()
  const refired = await chainedStop(wait, fx.dollar, stopEvent({ last_assistant_message: 'J\'attends toujours.', stop_hook_active: true, ...NOTHING_RUNS }))
  expect(refired.answer).toBe(refired.passed)
  expect(refired.observed).toBeUndefined()
  expect(fx.written.some(l => l.includes('an operator wait with no question'))).toBe(false)
  // With no question asked here, the same call is refused, as before.
  const bare = fakeDollar({})
  expect((await declare(waitMounted(), bare.dollar, { kind: 'operator', blocks: 'the mode' })).isError).toBe(true)
})

// A stop re-fired after another gate held it: this gate, which only observes, steps aside before
// reading anything, an operator wait with no question included; nothing is sent, nothing journalled.
const UNASKED = 'the report\n\nwaiting: operator — blocks: the mode'

test('a re-fired stop whose operator wait holds no question passes untouched, nothing read, nothing sent', async () => {
  const { handlers } = mounted(new Declarations())
  const fx = fakeDollar({})
  const sent: string[] = []
  fx.dollar.session.send = async ({ text }: { to: unknown; text: string }) => { sent.push(text); return { isDelivered: true } }
  await stop(handlers['classic.Stop'], fx.dollar, stopEvent({ last_assistant_message: UNASKED }))
  const ran = fx.ran.length
  for (let i = 0; i < 3; i++) {
    const refired = await stop(handlers['classic.Stop'], fx.dollar, stopEvent({ last_assistant_message: UNASKED, stop_hook_active: true }))
    expect(refired.answer).toBe(refired.passed)
    expect(refired.observed).toBeUndefined()
  }
  expect(fx.ran.length).toBe(ran)
  expect(sent).toEqual([])
})

test('a re-fired stop the gate used to step aside from still does when nothing asks the operator, or the session is no orchestrator', async () => {
  const { handlers } = mounted()
  const fx = fakeDollar({})
  const quiet = await stop(handlers['classic.Stop'], fx.dollar, stopEvent({ last_assistant_message: 'stopped.', stop_hook_active: true }))
  expect(quiet.answer).toBe(quiet.passed)
  expect(quiet.observed).toBeUndefined()
  const asked = await stop(handlers['classic.Stop'], fx.dollar, stopEvent({ last_assistant_message: `${ASKED}\nwaiting: operator — blocks: the mode`, stop_hook_active: true }))
  expect(asked.answer).toBe(asked.passed)
  expect(asked.observed).toBeUndefined()
  const coord = fakeDollar({ launchName: 'Coord: machine' })
  const relay = await stop(handlers['classic.Stop'], coord.dollar, stopEvent({ last_assistant_message: UNASKED, stop_hook_active: true }))
  expect(relay.answer).toBe(relay.passed)
  expect(relay.observed).toBeUndefined()
})

// --- the to-do list beside the record (todo.ts) -------------------------------------------------

const todoLine = (id: number, change: Record<string, unknown> = {}) => JSON.stringify({
  v: 1, id, opened: '2026-11-14T15:00:00Z', label: `item ${id}`, state: 'open', verdict: '', words: `his words ${id}`, said_at: '2026-11-14T14:58:00Z', from: 'Coord: general', ...change,
}) + '\n'

test('a done ending is refused while a to-do is open, a deferred one while one he did not put off is, each named', () => {
  const held = checkWakeDone({ deferred: [], todos: ['3 (item 3)'] })!
  expect(held.case).toBe('not-done')
  expect(held.reason).toContain('to-do 3 (item 3) is open')
  expect(held.reason).toContain('todo done')
  const later = checkWakeDone({ deferred: [], todos: ['3 (item 3)'], ending: 'deferred' })!
  expect(later.reason).toContain('to-do 3 (item 3) is open')
  expect(checkWakeDone({ deferred: [] })).toBeNull()
})

test('a to-do he put off is deferred work: a done ending names the deferred line, the deferred ending counts it', () => {
  const left = { deferred: ['5 (a)'], deferredRows: ['5 (a)'], todosDeferred: ['3 (item 3)'] }
  expect(checkWakeDone(left)!.reason).toContain('to-do 3 (item 3)')
  expect(checkWakeDone(left)!.reason).toContain('deferred by the operator')
  expect(checkWakeDone({ ...left, ending: 'deferred', ids: '2 items' })).toBeNull()
  expect(checkWakeDone({ ...left, ending: 'deferred', ids: '5, T3' })).toBeNull()
  expect(checkWakeDone({ ...left, ending: 'deferred', ids: '1 items' })!.reason).toContain('the right count is 2 items')
  expect(checkWakeDone({ ...left, ending: 'deferred', ids: '5' })!.reason).toContain('missing to-do 3')
  expect(checkWakeDone({ ...left, deferred: [], deferredRows: [], ending: 'deferred', ids: '1 items' })).toBeNull()
})

test('the ids of a deferred ending accept the to-do form its refusal prints (to-do 3, todo 3, to-dos 3)', () => {
  const left = { deferred: ['5 (a)'], deferredRows: ['5 (a)'], todosDeferred: ['3 (item 3)'], ending: 'deferred' as const }
  expect(checkWakeDone({ ...left, ids: '5, to-do 3' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: 'row 5, to-do 3' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: '5, todo 3' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: '5, to-dos 3' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: '5, T3' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: '5' })!.reason).toContain('missing to-do 3')
  expect(checkWakeDone({ ...left, ids: '5, to-do 9' })!.reason).toContain('unknown to-do 9')
  expect(checkWakeDone({ ...left, ids: 'to-do 3, row 5' })).toBeNull()
  expect(checkWakeDone({ ...left, ids: 'to-do 3, 5' })!.reason).toContain('unknown to-do 5')
})

test('a coordinator\'s stop is never held by its list: only its end command is', async () => {
  const { handlers } = mounted()
  const coord = fakeDollar({ launchName: 'Coord: machine', todos: todoLine(1) })
  const passed = await stop(handlers['classic.Stop'], coord.dollar, stopEvent({ last_assistant_message: 'Nothing more.' }))
  expect(passed.answer).toBe(passed.passed)
  expect(passed.observed).toBeUndefined()
})

// --- the waits the module reads itself: no declaration for them ------------------------------

// His ruling of 2026-11-14 (« on n'est plus obligé de déclarer l'attente d'un outil »): a command,
// a monitor, a subagent or an awaited agent of the session is read by the gate, so `declare_wait`
// is for a question to the operator or the ending alone.
test('declare_wait takes no tool wait: what the module reads in flight passes with nothing declared', async () => {
  expect(parseDeclaration({ kind: 'tool', blocks: 'the deploy run' })).toEqual({ error: 'kind is one of operator, done, deferred, stopped' })
  const wait = waitMounted()
  const tools: ToolSpec[] = []
  const fx = fakeDollar({})
  fx.dollar.tool = { ...fx.dollar.tool, register: async spec => { tools.push(spec) } }
  await wait['session.start'](fx.dollar, { cwd: '/tmp/h/work/repo' }, through)
  expect(propertyOf(tools[0], 'kind')?.['enum']).toEqual(['operator', 'done', 'deferred', 'stopped'])
  expect(tools[0]?.description).not.toContain('`tool`')
  const SUBAGENT = { id: 'a', type: 'subagent', status: 'running', description: 'search' }
  const MONITOR = { id: 'm', type: 'monitor', status: 'running', description: 'the deploy log' }
  for (const task of [SHELL_TASK, SUBAGENT, MONITOR]) {
    const out = await chainedStop(wait, fx.dollar, stopEvent({ last_assistant_message: 'Deploy started.', background_tasks: [task], session_crons: [] }))
    expect(out.answer).toBe(out.passed)
  expect(out.observed).toBeUndefined()
  }
  expect(fx.written.some(l => l.includes('| stop gate: warn') || l.includes('| stop gate: check1'))).toBe(false)
})

// --- his hold on a succession -----------------------------------------------------------------

test('the successor of a held succession ends its turn unrefused, nothing running and no wait declared', async () => {
  const { dollar } = fakeDollar({ launchName: 'Orch: belt' })
  const dir = '/succession'
  const files: Record<string, string> = {
    'Orch: belt.hold.json': JSON.stringify({ v: 1, words: 'hold it', at: 'T' }),
    'Orch: belt.flight.json': JSON.stringify({ v: 1, name: 'Orch: belt', from: '/dev/ttys001', to: '/dev/ttys009', session: 's-predecessor', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }),
  }
  const { read, list } = dollar.fs
  const held: World = {
    ...dollar,
    fs: {
      ...dollar.fs,
      read: async (path: string) => (path.includes(`${dir}/`) ? files[path.slice(path.lastIndexOf('/') + 1)]! : read(path)),
      list: async (path: string) => (path.endsWith(dir) ? Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) : list(path)),
    },
  }
  expect((await endTurn(mounted().handlers, held)).block).toBeUndefined()
})

// A tick armed by a stop made before his hold outlives it: the later stops return early and cancel nothing.
test('a tick armed before his hold neither wakes the held successor nor acts; its predecessor\'s tick goes on', async () => {
  const dir = '/succession'
  for (const [session, rests] of [['s-predecessor', true], ['a1b2c3', false]] as const) {
    const { handlers } = mounted()
    const w = prWorld([])
    // Empty until his hold: the stop below arms the tick as any other.
    const files: Record<string, string> = {}
    const { read, list } = w.dollar.fs
    const held: World = {
      ...w.dollar,
      fs: {
        ...w.dollar.fs,
        read: async (path: string) => (path.includes(`${dir}/`) ? files[path.slice(path.lastIndexOf('/') + 1)]! : read(path)),
        list: async (path: string) => (path.endsWith(dir) ? Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) : list(path)),
      },
    }
    await stop(handlers['classic.Stop'], held, stopEvent({}))
    expect(w.timers.map(t => t.ms)).toEqual([0])
    files['Orch: belt.hold.json'] = JSON.stringify({ v: 1, words: 'hold it', at: 'T' })
    files['Orch: belt.flight.json'] = JSON.stringify({ v: 1, name: 'Orch: belt', from: '/dev/ttys001', to: '/dev/ttys009', session, fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false })
    await w.timers.shift()!.fire()
    expect(w.submitted).toEqual(rests ? [] : ['[module] acme/app#9 merged.'])
    // Resting, it archives no line, and arms nothing: its next turn end does once the hold is lifted.
    expect(Object.keys(w.wrote).some(path => path.endsWith('.archive.jsonl'))).toBe(!rests)
    expect(w.timers).toEqual([])
  }
})

// `dollar` with these files as the succession directory; `unreadable` names those whose read fails.
function successionDir(dollar: World, files: Record<string, string>, unreadable: readonly string[] = []): World {
  const dir = '/succession'
  const { read, list } = dollar.fs
  const named = (path: string) => path.slice(path.lastIndexOf('/') + 1)
  return {
    ...dollar,
    fs: {
      ...dollar.fs,
      read: async (path: string) => {
        if (!path.includes(`${dir}/`)) return read(path)
        if (unreadable.includes(named(path))) throw new Error('EACCES: permission denied')
        const text = files[named(path)]
        if (text === undefined) throw new Error(`ENOENT: ${path}`)
        return text
      },
      list: async (path: string) => (path.endsWith(dir) ? Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) : list(path)),
    },
  }
}
const SUCCESSOR_FLIGHT = { v: 1, name: 'Orch: belt', from: '/dev/ttys001', to: '/dev/ttys009', session: 's-predecessor', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }
const CANCELLED = { v: 1, words: 'hold it', at: 'T' }

test('a successor his hold cancelled rests after the release too, until its flight lands', async () => {
  for (const [landed, rests] of [[false, true], [true, false]] as const) {
    const { dollar } = fakeDollar({ launchName: 'Orch: belt' })
    const released = successionDir(dollar, { 'Orch: belt.flight.json': JSON.stringify({ ...SUCCESSOR_FLIGHT, cancelled: CANCELLED, landed }) })
    expect((await endTurn(mounted().handlers, released)).block === undefined).toBe(rests)
  }
})

test('a hold listed but unreadable still rests the successor', async () => {
  const { dollar } = fakeDollar({ launchName: 'Orch: belt' })
  const files = { 'Orch: belt.hold.json': JSON.stringify(CANCELLED), 'Orch: belt.flight.json': JSON.stringify(SUCCESSOR_FLIGHT) }
  expect((await endTurn(mounted().handlers, successionDir(dollar, files, ['Orch: belt.hold.json']))).block).toBeUndefined()
})

test('past the gate under his hold, an orchestrator is told not to succeed', () => {
  const tripped = { tripped: true, words: '315k/300k' }
  expect(gateAnnouncement(tripped, 'orchestrator')).toContain('/orchestrator:succeed')
  const held = gateAnnouncement(tripped, 'orchestrator', '', [], { v: 1, words: 'hold it', at: 'T' })
  expect(held).not.toContain('/orchestrator:succeed')
  expect(held).toContain('hold it')
})

test('right after a predecessor records his hold, it holds its work again; a hold command that failed changes nothing', async () => {
  const dir = '/succession'
  const files: Record<string, string> = {
    'Orch: belt.hold.json': JSON.stringify({ v: 1, words: 'hold it', at: 'T' }),
    'Orch: belt.flight.json': JSON.stringify({ v: 1, name: 'Orch: belt', from: '/dev/ttys001', to: '/dev/ttys009', session: 'a1b2c3', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }),
  }
  for (const [outcome, kept] of [[{ result: 'refused', isError: true }, true], [{ result: 'held' }, false]] as const) {
    const { dollar } = fakeDollar({ launchName: 'Orch: belt' })
    const { read, list } = dollar.fs
    const held: World = {
      ...dollar,
      fs: {
        ...dollar.fs,
        read: async (path: string) => (path.includes(`${dir}/`) ? files[path.slice(path.lastIndexOf('/') + 1)]! : read(path)),
        list: async (path: string) => (path.endsWith(dir) ? Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) : list(path)),
      },
    }
    const declarations = new Declarations()
    declarations.handOver('a1b2c3')
    await mounted(declarations).handlers['tool.call'](held, { tool: 'Bash', command: 'bash /p/scripts/succession.sh hold "hold it"' }, async () => outcome)
    expect(declarations.handedOver('a1b2c3')).toBe(kept)
  }
})


// An orchestrator at rest since `restMs`, its record holding pull request 9 and the `rows` given; the forge no longer lists
// 9 open (merged), or lists it open (`open`) with nobody on it.
function restedWorld(restMs: number, rows = '', open = false) {
  return prWorld(open ? [9] : [], 0, {
    records: [`${OPEN_PR_LINE('Agent: nine')}${rows}`],
    sessions: { a1b2c3: JSON.stringify({ role: 'orchestrator', name: 'Orch: belt', repo: 'acme/app', pid: '501', context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() }) },
    files: { [`${HOME}/.claude/sessions/501.json`]: JSON.stringify({ pid: 501, sessionId: 'a1b2c3', status: 'idle', statusUpdatedAt: Date.now() - restMs }) },
  })
}
const tickOnce = async (handlers: Guards, w: ReturnType<typeof restedWorld>) => {
  await stop(handlers['classic.Stop'], w.dollar, stopEvent({}))
  await w.timers.shift()!.fire()
}
const MERGED_9 = '[module] acme/app#9 merged.'
const HOUR = 60 * 60_000
const nineRow = (state: string) => `${JSON.stringify({ id: 4, state, label: 'L', agent: 'Agent: nine' })}\n`

test('a merge no open row holds is not woken for in a session at rest over an hour: it stands beside the next prompt, once', async () => {
  const { handlers } = mounted()
  const w = restedWorld(2 * HOUR, nineRow('closed'))
  await tickOnce(handlers, w)
  expect(w.submitted).toEqual([])
  const next = async () => (await handlers['prompt.submit'](w.dollar, { text: 'go', origin: { kind: 'peer' } } as never, async e => e)) as { context?: readonly string[] }
  expect((await next()).context).toContain(MERGED_9)
  expect((await next()).context ?? []).not.toContain(MERGED_9)
})

test('the same merge wakes at once when an open row holds the pull request by its agent alone, or the session rested under an hour', async () => {
  for (const [rest, rows] of [[2 * HOUR, nineRow('open')], [10 * 60_000, '']] as const) {
    const { handlers } = mounted()
    const w = restedWorld(rest, rows)
    await tickOnce(handlers, w)
    expect(w.submitted).toEqual([MERGED_9])
  }
})

test('a pull request the session opened itself, no row naming it, wakes it at rest over an hour', async () => {
  const { handlers } = mounted()
  const w = prWorld([], 0, {
    records: [OPEN_PR_LINE('Orch: belt')],
    sessions: { a1b2c3: JSON.stringify({ role: 'orchestrator', name: 'Orch: belt', repo: 'acme/app', pid: '501', context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() }) },
    files: { [`${HOME}/.claude/sessions/501.json`]: JSON.stringify({ pid: 501, sessionId: 'a1b2c3', status: 'idle', statusUpdatedAt: Date.now() - 2 * HOUR }) },
  })
  await tickOnce(handlers, w)
  expect(w.submitted).toEqual([MERGED_9])
})

test('a line that asks for an act wakes a session at rest over an hour, with the lines kept before it', async () => {
  const { handlers } = mounted()
  const w = restedWorld(2 * HOUR, '', true)
  const news = `${STATE}/store/news/sessions/a1b2c3`
  w.wrote[news] = '[module] acme/lib#2 merged.'
  await tickOnce(handlers, w)
  expect(w.submitted).toEqual(['[module] acme/lib#2 merged.\n[module] acme/app#9 en anomalie (sans worker depuis 2026-11-15T07:00Z) — reattach a worker, refresh its wait, or ask'])
  expect(w.wrote[news]).toBe('')
})

test('a wait taken for a turn\'s own, and the tick lines kept then given with the prompt, are one log line each', async () => {
  const written: string[] = []
  for (const wait of [WAITS_ON_ASKED, { kind: 'deferred', blocks: '2 items' } satisfies DeclaredWait]) {
    const declarations = new Declarations()
    declarations.declare(wait)
    declarations.keepsThrough(ROUND_WAKE)
    await waitHears(declarations).start(framed(ROUND_WAKE))
    const fx = fakeDollar({ round: ASKED_ROUND })
    await endTurn(mounted(declarations).handlers, fx.dollar)
    written.push(...fx.written)
  }
  const { handlers } = mounted()
  const w = restedWorld(2 * HOUR, nineRow('closed'))
  await tickOnce(handlers, w)
  await handlers['prompt.submit'](w.dollar, { text: 'go', origin: { kind: 'peer' } } as never, async e => e)
  expect([...written, ...w.written].filter(line => /\| (wait|tick) \|/.test(line)).map(line => line.slice(line.indexOf('| ') + 2))).toEqual([
    'wait | operator wait on q-a1b2c3-1 kept, not declared again', 'wait | deferred wait on 2 items kept, not declared again',
    "tick | 1 lines kept for Orch: belt's next prompt (at rest 120 min)", 'tick | 1 kept lines given with the prompt',
  ])
})

// Seen 2026-12-21 (mini-tech2): an orchestrator refused a resume did the worker's CI fix and pushed it 36 s later; the
// turn-end guard came after. While the refusal stands, no write passes: it goes with the same launch gone through or an `ask`.
const REFUSAL = 'ERROR: spawn: refused: session 3962b08e spoke last 79 minutes ago, past the hour its cache lives'
const RESUME = 'bash /p/skills/iterm-agents/scripts/iterm-agent.sh spawn --resume 3962b08e --dir /w/belt --title "Work: belt" --prompt p'

// The checkouts the guard reads: the refused worker's, one of the orchestrator's own on the same branch, one on another
// branch of the same repository, one of another repository.
const CHECKOUTS: Record<string, readonly [string, string]> = {
  '/w/belt': ['git@f:o/belt.git', 'feat/guide'], '/w/twin': ['git@f:o/belt.git', 'feat/guide'],
  '/w/fix': ['git@f:o/belt.git', 'fix/typo'], '/w/other': ['git@f:o/other.git', 'feat/guide'],
}

// A session's tool calls through every tool.call guard that takes their tool, in the order registered.
function guarded(setup: Setup, cwd = '/w/main') {
  const fx = fakeDollar(setup)
  const run = async (argv: readonly string[], init?: ProcessRunInit) => {
    if (argv[0] !== 'git') return fx.dollar.process.run(argv, init)
    const found = CHECKOUTS[argv[2]!]
    return found === undefined ? { exitCode: 128, stdout: '', stderr: '' }
      : { exitCode: 0, stdout: `${found[argv[3] === 'remote' ? 0 : 1]}\n`, stderr: '' }
  }
  const dollar: World = { ...fx.dollar, process: { ...fx.dollar.process, run }, session: { ...fx.dollar.session, cwd: async () => cwd } }
  const tools = hooksOn(capture<World>(on => { registerGuards(on, new Declarations()); registerRefusedWrites(on) }), 'tool.call')
  const call = async (e: Events['tool.call'], out: object = { result: { stdout: 'done' } }) => {
    const takes = tools.filter(h => ([h.matcher?.['tool']].flat() as unknown[]).includes(e['tool']))
    const chain = takes.reduceRight<Pass>((next, h) => x => h.handler(dollar, x as Events['tool.call'], next) as Promise<unknown>, async () => out)
    return fieldsOf(await chain(e))?.['deny'] as string | undefined
  }
  const bash = (command: string, out?: object) => call({ tool: 'Bash', tool_use_id: 't', command }, out)
  const edit = (file_path: string, tool = 'Edit') => call({ tool, tool_use_id: 't', file_path })
  const refuse = (command = RESUME, line = REFUSAL) => bash(command, { isError: true, text: 'Exit code 1', result: { stderr: line } })
  return { fx, call, bash, edit, refuse }
}
// The refused worker's work: its checkout, or its branch from another one.
const ITS_WORK = ['cd /w/belt && git add -A && git commit -qm x', 'git -C /w/belt push', 'git -C /w/twin commit -m x', 'cd /w/twin; rtk git push',
  'bash -c "git -C /w/belt push"', 'cd /w && git -C fix push origin HEAD:feat/guide']
// Unrelated work, and reads of its own.
const OTHER_WORK = ['cd /w/fix && git commit -m "fix: typo" && git push -u origin fix/typo', 'git -C /w/other push', 'git commit -m x',
  'git -C /w/belt status', 'git -C /w/belt log --grep "git push"', 'echo "git -C /w/belt commit"', 'gh pr merge 12 -R o/belt',
  'bash /p/skills/orchestrator/scripts/brief.sh rotation --worktree /w/belt']

test('after a refused launch the work it was to do is refused to an orchestrator or a coordinator, other work passes', async () => {
  for (const launchName of ['Orch: belt', 'Coord: general']) {
    const s = guarded({ launchName })
    expect(await s.edit('/w/belt/tool.py')).toBeUndefined()
    await s.refuse()
    for (const command of ITS_WORK) expect(await s.bash(command)).toContain(REFUSAL)
    for (const tool of ['Edit', 'Write', 'NotebookEdit']) expect(await s.edit('/w/belt/tool.py', tool)).toContain('brief.sh rotation')
    expect(await s.edit('/w/twin/tool.py')).toContain('`ask`')
    for (const command of OTHER_WORK) expect(await s.bash(command)).toBeUndefined()
    for (const file of ['/w/fix/tool.py', '/w/other/tool.py', `${STATE}/briefs/p/brief.md`]) expect(await s.edit(file, 'Write')).toBeUndefined()
  }
  // A commit or a push with no directory named runs in the session's own.
  const there = guarded({ launchName: 'Orch: belt' }, '/w/belt/src')
  await there.refuse()
  expect(await there.bash('git commit -m x')).toContain(REFUSAL)
  // A worker's writes are its own work. No refusal with no --dir (a succession, a takeover) holds any, nor one of a
  // rotation whose replacement runs.
  const worker = guarded({ launchName: 'Agent: p1' })
  await worker.refuse()
  expect(await worker.edit('/w/belt/tool.py')).toBeUndefined()
  for (const [command, line] of [['bash /p/scripts/iterm-agent.sh takeover --tty /dev/ttys001', 'ERROR: takeover: refused: no answer'],
    [RESUME, 'ERROR: rotate: the old session was not closed; the replacement runs on /dev/ttys007 and is kept']] as const) {
    const s = guarded({ launchName: 'Orch: belt' })
    await s.refuse(command, line)
    expect(await s.edit('/w/belt/tool.py')).toBeUndefined()
  }
})

test('the refused write guard lifts when the same work is launched or the operator is asked, not at the turn end', async () => {
  // The fresh worker the refusal names, spawned on the same checkout; or its rotation.
  for (const verb of ['spawn --dir /w/belt --brief /b.md', 'rotate --old-tty /dev/ttys002 --dir /w/belt']) {
    const s = guarded({ launchName: 'Orch: belt' }, '/w/belt')
    await s.refuse()
    await s.bash('bash /p/skills/iterm-agents/scripts/iterm-agent.sh spawn --dir /w/other --title "Work: other"')
    expect(await s.bash('git push')).toContain(REFUSAL)
    await s.bash(`bash /p/skills/iterm-agents/scripts/iterm-agent.sh ${verb}`)
    expect(await s.bash('git push')).toBeUndefined()
  }
  const asked = (at: number) => ({ 'q-a1b2c3-1.json': askedHere({ at: new Date(at).toISOString() }) })
  const after = guarded({ launchName: 'Orch: belt', round: asked(Date.now() + 60_000) }, '/w/belt')
  await after.refuse()
  expect(await after.bash('git push')).toBeUndefined()
  const before = guarded({ launchName: 'Orch: belt', round: asked(Date.now() - 60_000) }, '/w/belt')
  await before.refuse()
  expect(await before.bash('git push')).toContain(REFUSAL)
  // A turn end holds once and tells him to ask: the writes stay refused in the turns after it.
  const held = guarded({ launchName: 'Orch: belt' })
  await held.refuse()
  const working = { background_tasks: [{ type: 'shell', status: 'running', command: 'npm test' }], session_crons: [] }
  const { handlers } = mounted()
  expect((await endTurn(handlers, held.fx.dollar, working)).block).toBe(refusedLaunchLeft(REFUSAL))
  expect((await endTurn(handlers, held.fx.dollar, working)).block).toBeUndefined()
  expect(await held.edit('/w/belt/tool.py')).toContain(REFUSAL)
})
