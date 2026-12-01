// hooks/remote-round.ts
// What crosses between machines about a question, read over ssh by the coordinator's machine
// (remote-pull.ts) or written there into an owner's inbox: an orchestrator's closing proposal,
// the entry its turn's end built, left under its data root for the pull (supervision.ts
// leaveProposal) and entered in the coordinator's round with where it came from (`origin`); and the
// lines of a question asked with `ask` (remote-asked.ts), its reply and the acknowledgment of a
// read. Pure on purpose: the handlers hold the $ and pass their reads in here.
import { cutQuestion, RELAY_CAP } from './relay.ts'
import { parseChoices } from '../core/method.ts'
import type { RoundEntry } from './round.ts'
import { roleOf } from './session-name.ts'
import { BLOCKS_CAP, cleanBlocks } from './remote-row.ts'

// The receiver's caps on each field: an entry or a line past any of them is refused whole, never cut.
const NAME_CAP = 120                       // remote-row.ts's own
const MACHINE_CAP = 64                     // machineLabel's cut
const STAMP_CAP = 40                       // remote-row.ts's own
const SESSION_CAP = 128                    // a host session id is a uuid, 36 characters
// The fingerprint after the session id: the text's length, a dash, FNV-1a's 32 bits in hex.
const FINGERPRINT_CAP = 12 + 1 + 8
const ID_CAP = SESSION_CAP + 1 + FINGERPRINT_CAP
// The question as cutQuestion leaves it: the cap, then the cut said with the whole length,
// a length of up to twelve digits.
const QUESTION_CAP = cutQuestion('x'.repeat(RELAY_CAP + 1)).length - String(RELAY_CAP + 1).length + 12
// JSON writes one character as six at most (`\u001f`).
const JSON_ESCAPE = 6

// The fields a left entry carries: the entry's as roundEntry builds them, and the sender's machine.
// No `origin`, which only the receiver writes, and no `movedFrom`, which only a succession does.
// The urgent mark is carried when the entry has it.
const FIELDS = ['id', 'from', 'session', 'kind', 'since', 'blocks', 'question', 'choices', 'recommendation', 'status', 'at', 'answer', 'machine'] as const

// An id of roundEntryId's shape: the session id as the store sanitises it, then the fingerprint.
const ID_SHAPE = /^[A-Za-z0-9._-]+-\d{1,12}-[0-9a-f]{1,8}$/

// The entry of a wait as it is left for the coordinator's pull (supervision.ts leaveProposal): its
// question cut at the cap known to cross and the cut said (the operator's ruling 5.4), what it
// blocks cut as a row's is, and the machine it was asked on. A control character of what it blocks
// or of who asks is a space before the cut: the receiver's line() refuses any, and a wait's text
// must never make its entry refused.
export function leftEntry(entry: RoundEntry, machine: string): Record<string, unknown> {
  const { origin: _origin, movedFrom: _moved, ...sent } = entry
  return {
    ...sent,
    from: spaced(sent.from),
    blocks: sent.blocks === null ? null : cleanBlocks(sent.blocks),
    question: cutQuestion(sent.question),
    machine,
  }
}

// The receiver's whole check of a left entry: the exact field set (the urgent mark alone optional, and
// the consent subject an older sender still carries dropped), each field's type and bounds, an open and unanswered entry of an
// orchestrator, an id of its session. The choices and the recommendation are read again from
// the question, never taken from the line. Anything else is null.
export function parseLeftEntry(o: Record<string, unknown>): { entry: RoundEntry; machine: string } | null {
  const { consent: _consent, ...rest } = o
  const keys = Object.keys(rest)
  const urgent = keys.includes('urgent')
  if (keys.length !== FIELDS.length + (urgent ? 1 : 0) || !FIELDS.every(field => keys.includes(field))) return null
  if (urgent && (o['urgent'] !== true || o['kind'] !== 'operator')) return null
  if (!line(o['from'], NAME_CAP) || roleOf(o['from'] as string) !== 'orchestrator') return null
  if (!line(o['session'], SESSION_CAP) || !idOf(o['id'], o['session'] as string)) return null
  if (!stamp(o['since']) || !stamp(o['at'])) return null
  if (o['kind'] === 'operator') {
    if (!line(o['blocks'], BLOCKS_CAP)) return null
  } else if (o['kind'] !== 'done' || o['blocks'] !== null) return null
  if (typeof o['question'] !== 'string' || o['question'].length > QUESTION_CAP) return null
  if (!Array.isArray(o['choices']) || !(o['recommendation'] === null || typeof o['recommendation'] === 'string')) return null
  if (o['status'] !== 'open' || o['answer'] !== null) return null
  if (!line(o['machine'], MACHINE_CAP) || !/^[A-Za-z0-9_-]+$/.test(o['machine'] as string)) return null
  const { machine, ...entry } = rest as unknown as RoundEntry & { machine: string }
  return { entry: { ...entry, ...parseChoices(entry.question) }, machine }
}

// The address of an owner's machine reached over ssh: its label in the machine file. Any other
// address a replica holds is a session's.
export const SSH_ADDRESS = /^ssh:([a-z0-9_-]{1,64})$/

