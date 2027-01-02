// hooks/machine-queue.ts
// Every command a session or one of its agents starts goes through the machine's one queue (machine-queue.sh) before it
// runs, whatever the project and whether or not it knows of a queue. Seen 2027-01-01: a project's own budget held eight
// runs that had asked for it, while a test run, a push's hooks and browsers started beside it took every core (the
// operator: « ça ne doit pas pouvoir être possible de les by-pass »). Nothing is refused, rewritten or stopped: with room
// on the machine the command starts at once, without it the call waits its turn, outside the command's own timeout.
// The known programs are the light ones, which never wait. Any other waits like a test run, so a script, a Makefile or a
// git hook that starts one is held as the run itself would be. What a line starts over ssh on another machine of the
// operator's waits in that machine's queue. A targeted run goes before a whole suite, which the pull
// request's CI plays anyway.
import { gitSubcommand, innerLine, readCommands, stdinLines, type ShellCommand } from '../core/shell.ts'
import { messageOf, type Host, type On } from './host.ts'
import { CHILD_CWD, logLine, stateDir } from './module-io.ts'
import { sshArgv } from './remote-pull.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'

/** What a command line asks of the machine, the greatest of its commands'. */
export type Demand = 'light' | 'other' | 'targeted' | 'whole'

const words = (text: string): Set<string> => new Set(text.split(/\s+/))

// Programs that read, move or send text, wait, or work on another machine.
const LIGHT = words(`: [ [[ test true false cd pwd echo printf read wait sleep exit return export unset set local shift trap source . eval
  cat head tail less more wc ls stat file tee touch mkdir rmdir rm mv cp ln chmod basename dirname realpath readlink mktemp
  grep egrep fgrep rg sed awk cut sort uniq tr diff cmp comm paste column fold nl rev xxd od strings jq yq tree du df find fd
  date cal env which type command hash id whoami hostname uname uptime sysctl sw_vers ps pgrep kill pkill lsof top vm_stat iostat memory_pressure
  git gh glab curl wget ssh scp rsync ping dig host nc open osascript pbcopy pbpaste defaults plutil launchctl tmux pm2
  sqlite3 psql mysql redis-cli md5 md5sum shasum sha256sum base64 tar gzip gunzip unzip seq expr bc xargs ruff
  for while until if case function done fi esac break continue pmset lsappinfo sips mount system_profiler ioreg uuidgen sdef screencapture log last`).add('claude') // ORCHESTRATOR_HOST_CLI's default
const INTERPRETERS = words('python python3 node bun ruby perl php deno')
// What an inline script names when it starts something else than itself.
const STARTS = /subprocess|child_process|multiprocessing|os\.system|playwright|puppeteer|selenium|Popen|execSync|spawn/
const RUNNERS = words('npx bunx pnpx uvx')
const MANAGERS = words('npm pnpm yarn bun uv poetry pipenv composer')
const MANAGER_RUNS = words('exec x dlx run run-script -s --silent --')
const TEST_PROGRAMS = words('vitest jest mocha ava playwright cypress pytest tox pest phpunit rspec ceedling ctest')
const HEAVY_PROGRAMS = words(`tsc vue-tsc eslint mypy pyright phpstan psalm vite webpack rollup next nuxt turbo nx make gmake cmake ninja cargo go
  gradle gradlew mvn xcodebuild swift flutter docker docker-compose`)
const TEST_SCRIPT = /^(test|tests|check|e2e|ci|verify|qa|coverage)([:_-].*)?$/
const HEAVY_SCRIPT = /^(build|lint|typecheck|type-check|types|analy[sz]e|stan|bundle|compile)([:_-].*)?$/
const SUITE_FILE = /(^|\/)(run[-_]?tests?|tests?|e2e)\.(sh|py|ts|js)$/
// A test file, a test's name, or an option that picks some.
const PICKS = /\.(py|[cm]?[jt]sx?|php|rb|go|sh|c)(::.*|:\d+)?$|::|^(-k|-t|-g|--grep|--filter|--testNamePattern|--last-failed|--lf|--changed|--related|related)(=|$)/

