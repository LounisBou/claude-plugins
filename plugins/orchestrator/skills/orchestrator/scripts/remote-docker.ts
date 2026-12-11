// remote-docker — where a session's `docker run` runs: here, or over ssh on the least loaded machine of
// the operator's list, `container-hosts` under the protected root (one `user@host` a line; no file,
// everything runs here). The shell file puts the `docker` shim of `shell/docker-shim` first on PATH in a
// spawned session's shells; the shim hands this script `run` alone, every other subcommand going to the
// real docker untouched. A `docker build` stays here: the image it makes is this machine's.
//
// A run that can go: inside a git checkout, every host path it names (a bind mount, an env file) under
// the checkout's top level and present, no port, device, host network, tty, stdin, detach, volume of
// the daemon's or container of its; its image here, and the same image (same id) on the remote. Any
// other runs here, the reason said on stderr in one line. `ORCHESTRATOR_CONTAINERS=local`, DOCKER_HOST
// and DOCKER_CONTEXT keep it here too.
//
// The least loaded: the kernel's reading of each machine (mem-watch.ts), one `sysctl` here and over
// ssh, cached 60 s. A host not calm, or silent for 6 s, is out; then the lower swap share of memory
// wins, then the lower load per core, this machine included.
//
// Remotely, under `~/remote-docker/<owner>-<name>/`: `base/`, the last run's copy, is cloned to
// `run-<id>/` under a lock held by one remote command at a time (copy-on-write, dates kept); the files
// git lists (`git ls-files -co --exclude-standard`) are rsynced into that clone by their content, then
// the files git ignores under each path the run names (`.env`, `node_modules/`, a build directory) by
// their size and date, so that only what changed since the last run goes. The copy's manifest (each
// path, its size and date) is written in the run's marker. The command runs there by ssh with its
// paths rewritten and the labels `remote-docker.run=<machine>/<pid>` and
// `remote-docker.dir=<key>/run-<id>`. Then the run's copy, the files it wrote included, becomes the
// next `base/`; a second manifest against the first gives what the run created, changed and removed,
// whatever the dates it left: what it created or changed comes back into the checkout (by content),
// what it removed is removed here, as a run here would. A path changed here since it was sent is kept,
// and named on stderr. The run's containers and directory are then removed; on a signal, the
// containers and directory alone, nothing applied here; on an ssh that dropped (255), the containers alone,
// nothing applied here, the run's directory kept there. A labelled container of a shim of this
// machine that died is removed by the next run; a run directory over 2 h old with no container running
// under its label, and a `base/` unused for a week, by the next run's sweep. Its exit code is the
// command's; files it wrote that could not be brought back give 70, the run's directory kept there.
import { spawn } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setting, type Env } from '../../../core/paths.ts'
import { orchestratorRoots } from '../../../core/roots.ts'
import { writeAtomic } from '../../../core/store.ts'
import { limitsOf, READ_ARGV, readingOf, stateOf, type Reading } from '../../../hooks/mem-watch.ts'
import { isEntry, processIo, run, type Io, type Run } from './lib/process.ts'

