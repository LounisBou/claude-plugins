// Each event's shape, built from the hook inputs of the fixture: what is kept, and that no
// prompt, answer or tool output is.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  agentClosed, agentSpawned, askOf, bashOf, checkOf, Collector, CUTS, cutFields, cutText, deciderOf, FLUSH_AT, firstTurn, LINE_MAX, MESSAGE_RAW_MAX, mcpOf, orchestrationOf, originOf, outcomeOf, permissionAsk, projectOf, renamedTo, repositoryOf, roleOf,
  sessionEnd, sessionStart, sessionTitleOf, titleFromTranscriptHead, toolEvents, transcriptToolEvents, turnEnd, usageFacts,
} from '../../../../hooks/collect.ts'
import { redactValue } from './redact.ts'

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../tests/fixtures/hook-inputs.json', import.meta.url)), 'utf8')) as Record<string, unknown>
const F = (name: string): unknown => fixture[name]
const AT = Date.parse('2026-11-13T20:00:00.000Z')
const S = '60ed5626-9879-4041-892a-5db0ff0bad69'
const HEAD = { v: 1, ts: '2026-11-13T20:00:00.000Z', session: S }

test('session_start: directory, project, model, surface, launch latency', () => {
  const usage = usageFacts(F('usage'))
  assert.deepEqual(sessionStart(AT, S, F('session.start'), { model: 'claude-opus-5-5', startedAt: AT - 1500, spawned: true }), {
    ...HEAD, event: 'session_start', cwd: '/Users/me/dev/claude-plugins', project: 'claude-plugins', model: 'claude-opus-5-5',
    interactive: true, surface: 'terminal', spawned: true, startup_ms: 1500,
  })
  assert.deepEqual(usage, { contextTokens: 42000, window: 1000000, costUsd: 1.25, startedAt: 1794600000000 })
})

test('session_start: the project is the repository when the session has one', () => {
  const event = sessionStart(AT, S, F('session.start'), { repository: 'LounisBou/claude-plugins' })
  assert.equal(event['project'], 'LounisBou/claude-plugins')
  assert.equal(event['cwd'], '/Users/me/dev/claude-plugins')
})

test('repositoryOf: owner/name from the remote, in its https and ssh forms; none from a path or nothing', () => {
  for (const remote of [
    'https://github.com/LounisBou/claude-plugins.git',
    'https://github.com/LounisBou/claude-plugins',
    'https://github.com/LounisBou/claude-plugins/',
    'https://user:token@github.com/LounisBou/claude-plugins.git',
    'git@github.com:LounisBou/claude-plugins.git',
    'git@github.com:LounisBou/claude-plugins',
    'ssh://git@github.com/LounisBou/claude-plugins.git',
    'ssh://git@github.com:22/LounisBou/claude-plugins.git',
  ]) assert.equal(repositoryOf(remote), 'LounisBou/claude-plugins', remote)
  assert.equal(repositoryOf('https://gitlab.example/group/sub/name.git'), 'sub/name')
  for (const remote of ['/srv/git/logs.git', '../logs.git', 'https://github.com/alone', '', null, undefined]) assert.equal(repositoryOf(remote), undefined, String(remote))
})

test('first_turn: time since the start and since the launch', () => {
  assert.deepEqual(firstTurn(AT, S, AT - 300_000, AT - 310_000), { ...HEAD, event: 'first_turn', since_start_ms: 300_000, since_launch_ms: 310_000 })
  assert.deepEqual(firstTurn(AT, S, undefined, undefined), { ...HEAD, event: 'first_turn' })
})

test('turn_end: duration, tokens, context and cost; never the answer', () => {
  const event = turnEnd(AT, S, F('turn.complete'), usageFacts(F('usage')))
  assert.deepEqual(event, {
    ...HEAD, event: 'turn_end', turn: 'turn-1', reason: 'answer', duration_ms: 5400, model: 'claude-opus-5-5',
    tokens: { in: 12, out: 340, cache_read: 30000, cache_write: 1200 }, context_tokens: 42000, window: 1000000, cost_usd: 1.25,
  })
  const refused = turnEnd(AT, S, F('turn.complete.refused'), {})
  assert.equal(refused['refusal'], 'cyber')
  assert.ok(!JSON.stringify(refused).includes('never kept'))
  const child = turnEnd(AT, S, F('turn.complete.child'), usageFacts(F('usage')))
  assert.equal(child['agent'], 'a1b2c3')
  assert.equal(child['context_tokens'], undefined)
})

test('Collector.turnCost: the difference with the previous turn, the first turn whole, a lower figure costs nothing and keeps the baseline, no figure no change', () => {
  const c = new Collector()
  assert.equal(c.turnCost(undefined), undefined)
  assert.equal(c.turnCost(0.3), 0.3)
  assert.equal(c.turnCost(undefined), undefined)
  assert.equal(c.turnCost(0.4), 0.1)
  assert.equal(c.turnCost(0.4), 0)
  assert.equal(c.turnCost(0.1), 0)
  assert.equal(c.turnCost(0.55), 0.15)
  // A collector that starts in a session which already spent: that figure is the baseline, the first turn behind it.
  const again = new Collector()
  assert.deepEqual([again.alreadyRan(undefined), again.alreadyRan(0), again.firstTurnSeen], [false, false, false])
  assert.deepEqual([again.alreadyRan(7.5), again.firstTurnSeen, again.turnCost(7.75)], [true, true, 0.25])
  assert.equal(turnEnd(AT, S, F('turn.complete'), usageFacts(F('usage')), 0.25)['turn_cost_usd'], 0.25)
  assert.equal(turnEnd(AT, S, F('turn.complete'), {})['turn_cost_usd'], undefined)
})

test('session_end: reason, duration, turns, cost, context', () => {
  assert.deepEqual(sessionEnd(AT, S, F('session.end'), { ...usageFacts(F('usage')), startedAt: AT - 60_000, turns: 4 }), {
    ...HEAD, event: 'session_end', reason: 'prompt_input_exit', duration_ms: 60_000, turns: 4, cost_usd: 1.25, context_tokens: 42000, window: 1000000,
  })
})

