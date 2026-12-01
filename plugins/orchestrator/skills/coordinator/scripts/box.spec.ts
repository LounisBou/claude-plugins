import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { planAsked } from '../../../hooks/settle.ts'
import { BOX_HOW } from './box.ts'
import { main } from './coordinator.ts'
import { fixture, type Fixture } from './fixture.ts'

const LETTERS = ['A', 'B', 'C', 'D', 'E']

/** A question as `ask` stores it (hooks/question.ts, `v` 2), asked `minute` minutes past ten. */
function asked(id: string, minute: number, texts: readonly string[], fields: Record<string, unknown> = {}): Record<string, unknown> {
  const at = `2026-10-18T10:0${minute}:00.000Z`
  return { v: 2, id, sender: { session: `s-${id}`, name: `Orch: ${id}`, role: 'orchestrator', machine: 'box' }, subject: `subject ${id}`,
    context: `context ${id}`, ask: `ask ${id}?`, choices: texts.map((text, i) => ({ letter: LETTERS[i], text })),
    recommended: texts.length > 0 ? 'A' : null, why: texts.length > 0 ? `why ${id}` : null, blocks: `blocks ${id}`,
    status: 'open', at, answer: null, seq: 1, ...fields }
}

function put(f: Fixture, value: Record<string, unknown>): void {
  mkdirSync(join(f.state, 'round'), { recursive: true })
  writeFileSync(join(f.state, 'round', `${String(value['id'])}.json`), `${JSON.stringify(value)}\n`)
}

function openPane(f: Fixture): Fixture {
  mkdirSync(f.state, { recursive: true })
  writeFileSync(join(f.state, 'pane.json'), JSON.stringify({ session: 's-coord', pid: 5100, tty: '/dev/ttys101' }))
  const table = join(f.root, 'ps')
  writeFileSync(table, '5100 host\n')
  return { ...f, ctx: { ...f.ctx, env: { ...f.ctx.env, COORDINATOR_PS_TABLE: table } } }
}

type Printed = {
  pane: string
  how: string
  waiting: string[]
  screens: { ids: string[]; call: { questions: { question: string; header: string; options: { label: string; description: string }[]; multiSelect: boolean }[] } }[]
  chat: { id: string; question: string }[]
}

const COORD = 'Coord: ops [c0ffee]'
const ORCH = 'Orch: me [a1b2c3]'

/** The boxes as the session `s-me` is given them: the coordinator, which settles every question, unless the case says who runs. */
function boxes(f: Fixture, ...args: string[]): Printed {
  f.out.length = 0
  const who = args.includes('--as') || args.includes('--mine') ? [] : ['--as', COORD]
  const ctx = { ...f.ctx, env: { CLAUDE_CODE_SESSION_ID: 's-me', ...f.ctx.env } }
  assert.equal(main(ctx, ['round', '--box', ...who, ...args]), 0, f.err.join('\n'))
  return JSON.parse(f.out.join('\n')) as Printed
}

/** A question the session `s-me` asked itself. */
const mineOf = (id: string, minute: number) => asked(id, minute, ['yes', 'no'], { sender: { session: 's-me', name: 'Orch: me', role: 'orchestrator', machine: 'box' } })

const idsOf = (printed: Printed) => printed.screens.flatMap(screen => screen.ids)

