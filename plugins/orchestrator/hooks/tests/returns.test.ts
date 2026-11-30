// hooks/tests/returns.test.ts
// The signal of a subject that keeps returning, over a faked $: the pass the module runs after a turn
// of an orchestrator whose record holds a closed defect row, its lines said at the next prompt and sent
// to the orchestration's auditor, one pass at a time and no more often than its interval.
import { expect, test } from 'claude-code/testing'
import { auditsOrchestration, hasClosedDefect, RETURNS_EVERY_MS, returnsSettled, signalReturns, takeReturns } from '../returns.ts'
import { logLineOf } from './fakes.ts'
import { hostOf } from '../../core/capture.ts'

const HOME = '/tmp/returns-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const RECORD = '/briefs/app/dispatch-record.jsonl'
const NOW = Date.parse('2026-11-30T12:00:00Z')
const SIGNAL = 'Return signal: 3 returns in 7 days on app:src/a.ts::close (rows 2, 3, 4): step back before a 4th fix (nothing is refused).'
const CLOSED = JSON.stringify({ id: 4, class: 'fix', state: 'closed', closed: '2026-11-30T10:00:00Z' })

const session = (role: string, name: string, pid: string) =>
  JSON.stringify({ role, name, pid, repo: 'acme/app', context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString() })

function world(answer: { exitCode: number; stdout: string; stderr: string } = { exitCode: 0, stdout: `${SIGNAL}\n`, stderr: '' }, delivered = true) {
  const files = new Map<string, string>([
    [`${MODULE}/store/sessions/s-orch`, session('orchestrator', 'Orch: app', '100')],
    [`${MODULE}/store/sessions/s-audit`, session('auditor', 'Audit: app 2', '101')],
    [`${MODULE}/store/sessions/s-gone`, session('auditor', 'Audit: app', '999')],
    [`${MODULE}/store/sessions/s-web`, session('auditor', 'Audit: web', '102')],
    [`${MODULE}/store/sessions/s-agent`, session('agent', 'Agent: app', '103')],
  ])
  const runs: string[][] = []
  const sent: unknown[] = []
  const logs: string[] = []
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file', size: 1, isLink: false })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const log = logLineOf(argv)
        if (log !== null) { logs.push(log); return { exitCode: 0, stdout: '', stderr: '' } }
        if (argv[0] === 'ps') return { exitCode: 0, stdout: '100 S ??\n101 S ??\n102 S ??\n103 S ??\n', stderr: '' }
        runs.push([...argv])
        return answer
      },
    },
    session: { send: async (message: unknown) => { sent.push(message); return delivered ? { isDelivered: true } : { isDelivered: false, reason: 'away' } } },
  })
  return { dollar, files, runs, sent, logs }
}

const records = (text: string = CLOSED) => [{ path: RECORD, text }]

test('a signal is said once at the next prompt and sent to the live auditor of that orchestration alone', async () => {
  const w = world()
  await signalReturns(w.dollar, 's-orch', records(), NOW)
  expect(w.runs).toEqual([['bash', '/plugins/orch/skills/orchestrator/scripts/dispatch-record.sh', 'returns', RECORD]])
  expect(takeReturns('s-orch')).toEqual([`[module] ${SIGNAL}`])
  expect(takeReturns('s-orch')).toEqual([])
  expect(w.sent).toEqual([{ to: { sessionId: 's-audit' }, text: `[module] ${SIGNAL}` }])
})

test('no closed defect row runs nothing; a pass within the interval of the last runs nothing either', async () => {
  const w = world()
  const open = JSON.stringify({ id: 1, class: 'fix', state: 'open' })
  const feature = JSON.stringify({ id: 2, class: 'feature', state: 'closed' })
  await signalReturns(w.dollar, 's-quiet', records(`${open}\n${feature}\nnot json`), NOW)
  expect(w.runs).toEqual([])
  await signalReturns(w.dollar, 's-often', records(), NOW)
  await signalReturns(w.dollar, 's-often', records(), NOW + RETURNS_EVERY_MS - 1)
  expect(w.runs.length).toBe(1)
  await signalReturns(w.dollar, 's-often', records(), NOW + RETURNS_EVERY_MS)
  expect(w.runs.length).toBe(2)
})

test('a pass still running is the only one, and a turn end can wait for it', async () => {
  const w = world()
  const first = signalReturns(w.dollar, 's-once', records(), NOW)
  const second = signalReturns(w.dollar, 's-once', records(), NOW + 2 * RETURNS_EVERY_MS)
  await returnsSettled('s-once')
  await Promise.all([first, second])
  expect(w.runs.length).toBe(1)
})

test('a run that fails, or an auditor the line does not reach, is one log line each; the orchestrator keeps what was printed', async () => {
  const failed = world({ exitCode: 1, stdout: '', stderr: 'ERROR: returns: the record belongs to Orch: web\n' })
  await signalReturns(failed.dollar, 's-failed', records(), NOW)
  expect(takeReturns('s-failed')).toEqual([])
  expect(failed.logs.filter(line => line.includes('belongs to Orch: web')).length).toBe(1)
  const away = world(undefined, false)
  away.files.set(`${MODULE}/store/sessions/s-away`, session('orchestrator', 'Orch: app', '100'))
  await signalReturns(away.dollar, 's-away', records(), NOW)
  expect(takeReturns('s-away')).toEqual([`[module] ${SIGNAL}`])
  expect(away.logs.filter(line => line.includes('not delivered')).length).toBe(1)
})

test('the auditor of an orchestration is named after it, its succession number aside', () => {
  for (const name of ['Audit: app', 'Audit: app 2', 'Audit: app 12 [dadce6]', 'Audit : app']) expect(auditsOrchestration(name, 'Orch: app')).toBe(true)
  for (const name of ['Audit: apps', 'Audit: app two', 'Agent: app', 'Orch: app', '']) expect(auditsOrchestration(name, 'Orch: app')).toBe(false)
  expect(auditsOrchestration('Audit: lot 2', 'Orch: lot 2')).toBe(true)
  expect(hasClosedDefect(CLOSED)).toBe(true)
})
