// The pull of the configuration directory's own repository (`~/.claude`), whose `settings.json` the
// operator and the host change locally. It does by its own steps what `git pull --autostash` does on a
// fast-forward: that command exits 0 when it leaves conflict markers in a file, or cannot put the local
// changes back, and it overwrites an ignored file the incoming commit adds. Every refusal comes before
// anything the directory shows is written. The local changes are then set aside in one stash entry named
// by MARK. What fails after that stops there: no reset and no second try, the entry kept and named, and
// no later run pulls while it exists.
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from './plugins.ts'

/** Runs git in `dir`; returns what it printed, trimmed; throws on a non-zero exit. */
export type Git = (dir: string, args: readonly string[]) => string

/** What the message of the stash entry begins with; the commit being pulled follows. */
const MARK = 'claude-plugins deploy: local changes set aside to pull '

/** The exit status, and what was printed, of a command that failed. */
function failureOf(error: unknown): { status: unknown; stdout: string; stderr: string } {
  const failure = isRecord(error) ? error : {}
  return { status: failure['status'], stdout: String(failure['stdout'] ?? ''), stderr: String(failure['stderr'] ?? '') }
}

/** What git said, or the error's own message when it said nothing, in one line. */
function oneLine(error: unknown): string {
  const said = failureOf(error).stderr.trim()
  return (said || (error instanceof Error ? error.message : String(error))).replace(/\s+/g, ' ').trim()
}

/** Whether git answers yes: exit 0, against exit 1 for no; any other end is thrown. */
function holds(git: () => string): boolean {
  try {
    git()
    return true
  } catch (error) {
    if (failureOf(error).status === 1) return false
    throw error
  }
}

/** Throws when putting `local` (a stash commit, or none) back over `target` would conflict. */
function refuseConflicts(git: (...args: string[]) => string, target: string, local: string): void {
  if (local === '') return
  try {
    git('merge-tree', '--write-tree', '--name-only', '--no-messages', target, local)
  } catch (error) {
    const { status, stdout } = failureOf(error)
    if (status !== 1) throw error
    // The first line is the tree written; each other one a file in conflict.
    throw new Error(`local changes conflict with ${target.slice(0, 7)} in ${stdout.trim().split('\n').slice(1).join(', ')}`)
  }
}

/**
 * What stands, untracked by git, where `target` adds a file or needs a directory. Looked for before
 * anything is written: the merge would refuse it only once the local changes are set aside.
 */
function inTheWay(dir: string, git: (...args: string[]) => string, target: string): string[] {
  const names = (...args: string[]): string[] => git(...args).split('\0').filter(name => name !== '')
  const found = new Set<string>()
  for (const added of names('diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', 'HEAD', target)) {
    const parts = added.split('/')
    for (let length = 1; length <= parts.length; length++) {
      const path = parts.slice(0, length).join('/')
      const stat = lstatSync(join(dir, path), { throwIfNoEntry: false })
      if (stat === undefined) break
      if (stat.isDirectory() && length < parts.length) continue
      // A tracked file, or a directory of tracked files alone, is the commit's to replace.
      const free = stat.isDirectory() ? names('ls-files', '-z', '--others', '--', `:(literal)${path}`).length === 0 : names('ls-files', '-z', '--', `:(literal)${path}`).includes(path)
      if (!free) found.add(path)
      break
    }
  }
  return [...found]
}

interface Entry {
  readonly sha: string
  /** `stash@{n}`, which moves as entries come and go. */
  readonly ref: string
  readonly subject: string
}

function stashes(git: (...args: string[]) => string): Entry[] {
  return git('stash', 'list', '--format=%H%x09%gd%x09%gs').split('\n').filter(line => line !== '').map(line => {
    const [sha = '', ref = '', subject = ''] = line.split('\t')
    return { sha, ref, subject }
  })
}

/** The entry a pull set local changes aside in, when one is left. */
function setAside(git: (...args: string[]) => string): Entry | undefined {
  return stashes(git).find(entry => entry.subject.includes(MARK))
}

