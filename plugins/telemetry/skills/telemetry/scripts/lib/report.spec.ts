// The weekly report on fixtures: a scratch configuration directory holding day files, the
// orchestrator's record registry, round and measure files, and a stand-in for `gh`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CI_EVENT_PAGES, CI_RUNS_READ, CI_WORKFLOWS, ciLines, compactionLine, driftLines, parseOptions, report, type Check, type Gh, type ReportInput } from './report.ts'

const WEEK = '2026-11-08'
const NOW = Date.parse('2026-11-14T12:00:00Z')
const S = (n: number): string => `0000000${n}-0000-0000-0000-000000000000`
const ev = (ts: string, event: string, session: string, fields: Record<string, unknown> = {}): Record<string, unknown> => ({ v: 1, ts, event, session, ...fields })

interface Files {
  events?: Record<string, unknown>[]
  round?: Record<string, unknown>[]
  measure?: Record<string, unknown>
  archive?: Record<string, unknown>[]
  record?: string[]
  /** Learning journal files, by `<plugin>/journal/<name>.json`. */
  journals?: Record<string, unknown>
}

function scratch(files: Files, work: (config: string, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'telemetry-report-'))
  const config = join(dir, 'config')
  const put = (path: string, body: string): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  try {
    const byDay = new Map<string, string[]>()
    for (const e of files.events ?? []) byDay.set(String(e['ts']).slice(0, 10), [...(byDay.get(String(e['ts']).slice(0, 10)) ?? []), JSON.stringify(e)])
    for (const [day, lines] of byDay) put(join(config, 'telemetry', 'events', `${day}.jsonl`), `${lines.join('\n')}\n`)
    const module = join(config, 'claude-orchestrator')
    ;(files.round ?? []).forEach((r, i) => put(join(module, 'round', `${i}.json`), JSON.stringify(r)))
    ;(files.archive ?? []).forEach((r, i) => put(join(module, 'round', 'archive', `${i}.json`), JSON.stringify(r)))
    for (const [id, m] of Object.entries(files.measure ?? {})) put(join(module, 'measure', `${id}.json`), JSON.stringify(m))
    for (const [name, body] of Object.entries(files.journals ?? {})) put(join(config, `${name}.json`), typeof body === 'string' ? body : JSON.stringify(body))
    if (files.record !== undefined) {
      put(join(dir, 'record.jsonl'), `${files.record.join('\n')}\n`)
      put(join(module, 'records', S(1)), `${join(dir, 'record.jsonl')}\n${join(dir, 'gone.jsonl')}\n`)
    }
    work(config, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const merged = (rows: [number, string, string][]): string => JSON.stringify(rows.map(([number, createdAt, mergedAt]) => ({ number, createdAt, mergedAt })))
const ghFor = (answers: { prs?: Record<string, string>; runs?: Record<string, string> }): Gh => args => {
  const repo = args[3] ?? ''
  const answer = (args[0] === 'pr' ? answers.prs : answers.runs)?.[repo]
  return answer === undefined ? { status: 1, stdout: '', stderr: `no access to ${repo}\nmore` } : { status: 0, stdout: answer, stderr: '' }
}

/** Stands in for the checkout's scripts: each script's answer by name, or a failure that printed nothing. */
const checkFor = (answers: { prompts?: unknown; rules?: unknown }): Check => (checkout, script) => {
  const answer = (answers as Record<string, unknown>)[script]
  return answer === undefined ? { status: 1, stdout: '', stderr: `no ${script} in ${checkout}\nmore` } : { status: 0, stdout: typeof answer === 'string' ? answer : JSON.stringify(answer), stderr: '' }
}

function lines(config: string, over: Partial<ReportInput> = {}): string[] {
  return report({ config, env: {}, now: NOW, week: WEEK, tools: ['acme/tool'], cwd: '/nowhere', gh: ghFor({}), check: checkFor({}), repositoryAt: () => undefined, ...over })
}
const find = (out: string[], start: string): string => out.find(l => l.startsWith(start)) ?? `missing ${start}`

test('an empty store prints every figure it cannot compute as n/a with its reason', () => {
  scratch({}, config => {
    const out = lines(config)
    assert.equal(out[0], 'weekly report 2026-11-08 → 2026-11-14 (Europe/Paris), tool: acme/tool')
    for (const n of [1, 2, 3, 4, 5]) assert.match(find(out, `${n} `), /: n\/a — /)
    assert.match(find(out, '6 '), /n\/a — acme\/tool: gh run list acme\/tool failed: no access to acme\/tool$/)
    assert.match(find(out, '  acme/tool: '), /n\/a — gh pr list acme\/tool failed: no access/)
    assert.equal(out.filter(l => l.startsWith('20')).length, 7)
    assert.equal(find(out, '  cost '), '  cost    n/a — none known in the week')
    assert.equal(find(out, '  tokens '), '  tokens  n/a — none known in the week')
  })
})

test('the other machines\' events count with this one\'s: each machine said with its sessions and its last event, a session of another machine attributed by its project alone', () => {
  const there = [
    ev('2026-11-10T09:00:00Z', 'session_start', S(5), { project: 'acme/product', cwd: '/home/there/product' }),
    ev('2026-11-10T09:30:00Z', 'turn_end', S(5), { role: 'orchestrator', cost_usd: 3, turn_cost_usd: 3, context_tokens: 350_000, opened_by: 'module' }),
    ev('2026-11-11T08:15:00Z', 'turn_end', S(6), { cwd: '/home/there/elsewhere', cost_usd: 1, turn_cost_usd: 1, context_tokens: 50_000, opened_by: 'operator' }),
  ].map(e => JSON.stringify(e))
  const others = { machines: [{ machine: 'there', days: ['2026-11-10.jsonl', '2026-11-11.jsonl', '2026-11-12.jsonl'], read: (name: string) => (name === '2026-11-12.jsonl' ? undefined : `${there.filter(l => l.includes(name.slice(0, 10))).join('\n')}\n`) }] }
  const events = [ev('2026-11-10T10:00:00Z', 'turn_end', S(1), { project: 'acme/tool', cost_usd: 2, turn_cost_usd: 2, context_tokens: 90_000, opened_by: 'operator' })]
  scratch({ events }, config => {
    // A directory of another machine is never asked for its repository here.
    const asked: string[] = []
    const out = lines(config, { machine: 'here', others, repositoryAt: dir => void asked.push(dir) })
    assert.equal(out[0], 'weekly report 2026-11-08 → 2026-11-14 (Europe/Paris), tool: acme/tool (1 unreadable event lines or files left out)')
    assert.equal(out[1], 'machines: here 1 sessions (its store); there 2 sessions (the logs repository, its events up to 2026-11-11 09:15)')
    assert.equal(out[2], '  read on here alone, from its own files: the refusals by guard source, the dispatch rows, the round\'s questions and the installs (figures 5, 7, 8 and 10)')
    assert.deepEqual(asked.filter(dir => dir.startsWith('/home/there')), [])
    assert.equal(find(out, '  attribution:'), '  attribution: 0 by the ancestry of a directory that names no repository; 1 left unattributed (1 ran on another machine and names no project)')
    assert.match(find(out, '  acme/product '), /product +\$3\.00/)
    assert.match(find(out, 'spend by day'), /machines here, there$/)
    assert.match(find(out, '1 context height'), /^1 context height: 1 of 3 turns above 300k/)
    assert.equal(find(out, '  turns by who opened them'), '  turns by who opened them: 2 by him, 1 by a plugin\'s module, of 3 (operator 2, module 1)')
  })
  scratch({ events }, config => {
    const out = lines(config, { machine: 'here', others: { machines: [], note: 'this machine has no clone of the logs repository (its first export makes it)' } })
    assert.equal(out[1], 'machines: here 1 sessions (its store) — this machine has no clone of the logs repository (its first export makes it)')
    assert.match(find(out, 'spend by day'), /machine here only: each machine's store holds its own calls$/)
    assert.equal(find(out, '  read on here alone'), 'missing   read on here alone')
  })
})

test('the drift lines: who opened the week\'s turns, and the rows open now against those the week opened and closed', () => {
  const at = (day: string) => Date.parse(`${day}T10:00:00Z`)
  const inWeek = (day: string) => day >= '2026-11-08' && day <= '2026-11-14'
  const rows = [
    { row: { class: 'defect' }, opened: at('2026-11-09'), closed: undefined },
    { row: { class: 'defect' }, opened: at('2026-11-10'), closed: at('2026-11-12') },
    { row: { class: 'feature' }, opened: at('2026-11-11'), closed: undefined },
    { row: {}, opened: at('2026-10-01'), closed: at('2026-11-13') },
    { row: { class: 'docs' }, opened: at('2026-10-02'), closed: undefined },
  ]
  assert.deepEqual(driftLines(new Map([['operator', 12], ['module', 35], ['session', 3]]), rows, inWeek), [
    'drift',
    '  turns by who opened them: 12 by him, 35 by a plugin\'s module, of 50 (module 35, operator 12, session 3)',
    '  dispatch rows: 3 open now; the week opened 3 (defect 2, feature 1) and closed 2',
  ])
  assert.deepEqual(driftLines(new Map(), [], inWeek).slice(1), [
    '  turns by who opened them: n/a — no turn_end of the week says who opened it',
    '  dispatch rows: 0 open now; the week opened 0 and closed 0',
  ])
  // Seen 2026-12-23: 157 of the 230 rows open on one machine slept in 17 records nothing had written for a month.
  const now = at('2026-11-14')
  const kept = [
    { row: {}, record: '/live', written: at('2026-11-13'), opened: at('2026-11-09'), closed: undefined },
    { row: {}, record: '/dead-a', written: at('2026-10-01'), opened: at('2026-09-01'), closed: undefined },
    { row: {}, record: '/dead-a', written: at('2026-10-01'), opened: at('2026-09-02'), closed: undefined },
    { row: {}, record: '/dead-b', written: at('2026-09-01'), opened: at('2026-08-01'), closed: undefined },
    { row: {}, record: '/dead-b', written: at('2026-09-01'), opened: at('2026-08-01'), closed: at('2026-08-02') },
  ]
  assert.equal(driftLines(new Map(), kept, inWeek, now)[2], '  dispatch rows: 4 open now (3 of them in 2 records nothing wrote for 30 days); the week opened 1 (no class 1) and closed 0')
})

test('the compactions line: a context of 100k or more that fell to 60 % of itself or less between two turn ends of a session, by role', () => {
  const turns = [
    { session: 'o', tokens: 240_000 }, { session: 'w', tokens: 90_000 }, { session: 'o', tokens: 70_000 }, { session: 'w', tokens: 40_000 },
    { session: 'o', tokens: 150_000 }, { session: 'o', tokens: 100_000 }, { session: 'o', tokens: 300_000 }, { session: 'o', tokens: 80_000 }, { session: 'x', tokens: 200_000 }, { session: 'x', tokens: 120_000 },
  ]
  const roleOf = (session: string) => (session === 'o' ? 'orchestrator' : session === 'w' ? 'worker' : 'other')
  // w fell from under 100k, and o from 150k to 100k (two thirds): neither is one.
  assert.equal(compactionLine(turns, roleOf), '  compactions: 3 read in the week\'s turn ends (a context of 100k or more that fell to 60 % of itself or less): orchestrator 2 (median 270k → 75k), other 1 (median 200k → 120k)')
  assert.equal(compactionLine([], roleOf), '  compactions: 0 read in the week\'s turn ends (a context of 100k or more that fell to 60 % of itself or less)')
})

test('an empty store prints its two drift lines, none judged', () => {
  scratch({}, config => {
    const out = lines(config)
    assert.equal(find(out, '  turns by who opened them: '), '  turns by who opened them: n/a — no turn_end of the week says who opened it')
    assert.equal(find(out, '  dispatch rows: '), '  dispatch rows: 0 open now; the week opened 0 and closed 0')
  })
})

test('the week defaults to the seven Paris days ending today, and a Paris day is not a UTC day', () => {
  scratch({ events: [ev('2026-11-14T23:30:00Z', 'question', S(1), { source: 'ask_user' }), ev('2026-11-14T22:30:00Z', 'question', S(1), { source: 'ask_user' })] }, config => {
    const out = lines(config, { week: undefined, now: Date.parse('2026-11-14T23:30:00Z') })
    assert.match(out[0] ?? '', /^weekly report 2026-11-09 → 2026-11-15 /)
    assert.match(find(out, '2026-11-14'), /^2026-11-14 +1 /)
    assert.match(find(out, '2026-11-15'), /^2026-11-15 +1 /)
  })
})

test('a session\'s cost in the week is its cumulative cost at the week\'s end less what came before it', () => {
  const events = [
    ev('2026-11-07T10:00:00Z', 'turn_end', S(1), { cost_usd: 5, project: 'acme/app' }),
    ev('2026-11-09T10:00:00Z', 'turn_end', S(1), { cost_usd: 6.5 }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(1), { cost_usd: 8 }),
    ev('2026-11-16T10:00:00Z', 'turn_end', S(1), { cost_usd: 99 }),
    ev('2026-11-09T11:00:00Z', 'session_start', S(1), { project: 'acme/app' }),
    ev('2026-11-10T10:00:00Z', 'session_start', S(2), { project: 'acme/tool' }),
    ev('2026-11-10T11:00:00Z', 'session_end', S(2), { cost_usd: 2, totals: { in: 1, out: 1, cache_read: 98, cache_write: 0 } }),
    ev('2026-11-10T11:00:00Z', 'session_summary', S(3), { cwd: '/w/a', totals: { in: 0, out: 0, cache_read: 100, cache_write: 0 } }),
  ]
  scratch({ events }, config => {
    const out = lines(config, { repositoryAt: dir => (dir === '/w/a' ? 'acme/app' : undefined) })
    assert.match(find(out, 'spend'), /^spend \(cost known for 2 of 3 sessions;/)
    assert.equal(find(out, '  cost '), '  cost    tool 40 %, product 60 %, unattributed 0 %')
    assert.equal(find(out, '  tokens '), '  tokens  tool 50 %, product 50 %, unattributed 0 %')
    assert.equal(find(out, '  cap '), "  cap     tool 40 % of the week's spend (range 40–40 %: 0 % unattributed), cost known for 2 of 3 sessions: above the 20 % cap (suspended)")
    assert.match(find(out, '  acme/app '), /^ {2}acme\/app +product +\$3\.00 +0k$/)
    assert.match(find(out, '  acme/tool '), /^ {2}acme\/tool +tool +\$2\.00 +0k$/)
  })
})

test('the spend by account: a session resumed on the other account splits its cost by its turns on each, a restart and the order of the lines included', () => {
  const turn = (ts: string, session: string, plan: string | undefined, cost: number, turnCost: number): Record<string, unknown> => ev(ts, 'turn_end', session, { cost_usd: cost, turn_cost_usd: turnCost, ...(plan === undefined ? {} : { plan }) })
  const events = [
    turn('2026-11-07T10:00:00Z', S(1), 'plan2', 2, 2),
    turn('2026-11-10T10:00:00Z', S(1), 'plan1', 8, 6),
    turn('2026-11-10T10:00:00Z', S(2), 'plan2', 3, 3),
    // Read out of order: the later, higher line first.
    turn('2026-11-11T10:00:00Z', S(3), 'plan2', 2, 1),
    turn('2026-11-10T10:00:00Z', S(3), 'plan1', 1, 1),
    // Resumed on plan2, its cumulative figure restarted lower: summed from its turns, $6 on plan1 and $4 on plan2.
    turn('2026-11-10T10:00:00Z', S(5), 'plan1', 6, 6),
    turn('2026-11-11T10:00:00Z', S(5), 'plan2', 4, 4),
    turn('2026-11-10T10:00:00Z', S(4), undefined, 1, 1),
  ]
  scratch({ events }, config => {
    const out = lines(config)
    const at = out.indexOf('  by account (the one each session ran on; a session that ran on two counts on both)')
    assert.notEqual(at, -1)
    assert.match(out[at + 1] ?? '', /^ {2}compte 1 +59 % +\$13\.00 +0k {2}3 sessions$/)
    assert.match(out[at + 2] ?? '', /^ {2}compte 2 +36 % +\$8\.00 +0k {2}3 sessions$/)
    assert.match(out[at + 3] ?? '', /^ {2}unknown +5 % +\$1\.00 +0k {2}1 session$/)
  })
})

test('a turn end that carries the session\'s whole cumulative cost as its own, written by a module just loaded again, counts what it adds only', () => {
  const turn = (ts: string, cost: number, turnCost: number): Record<string, unknown> => ev(ts, 'turn_end', S(1), { cost_usd: cost, turn_cost_usd: turnCost, plan: 'plan1', launch_tier: 'standard', effort: 'high', role: 'worker' })
  const events = [turn('2026-11-10T10:00:00Z', 2, 2), turn('2026-11-10T11:00:00Z', 5, 5), turn('2026-11-10T12:00:00Z', 6, 1)]
  scratch({ events }, config => {
    const out = lines(config)
    assert.match(find(out, '  compte 1 '), /^ {2}compte 1 +100 % +\$6\.00 /)
    assert.match(find(out, '  2026-11-10  standard/high'), /^ {2}2026-11-10 {2}standard\/high \$6\.00 \(1 sessions\)/)
  })
})

// Seen 2026-12-23: one audit changed session seventeen times in a day, and no figure of the report said it.
test('the life of an auditor\'s and a coordinator\'s sessions is said beside the orchestrators\'', () => {
  const events = [
    ev('2026-11-10T09:00:00Z', 'session_end', S(1), { duration_ms: 7_200_000, role: 'orchestrator' }),
    ev('2026-11-10T09:00:00Z', 'session_end', S(2), { duration_ms: 1_200_000, role: 'auditor' }),
    ev('2026-11-10T10:00:00Z', 'session_end', S(3), { duration_ms: 2_400_000, role: 'auditor' }),
    ev('2026-11-10T10:00:00Z', 'session_end', S(4), { duration_ms: 3_600_000, role: 'worker' }),
  ]
  scratch({ events }, config => {
    assert.equal(find(lines(config), '2 '), '2 life of an orchestrator session: median 2.0 h over 1 orchestrator sessions (target ≥ 2.0 h); auditor median 30 min over 2')
  })
  scratch({ events: events.slice(1) }, config => {
    assert.equal(find(lines(config), '2 '), '2 life of an orchestrator session: n/a — no orchestrator session ended in the week; auditor median 30 min over 2')
  })
})

test('a start written while the session runs, by a module loaded again, is no new session: its turn there is no first turn', () => {
  const events = [
    ev('2026-11-10T08:00:00Z', 'session_start', S(1), { role: 'orchestrator' }),
    ev('2026-11-10T08:01:00Z', 'turn_end', S(1), { context_tokens: 40_000 }),
    // Before the week, then loaded again in the week: the first turn of the week is far from a first turn.
    ev('2026-11-05T08:00:00Z', 'session_start', S(2), { role: 'orchestrator' }),
    ev('2026-11-05T08:01:00Z', 'turn_end', S(2), { context_tokens: 30_000 }),
    ev('2026-11-10T09:00:00Z', 'session_start', S(2), { role: 'orchestrator' }),
    ev('2026-11-10T09:01:00Z', 'turn_end', S(2), { context_tokens: 280_000 }),
  ]
  scratch({ events }, config => {
    assert.equal(find(lines(config), '3 '), '3 first turn of a new session: median 40k over 1 orchestrator sessions (target ≤ 60k)')
  })
})

test('a session whose directory names no repository, or that has none, is unattributed, never product', () => {
  const events = [ev('2026-11-10T11:00:00Z', 'session_summary', S(1), { cwd: '/w/gone', totals: { in: 0, out: 0, cache_read: 50, cache_write: 0 } }), ev('2026-11-10T11:00:00Z', 'session_summary', S(2), { totals: { in: 0, out: 0, cache_read: 50, cache_write: 0 } })]
  scratch({ events }, config => {
    const out = lines(config)
    assert.equal(find(out, '  tokens '), '  tokens  tool 0 %, product 0 %, unattributed 100 %')
    assert.match(find(out, '  unattributed'), /^ {2}unattributed +unattributed /)
    assert.equal(find(out, '  cap '), '  cap     n/a — no cost known in the week')
  })
})

test('a repository spelt in two cases is listed once, the tool first, and a session naming one pull request in both cases names only that one', () => {
  const events = [
    ev('2026-11-10T09:00:00Z', 'tool_call', S(1), { target: { repo: 'acme/product', pr: 3 }, project: 'acme/product' }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(1), { cost_usd: 2 }),
    ev('2026-11-10T09:00:00Z', 'tool_call', S(2), { target: { repo: 'Acme/Tool', pr: 7 }, project: 'Acme/Tool' }),
    ev('2026-11-10T09:30:00Z', 'tool_call', S(2), { target: { repo: 'acme/tool', pr: 7 } }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(2), { cost_usd: 1.25 }),
  ]
  const one = (n: number): string => merged([[n, '2026-11-10T09:00:00Z', '2026-11-10T09:22:00Z']])
  scratch({ events }, config => {
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': one(7), 'acme/product': one(3) }, runs: { 'acme/tool': '[]' } }) })
    assert.deepEqual(out.filter(l => /^ {2}acme\/(tool|product)[#:]/i.test(l)), ['  acme/tool#7    22 min  $1.25', '  acme/product#3    22 min  $2.00'])
    assert.equal(find(out, '  cost of sessions that name'), '  cost of sessions that name no pull request or several: $0.00')
    assert.match(find(out, '4 '), /pull request median 22 min over 2/)
  })
})

test('a merged pull request lists its delay and the cost of the sessions that name only that one; the rest is counted apart', () => {
  const events = [
    ev('2026-11-10T09:00:00Z', 'tool_call', S(1), { target: { repo: 'acme/tool', pr: 7 }, project: 'acme/tool' }),
    ev('2026-11-10T10:00:00Z', 'tool_call', S(1), { target: { repo: 'acme/tool', pr: 7 } }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(1), { cost_usd: 1.25 }),
    ev('2026-11-10T09:00:00Z', 'tool_call', S(2), { target: { repo: 'acme/tool', pr: 7 }, project: 'acme/tool' }),
    ev('2026-11-10T09:30:00Z', 'tool_call', S(2), { target: { repo: 'acme/tool', pr: 8 } }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(2), { cost_usd: 4 }),
    ev('2026-11-16T09:00:00Z', 'tool_call', S(3), { target: { repo: 'acme/tool', pr: 9 } }),
  ]
  const prs = merged([[7, '2026-11-10T09:00:00Z', '2026-11-10T09:22:00Z'], [8, '2026-11-09T08:00:00Z', '2026-11-09T12:30:00Z'], [9, '2026-11-01T08:00:00Z', '2026-11-02T08:00:00Z']])
  scratch({ events }, config => {
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': prs }, runs: { 'acme/tool': '[]' } }) })
    assert.deepEqual(out.filter(l => l.startsWith('  acme/tool#')), ['  acme/tool#7    22 min  $1.25', '  acme/tool#8     4.5 h  cost n/a'])
    assert.equal(find(out, '  cost of sessions that name'), '  cost of sessions that name no pull request or several: $4.00')
    assert.match(find(out, '4 '), /pull request median 2\.4 h over 2/)
  })
})

test('with no call naming its pull request, the per-pull-request cost says it is n/a', () => {
  scratch({ events: [ev('2026-11-10T10:00:00Z', 'turn_end', S(1), { cost_usd: 1 })] }, config => {
    assert.match(find(lines(config), '  cost of sessions that name'), /\$1\.00 \(no tool call of the week names its pull request: the per-pull-request cost is n\/a\)$/)
  })
})

test('questions come from the round files in both their forms and their archive and the operator-asked ones; refusals from the live calls, else from the summary of a session that has none', () => {
  // The two forms of a round file: the relay's entry, dated by `since`, and the `v: 2` object `ask` writes, dated by `at`.
  const asked = (since: string, blocks: string, kind = 'operator'): Record<string, unknown> => ({ id: `q-${since}-${blocks}`, session: S(1), from: 'Orch: x', kind, since, status: 'open', blocks })
  const askedByTool = (at: string, blocks: string): Record<string, unknown> => ({ v: 2, id: `q-${at}-${blocks}`, sender: { session: S(1), name: 'Orch: x' }, at, status: 'open', blocks })
  const events = [
    ev('2026-11-10T10:00:00Z', 'question', S(1), { source: 'ask_user' }),
    ev('2026-11-10T10:00:00Z', 'question', S(1), { source: 'round' }),
    ev('2026-11-10T10:00:00Z', 'tool_call', S(1), { outcome: 'refused', decided_by: 'plugin:github' }),
    ev('2026-11-10T10:00:01Z', 'tool_call', S(1), { outcome: 'refused', decided_by: 'auto_mode' }),
    ev('2026-11-10T10:00:02Z', 'tool_call', S(1), { outcome: 'ok' }),
    ev('2026-11-11T10:00:00Z', 'tool_call', S(2), { outcome: 'refused', decided_by: 'hook' }),
    ev('2026-11-11T12:00:00Z', 'session_summary', S(2), { refusals: { 'plugin:github': 2, user: 3 } }),
    ev('2026-11-11T12:00:00Z', 'session_summary', S(4), { refusals: { 'plugin:github': 2, user: 3 } }),
  ]
  const round = [asked('2026-11-10T08:00:00Z', 'a'), askedByTool('2026-11-11T08:00:00Z', 'a'), askedByTool('2026-11-11T09:00:00Z', 'b'), asked('2026-11-11T09:00:00Z', 'c', 'done'), askedByTool('2026-11-01T09:00:00Z', 'b')]
  scratch({ events, round, archive: [asked('2026-11-10T08:30:00Z', 'd')] }, config => {
    const out = lines(config)
    assert.equal(find(out, '2026-11-10'), '2026-11-10          3         2            1                   0')
    // A hook of the settings is no plugin: its refusal has its own column.
    assert.equal(find(out, '2026-11-11'), '2026-11-11          2         6            2                   1')
    assert.match(find(out, '5 '), /^5 a question reaches him once: 1 of 4 questions repeat an earlier one's blocks line/)
  })
})

test('context height by role, an orchestrator\'s life and first turn, and the line delay from the dispatch records', () => {
  const turn = (ts: string, session: string, context: number): Record<string, unknown> => ev(ts, 'turn_end', session, { context_tokens: context })
  const events = [
    ev('2026-11-10T08:00:00Z', 'session_start', S(1), { role: 'orchestrator' }),
    turn('2026-11-10T08:01:00Z', S(1), 80_000),
    turn('2026-11-10T08:02:00Z', S(1), 350_000),
    ev('2026-11-10T09:00:00Z', 'session_end', S(1), { duration_ms: 3_600_000, role: 'orchestrator' }),
    ev('2026-11-10T08:00:00Z', 'session_start', S(2), { role: 'agent' }),
    turn('2026-11-10T08:01:00Z', S(2), 40_000),
    turn('2026-11-10T08:01:00Z', S(9), 41_000),
    ev('2026-11-11T12:00:00Z', 'session_summary', S(3), { role: 'orchestrator', started: '2026-11-11T08:00:00Z', ended: '2026-11-11T13:00:00Z' }),
    ev('2026-11-12T12:00:00Z', 'session_summary', S(4), { role: 'orchestrator', started: 'not a time', ended: '2026-11-11T13:00:00Z' }),
    ev('2026-11-12T12:00:00Z', 'session_summary', S(5), { role: 'orchestrator' }),
  ]
  const measure = { [S(3)]: { version: 1, context_tokens: 1, context_window: 2, context_percent: 3, model: 'm', updated_at: '2026-11-11T13:00:00Z', start: { tokens: 50_000, at: '2026-11-11T08:00:00Z', brief: null, brief_bytes: null } }, [S(6)]: { nothing: true } }
  const record = [
    JSON.stringify({ id: 1, opened: '2026-11-10T08:00:00Z', closed: '2026-11-10T09:00:00Z', state: 'closed' }),
    JSON.stringify({ id: 2, opened: '2026-11-10T08:00:00Z', closed: '2026-11-10T11:00:00Z', state: 'closed' }),
    JSON.stringify({ id: 3, opened: '2026-11-10T08:00:00Z', state: 'open' }),
    JSON.stringify({ ledger: 'pr', repo: 'acme/app', pr: 1 }),
    'not json',
  ]
  scratch({ events, measure, record }, config => {
    const out = lines(config)
    assert.equal(find(out, '1 '), '1 context height: 1 of 4 turns above 300k (25 %), peak 350k; orchestrator 1/2 median 215k, worker 0/1 median 40k, other 0/1 median 41k')
    assert.equal(find(out, '2 '), '2 life of an orchestrator session: median 3.0 h over 2 orchestrator sessions (target ≥ 2.0 h)')
    assert.equal(find(out, '3 '), '3 first turn of a new session: median 65k over 2 orchestrator sessions (target ≤ 60k)')
    assert.match(find(out, '4 '), /\(target ≤ 60 min\); row open → close median 2\.0 h over 2$/)
  })
})

test('a dispatch record named by its real path and through two links counts its rows once; a distinct record counts; a missing one is no error', () => {
  const closed = (id: number, closedAt: string): string => JSON.stringify({ id, opened: '2026-11-10T08:00:00Z', closed: closedAt, state: 'closed' })
  scratch({}, (config, dir) => {
    const module = join(config, 'claude-orchestrator')
    const real = join(dir, 'real.jsonl')
    const other = join(dir, 'other.jsonl')
    writeFileSync(real, `${closed(1, '2026-11-10T09:00:00Z')}\n${closed(2, '2026-11-10T11:00:00Z')}\n`)
    writeFileSync(other, `${closed(3, '2026-11-10T10:00:00Z')}\n`)
    symlinkSync(real, join(dir, 'link-a.jsonl'))
    symlinkSync(real, join(dir, 'link-b.jsonl'))
    mkdirSync(join(module, 'records'), { recursive: true })
    writeFileSync(join(module, 'records', S(1)), [real, join(dir, 'link-a.jsonl'), join(dir, 'link-b.jsonl'), other, join(dir, 'gone.jsonl')].join('\n') + '\n')
    const out = lines(config)
    assert.match(find(out, '4 '), /row open → close median .* over 3$/)
  })
})

test('main\'s runs of the week are counted green and red, those of other days and of other states left out', () => {
  const runs = JSON.stringify([
    { conclusion: 'success', createdAt: '2026-11-09T10:00:00Z' },
    { conclusion: 'failure', createdAt: '2026-11-10T10:00:00Z' },
    { conclusion: 'success', createdAt: '2026-11-11T10:00:00Z' },
    { conclusion: '', createdAt: '2026-11-11T11:00:00Z' },
    { conclusion: 'failure', createdAt: '2026-11-01T10:00:00Z' },
  ])
  scratch({}, config => {
    assert.equal(find(lines(config, { gh: ghFor({ runs: { 'acme/tool': runs } }) }), '6 '), '6 main green: 2 green, 1 red runs on main (target 0 red)')
    assert.match(find(lines(config, { gh: () => ({ status: 0, stdout: '{}', stderr: '' }) }), '6 '), /n\/a — acme\/tool: gh answered something else than a list/)
    assert.match(find(lines(config, { gh: () => ({ status: 0, stdout: 'nope', stderr: '' }) }), '6 '), /n\/a — acme\/tool: gh answered no JSON/)
  })
})

test('without --tool the tool is the repository of the working directory; with none, the figures that need one say so', () => {
  scratch({}, config => {
    assert.match(lines(config, { tools: [], repositoryAt: dir => (dir === '/here' ? 'acme/here' : undefined), cwd: '/here', gh: ghFor({}) })[0] ?? '', /tool: acme\/here$/)
    const none = lines(config, { tools: [] })
    assert.match(none[0] ?? '', /tool: n\/a — not run in a repository and no --tool$/)
    assert.equal(find(none, '6 '), '6 main green: n/a — no tool repository')
  })
})

test('the cap line says within at or under 20 %, above it, n/a with no tool, never OVER, and a tool match ignores case', () => {
  const at = (tool: number, product: number): Record<string, unknown>[] => [
    ev('2026-11-10T11:00:00Z', 'session_end', S(1), { cost_usd: tool, project: 'acme/tool' }),
    ev('2026-11-10T11:00:00Z', 'session_end', S(2), { cost_usd: product, project: 'acme/app' }),
  ]
  const cap = (events: Record<string, unknown>[], over: Partial<ReportInput> = {}): string => {
    let line = ''
    scratch({ events }, config => { line = find(lines(config, over), '  cap ') })
    return line
  }
  assert.equal(cap(at(1, 4)), "  cap     tool 20 % of the week's spend (range 20–20 %: 0 % unattributed), cost known for 2 of 2 sessions: within the 20 % cap (suspended)")
  assert.equal(cap(at(1, 3)), "  cap     tool 25 % of the week's spend (range 25–25 %: 0 % unattributed), cost known for 2 of 2 sessions: above the 20 % cap (suspended)")
  assert.equal(cap(at(1, 3), { tools: ['Acme/Tool'] }), cap(at(1, 3)))
  assert.doesNotMatch(cap(at(1, 3)), /OVER/i)
  assert.equal(cap(at(1, 3), { tools: [] }), '  cap     n/a — no tool repository')
})

test('a pull request\'s cost sums its single-PR sessions; a session with no cost leaves it n/a; a merge after midnight Paris is the next day\'s', () => {
  const named = (n: number, project: string, pr: number, cost?: number): Record<string, unknown>[] => [
    ev('2026-11-10T09:00:00Z', 'tool_call', S(n), { target: { repo: 'acme/tool', pr }, project }),
    ...(cost === undefined ? [] : [ev('2026-11-10T10:00:00Z', 'turn_end', S(n), { cost_usd: cost })]),
    ev('2026-11-10T10:00:00Z', 'session_summary', S(n), { totals: { in: 1 } }),
  ]
  const events = [...named(1, 'acme/tool', 7, 1), ...named(2, 'acme/tool', 7, 2.5), ...named(3, 'acme/tool', 8)]
  const prs = merged([[7, '2026-11-10T09:00:00Z', '2026-11-10T09:10:00Z'], [8, '2026-11-10T09:00:00Z', '2026-11-10T09:10:00Z'], [9, '2026-11-14T22:00:00Z', '2026-11-14T23:30:00Z']])
  scratch({ events }, config => {
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': prs } }) })
    assert.deepEqual(out.filter(l => l.startsWith('  acme/tool#')), ['  acme/tool#7    10 min  $3.50', '  acme/tool#8    10 min  cost n/a'])
    assert.match(find(out, 'spend'), /cost known for 2 of 3 sessions/)
  })
})

test('gh is asked for the week\'s merged pull requests and main\'s runs, and a listing that reaches its limit is n/a, a partial one said', () => {
  scratch({ events: [ev('2026-11-10T11:00:00Z', 'session_end', S(1), { project: 'acme/app', cost_usd: 1 })] }, config => {
    const asked: string[][] = []
    const full = JSON.stringify(Array.from({ length: 500 }, () => ({ conclusion: 'success', createdAt: '2026-11-10T10:00:00Z' })))
    const gh: Gh = args => {
      asked.push([...args])
      return args[0] === 'run' ? { status: 0, stdout: full, stderr: '' } : args[3] === 'acme/app' ? { status: 1, stdout: '', stderr: 'denied' } : { status: 0, stdout: merged([[1, '2026-11-10T09:00:00Z', '2026-11-10T10:00:00Z']]), stderr: '' }
    }
    const out = lines(config, { gh })
    assert.deepEqual(asked.find(a => a[0] === 'pr' && a[3] === 'acme/tool'), ['pr', 'list', '-R', 'acme/tool', '--state', 'merged', '--search', 'merged:>=2026-11-07', '--json', 'number,createdAt,mergedAt', '--limit', '1000'])
    assert.deepEqual(asked.find(a => a[0] === 'run'), ['run', 'list', '-R', 'acme/tool', '--branch', 'main', '--created', '>=2026-11-07', '--json', 'conclusion,createdAt', '--limit', '500'])
    assert.match(find(out, '6 '), /n\/a — acme\/tool: the listing reached its limit of 500/)
    assert.match(find(out, '4 '), /median 60 min over 1, 1 repository listing\(s\) n\/a/)
  })
})

test('a session seen before the week with no cost before it has an unknown cost, not all of it; a first turn counts only for a session that began in the week', () => {
  const events = [
    ev('2026-11-05T10:00:00Z', 'tool_call', S(1), { project: 'acme/app' }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(1), { cost_usd: 9, context_tokens: 70_000 }),
    ev('2026-11-10T11:00:00Z', 'session_summary', S(1), { totals: { in: 5 } }),
    ev('2026-11-10T09:00:00Z', 'session_start', S(2), { role: 'orchestrator' }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(2), { context_tokens: 30_000 }),
    ev('2026-11-10T10:00:00Z', 'turn_end', S(3), { context_tokens: 40_000, role: 'orchestrator' }),
  ]
  const measure = { [S(2)]: { version: 1, context_tokens: 1, context_window: 2, context_percent: 3, model: 'm', updated_at: '2026-11-10T13:00:00Z', start: { tokens: 90_000, at: '2026-11-10T09:00:00Z', brief: null, brief_bytes: null } } }
  scratch({ events }, config => {
    const out = lines(config)
    assert.match(find(out, 'spend'), /cost known for 0 of 1 sessions/)
    assert.equal(find(out, '3 '), '3 first turn of a new session: median 30k over 1 orchestrator sessions (target ≤ 60k)')
  })
  scratch({ events, measure }, config => {
    assert.equal(find(lines(config), '3 '), '3 first turn of a new session: median 90k over 1 orchestrator sessions (target ≤ 60k)')
  })
})

test('lines the report cannot read are counted in its heading, and a refused week is never accepted', () => {
  scratch({ events: [ev('2026-11-10T10:00:00Z', 'question', S(1), { source: 'ask_user' })] }, config => {
    writeFileSync(join(config, 'telemetry', 'events', '2026-11-10.jsonl'), `${JSON.stringify(ev('2026-11-10T10:00:00Z', 'question', S(1), { source: 'ask_user' }))}\nnot json\n\n`)
    mkdirSync(join(config, 'claude-orchestrator', 'round'), { recursive: true })
    writeFileSync(join(config, 'claude-orchestrator', 'round', 'torn.json'), '{')
    writeFileSync(join(config, 'claude-orchestrator', 'round', 'emptied.json'), '')
    assert.match(lines(config)[0] ?? '', / \(2 unreadable event lines or files left out\)$/)
      })
  for (const week of ['2026-13-45', '2026-02-30', 'monday']) assert.match(String(parseOptions(['--week', week])), /expected --week/)
})

test('options: a week, tools, and what is refused', () => {
  assert.deepEqual(parseOptions([]), { week: undefined, tools: [] })
  assert.deepEqual(parseOptions(['--week', '2026-11-08', '--tool', 'a/b', '--tool', 'c/d']), { week: '2026-11-08', tools: ['a/b', 'c/d'] })
  assert.equal(parseOptions(['--week', 'monday']), '--week monday: expected --week <YYYY-MM-DD> or --tool <owner/name>')
  assert.equal(parseOptions(['--tool']), '--tool: expected --week <YYYY-MM-DD> or --tool <owner/name>')
  assert.equal(parseOptions(['--tool', 'nobody']), '--tool nobody: expected --week <YYYY-MM-DD> or --tool <owner/name>')
})

const ended = (day: string, session: string, cost: number, fields: Record<string, unknown> = {}): Record<string, unknown> =>
  ev(`${day}T11:00:00Z`, 'session_end', session, { cost_usd: cost, totals: { in: 1, out: 0, cache_read: 0, cache_write: 0 }, ...fields })

test('a session whose directory is gone is attributed by the checkouts around it, and the sessions left unattributed are counted with why', () => {
  const events = [
    ended('2026-11-10', S(1), 2, { cwd: '/w/tool/main' }),
    ended('2026-11-10', S(2), 3, { cwd: '/w/tool/gone-worktree' }),
    ended('2026-11-10', S(3), 4, { cwd: '/w/tool/main/deep/gone' }),
    ended('2026-11-10', S(4), 1, { cwd: '/v/one' }),
    ended('2026-11-10', S(5), 1, { cwd: '/v/two' }),
    ended('2026-11-10', S(6), 5, { cwd: '/v/gone' }),
    ended('2026-11-10', S(7), 6, { cwd: '/z/gone' }),
    ended('2026-11-10', S(8), 7),
  ]
  const repositories: Record<string, string> = { '/w/tool/main': 'acme/tool', '/v/one': 'acme/app', '/v/two': 'acme/other' }
  scratch({ events }, config => {
    const out = lines(config, { repositoryAt: dir => repositories[dir] })
    assert.match(find(out, '  acme/tool '), /^ {2}acme\/tool +tool +\$9\.00 /)
    assert.match(find(out, '  unattributed '), /^ {2}unattributed +unattributed +\$18\.00 /)
    assert.equal(find(out, '  attribution:'), '  attribution: 2 by the ancestry of a directory that names no repository; 3 left unattributed (1 directory names no repository, no known checkout around it; 1 directory names no repository, the checkouts around it name several; 1 no directory and no project)')
    assert.equal(find(out, '  cap '), "  cap     tool 31 % of the week's spend (range 31–93 %: 62 % unattributed), cost known for 8 of 8 sessions: above the 20 % cap (suspended)")
  })
})

test('with every session attributed, no attribution line is printed', () => {
  scratch({ events: [ended('2026-11-10', S(1), 2, { project: 'acme/tool' })] }, config => {
    assert.equal(find(lines(config), '  attribution:'), 'missing   attribution:')
  })
})

test('the cap line prints the range and the coverage, and is never a verdict of OVER', () => {
  const events = [ended('2026-11-10', S(1), 5, { project: 'acme/tool' }), ended('2026-11-10', S(2), 4, { project: 'acme/app' }), ended('2026-11-10', S(3), 1, { cwd: '/z/gone' }), ended('2026-11-10', S(4), 0, { project: 'acme/app', cost_usd: undefined })]
  scratch({ events }, config => {
    const cap = find(lines(config), '  cap ')
    assert.equal(cap, "  cap     tool 50 % of the week's spend (range 50–60 %: 10 % unattributed), cost known for 3 of 4 sessions: above the 20 % cap (suspended)")
    assert.doesNotMatch(cap, /OVER/i)
  })
  const between = [ended('2026-11-10', S(1), 1, { project: 'acme/tool' }), ended('2026-11-10', S(2), 6, { project: 'acme/app' }), ended('2026-11-10', S(3), 3, { cwd: '/z/gone' })]
  scratch({ events: between }, config => {
    assert.equal(find(lines(config), '  cap '), "  cap     tool 10 % of the week's spend (range 10–40 %: 30 % unattributed), cost known for 3 of 3 sessions: the range straddles the 20 % cap (suspended)")
  })
  const under = [ended('2026-11-10', S(1), 1, { project: 'acme/tool' }), ended('2026-11-10', S(2), 8, { project: 'acme/app' }), ended('2026-11-10', S(3), 1, { cwd: '/z/gone' })]
  scratch({ events: under }, config => {
    assert.equal(find(lines(config), '  cap '), "  cap     tool 10 % of the week's spend (range 10–20 %: 10 % unattributed), cost known for 3 of 3 sessions: within the 20 % cap (suspended)")
  })
})

test('a resumed session whose cumulative cost restarted lower is summed from its per-turn costs, or n/a when a turn has none', () => {
  const turn = (ts: string, session: string, cost: number, turnCost?: number): Record<string, unknown> => ev(ts, 'turn_end', session, { cost_usd: cost, project: 'acme/app', ...(turnCost === undefined ? {} : { turn_cost_usd: turnCost }) })
  const events = [
    turn('2026-11-07T10:00:00Z', S(1), 10, 10),
    turn('2026-11-09T10:00:00Z', S(1), 1, 1),
    turn('2026-11-10T10:00:00Z', S(1), 3, 2),
    turn('2026-11-07T10:00:00Z', S(2), 10),
    turn('2026-11-09T10:00:00Z', S(2), 1),
    // Written out of order within a day, not a restart: the later line holds the higher cost.
    turn('2026-11-09T10:05:00Z', S(3), 5, 5),
    turn('2026-11-09T10:00:00Z', S(3), 4, 4),
    turn('2026-11-06T10:00:00Z', S(4), 2, 2),
    turn('2026-11-09T10:00:00Z', S(4), 6, 4),
  ]
  scratch({ events }, config => {
    const out = lines(config)
    assert.match(find(out, 'spend'), /cost known for 3 of 4 sessions/)
    assert.equal(find(out, '  restarted:'), '  restarted: 2 resumed sessions whose cumulative cost restarted lower: 1 summed from their per-turn costs, 1 n/a')
    // S(1) 3 (1 + 2, not 0 nor the excess), S(3) 5 (cumulative, no restart), S(4) 4: the three known; S(2) is n/a.
    assert.match(find(out, '  acme/app '), /^ {2}acme\/app +product +\$12\.00 /)
  })
})

test('ancestry: several siblings that agree, the nearest checkout above wins over those below, a session with an explicit project still anchors its directory, and a line says only what happened', () => {
  const only = (events: Record<string, unknown>[], repositories: Record<string, string>): string[] => {
    let out: string[] = []
    scratch({ events }, config => { out = lines(config, { repositoryAt: dir => repositories[dir] }) })
    return out
  }
  const siblings = only([ended('2026-11-10', S(1), 1, { cwd: '/w/tool/a' }), ended('2026-11-10', S(2), 1, { cwd: '/w/tool/b' }), ended('2026-11-10', S(3), 5, { cwd: '/w/tool/gone' })], { '/w/tool/a': 'acme/tool', '/w/tool/b': 'acme/tool' })
  assert.match(find(siblings, '  acme/tool '), /^ {2}acme\/tool +tool +\$7\.00 /)
  assert.equal(find(siblings, '  attribution:'), '  attribution: 1 by the ancestry of a directory that names no repository; 0 left unattributed')
  assert.equal(find(siblings, '  restarted:'), 'missing   restarted:')
  const nested = only([ended('2026-11-10', S(1), 1, { cwd: '/q/main' }), ended('2026-11-10', S(2), 1, { cwd: '/q/main/nested' }), ended('2026-11-10', S(3), 5, { cwd: '/q/main/gone' })], { '/q/main': 'acme/app', '/q/main/nested': 'acme/other' })
  assert.match(find(nested, '  acme/app '), /^ {2}acme\/app +product +\$6\.00 /)
  const explicit = only([ended('2026-11-10', S(1), 1, { cwd: '/p/a', project: 'acme/other' }), ended('2026-11-10', S(2), 5, { cwd: '/p/gone' })], { '/p/a': 'acme/app' })
  assert.match(find(explicit, '  acme/app '), /^ {2}acme\/app +product +\$5\.00 /)
  assert.match(find(explicit, '  acme/other '), /^ {2}acme\/other +product +\$1\.00 /)
  // An orchestrator run from its data directory names the pull requests of one repository: its spend is that repository's.
  // Seen 2026-12-23: the tool's own orchestrator, 120 dollars of the week, was read as unattributed. One that names two stays so.
  const pull = (session: string, repo: string, pr: number): Record<string, unknown> => ev('2026-11-10T08:00:00Z', 'tool_call', session, { target: { repo, pr } })
  const named = only([
    ended('2026-11-10', S(1), 4, { cwd: '/data' }), pull(S(1), 'Acme/Tool', 7), pull(S(1), 'acme/tool', 8),
    ended('2026-11-10', S(2), 2, { cwd: '/data' }), pull(S(2), 'acme/tool', 7), pull(S(2), 'acme/app', 3),
  ], {})
  assert.match(find(named, '  acme/tool '), /^ {2}acme\/tool +tool +\$4\.00 /)
  assert.match(find(named, '  unattributed'), /^ {2}unattributed +unattributed +\$2\.00 /)
  assert.equal(find(named, '  attribution:'), '  attribution: 0 by the ancestry of a directory that names no repository, 1 by the one repository whose pull requests the session names; 1 left unattributed (1 directory names no repository, no known checkout around it)')
  const alone = only([ended('2026-11-10', S(1), 5, { cwd: '/z/gone' })], {})
  assert.equal(find(alone, '  attribution:'), '  attribution: 0 by the ancestry of a directory that names no repository; 1 left unattributed (1 directory names no repository, no known checkout around it)')
  // The nearest checkout above wins over the checkouts below a nearer directory, nested repositories included.
  const mono = only([ended('2026-11-10', S(1), 1, { cwd: '/w/mono' }), ended('2026-11-10', S(2), 1, { cwd: '/w/mono/vendor/lib' }), ended('2026-11-10', S(3), 5, { cwd: '/w/mono/vendor/gone' })], { '/w/mono': 'acme/app', '/w/mono/vendor/lib': 'acme/other' })
  assert.match(find(mono, '  acme/app '), /^ {2}acme\/app +product +\$6\.00 /)
})

test('a restart of the cumulative cost is told from a late or equal line, and summed from the turns of the window only when each has its cost', () => {
  const turn = (ts: string, session: string, cost: number, turnCost?: number): Record<string, unknown> => ev(ts, 'turn_end', session, { cost_usd: cost, project: 'acme/app', ...(turnCost === undefined ? {} : { turn_cost_usd: turnCost }) })
  const run = (events: Record<string, unknown>[]): string[] => {
    let out: string[] = []
    scratch({ events }, config => { out = lines(config) })
    return out
  }
  // A turn then a session end at the same cumulative cost: no restart, the cumulative figure counts.
  const equal = run([turn('2026-11-09T10:00:00Z', S(1), 4, 3), ev('2026-11-09T11:00:00Z', 'session_end', S(1), { cost_usd: 4, project: 'acme/app' })])
  assert.match(find(equal, '  acme/app '), /^ {2}acme\/app +product +\$4\.00 /)
  assert.equal(find(equal, '  restarted:'), 'missing   restarted:')
  // A rise (1, 5) then a restart (2): the sum of the turns, not the highest cost.
  const rise = run([turn('2026-11-09T10:00:00Z', S(1), 1, 1), turn('2026-11-09T11:00:00Z', S(1), 5, 4), turn('2026-11-09T12:00:00Z', S(1), 2, 2)])
  assert.match(find(rise, '  acme/app '), /^ {2}acme\/app +product +\$7\.00 /)
  // The session end of a restarted session carries no turn cost: it is no turn.
  const ending = run([turn('2026-11-07T10:00:00Z', S(1), 10, 10), turn('2026-11-09T10:00:00Z', S(1), 1, 1), ev('2026-11-09T11:00:00Z', 'session_end', S(1), { cost_usd: 1, project: 'acme/app' })])
  assert.match(find(ending, '  acme/app '), /^ {2}acme\/app +product +\$1\.00 /)
  // Two summed, one with no turn in the window: n/a, and the counts are told apart.
  const counts = run([
    turn('2026-11-09T10:00:00Z', S(1), 1, 1), turn('2026-11-09T11:00:00Z', S(1), 5, 4), turn('2026-11-09T12:00:00Z', S(1), 2, 2),
    turn('2026-11-07T10:00:00Z', S(2), 10, 10), turn('2026-11-09T10:00:00Z', S(2), 1, 1),
    turn('2026-11-07T10:00:00Z', S(3), 10, 10), ev('2026-11-09T11:00:00Z', 'session_end', S(3), { cost_usd: 1, project: 'acme/app' }),
  ])
  assert.equal(find(counts, '  restarted:'), '  restarted: 3 resumed sessions whose cumulative cost restarted lower: 2 summed from their per-turn costs, 1 n/a')
  assert.match(find(counts, 'spend'), /cost known for 2 of 3 sessions/)
  // A turn with no figure at all (no cost, no turn cost): the sum is incomplete, n/a.
  const bare = run([turn('2026-11-07T10:00:00Z', S(1), 10, 10), turn('2026-11-09T10:00:00Z', S(1), 1, 1), ev('2026-11-09T11:00:00Z', 'turn_end', S(1), { project: 'acme/app' })])
  assert.match(find(bare, '  restarted:'), /0 summed from their per-turn costs, 1 n\/a$/)
  // A restarted session with nothing in the window is no session of the week.
  const idle = run([turn('2026-11-03T10:00:00Z', S(1), 10, 10), turn('2026-11-04T10:00:00Z', S(1), 1, 1), turn('2026-11-09T10:00:00Z', S(2), 2, 2)])
  assert.equal(find(idle, '  restarted:'), 'missing   restarted:')
  assert.match(find(idle, 'spend'), /cost known for 1 of 1 sessions/)
  // One turn with its cost and one without: a partial sum is never printed.
  const mixed = run([turn('2026-11-07T10:00:00Z', S(1), 10, 10), turn('2026-11-09T10:00:00Z', S(1), 1, 1), turn('2026-11-09T11:00:00Z', S(1), 3)])
  assert.equal(find(mixed, '  restarted:'), '  restarted: 1 resumed sessions whose cumulative cost restarted lower: 0 summed from their per-turn costs, 1 n/a')
  assert.match(find(mixed, 'spend'), /cost known for 0 of 1 sessions/)
})

test('the medians are of three or more unsorted values, the middle one and not the mean: delays, lives, first turns, lines', () => {
  const min = (n: number): number => n * 60_000
  const orchestrator = (n: number, day: string, context: number, hours: number): Record<string, unknown>[] => [
    ev(`${day}T08:00:00Z`, 'session_start', S(n), { role: 'orchestrator' }),
    ev(`${day}T08:01:00Z`, 'turn_end', S(n), { context_tokens: context }),
    ev(`${day}T09:00:00Z`, 'session_end', S(n), { duration_ms: hours * 3_600_000, role: 'orchestrator' }),
  ]
  // Lives 6 h, 1 h, 2 h (mean 3 h, median 2 h); first turns 90k, 30k, 40k (mean 53k, median 40k).
  const events = [...orchestrator(1, '2026-11-10', 90_000, 6), ...orchestrator(2, '2026-11-10', 30_000, 1), ...orchestrator(3, '2026-11-11', 40_000, 2)]
  // Lines 90, 10, 20 minutes (mean 40, median 20), in that order.
  const row = (id: number, minutes: number): string => JSON.stringify({ id, opened: '2026-11-10T08:00:00Z', closed: new Date(Date.parse('2026-11-10T08:00:00Z') + min(minutes)).toISOString(), state: 'closed' })
  // Delays 50, 10, 20 minutes (mean 27, median 20), in that order of number.
  const at = (m: number): string => new Date(Date.parse('2026-11-10T08:00:00Z') + min(m)).toISOString()
  const prs = merged([[1, '2026-11-10T08:00:00Z', at(50)], [2, '2026-11-10T08:00:00Z', at(10)], [3, '2026-11-10T08:00:00Z', at(20)]])
  scratch({ events, record: [row(1, 90), row(2, 10), row(3, 20)] }, config => {
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': prs }, runs: { 'acme/tool': '[]' } }) })
    assert.equal(find(out, '2 '), '2 life of an orchestrator session: median 2.0 h over 3 orchestrator sessions (target ≥ 2.0 h)')
    assert.equal(find(out, '3 '), '3 first turn of a new session: median 40k over 3 orchestrator sessions (target ≤ 60k)')
    assert.equal(find(out, '4 '), '4 delay line → merge: pull request median 20 min over 3; row → merge n/a — no row names a pull request merged in the week (target ≤ 60 min); row open → close median 20 min over 3')
  })
})

test('what happened before or after the week is read for the cost baseline only: not the turns, the end of a session, nor the pull request it names', () => {
  const events = [
    // Before the week: a baseline cost, a high turn, a call naming another pull request, a session end.
    ev('2026-11-05T10:00:00Z', 'turn_end', S(1), { cost_usd: 1, context_tokens: 300_000, project: 'acme/tool', role: 'orchestrator' }),
    ev('2026-11-05T10:01:00Z', 'tool_call', S(1), { target: { repo: 'acme/tool', pr: 9 } }),
    ev('2026-11-05T10:02:00Z', 'session_end', S(1), { duration_ms: 36_000_000, totals: { in: 5_000_000, out: 0, cache_read: 0, cache_write: 0 } }),
    // In the week.
    ev('2026-11-10T08:00:00Z', 'session_start', S(1), { role: 'orchestrator' }),
    ev('2026-11-10T08:01:00Z', 'turn_end', S(1), { cost_usd: 3, context_tokens: 50_000 }),
    ev('2026-11-10T08:02:00Z', 'tool_call', S(1), { target: { repo: 'acme/tool', pr: 7 } }),
    ev('2026-11-10T09:00:00Z', 'session_end', S(1), { duration_ms: 7_200_000, totals: { in: 100, out: 0, cache_read: 0, cache_write: 0 } }),
    // After the week.
    ev('2026-11-16T10:00:00Z', 'turn_end', S(1), { cost_usd: 99, context_tokens: 300_000 }),
    ev('2026-11-16T10:01:00Z', 'tool_call', S(1), { target: { repo: 'acme/tool', pr: 8 } }),
    ev('2026-11-16T10:02:00Z', 'session_end', S(1), { duration_ms: 72_000_000, totals: { in: 9_000_000, out: 0, cache_read: 0, cache_write: 0 } }),
  ]
  const prs = merged([[7, '2026-11-10T09:00:00Z', '2026-11-10T09:30:00Z']])
  scratch({ events }, config => {
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': prs }, runs: { 'acme/tool': '[]' } }) })
    assert.equal(find(out, '1 '), '1 context height: 0 of 1 turns above 300k (0 %), peak 50k; orchestrator 0/1 median 50k')
    assert.equal(find(out, '2 '), '2 life of an orchestrator session: median 2.0 h over 1 orchestrator sessions (target ≥ 2.0 h)')
    assert.equal(find(out, '3 '), '3 first turn of a new session: median 50k over 1 orchestrator sessions (target ≤ 60k)')
    assert.equal(find(out, '  acme/tool#7 '), '  acme/tool#7    30 min  $2.00')
    assert.match(find(out, '  acme/tool '), /^ {2}acme\/tool +tool +\$2\.00 +0k$/)
  })
})

/** A learning journal event of version 1, shaped as the contract writes it; `random` makes its name distinct. */
const journaled = (at: string, plugin: string, code: string, random: string, kind = 'refusal'): [string, Record<string, unknown>] => {
  const id = `${at.replace(/[-:]/g, '')}-${random}`
  return [`${plugin}/journal/${id}`, { v: 1, id, at, kind, source: { plugin, code }, subject: { repo: null, pr: null, head: null }, context: { role: null, mode: null, paths: [], languages: [], session: null }, evidence: [], trust: 'computed' }]
}

test('refusals by guard source: the week\'s refusals of the learning journals, per plugin and guard code, most first, never one total', () => {
  const journals = Object.fromEntries([
    journaled('2026-11-09T10:00:00Z', 'github', 'github.ready.missing-review', '00000001'),
    // The evening of the 7th UTC is the 8th in Paris: the week's first day.
    journaled('2026-11-07T23:30:00Z', 'acme', 'acme.guard.alpha', '0000000a'),
    journaled('2026-11-12T09:00:00Z', 'acme', 'acme.guard.beta', '0000000b'),
    journaled('2026-11-10T10:00:00Z', 'github', 'github.ready.missing-review', '00000002'),
    journaled('2026-11-10T11:00:00Z', 'orchestrator', 'orchestrator.stop.declared-wait', '00000003'),
    journaled('2026-11-11T11:00:00Z', 'github', 'github.ready.missing-e2e', '00000004'),
    journaled('2026-11-11T12:00:00Z', 'github', 'github.ready.missing-e2e', '00000005'),
    journaled('2026-11-11T13:00:00Z', 'github', 'github.ready.missing-e2e', '00000006'),
    // Out of the week or not a refusal: the evening of the 14th UTC is the 15th in Paris, the 7th is before the week, a finding is no refusal.
    journaled('2026-11-14T23:30:00Z', 'github', 'github.ready.missing-review', '00000007'),
    journaled('2026-11-07T10:00:00Z', 'github', 'github.ready.missing-review', '00000008'),
    journaled('2026-11-10T10:00:00Z', 'norms', 'norms.check.open-finding', '00000009', 'finding'),
  ])
  const events = [
    ev('2026-11-10T10:00:00Z', 'tool_call', S(1), { outcome: 'refused', decided_by: 'plugin:github' }),
    ev('2026-11-10T10:00:00Z', 'tool_call', S(2), { outcome: 'refused', decided_by: 'plugin:acme-tool' }),
    ev('2026-11-11T12:00:00Z', 'session_summary', S(3), { refusals: { 'plugin:acme-bot': 2, user: 1, 'plugin:acme-none': 0 } }),
  ]
  scratch({ journals, events }, config => {
    writeFileSync(join(config, 'github', 'journal', 'folded.json'), '[]')
    writeFileSync(join(config, 'github', 'journal', 'torn.json'), '{')
    const out = lines(config)
    const at = out.indexOf('refusals by guard source (the learning journals: plugin and guard code)')
    assert.notEqual(at, -1)
    assert.deepEqual(out.slice(at + 1, at + 6).map(l => l.trim().split(/\s+/)), [
      ['github', 'github.ready.missing-e2e', '3'],
      ['github', 'github.ready.missing-review', '2'],
      // Equal counts sort by plugin then code.
      ['acme', 'acme.guard.alpha', '1'],
      ['acme', 'acme.guard.beta', '1'],
      ['orchestrator', 'orchestrator.stop.declared-wait', '1'],
    ])
    // The coverage: what the table counts against the role table's total, and the plugins that refused with no journal (a decider that refused nothing is not one).
    assert.equal(out[at + 6], '  coverage: this table counts 8 refusals, the role table 5; no journal for acme-bot, acme-tool')
    assert.match(out[0] ?? '', / \(1 unreadable event lines or files left out\)$/)
  })
  // A journal directory with nothing but its fold file or an audit event, and a journal that is a file: nothing counted, nothing unreadable but the file.
  const [auditName, auditBody] = journaled('2026-11-10T10:00:00Z', 'norms', 'norms.step.review', '0000000c')
  const [invalidName, invalidBody] = journaled('2026-11-10T10:00:00Z', 'norms', 'norms.guard.invalid', '0000000d')
  const quiet = { 'github/journal/folded': [], [auditName]: { ...auditBody, v: 2, kind: 'link', fact: { record: null, row: null, session: null, goal: null, prs: [] } }, [invalidName]: { ...invalidBody, stray: true } }
  scratch({ journals: quiet }, config => {
    mkdirSync(join(config, 'orchestrator'), { recursive: true })
    writeFileSync(join(config, 'orchestrator', 'journal'), 'x')
    const out = lines(config)
    assert.ok(out.includes('  none in the journals for the week'))
    assert.ok(out.includes('  coverage: this table counts 0 refusals, the role table 0; no journal for any plugin that refused'))
    // The invalid event and the journal that is a file are counted, the fold file and the audit event are not.
    assert.match(out[0] ?? '', / \(2 unreadable event lines or files left out\)$/)
  })
  scratch({}, config => {
    const out = lines(config)
    assert.ok(out.includes('  none in the journals for the week'))
    assert.deepEqual(out.slice(out.indexOf('role          refusals  by a plugin  by a settings hook') + 1, out.indexOf('role          refusals  by a plugin  by a settings hook') + 6).map(l => l.trim().split(/\s+/)), [['orchestrator', '0', '0', '0'], ['coordinator', '0', '0', '0'], ['auditor', '0', '0', '0'], ['worker', '0', '0', '0'], ['other', '0', '0', '0']])
  })
})

test('refusals by role: the five roles, each with its refusals and those of a plugin, a role the report does not name counted as other', () => {
  const refused = (ts: string, session: string, role: string | undefined, decider: string): Record<string, unknown> => ev(ts, 'tool_call', session, { outcome: 'refused', decided_by: decider, ...(role === undefined ? {} : { role }) })
  const events = [
    refused('2026-11-10T10:00:00Z', S(1), 'orchestrator', 'plugin:github'),
    refused('2026-11-10T10:01:00Z', S(1), 'orchestrator', 'user'),
    refused('2026-11-11T10:00:00Z', S(2), 'agent', 'hook'),
    // A session with no live call counts its summary's refusals, under its role.
    ev('2026-11-11T12:00:00Z', 'session_summary', S(3), { role: 'auditor', refusals: { 'plugin:github': 2, user: 3 } }),
    refused('2026-11-12T10:00:00Z', S(4), 'reviewer', 'plugin:norms'),
    refused('2026-11-12T10:00:00Z', S(5), undefined, 'auto_mode'),
    // A session with live calls and a summary counts its live calls only.
    refused('2026-11-13T10:00:00Z', S(7), 'coordinator', 'plugin:github'),
    ev('2026-11-13T12:00:00Z', 'session_summary', S(7), { role: 'coordinator', refusals: { 'plugin:github': 4 } }),
    // Outside the week, in Paris days: the 7th at 23:30 UTC is the 8th (inside), the 14th at 23:30 UTC is the 15th (outside), and a summary of the 1st.
    refused('2026-11-07T23:30:00Z', S(8), 'agent', 'hook'),
    refused('2026-11-14T23:30:00Z', S(9), 'agent', 'hook'),
    refused('2026-11-01T10:00:00Z', S(6), 'coordinator', 'hook'),
    ev('2026-11-01T12:00:00Z', 'session_summary', S(10), { role: 'auditor', refusals: { 'plugin:github': 6 } }),
  ]
  scratch({ events }, config => {
    const out = lines(config)
    const at = out.indexOf('role          refusals  by a plugin  by a settings hook')
    assert.notEqual(at, -1)
    assert.deepEqual(out.slice(at + 1, at + 6).map(l => l.trim().split(/\s+/)), [
      ['orchestrator', '2', '1', '0'],
      ['coordinator', '1', '1', '0'],
      ['auditor', '5', '2', '0'],
      ['worker', '2', '0', '2'],
      ['other', '2', '1', '0'],
    ])
  })
})

const PROMPTS = { budgets: { alpha: { tokens: 800, budget: 900 }, beta: { tokens: 500, budget: 500 } }, duplicates: { count: 3, ceiling: 4 }, faults: [] }
const RULES = { plugins: [{ plugin: 'alpha', rules: 10, byCode: 6, byEval: 1, left: 3 }, { plugin: 'beta', rules: 5, byCode: 5, byEval: 0, left: 0 }, { plugin: 'gamma', rules: 4, byCode: 0, byEval: 1, left: 3 }] }
const lineOf = (out: string[], name: string): string => out.find(l => l.startsWith(`${name}:`)) ?? `missing ${name}`

test('prompt budgets: every plugin at or under its budget, by plugin', () => {
  scratch({}, config => {
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: PROMPTS, rules: RULES }) }), 'prompt budgets'), 'prompt budgets: all 2 plugins within their budget (alpha 800/900, beta 500/500)')
  })
})

test('prompt budgets: the plugins over their budget, or with none, come first and the rest after', () => {
  scratch({}, config => {
    const prompts = { ...PROMPTS, budgets: { alpha: { tokens: 950, budget: 900 }, beta: { tokens: 500, budget: 500 }, gamma: { tokens: 10, budget: null } }, faults: ['x'] }
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts, rules: RULES }) }), 'prompt budgets'), 'prompt budgets: 2 of 3 plugins over their budget (alpha 950/900, gamma 10/no budget); within: (beta 500/500)')
  })
})

