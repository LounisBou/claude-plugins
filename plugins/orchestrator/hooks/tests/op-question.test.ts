// hooks/tests/op-question.test.ts
// The operator's own questions over a faked $: his command writes his words in his store and hands
// them to the session, and the visible text of the turn that takes them is recorded as the answer.
import { expect, test } from 'claude-code/testing'
import { FIRST_WORD, QUESTION_COMMAND, forgetOpQuestions, hisQuestion, keepStepText, questionPrompt, register as registerOpQuestion } from '../op-question.ts'
import { OPQ_DIR, headOf, keptWords, monthFile, opQuestionsOf, orchestrationFor, parseOpQuestion, previousMonth, OPQ_WORDS_MAX, type OpQuestion } from '../op-question-format.ts'
import { register as registerModule } from '../register.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { CommandSpec, Events, Host, Next, Noun, On } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/opq-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const STORE = `${MODULE}/${OPQ_DIR}`
const TYPED_AT = Date.parse('2026-12-03T08:51:04Z')

const row = (name: string | null) =>
  JSON.stringify({ role: null, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: '2026-12-03T08:00:00.000Z' })

type Options = { name?: string | null; session?: string; env?: Record<string, string>; files?: Map<string, string>; submit?: (text: string) => unknown }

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
  const submitted: string[] = []
  const held = {
    ...dollar,
    prompt: { submit: async ({ text }: { text: string }) => { submitted.push(text); return options.submit?.(text) } },
  } as World
  return { dollar: held, files, logs, submitted, at: (iso: string) => { now = Date.parse(iso) } }
}

function mounted() {
  const hooks = capture(registerOpQuestion as (on: On<World>) => void)
  const next = async (x: unknown) => x
  return {
    start: (dollar: World, registered: CommandSpec[] = []) => hookOf(hooks, 'session.start', {}).handler({ ...dollar, command: { ...dollar.command, register: async (spec: CommandSpec) => { registered.push(spec) } } }, { cwd: '/w' }, next as Next<Events['session.start']>),
    startAs: (dollar: World) => hookOf(hooks, 'session.start', {}).handler(dollar, { cwd: '/w' }, next as Next<Events['session.start']>),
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
    asks: async (dollar: World, args: string) =>
      String((await hookOf(hooks, 'command.run', { command: QUESTION_COMMAND }).handler(dollar, { command: QUESTION_COMMAND, args }, next as Next<Events['command.run']>) as { text?: unknown }).text),
  }
}

/** The module started in `dollar`'s session, its command registered. */
async function started(dollar: World) {
  const m = mounted()
  await m.start(dollar)
  return m
}

const stored = (files: Map<string, string>, month = '2026-12'): OpQuestion[] => opQuestionsOf(files.get(`${STORE}/${month}.jsonl`))
const idOf = (text: string): string => /(oq-[A-Za-z0-9_-]+)/.exec(text)?.[1] ?? ''
/** The prompt the module handed the session, as its turn takes it. */
const taken = (m: ReturnType<typeof mounted>, dollar: World, text: string, over: Record<string, unknown> = {}) => m.typed(dollar, text, { origin: { kind: 'plugin', name: 'orchestrator' }, ...over })

test('his command writes his words as he typed them, with the instant, for every role, and hands them to the session', async () => {
  const cases: [string | null, string | null, Record<string, string>, string | null][] = [
    ['Orch: billing [a1b2c3]', 'orchestrator', {}, 'Orch: billing'],
    ['Audit: billing 3', 'auditor', {}, 'Orch: billing'],
    ['Coord: general', 'coordinator', {}, null],
    ['Work: fix-login', 'worker', { ORCHESTRATOR_REPORTS_TO: 'Orch: billing [a1b2c3]' }, 'Orch: billing'],
    [null, null, {}, null],
  ]
  for (const [name, role, env, orchestration] of cases) {
    forgetOpQuestions()
    const { dollar, files, submitted } = world({ name, env })
    const m = await started(dollar)
    const said = await m.asks(dollar, '  dis-moi  combien de lignes\nfait le README  ')
    const words = 'dis-moi  combien de lignes\nfait le README'
    const [entry] = stored(files)
    expect(entry).toMatchObject({ id: idOf(said), at: '2026-12-03T08:51:04.000Z', words, excerpt: null, session: 's-me', name, role, orchestration, machine: 'box-1', opened_at: '2026-12-03T08:51:04.000Z', status: 'open', answer: null, withdrawn: null })
    expect(said).toContain('« Réponses »')
    expect(submitted).toEqual([questionPrompt(entry!.id, words)])
  }
})

