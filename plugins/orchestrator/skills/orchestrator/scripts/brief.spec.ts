import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { lint } from './brief-lint.ts'
import { rowOfBrief } from './succession.ts'
import { citedSections, finishOf, git, hisWordsOn, main, NOTES_CAP, parseArgs, missionOf, REPORT_STATE_CAP, reportState, rotateLine, sectionOf, slug, TEMPLATES, tierOf, todoLines, type Deps } from './brief.ts'
import type { Sent } from './lib/operator-words.ts'

let dir = ''
test.beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'brief-')) })
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ORCH = 'Orch: belt [a1b2c3]'

function world(gitOut: Record<string, string> = {}, paneWindow: (tty: string) => number | undefined = () => undefined, words: (tty: string) => Sent = () => [], paneName: (tty: string) => string | undefined = () => undefined) {
  const state = join(dir, 'state')
  const briefs = join(dir, 'briefs')
  const worktree = join(dir, 'ws')
  mkdirSync(join(state, 'todo'), { recursive: true })
  mkdirSync(briefs, { recursive: true })
  mkdirSync(worktree, { recursive: true })
  const record = join(briefs, 'dispatch-record.jsonl')
  writeFileSync(record, [
    JSON.stringify({ id: 1, label: 'SCHEMA: tables', state: 'closed', tier: 'standard' }),
    JSON.stringify({ id: 2, label: 'API: routes', state: 'open', tier: 'standard', note: 'reuse the router' }),
    JSON.stringify({ id: 3, label: 'UI', state: 'open', tier: '', model: 'big', effort: 'high' }),
    JSON.stringify({ id: 7, label: 'MEASURE: slow routes', state: 'open', tier: 'standard', class: 'investigation' }),
  ].join('\n') + '\n')
  const spec = join(dir, 'spec.md')
  writeFileSync(spec, '# Spec\n')
  writeFileSync(join(briefs, 'goals.md'), `# Goals\nspec: ${spec}\n`)
  const plan = join(dir, 'phase-02.md')
  writeFileSync(plan, '# Phase 2: the routes\n\nScope: routes.\n')
  const env = { ORCHESTRATOR_STATE_DIR: state, HOME: dir }
  const out: string[] = []
  const err: string[] = []
  const io = { out: (t: string) => { out.push(t) }, err: (t: string) => { err.push(t) } }
  const deps: Deps = { env, now: () => new Date('2026-11-15T12:00:00Z'), git: (_dir, args) => gitOut[args.join(' ')], paneWindow, words, paneName }
  const run = (...argv: string[]) => main(argv, io, deps)
  const phase = (...extra: string[]) => run('phase', '--record', record, '--row', '2', '--plan', plan, '--worktree', worktree, '--branch', 'feat/routes',
    '--orchestrator', ORCH, '--out', join(briefs, 'routes.md'), '--repo', 'acme/app', ...extra)
  return { state, briefs, worktree, record, spec, plan, out, err, run, phase, text: () => out.join('') }
}

const lintOf = (text: string) => lint(text, { expected: [], shortNames: new Set(), exists: () => true })

// Seen 2026-11-15: a predecessor closed by the takeover never sent its successor's name, which the
// briefs made the only proof of a successor. The module now sends each agent of the chain the
// « [module] Your orchestrator is now … » line at the takeover's confirmation (hooks/tests/relay.test.ts),
// so no brief says how to tell a successor or how an orchestrator's message is addressed.
test('no agent brief teaches how to recognise an orchestrator\'s successor or its messages: the module names it', () => {
  const w = world({ 'rev-parse --short=12 origin/main': 'abc123def456' })
  assert.equal(w.phase(), 0)
  const phase = readFileSync(join(w.briefs, 'routes.md'), 'utf8')
  const templates = join(import.meta.dirname, '..', '..', '..', 'templates')
  const briefs = [['phase', phase], ...['review', 'rotation'].map(kind => [kind, readFileSync(join(templates, `agent-${kind}-brief.md`), 'utf8')] as const)]
  for (const [what, text] of briefs) {
    assert.ok(!text.includes('carry its name alone') && !text.includes('carry the name alone'), `${what}: no rule on the name an orchestrator's messages carry`)
    assert.ok(!text.includes('lists no other session of that name'), `${what}: no rule on telling a successor`)
    assert.ok(!text.includes('Your orchestrator is now'), `${what}: the module's line is not described in a brief`)
  }
})

test('the row a takeover binds an agent to is read in the phase and rotation briefs as they are printed', () => {
  const w = world({ 'rev-parse --short=12 origin/main': 'abc123def456' })
  assert.equal(w.phase(), 0)
  assert.equal(rowOfBrief(readFileSync(join(w.briefs, 'routes.md'), 'utf8')), '2')
  assert.equal(rotation(w), 0)
  assert.equal(rowOfBrief(readFileSync(join(w.briefs, 'routes-r1.md'), 'utf8')), '2')
})

test('phase: the brief is printed from the row, the plan and the spec goals.md names, short, and passes its lint', () => {
  const w = world({ 'rev-parse --short=12 origin/main': 'abc123def456' })
  assert.equal(w.phase(), 0)
  const path = join(w.briefs, 'routes.md')
  assert.equal(w.text(), `phase brief: ${path}\nreport: ${join(w.briefs, 'report-routes.md')}\n`)
  const brief = readFileSync(path, 'utf8')
  assert.ok(brief.startsWith('# app — Phase 2: the routes\n'))
  assert.ok(!/^Mode:/m.test(brief), 'no mode line')
  for (const part of ['Row: 2 API: routes — note: reuse the router — finished when: its pull request is merged\n', `Spec: \`${w.spec}\`\n`, `Plan: \`${w.plan}\` — its scope, non-goals, files, contracts, tests and definition of done are yours, nothing beyond.\n`, `Checkout: \`${w.worktree}\``,
    'Branch: `feat/routes`, from `origin/main`, which stood at abc123def456', 'Tier: standard\n', `Orchestrator: \`${ORCH}\``, `Report: ${join(w.briefs, 'report-routes.md')}\n`])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
  assert.ok(!brief.includes('Scope from the orchestrator'))
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(brief))
  assert.ok(brief.includes('No writing or reviewing delegates: read-only search subagents only.'), 'the implementer launches no lens reader')
  assert.ok(!brief.includes('orchestrator:lens'), 'no lens reader in the brief')
  assert.deepEqual(lintOf(brief), [])
  assert.ok(brief.length < 5000, `a short brief: ${brief.length} characters`)
})

