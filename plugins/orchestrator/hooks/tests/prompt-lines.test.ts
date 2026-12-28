// hooks/tests/prompt-lines.test.ts
import { expect, test } from 'claude-code/testing'
import { versionAnnouncement, beatReload, register as registerGuards } from '../guards.ts'
import { register as registerGauge, driftAnnouncement } from '../gauge.ts'
import { logLineOf, blockOf, disk } from './fakes.ts'
import { capture, hooksOn, hostOf, type Captured } from '../../core/capture.ts'
import type { Events, Host, Noun } from '../../core/host.ts'

type World = Host<Noun>
type Prompt = Events['prompt.submit']

// The wiring half. prompt.submit's input carries no transcript path (the
// settings hook's payload did), so the gate finds the transcript the gauge's
// own way, by session id under the projects directory, and reads the session's
// name through the same seams the module does: the process table for the launch
// name, the transcript's blocks for a rename. The fake spells those seams the
// way session-name.test.ts and the band test fake theirs.
const HOME = '/tmp/h'
const TRANSCRIPT = `${HOME}/.claude/projects/-a-project/s-gate.jsonl`
const MEASURE = `${HOME}/.claude/claude-orchestrator/measure/s-gate.json`

// The transcript of a session a turn has answered; the rename on the last line
// is padded — the unmeasured test below reads the session's name from it alone.
const ANSWERED_RENAMED = [
  '{"type":"assistant","message":{"role":"assistant","content":"an answer"}}',
  '{"type":"custom-title","customTitle":"  Agent: padded  "}',
].join('\n') + '\n'

const MEASURED_84 = JSON.stringify({
  context_tokens: 84000, context_window: 100000, context_percent: 84, model: 'a-model', updated_at: 't',
})

type Setup = {
  transcript?: string
  measure?: string
  env?: Record<string, string>
  noTty?: boolean
  noLaunchName?: boolean
  launchName?: string
  noSession?: boolean
  root?: string
  installed?: string
  // What `diff -rq` over two installed commits answers; by default a runtime file changed.
  diff?: { exitCode: number; stdout: string }
  // What the installed launcher's home-reload answers; by default it succeeds.
  reload?: { exitCode: number; stdout: string; stderr: string }
  // His words holding the succession of `Orch: belt`.
  hold?: string
  // The commit a module of the session, since replaced, already asked a reload for.
  asked?: string
  // The one chain on the disk, as the launcher writes it.
  chain?: string
}

