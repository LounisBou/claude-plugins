// hooks/closed-delivery.ts
// The sessions closed on their delivery (delivered.ts), one file each in the store, since what such a session was is read
// from its own files no longer: its pull request is not unattended (unattended.ts), and a delivery nobody judged still
// holds a succession (succession-quiet.ts). A session resumed forgets its file.
import { withLockOver, writeAtomicOver } from '../core/store-io.ts'
import type { FsEntry, Host } from './host.ts'
import { storeIo } from './module-io.ts'
import { storeOf } from './supervision.ts'

/** `orchestration`: the one that closed it, so its successor reads it; `unanswered`: the delivery's instant, null once answered. */
export type ClosedDelivery = { session: string; agent: string; orchestration: string | null; unanswered: string | null }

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
      const { session, agent, unanswered } = read
      if (typeof session !== 'string' || typeof agent !== 'string' || read.orchestration !== orchestration) continue
      found.push({ session, agent, orchestration, unanswered: typeof unanswered === 'string' ? unanswered : null })
    } catch {
      continue
    }
  }
  return found
}

export async function forgetClosed($: Host<'env' | 'fs' | 'process'>, session: string): Promise<void> {
  const path = `${await dirOf($)}/${session}`
  if (await $.fs.exists(path)) await $.process.run(['rm', '-f', path], { timeoutMs: 5000 })
}
