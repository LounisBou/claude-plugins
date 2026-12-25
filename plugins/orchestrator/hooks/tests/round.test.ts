// hooks/tests/round.test.ts
// The coordinator's round as the module keeps it (round.ts): the entry built from an
// orchestrator's wait, and the marks and links of its text. The question's own
// parsing (choices, recommendation, numbering, fields) is core's, tested in method.test.ts.
import { expect, test } from 'claude-code/testing'
import { textSpans, plainText, prReferences, prPieces, repositoryOwners, roundEntry, roundEntryId, roundPath, isDue, type RoundEntry } from '../round.ts'
import { TWO_QUESTIONS, GLUED_BLOCKS } from './fixtures.ts'
import { parseChoices } from '../../core/method.ts'
import { declaredWait, fingerprint, relayText, RELAY_CAP, type Wait } from '../relay.ts'

const DECIDE = [
  'Question 1 of 1 — merge the scraper pull request now?',
  '_Context._ It is green and reviewed.',
  '- **A** : merge it now — one click, the release goes out today',
  '- **B** : wait for the next review — a day lost, one more pair of eyes',
  '- **C** : close it — the work is dropped',
  '_Recommendation_ : A — it is green and nothing waits on it',
  'You decide: A, B or C?',
].join('\n')

// --- the entry ------------------------------------------------------------------------------

const SINCE = '2026-10-18T18:45:57.000Z'
const AT = '2026-10-18T18:46:00.000Z'

test('an operator wait becomes an open entry: its sender, its question, its choices', () => {
  const wait: Wait = { kind: 'operator', blocks: 'phase 3', question: DECIDE }
  const entry = roundEntry('s-one', 'Orch: belt [a1b2c3]', wait, SINCE, AT)
  expect(entry).toEqual({
    id: `s-one-${fingerprint(wait)}`,
    from: 'Orch: belt [a1b2c3]',
    session: 's-one',
    kind: 'operator',
    since: SINCE,
    blocks: 'phase 3',
    question: DECIDE,
    choices: parseChoices(DECIDE).choices,
    recommendation: 'A',
    status: 'open',
    at: AT,
    answer: null,
  })
})

test('an urgent wait becomes an urgent entry, a plain one does not, and both land on the same id', () => {
  const urgent = roundEntry('s-one', 'Orch: belt', declaredWait({ kind: 'operator', blocks: 'x', urgent: true }, 'Prod is down.')!, SINCE, AT)
  const plain = roundEntry('s-one', 'Orch: belt', declaredWait({ kind: 'operator', blocks: 'x' }, 'Prod is down.')!, SINCE, AT)
  expect(urgent.urgent).toBe(true)
  expect(plain.urgent).toBeUndefined()
  expect(urgent.id).toBe(plain.id)
})

test('with the pane open only an urgent question is due, however old; with no pane every open question is; nothing else is', () => {
  const now = Date.parse('2026-10-24T12:00:00.000Z')
  const at = (since: string, over: Partial<RoundEntry> = {}) => ({ ...roundEntry('s-one', 'Orch: belt', { kind: 'operator', blocks: 'x', question: 'q' }, since, AT), ...over })
  expect(isDue(at('2026-10-24T11:59:00.000Z', { urgent: true }), now, true)).toBe(true)
  expect(isDue(at('2026-10-24T09:00:00.000Z'), now, true)).toBe(false)
  expect(isDue(at('2026-10-24T11:45:00.000Z'), now, true)).toBe(false)
  expect(isDue(at('not a time'), now, true)).toBe(false)
  expect(isDue(at('2026-10-24T11:59:00.000Z'), now, false)).toBe(true)
  expect(isDue(at('2026-10-24T09:00:00.000Z', { status: 'answered', urgent: true }), now, false)).toBe(false)
  expect(isDue(at('2026-10-24T09:00:00.000Z', { kind: 'done', blocks: null }), now, false)).toBe(false)
})

test('done is an entry with nothing blocked', () => {
  const entry = roundEntry('s-one', 'Orch: belt', { kind: 'done', question: 'Everything merged.' }, SINCE, AT)
  expect(entry.kind).toBe('done')
  expect(entry.blocks).toBeNull()
  expect(entry.question).toBe('Everything merged.')
  expect(entry.choices).toEqual([])
  expect(entry.recommendation).toBeNull()
  expect(entry.status).toBe('open')
})

