// hooks/tests/terminal.test.ts
// /terminal: a pane right of the session's own, in tmux where the session runs in a window, in
// iTerm2 where it runs in a plain tab, nothing elsewhere; registered under its bare name at the
// session's start and answered with no model turn; and its watch, the module's: what is typed and
// printed there reaches the session once the screen stands still. Through a fake $: what the
// module asks of tmux and of the app, what it answers and what it sends.
import { expect, test } from 'claude-code/testing'
import {
  register, splitArgv, markArgv, marksArgv, ownedPanes, captureArgv, itermSessionOf, itermScript, itermReadScript, screenLines, newLines, watchText,
  watchTick, runs, asks, OPENED, TERMINAL_COMMAND, WATCH_TICK_MS, WATCH_HOLD_MS, WATCH_RUNNING_STILL_MS, WATCH_RUNNING_HOLD_MS, WATCH_LINES, WATCH_HEAD_LINES, type Watch,
} from '../terminal.ts'
import { logLineOf } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { Host, Noun, ProcessRunResult } from '../../core/host.ts'

const OK = { exitCode: 0, stdout: '', stderr: '' }
const SOCKET = '/private/tmp/tmux-501/orch-1a2b3c4d'
const TMUX = { TMUX: `${SOCKET},4242,0`, TMUX_PANE: '%7' }
const ITERM = { ITERM_SESSION_ID: 'w0t3p0:9A1B2C3D-0000-4E5F-8888-ABCDEF012345' }
const passed = async (x: unknown) => ({ passed: x })
const start = { cwd: '/w' }

function fakeDollar(env: Record<string, string>, run: (argv: readonly string[]) => ProcessRunResult = () => OK, taken = false, host: { id?: string; files?: Map<string, string>; submit?: () => void } = {}) {
  const files = host.files ?? new Map<string, string>()
  const runs: (readonly string[])[] = []
  const registered: unknown[] = []
  const logged: string[] = []
  const sent: string[] = []
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = []
  const slept = { count: 0 }
  const dollar = hostOf({
    env: { get: async (name: string) => env[name] },
    plugin: { root: '/plugins/orchestrator' },
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) { logged.push(line); return OK }
        runs.push(argv)
        return run(argv)
      },
    },
    command: {
      register: async (spec: unknown) => {
        if (taken) throw new Error('a command named terminal is already registered')
        registered.push(spec)
      },
    },
    prompt: { submit: async ({ text }: { text: string }) => { host.submit?.(); sent.push(text); return {} } },
    session: { id: async () => host.id ?? '' },
    fs: {
      read: async (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw new Error(`ENOENT ${path}`)
        return text
      },
      write: async (path: string, text: string) => { files.set(path, text) },
    },
    clock: {
      sleep: async () => { slept.count += 1 },
      every: (ms: number, fn: () => void) => {
        const timer = { ms, fn, cancelled: false }
        timers.push(timer)
        return { cancel: () => { timer.cancelled = true } }
      },
    },
  })
  return { dollar, runs, registered, logged, sent, timers, slept, files }
}

function hooks() {
  const all = capture<Host<Noun>>(register)
  expect(all.map(h => [h.event, h.matcher])).toEqual([['session.start', {}], ['command.run', { command: TERMINAL_COMMAND }]])
  return { start: hookOf(all, 'session.start', {}), run: hookOf(all, 'command.run', { command: TERMINAL_COMMAND }) }
}

// A tmux server that makes the pane %12 and shows `screen` in it, the program `front` in front of it.
const tmuxWorld = (screen: () => string | null, marks = '', front: () => string = () => 'zsh') => (argv: readonly string[]): ProcessRunResult => {
  if (argv.includes('split-window')) return { ...OK, stdout: '%12\n' }
  if (argv.includes('list-panes')) return { ...OK, stdout: marks }
  if (argv.includes('capture-pane')) {
    const text = screen()
    return text === null ? { exitCode: 1, stdout: '', stderr: "can't find pane: %12" } : { ...OK, stdout: `${front()}\n${text}` }
  }
  return OK
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))

