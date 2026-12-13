// hooks/succession-quiet.ts
// No successor starts while a delivery of this orchestrator's agents waits for its verdict. The state
// is read where it is: an agent's wait file holds `unanswered` from its turn ending on done, while
// the line is still on its way too, through its later turns, until its orchestrator's message
// (supervision.ts answerDelivery); a wait file without that field says `delivered` until the next
// turn. A verdict is the one dated on the agent's row, or, for a review session, which stands on no
// row, on the head its brief reads (dispatch-record.sh verdict). A delivery whose head is known is
// judged too by a review verdict the gate recorded there since (core's pr-record.ts), its row written
// or not: a row takes only a verdict on a head another session posted one on. So the refusal ends
// with a verdict, a message or the agent's close; the delivery of a session closed on it ends with a
// verdict, with a review record of its own at its head, whenever written, with a row of its agent or
// listing it closed since, or with its head Ready or standing open no longer (closed-delivery.ts). An
// agent still in the turn that will deliver is not read: only that turn's last text says it delivers,
// and until then the host's record says `busy`, as for any work. It stops no turn: the gate's
// reminder goes on, and the hard limit stays the host's. A state that is there and cannot be read
// holds nothing, said in the log: a succession is never held on it.
// Nor does a delivery whose launch script or brief is unread or gone: it may be a review session's.
import { chainAgents, answerDelivery, parseWaitRecord, readNoted, REFERENCED, selfOf, storeOf, waitKey, type Unread } from './supervision.ts'
import { closedDeliveries, standsOpen } from './closed-delivery.ts'
import { chainOwner, isDegradedPass, isOwnRecord, isSuccessorSpawn, orchestrationOf, ownerOf, withDeadline } from './stop-gate.ts'
import { projectRecords } from './unattended.ts'
import { readingOfAgent } from './review-close.ts'
import { isAgent } from './row-owner.ts'
import { refreshPrFile } from './pr-file.ts'
import { recordsRegistryPath } from '../core/orchestration.ts'
import { isLedgerMarked } from '../core/pr-ledger.ts'
import { parsePrRecord } from '../core/pr-record.ts'
import { roleOf } from '../core/names.ts'
import { fieldsOf, messageOf, type FsEntry, type Host, type On } from './host.ts'
import { configDir, dataDir, logLine, prRecordsRoot, stateDir } from './module-io.ts'

type Held = Host<'clock' | 'plugin' | 'env' | 'fs' | 'process' | 'session'>

// The bound on the reads, inside the hook's own: past it the successor starts.
const READ_BOUND_MS = 5000
// The part of it the pull request file's refresh may take: past it the file is read as it stands.
const REFRESH_BOUND_MS = 3000

const REFUSED = 'succession refused: '

/** The refusal's line: whose deliveries wait, and what ends the wait. */
// It offers no close: offered one (seen 2026-12-01), an orchestrator closed three agents whose deliveries waited and
// handed over 43 s after the first refusal, none of them judged.
export function refusalText(live: readonly string[], gone: readonly string[]): string {
  const said: string[] = []
  if (live.length > 0) said.push(`no verdict or reply yet on the delivery of ${live.join(', ')}. The succession goes after it: record the verdict (\`review\` with record and row: the worker's row, for a review session the row it reviewed), or answer it with SendMessage on what it delivered, then spawn again. Closing an agent to pass leaves its delivery unjudged to your successor: judge it first.`)
  // A rotation writes nothing the guard reads: what it pushes does.
  if (gone.length > 0) said.push(`no verdict yet on the delivery of ${gone.join(', ')}, and that worker no longer exists (closed, or dead in a crash): no message reaches it. Take its row over with a rotation (brief.sh rotation): the wait ends once its pull request is Ready, or at a new head (or merged, or closed), or on a review verdict the review tool records at its head. Then spawn again. A new head is seen once the machine's pull request file is a minute old: if the refusal came right after the push, spawn again a minute later.`)
  return REFUSED + said.join(' ')
}

/** Whether a deny is this guard's. */
export const isQuietRefusal = (deny: string): boolean => deny.startsWith(REFUSED)

/**
 * A delivery waiting: whose, since when (ms), the head it reviewed when it is a review session's, or the one delivered
 * when its session is closed (`gone`, that session).
 */
