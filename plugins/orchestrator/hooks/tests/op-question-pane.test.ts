// hooks/tests/op-question-pane.test.ts
// The questions pane over a faked $: it is put and removed, draws this machine's
// questions with the other machines' copies and says a machine it does not read; the coordinator's
// pull keeps those copies; a question left open past the delay is submitted back once to the
// session that owes it.
import { expect, test } from 'claude-code/testing'
import { QUESTIONS_PANE, listedTables, register as registerPane, hideQuestions, showQuestions, shortAnswer } from '../op-question-pane.ts'
import { OPQ_NUDGE_AFTER_MS, forgetOpQuestions, nudgeOverdue, register as registerOpQuestion, turnEnded, turnStarted } from '../op-question.ts'
import { opQuestionsOf, parseRemoteCopy, OPQ_DIR, type OpQuestion } from '../op-question-format.ts'
import { forgetPulls, pullRemoteAsked, PULL_COMMAND, PULL_EVERY_MS } from '../remote-pull.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { drawScreen } from './screen.ts'
import { scrollTrack } from '../supervision.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { Events, Host, Next, Noun, On } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/opq-pane-home'
const ROOT = `${HOME}/.claude/claude-orchestrator`
const MONTH = `${ROOT}/${OPQ_DIR}/2026-12.jsonl`
const NOW = Date.parse('2026-12-03T13:00:00Z')

const question = (id: string, over: Partial<OpQuestion> = {}): OpQuestion => ({
  v: 1, id, at: '2026-12-03T12:00:00.000Z', words: `words of ${id}`, excerpt: null, session: 's-me', name: 'Orch: billing', role: 'orchestrator',
  orchestration: 'Orch: billing', machine: 'box-1', opened_at: '2026-12-03T12:00:05.000Z', status: 'open', answer: null, withdrawn: null, ...over,
})
const lines = (...entries: OpQuestion[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('')

function world(files: Map<string, string>, ssh: () => { exitCode: number; stdout: string; stderr: string } = () => ({ exitCode: 0, stdout: '', stderr: '' })) {
  let now = NOW
  const submitted: string[] = []
  const panes = new Set<string>()
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me' },
    clock: { now: async () => now, sleep: async () => undefined, after: () => ({}), every: () => ({ cancel: () => undefined }) },
    command: { register: async () => undefined },
    prompt: { submit: async ({ text }: { text: string }) => { submitted.push(text); return {} } },
    ui: {
      open: async (pane: { id: string }) => { panes.add(pane.id); return { isPlaced: true as const } },
      close: async (pane: { id: string }) => { panes.delete(pane.id) },
      panes: async () => [...panes].map(id => ({ id })),
      invalidate: () => undefined,
      scroll: async () => undefined,
      resolve: () => ({
        Box: (props: object) => ({ box: props }), Text: (props: object) => ({ text: props }),
        Button: () => null, Link: () => null, Markdown: (props: object) => ({ markdown: props }),
      }),
    },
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
        if (logLineOf(argv) !== null) return { exitCode: 0, stdout: '', stderr: '' }
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        if (argv[0] === '/usr/bin/ssh') return ssh()
        if (argv[0] === 'mv') { files.set(argv.at(-1)!, files.get(argv.at(-2)!)!); files.delete(argv.at(-2)!) }
        if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, submitted, panes, at: (ms: number) => { now = ms } }
}

// `mini` is not in the file: its copy alone shows it, as in a session of an account with no machine file.
const machines = JSON.stringify({ version: 1, machines: { far: 'far' } })

test('the questions pane is put and removed, and draws the thread of every machine, the unanswered at its foot and an unreachable machine on a line', async () => {
  const files = new Map<string, string>([
    [MONTH, lines(
      question('oq-b-1', { status: 'answered', at: '2026-12-03T12:30:00.000Z', answer: { text: 'forty lines', at: '2026-12-03T12:31:00.000Z', from: 'text' } }),
      question('oq-w-1', { status: 'withdrawn', withdrawn: { reason: 'an order', at: '2026-12-03T12:01:00.000Z' } }),
    )],
    [`${ROOT}/remote-machines.json`, machines],
    [`${ROOT}/${OPQ_DIR}/remote/far.json`, JSON.stringify({ at: new Date(NOW).toISOString(), cause: null, lines: [JSON.stringify(question('oq-r-1', { machine: 'box-2', name: 'Orch: far' }))] })],
    [`${ROOT}/${OPQ_DIR}/remote/mini.json`, JSON.stringify({ at: new Date(NOW).toISOString(), cause: 'exit 255: no route', lines: [] })],
  ])
  const { dollar, panes } = world(files)
  const hooks = capture(registerPane as (on: On<World>) => void)
  const next = async (x: unknown) => x
  await hookOf(hooks, 'session.start', {}).handler(dollar, { cwd: '/w' }, next as Next<Events['session.start']>)
  await showQuestions(dollar, true)
  expect([...panes]).toEqual([QUESTIONS_PANE])
  const drawn = JSON.stringify(await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: QUESTIONS_PANE }).handler(dollar, { requestId: QUESTIONS_PANE }, next as Next<Events['ui.render']>))
  expect(drawn.indexOf('words of oq-r-1')).toBeGreaterThan(-1)
  expect(drawn.indexOf('words of oq-r-1')).toBeLessThan(drawn.indexOf('words of oq-b-1'))
  expect(drawn).toContain('forty lines')
  expect(drawn).not.toContain('oq-w-1')
  expect(drawn).toContain('Unanswered (1)')
  expect(drawn).toContain('Orch: far · box-2: words of oq-r-1')
  expect(drawn).toContain('mini: unreachable')
  expect(drawn).toContain('exit 255: no route')
  expect(drawn).not.toContain('far: ')
  await hideQuestions(dollar)
  expect([...panes]).toEqual([])
})

