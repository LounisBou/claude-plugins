// hooks/tests/for-you-pane.test.ts
// The « Décisions » and « Questions » tabs over a faked $: it lists what waits on the operator alone, with since when and the
// tab to act in, and nothing that waits on nobody.
import { expect, test } from 'claude-code/testing'
import { ASKED_PANE, FOR_YOU_PANE, cardsWindow, drawCards, waitingCounts } from '../for-you-pane.ts'
import { PANE_ID } from '../tabs.ts'
import { cutWords, dialogLine, dialogTarget, TARGET_ROOM } from '../permission-wait.ts'
import { addTodo, deferTodo, parseWait, waitTodo, type TodoWait } from '../todo-format.ts'
import { PR_FILE_VERSION } from '../pr-file-format.ts'
import { drawScreen } from './screen.ts'
import { scrollTrack } from '../supervision.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/for-you-home'
const ROOT = `${HOME}/.claude/claude-orchestrator`
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()

const row = (name: string, role: string, over: object = {}) => JSON.stringify({ role, name, repo: null, context_percent: 1, context_tokens: 1, window: 1, model: 'm', busy: false, updated_at: iso(1), ...over })

const asked = (id: string, subject: string, over: object = {}) => JSON.stringify({
  v: 2, id, subject, context: 'context', ask: 'which?', choices: [], recommended: null, why: null, blocks: 'the release', seq: 1,
  sender: { session: 's-orch', name: 'Orch: billing', role: 'orchestrator', machine: 'box-1' }, status: 'open', at: iso(20), answer: null, ...over,
})

// Four items: asked of him two days ago and asked again now, re-waited without the mark, put off, and waiting on someone else.
function todos(): string {
  const now = new Date()
  const wait = (on: string, him: boolean, asked: Date = now): TodoWait => {
    const read = parseWait({ waits_on: on, why: `why ${on}`, until: '2099-01-01T00:00:00Z', deadline: '2099-01-02T00:00:00Z', ...(him ? { him: true } : {}) }, asked)
    if ('error' in read || !read.waits) throw new Error('no wait')
    return read.waits
  }
  let text = ''
  for (const [on, him] of [['try the export', true], ['try the import', true], ['try the search', true], ['the nightly run', false]] as const) {
    text = addTodo(text, { words: on, said_at: iso(30), from: 'Audit: billing', owner: { waits: wait(on, him, new Date(now.getTime() - 2 * 24 * 60 * 60_000)) } }, now).text
  }
  for (const [id, next] of [[1, wait('try the export', true)], [2, wait('the import, later', false)]] as const) {
    const again = waitTodo(text, id, next)
    if ('error' in again) throw new Error(again.error)
    text = again.text
  }
  const off = deferTodo(text, 3, 'next week')
  if ('error' in off) throw new Error(off.error)
  return off.text
}

function world(files: Map<string, string>, refused: string) {
  const panes = new Map<string, string>()
  const ticks: (() => void)[] = []
  const element = (type: string) => (props: object) => ({ type, props })
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me' },
    clock: { now: async () => Date.now(), sleep: async () => undefined, after: (_ms: number, tick: () => void) => { ticks.push(tick); return { cancel: () => undefined } } },
    ui: {
      open: async (pane: { id: string; title: string }) => { panes.set(pane.id, pane.title); return { isPlaced: true as const } },
      close: async (pane: { id: string }) => { panes.delete(pane.id) },
      panes: async () => [...panes].map(([id, title]) => ({ id, title })),
      invalidate: () => undefined,
      resolve: () => ({ Box: element('Box'), Text: element('Text'), Link: element('Link'), Button: element('Button') }),
    },
    fs: {
      read: async (p: string) => {
        if (p === refused) throw new Error('EACCES: permission denied')
        if (!files.has(p)) throw new Error('ENOENT')
        return files.get(p)!
      },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: 1, mtimeMs: 1 } },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        if (logLineOf(argv) !== null) return { exitCode: 0, stdout: '', stderr: '' }
        return lockRun(argv, files) ?? { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, panes, ticks }
}

async function drawn(dollar: World): Promise<string> {
  const tree = await drawCards(dollar, { requestId: FOR_YOU_PANE }, FOR_YOU_PANE, Date.now())
  return drawScreen(tree as Parameters<typeof drawScreen>[0], 120).join('\n')
}

