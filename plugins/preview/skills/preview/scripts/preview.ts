// preview — one fixed address for every PoC and pull request of a project with a mobile interface.
// Its command line, its outputs and its exit codes are the header of preview.sh, the launcher
// every caller runs. Each project's address, build and API are its preview.json (lib/config.ts).
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stateDir, type Env } from '../../../core/paths.ts'
import { readText, withLock, writeAtomic } from '../../../core/store.ts'
import { changeCatalog, homeOf, parseCatalog, readCatalog, type Entry, type Home } from './lib/catalog.ts'
import { destroy, provision, type CloudflareDeps } from './lib/cloudflare.ts'
import { fill, HTTP_ADDRESS, PreviewError, readConfig, type Config } from './lib/config.ts'
import { caddyfile, ICONS, IDENTIFIER, stamp } from './lib/router.ts'
import { parseSteps, pointsOf } from './lib/steps.ts'

export const USAGE = `usage: preview.sh publish --id <id> --checkout <abs path> [--steps <abs path>] [--title <text>] [--config <path>] --json
       preview.sh follow --id <id> --checkout <abs path> --branch <name> [--steps <abs path>] [--title <text>] [--config <path>]
       preview.sh steps --id <id> --steps <abs path> [--config <path>]
       preview.sh revert --id <id> [--config <path>]
       preview.sh unpublish --id <id> [--config <path>]
       preview.sh list --json [--config <path>]
       preview.sh up | down | provision | destroy [--config <path>]
       preview.sh link --checkout <abs path> --port <n> [--config <path>] | unlink --port <n> | links`

export interface Deps {
  readonly env: Env
  /** The plugin's web directory: the catalogue page, the banner, the worker. */
  readonly web: string
  readonly out: (line: string) => void
  readonly err: (line: string) => void
  /** Runs `argv` in `cwd` without a shell, its output appended to `log`; its exit code, 124 when cut after `seconds`. */
  readonly run: (argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>, log: string, seconds?: number) => Promise<number>
  /** Git's answer in `checkout`. */
  readonly git: (checkout: string, args: readonly string[]) => string
  /** Starts a long-lived process detached from this one, its output in `log`; its pid, or an error when it died at once. */
  readonly start: (argv: readonly string[], log: string, env?: Readonly<Record<string, string>>, cwd?: string) => Promise<number>
  /** The command line of a running process, '' when none runs under that pid. */
  readonly commandOf: (pid: number) => string
  readonly kill: (pid: number) => void
  /** Whether something listens on 127.0.0.1:`port`. */
  readonly listening: (port: number) => Promise<boolean>
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => Date
  readonly cloudflare: (config: Config, home: Home) => CloudflareDeps
}

type Flags = Readonly<Record<string, string | true>>

function parseFlags(argv: readonly string[]): Flags {
  const flags: Record<string, string | true> = {}
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at] ?? ''
    if (!word.startsWith('--')) throw new PreviewError(`unexpected argument ${word}`, 2)
    const name = word.slice(2)
    if (name === 'json') {
      flags[name] = true
      continue
    }
    const value = argv[at + 1]
    if (value === undefined || value.startsWith('--')) throw new PreviewError(`--${name} needs a value`, 2)
    flags[name] = value
    at++
  }
  return flags
}

function only(flags: Flags, allowed: readonly string[]): void {
  const unknown = Object.keys(flags).find(name => !allowed.includes(name))
  if (unknown !== undefined) throw new PreviewError(`unknown option --${unknown}`, 2)
}

function value(flags: Flags, name: string): string {
  const found = flags[name]
  if (typeof found !== 'string') throw new PreviewError(`--${name} is required`, 2)
  return found
}

function absolute(flags: Flags, name: string): string {
  const path = value(flags, name)
  if (!isAbsolute(path)) throw new PreviewError(`--${name} must be an absolute path: ${path}`, 2)
  return path
}

function identifier(flags: Flags): string {
  const id = value(flags, 'id')
  if (!IDENTIFIER.test(id)) throw new PreviewError('an id is 1 to 41 letters, digits, + _ . -, starting with a letter or a digit', 2)
  return id
}

/** The copy of its configuration a home keeps, read by the commands given neither --config nor --checkout. */
const SAVED = 'preview.json'

