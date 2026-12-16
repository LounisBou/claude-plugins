// hooks/tests/auditor-causes.test.ts
// What wakes a watching auditor, over plain values: a question of its orchestrator left open, the
// whole orchestration at rest with open work, a defect with no agent nor date; each said once, then
// again an hour later while it stands.
import { expect, test } from 'claude-code/testing'
import {
  DEFECT_MS, IDLE_MS, PROOF_ROWS_MS, QUESTION_MS, REMIND_MS,
  defectFindings, idleFinding, openWork, parseMemory, proofFindings, questionFindings, toSay, wakeText,
} from '../auditor-causes.ts'
import { parseAsked, type Asked } from '../question.ts'
import { ledgerLineOf } from '../../core/pr-ledger.ts'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

const asked = (over: Record<string, unknown> = {}): Asked => {
  const entry = parseAsked(JSON.stringify({
    v: 2, id: 'q-1', sender: { session: 's-orch', name: 'Orch: billing [a1]', role: 'orchestrator', machine: 'box' },
    subject: 'a third round', context: 'c', ask: 'Which?', choices: [], recommended: null, why: null,
    blocks: 'the merge', status: 'open', at: ago(QUESTION_MS), answer: null, seq: 1, ...over,
  }))
  if (entry === null) throw new Error('no asked entry')
  return entry
}

// --- a question left open -------------------------------------------------------------------

test('a question of the audited orchestrator wakes once open for the bound, not before', () => {
  const found = questionFindings([asked()], 'Orch: billing', NOW)
  expect(found.map(f => f.key)).toEqual(['question:q-1'])
  for (const part of ['q-1', 'a third round', '15 min']) expect(found[0]?.text).toContain(part)
  expect(questionFindings([asked({ at: ago(QUESTION_MS - 1000) })], 'Orch: billing', NOW)).toEqual([])
})

test('no wake for another orchestration\'s question, a settled one, one he claimed in its tab, or another machine\'s replica', () => {
  const others = [
    asked({ sender: { session: 's', name: 'Orch: other', role: 'orchestrator', machine: 'box' } }),
    asked({ status: 'answered' }),
    asked({ claimed: { typed: 'A', at: ago(0) } }),
    asked({ origin: { machine: 'far', address: 'x' } }),
  ]
  expect(questionFindings(others, 'Orch: billing', NOW)).toEqual([])
})

// --- the orchestration at rest --------------------------------------------------------------

const idle = (since: number) => ({ status: 'idle' as const, since })

test('the orchestration at rest wakes once every session has been idle for the bound, with open work', () => {
  const found = idleFinding([idle(NOW - 2 * IDLE_MS), idle(NOW - IDLE_MS)], ['row 3', 'acme/app#5'], NOW)
  expect(found?.key).toBe(`idle:${NOW - IDLE_MS}`)
  for (const part of ['20 min', 'row 3', 'acme/app#5']) expect(found?.text).toContain(part)
})

test('no rest while one session is busy, rested too shortly, unread or with no instant; none without open work, nor with no session read', () => {
  const old = idle(NOW - 2 * IDLE_MS)
  expect(idleFinding([old, { status: 'busy', since: NOW - 2 * IDLE_MS }], ['row 3'], NOW)).toBeNull()
  expect(idleFinding([old, idle(NOW - IDLE_MS + 1000)], ['row 3'], NOW)).toBeNull()
  expect(idleFinding([old, { status: null, since: NOW - 2 * IDLE_MS }], ['row 3'], NOW)).toBeNull()
  expect(idleFinding([old, { status: 'idle' }], ['row 3'], NOW)).toBeNull()
  expect(idleFinding([old], [], NOW)).toBeNull()
  expect(idleFinding([], ['row 3'], NOW)).toBeNull()
})

test('open work is an open row with an agent or never launched and an open pull request line; a deferred or closed row and a parked line are none', () => {
  const rows = [
    { id: 1, state: 'open', agent: 'Agent: one' },
    { id: 2, state: 'open' },
    { id: 3, state: 'closed', agent: 'Agent: three' },
    { id: 4, state: 'open', agent: 'Agent: four', deferred: 'later, 2026-11-30' },
  ].map(row => JSON.stringify(row)).join('\n')
  const lines = [
    ledgerLineOf({ repo: 'acme/app', pr: 5, status: 'waiting', on: 'CI' }, new Date(NOW)),
    ledgerLineOf({ repo: 'acme/app', pr: 6, status: 'parked', ruling: 'not now' }, new Date(NOW)),
  ]
  expect(openWork([`${rows}\nnot json`], lines)).toEqual(['row 1', 'row 2', 'acme/app#5'])
})

