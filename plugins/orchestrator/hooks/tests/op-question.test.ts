// hooks/tests/op-question.test.ts
// The operator's own questions over a faked $: his words taken from the prompt he typed, never the
// model's and spent at the end of the turn that takes them, opened in his store before the answer is
// sought, answered with the turn's visible text or a given one, withdrawn with a reason.
import { expect, test } from 'claude-code/testing'
import { FIRST_WORD, OPQ_DESCRIPTION, OPQ_REMINDER, OPQ_TOOL, forgetOpQuestions, keepStepText, register as registerOpQuestion } from '../op-question.ts'
import { OPQ_DIR, excerptIn, keptWords, monthFile, opQuestionsOf, orchestrationFor, parseOpQuestion, previousMonth, OPQ_WORDS_MAX, type OpQuestion } from '../op-question-format.ts'
import { register as registerModule } from '../register.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { Events, Host, Next, Noun, On, ToolSpec } from '../../core/host.ts'

type World = Host<Noun>
type Out = { readonly result?: unknown; readonly isError?: boolean }

const HOME = '/tmp/opq-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const STORE = `${MODULE}/${OPQ_DIR}`
const TYPED_AT = Date.parse('2026-12-03T08:51:04Z')

const row = (name: string | null) =>
  JSON.stringify({ role: null, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: '2026-12-03T08:00:00.000Z' })

type Options = { name?: string | null; session?: string; env?: Record<string, string>; files?: Map<string, string> }

function world(options: Options = {}) {
  const session = options.session ?? 's-me'
  const files = options.files ?? new Map<string, string>()
  if (options.name !== undefined) files.set(`${MODULE}/store/sessions/${session}`, row(options.name))
  let now = TYPED_AT
  const logs: string[] = []
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => ({ HOME, ...options.env } as Record<string, string>)[key] },
    session: { id: async () => session },
    clock: { now: async () => now, sleep: async () => undefined },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: 1, mtimeMs: now } },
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
        if (argv[0] === 'hostname') return { exitCode: 0, stdout: 'box-1.local\n', stderr: '' }
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!) }
        if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, files, logs, at: (iso: string) => { now = Date.parse(iso) } }
}

function mounted() {
  const hooks = capture(registerOpQuestion as (on: On<World>) => void)
  const next = async (x: unknown) => x
  return {
    start: (dollar: World, registered: ToolSpec[]) => hookOf(hooks, 'session.start', {}).handler({ ...dollar, tool: { ...dollar.tool, register: async (spec: ToolSpec) => { registered.push(spec) } } }, { cwd: '/w' }, next as Next<Events['session.start']>),
    typed: (dollar: World, text: string, over: Record<string, unknown> = {}) =>
      hookOf(hooks, 'prompt.submit', {}).handler(dollar, { origin: { kind: 'composer' }, text, ...over }, next as Next<Events['prompt.submit']>),
    began: (dollar: World, over: Record<string, unknown> = {}) => hookOf(hooks, 'turn.start', {}).handler(dollar, over, next as Next<Events['turn.start']>),
    step: async (dollar: World, answer: string) => {
      const stream = keepStepText(dollar, { turnId: 't' }, async function* () { yield { kind: 'text' }; return { turnId: 't', index: 0, answer, toolUses: [] } })
      let read = await stream.next()
      while (read.done !== true) read = await stream.next()
      return read.value
    },
    ended: (dollar: World, e: Events['turn.complete']) => hookOf(hooks, 'turn.complete', {}).handler(dollar, e, next as Next<Events['turn.complete']>),
    call: async (dollar: World, input: Record<string, unknown>) =>
      await hookOf(hooks, 'tool.call', { tool: `mcp__orchestrator__${OPQ_TOOL}` }).handler(dollar, { tool: `mcp__orchestrator__${OPQ_TOOL}`, ...input }, next as Next<Events['tool.call']>) as Out,
  }
}