test('the tabs list the dialogs, the questions, the merges and the trials that wait on him, with since when and the tab, and nothing else', async () => {
  const unreadable = `${ROOT}/todo/Orch: locked.jsonl`
  const files = new Map<string, string>([
    [`${ROOT}/store/sessions/s-orch`, row('Orch: billing', 'orchestrator', {
      unattended: { at: iso(5), line: null, unread: [], prs: [
        { repo: 'acme/api', pr: 7, since: iso(50), waits: { why: 'ready' } },
        { repo: 'acme/api', pr: 8, since: iso(50), waits: { why: 'hold' } },
        { repo: 'acme/api', pr: 9, since: iso(50) },
        { repo: 'acme/api', pr: 12, since: iso(50), waits: { why: 'ready' } },
        { repo: 'acme/api', pr: 11, since: iso(45), waits: { why: 'record', on: 'his look at the migration' } },
      ], findings: [{ id: 61, subject: 'a path that would lose a file' }], goals: { met: 2, total: 3, left: 1, outside: 4 } },
    })],
    // Its goals all reached, with rows outside them: his to rule on, and counted.
    [`${ROOT}/store/sessions/s-done`, row('Orch: export', 'orchestrator', { unattended: { at: iso(5), line: null, unread: [], prs: [], goals: { met: 3, total: 3, left: 0, outside: 2 } } })],
    [`${ROOT}/store/waits/s-orch`, JSON.stringify({ name: 'Orch: billing', pid: null, waiting: 'operator', blocks: 'the release, on api#11', waiting_since: iso(45) })],
    [`${ROOT}/store/shown/s-orch`, JSON.stringify({ prose: [{ at: iso(12), text: 'Should the archive go first?' }] })],
    // Moved to a successor: one a record of the host takes before its first row, one nothing runs.
    [`${ROOT}/round/q-next.json`, asked('q-next', 'A moved subject', { movedFrom: 's-old', sender: { session: 's-next', name: 'Orch: next', role: 'orchestrator', machine: 'box-1' } })],
    [`${ROOT}/round/q-gone.json`, asked('q-gone', 'A gone subject', { movedFrom: 's-old', sender: { session: 's-dead', name: 'Orch: gone', role: 'orchestrator', machine: 'box-1' } })],
    [`${HOME}/.claude/sessions/777.json`, JSON.stringify({ sessionId: 's-next', name: 'Orch: next', pid: 777 })],
    [unreadable, ''],
    // Merged since the session last published its pull requests.
    [`${ROOT}/prs.json`, JSON.stringify({ v: PR_FILE_VERSION, at: iso(1), tried: iso(1), viewer: null, repos: ['acme/api'], unread: [], prs: [{ repo: 'acme/api', pr: 7, state: 'OPEN' }, { repo: 'acme/api', pr: 12, state: 'MERGED' }] })],
    [`${ROOT}/store/sessions/s-work`, row('Agent: parser', 'worker')],
    [`${ROOT}/store/waits/s-work`, JSON.stringify({ name: 'Agent: parser', pid: null, waiting: 'operator', blocks: 'permission dialog: Bash rm -r build', waiting_since: iso(38) })],
    [`${ROOT}/store/remote-rows/Orch__far`, JSON.stringify({ name: 'Orch: far', role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 1, waiting: 'operator', blocks: 'permission dialog: AskUserQuestion', waiting_since: iso(125), updated_at: iso(2), machine: 'box-2', repo: null, prs: [] })],
    [`${ROOT}/round/q-open.json`, asked('q-open', 'Which export format')],
    [`${ROOT}/round/q-done.json`, asked('q-done', 'An answered subject', { status: 'answered', answer: { text: 'A', by: 'pane', at: iso(1), settler: 'Coord: main' } })],
    [`${ROOT}/todo/Audit: billing.jsonl`, todos()],
    [`${ROOT}/remote-machines.json`, JSON.stringify({ version: 1, machines: { 'box-2': 'box-2' } })],
  ])
  const { dollar, ticks } = world(files, unreadable)
  const written = new Map(files)
  const screen = await drawn(dollar)
  const questions = drawScreen(await drawCards(dollar, { requestId: ASKED_PANE }, ASKED_PANE, Number(await dollar.clock.now())) as Parameters<typeof drawScreen>[0], 120).join('\n')
  for (const said of [
    'Autorisations (1)', 'Bash rm -r build', '38 min', 'onglet Agent: parser',
    'Fusions à valider (2)', 'api#7 · Ready', '50 min', 'api#11 · his look at the migration', 'bloque : the release, on api#11',
    'Essais demandés (1)', 'try the export', 'À faire : try the export', 'Pourquoi : why try the export', '(2 j)', 'onglet Audit: billing',
    'Constats à trancher (1)', 'a path that would lose a file (ligne 61)',
    'Chantiers (2)', 'En cours : buts 2/3 atteints · 4 ligne(s) hors but', 'Chantier terminé : buts 3/3 atteints · 2 ligne(s) hors but à trancher', 'onglet Orch: export',
    'Non lu : Orch: locked.jsonl (EACCES: permission denied)', 'des autres machines non montrés ici : box-2',
  ]) expect(screen).toContain(said)
  for (const said of ['Questions à trancher (5)', 'question posée dans l’onglet', '2 h 05', 'onglet Orch: far · box-2', 'Which export format', 'bloque : the release', '20 min', 'onglet Orch: billing', 'Should the archive go first?', '12 min', 'A moved subject', 'A gone subject']) expect(questions).toContain(said)
  for (const unsaid of ['api#8', 'api#9', 'api#12', 'An answered subject', 'try the import', 'the import, later', 'try the search', 'nightly']) expect(screen + questions).not.toContain(unsaid)

  // The counts' own clock, started with the bar, reads them again with no draw.
  await dollar.ui.open({ id: PANE_ID, title: '' })
  expect(await waitingCounts(dollar)).toEqual({ [ASKED_PANE]: 5, [FOR_YOU_PANE]: 6 })
  files.delete(`${ROOT}/round/q-open.json`)
  written.delete(`${ROOT}/round/q-open.json`)
  ticks[0]!()
  for (let i = 0; i < 100 && (await waitingCounts(dollar))[ASKED_PANE] === 5; i++) await new Promise(done => setTimeout(done, 5))
  expect(await waitingCounts(dollar)).toEqual({ [ASKED_PANE]: 4, [FOR_YOU_PANE]: 6 })
  for (const [path, text] of written) expect(files.get(path)).toBe(text)
})

