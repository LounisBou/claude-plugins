// hooks/terminal.ts
// /terminal, the operator's command (his words, 2026-12-01): « une commande /terminal ou autre qui
// ouvre le terminal en split de la session courante (redimensionnable) », on the machine the session
// runs on; and « chaque changement du terminal envoie un message à l'agent … fait au niveau code ».
// Answered here with no model turn and no prompt: the command is registered under its bare name at
// the session's start, as the engine allows a module (letters, digits, `_` and `-`).
//
// A session in a tmux window (a home session's, a worker's, an auditor's) gets a pane right of its
// own in that window, in its directory: the split is the server's, so it opens on the machine that
// runs the session and shows wherever that window is looked at, a remote view included. The border
// is dragged to resize it, as the home configuration lets a pane be; `exit` closes it and leaves
// the session. A session in a plain iTerm2 tab gets iTerm2's own split, the gesture the deploy
// skills already make. Anywhere else nothing is opened, and the answer says so.
//
// The watch is the module's, started with the pane: its screen is read every few seconds, and what
// came since the last message (the commands typed and their output) is sent to the session as a
// prompt, which wakes it or enters its running turn at that turn's next step (a session in a long
// turn saw none of the questions of his ggf run, 2026-12-14), once the screen has stood still for
// one reading. A key typed on the cursor's line sends nothing, and in a shell holds nothing back:
// what stands above it is sent. A screen that never stands still is sent after a bound; a long
// output keeps its last lines and says how many were cut. A clack question a reading saw is sent
// at the next one, still or not: he answers some in a few seconds (his hotfix, 2026-12-14). In tmux, while a program other than a
// shell is in front of the pane (his words: « quand la commande … est terminée »), the session is
// woken only by a longer stillness or a longer bound, by a screen that asks for an answer at the
// first still reading, or by the cursor's line come back to one a message already ended on: the
// prompt of a remote shell or of a REPL. The watch ends with the pane. In tmux the pane carries
// the mark of the pane that opened it, so the module a reload starts finds it again; a
// conversation moved out of its terminal leaves a process that can send nothing, and the one it
// goes on in, which has no TMUX, finds the pane by what was kept under the session it continues.
// iTerm2's split is watched for the life of the module that opened it.
import { targetOf, TMUX_TIMEOUT_MS, type TabTarget } from './tab-state.ts'
import { messageOf, type Host, type On } from './host.ts'
import { CHILD_CWD, logLine, moduleDir } from './module-io.ts'
import { movedFrom } from './background.ts'

// The host's prompt with `wait` (core types a text alone): `false` enters the running turn at its
// next step, where the default waits for the session to be idle.
type Prompting = { prompt: { submit(input: { text: string; wait: false }): Promise<unknown> } }
// The nouns the command holds.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'command' | 'clock'> & Prompting

export const TERMINAL_COMMAND = 'terminal'
// An AppleScript to the app: bounded as the launcher bounds its own (PROBE_TIMEOUT, 8 s).
export const ITERM_TIMEOUT_MS = 8000
// The pane option that names the pane whose session opened this terminal.
export const OWNER_OPTION = '@orchestrator-terminal'
// How often a terminal's screen is read, and how long a screen that keeps moving is held back.
export const WATCH_TICK_MS = 2000
export const WATCH_HOLD_MS = 30000
// The same two while a program runs in the pane: how long its screen must stand still, and how
// long one that keeps moving (a build, `top`, a followed log) is held back.
export const WATCH_RUNNING_STILL_MS = 15000
export const WATCH_RUNNING_HOLD_MS = 300000
// The cursor lines kept as prompts.
const PROMPTS_KEPT = 8
// The programs that are a shell waiting for a command, as tmux names the one in front of a pane. A
// remote login (ssh, mosh) is followed as a shell: its commands end at the remote prompt, which no
// local shell marks (his words, 2026-12-02: what is typed and printed in an ssh must reach the
// session at the end of each command typed there).
const SHELL = /^-?(?:zsh|bash|sh|fish|dash|ksh|tcsh|csh|nu|pwsh|ssh|mosh-client)$/
const REMOTE = /^(?:ssh|mosh-client)$/
// What one message carries of a long output, and of a long line.
export const WATCH_LINES = 60
// Of a long output, the lines kept from its start: where the typed command is (his row 653 trial, 2026-12-03).
export const WATCH_HEAD_LINES = 20
export const WATCH_LINE_CHARS = 400
// How many lines above the cursor's place the last screen in the new one; how many of them a
// program may have redrawn, and the fewest that still place it.
const ANCHOR_LINES = 12
const REDRAWN_LINES = 40
const ANCHOR_LEAST = 3
// What a program stops on to be answered: a last line left open on `?` or `:` or on a `[y/N]`, or
// among its last lines an open question of clack (◆, his ggf) or of inquirer (`? `).
const ASKS_END = /(?:[?:]|[[(]\s*y(?:es)?\s*\/\s*no?\s*[\])])$/i
const ASKS_BLOCK = /^\s*(?:◆|\? )/
const ASKING_LINES = 30
// clack's open question (◆), and its answered form (◇) where it ends on `?`: the ◇ a step or a spinner leaves is none.
const QUESTION = /^\s*(?:◆\s+(.+)|◇\s+(.+\?))$/

