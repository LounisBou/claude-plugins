// hooks/tests/background-watch.test.ts
// What tells of a stuck command or a full machine by itself: a background command silent for 30 minutes told to its
// session, at 60 an agent's told to the coordinator, those an agent leaves named as it hands back, a machine without a
// free core told once an hour. The reader of the output files runs for real in tests/run-tests.sh.
import { expect, test } from 'claude-code/testing'
import { LONGEST_WAIT_SECONDS, register, waitOf, WATCH_MS } from '../background-watch.ts'
import { dataRootFileOf, dataRootOf, ROOTS_CONTRACT } from '../../core/orchestration.ts'
import { greediest, idleOf, readMachine, readQuotas } from '../machine-full.ts'
import { parseMessageLine } from '../todo.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const IDLE = { text: '              cpu    load average\n    us sy id   1m   5m   15m\n    20 10 70  2 2 2\n     60 38  2  9 9 9\n' }
const INPUT = { still: 2 }
const PS = ' 2.0 01:00 /usr/sbin/cron\n98.7 06:52 /opt/bin/node --flag /a/b/telemetry.ts export --token x\n 45,1 10:00 awk /x/ { print }\n'

// A session whose background commands answer `silent`, by their output file: seconds, or 'ended'.
function world() {
  const silent = new Map<string, number | 'ended'>()
  const said: string[] = []
  const left: string[] = []
  const pushed: unknown[] = []
  const ended: string[] = []
  const files = new Map<string, string>()
  let kept: unknown
  let tick: (() => void) | undefined
  const $ = hostOf({
    env: { get: async (name: string) => (name === 'HOME' ? '/home' : undefined) },
    session: { id: async () => 's-1', cwd: async () => '/repo' },
    state: { get: async () => ({ value: kept }) as never, set: async (_ref: unknown, value: unknown) => { kept = value } },
    clock: { every: (ms: number, fn: () => void) => { if (ms === WATCH_MS) tick = fn; return { cancel() {} } }, now: async () => 0, sleep: async () => undefined, after: () => ({ cancel() {} }) },
    prompt: { submit: async ({ text }: { text: string }) => { said.push(text); return undefined as never } },
    tool: { call: async (input: unknown) => { pushed.push(input); return {} as never } },
    fs: {
      read: async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error('ENOENT'); return text },
      list: async (dir: string) => [...files.keys()].filter(path => path.startsWith(`${dir}/`)).map(path => ({ name: path.slice(dir.length + 1), kind: 'file' as const })), exists: async (path: string) => files.has(path), stat: async () => { throw new Error('ENOENT') },
      write: async (path: string, text: string) => { files.set(path, text); if (text.startsWith('[module-message]')) left.push(text) },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const done = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' })
        if (argv[3] === 'silences') return done(argv.slice(4).map(path => `${silent.get(path) ?? 'ended'}\n`).join(''))
        if (argv[0] === 'mv') { files.set(argv.at(-1) ?? '', files.get(argv.at(-2) ?? '') ?? ''); return done('') }
        if (argv[3] === 'end-wait') { ended.push(argv[4] ?? ''); return done('') }
        if (argv[0] === 'hostname') return done('box\n')
        if (argv[0] === 'iostat') return done(IDLE.text)
        if (argv[0] === 'ioreg') return done(`  "HIDIdleTime" = ${INPUT.still * 1e9}\n`)
        if (argv[0] === 'ps') return done(PS)
        return done('')
      },
    },
  } as never)
  return { $, files, silent, said, left, pushed, ended, beat: async () => { tick?.(); for (let i = 0; i < 400; i++) await Promise.resolve() } }
}

let now = 0
const hooks = () => capture<World>(on => register(on as never, () => now))
const next = (answer: unknown) => (async () => answer) as never
async function started(w: ReturnType<typeof world>, mine = hooks()) {
  await hookOf(mine, 'session.start', {}).handler(w.$, {} as never, next(undefined))
  const launch = (id: string, agentId?: string, command = `watch ${id}`) => hookOf(mine, 'tool.call', { tool: 'Bash' }).handler(w.$, { tool: 'Bash', command, description: `Wait for ${id}`, ...(agentId ? { agentId } : {}) } as never,
    next({ result: { backgroundTaskId: id, backgroundOutputPath: `/t/${id}.output` } }))
  const handBack = (agentId: string) => hookOf(mine, 'tool.call', { tool: 'SubagentHandback' }).handler(w.$, { tool: 'SubagentHandback', agentId } as never, next({ result: 'sent' }))
  return { launch, handBack }
}

test('a silent command is told once to its session, a talking or an ended one never', async () => {
  const w = world()
  const { launch } = await started(w)
  for (const id of ['mute', 'talks', 'over']) await launch(id)
  w.silent.set('/t/mute.output', 1900).set('/t/talks.output', 20).set('/t/over.output', 'ended')
  await w.beat()
  await w.beat()
  expect(w.said.length).toBe(1)
  expect(w.said[0]).toContain('mute (watch mute) has written nothing for 32 min')
  w.silent.set('/t/mute.output', 9000)
  await w.beat()
  expect(w.left).toEqual([])
})