function fakeDollar(setup: Setup): { dollar: World; written: string[]; ran: string[][]; commands: string[] } {
  const written: string[] = []
  // The host's commands the hooks asked for.
  const commands: string[] = []
  // Every other command the hooks ran, as argv.
  const ran: string[][] = []
  const env: Record<string, string> = { HOME, ORCHESTRATOR_HOST_CLI: '/usr/local/bin/host', ...(setup.env ?? {}) }
  const succession = `${HOME}/.claude/claude-orchestrator/succession`
  const chains = `${HOME}/.claude/claude-orchestrator/chains`
  const dollar = hostOf({
    session: {
      id: async () => {
        if (setup.noSession) throw new Error('no session id')
        return 's-gate'
      },
    },
    // The plugin's directory comes from the engine, never from the
    // environment: the module's environment carries no CLAUDE_PLUGIN_ROOT.
    plugin: { root: setup.root ?? '/plugins/orch-root' },
    env: { get: async (name: string) => env[name] },
    fs: {
      read: async (p: string) => {
        if (p === MEASURE) {
          if (setup.measure === undefined) throw new Error('ENOENT')
          return setup.measure
        }
        if (p === '/cfg/deploys/lounisbou/installed.json' && setup.installed !== undefined) return setup.installed
        if (p.includes('/store/reloads/') && setup.asked !== undefined) return `${setup.asked}\n`
        if (p === `${chains}/ttys009.jsonl` && setup.chain !== undefined) return setup.chain
        if (p === `${succession}/Orch: belt.hold.json` && setup.hold !== undefined) return JSON.stringify({ v: 1, words: setup.hold, at: 'T' })
        throw new Error(`unread: ${p}`)
      },
      write: async () => undefined,
      stat: async (p: string) => {
        if (p === TRANSCRIPT && setup.transcript !== undefined) {
          return { kind: 'file' as const, size: setup.transcript.length }
        }
        throw new Error('ENOENT')
      },
      list: async (p: string) => (
        p === `${HOME}/.claude/projects`
          ? [{ name: '-a-project', kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }]
          : p === succession && setup.hold !== undefined
            ? [{ name: 'Orch: belt.hold.json', kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false }]
            : p === chains && setup.chain !== undefined
              ? [{ name: 'ttys009.jsonl', kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false }]
              : []
      ),
      exists: async (p: string) => p === TRANSCRIPT && setup.transcript !== undefined,
    },
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) {
          written.push(line)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        const block = blockOf(argv, () => setup.transcript ?? '')
        if (block !== null) return { exitCode: 0, stdout: block, stderr: '' }
        if (argv[0] === 'sh') {
          // selfTty's seed: a controlling tty, or none for a headless run.
          return { exitCode: 0, stdout: setup.noTty ? '123 ??\n' : '123 ttys001\n', stderr: '' }
        }
        if (argv[1] === '-t') {
          // The session's own process, as the listing prints it.
          return { exitCode: 0, stdout: setup.noLaunchName ? '  501 host\n' : `  501 host --name ${setup.launchName ?? 'Agent: belt'}\n`, stderr: '' }
        }
        if (argv[0] === 'ps') return { exitCode: 0, stdout: '1 ??\n', stderr: '' }
        ran.push([...argv].map(String))
        if (argv.at(-1) === 'home-reload' && setup.reload !== undefined) return setup.reload
        if (argv[0] === 'diff') {
          const own = String(argv.at(-2))
          return { stderr: '', ...(setup.diff ?? { exitCode: 1, stdout: `Files ${own}/orchestrator/hooks/guards.ts and ${String(argv.at(-1))}/orchestrator/hooks/guards.ts differ\n` }) }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
    command: { run: async (asked: { command: string }) => { commands.push(asked.command); return {} } },
  })
  return { dollar, written, ran, commands }
}

// The hooks the guards register; their .catch nets are kept apart — the body's own catch is what
// the wiring tests.
function mounted(): Array<Captured<World>> {
  return capture<World>(on => registerGuards(on))
}

// The turn's end, as the guards' own hook on it takes it.
async function complete(hooks: ReadonlyArray<Captured<World>>, dollar: World, e: { agentId?: string; reason?: string } = {}) {
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, e, async x => x)
}

async function submit(hooks: ReadonlyArray<Captured<World>>, dollar: World, e: Prompt = { text: 'go', origin: { kind: 'user' } }) {
  const box: { seen: Prompt | null } = { seen: null }
  await hooksOn(hooks, 'prompt.submit').at(-1)!.handler(dollar, e, async (x: Prompt) => { box.seen = x; return x })
  if (box.seen === null) throw new Error('the prompt was not passed on')
  return box.seen
}

test('below the gate the prompt passes on untouched, context included', async () => {
  const { dollar } = fakeDollar({
    transcript: ANSWERED_RENAMED,
    measure: JSON.stringify({ context_tokens: 42000, context_window: 100000, context_percent: 42, model: 'a-model', updated_at: 't' }),
  })
  const e = { text: 'go', wait: false, origin: { kind: 'user' }, context: ['a prior block'] }
  const seen = await submit(mounted(), dollar, e)
  expect(seen).toBe(e)
})

test('an unmeasured session past its first turn is told nothing', async () => {
  const { dollar } = fakeDollar({ transcript: ANSWERED_RENAMED, noLaunchName: true })
  const seen = await submit(mounted(), dollar)
  expect(seen).toMatchObject({ text: 'go' })
  expect(seen.context).toBeUndefined()
})

test('a session whose first prompt this is stays silent', async () => {
  // No measure file and no transcript at all: the tap has not rendered for this
  // session yet, which is not a failure it reports.
  const { dollar } = fakeDollar({})
  const seen = await submit(mounted(), dollar)
  expect(seen).toMatchObject({ text: 'go' })
  expect(seen.context).toBeUndefined()
})

