// hooks/tests/auditor-wake.test.ts
// The module's wake of a watching auditor over a faked $: the orchestrator it audits read in this
// machine's files (the round's questions, the store's rows and the host's records, the dispatch
// record), one wake for what is due, nothing once the operator stopped the watch.
import { expect, test } from 'claude-code/testing'
import { WATCH_RETRY_MS, WATCH_TICK_MS, register as registerAuditorWake, watchTick } from '../auditor-wake.ts'
import { DEFECT_MS, IDLE_MS, QUESTION_MS, REMIND_MS } from '../auditor-causes.ts'
import { deleteSession } from '../supervision.ts'
import { OPQ_NUDGE_AFTER_MS, forgetOpQuestions, noteTyped, nudgeOverdue } from '../op-question.ts'
import { OPQ_VERSION, monthFile } from '../op-question-format.ts'
import { DECLARATIONS } from '../wait.ts'
import { blockOf, logLineOf, lockRun } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/watch-home'
const DATA = `${HOME}/.claude/claude-orchestrator`
const SESSIONS = `${HOME}/.claude/sessions`
const RECORD = '/briefs/billing/dispatch-record.jsonl'
const WATCH = `${DATA}/auditors/ttys001.watch.json`
const TOLD = `${DATA}/store/watched/s-me`
const NOW = Date.parse('2026-12-01T10:00:00Z')
const LONG_AGO = NOW - 3 * REMIND_MS

const question = (at: number) => JSON.stringify({
  v: 2, id: 'q-orch-1', sender: { session: 's-orch', name: 'Orch: billing', role: 'orchestrator', machine: 'box' },
  subject: 'a third round', context: 'c', ask: 'Which?', choices: [], recommended: null, why: null,
  blocks: 'the merge', status: 'open', at: new Date(at).toISOString(), answer: null, seq: 1,
})
const hostRecord = (sessionId: string, name: string, status: string, since: number) =>
  JSON.stringify({ sessionId, name, status, statusUpdatedAt: since })
const storeRow = (role: string, name: string, extra: Record<string, unknown>) =>
  JSON.stringify({ role, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString(), ...extra })
const ROW = { id: 3, state: 'open', label: 'LOSTWAKE: a wake is lost', blocker: 'none' }

type Options = {
  me?: string; mine?: 'idle' | 'busy'; watch?: Record<string, unknown> | null
  orchestrator?: 'idle' | 'busy'; agent?: 'idle' | 'busy' | null; since?: number
  rows?: object[]; wait?: Record<string, unknown>; asked?: number; launcher?: 'unread'; drop?: boolean
}

