// hooks/auditor-watch.ts
// An auditor watches the orchestrator the launcher recorded it audits, until the operator's own
// `/orchestrator:audit-stop` in its tab. The record (stop-gate.ts `watchRecordPath`) is the only
// source of whom it audits, never the auditor's title, which names the audit's subject; its
// `stopped` is written here alone.
import { updateOver } from '../core/store-io.ts'
import { ownRun } from './commands.ts'
import { readName } from './guards.ts'
import { roleOf } from './session-name.ts'
import { commandForms } from './short-names.ts'
import { typedByOperator } from './models-guard.ts'
import { parseWatch, watchRecordPath, type Watch } from './stop-gate.ts'
import { dataDir, logLine, storeIo } from './module-io.ts'
import { fieldsOf, type Host, type On } from './host.ts'

// The nouns the watch holds (those readName's walk is typed over).
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'prompt' | 'session' | 'tool' | 'clock' | 'ui' | 'settings'>

type Answer = { text: string; context?: readonly string[] }

// The operator's stop: written only on the command he typed, in an auditor's tab.
async function stopWatch($: Held, kind: string): Promise<Answer> {
  if (!typedByOperator(kind)) return { text: 'Nothing stopped: the watch ends only on the command the operator types in the auditor\'s tab.' }
  const { tty, name } = await readName($, '', await $.session.id())
  if (tty === null || name === null) return { text: 'Nothing stopped: this session\'s own name could not be read. Type the command again.' }
  if (roleOf(name) !== 'auditor') return { text: 'Nothing stopped: type /orchestrator:audit-stop in the tab of the auditor it stops.' }
  const at = new Date().toISOString()
  let found: Watch | null = null
  await updateOver(storeIo($), watchRecordPath(await dataDir($), tty), current => {
    found = parseWatch(current ?? '')
    return found === null || found.stopped !== null ? undefined : `${JSON.stringify({ ...found.record, stopped: at })}\n`
  })
  const watch = found as Watch | null
  if (watch === null) return { text: 'Nothing stopped: this auditor watches no orchestrator.' }
  if (watch.stopped !== null) return { text: `The watch of ${watch.audited} was already stopped, at ${watch.stopped}.` }
  return {
    text: `The watch of ${watch.audited} is stopped.`,
    context: [`The operator stopped your watch of ${watch.audited}: end any command you left running for it.`],
  }
}

export function register(on: On<Held>): void {
  for (const command of commandForms('audit-stop', 'orchestrator-audit-stop')) {
    on('command.run', { command }, async ($, e, next) => {
      if (!(await ownRun($, e))) return next(e)
      // Who typed the run, as the host stamps it: no channel but his own keyboard or bridge stops a watch.
      return stopWatch($, String(fieldsOf(fieldsOf(e)?.['origin'])?.['kind'] ?? ''))
    }).catch(async ($, e, next) => {
      // A stop that could not be written is said, never passed on to a model turn that would claim it.
      await logLine($, 'auditor-watch', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
      return { text: `The watch was not stopped: ${next.error?.message ?? 'the hook did not finish'}. Type the command again.` }
    })
  }
}
