// The key moments of a night: what makes one and what does not, the sessions that went worst first,
// and what a session wrote before a moment, redacted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { moments, render, WORDS_MAX, wordsOf, type Moments } from './moments.ts'
import { eventsDir } from './store.ts'

const S = '60ed5626-9879-4041-892a-5db0ff0bad69'
const T = '11111111-2222-4333-8444-555555555555'
const NOW = Date.parse('2026-11-20T08:00:00.000Z')
const NONE = new Map<string, string>()

const event = (time: string, kind: string, more: Record<string, unknown> = {}): string =>
  JSON.stringify({ v: 1, ts: `2026-11-20T${time}:00.000Z`, event: kind, session: S, ...more })
const call = (time: string, more: Record<string, unknown> = {}): string => event(time, 'tool_call', { tool: 'Bash', bash: { head: 'npm', line: 'npm test' }, ...more })
const failure = (time: string, message: string, more: Record<string, unknown> = {}): string => call(time, { outcome: 'error', error_message: message, ...more })
const turn = (time: string, cost: number, more: Record<string, unknown> = {}): string => event(time, 'turn_end', { turn_cost_usd: cost, duration_ms: 60_000, ...more })
const said = (time: string, content: unknown[]): string => JSON.stringify({ type: 'assistant', timestamp: `2026-11-20T${time}:00.000Z`, message: { content } })

