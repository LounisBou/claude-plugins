import { strict as assert } from 'node:assert'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { countShots, groupBy, keyOf, main, nextId, openLine, order, parseId, parseRecord, stateRoot, summaryLines, text, withoutCode, type Deps } from './dispatch-record.ts'
import type { Ran } from './lib/process.ts'
import { scriptJournal } from './lib/audit.ts'
import { parseJournalEvent } from '../../../core/learning.ts'
import { trialLines } from './lib/yield.ts'
import { todoPath } from '../../../hooks/todo-format.ts'

let dir = ''
// The real path: the script resolves its record's, and macOS's temporary directory is a link.
test.beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'dispatch-record-'))) })
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

interface World {
  readonly out: string[]
  readonly err: string[]
  readonly calls: string[]
}

/** What the fake commands answer: goals.ts, routing.py and gh. */
interface Answers {
  unplanned?: string
  body?: string | null
  cost?: (session: string) => Ran
  goals?: number
}

const ok = (stdout: string): Ran => ({ status: 0, stdout, stderr: '' })

function deps(env: Record<string, string> = {}, answers: Answers = {}): Deps & World {
  const out: string[] = []
  const err: string[] = []
  const calls: string[] = []
  return {
    out, err, calls,
    io: { out: t => out.push(t), err: t => err.push(t) },
    env: { ORCHESTRATOR_STATE_DIR: join(dir, 'state'), CLAUDE_CONFIG_DIR: join(dir, 'cfg'), ...env },
    now: () => new Date('2026-11-08T10:11:12.345Z'),
    goals: ['node', '/p/goals.ts'],
    routingPy: '/p/routing.py',
    passThrough: async argv => { calls.push(argv.join(' ')); return answers.goals ?? 0 },
    run: async argv => {
      calls.push(argv.join(' '))
      if (argv[2] === 'unplanned') return ok(answers.unplanned ?? '')
      if (argv[2] === 'line') return ok('goals met=0/1\n')
      if (argv[0] === 'gh') return answers.body === null || answers.body === undefined ? { status: 1, stdout: '', stderr: '' } : ok(`${answers.body}\n`)
      const session = argv[argv.indexOf('--session') + 1] ?? ''
      return answers.cost?.(session) ?? ok('{"cost_usd": 0.5}')
    },
  }
}

/** The command as typed. */
async function typed(args: string[], d: Deps & World = deps()): Promise<string> {
  d.out.length = 0
  d.err.length = 0
  const code = await main(args, d)
  return `${code}|${d.out.join('')}|${d.err.join('')}`
}

/** The end sentence the helper gives an opening whose case is about something else. */
const SOME_END = 'the case is over'

/** The command, an `open` that names no end given one (no row opens without its sentence), and that sentence left out of what `close` says. */
const cli = async (args: string[], d: Deps & World = deps()): Promise<string> =>
  (await typed(args[0] === 'open' && args.length > 1 && !args.includes('--done') ? [...args, '--done', SOME_END] : args, d))
    .replace(new RegExp(`row \\d+ was to be finished when: ${SOME_END}\\n`), '')

const rec = (): string => join(dir, 'p', 'r.jsonl')
/** The record's rows, the helper's own end sentence left out. */
const rows = (): Record<string, unknown>[] => parseRecord(readFileSync(rec(), 'utf8')).map(row => {
  const { done, ...rest } = row
  return done === SOME_END ? rest : row
})

/** github's record of a review session's verdict at `head`, as the pr-record contract writes it: the session that posted it, not the one that will report it. */
function reviewPosted(head: string, session = 'review-session', result = 'pass'): void {
  const full = head.padEnd(40, '0')
  const at = join(dir, 'cfg', 'pr-records', 'o', 'r', full)
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, `review.20261108T101112Z.${session}-${result}.json`), JSON.stringify({ v: 1, repo: 'o/r', pr: 1, head: full, kind: 'review', result, producer: 'orchestrator', detail: '', session, at: '2026-11-08T10:11:12Z' }))
}

async function withGoals(): Promise<void> {
  mkdirSync(join(dir, 'p'), { recursive: true })
  writeFileSync(join(dir, 'p', 'goals.md'), '# Goals\n')
}

test('the jq readings: text, order, groups, ids', () => {
  assert.equal(text('a'), 'a')
  assert.equal(text(undefined), 'null')
  assert.equal(text({ a: 1 }), '{"a":1}')
  assert.deepEqual([3, 'b', null, true, false, 'a', 1, [], {}].sort(order), [null, false, true, 1, 3, 'a', 'b', [], {}])
  assert.deepEqual(groupBy([{ k: 'b' }, { k: 'a' }, { k: 'b' }], r => r.k).map(g => g.length), [1, 2])
  assert.equal(parseId('3'), 3)
  assert.equal(parseId('"3"'), undefined)
  assert.equal(parseId('x'), undefined)
  assert.equal(nextId([]), 1)
  assert.equal(nextId([{ id: 4 }, { id: 2 }]), 5)
  assert.throws(() => parseRecord('[1]\n'))
  assert.equal(keyOf({ model: 'm' }), 'pair=m/default')
  assert.equal(keyOf({ model: 'm', effort: 'high' }), 'pair=m/high')
  assert.equal(keyOf({ tier: null }), 'tier=')
  assert.equal(openLine({ id: 2, label: 'x', deferred: 'later' }), 'deferred=2 label=x ruling=later')
  assert.equal(stateRoot({ HOME: '/h' }), '/h/.claude/claude-orchestrator')
})

test('Markdown code is no image', () => {
  assert.deepEqual(withoutCode('a `x` b\n```\ncode\n```\n~~~~\n~~~\nstill\n~~~~\nc ``unclosed\n\\`x` d'), ['a   b', 'c ``unclosed', '\\`x` d'])
  assert.deepEqual(withoutCode('``` lang ` x\nkept'), ['``` lang ` x', 'kept'])
  assert.equal(countShots('![a](x.png) ![b](y.png)\n<img src=1>\n`<img src=2>`\n```\n<IMG src=3>\n```\n<IMG\tsrc=4>'), 4)
})

test('the command line: a subcommand and a record, or a refusal', async () => {
  assert.match(await cli([]), /^1\|\|ERROR: usage: dispatch-record\.sh /)
  assert.equal(await cli(['open']), '1||ERROR: open: a record path is required\n')
  assert.match(await cli(['nope', rec()]), /^1\|\|ERROR: unknown subcommand: nope/)
  assert.equal(await cli(['round', rec()]), '1||ERROR: round: a row id is required\n')
  assert.equal(await cli(['round', rec(), '1']), `1||ERROR: round: no such record: ${rec()}\n`)
})

test('open: validated, refused without goals, warned on unplanned goals', async () => {
  const r = rec()
  assert.equal(await cli(['open', r, '--tier', 'deep']), '1||ERROR: open: --class is required\n')
  assert.equal(await cli(['open', r, '--class', 'c']), '1||ERROR: open: --tier or --model is required\n')
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'huge']), '1||ERROR: open: unknown tier: huge (expected deep, standard or light)\n')
  assert.equal(await cli(['open', r, '--class', 'c', '--model', 'm', '--effort', 'x']), '1||ERROR: open: unknown effort: x (expected low, medium, high, xhigh or max)\n')
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'deep', '--effort', 'low']), '1||ERROR: open: --effort needs --model\n')
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'deep', '--explore']), '1||ERROR: open: --explore needs --model\n')
  assert.equal(await cli(['open', r, '--bogus']), '1||ERROR: open: unknown option --bogus\n')
  assert.match(await cli(['open', r, '--class', 'c', '--tier', 'deep']), /no goals\.md beside/)
  await withGoals()
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'deep', '--label', 'one', '--cascade'], deps({}, { unplanned: 'G1\nG2\n' })),
    '0|1\n|WARNING: G1 is in no phase and not ruled out: plan it or put it to the operator\nWARNING: G2 is in no phase and not ruled out: plan it or put it to the operator\nWARNING: goals met=0/1\n')
  assert.equal(await cli(['open', r, '--class', 'c', '--model', 'm', '--effort', 'high', '--explore']), '0|2\n|')
  assert.deepEqual(rows(), [
    { id: 1, opened: '2026-11-08T10:11:12Z', class: 'c', tier: 'deep', label: 'one', rounds: 0, state: 'open', verdict: '', cascade: true, phase: 'unheld', phase_since: '2026-11-08T10:11:12Z', blocked_ms: 0, unheld_ms: 0, unheld_max_ms: 0 },
    { id: 2, opened: '2026-11-08T10:11:12Z', class: 'c', tier: '', label: '', rounds: 0, state: 'open', verdict: '', cascade: false, model: 'm', effort: 'high', explore: true, cost_usd: 0, sessions: [], cost_incomplete: false, phase: 'unheld', phase_since: '2026-11-08T10:11:12Z', blocked_ms: 0, unheld_ms: 0, unheld_max_ms: 0 },
  ])
  // The corrective class's former name, given on the command line, is written as the class it stands for.
  assert.equal(await cli(['open', r, '--class', 'n-bis', '--tier', 'light']), '0|3\n|')
  assert.equal(rows()[2]?.['class'], 'corrective')
  writeFileSync(r, 'not json\n')
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'deep']), `1||ERROR: could not update ${r}\n`)
  assert.equal(await cli(['round', r, '1']), `1||ERROR: could not read ${r}\n`)
})

test('a defect whose fix is merged closes at its merge, with no proof in real use', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'light'])
  assert.equal(await cli(['close', r, '1', '--verdict', 'merged torrent-mate#10 59c143cb', '--from', 'none']), '0||')
  assert.equal(rows()[0]?.['state'], 'closed')
  // The pull request the row's own review read is its delivery: its merge closes the row too.
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'light'])
  await cli(['verdict', r, '2', '--head', 'abc1234', '--result', 'fail', '--words', 'x', '--reviewed'])
  await cli(['facts', r, '2', '--head', 'abc1234', '--pr', 'o/torrent-mate#11'])
  assert.equal(await cli(['close', r, '2', '--verdict', 'o/torrent-mate#11 merged 59c143cb', '--from', 'o/torrent-mate#11']), '0||')
})

test('« no occurrence » names the detector read', async () => {
  await withGoals()
  const d = deps()
  const r = rec()
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'light'], d)
  await cli(['close', r, '1', '--verdict', 'done', '--from', 'none'], d)

  await cli(['open', r, '--class', 'investigation', '--tier', 'light'], d)
  assert.equal(await cli(['blocker', r, '2', 'until 2026-12-09T08:00:00Z — the change window'], d), '0||')
  // A note written before the check: dating the row on it is refused too.
  writeFileSync(r, `${readFileSync(r, 'utf8')}${JSON.stringify({ id: 3, class: 'investigation', state: 'open', note: 'no recurrence since' })}\n`)
  for (const args of [
    ['blocker', r, '3', 'until 2026-12-09T08:00:00Z — the change window'],
    ['note', r, '2', "dated 09/12, faute d'occurrence"],
    ['defer', r, '2', '--ruling', '0 occurrence, later 2026-11-08'],
    ['close', r, '2', '--verdict', 'the case not seen again'],
  ]) assert.match(await cli(args, d), /^1\|\|ERROR: .*detector: <what was read>/, args[0])
  assert.equal(await cli(['note', r, '2', '0 occurrence, detector: iterm-agent.sh list'], d), '0||')
  assert.equal(await cli(['close', r, '2', '--verdict', 'not seen again, detector: close.log'], d), '0||')
})

