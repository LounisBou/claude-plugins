// hooks/tests/remote-control.test.ts
import { expect, test } from 'claude-code/testing'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import { register as whole } from '../register.ts'
import { register, BY_HAND } from '../remote-control.ts'

// The host's notice of 2026-12-12T00:28:00Z, as the transcript holds it.
const GIVEN_UP = 'Remote Control disconnected — the connection to the Remote Control server kept dropping after each reconnect — run /remote-control to reconnect'
const row = (at: number) => `${JSON.stringify({ type: 'system', subtype: 'informational', content: GIVEN_UP, timestamp: new Date(at).toISOString() })}\n`

test('a Remote Control the host gave up on is reconnected, a disconnect it did not announce is left alone', async () => {
  let now = 1_000_000_000
  let bridge: string | null = 'session_a'
  let notices = ''
  let reads = 0
  let backAtRead = 0
  const beats: Array<() => unknown> = []
  const ran: string[] = []
  const said: string[] = []
  const $ = hostOf({
    env: { get: async name => (name === 'CLAUDE_CONFIG_DIR' ? '/cfg' : undefined) },
    session: { id: async () => 'sid' },
    fs: {
      list: async path => [path.endsWith('/sessions')
        ? { name: '7.json', kind: 'file' as const, size: 1, isLink: false }
        : { name: 'p', kind: 'dir' as const, size: 0, isLink: false }],
      exists: async () => true,
      read: async () => {
        reads += 1
        if (reads === backAtRead) bridge = 'session_b'
        return JSON.stringify({ sessionId: 'sid', bridgeSessionId: bridge, status: 'idle' })
      },
    },
    process: { run: async argv => ({ exitCode: 0, stdout: argv[0] === 'grep' ? notices : '', stderr: '' }) },
    command: { run: async ({ command }) => { ran.push(command) } },
    ui: { log: text => { said.push(text) } },
    clock: { now: async () => now, every: (_ms, beat) => { beats.push(beat); return { cancel: () => undefined } } },
  })
  const start = hooksOn(capture(register), 'session.start')[0]!
  expect(hooksOn(capture(whole), 'session.start').map(hook => String(hook.handler))).toContain(String(start.handler))
  await start.handler($, { cwd: '/w' }, Object.assign(async () => ({}), {}))
  const beat = async () => {
    now += 60_000
    await beats[0]!()
  }

  // Connected, then gone without a notice (by hand, from another device): left alone, an older notice too.
  notices = row(now - 3_600_000)
  await beat()
  bridge = null
  await beat()
  expect(ran).toEqual([])

  // The host gives up after a connection seen: asked once.
  bridge = 'session_a'
  await beat()
  bridge = null
  notices += row(now + 30_000)
  await beat()
  await beat()
  expect(ran).toEqual(['remote-control'])

  // A second time within the half hour: said in the tab, not asked.
  bridge = 'session_a'
  await beat()
  bridge = null
  notices += row(now + 30_000)
  await beat()
  expect(ran).toEqual(['remote-control'])
  expect(said).toEqual([BY_HAND])

  // Back before the command: not run, it would open the disconnect dialog.
  now += 31 * 60_000
  bridge = 'session_a'
  await beat()
  bridge = null
  notices += row(now + 30_000)
  backAtRead = reads + 2
  await beat()
  expect(ran).toEqual(['remote-control'])
})
