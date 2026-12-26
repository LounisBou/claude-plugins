// hooks/remote-view.ts
// A view on this Mac of each remote orchestrator the coordinator knows: one iTerm2 tab per remote
// home server, `ssh <destination> 'zsh -lc "tmux -L <socket> attach -t home:{start}"'` (run behind
// the relay of view-relay.ts where python3 is), in the window that holds this Mac's home tabs, never
// in a window of its own. A view is a plain tmux client and
// nothing else: it attaches, never starts a server or a session, closing it only detaches, and its
// tab closes when its ssh ends, unless ssh itself failed (a link lost, a machine or this Mac's network
// out of reach): the tab stays where it is and its shell connects again in it. It shows window 0, the
// orchestrator's, which becomes the session's current window, on the remote's screen too. A client a
// lost link leaves holds nothing back: a home window takes the size of the latest client (home.conf).
// The coordinator's reading (supervision.ts wakeTick) syncs the views on each tick: a row with no live
// view opens one, a live view is reused, a view that dropped is opened again while its server runs,
// with a fresh row or none, a second view of one server is closed. A view whose tab the operator
// closed (its shell gone with its ssh, while its server runs and this Mac's other tabs stay) is kept
// closed (CLOSED_FILE) until that server ends and another starts, or view-reopen.sh. A view is live when this Mac's
// process table holds its ssh or its tab's shell; that same table is what keeps one view per home
// server. The machines are
// mapped to an ssh destination by one file of the protected root (stateDir), beside the launch
// files it decides, written by code only: a machine the rows name and the file does not is looked
// for among this Mac's ssh aliases and the logins of ~/.env whose name is the machine's, each kept
// only once ssh to it answers with that machine's host name (a destination given at run time is
// checked the same way, machine-add.sh); a machine none proves is a logged line, never
// a guess. The home servers of every machine the file maps are listed over ssh, so a view rests on
// its server, not on a fresh row.
import { TMUX_WINDOW } from './remote-session.ts'
import { HOME_SHAPE, machineLabel, type RemoteRow } from './remote-row.ts'
import { CHILD_CWD, logLine, stateDir, storeIo, writeAtomic } from './module-io.ts'
import { updateOver, withLockOver } from '../core/store-io.ts'
import { messageOf, type Host } from './host.ts'
import { VIEW_RELAY } from './view-relay.ts'

// The file that maps a machine label (a row's `machine`) to its ssh destination:
// `{ "version": 1, "machines": { "<label>": "<alias or user@host>" } }`.
export const MACHINES_FILE = 'remote-machines.json'

// The last destination proven for each machine, in the same shape, beside it and kept by the module
// alone: each entry of the machine file, written only once its destination answered as its machine,
// is copied there. A machine the machine file lacks, or a machine file gone, is written back from it,
// each destination proven again first.
export const PROVEN_FILE = 'remote-machines-proven.json'

// The views the operator closed: `{ "version": 1, "closed": { "<machine>|<socket>": "<start>" } }`, each
// home server's key (homeKey) with the start its server had then (`#{start_time}`, empty where unread),
// beside the machine file, written by the module and view-reopen.sh (machines.ts) under its lock.
export const CLOSED_FILE = 'remote-views-closed.json'

// The home session every home server holds (iterm_agent.py HOME_SESSION).
export const VIEW_SESSION = 'home'

// What a view attaches to: the session's lowest-numbered window, window 0, the orchestrator's, while
// it is there. With it gone (a close that kept the agents) the first agent's: a target naming window 0
// would then fail, and the view end as soon as it opened.
const VIEW_TARGET = `${VIEW_SESSION}:{start}`

// The ssh a view runs, by its absolute path: the process table tells a view from any other ssh.
const SSH = '/usr/bin/ssh'

// A view lends the remote nothing (no agent, no forwarding) and asks for nothing (no password); a
// host key known_hosts does not hold is refused whatever the ssh configuration says; a dead link is
// given up after about two minutes, so the next tick opens the view again.
const SSH_OPTIONS = [
  '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
  '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
] as const

// An ssh destination: an alias, or `user@host`, each part starting with a letter or a digit so
// that it can never read as an option.
export const DEST_SHAPE = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$/
const DEST_CAP = 120

export function destShaped(dest: unknown): dest is string {
  return typeof dest === 'string' && dest.length <= DEST_CAP && DEST_SHAPE.test(dest)
}

// A launch file's path as iTerm2 is handed it: iTerm2 splits a command into words itself, so the
// path holds no character a word break or a quote could change.
const PATH_SHAPE = /^[A-Za-z0-9._/-]+$/

// How long the check that a home server still runs may take, and the tab's opening.
const CHECK_TIMEOUT_MS = 15000
const OPEN_TIMEOUT_MS = 20000
const PS_TIMEOUT_MS = 5000
// A view's lock is held across one table read, one check, one file written and one opening: past
// their bounds together, its holder was killed.
const LOCK_STALE_MS = 60000

// After an opening, or a check that did not lead to one, the next try waits this long, doubled
// at each try that shows no live view, up to the cap: a machine down or a view that dies at once
// costs one ssh per bound, never a tab per tick.
export const VIEW_RETRY_MS = 30000
export const VIEW_RETRY_CAP_MS = 10 * 60 * 1000
// How long a view's tab waits before it connects again after its ssh failed.
const VIEW_RECONNECT_SECONDS = 5
// A view that ended as soon as it opened, this many times in a row, is opened no more: each opening
// is a tab that appears and goes on the operator's screen. Seen 2026-12-01: 68 tabs in nine hours for
// one home server no client could attach to, its machine's tmux upgraded under it.
export const VIEW_OPENINGS = 3

export type Machines = ReadonlyMap<string, string>

// The machine file, checked: its version, each label a row's shape, each destination an ssh
// destination's. Labels are matched without their case, as host names are. Anything else is the
// reason it is refused.
export function parseMachines(text: string): Machines | string {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return 'it is not JSON'
  }
  const o = raw as Record<string, unknown> | null
  if (!o || typeof o !== 'object' || Array.isArray(o) || o['version'] !== 1) return 'it is not version 1'
  const machines = o['machines']
  if (!machines || typeof machines !== 'object' || Array.isArray(machines)) return 'it has no `machines` object'
  const out = new Map<string, string>()
  for (const [label, dest] of Object.entries(machines as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(label)) return `the label '${label.slice(0, 64)}' is not a machine's`
    if (!destShaped(dest)) return `the destination of ${label} is not an ssh destination`
    out.set(label.toLowerCase(), dest)
  }
  return out
}

// The relay's program, as the one word the command line carries it in.
const RELAY_B64 = btoa(VIEW_RELAY)

// The remote command of a view: the socket and the session named always, an attach and nothing
// else, through a login shell, where tmux is on the PATH. The attach runs behind the relay
// (view-relay.ts) where python3 is, so that a late or a second answer of the terminal to tmux's
// queries is never read as typed keys; without python3 it is the attach alone.
export function viewCommand(socket: string): string {
  const attach = `tmux -L ${socket} attach -t ${VIEW_TARGET}`
  return `zsh -lc "command -v python3 >/dev/null 2>&1 && exec python3 -c \\"import sys,base64;exec(base64.b64decode(sys.argv[1]))\\" ${RELAY_B64} ${attach}; exec ${attach}"`
}

export function viewArgv(dest: string, socket: string): string[] {
  return [SSH, '-t', ...SSH_OPTIONS, dest, viewCommand(socket)]
}

