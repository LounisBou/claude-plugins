// hooks/tests/requests-pane.test.ts
// The « Demandes » tab over a faked $: each of his requests with the state the to-do lists, the dispatch records, the pull
// request ledger and the pull request file give it, in Paris time, and nothing written.
import { expect, test } from 'claude-code/testing'
import { REQUESTS_PANE, register as registerPane } from '../requests-pane.ts'
import { drawScreen } from './screen.ts'
import { reposToRead } from '../pr-file.ts'
import { scrollTrack } from '../supervision.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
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
  const hooks = capture(registerPane as (on: On<World>) => void)
  const next = async (x: unknown) => x
  const tree = await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: REQUESTS_PANE }).handler(dollar, { requestId: REQUESTS_PANE }, next as Next<Events['ui.render']>)
  return {
    screen: drawScreen(tree as Parameters<typeof drawScreen>[0], 240).join('\n'),
    unfoldAll: () => { for (const button of buttons(tree)) (button.props['onPress'] as () => void)() },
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
  expect(lineOf(screen, 'fix the totals')).toContain('▸ fusionnée 07/12')
  expect(lineOf(screen, 'send the invoice twice')).toContain('▸ prouvée 01/07')
  expect(lineOf(screen, 'the lost subject')).toContain('▸ illisible 15/01 the lost subject — ligne 99 introuvable')
  expect(lineOf(screen, 'where is the key')).toContain('▸ close 07/12')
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

test('a request is not « fusionnée » while a row of it is left to do, nor on a pull request that is not its own', async () => {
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

test('a list taller than the pane has a scroll track on its right edge, sized by the rows drawn, then by the host\'s own count', async () => {
  const hooks = capture(registerPane as (on: On<World>) => void)
  const dollar = world(withMore([todo(`a long request ${'and its many words '.repeat(12)}`, '2026-12-07T08:00:00Z')]))
  const next = async (x: unknown) => x
  const render = async (bodyRows: number) => await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: REQUESTS_PANE })
    .handler(dollar, { requestId: REQUESTS_PANE, props: { bodyColumns: 50, scroll: { offset: 0, bodyRows } } } as never, next as Next<Events['ui.render']>) as Tree
  // The thumb of the track drawn at the window's own rows, null with no track.
  const thumb = (tree: Tree): boolean[] | null => {
    const track = [tree.props['children']].flat().find(kid => (kid as Tree).props['position'] === 'absolute') as Tree | undefined
    return track ? (track.props['children'] as Tree[]).map(cell => cell.props['children'] === '█') : null
  }
  for (const button of buttons(await render(200))) (button.props['onPress'] as () => void)()
  expect(thumb(await render(200))).toBe(null)
  const tree = await render(10)
  expect(tree.props['paddingRight']).toBe(2)
  expect(thumb(tree)).toEqual(scrollTrack(0, 10, drawScreen(tree as Parameters<typeof drawScreen>[0], 50).length))
  await hookOf(hooks, 'ui.scroll', { component: 'Pane', requestId: REQUESTS_PANE })
    .handler(dollar, { requestId: REQUESTS_PANE, contentRows: 400 } as never, next as Next<Events['ui.scroll']>)
  expect(thumb(await render(10))).toEqual(scrollTrack(0, 10, 400))
})

test('the tab closed, its clock stops', async () => {
  const hooks = capture(registerPane as (on: On<World>) => void)
  const dollar = world(files())
  const next = async (x: unknown) => x
  const close = () => hookOf(hooks, 'ui.close', { id: REQUESTS_PANE }).handler(dollar, { id: REQUESTS_PANE } as never, next as Next<Events['ui.close']>)
  await close()
  let running = 0
  dollar.clock.every = () => { running++; return { cancel: () => { running-- } } }
  await drawn(dollar)
  expect(running).toBe(1)
  await close()
  expect(running).toBe(0)
})
