// The hooks module over a fake host: each hook passes the call through untouched, buffers its
// events, writes them at the main turn's end and at the session's, and fails open.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Collector } from '../../../../hooks/collect.ts'
import { mount, register, scriptArgv, type Host } from '../../../../hooks/register.ts'

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../tests/fixtures/hook-inputs.json', import.meta.url)), 'utf8')) as Record<string, Record<string, unknown>>
const F = (name: string): Record<string, unknown> => fixture[name] ?? {}
const S = '60ed5626-9879-4041-892a-5db0ff0bad69'

type Handler = ($: Host, e: Record<string, unknown>, next: (e: unknown) => Promise<unknown>) => Promise<unknown>

/** True while a `session.start` hook runs: the host then answers the cumulative cost of a session's start. */
let starting = false

/** `startCost` is the cumulative cost the host holds at the session's start: none spent yet, unless a test loads the module again in a running session. */
function host(options: { costs?: number[]; startCost?: number; exitCode?: number; failUsage?: boolean; stdout?: string; transcript?: string; head?: string | Error; headExit?: number; repo?: unknown; remotes?: string; messages?: unknown; env?: Record<string, string> } = {}) {
  const costs = [...(options.costs ?? [])]
  let clock = Date.parse('2026-11-13T20:00:00.000Z')
  const runs: { argv: readonly string[]; stdin: string | undefined }[] = []
  const logs: string[] = []
  const $: Host = {
    plugin: { root: '/p/telemetry' },
    env: { get: async name => ({ HOME: '/home/u', ORCHESTRATOR_SPAWNED: '1', ...options.env } as Record<string, string>)[name] },
    clock: { now: async () => (clock += 100) },
    process: {
      run: async (argv, init) => {
        runs.push({ argv, stdin: init?.stdin })
        if (argv[0] === 'head') {
          if (options.head instanceof Error) throw options.head
          return { exitCode: options.headExit ?? 0, stdout: options.head ?? '', stderr: '' }
        }
        if (argv[0] === 'git') return { exitCode: 0, stdout: options.remotes ?? '', stderr: '' }
        return { exitCode: options.exitCode ?? 0, stdout: options.stdout ?? 'export: done\n', stderr: '' }
      },
    },
    session: {
      id: async () => S,
      model: async () => 'claude-opus-5-5',
      usage: async () => {
        if (options.failUsage) throw new Error('no usage')
        if (starting) return { ...fixture['usage'], cost: { usd: options.startCost ?? 0 } }
        const cost = costs.shift()
        return cost === undefined ? fixture['usage'] : { ...fixture['usage'], cost: { usd: cost } }
      },
      messages: async () => options.messages ?? [],
      info: async () => ({ transcriptPath: options.transcript ?? '' }),
      repo: async () => {
        if (options.repo instanceof Error) throw options.repo
        return options.repo === undefined ? null : options.repo
      },
    },
    ui: { log: text => logs.push(text) },
    tool: { register: async () => undefined },
  }
  return { $, runs, logs }
}

function hooks(collector = new Collector()) {
  const map = new Map<string, Handler>()
  mount((event, ...rest) => {
    const handler = rest[rest.length - 1] as Handler
    const matcher = rest.length === 2 ? (rest[0] as Record<string, string>) : undefined
    map.set(matcher?.['command'] ? `${event}:${matcher['command']}` : event, handler)
  }, collector)
  const hook = (name: string): Handler => {
    const handler = map.get(name)
    if (handler === undefined) throw new Error(`no hook ${name}`)
    if (name !== 'session.start') return handler
    return async (...args: Parameters<Handler>) => {
      starting = true
      try {
        return await handler(...args)
      } finally {
        starting = false
      }
    }
  }
  return { hook, names: [...map.keys()] }
}

const through = (answer: unknown) => async () => answer
/** Lets the writes a hook started without awaiting them finish. */
const written = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5))

