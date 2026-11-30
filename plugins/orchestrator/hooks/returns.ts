// hooks/returns.ts
// The signal of a subject that keeps returning (the orchestrator skill's lib/returns.ts says what one
// is, `dispatch-record.sh returns` counts it and prints a line once per crossing): run after a turn of
// an orchestrator whose record holds a closed defect row, its lines said at the next prompt and sent to
// the orchestration's auditor. A signal alone: nothing here refuses or holds a turn, and the pass, which
// reads pull requests from the forge, is never awaited by the turn's end.
import { isDefectClass, isLedgerMarked } from '../core/pr-ledger.ts'
import { parseSessionName } from '../core/names.ts'
import { orchestrationOf } from './stop-gate.ts'
import { isStale, livePids, livePidsArgv, parseSessionRow, sessionKey, storeOf, type SessionRow } from './supervision.ts'
import { messageOf, type Host } from './host.ts'
import { logLine } from './module-io.ts'
import type { RecordText } from './row-owner.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session'>

// The least time between two passes of a session: with the calls one run spends, it bounds what the
// module takes of the forge's quota.
export const RETURNS_EVERY_MS = 5 * 60_000
export const RETURNS_BOUND_MS = 120_000

const SIGNAL = /^Return signal: /

// By session: the lines the next prompt says, the instant of the last pass, the pass still running.
const lines = new Map<string, string[]>()
const lastPass = new Map<string, number>()
const running = new Map<string, Promise<void>>()

export function takeReturns(sessionId: string): string[] {
  const owed = lines.get(sessionId) ?? []
  lines.delete(sessionId)
  return owed
}

export const returnsSettled = (sessionId: string): Promise<void> => running.get(sessionId) ?? Promise.resolve()

export function hasClosedDefect(text: string): boolean {
  return text.split('\n').some(raw => {
    try {
      const row: unknown = JSON.parse(raw)
      if (typeof row !== 'object' || row === null || Array.isArray(row) || isLedgerMarked(row)) return false
      const { state, class: klass } = row as Record<string, unknown>
      return state === 'closed' && isDefectClass(klass)
    } catch {
      return false
    }
  })
}

// An auditor named after the orchestration it audits, its successors numbered: « Audit: app 2 ».
export function auditsOrchestration(auditor: string, orchestration: string): boolean {
  const parsed = parseSessionName(auditor.trim().replace(/ \[[^\]\s]+\]$/, ''))
  const subject = parseSessionName(orchestration)?.subject
  return parsed?.role === 'auditor' && subject !== undefined && (parsed.subject === subject || parsed.subject.replace(/ \d+$/, '') === subject)
}

// The live sessions of this machine that audit the session's orchestration, by their id.
async function auditorsOf($: Held, sessionId: string, now: number): Promise<string[]> {
  const store = await storeOf($)
  const rowAt = async (path: string): Promise<SessionRow | null> => parseSessionRow(String(await $.fs.read(path).catch(() => '')))
  const own = orchestrationOf((await rowAt(`${store}/${sessionKey(sessionId)}`))?.name)
  if (own === null) return []
  const entries: readonly { name: string; kind: string }[] = await $.fs.list(`${store}/sessions`).catch(() => [])
  const found: { id: string; row: SessionRow }[] = []
  for (const entry of entries.filter(one => one.kind === 'file')) {
    const row = await rowAt(`${store}/sessions/${entry.name}`)
    if (row?.role === 'auditor' && auditsOrchestration(row.name ?? '', own)) found.push({ id: entry.name, row })
  }
  const argv = livePidsArgv(found.map(one => String(one.row.pid ?? '')))
  const alive = argv ? livePids(await $.process.run(argv, { timeoutMs: 5000 }).catch(() => null)) : null
  return found.filter(one => !isStale(one.row, now, alive)).map(one => one.id)
}

async function pass($: Held, sessionId: string, paths: readonly string[], now: number): Promise<void> {
  const said: string[] = []
  for (const path of paths) {
    const run = await $.process.run(['bash', `${$.plugin.root}/skills/orchestrator/scripts/dispatch-record.sh`, 'returns', path], { timeoutMs: RETURNS_BOUND_MS })
    if (run.exitCode !== 0) await logLine($, 'returns', `${path}: ${String(run.stderr ?? '').trim().slice(0, 200) || `exit ${run.exitCode}`}`)
    said.push(...String(run.stdout ?? '').split('\n').filter(line => SIGNAL.test(line)).map(line => `[module] ${line}`))
  }
  if (said.length === 0) return
  lines.set(sessionId, [...(lines.get(sessionId) ?? []), ...said])
  for (const auditor of await auditorsOf($, sessionId, now)) {
    for (const text of said) {
      const sent = await $.session.send({ to: { sessionId: auditor }, text })
      if (!sent?.isDelivered) await logLine($, 'returns', `the signal was not delivered to the auditor ${auditor}: ${sent?.reason ?? 'no answer'}`)
    }
  }
}

// Starts a pass over the session's records that hold a closed defect row, unless one runs or the last
// started within the interval.
export function signalReturns($: Held, sessionId: string, records: readonly RecordText[], now: number = Date.now()): Promise<void> {
  const held = running.get(sessionId)
  if (held !== undefined) return held
  const paths = records.filter(record => hasClosedDefect(record.text)).map(record => record.path)
  const last = lastPass.get(sessionId)
  if (paths.length === 0 || (last !== undefined && now - last < RETURNS_EVERY_MS)) return Promise.resolve()
  lastPass.set(sessionId, now)
  const started = pass($, sessionId, paths, now)
    .catch(err => logLine($, 'returns', messageOf(err)))
    .finally(() => running.delete(sessionId))
  running.set(sessionId, started)
  return started
}