// An ssh that reads the home server's tmux, through a login shell as the view's.
function readArgv(dest: string, command: string): string[] {
  return [SSH, ...SSH_OPTIONS, '-o', 'ConnectTimeout=10', dest, `zsh -lc "${command}"`]
}

// Whether the home server still runs: has-session starts nothing on the remote. Then the name of its
// window 0, the orchestrator's, the machine's tmux and the server's own version, a line each: a client
// of one version may not attach to a server of another.
// Its proof follows the name: whether the server is armed, which the launcher does once its tab there
// shows it, its start and the machine's clock, so that a server still being shown its tab opens no view;
// and whether it was launched for a proof (the launcher's @no-view, ORCHESTRATOR_NO_VIEW), which opens none.
export function checkArgv(dest: string, socket: string): string[] {
  return readArgv(dest, `tmux -L ${socket} has-session -t ${VIEW_SESSION} && tmux -L ${socket} display-message -p -t ${VIEW_SESSION}:0 'name=#{window_name}' && tmux -L ${socket} display-message -p 'proof=#{exit-unattached} #{start_time} view=#{?@no-view,no,yes}' && date +now=%s && tmux -V && tmux -L ${socket} display-message -p '#{version}'`)
}

// A home server that is not armed opens no view while it is younger than this: the launcher arms it
// once its tab on its own machine shows it, and ends it when none does within its bounds (a minute
// and a half at most). Seen 2026-12-02: a view opened on this Mac of each server a failed relaunch on
// mini-tech2 made, then « runs no more » half a minute later. An older one unarmed is a launcher's of
// before the arm, shown by views alone.
export const PROOF_WINDOW_MS = 3 * 60 * 1000

/** Whether a check's answer says its server has yet to prove its tab: unarmed and young. An answer
 *  without the proof's lines proves nothing against it. */
export function unproven(stdout: string): boolean {
  const proof = /^proof=(\S*) (\d+)(?: view=\S+)?$/m.exec(stdout)
  const now = /^now=(\d+)$/m.exec(stdout)
  if (!proof || !now) return false
  // A format reads the flag as 1 (tmux 3.8, measured), show-options as « on »: either is armed.
  return proof[1] !== '1' && proof[1] !== 'on' && (Number(now[1]) - Number(proof[2])) * 1000 < PROOF_WINDOW_MS
}

/** The start of the server a check's answer reads, empty where it carries none. */
export function startRead(stdout: string): string {
  return /^proof=\S* (\d+)/m.exec(stdout)?.[1] ?? ''
}

/** The closes a closed file holds, by home server: none where it is absent or refused. */
export function parseClosed(text: string | undefined): Map<string, string> {
  try {
    const o = JSON.parse(text ?? '') as { version?: unknown; closed?: unknown } | null
    if (o?.version !== 1 || !o.closed || typeof o.closed !== 'object' || Array.isArray(o.closed)) return new Map()
    return new Map(Object.entries(o.closed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && /^\d*$/.test(entry[1])))
  } catch {
    return new Map()
  }
}

/** The closed file's next text with `key` closed on `start`, or opened again when `start` is undefined: none when it holds that already. */
export function withClosed(current: string | undefined, key: string, start: string | undefined): string | undefined {
  const closed = parseClosed(current)
  if (start === undefined ? !closed.has(key) : closed.get(key) === start) return undefined
  if (start === undefined) closed.delete(key)
  else closed.set(key, start)
  return JSON.stringify({ version: 1, closed: Object.fromEntries([...closed].sort(([a], [b]) => a.localeCompare(b))) }, null, 2) + '\n'
}

/** Whether a check's answer says its server was launched for a proof: no view of it is opened. */
export function forProof(stdout: string): boolean {
  return /^proof=\S* \d+ view=no$/m.test(stdout)
}

/** The name of window 0 a check's answer carries, the orchestrator's, or undefined. */
export function nameRead(stdout: string): string | undefined {
  const name = /^name=(.+)$/m.exec(stdout)?.[1]?.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  return name === undefined || name === '' ? undefined : name
}

// The view's attach tried with no tab, where the check read two versions apart: a client of the machine's tmux
// that attaches read-only, takes no part in the windows' size and detaches at once, on a terminal ssh makes for it.
// It ends 0 where a view would attach, and otherwise as the view would, with tmux's own words.
export function attachTryArgv(dest: string, socket: string): string[] {
  return [SSH, '-tt', ...SSH_OPTIONS, '-o', 'ConnectTimeout=10', dest, `zsh -lc "TERM=xterm-256color tmux -L ${socket} attach -r -f ignore-size -t ${VIEW_SESSION} \\; detach-client"`]
}

/** What a check's answer says of the two versions when they differ: the server's, then the machine's. */
export function versionsApart(stdout: string): string | undefined {
  const lines = stdout.split('\n').map(line => line.trim()).filter(Boolean)
  const client = lines.find(line => line.startsWith('tmux '))?.slice('tmux '.length)
  const server = lines.filter(line => !/^(tmux |name=|proof=|now=)/.test(line)).at(-1)
  return client !== undefined && server !== undefined && client !== server ? `its server runs tmux ${server} and the machine's tmux is ${client}` : undefined
}

// The home servers a machine runs, each socket name on a line: every `orch-*` tmux server of the
// user's that holds a `home` session. Listing and has-session start nothing on the remote. Each
// dollar is escaped from the login shell that hands zsh the line, so that zsh expands it; the line
// is POSIX sh, read the same by zsh and bash, and `find` lists no socket where there is none.
export const LIST_HOMES = "for s in \\$(find \\${TMUX_TMPDIR:-/tmp}/tmux-\\$(id -u) -maxdepth 1 -name 'orch-*' 2>/dev/null); do n=\\${s##*/}; tmux -L \\$n has-session -t " + VIEW_SESSION + " 2>/dev/null && echo \\$n; done; true"

export function listArgv(dest: string): string[] {
  return readArgv(dest, LIST_HOMES)
}

// The home servers a listing names: the lines of a home server's shape, any other line none.
export function listedHomes(stdout: string, socketShape: RegExp = HOME_SHAPE): string[] {
  return [...new Set(stdout.split('\n').map(line => line.trim()).filter(line => socketShape.test(line)))]
}

// The probe of a destination: its host name, through no login shell, with no password asked.
export function probeArgv(dest: string): string[] {
  return [SSH, ...SSH_OPTIONS, '-o', 'ConnectTimeout=8', dest, 'hostname -s']
}

// The Host aliases of an ssh configuration: each word of a `Host` line that names one host, a
// pattern (`*`, `?`, `!`) none.
export function sshAliases(text: string): string[] {
  const aliases: string[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*Host\s+(.+?)\s*$/i.exec(line)
    if (!m) continue
    for (const word of m[1]!.split(/\s+/)) if (!/[*?!]/.test(word) && destShaped(word)) aliases.push(word)
  }
  return [...new Set(aliases)]
}

// The logins of the credential store: each `<NAME>_LOGIN=<login>` whose login is a user's shape. Its
// other lines are read for nothing and kept nowhere.
export function envLogins(text: string): { name: string; login: string }[] {
  const logins: { name: string; login: string }[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z][A-Za-z0-9]*)_LOGIN=(.*)$/.exec(line)
    if (!m) continue
    const login = m[2]!.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(login)) logins.push({ name: m[1]!, login })
  }
  return logins
}

// What the longer of two names may hold past the shorter: digits, or `server` and digits.
const NAME_REST = /^(?:server)?\d*$/
// A name that is a production or staging host's, never a machine of the operator's orchestrators.
const SERVER_NAME = /prod|staging/

