// hooks/tests/background.test.ts
// No session of the host runs in the background: every launch of one is refused from any session, the
// tool never asked, and a session the host started as a background one ends at start, its own
// process signalled once proved by its host record.
import { expect, test } from 'claude-code/testing'
import { BACKGROUND_DENY, BACKGROUND_END, BACKGROUND_KEPT, backgroundLaunches, isBackgroundSession, register } from '../background.ts'
import { register as registerModule } from '../register.ts'
import { logLineOf } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import { fieldsOf, type Events, type Host, type Noun, type ProcessRunResult } from '../../core/host.ts'

type World = Host<Noun>
const HOSTS = ['hostcli']
const denyOf = (answer: unknown) => fieldsOf(answer)?.['deny']

const refused: [string, string][] = [
  ['hostcli --bg', '--bg'],
  ['hostcli --background "fix the build"', '--bg'],
  ['hostcli --bg=1 -n x', '--bg'],
  ['hostcli --resume 0f3c --bg', '--bg'],
  ['hostcli -r abc --background', '--bg'],
  ['hostcli --model m1 --bg "do it"', '--bg'],
  ['/opt/bin/hostcli --bg', '--bg'],
  ['env FOO=1 hostcli --bg', '--bg'],
  ['nohup hostcli --bg &', '--bg'],
  ['/usr/bin/env hostcli --bg', '--bg'],
  ['cd /tmp && hostcli --bg', '--bg'],
  ['echo "$(hostcli --bg)"', '--bg'],
  ["sh -c 'hostcli --bg'", '--bg'],
  ["bash -lc 'cd x; hostcli --background'", '--bg'],
  ["eval 'hostcli --bg'", '--bg'],
  ["echo 'hostcli --bg' | sh", '--bg'],
  ['hostcli attach 3fa2', 'attach'],
  ['hostcli attach "Agent: x"', 'attach'],
  ['hostcli --name n attach 3fa2', 'attach'],
  ['hostcli respawn --all', 'respawn'],
  ['hostcli respawn 3fa2', 'respawn'],
  ['hostcli daemon run', 'daemon run'],
  ['hostcli daemon run ~/d.json', 'daemon run'],
  ['hostcli daemon --log-file /tmp/d.log run', 'daemon run'],
  ['hostcli daemon', 'daemon run'],
  ['echo {} | hostcli daemon', 'daemon run'],
]

const passed = [
  'hostcli -p "say hi"',
  'hostcli -p attach',
  'hostcli --print "respawn the worker" --model m2',
  'hostcli plugin test plugins/orchestrator',
  'hostcli plugin test "$ROOT"',
  'hostcli --version',
  'hostcli --help',
  'hostcli --bg --help',
  'hostcli attach --help',
  'hostcli agents --json',
  'hostcli logs 3fa2',
  'hostcli stop 3fa2',
  'hostcli rm 3fa2',
  'hostcli daemon status',
  'hostcli daemon stop --any',
  'hostcli daemon logs',
  'hostcli daemon uninstall',
  'hostcli daemon --log-file /tmp/d.log status',
  'hostcli --resume 0f3c',
  'hostcli -n "Agent: x" "read the brief"',
  'command -v hostcli',
  'git commit -m "refuse hostcli --bg"',
  'grep -rn "hostcli --bg" plugins',
  'echo hostcli --bg',
  'cat <<EOF\nhostcli --bg\nEOF',
  'ls --bg',
]

test('every background launch is read as one, with its form', () => {
  for (const [line, form] of refused) expect(backgroundLaunches(line, HOSTS), line).toEqual([form])
})

test('a foreground run, a print run, a viewer, a stop and every word that is data pass', () => {
  for (const line of passed) expect(backgroundLaunches(line, HOSTS), line).toEqual([])
})

test('a line the reader cannot read is a launch when it names the CLI, and nothing when it does not', () => {
  const wide = `${'{a,b}'.repeat(12)}`
  expect(backgroundLaunches(`hostcli ${wide}`, HOSTS)).toEqual(['a line the reader cannot read'])
  expect(backgroundLaunches(`echo ${wide}`, HOSTS)).toEqual([])
})

