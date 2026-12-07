// hooks/tests/for-you-pane.test.ts
// The « À vous » tab over a faked $: it lists what waits on the operator alone, with since when and the
// tab to act in, and nothing that waits on nobody.
import { expect, test } from 'claude-code/testing'
import { FOR_YOU_PANE, register as registerPane, retitleForYou, showForYou } from '../for-you-pane.ts'
import { addTodo, deferTodo, parseOwner, waitTodo, type TodoWait } from '../todo-format.ts'
import { drawScreen } from './screen.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { Events, Host, Next, Noun, On } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/for-you-home'
const ROOT = `${HOME}/.claude/claude-orchestrator`
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()

const row = (name: string, role: string, over: object = {}) => JSON.stringify({ role, name, repo: null, context_percent: 1, context_tokens: 1, window: 1, model: 'm', busy: false, updated_at: iso(1), ...over })

const asked = (id: string, subject: string, over: object = {}) => JSON.stringify({
  v: 2, id, subject, context: 'context', ask: 'which?', choices: [], recommended: null, why: null, blocks: 'the release', seq: 1,
  sender: { session: 's-orch', name: 'Orch: billing', role: 'orchestrator', machine: 'box-1' }, status: 'open', at: iso(20), answer: null, ...over,
})

// Four items: asked of him, then re-waited without the mark, then put off, then waiting on someone else.
function todos(): string {
  const now = new Date()
  const wait = (on: string, him: boolean) => {
    const owned = parseOwner({ waits_on: on, why: `why ${on}`, until: '2099-01-01T00:00:00Z', deadline: '2099-01-02T00:00:00Z', ...(him ? { him: true } : {}) }, 'Audit: billing')
    if ('error' in owned) throw new Error(owned.error)
    return owned.owner
  }
  let text = ''
  for (const [on, him] of [['try the export', true], ['try the import', true], ['try the search', true], ['the nightly run', false]] as const) {
    text = addTodo(text, { words: on, said_at: iso(30), from: 'Audit: billing', owner: wait(on, him) }, now).text
  }
  const again = waitTodo(text, 2, wait('the import, later', false).waits as TodoWait)
  if ('error' in again) throw new Error(again.error)
  const off = deferTodo(again.text, 3, 'next week')
  if ('error' in off) throw new Error(off.error)
  return off.text
}

function world(files: Map<string, string>) {
  const panes = new Map<string, string>()
  const element = (type: string) => (props: object) => ({ type, props })
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me' },
    clock: { now: async () => Date.now(), sleep: async () => undefined, after: () => ({}), every: () => ({ cancel: () => undefined }) },
    ui: {
      open: async (pane: { id: string; title: string }) => { panes.set(pane.id, pane.title); return { isPlaced: true as const } },
      close: async (pane: { id: string }) => { panes.delete(pane.id) },
      panes: async () => [...panes].map(([id, title]) => ({ id, title })),
      invalidate: () => undefined,
      resolve: () => ({ Box: element('Box'), Text: element('Text'), Link: element('Link'), Button: element('Button') }),
    },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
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
  return { dollar, panes }
}

async function drawn(dollar: World): Promise<string> {
  const hooks = capture(registerPane as (on: On<World>) => void)
  const next = async (x: unknown) => x
  const tree = await hookOf(hooks, 'ui.render', { component: 'Pane', requestId: FOR_YOU_PANE }).handler(dollar, { requestId: FOR_YOU_PANE }, next as Next<Events['ui.render']>)
  return drawScreen(tree as Parameters<typeof drawScreen>[0], 120).join('\n')
}

test('the tab lists the dialogs, the questions, the merges and the trials that wait on him, with since when and the tab, and nothing else', async () => {
  const files = new Map<string, string>([
    [`${ROOT}/store/sessions/s-orch`, row('Orch: billing', 'orchestrator', {
      unattended: { at: iso(5), line: null, unread: [], prs: [
        { repo: 'acme/api', pr: 7, since: iso(50), waits: { why: 'ready' } },
        { repo: 'acme/api', pr: 8, since: iso(50), waits: { why: 'hold' } },
        { repo: 'acme/api', pr: 9, since: iso(50) },
      ] },
    })],
    [`${ROOT}/store/sessions/s-work`, row('Agent: parser', 'worker')],
    [`${ROOT}/store/waits/s-work`, JSON.stringify({ name: 'Agent: parser', pid: null, waiting: 'operator', blocks: 'permission dialog: Bash rm -r build', waiting_since: iso(38) })],
    [`${ROOT}/store/remote-rows/Orch__far`, JSON.stringify({ name: 'Orch: far', role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 1, waiting: 'operator', blocks: 'permission dialog: AskUserQuestion', waiting_since: iso(125), updated_at: iso(2), machine: 'box-2', repo: null, prs: [] })],
    [`${ROOT}/round/q-open.json`, asked('q-open', 'Which export format')],
    [`${ROOT}/round/q-done.json`, asked('q-done', 'An answered subject', { status: 'answered', answer: { text: 'A', by: 'pane', at: iso(1), settler: 'Coord: main' } })],
    [`${ROOT}/todo/Audit: billing.jsonl`, todos()],
    [`${ROOT}/remote-machines.json`, JSON.stringify({ version: 1, machines: { 'box-2': 'box-2' } })],
  ])
  const { dollar, panes } = world(files)
  await showForYou(dollar, false)
  const screen = await drawn(dollar)
  for (const said of [
    'Autorisations (2)', 'Bash rm -r build', '38 min', 'onglet Agent: parser', 'AskUserQuestion', '2 h 05', 'onglet Orch: far · box-2',
    'Questions à trancher (1)', 'Which export format', 'bloque : the release', '20 min', 'onglet Orch: billing',
    'Fusions à valider (1)', 'api#7 · Ready', '50 min',
    'Essais demandés (1)', 'try the export', 'bloque : why try the export', 'onglet Audit: billing',
    'box-2 : non portés jusqu',
  ]) expect(screen).toContain(said)
  for (const unsaid of ['api#8', 'api#9', 'An answered subject', 'try the import', 'the import, later', 'try the search', 'nightly']) expect(screen).not.toContain(unsaid)

  await retitleForYou(dollar)
  expect(panes.get(FOR_YOU_PANE)).toBe('À vous (5)')
})