type Delivery = { agent: string; since: number; head?: string | undefined; gone?: string }

// One commit named twice, in full or short.
const sameCommit = (a: string, b: string): boolean => a !== '' && (a.startsWith(b) || b.startsWith(a))

/**
 * Whether a record's text judges the delivery at its instant or after, to the second the record stamps: a dated verdict,
 * or, for a session closed on it, a row closed that names its agent or lists the session, a rotation having renamed it
 * (a delivery with no pull request takes no verdict).
 */
export function judgedSince(text: string, { agent, since, head, gone }: Delivery): boolean {
  const second = since - (since % 1000)
  return text.split('\n').some(line => {
    let row: Record<string, unknown> | undefined
    try {
      row = fieldsOf(JSON.parse(line))
    } catch {
      return false
    }
    if (row === undefined || isLedgerMarked(row)) return false
    if (gone !== undefined && row['state'] === 'closed' && Date.parse(String(row['closed'])) >= second
      && (isAgent(row['agent'], agent) || (Array.isArray(row['sessions']) && row['sessions'].includes(gone)))) return true
    const verdict = fieldsOf(fieldsOf(row['review'])?.['verdict'])
    const at = verdict?.['at']
    if (typeof at !== 'string' || !(Date.parse(at) >= second)) return false
    return isAgent(row['agent'], agent) || (head !== undefined && sameCommit(String(verdict?.['head'] ?? '').toLowerCase(), head))
  })
}

// Whether the pull request records hold a review verdict at `head` (either side may abbreviate it), in
// any repository, written at the delivery's instant or after, to the second a record stamps, or by the
// closed session `own` itself, which records before the turn that delivers ends.
async function recordedSince($: Held, head: string, since: number, own?: string): Promise<boolean> {
  const names = async (dir: string) => (await $.fs.list(dir).catch((): FsEntry[] => [])).map(entry => entry.name)
  const root = await prRecordsRoot($, await configDir($))
  for (const owner of await names(root)) {
    for (const repo of await names(`${root}/${owner}`)) {
      const dir = `${root}/${owner}/${repo}`
      for (const at of (await names(dir)).filter(at => sameCommit(at.toLowerCase(), head))) {
        for (const file of await names(`${dir}/${at}`)) {
          let record
          try {
            record = parsePrRecord(JSON.parse(String(await $.fs.read(`${dir}/${at}/${file}`))))
          } catch {
            continue
          }
          if (record?.kind === 'review' && (record.session === own || Date.parse(record.at) >= since - (since % 1000))) return true
        }
      }
    }
  }
  return false
}

// The text of `path`, null when it is not there; one that is there and unread throws.
async function readIfThere($: Held, path: string): Promise<string | null> {
  try {
    return String(await $.fs.read(path))
  } catch (err) {
    if (await $.fs.exists(path)) throw new Error(`${path}: ${messageOf(err)}`)
    return null
  }
}

// The texts of the records the orchestration `own` holds. Verdicts that cannot all be read are
// unknown, never absent: it throws, as it does when there is no record to read.
async function recordTexts($: Held, sessionId: string, own: string | null): Promise<string[]> {
  const state = await dataDir($)
  await readIfThere($, recordsRegistryPath(state, sessionId))
  const texts: string[] = []
  for (const path of await projectRecords($, state, sessionId, own)) {
    if (!isOwnRecord(ownerOf(await readIfThere($, `${path}.owner`) ?? ''), own)) continue
    const text = await readIfThere($, path)
    if (text !== null) texts.push(text)
  }
  if (texts.length === 0) throw new Error('no dispatch record could be read')
  return texts
}

// The delivery of one agent that waits, or null; what it cannot read is told to `unread`.
async function deliveryWaiting($: Held, sessionId: string, agent: string, unread: Unread): Promise<Delivery | null> {
  const path = `${await storeOf($)}/${waitKey(sessionId)}`
  const text = await readNoted($, path, unread)
  const wait = parseWaitRecord(text)
  if (wait === null) {
    if (text !== '') unread(`${path}: no wait record`)
    return null
  }
  if (typeof wait.unanswered === 'string') return { agent, since: Date.parse(wait.unanswered) }
  if (wait.unanswered === null || wait.waiting !== 'delivered') return null
  // A wait file without the field was last written by the delivery's turn end.
  return { agent, since: (await $.fs.stat(path)).mtimeMs ?? Infinity }
}