test('an answer is shown as its first three lines, 240 characters at most, then how many are left', () => {
  expect(shortAnswer('one\n\ntwo\nthree')).toEqual(['one', 'two', 'three'])
  expect(shortAnswer('one\n\ntwo\n  \nthree\nfour\n\nfive')).toEqual(['one', 'two', 'three', '… (+2 lignes)'])
  expect(shortAnswer('a'.repeat(200) + '\n' + 'b'.repeat(100) + '\nc')).toEqual(['a'.repeat(200), 'b'.repeat(40), '… (+1 ligne)'])
  expect(shortAnswer('a'.repeat(500))).toEqual(['a'.repeat(240), '…'])
})

test('a cut answer has a button that unfolds it whole, then folds it back; a short one has none', async () => {
  const long = 'one\ntwo\nthree\n\nfour\nthe end'
  const answered = (id: string, text: string) => question(id, { status: 'answered', answer: { text, at: '2026-12-03T12:31:00.000Z', from: 'text' } })
  const { dollar } = world(new Map([[MONTH, lines(answered('oq-l-1', long), answered('oq-s-1', 'short'))]]))
  let buttons: { label: string; onPress: () => void }[] = []
  let redrawn = 0
  const resolve = dollar.ui.resolve
  dollar.ui.resolve = (e => ({ ...resolve(e), Button: (props: { label: string; onPress: () => void }) => { buttons.push(props); return null } })) as typeof resolve
  dollar.ui.invalidate = (() => { redrawn++ }) as typeof dollar.ui.invalidate
  const hooks = capture(registerPane as (on: On<World>) => void)
  const next = async (x: unknown) => x
  const draw = async () => {
    buttons = []
    return JSON.stringify(await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: QUESTIONS_PANE }).handler(dollar, { requestId: QUESTIONS_PANE }, next as Next<Events['ui.render']>))
  }
  expect(await draw()).not.toContain('the end')
  expect(buttons.map(one => one.label)).toEqual(['▸ Déplier … (+2 lignes)'])
  buttons[0]!.onPress()
  expect(redrawn).toBe(1)
  expect(await draw()).toContain('the end')
  expect(buttons.map(one => one.label)).toEqual(['▾ Replier'])
  buttons[0]!.onPress()
  expect(await draw()).not.toContain('the end')
})

test('a table is a list naming its columns, at any width; a code block and a lone bar are left as they are', () => {
  expect(listedTables('before\n\n| PR | State |\n|---|:--|\n| a#1 | x \\| y |\n| a#2 | |\n\nafter')).toBe('before\n\n- **PR** : a#1 · **State** : x \\| y\n- **PR** : a#2 · **State** : \n\nafter')
  const code = '```\n| a | b |\n|---|---|\n| 1 | 2 |\n```\na | b'
  expect(listedTables(code)).toBe(code)
})

test('a whole answer is drawn as its Markdown, a folded one without its marks, the question and its session in colour', async () => {
  const answered = (id: string, text: string) => question(id, { status: 'answered', answer: { text, at: '2026-12-03T12:31:00.000Z', from: 'text' } })
  const { dollar } = world(new Map([[MONTH, lines(answered('oq-m-1', '**yes**, `npm test`'), answered('oq-f-1', `**first**\n\`two\`\nthree **${'x'.repeat(300)}**`))]]))
  const hooks = capture(registerPane as (on: On<World>) => void)
  const drawn = JSON.stringify(await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: QUESTIONS_PANE }).handler(dollar, { requestId: QUESTIONS_PANE }, (async (x: unknown) => x) as Next<Events['ui.render']>))
  expect(drawn).toContain('{"markdown":{"text":"**yes**, `npm test`"}}')
  expect(drawn).toContain('{"text":{"children":"first"}}')
  expect(drawn).toContain('{"text":{"children":"two"}}')
  expect(drawn).not.toContain('**x')
  expect(drawn).toContain('{"text":{"bold":true,"color":"autoAccept","children":"❯ words of oq-m-1"}}')
  expect(drawn).toContain('{"text":{"color":"success","children":"Orch: billing"}}')
})