test('register mounts the observers and the export command', () => {
  const names: string[] = []
  register((event: string, ...rest: unknown[]) => names.push(rest.length === 2 ? `${event}:${(rest[0] as Record<string, string>)['command']}` : event))
  assert.deepEqual(names, ['session.start', 'turn.start', 'turn.complete', 'tool.check', 'classic.PermissionRequest', 'tool.call', 'agent.spawn', 'session.end', 'command.run:telemetry:export'])
  assert.deepEqual(scriptArgv('/r', 'append', '/c'), ['node', '--experimental-strip-types', '--no-warnings', '/r/skills/telemetry/scripts/telemetry.ts', 'append', '--config', '/c'])
})

test('a session: every result passes through, the events are written at the main turn\'s end and at the session\'s', async () => {
  const { $, runs } = host()
  const { hook } = hooks()
  const ok = F('result.ok')
  assert.deepEqual(await hook('session.start')($, F('session.start'), through({ cwd: '/w' })), { cwd: '/w' })
  assert.deepEqual(await hook('turn.start')($, { text: '', turnId: 't1' }, through({ turnId: 't1' })), { turnId: 't1' })
  await hook('turn.start')($, { text: '', turnId: 't2' }, through({ turnId: 't2' }))
  assert.equal(await hook('tool.check')($, { tool: 'Bash', input: {}, tool_use_id: 'toolu_01Bash' }, through(F('tool.check.ask'))), F('tool.check.ask'))
  assert.equal(await hook('tool.call')($, F('tool.call.bash'), through(F('result.user'))), F('result.user'))
  assert.equal(await hook('agent.spawn')($, F('agent.spawn'), through(F('agent.spawn.result'))), F('agent.spawn.result'))
  await hook('turn.complete')($, F('turn.complete.child'), through({ text: '' }))
  assert.equal(runs.length, 0)
  assert.equal(await hook('turn.complete')($, F('turn.complete'), through(ok)), ok)
  assert.equal(runs.length, 1)
  const written = (runs[0]?.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  assert.deepEqual(written.map(e => e['event']), ['session_start', 'first_turn', 'tool_call', 'agent_spawned', 'turn_end', 'agent_closed', 'turn_end'])
  assert.equal(written[0]?.['spawned'], true)
  assert.deepEqual([written[2]?.['outcome'], written[2]?.['decided_by'], written[2]?.['duration_ms']], ['refused', 'user', 100])
  assert.equal(await hook('session.end')($, F('session.end'), through({ sessionId: S })) !== undefined, true)
  assert.equal(runs.length, 2)
  const last = JSON.parse(runs[1]?.stdin ?? '{}') as Record<string, unknown>
  assert.deepEqual([last['event'], last['turns']], ['session_end', 1])
})

test('a spawned session: every event carries the orchestrator it reports to and the tier it was launched on', async () => {
  const { $, runs } = host({ env: { ORCHESTRATOR_REPORTS_TO: 'Orch: billing [a1b2c3]', ORCHESTRATOR_TIER: 'standard' } })
  const { hook } = hooks()
  await hook('session.start')($, F('session.start'), through({}))
  await hook('turn.start')($, { text: '', turnId: 't1' }, through({}))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const written = (runs[0]?.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  assert.deepEqual(written.map(e => [e['event'], e['parent'], e['launch_tier']]), [
    ['session_start', 'Orch: billing [a1b2c3]', 'standard'], ['first_turn', 'Orch: billing [a1b2c3]', 'standard'], ['turn_end', 'Orch: billing [a1b2c3]', 'standard'],
  ])
  // The operator's own session carries neither.
  const own = host()
  const plain = hooks()
  await plain.hook('session.start')(own.$, F('session.start'), through({}))
  await plain.hook('turn.complete')(own.$, F('turn.complete'), through({ text: '' }))
  assert.equal((own.runs[0]?.stdin ?? '').includes('parent') || (own.runs[0]?.stdin ?? '').includes('launch_tier'), false)
})

test('every event names the plan of the configuration directory the session runs on, plan 1 when none is set', async () => {
  const planOf = async (env: Record<string, string>): Promise<unknown[]> => {
    const { $, runs } = host({ env })
    const { hook } = hooks()
    await hook('session.start')($, F('session.start'), through({}))
    await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
    return (runs[0]?.stdin ?? '').trim().split('\n').map(l => (JSON.parse(l) as Record<string, unknown>)['plan'])
  }
  assert.deepEqual(await planOf({ HOME: '/home/u', CLAUDE_CONFIG_DIR: '/home/u/.claude-bis' }), ['plan2', 'plan2'])
  assert.deepEqual(await planOf({ HOME: '/home/u' }), ['plan1', 'plan1'])
})

test('a subagent sent a message runs again: each run\'s end is a close, ranked, the later one timed from its own start', async () => {
  const { $, runs } = host()
  const { hook } = hooks()
  await hook('agent.spawn')($, F('agent.spawn'), through(F('agent.spawn.result')))
  await hook('turn.start')($, { text: '', turnId: 'c1', agentId: 'a1b2c3' }, through({}))
  await hook('turn.complete')($, F('turn.complete.child'), through({ text: '' }))
  await hook('turn.start')($, { text: '', turnId: 'c2', agentId: 'a1b2c3' }, through({}))
  await hook('turn.complete')($, F('turn.complete.child'), through({ text: '' }))
  // A child the module never saw spawned still closes, with no rank.
  await hook('turn.complete')($, { ...F('turn.complete.child'), agentId: 'zz9' }, through({ text: '' }))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const closes = (runs[0]?.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e['event'] === 'agent_closed')
  assert.deepEqual(closes.map(e => [e['child'], e['run']]), [['a1b2c3', 1], ['a1b2c3', 2], ['zz9', undefined]])
  assert.equal(closes.every(e => typeof e['duration_ms'] === 'number'), true)
  // The first run is counted from the spawn, the second from its own first turn: the shorter of the two.
  assert.equal(Number(closes[1]?.['duration_ms']) < Number(closes[0]?.['duration_ms']), true)
  assert.equal(closes[2]?.['duration_ms'], 2000)
})

test('plugin tool calls: a plugin that answers in place of next hides its call from tool.call, so the turn\'s end reads it from the transcript, once', async () => {
  const { $, runs } = host({ messages: F('session.messages') })
  const { hook } = hooks()
  // The call the hook did see is claimed there and not written a second time.
  await hook('tool.call')($, { tool: 'mcp__github__gh', tool_use_id: 'toolu_01Seen', command: 'pr-get', args: { pr: 3 } }, through(F('result.ok')))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const written = runs.flatMap(r => (r.stdin ?? '').trim().split('\n')).filter(l => l !== '').map(l => JSON.parse(l) as Record<string, unknown>)
  const calls = written.filter(e => e['event'] === 'tool_call')
  assert.deepEqual(calls.map(e => e['tool_use_id']), ['toolu_01Seen', 'toolu_01Plug', 'toolu_01Fail'])
  assert.deepEqual(calls.slice(1).map(e => [e['mcp_server'], e['mcp_tool']]), [['github', 'gh'], ['orchestrator', 'review']])
})

test('plugin tool calls: a resumed session\'s earlier calls are not written again', async () => {
  const { $, runs } = host({ messages: F('session.messages') })
  const { hook } = hooks()
  await hook('session.start')($, F('session.start'), through({}))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const calls = runs.flatMap(r => (r.stdin ?? '').trim().split('\n')).map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e['event'] === 'tool_call')
  assert.deepEqual(calls.map(e => e['tool_use_id']), [])
})

test('plugin tool calls: a call running at one read is written at the next that holds its result', async () => {
  const use = { tool_use_id: 'toolu_01Late', tool: 'mcp__orchestrator__review', input: { pr: 4 } }
  let held: unknown[] = [{ role: 'assistant', text: '', toolUses: [use] }]
  const { $, runs } = host()
  $.session.messages = async () => held
  const { hook } = hooks()
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  held = [{ role: 'assistant', text: '', toolUses: [{ ...use, text: 'done' }] }]
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const calls = runs.flatMap(r => (r.stdin ?? '').trim().split('\n')).map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e['event'] === 'tool_call')
  assert.deepEqual(calls.map(e => [e['tool_use_id'], e['outcome']]), [['toolu_01Late', 'ok']])
})

