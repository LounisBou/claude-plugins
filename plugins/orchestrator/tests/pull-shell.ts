// tests/pull-shell.ts - the coordinator's reads and writes over ssh (hooks/remote-pull.ts) run by a
// real shell, the one an ssh server hands the remote command to: `<shell> -c '<command>'`, its
// standard input the one ssh forwards. The hooks' own specs fake ssh; this one runs the delivery's
// commands under the login shells the remotes have (zsh on macOS, bash on Linux) and under sh.
//
//   node tests/pull-shell.ts <shell>
//
// Two temporary homes: the coordinator's, whose remote-machines.json maps the machine `far`, and
// the owner's, with three module roots — one shared by two config directories through a link, one
// with no question at all (a zsh glob that matches nothing aborts its command), and one whose
// data-root file names a data root elsewhere. Prints one `ok` line per check, exits 1 on the first
// that fails.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { hostOf } from '../core/capture.ts'
import type { ProcessRunInit } from '../core/host.ts'
import { forgetPulls, inboxFilesDir, pullRemoteAsked, readInboxLines, rootOver, ROW_ROOT, sendOverSsh, TODO_INBOX_DIR, writeOver } from '../hooks/remote-pull.ts'

const shell = process.argv[2] ?? ''
if (!shell || !existsSync(shell)) {
  process.stderr.write(`usage: pull-shell.ts <shell>: ${shell || 'none'} is no shell here\n`)
  process.exit(2)
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'pull-shell-')))
const coordHome = join(work, 'coord')
const farHome = join(work, 'far')
const DEST = 'far-dest'
const failures: string[] = []
const logged: string[] = []