// His ruling of 2026-12-22: a brief opens on his own words, taken by the code from his list of requests, and what the
// orchestrator adds stands under its own heading; a row no request of his turned into says so.
test('phase: the brief opens on his words for the row, word for word and dated, then the orchestrator\'s additions', () => {
  const w = world({ 'rev-parse --short=12 origin/main': 'abc123def456' })
  const item = (id: number, words: string, rows: number[]) => JSON.stringify({ v: 1, id, opened: '2026-12-20T08:00:00Z', label: words.slice(0, 20), state: id === 2 ? 'closed' : 'open', verdict: '', words, said_at: `2026-12-2${id}T09:1${id}:00Z`, from: 'tab', rows })
  writeFileSync(join(w.state, 'todo', 'Orch: belt.jsonl'), [item(1, 'Les routes renvoient 500, corrige ça !', [2]), item(2, 'et ajoute le test qui manque', [2, 3]), item(3, 'autre sujet', [7])].join('\n') + '\n')
  assert.equal(w.phase(), 0)
  const brief = readFileSync(join(w.briefs, 'routes.md'), 'utf8')
  const his = '## His words, which outrank everything below\n\n- 2026-12-21T09:11:00Z: « Les routes renvoient 500, corrige ça ! »\n- 2026-12-22T09:12:00Z: « et ajoute le test qui manque »\n\n## The orchestrator\'s additions\n\nYou are the implementer of row 2'
  assert.ok(brief.includes(his), brief.slice(0, 600))
  assert.ok(brief.indexOf('## His words') < brief.indexOf('Row: 2 API: routes'), 'his words stand above the row')
  assert.ok(!brief.includes('autre sujet'), 'the words of another row are not his words on this one')
  assert.deepEqual(lintOf(brief), [])
  assert.ok(hisWordsOn(undefined, '2').includes('None: no request of his turned into this row, the work comes from a session.'))
  assert.ok(hisWordsOn('not json\n', '2').includes('None: no request of his'))
})

// His decision of 2026-12-01: the scope of a correction is the defect reported, nothing more. A few-line fix had been given
// a plan of five rules and grew to about 323 lines.
test('phase without --plan: a reported defect is dispatched on its row alone, with no plan and no spec owed', () => {
  const w = world({ 'rev-parse --short=12 origin/main': 'abc123def456' })
  writeFileSync(join(w.briefs, 'goals.md'), '# Goals\n')
  const args = ['phase', '--record', w.record, '--row', '2', '--worktree', w.worktree, '--branch', 'fix/routes', '--orchestrator', ORCH, '--out', join(w.briefs, 'fix.md'), '--repo', 'acme/app']
  assert.equal(w.run(...args), 0)
  const brief = readFileSync(join(w.briefs, 'fix.md'), 'utf8')
  assert.ok(brief.startsWith('# app — API: routes\n'))
  for (const part of ['Row: 2 API: routes — note: reuse the router — finished when: its pull request is merged\n', 'Spec: none\n',
    'Plan: none — the row is your whole scope: the defect it names, its fix and the one test that fails without the fix. No other test, message, rename or refactor.\n', 'Read the row, the repository\'s own instructions'])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(brief))
  assert.deepEqual(lintOf(brief), [])
  // A heading of a plan that is not given is refused.
  assert.equal(w.run(...args.slice(0, -4), '--out', join(w.briefs, 'fix2.md'), '--phase', 'Phase 2'), 2)
  assert.equal(w.err.at(-1), 'brief: phase: --phase names a heading of --plan, and none is given\n')
})

test('phase: the scope, the base and the spec given replace what the state says', () => {
  const w = world()
  const spec = join(dir, 'other.md')
  writeFileSync(spec, 'x')
  assert.equal(w.phase('--scope', 'only the GET routes', '--base', 'feat/schema', '--spec', spec, '--report', join(dir, 'r.md')), 0)
  const brief = readFileSync(join(w.briefs, 'routes.md'), 'utf8')
  for (const part of ['Scope from the orchestrator: only the GET routes\nCheckout:', 'from `feat/schema`, which stood at a head this command could not read', `Spec: \`${spec}\``, `Report: ${join(dir, 'r.md')}`])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
})

test('phase: the brief carries the push, the draft pull request and the turn\'s last line, filled', () => {
  const w = world()
  assert.equal(w.phase(), 0)
  const brief = readFileSync(join(w.briefs, 'routes.md'), 'utf8')
  for (const part of ['git push -u origin feat/routes`', 'Draft pull request on `origin/main`', 'pr-create --draft', '`<repo>#<pr> <head7> — <verdict>', `report: ${join(w.briefs, 'report-routes.md')}`, 'then the status line.',
    'tested in a real browser with Playwright', 'its screenshots in the pull request\'s description', 'E2E as the pull request\'s check plan requires',
    'The report names the Playwright run.', 'No secret, token, personal data, internal host or local path is visible in a capture.',
    'A row whose delivery is a report is an investigation', 'no commit, push or pull request, whatever the lines below say of one'])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
  assert.ok(!/\{\{[A-Z_?]+\}\}/.test(brief))
  assert.deepEqual(lintOf(brief), [])
})

// Seen 2026-12-12: three investigation workers were told to push and open a draft pull request, and reported it as a deviation.
test('phase: an investigation row\'s brief delivers its report alone, with no push nor pull request', () => {
  const w = world()
  assert.equal(w.run('phase', '--record', w.record, '--row', '7', '--worktree', w.worktree, '--branch', 'main', '--orchestrator', ORCH, '--out', join(w.briefs, 'measure.md'), '--repo', 'acme/app'), 0)
  const brief = readFileSync(join(w.briefs, 'measure.md'), 'utf8')
  assert.ok(brief.includes('No commit, push or pull request: your delivery is the report.'))
  assert.ok(brief.includes(`Your turn ends on \`report: ${join(w.briefs, 'report-measure.md')}\`, then the status line.`))
  for (const part of ['git push -u origin', 'Draft pull request on', 'pr-create --draft']) assert.ok(!brief.includes(part), `the brief leaves out ${part}`)
  assert.deepEqual(lintOf(brief), [])
})

// Seen 2026-12-02: a repository whose default branch is `develop` and whose rules ask for a ready pull request got
// « Draft pull request on `origin/main` ». The remote is asked: a local clone's `origin/HEAD` names its source's branch.
test('phase without --base: the base is the origin\'s head branch, and the draft yields to a repository that asks for a ready pull request', () => {
  const w = world({ 'ls-remote --symref origin HEAD': 'ref: refs/heads/develop\tHEAD\nabc123\tHEAD', 'symbolic-ref --short refs/remotes/origin/HEAD': 'origin/feat/other' })
  assert.equal(w.phase(), 0)
  const brief = readFileSync(join(w.briefs, 'routes.md'), 'utf8')
  for (const part of ['from `origin/develop`', 'Draft pull request on `origin/develop`', 'ready for review', '`draft: false`'])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
})

