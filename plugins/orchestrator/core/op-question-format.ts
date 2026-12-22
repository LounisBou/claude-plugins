// Generated from packages/core/src by `npm run core`: edit the source, never this copy.
// The operator's own questions to the sessions, apart from the questions they ask him (the round,
// round.ts): one file a month under the data root, `op-questions/<YYYY-MM>.jsonl`, one line a
// question, the month its words were typed in (UTC); the other machines' questions, as the
// coordinator's pull read them there (remote-pull.ts), one copy a machine under `remote/`. His words are the module's copy of the prompt
// he typed (op-question.ts), never the model's. Written by the orchestrator's hooks module alone,
// under the store's lock, each line rewritten in place; a line that does not parse is kept as it is
// and skipped by every reader. Pure: the handlers hold the $.
import { orchestrationOf, parseSessionName } from './names.ts'

export const OPQ_DIR = 'op-questions'
export const OPQ_VERSION = 1
/** Under OPQ_DIR: what this machine holds of the other machines' stores. */
export const OPQ_REMOTE_DIR = 'remote'

/** His words are kept whole up to this length; past it the head is kept and the cut said. */
export const OPQ_WORDS_MAX = 8000

export type OpQuestionStatus = 'open' | 'answered' | 'withdrawn'

export interface OpQuestion {
  readonly v: typeof OPQ_VERSION
  readonly id: string
  /** When he typed it: the instant the module read his prompt, ISO. */
  readonly at: string
  /** His whole prompt, as typed. */
  readonly words: string
  /** The question's own words within it, when the prompt carries more; null otherwise. */
  readonly excerpt: string | null
  readonly session: string
  readonly name: string | null
  readonly role: string | null
  readonly orchestration: string | null
  readonly machine: string
  /** When the asked session opened it, ISO. */
  readonly opened_at: string
  readonly status: OpQuestionStatus
  /** `message`: the visible text of the turn the session answered in, its steps joined; `text`: the text its call gave. */
  readonly answer: { readonly text: string; readonly at: string; readonly from: 'message' | 'text' } | null
  readonly withdrawn: { readonly reason: string; readonly at: string } | null
  /** When the session that owes the answer was nudged, ISO; absent while it was not. */
  readonly nudged_at?: string
}

/** The month file a question typed at `at` lives in. */
export function monthFile(dataRoot: string, at: string): string {
  return `${dataRoot}/${OPQ_DIR}/${at.slice(0, 7)}.jsonl`
}

/** The month before the one `at` names, as `YYYY-MM-01T00:00:00Z`: the other file a question may live in. */
export function previousMonth(at: string): string {
  const [year, month] = [Number(at.slice(0, 4)), Number(at.slice(5, 7))]
  return month === 1 ? `${year - 1}-12-01T00:00:00Z` : `${year}-${String(month - 1).padStart(2, '0')}-01T00:00:00Z`
}

/** A new question's id: the session's, the instant and a random part, safe as a file name (askId's scheme). */
export function opQuestionId(sessionId: string, now: Date, random: number = Math.random()): string {
  const session = sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 12) || 'session'
  return `oq-${session}-${now.getTime().toString(36)}-${Math.floor(random * 36 ** 4).toString(36).padStart(4, '0')}`
}

/** The instant the question `id` was opened, ISO, read from its id; null for an id of another shape. */
export function openedAt(id: string): string | null {
  const match = /^oq-.+-([0-9a-z]+)-[0-9a-z]{4}$/.exec(id)
  const ms = match === null ? NaN : parseInt(match[1]!, 36)
  return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : null
}

/** His words as kept: whole, or their head with the cut said. */
export function keptWords(text: string): string {
  return text.length <= OPQ_WORDS_MAX ? text : `${text.slice(0, OPQ_WORDS_MAX)} [… ${text.length - OPQ_WORDS_MAX} characters cut]`
}

const spaced = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** Whether `excerpt` stands in `words`, spacing and case aside. */
export function excerptIn(words: string, excerpt: string): boolean {
  const wanted = spaced(excerpt)
  return wanted !== '' && spaced(words).includes(wanted)
}

/** The same question twice: the same prompt (its instant and its words), the same excerpt or none. */
export function sameQuestion(entry: Pick<OpQuestion, 'session' | 'at' | 'words' | 'excerpt'>, session: string, at: string, words: string, excerpt: string | null): boolean {
  return entry.session === session && entry.at === at && entry.words === words && spaced(entry.excerpt ?? '') === spaced(excerpt ?? '')
}

// The auditor's rank after its subject (« Audit: billing 3 » audits « Orch: billing »).
const RANK = / \d+$/