test('plugin tool calls: a subagent\'s turn end reads that agent\'s own conversation; a host that cannot read it loses no turn_end', async () => {
  const asked: unknown[] = []
  const { $, runs } = host({ messages: F('session.messages') })
  const read = $.session.messages
  $.session.messages = async args => (asked.push(args), read(args))
  const { hook } = hooks()
  await hook('turn.complete')($, F('turn.complete.child'), through({ text: '' }))
  assert.deepEqual(asked, [{ agentId: 'a1b2c3' }])
  $.session.messages = async () => { throw new Error('denied') }
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const events = runs.flatMap(r => (r.stdin ?? '').trim().split('\n')).map(l => JSON.parse(l) as Record<string, unknown>).map(e => e['event'])
  assert.equal(events.filter(e => e === 'turn_end').length, 2)
  assert.equal(events.filter(e => e === 'tool_call').length, 3)
})

test('turn_end: each turn records its own cost, and the turns\' costs add up to the session\'s cumulative figure', async () => {
  const { $, runs } = host({ costs: [0.5, 1.25, 1.25, 4.0] })
  const { hook } = hooks()
  for (const name of ['turn.complete', 'turn.complete.child', 'turn.complete', 'turn.complete']) await hook('turn.complete')($, F(name), through({ text: '' }))
  const turns = runs.flatMap(r => (r.stdin ?? '').trim().split('\n')).map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e['event'] === 'turn_end')
  assert.deepEqual(turns.map(e => e['cost_usd']), [0.5, 1.25, 1.25, 4])
  assert.deepEqual(turns.map(e => e['turn_cost_usd']), [0.5, 0.75, 0, 2.75])
  assert.equal(turns.reduce((sum, e) => sum + (e['turn_cost_usd'] as number), 0), 4)
})

