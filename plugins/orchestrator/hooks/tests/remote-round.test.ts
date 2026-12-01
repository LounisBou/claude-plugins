// hooks/tests/remote-round.test.ts
// What crosses between machines about a question (remote-round.ts). A remote orchestrator's entry
// left for the coordinator's pull: round-tripped whole, refused whole by its reader past its caps,
// with a field more or less, of a wrong type, sent with an origin, already answered, or under an id
// that is no entry's; a long question cut at the cap and the cut said. The reply written into an
// owner's inbox, `[module-q]`, and the acknowledgment of a read, `[module-q-ack]`, each refused whole
// past their own checks.
import { expect, test } from 'claude-code/testing'
import {
  Q_LINE_CAP, Q_MARKER, Q_ACK_MARKER, leftEntry, parseLeftEntry, parseQ, qAckLine, qReplyLine, parseQAck, type QReply,
} from '../remote-round.ts'
import { roundEntry, type RoundEntry } from '../round.ts'
import { RELAY_CAP } from '../relay.ts'

const QUESTION = 'Merge #12 now?\n- **A** : merge it\n- **B** : wait\n_Recommendation_ : A'
const SINCE = '2026-10-30T10:00:00.000Z'
const AT = '2026-10-30T10:00:01.000Z'

function asked(over: Partial<{ question: string; urgent: boolean; kind: 'operator' | 'done' }> = {}): RoundEntry {
  const question = over.question ?? QUESTION
  const wait = over.kind === 'done'
    ? { kind: 'done' as const, question }
    : { kind: 'operator' as const, blocks: 'phase 3', question, ...(over.urgent ? { urgent: true as const } : {}) }
  return roundEntry('s-remote', 'Orch: belt', wait, SINCE, AT)
}

// The entry left for the pull, as its file holds it.
function left(entry: RoundEntry, machine = 'far'): Record<string, unknown> {
  return JSON.parse(JSON.stringify(leftEntry(entry, machine))) as Record<string, unknown>
}

// The left entry, changed by `edit`.
function edited(edit: (o: Record<string, unknown>) => void, entry = asked()): Record<string, unknown> {
  const o = left(entry)
  edit(o)
  return o
}

test('an entry round-trips: the entry whole, and the machine it was asked on', () => {
  for (const entry of [asked(), asked({ urgent: true }), asked({ kind: 'done', question: 'All merged.' })]) {
    expect(parseLeftEntry(left(entry))).toEqual({ entry, machine: 'far' })
  }
  expect(parseLeftEntry(left(asked()))!.entry.choices.map(c => c.letter)).toEqual(['A', 'B'])
})

const WAIVER = { kind: 'e2e-waiver' as const, repo: 'acme/thing', pr: 12 }

test('the consent subject an older sender still carries is dropped, and the entry read whole', () => {
  const entry = asked({ urgent: true })
  expect(parseLeftEntry(left({ ...entry, consent: WAIVER } as typeof entry))).toEqual({ entry, machine: 'far' })
})

test('a long question is cut at the cap known to cross, and the cut said', () => {
  const long = asked({ question: 'x'.repeat(RELAY_CAP + 500) })
  const read = parseLeftEntry(left(long))!
  expect(read.entry.question).toBe(`${'x'.repeat(RELAY_CAP)}\n[cut at ${RELAY_CAP} of ${RELAY_CAP + 500} characters]`)
  expect(read.entry.id).toBe(long.id)
})

test('the choices and the recommendation are read from the question, never taken from the line', () => {
  const read = parseLeftEntry(edited(o => {
    o['choices'] = [{ letter: 'A', text: 'force-push main' }, { letter: 'B', text: 'x' }]
    o['recommendation'] = 'B'
  }))!
  expect(read.entry.choices).toEqual(asked().choices)
  expect(read.entry.recommendation).toBe('A')
})

const refusals: [string, Record<string, unknown>][] = [
  ['past the cap', edited(o => { o['question'] = 'x'.repeat(2 * RELAY_CAP) })],
  ['a field more', edited(o => { o['extra'] = 1 })],
  ['a field missing', edited(o => { delete o['since'] })],
  ['the machine missing', edited(o => { delete o['machine'] })],
  ['an origin sent', edited(o => { o['origin'] = { machine: 'far', address: 'uds:/tmp/x.sock' } })],
  ['a movedFrom sent', edited(o => { o['movedFrom'] = 's-old' })],
  ['an answered entry', edited(o => { o['status'] = 'answered' })],
  ['an answer carried', edited(o => { o['answer'] = { text: 'A', by: 'pane', at: AT } })],
  ['a malformed id', edited(o => { o['id'] = '../../etc/passwd' })],
  ["another session's id", edited(o => { o['id'] = (o['id'] as string).replace('s-remote', 's-other') })],
  ['a kind of no entry', edited(o => { o['kind'] = 'delivered' })],
  ['a done carrying blocks', edited(o => { o['blocks'] = 'x' }, asked({ kind: 'done' }))],
  ['an operator wait blocking nothing', edited(o => { o['blocks'] = null })],
  ['a question of a wrong type', edited(o => { o['question'] = 12 })],
  ['a stamp that is none', edited(o => { o['since'] = 'yesterday' })],
  ['a sender that is no orchestrator', edited(o => { o['from'] = 'Coord: ops' })],
  ['a machine of other letters', edited(o => { o['machine'] = 'far/../x' })],
  ['an urgent mark other than true', edited(o => { o['urgent'] = false })],
  ['choices of a wrong type', edited(o => { o['choices'] = 'A' })],
]
for (const [label, o] of refusals) {
  test(`a left entry with ${label} is refused whole`, () => {
    expect(parseLeftEntry(o)).toBeNull()
  })
}