test('the id is sanitised as the store sanitises its keys', () => {
  const wait: Wait = { kind: 'operator', blocks: 'phase 3', question: '' }
  expect(roundEntry('a/b c:d', 'Orch: belt', wait, SINCE, AT).id).toBe(`a_b_c_d-${fingerprint(wait)}`)
  expect(roundEntry('a/b c:d', 'Orch: belt', wait, SINCE, AT).session).toBe('a/b c:d')
})

test('the entry keeps the whole question; the message a remote coordinator receives is still cut, the cut said', () => {
  const long = 'x'.repeat(RELAY_CAP + 10)
  const wait: Wait = { kind: 'operator', blocks: 'phase 3', question: long }
  const entry = roundEntry('s-one', 'Orch: belt', wait, SINCE, AT)
  expect(entry.question).toBe(long)
  expect(relayText('Orch: belt', wait, SINCE).endsWith(`\n\n${'x'.repeat(RELAY_CAP)}\n[cut at ${RELAY_CAP} of ${RELAY_CAP + 10} characters]`)).toBe(true)
})

test('a 2,500-character question is kept whole in its entry', () => {
  const question = `Question 1 of 1 — ${'the whole context, word for word. '.repeat(73)}`.slice(0, 2500)
  expect(question.length).toBe(2500)
  expect(roundEntry('s-one', 'Orch: belt', { kind: 'operator', blocks: 'phase 3', question }, SINCE, AT).question).toBe(question)
})

test('the id of a wait\'s entry is the one its entry carries', () => {
  const wait: Wait = { kind: 'operator', blocks: 'phase 3', question: DECIDE }
  expect(roundEntryId('a/b', wait)).toBe(roundEntry('a/b', 'Orch: belt', wait, SINCE, AT).id)
})

test('the choices of a question cut past the cap are still read', () => {
  const question = `${'x'.repeat(RELAY_CAP)}\n- **A** : one\n- **B** : two\n_Recommendation_ : B`
  const entry = roundEntry('s-one', 'Orch: belt', { kind: 'operator', blocks: 'phase 3', question }, SINCE, AT)
  expect(entry.choices.map(c => c.letter)).toEqual(['A', 'B'])
  expect(entry.recommendation).toBe('B')
})

test('an agent\'s wait is no round entry', () => {
  expect(() => roundEntry('s-one', 'Agent: belt', { kind: 'question', blocks: 'x', question: 'y' }, SINCE, AT)).toThrow()
})

test('the entry file sits in the round directory of the state directory', () => {
  expect(roundPath('/state', 's-one-12-ab')).toBe('/state/round/s-one-12-ab.json')
})

// --- several questions in one entry ------------------------------------------------------------

test('the entry of two questions records the first one\'s choices, so the round reads it as a question with choices', () => {
  const wait: Wait = { kind: 'operator', blocks: 'the version', question: TWO_QUESTIONS }
  const entry = roundEntry('s-1', 'Orch: s', wait, '2026-10-25T11:52:50.299Z', '2026-10-25T11:52:50.302Z')
  expect(entry.question).toBe(TWO_QUESTIONS)
  expect(entry.choices.map(c => c.letter)).toEqual(['A', 'B'])
  expect(entry.choices[0]?.text.startsWith('1.15.0, puis des 1.x.')).toBe(true)
  expect(entry.recommendation).toBe('A')
})

// --- the text's own marks --------------------------------------------------------------------

test('the spans keep inline code and bold as marks, their markers dropped, and join to the plain text', () => {
  const text = 'the **review** is green, see `pr-219` and snake_case_name, *really*'
  expect(textSpans(text)).toEqual([
    { text: 'the ' },
    { text: 'review', bold: true },
    { text: ' is green, see ' },
    { text: 'pr-219', code: true },
    { text: ' and snake_case_name, ' },
    { text: 'really', italic: true },
  ])
  expect(textSpans(text).map(span => span.text).join('')).toBe(plainText(text))
  expect(textSpans('')).toEqual([])
})