test('a module loaded again in a running session: the cost spent before is the next turn\'s baseline, and neither the start nor the first turn is written again', async () => {
  const { $, runs } = host({ startCost: 12.5, costs: [13.0, 13.75] })
  const { hook } = hooks()
  await hook('session.start')($, F('session.start'), through({ cwd: '/w' }))
  await hook('turn.start')($, F('turn.start'), through({}))
  for (let turn = 0; turn < 2; turn++) await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const events = runs.flatMap(r => (r.stdin ?? '').trim().split('\n')).filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
  assert.deepEqual(events.filter(e => e['event'] === 'session_start' || e['event'] === 'first_turn'), [])
  const turns = events.filter(e => e['event'] === 'turn_end')
  assert.deepEqual(turns.map(e => [e['cost_usd'], e['turn_cost_usd']]), [[13, 0.5], [13.75, 0.75]])
})

test('past the threshold a tool call writes without waiting for the turn\'s end', async () => {
  const { $, runs } = host()
  const collector = new Collector()
  const { hook } = hooks(collector)
  for (let i = 0; i < 100; i++) await hook('tool.call')($, F('tool.call.skill'), through(F('result.ok')))
  assert.equal(runs.length, 1)
  assert.equal(collector.size, 0)
})

test('fails open: a host that cannot answer, or a writer that fails, changes no result', async () => {
  const { $, logs } = host({ failUsage: true, exitCode: 1 })
  const { hook } = hooks()
  assert.deepEqual(await hook('session.start')($, F('session.start'), through({ cwd: '/w' })), { cwd: '/w' })
  assert.deepEqual(await hook('turn.complete')($, F('turn.complete'), through({ text: 'a' })), { text: 'a' })
  const broken = { ...$, clock: { now: async () => { throw new Error('no clock') } } }
  assert.equal(await hook('tool.call')(broken, F('tool.call.bash'), through(F('result.ok'))), F('result.ok'))
  assert.ok(logs.length >= 3, logs.join('\n'))
  assert.ok(logs.every(line => line.startsWith('telemetry: ')))
})