const base = (word: string): string => word.replace(/^.*\//, '')
const ORDER: readonly Demand[] = ['light', 'other', 'targeted', 'whole']
const greatest = (demands: readonly Demand[]): Demand => demands.reduce<Demand>((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), 'light')
const suite = (args: readonly string[]): Demand => (args.some(arg => PICKS.test(arg)) ? 'targeted' : 'whole')

/** What a light program is given to start: a file search's -exec, a rebase's -x, a bisection's run, a trap, a line typed in a tmux pane. */
function carried(argv: readonly string[]): Demand {
  const name = base(argv[0] ?? '')
  const args = argv.slice(1)
  const after = (flag: RegExp): readonly string[] => { const at = args.findIndex(arg => flag.test(arg)); return at < 0 ? [] : args.slice(at + 1) }
  if (name === 'find') return ofProgram(after(/^-(exec|ok)(dir)?$/), [])
  if (name === 'git') return args.includes('bisect') ? ofProgram(after(/^run$/), []) : args.includes('rebase') ? demandOf(after(/^(-x|--exec)$/)[0] ?? args.find(arg => arg.startsWith('--exec='))?.slice(7) ?? '') : 'light'
  if (name === 'trap') return demandOf(args[0] ?? '')
  // A file read into the shell: an environment's has no such name.
  if (name === 'source' || name === '.') return /\.(sh|bash|zsh)$/.test(args[0] ?? '') && !/env|activate|nvm|profile/.test(base(args[0] ?? '')) ? 'other' : 'light'
  if (name !== 'tmux') return 'light'
  // A name or a text sent to a pane is no program: only a known run counts.
  const typed = greatest(args.filter(arg => arg.includes(' ')).map(demandOf))
  return typed === 'other' ? 'light' : typed
}

function ofProgram(argv: readonly string[], stdin: readonly string[]): Demand {
  const name = base(argv[0] ?? '')
  const args = argv.slice(1)
  if (name === '') return 'light'
  if (name === 'rtk') return ofProgram(args[0] === 'proxy' ? args.slice(1) : args, stdin)
  if (TEST_PROGRAMS.has(name)) return name === 'playwright' && args[0] !== 'test' ? 'targeted' : suite(args)
  if (RUNNERS.has(name)) return ofProgram(args.filter((arg, i) => !(i < 2 && arg.startsWith('-'))), stdin)
  if (MANAGERS.has(name)) {
    let at = 0
    while (MANAGER_RUNS.has(args[at] ?? '')) at++
    const script = args[at] ?? ''
    // `npm ci` installs; a script of that name is run by `npm run ci`.
    if (script === 'ci' && at === 0) return 'other'
    if (TEST_SCRIPT.test(script)) return suite(args.slice(at + 1))
    if (HEAVY_SCRIPT.test(script)) return 'targeted'
    return at > 0 && script !== '' ? ofProgram(args.slice(at), stdin) : 'other'
  }
  if (name === 'make' || name === 'gmake') return args.some(arg => TEST_SCRIPT.test(arg)) ? 'whole' : 'targeted'
  if (name === 'go' || name === 'cargo' || name === 'swift' || name === 'flutter') return args[0] === 'test' && args.length === 1 ? 'whole' : 'targeted'
  // `docker ps` and its like only read.
  if (name === 'docker' || name === 'docker-compose') return args.some(arg => /^(build|buildx|up|run)$/.test(arg)) ? 'targeted' : 'light'
  if (HEAVY_PROGRAMS.has(name)) return 'targeted'
  // A push runs the checkout's hooks, type checkers and linters among them.
  const sub = gitSubcommand(argv)
  if (sub) return argv[sub.at] === 'push' ? 'other' : carried(argv)
  if (INTERPRETERS.has(name) || /^python3\.\d+$/.test(name)) {
    const module = args.indexOf('-m')
    if (module >= 0) return ofProgram(args.slice(module + 1), stdin) === 'light' ? 'other' : ofProgram(args.slice(module + 1), stdin)
    const inline = args.findIndex(arg => /^-[a-zA-Z]*[cepr]$/.test(arg))
    const script = args.find(arg => !arg.startsWith('-'))
    const text = inline >= 0 ? args.slice(inline + 1).join('\n') : script === undefined ? stdin.join('\n') : undefined
    if (text !== undefined) return STARTS.test(text) ? 'other' : 'light'
    return script !== undefined && SUITE_FILE.test(script) ? suite(args.filter(arg => arg !== script)) : 'other'
  }
  if (/^(ba|z|da|k)?sh$/.test(name)) {
    const script = args.find(arg => !arg.startsWith('-'))
    return script !== undefined && SUITE_FILE.test(script) ? suite(args.filter(arg => arg !== script)) : 'other'
  }
  if (SUITE_FILE.test(argv[0] ?? '')) return suite(args)
  return LIGHT.has(name) ? carried(argv) : 'other'
}

function ofCommand(command: ShellCommand, own: ReadonlySet<string>): Demand {
  // A function the line defines: its body's commands are read on their own.
  if (command.lookup || own.has(command.argv[0] ?? '')) return 'light'
  const lines = [innerLine(command.argv), ...stdinLines(command)].filter((line): line is string => line !== undefined)
  return greatest(lines.length > 0 ? lines.map(demandOf) : [ofProgram(command.argv, command.stdin)])
}

/** What a command line asks. One that cannot be read asks as an unknown program does. */
export function demandOf(line: string): Demand {
  try {
    const own = new Set([...line.matchAll(/(?:^|[\s;&{(])([A-Za-z_][\w-]*)\s*\(\)/g)].map(match => match[1] ?? ''))
    return greatest(readCommands(line).map(command => ofCommand(command, own)))
  } catch {
    return 'other'
  }
}

// The options of ssh that take the next word as their value.
const SSH_VALUED = /^-[BbcDEeFIiJLlmOopQRSWw]$/

/** What a host word names: itself, or each value its line gives the variable it holds. */
function hostsOf(word: string, line: string): string[] {
  const name = /^\$\{?(\w+)\}?$/.exec(word)?.[1]
  if (name === undefined) return [word]
  const set = [...line.matchAll(new RegExp(`(?:^|[\\s;&(])${name}=["']?([^\\s;"'&|)]+)`, 'g'))].map(match => match[1] ?? '')
  const looped = [...line.matchAll(new RegExp(`\\bfor\\s+${name}\\s+in\\s+([^;\\n]+)`, 'g'))].flatMap(match => (match[1] ?? '').split(/\s+/))
  return [...set, ...looped].filter(Boolean)
}

/** What a command line starts on other machines over ssh: each host it names, and the greatest demand made there. */
export function demandsAfar(line: string): ReadonlyMap<string, Demand> {
  const afar = new Map<string, Demand>()
  const add = (host: string, demand: Demand): void => { if (demand !== 'light') afar.set(host, greatest([afar.get(host) ?? 'light', demand])) }
  let commands: readonly ShellCommand[]
  try {
    commands = readCommands(line)
  } catch {
    return afar
  }
  for (const command of commands) {
    const inner = [innerLine(command.argv), ...stdinLines(command)].filter((each): each is string => each !== undefined)
    for (const each of inner) for (const [host, demand] of demandsAfar(each)) add(host, demand)
    if (inner.length > 0 || base(command.argv[0] ?? '') !== 'ssh') continue
    let at = 1
    while (command.argv[at]?.startsWith('-')) at += SSH_VALUED.test(command.argv[at] ?? '') ? 2 : 1
    const words = command.argv.slice(at + 1)
    // With no command, or a shell that is given none, what runs there is what the line writes to it.
    const reads = words.length === 0 || stdinLines({ ...command, argv: words.join(' ').split(/\s+/) }).length > 0
    const demand = greatest(!reads ? [demandOf(words.join(' '))] : command.stdin.length > 0 ? command.stdin.map(demandOf) : ['other'])
    for (const host of hostsOf(command.argv[at] ?? '', line)) add(host, demand)
  }
  return afar
}

/** A script's file, an installation, a package's own script: programs that are none of the project's. */
function isPlainWork(argv: readonly string[]): boolean {
  const name = base(argv[0] ?? '')
  const args = argv.slice(1)
  if (/^(ba|z|da|k)?sh$/.test(name)) return args.length > 0
  if (INTERPRETERS.has(name) || /^python3\.\d+$/.test(name)) return !args.includes('-m') && args.length > 0
  if (!MANAGERS.has(name)) return gitSubcommand(argv) !== undefined
  return name === 'npm' || name === 'pnpm' || name === 'yarn' ? !/^(exec|x|dlx)$/.test(args[0] ?? '') : args.length > 0 && !MANAGER_RUNS.has(args[0] ?? '')
}

/**
 * Whether a line may go on in the background once it has lasted: a check, a script, an installation, a wait, a push. A
 * program nobody here knows may be the project's own, which someone wants to watch: it keeps the time it was given.
 */
export function mayGoOn(line: string): boolean {
  try {
    const own = new Set([...line.matchAll(/(?:^|[\s;&{(])([A-Za-z_][\w-]*)\s*\(\)/g)].map(match => match[1] ?? ''))
    return ![...demandsAfar(line).values()].includes('other') && readCommands(line).every(command => {
      const inner = [innerLine(command.argv), ...stdinLines(command)].filter((each): each is string => each !== undefined)
      if (inner.length > 0) return inner.every(mayGoOn)
      return isPlainWork(command.argv) || ofCommand(command, own) !== 'other'
    })
  } catch {
    return false
  }
}

/** The cores a demand needs free before it starts: a run of tests takes two at the least, an unknown program one. */
export const coresOf = (demand: Demand): number => (demand === 'other' ? 1 : 2)

// One child waits less than the ten minutes the host gives it, and the same demand is asked again after.
const WAIT_SECONDS = 540
const WAIT_MS = (WAIT_SECONDS + 30) * 1000
/** A wait shorter than this is not told: nobody asks why a call took that long. */
export const TOLD_SECONDS = 20
// The queue answers by itself past its OVERDUE; this only ends a loop it would not.
const ROUNDS = 3

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session'>

/** Waits for the machine's turn, and gives the seconds it took. A queue that fails holds nobody. */
async function turn($: Held, demand: Demand, clock: () => number, who: string): Promise<number> {
  const asked = Math.floor(clock() / 1000)
  for (let round = 0; round < ROUNDS; round++) {
    const argv = [`${$.plugin.root}/hooks/machine-queue.sh`, String(asked), demand === 'whole' ? '1' : '0', String(coresOf(demand)), String(WAIT_SECONDS), `${demand} ${who}`]
    const { exitCode, stdout } = await $.process.run(argv, { timeoutMs: WAIT_MS, cwd: CHILD_CWD })
    if (exitCode !== 0 || String(stdout).trim() !== 'wait') break
  }
  return Math.round(clock() / 1000 - asked)
}

// A script nobody listed is most often a look at a machine that answers badly: there it is counted and named like the
// rest, and goes ahead past this age on a full machine.
const LOOK_SECONDS = 60
// The login on the other machine, on top of the wait.
const LOGIN_MS = 30_000

const hostName = (dest: string): string => dest.replace(/^.*@/, '').replace(/\.local$/i, '').toLowerCase()

/** Waits for the turn on each machine of the operator's a line starts something on, in that machine's own queue: its script goes there as it is here. */
async function turnsAfar($: Held, afar: ReadonlyMap<string, Demand>, clock: () => number, who: string): Promise<number> {
  const machines = parseMachines(String(await $.fs.read(`${await stateDir($)}/${MACHINES_FILE}`)))
  if (typeof machines === 'string') throw new Error(`${MACHINES_FILE}: ${machines}`)
  const script = String(await $.fs.read(`${$.plugin.root}/hooks/machine-queue.sh`))
  const from = clock()
  const asked = Math.floor(from / 1000)
  for (const [host, demand] of afar) {
    // Only a destination the operator listed is called, never the line's own options.
    const dest = [...machines].find(([label, each]) => label === hostName(host) || hostName(each) === hostName(host))?.[1]
    if (dest === undefined) continue
    const given = `set -- ${asked} ${demand === 'whole' ? 1 : 0} ${coresOf(demand)} ${WAIT_SECONDS} '${`${demand} ${who}`.replace(/[^\w .:-]/g, '')}'\n${demand === 'other' ? `MACHINE_QUEUE_OVERDUE=${LOOK_SECONDS}\n` : ''}${script}`
    for (let round = 0; round < ROUNDS; round++) {
      const { exitCode, stdout } = await $.process.run(sshArgv(dest), { stdin: given, timeoutMs: WAIT_MS + LOGIN_MS, cwd: CHILD_CWD })
      if (exitCode !== 0) await logLine($, 'machine-queue', `${host} not asked: ssh exit ${exitCode}`)
      if (exitCode !== 0 || String(stdout).trim() !== 'wait') break
    }
  }
  return Math.round((clock() - from) / 1000)
}

/** What the agent reads after a run that waited: why the call took so long, and what would have gone first. */
export function waitedText(seconds: number, demand: Demand): string {
  const why = `This command waited ${seconds} s for the machine to have room before it started; its own time is not that long.`
  return demand === 'whole' ? `${why} A whole suite goes after the targeted runs: run the tests of the files you changed, and leave the whole suite to the pull request's CI.` : why
}

// What a session starts takes its priority from the session's process, subagents' commands and the hooks of a push
// included: put below the screen's, every one of them gives way to whoever is at the machine, with no line rewritten.
const LOW = 10
const LOWER = 'pid=$PPID; [ "$(ps -o nice= -p "$pid")" -lt "$1" ] && renice "$1" -p "$pid" >/dev/null 2>&1; ps -o nice= -p "$pid"'

export function register(on: On<Held>, clock: () => number = Date.now): void {
  on('session.start', {}, async ($, e, next) => {
    await $.process.run(['sh', '-c', LOWER, 'lower', String(LOW)], { timeoutMs: 5_000, cwd: CHILD_CWD })
      .then(({ stdout }) => (Number.parseInt(String(stdout), 10) >= LOW ? undefined : logLine($, 'machine-queue', `priority not lowered: ${String(stdout).trim()}`)))
      .catch(err => logLine($, 'machine-queue', `priority not lowered: ${messageOf(err)}`))
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('tool.call', { tool: ['Bash', 'Monitor'] }, async ($, e, next) => {
    const line = String(e['command'] ?? '')
    const here = demandOf(line)
    const afar = demandsAfar(line)
    if (here === 'light' && afar.size === 0) return next(e)
    const demand = greatest([here, ...afar.values()])
    let waited = 0
    try {
      const who = `${await $.session.id()} ${e.agentId || 'session'}`
      if (here !== 'light') waited = await turn($, here, clock, who)
      if (afar.size > 0) waited += await turnsAfar($, afar, clock, who)
      if (waited >= TOLD_SECONDS) await logLine($, 'machine-queue', `${demand} waited ${waited} s, ${who}`)
    } catch (err) {
      await logLine($, 'machine-queue', `not asked: ${messageOf(err)}`)
    }
    const out = await next(e)
    if (waited < TOLD_SECONDS || typeof out !== 'object' || out === null || 'deny' in out) return out
    const told = out as { context?: readonly string[] }
    return { ...told, context: [...(told.context ?? []), waitedText(waited, demand)] } as typeof out
  }).catch(async (_$, e, next) => next(e))
}