test('the command with no words writes nothing, hands nothing over and says how it is typed', async () => {
  forgetOpQuestions()
  const { dollar, files, submitted } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  expect(await m.asks(dollar, '   ')).toContain(`/${QUESTION_COMMAND} <votre question>`)
  expect(files.has(`${STORE}/2026-12.jsonl`)).toBe(false)
  expect(submitted).toEqual([])
})

test('the command is registered in every main session, and one another plugin took is left to it', async () => {
  forgetOpQuestions()
  const registered: CommandSpec[] = []
  const { dollar } = world({ name: 'Work: fix-login' })
  await mounted().start(dollar, registered)
  expect(registered.map(spec => [spec.name, spec.argumentHint])).toEqual([[QUESTION_COMMAND, '<question>']])
  forgetOpQuestions()
  const other = world({ name: 'Orch: billing' })
  const m = mounted()
  await m.startAs({ ...other.dollar, command: { ...other.dollar.command, register: async () => { throw new Error('name taken') } } } as World)
  expect(await m.asks(other.dollar, 'combien ?')).toBe('undefined')
  expect(other.submitted).toEqual([])
})

test('a prompt he types carries the first-word rule for a role other than a worker\'s, and nothing else; a peer\'s, a command\'s or a session with no role carries nothing', async () => {
  forgetOpQuestions()
  const { dollar } = world({ name: 'Orch: billing' })
  const m = mounted()
  expect(await m.typed(dollar, 'go on', { context: ['kept'] })).toMatchObject({ text: 'go on', context: ['kept', FIRST_WORD] })
  expect(await m.typed(dollar, 'a peer', { origin: { kind: 'peer' } })).not.toHaveProperty('context')
  expect(await m.typed(dollar, '/x', { command: { name: 'x' } })).not.toHaveProperty('context')
  expect(await mounted().typed(world({ name: 'Audit: billing' }).dollar, 'go on')).toMatchObject({ context: [FIRST_WORD] })
  expect(await mounted().typed(world({ name: 'Work: billing' }).dollar, 'go on')).not.toHaveProperty('context')
  expect(await mounted().typed(world({ name: 'fable fix' }).dollar, 'go on', { context: ['kept'] })).toMatchObject({ context: ['kept'] })
})

test('asked at rest, the turn that takes the prompt answers: its text is recorded exactly; an interrupted turn leaves it open', async () => {
  forgetOpQuestions()
  const { dollar, files, submitted, logs, at } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  const id = idOf(await m.asks(dollar, 'combien de lignes fait le README'))
  await taken(m, dollar, submitted[0]!)
  await m.began(dollar)
  await m.ended(dollar, { reason: 'aborted', answer: 'coupé' })
  expect(stored(files)[0]?.status).toBe('open')
  expect(logs.some(line => line.includes(`${id} left open`))).toBe(true)
  // The next turn is another prompt's: it answers nothing of his.
  await m.began(dollar)
  await m.ended(dollar, { reason: 'answer', answer: 'autre chose' })
  expect(stored(files)[0]?.status).toBe('open')
  const second = idOf(await m.asks(dollar, 'et le CHANGELOG ?'))
  await taken(m, dollar, submitted[1]!)
  await m.began(dollar)
  at('2026-12-03T08:53:00Z')
  await m.ended(dollar, { reason: 'answer', answer: '  Douze lignes.\n' })
  expect(stored(files).find(entry => entry.id === second)).toMatchObject({ status: 'answered', answer: { text: '  Douze lignes.\n', at: '2026-12-03T08:53:00.000Z', from: 'message' } })
})

