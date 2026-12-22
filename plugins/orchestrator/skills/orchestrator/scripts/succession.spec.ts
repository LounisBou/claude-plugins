import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { main as recordMain, openLine } from './dispatch-record.ts'
import { flightPath, holdPath, parseHold } from '../../../hooks/succession-hold.ts'
import type { Sent } from './lib/operator-words.ts'
import { agentLine, answerMeaning, briefOf, closeVerb, filePrs, HOME_STEP, STAY_TURN, movesHome, deckOpen, fallOf, carryTodos, fill, homePanes, homeAgentsOf, liveAgents, main, notInstalled, objectiveOf, oneLine, openRows, ownersOf, parseArgs, parseList, projectOf, projectSheet, readyNote, roundOpen, roundSettled, rowLines, rowOfBrief, takeOwnership, TEMPLATE, todoStray, toApply, withHomeAgents, type Artifacts, type HomePane, type ListedRow, type LiveAgent } from './succession.ts'

let dir = ''
test.beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'succession-')) })
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

const NAME = 'Orch: belt'
const SESSION = 's-orch'
const NOW = new Date('2026-11-15T10:00:00Z')

/** A pull request ledger line of the dispatch record: the pull request, with the agent on it. */
const ledger = (repo: string, pr: number, agent: string): string =>
  JSON.stringify({ v: 1, ledger: 'pr', repo, pr, status: 'working', agent, since: '2026-11-14T09:00:00Z', updated: '2026-11-14T09:00:00Z' })

const todo = (id: number, rows: number[] | undefined, state = 'open'): string =>
  JSON.stringify({ v: 1, id, opened: '2026-11-14T09:00:00Z', label: `item ${id}`, state, verdict: '', words: `words ${id}`, said_at: '2026-11-14T09:00:00Z', from: NAME, ...(rows ? { rows } : {}) })

/** A deck session, and a deck of orchestrators, whole as core's parser reads them. */
const session = (name: string, repo: string | null = null) => ({
  key: name, name, tty: null, tmux: null, repo, context: { percent: 1, tokens: 1, window: 1, past_gate: false }, waiting: null, updated_at: '2026-11-14T09:00:00.000Z', usage: null,
})
const orchestrator = (name: string, repo: string | null, prs: string[] = [], agents: string[] = [], machine: string | null = null) =>
  ({ ...session(name, repo), machine, prs, agents: agents.map(agent => session(agent)) })
function deckOf(orchestrators: object[]): object {
  const period = { from: '2026-11-13T23:00:00.000Z', tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, cost_usd: 0 }
  return {
    version: 3, generated_at: '2026-11-14T09:00:00.000Z', machine: 'mbp', coordinator: null, orchestrators, unattached_agents: [], sleeping: [],
    round: { open: 0, urgent: 0, oldest_since: null }, usage_totals: { day: period, week: period, at: '2026-11-14T09:00:00.000Z' },
    usage_basis: { currency: 'USD', prices: 'api-list-equivalent', timezone: 'Europe/Paris' },
  }
}

/** A machine whose state holds open what an orchestration in flight holds, and no succession brief anywhere. */
function world(over: { rows?: string; deck?: object; round?: object[]; todo?: string; goals?: string | null; prs?: Record<string, string>; windows?: Record<string, number>; listed?: ListedRow[]; homes?: HomePane[]; movesHome?: boolean; words?: Sent; readyHead?: (repo: string, pr: number) => string | undefined } = {}) {
  const journaled: unknown[] = []
  const state = join(dir, 'state')
  const briefs = join(dir, 'briefs', 'belt')
  mkdirSync(join(state, 'round'), { recursive: true })
  mkdirSync(join(state, 'todo'), { recursive: true })
  mkdirSync(briefs, { recursive: true })
  const record = join(briefs, 'dispatch-record.jsonl')
  writeFileSync(record, over.rows ?? [
    JSON.stringify({ id: 1, label: 'SCHEMA: tables', state: 'closed' }),
    JSON.stringify({ id: 2, label: 'API: routes', state: 'open', agent: 'Agent: api' }),
    JSON.stringify({ id: 3, label: 'UI: pages', state: 'open', deferred: 'ruling 4' }),
    JSON.stringify({ id: 4, label: 'DOCS: guide', state: 'open', blocker: 'row 1 closed', note: 'start from the old guide' }),
    JSON.stringify({ id: 5, label: 'PERF: cache', state: 'open', blocker: 'PR acme/app#12 merged' }),
    JSON.stringify({ id: 6, label: 'LINT: rules', state: 'open', blocker: 'row 2 closed' }),
    ledger('acme/app', 12, 'Agent: pr'),
  ].join('\n') + '\n')
  writeFileSync(`${record}.owner`, `${NAME}\n`)
  rmSync(join(briefs, 'goals.md'), { force: true })
  if (over.goals !== null) writeFileSync(join(briefs, 'goals.md'), over.goals ?? '# Goals\nspec: /specs/belt.md\nrepo: /w\naim: a belt that holds\n\n| id | status | goal | plan | evidence |\n|---|---|---|---|---|\n| G1 | met | tables | phase 1 | pr:acme/app#11 |\n| G2 | open | routes | phase 2 | |\n')
  writeFileSync(join(state, 'deck.json'), JSON.stringify(over.deck ?? deckOf([
    orchestrator(NAME, null, ['acme/other#99'], ['Agent: api']),
    orchestrator('Orch: other', null, ['acme/site#7'], ['Agent: site']),
  ])))
  for (const entry of over.round ?? [
    { id: 'q-2', session: SESSION, from: NAME, kind: 'operator', status: 'open', question: '**Question 1 of 1**\nWhich schema?' },
    { id: 'q-1', session: SESSION, from: NAME, kind: 'operator', status: 'answered', question: 'Done?', answer: { text: 'yes', by: 'tab' } },
    { id: 'q-3', session: 'other', from: 'Orch: other', kind: 'operator', status: 'open', question: 'Not ours' },
  ]) writeFileSync(join(state, 'round', `${(entry as { id: string }).id}.json`), JSON.stringify(entry))
  writeFileSync(join(state, 'todo', `${NAME}.jsonl`), over.todo ?? [todo(1, [2, 4]), todo(2, [1]), todo(3, [9]), todo(4, [1], 'closed'), todo(5, undefined)].join('\n') + '\n')
  const env = { ORCHESTRATOR_STATE_DIR: state, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'config') }
  const out: string[] = []
  const err: string[] = []
  const io = { out: (t: string) => { out.push(t) }, err: (t: string) => { err.push(t) } }
  const prs = over.prs ?? { 'acme/app#12': 'MERGED' }
  const call = (command: string, ...argv: string[]) => main([command, record, ...argv], env, io, { cwd: dir, now: () => NOW, prState: (repo, pr) => prs[`${repo}#${pr}`], paneWindow: tty => over.windows?.[tty], list: () => over.listed, homes: () => over.homes ?? [], words: () => over.words ?? [], ...(over.readyHead === undefined ? {} : { readyHead: over.readyHead }), journal: event => { journaled.push(event) }, movesHome: over.movesHome ?? false })
  const run = (...argv: string[]) => call('takeover', ...argv)
  return { state, briefs, record, out, err, run, inPlace: () => call('state'), journaled, text: () => out.join('') }
}

test('takeover prints the fixed instructions filled from the state, and writes no brief', () => {
  const w = world()
  assert.equal(w.run('--tty', '/dev/ttys009'), 0)
  const text = w.text()
  assert.ok(text.startsWith('# Orchestrator succession brief — belt\n\n## His words, first\n'))
  assert.ok(text.includes('\n\nHe sent it no message.\n\n# Instructions\n'))
  assert.ok(text.includes('You are the SUCCESSOR ORCHESTRATOR of `Orch: belt`.'))
  assert.ok(text.includes(`State directory: \`${w.state}\``))
  assert.match(text, /iterm-agents\/scripts\/iterm-agent\.sh close --tty \/dev\/ttys009 --expect-title "Orch: belt"/)
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(text), 'every placeholder filled')
  // Nothing about it is written beside the record: the brief is the output, never a file.
  assert.deepEqual(['succession-brief.md', 'state.md'].filter(f => existsSync(join(w.briefs, f))), [])
})

test('state prints the live state alone for a session compacted in place: no predecessor, no step, no owner passed', () => {
  const w = world()
  assert.equal(w.inPlace(), 0)
  const text = w.text()
  assert.ok(text.startsWith('# State of belt, read after a compaction in place\n\n'))
  assert.ok(text.includes('no predecessor, nothing to confirm, close or announce'))
  assert.ok(text.includes('\n## Live state'))
  assert.ok(text.includes(`State directory: \`${w.state}\``))
  for (const absent of ['SUCCESSOR ORCHESTRATOR', 'takeover confirmed', 'His words', '--expect-title', '# Expected result', '## PoC']) assert.ok(!text.includes(absent), absent)
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(text), 'every placeholder filled')
  // The same rows as a takeover reads.
  const taken = world()
  assert.equal(taken.run(), 0)
  const rows = (of: string): string | undefined => of.split('\n').find(line => line.startsWith('- Rows open'))
  assert.equal(rows(text), rows(taken.text()))
  assert.ok(!w.err.join('').includes('passed from'))
  assert.match((parseArgs(['state', 'r.jsonl', '--tty', '/dev/ttys1'], '/w') as { error: string }).error, /--tty is the takeover's/)
  assert.deepEqual(parseArgs(['state', 'r.jsonl'], '/w'), { record: '/w/r.jsonl', tty: 'none', name: '', session: '', worktree: '/w', inPlace: true })
})

test('a takeover prints first what the operator sent the predecessor, word for word, and what he sent the one before it', () => {
  const first = world({ words: [{ at: '2026-11-15T08:00:00Z', text: 'no succession before the end of our tests' }] })
  assert.equal(first.run('--tty', '/dev/ttys009'), 0)
  assert.ok(first.text().indexOf('] no succession before the end of our tests\n') < first.text().indexOf('# Instructions'))
  // The next successor's predecessor heard something else: both reach it, the older one from the state.
  const second = world({ words: [{ at: '2026-11-15T09:30:00Z', text: 'go on' }] })
  assert.equal(second.run('--tty', '/dev/ttys010'), 0)
  assert.match(second.text(), /\] no succession before the end of our tests\n\[[^\]]+\] go on\n\n# Instructions/)
  // A session woken with no predecessor reads the state alone.
  const woken = world()
  assert.equal(woken.run(), 0)
  assert.match(woken.text(), /\] no succession before the end of our tests\n\[[^\]]+\] go on\n/)
})

test('a takeover from the state alone: a state file, an earlier succession brief or a handover note left anywhere around the record changes nothing of the print', () => {
  const w = world()
  assert.equal(w.run(), 0)
  const alone = w.text()
  // What the state holds is all of it: the open rows, their owners, the pull requests, the agents, the open question.
  for (const part of ['open=2 label=API: routes', 'routes (2): api; ', 'acme/app#12 en cours (worker Agent: pr)', 'Agent: api', '[q-2] **Question 1 of 1**\nWhich schema?'])
    assert.ok(alone.includes(part), `the print holds ${part}`)
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(alone), 'every placeholder filled')
  // What a handover would leave, in the shape of what it would be read for, saying what the state does not. The
  // record, the goals and the owner file are the state itself and stay as they are.
  const lie = '- Rows open (id, label, what remains): open=99 label=GHOST\n- Row owners: 99 ghost\n- Workers running (name and reference, brief path): Agent: ghost\n'
  const note = `## Live state\n\n${lie}\n{"id":99,"label":"GHOST","state":"open"}\n[q-99] **Question 1 of 1**\nIs this read?\n`
  const names = ['state.md', 'state-archive.md', 'succession-brief.md', 'succession-brief.prev.md', 'handover.md', 'HANDOVER.md', 'notes.md', 'dispatch-record.jsonl.handover', 'dispatch-record.jsonl.state']
  for (const dirOf of [w.briefs, w.state, join(w.state, 'round'), join(w.state, 'todo'), dir])
    for (const f of names) writeFileSync(join(dirOf, f), note)
  w.out.length = 0
  assert.equal(w.run(), 0)
  assert.equal(w.text(), alone)
  assert.ok(!/GHOST|ghost|open=99|Is this read/.test(w.text()))
})

test('an orchestrator closed with no handover is taken up from the state alone: no brief, no note, and the print carries all the successor needs', () => {
  // The fixture is the state an orchestrator leaves when its tab is closed mid-work: the record, its
  // owner, goals, the deck, the round and the to-do list; no succession brief, no handover note anywhere.
  const w = world()
  assert.deepEqual(['succession-brief.md', 'handover.md', 'notes.md', 'state.md'].filter(f => existsSync(join(w.briefs, f)) || existsSync(join(w.state, f))), [])
  assert.equal(w.run('--tty', '/dev/ttys009'), 0)
  const text = w.text()
  const needs: Record<string, string> = {
    'whom it succeeds': 'SUCCESSOR ORCHESTRATOR of `Orch: belt`',
    'the predecessor\'s close': 'close --tty /dev/ttys009 --expect-title "Orch: belt"',
    'the open rows': 'open=4 label=DOCS: guide blocker=row 1 closed note=start from the old guide',
    'who owns each row': '- Row owners: routes (2): api; guide (4): READY NOT STARTED; cache (5): READY NOT STARTED\n',
    'the pull requests': 'acme/app#12 en cours (worker Agent: pr)',
    'the live agents': '- Workers running (name and reference, brief path): Agent: api',
    'the open question, verbatim': '[q-2] **Question 1 of 1**\nWhich schema?',
    'the stray to-do items': 'to-do 2 → row 1 closed; to-do 3 → row 9 missing',
    'the project sheet': 'objective a belt that holds; spec /specs/belt.md; goals met=1/2 open: routes (G2, plan: phase 2)',
    'the state directory': `State directory: \`${w.state}\``,
    'the first dispatch': 'every open row with no worker that the phase rules allow',
  }
  for (const [need, part] of Object.entries(needs)) assert.ok(text.includes(part), `the print carries ${need}: ${part}`)
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(text), 'every placeholder filled')
  // The successor reads no reference to take over, and re-reads nothing the print already read live.
  assert.ok(!/references\/succession-successor\.md|pr-status|rev-parse/.test(text))
})

test('the close printed is the one command that fits the predecessor\'s place: takeover for window 0 of a home session, close for a tab', () => {
  const home = world({ windows: { '/dev/ttys009': 0 } })
  assert.equal(home.run('--tty', '/dev/ttys009'), 0)
  assert.match(home.text(), /iterm-agent\.sh takeover --tty \/dev\/ttys009 --expect-title "Orch: belt"/)
  assert.ok(!/ close --tty/.test(home.text()))
  const other = world({ windows: { '/dev/ttys009': 2 } })
  assert.equal(other.run('--tty', '/dev/ttys009'), 0)
  assert.match(other.text(), /iterm-agent\.sh close --tty \/dev\/ttys009/)
  assert.ok(!/ takeover --tty/.test(other.text()))
  assert.equal(closeVerb('none', () => 0).verb, 'close')
})

