// hooks/tests/op-question-pane.test.ts
// The « Réponses » tab over a faked $: it draws this machine's
// questions with the other machines' copies and says a machine it does not read; the coordinator's
// pull keeps those copies.
import { expect, test } from 'claude-code/testing'
import { drawThread, listedTables, readThread, shortAnswer, stopThread, threadWindow } from '../op-question-pane.ts'
import { PANE_ID } from '../tabs.ts'
import { parseRemoteCopy, OPQ_DIR, type OpQuestion } from '../op-question-format.ts'
import { forgetPulls, pullRemoteAsked, PULL_COMMAND, PULL_EVERY_MS, WATCH_CHANGED, watchScript } from '../remote-pull.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { drawScreen } from './screen.ts'
import { machineOf, scrollTrack } from '../supervision.ts'
import { hostOf } from '../../core/capture.ts'


const HOME = '/tmp/opq-pane-home'
const ROOT = `${HOME}/.claude/claude-orchestrator`
const MONTH = `${ROOT}/${OPQ_DIR}/2026-12.jsonl`
const NOW = Date.parse('2026-12-03T13:00:00Z')

const question = (id: string, over: Partial<OpQuestion> = {}): OpQuestion => ({
  v: 1, id, at: '2026-12-03T12:00:00.000Z', words: `words of ${id}`, excerpt: null, session: 's-me', name: 'Orch: billing', role: 'orchestrator',
  orchestration: 'Orch: billing', machine: 'box-1', opened_at: '2026-12-03T12:00:05.000Z', status: 'open', answer: null, withdrawn: null, ...over,
})
const lines = (...entries: OpQuestion[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('')

function world(files: Map<string, string>, ssh: (stdin?: string) => { exitCode: number; stdout: string; stderr: string } = () => ({ exitCode: 0, stdout: '', stderr: '' })) {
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
      run: async (argv: readonly string[], options?: { stdin?: string }) => {
        if (logLineOf(argv) !== null) return { exitCode: 0, stdout: '', stderr: '' }
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        if (argv[0] === '/usr/bin/ssh') return ssh(options?.stdin)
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

test('« Réponses » draws the thread of every machine, the unanswered at its foot and an unreachable machine on a line', async () => {
  const files = new Map<string, string>([
    [MONTH, lines(
      question('oq-b-1', { status: 'answered', at: '2026-12-03T12:30:00.000Z', answer: { text: 'forty lines', at: '2026-12-03T12:31:00.000Z', from: 'text' } }),
      question('oq-w-1', { status: 'withdrawn', withdrawn: { reason: 'an order', at: '2026-12-03T12:01:00.000Z' } }),
    )],
    [`${ROOT}/remote-machines.json`, machines],
    [`${ROOT}/${OPQ_DIR}/remote/far.json`, JSON.stringify({ at: new Date(NOW).toISOString(), cause: null, lines: [JSON.stringify(question('oq-r-1', { machine: 'box-2', name: 'Orch: far' }))] })],
    [`${ROOT}/${OPQ_DIR}/remote/mini.json`, JSON.stringify({ at: new Date(NOW).toISOString(), cause: 'exit 255: no route', lines: [] })],
  ])
  const { dollar } = world(files)
  const drawn = JSON.stringify(await drawThread(dollar, { requestId: PANE_ID }))
  expect(drawn.indexOf('words of oq-r-1')).toBeGreaterThan(-1)
  expect(drawn.indexOf('words of oq-r-1')).toBeLessThan(drawn.indexOf('words of oq-b-1'))
  expect(drawn).toContain('forty lines')
  expect(drawn).not.toContain('oq-w-1')
  expect(drawn).toContain('Unanswered (1)')
  expect(drawn).toContain('Orch: far · box-2: words of oq-r-1')
  expect(drawn).toContain('mini: unreachable')
  expect(drawn).toContain('exit 255: no route')
  expect(drawn).not.toContain('far: ')
})

test('an answer is shown as its first three lines, 240 characters at most, then how many are left', () => {
  expect(shortAnswer('one\n\ntwo\nthree')).toEqual(['one', 'two', 'three'])
  expect(shortAnswer('one\n\ntwo\n  \nthree\nfour\n\nfive')).toEqual(['one', 'two', 'three', '… (+2 lignes)'])
  expect(shortAnswer('a'.repeat(200) + '\n' + 'b'.repeat(100) + '\nc')).toEqual(['a'.repeat(200), 'b'.repeat(40), '… (+1 ligne)'])
  expect(shortAnswer('a'.repeat(500))).toEqual(['a'.repeat(240), '…'])
  // The step to read first of a longer answer: what is left counts the whole answer's lines.
  expect(shortAnswer('two\nthree', 'one\n\ntwo\nthree\n\nfour')).toEqual(['two', 'three', '… (+2 lignes)'])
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
  const draw = async () => {
    buttons = []
    return JSON.stringify(await drawThread(dollar, { requestId: PANE_ID }))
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

test('an open question shows what its session has said so far, as an answer in the making, and is still counted unanswered', async () => {
  const files = new Map<string, string>()
  const { dollar } = world(files)
  const here = await machineOf(dollar)
  files.set(MONTH, lines(
    question('oq-s-1', { machine: here, said: { text: 'Je réponds en fin de tour.', at: '2026-12-03T12:01:00.000Z' } }),
    question('oq-s-2', { machine: here, at: '2026-12-03T12:10:00.000Z' }),
  ))
  files.set(`${ROOT}/store/sessions/s-me`, '{}')
  const drawn = JSON.stringify(await drawThread(dollar, { requestId: PANE_ID }))
  expect(drawn).toContain('Je réponds en fin de tour.')
  expect(drawn).toContain('réponse en cours')
  expect(drawn).toContain(' · unanswered')
  expect(drawn).toContain('Unanswered (2)')
})

test('folded, an answer of several steps shows the step that answers, not the lines said on the way; unfolded, the whole', async () => {
  const [way, reply, wait] = ['Le contrôle tourne sur ses quatre PR.', '**Renfort** : oui.\nUn agent est lancé.\nIl rend une PR.\nJe la relis.', 'J\'attends sa PR.']
  const text = [way, reply, wait].join('\n\n')
  const { dollar } = world(new Map([[MONTH, lines(question('oq-h-1', { status: 'answered', answer: { text, at: '2026-12-03T12:31:00.000Z', from: 'message', head: way.length + 2 } }))]]))
  let buttons: { label: string; onPress: () => void }[] = []
  const resolve = dollar.ui.resolve
  dollar.ui.resolve = (e => ({ ...resolve(e), Button: (props: { label: string; onPress: () => void }) => { buttons.push(props); return null } })) as typeof resolve
  const draw = async () => {
    buttons = []
    return JSON.stringify(await drawThread(dollar, { requestId: PANE_ID }))
  }
  const folded = await draw()
  expect(folded).toContain('Renfort : oui.')
  expect(folded).toContain('Il rend une PR.')
  expect(folded).not.toContain('Le contrôle tourne')
  // The lines left are those of the whole answer: the way to it, the fourth line of the step, the wait.
  expect(buttons.map(one => one.label)).toEqual(['▸ Déplier … (+3 lignes)'])
  buttons[0]!.onPress()
  const whole = await draw()
  expect(whole.indexOf('Le contrôle tourne')).toBeGreaterThan(-1)
  expect(whole.indexOf('Le contrôle tourne')).toBeLessThan(whole.indexOf('Renfort'))
  buttons[0]!.onPress()
})

// The window of the module's own as drawn: its box of the rows shown, the content moved in it, and its track's thumb.
type Tree = { type: string; props: Record<string, unknown> }
const kids = (tree: Tree): Tree[] => [tree.props['children']].flat() as Tree[]
const windowOf = (tree: Tree) => {
  const [clip, track] = kids(tree)
  const content = kids(clip!)[0]!
  return {
    clip: clip!, cards: kids(content), margin: Number(content.props['marginTop']),
    thumb: track ? kids(track).map(cell => cell.props['children'] === '█') : null,
  }
}
// A card's rows as the screen lays them out, 38 columns wide in a pane of 40.
const rowsOf = (card: Tree): number => drawScreen(kids(card)[0] as Parameters<typeof drawScreen>[0], 38).length

// The thread drawn in a window of `bodyRows` rows, over a host that draws every element the window uses.
const windowed = (entries: OpQuestion[]) => {
  stopThread(true)
  const { dollar } = world(new Map([[MONTH, lines(...entries)]]))
  const element = (type: string) => (props: object) => ({ type, props })
  dollar.ui.resolve = (() => ({ Box: element('Box'), Text: element('Text'), Button: element('Button'), Client: element('Client') })) as never
  let moves = 0
  dollar.ui.scroll = (async () => { moves++ }) as never
  const render = async (bodyRows: number) => await drawThread(dollar, { requestId: PANE_ID, props: { bodyColumns: 40, scroll: { offset: 0, bodyRows } } }) as Tree
  return { render, moves: () => moves }
}
const long = (id: string) => question(id, { status: 'answered', answer: { text: `answer\ntwo\nthree\nfour ${'and its many words '.repeat(20)}`, at: '2026-12-03T12:31:00.000Z', from: 'text' } })

test('the ring on a fold button above the window of « Réponses » brings it in', async () => {
  const { render } = windowed(Array.from({ length: 5 }, (_, n) => long(`oq-${n}`)))
  const first = windowOf(await render(10)).cards[0]!
  threadWindow.follow('fold-oq-0')
  // The button is the card's last row but one: the window's first row now.
  expect(windowOf(await render(10)).margin).toBe(-(rowsOf(first) - 2))
})

test('« Réponses » at its end in its own window has a track sized by the rows drawn, then by the heights measured, the card he reads kept in place and the far ones drawn as their height', async () => {
  const { render, moves } = windowed([...Array.from({ length: 6 }, (_, n) => long(`oq-${n}`)), question('oq-open')])
  expect(windowOf(await render(200)).thumb).toBe(null)
  const end = windowOf(await render(10))
  expect(end.clip.props).toMatchObject({ height: 10, overflow: 'hidden', justifyContent: 'flex-end' })
  const heights = end.cards.map(rowsOf)
  const total = heights.reduce((sum, rows) => sum + rows, 0)
  expect(end.thumb).toEqual(scrollTrack(total - 10, 10, total))
  threadWindow.move(-3)
  const read = windowOf(await render(10))
  expect(read.margin).toBe(-(total - 13))
  // The host measures a card above taller than counted: the rows he reads stay where they are.
  const measure = (card: Tree) => (kids(kids(card)[1]!)[0]!.props['props'] as { id: string }).id
  expect(threadWindow.measured({ id: measure(read.cards[0]!), rows: heights[0]! + 5 })).toBe(true)
  const taller = windowOf(await render(10))
  expect([taller.margin, taller.thumb]).toEqual([-(total - 8), scrollTrack(total - 8, 10, total + 5)])
  expect(threadWindow.measured({ id: 'another|window', rows: 3 })).toBe(false)
  // Measured and more than a window away, a card is its height and its button.
  const far = taller.cards[0]!
  expect([far.props['height'], kids(far).map(kid => kid.type)]).toEqual([heights[0]! + 5, ['Button']])
  expect(moves()).toBe(0)
})

test('a table is a list naming its columns, at any width; a code block and a lone bar are left as they are', () => {
  expect(listedTables('before\n\n| PR | State |\n|---|:--|\n| a#1 | x \\| y |\n| a#2 | |\n\nafter')).toBe('before\n\n- **PR** : a#1 · **State** : x \\| y\n- **PR** : a#2 · **State** : \n\nafter')
  const code = '```\n| a | b |\n|---|---|\n| 1 | 2 |\n```\na | b'
  expect(listedTables(code)).toBe(code)
  // A table of a head alone has no row to list: it stays as written.
  const headOnly = 'before\n\n| PR | State |\n|---|---|\n\nafter'
  expect(listedTables(headOnly)).toBe(headOnly)
})

test('a whole answer is drawn as its Markdown, a folded one without its marks, the question and its session in colour', async () => {
  const answered = (id: string, text: string) => question(id, { status: 'answered', answer: { text, at: '2026-12-03T12:31:00.000Z', from: 'text' } })
  const { dollar } = world(new Map([[MONTH, lines(answered('oq-m-1', '**yes**, `npm test`'), answered('oq-f-1', `**first**\n\`two\`\nthree **${'x'.repeat(300)}**`))]]))
  const drawn = JSON.stringify(await drawThread(dollar, { requestId: PANE_ID }))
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

test('a round that changed on a machine is read at once, before its period; a wait that ends on nothing reads nothing more', async () => {
  forgetPulls()
  const files = new Map<string, string>([[`${ROOT}/remote-machines.json`, JSON.stringify({ version: 1, machines: { far: 'far' } })]])
  const first = JSON.stringify(question('oq-r-1'))
  const second = JSON.stringify(question('oq-r-2'))
  // Each read says the signature of the round it reads; the first wait ends on a change, the next on nothing.
  let sig = '11 22'
  const reads: string[] = []
  const waits: string[] = []
  const { dollar } = world(files, stdin => {
    if (stdin === PULL_COMMAND) {
      reads.push(sig)
      return { exitCode: 0, stdout: `@sig ${sig}\n@root /tmp/opq-far\n@opq-read\n@opq ${reads.length === 1 ? first : second}\n`, stderr: '' }
    }
    waits.push(String(stdin))
    if (waits.length > 1) return { exitCode: 0, stdout: 'same\n', stderr: '' }
    sig = '33 44'
    return { exitCode: 0, stdout: `${WATCH_CHANGED}\n`, stderr: '' }
  })
  // The wait's own pause while a pull runs, a real one here: the pull that started it ends first.
  dollar.clock.sleep = () => new Promise(resolve => setTimeout(resolve, 1))
  await pullRemoteAsked(dollar, NOW)
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(reads).toEqual(['11 22', '33 44'])
  expect(waits).toEqual([watchScript('11 22'), watchScript('33 44')])
  expect(parseRemoteCopy(files.get(`${ROOT}/${OPQ_DIR}/remote/far.json`) ?? '')?.lines).toEqual([second])
  // A read that says no signature, as an earlier release's, starts no wait.
  forgetPulls()
  const { dollar: plain } = world(files, stdin => { waits.push(String(stdin)); return { exitCode: 0, stdout: '@root /tmp/opq-far\n', stderr: '' } })
  await pullRemoteAsked(plain, NOW)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(waits.slice(2)).toEqual([PULL_COMMAND])
})

test('a month of the store that cannot be read is said on a line, never drawn as an empty store', async () => {
  const files = new Map<string, string>([[MONTH, lines(question('oq-a-1'))]])
  const { dollar } = world(files)
  const read = dollar.fs.read
  dollar.fs.read = (async (path: string) => {
    if (path === MONTH) throw new Error('EACCES: permission denied')
    return read(path)
  }) as typeof read
  const drawn = JSON.stringify(await drawThread(dollar, { requestId: PANE_ID }))
  expect(drawn).toContain('Not read: 2026-12.jsonl (EACCES: permission denied)')
  expect(drawn).not.toContain('No question of yours')
  expect(drawn).not.toContain('Nothing unanswered')
  // An absent file stays an empty one: nothing is said of the month before, which has none.
  expect(drawn).not.toContain('2026-11')
})

test('an open question of this machine whose session holds no row is said closed, and is no longer counted unanswered', async () => {
  const files = new Map<string, string>()
  const { dollar } = world(files)
  // The name this machine reads for itself, whatever an earlier test left of it.
  const here = await machineOf(dollar)
  files.set(MONTH, lines(
    question('oq-gone', { session: 's-gone', name: 'Work: gone', machine: here }),
    question('oq-live', { session: 's-live', name: 'Orch: live', machine: here, at: '2026-12-03T12:10:00.000Z' }),
    question('oq-far', { session: 's-far', name: 'Orch: far', machine: 'box-2', at: '2026-12-03T12:20:00.000Z' }),
  ))
  files.set(`${ROOT}/store/sessions/s-live`, '{}')
  const thread = await readThread(dollar, NOW)
  expect([...thread.ended]).toEqual(['oq-gone'])
  const drawn = JSON.stringify(await drawThread(dollar, { requestId: PANE_ID }))
  expect(drawn).toContain('session fermée sans réponse')
  expect(drawn).toContain('Unanswered (2)')
  expect(drawn).not.toContain(`Work: gone · ${here}: words of oq-gone`)
  expect(drawn).toContain(`Orch: live · ${here}: words of oq-live`)
  // Another machine's sessions hold no row here: nothing is said of them.
  expect(drawn).toContain('Orch: far · box-2: words of oq-far')
})