// Whether a name may be a machine's: their letters and digits, one the start of the other and the
// rest of NAME_REST, three at least (`izno` and IznoServer, MINITECH and mini-tech2), neither of
// SERVER_NAME. Only such names are probed, never the other hosts this Mac reaches.
export function namesMatch(name: string, label: string): boolean {
  const a = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  const b = label.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (a.length < 3 || b.length < 3 || SERVER_NAME.test(a) || SERVER_NAME.test(b)) return false
  return (a.startsWith(b) && NAME_REST.test(a.slice(b.length))) || (b.startsWith(a) && NAME_REST.test(a.length < b.length ? b.slice(a.length) : ''))
}

// The destinations tried for a machine, in order: the aliases whose name is the machine's, then
// each such login at the machine's name and at its `.local` name.
export function candidatesFor(label: string, aliases: readonly string[], logins: readonly { name: string; login: string }[]): string[] {
  const out = [
    ...aliases.filter(alias => namesMatch(alias, label)),
    ...logins.filter(({ name }) => namesMatch(name, label)).flatMap(({ login }) => [`${login}@${label}`, `${login}@${label}.local`]),
  ]
  return [...new Set(out.filter(destShaped))]
}

// The machine file's text, its labels in order.
export function machinesText(machines: Machines): string {
  return JSON.stringify({ version: 1, machines: Object.fromEntries([...machines].sort(([a], [b]) => a.localeCompare(b))) }, null, 2) + '\n'
}

// A word of a shell line, quoted.
function quoted(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`
}

// The launch file iTerm2 runs: the tab titled with the orchestrator's name, which the remote's own
// title replaces once attached, then the view's ssh, each word quoted, run again in the same tab for as
// long as it ends 255, ssh's own failure; the remote command's own end (a detach, a server that ended or
// refused the attach) ends the tab. A name comes from a remote row: no control character of it reaches
// the terminal.
export function launchScript(dest: string, socket: string, title: string, voice?: Voice): string {
  const shown = title.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  // The relay is left out where its check refuses its configuration, or it does not start: the view is then the ssh alone.
  const relay = voice === undefined ? ''
    : `relay=\n${PYTHON} ${quoted(voice.program)} check ${quoted(voice.config)} 2>/dev/null && relay=${quoted(`${PYTHON} ${voice.program} run ${voice.config}`)}\n`
  return `#!/bin/sh\nprintf '\\033]0;%s\\007' ${quoted(shown)}\n${relay}while ${voice === undefined ? '' : '$relay '}${viewArgv(dest, socket).map(quoted).join(' ')}; [ $? -eq 255 ]; do sleep ${VIEW_RECONNECT_SECONDS}; done\n`
}

// This Mac's own relay runs the view's ssh (voice_view.py): it copies to the remote the images a paste
// names (a file dropped on the tab), and dictates where tmux and the host's CLI are here and voice is on.
// Its program and its configuration are written beside the launch files, where a deploy never moves them
// from under an open view. The file `voice-off` there turns dictation off. A launch file's path holds no
// space (PATH_SHAPE), so the relay's words are split as written.
const PYTHON = '/usr/bin/python3'
type Voice = { program: string; config: string }

// What a view's relay needs, written, or nothing where this Mac lacks its program: its view is then the ssh
// alone. Without tmux or the host's CLI here, the relay runs with no dictation. `keeps`: a caller outside a session,
// whose environment is not the coordinator's, takes the files as the coordinator wrote them, and writes them only where
// they are not: every open view reads them.
async function voiceFiles($: ViewHost, root: string, keeps = false): Promise<Voice | undefined> {
  try {
    const source = await $.fs.read(`${$.plugin.root}/hooks/voice_view.py`).then(String, () => undefined)
    if (source === undefined) return undefined
    const host = (await $.env.get('ORCHESTRATOR_HOST_CLI')) || 'claude' // ORCHESTRATOR_HOST_CLI's default
    const found = await $.process.run(['/bin/sh', '-c', 'command -v tmux && command -v "$1"', 'sh', host], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD })
    const [tmux, cli] = String(found.stdout ?? '').trim().split('\n')
    const tools = found.exitCode === 0 && tmux?.startsWith('/') && cli?.startsWith('/')
    const voice = { program: `${root}/views/voice_view.py`, config: `${root}/views/voice.json` }
    if (!PATH_SHAPE.test(voice.program) || !PATH_SHAPE.test(voice.config)) return undefined
    if (keeps && await $.fs.exists(voice.program) && await $.fs.exists(voice.config)) return voice
    await $.process.run(['mkdir', '-p', `${root}/views`], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD })
    await writeAtomic($, voice.program, source)
    await writeAtomic($, voice.config, JSON.stringify({
      version: 1, tmux: tools ? tmux : null, cli: tools ? cli : null, dir: `${root}/voice`, off: `${root}/views/voice-off`, socket: 'voice-relay',
      configDir: (await $.env.get('CLAUDE_CONFIG_DIR')) || null,
    }) + '\n')
    return voice
  } catch (err) {
    await logLine($, 'views', `no relay in the views: ${messageOf(err)}`)
    return undefined
  }
}

// The AppleScript that opens the tab, last of the window that holds the most of `homeTtys` (this
// Mac's home tabs), else of the current window; with no window it fails, and none is made. The tab
// shown in that window is selected again, then the window that was iTerm2's current one, which a tab
// made elsewhere replaces, and the application that was in front is put back, so a view never takes
// the focus.
export function openScript(path: string, homeTtys: readonly string[]): string {
  return [
    'set frontPath to ""',
    'try',
    '  set frontPath to path to frontmost application as text',
    'end try',
    `set homeTtys to {${homeTtys.map(tty => `"${tty}"`).join(', ')}}`,
    'tell application "iTerm2"',
    '  set heldWindow to missing value',
    '  try',
    '    set heldWindow to id of current window',
    '  end try',
    '  set homeWindow to missing value',
    '  set mostHeld to 0',
    '  repeat with w in windows',
    '    set held to 0',
    '    repeat with t in tabs of w',
    '      repeat with s in sessions of t',
    '        if homeTtys contains ((tty of s) as text) then set held to held + 1',
    '      end repeat',
    '    end repeat',
    '    if held > mostHeld then',
    '      set mostHeld to held',
    '      set homeWindow to id of w',
    '    end if',
    '  end repeat',
    '  if homeWindow is missing value then set homeWindow to id of current window',
    '  tell window id homeWindow',
    '    set shownTab to current tab',
    `    create tab with default profile command "/bin/sh ${path}"`,
    '    try',
    '      select shownTab',
    '    end try',
    '  end tell',
    '  if heldWindow is not missing value and heldWindow is not homeWindow then',
    '    try',
    '      select window id heldWindow',
    '    end try',
    '  end if',
    'end tell',
    'if frontPath is not "" and frontPath is not (path to application id "com.googlecode.iterm2" as text) then',
    '  tell application frontPath to activate',
    'end if',
  ].join('\n')
}

export const PS_ARGV = ['ps', '-axww', '-o', 'pid=,tty=,ppid=,command='] as const

// A process table line: its pid, its terminal, its parent where the table gives it, its command.
const PS_LINE = /^\s*(\d+)\s+(\S+)\s+(?:(\d+)\s+)?(.*)$/

// Whether the table shows `pid` under `ancestor`, a few processes down at most.
function descends(pid: string, ancestor: string, parents: ReadonlyMap<string, string>): boolean {
  let at = parents.get(pid)
  for (let up = 0; at !== undefined && up < 4; up++, at = parents.get(at)) if (at === ancestor) return true
  return false
}

