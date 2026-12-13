// The real adapters, with a stand-in for the host's binary: the arguments each arm and judge
// gets, the answers read back, the process group ended at a stop, the deck's sessions metered.
import '../../../packages/core/src/test-tmp.ts'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { Case } from './cases.ts'
import type { Diff } from './bench.ts'
import type { Agent } from './harness.ts'
import { deckSessions as sessionsOf, parseDeck, type DeckSession } from '../../../packages/core/src/deck.ts'
import {
  agentArgs,
  byArm,
  deckMeter,
  DeckLedger,
  dependencyNames,
  hostAgent,
  hostJudge,
  intentPrompt,
  JUDGE_DIFF_CHARS,
  judgeArgs,
  judgmentOf,
  parseHostResult,
  parseIntent,
  parseReview,
  reviewPrompt,
  runOf,
  withoutOrchestrator,
} from './host.ts'

const TASK: Case = { id: 'a-case', pr: 1, base: 'a'.repeat(40), merge: 'b'.repeat(40), plugin: 'demo', task: 'Make the value 2.' }
const DIFF: Diff = { patch: '+2\n', files: ['plugins/demo/value'], lines: 1 }
const OPTIONS = { host: 'h', model: 'm', settingsFile: '/s.json' }

/** A stand-in for the host: prints `answer`, records its arguments, sleeps when asked to. */
function fakeHost(answer: string, behaviour = ''): { binary: string; argsFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'outcome-fake-host-'))
  const binary = join(dir, 'host')
  const argsFile = join(dir, 'args')
  writeFileSync(join(dir, 'answer'), answer)
  writeFileSync(binary, `#!/bin/bash\nprintf '%s\\n' "$@" > '${argsFile}'\n${behaviour}\ncat '${join(dir, 'answer')}'\n`)
  chmodSync(binary, 0o755)
  return { binary, argsFile }
}

const answer = (fields: Record<string, unknown>): string => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 1.25, session_id: 's1', result: 'done', ...fields })

describe('outcome evals: the host answer', () => {
  it('reads the cost, the error and the result', () => {
    assert.deepEqual(parseHostResult(answer({})), { costUsd: 1.25, isError: false, result: 'done', sessionId: 's1' })
    const failed = parseHostResult(answer({ subtype: 'error_max_budget_usd', total_cost_usd: -1, result: 3, session_id: 4 }))
    assert.deepEqual(failed, { costUsd: null, isError: true, result: '', sessionId: null })
    assert.match(String(parseHostResult('not json')), /no JSON/)
    assert.match(String(parseHostResult('[1]')), /not an object/)
  })

  it('turns an exit into an arm run', () => {
    assert.deepEqual(runOf({ code: 0, stdout: answer({}), stderr: '' }), { costUsd: 1.25, error: null })
    assert.deepEqual(runOf({ code: 0, stdout: answer({ is_error: true, result: 'over budget' }), stderr: '' }), { costUsd: 1.25, error: 'over budget' })
    assert.deepEqual(runOf({ code: 1, stdout: answer({ result: '' }), stderr: '' }), { costUsd: 1.25, error: 'the host exited with 1' })
    assert.match(runOf({ code: 1, stdout: '', stderr: 'boom' }).error ?? '', /boom/)
    assert.match(runOf({ code: 1, stdout: '', stderr: '' }).error ?? '', /no JSON/)
  })
})

