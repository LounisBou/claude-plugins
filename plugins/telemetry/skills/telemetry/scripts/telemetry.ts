// telemetry — the writer and the exporter of the session events.
//
//   telemetry.ts append   --config <dir>                  JSON lines on stdin, redacted, appended
//   telemetry.ts check    --config <dir>                  the scan of the store; exit 1 on a finding
//   telemetry.ts export   --config <dir>                  check, then commit and push to the logs repository
//   telemetry.ts export   --auto [--foreground] --config <dir>
//                                                         the export a session's end starts: at most once a day,
//                                                         detached unless --foreground
//   telemetry.ts backfill [--calls] --config <dir> <transcript>...
//                                                         one session_summary per past transcript; with --calls, also
//                                                         one api_call per API call of the transcript
//   telemetry.ts sweep    [--auto] --config <dir>         the sessions that never ended, summarized, the settled
//                                                         round questions and the dispatch record's writes the
//                                                         orchestrator's journal holds; with --auto, at most once a day
//   telemetry.ts errors   --config <dir> [--since <ISO>] [--orchestration <name> [--plugins]]
//                                                         the failed calls since the last reading, grouped; --since reads from a time and moves no cursor;
//                                                         --orchestration keeps the calls of that orchestration's sessions, with a cursor of its own,
//                                                         --plugins adding the plugins' errors of every session
//   telemetry.ts moments  --config <dir> [--since <ISO>] [--json]
//                                                         the key moments of each session, of the last 12 hours without
//                                                         --since: loops, dear turns, waits, full contexts, pull requests
//   telemetry.ts decisions --config <dir> [--since <ISO>] [--json]
//                                                         how the recommendations put to the operator were answered, and how
//                                                         many saw a fix name the same work after, over 60 days without --since
//   telemetry.ts report   --config <dir> [--week <first day>] [--tool <owner/name>]...
//                                                         the week's cost, delay, questions, refusals and figures
//
// <dir> is the host's configuration directory; the store is <dir>/telemetry. The operator's
// ~/.env (TELEMETRY_ENV_FILE in tests) is read for its secrets, which never leave this process.
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findingCounts, findingId, parseLensDescription, parseLensFindings } from '../../../core/lens.ts'
import { parseSessionName } from '../../../core/names.ts'
import { moduleDirUnder } from '../../../core/roots.ts'
import { firstRepository, makeEvent, remoteUrlsArgv, type Event } from '../../../hooks/collect.ts'
import { planArchive } from './lib/archive.ts'
import { apiCalls, callFields, callTotals, END_SLACK_AFTER_MS, lastTurn } from './lib/cache.ts'
import { clearFailing, failingNotice, runAuto } from './lib/auto.ts'
import { baseName, errors } from './lib/errors.ts'
import { exportExclusive, logsRepo, machineName, type Git, type GitResult } from './lib/export.ts'
import { openings } from './lib/opening.ts'
import { decisions, render as renderDecisions } from './lib/decisions.ts'
import { otherMachines } from './lib/machines.ts'
import { moments, render as renderMoments } from './lib/moments.ts'
import { parseOptions, report, type Check, type Gh } from './lib/report.ts'
import { parseEnvFile, type EnvSecrets } from './lib/redact.ts'
import { append, check, eventsDir, parseEvent } from './lib/store.ts'
import { claimSweep, sweep, sweepDue } from './lib/sweep.ts'
import { summarize, summarizeFile, transcriptOf, transcriptsUnder } from './lib/transcript.ts'

export const USAGE = 'usage: telemetry.ts {append|check|export [--auto [--foreground]]|backfill [--calls]|sweep [--auto]|errors [--since <ISO>] [--orchestration <name> [--plugins]]|moments [--since <ISO>] [--json]|decisions [--since <ISO>] [--json]|report [--week <YYYY-MM-DD>] [--tool <owner/name>]...} --config <dir> [<transcript>...]'

/** A git command is never left running past this: a fetch or a push of tens of MB takes minutes on a slow link. */
export const GIT_TIMEOUT_MS = 300_000

/** gh and the report's scripts are never left running past this. */
const TOOL_TIMEOUT_MS = 60_000
/** With no `--since`, `decisions` reads this long before now. */
const DECISIONS_MS = 60 * 86_400_000