test('rounds, reviews, corrections, closes, deferrals', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'investigation', '--tier', 'deep'])
  await cli(['open', r, '--class', 'investigation', '--tier', 'deep'])
  assert.equal(await cli(['round', r, '9']), `1||ERROR: round: no row with id 9 in ${r}\n`)
  assert.equal(await cli(['round', r, '1']), '0||')
  assert.equal(await cli(['review', r, '1']), '1||ERROR: review: --head is required\n')
  assert.equal(await cli(['review', r, '1', '--head', 'abc1234']), '0||')
  assert.match(await cli(['review', r, '1', '--head', 'abc1234', '--norms', 'maybe']), /unknown norms value: maybe/)
  assert.equal(await cli(['review', r, '1', '--head', 'abc1234', '--norms', 'tool']), '0||')
  // A review records the head it read and raises no round: `round` and the verdict tool count them.
  assert.equal(rows()[0]?.['rounds'], 1)
  assert.equal(await cli(['fixed', r, '1']), '1||ERROR: fixed: --head is required\n')
  assert.equal(await cli(['fixed', r, '1', '--head', 'def5678']), '0||')
  assert.equal(await cli(['fixed', r, '1', '--head', 'def5679']), '0||WARNING: fixed: row 1 already has its correction round at def5678: recording a second one anyway\n')
  assert.equal(await cli(['fixed', r, '2', '--head', 'def5678']), '0||WARNING: fixed: row 2 has no review recorded: the correction round should answer a review round, recording it anyway\n')
  assert.equal(await cli(['close', r, '1']), '1||ERROR: close: --verdict is required\n')
  assert.equal(await cli(['close', r, '1', '--verdict', 'ok']), '0||')
  assert.equal(await cli(['defer', r, '1', '--ruling', 'later']), '1||ERROR: defer: row 1 is not open\n')
  assert.match(await cli(['defer', r, '2', '--ruling', '  ']), /--ruling .* is required/)
  // A deferred row carries its revisit date as its blocker: no date, no deferral, and the date stays while it is deferred.
  assert.match(await cli(['defer', r, '2', '--ruling', 'later, 2026-11-03']), /defer: row 2 needs a revisit date first/)
  assert.equal(await cli(['blocker', r, '2', 'measure p95 under 300 ms']), '0||')
  assert.match(await cli(['defer', r, '2', '--ruling', 'later, 2026-11-03']), /defer: row 2 needs a revisit date first/)
  assert.equal(await cli(['blocker', r, '2', 'until 2026-11-28T08:00:00Z — the change window']), '0||')
  assert.equal(await cli(['defer', r, '2', '--ruling', 'later, 2026-11-03']), '0||')
  assert.match(await cli(['blocker', r, '2', 'none']), /blocker: row 2 is deferred, its blocker is its revisit date/)
  assert.match(await cli(['blocker', r, '2', 'measure p95 under 300 ms']), /its blocker is its revisit date/)
  assert.equal(await cli(['blocker', r, '2', 'until 2026-12-05T08:00:00Z — the change window']), '0||')
  assert.equal(rows()[1]?.['blocker'], 'until 2026-12-05T08:00:00Z')
  assert.equal(await cli(['escaped', r, '1']), '0||')
  const [one, two] = rows()
  assert.deepEqual([one?.['rounds'], one?.['state'], one?.['verdict'], one?.['escaped']], [3, 'closed', 'ok', true])
  assert.deepEqual(one?.['review'], { head: 'abc1234', norms: 'tool', at: '2026-11-08T10:11:12Z', fixed: { head: 'def5679', at: '2026-11-08T10:11:12Z' } })
  assert.deepEqual([two?.['rounds'], two?.['deferred']], [1, 'later, 2026-11-03'])
  assert.equal(await cli(['undefer', r, '2']), '0||')
  assert.equal(rows()[1]?.['deferred'], undefined)
})

test('blocker and note: set at open or later on an open row, checked against their forms, printed on the open line', async () => {
  await withGoals()
  const r = rec()
  assert.match(await cli(['open', r, '--class', 'c', '--tier', 'deep', '--blocker', 'after lunch']), /open: --blocker takes `none`, `PR <owner\/repo>#<n> merged`, `row <n> closed`, `release installed`, `until <ISO UTC time> — <reason>` or `measure <what>`, got: after lunch/)
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'deep', '--label', 'one', '--blocker', 'PR acme/app#12 merged']), '0|1\n|')
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'deep', '--label', 'two']), '0|2\n|')
  assert.equal(rows()[0]?.['blocker'], 'PR acme/app#12 merged')
  // A row opened without one records none: it is not read as `none`.
  assert.equal(Object.hasOwn(rows()[1] ?? {}, 'blocker'), false)
  assert.equal(await cli(['blocker', r, '2', 'row 1 closed']), '0||')
  assert.equal(await cli(['blocker', r, '2', 'release installed']), '0||')
  assert.match(await cli(['blocker', r, '2', 'row x closed']), /blocker: `none`, .* got: row x closed/)
  assert.match(await cli(['blocker', r, '2']), /blocker: give the row's blocker/)
  assert.equal(await cli(['note', r, '1', 'review the second\n  commit first']), '0||')
  assert.match(await cli(['note', r, '1', 'a', 'b']), /note: give the note, one argument/)
  assert.equal(await cli(['blocker', r, '9', 'none']), `1||ERROR: blocker: no row with id 9 in ${r}\n`)
  assert.equal(await cli(['summary', r, '--open']), '0|open=1 label=one blocker=PR acme/app#12 merged note=review the second commit first\nopen=2 label=two blocker=release installed\n|')
  assert.equal(await cli(['blocker', r, '1', 'none']), '0||')
  assert.equal(await cli(['note', r, '1', '']), '0||')
  assert.equal(await cli(['summary', r, '--open', '--label', '1']), '0|open=1 label=one\n|')
  assert.equal(Object.hasOwn(rows()[0] ?? {}, 'note'), false)
  await cli(['close', r, '2', '--verdict', 'done'])
  assert.equal(await cli(['blocker', r, '2', 'none']), '1||ERROR: blocker: row 2 is not open\n')
  assert.equal(await cli(['note', r, '2', 'x']), '1||ERROR: note: row 2 is not open\n')
})

test('a row with no agent takes no measure blocker and no date, whatever its class but a planned reading, at open or later; with an agent or an artifact it is taken', async () => {
  await withGoals()
  const r = rec()
  const refusal = /a row with no worker takes no `measure` blocker and no date, a planned reading \(class `measure`, `investigation` or `proof`\) aside.*got: measure p95/
  for (const klass of ['defect', 'fix', 'bugfix', 'module', 'feature']) assert.match(await cli(['open', r, '--class', klass, '--tier', 'deep', '--blocker', 'measure p95']), refusal, klass)
  // A refused open writes no row.
  assert.equal(existsSync(r), false)
  assert.equal(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--blocker', 'measure p95']), '0|1\n|')
  assert.equal(await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'deep', '--blocker', 'none']), '0|2\n|')
  assert.equal(await cli(['open', r, '--class', 'fix', '--seen', 'a trial', '--tier', 'deep', '--blocker', 'row 1 closed']), '0|3\n|')
  assert.equal(await cli(['blocker', r, '1', 'measure p99']), '0||')
  for (const id of ['2', '3']) assert.match(await cli(['blocker', r, id, 'measure p95']), refusal, id)
  assert.deepEqual(rows().map(row => row['blocker']), ['measure p99', 'none', 'row 1 closed'])
  assert.equal(await cli(['blocker', r, '2', 'row 1 closed']), '0||')
  await cli(['agent', r, '2', 'Agent: p95'])
  assert.equal(await cli(['blocker', r, '2', 'measure p95']), '0||')
  assert.equal(rows()[1]?.['blocker'], 'measure p95')
  // A row parked before the rule keeps its blocker: its other writes go through.
  writeFileSync(r, `${JSON.stringify({ id: 9, class: 'defect', state: 'open', label: 'parked', blocker: 'measure old' })}\n`)
  assert.equal(await cli(['note', r, '9', 'kept']), '0||')
  assert.equal(rows()[0]?.['blocker'], 'measure old')
})

test('agent: puts a session on an open row, replaces it at a rotation, and is printed on the open line', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--label', 'one'])
  await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--label', 'two'])
  assert.equal(await cli(['agent', r, '1', 'Agent: row knows']), '0||')
  assert.equal(rows()[0]?.['agent'], 'Agent: row knows')
  assert.equal(Object.hasOwn(rows()[1] ?? {}, 'agent'), false)
  assert.equal(await cli(['summary', r, '--open', '--label', '1']), '0|open=1 label=one agent=Agent: row knows\n|')
  // A rotation: the replacement takes the row.
  assert.equal(await cli(['agent', r, '1', 'Agent: row knows 2']), '0||')
  assert.equal(rows()[0]?.['agent'], 'Agent: row knows 2')
  assert.match(await cli(['agent', r, '1', 'Orch: someone']), /agent: give the session's name, one argument, `Work: <subject>`, got: Orch: someone/)
  assert.match(await cli(['agent', r, '1']), /agent: give the session's name/)
  assert.match(await cli(['agent', r, '1', 'Agent: a', 'extra']), /agent: give the session's name, one argument, `Work: <subject>`, got: Agent: a extra/)
  assert.equal(rows()[0]?.['agent'], 'Agent: row knows 2')
  assert.equal(await cli(['agent', r, '9', 'Agent: a']), `1||ERROR: agent: no row with id 9 in ${r}\n`)
  // A deferred row has no agent: refused on it, dropped by the deferral, so a row that comes back is not hidden.
  await cli(['blocker', r, '2', 'until 2099-01-01T00:00:00Z — the change window'])
  await cli(['agent', r, '2', 'Agent: two'])
  await cli(['defer', r, '2', '--ruling', 'later, 2026-11-18'])
  assert.equal(Object.hasOwn(rows()[1] ?? {}, 'agent'), false)
  assert.equal(await cli(['agent', r, '2', 'Agent: a']), '1||ERROR: agent: row 2 is deferred: undefer it first\n')
  await cli(['undefer', r, '2'])
  // `"" <name>` releases the row from that worker only: the module's close of a finished one that still named it.
  await cli(['agent', r, '2', 'Work: two'])
  assert.equal(await cli(['agent', r, '2', '', 'Work: other']), '0|kept: row 2 does not name Work: other\n|')
  assert.equal(rows()[1]?.['agent'], 'Work: two')
  assert.equal(await cli(['agent', r, '2', '', 'Work: two']), '0||')
  assert.equal(Object.hasOwn(rows()[1] ?? {}, 'agent'), false)
  assert.match(await cli(['agent', r, '2', '']), /agent: give the session's name/)
  await cli(['close', r, '2', '--verdict', 'done'])
  assert.equal(await cli(['agent', r, '2', 'Agent: a']), '1||ERROR: agent: row 2 is not open\n')
})

// 2026-12-22, his ruling: no proof in real use is written; a row whose defect is seen again is opened again.
test('proof is no command of the record any more', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'fix', '--seen', 'a trial', '--tier', 'light', '--label', 'one'])
  const said = await cli(['proof', r, '1', 'proof mac 2026-11-08T10:00Z: the watch said green'])
  assert.match(said, /^1\|\|ERROR: unknown subcommand: proof /)
  assert.equal(Object.hasOwn(rows()[0] ?? {}, 'note'), false)
})