test('a takeover in a plain tab ends on the move into the home session; one in a home session dispatches in the same turn, nothing else waking it', () => {
  const plain = world({ movesHome: true })
  assert.equal(plain.run('--tty', '/dev/ttys009'), 0)
  assert.ok(plain.text().includes(`END THE TURN.${HOME_STEP}\n`))
  assert.match(plain.text(), /Its end turns this tab into your home session/)
  const home = world({ windows: { '/dev/ttys009': 0 }, movesHome: false })
  assert.equal(home.run('--tty', '/dev/ttys009'), 0)
  assert.ok(home.text().includes(`${STAY_TURN}\n4. Dispatch every open row`))
  assert.ok(plain.text().includes('\n4. Your next turn dispatches every open row'))
  assert.ok(plain.text().includes('the announcement; the turn ended.'))
  assert.ok(home.text().includes('the announcement; the open rows dispatched, or the wait declared.'))
  for (const print of [plain.text(), home.text()]) assert.ok(!/\{\{[A-Z_]+\}\}/.test(print))
  assert.ok(!home.text().includes('home session, as the orchestrator start command does'))
  // Read from where the session runs: a tmux pane, or any system but macOS, never moves.
  assert.equal(movesHome({ TMUX: '/tmp/tmux-501/orch-x,1,0' }, 'darwin'), false)
  assert.equal(movesHome({}, 'linux'), false)
  assert.equal(movesHome({ ORCHESTRATOR_TMUX: '/nonexistent/tmux' }, 'darwin'), false)
  assert.equal(movesHome({ ORCHESTRATOR_TMUX: 'true' }, 'darwin'), true)
})

test('two takeovers on one state print the same text', () => {
  const w = world()
  assert.equal(w.run('--tty', '/dev/ttys009'), 0)
  const first = w.text()
  w.out.length = 0
  assert.equal(w.run('--tty', '/dev/ttys009'), 0)
  assert.equal(w.text(), first)
})

test('the Live state: the open rows at level 1, their owners by agent, ruling or blocker, the ledger, the agents, the questions', () => {
  const w = world()
  assert.equal(w.run(), 0)
  const text = w.text()
  assert.match(text, /- Rows open \(id, label, what remains\): open=2 label=API: routes agent=Agent: api; open=4 label=DOCS: guide blocker=row 1 closed note=start from the old guide; open=5 label=PERF: cache blocker=PR acme\/app#12 merged; 2 more wait on a blocker that stands or on his ruling, not listed: `\S+dispatch-record\.sh summary \S+ --open`\n/)
  // A row that waits is counted, never listed: neither the deferred one nor the one whose blocker stands.
  assert.ok(!text.includes('UI: pages') && !text.includes('LINT: rules'))
  assert.match(text, /- Row owners: routes \(2\): api; guide \(4\): READY NOT STARTED; cache \(5\): READY NOT STARTED\n/)
  assert.match(text, /- Pull requests open \(number, head, where each stands\): acme\/app#12 en cours \(worker Agent: pr\)\n/)
  assert.match(text, /- Workers running \(name and reference, brief path\): Agent: api\n/)
  assert.ok(text.includes('[q-2] **Question 1 of 1**\nWhich schema?'))
  assert.ok(!text.includes('q-1') && !text.includes('q-3') && !text.includes('acme/site#7') && !text.includes('Agent: site'))
  assert.match(w.err.join(''), /^takeover: chars=[0-9]+ rows=5 waiting=2 ready=2 prs=1 agents=1 questions=1 todo_stray=2 pruned=round:0\n$/)
})

test('takeover archives the round\'s entries settled over a day ago, and counts them in its pruned field', () => {
  const old = '2026-11-01T10:00:00Z'
  const settled = { from: NAME, session: SESSION, kind: 'operator', since: old, question: 'Q?' }
  const w = world({ round: [
    { id: 'q-open', ...settled, status: 'open', answer: null },
    { id: 'q-answered', ...settled, status: 'answered', answer: { text: 'A', by: 'pane', at: old } },
    { id: 'q-withdrawn', ...settled, status: 'withdrawn', answer: { text: 'moot', by: 'sender', at: old } },
  ] })
  assert.equal(w.run(), 0)
  assert.match(w.err.join(''), / pruned=round:2\n$/)
  assert.ok(existsSync(join(w.state, 'round', 'archive', 'q-answered.json')))
  assert.ok(existsSync(join(w.state, 'round', 'archive', 'withdrawn', 'q-withdrawn.json')))
  assert.ok(existsSync(join(w.state, 'round', 'q-open.json')))
})

test('the owner file read in the house shape: a name with its reference still finds its open questions', () => {
  const w = world()
  writeFileSync(`${w.record}.owner`, `${NAME} [a1b2c3]\n`)
  assert.equal(w.run('--tty', '/dev/ttys009'), 0)
  assert.ok(w.text().includes('[q-2] **Question 1 of 1**\nWhich schema?'))
  assert.ok(w.text().includes('--expect-title "Orch: belt"'))
})

test('the project sheet lists the open goals only: a goal ruled out or deferred is neither open nor met', () => {
  const w = world({ goals: '# Goals\nspec: /s.md\naim: x\n\n| id | status | goal | plan | evidence |\n|---|---|---|---|---|\n| G1 | met | a | p1 | |\n| G2 | ruled-out | b | p2 | |\n| G3 | open | c | p3 | |\n' })
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- Project: objective x; spec \/s\.md; goals met=1\/3 open: c \(G3, plan: p3\)\n/)
})

test('a deferred goal shows on the Project line by its words beside open: none, so the table is read for it', () => {
  const w = world({ goals: '# Goals\nspec: /s.md\naim: x\n\n| id | status | goal | plan | evidence |\n|---|---|---|---|---|\n| G1 | met | a | p1 | |\n| G2 | deferred | b | p2 | his words |\n| G3 | deferred | c | p3 | his words |\n' })
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- Project: objective x; spec \/s\.md; goals met=1\/3 open: none — deferred: b \(G2\) ; c \(G3\)\n/)
})

test('an open to-do item pointing to a closed or missing row is flagged; one pointing to an open row, a closed item or an item with no row is not', () => {
  const w = world()
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- To-do items whose row is closed or missing: to-do 2 → row 1 closed; to-do 3 → row 9 missing\n/)
  const v = world({ todo: todo(1, [2]) + '\n' })
  assert.equal(v.run(), 0)
  assert.match(v.text(), /- To-do items whose row is closed or missing: none\n/)
})

test('the project sheet reads the objective, the spec goals.md names, the open goals with their plan', () => {
  const w = world()
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- Project: objective a belt that holds; spec \/specs\/belt\.md; goals met=1\/2 open: routes \(G2, plan: phase 2\)\n/)
  const v = world({ goals: null })
  assert.equal(v.run(), 0)
  assert.match(v.text(), /- Project: no goals\.md beside the record\n/)
  assert.equal(projectSheet('# Goals\nspec: none\naim:\n', '3 merged PRs not installed, oldest 2 h'), 'objective none; spec none; goals met=0/0 open: none; installed: 3 merged PRs not installed, oldest 2 h')
  assert.equal(projectSheet('# Goals\naim: x\n', ''), 'goals unread: goals.md: no spec: line')
  assert.equal(projectSheet('spec: none\n| G1 | open | a \\| b | | |\n', ''), 'objective none; spec none; goals met=0/1 open: a | b (G1, no phase)')
})

test('the name is the record\'s owner unless given; a record without one, or none at all, is refused', () => {
  const w = world()
  rmSync(`${w.record}.owner`)
  assert.equal(w.run(), 2)
  assert.match(w.err.at(-1) ?? '', /names no orchestration: pass --name/)
  assert.equal(w.run('--name', NAME), 0)
  assert.equal(main(['takeover', join(dir, 'none.jsonl')], {}, { out: () => {}, err: t => { w.err.push(t) } }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW }), 2)
  assert.match(w.err.at(-1) ?? '', /no dispatch record at/)
})

// `--mode` is what an older successor or wake line still passes: accepted and ignored for one release.
test('a takeover whose line still passes --mode, build or investigate, is not refused, and prints what one without it prints', () => {
  const w = world()
  assert.equal(w.run(), 0)
  const bare = w.text()
  assert.ok(!/^Mode:/m.test(bare), 'no mode line')
  for (const mode of ['build', 'investigate']) {
    w.out.length = 0
    assert.equal(w.run('--mode', mode), 0)
    assert.equal(w.text(), bare)
  }
})

