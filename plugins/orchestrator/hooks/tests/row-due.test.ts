// hooks/tests/row-due.test.ts
// The open rows whose date has come, over a faked $: an orchestrator's records, its host record and the beat of
// resting.ts that tells them.
import { expect, test } from 'claude-code/testing'
import { register as registerResting } from '../resting.ts'
import { dueRowsTick } from '../row-due.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'

const HOME = '/tmp/row-due-home'
const DATA = `${HOME}/.claude/claude-orchestrator`
const HOST_RECORD = `${HOME}/.claude/sessions/501.json`
const RECORD = '/briefs/app/dispatch-record.jsonl'
const NOW = Date.parse('2026-12-22T09:00:00Z')

const ROW = (id: number, label: string, more: Record<string, unknown> = {}) => ({ id, state: 'open', class: 'defect', label, ...more })
const AT_EIGHT = 'until 2026-12-22T08:00:00Z'

function world(rows: object[], role = 'orchestrator') {
  const files = new Map<string, string>([
    [`${DATA}/store/sessions/s-me`, JSON.stringify({ role, name: 'Orch: app', repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString(), pid: '501', tty: '/dev/ttys001' })],
    [`${DATA}/records/s-me`, `${RECORD}\n`],
    [`${RECORD}.owner`, 'Orch: app\n'],
  ])
  const record = (next: object[]) => files.set(RECORD, `${next.map(row => JSON.stringify(row)).join('\n')}\n`)
  const host = (status: string) => files.set(HOST_RECORD, JSON.stringify({ sessionId: 's-me', name: 'Orch: app', status, statusUpdatedAt: NOW - 3600_000 }))
  record(rows)
  host('idle')
  const prompts: string[] = []
  const logs: string[] = []
  const dropped = { next: false }
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me' },
    clock: { sleep: async () => undefined, after: () => ({ cancel: () => undefined }) },
    ui: { toast: () => undefined },
    tool: { call: async () => ({}) },
    prompt: { submit: async ({ text }: { text: string }) => { prompts.push(text); return dropped.next ? { drop: 'busy' } : undefined } },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: files.get(p)!.length, mtimeMs: NOW } },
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
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!) }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, files, prompts, logs, dropped, record, host }
}

test('a row whose date falls wakes its idle orchestrator, the beat armed at the session start telling it', async () => {
  const { dollar, prompts } = world([ROW(7, 'PROOF: the cost is recorded', { blocker: 'until 2000-01-01T00:00:00Z', why: 'real use owed' })])
  const beats: (() => unknown)[] = []
  Object.assign(dollar.clock, { after: (_ms: number, beat: () => unknown) => { beats.push(beat); return { cancel: () => undefined } } })
  await hookOf(capture(registerResting), 'session.start', {}).handler(dollar, { cwd: '/w' }, async e => e)
  await beats[0]!()
  expect(prompts).toEqual([
    `[module] 1 open row reached its date in ${RECORD}:\n`
    + '- row 7 — until 2000-01-01T00:00:00Z: real use owed\n'
    + 'Put a worker on each, close it, or date it again with its reason (dispatch-record.sh blocker).',
  ])
})

test('the rows due of every record it owns go in one wake, each under its own record', async () => {
  const other = '/briefs/web/dispatch-record.jsonl'
  const { dollar, files, prompts } = world([ROW(1, 'ONE: first proof', { blocker: AT_EIGHT })])
  files.set(`${DATA}/records/s-me`, `${RECORD}\n${other}\n`)
  files.set(`${other}.owner`, 'Orch: app\n')
  files.set(other, `${JSON.stringify(ROW(9, 'NINE: the other build', { blocker: AT_EIGHT }))}\n`)
  await dueRowsTick(dollar, NOW)
  expect(prompts).toEqual([
    `[module] 1 open row reached its date in ${RECORD}:\n`
    + '- row 1 — until 2026-12-22T08:00:00Z\n'
    + `[module] 1 open row reached its date in ${other}:\n`
    + '- row 9 — until 2026-12-22T08:00:00Z\n'
    + 'Put a worker on each, close it, or date it again with its reason (dispatch-record.sh blocker).',
  ])
})

test('a resting reading that judges nothing keeps no date from being told', async () => {
  const { dollar, files, prompts, logs } = world([ROW(7, 'PROOF: owed', { blocker: 'until 2000-01-01T00:00:00Z' })])
  files.set(`${DATA}/chains/broken.jsonl`, 'not a chain\n')
  const beats: (() => unknown)[] = []
  Object.assign(dollar.clock, { after: (_ms: number, beat: () => unknown) => { beats.push(beat); return { cancel: () => undefined } } })
  await hookOf(capture(registerResting), 'session.start', {}).handler(dollar, { cwd: '/w' }, async e => e)
  await beats[0]!()
  expect(logs.join(' | ')).toContain('broken.jsonl is no chain')
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('- row 7 — ')
})