/** The moments of a store holding `lines`, with the transcripts given by their path under a scratch directory. */
function read(lines: readonly string[], options: { since?: number; files?: Record<string, string>; secrets?: Map<string, string> } = {}): Moments {
  const root = mkdtempSync(join(tmpdir(), 'telemetry-moments-'))
  try {
    const stateDir = join(root, 'telemetry')
    mkdirSync(eventsDir(stateDir), { recursive: true })
    for (const day of new Set(lines.map(line => /"ts":"(\d{4}-\d{2}-\d{2})/.exec(line)?.[1] ?? '2026-11-20'))) {
      writeFileSync(join(eventsDir(stateDir), `${day}.jsonl`), `${lines.filter(line => line.includes(`"ts":"${day}`) || (day === '2026-11-20' && !line.includes('"ts"'))).join('\n')}\n`)
    }
    for (const [path, body] of Object.entries(options.files ?? {})) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), body)
    }
    return moments({ stateDir, machine: 'suite', now: NOW, since: options.since, secrets: options.secrets ?? NONE, transcript: session => join(root, `${session}.jsonl`) })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
const kinds = (m: Moments): (readonly [string, string])[] => m.sessions.flatMap(s => s.moments.map(one => [one.kind, one.what] as const))

test('a call that fails three times with the same message, its numbers aside, is one loop', () => {
  const m = read([failure('03:00', 'line 12 is wrong'), failure('03:05', 'line 14 is wrong'), failure('03:10', 'line 9 is wrong')])
  assert.deepEqual(kinds(m), [['loop', 'Bash npm failed 3 times: line 12 is wrong']])
  assert.deepEqual([m.sessions[0]?.moments[0]?.from, m.sessions[0]?.moments[0]?.to], ['2026-11-20T03:00:00.000Z', '2026-11-20T03:10:00.000Z'])
})

test('a success of the same call, another message or another subagent breaks a loop, another call does not', () => {
  assert.deepEqual(kinds(read([failure('03:00', 'x'), failure('03:01', 'x'), call('03:02', { outcome: 'ok' }), failure('03:03', 'x')])), [])
  assert.deepEqual(kinds(read([failure('03:00', 'x'), failure('03:01', 'x'), failure('03:02', 'y'), failure('03:03', 'x')])), [])
  assert.deepEqual(kinds(read([failure('03:00', 'x'), failure('03:01', 'x'), failure('03:02', 'x', { agent: 'a1' })])), [])
  assert.equal(kinds(read([failure('03:00', 'x'), failure('03:01', 'x'), call('03:02', { tool: 'Read', bash: undefined, outcome: 'ok' }), failure('03:03', 'x')])).length, 1)
})

test('a turn at three times the median of the others is dear, a cheap one or one with too few others is not', () => {
  const m = read([turn('01:00', 0.5), turn('02:00', 0.5), turn('03:00', 0.7), turn('04:00', 4)])
  assert.deepEqual(kinds(m), [['dear', 'one turn cost $4.00, against $0.50 for its others']])
  assert.equal(m.sessions[0]?.cost_usd, 5.7)
  assert.deepEqual(kinds(read([turn('01:00', 0.01), turn('02:00', 0.01), turn('03:00', 0.01), turn('04:00', 0.5)])), [])
  assert.deepEqual(kinds(read([turn('01:00', 0.5), turn('04:00', 4)])), [])
})

test('a turn that carries the whole session as its own cost, its module loaded again, is read at what it adds', () => {
  const m = read([turn('01:00', 1, { cost_usd: 1 }), turn('02:00', 1, { cost_usd: 2 }), turn('03:00', 1, { cost_usd: 3 }), turn('04:00', 4.5, { cost_usd: 4.5 }), event('05:00', 'turn_end', { context_tokens: 9, window: 10 })])
  assert.deepEqual([m.sessions[0]?.cost_usd, kinds(m).map(([kind]) => kind)], [4.5, ['full']])
})

test('a permission or a question answered late is a wait, and so is a permission with no answer', () => {
  const m = read([
    event('01:00', 'permission_ask', { tool: 'Write', tool_use_id: 'one' }),
    call('01:20', { tool: 'Write', bash: undefined, tool_use_id: 'one', outcome: 'ok', ask_ms: 1_200_000 }),
    event('03:00', 'question', { source: 'ask_user', wait_ms: 3_600_000 }),
    event('04:00', 'question', { source: 'ask_user', wait_ms: 60_000 }),
    event('07:00', 'permission_ask', { tool: 'Write', tool_use_id: 'two' }),
  ])
  assert.deepEqual(kinds(m), [
    ['wait', 'Write waited 20 min for a permission, its own run included'],
    ['wait', 'a question waited 60 min for its answer'],
    ['wait', 'Write asked for a permission, with no answer recorded'],
  ])
  assert.equal(m.sessions[0]?.moments[1]?.from, '2026-11-20T02:00:00.000Z')
})

test('a context past the share is told once, and again only after it fell back', () => {
  const at = (time: string, tokens: number): string => event(time, 'turn_end', { context_tokens: tokens, window: 1000 })
  assert.equal(kinds(read([at('01:00', 700), at('02:00', 810), at('03:00', 900)])).length, 1)
  assert.equal(kinds(read([at('01:00', 810), at('02:00', 100), at('03:00', 900)])).length, 2)
})

test('of the dear turns, only the dearest are told', () => {
  const m = read([...['01', '02', '03', '04', '05', '06'].map(hour => turn(`${hour}:00`, 0.5)), ...[4, 9, 5, 8].map((cost, i) => turn(`07:0${i}`, cost))])
  assert.deepEqual(m.sessions[0]?.moments.map(one => one.figure), [9, 5, 8])
})

test('the pull requests opened and merged are one moment, each named once, and no trouble', () => {
  const pr = (time: string, command: string, more: Record<string, unknown> = {}): string => call(time, { tool: 'mcp__github__gh', mcp_tool: 'gh', command, outcome: 'ok', target: { repo: 'a/b', pr: 7 }, ...more })
  const m = read([pr('01:00', 'pr-create'), pr('01:30', 'pr-merge'), pr('01:31', 'pr-merge'), call('02:00', { bash: { head: 'gh', line: 'gh pr create --fill' }, outcome: 'ok' }), pr('03:00', 'pr-merge', { outcome: 'refused' })])
  assert.deepEqual(kinds(m), [['delivered', 'opened a/b#7, 1 more with no number recorded; merged a/b#7']])
  assert.deepEqual([m.sessions[0]?.moments[0]?.to, m.sessions[0]?.troubles], ['2026-11-20T02:00:00.000Z', 0])
  const parted = read([pr('01:00', 'pr-create'), event('01:30', 'turn_end', { context_tokens: 9, window: 10 }), pr('02:00', 'pr-merge')])
  assert.deepEqual(kinds(parted).map(([kind]) => kind), ['delivered', 'full', 'delivered'])
})

test('the sessions with the most troubles come first, the quiet ones are counted, and the period is a night', () => {
  const other = (line: string): string => line.replace(S, T)
  const m = read([
    event('00:30', 'session_start', { project: 'a/b' }),
    call('01:00', { command: 'pr-create', outcome: 'ok', title: 'Work: one', role: 'worker' }),
    ...['02:00', '02:01', '02:02'].map(time => other(failure(time, 'x'))),
    call('03:00', { outcome: 'ok' }).replace(S, '99999999-2222-4333-8444-555555555555'),
    failure('01:00', 'x').replace('2026-11-20', '2026-11-19'),
    'not an event',
  ])
  assert.deepEqual(m.sessions.map(s => [s.session, s.title, s.project]), [[T, undefined, undefined], [S, 'Work: one', 'a/b']])
  assert.deepEqual([m.quiet, m.since, m.last_event], [1, '2026-11-19T20:00:00.000Z', '2026-11-20T03:00:00.000Z'])
  assert.equal(read([]).last_event, undefined)
})

test('a moment carries what was last written and thought before it ended, the subagent\'s from its own transcript', () => {
  const lines = ['03:00', '03:05', '03:10'].map(time => failure(time, 'x'))
  const own = [said('01:00', [{ type: 'text', text: 'too early' }]), 'not json "assistant"', said('03:04', [{ type: 'thinking', thinking: 'the cache?' }, { type: 'text', text: 'I try again' }]), said('03:06', [{ type: 'thinking', thinking: '' }]), said('03:30', [{ type: 'text', text: 'too late' }])].join('\n')
  const found = read(lines, { files: { [`${S}.jsonl`]: own } }).sessions[0]?.moments[0]
  assert.deepEqual([found?.said, found?.thought], ['I try again', 'the cache?'])
  const child = read(lines.map(line => line.replace('"tool"', '"agent":"a1","tool"')), { files: { [`${S}.jsonl`]: own, [`${S}/subagents/agent-a1.jsonl`]: said('03:01', [{ type: 'text', text: 'from the child' }]) } }).sessions[0]?.moments[0]
  assert.deepEqual([child?.agent, child?.said, child?.thought], ['a1', 'from the child', undefined])
  assert.equal(read(lines).sessions[0]?.moments[0]?.said, undefined)
})

test('what was written is redacted, a secret at the cut included, and is one bounded line', () => {
  const secrets = new Map([['SERVICE_PASS', 'a-long-enough-value']])
  const words = (text: string): string => wordsOf(said('03:00', [{ type: 'text', text }]), 0, NOW, secrets).said ?? ''
  assert.ok(!words('the password is a-long-enough-value').includes('a-long-enough-value'))
  assert.ok(!words(`${'word '.repeat(54)}a-long-enough-value`).includes('a-long'))
  assert.equal(words('two\nlines'), 'two lines')
  assert.ok(words('word '.repeat(200)).length <= WORDS_MAX + 1)
})

test('render: a line per session and per moment, with the words under it', () => {
  const m = read(['03:00', '03:05', '03:10'].map(time => failure(time, 'x', { title: 'Work: one' })), { files: { [`${S}.jsonl`]: said('03:01', [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'again' }]) } })
  assert.deepEqual(render(m), [
    'moments on suite since 11-19 20:00Z: 1 session(s) with a moment, 0 without; last event 11-20 03:10Z',
    '',
    'Work: one: 1 trouble(s), $0.00, 11-20 03:00Z → 11-20 03:10Z [60ed5626]',
    '  11-20 03:00Z loop: Bash npm failed 3 times: x',
    '    thought: hm',
    '    said: again',
  ])
})
