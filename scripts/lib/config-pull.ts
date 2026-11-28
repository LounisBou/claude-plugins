// The pull of the configuration directory's own repository (`~/.claude`), whose `settings.json` the
// operator and the host change locally. It is `git pull --autostash` as a fast-forward, made of its two
// halves, because that command alone, when the local changes conflict with what comes in, exits 0 and
// leaves the conflict markers in the file, and overwrites an ignored file the incoming commit adds. So
// the conflict is looked for first, writing nothing the directory shows.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from './plugins.ts'

/** Runs git in `dir`; returns what it printed, trimmed; throws on a non-zero exit. */
export type Git = (dir: string, args: readonly string[]) => string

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

/** The files in which re-applying `local` (a stash commit) over `target` would conflict. */
function conflicts(git: (...args: string[]) => string, target: string, local: string): string[] {
  try {
    git('merge-tree', '--write-tree', '--name-only', '--no-messages', target, local)
    return []
  } catch (error) {
    const { status, stdout } = failureOf(error)
    if (status !== 1) throw error
    // The first line is the tree written; each other one a file in conflict.
    return stdout.trim().split('\n').slice(1)
  }
}

function pull(git: (...args: string[]) => string): { from: string; to: string } | undefined {
  const branch = git('symbolic-ref', '--short', 'HEAD')
  // A branch never set to track one is pulled from origin's branch of the same name.
  const remote = git('config', '--default', 'origin', '--get', `branch.${branch}.remote`)
  git('fetch', '--quiet', remote, git('config', '--default', `refs/heads/${branch}`, '--get', `branch.${branch}.merge`))
  const target = git('rev-parse', 'FETCH_HEAD')
  if (git('rev-list', '--count', `HEAD..${target}`) === '0') return undefined
  if (!holds(() => git('merge-base', '--is-ancestor', 'HEAD', target))) throw new Error(`${branch} has commits of its own and origin has others: it cannot be fast-forwarded`)
  // The autostash puts back the working tree, not the index: what is staged would be lost.
  if (!holds(() => git('diff', '--cached', '--quiet'))) throw new Error('changes are staged')
  const local = git('stash', 'create')
  const found = local === '' ? [] : conflicts(git, target, local)
  if (found.length > 0) throw new Error(`local changes conflict with ${target.slice(0, 7)} in ${found.join(', ')}`)
  const before = git('rev-parse', 'HEAD')
  git('merge', '--quiet', '--ff-only', '--autostash', '--no-overwrite-ignore', target)
  // A change made since the prediction can still conflict: the merge exits 0, all the local changes kept in its stash.
  if (git('ls-files', '--unmerged') !== '') {
    git('reset', '--quiet', '--hard', before)
    git('stash', 'apply', '--quiet')
    git('stash', 'drop', '--quiet')
    throw new Error('a change made while it was pulled conflicts: put back as it was')
  }
  return { from: before.slice(0, 7), to: target.slice(0, 7) }
}

/**
 * Brings `dir`'s repository up to its branch on the remote, its local changes kept. Returns the line
 * saying what it pulled; undefined when there is nothing to pull or `dir` is no repository of its own.
 * Throws, in one line, when it does not pull: the commit, the index, the files and the stashes are then
 * what they were.
 */
export function pullConfig(dir: string, run: Git): string | undefined {
  // Its own: a directory inside another repository must not have that one pulled.
  if (!existsSync(join(dir, '.git'))) return undefined
  try {
    const pulled = pull((...args) => run(dir, args))
    return pulled === undefined ? undefined : `pulled ${dir}: ${pulled.from} -> ${pulled.to}`
  } catch (error) {
    throw new Error(`${dir} not pulled: ${oneLine(error)}`)
  }
}