test('an open row nobody launched is open work whatever its class, dated or not, but for a planned reading, a delivered row awaiting its proof and the operator\'s deferral', () => {
  const later = 'until 2999-01-01T00:00:00Z'
  const rows = [
    { id: 1, state: 'open', class: 'defect' },
    { id: 2, state: 'open', class: 'fix', blocker: later },
    { id: 3, state: 'open', class: 'defect', blocker: later, note: 'acme/app#9 merged' },
    { id: 4, state: 'open', class: 'defect', blocker: later, deferred: 'later, 2026-11-30' },
    { id: 5, state: 'open', class: 'feature', blocker: later },
    { id: 6, state: 'open', class: 'module' },
    { id: 7, state: 'open', class: 'investigation', blocker: later },
    { id: 8, state: 'open', class: 'measure' },
  ].map(row => JSON.stringify(row)).join('\n')
  expect(openWork([rows], [], NOW)).toEqual(['row 1', 'row 2', 'row 5', 'row 6'])
})

// --- a defect nobody is on ------------------------------------------------------------------

const DEFECT = { id: 12, keyword: 'LOSTWAKE', subject: 'a wake is lost' }

test('a defect wakes only if still there the bound after its first reading', () => {
  const first = defectFindings([DEFECT], {}, NOW)
  expect(first.findings).toEqual([])
  expect(defectFindings([DEFECT], first.seen, NOW + DEFECT_MS - 1000).findings).toEqual([])
  const later = defectFindings([DEFECT], first.seen, NOW + DEFECT_MS)
  expect(later.findings.map(f => f.key)).toEqual(['defect:12:LOSTWAKE'])
  expect(later.findings[0]?.text).toContain('LOSTWAKE (row 12)')
})

test('a defect that left and came back starts its bound again', () => {
  const first = defectFindings([DEFECT], {}, NOW)
  const gone = defectFindings([], first.seen, NOW + 1000)
  expect(gone.seen).toEqual({})
  expect(defectFindings([DEFECT], gone.seen, NOW + DEFECT_MS).findings).toEqual([])
})

// --- a fix merged with no proof in real use --------------------------------------------------

const MACHINES = ['box', 'iznoserver', 'mini-tech2']
const stamp = (ms: number) => new Date(NOW - ms).toISOString().replace('.000Z', 'Z')
const record = (...rows: Record<string, unknown>[]) => [rows.map(row => JSON.stringify(row)).join('\n')]

test('a merged fix is named with each machine that has no dated proof line, in its note or its closing words', () => {
  const closed = { id: 7, class: 'defect', state: 'closed', closed: stamp(1000), verdict: 'LounisBou/app#9 merged e50ab882. Proof IznoServer 2026-12-02: the tab opened. Proof on mini-tech2 still due.' }
  const found = proofFindings(record(closed), MACHINES, NOW)
  expect(found.map(f => f.key)).toEqual(['proof:7:closed:app#9'])
  for (const part of ['app#9', 'row 7', 'for box, mini-tech2', 'proof <machine>']) expect(found[0]?.text).toContain(part)
  const open = { id: 8, class: 'fix', state: 'open', note: 'app#10 merged; Remaining: proof on box after the deploy 2026-12-02', blocker: 'none' }
  expect(proofFindings(record(open), MACHINES, NOW)[0]?.text).toContain('for box, iznoserver, mini-tech2')
  const proved = { ...open, note: `app#10 merged. ${MACHINES.map(machine => `proof ${machine} 2026-12-02T09:46Z: seen`).join(' ; ')}` }
  expect(proofFindings(record(proved), MACHINES, NOW)).toEqual([])
})

test('a fix said « merged <ref> » is named as one said « <ref> merged » is', () => {
  const closed = { id: 7, class: 'defect', state: 'closed', closed: stamp(1000), verdict: 'merged LounisBou/app#9 e50ab882, merged tool#10' }
  expect(proofFindings(record(closed), MACHINES, NOW).map(f => f.key)).toEqual(['proof:7:closed:app#9,tool#10'])
})

test('no proof is owed by a row not merged, no defect, deferred, dated later, or closed too long ago', () => {
  const merged = { id: 7, class: 'defect', state: 'open', note: 'app#9 merged', blocker: 'none' }
  const others = [
    { ...merged, note: 'app#9 in review, dispatch once app#8 is merged' },
    { ...merged, class: 'feature' },
    { ...merged, deferred: 'later, 2026-11-30' },
    { ...merged, blocker: `until ${stamp(-3600_000)}` },
    { ...merged, state: 'closed', closed: stamp(PROOF_ROWS_MS) },
  ]
  expect(proofFindings(record(...others), MACHINES, NOW)).toEqual([])
})

