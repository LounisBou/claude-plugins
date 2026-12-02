// hooks/auditor-causes.ts
// What wakes a watching auditor, over plain values (auditor-tick.ts reads them): a question of the
// orchestrator it audits left open, that whole orchestration at rest with open work, a defect with
// no agent nor date. Each is said once by its key, then again at each REMIND_MS while it stands.
import { isLedgerMarked, prKey, untilOf, type LedgerLine, type ReadyRow } from '../core/pr-ledger.ts'
import { orchestrationOf } from './stop-gate.ts'
import { fieldsOf } from './host.ts'
import type { Asked } from './question.ts'

export const QUESTION_MS = 15 * 60_000
export const IDLE_MS = 20 * 60_000
export const DEFECT_MS = 15 * 60_000
export const REMIND_MS = 60 * 60_000

/** `told`: what a reading is told by when that is not its key: the same finding whose key moved says nothing new. */
export type Finding = { key: string; text: string; told?: string }

const minutes = (ms: number): string => `${Math.floor(ms / 60_000)} min`

/** The open questions `audited` asked on this machine, open QUESTION_MS or more; one he claimed in its tab is being answered. */
export function questionFindings(asked: readonly Asked[], audited: string, now: number): Finding[] {
  return asked.filter(entry => entry.status === 'open' && !entry.claimed && !entry.origin
    && orchestrationOf(entry.sender.name) === orchestrationOf(audited) && now - Date.parse(entry.at) >= QUESTION_MS)
    .map(entry => ({ key: `question:${entry.id}`, text: `question ${entry.id} « ${entry.subject} » open for ${minutes(now - Date.parse(entry.at))}` }))
}

/** A session of the orchestration as its host record reads it: `since`, when its status began. */
export type Rest = { status: 'idle' | 'busy' | null; since?: number | undefined }

/*
 * The whole orchestration at rest: every session read is idle, and the last to rest did IDLE_MS ago
 * or more, while `work` is open. A session whose status or instant is unread says no rest. The key is
 * the instant the rest began: a turn of any of them starts another one. It is told by the open work
 * (`told`), so a turn that changed nothing of it is no new finding. An orchestrator whose declared wait
 * is held (`waiting`: it waits on the operator) is at rest by his word, not idle.
 */
export function idleFinding(sessions: readonly Rest[], work: readonly string[], now: number, waiting = false): Finding | null {
  if (waiting) return null
  const rested = sessions.flatMap(one => (one.status === 'idle' && one.since !== undefined ? [one.since] : []))
  if (rested.length === 0 || rested.length !== sessions.length || work.length === 0) return null
  const since = Math.max(...rested)
  if (now - since < IDLE_MS) return null
  return { key: `idle:${since}`, told: `idle:${work.join(',')}`, text: `the orchestrator and its agents all idle for ${minutes(now - since)} with open work (${work.join(', ')})` }
}

/** The open rows that name an agent and the pull request lines, but those the operator put off or that wait on a date still to come. */
export function openWork(texts: readonly string[], lines: readonly LedgerLine[], now: number = Date.now()): string[] {
  const rows = texts.flatMap(text => text.split('\n')).flatMap(raw => {
    let row: Record<string, unknown> | undefined
    try {
      row = fieldsOf(JSON.parse(raw))
    } catch {
      return []
    }
    if (row === undefined || isLedgerMarked(row) || row['state'] !== 'open' || row['deferred']) return []
    const until = typeof row['blocker'] === 'string' ? untilOf(row['blocker']) : undefined
    if (until !== undefined && until > now) return []
    return typeof row['agent'] === 'string' && row['agent'].trim() !== '' ? [`row ${String(row['id'])}`] : []
  })
  return [...rows, ...lines.filter(line => line.status !== 'parked').map(line => prKey(line.repo, line.pr))]
}

/** The defects still there DEFECT_MS after their first reading; `seen`, the first reading of each one still there. */
export function defectFindings(defects: readonly ReadyRow[], seen: Readonly<Record<string, number>>, now: number): { findings: Finding[]; seen: Record<string, number> } {
  const next: Record<string, number> = {}
  const findings: Finding[] = []
  for (const defect of defects) {
    const key = `defect:${defect.id}:${defect.keyword}`
    const first = seen[key] ?? now
    next[key] = first
    if (now - first >= DEFECT_MS) findings.push({ key, text: `defect ${defect.keyword} (row ${defect.id}) with no agent nor date for ${minutes(now - first)}` })
  }
  return { findings, seen: next }
}

// A finding told stays told for REMIND_MS, by its `told` (its key when it has none), whether the reading
// still shows it or not: a read that missed it once says it again no sooner.
export function toSay(findings: readonly Finding[], told: Readonly<Record<string, number>>, now: number): { due: Finding[]; told: Record<string, number> } {
  const kept = Object.fromEntries(Object.entries(told).filter(([, at]) => now - at < REMIND_MS))
  const toldBy = (finding: Finding): string => finding.told ?? finding.key
  const due = findings.filter(finding => !(toldBy(finding) in kept))
  return { due, told: { ...kept, ...Object.fromEntries(due.map(finding => [toldBy(finding), now])) } }
}

export function wakeText(audited: string, findings: readonly Finding[]): string {
  return [`[module] You watch ${audited}:`, ...findings.map(finding => `- ${finding.text}.`),
    `Send ${audited} your finding on each in this turn. Rule a question only where the operator's delegation lets you, else raise it.`].join('\n')
}

/** What was told and first seen, each an instant by key. */
export type Memory = { told: Record<string, number>; seen: Record<string, number> }

export function parseMemory(text: string): Memory {
  let read: Record<string, unknown> | undefined
  try {
    read = fieldsOf(JSON.parse(text))
  } catch { /* no memory kept yet, or a file that is none */ }
  const instants = (value: unknown): Record<string, number> => Object.fromEntries(Object.entries(fieldsOf(value) ?? {})
    .flatMap(([key, at]): [string, number][] => (typeof at === 'number' ? [[key, at]] : [])))
  return { told: instants(read?.['told']), seen: instants(read?.['seen']) }
}
