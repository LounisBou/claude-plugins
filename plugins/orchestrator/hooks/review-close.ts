// hooks/review-close.ts
// The close of a review session once its round's verdict is recorded. A round's review session is
// found on facts, as an implementer's row is (row-owner.ts): the launch script of an agent names its
// brief, and the review brief (`review-brief.sh`) names the project, the pull request and the head
// it reads. The verdict (review.ts) names the same three: the sessions whose brief reads that round
// are owed a close, kept here for the module's tick (ledger.ts prWake), which closes each one the
// way it closes an agent at Ready, once its host is idle (never mid-turn) and its pin clean. The
// next round of a pull request is a fresh session on a fresh brief, so the closed one is never needed again.
// A review session another session than an orchestrator launched (implement's /implement:review) has no orchestrator's
// tick to close it, and nobody to tell: its verdict is kept for the session that launched it (askerOf), handed to it with
// the review's report when the turn that recorded it ends, and the review session then ends itself (handOver).
import { CHAINS_DIR, chainTtyOf, parseChain } from '../core/chain-entries.ts'
import { isStale, livePids, livePidsArgv, parseSessionRow, REFERENCED, sessionKey, storeOf, type SessionRow } from './supervision.ts'
import { briefOfLaunch, newestLaunch } from './row-owner.ts'
import { messageOf, type FsEntry, type Host } from './host.ts'
import { CHILD_CWD, dataDir, logLine, stateDir } from './module-io.ts'
import { isRound, readingOf, type Reading, type Round } from './review-reading.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process'>

/** A review session whose close is owed: it is the one of a round whose verdict is recorded; its cost goes on `cost`, the row the verdict counted. */
export type Owed = { session: string; agent: string; round: string; at: number; cost?: { record: string; row: number } | undefined }

/** How long a close stays owed: a session busy or gone for longer than this is let be. */
export const OWED_MS = 60 * 60 * 1000

// What the module owes, by session of the orchestrator then agent: held in memory as the merges the session made itself are (ledger.ts).
const owed = new Map<string, Owed>()

const keyOf = (session: string, agent: string, round: string): string => `${session} ${agent} ${round}`

/** The round as a line names it: `owner/name#7 0123456`. */
export const roundText = (round: Round): string => `${round.repo}#${round.pr} ${round.head.slice(0, 7)}`

/** The closes owed by the orchestrator session `session`. */
export const owedOf = (session: string): Owed[] => [...owed.values()].filter(one => one.session === session)

/** Whether any close is owed by the session: its tick keeps running while one is. */
export const hasOwed = (session: string): boolean => owedOf(session).length > 0

/** A close done or given up. */
export const settleOwed = (one: Owed): void => void owed.delete(keyOf(one.session, one.agent, one.round))

async function readOf($: Held, path: string): Promise<string> {
  try {
    return String(await $.fs.read(path))
  } catch {
    return ''
  }
}

async function listOf($: Held, dir: string): Promise<FsEntry[]> {
  try {
    return await $.fs.list(dir)
  } catch {
    return []
  }
}

/** What the newest launch of `agent` among `files` (the launcher's prompts directory) reads, when its brief is a review brief; null otherwise. */
export async function readingOfAgent(agent: string, prompts: string, files: readonly string[], read: (path: string) => Promise<string>): Promise<Reading | null> {
  const launch = newestLaunch(files, agent)
  const brief = launch === undefined ? undefined : briefOfLaunch(await read(`${prompts}/${launch}`))
  return brief === undefined ? null : readingOf(await read(brief))
}

/** The agents (names without their reference) whose launch brief is a review brief of the pull request, each with what it reads. */
export async function reviewersOf($: Held, pr: number): Promise<{ agent: string; read: Reading }[]> {
  const store = await storeOf($)
  const prompts = `${await stateDir($)}/prompts`
  const files = (await listOf($, prompts)).map(entry => entry.name)
  const found = new Map<string, Reading>()
  for (const entry of await listOf($, `${store}/sessions`)) {
    if (entry.kind !== 'file' || entry.name.includes('.tmp-')) continue
    const held = parseSessionRow(await readOf($, `${store}/sessions/${entry.name}`))
    const agent = (held?.name ?? '').replace(REFERENCED, '').trim()
    if (held?.role !== 'worker' || agent === '' || found.has(agent)) continue
    const read = await readingOfAgent(agent, prompts, files, path => readOf($, path))
    if (read !== null && read.pr === pr) found.set(agent, read)
  }
  return [...found].map(([agent, read]) => ({ agent, read }))
}

/**
 * The verdict is recorded: the review sessions of the round are owed a close, and the line the verdict's
 * answer carries says them; null when the round has none (a pass read by the orchestrator alone, a session
 * closed already); one with a review session of the pull request and none owed says why in the log. `round`
 * reads the repository and the head where the verdict was recorded, asked only once a review session of the
 * pull request is found. Nothing here refuses the verdict: a failure is a log line.
 */
