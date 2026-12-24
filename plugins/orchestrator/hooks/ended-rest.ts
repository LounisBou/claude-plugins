// hooks/ended-rest.ts
// The launched sessions that ended at rest (resting.ts), kept for whoever writes to one next: `ended-rest/<session>` in
// the store, written by the session as it ends itself, or by the supervising session that closed it. The line left for
// its holder's next prompt is read once; a SendMessage to its name, which the host answers with « no agent named », is
// completed from this record with what happened and how it is taken back. Removed by the session's own start when it
// is resumed, and past ENDED_KEPT_MS by the next one written.
import { withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { RESUMABLE_MS } from './closed-delivery.ts'
import { type FsEntry, type Host } from './host.ts'
import { CHILD_CWD, storeIo } from './module-io.ts'
import { storeOf } from './supervision.ts'

/** How long a record is kept: past it, a name is another agent's. */
export const ENDED_KEPT_MS = 24 * 60 * 60 * 1000

/**
 * `how`: by its own module (`ended itself`) or by a supervising session (`was closed`); `cwd`: its checkout, null when
 * unread; `holds`: what that checkout holds that no remote has, as its line said it; `since`: the end of its last turn,
 * which its resume is counted from; `at`: when it ended; `holder`: the live session that held it, null when none did.
 */
export type EndedRest = {
  session: string; name: string; how: 'ended itself' | 'was closed'; cwd: string | null; holds: string; since: number; at: string
  holder: { session: string; name: string } | null
}

async function dirOf($: Host<'env'>): Promise<string> {
  return `${await storeOf($)}/ended-rest`
}

const keyOf = (session: string): string => session.replace(/[^A-Za-z0-9._-]/g, '_')

function parseEnded(text: string): EndedRest | null {
  try {
    const read = JSON.parse(text) as Partial<Record<keyof EndedRest, unknown>>
    const { session, name, how, cwd, holds, since, at } = read
    if (typeof session !== 'string' || typeof name !== 'string' || (how !== 'ended itself' && how !== 'was closed') || typeof holds !== 'string') return null
    if (typeof since !== 'number' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null
    const holder = read.holder as { session?: unknown; name?: unknown } | null | undefined
    return {
      session, name, how, cwd: typeof cwd === 'string' ? cwd : null, holds, since, at,
      holder: holder && typeof holder.session === 'string' && typeof holder.name === 'string' ? { session: holder.session, name: holder.name } : null,
    }
  } catch {
    return null
  }
}

async function recordsOf($: Host<'env' | 'fs'>): Promise<EndedRest[]> {
  const dir = await dirOf($)
  const found: EndedRest[] = []
  for (const entry of await $.fs.list(dir).catch((): FsEntry[] => [])) {
    const one = parseEnded(String(await $.fs.read(`${dir}/${entry.name}`).catch(() => '')))
    if (one !== null) found.push(one)
  }
  return found
}

async function remove($: Host<'env' | 'fs' | 'process'>, session: string): Promise<void> {
  await $.process.run(['rm', '-f', `${await dirOf($)}/${keyOf(session)}`], { timeoutMs: 5000, cwd: CHILD_CWD })
}

/** Keeps the record of a session that ends at rest, and drops those past ENDED_KEPT_MS. */
export async function keepEnded($: Host<'env' | 'fs' | 'process' | 'clock'>, one: EndedRest): Promise<void> {
  const io = storeIo($)
  const path = `${await dirOf($)}/${keyOf(one.session)}`
  await withLockOver(io, path, () => writeAtomicOver(io, path, `${JSON.stringify(one)}\n`))
  const now = Date.parse(one.at)
  for (const old of await recordsOf($)) if (now - Date.parse(old.at) > ENDED_KEPT_MS) await remove($, old.session).catch(() => undefined)
}

/** The record of this session, removed: it runs again. True when there was one. */
export async function forgetEnded($: Host<'env' | 'fs' | 'process'>, session: string): Promise<boolean> {
  if (!await $.fs.exists(`${await dirOf($)}/${keyOf(session)}`)) return false
  await remove($, session)
  return true
}

/**
 * The session of that name that ended at rest last, within ENDED_KEPT_MS; null when none did. Two repositories name
 * their agents alike: the ones `sender` held come before any other session's.
 */
export async function endedNamed($: Host<'env' | 'fs'>, name: string, now: number, sender: string): Promise<EndedRest | null> {
  const named = (await recordsOf($)).filter(one => one.name === name && now - Date.parse(one.at) <= ENDED_KEPT_MS)
  const own = named.filter(one => one.holder?.session === sender)
  return (own.length > 0 ? own : named).reduce<EndedRest | null>((last, one) => (last === null || one.at > last.at ? one : last), null)
}

/** How a session ended at rest is taken back until `since + RESUMABLE_MS`, as its line says it. */
export const resumeText = (one: Pick<EndedRest, 'session' | 'name' | 'cwd' | 'since'>): string =>
  `until ${new Date(one.since + RESUMABLE_MS).toISOString()} the launcher's \`spawn --resume ${one.session} --dir "${one.cwd ?? '<its checkout>'}" --title "${one.name}"\` takes it back, past that a fresh agent`

/**
 * What a send to a name nobody carries is completed with, at `now`: what happened to the session of that name, then the
 * one thing to do. While the launcher still resumes it (`since + RESUMABLE_MS`), the command that takes it back with the
 * message; past that, a fresh agent and its checkout. A sender that did not hold it, while the session that did lives
 * (`held`), is told who holds it and no command: resumed by that sender it would pass under it in the chain.
 */
export function endedAnswer(one: EndedRest, now: number, held: boolean): string {
  const head = `[module] ${one.name} (session ${one.session}) ${one.how} at rest at ${one.at}, ${one.holds}`
  if (held && one.holder !== null) return `${head}; ${one.holder.name} holds it and takes it back.`
  if (now > one.since + RESUMABLE_MS) return `${head}; past the hour its conversation is resumed in: a fresh agent, in its checkout ${one.cwd ?? '(unread)'}, with this message in its brief.`
  return `${head}; the launcher's \`spawn --resume ${one.session} --dir "${one.cwd ?? '<its checkout>'}" --title "${one.name}" --prompt "<this message>"\` takes it back.`
}