test('tool_call: a Bash call keeps its command names and its line, never its output', () => {
  const [event, ...rest] = toolEvents(AT, S, F('tool.call.bash'), F('result.ok'), undefined, 812)
  assert.deepEqual(event, {
    ...HEAD, event: 'tool_call', tool: 'Bash', tool_use_id: 'toolu_01Bash', outcome: 'ok', duration_ms: 812,
    bash: { head: 'cd', heads: ['cd', 'npm', 'tail'], line: "cd /tmp/x && npm test -- --grep 'a b' | tail -5" },
  })
  assert.deepEqual(rest, [])
  assert.equal(bashOf('x'.repeat(LINE_MAX + 10)).line.length, LINE_MAX + 10)
})

test('cuts: by field at any depth, after the redaction, never inside a mark', () => {
  assert.equal(cutText('abcdef', 6), 'abcdef')
  assert.equal(cutText('abcdef', 3), 'abc…')
  assert.equal(cutText('ab [REDACTED:env] cd', 8), 'ab …')
  assert.equal(cutText('[REDACTED:env] cd', 15), '[REDACTED:env] …')
  assert.deepEqual(cutFields({ bash: { line: 'x'.repeat(LINE_MAX + 1) }, headers: ['a'.repeat(20)], note: 'n'.repeat(500), n: 1 }), {
    bash: { line: `${'x'.repeat(LINE_MAX)}…` }, headers: [`${'a'.repeat(12)}…`], note: 'n'.repeat(500), n: 1,
  })
})

test('tool_call: an MCP call names its server, tool and command; refused by a plugin', () => {
  const [event] = toolEvents(AT, S, F('tool.call.mcp'), F('result.plugin-deny'), undefined, 30)
  assert.deepEqual(event, {
    ...HEAD, event: 'tool_call', tool: 'mcp__github__gh', mcp_server: 'github', mcp_tool: 'gh', tool_use_id: 'toolu_01Mcp',
    outcome: 'refused', decided_by: 'plugin:github', error_message: 'github: records are written by their producers\' tools', duration_ms: 30, command: 'pr-merge', target: { pr: 12 },
  })
})

test('tool_call: an error and a refusal keep their message, the first paragraph, the host\'s wrapper dropped; an ok call keeps none', () => {
  const message = (result: unknown): unknown => toolEvents(AT, S, F('tool.call.bash'), result, undefined, 1)[0]?.['error_message']
  assert.equal(message(F('result.deny')), 'refused by a plugin above')
  assert.equal(message({ isError: true, text: '<tool_use_error>Blocked: sleep 5\n\nuse Monitor instead</tool_use_error>' }), 'Blocked: sleep 5')
  assert.equal(message({ isError: true, result: 'Exit code 1\nboom' }), 'Exit code 1\nboom')
  assert.equal(message({ isError: true, text: 'a'.repeat(MESSAGE_RAW_MAX + 50) }), 'a'.repeat(MESSAGE_RAW_MAX))
  const long = `${'word '.repeat(MESSAGE_RAW_MAX / 5 - 1)}tokenthatstraddles`
  assert.equal(message({ isError: true, text: long }), 'word '.repeat(MESSAGE_RAW_MAX / 5 - 1).trimEnd())
  assert.equal(message({ isError: true, text: '  \n\n' }), undefined)
  assert.equal(message({ isError: true }), undefined)
  assert.equal(message(F('result.ok')), undefined)
  assert.equal(message({ text: 'looks like a failure but is not flagged' }), undefined)
  assert.equal('error_message' in (toolEvents(AT, S, F('tool.call.bash'), F('result.ok'), undefined, 1)[0] ?? {}), false)
})

test('tool_call: a declared wait names its kind, only a kind of the contract; another call names none', () => {
  const wait = (kind: unknown) => toolEvents(AT, S, { ...(F('tool.call.round') as object), kind }, F('result.ok'), undefined, 2)[0]?.['wait_kind']
  assert.deepEqual(['operator', 'done', 'deferred', 'stopped'].map(wait), ['operator', 'done', 'deferred', 'stopped'])
  assert.equal(wait('other'), undefined)
  assert.equal(wait(7), undefined)
  assert.equal(toolEvents(AT, S, { ...(F('tool.call.mcp') as object), kind: 'done' }, F('result.ok'), undefined, 2)[0]?.['wait_kind'], undefined)
})

test('tool_call: a declared wait carries a hash of its arguments, the same for the same ones and no word of them', () => {
  const hash = (args: Record<string, unknown>) => toolEvents(AT, S, { ...(F('tool.call.round') as object), ...args }, F('result.ok'), undefined, 2)[0]?.['wait_hash']
  const first = hash({ kind: 'done', blocks: 'the release' })
  assert.match(String(first), /^[0-9a-f]+$/)
  assert.equal(hash({ kind: 'done', blocks: 'the release' }), first)
  assert.notEqual(hash({ kind: 'done', blocks: 'the deploy' }), first)
  assert.equal(toolEvents(AT, S, F('tool.call.mcp'), F('result.ok'), undefined, 2)[0]?.['wait_hash'], undefined)
})

test('tool_call: the plugin and MCP calls read back from the transcript, each once, none still running, no built-in tool', () => {
  const claimed = new Collector()
  claimed.claim('toolu_01Seen')
  const events = transcriptToolEvents(AT, S, F('session.messages'), 'a1b2c3', id => claimed.claim(id))
  assert.deepEqual(events.map(e => [e['tool'], e['tool_use_id'], e['outcome']]), [
    ['mcp__github__gh', 'toolu_01Plug', 'ok'],
    ['mcp__orchestrator__review', 'toolu_01Fail', 'error'],
  ])
  assert.deepEqual(events[0], {
    ...HEAD, event: 'tool_call', agent: 'a1b2c3', tool: 'mcp__github__gh', mcp_server: 'github', mcp_tool: 'gh', tool_use_id: 'toolu_01Plug',
    outcome: 'ok', command: 'pr-merge', target: { repo: 'acme/app', pr: 12 },
  })
  assert.equal('duration_ms' in (events[0] ?? {}), false)
  assert.deepEqual(events[1]?.['target'], { repo: 'acme/app', pr: 7 })
  assert.deepEqual(transcriptToolEvents(AT, S, F('session.messages'), undefined, id => claimed.claim(id)).map(e => e['tool_use_id']), [])
  assert.deepEqual(transcriptToolEvents(AT, S, 'not a transcript', undefined, () => true), [])
})

