// hooks/tests/requests-pane.test.ts
// The « Demandes » tab over a faked $: each of his requests with the state the to-do lists, the dispatch records, the pull
// request ledger and the pull request file give it, in Paris time; nothing written but by his press on a button.
import { expect, test } from 'claude-code/testing'
import { CONFIRM_MS, drawRequests, requestsWindow, stopRequests } from '../requests-pane.ts'
import { PANE_ID } from '../tabs.ts'
import { registerSurface } from '../todo.ts'
import { todoItems } from '../todo-format.ts'
import { drawScreen } from './screen.ts'
import { reposToRead } from '../pr-file.ts'
import { scrollTrack } from '../supervision.ts'
import { lostPress } from '../window.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hooksOn, hostOf } from '../../core/capture.ts'
import type { Events, Host, Next, Noun, On } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/requests-home'
const ROOT = `${HOME}/.claude/claude-orchestrator`
const RECORD = '/tmp/requests-briefs/dispatch-record.jsonl'
const NOW = Date.parse('2026-12-08T10:00:00Z')

const jsonl = (...lines: object[]) => lines.map(line => `${JSON.stringify(line)}\n`).join('')

let ids = 0
const todo = (words: string, said_at: string, over: object = {}) => ({
  v: 1, id: ++ids, opened: said_at, label: words, state: 'open', verdict: '', words, said_at, from: 'Audit: billing', ...over,
})
const row = (id: number, over: object = {}) => ({ id, opened: '2026-12-01T00:00:00Z', label: `row ${id}`, state: 'open', verdict: '', ...over })
const line = (pr: number, over: object) => ({ v: 1, ledger: 'pr', repo: 'acme/api', pr, since: '2026-12-02T00:00:00Z', updated: '2026-12-02T00:00:00Z', ...over })
const pr = (number: number, state: string) => ({ repo: 'acme/api', pr: number, state, draft: false, head: 'h', sha: 's', author: 'a', createdAt: '2026-12-02T00:00:00Z', labels: [], mergeable: 'UNKNOWN', fork: null })

function files(): Map<string, string> {
  ids = 0
  return new Map([
    [`${ROOT}/todo/Orch: billing.jsonl`, jsonl(
      todo('wait for the vendor', '2026-12-07T08:00:00Z'),
      todo('export in CSV', '2026-12-07T09:00:00Z', { rows: [1] }),
      todo('fix the totals', '2026-12-07T10:00:00Z', { rows: [2] }),
      todo('send the invoice twice', '2026-07-01T20:30:00Z', { rows: [3] }),
      todo('the lost subject', '2026-01-15T20:30:00Z', { rows: [99] }),
      todo('where is the key', '2026-12-07T11:00:00Z', { state: 'closed', closed: '2026-12-07T12:00:00Z', verdict: 'answered in the tab' }),
      todo('an old story', '2026-12-01T11:00:00Z', { state: 'closed', closed: '2026-12-01T12:00:00Z', verdict: 'done long ago' }),
      todo('go fast', '2026-12-07T11:00:00Z', { fast: true }),
    )],
    // The auditor's copy of the same words: one card, the one that has its row.
    [`${ROOT}/todo/Audit: billing.jsonl`, jsonl(todo('export in  CSV', '2026-12-07T09:00:00Z', { agent: 'Orch: billing' }))],
    [`${ROOT}/records/s-orch`, `${RECORD}\n`],
    [`${RECORD}.owner`, 'Orch : billing\n'],
    [RECORD, jsonl(
      row(1, { agent: 'Work: csv' }),
      row(2, { agent: 'Work: totals' }),
      row(3, { state: 'closed', note: 'merged | proof box-1 2026-07-02T06:15:00Z: sent once | proof box-2 2026-07-02: not concerned — no mail there', prs: [{ pr: 'acme/api#5' }] }),
      line(7, { status: 'working', agent: 'Work: totals r1', worked: ['Work: totals'] }),
    )],
    ['/tmp/requests-briefs/dispatch-record.archive.jsonl', jsonl(line(5, { status: 'waiting', on: 'merge' }))],
    [`${ROOT}/prs.json`, JSON.stringify({ v: 1, at: null, tried: '2026-12-08T09:59:00Z', viewer: null, repos: ['acme/api'], unread: [], prs: [pr(5, 'MERGED'), pr(7, 'MERGED')] })],
    [`${ROOT}/remote-machines.json`, JSON.stringify({ version: 1, machines: { 'box-2': 'box-2' } })],
  ])
}

