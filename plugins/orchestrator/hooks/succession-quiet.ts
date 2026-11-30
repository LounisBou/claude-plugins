// hooks/succession-quiet.ts
// No successor starts while a delivery of this orchestrator's agents waits for its verdict. The state
// is read where it already is: an agent's wait file says `delivered` from its turn ending on done,
// while the line is still on its way too, until its next turn starts, which a reply does
// (close-agent.ts reads the same); a verdict is the one dated on the agent's row
// (dispatch-record.sh verdict). So the refusal ends with a verdict, a reply or the agent's close.
// It stops no turn: the gate's reminder goes on, and the hard limit stays the host's. A state that
// cannot be read lets the successor start, said in the log: a succession is never held on it.
import { chainAgents, parseWaitRecord, selfOf, storeOf, waitKey } from './supervision.ts'
import { chainOwner, isDegradedPass, isOwnRecord, isSuccessorSpawn, orchestrationOf, ownerOf, withDeadline } from './stop-gate.ts'
import { projectRecords } from './unattended.ts'
import { isAgent } from './row-owner.ts'
import { isLedgerMarked } from '../core/pr-ledger.ts'
import { roleOf } from '../core/names.ts'
import { fieldsOf, messageOf, type Host, type On } from './host.ts'
import { dataDir, logLine } from './module-io.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session'>

// The bound on the reads, inside the hook's own: past it the successor starts.
const READ_BOUND_MS = 5000

const REFUSED = 'succession refused: '

/** The refusal's line: whose deliveries wait, and what ends the wait. */
export const refusalText = (agents: readonly string[]): string =>
  `${REFUSED}no verdict or reply yet on the delivery of ${agents.join(', ')}. The succession goes after it: record the verdict on the agent's row (\`review\` with record and row), answer it with SendMessage or close it, then spawn again.`

/** Whether a deny is this guard's. */
export const isQuietRefusal = (deny: string): boolean => deny.startsWith(REFUSED)

/** Whether a record's text dates a verdict on a row of `agent` at `since` (ms) or after, to the second the record stamps. */
export function judgedSince(text: string, agent: string, since: number): boolean {
  return text.split('\n').some(line => {
    let row: Record<string, unknown> | undefined
    try {
      row = fieldsOf(JSON.parse(line))
    } catch {
      return false
    }
    if (row === undefined || isLedgerMarked(row) || !isAgent(row['agent'], agent)) return false
    const at = fieldsOf(fieldsOf(row['review'])?.['verdict'])?.['at']
    return typeof at === 'string' && Date.parse(at) >= since - (since % 1000)
  })
}

// The texts of the records the orchestration `own` holds.
async function recordTexts($: Held, sessionId: string, own: string | null): Promise<string[]> {
  const texts: string[] = []
  for (const path of await projectRecords($, await dataDir($), sessionId, own)) {
    if (!isOwnRecord(ownerOf(String(await $.fs.read(`${path}.owner`).catch(() => ''))), own)) continue
    texts.push(String(await $.fs.read(path).catch(() => '')))
  }
  return texts
}

// The agents of the orchestrator `sessionId` whose delivery has no verdict and no reply; none for
// any other session.
async function unjudged($: Held, sessionId: string): Promise<string[]> {
  const { name, tty } = await selfOf($, sessionId)
  if (name === null || roleOf(name) !== 'orchestrator') return []
  const owner = await chainOwner($)
  if (!tty || !owner) throw new Error(`the agents of ${name} cannot be listed: no ${tty ? 'chain owner' : 'tty'}`)
  const delivered: { name: string; since: number }[] = []
  for (const agent of await chainAgents($, tty, owner)) {
    const path = `${await storeOf($)}/${waitKey(agent.sessionId)}`
    if (parseWaitRecord(String(await $.fs.read(path).catch(() => '')))?.waiting !== 'delivered') continue
    // The wait file was last written by the delivery's turn end: a verdict dated before it answers another one.
    delivered.push({ name: agent.name ?? agent.sessionId, since: (await $.fs.stat(path)).mtimeMs ?? Infinity })
  }
  if (delivered.length === 0) return []
  const records = await recordTexts($, sessionId, orchestrationOf(name))
  return delivered.filter(one => !records.some(text => judgedSince(text, one.name, one.since))).map(one => one.name)
}

// Mounted after the guards: their hook on the spawn reads this refusal, and takes no hand-over from it.
export function register(on: On<Held>): void {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.agentId || !isSuccessorSpawn(String(e['command'] ?? ''))) return next(e)
    try {
      const waiting = await withDeadline(unjudged($, await $.session.id()), READ_BOUND_MS)
      if (isDegradedPass(waiting)) await logLine($, 'succession', `quiet check: not read within ${READ_BOUND_MS} ms: the successor starts`)
      else if (waiting.length > 0) return { deny: refusalText(waiting) }
    } catch (err) {
      await logLine($, 'succession', `quiet check: ${messageOf(err)}: the successor starts`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'succession', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
