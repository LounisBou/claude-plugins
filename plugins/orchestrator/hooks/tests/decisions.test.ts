// hooks/tests/decisions.test.ts
// « Décisions » settled from the tab over a faked $: what each card asks of him, its buttons, and what a press writes and tells.
import { expect, test } from 'claude-code/testing'
import { FOR_YOU_PANE, cardsWindow, drawCards, readWaiting, stopCounts } from '../for-you-pane.ts'
import { ANSWERED_MS, DECISIONS_FILE, laterTimes } from '../decisions.ts'
import { callTodo } from '../todo.ts'
import { addTodo, dueTodos, parseWait, todoItems, type TodoItem } from '../todo-format.ts'
import { drawScreen } from './screen.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { hostOf } from '../../core/capture.ts'

const HOME = '/tmp/decisions-home'
const ROOT = `${HOME}/.claude/claude-orchestrator`
const LIST = `${ROOT}/todo/Coord: general.jsonl`
// 18:40 in Paris, in winter.
const NOW = Date.parse('2027-01-02T17:40:00Z')
const iso = (at: number) => new Date(at).toISOString()

const trial = (over: object = {}): string => {
  const read = parseWait({ waits_on: 'ouvrir la page sur votre téléphone', why: 'seul un vrai téléphone le dit', until: '2027-01-02T18:00:00Z', deadline: '2027-01-03T18:00:00Z', him: true, ...over }, new Date(NOW))
  if ('error' in read || !read.waits) throw new Error('no wait')
  return addTodo('', { words: 'prépare les essais', label: 'Essai de « Regarder ensemble »', said_at: iso(NOW), from: 'Coord: general', owner: { waits: read.waits } }, new Date(NOW)).text
}

const MERGE = JSON.stringify({ role: 'orchestrator', name: 'Orch: billing', repo: null, context_percent: 1, context_tokens: 1, window: 1, model: 'm', busy: false, updated_at: iso(NOW),
  unattended: { at: iso(NOW), line: null, unread: [], prs: [{ repo: 'acme/api', pr: 7, since: iso(NOW), waits: { why: 'ready' } }], findings: [{ id: 61, subject: 'a lost file' }] } })

type Tree = { type: string; props: Record<string, unknown> }
const buttons = (node: unknown): Tree[] => {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(buttons)
  const tree = node as Tree
  return [...(tree.type === 'Button' ? [tree] : []), ...buttons(tree.props?.['children'])]
}

function world(entries: [string, string][], isReached = true) {
  stopCounts()
  cardsWindow.reset()
  const files = new Map(entries)
  const sent: { to: string; text: string }[] = []
  const clock = { now: NOW }
  const element = (type: string) => (props: object) => ({ type, props })
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me', send: async (message: { to: string; text: string }) => { sent.push(message); return isReached ? { isDelivered: true as const } : { isDelivered: false as const, reason: 'no such session' } } },
    prompt: { submit: async () => ({}) },
    clock: { now: async () => clock.now, sleep: async () => undefined, after: () => ({ cancel: () => undefined }) },
    ui: { invalidate: () => undefined, panes: async () => [], resolve: () => ({ Box: element('Box'), Text: element('Text'), Link: element('Link'), Button: element('Button') }) },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: 1, mtimeMs: 1 } },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/')).map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const done = { exitCode: 0, stdout: '', stderr: '' }
        if (logLineOf(argv) !== null) return done
        const paths = argv.slice(1).filter(one => one.startsWith('/'))
        if (argv[0] === 'mv') { files.set(paths[1]!, files.get(paths[0]!)!); files.delete(paths[0]!) }
        if (argv[0] === 'rm') for (const path of paths) files.delete(path)
        return lockRun(argv, files) ?? done
      },
    },
  })
  const tree = async (columns = 100) => await drawCards(dollar, { requestId: FOR_YOU_PANE, props: { bodyColumns: columns, scroll: { offset: 0, bodyRows: 200 } } }, FOR_YOU_PANE, clock.now) as Tree
  const screen = async () => drawScreen(await tree() as Parameters<typeof drawScreen>[0], 100).join('\n')
  const labels = async () => buttons(await tree()).map(one => String(one.props['label']))
  const press = async (label: string) => {
    const found = buttons(await tree()).find(one => one.props['label'] === label)
    if (!found) throw new Error(`no button ${label}`)
    await (found.props['onPress'] as () => unknown)()
  }
  const item = (): TodoItem => todoItems(files.get(LIST)!)[0]!
  return { dollar, files, sent, clock, screen, labels, press, item, tree }
}

test('a trial says what it asks of him and why, with its buttons, and « C’est fait » takes it off and tells its session', async () => {
  const { screen, labels, press, item, sent } = world([[LIST, trial()]])
  const shown = await screen()
  for (const said of ['Essai de « Regarder ensemble »', 'À faire : ouvrir la page sur votre téléphone', 'Pourquoi : seul un vrai téléphone le dit']) expect(shown).toContain(said)
  expect(await labels()).toEqual(['C’est fait', 'Ça ne marche pas', 'Expliquez-moi', 'Plus tard', 'Abandonner'])
  await press('C’est fait')
  expect(await screen()).toContain('Aucune décision à prendre.')
  expect(item().state).toBe('open')
  expect(item().waits?.him).toBe(undefined)
  expect(sent.map(one => one.to)).toEqual(['Coord: general'])
  expect(sent[0]!.text).toContain('pressed « C’est fait » in his « Décisions » tab at 18 h 40 (Paris), on: Essai de « Regarder ensemble »')
  // Told already: the beat tells it no second time.
  expect(dueTodos([item()], NOW)).toEqual([])
})