function world(store: Map<string, string>) {
  const element = (type: string) => (props: object) => ({ type, props })
  return hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    clock: { now: async () => NOW, every: () => ({ cancel: () => undefined }) },
    ui: { invalidate: () => undefined, panes: async () => [], resolve: () => ({ Box: element('Box'), Text: element('Text'), Link: element('Link'), Button: element('Button') }) },
    fs: {
      read: async (p: string) => { if (!store.has(p)) throw new Error('ENOENT'); return store.get(p)! },
      stat: async (p: string) => { if (!store.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: 1, mtimeMs: 1 } },
      exists: async (p: string) => store.has(p),
      list: async (dir: string) => [...store.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false })),
    },
    process: { run: async (argv: readonly string[]) => (logLineOf(argv) !== null ? { exitCode: 0, stdout: '', stderr: '' } : lockRun(argv, store) ?? { exitCode: 0, stdout: '', stderr: '' }) },
  })
}

type Tree = { type: string; props: Record<string, unknown> }

function buttons(node: unknown): Tree[] {
  if (!node || typeof node !== 'object') return []
  const tree = node as Tree
  return tree.type === 'Button' ? [tree] : [tree.props['children']].flat().flatMap(buttons)
}

async function drawn(dollar: World): Promise<{ screen: string; unfoldAll: () => void }> {
  const tree = await drawRequests(dollar, { requestId: PANE_ID })
  return {
    screen: drawScreen(tree as Parameters<typeof drawScreen>[0], 240).join('\n'),
    unfoldAll: () => { for (const button of buttons(tree)) if (button.props['label'] === '▸') (button.props['onPress'] as () => void)() },
  }
}

// The line of a request, folded: its state, when he said it, its label.
const lineOf = (screen: string, label: string): string => screen.split('\n').find(text => text.includes(label))?.replace(/\s+/g, ' ').trim() ?? ''

test('each of his requests shows the state its sources give it, the open ones first and recent first, in Paris time', async () => {
  const store = files()
  const written = new Map(store)
  const dollar = world(store)
  const folded = await drawn(dollar)
  const { screen } = folded
  expect(lineOf(screen, 'wait for the vendor')).toContain('▸ reçue 07/12')
  expect(lineOf(screen, 'export in CSV')).toContain('▸ en cours 07/12')
  expect(lineOf(screen, 'fix the totals')).toContain('▸ preuve attendue 07/12')
  expect(lineOf(screen, 'send the invoice twice')).toContain('▸ à clore 01/07')
  expect(lineOf(screen, 'the lost subject')).toContain('▸ illisible 15/01 the lost subject — ligne 99 introuvable')
  expect(lineOf(screen, 'where is the key')).toContain('▸ terminée 07/12')
  expect(screen.split('export in').length).toBe(2)
  for (const unsaid of ['an old story', 'go fast', 'answered in the tab', 'box-1']) expect(screen).not.toContain(unsaid)
  const order = ['Ouvertes (5)', 'fix the totals', 'export in CSV', 'wait for the vendor', 'send the invoice twice', 'the lost subject', 'Closes depuis moins de 48 h (1)', 'where is the key', 'Demandes des autres machines non montrées : box-2']
  expect(order.map(said => screen.indexOf(said))).toEqual(order.map(said => screen.indexOf(said)).sort((a, b) => a - b))
  expect(order.every(said => screen.includes(said))).toBe(true)

  folded.unfoldAll()
  const open = (await drawn(dollar)).screen
  // Paris is UTC+2 in summer and UTC+1 in winter.
  for (const said of [
    'dite le 01/07 à 22:30 · Orch: billing', 'dite le 15/01 à 21:30 · Orch: billing', 'ligne 3 (close) · api#5 fusionnée',
    'ligne 3 : preuve box-1 02/07 08:15', 'ligne 1 (ouverte)', 'ligne 2 (ouverte) · api#7 fusionnée', 'Résultat : answered in the tab', '▾',
  ]) expect(open).toContain(said)
  expect(open).not.toContain('preuve box-2')
  for (const [path, text] of written) expect(store.get(path)).toBe(text)
})