test('blocker: the moment (until, an existing ISO UTC time) and the measure (free words) are accepted by open and blocker, the rest refused', async () => {
  await withGoals()
  const r = rec()
  assert.equal(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--label', 'moment', '--blocker', 'until 2026-11-15T11:00:00Z — the change window']), '0|1\n|')
  assert.equal(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--label', 'measure', '--blocker', 'measure dashboard p95 under 300 ms']), '0|2\n|')
  assert.equal(rows()[0]?.['blocker'], 'until 2026-11-15T11:00:00Z')
  assert.equal(rows()[1]?.['blocker'], 'measure dashboard p95 under 300 ms')
  assert.equal(await cli(['blocker', r, '1', 'until 2026-11-15T12:30:00Z — the change window']), '0||')
  assert.equal(await cli(['blocker', r, '2', 'measure 3 runs green']), '0||')
  assert.equal(rows()[0]?.['blocker'], 'until 2026-11-15T12:30:00Z')
  assert.equal(rows()[1]?.['blocker'], 'measure 3 runs green')
  // An until that is not an existing instant, or not in the form, and a measure with no words, are refused.
  for (const bad of ['until 2026-02-30T00:00:00Z', 'until 2026-11-15 11:00', 'until 2026-11-15T11:00:00+02:00', 'measure ', 'measure']) {
    assert.match(await cli(['blocker', r, '2', bad]), /blocker: `none`, .* got: /, bad)
    assert.match(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--blocker', bad]), /open: --blocker takes `none`, .* got: /, bad)
  }
})

test('a dated blocker with no written reason is refused, at open and at blocker; with one the date and its reason are recorded apart', async () => {
  await withGoals()
  const r = rec()
  const refusal = /a dated blocker is written with its reason, `until <ISO UTC time> — <reason>`, got: until 2026-12-12T08:00:00Z/
  assert.match(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--blocker', 'until 2026-12-12T08:00:00Z']), refusal)
  assert.equal(existsSync(r), false)
  assert.equal(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--blocker', 'until 2026-12-12T08:00:00Z — the release window']), '0|1\n|')
  assert.match(await cli(['blocker', r, '1', 'until 2026-12-12T08:00:00Z']), refusal)
  assert.match(await cli(['blocker', r, '1', 'until 2026-12-12T08:00:00Z —']), refusal)
  assert.deepEqual([rows()[0]?.['blocker'], rows()[0]?.['why']], ['until 2026-12-12T08:00:00Z', 'the release window'])
  // Another blocker takes the reason of the date with it.
  assert.equal(await cli(['blocker', r, '1', 'none']), '0||')
  assert.equal(Object.hasOwn(rows()[0] ?? {}, 'why'), false)
})

test('a date whose reason names a measure or an answer of his is refused toward a measure blocker; a deferred defect row keeps the dated form, a merged one takes no date', async () => {
  await withGoals()
  const r = rec()
  const refusal = /this reason names a measure or an answer of his, which no date brings: set `measure <what>`/
  const reasons = ['swap and domain', 'the machine short of memory', 'p95 under 300 ms', 'disk at 91 %', 'his answer to q-08f35d2f-ba4-mxk3ceh9-ue0a']
  await cli(['open', r, '--class', 'investigation', '--tier', 'deep'])
  for (const why of reasons) {
    assert.match(await cli(['blocker', r, '1', `until 2026-12-12T08:00:00Z — ${why}`]), refusal, why)
    assert.match(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--blocker', `until 2026-12-12T08:00:00Z — ${why}`]), refusal, why)
  }
  assert.equal(rows().length, 1)
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'deep'])
  // A merged row is closed, never dated for a proof: its note holds no date on it.
  await cli(['note', r, '2', 'o/r#9 merged'])
  assert.match(await cli(['blocker', r, '2', 'until 2026-12-13T08:00:00Z — swap and domain']), /a row with no worker takes no `measure` blocker and no date, a planned reading \(class `measure`, `investigation` or `proof`\) aside/)
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'deep'])
  assert.equal(await cli(['defer', r, '3', '--ruling', 'later, 2026-12-01', '--until', 'until 2026-12-13T08:00:00Z — swap and domain']), '0||')
  assert.equal(await cli(['blocker', r, '3', 'until 2026-12-14T08:00:00Z — swap and domain']), '0||')
})

test('a defect row with no agent takes no date, at open or later: the operator\'s deferral alone does', async () => {
  await withGoals()
  const r = rec()
  const refusal = /a row with no worker takes no `measure` blocker and no date, a planned reading \(class `measure`, `investigation` or `proof`\) aside.*got: until 2026-12-12T08:00:00Z/
  for (const klass of ['defect', 'fix', 'bugfix']) assert.match(await cli(['open', r, '--class', klass, '--tier', 'deep', '--blocker', 'until 2026-12-12T08:00:00Z — too loaded']), refusal, klass)
  assert.equal(existsSync(r), false)
  assert.equal(await cli(['open', r, '--class', 'investigation', '--tier', 'deep', '--blocker', 'until 2026-12-12T08:00:00Z — the change window']), '0|1\n|')
  assert.equal(await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'deep']), '0|2\n|')
  assert.match(await cli(['blocker', r, '2', 'until 2026-12-12T08:00:00Z — too loaded']), refusal)
  assert.equal(rows()[1]?.['blocker'], undefined)
  // His deferral gives the date; a worker on the row takes one too.
  assert.match(await cli(['defer', r, '2', '--ruling', 'later, 2026-12-01']), /defer: row 2 needs a revisit date first/)
  assert.match(await cli(['defer', r, '2', '--ruling', 'later, 2026-12-01', '--until', 'until 2026-12-12T08:00:00Z']), /a dated blocker is written with its reason/)
  assert.match(await cli(['defer', r, '2', '--ruling', 'later, 2026-12-01', '--until', 'tomorrow']), /defer: --until takes `until <ISO UTC time> — <reason>`, got: tomorrow/)
  assert.equal(await cli(['defer', r, '2', '--ruling', 'later, 2026-12-01', '--until', 'until 2026-12-12T08:00:00Z — he asked for the 12th']), '0||')
  assert.deepEqual([rows()[1]?.['blocker'], rows()[1]?.['why'], rows()[1]?.['deferred']], ['until 2026-12-12T08:00:00Z', 'he asked for the 12th', 'later, 2026-12-01'])
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'deep'])
  await cli(['agent', r, '3', 'Work: three'])
  assert.equal(await cli(['blocker', r, '3', 'until 2026-12-12T08:00:00Z — the change window']), '0||')
})

test('verdict: the row carries the verdict, its few words and the findings index, level 1 of the review', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  assert.equal(await cli(['verdict', r, '1']), '1||ERROR: verdict: --head is required\n')
  assert.match(await cli(['verdict', r, '1', '--head', 'abc', '--result', 'pass', '--words', 'clean']), /too short/)
  assert.match(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'maybe', '--words', 'x']), /--result is pass, fail or accepted, got: maybe/)
  assert.match(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'pass']), /--words "<a few words>" is required/)
  assert.match(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'pass', '--words', 'a\nb']), /one line of at most 120 characters/)
  assert.match(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'pass', '--words', 'x'.repeat(121)]), /one line of at most 120 characters/)
  assert.match(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'fail', '--words', 'x', '--findings', 'rel/index.md']), /--findings is the absolute path of the review's findings index, got: rel\/index.md/)
  // No review session posted a verdict at this head: the row takes none, and the refusal names the step.
  assert.match(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'fail', '--words', '1 critical', '--findings', '/b/review-1.md']), /no review session has posted a pass or a fail at abc1234: have a review session/)
  reviewPosted('abc1234', 'review-session', 'fail')
  reviewPosted('def5678')
  assert.equal(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'fail', '--words', '1 critical', '--findings', '/b/review-1.md']),
    '0|row 1: fail — 1 critical — findings: /b/review-1.md\n|WARNING: verdict: row 1 has no review recorded: recording the verdict anyway\n')
  // A new review round voids the verdict of the previous one; a correction keeps it; the verdict moves no round, it keeps the row's count.
  await cli(['review', r, '1', '--head', 'abc1234'])
  assert.equal(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'fail', '--words', '1 critical', '--findings', '/b/review-1.md']), '0|row 1: fail — 1 critical — findings: /b/review-1.md\n|')
  const before = (rows()[0]?.['review'] as Record<string, unknown>)['verdict']
  assert.deepEqual(before, { head: 'abc1234', result: 'fail', words: '1 critical', findings: '/b/review-1.md', rounds: 0, at: '2026-11-08T10:11:12Z' })
  await cli(['fixed', r, '1', '--head', 'def5678'])
  assert.deepEqual((rows()[0]?.['review'] as Record<string, unknown>)['verdict'], before)
  assert.equal(await cli(['verdict', r, '1', '--head', 'def5678', '--result', 'accepted', '--words', '2 set aside']), '0|row 1: accepted — 2 set aside — findings: none\n|')
  assert.deepEqual(rows()[0]?.['review'], {
    head: 'abc1234', norms: '', at: '2026-11-08T10:11:12Z', fixed: { head: 'def5678', at: '2026-11-08T10:11:12Z' },
    verdict: { head: 'def5678', result: 'accepted', words: '2 set aside', findings: null, rounds: 1, at: '2026-11-08T10:11:12Z' },
  })
  assert.equal(rows()[0]?.['rounds'], 1)
  assert.equal(openLine(rows()[0] ?? {}), 'open=1 label= verdict=accepted@def5678 — 2 set aside — findings=none')
  await cli(['review', r, '1', '--head', 'aaa1111'])
  assert.equal((rows()[0]?.['review'] as Record<string, unknown>)['verdict'], undefined)
})

test('verdict --reviewed is itself the review at its head: it records the head when none is, and warns of nothing', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  reviewPosted('abc1234')
  reviewPosted('def5678')
  assert.equal(await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'pass', '--words', 'clean', '--reviewed']), '0|row 1: pass — clean — findings: none\n|')
  assert.deepEqual(rows()[0]?.['review'], {
    head: 'abc1234', norms: '', at: '2026-11-08T10:11:12Z',
    verdict: { head: 'abc1234', result: 'pass', words: 'clean', findings: null, rounds: 0, at: '2026-11-08T10:11:12Z' },
  })
  // A review the row already holds at the verdict's head is kept, as is its correction round.
  await cli(['fixed', r, '1', '--head', 'abc1234'])
  await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'accepted', '--words', 'ok', '--reviewed'])
  const kept = rows()[0]?.['review'] as Record<string, unknown>
  assert.equal(kept['head'], 'abc1234')
  assert.deepEqual(kept['fixed'], { head: 'abc1234', at: '2026-11-08T10:11:12Z' })
  // A review of another head is the review of an earlier round: the verdict replaces it, its correction round with it.
  await cli(['verdict', r, '1', '--head', 'def5678', '--result', 'accepted', '--words', 'ok', '--reviewed'])
  assert.deepEqual(rows()[0]?.['review'], {
    head: 'def5678', norms: '', at: '2026-11-08T10:11:12Z',
    verdict: { head: 'def5678', result: 'accepted', words: 'ok', findings: null, rounds: 1, at: '2026-11-08T10:11:12Z' },
  })
  const again = await cli(['fixed', r, '1', '--head', '9990000'])
  assert.doesNotMatch(again, /already has its correction round/)
  // The same commit abbreviated on one side is the same head: the review keeps its norms and its correction round, no review step is said.
  const long = `abc1234${'0'.repeat(33)}`
  await cli(['review', r, '1', '--head', 'abc1234', '--norms', 'tool'])
  await cli(['fixed', r, '1', '--head', 'abc1234'])
  await cli(['verdict', r, '1', '--head', long, '--result', 'pass', '--words', 'ok', '--reviewed'])
  const abbreviated = rows()[0]?.['review'] as Record<string, unknown>
  assert.deepEqual([abbreviated['head'], abbreviated['norms'], (abbreviated['fixed'] as Record<string, unknown>)['head']], ['abc1234', 'tool', 'abc1234'])
  // Without the flag the warning stays: a person who forgot `review` is told.
  const second = await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  assert.equal(second.startsWith('0|2'), true)
  assert.match(await cli(['verdict', r, '2', '--head', 'abc1234', '--result', 'pass', '--words', 'clean']), /row 2 has no review recorded/)
})

test('fixed again at the head the row already holds writes and counts nothing, and says so', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  await cli(['review', r, '1', '--head', 'abc1234'])
  await cli(['fixed', r, '1', '--head', 'def5678'])
  const held = rows()[0]
  // The same commit written in full is the same head.
  assert.equal(await cli(['fixed', r, '1', '--head', `def5678${'0'.repeat(33)}`]), '0|row 1: already fixed at def5678, nothing counted\n|')
  assert.deepEqual(rows()[0], held)
})

test('verdict: a pass or a fail is written only once another session posted its review at that head, an acceptance asks it too', async () => {
  await withGoals()
  const r = rec()
  const me = deps({ CLAUDE_CODE_SESSION_ID: 's1' })
  await cli(['open', r, '--class', 'c', '--tier', 'deep'], me)
  const pass = (head: string, flag: string[] = []): Promise<string> => cli(['verdict', r, '1', '--head', head, '--result', 'pass', '--words', 'clean', ...flag], me)
  // No review at all: refused on both paths, the row holds no verdict.
  for (const flag of [[], ['--reviewed']]) assert.match(await pass('abc1234', flag), /^1\|\|ERROR: verdict: no review session has posted a pass or a fail at abc1234: have a review session/)
  assert.equal((rows()[0]?.['review'] as Record<string, unknown> | undefined)?.['verdict'], undefined)
  // The reporting session's own record, a record at another head, or a result that is no reading, do not count.
  reviewPosted('abc1234', 's1')
  reviewPosted('fff0000', 'review-session')
  reviewPosted('abc1234', 'review-session', 'accepted')
  assert.match(await pass('abc1234', ['--reviewed']), /no review session has posted/)
  assert.match(await pass('abc1234'), /no review session has posted/)
  // The review session's record at that head, either side abbreviated: written.
  reviewPosted('abc1234', 'review-session', 'fail')
  assert.match(await pass('abc1234', ['--reviewed']), /^0\|row 1: pass/)
  assert.match(await pass(`abc1234${'0'.repeat(33)}`), /^0\|row 1: pass/)
  // An acceptance answers a review too: with no review session's pass or fail at its head it is refused, after a fail of one it is written.
  const accept = (head: string): Promise<string> => cli(['verdict', r, '1', '--head', head, '--result', 'accepted', '--words', 'ok'], me)
  assert.match(await accept('9990000'), /^1\|\|ERROR: verdict: no review session has posted a pass or a fail at 9990000: .*, accepted included/)
  reviewPosted('9990000', 'review-session', 'fail')
  assert.match(await accept('9990000'), /^0\|row 1: accepted/)
})