test('the command line: takeover and a record, flags checked', () => {
  const read = { record: '/w/r.jsonl', tty: '/dev/ttys1', name: '', session: '', worktree: '/w' }
  assert.deepEqual(parseArgs(['takeover', 'r.jsonl', '--tty', '/dev/ttys1'], '/w'), read)
  assert.deepEqual(parseArgs(['takeover', 'r.jsonl', '--mode', 'investigate', '--tty', '/dev/ttys1'], '/w'), read)
  assert.match((parseArgs(['live', 'b.md'], '/w') as { error: string }).error, /^usage:/)
  assert.match((parseArgs(['takeover'], '/w') as { error: string }).error, /^usage:/)
  const fromPlugin = '/Users/x/.claude/deploys/lounisbou/' + 'a'.repeat(40) + '/plugins/orchestrator/skills/orchestrator'
  assert.match((parseArgs(['takeover', 'r.jsonl'], fromPlugin) as { error: string }).error, /from the project's directory/)
  assert.match((parseArgs(['takeover', 'r.jsonl'], '/Users/x/.claude/plugins/cache/lounisbou/orchestrator/1.0.0') as { error: string }).error, /from the project's directory/)
  assert.equal((parseArgs(['takeover', 'r.jsonl', '--worktree', '/w'], fromPlugin) as { worktree: string }).worktree, '/w')
  assert.match((parseArgs(['takeover', 'r', '--tty'], '/w') as { error: string }).error, /--tty needs a value/)
  assert.match((parseArgs(['takeover', 'r', '--next', 'x'], '/w') as { error: string }).error, /unknown argument: --next/)
})

test('a blocker is checked on its artifact: a row closed, a pull request merged, the release installed; what cannot be read says so', () => {
  const facts = (over: Partial<Artifacts> = {}): Artifacts => ({
    rows: [{ id: 1, state: 'closed' }, { id: 2, state: 'open' }], prState: () => undefined, installed: () => '', ...over,
  })
  assert.equal(fallOf('none', facts()), 'fallen')
  assert.equal(fallOf('row 1 closed', facts()), 'fallen')
  assert.equal(fallOf('row 2 closed', facts()), 'standing')
  assert.equal(fallOf('row 3 closed', facts()), 'unread')
  assert.equal(fallOf('PR acme/app#1 merged', facts({ prState: () => 'MERGED' })), 'fallen')
  assert.equal(fallOf('PR acme/app#1 merged', facts({ prState: () => 'OPEN' })), 'standing')
  assert.equal(fallOf('PR acme/app#1 merged', facts()), 'unread')
  assert.equal(fallOf('release installed', facts({ installed: () => '0 merged PRs not installed' })), 'fallen')
  assert.equal(fallOf('release installed', facts({ installed: () => '2 merged PRs not installed, oldest 3 h' })), 'standing')
  assert.equal(fallOf('release installed', facts()), 'unread')
  assert.equal(fallOf('after lunch', facts()), 'unread')
})

test('a moment blocker falls once its until time has passed, a measure stands and never falls by itself', () => {
  const MOMENT = Date.parse('2026-11-15T11:00:00Z')
  const facts = (now: number): Artifacts => ({ rows: [], prState: () => undefined, installed: () => '', now })
  assert.equal(fallOf('until 2026-11-15T11:00:00Z', facts(MOMENT - 1)), 'standing')
  assert.equal(fallOf('until 2026-11-15T11:00:00Z', facts(MOMENT)), 'fallen')
  assert.equal(fallOf('until 2026-11-15T11:00:00Z', facts(MOMENT + 86_400_000)), 'fallen')
  assert.equal(fallOf('measure dashboard p95 under 300 ms', facts(MOMENT + 86_400_000)), 'standing')
  assert.equal(fallOf('until 2026-02-30T00:00:00Z', facts(MOMENT + 86_400_000)), 'unread')
})

test('ownersOf: a row whose until has passed reads READY NOT STARTED, a row on a measure reads blocked', () => {
  const MOMENT = Date.parse('2026-11-15T11:00:00Z')
  const rows = [
    { id: '1', line: '', label: 'WAKE: at eleven', blocker: 'until 2026-11-15T11:00:00Z' },
    { id: '2', line: '', label: 'SPEED: p95', blocker: 'measure p95 under 300 ms' },
  ]
  const at = (now: number) => (blocker: string) => fallOf(blocker, { rows: [], prState: () => undefined, installed: () => '', now })
  assert.deepEqual(ownersOf({ rows, prs: [], agents: [], questions: [] }, at(MOMENT - 1)), ['at eleven (1): blocked: until 2026-11-15T11:00:00Z', 'p95 (2): blocked: measure p95 under 300 ms'])
  assert.deepEqual(ownersOf({ rows, prs: [], agents: [], questions: [] }, at(MOMENT)), ['at eleven (1): READY NOT STARTED', 'p95 (2): blocked: measure p95 under 300 ms'])
})

test('ownersOf names each open row\'s live agent as its `agent` names it, a deferred row\'s ruling, its fallen or standing blocker, and flags a row with none recorded', () => {
  const rows = [
    { id: '1', line: '', label: 'TAKEOVERLEAN: a takeover reads less', blocker: 'none', agent: 'Agent: takeoverlean' },
    { id: '2', line: '', label: 'QREDESIGN PR4: remove the old path', agent: 'Agent: qredesign-removal-2' },
    { id: '3', line: '', label: 'AUDIT: nobody works it' },
    { id: '4', line: '', label: 'LATER: parked', ruling: 'ruling 9', blocker: 'none' },
    { id: '5', line: '', label: 'AB: its label word is an agent\'s name, which owns nothing' },
    { id: '6', line: '', label: 'READY: nobody on it', blocker: 'none' },
    { id: '7', line: '', label: 'WAIT: on a pull request', blocker: 'PR acme/app#3 merged' },
    { id: '8', line: '', label: 'GONE: its forge is unreachable', blocker: 'PR acme/app#4 merged' },
  ]
  const agents = ['Agent: takeoverlean', 'Agent: qredesign-removal-2', 'Agent: ab']
  const fall = (blocker: string) => (blocker === 'none' ? 'fallen' : blocker.includes('#3') ? 'standing' : 'unread') as 'fallen' | 'standing' | 'unread'
  assert.deepEqual(ownersOf({ rows, prs: [], agents, questions: [] }, fall), [
    'a takeover reads less (1): takeoverlean', 'remove the old path (2): qredesign-removal-2', 'nobody works it (3): NO OWNER', 'parked (4): ruling', 'its label word is an agent\'s name, which owns nothing (5): NO OWNER', 'nobody on it (6): READY NOT STARTED', 'on a pull request (7): blocked: PR acme/app#3 merged', 'its forge is unreachable (8): blocker unread: PR acme/app#4 merged',
  ])
  assert.deepEqual(ownersOf({ rows: [rows[5] ?? { id: '', line: '' }], prs: [], agents: [], questions: [] }), ['nobody on it (6): blocker unread: none'])
})

test('a takeover counts the rows whose date has not come and lists none of them; a row\'s owner carries the reason of its date', () => {
  const rows = [
    { id: 1, label: 'DOMAIN: cutover', state: 'open', blocker: 'until 2026-11-16T08:00:00Z', why: 'the change window' },
    { id: 2, label: 'OLD: recorded before', state: 'open', blocker: 'until 2026-11-16T08:00:00Z' },
  ]
  const w = world({ rows: rows.map(row => JSON.stringify(row)).join('\n') + '\n' })
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- Rows open \(id, label, what remains\): none; 2 more wait on a blocker that stands or on his ruling, not listed: /)
  assert.match(w.text(), /- Row owners: none\n/)
  assert.ok(!w.text().includes('cutover'))
  assert.deepEqual(ownersOf({ rows: openRows(rows), prs: [], agents: [], questions: [] }, () => 'standing'), [
    'cutover (1): blocked: until 2026-11-16T08:00:00Z — the change window', 'recorded before (2): blocked: until 2026-11-16T08:00:00Z — no reason written',
  ])
})

test('ownersOf reads a deferred row as ruling until its until date, then DEFERRED DUE, which goes back to the operator; a deferred row with no date stays ruling', () => {
  const DATE = Date.parse('2026-11-28T08:00:00Z')
  const rows = [
    { id: '1', line: '', label: 'ONE: 1.0', ruling: 'later', blocker: 'until 2026-11-28T08:00:00Z' },
    { id: '2', line: '', label: 'TWO: old deferral', ruling: 'later' },
    { id: '3', line: '', label: 'THREE: old deferral', ruling: 'later', blocker: 'none' },
  ]
  const at = (now: number) => ownersOf({ rows, prs: [], agents: [], questions: [] }, blocker => fallOf(blocker, { rows: [], prState: () => undefined, installed: () => '', now }))
  assert.deepEqual(at(DATE - 1), ['1.0 (1): ruling', 'old deferral (2): ruling', 'old deferral (3): ruling'])
  assert.deepEqual(at(DATE), ['1.0 (1): DEFERRED DUE, ask the operator: relaunch or drop', 'old deferral (2): ruling', 'old deferral (3): ruling'])
})

test('ownersOf reads the agent a row was dispatched to from its `agent` field: a live agent holds its row whatever its label, a shared label word gives no row to another agent', () => {
  // The takeover of 2026-11-15: two rows worked by live agents read READY NOT STARTED, and a third went to the wrong agent.
  const rows = [
    { id: '35', line: '', label: 'geo-git-flow: bloc d\'état après chaque étape', blocker: 'row 49 closed', agent: 'Agent: ggf P17 status block', note: 'branch feat/step-status-block' },
    { id: '51', line: '', label: 'P10 staging mobile builds (Android preview)', blocker: 'row 49 closed', agent: 'Agent: ggf P10 Android preview' },
    { id: '57', line: '', label: 'ggf: systemdRestarts switched to per-unit restarts', blocker: 'row 56 closed' },
    { id: '58', line: '', label: 'ggf: P1 cleanup', blocker: 'none', agent: 'Agent: ggf P1', note: 'stood down' },
  ]
  const agents = ['Agent: ggf P17 status block', 'Agent: ggf P10 Android preview', 'Agent: ggf P1x']
  const fallen = () => 'fallen' as const
  assert.deepEqual(ownersOf({ rows, prs: [], agents, questions: [] }, fallen), [
    'bloc d\'état après chaque étape (35): ggf P17 status block', 'P10 staging mobile builds (51): ggf P10 Android preview', 'systemdRestarts switched to per-unit restarts (57): READY NOT STARTED', 'P1 cleanup (58): DISPATCHED, NO LIVE WORKER',
  ])
  // A name is matched whole: « ggf P1 » on a row is not « ggf P17 status block », nor the reverse.
  assert.deepEqual(ownersOf({ rows: [rows[3] ?? { id: '', line: '' }], prs: [], agents: ['Agent: ggf P17 status block'], questions: [] }, fallen), ['P1 cleanup (58): DISPATCHED, NO LIVE WORKER'])
  assert.deepEqual(ownersOf({ rows: [rows[0] ?? { id: '', line: '' }], prs: [], agents: ['Agent: ggf P1'], questions: [] }, fallen), ['bloc d\'état après chaque étape (35): DISPATCHED, NO LIVE WORKER'])
})

test('todoStray reads the open items only, each row they name once against the record', () => {
  const rows = [{ id: 1, state: 'closed' }, { id: 2, state: 'open' }]
  assert.deepEqual(todoStray([todo(1, [1, 2, 3]), todo(2, [1], 'closed'), 'torn line'].join('\n'), rows), ['to-do 1 → row 1 closed', 'to-do 1 → row 3 missing'])
  assert.deepEqual(todoStray('', rows), [])
})

test('the deck and the round are read as data: a remote orchestrator, a malformed file, none', () => {
  assert.deepEqual(deckOpen(undefined, NAME), { prs: [], agents: [] })
  assert.deepEqual(deckOpen('not json', NAME), { prs: [], agents: [] })
  assert.deepEqual(deckOpen(JSON.stringify(deckOf([orchestrator(NAME, null, ['a#1'], [], 'mini')])), NAME), { prs: [], agents: [] })
  assert.deepEqual(deckOpen(JSON.stringify(deckOf([orchestrator(NAME, 'acme/app', ['a#1'], ['Agent: api'])])), NAME), { prs: ['a#1'], agents: [{ name: 'Agent: api', tty: null }], repo: 'acme/app' })
  assert.deepEqual(deckOpen(JSON.stringify({ ...deckOf([orchestrator(NAME, null)]), version: 2 }), NAME), { prs: [], agents: [] })
  assert.deepEqual(roundOpen([undefined, { id: 'a', from: NAME, kind: 'operator', status: 'open' }], NAME, SESSION), [{ id: 'a', text: '' }])
})

/** A deck orchestrator on a tty. */
const seated = (name: string, tty: string, agents: string[]) => ({ ...orchestrator(name, null, [], agents), tty })
/** A row of the launcher's `list`. */
const row = (tty: string, name: string, self = false): ListedRow => ({ tty, name, self })

test('the takeover says of each running agent whose pull request is Ready that it is done and the module closes it', () => {
  const ready = (repo: string, pr: number): string | undefined => (['acme/app#12', 'acme/app#31', 'acme/app#40'].includes(`${repo}#${pr}`) ? 'a'.repeat(40) : undefined)
  const rows = [
    ledger('acme/app', 12, 'Agent: done'), ledger('acme/app', 20, 'Agent: fixing'),
    ledger('acme/app', 31, 'Agent: both'), ledger('acme/lib', 5, 'Agent: both'), ledger('acme/app', 40, 'Agent: gone'),
    // Merged: the line is no longer open and holds nobody.
    ledger('acme/app', 41, 'Agent: gone'),
  ].join('\n') + '\n'
  const w = world({
    rows, prs: { 'acme/app#41': 'MERGED' }, readyHead: ready,
    listed: [row('/dev/ttys005', NAME), row('/dev/ttys004', 'Agent: done'), row('/dev/ttys006', 'Agent: fixing'), row('/dev/ttys007', 'Agent: both'), row('/dev/ttys008', 'Agent: gone')],
    deck: deckOf([seated(NAME, '/dev/ttys005', ['Agent: done', 'Agent: fixing', 'Agent: both', 'Agent: gone'])]),
  })
  assert.equal(w.run('--tty', '/dev/ttys005'), 0)
  const agents = /- Workers running \(name and reference, brief path\): (.*)\n/.exec(w.text())?.[1] ?? ''
  assert.equal(agents, [
    'Agent: done (ttys004) — Ready (acme/app#12): the module closes it once done',
    'Agent: fixing (ttys006)',
    'Agent: both (ttys007) — Ready acme/app#31, still holds acme/lib#5: tell it',
    'Agent: gone (ttys008) — Ready (acme/app#40): the module closes it once done',
  ].join('; '))
})

test('the takeover reads Ready in the machine\'s pull request file by itself: two Ready pull requests of one agent, a name matched whatever its case, and no word for a wait, another label or a repository unread', () => {
  const waiting = JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr: 34, status: 'waiting', on: 'the operator', since: '2026-11-14T09:00:00Z', updated: '2026-11-14T09:00:00Z' })
  const rows = [ledger('acme/app', 31, 'Agent: duo'), ledger('acme/app', 32, 'Agent: duo'), ledger('acme/app', 33, 'Agent: held'), waiting, ledger('acme/lib', 7, 'Agent: far')].join('\n') + '\n'
  const w = world({
    rows, prs: {},
    listed: [row('/dev/ttys005', NAME), row('/dev/ttys004', 'Agent: Duo'), row('/dev/ttys006', 'Agent: held'), row('/dev/ttys007', 'Agent: far')],
    deck: deckOf([seated(NAME, '/dev/ttys005', ['Agent: Duo', 'Agent: held', 'Agent: far'])]),
  })
  const at = (n: number, label: string) => ({ repo: 'acme/app', pr: n, state: 'OPEN', draft: false, head: `b${n}`, sha: `${n}`.repeat(7), author: null, createdAt: null, labels: [label], mergeable: null, fork: null })
  writeFileSync(join(w.state, 'prs.json'), JSON.stringify({ v: 1, at: NOW.toISOString(), tried: NOW.toISOString(), viewer: 'me', repos: ['acme/app'], unread: ['acme/lib'], prs: [at(31, 'Ready'), at(32, 'Ready'), at(33, 'Not Ready'), at(34, 'Ready')] }))
  assert.equal(w.run('--tty', '/dev/ttys005'), 0)
  const agents = /- Workers running \(name and reference, brief path\): (.*)\n/.exec(w.text())?.[1] ?? ''
  assert.equal(agents, 'Agent: Duo (ttys004) — Ready (acme/app#31, acme/app#32): the module closes it once done; Agent: held (ttys006); Agent: far (ttys007)')
})

