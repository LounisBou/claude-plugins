// hooks/own-readiness.ts
// What an open pull request of the orchestration misses that only its orchestrator can give: the review
// round to launch, the E2E to record, the norms and the light CI's tests records, as github's reconciler
// kept them for the head (core's pr-reconcile.ts, `missing`; a local read, no forge call). A pull request
// no agent works on, that waits on the operator's gesture only on its line's word (never Ready, never
// On Hold, never in conflict), is the orchestrator's own work: its turn does not end (guards.ts), its
// operator wait is refused (wait.ts) and the tick wakes it (ledger.ts, `prWake`) while one of those
// records is missing. Seen 2026-12-02 (row 729): a delivery filed « waiting for the operator's test »
// lacked its review and its E2E, and its orchestrator idled 25 minutes until he asked why it was not Ready.
import { parseReconcile, reconcilePath } from '../core/pr-reconcile.ts'
import { prKey } from '../core/pr-ledger.ts'
import type { Host } from './host.ts'
import { configDir } from './module-io.ts'
import { readOr, type Reading } from './unattended.ts'

type Held = Host<'env' | 'fs'>

// The gate's conditions the orchestrator's own work fills, as the reconciler words them (`review: no record at <head>`).
// CI is not among them: it fails or runs on its own, and a failure is told by its own line.
const OWN_CONDITION = /^(review|e2e|norms|tests):/

/** An open pull request of the orchestration, its head, and what it misses of its orchestrator's own. */
export type OwnMissing = { readonly repo: string; readonly pr: number; readonly head: string; readonly missing: readonly string[] }

/** The pull requests of the reading that nobody works on and that miss records the orchestrator owes, at the head the forge lists. */
export async function ownMissing($: Held, reading: Reading): Promise<OwnMissing[]> {
  const config = await configDir($)
  const found: OwnMissing[] = []
  for (const u of reading.list) {
    if (u.conflict === true || (u.waits !== undefined && u.waits.why !== 'record')) continue
    const head = reading.forge.get(prKey(u.repo, u.pr))?.sha.toLowerCase()
    const kept = parseReconcile(await readOr($, reconcilePath(config, u.repo, u.pr)))
    // A reading of another head says nothing of this one: it waits for the reconciler's next.
    if (kept === undefined || head === undefined || kept.head !== head) continue
    const missing = kept.missing.filter(condition => OWN_CONDITION.test(condition))
    if (missing.length > 0) found.push({ repo: u.repo, pr: u.pr, head, missing })
  }
  return found
}

const named = (found: readonly OwnMissing[]): string =>
  found.map(one => `${prKey(one.repo, one.pr)} at ${one.head.slice(0, 7)} (${one.missing.join('; ')})`).join(', ')

const YOURS = 'These records are yours to give, not the operator\'s: launch the review round and record the E2E now (references/review-round.md).'

/** The line the tick wakes the orchestrator with, once per head. */
export const ownMissingLine = (one: OwnMissing): string =>
  `[module] ${prKey(one.repo, one.pr)} lacks ${one.missing.join('; ')} at ${one.head.slice(0, 7)}. ${YOURS} It does not wait for him before it has them.`

/** The key the line is told under: once per head. */
export const ownMissingKey = (one: OwnMissing): string => `${prKey(one.repo, one.pr)} own-missing ${one.head}`

/** What holds the turn's end once. */
export const ownMissingBlock = (found: readonly OwnMissing[]): string =>
  `Do not end this turn: ${named(found)} miss what only you give. ${YOURS}`

/** What refuses an operator wait; null when nothing is owed. */
export async function ownRefusal($: Held, reading: Reading | null): Promise<string | null> {
  const found = reading === null ? [] : await ownMissing($, reading)
  return found.length === 0 ? null : `An operator wait cannot park ${named(found)}. ${YOURS}`
}