const stored = (files: Map<string, string>, month = '2026-12'): OpQuestion[] => opQuestionsOf(files.get(`${STORE}/${month}.jsonl`))
const idOf = (out: Out): string => /(oq-[A-Za-z0-9_-]+)/.exec(String(out.result))?.[1] ?? ''

test('open copies his typed prompt byte for byte, with the instant he typed it, for every role', async () => {
  const cases: [string | null, string | null, Record<string, string>, string | null][] = [
    ['Orch: billing [a1b2c3]', 'orchestrator', {}, 'Orch: billing'],
    ['Audit: billing 3', 'auditor', {}, 'Orch: billing'],
    ['Coord: general', 'coordinator', {}, null],
    ['Work: fix-login', 'worker', { ORCHESTRATOR_REPORTS_TO: 'Orch: billing [a1b2c3]' }, 'Orch: billing'],
    [null, null, {}, null],
  ]
  for (const [name, role, env, orchestration] of cases) {
    forgetOpQuestions()
    const { dollar, files, at } = world({ name, env })
    const m = mounted()
    const words = '  dis-moi  combien de lignes\nfait le README  '
    await m.typed(dollar, words)
    at('2026-12-03T08:51:09Z')
    const opened = await m.call(dollar, { action: 'open' })
    expect(opened.isError).toBe(undefined)
    const [entry] = stored(files)
    expect(entry).toMatchObject({ id: idOf(opened), at: '2026-12-03T08:51:04.000Z', words, excerpt: null, session: 's-me', name, role, orchestration, machine: 'box-1', opened_at: '2026-12-03T08:51:09.000Z', status: 'open', answer: null })
  }
})

test('a question typed over a running turn that a module wake or a peer started is opened with his words and the instant he typed it', async () => {
  forgetOpQuestions()
  const { dollar, files, at } = world({ name: 'Orch: billing' })
  const m = mounted()
  // The turn began on a module's wake, not his words; his question arrives while it runs.
  await m.typed(dollar, '[module] a pull request merged', { origin: { kind: 'plugin' } })
  at('2026-12-03T09:10:00Z')
  await m.typed(dollar, 'où en est la PR 840', { origin: { kind: 'composer' }, turnId: 'turn-woken' })
  at('2026-12-03T09:12:00Z')
  const opened = await m.call(dollar, { action: 'open' })
  expect(opened.isError).toBe(undefined)
  expect(stored(files).map(entry => [entry.words, entry.at])).toEqual([['où en est la PR 840', '2026-12-03T09:10:00.000Z']])
})

test('a prompt not his, a command or a hidden one is no word of his: with none, open is refused', async () => {
  forgetOpQuestions()
  const { dollar, files } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, 'a peer said this', { origin: { kind: 'peer' } })
  await m.typed(dollar, '/orchestrator:status', { command: { name: 'orchestrator:status' } })
  await m.typed(dollar, 'hidden', { isMeta: true })
  const refused = await m.call(dollar, { action: 'open' })
  expect(refused.isError).toBe(true)
  expect(String(refused.result)).toContain('No words of his')
  expect(files.has(`${STORE}/2026-12.jsonl`)).toBe(false)
})

test('each prompt he types carries the rule beside it, unseen by him; a peer\'s or a command\'s carries nothing', async () => {
  forgetOpQuestions()
  const { dollar } = world({ name: 'Orch: billing' })
  const m = mounted()
  expect(await m.typed(dollar, 'go on', { context: ['kept'] })).toMatchObject({ text: 'go on', context: ['kept', OPQ_REMINDER, FIRST_WORD] })
  expect(await m.typed(dollar, 'a peer', { origin: { kind: 'peer' } })).not.toHaveProperty('context')
  expect(await m.typed(dollar, '/x', { command: { name: 'x' } })).not.toHaveProperty('context')
})