test('every button of « Demandes », its cards unfolded, is brought into view by the window when the ring lands on it', async () => {
  const dollar = world(files())
  ;(await drawn(dollar)).unfoldAll()
  const render = async () => await drawRequests(dollar, { requestId: PANE_ID, props: { bodyColumns: 100, scroll: { offset: 0, bodyRows: 3 } } }) as Tree
  const all = buttons(await drawRequests(dollar, { requestId: PANE_ID }))
  expect(all.map(one => one.props['label'])).toContain('Abandonner')
  for (const one of all) {
    // From the top each time: two buttons share a row, and the second would be in view already.
    requestsWindow.reset()
    requestsWindow.follow(String(one.props['key']))
    const content = ((await render()).props['children'] as Tree[])[0]!.props['children'] as Tree[]
    const { marginTop, ...props } = content[0]!.props
    const rows = drawScreen({ type: 'Box', props } as Parameters<typeof drawScreen>[0], 98)
    const top = Math.abs(Number(marginTop))
    expect(rows.slice(top, top + 3).join('\n')).toContain(String(one.props['label']))
  }
  stopRequests(true)
})

// files(), with items added to the orchestrator's list and lines to its record.
function withMore(items: object[], lines: object[] = []): Map<string, string> {
  const store = files()
  for (const [path, more] of [[`${ROOT}/todo/Orch: billing.jsonl`, items], [RECORD, lines]] as const) store.set(path, `${store.get(path)}${jsonl(...more)}`)
  return store
}

test('the same words said again are another request: a closed one never hides it', async () => {
  const store = withMore([
    todo('the pane is empty', '2026-12-02T08:00:00Z', { rows: [3], state: 'closed', closed: '2026-12-02T09:00:00Z' }),
    todo('the pane is empty', '2026-12-08T08:00:00Z'),
  ])
  expect(lineOf((await drawn(world(store))).screen, 'the pane is empty')).toContain('▸ reçue')
})

test('a closed request whose rows are proved reads « prouvée »', async () => {
  const store = withMore([todo('closed and proved', '2026-12-07T08:00:00Z', { rows: [3], state: 'closed', closed: '2026-12-07T09:00:00Z', verdict: 'sent once' })])
  expect(lineOf((await drawn(world(store))).screen, 'closed and proved')).toContain(' prouvée 07/12')
})

test('a request is not delivered while a row of it is left to do, nor on a pull request that is not its own', async () => {
  const store = withMore([
    todo('half has no pull request', '2026-12-07T08:00:00Z', { rows: [10, 11] }),
    todo('half was closed unmerged', '2026-12-07T08:00:00Z', { rows: [10, 12] }),
    todo('its pull request is unknown', '2026-12-07T08:00:00Z', { rows: [13] }),
    todo('its agent worked before it', '2026-12-07T08:00:00Z', { rows: [14] }),
  ], [
    row(10, { prs: [{ pr: 'acme/api#5' }] }),
    row(11),
    row(12, { prs: [{ pr: 'acme/api#8' }] }),
    row(13, { prs: [{ pr: 'acme/api#9' }] }),
    row(14, { agent: 'Work: early', opened: '2026-12-05T00:00:00Z' }),
    line(5, { status: 'working', agent: 'Work: early' }),
  ])
  store.set(`${ROOT}/prs.json`, JSON.stringify({ v: 1, at: null, tried: '2026-12-08T09:59:00Z', viewer: null, repos: ['acme/api'], unread: [], prs: [pr(5, 'MERGED'), pr(7, 'MERGED'), pr(8, 'CLOSED')] }))
  const { screen } = await drawn(world(store))
  expect(lineOf(screen, 'half has no pull request')).toContain('▸ en cours')
  expect(lineOf(screen, 'half was closed unmerged')).toContain('▸ en cours')
  expect(lineOf(screen, 'its pull request is unknown')).toContain('▸ illisible 07/12 its pull request is unknown — api#9 absente de prs.json')
  expect(lineOf(screen, 'its agent worked before it')).toContain('▸ en cours')
})

