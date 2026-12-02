// hooks/tests/commands.test.ts
// The three commands the markdown files name, answered by the module without a
// model turn. The engine refuses a plugin's registration of a built-in's name —
// "/status" and "/agents" are built-ins, and a colon is outside the registered
// name's charset — so the commands stay what the markdown files declared them
// as and this module answers their runs: the matcher names the invocation
// spelling the markdown commands carry, the handler answers { text }, and the
// markdown body never runs (no model turn is spent). The store read is this
// file's own subject under test through a fake $, the same convention as the
// pane's; the engine entry at the bottom runs the real chain once.
import { expect, test, mock } from 'claude-code/testing'
import { statusText, agentsText, progressLines, parseDispatchRow, parseSleeping, sleepingText, register as registerCommands, registerStatusSkill } from '../commands.ts'
import type { SessionRow } from '../supervision.ts'
import { logLineOf } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { CatchHook, Events, Host, Matcher, Noun } from '../../core/host.ts'

type World = Host<Noun>
type Run = Events['command.run']
// A registration as these tests read it; a call made without a next meets one that throws, as the
// engine's absent next would.
type Registration = { event: keyof Events; matcher: Matcher | undefined; handler: (dollar: World, e: Run, next?: (e: Run) => Promise<unknown>) => Promise<unknown> }
const noNext = async (): Promise<unknown> => { throw new Error('no next in this call') }

const HOME = '/tmp/h'
const SESSIONS = `${HOME}/.claude/claude-orchestrator/store/sessions`
const RECORDS = `${HOME}/.claude/claude-orchestrator/records`

// --- the texts -----------------------------------------------------------------------------

// A row with every figure a real measure writes, overridable field by field.
function row(over: {
  role?: SessionRow['role']
  name?: string | null
  context_percent?: number
  updated_at?: string
} = {}): SessionRow {
  return {
    role: 'role' in over ? over.role : 'worker',
    name: 'name' in over ? over.name : null,
    repo: null,
    context_percent: over.context_percent ?? 30,
    context_tokens: 30000,
    window: 100000,
    model: 'a-model',
    busy: false,
    updated_at: over.updated_at ?? new Date().toISOString(),
  }
}

test('status lists the live sessions, the urgent first, or says none', () => {
  const text = statusText({
    'sessions/hot': row({ name: 'Agent: hot', context_percent: 85 }),
    'sessions/low': row({ name: 'Agent: low', context_percent: 30 }),
  })
  expect(text).toContain('Agent: hot')
  expect(text).toContain('Agent: low')
  expect(text.indexOf('Agent: hot')).toBeLessThan(text.indexOf('Agent: low'))
  expect(statusText({})).toBe('Live sessions: none measured yet.')
})

test('status aligns its columns under one header, the context right-aligned, a long name and a short one together', () => {
  const text = statusText({
    'sessions/long': row({ name: 'Agent: a-long-session-name', context_percent: 85 }),
    'sessions/short': row({ role: 'orchestrator', name: 'Orch: x', context_percent: 5 }),
  })
  expect(text.split('\n')).toEqual([
    'Live sessions (2), most urgent first:',
    '  name                        role          context  last measured',
    '  Agent: a-long-session-name  worker            85%  now            past the gate',
    '  Orch: x                     orchestrator       5%  now',
  ])
})

test('agents shares the columns of status, its unmeasured agents kept', () => {
  const rows = {
    'sessions/long': row({ name: 'Agent: a-long-session-name', context_percent: 85 }),
    'sessions/short': row({ name: 'Agent: x', context_percent: 5 }),
  }
  expect(agentsText(rows, [{ name: 'Agent: waiting', status: null }]).split('\n')).toEqual([
    'Workers (3), most urgent first:',
    '  name                        role           context  last measured',
    '  Agent: a-long-session-name  worker             85%  now               past the gate',
    '  Agent: x                    worker              5%  now',
    '  Agent: waiting              worker  status unknown  not measured yet',
  ])
})

test('agents keeps the implementer agents alone and says so when none runs', () => {
  const text = agentsText({
    'sessions/agent': row({ role: 'worker', name: 'Agent: belt-p3' }),
    'sessions/coord': row({ role: 'coordinator', name: 'Coord: main' }),
    'sessions/none': row({ role: null }),
  })
  expect(text).toContain('Agent: belt-p3')
  expect(text).not.toContain('Coord: main')
  expect(text).not.toContain('unnamed')
  expect(agentsText({
    'sessions/coord': row({ role: 'coordinator', name: 'Coord: main' }),
  })).toBe('Workers: none running.')
})

