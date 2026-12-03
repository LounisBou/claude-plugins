import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Ran } from '../../orchestrator/scripts/lib/process.ts'
import { recordCost, type CostDeps } from './row-cost.ts'

const BRIEF = '/b/phase-brief.md'
const PHASE = '# p — t\n\nYou are the implementer of row 355 of the dispatch record.\n'
const REVIEW = '# p — review: t\nCost row: 355\n\nYou are the REVIEW worker for this round.\n'
const RECORD = '{"id":355,"state":"closed","label":"X"}\n'

const deps = (files: Record<string, string>, ran: Ran = { status: 0, stdout: 'cost: row 355 +0.5 (session s-1)\n', stderr: '' }, started: string | null = null, registered: readonly string[] = []): CostDeps & { calls: string[][]; said: string[] } => {
  const calls: string[][] = []
  const said: string[] = []
  return {
    calls, said, script: '/x/dispatch-record.sh',
    startBrief: session => (session === 's-1' ? started : null),
    registered: () => registered,
    read: path => files[path] ?? null,
    list: dir => Object.keys(files).filter(path => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/')).map(path => path.slice(dir.length + 1)),
    run: async argv => {
      calls.push([...argv])
      return ran
    },
    say: line => said.push(line),
  }
}

const closed = (title = 'Work: x', brief = BRIEF) => ({ session: 's-1', title, brief })

describe('the cost of a worker the launcher closes', () => {
  it('goes on the row its brief names, closed or not, in the record beside the brief', async () => {
    const d = deps({ [BRIEF]: PHASE, '/b/dispatch-record.jsonl': RECORD, '/b/dispatch-record.archive.jsonl': RECORD })
    await recordCost(closed(), d)
    assert.deepEqual(d.calls, [['bash', '/x/dispatch-record.sh', 'cost', '/b/dispatch-record.jsonl', '355', '--session', 's-1']])
    assert.deepEqual(d.said, ['close: cost: row 355 +0.5 (session s-1)'])
  })

  it('goes on the cost row of a review brief', async () => {
    const d = deps({ [BRIEF]: REVIEW, '/b/dispatch-record.jsonl': RECORD })
    await recordCost(closed('Review: 12 r1'), d)
    assert.deepEqual(d.calls.map(argv => argv.slice(2, 5)), [['cost', '/b/dispatch-record.jsonl', '355']])
  })

  it('goes on the record in the brief\'s parent when none beside it holds the row: briefs kept in a directory of their own', async () => {
    const d = deps({ '/o/briefs/review-1014-m1.md': REVIEW, '/o/dispatch.jsonl': RECORD, '/o/briefs/notes.jsonl': '{"id":1}\n' })
    await recordCost(closed('Review: 1014 merge', '/o/briefs/review-1014-m1.md'), d)
    assert.deepEqual(d.calls.map(argv => argv.slice(2, 5)), [['cost', '/o/dispatch.jsonl', '355']])
    const both = deps({ [BRIEF]: PHASE, '/b/dispatch-record.jsonl': RECORD, '/dispatch.jsonl': RECORD })
    await recordCost(closed(), both)
    assert.deepEqual(both.calls.map(argv => argv.slice(2, 5)), [['cost', '/b/dispatch-record.jsonl', '355']])
  })

  it('goes on a registered record outside the briefs tree when it alone holds the row and names the agent', async () => {
    const record = '{"id":355,"state":"closed","agent":"Work: x"}\n'
    const review = '{"id":355,"state":"closed"}\n{"v":1,"ledger":"pr","repo":"o/r","pr":12,"status":"working","agent":"Review: 12 r1","since":"2026-01-01T00:00:00Z","updated":"2026-01-01T00:00:00Z"}\n'
    const files = { '/o/briefs/app/b.md': PHASE, '/o/briefs/app/r.md': REVIEW, '/o/builds/app/record.jsonl': record, '/o/builds/app2/record.jsonl': review, '/o/builds/web/record.jsonl': record }
    const one = deps(files, undefined, null, ['/o/builds/app/record.jsonl', '/o/builds/app2/record.jsonl'])
    await recordCost(closed('Work: x', '/o/briefs/app/b.md'), one)
    await recordCost(closed('Review: 12 r1', '/o/briefs/app/r.md'), one)
    assert.deepEqual(one.calls.map(argv => argv.slice(3, 5)), [['/o/builds/app/record.jsonl', '355'], ['/o/builds/app2/record.jsonl', '355']])
    const two = deps(files, undefined, null, ['/o/builds/app/record.jsonl', '/o/builds/web/record.jsonl'])
    await recordCost(closed('Work: x', '/o/briefs/app/b.md'), two)
    assert.deepEqual(two.calls, [])
  })

  it('goes on the row of the brief its session started on, for a resumed one launched on none', async () => {
    const d = deps({ [BRIEF]: PHASE, '/b/dispatch-record.jsonl': RECORD }, undefined, BRIEF)
    await recordCost(closed('Work: x', ''), d)
    assert.deepEqual(d.calls.map(argv => argv.slice(2, 5)), [['cost', '/b/dispatch-record.jsonl', '355']])
    const none = deps({ [BRIEF]: PHASE, '/b/dispatch-record.jsonl': RECORD })
    await recordCost(closed('Work: x', ''), none)
    assert.deepEqual([none.calls, none.said], [[], []])
  })

  it('is nothing for a session that is no worker, or whose brief names no row', async () => {
    const files = { [BRIEF]: PHASE, '/b/dispatch-record.jsonl': RECORD, '/b/other.md': '# a pass over comments\n' }
    for (const one of [closed('Orch: x'), closed('Audit: x'), closed('Work: x', '/b/other.md')]) {
      const d = deps(files)
      await recordCost(one, d)
      assert.deepEqual([d.calls, d.said], [[], []])
    }
  })

  it('warns, and fails nothing, when the cost cannot be written', async () => {
    const refused = deps({ [BRIEF]: PHASE, '/b/dispatch-record.jsonl': RECORD }, { status: 1, stdout: '', stderr: 'ERROR: cost: could not measure session s-1\n' })
    await recordCost(closed(), refused)
    assert.deepEqual(refused.said, ['close: warning: the cost of Work: x (session s-1) is not written on row 355: ERROR: cost: could not measure session s-1'])
    const norecord = deps({ [BRIEF]: PHASE })
    await recordCost(closed(), norecord)
    assert.deepEqual([norecord.calls, norecord.said], [[], ['close: warning: the cost of Work: x (session s-1) is not written: no dispatch record beside /b/phase-brief.md holds row 355']])
    const nobrief = deps({})
    await recordCost(closed(), nobrief)
    assert.deepEqual(nobrief.said, ['close: warning: the cost of Work: x (session s-1) is not written: its brief /b/phase-brief.md cannot be read'])
  })
})