test('the takeover names no agent to close that the launcher\'s listing does not show running, nor any when the listing cannot be read', () => {
  const ready = (): string => 'a'.repeat(40)
  const rows = [ledger('acme/app', 31, 'Agent: shown'), ledger('acme/app', 32, 'Agent: unlisted')].join('\n') + '\n'
  const deck = deckOf([seated(NAME, '/dev/ttys005', ['Agent: shown', 'Agent: unlisted'])])
  const listed = world({ rows, deck, readyHead: ready, listed: [row('/dev/ttys005', NAME), row('/dev/ttys004', 'Agent: shown')] })
  assert.equal(listed.run('--tty', '/dev/ttys005'), 0)
  assert.match(listed.text(), /: Agent: shown \(ttys004\) — Ready \(acme\/app#31\): the module closes it once done; Agent: unlisted\n/)
  const unread = world({ rows, deck, readyHead: ready })
  assert.equal(unread.run('--tty', '/dev/ttys005'), 0)
  assert.match(unread.text(), /: Agent: shown; Agent: unlisted\n/)
})

test('two orchestrators of one name during a handover: the deck row on the predecessor\'s tty is read, the successor\'s is not', () => {
  const deck = JSON.stringify(deckOf([seated(NAME, '/dev/ttys009', []), seated(NAME, '/dev/ttys005', ['Agent: p10', 'Agent: p17'])]))
  assert.deepEqual(deckOpen(deck, NAME, '/dev/ttys005').agents.map(a => a.name), ['Agent: p10', 'Agent: p17'])
  assert.deepEqual(deckOpen(deck, NAME, 'ttys005').agents.map(a => a.name), ['Agent: p10', 'Agent: p17'])
  // No tty given, or none of the deck's: every orchestrator of the name counts, never the first alone.
  assert.deepEqual(deckOpen(deck, NAME).agents.map(a => a.name), ['Agent: p10', 'Agent: p17'])
  assert.deepEqual(deckOpen(deck, NAME, '/dev/ttys099').agents.map(a => a.name), ['Agent: p10', 'Agent: p17'])
})

test('an agent spawned since the deck\'s last write is printed from the launcher\'s chain and list, with its tty and brief, and no miss is journaled', () => {
  const w = world({
    deck: deckOf([seated(NAME, '/dev/ttys009', []), seated(NAME, '/dev/ttys005', ['Agent: api'])]),
    listed: [row('/dev/ttys005', NAME), row('/dev/ttys009', NAME, true), row('/dev/ttys004', 'Agent: api'), row('/dev/ttys006', 'Agent: per-unit restarts'), row('/dev/ttys007', 'Agent: someone else')],
  })
  mkdirSync(join(w.state, 'chains'), { recursive: true })
  // The predecessor launched the fresh agent after the successor's spawn took its chain.
  writeFileSync(join(w.state, 'chains', 'ttys005.jsonl'), '{"tab_id": "t6", "tty": "/dev/ttys006", "owner": "s-old"}\n{"tab_id": "t8", "tty": "/dev/ttys008", "owner": "s-old"}\n')
  writeFileSync(join(w.state, 'chains', 'ttys009.jsonl'), '{"tab_id": "t4", "tty": "/dev/ttys004", "owner": "s-new"}\n')
  mkdirSync(join(w.state, 'prompts'), { recursive: true })
  writeFileSync(join(w.state, 'prompts', 'launch-Agent--per-unit-restarts-1700000000000.sh'), "#!/bin/sh\nexport ORCHESTRATOR_BRIEF='/b/old.md' && run\n")
  writeFileSync(join(w.state, 'prompts', 'launch-Agent--per-unit-restarts-1700000009000.sh'), '#!/bin/sh\ncd /w && export ORCHESTRATOR_BRIEF=/b/rows/57-brief.md && run\n')
  assert.equal(w.run('--tty', '/dev/ttys005'), 0)
  assert.match(w.text(), /- Workers running \(name and reference, brief path\): Agent: api \(ttys004\); Agent: per-unit restarts \(ttys006, brief \/b\/rows\/57-brief\.md\)\n/)
  // An agent of another orchestrator and a chained tty no session runs on stay out.
  assert.ok(!w.text().includes('someone else') && !w.text().includes('ttys008'))
  assert.match(w.err.join(''), / agents=2 agents_disagree=0 /)
  assert.equal(w.journaled.length, 0)
})

test('on a data root placed apart, the deck, the chains, the round and the to-do list are read there, the launch scripts on the protected root alone', () => {
  const w = world({
    deck: deckOf([seated(NAME, '/dev/ttys009', []), seated(NAME, '/dev/ttys005', ['Agent: api'])]),
    listed: [row('/dev/ttys005', NAME), row('/dev/ttys009', NAME, true), row('/dev/ttys004', 'Agent: api'), row('/dev/ttys006', 'Agent: per-unit restarts')],
  })
  const data = join(w.state, '..', 'shared')
  cpSync(w.state, data, { recursive: true })
  for (const name of ['deck.json', 'round', 'todo']) rmSync(join(w.state, name), { recursive: true, force: true })
  writeFileSync(join(w.state, 'data-root.json'), JSON.stringify({ version: 1, dir: data }))
  mkdirSync(join(data, 'chains'), { recursive: true })
  writeFileSync(join(data, 'chains', 'ttys005.jsonl'), '{"tab_id": "t6", "tty": "/dev/ttys006", "owner": "s-old"}\n')
  mkdirSync(join(w.state, 'prompts'), { recursive: true })
  writeFileSync(join(w.state, 'prompts', 'launch-Agent--per-unit-restarts-1700000000000.sh'), '#!/bin/sh\nexport ORCHESTRATOR_BRIEF=/b/rows/57-brief.md && run\n')
  // A launch script planted among the data, newer than the protected one, names no brief the takeover prints.
  mkdirSync(join(data, 'prompts'), { recursive: true })
  writeFileSync(join(data, 'prompts', 'launch-Agent--per-unit-restarts-1700000009000.sh'), '#!/bin/sh\nexport ORCHESTRATOR_BRIEF=/planted.md && run\n')
  assert.equal(w.run('--tty', '/dev/ttys005'), 0)
  assert.match(w.text(), /Agent: per-unit restarts \(ttys006, brief \/b\/rows\/57-brief\.md\)/)
  assert.ok(!w.text().includes('/planted.md'))
  assert.match(w.text(), /Which schema\?/)
  assert.ok(w.text().includes('to-do 3 → row 9 missing'))
  // The brief names both roots: what runs on the protected one, the round the answers are read from on the data root.
  const quoted = (path: string): string => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  assert.match(w.text(), new RegExp(`State directory: \`${quoted(w.state)}\`; data directory: \`${quoted(data)}\``))
  assert.ok(w.text().includes(`grep -rl '<keyword>' ${data}/round`))
  // Step 2 sends the successor to each question's entry in the data root's round, never the protected root's.
  assert.ok(w.text().includes(`\`<id>.json\` in the \`round/\` of \`${data}\``))
  assert.ok(!w.text().includes(`${w.state}/round`))
  assert.ok(!w.text().includes("the state directory's `round/`"))
})

test('rowOfBrief reads the row a brief was printed for: a phase brief\'s, a rotation brief\'s; none from free text', () => {
  assert.equal(rowOfBrief('# belt — API\n\nYou are the implementer of row 259 of the dispatch record. You implement.\n\nMode: build\nRow: 259 API: routes\n'), '259')
  assert.equal(rowOfBrief('# belt — resume brief for row 262: the stop gate\n\nYou are the ROTATION agent.\n'), '262')
  assert.equal(rowOfBrief('Mode: build\nRow: 264 LINT: rules — note: after row 2\n'), '264')
  assert.equal(rowOfBrief('Agent: takeoversense works row 265, see the note.\n'), undefined)
  assert.equal(rowOfBrief(undefined), undefined)
})

test('ownersOf binds a live agent to the row whose `agent` names it, never to a row whose note merely mentions it', () => {
  // The takeover of 2026-11-15: 259 read READY NOT STARTED, 262 and 264 NO OWNER, and 265, whose note
  // named takeoversense, went to it.
  const rows = [
    { id: '259', line: '', label: 'TAKEOVERSENSE: the takeover reads', blocker: 'none', agent: 'Agent: takeoversense' },
    { id: '262', line: '', label: 'UNHOLD: the stop gate', agent: 'Agent: unhold' },
    { id: '264', line: '', label: 'ARCHIVESORT: the archive', agent: 'Agent: archivesort' },
    { id: '265', line: '', label: 'TAKEOVERPROMPT: the takeover defects', blocker: 'none', note: 'seen in takeoversense\'s session' },
  ]
  const seats = [
    { name: 'Agent: takeoversense', tty: null },
    { name: 'Agent: unhold', tty: null },
    { name: 'Agent: archivesort', tty: null },
  ]
  assert.deepEqual(ownersOf({ rows, prs: [], agents: seats.map(seat => seat.name), seats, questions: [] }, () => 'fallen'), [
    'the takeover reads (259): takeoversense', 'the stop gate (262): unhold', 'the archive (264): archivesort', 'the takeover defects (265): READY NOT STARTED',
  ])
})

test('ownersOf: a row held by a live worker whose title shares no word with its label is held; once the worker has ended, its row reads DISPATCHED, NO LIVE WORKER', () => {
  const rows = [
    { id: '265', line: '', label: 'TAKEOVERPROMPT', blocker: 'none', note: 'Held by Agent: takeoversense, Dispatched: Agent: takeoversense' },
    { id: '266', line: '', label: 'FOLLOW', blocker: 'none', agent: 'Agent: takeoversense [a1b2c3]' },
  ]
  const live = (...names: string[]) => ownersOf({ rows, prs: [], agents: names, questions: [] }, () => 'fallen')
  assert.deepEqual(live('Agent: takeoversense'), ['TAKEOVERPROMPT (265): READY NOT STARTED', 'FOLLOW (266): takeoversense'])
  assert.deepEqual(live(), ['TAKEOVERPROMPT (265): READY NOT STARTED', 'FOLLOW (266): DISPATCHED, NO LIVE WORKER'])
})

test('ownersOf: a rotation moves the row to the new agent, the old one holding nothing', () => {
  const rows = [{ id: '264', line: '', label: 'ARCHIVESORT: the archive', blocker: 'none', agent: 'Agent: archivesort 2' }]
  assert.deepEqual(ownersOf({ rows, prs: [], agents: ['Agent: archivesort', 'Agent: archivesort 2'], questions: [] }, () => 'fallen'), ['the archive (264): archivesort 2'])
  assert.deepEqual(ownersOf({ rows, prs: [], agents: ['Agent: archivesort'], questions: [] }, () => 'fallen'), ['the archive (264): DISPATCHED, NO LIVE WORKER'])
})

test('the takeover reads each live agent\'s row in the record\'s `agent` field', () => {
  const w = world({
    rows: [
      JSON.stringify({ id: 259, label: 'TAKEOVERSENSE: the takeover reads', state: 'open', blocker: 'none', agent: 'Agent: takeoversense' }),
      JSON.stringify({ id: 264, label: 'ARCHIVESORT: the archive', state: 'open', agent: 'Agent: archivesort' }),
      JSON.stringify({ id: 265, label: 'TAKEOVERPROMPT: the takeover defects', state: 'open', blocker: 'none', note: 'seen in takeoversense\'s session' }),
    ].join('\n') + '\n',
    deck: deckOf([orchestrator(NAME, null, [], ['Agent: takeoversense', 'Agent: archivesort'])]),
  })
  assert.equal(w.run('--tty', '/dev/ttys009'), 0)
  assert.match(w.text(), /- Row owners: the takeover reads \(259\): takeoversense; the archive \(264\): archivesort; the takeover defects \(265\): READY NOT STARTED\n/)
})

test('the deck and the launcher agreeing journal nothing; no list leaves the deck as it is', () => {
  const agree = world({ listed: [row('/dev/ttys004', 'Agent: api')] })
  assert.equal(agree.run('--tty', '/dev/ttys009'), 0)
  assert.equal(agree.journaled.length, 0)
  assert.match(agree.err.join(''), / agents_disagree=0 /)
  const unread = world()
  assert.equal(unread.run('--tty', '/dev/ttys009'), 0)
  assert.ok(!unread.err.join('').includes('agents_disagree'))
  assert.equal(unread.journaled.length, 0)
  // A deck agent the list does not show is the one miss still journaled.
  const lost = world({ listed: [row('/dev/ttys009', NAME, true)] })
  assert.equal(lost.run('--tty', '/dev/ttys009'), 0)
  assert.match(lost.err.join(''), / agents_disagree=1 /)
  assert.deepEqual(lost.journaled.map(e => (e as { fact: unknown }).fact), [{ failure: 'succession-lost-state', count: 1, prs: [] }])
  // A deck agent the list does not show counts as a miss, and stays printed: the successor reads its pull request.
  assert.deepEqual(liveAgents([{ name: 'Agent: gone', tty: null }], [], []), { agents: [{ name: 'Agent: gone', tty: null }], disagree: 1 })
  // An agent in its first turn has no measure, so the deck lacks it: the chain and `list` print it, and that is no miss.
  assert.deepEqual(liveAgents([], ['/dev/ttys006'], [row('/dev/ttys006', 'Agent: fresh')]), { agents: [{ name: 'Agent: fresh', tty: '/dev/ttys006' }], disagree: 0 })
})

test('the launcher\'s list rows: the name, else the title without its glyph, and the caller\'s own row', () => {
  const text = 'w1/t1 | /dev/ttys009 | ✳ Orch: belt | Orch: belt | self\nw1/t2 | /dev/ttys004 | ◑ api work | (host default) | hidden\norphan: /dev/ttys004 (w1/t2) is a worker of the orchestrator on /dev/ttys001, which has ended\n'
  assert.deepEqual(parseList(text), [row('/dev/ttys009', 'Orch: belt', true), row('/dev/ttys004', 'api work')])
  assert.equal(agentLine({ name: 'Agent: a', tty: null }), 'Agent: a')
  assert.equal(agentLine({ name: 'Agent: a', tty: '/dev/ttys004', brief: '/b.md' }), 'Agent: a (ttys004, brief /b.md)')
  assert.equal(briefOf(join(dir, 'nowhere'), 'Agent: a'), undefined)
  mkdirSync(join(dir, 'prompts'))
  writeFileSync(join(dir, 'prompts', 'launch-Agent--a-12.sh'), '#!/bin/sh\nrun\n')
  assert.equal(briefOf(dir, 'Agent: a'), undefined)
})

test('the open questions asked with ask are printed as their block made from their fields, and no settled one', () => {
  const asked = (id: string, status: string, sender: object) => ({
    v: 2, id, sender, status, subject: 'merge order', context: 'Two pull requests touch one file.', ask: 'Which first?',
    choices: [{ letter: 'A', text: 'acme/app#1' }, { letter: 'B', text: 'acme/app#2' }], recommended: 'A', why: 'no rebase',
  })
  const open = roundOpen([
    asked('q-1', 'open', { session: SESSION, name: 'Orch: other' }), asked('q-2', 'open', { session: 'x', name: NAME }),
    asked('q-3', 'answered', { session: SESSION, name: NAME }), asked('q-4', 'open', { session: 'x', name: 'Orch: other' }),
  ], NAME, SESSION)
  assert.deepEqual(open.map(q => q.id), ['q-1', 'q-2'])
  assert.equal(open[0]?.text, [
    '_Subject_ : merge order', '_Context_ : Two pull requests touch one file.', '_Question_ : Which first?',
    '_Choices_ :', '- **A** : acme/app#1', '- **B** : acme/app#2', '_Recommendation_ : A — no rebase',
  ].join('\n'))
})

/** An object `ask` stored, as the round holds it, whatever its status. */
const storedAsk = (id: string, status: 'open' | 'answered' | 'withdrawn', over: Record<string, unknown> = {}) => ({
  v: 2, id, sender: { session: SESSION, name: NAME, role: 'orchestrator', machine: 'mbp' }, subject: 'merge order', context: 'Two pull requests touch one file.', ask: 'Which first?',
  choices: [{ letter: 'A', text: 'acme/app#1' }, { letter: 'B', text: 'acme/app#2' }], recommended: 'A', why: 'no rebase', blocks: 'row 2',
  status, at: '2026-11-15T08:00:00.000Z', seq: 1,
  answer: status === 'open' ? null : { text: status === 'answered' ? 'B' : 'the sender\'s session ended', by: status === 'answered' ? 'tab' : 'sender', at: '2026-11-15T09:00:00.000Z', settler: NAME },
  ...over,
})
const texts = (...entries: object[]): string[] => entries.map(entry => JSON.stringify(entry))

test('a successor asks again only what its predecessor never had answered: each status of the round, and each key', () => {
  const none = { answered: [], reask: [] }
  // Open: the question moved to the successor stays where it is, listed by roundOpen and not again.
  assert.deepEqual(roundSettled(texts(storedAsk('q-1', 'open')), [], NAME, SESSION), none)
  // Answered: applied with its answer, never asked again.
  const answered = roundSettled(texts(storedAsk('q-2', 'answered')), [], NAME, SESSION)
  assert.deepEqual(answered, { answered: [{ id: 'q-2', label: 'merge order', text: '_Subject_ : merge order\n_Context_ : Two pull requests touch one file.\n_Question_ : Which first?\n_Choices_ :\n- **A** : acme/app#1\n- **B** : acme/app#2\n_Recommendation_ : A — no rebase', said: 'B' }], reask: [] })
  // Withdrawn alone: asked again, once, with the reason it was withdrawn for.
  const withdrawn = roundSettled(texts(storedAsk('q-3', 'withdrawn')), [], NAME, SESSION)
  assert.deepEqual(withdrawn.reask.map(q => [q.id, q.said]), [['q-3', 'the sender\'s session ended']])
  assert.deepEqual(withdrawn.answered, [])
  // Withdrawn while an open entry with its key exists, under any session: not asked again.
  assert.deepEqual(roundSettled(texts(storedAsk('q-3', 'withdrawn'), storedAsk('q-4', 'open', { sender: { session: 'other', name: NAME, role: 'orchestrator', machine: 'mbp' } })), [], NAME, SESSION).reask, [])
  // Withdrawn after the operator answered the same question, in the round or its archive: not asked again.
  assert.deepEqual(roundSettled(texts(storedAsk('q-3', 'withdrawn'), storedAsk('q-5', 'answered')), [], NAME, SESSION).reask, [])
  assert.deepEqual(roundSettled(texts(storedAsk('q-3', 'withdrawn')), texts(storedAsk('q-6', 'answered')), NAME, SESSION).reask, [])
  // The same question withdrawn twice: the newest alone is asked again, once.
  assert.deepEqual(roundSettled(texts(storedAsk('q-7', 'withdrawn'), storedAsk('q-8', 'withdrawn', { answer: { text: 'ended', by: 'sender', at: '2026-11-15T09:30:00.000Z', settler: NAME } })), [], NAME, SESSION).reask.map(q => q.id), ['q-8'])
  // A different question is its own key.
  assert.deepEqual(roundSettled(texts(storedAsk('q-3', 'withdrawn'), storedAsk('q-9', 'open', { ask: 'Which later?' })), [], NAME, SESSION).reask.map(q => q.id), ['q-3'])
  // Another orchestration's entries, and what is no entry, are none of its business.
  assert.deepEqual(roundSettled([...texts(storedAsk('q-3', 'withdrawn', { sender: { session: 'x', name: 'Orch: other', role: 'orchestrator', machine: 'mbp' } }), storedAsk('q-2', 'answered', { sender: { session: 'x', name: 'Orch: other', role: 'orchestrator', machine: 'mbp' } })), 'not json', undefined as unknown as string], [], NAME, SESSION), none)
})

test('a withdrawal made in the asker\'s tab is the operator\'s answer, with the words he typed; a relay entry closed with a withdrawal is a withdrawal; another asker\'s newer withdrawal silences nobody', () => {
  const tab = storedAsk('q-1', 'withdrawn', { answer: { text: 'answered in the sender\'s own tab', by: 'tab', at: '2026-11-15T09:00:00.000Z', settler: NAME, typed: 'B please' } })
  const typed = roundSettled(texts(tab), [], NAME, SESSION)
  assert.deepEqual([typed.answered.map(q => q.said), typed.reask], [['B please'], []])
  const untyped = roundSettled(texts({ ...tab, answer: { ...tab.answer, typed: undefined } }), [], NAME, SESSION)
  assert.deepEqual(untyped.answered.map(q => q.said), ['answered in the sender\'s own tab'])
  // What a coordinator shown the entry leaves when the operator answers in the asker's tab: closed, a withdrawn-looking text, his words in `typed`.
  const closed = (id: string, text: string, by: string, typed?: string) => ({ id, session: SESSION, from: NAME, kind: 'operator', status: 'closed', question: `${id}?`, answer: { text, by, at: '2026-11-15T09:00:00Z', ...(typed === undefined ? {} : { typed }) } })
  const relayed = roundSettled(texts(
    closed('r-1', 'withdrawn: answered in the sender\'s own tab', 'tab', 'the second'), closed('r-2', 'B', 'tab'), closed('r-3', 'withdrawn: settled meanwhile', 'sender'),
    closed('r-4', 'withdrawn: answered in the sender\'s own tab', 'tab'),
  ), [], NAME, SESSION)
  assert.deepEqual([relayed.reask.map(q => q.id), relayed.answered.map(q => [q.id, q.said])], [['r-3'], [['r-1', 'the second'], ['r-2', 'B'], ['r-4', 'answered in the sender\'s own tab']]])
  const stranger = storedAsk('q-9', 'withdrawn', { sender: { session: 'x', name: 'Agent: belt', role: 'agent', machine: 'mbp' }, answer: { text: 'ended', by: 'sender', at: '2026-11-15T10:30:00.000Z', settler: 'x' } })
  assert.deepEqual(roundSettled(texts(storedAsk('q-8', 'withdrawn'), stranger), [], NAME, SESSION).reask.map(q => q.id), ['q-8'])
  assert.equal(roundSettled(texts(storedAsk('q-8', 'withdrawn', { answer: { text: '', by: 'sender', at: '2026-11-15T09:00:00.000Z', settler: NAME } })), [], NAME, SESSION).reask[0]?.said, '')
})

test('an entry `ask` stored malformed is ignored, and a consent subject an older entry carries keys nothing', () => {
  const none = { answered: [], reask: [] }
  assert.deepEqual(roundSettled(texts(storedAsk('q-1', 'withdrawn', { choices: [{ letter: 'A' }] }), storedAsk('q-2', 'withdrawn', { why: 3 }), storedAsk('q-3', 'withdrawn', { sender: 'x' })), [], NAME, SESSION), none)
  const consent = { kind: 'auto-merge', repo: 'acme/app' }
  const asked = roundSettled(texts(storedAsk('q-5', 'withdrawn', { consent }), storedAsk('q-6', 'open')), [], NAME, SESSION)
  assert.deepEqual(asked.reask.map(q => q.id), [])
})

test('the relay\'s entries follow the same rule: answered or closed is applied, a withdrawn one asked again unless its question is open or answered', () => {
  const relayed = (id: string, status: string, question = 'Which schema?') => ({ id, session: SESSION, from: NAME, kind: 'operator', status, question, answer: status === 'open' ? null : { text: status === 'withdrawn' ? 'moot' : 'the second' } })
  const settled = roundSettled(texts(relayed('r-1', 'answered'), relayed('r-2', 'closed', 'Done?'), relayed('r-3', 'withdrawn', 'Later?')), [], NAME, SESSION)
  assert.deepEqual(settled.answered.map(q => [q.id, q.label, q.said]), [['r-1', 'Which schema?', 'the second'], ['r-2', 'Done?', 'the second']])
  assert.deepEqual(settled.reask.map(q => [q.id, q.text, q.said]), [['r-3', 'Later?', 'moot']])
  assert.deepEqual(roundSettled(texts(relayed('r-3', 'withdrawn', 'Later?'), relayed('r-4', 'open', 'Later?')), [], NAME, SESSION).reask, [])
})

test('the takeover prints the answers to apply and the withdrawn questions to ask again, and none once an open entry holds the key', () => {
  const asked = (id: string, status: 'open' | 'answered' | 'withdrawn', over: Record<string, unknown> = {}) => storedAsk(id, status, over)
  const pending = { answer: { text: 'B', by: 'coordinator', at: '2026-11-15T09:00:00.000Z', settler: 'Coord: general' } }
  const w = world({ round: [asked('q-a', 'answered', pending), asked('q-w', 'withdrawn', { ask: 'Which later?' }), asked('q-o', 'open', { ask: 'Which third?' }), asked('q-v', 'withdrawn', { ask: 'Which third?' })] })
  assert.equal(w.run(), 0)
  const text = w.text()
  assert.ok(text.includes('[q-a] merge order: B\n'))
  assert.ok(text.includes('[q-w] the sender\'s session ended\n_Subject_ : merge order\n_Context_ : Two pull requests touch one file.\n_Question_ : Which later?'))
  assert.ok(text.includes('[q-o] _Subject_ : merge order'))
  assert.ok(!text.includes('[q-v]') && !text.includes('[q-a] _Subject_') && !text.includes('[q-a] the sender'))
})

test('the archive is read for the keys: a question answered a day ago, or withdrawn since, still holds its key', () => {
  const w = world({ round: [storedAsk('q-w', 'withdrawn', { ask: 'Which later?' }), storedAsk('q-x', 'withdrawn', { ask: 'Which third?' })] })
  mkdirSync(join(w.state, 'round', 'archive', 'withdrawn'), { recursive: true })
  writeFileSync(join(w.state, 'round', 'archive', 'q-old.json'), JSON.stringify(storedAsk('q-old', 'answered', { ask: 'Which later?' })))
  writeFileSync(join(w.state, 'round', 'archive', 'withdrawn', 'q-older.json'), JSON.stringify(storedAsk('q-older', 'withdrawn', { ask: 'Which third?', at: '2026-11-14T09:30:00.000Z' })))
  assert.equal(w.run(), 0)
  assert.ok(!w.text().includes('[q-w]'))
  assert.ok(w.text().includes('[q-x]'))
})

test('an entry is its orchestration\'s by the name alone or by the session alone, the relay\'s too; the newest relay withdrawal of a question speaks for the others', () => {
  const sender = (session: string, name: string) => ({ session, name, role: 'orchestrator', machine: 'mbp' })
  const byName = roundSettled(texts(storedAsk('q-1', 'withdrawn', { sender: sender('gone', NAME) })), [], NAME, '')
  const bySession = roundSettled(texts(storedAsk('q-2', 'withdrawn', { sender: sender(SESSION, 'Orch: renamed') })), [], NAME, SESSION)
  assert.deepEqual([byName.reask.map(q => q.id), bySession.reask.map(q => q.id)], [['q-1'], ['q-2']])
  assert.deepEqual(roundSettled(texts(storedAsk('q-3', 'withdrawn', { sender: sender('x', 'Orch: other') })), [], NAME, SESSION).reask, [])
  assert.deepEqual(roundSettled(texts(storedAsk('q-4', 'withdrawn', { sender: sender('x', 'Orch: renamed') })), [], NAME, '').reask, [])
  const relayed = (id: string, since: string, over: Record<string, unknown> = {}) => ({ id, kind: 'operator', status: 'withdrawn', question: 'Later?', since, answer: { text: 'moot' }, from: 'Orch: renamed', session: SESSION, ...over })
  assert.deepEqual(roundSettled(texts(relayed('r-1', '2026-11-15T08:00:00Z'), relayed('r-2', '2026-11-15T09:00:00Z')), [], NAME, SESSION).reask.map(q => q.id), ['r-2'])
  assert.deepEqual(roundSettled(texts(relayed('r-3', '2026-11-15T08:00:00Z', { from: NAME, session: 'gone' })), [], NAME, '').reask.map(q => q.id), ['r-3'])
  assert.deepEqual(roundSettled(texts(relayed('r-4', '2026-11-15T08:00:00Z', { from: 'Orch: other', session: 'x' })), [], NAME, SESSION).reask, [])
})

test('with nothing to apply in the round, the takeover prints no answered section and says none of the withdrawn', () => {
  const empty = world({ round: [] })
  assert.equal(empty.run(), 0)
  assert.ok(!empty.text().includes('Questions the operator answered'))
  assert.match(empty.text(), /^- Questions withdrawn[^\n]*: none$/m)
})

test('the successor\'s prompt names no script directory of the predecessor: it runs the takeover from its own copy of the plugin, which the takeover prints as the one every script is in', () => {
  // The succession of 2026-11-15 loaded the new skill and ran every script of the predecessor's copy, 116 commits older.
  const succeed = readFileSync(join(import.meta.dirname, '..', '..', '..', 'commands', 'succeed.md'), 'utf8')
  const prompt = /--prompt '([^']*)'/.exec(succeed)?.[1] ?? ''
  assert.ok(prompt.includes('succession.sh takeover <dispatch record> --tty <your tty>'), prompt)
  assert.ok(prompt.includes('from your working directory (do not cd), run <the base directory that skill load printed>/scripts/succession.sh'), prompt)
  assert.ok(!/<scripts>|CLAUDE_PLUGIN_ROOT|\/skills\/orchestrator\/scripts/.test(prompt), prompt)
  const w = world()
  assert.equal(w.run(), 0)
  assert.ok(w.text().includes(`Every script below is in \`${import.meta.dirname}\`, the copy this takeover ran from.`))
})