function world(options: Options = {}) {
  const me = options.me ?? 'Audit: billing'
  const since = options.since ?? NOW
  const agent = options.agent === undefined ? 'busy' : options.agent
  const files = new Map<string, string>([
    [`${SESSIONS}/501.json`, hostRecord('s-me', me, options.mine ?? 'idle', NOW)],
    [`${DATA}/store/sessions/s-me`, storeRow('auditor', me, { pid: '501', tty: 'ttys001' })],
    [`${DATA}/store/sessions/s-orch`, storeRow('orchestrator', 'Orch: billing', { pid: '601', tty: 'ttys002', chain_owner: 'w1' })],
    [`${SESSIONS}/601.json`, hostRecord('s-orch', 'Orch: billing', options.orchestrator ?? 'idle', since)],
    [`${DATA}/chains/ttys002.jsonl`, agent === null ? '' : `${JSON.stringify({ tab_id: 't', tty: '/dev/ttys003', owner: 'w1' })}\n`],
    [`${SESSIONS}/701.json`, hostRecord('s-agent', 'Agent: one', agent ?? 'idle', since)],
    [`${DATA}/records/s-orch`, `${RECORD}\n`],
    [`${RECORD}.owner`, 'Orch: billing\n'],
    [RECORD, (options.rows ?? []).map(row => `${JSON.stringify(row)}\n`).join('')],
  ])
  if (options.wait !== undefined) files.set(`${DATA}/store/waits/s-orch`, JSON.stringify(options.wait))
  if (options.watch !== null) files.set(WATCH, JSON.stringify(options.watch ?? { tty: '/dev/ttys001', audited: 'Orch: billing' }))
  if (options.asked !== undefined) files.set(`${DATA}/round/q-orch-1.json`, question(options.asked))
  const prompts: string[] = []
  const runs: string[][] = []
  const logs: string[] = []
  const dropped = { next: options.drop === true }
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : key === 'ORCHESTRATOR_HOST_CLI' ? 'hostcli' : undefined) },
    session: { id: async () => 's-me' },
    clock: { sleep: async () => undefined, after: () => ({ cancel: () => undefined }) },
    prompt: { submit: async ({ text }: { text: string }) => { prompts.push(text); return dropped.next ? { drop: 'busy' } : undefined } },
    fs: {
      // Past the module's own limit a whole read is refused, as the real $.fs.read refuses it.
      read: async (p: string) => {
        if (!files.has(p)) throw new Error('ENOENT')
        if (files.get(p)!.length > 4_194_304) throw new Error(`${p}: the file is over the 4194304-byte limit`)
        return files.get(p)!
      },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: new TextEncoder().encode(files.get(p)!).length, mtimeMs: NOW } },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const log = logLineOf(argv)
        if (log !== null) { logs.push(log); return { exitCode: 0, stdout: '', stderr: '' } }
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        const block = blockOf(argv, p => files.get(p) ?? '')
        if (block !== null) return { exitCode: 0, stdout: block, stderr: '' }
        runs.push([...argv])
        const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' })
        // The walk of the session's own name: its tty, then the host process on it.
        if (argv[0] === 'hostname') return ok('box\n')
        if (argv[0] === 'sh' && String(argv[2]).startsWith('ps -o ppid=')) return ok('1 ttys001\n')
        if (argv[0] === 'sh' && String(argv[2]).startsWith('command -v')) return { exitCode: 1, stdout: '', stderr: '' }
        if (argv[0] === 'ps' && argv[2] === 'ttys001') return ok('  501 hostcli\n')
        if (argv[0] === 'ps' && argv[2] === 'ttys003') return ok('701\n')
        if (argv[0] === 'bash' && argv[2] === 'list') {
          if (options.launcher === 'unread') return { exitCode: 1, stdout: '', stderr: 'no terminal' }
          return ok(agent === null ? '' : 'w1/t1 | /dev/ttys003 | ✳ Agent: one | Agent: one\n')
        }
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!) }
        if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return ok('')
      },
    },
  })
  return { dollar, files, prompts, runs, logs, dropped }
}

// --- one spec per cause ----------------------------------------------------------------------

test('a question of the audited orchestrator open for the bound wakes the auditor once, then again an hour later', async () => {
  const { dollar, prompts } = world({ asked: NOW - QUESTION_MS })
  expect(await watchTick(dollar, NOW)).toBe(WATCH_TICK_MS)
  expect(prompts).toHaveLength(1)
  for (const part of ['[module]', 'Orch: billing', 'q-orch-1', 'a third round']) expect(prompts[0]).toContain(part)
  await watchTick(dollar, NOW + WATCH_TICK_MS)
  expect(prompts).toHaveLength(1)
  await watchTick(dollar, NOW + REMIND_MS)
  expect(prompts).toHaveLength(2)
})

test('a question the orchestrator waits on the operator for is told once, not again an hour later, and a new question is still told', async () => {
  const wait = { name: 'Orch: billing', pid: '601', waiting: 'operator', blocks: 'the merge' }
  const { dollar, files, prompts } = world({ asked: NOW - QUESTION_MS, wait })
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  await watchTick(dollar, NOW + REMIND_MS)
  expect(prompts).toHaveLength(1)
  files.set(`${DATA}/round/q-orch-2.json`, question(NOW - QUESTION_MS).replace('q-orch-1', 'q-orch-2'))
  await watchTick(dollar, NOW + REMIND_MS + WATCH_TICK_MS)
  expect(prompts).toHaveLength(2)
  expect(prompts[1]).toContain('q-orch-2')
})

