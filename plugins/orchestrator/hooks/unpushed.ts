// hooks/unpushed.ts
// Whether a checkout's commits are on its remote, as the delivery's facts line (relay.ts) and the close of an
// agent (close-agent.ts) both read it.
import type { FactsRun } from './relay.ts'

/** The file `workspace.sh pin --pr` writes in a pin's own git directory: the number of the pull request it reviews. */
export const PIN_PR_FILE = 'workspace-pr'

/** What a run that succeeded printed, trimmed; null when it failed or did not run. */
export const lineOf = (done: Awaited<ReturnType<FactsRun>>): string | null => (done && done.exitCode === 0 ? String(done.stdout ?? '').trim() : null)

/*
 * The commits of HEAD that no remote holds, in the checkout `run` runs in, given `count`, those git counts on no
 * remote-tracking ref; null unread. A pin of a pull request may have no such ref for its head: `pin --pr` fetches it
 * to FETCH_HEAD alone. So a pin that counts some asks the origin for its pull request's head, and counts none when
 * that head is HEAD.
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
  const head = lineOf(await run(['git', 'rev-parse', 'HEAD']))
  const remote = lineOf(await run(['git', 'ls-remote', 'origin', `refs/pull/${pr}/head`]))
  if (head === null || remote === null) return null
  return remote.split(/\s/)[0] === head ? 0 : count
}
