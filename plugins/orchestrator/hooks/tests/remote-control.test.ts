// hooks/tests/remote-control.test.ts
import { expect, test } from 'claude-code/testing'
import { capture, hookOf, hooksOn, hostOf } from '../../core/capture.ts'
import { register } from '../register.ts'

// The host's notice of 2026-12-12T00:28:00Z, as it stands in the transcript.
const GIVEN_UP = 'Remote Control disconnected — the connection to the Remote Control server kept dropping after each reconnect — run /remote-control to reconnect'

test('a Remote Control the host gave up on is re-armed, once per window', async () => {
  let now = 1_000_000
  const timers: Array<() => unknown> = []
  const ran: string[] = []
  const said: string[] = []
  const $ = hostOf({
    env: { get: async () => undefined },
    process: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) },
    command: { run: async ({ command }) => { ran.push(command) } },
    ui: { log: text => { said.push(text) } },
    clock: { now: async () => now, after: (_ms, run) => { timers.push(run); return {} } },
  })
  const captured = capture(register)
  const hooks = hooksOn(captured, 'session.append')
  expect(hooks.length).toBe(1)
  const row = { door: 'notice', message: { content: [{ type: 'text', text: GIVEN_UP }] } }
  const notice = async () => {
    await hooks[0]!.handler($, row, Object.assign(async () => row, {}))
    for (const run of timers.splice(0)) await run()
  }

  await notice()
  expect(ran).toEqual(['remote-control'])

  now += 60_000
  await notice()
  expect(ran).toEqual(['remote-control'])
  expect(said.length).toBe(1)

  // His own /remote-control during the wait: run again on a connected session, it would open the
  // host's disconnect dialog in his tab.
  now += 31 * 60_000
  await hooks[0]!.handler($, row, Object.assign(async () => row, {}))
  const typed = { command: 'remote-control', args: '' }
  await hookOf(captured, 'command.run', { command: 'remote-control' }).handler($, typed, Object.assign(async () => ({}), {}))
  for (const run of timers.splice(0)) await run()
  expect(ran).toEqual(['remote-control'])
})
