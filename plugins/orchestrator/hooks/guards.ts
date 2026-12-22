// hooks/guards.ts
// The guards in-process, and the walks they walk. The context gate,
// hooks/context-gate.sh ported: on every prompt of a session the
// orchestration named, the fill the gauge measured, said to the model past the
// gate — never a line the user must relay. The kill guard beside it, on every
// Bash call of a session the launcher spawned: every kill by name or pattern
// refused, since a session kills only what it started, by pid. A forced push is
// the forge's to refuse (github's `/github:protect`), never a reading of the
// command's text here. And
// the turn end: an orchestrator's, an auditor's or a coordinator's that nothing
// will wake is refused once; an orchestrator's then arms the module's tick on the
// busy agents and the pull requests, shows the idle agents' pull requests on their
// windows, and sweeps the checkouts.
//
// The engine fences $ to the file that received it — never passed across an
// import, a noun of it never read as a value — so the transcript block reader
// lives here, next to the handlers that hold $, while the name walk's logic
// stays pure in session-name.ts (readName below delegates to it over this
// file's own readers) and the turn end's pure parts in stop-gate.ts.
import {
  roleOf, walkName, hostOn, scanTail, hostBasenames, blockArgv, bytesOfBase64, hostRecordOf,
  type ReadRecord, type HostNames,
} from './session-name.ts'
import { tripGate, parseMeasure, measureFilePath, newerInstalled, generationLived, runtimeChanges, runtimeDiffArgv, homeReloadArgv, parseReload, RELOAD_SPACING_MS, type Newer } from './gauge-core.ts'
import { takeDrift } from './gauge.ts'
import { DECLARATIONS, type Declarations } from './wait.ts'
import { readAsked } from './question.ts'
import { proseQuestionsOf } from './prose.ts'
import { detectPatternKills, type Own } from './pattern-kills.ts'
import {
  withDeadline, isDegradedPass, type DegradedPass,
  listing, chainOwner, ownAgents, hostStatusOf, pullRequestOf, isSuccessorSpawn, owesNoDir, launchRefusal, launchDir, refusedLaunchLeft, isSuccessionRefusal, proseQuestionLeft,
  orchestrationOf, ownerOf, isOwnRecord, busyWake, hostTasks, NOTHING_WAKES, unboundedWait, watchedIn, watchRecordPath, unansweredQuestions, questionsLeft, willWake,
  type AgentWait, type BusyAgent, type HostStatus, type OwnAgent, type DeclaredWait,
} from './stop-gate.ts'
import { launcherOf, recordsRegistryPath } from '../core/orchestration.ts'
import { chainPath, parseChain } from '../core/chain-entries.ts'
import { agentsOf, ledgerLines } from '../core/pr-ledger.ts'
import { atRestPastCache, parseSessionRow, parseWaitRecord, readIds, refreshRowAndDeck, refusedKey, sessionKey, sessionNameOf, showPrStates, storeOf, takeBack, wokenKey } from './supervision.ts'
import { heldBy, runsHold, type Hold } from './succession-hold.ts'
import { holdOn, standingDown } from './succession-standing.ts'
import { pullRequestsRead } from './tab-state.ts'
import { fieldsOf, messageOf, reasonOf, type Host, type On, type ProcessRunResult } from './host.ts'
import { MODELS_DENY, namesTheMap, typedByOperator, mapPaths, bashWritesTheMap } from './models-guard.ts'
import { CHILD_CWD, configDir, dataDir, gateEnv, logLine, moduleDir, stateDir, writeAtomic } from './module-io.ts'
import { onClosedRow, prWake } from './ledger.ts'
import type { RecordText } from './row-owner.ts'
import { hasOwed } from './review-close.ts'
import { boundedReading, projectRecords, readyRefusal } from './unattended.ts'
import { PR_FILE_INTERVAL_MS } from './pr-file-format.ts'
import { fileWanted } from './pr-file.ts'
import { ownHeldKey, ownMissing, ownMissingBlock } from './own-readiness.ts'
import { redBlock } from './red-tests.ts'
import { readTodos } from './todo.ts'
import { laterTodo } from './todo-format.ts'

// The nouns the guards hold.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'prompt' | 'session' | 'tool' | 'clock' | 'ui' | 'settings'>
// The nouns of a tick that asks the host to reload: the tick and the turn's end both hold the command.
export type Ticking = Held & Host<'command'>

// What a call beneath answered, read for the marks of one that did not go through.
function answered(out: unknown): { isError?: unknown; deny?: unknown; isDelivered?: unknown } {
  return (typeof out === 'object' && out !== null ? out : {}) as { isError?: unknown; deny?: unknown; isDelivered?: unknown }
}

export function roleLine(role: string, root = ''): string {
  // Verbatim from hooks/context-gate.sh:57-63 — the four role answers. The
  // auditor's brief and the coordinator's skill are spelled from a root the
  // handler reads: a session's cwd is its own project, so a path relative to the
  // plugin's checkout names a file the model cannot open.
  switch (role) {
    case 'orchestrator': return 'Succeed at the next quiet boundary — run /orchestrator:succeed: spawn the successor in the operator\'s decision mode, then tell the user; do not ask.'
    case 'worker': return 'Go on with the work you hold, its corrections included, until it is delivered: this gate stops nothing in hand. You get no new row after it.'
    case 'auditor': return `Succeed at the next quiet boundary, without asking: write the one report first if it is not written, then follow « Standing context » of ${auditorBrief(root)}.`
    case 'coordinator': return `With no relay in flight, succeed as ${pluginFile(root, 'skills/coordination/SKILL.md')} « Your context » says, then tell the operator.`
    default: return ''
  }
}

// The auditor's succession brief, openable from any cwd: the shell gate spelled
// the checkout's absolute root for the same reason. The root the host sets for
// the plugin is threaded in from the handler that reads it; without one the
// spelling stays relative — the one exposure the cutover leaves standing, this
// module the only gate to carry it.
function auditorBrief(root: string): string {
  return pluginFile(root, 'templates/auditor-succession-brief.md')
}

// A file of the plugin as a role line names it: under the root when one is known.
function pluginFile(root: string, path: string): string {
  return root ? `${root.replace(/\/+$/, '')}/${path}` : path
}

export function gateAnnouncement(gate: { tripped: boolean; words: string }, role: string, root = '', set: readonly string[] = [], held?: Hold): string {
  if (!gate.tripped) return ''
  return `CONTEXT GATE: this session is at ${gate.words}.${setLine(set)} ${held === undefined ? roleLine(role, root) : `Do not succeed: ${heldBy(held)}. Go on in this session.`}`
}

// The line a session past the gate reads once when a compaction brings it back under: the figure
// re-read now, so the model stops quoting the height it held before the compaction.
export function clearedAnnouncement(reading: { context_tokens: number; context_percent: number }): string {
  return `CONTEXT GATE CLEARED: this session is back under the gate at ${reading.context_tokens.toLocaleString('en-US')} tokens (${reading.context_percent}%). Quote this figure, not an earlier one.`
}

// A newer commit installed under a running session is loaded by the reload the module asks at the
// turn's end (the operator, 2026-12-01: « on peut pas déclencher automatiquement les reload-plugins
// même ? »). This line is for the reload that did not load it. The commits are named short, as the
// deploy's status does.
export function versionAnnouncement(newer: Pick<Newer, 'own' | 'installed'>): string {
  return `NEWER VERSION: commit ${newer.installed.slice(0, 7)} of the plugins is installed and this session still runs ${newer.own.slice(0, 7)}: the reload asked at the last turn's end did not load it. Tell the operator in one line that \`/reload-plugins\` typed in this tab loads it.`
}

// Where the directory of the module's copy a session runs is kept, written at its start, a reload's too.
async function copyPath($: Host<'env'> & Partial<Host<'fs'>>, sessionId: string): Promise<string> {
  return `${await moduleDir($)}/store/copies/${sessionKey(sessionId)}`
}

// The module's lines kept for a session's next prompt (atRestPastCache).
export async function newsPath($: Host<'env'> & Partial<Host<'fs'>>, sessionId: string): Promise<string> {
  return `${await moduleDir($)}/store/news/${sessionKey(sessionId)}`
}

/** Where a session's last asked reload is kept (gauge-core.ts, `parseReload`): the status line reads it too. */
export async function reloadAskedPath($: Host<'env'> & Partial<Host<'fs'>>, sessionId: string): Promise<string> {
  return `${await moduleDir($)}/store/reloads/${sessionKey(sessionId)}`
}

// A threshold the session's environment set is the gate, however low: a session
// shown a figure off the default rule, with nothing saying where it came from,
// reads it as a fault and declines to rotate (seen live at a 1,000-token test
// gate). The variables that set it are named, and the figure is said binding.
function setLine(set: readonly string[]): string {
  return set.length === 0 ? '' : ` This threshold is set by ${set.join(' and ')} in this session's environment: it is binding, not a fault.`
}

// The thresholds the environment set, by the names it set them under.
function setNames(env: { gate?: number; gateTokens?: number }): string[] {
  const names: string[] = []
  if (env.gate !== undefined) names.push(`ORCHESTRATOR_CONTEXT_GATE=${env.gate}`)
  if (env.gateTokens !== undefined) names.push(`ORCHESTRATOR_CONTEXT_GATE_TOKENS=${env.gateTokens}`)
  return names
}