// The head `agent` reviewed, when its launch brief is a review brief; a file it names that is unread
// or not there is told to `unread`.
async function reviewedHead($: Held, agent: string, unread: Unread): Promise<string | undefined> {
  const prompts = `${await stateDir($)}/prompts`
  const files = (await $.fs.list(prompts).catch(async (err: unknown) => {
    if (await $.fs.exists(prompts)) unread(`${prompts}: ${messageOf(err)}`)
    return []
  })).map(entry => entry.name)
  return (await readingOfAgent(agent.replace(REFERENCED, '').trim(), prompts, files, async path => {
    const text = await readNoted($, path, unread)
    if (text === '' && !(await $.fs.exists(path).catch(() => true))) unread(`${path}: not there`)
    return text
  }))?.head
}

// The agents of the orchestrator `sessionId` whose delivery has no verdict and no reply; none for
// any other session.
async function unjudged($: Held, sessionId: string, unread: Unread): Promise<Delivery[]> {
  const { name, tty, late } = await selfOf($, sessionId)
  if (name === null && late) throw new Error('this session\'s name was not read in time')
  if (name === null || roleOf(name) !== 'orchestrator') return []
  const owner = await chainOwner($)
  if (!tty || !owner) throw new Error(`the workers of ${name} cannot be listed: no ${tty ? 'chain owner' : 'tty'}`)
  const delivered: Delivery[] = []
  const agents = await chainAgents($, tty, owner, null, unread)
  for (const agent of agents) {
    const found = await deliveryWaiting($, agent.sessionId, agent.name ?? agent.sessionId, unread)
    if (found === null) continue
    let blind = false
    const head = await reviewedHead($, found.agent, what => { blind = true; unread(what) })
    // Whether it reviewed is not known: nothing is held on it.
    if (!blind) delivered.push({ ...found, head })
  }
  // One closed on its delivery is read in the store, until it runs again.
  const gone = (await closedDeliveries($, orchestrationOf(name))).filter(closed => !agents.some(agent => agent.sessionId === closed.session))
  // A head may have moved since the file's last reading: it is read again first, when older than its interval.
  if (gone.some(closed => closed.unanswered !== null)) await withDeadline(refreshPrFile($), REFRESH_BOUND_MS)
  for (const closed of gone) {
    if (closed.unanswered === null) continue
    const since = Date.parse(closed.unanswered)
    if (await standsOpen($, closed.head, since)) delivered.push({ agent: closed.agent, since, head: closed.head, gone: closed.session })
  }
  if (delivered.length === 0) return []
  const records = await recordTexts($, sessionId, orchestrationOf(name))
  const waiting: Delivery[] = []
  for (const one of delivered) {
    if (records.some(text => judgedSince(text, one))) continue
    if (one.head !== undefined && await recordedSince($, one.head, one.since, one.gone)) continue
    waiting.push(one)
  }
  return waiting
}

// Mounted after the guards: their hook on the spawn reads this refusal, and takes no hand-over from it.
export function register(on: On<Held>, boundMs: number = READ_BOUND_MS): void {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.agentId || !isSuccessorSpawn(String(e['command'] ?? ''))) return next(e)
    const unread: string[] = []
    try {
      const waiting = await withDeadline(unjudged($, await $.session.id(), what => { unread.push(what) }), boundMs)
      for (const what of unread) await logLine($, 'succession', `quiet check: unread, it holds nothing: ${what}`)
      if (isDegradedPass(waiting)) await logLine($, 'succession', `quiet check: not read within ${boundMs} ms: the successor starts`)
      else if (waiting.length > 0) return { deny: refusalText(waiting.filter(one => !one.gone).map(one => one.agent), waiting.filter(one => one.gone).map(one => one.agent)) }
    } catch (err) {
      await logLine($, 'succession', `quiet check: ${messageOf(err)}: the successor starts`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'succession', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // An agent's side: its orchestrator's message answers its delivery.
  on('session.receive', {}, async ($, e, next) => {
    try {
      await answerDelivery($, e)
    } catch (err) {
      await logLine($, 'succession', `delivery not marked answered: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'succession', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
