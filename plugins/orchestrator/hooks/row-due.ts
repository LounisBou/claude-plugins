// hooks/row-due.ts
// An open row whose date falls writes nothing and ends no turn: an orchestrator at rest learnt of it at its next turn
// end only. The beat of resting.ts reads its records' dates and tells it, each row once a date; a busy one is told at
// its first reading at rest. A line the host drops is told again at the next reading.
import { atWord, rowsIn, untilOf } from '../core/pr-ledger.ts'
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

// One open row whose date has come: what it is kept as told by, its record, and what it waited for.
type Due = { mark: string; path: string; id: number; waited: string }

// The open rows of a record's text whose `until` date has come at `now`.
function dueRows(path: string, text: string, now: number): Due[] {
  return rowsIn(text).flatMap(row => {
    const { id, state, blocker, why, deferred } = row
    if (typeof id !== 'number' || state !== 'open' || typeof blocker !== 'string') return []
    const at = untilOf(blocker)
    if (at === undefined || at > now) return []
    const waited = blocker + (typeof why === 'string' && why.trim() !== '' ? `: ${atWord(why, 100)}` : '')
      + (typeof deferred === 'string' && deferred.trim() !== '' ? '; deferred by the operator: ask him, relaunch or drop' : '')
    return [{ mark: `${path} ${id} ${blocker}`, path, id, waited }]
  })
}

// One line for the rows that waited for the same thing: many rows are dated alike.
function dueText(due: readonly Due[]): string {
  const records = [...new Set(due.map(one => one.path))].map(path => {
    const rows = due.filter(one => one.path === path)
    const lines = [...new Set(rows.map(one => one.waited))].map(waited => {
      const ids = rows.filter(one => one.waited === waited).map(one => one.id)
      return `- row${ids.length === 1 ? '' : 's'} ${ids.join(', ')} — ${waited}`
    })
    return [`[module] ${rows.length === 1 ? '1 open row reached its date' : `${rows.length} open rows reached their date`} in ${path}:`, ...lines].join('\n')
  })
  return [...records, 'Put a worker on each, close it, or date it again with its reason (dispatch-record.sh blocker).'].join('\n')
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
  const before = await readOr($, kept)
  const told = new Set(before.split('\n'))
  const fresh = due.filter(one => !told.has(one.mark))
  if (fresh.length === 0) return
  // Kept first: a store that cannot be written sends nothing, never the same wake at every reading.
  await writeAtomic($, kept, `${due.map(one => one.mark).join('\n')}\n`)
  try {
    const taken: unknown = await $.prompt.submit({ text: dueText(fresh) })
    if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the line: ${String(taken.drop)}`)
  } catch (err) {
    await writeAtomic($, kept, before)
    throw err
  }
  await logLine($, 'row-due', `told ${fresh.length} rows whose date has come`)
}