test('a worker is not told to write its first word first; every other role is', async () => {
  forgetOpQuestions()
  const worker = world({ name: 'Work: billing' })
  expect(await mounted().typed(worker.dollar, 'go on')).toMatchObject({ context: [OPQ_REMINDER] })
  forgetOpQuestions()
  const auditor = world({ name: 'Audit: billing' })
  expect(await mounted().typed(auditor.dollar, 'go on')).toMatchObject({ context: [OPQ_REMINDER, FIRST_WORD] })
})

test('a session with no role is told nothing, and its words are still kept for open', async () => {
  forgetOpQuestions()
  const { dollar, files } = world({ name: 'fable fix' })
  const m = mounted()
  expect(await m.typed(dollar, 'où en est la PR 840', { context: ['kept'] })).toMatchObject({ context: ['kept'] })
  expect((await m.call(dollar, { action: 'open' })).isError).toBe(undefined)
  expect(stored(files).map(entry => entry.words)).toEqual(['où en est la PR 840'])
})

test('open takes the excerpt from the latest prompt holding it, refuses one he never typed, and keeps one entry per question', async () => {
  forgetOpQuestions()
  const { dollar, files } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, 'Merge it. And why did CI fail on infra#195?')
  await m.typed(dollar, 'ok')
  const first = await m.call(dollar, { action: 'open', excerpt: 'why did  CI fail on infra#195' })
  expect(first.isError).toBe(undefined)
  expect(stored(files).map(entry => [entry.words, entry.excerpt])).toEqual([['Merge it. And why did CI fail on infra#195?', 'why did  CI fail on infra#195']])
  const again = await m.call(dollar, { action: 'open', excerpt: 'Why did CI fail on infra#195' })
  expect(String(again.result)).toContain(`Already open as ${idOf(first)}`)
  expect(stored(files).length).toBe(1)
  const refused = await m.call(dollar, { action: 'open', excerpt: 'what about the deploy' })
  expect(refused.isError).toBe(true)
  expect(String(refused.result)).toContain('« ok »')
})

test('answer with no text records the turn\'s text exactly; an interrupted turn leaves it open', async () => {
  forgetOpQuestions()
  const { dollar, files, at } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, 'combien de lignes fait le README')
  const id = idOf(await m.call(dollar, { action: 'open' }))
  expect((await m.call(dollar, { action: 'answer', id })).isError).toBe(undefined)
  await m.ended(dollar, { reason: 'aborted', isAborted: true, answer: 'half' })
  expect(stored(files)[0]?.status).toBe('open')
  expect((await m.call(dollar, { action: 'answer', id })).isError).toBe(undefined)
  at('2026-12-03T08:55:00Z')
  const final = 'Le README fait 212 lignes.\n\n  (mesuré par wc -l)  '
  await m.ended(dollar, { reason: 'answer', answer: final })
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: final, at: '2026-12-03T08:55:00.000Z', from: 'message' } })
})

test('the answer is every text the turn showed him, its steps joined, not only the line after its declared wait', async () => {
  forgetOpQuestions()
  const { dollar, files } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.began(dollar)
  await m.typed(dollar, 'dis-moi combien de lignes fait le README')
  const id = idOf(await m.call(dollar, { action: 'open' }))
  expect(await m.step(dollar, '')).toMatchObject({ answer: '' })
  await m.call(dollar, { action: 'answer', id })
  await m.step(dollar, 'Le README fait 7 lignes.')
  await m.step(dollar, 'Rien d\'autre à faire.')
  await m.ended(dollar, { reason: 'answer', answer: 'Rien d\'autre à faire.' })
  expect(stored(files)[0]?.answer?.text).toBe('Le README fait 7 lignes.\n\nRien d\'autre à faire.')
})