test('the orchestrator and its agents all idle for the bound with an open row wakes the auditor', async () => {
  const { dollar, prompts } = world({ agent: 'idle', since: NOW - IDLE_MS, rows: [{ id: 4, state: 'open', label: 'x', agent: 'Agent: one' }] })
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  for (const part of ['all idle for 20 min', 'row 4']) expect(prompts[0]).toContain(part)
})

test('a fix closed as merged and proved on one machine alone wakes the auditor once, naming the others', async () => {
  const row = { id: 5, class: 'defect', state: 'closed', closed: new Date(NOW).toISOString(), verdict: 'app#9 merged. proof iznoserver 2026-12-01: seen' }
  const { dollar, files, prompts } = world({ rows: [row] })
  files.set(`${DATA}/remote-machines.json`, JSON.stringify({ version: 1, machines: { iznoserver: 'izno', 'mini-tech2': 'user@host' } }))
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  for (const part of ['row 5', 'app#9', 'for box, mini-tech2']) expect(prompts[0]).toContain(part)
  await watchTick(dollar, NOW + 2 * REMIND_MS)
  expect(prompts).toHaveLength(1)
})

test('no rest is said while the orchestrator waits on the operator, or its open row waits on a date still to come', async () => {
  const row = { id: 4, state: 'open', label: 'x', agent: 'Agent: one' }
  const held = [
    { rows: [row], wait: { name: 'Orch: billing', pid: '601', waiting: 'operator', blocks: 'the merge' } },
    { rows: [{ ...row, blocker: `until ${new Date(NOW + 3600_000).toISOString().replace('.000Z', 'Z')}` }] },
  ]
  for (const one of held) {
    const { dollar, prompts } = world({ agent: 'idle', since: LONG_AGO, ...one })
    await watchTick(dollar, NOW)
    expect(prompts).toEqual([])
  }
})

test('the rest is still told when the wait file is no operator wait (cleared, done) or the row\'s date has passed', async () => {
  const row = { id: 4, state: 'open', label: 'x', agent: 'Agent: one' }
  const wait = { name: 'Orch: billing', pid: '601' }
  const open = [
    { rows: [row], wait: { ...wait, waiting: null, last_waiting: 'operator', blocks: 'the merge' } },
    { rows: [row], wait: { ...wait, waiting: 'done' } },
    { rows: [{ ...row, blocker: `until ${new Date(NOW - 3600_000).toISOString().replace('.000Z', 'Z')}` }] },
  ]
  for (const one of open) {
    const { dollar, prompts } = world({ agent: 'idle', since: LONG_AGO, ...one })
    await watchTick(dollar, NOW)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('row 4')
  }
})

test('a rest told once is not told again while the open work is the same, though a turn moved its start', async () => {
  const rows = [{ id: 4, state: 'open', label: 'x', agent: 'Agent: one' }]
  const first = world({ agent: 'idle', since: NOW - IDLE_MS, rows })
  await watchTick(first.dollar, NOW)
  expect(first.prompts).toHaveLength(1)
  first.files.set(`${SESSIONS}/601.json`, hostRecord('s-orch', 'Orch: billing', 'idle', NOW + 1000))
  first.files.set(`${SESSIONS}/701.json`, hostRecord('s-agent', 'Agent: one', 'idle', NOW + 1000))
  await watchTick(first.dollar, NOW + 1000 + IDLE_MS)
  expect(first.prompts).toHaveLength(1)
})