test('in a tmux window the pane opens right of the session\'s own, in its directory, marked with the pane that opened it', async () => {
  const target = { socket: SOCKET, pane: '%7' }
  expect(splitArgv('tmux', target)).toEqual(['tmux', '-S', SOCKET, 'split-window', '-h', '-t', '%7', '-c', '#{pane_current_path}', '-P', '-F', '#{pane_id}'])
  expect(markArgv('tmux', target, '%12')).toEqual(['tmux', '-S', SOCKET, 'set-option', '-p', '-t', '%12', '@orchestrator-terminal', '%7'])
  expect(captureArgv('tmux', SOCKET, '%12')).toEqual(['tmux', '-S', SOCKET, 'display-message', '-p', '-t', '%12', '#{pane_current_command}', ';', 'capture-pane', '-p', '-J', '-S', '-500', '-t', '%12'])
  const { start: started, run } = hooks()
  const fx = fakeDollar(TMUX, tmuxWorld(() => '$ \n\n\n'))
  await started.handler(fx.dollar, start, passed)
  expect(fx.registered).toEqual([{ name: 'terminal', description: 'Open a terminal in a pane beside this session, and follow it' }])
  expect(await run.handler(fx.dollar, { command: 'terminal', args: '' }, passed)).toEqual({ text: OPENED })
  expect(fx.runs.filter(argv => argv.includes('split-window') || argv.includes('set-option'))).toEqual([splitArgv('tmux', target), markArgv('tmux', target, '%12')])
  expect(fx.timers.map(t => t.ms)).toEqual([WATCH_TICK_MS])

  const refused = hooks()
  const no = fakeDollar(TMUX, argv => (argv.includes('split-window') ? { exitCode: 1, stdout: '', stderr: 'no space for new pane\n' } : OK))
  await refused.start.handler(no.dollar, start, passed)
  expect(await refused.run.handler(no.dollar, { command: 'terminal', args: '' }, passed)).toEqual({ text: 'No terminal opened: tmux refused the pane (no space for new pane).' })
  expect(no.timers).toEqual([])
})

// zsh-autocomplete in a ~/.zshrc turns the up arrow into a history list; the pane's own setup,
// shell/terminal-zsh, gives the arrows back (his to-do 187).
test('a zsh pane starts on the plugin\'s setup, the operator\'s ZDOTDIR passed on, another shell as before', async () => {
  const given = async (env: Record<string, string>) => {
    const { start: started, run } = hooks()
    const fx = fakeDollar(env, tmuxWorld(() => '$ '))
    await started.handler(fx.dollar, start, passed)
    await run.handler(fx.dollar, { command: 'terminal', args: '' }, passed)
    const argv = fx.runs.find(one => one.includes('split-window'))!
    return argv.filter((_, i) => argv[i - 1] === '-e')
  }
  const setup = 'ZDOTDIR=/plugins/orchestrator/shell/terminal-zsh'
  expect(await given({ ...TMUX, SHELL: '/bin/zsh' })).toEqual([setup])
  expect(await given({ ...TMUX, SHELL: '/bin/zsh', ZDOTDIR: '/me/zsh' })).toEqual([setup, 'ORCH_TERMINAL_ZDOTDIR=/me/zsh'])
  expect(await given({ ...TMUX, SHELL: '/bin/bash' })).toEqual([])
})