test('answer with a text records it at once; an unknown, foreign or closed question is refused', async () => {
  forgetOpQuestions()
  const files = new Map<string, string>()
  const mine = world({ name: 'Orch: billing', files })
  const m = mounted()
  await m.typed(mine.dollar, 'and the deploy?')
  const id = idOf(await m.call(mine.dollar, { action: 'open' }))
  expect((await m.call(mine.dollar, { action: 'answer', id: 'oq-nobody-1-0000', text: 'x' })).isError).toBe(true)
  const other = world({ name: 'Orch: other', session: 's-other', files })
  const foreign = await m.call(other.dollar, { action: 'answer', id, text: 'not mine' })
  expect(foreign.isError).toBe(true)
  expect(String(foreign.result)).toContain('Orch: billing')
  expect((await m.call(mine.dollar, { action: 'answer', id, text: 'Deployed at 10:02.' })).isError).toBe(undefined)
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'Deployed at 10:02.', from: 'text' } })
  const closed = await m.call(mine.dollar, { action: 'answer', id, text: 'again' })
  expect(closed.isError).toBe(true)
  expect(String(closed.result)).toContain('already answered')
  // The next session of the same name closes what its predecessor left open.
  await m.typed(mine.dollar, 'and the backup?')
  const left = idOf(await m.call(mine.dollar, { action: 'open' }))
  const successor = world({ name: 'Orch: billing [a1b2c3]', session: 's-next', files })
  expect((await m.call(successor.dollar, { action: 'answer', id: left, text: 'Backed up.' })).isError).toBe(undefined)
})

test('withdraw needs its reason and keeps it; a subagent is refused every action', async () => {
  forgetOpQuestions()
  const { dollar, files } = world({ name: 'Work: fix-login' })
  const m = mounted()
  await m.typed(dollar, 'go on')
  const id = idOf(await m.call(dollar, { action: 'open' }))
  expect((await m.call(dollar, { action: 'withdraw', id })).isError).toBe(true)
  expect((await m.call(dollar, { action: 'withdraw', id, reason: 'an order, no question' })).isError).toBe(undefined)
  expect(stored(files)[0]).toMatchObject({ status: 'withdrawn', withdrawn: { reason: 'an order, no question' } })
  expect((await m.call(dollar, { action: 'open', agentId: 'sub-1' })).isError).toBe(true)
})

test('two sessions opening at once lose no line of the month\'s file', async () => {
  forgetOpQuestions()
  const files = new Map<string, string>()
  const a = world({ name: 'Orch: one', session: 's-a', files })
  const b = world({ name: 'Orch: two', session: 's-b', files })
  const m = mounted()
  await m.typed(a.dollar, 'question one')
  await m.typed(b.dollar, 'question two')
  await Promise.all([m.call(a.dollar, { action: 'open' }), m.call(b.dollar, { action: 'open' })])
  expect(stored(files).map(entry => entry.words).sort()).toEqual(['question one', 'question two'])
})

test('the tool is registered in every main session with its text, its fields flat', async () => {
  forgetOpQuestions()
  const registered: ToolSpec[] = []
  await mounted().start(world({ name: 'Work: fix-login' }).dollar, registered)
  expect(registered.map(spec => [spec.name, spec.description, spec.isDeferred])).toEqual([[OPQ_TOOL, OPQ_DESCRIPTION, false]])
})

test('the format reads back what it writes, skips what is none, and names the months', () => {
  expect(monthFile('/d', '2026-12-03T08:51:04Z')).toBe(`/d/${OPQ_DIR}/2026-12.jsonl`)
  expect(previousMonth('2026-01-10T00:00:00Z')).toBe('2025-12-01T00:00:00Z')
  expect(excerptIn('Why  did CI\nfail?', 'why did ci fail')).toBe(true)
  expect(excerptIn('anything', '  ')).toBe(false)
  expect(keptWords('x'.repeat(OPQ_WORDS_MAX + 5))).toContain('[… 5 characters cut]')
  expect(parseOpQuestion('{"v":1,"id":"x"}')).toBe(undefined)
  expect(parseOpQuestion('not json')).toBe(undefined)
  expect(orchestrationFor('coordinator', 'Coord: general', null)).toBe(null)
})

// --- his words last as long as the turn that takes them ---------------------------------------

