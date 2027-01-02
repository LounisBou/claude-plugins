// hooks/tests/machine-room.test.ts
// The room left on the machine, said to a session of no role as it launches an agent and as one ends.
import { expect, test } from 'claude-code/testing'
import { AGAIN_MS, agentEnded, FOREGROUND_MS, HELD_MS, LONG_SECONDS, register, roomOf, roomText, TOGETHER_MS } from '../machine-room.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const CALM = '1\ntotal = 2048.00M  used = 100.00M  free = 1948.00M\n25769803776\n'
const NOW = Date.parse('2027-01-02T00:00:00Z')
const FULL = CALM.replace('1\n', '4\n')
const ended = (summary: string) => `<task-notification>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>`

// A machine that reads as `room`, and a session named `name`.
function world(name: string | null, room = '8\n80\n0\n0\n', memory = CALM, quota?: object) {
  const state = { now: NOW, room, readings: 0, agents: [] as string[], timeout: undefined as unknown, answer: 'passed' }
  const $ = hostOf({
    env: { get: async (key: string) => (key === 'HOME' ? '/home' : key === 'CLAUDE_CONFIG_DIR' ? '/cfg' : undefined) },
    session: { id: async () => 's-1', cwd: async () => '/repo' },
    fs: {
      read: async (path: string) => {
        if (name !== null && path.endsWith('/store/sessions/s-1')) return JSON.stringify({ role: null, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: '2027-01-02T00:00:00.000Z' })
        if (quota !== undefined && path.endsWith('/quota/a.json')) return JSON.stringify({ version: 1, account: 'a', config: '/cfg', at: '2027-01-01T23:50:00Z', seven_day: { used_percentage: 58.6, resets_at: Date.parse('2027-01-04T13:00:00Z') / 1000 }, ...quota })
        throw new Error('ENOENT')
      },
      list: async (dir: string) => (quota !== undefined && dir.endsWith('/quota') ? [{ name: 'a.json', kind: 'file' as const }] : []), exists: async () => false, write: async () => undefined,
    },
    process: {
      run: async (argv: readonly string[]) => {
        if (argv[3] === 'machine-room') { state.readings++; return { exitCode: 0, stdout: state.room, stderr: '' } }
        return { exitCode: 0, stdout: argv[0] === 'sysctl' ? memory : '', stderr: '' }
      },
    },
  } as never)
  Object.assign($, { agent: { list: async () => state.agents.map(status => ({ status })) } })
  const mine = capture<World>(on => register(on as never, () => state.now))
  const launch = (out: unknown = { result: 'launched' }, e: object = {}) => hookOf(mine, 'tool.call', { tool: 'Agent' }).handler($, { tool: 'Agent', ...e } as never, (async () => out) as never) as Promise<{ context?: string[] }>
  const bash = (ms: number, e: object = {}) => hookOf(mine, 'tool.call', { tool: 'Bash' }).handler($, { tool: 'Bash', command: 'make test', ...e } as never, (async (given: { timeout?: unknown }) => { state.now += ms; state.timeout = given.timeout; return { result: state.answer } }) as never) as Promise<{ context?: string[]; result?: string }>
  const prompt = async (text: string, kind: string) => {
    let passed: { context?: string[] } = {}
    await hookOf(mine, 'prompt.submit', {}).handler($, { text, origin: { kind } } as never, (async (e: never) => { passed = e }) as never)
    return passed.context ?? []
  }
  return { state, launch, bash, prompt }
}

test('cores free with no run waiting is said, a run that waited long is said, and nothing between the two', async () => {
  const room = { cores: 8, free: 6, waiting: 0, oldest: 0, short: false }
  expect(roomText(room)).toContain('6 of this machine\'s 8 cores are free and no run waits')
  expect(roomText({ ...room, free: 1 })).toBe(null)
  expect(roomText({ ...room, waiting: 2, oldest: LONG_SECONDS - 1 })).toBe(null)
  expect(roomText({ ...room, short: true })).toBe(null)
  const long = roomText({ ...room, free: 0, waiting: 2, oldest: 390 }) ?? ''
  expect(long).toContain('2 runs wait for a free core, the oldest for 6 min. Nothing has to stop')
  expect(roomText({ ...room, free: 0, waiting: 1, oldest: 390 })).toContain('1 run waits for a free core')
})

test('a command that held the session for minutes on free cores says so once per half hour, and no other does', async () => {
  const { state, bash } = world('TorrentMate')
  expect((await bash(HELD_MS - 1)).context).toBe(undefined)
  expect(state.readings).toBe(0)
  const out = await bash(9 * 60_000)
  expect(out.result).toBe('passed')
  expect(out.context?.[0]).toContain('held this session for 9 min, and 6 of this machine\'s 8 cores are free')
  expect((await bash(9 * 60_000)).context).toBe(undefined)
  state.now += AGAIN_MS
  expect((await bash(HELD_MS, { run_in_background: true })).context).toBe(undefined)
  expect((await bash(HELD_MS, { agentId: 'a-1' })).context).toBe(undefined)
  expect((await bash(HELD_MS)).context?.length).toBe(1)
})