test('what is typed and printed reaches the session once the screen stands still, never a key typed on the cursor line', async () => {
  let screen = '$ '
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return {} } } })
  const watch: Watch = { label: '%12', read: async () => screenLines(screen), seen: ['$'], sent: ['$'], movingSince: null, timer: null }
  expect(await watchTick(dollar, watch, 0)).toBe('quiet')
  // He types: the cursor line alone moves, then stands still.
  screen = '$ make te'
  expect([await watchTick(dollar, watch, 3000), await watchTick(dollar, watch, 6000)]).toEqual(['quiet', 'quiet'])
  expect(sent).toEqual([])
  // The command runs: the screen moves, then stands still for one reading.
  screen = '$ make test\ncompiling\n3 passed\n$ '
  expect(await watchTick(dollar, watch, 9000)).toBe('quiet')
  expect(await watchTick(dollar, watch, 12000)).toBe('sent')
  expect(sent[0]!.split('\n').slice(1)).toEqual(['$ make test', 'compiling', '3 passed', '$'])
  expect(sent[0]).toContain('TERMINAL %12: what was typed and printed')
  // Nothing new, nothing sent.
  expect(await watchTick(dollar, watch, 15000)).toBe('quiet')
  expect(sent.length).toBe(1)
  // A screen that never stands still is sent once the bound has passed.
  for (let i = 0; i <= WATCH_HOLD_MS / 3000; i++) {
    screen += `line ${i}\n`
    await watchTick(dollar, watch, 18000 + i * 3000)
  }
  expect(sent.length).toBe(2)
  // The pane closed: said once, and the watch ends.
  watch.read = async () => null
  expect(await watchTick(dollar, watch, 99000)).toBe('gone')
  expect(sent.at(-1)).toBe('TERMINAL %12: the terminal the operator opened beside you is closed.')
})

test('the new lines are those after the last screen, a cleared screen is new as a whole, a long output keeps its start and its end', () => {
  expect(screenLines('a  \r\nb\n\n\n')).toEqual(['a', 'b'])
  expect(newLines(['x', 'y', '$'], ['x', 'y', '$ ls', 'f1', '$'])).toEqual(['$ ls', 'f1', '$'])
  expect(newLines(['x', 'y', '$'], ['other', '$'])).toEqual(['other', '$'])
  expect(newLines([], ['a'])).toEqual(['a'])
  const long = watchText('%12', ['$ ssh izno', ...Array.from({ length: WATCH_LINES + 4 }, (_, i) => `l${i}`)]).split('\n')
  // The typed command at the start stays, the cut is in the middle, the end stays.
  expect(long[1]).toBe('$ ssh izno')
  expect(long[WATCH_HEAD_LINES + 1]).toBe('[… 5 lines cut]')
  expect(long.at(-1)).toBe(`l${WATCH_LINES + 3}`)
  expect(long.length).toBe(WATCH_LINES + 2)
  expect(watchText('%12', ['x'.repeat(500)]).split('\n')[1]!.endsWith(' […]')).toBe(true)
})

test('while a program runs in the pane the session is woken at its end, at a long stillness, at a prompt it knows, or at the long bound', async () => {
  expect(['zsh', '-zsh', 'bash', 'fish', '', 'ssh', 'mosh-client'].map(runs)).toEqual([false, false, false, false, false, false, false])
  expect(['make', 'python3.12', 'top'].map(runs)).toEqual([true, true, true])
  let screen = '$ '
  let front = 'zsh'
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return {} } } })
  const watch: Watch = { label: '%12', read: async () => screenLines(screen), seen: ['$'], sent: ['$'], movingSince: null, timer: null, running: () => runs(front) }
  // A build that stops printing for a few readings: nothing is sent while it runs.
  screen = '$ make\ncompiling a'
  front = 'make'
  expect([await watchTick(dollar, watch, 3000), await watchTick(dollar, watch, 6000), await watchTick(dollar, watch, 9000)]).toEqual(['quiet', 'quiet', 'quiet'])
  // It ends, the shell is back: sent at the first reading that finds the screen still.
  screen = '$ make\ncompiling a\ndone\n$ '
  front = 'zsh'
  expect([await watchTick(dollar, watch, 12000), await watchTick(dollar, watch, 15000)]).toEqual(['quiet', 'sent'])
  expect(sent[0]!.split('\n').slice(1)).toEqual(['$ make', 'compiling a', 'done', '$'])
  // An ssh is followed as a shell (his words, 2026-12-02): its login is sent at the first still
  // reading, with no long stillness, and so is each remote command.
  screen += 'ssh box\nWelcome\nbox% '
  front = 'ssh'
  const first = 18000
  expect([await watchTick(dollar, watch, first), await watchTick(dollar, watch, first + 3000)]).toEqual(['quiet', 'sent'])
  expect(sent[1]!.split('\n').slice(1)).toEqual(['$ ssh box', 'Welcome', 'box%'])
  // A remote command ends at the prompt a message ended on: sent at the reading that finds it.
  screen += 'uname\nLinux\nbox% '
  const second = first + 60000
  expect(await watchTick(dollar, watch, second)).toBe('sent')
  expect(sent[2]!.split('\n').slice(1)).toEqual(['box% uname', 'Linux', 'box%'])
  // A screen that never stands still under a program is sent at the long bound only.
  front = 'top'
  const third = second + 60000
  for (let i = 0; i * 3000 < WATCH_RUNNING_HOLD_MS; i++) {
    screen += `load ${i}\n`
    expect(await watchTick(dollar, watch, third + i * 3000)).toBe('quiet')
  }
  screen += 'load last\n'
  expect(await watchTick(dollar, watch, third + WATCH_RUNNING_HOLD_MS)).toBe('sent')
  expect(sent.length).toBe(4)
})