test('tool_call: who refused — auto mode, the user, a rule, a hook, a plugin above; an error is no refusal', () => {
  const by = (result: string, check?: unknown) => toolEvents(AT, S, F('tool.call.bash'), F(result), checkOf(check), 1)[0]
  assert.equal(by('result.auto-mode')?.['decided_by'], 'auto_mode')
  assert.equal(by('result.user', F('tool.check.ask'))?.['decided_by'], 'user')
  assert.deepEqual(by('result.user', F('tool.check.ask'))?.['check'], { decision: 'ask', hook: 'PreToolUse' })
  assert.equal(by('result.deny')?.['decided_by'], 'plugin')
  assert.deepEqual([by('result.failed')?.['outcome'], by('result.failed')?.['decided_by']], ['error', undefined])
  assert.equal(checkOf(F('tool.check.allow')), undefined)
  assert.equal(deciderOf('Permission to use Bash with command x has been denied.', checkOf(F('tool.check.deny'))), 'rule')
  assert.equal(deciderOf('Permission to use Bash with command x has been denied.', undefined), 'user')
  assert.equal(deciderOf('Permission for this command was denied by a built-in Claude Code safety check', undefined), 'safety')
  // The host's own refusal of a wait by sleep is no hook's; another `Blocked:` text is a hook's.
  assert.equal(deciderOf('<tool_use_error>Blocked: sleep 5 followed by: echo ok</tool_use_error>', undefined), 'safety')
  assert.equal(deciderOf('Blocked: standalone sleep 30. To wait for a condition, use Monitor', undefined), 'safety')
  assert.equal(deciderOf('Blocked: curl call missing --max-time N', undefined), 'hook')
  // A refusal the host words itself for the plugins that checked the call: one named is the one, several leave it unsaid.
  assert.equal(deciderOf('Permission to use Bash denied by plugin orchestrator: write the real path', { decision: 'ask' }), 'plugin:orchestrator')
  assert.equal(deciderOf('Permission to use Bash denied by plugins orchestrator, telemetry: write the real path', { decision: 'ask' }), 'plugin')
  assert.deepEqual(outcomeOf({ isError: true, text: 'Permission to use Bash denied by plugins orchestrator, telemetry: the host cannot check this script' }, { decision: 'ask' }), { outcome: 'refused', decided_by: 'plugin' })
  assert.equal(deciderOf('anything', { decision: 'deny', rule: 'Bash(rm:*)' }), 'rule')
  assert.equal(deciderOf('anything', { decision: 'deny', hook: 'PreToolUse' }), 'hook')
  assert.equal(deciderOf('anything', { decision: 'deny', plugin: 'norms' }), 'plugin:norms')
  assert.equal(deciderOf('anything', { decision: 'deny' }), 'policy')
})

test('question: an AskUserQuestion keeps headers, option counts and the letters chosen, never the texts', () => {
  const events = toolEvents(AT, S, F('tool.call.ask'), F('result.ask'), undefined, 45_000)
  assert.deepEqual(events[1], {
    ...HEAD, event: 'question', source: 'ask_user', count: 3, headers: ['Store', 'Parts', 'Else'], options: [2, 3, 2],
    multi: [false, true, false], chosen: ['B', 'AC', 'other'], wait_ms: 45_000,
  })
  assert.ok(!JSON.stringify(events).includes('Which store'))
  const unanswered = toolEvents(AT, S, F('tool.call.ask'), F('result.user'), undefined, 1)[1]
  assert.deepEqual(unanswered?.['chosen'], ['-', '-', '-'])
})

test('question: a round question declared to the operator', () => {
  const events = toolEvents(AT, S, F('tool.call.round'), F('result.ok'), undefined, 2)
  assert.deepEqual(events[1], { ...HEAD, event: 'question', source: 'round', kind: 'operator', urgent: true })
  assert.ok(!JSON.stringify(events).includes('never kept'))
})

test('agent_spawned and agent_closed: a session launched and closed through the launcher', () => {
  const spawn = toolEvents(AT, S, F('tool.call.spawn'), F('result.ok'), undefined, 9000)[1]
  assert.deepEqual(spawn, { ...HEAD, event: 'agent_spawned', kind: 'session', title: 'Agent: telemetry', role: 'worker', tier: 'deep' })
  const close = toolEvents(AT, S, F('tool.call.close'), F('result.ok'), undefined, 10)[1]
  assert.deepEqual(close, { ...HEAD, event: 'agent_closed', kind: 'session', title: 'Agent: telemetry' })
  assert.equal(toolEvents(AT, S, F('tool.call.spawn'), F('result.failed'), undefined, 1).length, 1)
  assert.deepEqual(orchestrationOf('iterm-agent.sh spawn --auditor --title x')[0]?.fields['role'], 'auditor')
  assert.deepEqual(orchestrationOf('iterm-agent.sh spawn --coordinator-successor')[0]?.fields['role'], 'coordinator')
  assert.deepEqual(orchestrationOf('iterm-agent.sh list'), [])
})

test('dispatch: the record\'s writes are not read from the command line, its script publishes them', () => {
  assert.deepEqual(toolEvents(AT, S, F('tool.call.dispatch'), F('result.ok'), undefined, 10).map(e => e.event), ['tool_call'])
  assert.deepEqual(orchestrationOf('dispatch-record.sh summary /r'), [])
})

test('tool_call: a skill names itself', () => {
  assert.equal(toolEvents(AT, S, F('tool.call.skill'), F('result.ok'), undefined, 1)[0]?.['skill'], 'method:lifecycle')
})

test('agent_spawned and agent_closed: a subagent, its type and model, its first run', () => {
  const spawn = agentSpawned(AT, S, F('agent.spawn'), F('agent.spawn.result'))
  assert.deepEqual(spawn, {
    ...HEAD, event: 'agent_spawned', kind: 'subagent', child: 'a1b2c3', subagent_type: 'Explore', model: 'claude-haiku-5-5',
    requested_model: 'haiku', background: false, provider: 'engine', description: 'Explore the store',
  })
  assert.deepEqual(agentClosed(AT, S, 'a1b2c3', { run: 1, since: AT - 2000 }, F('turn.complete.child')), {
    ...HEAD, event: 'agent_closed', kind: 'subagent', child: 'a1b2c3', run: 1, duration_ms: 2000, reason: 'answer',
  })
})