test('no rest is said while an agent or the orchestrator is busy', async () => {
  for (const busy of [{ agent: 'busy' as const }, { agent: 'idle' as const, orchestrator: 'busy' as const }]) {
    const { dollar, prompts } = world({ ...busy, since: LONG_AGO, rows: [{ id: 4, state: 'open', label: 'x', agent: 'Agent: one' }] })
    await watchTick(dollar, NOW)
    expect(prompts).toEqual([])
  }
})

test('a defect with no agent nor date wakes the auditor once it stands the bound after its first reading', async () => {
  const { dollar, prompts } = world({ agent: null, orchestrator: 'busy', rows: [{ ...ROW, class: 'defect' }] })
  await watchTick(dollar, NOW)
  expect(prompts).toEqual([])
  await watchTick(dollar, NOW + DEFECT_MS)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('defect LOSTWAKE (row 3)')
})

test('what is due together is told in one wake', async () => {
  const { dollar, prompts } = world({ asked: NOW - QUESTION_MS, agent: 'idle', since: LONG_AGO, rows: [{ id: 4, state: 'open', label: 'x', agent: 'Agent: gone' }] })
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  for (const part of ['q-orch-1', 'all idle', 'row 4']) expect(prompts[0]).toContain(part)
})

// --- the sessions each wake gives -------------------------------------------------------------

test('each wake ends with every session of the orchestration: its state, since when, and the wait it declared', async () => {
  const { dollar, files, prompts } = world({ asked: LONG_AGO, orchestrator: 'busy', agent: 'idle', since: NOW - 190 * 60_000 })
  files.set(`${DATA}/store/waits/s-agent`, JSON.stringify({ name: 'Agent: one', pid: '701', waiting: 'question', blocks: 'which\nbranch?', waiting_since: new Date(NOW - 12 * 60_000).toISOString() }))
  await watchTick(dollar, NOW)
  expect(prompts[0]!.endsWith([
    'Its sessions on this machine now:',
    '- Orch: billing: busy for 3 h 10.',
    '- Agent: one: idle for 3 h 10, wait declared question for 12 min: which branch?',
  ].join('\n'))).toBe(true)
  files.delete(`${DATA}/store/waits/s-agent`)
  await watchTick(dollar, NOW + REMIND_MS)
  expect(prompts[1]).toContain('- Agent: one: idle for 4 h 10, no wait declared.')
})

test('a session read that fails gives the sessions as not read, never part of them', async () => {
  const { dollar, files, prompts } = world({ asked: LONG_AGO })
  files.set(`${DATA}/store/waits/s-agent`, 'not json')
  await watchTick(dollar, NOW)
  expect(prompts[0]!.endsWith('Its sessions: not read.')).toBe(true)
  expect(prompts[0]).not.toContain('- Orch: billing:')
})

// --- a launched session at rest ---------------------------------------------------------------

// The rows and ttys restingSessions reads: the orchestrator's agent a worker on its chain.
function launched(files: Map<string, string>, agentStatus: string, since: number) {
  files.set(`${DATA}/store/sessions/s-orch`, storeRow('orchestrator', 'Orch: billing', { pid: '601', tty: '/dev/ttys002', chain_owner: 'w1' }))
  files.set(`${DATA}/store/sessions/s-agent`, storeRow('worker', 'Work: one', { pid: '701', tty: '/dev/ttys003' }))
  files.set(`${SESSIONS}/701.json`, hostRecord('s-agent', 'Work: one', agentStatus, since))
}