test('the answer is every text the turn showed him, its steps joined, not only the line after its declared wait', async () => {
  forgetOpQuestions()
  const { dollar, files, submitted } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  await m.asks(dollar, 'combien de lignes fait le README')
  await taken(m, dollar, submitted[0]!)
  await m.began(dollar)
  await m.step(dollar, 'Je compte.')
  await m.step(dollar, 'Le README fait 7 lignes.')
  await m.step(dollar, '   ')
  await m.ended(dollar, { reason: 'answer', answer: 'Attente déclarée.' })
  expect(stored(files)[0]?.answer).toMatchObject({ text: 'Je compte.\n\nLe README fait 7 lignes.', head: 'Je compte.\n\n'.length })
})

test('the answer names where its longest step begins, the step to read first; an answer that begins with it names nothing', () => {
  expect(headOf(['Je vérifie.', 'La réponse, longue de plusieurs lignes.', 'J\'attends la suite.'])).toBe('Je vérifie.\n\n'.length)
  expect(headOf(['La réponse, longue de plusieurs lignes.', 'J\'attends.'])).toBe(0)
  expect(headOf(['abc', 'def'])).toBe(5)
  expect(headOf([])).toBe(0)
  const line = (answer: object | null) => JSON.stringify({ v: 1, id: 'oq-1', at: '2026-12-03T08:51:04.000Z', words: 'w ?', excerpt: null, session: 's', name: null, role: null, orchestration: null, machine: 'm', opened_at: '2026-12-03T08:51:04.000Z', status: 'answered', answer, withdrawn: null })
  const answer = { text: 'Je vérifie.\n\nLa réponse.', at: '2026-12-03T08:53:00.000Z', from: 'message' }
  expect(parseOpQuestion(line({ ...answer, head: 13 }))?.answer?.head).toBe(13)
  // What was said so far belongs to an open question alone, and one that is no text with its instant is dropped.
  const open = (over: object) => JSON.stringify({ ...JSON.parse(line(null)) as object, status: 'open', ...over })
  expect(parseOpQuestion(open({ said: { text: 'Je regarde.', at: '2026-12-03T08:52:00.000Z' } }))?.said).toEqual({ text: 'Je regarde.', at: '2026-12-03T08:52:00.000Z' })
  expect(parseOpQuestion(open({ said: { text: 'Je regarde.' } }))).toMatchObject({ status: 'open' })
  expect(parseOpQuestion(open({ said: { text: 'Je regarde.' } }))?.said).toBeUndefined()
  expect(parseOpQuestion(line(answer).replace('"withdrawn":null', '"withdrawn":null,"said":{"text":"x","at":"2026-12-03T08:52:00.000Z"}'))?.said).toBeUndefined()
  // A head that points nowhere in the text is none, and the line is still read.
  for (const head of [0, -1, 1.5, 99, '13']) expect(parseOpQuestion(line({ ...answer, head }))?.answer, String(head)).toEqual(answer)
})

test('asked over a running turn, the prompt is that turn\'s, named by the host or not; a turn that ran before the prompt was taken answers nothing', async () => {
  for (const over of [{ turnId: 'turn-running' }, {}]) {
    forgetOpQuestions()
    const { dollar, files, submitted } = world({ name: 'Orch: billing' })
    const m = await started(dollar)
    await m.began(dollar)
    await m.asks(dollar, 'où en est la PR 840')
    await taken(m, dollar, submitted[0]!, over)
    await m.ended(dollar, { reason: 'answer', answer: 'Fusionnée.' })
    expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'Fusionnée.' } })
  }
  forgetOpQuestions()
  const { dollar, files, submitted } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  await m.began(dollar)
  await m.asks(dollar, 'où en est la PR 840')
  // The host keeps the prompt for after the running turn: that turn ends, the next one takes it.
  await m.ended(dollar, { reason: 'answer', answer: 'Sans rapport.' })
  expect(stored(files)[0]?.status).toBe('open')
  await taken(m, dollar, submitted[0]!)
  await m.began(dollar)
  await m.ended(dollar, { reason: 'answer', answer: 'Fusionnée.' })
  expect(stored(files)[0]?.answer?.text).toBe('Fusionnée.')
})