test('inside an ssh a finished command is sent while the next one is already being typed', async () => {
  let screen = '$ '
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return {} } } })
  const watch: Watch = { label: '%12', read: async () => screenLines(screen), seen: ['$'], sent: ['$'], movingSince: null, timer: null, running: () => runs('ssh'), remote: () => true }
  // No reading here ever finds the screen still.
  let now = 0
  const read = async (shown: string) => { screen = shown; now += WATCH_TICK_MS; return watchTick(dollar, watch, now) }
  const last = () => sent.at(-1)!.split('\n').slice(1)
  // The login's prompt is seen bare once, then with a command typed on it: that command is over.
  const login = '$ ssh box\nWelcome\n'
  const first = `${login}box% uptime\nup 2 days\n`
  expect([await read(`${login}box% `), await read(`${first}box% wh`)]).toEqual(['quiet', 'sent'])
  expect(last()).toEqual(['$ ssh box', 'Welcome', 'box% uptime', 'up 2 days', 'box% wh'])
  // Back at a known prompt with the next command under way: sent at that reading.
  const second = `${first}box% who\nizno\n`
  expect(await read(`${second}box% cd`)).toBe('sent')
  // A prompt never seen bare: sent once only the cursor's line has moved.
  const third = `${second}box% cd /tmp\n`
  expect([await read(`${third}tmp% d`), await read(`${third}tmp% dat`)]).toEqual(['quiet', 'sent'])
  expect(last()).toEqual(['box% cd /tmp', 'tmp% dat'])
  // The typing alone sends nothing.
  expect([await read(`${third}tmp% date`), await read(`${third}tmp% date -u`)]).toEqual(['quiet', 'quiet'])
})

test('a dropped message is sent again with what follows it', async () => {
  let drop = true
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return drop ? { drop: 'busy' } : {} } } })
  let screen = '$ ls\nf1\n$ '
  const watch: Watch = { label: '%12', read: async () => screenLines(screen), seen: ['$'], sent: ['$'], movingSince: null, timer: null }
  await watchTick(dollar, watch, 0)
  expect(await watchTick(dollar, watch, 3000)).toBe('quiet')
  drop = false
  screen = '$ ls\nf1\n$ pwd\n/w\n$ '
  await watchTick(dollar, watch, 6000)
  expect(await watchTick(dollar, watch, 9000)).toBe('sent')
  expect(sent.at(-1)!.split('\n').slice(1)).toEqual(['$ ls', 'f1', '$ pwd', '/w', '$'])
})

