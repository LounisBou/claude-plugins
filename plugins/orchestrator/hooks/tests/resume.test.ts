// hooks/tests/resume.test.ts
// A keeper's turn dead on the connection, taken up again by the module, over a faked $ and clock.
import { expect, test } from 'claude-code/testing'
import { RESUME_AFTER_MS, RESUME_TEXT, register } from '../resume.ts'
import { Declarations } from '../wait.ts'
import { logLineOf } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Events, Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/resume-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const STORE = `${MODULE}/store`
const SUCCESSION = `${MODULE}/succession`

function world(role: string, name: string) {
  const prompts: string[] = []
  const timers: { ms: number; run: () => unknown }[] = []
  const logs: string[] = []
  const files = new Map<string, string>([
    [`${STORE}/sessions/s-me`, JSON.stringify({ role, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() })],
  ])
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me' },
    clock: { after: (ms: number, run: () => unknown) => { timers.push({ ms, run }) } },
    prompt: { submit: async ({ text }: { text: string }) => { prompts.push(text) } },
    fs: {
      read: async (p: string) => {
        if (!files.has(p)) throw new Error('ENOENT')
        return files.get(p)!
      },
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false })),
      write: async (p: string, text: string) => { files.set(p, text) },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const log = logLineOf(argv)
        if (log !== null) logs.push(log)
        // The store's own moves and removals, over the same files.
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!) ?? ''); files.delete(argv[2]!) }
        if (argv[0] === 'rm') argv.slice(2).forEach(path => files.delete(path))
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, files, prompts, timers, logs }
}

// The row 670 case, 2026-12-02: the machine slept, the to-dos due were served into turns that died with no
// network, and the auditor stayed stopped until the operator wrote.
test('a keeper\'s turn dead on the connection is taken up again, one relaunch pending, further apart while turns keep dying', async () => {
  const declarations = new Declarations()
  const hooks = capture<World>(on => register(on, declarations))
  const on = <K extends keyof Events>(dollar: World, event: K, input: Events[K]) =>
    hooksOn(hooks, event)[0]!.handler(dollar, input, async () => undefined)
  const { dollar, prompts, timers } = world('auditor', 'Audit: billing')
  // A dead turn raises its end too, as the host does.
  const dies = async (held: World = dollar) => {
    await on(held, 'classic.StopFailure', { error: 'server_error' })
    await on(held, 'turn.complete', { reason: 'error' })
  }
  const fires = () => timers.at(-1)!.run()

  // Another failure than the connection's, and a subagent's, arm nothing.
  await on(dollar, 'classic.StopFailure', { error: 'rate_limit' })
  await on(dollar, 'classic.StopFailure', { error: 'server_error', agent_id: 'a-sub' })
  expect(timers).toHaveLength(0)

  await dies()
  await dies()
  expect(timers.map(timer => timer.ms)).toEqual([RESUME_AFTER_MS[0]])
  await fires()
  expect(prompts).toEqual([RESUME_TEXT])

  for (let n = 0; n < 3; n++) {
    await on(dollar, 'turn.start', {})
    await dies()
    await fires()
  }
  expect(timers.map(timer => timer.ms)).toEqual([60_000, 120_000, 300_000, 300_000])
  expect(prompts).toHaveLength(4)

  // A subagent's turns leave the session's pending relaunch.
  await dies()
  await on(dollar, 'turn.start', { agentId: 'a-sub' })
  await fires()
  await dies()
  await on(dollar, 'turn.complete', { agentId: 'a-sub', reason: 'answer' })
  await fires()
  expect(prompts).toHaveLength(6)

  // A turn that starts meanwhile says by its own end whether one is owed: the pending one sends nothing.
  await dies()
  await on(dollar, 'turn.start', {})
  await fires()
  expect(prompts).toHaveLength(6)

  // A turn that answers ends the run of dead ones.
  await on(dollar, 'turn.complete', { reason: 'answer' })
  await dies()
  expect(timers.at(-1)!.ms).toBe(RESUME_AFTER_MS[0])

  // A session stopped on his order is sent nothing.
  declarations.declare({ kind: 'stopped', blocks: 'stop, 10:00' })
  await fires()
  expect(prompts).toHaveLength(6)

  // The successor of a succession he holds is sent nothing, a hold set while the relaunch waited included.
  declarations.heard()
  const held = world('orchestrator', 'Orch: billing')
  await dies(held.dollar)
  held.files.set(`${SUCCESSION}/Orch: billing.hold.json`, JSON.stringify({ v: 1, words: 'hold it', at: 'T' }))
  held.files.set(`${SUCCESSION}/Orch: billing.flight.json`, JSON.stringify({ v: 1, name: 'Orch: billing', from: '/dev/ttys001', to: '/dev/ttys009', session: 's-predecessor', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }))
  expect(held.timers).toHaveLength(1)
  await held.timers[0]!.run()
  expect(held.prompts).toEqual([])

  // An agent's dead turn is its orchestrator's to take up.
  const agent = world('worker', 'Work: seven')
  await on(agent.dollar, 'classic.StopFailure', { error: 'server_error' })
  expect(agent.timers).toHaveLength(0)
})