/*
 * The launch files' dir and the other names it is reached by: a tab shows the path of the account whose module
 * opened it, and ~/.claude-bis/claude-orchestrator is a link to ~/.claude/claude-orchestrator. Seen 2026-12-11: a
 * tab opened under one name was no tab for the module under the other, its close read as a lost link and reopened.
 * A dir a tab's shell runs a file of is one of those names where both resolve to the same real path.
 */
export async function tabsOf($: Host<'process'>, dir: string, machines: Machines, table: string): Promise<Tabs> {
  const others = new Set<string>()
  for (const line of table.split('\n')) {
    const m = PS_LINE.exec(line)
    const at = m && /^ttys\d+$/.test(m[2]!) ? /^\/bin\/sh (\S+\/views)\/[^/\s]+\.sh$/.exec(m[4]!.trimEnd()) : null
    if (at && at[1] !== dir) others.add(at[1]!)
  }
  if (others.size === 0) return { dir, machines }
  const real = (path: string) => $.process.run(['realpath', path], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD }).then(
    run => run.exitCode === 0 ? String(run.stdout ?? '').trim() : undefined, () => undefined)
  const own = await real(dir)
  const aliases: string[] = []
  for (const other of others) if (own !== undefined && await real(other) === own) aliases.push(other)
  return { dir, machines, aliases }
}

// The terminals of this Mac's home tabs: each tmux client of a home server's home session
// (iterm_agent.py attach_program) that has one.
export function localHomeTtys(stdout: string): string[] {
  const ttys: string[] = []
  for (const line of stdout.split('\n')) {
    const m = PS_LINE.exec(line)
    const client = /^(?:\S*\/)?tmux (?:-u )?-L (\S+) attach -t (\S+)\s*$/.exec(m?.[4] ?? '')
    if (m && /^ttys\d+$/.test(m[2]!) && client && client[2] === VIEW_SESSION && HOME_SHAPE.test(client[1]!)) ttys.push(`/dev/${m[2]!}`)
  }
  return ttys
}

// A view: `pid` the process that is its tab, the shell running its launch file, or its ssh where there
// is none (a view opened before the shell stayed); `ssh` that shell's ssh while it has one; `tab` where
// `pid` is that shell, which outlives a lost link and goes with its tab alone; `loop` where `pid` is an ssh
// alone whose parent is a /bin/sh no launch file ties to a tab, the loop that runs it again once it ends.
export type LiveView = { pid: string; dest: string; socket: string; ssh?: string; tab?: true; loop?: string }

// Where the launch files are, and what their machines map to: a tab's shell is read from its file's name.
// `aliases`: the other names that dir is reached by, those a tab's command shows.
export type Tabs = { dir: string; machines: Machines; aliases?: readonly string[] }

// The view a `/bin/sh <dir>/<machine>-<socket>.sh` command is the tab of, or none.
function launched(command: string, socketShape: RegExp, tabs: Tabs): { dest: string; socket: string } | undefined {
  const head = [tabs.dir, ...tabs.aliases ?? []].map(dir => `/bin/sh ${dir}/`).find(head => command.startsWith(head))
  if (head === undefined || !command.endsWith('.sh')) return undefined
  const file = command.slice(head.length, -'.sh'.length)
  for (const [label, dest] of tabs.machines) {
    const socket = file.slice(label.length + 1)
    if (file.slice(0, label.length + 1).toLowerCase() === `${label}-` && socketShape.test(socket)) return { dest, socket }
  }
  return undefined
}

// The views the process table shows: each ssh whose command is a view's, its pid, destination and
// socket, and each tab's shell on a terminal, which keeps its view live between two connections. Any
// other process, another ssh among them, is none. A tab's ssh is on the tab's terminal, or runs under the
// tab's shell on a terminal of its own, behind a process between them. A view opened with the session alone as its target,
// as before VIEW_TARGET, is one still: not seen, it would be opened a second time.
export function liveViews(stdout: string, socketShape: RegExp = HOME_SHAPE, tabs?: Tabs): LiveView[] {
  const head = `${SSH} -t ${SSH_OPTIONS.join(' ')} `
  const views: LiveView[] = []
  const ttys = new Map<LiveView, string>()
  const parents = new Map<string, string>()
  // The /bin/sh processes: the parent of a view's ssh among them is the loop that runs it again.
  const sh = new Set<string>()
  // One shell per terminal and view, the oldest: a child it has just forked shows its command too.
  const shells = new Map<string, { pid: string; tty: string; dest: string; socket: string }>()
  for (const line of stdout.split('\n')) {
    const m = PS_LINE.exec(line)
    if (!m) continue
    if (m[3] !== undefined) parents.set(m[1]!, m[3])
    if (/^\/bin\/sh(?:\s|$)/.test(m[4]!)) sh.add(m[1]!)
    const shell = tabs && /^ttys\d+$/.test(m[2]!) ? launched(m[4]!.trimEnd(), socketShape, tabs) : undefined
    if (shell) {
      const tab = `${m[2]!}|${viewKey(shell)}`
      if (!(Number(shells.get(tab)?.pid) < Number(m[1]))) shells.set(tab, { pid: m[1]!, tty: m[2]!, ...shell })
    }
    if (!m[4]!.startsWith(head)) continue
    const rest = /^(\S+) zsh -lc "(?:command -v python3 .*; exec )?tmux -L (\S+) attach -t (\S+)"\s*$/.exec(m[4]!.slice(head.length))
    if (!rest || (rest[3] !== VIEW_TARGET && rest[3] !== VIEW_SESSION) || !DEST_SHAPE.test(rest[1]!) || !socketShape.test(rest[2]!)) continue
    const view = { pid: m[1]!, dest: rest[1]!, socket: rest[2]! }
    views.push(view)
    ttys.set(view, m[2]!)
  }
  for (const { pid, tty, dest, socket } of shells.values()) {
    const held = views.find(view => viewKey(view) === viewKey({ dest, socket }) && (ttys.get(view) === tty || descends(view.pid, pid, parents)))
    if (held) Object.assign(held, { pid, ssh: held.pid, tab: true })
    else views.push({ pid, dest, socket, tab: true })
  }
  for (const view of views) {
    const parent = view.tab ? undefined : parents.get(view.pid)
    if (parent !== undefined && sh.has(parent)) view.loop = parent
  }
  return views
}

export type Wanted = { name: string; machine: string; dest: string; socket: string }

export function viewKey(view: { dest: string; socket: string }): string {
  return `${view.dest}|${view.socket}`
}

// What a view needs of a row.
export type ViewHome = Pick<RemoteRow, 'name' | 'machine' | 'home'>

export function homeKey(machine: string, socket: string): string {
  return `${machine.toLowerCase()}|${socket}`
}

// The views the rows want: one per home server, each row that carries a home on a machine the file
// maps. A machine it does not map is returned apart, for its line.
export function wantedViews(rows: readonly ViewHome[], machines: Machines, socketShape: RegExp = HOME_SHAPE): { wanted: Wanted[]; unmapped: { name: string; machine: string }[] } {
  const wanted = new Map<string, Wanted>()
  const unmapped: { name: string; machine: string }[] = []
  for (const row of rows) {
    if (row.home === undefined || !socketShape.test(row.home)) continue
    const dest = machines.get(row.machine.toLowerCase())
    if (dest === undefined) {
      unmapped.push({ name: row.name, machine: row.machine })
      continue
    }
    const view = { name: row.name, machine: row.machine, dest, socket: row.home }
    if (!wanted.has(viewKey(view))) wanted.set(viewKey(view), view)
  }
  return { wanted: [...wanted.values()], unmapped }
}