// His ggf run, 2026-12-14: a question he answered after 13 s was never sent, under a program.
test('a program that asks is sent at the first still reading, a pause in its output is not', async () => {
  expect(['Merge it? ', 'Delete? [y/N]', 'Password:', 'Continue (yes/no)'].map(line => asks(screenLines(line)))).toEqual([true, true, true, true])
  expect(asks(['◆  Prepare 3 pull requests?', '│  ● Yes / ○ No', '└'])).toBe(true)
  expect(asks(['? Pick a version', '❯ 1.2.3'])).toBe(true)
  expect([asks(['compiling module 1']), asks(['◇  Prepare?', 'Yes']), asks([])]).toEqual([false, false, false])
  let screen = '$ '
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return {} } } })
  const watch: Watch = { label: '%12', read: async () => screenLines(screen), seen: ['$'], sent: ['$'], movingSince: null, timer: null, running: () => runs('bun') }
  let now = 0
  const read = async (shown = screen) => { screen = shown; now += WATCH_TICK_MS; return watchTick(dollar, watch, now) }
  const head = '$ ggf deploy staging\nReading the branches\n▶ Your answer is needed:\n'
  expect([await read(`${head}◆  Prepare?\n│  ● Yes / ○ No\n└`), await read()]).toEqual(['quiet', 'sent'])
  // He moves between the answers: the question was sent, the choice is no new one.
  expect([await read(`${head}◆  Prepare?\n│  ○ Yes / ● No\n└`), await read()]).toEqual(['quiet', 'quiet'])
  // Answered, the block redrawn, and a pause under the program: not sent before the long stillness.
  const answered = `${head}◇  Prepare?\nNo\nPreparing module 1\n`
  expect([await read(answered), await read(), await read()]).toEqual(['quiet', 'quiet', 'quiet'])
  const asked = `${answered}Merge it? [y/N] `
  expect([await read(asked), await read()]).toEqual(['quiet', 'sent'])
  // Only the redrawn block and what follows it, not the screen above.
  expect(sent[1]!.split('\n').slice(1)).toEqual(['◇  Prepare?', 'No', 'Preparing module 1', 'Merge it? [y/N]'])
})

test('a question written over the cursor line is sent, what he types at it is not', async () => {
  let screen = '$ ggf\n⠧ Opening'
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return {} } } })
  const watch: Watch = { label: '%12', read: async () => screenLines(screen), seen: screenLines(screen), sent: screenLines(screen), movingSince: null, timer: null, running: () => true }
  screen = '$ ggf\nContinue? [y/N] '
  expect([await watchTick(dollar, watch, 3000), await watchTick(dollar, watch, 6000)]).toEqual(['quiet', 'sent'])
  screen = '$ ggf\nContinue? [y/N] y'
  expect([await watchTick(dollar, watch, 9000), await watchTick(dollar, watch, 12000)]).toEqual(['quiet', 'quiet'])
  expect(sent.length).toBe(1)
})

// The same session, 08:41Z: a resized pane cut a copy of the shell's prompt, then took it away, and
// the whole screen was sent again as new.
test('a pane resized under a waiting shell sends nothing, nor replays what was sent', async () => {
  const prompt = 'me@box:~/dev/www/geo-git-flow git:(main)  $'
  const above = ['$ ggf deploy staging', ...Array.from({ length: 30 }, (_, i) => `step ${i}`), 'ERROR: services failed']
  const wide = [...above, prompt]
  const narrow = [...above, 'me@box:~/dev/www/', prompt]
  let screen = wide
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return {} } } })
  const watch: Watch = { label: '%12', read: async () => screen, seen: wide, sent: wide, movingSince: null, timer: null }
  let now = 0
  const read = async (shown: string[]) => { screen = shown; now += WATCH_TICK_MS; return watchTick(dollar, watch, now) }
  expect([await read(narrow), await read(narrow), await read(wide), await read(wide)]).toEqual(['quiet', 'quiet', 'quiet', 'quiet'])
  expect(sent).toEqual([])
  // What he runs next is sent alone.
  const ran = [...above, `${prompt} date`, 'Mon 14 Dec', prompt]
  expect([await read(ran), await read(ran)]).toEqual(['quiet', 'sent'])
  expect(sent[0]!.split('\n').slice(1)).toEqual([`${prompt} date`, 'Mon 14 Dec', prompt])
})

