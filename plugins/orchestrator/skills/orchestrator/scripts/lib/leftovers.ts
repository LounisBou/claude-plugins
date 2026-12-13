// What agents leave on a machine, read for the sweep: which stores it takes, whether a tree was
// touched and which repositories it holds, which session scratchpads a live session names, and which
// docker images are an agent's own build.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setting, type Env } from '../../../../core/paths.ts'
import { HOST_SESSIONS_DIR } from '../../../../core/session-orchestration.ts'
import { readText } from '../../../../core/store.ts'

/**
 * How long a dead session's scratchpad stays untouched before it goes: well past the hour in which
 * the launcher still resumes a closed session (`resume-window.json`), and the point past which a
 * longer wait frees nothing more of what the guards let go.
 */
export const SCRATCH_IDLE_MS = 6 * 60 * 60 * 1000

/** How long a dead session's repositories hold its untouched scratchpad: past it none is read and it goes. */
export const SCRATCH_HELD_MS = 24 * 60 * 60 * 1000

/** How long a worktree stays unwritten before the sweep takes it, its pull request merged: the scratchpad's own wait. */
export const WORKTREE_IDLE_MS = SCRATCH_IDLE_MS

/** How long a checkout, an agent's image or the build cache stays unused before it goes. */
export const IDLE_MS = 48 * 60 * 60 * 1000

/** How long a trial sandbox stays unwritten before it goes. */
export const TRIAL_IDLE_MS = 24 * 60 * 60 * 1000

/** The directory a trial script makes with `mktemp -d <area>/orchestrator-XXXXXX`: six letters or digits, nothing else. */
export const TRIAL_SANDBOX = /^orchestrator-[A-Za-z0-9]{6}$/

/** The images agents build here, by the local names they give them: never a name with a registry or an owner. */
export const AGENT_IMAGE = /^(gsb-toolchain:[0-9a-f]{7,}|review-[a-z0-9._-]+:[A-Za-z0-9._-]+)$/

/**
 * The host's temporary area and the machine's other stores a sweep takes. A workspaces root of the
 * caller's own is a sandbox: the scratchpads and docker are then left alone unless given too.
 */
export function stores(env: Env, uid: number, tmp = `/private/tmp/claude-${uid}`): { readonly hostTmp: string; readonly scratch: boolean; readonly docker: string | undefined } {
  const own = setting(env, 'ORCHESTRATOR_WORKSPACES') !== undefined
  const hostTmp = setting(env, 'ORCHESTRATOR_HOST_TMP')
  return {
    hostTmp: hostTmp ?? tmp,
    scratch: !own || hostTmp !== undefined,
    docker: setting(env, 'ORCHESTRATOR_DOCKER') ?? (own ? undefined : 'docker'),
  }
}

/**
 * The area the trial scripts make their sandboxes in, `/private/tmp`, when the sweep takes them: not
 * under a workspaces root of the caller's own, unless ORCHESTRATOR_TRIAL_TMP gives it too.
 */
export function trialArea(env: Env): string | undefined {
  return setting(env, 'ORCHESTRATOR_TRIAL_TMP') ?? (setting(env, 'ORCHESTRATOR_WORKSPACES') === undefined ? '/private/tmp' : undefined)
}

/**
 * The directory whose repositories' worktrees the sweep reads, `~/dev`: not under a workspaces root of
 * the caller's own, unless ORCHESTRATOR_DEV_ROOT gives it too.
 */
export function devArea(env: Env): string | undefined {
  const home = setting(env, 'HOME')
  return setting(env, 'ORCHESTRATOR_DEV_ROOT') ?? (setting(env, 'ORCHESTRATOR_WORKSPACES') === undefined && home !== undefined && home !== '' ? `${home}/dev` : undefined)
}

/**
 * Walks `top`: null as soon as anything in it changed after `since` or cannot be read, else the git
 * repositories in it, bare ones among them, and when it was last written. A `.git` is not walked, since
 * a read of git rewrites its index: only the log of its HEAD says a commit or a switch. The walk is
 * synchronous, so no timer or signal cuts it: `stop`, asked at every entry, does, and it reads null.
 */