/** What to say of an entry left: its commit, which does not move, its message, and what to do with it. */
function keeping(entry: Entry): string {
  return `stash entry ${entry.sha.slice(0, 7)} "${entry.subject.slice(entry.subject.indexOf(MARK))}" keeps local changes a pull set aside: apply it unless the files have them, then drop it`
}

function merge(git: (...args: string[]) => string, target: string): void {
  // Whatever the machine's settings: git's own autostash would set aside, unnamed, what is written meanwhile.
  git('merge', '--quiet', '--ff-only', '--no-autostash', '--no-overwrite-ignore', target)
}

/** Merges `target` with the local changes set aside, then puts them back and drops their entry. */
function mergeAside(git: (...args: string[]) => string, target: string): void {
  try {
    git('stash', 'push', '--quiet', '--message', `${MARK}${target}`)
    const own = setAside(git)
    if (own === undefined) throw new Error('the local changes went while it was pulled')
    // Judged again on the entry itself, which holds what was written since the first look.
    refuseConflicts(git, target, own.sha)
    merge(git, target)
    // On another commit than the one judged, putting them back could conflict and leave markers.
    if (git('rev-parse', 'HEAD') !== target) throw new Error('HEAD moved while it was pulled')
    // Git refuses it whole when a file it touches was written meanwhile.
    git('stash', 'apply', '--quiet', own.sha)
    // Found again by its commit: another stash pushed meanwhile has taken its place in the list.
    const applied = stashes(git).find(entry => entry.sha === own.sha)
    if (applied !== undefined) git('stash', 'drop', '--quiet', applied.ref)
  } catch (error) {
    const left = setAside(git)
    if (left === undefined) throw error
    throw new Error(`${oneLine(error)}; ${keeping(left)}`)
  }
}

function pull(dir: string, git: (...args: string[]) => string): { from: string; to: string } | undefined {
  // Said at every run while it is there, with or without anything new to pull.
  const left = setAside(git)
  if (left !== undefined) throw new Error(keeping(left))
  const branch = git('symbolic-ref', '--short', 'HEAD')
  // A branch never set to track one is pulled from origin's branch of the same name.
  const remote = git('config', '--default', 'origin', '--get', `branch.${branch}.remote`)
  git('fetch', '--quiet', remote, git('config', '--default', `refs/heads/${branch}`, '--get', `branch.${branch}.merge`))
  const target = git('rev-parse', 'FETCH_HEAD')
  if (git('rev-list', '--count', `HEAD..${target}`) === '0') return undefined
  if (!holds(() => git('merge-base', '--is-ancestor', 'HEAD', target))) throw new Error(`${branch} has commits of its own and origin has others: it cannot be fast-forwarded`)
  // A stash puts back the working tree, not the index: what is staged would be lost.
  if (!holds(() => git('diff', '--cached', '--quiet'))) throw new Error('changes are staged')
  const blocking = inTheWay(dir, git, target)
  if (blocking.length > 0) throw new Error(`files git does not track are in the way of ${target.slice(0, 7)}: ${blocking.join(', ')}`)
  const local = git('stash', 'create')
  refuseConflicts(git, target, local)
  const before = git('rev-parse', 'HEAD')
  if (local === '') merge(git, target)
  else mergeAside(git, target)
  return { from: before.slice(0, 7), to: target.slice(0, 7) }
}

/**
 * Brings `dir`'s repository up to its branch on the remote, its local changes kept. Returns the line
 * saying what it pulled; undefined when there is nothing to pull or `dir` is no repository of its own.
 * Throws, in one line, when it does not pull: a refusal has written nothing the directory shows, and a
 * failure after the local changes were set aside names the stash entry that keeps them.
 */
export function pullConfig(dir: string, run: Git): string | undefined {
  // Its own: a directory inside another repository must not have that one pulled.
  if (!existsSync(join(dir, '.git'))) return undefined
  try {
    const pulled = pull(dir, (...args) => run(dir, args))
    return pulled === undefined ? undefined : `pulled ${dir}: ${pulled.from} -> ${pulled.to}`
  } catch (error) {
    throw new Error(`${dir} not pulled: ${oneLine(error)}`)
  }
}