test('a launched session of the audited orchestration at rest past the bound wakes the auditor once for that rest', async () => {
  const { dollar, files, prompts } = world({ orchestrator: 'busy' })
  launched(files, 'idle', NOW - IDLE_MS)
  // Another orchestration's own session at rest is not this auditor's.
  files.set(`${DATA}/store/sessions/s-pay`, storeRow('orchestrator', 'Orch: payments', { pid: '801', tty: '/dev/ttys004' }))
  files.set(`${DATA}/store/sessions/s-theirs`, storeRow('worker', 'Work: theirs', { pid: '901', tty: '/dev/ttys005' }))
  files.set(`${SESSIONS}/901.json`, hostRecord('s-theirs', 'Work: theirs', 'idle', LONG_AGO))
  files.set(`${DATA}/chains/ttys004.jsonl`, `${JSON.stringify({ tab_id: 't', tty: '/dev/ttys005', owner: 'w2' })}\n`)
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('- Work: one has not been working for 20 min (no status line).')
  expect(prompts[0]).toContain('- Work: one (at rest past the bound): idle for 20 min, no wait declared.')
  expect(prompts[0]).not.toContain('Work: theirs')
  await watchTick(dollar, NOW + 2 * REMIND_MS)
  expect(prompts).toHaveLength(1)
  files.set(`${SESSIONS}/701.json`, hostRecord('s-agent', 'Work: one', 'idle', NOW + 2 * REMIND_MS))
  await watchTick(dollar, NOW + 2 * REMIND_MS + IDLE_MS)
  expect(prompts).toHaveLength(2)
})

test('a session in no turn, a background shell kept, is told at rest and listed with the wait it declared', async () => {
  const { dollar, files, prompts } = world({ orchestrator: 'busy' })
  launched(files, 'shell', NOW - IDLE_MS)
  files.set(`${DATA}/store/waits/s-agent`, JSON.stringify({ name: 'Work: one', pid: '701', waiting: 'waiting', blocks: 'the merge' }))
  await watchTick(dollar, NOW)
  expect(prompts[0]).toContain('- Work: one has not been working for 20 min (waiting).')
  expect(prompts[0]).toContain('- Work: one (at rest past the bound): in no turn for 20 min, wait declared waiting: the merge')
})

// --- when nothing is told ---------------------------------------------------------------------

test('an auditor in service with no watch record watches the live orchestrator its name says, written as its record once', async () => {
  for (const me of ['Audit: billing', 'Audit: billing 3', 'Audit: billing 3 [a1b2c3]']) {
    const { dollar, prompts, files, logs } = world({ asked: LONG_AGO, watch: null, me })
    expect(await watchTick(dollar, NOW)).toBe(WATCH_TICK_MS)
    expect(JSON.parse(files.get(WATCH)!)).toEqual({ tty: '/dev/ttys001', audited: 'Orch: billing', auditor: me })
    expect(prompts.length).toBe(1)
    expect(logs.some(line => line.includes(': Orch: billing written as the one ' + me + ' watches'))).toBe(true)
  }
})

test('a stopped watch, an empty record, an auditor whose name says no live orchestrator, and a session that is no auditor are told nothing', async () => {
  for (const options of [
    { watch: { tty: '/dev/ttys001', audited: 'Orch: billing', stopped: '2026-12-01T09:00:00Z' } },
    { watch: { tty: '/dev/ttys001' } },
    { watch: null, me: 'Audit: payments' },
    { me: 'Orch: billing' },
  ]) {
    const { dollar, prompts, files } = world({ asked: LONG_AGO, ...options })
    expect(await watchTick(dollar, NOW)).toBe(WATCH_TICK_MS)
    expect(prompts).toEqual([])
    expect(files.has(TOLD)).toBe(false)
  }
})

test('an auditor in a turn of its own is read again a minute later, nothing told', async () => {
  const { dollar, prompts } = world({ mine: 'busy', asked: LONG_AGO })
  expect(await watchTick(dollar, NOW)).toBe(WATCH_RETRY_MS)
  expect(prompts).toEqual([])
})

test('a wake the host drops marks nothing: it is told at the next reading', async () => {
  const { dollar, prompts, dropped } = world({ asked: LONG_AGO, drop: true })
  await expect(watchTick(dollar, NOW)).rejects.toThrow('dropped')
  dropped.next = false
  await watchTick(dollar, NOW + WATCH_RETRY_MS)
  expect(prompts).toHaveLength(2)
})