test('agent_closed: a later run is counted from its own start, or by the host\'s figure when that start was not seen', () => {
  const child = F('turn.complete.child') as Record<string, unknown>
  assert.deepEqual([agentClosed(AT, S, 'a1b2c3', { run: 2, since: AT - 300 }, child)['run'], agentClosed(AT, S, 'a1b2c3', { run: 2, since: AT - 300 }, child)['duration_ms']], [2, 300])
  const unseen = agentClosed(AT, S, 'a1b2c3', { run: 3 }, { ...child, durationMs: 4200 })
  assert.deepEqual([unseen['run'], unseen['duration_ms']], [3, 4200])
  // A child whose spawn the module did not see: a close with no rank.
  const unknown = agentClosed(AT, S, 'a1b2c3', {}, { ...child, durationMs: 70 })
  assert.deepEqual(['run' in unknown, unknown['duration_ms']], [false, 70])
})

test('origin: the plan of the configuration directory, on every event the collector buffers', () => {
  const home = '/home/u'
  assert.deepEqual(originOf(undefined, undefined, { config: '/home/u/.claude', home }), { plan: 'plan1' })
  assert.deepEqual(originOf(undefined, 'deep', { config: '/home/u/.claude-bis/', home }), { tier: 'deep', plan: 'plan2' })
  assert.deepEqual(originOf(undefined, undefined, { config: '/srv/other', home }), { plan: '/srv/other' })
  assert.deepEqual(originOf(undefined, undefined, { config: '', home }), {})
  const c = new Collector()
  c.setOrigin(originOf(undefined, undefined, { config: '/home/u/.claude-bis', home }))
  c.push(firstTurn(AT, S, undefined, undefined))
  assert.equal((JSON.parse(c.drain()) as Record<string, unknown>)['plan'], 'plan2')
})

test('origin: the launcher\'s orchestrator and tier, on every event the collector buffers', () => {
  assert.deepEqual(originOf('Orch: billing [a1b2c3]', 'Deep'), { parent: 'Orch: billing [a1b2c3]', tier: 'deep' })
  assert.deepEqual(originOf(undefined, undefined), {})
  assert.deepEqual(originOf('  ', 'not a tier!'), {})
  const c = new Collector()
  c.setOrigin(originOf('Orch: billing [a1b2c3]', 'standard'))
  c.push(firstTurn(AT, S, undefined, undefined))
  c.setTitle('Agent: store')
  // A launched session's spawn keeps the child's own tier beside the tier this session was launched on.
  c.push(...toolEvents(AT, S, { tool: 'Bash', command: 'iterm-agent.sh spawn --title "Agent: x" --tier light' }, F('result.ok'), undefined, 1))
  const lines = c.drain().trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  assert.deepEqual(lines.map(l => [l['event'], l['parent'], l['launch_tier'], l['tier']]), [
    ['first_turn', 'Orch: billing [a1b2c3]', 'standard', undefined],
    ['tool_call', 'Orch: billing [a1b2c3]', 'standard', undefined],
    ['agent_spawned', 'Orch: billing [a1b2c3]', 'standard', 'light'],
  ])
  assert.equal(CUTS['parent'], 80)
  const plain = new Collector()
  plain.push(firstTurn(AT, S, undefined, undefined))
  assert.equal(plain.drain().includes('parent'), false)
})

test('roles from titles; projects from directories; MCP names', () => {
  assert.deepEqual(
    ['Orch: billing', 'Coord: machine', 'Agent: x', 'Audit: y', 'Review telemetry', 'scratch', undefined].map(t => roleOf(t)),
    ['orchestrator', 'coordinator', 'worker', 'auditor', 'reviewer', 'other', 'other'],
  )
  assert.equal(roleOf(undefined, true), 'worker')
  assert.equal(projectOf('/a/b/'), 'b')
  assert.equal(projectOf('/a/b/', 'o/n'), 'o/n')
  assert.equal(projectOf(undefined), undefined)
  assert.equal(mcpOf('Bash'), undefined)
  assert.deepEqual(mcpOf('mcp__plugin-authoring__scan_secrets'), { server: 'plugin-authoring', name: 'scan_secrets' })
})

test('Collector: buffers until drained, flags the flush threshold, pairs checks and spawns once', () => {
  const c = new Collector()
  assert.equal(c.drain(), '')
  const e = firstTurn(AT, S, undefined, undefined)
  assert.equal(c.push(...Array.from({ length: FLUSH_AT - 1 }, () => e)), false)
  assert.equal(c.push(e), true)
  assert.equal(c.size, FLUSH_AT)
  assert.equal(c.drain().split('\n').length, FLUSH_AT + 1)
  assert.equal(c.size, 0)
  c.noteCheck('t1', { decision: 'deny' })
  c.noteCheck(undefined, { decision: 'deny' })
  c.noteCheck('t2', undefined)
  assert.deepEqual(c.takeCheck('t1'), { decision: 'deny' })
  assert.equal(c.takeCheck('t1'), undefined)
  assert.equal(c.takeCheck(undefined), undefined)
  c.spawned('a', 5)
  c.spawned(undefined, 6)
  c.runStarted('a', 7)
  assert.deepEqual(c.closing('a'), { run: 1, since: 5 })
})

test('Collector: each run of a subagent is ranked from its spawn; a later run starts at its first turn', () => {
  const c = new Collector()
  c.spawned('a', 5)
  c.runStarted('a', 6)
  assert.deepEqual(c.closing('a'), { run: 1, since: 5 })
  // Sent a message, the child runs again: two turn starts, the first is the run's.
  c.runStarted('a', 50)
  c.runStarted('a', 60)
  assert.deepEqual(c.closing('a'), { run: 2, since: 50 })
  // A run whose start was not seen keeps its rank and has no start.
  assert.deepEqual(c.closing('a'), { run: 3 })
  // A child spawned before the module loaded: no rank.
  c.runStarted('b', 70)
  assert.deepEqual(c.closing('b'), { since: 70 })
  assert.deepEqual(c.closing('b'), {})
})

const SHA = '0123456789abcdef0123456789abcdef01234567'
const gh = (command: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ tool: 'mcp__github__gh', tool_use_id: 'toolu_01Gh', command, args, ...extra })
const targetOf = (input: unknown, result: unknown = F('result.ok')): unknown => toolEvents(AT, S, input, result, undefined, 1)[0]?.['target']