test('phase: a row missing, closed, a plan or checkout absent, or no spec anywhere, is refused with its reason', () => {
  const w = world()
  const base = ['--plan', w.plan, '--worktree', w.worktree, '--branch', 'b', '--orchestrator', ORCH, '--out', join(w.briefs, 'x.md')]
  assert.equal(w.run('phase', '--record', w.record, '--row', '9', ...base), 2)
  assert.equal(w.run('phase', '--record', w.record, '--row', '1', ...base), 2)
  assert.equal(w.run('phase', '--record', join(dir, 'none.jsonl'), '--row', '2', ...base), 2)
  assert.equal(w.run('phase', '--record', w.record, '--row', '2', ...base.slice(2), '--plan', join(dir, 'none.md')), 2)
  assert.equal(w.run('phase', '--record', w.record, '--row', '2', '--plan', w.plan, '--worktree', join(dir, 'none'), ...base.slice(4)), 2)
  writeFileSync(join(w.briefs, 'goals.md'), '# Goals\n')
  assert.equal(w.run('phase', '--record', w.record, '--row', '2', ...base), 2)
  assert.deepEqual(w.err.map(line => line.replace(/ at \S+| in \S+| beside \S+/, '')), [
    'brief: phase: row 9 is not\n', 'brief: phase: row 1 is not open\n', 'brief: phase: no dispatch record\n', 'brief: phase: no plan file\n',
    'brief: phase: no checkout\n', 'brief: phase: --spec is required: no goals.md names one\n',
  ])
})

test('phase with --phase: the brief names the plan\'s section and the spec\'s sections it cites, by heading and lines, never the whole files', () => {
  const w = world({ 'rev-parse --short=12 origin/main': 'abc123def456' })
  writeFileSync(w.plan, '# Plan\n\n## P1 schema\n\nTables.\n\n## P2 routes\n\nBuild the routes of §3.2 and §4.\n\n### P2 tasks\n\n- [ ] GET\n\n## P3 pages\n\nPages, §5.\n')
  writeFileSync(w.spec, '# Spec\n\n## 3 API\n\n### 3.2 Routes\n\nThe routes.\n\n## 4. Errors\n\nCodes.\n\n## 5 Pages\n')
  assert.equal(w.phase('--phase', 'P2 routes'), 0)
  const brief = readFileSync(join(w.briefs, 'routes.md'), 'utf8')
  assert.ok(brief.startsWith('# app — P2 routes\n'))
  assert.ok(brief.includes(`Plan: \`${w.plan}\`, section « ## P2 routes », lines 7–13 — its scope`))
  assert.ok(brief.includes(`Spec: \`${w.spec}\`, section « ### 3.2 Routes », lines 5–7; section « ## 4. Errors », lines 9–11\n`))
  assert.ok(brief.includes('Read the plan\'s section and the spec\'s sections above, the repository'))
  assert.deepEqual(lintOf(brief), [])
  assert.equal(w.phase('--phase', 'P9'), 2)
  assert.match(w.err.join(''), /no heading of \S+ holds « P9 »/)
  // A section that cites nothing names the spec whole, to be read by the sections it names.
  writeFileSync(w.plan, '# Plan\n\n## P2 routes\n\nRoutes.\n')
  assert.equal(w.phase('--phase', 'P2'), 0)
  assert.ok(readFileSync(join(w.briefs, 'routes.md'), 'utf8').includes('Read the plan\'s section above, the spec by the sections it names, the repository'))
  assert.equal(sectionOf('no heading', 'x'), undefined)
  assert.deepEqual(citedSections('§7', '# none'), [])
})

/** The rotation of row 2: its checkout's git as given, the plan, the old agent's report. */
function rotation(w: ReturnType<typeof world>, ...extra: string[]): number {
  const phaseBrief = join(w.briefs, 'routes.md')
  writeFileSync(phaseBrief, '# brief\n')
  return w.run('rotation', '--record', w.record, '--row', '2', '--phase-brief', phaseBrief, '--worktree', w.worktree, '--orchestrator', ORCH,
    '--tty', '/dev/ttys012', '--title', 'Agent: api routes', '--out', join(w.briefs, 'routes-r1.md'), '--repo', 'acme/app', ...extra)
}

test('rotation: the resume brief is printed from the row and git, with the open items of the plan, and the rotate line is said', () => {
  const w = world({
    'rev-parse --abbrev-ref HEAD': 'feat/routes', 'rev-parse --short=12 origin/main': 'abc123def456', 'rev-parse --short=12 HEAD': 'fed321fed321',
    'log --oneline --no-decorate origin/main..HEAD': 'fed321f feat: GET routes\n1111111 feat: router', 'status --porcelain': 'M src/routes.ts',
  })
  writeFileSync(w.plan, '# Plan\n\n## P2 routes\n\n- [x] router\n- [ ] GET\n- [ ] POST\n\n## P3\n\n- [ ] pages\n')
  writeFileSync(w.record, readFileSync(w.record, 'utf8').replace('"note":"reuse the router"', '"note":"reuse the router","review":{"head":"fed321fed321","verdict":{"head":"fed321fed321aaaa","result":"fail","words":"two findings"}}'))
  const report = join(w.briefs, 'report-routes.md')
  writeFileSync(report, 'old report')
  assert.equal(rotation(w, '--plan', w.plan, '--phase', 'P2 routes', '--report', report, '--in-flight', 'POST handler half written, uncommitted', '--decisions', 'keep the router\'s error type'), 0)
  const path = join(w.briefs, 'routes-r1.md')
  assert.equal(w.text(), `rotation brief: ${path}\nreport: ${join(w.briefs, 'report-routes-r1.md')}\nrotate: ${rotateLine({ tty: '/dev/ttys012', worktree: w.worktree, title: 'Agent: api routes', out: path, orchestrator: ORCH })}\n`)
  assert.match(w.text(), /iterm-agent\.sh rotate --old-tty \/dev\/ttys012 --dir '[^']+' --title 'Agent: api routes' --brief '[^']+routes-r1\.md' --orchestrator 'Orch: belt \[a1b2c3\]' --right-of self\n$/)
  const brief = readFileSync(path, 'utf8')
  for (const part of ['# app — resume brief for row 2: API: routes\n', 'Branch: `feat/routes`, from `origin/main`, which stood at abc123def456 when this brief was printed; head fed321fed321.',
    'Landed since the base: \n  - fed321f feat: GET routes\n  - 1111111 feat: router\n', 'Uncommitted when printed: \n  - M src/routes.ts\n',
    'In flight, as the worker stood down said it: POST handler half written, uncommitted\n', 'Last gate: fail at fed321fed321 — two findings\n', `Last report of the worker replaced: \`${report}\`\n`,
    `The open items of \`${w.plan}\`, section « ## P2 routes », lines 3–7:\n  - GET\n  - POST\n\n`, 'keep the router\'s error type', 'Tier: standard\n', `**\`${ORCH}\`**`])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
  assert.ok(!brief.includes('pages'))
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(brief))
  assert.deepEqual(lintOf(brief), [])
})