test('a question dialog is titled « question posée dans l’onglet », with the question\'s first line cut to its room, or the title alone', async () => {
  const target = dialogTarget({ questions: [{ question: `Which export ${'format '.repeat(30)}\nand a second line` }] })
  expect(target).toContain('Which export format')
  expect(target).not.toContain('second line')
  expect(dialogLine('Orch: billing', { id: null, tool: 'AskUserQuestion', agent: undefined, input: '', target, reason: null }, null)).toContain(`AskUserQuestion ${cutWords(target, TARGET_ROOM)};`)
  expect(dialogTarget({ questions: [{}] })).toBe('')
  const wait = (name: string, line: string) => JSON.stringify({ name, pid: null, waiting: 'operator', blocks: `permission dialog: AskUserQuestion${line}`, waiting_since: iso(3) })
  const files = new Map<string, string>([
    [`${ROOT}/store/sessions/s-orch`, row('Orch: billing', 'orchestrator')],
    [`${ROOT}/store/waits/s-orch`, wait('Orch: billing', ' Which export format?')],
    [`${ROOT}/store/sessions/s-work`, row('Agent: parser', 'worker')],
    [`${ROOT}/store/waits/s-work`, wait('Agent: parser', '')],
  ])
  const { dollar } = world(files, '')
  const screen = drawScreen(await drawCards(dollar, { requestId: ASKED_PANE }, ASKED_PANE, Number(await dollar.clock.now())) as Parameters<typeof drawScreen>[0], 120).join('\n')
  expect(await drawn(dollar)).not.toContain('question posée')
  expect(screen.split('question posée dans l’onglet').length).toBe(3)
  expect(screen).toContain('Which export format?')
  expect(screen).not.toContain('AskUserQuestion')
})