// When each home server's next try may come: its tries since a live view was last seen.
// opened: the openings since a live view of it was last seen; versions: what its last check read of two versions apart.
export type Backoff = Map<string, { tries: number; nextAt: number; opened?: number; versions?: string; refused?: string }>

export type ViewPlan = { reuse: Wanted[]; check: Wanted[]; close: LiveView[] }

// The decision of one tick. Each home server keeps one live view, the first one: any other view
// of it is closed, so there is never two. A view that is a tab comes first, then the smallest pid: a pid
// wraps, and a view with its ssh alone kept over a tab is one whose close cannot be told from a lost link
// (seen 2026-12-11 08:01:26Z: the module's own tab closed, an ssh of a stray loop kept). A live view is kept while its ssh lives, whether a row
// still wants it or not: a server that ends ends its view itself, and a row past its stale bound
// says nothing of an orchestrator idle that long. A wanted server without a live view, its retry
// bound passed, is checked and opened, unless its view ended as soon as it opened VIEW_OPENINGS times.
export function planViews(wanted: readonly Wanted[], live: readonly LiveView[], backoff: Backoff, now: number): ViewPlan {
  const plan: ViewPlan = { reuse: [], check: [], close: [] }
  const kept = new Set<string>()
  for (const view of [...live].sort((a, b) => Number(!a.tab) - Number(!b.tab) || Number(a.pid) - Number(b.pid))) {
    const key = viewKey(view)
    if (kept.has(key)) plan.close.push(view)
    else kept.add(key)
  }
  for (const view of wanted) {
    if (kept.has(viewKey(view))) plan.reuse.push(view)
    else if (!endsAtOnce(backoff, viewKey(view)) && (backoff.get(viewKey(view))?.nextAt ?? 0) <= now) plan.check.push(view)
  }
  return plan
}

/** Whether a view was opened VIEW_OPENINGS times with no live view seen since, or its attach refused before any opening. */
export function endsAtOnce(backoff: Backoff, key: string): boolean {
  const entry = backoff.get(key)
  return entry?.refused !== undefined || (entry?.opened ?? 0) >= VIEW_OPENINGS
}

/** A view whose attach, tried with no tab, was refused: what the check read of the versions, and tmux's own words. */
export function refusedAttach(backoff: Backoff, key: string, versions: string, words: string): void {
  backoff.set(key, { ...(backoff.get(key) ?? { tries: 0, nextAt: 0 }), versions, refused: words })
}

// One more try that showed no live view: the next one waits twice as long, up to the cap.
export function tried(backoff: Backoff, key: string, now: number): void {
  const tries = (backoff.get(key)?.tries ?? 0) + 1
  backoff.set(key, { ...backoff.get(key), tries, nextAt: now + Math.min(VIEW_RETRY_MS * 2 ** (tries - 1), VIEW_RETRY_CAP_MS) })
}

/** One more opening of a view, with what its check read of two versions apart. */
export function openedOnce(backoff: Backoff, key: string, versions: string | undefined): void {
  const entry = backoff.get(key) ?? { tries: 0, nextAt: 0 }
  const { versions: _former, ...rest } = entry
  backoff.set(key, { ...rest, opened: (entry.opened ?? 0) + 1, ...(versions === undefined ? {} : { versions }) })
}

// The module's memory of the views: the retries, the lines already said, each said once while
// it holds, and what each view needs, kept apart from its row, which is removed 24 h after its
// last send while an idle orchestrator lives on: forgotten when its server answers that it runs
// no more.
// `seen`: the views the last table showed, by pid, so that each one that ends is said with its cause.
export type ViewsMemory = { backoff: Backoff; said: Set<string>; homes: Map<string, ViewHome>; seen?: Map<string, LiveView> }

export function newViewsMemory(): ViewsMemory {
  return { backoff: new Map(), said: new Set(), homes: new Map(), seen: new Map() }
}