test('an answer its session could not be sent stays due in its list, for its beat to tell', async () => {
  const { press, item } = world([[LIST, trial()]], false)
  await press('Expliquez-moi')
  expect(dueTodos([item()], NOW).map(one => one.item.waits?.on)).toEqual(['his answer, given in « Décisions »: « Expliquez-moi » at 18 h 40 (Paris)'])
})

test('a trial put off is shown again at the hour he picked, and not before', async () => {
  const { dollar, clock, screen, labels, press, item, sent } = world([[LIST, trial()]])
  await press('Plus tard')
  expect((await labels()).slice(-3)).toEqual(['Dans 1 h', 'Ce soir, 20 h', 'Demain, 9 h'])
  await press('Ce soir, 20 h')
  expect(item().waits).toMatchObject({ shown: '2027-01-02T19:00:00Z', until: '2027-01-02T19:00:00Z', deadline: '2027-01-03T18:00:00Z' })
  expect(await screen()).toContain('Aucune décision à prendre.')
  expect(sent).toEqual([])
  clock.now = Date.parse('2027-01-02T19:00:00Z')
  expect((await readWaiting(dollar, undefined, clock.now)).entries.map(one => one.what)).toEqual(['Essai de « Regarder ensemble »'])
})

test('a trial recorded with show_at is shown from that hour, and show_at goes with him alone', async () => {
  const { dollar, clock } = world([[LIST, trial({ show_at: '2027-01-02T19:00:00Z' })]])
  expect((await readWaiting(dollar, undefined, clock.now)).entries).toEqual([])
  clock.now = Date.parse('2027-01-02T19:00:30Z')
  expect((await readWaiting(dollar, undefined, clock.now)).entries.length).toBe(1)
  const dates = { waits_on: 'x', why: 'y', until: iso(NOW), deadline: iso(NOW) }
  expect(parseWait({ ...dates, show_at: iso(NOW) })).toHaveProperty('error')
  expect(parseWait({ ...dates, him: true, show_at: 'ce soir' })).toHaveProperty('error')
  expect((await callTodo(dollar, { action: 'nothing' })).isError).toBe(true)
})

test('« Abandonner » asks for a second press, then closes the to-do and tells its session', async () => {
  const { press, labels, item, sent } = world([[LIST, trial()]])
  await press('Abandonner')
  expect(item().state).toBe('open')
  expect(await labels()).toContain('Confirmer : abandonner')
  await press('Confirmer : abandonner')
  expect(item().state).toBe('closed')
  expect(item().verdict).toContain('dropped: ')
  expect(sent.length).toBe(1)
})

test('a merge and a finding are answered from the tab: kept in the file, told to their session, no longer counted for an hour', async () => {
  const { dollar, clock, files, screen, press, sent } = world([[`${ROOT}/store/sessions/s-orch`, MERGE]])
  expect(await screen()).toContain('À faire : accepter ou refuser cette fusion.')
  await press('Fusionner')
  expect(sent).toEqual([])
  await press('Confirmer : fusionner')
  await press('À corriger')
  expect(sent.map(one => one.text.split('\n')[0])).toEqual([
    '[module] The operator pressed « Fusionner » in his « Décisions » tab at 18 h 40 (Paris), on: api#7 · Ready',
    '[module] The operator pressed « À corriger » in his « Décisions » tab at 18 h 40 (Paris), on: a lost file (ligne 61)',
  ])
  expect(files.get(`${ROOT}/${DECISIONS_FILE}`)!.trim().split('\n').map(line => JSON.parse(line).answer)).toEqual(['Fusionner', 'À corriger'])
  expect(await screen()).toContain('Répondu à 18 h 40 : « Fusionner ». « Orch: billing » s’en occupe.')
  expect((await readWaiting(dollar, undefined, clock.now)).entries.every(one => one.shown)).toBe(true)
  clock.now += ANSWERED_MS
  expect((await readWaiting(dollar, undefined, clock.now)).entries.some(one => one.shown)).toBe(false)
})

test('an answer that reaches nobody is said under its card, which keeps its buttons', async () => {
  const { files, screen, labels, press } = world([[`${ROOT}/store/sessions/s-orch`, MERGE]], false)
  await press('À laisser')
  expect(await screen()).toContain('Pas enregistré : no such session')
  expect(await labels()).toContain('À laisser')
  expect(files.has(`${ROOT}/${DECISIONS_FILE}`)).toBe(false)
})

test('the hours offered are ahead of now, in Paris time, in summer as in winter', () => {
  const at = (now: string) => laterTimes(Date.parse(now)).map(one => iso(one.at).slice(0, 16))
  expect(at('2027-01-02T17:40:00Z')).toEqual(['2027-01-02T18:40', '2027-01-02T19:00', '2027-01-03T08:00'])
  expect(at('2027-07-31T19:30:00Z')).toEqual(['2027-07-31T20:30', '2027-08-01T07:00'])
})

test('on a narrow pane the buttons take several rows, each brought into view on its own', async () => {
  const { tree } = world([[LIST, trial()]])
  const screen = drawScreen(await tree(40) as Parameters<typeof drawScreen>[0], 40)
  const at = (label: string) => screen.findIndex(line => line.includes(label))
  expect(at('C’est fait')).toBeGreaterThan(0)
  expect(at('Abandonner')).toBeGreaterThan(at('C’est fait'))
})