test('prompt budgets: a script that fails but printed its figures is read, one that printed none is n/a with its reason', () => {
  scratch({}, config => {
    const failing: Check = () => ({ status: 1, stdout: JSON.stringify(PROMPTS), stderr: 'a fault' })
    assert.match(lineOf(lines(config, { check: failing }), 'prompt budgets'), /^prompt budgets: all 2 plugins within/)
    assert.equal(lineOf(lines(config), 'prompt budgets'), 'prompt budgets: n/a — npm run prompts in /nowhere printed no JSON: no prompts in /nowhere')
    assert.match(lineOf(lines(config, { check: checkFor({ prompts: 'nope' }) }), 'prompt budgets'), /^prompt budgets: n\/a — npm run prompts in \/nowhere printed no JSON$/)
    assert.match(lineOf(lines(config, { check: checkFor({ prompts: '[]' }) }), 'prompt budgets'), /n\/a — npm run prompts answered something else than an object/)
    assert.match(lineOf(lines(config, { check: checkFor({ prompts: {} }) }), 'prompt budgets'), /n\/a — npm run prompts listed no plugin/)
    assert.match(lineOf(lines(config, { check: checkFor({ prompts: { budgets: { a: {} } } }) }), 'prompt budgets'), /n\/a — npm run prompts listed no plugin or a plugin without its tokens/)
  })
})