test('a dispatch row is one JSON line, and a line that is no row is no row', () => {
  expect(parseDispatchRow('{"id":3,"label":"Add the retry knob","state":"open","rounds":1}')).toEqual({
    id: 3, label: 'Add the retry knob', state: 'open', rounds: 1,
  })
  expect(parseDispatchRow('')).toBeNull()
  expect(parseDispatchRow('not json')).toBeNull()
  expect(parseDispatchRow('{"id":"three"}')).toBeNull()
})

test('progress names the open rows by their subject, the id after it, and the tally, or says no record stands', () => {
  const lines = progressLines([
    [
      { id: 1, label: 'Belt the parser', state: 'closed', rounds: 1 },
      { id: 2, label: 'Add the retry knob', state: 'open', rounds: 2 },
      { id: 3, label: '', state: 'open', rounds: 0 },
      { id: 4, label: 'SUBJECTS: every orchestrator names subjects, never rows: the rule (to-do 52)', state: 'open', rounds: 0 },
    ],
  ])
  expect(lines).toEqual([
    'open: Add the retry knob (row 2)',
    'open: no label (row 3)',
    'open: every orchestrator names subjects, never rows (row 4)',
    'dispatches=4 closed=1 rounds_avg=0.8',
  ])
  expect(progressLines([])).toEqual(['no dispatch record registered'])
  expect(progressLines([[{ id: 1, label: 'x', state: 'closed', rounds: 0 }]], ['goals met=3/5 ruled_out=1 open=G3 unplanned=none']))
    .toEqual(['goals met=3/5 ruled_out=1 open=G3 unplanned=none', 'dispatches=1 closed=1 rounds_avg=0'])
})

test('a deferred row is printed as deferred with the operator\'s ruling, never as open work', () => {
  expect(parseDispatchRow('{"id":5,"label":"mini-tech","state":"open","rounds":0,"deferred":"2026-10-29: later"}')).toEqual({
    id: 5, label: 'mini-tech', state: 'open', rounds: 0, deferred: '2026-10-29: later',
  })
  const lines = progressLines([[
    { id: 5, label: 'mini-tech', state: 'open', rounds: 0, deferred: '2026-10-29: B, later' },
    { id: 6, label: 'live', state: 'open', rounds: 0 },
    { id: 7, label: '', state: 'open', rounds: 0, deferred: '2026-10-29: later' },
  ]])
  expect(lines).toEqual([
    'deferred: mini-tech (row 5) — ruling: 2026-10-29: B, later',
    'open: live (row 6)',
    'deferred: no label (row 7) — ruling: 2026-10-29: later',
    'dispatches=3 closed=0 rounds_avg=0',
  ])
})

test('progress leads with the goals line of each record that has a goals.md, and nothing for one without', async () => {
  const { registrations } = mounted()
  const progress = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-progress')!
  const fx = fakeDollar()
  const withGoals = `${HOME}/belt/dispatch.jsonl`
  const without = `${HOME}/legacy/dispatch.jsonl`
  fx.files.set(withGoals, '{"id":1,"label":"a","rounds":0,"state":"closed"}\n')
  fx.files.set(`${HOME}/belt/goals.md`, '# Goals\nspec: none\n')
  fx.files.set(without, '{"id":1,"label":"b","rounds":0,"state":"closed"}\n')
  fx.files.set(`${RECORDS}/s-one`, `${withGoals}\n${without}\n`)
  const answer = await progress.handler(fx.dollar, { command: 'orchestrator:orchestrator-progress', args: '' })
  expect(answer).toEqual({ text: ['goals met=3/5 ruled_out=1 open=G3 unplanned=none', 'dispatches=2 closed=2 rounds_avg=0'].join('\n') })
})

// --- the wiring ----------------------------------------------------------------------------

// The harness hands a test a $ of its own, reduced — neither fs nor process
// among its nouns — so the commands are exercised over a complete fake: an
// in-memory file map holding the store and the dispatch records, a recorded
// session id, a log the failures land in.
type Fx = {
  dollar: World
  alive: string[]
  onTty: Record<string, string>
  psFails: boolean
  files: Map<string, string>
  written: string[]
  env: Record<string, string>
  sessionId: string
}

