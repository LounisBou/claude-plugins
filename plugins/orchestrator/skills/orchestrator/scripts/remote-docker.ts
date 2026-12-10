// remote-docker — where a session's `docker run` or `docker build` runs: here, or over ssh on the least
// loaded machine of the operator's list, `container-hosts` under the protected root (one `user@host` a
// line; no file, everything runs here). The shell file puts the `docker` shim of `shell/docker-shim` first
// on PATH in a spawned session's shells; the shim hands this script `run` and `build` alone, every
// other subcommand going to the real docker untouched.
//
// A run that can go: inside a git checkout, every host path it names (a bind mount, an env file, a build
// context, a Dockerfile) under the checkout's top level, no port, device, host network, tty, stdin,
// detach, volume of the daemon's or container of its; a run's image already on the remote. Any other
// runs here, the reason said on stderr in one line. `ORCHESTRATOR_CONTAINERS=local`, DOCKER_HOST and
// DOCKER_CONTEXT keep it here too.
//
// The least loaded: the kernel's reading of each machine (mem-watch.ts), one `sysctl` here and over
// ssh, cached 60 s. A host not calm, or silent for 6 s, is out; then the lower swap share of memory
// wins, then the lower load per core, this machine included.
//
// Remotely, under `~/remote-docker/<owner>-<name>/`: the checkout's files (`git ls-files -co
// --exclude-standard`) are rsynced to `base/` under a lock, `base/` cloned to `run-<id>/`
// (copy-on-write), the command run there by ssh with its paths rewritten and the label
// `remote-docker.run=<machine>/<pid>`; the files it wrote come back into the checkout, then the run's
// containers and directory are removed, on a signal too. A labelled container of a shim of this
// machine that died is removed by the next run. Its exit code is the command's.
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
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
const HOST = /^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*$/
const sshWith = (timeout: number): [string, ...string[]] => ['ssh', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${timeout}`, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4']
const SSH = sshWith(5)
const RSH = SSH.join(' ')

/** One word of the command: as it is, or a host path under the checkout, rewritten under the run's directory there. */
export type Word = { readonly text: string } | { readonly pre: string; readonly rel: string; readonly post: string }
export type Plan =
  | { readonly where: 'local'; readonly why: string }
  | { readonly where: 'remote'; readonly sub: 'run' | 'build'; readonly image: string | null; readonly words: readonly Word[] }

const local = (why: string): Plan => ({ where: 'local', why })
const SIGNAL_NUMBER: Partial<Record<NodeJS.Signals, number>> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }

/** A run's options that take no value; the first word after the options is the image. */
const RUN_FLAGS = new Set(['--rm', '--init', '--privileged', '--read-only', '--no-healthcheck', '--oom-kill-disable', '-q', '--quiet', '--disable-content-trust', '--sig-proxy'])
const BUILD_FLAGS = new Set(['-q', '--quiet', '--no-cache', '--pull', '--load', '--rm', '--force-rm', '--squash', '--compress', '--disable-content-trust'])
/** Options that keep a run here, with or without a value: what they reach is this machine's. */
const RUN_LOCAL: Readonly<Record<string, string>> = {
  '-p': 'it publishes a port', '--publish': 'it publishes a port', '-P': 'it publishes a port', '--publish-all': 'it publishes a port',
  '--device': 'it uses a device', '--gpus': 'it uses a device', '--device-cgroup-rule': 'it uses a device',
  '-i': 'it reads stdin', '--interactive': 'it reads stdin', '-t': 'it needs a tty', '--tty': 'it needs a tty',
  '-d': 'it is detached, a container that outlives the command', '--detach': 'it is detached, a container that outlives the command',
  '--volumes-from': "it uses a container of this machine's", '--link': "it uses a container of this machine's", '--cidfile': 'it writes a file here',
}
const BUILD_LOCAL: Readonly<Record<string, string>> = {
  '--push': 'it pushes with this machine\'s credentials', '--secret': 'it reads a secret here', '--ssh': 'it uses this machine\'s ssh agent',
  '-o': 'it writes its output here', '--output': 'it writes its output here', '--iidfile': 'it writes a file here', '--metadata-file': 'it writes a file here',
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
  if (word.startsWith('--') && eq > 0) return { name: word.slice(0, eq), value: word.slice(eq + 1), taken: false }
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
  if (sub !== 'run' && sub !== 'build') return local(`docker ${sub ?? ''} is not a run or a build`)
  const flags = sub === 'run' ? RUN_FLAGS : BUILD_FLAGS
  const away = sub === 'run' ? RUN_LOCAL : BUILD_LOCAL
  const bare = sub === 'run' ? RUN_BOOL_LOCAL : new Set<string>()
  const words: Word[] = [{ text: sub }]
  let i = 1
  for (; i < args.length; i++) {
    const word = args[i] ?? ''
    if (word === '--' || !word.startsWith('-') || word === '-') break
    if (/^-[a-zA-Z]{2,}$/.test(word) && [...word.slice(1)].every(c => flags.has(`-${c}`) || bare.has(`-${c}`))) {
      const why = [...word.slice(1)].map(c => away[`-${c}`]).find(w => w !== undefined)
      if (why !== undefined) return local(why)
      words.push({ text: word })
      continue
    }
    const { name, value, taken } = optionOf(word, args[i + 1], flags, bare)
    if (taken) i++
    const why = away[name]
    if (why !== undefined) return local(why)
    if (value === null) {
      words.push({ text: word })
      continue
    }
    if ((name === '--network' || name === '--net') && value === 'host') return local('it uses the host network')
    if (sub === 'run' && (name === '-e' || name === '--env') && !value.includes('=')) return local(`it passes ${value} from this machine's environment`)
    if (sub === 'build' && /^--cache-(from|to)$/.test(name) && value.includes('type=local')) return local('its cache is a directory here')
    let made: Word | string = { text: value }
    if (sub === 'run' && (name === '-v' || name === '--volume' || name === '--mount')) made = mountOf(name, value, cwd, top, real)
    else if (name === '--env-file' || name === '--label-file' || name === '-f' || name === '--file') {
      if (value === '-') return local('it reads a file from stdin')
      const rel = under(value, cwd, top, real)
      made = rel === null ? `it reads ${value}, outside the checkout` : isAbsolute(value) ? { pre: '', rel, post: '' } : { text: value }
    } else if (name === '--build-context' && /^[^=]+=[./]/.test(value)) {
      const [key = '', path = ''] = [value.slice(0, value.indexOf('=')), value.slice(value.indexOf('=') + 1)]
      const rel = under(path, cwd, top, real)
      made = rel === null ? `it reads ${path}, outside the checkout` : isAbsolute(path) ? { pre: `${key}=`, rel, post: '' } : { text: value }
    }
    if (typeof made === 'string') return local(made)
    words.push({ text: name }, made)
  }
  if (sub === 'run') {
    const image = args[i] === '--' ? args[i + 1] : args[i]
    if (image === undefined) return local('no image named')
    words.push({ text: '--label' }, { text: `${LABEL}=` }, ...args.slice(i).map(text => ({ text })))
    return { where: 'remote', sub, image, words }
  }
  const context = args[i]
  if (context === undefined || i !== args.length - 1) return local('no single build context named')
  if (context === '-' || /^[a-z]+:\/\//.test(context) || context.startsWith('git@')) return local('its context is not a directory')
  const rel = under(context, cwd, top, real)
  if (rel === null) return local(`its context ${context} lies outside the checkout`)
  words.push(isAbsolute(context) ? { pre: '', rel, post: '' } : { text: context })
  return { where: 'remote', sub, image: null, words }
}