test('duplicates: the count against its ceiling, within at the ceiling and over above it', () => {
  scratch({}, config => {
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: PROMPTS }) }), 'duplicates'), 'duplicates: 3 sentences said more than once, ceiling 4: within')
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: { ...PROMPTS, duplicates: { count: 4, ceiling: 4 } } }) }), 'duplicates'), 'duplicates: 4 sentences said more than once, ceiling 4: within')
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: { ...PROMPTS, duplicates: { count: 5, ceiling: 4 } } }) }), 'duplicates'), 'duplicates: 5 sentences said more than once, ceiling 4: over')
  })
})

test('one plugin or one sentence is not plural', () => {
  scratch({}, config => {
    const one = { budgets: { alpha: { tokens: 1, budget: 2 } }, duplicates: { count: 1, ceiling: 1 } }
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: one }) }), 'prompt budgets'), 'prompt budgets: all 1 plugin within their budget (alpha 1/2)')
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: { ...one, budgets: { alpha: { tokens: 3, budget: 2 } } } }) }), 'prompt budgets'), 'prompt budgets: 1 of 1 plugin over their budget (alpha 3/2)')
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: one }) }), 'duplicates'), 'duplicates: 1 sentence said more than once, ceiling 1: within')
  })
})

test('duplicates: n/a with the reason when the script gave none or no figure', () => {
  scratch({}, config => {
    assert.match(lineOf(lines(config), 'duplicates'), /^duplicates: n\/a — npm run prompts in \/nowhere printed no JSON/)
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: { budgets: PROMPTS.budgets } }) }), 'duplicates'), 'duplicates: n/a — npm run prompts gave no count or no ceiling')
  })
})