test('an unread listing names no defect and keeps the first reading of each', async () => {
  const kept = { told: {}, seen: { 'defect:3:LOSTWAKE': NOW - DEFECT_MS } }
  const { dollar, files, prompts, logs } = world({ agent: null, orchestrator: 'busy', launcher: 'unread', rows: [{ ...ROW, class: 'defect' }] })
  files.set(TOLD, JSON.stringify(kept))
  await watchTick(dollar, NOW)
  expect(prompts).toEqual([])
  expect(JSON.parse(files.get(TOLD)!).seen).toEqual(kept.seen)
  expect(logs.some(line => line.includes('listing unread'))).toBe(true)
})

test('with no live orchestrator of the audited name, its questions are still told and the log says the rest is unread', async () => {
  const { dollar, files, prompts, logs } = world({ asked: LONG_AGO, agent: null, since: LONG_AGO, rows: [{ id: 4, state: 'open', label: 'x', agent: 'Agent: one' }] })
  files.delete(`${SESSIONS}/601.json`)
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).not.toContain('all idle')
  expect(logs.some(line => line.includes('no live session'))).toBe(true)
})

// --- the timer and what it keeps --------------------------------------------------------------

test('the watch is armed once at an auditor\'s turn end, reads again after each reading; no other session arms it', async () => {
  const turnEnd = hooksOn(capture<World>(registerAuditorWake), 'turn.complete').at(-1)!.handler
  const { dollar } = world()
  const armed: { ms: number; run: () => unknown }[] = []
  dollar.clock.after = (ms: number, run: () => unknown) => { armed.push({ ms, run }); return { cancel: () => undefined } }
  await turnEnd(dollar, {}, async () => undefined)
  await turnEnd(dollar, {}, async () => undefined)
  expect(armed.map(one => one.ms)).toEqual([WATCH_TICK_MS])
  await armed[0]!.run()
  expect(armed.map(one => one.ms)).toEqual([WATCH_TICK_MS, WATCH_TICK_MS])
  const other = world({ me: 'Orch: billing' }).dollar
  const none: number[] = []
  other.clock.after = (ms: number) => { none.push(ms); return { cancel: () => undefined } }
  await hooksOn(capture<World>(registerAuditorWake), 'turn.complete').at(-1)!.handler(other, {}, async () => undefined)
  expect(none).toEqual([])
})

test('what was told goes with the session\'s row', async () => {
  const { dollar, runs } = world()
  await deleteSession(dollar, 's-me')
  expect(runs.some(argv => argv[0] === 'rm' && argv.includes(TOLD))).toBe(true)
})

test('a reading with nothing due is one log line, written again only once the findings change', async () => {
  const { dollar, files, logs } = world({ asked: NOW - QUESTION_MS })
  for (const beat of [0, 1, 2]) await watchTick(dollar, NOW + beat * WATCH_TICK_MS)
  files.delete(`${DATA}/round/q-orch-1.json`)
  for (const beat of [3, 4]) await watchTick(dollar, NOW + beat * WATCH_TICK_MS)
  expect(logs.filter(line => line.includes('none due')).map(line => line.split(' | ').pop())).toEqual([
    `1 findings, none due: question:q-orch-1 told at ${new Date(NOW).toISOString()}`, '0 findings, none due',
  ])
})

// The spend's morning reading: one api_call event per call, `big` of them reading 400 000 of context.
const calls = (day: string, count: number, big: number, tag: string) => `${Array.from({ length: count }, (_, i) => JSON.stringify({
  v: 1, ts: `${day}T12:00:00.000Z`, event: 'api_call', session: 's-x', message: `msg-${tag}-${i}`, model: 'model-x',
  usage: { input_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: i < big ? 400_000 : 10_000, output_tokens: 100 },
})).join('\n')}\n`
const EVENTS = `${HOME}/.claude/telemetry/events`
const level = (files: Map<string, string>) => {
  for (let d = 23; d <= 29; d++) files.set(`${EVENTS}/2026-11-${d}.jsonl`, calls(`2026-11-${d}`, 20, 2, String(d)))
}

