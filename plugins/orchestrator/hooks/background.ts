// hooks/background.ts
// No session of the host runs in the background: a session lives in its terminal and ends with it.
// Two guards, in every session. On every Bash call, a command line that runs the host's CLI to start
// or resume a background session (`--bg`, `--background`, `--resume … --bg`, `attach`, `respawn`) or
// to run the daemon that hosts them (`daemon run`, or `daemon` bare, which runs it when piped) is
// refused before it runs. At start, a session that is itself a background one ends at once: the host
// marks the sessions its daemon starts with two variables, the ones its own test of a background
// session reads (isBackgroundSession), one started from the operator's own agents screen apart. The line is read by core's shell reader (core/shell.ts), the
// strings a shell runs with -c, eval runs or a shell reads on its standard input read as lines
// themselves; the CLI goes by the basenames ORCHESTRATOR_HOST_CLI spells, as the launcher's.
import { innerLine, readCommands, stdinLines, unwrapPath, type ShellCommand } from '../core/shell.ts'
import { reasonOf, type Host, type On } from './host.ts'
import { CHILD_CWD, configDir, logLine, moduleDir } from './module-io.ts'
import { hostBasenames, hostRecordOf } from './session-name.ts'

// The nouns the guards hold; `env.set` is the host's, which core does not type.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui'> & {
  env: { set?(name: string, value: string): Promise<{ deny?: string }> }
}

// The refusal of a background launch, and the end of a background session: one line, why, and
// what to do instead.
export const BACKGROUND_DENY = 'background session refused, by the operator\'s order: a session lives in its terminal and ends with it. '
  + 'Start it in a tab (the launcher\'s spawn) or run it with -p in the foreground.'
export const BACKGROUND_END = 'background session ended at start, by the operator\'s order: a session lives in its terminal and ends with it.'
// Set in every session the operator starts from the agents screen this plugin opens for him (/agents-view), by the
// screen's own --settings: the one background session he asked for (his answer, 2026-12-30), kept.
export const AGENTS_SCREEN_ENV = 'ORCHESTRATOR_AGENTS_SCREEN'
// The CLI's options whose value is the next word: that word is no subcommand.
const VALUED = new Set([
  '--model', '--name', '-n', '--effort', '--agent', '--agents', '--settings', '--permission-mode', '--add-dir',
  '--mcp-config', '--session-id', '--resume', '-r', '--plugin-dir', '--append-system-prompt', '--system-prompt',
  '--fallback-model', '--output-format', '--input-format', '--debug-file', '--setting-sources', '--cwd',
])
// The daemon's subcommands that run nothing in the background: they read it or stop it.
const DAEMON_HARMLESS = new Set(['status', 'logs', 'stop', 'uninstall'])
// The daemon's options whose value is the next word.
const DAEMON_VALUED = new Set(['--json-path', '--log-file'])
// How many strings may sit inside one another and still be read as command lines.
const STRING_DEPTH = 4