export function walk(top: string, since: number, stop: () => boolean = () => false): { readonly repos: string[]; readonly newest: number } | null {
  const repos: string[] = []
  const queue = [top]
  let newest = 0
  try {
    for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
      if (stop()) return null
      const info = lstatSync(path)
      if (info.mtimeMs > since) return null
      newest = Math.max(newest, info.mtimeMs)
      if (!info.isDirectory()) continue
      const names = readdirSync(path)
      if (['HEAD', 'objects', 'refs'].every(n => names.includes(n))) repos.push(path)
      for (const name of names) {
        if (name !== '.git') {
          queue.push(join(path, name))
          continue
        }
        repos.push(path)
        // A pin's `.git` is a file, with no log below it.
        const log = join(path, name, 'logs', 'HEAD')
        if (!existsSync(log)) continue
        const written = statSync(log).mtimeMs
        if (written > since) return null
        newest = Math.max(newest, written)
      }
    }
  } catch {
    return null
  }
  return { repos, newest }
}

/** The repositories of a tree `walk` finds unwritten since `since`; null otherwise. */
export function untouched(top: string, since: number, stop?: () => boolean): string[] | null {
  return walk(top, since, stop)?.repos ?? null
}

/**
 * Whether a repository at `rel`, its path below a scratchpad, belongs to a dependency tree (a yarn
 * cache's clones, a vendor directory, node_modules): fetched code, no work of anyone, never read.
 */
export function isDependency(rel: string): boolean {
  const parts = rel.split('/')
  return parts.includes('node_modules') || parts.includes('vendor') || parts.some((p, i) => p === 'yarn-cache' && parts[i + 1] === 'v6' && parts[i + 2] === '.tmp')
}

/** An ssh or https address, or the `user@host:path` form of ssh: a local path, a `file://` or a `git://` address is none. */
const HOSTED_URL = /^(?:https:\/\/|ssh:\/\/)\S|^[\w.-]+@[\w.-]+:(?!\/\/)\S/

/** The settings of a repository that make git run a command or load a file of its choosing: a driver, an alias, a monitor, a hooks directory, an include. */
const COMMAND_KEY = /^(?:(?:filter|alias|diff)\.|core\.(?:fsmonitor|hookspath)$|include(?:if\..+)?\.path$)/

/**
 * What `git config --list -z` says of a repository: the first setting that names a filter, an
 * alias, a diff driver, a file monitor, a hooks directory or an include, and the remotes every address of which, push
 * addresses included, is ssh or https. A remote whose name is a glob is not told apart: it counts for none.
 */
export function readRepoConfig(listed: string): { readonly command: string | undefined; readonly hosted: readonly string[] } {
  const urls = new Map<string, string[]>()
  let command: string | undefined
  for (const entry of listed.split('\0')) {
    const cut = entry.indexOf('\n')
    const key = cut < 0 ? entry : entry.slice(0, cut)
    if (command === undefined && COMMAND_KEY.test(key)) command = key
    const remote = /^remote\.(.+)\.(?:url|pushurl)$/.exec(key)?.[1]
    if (remote !== undefined) urls.set(remote, [...(urls.get(remote) ?? []), cut < 0 ? '' : entry.slice(cut + 1)])
  }
  const hosted = [...urls].filter(([name, all]) => !/[*?[\\]/.test(name) && all.every(u => HOSTED_URL.test(u))).map(([name]) => name)
  return { command, hosted }
}

/** The name the host gives a session's scratch directory, `<host tmp>/s/<name>`. */
export function scratchName(session: string): string {
  const head = createHash('sha256').update(session).digest('hex').slice(0, 16)
  return (BigInt(`0x${head}`) % 1_000_000_000_000n).toString().padStart(12, '0')
}

/** Every configuration directory under the home, each with a session registry of its own, and the current one. */
export function configDirs(home: string, current: string): string[] {
  let names: string[] = []
  try {
    names = readdirSync(home).filter(n => n.startsWith('.claude'))
  } catch {
    // No home to list: the current one stands alone.
  }
  return [...new Set([current, ...names.map(n => join(home, n))])]
}

/** The scratch names of every live session; null when a registry or a live session's record cannot say. */
export function liveScratch(configs: readonly string[], alive: (pid: number) => boolean): ReadonlySet<string> | null {
  const found = new Set<string>()
  for (const config of configs) {
    const registry = join(config, HOST_SESSIONS_DIR)
    let files: string[]
    try {
      files = readdirSync(registry)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      return null
    }
    for (const file of files) {
      const pid = /^([0-9]+)\.json$/.exec(file)?.[1]
      if (pid === undefined || !alive(Number(pid))) continue
      // Read by pattern: a record with a torn tail still names its session.
      const ids = [...(readText(join(registry, file)) ?? '').matchAll(/"sessionId":\s*"([^"]+)"/g)]
      if (ids.length === 0) return null
      for (const [, id = ''] of ids) found.add(scratchName(id))
    }
  }
  return found
}
