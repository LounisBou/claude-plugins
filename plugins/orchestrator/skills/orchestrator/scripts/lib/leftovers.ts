// What agents leave on a machine, read for the sweep: whether a tree was touched, which session
// scratchpads a live session names, and which docker images are an agent's own build.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { HOST_SESSIONS_DIR } from '../../../../core/session-orchestration.ts'
import { readText } from '../../../../core/store.ts'

/** How long a dead session's scratchpad stays untouched before it goes. */
export const SCRATCH_IDLE_MS = 24 * 60 * 60 * 1000

/** How long a checkout, an agent's image or the build cache stays unused before it goes. */
export const IDLE_MS = 48 * 60 * 60 * 1000

/** The images agents build here, by the local names they give them: never a name with a registry or an owner. */
export const AGENT_IMAGE = /^(gsb-toolchain:[0-9a-f]{7,}|review-[a-z0-9._-]+:[A-Za-z0-9._-]+)$/

/**
 * Walks `top`: null as soon as anything in it changed after `since` or cannot be read, else the git
 * trees in it. A `.git` is not walked, since a read of git rewrites its index: only the log of its
 * HEAD says a commit or a switch.
 */
export function untouched(top: string, since: number): string[] | null {
  const trees: string[] = []
  const queue = [top]
  try {
    for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
      const info = lstatSync(path)
      if (info.mtimeMs > since) return null
      if (!info.isDirectory()) continue
      for (const name of readdirSync(path)) {
        if (name !== '.git') {
          queue.push(join(path, name))
          continue
        }
        trees.push(path)
        // A pin's `.git` is a file, with no log below it.
        const log = join(path, name, 'logs', 'HEAD')
        if (existsSync(log) && statSync(log).mtimeMs > since) return null
      }
    }
  } catch {
    return null
  }
  return trees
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