test('rules held by prose alone: the totals and the plugins that have some', () => {
  scratch({}, config => {
    assert.equal(lineOf(lines(config, { check: checkFor({ prompts: PROMPTS, rules: RULES }) }), 'rules held by prose alone'), 'rules held by prose alone: 6 of 19 (held by code 11, named by an eval 2); by plugin: alpha 3, gamma 3')
    const none = { plugins: [{ plugin: 'alpha', rules: 2, byCode: 2, byEval: 0, left: 0 }] }
    assert.equal(lineOf(lines(config, { check: checkFor({ rules: none }) }), 'rules held by prose alone'), 'rules held by prose alone: 0 of 2 (held by code 2, named by an eval 0)')
  })
})

test('rules held by prose alone: n/a with the reason when the script gave none or no counts', () => {
  scratch({}, config => {
    assert.match(lineOf(lines(config), 'rules held by prose alone'), /^rules held by prose alone: n\/a — npm run rules in \/nowhere printed no JSON: no rules in \/nowhere$/)
    assert.equal(lineOf(lines(config, { check: checkFor({ rules: { plugins: [{ plugin: 'a' }] } }) }), 'rules held by prose alone'), 'rules held by prose alone: n/a — npm run rules gave no counts per plugin')
    assert.equal(lineOf(lines(config, { check: checkFor({ rules: {} }) }), 'rules held by prose alone'), 'rules held by prose alone: n/a — npm run rules gave no counts per plugin')
    assert.equal(lineOf(lines(config, { check: checkFor({ rules: { plugins: [] } }) }), 'rules held by prose alone'), 'rules held by prose alone: n/a — npm run rules gave no counts per plugin')
  })
})