test('the pull request file reads the pull requests of his open requests by number, those whose ledger line is archived too', async () => {
  // api#5: its line archived, named by the row of an open request; api#6: by the row of a closed one alone.
  const store = withMore([todo('shipped and closed', '2026-12-07T08:00:00Z', { rows: [20], state: 'closed', closed: '2026-12-07T09:00:00Z' })], [row(20, { prs: [{ pr: 'acme/api#6' }] })])
  expect((await reposToRead(world(store), ROOT, NOW)).get('acme/api')?.sort()).toEqual([5, 7])
})

test('a list taller than the pane has a scroll track on its right edge, sized by the rows drawn, then by the heights measured', async () => {
  stopRequests(true)
  const dollar = world(withMore([todo(`a long request ${'and its many words '.repeat(12)}`, '2026-12-07T08:00:00Z')]))
  const render = async (bodyRows: number) => await drawRequests(dollar, { requestId: PANE_ID, props: { bodyColumns: 50, scroll: { offset: 0, bodyRows } } }) as Tree
  // The thumb of the track drawn at the window's own rows, null with no track.
  const thumb = (tree: Tree): boolean[] | null => {
    const track = [tree.props['children']].flat().find(kid => (kid as Tree).props['position'] === 'absolute') as Tree | undefined
    return track ? (track.props['children'] as Tree[]).map(cell => cell.props['children'] === '█') : null
  }
  for (const button of buttons(await render(200))) if (button.props['label'] === '▸') (button.props['onPress'] as () => void)()
  expect(thumb(await render(200))).toBe(null)
  const tree = await render(10)
  // The content leaves the track its two columns.
  expect(((tree.props['children'] as Tree[])[0]!.props['children'] as Tree[])[0]!.props['width']).toBe(48)
  const rows = drawScreen(tree as Parameters<typeof drawScreen>[0], 50).length
  expect(thumb(tree)).toEqual(scrollTrack(0, 10, rows))
  expect(requestsWindow.measured({ id: 'requests|head|1|48', rows: 400 })).toBe(true)
  expect(thumb(await render(10))).toEqual(scrollTrack(0, 10, rows + 399))
  stopRequests(true)
})

test('the tab closed, its clock stops', async () => {
  const dollar = world(files())
  stopRequests(true)
  let running = 0
  dollar.clock.every = () => { running++; return { cancel: () => { running-- } } }
  await drawn(dollar)
  expect(running).toBe(1)
  stopRequests(true)
  expect(running).toBe(0)
})

