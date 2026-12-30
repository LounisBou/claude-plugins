// hooks/agents-screen.ts
// /agents-view: the host's agents screen, where the operator starts sessions that work with no tab. It opens in a
// window of the session's own tmux server, on this machine or a remote one, and closes with it; outside tmux, in a
// tab of iTerm2. The screen's --settings mark each session he starts there, which the background guard then keeps.
import { AGENTS_SCREEN_ENV } from './background.ts'
import { commandForms, isBare } from './short-names.ts'
import { ownRun } from './commands.ts'
import { reasonOf, type Host, type On } from './host.ts'
import { CHILD_CWD, logLine, stateDir } from './module-io.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session'>

const OPEN_TIMEOUT_MS = 10_000

export const OPENED = 'Agents screen open: type a task there and a session does it with no tab. Leaving the screen stops none of them.'

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`

/** The screen's command line. */
export function screenArgv(host: string): string[] {
  return [host, 'agents', '--settings', JSON.stringify({ env: { [AGENTS_SCREEN_ENV]: '1' } })]
}

/** The iTerm2 script that opens a tab on a launch file, in front. */
export function tabScript(path: string): string {
  return ['tell application "iTerm2"', '  tell current window', `    create tab with default profile command "/bin/sh ${path}"`, '  end tell', '  activate', 'end tell'].join('\n')
}

export async function openAgentsScreen($: Held): Promise<string> {
  const argv = screenArgv((await $.env.get('ORCHESTRATOR_HOST_CLI')) || 'claude') // ORCHESTRATOR_HOST_CLI's default
  const cwd = (await $.session.root()) || (await $.session.cwd())
  // The screen reads the session's account and finds its tools where the session does.
  const path = await $.env.get('PATH')
  const account = await $.env.get('CLAUDE_CONFIG_DIR')
  const carried = [...(path ? [`PATH=${path}`] : []), ...(account ? [`CLAUDE_CONFIG_DIR=${account}`] : [])]
  let run: string[]
  if (await $.env.get('TMUX')) {
    run = ['tmux', 'new-window', '-a', '-n', 'agents', '-c', cwd, ...carried.flatMap(entry => ['-e', entry]), ...argv]
  } else {
    const file = `${await stateDir($)}/agents-screen.sh`
    await $.fs.write(file, `cd ${quoted(cwd)} && exec env ${[...carried, ...argv].map(quoted).join(' ')}\n`)
    run = [(await $.env.get('ORCHESTRATOR_OSASCRIPT')) || 'osascript', '-e', tabScript(file)]
  }
  const done = await $.process.run(run, { timeoutMs: OPEN_TIMEOUT_MS, cwd: CHILD_CWD })
  if (done.exitCode === 0) return OPENED
  return `The agents screen did not open (${run[0]}, exit ${done.exitCode}): ${String(done.stderr ?? '').trim().slice(0, 200)}`
}

export function register(on: On<Held>): void {
  for (const command of commandForms('agents-view', 'agents-view')) {
    on('command.run', { command }, async ($, e, next) => {
      if (isBare(command) && !(await ownRun($, e))) return next(e)
      return { text: await openAgentsScreen($).catch((err: unknown) => `The agents screen did not open: ${reasonOf(err)}`) }
    }).catch(async ($, e, next) => {
      await logLine($, 'commands', `agents-view: ${next.error?.message ?? 'the hook did not finish'}`)
      return next(e)
    })
  }
}