/** A command-line export waits this long for another export's lock before saying so. */
export const EXPORT_WAIT_MS = 90_000

export interface Deps {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly stdin: () => string
  readonly out: (line: string) => void
  readonly err: (line: string) => void
  readonly git: Git
  readonly now: () => number
  /** Starts `export --auto --foreground`, or `sweep --auto`, for `config` as a detached process. */
  readonly detach: (config: string, work?: 'sweep') => void
  readonly exportWaitMs: number
  /** The report's reads of GitHub and of a directory's remote, and the directory it runs in. */
  readonly gh: Gh
  /** Runs `npm run -s <script> -- --json` in the checkout the report is run in. */
  readonly check: Check
  readonly repositoryAt: (dir: string) => string | undefined
  readonly cwd: string
}

/**
 * The operator's secrets: the env file's keys and values; none when the file does not exist. Any
 * other failure to read it is an error: without its values the redaction cannot hide them.
 */
export function readSecrets(env: Deps['env']): { secrets: EnvSecrets } | { error: string } {
  const file = env['TELEMETRY_ENV_FILE'] || join(env['HOME'] || homedir(), '.env')
  try {
    return { secrets: parseEnvFile(readFileSync(file, 'utf8')) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { secrets: new Map() }
    return { error: `${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error))})` }
  }
}

/**
 * A session_end enriched with what its transcript holds; a turn_end of the session's own loop
 * followed by the `api_call` lines of the calls of the turn it ends; a subagent's `agent_closed` with
 * what its own transcript says of the run that ended; any other event as it came.
 */
export function enrich(line: string, config: string): string {
  const event = parseEvent(line)
  if (typeof event === 'string') return line
  if (event.event === 'turn_end' && event['agent'] === undefined) return enrichTurn(line, event, config)
  if (event.event === 'agent_closed' && event['kind'] === 'subagent' && typeof event['child'] === 'string') return enrichSubagent(line, event, event['child'], config)
  if (event.event !== 'session_end') return line
  const path = transcriptOf(config, event.session)
  if (path === undefined) return line
  try {
    const { title, role, effort, models, first_turn_ms, totals } = summarizeFile(path)
    return JSON.stringify({ ...event, title, role, effort, models, first_turn_ms, totals })
  } catch {
    return line
  }
}

/** The session's title, role, origin and plan, as the event that names the session carries them: what an `api_call` line takes from the `turn_end` it follows. */
const STAMPS = ['title', 'role', 'parent', 'launch_tier', 'plan'] as const

/** A turn_end, with the reasoning effort of the transcript's last turn and what opened it (opening.ts), followed by that turn's api_call lines, when it ended where the event says; as it came when the transcript cannot say. */
function enrichTurn(line: string, event: Event, config: string): string {
  const path = transcriptOf(config, event.session)
  if (path === undefined) return line
  try {
    const ended = Date.parse(event.ts)
    const duration = event['duration_ms']
    const users = openings()
    const calls = lastTurn(path, ended, { startedAt: typeof duration === 'number' ? ended - duration : undefined, onUser: users.add }) ?? []
    const prompt = calls[0]?.prompt
    const opened = prompt === undefined ? {} : { prompt, ...users.of(prompt) }
    const stamps = Object.fromEntries(STAMPS.filter(key => event[key] !== undefined).map(key => [key, event[key]]))
    // The reasoning effort of the turn's last call, as `session_end` reads it from the same transcript: known while the session runs.
    const effort = calls.map(call => call.effort).filter(known => known !== undefined).at(-1)
    return [prompt === undefined ? line : JSON.stringify({ ...event, effort, ...opened }), ...calls.map(call => JSON.stringify(makeEvent('api_call', call.start, event.session, { ...stamps, ...callFields(call) })))].join('\n')
  } catch {
    return line
  }
}

/**
 * A subagent's run end with its type and task (the host's `agent-<id>.meta.json`), and, from its
 * transcript (`<session>/subagents/agent-<id>.jsonl`), the calls of the run that ended (those that
 * began within its `duration_ms` of the event, every call before it when it has none): their count,
 * models, last effort and token sums, then one `api_call` line per call, naming the child (`agent`).
 * A review reader (core's lens.ts) also names its lens, pull request and range, read from its
 * description, and its findings by severity with their ids, read from its last answer, whose words
 * are not kept. As it came when the transcript cannot be read.
 */
function enrichSubagent(line: string, event: Event, child: string, config: string): string {
  const path = transcriptOf(config, event.session)
  if (path === undefined || !/^[\w-]+$/.test(child)) return line
  const dir = join(dirname(path), event.session, 'subagents')
  try {
    const ended = Date.parse(event.ts)
    const duration = event['duration_ms']
    const from = typeof duration === 'number' ? ended - duration - END_SLACK_AFTER_MS : -Infinity
    const body = readFileSync(join(dir, `agent-${child}.jsonl`), 'utf8')
    const calls = apiCalls(body, { sidechain: true }).filter(call => call.start >= from && call.end <= ended + END_SLACK_AFTER_MS)
    let meta: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(dir, `agent-${child}.meta.json`), 'utf8'))
      if (typeof parsed === 'object' && parsed !== null) meta = parsed as Record<string, unknown>
    } catch { /* no type or task, still the run's figures */ }
    const string = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
    const models = [...new Set(calls.map(call => call.model).filter((model): model is string => model !== undefined))].sort()
    const stamps = Object.fromEntries(STAMPS.filter(key => event[key] !== undefined).map(key => [key, event[key]]))
    const lines = calls.map(call => JSON.stringify(makeEvent('api_call', call.start, event.session, { agent: child, ...stamps, ...callFields(call) })))
    const description = string(event['description']) ?? string(meta['description'])
    const facts = description === undefined ? undefined : parseLensDescription(description)
    const reader = facts === undefined ? {} : readerFacts(facts, lastAnswer(body, from, ended + END_SLACK_AFTER_MS))
    return [JSON.stringify({
      ...event,
      subagent_type: string(event['subagent_type']) ?? string(meta['agentType']),
      description: string(event['description']) ?? string(meta['description']),
      models,
      effort: calls.map(call => call.effort).filter(effort => effort !== undefined).at(-1),
      calls: calls.length,
      totals: callTotals(calls),
      ...reader,
    }), ...lines].join('\n')
  } catch {
    return line
  }
}