describe('outcome evals: the arms on the host', () => {
  it('gives the single arm its budget and model, and no plugin of the orchestrator', () => {
    const single = agentArgs(OPTIONS, 'Do it.', 8)
    assert.deepEqual(single.slice(0, 8), ['-p', 'Do it.', '--output-format', 'json', '--max-budget-usd', '8.00', '--model', 'm'])
    assert.equal(single.includes('--plugin-dir'), false)
  })

  it('sends each arm to its own driver', async () => {
    const run = (name: string): Agent => ({ run: async () => ({ costUsd: null, error: name }) })
    const agent = byArm(run('single'), run('orchestration'))
    assert.equal((await agent.run({ case: TASK, arm: 'single', dir: '/d', prompt: 'p', budgetUsd: 1, signal: new AbortController().signal })).error, 'single')
    assert.equal((await agent.run({ case: TASK, arm: 'orchestration', dir: '/d', prompt: 'p', budgetUsd: 1, signal: new AbortController().signal })).error, 'orchestration')
  })

  it('reads the plugins a manifest depends on, and refuses one it cannot read', () => {
    assert.deepEqual(dependencyNames({ dependencies: [{ name: 'method', marketplace: 'm', version: '>=0.1.0' }, 'core-x'] }), ['method', 'core-x'])
    assert.deepEqual(dependencyNames({ name: 'orchestrator' }), [])
    assert.ok(dependencyNames({ dependencies: 'method' }) instanceof Error)
    assert.ok(dependencyNames({ dependencies: [{ name: '../escape' }] }) instanceof Error)
    assert.ok(dependencyNames(null) instanceof Error)
  })

  it('turns off every installed orchestrator and nothing else', () => {
    assert.deepEqual(withoutOrchestrator({ enabledPlugins: { 'orchestrator@lounisbou': true, 'orchestrator@other': true, 'github@lounisbou': true } }), {
      enabledPlugins: { 'orchestrator@lounisbou': false, 'orchestrator@other': false },
    })
    assert.deepEqual(withoutOrchestrator(null), { enabledPlugins: {} })
  })

  it('runs the host in the bench', async () => {
    const fake = fakeHost(answer({}))
    const agent = hostAgent({ ...OPTIONS, host: fake.binary })
    const dir = mkdtempSync(join(tmpdir(), 'outcome-bench-'))
    const run = await agent.run({ case: TASK, arm: 'single', dir, prompt: 'Do it.', budgetUsd: 3, signal: new AbortController().signal })
    assert.deepEqual(run, { costUsd: 1.25, error: null })
    assert.equal(readFileSync(fake.argsFile, 'utf8').split('\n')[5], '3.00')
  })

  it('ends the host when the arm is stopped', async () => {
    const fake = fakeHost(answer({}), 'sleep 30')
    const agent = hostAgent({ ...OPTIONS, host: fake.binary })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 100)
    const started = Date.now()
    const run = await agent.run({ case: TASK, arm: 'single', dir: tmpdir(), prompt: 'x', budgetUsd: 1, signal: controller.signal })
    assert.ok(Date.now() - started < 10_000)
    assert.notEqual(run.error, null)
  })
})

describe('outcome evals: the deck meter', () => {
  const period = (cost: number | null) => ({ from: '2026-11-09T23:00:00.000Z', tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, cost_usd: cost })
  const usage = (cost: number | null) => ({ day: period(cost), week: period(cost), at: '2026-11-15T10:00:00.000Z' })
  const session = (key: string, tty: string | null, cost?: number | null) => ({
    key, name: key, tty, tmux: null, repo: null, context: { percent: 1, tokens: 1, window: 1, past_gate: false }, waiting: null,
    updated_at: '2026-11-15T10:00:00.000Z', usage: cost === undefined ? null : usage(cost),
  })
  const deck = (sessions: Record<string, number | null>, tty = true): unknown => ({
    version: 3,
    generated_at: '2026-11-15T10:00:00.000Z',
    machine: 'mbp',
    coordinator: null,
    orchestrators: Object.entries(sessions)
      .filter(([key]) => key.startsWith('o'))
      .map(([key, cost]) => ({
        ...session(key, tty ? `/dev/tty${key}` : null, cost),
        machine: null,
        prs: [],
        agents: Object.entries(sessions).filter(([agent]) => agent.startsWith(`a${key}`)).map(([agent, agentCost]) => session(agent, `/dev/tty${agent}`, agentCost)),
      })),
    unattached_agents: [session('u', null)],
    sleeping: [],
    round: { open: 0, urgent: 0, oldest_since: null },
    usage_totals: usage(0),
    usage_basis: { currency: 'USD', prices: 'api-list-equivalent', timezone: 'Europe/Paris' },
  })
  const deckSessions = (raw: unknown): DeckSession[] => sessionsOf(parseDeck(JSON.stringify(raw)) ?? assert.fail('no deck'))

  it('counts only the sessions opened since the start, each at its highest reading', () => {
    const ledger = new DeckLedger(deckSessions(deck({ o1: 50 })), () => true)
    assert.equal(ledger.read(deckSessions(deck({ o1: 60, o2: 1, ao2x: 2 }))), 3)
    // the agent gone from the deck keeps what it spent; the week's start reads lower and is kept higher
    assert.equal(ledger.read(deckSessions(deck({ o1: 70, o2: 0.5 }))), 3)
    assert.equal(ledger.read(deckSessions(deck({ o2: 4, ao2y: null }))), 6)
  })

  it('counts only the sessions on the terminals of the arm’s home, not another born meanwhile', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'outcome-deck-')), 'deck.json')
    const home = new Set<string>()
    const probe = await deckMeter(path, () => home).start('orchestration')
    home.add('/dev/ttyo9')
    home.add('/dev/ttyao9x')
    writeFileSync(path, JSON.stringify(deck({ o9: 2.5, ao9x: 1, o8: 4, ao8y: 3 })))
    assert.equal(await probe.spent(), 3.5)
    writeFileSync(path, JSON.stringify(deck({ o9: 2.5, ao9x: 1, o8: 4 }, false)))
    assert.equal(await probe.spent(), 3.5)
    assert.deepEqual(deckSessions(deck({ o1: 1 })).map(session => session.tty), ['/dev/ttyo1', null])
  })

  it('reads the deck file, a half-written one as empty', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'outcome-deck-')), 'deck.json')
    const meter = deckMeter(path, () => new Set(['/dev/ttyo9']))
    const probe = await meter.start('orchestration')
    assert.equal(await probe.spent(), 0)
    writeFileSync(path, JSON.stringify(deck({ o9: 2.5 })))
    assert.equal(await probe.spent(), 2.5)
    writeFileSync(path, '{"half')
    assert.equal(await probe.spent(), 2.5)
  })
})