test('the three lines come after the six figures, and the scripts run in the report\'s working directory', () => {
  scratch({}, config => {
    const asked: string[] = []
    const check: Check = (checkout, script) => { asked.push(`${script}@${checkout}`); return checkFor({ prompts: PROMPTS, rules: RULES })(checkout, script) }
    const out = lines(config, { check, cwd: '/checkout' })
    assert.deepEqual(asked, ['prompts@/checkout', 'rules@/checkout'])
    assert.deepEqual(out.slice(-4).map(l => l.split(':')[0]), ['', 'prompt budgets', 'duplicates', 'rules held by prose alone'])
    assert.ok(out.findIndex(l => l.startsWith('6 main green')) < out.indexOf(lineOf(out, 'prompt budgets')))
  })
})

const MIN = 60_000
const usageOf = (cache_read_input_tokens: number, cache_creation_input_tokens: number): Record<string, unknown> => ({ input_tokens: 2, output_tokens: 9, cache_read_input_tokens, cache_creation_input_tokens })
/** An api_call at `ts`, ending a second later. */
const apiCall = (session: string, ts: string, prompt: string, message: string, usage: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ev(ts, 'api_call', session, { prompt, message, end: new Date(Date.parse(ts) + 1000).toISOString(), usage, ...extra })

test('cold rewrites: computed from the calls\' times, per role, by the idle gap\'s bucket; a session\'s first call, a warm one and a small write are not cold', () => {
  // Each turn is one call lasting a second; the gaps run from a call's end to the next one's start.
  const gaps = [20, 54, 55, 65, 66, 120]
  const writes = [300, 41_000, 42_000, 43_000, 44_000, 5_000]
  let start = Date.parse('2026-11-09T09:00:00Z')
  const events: Record<string, unknown>[] = [apiCall(S(1), new Date(start).toISOString(), 'p0', 'm0', usageOf(0, 40_000), { role: 'orchestrator' })]
  gaps.forEach((gap, i) => {
    start += 1000 + gap * MIN
    events.push(apiCall(S(1), new Date(start).toISOString(), `p${i + 1}`, `m${i + 1}`, usageOf(i === 0 ? 40_000 : 0, writes[i] ?? 0)))
  })
  events.push(apiCall(S(2), '2026-11-10T09:00:00.000Z', 'q1', 'n1', usageOf(0, 20_000), { role: 'agent' }), apiCall(S(2), '2026-11-10T10:30:00.000Z', 'q2', 'n2', usageOf(0, 20_000)))
  // Before the week: not counted.
  events.push(apiCall(S(3), '2026-11-02T09:00:00.000Z', 'r1', 'k1', usageOf(0, 99_000), { role: 'agent' }), apiCall(S(3), '2026-11-02T11:00:00.000Z', 'r2', 'k2', usageOf(0, 99_000)))
  scratch({ events }, config => {
    const line = find(lines(config), 'cold rewrites: ').split(' — ')[0]
    assert.equal(line, 'cold rewrites: orchestrator 4 of 6 (170k written; <55 min 1 (41k), 55-65 min 2 (85k), >65 min 1 (44k)); worker 1 of 1 (20k written; <55 min 0 (0k), 55-65 min 0 (0k), >65 min 1 (20k))')
  })
})

test('a session whose calls carry the former role agent is counted as a worker\'s', () => {
  const events = [apiCall(S(2), '2026-11-10T09:00:00.000Z', 'q1', 'n1', usageOf(0, 20_000), { role: 'agent' }), apiCall(S(2), '2026-11-10T10:30:00.000Z', 'q2', 'n2', usageOf(0, 20_000))]
  scratch({ events }, config => {
    assert.match(find(lines(config), 'cold rewrites: '), /^cold rewrites: worker 1 of 1 \(20k written;/)
  })
})

test('cold rewrites: a call read by the live writer and again by a backfill is one; several calls under one prompt are one turn; n/a when no turn follows another', () => {
  const live = apiCall(S(1), '2026-11-09T09:00:00.000Z', 'p1', 'm1', usageOf(0, 30_000), { role: 'agent' })
  const second = apiCall(S(1), '2026-11-09T11:00:00.000Z', 'p2', 'm2', usageOf(0, 30_000))
  const within = apiCall(S(1), '2026-11-09T11:00:30.000Z', 'p2', 'm3', usageOf(0, 30_000))
  scratch({ events: [live, live, second, second, within] }, config => {
    assert.match(find(lines(config), 'cold rewrites: '), /^cold rewrites: worker 1 of 1 \(30k written; <55 min 0 \(0k\), 55-65 min 0 \(0k\), >65 min 1 \(30k\)\)/)
  })
  scratch({ events: [live] }, config => {
    assert.match(find(lines(config), 'cold rewrites: '), /^cold rewrites: n\/a — /)
  })
})

test('cold rewrites: the write floor is inclusive, a write not above the read is warm, a session with no role is other, a first call after the week is not counted', () => {
  const events = [
    apiCall(S(1), '2026-11-09T09:00:00.000Z', 'p0', 'm0', usageOf(0, 1)),
    // Exactly the floor, more than it read: cold.
    apiCall(S(1), '2026-11-09T11:00:00.000Z', 'p1', 'm1', usageOf(9_999, 10_000)),
    // One token under the floor: not cold.
    apiCall(S(1), '2026-11-09T13:00:00.000Z', 'p2', 'm2', usageOf(0, 9_999)),
    // Above the floor but not above what it read: warm.
    apiCall(S(1), '2026-11-09T15:00:00.000Z', 'p3', 'm3', usageOf(50_000, 50_000)),
    // After the week's end: not counted.
    apiCall(S(1), '2026-11-20T09:00:00.000Z', 'p4', 'm4', usageOf(0, 90_000)),
  ]
  scratch({ events }, config => {
    assert.match(find(lines(config), 'cold rewrites: '), /^cold rewrites: other 1 of 3 \(10k written; <55 min 0 \(0k\), 55-65 min 0 \(0k\), >65 min 1 \(10k\)\)/)
  })
})

test('api_call events enter no cost, context or token figure of the report', () => {
  const events = [
    ev('2026-11-09T09:00:00Z', 'turn_end', S(1), { cost_usd: 5, turn_cost_usd: 5, context_tokens: 350_000 }),
    apiCall(S(1), '2026-11-09T09:30:00.000Z', 'p1', 'm1', usageOf(0, 30_000)),
  ]
  scratch({ events }, config => {
    assert.match(find(lines(config), '1 context height'), /^1 context height: 1 of 1 turns above 300k/)
  })
})

test('cold rewrites: a subagent\'s calls (`agent`) are its own loop, not its session\'s: they make no turn of the session', () => {
  const events = [
    apiCall(S(1), '2026-11-09T09:00:00.000Z', 'p1', 'm1', usageOf(0, 30_000), { role: 'agent' }),
    apiCall(S(1), '2026-11-09T11:00:00.000Z', 'x1', 'a1', usageOf(0, 30_000), { agent: 'c1' }),
  ]
  scratch({ events }, config => {
    assert.match(find(lines(config), 'cold rewrites: '), /^cold rewrites: n\/a — /)
  })
})

test('unit costs per day: the section reads the price file, the merged pull requests and the dispatch record, after the cold rewrites and before the six figures', () => {
  const events = [
    ev('2026-11-09T10:00:00Z', 'turn_end', S(1), { role: 'agent', launch_tier: 'deep', effort: 'xhigh', turn_cost_usd: 4 }),
    ev('2026-11-09T10:05:00Z', 'agent_closed', S(2), { kind: 'subagent', child: 'r1', run: 1, lens: 'correctness', models: ['claude-sonnet-5-5'], effort: 'high', target: { repo: 'acme/tool', pr: 5 }, range: 'main..abc1234def56' }),
    ev('2026-11-09T10:05:00Z', 'api_call', S(2), { agent: 'r1', message: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1_000_000, output_tokens: 100_000 } }),
    ev('2026-11-12T10:00:00Z', 'escape', S(3), { source: 'pull_request', names: ['acme/tool#5'] }),
  ]
  const closed = (id: number, at: string, rounds: number): string => JSON.stringify({ id, state: 'closed', opened: '2026-11-09T08:00:00Z', closed: at, rounds })
  const record = [closed(1, '2026-11-09T12:00:00Z', 2), closed(2, '2026-11-09T13:00:00Z', 1)]
  scratch({ events, record }, config => {
    mkdirSync(join(config, 'claude-orchestrator', 'routing'), { recursive: true })
    writeFileSync(join(config, 'claude-orchestrator', 'routing', 'prices.json'), JSON.stringify({ 'claude-sonnet-5-5': { input: 2, output: 10, cache_write_5m: 2.5, cache_write_1h: 4, cache_read: 0.2 } }))
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': merged([[5, '2026-11-08T09:00:00Z', '2026-11-09T11:00:00Z']]) }, runs: { 'acme/tool': '[]' } }) })
    assert.ok(out.includes('  2026-11-09  deep/xhigh $4.00 (1 sessions)'), out.join('\n'))
    assert.ok(out.includes('  2026-11-09  claude-sonnet-5-5/high $3.00 (1 readers)'), out.join('\n'))
    assert.ok(out.includes('  2026-11-09  1 readers, 1 merged = 1.0 per pull request'), out.join('\n'))
    assert.ok(out.includes('  2026-11-09  1 of 2 (50 %)'), out.join('\n'))
    assert.ok(out.includes('      acme/tool#5: read at abc1234def56 by 1 reader(s) on claude-sonnet-5-5/high'), out.join('\n'))
    assert.ok(out.indexOf('unit costs per day (API list prices, an equivalent and never a bill; Paris days)') > out.findIndex(l => l.startsWith('cold rewrites: ')))
    assert.ok(out.findIndex(l => l.startsWith('unit cost moved')) < out.findIndex(l => l.startsWith('1 context height')))
  })
})

test('unit costs per day: with no price file, no merged pull request listing and no dispatch record, each figure says n/a and why', () => {
  scratch({}, config => {
    const out = lines(config)
    assert.match(find(out, '  review readers: '), /^ {2}review readers: n\/a — .*prices\.json is not readable \(ENOENT\)$/)
    assert.match(find(out, '  2026-11-08  0 readers'), /merged pull requests: n\/a/)
    assert.match(find(out, '  n/a — no closed row'), /any readable dispatch record/)
  })
})

test('unit costs per day: the price file is read where ORCHESTRATOR_STATE_DIR names the protected root', () => {
  scratch({ events: [ev('2026-11-09T10:05:00Z', 'agent_closed', S(2), { kind: 'subagent', child: 'r1', lens: 'tests', models: ['claude-sonnet-5-5'], effort: 'high' }), ev('2026-11-09T10:05:00Z', 'api_call', S(2), { agent: 'r1', message: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1_000_000 } })] }, (config, dir) => {
    mkdirSync(join(dir, 'state', 'routing'), { recursive: true })
    writeFileSync(join(dir, 'state', 'routing', 'prices.json'), JSON.stringify({ 'claude-sonnet-5-5': { input: 2, output: 10, cache_write_5m: 2.5, cache_write_1h: 4, cache_read: 0.2 } }))
    assert.ok(lines(config, { env: { ORCHESTRATOR_STATE_DIR: join(dir, 'state') } }).includes('  2026-11-09  claude-sonnet-5-5/high $2.00 (1 readers)'))
  })
})