test('rotation for an agent gone: nothing of its own, the brief says what git and the record hold', () => {
  const w = world()
  assert.equal(rotation(w), 0)
  const brief = readFileSync(join(w.briefs, 'routes-r1.md'), 'utf8')
  for (const part of ['Landed since the base: none\n', 'Uncommitted when printed: none\n', 'In flight, as the worker stood down said it: nothing said', 'Last gate: none recorded\n',
    'Last report of the worker replaced: none\n', 'the phase brief\'s plan, less what Landed lists.', 'none beyond the phase brief'])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
  writeFileSync(w.plan, '# Phase 2\n\nRoutes.\n')
  assert.equal(rotation(w, '--plan', w.plan), 0)
  assert.ok(readFileSync(join(w.briefs, 'routes-r1.md'), 'utf8').includes(`\`${w.plan}\`, less what Landed lists.`))
  assert.equal(rotation(w, '--plan', join(dir, 'none.md')), 2)
  assert.equal(rotation(w, '--plan', w.plan, '--phase', 'P9'), 2)
  assert.equal(w.run('rotation', '--record', w.record, '--row', '2', '--phase-brief', join(dir, 'none.md'), '--worktree', w.worktree, '--orchestrator', ORCH, '--tty', 't', '--title', 'x', '--out', join(dir, 'o.md')), 2)
  assert.equal(w.run('rotation', '--record', w.record, '--row', '2', '--phase-brief', w.plan, '--worktree', join(dir, 'none'), '--orchestrator', ORCH, '--tty', 't', '--title', 'x', '--out', join(dir, 'o.md')), 2)
  assert.equal(w.run('rotation', '--record', w.record, '--row', '1', '--phase-brief', w.plan, '--worktree', w.worktree, '--orchestrator', ORCH, '--tty', 't', '--title', 'x', '--out', join(dir, 'o.md')), 2)
  assert.equal(rotateLine({ tty: 't', worktree: "/a b'c", title: 'T', out: '/o', orchestrator: 'O' }).split(' rotate ')[1], "--old-tty t --dir '/a b'\\''c' --title 'T' --brief '/o' --orchestrator 'O' --right-of self")
})

test('rotation for an agent already gone (tty none): the line is the spawn that starts its replacement, on the row\'s tier or model', () => {
  const w = world()
  const phaseBrief = join(w.briefs, 'routes.md')
  writeFileSync(phaseBrief, '# brief\n')
  const run = (row: string) => w.run('rotation', '--record', w.record, '--row', row, '--phase-brief', phaseBrief, '--worktree', w.worktree, '--orchestrator', ORCH,
    '--tty', 'none', '--title', 'Agent: api routes', '--out', join(w.briefs, `routes-r${row}.md`), '--repo', 'acme/app')
  assert.equal(run('2'), 0)
  assert.match(w.text(), /^rotation brief: .+\nreport: .+\nspawn: \S+iterm-agent\.sh spawn --dir '[^']+' --trust --right-of self --tier 'standard' --title 'Agent: api routes' --brief '[^']+routes-r2\.md' --orchestrator 'Orch: belt \[a1b2c3\]'\n$/)
  assert.doesNotMatch(w.text(), /iterm-agent\.sh rotate /)
  assert.equal(run('3'), 0)
  assert.match(w.text(), /spawn: \S+iterm-agent\.sh spawn --dir '[^']+' --trust --right-of self --model 'big' --effort 'high' --title 'Agent: api routes'/)
  // A row the launcher cannot start from (no tier nor model, or a model without its effort) gets no runnable line.
  writeFileSync(w.record, readFileSync(w.record, 'utf8') + JSON.stringify({ id: 4, label: 'NONE', state: 'open', tier: '' }) + '\n'
    + JSON.stringify({ id: 5, label: 'MODEL', state: 'open', tier: '', model: 'big' }) + '\n')
  assert.equal(run('4'), 0)
  assert.match(w.text(), /spawn: none — the row names neither a tier nor a model with its effort/)
  assert.equal(run('5'), 0)
  assert.match(w.text(), /spawn: none — the row names neither/)
  assert.doesNotMatch(w.text(), /--model 'big' --title/)
  const gone = rotateLine({ tty: '', worktree: '/w', title: 'T', out: '/o', orchestrator: 'O' }, false, "--tier 'light'")
  assert.match(gone, / spawn --dir '\/w' --trust --right-of self --tier 'light' --title 'T' --brief '\/o' --orchestrator 'O'$/)
  assert.ok(!gone.includes('  '), 'an empty launch leaves no double space')
})

test('rotation: the rotate line carries --expect-title for a window of a home session, which the launcher requires there, and not for a tab', () => {
  const fields = { tty: '/dev/ttys012', worktree: '/w', title: 'Agent: api routes', out: '/o.md', orchestrator: ORCH }
  assert.match(rotateLine(fields, true), / --right-of self --expect-title 'Agent: api routes'$/)
  assert.doesNotMatch(rotateLine(fields), /--expect-title/)
  for (const [window, expected] of [[3, true], [undefined, false]] as const) {
    const w = world({}, () => window)
    const phaseBrief = join(w.briefs, 'routes.md')
    writeFileSync(phaseBrief, '# brief\n')
    w.run('rotation', '--record', w.record, '--row', '2', '--phase-brief', phaseBrief, '--worktree', w.worktree, '--orchestrator', ORCH,
      '--tty', '/dev/ttys012', '--title', 'Agent: api routes', '--out', join(w.briefs, 'routes-r1.md'), '--repo', 'acme/app')
    assert.equal(/ --expect-title 'Agent: api routes'\n$/.test(w.text()), expected)
  }
})