test('verdict: PR_RECORDS_DIR moves the records it reads, the config dir\'s no longer count', async () => {
  await withGoals()
  const r = rec()
  const trial = deps({ CLAUDE_CODE_SESSION_ID: 's1', PR_RECORDS_DIR: join(dir, 'trial-records') })
  await cli(['open', r, '--class', 'c', '--tier', 'deep'], trial)
  const pass = (): Promise<string> => cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'pass', '--words', 'clean'], trial)
  reviewPosted('abc1234')
  assert.match(await pass(), /no review session has posted/)
  const at = join(dir, 'trial-records', 'o', 'r', 'abc1234'.padEnd(40, '0'))
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, 'review.20261108T101112Z.review-session-pass.json'), JSON.stringify({ v: 1, repo: 'o/r', pr: 1, head: 'abc1234'.padEnd(40, '0'), kind: 'review', result: 'pass', producer: 'orchestrator', detail: '', session: 'review-session', at: '2026-11-08T10:11:12Z' }))
  assert.match(await pass(), /^0\|row 1: pass/)
})

test('surface and audit', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  assert.match(await cli(['surface', r, '1']), /give one of --ui <owner\/repo>#<n>/)
  assert.match(await cli(['surface', r, '1', '--ui', 'bad']), /got: bad/)
  assert.match(await cli(['surface', r, '1', '--ui']), /got: nothing/)
  assert.equal(await cli(['surface', r, '1', '--none', '--none']), '1||ERROR: surface: give one of --ui, --minor or --none\n')
  assert.equal(await cli(['surface', r, '1', '--bogus']), '1||ERROR: surface: unknown option --bogus\n')
  assert.match(await cli(['surface', r, '1', '--minor', '']), /--minor needs the reason/)
  assert.equal(await cli(['surface', r, '1', '--ui', 'o/r#12']), '0||')
  assert.equal(await cli(['audit', r, '1']), '1||ERROR: audit: --head is required\n')
  assert.match(await cli(['audit', r, '1', '--head', 'abc']), /too short/)
  assert.match(await cli(['audit', r, '1', '--head', 'abc1234', '--images', '0']), /got: 0/)
  assert.match(await cli(['audit', r, '1', '--head', 'abc1234']), /got: nothing/)
  assert.match(await cli(['audit', r, '1', '--head', 'abc1234', '--images', '2', '--defect', '']), /--defect needs the defect/)
  assert.equal(await cli(['audit', r, '1', '--bogus', 'x']), '1||ERROR: audit: unknown option --bogus\n')
  assert.equal(await cli(['audit', r, '1', '--head', 'abc1234', '--images', '2', '--defect', 'a', '--defect', 'b']), '0||')
  assert.deepEqual(rows()[0]?.['audit'], { head: 'abc1234', images: 2, defects: ['a', 'b'], at: '2026-11-08T10:11:12Z' })
  assert.deepEqual(rows()[0]?.['surface'], { kind: 'ui', pr: 'o/r#12', reason: '', at: '2026-11-08T10:11:12Z' })
})

test('ready: the surface and the audit only; the head, the review and the label are the gate\'s', async () => {
  await withGoals()
  const r = rec()
  const two = '![a](x.png)\n<img src=y>'
  for (let k = 0; k < 4; k++) await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  assert.equal(await cli(['ready', r, '1']), '1||ERROR: ready: --head is required\n')
  assert.match(await cli(['ready', r, '1', '--head', 'abc1234']), /does not say whether its pull request changes a frontend surface/)
  await cli(['surface', r, '1', '--ui', 'o/r#12'])
  assert.match(await cli(['ready', r, '1', '--head', 'abc1234']), /could not read the description of o\/r#12/)
  const d = (body: string): Deps & World => deps({}, { body })
  assert.match(await cli(['ready', r, '1', '--head', 'abc1234'], d('`<img src=x>`')), /carries no screenshot: not ready/)
  assert.match(await cli(['ready', r, '1', '--head', 'abc1234'], d(two)), /no audit of the images on o\/r#12 is recorded/)
  await cli(['audit', r, '1', '--head', 'abc1234', '--images', '1'])
  assert.match(await cli(['ready', r, '1', '--head', 'fff9999'], d(two)), /audited at abc1234, head is fff9999/)
  assert.match(await cli(['ready', r, '1', '--head', 'abc1234'], d(two)), /the audit covers 1 image\(s\), the description of o\/r#12 carries 2/)
  await cli(['audit', r, '1', '--head', 'abc1234', '--images', '2', '--defect', 'icon off', '--defect', 'stray text'])
  assert.match(await cli(['ready', r, '1', '--head', 'abc1234'], d(two)), /recorded 2 defect\(s\): icon off; stray text\. Fix each one/)
  await cli(['audit', r, '1', '--head', 'abc1234', '--images', '2'])
  // The E2E line is the github gate's, not this pre-check's: none is asked, none is refused.
  assert.equal(await cli(['ready', r, '1', '--head', 'abc1234', '--e2e', 'E2E: none — x'], d(two)), '1||ERROR: ready: unknown option --e2e\n')
  // The review at the head and the `Ready` label are the github gate's: a row no review touched,
  // or one read at another head (a rebase), is neither refused here nor handed a label command.
  assert.equal(await cli(['ready', r, '1', '--head', 'abc1234'], d(two)), '0|ready: row 1: 2 screenshot(s) on o/r#12, audited clean at abc1234\n|')
  await cli(['review', r, '1', '--head', 'abc1234', '--norms', 'tool'])
  assert.equal(await cli(['ready', r, '1', '--head', 'abc1234ffff'], d(two)), '0|ready: row 1: 2 screenshot(s) on o/r#12, audited clean at abc1234\n|')
  assert.equal(await cli(['ready', r, '1', '--head', '9999999'], d(two)), '0|ready: row 1: 2 screenshot(s) on o/r#12, audited clean at abc1234\n|')
  assert.match(await cli(['ready', r, '1', '--head', '99'], d(two)), /head 99 is too short/)

  // A minor row: no review, a review, its correction and a head neither read: the same line.
  await cli(['surface', r, '2', '--minor', 'a tooltip'])
  const minor = '0|ready: row 2: frontend change ruled minor: a tooltip - tell the operator this reason with the ready\n|'
  assert.equal(await cli(['ready', r, '2', '--head', 'aaaaaaa']), minor)
  await cli(['review', r, '2', '--head', 'aaaaaaa', '--norms', 'none'])
  await cli(['fixed', r, '2', '--head', 'bbbbbbb'])
  assert.equal(await cli(['ready', r, '2', '--head', 'ccccccc']), minor)

  // A row of no surface, with no E2E line: ready, and no E2E field written.
  await cli(['surface', r, '3', '--none'])
  assert.equal(await cli(['ready', r, '3', '--head', 'abc1234']), '0|ready: row 3: no frontend surface\n|')
  assert.equal(rows()[2]?.['e2e'], undefined)
  assert.match(await cli(['exempt', r, '--e2e', 'fine 2026-11-02']), /unknown subcommand: exempt/)
})

test('cost: measured, counted once, recounted when priced, named on a legacy row', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--model', 'm'])
  const priced = deps({}, { cost: s => s === 'bad' ? { status: 3, stdout: '', stderr: '' } : s === 'junk' ? ok('nope') : s === 'text' ? ok('{"cost_usd":"1"}') : ok(JSON.stringify({ cost_usd: s.startsWith('u') ? null : 0.25 })) })
  assert.equal(await cli(['cost', r, '1'], priced), '1||ERROR: cost: --session is required\n')
  assert.equal(await cli(['cost', r, '1', '--session', 'a'], priced), '0|cost: row 1 +0.25 (session a)\n|')
  assert.ok(priced.calls.includes('python3 /p/routing.py cost --session a --json'))
  assert.match(await cli(['cost', r, '1', '--session', 'a'], priced), /^0\|\|WARNING: cost: session a is already counted on row 1/)
  assert.equal(await cli(['cost', r, '1', '--session', 'u1'], priced), '0|cost: row 1 +null (session u1)\n|WARNING: cost: session u1 has an unpriced model: row 1 is marked cost_incomplete\n')
  assert.equal(await cli(['cost', r, '1', '--session', 'bad'], priced), '1||ERROR: cost: could not measure session bad\n')
  assert.equal(await cli(['cost', r, '1', '--session', 'junk'], priced), `1||ERROR: could not update ${r}\n`)
  assert.equal(await cli(['cost', r, '1', '--session', 'text'], priced), `1||ERROR: could not update ${r}\n`)
  assert.match(await cli(['cost', r, '1', '--session', 'a', '--recount'], priced), /--recount is for a row written before the unpriced list/)
  assert.deepEqual([rows()[0]?.['cost_usd'], rows()[0]?.['sessions'], rows()[0]?.['unpriced'], rows()[0]?.['cost_incomplete']], [0.25, ['a', 'u1'], ['u1'], true])
  // Its model priced at last: the unpriced session is counted again, and the row is complete.
  const later = deps({}, { cost: () => ok('{"cost_usd": 0.5}') })
  await cli(['cost', r, '1', '--session', 'u1'], later)
  assert.deepEqual([rows()[0]?.['cost_usd'], rows()[0]?.['unpriced'], rows()[0]?.['cost_incomplete']], [0.75, [], false])

  // Rows written before the unpriced list: all unpriced when nothing is counted, else named.
  writeFileSync(r, '{"id":1,"class":"x","tier":"deep","rounds":0,"state":"open","cost_incomplete":true,"cost_usd":0,"sessions":["z","a"]}\n{"id":2,"class":"x","rounds":0,"state":"open","cost_incomplete":true,"cost_usd":0.5,"sessions":["z","a"]}\n')
  assert.equal(await cli(['cost', r, '1', '--session', 'z'], later), '0|cost: row 1 +0.5 (session z)\n|')
  assert.deepEqual([rows()[0]?.['unpriced'], rows()[0]?.['sessions']], [['a'], ['a', 'z']])
  assert.match(await cli(['cost', r, '2', '--session', 'z'], later), /already counted/)
  assert.equal(await cli(['cost', r, '2', '--session', 'a', '--recount'], later), '0|cost: row 2 +0.5 (session a)\n|')
  assert.deepEqual([rows()[1]?.['cost_usd'], rows()[1]?.['unpriced'], rows()[1]?.['cost_incomplete']], [1, [], false])
  assert.ok(later.calls.includes('python3 /p/routing.py cost --session a --json'))
  assert.equal(await cli(['cost', r, '1', '--bogus'], later), '1||ERROR: cost: unknown option --bogus\n')
})

test('cost: a session one row of the record counts is not counted on another', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--model', 'm'])
  await cli(['open', r, '--class', 'c', '--model', 'm'])
  await cli(['cost', r, '1', '--session', 'a'])
  assert.equal(await cli(['cost', r, '2', '--session', 'a']), '0||WARNING: cost: session a is already counted on row 1, not counted again on row 2\n')
  assert.deepEqual(rows().map(row => [row['cost_usd'], row['sessions']]), [[0.5, ['a']], [0, []]])
})

test('cost: a session counted again after it grew, a resumed one, adds the difference alone', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--model', 'm'])
  await cli(['cost', r, '1', '--session', 'a'], deps({}, { cost: () => ok('{"cost_usd": 0.5}') }))
  const grown = deps({}, { cost: () => ok('{"cost_usd": 0.75}') })
  assert.equal(await cli(['cost', r, '1', '--session', 'a'], grown), '0|cost: row 1 +0.25 (session a)\n|')
  assert.match(await cli(['cost', r, '1', '--session', 'a'], grown), /^0\|\|WARNING: cost: session a is already counted on row 1/)
  assert.deepEqual([rows()[0]?.['cost_usd'], rows()[0]?.['sessions'], rows()[0]?.['cost_incomplete']], [0.75, ['a'], false])
})