test('the coordinator\'s pull keeps each machine\'s questions, and keeps them with the cause when the machine no longer answers', async () => {
  forgetPulls()
  const files = new Map<string, string>([[`${ROOT}/remote-machines.json`, JSON.stringify({ version: 1, machines: { far: 'far' } })]])
  const line = JSON.stringify(question('oq-r-1'))
  let answer = { exitCode: 0, stdout: `@root /tmp/opq-far\n@opq-read\n@opq ${line}\n`, stderr: '' }
  const { dollar } = world(files, () => answer)
  const copy = () => parseRemoteCopy(files.get(`${ROOT}/${OPQ_DIR}/remote/far.json`) ?? '')
  await pullRemoteAsked(dollar, NOW)
  expect(PULL_COMMAND).toContain(`"$p"/${OPQ_DIR}/*.jsonl`)
  expect(copy()).toEqual({ at: new Date(NOW).toISOString(), cause: null, lines: [line] })
  answer = { exitCode: 255, stdout: '', stderr: 'ssh: no route to host' }
  await pullRemoteAsked(dollar, NOW + PULL_EVERY_MS)
  expect(copy()).toEqual({ at: new Date(NOW + PULL_EVERY_MS).toISOString(), cause: 'exit 255: ssh: no route to host', lines: [line] })
})

test('a question open past the delay is submitted back once, with his words, to the session that owes it, between its turns', async () => {
  forgetOpQuestions()
  const asked = Date.parse('2026-12-03T12:00:00.000Z')
  const files = new Map<string, string>([[MONTH, lines(
    question('oq-a-1'),
    question('oq-o-1', { session: 's-other', name: 'Orch: other' }),
    question('oq-d-1', { status: 'answered', answer: { text: 'yes', at: '2026-12-03T12:01:00.000Z', from: 'text' } }),
  )]])
  const { dollar, submitted, at } = world(files)
  at(asked + OPQ_NUDGE_AFTER_MS - 1)
  await nudgeOverdue(dollar)
  expect(submitted).toEqual([])
  at(asked + OPQ_NUDGE_AFTER_MS)
  turnStarted('s-me', 't1')
  await nudgeOverdue(dollar)
  expect(submitted).toEqual([])
  turnEnded('s-me', 't1')
  await nudgeOverdue(dollar)
  await nudgeOverdue(dollar)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('oq-a-1')
  expect(submitted[0]).toContain('« words of oq-a-1 »')
  expect(submitted[0]).not.toContain('oq-o-1')
  expect(submitted[0]).not.toContain('oq-d-1')
  expect(opQuestionsOf(files.get(MONTH)).map(entry => entry.nudged_at)).toEqual([new Date(asked + OPQ_NUDGE_AFTER_MS).toISOString(), undefined, undefined])
})

test('a nudge the host drops, or that fails, gives its claim back, and a later claim that fails does not lose the earlier ones', async () => {
  forgetOpQuestions()
  const asked = Date.parse('2026-12-03T12:00:00.000Z')
  const files = new Map<string, string>([[MONTH, lines(question('oq-a-1'), question('oq-a-2'))]])
  const { dollar, submitted, at } = world(files)
  const nudged = () => opQuestionsOf(files.get(MONTH)).map(entry => entry.nudged_at)
  const submit = dollar.prompt.submit
  at(asked + OPQ_NUDGE_AFTER_MS)
  dollar.prompt.submit = async () => ({ drop: 'a Stop stands' })
  await nudgeOverdue(dollar)
  expect(nudged()).toEqual([undefined, undefined])
  dollar.prompt.submit = async () => { throw new Error('refused') }
  await nudgeOverdue(dollar)
  expect(nudged()).toEqual([undefined, undefined])
  // The second claim's write fails.
  dollar.prompt.submit = submit
  const write = dollar.fs.write
  let writes = 0
  dollar.fs.write = (async (path: string, text: string) => {
    if (path.startsWith(MONTH) && ++writes === 2) throw new Error('EACCES')
    await write(path, text)
  }) as typeof write
  await nudgeOverdue(dollar)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('oq-a-1')
  expect(submitted[0]).not.toContain('oq-a-2')
  expect(nudged()).toEqual([new Date(asked + OPQ_NUDGE_AFTER_MS).toISOString(), undefined])
})