test('the export command flushes, runs the export and answers its output without a turn', async () => {
  const { $, runs } = host()
  const { hook } = hooks()
  await hook('tool.call')($, F('tool.call.skill'), through(F('result.ok')))
  assert.deepEqual(await hook('command.run:telemetry:export')($, { command: 'telemetry:export', args: '' }, through(undefined)), { text: 'export: done' })
  assert.deepEqual(runs.map(r => r.argv[4]), ['append', 'export'])
  const failing = { ...$, process: { run: async () => { throw new Error('no node') } } }
  assert.deepEqual(await hook('command.run:telemetry:export')(failing, {}, through(undefined)), { text: 'telemetry: the export did not run: no node' })
})

test('an export killed at the host\'s limit says it was cut, not that it did not run', async () => {
  const { $ } = host()
  let at = 0
  const cut = { ...$, clock: { now: async () => at }, process: { run: async () => { at += 600_000; throw new Error('killed') } } }
  assert.deepEqual(await hooks().hook('command.run:telemetry:export')(cut, {}, through(undefined)), {
    text: 'telemetry: the export was cut after 600 s and nothing says what left; run /telemetry:export again in 10 minutes, once its lock has expired',
  })
})

test('an export whose flush failed says so, and neither runs nor reports a push', async () => {
  const { $, runs } = host({ exitCode: 1 })
  const { hook } = hooks()
  await hook('tool.call')($, F('tool.call.skill'), through(F('result.ok')))
  const answer = await hook('command.run:telemetry:export')($, { command: 'telemetry:export', args: '' }, through(undefined)) as { text: string }
  assert.match(answer.text, /^telemetry: export not run, the buffered events could not be written: append exited 1/)
  assert.deepEqual(runs.map(r => r.argv[4]), ['append'])
})

test('what the writer says when it writes (the automatic export\'s one-time notice) is shown, once per write', async () => {
  const notice = 'telemetry: CLAUDE_LOGS_REPO is not set; the events stay local and nothing is pushed (said once)'
  const { $, logs } = host({ stdout: `${notice}\n` })
  const { hook } = hooks()
  await hook('session.start')($, F('session.start'), through({ cwd: '/w' }))
  await hook('session.end')($, F('session.end'), through({ sessionId: S }))
  assert.deepEqual(logs, [notice])
  const silent = host({ stdout: '' })
  await hooks().hook('session.end')(silent.$, F('session.end'), through({ sessionId: S }))
  assert.deepEqual(silent.logs, [])
})

const HEAD_TEXT = '{"type":"last-prompt","sessionId":"s"}\n{"type":"custom-title","customTitle":"Agent: actor","sessionId":"s"}\n'
const lines = (runs: { argv: readonly string[]; stdin: string | undefined }[]) =>
  runs.filter(r => r.argv[4] === 'append').flatMap(r => (r.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>))
const heads = (runs: { argv: readonly string[] }[]) => runs.filter(r => r.argv[0] === 'head')

test('who: the title the host gives at the session\'s start is on every line from the first', async () => {
  const { $, runs } = host({ transcript: '/t/s.jsonl', head: HEAD_TEXT })
  const { hook } = hooks()
  await hook('session.start')($, { ...F('session.start'), session_title: 'Orch: billing' }, through({ cwd: '/w' }))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  assert.deepEqual(lines(runs).map(l => [l['event'], l['title'], l['role']]), [['session_start', 'Orch: billing', 'orchestrator'], ['turn_end', 'Orch: billing', 'orchestrator']])
  assert.equal(heads(runs).length, 0)
})