// Seen 2026-12-03 (row 717): the relaunch of a dead turn is the module's memory, a timer and a flag, and a typed
// /reload-plugins dropped it: the keeper stayed stopped. The host's session start, fired at the reload, takes it up again.
// Mutation: the `session.start` handler removed from `register` (resume.ts): the reloaded module relaunches nothing and this test falls.
test('a dead turn pending its relaunch is relaunched by the module a /reload-plugins replaced, no turn having started; a turn that started meanwhile leaves none', async () => {
  const mount = () => capture<World>(on => register(on, new Declarations()))
  const call = <K extends keyof Events>(hooks: ReturnType<typeof mount>, dollar: World, event: K, input: Events[K]) =>
    hooksOn(hooks, event)[0]!.handler(dollar, input, async () => undefined)
  const { dollar, prompts, timers, files } = world('auditor', 'Audit: billing')
  const before = mount()
  await call(before, dollar, 'classic.StopFailure', { error: 'server_error' })
  await call(before, dollar, 'turn.complete', { reason: 'error' })
  expect(timers.map(timer => timer.ms)).toEqual([RESUME_AFTER_MS[0]])

  // The reload: a module with no memory, its start fired. The timer of the module before it is gone.
  const after = mount()
  await call(after, dollar, 'session.start', { cwd: '/w' })
  expect(timers).toHaveLength(2)
  expect(timers[1]!.ms).toBeLessThanOrEqual(RESUME_AFTER_MS[0])
  await timers[1]!.run()
  expect(prompts).toEqual([RESUME_TEXT])
  // The relaunch served, nothing is owed: a second reload relaunches nothing.
  await call(mount(), dollar, 'session.start', { cwd: '/w' })
  expect(timers).toHaveLength(2)

  // A turn that starts before the reload answers for itself: the reloaded module owes nothing.
  await call(after, dollar, 'classic.StopFailure', { error: 'server_error' })
  await call(after, dollar, 'turn.start', {})
  await call(mount(), dollar, 'session.start', { cwd: '/w' })
  expect(timers).toHaveLength(3)
  expect([...files.keys()].filter(path => path.includes('/resume/'))).toEqual([])
})

const OWED = `${STORE}/resume/s-me`
const mountedHooks = () => capture<World>(on => register(on, new Declarations()))
const callOn = <K extends keyof Events>(hooks: ReturnType<typeof mountedHooks>, dollar: World, event: K, input: Events[K]) =>
  hooksOn(hooks, event)[0]!.handler(dollar, input, async () => undefined)

// Mutation: the wait `Math.max(0, owed.due - Date.now())` replaced by RESUME_AFTER_MS[0] (resume.ts): the relaunch waits a full minute again and this test falls.
test('a reload arms the relaunch for what is left of its wait, the instant it was due kept in the store', async () => {
  const { dollar, timers, files } = world('auditor', 'Audit: billing')
  files.set(OWED, JSON.stringify({ due: Date.now() + 30_000, armed: 1 }))
  await callOn(mountedHooks(), dollar, 'session.start', { cwd: '/w' })
  expect(timers).toHaveLength(1)
  expect(timers[0]!.ms).toBeGreaterThan(25_000)
  expect(timers[0]!.ms).toBeLessThanOrEqual(30_000)
  // Just past its time: sent at once.
  const late = world('auditor', 'Audit: billing')
  late.files.set(OWED, JSON.stringify({ due: Date.now() - 5_000, armed: 1 }))
  await callOn(mountedHooks(), late.dollar, 'session.start', { cwd: '/w' })
  expect(late.timers.map(timer => timer.ms)).toEqual([0])
})

// Mutation: the `stale` test removed from the start handler (resume.ts): a file of a relaunch long past arms one at once and this test falls.
test('a relaunch kept past its time by more than the shortest wait, or unreadable, is dropped at the start: no timer, no prompt, the file removed', async () => {
  for (const kept of [JSON.stringify({ due: Date.now() - 600_000, armed: 2 }), 'not json', JSON.stringify({ due: 'soon', armed: 1 })]) {
    const { dollar, timers, prompts, files, logs } = world('auditor', 'Audit: billing')
    files.set(OWED, kept)
    await callOn(mountedHooks(), dollar, 'session.start', { cwd: '/w' })
    expect(timers).toHaveLength(0)
    expect(prompts).toEqual([])
    expect(files.has(OWED)).toBe(false)
    expect(logs.some(line => line.includes('the relaunch kept is dropped'))).toBe(true)
  }
  // A session that has no name is no keeper: its file goes too.
  const anonymous = world('', '')
  anonymous.files.set(OWED, JSON.stringify({ due: Date.now() + 30_000, armed: 1 }))
  await callOn(mountedHooks(), anonymous.dollar, 'session.start', { cwd: '/w' })
  expect(anonymous.timers).toHaveLength(0)
  expect(anonymous.files.has(OWED)).toBe(false)
})

// Mutation: `settled` removed from the `turn.complete` handler (resume.ts): a turn that answers leaves the file and this test falls.
test('a turn that ends otherwise than dead, with no turn start seen, clears the relaunch kept', async () => {
  const { dollar, files } = world('auditor', 'Audit: billing')
  const hooks = mountedHooks()
  await callOn(hooks, dollar, 'classic.StopFailure', { error: 'server_error' })
  expect(files.has(OWED)).toBe(true)
  // A dead turn's own end leaves it; a turn that answers clears it.
  await callOn(hooks, dollar, 'turn.complete', { reason: 'error' })
  expect(files.has(OWED)).toBe(true)
  await callOn(hooks, dollar, 'turn.complete', { reason: 'answer' })
  expect(files.has(OWED)).toBe(false)
})