test('a subagent\'s prompt, turn and step are none of the session\'s: they take and answer nothing', async () => {
  forgetOpQuestions()
  const { dollar, files, submitted } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  await m.asks(dollar, 'combien ?')
  await taken(m, dollar, submitted[0]!, { agentId: 'a-1' })
  await m.began(dollar, { agentId: 'a-1' })
  await m.ended(dollar, { agentId: 'a-1', reason: 'answer', answer: 'du sous-agent' })
  expect(stored(files)[0]?.status).toBe('open')
})

test('a prompt the host drops or cannot take withdraws the question with the reason, and he is told to type it again', async () => {
  for (const submit of [() => ({ drop: 'the session is closing' }), () => { throw new Error('no session') }]) {
    forgetOpQuestions()
    const { dollar, files, logs } = world({ name: 'Orch: billing', submit })
    const m = await started(dollar)
    const said = await m.asks(dollar, 'combien ?')
    expect(said).toContain('retapez-la')
    expect(stored(files)[0]).toMatchObject({ status: 'withdrawn', answer: null })
    expect(stored(files)[0]?.withdrawn?.reason).toContain('not handed to the session')
    expect(logs.some(line => line.includes('not handed to the session'))).toBe(true)
    // No later turn answers it.
    await m.began(dollar)
    await m.ended(dollar, { reason: 'answer', answer: 'autre chose' })
    expect(stored(files)[0]?.status).toBe('withdrawn')
  }
})

test('a store that cannot be written keeps nothing, hands nothing to the session and says why', async () => {
  forgetOpQuestions()
  const { dollar, files, logs, submitted } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  const failing = { ...dollar, fs: { ...dollar.fs, write: async () => { throw new Error('ENOSPC') } } } as World
  const said = await m.asks(failing, 'combien ?')
  expect(said).toContain('Question non gardée')
  expect(said).toContain('ENOSPC')
  expect(stored(files)).toEqual([])
  expect(submitted).toEqual([])
  expect(logs.some(line => line.includes('not kept: ') && line.includes('ENOSPC'))).toBe(true)
})

test('two sessions asking at once lose no line of the month\'s file', async () => {
  forgetOpQuestions()
  const files = new Map<string, string>()
  const a = world({ name: 'Orch: billing', session: 's-a', files })
  const b = world({ name: 'Orch: stock', session: 's-b', files })
  const [ma, mb] = [await started(a.dollar), await started(b.dollar)]
  await Promise.all([ma.asks(a.dollar, 'question de a'), mb.asks(b.dollar, 'question de b')])
  expect(stored(files).map(entry => entry.words).sort()).toEqual(['question de a', 'question de b'])
})

test('one answer the turn fails to write is logged by its id, and the turn\'s other answers are still written', async () => {
  forgetOpQuestions()
  const { dollar, files, logs, submitted, at } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  at('2026-11-30T23:58:00Z')
  const first = idOf(await m.asks(dollar, 'first question'))
  at('2026-12-03T09:00:00Z')
  const second = idOf(await m.asks(dollar, 'second question'))
  await taken(m, dollar, submitted[0]!)
  await taken(m, dollar, submitted[1]!)
  await m.began(dollar)
  const failing = { ...dollar, fs: { ...dollar.fs, write: async (p: string, text: string) => { if (p.includes('2026-11')) throw new Error('ENOSPC'); return dollar.fs.write(p, text) } } } as World
  await m.ended(failing, { reason: 'answer', answer: 'Both answered.' })
  expect(stored(files, '2026-11')[0]?.status).toBe('open')
  expect(stored(files)[0]).toMatchObject({ id: second, status: 'answered', answer: { text: 'Both answered.' } })
  expect(logs.some(line => line.includes(`answer of ${first} not recorded: `) && line.includes('ENOSPC'))).toBe(true)
})

test('the format reads back what it writes, skips what is none, and names the months', () => {
  expect(monthFile('/d', '2026-12-03T08:51:04Z')).toBe(`/d/${OPQ_DIR}/2026-12.jsonl`)
  expect(previousMonth('2026-01-10T00:00:00Z')).toBe('2025-12-01T00:00:00Z')
  expect(keptWords('x'.repeat(OPQ_WORDS_MAX + 5))).toContain('[… 5 characters cut]')
  expect(parseOpQuestion('{"v":1,"id":"x"}')).toBe(undefined)
  expect(parseOpQuestion('not json')).toBe(undefined)
  expect(orchestrationFor('coordinator', 'Coord: general', null)).toBe(null)
})

