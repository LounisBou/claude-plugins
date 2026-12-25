// hooks/tests/relief.test.ts
// The relief in place over a faked $: an orchestrator is compacted where it runs at the end of the
// turn that passes the context gate, then given its state to read again.
import { expect, test } from 'claude-code/testing'
import { AUDIT_RELIEF_PROMPT, register as registerRelief, reliefPrompt } from '../relief.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import { recordsRegistryPath } from '../../core/orchestration.ts'
import type { Events, Host, Next, Noun, On } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/relief-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const SESSION = 's-orch'
const NAME = 'Orch: trial'
const RECORD = '/w/briefs/trial/dispatch-record.jsonl'

// The row's own figure is a turn late: the gate is read on the measure file.
const row = (name: string, role: string) =>
  JSON.stringify({ role, name, repo: null, context_percent: 31, context_tokens: 310000, window: 1000000, model: 'm', busy: false, updated_at: '2026-12-22T18:00:00.000Z' })
const measured = (tokens: number) =>
  JSON.stringify({ version: 1, context_tokens: tokens, context_window: 1000000, context_percent: Math.round(tokens / 10000), model: 'm', updated_at: '2026-12-22T18:00:00.000Z' })

type Options = { tokens?: number | null; role?: string; record?: boolean; compact?: () => Promise<unknown>; data?: string }

function world(options: Options = {}) {
  const files = new Map<string, string>()
  // The data root, when the protected root's file names another directory: the store, the measure and the registry are under it.
  const base = options.data ?? MODULE
  if (options.data !== undefined) files.set(`${MODULE}/data-root.json`, JSON.stringify({ version: 1, dir: options.data }))
  files.set(`${base}/store/sessions/${SESSION}`, row(NAME, options.role ?? 'orchestrator'))
  if (options.tokens !== null) files.set(`${base}/measure/${SESSION}.json`, measured(options.tokens ?? 310000))
  if (options.record !== false) {
    files.set(recordsRegistryPath(base, SESSION), `${RECORD}\n`)
    files.set(RECORD, '')
    files.set(`${RECORD}.owner`, `${NAME}\n`)
  }
  const logs: string[] = []
  const ran: string[] = []
  const submitted: string[] = []
  const dollar = {
    ...hostOf({
      plugin: { root: '/plugins/orch' },
      env: { get: async (key: string) => ({ HOME } as Record<string, string>)[key] },
      session: { id: async () => SESSION },
      fs: {
        read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
        write: async (p: string, text: string) => { files.set(p, text) },
        exists: async (p: string) => files.has(p),
        list: async (dir: string) => {
          const names = [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
          if (names.length === 0) throw new Error('ENOENT')
          return names.map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false }))
        },
      },
      process: {
        run: async (argv: readonly string[]) => {
          const log = logLineOf(argv)
          if (log !== null) { logs.push(log); return { exitCode: 0, stdout: '', stderr: '' } }
          return lockRun(argv, files) ?? { exitCode: 0, stdout: '', stderr: '' }
        },
      },
    }),
    command: { run: async ({ command }: { command: string }) => { ran.push(command); return options.compact?.() }, register: async () => undefined },
    prompt: { submit: async ({ text }: { text: string }) => { submitted.push(text) } },
  } as unknown as World
  return { dollar, files, logs, ran, submitted }
}

const ended = async (dollar: World, over: Record<string, unknown> = {}, hooks = capture(registerRelief as (on: On<World>) => void)): Promise<void> => {
  await hookOf(hooks, 'turn.complete', {}).handler(dollar, over, (async (x: unknown) => x) as Next<Events['turn.complete']>)
  // The command and the prompt are not awaited by the turn's end: let them run.
  await new Promise(resolve => setTimeout(resolve, 0))
}

test('an orchestrator past the gate at a turn end is compacted in place then given its state to read again', async () => {
  const w = world()
  await ended(w.dollar)
  expect(w.ran).toEqual(['compact'])
  expect(w.submitted).toEqual([reliefPrompt('/plugins/orch', [RECORD])])
  expect(w.submitted[0]).toContain(`/plugins/orch/skills/orchestrator/scripts/succession.sh state ${RECORD}`)
  expect(w.logs.some(line => line.includes('compacted in place and given its state'))).toBe(true)
})

test('the records are read under the data root, where the scripts write their registry', async () => {
  const w = world({ data: '/data/orch' })
  await ended(w.dollar)
  expect(w.submitted).toEqual([reliefPrompt('/plugins/orch', [RECORD])])
})

test('under the gate or not measured since a compaction, in a subagent, on an interrupted turn or for another role, nothing is compacted', async () => {
  const under = world({ tokens: 120000 })
  await ended(under.dollar)
  const unmeasured = world({ tokens: null })
  await ended(unmeasured.dollar)
  expect(unmeasured.ran).toEqual([])
  const sub = world()
  await ended(sub.dollar, { agentId: 'a1' })
  const aborted = world()
  await ended(aborted.dollar, { isAborted: true })
  const worker = world({ role: 'worker' })
  await ended(worker.dollar)
  expect([under.ran, sub.ran, aborted.ran, worker.ran]).toEqual([[], [], [], []])
})

// The one audit in service, 2026-12-23: told to succeed at its gate, it changed session thirteen times in
// seven hours, and a successor its predecessor launched left the orchestrator's home.
test('an auditor past the gate is compacted in place too, then told to read its brief and its report again', async () => {
  const w = world({ role: 'auditor', record: false })
  await ended(w.dollar)
  expect(w.ran).toEqual(['compact'])
  expect(w.submitted).toEqual([AUDIT_RELIEF_PROMPT])
  expect(w.logs.some(line => line.includes('compacted in place and given its state'))).toBe(true)
})

test('an orchestrator with no record of its own is compacted and left at rest', async () => {
  const bare = world({ record: false })
  await ended(bare.dollar)
  expect(bare.ran).toEqual(['compact'])
  expect(bare.submitted).toEqual([])
  expect(bare.logs.some(line => line.includes('no record of its own'))).toBe(true)
})

test('a session just compacted is not compacted again at its next turn end, its row still reading past the gate', async () => {
  const w = world()
  const hooks = capture(registerRelief as (on: On<World>) => void)
  await ended(w.dollar, {}, hooks)
  await ended(w.dollar, {}, hooks)
  expect(w.ran).toEqual(['compact'])
})

test('a compaction the host refuses is said in the log, and no prompt is sent', async () => {
  const w = world({ compact: async () => { throw new Error('busy') } })
  await ended(w.dollar)
  expect(w.submitted).toEqual([])
  expect(w.logs.some(line => line.includes('failed: busy'))).toBe(true)
})