// The kill decision: nothing in a session the launcher did not mark (its build command
// exports the marker), and in a marked one every kill by name or pattern refused — pkill, killall, a
// kill whose pids come from a substitution other than `cat <file>` or from a lister
// through xargs, a kill of every process or of a process group. A session kills only
// what it started, by the pid it recorded in a file (`cmd & echo $! > <file>`, then
// `kill $(cat <file>)`; a shell variable does not outlive a Bash call, a file does). A
// kill by pattern reaches other sessions' processes (their dev servers, the sleep of
// their wait loops) — but a `pkill` of a path that is the session's own (under its scratchpad)
// reaches only its own, and passes, as does a kill of the process group of a recorded pid. The
// refusal names first the kill by a pid read from ps, which always passed.
export function killDecision(spawned: string | null | undefined, command: string, own?: Own): { deny: string } | null {
  if (!spawned) return null                        // the operator's own sessions: untouched
  const kills = detectPatternKills(command, own)
  if (kills.length === 0) return null
  return { deny: `kill refused: this session was spawned by the launcher, and it kills only what it started, by pid. What passes: \`kill <pid> …\` with the pids read from ps; the pid it recorded in a file (start it with \`cmd & echo $! > <file>\`, end it with \`kill $(cat <file>)\`); the group of a run, its orphans included (start it with \`bash -c 'set -m; cmd & echo $! > <file>'\`, end it with \`kill -- -"$(cat <file>)"\`). A kill by name or pattern can end other sessions' processes. Seen: ${kills.join(', ')}.` }
}

// The kill guard's answer when it could not run whole: the mark as last read decides.
// A session the launcher marked refuses its kills by pattern as the guard would; a mark
// never read refuses them with the reason the guard did not finish — the safe side when
// nothing says which session this is; an operator's own session is left alone.
export function guardFallback(mark: string | null | undefined, command: string, why: string, own?: Own): { deny: string } | null {
  if (mark !== undefined) return killDecision(mark, command, own)
  const kills = detectPatternKills(command, own)
  if (kills.length === 0) return null
  return { deny: `kill refused: the kill guard could not read whether the launcher spawned this session (${why}), and a kill by name or pattern waits until it can. Seen: ${kills.join(', ')}.` }
}

// prompt.submit's `context` is a list of blocks: what the model reads beside the
// prompt, each entry one block after the prompt as typed, and never shown the
// user. The announcement is one block appended after whatever the chain above
// already attached, never a newline folded into another hook's block.
function joinContext(existing: readonly string[] | undefined, line: string): readonly string[] {
  return [...(existing ?? []), line]
}

// $.fs.read carries no range — the API's own types offer only { as }, and a
// whole read is refused past 4 MiB while transcripts grow past any cap — so a
// block comes from dd through $.process.run (blockArgv): one bounded window per
// step, never the whole file, carried as bytes so a character the window cuts
// is joined whole. dd counts its windows from the file's start, so the blocks
// are aligned there; that changes only which bytes share a read, never what is
// scanned, and the short window is the one holding the file's end. Every read
// carries its own timeout: a read the caller stopped waiting for never outlives
// the bound it was given.
async function readBlock($: Held, path: string, index: number, timeoutMs: number): Promise<Uint8Array> {
  const { exitCode, stdout } = await $.process.run(blockArgv(path, index), { timeoutMs, cwd: CHILD_CWD })
  if (exitCode !== 0) throw new Error(`dd exited ${exitCode} on ${path}`)
  return bytesOfBase64(String(stdout ?? ''))
}

// How long a name walk may take when its caller sets no deadline of its own.
const NAME_WALK_MS = 5000

// The host's record of a pid, the identity rule's first half: the text, or null
// when the pid has none.
function recordReader($: Held, config: string, timeoutMs: () => number): ReadRecord {
  return async (pid: string) => {
    try {
      const text = await withDeadline($.fs.read(`${config}/sessions/${pid}.json`), timeoutMs())
      return isDegradedPass(text) ? null : String(text)
    } catch {
      return null
    }
  }
}

// The identity rule's second half: the basenames the host's binary goes by — the
// name ORCHESTRATOR_HOST_CLI spells (the launcher's default beside it) and the
// binary it resolves to through the PATH and its links.
function hostNamesReader($: Held, timeoutMs: () => number): HostNames {
  return async () => {
    const host = (await $.env.get('ORCHESTRATOR_HOST_CLI')) ?? 'claude'
    let resolved: string | null = null
    try {
      const found = await $.process.run(['sh', '-c', 'command -v -- "$1"', 'sh', host], { timeoutMs: timeoutMs(), cwd: CHILD_CWD })
      const path = found.exitCode === 0 ? String(found.stdout ?? '').trim() : ''
      if (path.startsWith('/')) resolved = (await $.fs.stat(path, { resolve: true })).realPath ?? path
    } catch { /* unresolved: the spelled name alone */ }
    return hostBasenames(host, resolved)
  }
}

// read_name() ported (session_name.py:81-92) on the identity rule: the tty
// first — a session with none (a headless run) is named by nobody — then the
// host process on it, named by its record, else its launch name, else the
// transcript's last rename. The walk itself is session-name.ts's pure core;
// this file's $ builds the readers it runs over (the fence law: $ never crosses
// an import), each bounded by what is left of `until`.
export async function readName($: Held, transcriptPath: string, sessionId = '', until = Date.now() + NAME_WALK_MS):
Promise<{ tty: string | null; name: string | null; pid: string | null; known: boolean }> {
  const left = () => Math.max(1, until - Date.now())
  return walkName(
    (argv: readonly string[]) => $.process.run(argv, { timeoutMs: left(), cwd: CHILD_CWD }),
    async (path: string) => (await $.fs.stat(path)).size,
    (path: string, index: number) => readBlock($, path, index, left()),
    transcriptPath,
    recordReader($, await configDir($), left),
    hostNamesReader($, left),
    sessionId,
  )
}

// What the session owns, for the kill guard: its id. One that cannot be read is left empty, so the
// guard refuses the more.
async function ownOf($: Held): Promise<Own> {
  try {
    return { session: await $.session.id() }
  } catch {
    return { session: '' }
  }
}

// prompt.submit's input carries no transcript path — that field belongs to the
// settings hook's payload — so the transcript is found the gauge's own way
// (context-gate.sh's reader): by session id under the projects directory,
// $.session.id() being the transcript file's name. A miss returns '': the
// rename fallback then names nothing, and a transcript nobody wrote holds no
// assistant entry either.
export async function transcriptPathOf($: Host<'env' | 'fs'>, sessionId: string): Promise<string> {
  try {
    const projects = `${await configDir($)}/projects`
    for (const entry of await $.fs.list(projects)) {
      if (entry.kind !== 'dir') continue
      const candidate = `${projects}/${entry.name}/${sessionId}.jsonl`
      if (await $.fs.exists(candidate)) return candidate
    }
  } catch { /* no projects directory: no transcript to name */ }
  return ''
}

// Whether a chain marks this tty's agent resident (`spawn --resident`): it stays up between its own background commands.
async function isResident($: Held, tty: string | null): Promise<boolean> {
  const dir = `${await dataDir($)}/chains`
  for (const entry of await $.fs.list(dir).catch(() => [])) {
    if (!entry.name.endsWith('.jsonl')) continue
    const text = await $.fs.read(`${dir}/${entry.name}`).catch(() => '')
    if (parseChain(String(text)).some(agent => agent.resident && agent.tty === tty)) return true
  }
  return false
}

// The bound of the comparison of two installed commits.
const RUNTIME_DIFF_MS = 5000
// The bound of the home servers' reload: one tmux round trip per server.
const HOME_RELOAD_MS = 10_000
const MARKETPLACE_SUFFIX = '@lounisbou'

// The plugins of the deploy's marketplace this session enabled, or null when the settings cannot be
// read: every plugin of its own commit is then taken for loaded.
async function loadedPlugins($: Held): Promise<ReadonlySet<string> | null> {
  try {
    const enabled = fieldsOf(fieldsOf(await $.settings.read())?.['enabledPlugins'])
    if (enabled === undefined) return null
    return new Set(Object.entries(enabled).flatMap(([id, on]) => (on === true && id.endsWith(MARKETPLACE_SUFFIX) ? [id.slice(0, -MARKETPLACE_SUFFIX.length)] : [])))
  } catch {
    return null
  }
}

// Every live home server reads the installed commit's tmux conf, with no restart; a reload that fails is
// said in the log and changes nothing else.
async function reloadHomes($: Held, newer: Newer): Promise<void> {
  const run = await $.process.run(homeReloadArgv(newer), { timeoutMs: HOME_RELOAD_MS, cwd: CHILD_CWD }).catch((err: unknown) => ({ exitCode: -1, stdout: '', stderr: messageOf(err) }))
  if (run.exitCode !== 0) await logLine($, 'guards', `the home servers did not all reload ${newer.installed.slice(0, 7)}'s conf: ${String(run.stderr || run.stdout || `exit ${run.exitCode}`).trim().split('\n').pop()}`)
}

// Whether the installed commit changes a runtime file of a plugin the session loaded. A comparison
// that cannot be made says yes: the notice is then given as before the comparison existed.
async function changesRuntime($: Held, newer: Newer): Promise<boolean> {
  const run = await $.process.run(runtimeDiffArgv(newer), { timeoutMs: RUNTIME_DIFF_MS, cwd: CHILD_CWD }).catch(() => null)
  if (run === null || (run.exitCode !== 0 && run.exitCode !== 1)) return true
  return run.exitCode === 1 && runtimeChanges(String(run.stdout ?? ''), newer, await loadedPlugins($)).length > 0
}

// Whether the last declared wait still stands for a turn that declared none: nothing since ended it
// (wait.ts, `standing`), the questions it waits on are the session's open ones, none answered in its tab
// nor asked since, and no row is ready with nobody on it, which declaring it again would refuse.
async function stillWaits($: Held, wait: DeclaredWait | null, sessionId: string): Promise<boolean> {
  if (wait === null) return false
  const asked = wait.asked ?? []
  if (asked.length === 0) return true
  const open = new Set((await readAsked($)).filter(entry => entry.status === 'open' && !entry.claimed && entry.sender.session === sessionId).map(entry => entry.id))
  return open.size === asked.length && asked.every(id => open.has(id)) && readyRefusal(await boundedReading($, sessionId)) === null
}