// --- once per key, then an hourly reminder --------------------------------------------------

test('a merged fix is said once, never again by the hour', () => {
  const finding = { key: 'proof:7:closed:app#9', text: 't' }
  const first = toSay([finding], {}, NOW)
  expect(first.due).toEqual([finding])
  expect(toSay([finding], first.told, NOW + 3 * REMIND_MS).due).toEqual([])
})

test('a finding is said once, again an hour later while it stands; a key told long ago is forgotten', () => {
  const finding = { key: 'question:q-1', text: 't' }
  const first = toSay([finding], {}, NOW)
  expect(first.due).toEqual([finding])
  expect(toSay([finding], first.told, NOW + REMIND_MS - 1000).due).toEqual([])
  expect(toSay([finding], first.told, NOW + REMIND_MS).due).toEqual([finding])
  expect(toSay([], first.told, NOW + REMIND_MS).told).toEqual({})
})

test('a question told while its orchestrator waited is not told again within the hour once it no longer waits, nor the reverse', () => {
  const waited = questionFindings([asked()], 'Orch: billing', NOW, true)
  const first = toSay(waited, {}, NOW)
  expect(first.due).toEqual(waited)
  const unwaited = questionFindings([asked()], 'Orch: billing', NOW + 5 * 60_000)
  expect(toSay(unwaited, first.told, NOW + 5 * 60_000).due).toEqual([])
  const plain = toSay(unwaited, {}, NOW)
  expect(toSay(questionFindings([asked()], 'Orch: billing', NOW + 5 * 60_000, true), plain.told, NOW + 5 * 60_000).due).toEqual([])
})

test('a finding that vanishes for one reading is not said again within the hour', () => {
  const finding = { key: 'defect:12:LOSTWAKE', text: 't' }
  const first = toSay([finding], {}, NOW)
  const missed = toSay([], first.told, NOW + 1000)
  expect(toSay([finding], missed.told, NOW + 2000).due).toEqual([])
})

test('a defect is said once while it stands, and again only once it was gone for the hour and came back', () => {
  const finding = { key: 'defect:12:LOSTWAKE', text: 't' }
  let told = toSay([finding], {}, NOW).told
  for (let hours = 1; hours <= 3; hours += 1) {
    const read = toSay([finding], told, NOW + hours * REMIND_MS)
    expect(read.due).toEqual([])
    told = read.told
  }
  const gone = toSay([], told, NOW + 3 * REMIND_MS + 1000)
  expect(toSay([finding], gone.told, NOW + 3 * REMIND_MS + 2000).due).toEqual([])
  const long = toSay([], told, NOW + 4 * REMIND_MS)
  expect(toSay([finding], long.told, NOW + 4 * REMIND_MS + 1000).due).toEqual([finding])
})

test('the wake names the orchestrator, every finding, and asks that each be sent to it in the turn', () => {
  const text = wakeText('Orch: billing', [{ key: 'a', text: 'first one' }, { key: 'b', text: 'second one' }])
  for (const part of ['[module]', 'Orch: billing', 'first one', 'second one', 'in this turn']) expect(text).toContain(part)
})

test('a wait whose line is cut still ends with its deadline; one whose line holds it says it once', () => {
  const long = `background work — wakes: bash plugins/orchestrator/tests/run-tests.sh > suite4.log 2>&1; ${'x'.repeat(160)} — until 2026-12-02T16:35:24Z`
  const short = 'background work — wakes: the suite — until 2026-12-02T16:35:24Z'
  const lineOf = (blocks: string): string => wakeText('Orch: billing', [], [{ name: 'Work: one', status: null, waiting: 'waiting', blocks }]).split('\n').at(-1)!
  expect(lineOf(long)).toContain('wait declared waiting: background work — wakes:')
  expect(lineOf(long).endsWith(' — until 2026-12-02T16:35:24Z')).toBe(true)
  expect(lineOf(short).split('until').length).toBe(2)
  expect(lineOf('the merge').endsWith(': the merge')).toBe(true)
})

test('what was told and first seen reads back; anything else reads as nothing', () => {
  expect(parseMemory(JSON.stringify({ told: { a: 1, b: 'x' }, seen: { c: 2 } }))).toEqual({ told: { a: 1 }, seen: { c: 2 } })
  for (const text of ['', 'no json', '[]', '{"told":3}']) expect(parseMemory(text)).toEqual({ told: {}, seen: {} })
})