test('summary: the statistics and the open rows, or one reading of them', async () => {
  const r = rec()
  assert.equal(await cli(['summary', r]), `0|dispatch-record: no record at ${r}\n|`)
  mkdirSync(join(dir, 'p'))
  const row = (o: Record<string, unknown>): string => JSON.stringify({ rounds: 0, state: 'closed', ...o })
  writeFileSync(r, [
    row({ id: 1, class: 'feat', model: 'm', explore: true, cost_usd: 0.1 }),
    row({ id: 2, class: 'feat', model: 'm', explore: true, cost_usd: 0.2 }),
    row({ id: 3, class: 'feat', model: 'm', explore: true, cost_usd: 0.3, cost_incomplete: true }),
    row({ id: 4, class: 'fix', tier: 'light', cascade: true, rounds: 3, escaped: true }),
    row({ id: 5, class: 'fix', tier: 'light', cascade: true, rounds: 2 }),
    row({ id: 6, class: 'fix', model: 'n', effort: 'low', explore: true, rounds: 2 }),
    row({ id: 7, class: 'docs', tier: 'deep', state: 'open', label: 'seven' }),
    row({ id: 8, class: 'docs', tier: 'deep', state: 'open', label: 'eight', deferred: 'later 2026-11-01' }),
    '',
  ].join('\n'))
  assert.deepEqual((await cli(['summary', r])).split('\n'), [
    '0|class=docs tier=deep dispatches=2 closed=0 rounds_avg=0',
    'class=feat pair=m/default dispatches=3 closed=3 rounds_avg=0 cost_avg=0.15',
    'class=fix pair=n/low dispatches=1 closed=1 rounds_avg=2',
    'class=fix tier=light dispatches=2 closed=2 rounds_avg=2.5',
    'signal=fix at n/low averages 2 rounds: the drop did not pay, revert it for this class',
    'signal=fix at light averages 2.5 rounds: the drop did not pay, revert it for this class',
    'escapes=fix at light: 1 of 2 rows had a defect found later',
    'signal=double-read fix at light: an approval missed a defect. Give the next round a SECOND reader with a different lens, and keep a finding only when both see it',
    'cascade=fix at light: 0 of 2 paid',
    'signal=stop cascading fix at light: 0 of 2 paid, the retries cost more than the tier saved',
    'frozen=fix',
    'promote=feat m/default',
    'open=7 label=seven',
    'deferred=8 label=eight ruling=later 2026-11-01',
    '|',
  ])
  assert.equal(await cli(['summary', r, '--open']), '0|open=7 label=seven\ndeferred=8 label=eight ruling=later 2026-11-01\n|')
  assert.equal(await cli(['summary', r, '--open', '--ids']), '0|open=1\ndeferred=1\nids: 7 8\n|')
  assert.equal(await cli(['summary', r, '--open', '--label', '8,1,9']), `0|deferred=8 label=eight ruling=later 2026-11-01\n|WARNING: summary: row 1 is not open in ${r}\nWARNING: summary: row 9 is not open in ${r}\n`)
  assert.match(await cli(['summary', r, '--ids']), /--ids and --label read the open rows: add --open/)
  assert.match(await cli(['summary', r, '--open', '--ids', '--label', '2']), /two readings/)
  assert.match(await cli(['summary', r, '--label', 'x']), /--label needs the row ids/)
  assert.match(await cli(['summary', r, '--bogus']), /unknown argument --bogus/)
  assert.deepEqual(summaryLines([]), [])
  // A row written under the corrective class's former name reads as the class it stands for.
  assert.deepEqual(summaryLines([{ id: 1, class: 'n-bis', tier: 'light', rounds: 1, state: 'closed' }, { id: 2, class: 'corrective', tier: 'light', rounds: 1, state: 'closed' }]),
    ['class=corrective tier=light dispatches=2 closed=2 rounds_avg=1'])
})

test('goals: handed to goals.ts, the record registered from its first write', async () => {
  const sessions = join(dir, 'cfg', 'sessions')
  mkdirSync(sessions, { recursive: true })
  writeFileSync(join(sessions, '1.json'), '{"sessionId":"s1","name":"Orch: build","updatedAt":1}')
  const r = rec()
  const d = deps({ CLAUDE_CODE_SESSION_ID: 's1' }, { goals: 0 })
  assert.match(await cli(['goals', r], d), /a subcommand is required/)
  assert.match(await cli(['goals', r, 'bogus'], d), /unknown subcommand: bogus/)
  assert.equal(await cli(['goals', r, 'init', '--spec', 'none'], d), '0||')
  assert.ok(d.calls.includes(`node /p/goals.ts init ${join(dir, 'p')}/goals.md --spec none`))
  assert.equal(readFileSync(`${r}.owner`, 'utf8'), 'Orch: build\n')
  assert.equal(readFileSync(join(dir, 'state', 'records', 's1'), 'utf8'), `${join(dir, 'p', 'r.jsonl')}\n`)
  assert.equal(await cli(['goals', r, 'status'], deps({ CLAUDE_CODE_SESSION_ID: 's1' }, { goals: 3 })), '3||')
  assert.equal(readFileSync(join(dir, 'state', 'records', 's1'), 'utf8'), `${join(dir, 'p', 'r.jsonl')}\n`)
})

test('the owner: claimed by the first write, given back on a failed write, and refusing no session that takes up the rows', async () => {
  await withGoals()
  const sessions = join(dir, 'cfg', 'sessions')
  mkdirSync(sessions, { recursive: true })
  writeFileSync(join(sessions, '1.json'), '{"sessionId":"s1","name":"Orch: build [abc]","updatedAt":1}')
  writeFileSync(join(sessions, '2.json'), '{"sessionId":"s2","name":"Orch: other","updatedAt":1}')
  const r = rec()
  const s1 = (): Deps & World => deps({ CLAUDE_CODE_SESSION_ID: 's1' })
  // A failed first write gives its claim back.
  assert.match(await cli(['open', r, '--class', 'c'], s1()), /--tier or --model is required/)
  assert.equal(existsSync(`${r}.owner`), false)
  assert.equal(await cli(['open', r, '--class', 'c', '--tier', 'deep'], s1()), '0|1\n|')
  assert.equal(readFileSync(`${r}.owner`, 'utf8'), 'Orch: build\n')
  // Another orchestration, and a session of none, write the rows: the owner stays, nothing is registered under them.
  assert.equal(await cli(['round', r, '1'], deps({ CLAUDE_CODE_SESSION_ID: 's2' })), '0||')
  assert.equal(await cli(['note', r, '1', 'taken up'], deps({ CLAUDE_CODE_SESSION_ID: 's3' })), '0||')
  assert.deepEqual([rows()[0]?.['rounds'], rows()[0]?.['note']], [1, 'taken up'])
  assert.equal(readFileSync(`${r}.owner`, 'utf8'), 'Orch: build\n')
  assert.equal(existsSync(join(dir, 'state', 'records', 's3')), false)
  // Outside any session, the operator's shell writes.
  assert.equal(await cli(['round', r, '1']), '0||')
  // A read by another claims and registers nothing; a read by the owner registers.
  assert.equal(existsSync(join(dir, 'state', 'records', 's2')), false)
  await cli(['summary', r, '--open'], deps({ CLAUDE_CODE_SESSION_ID: 's2' }))
  assert.equal(existsSync(join(dir, 'state', 'records', 's2')), false)
  rmSync(join(dir, 'state'), { recursive: true })
  await cli(['summary', r, '--open'], s1())
  assert.equal(readFileSync(join(dir, 'state', 'records', 's1'), 'utf8'), `${r}\n`)
  // An empty owner file is claimed; the registry is never written twice for one record.
  writeFileSync(`${r}.owner`, '')
  assert.equal(await cli(['round', r, '1'], s1()), '0||')
  assert.equal(readFileSync(`${r}.owner`, 'utf8'), 'Orch: build\n')
  assert.equal(readFileSync(join(dir, 'state', 'records', 's1'), 'utf8'), `${r}\n`)
  // A record with no owner, written outside a session, is claimed by a session's next write.
  rmSync(`${r}.owner`)
  await cli(['round', r, '1'])
  assert.equal(existsSync(`${r}.owner`), false)
  mkdirSync(`${r}.owner`)
  assert.equal(await cli(['round', r, '1'], s1()), '0||')
  rmSync(`${r}.owner`, { recursive: true })
  // A registry that cannot be written never fails the command.
  writeFileSync(join(dir, 'state', 'records', 's1.lock'), '')
  writeFileSync(join(dir, 'blocked'), '')
  assert.equal(await cli(['round', r, '1'], deps({ CLAUDE_CODE_SESSION_ID: 's1', ORCHESTRATOR_STATE_DIR: join(dir, 'blocked') })), '0||')
})

test('the records registry is written under the data root the protected root places, never on the protected root', async () => {
  mkdirSync(join(dir, 'cfg', 'sessions'), { recursive: true })
  writeFileSync(join(dir, 'cfg', 'sessions', '1.json'), '{"sessionId":"s1","name":"Orch: build","updatedAt":1}')
  mkdirSync(join(dir, 'state'), { recursive: true })
  writeFileSync(join(dir, 'state', 'data-root.json'), JSON.stringify({ version: 1, dir: join(dir, 'shared') }))
  const r = rec()
  assert.equal(stateRoot({ ORCHESTRATOR_STATE_DIR: join(dir, 'state') }), join(dir, 'shared'))
  assert.equal(await cli(['goals', r, 'init', '--spec', 'none'], deps({ CLAUDE_CODE_SESSION_ID: 's1' }, { goals: 0 })), '0||')
  assert.equal(readFileSync(join(dir, 'shared', 'records', 's1'), 'utf8'), `${r}\n`)
  assert.equal(existsSync(join(dir, 'state', 'records')), false)
})

// ----- the audit trail: each write leaves its fact in the journal, never its words -----

/** The journal a test reads: the dispatch events (one per write) apart from the steps, links and escapes. */
function journaled(env: Record<string, string> = {}, answers: Answers = {}): Deps & World & { events: Record<string, unknown>[]; dispatches: Record<string, unknown>[] } {
  const events: Record<string, unknown>[] = []
  const dispatches: Record<string, unknown>[] = []
  const journal = (event: object): void => {
    const e = event as Record<string, unknown>
    ;(e['kind'] === 'dispatch' ? dispatches : events).push(e)
  }
  return { ...deps({ CLAUDE_CODE_SESSION_ID: 'orch-1', ...env }, answers), journal, events, dispatches }
}

const factsOf = (events: readonly Record<string, unknown>[]) =>
  events.map(e => [e['kind'], (e['source'] as { code: string }).code, e['fact'] ?? e['evidence'], e['subject']])

test('a row\'s life is written to the journal: each step with its time, its record and its row', async () => {
  await withGoals()
  const d = journaled()
  const head = 'b'.repeat(40)
  assert.equal(await cli(['open', rec(), '--class', 'feature', '--tier', 'deep', '--label', 'A: the secret label (G1)'], d), '0|1\n|')
  await cli(['review', rec(), '1', '--head', head], d)
  await cli(['round', rec(), '1'], d)
  await cli(['fixed', rec(), '1', '--head', 'c'.repeat(7)], d)
  const record = 'p/r.jsonl'
  const none = { repo: null, pr: null, head: null }
  assert.deepEqual(factsOf(d.events), [
    ['step', 'orchestrator.dispatch.open', { step: 'implement', edge: 'start', record, row: 1, result: null }, none],
    ['step', 'orchestrator.dispatch.review', { step: 'review', edge: 'end', record, row: 1, result: null }, { ...none, head }],
    ['step', 'orchestrator.dispatch.round', { step: 'correction', edge: 'start', record, row: 1, result: null }, none],
    ['step', 'orchestrator.dispatch.fixed', { step: 'correction', edge: 'end', record, row: 1, result: null }, none],
  ])
  for (const event of d.events) {
    assert.equal(event['at'], '2026-11-08T10:11:12Z')
    assert.equal((event['context'] as { session: string }).session, 'orch-1')
    assert.ok(parseJournalEvent(event), JSON.stringify(event))
  }
  assert.ok(!JSON.stringify(d.events).includes('secret'))
})