// A launch the launcher refused in a session's Bash call, with its instant and its --dir, kept in the session's store file
// until the turn end that tells it to ask: a reload of the module between the two forgets nothing. `null` clears it.
type Refusal = { line: string; at: number; dir: string | null }
async function keepRefusal($: Held, sessionId: string, refusal: Refusal | null): Promise<void> {
  await writeAtomic($, `${await storeOf($)}/${refusedKey(sessionId)}`, refusal === null ? '' : `${JSON.stringify(refusal)}\n`)
}
async function recallRefusal($: Held, sessionId: string): Promise<Refusal | null> {
  try {
    const kept = fieldsOf(JSON.parse(String(await $.fs.read(`${await storeOf($)}/${refusedKey(sessionId)}`))))
    return typeof kept?.['line'] === 'string' && typeof kept['at'] === 'number'
      ? { line: kept['line'], at: kept['at'], dir: typeof kept['dir'] === 'string' ? kept['dir'] : null }
      : null
  } catch {
    return null
  }
}

// The standing wait taken for this turn's own, said in the log: no call declares it.
async function keepWait($: Held, declarations: Declarations): Promise<void> {
  const wait = declarations.standing()
  if (wait === null) return
  declarations.keep()
  const on = wait.asked?.join(', ') || wait.blocks
  await logLine($, 'wait', `${wait.kind} wait${on ? ` on ${on}` : ''} kept, not declared again`)
}

