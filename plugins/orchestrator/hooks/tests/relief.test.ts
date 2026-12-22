// hooks/tests/relief.test.ts
// The relief in place over a faked $: an orchestration the data file names is compacted where it
// runs at the end of the turn that passes the context gate, then given its state to read again;
// one the file does not name is left to its succession.
import { expect, test } from 'claude-code/testing'
import { RELIEF_FILE, register as registerRelief, relievedInPlace, reliefPrompt } from '../relief.ts'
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

const row = (name: string, role: string, tokens: number) =>
  JSON.stringify({ role, name, repo: null, context_percent: Math.round(tokens / 10000), context_tokens: tokens, window: 1000000, model: 'm', busy: false, updated_at: '2026-12-22T18:00:00.000Z' })

type Options = { names?: string[]; tokens?: number; role?: string; record?: boolean; compact?: () => Promise<unknown> }

function world(options: Options = {}) {
  const files = new Map<string, string>()
  files.set(`${MODULE}/store/sessions/${SESSION}`, row(NAME, options.role ?? 'orchestrator', options.tokens ?? 310000))
  if (options.names) files.set(`${MODULE}/${RELIEF_FILE}`, JSON.stringify({ names: options.names }))
  if (options.record !== false) {
    files.set(recordsRegistryPath(MODULE, SESSION), `${RECORD}\n`)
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

const ended = async (dollar: World, over: Record<string, unknown> = {}): Promise<void> => {
  const hooks = capture(registerRelief as (on: On<World>) => void)
  await hookOf(hooks, 'turn.complete', {}).handler(dollar, over, (async (x: unknown) => x) as Next<Events['turn.complete']>)
  // The command and the prompt are not awaited by the turn's end: let them run.
  await new Promise(resolve => setTimeout(resolve, 0))
}

test('the file names the orchestrations relieved in place, and nothing else does', () => {
  expect(relievedInPlace(JSON.stringify({ names: [NAME] }), NAME)).toBe(true)
  expect(relievedInPlace(JSON.stringify({ names: ['Orch: other'] }), NAME)).toBe(false)
  expect(relievedInPlace('', NAME)).toBe(false)
  expect(relievedInPlace('{', NAME)).toBe(false)
  expect(relievedInPlace(JSON.stringify({ names: [NAME] }), null)).toBe(false)
})

test('an orchestration the file names, past the gate at a turn end, is compacted in place then given its state to read again', async () => {
  const w = world({ names: [NAME] })
  await ended(w.dollar)
  expect(w.ran).toEqual(['compact'])
  expect(w.submitted).toEqual([reliefPrompt('/plugins/orch', [RECORD])])
  expect(w.submitted[0]).toContain(`/plugins/orch/skills/orchestrator/scripts/succession.sh takeover ${RECORD}`)
  expect(w.logs.some(line => line.includes('compacted in place'))).toBe(true)
})

test('an orchestration the file does not name is left to its succession', async () => {
  const none = world()
  await ended(none.dollar)
  const other = world({ names: ['Orch: other'] })
  await ended(other.dollar)
  expect([none.ran, none.submitted, other.ran, other.submitted]).toEqual([[], [], [], []])
})

test('under the gate, in a subagent, on an interrupted turn, for another role or with no record of its own, nothing is compacted', async () => {
  const under = world({ names: [NAME], tokens: 120000 })
  await ended(under.dollar)
  const sub = world({ names: [NAME] })
  await ended(sub.dollar, { agentId: 'a1' })
  const aborted = world({ names: [NAME] })
  await ended(aborted.dollar, { isAborted: true })
  const worker = world({ names: [NAME], role: 'worker' })
  await ended(worker.dollar)
  const bare = world({ names: [NAME], record: false })
  await ended(bare.dollar)
  expect([under.ran, sub.ran, aborted.ran, worker.ran, bare.ran]).toEqual([[], [], [], [], []])
  expect(bare.logs.some(line => line.includes('owns no record'))).toBe(true)
})

test('a compaction the host refuses is said in the log, and no prompt is sent', async () => {
  const w = world({ names: [NAME], compact: async () => { throw new Error('busy') } })
  await ended(w.dollar)
  expect(w.submitted).toEqual([])
  expect(w.logs.some(line => line.includes('failed: busy'))).toBe(true)
})