/** The words of a plan, its checkout paths under `root` and its label `label`. */
export function wordsUnder(words: readonly Word[], root: string, label: string): string[] {
  return words.map(w => 'text' in w ? (w.text === `${LABEL}=` ? `${LABEL}=${label}` : w.text) : `${w.pre}${w.rel === '' ? root : `${root}/${w.rel}`}${w.post}`)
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

/** The rsync rules that keep exactly `files` (checkout-relative) and their directories, and nothing else. */
export function rulesOf(files: readonly string[]): string {
  const escape = (p: string): string => /[*?[]/.test(p) ? p.replace(/[\\*?[]/g, '\\$&') : p
  const rules = new Set<string>()
  for (const file of files) {
    const parts = file.split('/')
    for (let k = 1; k < parts.length; k++) rules.add(`/${escape(parts.slice(0, k).join('/'))}/`)
    rules.add(`/${escape(file)}`)
  }
  return [...rules].map(r => `${r}\n`).join('')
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
  const host = await hostFor(hosts, state, deps)
  if (host === null) return here('this machine is the least loaded, or no host answered calm')
  return remote(host, root, plan, deps, say, here)
}

/** The plan run on `host`; what fails before the command starts runs it here instead. */
async function remote(host: string, top: string, plan: Plan & { where: 'remote' }, deps: Deps, say: (line: string) => void, here: (why: string) => Promise<number>): Promise<number> {
  const ssh = (script: string, input?: string): Promise<{ status: number | null; stdout: string }> =>
    deps.run([...SSH, host, `sh -c ${quoted(script)}`], { stderr: 'ignore', ...(input === undefined ? {} : { input }) })
  const origin = await deps.run(['git', 'config', '--get', 'remote.origin.url'], { cwd: top })
  const key = keyOf(origin.status === 0 ? origin.stdout : '', top)
  const id = `${deps.pid}-${deps.now().toString(36)}`
  const label = `${deps.machine}/${deps.pid}`
  const dir = `remote-docker/${key}`
  const image = plan.image === null ? '' : `docker image inspect ${quoted(plan.image)} >/dev/null 2>&1 || { echo absent; exit 0; }; `
  const lock = `${image}mkdir -p ${dir} && i=0; while ! mkdir ${dir}/.lock 2>/dev/null; do `
    + `if [ -n "$(find ${dir}/.lock -maxdepth 0 -mmin +5)" ]; then rmdir ${dir}/.lock; continue; fi; i=$((i+1)); [ $i -lt 120 ] || exit 75; sleep 1; done; echo "$HOME"`
  const locked = await ssh(lock)
  const home = locked.stdout.trim()
  if (locked.status !== 0 || home === '' || home === 'absent') {
    return here(home === 'absent' ? `the image ${plan.image ?? ''} is not on ${host}: docker save ${plan.image ?? ''} | docker -H ssh://${host} load` : `${host} could not be prepared`)
  }
  const listed = await deps.run(['git', 'ls-files', '-co', '--exclude-standard', '-z'], { cwd: top })
  const synced = listed.status !== 0 ? listed : await deps.run(['rsync', '-a', '-c', '--delete', '--delete-excluded', '-e', RSH, '--include-from=-', '--exclude=*', `${top}/`, `${host}:${dir}/base/`], {
    stderr: 'pipe', input: rulesOf(listed.stdout.split('\0').filter(f => f !== '' && !f.includes('\n'))),
  })
  const runDir = `run-${id}`
  const cloned = synced.status !== 0 ? synced : await ssh(`cd ${dir} && touch base && { cp -cR base ${runDir} 2>/dev/null || cp -R base ${runDir}; } && touch ${runDir}.start; s=$?; rmdir .lock; `
    + `find . -maxdepth 1 -name 'run-*' -mmin +120 -exec rm -rf {} +; find .. -mindepth 2 -maxdepth 2 -name base -type d -mtime +7 -exec rm -rf {} +; `
    + `docker ps -a --filter label=${LABEL} --format '{{.Label "${LABEL}"}}'; exit $s`)
  if (cloned.status !== 0) {
    await ssh(`rmdir ${dir}/.lock 2>/dev/null; rm -rf ${dir}/${runDir} ${dir}/${runDir}.start`)
    return here(`the checkout could not be copied to ${host}`)
  }
  const dead = [...new Set(cloned.stdout.split('\n').map(l => l.trim()).filter(l => {
    const [machine, pid] = l.split('/')
    return machine === deps.machine && Number(pid) !== deps.pid && Number(pid) > 0 && !deps.alive(Number(pid))
  }))]
  const at = `${home}/${dir}/${runDir}`
  const cwd = relative(top, deps.real(deps.cwd))
  const command = `cd ${quoted(cwd === '' ? at : `${at}/${cwd}`)} && exec docker ${wordsUnder(plan.words, at, label).map(quoted).join(' ')}`
  const clean = async (): Promise<void> => {
    const remove = [label, ...dead].map(l => `ids=$(docker ps -aq --filter ${quoted(`label=${LABEL}=${l}`)}); [ -z "$ids" ] || docker rm -f $ids >/dev/null; `).join('')
    await ssh(`${remove}rm -rf ${dir}/${runDir} ${dir}/${runDir}.start`)
  }
  const stop = new AbortController()
  const caught: { signal?: NodeJS.Signals } = {}
  const off = deps.onSignal(signal => {
    caught.signal = signal
    stop.abort()
  })
  say(`running on ${host}`)
  const status = await deps.attach([...SSH, '-n', host, command], stop.signal)
  off()
  if (caught.signal !== undefined) {
    await clean()
    return 128 + (SIGNAL_NUMBER[caught.signal] ?? 1)
  }
  if (status === 255) say(`ssh to ${host} failed during the run (255): not run again`)
  const wrote = await ssh(`cd ${dir}/${runDir} && find . -type f -newer ../${runDir}.start -print0`)
  const back = wrote.stdout.split('\0').map(f => f.replace(/^\.\//, '')).filter(f => f !== '')
  if (back.length > 0) {
    const fetched = await deps.run(['rsync', '-a', '--from0', '--files-from=-', '-e', RSH, `${host}:${dir}/${runDir}/`, `${top}/`], { stderr: 'pipe', input: `${back.join('\0')}\0` })
    if (fetched.status !== 0) say(`the files the run wrote could not all be brought back from ${host}`)
  }
  await clean()
  return status ?? 1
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
