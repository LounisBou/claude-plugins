import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { openings } from './opening.ts'

const user = (prompt: string, content: unknown, kind?: string, uuid = 'u') => ({ type: 'user', promptId: prompt, uuid, message: { content }, ...(kind === undefined ? {} : { origin: { kind } }) })
const of = (...entries: Record<string, unknown>[]) => {
  const all = openings()
  for (const entry of entries) all.add(entry)
  return all.of('p')
}
const sent = (text: string): string => `The orchestrator plugin sent a message:\n${text}`

test('a turn is opened by who sent its first message, a module\'s named by its cause', () => {
  assert.deepEqual(of(user('p', 'do it', 'human')), { opened_by: 'operator', stop_refusals: 0 })
  assert.deepEqual(of(user('p', 'hi', 'peer')), { opened_by: 'session', stop_refusals: 0 })
  assert.deepEqual(of(user('p', 'done', 'task-notification')), { opened_by: 'task', stop_refusals: 0 })
  assert.deepEqual(of(user('p', 'go on')), { opened_by: 'other', stop_refusals: 0 })
  const cause = (text: string) => of(user('p', [{ type: 'text', text: sent(text) }], 'plugin'))?.cause
  assert.equal(cause('[module] 3 to-dos of your list are due: …'), 'todo-due')
  assert.equal(cause('[module] acme/app#12 merged'), 'pr-event')
  assert.equal(cause('[module] acme/app#12 CI red on abc'), 'pr-attention')
  assert.equal(cause('[module] What your workers sent since your last turn'), 'worker-messages')
  assert.equal(cause('[module] Work: x busy 2h05 in one turn — read its tree'), 'worker-busy')
  assert.equal(cause('[module] Review: x (/dev/ttys004, session ab-cd) closed'), 'worker-closing')
  assert.equal(cause('[module] row 12 (acme-app) is closed: its worker Work: x'), 'row-closed')
  assert.equal(cause('[orchestrator module] Your context was compacted in place at the context gate. Read your state again'), 'relief')
  assert.equal(cause('[orchestrator module] Your operator asks you, by /question (q-1):'), 'question')
  assert.equal(cause('[module] something new'), 'other')
})

test('the stop hooks\' refusals of the turn are counted, its tool results ignored, another prompt unknown', () => {
  const refusal = (uuid: string) => user('p', 'Stop hook feedback:\n[x] not yet', undefined, uuid)
  assert.deepEqual(of(user('p', [{ type: 'tool_result' }]), user('p', 'do it', 'human'), refusal('a'), refusal('b'), refusal('b')), { opened_by: 'operator', stop_refusals: 2 })
  assert.equal(of(user('q', 'do it', 'human')), undefined)
  // A later message of the turn read first gives way to the one that opened it.
  assert.equal(of({ ...user('p', 'and also', 'peer'), timestamp: '2026-11-10T10:05:00Z' }, { ...user('p', 'do it', 'human'), timestamp: '2026-11-10T10:00:00Z' })?.opened_by, 'operator')
})