test('each row is told once a date: not before it, again after a new one, its agent and the operator\'s deferral said', async () => {
  const later = ROW(3, 'LATER: tomorrow', { blocker: 'until 2026-12-23T08:00:00Z' })
  const rows = [
    ROW(1, 'ONE: first proof', { blocker: AT_EIGHT, agent: 'Work: proofs' }),
    ROW(2, 'TWO: second proof', { blocker: AT_EIGHT, deferred: 'later, 2026-12-20' }),
    later,
    ROW(4, 'DONE: closed', { blocker: AT_EIGHT, state: 'closed' }),
    ROW(5, 'WAITS: on a row', { blocker: 'row 3 closed' }),
  ]
  const { dollar, prompts, record } = world(rows)
  await dueRowsTick(dollar, Date.parse('2026-12-22T07:59:59Z'))
  expect(prompts).toEqual([])
  await dueRowsTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]!.split('\n').slice(0, -1)).toEqual([
    `[module] 2 open rows reached their date in ${RECORD}:`,
    '- row 1 — until 2026-12-22T08:00:00Z',
    '- row 2 — until 2026-12-22T08:00:00Z; deferred by the operator: ask him, relaunch or drop',
  ])
  await dueRowsTick(dollar, NOW + 1000)
  expect(prompts).toHaveLength(1)
  // The next date falls: that row alone.
  await dueRowsTick(dollar, Date.parse('2026-12-23T08:00:00Z'))
  expect(prompts).toHaveLength(2)
  expect(prompts[1]).toContain('- row 3 — ')
  expect(prompts[1]).not.toContain('- row 1 ')
  // A row given a new date is told again when that one falls.
  record([ROW(1, 'ONE: first proof', { blocker: 'until 2026-12-24T08:00:00Z' }), ...rows.slice(1)])
  await dueRowsTick(dollar, Date.parse('2026-12-24T08:00:00Z'))
  expect(prompts).toHaveLength(3)
  expect(prompts[2]).toContain('- row 1 — until 2026-12-24T08:00:00Z')
  expect(prompts[2]).not.toContain('- row 2 ')
})

test('rows dated alike for one reason are one line of one wake', async () => {
  const alike = Array.from({ length: 30 }, (_, k) => ROW(k + 1, `P${k}: a proof`, { blocker: AT_EIGHT, why: 'real use owed' }))
  const { dollar, prompts } = world(alike)
  await dueRowsTick(dollar, NOW)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]!.split('\n')).toHaveLength(3)
  expect(prompts[0]).toContain(`- rows ${alike.map(row => row.id).join(', ')} — until 2026-12-22T08:00:00Z: real use owed`)
})

test('a busy orchestrator is told at its first reading at rest, and a line the host drops is told again', async () => {
  const { dollar, prompts, dropped, host } = world([ROW(1, 'ONE: first proof', { blocker: AT_EIGHT })])
  host('busy')
  await dueRowsTick(dollar, NOW)
  expect(prompts).toEqual([])
  host('idle')
  dropped.next = true
  await expect(dueRowsTick(dollar, NOW)).rejects.toThrow('dropped')
  dropped.next = false
  await dueRowsTick(dollar, NOW)
  expect(prompts).toHaveLength(2)
  await dueRowsTick(dollar, NOW)
  expect(prompts).toHaveLength(2)
})

test('a store that cannot be written sends no wake, never one at every reading', async () => {
  const { dollar, prompts } = world([ROW(1, 'ONE: first proof', { blocker: AT_EIGHT })])
  Object.assign(dollar.fs, { write: async () => { throw new Error('EROFS') } })
  await expect(dueRowsTick(dollar, NOW)).rejects.toThrow('EROFS')
  expect(prompts).toEqual([])
})

test('no row is told to a session that runs no orchestration, nor one of another orchestration\'s record', async () => {
  const rows = [ROW(1, 'ONE: first proof', { blocker: AT_EIGHT })]
  const coordinator = world(rows, 'coordinator')
  await dueRowsTick(coordinator.dollar, NOW)
  expect(coordinator.prompts).toEqual([])
  const theirs = world(rows)
  theirs.files.set(`${RECORD}.owner`, 'Orch: web\n')
  await dueRowsTick(theirs.dollar, NOW)
  expect(theirs.prompts).toEqual([])
})