test('fill leaves a placeholder it has no value for; the template is the plugin\'s fixed text', () => {
  assert.equal(fill('{{A}} {{B}}', { A: 'a' }), 'a {{B}}')
  assert.ok(readFileSync(TEMPLATE, 'utf8').startsWith('# Orchestrator succession brief — {{PROJECT}}'))
})

/** A repository whose main merged a pull request touching the plugin, and the install record of the commit before it. */
function installedWorld(): { repo: string; env: Record<string, string>; merged: Date } {
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, 'plugins', 'orchestrator'), { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2026-11-14T10:00:00Z', GIT_AUTHOR_DATE: '2026-11-14T10:00:00Z' } }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'plugins', 'orchestrator', 'a'), 'a')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  const sha = git('rev-parse', 'HEAD')
  git('checkout', '-q', '-b', 'feat')
  writeFileSync(join(repo, 'plugins', 'orchestrator', 'b'), 'b')
  git('add', '-A')
  git('commit', '-q', '-m', 'feature')
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'feat')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('remote', 'add', 'origin', 'git@github.com:acme/belt.git')
  const config = join(dir, 'config')
  mkdirSync(join(config, 'plugins'), { recursive: true })
  writeFileSync(join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'orchestrator@acme': [{ gitCommitSha: sha }] } }))
  return { repo, env: { CLAUDE_CONFIG_DIR: config, HOME: dir }, merged: new Date('2026-11-14T10:00:00Z') }
}

test('notInstalled counts the merged pull requests touching the plugin since the installed commit, and says nothing it cannot read', () => {
  const w = installedWorld()
  assert.equal(notInstalled(w.repo, w.env, new Date(w.merged.getTime() + 5 * 3_600_000)), '1 merged PRs not installed, oldest 5 h')
  assert.equal(notInstalled('none', w.env, w.merged), '', 'no worktree')
  assert.equal(notInstalled(w.repo, { ...w.env, CLAUDE_CONFIG_DIR: join(dir, 'nowhere') }, w.merged), '', 'no install record')
  writeFileSync(join(w.env['CLAUDE_CONFIG_DIR'] ?? '', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'orchestrator@acme': [{ gitCommitSha: 'a'.repeat(40) }] } }))
  assert.equal(notInstalled(w.repo, w.env, w.merged), '', 'a commit the repository does not hold')
})

test('notInstalled counts two merged pull requests and reads the age of the older one', () => {
  const w = installedWorld()
  const base = (JSON.parse(readFileSync(join(w.env['CLAUDE_CONFIG_DIR'] ?? '', 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins: Record<string, { gitCommitSha: string }[]> }).plugins['orchestrator@acme']?.[0]?.gitCommitSha ?? ''
  const older = '2026-11-14T06:00:00Z'
  const git = (...args: string[]) => execFileSync('git', ['-C', w.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: older, GIT_AUTHOR_DATE: older } }).trim()
  git('checkout', '-q', '-b', 'older', base)
  writeFileSync(join(w.repo, 'plugins', 'orchestrator', 'c'), 'c')
  git('add', '-A')
  git('commit', '-q', '-m', 'older feature')
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #0', 'older')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  // The newer merge is at 10:00, the older one at 06:00: the age is taken from the older, read at 15:00.
  assert.equal(notInstalled(w.repo, w.env, new Date(w.merged.getTime() + 5 * 3_600_000)), '2 merged PRs not installed, oldest 9 h')
})

test('a takeover in a worktree names its project by origin, prints the not-installed line, and reads a release blocker by it', () => {
  const i = installedWorld()
  assert.equal(projectOf(i.repo, '/x/y/r.jsonl'), 'acme/belt')
  assert.equal(projectOf(join(dir, 'nowhere'), '/x/y/r.jsonl'), 'y')
  const w = world({ rows: JSON.stringify({ id: 1, label: 'SHIP: it', state: 'open', blocker: 'release installed' }) + '\n', todo: '' })
  const out: string[] = []
  const env = { ...i.env, ORCHESTRATOR_STATE_DIR: w.state }
  assert.equal(main(['takeover', w.record, '--worktree', i.repo], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => new Date(i.merged.getTime() + 3_600_000), prState: () => undefined }), 0)
  assert.ok(out.join('').startsWith('# Orchestrator succession brief — acme/belt\n'))
  assert.match(out.join(''), /- Row owners: none\n/)
  assert.match(out.join(''), /; installed: 1 merged PRs not installed, oldest 1 h\n/)
  const tip = execFileSync('git', ['-C', i.repo, 'rev-parse', 'origin/main'], { encoding: 'utf8' }).trim()
  writeFileSync(join(i.env['CLAUDE_CONFIG_DIR'] ?? '', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'orchestrator@acme': [{ gitCommitSha: tip }] } }))
  out.length = 0
  assert.equal(main(['takeover', w.record, '--worktree', i.repo], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, prState: () => undefined }), 0)
  assert.match(out.join(''), /- Row owners: it \(1\): READY NOT STARTED\n/)
})

test('a takeover that finds its pull requests missing from the machine\'s file says them unread and writes nothing beside the file', () => {
  const rows = [JSON.stringify({ id: 1, label: 'FIX flow#30 tokens', state: 'open' }), ledger('acme/flow', 30, 'Agent: tokens')].join('\n') + '\n'
  const w = world({ rows, deck: deckOf([orchestrator(NAME, 'acme/flow')]), round: [], todo: '' })
  const out: string[] = []
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'config') }
  assert.equal(main(['takeover', w.record], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW }), 0)
  assert.match(out.join(''), /acme\/flow open pull requests unread/)
  assert.ok(!existsSync(join(w.state, 'prs.wanted')))
})

test('the takeover ends on the PoC sets\' status and sweep when one is open, and prints nothing of them otherwise', () => {
  const w = world({ round: [], todo: '' })
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'config') }
  const print = (poc: readonly string[]): string => {
    const out: string[] = []
    assert.equal(main(['takeover', w.record], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, poc: () => poc }), 0)
    return out.join('')
  }
  assert.match(print(['poc set 185 (front), opened x', 'swept 100 cloudflared']), /\n\n## PoC\n\npoc set 185 \(front\), opened x\nswept 100 cloudflared\n$/)
  assert.ok(!print([]).includes('## PoC'))
})

/** The record of an orchestration that predates `dispatch-record.sh pr`: its open row names no pull request, only the heads its review recorded; the ledger is empty and the owner file names no orchestration. */
function flowWorld() {
  const head = 'b'.repeat(40)
  const fixed = 'c'.repeat(40)
  const rows = [
    JSON.stringify({ id: 41, label: 'review flow#30 P14 tokens', state: 'closed' }),
    JSON.stringify({ id: 42, label: 'ggf P15 infra sync prod: pre-flight', state: 'open', verdict: '', review: { head, norms: 'tool', at: '2026-11-03T16:03:31Z', fixed: { head: fixed, at: '2026-11-03T16:37:39Z' } }, surface: { kind: 'none', pr: '', reason: '', at: '2026-11-03T16:03:31Z' } }),
    JSON.stringify({ id: 46, label: 'ggf P16 release in conflict with main', state: 'open', verdict: '' }),
  ].join('\n') + '\n'
  const deck = deckOf([orchestrator('Orch: flow', 'acme/flow')])
  const w = world({ rows, deck, round: [], todo: '' })
  writeFileSync(`${w.record}.owner`, '')
  const config = join(dir, 'config')
  mkdirSync(join(config, 'sessions'), { recursive: true })
  writeFileSync(join(config, 'sessions', '7.json'), '{"sessionId":"s-flow","name":"Orch: flow [a1b2c3]","updatedAt":9}')
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: 's-flow' }
  const forge: Record<string, { repo: string; pr: number; head: string }[]> = {
    'acme/flow': [{ repo: 'acme/flow', pr: 31, head: fixed }, { repo: 'acme/flow', pr: 40, head: 'd'.repeat(40) }],
  }
  const asked: string[] = []
  const takeover = (openPrs?: (repo: string) => { repo: string; pr: number; head: string }[] | undefined) => {
    w.out.length = 0
    const code = main(['takeover', w.record], env, { out: t => { w.out.push(t) }, err: t => { w.err.push(t) } }, {
      cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, prState: () => undefined, openPrs: openPrs ?? (repo => { asked.push(repo); return forge[repo] ?? [] }),
    })
    return { code, text: w.text() }
  }
  return { w, takeover, asked, record: w.record, env }
}