interface Resolved {
  readonly config: Config
  readonly home: Home
  readonly path: string
}

/** The configuration a command uses and the home it works in: --config, the checkout's, else the one an address recorded. */
function resolve(deps: Deps, flags: Flags, checkout?: string): Resolved {
  const given = flags['config']
  const path = typeof given === 'string' ? given : checkout !== undefined ? join(checkout, '.claude', 'preview.json') : recorded(deps)
  const config = readConfig(path)
  return { config, home: homeFor(deps, config), path }
}

/** The configuration recorded by PREVIEW_HOME's address, else by the one address under the plugin's state. */
function recorded(deps: Deps): string {
  const forced = deps.env['PREVIEW_HOME']
  if (forced !== undefined && forced !== '') {
    const saved = join(homeOf(forced).run, SAVED)
    if (!existsSync(saved)) throw new PreviewError(`PREVIEW_HOME holds no configuration yet (no publication there): pass --config <path>`, 2)
    return saved
  }
  const root = stateDir('preview', deps.env)
  const hosts = existsSync(root) ? readdirSync(root).filter(host => existsSync(join(homeOf(join(root, host)).run, SAVED))).sort() : []
  const [only] = hosts
  if (hosts.length === 1 && only !== undefined) return join(homeOf(join(root, only)).run, SAVED)
  throw new PreviewError(hosts.length === 0 ? 'no address published yet: pass --config <path>' : `several addresses (${hosts.join(', ')}): pass --config <path>`, 2)
}

/** Keeps a copy of the configuration in the home, for the commands that name no checkout. */
function remember(resolved: Resolved): void {
  const saved = join(resolved.home.run, SAVED)
  if (resolved.path === saved) return
  writeAtomic(saved, readFileSync(resolved.path, 'utf8'), 0o644)
}

/** The preview's home for `config`: PREVIEW_HOME when set, else one directory per host under the plugin's state. */
function homeFor(deps: Deps, config: Config): Home {
  const forced = deps.env['PREVIEW_HOME']
  const root = forced !== undefined && forced !== '' ? forced : join(stateDir('preview', deps.env), config.host)
  // A home linked here (one another tool started) goes by its own path, the one its running router was given
  return homeOf(lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink() === true ? realpathSync(root) : root)
}