test('a verdict --reviewed is the review of its head: it leaves the review step in the journal, the head with it', async () => {
  await withGoals()
  const d = journaled()
  const head = 'd'.repeat(40)
  const none = { repo: null, pr: null, head: null }
  reviewPosted(head)
  await cli(['open', rec(), '--class', 'feature', '--tier', 'deep'], d)
  d.events.length = 0
  // A row with no review: the verdict records the head and says so.
  await cli(['verdict', rec(), '1', '--head', head, '--result', 'pass', '--words', 'clean', '--reviewed'], d)
  assert.deepEqual(factsOf(d.events), [
    ['step', 'orchestrator.dispatch.review', { step: 'review', edge: 'end', record: 'p/r.jsonl', row: 1, result: null }, { ...none, head }],
  ])
  // Without the flag, or with the review already at that head, the verdict says no review step.
  d.events.length = 0
  await cli(['verdict', rec(), '1', '--head', head, '--result', 'pass', '--words', 'clean', '--reviewed'], d)
  await cli(['verdict', rec(), '1', '--head', head, '--result', 'pass', '--words', 'clean'], d)
  assert.deepEqual(d.events, [])
})

test('a row is linked to the sessions that worked it, its pull request and the goals it met, by names alone', async () => {
  await withGoals()
  const d = journaled({}, { body: '![shot](https://x/y.png)' })
  await cli(['open', rec(), '--class', 'feature', '--tier', 'deep'], d)
  d.events.length = 0
  await cli(['cost', rec(), '1', '--session', 'agent-7'], d)
  await cli(['surface', rec(), '1', '--ui', 'acme/thing#12'], d)
  await cli(['close', rec(), '1', '--verdict', 'thing#12 merged 87586ec, the operator said « fine »'], d)
  await cli(['goals', rec(), 'met', 'G2', '--evidence', 'commit:abc1234', '--evidence', 'acme/thing#12'], d)
  const record = 'p/r.jsonl'
  const link = (fact: Record<string, unknown>) => ({ record, row: 1, session: null, goal: null, prs: [], ...fact })
  const none = { repo: null, pr: null, head: null }
  assert.deepEqual(factsOf(d.events), [
    ['link', 'orchestrator.dispatch.cost', link({ session: 'agent-7' }), none],
    ['link', 'orchestrator.dispatch.surface', link({}), { ...none, repo: 'acme/thing', pr: 12 }],
    ['link', 'orchestrator.dispatch.close', link({ prs: ['thing#12'] }), none],
    ['link', 'orchestrator.goals.met', link({ row: null, goal: 'G2', prs: ['acme/thing#12'] }), none],
  ])
  assert.ok(!JSON.stringify(d.events).includes('fine'))
})

test('an escape is the version 1 event the record points at; a refused write and a read leave nothing', async () => {
  await withGoals()
  const d = journaled()
  await cli(['open', rec(), '--class', 'feature', '--tier', 'deep'], d)
  d.events.length = 0
  await cli(['escaped', rec(), '1'], d)
  assert.deepEqual(factsOf(d.events), [['escape', 'orchestrator.dispatch.escaped', [{ type: 'record', path: 'p/r.jsonl' }], { repo: null, pr: null, head: null }]])
  assert.equal(d.events[0]?.['v'], 1)
  d.events.length = 0
  assert.match(await cli(['review', rec(), '9', '--head', 'abc1234'], d), /^1\|/)
  await cli(['summary', rec()], d)
  await cli(['goals', rec(), 'met', 'G1', '--evidence', 'x#1'], journaled({}, { goals: 1 }))
  assert.deepEqual(d.events, [])
})

test('each write is published as a dispatch event: the row, its class and pair, a one-word verdict, a full head; a read or a refused write publishes none', async () => {
  await withGoals()
  const d = journaled()
  const head = 'e'.repeat(40)
  reviewPosted('abc1234', 'review-session', 'fail')
  await cli(['open', rec(), '--class', 'feature', '--model', 'model-x-1[1m]', '--effort', 'high', '--label', 'A: secret'], d)
  await cli(['open', rec(), '--class', 'Odd Class', '--tier', 'light'], d)
  await cli(['review', rec(), '1', '--head', head], d)
  await cli(['verdict', rec(), '1', '--head', 'abc1234', '--result', 'fail', '--words', 'secret words'], d)
  await cli(['close', rec(), '1', '--verdict', 'merged'], d)
  await cli(['close', rec(), '2', '--verdict', 'thing#12 merged, the secret said'], d)
  await cli(['pr', rec(), 'acme/app#7', '--working', 'Agent: secret'], d)
  await cli(['goals', rec(), 'met', 'G1', '--evidence', 'x#1'], d)
  await cli(['summary', rec()], d)
  await cli(['goals', rec(), 'status'], d)
  assert.match(await cli(['round', rec(), '9'], d), /^1\|/)
  const record = 'p/r.jsonl'
  const pair = { class: 'feature', tier: null, model: 'model-x-1[1m]', effort: 'high' }
  const bare = { class: null, tier: null, model: null, effort: null, verdict: null }
  assert.deepEqual(d.dispatches.map(e => [(e['source'] as { code: string }).code, e['fact'], (e['subject'] as { head: string | null }).head]), [
    ['orchestrator.dispatch.open', { sub: 'open', record, row: 1, ...pair, verdict: null }, null],
    ['orchestrator.dispatch.open', { sub: 'open', record, row: 2, ...bare, tier: 'light' }, null],
    ['orchestrator.dispatch.review', { sub: 'review', record, row: 1, ...pair, verdict: null }, head],
    ['orchestrator.dispatch.verdict', { sub: 'verdict', record, row: 1, ...pair, verdict: 'fail' }, null],
    ['orchestrator.dispatch.close', { sub: 'close', record, row: 1, ...pair, verdict: 'merged' }, null],
    ['orchestrator.dispatch.close', { sub: 'close', record, row: 2, ...bare, tier: 'light' }, null],
    ['orchestrator.dispatch.pr', { sub: 'pr', record, row: null, ...bare }, null],
    ['orchestrator.dispatch.goals', { sub: 'goals', record, row: null, ...bare }, null],
  ])
  for (const event of d.dispatches) {
    assert.equal(event['v'], 3)
    assert.equal((event['context'] as { session: string }).session, 'orch-1')
    assert.ok(parseJournalEvent(event), JSON.stringify(event))
  }
  assert.ok(!JSON.stringify(d.dispatches).includes('secret'))
})

test('a write that finds its work already done publishes no dispatch event: a head already fixed, a session already counted, a line already archived', async () => {
  await withGoals()
  const d = journaled()
  await cli(['open', rec(), '--class', 'feature', '--tier', 'deep'], d)
  await cli(['open', rec(), '--class', 'feature', '--tier', 'deep'], d)
  // A row whose session was counted before each session's figure was kept.
  writeFileSync(rec(), `${readFileSync(rec(), 'utf8')}{"id":3,"class":"feature","rounds":0,"state":"open","cost_usd":0.5,"sessions":["old"],"unpriced":[]}\n`)
  await cli(['fixed', rec(), '1', '--head', 'c'.repeat(7)], d)
  await cli(['cost', rec(), '1', '--session', 'agent-7'], d)
  await cli(['pr', rec(), 'acme/app#7', '--waiting', 'the checks'], d)
  await cli(['pr-archive', rec(), 'acme/app#7'], d)
  assert.deepEqual(d.dispatches.map(e => (e['fact'] as { sub: string }).sub), ['open', 'open', 'fixed', 'cost', 'pr', 'pr-archive'])
  d.dispatches.length = 0
  d.events.length = 0
  const held = readFileSync(rec(), 'utf8')
  assert.match(await cli(['fixed', rec(), '1', '--head', 'c'.repeat(7)], d), /^0\|/)
  // The same figure measured again, a session another row counts, a session counted with no figure kept.
  assert.match(await cli(['cost', rec(), '1', '--session', 'agent-7'], d), /^0\|/)
  assert.match(await cli(['cost', rec(), '2', '--session', 'agent-7'], d), /^0\|/)
  assert.match(await cli(['cost', rec(), '3', '--session', 'old'], d), /^0\|/)
  assert.match(await cli(['pr-archive', rec(), 'acme/app#7'], d), /^0\|/)
  assert.equal(readFileSync(rec(), 'utf8'), held)
  assert.deepEqual([d.dispatches, d.events], [[], []])
})

test('the record is named under the configuration directory when it lies there', async () => {
  const d = journaled()
  const inCfg = join(dir, 'cfg', 'claude-orchestrator', 'briefs', 'proj', 'dispatch.jsonl')
  mkdirSync(dirname(inCfg), { recursive: true })
  writeFileSync(join(dirname(inCfg), 'goals.md'), '# Goals\n')
  await cli(['open', inCfg, '--class', 'feature', '--tier', 'deep'], d)
  assert.equal((d.events[0]?.['fact'] as { record: string }).record, 'claude-orchestrator/briefs/proj/dispatch.jsonl')
})

test('a journal that cannot be written is said, and the command stands', async () => {
  await withGoals()
  writeFileSync(join(dir, 'cfg-file'), 'not a directory')
  const d = deps({ CLAUDE_CONFIG_DIR: join(dir, 'cfg-file') })
  const journal = scriptJournal({ CLAUDE_CONFIG_DIR: join(dir, 'cfg-file') }, d.now, line => d.err.push(`${line}\n`))
  const out = await main(['open', rec(), '--class', 'feature', '--tier', 'deep', '--done', SOME_END], { ...d, journal })
  assert.equal(out, 0)
  assert.equal(rows().length, 1)
  assert.match(d.err.join(''), /audit: the journal could not be written/)
})

test('a pull request put to work on another agent keeps the one before it on its line: a reviewer does not drop the implementer', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  assert.equal(await cli(['pr', r, 'acme/app#12', '--working', 'Agent: versioning']), '0|acme/app#12 en cours (worker Agent: versioning)\n|')
  assert.equal(await cli(['pr', r, 'acme/app#12', '--working', 'Agent: review 12 r1']), '0|acme/app#12 en cours (worker Agent: review 12 r1)\n|')
  const held = readFileSync(r, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>).find(line => line['pr'] === 12)
  assert.deepEqual([held?.['agent'], held?.['earlier']], ['Agent: review 12 r1', ['Agent: versioning']])
  // The implementer put on another pull request no longer works on the first one.
  assert.equal(await cli(['pr', r, 'acme/app#13', '--working', 'Agent: versioning']), '0|acme/app#13 en cours (worker Agent: versioning)\n|')
  const moved = readFileSync(r, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>).find(line => line['pr'] === 12)
  assert.deepEqual([moved?.['agent'], moved?.['earlier']], ['Agent: review 12 r1', undefined])
  // A wait set on another pull request moves nobody.
  assert.equal(await cli(['pr', r, 'acme/app#12', '--working', 'Agent: versioning']), '0|acme/app#12 en cours (worker Agent: versioning)\n|')
  assert.equal(await cli(['pr', r, 'acme/app#12', '--working', 'Agent: review 12 r2']), '0|acme/app#12 en cours (worker Agent: review 12 r2)\n|')
  await cli(['pr', r, 'acme/app#13', '--waiting', 'Agent: versioning'])
  const waited = readFileSync(r, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>).find(line => line['pr'] === 12)
  assert.deepEqual(waited?.['earlier'], ['Agent: versioning', 'Agent: review 12 r1'])
})

