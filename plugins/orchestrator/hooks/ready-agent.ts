// hooks/ready-agent.ts
// What says an agent is done with a Ready pull request, read from the artifact (the label at the pull
// request's head), so any reader that learns of it late, the module's tick of a fresh session or the
// takeover's print, names the same agents done. Pure: the reading of the files is the caller's.
import { everyAgentOf, prKey, READY_LABEL, type LedgerLine } from '../core/pr-ledger.ts'
import type { FilePr } from './pr-file-format.ts'

/** The head (sha) each open pull request carries Ready at, by `<repo>#<n>`. */
export function readyHeadsOf(prs: readonly FilePr[]): Map<string, string> {
  const heads = new Map<string, string>()
  for (const pr of prs) {
    if (pr.state === 'OPEN' && pr.labels.some(name => name.trim().toLowerCase() === READY_LABEL.toLowerCase())) heads.set(prKey(pr.repo, pr.pr), pr.sha)
  }
  return heads
}

/** The pull requests an agent still holds besides its Ready ones: its other lines that name it, whatever their status, parked included, among `kept` (the lines still open), each once. */
export function holdsOf(kept: readonly LedgerLine[], isAgent: (agent: string) => boolean, isReady: (key: string) => boolean): string[] {
  return [...new Set(kept.filter(other => everyAgentOf(other).some(isAgent) && !isReady(prKey(other.repo, other.pr))).map(other => prKey(other.repo, other.pr)))]
}

/*
 * The line a pull request of the orchestration that became Ready, merged or closed tells of its agent: done, and closed
 * by the module once the line is delivered (close-agent.ts), its session kept to resume it; left open, with the fact
 * that keeps it open (`open`), or until it is done (`waits`); or still holding another pull request or row (`holds`),
 * to be told. `releases`, the rows its close is to take its name off, said released once they are (releasedText). `what` is
 * what the pull request did.
 */
export function agentLine(a: { key: string; what: string; agent: string; session?: string | undefined; holds?: readonly string[]; releases?: readonly string[] | undefined; open?: string; waits?: string }): string {
  const head = `[module] ${a.key} ${a.what}: its worker ${a.agent}`
  const holds = a.holds ?? []
  if (holds.length > 0) return `${head} still holds ${holds.join(', ')}; tell it.`
  if (a.open !== undefined) return `${head} left open: ${a.open}.`
  if (a.waits !== undefined) return `${head} left open until it is done and idle (${a.waits}).`
  const releases = a.releases === undefined || a.releases.length === 0 ? '' : `; once closed it releases ${a.releases.join(', ')}`
  return `${head} is done: the module closes it now (session ${a.session ?? '?'}, resumable within the hour)${releases}.`
}

/** What is said of rows once a closed worker's name is off them. */
export function releasedText(rows: readonly string[]): string {
  return `released ${rows.join(', ')}: put whoever runs each on it`
}

/** What a Ready pull request of a repository in auto-merge adds to its line: the merge is the orchestrator's own. */
export function mergeNowLine(key: string): string {
  return `${key} is in an auto-merge repository: merge it now yourself (pr-ready if it is a draft, then pr-merge), without asking the operator.`
}

/** The line a close that failed after its wake tells at the next tick. */
export function closeFailedLine(agent: string, key: string, why: string): string {
  return `[module] ${agent} (${key}): ${why}.`
}