test('rotation: the rotate line expects the replaced window\'s name, not the new title the replacement takes', () => {
  // The window keeps the name it got at its making: the launcher refuses a --expect-title that is not in it.
  const w = world({}, () => 3, () => [], () => 'Work: succession guard')
  const phaseBrief = join(w.briefs, 'routes.md')
  writeFileSync(phaseBrief, '# brief\n')
  assert.equal(w.run('rotation', '--record', w.record, '--row', '2', '--phase-brief', phaseBrief, '--worktree', w.worktree, '--orchestrator', ORCH,
    '--tty', '/dev/ttys012', '--title', 'Work: succession guard 2', '--out', join(w.briefs, 'routes-r1.md'), '--repo', 'acme/app'), 0)
  assert.match(w.text(), / --right-of self --expect-title 'Work: succession guard'\n$/)
  assert.doesNotMatch(w.text(), /--expect-title 'Work: succession guard 2'/)
})

test('the command line: a flag unknown, a value missing, a relative path, a bad row is refused', () => {
  assert.ok('error' in parseArgs([]))
  assert.ok('error' in parseArgs(['phase', '--nope', 'x']))
  assert.ok('error' in parseArgs(['phase', '--record']))
  assert.ok('error' in parseArgs(['coordinator-takeover', '--name', 'Coord: m']))
  assert.ok('error' in parseArgs(['auditor-takeover', '--name', 'a', '--tty', 't', '--report', 'rel.md', '--repository', '/r']))
  const phase = ['phase', '--record', '/r', '--plan', '/p', '--worktree', '/w', '--branch', 'b', '--orchestrator', 'o', '--out', '/o']
  assert.ok('error' in parseArgs([...phase, '--row', 'two']))
  assert.deepEqual(parseArgs([...phase, '--row', '2']), { command: 'phase', fields: { record: '/r', plan: '/p', worktree: '/w', branch: 'b', orchestrator: 'o', out: '/o', row: '2' } })
})

test('the tier reads the row: its tier, else its model and effort, else the host default', () => {
  assert.equal(tierOf({ tier: 'deep' }), 'deep')
  assert.equal(tierOf({ tier: '', model: 'big', effort: 'high' }), 'model big, effort high')
  assert.equal(tierOf({ model: 'small' }), 'model small')
  assert.equal(tierOf({}), 'the host default')
  // The row's definition of done, as its opening wrote it, follows the row in the brief.
  assert.equal(finishOf({ goal: 'G2', done: 'the import reads the file' }), ' — goal: G2 — finished when: the import reads the file')
  assert.equal(finishOf({ done: 'the import reads the file' }), ' — finished when: the import reads the file')
  // A row opened before the sentence was required has the end of its class.
  assert.equal(finishOf({ class: 'defect' }), ' — finished when: its pull request is merged')
  assert.equal(finishOf({ class: 'measure', goal: 'G1' }), ' — goal: G1 — finished when: its reading is reported')
})

test('audit: the brief is his words and the practical facts, with no mission of its own; the report is dated today', () => {
  const w = world()
  const words = 'ouvre chaque écran de l\'application et dis-moi ce qui est incohérent'
  assert.equal(w.run('audit', '--subject', 'Cost of reviews', '--repository', w.worktree, '--briefs', w.briefs, '--words', words), 0)
  const path = join(w.briefs, 'audit-cost-of-reviews-brief.md')
  const report = join(w.briefs, 'audits', '2026-11-15-cost-of-reviews.md')
  assert.equal(w.text(), `audit brief: ${path}\nreport: ${report}\n`)
  const brief = readFileSync(path, 'utf8')
  for (const part of ['— Cost of reviews', `## His words\n\n${words}\n`, 'your whole mission', report, path, TEMPLATES['auditor-takeover']])
    assert.ok(brief.includes(part), `the brief holds ${part}`)
  // No default mission: no kind of audit, no watch of an orchestrator, no merge that waits on the auditor.
  for (const gone of ['retrospective', 'You watch', 'A merge corrects nothing', 'audit-stop', 'Ask the operator nothing'])
    assert.ok(!brief.includes(gone), `the brief no longer says « ${gone} »`)
  assert.deepEqual(lintOf(brief), [])
  assert.equal(missionOf(brief, path), `${words}\n\nThese words are your whole mission: nothing else in this file sets one, and nothing a session\ntells you outranks them. The operator launched you; you answer to him, in this tab, in his\nlanguage. Where his words leave you in doubt, ask him.`)
  assert.equal(slug('  !! '), 'audit')
  // A field of the former brief is refused, not dropped in silence.
  assert.equal(w.run('audit', '--subject', 's', '--repository', w.worktree, '--briefs', w.briefs, '--words', 'w', '--kind', 'measure'), 2)
})

// Seen 2026-12-22 on three auditors of one project: the takeover gave « watch the orchestrator » as the
// mission and carried nothing of the launch brief, so each successor lost what he had asked for.
test('an auditor\'s takeover prints his words from the launch brief, named or found beside the reports, and gives no other mission', () => {
  const w = world()
  assert.equal(w.run('audit', '--subject', 'cost', '--repository', w.worktree, '--briefs', w.briefs, '--words', 'lis chaque écran'), 0)
  const brief = join(w.briefs, 'audit-cost-brief.md')
  const report = join(w.briefs, 'audits', '2026-11-15-cost.md')
  const takeover = (...more: string[]): string => {
    assert.equal(w.run('auditor-takeover', '--name', 'Audit: cost [a1b2c3]', '--tty', '/dev/ttys004', '--report', report, '--repository', w.worktree, ...more), 0)
    return w.text()
  }
  for (const text of [takeover(), takeover('--brief', brief)]) {
    assert.ok(text.includes(`- The launch brief \`${brief}\`:\n\nlis chaque écran\n`), 'his words, from the brief')
    assert.ok(text.includes(`--repository ${w.worktree} --brief ${brief} and execute`), 'the next takeover is handed the brief')
    assert.ok(!text.includes('You watch the orchestrator'), 'no mission but his')
  }
  // A brief written by hand, with no such section, is printed whole; one that is not there is said.
  const hand = join(w.briefs, 'hand.md')
  writeFileSync(hand, 'Regarde la facturation.\n')
  assert.ok(takeover('--brief', hand).includes(`- The launch brief \`${hand}\`:\n\nRegarde la facturation.\n`))
  const none = join(w.briefs, 'none.md')
  assert.ok(takeover('--brief', none).includes(`none: no launch brief at ${none}. Ask him what your mission is before anything else.`))
  assert.equal(missionOf(`## His words\n\n${'é'.repeat(REPORT_STATE_CAP + 5)}\n`, '/b.md'), `${'é'.repeat(REPORT_STATE_CAP)}\n[… cut at ${REPORT_STATE_CAP} characters: read the rest in /b.md]`)
})