test('unit costs per day: a Paris day is not a UTC day, the day before the window is read for the flag, and a closed row with no rounds is left out', () => {
  const turnAt = (ts: string, session: string, cost: number): Record<string, unknown> => ev(ts, 'turn_end', session, { role: 'agent', launch_tier: 'deep', effort: 'high', turn_cost_usd: cost })
  const events = [
    // 2026-11-07 23:30 UTC is the Paris day 2026-11-08, the window's first; 2026-11-08 23:30 UTC is the 9th.
    ...Array.from({ length: 5 }, (_, i) => turnAt('2026-11-07T23:30:00Z', S(10 + i), 1)),
    ...Array.from({ length: 5 }, (_, i) => turnAt('2026-11-08T23:30:00Z', S(20 + i), 2)),
    // Two Paris days before the window: read for nothing.
    turnAt('2026-11-06T10:00:00Z', S(30), 50),
  ]
  scratch({ events, record: [JSON.stringify({ id: 1, state: 'closed', opened: '2026-11-09T08:00:00Z', closed: '2026-11-09T12:00:00Z' })] }, config => {
    const out = lines(config)
    assert.ok(out.includes('  2026-11-08  deep/high $1.00 (5 sessions)'), out.join('\n'))
    assert.ok(out.includes('  2026-11-09  deep/high $2.00 (5 sessions)'), out.join('\n'))
    assert.ok(out.includes('  agent sessions deep on 2026-11-09: 1.00 → 2.00 USD (5 sessions)'), out.join('\n'))
    assert.ok(!out.some(l => l.includes('$50')))
  })
})