/** The tool a subagent hands its report back with: the host delivers its `message` to the caller, and the reader's final text block holds a line at most. */
const HANDBACK_TOOL = 'SubagentHandback'

/**
 * The answer a subagent's transcript holds between `from` and `to`: the message of its last hand-back
 * when it handed one back (where a reader's finding lines are), else the text of its last answer;
 * empty when none.
 */
export function lastAnswer(body: string, from: number, to: number): string {
  let last = ''
  let handback = ''
  for (const line of body.split('\n')) {
    if (!line.includes('"assistant"')) continue
    try {
      const entry = JSON.parse(line) as Record<string, unknown>
      const at = Date.parse(String(entry['timestamp'] ?? ''))
      const content = (entry['message'] as Record<string, unknown> | undefined)?.['content']
      if (entry['type'] !== 'assistant' || !(at >= from && at <= to) || !Array.isArray(content)) continue
      const blocks = content.filter((block): block is Record<string, unknown> => typeof block === 'object' && block !== null)
      const text = blocks.flatMap(block => (block['type'] === 'text' ? [String(block['text'] ?? '')] : [])).join('\n')
      if (text !== '') last = text
      for (const block of blocks) {
        const message = block['type'] === 'tool_use' && block['name'] === HANDBACK_TOOL ? (block['input'] as Record<string, unknown> | undefined)?.['message'] : undefined
        if (typeof message === 'string' && message !== '') handback = message
      }
    } catch { /* a line that is no JSON is no answer */ }
  }
  return handback !== '' ? handback : last
}

/** What a review reader's run end names: its lens, pull request and range, and its findings by severity with their ids. */
function readerFacts(facts: NonNullable<ReturnType<typeof parseLensDescription>>, answer: string): Record<string, unknown> {
  const findings = parseLensFindings(answer)
  return {
    lens: facts.lens,
    target: { repo: facts.repo, pr: facts.pr },
    range: `${facts.base}..${facts.head}`,
    findings: findingCounts(findings),
    finding_ids: findings.map(finding => findingId(facts.lens, finding.file, finding.line, finding.claim)),
  }
}

