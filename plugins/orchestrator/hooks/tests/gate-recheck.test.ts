// hooks/tests/gate-recheck.test.ts
// The Ready gate re-checked on the pull requests an open question of the session names: once per
// new install and once per hour, the session told in one line when the gate now reads Ready.
import { expect, test } from 'claude-code/testing'
import { isDue, questionPrs, recheck, register, saysReady, readyText, RECHECK_EVERY_MS, RECHECK_TICK_MS, type Checked } from '../gate-recheck.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

const STATE = '/state'
const OWN = 'a'.repeat(40)
const NEWER = 'b'.repeat(40)
const ROOT = `/cfg/deploys/lounisbou/${OWN}/plugins/orchestrator`
const ASKED_AT = Date.parse('2026-11-15T12:00:00Z')

const question = (id: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  v: 2, id, subject: 'gate of acme/infra#219', context: 'The Ready gate refused acme/infra#219: CI red on a flaky job.', ask: 'Do I rerun it?',
  choices: [], recommended: null, why: null, blocks: 'the merge', status: 'open', at: new Date(ASKED_AT).toISOString(), answer: null,
  sender: { session: 's-orch', name: 'Orch: infra', role: 'orchestrator', machine: 'here' }, seq: 1, ...extra,
})

const installed = (commit: string) => JSON.stringify({ version: 1, repo: 'o/n', marketplace: 'lounisbou', history: [{ commit, at: '2026-11-15T11:00:00Z' }], skipped: [], pending: false, plugins: {} })