test('a pull request\'s line in the ledger: set, kept beside the rows, archived beside the record', async () => {
  await withGoals()
  const r = rec()
  await cli(['open', r, '--class', 'c', '--tier', 'deep'])
  assert.equal(await cli(['pr', r]), '1||ERROR: pr: a pull request <owner/name>#<n> is required\n')
  assert.equal(await cli(['pr', r, 'acme/app#x', '--working', 'Agent: a']), '1||ERROR: pr: a pull request <owner/name>#<n> is required, got: acme/app#x\n')
  assert.equal(await cli(['pr', r, 'acme/app#7']), '1||ERROR: pr: give one of --working "<worker>", --waiting "<what>" or --parked "<the operator\'s words, dated>"\n')
  assert.equal(await cli(['pr', r, 'acme/app#7', '--working', 'Agent: a', '--parked', 'later']), '1||ERROR: pr: give one of --working "<worker>", --waiting "<what>" or --parked "<the operator\'s words, dated>"\n')
  assert.equal(await cli(['pr', r, 'acme/app#7', '--waiting', ' ']), '1||ERROR: pr: --waiting needs its text\n')
  assert.equal(await cli(['pr', r, 'acme/app#7', '--working', 'Agent: a']), '0|acme/app#7 en cours (worker Agent: a)\n|')
  assert.equal(await cli(['pr', r, 'acme/app#8', '--waiting', 'la CI']), '0|acme/app#8 attend la CI depuis 2026-11-08T10:11Z\n|')
  assert.equal(await cli(['pr', r, 'acme/app#7', '--parked', 'plus tard, 2026-11-08']), "0|acme/app#7 mise en attente par l'opérateur\n|")
  const text = readFileSync(r, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
  assert.deepEqual(text.map(line => line['id'] ?? `${line['repo']}#${line['pr']} ${line['status']}`), [1, 'acme/app#8 waiting', 'acme/app#7 parked'])
  // The rows' readings never take a ledger line for a row.
  assert.equal(await cli(['summary', r, '--open', '--ids']), '0|open=1\ndeferred=0\nids: 1\n|')
  assert.equal(await cli(['round', r, '1']), '0||')
  assert.equal(readFileSync(r, 'utf8').split('\n').filter(Boolean).length, 3)
  assert.equal(await cli(['pr-archive', r, 'acme/app#9']), `1||ERROR: pr-archive: acme/app#9 has no line in ${r}\n`)
  assert.equal(await cli(['pr-archive', r, 'acme/app#7']), '0|archived acme/app#7\n|')
  // A line an agent still works on is the module's to archive, after it closed that agent.
  await cli(['pr', r, 'acme/app#11', '--working', 'Agent: b'])
  assert.equal(await cli(['pr-archive', r, 'acme/app#11']), '1||ERROR: pr-archive: acme/app#11 is still worked on by Agent: b: the module closes that agent once the pull request is merged or closed, then archives the line itself. Leave it.\n')
  await cli(['pr', r, 'acme/app#11', '--waiting', 'la CI'])
  assert.equal(await cli(['pr-archive', r, 'acme/app#11']), '0|archived acme/app#11\n|')
  // A line already archived is done, not missing: the call says so and writes nothing.
  assert.equal(await cli(['pr-archive', r, 'acme/app#7']), '0|already archived acme/app#7\n|')
  const archived = readFileSync(join(dir, 'p', 'r.archive.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
  assert.deepEqual(archived.map(line => [line['pr'], line['status'], line['archived']]), [[7, 'parked', '2026-11-08T10:11:12Z'], [11, 'waiting', '2026-11-08T10:11:12Z']])
  assert.deepEqual(readFileSync(r, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)['pr'] ?? 'row'), ['row', 8])
})

// Seen in review 2026-12-01: `.map(openLine)` passed each row's index as `short`, so every open row after the first printed a cut verdict.
test('the record\'s summary prints every open row whole, its verdict with its words and findings', async () => {
  const r = rec()
  mkdirSync(join(dir, 'p'), { recursive: true })
  const review = (n: number) => ({ verdict: { result: 'pass', head: `abcdef${n}000`, words: `r1 of row ${n}`, findings: `/x/index-${n}.md` } })
  writeFileSync(r, [1, 2, 3].map(n => JSON.stringify({ id: n, opened: '2026-12-01T00:00:00Z', class: 'defect', tier: 'light', label: `R${n}`, state: 'open', review: review(n) })).join('\n') + '\n')
  for (const args of [['summary', r, '--open'], ['summary', r]]) {
    const out = await cli(args)
    for (const n of [1, 2, 3]) assert.ok(out.includes(`open=${n} label=R${n} verdict=pass@abcdef${n} — r1 of row ${n} — findings=/x/index-${n}.md\n`), `${args.join(' ')}: row ${n} in ${out}`)
  }
})

test('yield: each step writes what sizing the review is decided on, and the table counts it by class and lane', async () => {
  await withGoals()
  const r = rec()
  const state = join(dir, 'state')
  mkdirSync(join(state, 'quota'), { recursive: true })
  const reset = 1_800_000_000
  const quota = (used: number): void => writeFileSync(join(state, 'quota', 'a.json'), JSON.stringify({ version: 1, account: 'a', config: join(dir, 'cfg'), seven_day: { used_percentage: used, resets_at: reset }, at: '2026-11-08T10:00:00Z' }))
  // The forge: each pull request's files, a test file among them; #5 is a read that fails.
  const listings: Record<string, string> = { 3: '5\t1\tsrc/b.ts\n', 4: '2\t0\tsrc/c.ts\n', 5: '8\t0\tsrc/d.ts\n', 7: '250\t10\tsrc/a.ts\n900\t0\tsrc/a.test.ts\n', 99: '' }
  const down = new Set(['5'])
  const forge = (base: Deps & World): Deps & World => ({ ...base, run: async argv => {
    if (argv[1] !== 'api') return base.run(argv)
    const pr = /pulls\/(\d+)\//.exec(argv[3] ?? '')?.[1] ?? ''
    return { ...ok(listings[pr] ?? ''), status: down.has(pr) ? 1 : 0 }
  } })
  const d = forge(deps())
  // github's records: a review of #4, none of #3 or #7.
  const records = join(dir, 'cfg', 'pr-records', 'o', 'r', 'f'.repeat(40))
  mkdirSync(records, { recursive: true })
  writeFileSync(join(records, 'review.x.json'), JSON.stringify({ v: 1, repo: 'o/r', pr: 4, head: 'f'.repeat(40), kind: 'review', result: 'pass', producer: 'orchestrator', detail: '', session: 's', at: '2026-11-08T10:00:00Z' }))
  mkdirSync(join(state, 'yield-plans'), { recursive: true })
  writeFileSync(join(state, 'yield-plans', 'o_r-pr7.json'), '{"v":1,"repo":"o/r","pr":7,"rounds":1}')
  const row = (id: number): Record<string, unknown> => rows().find(r => r['id'] === id) ?? {}
  const open = (klass: string): Promise<string> => cli(['open', r, '--class', klass, '--seen', 'a trial', '--tier', 'standard'], d)
  reviewPosted('abc1234', 'review-session', 'fail')
  reviewPosted('def5678')

  // Row 1: the spend of the dispatch, not of the opening, two rounds read, a cost, and a close the forge does not answer.
  quota(40)
  await open('feature')
  quota(55)
  await cli(['agent', r, '1', 'Work: a'], d)
  await cli(['verdict', r, '1', '--head', 'abc1234', '--result', 'fail', '--words', 'two', '--findings', '/b/r1.md', '--reviewed'], d)
  assert.equal(await cli(['facts', r, '1', '--head', 'abc1234', '--pr', 'o/r#7', '--kept', 'critical', '--kept', 'important', '--set-aside', 'important'], d), '0||')
  await cli(['fixed', r, '1', '--head', 'def5678'], d)
  await cli(['verdict', r, '1', '--head', 'def5678', '--result', 'pass', '--words', 'clean', '--reviewed'], d)
  await cli(['facts', r, '1', '--head', 'def5678', '--pr', 'o/r#7'], d)
  await cli(['cost', r, '1', '--session', 's1'], d)
  down.add('7')
  await cli(['close', r, '1', '--verdict', 'done'], d)
  down.delete('7')
  assert.deepEqual([row(1)['prs'], row(1)['lines'], row(1)['lane']], [[{ pr: 'o/r#7', lines: 260, lane: 'one-pass' }], 260, 'one-pass'])
  assert.deepEqual((row(1)['reads'] as Record<string, unknown>[]).map(read => [read['head'], read['kept'], read['set_aside']]),
    [['abc1234', { critical: 1, important: 1 }, { important: 1 }], ['def5678', {}, {}]])

  // Row 2: a pull request a record reviewed with no plan noted took the contract's own review, whatever its size.
  await open('study')
  await cli(['surface', r, '2', '--ui', 'o/r#4'], d)
  await cli(['close', r, '2', '--verdict', 'done'], d)
  assert.deepEqual([row(2)['lines'], row(2)['lane']], [2, 'full'])

  // Row 3: a defect whose pull request the ledger names by its agent, opened after the period, from #7.
  const later = forge({ ...deps(), now: () => new Date('2026-12-01T00:00:00Z') })
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'light'], later)
  await cli(['agent', r, '3', 'Work: b'], later)
  await cli(['pr', r, 'o/r#3', '--working', 'Work: b'], later)
  assert.match(await cli(['close', r, '3', '--verdict', 'fixed'], later), /close: row 3 does not say where its defect came from/)
  assert.equal(await cli(['close', r, '3', '--verdict', 'fixed', '--from', 'o/r#7'], later), '0||')
  assert.deepEqual([row(3)['lane'], row(3)['lines'], row(3)['from']], ['light', 6, { pr: 'o/r#7', lines: 260, lane: 'one-pass', reviewed: false }])

  // Row 4: marked escaped, a fail naming nothing kept, and a forge read that fails.
  await open('chore')
  await cli(['escaped', r, '4'], d)
  await cli(['round', r, '4'], d)
  await cli(['verdict', r, '4', '--head', 'abc1234', '--result', 'fail', '--words', 'x', '--reviewed'], d)
  await cli(['facts', r, '4', '--head', 'abc1234', '--pr', 'o/r#5'], d)
  assert.deepEqual([row(4)['lines'], (row(4)['reads'] as Record<string, unknown>[])[0]?.['kept']], [null, null])

  // Row 5: only the words that say merged name its pull request; two rounds counted, one read.
  await open('docs')
  await cli(['round', r, '5'], d)
  await cli(['round', r, '5'], d)
  await cli(['verdict', r, '5', '--head', 'abc1234', '--result', 'pass', '--words', 'clean', '--reviewed'], d)
  await cli(['facts', r, '5', '--head', 'abc1234'], d)
  await cli(['pr', r, 'o/r#7', '--waiting', 'CI'], d)
  await cli(['close', r, '5', '--verdict', 'seen o/r#4, r#7 merged'], d)
  assert.deepEqual((row(5)['prs'] as Record<string, unknown>[]).map(pr => pr['pr']), ['o/r#7'])

  // Row 6: an agent on two rows lends neither its pull requests; a defect from a pull request no row carries.
  await open('defect')
  await cli(['agent', r, '6', 'Work: b'], d)
  // Its words name the source too: a defect never takes the pull request it came from.
  await cli(['close', r, '6', '--verdict', 'o/r#99 merged broke it', '--from', 'o/r#99'], d)
  await open('fix')
  await cli(['close', r, '7', '--verdict', 'done'], d)
  assert.equal(row(6)['prs'], undefined)

  const table = (await cli(['yield', r, '--until', '2026-11-30'], d)).split('\n')
  assert.deepEqual(table.slice(3), [
    '| chore | ? | 1 | 0 | 1 (1/1) | - | - | - | - | 1 | 55 (1/1) |',
    '| defect | ? | 1 | 1 | 0 (1/1) | - | - | - | - | 0 | 55 (1/1) |',
    '| docs | one-pass | 1 | 1 | 2 (1/1) | 260 (1/1) | - | - | - | 0 | 55 (1/1) |',
    '| feature | one-pass | 1 | 1 | 1 (1/1) | 260 (1/1) | 1/1/0 (1/1) | 1 | 0.5 (1/1) | 1 | 55 (1/1) |',
    '| fix | ? | 1 | 1 | 0 (1/1) | - | - | - | - | 0 | 55 (1/1) |',
    '| study | full | 1 | 1 | 0 (1/1) | 2 (1/1) | - | - | - | 0 | 55 (1/1) |',
    'escape: row 3 from o/r#7 (lane one-pass, left unreviewed), on row 1',
    'escape: row 6 from o/r#99 (lane light, left unreviewed), on no row',
    'not counted, of 6: no lane 3, no lines 3, reviewed with partial or no findings 2, no cost 5, no spend 0, closed defects with no origin 1',
    '|',
  ])
  assert.match(await cli(['yield', r, '--since', 'May'], d), /--since takes a date/)
})