// The same run: the session was in a turn for a quarter of an hour, and the message that waited
// for its end held back every reading behind it.
test('a message enters a running turn, and the screen is read while it is on its way', async () => {
  let screen: string | null = '$ '
  const sent: { text: string; wait?: boolean }[] = []
  const entered: (() => void)[] = []
  const dollar = hostOf({ prompt: { submit: (input: { text: string; wait?: boolean }) => new Promise<unknown>(resolve => { sent.push(input); entered.push(() => resolve({})) }) } })
  const watch: Watch = { label: '%12', read: async () => (screen === null ? null : screenLines(screen)), seen: ['$'], sent: ['$'], movingSince: null, timer: null }
  screen = '$ make\none\n$ '
  await watchTick(dollar, watch, 0)
  const first = watchTick(dollar, watch, 3000)
  await settle()
  expect(sent.map(one => one.wait)).toEqual([false])
  // Still on its way: the screen is read, and one message only waits.
  screen = '$ make\none\n$ make two\ntwo\n$ '
  expect([await watchTick(dollar, watch, 6000), await watchTick(dollar, watch, 9000)]).toEqual(['quiet', 'quiet'])
  expect(watch.seen).toEqual(screenLines(screen))
  expect(sent.length).toBe(1)
  entered[0]!()
  expect(await first).toBe('sent')
  const second = watchTick(dollar, watch, 12000)
  await settle()
  expect(sent[1]!.text.split('\n').slice(1)).toEqual(['$ make two', 'two', '$'])
  entered[1]!()
  expect(await second).toBe('sent')
  // The pane closed: said once, however long that message takes to enter.
  screen = null
  const closed = watchTick(dollar, watch, 15000)
  await settle()
  expect(await watchTick(dollar, watch, 18000)).toBe('quiet')
  entered[2]!()
  expect(await closed).toBe('gone')
  expect(sent.length).toBe(3)
})

test('a pane just made is given the time to print its prompt, which is where the watch starts', async () => {
  let reads = 0
  const { start: started, run } = hooks()
  const fx = fakeDollar(TMUX, tmuxWorld(() => (++reads < 3 ? '' : '➜  w ')))
  await started.handler(fx.dollar, start, passed)
  await run.handler(fx.dollar, { command: 'terminal', args: '' }, passed)
  expect(fx.slept.count).toBe(2)
  // The prompt alone, then still: nothing is sent.
  fx.timers[0]!.fn()
  await settle()
  await settle()
  expect(fx.sent).toEqual([])
})

test('a module started by a reload watches again the terminals its pane opened, and no other pane\'s', async () => {
  expect(marksArgv('tmux', SOCKET)).toEqual(['tmux', '-S', SOCKET, 'list-panes', '-a', '-F', '#{pane_id} #{@orchestrator-terminal}'])
  expect(ownedPanes('%7 \n%12 %7\n%13 %9\nx %7\n', '%7')).toEqual(['%12'])
  const { start: started } = hooks()
  const fx = fakeDollar(TMUX, tmuxWorld(() => '$ ', '%7 \n%12 %7\n%13 %9\n'))
  await started.handler(fx.dollar, start, passed)
  expect(fx.timers.length).toBe(1)
  expect(fx.runs.filter(argv => argv.includes('capture-pane'))).toEqual([captureArgv('tmux', SOCKET, '%12')])
})

test('the watch a timer drives ends with the pane', async () => {
  let screen: string | null = '$ '
  const { start: started, run } = hooks()
  const fx = fakeDollar(TMUX, tmuxWorld(() => screen))
  await started.handler(fx.dollar, start, passed)
  await run.handler(fx.dollar, { command: 'terminal', args: '' }, passed)
  screen = null
  fx.timers[0]!.fn()
  await settle()
  await settle()
  expect(fx.timers[0]!.cancelled).toBe(true)
  expect(fx.sent).toEqual(['TERMINAL %12: the terminal the operator opened beside you is closed.'])
})