// Each view the last table showed and this one does not, said with its cause, read by one check of its
// server: gone, still running (its ssh ended: its tab closed, its ssh ended or its link lost), or its
// machine out of reach. A view the module closes says so where it closes it, and is not seen ended here.
// A view whose tab's shell went while its server runs and this Mac still shows a tab (`tabsLeft`: a
// quit or crashed iTerm2 takes them all) was closed by the operator: kept in `closed`, opened no more.
async function sayEnded($: ViewHost, memory: ViewsMemory, live: readonly LiveView[], names: ReadonlyMap<string, string>, kept: Kept): Promise<void> {
  const now = new Map(live.map(view => [view.pid, view]))
  for (const [pid, view] of memory.seen ?? []) {
    if (now.has(pid)) continue
    const checked = await $.process.run(checkArgv(view.dest, view.socket), { timeoutMs: CHECK_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
    const label = view.tab && checked?.exitCode === 0 && kept.tabsLeft ? [...kept.machines].find(([, dest]) => dest === view.dest)?.[0] : undefined
    if (label !== undefined) await keepClosed($, kept, homeKey(label, view.socket), startRead(String(checked?.stdout ?? '')))
    const cause = checked?.exitCode === 1 ? 'its home server ended'
      : label !== undefined ? `its tab was closed while its server runs: it is opened again when that server ends and another starts, or by view-reopen.sh ${label} ${view.socket}`
      : checked?.exitCode === 0 ? 'its ssh ended while its server runs: its tab was closed, its ssh was ended or its link was lost'
        : `its machine could not be reached (${causeOf(checked)}): its link was lost or the machine is down`
    await logLine($, 'views', `the view of ${view.socket} (${names.get(viewKey(view)) ?? view.socket}) on ${view.dest}, pid ${pid}, ended: ${cause}`)
  }
  memory.seen = now
}

// The views the operator closed, as the closed file held them at the tick's start, where it is, the
// machine file, and whether this Mac's table shows a tab still.
type Kept = { closed: Map<string, string>; file: string; machines: Machines; tabsLeft: boolean }

// A close kept (`start`) or forgotten (undefined), in the closed file under its lock and in `kept`.
async function keepClosed($: ViewHost, kept: Kept, key: string, start: string | undefined): Promise<void> {
  if (start === undefined) kept.closed.delete(key)
  else kept.closed.set(key, start)
  await updateOver(storeIo($), kept.file, current => withClosed(current, key, start), { tries: 5 })
    .catch((err: unknown) => logLine($, 'views', `the closed views file ${kept.file} could not be written: ${messageOf(err)}`))
}

// How much of a refusal's first line the log keeps.
const CAUSE_CAP = 200

// A run's cause, for the log: its exit and the first line of what it said, bounded, or no answer.
function causeOf(run: { exitCode: number; stderr?: unknown } | null): string {
  if (!run) return 'no answer'
  const said = String(run.stderr ?? '').trim().split('\n')[0]!.slice(0, CAUSE_CAP)
  return said ? `exit ${run.exitCode}: ${said}` : `exit ${run.exitCode}`
}

// How long after a listing of a machine's home servers the next one waits, when it answered.
export const LIST_EVERY_MS = 60000
const PROBE_TIMEOUT_MS = 12000
const LIST_TIMEOUT_MS = 15000

// What a sync is given beside the rows. `socketShape` is a bench's own: a test server that is not
// a home server and that nothing else on the remote takes for one. `discover` writes the machine
// file for a machine the rows name and it does not; `listHomes` lists each mapped machine's home
// servers. The coordinator's wake sets both.
export type ViewsOptions = { now?: number; socketShape?: RegExp; discover?: boolean; listHomes?: boolean }

type ViewHost = Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'>

async function sayOnce($: ViewHost, memory: ViewsMemory, line: string): Promise<void> {
  if (memory.said.has(line)) return
  memory.said.add(line)
  await logLine($, 'views', line)
}

function refusedLine(view: Wanted, versions: string | undefined, words: string): string {
  return `no view of ${view.socket} (${view.name}) is opened on ${view.dest}: ${versions}, and that client cannot attach to it (${words}) until that server starts again`
}

/*
 * The operator's « open here » (supervision.ts): one remote orchestrator's view opened at his press. His
 * close of it and its retry bound are forgotten, its ended view too, so that the next tick does not read
 * it closed again; then the tick's own check and opening. Answers the sentence to show him. `socketShape`
 * is a bench's own (ViewsOptions).
 */
export async function openView($: ViewHost, row: ViewHome, memory: ViewsMemory, options: Pick<ViewsOptions, 'now' | 'socketShape'> & { keepsRelay?: boolean } = {}): Promise<string> {
  const shape = options.socketShape ?? HOME_SHAPE
  const root = await stateDir($)
  const file = `${root}/${MACHINES_FILE}`
  const machines = parseMachines(await $.fs.read(file).then(String, () => ''))
  const view = typeof machines === 'string' ? undefined : wantedViews([row], machines, shape).wanted[0]
  if (typeof machines === 'string' || !view) return `the machine ${row.machine} of ${row.name} is not in ${file}: no view of it is opened`
  const ps = await $.process.run([...PS_ARGV], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
  if (!ps || ps.exitCode !== 0) return 'the process table could not be read: no view is opened'
  const tabs = await tabsOf($, `${root}/views`, machines, String(ps.stdout ?? ''))
  memory.backoff.delete(viewKey(view))
  for (const [pid, seen] of memory.seen ?? []) if (viewKey(seen) === viewKey(view)) memory.seen!.delete(pid)
  const kept: Kept = { closed: new Map(), file: `${root}/${CLOSED_FILE}`, machines, tabsLeft: false }
  await keepClosed($, kept, homeKey(view.machine, view.socket), undefined)
  const said = await checkAndOpen($, view, memory, shape, tabs, await voiceFiles($, root, options.keepsRelay), kept, options.now ?? Date.now())
  // The log's lines name the ssh destination; what he is shown names the machine.
  return said.replaceAll(view.dest, view.machine)
}

// How long the tab of a view just opened is looked for in the process table: iTerm2 answers before its shell shows there.
const SHOWN_TRIES = 15
const SHOWN_POLL_MS = 200

// The terminal of the tab that shows the row's view, or none where no view of it is live.
async function viewTty($: ViewHost, row: ViewHome, shape: RegExp): Promise<string | undefined> {
  const root = await stateDir($)
  const machines = parseMachines(await $.fs.read(`${root}/${MACHINES_FILE}`).then(String, () => ''))
  const view = typeof machines === 'string' ? undefined : wantedViews([row], machines, shape).wanted[0]
  if (typeof machines === 'string' || !view) return undefined
  const ps = await $.process.run([...PS_ARGV], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
  if (ps?.exitCode !== 0) return undefined
  const table = String(ps.stdout ?? '')
  const live = liveViews(table, shape, await tabsOf($, `${root}/views`, machines, table)).find(one => viewKey(one) === viewKey(view))
  const tty = live && table.split('\n').map(line => PS_LINE.exec(line)).find(m => m?.[1] === live.pid)?.[2]
  return tty !== undefined && /^ttys\d+$/.test(tty) ? `/dev/${tty}` : undefined
}

// The row's view for a caller that then brings its tab forward (view-show.sh): the terminal of the live one, else of the
// one opened now, as « open here » opens it. No terminal: what came of the opening, in `said`.
export async function showView($: ViewHost, row: ViewHome, options: Pick<ViewsOptions, 'now' | 'socketShape'> = {}): Promise<{ tty: string } | { said: string }> {
  const shape = options.socketShape ?? HOME_SHAPE
  const live = await viewTty($, row, shape)
  if (live !== undefined) return { tty: live }
  const said = await openView($, row, newViewsMemory(), { ...options, keepsRelay: true })
  for (let tried = 0; tried < SHOWN_TRIES; tried++) {
    const tty = await viewTty($, row, shape)
    if (tty !== undefined) return { tty }
    await $.clock.sleep(SHOWN_POLL_MS)
  }
  return { said }
}

/**
 * The window of a session of no role made its home server's current one, so that the view shows it: the
 * view attaches to the server's own session, which shows one window to all. A window that cannot be
 * shown leaves the view as it is, in one log line.
 */
export async function showWindow($: ViewHost, home: ViewHome, tmux: string): Promise<void> {
  const window = TMUX_WINDOW.exec(tmux)?.[1]
  const machines = parseMachines(await $.fs.read(`${await stateDir($)}/${MACHINES_FILE}`).then(String, () => ''))
  const dest = typeof machines === 'string' ? undefined : machines.get(home.machine.toLowerCase())
  if (window === undefined || dest === undefined || home.home === undefined || !HOME_SHAPE.test(home.home)) return
  const run = await $.process.run(readArgv(dest, `tmux -L ${home.home} select-window -t ${VIEW_SESSION}:${window}`), { timeoutMs: CHECK_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
  if (run?.exitCode !== 0) await logLine($, 'views', `the window ${window} of ${home.name} on ${home.machine} was not selected (${run ? `exit ${run.exitCode}` : 'no answer'})`)
}

/**
 * Where a session types on its home server, for a caller that reads and writes there itself: the ssh that runs a tmux
 * command, its `{}` standing for the command's words, and the pane, the first window's for an orchestrator (`tmux` null).
 * A window shown to all can change under a caller, a pane named by its id cannot. Null where no machine or home is known.
 */
export async function remotePane($: ViewHost, home: ViewHome, tmux: string | null): Promise<{ argv: string[]; pane: string } | null> {
  const pane = tmux === null ? `${VIEW_SESSION}:0` : TMUX_WINDOW.test(tmux) ? tmux.slice(tmux.lastIndexOf('%')) : undefined
  const machines = parseMachines(await $.fs.read(`${await stateDir($)}/${MACHINES_FILE}`).then(String, () => ''))
  const dest = typeof machines === 'string' ? undefined : machines.get(home.machine.toLowerCase())
  if (pane === undefined || dest === undefined || home.home === undefined || !HOME_SHAPE.test(home.home)) return null
  return { argv: readArgv(dest, `tmux -L ${home.home} {}`), pane }
}

// One tick: the machine file, the rows' home servers, the process table, then the plan run. No file
// or a refused one opens and closes nothing; a process table that cannot be read neither. Two ticks
// that overlap, in one module or two, open one view: each opening holds its view's lock and reads
// the table again under it (checkAndOpen).
export async function syncViews($: ViewHost, rows: readonly RemoteRow[], memory: ViewsMemory, options: ViewsOptions = {}): Promise<void> {
  const now = options.now ?? Date.now()
  const shape = options.socketShape ?? HOME_SHAPE
  const root = await stateDir($)
  const file = `${root}/${MACHINES_FILE}`
  const provenFile = `${root}/${PROVEN_FILE}`
  const provenRead = parseMachines(await $.fs.read(provenFile).then(String, () => ''))
  const proven: Machines = typeof provenRead === 'string' ? new Map() : provenRead
  let text = await $.fs.read(file).then(String, () => null)
  if (options.discover && (text === null || typeof parseMachines(text) !== 'string')) {
    if (await discoverMachines($, file, rows, text === null ? new Map() : parseMachines(text) as Machines, proven, memory, now)) text = await $.fs.read(file).then(String, () => null)
  }
  if (text === null) {
    await sayOnce($, memory, `no machine file at ${file}: no remote view is opened`)
    return
  }
  const machines = parseMachines(text)
  if (typeof machines === 'string') {
    await sayOnce($, memory, `the machine file ${file} is refused: ${machines}`)
    return
  }
  if (options.discover) await keepProven($, provenFile, machines, proven)
  for (const { name, machine, home } of rows) {
    if (home !== undefined) memory.homes.set(homeKey(machine, home), { name, machine, home })
  }
  if (options.listHomes) await listHomes($, machines, memory, now, shape)
  const { wanted, unmapped } = wantedViews([...memory.homes.values()], machines, shape)
  for (const row of unmapped) await sayOnce($, memory, `the machine ${row.machine} of ${row.name} is not in ${file}: no view of it is opened`)
  const ps = await $.process.run([...PS_ARGV], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
  if (!ps || ps.exitCode !== 0) {
    await logLine($, 'views', 'the process table could not be read: no view is opened or closed')
    return
  }
  const table = String(ps.stdout ?? '')
  const tabs = await tabsOf($, `${root}/views`, machines, table)
  const live = liveViews(table, shape, tabs)
  const closedFile = `${root}/${CLOSED_FILE}`
  const kept: Kept = {
    closed: parseClosed(await $.fs.read(closedFile).then(String, () => undefined)), file: closedFile, machines,
    tabsLeft: localHomeTtys(table).length > 0 || live.some(view => view.tab),
  }
  await sayEnded($, memory, live, new Map(wanted.map(view => [viewKey(view), view.name])), kept)
  const plan = planViews(wanted, live, memory.backoff, now)
  for (const view of plan.reuse) memory.backoff.delete(viewKey(view))
  for (const view of wanted) {
    if (plan.reuse.includes(view) || !endsAtOnce(memory.backoff, viewKey(view))) continue
    const { versions, refused } = memory.backoff.get(viewKey(view)) ?? {}
    if (refused !== undefined) {
      await sayOnce($, memory, refusedLine(view, versions, refused))
      continue
    }
    await sayOnce($, memory, `the view of ${view.socket} (${view.name}) on ${view.dest} ended as soon as it opened, ${VIEW_OPENINGS} times${versions ? `: ${versions}, and a client of one cannot attach to the other until that server starts again` : ''}: it is opened no more`)
  }
  for (const view of plan.close) {
    // The view's tab and ssh end, and the client with them: the remote session is detached, never ended.
    // An ssh alone ends with the loop that runs it, else that loop runs it again 5 s later and it is
    // closed again at each tick, its tab flashing.
    const killed = await $.process.run(['kill', '-TERM', view.pid, ...[view.ssh, view.loop].filter(pid => pid !== undefined)], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
    if (killed?.exitCode === 0) memory.seen?.delete(view.pid)
    await logLine($, 'views', killed?.exitCode === 0
      ? `closed a second view of ${view.socket} on ${view.dest}`
      : `the view of ${view.socket} on ${view.dest} (pid ${view.pid}) could not be closed`)
  }
  // Each try counted before the first wait: whatever runs meanwhile finds its bound set.
  for (const view of plan.check) tried(memory.backoff, viewKey(view), now)
  // Written before any view's lock is taken: the lock's bound is that of the opening alone.
  const voice = plan.check.length === 0 ? undefined : await voiceFiles($, root)
  for (const view of plan.check) {
    try {
      await checkAndOpen($, view, memory, shape, tabs, voice, kept, now)
    } catch (err) {
      await logLine($, 'views', `the view of ${view.socket} on ${view.dest}: ${messageOf(err)}`)
    }
  }
}

// Each entry of the machine file the proven file lacks, copied there under its lock: a refused
// proven file is written afresh.
async function keepProven($: ViewHost, provenFile: string, machines: Machines, proven: Machines): Promise<void> {
  if ([...machines].every(([label, dest]) => proven.get(label) === dest)) return
  await updateOver(storeIo($), provenFile, current => {
    let next = current !== undefined && typeof parseMachines(current) === 'string' ? undefined : current
    for (const [label, dest] of machines) next = withMachine(next, label, dest, true) ?? next
    return next
  }, { tries: 5 }).catch((err: unknown) => logLine($, 'views', `the proven machines file ${provenFile} could not be written: ${messageOf(err)}`))
}

// Each machine the rows or the proven file name and the machine file does not, looked for once per
// bound: its proven destination first, then its candidates; the first whose host name is that
// machine's is added to the file, under its lock, over what the file holds then; a file refused
// meanwhile, or a machine another writer added meanwhile, is left as it is. Each candidate's answer
// is logged. Whether the file was written.
async function discoverMachines($: ViewHost, file: string, rows: readonly RemoteRow[], machines: Machines, proven: Machines, memory: ViewsMemory, now: number): Promise<boolean> {
  const labels = new Map<string, string>()
  for (const row of rows) if (!machines.has(row.machine.toLowerCase())) labels.set(row.machine.toLowerCase(), row.machine)
  for (const label of proven.keys()) if (!machines.has(label) && !labels.has(label)) labels.set(label, label)
  const due = [...labels].filter(([key]) => (memory.backoff.get(`find|${key}`)?.nextAt ?? 0) <= now)
  if (due.length === 0) return false
  const home = (await $.env.get('HOME') ?? '').replace(/\/+$/, '')
  const aliases = sshAliases(String(await $.fs.read(`${home}/.ssh/config`).catch(() => '')))
  const logins = envLogins(String(await $.fs.read(`${home}/.env`).catch(() => '')))
  let written = false
  for (const [key, label] of due) {
    tried(memory.backoff, `find|${key}`, now)
    const known = proven.get(key)
    const candidates = [...new Set([...(known ? [known] : []), ...candidatesFor(label, aliases, logins)])]
    const answers: string[] = []
    let found: string | null = null
    for (const dest of candidates) {
      const probed = await $.process.run(probeArgv(dest), { timeoutMs: PROBE_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
      const answered = probed?.exitCode === 0 ? machineLabel(String(probed.stdout ?? '')) : null
      if (answered !== null && answered.toLowerCase() === key) {
        found = dest
        break
      }
      answers.push(`${dest}: ${answered !== null ? `answered as ${answered}` : causeOf(probed)}`)
    }
    if (found === null) {
      await logLine($, 'views', `no destination answers as ${label} (${candidates.length} tried${answers.length ? `: ${answers.join('; ')}` : ''}): tried again later`)
      continue
    }
    const dest = found
    const wrote = await updateOver(storeIo($), file, current => withMachine(current, key, dest), { tries: 5 }).catch((err: unknown) => {
      void logLine($, 'views', `the machine file ${file} could not be written: ${messageOf(err)}`)
      return undefined
    })
    if (wrote === undefined) continue
    memory.backoff.delete(`find|${key}`)
    written = true
    await logLine($, 'views', `the machine ${label} answers as ${dest}: written in ${file}`)
  }
  return written
}

// The machine file's next text with `label` mapped to `dest`, over what it holds: none when it is
// refused, or when it maps that label already and `replace` is not set.
export function withMachine(current: string | undefined, label: string, dest: string, replace = false): string | undefined {
  const held = current === undefined ? new Map<string, string>() : parseMachines(current)
  if (typeof held === 'string' || (held.has(label.toLowerCase()) && !replace)) return undefined
  return machinesText(new Map([...held, [label.toLowerCase(), dest]]))
}

// The home servers of each mapped machine, listed once per bound: each one listed is remembered,
// as a row's is, and forgotten the same way, when its check answers that it runs no more
// (openChecked). A machine out of reach is tried again after its bound.
async function listHomes($: ViewHost, machines: Machines, memory: ViewsMemory, now: number, shape: RegExp): Promise<void> {
  for (const [label, dest] of machines) {
    const key = `list|${dest}`
    if ((memory.backoff.get(key)?.nextAt ?? 0) > now) continue
    const listed = await $.process.run(listArgv(dest), { timeoutMs: LIST_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
    if (listed?.exitCode !== 0) {
      tried(memory.backoff, key, now)
      await logLine($, 'views', `the home servers of ${label} could not be listed on ${dest} (${causeOf(listed)}): tried again later`)
      continue
    }
    memory.backoff.set(key, { tries: 0, nextAt: now + LIST_EVERY_MS })
    for (const socket of listedHomes(String(listed.stdout ?? ''), shape)) {
      if (!memory.homes.has(homeKey(label, socket))) memory.homes.set(homeKey(label, socket), { name: socket, machine: label, home: socket })
    }
  }
}

// A home server with no live view: opened when it still runs; an ended one or a machine out of
// reach is said, and tried again after its bound. Under the view's lock, so that another session's
// module opens none at the same time, the process table is read again first: a view another one
// opened meanwhile is kept, not doubled.
async function checkAndOpen($: ViewHost, view: Wanted, memory: ViewsMemory, shape: RegExp, tabs: Tabs, voice: Voice | undefined, kept: Kept, now: number): Promise<string> {
  const dir = tabs.dir
  const path = `${dir}/${view.machine}-${view.socket}.sh`
  if (!PATH_SHAPE.test(path)) throw new Error(`the launch file's path ${path} cannot be handed to iTerm2`)
  const made = await $.process.run(['mkdir', '-p', dir], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD })
  if (made.exitCode !== 0) throw new Error(`${dir} could not be made`)
  let taken = false
  let said = `the view of ${view.socket} (${view.name}) on ${view.dest} is already open`
  await withLockOver(storeIo($), path, async () => {
    taken = true
    const ps = await $.process.run([...PS_ARGV], { timeoutMs: PS_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
    if (!ps || ps.exitCode !== 0) throw new Error('the process table could not be read again')
    const table = String(ps.stdout ?? '')
    if (liveViews(table, shape, tabs).some(live => viewKey(live) === viewKey(view))) return
    said = await openChecked($, path, view, localHomeTtys(table), memory, voice, kept, now)
  }, { tries: 0, staleMs: LOCK_STALE_MS }).catch((err: unknown) => {
    if (taken) throw err
  })
  if (!taken) {
    said = `the view of ${view.socket} on ${view.dest} is being opened by another session`
    await logLine($, 'views', said)
  }
  return said
}

// A server whose view the operator closed is checked once per LIST_EVERY_MS and opens none while it is
// the server he closed it on; one that ended, or another started under its socket, forgets his close.
async function openChecked($: ViewHost, path: string, wanted: Wanted, homeTtys: readonly string[], memory: ViewsMemory, voice: Voice | undefined, kept: Kept, now: number): Promise<string> {
  let view = wanted
  const once = async (line: string): Promise<string> => { await sayOnce($, memory, line); return line }
  const say = async (line: string): Promise<string> => { await logLine($, 'views', line); return line }
  const key = homeKey(view.machine, view.socket)
  const ended = `the home server ${view.socket} of ${view.name} runs no more on ${view.dest}: no view is opened`
  const closedLine = `the view of ${view.socket} (${view.name}) on ${view.dest} is not opened again: its tab was closed while this server runs (view-reopen.sh ${view.machine} ${view.socket} reopens it)`
  const checked = await $.process.run(checkArgv(view.dest, view.socket), { timeoutMs: CHECK_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
  if (checked?.exitCode === 1) {
    memory.homes.delete(key)
    if (kept.closed.has(key)) await keepClosed($, kept, key, undefined)
    return once(ended)
  }
  if (checked?.exitCode !== 0) {
    return say(`${view.dest} could not be reached for ${view.socket} (${checked ? `exit ${checked.exitCode}` : 'no answer'}): tried again later`)
  }
  memory.said.delete(ended)
  const closedOn = kept.closed.get(key)
  if (closedOn !== undefined && closedOn === startRead(String(checked.stdout ?? ''))) {
    memory.backoff.set(viewKey(view), { tries: 0, nextAt: now + LIST_EVERY_MS })
    return once(closedLine)
  }
  memory.said.delete(closedLine)
  if (closedOn !== undefined) await keepClosed($, kept, key, undefined)
  if (forProof(String(checked.stdout ?? ''))) {
    return once(`the home server ${view.socket} of ${view.name} on ${view.dest} was launched for a proof: no view of it is opened`)
  }
  if (unproven(String(checked.stdout ?? ''))) {
    return once(`the home server ${view.socket} of ${view.name} on ${view.dest} has not yet shown its tab there: no view is opened yet`)
  }
  // A home no row names, found by its machine's listing, is known by its socket: its tab and its lines
  // take the name of its window 0, the orchestrator's (seen 2026-12-01: « a view of orch-84a7bd60 (orch-84a7bd60) »).
  const named = nameRead(String(checked.stdout ?? ''))
  if (view.name === view.socket && named !== undefined) {
    view = { ...view, name: named }
    const key = homeKey(view.machine, view.socket)
    if (memory.homes.get(key)?.name === view.socket) memory.homes.set(key, { name: named, machine: view.machine, home: view.socket })
  }
  // Two versions apart: the attach is tried with no tab first, so a server no client can attach to opens none.
  const versions = versionsApart(String(checked.stdout ?? ''))
  if (versions !== undefined) {
    const probed = await $.process.run(attachTryArgv(view.dest, view.socket), { timeoutMs: CHECK_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
    if (!probed || probed.exitCode === 255) {
      return say(`${view.dest} could not be reached to try the attach to ${view.socket} (${probed ? 'exit 255' : 'no answer'}): tried again later`)
    }
    if (probed.exitCode !== 0) {
      const words = `${String(probed.stdout ?? '')}\n${String(probed.stderr ?? '')}`.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '' && !line.startsWith('Connection to '))
      const said = (words.at(-1) ?? `exit ${probed.exitCode}`).slice(0, 200)
      refusedAttach(memory.backoff, viewKey(view), versions, said)
      return refusedLine(view, versions, said)
    }
  }
  await writeAtomic($, path, launchScript(view.dest, view.socket, view.name, voice))
  // ORCHESTRATOR_OSASCRIPT, the launcher's own stand-in (iterm_agent.py OSASCRIPT): a run that must
  // never move the operator's screen names one that opens nothing.
  const osascript = (await $.env.get('ORCHESTRATOR_OSASCRIPT')) || 'osascript'
  const opened = await $.process.run([osascript, '-e', openScript(path, homeTtys)], { timeoutMs: OPEN_TIMEOUT_MS, cwd: CHILD_CWD }).catch(() => null)
  if (opened?.exitCode === 0) openedOnce(memory.backoff, viewKey(view), versions)
  return say(opened?.exitCode === 0
    ? `opened a view of ${view.socket} (${view.name}) on ${view.dest}`
    : `iTerm2 did not open the view of ${view.socket} on ${view.dest}${opened?.stderr ? `: ${String(opened.stderr).trim().slice(0, 200)}` : ''}`)
}