test('a record that names no pull request on its row: the open pull request it holds is found by the head its review recorded, and its row is owned', () => {
  const f = flowWorld()
  const { code, text } = f.takeover()
  assert.equal(code, 0)
  assert.match(text, /- Pull requests open \(number, head, where each stands\): acme\/flow#31 open, no worker\n/)
  assert.match(text, /- Row owners: pre-flight \(42\): acme\/flow#31 open, no worker; ggf P16 release in conflict with main \(46\): NO OWNER\n/)
  assert.deepEqual(f.asked, ['acme/flow'])
  assert.match(f.w.err.join(''), /takeover: .* prs=1 /)
})

test('an owner file that names no orchestration falls back to the session\'s own orchestration, the reference left off; the command line still wins', () => {
  const f = flowWorld()
  const { code, text } = f.takeover()
  assert.equal(code, 0)
  assert.ok(text.includes('You are the SUCCESSOR ORCHESTRATOR of `Orch: flow`.'))
  writeFileSync(`${f.record}.owner`, 'a hand-written note\n')
  assert.ok(f.takeover().text.includes('of `Orch: flow`.'))
  f.w.out.length = 0
  assert.equal(main(['takeover', f.record, '--name', 'Orch: other'], f.env, { out: t => { f.w.out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, prState: () => undefined, openPrs: () => [] }), 0)
  assert.ok(f.w.text().includes('of `Orch: other`.') && !f.w.text().includes('of `Orch: flow`.'))
})

test('a short repository name two known repositories share names no pull request, and a head matches by its prefix in either direction, never under seven characters', () => {
  const full = 'e'.repeat(40)
  const rows = [
    JSON.stringify({ id: 1, label: 'AMBIG flow#5 two flows', state: 'open' }),
    JSON.stringify({ id: 2, label: 'SHORT: recorded abbreviated', state: 'open', review: { head: full.slice(0, 9) } }),
    JSON.stringify({ id: 3, label: 'LONG: recorded longer than the forge', state: 'open', review: { head: 'f'.repeat(40) } }),
    JSON.stringify({ id: 4, label: 'TINY: too short to tell', state: 'open', review: { head: 'ddd' } }),
    JSON.stringify({ id: 5, label: 'SURFACE: named there', state: 'open', surface: { kind: 'x', pr: 'acme/flow#6' } }),
    JSON.stringify({ id: 6, label: 'AGENT: api has it', state: 'open', agent: 'Agent: agent', surface: { kind: 'x', pr: 'acme/flow#6' } }),
  ].join('\n') + '\n'
  const deck = deckOf([orchestrator(NAME, 'acme/flow', [], ['Agent: agent'])])
  const w = world({ rows, deck, round: [], todo: '' })
  writeFileSync(join(w.briefs, 'second.jsonl'), '')
  writeFileSync(w.record, `${readFileSync(w.record, 'utf8')}${ledger('beta/flow', 8, 'Agent: other')}\n`)
  const forge: Record<string, { repo: string; pr: number; head: string }[]> = {
    'acme/flow': [{ repo: 'acme/flow', pr: 5, head: '1'.repeat(40) }, { repo: 'acme/flow', pr: 6, head: '2'.repeat(40) }, { repo: 'acme/flow', pr: 7, head: full }, { repo: 'acme/flow', pr: 9, head: 'f'.repeat(12) }, { repo: 'acme/flow', pr: 10, head: 'ddd0000' }],
    'beta/flow': [],
  }
  const out: string[] = []
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'config') }
  assert.equal(main(['takeover', w.record], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, prState: () => undefined, openPrs: repo => forge[repo] }), 0)
  assert.match(out.join(''), /- Row owners: AMBIG flow#5 two flows \(1\): NO OWNER; recorded abbreviated \(2\): acme\/flow#7 open, no worker; recorded longer than the forge \(3\): acme\/flow#9 open, no worker; too short to tell \(4\): NO OWNER; named there \(5\): acme\/flow#6 open, no worker; api has it \(6\): agent\n/)
})

test('a row\'s pull request named in its label by a short or a full repository, and the ledger\'s word on it; a repository the forge cannot read is said', () => {
  const rows = [
    JSON.stringify({ id: 1, label: 'FIX flow#30 tokens', state: 'open' }),
    JSON.stringify({ id: 2, label: 'LATER acme/site#7 footer', state: 'open' }),
    JSON.stringify({ id: 3, label: 'NOTE other#9 not a known repository', state: 'open' }),
    ledger('acme/flow', 30, 'Agent: tokens'),
  ].join('\n') + '\n'
  const deck = deckOf([orchestrator(NAME, 'acme/flow')])
  const w = world({ rows, deck, round: [], todo: '' })
  const out: string[] = []
  const forge = (repo: string) => (repo === 'acme/flow' ? [{ repo, pr: 30, head: 'a'.repeat(40) }] : undefined)
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'config') }
  assert.equal(main(['takeover', w.record], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, prState: () => undefined, openPrs: forge }), 0)
  const text = out.join('')
  assert.match(text, /- Row owners: FIX flow#30 tokens \(1\): acme\/flow#30 en cours \(worker Agent: tokens\); LATER acme\/site#7 footer \(2\): NO OWNER; NOTE other#9 not a known repository \(3\): NO OWNER\n/)
  assert.match(text, /- Pull requests open \(number, head, where each stands\): acme\/flow#30 en cours \(worker Agent: tokens\); acme\/site open pull requests unread\n/)
})

test('a blocker still standing keeps its word over an open pull request the row names, and a ledger line for a pull request the file reads merged owns nothing', () => {
  const rows = [
    JSON.stringify({ id: 1, label: 'DOCS: after flow#30', state: 'open', blocker: 'PR acme/flow#30 merged' }),
    JSON.stringify({ id: 2, label: 'FIX acme/flow#31 merged since', state: 'open' }),
    ledger('acme/flow', 31, 'Agent: gone'),
  ].join('\n') + '\n'
  const deck = deckOf([orchestrator(NAME, 'acme/flow')])
  const w = world({ rows, deck, round: [], todo: '', prs: { 'acme/flow#30': 'OPEN' } })
  const out: string[] = []
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'config') }
  assert.equal(main(['takeover', w.record], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, prState: (_repo, pr) => (pr === 31 ? 'MERGED' : 'OPEN'), openPrs: () => [{ repo: 'acme/flow', pr: 30, head: 'a'.repeat(40) }] }), 0)
  assert.match(out.join(''), /- Row owners: FIX acme\/flow#31 merged since \(2\): NO OWNER\n/)
  // Opened since the file's last reading: absent from its open list, its ledger line still owns the row.
  out.length = 0
  assert.equal(main(['takeover', w.record], env, { out: t => { out.push(t) }, err: () => {} }, { cwd: dir, list: () => undefined, homes: () => [], now: () => NOW, prState: (_repo, pr) => (pr === 30 ? 'OPEN' : undefined), openPrs: () => [{ repo: 'acme/flow', pr: 30, head: 'a'.repeat(40) }] }), 0)
  assert.match(out.join(''), /- Row owners: FIX acme\/flow#31 merged since \(2\): acme\/flow#31 en cours \(worker Agent: gone\)\n/)
})

test('an owner file that names none says on stderr that the session\'s own name stands in', () => {
  const f = flowWorld()
  f.takeover()
  assert.ok(f.w.err.some(line => line.includes('names no orchestration, using this session\'s: Orch: flow')))
})

// The takeover's state carries the meaning of what he said, never his words: they stay in the round and the to-do list, named by id; the section of his words above it carries them (operator-words.ts).

test('an answer its asker already received is not printed; one still to apply is one line under its round id, its letter or first sentence', () => {
  const answer = (text: string, by: string, over: Record<string, unknown> = {}) => ({ answer: { text, by, at: '2026-11-15T09:00:00.000Z', settler: 'Coord: general' }, ...over })
  const asked = (id: string, subject: string, over: Record<string, unknown>) => storedAsk(id, 'answered', { subject, ...over })
  const w = world({ round: [
    asked('q-tab', 'typed in the tab', answer('A', 'tab')),
    asked('q-sent', 'delivered answer', answer('B', 'coordinator', { delivery: { state: 'delivered', at: '2026-11-15T09:01:00.000Z', attempts: 1 } })),
    asked('q-late', 'pending answer', answer('C — his words: « a very long justification of the choice, given at length »', 'coordinator', { delivery: { state: 'pending', at: '2026-11-15T09:01:00.000Z', attempts: 1 } })),
    asked('q-said', 'free answer', answer('Yes, apply it everywhere. Then drop the old guard and tell me when it is done.', 'coordinator')),
  ] })
  assert.equal(w.run(), 0)
  // The state below his words: these carry his answers whole (operator-words.ts), the state only what is to apply.
  const text = w.text().slice(w.text().indexOf('# Instructions'))
  assert.ok(text.includes('[q-late] pending answer: C\n'))
  assert.ok(text.includes('[q-said] free answer: Yes, apply it everywhere.\n'))
  assert.ok(!text.includes('q-tab') && !text.includes('q-sent') && !text.includes('very long justification') && !text.includes('drop the old guard'))
  const entries = [...texts(asked('q-1', 'x', answer('A', 'tab')), asked('q-2', 'y', answer('B', 'coordinator'))), 'not json']
  assert.deepEqual(toApply(roundSettled(entries, [], NAME, SESSION).answered, entries).map(q => q.id), ['q-2'])
})

test('an answer is its letter when it opens on one, else its first sentence cut short, without a quotation of his', () => {
  assert.equal(answerMeaning('B'), 'B')
  assert.equal(answerMeaning('B — his words: « Non, à tout de suite »'), 'B')
  assert.equal(answerMeaning('Accorder (A)'), 'Accorder (A)')
  assert.equal(answerMeaning('Oui, j\'accorde 1.0 ce soir. Le reste attend.'), 'Oui, j\'accorde 1.0 ce soir.')
  // A free sentence opening on one capital word is no choice; a dash inside it keeps its condition.
  assert.equal(answerMeaning('I think we should wait for the review.'), 'I think we should wait for the review.')
  assert.equal(answerMeaning('A few of them are fine. Others not.'), 'A few of them are fine.')
  assert.equal(answerMeaning('Oui — mais plus tard'), 'Oui — mais plus tard')
  assert.equal(answerMeaning('e.g. foo. Bar'), 'e.g. foo.')
  assert.equal(answerMeaning('C.'), 'C')
  assert.equal(answerMeaning('« only a quote »'), '')
  assert.ok(answerMeaning('x'.repeat(400)).length <= 120)
})

test('a row\'s ruling and note are one line, his quotation replaced by the id of the round entry or to-do item that holds it', () => {
  const holders = [{ id: 'q-9', text: 'Q5 à Q8 reprises quand la télémétrie atteint 14 jours' }, { id: 'to-do 15', text: 'the context at a session\'s birth becomes a drift signal' }]
  assert.equal(oneLine('ruled « Q5 à Q8,  reprises quand la télémétrie » (estimated 11-28)', holders), 'ruled « … » (estimated 11-28)')
  assert.equal(oneLine('ruled « Q5 à Q8 reprises quand la télémétrie »\nthen wait', holders), 'ruled [words: q-9] then wait')
  assert.equal(oneLine('see « the Context at a session\'s birth » now', holders), 'see [words: to-do 15] now')
  assert.equal(oneLine('see « … » and « ok »', holders), 'see « … » and « … »')
  assert.equal(oneLine('plain note', holders), 'plain note')
  assert.ok(oneLine('word '.repeat(100), holders).length <= 200)
  // A cut never lands inside the id token.
  assert.ok(!oneLine(`${'w'.repeat(190)} « Q5 à Q8 reprises quand la télémétrie »`, holders).includes('[words:'))
  assert.ok(oneLine(`${'w'.repeat(150)} « Q5 à Q8 reprises quand la télémétrie »`, holders).endsWith('[words: q-9]'))
  const rows = openRows([{ id: 7, label: 'X: y', state: 'open', deferred: 'ruling « Q5 à Q8 reprises quand la télémétrie »', note: 'Dispatched: Agent: api « Q5 à Q8 reprises quand la télémétrie »' }], holders)
  assert.match(rows[0]?.line ?? '', /^deferred=7 label=X: y ruling=ruling \[words: q-9\] note=Dispatched: Agent: api \[words: q-9\]$/)
  // What owners are read from stays whole: the printed line is the only one shortened.
  assert.equal(rows[0]?.note, 'Dispatched: Agent: api « Q5 à Q8 reprises quand la télémétrie »')
  assert.equal(rows[0]?.ruling, 'ruling « Q5 à Q8 reprises quand la télémétrie »')
})

test('in the takeover a row\'s quotation of his words names the round entry that holds them', () => {
  const said = 'Je veux le brief de reprise léger, pas de garde sur sa taille'
  const w = world({
    rows: [JSON.stringify({ id: 1, label: 'LIGHT: brief', state: 'open', blocker: 'none', note: `his C: « ${said} »` })].join('\n') + '\n',
    round: [storedAsk('q-held', 'answered', { answer: { text: said, by: 'tab', at: '2026-11-15T09:00:00.000Z', settler: NAME } })],
  })
  assert.equal(w.run(), 0)
  assert.ok(w.text().includes('note=his C: [words: q-held]'))
  assert.ok(!w.text().slice(w.text().indexOf('# Instructions')).includes('pas de garde'))
})

test('a note several rows share is printed once, naming the rows; a note one row holds stays on its row', () => {
  const row = (id: number, note: string) => ({ id, label: `R${id}: x`, state: 'open', note })
  const lines = rowLines(openRows([row(1, 'after the report (row 9)'), row(2, 'own note'), row(3, 'after the report (row 9)'), row(4, 'after the  report (row 9)')]))
  assert.deepEqual(lines, ['open=1 label=R1: x', 'open=2 label=R2: x note=own note', 'open=3 label=R3: x', 'open=4 label=R4: x', 'note of rows 1, 3, 4: after the report (row 9)'])
  // Notes that differ only past the cap, or only in their unresolved quotations, are not one note.
  const long = rowLines(openRows([row(1, `${'x'.repeat(250)}A`), row(2, `${'x'.repeat(250)}B`), row(3, 'see « one »'), row(4, 'see « two »'), row(5, '  ')]))
  assert.ok(long.every(line => !line.startsWith('note of rows')))
  assert.ok(long[4] === 'open=5 label=R5: x')
  const w = world({ rows: [row(1, 'shared-ruling-text'), row(2, 'shared-ruling-text'), row(3, 'other')].map(r => JSON.stringify(r)).join('\n') + '\n' })
  assert.equal(w.run(), 0)
  assert.equal(w.text().split('shared-ruling-text').length - 1, 1)
  assert.ok(w.text().includes('note of rows 1, 2: shared-ruling-text'))
  assert.deepEqual(ownersOf({ rows: openRows([{ ...row(1, ''), agent: 'Agent: api' }, { ...row(2, ''), agent: 'Agent: api' }]), prs: [], agents: ['Agent: api'], questions: [] }), ['x (1): api', 'x (2): api'])
})

test('the project line prints the objective\'s first sentence and the goals count, without the history behind it', () => {
  assert.equal(objectiveOf('the belt 1.0 declared on 2026-11-15 if its figures are in target (his ruling of 2026-11-15T07:00Z). An early reading leaves time to act. The drift goals G1-G5 are archived.'), 'the belt 1.0 declared on 2026-11-15 if its figures are in target (his ruling of 2026-11-15T07:00Z)')
  assert.equal(objectiveOf('a belt that holds.'), 'a belt that holds')
  assert.equal(objectiveOf(''), '')
  const w = world({ goals: '# Goals\nspec: /s.md\naim: ship the belt. It was first planned in March. G1-G5 are in the archive.\n\n| id | status | goal | plan | evidence |\n|---|---|---|---|---|\n| G1 | met | a | p1 | |\n| G2 | open | b | p2 | |\n' })
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- Project: objective ship the belt; spec \/s\.md; goals met=1\/2 open: b \(G2, plan: p2\)\n/)
})