test('in a plain iTerm2 tab the app splits the session\'s own pane, takes the new one to its directory and gives its id', async () => {
  expect(itermSessionOf(ITERM.ITERM_SESSION_ID)).toBe('9A1B2C3D-0000-4E5F-8888-ABCDEF012345')
  expect([itermSessionOf(undefined), itermSessionOf('w0t0p0:x" & (do shell script "id")')]).toEqual([null, null])
  const script = itermScript('9A1B', "/w/it's \"here\"")
  expect(script).toContain('if (id of s as text) is "9A1B" then')
  expect(script).toContain('split vertically with default profile')
  expect(script).toContain(`write text "cd '/w/it'\\\\''s \\"here\\"' && clear"`)
  expect(itermReadScript('9A1B')).toContain('return "screen" & linefeed & (contents of s)')
  const { start: started, run } = hooks()
  const fx = fakeDollar(ITERM, argv => (String(argv[2]).includes('split vertically') ? { ...OK, stdout: 'made NEW-1\n' } : { ...OK, stdout: 'screen\n$ \n' }))
  await started.handler(fx.dollar, start, passed)
  expect(await run.handler(fx.dollar, { command: 'terminal', args: '' }, passed)).toEqual({ text: OPENED })
  expect(fx.runs[0]!.slice(0, 2)).toEqual(['osascript', '-e'])
  expect(String(fx.runs[0]![2])).toContain("cd '/w' && clear")
  expect(fx.timers.length).toBe(1)

  const lost = hooks()
  const none = fakeDollar(ITERM, () => ({ ...OK, stdout: 'none\n' }))
  await lost.start.handler(none.dollar, start, passed)
  expect(await lost.run.handler(none.dollar, { command: 'terminal', args: '' }, passed)).toEqual({ text: 'No terminal opened: iTerm2 lists no session of this tab.' })
})

test('outside tmux and iTerm2 nothing is run; a name taken elsewhere is left to its owner', async () => {
  const { start: started, run } = hooks()
  const fx = fakeDollar({})
  await started.handler(fx.dollar, start, passed)
  const answer = await run.handler(fx.dollar, { command: 'terminal', args: '' }, passed) as { text: string }
  expect(answer.text).toContain('no tmux window and no iTerm2 tab')
  expect(fx.runs).toEqual([])

  const other = hooks()
  const taken = fakeDollar(TMUX, undefined, true)
  await other.start.handler(taken.dollar, start, passed)
  expect(taken.logged.some(line => line.includes('/terminal not registered'))).toBe(true)
  const e = { command: 'terminal', args: '' }
  expect(await other.run.handler(taken.dollar, e, passed)).toEqual({ passed: e })
})

// His ggf hotfix, 2026-12-14 16:23Z: two questions answered within 5 s, neither sent.
test('a question one reading saw is sent at the next, still or not', async () => {
  let screen = '$ '
  const sent: string[] = []
  const dollar = hostOf({ prompt: { submit: async ({ text }: { text: string }) => { sent.push(text); return {} } } })
  const watch: Watch = { label: '%12', read: async () => screenLines(screen), seen: ['$'], sent: ['$'], movingSince: null, timer: null, running: () => runs('bun') }
  let now = 0
  const read = async (shown: string) => { screen = shown; now += WATCH_TICK_MS; return watchTick(dollar, watch, now) }
  const head = '$ ggf deploy hotfix\n▶ Your answer is needed:\n'
  const first = `${head}◇  Prepare 1 pull request?\nYes\n`
  // Asked, and answered before the screen ever stood still.
  expect([await read(`${head}◆  Prepare 1 pull request?\n│  ● Yes / ○ No\n└`), await read(`${first}⠋ Preparing`)]).toEqual(['quiet', 'sent'])
  expect(sent[0]).toContain('◇  Prepare 1 pull request?')
  // The answered question is the one sent: the spinner after it sends nothing.
  expect([await read(`${first}⠙ Preparing`), await read(`${first}⠹ Preparing`)]).toEqual(['quiet', 'quiet'])
  // Asked and answered between two readings: its answered form is sent, on its own.
  const second = `${first}✓ opened\n◇  Merge this pull request?\nYes\n`
  expect([await read(`${second}⠋ Merging`), await read(`${second}⠙ Merging`)]).toEqual(['quiet', 'sent'])
  expect(sent[1]).toContain('◇  Merge this pull request?')
  // A step a spinner leaves behind is no question.
  expect([await read(`${second}◇  Merged\n⠋ Comparing`), await read(`${second}◇  Merged\n⠙ Comparing`)]).toEqual(['quiet', 'quiet'])
  expect(sent.length).toBe(2)
})