test('note: a pull request the note says merged gives the open row its lane at once, read on the forge once', async () => {
  await withGoals()
  const r = rec()
  const read: string[] = []
  const base = deps()
  let up = false
  const d: Deps & World = { ...base, run: async argv => {
    if (argv[1] !== 'api') return base.run(argv)
    read.push(argv[3] ?? '')
    return { ...ok('40\t2\tsrc/a.ts\n'), status: up ? 0 : 1 }
  } }
  // github's records hold the repository, with a review of another pull request.
  const records = join(dir, 'cfg', 'pr-records', 'o', 'r', 'f'.repeat(40))
  mkdirSync(records, { recursive: true })
  writeFileSync(join(records, 'review.x.json'), JSON.stringify({ v: 1, repo: 'o/r', pr: 4, head: 'f'.repeat(40), kind: 'review', result: 'pass', producer: 'orchestrator', detail: '', session: 's', at: '2026-11-08T10:00:00Z' }))
  const row = (): Record<string, unknown> => rows().find(one => one['id'] === 1) ?? {}
  await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'light', '--from', 'none'], d)
  await cli(['pr', r, 'o/r#7', '--waiting', 'CI'], d)
  await cli(['note', r, '1', 'r#7 in CI, after r#4'], d)
  assert.equal(row()['prs'], undefined)
  // The forge unread: the pull request is kept, its lane read again at the next note.
  await cli(['note', r, '1', 'r#7 merged abc1234'], d)
  assert.deepEqual([row()['prs'], row()['lane']], [[{ pr: 'o/r#7', lines: null, lane: null }], null])
  up = true
  await cli(['note', r, '1', 'r#7 merged abc1234 | installed'], d)
  assert.deepEqual([row()['state'], row()['prs'], row()['lane']], ['open', [{ pr: 'o/r#7', lines: 42, lane: 'light' }], 'light'])
  await cli(['note', r, '1', 'r#7 merged abc1234 | installed | proved'], d)
  assert.equal(read.length, 2)
})

test('yield --repo: the defects per merged pull request, reviewed or not and by size, with no row to carry its lane', async () => {
  await withGoals()
  const r = rec()
  const base = deps()
  let status = 0
  const asked: string[][] = []
  const d: Deps & World = { ...base, run: async argv => {
    if (argv[1] === 'api') return ok('')
    if (argv[1] !== 'pr') return base.run(argv)
    asked.push([...argv])
    return { ...ok('7\t40\t2026-11-05T10:00:00Z\n8\t60\t2026-11-06T10:00:00Z\n4\t900\t2026-11-07T10:00:00Z\n9\t10\t2026-12-05T10:00:00Z\n'), status }
  } }
  const records = join(dir, 'cfg', 'pr-records', 'o', 'r', 'f'.repeat(40))
  mkdirSync(records, { recursive: true })
  writeFileSync(join(records, 'review.x.json'), JSON.stringify({ v: 1, repo: 'o/r', pr: 4, head: 'f'.repeat(40), kind: 'review', result: 'pass', producer: 'orchestrator', detail: '', session: 's', at: '2026-11-08T10:00:00Z' }))
  for (const from of [['--from', 'o/r#7'], ['--from', 'o/r#7'], ['--from', 'none'], []]) await cli(['open', r, '--class', 'defect', '--seen', 'a trial', '--tier', 'light', ...from], d)
  const said = async (): Promise<string[]> => {
    const lines = (await cli(['yield', r, '--since', '2026-11-01', '--until', '2026-12-01', '--repo', 'o/r'], d)).split('\n')
    return lines.slice(lines.findIndex(line => line.startsWith('merged pull requests')))
  }
  assert.deepEqual((await said()).slice(0, 6), [
    'merged pull requests of o/r: 3, read on the forge; lines with tests; a defect is a row whose origin (--from) names the pull request',
    '| review | size | pull requests | lines | with a defect | defects | defects per 1000 lines |',
    '|---|---|---|---|---|---|---|',
    '| left unreviewed | up to 200 | 2 | 100 | 1 (50 %) | 2 | 20.00 |',
    '| reviewed | over 200 | 1 | 900 | 0 (0 %) | 0 | 0.00 |',
    'defect rows opened in the period: 4, 2 naming their origin, 1 saying nothing of it',
  ])
  assert.ok(asked[0]?.includes('merged:>=2026-11-01'))
  status = 1
  assert.equal((await said())[0], 'merged pull requests of o/r: the forge could not be read')
  assert.match(await cli(['yield', r, '--repo', 'r'], d), /--repo takes <owner\/name>/)
})

test('the record times an open row: executable with no agent until one is put on it, its launch settings kept beside it', async () => {
  await withGoals()
  const at = (minute: number, d: Deps & World = deps()): Deps & World => ({ ...d, now: () => new Date(Date.parse('2026-11-08T10:00:00Z') + minute * 60_000) })
  await cli(['open', rec(), '--class', 'c', '--tier', 'deep', '--blocker', 'row 9 closed'], at(0))
  await cli(['blocker', rec(), '1', 'none'], at(10))
  await cli(['agent', rec(), '1', 'Work: a', '--setting', 'model=m-1', '--setting', 'permission_mode=auto'], at(40))
  assert.equal(rows()[0]?.['blocked_ms'], 600_000)
  assert.equal(rows()[0]?.['unheld_max_ms'], 1_800_000)
  assert.equal(rows()[0]?.['phase'], 'held')
  assert.deepEqual(rows()[0]?.['launch'], { model: 'm-1', permission_mode: 'auto' })
  assert.match(await cli(['agent', rec(), '1', 'Work: a', '--setting', 'no value'], at(41)), /agent: give the session's name/)
  await cli(['close', rec(), '1', '--verdict', 'done'], at(50))
  assert.equal(rows()[0]?.['unheld_ms'], 1_800_000)
  assert.equal('phase' in (rows()[0] ?? {}), false)
})

test('the light-lane trial table reads only a period inside its window, and calls the drawn half owed a review', () => {
  const merged = [{ number: 1, lines: 50 }, { number: 2, lines: 80 }]
  // '' is what the command passes for an option left out.
  for (const [since, until] of [[undefined, undefined], ['', ''], ['2026-12-17', ''], ['2026-12-01', '2026-12-20'], ['2026-12-17', '2026-12-30']] as const) {
    const out = trialLines([], 'acme/thing', merged, since, until)
    assert.equal(out.length, 1)
    assert.match(out[0] ?? '', /inside its window/)
  }
  const inside = trialLines([], 'acme/thing', merged, '2026-12-16T09:00:00Z', '2026-12-22')
  assert.equal(inside.length, 5)
  assert.match(inside.join('\n'), /drawn, review owed/)
  assert.match(inside.join('\n'), /not drawn, none owed/)
  assert.doesNotMatch(inside.join('\n'), /reviewed/)
})

test('a row\'s definition of done is written at its opening: the goal it serves and what is true when it is finished', async () => {
  mkdirSync(join(dir, 'p'), { recursive: true })
  writeFileSync(join(dir, 'p', 'goals.md'), '# Goals\nspec: none\nrepo: .\naim: ship\n\n| id | status | goal (verbatim from the spec) | plan | evidence or ruling |\n|---|---|---|---|---|\n| G1 | open | the export works | p1 |  |\n| G2 | open | the import works | p2 |  |\n')
  const r = rec()
  // Given both, the row carries them and nothing is said.
  assert.equal(await cli(['open', r, '--class', 'feature', '--tier', 'light', '--goal', 'G1', '--done', ' the export  downloads a file\nof 3 rows ']), '0|1\n|')
  assert.deepEqual([rows()[0]?.['goal'], rows()[0]?.['done']], ['G1', 'the export downloads a file of 3 rows'])
  // No row opens without its end sentence; one with no goal opens, counted outside the goals and told so.
  assert.equal(await typed(['open', r, '--class', 'feature', '--tier', 'light', '--goal', 'G2']),
    '1||ERROR: open: --done is required: one sentence of what is true when the row is finished, --done "<…>"\n')
  assert.equal(rows().length, 1)
  assert.equal(await cli(['open', r, '--class', 'feature', '--tier', 'light', '--done', 'the import reads a file']),
    `0|2\n|WARNING: row 2 names no goal of goals.md (it counts outside the goals): dispatch-record.sh finish ${r} 2 --goal <G> (or open with it)\n`)
  assert.deepEqual([rows()[1]?.['goal'], rows()[1]?.['done']], [undefined, 'the import reads a file'])
  assert.equal(await cli(['open', r, '--class', 'feature', '--tier', 'light', '--goal', 'G2', '--done', 'third']), '0|3\n|')
  // A goal the file does not list is refused, and opens no row.
  assert.match(await cli(['open', r, '--class', 'feature', '--tier', 'light', '--goal', 'G9']), /^1\|\|ERROR: open: G9 is no goal of .*goals\.md \(G1, G2\)/)
  assert.equal(rows().length, 3)
  // finish gives or changes them on an open row.
  assert.match(await cli(['finish', r, '2']), /^1\|\|ERROR: finish: give --goal <G>\|none, --done/)
  assert.match(await cli(['finish', r, '2', '--goal', 'G9']), /^1\|\|ERROR: finish: G9 is no goal of /)
  assert.match(await cli(['finish', r, '2', '--done', '  ']), /^1\|\|ERROR: finish: --done takes what is true/)
  assert.equal(await cli(['finish', r, '2', '--goal', 'G2', '--done', 'the import reads the file']), '0||')
  assert.deepEqual([rows()[1]?.['goal'], rows()[1]?.['done']], ['G2', 'the import reads the file'])
  assert.equal(await cli(['finish', r, '2', '--goal', 'none']), '0||')
  assert.deepEqual([rows()[1]?.['goal'], rows()[1]?.['done']], [undefined, 'the import reads the file'])
  // close says the criterion again beside the verdict; a closed row takes none.
  assert.equal(await cli(['close', r, '2', '--verdict', 'pass']), '0|row 2 was to be finished when: the import reads the file\n|')
  assert.match(await cli(['finish', r, '2', '--done', 'x']), /^1\|\|ERROR: finish: row 2 is not open/)
  // A finding takes its sentence too: what would be true once it is fixed.
  assert.match(await typed(['open', r, '--class', 'defect', '--tier', 'light']), /^1\|\|ERROR: open: --done is required/)
})

test('a defect nobody saw happen is opened as a finding, which calls no worker; seen makes it a defect', async () => {
  await withGoals()
  const r = rec()
  const opened = await cli(['open', r, '--class', 'defect', '--tier', 'light', '--label', 'READ: a path that would lose a file'])
  assert.match(opened, /^0\|1\n\|WARNING: row 1 is a finding, not a defect: nothing says it was seen to happen/)
  assert.match(opened, /dispatch-record\.sh seen .* 1 "/)
  assert.equal(rows()[0]?.['class'], 'finding')
  assert.equal(rows()[0]?.['seen'], undefined)
  // Opened with what was seen, it is a defect at once.
  assert.equal(await cli(['open', r, '--class', 'fix', '--tier', 'light', '--seen', 'preprod 2026-12-25 14:02Z, the file gone']), '0|2\n|')
  assert.deepEqual([rows()[1]?.['class'], rows()[1]?.['seen']], ['fix', 'preprod 2026-12-25 14:02Z, the file gone'])
  // Any other class is what it says, seen or not.
  await cli(['open', r, '--class', 'feature', '--tier', 'light'])
  assert.equal(rows()[2]?.['class'], 'feature')
  // The operator's ruling, or the sight of it, makes the finding a defect; an empty word is refused.
  assert.match(await cli(['seen', r, '1']), /^1\|\|ERROR: seen: give what was seen/)
  assert.equal(await cli(['seen', r, '1', 'operator, 2026-12-25: « corrige-le »']), '0||')
  assert.deepEqual([rows()[0]?.['class'], rows()[0]?.['seen']], ['defect', 'operator, 2026-12-25: « corrige-le »'])
  await cli(['close', r, '1', '--verdict', 'pass', '--from', 'none'])
  assert.match(await cli(['seen', r, '1', 'again']), /^1\|\|ERROR: seen: row 1 is not open/)
})

test('the open rows read by another session name the requests kept in the list of the record\'s owner', async () => {
  await withGoals()
  await cli(['open', rec(), '--class', 'defect', '--tier', 'light'])
  writeFileSync(`${rec()}.owner`, 'Orch: movies\n')
  const list = todoPath(stateRoot(deps().env), 'Orch: movies')
  mkdirSync(dirname(list), { recursive: true })
  const item = (id: number, state: string): string => JSON.stringify({ v: 1, id, opened: '2026-12-01T00:00:00Z', label: 'l', state, verdict: '', words: 'w', said_at: '2026-12-01', from: 'Orch: movies' })
  writeFileSync(list, `${item(1, 'closed')}\n${item(2, 'open')}\n`)
  assert.match(await cli(['summary', rec(), '--open']), /WARNING: 1 open request\(s\) of the operator are in the list of Orch: movies: .*`todo` take with from "Orch: movies"\n$/)
  assert.doesNotMatch(await cli(['summary', rec()]), /open request/)
})
