// hooks/tests/compaction.test.ts
// The host's compaction, the module's part of it over a faked $: the window of an orchestrator and an auditor lowered, and
// the line each reads in its compacted conversation.
import { expect, test } from 'claude-code/testing'
import { AUDIT_LINE, COMPACT_WINDOW, register as registerCompaction, stateLine } from '../compaction.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import { recordsRegistryPath } from '../../core/orchestration.ts'
import type { Events, Host, Next, Noun, On } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/compaction-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const SESSION = 's-orch'
const RECORD = '/w/briefs/trial/dispatch-record.jsonl'
const WINDOW = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'
const NAMES = { orchestrator: 'Orch: trial', auditor: 'Audit: trial', worker: 'Work: trial', coordinator: 'Coord: trial' } as const

const row = (role: string | null, name: string) =>
  JSON.stringify({ role, name, repo: null, context_percent: 31, context_tokens: 310000, window: 1000000, model: 'm', busy: false, updated_at: '2026-12-28T18:00:00.000Z' })

type Options = { role?: keyof typeof NAMES | null; window?: string; record?: boolean; data?: string; deny?: string }

function world(options: Options = {}) {
  const files = new Map<string, string>()
  const role = options.role === undefined ? 'orchestrator' : options.role
  const name = role === null ? 'a session of his' : NAMES[role]
  const base = options.data ?? MODULE
  if (options.data !== undefined) files.set(`${MODULE}/data-root.json`, JSON.stringify({ version: 1, dir: options.data }))
  files.set(`${base}/store/sessions/${SESSION}`, row(role, name))
  if (options.record !== false) {
    files.set(recordsRegistryPath(base, SESSION), `${RECORD}\n`)
    files.set(RECORD, '')
    files.set(`${RECORD}.owner`, `${name}\n`)
  }
  const logs: string[] = []
  const env: Record<string, string | undefined> = { HOME, [WINDOW]: options.window ?? '426000' }
  const host = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => env[key] },
    session: { id: async () => SESSION },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      exists: async (p: string) => files.has(p),
      list: async () => { throw new Error('ENOENT') },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const log = logLineOf(argv)
        if (log !== null) { logs.push(log); return { exitCode: 0, stdout: '', stderr: '' } }
        return lockRun(argv, files) ?? { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  const set = async (key: string, value: string | undefined) => {
    if (options.deny !== undefined) return { deny: options.deny }
    env[key] = value
    return {}
  }
  const dollar = { ...host, env: { get: async (key: string) => env[key], set } } as unknown as World
  return { dollar, logs, window: () => env[WINDOW] }
}

const hooks = () => capture(registerCompaction as (on: On<World>) => void)
const prompted = async (dollar: World): Promise<unknown> =>
  hookOf(hooks(), 'prompt.submit', {}).handler(dollar, { text: 'go' } as Events['prompt.submit'], (async (x: unknown) => x) as Next<Events['prompt.submit']>)

const SUMMARY = { role: 'user', text: 'the summary', toolUses: [], handle: 'h1' }
type Compacted = { messages?: { role: string; text: string }[]; skip?: string; tokensBefore?: number }
const compacted = async (dollar: World, e: Record<string, unknown> = { trigger: 'auto' }, result: Compacted = { messages: [SUMMARY], tokensBefore: 299000 }): Promise<Compacted> =>
  await hookOf(hooks(), 'session.compact', {}).handler(dollar, e, (async () => result) as unknown as Next<Events['session.compact']>) as Compacted

test('an orchestrator and an auditor have their window lowered at a prompt, every other session keeps its own', async () => {
  for (const [role, window] of [['orchestrator', String(COMPACT_WINDOW)], ['auditor', String(COMPACT_WINDOW)], ['worker', '426000'], ['coordinator', '426000'], [null, '426000']] as const) {
    const w = world({ role })
    expect(await prompted(w.dollar)).toEqual({ text: 'go' })
    expect([role, w.window()]).toEqual([role, window])
  }
})

test('a window already smaller, a launch\'s own, is never raised', async () => {
  const w = world({ window: '150000' })
  await prompted(w.dollar)
  expect(w.window()).toBe('150000')
  expect(w.logs).toEqual([])
})

test('a window the host refuses to set is said in the log, and the prompt goes on', async () => {
  const w = world({ deny: 'held by the organization' })
  expect(await prompted(w.dollar)).toEqual({ text: 'go' })
  expect(w.logs.some(line => line.includes('not lowered: held by the organization'))).toBe(true)
})

test('an orchestrator compacted reads, after the summary, where its state is read again', async () => {
  for (const trigger of ['auto', 'manual', 'plugin']) {
    const result = await compacted(world().dollar, { trigger })
    expect(result.messages?.map(m => m.text)).toEqual(['the summary', stateLine('/plugins/orch', [RECORD])])
    expect(result.messages?.[1]?.text).toContain(`/plugins/orch/skills/orchestrator/scripts/succession.sh state ${RECORD}`)
    expect(result.tokensBefore).toBe(299000)
  }
})

test('each compaction of an orchestrator is said in the log, with whether it is told where its state is', async () => {
  const told = world()
  await compacted(told.dollar)
  expect(told.logs.some(line => line.includes('compacted (auto): told where its state is read again'))).toBe(true)
  const bare = world({ record: false })
  await compacted(bare.dollar)
  expect(bare.logs.some(line => line.includes('no record of its own to read again'))).toBe(true)
})

test('the records are read under the data root, where the scripts write their registry', async () => {
  const result = await compacted(world({ data: '/data/orch' }).dollar)
  expect(result.messages?.[1]?.text).toBe(stateLine('/plugins/orch', [RECORD]))
})

test('an auditor compacted reads its brief and its report again', async () => {
  const result = await compacted(world({ role: 'auditor', record: false }).dollar)
  expect(result.messages?.map(m => m.text)).toEqual(['the summary', AUDIT_LINE])
})

test('nothing is added for another role, an orchestrator with no record, a subagent, a summary prepared ahead or a compaction refused', async () => {
  const kept = { messages: [SUMMARY], tokensBefore: 299000 }
  expect(await compacted(world({ role: 'worker' }).dollar)).toEqual(kept)
  expect(await compacted(world({ role: null }).dollar)).toEqual(kept)
  expect(await compacted(world({ record: false }).dollar)).toEqual(kept)
  expect(await compacted(world().dollar, { trigger: 'auto', agentId: 'a1' })).toEqual(kept)
  expect(await compacted(world().dollar, { trigger: 'precompute' })).toEqual(kept)
  expect(await compacted(world().dollar, { trigger: 'auto' }, { skip: 'blocked' })).toEqual({ skip: 'blocked' })
})
