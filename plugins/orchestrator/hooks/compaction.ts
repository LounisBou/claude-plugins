// hooks/compaction.ts
// One compaction, the host's own, for every session (his ruling, 2026-12-28). An orchestrator and an auditor have their
// window lowered so that it falls near 300,000 tokens; each then reads, in the compacted conversation itself, where its
// state is read again. Nothing is asked of the host and no turn is opened for it.
//
// Measured in service, 2026-12-22 to 2026-12-28: the module's own compaction, at a turn's end, held a session 92 s
// (orchestrators, median) to 162 s (auditors), 78 times; the host's, prepared ahead of the threshold, under a second.
// Tried on a session, 2026-12-28: the variable set mid-session moved the host's threshold at once, from 393,000 tokens to
// 299,000, 33,000 under the window; the line added to the result was read in the same turn.
import { dataDir, logLine } from './module-io.ts'
import { ownRecords } from './ledger.ts'
import { roleOf } from './session-name.ts'
import { sessionNameOf } from './supervision.ts'
import { reasonOf, type Host, type On } from './host.ts'

type Reads = Host<'plugin' | 'env' | 'fs' | 'process' | 'session'>
// The one write of the environment the module makes: core's host names its read alone.
type SetsEnv = { env: { set(name: string, value: string | undefined): Promise<{ deny?: string }> } }

// The window of an orchestrator and an auditor, in tokens.
export const COMPACT_WINDOW = 332_000

const lowered = (role: string | null): boolean => role === 'orchestrator' || role === 'auditor'

/** The line an orchestrator compacted reads: where its state is read again. */
export function stateLine(root: string, records: readonly string[]): string {
  const reads = records.map(record => `\`${root.replace(/\/+$/, '')}/skills/orchestrator/scripts/succession.sh state ${record}\``).join(' and ')
  return `[orchestrator module] Your context was compacted. Read your state again with ${reads}, then go on.`
}

/** The line an auditor compacted reads: its mission and what it holds are in its two files. */
export const AUDIT_LINE = '[orchestrator module] Your context was compacted. Read his words in your brief again, then the last section of your report, then go on.'

// Lowered, never raised: a launch's own smaller --compact-window stands.
async function lowerWindow($: Reads): Promise<void> {
  const window = Number(await $.env.get('CLAUDE_CODE_AUTO_COMPACT_WINDOW'))
  if (window > 0 && window <= COMPACT_WINDOW) return
  if (!lowered(roleOf(await sessionNameOf($, await $.session.id())))) return
  const set = await ($ as unknown as SetsEnv).env.set('CLAUDE_CODE_AUTO_COMPACT_WINDOW', String(COMPACT_WINDOW))
  await logLine($, 'compaction', set.deny === undefined ? `the window is ${COMPACT_WINDOW} tokens` : `the window is not lowered: ${set.deny}`)
}

// What this session reads after its compaction, said in the log; null for another role, and for an orchestrator with no
// record of its own.
async function lineOf($: Reads, trigger: string | undefined): Promise<string | null> {
  const id = await $.session.id()
  const name = await sessionNameOf($, id)
  const role = roleOf(name)
  if (!lowered(role)) return null
  const records = role === 'auditor' ? [] : await ownRecords($, await dataDir($), id, name)
  const line = role === 'auditor' ? AUDIT_LINE : records.length === 0 ? null : stateLine($.plugin.root, records)
  await logLine($, 'compaction', `compacted (${trigger}): ${line === null ? 'no record of its own to read again' : 'told where its state is read again'}`)
  return line
}

export function register(on: On<Reads>): void {
  // At each prompt, and not at the start alone: a session takes its role at any time.
  on('prompt.submit', {}, async ($, e, next) => {
    try {
      await lowerWindow($)
    } catch (err) {
      await logLine($, 'compaction', reasonOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => next(e))
  on('session.compact', {}, async ($, e, next) => {
    const { trigger } = e as { trigger?: string }
    const result = await next(e) as { messages?: readonly unknown[] } | undefined
    // A summary prepared ahead (`precompute`) is handed here again when it is put in place: the line is added once, then.
    if (e.agentId !== undefined || trigger === 'precompute' || !Array.isArray(result?.messages)) return result
    try {
      const text = await lineOf($, trigger)
      return text === null ? result : { ...result, messages: [...result.messages, { role: 'user', text, toolUses: [] }] }
    } catch (err) {
      await logLine($, 'compaction', reasonOf(err))
      return result
    }
  }).catch(async ($, e, next) => next(e))
}