export const HOSTS_FILE = 'container-hosts'
export const CACHE_FILE = 'container-host.json'
export const CACHE_MS = 60_000
export const READ_MS = 6_000
export const LABEL = 'remote-docker.run'
export const DIR_LABEL = 'remote-docker.dir'
/** The exit code of a run whose written files could not all be brought back. */
export const NOT_BACK = 70
const HOST = /^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*$/
const sshWith = (timeout: number): [string, ...string[]] => ['ssh', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${timeout}`, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4']
const SSH = sshWith(5)
const RSH = SSH.join(' ')

/** One word of the command: as it is, or a host path under the checkout, rewritten under the run's directory there. */
export type Word = { readonly text: string } | { readonly pre: string; readonly rel: string; readonly post: string }
/** A remote plan names its image and the checkout-relative host paths it reads, each one git must list. */
export type Plan =
  | { readonly where: 'local'; readonly why: string }
  | { readonly where: 'remote'; readonly image: string; readonly words: readonly Word[]; readonly paths: readonly string[] }

const local = (why: string): Plan => ({ where: 'local', why })
const SIGNAL_NUMBER: Partial<Record<NodeJS.Signals, number>> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }

/** A run's options that take no value; the first word after the options is the image. */
const RUN_FLAGS = new Set(['--rm', '--init', '--privileged', '--read-only', '--no-healthcheck', '--oom-kill-disable', '-q', '--quiet', '--disable-content-trust', '--sig-proxy'])
/** Options that keep a run here, with or without a value: what they reach is this machine's. */
const RUN_LOCAL: Readonly<Record<string, string>> = {
  '-p': 'it publishes a port', '--publish': 'it publishes a port', '-P': 'it publishes a port', '--publish-all': 'it publishes a port',
  '--device': 'it uses a device', '--gpus': 'it uses a device', '--device-cgroup-rule': 'it uses a device',
  '-i': 'it reads stdin', '--interactive': 'it reads stdin', '-t': 'it needs a tty', '--tty': 'it needs a tty',
  '-d': 'it is detached, a container that outlives the command', '--detach': 'it is detached, a container that outlives the command',
  '--volumes-from': "it uses a container of this machine's", '--link': "it uses a container of this machine's", '--cidfile': 'it writes a file here',
}

/** The checkout-relative path of a host path, or null when it lies outside the checkout. */
function under(path: string, cwd: string, top: string, real: (p: string) => string): string | null {
  const rel = relative(top, real(resolve(cwd, path)))
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel)) ? rel : null
}

/** A run's one-letter options that take no value and keep it here, read inside `-it` too. */
const RUN_BOOL_LOCAL = new Set(['-i', '-t', '-d', '-P'])

/** One option split into its name and its value, `--name=value`, `-vVALUE`, or the next word's; `taken` tells whether it took the next. */
function optionOf(word: string, next: string | undefined, flags: ReadonlySet<string>, bare: ReadonlySet<string>): { name: string; value: string | null; taken: boolean } {
  const eq = word.indexOf('=')
  // A flag given its value after `=` (`--rm=false`) stays one word: it takes no value of its own.
  if (word.startsWith('--') && eq > 0) return { name: word.slice(0, eq), value: flags.has(word.slice(0, eq)) ? null : word.slice(eq + 1), taken: false }
  const name = word.startsWith('--') ? word : word.slice(0, 2)
  if (flags.has(name) || bare.has(name)) return { name, value: null, taken: false }
  return name !== word ? { name, value: word.slice(2), taken: false } : { name, value: next ?? '', taken: true }
}

/** A bind mount's `-v` value, or a `--mount`'s, with its host path made a word; why it stays here, else. */
function mountOf(name: string, value: string, cwd: string, top: string, real: (p: string) => string): Word | string {
  if (name === '--mount') {
    const fields = value.split(',')
    const type = fields.find(f => f.startsWith('type='))?.slice(5) ?? 'volume'
    if (type === 'tmpfs') return { text: value }
    if (type !== 'bind') return 'it mounts a volume of the daemon\'s'
    const at = fields.findIndex(f => /^(source|src)=/.test(f))
    const source = at < 0 ? '' : (fields[at] ?? '').replace(/^(source|src)=/, '')
    const rel = source === '' ? null : under(source, cwd, top, real)
    if (rel === null) return `it mounts ${source || 'a path'}, outside the checkout`
    const key = (fields[at] ?? '').startsWith('src=') ? 'src=' : 'source='
    return { pre: [...fields.slice(0, at), key].join(','), rel, post: fields.slice(at + 1).map(f => `,${f}`).join('') }
  }
  const colon = value.indexOf(':')
  // One path alone is an anonymous volume at that path in the container: no host path.
  if (colon < 0) return { text: value }
  const source = value.slice(0, colon)
  if (!source.startsWith('/') && !source.startsWith('.')) return 'it mounts a volume of the daemon\'s'
  const rel = under(source, cwd, top, real)
  return rel === null ? `it mounts ${source}, outside the checkout` : { pre: '', rel, post: value.slice(colon) }
}

/** Where `docker <args>` runs, for a command started in `cwd` of the checkout whose top level is `top`. */
export function planOf(args: readonly string[], cwd: string, top: string, real: (p: string) => string): Plan {
  const sub = args[0]
  if (sub !== 'run') return local(`docker ${sub ?? ''} is not a run`)
  const words: Word[] = [{ text: sub }]
  const paths: string[] = []
  let i = 1
  for (; i < args.length; i++) {
    const word = args[i] ?? ''
    if (word === '--' || !word.startsWith('-') || word === '-') break
    if (/^-[a-zA-Z]{2,}$/.test(word) && [...word.slice(1)].every(c => RUN_FLAGS.has(`-${c}`) || RUN_BOOL_LOCAL.has(`-${c}`))) {
      const why = [...word.slice(1)].map(c => RUN_LOCAL[`-${c}`]).find(w => w !== undefined)
      if (why !== undefined) return local(why)
      words.push({ text: word })
      continue
    }
    const { name, value, taken } = optionOf(word, args[i + 1], RUN_FLAGS, RUN_BOOL_LOCAL)
    if (taken) i++
    const why = RUN_LOCAL[name]
    if (why !== undefined) return local(why)
    if (value === null) {
      words.push({ text: word })
      continue
    }
    if ((name === '--network' || name === '--net') && value === 'host') return local('it uses the host network')
    if ((name === '-e' || name === '--env') && !value.includes('=')) return local(`it passes ${value} from this machine's environment`)
    let made: Word | string = { text: value }
    if (name === '-v' || name === '--volume' || name === '--mount') made = mountOf(name, value, cwd, top, real)
    else if (name === '--env-file' || name === '--label-file') {
      if (value === '-') return local('it reads a file from stdin')
      const rel = under(value, cwd, top, real)
      made = rel === null ? `it reads ${value}, outside the checkout` : isAbsolute(value) ? { pre: '', rel, post: '' } : { text: value }
      if (rel !== null) paths.push(rel)
    }
    if (typeof made === 'string') return local(made)
    if ('rel' in made && !paths.includes(made.rel)) paths.push(made.rel)
    words.push({ text: name }, made)
  }
  const image = args[i] === '--' ? args[i + 1] : args[i]
  if (image === undefined) return local('no image named')
  words.push({ text: '--label' }, { text: `${LABEL}=` }, { text: '--label' }, { text: `${DIR_LABEL}=` }, ...args.slice(i).map(text => ({ text })))
  return { where: 'remote', image, words, paths }
}