// `declarations`: the waits this session's turns declared and its hand-over (wait.ts), read at the turn's end (supervision.ts).
export function register(on: On<Held & Host<'command'>>, declarations: Declarations = DECLARATIONS): void {
  // Module memory (`tick.memo`, a ReloadMemo), the gauge's own law: a reload resets it all. The transcript's
  // place and the version decided are the session's own, keyed by its id: after a
  // /clear the id changes and no session.start fires, so a memo held across it
  // would name the old session's transcript. `toldCommit` is the newer commit last
  // decided (told, or found to change nothing the session runs), `failed` the asked commit
  // this module found not loaded, and told.
  // `reload` is the newer commit this turn's end asks the host to load, `asked` the one it asked for:
  // a module still there at the next prompt was not replaced.
  // The launcher's mark, read once and kept: a re-entered call, or one past its
  // budget, can no longer read the environment, and the kill guard's net decides
  // on this instead. Undefined until the first read answers.
  let spawnedMark: string | null | undefined = undefined
  // The last prompt the operator typed in this session, keyed by its id like the memos
  // above: the tier map's guard stands aside when it names the map or a tier.
  let lastTyped: { sessionId: string; text: string; at: string } | null = null
  // The module's tick (moduleTick): armed by a stop a busy agent released or that leaves a pull
  // request of the orchestration open, it stands across the turns until a later stop arms it again.
  const tick: TickMemory = { timer: null, told: new Map(), own: null, busy: [], busyAt: null, watch: false, anomalies: new Set(), kept: null, memo: null, deciding: false }
  // The reasons a scratchpad stays that this module has logged: said once, not at every sweep.
  const keptSaid = new Set<string>()
  mounted = tick
  // The session whose turn end this module refused, until the host fires its stop again: one refusal a turn.
  let refused: string | null = null
  on('prompt.submit', async ($, e, next) => {
    if (typedByOperator(String(e.origin?.kind ?? ''))) {
      try {
        lastTyped = { sessionId: await $.session.id(), text: String(e.text ?? ''), at: new Date().toISOString() }
      } catch { /* no session id: the guard keeps no word of his, and stays up */ }
    }
    // The model drift the gauge measured is said on this channel — the context the
    // model reads beside the prompt, never only a toast nobody sees — whatever the
    // session's role, once.
    const blocks: string[] = []
    const drift = takeDrift()
    if (drift) blocks.push(drift)
    const answer = () => next(blocks.length === 0 ? e : { ...e, context: blocks.reduce<readonly string[]>(joinContext, e.context ?? []) })
    try {
      const sessionId = await $.session.id()
      const kept = await newsPath($, sessionId)
      const news = String(await $.fs.read(kept).catch(() => '')).trim()
      if (news !== '') {
        blocks.push(news)
        await writeAtomic($, kept, '')
        await logLine($, 'tick', `${news.split('\n').length} kept lines given with the prompt`)
      }
      if (tick.memo === null || tick.memo.sessionId !== sessionId) tick.memo = { sessionId, transcript: null, toldCommit: null, failed: null, reload: null, asked: null, past: false }
      if (tick.memo.transcript === null) {
        // A miss is looked up again: a young session's transcript appears with
        // its first turn, and a memo of the miss would pin it forever.
        const found = await transcriptPathOf($, sessionId)
        if (found) tick.memo.transcript = found
      }
      const { name, tty } = await readName($, tick.memo.transcript ?? '', sessionId)
      const role = roleOf(name)
      if (!role) return answer()                       // a session never spoken to
      // The auditor's and the coordinator's lines name a file: the plugin's own
      // directory makes it openable from any cwd. The module's environment
      // carries no CLAUDE_PLUGIN_ROOT (the host sets it for hook processes
      // only), so the root is the engine's own $.plugin.root.
      const root = role === 'auditor' || role === 'coordinator' ? $.plugin.root : ''
      let raw: string | null = null
      try { raw = await $.fs.read(measureFilePath(await configDir($), sessionId, await moduleDir($))) } catch { /* no file yet: unmeasured */ }
      const reading = parseMeasure(String(raw ?? ''))
      // The reload asked at the last turn's end left this very module in place: it loaded nothing.
      if (tick.memo.asked) {
        blocks.push(versionAnnouncement(tick.memo.asked))
        tick.memo.failed = tick.memo.asked.installed
        await markReloadFailed($, sessionId)
        tick.memo.asked = null
      }
      // A newer installed commit that changes a file the session runs is loaded at this turn's end,
      // once per commit and no sooner than RELOAD_SPACING_MS after the last, and has the home servers
      // read its conf; an orchestrator only once its generation has lived. A reload that did not load,
      // asked by a module since replaced, is told. A worker ends at its merge and keeps its version,
      // unless it was spawned resident: it ends at none.
      if (role === 'coordinator' || role === 'auditor' || (role === 'orchestrator' && generationLived(reading, Date.now()))
        || (role === 'worker' && await isResident($, tty))) {
        const newer = await newerInstalled($.plugin.root, (path: string) => $.fs.read(path), tick.memo.toldCommit)
        if (newer) {
          const { ask, decided, failed } = await weighReload($, tick.memo, newer)
          if (failed) blocks.push(versionAnnouncement(failed))
          if (decided) {
            if (await changesRuntime($, newer)) {
              if (ask) tick.memo.reload = newer
              if (role !== 'auditor') await reloadHomes($, newer)
            }
            tick.memo.toldCommit = newer.installed
          }
        }
      }
      // Unmeasured, or handed over to a successor already spawned: no gate to tell.
      if (!reading || (role === 'orchestrator' && declarations.handedOver(sessionId))) return answer()
      const env = await gateEnv($)
      const gate = tripGate(reading.context_percent, reading.context_tokens, reading.context_window, env)
      const held = gate.tripped && role === 'orchestrator' && name !== null ? (await holdOn($, name))?.hold : undefined
      const announcement = gateAnnouncement(gate, role, root, setNames(env), held)
      if (announcement) blocks.push(announcement)
      // Past the gate, then under it again (a compaction): said once, with the figure read now.
      if (gate.tripped) tick.memo.past = true
      else if (tick.memo.past) {
        tick.memo.past = false
        blocks.push(clearedAnnouncement(reading))
      }
    } catch (err) {
      // A gate that cannot measure lets the prompt through and says so once in
      // the log; the log's own failure stays quiet (the every-handler-logs rule).
      await logLine($, 'guards', messageOf(err))
    }
    return answer()
  }).catch(async ($, e, next) => {
    // The registered net the plan's every-handler rule asks validate to see:
    // the body's own catch handles what throws inside it, this one what it
    // cannot — a handler overrunning its own time bound above all (Review
    // Focus 2's law, here for the walks). Either way the prompt is let
    // through, and the state dir says why; next is replay-safe in a catch,
    // called or not.
    await logLine($, 'guards', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The reload of a newer installed commit, asked where the turn ends: the host runs it once the
  // session is idle, which this very completion still holds, so it is not awaited. Tried 2026-12-01:
  // the host then loads the changed module in the former one's place and fires its session start; the
  // former one's `after` timers run on until its hooks in flight settle (idleReload). The commit is
  // written first: a reload that cannot be remembered is not asked. A turn dead on an API error asks
  // none: the reload would end the pending relaunch's timer (resume.ts); the next turn that ends
  // otherwise asks it.
  on('turn.complete', {}, async ($, e, next) => {
    const newer = e.agentId === undefined && e.reason !== 'error' ? tick.memo?.reload ?? null : null
    if (tick.memo && newer) {
      tick.memo.reload = null
      try {
        await askReload($, tick.memo.sessionId, newer)
        tick.memo.asked = newer
      } catch (err) {
        await logLine($, 'guards', `reload not asked: ${messageOf(err)}`)
      }
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'guards', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The tier map's guard: a session of the orchestration (one whose name gives it a role)
  // that runs a Bash line overwriting the operator's map (a redirection, `tee`, `sed -i`, `mv`,
  // `cp`, `install`, `ln`) is refused: that destroys his bindings with no backup, the deletion
  // class. Unless the last prompt he typed in this session names the map or a tier: then the
  // binding is his word on the point. Mounted before the kill guard, so a Bash call reaches it
  // first; the session's role is read only for a call that writes the map. Never `ask`.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const maps = mapPaths(await stateDir($), await configDir($))
    if (!bashWritesTheMap(String(e['command'] ?? ''), maps)) return next(e)
    const sessionId = await $.session.id()
    if (lastTyped && lastTyped.sessionId === sessionId && namesTheMap(lastTyped.text)) return next(e)
    const { name } = await readName($, await transcriptPathOf($, sessionId), sessionId)
    if (!roleOf(name)) return next(e)                // the operator's own sessions: untouched
    await logLine($, 'guards', 'models guard: a Bash write of the tier map denied')
    return { deny: MODELS_DENY }
  }).catch(async ($, e, next) => {
    // A guard that could not read lets the call through, and the log says why: the map is
    // the operator's file, and a session held on the guard's own failure helps nobody.
    await logLine($, 'guards', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A reload empties the module's memory, the tick's with it, and the host's session start fires at one too:
  // an orchestrator at rest has its tick armed again, with no stop to wait for.
  on('session.start', {}, async ($, e, next) => {
    try {
      await writeAtomic($, await copyPath($, await $.session.id()), `${$.plugin.root}\n`)
    } catch (err) {
      await logLine($, 'guards', `session start: the module's copy not noted: ${messageOf(err)}`)
    }
    try {
      await armTickAtStart($, tick)
    } catch (err) {
      if (!(err instanceof GateUnread)) await logLine($, 'guards', `session start: tick not armed: ${reasonOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'guards', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // The kill guard. tool.call's input carries the tool's arguments beside the tool's name —
  // `e.command`, never a nested `input` — and the deny the engine documents for
  // the event is `{ deny: reason }`, the decision's own shape already, the
  // matcher keeping it to Bash calls. The same hook watches for the successor's
  // spawn: run without error, it is the hand-over the turn's end reads (supervision.ts).
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const command = String(e['command'] ?? '')
    try {
      spawnedMark = (await $.env.get('ORCHESTRATOR_SPAWNED')) ?? null
    } catch (err) {
      // The mark cannot be read: the decision falls to what is known of it.
      await logLine($, 'guards', messageOf(err))
      const fallback = guardFallback(spawnedMark, command, messageOf(err))
      if (fallback) return fallback
      return next(e)
    }
    const decision = killDecision(spawnedMark, command, spawnedMark && command.includes('pkill') ? await ownOf($) : undefined)
    if (decision) return decision
    const out = await next(e)
    if (!e.agentId && isSuccessorSpawn(command) && out && !answered(out).isError && !answered(out).deny) {
      try {
        declarations.handOver(await $.session.id())
      } catch (err) {
        await logLine($, 'guards', `the hand-over could not be kept: ${messageOf(err)}`)
      }
    }
    const refusal = e.agentId ? null : launchRefusal(command, out)
    if (refusal !== null) {
      try {
        await keepRefusal($, await $.session.id(), { line: refusal, at: Date.now(), dir: launchDir(command) })
      } catch (err) {
        await logLine($, 'guards', `the refused launch could not be kept: ${messageOf(err)}`)
      }
    } else if (!e.agentId && /\b(?:spawn|close|takeover)\b/.test(command) && out && !answered(out).isError && !answered(out).deny) {
      // The same spawn or close, run again and gone through (with --trust, say): the refusal it answers no longer holds the turn end.
      try {
        const dir = launchDir(command)
        // A succession names no --dir: its own retry clears the refusal it met.
        const kept = dir === null && !owesNoDir(command) ? null : await recallRefusal($, await $.session.id())
        if (kept !== null && kept.dir === dir) await keepRefusal($, await $.session.id(), null)
      } catch (err) {
        await logLine($, 'guards', `the refused launch could not be cleared: ${messageOf(err)}`)
      }
    }
    // His hold just recorded: a predecessor takes back what it handed over before anything else.
    if (!e.agentId && runsHold(command) && out && !answered(out).isError && !answered(out).deny) {
      try {
        await takeBack($, await $.session.id(), declarations)
      } catch (err) {
        await logLine($, 'guards', `the held succession could not be taken back: ${messageOf(err)}`)
      }
    }
    return out
  }).catch(async ($, e, next) => {
    // The registered net the plan's every-handler rule asks validate to see. A
    // call already run beneath is let through (next is replay-safe in a catch).
    // One not run yet — a re-entry, a guard past its budget — is decided on the
    // launcher's mark as last read: closed in a spawned session, open in one the
    // operator started, and a kill by pattern refused while the mark is unknown.
    await logLine($, 'guards', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    if (next.called) return next(e)
    const fallback = guardFallback(spawnedMark, String(e['command'] ?? ''), next.error?.message ?? 'the guard did not finish')
    return fallback ?? next(e)
  })

  // The turn end. An orchestrator, an auditor or a coordinator that declared no wait and has
  // nothing of its own running (no busy agent, no task or wake-up the host lists) is refused once;
  // a watched auditor is not, nor a session that handed over, nor one whose last wait still stands (stillWaits, in a turn
  // the coordinator's round wake opened: that wait is then the turn's own), nor one whose task
  // list, launcher listing or chain owner is unread, or whose round does not answer in time. An orchestrator's acts run at the stop that passes: the module arms the tick on the
  // session's busy agents and on its pull requests, shows each idle agent's pull request on its
  // window, and sweeps the checkouts. The classic events carry the settings payload's own fields —
  // the transcript path among them — so the scope is read off the event itself. Every read races
  // one deadline; a read that fails is a log line, and the stop passes all the same.
  on('classic.Stop', async ($, e, next) => {
    // The sweep's one shot, armed once the stop is known an orchestrator's: every exit below
    // calls it before next(e), the catch too. Null until the scope is settled, so a failure
    // before it sweeps nothing.
    let sweepAtStop: (() => Promise<void>) | null = null
    try {
      const sessionId = String(e.session_id ?? '')
      const refired = e.stop_hook_active === true
      // A stop another hook already held this turn is re-fired with the marker set: its acts already
      // ran. This module's own refusal ran none: they run at the stop after it.
      if (refired && refused !== sessionId) return next(e)
      refused = null
      if (refired) await logLine($, 'guards', 'stop gate: the stop after the refusal passes')
      // The scope first, from the session itself: the launcher's listing is a call to
      // the terminal, and every agent's, auditor's and hand-started session would pay it.
      const transcript = String(e.transcript_path ?? '') || await transcriptPathOf($, sessionId)
      // One deadline over the whole handler, the name walk included: its reads are bounded.
      const until = Date.now() + await stopDeadline($)
      const { tty, name, pid } = await readName($, transcript, sessionId, until)
      if (!tty) {
        await logLine($, 'guards', "stop gate: the session's own tty cannot be read")
        return next(e)
      }
      if (!name) {
        await logLine($, 'guards', `stop gate: the session's name cannot be read on ${tty}`)
        return next(e)
      }
      const role = roleOf(name)
      // A launched session's wait with no waker or no deadline holds its turn's end once.
      const unbounded = role === 'worker' && !refired ? unboundedWait(String(e.last_assistant_message ?? ''), Date.now()) : null
      if (unbounded !== null) {
        refused = sessionId
        const below = await next(e)
        const theirs = fieldsOf(below)?.['block']
        return { ...fieldsOf(below), block: theirs ? `${theirs}\n\n${unbounded}` : unbounded }
      }
      // A worker whose own light CI run failed does not end its turn once.
      if (role === 'worker' && !refired) {
        const red = await quietly($, () => redBlock($, sessionId, null), Date.now() + await stopDeadline($), null)
        if (red !== null) {
          refused = sessionId
          const below = await next(e)
          const theirs = fieldsOf(below)?.['block']
          return { ...fieldsOf(below), block: theirs ? `${theirs}\n\n${red}` : red }
        }
      }
      if (!role || role === 'worker') return next(e)
      // A launch the launcher refused, not put to the operator since, holds an orchestrator's or a coordinator's turn end once;
      // a succession's refused close holds an auditor's too.
      const recalled = await quietly($, () => recallRefusal($, sessionId), until, null)
      const refusal = recalled !== null && (role !== 'auditor' || isSuccessionRefusal(recalled.line)) ? recalled : null
      if (refusal !== null && !refired) {
        await quietly($, () => keepRefusal($, sessionId, null), until, undefined)
        const told = (await quietly($, () => readAsked($), until, [])).some(entry => entry.sender.session === sessionId && Date.parse(entry.at) >= refusal.at)
        if (!told) {
          refused = sessionId
          const below = await next(e)
          const theirs = fieldsOf(below)?.['block']
          const line = refusedLaunchLeft(refusal.line)
          return { ...fieldsOf(below), block: theirs ? `${theirs}\n\n${line}` : line }
        }
      }
      // A question or a need put to the operator in prose, not asked with `ask`, holds the turn's end once, whatever else would let it pass.
      if (!refired) {
        const prose = await quietly($, () => proseQuestionsOf($, sessionId, String(e.last_assistant_message ?? '')), until, [])
        if (prose.length > 0) {
          refused = sessionId
          const below = await next(e)
          const theirs = fieldsOf(below)?.['block']
          const line = proseQuestionLeft(prose)
          return { ...fieldsOf(below), block: theirs ? `${theirs}\n\n${line}` : line }
        }
      }
      // The successor of a succession he holds rests: no refusal, no tick, nothing swept.
      if (role === 'orchestrator' && await standingDown($, sessionId, async () => name)) return next(e)
      // An operator wait on its questions, unchanged, is this turn's own: published again, nothing to declare.
      if (declarations.current() === null && !declarations.handedOver(sessionId) && declarations.standing()?.asked?.length
        && await quietly($, () => stillWaits($, declarations.standing(), sessionId), until, false)) await keepWait($, declarations)
      // Nothing but an agent of its own could wake it. A host that lists no tasks says nothing of them.
      const resting = !refired && declarations.current() === null && !declarations.handedOver(sessionId)
        && hostTasks(e.background_tasks, e.session_crons)?.length === 0
      if (role !== 'orchestrator' && !resting) return next(e)
      const state = await dataDir($)
      const root = $.plugin.root   // never $.env: the module's environment has no CLAUDE_PLUGIN_ROOT
      let swept = false
      if (role === 'orchestrator') sweepAtStop = async () => {
        if (swept) return
        swept = true
        await runSweep($, state, root, keptSaid, until)
      }
      const { entries, owner, agents, recordsOf, ledgerOf } = await ownScope($, { state, root, tty, name, sessionId, until })
      // An orchestrator's idle agent whose question nobody answered nor put to the operator holds its turn's end once.
      if (role === 'orchestrator' && !refired && agents.some(agent => agent.state === 'idle')) {
        const questions = unansweredQuestions(agents, await quietly($, () => agentWaits($), until, new Map()),
          (await quietly($, () => readAsked($), until, [])).map(entry => ({ session: entry.sender.session, at: entry.at })), sessionId)
        if (questions.length > 0) {
          refused = sessionId
          const below = await next(e)
          const theirs = fieldsOf(below)?.['block']
          return { ...fieldsOf(below), block: theirs ? `${theirs}\n\n${questionsLeft(questions)}` : questionsLeft(questions) }
        }
      }
      // Whatever else it runs, an orchestrator whose pull request misses the review or the E2E only it gives, or whose light CI
      // failed, does not end its turn once.
      if (role === 'orchestrator' && !refired && !declarations.handedOver(sessionId)) {
        const reading = (await ledgerOf()).length > 0 ? await quietly($, () => boundedReading($, sessionId), until, null) : null
        const found = reading === null ? [] : await quietly($, () => ownMissing($, reading), until, [])
        // One whose records wait is held once, kept with what the tick told so a reload keeps it; the rest at every turn end.
        if (found.length > 0) await quietly($, () => recallTold($, tick, new Set()), until, undefined)
        const owed = found.filter(one => one.waits === undefined || !tick.anomalies.has(ownHeldKey(one)))
        for (const one of owed) if (one.waits !== undefined) tick.anomalies.add(ownHeldKey(one))
        if (owed.length > 0) await quietly($, () => keepTold($, tick), until, undefined)
        const red = await quietly($, () => redBlock($, sessionId, reading), until, null)
        const holds = [...(owed.length > 0 ? [ownMissingBlock(owed)] : []), ...(red === null ? [] : [red])].join('\n\n')
        if (holds !== '') {
          refused = sessionId
          const below = await next(e)
          const theirs = fieldsOf(below)?.['block']
          return { ...fieldsOf(below), block: theirs ? `${theirs}\n\n${holds}` : holds }
        }
      }
      // With no owner, a chain that has entries says nothing of which of them runs.
      const waits = resting && agents.some(agent => agent.onCommand) ? await quietly($, () => agentWaits($), until, new Map()) : new Map<string, AgentWait>()
      // A to-do of its own with a wait date ahead wakes it at that date (todo.ts).
      const later = async () => {
        const wakes = laterTodo(await readTodos($, name), Date.now())
        if (wakes !== undefined) await logLine($, 'guards', `stop gate: passes on to-do ${wakes.id} dated ${wakes.at}`)
        return wakes !== undefined
      }
      if (resting && (owner !== '' || entries.length === 0) && !agents.some(agent => willWake(agent, waits))
        && !(await quietly($, later, until, false))) {
        // The turn's start cleared the row's wait and withdrew its closing proposal: the turn's end puts both back.
        if (await quietly($, () => stillWaits($, declarations.standing(), sessionId), until, true)) await keepWait($, declarations)
        // A watched auditor is never refused: the module wakes it (auditor-wake.ts).
        else if (role !== 'auditor' || watchedIn(String(await quietly($, () => $.fs.read(watchRecordPath(state, tty)), until, ''))) === null) {
          refused = sessionId
          const below = await next(e)
          const theirs = fieldsOf(below)?.['block']
          return { ...fieldsOf(below), block: theirs ? `${theirs}\n\n${NOTHING_WAKES}` : NOTHING_WAKES }
        }
      }
      if (role !== 'orchestrator') return next(e)
      await armOwnTick($, tick, { state, agents, recordsOf, ledgerOf }, sessionId, pid, until)
      // What the pull requests read of each idle agent say its window should show (over, or Ready: done).
      const read: { tty: string; pr: { state: string; ready?: boolean | undefined } }[] = []
      for (const agent of agents) {
        if (agent.state !== 'idle') continue
        const got = await pullRequestRead($, agent.tty, until)
        if (!got) continue
        const own = got.own
        // Every pull request the dispatch record entrusts to the agent counts, the branch's among them.
        const others = (await ledgerOf()).filter(line => agentsOf(line).includes(agent.label)
          && !(own !== null && line.pr === Number(own.number) && (own.repo === undefined || own.repo.toLowerCase() === line.repo.toLowerCase())))
        const together = pullRequestsRead([...(own === null ? [] : [own]), ...await Promise.all(others.map(line => otherPullRequestRead($, line.repo, line.pr, until)))])
        if (together) read.push({ tty: agent.tty, pr: together })
      }
      await inTime($, () => showPrStates($, read), until)
      await sweepAtStop?.()
      return next(e)
    } catch (err) {
      // A read that failed lets the stop pass — one line, already written where it failed;
      // anything else the handler broke on is said here. The stop still sweeps.
      if (!(err instanceof GateUnread)) {
        await logLine($, 'guards', `stop gate: ${reasonOf(err)}`)
      }
      await sweepAtStop?.()
      return next(e)
    }
  }).catch(async ($, e, next) => {
    // The registered net the plan's every-handler rule asks validate to see: the stop is let
    // through, the state dir says why, and next is replay-safe in a catch, called or not.
    await logLine($, 'guards', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

// The memory of the guards mounted last, for the beats below: register makes it anew.
let mounted: TickMemory | null = null

// The reload decision, asked by the five-minute beat of resting.ts and of auditor-wake.ts: a coordinator, an auditor and
// an orchestrator with nothing watched have no module tick. Nothing for the successor of a succession he holds, as the
// tick decides nothing for it.
export async function beatReload($: Ticking): Promise<void> {
  if (mounted === null) return
  const sessionId = await $.session.id()
  if (!await standingDown($, sessionId, () => sessionNameOf($, sessionId))) await idleReload($, mounted)
}

// --- the orchestrator's scope and its tick, read by the turn end and by a session's start ----

/*
 * What an orchestrator's session owns, read once: the chain entries its own session wrote that a
 * listing's glyph or the host's record say still run an agent, and the ledger lines of its
 * orchestration's records, which `recordsOf` and `ledgerOf` read the first time an act asks.
 */
async function ownScope($: Held, from: { state: string; root: string; tty: string; name: string; sessionId: string; until: number }) {
  const { state, root, tty, name, sessionId, until } = from
  // The agents of this session are the chain entries its own session wrote, still
  // running one by the listing's glyph.
  const rows = listing(await mustRun($, ['bash', launcherOf(root), 'list'], "the launcher's listing", until))
  const chain = await quietly($, () => $.fs.read(chainPath(state, tty)), until, '')
  const owner = await chainOwner($)
  if (!owner) {
    // Without the owner no chain entry is counted, and the log says why no agent of its own was seen.
    await logLine($, 'guards', 'stop gate: ITERM_SESSION_ID is not set: no chain entry is counted')
  }
  const entries = parseChain(String(chain))
  // The ledger lines of this orchestration's records, read once whichever act needs them first.
  let recordsOnce: RecordText[] | undefined
  const recordsOf = async (): Promise<RecordText[]> => {
    if (recordsOnce !== undefined) return recordsOnce
    try {
      const own = orchestrationOf(name)
      const records = await ownRecords($, await registeredRecords($, state, sessionId, own, until), own, until)
      const texts = await readRecords($, records, until)
      recordsOnce = records.map((path, n) => ({ path, text: texts[n] ?? '' }))
    } catch (err) {
      await logLine($, 'guards', `stop gate: ledger unread: ${reasonOf(err)}`)
      recordsOnce = []
    }
    return recordsOnce
  }
  let ledgerOnce: ReturnType<typeof ledgerLines> | undefined
  const ledgerOf = async () => (ledgerOnce ??= (await recordsOf()).flatMap(record => ledgerLines(record.text)))
  const hostStatus = await hostStatuses($, entries.filter(entry => entry.owner === owner).map(entry => entry.tty), until)
  const agents = ownAgents(rows, entries, owner, hostStatus)
  return { entries, owner, agents, recordsOf, ledgerOf }
}

/*
 * The module's tick armed from the scope: past its bound in one turn, a busy agent wakes the session
 * at the tick, as a pull request of the orchestration merged, closed or entering the anomaly does.
 * Run by the turn end that passes and by the session's start, a reload's too, which empties the
 * module's memory under an orchestrator that may take no turn after it.
 */
async function armOwnTick($: Ticking, tick: TickMemory, scope: Pick<Awaited<ReturnType<typeof ownScope>>, 'agents' | 'recordsOf' | 'ledgerOf'> & { state: string }, sessionId: string, pid: string | null, until: number): Promise<void> {
  const { state, agents, recordsOf, ledgerOf } = scope
  const busyNow = agents.filter(agent => agent.state === 'busy')
  tick.own = pid
  if (busyNow.length > 0) {
    tick.busy = busyNow
    tick.busyAt = 0
  }
  // An agent of its own on a closed row arms it too, for the backstop (ledger.ts), with no line.
  tick.watch = (await ledgerOf()).length > 0 || await fileWanted($, state, Date.now()) || hasOwed(sessionId)
    || await quietly($, async () => onClosedRow($, agents.map(agent => agent.label), await recordsOf()), until, false)
  if (busyNow.length > 0 || tick.watch) armTick($, tick, 0)
  await logLine($, 'guards', `stop gate: tick ${busyNow.length > 0 || tick.watch ? 'armed' : 'not armed'}: watch ${tick.watch} (${(await ledgerOf()).length} ledger lines), ${busyNow.length} busy workers, pid ${pid}`)
}

// A session's start, a reload's too: an orchestrator that is not standing down has its tick armed as its turn end would.
async function armTickAtStart($: Ticking, tick: TickMemory): Promise<void> {
  const sessionId = await $.session.id()
  const until = Date.now() + await stopDeadline($)
  const { tty, name, pid } = await readName($, await transcriptPathOf($, sessionId), sessionId, until)
  if (!tty || !name || roleOf(name) !== 'orchestrator') return
  if (await standingDown($, sessionId, async () => name)) return
  const state = await dataDir($)
  const scope = await ownScope($, { state, root: $.plugin.root, tty, name, sessionId, until })
  await armOwnTick($, tick, { ...scope, state }, sessionId, pid, until)
}

// --- the sweep (stop_gate.py:595-642) -----------------------------------------------------

// What the sweep leaves of the deadline for the stop's own answer (the python's
// SWEEP_MARGIN).
const SWEEP_MARGIN = 3.0
// How far past its deadline the run's answer may come before the module itself is read as having been suspended:
// a machine asleep stops the sweep and the module together, and both deadlines fire at the wake, when the sweep
// has had no time to say what it did.
const SWEEP_SLEPT_MS = 10_000
const TOLD_TIMEOUT_MS = 2000

const firstLine = (text: string): string => text.trim().split('\n')[0] ?? ''

// sweep_due()/sweep() ported: `workspace.sh sweep` within what is left of the deadline,
// at most once per interval, everything it does a log line — never a refusal, never a
// held stop. The stamp keeps the shell gate's own name, `sweep.stamp`, so a stamp it
// wrote still holds the interval across the cutover: its token is a time, the same
// fact whatever gate reads it. It is written BEFORE the run, so a sweep that hangs is
// not retried by every stop that follows it, and in one rename: a link planted at that name
// of the data root is replaced, never written through.
async function runSweep($: Held, stateRoot: string, root: string, keptSaid: Set<string>, until: number): Promise<void> {
  try {
    // What is left of the whole gate's deadline, minus the margin its own exit needs.
    // Under a second, or not due: nothing runs, nothing is said.
    const left = (until - Date.now()) / 1000 - SWEEP_MARGIN
    if (left < 1) return
    let mtimeMs: number | null = null
    try { mtimeMs = (await $.fs.stat(`${stateRoot}/sweep.stamp`)).mtimeMs ?? null } catch { mtimeMs = null }
    const every = (Number(await $.env.get('ORCHESTRATOR_SWEEP_INTERVAL')) || 600) * 1000
    if (mtimeMs !== null && Date.now() - mtimeMs < every) return
    await writeAtomic($, `${stateRoot}/sweep.stamp`, `${Math.floor(Date.now() / 1000)}\n`)
    // The script's own `--deadline` self-limits between items, the real bound; the
    // timeoutMs is the engine's kill of what ignores it (the python killed the process
    // group itself), and the race keeps the stop's answer inside the deadline whatever
    // happens. A run that cannot start is said as its own failure (the python's except
    // naming it, stop_gate.py:642); a run that overruns the bound is one line — it did
    // not finish.
    const ms = Math.round((left + 1.5) * 1000)
    const launched = Date.now()
    let outcome: { exitCode: number; stdout?: string; stderr?: string } | DegradedPass
    try {
      outcome = await withDeadline(
        $.process.run(
          ['bash', `${root}/skills/orchestrator/scripts/workspace.sh`, 'sweep', '--deadline', String(Math.floor(left))],
          { timeoutMs: ms, cwd: CHILD_CWD },
        ),
        ms,
      )
    } catch (err) {
      await logLine($, 'guards', `stop gate: sweep error ${reasonOf(err)}`)
      await logSweptTo($, stateRoot, launched)
      return
    }
    if (isDegradedPass(outcome)) {
      const slept = Date.now() - launched - ms
      await logLine($, 'guards', slept > SWEEP_SLEPT_MS
        ? `stop gate: sweep error the machine slept ${Math.round((Date.now() - launched) / 1000)}s: its deadline fired at the wake, not a slow sweep`
        : `stop gate: sweep error did not finish within ${Math.floor(left + 1.5)}s`)
      await logSweptTo($, stateRoot, launched)
      return
    }
    for (const line of String(outcome.stdout ?? '').split('\n')) {
      if (line.startsWith('deleted ')) await logLine($, 'guards', `stop gate: sweep deleted ${line.slice('deleted '.length)}`)
      if (line.startsWith('pushed ')) await logLine($, 'guards', `stop gate: sweep pushed ${line.slice('pushed '.length)}`)
      // A session's scratchpad has no ledger line: why it stays is read here or nowhere.
      const [, scratch] = /^kept (.+\/s\/[0-9]{12}: .+)$/.exec(line) ?? []
      if (scratch !== undefined && !keptSaid.has(scratch)) {
        keptSaid.add(scratch)
        await logLine($, 'guards', `stop gate: sweep kept ${scratch}`)
      }
    }
    // A checkout whose orchestrator and agent are gone and that cannot go: said once, when its
    // reason is first written on its ledger line.
    let journalSaid = false
    for (const line of String(outcome.stderr ?? '').split('\n')) {
      if (line.startsWith('workspace: ledger: ')) await logLine($, 'guards', `stop gate: sweep ${line.slice('workspace: '.length)}`)
      // The journal's refusal, the reason a sweep removes nothing: said once, not once per removal it stopped.
      if (line.startsWith('workspace: sweep: ') && line.includes(' not written') && !journalSaid) {
        journalSaid = true
        await logLine($, 'guards', `stop gate: ${line.slice('workspace: '.length)}`)
      }
      const [, owner, path, reason] = /^workspace: tell ([A-Za-z0-9-]+)\t([^\t]+)\t(.+)$/.exec(line) ?? []
      if (owner !== undefined && path !== undefined) await tellOfWork($, root, owner, path, `[module] workspace sweep: ${path} stays, the sweep never removes it: ${reason}`)
    }
    if (outcome.exitCode !== 0) {
      await logLine($, 'guards', `stop gate: sweep error exit ${outcome.exitCode}: ${firstLine(String(outcome.stderr ?? ''))}`)
    }
    await logSweptTo($, stateRoot, launched)
  } catch { /* the sweep never refuses or delays a stop; its failures are said above */ }
}

// Where the sweep stopped, the first line its script left (`sweep.at`): `finished`, or what it was on. A line
// an earlier sweep wrote says nothing of this one.
async function logSweptTo($: Held, stateRoot: string, launched: number): Promise<void> {
  const [first = ''] = String(await $.fs.read(`${stateRoot}/sweep.at`).catch(() => '')).split('\n')
  const [, began, at] = /^([0-9]+) (.+)$/.exec(first) ?? []
  if (at === undefined || Number(began) < launched) return
  await logLine($, 'guards', at === 'finished' ? 'stop gate: sweep finished' : `stop gate: sweep stopped at ${at}`)
}

// Work the sweep keeps, told to its orchestrator: the line is kept for that session's next prompt, and
// only once it is there is the checkout marked told. A failure is logged, and the next sweep asks again.
async function tellOfWork($: Held, root: string, owner: string, path: string, line: string): Promise<void> {
  try {
    const kept = await newsPath($, owner)
    const held = String(await $.fs.read(kept).catch(() => '')).split('\n').filter(l => l !== '')
    if (!held.includes(line)) await writeAtomic($, kept, [...held, line].join('\n'))
    const marked = await $.process.run(['bash', `${root}/skills/orchestrator/scripts/workspace.sh`, 'told', path], { timeoutMs: TOLD_TIMEOUT_MS, cwd: CHILD_CWD })
    if (marked.exitCode !== 0) throw new Error(`told exit ${marked.exitCode}`)
  } catch (err) {
    await logLine($, 'guards', `stop gate: sweep could not tell of ${path}: ${reasonOf(err)}`)
  }
}

// --- the turn end's reads -----------------------------------------------------------------

// A read that cannot be made is one log line and a stop that passes, swept. Time is the same
// failure — every read races what is left of one overall deadline.
class GateUnread extends Error {}

// The turn end's deadline: seconds, the env override the operator keeps, its default beside it.
async function stopDeadline($: Held): Promise<number> {
  const raw = await $.env.get('ORCHESTRATOR_STOP_GATE_DEADLINE')
  const n = raw === undefined ? NaN : Number(raw)
  return Number.isFinite(n) && n > 0 ? n * 1000 : 20000
}

// The race without the meaning: null when the work lost the race, threw, or the
// deadline was already spent. Each caller decides what that costs — loud (one line, the
// stop passes) or quiet (a fallback), as stop_gate.py's reads were.
async function inTime<T>($: Held, work: () => Promise<T>, until: number): Promise<T | null> {
  const left = until - Date.now()
  if (left <= 0) return null
  try {
    const outcome = await withDeadline(work(), left)
    return isDegradedPass(outcome) ? null : outcome
  } catch {
    return null
  }
}

// What the module keeps of the session's reload decisions: its transcript's place, the commit last decided, the asked
// one found not loaded, the one a turn's end asks the host to load and the one it asked for.
type ReloadMemo = { sessionId: string; transcript: string | null; toldCommit: string | null; failed: string | null; reload: Newer | null; asked: Newer | null; past: boolean }

/*
 * The module's tick and its memory: one timer, armed by a stop while an agent is busy or a pull
 * request of the orchestration is open, standing across the turns. `own`: this session's host pid,
 * whose record says whether it is between turns; `busy` and `busyAt`: the busy agents and the instant
 * their next bound falls (busyWake), null when none is; `told`, the bounds told per agent turn;
 * `watch`, whether its pull requests are read at each tick (prWake, every PR_FILE_INTERVAL_MS);
 * `anomalies`, what prWake told, kept in the session's store (wokenKey); `kept`, the session whose store was
 * read and the list it holds, null before the first tick that watches.
 */
type TickMemory = {
  timer: { cancel(): void } | null; told: Map<string, number>; own: string | null
  busy: readonly OwnAgent[]; busyAt: number | null; watch: boolean; anomalies: Set<string>
  kept: { session: string; text: string } | null
  // The module's memory of the session's reload decisions (the prompt's and the tick's alike), see idleReload.
  memo: ReloadMemo | null
  // A reload decision runs: a beat that falls beside the tick asks no second reload.
  deciding: boolean
}

// The tick armed `delay` ms from now, any timer before it cancelled; a timer no longer the one armed
// reads nothing. A clock that arms nothing is one log line, never a held stop.
function armTick($: Ticking, memory: TickMemory, delay: number): void {
  memory.timer?.cancel()
  memory.timer = null
  let timer: { cancel(): void } = { cancel: () => undefined }
  let armed: unknown
  try {
    armed = $.clock.after(Math.max(0, delay), () => moduleTick($, memory, timer))
  } catch (err) {
    void logLine($, 'guards', `module tick: not armed: ${reasonOf(err)}`)
    return
  }
  const cancel = typeof armed === 'object' && armed !== null ? (armed as { cancel?: unknown }).cancel : undefined
  if (typeof cancel === 'function') timer = { cancel: () => { Reflect.apply(cancel, armed, []) } }
  memory.timer = timer
}

/*
 * One tick: the busy agents' host records read when their bound is due, a line each for those past a
 * bound not told yet; the pull requests read in the machine's file while watched, a line each for one
 * merged, closed or entering the anomaly. The lines go as one wake, then the ended pull requests'
 * lines are archived and the timer armed again at the next bound or interval. Lines that all ask
 * nothing (prWake's `quiet`) are not woken for in a session at rest past its cache: kept for its next
 * prompt, or for the next wake. A session in a turn of
 * its own is read again a minute later, its wake kept for the turn's end; a wake the host drops or
 * refuses is told nothing: what it told is restored and tried again a minute later.
 */
async function moduleTick($: Ticking, memory: TickMemory, timer: unknown): Promise<void> {
  if (memory.timer !== timer) return
  memory.timer = null
  const was = { told: new Map(memory.told), busyAt: memory.busyAt, watch: memory.watch, anomalies: new Set(memory.anomalies) }
  try {
    // The successor of a succession he holds rests: a tick armed before his hold tells and closes nothing.
    const session = await $.session.id()
    if (await standingDown($, session, () => sessionNameOf($, session))) return
    const config = await configDir($)
    if (memory.own && hostRecordOf(String(await $.fs.read(`${config}/sessions/${memory.own}.json`).catch(() => '')))?.status === 'busy') {
      armTick($, memory, TICK_RETRY_MS)
      await logLine($, 'guards', `module tick: pid ${memory.own} busy, read again in ${TICK_RETRY_MS / 1000} s`)
      return
    }
    // A newer install is asked to load here too: an idle session has no turn end after it. A failure is logged and the tick goes on.
    try {
      await idleReload($, memory)
    } catch (err) {
      await logLine($, 'guards', `module tick: reload not decided: ${reasonOf(err)}`)
    }
    const now = Date.now()
    const lines: string[] = []
    if (memory.busyAt !== null && memory.busyAt <= now) {
      const busy = busyWake(await busyAgents($, memory.busy), memory.told, now)
      lines.push(...busy.lines)
      memory.busyAt = busy.next
    }
    let settle = async (): Promise<void> => undefined
    let quiet: readonly string[] = []
    if (memory.watch) {
      await recallTold($, memory, was.anomalies)
      const prs = await prWake($, memory.anomalies, now)
      lines.push(...prs.lines)
      quiet = prs.quiet
      memory.watch = prs.watching
      settle = prs.settle
      // The row took new pull requests while no turn ended: the deck and the remote coordinator's row say them now.
      if (prs.moved) await refreshRowAndDeck($, await $.session.id())
      await logLine($, 'guards', `module tick: ${prs.ended} ended, ${prs.lines.length} lines, watching ${prs.watching}`)
    } else await logLine($, 'guards', 'module tick: pull requests not watched')
    if (lines.length > 0) {
      const kept = await newsPath($, session)
      const held = String(await $.fs.read(kept).catch(() => '')).split('\n').filter(line => line !== '')
      const said = [...held, ...lines].join('\n')
      const rested = lines.every(line => quiet.includes(line)) ? await atRestPastCache($, session, now) : 0
      if (rested) {
        await writeAtomic($, kept, said)
        await logLine($, 'tick', `${said.split('\n').length} lines kept for ${await sessionNameOf($, session) ?? session}'s next prompt (at rest ${Math.floor(rested / 60_000)} min)`)
      } else {
        const taken: unknown = await $.prompt.submit({ text: said })
        if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the wake: ${String(taken.drop)}`)
        if (held.length > 0) await writeAtomic($, kept, '')
      }
    }
    await settle()
    await keepTold($, memory)
    const next = Math.min(memory.busyAt ?? Infinity, memory.watch ? now + PR_FILE_INTERVAL_MS : Infinity)
    if (next !== Infinity && memory.timer === null) armTick($, memory, next - now)
  } catch (err) {
    memory.told = was.told
    memory.busyAt = was.busyAt
    memory.watch = was.watch
    memory.anomalies = was.anomalies
    await logLine($, 'guards', `module tick: ${reasonOf(err)}`)
    if (memory.timer === null) armTick($, memory, TICK_RETRY_MS)
  }
}

// One decision at a time: the module's tick and a beat of the same session may fall together. A copy a reload replaced,
// which another's start says, decides none: its beats may outlive the reload.
async function idleReload($: Ticking, tick: TickMemory): Promise<void> {
  if (tick.deciding) return
  tick.deciding = true
  try {
    const running = String(await $.fs.read(await copyPath($, await $.session.id())).catch(() => '')).trim()
    if (running !== '' && running !== $.plugin.root) return
    await decideReload($, tick)
  } finally {
    tick.deciding = false
  }
}

/*
 * What a newer install calls for, the session's last asked reload read. A commit is asked once, and no two reloads within
 * RELOAD_SPACING_MS: a commit that waits is left undecided, for a later turn or beat. A module still on the commit that
 * reload left, or short of the one it asked for, finds it failed: marked for the status line, and told once.
 */
async function weighReload($: Held, memo: ReloadMemo, newer: Newer): Promise<{ ask: boolean; decided: boolean; failed: Newer | null }> {
  const last = parseReload(String(await $.fs.read(await reloadAskedPath($, memo.sessionId)).catch(() => '')))
  if (last === null) return { ask: true, decided: true, failed: null }
  const asked = last.asked === newer.installed
  const ask = !asked && !(Date.now() - last.at < RELOAD_SPACING_MS)
  let failed: Newer | null = null
  if (!ask && (asked || last.left === newer.own) && memo.failed !== last.asked) {
    memo.failed = last.asked
    failed = { ...newer, installed: last.asked }
    await markReloadFailed($, memo.sessionId)
  }
  return { ask, decided: ask || asked, failed }
}

// The last asked reload marked as not loaded; a mark that cannot be written is logged, and nothing else waits on it.
async function markReloadFailed($: Held, sessionId: string): Promise<void> {
  try {
    const path = await reloadAskedPath($, sessionId)
    const line = String(await $.fs.read(path).catch(() => '')).trim()
    if (line && !line.endsWith(' failed')) await writeAtomic($, path, `${line} failed\n`)
  } catch (err) {
    await logLine($, 'guards', `failed reload not marked: ${messageOf(err)}`)
  }
}

// The reload of a newer install, decided by the module's tick or a beat of a session that takes no turn after the install:
// the prompt's own decision, on the same memory and record. The conditions are the prompt's: the role, the generation's
// life (or the coordinator's and the auditor's), the spacing.
async function decideReload($: Ticking, tick: TickMemory): Promise<void> {
  const sessionId = await $.session.id()
  if (tick.memo === null || tick.memo.sessionId !== sessionId) tick.memo = { sessionId, transcript: null, toldCommit: null, failed: null, reload: null, asked: null, past: false }
  const memo = tick.memo
  if (memo.transcript === null) {
    const found = await transcriptPathOf($, sessionId)
    if (found) memo.transcript = found
  }
  const { name, pid } = await readName($, memo.transcript ?? '', sessionId)
  const role = roleOf(name)
  if (!role) return
  // A session in a turn of its own is left to it: the turn's end or a later beat decides.
  if (pid && hostRecordOf(String(await $.fs.read(`${await configDir($)}/sessions/${pid}.json`).catch(() => '')))?.status === 'busy') return
  // This copy was not replaced (idleReload) and asked a beat ago: the reload loaded nothing.
  if (memo.asked) await markReloadFailed($, sessionId)
  let raw: string | null = null
  try { raw = await $.fs.read(measureFilePath(await configDir($), sessionId, await moduleDir($))) } catch { /* no file yet: unmeasured */ }
  if (!(role === 'coordinator' || role === 'auditor' || (role === 'orchestrator' && generationLived(parseMeasure(String(raw ?? '')), Date.now())))) return
  const newer = await newerInstalled($.plugin.root, (path: string) => $.fs.read(path), memo.toldCommit)
  if (!newer) return
  const { ask, decided, failed } = await weighReload($, memo, newer)
  // A failure found here is told at the next prompt.
  if (failed) memo.asked = failed
  if (!decided) return
  memo.toldCommit = newer.installed
  if (!(await changesRuntime($, newer))) return
  if (role !== 'auditor') await reloadHomes($, newer)
  if (!ask) return
  await askReload($, sessionId, newer)
  memo.asked = newer
}

// The host is asked to load a newer installed commit: the commit is written first, so a reload that cannot be
// remembered is not asked. Asked where a turn ends, or by the tick or a beat of a session that takes no turn after the install.
async function askReload($: Ticking, sessionId: string, newer: Newer): Promise<void> {
  await writeAtomic($, await reloadAskedPath($, sessionId), `${newer.installed} ${new Date().toISOString()} ${newer.own}\n`)
  $.command.run({ command: 'reload-plugins' })
    .catch(async (err: unknown) => {
      await markReloadFailed($, sessionId)
      await logLine($, 'guards', `reload of the plugins failed: ${messageOf(err)}`)
    })
  await logLine($, 'guards', `reload asked: commit ${newer.installed.slice(0, 7)} of the plugins is installed and this session runs ${newer.own.slice(0, 7)}`)
}

// What the store holds of what this session was told, added to the memory and to what a failed tick restores:
// read once for each session id, which a /clear changes.
async function recallTold($: Held, memory: TickMemory, restored: Set<string>): Promise<void> {
  const session = await $.session.id()
  if (memory.kept?.session === session) return
  const ids = await readIds($, `${await storeOf($)}/${wokenKey(session)}`)
  for (const key of ids) {
    memory.anomalies.add(key)
    restored.add(key)
  }
  memory.kept = { session, text: JSON.stringify(ids) }
}

// What was told, written once its wake is delivered and only when it changed. A write that fails is logged and
// tried again at the next tick: the wake it follows was delivered.
async function keepTold($: Held, memory: TickMemory): Promise<void> {
  const kept = memory.kept
  const text = JSON.stringify([...memory.anomalies])
  if (kept === null || kept.text === text) return
  try {
    await writeAtomic($, `${await storeOf($)}/${wokenKey(kept.session)}`, `${text}\n`)
    kept.text = text
  } catch (err) {
    await logLine($, 'guards', `module tick: what was told not kept: ${reasonOf(err)}`)
  }
}

// The agents still busy, by the host's record of the session on each one's tty (its turn's start):
// local reads only.
async function busyAgents($: Held, agents: readonly OwnAgent[]): Promise<BusyAgent[]> {
  const config = await configDir($)
  const found: BusyAgent[] = []
  for (const agent of agents) {
    const ps = await $.process.run(['ps', '-t', agent.tty.replace(/^\/dev\//, ''), '-o', 'pid='], { timeoutMs: BUSY_READ_MS, cwd: CHILD_CWD }).catch(() => null)
    if (!ps || ps.exitCode !== 0) continue
    for (const pid of String(ps.stdout ?? '').split('\n').map(line => line.trim().split(/\s+/)[0] ?? '').filter(pid => /^\d+$/.test(pid))) {
      const record = hostRecordOf(String(await $.fs.read(`${config}/sessions/${pid}.json`).catch(() => '')))
      if (!record?.sessionId || !record.status) continue
      if (record.status === 'busy' && record.since === undefined) await logLine($, 'guards', `busy wake: ${agent.label}'s host record gives no turn start`)
      if (record.status === 'busy' && record.since !== undefined) found.push({ label: agent.label, key: `${record.sessionId} ${record.since}`, since: record.since })
      break
    }
  }
  return found
}
const BUSY_READ_MS = 2000
const TICK_RETRY_MS = 60_000

// The host's status of each tty's session: the processes on the tty, each one's host
// record read under the config dir. A tty no record answers for is left out, and its
// agent falls back to the listing's glyph — never a stop held on this read.
async function hostStatuses($: Held, ttys: readonly string[], until: number): Promise<Map<string, HostStatus>> {
  const statuses = new Map<string, HostStatus>()
  const config = await configDir($)
  for (const tty of ttys) {
    const ps = await quietly($, () => runUntil($, ['ps', '-t', tty.replace(/^\/dev\//, ''), '-o', 'pid='], until), until, null)
    if (!ps || ps.exitCode !== 0) continue
    for (const pid of String(ps.stdout ?? '').split('\n').map(line => line.trim().split(/\s+/)[0] ?? '').filter(pid => /^\d+$/.test(pid))) {
      const status = hostStatusOf(String(await quietly($, () => $.fs.read(`${config}/sessions/${pid}.json`), until, '')))
      if (status) {
        statuses.set(tty, status)
        break
      }
    }
  }
  return statuses
}

// A process the gate runs under its deadline: the race above stops the gate's wait, and
// the timeout given here stops the process itself — a hung read never outlives the stop
// it was made for.
function runUntil($: Held, argv: readonly string[], until: number, cwd?: string): Promise<ProcessRunResult> {
  const timeoutMs = Math.max(1, until - Date.now())
  return $.process.run(argv, { timeoutMs, cwd: cwd ?? CHILD_CWD })
}

// A quiet read's fallback shape.
// The wait file of each session the store holds, by its tty: what an agent's turn end said it waits on.
async function agentWaits($: Held): Promise<Map<string, AgentWait>> {
  const store = await storeOf($)
  const waits = new Map<string, AgentWait>()
  for (const entry of await $.fs.list(`${store}/sessions`).catch(() => [])) {
    if (entry.kind !== 'file') continue
    const tty = parseSessionRow(String(await $.fs.read(`${store}/sessions/${entry.name}`).catch(() => '')))?.tty
    const wait = parseWaitRecord(String(await $.fs.read(`${store}/waits/${entry.name}`).catch(() => '')))
    if (tty && wait) waits.set(tty, wait)
  }
  return waits
}

async function quietly<T>($: Held, work: () => Promise<T>, until: number, fallback: T): Promise<T> {
  const done = await inTime($, work, until)
  return done === null ? fallback : done
}

// A read the turn end stands down on: it could not be made, so the stop passes and the log says so.
async function mustRun($: Held, argv: readonly string[], what: string, until: number): Promise<string> {
  const done = await inTime($, () => runUntil($, argv, until), until)
  if (!done || done.exitCode !== 0) {
    await logLine($, 'guards', `stop gate: ${what} unread: ${!done ? 'it did not answer in time' : `it exited ${done.exitCode}`}`)
    throw new GateUnread(what)
  }
  return String(done.stdout ?? '')
}

// pull_request_of()'s reads (stop_gate.py:250-275; the launcher's host_cli_cwd): the
// host process on the agent's tty by the identity rule (hostOn: its record, else its
// basename), that process's working directory, that checkout's branch, then one gh read
// run in that checkout — the only network the turn end pays, for an idle agent alone. Any
// read that fails, or cannot answer in time, is no pull request: its window is left as it is.
// The branch's own pull request (null where the checkout's HEAD is not its head) beside the agent's checkout reads; null when none could be read.
async function pullRequestRead($: Held, tty: string, until: number): Promise<{ own: { number: string; state: string; ready?: boolean; repo?: string } | null } | null> {
  const left = () => Math.max(1, until - Date.now())
  const config = await configDir($)
  const host = await inTime($, () => hostOn(
    (argv: readonly string[]) => $.process.run(argv, { timeoutMs: left(), cwd: CHILD_CWD }),
    recordReader($, config, left),
    hostNamesReader($, left),
    tty,
  ), until)
  if (!host) return null
  const lsof = await inTime($, () => runUntil($, ['lsof', '-a', '-p', host.pid, '-d', 'cwd', '-Fn'], until), until)
  if (!lsof || lsof.exitCode !== 0) return null
  const cwd = String(lsof.stdout ?? '').split('\n').find(l => l.startsWith('n'))?.slice(1) ?? ''
  if (!cwd) return null
  const git = await inTime($, () => runUntil($, ['git', '-C', cwd, 'symbolic-ref', '--short', '-q', 'HEAD'], until), until)
  const branch = git && git.exitCode === 0 ? String(git.stdout ?? '').trim() : ''
  if (!branch) return null
  const head = await inTime($, () => runUntil($, ['git', '-C', cwd, 'rev-parse', 'HEAD'], until), until)
  const headSha = head && head.exitCode === 0 ? String(head.stdout ?? '').trim() : ''
  // One --json argument, the fields comma-joined: gh reads a second word as a second
  // positional and refuses the call. Run in the agent's checkout, the repository its
  // branch is pushed to.
  const gh = await inTime($, () => runUntil($, ['gh', 'pr', 'view', branch, '--json', 'number,state,labels,url,headRefOid'], until, cwd), until)
  if (!gh || gh.exitCode !== 0) return null
  const own = pullRequestOf(branch, String(gh.stdout ?? ''))
  if (own === null) return null
  // The branch's pull request counts only where the checkout's HEAD is its head: a long-lived branch
  // has moved past an old pull request. Only that read is skipped; the entrusted ones still count.
  if (headSha === '' || headOf(String(gh.stdout ?? '')) !== headSha) return { own: null }
  return { own }
}

// The head commit a pull request's `gh pr view --json headRefOid` answer names, or '' when none.
function headOf(answer: string): string {
  try {
    const pr: unknown = JSON.parse(answer)
    return typeof pr === 'object' && pr !== null && typeof (pr as { headRefOid?: unknown }).headRefOid === 'string' ? (pr as { headRefOid: string }).headRefOid : ''
  } catch {
    return ''
  }
}

// Another pull request entrusted to an agent, read by its repository and number: its state and
// whether it carries Ready. A read that fails or cannot answer in time is none.
async function otherPullRequestRead($: Held, repo: string, pr: number, until: number): Promise<{ state: string; ready?: boolean } | null> {
  const gh = await inTime($, () => runUntil($, ['gh', 'pr', 'view', String(pr), '-R', repo, '--json', 'number,state,labels'], until), until)
  if (!gh || gh.exitCode !== 0) return null
  const read = pullRequestOf(String(pr), String(gh.stdout ?? ''))
  return read === null ? null : { state: read.state, ...(read.ready === undefined ? {} : { ready: read.ready }) }
}

// The records of the session's orchestration (unattended.ts projectRecords), whose ledger lines the
// turn end reads: the session's own register and those another session of the machine registered that
// its orchestration owns, since a successor that never read or wrote its record registered none. A read
// that fails is no record.
// The session's own register is read first, on its own: a scan of the others that does not finish keeps it, said in the log.
async function registeredRecords($: Held, state: string, sessionId: string, own: string | null, until: number): Promise<string[]> {
  const register = await quietly($, () => $.fs.read(recordsRegistryPath(state, sessionId)), until, '')
  const mine = String(register).split('\n').map(line => line.trim()).filter(Boolean)
  const scanned = await quietly<string[] | null>($, () => projectRecords($, state, sessionId, own), until, null)
  if (scanned === null) await logLine($, 'guards', "stop gate: the orchestration's records unread: the session's own register alone is read")
  return scanned ?? mine
}

// The registered records that are this session's own: no owner file yet, or the owner file names
// the session's orchestration. A record another orchestration owns is not read, nor its goals.md:
// the session never answers for what it did not open. Each one skipped is said in the log with
// its path. A session whose orchestration is unknown owns nothing, and every owned record is skipped.
async function ownRecords($: Held, records: readonly string[], own: string | null, until: number): Promise<string[]> {
  const kept: string[] = []
  for (const path of records) {
    const owner = ownerOf(String(await quietly($, () => $.fs.read(`${path}.owner`), until, '')))
    if (isOwnRecord(owner, own)) {
      kept.push(path)
      continue
    }
    await logLine($, 'guards', `stop gate: ${path} belongs to ${owner}: not read`)
  }
  return kept
}

async function readRecords($: Held, records: readonly string[], until: number): Promise<string[]> {
  const texts: string[] = []
  for (const path of records) texts.push(String(await quietly($, () => $.fs.read(path), until, '')))
  return texts
}