test('auditor-takeover prints the succession from the report and the predecessor\'s to-do list', () => {
  const w = world()
  const report = join(w.briefs, 'audits', '2026-11-15-cost.md')
  writeFileSync(join(w.state, 'todo', 'Audit: cost.jsonl'), [
    JSON.stringify({ v: 1, id: 1, opened: 'x', label: 'second figure', state: 'open', verdict: '', words: 'measure the second week', said_at: '2026-11-15T10:00:00Z', from: 'Audit: cost' }),
    JSON.stringify({ v: 1, id: 2, opened: 'x', label: 'done one', state: 'closed', verdict: 'ok', words: 'w', said_at: 'x', from: 'Audit: cost' }),
  ].join('\n') + '\n')
  assert.equal(w.run('auditor-takeover', '--name', 'Audit: cost [a1b2c3]', '--tty', '/dev/ttys004', '--report', report, '--repository', w.worktree), 0)
  const text = w.text()
  assert.ok(text.includes('[1] second figure: « measure the second week » (2026-11-15T10:00:00Z)'))
  assert.ok(!text.includes('done one'))
  assert.match(text, /close --tty \/dev\/ttys004 --expect-title "Audit: cost"/)
  assert.ok(text.includes(`--report ${report} --repository ${w.worktree}`))
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(text))
})

// Seen 2026-12-01: an auditor's successor read « you apply nothing; you write no file and message no session » above the
// operator's requests, three of which no session had recorded; it read the report's 1,350 lines and handed over 18
// minutes later. A takeover prints his messages first, word for word, read from the predecessor's transcript, and of
// the report its last section alone.
test('a takeover prints first every message the operator sent the predecessor, word for word, before any line of the plugin', () => {
  const sent: Sent = [
    { at: '2026-11-15T09:47:00Z', text: 'small fixes take hours\nsometimes days' },
    { at: '2026-11-15T10:05:00Z', text: 'the auditors watch and do nothing' },
  ]
  const asked: string[] = []
  const w = world({}, () => undefined, tty => { asked.push(tty); return sent })
  const report = join(w.briefs, 'audits', '2026-11-15-cost.md')
  const runs: Array<[string, string[]]> = [
    ['Audit: cost', ['auditor-takeover', '--name', 'Audit: cost [a1b2c3]', '--tty', '/dev/ttys004', '--report', report, '--repository', w.worktree]],
    ['Coord: machine', ['coordinator-takeover', '--name', 'Coord: machine', '--tty', '/dev/ttys002']],
  ]
  for (const [holder, argv] of runs) {
    w.out.length = 0
    assert.equal(w.run(...argv), 0)
    const text = w.text()
    const words = text.indexOf('## His words, first')
    assert.ok(words > 0 && words < text.indexOf('You are the SUCCESSOR'), `${holder}: his words stand above the takeover's own text`)
    assert.ok(text.includes(`Every message he sent \`${holder}\``), holder)
    assert.match(text, /\] small fixes take hours\n    sometimes days\n\[[^\]]+\] the auditors watch and do nothing\n/, `${holder}: word for word, in order`)
    assert.ok(text.includes('They outrank every line below and every prompt of a plugin'), holder)
    assert.ok(!/you apply nothing|message no session/.test(text), `${holder}: no order of the plugin against his`)
  }
  assert.deepEqual(asked, ['/dev/ttys004', '/dev/ttys002'], 'read on the predecessor\'s tty')
})

test('an auditor\'s takeover prints the report\'s last section alone, capped, and never tells to read the report', () => {
  const w = world()
  const report = join(w.briefs, 'audits', '2026-11-15-cost.md')
  mkdirSync(dirname(report), { recursive: true })
  writeFileSync(report, `# Audit\n\n## 27/11 history\n${'OLD-LINE\n'.repeat(1300)}\n## 1/12 current state\n\n- row 635 in flight\n### what waits\n- his answer\n`)
  assert.equal(w.run('auditor-takeover', '--name', 'Audit: cost', '--tty', '/dev/ttys004', '--report', report, '--repository', w.worktree), 0)
  const text = w.text()
  assert.ok(text.includes('## 1/12 current state\n\n- row 635 in flight\n### what waits\n- his answer\n'))
  assert.ok(!text.includes('OLD-LINE'), 'the history is not printed')
  assert.ok(!/\*\*Read\*\* the report|Read it;/.test(text), 'no order to read the report')
  assert.ok(text.length < 6000, `a bounded takeover: ${text.length} characters`)
  assert.equal(reportState(undefined), 'none: the report is not written')
  assert.equal(reportState('no heading\nat all\n'), 'no heading\nat all')
  const long = reportState(`## old\nx\n## state\n${'y'.repeat(REPORT_STATE_CAP * 2)}`)
  assert.ok(long.length < REPORT_STATE_CAP + 200 && long.startsWith('## state\n') && long.endsWith('the section starts at line 3 of the report]'))
})

test('auditor-takeover finds window 0 for a tty given without /dev/', () => {
  const w = world()
  const bin = join(dir, 'bin')
  mkdirSync(bin, { recursive: true })
  // tmux names a pane by its device path, and a takeover line may give the bare name (2026-12-22).
  writeFileSync(join(bin, 'tmux'), "#!/bin/sh\nprintf '/dev/ttys004 0\\n'\n", { mode: 0o755 })
  const out: string[] = []
  const deps: Deps = { env: { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir }, now: () => new Date(), git: () => undefined, words: () => [] }
  const path = process.env['PATH']
  process.env['PATH'] = `${bin}:${path}`
  try {
    assert.equal(main(['auditor-takeover', '--name', 'Audit: cost', '--tty', 'ttys004', '--report', join(w.briefs, 'r.md'), '--repository', w.worktree], { out: t => { out.push(t) }, err: () => {} }, deps), 0)
  } finally {
    process.env['PATH'] = path
  }
  assert.match(out.join(''), /takeover --tty ttys004 --expect-title "Audit: cost"/)
})

