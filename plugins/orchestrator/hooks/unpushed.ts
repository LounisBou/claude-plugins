// hooks/unpushed.ts
// Whether a checkout's commits are on its remote, as the delivery's facts line (relay.ts), the close of an
// agent (close-agent.ts) and the delete and sweep guards of `workspace.sh` (workspace.ts) read it.
import type { FactsRun } from './relay.ts'

/** The file `workspace.sh pin --pr` writes in a pin's own git directory: the number of the pull request it reviews. */
export const PIN_PR_FILE = 'workspace-pr'

/** What a run that succeeded printed, trimmed; null when it failed or did not run. */
export const lineOf = (done: Awaited<ReturnType<FactsRun>>): string | null => (done && done.exitCode === 0 ? String(done.stdout ?? '').trim() : null)

/*
 * The commits of HEAD that no remote holds, in the checkout `run` runs in, given `count`, those git counts on no
 * remote-tracking ref; null unread. A pin of a pull request may have no such ref for its head: `pin --pr` fetches it
 * to FETCH_HEAD alone. So a pin that counts some asks the origin for its pull request's head, and counts none when
 * that head is HEAD, or a descendant of it: a pull request that moved on holds the older head it was pinned at. A pull
 * request force-pushed past it holds it no more, so a pin whose HEAD never moved since it was made counts none either:
 * its commit is the one it was pinned at, which is its source's, never the pin's own work.
 */
export async function unpushedOf(run: FactsRun, count: number): Promise<number | null> {
  if (!(count > 0)) return count
  const marker = lineOf(await run(['git', 'rev-parse', '--git-path', PIN_PR_FILE]))
  if (marker === null) return null
  const read = await run(['cat', marker])
  if (read === null) return null
  const pr = lineOf(read)
  // No marker: the checkout is no pin of a pull request.
  if (pr === null || !/^\d+$/.test(pr)) return count
  const held = await inPullHead(run, pr)
  if (held === null) return null
  return held || (await neverMoved(run)) ? 0 : count
}

/** Whether HEAD's reflog names no commit but HEAD's: no commit, checkout or reset since `git worktree add` made it. */
async function neverMoved(run: FactsRun): Promise<boolean> {
  const head = lineOf(await run(['git', 'rev-parse', 'HEAD']))
  const log = lineOf(await run(['git', 'reflog', 'show', '--format=%H', 'HEAD']))
  // An empty or unread reflog (expired, or turned off) proves nothing.
  if (head === null || log === null || log === '') return false
  return log.split('\n').every(sha => sha === head)
}

/**
 * Whether HEAD is on the head the origin keeps for pull request `pr` (`refs/pull/<n>/head`, which a merge
 * or a deleted branch leaves in place): that head, or one that holds it. Null when it cannot be read; the origin's
 * head is fetched first, since no ref holds it here.
 */
export async function inPullHead(run: FactsRun, pr: string): Promise<boolean | null> {
  const head = lineOf(await run(['git', 'rev-parse', 'HEAD']))
  const remote = lineOf(await run(['git', 'ls-remote', 'origin', `refs/pull/${pr}/head`]))
  if (head === null || remote === null) return null
  const tip = remote.split(/\s/)[0] ?? ''
  if (tip === head) return true
  if (tip === '') return false
  const fetched = await run(['git', 'fetch', '--quiet', 'origin', `refs/pull/${pr}/head`])
  if (fetched === null || fetched.exitCode !== 0) return null
  const held = await run(['git', 'merge-base', '--is-ancestor', 'HEAD', tip])
  if (held === null) return null
  // Exit 1 is « not an ancestor »; any other failure is a read that did not happen.
  return held.exitCode === 0 ? true : held.exitCode === 1 ? false : null
}