// --- the step hook, as the module registers it ---------------------------------------------------

test('the module registers the step hook, and the answer recorded is the text that hook kept', async () => {
  forgetOpQuestions()
  const steps = capture(registerModule as (on: On<World>) => void).filter(hook => (hook.event as string) === 'turn.step')
  expect(steps.map(hook => hook.handler)).toEqual([keepStepText])
  const step = steps[0]!.handler as unknown as typeof keepStepText
  const { dollar, files, submitted } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  await m.asks(dollar, 'combien de lignes fait le README')
  await taken(m, dollar, submitted[0]!)
  await m.began(dollar)
  const stream = step(dollar, { turnId: 't' }, async function* () { yield { kind: 'text' }; return { turnId: 't', index: 0, answer: 'Le README fait 7 lignes.', toolUses: [] } })
  while ((await stream.next()).done !== true) { /* the response passes on */ }
  await m.ended(dollar, { reason: 'answer', answer: 'Attente déclarée.' })
  expect(stored(files)[0]?.answer?.text).toBe('Le README fait 7 lignes.')
})

test('a message he types carries a question when his own words hold a question mark, what he pasted set aside', () => {
  for (const text of [
    'est que les successions sont de plus en plus rapide ? J\'en ai l\'impression',
    'Dans tes instructions, répondre à mes questions, c\'est facultatif?',
    '"Fusions et essais non portés jusqu’ici : IznoServer, mini-tech2." ça veut dire quoi ?',
    'tu fais quoi ?\n<pasted_content id="1">log</pasted_content id="1">',
    '« on fusionne ? »',
    // Dictated, with no mark: a sentence that opens on a question's words.
    'Pourquoi taper implement review ouvre des onglets en dehors, en plus de serveur tmux. Parce que les agents sont pas dedans',
    'et qui passent jamais en ready. Est-ce que tu peux prévenir tous les agents',
    'c\'est quoi la boite autre compte je vois pas de boite autre compte',
    'Bon.\nqu’est-ce qui ouvre les onglets de review là',
  ]) expect(hisQuestion(text), text).toBe(true)
  for (const text of [
    'continu', 'vas-y, fusionne', '?', 'pourquoi',
    'Quand tu auras tout fini tes tâches, tu feras un tour des plugins',
    'C\'est un défaut grave ! Qui fait perdre beaucoup de temps',
    'je ne sais pas pourquoi il est à l\'arrêt, relance-le',
    '<pasted_content id="1">Pourquoi ça échoue</pasted_content id="1"> corrige',
    '<pasted_content id="1">why did it fail?</pasted_content id="1">',
    'regarde https://example.com/search?q=1 et corrige',
    'corrige `a ? b : c` dans ce fichier',
    '```\nwhat?\n```\ncorrige ça',
    '[Image #3]',
  ]) expect(hisQuestion(text), text).toBe(false)
})

test('a question he types is kept by the module, the session told nothing, and the turn that takes it answers', async () => {
  forgetOpQuestions()
  const { dollar, files, submitted, at } = world({ name: null })
  const m = await started(dollar)
  // Not a question: nothing is kept.
  await m.typed(dollar, 'continu')
  await m.began(dollar)
  await m.ended(dollar, { reason: 'answer', answer: 'Je continue.' })
  expect(stored(files)).toEqual([])
  // A question, typed at rest: kept with his words, answered by the next turn's visible text.
  const out = await m.typed(dollar, 'ça veut dire quoi ?') as { context?: unknown }
  expect(out.context).toBeUndefined()
  expect(submitted).toEqual([])
  expect(stored(files)).toMatchObject([{ words: 'ça veut dire quoi ?', status: 'open', session: 's-me', name: null }])
  await m.began(dollar)
  await m.step(dollar, 'Cela veut dire ceci.')
  at('2026-12-03T08:53:00Z')
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'Cela veut dire ceci.', at: '2026-12-03T08:53:00.000Z', from: 'message' } })
  // A peer's message and a command's prompt are not his words.
  await m.typed(dollar, 'tu es là ?', { origin: { kind: 'peer' } })
  await m.typed(dollar, 'tu es là ?', { command: 'x' })
  expect(stored(files).length).toBe(1)
})