test('a handler that fails lets the prompt through and logs one line', async () => {
  const { dollar, written } = fakeDollar({ transcript: ANSWERED_RENAMED, measure: MEASURED_84, noSession: true })
  const e = { text: 'go', wait: false, origin: { kind: 'user' } }
  expect(await submit(mounted(), dollar, e)).toBe(e)
  expect(written.length).toBe(1)
  expect(written[0]).toContain('| guards |')
})

test('a model drift the gauge measured rides the next prompt to the model, once, whatever the role', async () => {
  const measure = hooksOn(capture<World>(registerGauge), 'session.measure').at(-1)!.handler
  let model = 'a-model'
  const g = hostOf({
    ...disk(),
    session: { usage: async () => ({ context: { tokens: 1, window: 2, percent: 3 } }), model: async () => model, id: async () => 's-gate' },
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    ui: { toast: () => undefined, invalidate: () => undefined },
  })
  // The gauge reads the figures from $.session.usage, not from the event.
  const measured = { context: { window: 2 } }
  await measure(g, measured, async (x: unknown) => x)
  model = 'another-model'
  await measure(g, measured, async (x: unknown) => x)
  // A session with no role at all is still told.
  const { dollar } = fakeDollar({ noLaunchName: true })
  const handlers = mounted()
  const seen = await submit(handlers, dollar)
  expect(seen.context).toEqual([driftAnnouncement('another-model', 'a-model')])
  expect((await submit(handlers, dollar)).context).toBeUndefined()
})

// The newer installed commit, on the gate's channel: the plugin's own root names the commit the
// session runs, the deploy's state file the one installed.
const RUNNING = 'a'.repeat(40)
const INSTALLED = 'b'.repeat(40)
const DEPLOYED = `/cfg/deploys/lounisbou/${RUNNING}/plugins/orchestrator`
const installedState = (...history: string[]): string => JSON.stringify({
  version: 1, repo: 'owner/name', marketplace: 'lounisbou', history: history.map(commit => ({ commit, at: '2026-01-01T00:00:00Z' })), skipped: [], pending: false, plugins: {},
})

// An orchestrator's generation that has lived, by its context, below the gate.
const LIVED = JSON.stringify({ context_tokens: 170000, context_window: 1000000, context_percent: 17, model: 'a-model', updated_at: 't' })
const YOUNG = JSON.stringify({ context_tokens: 40000, context_window: 1000000, context_percent: 4, model: 'a-model', updated_at: new Date().toISOString(), start: { tokens: 1, at: new Date().toISOString(), brief: null, brief_bytes: null } })

// The operator, 2026-12-01, of the sessions left on a version a deploy had replaced: « on peut pas déclencher
// automatiquement les reload-plugins même ? ». The host runs the reload once the session is idle.
test("a newer installed commit is loaded by a reload asked at the turn's end, once a commit, whatever the session's role", async () => {
  for (const launchName of ['Coord: belt', 'Orch: belt', 'Audit: belt']) {
    const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName, measure: LIVED }
    const { dollar, commands, written } = fakeDollar(setup)
    const handlers = mounted()
    expect((await submit(handlers, dollar)).context).toBeUndefined()
    expect(commands).toEqual([])
    // A subagent's turn end asks nothing: the session's own does.
    await complete(handlers, dollar, { agentId: 'a-sub' })
    expect(commands).toEqual([])
    // Nor a turn dead on an API error: the reload would end the relaunch's timer.
    await complete(handlers, dollar, { reason: 'error' })
    expect(commands).toEqual([])
    await complete(handlers, dollar)
    await complete(handlers, dollar)
    expect(commands).toEqual(['reload-plugins'])
    expect(written.some(line => line.includes(`reload asked: commit ${INSTALLED.slice(0, 7)} of the plugins is installed and this session runs ${RUNNING.slice(0, 7)}`))).toBe(true)
  }
})

