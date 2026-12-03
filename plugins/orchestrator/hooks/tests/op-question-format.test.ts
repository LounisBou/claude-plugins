// hooks/tests/op-question-format.test.ts
// The format of his questions' store, pure: a line read back as it was written, a line that does
// not parse kept byte for byte by every write and skipped by every reader, the id's scheme, and
// what makes two opens one question.
import { expect, test } from 'claude-code/testing'
import {
  OPQ_VERSION, monthFile, openedAt, opQuestionId, opQuestionsOf, parseOpQuestion, previousMonth, sameQuestion, withChanged, withQuestion,
  type OpQuestion,
} from '../op-question-format.ts'

const entry = (id: string, over: Partial<OpQuestion> = {}): OpQuestion => ({
  v: OPQ_VERSION, id, at: '2026-12-03T08:51:04.000Z', words: 'dis-moi « combien » de lignes\nfait le README', excerpt: 'combien de lignes',
  session: 's-me', name: 'Orch: billing', role: 'orchestrator', orchestration: 'Orch: billing', machine: 'box-1',
  opened_at: '2026-12-03T08:51:09.000Z', status: 'open', answer: null, withdrawn: null, ...over,
})

test('a full entry, open, answered or withdrawn, is read back as it was written', () => {
  const answered = entry('oq-a', { status: 'answered', answer: { text: 'Sept lignes.', at: '2026-12-03T08:52:00.000Z', from: 'message' } })
  const withdrawn = entry('oq-b', { status: 'withdrawn', withdrawn: { reason: 'an order', at: '2026-12-03T08:52:00.000Z' }, excerpt: null, name: null, role: null, orchestration: null })
  for (const one of [entry('oq-c'), answered, withdrawn]) expect(parseOpQuestion(JSON.stringify(one))).toEqual(one)
  expect(opQuestionsOf(withQuestion(withQuestion('', entry('oq-c')), answered))).toEqual([entry('oq-c'), answered])
  // A status its answer contradicts is no entry.
  expect(parseOpQuestion(JSON.stringify({ ...answered, answer: null }))).toBe(undefined)
})

test('a line that does not parse is kept byte for byte by an added question and a changed one, and skipped by the reader', () => {
  const garbage = '{"v":1,"id":"oq-broken", half a line'
  const file = `${JSON.stringify(entry('oq-a'))}\n${garbage}\n${JSON.stringify(entry('oq-b'))}\n`
  const added = withQuestion(file, entry('oq-c'))
  expect(added.split('\n')[1]).toBe(garbage)
  expect(opQuestionsOf(added).map(one => one.id)).toEqual(['oq-a', 'oq-b', 'oq-c'])
  const changed = withChanged(added, 'oq-b', one => ({ ...one, status: 'withdrawn', withdrawn: { reason: 'r', at: '2026-12-03T09:00:00.000Z' } }))
  expect(changed?.split('\n')[1]).toBe(garbage)
  expect(changed?.split('\n')[0]).toBe(JSON.stringify(entry('oq-a')))
  expect(opQuestionsOf(changed).map(one => [one.id, one.status])).toEqual([['oq-a', 'open'], ['oq-b', 'withdrawn'], ['oq-c', 'open']])
  expect(withChanged(file, 'oq-none', one => one)).toBe(undefined)
})

test('an id is safe as a file name, and names the instant it was opened', () => {
  const now = new Date('2026-12-03T08:51:09.000Z')
  const id = opQuestionId('session-1/../a-long-session-id', now, 0.5)
  expect(id).toMatch(/^oq-[A-Za-z0-9_-]{1,12}-[0-9a-z]+-[0-9a-z]{4}$/)
  expect(opQuestionId('', now)).toMatch(/^oq-session-/)
  expect(openedAt(id)).toBe('2026-12-03T08:51:09.000Z')
  expect(openedAt('oq-nobody')).toBe(null)
  expect(monthFile('/d', openedAt(id)!)).toBe('/d/op-questions/2026-12.jsonl')
  expect(previousMonth('2026-03-31T23:00:00Z')).toBe('2026-02-01T00:00:00Z')
})

test('two opens are one question when the session, the prompt and the excerpt are the same, spacing and case aside', () => {
  const one = entry('oq-a')
  expect(sameQuestion(one, 's-me', one.at, one.words, '  Combien  de LIGNES ')).toBe(true)
  expect(sameQuestion(one, 's-other', one.at, one.words, one.excerpt)).toBe(false)
  expect(sameQuestion(one, 's-me', '2026-12-03T09:00:00.000Z', one.words, one.excerpt)).toBe(false)
  expect(sameQuestion(one, 's-me', one.at, one.words, null)).toBe(false)
  expect(sameQuestion({ ...one, excerpt: null }, 's-me', one.at, one.words, null)).toBe(true)
})