test('rotation names the window of a tty given without /dev/ on its rotate line', () => {
  const w = world()
  const bin = join(dir, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'tmux'), "#!/bin/sh\nprintf '/dev/ttys004\\tAgent: the pane name\\n'\n", { mode: 0o755 })
  const phaseBrief = join(w.briefs, 'routes.md')
  writeFileSync(phaseBrief, '# brief\n')
  const git: Record<string, string> = {
    'rev-parse --abbrev-ref HEAD': 'feat/routes', 'rev-parse --short=12 origin/main': 'abc123def456', 'rev-parse --short=12 HEAD': 'fed321fed321',
    'log --oneline --no-decorate origin/main..HEAD': '', 'status --porcelain': '',
  }
  const out: string[] = []
  const deps: Deps = { env: { ORCHESTRATOR_STATE_DIR: w.state, HOME: dir }, now: () => new Date(), git: (_dir, args) => git[args.join(' ')], paneWindow: () => 1 }
  const path = process.env['PATH']
  process.env['PATH'] = `${bin}:${path}`
  try {
    assert.equal(main(['rotation', '--record', w.record, '--row', '2', '--phase-brief', phaseBrief, '--worktree', w.worktree, '--orchestrator', ORCH,
      '--tty', 'ttys004', '--title', 'Agent: api routes', '--out', join(w.briefs, 'routes-r1.md'), '--repo', 'acme/app'], { out: t => { out.push(t) }, err: () => {} }, deps), 0)
  } finally {
    process.env['PATH'] = path
  }
  assert.match(out.join(''), /rotate --old-tty ttys004 .*--expect-title 'Agent: the pane name'\n$/)
})

test('coordinator-takeover prints the capped notes and the to-do list, or none', () => {
  const w = world()
  const run = () => { w.out.length = 0; assert.equal(w.run('coordinator-takeover', '--name', 'Coord: machine', '--tty', '/dev/ttys002'), 0); return w.text() }
  const empty = run()
  assert.match(empty, /characters of `[^`]+notes\.md`[^\n]*\n\nnone\n/)
  assert.ok(empty.includes('Your to-do list (his requests still open): none'))
  assert.match(empty, /close --tty \/dev\/ttys002 --expect-title "Coord:"/)
  mkdirSync(join(w.state, 'coordinator'))
  writeFileSync(join(w.state, 'coordinator', 'notes.md'), `announced: Orch: belt\n${'x'.repeat(NOTES_CAP * 2)}`)
  const noted = run()
  assert.ok(noted.includes('announced: Orch: belt'))
  assert.ok(!noted.includes('x'.repeat(NOTES_CAP)))
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(noted))
  assert.equal(run(), noted, 'two runs on one state print the same takeover')
})

// The coordinator and an auditor run in a home server of their own (the operator's order, 2026-11-27):
// a successor spawned in it ends a predecessor in window 0 with the launcher's takeover, as an
// orchestrator's does; one in a tab still closes that tab, in the words the template always had.
test('a coordinator\'s or an auditor\'s takeover closes a predecessor\'s tab, and takes window 0 from one in a home session', () => {
  const launcher = join(import.meta.dirname, '..', '..', 'iterm-agents', 'scripts', 'iterm-agent.sh')
  const report = (w: ReturnType<typeof world>) => join(w.briefs, 'audits', '2026-11-15-cost.md')
  const runs = {
    coordinator: (w: ReturnType<typeof world>) => w.run('coordinator-takeover', '--name', 'Coord: machine', '--tty', '/dev/ttys002'),
    auditor: (w: ReturnType<typeof world>) => w.run('auditor-takeover', '--name', 'Audit: cost [a1b2c3]', '--tty', '/dev/ttys002', '--report', report(w), '--repository', w.worktree),
  }
  const tab = {
    coordinator: `3. **CLOSE ITS TAB**, nothing asked of the operator, one the launcher did not open included, once \`list\` still shows a session on /dev/ttys002 that is not \`self\`; its \`closed 1 session\` line is the proof (a predecessor the launcher did not open: the title \`list\` printed for it as \`--expect-title\`):\n\n   \`\`\`\n   ${launcher} close --tty /dev/ttys002 --expect-title "Coord:"\n   \`\`\`\n\n   Run it with \`timeout: 600000\`: his guard of a succession waits in it, and a refusal keeps the tab.\n\n   Where the host refuses the close, message \`Coord: machine\` « call mcp__orchestrator__end_session », prove its end with \`verify --tty /dev/ttys002\` silent at exit 1, and tell the operator in one line that its tab holds only a shell.\n4. **THEN register**`,
    auditor: `3. **Close its tab**, once \`list\` still shows an \`Audit:\` session on /dev/ttys002 that is not yours; its \`closed 1 session\` line is the proof:\n\n   \`\`\`\n   ${launcher} close --tty /dev/ttys002 --expect-title "Audit: cost"\n   \`\`\`\n\n   Run it with \`timeout: 600000\`: his guard of a succession waits in it, and a refusal keeps the tab.\n\n4. **Tell the operator**`,
  }
  const expect = { coordinator: 'Coord:', auditor: 'Audit: cost' }
  for (const role of ['coordinator', 'auditor'] as const) {
    const inTab = world()
    assert.equal(runs[role](inTab), 0)
    assert.ok(inTab.text().includes(tab[role]), `${role}: the tab's step, word for word`)
    const inHome = world({}, tty => (tty === '/dev/ttys002' ? 0 : undefined))
    assert.equal(runs[role](inHome), 0)
    const text = inHome.text()
    assert.ok(text.includes(`**TAKE WINDOW 0**`), role)
    assert.ok(text.includes(`${launcher} takeover --tty /dev/ttys002 --expect-title "${expect[role]}"`), role)
    assert.ok(!text.includes(' close --tty /dev/ttys002'), `${role}: no close of a window 0`)
    // The whole brief as printed lints clean in either place, and its close dropped is a finding.
    for (const printed of [text, inTab.text()]) {
      assert.deepEqual(lintOf(printed), [], role)
      const open = printed.split('\n').filter(line => !line.includes('--expect-title')).join('\n')
      assert.match(lintOf(open).map(f => f.text).join('\n'), /^succession brief without the predecessor's close: /, role)
    }
    const elsewhere = world({}, () => 2)
    assert.equal(runs[role](elsewhere), 0)
    assert.ok(elsewhere.text().includes(tab[role]), `${role}: a predecessor in another window than 0 is closed`)
  }
})

test('coordinator-takeover on a data root placed apart: the state directory is the protected root, the notes and the data directory the data root\'s', () => {
  const w = world()
  const data = join(dirname(w.state), 'shared')
  mkdirSync(join(data, 'coordinator'), { recursive: true })
  writeFileSync(join(data, 'coordinator', 'notes.md'), 'announced: Orch: apart')
  mkdirSync(join(w.state, 'coordinator'), { recursive: true })
  writeFileSync(join(w.state, 'coordinator', 'notes.md'), 'announced: Orch: protected')
  writeFileSync(join(w.state, 'data-root.json'), JSON.stringify({ version: 1, dir: data }))
  assert.equal(w.run('coordinator-takeover', '--name', 'Coord: machine', '--tty', '/dev/ttys002'), 0)
  assert.ok(w.text().includes(`State directory: \`${w.state}\`; data directory: \`${data}\``))
  assert.ok(w.text().includes('announced: Orch: apart'))
  assert.ok(!w.text().includes('announced: Orch: protected'))
})

