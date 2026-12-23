// The other machines' day files, read from the clone of the logs repository the export keeps: the
// report's only view of what ran elsewhere. Nothing is checked out: each file is read from the
// commit the remote's main names, and a partial clone downloads it on its first read. Git's own
// messages are never printed: they may hold the repository's address.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { MACHINES_DIR, type Git } from './export.ts'

const REMOTE_MAIN = 'refs/remotes/origin/main'
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/

/** Another machine's day files, as the logs repository holds them. */
export interface MachineDays {
  readonly machine: string
  /** The day files' names, oldest first. */
  readonly days: readonly string[]
  /** A day file's text; undefined when it cannot be read. */
  readonly read: (name: string) => string | undefined
}

/** The other machines the report reads, and what limits that reading, if anything does. */
export interface Others {
  readonly machines: readonly MachineDays[]
  readonly note?: string
}

/** The machines of the logs repository other than `own`, each with its day files, from the export's clone under `stateDir`. */
export function otherMachines(stateDir: string, own: string, git: Git): Others {
  const clone = join(stateDir, 'export')
  if (!existsSync(join(clone, '.git'))) return { machines: [], note: 'this machine has no clone of the logs repository (its first export makes it)' }
  const fetched = git(['fetch', '--quiet', '--filter=blob:none', 'origin'], clone)
  const names = (path: string): string[] | undefined => {
    const listed = git(['ls-tree', '--name-only', REMOTE_MAIN, `${path}/`], clone)
    return listed.status === 0 ? listed.stdout.split('\n').filter(Boolean).map(name => name.slice(path.length + 1)) : undefined
  }
  const listed = names(MACHINES_DIR)
  if (listed === undefined) return { machines: [], note: 'the clone of the logs repository lists no machine' }
  const machines = listed.filter(machine => machine !== own).map(machine => ({
    machine,
    days: (names(`${MACHINES_DIR}/${machine}`) ?? []).filter(name => DAY_FILE.test(name)).sort(),
    read: (name: string): string | undefined => {
      const shown = git(['cat-file', 'blob', `${REMOTE_MAIN}:${MACHINES_DIR}/${machine}/${name}`], clone)
      return shown.status === 0 ? shown.stdout : undefined
    },
  }))
  return fetched.status === 0 ? { machines } : { machines, note: `the logs repository could not be fetched (git exit ${fetched.status}): the other machines are read as this machine's last export left them` }
}