// A world he presses in: what the dispatch record was run with, whom a message went to, and a clock that moves.
function pressed(store: Map<string, string>, over: { proof?: string; undelivered?: string } = {}) {
  const dollar = world(store)
  const ran: (readonly string[])[] = []
  const sent: { to: unknown; text: string }[] = []
  const prompts: string[] = []
  const clock = { now: NOW }
  const run = dollar.process.run
  dollar.clock.now = async () => clock.now
  dollar.clock.after = () => undefined
  dollar.clock.sleep = async () => undefined
  dollar.fs.write = async (path: string, text: string) => { store.set(path, text) }
  dollar.session = {
    id: async () => 's-me',
    send: async (args: { to: unknown; text: string }) => { sent.push(args); return over.undelivered ? { isDelivered: false, reason: over.undelivered } : { isDelivered: true } },
  } as unknown as World['session']
  dollar.prompt = { submit: async ({ text }: { text: string }) => { prompts.push(text) } }
  dollar.process.run = async (argv, init) => {
    if (argv[0] === 'hostname') return { exitCode: 0, stdout: 'box-1\n', stderr: '' }
    if (argv[0] === 'mv') { store.set(argv[3]!, store.get(argv[2]!)!); store.delete(argv[2]!) }
    if (argv[0] === 'rm') for (const path of argv.slice(2)) store.delete(path)
    if (argv[0] !== 'env') return run(argv, init)
    ran.push(argv)
    return { exitCode: over.proof ? 1 : 0, stdout: '', stderr: over.proof ?? '' }
  }
  const tree = async () => await drawRequests(dollar, { requestId: PANE_ID }) as Tree
  const keyOf = (words: string) => `Orch: billing#${item(words).id}`
  const item = (words: string, holder = 'Orch: billing') => todoItems(store.get(`${ROOT}/todo/${holder}.jsonl`)!).find(one => one.words === words)!
  const button = async (kind: 'request' | 'works' | 'drop', words: string) => buttons(await tree()).find(one => one.props['key'] === `${kind}:${keyOf(words)}`)
  const press = async (kind: 'request' | 'works' | 'drop', words: string) => { await ((await button(kind, words))!.props['onPress'] as () => unknown)() }
  // Unfolded whatever the test before left.
  const unfold = async (words: string) => { if ((await button('request', words))!.props['label'] === '▸') await press('request', words) }
  return { dollar, ran, sent, prompts, clock, item, button, press, unfold, screen: async () => drawScreen(await tree() as Parameters<typeof drawScreen>[0], 240).join('\n') }
}

test('« Ça marche » on a delivered request proves its delivered rows for this machine, closes it and wakes nobody', async () => {
  const store = withMore([todo('two rows', '2026-12-07T13:00:00Z', { rows: [2, 3], waits: { on: 'your look', why: 'w', until: 'u', deadline: 'd', him: '2026-12-08T08:00:00Z' } })])
  const { press, unfold, item, ran, sent, prompts, screen } = pressed(store)
  expect(lineOf(await screen(), 'two rows')).toContain(' à confirmer 07/12')
  await unfold('two rows')
  expect(await screen()).toContain('Attend : vous — your look')
  await press('works', 'two rows')
  const said = 'proof box-1 2026-12-08T10:00:00Z: son regard, depuis le volet'
  expect(ran.map(argv => argv.slice(0, 3).concat(argv.slice(5)))).toEqual(['2', '3'].map(id => ['env', '-u', 'CLAUDE_CODE_SESSION_ID', 'proof', RECORD, id, said]))
  expect([item('two rows').state, item('two rows').verdict, item('two rows').untold]).toEqual(['closed', 'son regard, depuis le volet, 08/12 11:00', true])
  expect([...sent, ...prompts]).toEqual([])
  expect(await screen()).toContain('Résultat : son regard, depuis le volet, 08/12 11:00')
})

test('nothing delivered, or « Abandonner »: the second press closes, the first is forgotten after its time or with the fold', async () => {
  const { press, unfold, button, item, ran, sent, clock } = pressed(files())
  const words = 'export in CSV'
  await unfold(words)
  await press('works', words)
  expect((await button('works', words))?.props['label']).toBe('Confirmer : ça marche')
  // The other button takes the question over, then each way to forget it.
  await press('drop', words)
  expect((await button('works', words))?.props['label']).toBe('Ça marche')
  clock.now += CONFIRM_MS
  expect((await button('drop', words))?.props['label']).toBe('Abandonner')
  // Two presses on one drawing are one.
  const drawnOnce = (await button('drop', words))!.props['onPress'] as () => unknown
  await drawnOnce()
  await drawnOnce()
  await press('request', words)
  await press('request', words)
  expect((await button('drop', words))?.props['label']).toBe('Abandonner')
  expect(item(words).state).toBe('open')
  await press('works', words)
  await press('works', words)
  // Its row is not delivered: no proof on it.
  expect([item(words).state, ran, sent]).toEqual(['closed', [], []])
})