function check(what: string, ok: boolean, got?: unknown): void {
  if (ok) process.stdout.write(`ok ${what}\n`)
  else failures.push(`${what}: got ${JSON.stringify(got)}`)
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

// An open question owned on the far machine, never pushed: the pull owes it to the coordinator.
function owned(id: string): string {
  return `${JSON.stringify({
    v: 2, id, sender: { session: 's-far', name: 'Orch: far', role: 'orchestrator', machine: 'Far' }, subject: 'merge order',
    context: 'Two pull requests touch one file.', ask: 'Which merges first?', choices: [{ letter: 'A', text: 'one' }, { letter: 'B', text: 'two' }],
    recommended: 'A', why: 'no rebase', blocks: 'acme/app#1', status: 'open', at: new Date().toISOString(), answer: null, seq: 1,
  })}\n`
}

// The owner's machine: two config directories share one root, a third holds no question, and a
// fourth's data root is elsewhere.
const shared = join(farHome, '.claude', 'claude-orchestrator')
const empty = join(farHome, '.claude-perso', 'claude-orchestrator')
const moved = join(work, 'zdata')
const ID_SHARED = 'q-far-aaa-mx000000-0000'
const ID_MOVED = 'q-far-bbb-mx000000-0001'
put(join(shared, 'round', `${ID_SHARED}.json`), owned(ID_SHARED))
mkdirSync(join(farHome, '.claude-bis'), { recursive: true })
symlinkSync(shared, join(farHome, '.claude-bis', 'claude-orchestrator'))
mkdirSync(join(empty, 'round'), { recursive: true })
put(join(farHome, '.claude-z', 'claude-orchestrator', 'data-root.json'), `${JSON.stringify({ dir: moved })}\n`)
put(join(moved, 'round', `${ID_MOVED}.json`), owned(ID_MOVED))
// The row an orchestrator of the far machine left under the shared root (supervision.ts leaveRow).
put(join(shared, 'left-rows', 'Orch__far.json'), `${JSON.stringify({
  name: 'Orch: far', role: 'orchestrator', context_tokens: 1000, context_percent: 10, window: 10000, waiting: null, blocks: null, waiting_since: null,
  updated_at: new Date().toISOString(), machine: 'Far', repo: null, prs: [], held: null, account: null, agents: null,
})}\n`)
// What the workers of that orchestrator show the pane, left beside its row (supervision.ts leaveWorkers).
put(join(shared, 'left-workers', 'Orch__far.json'), `${JSON.stringify({
  name: 'Orch: far', workers: [{ name: 'Impl: stuck', wait: { since: '2026-12-02T15:26:00.000Z', blocks: 'permission dialog: Bash ls' } }],
})}\n`)
// The closing proposal an orchestrator of the far machine left under the shared root (supervision.ts leaveProposal).
const ENTRY_ID = 's-far-12-abcd1234'
put(join(shared, 'left-entries', `${ENTRY_ID}.json`), `${JSON.stringify({
  id: ENTRY_ID, from: 'Orch: far', session: 's-far', kind: 'done', since: '2026-11-30T10:00:00.000Z', blocks: null, question: "Everything merged: it's \"done\" $HOME",
  choices: [], recommendation: null, status: 'open', at: '2026-11-30T10:00:00.000Z', answer: null, machine: 'Far',
})}\n`)
// The operator's questions there: an old one still open, whose words quote the very text the read
// looks for, then more answered lines than the read takes, one of them quoting it too.
const opq = (id: string, status: 'open' | 'answered', words: string): string => JSON.stringify({ v: 1, id, words, status })
const OPQ_OLD_OPEN = opq('oq-old-open', 'open', 'is "status":"open" it\'s $HOME?')
const OPQ_ANSWERED = [opq('oq-old-answered', 'answered', 'why "status":"open"?'), ...Array.from({ length: 60 }, (_, i) => opq(`oq-n${i + 1}`, 'answered', 'done'))]
put(join(shared, 'op-questions', '2026-12.jsonl'), [OPQ_OLD_OPEN, ...OPQ_ANSWERED].map(line => `${line}\n`).join(''))
put(join(coordHome, '.claude', 'claude-orchestrator', 'remote-machines.json'), JSON.stringify({ version: 1, machines: { far: DEST } }))
// A request an orchestrator of the far machine left for the coordinator (remote-pull.ts leaveLine),
// and the coordinator's own row, which makes it the request's holder here.
const LEFT_LINE = join(shared, 'left-lines', '1-abc.line')
put(LEFT_LINE, `[module-todo] ${JSON.stringify({ to: 'Coord: ops', words: "row 621's \"review\" $HOME", said_at: '2026-11-30', from: 'Orch: far', ref: '1-abc' })}\n`)
// A second one under the data root elsewhere: one removal takes both paths.
const MOVED_LINE = join(moved, 'left-lines', '2-def.line')
put(MOVED_LINE, `[module-todo] ${JSON.stringify({ to: 'Coord: ops', words: 'the second line', said_at: '2026-11-30', from: 'Orch: far', ref: '2-def' })}\n`)
put(join(coordHome, '.claude', 'claude-orchestrator', 'store', 'sessions', 's-coord'), `${JSON.stringify({
  role: 'coordinator', name: 'Coord: ops', pid: '501', repo: null, context_percent: 20, context_tokens: 1, window: 100, model: 'a-model', busy: false, updated_at: new Date().toISOString(),
})}\n`)
// A live session of no role of the far machine (its process this script's), its dialog open and a question written in its tab.
const FREE = 's-free'
const FREE_AT = '2026-12-02T15:26:00.000Z'
put(join(shared, 'store', 'sessions', FREE), `${JSON.stringify({
  role: null, name: 'Photos', pid: String(process.pid), repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'a-model', busy: false, updated_at: new Date().toISOString(),
})}\n`)
put(join(shared, 'store', 'waits', FREE), `${JSON.stringify({ name: 'Photos', pid: null, waiting: 'operator', blocks: 'permission dialog: Bash echo "$HOME"', waiting_since: FREE_AT })}\n`)
put(join(shared, 'store', 'shown', FREE), `${JSON.stringify({ prose: [{ at: FREE_AT, text: "J'y vais \\ ou pas ?" }] })}\n`)
const told: string[] = []

// ssh to `far-dest` as its server runs it: the words after the destination joined by spaces, handed
// to the user's shell with `-c`, the standard input forwarded.
function sshRun(argv: readonly string[], init: ProcessRunInit): { exitCode: number; stdout: string; stderr: string } {
  const at = argv.indexOf(DEST)
  if (at < 0) return { exitCode: 255, stdout: '', stderr: 'ssh: no destination known here' }
  const done = spawnSync(shell, ['-c', argv.slice(at + 1).join(' ')], {
    encoding: 'utf8', cwd: farHome, env: { HOME: farHome, PATH: '/usr/bin:/bin', SHELL: shell },
    ...(init.stdin === undefined ? {} : { input: init.stdin }), ...(init.timeoutMs === undefined ? {} : { timeout: init.timeoutMs }),
  })
  return { exitCode: done.status ?? 1, stdout: done.stdout ?? '', stderr: done.stderr ?? '' }
}

// A $ over this machine's files and processes for the session at `home`: ssh goes to the far shell,
// the module's log is kept here.
function hostAt(home: string) {
  return hostOf({
    env: { get: async (name: string) => (name === 'HOME' ? home : undefined) },
    plugin: { root: '/nowhere' },
    fs: {
      read: async (path: string) => readFileSync(path, 'utf8'),
      write: async (path: string, text: string) => put(path, text),
      exists: async (path: string) => existsSync(path),
      list: async (path: string) => readdirSync(path, { withFileTypes: true })
        .map(e => ({ name: e.name, kind: e.isDirectory() ? 'dir' as const : 'file' as const, size: 0, mtimeMs: 0, isLink: false })),
      stat: async (path: string) => {
        const s = statSync(path)
        return { size: s.size, mtimeMs: s.mtimeMs, kind: s.isDirectory() ? 'dir' as const : 'file' as const, isLink: false }
      },
    },
    process: {
      run: async (argv: readonly string[], init: ProcessRunInit = {}) => {
        if (argv[0] === 'sh' && String(argv[1] ?? '').endsWith('/hooks/log-append.sh')) {
          logged.push(String(argv[3] ?? ''))
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === '/usr/bin/ssh') return sshRun(argv, init)
        const [cmd = '', ...args] = argv
        const done = spawnSync(cmd, args, { encoding: 'utf8', ...(init.stdin === undefined ? {} : { input: init.stdin }) })
        return { exitCode: done.status ?? 1, stdout: done.stdout ?? '', stderr: done.stderr ?? '' }
      },
    },
    session: { id: async () => 's-coord', send: async () => ({ isDelivered: false, reason: 'no session send in this spec' }) },
    clock: { sleep: async (ms: number) => { await new Promise(r => setTimeout(r, ms)) }, after: () => ({ cancel: () => undefined }), now: async () => Date.now() },
    ui: { invalidate: () => undefined },
    prompt: { submit: async (input: { text: string }) => { told.push(input.text) } },
  })
}

const coord = hostAt(coordHome)
const far = hostAt(farHome)
const replicaAt = (id: string) => {
  try {
    return JSON.parse(readFileSync(join(coordHome, '.claude', 'claude-orchestrator', 'round', `${id}.json`), 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}
const inboxOf = (root: string): string[] => {
  try {
    return readdirSync(join(root, 'round', 'inbox')).filter(name => !name.startsWith('.'))
      .map(name => readFileSync(join(root, 'round', 'inbox', name), 'utf8').trim())
  } catch {
    return []
  }
}

try {
  forgetPulls()
  await pullRemoteAsked(coord)
  const first = replicaAt(ID_SHARED)
  const second = replicaAt(ID_MOVED)
  check(`${shell}: the pull reads a question under a root two config directories share`, (first?.['origin'] as { address?: string } | undefined)?.address === 'ssh:far', { first, logged })
  check(`${shell}: the pull reads a question under a data root elsewhere`, (second?.['origin'] as { address?: string } | undefined)?.address === 'ssh:far', { second, logged })
  const kept = (() => {
    try {
      return JSON.parse(readFileSync(join(coordHome, '.claude', 'claude-orchestrator', 'store', 'remote-sessions', 'far.json'), 'utf8')) as { sessions: Record<string, unknown>[] }
    } catch {
      return null
    }
  })()
  const free = kept?.sessions.find(one => one['id'] === FREE)
  check(`${shell}: the pull keeps a live session of no role with its open dialog and the question written in its tab`,
    free?.['blocks'] === 'permission dialog: Bash echo "$HOME"' && JSON.stringify(free['prose']) === JSON.stringify([{ at: FREE_AT, text: "J'y vais \\ ou pas ?" }]), { kept, logged })
  const row = (() => {
    try {
      return JSON.parse(readFileSync(join(coordHome, '.claude', 'claude-orchestrator', 'store', 'remote-rows', 'Orch__far'), 'utf8')) as Record<string, unknown>
    } catch {
      return null
    }
  })()
  const list = (() => {
    try {
      return readFileSync(join(coordHome, '.claude', 'claude-orchestrator', 'todo', 'Coord: ops.jsonl'), 'utf8')
    } catch {
      return ''
    }
  })()
  const workers = (() => {
    try {
      return JSON.parse(readFileSync(join(coordHome, '.claude', 'claude-orchestrator', 'store', 'remote-workers', 'Orch__far'), 'utf8')) as { workers?: { name?: string }[] }
    } catch {
      return null
    }
  })()
  check(`${shell}: the pull reads what the workers of an orchestrator show, left beside its row`, workers?.workers?.[0]?.name === 'Impl: stuck', { workers, logged })
  check(`${shell}: the pull records each line left for the coordinator, and tells it once`, list.includes("row 621's") && list.includes('the second line') && told.length === 2, { list, told, logged })
  check(`${shell}: the lines taken are removed under each root`, !existsSync(LEFT_LINE) && !existsSync(MOVED_LINE), [readdirSync(dirname(LEFT_LINE)), readdirSync(dirname(MOVED_LINE))])
  const entered = (() => {
    try {
      return JSON.parse(readFileSync(join(coordHome, '.claude', 'claude-orchestrator', 'round', `${ENTRY_ID}.json`), 'utf8')) as Record<string, unknown>
    } catch {
      return null
    }
  })()
  check(`${shell}: the pull enters the closing proposal an orchestrator left there, its words whole`,
    entered?.['kind'] === 'done' && entered['question'] === "Everything merged: it's \"done\" $HOME" && (entered['origin'] as { address?: string } | undefined)?.address === 'ssh:far', { entered, logged })
  check(`${shell}: the pull stores the row an orchestrator left there`, row?.['name'] === 'Orch: far' && row['machine'] === 'Far', { row, logged })
  const questions = (() => {
    try {
      return (JSON.parse(readFileSync(join(coordHome, '.claude', 'claude-orchestrator', 'op-questions', 'remote', 'far.json'), 'utf8')) as { lines: string[] }).lines
    } catch {
      return []
    }
  })()
  check(`${shell}: the pull keeps the last 50 questions there and an older one still open`,
    JSON.stringify(questions) === JSON.stringify([OPQ_OLD_OPEN, ...OPQ_ANSWERED.slice(-50)]), { count: questions.length, first: questions[0], logged })
  // Each push's acknowledgment lands in the inbox of the root its question was read under.
  const sharedInbox = inboxOf(shared)
  const movedInbox = inboxOf(moved)
  check(`${shell}: the acknowledgment of each question lands under its own root`,
    sharedInbox.length === 1 && sharedInbox[0]!.includes(ID_SHARED) && movedInbox.length === 1 && movedInbox[0]!.includes(ID_MOVED), { sharedInbox, movedInbox })
  check(`${shell}: the root with no question gets no inbox`, !existsSync(join(empty, 'round', 'inbox')), readdirSync(join(empty, 'round')))
  // A line holding every character a shell reads, written over ssh and read back whole.
  const line = `[module-q] {"id":"${ID_SHARED}","text":"it's \\"$HOME\\" \`id\` %s \\\\ * ? ; | & > < ( ) é"}`
  const refused = await sendOverSsh(coord, 'ssh:far', line, ID_SHARED)
  check(`${shell}: a line with quotes and shell characters is written`, refused === null, refused)
  const read: string[] = []
  await readInboxLines(far, async text => {
    read.push(text)
    return true
  })
  check(`${shell}: the owner reads each inbox line back as written`, read.includes(line) && read.length === 2, read)
  const left = existsSync(join(shared, 'round', 'inbox')) ? readdirSync(join(shared, 'round', 'inbox')) : ['no inbox']
  check(`${shell}: the owner's inbox is empty once read`, left.length === 0, left)
  // A request carried to the row's root, an image of every byte value written before its line.
  const at = await rootOver(coord, 'far', `${ROW_ROOT}Orch: far`)
  check(`${shell}: the root of a row left there is found`, !('refused' in at) && at.root === realpathSync(shared), at)
  if (!('refused' in at)) {
    const bytes = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256))
    const image = `${inboxFilesDir(at.root, TODO_INBOX_DIR)}/1-0-bug.jpg`
    const written = await writeOver(coord, 'far', at, '[module-todo] {"to":"Orch: far"}', [{ path: image, base64: bytes.toString('base64') }], TODO_INBOX_DIR)
    check(`${shell}: a line and the image it carries are written`, written === null, written)
    check(`${shell}: the image is written byte for byte`, existsSync(image) && Buffer.compare(readFileSync(image), bytes) === 0, existsSync(image) ? readFileSync(image).length : 'absent')
    // An image that cannot be written (its directory is a file) writes no line, and says so.
    const requests = () => readdirSync(join(at.root, 'round', TODO_INBOX_DIR)).filter(name => name.endsWith('.line'))
    writeFileSync(join(at.root, 'round', 'blocker'), 'a file')
    const blocked = await writeOver(coord, 'far', at, '[module-todo] {"to":"Orch: far","words":"blocked"}', [{ path: `${at.root}/round/blocker/2-0-bug.jpg`, base64: bytes.toString('base64') }], TODO_INBOX_DIR)
    check(`${shell}: an image that cannot be written writes no line`, blocked !== null && requests().length === 1, { blocked, lines: requests() })
  }
} catch (err) {
  failures.push(`threw: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
}

rmSync(work, { recursive: true, force: true })
if (failures.length > 0) {
  for (const failure of failures) process.stdout.write(`FAIL ${failure}\n`)
  process.stdout.write(`log: ${JSON.stringify(logged)}\n`)
  process.exit(1)
}