// Seen 2026-12-23: a session of no role, open since the day before, still ran the module of that day: what was fixed
// for the sessions of no role reached none already open.
test('a session of no role loads a newer installed commit at its turn end too, told nothing, and reloads no home server', async () => {
  const { dollar, commands, ran } = fakeDollar({ root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Fix the login bug' })
  const handlers = mounted()
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  await complete(handlers, dollar)
  await complete(handlers, dollar)
  expect(commands).toEqual(['reload-plugins'])
  expect(ran.filter(argv => argv.includes('home-reload'))).toEqual([])
  // A reload that left the module in place is not said to it.
  expect((await submit(handlers, dollar)).context).toBeUndefined()
})

// The bugs-bot agent is a worker by its name and ends at no merge: spawned --resident, its chain entry says so.
test('a worker spawned resident is reloaded at its turn end as a newer commit is installed, any other worker is not', async () => {
  const entry = (resident: boolean) => `{"tab_id": "9", "tty": "/dev/ttys001", "owner": "S-LAUNCHER"${resident ? ', "resident": true' : ''}}\n`
  for (const [chain, asked] of [[entry(true), ['reload-plugins']], [entry(false), []]] as const) {
    const { dollar, commands } = fakeDollar({ root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Agent: Demo Bugs', chain })
    const handlers = mounted()
    await submit(handlers, dollar, { text: 'the wait ended', origin: { kind: 'task-notification' } })
    await complete(handlers, dollar)
    expect(commands).toEqual([...asked])
  }
})

test('a reload that left the module in place is told at the next prompt, once, and the next commit is asked again', async () => {
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt', measure: LIVED }
  const { dollar, commands } = fakeDollar(setup)
  const handlers = mounted()
  await submit(handlers, dollar)
  await complete(handlers, dollar)
  expect((await submit(handlers, dollar)).context).toEqual([versionAnnouncement({ own: RUNNING, installed: INSTALLED })])
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  const next = 'c'.repeat(40)
  setup.installed = installedState(next, INSTALLED, RUNNING)
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  await complete(handlers, dollar)
  expect(commands).toEqual(['reload-plugins', 'reload-plugins'])
})

test('a commit a replaced module already asked a reload for is told, and not asked again', async () => {
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Orch: belt', measure: LIVED, asked: INSTALLED }
  const { dollar, commands } = fakeDollar(setup)
  const handlers = mounted()
  const seen = (await submit(handlers, dollar)).context ?? []
  expect(seen).toEqual([versionAnnouncement({ own: RUNNING, installed: INSTALLED })])
  expect(seen[0]).toContain('`/reload-plugins` typed in this tab loads it')
  await complete(handlers, dollar)
  expect(commands).toEqual([])
})

// A newer install gives an orchestrator no line, install after install. Once its generation has lived, its home
// servers read the installed conf.
test('a newer installed commit alone gives an orchestrator no line, commit after commit', async () => {
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Orch: belt', measure: LIVED }
  const { dollar, ran } = fakeDollar(setup)
  const handlers = mounted()
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  const next = 'c'.repeat(40)
  setup.installed = installedState(next, INSTALLED, RUNNING)
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toEqual([RELOAD(INSTALLED), RELOAD(next)])
})

test('a young orchestrator generation has no line and reloads no home server until it has lived', async () => {
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Orch: belt', measure: YOUNG }
  const { dollar, ran } = fakeDollar(setup)
  const handlers = mounted()
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toEqual([])
  setup.measure = LIVED
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toEqual([RELOAD(INSTALLED)])
})

test('a reload that fails for an orchestrator is said in the log, and no line is given', async () => {
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Orch: belt', measure: LIVED, reload: { exitCode: 1, stdout: 'home-reload: orch-x not reloaded: no server running\n', stderr: '' } }
  const { dollar, written } = fakeDollar(setup)
  expect((await submit(mounted(), dollar)).context).toBeUndefined()
  expect(written.some(line => line.includes(`the home servers did not all reload ${INSTALLED.slice(0, 7)}'s conf`))).toBe(true)
})

// The home servers read the installed commit's tmux conf when a session sees it: the installed
// commit's own launcher reloads them, the session's older one would read its own conf again.
const RELOAD = (installed: string) => [`/cfg/deploys/lounisbou/${installed}/plugins/orchestrator/skills/iterm-agents/scripts/iterm-agent.sh`, 'home-reload']

test('a session that sees a newer commit has every home server reload that commit\'s conf, once', async () => {
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt' }
  const { dollar, ran } = fakeDollar(setup)
  const handlers = mounted()
  await submit(handlers, dollar)
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toEqual([RELOAD(INSTALLED)])
  await submit(handlers, dollar)
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toHaveLength(1)
})

test('a home reload that fails is said in the log, and the plugins are reloaded all the same', async () => {
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt', reload: { exitCode: 1, stdout: 'home-reload: orch-x not reloaded: no server running\n', stderr: '' } }
  const { dollar, written, commands } = fakeDollar(setup)
  const handlers = mounted()
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  await complete(handlers, dollar)
  expect(commands).toEqual(['reload-plugins'])
  expect(written.some(line => line.includes(`the home servers did not all reload ${INSTALLED.slice(0, 7)}'s conf: home-reload: orch-x not reloaded: no server running`))).toBe(true)
})

test('a session that does not see the newer commit reloads no home server', async () => {
  const { dollar, ran } = fakeDollar({ root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Orch: belt', measure: YOUNG })
  await submit(mounted(), dollar)
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toEqual([])
})

test('a newer commit that changes no runtime file of a loaded plugin asks no reload, the next one that does asks one', async () => {
  const setup: Setup = {
    root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt',
    diff: { exitCode: 1, stdout: `Files /cfg/deploys/lounisbou/${RUNNING}/plugins/orchestrator/README.md and /cfg/deploys/lounisbou/${INSTALLED}/plugins/orchestrator/README.md differ\n` },
  }
  const { dollar, commands } = fakeDollar(setup)
  const handlers = mounted()
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  await complete(handlers, dollar)
  setup.diff = { exitCode: 0, stdout: '' }
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  await complete(handlers, dollar)
  expect(commands).toEqual([])
  const next = 'c'.repeat(40)
  setup.installed = installedState(next, INSTALLED, RUNNING)
  delete setup.diff
  expect((await submit(handlers, dollar)).context).toBeUndefined()
  await complete(handlers, dollar)
  expect(commands).toEqual(['reload-plugins'])
})

test('a comparison that cannot be made asks the reload', async () => {
  const { dollar, commands } = fakeDollar({ root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt', diff: { exitCode: 2, stdout: '' } })
  const handlers = mounted()
  await submit(handlers, dollar)
  await complete(handlers, dollar)
  expect(commands).toEqual(['reload-plugins'])
})

test('a /clear starts the memo over: the new coordinator session sees the newer commit too', async () => {
  const { dollar, ran } = fakeDollar({ root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt' })
  const handlers = mounted()
  await submit(handlers, dollar)
  await submit(handlers, dollar)
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toHaveLength(1)
  dollar.session.id = async () => 's-two'
  await submit(handlers, dollar)
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toHaveLength(2)
})

/*
 * The operator, 2026-12-24, on his rule of 2026-12-07 (one automatic reload every two hours at most a session): « La retirer :
 * une session recharge à sa fin de tour dès qu'une installation change le code qu'elle exécute. Un correctif vaut partout en
 * quelques minutes ; environ 45 rechargements par jour sur ce Mac au lieu de 12, le signe d'échec gardé seulement quand un
 * rechargement rate. » The record of the last reload outlives the module.
 */
test('a reload follows each install, however soon after the last; one that did not load is marked failed and told once, read by the module that follows', async () => {
  const [later, last] = ['c'.repeat(40), 'd'.repeat(40)]
  const record = `${HOME}/.claude/claude-orchestrator/store/reloads/sessions/s-gate`
  const files = new Map<string, string>()
  const setup: Setup = { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt' }
  const { dollar, commands, ran } = fakeDollar(setup)
  const { fs, process } = dollar
  Object.assign(dollar, {
    fs: { ...fs, read: async (p: string) => files.get(p) ?? fs.read(p), write: async (p: string, text: string) => { files.set(p, text) } },
    process: { run: async (argv: readonly string[]) => {
      if (argv[0] === 'mv') files.set(String(argv.at(-1)), files.get(String(argv.at(-2)))!)
      return process.run(argv)
    } },
  })
  const turn = async (hooks: ReadonlyArray<Captured<World>>) => {
    const seen = (await submit(hooks, dollar)).context
    await complete(hooks, dollar)
    return seen
  }
  await turn(mounted())
  expect(commands).toEqual(['reload-plugins'])
  expect(files.get(record)).toMatch(new RegExp(`^${INSTALLED} \\S+ ${RUNNING}\n$`))
  // The reload loaded it; another install follows at once: asked at that turn's end, the homes reloaded, nothing told.
  Object.assign(dollar, { plugin: { root: `/cfg/deploys/lounisbou/${INSTALLED}/plugins/orchestrator` } })
  setup.installed = installedState(later, INSTALLED, RUNNING)
  const second = mounted()
  expect(await turn(second)).toBeUndefined()
  expect(commands).toHaveLength(2)
  expect(ran.filter(argv => argv.at(-1) === 'home-reload')).toHaveLength(2)
  // The module is still there: the reload loaded nothing. Told once, and the same commit is not asked again.
  expect(await turn(second)).toEqual([versionAnnouncement({ own: INSTALLED, installed: later })])
  expect(files.get(record)).toMatch(/ failed\n$/)
  expect(await turn(second)).toBeUndefined()
  expect(commands).toHaveLength(2)
  // A later install is asked in its turn: the failure before it holds nothing back.
  setup.installed = installedState(last, later, INSTALLED, RUNNING)
  expect(await turn(second)).toBeUndefined()
  expect(commands).toHaveLength(3)
  expect(files.get(record)).toMatch(new RegExp(`^${last} \\S+ ${INSTALLED}\n$`))
  // A module that follows, still short of the commit the record says was asked: the failure is read there, and nothing asked.
  expect(await turn(mounted())).toEqual([versionAnnouncement({ own: INSTALLED, installed: last })])
  expect(commands).toHaveLength(3)
  expect(files.get(record)).toMatch(/ failed\n$/)
  // An idle session: a beat after the one that asked, the module still there marks the failure.
  files.delete(record)
  mounted()
  await beatReload(dollar as Parameters<typeof beatReload>[0])
  expect(commands).toHaveLength(4)
  expect(files.get(record)).not.toMatch(/failed/)
  await beatReload(dollar as Parameters<typeof beatReload>[0])
  expect(commands).toHaveLength(4)
  expect(files.get(record)).toMatch(/ failed\n$/)
})

// The host lets the timers of a replaced copy of the module run until its hooks in flight settle: a subagent at work.
test('a copy replaced by a reload decides none: no failure marked, nothing asked', async () => {
  const record = `${HOME}/.claude/claude-orchestrator/store/reloads/sessions/s-gate`
  const files = new Map<string, string>()
  const { dollar, commands } = fakeDollar({ root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Coord: belt' })
  const { fs, process } = dollar
  Object.assign(dollar, {
    fs: { ...fs, read: async (p: string) => files.get(p) ?? fs.read(p), write: async (p: string, text: string) => { files.set(p, text) } },
    process: { run: async (argv: readonly string[]) => {
      if (argv[0] === 'mv') files.set(String(argv.at(-1)), files.get(String(argv.at(-2)))!)
      return process.run(argv)
    } },
  })
  const hooks = mounted()
  const start = (root: string) => hooksOn(hooks, 'session.start').at(-1)!.handler({ ...dollar, plugin: { root } }, { cwd: '/' }, async (x: unknown) => x)
  await start(DEPLOYED)
  await beatReload(dollar as Parameters<typeof beatReload>[0])
  expect(commands).toHaveLength(1)
  await start(`/cfg/deploys/lounisbou/${INSTALLED}/plugins/orchestrator`)
  await beatReload(dollar as Parameters<typeof beatReload>[0])
  expect(files.get(record)).not.toMatch(/failed/)
  expect(commands).toHaveLength(1)
})

test('a session running the installed commit, an agent, and a session with no readable state file are told nothing', async () => {
  const quiet: Setup[] = [
    { root: DEPLOYED, installed: installedState(RUNNING), launchName: 'Orch: belt', measure: LIVED },
    { root: DEPLOYED, installed: installedState(INSTALLED, RUNNING), launchName: 'Agent: belt' },
    { root: DEPLOYED, launchName: 'Orch: belt', measure: LIVED },
    { installed: installedState(INSTALLED, RUNNING), launchName: 'Orch: belt', measure: LIVED },
  ]
  for (const setup of quiet) {
    const { dollar, written } = fakeDollar(setup)
    expect((await submit(mounted(), dollar)).context).toBeUndefined()
    expect(written).toEqual([])
  }
})