/** Whether a line to append is a session's end. */
function endsSession(line: string): boolean {
  const event = parseEvent(line)
  return typeof event !== 'string' && event.event === 'session_end'
}

/** The session_summary of one past transcript, its session read from the file's name. */
export function backfillEvent(path: string, now: number): Event | undefined {
  const session = basename(path, '.jsonl')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(session)) return undefined
  const summary = summarizeFile(path)
  const at = summary.ended === undefined ? now : Date.parse(summary.ended)
  return makeEvent('session_summary', Number.isFinite(at) ? at : now, session, { ...summary, source: 'transcript' })
}

/** One api_call per API call of a past transcript; the session's title and role as its summary reads them. */
export function backfillCalls(path: string): Event[] {
  const session = basename(path, '.jsonl')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(session)) return []
  const body = readFileSync(path, 'utf8')
  const { title, role } = summarize(body)
  return apiCalls(body).map(call => makeEvent('api_call', call.start, session, { title, role, ...callFields(call) }))
}

export function run(args: readonly string[], deps: Deps): number {
  const [sub, ...rest] = args
  const at = rest.indexOf('--config')
  const config = at >= 0 ? rest[at + 1] : undefined
  if (sub === undefined || config === undefined || config === '') {
    deps.err(USAGE)
    return 2
  }
  const operands = rest.filter((_, i) => i !== at && i !== at + 1)
  const stateDir = join(config, 'telemetry')
  if (sub === 'report') {
    // Read-only and secret-free: an unreadable env file does not stop it.
    const options = parseOptions(operands)
    if (typeof options === 'string') {
      deps.err(`report: ${options}`)
      return 2
    }
    const machine = machineName(deps.env['TELEMETRY_MACHINE'] || hostname())
    for (const line of report({ config, env: deps.env, now: deps.now(), ...options, cwd: deps.cwd, gh: deps.gh, check: deps.check, repositoryAt: deps.repositoryAt, machine, others: otherMachines(stateDir, machine, deps.git) })) deps.out(line)
    return 0
  }
  if (sub === 'errors') {
    // Read-only on the events (already redacted when written): an unreadable env file does not stop it.
    const at = operands.indexOf('--since')
    const since = at >= 0 ? Date.parse(operands[at + 1] ?? '') : undefined
    if (at >= 0 && !Number.isFinite(since)) {
      deps.err('errors: --since takes an ISO time (2026-11-20T00:00:00Z)')
      return 2
    }
    const named = operands.indexOf('--orchestration')
    const orchestration = named >= 0 ? operands[named + 1] : undefined
    const plugins = operands.includes('--plugins')
    const used = new Set([...(at >= 0 ? [at, at + 1] : []), ...(named >= 0 ? [named, named + 1] : [])])
    const unknown = operands.filter((word, i) => word !== '--plugins' && !used.has(i))
    // A name that is no session name, or a flag misspelled, would read the whole machine or nothing: refused, not guessed.
    if (unknown.length > 0 || (named >= 0 && (orchestration === undefined || parseSessionName(baseName(orchestration)) === null)) || (plugins && named < 0)) {
      deps.err('errors: usage: [--since <ISO>] [--orchestration "Orch: billing" [--plugins]]; --orchestration takes a session name and --plugins goes with it')
      return 2
    }
    const scope = orchestration === undefined ? undefined : { orchestration, plugins }
    for (const line of errors({ stateDir, now: deps.now(), since, scope })) deps.out(line)
    return 0
  }
  const read = readSecrets(deps.env)
  if ('error' in read) {
    deps.err(`telemetry: ${sub} refused, nothing written or pushed: ${read.error}`)
    return 1
  }
  const { secrets } = read
  const exportOptions = () => ({
    stateDir,
    secrets,
    repo: logsRepo(deps.env, secrets),
    machine: machineName(deps.env['TELEMETRY_MACHINE'] || hostname()),
    git: deps.git,
    transcript: transcriptsUnder(config),
    archive: (machine: string, now: number) => planArchive({ moduleDir: moduleDirUnder(config, deps.env['ORCHESTRATOR_MODULE_DIR']), machine, now }),
  })
  switch (sub) {
    case 'append': {
      const raw = deps.stdin().split('\n').filter(line => line.trim() !== '')
      const lines = raw.map(line => enrich(line, config)).join('\n')
      const { refused } = append(eventsDir(stateDir), lines, secrets)
      for (const reason of refused) deps.err(`telemetry: a line was refused (${reason})`)
      try {
        // The writer's output is what the hooks module shows in the session that writes, the one its first event names: each is told once a day.
        const first = raw.map(line => parseEvent(line)).find(event => typeof event !== 'string')
        const notice = first === undefined || typeof first === 'string' ? undefined : failingNotice(stateDir, deps.now(), first.session)
        if (notice !== undefined) deps.out(notice)
      } catch (error) {
        deps.err(`telemetry: the failing export's notice was skipped: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (raw.some(line => endsSession(line))) {
        // A session's end is the trigger of the day's sweep and of the export; neither ever fails the write.
        try {
          if (sweepDue(stateDir, deps.now())) deps.detach(config, 'sweep')
        } catch (error) {
          deps.err(`telemetry: the sweep was skipped: ${error instanceof Error ? error.message : String(error)}`)
        }
        try {
          for (const line of runAuto({ ...exportOptions(), now: deps.now, foreground: false, detach: () => deps.detach(config) }).lines) deps.out(line)
        } catch (error) {
          deps.err(`telemetry: the automatic export was skipped: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return 0
    }
    case 'check': {
      const findings = check(eventsDir(stateDir), secrets)
      for (const f of findings) deps.out(`${f.file}:${f.line}: ${f.pattern}`)
      deps.out(findings.length === 0 ? 'check: no secret found' : `check: ${findings.length} finding(s)`)
      return findings.length === 0 ? 0 : 1
    }
    case 'export': {
      const options = exportOptions()
      const auto = operands.includes('--auto')
      const result = auto
        ? runAuto({ ...options, now: deps.now, foreground: operands.includes('--foreground'), detach: () => deps.detach(config) })
        : exportExclusive(options, { waitMs: deps.exportWaitMs })
      if (!auto && result.code === 0 && options.repo !== undefined) clearFailing(stateDir)
      for (const line of result.lines) deps.out(line)
      return result.code
    }
    case 'moments':
    case 'decisions': {
      const at = operands.indexOf('--since')
      const since = at >= 0 ? Date.parse(operands[at + 1] ?? '') : undefined
      const unknown = operands.filter((word, i) => word !== '--json' && !(at >= 0 && (i === at || i === at + 1)))
      if ((since !== undefined && !Number.isFinite(since)) || unknown.length > 0) {
        deps.err(`${sub}: usage: [--since <ISO>] [--json]; --since takes an ISO time (2026-11-20T00:00:00Z)`)
        return 2
      }
      if (sub === 'decisions') {
        const found = decisions(stateDir, since ?? deps.now() - DECISIONS_MS, deps.now())
        for (const line of operands.includes('--json') ? [JSON.stringify(found)] : renderDecisions(found)) deps.out(line)
        return 0
      }
      const machine = machineName(deps.env['TELEMETRY_MACHINE'] || hostname())
      const found = moments({ stateDir, machine, now: deps.now(), since, secrets, transcript: transcriptsUnder(config) })
      for (const line of operands.includes('--json') ? [JSON.stringify(found)] : renderMoments(found)) deps.out(line)
      return 0
    }
    case 'backfill': {
      const events: string[] = []
      let summaries = 0
      let calls = 0
      for (const path of operands.filter(operand => operand !== '--calls')) {
        const event = backfillEvent(path, deps.now())
        if (event === undefined) deps.err(`backfill: ${basename(path)} is not a session transcript, skipped`)
        else {
          events.push(JSON.stringify(event))
          summaries++
        }
        if (event !== undefined && operands.includes('--calls')) {
          const found = backfillCalls(path)
          calls += found.length
          events.push(...found.map(call => JSON.stringify(call)))
        }
      }
      const { written } = append(eventsDir(stateDir), events.join('\n'), secrets)
      deps.out(operands.includes('--calls') ? `backfill: ${summaries} session(s) summarized, ${calls} API call(s) read back` : `backfill: ${written} session(s) summarized`)
      return 0
    }
    case 'sweep': {
      if (operands.includes('--auto') && !claimSweep(stateDir, deps.now())) return 0
      const result = sweep({ config, stateDir, secrets, moduleDir: deps.env['ORCHESTRATOR_MODULE_DIR'], journalDir: deps.env['ORCHESTRATOR_JOURNAL_DIR'], now: deps.now() })
      for (const reason of result.refused) deps.err(`telemetry: a line was refused (${reason})`)
      const counts = result.reconciles === undefined ? '' : `, ${result.reconciles} reconciler count(s) recorded`
      deps.out(`sweep: ${result.sessions} session(s) without an end summarized, ${result.questions} round question(s) recorded, ${result.dispatches} dispatch(es) recorded${counts}`)
      return 0
    }
    default:
      deps.err(USAGE)
      return 2
  }
}

/** A command's result; one that gave no exit code says why first, so a failure is never mute. */
function outcome(result: SpawnSyncReturns<string>, timeoutMs: number): GitResult {
  const { status, signal, error, stdout, stderr } = result
  const timedOut = (error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
  const why = status !== null ? '' : timedOut ? `timed out after ${timeoutMs / 1000} s` : (error?.message ?? `killed by ${signal}`)
  return { status: status ?? 1, stdout: stdout ?? '', stderr: [why, stderr].filter(Boolean).join('\n') }
}

/** git under a deadline, never prompting for a credential, git-credential-manager included. */
export const realGit = (args: readonly string[], cwd?: string, timeoutMs = GIT_TIMEOUT_MS): GitResult => {
  const result = spawnSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    // The listing of a large archive passes the 1 MiB Node reads by default.
    maxBuffer: Infinity,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: '0' },
  })
  return outcome(result, timeoutMs)
}