/**
 * The first of `paths` that is neither among `files` nor among the `ignored` entries git prints (a
 * directory it ignores whole ends in `/`), as a file, a directory holding one, or a path inside an
 * ignored directory: null when each is there.
 */
export function unlisted(paths: readonly string[], files: readonly string[], ignored: readonly string[] = []): string | null {
  const present = new Set([...files, ...ignored])
  const there = (p: string): boolean => present.has(p) || [...present].some(f => f.startsWith(`${p}/`) || (f.endsWith('/') && p.startsWith(f)))
  return paths.find(p => p !== '' && !there(p)) ?? null
}

/** The words of a plan, its checkout paths under `root`, its run label `label` and its directory label `dir`. */
export function wordsUnder(words: readonly Word[], root: string, label: string, dir: string): string[] {
  const filled: Readonly<Record<string, string>> = { [`${LABEL}=`]: `${LABEL}=${label}`, [`${DIR_LABEL}=`]: `${DIR_LABEL}=${dir}` }
  return words.map(w => 'text' in w ? filled[w.text] ?? w.text : `${w.pre}${w.rel === '' ? root : `${root}/${w.rel}`}${w.post}`)
}

/** A word quoted for a POSIX shell. */
export const quoted = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`

/** One machine's figures: the kernel's reading, its load and its cores. */
export type Machine = { readonly reading: Reading; readonly load: number; readonly cpus: number }
export const MACHINE_ARGV = [...READ_ARGV, 'vm.loadavg', 'hw.ncpu'] as const

/** What `MACHINE_ARGV` printed, or null for a reading that is not whole. */
export function machineOf(text: string): Machine | null {
  const reading = readingOf(text)
  const [, , , loadavg = '', ncpu = ''] = text.trim().split('\n')
  const load = Number(/[\d.,]+/.exec(loadavg)?.[0]?.replace(',', '.'))
  const cpus = Number(ncpu)
  return reading === null || !Number.isFinite(load) || !(cpus > 0) ? null : { reading, load, cpus }
}

const RANK = { calm: 0, alert: 1, refuse: 2 } as const
/** A machine's weight, compared in order: its state, its swap share of memory, its load per core, the last two to the hundredth. */
function weight(m: Machine, env: Env): readonly number[] {
  const hundredth = (x: number): number => Math.round(x * 100)
  return [RANK[stateOf(m.reading, limitsOf(env, m.reading.memBytes))], hundredth(m.reading.swapBytes / m.reading.memBytes), hundredth(m.load / m.cpus)]
}

/** The host to run on, or null for this machine: a calm host less loaded than this one, the least loaded of them. */
export function choiceOf(here: Machine | null, hosts: readonly { readonly host: string; readonly machine: Machine | null }[], env: Env): string | null {
  let best: { host: string | null; w: readonly number[] } = { host: null, w: here === null ? [0, 0, 0] : weight(here, env) }
  for (const { host, machine } of hosts) {
    if (machine === null || stateOf(machine.reading, limitsOf(env, machine.reading.memBytes)) !== 'calm') continue
    const w = weight(machine, env)
    const at = w.findIndex((v, k) => v !== best.w[k])
    if (at >= 0 && (w[at] ?? 0) < (best.w[at] ?? 0)) best = { host, w }
  }
  return best.host
}

/** The hosts of the operator's file: each line a `user@host`; any other line is said and left out. */
export function hostsOf(text: string | undefined, say: (line: string) => void): string[] {
  const lines = (text ?? '').split('\n').map(l => l.trim()).filter(l => l !== '' && !l.startsWith('#'))
  for (const bad of lines.filter(l => !HOST.test(l))) say(`${HOSTS_FILE}: ${bad} is no user@host, left out`)
  return lines.filter(l => HOST.test(l))
}

/** The rsync rules that keep exactly `files` (checkout-relative; one ending in `/`, that directory whole) and their directories, and nothing else. */
export function rulesOf(files: readonly string[]): string {
  const escape = (p: string): string => /[*?[]/.test(p) ? p.replace(/[\\*?[]/g, '\\$&') : p
  const rules = new Set<string>()
  for (const entry of files) {
    const whole = entry.endsWith('/')
    const file = whole ? entry.slice(0, -1) : entry
    const parts = file.split('/')
    for (let k = 1; k < parts.length; k++) rules.add(`/${escape(parts.slice(0, k).join('/'))}/`)
    rules.add(whole ? `/${escape(file)}/***` : `/${escape(file)}`)
  }
  return [...rules].map(r => `${r}\n`).join('')
}

/**
 * The rsyncs that bring a clone there to the checkout: the files git lists, by content, everything else
 * removed but the ignored entries, kept from `base/`; then, when there are any, these ignored entries by
 * size and date, a file of theirs gone here gone there.
 */