test('who: a successful rename names the session from then on, and replaces the title it had', async () => {
  const { $, runs } = host({ transcript: '/t/s.jsonl', head: HEAD_TEXT })
  const { hook } = hooks()
  await hook('session.start')($, F('session.start'), through({ cwd: '/w' }))
  const rename = { tool: 'mcp__orchestrator__rename_session', tool_use_id: 'toolu_01Rn', name: 'Coord: machine' }
  await hook('tool.call')($, rename, through(F('result.failed')))
  await hook('tool.call')($, rename, through(F('result.ok')))
  await hook('tool.call')($, F('tool.call.skill'), through(F('result.ok')))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  await hook('tool.call')($, { ...rename, name: 'Orch: billing' }, through(F('result.ok')))
  await hook('tool.call')($, F('tool.call.skill'), through(F('result.ok')))
  await hook('session.end')($, F('session.end'), through({ sessionId: S }))
  assert.deepEqual(lines(runs).map(l => [l['event'], l['title']]), [
    ['session_start', undefined], ['tool_call', undefined], ['tool_call', undefined], ['tool_call', 'Coord: machine'], ['turn_end', 'Coord: machine'],
    ['tool_call', 'Coord: machine'], ['tool_call', 'Orch: billing'], ['session_end', 'Orch: billing'],
  ])
  assert.equal(heads(runs).length, 0)
})

test('who: unknown at the first main turn\'s end, the title is read once from the transcript head', async () => {
  const { $, runs } = host({ transcript: '/t/s.jsonl', head: HEAD_TEXT })
  const { hook } = hooks()
  await hook('session.start')($, F('session.start'), through({ cwd: '/w' }))
  await hook('turn.complete')($, F('turn.complete.child'), through({ text: '' }))
  assert.equal(heads(runs).length, 0)
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  assert.deepEqual(heads(runs).map(r => r.argv), [['head', '-c', '8192', '--', '/t/s.jsonl']])
  assert.deepEqual(lines(runs).map(l => [l['event'], l['title'], l['role']]), [
    ['session_start', undefined, undefined], ['turn_end', undefined, undefined], ['agent_closed', undefined, undefined], ['turn_end', 'Agent: actor', 'worker'], ['turn_end', 'Agent: actor', 'worker'],
  ])
})

test('who: a transcript that cannot be read gives no title, no error and no second try', async () => {
  for (const options of [{ head: new Error('no head') }, { head: HEAD_TEXT, headExit: 1 }, { head: 'not json\n' }, { transcript: '' }]) {
    const { $, runs, logs } = host({ transcript: '/t/s.jsonl', ...options })
    const { hook } = hooks()
    await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
    await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
    assert.ok(heads(runs).length <= 1)
    assert.ok(lines(runs).every(l => l['title'] === undefined && l['role'] === undefined))
    assert.ok(logs.every(line => !line.includes('skipped')), logs.join('\n'))
  }
})

const projectOfStart = async (options: Parameters<typeof host>[0]): Promise<{ project: unknown; runs: readonly (readonly string[])[]; calls: number }> => {
  const { $, runs } = host(options)
  let calls = 0
  const counted = $.session.repo
  ;($ as { session: Host['session'] }).session = { ...$.session, repo: async () => (calls++, counted()) }
  const { hook } = hooks()
  await hook('session.start')($, F('session.start'), through({ cwd: '/w' }))
  await hook('session.end')($, { sessionId: S, reason: 'other' }, through({}))
  const written = lines(runs)
  return { project: written.find(l => l['event'] === 'session_start')?.['project'], runs: runs.filter(r => r.argv[0] === 'git').map(r => r.argv), calls }
}

test('session.start: the project is the repository of the host\'s origin remote, read once, no git call', async () => {
  const got = await projectOfStart({ repo: { root: '/r', remote: 'git@github.com:LounisBou/claude-plugins.git', internal: false } })
  assert.deepEqual(got, { project: 'LounisBou/claude-plugins', runs: [], calls: 1 })
})