test('a question he types over a running turn is answered by what the turn says from there on', async () => {
  forgetOpQuestions()
  const { dollar, files } = world({ name: 'Orch: billing' })
  const m = await started(dollar)
  await m.began(dollar)
  await m.step(dollar, 'Je lance les tests.')
  await m.typed(dollar, 'pourquoi tu es à l\'arrêt ?')
  await m.step(dollar, 'Je ne le suis pas : la suite tourne.')
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'Je ne le suis pas : la suite tourne.' } })
})

test('what the turn says to a question is written on it at each step, while it is open; the answer replaces it at the turn\'s end', async () => {
  forgetOpQuestions()
  const { dollar, files, logs, at } = world({ name: null })
  const m = await started(dollar)
  await m.began(dollar)
  await m.step(dollar, 'Je lance les tests.')
  await m.typed(dollar, 'tu as besoin d\'un agent de plus ?')
  // Nothing said since his question: the open question holds nothing yet.
  expect(stored(files)[0]).toEqual({ ...stored(files)[0]!, status: 'open' })
  expect(stored(files)[0]?.said).toBeUndefined()
  at('2026-12-03T08:52:00Z')
  await m.step(dollar, 'Le contrôle tourne.')
  expect(stored(files)[0]).toMatchObject({ status: 'open', answer: null, said: { text: 'Le contrôle tourne.', at: '2026-12-03T08:52:00.000Z' } })
  await m.step(dollar, 'Renfort : oui, un agent est lancé sur le sujet.')
  expect(stored(files)[0]).toMatchObject({ status: 'open', said: { text: 'Le contrôle tourne.\n\nRenfort : oui, un agent est lancé sur le sujet.', head: 'Le contrôle tourne.\n\n'.length } })
  // A turn cut there leaves what was said on the open question; the turn that answers replaces it.
  await m.ended(dollar, { reason: 'aborted' })
  expect(stored(files)[0]).toMatchObject({ status: 'open', said: { text: 'Le contrôle tourne.\n\nRenfort : oui, un agent est lancé sur le sujet.' } })
  await m.began(dollar)
  await m.step(dollar, 'Il rend sa PR.')
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'Le contrôle tourne.\n\nRenfort : oui, un agent est lancé sur le sujet.\n\nIl rend sa PR.' } })
  expect(stored(files)[0]?.said).toBeUndefined()
  // A step whose text cannot be written is one log line, and the turn's answer is still recorded.
  await m.typed(dollar, 'et ensuite ?')
  await m.began(dollar)
  const failing = { ...dollar, fs: { ...dollar.fs, write: async () => { throw new Error('ENOSPC') } } } as World
  await m.step(failing, 'Ensuite, la relecture.')
  expect(logs.some(line => line.includes(`said to ${stored(files)[1]!.id} not kept: `) && line.includes('ENOSPC'))).toBe(true)
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files)[1]).toMatchObject({ status: 'answered', answer: { text: 'Ensuite, la relecture.' } })
})