// The lines of a question asked with `ask` (question.ts) written into its owner's inbox: `reply`,
// the operator's answer or the coordinator's withdrawal given on the replica's machine, its `seq`
// the replica's when given; and `[module-q-ack]`, the acknowledgment of the owner's object read at
// that `seq` (`asked`).
export const Q_MARKER = '[module-q] '
export const Q_ACK_MARKER = '[module-q-ack] '
export type QReply = { status: 'answered' | 'withdrawn'; text: string; by: 'pane' | 'coordinator'; at: string; settler: string }
export type QAck = { id: string; seq: number; of: 'asked' }

// The id `ask` gives (question.ts askId): `q-`, the session's twelve characters, the instant and a random part, in base 36.
const ASKED_ID_SHAPE = /^q-[A-Za-z0-9_-]{1,12}-[0-9a-z]{1,12}-[0-9a-z]{4}$/
// A reply's own texts: the answer as the pane's field takes it, a name, a stamp.
const REPLY_TEXT_CAP = 8000

// The cap on the whole line: the marker, the id and seq around the reply at its cap.
export const Q_LINE_CAP = Q_MARKER.length + JSON.stringify({ id: '', seq: Number.MAX_SAFE_INTEGER, event: { kind: 'reply', reply: {} } }).length + ID_CAP
  + JSON_ESCAPE * (REPLY_TEXT_CAP + NAME_CAP + STAMP_CAP)
const Q_ACK_LINE_CAP = Q_ACK_MARKER.length + JSON.stringify({ id: '', seq: Number.MAX_SAFE_INTEGER, of: 'asked' }).length + ID_CAP

/** The answer or withdrawal given on the replica's machine, written to the owner, at the seq the replica held. */
export function qReplyLine(id: string, seq: number, reply: QReply): string {
  return Q_MARKER + JSON.stringify({ id, seq, event: { kind: 'reply', reply: { ...reply, text: reply.text.slice(0, REPLY_TEXT_CAP) } } })
}

// The reader's whole check: the marker, the cap, the three fields, a reply passing its own check,
// an id `ask` gives. Anything else is null.
export function parseQ(body: string): { id: string; seq: number; event: { kind: 'reply'; reply: QReply } } | null {
  const o = markedObject(body, Q_MARKER, Q_LINE_CAP)
  if (!o || Object.keys(o).length !== 3 || !askedId(o['id']) || !Number.isSafeInteger(o['seq'])) return null
  const raw = o['event']
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { kind, ...fields } = raw as Record<string, unknown>
  const reply = kind === 'reply' && Object.keys(fields).length === 1 ? replyOf(fields['reply']) : null
  return reply ? { id: o['id'] as string, seq: o['seq'] as number, event: { kind: 'reply', reply } } : null
}

export function qAckLine(ack: QAck): string {
  return Q_ACK_MARKER + JSON.stringify(ack)
}

export function parseQAck(body: string): QAck | null {
  const o = markedObject(body, Q_ACK_MARKER, Q_ACK_LINE_CAP)
  if (!o || Object.keys(o).length !== 3 || !askedId(o['id']) || !Number.isSafeInteger(o['seq']) || o['of'] !== 'asked') return null
  return { id: o['id'] as string, seq: o['seq'] as number, of: 'asked' }
}

/** An id `ask` gives: a read from another machine names no other file. */
export function askedId(v: unknown): boolean {
  return typeof v === 'string' && ASKED_ID_SHAPE.test(v)
}

// A reply's exact fields: its status, its text within its cap, who gave it, when, and its settler's name.
function replyOf(v: unknown): QReply | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (Object.keys(o).length !== 5) return null
  if (o['status'] !== 'answered' && o['status'] !== 'withdrawn') return null
  if (o['by'] !== 'pane' && o['by'] !== 'coordinator') return null
  if (typeof o['text'] !== 'string' || o['text'].trim() === '' || o['text'].length > REPLY_TEXT_CAP) return null
  if (!stamp(o['at']) || !line(o['settler'], NAME_CAP)) return null
  return { status: o['status'], text: o['text'], by: o['by'], at: o['at'] as string, settler: o['settler'] as string }
}

function spaced(text: string): string {
  return text.replace(/[\u0000-\u001f]/g, ' ')
}

function markedObject(body: string, marker: string, cap: number): Record<string, unknown> | null {
  const text = body.trim()
  if (!text.startsWith(marker) || text.length > cap) return null
  try {
    const raw: unknown = JSON.parse(text.slice(marker.length))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
  } catch {
    return null
  }
}

// A one-line text, not empty, within its cap.
function line(v: unknown, cap: number): boolean {
  return typeof v === 'string' && v.length > 0 && v.length <= cap && !/[\u0000-\u001f]/.test(v)
}

function stamp(v: unknown): boolean {
  return line(v, STAMP_CAP) && Number.isFinite(Date.parse(v as string))
}

// An id of the entry's own session: roundEntryId's sanitising of it, then the fingerprint.
function idOf(id: unknown, session: string): boolean {
  if (typeof id !== 'string' || id.length > ID_CAP || !ID_SHAPE.test(id)) return false
  const prefix = `${session.replace(/[^A-Za-z0-9._-]/g, '_')}-`
  return id.startsWith(prefix) && /^\d{1,12}-[0-9a-f]{1,8}$/.test(id.slice(prefix.length))
}