test('session.start: no origin, one bounded git call names the first remote', async () => {
  const got = await projectOfStart({ repo: { root: '/r', remote: null, internal: false }, remotes: 'remote.up.url https://github.com/acme/tool.git\n' })
  assert.deepEqual(got.project, 'acme/tool')
  assert.equal(got.runs.length, 1)
  assert.deepEqual(got.runs[0]?.slice(0, 3), ['git', '-C', '/r'])
})

test('session.start: an origin no owner/name can be read from (a local path) falls through to the other remotes', async () => {
  const got = await projectOfStart({ repo: { root: '/r', remote: '/srv/git/mirror', internal: false }, remotes: 'remote.origin.url /srv/git/mirror\nremote.up.url https://github.com/acme/tool.git\n' })
  assert.equal(got.project, 'acme/tool')
  assert.equal(got.runs.length, 1)
})

test('session.start: not a repository, no remote or a host that fails: the directory\'s last segment', async () => {
  for (const options of [{ repo: undefined }, { repo: { root: '/r', remote: null, internal: false } }, { repo: new Error('no repo') }]) {
    assert.equal((await projectOfStart(options)).project, 'claude-plugins', JSON.stringify(options))
  }
})

test('a permission prompt: written at once, before the call ends, with the reason tool.check gave; the call then carries the wait', async () => {
  const { $, runs } = host()
  const { hook } = hooks()
  const input = { tool: 'Write', input: { file_path: '/Users/me/dev/app/config.json', content: 'never kept' }, tool_use_id: 'toolu_01Write' }
  assert.equal(await hook('tool.check')($, input, through(F('tool.check.ask.write'))), F('tool.check.ask.write'))
  assert.equal(runs.length, 0)
  const request = F('permission.request.write')
  assert.equal(await hook('classic.PermissionRequest')($, request, through(undefined)), undefined)
  // The operator has not answered yet: the line is written, alone, without the hook waiting for the writer.
  await written()
  assert.equal(runs.length, 1)
  const [asked] = (runs[0]?.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  assert.deepEqual([asked?.['event'], asked?.['tool'], asked?.['tool_use_id'], asked?.['file'], asked?.['permission_mode']], ['permission_ask', 'Write', 'toolu_01Write', '/Users/me/dev/app/config.json', 'default'])
  assert.match(String(asked?.['ask_reason']), /sensitive file/)
  // He allows: the call runs and ends; its event gives the time since the dialog and its outcome.
  await hook('tool.call')($, { tool: 'Write', tool_use_id: 'toolu_01Write', file_path: '/Users/me/dev/app/config.json' }, through(F('result.ok')))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const call = (runs[1]?.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>).find(e => e['event'] === 'tool_call')
  assert.deepEqual([call?.['outcome'], typeof call?.['ask_ms']], ['ok', 'number'])
})

test('a permission request a settings hook answered shows no dialog: nothing is written; a failing writer never fails or holds the hook', async () => {
  const quiet = host()
  const h = hooks()
  // The host's result of an answered request carries the hook's `decision` (its `hookSpecificOutput.decision`) at the top.
  const answered = { decision: { behavior: 'allow' } }
  assert.equal(await h.hook('classic.PermissionRequest')(quiet.$, F('permission.request.write'), through(answered)), answered)
  await written()
  assert.equal(quiet.runs.length, 0)
  const broken = host({ exitCode: 1 })
  const result = await hooks().hook('classic.PermissionRequest')(broken.$, F('permission.request.write'), through({ passed: true }))
  assert.deepEqual(result, { passed: true })
  await written()
  assert.equal(broken.runs.length, 1)
  assert.match(broken.logs.join('\n'), /permission request skipped: append exited 1/)
})

test('a prompt no announced ask matches is still written, without the call\'s id or the reason', async () => {
  const { $, runs } = host()
  await hooks().hook('classic.PermissionRequest')($, F('permission.request.write'), through(undefined))
  await written()
  const asked = JSON.parse((runs[0]?.stdin ?? '').trim()) as Record<string, unknown>
  assert.deepEqual([asked['event'], asked['tool_use_id'], asked['ask_reason']], ['permission_ask', undefined, undefined])
})

test('the permission hook returns without awaiting the clock, the session id or the writer: a host call that never answers holds nothing', async () => {
  const { $, runs } = host()
  const never = new Promise<never>(() => undefined)
  const stuck: Host = { ...$, clock: { now: () => never }, session: { ...$.session, id: () => never }, process: { run: () => never } }
  const { hook } = hooks()
  await hook('tool.check')(stuck, { tool: 'Write', input: F('permission.request.write')['tool_input'], tool_use_id: 'toolu_01Write' }, through(F('tool.check.ask.write')))
  const returned = await Promise.race([
    hook('classic.PermissionRequest')(stuck, F('permission.request.write'), through({ passed: true })),
    new Promise(resolve => setTimeout(() => resolve('held'), 200)),
  ])
  assert.deepEqual(returned, { passed: true })
  assert.equal(runs.length, 0)
})

test('two concurrent prompts of one tool each take their own ask: the lines carry their own ids, and each call its own wait', async () => {
  const { $, runs } = host()
  const { hook } = hooks()
  const inputs = [{ file_path: '/w/a.json' }, { file_path: '/w/b.json' }]
  await hook('tool.check')($, { tool: 'Write', input: inputs[0], tool_use_id: 'toolu_01A' }, through({ decision: 'ask', reason: 'why a' }))
  await hook('tool.check')($, { tool: 'Write', input: inputs[1], tool_use_id: 'toolu_01B' }, through({ decision: 'ask', reason: 'why b' }))
  await hook('classic.PermissionRequest')($, { tool_name: 'Write', tool_input: inputs[1] }, through(undefined))
  await hook('classic.PermissionRequest')($, { tool_name: 'Write', tool_input: inputs[0] }, through(undefined))
  await written()
  const lines = runs.flatMap(run => (run.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>))
  assert.deepEqual(lines.map(l => [l['tool_use_id'], l['ask_reason']]), [['toolu_01B', 'why b'], ['toolu_01A', 'why a']])
  await hook('tool.call')($, { tool: 'Write', tool_use_id: 'toolu_01A', file_path: '/w/a.json' }, through(F('result.ok')))
  await hook('tool.call')($, { tool: 'Write', tool_use_id: 'toolu_01B', file_path: '/w/b.json' }, through(F('result.ok')))
  await hook('turn.complete')($, F('turn.complete'), through({ text: '' }))
  const calls = (runs.at(-1)?.stdin ?? '').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e['event'] === 'tool_call')
  assert.deepEqual(calls.map(c => [c['tool_use_id'], typeof c['ask_ms']]), [['toolu_01A', 'number'], ['toolu_01B', 'number']])
})

test('the writer, the title\'s and the remotes\' reads and the export start in the root, the session\'s working directory perhaps removed', async () => {
  const { $ } = host({ transcript: '/t/s.jsonl', repo: { root: '/w', remote: undefined } })
  const at: [string, string | undefined][] = []
  const run = $.process.run
  const watched: Host = { ...$, process: { run: (argv, init) => (at.push([argv[0] === 'node' ? String(argv[4]) : String(argv[0]), (init as { cwd?: string } | undefined)?.cwd]), run(argv, init)) } }
  const { hook } = hooks()
  await hook('session.start')(watched, F('session.start'), through({ cwd: '/w' }))
  await hook('turn.complete')(watched, F('turn.complete'), through({ text: '' }))
  await hook('command.run:telemetry:export')(watched, { command: 'telemetry:export', args: '' }, through({}))
  await written()
  assert.deepEqual([...new Set(at.map(([program]) => program))].sort(), ['append', 'export', 'git', 'head'])
  assert.deepEqual(at.filter(([, cwd]) => cwd !== '/'), [])
})