test('fill leaves a line out whose optional placeholder is empty, and keeps it filled otherwise', () => {
  assert.equal(fill('a\n- list: {{X?}}\nb\n', { X: '' }), 'a\nb\n')
  assert.equal(fill('a\n- list: {{X?}}\nb\n', {}), 'a\nb\n')
  assert.equal(fill('a\n- list: {{X?}}\nb\n', { X: 'x' }), 'a\n- list: x\nb\n')
  assert.equal(fill('a {{Y}}', { Y: '' }), 'a ')
})

test('a quotation a to-do item holds is named by its item through the takeover; answers all applied leave no answered section', () => {
  const said = 'Je veux que le contexte à la naissance devienne un signal de dérive'
  const item = { ...JSON.parse(todo(15, [1])), words: said }
  const w = world({
    rows: JSON.stringify({ id: 1, label: 'DRIFT: signal', state: 'open', blocker: 'none', note: `to-do words « ${said} »` }) + '\n',
    todo: JSON.stringify(item) + '\n',
    round: [storedAsk('q-1', 'answered'), storedAsk('q-2', 'answered', { answer: { text: 'A', by: 'tab', at: '2026-11-15T09:00:00.000Z', settler: NAME } })],
  })
  assert.equal(w.run(), 0)
  assert.ok(w.text().includes('note=to-do words [words: to-do 15]'))
  assert.ok(!w.text().includes('naissance') && !w.text().includes('Questions the operator answered'))
})

test('the takeover reads pull requests in the machine\'s pull request file, never the forge: a state, the open ones with their heads, nothing where it holds no current reading', () => {
  const state = mkdtempSync(join(tmpdir(), 'succession-prs-'))
  const pr = (n: number, st: string) => ({ repo: 'acme/app', pr: n, state: st, head: `b${n}`, sha: `${n}`.repeat(7) })
  const file = { v: 1, at: NOW.toISOString(), tried: NOW.toISOString(), viewer: 'me', repos: ['acme/app'], unread: ['acme/lib'], prs: [{ ...pr(7, 'OPEN'), labels: [' ready '] }, { ...pr(8, 'MERGED'), labels: ['Ready'] }, { ...pr(9, 'OPEN'), repo: 'acme/lib', labels: ['Ready'] }] }
  writeFileSync(join(state, 'prs.json'), JSON.stringify(file))
  const read = filePrs({ ORCHESTRATOR_STATE_DIR: state }, NOW.getTime())
  assert.equal(read.state('acme/app', 8), 'MERGED')
  assert.equal(read.state('acme/app', 99), undefined)
  assert.equal(read.state('acme/lib', 9), undefined)
  assert.deepEqual(read.open('acme/app'), [{ repo: 'acme/app', pr: 7, head: '7777777' }])
  assert.equal(read.open('acme/lib'), undefined)
  // Ready is the label at the head of an open pull request of a repository read now; a merged one, another label or an unread repository is none.
  assert.deepEqual([read.ready('acme/app', 7), read.ready('acme/app', 8), read.ready('acme/app', 99), read.ready('acme/lib', 9)], ['7777777', undefined, undefined, undefined])
  writeFileSync(join(state, 'prs.json'), JSON.stringify({ ...file, error: 'HTTP 502' }))
  assert.equal(filePrs({ ORCHESTRATOR_STATE_DIR: state }, NOW.getTime()).open('acme/app'), undefined)
  rmSync(state, { recursive: true, force: true })
})

test('a Ready note names the agent put on the pull request before as well as the one put on it last', () => {
  const line = { v: 1, ledger: 'pr', repo: 'acme/app', pr: 17, status: 'working', agent: 'Agent: review 17 r1', earlier: ['Agent: p17'], since: '2026-11-14T09:00:00Z', updated: '2026-11-14T09:30:00Z' } as const
  const ready = (repo: string, pr: number): string | undefined => repo === 'acme/app' && pr === 17 ? 'a'.repeat(40) : undefined
  assert.equal(readyNote('Agent: p17', [line], () => false, ready), 'Ready (acme/app#17): the module closes it once done')
  assert.equal(readyNote('Agent: review 17 r1', [line], () => false, ready), 'Ready (acme/app#17): the module closes it once done')
  assert.equal(readyNote('Agent: other', [line], () => false, ready), undefined)
})

test('a Ready pull request with several lines is named once', () => {
  const line = { v: 1, ledger: 'pr', since: '2026-11-14T09:00:00Z', updated: '2026-11-14T09:30:00Z', repo: 'acme/app', pr: 17, status: 'working', agent: 'Agent: p17' } as const
  assert.equal(readyNote('Agent: p17', [line, line], () => false, () => 'a'.repeat(40)), 'Ready (acme/app#17): the module closes it once done')
})

test('a Ready note holds nothing for a waiting line whose pull request carries Ready', () => {
  const at = { v: 1, ledger: 'pr', since: '2026-11-14T09:00:00Z', updated: '2026-11-14T09:30:00Z' } as const
  const lines = [
    { ...at, repo: 'acme/app', pr: 17, status: 'working', agent: 'Agent: p17' },
    { ...at, repo: 'acme/lib', pr: 21, status: 'waiting', on: 'his merge', worked: ['Agent: p17'] },
  ] as const
  assert.equal(readyNote('Agent: p17', lines, () => false, () => 'a'.repeat(40)), 'Ready (acme/app#17): the module closes it once done')
})

test('a pull request with several lines is named once among those an agent still holds', () => {
  const line = (repo: string, pr: number) => ({ v: 1, ledger: 'pr', repo, pr, status: 'working', agent: 'Agent: p17', since: '2026-11-14T09:00:00Z', updated: '2026-11-14T09:30:00Z' } as const)
  const ready = (repo: string): string | undefined => repo === 'acme/app' ? 'a'.repeat(40) : undefined
  assert.equal(readyNote('Agent: p17', [line('acme/app', 17), line('acme/lib', 21), line('acme/lib', 21)], () => false, ready), 'Ready acme/app#17, still holds acme/lib#21: tell it')
})

// ----- the predecessor's agents in its home server, and the record's ownership (orphans, to-do 78) -----

const HOME_ROWS = [
  JSON.stringify({ id: 1, label: 'M1A: memory', state: 'open', agent: 'Agent: m1a memory', blocker: 'none' }),
  JSON.stringify({ id: 2, label: 'M1B: secrets', state: 'open', agent: 'Agent: m1b secrets', blocker: 'none' }),
].join('\n') + '\n'

const homePane = (window: number, name: string, tty: string, server = 'orch-451b538b'): HomePane => ({ server, window, tty, name })

test('an agent that runs in a window of the predecessor\'s home server is listed with where it is, and its row is not without a live agent', () => {
  const homes = [homePane(0, 'Orch: refonte firmware', '/dev/ttys010'), homePane(0, 'Agent: m1a memory', '/dev/ttys099', 'orch-other'), homePane(1, 'Agent: m1a memory', '/dev/ttys011'), homePane(2, 'Agent: m1b secrets', '/dev/ttys012'), homePane(3, 'Agent: not of this record', '/dev/ttys013'), homePane(1, 'Agent: elsewhere', '/dev/ttys020', 'orch-other')]
  const w = world({ rows: HOME_ROWS, deck: deckOf([orchestrator(NAME, null)]), round: [], todo: '', listed: [], homes })
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- Workers running \(name and reference, brief path\): Agent: m1a memory \(ttys011, orch-451b538b:1\); Agent: m1b secrets \(ttys012, orch-451b538b:2\)\n/)
  assert.match(w.text(), /- Row owners: memory \(1\): m1a memory; secrets \(2\): m1b secrets\n/)
  assert.ok(!w.text().includes('not of this record'))
  assert.match(w.err.join(''), /agents=2 /)
  // With no home server read, the same record has no live agent: the rows say so.
  const none = world({ rows: HOME_ROWS, deck: deckOf([orchestrator(NAME, null)]), round: [], todo: '', listed: [] })
  assert.equal(none.run(), 0)
  assert.match(none.text(), /- Row owners: memory \(1\): DISPATCHED, NO LIVE WORKER; secrets \(2\): DISPATCHED, NO LIVE WORKER\n/)
})

test('an agent the deck or the listing already holds gets its place in the home server, matched by its name; a deck agent running there is no lost one', () => {
  const held: LiveAgent[] = [{ name: 'Agent: m1a memory', tty: null }, { name: 'Agent: tab', tty: '/dev/ttys030' }]
  const homes = [homePane(1, 'Agent: m1a memory', '/dev/ttys011'), homePane(2, 'Agent: other', '/dev/ttys030')]
  assert.deepEqual(withHomeAgents(held, homeAgentsOf(homes, ['Agent: m1a memory'])), [{ name: 'Agent: m1a memory', tty: '/dev/ttys011', where: 'orch-451b538b:1' }, { name: 'Agent: tab', tty: '/dev/ttys030' }])
  // A pane on the tty of another agent is no place of that agent: only the name says whose it is.
  assert.deepEqual(withHomeAgents(held, homeAgentsOf(homes, ['Agent: other'])), [...held, { name: 'Agent: other', tty: '/dev/ttys030', where: 'orch-451b538b:2' }])
  // The pane's title names the agent when the window's name is the program's; window 0 is never one.
  assert.deepEqual(withHomeAgents([], homeAgentsOf([{ ...homePane(4, '2.1.5', '/dev/ttys040'), title: 'Agent: titled' }, homePane(0, 'Agent: titled', '/dev/ttys041')], ['Agent: titled'])), [{ name: 'Agent: titled', tty: '/dev/ttys040', where: 'orch-451b538b:4' }])
  // `disagree` and the merge read the same agents.
  assert.equal(liveAgents([{ name: 'Agent: m1a memory', tty: null }], [], [], homeAgentsOf(homes, ['Agent: m1a memory'])).disagree, 0)
  assert.equal(liveAgents([{ name: 'Agent: m1a memory', tty: null }], [], [], homeAgentsOf(homes, [])).disagree, 1)
  assert.equal(liveAgents([{ name: 'Agent: m1a memory', tty: null }], [], []).disagree, 1)
  assert.equal(agentLine({ name: 'Agent: a', tty: '/dev/ttys011', where: 'orch-1:2' }), 'Agent: a (ttys011, orch-1:2)')
})

test('the home servers are read from tmux\'s socket directory, one list-panes call each; a server that does not answer is skipped', () => {
  const tmpdir = join(dir, 'tmux-tmp')
  const sockets = join(tmpdir, 'tmux-501')
  mkdirSync(sockets, { recursive: true })
  for (const name of ['orch-aaaa1111', 'orch-dead0000', 'default']) writeFileSync(join(sockets, name), '')
  const fake = join(dir, 'tmux')
  writeFileSync(fake, [
    '#!/bin/bash',
    'if [ "$1" != "-u" ]; then echo "tmux asked without -u" >&2; exit 2; fi',
    'if [ "$3" = "orch-dead0000" ]; then echo "no server" >&2; exit 1; fi',
    'printf \'0\\t/dev/ttys001\\tOrch: x\\tOrch: x\\n1\\t/dev/ttys002\\tAgent: a\\t* Agent: a\\nbroken line\\n\'',
    '',
  ].join('\n'))
  chmodSync(fake, 0o755)
  const env = { TMUX_TMPDIR: tmpdir, ORCHESTRATOR_TMUX: fake }
  const said: string[] = []
  assert.deepEqual(homePanes(env, 501, line => said.push(line)), [
    { server: 'orch-aaaa1111', window: 0, tty: '/dev/ttys001', name: 'Orch: x', title: 'Orch: x' },
    { server: 'orch-aaaa1111', window: 1, tty: '/dev/ttys002', name: 'Agent: a', title: '* Agent: a' },
  ])
  // The server that did not answer is said, so a missing agent has its reason.
  assert.equal(said.length, 1)
  assert.match(said[0] ?? '', /home server orch-dead0000 not read/)
  // No tmux directory is no home server and nothing to say; one that cannot be read is said.
  assert.equal(homePanes({ TMUX_TMPDIR: join(dir, 'absent') }, 501, line => said.push(line)), undefined)
  assert.equal(said.length, 1)
  mkdirSync(join(dir, 'odd'), { recursive: true })
  writeFileSync(join(dir, 'odd', 'tmux-501'), '')
  assert.equal(homePanes({ TMUX_TMPDIR: join(dir, 'odd') }, 501, line => said.push(line)), undefined)
  assert.match(said[1] ?? '', /socket directory cannot be read/)
})

test('the record passes to the successor at the takeover, its title being other than the predecessor\'s, whatever `--name` says; dispatch-record then accepts it', async () => {
  const w = world({ rows: HOME_ROWS, round: [], todo: '' })
  writeFileSync(`${w.record}.owner`, 'Orch: refonte firmware\n')
  const config = join(dir, 'config')
  mkdirSync(join(config, 'sessions'), { recursive: true })
  writeFileSync(join(config, 'sessions', '9.json'), '{"sessionId":"s-new","name":"Orch: refacto firmware [ab12cd]","updatedAt":5}')
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: 's-new' }
  const answer = async (...argv: string[]): Promise<{ code: number; err: string }> => {
    const err: string[] = []
    const code = await recordMain(argv, { io: { out: () => {}, err: t => { err.push(t) } }, env, run: async () => ({ status: 0, stdout: '', stderr: '' }), passThrough: async () => 0, now: () => NOW, goals: ['node', '/p/goals.ts'], routingPy: '/p/routing.py' })
    return { code, err: err.join('') }
  }
  // Before the takeover the successor is refused: the owner file names the predecessor.
  const before = await answer('agent', w.record, '1', 'Agent: m1a memory')
  assert.equal(before.code, 1)
  assert.match(before.err, /belongs to Orch: refonte firmware, and this session is Orch: refacto firmware/)
  const errs: string[] = []
  assert.equal(main(['takeover', w.record, '--name', 'Orch: refonte firmware'], env, { out: () => {}, err: t => { errs.push(t) } }, { cwd: dir, list: () => [], homes: () => [], now: () => NOW, prState: () => undefined }), 0)
  assert.equal(readFileSync(`${w.record}.owner`, 'utf8'), 'Orch: refacto firmware\n')
  assert.match(errs.join(''), /passed from Orch: refonte firmware to Orch: refacto firmware/)
  assert.deepEqual(await answer('agent', w.record, '1', 'Agent: m1a memory'), { code: 0, err: '' })
  // A second takeover by the same session changes nothing and says nothing of it.
  errs.length = 0
  assert.equal(main(['takeover', w.record], env, { out: () => {}, err: t => { errs.push(t) } }, { cwd: dir, list: () => [], homes: () => [], now: () => NOW, prState: () => undefined }), 0)
  assert.ok(!errs.join('').includes('passed from'))
})

test('the ownership is written for a name that differs, left alone for the same name or none, and a write that fails is said', () => {
  const w = world({ rows: HOME_ROWS, round: [], todo: '' })
  const quiet: { err: string[] } = { err: [] }
  const io = { out: () => {}, err: (t: string) => { quiet.err.push(t) } }
  assert.equal(takeOwnership(w.record, '', io), undefined)
  assert.equal(readFileSync(`${w.record}.owner`, 'utf8'), `${NAME}\n`)
  assert.equal(takeOwnership(w.record, NAME, io), undefined)
  assert.equal(takeOwnership(w.record, 'Orch: next', io), NAME)
  assert.equal(readFileSync(`${w.record}.owner`, 'utf8'), 'Orch: next\n')
  rmSync(`${w.record}.owner`)
  assert.equal(takeOwnership(w.record, 'Orch: next', io), '')
  // A record whose directory cannot be written says so, and the takeover goes on.
  writeFileSync(join(dir, 'file'), '')
  assert.equal(takeOwnership(join(dir, 'file', 'r.jsonl'), 'Orch: next', io), undefined)
  assert.equal(quiet.err.filter(line => line.includes('could not pass to Orch: next')).length, 1)
})

