// What became of an answered recommendation: how it was answered, what it names, and the fix that
// named the same work after.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decisions, render, type AnswerKind, type Decisions, type Outcome } from './decisions.ts'
import { eventsDir } from './store.ts'

const S = '60ed5626-9879-4041-892a-5db0ff0bad69'
const T = '11111111-2222-4333-8444-555555555555'
const NOW = Date.parse('2026-12-20T00:00:00.000Z')
let ids = 0

const event = (day: string, kind: string, more: Record<string, unknown> = {}): string => JSON.stringify({ v: 1, ts: `2026-${day}T10:00:00.000Z`, event: kind, session: S, ...more })
const question = (day: string, chosen: string, more: Record<string, unknown> = {}): string =>
  event(day, 'question', { title: 'Orch: billing [a1b2c3]', source: 'round_file', id: `q-${++ids}`, kind: 'operator', status: 'answered', recommended: 'A', chosen: [chosen], ...more })
const fix = (day: string, names: string[], more: Record<string, unknown> = {}): string => event(day, 'escape', { source: 'commit', names, ...more })

function read(lines: readonly string[]): Decisions {
  const stateDir = mkdtempSync(join(tmpdir(), 'telemetry-decisions-'))
  try {
    mkdirSync(eventsDir(stateDir), { recursive: true })
    const byDay = new Map<string, string[]>()
    for (const line of lines) {
      const day = (JSON.parse(line) as { ts: string }).ts.slice(0, 10)
      byDay.set(day, [...(byDay.get(day) ?? []), line])
    }
    for (const [day, own] of byDay) writeFileSync(join(eventsDir(stateDir), `${day}.jsonl`), `${own.join('\n')}\n`)
    return decisions(stateDir, Date.parse('2026-11-01T00:00:00Z'), NOW)
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
}
const outcome = (d: Decisions, kind: AnswerKind): Outcome | undefined => d.outcomes.find(one => one.kind === kind)

test('an answer is told by its letter, else by the letter that opens its words', () => {
  const d = read([question('12-01', 'A'), question('12-01', 'other', { opening: 'A' }), question('12-01', 'B'), question('12-01', 'other', { opening: 'C' }), question('12-01', 'other')])
  assert.deepEqual(d.outcomes.map(one => one.questions), [1, 1, 2, 1])
})

test('a withdrawn question, a closing proposal and one read twice are not counted, one with no recommendation is apart', () => {
  const twice = question('12-01', 'A')
  const d = read([twice, twice, question('12-01', '-', { status: 'withdrawn' }), question('12-01', 'A', { kind: 'done' }), question('12-01', 'A', { recommended: undefined })])
  assert.deepEqual([outcome(d, 'followed')?.questions, d.unrecommended], [1, 1])
})

test('a fix naming the same pull request after the answer counts, whatever owner either one wrote', () => {
  const asked = question('12-01', 'A', { pulls: ['me/api#7'] })
  const fixed = (...lines: string[]): number | undefined => outcome(read([asked, ...lines]), 'followed')?.fixed
  assert.equal(fixed(fix('12-03', ['API#7'])), 1)
  assert.equal(fixed(fix('11-30', ['api#7'])), 0)
  assert.equal(fixed(fix('12-16', ['api#7'])), 0)
  assert.equal(fixed(fix('12-03', ['#7', 'api#8', 'web#7'])), 0)
  assert.equal(fixed(fix('12-03', ['api#7'], { target: { repo: 'me/api', pr: 7 } })), 0)
})

test('a row marked escaped counts for the orchestrator that asked, its successor included, and for no other', () => {
  const asked = question('12-01', 'B', { rows: ['12'] })
  const escaped = (title: string): string[] => [event('12-02', 'turn_end', { session: T, title }), event('12-03', 'dispatch', { session: T, sub: 'escaped', row: '12' })]
  assert.equal(outcome(read([asked, ...escaped('Orch: billing [ffffff]')]), 'another choice')?.fixed, 1)
  assert.equal(outcome(read([asked, ...escaped('Orch: other [ffffff]')]), 'another choice')?.fixed, 0)
})

test('a question is followed only when it names its work and has had the whole time', () => {
  const d = outcome(read([question('12-01', 'A'), question('12-01', 'A', { pulls: ['api#7'] }), question('12-15', 'A', { pulls: ['api#8'] }), fix('12-16', ['api#8'])]), 'followed')
  assert.deepEqual([d?.questions, d?.named, d?.followed, d?.fixed], [3, 2, 1, 0])
})

test('render: no rate under the least count, a rate from it', () => {
  const many = (count: number): string[] => Array.from({ length: count }, (_, i) => question('12-01', 'A', { pulls: [`api#${i + 1}`] }))
  assert.match(render(read(many(29)))[1] ?? '', /for 0 of 29 followed: too few to compare \(30 needed\)$/)
  assert.match(render(read([...many(30), fix('12-02', ['api#1', 'api#2', 'api#3'])]))[1] ?? '', /for 3 of 30 followed: 10 %$/)
  assert.match(render(read([]))[0] ?? '', /: 0 answered question\(s\) with a recommendation, 0 without$/)
})