// A second click made on a drawing replaced since reaches no closure: what the last drawing kept under the key is run
// instead (supervision.ts), and that drawing reads « Confirmer », which he did not click.
test('a press the host held no closure for asks for the confirmation, never gives it', async () => {
  const words = 'export in CSV'
  for (const kind of ['drop', 'works'] as const) {
    stopRequests(true)
    const { press, unfold, button, item } = pressed(files())
    await unfold(words)
    await press(kind, words)
    const key = String((await button(kind, words))!.props['key'])
    lostPress(key, 'no handler is held under handle 12')!()
    await new Promise(done => setTimeout(done, 20))
    expect(item(words).state).toBe('open')
    expect(String((await button(kind, words))!.props['label'])).toContain('Confirmer')
  }
  stopRequests(true)
})

test('« Abandonner » on work in progress wakes its holder once, every copy closed; not reached, the holder reads it at its next prompt', async () => {
  for (const undelivered of [undefined, 'no such session']) {
    const store = files()
    const { press, unfold, item, sent, screen } = pressed(store, { ...(undelivered ? { undelivered } : {}) })
    await unfold('export in CSV')
    await press('drop', 'export in CSV')
    await press('drop', 'export in CSV')
    expect(sent.map(one => one.to)).toEqual(['Orch: billing'])
    expect(sent[0]?.text).toContain('He dropped it')
    expect(item('export in CSV').untold).toBe(undelivered ? true : undefined)
    const copy = item('export in  CSV', 'Audit: billing')
    expect([copy.state, copy.verdict, copy.untold]).toEqual(['closed', 'dropped: son choix, depuis le volet, 08/12 11:00', true])
    expect(lineOf(await screen(), 'export in CSV')).toContain('abandonnée')
  }
})

test('« Abandonner » on a request nobody works on wakes nobody: its holder reads it at its next prompt', async () => {
  const { press, unfold, item, sent, prompts } = pressed(files())
  await unfold('wait for the vendor')
  await press('drop', 'wait for the vendor')
  await press('drop', 'wait for the vendor')
  expect([...sent, ...prompts]).toEqual([])
  expect([item('wait for the vendor').state, item('wait for the vendor').untold]).toEqual(['closed', true])
})

test('a follow-up that cannot be read, or a proof refused, never holds the close', async () => {
  const lost = pressed(files())
  await lost.unfold('the lost subject')
  expect(await lost.screen()).toContain('Illisible : ligne 99 introuvable')
  await lost.press('works', 'the lost subject')
  await lost.press('works', 'the lost subject')
  expect([lost.item('the lost subject').state, lost.ran]).toEqual(['closed', []])
  const refused = pressed(files(), { proof: 'ERROR: locked' })
  await refused.unfold('fix the totals')
  await refused.press('works', 'fix the totals')
  expect(refused.item('fix the totals').verdict).toContain('preuve non écrite : ligne 2 (ERROR: locked)')
})

test('nothing but his press writes: every event of the tab leaves the lists and the record as they are', async () => {
  const store = files()
  const written = new Map(store)
  const { dollar, ran, sent, prompts, unfold } = pressed(store)
  await unfold('fix the totals')
  await drawRequests(dollar, { requestId: PANE_ID })
  requestsWindow.measured({ id: 'requests|head|1|48', rows: 10 })
  for (const isClosed of [false, true]) stopRequests(isClosed)
  expect([...ran, ...sent, ...prompts]).toEqual([])
  expect([...store]).toEqual([...written])
})

test('the holder reads a close beside its next prompt, once, and is not woken for it', async () => {
  const store = files()
  store.set(`${ROOT}/store/sessions/s-me`, JSON.stringify({ role: 'orchestrator', name: 'Orch: billing', repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString() }))
  const { dollar, press, unfold, item, prompts } = pressed(store)
  await unfold('fix the totals')
  await press('works', 'fix the totals')
  const surface = capture<World>(registerSurface)
  await hooksOn(surface, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  const submit = async () => JSON.stringify(await hooksOn(surface, 'prompt.submit').at(-1)!.handler(dollar, { text: 'hello' }, async x => x))
  expect(await submit()).toContain('He saw it work')
  expect(await submit()).not.toContain('He saw it work')
  expect([item('fix the totals').untold, prompts]).toEqual([undefined, []])
})
