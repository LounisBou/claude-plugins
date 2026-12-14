// hooks/closed-delivery.ts
// The sessions closed on their delivery (delivered.ts), one file each in the store, since what such a session was is read
// from its own files no longer: while it is resumable its pull request, at the head delivered, is not unattended
// (unattended.ts), and a delivery nobody judged still holds a succession while that head stands open, not Ready
// (succession-quiet.ts). A session resumed forgets its file.
import { READY_LABEL } from '../core/pr-ledger.ts'
import { withLockOver, writeAtomicOver } from '../core/store-io.ts'
import type { FsEntry, Host } from './host.ts'
import { CHILD_CWD, storeIo } from './module-io.ts'
import { readPrFile } from './pr-file.ts'
import { storeOf } from './supervision.ts'

/** How long a closed session is resumed: the launcher's default (ORCHESTRATOR_RESUME_WITHIN). */
export const RESUMABLE_MS = 60 * 60 * 1000

/**
 * `orchestration`: the one that closed it, so its successor reads it; `unanswered`: the delivery's instant, null once
 * answered; `head`: the head delivered; `at`: when it was closed.
 */
export type ClosedDelivery = { session: string; agent: string; orchestration: string | null; unanswered: string | null; head: string; at: string }

async function dirOf($: Host<'env'>): Promise<string> {
  return `${await storeOf($)}/closed-delivered`
}

export async function keepClosed($: Host<'env' | 'fs' | 'process' | 'clock'>, one: ClosedDelivery): Promise<void> {
  const io = storeIo($)
  const path = `${await dirOf($)}/${one.session}`
  await withLockOver(io, path, () => writeAtomicOver(io, path, `${JSON.stringify(one)}\n`))
}

/** The sessions the orchestration closed on their delivery; a file that is none is left out. */
export async function closedDeliveries($: Host<'env' | 'fs'>, orchestration: string | null): Promise<ClosedDelivery[]> {
  const dir = await dirOf($)
  const found: ClosedDelivery[] = []
  for (const entry of await $.fs.list(dir).catch((): FsEntry[] => [])) {
    try {
      const read = JSON.parse(String(await $.fs.read(`${dir}/${entry.name}`))) as Partial<Record<keyof ClosedDelivery, unknown>>
      const { session, agent, unanswered, head, at } = read
      if (typeof session !== 'string' || typeof agent !== 'string' || typeof head !== 'string' || typeof at !== 'string' || read.orchestration !== orchestration) continue
      found.push({ session, agent, orchestration, unanswered: typeof unanswered === 'string' ? unanswered : null, head, at })
    } catch {
      continue
    }
  }
  return found
}

/*
 * Whether a head delivered at `since` may still stand open: false only on a reading of the machine's pull request file
 * made since that holds no open pull request at that head (merged, closed, or moved on); a refresh that failed keeps
 * that reading and its instant. A head the file holds is judged by its pull request alone, whatever repository the file
 * reads in part; a head it does not hold may be in a repository it could not read, which holds it. A repository the
 * forge says is gone is not unread: it holds nothing.
 * Nor does a pull request the gate put Ready at that head: judged, or in the light lane, where no verdict is ever due.
 */
export async function standsOpen($: Host<'env' | 'fs'>, head: string, since: number): Promise<boolean> {
  const file = await readPrFile($)
  if (file === undefined || !(Date.parse(file.at ?? '') > since)) return true
  const at = file.prs.filter(pr => pr.sha === head)
  if (at.length === 0) return file.unread.length > 0
  return at.some(pr => pr.state === 'OPEN' && !pr.labels.includes(READY_LABEL))
}

export async function forgetClosed($: Host<'env' | 'fs' | 'process'>, session: string): Promise<void> {
  const path = `${await dirOf($)}/${session}`
  if (await $.fs.exists(path)) await $.process.run(['rm', '-f', path], { timeoutMs: 5000, cwd: CHILD_CWD })
}