test('the references to a pull request are found one each, glued by a slash, a comma or nothing', () => {
  expect(prReferences('merge of infra#195/infra#196, geo-git-flow#21,geo-git-flow#22 and api#7api#8')).toEqual([
    { at: 9, text: 'infra#195', repo: 'infra', number: 195 },
    { at: 19, text: 'infra#196', repo: 'infra', number: 196 },
    { at: 30, text: 'geo-git-flow#21', repo: 'geo-git-flow', number: 21 },
    { at: 46, text: 'geo-git-flow#22', repo: 'geo-git-flow', number: 22 },
    { at: 66, text: 'api#7', repo: 'api', number: 7 },
    { at: 71, text: 'api#8', repo: 'api', number: 8 },
  ])
  expect(prReferences('issue #12 and a#b')).toEqual([])
})

test('the owners of the repositories the module knows, by the repository\'s name', () => {
  const owners = repositoryOwners(['LounisBou/infra', null, 'geonative/geo-git-flow#21', 'not a repository', 'LounisBou/infra#7'])
  expect([...owners]).toEqual([['infra', 'LounisBou'], ['geo-git-flow', 'geonative']])
})

test('a repository name two owners hold has no owner: no guess', () => {
  const owners = repositoryOwners(['LounisBou/infra', 'other/infra', 'third/infra#2', 'geonative/api'])
  expect([...owners]).toEqual([['api', 'geonative']])
  expect(prPieces('see infra#5 and api#7', owners)).toEqual([
    'see infra#5 and ',
    { href: 'https://github.com/geonative/api/pull/7', text: 'api#7' },
  ])
})

test('an owner written in the text is the owner of the link, whatever the known one', () => {
  const owners = new Map([['infra', 'LounisBou']])
  expect(prPieces('merge other/infra#5, then infra#6', owners)).toEqual([
    'merge ',
    { href: 'https://github.com/other/infra/pull/5', text: 'other/infra#5' },
    ', then ',
    { href: 'https://github.com/LounisBou/infra/pull/6', text: 'infra#6' },
  ])
  expect(prPieces('merge other/infra#5', new Map())).toEqual([
    'merge ',
    { href: 'https://github.com/other/infra/pull/5', text: 'other/infra#5' },
  ])
  expect(prReferences('other/infra#5')).toEqual([{ at: 0, text: 'other/infra#5', repo: 'infra', number: 5, owner: 'other' }])
  expect(prReferences('see LounisBou/.github#3 now')).toEqual([{ at: 4, text: 'LounisBou/.github#3', repo: '.github', number: 3, owner: 'LounisBou' }])
})

test('a reference stuck to the word or the sign before it is still linked', () => {
  const owners = new Map([['infra', 'acme']])
  expect(prPieces('done at the end.infra#195 and (-infra#196', owners)).toEqual([
    'done at the end.',
    { href: 'https://github.com/acme/infra/pull/195', text: 'infra#195' },
    ' and (-',
    { href: 'https://github.com/acme/infra/pull/196', text: 'infra#196' },
  ])
  expect(prReferences('.infra#1 -infra#2')).toEqual([
    { at: 1, text: 'infra#1', repo: 'infra', number: 1 },
    { at: 10, text: 'infra#2', repo: 'infra', number: 2 },
  ])
})

test('a glued pair of references whose owner is known: each its own link, the slash between them plain', () => {
  const owners = new Map([['infra', 'acme'], ['geo-git-flow', 'acme']])
  expect(prPieces(GLUED_BLOCKS, owners)).toEqual([
    'merge of ',
    { href: 'https://github.com/acme/infra/pull/195', text: 'infra#195' },
    '/',
    { href: 'https://github.com/acme/infra/pull/196', text: 'infra#196' },
    ' (staging lot content), E2E waiver for ',
    { href: 'https://github.com/acme/geo-git-flow/pull/21', text: 'geo-git-flow#21' },
    '/',
    { href: 'https://github.com/acme/geo-git-flow/pull/22', text: 'geo-git-flow#22' },
  ])
})

test('a reference whose owner is unknown stays plain text', () => {
  expect(prPieces('see infra#195 and api#7', new Map([['api', 'acme']]))).toEqual([
    'see infra#195 and ',
    { href: 'https://github.com/acme/api/pull/7', text: 'api#7' },
  ])
  expect(prPieces('no reference here', new Map())).toEqual(['no reference here'])
  expect(prPieces('', new Map())).toEqual([''])
})
