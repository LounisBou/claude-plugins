// hooks/relief.ts
// The relief in place, a trial his word alone switches on (2026-12-22, « ne pas généraliser »): an
// orchestration the file `relief-in-place.json` of the data directory names is not told to succeed
// past the context gate. At the end of the turn that passes it, the module compacts the session where
// it runs — same tab, same process, same session id, so no store, question, wait or worker changes
// hands and no tab is closed — then gives it the one line that reads its state again from the files
// that hold it (`succession.sh state`). With no file, or a name the file does not hold, nothing
// here runs and the succession is what it was.
//
// Measured on a trial session, 2026-12-22 (174,852 tokens, a two-row record): the host's
// `compact` asked at a turn end took 17 s and left 73,518 tokens, the state read again 77,061, in
// four model calls, a fact held by the conversation alone kept; `clear` took 0.5 s, left 74,518
// after the same reading under a new session id, and lost that fact.
import { measureFilePath, parseMeasure, tripGate } from './gauge-core.ts'
import { parseSessionRow, sessionKey, storeOf } from './supervision.ts'
import { configDir, dataDir, gateEnv, logLine, moduleDir, stateDir } from './module-io.ts'
import { ownRecords } from './ledger.ts'
import { holdOn } from './succession-standing.ts'
import { reasonOf, type Host, type On } from './host.ts'

type Relieving = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'command' | 'prompt'>

// The orchestrations relieved in place, by name: `{ "names": ["Orch: <subject>"] }`.
export const RELIEF_FILE = 'relief-in-place.json'

/** Whether the file's text names `name` among the orchestrations relieved in place. */
export function relievedInPlace(text: string, name: string | null): boolean {
  if (name === null) return false
  try {
    const names: unknown = (JSON.parse(text) as { names?: unknown }).names
    return Array.isArray(names) && names.includes(name)
  } catch {
    return false
  }
}

/** Whether the orchestration `name` is one the data directory's file names. */
export async function inPlace($: Host<'env' | 'fs'>, name: string | null): Promise<boolean> {
  return relievedInPlace(String(await $.fs.read(`${await dataDir($)}/${RELIEF_FILE}`).catch(() => '')), name)
}

// A session compacted is not compacted again within this long: a state that alone passes the gate starts no loop.
export const RELIEF_EVERY_MS = 10 * 60 * 1000

/** The line a session compacted in place reads: where its state is read again. */
export function reliefPrompt(root: string, records: readonly string[]): string {
  const reads = records.map(record => `\`${root.replace(/\/+$/, '')}/skills/orchestrator/scripts/succession.sh state ${record}\``).join(' and ')
  return `[orchestrator module] Your context was compacted in place at the context gate. Read your state again with ${reads}, then go on.`
}

async function relieve($: Relieving, relieved: Map<string, number>, now: number): Promise<void> {
  const id = await $.session.id()
  if (now - (relieved.get(id) ?? -Infinity) < RELIEF_EVERY_MS) return
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(id)}`).catch(() => '')))
  if (row?.role !== 'orchestrator' || row.name === null || !(await inPlace($, row.name))) return
  // The measure file, not the row: the row keeps the figure of a turn before (seen in service, 2026-12-22:
  // a session just compacted read 142,935 on its row and was compacted again). A compaction removes
  // the file, and the first tool call after it measures again.
  const reading = parseMeasure(String(await $.fs.read(measureFilePath(await configDir($), id, await moduleDir($))).catch(() => '')))
  if (!reading || !tripGate(reading.context_percent, reading.context_tokens, reading.context_window, await gateEnv($)).tripped) return
  // His word that holds a succession holds this one too.
  if ((await holdOn($, row.name)) !== null) return
  const records = await ownRecords($, await stateDir($), id, row.name)
  // No record of its own to read again: the session is left as it is, and the log says so.
  if (records.length === 0) return logLine($, 'relief', `${row.name} is past the gate and owns no record: not compacted`)
  relieved.set(id, now)
  await logLine($, 'relief', `compacting ${row.name} in place at ${reading.context_tokens} tokens`)
  // Not awaited: the host runs the command once the session is idle, which this completion still holds.
  $.command.run({ command: 'compact' })
    .then(() => $.prompt.submit({ text: reliefPrompt($.plugin.root, records) }))
    .then(() => logLine($, 'relief', `${row.name} compacted in place and given its state to read again`))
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