const baseName = (word: string): string => word.replace(/^.*\//, '')

// Whether the text names the host's CLI by one of its basenames, as a word.
function namesHost(text: string, hosts: readonly string[]): boolean {
  return hosts.some(host => text.split(/[^A-Za-z0-9._-]+/).includes(host))
}

// The background launches a command line holds, one short form each, none when there is none;
// `hosts` are the basenames the host's CLI goes by. A line the reader refuses (a brace expansion
// past its limit) that names the CLI is read as one.
export function backgroundLaunches(command: string, hosts: readonly string[]): string[] {
  const found: string[] = []
  const seen = (form: string): void => { if (!found.includes(form)) found.push(form) }
  try {
    launchesIn(command, hosts, 0, seen)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    if (namesHost(command, hosts)) seen('a line the reader cannot read')
  }
  return found
}

function launchesIn(line: string, hosts: readonly string[], depth: number, seen: (form: string) => void): void {
  for (const command of readCommands(line)) launchOf(command, hosts, depth, seen)
}

function launchOf(command: ShellCommand, hosts: readonly string[], depth: number, seen: (form: string) => void): void {
  const bare = unwrapPath(command.argv)
  if (command.lookup || bare.lookup) return
  const argv = bare.argv
  const text = depth < STRING_DEPTH ? innerLine(argv) : undefined
  if (text !== undefined) { launchesIn(text, hosts, depth + 1, seen); return }
  const fed = depth < STRING_DEPTH ? stdinLines({ ...command, argv }) : []
  if (fed.length > 0) { for (const line of fed) launchesIn(line, hosts, depth + 1, seen); return }
  if (!hosts.includes(baseName(argv[0] ?? ''))) return
  const form = backgroundForm(argv.slice(1))
  if (form !== undefined) seen(form)
}

// What background launch the CLI's words ask for, or undefined for none. A help flag runs
// nothing; a print run's words after its options are its prompt, never a subcommand.
export function backgroundForm(args: readonly string[]): string | undefined {
  if (args.some(word => word === '--help' || word === '-h')) return undefined
  if (args.some(word => /^--(bg|background)(=|$)/.test(word))) return '--bg'
  if (args.some(word => word === '-p' || word === '--print')) return undefined
  const at = subcommandAt(args)
  const sub = at === undefined ? undefined : args[at]
  if (sub === 'attach') return 'attach'
  if (sub === 'respawn') return 'respawn'
  if (sub === 'daemon' && at !== undefined) {
    const next = args.slice(at + 1).find((word, k, rest) => !word.startsWith('-') && !DAEMON_VALUED.has(rest[k - 1] ?? ''))
    if (next === undefined || !DAEMON_HARMLESS.has(next)) return 'daemon run'
  }
  return undefined
}

// Where the CLI's subcommand sits: the first word that is no option and no option's value.
function subcommandAt(args: readonly string[]): number | undefined {
  for (let k = 0; k < args.length; k++) {
    const word = args[k] ?? ''
    if (word === '--') return undefined
    if (word.startsWith('-')) { if (VALUED.has(word)) k++; continue }
    return k
  }
  return undefined
}

// Whether the host started this session as a background one, by the variables its daemon sets
// on every session it starts: the kind `bg`, or its job directory. With neither it is no background
// session: a session that still has its terminal is never ended.
export function isBackgroundSession(kind: string | undefined, jobDir: string | undefined): boolean {
  return kind?.trim() === 'bg' || Boolean(jobDir?.trim())
}

// The basenames the host's CLI goes by: the name ORCHESTRATOR_HOST_CLI spells (empty is unset), and the launcher's default beside it.
async function hostNames($: Held): Promise<string[]> {
  return [...new Set([...hostBasenames((await $.env.get('ORCHESTRATOR_HOST_CLI')) || 'claude', null), 'claude'])] // ORCHESTRATOR_HOST_CLI's default
}

// A conversation the operator moved out of its terminal (← on an empty prompt) goes on in a background
// session: the transcript it left names that session as its continuation. Ending it lost his conversation
// from his view and, Remote Control starting it again, ended it in a loop (2026-12-11, mini-tech2): it is kept,
// and Esc in its terminal brings it back.
export const BACKGROUND_KEPT = 'background session kept: it continues a conversation moved out of its terminal; Esc there brings it back.'
// How recent a transcript that names its continuation may be, in minutes: the move writes that line, and
// Remote Control starts the moved session again within minutes. Reading only recent transcripts keeps the
// search short (measured 2026-12-11: 2.3 s on a 1.7 GB store, 0.3 s on mini-tech2).
const MOVED_WITHIN_MIN = 120
// Prints each transcript the find hands it that holds the pattern ($1), and answers 0 whether one does or
// not: grep's 1 for no match is no failure.
const GREP_EACH = 'p=$1; shift; for f in "$@"; do grep -qF -- "$p" "$f" && printf \'%s\\n\' "$f"; done; exit 0'

// Whether this session continues a conversation moved out of its terminal: a transcript of the
// configuration's projects, written within two hours, names it as `continuedInSessionId`. `projects` is a
// link on every machine, followed (-H). A search that fails or runs out of time keeps the session: a doubt
// never ends it.
// A session found moved is marked by its id under the module's directory: the host starts it again on a
// resume and after each compaction, maybe hours after the move, when its source transcript is past the
// search's two hours; the mark keeps it kept for good.
async function keptMark($: Host<'env' | 'fs'>, id: string): Promise<string> {
  return `${await moduleDir($)}/background-kept-${id}`
}

/** The session this one continues, by the transcript its mark names; null where no move was marked. */
export async function movedFrom($: Host<'env' | 'fs' | 'session'>): Promise<string | null> {
  const id = await $.session.id()
  if (!id) return null
  const mark = String(await $.fs.read(await keptMark($, id)).catch(() => ''))
  return /([^/]+)\.jsonl\s*$/.exec(mark)?.[1] ?? null
}

async function movedFromTerminal($: Held): Promise<boolean> {
  const id = await $.session.id()
  if (!id) return false
  try {
    if (await $.fs.exists(await keptMark($, id))) return true
    const found = await $.process.run(['find', '-H', `${await configDir($)}/projects`, '-name', '*.jsonl', '-mmin', `-${MOVED_WITHIN_MIN}`,
      '-exec', 'sh', '-c', GREP_EACH, 'sh', `"continuedInSessionId":"${id}"`, '{}', '+'], { timeoutMs: 10_000, cwd: CHILD_CWD })
    if (found.exitCode === 0 && found.stdout.trim() !== '') await $.fs.write(await keptMark($, id), `${found.stdout.trim().split('\n')[0]}\n`).catch(() => undefined)
    return found.exitCode !== 0 || found.stdout.trim() !== ''
  } catch {
    return true
  }
}

// The daemon starts a moved conversation without its terminal's TMUX and TMUX_PANE, so every reader of
// its home (the launcher, the hooks, its shells) took it for outside it. The terminal it was moved out of
// still shows it, and that process's host record names this job (`parkedJobId`): its two variables are
// set again here, before any later hook reads them. A failure is logged and leaves the session as it is.
async function takeHomeAgain($: Held): Promise<void> {
  try {
    if (await $.env.get('TMUX')) return
    const job = baseName((await $.env.get('CLAUDE_JOB_DIR'))?.trim().replace(/\/+$/, '') ?? '')
    if (job === '') return
    const found = await $.process.run(['find', '-H', `${await configDir($)}/sessions`, '-name', '*.json',
      '-exec', 'sh', '-c', GREP_EACH, 'sh', `"parkedJobId":"${job}"`, '{}', '+'], { timeoutMs: 10_000, cwd: CHILD_CWD })
    for (const record of found.stdout.split('\n')) {
      const pid = /\/(\d+)\.json$/.exec(record)?.[1]
      if (pid === undefined) continue
      // The environment follows the command's words: the last occurrence is the variable.
      const words = (await $.process.run(['ps', 'eww', '-o', 'command=', '-p', pid], { timeoutMs: 5_000, cwd: CHILD_CWD })).stdout.trim().split(/\s+/)
      const last = (name: string): string | undefined => words.findLast(word => word.startsWith(`${name}=`))?.slice(name.length + 1)
      const tmux = last('TMUX')
      const pane = last('TMUX_PANE')
      if (!tmux || !pane) continue
      const refused = (await $.env.set!('TMUX', tmux)).deny ?? (await $.env.set!('TMUX_PANE', pane)).deny
      await logLine($, 'background', refused === undefined ? `home taken again from the terminal the conversation was moved out of: pane ${pane}` : `home not taken again: ${refused}`)
      return
    }
    await logLine($, 'background', `home not taken again: no process parked on job ${job} runs in a tmux pane`)
  } catch (err) {
    await logLine($, 'background', `home not taken again: ${reasonOf(err)}`)
  }
}

// How many parents the walk climbs from a shell of this session to the session's own process.
const ANCESTORS = 6

// The session's own process: the first ancestor of a shell this very session starts that has a host
// record (`<config>/sessions/<pid>.json`) and whose record names this session or no session at all.
// Null when none does, or the first recorded one names another session: a process not proved the
// session's is never signalled.
async function ownPid($: Held): Promise<string | null> {
  const records = `${await configDir($)}/sessions`
  const sessionId = await $.session.id()
  let out = await $.process.run(['sh', '-c', 'echo $PPID'], { timeoutMs: 5_000, cwd: CHILD_CWD })
  for (let i = 0; i < ANCESTORS; i++) {
    const pid = out.stdout.trim()
    if (out.exitCode !== 0 || !/^\d+$/.test(pid) || Number(pid) <= 1) return null
    if (await $.fs.exists(`${records}/${pid}.json`)) {
      const record = hostRecordOf(String(await $.fs.read(`${records}/${pid}.json`).catch(() => '')))
      return record !== null && (record.sessionId === null || record.sessionId === sessionId) ? pid : null
    }
    out = await $.process.run(['ps', '-o', 'ppid=', '-p', pid], { timeoutMs: 5_000, cwd: CHILD_CWD })
  }
  return null
}

// The host's record of a live process, as far as the twin check reads it.
export type Seen = { pid: string; id: string; name: string | null; kind: string; status: string; since: number; job: string | null; parked: string | null; cwd: string | null }

export function seenOf(text: string): Seen | null {
  try {
    const r: unknown = JSON.parse(text)
    if (!r || typeof r !== 'object') return null
    const f = r as Record<string, unknown>
    if (typeof f['sessionId'] !== 'string' || (typeof f['pid'] !== 'number' && typeof f['pid'] !== 'string')) return null
    const name = typeof f['name'] === 'string' ? f['name'].trim() : ''
    return {
      pid: String(f['pid']), id: f['sessionId'], name: name === '' ? null : name, kind: String(f['kind'] ?? ''), status: String(f['status'] ?? ''),
      since: typeof f['statusUpdatedAt'] === 'number' ? f['statusUpdatedAt'] : 0,
      job: typeof f['jobId'] === 'string' ? f['jobId'] : null, parked: typeof f['parkedJobId'] === 'string' ? f['parkedJobId'] : null,
      cwd: typeof f['cwd'] === 'string' && f['cwd'] !== '' ? f['cwd'] : null,
    }
  } catch {
    return null
  }
}

// The records, other than the session's own, that run its conversation twice: one session id beside it, or one name
// in its directory (a conversation lives in one directory; two sessions named alike in two are two conversations, as
// the reviewers of one branch name in two repositories; a directory not read is taken as the same). A terminal parked
// on a background job (`parkedJobId` is that job's id) and the job are one conversation, never a twin (measured
// 2026-12-15: after the move the terminal is a viewer of the job). A process that carries the session's id with
// another process carrying it too cannot tell which is its own: all of them are named.
export function twinsOf(records: readonly Seen[], ownId: string): { own: Seen | null; twins: Seen[] } {
  const same = records.filter(r => r.id === ownId)
  if (same.length !== 1) return { own: null, twins: same.length > 1 ? same : [] }
  const own = same[0]!
  const pair = (r: Seen): boolean => (own.job !== null && r.parked === own.job) || (r.job !== null && own.parked === r.job)
  const beside = (r: Seen): boolean => r.cwd === null || own.cwd === null || r.cwd === own.cwd
  return { own, twins: records.filter(r => r !== own && own.name !== null && r.name === own.name && beside(r) && !pair(r)) }
}

const parisTime = (ms: number): string => new Date(ms).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const describe = (r: Seen): string => `pid ${r.pid}, ${r.kind || 'session'}, id ${r.id.slice(0, 8)}, ${r.status || 'status unknown'}${r.since > 0 ? ` since ${parisTime(r.since)} Paris` : ''}`

/** The line that tells a twin: who runs beside this session, and which one is stale; ending one is the operator's word. */
export function twinLine(own: Seen | null, twins: readonly Seen[]): string {
  const name = own?.name ?? twins[0]?.name ?? null
  const head = `twin: ${own === null ? 'one session id runs in several live processes' : `another live process answers as ${name === null ? 'this conversation' : `"${name}"`}`}`
  const others = twins.map(describe).join('; ')
  const rest = own === null ? [...twins] : [own, ...twins]
  // An idle process beside a busy one is named stale, and of two idle ones the one idle the longest: two busy are the operator's to tell apart.
  const idle = rest.filter(r => r.status === 'idle')
  const stale = rest.length === 2 && idle.length === 1 ? idle[0]! : rest.length === 2 && idle.length === 2 ? [...rest].sort((a, b) => a.since - b.since)[0]! : null
  const verdict = stale === null ? 'Which one to end is the operator\'s word.' : `The stale one is pid ${stale.pid}${stale === own ? ' (this session)' : ''}; ending it is the operator's word, nothing is ended automatically.`
  return `${head}: ${others}${own === null ? '' : `. This session: ${describe(own)}`}. ${verdict}`
}

// The line a twin start left, owed to the model at its next prompt: the orchestrator reads it, then tells the operator.
let owedTwin: string | null = null

/** At a session start: tells (the log, a toast, the next prompt) when another live process runs this conversation. Never ends one. */
export async function warnOfTwin($: Held): Promise<void> {
  try {
    const id = await $.session.id()
    if (!id) return
    const dir = `${await configDir($)}/sessions`
    const seen: Seen[] = []
    for (const entry of await $.fs.list(dir)) {
      if (!/^\d+\.json$/.test(entry.name)) continue
      const record = seenOf(String(await $.fs.read(`${dir}/${entry.name}`).catch(() => '')))
      if (record !== null) seen.push(record)
    }
    const found = twinsOf(seen, id)
    const own = found.own
    // A successor starts under its predecessor's name while that one still hands over: no twin.
    const predecessor = (await $.env.get('ORCHESTRATOR_SUCCEEDS'))?.trim()
    const twins = found.twins.filter(r => r.id !== predecessor)
    if (twins.length === 0) return
    // A record outlives a process that crashed: only a live pid counts.
    const alive = await $.process.run(['ps', '-o', 'pid=', '-p', twins.map(r => r.pid).join(',')], { timeoutMs: 5_000, cwd: CHILD_CWD })
    const live = new Set(alive.stdout.split('\n').map(line => line.trim()).filter(Boolean))
    const running = twins.filter(r => live.has(r.pid))
    if (running.length === 0 || (own === null && running.length < 2)) return
    owedTwin = twinLine(own, running)
    await logLine($, 'background', owedTwin)
    $.ui.toast(owedTwin)
  } catch (err) {
    await logLine($, 'background', `twin check not made: ${reasonOf(err)}`)
  }
}

export function register(on: On<Held>): void {
  // The twin's line, owed once, reaches the session at its next prompt.
  on('prompt.submit', {}, async (_$, e, next) => {
    if (owedTwin === null) return next(e)
    const said = owedTwin
    owedTwin = null
    return next({ ...e, context: [...(e.context ?? []), said] })
  })
  // The launch guard, in every session: the operator's own as much as a launched one.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const launches = backgroundLaunches(String(e['command'] ?? ''), await hostNames($))
    if (launches.length > 0) return { deny: `${BACKGROUND_DENY} Seen: ${launches.join(', ')}.` }
    return next(e)
  }).catch(async ($, e, next) => {
    // It protects, so it fails closed: a call not yet run that names the CLI waits for a guard that can read it.
    await logLine($, 'background', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    if (next.called) return next(e)
    const command = String(e['command'] ?? '')
    const hosts = await hostNames($).catch(() => [] as string[])
    if (hosts.length === 0 || namesHost(command, hosts)) return { deny: `${BACKGROUND_DENY} The guard could not read this line (${next.error?.message ?? 'it did not finish'}), and a line that names the host's CLI waits until it can.` }
    return next(e)
  })
}