describe('round --box', () => {
  it('gives each open question its box: its sender, subject, context, question and blocks, the recommended choice first and marked', () => {
    const f = fixture()
    put(f, asked('one', 1, ['wait', 'merge now'], { recommended: 'B', why: 'nothing depends on waiting' }))
    const printed = boxes(f)
    assert.deepEqual(printed.screens, [{ ids: ['one'], call: { questions: [{
      question: 'Question 1/1 — from Orch: one\nsubject one\ncontext one\nask one?\nBlocks: blocks one',
      header: 'Q 1/1',
      options: [{ label: 'B — merge now (Recommended)', description: 'nothing depends on waiting' }, { label: 'A — wait', description: '' }],
      multiSelect: false,
    }] } }])
    assert.deepEqual(printed.chat, [])
    assert.equal(printed.how, BOX_HOW)
    assert.notEqual(BOX_HOW, '', 'what the session does with the boxes travels with them')
  })

  it('lists what waits on his answer before the first box: each question\'s sender, subject and blocks, whole', () => {
    const f = fixture()
    const long = `phase 3 of the build, ${'then the release and the two agents behind it, '.repeat(5)}and the deploy`
    put(f, asked('one', 1, ['yes', 'no'], { blocks: long }))
    put(f, asked('two', 2, ['yes', 'no']))
    assert.deepEqual(boxes(f).waiting, [`1/2 — Orch: one — subject one — blocks: ${long}`, '2/2 — Orch: two — subject two — blocks: blocks two'])
  })

  it('keeps four of five choices as options and writes the fifth whole in the question, its letter for the free field', () => {
    const f = fixture()
    put(f, asked('five', 1, ['a', 'b', 'c', 'd', 'e'], { recommended: 'C' }))
    const [box] = boxes(f).screens[0]!.call.questions
    assert.deepEqual(box!.options.map(option => option.label), ['C — c (Recommended)', 'A — a', 'B — b', 'D — d'])
    assert.ok(box!.question.endsWith('\nNot among the options, type E in « Other »: E — e'), box!.question)
  })

  it('keeps a recommended fifth choice among the options, the last other one going to the free field', () => {
    const f = fixture()
    put(f, asked('five', 1, ['a', 'b', 'c', 'd', 'e'], { recommended: 'E' }))
    const [box] = boxes(f).screens[0]!.call.questions
    assert.deepEqual(box!.options.map(option => option.label), ['E — e (Recommended)', 'A — a', 'B — b', 'C — c'])
    assert.ok(box!.question.endsWith('\nNot among the options, type D in « Other »: D — d'), box!.question)
  })

  it('lets several choices be picked only on a question asked with multi', () => {
    const f = fixture()
    put(f, asked('many', 1, ['a', 'b'], { multi: true }))
    put(f, asked('single', 2, ['a', 'b']))
    assert.deepEqual(boxes(f).screens[0]!.call.questions.map(box => box.multiSelect), [true, false])
  })

  it('puts four boxes a screen, in the round\'s order: the urgent first, then grouped by sender', () => {
    const f = fixture()
    for (const [i, id] of ['q1', 'q2', 'q3', 'q4', 'q5'].entries()) put(f, asked(id, i + 1, ['yes', 'no']))
    put(f, asked('q6', 6, ['yes', 'no'], { urgent: true }))
    const printed = boxes(f)
    assert.deepEqual(printed.screens.map(screen => screen.ids), [['q6', 'q1', 'q2', 'q3'], ['q4', 'q5']])
    assert.deepEqual(printed.screens.map(screen => screen.call.questions.map(box => box.header)), [['Q 1/6', 'Q 2/6', 'Q 3/6', 'Q 4/6'], ['Q 5/6', 'Q 6/6']])
    assert.ok(printed.screens[1]!.call.questions[0]!.question.startsWith('Question 5/6 — from Orch: q4\n'))
  })

  it('leaves to the chat a question the box cannot hold, in its place in the count: one with no choice, and a relayed entry', () => {
    const f = fixture()
    put(f, asked('open', 1, []))
    put(f, asked('boxed', 2, ['yes', 'no']))
    put(f, { id: 'old', from: 'Orch: old', session: 's-me', kind: 'operator', since: '2026-10-18T10:03:00.000Z', blocks: 'phase 3', question: 'Ship it?', status: 'open' })
    const printed = boxes(f)
    assert.deepEqual(idsOf(printed), ['boxed'])
    assert.deepEqual(printed.chat, [
      { id: 'open', question: 'Question 1/3 — from Orch: open\n_Subject_ : subject open\n_Context_ : context open\n_Question_ : ask open?\nBlocks: blocks open' },
      { id: 'old', question: 'Question 3/3 — from Orch: old\nShip it?\nBlocks: phase 3' },
    ])
    assert.equal(printed.waiting[2], '3/3 — Orch: old — Ship it? — blocks: phase 3')
  })

  it('holds no settled question, no claimed one and no closing proposal', () => {
    const f = fixture()
    put(f, asked('answered', 1, ['yes', 'no'], { status: 'answered', answer: { text: 'A', by: 'pane', at: '2026-10-18T10:02:00.000Z' } }))
    put(f, asked('claimed', 2, ['yes', 'no'], { claimed: { typed: 'A', at: '2026-10-18T10:02:00.000Z' } }))
    put(f, { id: 'done', from: 'Orch: d', session: 's-d', kind: 'done', since: '2026-10-18T10:03:00.000Z', question: 'done?', status: 'open' })
    const printed = boxes(f)
    assert.deepEqual([printed.waiting, printed.screens, printed.chat], [[], [], []])
  })

  it('offers no more, to the coordinator, a question closed by the session in whose tab he answered it, a replica included', () => {
    const f = fixture()
    const auditor = { session: 's-audit', name: 'Audit: method', role: 'auditor' }
    const given = { tab: auditor.name, at: '2026-10-18T10:05:00Z' }
    for (const open of [asked('here', 1, ['yes', 'no']), asked('there', 2, ['yes', 'no'], { origin: { machine: 'bench', address: 'ssh:bench' } })]) {
      put(f, open)
      assert.ok(idsOf(boxes(f)).includes(String(open['id'])))
      const plan = planAsked(open, { id: String(open['id']), outcome: 'answered-here', text: 'A', author: null, work: null, given }, auditor, '2026-10-18T10:06:00.000Z')
      assert.ok(!('error' in plan), JSON.stringify(plan))
      put(f, plan.entry)
    }
    const after = boxes(f)
    assert.deepEqual([idsOf(after), after.waiting, after.chat], [[], [], []])
  })

  it('with --mine, holds the questions of the calling session alone', () => {
    const f = fixture()
    put(f, mineOf('mine', 1))
    put(f, asked('theirs', 2, ['yes', 'no']))
    assert.deepEqual(idsOf(boxes(f, '--mine')), ['mine'])
  })

  it('leaves another session\'s question out of a session\'s boxes when settle would refuse that session its answer', () => {
    const f = fixture()
    put(f, mineOf('mine', 1))
    put(f, asked('theirs', 2, ['yes', 'no']))
    for (const who of ['Audit: me [a1b2c3]', 'Agent: me [a1b2c3]']) {
      const printed = boxes(f, '--as', who)
      assert.deepEqual([idsOf(printed), printed.waiting], [['mine'], ['1/1 — Orch: me — subject mine — blocks: blocks mine']], who)
    }
    // A coordinator recorded with no pid: counted live, as the hooks module counts it.
    const check = join(f.root, 'verify')
    writeFileSync(check, '#!/bin/sh\n')
    chmodSync(check, 0o755)
    writeFileSync(join(f.state, 'coordinator.json'), JSON.stringify({ name: COORD, tty: '/dev/ttys101' }))
    Object.assign(f.ctx.env, { COORDINATOR_VERIFY: check })
    assert.deepEqual(idsOf(boxes(f, '--as', ORCH)), ['mine'], 'an orchestrator while a coordinator is recorded')
    assert.deepEqual(idsOf(boxes(f, '--as', COORD)), ['mine', 'theirs'])
  })

  it('gives an orchestrator standing in, no coordinator live, every question of this machine and no replica of another\'s', () => {
    const f = fixture()
    put(f, mineOf('mine', 1))
    put(f, asked('theirs', 2, ['yes', 'no']))
    put(f, asked('replica', 3, ['yes', 'no'], { origin: { machine: 'far', address: 'x' } }))
    put(f, { id: 'old', from: 'Orch: old', session: 's-old', kind: 'operator', since: '2026-10-18T10:04:00.000Z', blocks: 'phase 3', question: 'Ship it?', status: 'open' })
    assert.deepEqual(idsOf(boxes(f, '--as', ORCH)), ['mine', 'theirs'])
    assert.deepEqual(boxes(f, '--as', ORCH).chat, [])
    const coordinator = boxes(f, '--as', COORD)
    assert.deepEqual([idsOf(coordinator), coordinator.chat], [['mine', 'theirs', 'replica'], []], 'settle refuses the coordinator an operator entry of an older release')
  })

  it('refuses to give boxes to a session it cannot name: neither --as nor --mine, or no session id', () => {
    const f = fixture({ env: { CLAUDE_CODE_SESSION_ID: 's-me' } })
    assert.equal(main(f.ctx, ['round', '--box']), 1)
    const unnamed = fixture({ env: { CLAUDE_CODE_SESSION_ID: undefined } })
    assert.equal(main(unnamed.ctx, ['round', '--box', '--mine']), 1)
    assert.deepEqual([...f.err, ...unnamed.err], ['coordinator: round: --box needs --as "<your exact name and reference>", or --mine',
      'coordinator: round: --box needs the session\'s id in CLAUDE_CODE_SESSION_ID'])
    assert.deepEqual([...f.out, ...unnamed.out], [])
  })

  it('with --mine --if-closed, gives no box while a coordinator is live: its tab asks the same question', () => {
    const f = fixture()
    put(f, mineOf('mine', 1))
    const check = join(f.root, 'verify')
    writeFileSync(check, '#!/bin/sh\n')
    chmodSync(check, 0o755)
    assert.deepEqual(idsOf(boxes(f, '--mine', '--if-closed')), ['mine'], 'with no coordinator, a self-run asks in the box')
    Object.assign(f.ctx.env, { COORDINATOR_VERIFY: check })
    // The fixture's `run` answers « not running »: a record naming a pid reads dead.
    writeFileSync(join(f.state, 'coordinator.json'), JSON.stringify({ name: COORD, tty: '/dev/ttys101', pid: 5100 }))
    assert.deepEqual(idsOf(boxes(f, '--mine', '--if-closed')), ['mine'], 'a dead coordinator\'s record holds nothing back')
    writeFileSync(join(f.state, 'coordinator.json'), JSON.stringify({ name: COORD, tty: '/dev/ttys101' }))
    const held = boxes(f, '--mine', '--if-closed')
    assert.deepEqual([held.pane, held.waiting, held.screens, held.chat], ['closed', [], [], []])
    assert.deepEqual(idsOf(boxes(f, '--mine')), ['mine'], 'a called decide asks in the box whatever the coordinator')
    assert.deepEqual(idsOf(boxes(f, '--as', COORD, '--if-closed')), ['mine'], 'the live coordinator\'s own self-run asks in its box')
  })

  it('with --if-closed, gives no box while the supervision pane is open, and every one while it is closed', () => {
    const closed = fixture()
    put(closed, asked('one', 1, ['yes', 'no']))
    assert.deepEqual(idsOf(boxes(closed, '--if-closed')), ['one'])
    assert.equal(boxes(closed, '--if-closed').pane, 'closed')
    const open = openPane(fixture())
    put(open, asked('one', 1, ['yes', 'no']))
    const held = boxes(open, '--if-closed')
    assert.deepEqual([held.pane, held.waiting, held.screens, held.chat], ['open', [], [], []])
    assert.deepEqual(idsOf(boxes(open)), ['one'], 'a called decide asks in the box whatever the pane')
    writeFileSync(join(open.root, 'ps'), '5200 host\n')
    const left = boxes(open, '--if-closed')
    assert.deepEqual([left.pane, idsOf(left)], ['closed', ['one']], 'a pane that died leaving its record is closed')
  })

  it('records the questions it gave as listed, as round does, never on --mine and none it held back', () => {
    const f = openPane(fixture({ env: { CLAUDE_CODE_SESSION_ID: 's-one' } }))
    put(f, asked('one', 1, ['yes', 'no']))
    put(f, { id: 'done', from: 'Orch: d', session: 's-d', kind: 'done', since: '2026-10-18T10:03:00.000Z', question: 'done?', status: 'open' })
    const listed = join(f.state, 'round-listed.json')
    boxes(f, '--if-closed')
    assert.deepEqual(JSON.parse(readFileSync(listed, 'utf8')), [])
    boxes(f, '--mine')
    assert.deepEqual(JSON.parse(readFileSync(listed, 'utf8')), [])
    boxes(f)
    assert.deepEqual(JSON.parse(readFileSync(listed, 'utf8')), ['one'])
  })

  it('refuses --mine and --if-closed without --box, and --box beside another listing', () => {
    const f = fixture()
    for (const args of [['--mine'], ['--if-closed'], ['--box', '--all'], ['--box', '--by-urgency'], ['--box', '--decide', '--as', 'Orch: me']]) {
      assert.equal(main(f.ctx, ['round', ...args]), 1)
    }
    assert.deepEqual(f.err, ['coordinator: round: --mine goes with --box', 'coordinator: round: --if-closed goes with --box',
      'coordinator: round: --box takes no other listing', 'coordinator: round: --box takes no other listing', 'coordinator: round: --box takes no other listing'])
    assert.deepEqual(f.out, [])
  })
})