test('a question he types is never withdrawn by a turn\'s end: a turn cut after lines said on the way hands it on, and the turn that answers records the whole', async () => {
  forgetOpQuestions()
  const { dollar, files, logs } = world({ name: null })
  const m = await started(dollar)
  // His questions over a running turn, each met by a line said on the way; then a message the host cuts the turn for.
  await m.began(dollar)
  await m.step(dollar, 'Je regarde comment cette PR a été ouverte.')
  await m.typed(dollar, 'comment on peut faire pour que ça ne soit plus possible ?')
  await m.step(dollar, 'Je réponds à votre question en fin de tour.')
  await m.typed(dollar, 'qu\'est-ce qui ouvre les onglets de review là ?')
  await m.typed(dollar, 'tu peux ouvrir d\'autres agents pour t\'aider')
  await m.ended(dollar, { reason: 'aborted' })
  expect(stored(files)).toMatchObject([{ status: 'open', withdrawn: null }, { status: 'open', withdrawn: null }])
  expect(logs.some(line => line.includes(`${stored(files)[0]!.id} handed to the next turn, ${stored(files)[1]!.id} handed to the next turn`))).toBe(true)
  // The turn started again is cut too, then one answers: each question holds what was said since he typed it.
  await m.began(dollar)
  await m.step(dollar, 'Je lis le journal.')
  await m.ended(dollar, { reason: 'aborted' })
  await m.began(dollar)
  await m.step(dollar, 'Les deux onglets ont été ouverts par la commande.')
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files)).toMatchObject([
    { status: 'answered', answer: { text: 'Je réponds à votre question en fin de tour.\n\nJe lis le journal.\n\nLes deux onglets ont été ouverts par la commande.' } },
    { status: 'answered', answer: { text: 'Je lis le journal.\n\nLes deux onglets ont été ouverts par la commande.' } },
  ])
  // Typed after the turn's last word: that turn ends on an answer that is not its own, and the next one answers it.
  await m.began(dollar)
  await m.step(dollar, 'Terminé.')
  await m.typed(dollar, 'et la suite ?')
  await m.ended(dollar, { reason: 'answer', answer: 'Terminé.' })
  expect(stored(files)[2]).toMatchObject({ status: 'open', withdrawn: null })
  await m.began(dollar)
  await m.step(dollar, 'La suite est la relecture.')
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files)[2]).toMatchObject({ status: 'answered', answer: { text: 'La suite est la relecture.' } })
})

test('a question whose turn the host cuts before a word, for the message he sends next, is answered by the turn started again', async () => {
  forgetOpQuestions()
  const { dollar, files, logs } = world({ name: null })
  const m = await started(dollar)
  // His question, then a link sent a second later: the host cuts the turn just begun and starts it again with both.
  await m.typed(dollar, 'comment on fait respecter ces normes ?')
  await m.began(dollar)
  await m.typed(dollar, 'https://github.com/o/n/pull/2091')
  await m.ended(dollar, { reason: 'aborted' })
  expect(stored(files)).toMatchObject([{ status: 'open' }])
  expect(logs.some(line => line.includes(`${stored(files)[0]!.id} handed to the next turn`))).toBe(true)
  await m.began(dollar)
  await m.step(dollar, 'Par le même contrôle, à la porte.')
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'Par le même contrôle, à la porte.' } })
  // The same cut, and a turn whose start the module did not hear: what waited is owed by the turn that ends.
  await m.typed(dollar, 'et sans début de tour ?')
  await m.began(dollar)
  await m.ended(dollar, { reason: 'aborted' })
  await m.typed(dollar, 'et une seconde ?')
  await m.step(dollar, 'Les deux sont répondues ici.')
  await m.ended(dollar, { reason: 'answer', answer: 'fin' })
  expect(stored(files).slice(1)).toMatchObject([{ status: 'answered', answer: { text: 'Les deux sont répondues ici.' } }, { status: 'answered', answer: { text: 'Les deux sont répondues ici.' } }])
})

test('the prompt the launcher typed to start a session is a brief, not a question of his; what he types there afterwards is', async () => {
  forgetOpQuestions()
  const brief = '# billing — row 12\n\nWhy does the total differ? Find out, then open one pull request.'
  const { dollar, files } = world({ name: 'Work: billing', env: { ORCHESTRATOR_PROMPT_FILE: '/prompts/prompt-Work--billing-1.txt' }, files: new Map([['/prompts/prompt-Work--billing-1.txt', `${brief}\n`]]) })
  const m = await started(dollar)
  await m.typed(dollar, brief)
  await m.began(dollar)
  await m.ended(dollar, { reason: 'answer', answer: 'Je commence.' })
  expect(stored(files)).toEqual([])
  await m.typed(dollar, 'tu en es où ?')
  expect(stored(files)).toMatchObject([{ words: 'tu en es où ?', status: 'open' }])
  // A prompt file that cannot be read tells nothing: the words are kept as his.
  files.delete('/prompts/prompt-Work--billing-1.txt')
  await m.typed(dollar, brief)
  expect(stored(files).length).toBe(2)
})