test('while agents work, a check named a long time holds the session two minutes, and is told when it went on', async () => {
  const { state, bash } = world('TorrentMate')
  const given = async (e: object) => { await bash(1, e); return state.timeout }
  expect(await given({ timeout: 600_000 })).toBe(600_000)
  state.agents = ['completed', 'running']
  expect(await given({ timeout: 600_000 })).toBe(FOREGROUND_MS)
  expect(await given({ timeout: 60_000 })).toBe(60_000)
  expect(await given({})).toBe(undefined)
  expect(await given({ timeout: 600_000, agentId: 'a-1' })).toBe(600_000)
  expect(await given({ timeout: 600_000, run_in_background: true })).toBe(600_000)
  expect(await given({ timeout: 600_000, command: 'importer run --all' })).toBe(600_000)
  expect((await bash(1, { timeout: 600_000 })).context).toBe(undefined)
  state.answer = 'Command did not complete within its 120s timeout and was moved to the background (ID: b1).'
  expect((await bash(FOREGROUND_MS, { timeout: 600_000 })).context?.join()).toContain('goes on whole in the background')
})

test('a session with a role keeps the time it names', async () => {
  const { state, bash } = world('Orch: app')
  state.agents = ['running']
  await bash(1, { timeout: 600_000 })
  expect(state.timeout).toBe(600_000)
})

test('a long command says nothing on a busy machine, nor to a session with a role', async () => {
  expect((await world('TorrentMate', '8\n5\n0\n0\n').bash(HELD_MS)).context).toBe(undefined)
  expect((await world('TorrentMate', '8\n80\n1\n10\n').bash(HELD_MS)).context).toBe(undefined)
  expect((await world('Orch: app').bash(HELD_MS)).context).toBe(undefined)
})

test('no line ever says to launch nothing or to wait', () => {
  for (const free of [0, 1, 2, 8]) for (const waiting of [0, 1, 9]) for (const oldest of [0, 60, 299, 300, 4000]) for (const short of [false, true]) {
    expect(roomText({ cores: 8, free, waiting, oldest, short }) ?? '').not.toMatch(/no room|do not|launch none|hold|wait for (his|the operator)/i)
  }
})

test('a reading that is not whole says nothing', async () => {
  expect(roomOf('8\n\n0\n0\n', false)).toBe(null)
  expect(roomOf('', false)).toBe(null)
  expect(roomOf('8\n50.5\n0\n       0\n', false)).toEqual({ cores: 8, free: 4, waiting: 0, oldest: 0, short: false })
  expect((await world(null, 'sysctl: unknown\n').launch()).context).toBe(undefined)
  expect((await world(null, undefined, 'unknown').launch()).context).toBe(undefined)
  expect((await world(null, undefined, FULL).launch()).context).toBe(undefined)
})

test('an agent that ends says it too; a command that ends, an agent that waits and a typed prompt do not', async () => {
  expect((await world(null).prompt(ended('Agent "Fix the lists" finished'), 'task-notification'))[0]).toContain('more agents can take them now')
  expect(await world(null).prompt(ended('Background command "Run the tests" completed (exit code 0)'), 'task-notification')).toEqual([])
  expect(await world(null).prompt(ended('Agent "Fix the lists" finished'), 'human')).toEqual([])
  expect(agentEnded(ended('Agent "Fix the lists" is waiting on its own background work'))).toBe(false)
})

test('agents launched together are read once; the same sign is said again after half an hour, another one at once', async () => {
  const w = world(null)
  const all = await Promise.all([w.launch(), w.launch(), w.launch()])
  expect(all.filter(out => out.context !== undefined).length).toBe(1)
  expect(w.state.readings).toBe(1)
  w.state.now += TOGETHER_MS
  expect((await w.launch()).context).toBe(undefined)
  w.state.now += TOGETHER_MS
  w.state.room = '8\n0\n2\n600\n'
  expect((await w.launch()).context?.[0]).toContain('the oldest for 10 min')
  w.state.now += AGAIN_MS
  expect((await w.launch()).context?.length).toBe(1)
})

test('the share of the week used stands beside free cores, and only when it is the session\'s account, read lately', async () => {
  const said = async (quota?: object) => (await world(null, undefined, undefined, quota).launch()).context?.[0] ?? ''
  expect(await said({})).toContain('take them now. Your account has used 59 % of its week, which starts again at 2027-01-04T13:00Z.')
  for (const quota of [undefined, { at: '2027-01-01T20:00:00Z' }, { config: '/home/.other' }, { version: 9 }, { seven_day: { used_percentage: 3, resets_at: 1 } }]) {
    expect(await said(quota)).toMatch(/take them now\.$/)
  }
})

test('a role, an agent of the session and a refused launch are told nothing', async () => {
  expect((await world('Orch: Demo').launch()).context).toBe(undefined)
  expect((await world('Demo').launch()).context?.length).toBe(1)
  expect((await world(null).launch(undefined, { agentId: 'a1' })).context).toBe(undefined)
  expect(await world(null).launch({ deny: 'no' })).toEqual({ deny: 'no' })
})