function world(answer: () => unknown, gate: () => unknown = () => ({ result: JSON.stringify({ mine: true }) })) {
  const files = new Map<string, string>([
    [`${STATE}/round/q1.json`, question('q1')],
    [`${STATE}/round/q2.json`, question('q2', { status: 'answered', answer: { text: 'A', by: 'tab', at: 't', settler: 'x' } })],
    [`${STATE}/round/q3.json`, question('q3', { sender: { session: 's-other', name: 'Orch: web', role: 'orchestrator', machine: 'here' } })],
    ['/cfg/deploys/lounisbou/installed.json', installed(OWN)],
  ])
  // The pr-readiness calls, and apart from them the pr-gate reads that precede each.
  const calls: unknown[] = []
  const reads: unknown[] = []
  const prompts: string[] = []
  let now = ASKED_AT + 60_000
  // What the host answers a submitted line: nothing when it took it.
  let taken: () => unknown = () => undefined
  const $ = hostOf({
    plugin: { root: ROOT },
    env: { get: async (name: string) => (name === 'ORCHESTRATOR_STATE_DIR' ? STATE : name === 'HOME' ? '/home' : undefined) },
    fs: {
      read: async (p: string) => { const text = files.get(p); if (text === undefined) throw new Error('ENOENT'); return text },
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`)).map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })),
    },
    clock: { now: async () => now },
    tool: { call: async (input: Record<string, unknown>) => {
      if (input['command'] === 'pr-gate') { reads.push(input); return gate() }
      calls.push(input)
      return answer()
    } },
    prompt: { submit: async (input: { text: string }) => { prompts.push(input.text); return taken() } },
  })
  return { $, files, calls, reads, prompts, at: (ms: number) => { now = ms }, takes: (answers: () => unknown) => { taken = answers } }
}

test('the pull requests a question names in its text, once each', () => {
  expect(questionPrs({ subject: 'acme/infra#219 and acme/app#3', context: 'acme/infra#219 again', ask: 'ok?' }))
    .toEqual([{ repo: 'acme/infra', pr: 219 }, { repo: 'acme/app', pr: 3 }])
  expect(questionPrs({ subject: 'no pull request', context: '#12 alone', ask: 'ok?' })).toEqual([])
})

test('a check is due after an hour or under a new install, never once Ready was told', () => {
  const last: Checked = { at: 0, install: OWN, told: false }
  expect(isDue(last, RECHECK_EVERY_MS - 1, OWN)).toBe(false)
  expect(isDue(last, RECHECK_EVERY_MS, OWN)).toBe(true)
  expect(isDue(last, 1, NEWER)).toBe(true)
  expect(isDue({ ...last, told: true }, RECHECK_EVERY_MS, NEWER)).toBe(false)
})

test('only github\'s ready line reads Ready', () => {
  expect(saysReady({ result: 'ready' })).toBe(true)
  expect(saysReady({ result: 'created Ready\nready (unchanged)' })).toBe(true)
  expect(saysReady({ result: 'github: acme/infra#219 carries Not Ready at 0123456, Ready not put: not ready. Missing: review.' })).toBe(false)
  expect(saysReady({ result: 'ready', isError: true })).toBe(false)
  expect(saysReady(null)).toBe(false)
})

test('the gate is run on the session\'s own open question after an hour and under a new install, and Ready is told once', async () => {
  let ready = false
  const w = world(() => ({ result: ready ? 'ready' : 'github: acme/infra#219 carries Not Ready at 0123456, Ready not put: not ready. Missing: ci.' }))
  const checked = new Map<string, Checked>()
  // First seen: nothing run; the answered question and another session's are never read.
  expect(await recheck(w.$, 's-orch', checked)).toEqual([])
  expect(w.calls).toEqual([])
  expect([...checked.keys()]).toEqual(['q1|acme/infra#219'])
  // An hour after it was asked: the gate runs, not ready yet.
  w.at(ASKED_AT + RECHECK_EVERY_MS)
  expect(await recheck(w.$, 's-orch', checked)).toEqual([])
  expect(w.calls).toEqual([{ tool: 'mcp__github__gh', command: 'pr-readiness', args: { pr: 219, state: 'ready' }, repo: 'acme/infra' }])
  // A new install makes it due at once.
  w.files.set('/cfg/deploys/lounisbou/installed.json', installed(NEWER))
  ready = true
  w.at(ASKED_AT + RECHECK_EVERY_MS + 60_000)
  const line = readyText({ id: 'q1', subject: 'gate of acme/infra#219' }, { repo: 'acme/infra', pr: 219 })
  expect(await recheck(w.$, 's-orch', checked)).toEqual([line])
  expect(w.prompts).toEqual([line])
  expect(line).toContain('settle it withdrawn')
  // Told once.
  w.at(ASKED_AT + 3 * RECHECK_EVERY_MS)
  expect(await recheck(w.$, 's-orch', checked)).toEqual([])
  expect(w.calls).toHaveLength(2)
  // A question no longer open is forgotten.
  w.files.delete(`${STATE}/round/q1.json`)
  await recheck(w.$, 's-orch', checked)
  expect(checked.size).toBe(0)
})

test('a Ready line the host dropped is not counted told: it is said again at the next check due', async () => {
  const w = world(() => ({ result: 'ready' }))
  const checked = new Map<string, Checked>()
  await recheck(w.$, 's-orch', checked)
  const line = readyText({ id: 'q1', subject: 'gate of acme/infra#219' }, { repo: 'acme/infra', pr: 219 })
  // The host's own answer for a line it did not run, as its log of 2026-12-22 holds it.
  w.takes(() => ({ drop: 'the session was stopped and nobody has sent input since' }))
  w.at(ASKED_AT + RECHECK_EVERY_MS)
  await expect(recheck(w.$, 's-orch', checked)).rejects.toThrow('the host dropped the Ready line: the session was stopped and nobody has sent input since')
  expect(checked.get('q1|acme/infra#219')?.told).toBe(false)
  w.takes(() => undefined)
  w.at(ASKED_AT + 2 * RECHECK_EVERY_MS)
  expect(await recheck(w.$, 's-orch', checked)).toEqual([line])
  expect(w.prompts).toEqual([line, line])
})

test('Ready is asked only where pr-gate says the pull request is the account\'s own; a failed read is no check, tried again at the next beat', async () => {
  let gate: unknown = { result: 'github: HTTP 502', isError: true }
  const w = world(() => ({ result: 'ready' }), () => gate)
  const checked = new Map<string, Checked>()
  const lookAt = (ms: number) => { w.at(ASKED_AT + ms); return recheck(w.$, 's-orch', checked) }
  await lookAt(60_000)
  await lookAt(RECHECK_EVERY_MS)
  gate = { result: JSON.stringify({ mine: false }) }
  await lookAt(RECHECK_EVERY_MS + RECHECK_TICK_MS)
  expect(w.reads).toEqual(Array(2).fill({ tool: 'mcp__github__gh', command: 'pr-gate', args: { pr: 219 }, repo: 'acme/infra' }))
  // Another author's: checked, so not read again before its next due. An author or account unread is another's.
  await lookAt(RECHECK_EVERY_MS + 2 * RECHECK_TICK_MS)
  expect(w.reads).toHaveLength(2)
  gate = { result: JSON.stringify({}) }
  await lookAt(3 * RECHECK_EVERY_MS)
  expect(w.reads).toHaveLength(3)
  expect(w.calls).toEqual([])
  expect(w.prompts).toEqual([])
  // The account's own, the engine's stderr line after the JSON: asked.
  gate = { result: `${JSON.stringify({ mine: true }, null, 2)}\nerror: cannot read the Actions runs of ${OWN}: HTTP 403` }
  await lookAt(4 * RECHECK_EVERY_MS)
  expect(w.calls).toHaveLength(1)
})

test('a start arms an orchestrator\'s re-check with no look at once: a module reloaded under an idle session runs the gate at its beats', async () => {
  const start = hooksOn(capture<Host<Noun>>(register), 'session.start').at(-1)!.handler
  const w = world(() => ({ result: 'ready' }))
  w.files.set('/home/.claude/claude-orchestrator/store/sessions/s-orch',
    JSON.stringify({ role: 'orchestrator', name: 'Orch: infra', repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(ASKED_AT).toISOString() }))
  w.at(ASKED_AT + RECHECK_EVERY_MS)
  const beats: [number, () => void][] = []
  w.$.session.id = async () => 's-orch'
  w.$.clock.every = (ms: number, beat: () => void) => { beats.push([ms, beat]); return { cancel: () => undefined } }
  await start(w.$, { cwd: '/work' }, async () => undefined)
  expect(beats.map(([ms]) => ms)).toEqual([RECHECK_TICK_MS])
  expect(w.calls).toEqual([])
  // The first beat sees the question, the next one runs the gate.
  for (let n = 0; n < 2; n++) {
    beats[0]![1]()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  expect(w.calls).toHaveLength(1)
  expect(w.prompts).toHaveLength(1)
})
