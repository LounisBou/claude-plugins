// What the pages are given, read from the fixture's files.
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { filesReader } from '../server/files.ts'
import type { Detail, Snapshot } from '../server/model.ts'
import { cardId, readSnapshot } from '../server/state.ts'
import { OPEN_ROWS, writeFixture } from './fixture.ts'

const NOW = new Date('2026-03-10T10:00:00Z')
const made: string[] = []
after(() => made.forEach(dir => rmSync(dir, { recursive: true, force: true })))

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'dashboard-'))
  made.push(root)
  writeFixture(root, NOW)
  return root
}
const read = (root: string): Snapshot => readSnapshot(filesReader(), root, NOW)
function detailOf(snapshot: Snapshot, name: string): Detail {
  const detail = snapshot.details.get(cardId(name))
  assert.ok(detail, `no card for ${name}`)
  return detail
}

describe('the cards', () => {
  const snapshot = read(fixture())
  it('gives one card per orchestration: running, asleep, owner of a record, holder of a to-do, asker', () => {
    assert.deepEqual(snapshot.overview.cards.map(card => [card.name, card.presence, card.machine]), [
      ['Orch: boutique', 'live', 'atelier-1'], ['Orch: application mobile', 'remote', 'atelier-2'], ['Orch: site vitrine', 'asleep', 'atelier-1'],
      ['Orch: archives', 'asleep', 'atelier-1'], ['Orch: étude#12', 'asleep', 'atelier-1'], ['tri', 'none', 'atelier-1'], ['Coord: général', 'live', 'atelier-1'],
    ])
  })
  it('shows every open row of every record, under the orchestration that owns it', () => {
    const all = Object.values(OPEN_ROWS).reduce((sum, count) => sum + count, 0)
    assert.equal(snapshot.overview.totals.rows, all)
    for (const [project, count] of Object.entries(OPEN_ROWS)) {
      const record = [...snapshot.details.values()].flatMap(detail => detail.records).find(one => one.project === project)
      assert.deepEqual(record, { project, counted: count, shown: count })
    }
    assert.equal(detailOf(snapshot, 'Orch: boutique').rowList.length, OPEN_ROWS.atelier)
    assert.equal(detailOf(snapshot, 'tri').rowList.length, OPEN_ROWS.tri)
  })
  it('counts the open pull requests, the open questions and the open to-dos', () => {
    const { prs, questions, todos, goals, reports } = detailOf(snapshot, 'Orch: boutique')
    assert.deepEqual({ prs, questions, todos, goals, reports }, { prs: 2, questions: 1, todos: 3, goals: { met: 1, total: 3 }, reports: 2 })
  })
  it('finds a list whose file name dropped a character of its holder', () => assert.equal(detailOf(snapshot, 'Orch: étude#12').todos, 1))
})

describe('a row', () => {
  const states = new Map(detailOf(read(fixture()), 'Orch: boutique').rowList.map(row => [row.id, row.state]))
  for (const [id, state, why] of [
    [12, 'working', 'its agent runs'], [11, 'working', 'its pull request is open'], [10, 'due', 'its date passed'], [9, 'ready', 'nothing blocks it'], [7, 'waiting', 'its blocking row is open'],
    [6, 'waiting', 'an install cannot be read here'], [5, 'waiting', 'its date is to come'], [4, 'deferred', 'the operator put it off'],
  ] as const) it(`is ${state} when ${why}`, () => assert.equal(states.get(id), state))
  it('is ready once the pull request it waited for is merged', () => {
    assert.equal(detailOf(read(fixture()), 'Orch: site vitrine').rowList.find(row => row.id === 5)?.state, 'ready')
  })
})

describe('the files', () => {
  it('says when a record holds an open row that cannot be read', () => {
    const root = fixture()
    appendFileSync(join(root, 'briefs/tri/dispatch-record.jsonl'), '{"id": 2, "state": "open", "label": "coup')
    assert.deepEqual(detailOf(read(root), 'tri').records, [{ project: 'tri', counted: 2, shown: 1 }])
  })
  it('reads a changed file again', () => {
    const root = fixture()
    const files = filesReader()
    assert.equal(readSnapshot(files, root, NOW).overview.totals.rows, 14)
    writeFileSync(join(root, 'briefs/tri/dispatch-record.jsonl'), '')
    assert.equal(readSnapshot(files, root, NOW).overview.totals.rows, 13)
  })
  it('gives an empty home on a machine without data', () => {
    const { overview } = read(join(tmpdir(), 'dashboard-none'))
    assert.deepEqual([overview.cards, overview.readAt], [[], null])
  })
  it('are left as they were', () => {
    const root = fixture()
    const state = (): unknown[] => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name)).map(path => [path, statSync(path).mtimeMs, readFileSync(path, 'utf8')])
    const before = state()
    read(root)
    assert.deepEqual(state(), before)
  })
})