test('his prompt is spent at the end of the turn it started: a turn a module wake starts later is refused « no words of his started this turn »', async () => {
  forgetOpQuestions()
  const { dollar, files, at } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, 'combien de lignes fait le README')
  await m.began(dollar, { turnId: 't-his' })
  expect((await m.call(dollar, { action: 'open' })).isError).toBe(undefined)
  await m.ended(dollar, { reason: 'answer', answer: 'Sept.', turnId: 't-his' })
  at('2026-12-03T11:00:00Z')
  await m.typed(dollar, '[module] a pull request merged', { origin: { kind: 'plugin' } })
  await m.began(dollar, { turnId: 't-woken' })
  const refused = await m.call(dollar, { action: 'open' })
  expect(refused.isError).toBe(true)
  expect(String(refused.result)).toContain('No words of his started this turn')
  expect(stored(files).length).toBe(1)
})

test('a prompt typed over a running turn is that turn\'s: opened there, refused in the woken turn after it', async () => {
  forgetOpQuestions()
  const { dollar, files, at } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, '[module] a pull request merged', { origin: { kind: 'plugin' } })
  await m.began(dollar, { turnId: 't-woken' })
  at('2026-12-03T09:10:00Z')
  // The host names the running turn on a prompt typed over it, and hands it to that turn.
  await m.typed(dollar, 'où en est la PR 840', { turnId: 't-woken' })
  // A queued message's turn may start before the running one's end has run: his prompt stays the running turn's.
  await m.began(dollar, { turnId: 't-next' })
  expect((await m.call(dollar, { action: 'open' })).isError).toBe(undefined)
  expect(stored(files).map(entry => [entry.words, entry.at])).toEqual([['où en est la PR 840', '2026-12-03T09:10:00.000Z']])
  await m.ended(dollar, { reason: 'answer', answer: 'x', turnId: 't-woken' })
  expect((await m.call(dollar, { action: 'open' })).isError).toBe(true)
})

test('a prompt typed at rest waits for the turn that starts next; an aborted turn spends it too', async () => {
  forgetOpQuestions()
  const { dollar } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, 'and the deploy')
  await m.ended(dollar, { reason: 'answer', answer: 'x', turnId: 't-before' })
  await m.began(dollar, { turnId: 't-his' })
  expect((await m.call(dollar, { action: 'open' })).isError).toBe(undefined)
  await m.ended(dollar, { reason: 'aborted', isAborted: true, turnId: 't-his' })
  await m.began(dollar, { turnId: 't-woken' })
  expect((await m.call(dollar, { action: 'open' })).isError).toBe(true)
})

test('answer\'s result tells an interrupted turn to call answer again in the next one', async () => {
  forgetOpQuestions()
  const { dollar } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, 'combien de lignes')
  const id = idOf(await m.call(dollar, { action: 'open' }))
  expect(String((await m.call(dollar, { action: 'answer', id })).result)).toContain('call answer again in the next turn')
})

// --- his store, read and written ---------------------------------------------------------------

test('a question opened months ago is still answered: its month is read from its id', async () => {
  forgetOpQuestions()
  const { dollar, files, at } = world({ name: 'Orch: billing' })
  const m = mounted()
  at('2026-11-30T23:58:00Z')
  await m.typed(dollar, 'and the backup')
  at('2026-11-30T23:59:00Z')
  const id = idOf(await m.call(dollar, { action: 'open' }))
  at('2027-02-02T10:00:00Z')
  expect((await m.call(dollar, { action: 'answer', id, text: 'Backed up.' })).isError).toBe(undefined)
  expect(stored(files, '2026-11')[0]).toMatchObject({ status: 'answered', answer: { text: 'Backed up.' } })
})