test('a home-server agent whose pull request is Ready is told as the module does', () => {
  const rows = [JSON.stringify({ id: 1, label: 'M1A: memory', state: 'open', agent: 'Agent: m1a memory', blocker: 'none' }), ledger('acme/app', 12, 'Agent: m1a memory')].join('\n') + '\n'
  const w = world({ rows, deck: deckOf([orchestrator(NAME, null)]), round: [], todo: '', listed: [], homes: [homePane(1, 'Agent: m1a memory', '/dev/ttys011')], prs: {}, readyHead: (repo, pr) => (`${repo}#${pr}` === 'acme/app#12' ? 'a'.repeat(40) : undefined) })
  assert.equal(w.run(), 0)
  assert.match(w.text(), /- Workers running \(name and reference, brief path\): Agent: m1a memory \(ttys011, orch-451b538b:1\) — Ready \(acme\/app#12\): the module closes it once done\n/)
})

test('the record is left as it was when the session names no orchestration, whatever name the command gave', () => {
  const w = world({ rows: HOME_ROWS, round: [], todo: '' })
  assert.equal(w.run('--name', 'Orch: given'), 0)
  assert.equal(readFileSync(`${w.record}.owner`, 'utf8'), `${NAME}\n`)
  assert.ok(!w.err.join('').includes('passed from'))
})

/** A takeover by a session titled `Orch: refacto firmware` of a record owned by `Orch: belt` (the world's), the successor's own list as given. */
function successorWorld(own?: string) {
  const w = world()
  const config = join(dir, 'config')
  mkdirSync(join(config, 'sessions'), { recursive: true })
  writeFileSync(join(config, 'sessions', '9.json'), '{"sessionId":"s-new","name":"Orch: refacto firmware [ab12cd]","updatedAt":5}')
  const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: 's-new' }
  if (own !== undefined) writeFileSync(join(w.state, 'todo', 'Orch: refacto firmware.jsonl'), own)
  const errs: string[] = []
  const takeover = (): string => {
    const out: string[] = []
    assert.equal(main(['takeover', w.record], env, { out: t => { out.push(t) }, err: t => { errs.push(t) } }, { cwd: dir, list: () => [], homes: () => [], now: () => NOW, prState: () => undefined }), 0)
    return out.join('')
  }
  return { w, takeover, errs, old: join(w.state, 'todo', `${NAME}.jsonl`), own: join(w.state, 'todo', 'Orch: refacto firmware.jsonl') }
}

test('the open to-do items follow the record to a successor titled differently: its next takeover lists them still', () => {
  const f = successorWorld()
  const stray = 'to-do 2 → row 1 closed; to-do 3 → row 9 missing'
  assert.ok(f.takeover().includes(stray), 'the first takeover lists them from the old list')
  assert.equal(readFileSync(`${f.w.record}.owner`, 'utf8'), 'Orch: refacto firmware\n')
  // The list moved whole: the old one is gone, the successor's holds the same items.
  assert.equal(existsSync(f.old), false)
  assert.equal(todoLines(f.own).length, 5)
  assert.match(f.errs.join(''), /to-do list of Orch: belt moved to Orch: refacto firmware \(4 open\)/)
  // The takeover after it, which reads the successor's list, still names them.
  assert.ok(f.takeover().includes(stray), 'the second takeover lists the item')
})

test('a successor with a list of its own has the previous holder\'s open items appended after its highest id, the closed ones left', () => {
  const own = `${todo(7, undefined)}\n`.replace('from":"Orch: belt"', 'from":"Orch: refacto firmware"')
  const f = successorWorld(own)
  f.takeover()
  assert.equal(existsSync(f.old), false)
  const ids = todoLines(f.own).map(line => (JSON.parse(line) as { id: number }).id)
  assert.deepEqual(ids, [7, 8, 9, 10, 11])
  assert.match(f.errs.join(''), /4 open to-do of Orch: belt appended to the list of Orch: refacto firmware, numbered after its own/)
  assert.ok(f.takeover().includes('to-do 9 → row 1 closed; to-do 10 → row 9 missing'))
})

test('no list moves for the same title, no previous owner, or no open item', () => {
  const w = world()
  assert.equal(carryTodos(w.state, NAME, `${NAME} [ab12cd]`), undefined)
  assert.equal(carryTodos(w.state, '', 'Orch: next'), undefined)
  assert.equal(existsSync(join(w.state, 'todo', `${NAME}.jsonl`)), true)
  writeFileSync(join(w.state, 'todo', 'Orch: closed.jsonl'), `${todo(1, undefined, 'closed')}\n`)
  assert.equal(carryTodos(w.state, 'Orch: closed', 'Orch: next'), undefined)
  assert.equal(existsSync(join(w.state, 'todo', 'Orch: next.jsonl')), false)
  assert.equal(carryTodos(w.state, 'Orch: absent', 'Orch: next'), undefined)
})

const todoLines = (path: string): string[] => readFileSync(path, 'utf8').split('\n').filter(line => line !== '')

// The operator's hold on a succession (row 604): recorded apart from the to-do list, read by both sessions and the launcher.
const FLIGHT = { v: 1, name: NAME, from: '/dev/ttys009', to: '/dev/ttys010', session: 's-predecessor', fromOwner: 'S-A', toOwner: 'S-B', fromTab: 'T-A', toTab: 'T-B', landed: false }
function held(w: ReturnType<typeof world>, flight: object | null = FLIGHT) {
  const env = (session: string) => ({ ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'config'), CLAUDE_CODE_SESSION_ID: session })
  if (flight !== null) {
    mkdirSync(join(w.state, 'succession'), { recursive: true })
    writeFileSync(flightPath(w.state, NAME), JSON.stringify(flight))
  }
  const say = (session: string, ...argv: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = main([...argv, '--name', NAME], env(session), { out: t => { out.push(t) }, err: t => { err.push(t) } }, { cwd: dir, now: () => NOW })
    return { code, out: out.join(''), err: err.join('') }
  }
  const hold = () => parseHold(existsSync(holdPath(w.state, NAME)) ? readFileSync(holdPath(w.state, NAME), 'utf8') : undefined)
  return { say, hold }
}

test('hold records his words apart from the to-do list, and a second hold keeps the first', () => {
  const w = world()
  const h = held(w, null)
  const todos = readFileSync(join(w.state, 'todo', `${NAME}.jsonl`), 'utf8')
  assert.equal(h.say('s-a', 'hold', 'Pas de succession avant la fin de nos tests !').code, 0)
  assert.deepEqual(h.hold(), { v: 1, words: 'Pas de succession avant la fin de nos tests !', at: '2026-11-15T10:00:00Z' })
  assert.equal(h.say('s-b', 'hold', 'patiente').code, 0)
  assert.equal(h.hold()?.words, 'Pas de succession avant la fin de nos tests !')
  assert.equal(readFileSync(join(w.state, 'todo', `${NAME}.jsonl`), 'utf8'), todos)
})

test('hold tells the predecessor of a flight to close its successor and stay, and the successor to stand down and tell it', () => {
  const h = held(world())
  const keeps = h.say('s-predecessor', 'hold', 'annulé').out
  assert.match(keeps, /iterm-agent\.sh close --tty \/dev\/ttys010 --expect-title "Orch: belt"/)
  assert.ok(!keeps.includes('stand down'))
  const stands = h.say('s-successor', 'hold', 'annulé').out
  assert.ok(stands.includes('stand down'))
  assert.ok(!stands.includes('close --tty'))
  assert.match(stands, /succession\.sh hold "annulé"/)
})

test('a hold that keeps the predecessor tells it to re-arm what it stopped, and to read it again before speaking of it', () => {
  const keeps = held(world()).say('s-predecessor', 'hold', 'annulé').out
  for (const word of ['Re-arm', 'Monitor', 'ci-watch.sh', 'cron', 'loop']) assert.ok(keeps.includes(word), word)
  assert.ok(keeps.includes('read again what it watched'))
})

test('a successor that stands down, or a hold with no flight in the air, tells no one to re-arm', () => {
  assert.ok(!held(world()).say('s-successor', 'hold', 'annulé').out.includes('Re-arm'))
  for (const flight of [null, { ...FLIGHT, landed: true }]) {
    const out = held(world(), flight).say('s-successor', 'hold', 'stop').out
    assert.ok(!out.includes('Re-arm'), out)
  }
})

test('hold with no succession in flight, or one that landed, closes and stands down no one', () => {
  for (const flight of [null, { ...FLIGHT, landed: true }]) {
    const out = held(world(), flight).say('s-successor', 'hold', 'stop').out
    assert.ok(!out.includes('close --tty') && !out.includes('stand down'), out)
  }
})

test('only release with his words lifts a hold', () => {
  const h = held(world(), null)
  assert.equal(h.say('s-a', 'hold').code, 2)
  assert.equal(h.say('s-a', 'hold', '   ').code, 2)
  assert.equal(h.hold(), undefined)
  h.say('s-a', 'hold', 'attends')
  assert.equal(h.say('s-a', 'release').code, 2)
  assert.equal(h.say('s-a', 'release', ' ').code, 2)
  assert.equal(h.hold()?.words, 'attends')
  assert.equal(h.say('s-a', 'release', 'vas-y, succède').code, 0)
  assert.equal(h.hold(), undefined)
})

test('a hold file that cannot be understood still holds', () => {
  assert.equal(parseHold('{ torn')?.words, '(unreadable record)')
  assert.equal(parseHold(''), undefined)
  assert.equal(parseHold(undefined), undefined)
})

test('a takeover from a predecessor under a hold takes nothing over: nothing printed, the reason and the stand-down said', () => {
  for (const flight of [null, FLIGHT]) {
    const w = world()
    const h = held(w, flight)
    h.say('s-predecessor', 'hold', 'pas de succession')
    assert.equal(w.run('--tty', '/dev/ttys009'), 3)
    assert.equal(w.text(), '')
    assert.ok(w.err.join('').includes('pas de succession') && w.err.join('').includes('stand down'))
  }
})

test('a hold leaves a wake from a pause and a takeover after the predecessor is gone to go on', () => {
  const woken = world()
  held(woken, null).say('s-a', 'hold', 'stop')
  assert.equal(woken.run(), 0)
  const after = world()
  held(after, { ...FLIGHT, landed: true }).say('s-a', 'hold', 'stop')
  assert.equal(after.run('--tty', '/dev/ttys009'), 0)
})

const flightRead = (w: ReturnType<typeof world>): Record<string, unknown> => JSON.parse(readFileSync(flightPath(w.state, NAME), 'utf8')) as Record<string, unknown>

test('hold marks the succession in flight cancelled, and a release does not resume that successor', () => {
  const w = world()
  const h = held(w)
  h.say('s-predecessor', 'hold', 'annulé')
  assert.deepEqual(flightRead(w)['cancelled'], { v: 1, words: 'annulé', at: '2026-11-15T10:00:00Z' })
  const released = h.say('s-predecessor', 'release', 'vas-y')
  assert.equal(h.hold(), undefined)
  assert.deepEqual(flightRead(w)['cancelled'], { v: 1, words: 'annulé', at: '2026-11-15T10:00:00Z' })
  assert.match(released.out, /\/dev\/ttys010 stays cancelled.*close --tty \/dev\/ttys010 --expect-title "Orch: belt"/)
  assert.equal(w.run('--tty', '/dev/ttys009'), 3)
  assert.equal(w.text(), '')
  const said = w.err.join('')
  assert.ok(said.includes('annulé') && said.includes('stand down'), said)
  assert.ok(!said.includes('succession.sh hold'), 'a released successor is never told to record the hold again')
})

test('a flight that landed is marked by no hold, and its release says nothing of a successor', () => {
  const w = world()
  const h = held(w, { ...FLIGHT, landed: true })
  h.say('s-predecessor', 'hold', 'stop')
  assert.equal(flightRead(w)['cancelled'], undefined)
  assert.ok(!h.say('s-predecessor', 'release', 'vas-y').out.includes('stays cancelled'))
})

test('hold and release with no --name, the line a session is given, record under the session\'s own orchestration', () => {
  const w = world()
  const config = join(dir, 'config')
  mkdirSync(join(config, 'sessions'), { recursive: true })
  writeFileSync(join(config, 'sessions', '11.json'), `{"sessionId":"s-own","name":"${NAME} [ab12cd]","updatedAt":5}`)
  const say = (session: string, ...argv: string[]): { code: number; err: string } => {
    const err: string[] = []
    const env = { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: session }
    const code = main(argv, env, { out: () => undefined, err: t => { err.push(t) } }, { cwd: dir, now: () => NOW })
    return { code, err: err.join('') }
  }
  assert.equal(say('s-own', 'hold', 'attends').code, 0)
  assert.equal(parseHold(readFileSync(holdPath(w.state, NAME), 'utf8'))?.words, 'attends')
  assert.equal(say('s-own', 'release', 'vas-y').code, 0)
  assert.equal(existsSync(holdPath(w.state, NAME)), false)
  const outside = say('s-nobody', 'hold', 'attends')
  assert.equal(outside.code, 2)
  assert.match(outside.err, /this session is no orchestration/)
  assert.equal(existsSync(holdPath(w.state, NAME)), false)
})

test('his words reach the line the other session runs with nothing a shell would read in them', () => {
  const out = held(world()).say('s-successor', 'hold', 'stop "now" `id` $(rm -rf x) \\o/').out
  assert.ok(out.includes('run `succession.sh hold "stop \'now\' \'id\' \'(rm -rf x) \'o/"` from your skill\'s scripts'), out)
})

test('a flight landed on another tty than the takeover\'s leaves the hold refusing', () => {
  const w = world()
  held(w, { ...FLIGHT, from: '/dev/ttys001', landed: true }).say('s-a', 'hold', 'stop')
  assert.equal(w.run('--tty', '/dev/ttys009'), 3)
  assert.equal(w.text(), '')
})

// Seen 2026-12-01: 27 open rows printed whole made 20,065 of a takeover brief's 28,383 characters.
test('an open row prints on one short line: label, blocker and note cut, the verdict its result at its head; the row stays whole for its owners', () => {
  const label = `LONG: ${'l'.repeat(300)}`
  const blocker = `measure ${'b'.repeat(300)}`
  const note = `judged ${'n'.repeat(150)}`
  const review = { verdict: { result: 'pass', head: 'abcdef1234', words: 'r1 at abcdef1: every mutant falls', findings: '/x/review-index.md' } }
  const [row] = openRows([{ id: 9, label, state: 'open', blocker, agent: 'Agent: long', note, review }])
  assert.ok((row?.line.length ?? 0) <= 360, `line of ${row?.line.length}`)
  assert.match(row?.line ?? '', /^open=9 label=LONG: l+… blocker=measure b+… agent=Agent: long note=judged n+… verdict=pass@abcdef1$/)
  assert.equal(row?.label, label)
  assert.equal(row?.blocker, blocker)
  assert.equal(row?.note, note)
  assert.match(ownersOf({ rows: row === undefined ? [] : [row], prs: [], agents: [], questions: [] }, () => 'standing')[0] ?? '', /^.+ \(9\): blocked: measure b{40,60}…$/)
  assert.ok(openLine({ id: 9, label, state: 'open', review }).endsWith('— r1 at abcdef1: every mutant falls — findings=/x/review-index.md'), 'the record\'s own summary keeps the verdict whole')
})
