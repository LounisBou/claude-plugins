// hooks/relief.ts
// The relief in place (his word, 2026-12-22: « ok pour la compaction sur place »): an orchestrator is
// not told to succeed past the context gate. At the end of the turn that passes it, the module
// compacts the session where it runs — same tab, same process, same session id, so no store,
// question, wait or worker changes hands and no tab is closed — then gives it the one line that reads
// its state again from the files that hold it (`succession.sh state`). His word that holds a
// succession holds this too. `/orchestrator:succeed` stays his to type.
//
// An auditor is relieved the same way, and reads its brief and its report again. Measured on the one
// audit in service, 2026-12-23: thirteen successions in seven hours, a generation's median life 23
// minutes, the takeover's first turn ending at 189k tokens (median) and costing 37 % of the audit's
// spend; and a successor its predecessor launched left its orchestrator's home.
//
// Measured on a trial session, 2026-12-22 (174,852 tokens, a two-row record): the host's
// `compact` asked at a turn end took 17 s and left 73,518 tokens, the state read again 77,061, in
// four model calls, a fact held by the conversation alone kept; `clear` took 0.5 s, left 74,518
// after the same reading under a new session id, and lost that fact.
import { measureFilePath, parseMeasure, tripGate } from './gauge-core.ts'
import { parseSessionRow, sessionKey, storeOf } from './supervision.ts'
import { configDir, gateEnv, logLine, moduleDir, stateDir } from './module-io.ts'
import { ownRecords } from './ledger.ts'
import { holdOn } from './succession-standing.ts'
import { reasonOf, type Host, type On } from './host.ts'

type Relieving = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'command' | 'prompt'>

// A session compacted is not compacted again within this long: a state that alone passes the gate starts no loop.
export const RELIEF_EVERY_MS = 10 * 60 * 1000

/** The line a session compacted in place reads: where its state is read again. */
export function reliefPrompt(root: string, records: readonly string[]): string {
  const reads = records.map(record => `\`${root.replace(/\/+$/, '')}/skills/orchestrator/scripts/succession.sh state ${record}\``).join(' and ')
  return `[orchestrator module] Your context was compacted in place at the context gate. Read your state again with ${reads}, then go on.`
}

/** The line an auditor compacted in place reads: its mission and what it holds are in its two files. */
export const AUDIT_RELIEF_PROMPT = '[orchestrator module] Your context was compacted in place at the context gate. Read his words in your brief again, then the last section of your report, then go on.'

/** The roles the module compacts in place at the gate, and tells nothing of it. */
export function relievedInPlace(role: string | null | undefined): boolean {
  return role === 'orchestrator' || role === 'auditor'
}

async function relieve($: Relieving, relieved: Map<string, number>, now: number): Promise<void> {
  const id = await $.session.id()
  if (now - (relieved.get(id) ?? -Infinity) < RELIEF_EVERY_MS) return
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(id)}`).catch(() => '')))
  if (!row || !relievedInPlace(row.role) || row.name === null) return
  // The measure file, not the row: the row keeps the figure of a turn before (seen in service, 2026-12-22:
  // a session just compacted read 142,935 on its row and was compacted again). A compaction removes
  // the file, and the first tool call after it measures again.
  const reading = parseMeasure(String(await $.fs.read(measureFilePath(await configDir($), id, await moduleDir($))).catch(() => '')))
  if (!reading || !tripGate(reading.context_percent, reading.context_tokens, reading.context_window, await gateEnv($)).tripped) return
  // His word that holds a succession holds this one too.
  if ((await holdOn($, row.name)) !== null) return
  const records = row.role === 'auditor' ? [] : await ownRecords($, await stateDir($), id, row.name)
  // An orchestrator with no record of its own has no state to read again: compacted, and left at rest.
  const line = row.role === 'auditor' ? AUDIT_RELIEF_PROMPT : records.length > 0 ? reliefPrompt($.plugin.root, records) : null
  relieved.set(id, now)
  await logLine($, 'relief', `compacting ${row.name} in place at ${reading.context_tokens} tokens`)
  // Not awaited: the host runs the command once the session is idle, which this completion still holds.
  $.command.run({ command: 'compact' })
    .then(async () => { if (line !== null) await $.prompt.submit({ text: line }) })
    .then(() => logLine($, 'relief', `${row.name} compacted in place${line !== null ? ' and given its state to read again' : ', no record of its own to read again'}`))
    .catch((err: unknown) => logLine($, 'relief', `the relief in place of ${row.name} failed: ${reasonOf(err)}`))
}

export function register(on: On<Relieving>): void {
  // When each session was last compacted here.
  const relieved = new Map<string, number>()
  on('turn.complete', {}, async ($, e, next) => {
    try {
      if (e.agentId === undefined && e.isAborted !== true) await relieve($, relieved, Date.now())
    } catch (err) {
      await logLine($, 'relief', reasonOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => next(e))
}