test('target: a github tool call names its repository, pull request and head from its arguments', () => {
  assert.deepEqual(targetOf(gh('pr-merge', { pr: 12, sha: SHA }, { repo: 'acme/thing' })), { repo: 'acme/thing', pr: 12, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(gh('pr-status', { pr: '7', repo: 'acme/thing' })), { repo: 'acme/thing', pr: 7 })
  assert.deepEqual(targetOf(gh('pr-list', {})), undefined)
  assert.deepEqual(targetOf(gh('pr-merge', { pr: 'not-a-number', repo: 'no spaces/allowed here', sha: 'zz' })), undefined)
})

test('target: a github tool call that names nothing in its arguments is read from its result', () => {
  const gate = { result: JSON.stringify({ repo: 'acme/thing', pr: 12, head: SHA, state: 'open' }) }
  assert.deepEqual(targetOf(gh('pr-gate', {}), gate), { repo: 'acme/thing', pr: 12, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(gh('pr-create', {}), { text: 'https://github.com/acme/thing/pull/30' }), { repo: 'acme/thing', pr: 30 })
  assert.deepEqual(targetOf(gh('pr-gate', { pr: 5 }), gate), { pr: 5 })
  assert.equal(targetOf(gh('pr-list', {}), { text: 'no pull request' }), undefined)
})

test('target: only a github call carries one', () => {
  assert.equal(targetOf({ tool: 'mcp__cloudflare__cf', command: 'zones', args: { pr: 3, repo: 'a/b' } }), undefined)
  assert.equal(targetOf(F('tool.call.skill')), undefined)
  assert.equal(targetOf(F('tool.call.bash')), undefined)
})

test('target: a Bash gh or git push line names what its arguments name plainly', () => {
  const bash = (command: string) => targetOf({ tool: 'Bash', tool_use_id: 'toolu_01B', command })
  assert.deepEqual(bash(`gh pr merge 12 -R acme/thing --match-head-commit ${SHA}`), { repo: 'acme/thing', pr: 12, head: SHA.slice(0, 12) })
  assert.deepEqual(bash('cd /w && gh pr view 40 --repo acme/thing'), { repo: 'acme/thing', pr: 40 })
  assert.deepEqual(bash('gh pr checks https://github.com/acme/thing/pull/9'), { repo: 'acme/thing', pr: 9 })
  assert.deepEqual(bash('git push https://github.com/acme/thing.git HEAD:feat/x'), { repo: 'acme/thing' })
  assert.deepEqual(bash('git -c a=b push git@github.com:acme/thing.git HEAD:feat/x'), { repo: 'acme/thing' })
  assert.equal(bash('git push -u origin feat/x'), undefined)
  assert.equal(bash('gh pr list'), undefined)
  assert.equal(bash('npm test -- 12 -R acme/thing'), undefined)
})

test('target: its values are redacted as any other', () => {
  const [event] = toolEvents(AT, S, gh('pr-merge', { pr: 1 }, { repo: 'zq9-env-value-1/thing' }), F('result.ok'), undefined, 1)
  assert.deepEqual(event?.['target'], { repo: 'zq9-env-value-1/thing', pr: 1 })
  const redacted = redactValue(event, new Map([['TOKEN', 'zq9-env-value-1']])).value as Record<string, unknown>
  assert.deepEqual(redacted['target'], { repo: '[REDACTED:env]/thing', pr: 1 })
})

test('title: the Collector stamps its events with the session\'s title and role once it knows them, never over a kind\'s own', () => {
  const c = new Collector()
  const before = firstTurn(AT, S, undefined, undefined)
  c.push(before)
  c.setTitle('Agent: actor')
  c.push(before, toolEvents(AT, S, F('tool.call.spawn'), F('result.ok'), undefined, 1)[1] as never)
  const lines = c.drain().trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  assert.deepEqual([lines[0]?.['title'], lines[0]?.['role']], [undefined, undefined])
  assert.deepEqual([lines[1]?.['title'], lines[1]?.['role']], ['Agent: actor', 'worker'])
  assert.deepEqual([lines[2]?.['title'], lines[2]?.['role']], ['Agent: telemetry', 'worker'])
  c.setTitle('Orch: billing')
  c.push(before)
  assert.deepEqual([JSON.parse(c.drain())['title'], c.title], ['Orch: billing', 'Orch: billing'])
})

test('title: read once from the transcript head, only while unknown', () => {
  const c = new Collector()
  assert.equal(c.wantsHeadRead(), true)
  assert.equal(c.wantsHeadRead(), false)
  const known = new Collector()
  known.setTitle('Coord: x')
  assert.equal(known.wantsHeadRead(), false)
})

test('title: the three sources', () => {
  assert.equal(sessionTitleOf({ cwd: '/w', session_title: 'Agent: x' }), 'Agent: x')
  assert.equal(sessionTitleOf({ cwd: '/w' }), undefined)
  assert.equal(sessionTitleOf({ session_title: '  ' }), undefined)
  const rename = { tool: 'mcp__orchestrator__rename_session', name: 'Orch : billing' }
  assert.equal(renamedTo(rename, F('result.ok'), undefined), 'Orch: billing')
  assert.equal(renamedTo(rename, F('result.failed'), undefined), undefined)
  assert.equal(renamedTo({ tool: 'mcp__orchestrator__other', name: 'x' }, F('result.ok'), undefined), undefined)
  assert.equal(renamedTo({ tool: 'Bash', name: 'x' }, F('result.ok'), undefined), undefined)
  const head = ['{"type":"last-prompt","sessionId":"s"}', '{"type":"custom-title","customTitle":"Agent: actor","sessionId":"s"}', '{"type":"custom-title","customTitle":"Agent: act'].join('\n')
  assert.equal(titleFromTranscriptHead(head), 'Agent: actor')
  assert.equal(titleFromTranscriptHead('{"type":"mode"}\nnot json'), undefined)
  assert.equal(titleFromTranscriptHead(''), undefined)
})

// ----- the corrective round: what a title, a target and a remote may and may not name -----

const closeLine = "/plugins/orchestrator/skills/iterm-agents/scripts/iterm-agent.sh close --title 'Agent: x'"
const bashCall = (command: string) => ({ tool: 'Bash', tool_use_id: 'toolu_01B', command })

test('title: a launched session\'s spawn and close take the role of the child\'s own title, not the actor\'s', () => {
  const c = new Collector()
  c.setTitle('Orch: billing')
  const spawn = toolEvents(AT, S, bashCall("iterm-agent.sh spawn --dir /w --title 'Review: x' --brief /b.md"), F('result.ok'), undefined, 1)[1]
  const close = toolEvents(AT, S, bashCall(closeLine), F('result.ok'), undefined, 1)[1]
  assert.equal(close?.['event'], 'agent_closed')
  c.push(spawn as never, close as never)
  const lines = c.drain().trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  assert.deepEqual([lines[0]?.['title'], lines[0]?.['role']], ['Review: x', 'reviewer'])
  assert.deepEqual([lines[1]?.['title'], lines[1]?.['role']], ['Agent: x', 'worker'])
})

test('title: it is cut like any free text', () => {
  assert.equal(CUTS['title'], 80)
  assert.equal((cutFields({ title: 'T'.repeat(500) }) as { title: string }).title.length, 81)
})

test('target: arguments that name a pr are the only source: the result is not read, nor mixed in', () => {
  const cited = { text: 'see https://github.com/other/z/pull/3' }
  assert.deepEqual(targetOf(gh('pr-status', { pr: 5 }), cited), { pr: 5 })
  assert.deepEqual(targetOf(gh('pr-status', { pr: 5, repo: 'acme/thing' }), cited), { repo: 'acme/thing', pr: 5 })
  assert.deepEqual(targetOf(gh('pr-status', {}), cited), { repo: 'other/z', pr: 3 })
  const gate5 = { result: JSON.stringify({ repo: 'acme/thing', pr: 5, head: SHA }) }
  assert.deepEqual(targetOf(gh('pr-gate', { pr: 5 }), gate5), { repo: 'acme/thing', pr: 5, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(gh('pr-gate', { pr: 5 }), { result: JSON.stringify({ pr: 5, note: 'see https://github.com/other/z/pull/3' }) }), { pr: 5 })
  assert.deepEqual(targetOf(gh('pr-gate', { pr: 6 }), gate5), { pr: 6 })
})

test('target: without a pr in the arguments, one source gives repo and pr together; several pull URLs give nothing', () => {
  const list = { text: 'https://github.com/a/b/pull/1\nhttps://github.com/c/d/pull/2' }
  assert.equal(targetOf(gh('pr-list', {}), list), undefined)
  assert.deepEqual(targetOf(gh('pr-list', {}), { text: 'https://github.com/a/b/pull/1 and again https://github.com/a/b/pull/1' }), { repo: 'a/b', pr: 1 })
})

test('target: a number is a pr for a pr command only, and a leading # is dropped', () => {
  assert.equal(targetOf(gh('issue-view', { number: 7 })), undefined)
  assert.deepEqual(targetOf(gh('issue-view', { number: 7, repo: 'acme/thing' })), { repo: 'acme/thing' })
  assert.deepEqual(targetOf(gh('pr-get', { number: 7, repo: 'acme/thing' })), { repo: 'acme/thing', pr: 7 })
  assert.deepEqual(targetOf(gh('pr-status', { pr: '#12', repo: 'acme/thing' })), { repo: 'acme/thing', pr: 12 })
})

test('target: a github host is anchored: notgithub.com is no pull request nor remote', () => {
  assert.equal(targetOf(gh('pr-create', {}), { text: 'https://notgithub.com/acme/thing/pull/30' }), undefined)
  assert.equal(targetOf(bashCall('gh pr checks https://notgithub.com/acme/thing/pull/9')), undefined)
  assert.equal(targetOf(bashCall('git push https://notgithub.com/acme/thing.git HEAD:x')), undefined)
  assert.deepEqual(targetOf(bashCall('git push git@github.com:acme/thing.git HEAD:x')), { repo: 'acme/thing' })
  assert.deepEqual(targetOf(bashCall('gh pr checks https://www.github.com/acme/thing/pull/9')), { repo: 'acme/thing', pr: 9 })
})

test('target: a Bash gh takes a pull URL only as a standalone positional of a pr subcommand with no number and no repo flag', () => {
  assert.deepEqual(targetOf(bashCall('gh pr comment 12 --body "see https://github.com/x/y/pull/3"')), { pr: 12 })
  assert.equal(targetOf(bashCall('gh pr comment --body "see https://github.com/x/y/pull/3" 12')), undefined)
  assert.deepEqual(targetOf(bashCall('gh pr comment 12 -R a/b --body "see https://github.com/x/y/pull/3"')), { repo: 'a/b', pr: 12 })
  assert.deepEqual(targetOf(bashCall('gh pr merge 12 https://github.com/x/y/pull/3')), { pr: 12 })
  assert.equal(targetOf(bashCall('gh issue view https://github.com/x/y/pull/3')), undefined)
  assert.deepEqual(targetOf(bashCall('gh pr view https://github.com/x/y/pull/3')), { repo: 'x/y', pr: 3 })
  assert.deepEqual(targetOf(bashCall('gh pr view https://github.com/x/y/pull/3 -R a/b')), { repo: 'a/b' })
})

test('target: git push is the git subcommand, not any word', () => {
  assert.equal(targetOf(bashCall('git log --grep push https://github.com/a/b')), undefined)
  assert.equal(targetOf(bashCall('git commit -m push https://github.com/a/b')), undefined)
  assert.deepEqual(targetOf(bashCall('git -C /w push https://github.com/a/b HEAD:x')), { repo: 'a/b' })
})

// ----- the review and record calls: they act on a pull request at a head like a github call -----

const written = `/home/u/.claude/pr-records/acme/thing/${SHA}/review.20260101T000000Z.orchestrator.json`
const review = (args: Record<string, unknown>) => ({ tool: 'mcp__orchestrator__review', tool_use_id: 'toolu_01Rv', ...args })
const recorded = (args: Record<string, unknown>) => ({ tool: 'mcp__github__record', tool_use_id: 'toolu_01Rc', ...args })

test('target: an orchestrator review names its repository and pull request, and its head when the result names it', () => {
  assert.deepEqual(targetOf(review({ pr: 12, repo: 'acme/thing', verdict: 'pass' })), { repo: 'acme/thing', pr: 12 })
  assert.deepEqual(targetOf(review({ pr: 12, repo: 'acme/thing', verdict: 'pass' }), { text: written }), { repo: 'acme/thing', pr: 12, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(review({ pr: 12 }), { text: `record: ${written}` }), { repo: 'acme/thing', pr: 12, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(review({ pr: 12 })), { pr: 12 })
  assert.deepEqual(targetOf(review({ pr: 12, repo: 'acme/thing', dir: '/w/clone' })), { repo: 'acme/thing', pr: 12 })
  assert.equal(targetOf(review({ verdict: 'pass' })), undefined)
})

test('target: a record call names its repository and pull request, and its head when the result names it', () => {
  assert.deepEqual(targetOf(recorded({ pr: 7, repo: 'acme/thing', result: 'pass' })), { repo: 'acme/thing', pr: 7 })
  assert.deepEqual(targetOf(recorded({ pr: 7, repo: 'acme/thing', result: 'pass' }), { text: written }), { repo: 'acme/thing', pr: 7, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(recorded({ pr: '#7' }), { result: written }), { repo: 'acme/thing', pr: 7, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(recorded({ pr: 7 })), { pr: 7 })
  assert.deepEqual(targetOf(recorded({ exempt: true, repo: 'acme/thing' })), { repo: 'acme/thing' })
  assert.equal(targetOf(recorded({ result: 'pass' })), undefined)
})

test('target: a record result of another repository gives no head to the call, and a case difference does not', () => {
  assert.deepEqual(targetOf(recorded({ pr: 7, repo: 'acme/other' }), { text: written }), { repo: 'acme/other', pr: 7 })
  assert.deepEqual(targetOf(recorded({ pr: 7, repo: 'Acme/Thing' }), { text: written }), { repo: 'Acme/Thing', pr: 7, head: SHA.slice(0, 12) })
  assert.deepEqual(targetOf(recorded({ pr: 7, repo: 'acme/thing' }), { text: 'error: no such head' }), { repo: 'acme/thing', pr: 7 })
})

const escapeOf = (input: unknown, result: unknown = F('result.ok')): Record<string, unknown> | undefined => toolEvents(AT, S, input, result, undefined, 1).find(e => e['event'] === 'escape')

test('escape: a fix pull request opened, or a fix commit, that names pull requests is an escape candidate, the names kept as written', () => {
  const opened = escapeOf(gh('pr-create', { title: 'fix(github): the gate reads the head', body: 'Regression of claude-plugins#470, see also https://github.com/acme/thing/pull/12 and #9.\n\nRelated: acme/other#3' }, { repo: 'acme/thing' }), { result: 'acme/thing#40 https://github.com/acme/thing/pull/40 head abc' })
  assert.deepEqual([opened?.['source'], opened?.['names'], opened?.['target']], ['pull_request', ['acme/thing#12', 'acme/other#3', 'claude-plugins#470', '#9'], { repo: 'acme/thing', pr: 40 }])
  const committed = escapeOf(bashCall("git commit -q -m 'fix(core): keep the lock (#455)' -m 'body'"))
  assert.deepEqual([committed?.['source'], committed?.['names']], ['commit', ['#455']])
  const ghCreate = escapeOf(bashCall("gh pr create -R acme/thing --title 'fix: x' --body 'after acme/thing#7'"))
  assert.deepEqual([ghCreate?.['source'], ghCreate?.['names']], ['pull_request', ['acme/thing#7']])
})

test('escape: a feature, a fix naming no pull request, a refused or failed call, a commit read from a file are none', () => {
  assert.equal(escapeOf(gh('pr-create', { title: 'feat: x', body: 'after #12' })), undefined)
  assert.equal(escapeOf(gh('pr-create', { title: 'fix: x', body: 'no reference' })), undefined)
  assert.equal(escapeOf(gh('pr-create', { title: 'fix: x', body: '#12' }), F('result.user')), undefined)
  assert.equal(escapeOf(gh('pr-update', { title: 'fix: x', body: '#12' })), undefined)
  assert.equal(escapeOf(bashCall('git commit -F /tmp/msg')), undefined)
  assert.equal(escapeOf(bashCall("git commit -m 'refactor: #12'")), undefined)
})

const ASK_INPUT = { file_path: '/Users/me/dev/app/config.json', content: 'never kept' }
const writeAsk = () => askOf({ tool: 'Write', input: ASK_INPUT, tool_use_id: 'toolu_01Write' }, F('tool.check.ask.write'))

test('permission_ask: the dialog\'s tool, target and mode, with the id, reason and asker of the ask tool.check announced', () => {
  const event = permissionAsk(AT, S, F('permission.request.write'), writeAsk())
  assert.deepEqual(event, {
    ...HEAD, event: 'permission_ask', tool: 'Write', tool_use_id: 'toolu_01Write',
    ask_reason: 'Claude requested permissions to write to /Users/me/dev/app/config.json, which is a sensitive file.',
    check: { decision: 'ask' }, permission_mode: 'default', file: '/Users/me/dev/app/config.json',
  })
  assert.equal(JSON.stringify(event).includes('never kept'), false)
})

test('permission_ask: a Bash line, an MCP call and a subagent\'s dialog; no matching ask leaves the id and reason out', () => {
  const bash = permissionAsk(AT, S, { tool_name: 'Bash', tool_input: { command: 'git push origin main' }, permission_mode: 'auto', agent_id: 'a1' }, undefined)
  assert.deepEqual([bash['tool'], bash['bash'], bash['agent'], bash['permission_mode'], bash['tool_use_id'], bash['ask_reason']], ['Bash', { head: 'git', heads: ['git'], line: 'git push origin main' }, 'a1', 'auto', undefined, undefined])
  const mcp = permissionAsk(AT, S, { tool_name: 'mcp__github__gh', tool_input: { command: 'pr-merge', args: { pr: 1 } } }, undefined)
  assert.deepEqual([mcp['mcp_server'], mcp['mcp_tool'], mcp['command']], ['github', 'gh', 'pr-merge'])
  assert.equal(permissionAsk(AT, S, { tool_name: 'WebFetch', tool_input: { url: 'https://example.org/a' } }, undefined)['url'], 'https://example.org/a')
})

test('permission_ask: a secret in the line or the path is redacted by the writer, and a long reason is cut', () => {
  const secret = ['gh', 'p_', 'q7Lm2Xp9Rz4Kw8Nv3Tb6Hc1Yd5Fs0Gjabcd'].join('')
  const event = permissionAsk(AT, S, { tool_name: 'Bash', tool_input: { command: `curl -H 'Authorization: Bearer ${secret}' https://x.example` } }, askOf({ tool: 'Bash', input: {}, tool_use_id: 'toolu_01Long' }, { decision: 'ask', reason: `why ${'r'.repeat(900)}` }))
  const stored = cutFields(redactValue(event, new Map()).value) as Record<string, unknown>
  assert.equal(JSON.stringify(stored).includes(secret), false)
  assert.match(JSON.stringify(stored), /REDACTED/)
  assert.equal(String(stored['ask_reason']).length <= CUTS['ask_reason']! + 1, true)
})

test('askOf: only an ask verdict is an ask', () => {
  assert.equal(askOf({ tool: 'Bash', input: {} }, { decision: 'allow' }), undefined)
  assert.equal(askOf({ tool: 'Bash', input: {} }, { decision: 'deny', reason: 'x' }), undefined)
  assert.equal(askOf({ input: {}, tool_use_id: 'x' }, { decision: 'ask' }), undefined)
  // A query or a call straight to its server names no call: no dialog is raised for it.
  assert.equal(askOf({ tool: 'Bash', input: {} }, { decision: 'ask' }), undefined)
  assert.equal(writeAsk()?.reason?.startsWith('Claude requested'), true)
})

test('takeAsk: a dialog takes the one ask of its tool, loop and arguments, once; several equal asks, other arguments, another tool or another loop leave it unmatched', () => {
  const c = new Collector()
  const ask = (id: string, input: unknown, tool = 'Write', agent?: string) => askOf({ tool, input, tool_use_id: id, agentId: agent }, { decision: 'ask', reason: id })
  c.noteAsk(ask('one', { a: 1, b: 2 }))
  c.noteAsk(ask('other', { a: 9 }))
  assert.equal(c.takeAsk('Write', { b: 2, a: 1 }, undefined)?.id, 'one')
  assert.equal(c.takeAsk('Write', { a: 1, b: 2 }, undefined), undefined)
  // Two concurrent asks of one tool: each dialog finds its own by its arguments; a rewrite of the arguments finds none.
  assert.equal(c.takeAsk('Write', { a: 5 }, undefined), undefined)
  assert.equal(c.takeAsk('Write', { a: 9 }, undefined)?.id, 'other')
  // The same call run twice: the dialog could be either, so it is bound to neither (and the stale ask stays out of reach of a guess).
  c.noteAsk(ask('first', { path: 'x' }))
  c.noteAsk(ask('second', { path: 'x' }))
  assert.equal(c.takeAsk('Write', { path: 'x' }, undefined), undefined)
  // The payload's own call id settles it.
  assert.equal(c.takeAsk('Write', { path: 'x' }, undefined, 'second')?.id, 'second')
  assert.equal(c.takeAsk('Write', { path: 'x' }, undefined)?.id, 'first')
  c.noteAsk(ask('bash', { command: 'ls' }, 'Bash'))
  c.noteAsk(ask('sub', { path: 'x' }, 'Write', 'a1'))
  assert.equal(c.takeAsk('Edit', { command: 'ls' }, undefined), undefined)
  assert.equal(c.takeAsk('Write', { path: 'x' }, undefined), undefined)
  assert.equal(c.takeAsk('Write', { path: 'x' }, 'a1')?.id, 'sub')
})

test('settleAsk: gives when the dialog was shown, once; an ask never shown is forgotten with its call; the memory is bounded', () => {
  const c = new Collector()
  c.noteAsk(askOf({ tool: 'Write', input: {}, tool_use_id: 'a' }, { decision: 'ask' }))
  c.noteAsk(askOf({ tool: 'Edit', input: {}, tool_use_id: 'b' }, { decision: 'ask' }))
  assert.equal(c.takeAsk('Write', {}, undefined)?.id, 'a')
  c.markShown('a', AT)
  assert.equal(c.settleAsk('a'), AT)
  assert.equal(c.settleAsk('a'), undefined)
  assert.equal(c.settleAsk('b'), undefined)
  assert.equal(c.takeAsk('Edit', {}, undefined), undefined)
  assert.equal(c.settleAsk(undefined), undefined)
  for (let i = 0; i < 250; i++) c.noteAsk(askOf({ tool: 'Write', input: { i }, tool_use_id: `t${i}` }, { decision: 'ask' }))
  assert.equal(c.takeAsk('Write', { i: 0 }, undefined)?.id, undefined)
  assert.equal(c.takeAsk('Write', { i: 249 }, undefined)?.id, 't249')
})

test('tool_call: a call whose dialog was shown carries the time from the dialog to its end; any other carries none', () => {
  const input = { tool: 'Write', tool_use_id: 'toolu_01Write' }
  assert.equal(toolEvents(AT + 7000, S, input, F('result.ok'), undefined, 7100, AT)[0]?.['ask_ms'], 7000)
  assert.equal('ask_ms' in (toolEvents(AT, S, input, F('result.ok'), undefined, 100)[0] ?? {}), false)
  const denied = toolEvents(AT + 3000, S, input, F('result.user'), undefined, 3100, AT)[0]
  assert.deepEqual([denied?.['outcome'], denied?.['decided_by'], denied?.['ask_ms']], ['refused', 'user', 3000])
})

test('permission_ask: a secret in the path or the URL is redacted like the line\'s, and both are cut', () => {
  const secret = ['gh', 'p_', 'q7Lm2Xp9Rz4Kw8Nv3Tb6Hc1Yd5Fs0Gjabcd'].join('')
  const event = permissionAsk(AT, S, { tool_name: 'Write', tool_input: { file_path: `/work/${secret}/notes.txt` } }, undefined)
  const fetched = permissionAsk(AT, S, { tool_name: 'WebFetch', tool_input: { url: `https://x.example/a?token=${secret}&${'q'.repeat(600)}` } }, undefined)
  for (const e of [event, fetched]) assert.equal(JSON.stringify(cutFields(redactValue(e, new Map()).value)).includes(secret), false)
  assert.equal(String((cutFields(redactValue(fetched, new Map()).value) as Record<string, unknown>)['url']).length <= LINE_MAX + 1, true)
})

test('markShown: the shown dialogs are bounded', () => {
  const c = new Collector()
  for (let i = 0; i < 150; i++) c.markShown(`e${i}`, AT)
  assert.equal(c.settleAsk('e0'), undefined)
  assert.equal(c.settleAsk('e149'), AT)
})