export const OPENED = 'Terminal opened right of this session, in its directory, on its machine. Drag the border to resize it; `exit` closes it and leaves the session. What is typed and printed there is sent to this session.'

// The pane right of the session's own, started in that pane's directory (tmux expands the format);
// its id is printed. `env`: the `NAME=value` the pane's shell starts with.
export function splitArgv(bin: string, target: TabTarget, env: readonly string[] = []): string[] {
  return [bin, '-S', target.socket, 'split-window', '-h', '-t', target.pane, ...env.flatMap(one => ['-e', one]), '-c', '#{pane_current_path}', '-P', '-F', '#{pane_id}']
}

// What a zsh pane starts with: ZDOTDIR on the plugin's setup, whose .zshenv gives the operator's
// own back, reads their files and, after them, takes the arrows back from zsh-autocomplete. Their
// files are not edited; another shell starts as before.
async function paneEnv($: Held): Promise<string[]> {
  if (!/(?:^|\/)zsh$/.test((await $.env.get('SHELL')) ?? '')) return []
  const own = await $.env.get('ZDOTDIR')
  return [`ZDOTDIR=${$.plugin.root}/shell/terminal-zsh`, ...(own ? [`ORCH_TERMINAL_ZDOTDIR=${own}`] : [])]
}

export function markArgv(bin: string, target: TabTarget, pane: string): string[] {
  return [bin, '-S', target.socket, 'set-option', '-p', '-t', pane, OWNER_OPTION, target.pane]
}

// The panes of the server with the pane that opened each, one `<pane id> <owner>` line each.
export function marksArgv(bin: string, socket: string): string[] {
  return [bin, '-S', socket, 'list-panes', '-a', '-F', `#{pane_id} #{${OWNER_OPTION}}`]
}

/** The terminals a listing gives the pane `owner`. */
export function ownedPanes(stdout: string, owner: string): string[] {
  return stdout.split('\n').map(line => line.trim().split(' ')).filter(([pane, by]) => /^%\d+$/.test(pane ?? '') && by === owner).map(([pane]) => pane!)
}

// The program in front of the pane on a first line, then the pane's screen with what scrolled off
// it, wrapped lines joined: one process a reading.
export function captureArgv(bin: string, socket: string, pane: string): string[] {
  return [bin, '-S', socket, 'display-message', '-p', '-t', pane, '#{pane_current_command}', ';', 'capture-pane', '-p', '-J', '-S', '-500', '-t', pane]
}

/** Whether the program tmux names in front of a pane is one that runs, and no shell waiting for a command. */
export function runs(command: string): boolean {
  return command.trim() !== '' && !SHELL.test(command.trim())
}

// The id iTerm2 gives a session, the part of ITERM_SESSION_ID (`w0t0p0:<id>`) after the colon.
export function itermSessionOf(env: string | undefined): string | null {
  const id = (env ?? '').split(':').at(-1) ?? ''
  return /^[0-9A-Za-z-]{8,64}$/.test(id) ? id : null
}

const inSession = (id: string, act: readonly string[]): string => [
  'tell application "iTerm2"',
  '  repeat with w in windows',
  '    repeat with t in tabs of w',
  '      repeat with s in sessions of t',
  `        if (id of s as text) is "${id}" then`,
  ...act.map(line => `          ${line}`),
  '        end if',
  '      end repeat',
  '    end repeat',
  '  end repeat',
  '  return "none"',
  'end tell',
].join('\n')