test('a template field this command does not fill, or a template missing, is refused', () => {
  const w = world()
  const extra = join(dir, 'extra.md')
  writeFileSync(extra, '{{NOPE}}')
  const io = { out: () => {}, err: (t: string) => { w.err.push(t) } }
  // The pane's window is a stand-in, as in `world`: left out, the brief asks the caller's own tmux server.
  const deps: Deps = { env: { ORCHESTRATOR_STATE_DIR: w.state }, now: () => new Date(), git: () => undefined, paneWindow: () => undefined }
  const args = ['coordinator-takeover', '--name', 'Coord: m', '--tty', 't']
  assert.equal(main(args, io, deps, { ...TEMPLATES, 'coordinator-takeover': extra }), 2)
  assert.equal(main(args, io, deps, { ...TEMPLATES, 'coordinator-takeover': join(dir, 'gone.md') }), 2)
  assert.match(w.err.join(''), /does not fill: \{\{NOPE\}\}[\s\S]*cannot be read/)
})

test('both takeovers open on the one handshake, filled in place; a handshake missing is refused', () => {
  const w = world()
  const io = { out: (t: string) => { w.out.push(t) }, err: (t: string) => { w.err.push(t) } }
  const deps: Deps = { env: { ORCHESTRATOR_STATE_DIR: w.state }, now: () => new Date(), git: () => undefined, paneWindow: () => undefined }
  const shared = join(dir, 'handshake.md')
  writeFileSync(shared, '1. Find {{PREDECESSOR}} on {{PREDECESSOR_TTY}}.\n\n')
  const own = join(dir, 'own.md')
  writeFileSync(own, 'before\n{{TAKEOVER_HANDSHAKE}}\nafter {{PREDECESSOR}}\n')
  assert.equal(main(['coordinator-takeover', '--name', 'Coord: m', '--tty', '/dev/t9'], io, deps, { ...TEMPLATES, 'coordinator-takeover': own }, shared), 0)
  assert.equal(w.out.join(''), 'before\n1. Find Coord: m on /dev/t9.\nafter Coord: m\n')
  assert.equal(main(['coordinator-takeover', '--name', 'Coord: m', '--tty', 't'], io, deps, { ...TEMPLATES, 'coordinator-takeover': own }, join(dir, 'gone.md')), 2)
  assert.match(w.err.join(''), /gone\.md cannot be read/)
})

test('to-do lines: none, or each open item with its words, its date and its deferral', () => {
  assert.equal(todoLines(undefined), 'none')
  const item = JSON.stringify({ v: 1, id: 4, opened: 'x', label: 'l', state: 'open', deferred: 'later', verdict: '', words: 'w', said_at: 'd', from: 'f' })
  assert.equal(todoLines(item), '\n  - [4] l: « w » (d) deferred: later')
})

test('rotation on a checkout that is gone: the refusal names how to make it again, with the name, the project and the branch it knows', () => {
  const w = world()
  const gone = join(dir, 'root', 'app', 'routes')
  const phaseBrief = join(dir, 'phase.md')
  const refused = (text: string): string => {
    writeFileSync(phaseBrief, text)
    w.err.length = 0
    assert.equal(w.run('rotation', '--record', w.record, '--row', '2', '--phase-brief', phaseBrief, '--worktree', gone, '--orchestrator', ORCH, '--tty', 'none', '--title', 'x', '--out', join(dir, 'o.md')), 2)
    return w.err.join('')
  }
  assert.equal(refused('# app\nBranch: `feat/routes`, from `main`, which stood at abc123\n'),
    `brief: rotation: no checkout at ${gone}: make it again from the pushed branch, \`workspace.sh create <the app repository> routes --base feat/routes\`, then print this brief again\n`)
  assert.match(refused('# app\nno branch line\n'), /`workspace\.sh create <the app repository> routes --base <the pushed branch>`/)
})

test('rotation: a report derived from --out that already exists is refused, naming the file and --new-report; the call with --new-report goes on', () => {
  const w = world()
  const taken = join(w.briefs, 'report-routes-r1.md')
  writeFileSync(taken, 'report of an older round')
  assert.equal(rotation(w), 2)
  assert.equal(w.err.join(''), `brief: rotation: ${taken} already exists, and the worker would overwrite it: pass --new-report <a new path>\n`)
  assert.equal(readFileSync(taken, 'utf8'), 'report of an older round')
  const fresh = join(w.briefs, 'report-routes-r2.md')
  assert.equal(rotation(w, '--new-report', fresh), 0)
  assert.match(w.text(), new RegExp(`report: ${fresh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n`))
})

test('rotation: a --new-report equal to the replaced agent\'s --report is refused, and one that exists too', () => {
  const w = world()
  const old = join(w.briefs, 'report-routes.md')
  writeFileSync(old, 'old report')
  assert.equal(rotation(w, '--report', old, '--new-report', old), 2)
  assert.equal(w.err.join(''), `brief: rotation: ${old} is the report of the worker replaced: pass --new-report <a new path>\n`)
  writeFileSync(join(w.briefs, 'taken.md'), 'taken')
  assert.equal(rotation(w, '--report', old, '--new-report', join(w.briefs, 'taken.md')), 2)
  assert.match(w.err.join(''), /taken\.md already exists/)
})

test('phase: a report derived from --out that already exists is refused, naming --report; an explicit free --report goes on', () => {
  const w = world()
  const taken = join(w.briefs, 'report-routes.md')
  writeFileSync(taken, 'report of an older round')
  assert.equal(w.phase(), 2)
  assert.equal(w.err.join(''), `brief: phase: ${taken} already exists, and the worker would overwrite it: pass --report <a new path>\n`)
  assert.equal(readFileSync(taken, 'utf8'), 'report of an older round')
  assert.equal(w.phase('--report', join(w.briefs, 'report-routes-2.md')), 0)
})

test('git keeps the status column of the first line of a status', () => {
  const run = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' })
  run('init', '-q')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  run('add', 'a.txt')
  run('commit', '-q', '-m', 'one')
  // Changed and not staged: the first column is a space.
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  assert.equal(git(dir, ['status', '--porcelain']), ' M a.txt')
})