test('a store that cannot be read is said and logged, never taken for « no question »', async () => {
  forgetOpQuestions()
  const { dollar, logs } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.typed(dollar, 'and the deploy')
  const id = idOf(await m.call(dollar, { action: 'open' }))
  const blind = { ...dollar, fs: { ...dollar.fs, read: async (p: string) => (p.includes(`/${OPQ_DIR}/`) ? Promise.reject(new Error('EACCES: permission denied')) : dollar.fs.read(p)) } } as World
  for (const call of [{ action: 'answer', id }, { action: 'answer', id, text: 'x' }, { action: 'withdraw', id, reason: 'r' }]) {
    const out = await m.call(blind, call)
    expect(out.isError).toBe(true)
    expect(String(out.result)).toContain('his store was not read (EACCES')
    expect(String(out.result)).not.toContain('no question')
  }
  expect(logs.some(line => line.includes('op-question') && line.includes('not read: EACCES'))).toBe(true)
})

test('open over a month it cannot read writes nothing and says why: its three questions stay', async () => {
  forgetOpQuestions()
  const { dollar, files } = world({ name: 'Orch: billing' })
  const m = mounted()
  for (const words of ['one', 'two', 'three']) {
    await m.typed(dollar, words)
    await m.call(dollar, { action: 'open' })
  }
  const blind = { ...dollar, fs: { ...dollar.fs, read: async (p: string) => (p.includes(`/${OPQ_DIR}/`) ? Promise.reject(new Error('EFBIG: file too large')) : dollar.fs.read(p)) } } as World
  await m.typed(blind, 'four')
  const out = await m.call(blind, { action: 'open' })
  expect(out.isError).toBe(true)
  expect(String(out.result)).toContain('his store was not written (EFBIG')
  expect(stored(files).map(entry => entry.words)).toEqual(['one', 'two', 'three'])
})

test('one answer the turn fails to write is logged by its id, and the turn\'s other answers are still written', async () => {
  forgetOpQuestions()
  const { dollar, files, logs, at } = world({ name: 'Orch: billing' })
  const m = mounted()
  at('2026-11-30T23:58:00Z')
  await m.typed(dollar, 'first question')
  const first = idOf(await m.call(dollar, { action: 'open' }))
  await m.ended(dollar, { reason: 'answer', answer: 'later' })
  at('2026-12-03T09:00:00Z')
  await m.typed(dollar, 'second question')
  const second = idOf(await m.call(dollar, { action: 'open' }))
  await m.call(dollar, { action: 'answer', id: first })
  await m.call(dollar, { action: 'answer', id: second })
  const failing = { ...dollar, fs: { ...dollar.fs, write: async (p: string, text: string) => { if (p.includes('2026-11')) throw new Error('ENOSPC'); return dollar.fs.write(p, text) } } } as World
  await m.ended(failing, { reason: 'answer', answer: 'Both answered.' })
  expect(stored(files, '2026-11')[0]?.status).toBe('open')
  expect(stored(files)[0]).toMatchObject({ id: second, status: 'answered', answer: { text: 'Both answered.' } })
  expect(logs.some(line => line.includes(`answer of ${first} not recorded: `) && line.includes('ENOSPC'))).toBe(true)
})

// --- the step hook, as the module registers it ---------------------------------------------------

test('the module registers the step hook, and the answer recorded is the text that hook kept', async () => {
  forgetOpQuestions()
  const steps = capture(registerModule as (on: On<World>) => void).filter(hook => (hook.event as string) === 'turn.step')
  expect(steps.map(hook => hook.handler)).toEqual([keepStepText])
  const step = steps[0]!.handler as unknown as typeof keepStepText
  const { dollar, files } = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.began(dollar)
  await m.typed(dollar, 'combien de lignes fait le README')
  const id = idOf(await m.call(dollar, { action: 'open' }))
  await m.call(dollar, { action: 'answer', id })
  const stream = step(dollar, { turnId: 't' }, async function* () { yield { kind: 'text' }; return { turnId: 't', index: 0, answer: 'Le README fait 7 lignes.', toolUses: [] } })
  while ((await stream.next()).done !== true) { /* the response passes on */ }
  await m.ended(dollar, { reason: 'answer', answer: 'Attente déclarée.' })
  expect(stored(files)[0]?.answer?.text).toBe('Le README fait 7 lignes.')
})