/** gh under a deadline, never prompting. */
export const realGh = (args: readonly string[], timeoutMs = TOOL_TIMEOUT_MS): GitResult => {
  const result = spawnSync('gh', [...args], { encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, GH_PROMPT_DISABLED: '1' } })
  return outcome(result, timeoutMs)
}

/**
 * One of the tooling checkout's report scripts, as JSON, under a deadline. It runs only where
 * `scripts/<script>.ts` exists, so another project's own `prompts` or `rules` script is never run.
 * Its status is not read: a script that fails still printed its figures.
 */
export const realCheck: Check = (checkout, script) => {
  if (!existsSync(join(checkout, 'scripts', `${script}.ts`))) return { status: 1, stdout: '', stderr: `no scripts/${script}.ts in it, so it is not the tooling's checkout` }
  const result = spawnSync('npm', ['run', '-s', script, '--', '--json'], { cwd: checkout, encoding: 'utf8', timeout: TOOL_TIMEOUT_MS })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr || (result.error?.message ?? '') }
}

/** The `owner/name` the git remotes of a directory name, if it is a clone of one. */
export const realRepositoryAt = (dir: string): string | undefined => {
  const result = realGit(remoteUrlsArgv(dir).slice(1), dir)
  return result.status === 0 ? firstRepository(result.stdout) : undefined
}

/** The automatic export, or the day's sweep, as a process of its own, which outlives the session that started it. */
export const realDetach = (config: string, work?: 'sweep'): void => {
  const sub = work === 'sweep' ? ['sweep', '--auto'] : ['export', '--auto', '--foreground']
  const argv = ['--experimental-strip-types', '--no-warnings', fileURLToPath(import.meta.url), ...sub, '--config', config]
  spawn(process.execPath, argv, { detached: true, stdio: 'ignore', env: process.env }).unref()
}

/* node:coverage ignore next 15 */
const entry = process.argv[1]
if (entry !== undefined && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = run(process.argv.slice(2), {
    env: process.env,
    stdin: () => readFileSync(0, 'utf8'),
    out: line => process.stdout.write(`${line}\n`),
    err: line => process.stderr.write(`${line}\n`),
    git: realGit,
    now: Date.now,
    detach: realDetach,
    exportWaitMs: EXPORT_WAIT_MS,
    gh: realGh,
    check: realCheck,
    repositoryAt: realRepositoryAt,
    cwd: process.cwd(),
  })
}