test('the spend of the day before well above the 7 days\' level wakes the auditor once, and is read once a day', async () => {
  const { dollar, files, prompts } = world()
  level(files)
  files.set(`${EVENTS}/2026-11-30.jsonl`, calls('2026-11-30', 120, 100, 'day'))
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  for (const part of ['spend drift on box', '2026-11-30', 'cost per call', 'calls over 300k of context 83.3 % against 10.0 %']) expect(prompts[0]).toContain(part)
  await watchTick(dollar, NOW + REMIND_MS)
  expect(prompts).toHaveLength(1)
})

// Megabytes through the fake's dd: seconds alone, past the kit's 5 s on a loaded machine.
test('the spend of a day file past what one read may take is read all the same', { timeoutMs: 30_000 }, async () => {
  const { dollar, files, prompts } = world()
  level(files)
  // 120 calls, 100 of them big, after 5 MB of other events: the calls straddle the dd windows.
  const filler = `${JSON.stringify({ v: 1, ts: '2026-11-30T11:00:00.000Z', event: 'tool_call', detail: 'é'.repeat(900) })}\n`.repeat(5_000)
  files.set(`${EVENTS}/2026-11-30.jsonl`, filler + calls('2026-11-30', 120, 100, 'day'))
  expect(files.get(`${EVENTS}/2026-11-30.jsonl`)!.length).toBeGreaterThan(4_194_304)
  await watchTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  for (const part of ['spend drift on box', '2026-11-30', 'calls over 300k of context 83.3 % against 10.0 %']) expect(prompts[0]).toContain(part)
})

test('a day at the 7 days\' level, or too few calls to compare, tells nothing', async () => {
  const same = world()
  level(same.files)
  same.files.set(`${EVENTS}/2026-11-30.jsonl`, calls('2026-11-30', 120, 12, 'day'))
  await watchTick(same.dollar, NOW)
  expect(same.prompts).toHaveLength(0)
  const few = world()
  level(few.files)
  few.files.set(`${EVENTS}/2026-11-30.jsonl`, calls('2026-11-30', 10, 10, 'day'))
  await watchTick(few.dollar, NOW)
  expect(few.prompts).toHaveLength(0)
})

test('no auditor wake nor question reminder within 10 min of his last typed message, nor while stopped on his order', async () => {
  const at = new Date(NOW - OPQ_NUDGE_AFTER_MS).toISOString()
  const owed = JSON.stringify({ v: OPQ_VERSION, id: 'oq-1', at, words: 'where is it', excerpt: null, session: 's-me', name: 'Audit: billing', role: 'auditor',
    orchestration: 'billing', machine: 'box', opened_at: at, status: 'open', answer: null, withdrawn: null })
  const both = () => {
    const { dollar, files, prompts } = world({ asked: NOW - QUESTION_MS })
    files.set(monthFile(DATA, at), `${owed}\n`)
    const tick = async (now: number) => {
      await watchTick(dollar, now)
      await nudgeOverdue({ ...dollar, clock: { ...dollar.clock, now: async () => now } })
    }
    return { prompts, tick }
  }
  forgetOpQuestions()
  const talking = both()
  noteTyped('s-me', 'do nothing more', new Date(NOW - 1000).toISOString())
  await talking.tick(NOW)
  expect(talking.prompts).toEqual([])
  await talking.tick(NOW - 1000 + OPQ_NUDGE_AFTER_MS)
  expect(talking.prompts).toHaveLength(2)
  forgetOpQuestions()
  DECLARATIONS.declare({ kind: 'stopped', blocks: 'stop, 15:49' })
  const stopped = both()
  await stopped.tick(NOW)
  expect(stopped.prompts).toEqual([])
  DECLARATIONS.heard(true)
})