export async function oweRound($: Held, input: { session: string; pr: number; round: () => Promise<Omit<Round, 'pr'> | null>; cost?: { record: string; row: number } | undefined }, now: number = Date.now()): Promise<string | null> {
  const none = async (why: string): Promise<null> => {
    await logLine($, 'review', `no review session of ${input.pr} owed a close: ${why}`).catch(() => undefined)
    return null
  }
  try {
    const found = await reviewersOf($, input.pr)
    // No review session at all is the ordinary verdict of a round the orchestrator read alone: nothing to say.
    if (found.length === 0) return null
    const where = await input.round()
    if (where === null) return await none('the repository or head of the verdict not read')
    const round = { ...where, pr: input.pr }
    const agents = found.filter(one => isRound(one.read, round)).map(one => one.agent)
    if (agents.length === 0) return await none(`none reads ${roundText(round)}`)
    const text = roundText(round)
    for (const agent of agents) owed.set(keyOf(input.session, agent, text), { session: input.session, agent, round: text, at: now, cost: input.cost })
    return `review session of ${text}: ${agents.join(', ')} is closed by the module once its turn ends.`
  } catch (err) {
    await logLine($, 'review', `the review session of ${input.pr} not found: ${messageOf(err)}`).catch(() => undefined)
    return null
  }
}

// ---- a review session launched by a session that is no orchestrator ----

/** The session that asked for a review: the one that launched its review session. */
export type Asker = { session: string; name: string }

/** A verdict kept for the session that asked: its line, the tool's answer (the record and the gate), the findings kept. */
export type Handing = { asker: Asker; head: string; said: string; kept: readonly string[] }

/** A report past this many characters is cut, and the cut is said. */
export const REPORT_CAP = 8000

// The verdicts kept, by review session: held in memory as the closes owed are, for the turn that recorded them.
const handing = new Map<string, Handing>()

/** The verdict the review session `session` recorded is kept for the session that asked, until its turn ends. */
export const keepVerdict = (session: string, kept: Handing): void => void handing.set(session, kept)

/** The verdict kept for the review session, if any. */
export const keptVerdict = (session: string): Handing | undefined => handing.get(session)

/**
 * The live session that launched the session `session`: a chain names the session's tty, and the chain's own tty and the
 * entry's owner are those of that session's row (a tty is recycled and a chain outlives its sessions, so the owner is
 * read too); of several, the chain written last. Null when none did, and when the one that did is an orchestrator: an
 * orchestration tells and closes its own.
 */
export async function askerOf($: Held, session: string, now: number = Date.now()): Promise<Asker | null> {
  const store = await storeOf($)
  const tty = parseSessionRow(await readOf($, `${store}/${sessionKey(session)}`))?.tty
  if (!tty) return null
  const rows: [string, SessionRow][] = []
  for (const entry of await listOf($, `${store}/sessions`)) {
    if (entry.kind !== 'file' || entry.name.includes('.tmp-')) continue
    const row = parseSessionRow(await readOf($, `${store}/sessions/${entry.name}`))
    if (row?.tty && row.chain_owner) rows.push([entry.name, row])
  }
  const argv = livePidsArgv(rows.map(([, row]) => String(row.pid ?? '')))
  const alive = argv ? livePids(await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)) : null
  const live = rows.filter(([, row]) => !isStale(row, now, alive))
  const dir = `${await dataDir($)}/${CHAINS_DIR}`
  let found: { at: number; session: string; row: SessionRow } | null = null
  for (const chain of await listOf($, dir)) {
    const owner = chain.kind === 'file' ? chainTtyOf(chain.name) : undefined
    const at = chain.mtimeMs ?? 0
    if (owner === undefined || (found !== null && at < found.at)) continue
    const owners = parseChain(await readOf($, `${dir}/${chain.name}`)).filter(entry => entry.tty === tty && entry.owner !== '').map(entry => entry.owner)
    const holder = live.find(([, row]) => row.tty === owner && owners.includes(row.chain_owner ?? ''))
    if (holder !== undefined) found = { at, session: holder[0], row: holder[1] }
  }
  if (found === null || found.row.role === 'orchestrator' || !found.row.name) return null
  return { session: found.session, name: found.row.name.replace(REFERENCED, '').trim() }
}

/** What the session that asked is told: the verdict's line, the tool's answer, then the review's report, else the findings kept. */
export function handedText(kept: Handing, report: string): string {
  const said = report.trim()
  const cut = said.length > REPORT_CAP ? `${said.slice(0, REPORT_CAP)}\n[cut at ${REPORT_CAP} of ${said.length} characters]` : said
  return [kept.head, kept.said, ...(cut === '' ? kept.kept : ['', cut])].join('\n')
}

/**
 * The end of the review session's turn: the verdict it recorded in it is handed to the session that asked, with the turn's
 * answer, its report; once that session holds it, the review session ends itself (the host's own exit, run once it is idle),
 * unless the operator interrupted the turn. One not delivered is left open, as before, and the log says why. What was done.
 */
export async function handOver($: Held & Host<'session' | 'command'>, session: string, report: string, aborted: boolean): Promise<'none' | 'handed' | 'undelivered'> {
  const kept = handing.get(session)
  if (kept === undefined) return 'none'
  handing.delete(session)
  const sent = await $.session.send({ to: { sessionId: kept.asker.session }, text: handedText(kept, report) })
    .catch((err: unknown) => ({ isDelivered: false as const, reason: messageOf(err) }))
  if (!sent.isDelivered) {
    await logLine($, 'review', `verdict not handed to ${kept.asker.name} (session ${kept.asker.session}): ${sent.reason}; this review session stays open`)
    return 'undelivered'
  }
  await logLine($, 'review', `verdict handed to ${kept.asker.name} (session ${kept.asker.session})${aborted ? '; the turn was interrupted, this review session stays open' : '; this review session ends'}`)
  if (!aborted) $.command.run({ command: 'exit' }).catch((err: unknown) => logLine($, 'review', `exit after the verdict failed: ${messageOf(err)}`))
  return 'handed'
}