test('an agent\'s command still silent an hour on is told to the coordinator, its description and not its line', async () => {
  const w = world()
  const { launch } = await started(w)
  await launch('mute', 'a-7')
  w.silent.set('/t/mute.output', 1900)
  await w.beat()
  expect(w.said[0]).toContain('started by your agent a-7')
  expect(w.left).toEqual([])
  w.silent.set('/t/mute.output', 3700)
  await w.beat()
  await w.beat()
  expect(w.left.length).toBe(1)
  const message = parseMessageLine(w.left[0] ?? '')
  expect(message?.text).toContain('Anomaly measured on box')
  expect(message?.text).toContain('nothing for 62 min (Wait for mute)')
  expect(message?.text.includes('watch mute')).toBe(false)
})

test('a loop that only waits is ended past its time, talking or not, and no other command ever', async () => {
  const wait = 'until grep -q done out.log; do echo not yet; sleep 5; done; tail out.log'
  expect(waitOf(wait)).toBe(LONGEST_WAIT_SECONDS)
  expect(waitOf(`WAIT_MAX=7200; ${wait}`)).toBe(7200)
  for (const line of ['sleep 30; ls', 'while :; do ./serve.sh; sleep 1; done', 'npm run dev', 'while true; do npm test; sleep 60; done']) expect(waitOf(line)).toBe(0)
  const w = world()
  now = 0
  const { launch } = await started(w)
  await launch('loop', 'a-7', wait)
  await launch('longer', 'a-7', `WAIT_MAX=7200; ${wait}`)
  await launch('server', 'a-7', 'npm run dev')
  w.silent.set('/t/loop.output', 1).set('/t/longer.output', 1).set('/t/server.output', 1)
  now = (LONGEST_WAIT_SECONDS - 1) * 1000
  await w.beat()
  expect(w.ended).toEqual([])
  now = LONGEST_WAIT_SECONDS * 1000
  await w.beat()
  expect(w.ended).toEqual(['/t/loop.output'])
  w.silent.set('/t/loop.output', 'ended')
  now = 7200 * 1000
  await w.beat()
  expect(w.ended).toEqual(['/t/loop.output', '/t/longer.output'])
  expect(w.said).toEqual([])
})

test('a command started before a reload of the module is still watched after it', async () => {
  const w = world()
  await (await started(w)).launch('mute')
  await started(w)
  w.silent.set('/t/mute.output', 1900)
  await w.beat()
  expect(w.said.length).toBe(1)
})

test('an agent that hands back reads which of its commands still run, and only its own', async () => {
  const w = world()
  const { launch, handBack } = await started(w)
  await launch('mine', 'a-7')
  await launch('done', 'a-7')
  await launch('other', 'a-8')
  w.silent.set('/t/mine.output', 3).set('/t/other.output', 3)
  const out = await handBack('a-7') as { context: string[] }
  expect(out.context.length).toBe(1)
  expect(out.context[0]).toContain('mine (watch mine)')
  expect(/other|done/.test(out.context[0] ?? '')).toBe(false)
  expect(await handBack('a-9')).toEqual({ result: 'sent' })
})

test('a machine without room is told after three minutes to someone at its screen, after ten without, once an hour, with what takes its cores and no argument', async () => {
  const w = world()
  const memory = { timer: null, full: 0 }
  const now = 1_800_000_000_000
  const readings = async (n: number, at = now) => { for (let i = 0; i < n; i++) await readMachine(w.$, memory, at) }
  INPUT.still = 9000
  await readings(9)
  expect(w.left).toEqual([])
  INPUT.still = 2
  memory.full = 0
  await readings(2)
  expect(w.left).toEqual([])
  await readings(8)
  expect(w.left.length).toBe(1)
  expect(w.left[0]).toContain('node telemetry.ts 99 % since 06:52, awk 45 % since 10:00')
  await readMachine(w.$, memory, now + 61 * 60_000)
  expect(w.left.length).toBe(2)
  expect(idleOf(IDLE.text)).toBe(2)
  expect(idleOf('no figures')).toBeNull()
  expect(greediest(PS).includes('token')).toBe(false)
})

test('an account whose week is nearly used up is told once a week; a lower or an old reading never', async () => {
  const w = world()
  const now = Date.parse('2027-01-01T12:00:00Z')
  // A data root kept elsewhere holds none of the status lines' readings.
  w.files.set(dataRootFileOf('/home/.claude/claude-orchestrator'), JSON.stringify({ version: ROOTS_CONTRACT.file_version, dir: '/home/shared/data' }))
  expect(dataRootOf('x', w.files.get(dataRootFileOf('/home/.claude/claude-orchestrator')))).toBe('/home/shared/data')
  const reading = (account: string, used: number, at: string, resets = 1_798_830_000) =>
    w.files.set(`/home/.claude/claude-orchestrator/quota/${account}.json`, JSON.stringify({ version: 1, account, config: '/home/.claude', seven_day: { used_percentage: used, resets_at: resets }, at }))
  reading('a', 93, '2027-01-01T11:58:00Z')
  reading('b', 60, '2027-01-01T11:58:00Z')
  reading('c', 99, '2026-12-30T11:58:00Z')
  await readQuotas(w.$, now)
  await readQuotas(w.$, now)
  expect(w.left.length).toBe(1)
  expect(w.left[0]).toContain('has used 93 % of its week, which starts again at 2027-01-01T19:00Z')
  reading('a', 95, '2027-01-01T11:59:00Z', 1_799_434_800)
  await readQuotas(w.$, now)
  expect(w.left.length).toBe(2)
})
