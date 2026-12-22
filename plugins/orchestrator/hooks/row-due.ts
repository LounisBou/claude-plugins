// hooks/row-due.ts
// An open row whose date falls writes nothing and ends no turn: an orchestrator at rest learnt of it at its next turn
// end only. The beat of resting.ts reads its records' dates and tells it, each row once a date; a busy one is told at
// its first reading at rest. A line the host drops is told again at the next reading.
import { atWord, rowsIn, subjectOf, untilOf } from '../core/pr-ledger.ts'
import { configDir, dataDir, logLine, writeAtomic } from './module-io.ts'
import { hostRecordOf } from './session-name.ts'
import { orchestrationOf } from './stop-gate.ts'
import { standingDown } from './succession-standing.ts'
import { dueKey, parseSessionRow, sessionKey, sessionNameOf, storeOf } from './supervision.ts'
import { linesOf, projectRecords, readOr } from './unattended.ts'
import type { Host } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt'>

/** Whether the host's record of the process says it is in a turn. */
export async function hostBusy($: Host<'env' | 'fs'>, pid: string): Promise<boolean> {
  return hostRecordOf(await readOr($, `${await configDir($)}/sessions/${pid}.json`))?.status === 'busy'
}

// One open row whose date has come: what it is told by, and its line.
type Due = { mark: string; path: string; line: string }

// The open rows of a record's text whose `until` date has come at `now`.
function dueRows(path: string, text: string, now: number): Due[] {
  return rowsIn(text).flatMap(row => {
    const { id, state, blocker, label, why, agent, deferred } = row
    if (typeof id !== 'number' || state !== 'open' || typeof blocker !== 'string') return []
    const at = untilOf(blocker)
    if (at === undefined || at > now) return []
    const said = typeof label === 'string' ? subjectOf(label) : ''
    const line = `- row ${id}${said === '' ? '' : ` « ${said} »`}, ${blocker}`
      + (typeof why === 'string' && why.trim() !== '' ? `: ${atWord(why, 160)}` : '')
      + (typeof deferred === 'string' && deferred.trim() !== '' ? '; deferred by the operator: ask him, relaunch or drop'
        : typeof agent === 'string' && agent.trim() !== '' ? `; agent named: ${agent}` : '')
    return [{ mark: `${path} ${id} ${blocker}`, path, line }]
  })
}

function dueText(due: readonly Due[]): string {
  const records = [...new Set(due.map(one => one.path))].map(path => {
    const rows = due.filter(one => one.path === path)
    return [`[module] ${rows.length === 1 ? '1 open row reached its date' : `${rows.length} open rows reached their date`} in ${path}:`, ...rows.map(one => one.line)].join('\n')
  })
  return [...records, 'Act on each in this turn: put a worker on it, close it, or give it a new blocker with its reason (dispatch-record.sh blocker <record> <id> …).'].join('\n')
}

/**
 * One reading of the orchestrator's records: the rows whose date has come and that were not told for it go as one wake,
 * then the rows due are kept as told. Nothing for any other session, a busy one, or the successor of a held succession.
 */
export async function dueRowsTick($: Held, now: number = Date.now()): Promise<void> {
  const self = await $.session.id()
  const store = await storeOf($)
  const me = parseSessionRow(await readOr($, `${store}/${sessionKey(self)}`))
  if (me?.role !== 'orchestrator' || !me.name || (me.pid && await hostBusy($, me.pid))) return
  if (await standingDown($, self, () => sessionNameOf($, self))) return
  const own = orchestrationOf(me.name)
  const records = await linesOf($, await projectRecords($, await dataDir($), self, own), own)
  const due = records.flatMap(record => dueRows(record.path, record.text, now))
  const kept = `${store}/${dueKey(self)}`
  const told = new Set((await readOr($, kept)).split('\n'))
  const fresh = due.filter(one => !told.has(one.mark))
  if (fresh.length === 0) return
  const taken: unknown = await $.prompt.submit({ text: dueText(fresh) })
  if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the line: ${String(taken.drop)}`)
  await writeAtomic($, kept, `${due.map(one => one.mark).join('\n')}\n`)
  await logLine($, 'row-due', `told ${fresh.length} rows whose date has come`)
}