function fakeDollar(over: { failEnv?: boolean; failSession?: boolean } = {}): Fx {
  const files = new Map<string, string>()
  const written: string[] = []
  const env: Record<string, string> = { HOME }
  const fx: Fx = { dollar: hostOf(), files, written, env, sessionId: 's-one', alive: [], onTty: {}, psFails: false }
  fx.dollar = hostOf({
    session: {
      id: async () => {
        if (over.failSession) throw new Error('session noun unavailable')
        return fx.sessionId
      },
    },
    env: {
      get: async (name: string) => {
        if (over.failEnv) throw new Error('env noun unavailable')
        return env[name]
      },
    },
    fs: {
      read: async (p: string) => {
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return text
      },
      write: async (p: string, text: string) => {
        files.set(p, text)
      },
      list: async (dir: string) => {
        const names = new Set<string>()
        for (const p of files.keys()) {
          if (!p.startsWith(`${dir}/`)) continue
          const rest = p.slice(dir.length + 1)
          if (rest) names.add(rest.split('/')[0] ?? rest)
        }
        return [...names].map(name => {
          const text = files.get(`${dir}/${name}`)
          return text !== undefined
            ? { name, kind: 'file' as const, size: text.length, mtimeMs: 0, isLink: false }
            : { name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }
        })
      },
      exists: async (p: string) => files.has(p),
    },
    plugin: { root: '/plugins/orch-root' },
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) written.push(line)
        if (argv[0] === 'bash' && String(argv[1]).endsWith('/skills/orchestrator/scripts/goals.sh') && argv[2] === 'line') {
          return { exitCode: 0, stdout: 'goals met=3/5 ruled_out=1 open=G3 unplanned=none\n', stderr: '' }
        }
        // ps -t <tty> -o pid=: the pid this fixture holds on that tty.
        if (argv[0] === 'ps' && argv[1] === '-t') return { exitCode: 0, stdout: fx.onTty[String(argv[2])] ?? '', stderr: '' }
        // ps -A -o pid=: every pid this fixture holds alive, pid 1 among them.
        if (argv[0] === 'ps' && argv[1] === '-A') {
          if (fx.psFails) throw new Error('ps did not answer in time')
          return { exitCode: 0, stdout: ['1', ...fx.alive].join('\n'), stderr: '' }
        }
        // ps -o pid= -p <list>, as the machine answers it: one pid it refuses
        // fails the whole call, exit 1 and nothing printed.
        if (argv[0] === 'ps' && argv[argv.length - 2] === '-p') {
          if (fx.psFails) throw new Error('ps did not answer in time')
          const asked = String(argv[argv.length - 1]).split(',')
          if (asked.some(pid => !fx.alive.includes(pid))) return { exitCode: 1, stdout: '', stderr: 'ps: process id too large' }
          return { exitCode: 0, stdout: asked.join('\n'), stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return fx
}

// Every registration the module makes, in order, matchers beside them — the
// three command hooks this file pins, and nothing else.
function mounted(): { registrations: Registration[] } {
  return {
    registrations: capture<World>(registerCommands).map(h => ({
      event: h.event,
      matcher: h.matcher,
      handler: (dollar, e, next = noNext) => {
        const [run] = hooksOn([h], 'command.run')
        if (run === undefined) throw new Error(`${h.event} is no command run`)
        return run.handler(dollar, e, next)
      },
    })),
  }
}

test('the module hooks every form of the four commands and registers on nothing else', () => {
  // The stored-matcher convention: the engine validates neither key nor field, so the exact
  // spellings live here. Measured live, the host hands the plugin's command (no `name:`) as
  // `orchestrator:<file>` and the installer's user command as its bare short name; the 0.80.0
  // `orchestrator:<short>` stays. A registered copy is refused (a built-in's name, a colon
  // outside the charset), so no session event registers anything here. A command the model is
  // offered has no short name, so no bare form: only sleeping keeps one.
  const { registrations } = mounted()
  expect(registrations.map(r => [r.event, r.matcher])).toEqual([
    ['command.run', { command: 'orchestrator:orchestrator-status' }],
    ['command.run', { command: 'orchestrator:status' }],
    ['command.run', { command: 'orchestrator:orchestrator-progress' }],
    ['command.run', { command: 'orchestrator:progress' }],
    ['command.run', { command: 'orchestrator:orchestrator-sleeping' }],
    ['command.run', { command: 'orchestrator:sleeping' }],
    ['command.run', { command: 'orchestrator-sleeping' }],
    ['command.run', { command: 'orchestrator:orchestrator-workers' }],
    ['command.run', { command: 'orchestrator:workers' }],
  ])
})

// The installer's copy, as short-commands.sh writes it: the marker after the opening line.
const MARKED = '---\ninstalled-by: claude-orchestrator\ndescription: Live sessions with their measured context fill\n---\nbody\n'
const UNMARKED = '---\ndescription: my own status\n---\nmine\n'

test('a bare short name is answered when its user command is the plugin\'s copy, and run as written otherwise', async () => {
  const { registrations } = mounted()
  const passed = async (x: unknown) => ({ passed: x })
  for (const [command, empty] of [
    ['orchestrator-sleeping', 'Sleeping orchestrators: none.'],
  ] as const) {
    const hook = registrations.find(r => r.matcher?.['command'] === command)!
    const e = { command, args: '' }
    const marked = fakeDollar()
    marked.files.set(`${HOME}/.claude/commands/${command}.md`, MARKED)
    expect(await hook.handler(marked.dollar, e, passed)).toEqual({ text: empty })
    // The operator's own command of that name, or none at all: the run goes on untouched.
    const foreign = fakeDollar()
    foreign.files.set(`${HOME}/.claude/commands/${command}.md`, UNMARKED)
    expect(await hook.handler(foreign.dollar, e, passed)).toEqual({ passed: e })
    expect(await hook.handler(fakeDollar().dollar, e, passed)).toEqual({ passed: e })
  }
  // The plugin's own command needs no copy.
  const status = registrations.find(r => r.matcher?.['command'] === 'orchestrator:status')!
  expect(await status.handler(fakeDollar().dollar, { command: 'orchestrator:status', args: '' }, passed)).toEqual({ text: 'Live sessions: none measured yet.' })
})

test('the copy is read where the installer wrote it: the override, else the config dir', async () => {
  const { registrations } = mounted()
  const sleeping = registrations.find(r => r.matcher?.['command'] === 'orchestrator-sleeping')!
  const e = { command: 'orchestrator-sleeping', args: '' }
  const passed = async (x: unknown) => ({ passed: x })
  const over = fakeDollar()
  over.env['ORCHESTRATOR_COMMANDS_DIR'] = '/w/project/.claude/commands'
  over.files.set('/w/project/.claude/commands/orchestrator-sleeping.md', MARKED)
  over.files.set(`${HOME}/.claude/commands/orchestrator-sleeping.md`, UNMARKED)
  expect(await sleeping.handler(over.dollar, e, passed)).toEqual({ text: 'Sleeping orchestrators: none.' })
  const config = fakeDollar()
  config.env['CLAUDE_CONFIG_DIR'] = '/cfg'
  config.files.set('/cfg/commands/orchestrator-sleeping.md', MARKED)
  expect(await sleeping.handler(config.dollar, e, passed)).toEqual({ text: 'Sleeping orchestrators: none.' })
})

test('an empty config dir is an unset one: the copy is read under the home directory\'s', async () => {
  const { registrations } = mounted()
  const sleeping = registrations.find(r => r.matcher?.['command'] === 'orchestrator-sleeping')!
  const e = { command: 'orchestrator-sleeping', args: '' }
  const empty = fakeDollar()
  empty.env['CLAUDE_CONFIG_DIR'] = ''
  empty.files.set(`${HOME}/.claude/commands/orchestrator-sleeping.md`, MARKED)
  expect(await sleeping.handler(empty.dollar, e, async (x: unknown) => ({ passed: x }))).toEqual({ text: 'Sleeping orchestrators: none.' })
})

test('sleeping lists each sleeping orchestrator, or says none, or says the record is unreadable', () => {
  const records = parseSleeping(JSON.stringify([
    { name: 'Orch: alpha', brief: '/p/briefs/succession-brief.md', dir: '/p', model: 'a-model', effort: '', slept: '2026-10-13T10:00:00Z', prs: ['forge/o/app#7 feat/x'], checkouts: ['/w/a1'] },
    { name: 'Orch: beta', brief: '/q/b.md', dir: '/q', model: 'a-model', effort: 'high', slept: '2026-10-13T11:00:00Z', prs: [], checkouts: [] },
  ]))
  // One field per line, indented, the labels bold and padded to the longest; a blank line
  // between two records.
  expect(sleepingText(records, '/s/sleeping.json')).toBe([
    'Sleeping orchestrators (2):',
    '  **name**                Orch: alpha',
    '  **slept since**         2026-10-13T10:00:00Z',
    '  **directory**           /p',
    '  **open pull requests**  forge/o/app#7 feat/x',
    '  **brief**               /p/briefs/succession-brief.md',
    '',
    '  **name**                Orch: beta',
    '  **slept since**         2026-10-13T11:00:00Z',
    '  **directory**           /q',
    '  **open pull requests**  none',
    '  **brief**               /q/b.md',
  ].join('\n'))
  expect(sleepingText(parseSleeping('[]'), '/s/sleeping.json')).toBe('Sleeping orchestrators: none.')
  expect(sleepingText(parseSleeping('not json'), '/s/sleeping.json')).toBe('The sleeping record /s/sleeping.json cannot be read: repair or remove it.')
  expect(parseSleeping('{"name":"Orch: x"}')).toBeNull()
})

test('sleeping answers the list from the state directory, and passes drop on to the markdown command', async () => {
  const { registrations } = mounted()
  const sleeping = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-sleeping')!
  const fx = fakeDollar()
  fx.env['ORCHESTRATOR_STATE_DIR'] = `${HOME}/state`
  fx.files.set(`${HOME}/state/sleeping.json`, JSON.stringify([{ name: 'Orch: alpha', brief: '/p/b.md', dir: '/p', slept: '2026-10-13T10:00:00Z', prs: [] }]))
  const passed = async (x: unknown) => ({ passed: x })
  expect(await sleeping.handler(fx.dollar, { command: 'orchestrator:orchestrator-sleeping', args: '' }, passed)).toEqual({ text: [
    'Sleeping orchestrators (1):',
    '  **name**                Orch: alpha',
    '  **slept since**         2026-10-13T10:00:00Z',
    '  **directory**           /p',
    '  **open pull requests**  none',
    '  **brief**               /p/b.md',
  ].join('\n') })
  const drop = { command: 'orchestrator:orchestrator-sleeping', args: 'drop Orch: alpha' }
  expect(await sleeping.handler(fx.dollar, drop, passed)).toEqual({ passed: drop })
  // No record at all: nobody sleeps, said as that.
  const bare = fakeDollar()
  expect(await sleeping.handler(bare.dollar, { command: 'orchestrator:orchestrator-sleeping', args: '' }, passed)).toEqual({ text: 'Sleeping orchestrators: none.' })
})

test('status answers the store read through its own fs calls, dropping the stale row', async () => {
  const { registrations } = mounted()
  const status = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-status')!
  const fx = fakeDollar()
  fx.files.set(`${SESSIONS}/hot`, JSON.stringify(row({ name: 'Agent: hot', context_percent: 85 })) + '\n')
  fx.files.set(`${SESSIONS}/gone`, JSON.stringify(row({ name: 'Agent: gone', updated_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() })) + '\n')
  fx.files.set(`${SESSIONS}/torn`, 'caught mid-write')
  const answer = await status.handler(fx.dollar, { command: 'orchestrator:orchestrator-status', args: '' })
  expect(answer).toEqual({ text: [
    'Live sessions (1), most urgent first:',
    '  name        role    context  last measured',
    '  Agent: hot  worker      85%  now            past the gate',
  ].join('\n') })
  // An absent store is no failure: nothing was ever written.
  const bare = fakeDollar()
  expect(await status.handler(bare.dollar, { command: 'orchestrator:orchestrator-status', args: '' })).toEqual({ text: 'Live sessions: none measured yet.' })
})

test('an orchestrator reads its own orchestration alone, through the Skill tool as at the typed command', async () => {
  const status = mounted().registrations.find(r => r.matcher?.['command'] === 'orchestrator:status')!
  const [skill] = hooksOn(capture<World>(registerStatusSkill), 'skill.prompt')
  const fx = fakeDollar()
  fx.env['ITERM_SESSION_ID'] = 'w0t0p0:MINE'
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify({ ...row({ role: 'orchestrator', name: 'Orch: mine', context_percent: 5 }), tty: '/dev/ttys001' }) + '\n')
  fx.files.set(`${SESSIONS}/s-worker`, JSON.stringify(row({ name: 'Agent: mine', context_percent: 85 })) + '\n')
  fx.files.set(`${SESSIONS}/s-else`, JSON.stringify(row({ name: 'Agent: of another orchestration' })) + '\n')
  fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys001.jsonl`, [
    { tab_id: 'a', tty: '/dev/ttys002', owner: 'MINE' },
    { tab_id: 'b', tty: '/dev/ttys003', owner: 'MINE' },
    { tab_id: 'c', tty: '/dev/ttys004', owner: 'SOMEONE' },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
  for (const [pid, tty, sessionId, name] of [['202', 'ttys002', 's-worker', 'Agent: mine'], ['203', 'ttys003', 's-first', 'Agent: first turn'], ['204', 'ttys004', 's-else', 'Agent: of another orchestration']] as const) {
    fx.onTty[tty] = pid
    fx.files.set(`${HOME}/.claude/sessions/${pid}.json`, JSON.stringify({ sessionId, name, status: 'busy' }))
  }
  const own = [
    'Live sessions (3), most urgent first:',
    '  name               role          context  last measured',
    '  Agent: mine        worker            85%  now               past the gate',
    '  Orch: mine         orchestrator       5%  now',
    '  Agent: first turn  worker           busy  not measured yet',
  ].join('\n')
  expect(await status.handler(fx.dollar, { command: 'orchestrator:status', args: '' })).toEqual({ text: own })
  // The model's own call expands the command's text without running the command: the same answer.
  expect(skill?.matcher).toEqual({ skill: 'orchestrator:status' })
  const read = async () => skill!.handler(fx.dollar, { skill: 'orchestrator:status', text: 'THE STEPS' }, (async () => ({ text: 'THE STEPS' })) as never)
  expect(await read()).toEqual({ text: expect.stringContaining(`\n${own}\n`) })
  // No worker of its own: its own line alone.
  fx.files.delete(`${HOME}/.claude/claude-orchestrator/chains/ttys001.jsonl`)
  expect(await status.handler(fx.dollar, { command: 'orchestrator:status', args: '' })).toEqual({ text: [
    'Live sessions (1), most urgent first:',
    '  name        role          context  last measured',
    '  Orch: mine  orchestrator       5%  now',
  ].join('\n') })
})

test('status lists the orchestrator on another machine whose row this one received', async () => {
  const { registrations } = mounted()
  const status = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-status')!
  const fx = fakeDollar()
  fx.files.set(`${HOME}/.claude/claude-orchestrator/store/remote-rows/Orch__far`, JSON.stringify({
    name: 'Orch: far', role: 'orchestrator', context_tokens: 120000, context_percent: 12, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: new Date().toISOString(), machine: 'bench-mac',
  }) + '\n')
  expect(await status.handler(fx.dollar, { command: 'orchestrator:orchestrator-status', args: '' })).toMatchObject({ text: expect.stringContaining('Orch: far') })
})

test('status lists the orchestrator whose row is still in the earlier releases\' directory', async () => {
  const { registrations } = mounted()
  const status = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-status')!
  const fx = fakeDollar()
  fx.files.set(`${HOME}/.claude/claude-orchestrator/store/remote/Orch__earlier`, JSON.stringify({
    name: 'Orch: earlier', role: 'orchestrator', context_tokens: 120000, context_percent: 12, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: new Date().toISOString(), machine: 'bench-mac',
  }) + '\n')
  expect(await status.handler(fx.dollar, { command: 'orchestrator:orchestrator-status', args: '' })).toMatchObject({ text: expect.stringContaining('Orch: earlier') })
})

test('status reads no temporary file as a row: a write in flight is no second session', async () => {
  const { registrations } = mounted()
  const status = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-status')!
  const fx = fakeDollar()
  fx.files.set(`${SESSIONS}/live`, JSON.stringify({ ...row({ name: 'Agent: live' }), pid: '501' }) + '\n')
  fx.files.set(`${SESSIONS}/live.tmp-1-abcdef`, JSON.stringify({ ...row({ name: 'Agent: in flight' }), pid: '501' }) + '\n')
  fx.alive = ['501']
  expect(await status.handler(fx.dollar, { command: 'orchestrator:orchestrator-status', args: '' })).toEqual({ text: [
    'Live sessions (1), most urgent first:',
    '  name         role    context  last measured',
    '  Agent: live  worker      30%  now',
  ].join('\n') })
})

test('agents answers the agent rows alone', async () => {
  const { registrations } = mounted()
  const agents = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-workers')!
  const fx = fakeDollar()
  fx.files.set(`${SESSIONS}/agent`, JSON.stringify(row({ role: 'worker', name: 'Agent: belt-p3' })) + '\n')
  fx.files.set(`${SESSIONS}/coord`, JSON.stringify(row({ role: 'coordinator', name: 'Coord: main' })) + '\n')
  const answer = await agents.handler(fx.dollar, { command: 'orchestrator:orchestrator-workers', args: '' })
  expect(answer).toEqual({ text: [
    'Workers (1), most urgent first:',
    '  name            role    context  last measured',
    '  Agent: belt-p3  worker      30%  now',
  ].join('\n') })
  const bare = fakeDollar()
  expect(await agents.handler(bare.dollar, { command: 'orchestrator:orchestrator-workers', args: '' })).toEqual({ text: 'Workers: none running.' })
})

test('agents lists a live agent no measure has written yet, beside the measured ones', async () => {
  const { registrations } = mounted()
  const agents = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-workers')!
  const fx = fakeDollar()
  const HOSTS = `${HOME}/.claude/sessions`
  fx.files.set(`${SESSIONS}/s-measured`, JSON.stringify(row({ role: 'worker', name: 'Agent: belt-p3' })) + '\n')
  // The measured agent's own record: its row already lists it, never twice.
  fx.files.set(`${HOSTS}/101.json`, JSON.stringify({ sessionId: 's-measured', name: 'Agent: belt-p3', status: 'idle' }))
  // In its first turn: no row yet, the host's record names it.
  fx.files.set(`${HOSTS}/102.json`, JSON.stringify({ sessionId: 's-first-turn', name: '"Agent: alert lists"', status: 'busy' }))
  // Not an agent, a dead agent, and a record that is no record: none listed.
  fx.files.set(`${HOSTS}/103.json`, JSON.stringify({ sessionId: 's-orch', name: 'Orch: main', status: 'idle' }))
  fx.files.set(`${HOSTS}/104.json`, JSON.stringify({ sessionId: 's-dead', name: 'Agent: gone', status: 'idle' }))
  fx.files.set(`${HOSTS}/105.json`, 'caught mid-write')
  fx.files.set(`${HOSTS}/notes.txt`, 'not a record')
  fx.alive = ['101', '102', '103', '105']
  const answer = await agents.handler(fx.dollar, { command: 'orchestrator:orchestrator-workers', args: '' })
  expect(answer).toEqual({ text: [
    'Workers (2), most urgent first:',
    '  name                role    context  last measured',
    '  Agent: belt-p3      worker      30%  now',
    '  Agent: alert lists  worker     busy  not measured yet',
  ].join('\n') })
  // The same agent alone, before its first measure: never « none running ».
  fx.files.delete(`${SESSIONS}/s-measured`)
  fx.alive = ['102']
  expect(await agents.handler(fx.dollar, { command: 'orchestrator:orchestrator-workers', args: '' })).toEqual({ text: [
    'Workers (1), most urgent first:',
    '  name                role    context  last measured',
    '  Agent: alert lists  worker     busy  not measured yet',
  ].join('\n') })
})

test('status keeps the live rows beside a dead pid, and every row when ps fails', async () => {
  const { registrations } = mounted()
  const status = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-status')!
  const fx = fakeDollar()
  fx.files.set(`${SESSIONS}/live`, JSON.stringify({ ...row({ name: 'Agent: live' }), pid: '501' }) + '\n')
  fx.files.set(`${SESSIONS}/dead`, JSON.stringify({ ...row({ name: 'Agent: dead' }), pid: '99999' }) + '\n')
  fx.alive = ['501']
  expect(await status.handler(fx.dollar, { command: 'orchestrator:orchestrator-status', args: '' })).toEqual({ text: [
    'Live sessions (1), most urgent first:',
    '  name         role    context  last measured',
    '  Agent: live  worker      30%  now',
  ].join('\n') })
  // A ps that fails knows of no death: both rows stay listed, neither hidden.
  fx.psFails = true
  expect(await status.handler(fx.dollar, { command: 'orchestrator:orchestrator-status', args: '' })).toEqual({ text: [
    'Live sessions (2), most urgent first:',
    '  name         role    context  last measured',
    '  Agent: live  worker      30%  now',
    '  Agent: dead  worker      30%  now',
  ].join('\n') })
})

test('agents still lists an agent in its first turn when ps fails', async () => {
  const { registrations } = mounted()
  const agents = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-workers')!
  const fx = fakeDollar()
  fx.files.set(`${HOME}/.claude/sessions/102.json`, JSON.stringify({ sessionId: 's-first-turn', name: 'Agent: first turn', status: 'busy' }))
  fx.alive = ['102']
  fx.psFails = true
  expect(await agents.handler(fx.dollar, { command: 'orchestrator:orchestrator-workers', args: '' })).toEqual({ text: [
    'Workers (1), most urgent first:',
    '  name               role    context  last measured',
    '  Agent: first turn  worker     busy  not measured yet',
  ].join('\n') })
})

test('progress answers the records this session registered, under the side-read bound', async () => {
  const { registrations } = mounted()
  const progress = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-progress')!
  const fx = fakeDollar()
  fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '50'
  const record = `${HOME}/belt/dispatch.jsonl`
  fx.files.set(record, [
    '{"id":1,"opened":"2026-10-07T10:00:00Z","class":"feature","tier":"deep","label":"Belt the parser","rounds":1,"state":"closed","verdict":"approved","cascade":false}',
    '{"id":2,"opened":"2026-10-08T10:00:00Z","class":"feature","tier":"light","label":"Add the retry knob","rounds":2,"state":"open","verdict":"","cascade":false}',
    '',
  ].join('\n'))
  fx.files.set(`${RECORDS}/s-one`, `${record}\n`)
  const answer = await progress.handler(fx.dollar, { command: 'orchestrator:orchestrator-progress', args: '' })
  expect(answer).toEqual({
    text: [
      'open: Add the retry knob (row 2)',
      'dispatches=2 closed=1 rounds_avg=1.5',
    ].join('\n'),
  })
  // No registry file: no record this session touched, said as that and nothing else.
  const bare = fakeDollar()
  expect(await progress.handler(bare.dollar, { command: 'orchestrator:orchestrator-progress', args: '' })).toEqual({ text: 'no dispatch record registered' })
})

test('the registry is read under the state override, and under the config dir without it', async () => {
  // The registry's writer — the launcher's dispatch tool — resolves ORCHESTRATOR_STATE_DIR
  // before the config dir, the resolution the shell pipeline always had; the module's
  // reader resolves the same root or the override silences /orchestrator:progress forever
  // (the reviewed boundary this wiring closes). The module's own artifacts — the store,
  // the log — stay config-dir-bound: no surviving script shares them.
  const { registrations } = mounted()
  const progress = registrations.find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-progress')!
  const record = `${HOME}/belt/dispatch.jsonl`
  const rows = [
    '{"id":1,"opened":"2026-10-07T10:00:00Z","class":"feature","tier":"deep","label":"Belt the parser","rounds":1,"state":"closed","verdict":"approved","cascade":false}',
    '{"id":2,"opened":"2026-10-08T10:00:00Z","class":"feature","tier":"light","label":"Add the retry knob","rounds":2,"state":"open","verdict":"","cascade":false}',
    '',
  ].join('\n')
  const expected = { text: ['open: Add the retry knob (row 2)', 'dispatches=2 closed=1 rounds_avg=1.5'].join('\n') }
  // The override set: the registry is found under it...
  const over = fakeDollar()
  over.env['ORCHESTRATOR_STATE_DIR'] = `${HOME}/elsewhere`
  over.files.set(record, rows)
  over.files.set(`${HOME}/elsewhere/records/s-one`, `${record}\n`)
  expect(await progress.handler(over.dollar, { command: 'orchestrator:orchestrator-progress', args: '' })).toEqual(expected)
  // ...and a registry the config dir still holds answers nothing under it.
  const orphaned = fakeDollar()
  orphaned.env['ORCHESTRATOR_STATE_DIR'] = `${HOME}/elsewhere`
  orphaned.files.set(record, rows)
  orphaned.files.set(`${RECORDS}/s-one`, `${record}\n`)
  expect(await progress.handler(orphaned.dollar, { command: 'orchestrator:orchestrator-progress', args: '' })).toEqual({ text: 'no dispatch record registered' })
  // The override absent: the config dir's own registry answers, the branch every plain
  // install walks.
  const plain = fakeDollar()
  plain.files.set(record, rows)
  plain.files.set(`${RECORDS}/s-one`, `${record}\n`)
  expect(await progress.handler(plain.dollar, { command: 'orchestrator:orchestrator-progress', args: '' })).toEqual(expected)
})

test('a handler that cannot read falls back to the markdown command and is said', async () => {
  // The net every registration chains inline: a command whose reader fails is
  // skipped, its catch lets the markdown command run as it always did, and the
  // failure lands in the module's log — the person keeps a working command.
  // The failed noun here is the session's own id (the progress handler's first
  // read), with env still answering: a failed env would take the log's own
  // path with it, and the net's word is exactly what must survive that.
  const progress = hooksOn(capture<World>(registerCommands), 'command.run').find(r => r.matcher?.['command'] === 'orchestrator:orchestrator-progress')!
  const net: CatchHook<World, Run> = progress.net ?? (async () => undefined)
  const fx = fakeDollar({ failSession: true })
  const e = { command: 'orchestrator:orchestrator-progress', args: '' }
  let answered: unknown = null
  await assertRejects(progress.handler(fx.dollar, e, noNext))
  // The real next is a function the engine decorates (called, error), so the
  // fake is built the same way: a callable with the fields, never a spread,
  // which would leave an object no chain can call.
  const through = async (x: unknown) => { answered = { passed: x }; return answered }
  const next = Object.assign(through, { called: false, error: { kind: 'failure', message: 'session noun unavailable' } })
  const netAnswer = await net(fx.dollar, e, next)
  expect(netAnswer).toEqual({ passed: e })
  expect(fx.written.some(l => l.includes('| commands |') && l.includes('session noun unavailable'))).toBe(true)
})

async function assertRejects(work: Promise<unknown>): Promise<void> {
  try {
    await work
  } catch {
    return
  }
  throw new Error('the handler was expected to reject')
}

// --- the engine entry ----------------------------------------------------------------------

// The engine entry, the kit's own way: the test's on carries the mocked world
// beneath the plugins (mock.env answers the handler's $.env.get; the kit has
// no fs noun, and the reader's own catch reads that as an absent store), so
// the run reaches the module's hook through the real chain — the matcher
// selects it, it answers { text } without calling next, and no bottom is
// needed: no model turn, no markdown body, the answer is the handler's own.
const ENGINE_ANSWERS: [command: string, text: string][] = [
  ['orchestrator-status', 'Live sessions: none measured yet.'],
  ['orchestrator-workers', 'Workers: none running.'],
  ['orchestrator-sleeping', 'Sleeping orchestrators: none.'],
  ['orchestrator-progress', 'no dispatch record registered'],
]
for (const [command, text] of ENGINE_ANSWERS) {
  test(`/${command} answers through the engine without a model turn`, async ($, on) => {
    mock.env(on, { CLAUDE_CONFIG_DIR: '/tmp/h' })
    on('session.id', () => ({ value: 's-engine' }))
    const answer = await $.command.run({ command: `orchestrator:${command}`, args: '' })
    expect(answer).toEqual({ text })
  })
  // The plugin's own command, by its file's name: `/orchestrator:status` since 0.82.0.
  const file = command.replace(/^orchestrator-/, '')
  test(`/orchestrator:${file} answers through the engine without a model turn`, async ($, on) => {
    mock.env(on, { CLAUDE_CONFIG_DIR: '/tmp/h' })
    on('session.id', () => ({ value: 's-engine' }))
    expect(await $.command.run({ command: `orchestrator:${file}`, args: '' })).toEqual({ text })
  })
}