/**
 * The orchestration a session works in, read from names alone: an orchestrator's own; an auditor's,
 * the one its name says; a worker's, the one its launch recorded it reports to. Null for any other.
 */
export function orchestrationFor(role: string | null, name: string | null, reportsTo: string | null): string | null {
  if (role === 'orchestrator') return orchestrationOf(name)
  if (role === 'worker') return orchestrationOf(reportsTo)
  if (role !== 'auditor') return null
  const subject = parseSessionName((name ?? '').trim().replace(/ \[[^\]\s]+\]$/, ''))?.subject
  return subject === undefined ? null : orchestrationOf(`Orch: ${subject.replace(RANK, '')}`)
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isInstant = (value: unknown): value is string => isText(value) && Number.isFinite(Date.parse(value))
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const orNull = (value: unknown): string | null | undefined => (value === null ? null : isText(value) ? value : undefined)

/** One line as a question, or undefined when it is none. */
export function parseOpQuestion(line: string): OpQuestion | undefined {
  let read: unknown
  try {
    read = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isRecord(read) || read['v'] !== OPQ_VERSION) return undefined
  const [id, at, words, session, machine, opened] = [read['id'], read['at'], read['words'], read['session'], read['machine'], read['opened_at']]
  const status = (['open', 'answered', 'withdrawn'] as const).find(known => known === read['status'])
  const [excerpt, name, role, orchestration] = [orNull(read['excerpt']), orNull(read['name']), orNull(read['role']), orNull(read['orchestration'])]
  if (!isText(id) || !isInstant(at) || !isText(words) || !isText(session) || !isText(machine) || !isInstant(opened) || status === undefined) return undefined
  if (excerpt === undefined || name === undefined || role === undefined || orchestration === undefined) return undefined
  const given = read['answer']
  const from = isRecord(given) ? (['message', 'text'] as const).find(known => known === given['from']) : undefined
  const answer = given === null || given === undefined ? null
    : isRecord(given) && isText(given['text']) && isInstant(given['at']) && from !== undefined
      ? { text: given['text'], at: given['at'], from } : undefined
  const taken = read['withdrawn']
  const withdrawn = taken === null || taken === undefined ? null
    : isRecord(taken) && isText(taken['reason']) && isInstant(taken['at']) ? { reason: taken['reason'], at: taken['at'] } : undefined
  if (answer === undefined || withdrawn === undefined) return undefined
  if ((status === 'answered') !== (answer !== null) || (status === 'withdrawn') !== (withdrawn !== null)) return undefined
  const nudged = read['nudged_at']
  return { v: OPQ_VERSION, id, at, words, excerpt, session, name, role, orchestration, machine, opened_at: opened, status, answer, withdrawn, ...(isInstant(nudged) ? { nudged_at: nudged } : {}) }
}

/**
 * Another machine's questions as last read there: `at` the last attempt, `cause` why it failed (null
 * when it read), `lines` the month files' lines of the last read that did.
 */
export interface OpqRemoteCopy {
  readonly at: string
  readonly cause: string | null
  readonly lines: readonly string[]
}

export function remoteCopyFile(dataRoot: string, machine: string): string {
  return `${dataRoot}/${OPQ_DIR}/${OPQ_REMOTE_DIR}/${machine.replace(/[^A-Za-z0-9._-]/g, '_')}.json`
}

export function parseRemoteCopy(text: string): OpqRemoteCopy | undefined {
  let read: unknown
  try {
    read = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(read)) return undefined
  const [at, cause, lines] = [read['at'], orNull(read['cause']), read['lines']]
  return isInstant(at) && cause !== undefined && Array.isArray(lines) ? { at, cause, lines: lines.filter(isText) } : undefined
}

/** The questions a month file holds, in its order; what does not parse is skipped. */
export function opQuestionsOf(text: string | undefined): OpQuestion[] {
  return (text ?? '').split('\n').flatMap(line => parseOpQuestion(line) ?? [])
}

/** The file with `entry` added as its last line. */
export function withQuestion(text: string | undefined, entry: OpQuestion): string {
  const kept = (text ?? '').split('\n').filter(line => line.trim() !== '')
  return [...kept, JSON.stringify(entry)].map(line => `${line}\n`).join('')
}

/** The file with the line of `id` replaced by what `change` makes of it; every other line as it was. */
export function withChanged(text: string | undefined, id: string, change: (entry: OpQuestion) => OpQuestion): string | undefined {
  let found = false
  const lines = (text ?? '').split('\n').filter(line => line.trim() !== '').map(line => {
    const entry = parseOpQuestion(line)
    if (entry === undefined || entry.id !== id) return line
    found = true
    return JSON.stringify(change(entry))
  })
  return found ? lines.map(line => `${line}\n`).join('') : undefined
}