test('a month of the store that cannot be read is said on a line, never drawn as an empty store', async () => {
  const files = new Map<string, string>([[MONTH, lines(question('oq-a-1'))]])
  const { dollar } = world(files)
  const read = dollar.fs.read
  dollar.fs.read = (async (path: string) => {
    if (path === MONTH) throw new Error('EACCES: permission denied')
    return read(path)
  }) as typeof read
  const hooks = capture(registerPane as (on: On<World>) => void)
  const next = async (x: unknown) => x
  const drawn = JSON.stringify(await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: QUESTIONS_PANE }).handler(dollar, { requestId: QUESTIONS_PANE }, next as Next<Events['ui.render']>))
  expect(drawn).toContain('Not read: 2026-12.jsonl (EACCES: permission denied)')
  expect(drawn).not.toContain('No question of yours')
  expect(drawn).not.toContain('Nothing unanswered')
  // An absent file stays an empty one: nothing is said of the month before, which has none.
  expect(drawn).not.toContain('2026-11')
})

test('the nudge is armed at session start, and a session of the asked one\'s name takes its question only after twice the delay', async () => {
  forgetOpQuestions()
  const asked = Date.parse('2026-12-03T12:00:00.000Z')
  const files = new Map<string, string>([
    [MONTH, lines(question('oq-n-1', { session: 's-before' }))],
    [`${ROOT}/store/sessions/s-me`, JSON.stringify({ role: 'orchestrator', name: 'Orch: billing', updated_at: '2026-12-03T12:00:00.000Z' })],
  ])
  const { dollar, submitted, at } = world(files)
  let tick: (() => void) | null = null
  dollar.clock.every = ((_ms: number, run: () => void) => {
    tick = run
    return { cancel: () => undefined }
  }) as typeof dollar.clock.every
  const hooks = capture(registerOpQuestion as (on: On<World>) => void)
  const next = async (x: unknown) => x
  await hookOf(hooks, 'session.start', {}).handler(dollar, { cwd: '/w' }, next as Next<Events['session.start']>)
  expect(tick).not.toBeNull()
  const fire = async (ms: number) => {
    at(ms)
    tick!()
    await new Promise(done => setTimeout(done, 50))
  }
  await fire(asked + 2 * OPQ_NUDGE_AFTER_MS - 1)
  expect(submitted).toEqual([])
  await fire(asked + 2 * OPQ_NUDGE_AFTER_MS)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('oq-n-1')
})

test('« Réponses » taller than the pane has a scroll track, sized by the rows drawn, then by the host\'s own count, and is drawn again once brought to its end', async () => {
  const files = new Map<string, string>([[MONTH, lines(
    ...Array.from({ length: 4 }, (_, n) => question(`oq-${n}`, { status: 'answered', answer: { text: `answer ${'and its many words '.repeat(20)}`, at: '2026-12-03T12:31:00.000Z', from: 'text' } })),
    question('oq-open'),
  )]])
  const { dollar } = world(files)
  const element = (type: string) => (props: object) => ({ type, props })
  dollar.ui.resolve = (() => ({ Box: element('Box'), Text: element('Text'), Button: element('Button') })) as never
  const later: (() => void)[] = []
  const invalidated: string[] = []
  dollar.clock.after = ((_ms: number, run: () => void) => { later.push(run); return {} }) as never
  dollar.ui.invalidate = ((what: string) => { invalidated.push(what) }) as never
  const hooks = capture(registerPane as (on: On<World>) => void)
  const next = async (x: unknown) => x
  // The thumb of the track drawn at the window's own rows, null with no track.
  type Tree = { type: string; props: Record<string, unknown> }
  const thumb = (tree: Tree): boolean[] | null => {
    const track = [tree.props['children']].flat().find(kid => (kid as Tree).props['position'] === 'absolute') as Tree | undefined
    return track ? (track.props['children'] as Tree[]).map(cell => cell.props['children'] === '█') : null
  }
  const render = async (bodyRows: number) => await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: QUESTIONS_PANE })
    .handler(dollar, { requestId: QUESTIONS_PANE, props: { bodyColumns: 40, scroll: { offset: 0, bodyRows } } } as never, next as Next<Events['ui.render']>) as Tree
  expect(thumb(await render(200))).toBe(null)
  const tree = await render(10)
  expect(tree.props['paddingRight']).toBe(2)
  expect(thumb(tree)).toEqual(scrollTrack(0, 10, drawScreen(tree as Parameters<typeof drawScreen>[0], 40).length))
  await hookOf(hooks, 'ui.scroll', { component: 'Pane', requestId: QUESTIONS_PANE })
    .handler(dollar, { requestId: QUESTIONS_PANE, contentRows: 400 } as never, next as Next<Events['ui.scroll']>)
  expect(thumb(await render(10))).toEqual(scrollTrack(0, 10, 400))
  // The host draws nothing after a plugin's own move: the track would stay above the window.
  for (const run of later) run()
  for (let i = 0; i < 10; i++) await Promise.resolve()
  expect(invalidated).toContain('ui.render')
})