export function syncsOf(top: string, dest: string, files: readonly string[], ignored: readonly string[]): { argv: [string, ...string[]]; input: string }[] {
  const lines = (prefix: string, text: string): string => text.split('\n').filter(l => l !== '').map(l => `${prefix} ${l}\n`).join('')
  const listed = { argv: ['rsync', '-a', '-c', '--delete', '--delete-excluded', '-e', RSH, '--filter=. -', `${top}/`, dest] as [string, ...string[]], input: `${lines('+', rulesOf(files))}${lines('P', rulesOf(ignored))}- *\n` }
  if (ignored.length === 0) return [listed]
  return [listed, { argv: ['rsync', '-a', '--delete', '-e', RSH, '--filter=. -', `${top}/`, dest], input: `${lines('+', rulesOf(ignored))}- *\n` }]
}

/** The directory name of a checkout on the remote: its origin's `owner-name`, else its own name. */
export function keyOf(origin: string, top: string): string {
  const match = /([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(origin.trim())
  const key = match === null ? top.split('/').pop() ?? 'checkout' : `${match[1]}-${match[2]}`
  return key.replace(/[^A-Za-z0-9._-]/g, '_')
}

export interface Deps {
  readonly env: Env
  readonly cwd: string
  readonly home: string
  readonly pid: number
  readonly machine: string
  readonly now: () => number
  /** Runs a command and collects its output. */
  readonly run: Run
  /** Runs a command on this process's own streams: its exit status, null when it was killed. */
  readonly attach: (argv: readonly [string, ...string[]], signal?: AbortSignal) => Promise<number | null>
  readonly read: (path: string) => string | undefined
  readonly write: (path: string, text: string) => void
  readonly real: (path: string) => string
  /** A path's own size and date (a link not followed), in whole seconds; null when there is none. */
  readonly stat: (path: string) => Entry | null
  /** Removes a file, or a directory when it is empty: false when it could not. */
  readonly remove: (path: string, dir: boolean) => boolean
  readonly alive: (pid: number) => boolean
  /** Calls `handler` on SIGINT, SIGTERM or SIGHUP until the returned function is called. */
  readonly onSignal: (handler: (signal: NodeJS.Signals) => void) => () => void
  readonly io: Io
}

/** The host chosen for this run, from the cache while it is fresh, else read now and cached. */
async function hostFor(hosts: readonly string[], state: string, deps: Deps): Promise<string | null> {
  const path = join(state, CACHE_FILE)
  try {
    const cached = JSON.parse(deps.read(path) ?? '') as unknown
    if (typeof cached === 'object' && cached !== null) {
      const { at, host, among } = cached as Record<string, unknown>
      if (typeof at === 'number' && deps.now() - at < CACHE_MS && JSON.stringify(among) === JSON.stringify(hosts) && (host === null || (typeof host === 'string' && hosts.includes(host)))) return host
    }
  } catch {
    // No cache, or one unreadable: read the machines.
  }
  const readOne = async (argv: readonly [string, ...string[]]): Promise<Machine | null> => {
    const ran = await deps.run(argv, { signal: AbortSignal.timeout(READ_MS) })
    return ran.status === 0 ? machineOf(ran.stdout) : null
  }
  const [here, ...there] = await Promise.all([readOne(['sysctl', '-n', ...MACHINE_ARGV.slice(2)]), ...hosts.map(h => readOne([...sshWith(3), h, 'sysctl', '-n', ...MACHINE_ARGV.slice(2)]))])
  const host = choiceOf(here ?? null, hosts.map((h, k) => ({ host: h, machine: there[k] ?? null })), deps.env)
  try {
    deps.write(path, `${JSON.stringify({ version: 1, at: deps.now(), host, among: hosts })}\n`)
  } catch {
    // A cache that cannot be written costs a reading next time, nothing else.
  }
  return host
}

/** `docker <args>`, here or on the least loaded host: the command's exit code. */
export async function main(args: readonly string[], deps: Deps): Promise<number> {
  const say = (line: string): void => deps.io.err(`docker: ${line}\n`)
  const real = setting(deps.env, 'ORCHESTRATOR_REAL_DOCKER') ?? 'docker'
  const here = async (why: string | null): Promise<number> => {
    if (why !== null) say(`running here: ${why}`)
    return (await deps.attach([real, ...args])) ?? 1
  }
  if (setting(deps.env, 'ORCHESTRATOR_CONTAINERS') === 'local' || setting(deps.env, 'DOCKER_HOST') !== undefined || setting(deps.env, 'DOCKER_CONTEXT') !== undefined) return here(null)
  const state = orchestratorRoots(deps.env, deps.home).protectedRoot
  const hosts = hostsOf(deps.read(join(state, HOSTS_FILE)), say)
  if (hosts.length === 0) return here(null)
  const top = await deps.run(['git', 'rev-parse', '--show-toplevel'], { cwd: deps.cwd })
  if (top.status !== 0) return here('not inside a git checkout')
  const root = deps.real(top.stdout.trim())
  const plan = planOf(args, deps.cwd, root, deps.real)
  if (plan.where === 'local') return here(plan.why)
  const listed = await deps.run(['git', 'ls-files', '-co', '--exclude-standard', '-z'], { cwd: root })
  if (listed.status !== 0) return here('git could not list the checkout\'s files')
  const files = listed.stdout.split('\0').filter(f => f !== '' && !f.includes('\n'))
  const named = plan.paths.map(p => p === '' ? '.' : p)
  const others = named.length === 0 ? { status: 0, stdout: '' } : await deps.run(['git', '--literal-pathspecs', 'ls-files', '-oi', '--exclude-standard', '--directory', '-z', '--', ...named], { cwd: root })
  if (others.status !== 0) return here('git could not list the checkout\'s ignored files')
  const ignored = others.stdout.split('\0').filter(f => f !== '' && !f.includes('\n'))
  const missing = unlisted(plan.paths, files, ignored)
  if (missing !== null) return here(`it reads ${missing}, which is not there`)
  const image = await deps.run([real, 'image', 'inspect', '--format', '{{.Id}}', plan.image])
  if (image.status !== 0 || image.stdout.trim() === '') return here(`the image ${plan.image} is not on this machine`)
  const host = await hostFor(hosts, state, deps)
  if (host === null) return here('this machine is the least loaded, or no host answered calm')
  return remote(host, root, { ...plan, id: image.stdout.trim(), files, ignored }, deps, say, here)
}

/** A lock on the current directory, `.lock`, held by one remote command at a time: one broken after 5 minutes is that command's, dead. */
const LOCK = `i=0; while ! mkdir .lock 2>/dev/null; do if [ -n "$(find .lock -maxdepth 0 -mmin +5)" ]; then rmdir .lock; continue; fi; i=$((i+1)); [ $i -lt 120 ] || exit 75; sleep 1; done; `

/** The remote shell names of a run: its checkout's directory under the remote's home, and the run's own. */
export type Place = { readonly key: string; readonly run: string }
const cdTo = (place: Place): string => `cd "$HOME/remote-docker/${place.key}" || exit 1; `

/**
 * Before the run: the image checked by its id, then under the lock the run's clone of `base/` (or an
 * empty directory) with its marker, and the sweep; prints the remote's home, then the run labels of
 * its containers. `absent` or `differs` alone: the image there is not this one.
 */
export function prepareScript(place: Place, image: string, id: string): string {
  const { key, run } = place
  return `got=$(docker image inspect --format '{{.Id}}' ${quoted(image)} 2>/dev/null) || { echo absent; exit 0; }; [ "$got" = ${quoted(id)} ] || { echo differs; exit 0; }; `
    + `mkdir -p "$HOME/remote-docker/${key}" && ${cdTo(place)}${LOCK}`
    + `touch ${run}.start && if [ -d base ]; then cp -cpR base ${run} 2>/dev/null || { rm -rf ${run}; cp -pR base ${run}; }; else mkdir ${run}; fi; s=$?; `
    + `[ $s -eq 0 ] && { ${sweepScript(key)}}; rmdir .lock; [ $s -eq 0 ] || exit $s; `
    + `echo "$HOME"; docker ps -a --filter label=${LABEL} --format '{{.Label "${LABEL}"}}'`
}

/**
 * The sweep, run under the lock inside the checkout's directory: a run's directory whose marker is over
 * 2 h old and under whose label no container runs, then any checkout's `base/` unused for a week whose
 * directory holds no lock. It never reaches outside `~/remote-docker`.
 */
export function sweepScript(key: string): string {
  return `for m in run-*.start; do [ -f "$m" ] || continue; r=\${m%.start}; [ -n "$(find "$m" -mmin +120)" ] || continue; `
    + `[ -z "$(docker ps -q --filter "label=${DIR_LABEL}=${key}/$r")" ] || continue; rm -rf "$r" "$m"; done; `
    + `for b in "$HOME"/remote-docker/*/base; do [ -d "$b" ] && [ ! -d "\${b%/base}/.lock" ] && [ -n "$(find "$b" -maxdepth 0 -mtime +7)" ] && rm -rf "$b"; done; `
}

/**
 * After the command: the run's copy, the files it wrote included, made the next `base/` under the lock, dates kept, so that the next
 * run sends only what changed since; its errors silent, its failure no failure of the run.
 */
export function settleScript(place: Place): string {
  const { run } = place
  return `( ${cdTo(place)}${LOCK}rm -rf base.new base.old; { cp -cpR ${run} base.new 2>/dev/null || { rm -rf base.new; cp -pR ${run} base.new; }; } `
    + `&& { [ ! -d base ] || mv base base.old; } && mv base.new base; rmdir .lock; rm -rf base.old base.new ) >/dev/null 2>&1; `
}

/** The run's containers removed, these of `dead` shims too, then its directory unless `keep`. */
export function cleanScript(place: Place, labels: readonly string[], keep: boolean): string {
  const remove = labels.map(l => `ids=$(docker ps -aq --filter ${quoted(`label=${LABEL}=${l}`)}); [ -z "$ids" ] || docker rm -f $ids >/dev/null; `).join('')
  return `${remove}${keep ? '' : `${cdTo(place)}rm -rf ${place.run} ${place.run}.start`}`
}

/** A path's size and date in whole seconds, or a directory. */
export type Entry = { readonly dir: boolean; readonly mtime: number; readonly size: number }

/*
 * One perl walk of the current directory, a link not followed, any warning fatal (a directory it cannot
 * read fails it, never shortens it): `walk(f)` calls `f(<d|f>, "<date> <size>", <path>)`, a directory's
 * figures `0 0`. Its records are NUL-terminated, so that a name holding a newline stays one path.
 */
const WALK = 'use warnings; use File::Find; $SIG{__WARN__} = sub { die @_ }; '
  + 'sub walk { my $f = shift; find({ no_chdir => 1, wanted => sub { return if $_ eq "."; my @s = lstat($_) or die "lstat $_: $!\\n"; '
  + '$f->(-d _ ? ("d", "0 0") : ("f", "$s[9] $s[7]"), substr($_, 2)) } }, ".") } '
const FLUSHED = 'close STDOUT or die "stdout: $!\\n"'

/** Before the command, the run's copy as it was sent: its manifest (`<d|f> <date> <size> <path>\0`), written in its marker. */
export function manifestScript(place: Place): string {
  return `${cdTo(place)}cd ${place.run} && perl -e '${WALK}walk(sub { print "$_[0] $_[1] $_[2]\\0" }); ${FLUSHED}' > ../${place.run}.start`
}

/**
 * After the command, inside the run's copy: what it changed against the marker's manifest, each record
 * NUL-terminated, `+ <f|d> - - <path>` created, `~ f <date> <size> <path>` changed (its size or date),
 * `- <f|d> <date> <size> <path>` removed, the figures those it had when sent; a path whose type changed
 * is removed then created. A walk that fails fails the script.
 */
export function changesScript(place: Place): string {
  const perl = `${WALK}open(my $in, "<", shift) or die "manifest: $!\\n"; my %b; { local $/ = "\\0"; while (<$in>) { chomp; my ($t, $m, $s, $p) = split / /, $_, 4; $b{$p} = [$t, "$m $s"] } } `
    + 'walk(sub { my ($t, $ms, $p) = @_; my $o = delete $b{$p}; if (!$o) { print "+ $t - - $p\\0" } elsif ($o->[0] ne $t) { print "- $o->[0] $o->[1] $p\\0+ $t - - $p\\0" } elsif ($t eq "f" && $o->[1] ne $ms) { print "~ f $o->[1] $p\\0" } }); '
    + `print "- $b{$_}[0] $b{$_}[1] $_\\0" for sort keys %b; ${FLUSHED}`
  return `${cdTo(place)}cd ${place.run} && perl -e '${perl}' ../${place.run}.start`
}

/** One record of `changesScript`. */
export type Change = { readonly op: '+' | '~' | '-'; readonly dir: boolean; readonly sent: { readonly mtime: number; readonly size: number } | null; readonly path: string }

/** The records of `changesScript`; one not of its form, or a path that leaves the checkout, is none. */
export function changesOf(text: string): Change[] {
  const changes: Change[] = []
  for (const line of text.split('\0')) {
    const m = /^([+~-]) ([fd]) (-|\d+) (-|\d+) ([\s\S]+)$/.exec(line)
    if (m === null) continue
    const [, op = '', kind = '', mtime = '', size = '', path = ''] = m
    if (isAbsolute(path) || path.split('/').some(s => s === '..' || s === '')) continue
    changes.push({ op: op as Change['op'], dir: kind === 'd', sent: mtime === '-' ? null : { mtime: Number(mtime), size: Number(size) }, path })
  }
  return changes
}

/**
 * What the run's changes do here, `here` giving a path's state in the checkout now: the paths to bring
 * back, the files and then the directories to remove (deepest first), and the paths changed here since
 * they were sent, kept. A path whose type the run changed (a directory made a file, or the reverse) is
 * one of `swaps`: its removal is judged as any other, and what the run made at it or under it is in
 * `then`, brought back once the removals are done and only where the path is then gone here.
 */
export function backOf(changes: readonly Change[], here: (path: string) => Entry | null): { fetch: string[]; remove: string[]; dirs: string[]; swaps: string[]; then: string[]; kept: string[] } {
  const out = { fetch: [] as string[], remove: [] as string[], dirs: [] as string[], swaps: [] as string[], then: [] as string[], kept: [] as string[] }
  const asSent = (c: Change, h: Entry | null): boolean => c.sent === null ? h === null : h !== null && !h.dir && h.mtime === c.sent.mtime && h.size === c.sent.size
  const removed = new Set(changes.filter(c => c.op === '-').map(c => c.path))
  out.swaps = changes.filter(c => c.op === '+' && removed.has(c.path)).map(c => c.path)
  for (const c of changes) {
    const h = here(c.path)
    if (c.op !== '-' && out.swaps.some(s => c.path === s || c.path.startsWith(`${s}/`))) out.then.push(c.path)
    else if (c.dir) {
      if (c.op === '-') out.dirs.push(c.path)
      else if (h === null) out.fetch.push(c.path)
      else if (!h.dir) out.kept.push(c.path)
    } else if (c.op === '-') {
      if (h === null) continue
      if (asSent(c, h)) out.remove.push(c.path)
      else out.kept.push(c.path)
    } else if (asSent(c, h)) out.fetch.push(c.path)
    else out.kept.push(c.path)
  }
  out.dirs.sort((a, b) => b.split('/').length - a.split('/').length || b.localeCompare(a))
  return out
}

/** The plan run on `host`; what fails before the command starts runs it here instead. */
async function remote(host: string, top: string, plan: Plan & { where: 'remote'; id: string; files: readonly string[]; ignored: readonly string[] }, deps: Deps, say: (line: string) => void, here: (why: string) => Promise<number>): Promise<number> {
  const ssh = (script: string, input?: string): Promise<{ status: number | null; stdout: string }> =>
    deps.run([...SSH, host, `sh -c ${quoted(script)}`], { stderr: 'ignore', ...(input === undefined ? {} : { input }) })
  const origin = await deps.run(['git', 'config', '--get', 'remote.origin.url'], { cwd: top })
  const place: Place = { key: keyOf(origin.status === 0 ? origin.stdout : '', top), run: `run-${deps.pid}-${deps.now().toString(36)}` }
  const label = `${deps.machine}/${deps.pid}`
  const dir = `remote-docker/${place.key}`
  const prepared = await ssh(prepareScript(place, plan.image, plan.id))
  const [home = '', ...labels] = prepared.stdout.trim().split('\n')
  if (prepared.status !== 0 || home === '' || home === 'absent' || home === 'differs') {
    // A host out of reach (255) has nothing of this run to clean.
    if (prepared.status !== 0 && prepared.status !== 255) await ssh(cleanScript(place, [], false))
    return here(home === 'absent' ? `the image ${plan.image} is not on ${host}: docker save ${plan.image} | docker -H ssh://${host} load`
      : home === 'differs' ? `the image ${plan.image} on ${host} is not this machine's (another id): docker save ${plan.image} | docker -H ssh://${host} load`
      : `${host} could not be prepared`)
  }
  let synced: { status: number | null } = { status: 0 }
  for (const { argv, input } of syncsOf(top, `${host}:${dir}/${place.run}/`, plan.files, plan.ignored)) {
    synced = await deps.run(argv, { stderr: 'pipe', input })
    if (synced.status !== 0) break
  }
  if (synced.status === 0) synced = await ssh(manifestScript(place))
  if (synced.status !== 0) {
    await ssh(cleanScript(place, [], false))
    return here(`the checkout could not be copied to ${host}`)
  }
  const dead = [...new Set(labels.map(l => l.trim()).filter(l => {
    const [machine, pid] = l.split('/')
    return machine === deps.machine && Number(pid) !== deps.pid && Number(pid) > 0 && !deps.alive(Number(pid))
  }))]
  const at = `${home}/${dir}/${place.run}`
  const cwd = relative(top, deps.real(deps.cwd))
  const command = `cd ${quoted(cwd === '' ? at : `${at}/${cwd}`)} && exec docker ${wordsUnder(plan.words, at, label, `${place.key}/${place.run}`).map(quoted).join(' ')}`
  const stop = new AbortController()
  const caught: { signal?: NodeJS.Signals } = {}
  const off = deps.onSignal(signal => {
    caught.signal = signal
    stop.abort()
  })
  say(`running on ${host}`)
  const status = await deps.attach([...SSH, '-n', host, `sh -c ${quoted(command)}`], stop.signal)
  off()
  if (caught.signal !== undefined) {
    await ssh(cleanScript(place, [label, ...dead], false))
    return 128 + (SIGNAL_NUMBER[caught.signal] ?? 1)
  }
  if (status === 255) {
    // The connection dropped mid-command: the run was cut, its copy half done. Nothing of it is applied here.
    say(`ssh to ${host} failed during the run (255): not run again, nothing applied here; the run's copy is kept there, in ~/${dir}/${place.run}`)
    await ssh(cleanScript(place, [label, ...dead], true))
    return 255
  }
  const wrote = await ssh(`${settleScript(place)}${changesScript(place)}`)
  const back = backOf(changesOf(wrote.stdout), path => deps.stat(join(top, path)))
  const fetch = async (paths: readonly string[]): Promise<{ status: number | null }> => paths.length === 0 ? { status: 0 }
    : deps.run(['rsync', '-a', '-c', '--from0', '--files-from=-', '-e', RSH, `${host}:${dir}/${place.run}/`, `${top}/`], { stderr: 'pipe', input: `${paths.join('\0')}\0` })
  let lost = wrote.status !== 0 || (await fetch(back.fetch)).status !== 0
  if (!lost) {
    const named = (paths: readonly string[]): string => `${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}`
    const stuck = back.remove.filter(path => !deps.remove(join(top, path), false))
    for (const path of back.dirs) deps.remove(join(top, path), true)
    const blocked = back.swaps.filter(path => deps.stat(join(top, path)) !== null)
    lost = (await fetch(back.then.filter(path => !blocked.some(b => path === b || path.startsWith(`${b}/`))))).status !== 0
    const kept = [...new Set([...back.kept, ...blocked])]
    if (kept.length > 0) say(`changed here during the run, kept here: ${named(kept)}`)
    if (stuck.length > 0) say(`removed by the run, could not be removed here: ${named(stuck)}`)
  }
  if (lost) say(`the files the run wrote could not all be brought back from ${host}: they are kept there, in ~/${dir}/${place.run}`)
  await ssh(cleanScript(place, [label, ...dead], lost))
  return lost && status === 0 ? NOT_BACK : status ?? 1
}

/** The real dependencies: this process's environment, streams and signals. */
export function processDeps(): Deps {
  return {
    env: process.env, cwd: process.cwd(), home: homedir(), pid: process.pid, machine: hostname().split('.')[0] ?? 'here', now: Date.now, run,
    attach: (argv, signal) => new Promise(done => {
      const [command, ...rest] = argv
      const child = spawn(command, rest, { stdio: 'inherit', ...(signal === undefined ? {} : { signal }) })
      child.on('error', () => done(null))
      child.on('close', code => done(code))
    }),
    read: path => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return undefined
      }
    },
    write: writeAtomic,
    real: path => {
      try {
        return realpathSync(path)
      } catch {
        return path
      }
    },
    stat: path => {
      try {
        const s = lstatSync(path)
        return { dir: s.isDirectory(), mtime: Math.floor(s.mtimeMs / 1000), size: s.size }
      } catch {
        return null
      }
    },
    remove: (path, dir) => {
      try {
        if (dir) rmdirSync(path)
        else unlinkSync(path)
        return true
      } catch {
        return false
      }
    },
    alive: pid => {
      try {
        process.kill(pid, 0)
        return true
      } catch (error) {
        return error instanceof Error && 'code' in error && error.code === 'EPERM'
      }
    },
    onSignal: handler => {
      const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
      for (const s of signals) process.on(s, handler)
      return () => { for (const s of signals) process.off(s, handler) }
    },
    io: processIo,
  }
}

if (isEntry(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), processDeps())
}