test('a background session is the one the host marks with its kind or its job directory', () => {
  expect(isBackgroundSession('bg', undefined)).toBe(true)
  expect(isBackgroundSession(undefined, '/u/me/jobs/3fa2')).toBe(true)
  expect(isBackgroundSession(undefined, undefined)).toBe(false)
  expect(isBackgroundSession('', '  ')).toBe(false)
  expect(isBackgroundSession('interactive', undefined)).toBe(false)
})

type Fake = { env?: Record<string, string>; records?: readonly string[]; texts?: Record<string, string>; parents?: Record<string, string>; ppid?: string; failRun?: boolean; moved?: string; findFails?: boolean; parked?: string; command?: string; sessions?: Record<string, string>; live?: string }

function world(fake: Fake): { dollar: World; runs: string[][]; logs: string[]; toasts: string[]; written: string[] } {
  const runs: string[][] = []
  const written: string[] = []
  const logs: string[] = []
  const toasts: string[] = []
  const env: Record<string, string | undefined> = { CLAUDE_CONFIG_DIR: '/u/cfg', ORCHESTRATOR_HOST_CLI: 'hostcli', ...fake.env }
  const dollar = hostOf({
    env: { get: async (name: string) => env[name], set: async (name: string, value: string) => { env[name] = value; return {} } },
    fs: {
      exists: async (path: string) => (fake.records ?? []).includes(path) || written.includes(path),
      read: async (path: string) => fake.texts?.[path] ?? fake.sessions?.[path.replace(/^.*\//, '')] ?? '{}',
      write: async (path: string) => { written.push(path) },
      list: async () => Object.keys(fake.sessions ?? {}).map(name => ({ name, kind: 'file' as const, size: 1, isLink: false })),
    },
    session: { id: async () => 'S1' },
    process: {
      run: async (argv: readonly string[]): Promise<ProcessRunResult> => {
        const line = logLineOf(argv)
        if (line !== null) { logs.push(line); return { exitCode: 0, stdout: '', stderr: '' } }
        if (fake.failRun) throw new Error('no process')
        runs.push([...argv])
        if (argv[0] === 'sh' && argv[2] === 'echo $PPID') return { exitCode: 0, stdout: `${fake.ppid ?? ''}\n`, stderr: '' }
        if (argv[0] === 'ps' && argv[1] === 'eww') return { exitCode: 0, stdout: `${fake.command ?? ''}\n`, stderr: '' }
        if (argv[0] === 'find' && argv[2] === '/u/cfg/sessions') return { exitCode: 0, stdout: fake.parked ?? '', stderr: '' }
        if (argv[0] === 'find') {
          if (fake.findFails) return { exitCode: 1, stdout: '', stderr: 'timed out' }
          return { exitCode: 0, stdout: fake.moved ?? '', stderr: '' }
        }
        if (argv[0] === 'ps' && argv[2] === 'pid=') return { exitCode: 0, stdout: fake.live ?? '', stderr: '' }
        if (argv[0] === 'ps') return { exitCode: 0, stdout: `${fake.parents?.[String(argv[4])] ?? ''}\n`, stderr: '' }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
    ui: { toast: (text: string) => { toasts.push(text) } },
  } as Parameters<typeof hostOf>[0])
  return { dollar, runs, logs, toasts, written }
}

const hooks = () => capture<World>(on => register(on))
const bash = (command: string): Events['tool.call'] => ({ tool: 'Bash', command })

async function callBash(dollar: World, e: Events['tool.call']) {
  let passedThrough: unknown = null
  const answer = await hookOf(hooks(), 'tool.call', { tool: 'Bash' }).handler(dollar, e, async (x: unknown) => { passedThrough = x; return x })
  return { answer, passedThrough }
}

test('a background launch is denied in any session, the tool never asked, the order named', async () => {
  for (const env of [{}, { ORCHESTRATOR_SPAWNED: '1' }]) {
    const { dollar } = world({ env })
    for (const [line, form] of refused) {
      const { answer, passedThrough } = await callBash(dollar, bash(line))
      expect(denyOf(answer), line).toBe(`${BACKGROUND_DENY} Seen: ${form}.`)
      expect(passedThrough, line).toBeNull()
    }
  }
})

test('a print run and the plugin test reach the tool untouched', async () => {
  const { dollar } = world({})
  for (const line of ['hostcli -p "say hi"', 'hostcli plugin test plugins/orchestrator']) {
    const e = bash(line)
    const { answer, passedThrough } = await callBash(dollar, e)
    expect(passedThrough, line).toBe(e)
    expect(answer, line).toBe(e)
  }
})

test('the guard that could not finish and cannot read the CLI\'s name denies every line not yet run', async () => {
  const { dollar } = world({})
  const blind = { ...dollar, env: { get: async () => { throw new Error('no env') } } }
  const net = hookOf(hooks(), 'tool.call', { tool: 'Bash' }).net!
  const failed = Object.assign(async (x: unknown) => x, { error: { message: 'budget' }, called: false })
  expect(String(denyOf(await net(blind, bash('ls'), failed)))).toContain(BACKGROUND_DENY)
})

test('the guard that could not finish denies a line that names the CLI and lets any other through', async () => {
  const { dollar } = world({})
  const net = hookOf(hooks(), 'tool.call', { tool: 'Bash' }).net!
  const failed = Object.assign(async (x: unknown) => x, { error: { message: 'budget' }, called: false })
  expect(String(denyOf(await net(dollar, bash('hostcli -p x'), failed)))).toContain(BACKGROUND_DENY)
  const e = bash('ls')
  expect(await net(dollar, e, failed)).toBe(e)
  const ran = Object.assign(async (x: unknown) => x, { error: { message: 'late' }, called: true })
  const again = bash('hostcli --bg')
  expect(await net(dollar, again, ran)).toBe(again)
})

async function start(dollar: World) {
  let passedThrough: unknown = null
  const e = { cwd: '/w' }
  const answer = await hookOf(capture<World>(on => registerModule(on)), 'session.start').handler(dollar, e, async (x: unknown) => { passedThrough = x; return x })
  return { answer, passedThrough, e }
}

test('a session the operator starts from his agents screen is kept, any other mark is not', async () => {
  for (const [mark, ended] of [['1', false], ['0', true]] as const) {
    const env = { CLAUDE_CODE_SESSION_KIND: 'bg', ORCHESTRATOR_AGENTS_SCREEN: mark }
    const { dollar, runs } = world({ env, ppid: '4242', records: ['/u/cfg/sessions/4242.json'] })
    await start(dollar)
    expect(runs.some(argv => argv[0] === 'kill')).toBe(ended)
  }
})

test('a background session ends at start: its own process, proved by its host record, is signalled', async () => {
  for (const env of [{ CLAUDE_CODE_SESSION_KIND: 'bg' }, { CLAUDE_JOB_DIR: '/u/me/jobs/3fa2' }]) {
    const { dollar, runs, logs, toasts } = world({ env, ppid: '4242', records: ['/u/cfg/sessions/4242.json'] })
    const { passedThrough, e } = await start(dollar)
    expect(runs).toContainEqual(['kill', '-TERM', '4242'])
    expect(logs.some(line => line.endsWith(`| background | ${BACKGROUND_END}`))).toBe(true)
    expect(toasts).toEqual([BACKGROUND_END])
    expect(passedThrough).toBe(e)
  }
})

test('a background session that continues a conversation moved out of its terminal is kept: nothing signalled, the log and a toast say so', async () => {
  const { dollar, runs, logs, toasts } = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg' }, ppid: '4242', records: ['/u/cfg/sessions/4242.json'], moved: '/u/cfg/projects/-w/405827ac.jsonl\n' })
  const { passedThrough, e } = await start(dollar)
  expect(runs).toContainEqual(['find', '-H', '/u/cfg/projects', '-name', '*.jsonl', '-mmin', '-120', '-exec', 'sh', '-c', expect.stringContaining('grep -qF'), 'sh', '"continuedInSessionId":"S1"', '{}', '+'])
  expect(runs.filter(argv => argv[0] === 'kill')).toEqual([])
  expect(logs.some(line => line.endsWith(`| background | ${BACKGROUND_KEPT}`))).toBe(true)
  expect(toasts).toEqual([BACKGROUND_KEPT])
  expect(passedThrough).toBe(e)
})

// The daemon starts the moved conversation without the terminal's TMUX and TMUX_PANE: every hook and
// shell after the guard took it for outside its home, and the launcher refused its spawns.
test('a kept session takes the home of the terminal it was moved out of: TMUX and TMUX_PANE, read on the process parked on its job, are what the hooks that follow read', async () => {
  const w = world({
    env: { CLAUDE_CODE_SESSION_KIND: 'bg', CLAUDE_JOB_DIR: '/u/cfg/jobs/e830a86e' },
    moved: '/u/cfg/projects/-w/e2532da6.jsonl\n',
    parked: '/u/cfg/sessions/89187.json\n',
    command: 'hostcli --settings {"env":{}} -- TMUX=quoted TERM_PROGRAM=tmux TMUX=/private/tmp/tmux-501/orch-d5,6655,0 TMUX_PANE=%27 SHELL=/bin/zsh',
  })
  const read: (string | undefined)[] = []
  await hookOf(capture<World>(on => registerModule(on)), 'session.start').handler(w.dollar, { cwd: '/w' }, async (x: unknown) => {
    read.push(await w.dollar.env.get('TMUX'), await w.dollar.env.get('TMUX_PANE'))
    return x
  })
  expect(read).toEqual(['/private/tmp/tmux-501/orch-d5,6655,0', '%27'])
  expect(w.runs).toContainEqual(['find', '-H', '/u/cfg/sessions', '-name', '*.json', '-exec', 'sh', '-c', expect.stringContaining('grep -qF'), 'sh', '"parkedJobId":"e830a86e"', '{}', '+'])
  expect(w.runs).toContainEqual(['ps', 'eww', '-o', 'command=', '-p', '89187'])
})

test('a session once found moved stays kept at its later starts, its source transcript past the search: the mark answers, no search runs', async () => {
  const w = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg', ORCHESTRATOR_MODULE_DIR: '/u/mod' }, ppid: '4242', records: ['/u/cfg/sessions/4242.json'], moved: '/u/cfg/projects/-w/405827ac.jsonl\n' })
  await start(w.dollar)
  expect(w.written).toEqual(['/u/mod/background-kept-S1'])
  const finds = w.runs.filter(argv => argv[0] === 'find').length
  await start(w.dollar)
  expect(w.runs.filter(argv => argv[0] === 'find').length).toBe(finds)
  expect(w.runs.filter(argv => argv[0] === 'kill')).toEqual([])
  expect(w.logs.filter(line => line.endsWith(`| background | ${BACKGROUND_KEPT}`))).toHaveLength(2)
})

test('a session kept on a doubt alone is not marked: its next start searches again', async () => {
  const { dollar, written } = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg', ORCHESTRATOR_MODULE_DIR: '/u/mod' }, ppid: '4242', records: ['/u/cfg/sessions/4242.json'], findFails: true })
  await start(dollar)
  expect(written).toEqual([])
})

test('a search for the moved conversation that fails or runs out of time keeps the session: a doubt never ends it', async () => {
  const { dollar, runs, logs } = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg' }, ppid: '4242', records: ['/u/cfg/sessions/4242.json'], findFails: true })
  await start(dollar)
  expect(runs.filter(argv => argv[0] === 'kill')).toEqual([])
  expect(logs.some(line => line.endsWith(`| background | ${BACKGROUND_KEPT}`))).toBe(true)
})

test('the walk climbs from the shell to the first recorded ancestor, and its record must name this session or none', async () => {
  const walked = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg' }, ppid: '700', parents: { '700': '4242' }, records: ['/u/cfg/sessions/4242.json'], texts: { '/u/cfg/sessions/4242.json': '{"sessionId":"S1"}' } })
  await start(walked.dollar)
  expect(walked.runs).toContainEqual(['kill', '-TERM', '4242'])
  const other = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg' }, ppid: '4242', records: ['/u/cfg/sessions/4242.json'], texts: { '/u/cfg/sessions/4242.json': '{"sessionId":"S2"}' } })
  await start(other.dollar)
  expect(other.runs.filter(argv => argv[0] === 'kill')).toEqual([])
})

test('a background session whose process is not proved is never signalled, and the log says so', async () => {
  for (const fake of [{ ppid: '4242', records: [] }, { ppid: '1', records: ['/u/cfg/sessions/1.json'] }, { ppid: 'x' }]) {
    const { dollar, runs, logs, toasts } = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg' }, ...fake })
    await start(dollar)
    expect(runs.filter(argv => argv[0] === 'kill')).toEqual([])
    expect(logs.some(line => line.includes('could not be ended'))).toBe(true)
    // Nothing says it ended.
    expect([...logs, ...toasts].filter(line => line.includes(BACKGROUND_END))).toEqual([])
  }
})

test('an interactive session starts untouched: nothing run, nothing signalled', async () => {
  const { dollar, runs, toasts } = world({ env: { TERM: 'xterm' }, ppid: '4242', records: ['/u/cfg/sessions/4242.json'] })
  const { passedThrough, e } = await start(dollar)
  expect(runs).toEqual([])
  expect(toasts).toEqual([])
  expect(passedThrough).toBe(e)
})

test('a start the guard could not read goes on, and the log says why', async () => {
  const { dollar, logs } = world({ env: { CLAUDE_CODE_SESSION_KIND: 'bg' }, failRun: true })
  // No process runs: the search for a moved conversation is a doubt, and a doubt keeps the session.
  const { passedThrough, e } = await start(dollar)
  expect(passedThrough).toBe(e)
  expect(logs.some(line => line.endsWith(`| background | ${BACKGROUND_KEPT}`))).toBe(true)
  const net = hookOf(capture<World>(on => registerModule(on)), 'session.start').net!
  const failed = Object.assign(async (x: unknown) => x, { error: { message: 'no process' }, called: false })
  const again = { cwd: '/w' }
  expect(await net(dollar, again, failed)).toBe(again)
  expect(logs.some(line => line.endsWith('| register | unhandled (failure): no process'))).toBe(true)
})

// Measured 2026-12-15 on a throwaway session: the move leaves the terminal and a forked job (another session id,
// the same name) as two live records; once the terminal exits and the source is resumed in a tab, or the
// terminal's `parkedJobId` names an older job, two processes answer under one name and nothing said so.
test('a second live process under one name or one session id is told to the operator and the orchestrator, naming the stale one; a terminal parked on its job is no twin', async () => {
  const record = (pid: number, id: string, extra: Record<string, unknown>) => JSON.stringify({ pid, sessionId: id, name: 'Orch: x', kind: 'interactive', status: 'idle', statusUpdatedAt: 1797327000000, ...extra })
  const prompt = async (dollar: World) => {
    let seen: unknown = null
    await hookOf(hooks(), 'prompt.submit', {}).handler(dollar, { text: 'go' }, async (x: unknown) => { seen = x; return x })
    return fieldsOf(seen)?.['context']
  }
  const twin = world({
    env: { CLAUDE_CODE_SESSION_KIND: 'bg' }, moved: '/u/cfg/projects/-w/405827ac.jsonl\n', live: '7152\n',
    sessions: { '194.json': record(194, 'S1', { kind: 'bg', status: 'busy', jobId: 'S1job' }), '7152.json': record(7152, 'e2532da6-0000', { parkedJobId: 'older-job' }) },
  })
  await start(twin.dollar)
  expect(twin.toasts.at(-1)).toContain('twin: another live process answers as "Orch: x": pid 7152, interactive, id e2532da6, idle')
  expect(twin.toasts.at(-1)).toContain('The stale one is pid 7152; ending it is the operator\'s word')
  expect(twin.logs.some(line => line.includes('| background | twin: '))).toBe(true)
  expect(twin.runs.filter(argv => argv[0] === 'kill')).toEqual([])
  expect(await prompt(twin.dollar)).toEqual([twin.toasts.at(-1)])
  expect(await prompt(twin.dollar)).toBeUndefined()

  const sameId = world({ live: '7152\n300\n', sessions: { '7152.json': record(7152, 'S1', { name: 'a' }), '300.json': record(300, 'S1', { name: 'b' }) } })
  await start(sameId.dollar)
  expect(sameId.toasts.at(-1)).toContain('one session id runs in several live processes')

  const parked = world({ live: '7152\n', sessions: { '194.json': record(194, 'S1', { kind: 'bg', jobId: 'S1job' }), '7152.json': record(7152, 'e2532da6-0000', { parkedJobId: 'S1job' }) } })
  await start(parked.dollar)
  expect(parked.toasts).toEqual([])
  const gone = world({ live: '', sessions: { '194.json': record(194, 'S1', {}), '7152.json': record(7152, 'e2532da6-0000', {}) } })
  await start(gone.dollar)
  expect(gone.toasts).toEqual([])
})

// Seen 2026-12-24: two reviewers of one branch name in two repositories, both named after it, each a conversation of
// its own in its own checkout; the second was told it was the stale twin of the first.
test('two sessions of one name in two directories are two conversations, no twin; in one directory, or one of them in none read, they are', async () => {
  const record = (pid: number, id: string, status: string, cwd?: string) =>
    JSON.stringify({ pid, sessionId: id, name: 'Review: legacy-geosecure-migratio', kind: 'interactive', status, statusUpdatedAt: 1798127429997, ...(cwd === undefined ? {} : { cwd }) })
  const reviewers = (first?: string, second?: string) =>
    world({ live: '15905\n', sessions: { '15905.json': record(15905, 'f5ceaef4-0000', 'busy', first), '67624.json': record(67624, 'S1', 'idle', second) } })
  const apart = reviewers('/w/api', '/w/back-office-legacy')
  await start(apart.dollar)
  expect(apart.toasts).toEqual([])
  expect(apart.logs.filter(line => line.includes('twin'))).toEqual([])
  const together = reviewers('/w/api', '/w/api')
  await start(together.dollar)
  expect(together.toasts.at(-1)).toContain('twin: another live process answers as "Review: legacy-geosecure-migratio": pid 15905')
  const unread = reviewers('/w/api')
  await start(unread.dollar)
  expect(unread.toasts.at(-1)).toContain('pid 15905')
})

test('a successor starting while its predecessor hands over under the same name is told no twin; a third process of that name still is', async () => {
  const record = (pid: number, id: string, status: string) => JSON.stringify({ pid, sessionId: id, name: 'Orch: x', kind: 'interactive', status, statusUpdatedAt: 1797327000000 })
  const handover = { '194.json': record(194, 'S1', 'idle'), '7152.json': record(7152, '6340c15f-0000', 'busy') }
  const succession = world({ env: { ORCHESTRATOR_SUCCEEDS: '6340c15f-0000' }, live: '7152\n', sessions: handover })
  await start(succession.dollar)
  expect(succession.toasts).toEqual([])
  const third = world({ env: { ORCHESTRATOR_SUCCEEDS: '6340c15f-0000' }, live: '7152\n300\n', sessions: { ...handover, '300.json': record(300, 'e2532da6-0000', 'busy') } })
  await start(third.dollar)
  expect(third.toasts.at(-1)).toContain('answers as "Orch: x": pid 300, interactive, id e2532da6')
  expect(third.toasts.at(-1)).not.toContain('6340c15f')
})
