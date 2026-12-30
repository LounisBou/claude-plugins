// hooks/tests/agents-screen.test.ts
// /agents-view: where the screen opens, what it carries, and the mark the background guard keeps.
import { expect, test } from 'claude-code/testing'
import { openAgentsScreen, OPENED, screenArgv, tabScript } from '../agents-screen.ts'
import { hostOf } from '../../core/capture.ts'

const MARK = '{"env":{"ORCHESTRATOR_AGENTS_SCREEN":"1"}}'

function world(env: Record<string, string>, exitCode = 0) {
  const runs: string[][] = []
  const writes: Record<string, string> = {}
  const $ = hostOf({
    env: { get: async (name: string) => ({ ORCHESTRATOR_HOST_CLI: 'host-cli', ...env })[name] },
    fs: { write: async (path: string, text: string) => { writes[path] = text } },
    session: { root: async () => '/w/my project', cwd: async () => '/w/elsewhere' },
    process: { run: async (argv: readonly string[]) => { runs.push([...argv]); return { exitCode, stdout: '', stderr: exitCode === 0 ? '' : 'no server running' } } },
  })
  return { $, runs, writes }
}

test('in tmux the screen opens in a window beside the session, on its account and its tools', async () => {
  const w = world({ TMUX: '/tmp/s,1,0', PATH: '/opt/bin:/bin', CLAUDE_CONFIG_DIR: '/h/second' })
  expect(await openAgentsScreen(w.$)).toBe(OPENED)
  expect(w.runs).toEqual([['tmux', 'new-window', '-a', '-n', 'agents', '-c', '/w/my project',
    '-e', 'PATH=/opt/bin:/bin', '-e', 'CLAUDE_CONFIG_DIR=/h/second', 'host-cli', 'agents', '--settings', MARK]])
})

test('outside tmux it opens in a tab of iTerm2, from a launch file whose words are quoted', async () => {
  const w = world({ HOME: '/h', PATH: '/bin', ORCHESTRATOR_OSASCRIPT: '/stub', ORCHESTRATOR_STATE_DIR: '/st' })
  expect(await openAgentsScreen(w.$)).toBe(OPENED)
  const [path, text] = Object.entries(w.writes)[0] ?? ['', '']
  expect(w.runs).toEqual([['/stub', '-e', tabScript(path)]])
  expect(text).toBe(`cd '/w/my project' && exec env 'PATH=/bin' 'host-cli' 'agents' '--settings' '${MARK}'\n`)
})

test('a screen that does not open says why', async () => {
  const w = world({ TMUX: '/tmp/s,1,0' }, 1)
  expect(await openAgentsScreen(w.$)).toContain('did not open (tmux, exit 1): no server running')
})

test('the host is the one the launcher names', () => {
  expect(screenArgv('/x/host-cli')[0]).toBe('/x/host-cli')
})
