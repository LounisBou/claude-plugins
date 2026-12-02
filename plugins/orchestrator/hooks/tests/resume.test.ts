// hooks/tests/resume.test.ts
// A keeper's turn dead on the connection, taken up again by the module, over a faked $ and clock.
import { expect, test } from 'claude-code/testing'
import { RESUME_AFTER_MS, RESUME_TEXT, register } from '../resume.ts'
import { logLineOf } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Events, Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/resume-home'
const STORE = `${HOME}/.claude/claude-orchestrator/store`

function world(role: string, name: string) {
  const prompts: string[] = []
  const timers: { ms: number; run: () => unknown }[] = []
  const logs: string[] = []
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me' },
    clock: { after: (ms: number, run: () => unknown) => { timers.push({ ms, run }) } },
    prompt: { submit: async ({ text }: { text: string }) => { prompts.push(text) } },
    fs: {
      read: async (p: string) => {
        if (p !== `${STORE}/sessions/s-me`) throw new Error('ENOENT')
        return JSON.stringify({ role, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() })
      },
      list: async () => [],
    },
    process: {
      run: async (argv: readonly string[]) => {
        const log = logLineOf(argv)
        if (log !== null) logs.push(log)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, prompts, timers, logs }
}

// The row 670 case, 2026-12-02: the machine slept, the to-dos due were served into turns that died with no
// network, and the auditor stayed stopped until the operator wrote.
test('a keeper\'s turn dead on the connection is taken up again, one relaunch pending, further apart while turns keep dying', async () => {
  const hooks = capture<World>(register)
  const on = <K extends keyof Events>(dollar: World, event: K, input: Events[K]) =>
    hooksOn(hooks, event)[0]!.handler(dollar, input, async () => undefined)
  const { dollar, prompts, timers } = world('auditor', 'Audit: billing')
  const dies = () => on(dollar, 'classic.StopFailure', { error: 'server_error' })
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

  // A turn that starts meanwhile says by its own end whether one is owed: the pending one sends nothing.
  await dies()
  await on(dollar, 'turn.start', {})
  await fires()
  expect(prompts).toHaveLength(4)

  // A turn that answers ends the run of dead ones.
  await on(dollar, 'turn.complete', { reason: 'answer' })
  await dies()
  expect(timers.at(-1)!.ms).toBe(RESUME_AFTER_MS[0])

  // An agent's dead turn is its orchestrator's to take up.
  const agent = world('worker', 'Work: seven')
  await on(agent.dollar, 'classic.StopFailure', { error: 'server_error' })
  expect(agent.timers).toHaveLength(0)
})