describe('outcome evals: the judge on the host', () => {
  it('cuts a long diff and says so', () => {
    const long = { ...DIFF, patch: 'x'.repeat(JUDGE_DIFF_CHARS + 10) }
    assert.match(intentPrompt({ case: TASK, diff: long, reference: DIFF }), /10 more characters/)
    assert.ok(reviewPrompt({ case: TASK, diff: DIFF }).includes(TASK.task))
  })

  it('reads a verdict, fenced or not, and refuses a malformed one', () => {
    assert.deepEqual(parseIntent('```json\n{"matches": true, "reason": "r"}\n```'), { matches: true, reason: 'r' })
    assert.equal(parseIntent('{"matches": "yes"}'), null)
    assert.equal(parseIntent('no object'), null)
    assert.equal(parseIntent('{broken}'), null)
    assert.deepEqual(parseReview('{"findings": [{"severity": "blocking", "text": "t"}]}'), { findings: [{ severity: 'blocking', text: 't' }] })
    assert.equal(parseReview('{"findings": [{"severity": "major", "text": "t"}]}'), null)
    assert.equal(parseReview('{"findings": 1}'), null)
  })

  it('reads a judgment from the host, and none from an error', () => {
    assert.deepEqual(judgmentOf({ code: 0, stdout: answer({ result: '{"matches": false, "reason": "r"}' }), stderr: '' }, parseIntent), {
      costUsd: 1.25,
      verdict: { matches: false, reason: 'r' },
      error: null,
    })
    assert.equal(judgmentOf({ code: 0, stdout: answer({ is_error: true }), stderr: '' }, parseIntent).verdict, null)
    assert.equal(judgmentOf({ code: 1, stdout: '', stderr: '' }, parseIntent).costUsd, null)
    assert.deepEqual(judgeArgs({ host: 'h', model: 'j', settingsFile: '/s', dir: '/d' }, 'p', 1).slice(4, 8), ['--max-budget-usd', '1.00', '--model', 'j'])
  })

  it('asks the host for both judgments', async () => {
    const fake = fakeHost(answer({ result: '{"matches": true, "reason": "r", "findings": []}' }))
    const judge = hostJudge({ host: fake.binary, model: 'j', settingsFile: '/s', dir: tmpdir() })
    const input = { case: TASK, diff: DIFF, reference: DIFF, budgetUsd: 1, signal: new AbortController().signal }
    assert.equal((await judge.intent(input)).verdict?.matches, true)
    assert.deepEqual((await judge.review(input)).verdict, { findings: [] })
  })
})