const call = (ts: string, session: string, message: string, context: number, prompt = 'p', extra: Record<string, unknown> = {}) =>
  ev(ts, 'api_call', session, { message, prompt, model: 'claude-opus-5-5', usage: { input_tokens: context, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...extra })
const line = (out: string[], part: string): string => out.find(l => l.includes(part)) ?? `missing ${part}`

test('spend: each day\'s weighted tokens with the share over 300k, by role and model, a call read twice counted once; the turns a module opened by cause, refused ends and repeated waits', () => {
  const events = [
    ev('2026-11-10T08:00:00Z', 'session_start', S(1), { role: 'orchestrator' }),
    call('2026-11-10T09:00:00Z', S(1), 'm1', 400_000, 'p1'),
    call('2026-11-10T09:00:00Z', S(1), 'm1', 400_000, 'p1'),
    call('2026-11-10T09:05:00Z', S(2), 'm2', 100_000, 'p2'),
    ev('2026-11-10T09:01:00Z', 'turn_end', S(1), { prompt: 'p1', opened_by: 'module', cause: 'todo-due', stop_refusals: 2 }),
    ev('2026-11-10T09:06:00Z', 'turn_end', S(2), { prompt: 'p2', opened_by: 'operator', stop_refusals: 0 }),
    ev('2026-11-10T09:00:30Z', 'tool_call', S(1), { wait_hash: 'a1' }),
    ev('2026-11-10T09:00:40Z', 'tool_call', S(1), { wait_hash: 'a1' }),
    ev('2026-11-10T09:00:50Z', 'tool_call', S(1), { wait_hash: 'b2' }),
  ]
  scratch({ events }, config => {
    const out = lines(config, { machine: 'here' })
    assert.match(line(out, 'spend by day'), /machine here only/)
    assert.equal(line(out, '  2026-11-10  0.50M'), '  2026-11-10  0.50M, 2 calls; over 300k of context 50.0 % of calls, 80.0 % of tokens')
    assert.match(line(out, 'by role:'), /by role: orchestrator 0\.40M \(80\.0 %\), other 0\.10M \(20\.0 %\)$/)
    assert.match(line(out, 'by model:'), /opus-5-5 0\.50M \(100\.0 %\)$/)
    assert.equal(line(out, 'turns a plugin'), 'turns a plugin\'s message opened, by cause: 1 of 2 turns — todo-due 1 (0.40M)')
    assert.equal(line(out, 'turn ends a stop hook'), 'turn ends a stop hook refused: 2 over 2 turns')
    assert.equal(line(out, 'declare_wait:'), 'declare_wait: 3 calls, 1 identical to the session\'s previous one')
  })
})

test('spend and efficiency of an empty week are n/a with their reason', () => {
  scratch({}, config => {
    const out = lines(config)
    assert.ok(out.includes('  2026-11-10  n/a — no api_call event'))
    assert.match(line(out, 'turns a plugin'), /n\/a — no turn of the week records/)
    assert.match(line(out, 'declare_wait:'), /n\/a — /)
    assert.match(find(out, '7 '), /^7 row without an agent: n\/a — /)
    assert.match(find(out, '8 '), /^8 merge → in service: n\/a — no deploy state/)
    assert.match(find(out, '9 '), /^9 first call of a launched orchestrator: n\/a — /)
    assert.match(find(out, '10 '), /^10 prompt tokens loaded, install to install: n\/a — no deploy state/)
    assert.match(line(out, 'operator wait:'), /n\/a — /)
    assert.match(line(out, 'sessions idle between turns:'), /n\/a — /)
    assert.match(out.join('\n'), /efficiency, the 0 dispatch rows closed in the week\n {2}n\/a — no row closed/)
  })
})

test('the deployed catalogue is the tool by default: its merges are timed to their install, and the prompt tokens compared from install to install', () => {
  const state = {
    version: 1, repo: 'acme/tool', marketplace: 'lounisbou', skipped: [], pending: false, plugins: { a: '1.0.0' },
    history: [
      { commit: 'c'.repeat(40), at: '2026-11-11T13:00:00Z', promptTokens: 900 },
      { commit: 'b'.repeat(40), at: '2026-11-10T12:00:00Z', promptTokens: 1000 },
    ],
  }
  const prs = JSON.stringify([
    { number: 1, createdAt: '2026-11-10T09:00:00Z', mergedAt: '2026-11-10T11:00:00Z', mergeCommit: { oid: 'b'.repeat(40) } },
    { number: 2, createdAt: '2026-11-11T09:00:00Z', mergedAt: '2026-11-11T10:00:00Z', mergeCommit: { oid: 'c'.repeat(40) } },
    { number: 3, createdAt: '2026-11-12T09:00:00Z', mergedAt: '2026-11-12T10:00:00Z', mergeCommit: { oid: 'd'.repeat(40) } },
  ])
  scratch({ journals: { 'deploys/lounisbou/installed': state } }, config => {
    const out = lines(config, { tools: [], gh: ghFor({ prs: { 'acme/tool': prs } }) })
    assert.match(out[0] ?? '', /tool: acme\/tool/)
    assert.equal(find(out, '8 '), '8 merge → in service: acme/tool on this machine: median 2.0 h, longest 3.0 h over 2 pull requests merged in the week, 1 not installed yet (target ≤ 2.0 h; other repositories: n/a, no log records their deploys)')
    assert.match(find(out, '10 '), /: 1000 → 900, net -100 over the week's 2 installs/)
  })
})

test('a row\'s time with no agent, its merge and its efficiency figures are read from the record; a row not timed is left out', () => {
  const record = [
    JSON.stringify({ id: 1, opened: '2026-11-10T08:00:00Z', closed: '2026-11-10T12:00:00Z', state: 'closed', class: 'c', rounds: 2, unheld_ms: 1_800_000, unheld_max_ms: 1_200_000, blocked_ms: 0, cost_usd: 4, launch: { model: 'm-1', effort: 'high' }, prs: [{ pr: 'acme/tool#1' }], from: { reviewed: true }, reads: [{ kept: { critical: 1 }, set_aside: { minor: 2 } }] }),
    JSON.stringify({ id: 2, opened: '2026-11-10T08:00:00Z', closed: '2026-11-10T09:00:00Z', state: 'closed', unheld_max_ms: 0, from: 'none' }),
    JSON.stringify({ id: 3, opened: '2026-11-14T11:00:00Z', state: 'open', phase: 'unheld', phase_since: '2026-11-14T11:00:00Z', unheld_max_ms: 0 }),
    JSON.stringify({ id: 4, opened: '2026-11-10T08:00:00Z', state: 'open' }),
  ]
  scratch({ record }, config => {
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': merged([[1, '2026-11-10T09:00:00Z', '2026-11-10T09:30:00Z']]) } }) })
    assert.match(find(out, '4 '), /row → merge median 90 min over 1 /)
    assert.match(find(out, '7 '), /: 2 of 3 rows stayed executable with no agent over 15 min, longest 60 min /)
    assert.match(line(out, 'review rounds per pull request'), /: 2\.00 \(1 pull requests of 1 rows: 0 rows with no round, 0 with one, 1 with two or more\)$/)
    assert.match(line(out, 'escaped defects'), /1 rows came from a pull request \(1 reviewed, 0 not reviewed, 0 unknown\), 1 from none$/)
    assert.match(line(out, 'review yield'), /1 readings, kept critical 1, important 0, minor 0; set aside critical 0, important 0, minor 2; 0 failed/)
    assert.match(line(out, 'cost per row:'), /median \$4\.00 over 1 of 2 rows$/)
    assert.match(line(out, 'cost per row by launch'), /: m-1\/high \$4\.00 \(1\)$/)
  })
})

test('a launched orchestrator\'s first call, the operator\'s wait and the idle time between turns', () => {
  const events = [
    ev('2026-11-10T08:00:00Z', 'session_start', S(1), { role: 'orchestrator', spawned: true }),
    ev('2026-11-10T08:00:00Z', 'session_start', S(2), { role: 'orchestrator', spawned: false }),
    call('2026-11-10T08:00:10Z', S(1), 'a', 55_000, 'p1'),
    call('2026-11-10T09:00:10Z', S(1), 'b', 60_000, 'p2'),
    // A second call of the same turn, an hour on: no gap between turns.
    call('2026-11-10T10:00:10Z', S(1), 'b2', 60_000, 'p2'),
    call('2026-11-10T08:00:10Z', S(2), 'c', 90_000, 'p1'),
    ev('2026-11-10T09:00:00Z', 'question', S(1), { source: 'round_file', status: 'answered', wait_ms: 600_000 }),
    ev('2026-11-10T09:10:00Z', 'question', S(1), { source: 'round_file', status: 'withdrawn', wait_ms: 6_000_000 }),
    ev('2026-11-10T09:20:00Z', 'question', S(1), { source: 'round_file', status: 'closed', wait_ms: 6_000_000 }),
    ev('2026-11-10T09:30:00Z', 'question', S(2), { source: 'ask_user', wait_ms: 600_000 }),
  ]
  scratch({ events }, config => {
    const out = lines(config)
    assert.equal(find(out, '9 '), '9 first call of a launched orchestrator: median 55k over 1 sessions, 1 above 50k (target ≤ 50k)')
    assert.match(line(out, 'operator wait:'), /: 2 answered questions, median 10 min, total 20 min /)
    assert.match(line(out, 'sessions idle between turns:'), /: orchestrator median 60 min over 1 gaps/)
  })
})

test('a journal that dropped events says from when it is counted; a `.brief` beside the measures is no damage', () => {
  const kept = Object.fromEntries([journaled('2026-11-11T10:00:00Z', 'github', 'github.ready.missing-e2e', '0000000c')])
  scratch({ journals: { ...kept, 'github/journal/folded': { v: 1 } }, measure: { [S(1)]: { version: 1 } } }, config => {
    writeFileSync(join(config, 'claude-orchestrator', 'measure', `${S(1)}.brief`), '/b/brief.md\n')
    const out = lines(config)
    assert.doesNotMatch(out[0] ?? '', /unreadable/)
    assert.match(line(out, 'period: github'), /^ {2}period: github is counted from 2026-11-11 11:00 \(Paris\) only/)
  })
})

/** A call whose every count differs, so that each term of the weighting shows in the total. */
const spent = (ts: string, session: string, message: string, input: number, read: number, write: number, hour: number, output: number) =>
  ev(ts, 'api_call', session, { message, prompt: message, model: 'claude-opus-5-5', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write, cache_creation: { ephemeral_5m_input_tokens: write - hour, ephemeral_1h_input_tokens: hour } } })

test('spend weighs each count of a call at its rate; the context over 300k and the first call are the input and both sides of the cache', () => {
  const events = [
    ev('2026-11-10T08:00:00Z', 'session_start', S(1), { role: 'orchestrator', spawned: true }),
    // 40 000 + 0.1 × 300 000 + 1.25 × 10 000 + 2 × 20 000 + 5 × 8 000 = 162 500, over a context of 370 000.
    spent('2026-11-10T09:00:00Z', S(1), 'big', 40_000, 300_000, 30_000, 20_000, 8_000),
    // 1 000 + 200 + 5 000 + 500 = 6 700, over a context of 7 000.
    spent('2026-11-10T09:05:00Z', S(2), 'small', 1_000, 2_000, 4_000, 0, 100),
  ]
  scratch({ events }, config => {
    const out = lines(config)
    assert.equal(line(out, '  2026-11-10  0.'), '  2026-11-10  0.17M, 2 calls; over 300k of context 50.0 % of calls, 96.0 % of tokens')
    assert.match(find(out, '9 '), /: median 370k over 1 sessions, 1 above 50k /)
  })
})

const row = (fields: Record<string, unknown>): string => JSON.stringify({ opened: '2026-11-10T08:00:00Z', state: 'closed', closed: '2026-11-10T20:00:00Z', unheld_ms: 0, unheld_max_ms: 0, blocked_ms: 0, ...fields })

test('a closed row\'s time open is printed; an open row whose date passed is without an agent only when it has none; open rows count in the week that holds today alone', () => {
  const record = [
    row({ id: 1, blocked_ms: 1_800_000, unheld_ms: 600_000, unheld_max_ms: 600_000 }),
    row({ id: 2, state: 'open', closed: undefined, phase: 'blocked', phase_since: '2026-11-14T02:00:00Z', blocker: 'until 2026-11-14T09:00:00Z' }),
    row({ id: 3, state: 'open', closed: undefined, phase: 'blocked', phase_since: '2026-11-14T02:00:00Z', blocker: 'until 2026-11-14T02:30:00Z', agent: 'Work: a' }),
  ]
  scratch({ record }, config => {
    const out = lines(config)
    assert.match(line(out, 'time open:'), /: over 1 timed rows, blocked median 30 min, executable with no agent median 10 min$/)
    // Row 2 has been executable since 09:00, three hours before the report; row 3 is held.
    assert.match(find(out, '7 '), /: 1 of 3 rows stayed executable with no agent over 15 min, longest 3\.0 h /)
    assert.match(find(lines(config, { now: Date.parse('2026-11-21T12:00:00Z') }), '7 '), /: 0 of 1 rows /)
  })
})

test('a wait on a blocker with no date ends when its row closed or its pull request merged, and says what it cannot date', () => {
  const stretch = (on: string, to: string, extra: Record<string, unknown> = {}) => ({ waits: [{ on, from: '2026-11-10T08:00:00Z', to, ...extra }], blocked_ms: Date.parse(to) - Date.parse('2026-11-10T08:00:00Z') })
  const record = [
    // Merged at 09:00, the row left the wait at 09:10 and was left with no agent ten minutes more: twenty in one stretch.
    row({ id: 1, ...stretch('PR acme/tool#1 merged', '2026-11-10T09:10:00Z', { free: 600_000 }), unheld_ms: 600_000, unheld_max_ms: 600_000 }),
    row({ id: 2, closed: '2026-11-10T09:30:00Z' }),
    row({ id: 3, ...stretch('row 2 closed', '2026-11-10T10:00:00Z') }),
    row({ id: 4, ...stretch('release installed', '2026-11-10T10:00:00Z') }),
    // Still waiting, with no agent, on a pull request merged the day before the report.
    row({ id: 5, state: 'open', closed: undefined, phase: 'blocked', phase_since: '2026-11-13T12:00:00Z', phase_on: 'PR acme/tool#2 merged', blocker: 'PR acme/tool#2 merged' }),
  ]
  const prs = merged([[1, '2026-11-10T07:00:00Z', '2026-11-10T09:00:00Z'], [2, '2026-11-13T07:00:00Z', '2026-11-13T12:00:00Z']])
  scratch({ record }, config => {
    const out = lines(config, { gh: ghFor({ prs: { 'acme/tool': prs } }) })
    assert.match(find(out, '7 '), /: 3 of 5 rows stayed executable with no agent over 15 min, longest 24\.0 h .*; 1 of them wait or waited on a condition whose end nothing here dates /)
    // Rows 1 to 4: blocked 60, 0, 90 and 120 min; with no agent 20, 0, 30 and 0 min.
    assert.match(line(out, 'time open:'), /over 4 timed rows, blocked median 75 min, executable with no agent median 10 min$/)
  })
})

test('row to merge takes a row\'s last merge, and an open row only once all its pull requests are merged', () => {
  const record = [
    row({ id: 1, prs: [{ pr: 'acme/tool#1' }, { pr: 'acme/tool#2' }] }),
    row({ id: 2, state: 'open', closed: undefined, prs: [{ pr: 'acme/tool#1' }, { pr: 'acme/tool#9' }] }),
  ]
  const prs = merged([[1, '2026-11-10T08:00:00Z', '2026-11-10T09:00:00Z'], [2, '2026-11-10T08:00:00Z', '2026-11-10T11:00:00Z']])
  scratch({ record }, config => {
    assert.match(find(lines(config, { gh: ghFor({ prs: { 'acme/tool': prs } }) }), '4 '), /; row → merge median 3\.0 h over 1 \(/)
  })
})

test('a pull request whose merge commit was never installed by itself is in service with the next install that holds it', () => {
  const state = { version: 1, repo: 'acme/tool', marketplace: 'lounisbou', skipped: [], pending: false, plugins: {}, history: [{ commit: 'b'.repeat(40), at: '2026-11-10T13:00:00Z' }] }
  const prs = JSON.stringify([
    { number: 1, createdAt: '2026-11-10T08:00:00Z', mergedAt: '2026-11-10T10:00:00Z', mergeCommit: { oid: 'a'.repeat(40) } },
    { number: 2, createdAt: '2026-11-10T08:00:00Z', mergedAt: '2026-11-10T12:00:00Z', mergeCommit: { oid: 'b'.repeat(40) } },
  ])
  scratch({ journals: { 'deploys/lounisbou/installed': state } }, config => {
    assert.match(find(lines(config, { gh: ghFor({ prs: { 'acme/tool': prs } }) }), '8 '), /median 2\.0 h, longest 3\.0 h over 2 pull requests merged in the week, 0 not installed yet/)
  })
})

test('prompt tokens are compared with what was installed when the week began', () => {
  const state = { version: 1, repo: 'acme/tool', marketplace: 'lounisbou', skipped: [], pending: false, plugins: {}, history: [
    { commit: 'c'.repeat(40), at: '2026-11-11T13:00:00Z', promptTokens: 900 },
    { commit: 'b'.repeat(40), at: '2026-11-10T12:00:00Z', promptTokens: 1000 },
    { commit: 'a'.repeat(40), at: '2026-11-02T12:00:00Z', promptTokens: 1500 },
  ] }
  scratch({ journals: { 'deploys/lounisbou/installed': state } }, config => {
    assert.match(find(lines(config), '10 '), /: 1500 → 900, net -600 over the week's 2 installs/)
  })
})

test('the last scheduled CI run of main is said under « main green », and when not green since the first night after the last green one, a cancelled one included', () => {
  const night = (createdAt: string, conclusion: string, status = 'completed') => ({ createdAt, conclusion, status })
  // gh lists the newest first.
  const under = (nights: unknown[]): string => {
    let line = ''
    const gh: Gh = args => ({ status: 0, stdout: args.includes('schedule') ? JSON.stringify(nights) : '[]', stderr: '' })
    scratch({}, config => {
      const out = lines(config, { gh })
      line = out[out.findIndex(l => l.startsWith('6 ')) + 1] ?? ''
    })
    return line
  }
  const red = [night('2026-11-14T02:00:00Z', '', 'in_progress'), night('2026-11-13T02:00:00Z', 'cancelled'), night('2026-11-02T02:00:00Z', 'failure'), night('2026-11-01T02:00:00Z', 'success'), night('2026-10-31T02:00:00Z', 'failure')]
  assert.equal(under(red), '  last scheduled CI on main: acme/tool cancelled on 2026-11-13, red since 2026-11-02')
  assert.equal(under(red.slice(3)), '  last scheduled CI on main: acme/tool success on 2026-11-01')
  assert.equal(under(red.slice(0, 3)), '  last scheduled CI on main: acme/tool cancelled on 2026-11-13, red since 2026-11-02 or earlier (no green one in the 2 listed)')
  assert.equal(under([]), '  last scheduled CI on main: acme/tool n/a — no completed scheduled run')
})

// The nights of December 2026: red six times in ten, each time for jobs the forge gave no macOS runner, once for a suite.
test('a night that is not green says how many of its jobs failed and how many never got a runner', () => {
  const nights = [{ createdAt: '2026-11-13T02:00:00Z', conclusion: 'failure', status: 'completed', databaseId: 77 }, { createdAt: '2026-11-12T02:00:00Z', conclusion: 'success', status: 'completed', databaseId: 76 }]
  const jobs = [
    { name: 'a on macos-latest', conclusion: 'cancelled', steps: [] },
    { name: 'b on macos-latest', conclusion: 'cancelled', steps: [] },
    { name: 'c on macos-latest', conclusion: 'failure', steps: [{ name: 'suite', conclusion: 'failure' }] },
    { name: 'd on macos-latest', conclusion: 'cancelled', steps: [{ name: 'suite', conclusion: 'cancelled' }] },
    { name: 'ci', conclusion: 'failure', steps: [{ name: 'gate', conclusion: 'failure' }] },
    { name: 'e on macos-latest', conclusion: 'success', steps: [{ name: 'suite', conclusion: 'success' }] },
  ]
  const asked: string[][] = []
  const gh: Gh = args => {
    asked.push([...args])
    if (args[1] === 'view') return args[2] === '77' ? { status: 0, stdout: JSON.stringify({ jobs }), stderr: '' } : { status: 1, stdout: '', stderr: 'no such run' }
    return { status: 0, stdout: args.includes('schedule') ? JSON.stringify(nights) : '[]', stderr: '' }
  }
  scratch({}, config => {
    const out = lines(config, { gh })
    assert.equal(out[out.findIndex(l => l.startsWith('6 ')) + 1], '  last scheduled CI on main: acme/tool failure on 2026-11-13 (2 jobs failed, 2 got no runner), red since 2026-11-13')
    assert.equal(asked.filter(a => a[1] === 'view').length, 1)
  })
})

/** A run as `gh run list` gives it: created `at` (hh:mm:ss of 2026-11-10), lasting `minutes`. */
const ciRun = (event: string, conclusion: string, minutes: number, headSha: string, workflowName = 'CI', at = '10:00:00', headBranch = `b-${headSha}`): Record<string, unknown> =>
  ({ workflowName, event, conclusion, createdAt: `2026-11-10T${at}Z`, startedAt: `2026-11-10T${at}Z`, updatedAt: new Date(Date.parse(`2026-11-10T${at}Z`) + minutes * 60_000).toISOString(), headSha, headBranch })
/** Stands in for gh over one repository: its runs by `--created` span, its pull requests, its pages of issue events; `asked` keeps each call. */
function ciGh(answers: { runs: (created: string) => unknown; pulls?: unknown; events?: (page: number) => unknown }, asked: string[][] = []): Gh {
  return args => {
    asked.push([...args])
    const answer = args[0] === 'run' ? answers.runs(args[args.indexOf('--created') + 1] ?? '') : args[0] === 'pr' ? answers.pulls : answers.events?.(Number(/page=(\d+)$/.exec(args[1] ?? '')?.[1]))
    return answer === undefined ? { status: 1, stdout: '', stderr: 'denied\nmore' } : { status: 0, stdout: JSON.stringify(answer), stderr: '' }
  }
}
const ciEvent = (at: string, pr: number, event: string, label?: string): Record<string, unknown> => ({ at: `2026-11-10T${at}Z`, pr, event, label: label ?? null })
const ciPull = (number: number, headRefName: string, at = '09:00:00'): Record<string, unknown> => ({ number, headRefName, createdAt: `2026-11-10T${at}Z` })

test('the lines of a repository\'s CI give its totals, then each workflow, the heaviest first, with what started its runs again at one head', () => {
  const listed = [
    // Head a of pull request 1: its push, then a Ready put over a Not Ready (two events, a run each), then a run nothing explains.
    ciRun('pull_request', 'success', 10, 'a'), ciRun('pull_request', 'success', 2, 'a', 'CI', '10:20:01'), ciRun('pull_request', 'cancelled', 1, 'a', 'CI', '10:20:02'), ciRun('pull_request', 'success', 4, 'a', 'CI', '11:00:00'),
    // Head b of pull request 2: skipped as a draft, run on leaving it.
    ciRun('pull_request', 'skipped', 0, 'b', 'CI', '10:05:00'), ciRun('pull_request', 'failure', 20, 'b', 'CI', '10:30:02'),
    // The other workflow runs on a label put, not on one taken off.
    ciRun('pull_request', 'success', 30, 'a', 'Harness'), ciRun('pull_request', 'success', 5, 'a', 'Harness', '10:20:01'), ciRun('push', 'success', 12, 'a'),
  ]
  const events = [ciEvent('10:30:00', 2, 'ready_for_review'), ciEvent('10:20:00', 1, 'unlabeled', 'Not Ready'), ciEvent('10:20:00', 1, 'labeled', 'Ready'), ciEvent('10:20:00', 9, 'labeled', 'Ready')]
  const asked: string[][] = []
  const gh = ciGh({ runs: () => listed, pulls: [ciPull(1, 'b-a'), ciPull(2, 'b-b')], events: () => ({ n: events.length, oldest: '2026-11-10T10:20:00Z', kept: events }) }, asked)
  assert.deepEqual(ciLines(gh, 'acme/app', '2026-11-08', '2026-11-14'), [
    '9 runs, 8 of pull requests, 1 cancelled, median 10.0 min, 5 again at one head',
    '  CI: 7 runs, 49 min; 4 again at one head, 27 min: 2 by a label, 3 min (Not Ready 1, Ready 1); 1 leaving draft, 20 min; 1 other, 4 min',
    '  Harness: 2 runs, 35 min; 1 again at one head, 5 min: 1 by a label, 5 min (Ready 1)',
  ])
  assert.deepEqual(asked.map(a => a.slice(0, 2).join(' ')), ['run list', 'pr list', 'api repos/acme/app/issues/events?per_page=100&page=1'])
  assert.deepEqual(asked[0]?.slice(2, 6), ['-R', 'acme/app', '--created', '2026-11-08..2026-11-14'])
})

test('a run again at one head is a label\'s only when no other event of its pull request explains it', () => {
  // Pull request 3 opens at a head pull request 1 already ran, a label put the same second: the workflow ran on the opening.
  const listed = [ciRun('pull_request', 'success', 10, 'a', 'CI', '10:00:00', 'main-to-prod'), ciRun('pull_request', 'success', 8, 'a', 'CI', '12:00:01', 'back-merge')]
  const gh = ciGh({ runs: () => listed, pulls: [ciPull(1, 'main-to-prod'), ciPull(3, 'back-merge', '12:00:00')], events: () => ({ n: 1, oldest: '2026-11-10T12:00:00Z', kept: [ciEvent('12:00:00', 3, 'labeled', 'Not Ready')] }) })
  assert.deepEqual(ciLines(gh, 'acme/app', '2026-11-08', '2026-11-14').slice(1), ['  CI: 2 runs, 18 min; 1 again at one head, 8 min: 1 opened, 8 min'])
  // A workflow that runs on leaving draft and on closing (GeoSecureBeltFirmware#130): Ready put, draft left, merged 20 s later.
  // The run of the closing is the closing's, not the label's that stands 29 s before it.
  const merged = [ciRun('pull_request_target', 'success', 1, 'c', 'Docs', '16:01:46'), ciRun('pull_request_target', 'success', 1, 'c', 'Docs', '16:02:05')]
  const sequence = [ciEvent('16:02:00', 5, 'closed'), ciEvent('16:01:40', 5, 'ready_for_review'), ciEvent('16:01:37', 5, 'unlabeled', 'Not Ready'), ciEvent('16:01:36', 5, 'labeled', 'Ready')]
  const docs = ciGh({ runs: () => merged, pulls: [ciPull(5, 'b-c')], events: () => ({ n: 4, oldest: '2026-11-10T16:01:36Z', kept: sequence }) })
  assert.deepEqual(ciLines(docs, 'acme/app', '2026-11-08', '2026-11-14').slice(1), ['  Docs: 2 runs, 2 min; 1 again at one head, 1 min: 1 closing, 1 min'])
  // Ready put and the merge two seconds later, both just before the run: the workflow shows it runs on a label (head e), so the run is the label's.
  const label = [ciRun('pull_request', 'success', 9, 'd'), ciRun('pull_request', 'success', 1, 'd', 'CI', '11:00:03'), ciRun('pull_request', 'success', 9, 'e', 'CI', '10:10:00'), ciRun('pull_request', 'success', 1, 'e', 'CI', '10:40:01')]
  const quick = [ciEvent('11:00:02', 6, 'closed'), ciEvent('11:00:00', 6, 'labeled', 'Ready'), ciEvent('10:40:00', 7, 'labeled', 'Ready')]
  const flips = ciGh({ runs: () => label, pulls: [ciPull(6, 'b-d'), ciPull(7, 'b-e')], events: () => ({ n: 3, oldest: '2026-11-10T10:40:00Z', kept: quick }) })
  assert.deepEqual(ciLines(flips, 'acme/app', '2026-11-08', '2026-11-14').slice(1), ['  CI: 4 runs, 20 min; 2 again at one head, 2 min: 2 by a label, 2 min (Ready 2)'])
})

test('a repository with no run again at one head has its events left unread, and one whose events cannot be read says so', () => {
  const asked: string[][] = []
  assert.deepEqual(ciLines(ciGh({ runs: () => [ciRun('pull_request', 'success', 10, 'a'), ciRun('push', 'success', 12, 'a')] }, asked), 'acme/app', '2026-11-08', '2026-11-14'),
    ['2 runs, 1 of pull requests, 0 cancelled, median 11.0 min, 0 again at one head', '  CI: 2 runs, 22 min'])
  assert.equal(asked.length, 1)
  const twice = [ciRun('pull_request', 'success', 10, 'a'), ciRun('pull_request', 'success', 2, 'a', 'CI', '10:20:01')]
  assert.deepEqual(ciLines(ciGh({ runs: () => twice, pulls: [ciPull(1, 'b-a')] }), 'acme/app', '2026-11-08', '2026-11-14').slice(1),
    ['  CI: 2 runs, 12 min; 1 again at one head, 2 min: n/a — what started them, gh api failed: denied'])
  assert.deepEqual(ciLines(ciGh({ runs: () => twice }), 'acme/app', '2026-11-08', '2026-11-14').slice(1),
    ['  CI: 2 runs, 12 min; 1 again at one head, 2 min: n/a — what started them, gh pr list acme/app failed: denied'])
})

test('the events of a busy repository are read a page at a time back to the week, and say how far when the pages run out', () => {
  const twice = [ciRun('pull_request', 'success', 10, 'a'), ciRun('pull_request', 'success', 2, 'a', 'CI', '10:20:01')]
  const pages: number[] = []
  const paged = (oldest: (page: number) => string): Gh => ciGh({ runs: () => twice, pulls: [ciPull(1, 'b-a')], events: page => { pages.push(page); return { n: 100, oldest: oldest(page), kept: page === 2 ? [ciEvent('10:20:00', 1, 'labeled', 'Ready')] : [] } } })
  assert.deepEqual(ciLines(paged(page => (page < 3 ? '2026-11-10T10:00:00Z' : '2026-11-01T00:00:00Z')), 'acme/app', '2026-11-08', '2026-11-14').slice(1), ['  CI: 2 runs, 12 min; 1 again at one head, 2 min: 1 by a label, 2 min (Ready 1)'])
  assert.deepEqual(pages, [1, 2, 3])
  pages.length = 0
  assert.equal(ciLines(paged(() => '2026-11-10T10:00:00Z'), 'acme/app', '2026-11-08', '2026-11-14').at(-1), '  the events of its pull requests are read back to 2026-11-10: an older run counts as other')
  assert.equal(pages.length, CI_EVENT_PAGES)
})

test('a week of more runs than gh lists at once is read a day at a time, and only its lightest workflows go unlisted', () => {
  const spans: string[] = []
  const full = Array.from({ length: CI_RUNS_READ }, () => ciRun('push', 'success', 5, 'a'))
  const daily = ciGh({ runs: created => { spans.push(created); return created.includes('..') ? full : created === '2026-11-10' ? full : [ciRun('push', 'success', 5, 'a', `W${created.slice(-2)}`)] } })
  const out = ciLines(daily, 'acme/app', '2026-11-08', '2026-11-14')
  assert.equal(out[0], `${CI_RUNS_READ + 6} runs (a day holds more than the ${CI_RUNS_READ} gh lists: its newest), 0 of pull requests, 0 cancelled, median 5.0 min, 0 again at one head`)
  assert.deepEqual(spans, ['2026-11-08..2026-11-14', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14'])
  assert.deepEqual([out[1], out.length, out.at(-1)], ['  CI: 1000 runs, 5000 min', CI_WORKFLOWS + 2, `  ${7 - CI_WORKFLOWS} lighter workflows not listed`])
  // An empty listing, a failed one and a malformed one say what they are.
  assert.deepEqual(ciLines(ciGh({ runs: () => [] }), 'acme/app', '2026-11-08', '2026-11-14'), ['no run'])
  assert.deepEqual(ciLines(ciGh({ runs: () => undefined }), 'acme/app', '2026-11-08', '2026-11-14'), ['n/a — gh run list failed: denied'])
  assert.deepEqual(ciLines(ciGh({ runs: () => ({}) }), 'acme/app', '2026-11-08', '2026-11-14'), ['n/a — gh answered something else than a list'])
})

test('the report has a line of CI for each repository the week\'s sessions worked in, the tool\'s included', () => {
  scratch({ events: [ev('2026-11-10T11:00:00Z', 'session_end', S(1), { project: 'acme/app', cost_usd: 1 })] }, config => {
    const out = lines(config, { gh: ghFor({ runs: { 'acme/tool': '[]' } }) })
    assert.deepEqual(out.filter(line => line.startsWith('CI of ')), ['CI of acme/app: n/a — gh run list failed: no access to acme/app', 'CI of acme/tool: no run'])
  })
})