test('control characters in what a wait blocks or who asks never make its left entry refused', () => {
  const entry = { ...asked(), blocks: 'phase\t3\nnext\u0001', from: 'Orch: be\tlt' }
  const read = parseLeftEntry(left(entry))
  expect(read?.entry.blocks).toBe('phase 3 next ')
  expect(read?.entry.from).toBe('Orch: be lt')
})

// --- the reply written into the owner's inbox, and the acknowledgment of a read -------------------

const ASKED_ID = 'q-s-remote-mx3rttic-ymyv'
const REPLY: QReply = { status: 'answered', text: 'A : merge it', by: 'pane', at: AT, settler: 'Coord: ops [abc]' }

// The reply line's object, its reply changed by `edit`.
function replyEdited(edit: (o: Record<string, unknown>) => void): string {
  const line = JSON.parse(qReplyLine(ASKED_ID, 3, REPLY).slice(Q_MARKER.length)) as { event: { reply: Record<string, unknown> } }
  edit(line.event.reply)
  return Q_MARKER + JSON.stringify(line)
}

test('a reply round-trips on one line under its id and seq, its text over several lines kept inside it', () => {
  expect(parseQ(qReplyLine(ASKED_ID, 3, REPLY))).toEqual({ id: ASKED_ID, seq: 3, event: { kind: 'reply', reply: REPLY } })
  const withdrawn: QReply = { ...REPLY, status: 'withdrawn', by: 'coordinator', text: 'not needed:\nmerged by hand' }
  const line = qReplyLine(ASKED_ID, 4, withdrawn)
  expect(line.includes('\n')).toBe(false)
  expect(parseQ(`  ${line}\n`)).toEqual({ id: ASKED_ID, seq: 4, event: { kind: 'reply', reply: withdrawn } })
})

const replyRefusals: [string, string][] = [
  ['no marker', qReplyLine(ASKED_ID, 3, REPLY).slice(Q_MARKER.length)],
  ['the acknowledgment marker', qReplyLine(ASKED_ID, 3, REPLY).replace(Q_MARKER, Q_ACK_MARKER)],
  ['a whole line past the cap', Q_MARKER + ' '.repeat(Q_LINE_CAP) + qReplyLine(ASKED_ID, 3, REPLY).slice(Q_MARKER.length)],
  ['not json', `${Q_MARKER}{"id":`],
  ['an array', `${Q_MARKER}[]`],
  ['an id `ask` never gives', qReplyLine('s-remote-9-abc', 3, REPLY)],
  ['a path for an id', qReplyLine('../../etc/passwd', 3, REPLY)],
  ['a field more', replyEdited(o => { o['more'] = 1 })],
  ['a field missing', replyEdited(o => { delete o['settler'] })],
  ['a status of no reply', replyEdited(o => { o['status'] = 'refused' })],
  ['a giver of no reply', replyEdited(o => { o['by'] = 'tab' })],
  ['a blank text', replyEdited(o => { o['text'] = '  ' })],
  ['a time that is no stamp', replyEdited(o => { o['at'] = 'yesterday' })],
  ['a settler over two lines', replyEdited(o => { o['settler'] = 'Coord:\nops' })],
]
for (const [label, line] of replyRefusals) {
  test(`a reply with ${label} is refused whole`, () => {
    expect(parseQ(line)).toBeNull()
  })
}

test('an event of any other kind than a reply is refused whole: the earlier releases\' ask, answer and push', () => {
  const o = JSON.parse(qReplyLine(ASKED_ID, 3, REPLY).slice(Q_MARKER.length)) as Record<string, unknown>
  for (const event of [{ kind: 'ask', entry: left(asked()) }, { kind: 'answer', since: SINCE, text: 'A', at: AT, readable: 'A' }, { kind: 'asked', object: { id: ASKED_ID, seq: 3 } }]) {
    expect(parseQ(Q_MARKER + JSON.stringify({ ...o, event }))).toBeNull()
  }
  expect(parseQ(Q_MARKER + JSON.stringify({ ...o, seq: 'one' }))).toBeNull()
  expect(parseQ(Q_MARKER + JSON.stringify({ ...o, more: 1 }))).toBeNull()
})

test('the acknowledgment of a read names the owner\'s object at its seq, and nothing else', () => {
  const ack = qAckLine({ id: ASKED_ID, seq: 5, of: 'asked' })
  expect(ack.startsWith(Q_ACK_MARKER)).toBe(true)
  expect(parseQAck(` ${ack}\n`)).toEqual({ id: ASKED_ID, seq: 5, of: 'asked' })
  for (const bad of [{ id: ASKED_ID, seq: 5, of: 'reply' }, { id: ASKED_ID, seq: 5, of: 'ask' }, { id: 's-remote-9-abc', seq: 5, of: 'asked' }, { id: ASKED_ID, seq: 'five', of: 'asked' }, { id: ASKED_ID, seq: 5, of: 'asked', already: true }]) {
    expect(parseQAck(Q_ACK_MARKER + JSON.stringify(bad))).toBeNull()
  }
  // An acknowledgment is never read as a reply, nor a reply as an acknowledgment.
  expect(parseQ(ack)).toBeNull()
  expect(parseQAck(qReplyLine(ASKED_ID, 5, REPLY))).toBeNull()
})

test('the old acknowledgment lines are no acknowledgment of a read', () => {
  for (const old of [`[module-ack] {"id":"${ASKED_ID}","since":"${SINCE}"}`, `[module-ack-answer] {"id":"${ASKED_ID}","since":"${SINCE}"}`]) {
    expect([parseQAck(old), parseQ(old)]).toEqual([null, null])
  }
})