const NO_SESSION = '$.prompt.submit is not available in this mode: no session is bound in this process'
const TRANSCRIPT = '/home/.claude/projects/-w/aaaa-1111.jsonl'

// The same run, 16:24Z: the conversation moved to the background, its watch stayed in the process it
// left, which could send nothing, and the process it went on in, with no TMUX, armed none.
test('a conversation moved out of its terminal has its terminal followed where it goes on', async () => {
  let screen = '$ '
  let bound = true
  const files = new Map<string, string>()
  const env = { ...TMUX, ORCHESTRATOR_MODULE_DIR: '/m' }
  const left = hooks()
  const old = fakeDollar(env, tmuxWorld(() => screen, '', () => 'bun'), false, { id: 'aaaa-1111', files, submit: () => { if (!bound) throw new Error(NO_SESSION) } })
  await left.start.handler(old.dollar, start, passed)
  await left.run.handler(old.dollar, { command: 'terminal', args: '' }, passed)
  const fire = async (fx: typeof old) => { fx.timers[0]!.fn(); await settle(); await settle() }
  // Moved: every send is refused here, said once, and the watch is kept for his return.
  bound = false
  for (const line of ['one', 'two', 'three']) {
    screen += `\n${line}\nContinue? [y/N] `
    await fire(old)
    await fire(old)
  }
  expect(old.sent).toEqual([])
  expect(old.logged.filter(line => line.includes('no session is bound')).length).toBe(1)
  expect(old.timers[0]!.cancelled).toBe(false)

  // Where it goes on: no TMUX, the mark background.ts left names the transcript it continues.
  files.set('/m/background-kept-bbbb-2222', `${TRANSCRIPT}\n`)
  screen = '$ ggf\n◆  Update the server files?\n│  ○ Yes / ● No\n└'
  const went = hooks()
  const next = fakeDollar({ ORCHESTRATOR_MODULE_DIR: '/m' }, tmuxWorld(() => screen, '%12 %7\n', () => 'bun'), false, { id: 'bbbb-2222', files })
  await went.start.handler(next.dollar, start, passed)
  expect(next.runs.filter(argv => argv.includes('capture-pane'))).toEqual([captureArgv('tmux', SOCKET, '%12')])
  // The question open on the screen is sent: the process it left could not.
  await fire(next)
  expect(next.sent.length).toBe(1)
  expect(next.sent[0]).toContain('◆  Update the server files?')
  // Moved again, it is found from there too.
  expect(files.get('/m/terminal-watch-bbbb-2222')).toBe(files.get('/m/terminal-watch-aaaa-1111'))

  // A continuing process that has the pane's environment takes the open question up the same way.
  const given = hooks()
  const restored = fakeDollar(env, tmuxWorld(() => screen, '%12 %7\n', () => 'bun'), false, { id: 'bbbb-2222', files })
  await given.start.handler(restored.dollar, start, passed)
  await fire(restored)
  expect(restored.sent.length).toBe(1)

  // His return: the process left sends again, and says a later refusal anew.
  bound = true
  screen = '$ ggf\ndone\nAgain? [y/N] '
  await fire(old)
  await fire(old)
  expect(old.sent.length).toBe(1)

  // A session with no TMUX that continues no other follows nothing.
  const alone = hooks()
  const none = fakeDollar({ ORCHESTRATOR_MODULE_DIR: '/m' }, tmuxWorld(() => screen, '%12 %7\n'), false, { id: 'cccc-3333', files })
  await alone.start.handler(none.dollar, start, passed)
  expect(none.timers).toEqual([])
})