/** The last non-empty value of `name` in the checkout's env files, the most local first. */
export function envValue(checkout: string, name: string): string | undefined {
  for (const file of ['.env.local', '.env.development', '.env']) {
    const text = readText(join(checkout, file))
    if (text === undefined) continue
    const found = [...text.matchAll(new RegExp(`^${name}=(.*)$`, 'gm'))].map(match => (match[1] ?? '').trim().replace(/^["']|["']$/g, ''))
    const last = found.at(-1)
    if (last !== undefined && last !== '') return last
  }
  return undefined
}

function apiOf(config: Config, checkout: string): string | undefined {
  const relay = config.apiRelay
  if (relay === undefined) return undefined
  const api = (relay.from === undefined ? undefined : envValue(checkout, relay.from)) ?? relay.to
  if (api === undefined) throw new PreviewError(`no API to relay: ${relay.from ?? ''} is in none of the checkout's .env files and api_relay.to is unset`)
  // The address goes into the router's configuration: one http(s) URL, or it could add an upstream or break every reload
  if (!HTTP_ADDRESS.test(api)) throw new PreviewError(`${relay.from ?? 'api_relay.to'} in the checkout's .env files is no http(s) address of scheme, host and port only: ${JSON.stringify(api)}`)
  return api.replace(/\/+$/, '')
}

/** The pid of `name` when it is alive and still ours (a pid is reused after a reboot). */
function running(deps: Deps, home: Home, name: string, marker: string): number | undefined {
  const text = readText(join(home.run, `${name}.pid`))
  const pid = Number(text?.trim())
  if (!Number.isInteger(pid) || pid <= 0) return undefined
  return deps.commandOf(pid).includes(marker) ? pid : undefined
}

/** Claims the pid file `run/<name>.pid` for this process, unless a live preview holds it: one that died is taken over. */
function claim(deps: Deps, home: Home, name: string): boolean {
  const file = join(home.run, `${name}.pid`)
  return withLock(file, () => {
    if (running(deps, home, name, 'preview.ts') !== undefined) return false
    writeAtomic(file, String(process.pid), 0o644)
    return true
  })
}

const release = (home: Home, name: string): void => rmSync(join(home.run, `${name}.pid`), { force: true })

const WAIT_SECONDS = 600
/** A hung install would end the following: launchd starts no second look while one runs. */
const INSTALL_SECONDS = 1800

/*
 * One publication at a time per home: two together build at once, take the router being started for another
 * program's, and write its configuration from catalogues read before the other's entry. A second one waits.
 */
async function alone(deps: Deps, home: Home, work: () => Promise<void>): Promise<void> {
  for (let second = 0; !claim(deps, home, 'publication'); second++) {
    if (second === WAIT_SECONDS) throw new PreviewError(`another publication still holds ${home.root} (run/publication.pid) after ${WAIT_SECONDS / 60} minutes: nothing done, try again when it ends`)
    await deps.sleep(1000)
  }
  try {
    await work()
  } finally {
    release(home, 'publication')
  }
}

/** Refuses to go on when `local` is held by a program other than this home's router: it would serve none of this home's builds. */
async function holdsLocal(deps: Deps, config: Config, home: Home): Promise<void> {
  if (running(deps, home, 'caddy', home.caddyfile) !== undefined) return
  if (await deps.listening(config.local.port)) {
    throw new PreviewError(`${config.local.address} is held by another program than the router of ${home.root}: set PREVIEW_HOME to the home of the router serving ${config.host}, or stop that program`)
  }
}

/** Writes the router's configuration and its web files, and hands them to the router when one runs. */
async function apply(deps: Deps, config: Config, home: Home): Promise<void> {
  // A home with web files of its own belongs to a tool that routes to them: they are served as they are
  const own = join(home.root, 'web')
  const web = existsSync(join(own, 'banner.js')) ? own : home.web
  if (web === home.web) {
    // A copy under the home: the router keeps serving when the plugin moves to another version
    rmSync(web, { recursive: true, force: true })
    cpSync(deps.web, web, { recursive: true })
  }
  const entries = readCatalog(home).map(({ id, api }) => ({ id, ...(api === undefined ? {} : { api }) }))
  writeAtomic(home.caddyfile, caddyfile(entries, { ...home, web }, config.local.port), 0o644)
  if (running(deps, home, 'caddy', home.caddyfile) !== undefined) {
    const code = await deps.run(['caddy', 'reload', '--config', home.caddyfile, '--adapter', 'caddyfile', '--address', `127.0.0.1:${config.local.port + 1}`], home.run, {}, join(home.run, 'caddy.log'))
    if (code !== 0) throw new PreviewError(`caddy refused the new configuration (exit ${code}), see ${join(home.run, 'caddy.log')}`)
  }
}

async function launch(deps: Deps, home: Home, name: string, argv: readonly string[]): Promise<void> {
  const pid = await deps.start(argv, join(home.run, `${name}.log`))
  writeAtomic(join(home.run, `${name}.pid`), String(pid), 0o644)
}

async function up(deps: Deps, config: Config, home: Home): Promise<void> {
  await holdsLocal(deps, config, home)
  mkdirSync(home.run, { recursive: true })
  await apply(deps, config, home)
  if (running(deps, home, 'caddy', home.caddyfile) === undefined) await launch(deps, home, 'caddy', ['caddy', 'run', '--config', home.caddyfile, '--adapter', 'caddyfile'])
  if (!existsSync(home.token)) {
    deps.err(`preview: no tunnel yet for ${config.host}: preview.sh provision`)
    return
  }
  if (running(deps, home, 'cloudflared', home.token) === undefined) await launch(deps, home, 'cloudflared', ['cloudflared', 'tunnel', '--no-autoupdate', 'run', '--token-file', home.token])
}

function down(deps: Deps, home: Home): void {
  for (const [name, marker] of [['cloudflared', home.token], ['caddy', home.caddyfile]] as const) {
    const pid = running(deps, home, name, marker)
    if (pid !== undefined) {
      deps.kill(pid)
      deps.out(`stopped ${name}`)
    }
    rmSync(join(home.run, `${name}.pid`), { force: true })
  }
}

/** A build that failed: the follow mode does not build that head again. */
class BuildFailed extends PreviewError {}

async function build(deps: Deps, config: Config, home: Home, checkout: string, id: string, commit: string): Promise<string> {
  const target = join(home.sites, `.${id}.new`)
  mkdirSync(home.run, { recursive: true })
  rmSync(target, { recursive: true, force: true })
  const values = { id, out: target, base: `/_poc/${id}/`, base_url: config.baseUrl }
  const env = Object.fromEntries(Object.entries(config.build.env).map(([name, word]) => [name, fill(word, values)]))
  const log = join(home.run, `${id}.build.log`)
  writeAtomic(log, '', 0o644)
  const code = await deps.run(config.build.command.map(word => fill(word, values)), checkout, env, log)
  if (code !== 0) throw new BuildFailed(`the build failed (exit ${code}), see ${log}`)
  const index = join(target, 'index.html')
  if (!existsSync(index)) throw new BuildFailed(`the build left no index.html in ${target}`)
  writeAtomic(index, stamp(readFileSync(index, 'utf8'), id, commit), 0o644)
  return target
}

function published(now: Date): string {
  const offset = -now.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const pad = (n: number): string => String(Math.abs(Math.trunc(n))).padStart(2, '0')
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 16)
  return `${local}${sign}${pad(offset / 60)}:${pad(offset % 60)}`
}

const urlOf = (config: Config, id: string): string => `${config.baseUrl}/?poc=${encodeURIComponent(id)}`

/** What an id served before its last publication, kept until the next one for `revert`: the build, and its entry as a catalogue of one, or of none. */
const keptOf = (home: Home, id: string): { site: string; record: string } => ({ site: join(home.sites, `.${id}.previous`), record: join(home.run, `${id}.previous.json`) })

async function publish(deps: Deps, flags: Flags): Promise<void> {
  only(flags, ['id', 'checkout', 'steps', 'title', 'config', 'json'])
  const id = identifier(flags)
  const checkout = absolute(flags, 'checkout')
  if (!existsSync(checkout) || !statSync(checkout).isDirectory()) throw new PreviewError(`--checkout is no directory: ${checkout}`, 2)
  const stepsPath = typeof flags['steps'] === 'string' ? absolute(flags, 'steps') : undefined
  const resolved = resolve(deps, flags, checkout)
  const { config, home } = resolved
  const api = apiOf(config, checkout)
  await alone(deps, home, async () => {
    // Read once it is this publication's turn: the file may have changed while it waited
    const steps = stepsPath === undefined ? undefined : parseSteps(readStepsFile(stepsPath))
    // Before anything is written: a build no router serves would be left in the catalogue
    await holdsLocal(deps, config, home)
    const commit = deps.git(checkout, ['rev-parse', 'HEAD'])
    const built = await build(deps, config, home, checkout, id, commit)
    const site = join(home.sites, id)
    const kept = keptOf(home, id)
    rmSync(kept.site, { recursive: true, force: true })
    if (existsSync(site)) renameSync(site, kept.site)
    renameSync(built, site)
    mkdirSync(home.public, { recursive: true })
    for (const icon of ICONS) if (existsSync(join(site, icon))) cpSync(join(site, icon), join(home.public, icon))
    const title = typeof flags['title'] === 'string' ? flags['title'] : undefined
    const entries = changeCatalog(home, current => {
      const previous = current.find(other => other.id === id)
      writeAtomic(kept.record, JSON.stringify(previous === undefined ? [] : [previous]), 0o644)
      const entry: Entry = {
        id,
        title: title ?? previous?.title ?? deps.git(checkout, ['log', '-1', '--format=%s']),
        branch: deps.git(checkout, ['rev-parse', '--abbrev-ref', 'HEAD']),
        commit,
        published: published(deps.now()),
        steps: steps ?? previous?.steps ?? [],
        checkout,
        ...(api === undefined ? {} : { api }),
      }
      return [...current.filter(other => other.id !== id), entry]
    })
    remember(resolved)
    await up(deps, config, home)
    const entry = entries.find(other => other.id === id)
    deps.out(JSON.stringify({ id, url: urlOf(config, id), commit, points: pointsOf(entry?.steps ?? [], config.baseUrl, id) }))
  })
}

function readStepsFile(path: string): string {
  const text = readText(path)
  if (text === undefined) throw new PreviewError(`no steps file at ${path}`, 2)
  return text
}

/** `deps` whose commands find the node the checkout's .nvmrc pins, where nvm holds it. */
function pinned(deps: Deps, checkout: string): Deps {
  const version = readText(join(checkout, '.nvmrc'))?.trim()
  if (version === undefined) return deps
  const bin = join(deps.env['HOME'] ?? homedir(), '.nvm', 'versions', 'node', version.replace(/^v?/, 'v'), 'bin')
  if (!existsSync(bin)) return deps
  const PATH = `${bin}${delimiter}${deps.env['PATH'] ?? ''}`
  return { ...deps, run: (argv, cwd, env, log, seconds) => deps.run(argv, cwd, { PATH, ...env }, log, seconds) }
}

/*
 * One look at a followed branch, what a LaunchAgent runs every few minutes: the entry is published again
 * when origin's head moved, else nothing happens. The checkout is the follower's own: it is reset.
 */
async function follow(deps: Deps, flags: Flags): Promise<void> {
  only(flags, ['id', 'checkout', 'branch', 'steps', 'title', 'config'])
  const id = identifier(flags)
  const checkout = absolute(flags, 'checkout')
  const branch = value(flags, 'branch')
  const { home } = resolve(deps, flags, checkout)
  mkdirSync(home.run, { recursive: true })
  // One look at a time: a second one would reset the checkout under the first one's build
  const name = `follow-${id}`
  if (!claim(deps, home, name)) return
  try {
    const memory = join(home.run, `${id}.sha`)
    const head = deps.git(checkout, ['ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`]).split(/\s/)[0] ?? ''
    const known = readText(memory)?.trim() ?? ''
    if (head === known) return
    // The reset below throws local work away: never on a checkout someone moved to another branch
    if (deps.git(checkout, ['rev-parse', '--abbrev-ref', 'HEAD']) !== branch) throw new PreviewError(`${checkout} is not on ${branch}`)
    deps.out(`${published(deps.now())} ${id}: origin/${branch} at ${head.slice(0, 8)}, published ${known.slice(0, 8) || 'never'}`)
    deps.git(checkout, ['fetch', '--quiet', 'origin', branch])
    deps.git(checkout, ['reset', '--hard', '--quiet', `origin/${branch}`])
    const reset = deps.git(checkout, ['rev-parse', 'HEAD'])
    const own = pinned(deps, checkout)
    const install = resolve(deps, flags, checkout).config.build.install
    if (install !== undefined) {
      const log = join(home.run, `${id}.install.log`)
      writeAtomic(log, '', 0o644)
      const code = await own.run(install, checkout, {}, log, INSTALL_SECONDS)
      if (code !== 0) throw new PreviewError(`the install failed (exit ${code}), see ${log}`)
    }
    const { branch: _, ...publication } = flags
    try {
      await publish(own, publication)
    } catch (error) {
      if (error instanceof BuildFailed) writeAtomic(memory, reset)
      throw error
    }
    writeAtomic(memory, reset)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new PreviewError(`${published(deps.now())} ${id}: ${reason}`, error instanceof PreviewError ? error.code : 1)
  } finally {
    release(home, name)
  }
}

/** Replaces an entry's steps in the catalogue served, with no build: a validated point leaves it at once. */
async function steps(deps: Deps, flags: Flags): Promise<void> {
  only(flags, ['id', 'steps', 'config'])
  const id = identifier(flags)
  const path = absolute(flags, 'steps')
  const { home } = resolve(deps, flags)
  // After a publication under way, which would write over these steps those it was given
  await alone(deps, home, async () => {
    // Read once it is its turn: waiters are served in no order, and an older read would bring a validated point back
    const points = parseSteps(readStepsFile(path))
    if (!readCatalog(home).some(entry => entry.id === id)) throw new PreviewError(`no entry ${id}`)
    changeCatalog(home, current => current.map(entry => (entry.id === id ? { ...entry, steps: points } : entry)))
    // A point gone from these steps must not come back with the entry `revert` would restore.
    const kept = keptOf(home, id)
    const record = readText(kept.record)
    if (record === undefined) return
    const reference = (title: string): string => title.split(' ')[0] ?? ''
    const shown = new Set(points.map(point => reference(point.title)))
    writeAtomic(kept.record, JSON.stringify(parseCatalog(record).map(entry => ({ ...entry, steps: entry.steps.filter(point => shown.has(reference(point.title))) }))), 0o644)
  })
}

/** Puts back what the id served before its last publication, build and entry; removes the id when it served nothing. */
async function revert(deps: Deps, flags: Flags): Promise<void> {
  only(flags, ['id', 'config'])
  const id = identifier(flags)
  const { config, home } = resolve(deps, flags)
  await alone(deps, home, async () => {
    const kept = keptOf(home, id)
    const record = readText(kept.record)
    if (record === undefined) throw new PreviewError(`no publication of ${id} to revert`)
    const [previous] = parseCatalog(record)
    if (previous === undefined || !existsSync(kept.site)) {
      await remove(deps, config, home, id)
      deps.out(JSON.stringify({ id, commit: null }))
      return
    }
    const site = join(home.sites, id)
    rmSync(site, { recursive: true, force: true })
    renameSync(kept.site, site)
    changeCatalog(home, current => [...current.filter(other => other.id !== id), previous])
    await apply(deps, config, home)
    rmSync(kept.record, { force: true })
    deps.out(JSON.stringify({ id, url: urlOf(config, id), commit: previous.commit, published_at: previous.published }))
  })
}

/** The id's entry and builds gone, the one kept for `revert` too. Under the publication lock. */
async function remove(deps: Deps, config: Config, home: Home, id: string): Promise<void> {
  if (readCatalog(home).some(entry => entry.id === id)) {
    changeCatalog(home, current => current.filter(entry => entry.id !== id))
    await apply(deps, config, home)
  }
  rmSync(join(home.sites, id), { recursive: true, force: true })
  const kept = keptOf(home, id)
  rmSync(kept.site, { recursive: true, force: true })
  rmSync(kept.record, { force: true })
  // The follower's memory of the head: kept, a follower would not publish this id before its branch moves
  rmSync(join(home.run, `${id}.sha`), { force: true })
}

async function unpublish(deps: Deps, flags: Flags): Promise<void> {
  only(flags, ['id', 'config'])
  const id = identifier(flags)
  const { config, home } = resolve(deps, flags)
  await alone(deps, home, async () => {
    // Another home's router on local: the id absent from this one says nothing of what is served
    await holdsLocal(deps, config, home)
    await remove(deps, config, home, id)
  })
}

function list(deps: Deps, flags: Flags): void {
  only(flags, ['config', 'json'])
  const { config, home } = resolve(deps, flags)
  const entries = readCatalog(home).map(entry => ({ id: entry.id, url: urlOf(config, entry.id), commit: entry.commit, published_at: entry.published }))
  deps.out(JSON.stringify(entries))
}

/** The port `--port` names. */
function portOf(flags: Flags): number {
  const port = Number(value(flags, 'port'))
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new PreviewError('--port is a port from 1024 to 65535', 2)
  return port
}

/*
 * A link of its own to a checkout's Vite server, for a change still being made: a Cloudflare quick tunnel
 * (a new random address at each start) reaches the server, which relays what is no file of the application
 * to the project's API, so the page, its modules and its API share the tunnel's origin.
 */
async function link(deps: Deps, flags: Flags): Promise<void> {
  only(flags, ['checkout', 'port', 'config'])
  const checkout = absolute(flags, 'checkout')
  const port = portOf(flags)
  const { config, home } = resolve(deps, flags, checkout)
  const api = apiOf(config, checkout)
  if (api === undefined) throw new PreviewError('a link needs api_relay in the configuration')
  if (!existsSync(join(checkout, 'node_modules', '.bin', 'vite'))) throw new PreviewError(`${checkout} has no node_modules/.bin/vite: install its dependencies`)
  if (await deps.listening(port)) throw new PreviewError(`port ${port} is taken: choose a free one`)
  const links = join(home.run, 'links')
  mkdirSync(links, { recursive: true })
  const tunnelLog = join(links, `${port}.tunnel.log`)
  writeAtomic(tunnelLog, '', 0o644)
  writeAtomic(join(links, `${port}.tunnel.pid`), String(await deps.start(['cloudflared', 'tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], tunnelLog)), 0o644)
  let url: string | undefined
  for (let second = 0; second < 60 && url === undefined; second++) {
    url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(readText(tunnelLog) ?? '')?.[0]
    if (url === undefined) await deps.sleep(1000)
  }
  if (url === undefined) {
    unlinkPort(deps, home, port)
    throw new PreviewError(`no tunnel address after 60 s, see ${tunnelLog}`)
  }
  // In node_modules, ignored by git: Vite resolves from there and bundles the checkout's own config
  mkdirSync(join(checkout, 'node_modules', '.phone-link'), { recursive: true })
  cpSync(join(deps.web, '..', 'scripts', 'vite.phone.config.mjs'), join(checkout, 'node_modules', '.phone-link', 'vite.config.mjs'))
  const env = { VITE_API_BASE_URI: url, VITE_MERCURE_HUB: `${url}/.well-known/mercure`, PHONE_API_TARGET: api, NODE_TLS_REJECT_UNAUTHORIZED: '0' }
  const vite = await deps.start(['node', 'node_modules/.bin/vite', '--config', 'node_modules/.phone-link/vite.config.mjs', '--port', String(port), '--strictPort'], join(links, `${port}.vite.log`), env, checkout)
  writeAtomic(join(links, `${port}.vite.pid`), String(vite), 0o644)
  for (let second = 0; second < 60 && !(await deps.listening(port)); second++) await deps.sleep(1000)
  if (!(await deps.listening(port))) {
    unlinkPort(deps, home, port)
    throw new PreviewError(`Vite did not start, see ${join(links, `${port}.vite.log`)}`)
  }
  writeAtomic(join(links, `${port}.link`), `${port}\t${url}\t${checkout}\t${api}\n`, 0o644)
  deps.out(url)
}

function unlinkPort(deps: Deps, home: Home, port: number): void {
  const links = join(home.run, 'links')
  for (const kind of ['vite', 'tunnel']) {
    const pid = Number(readText(join(links, `${port}.${kind}.pid`))?.trim())
    if (Number.isInteger(pid) && pid > 0 && deps.commandOf(pid).includes(String(port))) deps.kill(pid)
    rmSync(join(links, `${port}.${kind}.pid`), { force: true })
  }
  rmSync(join(links, `${port}.link`), { force: true })
}

function links(home: Home): string[] {
  const dir = join(home.run, 'links')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(name => name.endsWith('.link')).sort().map(name => (readText(join(dir, name)) ?? '').trimEnd())
}

export async function main(argv: readonly string[], deps: Deps): Promise<number> {
  try {
    const [command, ...rest] = argv
    const flags = parseFlags(rest)
    switch (command) {
      case 'publish':
        await publish(deps, flags)
        break
      case 'follow':
        await follow(deps, flags)
        break
      case 'steps':
        await steps(deps, flags)
        break
      case 'revert':
        await revert(deps, flags)
        break
      case 'unpublish':
        await unpublish(deps, flags)
        break
      case 'list':
        list(deps, flags)
        break
      case 'up':
      case 'down':
      case 'provision':
      case 'destroy': {
        only(flags, ['config'])
        const resolved = resolve(deps, flags)
        const { config, home } = resolved
        if (command === 'up' || command === 'provision') remember(resolved)
        if (command === 'up') await alone(deps, home, async () => await up(deps, config, home))
        else if (command === 'down') down(deps, home)
        else if (command === 'provision') await provision(deps.cloudflare(config, home), config)
        else {
          await destroy(deps.cloudflare(config, home), config)
          rmSync(home.cloudflare, { force: true })
        }
        break
      }
      case 'link':
        await link(deps, flags)
        break
      case 'unlink': {
        only(flags, ['port', 'config'])
        const port = portOf(flags)
        unlinkPort(deps, resolve(deps, flags).home, port)
        deps.out(`stopped ${port}`)
        break
      }
      case 'links':
        only(flags, ['config'])
        for (const line of links(resolve(deps, flags).home)) deps.out(line)
        break
      default:
        throw new PreviewError(USAGE, 2)
    }
    return 0
  } catch (error) {
    const code = error instanceof PreviewError ? error.code : 1
    deps.err(`preview: ${error instanceof Error ? error.message : String(error)}`)
    return code
  }
}

/* node:coverage ignore next 4 */
const entry = process.argv[1]
if (entry !== undefined && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2), (await import('./lib/adapters.ts')).processDeps())
}