// The start guard, called by the module's one session.start handler (register.ts): a background
// session ends at once, with its one line in the module's log. A start the guard cannot read goes
// on: ending a session is never guessed.
export async function endIfBackground($: Held): Promise<void> {
  if (!isBackgroundSession(await $.env.get('CLAUDE_CODE_SESSION_KIND'), await $.env.get('CLAUDE_JOB_DIR'))) return
  if ((await $.env.get('ORCHESTRATOR_AGENTS_SCREEN')) === '1') return
  if (await movedFromTerminal($)) {
    await takeHomeAgain($)
    await logLine($, 'background', BACKGROUND_KEPT)
    $.ui.toast(BACKGROUND_KEPT)
    return
  }
  const pid = await ownPid($)
  if (pid === null) {
    await logLine($, 'background', 'the background session could not be ended: its own process was not proved')
    return
  }
  // Said before the signal: the session ends on it.
  await logLine($, 'background', BACKGROUND_END)
  $.ui.toast(BACKGROUND_END)
  const killed = await $.process.run(['kill', '-TERM', pid], { timeoutMs: 5_000, cwd: CHILD_CWD })
  if (killed.exitCode !== 0) await logLine($, 'background', `the background session could not be ended: kill ${pid} answered ${killed.exitCode}`)
}