test('« Décisions » taller than the pane has a scroll track on its right edge, sized by the rows drawn, then by the heights measured', async () => {
  cardsWindow.reset()
  const files = new Map<string, string>(Array.from({ length: 6 }, (_, n) => [
    [`${ROOT}/store/sessions/s-${n}`, row(`Agent: ${n}`, 'worker')],
    [`${ROOT}/store/waits/s-${n}`, JSON.stringify({ name: `Agent: ${n}`, pid: null, waiting: 'operator', blocks: `permission dialog: Bash echo ${n}`, waiting_since: iso(3) })],
  ] as [string, string][]).flat())
  const { dollar } = world(files, '')
  // The thumb of the track drawn at the window's own rows, null with no track.
  type Tree = { type: string; props: Record<string, unknown> }
  const thumb = (tree: Tree): boolean[] | null => {
    const track = [tree.props['children']].flat().find(kid => (kid as Tree).props['position'] === 'absolute') as Tree | undefined
    return track ? (track.props['children'] as Tree[]).map(cell => cell.props['children'] === '█') : null
  }
  const render = async (bodyRows: number) => await drawCards(dollar, { requestId: FOR_YOU_PANE, props: { bodyColumns: 30, scroll: { offset: 0, bodyRows } } }, FOR_YOU_PANE, Date.now()) as Tree
  expect(thumb(await render(200))).toBe(null)
  const tree = await render(10)
  // The content leaves the track its two columns.
  expect(((tree.props['children'] as Tree[])[0]!.props['children'] as Tree[])[0]!.props['width']).toBe(28)
  const rows = drawScreen(tree as Parameters<typeof drawScreen>[0], 30).length
  expect(thumb(tree)).toEqual(scrollTrack(0, 10, rows))
  expect(cardsWindow.measured({ id: 'cards|head:dialog|1|28', rows: 400 })).toBe(true)
  expect(thumb(await render(10))).toEqual(scrollTrack(0, 10, rows + 399))
  cardsWindow.reset()
})

test('a card with a line too long for its row is whole from the start in « Décisions », and its button folds it and unfolds it', async () => {
  const long = 'the long wait he has to read whole, down to its very last words'
  const files = new Map<string, string>([
    [`${ROOT}/store/sessions/s-0`, row('Agent: 0', 'worker')],
    [`${ROOT}/store/waits/s-0`, JSON.stringify({ name: 'Agent: 0', pid: null, waiting: 'operator', blocks: `permission dialog: Bash echo ${long}`, waiting_since: iso(3) })],
    [`${ROOT}/store/sessions/s-1`, row('Agent: 1', 'worker')],
    [`${ROOT}/store/waits/s-1`, JSON.stringify({ name: 'Agent: 1', pid: null, waiting: 'operator', blocks: 'permission dialog: Bash ls', waiting_since: iso(2) })],
  ])
  const { dollar } = world(files, '')
  type Tree = { type: string; props: Record<string, unknown> }
  const buttons = (node: unknown): Tree[] => {
    if (!node || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(buttons)
    const tree = node as Tree
    return [...(tree.type === 'Button' ? [tree] : []), ...buttons(tree.props?.['children'])]
  }
  const render = async () => await drawCards(dollar, { requestId: FOR_YOU_PANE, props: { bodyColumns: 44, scroll: { offset: 0, bodyRows: 200 } } }, FOR_YOU_PANE, Date.now()) as Tree
  const screen = (tree: Tree) => drawScreen(tree as Parameters<typeof drawScreen>[0], 44).join('\n').replace(/[│\s]+/g, ' ')
  const folded = await render()
  // Each card is whole from the start, and says where a dialog is answered.
  expect(buttons(folded).map(button => button.props['label'])).toEqual(['▾', '▾'])
  expect(screen(folded)).toContain('down to its very last words')
  expect(screen(folded)).toContain('À faire : accepter ou refuser cette commande, dans l’onglet « Agent: 0 »')
  ;(buttons(folded)[0]!.props['onPress'] as () => void)()
  const open = await render()
  expect(buttons(open).map(button => button.props['label'])).toEqual(['▸', '▾'])
  expect(screen(open)).not.toContain('very last words')
  ;(buttons(open)[0]!.props['onPress'] as () => void)()
  expect(buttons(await render()).map(button => button.props['label'])).toEqual(['▾', '▾'])
  cardsWindow.reset()
})