// iTerm2's own split of the session `id`, the new pane taken to `cwd`: the new session's id, or
// `none` where no session of the app carries `id`.
export function itermScript(id: string, cwd: string): string {
  const quoted = `'${cwd.replace(/'/g, `'\\''`)}'`
  const text = `cd ${quoted} && clear`.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return inSession(id, ['tell s to set made to (split vertically with default profile)', `tell made to write text "${text}"`, 'return "made " & (id of made as text)'])
}

// The screen of the session `id`, after a first line that says it was found.
export function itermReadScript(id: string): string {
  return inSession(id, ['return "screen" & linefeed & (contents of s)'])
}

const lastLine = (text: unknown): string => String(text ?? '').trim().split('\n').at(-1) ?? ''

/** A screen's lines, the blank ones a pane ends with left out. */
export function screenLines(stdout: string): string[] {
  const lines = stdout.replace(/\r/g, '').split('\n').map(line => line.replace(/\s+$/, ''))
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * The lines of `cur` that came after `prev`: what follows the last place where the lines above
 * `prev`'s cursor line stand in `cur`. The cursor's own line comes again, since a command typed on
 * it is part of what came. A program that redrew its last block (a question answered, a spinner
 * turned to a tick) leaves those lines nowhere: the place is then taken above the block, so that
 * the screen over it is not sent again. A screen that kept nothing of `prev` is new as a whole.
 */
export function newLines(prev: readonly string[], cur: readonly string[]): string[] {
  const whole = prev.length - 1
  for (let above = whole; above > 0 && above >= whole - REDRAWN_LINES; above--) {
    const anchor = prev.slice(0, above).slice(-ANCHOR_LINES)
    if (above < whole && (anchor.length < ANCHOR_LEAST || anchor.every(line => line === ''))) continue
    for (let end = cur.length; end >= anchor.length; end--) {
      if (anchor.every((line, i) => cur[end - anchor.length + i] === line)) return cur.slice(end)
    }
  }
  return [...cur]
}

// A shell draws its prompt again when its pane is resized: a narrower one leaves a cut copy of it
// above, a wider one takes that copy away. Neither is something typed or printed.
function promptRedrawn(sent: readonly string[], fresh: readonly string[]): boolean {
  const prompt = sent.at(-1) ?? ''
  const cut = (line: string): boolean => line !== '' && line.length < prompt.length && prompt.startsWith(line)
  return fresh.every(line => prompt.startsWith(line)) && (fresh.some(cut) || cut(sent.at(-2) ?? ''))
}

/** Whether these lines end on something that waits for an answer. */
export function asks(lines: readonly string[]): boolean {
  return ASKS_END.test(lines.at(-1) ?? '') || lines.slice(-ASKING_LINES).some(line => ASKS_BLOCK.test(line))
}

const questions = (lines: readonly string[]): string[] => lines.flatMap(line => {
  const found = QUESTION.exec(line)
  return found ? [(found[1] ?? found[2])!] : []
})

// Whether `screen` holds a question, open or answered by now, that the session was not sent.
function unsentQuestion(sent: readonly string[], screen: readonly string[]): boolean {
  const left = questions(sent)
  return questions(screen).some(question => {
    const at = left.indexOf(question)
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
}

// Where what a screen asks starts: its length where it asks nothing.
function askedAt(lines: readonly string[]): number {
  if (!asks(lines)) return lines.length
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - ASKING_LINES; i--) if (ASKS_BLOCK.test(lines[i]!)) return i
  return lines.length - 1
}

/**
 * The message one reading sends: the new lines, each cut to WATCH_LINE_CHARS. Past WATCH_LINES, the cut is
 * in the middle: the first WATCH_HEAD_LINES (the typed command) and the end are kept.
 */
export function watchText(label: string, lines: readonly string[]): string {
  const cut = Math.max(0, lines.length - WATCH_LINES)
  const fit = (line: string): string => (line.length > WATCH_LINE_CHARS ? `${line.slice(0, WATCH_LINE_CHARS)} […]` : line)
  const head = cut > 0 ? lines.slice(0, WATCH_HEAD_LINES) : []
  const tail = lines.slice(cut > 0 ? WATCH_HEAD_LINES + cut : 0)
  return [
    `TERMINAL ${label}: what was typed and printed in the terminal the operator opened beside you with /terminal, since your last reading. Follow it: he works there, and nothing here asks you to type in it.`,
    ...head.map(fit),
    ...(cut > 0 ? [`[… ${cut} line${cut === 1 ? '' : 's'} cut]`] : []),
    ...tail.map(fit),
  ].join('\n')
}

// One watched terminal: how its screen is read (null once it is gone), what was last read, what
// was last sent, and since when the screen moves. `running`: whether the last reading found a
// program in front of the pane, `remote`: a remote login; `changedAt`: when the screen last changed;
// `prompts`: the cursor lines the messages sent at a standstill ended on, and in a remote login those
// a command was typed on; `reading`, `sending`: a reading is under way, a message is on its way.
export type Watch = {
  label: string; read: () => Promise<string[] | null>; seen: string[]; sent: string[]; movingSince: number | null; timer: { cancel(): void } | null
  running?: () => boolean; remote?: () => boolean; changedAt?: number; prompts?: string[]
  reading?: boolean; sending?: boolean
  // What the last failed reading or send said, logged once until a message goes through.
  failed?: string
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((line, i) => line === b[i])

const withPrompt = (kept: readonly string[], line: string): string[] => [...kept.filter(prompt => prompt !== line), line].slice(-PROMPTS_KEPT)

// Whether `line` is a prompt of `prompts` with something typed on it.
const typedOn = (prompts: readonly string[], line: string): boolean => prompts.some(prompt => line.startsWith(`${prompt} `))

/** One reading of a watched terminal: `gone`, `sent`, or nothing to say. Exported for its tests. */
export async function watchTick($: Prompting, watch: Watch, now: number): Promise<'gone' | 'sent' | 'quiet'> {
  // One reading at a time. A message on its way holds none back, and a closed pane is read no more.
  if (watch.reading) return 'quiet'
  watch.reading = true
  const release = (err: unknown): never => {
    watch.reading = false
    throw err
  }
  const cur = await watch.read().catch(release)
  if (cur === null) {
    await $.prompt.submit({ text: `TERMINAL ${watch.label}: the terminal the operator opened beside you is closed.`, wait: false }).catch(release)
    return 'gone'
  }
  watch.reading = false
  const running = watch.running?.() ?? false
  const hold = running ? WATCH_RUNNING_HOLD_MS : WATCH_HOLD_MS
  const cursor = cur.at(-1) ?? ''
  const stood = same(cur, watch.seen)
  // A question the last reading saw goes now, though answered since or the screen moving again.
  const posed = unsentQuestion(watch.sent, watch.seen)
  if (!stood) {
    // In a remote login, the line the last reading found the cursor on, a command now typed on it, is
    // a prompt: known with no still screen, which a command typed after another may never leave.
    const was = watch.seen.at(-1) ?? ''
    const known = watch.prompts ?? []
    if (watch.remote?.() && was !== '' && !typedOn(known, was) && newLines(watch.seen, cur)[0]?.startsWith(`${was} `)) watch.prompts = withPrompt(known, was)
    // In a shell, lines above the cursor's not sent yet are a command's. It is over where only the
    // cursor's line moved since the last reading (he types the next one: his words, 2026-12-02, each
    // command typed in an ssh must reach the session at its end), or where a known prompt is back,
    // bare or with the next command on it: sent at this reading.
    const over = !running && !same(cur.slice(0, -1), watch.sent.slice(0, -1))
      && (same(cur.slice(0, -1), watch.seen.slice(0, -1)) || (watch.prompts ?? []).includes(cursor) || typedOn(watch.prompts ?? [], cursor))
    watch.seen = cur
    watch.movingSince ??= now
    watch.changedAt = now
    if (!over && !posed && now - watch.movingSince < hold) return 'quiet'
  }
  if (watch.movingSince === null) return 'quiet'
  const held = now - watch.movingSince >= hold
  const fresh = newLines(watch.sent, cur)
  const asking = posed || (running && stood && asks(fresh))
  // A program runs there and its screen shows no question and no prompt a message ended on: its command is not known to be over.
  if (running && !held && !asking && !(watch.prompts ?? []).includes(cursor) && now - (watch.changedAt ?? now) < WATCH_RUNNING_STILL_MS) return 'quiet'
  // One message on its way at a time: what comes meanwhile goes with the next.
  if (watch.sending) return 'quiet'
  watch.movingSince = null
  // Only the cursor's line differs: he is typing, a command or an answer, and it comes with what
  // follows. A question the program wrote over that line is not his typing.
  if (same(cur.slice(0, -1), watch.sent.slice(0, -1)) && !(asking && !cursor.startsWith(watch.sent.at(-1) ?? ''))) return 'quiet'
  if (fresh.length === 0 || (!running && promptRedrawn(watch.sent, fresh))) {
    watch.sent = cur
    return 'quiet'
  }
  watch.sending = true
  const taken: unknown = await $.prompt.submit({ text: watchText(watch.label, fresh), wait: false }).finally(() => { watch.sending = false })
  // A message the host dropped is sent again with what follows it.
  if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) {
    watch.movingSince = now
    return 'quiet'
  }
  watch.sent = cur
  // A line he is still typing is no prompt, nor is a question's: only a screen that stood still on
  // no question teaches one.
  if (!held && stood && !asking) watch.prompts = withPrompt(watch.prompts ?? [], cursor)
  return 'sent'
}

// The module's own memory, for the life of one load. The name is the module's only once the engine
// took it: another plugin's `/terminal`, or the person's own, runs as it was written.
const memory = { owned: false, cwd: '', watches: new Map<string, Watch>() }

type Read = Watch['read']

// A tmux pane's reader: its screen, and whether that reading found a program in front of it.
function tmuxReader($: Held, bin: string, socket: string, pane: string): { read: Read; running: () => boolean; remote: () => boolean } {
  let command = ''
  return {
    read: async () => {
      const done = await $.process.run(captureArgv(bin, socket, pane), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
      if (done.exitCode !== 0) return null
      const [first = '', ...screen] = String(done.stdout ?? '').split('\n')
      command = first
      return screenLines(screen.join('\n'))
    },
    running: () => runs(command),
    remote: () => REMOTE.test(command.trim()),
  }
}

async function itermScreen($: Held, id: string): Promise<string[] | null> {
  const done = await $.process.run(['osascript', '-e', itermReadScript(id)], { timeoutMs: ITERM_TIMEOUT_MS, cwd: CHILD_CWD })
  // An app that does not answer is no closed pane: the last screen stands until it answers.
  if (done.exitCode !== 0) throw new Error(lastLine(done.stderr) || `osascript exited ${done.exitCode}`)
  const text = String(done.stdout ?? '')
  return text.startsWith('screen') ? screenLines(text.split('\n').slice(1).join('\n')) : null
}

async function tick($: Held, key: string, watch: Watch): Promise<void> {
  try {
    const done = await watchTick($, watch, Date.now())
    if (done === 'sent') delete watch.failed
    if (done === 'gone') {
      watch.timer?.cancel()
      memory.watches.delete(key)
    }
  } catch (err) {
    // A process the conversation moved out of refuses every send until it comes back: said once.
    const why = messageOf(err)
    if (watch.failed === why) return
    watch.failed = why
    await logLine($, 'terminal', `the terminal ${watch.label} was not read or sent, said once until a message goes through: ${why}`)
  }
}

// How long a pane just made is given to print its shell's prompt, so that the prompt is where the
// watch starts and not its first message (seen at the first real use).
const PROMPT_TRIES = 6
const PROMPT_WAIT_MS = 300

// One watch per terminal, one reading at a time. `how`: the pane was made just now, or was followed
// by a process the conversation moved out of, so that what it asks was maybe never sent.
async function arm($: Held, key: string, label: string, reader: { read: Read; running?: () => boolean; remote?: () => boolean }, how?: 'made' | 'moved'): Promise<void> {
  const { read } = reader
  if (memory.watches.has(key)) return
  let first = (await read().catch(() => null)) ?? []
  for (let i = 0; how === 'made' && first.length === 0 && i < PROMPT_TRIES; i++) {
    await $.clock.sleep(PROMPT_WAIT_MS)
    first = (await read().catch(() => null)) ?? []
  }
  const taken = how === 'moved' ? askedAt(first) : first.length
  const watch: Watch = { label, read, seen: first, sent: first.slice(0, taken), movingSince: taken < first.length ? Date.now() : null, timer: null, ...(reader.running ? { running: reader.running } : {}), ...(reader.remote ? { remote: reader.remote } : {}) }
  memory.watches.set(key, watch)
  watch.timer = $.clock.every(WATCH_TICK_MS, () => { void tick($, key, watch) })
}

// Where a session's terminals are, kept under its id for the one that continues it elsewhere.
const keptPath = async ($: Held, id: string): Promise<string> => `${await moduleDir($)}/terminal-watch-${id}`

async function keepTarget($: Held, target: TabTarget): Promise<void> {
  try {
    const id = await $.session.id()
    if (id) await $.fs.write(await keptPath($, id), JSON.stringify(target))
  } catch (err) {
    await logLine($, 'terminal', `the terminals of this session are not kept for a move to the background: ${messageOf(err)}`)
  }
}

/** A kept target, null for anything else. */
function keptTarget(text: string): TabTarget | null {
  try {
    const { socket, pane } = JSON.parse(text) as { socket?: unknown; pane?: unknown }
    return typeof socket === 'string' && socket !== '' && typeof pane === 'string' && /^%\d+$/.test(pane) ? { socket, pane } : null
  } catch {
    return null
  }
}

async function movedTarget($: Held, source: string | null): Promise<TabTarget | null> {
  if (source === null) return null
  return keptTarget(String(await $.fs.read(await keptPath($, source)).catch(() => '')))
}

async function open($: Held): Promise<string> {
  const target = targetOf(await $.env.get('TMUX'), await $.env.get('TMUX_PANE'))
  if (target) {
    const bin = (await $.env.get('ORCHESTRATOR_TMUX')) || 'tmux'
    const done = await $.process.run(splitArgv(bin, target, await paneEnv($)), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
    const pane = lastLine(done.stdout)
    if (done.exitCode !== 0 || !/^%\d+$/.test(pane)) return `No terminal opened: tmux refused the pane (${lastLine(done.stderr) || `exit ${done.exitCode}`}).`
    await $.process.run(markArgv(bin, target, pane), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
    await arm($, pane, pane, tmuxReader($, bin, target.socket, pane), 'made')
    await keepTarget($, target)
    return OPENED
  }
  const id = itermSessionOf(await $.env.get('ITERM_SESSION_ID'))
  if (id === null) return 'No terminal opened: this session runs in no tmux window and no iTerm2 tab, so there is no pane to split.'
  const done = await $.process.run(['osascript', '-e', itermScript(id, memory.cwd)], { timeoutMs: ITERM_TIMEOUT_MS, cwd: CHILD_CWD })
  if (done.exitCode !== 0) return `No terminal opened: iTerm2 refused the split (${lastLine(done.stderr) || `exit ${done.exitCode}`}).`
  const made = /^made (\S+)$/.exec(lastLine(done.stdout))?.[1]
  if (made === undefined) return 'No terminal opened: iTerm2 lists no session of this tab.'
  await arm($, made, 'of this tab', { read: () => itermScreen($, made) }, 'made')
  return OPENED
}

// The terminals this session's pane opened before this module started (a reload of the plugins, a
// move to the background): watched again.
async function watchAgain($: Held): Promise<void> {
  const source = await movedFrom($)
  const target = targetOf(await $.env.get('TMUX'), await $.env.get('TMUX_PANE')) ?? await movedTarget($, source)
  if (!target) return
  const bin = (await $.env.get('ORCHESTRATOR_TMUX')) || 'tmux'
  const listed = await $.process.run(marksArgv(bin, target.socket), { timeoutMs: TMUX_TIMEOUT_MS, cwd: CHILD_CWD })
  if (listed.exitCode !== 0) return
  const panes = ownedPanes(String(listed.stdout ?? ''), target.pane)
  for (const pane of panes) await arm($, pane, pane, tmuxReader($, bin, target.socket, pane), source === null ? undefined : 'moved')
  if (panes.length > 0) await keepTarget($, target)
}

export function register(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    memory.cwd = String(e?.cwd ?? '')
    for (const watch of memory.watches.values()) watch.timer?.cancel()
    memory.watches.clear()
    try {
      await $.command.register({ name: TERMINAL_COMMAND, description: 'Open a terminal in a pane beside this session, and follow it' })
      memory.owned = true
    } catch (err) {
      memory.owned = false
      await logLine($, 'terminal', `/terminal not registered: ${messageOf(err)}`)
    }
    try {
      await watchAgain($)
    } catch (err) {
      await logLine($, 'terminal', `the terminals of this session were not found again: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('command.run', { command: TERMINAL_COMMAND }, async ($, e, next) => {
    if (!memory.owned) return next(e)
    try {
      return { text: await open($) }
    } catch (err) {
      return { text: `No terminal opened: ${messageOf(err)}` }
    }
  }).catch(async () => ({ text: 'No terminal opened: the orchestrator plugin itself failed.' }))
}
