// hooks/tests/pane.test.ts
// The supervision pane: the store's rows sorted by rotation urgency (past the
// gate first, then fill descending), the label the spec names (name, role, the
// fill against the gate, the reading's age) the commands print, and the wiring
// over a faked $ — no pane opened on any start, the pane opened by the
// command in a coordinator session (the orchestrators) or an orchestrator
// session (its own agents) alone, or put as its role left it at a successor's
// first turn, never by itself, and a coordinator's round's
// first question drawn under its rows, the
// measure's side reads bounded so a walk that cannot answer in time costs the row
// its name, never the measure.
import { expect, test, type Reply } from 'claude-code/testing'
import { capture, hostOf, type Captured } from '../../core/capture.ts'
import { fieldsOf, type Events, type FsEntry, type Host, type Noun, type On, type ProcessRunInit, type UiElements } from '../../core/host.ts'
import { agentPaneRows, paneRows, parseSessionRow, readRound, scrollTrack, standstillLines, wrapWords, register as registerSupervision, registerWake, registerPaneTool, registerStartState, forgetViews, SUPERVISION_TOOL, PANE_MAIN_THREAD_ONLY, type SessionRow } from '../supervision.ts'
import { askedInTurn, readAsked, settle } from '../question.ts'
import { receiveAsked, resendReplies } from '../remote-asked.ts'
import { forgetPulls, PULL_BOUND_MS, PULL_COMMAND } from '../remote-pull.ts'
import { type RoundEntry } from '../round.ts'
import { hostRecordOf } from '../session-name.ts'
import { register as registerAll } from '../register.ts'
import { statusText } from '../commands.ts'
import { DECLARATIONS } from '../wait.ts'
import { PANE_ASKED_FILE, PANE_ASKED_LIFE_MS, PANE_ASKED_MS, register as registerPaneAsked } from '../pane-asked.ts'
import { register as registerWaitDeadline } from '../wait-deadline.ts'
import { proseNeeds, proseQuestions, register as registerProse } from '../prose.ts'
import { logLineOf, blockOf, lockRun } from './fakes.ts'
import { drawScreen, textOf } from './screen.ts'
import { monthFile } from '../op-question-format.ts'
import { BAR_ROWS, PANE_IDS } from '../tabs.ts'
import { GLUED_BLOCKS } from './fixtures.ts'

const HOME = '/tmp/h'
const SESSIONS = `${HOME}/.claude/claude-orchestrator/store/sessions`

// --- the rows -------------------------------------------------------------------------------

test('rows sort by rotation urgency', () => {
  const rows = paneRows({
    'sessions/a': { role: 'worker', name: 'Agent: low', context_percent: 30, context_tokens: 30000, window: 100000, model: 'a-model', busy: false, updated_at: 't', repo: 'r' },
    'sessions/b': { role: 'worker', name: 'Agent: hot', context_percent: 85, context_tokens: 85000, window: 100000, model: 'a-model', busy: true, updated_at: 't', repo: 'r' },
  })
  expect(rows[0]!.label).toContain('Agent: hot')
  expect(rows[0]!.label).toContain('85%')
})

// A row with every figure a real measure writes, overridable field by field.
function row(over: {
  role?: SessionRow['role']
  name?: string | null
  repo?: string | null
  context_percent?: number
  context_tokens?: number
  window?: number
  busy?: boolean
  updated_at?: string
} = {}): SessionRow {
  return {
    // `in`, not `??`: a row may carry an explicit null role, and `??` would
    // read it back as the default agent.
    role: 'role' in over ? over.role : 'worker',
    name: 'name' in over ? over.name : null,
    repo: over.repo ?? null,
    context_percent: over.context_percent ?? 0,
    context_tokens: over.context_tokens ?? 0,
    window: over.window ?? 100000,
    model: 'a-model',
    busy: over.busy ?? false,
    updated_at: over.updated_at ?? new Date().toISOString(),
  }
}

test('the fill descends', () => {
  const rows = paneRows({
    'sessions/low': row({ context_percent: 30 }),
    'sessions/mid': row({ context_percent: 50 }),
    'sessions/hot': row({ context_percent: 85 }),
    'sessions/full': row({ context_percent: 95 }),
  })
  const fills = rows.map(r => / (\d+)%/.exec(r.label)?.[1])
  expect(fills).toEqual(['95', '85', '50', '30'])
})

test('the label carries the name, the role, the fill and the reading age', () => {
  const rows = paneRows({
    'sessions/named': row({ name: 'Agent: one', context_percent: 30, updated_at: new Date(Date.now() - 65000).toISOString() }),
    'sessions/quiet': row({ role: null, updated_at: 't' }),
  })
  const named = rows.find(r => r.label.includes('Agent: one'))!
  expect(named.label).toContain('worker')
  expect(named.label).toContain('30%')
  expect(named.label).toContain('1m')
  expect(named.label).not.toContain('NaN')
  const quiet = rows.find(r => !r.label.includes('Agent: one'))!
  expect(quiet.label).toContain('unnamed')
  expect(quiet.label).toContain('no role')
  expect(quiet.label).not.toContain('NaN')
})

test('an orchestrator\'s agents sort like the store rows, an unmeasured one last', () => {
  const rows = agentPaneRows([
    { name: 'Agent: fresh', status: 'busy', row: null },
    { name: 'Agent: low', status: 'idle', row: row({ context_percent: 20 }) },
    { name: 'Agent: full', status: 'busy', row: row({ context_percent: 35, context_tokens: 350000, window: 1000000 }) },
  ])
  expect(rows.map(r => r.label.split(' · ')[0])).toEqual(['Agent: full', 'Agent: low', 'Agent: fresh'])
  expect(rows[0]!.label).toContain('busy · 35%')
  expect(rows[2]!.label).toBe('Agent: fresh · busy · not measured yet')
})

test('the host record gives the id, the name without a quoted rename\'s quotes, the status', () => {
  expect(hostRecordOf('{"sessionId":"s-1","name":"\\"Orch: PTI\\"","status":"busy"}'))
    .toEqual({ sessionId: 's-1', name: 'Orch: PTI', status: 'busy' })
  expect(hostRecordOf('{"sessionId":"s-2","status":"waiting"}')).toEqual({ sessionId: 's-2', name: null, status: null })
  expect(hostRecordOf('not json')).toBeNull()
})

// --- the wiring -----------------------------------------------------------------------------

// The harness hands a test a $ of its own, reduced — neither fs nor process
// among its nouns — so the pane is exercised over a complete fake: an
// in-memory file map holding the store, recorded runs, a recorded ui.open.
type Fx = {
  dollar: World
  files: Map<string, string>
  ran: string[]
  written: string[]
  opened: object[]
  closed: object[]
  env: Record<string, string>
  timers: { ms: number; fn: () => void; cancelled: boolean }[]
  invalidated: string[]
  focused: { requestId: string; key: string }[]
  scrolled: { to: unknown; in?: string }[]
  later: { ms: number; fn: () => unknown; cancelled: boolean }[]
  state: Map<string, unknown>
  submitted: string[]
  tools: { name: string; isDeferred?: boolean; inputSchema?: unknown }[]
  notices: string[]
  tabs: Set<string>
}

function fakeDollar(over: {
  launchName?: string | null
  origin?: string
  hangWalk?: boolean
} = {}): Fx {
  const files = new Map<string, string>()
  const ran: string[] = []
  const written: string[] = []
  const opened: object[] = []
  const closed: object[] = []
  const open = new Set<string>()
  const titles = new Map<string, string>()
  const env: Record<string, string> = { HOME, ORCHESTRATOR_HOST_CLI: 'hostcli' }
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = []
  const invalidated: string[] = []
  const focused: { requestId: string; key: string }[] = []
  const scrolled: { to: unknown; in?: string }[] = []
  const later: { ms: number; fn: () => unknown; cancelled: boolean }[] = []
  // What the module submitted to its own session: the wake of a coordinator.
  const submitted: string[] = []
  // The tools the module registered at a start.
  const tools: { name: string; isDeferred?: boolean; inputSchema?: unknown }[] = []
  // The lines the module drew in its session's transcript ($.ui.log): no model turn.
  const notices: string[] = []
  // The host's $.state for the session: it outlives the module's own variables.
  const state = new Map<string, unknown>()
  const dollar = hostOf({
    state: {
      get: async (ref: { plugin: string; key: string }) => ({ value: state.get(`${ref.plugin}/${ref.key}`), version: 0 }),
      set: async (ref: { plugin: string; key: string }, value: unknown) => {
        state.set(`${ref.plugin}/${ref.key}`, value)
        return { isSet: true, version: 1 }
      },
    },
    session: {
      id: async () => 's-one',
      root: async () => '/work/belt',
      usage: async () => ({ context: { tokens: 30000, window: 100000, percent: 30 } }),
      model: async () => 'a-model',
    },
    env: { get: async (name: string) => env[name] },
    plugin: { root: '/plugins/orch-root' },
    prompt: { submit: async (args: { text: string }) => { submitted.push(args.text) } },
    tool: { register: async (spec: { name: string }) => { tools.push(spec) } },
    command: { register: async () => undefined },
    fs: {
      read: async (p: string) => {
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return text
      },
      write: async (p: string, text: string) => {
        files.set(p, text)
      },
      stat: async (p: string) => {
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return { kind: 'file', size: text.length, mtimeMs: 0 }
      },
      list: async (dir: string) => {
        const names = new Set<string>()
        for (const p of files.keys()) {
          if (!p.startsWith(`${dir}/`)) continue
          const rest = p.slice(dir.length + 1)
          if (rest) names.add(rest.split('/')[0] ?? rest)
        }
        return [...names].map((name): FsEntry => {
          const text = files.get(`${dir}/${name}`)
          return text !== undefined
            ? { name, kind: 'file', size: text.length, mtimeMs: 0, isLink: false }
            : { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
        })
      },
      exists: async (p: string) => files.has(p),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const locked = lockRun(argv, files)
        if (locked) return locked
        const line = logLineOf(argv)
        if (line !== null) {
          written.push(line)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        const block = blockOf(argv, (p: string) => files.get(p) ?? '')
        if (block !== null) return { exitCode: 0, stdout: block, stderr: '' }
        ran.push(argv.join(' '))
        // The module's atomic write renames its temporary file into place.
        const [, , from = '', to = ''] = argv
        if (argv[0] === 'mv' && argv[1] === '-f' && files.has(from)) {
          files.set(to, files.get(from)!)
          files.delete(from)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'rm' && argv[1] === '-f') {
          for (const p of argv.slice(2)) files.delete(p)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'sh') {
          if (over.hangWalk) return new Promise<never>(() => undefined)
          return { exitCode: 0, stdout: '123 ttys001\n', stderr: '' }
        }
        if (argv[0] === 'ps' && argv[1] === '-A') {
          // The machine's live pids: this session's host process and an agent's.
          return { exitCode: 0, stdout: '  501\n  777\n', stderr: '' }
        }
        if (argv[0] === 'ps' && argv[1] === '-t' && argv[2] !== 'ttys001') {
          // Another tab's host process: an agent's, pid 777.
          return { exitCode: 0, stdout: '  777 hostcli\n', stderr: '' }
        }
        if (argv[0] === 'ps' && argv[1] === '-t') {
          const name = over.launchName === null ? null : (over.launchName ?? 'Agent: belt-p3')
          return { exitCode: 0, stdout: name ? `  501 hostcli --name ${name}\n` : '  501 hostcli\n', stderr: '' }
        }
        if (argv[0] === 'git' && argv[1] === 'remote') {
          return over.origin ? { exitCode: 0, stdout: `${over.origin}\n`, stderr: '' } : { exitCode: 128, stdout: '', stderr: 'no origin' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
    clock: {
      every: (ms: number, fn: () => void) => {
        const timer = { ms, fn, cancelled: false, cancel: () => { timer.cancelled = true } }
        timers.push(timer)
        return timer
      },
      after: (ms: number, fn: () => unknown) => {
        const timer = { ms, fn, cancelled: false }
        later.push(timer)
        return { cancel: () => { timer.cancelled = true } }
      },
    },
    ui: {
      open: async (pane: { id: string; title?: string }) => {
        if (pane.id === 'supervision') opened.push(pane)
        open.add(pane.id)
        titles.set(pane.id, pane.title ?? '')
        return { isPlaced: true }
      },
      close: async (pane: { id: string }) => {
        if (pane.id === 'supervision') closed.push(pane)
        open.delete(pane.id)
      },
      panes: async () => [...open].map(id => ({ id, title: titles.get(id) ?? '' })),
      toast: () => undefined,
      log: (text: string) => { notices.push(text) },
      invalidate: (what: string) => { invalidated.push(what) },
      focus: async (args: { requestId: string; key: string }) => {
        focused.push(args)
        return {}
      },
      scroll: async (args: { to: unknown; in?: string }) => {
        scrolled.push(args)
        return {}
      },
      // The mobile table has no Input and no Select, as the reference says; the terminal's,
      // the desktop's and the editor's have both.
      resolve: (e): UiElements => ({
        Box: props => ({ type: 'Box', props }),
        Text: props => ({ type: 'Text', props }),
        Button: props => ({ type: 'Button', props }),
        Link: props => ({ type: 'Link', props }),
        ...(fieldsOf(e)?.['surface'] === 'mobile' ? {} : {
          Input: props => ({ type: 'Input', props }),
          Select: props => ({ type: 'Select', props }),
        }),
      }),
    },
  })
  return { dollar, files, ran, written, opened, closed, env, timers, invalidated, focused, scrolled, later, state, submitted, tools, notices, tabs: open }
}

// The host every hook under test is handed: each noun, those the fake does not set throwing.
type World = Host<Noun>
// A captured hook as a test calls it: the fake's $, an event as the test writes it, a next of the
// test's own. A hook the module does not register reads undefined at run time.
type Call = (dollar: World, e: object, next?: (e: never) => unknown) => Promise<Reply>
type Handlers = { readonly [K in keyof Events]: Call }
const callOf = <H>(hook: Captured<H>): Call =>
  async (dollar, e, next) => (await hook.handler(dollar as H, e as never, next as never)) as Reply

function mounted<H>(register: (on: On<H>) => void): {
  handlers: Handlers
  matchers: Partial<Record<keyof Events, object | undefined>>
} {
  const handlers: Partial<Record<keyof Events, Call>> = {}
  const matchers: Partial<Record<keyof Events, object | undefined>> = {}
  for (const hook of capture(register)) {
    handlers[hook.event] = callOf(hook)
    matchers[hook.event] = hook.matcher
  }
  return { handlers: handlers as Handlers, matchers }
}

const startEvent = { cwd: '/tmp/w', surface: 'terminal', isInteractive: true }

// The composed chain, one list per event, driven in registration order — the
// order the host drives the chain itself.
function composedChains(): Partial<Record<keyof Events, Call[]>> {
  const chains: Partial<Record<keyof Events, Call[]>> = {}
  for (const hook of capture(registerAll)) (chains[hook.event] ??= []).push(callOf(hook))
  return chains
}

async function drive(chains: Partial<Record<keyof Events, Call[]>>, event: keyof Events, dollar: World, e: object) {
  const chain = chains[event] ?? []
  const run = async (i: number, ev: object): Promise<unknown> => {
    const hook = chain[i]
    return hook === undefined ? ev : hook(dollar, ev, (x: object) => run(i + 1, x))
  }
  return run(0, e)
}

test('no start opens the pane, whatever the role', async () => {
  // The operator's ruling: nothing is placed on screen unasked. Supervision
  // registers no start handler, and a start driven through the whole composed
  // chain opens nothing, a coordinator's included.
  const { handlers } = mounted(registerSupervision)
  expect(handlers['session.start']).toBeUndefined()
  const chains = composedChains()
  for (const launchName of ['Coord: main', 'Orch: phase-3', 'Agent: belt-p3']) {
    const fx = fakeDollar({ launchName })
    await drive(chains, 'session.start', fx.dollar, startEvent)
    expect(fx.opened).toEqual([])
  }
})

test('/supervision opens one pane in every session and closes it', async () => {
  const { handlers, matchers } = mounted(registerSupervision)
  expect(matchers['command.run']).toEqual({ command: 'supervision' })
  expect(matchers['ui.render']).toEqual({ component: 'Pane', requestId: [...PANE_IDS] })
  for (const launchName of ['Coord: main', 'Orch: phase-3', 'Agent: belt-p3', 'Audit: belt']) {
    const fx = fakeDollar({ launchName })
    const isRole = /^(Coord|Orch)/.test(launchName)
    const said = await handlers['command.run'](fx.dollar, supervisionRun)
    if (isRole) expect(said).toEqual({ text: `Supervision pane opened; tabs: ${launchName.startsWith('Coord') ? 'Sessions' : 'Workers'}, Questions, Réponses, Décisions, Demandes; type /supervision again to close it.` })
    expect(fx.opened).toEqual([{ id: 'supervision', title: `Supervision · ${isRole ? 'Sessions' : 'Questions'}`, focus: true }])
    expect([...fx.tabs]).toEqual(['supervision'])
    // Typed again, the command closes the pane it opened.
    expect(await handlers['command.run'](fx.dollar, supervisionRun)).toEqual({ text: `${isRole ? 'Supervision' : 'Questions'} pane closed.` })
    expect([...fx.tabs]).toEqual([])
    expect(fx.opened.length).toBe(1)
  }
})

test('a question waiting opens the pane on « Questions », none of it in Sessions', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low', context_percent: 30 })) + '\n')
  const waiting = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')
  fx.files.set(`${ROUND}/${waiting.id}.json`, JSON.stringify(waiting) + '\n')
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.opened).toEqual([{ id: 'supervision', title: 'Supervision · Questions', focus: true }])
  const drawn = async (title: string) => JSON.stringify(await handlers['ui.render'](fx.dollar, { ...renderEvent, props: { title } }, passed))
  expect(await drawn('Supervision · Questions')).toContain('Questions for you — 1 pending')
  expect(await drawn('Supervision · Sessions')).toContain('Orch: low')
  expect(await drawn('Supervision · Sessions')).not.toContain('Questions for you')
})

test('the bar frames every tab over the window wherever it scrolled, first in the tree over « Réponses », the shown one open onto its content, and a press shows another with nothing submitted', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Coord: main' })
  await handlers['command.run'](fx.dollar, supervisionRun)
  const tabs = async (title: string, bodyColumns: number) => {
    const tree = await handlers['ui.render'](fx.dollar, { ...renderEvent, props: { title, bodyColumns, scroll: { offset: 7, bodyRows: 20 } } }, passed) as unknown as El
    // « Sessions » and « Réponses » are on the module's own window: its tree is as tall as the pane, the bar its first rows.
    const bar = kidsOf(tree)[0]!
    expect([tree.props['paddingTop'], tree.props['height'], bar.props['position'], bar.props['top']])
      .toEqual([undefined, 20, undefined, undefined])
    return { lines: kidsOf(bar).map(line => textOf(line as never)), buttons: kidsOf(kidsOf(bar)[1]!).filter(kid => kid.type === 'Button') }
  }
  const { lines, buttons } = await tabs('Supervision · Sessions', 76)
  expect(lines).toEqual([
    '╭──────────╮ ╭───────────╮ ╭──────────╮ ╭───────────╮ ╭──────────╮        ',
    '│ Sessions │ │ Questions │ │ Réponses │ │ Décisions │ │ Demandes │        ',
    '╯          ╰─┴───────────┴─┴──────────┴─┴───────────┴─┴──────────┴────────',
  ].map(line => line.padEnd(76, line.at(-1))))
  const before = fx.opened.length
  buttons[2]!.props.onPress!()
  for (let i = 0; i < 20 && fx.scrolled.length === 0; i++) await new Promise(done => setTimeout(done, 1))
  expect(fx.opened.slice(before)).toEqual([{ id: 'supervision', title: 'Supervision · Réponses' }])
  expect(fx.scrolled).toEqual([{ to: 'start', in: 'supervision' }])
  fx.later.length = 0
  await tabs('Supervision · Réponses', 76)
  for (const timer of fx.later.filter(one => one.ms < 1000)) await timer.fn()
  const ring = { requestId: 'supervision', key: 'tab:op-questions' }
  expect(fx.focused).toEqual([ring, ring])
  expect(fx.submitted).toEqual([])
  // Too narrow for the whole names, the others are shortened, and the bar still fits.
  const narrow = (await tabs('Supervision · Réponses', 50)).lines
  expect(narrow[1]).toContain('│ Sess. ││ Quest. ││ Réponses ││ Déc. ││ Dem. │')
  expect(narrow.map(line => line.length)).toEqual([50, 50, 50])
  // The window the host keeps — an orchestrator's « Workers »: the content under the bar, the bar at the window's offset. A coordinator's « Questions » is the module's: the bar the tree's first rows, the tree as tall as the window.
  const hostShape = async (fx: Fx, handlers: Handlers, title: string) => {
    const tree = await handlers['ui.render'](fx.dollar, { ...renderEvent, props: { title, bodyColumns: 76, scroll: { offset: 7, bodyRows: 20 } } }, passed) as unknown as El
    const bar = kidsOf(tree)[1]!
    return [tree.props['paddingTop'], tree.props['height'], bar.props['position'], bar.props['top']]
  }
  const orchestrator = fakeDollar({ launchName: 'Orch: belt' })
  const asOrchestrator = mounted(registerSupervision).handlers
  await asOrchestrator['command.run'](orchestrator.dollar, supervisionRun)
  expect([await hostShape(fx, handlers, 'Supervision · Questions'), await hostShape(orchestrator, asOrchestrator, 'Supervision · Sessions')])
    .toEqual([[undefined, 20, undefined, undefined], [BAR_ROWS, undefined, 'absolute', 7]])
})

// The bar's tabs as drawn, each its button.
const tabsDrawn = async (fx: Fx, handlers: Handlers, props: object) =>
  findAll(await handlers['ui.render'](fx.dollar, { ...renderEvent, props }, passed), n => n.type === 'Button' && String(n.props.key).startsWith('tab:'))
// The timers armed for right after a draw, fired, and what they ask let through.
const afterDraw = async (fx: Fx) => {
  for (const timer of fx.later.splice(0).filter(one => one.ms < 1000)) timer.fn()
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
// A tab pressed, its title given and its window brought to the top.
const pressTab = async (fx: Fx, tabs: readonly El[], key: string) => {
  const moved = fx.scrolled.length
  tabs.find(tab => tab.props.key === key)!.props.onPress!()
  for (let i = 0; i < 20 && fx.scrolled.length === moved; i++) await new Promise(done => setTimeout(done, 1))
}
// A coordinator's pane, one question waiting in it.
const waitingPane = async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low', context_percent: 30 })) + '\n')
  const waiting = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')
  fx.files.set(`${ROUND}/${waiting.id}.json`, JSON.stringify(waiting) + '\n')
  await handlers['command.run'](fx.dollar, supervisionRun)
  return { fx, handlers, waiting }
}
const QUESTIONS = { title: 'Supervision · Questions', bodyColumns: 100 }
const SESSIONS_TAB = { title: 'Supervision · Sessions', bodyColumns: 100 }

test('an orchestrator\'s first tab is « Workers », shortened to its own name', async () => {
  for (const [launchName, whole, short] of [['Orch: belt', ' Workers ', ' Work. '], ['Coord: main', ' Sessions ', ' Sess. ']] as const) {
    const { handlers } = mounted(registerSupervision)
    const fx = fakeDollar({ launchName })
    await handlers['command.run'](fx.dollar, supervisionRun)
    const first = async (bodyColumns: number) => (await tabsDrawn(fx, handlers, { ...QUESTIONS, bodyColumns }))[0]!.props.label
    expect([await first(100), await first(50)]).toEqual([whole, short])
  }
})

test('the bar draws what waits in each tab, in the warning colour, and is drawn again with the new count once the store moved', async () => {
  const { fx, handlers } = await waitingPane()
  const questions = async () => {
    const tab = (await tabsDrawn(fx, handlers, SESSIONS_TAB)).find(one => one.props.key === 'tab:questions')!
    return pieces({ type: 'Box', props: { children: tab.props.children } })
  }
  expect(await questions()).toEqual([{ text: ' Questions', color: 'warning', bold: false }, { text: ' (1) ', color: 'warning', bold: false }])
  const second = askedObject('low', 'Orch: low', '2026-10-18T10:05:00.000Z', { subject: 'tag order' })
  fx.files.set(`${ROUND}/${second.id}.json`, JSON.stringify(second) + '\n')
  const stat = fx.dollar.fs.stat
  fx.dollar.fs.stat = async (p: string) => (p === ROUND ? { kind: 'dir', size: 0, mtimeMs: 5 } : stat(p))
  fx.invalidated.length = 0
  for (const timer of fx.later.splice(0).filter(one => one.ms === 2000)) timer.fn()
  for (let i = 0; i < 100 && fx.invalidated.length === 0; i++) await new Promise(done => setTimeout(done, 1))
  expect(fx.invalidated).toEqual(['ui.render'])
  expect((await questions()).map(piece => piece.text)).toEqual([' Questions', ' (2) '])
})

test('coming back to « Questions » asks the ring for the waiting question\'s picker again', async () => {
  const { fx, handlers, waiting } = await waitingPane()
  const onPicker = () => fx.focused.filter(one => one.key === `choices:${waiting.id}`).length
  await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), 'tab:supervision')
  const before = onPicker()
  await pressTab(fx, await tabsDrawn(fx, handlers, SESSIONS_TAB), 'tab:questions')
  expect(onPicker()).toBe(before)
  await tabsDrawn(fx, handlers, QUESTIONS)
  expect([before, onPicker()]).toEqual([1, 2])
})

// The old tab's draw, still running at the press, took the ring for its picker, and the name of the tab that stood at
// the same rank stayed lit (host 2.1.339, 2026-12-08).
test('a draw of the tab before that ends after the press leaves the ring to the tab shown', async () => {
  const { fx, handlers } = await waitingPane()
  await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), 'tab:supervision')
  await tabsDrawn(fx, handlers, QUESTIONS)
  await afterDraw(fx)
  await tabsDrawn(fx, handlers, SESSIONS_TAB)
  await afterDraw(fx)
  expect(fx.focused.at(-1)).toEqual({ requestId: 'supervision', key: 'tab:supervision' })
  expect(fx.focused.filter(one => one.key === 'tab:supervision').length).toBe(2)
})

// Two draws of « Sessions » at once, the last still reading: the ring asked after the first landed on the tree before.
test('the ring goes to the tab shown once the last of its draws ends, not the first', async () => {
  const { fx, handlers } = await waitingPane()
  await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), 'tab:supervision')
  const rings = () => fx.focused.filter(one => one.key === 'tab:supervision').length
  await afterDraw(fx)
  const pressed = rings()
  let go = () => {}
  const held = new Promise<void>(done => { go = done })
  const list = fx.dollar.fs.list
  const slow = { ...fx, dollar: { ...fx.dollar, fs: { ...fx.dollar.fs, list: async (dir: string) => { await held; return list(dir) } } } }
  const first = tabsDrawn(fx, handlers, SESSIONS_TAB)
  const last = tabsDrawn(slow, handlers, SESSIONS_TAB)
  await first
  await afterDraw(fx)
  expect(rings()).toBe(pressed)
  go()
  await last
  await afterDraw(fx)
  expect(rings()).toBe(pressed + 1)
})

// A thread of `count` answers too long for their card, in the store the pane reads, at a fixed hour.
const THREAD_AT = '2026-12-08T17:00:00.000Z'
const seedThread = (fx: Fx, count: number) => {
  fx.dollar.clock.now = async () => Date.parse(THREAD_AT)
  fx.files.set(monthFile(`${HOME}/.claude/claude-orchestrator`, THREAD_AT), Array.from({ length: count }, (_, n) => JSON.stringify({
    v: 1, id: `oq-${n}`, at: THREAD_AT, words: `Question ${n}?`, excerpt: null, session: 'low', name: 'Orch: low', role: 'orchestrator', orchestration: null,
    machine: 'box-1', opened_at: THREAD_AT, status: 'answered', answer: { text: 'one\ntwo\nthree\nfour\nthe end', at: THREAD_AT, from: 'text' }, withdrawn: null,
  }) + '\n').join(''))
}
const THREAD = { title: 'Supervision · Réponses', bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 } }
const SITE = { component: 'Pane', requestId: 'supervision' }
// « Réponses » shown over `count` such answers, and what the tests read of its window.
const threadShown = async (count: number) => {
  const { fx, handlers } = await waitingPane()
  seedThread(fx, count)
  await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), 'tab:op-questions')
  const render = async () => await handlers['ui.render'](fx.dollar, { ...renderEvent, props: THREAD }, passed) as unknown as El
  const isAtEnd = (tree: El) => findAll(tree, n => n.props['justifyContent'] === 'flex-end').length === 1
  // The rows above the window, where it is not laid against its end.
  const above = async () => Math.abs(Number(findAll(await render(), n => n.props.marginTop !== undefined)[0]?.props.marginTop))
  const folds = (tree: El) => findAll(tree, n => n.type === 'Button' && String(n.props.key).startsWith('fold-'))
  const wheel = (by: number, beneath: () => Promise<unknown> = async () => ({})) => handlers['ui.scroll'](fx.dollar, { ...SITE, by, contentRows: 20 }, beneath)
  // A press as the host makes it: the button's closure runs beneath the module's hook.
  const press = (button: El) => handlers['ui.press'](fx.dollar, { ...SITE, element: String(button.props.key) }, async () => { (button.props['onPress'] as () => void)(); return {} })
  return { fx, handlers, render, isAtEnd, above, folds, wheel, press }
}

// The window is the module's own: the host has nothing to bring to the thread's end, nor anywhere before the ring.
test('« Réponses » takes the ring at its first draw, with no move asked of the host', async () => {
  const { fx, handlers } = await waitingPane()
  seedThread(fx, 1)
  await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), 'tab:op-questions')
  await afterDraw(fx)
  const rings = () => fx.focused.filter(one => one.key === 'tab:op-questions').length
  const [pressed, moved] = [rings(), fx.scrolled.length]
  await tabsDrawn(fx, handlers, THREAD)
  await afterDraw(fx)
  expect([rings(), fx.scrolled.length]).toEqual([pressed + 1, moved])
})

// The host's window moved before the module drew its bar where it went: the bar jumped, and a click on it was lost
// (host 2.1.336, 2026-12-09).
test('over « Réponses » the module answers the wheel and the ring itself, and runs a press the host held no closure for', async () => {
  const { fx, handlers, render, isAtEnd, above, folds, wheel } = await threadShown(8)
  let beneath = 0
  const below = async () => { beneath++; return {} }
  expect(isAtEnd(await render())).toBe(true)
  fx.invalidated.length = 0
  await wheel(-3, below)
  expect(fx.invalidated).toEqual(['ui.render'])
  const up = await above()
  // A page of the host's counts the whole tree's rows, the bar's three among them: the window moves by its own.
  await wheel(-20, below)
  expect(await above()).toBe(up - 17)
  expect(beneath).toBe(0)
  await wheel(20, below)
  expect([isAtEnd(await render()), await above()]).toEqual([false, up])
  await wheel(20, below)
  expect(isAtEnd(await render())).toBe(true)
  // The ring on the first card's button, far above: the window goes to it, no move asked of the host.
  await afterDraw(fx)
  const asked = fx.scrolled.length
  const first = String(folds(await render())[0]!.props.key)
  await handlers['ui.focus'](fx.dollar, { ...SITE, element: first }, below)
  await afterDraw(fx)
  expect([isAtEnd(await render()), fx.scrolled.length]).toEqual([false, asked])
  // The wheel then takes the ringed button out of view: no draw brings the window back to it.
  const ringed = await above()
  await wheel(17)
  await render()
  expect(await above()).toBe(ringed + 17)
  // A press whose drawing was replaced: the last drawing's closure is run, and both are told in the debug log.
  const done = await handlers['ui.press'](fx.dollar, { ...SITE, element: first }, async () => { throw new Error('no handler is held under handle 12') })
  expect(done).toEqual({ element: first })
  expect(folds(await render())[0]!.props.label).toBe('▾ Replier')
  expect(fx.notices.filter(line => line.startsWith(`orchestrator ${THREAD_AT} ui.press ${first} on draw `)).length).toBe(1)
  expect(fx.notices.some(line => line.startsWith(`orchestrator ${THREAD_AT} ui.render op-questions draw `))).toBe(true)
  // Heights told together are drawn once.
  fx.later.length = 0
  for (const id of ['thread|oq-0|answered|98', 'thread|oq-1|answered|98']) await handlers['ui.message'](fx.dollar, { ...SITE, data: { id, rows: 9 } }, below)
  expect(fx.later.filter(one => one.ms === 5).length).toBe(1)
})

// With nothing to scroll the host kept its arrows for the ring, and told End and Home as a page. With a row to scroll
// and the ring on the content, it brought that element into view at each draw, moving the bar (host 2.1.340).
test('over « Réponses » the host has one row to scroll while the ring is off the content, and Home and End go the whole way', async () => {
  const { render, isAtEnd, above, folds, wheel, press } = await threadShown(8)
  expect((await render()).props['marginBottom']).toBe(1)
  // Home and End are the tree's rows, one more than the pane's, which a page is.
  await wheel(-(THREAD.scroll.bodyRows + 1))
  expect(await above()).toBe(0)
  await wheel(THREAD.scroll.bodyRows + 1)
  expect(isAtEnd(await render())).toBe(true)
  await press(folds(await render()).at(-1)!)
  expect((await render()).props['marginBottom']).toBeUndefined()
})

test('over « Réponses » a fold keeps the place he reads, a card folded around him is shown from its head, and a new answer brings the end', async () => {
  const { fx, render, isAtEnd, above, folds, wheel, press } = await threadShown(8)
  // The rows above the window at its end: one up from it, and back.
  await render()
  await wheel(-1)
  const end = await above() + 1
  await wheel(1)
  expect(isAtEnd(await render())).toBe(true)
  // The last card unfolded from the end: the rows above stay, the window no longer glued to the end.
  await press(folds(await render()).at(-1)!)
  expect([isAtEnd(await render()), await above()]).toEqual([false, end])
  // The first card unfolded, one of its rows hidden, then folded.
  for (let n = 0; n < 6; n++) await wheel(-17)
  await press(folds(await render())[0]!)
  await render()
  await wheel(1)
  expect(await above()).toBe(1)
  await press(folds(await render())[0]!)
  expect(await above()).toBe(0)
  seedThread(fx, 9)
  expect(isAtEnd(await render())).toBe(true)
})

// As « Réponses » above, but read from the top: its two lists lose cards as well as gain them.
test('over « Demandes » and « Décisions » the module answers the wheel and the ring itself, from the top, and keeps the place when the card there goes', async () => {
  const { fx, handlers } = await waitingPane()
  const root = `${HOME}/.claude/claude-orchestrator`
  const at = (n: number) => `2026-12-08T10:${String(n).padStart(2, '0')}:00.000Z`
  fx.dollar.clock.now = async () => Date.parse(THREAD_AT)
  fx.files.set(`${root}/todo/Orch: billing.jsonl`, Array.from({ length: 30 }, (_, n) => `${JSON.stringify({ v: 1, id: n + 1, opened: at(n), label: `request ${n}`, state: 'open', verdict: '', words: `request ${n}`, said_at: at(n), from: 'Audit: billing' })}\n`).join(''))
  for (let n = 0; n < 8; n++) {
    fx.files.set(`${SESSIONS}/w${n}`, JSON.stringify(row({ role: 'worker', name: `Agent: ${n}` })) + '\n')
    fx.files.set(`${root}/store/waits/w${n}`, JSON.stringify({ name: `Agent: ${n}`, pid: null, waiting: 'operator', blocks: `permission dialog: Bash echo ${n}`, waiting_since: at(n) }))
  }
  let beneath = 0
  const below = async () => { beneath++; return {} }
  const shown = async (name: string, key: string) => {
    await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), `tab:${key}`)
    const render = async () => await handlers['ui.render'](fx.dollar, { ...renderEvent, props: { ...THREAD, title: `Supervision · ${name}` } }, passed) as unknown as El
    const above = async () => Math.abs(Number(findAll(await render(), n => n.props.marginTop !== undefined)[0]?.props.marginTop))
    const wheel = async (by: number) => { await handlers['ui.scroll'](fx.dollar, { ...SITE, by, contentRows: 20 }, below); return above() }
    const tree = await render()
    expect([tree.props['height'], await above()]).toEqual([20, 0])
    return { render, above, wheel }
  }
  const requests = await shown('Demandes', 'requests')
  await afterDraw(fx)
  const asked = fx.scrolled.length
  expect([await requests.wheel(5), await requests.wheel(-10), beneath]).toEqual([5, 0, 0])
  // The ring on the last request's button, far below: the window goes to it, no move asked of the host.
  const last = findAll(await requests.render(), n => String(n.props.key).startsWith('request:')).at(-1)!
  await handlers['ui.focus'](fx.dollar, { ...SITE, element: String(last.props.key) }, below)
  await afterDraw(fx)
  expect([await requests.above() > 0, fx.scrolled.length]).toEqual([true, asked])
  const decisions = await shown('Décisions', 'for-you')
  // The head's row, then four rows a card: the third card is at the window's top.
  expect(await decisions.wheel(9)).toBe(9)
  fx.files.delete(`${root}/store/waits/w2`)
  expect(await decisions.above()).toBe(9)
})

// Each tick of the wheel over « Demandes » or « Décisions » read every list, record and archive again, 300 ms to 2 s a draw on
// his data: the window came seconds after the wheel (2026-12-11).
test('over « Demandes » and « Décisions » the draws of a move read nothing, and what the tab\'s clock sees changed is drawn at once', async () => {
  const { fx, handlers } = await waitingPane()
  const root = `${HOME}/.claude/claude-orchestrator`
  const list = `${root}/todo/Orch: billing.jsonl`
  const at = (n: number) => `2026-12-08T10:${String(n).padStart(2, '0')}:00.000Z`
  const request = (n: number) => `${JSON.stringify({ v: 1, id: n + 1, opened: at(n), label: `request ${n}`, state: 'open', verdict: '', words: `request ${n}`, said_at: at(n), from: 'Audit: billing' })}\n`
  const wait = (n: number) => {
    fx.files.set(`${SESSIONS}/w${n}`, JSON.stringify(row({ role: 'worker', name: `Agent: ${n}` })) + '\n')
    fx.files.set(`${root}/store/waits/w${n}`, JSON.stringify({ name: `Agent: ${n}`, pid: null, waiting: 'operator', blocks: `permission dialog: Bash echo ${n}`, waiting_since: at(n) }))
  }
  fx.dollar.clock.now = async () => Date.parse(THREAD_AT)
  fx.files.set(list, Array.from({ length: 30 }, (_, n) => request(n)).join(''))
  for (let n = 0; n < 8; n++) wait(n)
  // The tabs' clocks see a write by the mtime of its directory.
  let mtime = 1000
  const stat = fx.dollar.fs.stat
  fx.dollar.fs.stat = async (p: string) => (p.endsWith('/todo') || p.endsWith('/store/waits') ? { kind: 'dir', size: 0, mtimeMs: mtime } : stat(p))
  // Each clock's tick, run to its end.
  const clocks = async () => {
    for (const timer of fx.timers.filter(one => one.ms === 2000 && !one.cancelled)) timer.fn()
    for (const timer of fx.later.splice(0).filter(one => one.ms === 2000 && !one.cancelled)) timer.fn()
    for (let i = 0; i < 20; i++) await new Promise(done => setTimeout(done, 1))
  }
  const shown = async (name: string, key: string) => {
    await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), `tab:${key}`)
    const said = async () => JSON.stringify(await handlers['ui.render'](fx.dollar, { ...renderEvent, props: { ...THREAD, title: `Supervision · ${name}` } }, passed))
    const wheel = (by: number) => handlers['ui.scroll'](fx.dollar, { ...SITE, by, contentRows: 20 }, async () => ({}))
    await said()
    // The clocks' first look, which takes the stamps.
    await clocks()
    await said()
    return { said, wheel }
  }
  const requests = await shown('Demandes', 'requests')
  fx.files.set(list, `${fx.files.get(list)}${request(40)}`)
  await requests.wheel(1)
  expect(await requests.said()).not.toContain('request 40')
  // Seen by the tab's clock inside the quiet after the move: drawn at once.
  mtime = 2000
  await clocks()
  expect(await requests.said()).toContain('request 40')
  const decisions = await shown('Décisions', 'for-you')
  wait(9)
  await decisions.wheel(1)
  expect(await decisions.said()).not.toContain('echo 9')
  mtime = 3000
  await clocks()
  expect(await decisions.said()).toContain('echo 9')
})

// Left at the thread's end, the window was not at the top when the ring landed on the next tab's name: the host brought
// the name alone into view, the frames' top above the window (hosts 2.1.336 and 2.1.339, 2026-12-08).
test('another tab\'s window is brought back to its top right before the ring is asked on its name', async () => {
  const { fx, handlers } = await waitingPane()
  await pressTab(fx, await tabsDrawn(fx, handlers, QUESTIONS), 'tab:requests')
  await afterDraw(fx)
  const asked: string[] = []
  const { scroll, focus } = fx.dollar.ui
  fx.dollar.ui.scroll = async args => { asked.push(String(args.to)); return scroll(args) }
  fx.dollar.ui.focus = async args => { asked.push(args.key); return focus(args) }
  await tabsDrawn(fx, handlers, { title: 'Supervision · Demandes', bodyColumns: 100 })
  await afterDraw(fx)
  expect(asked).toEqual(['start', 'tab:requests'])
})

// The host scrolled « Sessions » by its own: the bar moved under a press made right after the wheel, and a read held the
// host with no closure to run for it until the read ended: no press ran (host 2.1.336, 2026-12-09). Readings of every
// session at each tick of the wheel had piled up before, the bar seconds behind the window (2.1.336 and 2.1.339, 2026-12-08).
test('over « Sessions » the module answers the wheel and the ring itself, reads no session for a move nor arms a read after it, and brings the workers\' button into view', async () => {
  const pane = fleet(Object.fromEntries('abcdef'.split('').map(key => [key, fleetRow(`Orch: ${key}`)])), { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  const { fx, handlers } = pane
  let now = Date.parse('2026-12-09T05:00:00.000Z')
  fx.dollar.clock.now = async () => now
  // One draw: the rows hidden above the window, and whether the session added since is drawn.
  const look = async () => {
    const tree = await handlers['ui.render'](fx.dollar, { ...renderEvent, props: { ...SESSIONS_TAB, scroll: { offset: 0, bodyRows: 11 } } }, passed) as unknown as El
    return { height: tree.props['height'], above: Math.abs(Number(findAll(tree, n => n.props.marginTop !== undefined)[0]?.props.marginTop)), isNew: JSON.stringify(tree).includes('Orch: new'), fold: findAll(tree, n => n.props.key === 'workers:sessions/a').length }
  }
  let beneath = 0
  const below = async () => { beneath++; return {} }
  const wheel = (by: number) => handlers['ui.scroll'](fx.dollar, { ...SITE, by, contentRows: 40 }, below)
  expect(await look()).toMatchObject({ height: 11, above: 0 })
  // A move is the module's: nothing is passed to the host, the pane is drawn again, the sessions not read for it.
  fx.files.set(`${SESSIONS}/new`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: new', context_percent: 30 })) + '\n')
  fx.later.length = fx.invalidated.length = 0
  await wheel(3)
  expect([beneath, fx.invalidated]).toEqual([0, ['ui.render']])
  // The host draws more than once for a move: the draws that follow it read nothing either.
  expect(await look()).toMatchObject({ above: 3, isNew: false })
  now += 1000
  expect(await look()).toMatchObject({ above: 3, isNew: false })
  // The sessions are read again by the pane's own clock, not by a draw armed after the move: a draw that reads holds
  // the host with no closure for the clicks made meanwhile.
  expect(fx.later.filter(one => one.ms === 400)).toEqual([])
  // Any draw later reads, where the window is.
  now += 2000
  expect(await look()).toMatchObject({ above: 3, isNew: true })
  // The ring on the workers' button, at the top while the window is at its end: the window goes to it, no move asked of the host.
  await wheel(100)
  const end = (await look()).above
  const asked = fx.scrolled.length
  await handlers['ui.focus'](fx.dollar, { ...SITE, element: 'workers:sessions/a' }, below)
  await afterDraw(fx)
  const { above, fold } = await look()
  expect([above < end, fold, fx.scrolled.length]).toEqual([true, 1, asked])
})

// The quiet after a move is for the moves' own draws: what a press or a change of the data asks to show is drawn at once,
// whatever came just before it. A first version served the reading to them too: the workers' fold stayed shut under the
// press, up to the pane's clock.
test('over « Sessions » a press and a change of the round are drawn at once inside the quiet after a move, a ring or a measure alone are not', async () => {
  const pane = fleet(Object.fromEntries('abcdef'.split('').map(key => [key, fleetRow(`Orch: ${key}`)])), { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  const { fx, handlers } = pane
  let now = Date.parse('2026-12-09T05:00:00.000Z')
  fx.dollar.clock.now = async () => now
  let mtime = 1000
  const stat = fx.dollar.fs.stat
  fx.dollar.fs.stat = async (p: string) => p === ROUND ? { kind: 'dir', size: 0, mtimeMs: mtime } : stat(p)
  const props = { ...SESSIONS_TAB, scroll: { offset: 0, bodyRows: 11 } }
  const tree = async () => await handlers['ui.render'](fx.dollar, { ...renderEvent, props }, passed) as unknown as El
  const said = async () => JSON.stringify(await tree())
  const above = async () => Math.abs(Number(findAll(await tree(), n => n.props.marginTop !== undefined)[0]?.props.marginTop))
  const label = async () => button(await tree(), 'workers:sessions/a').props.label
  let beneath = 0
  const below = async () => { beneath++; return {} }
  const wheel = (by: number) => handlers['ui.scroll'](fx.dollar, { ...SITE, by, contentRows: 40 }, below)
  const ring = (element: string) => handlers['ui.focus'](fx.dollar, { ...SITE, element }, below)
  const session = (name: string) => fx.files.set(`${SESSIONS}/${name}`, JSON.stringify(row({ role: 'orchestrator', name: `Orch: ${name}`, context_percent: 30 })) + '\n')
  expect(await label()).toBe('▸ workers')
  // The workers' fold pressed right after the ring landed on its button, and right after a wheel: shown at once, then folded.
  await ring('workers:sessions/a')
  await afterDraw(fx)
  await button(await tree(), 'workers:sessions/a').props.onPress!()
  expect(await label()).toBe('▾ workers')
  expect(await said()).toContain('Agent: s-1')
  await wheel(1)
  await button(await tree(), 'workers:sessions/a').props.onPress!()
  expect(await label()).toBe('▸ workers')
  // A press whose drawing was replaced runs the last drawing's closure: the fold opens, and is drawn at once.
  await wheel(1)
  await handlers['ui.press'](fx.dollar, { ...SITE, element: 'workers:sessions/a' }, async () => { throw new Error('no handler is held under handle 12') })
  expect(await label()).toBe('▾ workers')
  // Folded again, the fold being the module's (the other tests read it shut).
  await button(await tree(), 'workers:sessions/a').props.onPress!()
  expect(await label()).toBe('▸ workers')
  // A write in the round, seen by the pane's clock right after a wheel, is drawn at once.
  now += 5000
  await tree()
  session('late')
  await wheel(1)
  mtime = 2000
  fx.timers[0]!.fn()
  for (let i = 0; i < 10; i++) await Promise.resolve()
  expect(await said()).toContain('Orch: late')
  // The ring landing alone, and a height measured alone, are moves: the draws after them read nothing, and read again once the quiet is over.
  now += 5000
  session('ringed')
  await ring('workers:sessions/a')
  expect(await said()).not.toContain('Orch: ringed')
  now += 5000
  session('measured')
  await handlers['ui.message'](fx.dollar, { ...SITE, data: { id: 'sessions|a|1|98', rows: 5 } }, below)
  expect(await said()).not.toContain('Orch: measured')
  now += 5000
  expect(await said()).toContain('Orch: measured')
  // Another tab shown and « Sessions » again, or the pane closed and opened again: the window is at its top.
  await wheel(3)
  expect(await above()).toBeGreaterThan(0)
  await pressTab(fx, await tabsDrawn(fx, handlers, props), 'tab:requests')
  await afterDraw(fx)
  await pressTab(fx, await tabsDrawn(fx, handlers, { title: 'Supervision · Demandes', bodyColumns: 100 }), 'tab:supervision')
  expect(await above()).toBe(0)
  await wheel(3)
  expect(await above()).toBeGreaterThan(0)
  await pane.open()
  await pane.open()
  expect(await above()).toBe(0)
  // An orchestrator's « Workers » is the host's to scroll, whatever window the module holds: its wheel is passed on.
  const asOrchestrator = fakeDollar({ launchName: 'Orch: belt' })
  const orchestrator = mounted(registerSupervision).handlers
  await orchestrator['command.run'](asOrchestrator.dollar, supervisionRun)
  await orchestrator['ui.render'](asOrchestrator.dollar, { ...renderEvent, props }, passed)
  await tree()
  const passedOn = beneath
  await orchestrator['ui.scroll'](asOrchestrator.dollar, { ...SITE, by: 3, contentRows: 40 }, below)
  expect(beneath).toBe(passedOn + 1)
})

test('/supervision in a session whose name walk is too late takes the host record\'s name, and opens its pane', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ hangWalk: true })
  fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '50'
  fx.files.set(`${HOME}/.claude/sessions/501.json`, JSON.stringify({ sessionId: 's-one', name: 'Coord: main' }))
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.opened).toEqual([{ id: 'supervision', title: 'Supervision · Sessions', focus: true }])
})

// --- the tool on the operator's plain words ---------------------------------------------------

const toolCall = (action: string, over: object = {}) => ({ tool: `mcp__orchestrator__${SUPERVISION_TOOL}`, action, ...over })

test('the supervision tool is registered at every start, loaded with its schema, and opens nothing', async () => {
  const { handlers } = mounted(registerPaneTool)
  for (const launchName of ['Coord: main', 'Agent: belt-p3']) {
    const fx = fakeDollar({ launchName })
    await handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
    expect(fx.tools.map(spec => [spec.name, spec.isDeferred])).toEqual([['supervision', false]])
    expect(JSON.stringify(fx.tools[0]?.inputSchema)).toContain('"enum":["open","close"]')
    expect(fx.opened).toEqual([])
  }
  const { matchers } = mounted(registerSupervision)
  expect(matchers['tool.call']).toEqual({ tool: 'mcp__orchestrator__supervision' })
})

test('the supervision tool opens and closes the pane the commands toggle, by the word it is given', async () => {
  const { handlers } = mounted(registerSupervision)
  for (const [launchName, title, first] of [['Coord: main', 'Supervision · Sessions', ' Sessions '], ['Orch: phase-3', 'Supervision · Sessions', ' Workers ']] as const) {
    const fx = fakeDollar({ launchName })
    expect(await handlers['tool.call'](fx.dollar, toolCall('close'))).toEqual({ result: 'The supervision pane is not open.' })
    expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'Supervision pane opened.' })
    expect(fx.opened).toEqual([{ id: 'supervision', title, focus: true }])
    expect((await tabsDrawn(fx, handlers, SESSIONS_TAB))[0]!.props.label).toBe(first)
    // Not a toggle: open again leaves it open.
    expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'The supervision pane is already open.' })
    expect(fx.opened.length).toBe(1)
    expect(await handlers['tool.call'](fx.dollar, toolCall('close'))).toEqual({ result: 'Supervision pane closed.' })
    expect(fx.closed).toEqual([{ id: 'supervision' }])
  }
  // One pane: opened by the tool, the command closes it, and the reverse.
  const fx = fakeDollar({ launchName: 'Coord: main' })
  await handlers['tool.call'](fx.dollar, toolCall('open'))
  expect(await handlers['command.run'](fx.dollar, supervisionRun)).toEqual({ text: 'Supervision pane closed.' })
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(await handlers['tool.call'](fx.dollar, toolCall('close'))).toEqual({ result: 'Supervision pane closed.' })
  expect(fx.opened.length).toBe(2)
  expect(fx.closed.length).toBe(2)
})

// A session whose pane is looked at for a tab asked from outside, and the request a program writes for it.
async function askable(launchName: string) {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName })
  let now = 90_000
  fx.dollar.clock.now = async () => now
  const toasts: string[] = []
  fx.dollar.ui.toast = ((text: string) => { toasts.push(text) }) as typeof fx.dollar.ui.toast
  await mounted(registerPaneAsked).handlers['session.start'](fx.dollar, startEvent, passed)
  now = 100_000
  const timer = fx.timers.find(one => one.ms === PANE_ASKED_MS)!
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise(done => setTimeout(done, 1)) }
  const ask = async (tab: string, over: { session?: string; at?: number } = {}) => {
    fx.files.set(`${HOME}/.claude/claude-orchestrator/${PANE_ASKED_FILE}`, JSON.stringify({ session: 's-one', tab, at: 100_000, ...over }))
    timer.fn()
    await settled()
  }
  const look = async () => { timer.fn(); await settled() }
  const shown = () => fx.opened.map(one => fieldsOf(one)?.['title'])
  return { fx, handlers, ask, look, shown, toasts }
}

test('a tab asked from outside is shown in the open pane of a coordinator and of an orchestrator, once a request', async () => {
  for (const launchName of ['Coord: main', 'Orch: phase-3']) {
    const { fx, handlers, ask, look, shown } = await askable(launchName)
    await handlers['tool.call'](fx.dollar, toolCall('open'))
    await ask('for-you')
    expect(shown()).toEqual(['Supervision · Sessions', 'Supervision · Décisions'])
    await ask('for-you', { at: 100_001 })
    expect(shown().length).toBe(2)
    // Another tab chosen since: the request, still there and still fresh, does not bring him back.
    await fx.dollar.ui.open({ id: 'supervision', title: 'Supervision · Demandes' })
    await look()
    expect(shown().at(-1)).toBe('Supervision · Demandes')
    await ask('questions')
    expect(shown().at(-1)).toBe('Supervision · Questions')
    expect(fx.closed).toEqual([])
    expect(fx.submitted).toEqual([])
  }
})

test('a tab asked from outside opens a coordinator\'s closed pane on it, and leaves an orchestrator\'s closed', async () => {
  const coordinator = await askable('Coord: main')
  await coordinator.ask('for-you')
  expect(coordinator.fx.opened).toEqual([{ id: 'supervision', title: 'Supervision · Décisions', focus: true }])
  // Closed since on that tab, it is opened on it again.
  await coordinator.handlers['tool.call'](coordinator.fx.dollar, toolCall('close'))
  await coordinator.ask('for-you', { at: 100_002 })
  expect(coordinator.fx.opened.length).toBe(2)
  for (const launchName of ['Orch: phase-3', 'Agent: belt-p3']) {
    const other = await askable(launchName)
    await other.ask('for-you')
    expect(other.fx.opened).toEqual([])
  }
})

test('a coordinator\'s pane the host holds undrawn is opened on the tab asked from outside', async () => {
  const { fx, ask, shown } = await askable('Coord: main')
  await fx.dollar.ui.open({ id: 'supervision', title: 'Supervision · Sessions' })
  const panes = fx.dollar.ui.panes
  fx.dollar.ui.panes = async () => (await panes()).map(pane => ({ ...pane, isPlaced: fx.closed.length > 0 }))
  await ask('questions')
  expect(fx.closed.length).toBe(1)
  expect(shown().at(-1)).toBe('Supervision · Questions')
})

test('a coordinator\'s pane too narrow to be drawn for a tab asked from outside is said, once', async () => {
  const { fx, ask, look, toasts } = await askable('Coord: main')
  const open = fx.dollar.ui.open
  fx.dollar.ui.open = async pane => { await open(pane); return { isPlaced: false, reason: 'the terminal is narrow' } }
  await ask('for-you')
  await look()
  expect(toasts).toEqual(['Supervision not drawn: widen the window, or type /supervision.'])
})

test('a tab asked while the session\'s name cannot be read in time is shown at a later look', async () => {
  const { fx, ask, look, shown } = await askable('Coord: main')
  fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '10'
  const run = fx.dollar.process.run
  fx.dollar.process.run = (() => new Promise<never>(() => undefined)) as typeof run
  await ask('for-you')
  expect(fx.opened).toEqual([])
  fx.dollar.process.run = run
  fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '2000'
  await look()
  expect(shown()).toEqual(['Supervision · Décisions'])
})

test('a tab asked of another session, or too long ago, moves nothing', async () => {
  const { fx, ask } = await askable('Coord: main')
  await ask('for-you', { session: 's-two' })
  await ask('for-you', { at: 89_999 })
  await ask('for-you', { at: 100_000 + PANE_ASKED_LIFE_MS + 1 })
  expect(fx.opened).toEqual([])
})

test('the supervision tool is refused to a subagent, outside the two roles, and on any other word', async () => {
  const { handlers } = mounted(registerSupervision)
  const coord = fakeDollar({ launchName: 'Coord: main' })
  expect(await handlers['tool.call'](coord.dollar, toolCall('open', { agentId: 'a-1' }))).toEqual({ result: PANE_MAIN_THREAD_ONLY, isError: true })
  expect(await handlers['tool.call'](coord.dollar, toolCall('toggle'))).toEqual({ result: 'action is "open" or "close"', isError: true })
  expect(coord.opened).toEqual([])
  for (const launchName of ['Agent: belt-p3', 'Audit: belt', null]) {
    const fx = fakeDollar({ launchName })
    const answer = await handlers['tool.call'](fx.dollar, toolCall('open'))
    expect(answer.isError).toBe(true)
    expect(answer.result).toContain('a coordinator session (« Coord: … ») or an orchestrator session (« Orch: … ») alone')
    expect(fx.opened).toEqual([])
    expect([...fx.state.values()]).toEqual([])
  }
})

test('the supervision tool says when the host holds the pane undrawn', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  fx.dollar.ui.open = async (pane: { id: string }) => {
    fx.opened.push(pane)
    return { isPlaced: false, reason: 'no-surface' }
  }
  expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'Supervision pane opened, not drawn yet: no-surface.' })
})

const renderEvent = { surface: 'terminal', component: 'Pane', requestId: 'supervision', props: {} }
const askedEvent = { ...renderEvent, requestId: 'questions' }
const supervisionRun = { command: 'supervision', args: '' }

test('a coordinator\'s pane lists the live orchestrators alone, the fullest first', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low', context_percent: 30 })) + '\n')
  fx.files.set(`${SESSIONS}/hot`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: hot', context_percent: 85 })) + '\n')
  fx.files.set(`${SESSIONS}/agent`, JSON.stringify(row({ role: 'worker', name: 'Agent: belt', context_percent: 50 })) + '\n')
  await handlers['command.run'](fx.dollar, supervisionRun)
  const text = JSON.stringify(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  expect(text.indexOf('Orch: hot')).toBeLessThan(text.indexOf('Orch: low'))
  expect(text).not.toContain('Agent: belt')

  const { handlers: fresh } = mounted(registerSupervision)
  const empty = fakeDollar({ launchName: 'Coord: main' })
  await fresh['command.run'](empty.dollar, supervisionRun)
  expect(JSON.stringify(await fresh['ui.render'](empty.dollar, renderEvent, (x: unknown) => ({ passed: x })))).toContain('no live session')
})

test('an orchestrator\'s pane lists the agents its own tab spawned, read from the host\'s records', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  fx.env['ITERM_SESSION_ID'] = 'w0t1p0:OWNER-1'
  // The walk's seed puts this session on ttys001; its chain holds one agent of
  // its own and one a recycled tty's previous owner wrote.
  fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys001.jsonl`, [
    JSON.stringify({ tab_id: 't-9', tty: '/dev/ttys009', owner: 'OWNER-1' }),
    JSON.stringify({ tab_id: 't-8', tty: '/dev/ttys008', owner: 'SOMEONE-ELSE' }),
  ].join('\n') + '\n')
  // The fake's ps answers pid 777 on an agent's tty: its host record and store row.
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ sessionId: 's-agent', name: 'Agent: belt-p3', status: 'busy' }))
  fx.files.set(`${SESSIONS}/s-agent`, JSON.stringify(row({ role: 'worker', name: 'Agent: belt-p3', context_percent: 40 })) + '\n')
  await handlers['command.run'](fx.dollar, supervisionRun)
  // The row is the name (bold) and the rest in two pieces: read as the text they draw together.
  const tree = drawnTree(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  const text = kidsOf(tree).map(kid => pieces(kid).map(p => p.text).join('')).join('\n')
  expect(text).toContain('Agent: belt-p3 · busy · 40%')
  expect(text.match(/Agent: belt-p3/g)?.length).toBe(1)
  expect(fx.ran).toContain('ps -t ttys009 -o pid=')
  expect(fx.ran).not.toContain('ps -t ttys008 -o pid=')

  // Without the terminal's session id no entry is counted: a recycled tty's
  // occupant would be.
  const { handlers: fresh } = mounted(registerSupervision)
  const blind = fakeDollar({ launchName: 'Orch: phase-3' })
  await fresh['command.run'](blind.dollar, supervisionRun)
  expect(JSON.stringify(await fresh['ui.render'](blind.dollar, renderEvent, (x: unknown) => ({ passed: x })))).toContain('no worker running')
})

test('a pane the module no longer remembers opening says the two gestures that open it again', async () => {
  const { handlers } = mounted(registerSupervision)
  const text = JSON.stringify(await handlers['ui.render'](fakeDollar().dollar, renderEvent, (x: unknown) => ({ passed: x })))
  expect(text).toContain('this pane is fed no more: type /supervision to close it, then again to open it')
})

test('a session in its first turn is listed: its row is written at the turn start, before any measure, and the pane lists it', async () => {
  // Row 547: a freshly placed auditor stayed out of the pane until its first turn ended, the row
  // being written only at the measure. Its row now exists from the first turn's start, and the
  // pane's rows, read from the store, list it as an auditor.
  const fx = fakeDollar({ launchName: 'Audit: collecte' })
  fx.env['ORCHESTRATOR_OSASCRIPT'] = '/usr/bin/false'
  expect(fx.files.has(`${SESSIONS}/s-one`)).toBe(false)
  const { handlers } = mounted(registerSupervision)
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  const stored = parseSessionRow(String(fx.files.get(`${SESSIONS}/s-one`)))
  expect(stored?.role).toBe('auditor')
  expect(stored?.name).toBe('Audit: collecte')
  const listed = paneRows({ 'sessions/s-one': stored! })
  expect(listed.map(pane => pane.name)).toEqual(['Audit: collecte'])
  expect(listed[0]!.head).toContain('auditor')
})

test('a row written at the first turn start, with no reading, draws no figure and no age, and sorts after a measured row', async () => {
  // A session in its first turn has no measure: its row keeps an empty updated_at, and the pane
  // draws its name and role only, sorted as unmeasured, never as a 0 % reading of this minute.
  const fresh = fakeDollar({ launchName: 'Audit: collecte' })
  fresh.env['ORCHESTRATOR_OSASCRIPT'] = '/usr/bin/false'
  const { handlers } = mounted(registerSupervision)
  await handlers['turn.start'](fresh.dollar, { turnId: 't' }, (x: unknown) => x)
  const stored = parseSessionRow(String(fresh.files.get(`${SESSIONS}/s-one`)))
  expect(stored?.updated_at).toBe('')
  const listed = paneRows({ 'sessions/s-alpha': orch('Orch: alpha', { context_percent: 12 }), 'sessions/s-one': stored! })
  expect(listed.map(pane => pane.name)).toEqual(['Orch: alpha', 'Audit: collecte'])
  expect(listed[1]!.label).toBe('Audit: collecte · auditor')
  expect(listed[1]!.percent).toBe('')
  expect(listed[1]!.age).toBeNull()
  // Drawn by the coordinator's pane: the row's name and role, and no percentage.
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/s-one`, String(fresh.files.get(`${SESSIONS}/s-one`)))
  const drawn = JSON.stringify(await coordinatorRender(fx))
  expect(drawn).toContain('Audit: collecte')
  expect(drawn).not.toContain('0%')
})

test('a name walk that cannot answer in time costs the row its name, never the measure', async () => {
  // The Task 9 review's bounded-reads carry: the measure's side reads run
  // under their own deadline, and one that loses the race is quietly no name —
  // the figures still land, the measure still answers.
  const chains = composedChains()
  const fx = fakeDollar({ hangWalk: true, origin: 'git@github.com:me/belt.git' })
  fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '50'
  const e = {}
  const answered = await drive(chains, 'session.measure', fx.dollar, e)
  expect(answered).toBe(e)
  const stored = JSON.parse(String(fx.files.get(`${SESSIONS}/s-one`)))
  expect(stored.name).toBeNull()
  expect(stored.role).toBeNull()
  expect(stored.repo).toBe('me/belt')
  expect(stored.context_percent).toBe(30)
  expect(stored.model).toBe('a-model')
})

test("a row holding no name takes the host record's when its walk did not finish, one holding a name keeps it", async () => {
  // Row 588: the other readers of the row (the ledger's « no orchestrator answers for it ») read the same name.
  const run = async (row: string | null) => {
    const fx = fakeDollar({ hangWalk: true })
    fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '50'
    fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ sessionId: 's-one', name: 'Orch: belt' }))
    if (row !== null) fx.files.set(`${SESSIONS}/s-one`, row)
    await drive(composedChains(), 'session.measure', fx.dollar, {})
    return parseSessionRow(String(fx.files.get(`${SESSIONS}/s-one`)))
  }
  const fresh = await run(null)
  expect([fresh?.name, fresh?.role]).toEqual(['Orch: belt', 'orchestrator'])
  const kept = await run(JSON.stringify({ ...orch('Orch: alpha'), updated_at: '2026-11-30T10:00:00.000Z' }) + '\n')
  expect(kept?.name).toBe('Orch: alpha')
})

/*
 * Seen 2026-12-24 on mini-tech2, a loaded machine (185 side reads past their bound that day): « Review: gnss-engine »
 * recorded its verdict and rested 67 min, « Review: ci-parallel » 22 h; the walk of each ran out at its turn's start and
 * at its end, its row held neither pid nor tty, and no reading of the rests lists such a row. The host's record of the
 * session is a file named by its pid. Mutation: `hostPid !== null ? { pid: hostPid } :` taken out of writeOwnRow: the row holds no pid.
 */
test("a row written when its walk did not finish takes the pid of the host's record of its session, the only one whose process runs", async () => {
  // The machine's listing shows 501 and 777 running. `records`: the pids of the host records that carry the session's id.
  const run = async (row: string | null, records: readonly string[] = ['555', '777'], listed = true) => {
    const fx = fakeDollar({ hangWalk: true })
    fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '50'
    for (const pid of records) fx.files.set(`${HOME}/.claude/sessions/${pid}.json`, JSON.stringify({ sessionId: 's-one', name: 'Review: gnss-engine' }))
    fx.files.set(`${HOME}/.claude/sessions/888.json`, JSON.stringify({ sessionId: 's-two', name: 'Review: other' }))
    if (row !== null) fx.files.set(`${SESSIONS}/s-one`, row)
    if (!listed) {
      const all = fx.dollar.process.run
      fx.dollar.process.run = async (argv: readonly string[], init?: never) => (argv[0] === 'ps' && argv[1] === '-A' ? { exitCode: 1, stdout: '', stderr: 'denied' } : all(argv, init))
    }
    await drive(composedChains(), 'session.measure', fx.dollar, {})
    return parseSessionRow(String(fx.files.get(`${SESSIONS}/s-one`)))
  }
  // A host killed left its record (555): the session resumed runs in 777, the one the listing shows.
  const fresh = await run(null)
  expect([fresh?.name, fresh?.pid, fresh?.tty]).toEqual(['Review: gnss-engine', '777', undefined])
  /*
   * The review of this change, 2026-12-25: the killed host's record alone, taken for the session's, gave the row a dead
   * pid; the store's read of that same measure judged the row dead and removed it with the question its session asked,
   * at every measure. No pid is taken that the listing does not show running, alone: the row is written as on main,
   * with none, and stays. Mutation: `runsLive(alive, pid)` taken out of soleLivePid's filter: the row is removed.
   */
  for (const [records, listed] of [[['555'], true], [['501', '777'], true], [['777'], false]] as const) {
    const kept = await run(null, records, listed)
    expect([records, kept?.name, kept?.pid]).toEqual([records, 'Review: gnss-engine', undefined])
  }
  // A row that names its session, written with no pid by a walk that ran out before: the pid alone is added.
  expect((await run(JSON.stringify({ ...orch('Orch: alpha'), updated_at: '2026-11-30T10:00:00.000Z' }) + '\n'))?.pid).toBe('777')
  // A row that holds its pid and no name takes the name alone.
  const unnamed = await run(JSON.stringify({ ...orch('Orch: alpha'), role: null, name: null, pid: '501', updated_at: '2026-11-30T10:00:00.000Z' }) + '\n')
  expect([unnamed?.name, unnamed?.pid]).toEqual(['Review: gnss-engine', '501'])
  // A pid the row holds is its walk's, and stays.
  expect((await run(JSON.stringify({ ...orch('Orch: alpha'), pid: '501', updated_at: '2026-11-30T10:00:00.000Z' }) + '\n'))?.pid).toBe('501')
})

test('with the module directory overridden, the measure and the pane use it, and nothing lands in the config dir', async () => {
  // A harness driving a host on the machine's own config dir sets ORCHESTRATOR_MODULE_DIR: its
  // rows and measures stay in its sandbox, and the operator's store never sees them.
  const SANDBOX = '/sandbox/module'
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.env['ORCHESTRATOR_MODULE_DIR'] = SANDBOX
  await drive(composedChains(), 'session.measure', fx.dollar, {})
  expect(fx.files.has(`${SANDBOX}/store/sessions/s-one`)).toBe(true)
  expect(fx.files.has(`${SANDBOX}/measure/s-one.json`)).toBe(true)
  expect([...fx.files.keys()].filter(p => p.startsWith(`${HOME}/.claude/claude-orchestrator/store`) || p.startsWith(`${HOME}/.claude/claude-orchestrator/measure`))).toEqual([])
  fx.files.set(`${SANDBOX}/store/sessions/s-alpha`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: alpha', context_percent: 12 })) + '\n')
  fx.files.set(`${SESSIONS}/s-real`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: real', context_percent: 40 })) + '\n')
  const drawn = JSON.stringify(await coordinatorRender(fx))
  expect(drawn).toContain('Orch: alpha')
  expect(drawn).not.toContain('Orch: real')
})

test('an open pane redraws on its own clock while its session waits, and the clock stops with any close', async () => {
  // A render was raised only by this session's own measure: a coordinator waiting on
  // the others saw their rows frozen at its last turn. The open starts a clock that
  // re-raises the render; the command's close and the pane's own close both stop it.
  const { handlers, matchers } = mounted(registerSupervision)
  expect(matchers['ui.close']).toEqual({ id: [...PANE_IDS] })
  const fx = fakeDollar({ launchName: 'Coord: main' })
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.timers.length).toBe(1)
  expect(fx.timers[0]!.ms).toBe(2000)
  fx.timers[0]!.fn()
  expect(fx.invalidated).toEqual(['ui.render'])
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.timers[0]!.cancelled).toBe(true)
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.timers.length).toBe(2)
  const e = { id: 'supervision', origin: { kind: 'person' } }
  expect(await handlers['ui.close'](fx.dollar, e, (x: unknown) => x)).toBe(e)
  expect(fx.timers[1]!.cancelled).toBe(true)
})

test('an open coordinator\'s pane redraws within one tick of a write in its round, and a tick that sees none draws nothing', async () => {
  // A question settled in its sender's tab or closed by the coordinator stayed drawn up to the
  // clock's 20 s. The clock now ticks every 2 s and stats the round's directory, a rename
  // into it moving its mtime: a tick redraws only when it moved since the last draw, or when the
  // last draw is 20 s old, so the ages and fills still move.
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  const roundDir = `${HOME}/.claude/claude-orchestrator/round`
  let mtime = 1000
  let stats = 0
  const stat = fx.dollar.fs.stat
  fx.dollar.fs.stat = async (p: string) => {
    if (p !== roundDir) return stat(p)
    stats++
    return { kind: 'dir', size: 0, mtimeMs: mtime }
  }
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.timers.map(t => t.ms)).toEqual([2000])
  await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x }))
  const tick = async () => {
    fx.timers[0]!.fn()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  await tick()
  expect(fx.invalidated).toEqual([])
  expect(stats).toBe(2)
  mtime = 2000
  await tick()
  expect(fx.invalidated).toEqual(['ui.render'])
  await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x }))
  await tick()
  expect(fx.invalidated).toEqual(['ui.render'])
  // No write for 20 s: the clock still redraws, its ages and fills moving.
  for (let i = 0; i < 8; i++) await tick()
  expect(fx.invalidated).toEqual(['ui.render'])
  await tick()
  expect(fx.invalidated).toEqual(['ui.render', 'ui.render'])
})

test('a coordinator\'s pane whose draw throws is not redrawn at every tick, its round absent or unmoved', async () => {
  // The round's mtime last drawn was left unset when a draw threw before reading it: every tick
  // then saw it moved, and the pane redrew every 2 s for as long as the draw kept failing.
  const roundDir = `${HOME}/.claude/claude-orchestrator/round`
  for (const mtime of [null, 1000]) {
    const { handlers } = mounted(registerSupervision)
    const fx = coordinatorSession()
    const stat = fx.dollar.fs.stat
    fx.dollar.fs.stat = async (p: string) => {
      if (p !== roundDir) return stat(p)
      if (mtime === null) throw new Error(`ENOENT: ${p}`)
      return { kind: 'dir', size: 0, mtimeMs: mtime }
    }
    const read = fx.dollar.fs.read
    fx.dollar.fs.read = (p: string) => {
      if (p === `${SESSIONS}/s-one`) throw new Error('the store cannot be read')
      return read(p)
    }
    await handlers['command.run'](fx.dollar, supervisionRun)
    const tick = async () => {
      fx.timers[0]!.fn()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    }
    await tick()
    expect(fx.invalidated).toEqual(['ui.render'])
    await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x }))
    for (let i = 0; i < 5; i++) await tick()
    // A round present is redrawn once for the move the failed draw never recorded, then no more.
    expect(fx.invalidated).toEqual(mtime === null ? ['ui.render'] : ['ui.render', 'ui.render'])
  }
})

// --- the coordinator's round ------------------------------------------------------------------

const ROUND = `${HOME}/.claude/claude-orchestrator/round`
const RECORD = `${HOME}/.claude/claude-orchestrator/coordinator.json`

function entry(from: string, since: string, over: Partial<RoundEntry> = {}): RoundEntry {
  return {
    id: `${from.replace(/\W/g, '')}-${since.slice(11, 13)}${since.slice(14, 16)}`, from, session: `s-${from}`, kind: 'operator', since,
    blocks: 'phase 3', question: '_Question_ : Merge it?', choices: [], recommendation: null, status: 'open', at: since, answer: null, ...over,
  }
}


async function coordinatorRender(fx: Fx, handlers = mounted(registerSupervision).handlers, event = renderEvent) {
  await handlers['command.run'](fx.dollar, supervisionRun)
  return drawnTree(await handlers['ui.render'](fx.dollar, event, (x: unknown) => ({ passed: x })))
}

test('no open question: nothing is drawn below the rows, and an orchestrator\'s pane never draws the round', async () => {
  const bare = fakeDollar({ launchName: 'Coord: main' })
  const settled = fakeDollar({ launchName: 'Coord: main' })
  for (const fx of [bare, settled]) fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low', context_percent: 30, updated_at: '2026-10-18T10:00:00.000Z' })) + '\n')
  for (const done of [entry('Orch: low', '2026-10-18T10:03:00.000Z', { status: 'closed' }), entry('Orch: low', '2026-10-18T10:04:00.000Z', { kind: 'done', blocks: null })]) {
    settled.files.set(`${ROUND}/${done.id}.json`, JSON.stringify(done) + '\n')
  }
  const settledTree = await coordinatorRender(settled)
  expect(JSON.stringify(settledTree)).toBe(JSON.stringify(await coordinatorRender(bare)))
  // The title and the block: no question line below the block.
  expect(kidsOf(settledTree).length).toBe(2)
  expect(JSON.stringify(settledTree)).not.toContain('Merge it?')

  const orch = fakeDollar({ launchName: 'Orch: phase-3' })
  const asked = entry('Orch: phase-3', '2026-10-18T10:03:00.000Z')
  orch.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
  expect(JSON.stringify(await coordinatorRender(orch))).not.toContain('pending')
})

test('the archive under the round is read by nothing: an open question planted there is neither read nor drawn', async () => {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/live`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: live', context_percent: 30 })) + '\n')
  const hidden = askedObject('live', 'Orch: live', '2026-10-18T10:03:00.000Z')
  fx.files.set(`${ROUND}/archive/${hidden.id}.json`, JSON.stringify(hidden) + '\n')
  expect(await readAsked(fx.dollar)).toEqual([])
  expect(JSON.stringify(await coordinatorRender(fx, undefined, askedEvent))).not.toContain('pending')
  // The same question directly under the round is drawn: only its place kept it out.
  const control = fakeDollar({ launchName: 'Coord: main' })
  control.files.set(`${SESSIONS}/live`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: live', context_percent: 30 })) + '\n')
  control.files.set(`${ROUND}/${hidden.id}.json`, JSON.stringify(hidden) + '\n')
  expect((await readAsked(control.dollar)).length).toBe(1)
  expect(JSON.stringify(await coordinatorRender(control, undefined, askedEvent))).toContain('Questions for you — 1 pending')
})

test('a round directory that cannot be listed is one log line and no entry; one never written is no failure', async () => {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  expect(await readRound(fx.dollar)).toEqual([])
  expect(fx.written).toEqual([])
  fx.files.set(ROUND, '')
  fx.dollar.fs.list = async () => { throw new Error('EACCES: permission denied') }
  expect(await readRound(fx.dollar)).toEqual([])
  expect(fx.written.filter(l => l.includes(`round: cannot list ${ROUND}: EACCES: permission denied`)).length).toBe(1)
})

// --- the pane opens on his word, and as its role left it ------------------------------------------------------------

const firstTurn = { answer: 'Registered.', reason: 'answer', isAborted: false, durationMs: 1, turnId: 't' }

function coordinatorSession(over: { role?: SessionRow['role']; record?: boolean } = {}): Fx {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'role' in over ? over.role : 'coordinator', name: 'Coord: main' })) + '\n')
  if (over.record !== false) fx.files.set(RECORD, JSON.stringify({ name: 'Coord: main [abc]', tty: '/dev/ttys001' }))
  return fx
}

const CHOICE = `${HOME}/.claude/claude-orchestrator/pane-choice.json`

// The successor coordinator: a fresh session (the host's state of one session starts empty), a
// fresh module, the machine's files as the predecessor left them.
function successorOf(predecessor: Fx): Fx {
  const successor = coordinatorSession()
  for (const [path, text] of predecessor.files) if (!successor.files.has(path)) successor.files.set(path, text)
  return successor
}

// Everything that can happen to a coordinator's session once the pane was closed: the end of its
// turns, a start, a reload of the module, and the round's wake. None may open the pane.
async function everyTrigger(fx: Fx): Promise<void> {
  const chain = mounted(registerSupervision).handlers
  const waking = mounted(registerWake).handlers
  await waking['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  await chain['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  await chain['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  await chain['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  for (const timer of fx.later.filter(t => t.ms === 30000 && !t.cancelled)) await timer.fn()
}

test('a coordinator\'s pane is not opened by the end of its first turn, nor by any later one: it opens on his word', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  expect(await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)).toBe(firstTurn)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(fx.opened).toEqual([])
  expect(fx.timers).toEqual([])
  expect(fx.files.has(PANE_FILE)).toBe(false)
  // The wake is armed all the same, so his questions reach the tab.
  expect(fx.later.filter(t => t.ms === 30000).length).toBe(1)
  // Opened by his command, the pane lists what the command's pane lists.
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.opened).toEqual([{ id: 'supervision', title: 'Supervision · Sessions', focus: true }])
  expect(fx.timers.map(t => t.ms)).toEqual([2000])
  fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low', context_percent: 30 })) + '\n')
  expect(JSON.stringify(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))).toContain('Orch: low')
})

test('a pane he closed, by the command, the tool or his ✕, stays closed through a start, a turn, a reload, a wake and a succession', async () => {
  const { handlers } = mounted(registerSupervision)
  const closers: [string, (fx: Fx) => Promise<unknown>][] = [
    ['the command', fx => handlers['command.run'](fx.dollar, supervisionRun)],
    ['the tool', fx => handlers['tool.call'](fx.dollar, toolCall('close'))],
    ['his ✕', async fx => { await fx.dollar.ui.close({ id: 'supervision' }); return handlers['ui.close'](fx.dollar, { id: 'supervision', origin: { kind: 'person' } }, (x: unknown) => x) }],
  ]
  for (const [, close] of closers) {
    const fx = coordinatorSession()
    await handlers['command.run'](fx.dollar, supervisionRun)
    expect(fx.opened.length).toBe(1)
    expect(fx.files.has(PANE_FILE)).toBe(true)
    await close(fx)
    expect(fx.files.has(PANE_FILE)).toBe(false)
    await everyTrigger(fx)
    expect(fx.opened.length).toBe(1)
    const successor = successorOf(fx)
    await everyTrigger(successor)
    expect(successor.opened).toEqual([])
    expect(successor.timers).toEqual([])
    expect(successor.files.has(PANE_FILE)).toBe(false)
    expect(successor.files.has(CHOICE)).toBe(false)
  }
})

// The pane's host side ends with the session that drew it: the host closes it, with no word of his.
async function endedByHost(fx: Fx, handlers: Handlers): Promise<void> {
  await fx.dollar.ui.close({ id: 'supervision' })
  await handlers['ui.close'](fx.dollar, { id: 'supervision', origin: { kind: 'host' } }, (x: unknown) => x)
  await handlers['session.end'](fx.dollar, endEvent, (x: unknown) => x)
}

// A session of `launchName`'s role over the machine's files as its predecessor left them, its
// host state its own, its first turn started by a fresh module.
async function successorStart(predecessor: Fx, launchName: string): Promise<Fx & { handlers: Handlers }> {
  const successor = fakeDollar({ launchName })
  for (const [path, text] of predecessor.files) successor.files.set(path, text)
  const { handlers } = mounted(registerSupervision)
  await handlers['turn.start'](successor.dollar, { turnId: 't' }, (x: unknown) => x)
  return { ...successor, handlers }
}

const ROLES_WITH_A_PANE = [['Coord: main', 'Supervision · Sessions', ' Sessions '], ['Orch: belt', 'Supervision · Sessions', ' Workers ']] as const

test('a pane open when its session ends is open in the successor, the coordinator\'s and the orchestrator\'s', async () => {
  for (const [launchName, title, first] of ROLES_WITH_A_PANE) {
    const { handlers } = mounted(registerSupervision)
    const fx = fakeDollar({ launchName })
    await handlers['command.run'](fx.dollar, supervisionRun)
    await endedByHost(fx, handlers)
    const successor = await successorStart(fx, launchName)
    expect(successor.opened).toEqual([{ id: 'supervision', title, focus: true }])
    expect(successor.timers.map(t => t.ms)).toEqual([2000])
    expect((await tabsDrawn(successor, successor.handlers, SESSIONS_TAB))[0]!.props.label).toBe(first)
  }
})

test('the successor carries its predecessor\'s name without the host\'s reference, and a role\'s pane is its own', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Orch: belt [a1b2c3]' })
  await handlers['command.run'](fx.dollar, supervisionRun)
  await endedByHost(fx, handlers)
  expect((await successorStart(fx, 'Orch: belt [zzzzzz]')).opened.length).toBe(1)
  expect((await successorStart(fx, 'Orch: other')).opened).toEqual([])
  expect((await successorStart(fx, 'Coord: main')).opened).toEqual([])
  expect((await successorStart(fx, 'Agent: belt-p3')).opened).toEqual([])
})

test('a pane closed by his word, the command, the tool or his ✕, is closed in the successor, the orchestrator\'s too', async () => {
  const closers: [string, (fx: Fx, handlers: Handlers) => Promise<unknown>][] = [
    ['the command', (fx, handlers) => handlers['command.run'](fx.dollar, supervisionRun)],
    ['the tool', (fx, handlers) => handlers['tool.call'](fx.dollar, toolCall('close'))],
    ['his ✕', async (fx, handlers) => { await fx.dollar.ui.close({ id: 'supervision' }); return handlers['ui.close'](fx.dollar, { id: 'supervision', origin: { kind: 'person' } }, (x: unknown) => x) }],
  ]
  for (const [launchName] of ROLES_WITH_A_PANE) {
    for (const [, close] of closers) {
      const { handlers } = mounted(registerSupervision)
      const fx = fakeDollar({ launchName })
      await handlers['command.run'](fx.dollar, supervisionRun)
      await close(fx, handlers)
      await endedByHost(fx, handlers)
      const successor = await successorStart(fx, launchName)
      expect(successor.opened).toEqual([])
      expect(successor.timers).toEqual([])
    }
  }
})

test('his close by the tool, the pane being gone already, is kept: the successor leaves it closed', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Coord: main' })
  await handlers['command.run'](fx.dollar, supervisionRun)
  await fx.dollar.ui.close({ id: 'supervision' })
  expect(await handlers['tool.call'](fx.dollar, toolCall('close'))).toEqual({ result: 'The supervision pane is not open.' })
  expect((await successorStart(fx, 'Coord: main')).opened).toEqual([])
})

test('the pane is put as it was once per module: a pane the host closes again is not reopened by the next turn', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Orch: belt' })
  await handlers['command.run'](fx.dollar, supervisionRun)
  await endedByHost(fx, handlers)
  const fresh = mounted(registerSupervision).handlers
  const successor = fakeDollar({ launchName: 'Orch: belt' })
  for (const [path, text] of fx.files) successor.files.set(path, text)
  await fresh['turn.start'](successor.dollar, { turnId: 't' }, (x: unknown) => x)
  expect(successor.opened.length).toBe(1)
  await successor.dollar.ui.close({ id: 'supervision' })
  await fresh['turn.start'](successor.dollar, { turnId: 't2' }, (x: unknown) => x)
  expect(successor.opened.length).toBe(1)
  // His ✕ in the successor is his word: the role's state goes, whatever the host's walk answers later.
  await fresh['command.run'](successor.dollar, supervisionRun)
  await fresh['ui.close'](successor.dollar, { id: 'supervision', origin: { kind: 'person' } }, (x: unknown) => x)
  expect((await successorStart(successor, 'Orch: belt')).opened).toEqual([])
})

test('a pane the module has no word about, with no close of his on record, is not opened: a missing, torn or foreign choice file opens nothing', async () => {
  for (const text of [undefined, '{ not json', '{"pane":"x"}', 'null', '{"pane":"open","at":"2026-11-15T07:00:00.000Z"}']) {
    const fx = coordinatorSession()
    if (text !== undefined) fx.files.set(CHOICE, text)
    await everyTrigger(fx)
    expect(fx.opened).toEqual([])
  }
})

test('the command and the tool answer as before in an orchestrator and a coordinator', async () => {
  const { handlers } = mounted(registerSupervision)
  const orch = fakeDollar({ launchName: 'Orch: belt' })
  orch.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: belt' })) + '\n')
  expect((await handlers['command.run'](orch.dollar, supervisionRun)).text).toContain('Supervision pane opened;')
  expect(await handlers['command.run'](orch.dollar, supervisionRun)).toEqual({ text: 'Supervision pane closed.' })
  const fx = coordinatorSession()
  expect((await handlers['command.run'](fx.dollar, supervisionRun)).text).toContain('Supervision pane opened;')
  expect(await handlers['tool.call'](fx.dollar, toolCall('close'))).toEqual({ result: 'Supervision pane closed.' })
  expect(await handlers['tool.call'](fx.dollar, toolCall('close'))).toEqual({ result: 'The supervision pane is not open.' })
  for (const session of [orch, fx]) expect([...session.files.keys()].some(path => path.includes('pane-choice'))).toBe(false)
})

test('with the pane closed by his word, the successor presents each due question in its tab', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  await handlers['command.run'](fx.dollar, supervisionRun)
  await handlers['command.run'](fx.dollar, supervisionRun)
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(askedOf(asked)) + '\n')
  fx.files.set(`${SESSIONS}/${asked.session}`, JSON.stringify(row({ role: 'orchestrator', name: asked.from })) + '\n')
  const successor = successorOf(fx)
  await mounted(registerSupervision).handlers['turn.complete'](successor.dollar, firstTurn, (x: unknown) => x)
  expect(successor.opened).toEqual([])
  await successor.later.filter(t => t.ms === 30000)[0]!.fn()
  expect(successor.submitted.length).toBe(1)
  expect(successor.submitted[0]).toContain(asked.from)
})

for (const [label, fx, e] of [
  ['an orchestrator', () => coordinatorSession({ role: 'orchestrator' }), firstTurn],
  ['no coordinator recorded', () => coordinatorSession({ record: false }), firstTurn],
  ['a subagent\'s turn', () => coordinatorSession(), { ...firstTurn, agentId: 'a1' }],
] as const) {
  test(`the pane does not open by itself for ${label}`, async () => {
    const { handlers } = mounted(registerSupervision)
    const session = fx()
    await handlers['turn.complete'](session.dollar, e, (x: unknown) => x)
    expect(session.opened).toEqual([])
    expect([...session.state.values()]).toEqual([])
  })
}

test('a first turn that ends before the first measure wrote the row: the name is walked, the wake armed and no pane opened', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  fx.files.delete(`${SESSIONS}/s-one`)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(fx.opened).toEqual([])
  expect(fx.later.filter(t => t.ms === 30000).length).toBe(1)
  // A row that names no role is read as it is: the session is no coordinator, nothing opens.
  const { handlers: other } = mounted(registerSupervision)
  const plain = coordinatorSession({ role: null })
  await other['turn.complete'](plain.dollar, firstTurn, (x: unknown) => x)
  expect(plain.opened).toEqual([])
})

test('a first turn that ends with no row in the store: the lookup names the coordinator, the wake is armed once and no pane opened', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  fx.files.delete(`${SESSIONS}/s-one`)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(fx.ran.some(run => run.startsWith('ps -t ttys001'))).toBe(true)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(fx.opened).toEqual([])
  expect(fx.later.filter(t => t.ms === 30000).length).toBe(1)
})

test('a coordinator recorded after the first turn: the wake is armed at the first turn end that finds it, and no pane opens', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession({ record: false })
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(fx.later.filter(t => t.ms === 30000)).toEqual([])
  fx.files.set(RECORD, JSON.stringify({ name: 'Coord: main [abc]', tty: '/dev/ttys001' }))
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(fx.later.filter(t => t.ms === 30000).length).toBe(1)
  expect(fx.opened).toEqual([])
})

// --- the coordinator's pane, readable -----------------------------------------------------------

// An element of a drawn tree, as the fake's `ui.resolve` builds it: its component and its props,
// the ones the tests read named.
type El = { readonly type: string; readonly props: Props }
type Props = {
  readonly children?: unknown
  readonly key?: string
  readonly color?: string
  readonly bold?: boolean
  readonly dimColor?: boolean
  readonly position?: string
  readonly right?: number
  readonly top?: number
  readonly width?: number
  readonly href?: string
  readonly label?: string
  readonly value?: string
  readonly paddingLeft?: number
  readonly paddingRight?: number
  readonly paddingTop?: number
  readonly marginTop?: number
  readonly flexDirection?: string
  readonly flexGrow?: number
  readonly flexShrink?: number
  readonly autoFocus?: boolean
  readonly options?: readonly { readonly value: string; readonly label?: string }[]
  readonly onSelect?: (value: string) => unknown
  readonly onPress?: () => unknown
  readonly onSubmit?: (value: string) => unknown
  readonly [prop: string]: unknown
}
// A render's answer, the content it drew under the tab bar: after it, or, in a window of the module's own, below it.
function drawnTree(answer: unknown): El {
  const [first, second] = kidsOf(answer as El)
  return first!.props['height'] === BAR_ROWS && second ? second : first!
}
// The props of a pane whose window leaves the content that of `props`, the bar's rows above it.
const underTabs = (props: { scroll?: { offset: number; bodyRows: number } } & object) => (props.scroll ? { ...props, scroll: { ...props.scroll, bodyRows: props.scroll.bodyRows + BAR_ROWS } } : props)
const isEl = (node: unknown): node is El => typeof node === 'object' && node !== null && 'type' in node && 'props' in node
// An element's children as the elements they are, in their places.
function kidsOf(node: El): El[] {
  const children = node.props.children
  return (Array.isArray(children) ? children : [children]) as El[]
}
// The element at `path` under `node`, each step a child's index.
function elAt(node: El, ...path: number[]): El {
  return path.reduce((parent, index) => {
    const child = kidsOf(parent)[index]
    if (!isEl(child)) throw new Error(`no element at ${path.join('.')}`)
    return child
  }, node)
}
// An element's one text child.
function saidBy(node: El | undefined): string {
  const children = node?.props.children
  if (typeof children !== 'string') throw new Error('not a text element')
  return children
}

// A node's drawn pieces, depth first: the text, its colour and whether it is bold.
type Piece = { text: string; color?: string; bold: boolean }
function pieces(node: unknown): Piece[] {
  if (typeof node === 'string') return [{ text: node, bold: false }]
  if (!isEl(node)) return []
  const children = [node.props.children].flat().filter((kid: unknown) => kid !== undefined)
  if (node.type === 'Text' && children.every((kid: unknown) => typeof kid === 'string')) {
    const color = node.props.color
    return [{ text: children.join(''), ...(color === undefined ? {} : { color }), bold: node.props.bold === true }]
  }
  return children.flatMap(pieces)
}

const AGO = () => new Date(Date.now() - 3 * 60000).toISOString()
const SINCE = '2026-10-19T08:05:00.000Z'
const paneTree = async (rows: Record<string, SessionRow>, round: readonly { readonly id: string }[] = [], event = renderEvent) => {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  for (const [key, value] of Object.entries(rows)) fx.files.set(`${SESSIONS}/${key}`, JSON.stringify(value) + '\n')
  for (const e of round) fx.files.set(`${ROUND}/${e.id}.json`, JSON.stringify(e) + '\n')
  return coordinatorRender(fx, undefined, event)
}
const askedTree = (rows: Record<string, SessionRow>) => paneTree(rows, [], askedEvent)
const orch = (name: string, over: Partial<SessionRow> = {}) => ({ ...row({ role: 'orchestrator', name, context_percent: 30, updated_at: AGO() }), ...over })

test('the coordinator\'s pane opens with a bold title above the orchestrator blocks, and says when there is none', async () => {
  const tree = await paneTree({ low: orch('Orch: low') })
  expect(pieces(elAt(tree, 0))).toEqual([{ text: 'Sessions', bold: true }])
  const empty = await paneTree({})
  expect(pieces(elAt(empty, 0))).toEqual([{ text: 'Sessions', bold: true }])
  expect(pieces(elAt(empty, 1))).toEqual([{ text: 'no live session', bold: false }])
})

const text = (nodes: { text: string }[]) => nodes.map(p => p.text).join('')

test('a plain orchestrator is one line: a dot, its bold name, then its figures in the normal colour', async () => {
  const tree = await paneTree({ low: orch('Orch: low') })
  const block = elAt(tree, 1)
  expect(kidsOf(block).length).toBe(1)
  expect(pieces(elAt(block, 0))).toEqual([
    { text: '●', color: 'suggestion', bold: false },
    { text: ' ', bold: false },
    { text: 'Orch: low', bold: true },
    { text: ' · orchestrator · ', bold: false },
    { text: '30%', bold: false },
    { text: ' · 3m', bold: false },
  ])
  expect(pieces(block).some(p => p.color === 'subtle')).toBe(false)
})

test('an orchestrator waiting for the operator draws a warning dot, a Status line and a Blocks line, both indented', async () => {
  const tree = await paneTree({ w: orch('Orch: w', { waiting: 'operator', waiting_since: SINCE, blocks: 'the merge' }) })
  const block = elAt(tree, 1)
  expect(kidsOf(block).length).toBe(3)
  expect(pieces(elAt(block, 0))[0]).toEqual({ text: '●', color: 'warning', bold: false })
  const [status, blocks] = [elAt(block, 1), elAt(block, 2)]
  expect(status.props.paddingLeft).toBe(2)
  expect(elAt(status, 0).props).toMatchObject({ width: 8, flexShrink: 0 })
  const [label, words] = pieces(status)
  expect(label).toEqual({ text: 'Status:', bold: false })
  expect(words?.color).toBe('warning')
  expect(words?.text).toMatch(/^waiting for the operator since \d\d:\d\d$/)
  expect(blocks.props.paddingLeft).toBe(2)
  expect(pieces(blocks)).toEqual([{ text: 'Blocks:', bold: false }, { text: 'the merge', bold: false }])
})

test('a long blocks text stays in a column of its own, wrapping under its first character and not under the label', async () => {
  const long = 'release out of draft and squash merge of geonative-api#1749, geonative-api#1751 and front-office#1545 (G2/G5 with #1751, G6 with #1749 + #1545)'
  const tree = await paneTree({ w: orch('Orch: w', { waiting: 'operator', waiting_since: SINCE, blocks: long }) })
  const line = elAt(tree, 1, 2)
  const [labelColumn, textColumn] = [elAt(line, 0), elAt(line, 1)]
  expect(line.props.flexDirection).toBe('row')
  expect(labelColumn.props.width).toBe(8)
  expect(labelColumn.props.flexShrink).toBe(0)
  expect(textColumn.props.flexGrow).toBe(1)
  expect(textColumn.props.flexShrink).toBe(1)
  expect(pieces(textColumn)).toEqual([{ text: long, bold: false }])
})

test('an operator wait that carries no blocks text says unsaid', async () => {
  const tree = await paneTree({ w: orch('Orch: w', { waiting: 'operator', waiting_since: SINCE }) })
  expect(pieces(elAt(tree, 1, 2))[1]?.text).toBe('unsaid')
})

test('a done orchestrator draws a success dot and one Status line in success, with no Blocks line', async () => {
  const tree = await paneTree({ d: orch('Orch: d', { waiting: 'done', waiting_since: SINCE }) })
  const block = elAt(tree, 1)
  expect(kidsOf(block).length).toBe(2)
  expect(pieces(elAt(block, 0))[0]).toEqual({ text: '●', color: 'success', bold: false })
  const [label, words] = pieces(elAt(block, 1))
  expect(label?.text).toBe('Status:')
  expect(words?.color).toBe('success')
  expect(words?.text).toMatch(/^done since \d\d:\d\d, proposes to be closed$/)
})

test('a remote orchestrator keeps its machine in its line', async () => {
  const tree = await paneTree({ r: orch('Orch: r', { machine: 'mini' }) })
  expect(text(pieces(elAt(tree, 1, 0)))).toBe('● Orch: r · orchestrator · remote mini · 30% · 3m')
})

test('one blank line separates two blocks', async () => {
  const tree = await paneTree({ a: orch('Orch: a', { context_percent: 40 }), b: orch('Orch: b') })
  const [first, second] = [elAt(tree, 1), elAt(tree, 2)]
  expect(first.props.marginTop).toBeUndefined()
  expect(second.props.marginTop).toBe(1)
  expect(pieces(elAt(first, 0))[2]?.text).toBe('Orch: a')
})

test('a done proposal is no question: no row stands out', async () => {
  const done = entry('Orch: d', '2026-10-18T10:03:00.000Z', { session: 'd', kind: 'done', blocks: null })
  const tree = await paneTree({ d: orch('Orch: d', { waiting: 'done', waiting_since: SINCE }) }, [done])
  const line = pieces(elAt(tree, 1, 0))
  expect(line.map(p => p.text)).toEqual(['●', ' ', 'Orch: d', ' · orchestrator · ', '30%', ' · 3m'])
  expect(line.some(p => p.bold && p.color === 'suggestion')).toBe(false)
})

test('no question: the section says none, or counts the orchestrators waiting when the round holds none', async () => {
  const none = await askedTree({ low: orch('Orch: low') })
  expect(pieces(elAt(none, 0))).toEqual([
    { text: 'Questions for you', color: 'suggestion', bold: true },
    { text: 'none', bold: false },
  ])
  const waits = { w1: orch('Orch: w1', { waiting: 'operator', waiting_since: SINCE }), w2: orch('Orch: w2', { waiting: 'operator', waiting_since: SINCE }), d: orch('Orch: d', { waiting: 'done', waiting_since: SINCE }) }
  const two = await askedTree(waits)
  expect(pieces(elAt(two, 0))[1]).toEqual({ text: 'none in the pane — 2 orchestrators wait for you: ask the coordinator', bold: false })
  const one = await askedTree({ w1: waits.w1 })
  expect(pieces(elAt(one, 0))[1]?.text).toBe('none in the pane — 1 orchestrator waits for you: ask the coordinator')
})

test('an orchestrator\'s own pane says no agent running in the default text colour, with no title', async () => {
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  fx.env['ITERM_SESSION_ID'] = 'w0t1p0:OWNER-1'
  const tree = await coordinatorRender(fx)
  expect(kidsOf(tree).map(kid => [kid.props.color, kid.props.children])).toEqual([[undefined, 'no worker running']])
})

// --- answering from the coordinator's pane ------------------------------------------------------

// Every element of a tree whose props match, depth first.
function findAll(node: unknown, match: (node: El) => boolean): El[] {
  if (!isEl(node)) return []
  const kids = [node.props.children].flat().filter((kid: unknown) => kid !== undefined)
  return [...(match(node) ? [node] : []), ...kids.flatMap(kid => findAll(kid, match))]
}
// The first element of a tree that matches; none fails the test.
function firstOf(tree: unknown, match: (node: El) => boolean): El {
  const found = findAll(tree, match)[0]
  if (found === undefined) throw new Error('no such element')
  return found
}
const button = (tree: unknown, key: string) => firstOf(tree, n => n.type === 'Button' && n.props.key === key)
const picker = (tree: unknown) => firstOf(tree, n => n.type === 'Select')
const pick = (tree: unknown, value: string) => picker(tree).props.onSelect!(value)
const texts = (tree: unknown) => findAll(tree, n => n.type === 'Text' && typeof n.props.children === 'string').map(n => n.props.children as string)
// A tree's rows as the terminal shows them, each cleared of the card's border and of the spaces
// around its words.
const shown = (tree: El, width = 200) => drawScreen(tree, width).map(line => line.replace(/^[│ ]+|[│ ]+$/g, ''))

// A coordinator with one live orchestrator asking, its send recorded (or refused), its pane drawn.
async function askingPane(asked: RoundEntry[], over: { refuse?: string; throws?: string; surface?: string } = {}) {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low', context_percent: 30 })) + '\n')
  for (const e of asked) fx.files.set(`${ROUND}/${e.id}.json`, JSON.stringify(e) + '\n')
  const sent: { to: unknown; text: string }[] = []
  fx.dollar.session.send = async (args: { to: unknown; text: string }) => {
    sent.push(args)
    if (over.throws) throw new Error(over.throws)
    return over.refuse ? { isDelivered: false, reason: over.refuse } : { isDelivered: true }
  }
  const { handlers } = mounted(registerSupervision)
  await handlers['command.run'](fx.dollar, supervisionRun)
  const render = async (props: object = {}) => drawnTree(await handlers['ui.render'](fx.dollar, { ...askedEvent, props: underTabs(props), surface: over.surface ?? 'terminal' }, (x: unknown) => ({ passed: x })))
  const stored = (id: string) => JSON.parse(String(fx.files.get(`${ROUND}/${id}.json`))) as RoundEntry
  // The pane's ring moved onto `element`, or off its elements when absent, by the operator.
  const ring = (element?: string) => handlers['ui.focus'](fx.dollar,
    { component: 'Pane', requestId: 'questions', ...(element ? { plugin: 'orchestrator', element } : {}), origin: { kind: 'person' } },
    () => ({}))
  return { fx, sent, render, stored, ring, handlers }
}

// A question asked with `ask` (question.ts), as the tool stores it.
const askedObject = (session: string, name: string, at: string, over: Record<string, unknown> = {}) => ({
  v: 2, id: `q-${session}-${at.replace(/\D/g, '')}`, sender: { session, name, role: 'orchestrator', machine: 'box-1' },
  subject: 'merge order', context: 'Two pull requests touch one file.', ask: 'Which merges first?',
  choices: [{ letter: 'A', text: 'acme/app#1 first' }, { letter: 'B', text: 'acme/app#2 first' }], recommended: 'A', why: 'no rebase',
  blocks: 'acme/app#1', status: 'open', at, answer: null, seq: 1, ...over,
})

test('the pane draws the first question asked with ask from its fields, its asker once, and counts all of them', async () => {
  const { fx, render } = await askingPane([])
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const second = askedObject('low', 'Orch: low', '2026-10-18T10:05:00.000Z', { subject: 'tag order', choices: [], recommended: null, why: null })
  for (const asked of [first, second]) fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
  const tree = await render()
  const drawn = texts(tree)
  expect(drawn).toContain('Questions for you — 2 pending')
  expect(drawn.filter(t => t === 'Orch: low · orchestrator · box-1')).toEqual(['Orch: low · orchestrator · box-1'])
  const lines = shown(tree)
  const at = (text: string) => lines.findIndex(line => line.includes(text))
  expect(['merge order', 'Two pull requests touch one file.', 'Which merges first?', '[A] acme/app#1 first  ★', '[B] acme/app#2 first', '★ Recommendation: A — no rebase', 'Blocks: acme/app#1']
    .map(at).every((index, i, all) => index > 0 && (i === 0 || index > all[i - 1]!))).toBe(true)
  expect(at('tag order')).toBe(-1)
  expect(lines.some(line => /Question \d of \d/.test(line))).toBe(false)
})

test('a question asked with ask alone takes the place of the none line, and one whose asker has no live row is not drawn', async () => {
  const { fx, render } = await askingPane([])
  fx.files.set(`${ROUND}/q-low.json`, JSON.stringify(askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')) + '\n')
  fx.files.set(`${ROUND}/q-gone.json`, JSON.stringify(askedObject('gone', 'Orch: gone', '2026-10-18T10:03:00.000Z')) + '\n')
  fx.files.set(`${ROUND}/q-done.json`, JSON.stringify(askedObject('low', 'Orch: low', '2026-10-18T10:02:00.000Z', { status: 'answered', subject: 'settled' })) + '\n')
  const drawn = texts(await render())
  expect(drawn).toContain('Questions for you — 1 pending')
  expect(drawn).toContain('Orch: low · orchestrator · box-1')
  expect(drawn.some(t => t.includes('Orch: gone') || t.includes('settled'))).toBe(false)
  expect(drawn).not.toContain('none')
  // The rows the pane counts for its window are the rows it draws.
  expect(await countedRows(render)).toBe(drawScreen(await render({ bodyColumns: 200 }), 198).length)
})

// Row 723: a worker stopped on a permission dialog is drawn (it waits on the operator), and counted.
test('a worker waiting on a permission dialog is counted in the line that says who waits for the operator, and the section is no longer none', async () => {
  const dialog = { ...row({ role: 'worker', name: 'Agent: belt' }), waiting: 'operator' as const, waiting_since: SINCE, blocks: 'permission dialog: Bash ls' }
  expect(texts(await paneTree({ a: orch('Orch: a'), w: dialog }))).toContain('Agent: belt')
  const drawn = texts(await askedTree({ a: orch('Orch: a'), w: dialog }))
  expect(drawn).toContain('none in the pane — 1 session waits for you: ask the coordinator')
  expect(drawn).not.toContain('none')
  const both = texts(await askedTree({ a: orch('Orch: a', { waiting: 'operator', waiting_since: SINCE }), w: dialog }))
  expect(both).toContain('none in the pane — 2 sessions wait for you: ask the coordinator')
  const running = texts(await askedTree({ a: orch('Orch: a'), w: row({ role: 'worker', name: 'Agent: belt' }) }))
  expect(running).toContain('none')
  expect(running.some(t => /wait/.test(t) && /for you/.test(t))).toBe(false)
})

test('beside questions asked with ask alone, the section still counts the orchestrators waiting with none drawn, never the asker the pane draws', async () => {
  const rows = { low: orch('Orch: low', { waiting: 'operator', waiting_since: SINCE }), w1: orch('Orch: w1', { waiting: 'operator', waiting_since: SINCE }) }
  const asked = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const drawn = texts(await paneTree(rows, [asked], askedEvent))
  expect(drawn).toContain('1 orchestrator waits for you: ask the coordinator')
  expect(drawn).toContain('Orch: low · orchestrator · box-1')
  const alone = texts(await paneTree({ low: rows.low }, [asked], askedEvent))
  expect(alone.some(t => /waits? for you/.test(t) || t === 'none')).toBe(false)
})

// A question asked with `ask` alone in the pane is answered there, its controls under its own lines.
async function askedPane(objects: Record<string, unknown>[], over: { refuse?: string; surface?: string } = {}) {
  const pane = await askingPane([], over)
  for (const object of objects) pane.fx.files.set(`${ROUND}/${String(object['id'])}.json`, JSON.stringify(object) + '\n')
  return pane
}

test('with no card, the first question asked with ask takes a picker under its own lines, its asker line kept', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const second = askedObject('low', 'Orch: low', '2026-10-18T10:05:00.000Z', { subject: 'tag order' })
  const { render, fx } = await askedPane([first, second])
  const tree = await render()
  expect(texts(tree)).toContain('Orch: low · orchestrator · box-1')
  expect(findAll(tree, n => n.type === 'Select').length).toBe(1)
  expect(picker(tree).props.options!.map(o => o.value)).toEqual(['A', 'B', 'other'])
  expect(picker(tree).props.value).toBe('A')
  const lines = shown(tree)
  const at = (text: string) => lines.findIndex(line => line.includes(text))
  expect(at('Blocks: acme/app#1')).toBeLessThan(at('Choose: A (recommended)'))
  expect(at('tag order')).toBe(-1)
  expect(lines.some(line => line.startsWith('arrows: move') || line.includes('Enter: choose'))).toBe(true)
  expect(fx.focused.map(f => f.key)).toContain(`choices:${first.id}`)
  expect(await countedRows(render)).toBe(drawScreen(await render({ bodyColumns: 200 }), 198).length)
})

test('a pick on a question asked with ask answers it by the pane, sends its asker the answer once, and draws the next', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const second = askedObject('low', 'Orch: low', '2026-10-18T10:05:00.000Z', { subject: 'tag order' })
  const { fx, sent, render } = await askedPane([first, second])
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'coordinator', name: 'Coord: main', context_percent: 10 })) + '\n')
  await pick(await render(), 'B')
  const stored = JSON.parse(String(fx.files.get(`${ROUND}/${first.id}.json`)))
  expect(stored.status).toBe('answered')
  expect(stored.seq).toBe(2)
  expect(stored.answer).toEqual({ text: 'B : acme/app#2 first', by: 'pane', at: stored.answer.at, settler: 'Coord: main' })
  expect(stored.delivery).toMatchObject({ state: 'delivered', attempts: 1 })
  expect(sent).toEqual([{ to: { sessionId: 'low' }, text: `[module] The operator answered your question ${first.id} « merge order » (blocks: acme/app#1) through Coord: main at ${stored.answer.at} — B : acme/app#2 first` }])
  const after = await render()
  expect(texts(after)).toContain('Questions for you — 1 pending')
  expect(picker(after).props.key).toBe(`choices:${second.id}`)
})

test('three open questions from two askers, the later asker\'s one urgent: the urgent one is drawn alone, its chooser answers it, then the earliest of the rest is drawn', async () => {
  const early = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { subject: 'early one' })
  const urgent = askedObject('high', 'Orch: high', '2026-10-18T10:05:00.000Z', { subject: 'urgent one', urgent: true })
  const late = askedObject('low', 'Orch: low', '2026-10-18T10:06:00.000Z', { subject: 'late one' })
  const { fx, sent, render } = await askedPane([early, urgent, late])
  fx.files.set(`${SESSIONS}/high`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: high', context_percent: 10 })) + '\n')
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'coordinator', name: 'Coord: main', context_percent: 10 })) + '\n')
  const subjects = (tree: El) => shown(tree).filter(line => /one$/.test(line) && !line.startsWith('Orch:'))
  const askers = (tree: El) => shown(tree).filter(line => line.startsWith('Orch:') && line.includes(' · orchestrator · box-1'))
  const first = await render()
  expect(texts(first)).toContain('Questions for you — 3 pending')
  expect(subjects(first)).toEqual(['Urgent — urgent one'])
  expect(askers(first)).toEqual(['Orch: high · orchestrator · box-1'])
  expect(picker(first).props.key).toBe(`choices:${urgent.id}`)
  await pick(first, 'B')
  expect(JSON.parse(String(fx.files.get(`${ROUND}/${urgent.id}.json`))).status).toBe('answered')
  expect(sent.map(message => message.to)).toEqual([{ sessionId: 'high' }])
  for (const stays of [early, late]) expect(JSON.parse(String(fx.files.get(`${ROUND}/${stays.id}.json`))).status).toBe('open')
  const next = await render()
  expect(texts(next)).toContain('Questions for you — 2 pending')
  expect(subjects(next)).toEqual(['early one'])
  expect(askers(next)).toEqual(['Orch: low · orchestrator · box-1'])
  expect(picker(next).props.key).toBe(`choices:${early.id}`)
})

test('the Other answer of a question asked with ask is its field once picked, its words the answer; an empty field sends nothing', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const { fx, sent, render } = await askedPane([first])
  expect(findAll(await render(), n => n.type === 'Input').length).toBe(0)
  await pick(await render(), 'other')
  const field = input(await render())
  expect(field.props).toMatchObject({ key: `answer:${first.id}`, label: 'Other answer', rows: 4 })
  await field.props.onSubmit!('   ')
  expect(sent).toEqual([])
  await field.props.onSubmit!('  neither, merge both  ')
  expect(JSON.parse(String(fx.files.get(`${ROUND}/${first.id}.json`))).answer.text).toBe('neither, merge both')
  expect(sent.length).toBe(1)
})

// The host's terminal field wraps its text, and places its caret, at the pane's whole width less
// its label and its hint, whatever space the boxes around it take: a field drawn indented by four
// columns had lines four columns wider than its room, which the host cut with « … », its caret
// rows below at the column of a line it did not draw (the operator's report of 2026-11-18).
const sideOf = (path: El[], side: 'Left' | 'Right') => path.reduce((sum, el) => {
  const p = el.props
  return sum + Number(p[`padding${side}`] ?? p['paddingX'] ?? p['padding'] ?? 0) + Number(p[`margin${side}`] ?? p['marginX'] ?? p['margin'] ?? 0)
}, 0)
function pathTo(node: unknown, match: (node: El) => boolean): El[] | null {
  if (!isEl(node)) return null
  if (match(node)) return [node]
  for (const kid of [node.props.children].flat()) {
    const found = pathTo(kid, match)
    if (found) return [node, ...found]
  }
  return null
}

test('the Other answer field is drawn across the pane\'s whole width, the width the host wraps it at', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const { render } = await askedPane([first])
  await pick(await render(), 'other')
  const path = pathTo(await render(), n => n.type === 'Input')!
  expect([sideOf(path, 'Left'), sideOf(path, 'Right')]).toEqual([0, 0])
  // Over the module's window, shorter than the tree, the track is not drawn beside the field, which would lose those
  // columns, nor over its hint.
  await shortWindowKeepsTheKeyLine(render)
})

async function shortWindowKeepsTheKeyLine(render: (props?: object) => Promise<El>): Promise<void> {
  const short = await render({ scroll: { offset: 0, bodyRows: 6 }, bodyColumns: 80 })
  // The field is as wide as the pane, which is the width the host wraps it at: it takes the track's columns, and none is drawn.
  const fields = findAll(short, n => n.type === 'Box' && n.props['width'] === 80 && findAll(n, field => field.type === 'Input').length === 1)
  expect(fields.length).toBe(1)
  expect(findAll(short, n => n.props?.position === 'absolute' && n.props.right === 0)).toEqual([])
  // The key line is above the window, which is the rows it leaves.
  const [keys, windowed] = kidsOf(short)
  expect(texts(keys!).join(' ')).toContain('Enter')
  expect(windowed!.props['height']).toBe(6 - kidsOf(keys!).length)
}

// The host brings a field that takes the ring into view by moving the window itself, and tells
// the module nothing of that move: the pane is drawn again once it has, so the key line is pinned
// at the window's new top.
test('the field or the picker taking the ring draws the pane again once the host has moved the window to it', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { choices: [], recommended: null, why: null })
  const { fx, render, ring } = await askedPane([first])
  await render()
  fx.later.length = 0
  fx.invalidated.length = 0
  await ring(`answer:${first.id}`)
  expect(fx.invalidated).toEqual([])
  for (const timer of fx.later) timer.fn()
  expect(fx.invalidated).toEqual(['ui.render'])
  fx.later.length = 0
  await ring(`choices:${first.id}`)
  for (const timer of fx.later) timer.fn()
  expect(fx.invalidated).toEqual(['ui.render', 'ui.render'])
  // One draw a ring: that draw asks for no ring, and for no other draw.
  fx.later.length = 0
  const rings = fx.focused.length
  await render()
  for (const timer of fx.later) timer.fn()
  expect([fx.focused.length, fx.invalidated.length]).toEqual([rings, 2])
})

// The window is the module's own: the host has nothing to scroll, so the wheel and the ring are answered here, and the
// picker or the field the ring lands on is brought into view by the module.
test('over « Questions » the module answers the wheel and the ring itself, brings the picker and the field into view, and asks the host to move nothing', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { context: 'Two pull requests touch one file. '.repeat(20).trim() })
  const { fx, render, ring, handlers } = await askedPane([first])
  const props = { scroll: { offset: 0, bodyRows: 12 }, bodyColumns: 50 }
  // The rows above the window's content, as the margin hides them.
  const above = async () => Math.abs(Number(findAll(await render(props), n => n.props.marginTop !== undefined)[0]?.props.marginTop ?? 0))
  // The picker is below the first rows of a long question: the first draw shows it.
  expect(await above()).toBeGreaterThan(0)
  const wheel = async (by: number) => {
    let passed = false
    await handlers['ui.scroll'](fx.dollar, { component: 'Pane', requestId: 'questions', by, offset: 0, bodyRows: 12 + BAR_ROWS, contentRows: 40, origin: { kind: 'person' } }, () => { passed = true; return {} })
    return passed
  }
  expect(await wheel(-100)).toBe(false)
  expect(await above()).toBe(0)
  // The ring landing on the picker below brings it back.
  await ring(`choices:${first.id}`)
  expect(await above()).toBeGreaterThan(0)
  await wheel(-100)
  await pick(await render(props), 'other')
  expect(await above()).toBeGreaterThan(0)
  expect(input(await render(props)).props.key).toBe(`answer:${first.id}`)
  await afterDraw(fx)
  expect(fx.scrolled).toEqual([])
})

// On host 2.1.340 a page key or a wheel that takes the picker out of the window left it every key: the host gives keys to an
// element in view only. The window still goes where the person puts it, and the picker holding the ring stays drawn at its edge.
test('over « Questions » the picker holding the ring is drawn beside the window once the window has left it, its place in the card empty', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { context: 'Two pull requests touch one file. '.repeat(20).trim() })
  const { fx, render, ring, handlers } = await askedPane([first])
  const props = { scroll: { offset: 0, bodyRows: 12 }, bodyColumns: 50 }
  const above = async () => Math.abs(Number(findAll(await render(props), n => n.props.marginTop !== undefined)[0]?.props.marginTop ?? 0))
  const scroll = (by: number) => handlers['ui.scroll'](fx.dollar, { component: 'Pane', requestId: 'questions', by, offset: 0, bodyRows: 12 + BAR_ROWS, contentRows: 40, origin: { kind: 'person' } }, () => ({}))
  // Whether the picker is drawn in the window's content, which the margin moves, or beside it, where the window leaves it.
  const shown = async (): Promise<number> => Number(findAll(await render(props), n => n.props['overflow'] === 'hidden')[0]?.props['height'])
  const inWindow = async (): Promise<boolean> => pathTo(await render(props), n => n.type === 'Select')!.some(n => n.props.marginTop !== undefined)
  await ring(`choices:${first.id}`)
  expect(await above()).toBeGreaterThan(0)
  expect(await inWindow()).toBe(true)
  const inView = await shown()
  // The window goes up, as the person asked: the picker is drawn once, beside it, with the rows it takes.
  await scroll(-100)
  expect(await above()).toBe(0)
  expect(await inWindow()).toBe(false)
  expect(findAll(await render(props), n => n.type === 'Select').length).toBe(1)
  expect(await shown()).toBeLessThan(inView)
  // It answers from there.
  await pick(await render(props), 'other')
  // The ring asked back on it brings the window to it: it is in the window again.
  await ring(`choices:${first.id}`)
  expect(await inWindow()).toBe(true)
})

// The host tells the module nothing of a ring the module asked; with the ring off the content the host has a row to scroll
// and takes the arrows for the window, with it on the content they are the picker's.
test('over « Questions » the ring the module asked on the picker is noted, the arrows then the picker\'s, and the clearing button is brought into view by its key', async () => {
  const open = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { context: 'Two pull requests touch one file. '.repeat(20).trim() })
  const { fx, render, ring, handlers } = await askedPane([open, failedReplica()])
  remoteRow(fx, 'Orch: belt', 'far')
  const props = { scroll: { offset: 0, bodyRows: 12 }, bodyColumns: 50 }
  const whole = async () => await handlers['ui.render'](fx.dollar, { ...askedEvent, props: underTabs(props) }, passed) as unknown as El
  await whole()
  for (let i = 0; i < 10; i++) await Promise.resolve()
  expect((await whole()).props['marginBottom']).toBeUndefined()
  const above = async () => Math.abs(Number(findAll(await render(props), n => n.props.marginTop !== undefined)[0]?.props.marginTop ?? 0))
  await handlers['ui.scroll'](fx.dollar, { component: 'Pane', requestId: 'questions', by: -100, offset: 0, bodyRows: 12 + BAR_ROWS, contentRows: 40, origin: { kind: 'person' } }, () => ({}))
  expect(await above()).toBe(0)
  await ring('clear-failed')
  expect(await above()).toBeGreaterThan(0)
  expect(button(await render(props), 'clear-failed')).toBeDefined()
})

test('over « Questions » a question without choices has its field brought into view once, with no ring asked', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { choices: [], recommended: null, why: null, context: 'Two pull requests touch one file. '.repeat(20).trim() })
  const { fx, render, handlers } = await askedPane([first])
  const props = { scroll: { offset: 0, bodyRows: 12 }, bodyColumns: 50 }
  const above = async () => Math.abs(Number(findAll(await render(props), n => n.props.marginTop !== undefined)[0]?.props.marginTop ?? 0))
  expect(await above()).toBeGreaterThan(0)
  expect(fx.focused).toEqual([])
  // Moved by the person, the window stays where he put it at the next draw.
  await handlers['ui.scroll'](fx.dollar, { component: 'Pane', requestId: 'questions', by: -100, offset: 0, bodyRows: 12 + BAR_ROWS, contentRows: 40, origin: { kind: 'person' } }, () => ({}))
  expect(await above()).toBe(0)
})

test('a question without choices, its field drawn at once, keeps its key line above a short window, with no track', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { choices: [], recommended: null, why: null })
  const { render } = await askedPane([first])
  await shortWindowKeepsTheKeyLine(render)
})

test('a question asked with ask without choices takes the field at once', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { choices: [], recommended: null, why: null })
  const { render } = await askedPane([first])
  const tree = await render()
  expect(findAll(tree, n => n.type === 'Select').length).toBe(0)
  expect(input(tree).props.key).toBe(`answer:${first.id}`)
})

test('on a surface without a picker, a question asked with ask takes a Button per choice', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const { fx, sent, render } = await askedPane([first], { surface: 'mobile' })
  const tree = await render()
  expect(button(tree, 'choice:A').props.label).toBe('[A] acme/app#1 first  ★')
  await button(tree, 'choice:A').props.onPress!()
  expect(JSON.parse(String(fx.files.get(`${ROUND}/${first.id}.json`))).answer.text).toBe('A : acme/app#1 first')
  expect(sent.length).toBe(1)
})

test('a pick on a question asked with ask settled or claimed meanwhile writes and sends nothing', async () => {
  for (const over of [{ status: 'withdrawn' }, { claimed: { typed: 'B', at: '2026-10-18T10:06:00.000Z' } }]) {
    const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
    const { fx, sent, render } = await askedPane([first])
    const drawn = await render()
    fx.files.set(`${ROUND}/${first.id}.json`, JSON.stringify({ ...first, ...over }) + '\n')
    await pick(drawn, 'A')
    expect(JSON.parse(String(fx.files.get(`${ROUND}/${first.id}.json`))).answer).toBeNull()
    expect(sent).toEqual([])
  }
})

test('the pane\'s answer writes no consent file: a consent rests on his quoted, dated words', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z', { choices: [{ letter: 'A', text: 'Accorder' }, { letter: 'B', text: 'Refuser' }] })
  const { fx, render } = await askedPane([first])
  await pick(await render(), 'A')
  expect([...fx.files.keys()].filter(p => p.startsWith(`${HOME}/.claude/consents/`))).toEqual([])
})

test('an answer to a question asked with ask not delivered is written failed on it and said in the pane while its asker has a row', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const { fx, render } = await askedPane([first], { refuse: 'nobody by that name' })
  await pick(await render(), 'A')
  expect(JSON.parse(String(fx.files.get(`${ROUND}/${first.id}.json`))).delivery).toMatchObject({ state: 'failed', reason: 'nobody by that name' })
  expect(texts(await render())).toContain('not delivered: nobody by that name — the answer to Orch: low (blocks: acme/app#1)')
  fx.files.delete(`${SESSIONS}/low`)
  expect(texts(await render()).some(t => t.startsWith('not delivered:'))).toBe(false)
})

test('the coordinator shown a question asked with ask is told in its own session once the pane answers it; one never shown, nothing', async () => {
  const shown = askedObject('low', 'Orch: low', '2026-10-18T10:04:00.000Z')
  const unseen = askedObject('low', 'Orch: low', '2026-10-18T10:05:00.000Z', { subject: 'tag order' })
  const { fx, render } = await askedPane([shown, unseen])
  fx.files.set(LISTED, JSON.stringify([shown.id]) + '\n')
  await pick(await render(), 'A')
  const answeredAt = JSON.parse(String(fx.files.get(`${ROUND}/${shown.id}.json`))).answer.at
  expect(fx.submitted).toEqual([`[module] Settled in the pane: Orch: low's question since ${shown.at} (entry ${shown.id}) — answered at ${answeredAt}. Already closed: drop it, never ask or relay it again, present the next.`])
  await pick(await render(), 'B')
  expect(fx.submitted.length).toBe(1)
})

// The pane is the coordinator's own session: a question it asked itself is reached by no message
// (« no live session … has id »), so the answer is submitted to its own turn, and that one prompt
// tells it settled, shown or not.
test('a pick on a question the pane\'s own session asked submits the answer to that session, sends no message, and draws no « not delivered »', async () => {
  const own = askedObject('s-one', 'Coord: main', '2026-10-18T10:04:00.000Z')
  const { fx, sent, render } = await askedPane([own], { refuse: 'no live session has id s-one' })
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'coordinator', name: 'Coord: main', context_percent: 10 })) + '\n')
  fx.files.set(LISTED, JSON.stringify([own.id]) + '\n')
  await pick(await render(), 'B')
  const stored = JSON.parse(String(fx.files.get(`${ROUND}/${own.id}.json`)))
  expect(stored).toMatchObject({ status: 'answered', answer: { text: 'B : acme/app#2 first', by: 'pane' }, delivery: { state: 'delivered', attempts: 1 } })
  expect(sent).toEqual([])
  expect(fx.submitted).toEqual([`[module] The operator answered your question ${own.id} « merge order » (blocks: acme/app#1) through Coord: main at ${stored.answer.at} — B : acme/app#2 first`])
  expect(texts(await render()).some(t => t.startsWith('not delivered:'))).toBe(false)
})


// --- the selector ---------------------------------------------------------------------------

const input = (tree: unknown) => firstOf(tree, n => n.type === 'Input')

test('the first draw of a question requests the focus on its picker, the host asked to move nothing, a redraw nothing more', async () => {
  const asked = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')
  const { fx, render } = await askedPane([asked])
  const tree = await render()
  expect(fx.focused).toEqual([{ requestId: 'questions', key: `choices:${asked.id}` }])
  // The window is the module's, which brings the picker into view itself.
  expect(fx.scrolled).toEqual([])
  for (const timer of fx.later) timer.fn()
  expect(fx.scrolled).toEqual([])
  // The « À vous » tab's shot, fired above with the others, has armed its next one.
  await new Promise(done => setTimeout(done, 0))
  const armed = fx.later.length
  await render()
  expect(fx.later.length).toBe(armed)
  for (const timer of fx.later) timer.fn()
  expect(fx.focused.length).toBe(1)
  expect(fx.later.filter(t => t.ms === 150).length).toBe(0)
  // For a pane that does not hold the keys yet, the ring starts on the same picker.
  expect(picker(tree).props.autoFocus).toBe(true)
})

// A pane that kept the keys through a reload takes no autoFocus: only this call puts the ring back on the picker.
test('a focus the host refuses from inside the draw is asked once more after it, and no more when refused again', async () => {
  const asked = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')
  const { fx, render } = await askedPane([asked])
  fx.dollar.ui.focus = async (args: { requestId: string; key: string }) => { fx.focused.push(args); return { deny: 'no element of its own is drawn under that key' } }
  await render()
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 10; i++) await Promise.resolve()
    for (const timer of fx.later.splice(0)) timer.fn()
  }
  await render()
  expect(fx.focused.map(f => f.key)).toEqual([`choices:${asked.id}`, `choices:${asked.id}`])
})

test('a focus that lands once the tab is drawn has the pane drawn again, the host having moved the window to the opened picker', async () => {
  const { fx, render } = await askedPane([askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')])
  fx.dollar.ui.focus = async (args: { requestId: string; key: string }) => { fx.focused.push(args); return fx.focused.length === 1 ? { deny: 'not drawn' } : {} }
  fx.dollar.ui.scroll = async () => new Promise<never>(() => undefined)
  await render()
  fx.invalidated.length = 0
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 10; i++) await Promise.resolve()
    for (const timer of fx.later.splice(0).filter(one => one.ms === 150)) timer.fn()
  }
  expect([fx.focused.length, fx.invalidated]).toEqual([2, ['ui.render']])
})

test('without a recommendation the picker starts on the first choice, and a new question asks the focus again', async () => {
  const first = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z', { recommended: null, why: null })
  const second = askedObject('low', 'Orch: low', '2026-10-18T10:05:00.000Z', { subject: 'tag order', recommended: 'B' })
  const { fx, render } = await askedPane([first, second])
  const tree = await render()
  expect(fx.focused).toEqual([{ requestId: 'questions', key: `choices:${first.id}` }])
  expect(picker(tree).props.value).toBe('A')
  await pick(tree, 'A')
  const next = await render()
  expect(picker(next).props).toMatchObject({ key: `choices:${second.id}`, value: 'B' })
  expect(fx.focused).toEqual([{ requestId: 'questions', key: `choices:${first.id}` }, { requestId: 'questions', key: `choices:${second.id}` }])
})

test('a refused or failing focus or scroll request never blocks the draw', async () => {
  const asked = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')
  const { fx, render } = await askedPane([asked])
  fx.dollar.ui.focus = async () => { throw new Error('refused') }
  fx.dollar.ui.scroll = () => { throw new Error('refused') }
  expect(picker(await render())).toBeDefined()
  for (const timer of fx.later) timer.fn()
})

// The fake host's screen draws an Input on one row whatever its `rows`, so the pane's own count
// is read from where its scroll track appears: the fewest window rows that need none.
async function countedRows(render: (props?: object) => Promise<El>, bodyColumns = 200): Promise<number> {
  for (let bodyRows = 1; bodyRows < 400; bodyRows++) {
    const tree = await render({ scroll: { offset: 0, bodyRows }, bodyColumns })
    if (findAll(tree, k => k.props?.position === 'absolute' && k.props.right === 0).length === 0) return bodyRows
  }
  throw new Error('the pane never fits')
}

test('the footer says how keys reach the selector, and names no letter where none answers', async () => {
  const asked = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')
  const { render } = await askedPane([asked])
  const footer = texts(await render()).at(-1)!
  for (const part of ['ctrl+x tab', 'a click', 'arrows', 'Enter', 'Esc']) expect(footer).toContain(part)
  expect(footer).not.toContain('a letter')
  const mobile = await askedPane([asked], { surface: 'mobile' })
  const tapped = texts(await mobile.render()).at(-1)!
  for (const part of ['ctrl+x tab', 'arrows or Tab', 'Enter', 'a letter', 'Esc']) expect(tapped).toContain(part)
})

// The operator's report of 2026-10-25: « A » from the pane at 21:10:00Z, then the same « A »
// relayed again from the coordinator's tab, which had presented the question. An entry the
// coordinator was shown, listed by its `round` or woken for, is settled in its tab at once.
const LISTED = `${HOME}/.claude/claude-orchestrator/round-listed.json`
// --- the pane as the coordinator's round reads it, and the wake of a due question ------------

const PANE_FILE = `${HOME}/.claude/claude-orchestrator/pane.json`
const endEvent = { sessionId: 's-one', reason: 'exit' }

test('the coordinator\'s pane, once open, is recorded for coordinator.sh round, and every close removes the record', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  await handlers['command.run'](fx.dollar, supervisionRun)
  const record = JSON.parse(String(fx.files.get(PANE_FILE)))
  expect([record.session, record.pid, Number.isFinite(Date.parse(record.at))]).toEqual(['s-one', '501', true])
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.files.has(PANE_FILE)).toBe(true)
  await fx.dollar.ui.close({ id: 'questions' })
  await handlers['ui.close'](fx.dollar, { id: 'supervision', origin: { kind: 'person' } }, (x: unknown) => x)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  await handlers['command.run'](fx.dollar, supervisionRun)
  await handlers['session.end'](fx.dollar, endEvent, (x: unknown) => x)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  expect([...fx.files.keys()].some(p => p.includes('.tmp-'))).toBe(false)
})

test('the pane he opened is recorded; an orchestrator\'s pane and another session\'s record are left alone', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(JSON.parse(String(fx.files.get(PANE_FILE))).session).toBe('s-one')
  const other = JSON.stringify({ session: 's-two', pid: '777', at: '2026-10-24T10:00:00.000Z' }) + '\n'
  fx.files.set(PANE_FILE, other)
  await handlers['session.end'](fx.dollar, endEvent, (x: unknown) => x)
  expect(fx.files.get(PANE_FILE)).toBe(other)
  const orch = fakeDollar({ launchName: 'Orch: belt' })
  await mounted(registerSupervision).handlers['command.run'](orch.dollar, supervisionRun)
  expect(orch.files.has(PANE_FILE)).toBe(false)
})

const minutesAgo = (n: number) => new Date(Date.now() - n * 60000).toISOString()

// A coordinator whose round holds `asked`, each sender live, its pane open by its first turn,
// or closed by the command before it: the wake's clock is armed by the turn's end.
// An operator question as this release stores it, an object of `ask`: the entry's id, sender,
// start, what it blocks, its status, urgency and move kept; a closing proposal stays the relay's
// entry. The relay writes no operator entry, and the round's wake withdraws one left.
function askedOf(e: RoundEntry) {
  if (e.kind !== 'operator') return e
  return askedObject(e.session, e.from, e.since, {
    id: e.id, blocks: e.blocks ?? '', status: e.status,
    ...(e.urgent ? { urgent: true } : {}), ...(e.movedFrom !== undefined ? { movedFrom: e.movedFrom } : {}),
  })
}

async function wakingCoordinator(asked: RoundEntry[], over: { paneClosed?: boolean } = {}) {
  const fx = coordinatorSession()
  for (const e of asked) {
    fx.files.set(`${ROUND}/${e.id}.json`, JSON.stringify(askedOf(e)) + '\n')
    fx.files.set(`${SESSIONS}/${e.session}`, JSON.stringify(row({ role: 'orchestrator', name: e.from })) + '\n')
  }
  const { handlers } = mounted(registerSupervision)
  // The pane is open by his word, unless the test leaves it closed.
  if (!over.paneClosed) await handlers['command.run'](fx.dollar, supervisionRun)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  const tick = async () => {
    const armed = fx.later.filter(t => t.ms === 30000)
    await armed[armed.length - 1]!.fn()
  }
  return { fx, handlers, tick }
}

test('the round wake brings nothing new: the wait declared before it stands in the turn it opens', async () => {
  const { fx, tick } = await wakingCoordinator([entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })])
  const wait = { kind: 'done' as const, blocks: '' }
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare(wait)
  await tick()
  expect(fx.submitted.length).toBe(1)
  DECLARATIONS.turnStarted(fx.submitted[0])
  expect(DECLARATIONS.standing()).toEqual(wait)
  DECLARATIONS.turnStarted('a report')
  expect(DECLARATIONS.standing()).toBeNull()
})

test('a due question wakes the coordinator once: with the pane open only an urgent one, however old the others, never one answered', async () => {
  const urgent = entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })
  const old = entry('Orch: b', minutesAgo(90), { session: 'sb' })
  const young = entry('Orch: c', minutesAgo(1), { session: 'sc' })
  const answered = entry('Orch: d', minutesAgo(30), { session: 'sd', status: 'answered', urgent: true })
  const done = entry('Orch: e', minutesAgo(30), { session: 'se', kind: 'done', blocks: null })
  const { fx, handlers, tick } = await wakingCoordinator([urgent, old, young, answered, done])
  expect(fx.opened.length).toBe(1)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(fx.later.filter(t => t.ms === 30000).length).toBe(1)
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain(urgent.from)
  for (const quiet of [old, young, answered, done]) expect(fx.submitted[0]).not.toContain(quiet.from)
  expect(fx.submitted[0]).toContain('coordinator.sh round')
  await tick()
  expect(fx.submitted.length).toBe(1)
  // A plain wait asked again urgent, on the same id, is due at the next reading.
  fx.files.set(`${ROUND}/${young.id}.json`, JSON.stringify(askedOf({ ...young, urgent: true })) + '\n')
  await tick()
  expect(fx.submitted.length).toBe(2)
  expect(fx.submitted[1]).toContain(young.from)
  expect(fx.submitted[1]).not.toContain(old.from)
  // The host keeps the entries woken for: a reload of the module wakes for none of them again.
  const reloaded = mounted(registerSupervision).handlers
  await reloaded['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  await tick()
  expect(fx.submitted.length).toBe(2)
})

test('questions recorded while no pane is open, one already presented in the tab, are drawn one at a time when the pane opens', async () => {
  const { fx, handlers, tick } = await wakingCoordinator([], { paneClosed: true })
  const plant = (asked: ReturnType<typeof askedObject>) => {
    fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
    fx.files.set(`${SESSIONS}/${asked.sender.session}`, JSON.stringify(row({ role: 'orchestrator', name: asked.sender.name })) + '\n')
  }
  const presented = askedObject('sa', 'Orch: a', minutesAgo(5), { ask: 'Ship the first?' })
  plant(presented)
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('Orch: a')
  const later = askedObject('sb', 'Orch: b', minutesAgo(1), { ask: 'Ship the second?' })
  plant(later)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(fx.files.has(PANE_FILE)).toBe(true)
  const tree = drawnTree(await handlers['ui.render'](fx.dollar, askedEvent, (x: unknown) => ({ passed: x })))
  expect(elAt(tree, 0, 0).props.children).toBe('Questions for you — 2 pending')
  expect(JSON.stringify(tree)).toContain('Ship the first?')
  expect(JSON.stringify(tree)).not.toContain('Ship the second?')
  expect(JSON.parse(String(fx.files.get(`${ROUND}/${presented.id}.json`))).status).toBe('open')
  // The controls are the drawn question's: answering it draws the never-presented one.
  await pick(tree, 'A')
  const next = await handlers['ui.render'](fx.dollar, askedEvent, (x: unknown) => ({ passed: x }))
  expect(JSON.stringify(next)).toContain('Questions for you — 1 pending')
  expect(JSON.stringify(next)).toContain('Ship the second?')
})

test('a question the coordinator asked itself never wakes it; an orchestrator\'s beside it does', async () => {
  const theirs = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([theirs], { paneClosed: true })
  const own = entry('Coord: main', minutesAgo(2), { session: 's-one', blocks: 'its own ruling' })
  fx.files.set(`${ROUND}/${own.id}.json`, JSON.stringify(askedOf(own)) + '\n')
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('Orch: a')
  expect(fx.submitted[0]).not.toContain('its own ruling')
  await tick()
  expect(fx.submitted.length).toBe(1)
})

test('with the pane closed every open question is due at once; one answered in the pane before it is due wakes nothing', async () => {
  const fresh = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([fresh], { paneClosed: true })
  expect(fx.files.has(PANE_FILE)).toBe(false)
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain(fresh.from)
  // One fixed start: the entry's id carries its minute, and two readings of the clock may straddle one.
  const asked = entry('Orch: b', '2026-10-24T11:59:00.000Z', { session: 'sb' })
  const quiet = await wakingCoordinator([asked])
  const settled = asked
  quiet.fx.files.set(`${ROUND}/${settled.id}.json`, JSON.stringify(askedOf({ ...settled, since: minutesAgo(20), status: 'answered' })) + '\n')
  await quiet.tick()
  expect(quiet.fx.submitted).toEqual([])
})

test('a question whose sender has ended wakes nothing, and a session that is no coordinator arms no wake', async () => {
  const fx = coordinatorSession()
  const gone = entry('Orch: gone', minutesAgo(30), { session: 'sg', urgent: true })
  fx.files.set(`${ROUND}/${gone.id}.json`, JSON.stringify(gone) + '\n')
  const { handlers } = mounted(registerSupervision)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  await fx.later.filter(t => t.ms === 30000)[0]!.fn()
  expect(fx.submitted).toEqual([])
  const orch = fakeDollar({ launchName: 'Orch: belt' })
  orch.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: belt' })) + '\n')
  await mounted(registerSupervision).handlers['turn.complete'](orch.dollar, firstTurn, (x: unknown) => x)
  expect(orch.later.filter(t => t.ms === 30000)).toEqual([])
})

test('the pane opened by his word, on a row that carries no pid, records the pid its walk reads and its tty, never none', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  await handlers['command.run'](fx.dollar, supervisionRun)
  const record = JSON.parse(String(fx.files.get(PANE_FILE)))
  expect([record.pid, record.tty]).toEqual(['501', '/dev/ttys001'])
})

test('a wake the host refuses or that fails is not recorded, and the next reading wakes for it', async () => {
  const urgent = entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })
  const { fx, tick } = await wakingCoordinator([urgent])
  const submit = fx.dollar.prompt.submit
  fx.dollar.prompt.submit = async () => { throw new Error('the session is busy') }
  await tick()
  fx.dollar.prompt.submit = async () => ({ drop: 'refused' })
  await tick()
  expect(fx.submitted).toEqual([])
  fx.dollar.prompt.submit = submit
  await tick()
  expect(fx.submitted.length).toBe(1)
  await tick()
  expect(fx.submitted.length).toBe(1)
})

const WOKEN_FILE = `${HOME}/.claude/claude-orchestrator/round-woken.json`

test('a successor over the same state directory, its host state its own, wakes for nothing its predecessor was woken for', async () => {
  const urgent = entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })
  const { fx, tick } = await wakingCoordinator([urgent])
  await tick()
  expect(fx.submitted.length).toBe(1)
  const next = coordinatorSession()
  for (const [path, text] of fx.files) next.files.set(path, text)
  await mounted(registerSupervision).handlers['turn.complete'](next.dollar, firstTurn, (x: unknown) => x)
  await next.later.filter(t => t.ms === 30000)[0]!.fn()
  expect(next.submitted).toEqual([])
})

test('an entry another session was woken for between the reading and the wake is not woken for again', async () => {
  const urgent = entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })
  const { fx, tick } = await wakingCoordinator([urgent])
  const read = fx.dollar.fs.read
  let reads = 0
  fx.dollar.fs.read = async (p: string) => {
    // The first reading finds no entry woken for; another session records this one before the second.
    if (p === WOKEN_FILE && ++reads === 1) {
      fx.files.set(WOKEN_FILE, JSON.stringify([urgent.id]) + '\n')
      throw new Error(`ENOENT: ${p}`)
    }
    return read(p)
  }
  await tick()
  expect(reads).toBe(2)
  expect(fx.submitted).toEqual([])
})

test('a reload arms the wake with no turn after it; a second arm starts no second chain; the session\'s end stops it', async () => {
  const urgent = entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })
  const fx = coordinatorSession()
  fx.files.set(`${ROUND}/${urgent.id}.json`, JSON.stringify(askedOf(urgent)) + '\n')
  fx.files.set(`${SESSIONS}/sa`, JSON.stringify(row({ role: 'orchestrator', name: urgent.from })) + '\n')
  const { handlers } = mounted(registerSupervision)
  const start = mounted(registerWake).handlers
  const wakes = () => fx.later.filter(t => t.ms === 30000)
  const wake = (i: number) => wakes()[i]!
  expect(await start['session.start'](fx.dollar, startEvent, (x: unknown) => x)).toBe(startEvent)
  expect(wakes().length).toBe(1)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  await start['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  expect(wakes().length).toBe(1)
  await wake(0).fn()
  expect([fx.submitted.length, wakes().length]).toEqual([1, 2])
  // A reading already fired, run again, is no chain of its own: it arms nothing.
  await wake(0).fn()
  expect(wakes().length).toBe(2)
  await handlers['session.end'](fx.dollar, endEvent, (x: unknown) => x)
  expect(wake(1).cancelled).toBe(true)
  await wake(1).fn()
  expect(wakes().length).toBe(2)
  // No coordinator, no wake at the start.
  const orch = fakeDollar({ launchName: 'Orch: belt' })
  await mounted(registerWake).handlers['session.start'](orch.dollar, startEvent, (x: unknown) => x)
  expect(orch.later.filter(t => t.ms === 30000)).toEqual([])
})

// A session whose name walk cannot answer in time (a loaded machine: the operator's report of
// 2026-11-21, a successor coordinator never woken for twenty minutes): its round sender live, one
// open question, no pane open in its tab. `over` is the fake's own, so a test lets the walk answer.
function untoldSession(launchName: string, asked: RoundEntry | null) {
  const over = { launchName, hangWalk: true }
  const fx = fakeDollar(over)
  fx.env['ORCHESTRATOR_SIDE_READ_MS'] = '50'
  fx.files.set(RECORD, JSON.stringify({ name: 'Coord: main [abc]', tty: '/dev/ttys001' }))
  if (asked) {
    fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(askedOf(asked)) + '\n')
    fx.files.set(`${SESSIONS}/${asked.session}`, JSON.stringify(row({ role: 'orchestrator', name: asked.from })) + '\n')
  }
  const wakes = () => fx.later.filter(t => t.ms === 30000)
  return { fx, over, wakes }
}

test('a coordinator whose start and first turn end are told nothing in time is woken once its walk answers, once', async () => {
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, over, wakes } = untoldSession('Coord: main', asked)
  // The supervision first: its register starts the round's wake memory afresh.
  const { handlers } = mounted(registerSupervision)
  await mounted(registerWake).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  // The first measure's walk did not answer either: its row names no one (session.measure).
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: null, name: null })) + '\n')
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  expect(wakes().length).toBe(1)
  expect(fx.written.filter(l => l.includes('not told yet whether this session is the coordinator')).length).toBe(2)
  // Still untold: the reading reads no round and asks again.
  await wakes()[0]!.fn()
  expect([fx.submitted.length, wakes().length]).toEqual([0, 2])
  over.hangWalk = false
  await wakes()[1]!.fn()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('now due in this tab')
  expect(fx.submitted[0]).toContain(asked.from)
  await wakes()[2]!.fn()
  expect(fx.submitted.length).toBe(1)
  expect(fx.opened).toEqual([])
})

test('a pane the host closed at its session\'s end leaves the successor\'s questions due: it is woken for them once its walk answers', async () => {
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { handlers } = mounted(registerSupervision)
  const predecessor = coordinatorSession()
  predecessor.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(askedOf(asked)) + '\n')
  predecessor.files.set(`${SESSIONS}/sa`, JSON.stringify(row({ role: 'orchestrator', name: asked.from })) + '\n')
  await handlers['command.run'](predecessor.dollar, supervisionRun)
  expect(predecessor.files.has(PANE_FILE)).toBe(true)
  await endedByHost(predecessor, handlers)
  expect(predecessor.files.has(PANE_FILE)).toBe(false)
  // The successor: the machine's files as the predecessor left them, its own row gone with its end.
  const { fx, over, wakes } = untoldSession('Coord: main', null)
  for (const [path, text] of predecessor.files) fx.files.set(path, text)
  const fresh = mounted(registerSupervision).handlers
  await mounted(registerWake).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  await fresh['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  await fresh['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  // Its walk did not answer: the pane its role left open is not put back.
  expect(fx.opened).toEqual([])
  expect(wakes().length).toBe(1)
  await wakes()[0]!.fn()
  expect(fx.submitted).toEqual([])
  over.hangWalk = false
  await wakes()[1]!.fn()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('now due in this tab')
  expect(JSON.parse(String(fx.files.get(WOKEN_FILE)))).toEqual([asked.id])
})

test('a session told nothing at its start arms one reading, which reads no round and ends once its row names it no coordinator', async () => {
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, wakes } = untoldSession('Agent: x', asked)
  mounted(registerSupervision)
  await mounted(registerWake).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  expect(wakes().length).toBe(1)
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'worker', name: 'Agent: x' })) + '\n')
  await wakes()[0]!.fn()
  expect([wakes().length, fx.submitted.length]).toEqual([1, 0])
  expect(fx.files.has(WOKEN_FILE)).toBe(false)
})

test('a coordinator a turn end told is not asked again: its reading reads the round though its row then names no one', async () => {
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, over, wakes } = untoldSession('Coord: main', asked)
  const { handlers } = mounted(registerSupervision)
  await mounted(registerWake).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  over.hangWalk = false
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  // Asked now, this session would be untold, and its reading would read nothing.
  over.hangWalk = true
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: null, name: null })) + '\n')
  await wakes()[0]!.fn()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('now due in this tab')
})

test('a session end forgets that the session was told: a start after it, not told, is asked again and reads no round', async () => {
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, over, wakes } = untoldSession('Coord: main', asked)
  const { handlers } = mounted(registerSupervision)
  const start = mounted(registerWake).handlers['session.start']
  over.hangWalk = false
  await start(fx.dollar, startEvent, (x: unknown) => x)
  await handlers['session.end'](fx.dollar, endEvent, (x: unknown) => x)
  // The next session of this module, an agent whose start is not told in time.
  over.launchName = 'Agent: x'
  over.hangWalk = true
  await start(fx.dollar, startEvent, (x: unknown) => x)
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'worker', name: 'Agent: x' })) + '\n')
  const live = wakes().filter(t => !t.cancelled)
  expect(live.length).toBe(1)
  await live[0]!.fn()
  expect(fx.submitted).toEqual([])
})

test('a session that ends while its reading asks what it is reads no round and arms no next reading', async () => {
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, wakes } = untoldSession('Coord: main', asked)
  const { handlers } = mounted(registerSupervision)
  await mounted(registerWake).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  // Its row now names it the coordinator; the walk for its pid hangs, so the ask is still running
  // when the session ends.
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'coordinator', name: 'Coord: main' })) + '\n')
  const reading = wakes()[0]!.fn()
  await handlers['session.end'](fx.dollar, endEvent, (x: unknown) => x)
  await reading
  expect([fx.submitted.length, wakes().length]).toEqual([0, 1])
})

test('a pane record whose pid is not running, or that names none, is no pane; another session\'s live one is', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  for (const record of [{ session: 's-one', pid: '999' }, { session: 's-one' }, { session: 's-one', pid: null }]) {
    const { fx, tick } = await wakingCoordinator([young])
    fx.files.set(PANE_FILE, JSON.stringify({ ...record, at: '2026-10-24T10:00:00.000Z' }) + '\n')
    await tick()
    expect(fx.submitted.length).toBe(1)
  }
  const { fx, tick } = await wakingCoordinator([young])
  fx.files.set(PANE_FILE, JSON.stringify({ session: 's-two', pid: '777', at: '2026-10-24T10:00:00.000Z' }) + '\n')
  await tick()
  expect(fx.submitted).toEqual([])
})

// The record of a pane left open in the files while no pane is shown: his tab or the session it was
// opened in is gone, the pane with it, and `coordinator.sh round` must not read it as open.
const staleRecord = (over: object = {}) => JSON.stringify({ session: 's-one', pid: '501', tty: '/dev/ttys001', at: '2026-10-24T10:00:00.000Z', ...over }) + '\n'

test('a record that says open while the host shows no pane holds nothing back: the wake presents the question and the record goes', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([young], { paneClosed: true })
  // The pane went with no close of the module's: the host's, and its record stayed.
  fx.files.set(PANE_FILE, staleRecord())
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  expect(fx.written.some(l => l.includes('the record said open while the host shows no pane'))).toBe(true)
})

test('the record of the same host under another session id, a clear that gave it a new one, is judged and removed too', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([young], { paneClosed: true })
  fx.files.set(PANE_FILE, staleRecord({ session: 's-before-the-clear' }))
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.files.has(PANE_FILE)).toBe(false)
})

test('a record whose pane the host shows, or that another coordinator wrote, is left as it is', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const shown = await wakingCoordinator([young])
  await shown.tick()
  expect(shown.fx.submitted).toEqual([])
  expect(shown.fx.files.has(PANE_FILE)).toBe(true)
  const other = await wakingCoordinator([young], { paneClosed: true })
  other.fx.files.set(PANE_FILE, staleRecord({ session: 's-two', pid: '777', tty: null }))
  await other.tick()
  expect(other.fx.submitted).toEqual([])
  expect(other.fx.files.has(PANE_FILE)).toBe(true)
})

test('a host the machine lists as exiting or a zombie, or on another tty than the record\'s, is no pane: its tab is gone', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const listed = async (listing: string) => {
    // The pane is shown and its record is the command's: only the machine's listing judges it.
    const woken = await wakingCoordinator([young])
    const run = woken.fx.dollar.process.run
    woken.fx.dollar.process.run = async (argv: readonly string[], init?: object) =>
      argv[0] === 'ps' && argv[1] === '-A' ? { exitCode: 0, stdout: listing, stderr: '' } : run(argv, init)
    await woken.tick()
    return woken.fx.submitted.length
  }
  for (const listing of ['  501 ?Es ??\n', '  501 Z ttys001\n', '  501 Ss ttys009\n']) expect(await listed(listing)).toBe(1)
  // The same host running on the record's tty is a pane.
  expect(await listed('  501 Ss ttys001\n')).toBe(0)
})

test('a record of this session is dropped whatever pid it names, and one that cannot be removed is said', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([young], { paneClosed: true })
  fx.files.set(PANE_FILE, staleRecord({ pid: '9999' }))
  await tick()
  expect(fx.files.has(PANE_FILE)).toBe(false)
  const stuck = await wakingCoordinator([young], { paneClosed: true })
  stuck.fx.files.set(PANE_FILE, staleRecord())
  const run = stuck.fx.dollar.process.run
  stuck.fx.dollar.process.run = async (argv: readonly string[], init?: object) =>
    argv[0] === 'rm' ? { exitCode: 1, stdout: '', stderr: 'denied' } : run(argv, init)
  await stuck.tick()
  expect(stuck.fx.files.has(PANE_FILE)).toBe(true)
  expect(stuck.fx.written.some(l => l.includes('could not be removed'))).toBe(true)
  expect(stuck.fx.written.some(l => l.includes('removed') && l.includes('said open'))).toBe(false)
})

test('a record rewritten by an open while the reconciliation ran is the pane\'s and stays', async () => {
  const { fx, handlers } = await wakingCoordinator([], { paneClosed: true })
  fx.files.set(PANE_FILE, staleRecord())
  const panes = fx.dollar.ui.panes
  fx.dollar.ui.panes = async () => {
    const shown = await panes()
    fx.files.set(PANE_FILE, staleRecord({ at: '2026-11-15T09:00:00.000Z' }))
    return shown
  }
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  expect(JSON.parse(String(fx.files.get(PANE_FILE))).at).toBe('2026-11-15T09:00:00.000Z')
})

test('a turn that starts, and a start, drop the record of a pane that is gone before the round is read', async () => {
  const { fx, handlers } = await wakingCoordinator([], { paneClosed: true })
  for (const at of ['turn.start', 'session.start']) {
    fx.files.set(PANE_FILE, staleRecord())
    if (at === 'turn.start') await handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
    else await mounted(registerWake).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
    expect(fx.files.has(PANE_FILE)).toBe(false)
  }
  // A host that cannot say which panes it shows leaves the record: unknown is not closed.
  fx.files.set(PANE_FILE, staleRecord())
  fx.dollar.ui.panes = async () => { throw new Error('no answer') }
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  expect(fx.files.has(PANE_FILE)).toBe(true)
  expect(fx.written.some(l => l.includes('the record could not be checked'))).toBe(true)
})

// --- the record follows the pane the host shows ---------------------------------------------------

const KEPT_OPEN = `${HOME}/.claude/claude-orchestrator/pane-open-Coord__main`
const OWN_PANE = ['s-one', '501', '/dev/ttys001']
const recorded = (fx: Fx): unknown[] => {
  const record = JSON.parse(String(fx.files.get(PANE_FILE) ?? '{}'))
  return [record.session, record.pid, record.tty]
}
const logged = (fx: Fx, words: string): boolean => fx.written.some(l => l.includes(words))

// Two successors of one name started together: each put the pane back and wrote the one record, and
// the one that withdrew removed it at its end, as its own. The other's pane stayed on screen.
test('a pane put back at startup whose record a twin wrote over and removed at its end is recorded again before anything is due', async () => {
  const fx = coordinatorSession()
  fx.files.set(KEPT_OPEN, 'open\n')
  const asked = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(askedOf(asked)) + '\n')
  fx.files.set(`${SESSIONS}/${asked.session}`, JSON.stringify(row({ role: 'orchestrator', name: asked.from })) + '\n')
  const { handlers } = mounted(registerSupervision)
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  expect(recorded(fx)).toEqual(OWN_PANE)
  await handlers['turn.complete'](fx.dollar, firstTurn, (x: unknown) => x)
  // The twin's record over this one, then its end: no file is left.
  fx.files.delete(PANE_FILE)
  await fx.later.filter(t => t.ms === 30000)[0]!.fn()
  expect(fx.submitted).toEqual([])
  expect(recorded(fx)).toEqual(OWN_PANE)
  expect(logged(fx, 'pane: recorded open')).toBe(true)
})

test('a shown pane under another session\'s dead record, a twin killed with no end, is recorded again and holds its questions', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([young])
  fx.files.set(PANE_FILE, staleRecord({ session: 's-two', pid: '999' }))
  await tick()
  expect(fx.submitted).toEqual([])
  expect(recorded(fx)).toEqual(OWN_PANE)
})

test('open on a pane already shown writes its record again when it is missing or no live one, answers that it is open, and leaves a live one', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  await handlers['tool.call'](fx.dollar, toolCall('open'))
  for (const left of [undefined, '{ torn', staleRecord({ pid: '999' }), staleRecord({ session: 's-two', pid: '999' })]) {
    if (left === undefined) fx.files.delete(PANE_FILE)
    else fx.files.set(PANE_FILE, left)
    expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'The supervision pane is already open.' })
    expect(recorded(fx)).toEqual(OWN_PANE)
  }
  const live = staleRecord({ session: 's-two', pid: '777', tty: null })
  fx.files.set(PANE_FILE, live)
  await handlers['tool.call'](fx.dollar, toolCall('open'))
  expect(fx.files.get(PANE_FILE)).toBe(live)
  expect(fx.opened.length).toBe(1)
})

test('the wake leaves another live session\'s record over a pane this one shows', async () => {
  const young = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([young])
  const live = staleRecord({ session: 's-two', pid: '777', tty: null })
  fx.files.set(PANE_FILE, live)
  await tick()
  expect(fx.files.get(PANE_FILE)).toBe(live)
})

// The machine's listing as it fails: a call that rejects, a non-zero exit, a listing with no pid.
const FAILED_LISTINGS: readonly [string, () => Promise<{ exitCode: number; stdout: string; stderr: string }>][] = [
  ['rejects', async () => { throw new Error('timed out') }],
  ['exits 1', async () => ({ exitCode: 1, stdout: '', stderr: 'denied' })],
  ['lists no pid', async () => ({ exitCode: 0, stdout: '', stderr: '' })],
]

for (const [how, listing] of FAILED_LISTINGS) {
  test(`a listing that ${how} leaves another session's record over a shown pane, at the wake, a turn's start and the tool's open; one that needs no listing is written again`, async () => {
    const { fx, handlers, tick } = await wakingCoordinator([])
    const run = fx.dollar.process.run
    fx.dollar.process.run = async (argv: readonly string[], init?: object) =>
      argv[0] === 'ps' && argv[1] === '-A' ? listing() : run(argv, init)
    const theirs = staleRecord({ session: 's-two', pid: '777', tty: null })
    for (const read of [
      () => tick(),
      () => handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x),
      () => handlers['tool.call'](fx.dollar, toolCall('open')),
    ]) {
      fx.files.set(PANE_FILE, theirs)
      await read()
      expect(fx.files.get(PANE_FILE)).toBe(theirs)
    }
    // No record, a torn one, one naming no pid: nothing to ask the listing.
    for (const left of [undefined, '{ torn', staleRecord({ session: 's-two', pid: null })]) {
      for (const read of [() => tick(), () => handlers['tool.call'](fx.dollar, toolCall('open'))]) {
        if (left === undefined) fx.files.delete(PANE_FILE)
        else fx.files.set(PANE_FILE, left)
        await read()
        expect(recorded(fx)).toEqual(OWN_PANE)
      }
    }
  })
}

test('a pane the host still shows when the module starts over is taken back: drawn, its clock running, recorded, not opened twice', async () => {
  const fx = coordinatorSession()
  fx.files.set(KEPT_OPEN, 'open\n')
  await fx.dollar.ui.open({ id: 'supervision', title: 'Supervision · Sessions' })
  const { handlers } = mounted(registerSupervision)
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  expect(recorded(fx)).toEqual(OWN_PANE)
  expect(fx.opened.length).toBe(1)
  expect(fx.timers.map(t => t.ms)).toEqual([2000])
  const drawn = JSON.stringify(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  expect(drawn).toContain('Sessions')
  expect(drawn).not.toContain('this pane is fed no more')
})

test('a reload\'s start takes a shown pane back, drawn with no turn after it; a closed one is not opened', async () => {
  const fx = coordinatorSession()
  fx.files.set(KEPT_OPEN, 'open\n')
  await fx.dollar.ui.open({ id: 'supervision', title: 'Supervision · Sessions' })
  const { handlers } = mounted(registerSupervision)
  await mounted(registerPaneTool).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  const drawn = JSON.stringify(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  expect(drawn).toContain('Sessions')
  expect(drawn).not.toContain('this pane is fed no more')
  expect(fx.opened.length).toBe(1)
  const closed = coordinatorSession()
  closed.files.set(KEPT_OPEN, 'open\n')
  mounted(registerSupervision)
  await mounted(registerPaneTool).handlers['session.start'](closed.dollar, startEvent, (x: unknown) => x)
  expect(closed.opened).toEqual([])
  expect(closed.timers).toEqual([])
})

// --- the picker's tab drawn, and the tabs of the release before -----------------------------------

// A host that keeps each tab's title and, once `narrow`, draws none of the tabs opened from then on.
function titledHost(fx: Fx) {
  const host = { narrow: false, titles: new Map<string, string>(), undrawn: new Set<string>() }
  const { open, close } = fx.dollar.ui
  fx.dollar.ui.open = async pane => {
    if (host.narrow && !fx.tabs.has(pane.id)) host.undrawn.add(pane.id)
    if (pane.title !== undefined) host.titles.set(pane.id, pane.title)
    await open(pane)
    return host.undrawn.has(pane.id) ? { isPlaced: false, reason: 'unasked below 144 columns' } : { isPlaced: true }
  }
  fx.dollar.ui.close = async pane => {
    host.undrawn.delete(pane.id)
    host.titles.delete(pane.id)
    await close(pane)
  }
  fx.dollar.ui.panes = async () => [...fx.tabs].map(id => ({ id, title: host.titles.get(id) ?? '', isPlaced: !host.undrawn.has(id) }))
  return host
}
const passed = (x: unknown) => x

test('a coordinator\'s record holds only while the tab with the picker is drawn: at its open, when taken back and at a turn\'s start', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  const host = titledHost(fx)
  host.narrow = true
  await handlers['tool.call'](fx.dollar, toolCall('open'))
  expect(fx.files.has(PANE_FILE)).toBe(false)
  fx.files.set(PANE_FILE, staleRecord())
  await handlers['tool.call'](fx.dollar, toolCall('open'))
  expect(fx.files.has(PANE_FILE)).toBe(false)
  // The first turn's start takes the pane back; the next only reconciles the record.
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, passed)
  fx.files.set(PANE_FILE, staleRecord())
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, passed)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  // Wider, the host draws it: the record is written again.
  host.undrawn.clear()
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, passed)
  expect(recorded(fx)).toEqual(OWN_PANE)
})

test('the tool\'s open on a pane kept undrawn opens it again and says what the host did, never « already open »', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  const host = titledHost(fx)
  host.narrow = true
  expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'Supervision pane opened, not drawn yet: unasked below 144 columns.' })
  // The pane is kept and on no screen: the same word says the same, not that it is open.
  expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'Supervision pane opened, not drawn yet: unasked below 144 columns.' })
  // Wider, the host draws the pane it is asked for again.
  host.narrow = false
  expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'Supervision pane opened.' })
  expect(await handlers['tool.call'](fx.dollar, toolCall('open'))).toEqual({ result: 'The supervision pane is already open.' })
})

test('the command says a pane the host did not draw is not drawn, with the host\'s reason', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  const host = titledHost(fx)
  host.narrow = true
  expect(await handlers['command.run'](fx.dollar, supervisionRun)).toEqual({ text: 'Supervision pane opened, not drawn yet: unasked below 144 columns.' })
})

test('a start makes one pane of the tabs a release before left, on the one he was reading, with none opened, his question\'s picker and record held', async () => {
  for (const [launchName, before, read, kept, title] of [
    ['Coord: main', ['supervision', 'questions', 'op-questions', 'for-you', 'requests'], 'questions', 'supervision', 'Questions'],
    ['Coord: main', ['op-questions', 'supervision', 'for-you'], 'for-you', 'supervision', 'Décisions'],
    // His ✕ had closed « Sessions » alone.
    ['Coord: main', ['questions', 'op-questions'], 'questions', 'questions', 'Questions'],
    ['Audit: belt', ['op-questions', 'for-you'], 'op-questions', 'op-questions', 'Réponses'],
  ] as const) {
    const fx = launchName === 'Coord: main' ? coordinatorSession() : fakeDollar({ launchName })
    fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low', context_percent: 30 })) + '\n')
    const waiting = askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')
    fx.files.set(`${ROUND}/${waiting.id}.json`, JSON.stringify(waiting) + '\n')
    const host = titledHost(fx)
    for (const id of before) await fx.dollar.ui.open({ id, title: `╭ ${id} ╮` })
    const panes = fx.dollar.ui.panes
    fx.dollar.ui.panes = async () => (await panes()).map(pane => ({ ...pane, isShown: pane.id === read }))
    host.narrow = true
    const { handlers } = mounted(registerSupervision)
    await mounted(registerPaneTool).handlers['session.start'](fx.dollar, startEvent, passed)
    expect([...fx.tabs].map(id => [id, host.titles.get(id)])).toEqual([[kept, `Supervision · ${title}`]])
    expect(host.undrawn.size).toBe(0)
    if (launchName !== 'Coord: main') continue
    expect(recorded(fx)).toEqual(OWN_PANE)
    expect(JSON.stringify(await handlers['ui.render'](fx.dollar, { ...renderEvent, requestId: kept, props: { title: 'Supervision · Questions' } }, passed))).toContain(`choices:${waiting.id}`)
    // An old tab closed beside the pane kept is no close of it.
    await handlers['ui.close'](fx.dollar, { id: 'requests', origin: { kind: 'plugin' } }, passed)
    expect(recorded(fx)).toEqual(OWN_PANE)
  }
})

test('his ✕ leaves no pane to answer in: the record goes, a turn\'s start writes none, and the due question comes once', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  const waiting = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  fx.files.set(`${ROUND}/${waiting.id}.json`, JSON.stringify(askedOf(waiting)) + '\n')
  fx.files.set(`${SESSIONS}/${waiting.session}`, JSON.stringify(row({ role: 'orchestrator', name: waiting.from })) + '\n')
  const tick = async () => { await fx.later.filter(t => t.ms === 30000).at(-1)!.fn() }
  await handlers['command.run'](fx.dollar, supervisionRun)
  await handlers['turn.complete'](fx.dollar, firstTurn, passed)
  // Whichever tab is shown, the pane drawn holds the record and nothing is pushed.
  await fx.dollar.ui.open({ id: 'supervision', title: 'Supervision · Sessions' })
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, passed)
  await tick()
  expect(recorded(fx)).toEqual(OWN_PANE)
  expect(fx.submitted).toEqual([])
  await fx.dollar.ui.close({ id: 'supervision' })
  await handlers['ui.close'](fx.dollar, { id: 'supervision', origin: { kind: 'person' } }, passed)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, passed)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  await handlers['turn.complete'](fx.dollar, firstTurn, passed)
  await tick()
  await tick()
  expect(fx.submitted.length).toBe(1)
})

test('a kept pane waiting undrawn on a narrow terminal is shown by /supervision, and closed by the next one', async () => {
  const fx = coordinatorSession()
  fx.files.set(KEPT_OPEN, 'open\n')
  const host = titledHost(fx)
  host.narrow = true
  const { handlers } = mounted(registerSupervision)
  await mounted(registerStartState).handlers['session.start'](fx.dollar, startEvent, passed)
  expect(host.undrawn.size).toBe(1)
  // His command: the host draws what it opens, at any width.
  host.narrow = false
  expect(JSON.stringify(await handlers['command.run'](fx.dollar, supervisionRun))).toContain('Supervision pane opened')
  expect([...fx.tabs]).toEqual(['supervision'])
  expect(host.undrawn.size).toBe(0)
  expect(recorded(fx)).toEqual(OWN_PANE)
  expect(await handlers['command.run'](fx.dollar, supervisionRun)).toEqual({ text: 'Supervision pane closed.' })
  expect([...fx.tabs]).toEqual([])
})

// A `--resume` with no prompt takes no turn: the pane its role left open is put back at the start.
test('a start with the role\'s pane kept open and none shown opens it, once, with no turn; a role that closed it gets none', async () => {
  const fx = coordinatorSession()
  fx.files.set(KEPT_OPEN, 'open\n')
  mounted(registerSupervision)
  await mounted(registerStartState).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  expect(fx.opened.length).toBe(1)
  expect(recorded(fx)).toEqual(OWN_PANE)
  expect(fx.timers.map(t => t.ms)).toEqual([2000])
  const left = coordinatorSession()
  mounted(registerSupervision)
  await mounted(registerStartState).handlers['session.start'](left.dollar, startEvent, (x: unknown) => x)
  expect(left.opened).toEqual([])
})

// Row 724: the coordinator's own row is written at a turn's start, so one resumed with no prompt listed no session.
test('a start with no row of its own writes it, before the pane is put back: the Sessions list holds the session, not « no live session »', async () => {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(RECORD, JSON.stringify({ name: 'Coord: main [abc]', tty: '/dev/ttys001' }))
  fx.files.set(KEPT_OPEN, 'open\n')
  const { handlers } = mounted(registerSupervision)
  expect(fx.files.has(`${SESSIONS}/s-one`)).toBe(false)
  await mounted(registerStartState).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  expect(parseSessionRow(String(fx.files.get(`${SESSIONS}/s-one`)))?.role).toBe('coordinator')
  expect(fx.opened.length).toBe(1)
  const drawn = JSON.stringify(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  expect(drawn).toContain('Coord: main')
  expect(drawn).not.toContain('no live session')
})

test('a start leaves its own process\'s row as it is, a reload in the middle of a turn keeping its figures; a row of another process, the predecessor\'s, is written again', async () => {
  const mine = coordinatorSession()
  mine.files.set(`${SESSIONS}/s-one`, JSON.stringify({ ...row({ role: 'coordinator', name: 'Coord: main', context_percent: 41 }), pid: '501', tty: '/dev/ttys001' }) + '\n')
  const before = String(mine.files.get(`${SESSIONS}/s-one`))
  mounted(registerSupervision)
  await mounted(registerStartState).handlers['session.start'](mine.dollar, startEvent, (x: unknown) => x)
  expect(String(mine.files.get(`${SESSIONS}/s-one`))).toBe(before)
  const resumed = coordinatorSession()
  resumed.files.set(`${SESSIONS}/s-one`, JSON.stringify({ ...row({ role: 'coordinator', name: 'Coord: main', context_percent: 41 }), pid: '9999', tty: '/dev/ttys001' }) + '\n')
  mounted(registerSupervision)
  await mounted(registerStartState).handlers['session.start'](resumed.dollar, startEvent, (x: unknown) => x)
  expect(parseSessionRow(String(resumed.files.get(`${SESSIONS}/s-one`)))?.pid).toBe('501')
})

test('the record\'s removal is said, and nothing writes it again for a pane closed or for an orchestrator\'s', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = coordinatorSession()
  await handlers['command.run'](fx.dollar, supervisionRun)
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect(logged(fx, 'pane: the record removed')).toBe(true)
  await handlers['turn.start'](fx.dollar, { turnId: 't' }, (x: unknown) => x)
  expect(fx.files.has(PANE_FILE)).toBe(false)
  const orch = fakeDollar({ launchName: 'Orch: belt' })
  const theirs = mounted(registerSupervision).handlers
  await theirs['command.run'](orch.dollar, supervisionRun)
  await theirs['turn.start'](orch.dollar, { turnId: 't' }, (x: unknown) => x)
  await theirs['tool.call'](orch.dollar, toolCall('open'))
  expect(orch.files.has(PANE_FILE)).toBe(false)
})

// --- one readable block -----------------------------------------------------------------------

test('the questions are drawn in their tab, the title counting them once, absent from Sessions', async () => {
  const asked = ['merge order', 'tag order', 'release order'].map((subject, i) => askedObject('low', 'Orch: low', `2026-10-18T10:0${i + 3}:00.000Z`, { subject }))
  const { render, fx, handlers } = await askedPane(asked)
  const tree = await render()
  const section = elAt(tree, 0)
  const sessions = drawnTree(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  expect(elAt(section, 0).props.children).toBe('Questions for you — 3 pending')
  expect(elAt(sessions, 0).props.children).toBe('Sessions')
  expect(JSON.stringify(sessions)).not.toContain('pending')
  expect(JSON.stringify(tree).split('pending').length - 1).toBe(1)
})

test('answers not delivered are one line at the section\'s foot, below the next question, never above it', async () => {
  const asked = ['merge order', 'tag order', 'release order'].map((subject, i) => askedObject('low', 'Orch: low', `2026-10-18T10:0${i + 3}:00.000Z`, { subject }))
  const { render } = await askedPane(asked, { refuse: 'nobody by that name' })
  await pick(await render(), 'A')
  await pick(await render(), 'B')
  const kids = kidsOf(elAt(await render(), 0))
  const notices = kids.filter(k => k.type === 'Text' && String(k.props.children).startsWith('not delivered:'))
  expect(notices.length).toBe(1)
  expect(saidBy(notices[0]).split(' · ').length).toBe(2)
  expect(kids.at(-1)).toBe(notices[0])
  expect(texts(kids[1])[0]).toBe('Orch: low · orchestrator · box-1')
})

test('once the pane holds the keys the key line no longer says how to give them, and it is dim', async () => {
  const { render } = await askedPane([askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')])
  const keys = kidsOf(await render({ isFocused: true })).at(-1)!
  expect(keys.props.children).toBe('arrows: move · Enter: choose · Esc: back to the prompt')
  expect(keys.props.dimColor).toBe(true)
})

test('the track has one cell per window row, its thumb the window\'s share and place; none when the tree fits', () => {
  expect(scrollTrack(0, 10, 10)).toBeNull()
  expect(scrollTrack(0, 10, 8)).toBeNull()
  const top = scrollTrack(0, 10, 40)!
  expect(top.length).toBe(10)
  expect(top.map(Number).join('')).toBe('1110000000')
  expect(scrollTrack(30, 10, 40)!.map(Number).join('')).toBe('0000000111')
  expect(scrollTrack(15, 10, 40)!.map(Number).join('')).toBe('0000111000')
  expect(scrollTrack(0, 4, 400)!.filter(Boolean).length).toBe(1)
})

test('a line is cut into rows at its spaces, a word longer than a row cut where the row ends', () => {
  expect(wrapWords('arrows: move · Enter: choose', 14)).toEqual(['arrows: move ·', 'Enter: choose'])
  expect(wrapWords('short', 20)).toEqual(['short'])
  expect(wrapWords('abcdefghij kl', 4)).toEqual(['abcd', 'efgh', 'ij', 'kl'])
})

test('over a tree taller than its window, the track is drawn beside the content and the key line above the window, which is the rows it leaves', async () => {
  const { render } = await askedPane([askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z', { context: 'Two pull requests touch one file. '.repeat(20).trim() })])
  const tree = await render({ scroll: { offset: 0, bodyRows: 12 }, bodyColumns: 50 })
  const [keys, windowed] = kidsOf(tree)
  const rows = wrapWords('ctrl+x tab or a click: give the pane the keys · arrows: move · Enter: choose · Esc: back to the prompt', 48).length
  expect(kidsOf(keys!).length).toBe(rows)
  expect(kidsOf(keys!).every(t => t.props.dimColor === true)).toBe(true)
  expect(kidsOf(keys!).map(t => saidBy(t)).join(' ')).toContain('Enter: choose')
  // The key line is above the window: not drawn a second time in the flow.
  expect(texts(tree).filter(t => t.includes('Enter: choose')).length).toBe(1)
  expect(windowed!.props['height']).toBe(12 - rows)
  const track = findAll(tree, k => k.props?.position === 'absolute' && k.props.right === 0)[0]!
  expect(kidsOf(track).length).toBe(12 - rows)
  // The window shows the picker, which ends the question: the thumb is at the bottom.
  expect(elAt(track, 0).props.children).toBe('│')
  expect(elAt(track, 12 - rows - 1).props.children).toBe('█')
})

test('the pane opens asking the keys, so its picker answers at once over an empty prompt', async () => {
  const { handlers } = mounted(registerSupervision)
  const fx = fakeDollar({ launchName: 'Coord: main' })
  await handlers['command.run'](fx.dollar, supervisionRun)
  expect((fx.opened[0] as { focus?: boolean }).focus).toBe(true)
})

test('the rows the module counts are the rows the tree draws: a track exactly when they pass the window', async () => {
  // At 200 columns nothing wraps: the window that holds every drawn row needs no track, one row less does.
  const { render } = await askedPane([askedObject('low', 'Orch: low', '2026-10-18T10:03:00.000Z')])
  const rows = drawScreen(await render({ bodyColumns: 200 }), 198).length
  const track = async (bodyRows: number) => findAll(await render({ scroll: { offset: 0, bodyRows }, bodyColumns: 200 }), k => k.props?.position === 'absolute' && k.props.right === 0).length
  expect(await track(rows)).toBe(0)
  expect(await track(rows - 1)).toBe(1)
})

// --- one question at a time -----------------------------------------------------------------

// --- the references to a pull request --------------------------------------------------------

const links = (tree: El) => findAll(tree, n => n.type === 'Link').map(n => [n.props.children, n.props.href])

test('each pull request a blocks text names is a link of its own, a glued pair two links', async () => {
  const tree = await paneTree({
    w: orch('Orch: w', { waiting: 'operator', waiting_since: SINCE, blocks: GLUED_BLOCKS }),
    i: orch('Orch: i', { repo: 'acme/infra' }),
    g: orch('Orch: g', { repo: 'acme/geo-git-flow' }),
  })
  expect(links(tree)).toEqual([
    ['infra#195', 'https://github.com/acme/infra/pull/195'],
    ['infra#196', 'https://github.com/acme/infra/pull/196'],
    ['geo-git-flow#21', 'https://github.com/acme/geo-git-flow/pull/21'],
    ['geo-git-flow#22', 'https://github.com/acme/geo-git-flow/pull/22'],
  ])
  // The text reads as it was written, the slash between the two links plain.
  const blocks = findAll(tree, n => n.type === 'Box' && n.props.flexDirection === 'row' && n.props.paddingLeft === 2).at(-1)!
  expect(textOf(elAt(blocks, 1))).toBe(GLUED_BLOCKS)
})

test('a reference whose owner the module does not know stays plain text', async () => {
  const tree = await paneTree({ w: orch('Orch: w', { waiting: 'operator', waiting_since: SINCE, blocks: GLUED_BLOCKS }), i: orch('Orch: i', { repo: 'acme/infra' }) })
  expect(links(tree).map(([words]) => words)).toEqual(['infra#195', 'infra#196'])
  expect(texts(tree).some(t => t.includes('geo-git-flow#21/geo-git-flow#22'))).toBe(true)
  expect(links(await paneTree({ w: orch('Orch: w', { waiting: 'operator', waiting_since: SINCE, blocks: GLUED_BLOCKS }) }))).toEqual([])
})

// The host tells nothing of a surface's hyperlinks: where one is not drawn, it writes the URL after
// the link's text. The module counts that case, the longer one, so its track is never short.
function withUrls(node: El): El
function withUrls(node: unknown): unknown
function withUrls(node: unknown): unknown {
  if (!isEl(node)) return node
  if (node.type === 'Link') return { type: 'Text', props: { children: `${textOf(node)} ${String(node.props.href)}` } }
  const kids = node.props.children
  return { ...node, props: { ...node.props, ...(kids === undefined ? {} : { children: Array.isArray(kids) ? kids.map(kid => withUrls(kid)) : withUrls(kids) }) } }
}

test('at 60 columns the rows counted for a text of links are the rows drawn where the URL is written after each', async () => {
  const { fx, handlers } = await askingPane([])
  const render = async (props: object) => drawnTree(await handlers['ui.render'](fx.dollar, { ...renderEvent, props: underTabs(props) }, (x: unknown) => ({ passed: x })))
  for (const [key, value] of Object.entries({
    w: orch('Orch: w', { waiting: 'operator', waiting_since: SINCE, blocks: GLUED_BLOCKS }),
    i: orch('Orch: i', { repo: 'acme/infra' }),
    g: orch('Orch: g', { repo: 'acme/geo-git-flow' }),
  })) fx.files.set(`${SESSIONS}/${key}`, JSON.stringify(value) + '\n')
  const rows = drawScreen(withUrls(await render({ bodyColumns: 60 })), 58).length
  expect(rows).toBeGreaterThan(drawScreen(await render({ bodyColumns: 60 }), 58).length)
  const track = async (bodyRows: number) => kidsOf(await render({ scroll: { offset: 0, bodyRows }, bodyColumns: 60 }))
    .filter(k => k.props?.position === 'absolute' && k.props.right === 0).length
  expect(await track(rows)).toBe(0)
  expect(await track(rows - 1)).toBe(1)
})

// --- a remote orchestrator's question, drawn and answered from the pane -----------------------

const REMOTE_DIR = `${HOME}/.claude/claude-orchestrator/store/remote-rows`
const FAR = 'uds:/tmp/cc-socks/far.sock'
// The remote row of `name` measured on `machine`, as the coordinator's module stores it.
function remoteRow(fx: Fx, name: string, machine: string, updatedAt = new Date().toISOString()) {
  fx.files.set(`${REMOTE_DIR}/${name.replace(/[^A-Za-z0-9._-]/g, '_')}`, JSON.stringify({
    name, role: 'orchestrator', context_tokens: 1, context_percent: 30, window: 100, waiting: 'operator', blocks: 'phase 3',
    waiting_since: '2026-10-30T10:03:00.000Z', updated_at: updatedAt, machine, repo: null, prs: [],
  }) + '\n')
}

test('a replica of a question asked with ask on another machine is drawn with no row of its asker, hidden by a row of its asker measured on another machine', async () => {
  const replica = askedObject('s-far', 'Orch: belt', '2026-10-30T10:04:00.000Z', { origin: { machine: 'far', address: FAR } })
  const { fx, render } = await askedPane([replica])
  const drawnNow = async () => texts(await render())
  // No remote row (a coordinator registered on its machine stops its rows travelling): drawn all the same, as the status bar counts it.
  expect(await drawnNow()).toContain('Questions for you — 1 pending')
  // A row of its asker's name measured on another machine: not drawn.
  remoteRow(fx, 'Orch: belt', 'near')
  expect((await drawnNow()).some(t => t === 'Orch: belt · orchestrator · box-1' || t.startsWith('Questions for you —'))).toBe(false)
  remoteRow(fx, 'Orch: belt', 'far')
  const drawn = await drawnNow()
  expect(drawn).toContain('Questions for you — 1 pending')
  expect(drawn).toContain('Orch: belt · orchestrator · box-1')
  // Answered here, on its way to its owner: said being delivered, then no line once the owner says it settled it first: that is no failure.
  const answered = { ...replica, status: 'answered', answer: { text: 'A : acme/app#1 first', by: 'pane', at: '2026-10-30T10:05:00.000Z', settler: 'Coord: main' } }
  fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify({ ...answered, delivery: { state: 'sent', at: '2026-10-30T10:05:00.000Z', attempts: 1 } }) + '\n')
  expect(await drawnNow()).toContain('being delivered: the answer to Orch: belt on far (blocks: acme/app#1) — sent 1 of 3, not acknowledged yet')
  fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify({ ...answered, delivery: { state: 'failed', at: '2026-10-30T10:05:00.000Z', attempts: 1, reason: 'already answered in its own tab' } }) + '\n')
  expect((await drawnNow()).some(t => t.startsWith('not delivered:'))).toBe(false)
  // Withdrawn by its sender afterwards: nobody waits for that answer any more, so no notice stays drawn.
  fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify({ ...replica, status: 'withdrawn', answer: { text: 'merged it myself', by: 'sender', at: '2026-10-30T10:06:00.000Z', settler: 'Orch: belt' }, delivery: { state: 'failed', at: '2026-10-30T10:05:00.000Z', attempts: 1, reason: 'already answered in its own tab' } }) + '\n')
  expect((await drawnNow()).some(t => t.startsWith('not delivered:'))).toBe(false)
  // Withdrawn here by the coordinator, its withdrawal never acknowledged: its asker still waits, so it stays drawn.
  fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify({ ...replica, status: 'withdrawn', answer: { text: 'moot', by: 'coordinator', at: '2026-10-30T10:06:00.000Z', settler: 'Coord: main' }, delivery: { state: 'failed', at: '2026-10-30T10:06:00.000Z', attempts: 3, reason: 'no acknowledgment after 3 sends' } }) + '\n')
  expect(await drawnNow()).toContain('not delivered: no acknowledgment after 3 sends — the answer to Orch: belt on far (blocks: acme/app#1)')
})

// A replica whose answer given here failed after its sends, its asker's row measured on its machine.
const failedReplica = () => askedObject('s-far', 'Orch: belt', '2026-10-30T10:04:00.000Z', {
  origin: { machine: 'far', address: FAR }, status: 'answered',
  answer: { text: 'A : acme/app#1 first', by: 'pane', at: '2026-10-30T10:05:00.000Z', settler: 'Coord: main' },
  delivery: { state: 'failed', at: '2026-10-30T10:06:00.000Z', attempts: 3, reason: 'no acknowledgment after 3 sends' },
})
const LISTED_ANEW = ['This session is Coord: main [abc] — the name other sessions use to message it', '', 'Peer sessions (1):',
  '  Orch: belt [ref-live]  ·  Remote Control  ·  idle'].join('\n')
const NOT_DELIVERED = 'not delivered: no acknowledgment after 3 sends — the answer to Orch: belt on far (blocks: acme/app#1)'

test('an answer the owner closes with after pushing its question open once more is no longer drawn not delivered', async () => {
  const owned = askedObject('s-far', 'Orch: belt', '2026-10-30T10:04:00.000Z', { sender: { session: 's-far', name: 'Orch: belt', role: 'orchestrator', machine: 'far' } })
  const answer = { text: 'A : acme/app#1 first', by: 'pane', at: '2026-10-30T10:05:00.000Z', settler: 'Coord: main' }
  const delivery = { state: 'failed', at: '2026-10-30T10:06:00.000Z', attempts: 3, reason: 'no acknowledgment after 3 sends' }
  const { fx, render } = await askedPane([{ ...owned, status: 'answered', answer, delivery, origin: { machine: 'far', address: 'ssh:far' } }])
  remoteRow(fx, 'Orch: belt', 'far')
  const drawnNow = async () => texts(await render())
  expect(await drawnNow()).toContain(NOT_DELIVERED)
  await receiveAsked(fx.dollar, 'ssh:far', { ...owned, seq: 2 })
  expect(await drawnNow()).toContain('Questions for you — 1 pending')
  await receiveAsked(fx.dollar, 'ssh:far', { ...owned, status: 'answered', answer, seq: 3 })
  expect((await drawnNow()).some(t => t.startsWith('not delivered:'))).toBe(false)
})

test('an « already answered » line is never drawn, whatever the stored entry holds: the owner\'s close was delivered', async () => {
  const delivery = { state: 'failed', at: '2026-10-30T10:06:00.000Z', attempts: 3, reason: 'already answered in its own tab', tried: ['ssh:far'] }
  const stored = (by: string) => ({ ...failedReplica(), answer: { text: 'A : acme/app#1 first', by, at: '2026-10-30T10:05:00.000Z', settler: 'Coord: main' }, delivery })
  const { fx, render } = await askedPane([stored('coordinator')])
  remoteRow(fx, 'Orch: belt', 'far')
  const drawnNow = async () => texts(await render())
  expect((await drawnNow()).some(t => t.startsWith('not delivered:'))).toBe(false)
  // Closed in its asker's own tab, the stored entry holding neither `tried` nor `dropped`: no line either.
  const { tried: _tried, ...bare } = delivery
  fx.files.set(`${ROUND}/${failedReplica().id}.json`, `${JSON.stringify({ ...stored('tab'), delivery: bare })}\n`)
  expect((await drawnNow()).some(t => t.startsWith('not delivered:'))).toBe(false)
  // A real failure on the same entry is still drawn.
  fx.files.set(`${ROUND}/${failedReplica().id}.json`, `${JSON.stringify({ ...stored('tab'), delivery: { ...bare, reason: 'no acknowledgment after 3 sends' } })}\n`)
  expect(await drawnNow()).toContain(NOT_DELIVERED)
})

test('an « already answered » line that keeps the pane\'s words, the owner\'s tab having answered, is not drawn; one failing for another reason still is', async () => {
  const lost = { ...failedReplica(), answer: { text: 'B : acme/app#2 first', by: 'tab', at: '2026-10-30T10:06:00.000Z', settler: 'Orch: belt' },
    delivery: { state: 'failed', at: '2026-10-30T10:06:00.000Z', attempts: 1, reason: 'already answered in its own tab', dropped: { text: 'A : acme/app#1 first', at: '2026-10-30T10:05:00.000Z' } } }
  const { fx, render } = await askedPane([lost])
  remoteRow(fx, 'Orch: belt', 'far')
  const drawnNow = async () => texts(await render())
  expect((await drawnNow()).some(t => t.startsWith('not delivered:'))).toBe(false)
  // A real failure, the pane's words kept all the same: drawn.
  fx.files.set(`${ROUND}/${lost.id}.json`, `${JSON.stringify({ ...failedReplica(), delivery: { state: 'failed', at: '2026-10-30T10:06:00.000Z', attempts: 3, reason: 'no acknowledgment after 3 sends', dropped: lost.delivery.dropped } })}\n`)
  expect(await drawnNow()).toContain(NOT_DELIVERED)
})

test('the lines not delivered are cleared from the pane: recorded on each entry, logged, drawn and sent no more', async () => {
  const replicas = [failedReplica(), { ...failedReplica(), id: 'q-s-far-second', blocks: 'acme/app#2' }]
  const { fx, sent, render } = await askedPane(replicas)
  remoteRow(fx, 'Orch: belt', 'far')
  const tree = await render()
  // The line stays the section's foot, its action over it.
  const kids = kidsOf(elAt(tree, 0))
  expect(saidBy(kids.at(-1))).toBe(`${NOT_DELIVERED} · no acknowledgment after 3 sends — the answer to Orch: belt on far (blocks: acme/app#2)`)
  expect(button(kids.at(-2), 'clear-failed')).toBe(button(tree, 'clear-failed'))
  expect(button(tree, 'clear-failed').props['hotkey']).toBe('x')
  await button(tree, 'clear-failed').props.onPress!()
  for (const replica of replicas) {
    const stored = JSON.parse(String(fx.files.get(`${ROUND}/${replica.id}.json`)))
    expect(stored.delivery).toMatchObject({ state: 'failed', reason: 'no acknowledgment after 3 sends' })
    expect(typeof stored.delivery.cleared).toBe('string')
    expect(fx.written.filter(l => l.endsWith(`the answer to ${replica.id} not delivered: its line cleared in the pane`)).length).toBe(1)
  }
  const cleared = await render()
  expect(texts(cleared).some(t => t.startsWith('not delivered:'))).toBe(false)
  expect(findAll(cleared, n => n.type === 'Button' && n.props.key === 'clear-failed')).toEqual([])
  fx.dollar.tool.call = async () => ({ text: LISTED_ANEW })
  await resendReplies(fx.dollar)
  expect(sent).toEqual([])
})

test('the action clearing the lines not delivered counts its row', async () => {
  const { fx, render } = await askedPane([failedReplica()])
  remoteRow(fx, 'Orch: belt', 'far')
  expect(await countedRows(render)).toBe(drawScreen(await render({ bodyColumns: 200 }), 198).length)
})

// --- a remote orchestrator's open questions, reconciled with its latest row --------------------


// --- a closing proposal settled by the coordinator ------------------------------------------

// The sends of a coordinator's module, delivered or refused with `refuse`.
function sends(fx: Fx, refuse?: string) {
  const sent: { to: unknown; text: string }[] = []
  fx.dollar.session.send = async (args: { to: unknown; text: string }) => {
    sent.push(args)
    return refuse ? { isDelivered: false, reason: refuse } : { isDelivered: true }
  }
  return sent
}

const storedIn = (fx: Fx, id: string) => JSON.parse(String(fx.files.get(`${ROUND}/${id}.json`))) as RoundEntry

// The operator's ruling 6.3 of 2026-10-31: each ruling relayed at once by the module, nothing
// shown between questions — the coordinator's settle sends the answer in the same call, not at the
// round's next reading up to 30 seconds later.
const settleHere = (id: string, answer = 'A, ship it') => ({ id, outcome: 'answered-here' as const, text: answer, author: null, work: null })

test('a settle refused, or one from a session that is no coordinator, sends nothing and closes nothing', async () => {
  const open = entry('Orch: a', minutesAgo(1), { session: 'sa', kind: 'done', blocks: null })
  const { fx } = await wakingCoordinator([open])
  const sent = sends(fx)
  expect((await settle(fx.dollar, { ...settleHere(open.id), outcome: 'answered-by-message', author: 'Orch: z' })).isError).toBe(true)
  expect((await settle(fx.dollar, settleHere('absent'))).isError).toBe(true)
  const orch = fakeDollar({ launchName: 'Orch: belt' })
  orch.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: belt' })) + '\n')
  orch.files.set(`${ROUND}/${open.id}.json`, JSON.stringify(open) + '\n')
  const elsewhere: unknown[] = []
  orch.dollar.session.send = async (args: unknown) => { elsewhere.push(args); return { isDelivered: true } }
  expect((await settle(orch.dollar, settleHere(open.id))).isError).toBe(true)
  expect([sent.length, elsewhere.length, storedIn(fx, open.id).status, storedIn(orch, open.id).status]).toEqual([0, 0, 'open', 'open'])
})

test('an orchestrator\'s pane in tmux lists the agents its own pane spawned, not a sibling pane\'s sharing the server\'s ITERM_SESSION_ID', async () => {
  const owned = JSON.stringify({ tab_id: 'tmux:/private/tmp/tmux-501/orch:@1', tty: '/dev/ttys009', owner: 'tmux:/private/tmp/tmux-501/orch:%3' }) + '\n'
  const paneText = async (pane: string) => {
    const fx = fakeDollar({ launchName: 'Orch: phase-3' })
    Object.assign(fx.env, { ITERM_SESSION_ID: 'w0t1p0:OWNER-1', TMUX: '/private/tmp/tmux-501/orch,4242,0', TMUX_PANE: pane })
    fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys001.jsonl`, owned)
    fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ sessionId: 's-agent', name: 'Agent: belt-p3', status: 'busy' }))
    fx.files.set(`${SESSIONS}/s-agent`, JSON.stringify(row({ role: 'worker', name: 'Agent: belt-p3', context_percent: 40 })) + '\n')
    const { handlers } = mounted(registerSupervision)
    await handlers['command.run'](fx.dollar, supervisionRun)
    return JSON.stringify(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  }
  expect(await paneText('%3')).toContain('Agent: belt-p3')
  expect(await paneText('%4')).toContain('no worker running')
})

// --- a new question and the coordinator's conversation -----------------------------------------

// With the pane open a question goes to the pane and not to the coordinator's conversation: no
// line is drawn there and no turn of its model starts.
test('with the pane open, a new question puts nothing in the coordinator\'s conversation and wakes no turn, entered by the relay or asked with ask', async () => {
  const relayed = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([relayed])
  const plain = askedObject('sb', 'Orch: b', minutesAgo(2))
  fx.files.set(`${ROUND}/${plain.id}.json`, JSON.stringify(plain) + '\n')
  fx.files.set(`${SESSIONS}/sb`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: b' })) + '\n')
  expect(fx.files.has(PANE_FILE)).toBe(true)
  await tick()
  await tick()
  expect([fx.notices, fx.submitted]).toEqual([[], []])
})

test('with the pane closed a new question reaches the coordinator\'s conversation by its due wake alone, once', async () => {
  const fresh = entry('Orch: a', minutesAgo(1), { session: 'sa' })
  const { fx, tick } = await wakingCoordinator([fresh], { paneClosed: true })
  await tick()
  await tick()
  expect(fx.notices).toEqual([])
  expect(fx.submitted.length).toBe(1)
})

// A question asked with `ask` reaches the coordinator as the relay's entries did: due in its tab
// when urgent or with its pane closed, while its asker lives here.
test('a question asked with ask wakes the coordinator once when urgent, and not once settled', async () => {
  const { fx, tick } = await wakingCoordinator([])
  const urgent = askedObject('sa', 'Orch: a', minutesAgo(1), { urgent: true })
  const plain = askedObject('sb', 'Orch: b', minutesAgo(2))
  const settled = askedObject('sc', 'Orch: c', minutesAgo(3), { status: 'answered', urgent: true })
  for (const [asked, name] of [[urgent, 'Orch: a'], [plain, 'Orch: b'], [settled, 'Orch: c']] as const) {
    fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
    fx.files.set(`${SESSIONS}/${asked.sender.session}`, JSON.stringify(row({ role: 'orchestrator', name })) + '\n')
  }
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(String(fx.submitted[0])).toContain('Orch: a')
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.notices).toEqual([])
})

// A replica of a question asked on another machine is due as the pane draws it: no row of its asker is on this machine.
const farReplica = (session: string, name: string, at: string, over: Record<string, unknown> = {}) =>
  askedObject(session, name, at, { sender: { session, name, role: 'orchestrator', machine: 'far' }, origin: { machine: 'far', address: 'ssh:far' }, ...over })

test('an urgent replica of a question asked on another machine wakes the coordinator once with the pane closed, a module loaded again over the same state saying nothing more', async () => {
  const { fx, tick } = await wakingCoordinator([], { paneClosed: true })
  const replica = farReplica('s-far', 'Orch: belt', minutesAgo(1), { urgent: true })
  fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify(replica) + '\n')
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(String(fx.submitted[0])).toContain('Orch: belt')
  await tick()
  expect(fx.submitted.length).toBe(1)
  // The ids woken for are a file of the state directory: a module loaded again reads it.
  const next = coordinatorSession()
  for (const [path, text] of fx.files) next.files.set(path, text)
  await mounted(registerSupervision).handlers['turn.complete'](next.dollar, firstTurn, (x: unknown) => x)
  await next.later.filter(t => t.ms === 30000)[0]!.fn()
  expect(next.submitted).toEqual([])
})

test('a replica answered, one withdrawn, and one whose asker has a live row measured on another machine wake nothing', async () => {
  const { fx, tick } = await wakingCoordinator([])
  const answered = farReplica('s-a', 'Orch: a', minutesAgo(1), { urgent: true, status: 'answered' })
  // An asker that ended on its machine reaches this one as its owner's withdrawal, read at the next pull.
  const withdrawn = farReplica('s-b', 'Orch: b', minutesAgo(2), { urgent: true, status: 'withdrawn' })
  const hidden = farReplica('s-c', 'Orch: belt', minutesAgo(3), { urgent: true })
  for (const replica of [answered, withdrawn, hidden]) fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify(replica) + '\n')
  remoteRow(fx, 'Orch: belt', 'near')
  await tick()
  expect(fx.submitted).toEqual([])
})

test('a replica whose asker the rows of the other machines could not be read for is woken for, as the pane draws it then', async () => {
  const { fx, tick } = await wakingCoordinator([], { paneClosed: true })
  const replica = farReplica('s-c', 'Orch: belt', minutesAgo(1), { urgent: true })
  fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify(replica) + '\n')
  // A live row of its asker measured elsewhere would hide it: the read of those rows fails, so nothing hides it.
  remoteRow(fx, 'Orch: belt', 'near')
  const list = fx.dollar.fs.list
  fx.dollar.fs.list = async (dir: string) => (dir === REMOTE_DIR ? Promise.reject(new Error('EIO')) : list(dir))
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(String(fx.submitted[0])).toContain('Orch: belt')
})

test('two replicas and a question asked here, due together, are one wake that names the three', async () => {
  const { fx, tick } = await wakingCoordinator([entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })], { paneClosed: true })
  for (const replica of [farReplica('s-b', 'Orch: b', minutesAgo(2), { urgent: true }), farReplica('s-c', 'Orch: c', minutesAgo(3), { urgent: true })]) {
    fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify(replica) + '\n')
  }
  await tick()
  await tick()
  expect(fx.submitted.length).toBe(1)
  const wake = String(fx.submitted[0])
  expect(wake).toContain('3 questions of the round are now due in this tab')
  for (const name of ['Orch: a', 'Orch: b', 'Orch: c']) expect(wake).toContain(name)
})

// The operator's ruling, 2026-12-25: « Seulement panneau fermé : une question d'une autre machine, urgente ou non,
// ne le réveille que si le panneau n'est pas ouvert. »
test('a replica wakes the coordinator with the pane closed only, urgent or not: open, the pane shows it', async () => {
  const urgent = farReplica('s-urgent', 'Orch: far', minutesAgo(2), { urgent: true })
  const shown = await wakingCoordinator([entry('Orch: a', minutesAgo(1), { session: 'sa', urgent: true })])
  shown.fx.files.set(`${ROUND}/${urgent.id}.json`, JSON.stringify(urgent) + '\n')
  await shown.tick()
  // The urgent question asked here wakes it; the urgent replica, drawn in the open pane, does not.
  expect(shown.fx.submitted.length).toBe(1)
  expect(String(shown.fx.submitted[0])).not.toContain('Orch: far')
  const replica = farReplica('s-far', 'Orch: belt', minutesAgo(1))
  const open = await wakingCoordinator([])
  open.fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify(replica) + '\n')
  await open.tick()
  expect(open.fx.submitted).toEqual([])
  const closed = await wakingCoordinator([], { paneClosed: true })
  closed.fx.files.set(`${ROUND}/${replica.id}.json`, JSON.stringify(replica) + '\n')
  await closed.tick()
  await closed.tick()
  expect(closed.fx.submitted.length).toBe(1)
  expect(String(closed.fx.submitted[0])).toContain('Orch: belt')
})

test('a question asked with ask claimed by his prompt in its asker\'s tab is not woken for, until that turn\'s end gives it back', async () => {
  const { fx, tick } = await wakingCoordinator([])
  const claimed = askedObject('sa', 'Orch: a', minutesAgo(1), { urgent: true, claimed: { typed: 'B', at: minutesAgo(0) } })
  fx.files.set(`${ROUND}/${claimed.id}.json`, JSON.stringify(claimed) + '\n')
  fx.files.set(`${SESSIONS}/sa`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: a' })) + '\n')
  await tick()
  expect(fx.submitted).toEqual([])
  const given = { ...claimed, claimed: undefined }
  fx.files.set(`${ROUND}/${claimed.id}.json`, JSON.stringify(given) + '\n')
  await tick()
  expect(fx.submitted.length).toBe(1)
})

// A render driven again on the same handlers.
const redraw = async (fx: Fx, handlers: Handlers) => drawnTree(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))

// --- a question moved to a successor not measured yet ------------------------------------------

// (d2): a successor has no row until its first turn ends, minutes after the move; its session runs
// all the same, and the host's own record of it says so.
test('a question asked with ask moved to a successor not measured yet is drawn', async () => {
  const moved = askedObject('s-two', 'Orch: belt-2', '2026-11-04T17:10:00.000Z', { id: 'q-moved-1', movedFrom: 's-old', seq: 2 })
  const drawnWith = async (record: object | null, asked: Record<string, unknown> = moved) => {
    const fx = fakeDollar({ launchName: 'Coord: main' })
    fx.files.set(`${ROUND}/${String(asked['id'])}.json`, JSON.stringify(asked) + '\n')
    if (record) fx.files.set(`${HOME}/.claude/sessions/${(record as { pid: number }).pid}.json`, JSON.stringify(record))
    return JSON.stringify(await coordinatorRender(fx, undefined, askedEvent))
  }
  expect(await drawnWith({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' })).toContain('Questions for you — 1 pending')
  // The host's record of a process that no longer runs, or of another session, is no successor.
  for (const record of [{ pid: 999, sessionId: 's-two', name: 'Orch: belt-2' }, { pid: 777, sessionId: 's-other', name: 'Orch: belt-2' }, null]) {
    expect(await drawnWith(record)).not.toContain('pending')
  }
  // A question no successor took, its session with no row, is not drawn on a live record alone.
  const { movedFrom: _from, ...plain } = moved as Record<string, unknown>
  expect(await drawnWith({ pid: 777, sessionId: 's-two' }, plain)).not.toContain('pending')
})

// A move whose successor's session was not resolved names none: the host's record of a live
// session of the successor's name draws it, the predecessor's own record never.
test('a question asked with ask moved to a successor by its name alone is drawn on a live session of that name only, never its predecessor\'s', async () => {
  const moved = askedObject('', 'Orch: belt-2', '2026-11-04T17:10:00.000Z', { id: 'q-moved-1', movedFrom: 's-old', seq: 2 })
  const drawnWith = async (record: object | null) => {
    const fx = fakeDollar({ launchName: 'Coord: main' })
    fx.files.set(`${ROUND}/${moved.id}.json`, JSON.stringify(moved) + '\n')
    if (record) fx.files.set(`${HOME}/.claude/sessions/${(record as { pid: number }).pid}.json`, JSON.stringify(record))
    return JSON.stringify(await coordinatorRender(fx, undefined, askedEvent))
  }
  expect(await drawnWith({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' })).toContain('Questions for you — 1 pending')
  for (const record of [{ pid: 999, sessionId: 's-two', name: 'Orch: belt-2' }, { pid: 777, sessionId: 's-old', name: 'Orch: belt-2' }, { pid: 777, sessionId: 's-two', name: 'Orch: other' }, null]) {
    expect(await drawnWith(record)).not.toContain('pending')
  }
})

// D2 of the round-2 verdict: no withdrawal nor move matches an entry naming no session, so the
// read that judges it by its successor's name closes it once no session of that name runs.
test('a closing proposal moved to a successor by its name alone stays open while a session of that name runs, and is withdrawn once none does', async () => {
  const moved = entry('Orch: belt-2', '2026-11-04T17:10:00.000Z', { kind: 'done', blocks: null, session: '', movedFrom: 's-old' })
  const nameless = entry('Orch: belt-2', '2026-11-04T17:11:00.000Z', { kind: 'done', blocks: null, session: '' })
  const { fx, tick } = await wakingCoordinator([])
  for (const e of [moved, nameless]) fx.files.set(`${ROUND}/${e.id}.json`, JSON.stringify(e) + '\n')
  const record = `${HOME}/.claude/sessions/777.json`
  fx.files.set(record, JSON.stringify({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' }))
  const statusOf = (e: RoundEntry) => JSON.parse(String(fx.files.get(`${ROUND}/${e.id}.json`)))
  await tick()
  expect(statusOf(moved).status).toBe('open')
  // The successor's process ends, its record left behind: a process table that cannot be read
  // judges nothing, and the entry stays open.
  fx.files.set(record, JSON.stringify({ pid: 999, sessionId: 's-two', name: 'Orch: belt-2' }))
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[], init?: object) =>
    argv[0] === 'ps' && argv[1] === '-A' ? { exitCode: 1, stdout: '', stderr: 'denied' } : run(argv, init)
  await tick()
  expect(statusOf(moved).status).toBe('open')
  // A registry that cannot be listed says nothing of who runs: the entry stays open.
  fx.dollar.process.run = run
  const list = fx.dollar.fs.list
  fx.dollar.fs.list = async (dir: string) => {
    if (dir === `${HOME}/.claude/sessions`) throw new Error('EACCES')
    return list(dir)
  }
  await tick()
  expect(statusOf(moved).status).toBe('open')
  // Both read: no session of that name runs, the entry is withdrawn by its sender.
  fx.dollar.fs.list = list
  await tick()
  expect(statusOf(moved).status).toBe('withdrawn')
  expect(statusOf(moved).answer.by).toBe('sender')
  // An entry no succession moved is not judged by a name.
  expect(statusOf(nameless).status).toBe('open')
})

test('an entry moved to a successor by its name alone is due in the tab with the pane closed', async () => {
  const moved = entry('Orch: belt-2', minutesAgo(1), { session: '', movedFrom: 's-old' })
  const { fx, tick } = await wakingCoordinator([moved], { paneClosed: true })
  fx.files.delete(`${SESSIONS}/`)
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' }))
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('Orch: belt-2')
})

test('an entry moved to a successor not measured yet is due in the tab with the pane closed', async () => {
  const moved = entry('Orch: belt-2', minutesAgo(1), { session: 's-two', movedFrom: 's-old' })
  const { fx, tick } = await wakingCoordinator([moved], { paneClosed: true })
  fx.files.delete(`${SESSIONS}/s-two`)
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' }))
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('Orch: belt-2')
})

// A question asked with `ask` moved to a successor by its name alone follows the same rule: drawn and
// due while a live session of that name runs, its session written once known, withdrawn once none runs.
test('a question asked with ask moved to a successor by its name alone is drawn while a live session of that name runs, and takes its session', async () => {
  const moved = askedObject('', 'Orch: belt-2', '2026-11-04T17:10:00.000Z', { id: 'q-moved-1', movedFrom: 's-old', seq: 2 })
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${ROUND}/${moved.id}.json`, JSON.stringify(moved) + '\n')
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' }))
  const tree = await coordinatorRender(fx, undefined, askedEvent)
  expect(JSON.stringify(tree)).toContain('Questions for you — 1 pending')
  expect(texts(tree)).toContain('Orch: belt-2 · orchestrator · box-1')
  const read = JSON.parse(String(fx.files.get(`${ROUND}/${moved.id}.json`)))
  expect([read.sender.session, read.status, read.seq]).toEqual(['s-two', 'open', 3])
})

// An answer given while its asker slept (a pause) is sent by name to no session and fails: the session
// of that name that wakes takes the entry and the answer reaches it.
test('an answer to a question asked with ask held by name, whose send failed, is sent to the session of that name that runs', async () => {
  const at = '2026-12-02T20:36:29.648Z'
  const held = askedObject('', 'Orch: belt-2', '2026-11-04T17:10:00.000Z', {
    id: 'q-held-1', movedFrom: 's-old', seq: 3, status: 'answered', answer: { text: 'A', by: 'coordinator', at, settler: 'Coord: main' },
    delivery: { state: 'failed', at, attempts: 1, reason: "No agent named 'Orch: belt-2' is reachable." },
  })
  const { fx, sent, render, stored } = await askingPane([held as unknown as RoundEntry])
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' }))
  await render()
  expect(sent).toEqual([{ to: { sessionId: 's-two' }, text: `[module] The operator answered your question q-held-1 « merge order » (blocks: acme/app#1) through Coord: main at ${at} — A` }])
  const read = stored('q-held-1') as unknown as { sender: { session: string }; delivery: { state: string } }
  expect([read.sender.session, read.delivery.state]).toEqual(['s-two', 'delivered'])
})

// A session that ran under the former name « Orch : x » left its question under that spelling: the session of the
// house shape « Orch: x » that takes it over is the one it is answered to.
test('an answer to a question whose asker was named in the former shape « Orch : x » is sent to the session that runs under « Orch: x »', async () => {
  const at = '2026-12-02T20:36:29.648Z'
  const held = askedObject('', 'Orch : belt-2', '2026-11-04T17:10:00.000Z', {
    id: 'q-held-2', movedFrom: 's-old', seq: 4, status: 'answered', answer: { text: 'A', by: 'coordinator', at, settler: 'Coord: main' },
    delivery: { state: 'failed', at, attempts: 1, reason: "No agent named 'Orch : belt-2' is reachable." },
  })
  const { fx, sent, render, stored } = await askingPane([held as unknown as RoundEntry])
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ pid: 777, sessionId: 's-three', name: 'Orch: belt-2' }))
  await render()
  expect(sent).toEqual([{ to: { sessionId: 's-three' }, text: `[module] The operator answered your question q-held-2 « merge order » (blocks: acme/app#1) through Coord: main at ${at} — A` }])
  const read = stored('q-held-2') as unknown as { sender: { session: string }; delivery: { state: string } }
  expect([read.sender.session, read.delivery.state]).toEqual(['s-three', 'delivered'])
})

test('a question asked with ask moved to a successor by its name alone is withdrawn once no session of that name runs', async () => {
  const moved = askedObject('', 'Orch: belt-2', '2026-11-04T17:10:00.000Z', { id: 'q-moved-1', movedFrom: 's-old', seq: 2 })
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${ROUND}/${moved.id}.json`, JSON.stringify(moved) + '\n')
  fx.files.set(`${HOME}/.claude/sessions/999.json`, JSON.stringify({ pid: 999, sessionId: 's-two', name: 'Orch: belt-2' }))
  expect(JSON.stringify(await coordinatorRender(fx, undefined, askedEvent))).not.toContain('pending')
  const read = JSON.parse(String(fx.files.get(`${ROUND}/${moved.id}.json`)))
  expect([read.status, read.answer?.by, read.answer?.text]).toEqual(['withdrawn', 'sender', "the sender's session ended"])
})

test('a question asked with ask moved to a successor by its name alone is due in the tab with the pane closed', async () => {
  const { fx, tick } = await wakingCoordinator([], { paneClosed: true })
  const moved = askedObject('', 'Orch: belt-2', minutesAgo(1), { id: 'q-moved-1', movedFrom: 's-old', seq: 2 })
  fx.files.set(`${ROUND}/${moved.id}.json`, JSON.stringify(moved) + '\n')
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ pid: 777, sessionId: 's-two', name: 'Orch: belt-2' }))
  await tick()
  expect(fx.submitted.length).toBe(1)
  expect(fx.submitted[0]).toContain('Orch: belt-2')
})

// --- the render's own reads, bounded ---------------------------------------------------------

test('a git that hangs holds no render: the origin read is bounded, and a render past its bound is logged with its duration', async () => {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low' })) + '\n')
  const run = fx.dollar.process.run
  let skew = 0
  const asked: (object | undefined)[] = []
  fx.dollar.process.run = async (argv: readonly string[], init?: { timeoutMs?: number }) => {
    if (argv[0] !== 'git') return run(argv, init)
    asked.push(init)
    // A git that never answers: the host ends it at the bound given, else never.
    if (typeof init?.timeoutMs !== 'number') return new Promise(() => undefined)
    skew += init.timeoutMs
    throw new Error(`still running after ${init.timeoutMs} ms`)
  }
  fx.dollar.clock.now = async () => Date.now() + skew
  {
    const hung = new Promise(resolve => setTimeout(() => resolve('hung'), 1000))
    const { handlers } = mounted(registerSupervision)
    const tree = await Promise.race([coordinatorRender(fx, handlers), hung])
    expect(tree).not.toBe('hung')
    expect(JSON.stringify(tree)).toContain('Orch: low')
    expect((asked[0] as { timeoutMs: number }).timeoutMs).toBeLessThanOrEqual(2000)
    // A render whose reads took longer than its bound says so, once, with its duration: here the
    // process listing its live row's pid sends the store's read to.
    // Its row carries its configuration directory, as a row of this module does: no environment read adds a listing.
    fx.files.set(`${SESSIONS}/low`, JSON.stringify({ ...row({ role: 'orchestrator', name: 'Orch: low' }), pid: '501', config: [HOME, '.claude'].join('/') }) + '\n')
    fx.dollar.process.run = async (argv: readonly string[], init?: { timeoutMs?: number }) => {
      if (argv[0] === 'ps') skew += 6000
      return run(argv, init)
    }
    await redraw(fx, handlers)
    expect(fx.written.filter(l => /\| supervision \| pane: the render took 6\d{3} ms, past its bound of 5000 ms$/.test(l)).length).toBe(1)
    expect(fx.written.filter(l => l.includes('pane: the render took')).length).toBe(1)
  }
})

// A pane redraws every few seconds: a render past its bound is said once per crossing of it, not
// at every redraw while the reads stay slow.
test('renders past their bound are logged once per crossing of it', async () => {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/low`, JSON.stringify({ ...row({ role: 'orchestrator', name: 'Orch: low' }), pid: '501' }) + '\n')
  const run = fx.dollar.process.run
  let skew = 0
  let slow = true
  fx.dollar.process.run = async (argv: readonly string[], init?: { timeoutMs?: number }) => {
    if (argv[0] === 'ps' && slow) skew += 6000
    return run(argv, init)
  }
  fx.dollar.clock.now = async () => Date.now() + skew
  const { handlers } = mounted(registerSupervision)
  await coordinatorRender(fx, handlers)
  await redraw(fx, handlers)
  await redraw(fx, handlers)
  const said = () => fx.written.filter(l => l.includes('pane: the render took')).length
  expect(said()).toBe(1)
  slow = false
  await redraw(fx, handlers)
  slow = true
  await redraw(fx, handlers)
  await redraw(fx, handlers)
  expect(said()).toBe(2)
})

// This session's repository is read once and kept: a read that timed out is no answer, and the
// next render reads it again, while one that answered is never read twice.
test('an origin read that timed out is read again at the next render, one that answered is kept', async () => {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low' })) + '\n')
  let gits = 0
  let answer: 'thrown' | 'ended' | 'none' | 'origin' = 'thrown'
  const gitAnswering = (run: World['process']['run']) => async (argv: readonly string[], init?: ProcessRunInit) => {
    if (argv[0] !== 'git') return run(argv, init)
    gits++
    if (answer === 'thrown') throw new Error(`still running after ${init?.timeoutMs} ms`)
    // Ended at its bound by a signal, before it printed a word.
    if (answer === 'ended') return { exitCode: 143, stdout: '', stderr: '' }
    if (answer === 'none') return { exitCode: 2, stdout: '', stderr: "error: No such remote 'origin'\n" }
    return { exitCode: 0, stdout: 'git@github.com:Owner/repo.git\n', stderr: '' }
  }
  fx.dollar.process.run = gitAnswering(fx.dollar.process.run)
  const { handlers } = mounted(registerSupervision)
  await coordinatorRender(fx, handlers)
  expect(gits).toBe(1)
  answer = 'ended'
  await redraw(fx, handlers)
  expect(gits).toBe(2)
  answer = 'origin'
  await redraw(fx, handlers)
  expect(gits).toBe(3)
  await redraw(fx, handlers)
  expect(gits).toBe(3)
  // No origin is an answer too: kept, never read again.
  const bare = fakeDollar({ launchName: 'Coord: main' })
  bare.files.set(`${SESSIONS}/low`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: low' })) + '\n')
  bare.dollar.process.run = gitAnswering(bare.dollar.process.run)
  answer = 'none'
  const fresh = mounted(registerSupervision).handlers
  await coordinatorRender(bare, fresh)
  await redraw(bare, fresh)
  expect(gits).toBe(4)
})

// --- the pull requests nobody attends ------------------------------------------------------------

const UNATTENDED = { at: SINCE, line: 'En anomalie : acme/app#8 (sans worker depuis 2026-10-19T08:05Z)', prs: [{ repo: 'acme/app', pr: 8, since: SINCE }], unread: ['acme/lib'] }
const local = (iso: string) => { const at = new Date(iso); return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` }

// A row of the unattended lines as the screen draws it: its words, the label column's padding squeezed.

test('an orchestrator with pull requests nobody attends draws them under its block, grouped by state under a label, the repository without its owner, in local time, the unread repositories said unknown', async () => {
  const rows = paneRows({ 'sessions/u': orch('Orch: u', { unattended: UNATTENDED }), 'sessions/c': orch('Orch: c') })
  const lines = [
    { anomaly: true, label: 'Sans worker', text: 'app#8', wraps: false, time: local(SINCE) },
    { anomaly: true, label: 'Inconnues', text: 'acme/lib (forge illisible)', wraps: true },
  ]
  expect(rows.map(r => [r.name, r.unattended])).toEqual([['Orch: u', lines], ['Orch: c', null]])
  const tree = await paneTree({ u: orch('Orch: u', { unattended: UNATTENDED }) })
  const block = elAt(tree, 1)
  expect(kidsOf(block).length).toBe(2)
  const drawn = kidsOf(elAt(block, 1))
  expect(drawn.map(node => pieces(node).map(piece => piece.text)).map(([label, ...words]) => [label, words.join('')])).toEqual([['Sans worker', `app#8 · ${local(SINCE)}`], ['Inconnues', 'acme/lib (forge illisible)']])
  // The label and the words carry the colour; a link is the host's to colour.
  expect(drawn.map(node => [pieces(node)[0]?.color, pieces(node).at(-1)?.color])).toEqual([['warning', 'warning'], ['warning', 'warning']])
  const none = await paneTree({ c: orch('Orch: c', { unattended: { at: SINCE, line: null, prs: [], unread: [] } }) })
  expect(kidsOf(elAt(none, 1)).length).toBe(1)
})

const SPLIT = {
  at: SINCE,
  line: null,
  prs: [
    { repo: 'acme/app', pr: 4, since: SINCE, waits: { why: 'ready' } },
    { repo: 'acme/app', pr: 5, since: SINCE, waits: { why: 'hold' } },
    { repo: 'acme/lib', pr: 6, since: SINCE, waits: { why: 'hold' } },
    { repo: 'acme/app', pr: 7, since: SINCE, waits: { why: 'record', on: 'ton merge' } },
    { repo: 'acme/app', pr: 9, since: SINCE, waits: { why: 'record', on: 'la livraison' } },
    { repo: 'acme/app', pr: 8, since: SINCE },
    { repo: 'acme/app', pr: 10, since: SINCE, conflict: true },
  ],
  unread: [],
}
const SPLIT_SAID = [
  'Ready app#4',
  'En pause app#5 · lib#6',
  `Attend app#7 ton merge · ${local(SINCE)}`,
  `app#9 la livraison · ${local(SINCE)}`,
  'En conflit app#10',
  `Sans worker app#8 · ${local(SINCE)}`,
]

test('what waits on the operator and what is in anomaly are groups under a label: Ready and En pause on one line each, each Attend and Sans agent on a line of its own with its time last, only the anomaly in the warning colour', async () => {
  const tree = await paneTree({ s: orch('Orch: s', { unattended: SPLIT as never }) })
  const lines = shown(tree).map(line => line.replace(/\s+/g, ' '))
  const at = lines.indexOf(SPLIT_SAID[0]!)
  expect(at).toBeGreaterThan(0)
  expect(lines.slice(at, at + SPLIT_SAID.length)).toEqual(SPLIT_SAID)
  // The label column: the continuation of Attend is blank under its label, the words start in one column.
  const raw = drawScreen(tree, 200).map(line => line.replace(/^[│ ]*?(?=Ready|En pause|Attend|app#9|En conflit|Sans worker)/, ''))
  expect(raw.filter(line => /^(Ready|En pause|Attend|En conflit|Sans worker| {12}app#9)/.test(line)).map(line => line.search(/app#|lib#/)).every(column => column === 12)).toBe(true)
  const colours = kidsOf(elAt(elAt(tree, 1), 1)).map(node => pieces(node)[0]?.color)
  expect(colours).toEqual([undefined, undefined, undefined, undefined, 'warning', 'warning'])
  // Only what waits on him: no line in the warning colour.
  const waits = { ...SPLIT, prs: SPLIT.prs.slice(0, 5) }
  const calm = await paneTree({ s: orch('Orch: s', { unattended: waits as never }) })
  expect(JSON.stringify(calm)).not.toContain('warning')
})

test('a published row\'s unattended view is read with its kinds; a malformed kind drops the view, and a row of an older module (no kind) is all anomaly', () => {
  const stored = (waits: unknown) => JSON.stringify({ ...row({ role: 'orchestrator', name: 'Orch: s' }), unattended: { ...SPLIT, prs: [{ repo: 'acme/app', pr: 4, since: SINCE, ...(waits === undefined ? {} : { waits }) }] } })
  expect(parseSessionRow(stored({ why: 'ready' }))?.unattended?.prs[0]?.waits).toEqual({ why: 'ready' })
  expect(parseSessionRow(stored({ why: 'record', on: 'ton merge' }))?.unattended?.prs[0]?.waits).toEqual({ why: 'record', on: 'ton merge' })
  for (const bad of [{ why: 'later' }, { why: 'record', on: 3 }, 'ready', null]) expect(parseSessionRow(stored(bad))?.unattended, JSON.stringify(bad)).toBe(undefined)
  expect(parseSessionRow(stored(undefined))?.unattended?.prs[0]?.waits).toBe(undefined)
})

test('an orchestrator\'s own pane draws the same groups above its agents, the anomaly alone in warning', async () => {
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: phase-3' })) + '\n')
  const { handlers } = mounted(registerSupervision)
  const bare = await coordinatorRender(fx, handlers)
  expect(JSON.stringify(bare)).not.toContain('Sans worker')
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify({ ...row({ role: 'orchestrator', name: 'Orch: phase-3' }), unattended: SPLIT }) + '\n')
  const tree = drawnTree(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  const lines = SPLIT_SAID.map((_, i) => pieces(elAt(tree, i)))
  expect(lines.map(line => line.map(piece => piece.text).join(' ').replace(/\s+/g, ' ').trim())).toEqual(SPLIT_SAID.map(line => line.replace(/^(Attend|Ready|En pause|En conflit|Sans worker) /, '$1 ')))
  expect(lines.map(line => line[0]?.color)).toEqual([undefined, undefined, undefined, undefined, 'warning', 'warning'])
})

// The pull request a record names, its wait on the operator in words far wider than the pane.
const LONG_ON = `le merge de l'opérateur, ${'après la relecture de toutes les pièces jointes, '.repeat(4)}puis le déploiement`
const LONG = {
  at: SINCE,
  line: null,
  prs: [{ repo: 'acme/app', pr: 4, since: SINCE, waits: { why: 'record', on: LONG_ON } }, { repo: 'acme/app', pr: 5, since: SINCE, waits: { why: 'ready' } }],
  unread: [],
}

test('a wait of 200 characters is cut to the pane\'s width on one line, its time last, never wrapped; the pull request stays a link, and the rows counted are the rows drawn', async () => {
  expect(LONG_ON.length).toBeGreaterThan(200)
  const fx = fakeDollar({ launchName: 'Coord: main' })
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify({ ...row({ role: 'orchestrator', name: 'Orch: long', updated_at: AGO(), repo: 'acme/app' }), unattended: LONG }) + '\n')
  const { handlers } = mounted(registerSupervision)
  await coordinatorRender(fx, handlers)
  const render = async (props: object = {}) => drawnTree(await handlers['ui.render'](fx.dollar, { ...renderEvent, props: underTabs(props) }, (x: unknown) => ({ passed: x })))
  for (const columns of [60, 200]) {
    const lines = drawScreen(await render({ bodyColumns: columns }), columns - 2).map(line => line.replace(/^[│ ]+|[│ ]+$/g, ''))
    const at = lines.findIndex(line => line.startsWith('Attend'))
    expect(at, lines.join('\n')).toBeGreaterThan(0)
    // Its group above it, one line, its time last, whatever the width.
    expect(lines[at - 1]).toMatch(/^Ready +app#5$/)
    expect(lines[at]).toMatch(/^Attend +app#4 {2}le merge de l'opérateur.*… · \d\d:\d\d$/)
    expect(lines[at]!.endsWith(` · ${local(SINCE)}`)).toBe(true)
    expect(lines[at]!.length).toBeLessThanOrEqual(columns - 2)
  }
  const narrow = await render({ bodyColumns: 60 })
  expect(links(narrow)).toEqual([['app#5', 'https://github.com/acme/app/pull/5'], ['app#4', 'https://github.com/acme/app/pull/4']])
  // The line of the wait is cut by the host too; the group above it, which wraps, is not.
  const truncated = findAll(narrow, n => n.props?.['wrap'] === 'truncate-end').map(n => pieces(n).map(piece => piece.text).join(''))
  expect(truncated.filter(words => words.includes('app#'))).toEqual([expect.stringContaining('app#4')])
  expect(await countedRows(render)).toBe(drawScreen(await render({ bodyColumns: 200 }), 198).length)
  expect(await countedRows(render, 60)).toBe(drawScreen(narrow, 58).length)
  // The orchestrator's own pane, cut at its edge too.
  const own = mounted(registerSupervision)
  const ownFx = fakeDollar({ launchName: 'Orch: phase-3' })
  ownFx.files.set(`${SESSIONS}/s-one`, JSON.stringify({ ...row({ role: 'orchestrator', name: 'Orch: phase-3' }), unattended: LONG }) + '\n')
  await coordinatorRender(ownFx, own.handlers)
  const drawn = drawnTree(await own.handlers['ui.render'](ownFx.dollar, { ...renderEvent, props: { bodyColumns: 50 } }, (x: unknown) => ({ passed: x })))
  const attend = pieces(elAt(drawn, 1)).map(piece => piece.text)
  expect(attend[0]).toBe('Attend')
  expect(attend[1]!.length).toBe(50 - 2 - 12)
  expect(attend[1]!.endsWith(` · ${local(SINCE)}`)).toBe(true)
  expect(findAll(drawn, n => n.props?.['wrap'] === 'truncate-end').length).toBe(1)
})

// --- a consent question worded with unlettered choices draws them once ----------------------------

// --- each orchestrator's account and live agent count -------------------------------------------

const OWNER = 'tmux:/tmp/tmux-501/orch-a:%0'
const PLAN2 = [HOME, '.claude'].join('/') + '-bis'
// An orchestrator's row as its measure writes it: its host on `tty`, its configuration directory and the owner its chain's entries name.
// No row's tokens over its window give its percent: a pane that estimates the fill draws another figure.
const fleetRow = (name: string, over: Partial<SessionRow> = {}) =>
  orch(name, { pid: '900', tty: '/dev/ttys002', config: PLAN2, chain_owner: OWNER, context_tokens: 47000, ...over })
const chainOf = (...entries: { tty: string; owner?: string }[]) =>
  entries.map((e, i) => JSON.stringify({ tab_id: `t-${i}-${e.tty}`, tty: `/dev/${e.tty}`, owner: e.owner ?? OWNER })).join('\n') + '\n'
// The machine's process table, `pid stat tty` a line, read afresh at each listing; the orchestrator's host among them.
// A pid's reading for `ps ww` (its words) and `ps eww` (its words then its environment). A string is the environment
// alone, after the default words; an object gives both; `null` is a listing that failed; `reject` a call that rejects;
// `exit` a listing that exits 1 and still prints; `silent` a listing that exits 0 and prints nothing. A pid not named
// has the default words and the variable absent.
type Reading = string | null | { words?: string; env?: string; ww?: string } | 'reject' | 'exit' | 'silent'
const DEFAULT_WORDS = '/usr/bin/hostcli --name x'
function fleet(rows: Record<string, SessionRow>, agents: Record<string, string>, environ: Record<string, Reading> = {}) {
  const fx = fakeDollar({ launchName: 'Coord: main' })
  for (const [key, value] of Object.entries(rows)) fx.files.set(`${SESSIONS}/${key}`, JSON.stringify(value) + '\n')
  const table = new Map<string, string>([['900', 'S+ ttys002'], ['901', 'S+ ttys003'], ['911', 'S+ ttys003'], ['902', 'S+ ttys004']])
  const run = fx.dollar.process.run
  let listing: 'answers' | 'fails' = 'answers'
  fx.dollar.process.run = async (argv: readonly string[]) => {
    if (argv[0] === 'ps' && (argv[1] === 'ww' || argv[1] === 'eww')) {
      const pid = argv[argv.length - 1] ?? ''
      const reading: Reading = pid in environ ? environ[pid] as Reading : `HOME=${HOME}`
      if (reading === 'reject') throw new Error('ps rejected')
      if (reading === null) return { exitCode: 1, stdout: '', stderr: 'no' }
      if (reading === 'silent') return { exitCode: 0, stdout: '', stderr: '' }
      const shape = typeof reading === 'object' ? reading : null
      const words = shape?.words ?? DEFAULT_WORDS
      const env = shape ? shape.env ?? '' : reading === 'exit' ? `HOME=${HOME}` : reading
      // `ww` shows the words its own way when the double is told so (a title rewritten between the two calls).
      const text = argv[1] === 'eww' ? `${words} ${env}` : shape?.ww ?? words
      return { exitCode: reading === 'exit' ? 1 : 0, stdout: `${text}\n`, stderr: '' }
    }
    if (argv[0] === 'ps' && argv[1] === '-A') {
      return listing === 'fails' ? { exitCode: 1, stdout: '', stderr: 'no' } : { exitCode: 0, stdout: [...table].map(([pid, rest]) => `  ${pid} ${rest}`).join('\n') + '\n', stderr: '' }
    }
    return run(argv)
  }
  // The host's record of each live agent, in the configuration directory its orchestrator runs on.
  for (const [pid, session] of Object.entries(agents)) fx.files.set(`${PLAN2}/sessions/${pid}.json`, JSON.stringify({ sessionId: session, name: `Agent: ${session}`, status: 'busy' }))
  const { handlers } = mounted(registerSupervision)
  const draw = async (props: object = {}) => drawnTree(await handlers['ui.render'](fx.dollar, { ...renderEvent, props: underTabs(props) }, (x: unknown) => ({ passed: x })))
  const drawAsked = async () => drawnTree(await handlers['ui.render'](fx.dollar, askedEvent, (x: unknown) => ({ passed: x })))
  const open = () => handlers['command.run'](fx.dollar, supervisionRun)
  const lineOf = async (name: string) => shown(await draw()).find(line => line.includes(name))
  return { fx, table, handlers, open, draw, drawAsked, lineOf, failListing: () => { listing = 'fails' } }
}
const CHAIN = `${HOME}/.claude/claude-orchestrator/chains/ttys002.jsonl`
// A row without the keys named: an older module's row, written before it carried them.
function withoutKeys(row: SessionRow, ...keys: (keyof SessionRow)[]): SessionRow {
  const bare = { ...row }
  for (const key of keys) delete bare[key]
  return bare
}

test('an orchestrator on compte 2 with two live agents and one dead reads its account and 2 agents', async () => {
  const pane = fleet({ a: fleetRow('Orch: a') }, { '901': 's-1', '902': 's-2', '903': 's-dead' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }, { tty: 'ttys004' }, { tty: 'ttys005' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 2 workers · 30% · 3m')
})

test('an agent ending between two draws of the pane lowers the count at the next one', async () => {
  const pane = fleet({ a: fleetRow('Orch: a') }, { '901': 's-1', '902': 's-2' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }, { tty: 'ttys004' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toContain(' · 2 workers · ')
  pane.table.delete('902')
  expect(await pane.lineOf('Orch: a')).toContain(' · 1 worker · ')
  pane.table.set('901', 'Z+ ttys003')
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 30% · 3m')
})

test('two orchestrators on two accounts each count their own agents', async () => {
  const pane = fleet({
    a: fleetRow('Orch: a'),
    b: fleetRow('Orch: b', { pid: '920', tty: '/dev/ttys006', config: [HOME, '.claude'].join('/'), chain_owner: 'OWNER-B', context_percent: 20 }),
  }, { '901': 's-1', '902': 's-2' })
  pane.table.set('920', 'S+ ttys006').set('921', 'S+ ttys007')
  pane.fx.files.set(`${HOME}/.claude/sessions/921.json`, JSON.stringify({ sessionId: 's-b', name: 'Agent: b', status: 'idle' }))
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }, { tty: 'ttys004' }))
  pane.fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys006.jsonl`, chainOf({ tty: 'ttys007', owner: 'OWNER-B' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 2 workers · 30% · 3m')
  expect(await pane.lineOf('Orch: b')).toBe('● Orch: b · orchestrator · compte 1 · 1 worker · 20% · 3m')
})

test('a recycled tty\'s entries of another owner are not counted, and an agent named twice is counted once', async () => {
  const pane = fleet({ a: fleetRow('Orch: a') }, { '901': 's-1', '902': 's-2' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }, { tty: 'ttys003' }, { tty: 'ttys004', owner: 'SOMEONE-ELSE' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toContain(' · 1 worker · ')
})

test('an orchestrator that spawned no agent draws no count', async () => {
  const pane = fleet({ a: fleetRow('Orch: a') }, {})
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 30% · 3m')
})

test('an orchestrator\'s workers unfold under it, folded at first: each one\'s state, for how long, and what it does', async () => {
  const state = `${HOME}/.claude/claude-orchestrator`
  const ago = (minutes: number) => Date.now() - minutes * 60000
  const pane = fleet({ a: fleetRow('Orch: a') }, { '901': 's-1', '902': 's-2' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }, { tty: 'ttys004' }))
  pane.fx.files.set(`${PLAN2}/sessions/901.json`, JSON.stringify({ sessionId: 's-1', name: 'Agent: s-1', status: 'busy', statusUpdatedAt: ago(12) }))
  pane.fx.files.set(`${SESSIONS}/s-2`, JSON.stringify(row({ name: 'Agent: s-2' })) + '\n')
  pane.fx.files.set(`${state}/store/waits/s-2`, JSON.stringify({ waiting: 'operator', blocks: 'permission dialog: git push', waiting_since: new Date(ago(8)).toISOString(), name: 'Agent: s-2', pid: '902' }) + '\n')
  pane.fx.files.set(`${state}/records/a`, '/work/d.jsonl\n')
  pane.fx.files.set('/work/d.jsonl', JSON.stringify({ id: 7, state: 'open', label: 'ROWSEVEN: unfold them', agent: 'Agent: s-1' }) + '\n')
  await pane.open()
  const lines = async () => shown(await pane.draw()).map(line => line.replace(/\s+/g, ' '))
  const under = (all: string[]) => all.slice(all.findIndex(line => line.startsWith('● Orch: a')) + 1)
  expect(under(await lines())[0]).toBe('▸ workers · 1 waiting for you')
  expect((await lines()).join('\n')).not.toContain('ROWSEVEN')
  await button(await pane.draw(), 'workers:sessions/a').props.onPress!()
  // The one waiting for the operator first, then the one at work.
  expect(under(await lines()).slice(0, 5)).toEqual([
    '▾ workers · 1 waiting for you',
    '● Agent: s-2 · waiting for you 8m',
    'permission dialog: git push',
    '● Agent: s-1 · busy 12m',
    '7 ROWSEVEN: unfold them',
  ])
  await button(await pane.draw(), 'workers:sessions/a').props.onPress!()
  expect(under(await lines())[0]).toBe('▸ workers · 1 waiting for you')
  expect((await lines()).join('\n')).not.toContain('ROWSEVEN')
  // Another machine's orchestrator: the workers it sends, the others counted.
  pane.fx.files.set(`${state}/store/remote-rows/Orch__r`, JSON.stringify({
    name: 'Orch: r', role: 'orchestrator', context_tokens: 47000, context_percent: 20, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: AGO(), machine: 'mini',
    repo: null, prs: [], held: null, account: 'compte 2', agents: 3,
  }))
  pane.fx.files.set(`${state}/store/remote-workers/Orch__r`, JSON.stringify({ workers: [
    { name: 'Impl: asks', prose: [{ at: new Date(ago(5)).toISOString(), text: 'Which branch ?' }] },
  ] }) + '\n')
  const remote = async () => { const all = await lines(); return all.slice(all.findIndex(line => line.startsWith('● Orch: r')) + 1) }
  await button(await pane.draw(), 'workers:remote-rows/Orch__r').props.onPress!()
  expect((await remote()).slice(0, 4)).toEqual(['▾ workers', '● Impl: asks · asked in prose 5m', 'Which branch ?', '2 more on mini, not detailed'])
  await button(await pane.draw(), 'workers:remote-rows/Orch__r').props.onPress!()
})

test('an account the facts do not carry draws nothing, and the log names the session and the field', async () => {
  const pane = fleet({ a: fleetRow('Orch: a', { config: '/opt/other', chain_owner: null }) }, { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
})

test('a local row with no config and no chain owner is read from its own facts: its account, its pid\'s tty, its chain\'s agents', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'tty', 'config', 'chain_owner') }, {})
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  pane.fx.files.set(`${HOME}/.claude/sessions/901.json`, JSON.stringify({ sessionId: 's-1', name: 'Agent: s-1', status: 'busy' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 1 · 1 worker · 30% · 3m')
})

test('a row an older module wrote, with no pid to read its facts from, draws neither figure: both gaps are logged, never « ? »', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'pid', 'tty', 'config', 'chain_owner') }, {})
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a agents not read'))).toBe(true)
})

// The drawing session's own account is never the account of a row it does not run on: a row without config reads the
// CLAUDE_CONFIG_DIR of its own process, which names the other account.
test('a row without config reads its account and its agents from the CLAUDE_CONFIG_DIR of its process, not the drawer\'s', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, { '901': 's-1' }, { '900': `CLAUDE_CONFIG_DIR=${PLAN2} HOME=${HOME}` })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 1 worker · 30% · 3m')
})

// The same session record under both accounts' directories: the process names the second, and the second's count is read.
test('the same session record under both account directories: the process naming the second account reads compte 2 and its count', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, { '901': 's-1' }, { '900': `CLAUDE_CONFIG_DIR=${PLAN2}` })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  pane.fx.files.set(`${PLAN1}/sessions/900.json`, JSON.stringify({ sessionId: 's-self', name: 'Orch: a', status: 'busy' }))
  pane.fx.files.set(`${PLAN2}/sessions/900.json`, JSON.stringify({ sessionId: 's-self', name: 'Orch: a', status: 'busy' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 1 worker · 30% · 3m')
})

// The same record under both directories, the process with no CLAUDE_CONFIG_DIR: the default directory, compte 1.
test('the same session record under both account directories: a process with the variable absent reads the default compte 1', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {}, { '900': `HOME=${HOME}` })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  pane.fx.files.set(`${PLAN1}/sessions/900.json`, JSON.stringify({ sessionId: 's-self', name: 'Orch: a', status: 'busy' }))
  pane.fx.files.set(`${PLAN2}/sessions/900.json`, JSON.stringify({ sessionId: 's-self', name: 'Orch: a', status: 'busy' }))
  pane.fx.files.set(`${PLAN1}/sessions/901.json`, JSON.stringify({ sessionId: 's-1', name: 'Agent: s-1', status: 'busy' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 1 · 1 worker · 30% · 3m')
})

// The words of the command line name one account, the environment another: the environment is the process's own.
test('the words name one account and the environment the other: the environment wins', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, { '901': 's-1' },
    { '900': { words: `/usr/bin/hostcli CLAUDE_CONFIG_DIR=${PLAN1}`, env: `CLAUDE_CONFIG_DIR=${PLAN2}` } })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 1 worker · 30% · 3m')
})

// The words name a directory, the environment has no such variable: the default directory, compte 1, and its own agents.
test('the words name a directory and the environment has no such variable: the default compte 1 and its agents', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {},
    { '900': { words: `/usr/bin/hostcli CLAUDE_CONFIG_DIR=${PLAN2}`, env: `HOME=${HOME}` } })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  pane.fx.files.set(`${PLAN1}/sessions/901.json`, JSON.stringify({ sessionId: 's-1', name: 'Agent: s-1', status: 'busy' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 1 · 1 worker · 30% · 3m')
})

// Only the neighbours of the name are set, toward compte 2: the exact name is absent, so the default compte 1, and no count.
test('a variable named like CLAUDE_CONFIG_DIR is not read: the neighbours alone give the default compte 1', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {},
    { '900': { words: '/usr/bin/hostcli', env: `OLD_CLAUDE_CONFIG_DIR=${PLAN2} OTHER_CONFIG_DIR=${PLAN2} HOME=${HOME}` } })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 1 · 30% · 3m')
})

// Each way `ps` can fail to read an environment draws no account, and logs it: its call rejects, it exits 1 and still prints.
test('a ps call that rejects draws no account, and the log names the session and the field', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {}, { '900': 'reject' })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
})

test('a ps call that exits 1 while printing draws no account, however much it printed', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {}, { '900': 'exit' })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
})

test('a ps call that exits 0 with nothing printed draws no account, and is not read as the default', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {}, { '900': 'silent' })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
})

// Two assignments in the environment: the last one is the process's own.
test('two assignments in the environment: the last is the process\'s own', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {},
    { '900': `CLAUDE_CONFIG_DIR=${PLAN1} CLAUDE_CONFIG_DIR=${PLAN2}` })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 30% · 3m')
})

// The same, the last one empty: the default directory, compte 1.
test('two assignments in the environment, the last empty: the default compte 1', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {},
    { '900': `CLAUDE_CONFIG_DIR=${PLAN2} CLAUDE_CONFIG_DIR= HOME=${HOME}` })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 1 · 30% · 3m')
})

// An empty value is the default directory, compte 1.
test('an empty CLAUDE_CONFIG_DIR in the environment is the default compte 1', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {}, { '900': `CLAUDE_CONFIG_DIR= HOME=${HOME}` })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 1 · 30% · 3m')
})

// `ps ww` shows the words and `ps eww` shows the words with nothing after them (an environment the system hides): not
// read as the default, but as an environment not read.
test('a ps that shows the words and no environment draws no account, and is not read as the default', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {}, { '900': { words: '/usr/bin/hostcli --name x', env: '' } })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
})

// The words of `ps ww` differ from the words `ps eww` shows (a title rewritten between the two calls): the environment is
// not cut at a place the words do not hold, and nothing is read.
test('a ps ww that does not begin the ps eww reading draws no account, and the log names the field', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, {},
    { '900': { words: `/usr/bin/hostcli CLAUDE_CONFIG_DIR=${PLAN2}`, env: `HOME=${HOME}`, ww: '/usr/bin/other-title' } })
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
})

// A process whose environment cannot be read draws no account and no count, and each gap is logged, never read as absent.
test('a process whose environment cannot be read draws no account, and the log names the session and the field', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'config', 'chain_owner') }, { '901': 's-1' }, { '900': null })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a account not read'))).toBe(true)
})

// Without a chain owner, the chain's entries count only when one owner wrote them all.
test('a row with no chain owner counts no agent of a tty whose chain names two owners, and logs it', async () => {
  const pane = fleet({ a: withoutKeys(fleetRow('Orch: a'), 'chain_owner') }, { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003', owner: 'OWNER-A' }, { tty: 'ttys003', owner: 'OWNER-B' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 30% · 3m')
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a agents not read'))).toBe(true)
})

// A remote row with neither figure: each gap is logged once, naming the machine, however often the pane draws.
test('a remote row with no account and no count logs each gap once, naming its machine, however often the pane draws', async () => {
  const pane = fleet({}, {})
  pane.fx.files.set(`${HOME}/.claude/claude-orchestrator/store/remote-rows/Orch__r`, JSON.stringify({
    name: 'Orch: r', role: 'orchestrator', context_tokens: 47000, context_percent: 30, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: AGO(), machine: 'mini',
    repo: null, prs: [], held: null,
  }))
  await pane.open()
  await pane.draw()
  await pane.draw()
  const gaps = pane.fx.written.filter(line => line.includes('fleet: Orch: r '))
  expect(gaps.filter(line => line.includes('account not read') && line.includes('mini')).length).toBe(1)
  expect(gaps.filter(line => line.includes('agents not read') && line.includes('mini')).length).toBe(1)
})

test('a remote row draws the account and the agent count its sender sent', async () => {
  const pane = fleet({}, {})
  // The row as its sender sends it, read back from the store's remote directory.
  pane.fx.files.set(`${HOME}/.claude/claude-orchestrator/store/remote-rows/Orch__r`, JSON.stringify({
    name: 'Orch: r', role: 'orchestrator', context_tokens: 47000, context_percent: 30, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: AGO(), machine: 'mini',
    repo: null, prs: [], held: null, account: 'compte 2', agents: 2,
  }))
  await pane.open()
  expect(await pane.lineOf('Orch: r')).toBe('● Orch: r · orchestrator · remote mini · compte 2 · 2 workers · 30% · 3m')
})

test('a process listing that fails draws no count and no « ? », never the count drawn before', async () => {
  const pane = fleet({ a: fleetRow('Orch: a') }, { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  expect(await pane.lineOf('Orch: a')).toContain(' · 1 worker · ')
  pane.failListing()
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 30% · 3m')
  expect(shown(await pane.draw()).some(line => line.includes('?'))).toBe(false)
  expect(pane.fx.written.some(line => line.includes('fleet: Orch: a agents not read'))).toBe(true)
})

test('at a phone\'s width the line wraps with the account and the count whole, and its rows are counted', async () => {
  const pane = fleet({ a: fleetRow('Orch: a') }, { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  await pane.open()
  const lines = shown(await pane.draw(), 40)
  expect(lines.join(' ')).toContain('compte 2 · 1 worker')
  expect(await countedRows(pane.draw, 40)).toBe(drawScreen(await pane.draw({ bodyColumns: 40 }), 38).length)
})

// --- the auditors and the coordinators beside the orchestrators ---------------------------------

const PLAN1 = [HOME, '.claude'].join('/')
const AUDIT_OWNER = 'tmux:/tmp/tmux-501/audit-a:%0'
const COORD_OWNER = 'tmux:/tmp/tmux-501/coord:%0'
// An auditor on compte 1, host on ttys010, and the pane's own coordinator on compte 2, host on ttys012: each
// row under its own role, its fill its own. The coordinator's row is the pane's session's (s-one).
const auditorRow = (over: Partial<SessionRow> = {}) =>
  fleetRow('Audit: a', { role: 'auditor', pid: '930', tty: '/dev/ttys010', config: PLAN1, chain_owner: AUDIT_OWNER, context_percent: 12, context_tokens: 38000, ...over })
const coordRow = (over: Partial<SessionRow> = {}) =>
  fleetRow('Coord: main', { role: 'coordinator', pid: '940', tty: '/dev/ttys012', chain_owner: COORD_OWNER, context_percent: 21, context_tokens: 44000, ...over })
function allRoles(agents: Record<string, string> = {}) {
  const pane = fleet({ a: fleetRow('Orch: a'), u: auditorRow(), 's-one': coordRow() }, agents)
  pane.table.set('930', 'S+ ttys010').set('940', 'S+ ttys012').set('931', 'S+ ttys011').set('941', 'S+ ttys013').set('942', 'S+ ttys014')
  return pane
}
const AUDIT_CHAIN = `${HOME}/.claude/claude-orchestrator/chains/ttys010.jsonl`
const COORD_CHAIN = `${HOME}/.claude/claude-orchestrator/chains/ttys012.jsonl`

test('an auditor and a coordinator are listed beside the orchestrators, each with its role, account and context, the pane\'s own marked', async () => {
  const pane = allRoles()
  await pane.open()
  expect(shown(await pane.draw()).filter(line => line.startsWith('●'))).toEqual([
    '● Orch: a · orchestrator · compte 2 · 30% · 3m',
    '● Coord: main · coordinator (this session) · compte 2 · 21% · 3m',
    '● Audit: a · auditor · compte 1 · 12% · 3m',
  ])
  expect(pieces(elAt(await pane.draw(), 0))).toEqual([{ text: 'Sessions', bold: true }])
  expect(pane.fx.opened).toEqual([{ id: 'supervision', title: 'Supervision · Sessions', focus: true }])
})

test('another coordinator is listed without the mark, a named session of no role too, and an implementer agent or an unnamed row is not', async () => {
  const pane = fleet({
    other: coordRow({ name: 'Coord: other', pid: '900', tty: '/dev/ttys002' }),
    g: fleetRow('Agent: belt', { role: 'worker' }),
    n: fleetRow('somebody', { role: null }),
    u: fleetRow('nobody', { role: null, name: null }),
  }, {})
  await pane.open()
  expect(shown(await pane.draw()).filter(line => line.startsWith('●'))).toEqual(['● somebody · no role · compte 2 · 30% · 3m', '● Coord: other · coordinator · compte 2 · 21% · 3m'])
})

test('each role counts its own live agents: 2 reads 2 agents, none draws no count', async () => {
  // The auditor's two readers on compte 1, the coordinator's one agent on compte 2, none of the orchestrator's.
  const pane = allRoles({ '941': 's-c' })
  for (const [pid, session] of [['931', 's-r1'], ['942', 's-r2']] as const) {
    pane.fx.files.set(`${PLAN1}/sessions/${pid}.json`, JSON.stringify({ sessionId: session, name: `Agent: ${session}`, status: 'busy' }))
  }
  pane.fx.files.set(AUDIT_CHAIN, chainOf({ tty: 'ttys011', owner: AUDIT_OWNER }, { tty: 'ttys014', owner: AUDIT_OWNER }))
  pane.fx.files.set(COORD_CHAIN, chainOf({ tty: 'ttys013', owner: COORD_OWNER }))
  await pane.open()
  expect(await pane.lineOf('Audit: a')).toBe('● Audit: a · auditor · compte 1 · 2 workers · 12% · 3m')
  expect(await pane.lineOf('Coord: main')).toBe('● Coord: main · coordinator (this session) · compte 2 · 1 worker · 21% · 3m')
  expect(await pane.lineOf('Orch: a')).toBe('● Orch: a · orchestrator · compte 2 · 30% · 3m')
})

test('only the orchestrators waiting are counted in the line that names orchestrators', async () => {
  const waiting = { waiting: 'operator' as const, waiting_since: SINCE }
  const drawn = texts(await askedTree({ u: orch('Audit: a', { role: 'auditor', ...waiting }), a: orch('Orch: a', waiting) }))
  expect(drawn).toContain('none in the pane — 1 orchestrator waits for you: ask the coordinator')
})

test('at a phone\'s width each role\'s line wraps with its role, account and count whole, and its rows are counted', async () => {
  const pane = allRoles({ '941': 's-c' })
  pane.fx.files.set(COORD_CHAIN, chainOf({ tty: 'ttys013', owner: COORD_OWNER }))
  await pane.open()
  const drawn = shown(await pane.draw(), 40).join(' ')
  for (const said of ['orchestrator · compte 2', 'auditor · compte 1', '(this session)', 'compte 2 · 1 worker', '30%', '21%', '12%']) expect(drawn).toContain(said)
  expect(await countedRows(pane.draw, 40)).toBe(drawScreen(await pane.draw({ bodyColumns: 40 }), 38).length)
})

test('a coordinator that starts again keeps the remote rows and sends nothing to another machine', async () => {
  const fx = coordinatorSession()
  const store = `${HOME}/.claude/claude-orchestrator/store`
  const rowFile = `${store}/remote-rows/Orch__far`
  const kept = JSON.stringify({
    name: 'Orch: far', role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 100, waiting: null, blocks: null,
    waiting_since: null, updated_at: new Date().toISOString(), machine: 'IznoServer', repo: null, prs: [], held: null, account: null, agents: null,
  }) + '\n'
  fx.files.set(rowFile, kept)
  fx.files.set(`${store}/remote-senders/Orch__far`, JSON.stringify({ name: 'Orch: far', from: 'bridge:session_02Xy', at: new Date().toISOString() }) + '\n')
  fx.files.set(`${store}/remote-senders/Orch__old`, JSON.stringify({ name: 'Orch: old', from: 'bridge:session_03Old', at: '2026-01-01T00:00:00Z' }) + '\n')
  const sent: { to: unknown; text: string }[] = []
  fx.dollar.session.send = async (args: { to: unknown; text: string }) => {
    sent.push(args)
    return { isDelivered: true }
  }
  forgetViews()
  mounted(registerSupervision)
  await mounted(registerWake).handlers['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  // The pull reads every machine: no remote orchestrator is told the coordinator is there.
  expect(sent).toEqual([])
  expect(fx.files.get(rowFile)).toBe(kept)
  for (const timer of fx.later.filter(t => t.ms === 30000 && !t.cancelled)) await timer.fn()
  expect(sent).toEqual([])
  forgetViews()
})

// The coordinator's wake over a remote machine whose ssh answers: `hostname -s` through `dest` prints
// IznoServer, the listing of its home servers prints `homes`. Each such run is in `asked`.
function wakeOverSsh(dest: string, homes: string) {
  forgetViews()
  mounted(registerSupervision)
  const waking = mounted(registerWake).handlers
  const fx = coordinatorSession()
  const asked: string[] = []
  const run = fx.dollar.process.run
  Object.assign(fx.dollar.process, {
    run: (argv: readonly string[], options?: unknown) => {
      if (argv[0] === '/usr/bin/ssh' && argv.at(-2) === dest && argv.at(-1) === 'hostname -s') {
        asked.push('probe')
        return Promise.resolve({ exitCode: 0, stdout: 'IznoServer\n', stderr: '' })
      }
      if (argv[0] === '/usr/bin/ssh' && argv.at(-2) === dest && argv.at(-1)!.includes("-name 'orch-*'")) {
        asked.push('listing')
        return Promise.resolve({ exitCode: 0, stdout: homes, stderr: '' })
      }
      return (run as (a: readonly string[], o?: unknown) => Promise<unknown>)(argv, options)
    },
  })
  const tick = async () => {
    await waking['session.start'](fx.dollar, startEvent, (x: unknown) => x)
    const timer = fx.later.filter(t => t.ms === 30000 && !t.cancelled).at(-1)
    expect(timer).toBeDefined()
    await timer!.fn()
  }
  return { fx, asked, tick, opened: () => fx.ran.filter(line => line.startsWith('osascript -e ')).length }
}

test('the coordinator\'s wake maps a machine alone: the ssh alias of its name probed, written in the file, its home servers listed, the view opened', async () => {
  const wake = wakeOverSsh('izno', 'orch-0a0b0c0d\n')
  const state = `${HOME}/.claude/claude-orchestrator`
  wake.fx.files.set(`${HOME}/.ssh/config`, 'Host izno\n  User izno\n')
  wake.fx.files.set(`${state}/store/remote-rows/Orch__far`, JSON.stringify({
    name: 'Orch: far', role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 100, waiting: null, blocks: null,
    waiting_since: null, updated_at: new Date().toISOString(), machine: 'IznoServer', repo: null, prs: [], held: null, account: null, agents: null,
  }) + '\n')
  await wake.tick()
  expect(wake.asked).toEqual(['probe', 'listing'])
  expect(JSON.parse(wake.fx.files.get(`${state}/remote-machines.json`)!)).toEqual({ version: 1, machines: { iznoserver: 'izno' } })
  expect(wake.opened()).toBe(1)
  forgetViews()
})

test('the coordinator\'s wake opens the view of a mapped machine\'s home server that no row names', async () => {
  const wake = wakeOverSsh('izno', 'orch-0a0b0c0d\n')
  wake.fx.files.set(`${HOME}/.claude/claude-orchestrator/remote-machines.json`, JSON.stringify({ version: 1, machines: { iznoserver: 'izno' } }))
  await wake.tick()
  expect(wake.asked).toEqual(['listing'])
  expect(wake.fx.ran.some(line => line.includes('tmux -L orch-0a0b0c0d has-session -t home'))).toBe(true)
  expect(wake.opened()).toBe(1)
  forgetViews()
})

test('the coordinator\'s wake opens a remote orchestrator\'s view once, and a sync that throws still arms the next wake', async () => {
  mounted(registerSupervision)
  const waking = mounted(registerWake).handlers
  const fx = coordinatorSession()
  const state = `${HOME}/.claude/claude-orchestrator`
  fx.files.set(`${state}/remote-machines.json`, JSON.stringify({ version: 1, machines: { iznoserver: 'izno' } }))
  fx.files.set(`${state}/store/remote-rows/Orch__far`, JSON.stringify({
    name: 'Orch: far', role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 100, waiting: null, blocks: null,
    waiting_since: null, updated_at: new Date().toISOString(), machine: 'IznoServer', repo: null, prs: [], held: null, account: null, agents: null, home: 'orch-0a0b0c0d',
  }) + '\n')
  await waking['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  const fired = new Set<object>()
  const tick = async () => {
    const timer = fx.later.filter(t => t.ms === 30000 && !t.cancelled && !fired.has(t)).at(-1)
    expect(timer).toBeDefined()
    fired.add(timer!)
    await timer!.fn()
  }
  const opened = () => fx.ran.filter(line => line.startsWith('osascript -e ')).length
  await tick()
  expect(opened()).toBe(1)
  expect(fx.ran.some(line => line.includes('tmux -L orch-0a0b0c0d has-session -t home'))).toBe(true)
  // The next tick keeps the module's memory: the opening is within its bound, not made again.
  await tick()
  expect(opened()).toBe(1)
  const read = fx.dollar.fs.read
  Object.assign(fx.dollar.fs, {
    read: (p: string) => {
      if (p.endsWith('/remote-machines.json')) throw new Error('the disk is gone')
      return read(p)
    },
  })
  await tick()
  expect(fx.written.some(line => line.includes('the disk is gone'))).toBe(true)
  expect(fx.later.filter(t => t.ms === 30000 && !t.cancelled && !fired.has(t)).length).toBe(1)
})

// Row 582: an orchestrator on another account reaches no session here; the coordinator's wake
// reads its machine's round over the ssh of the views, and its open question enters the round here.
test('the coordinator\'s wake reads a mapped machine\'s round over ssh: a question asked there enters the round here', async () => {
  forgetViews()
  forgetPulls()
  mounted(registerSupervision)
  const waking = mounted(registerWake).handlers
  const fx = coordinatorSession()
  const state = `${HOME}/.claude/claude-orchestrator`
  fx.files.set(`${state}/remote-machines.json`, JSON.stringify({ version: 1, machines: { iznoserver: 'izno' } }))
  const id = 'q-far-aaa-mx000000-0000'
  const owned = {
    v: 2, id, sender: { session: 's-far', name: 'Orch: far', role: 'orchestrator', machine: 'IznoServer' }, subject: 'merge order',
    context: 'Two pull requests touch one file.', ask: 'Which merges first?', choices: [{ letter: 'A', text: 'one' }, { letter: 'B', text: 'two' }],
    recommended: 'A', why: 'no rebase', blocks: 'acme/app#1', status: 'open', at: new Date().toISOString(), answer: null, seq: 1,
    replica: { seq: 1, state: 'failed', attempts: 3, at: new Date().toISOString(), reason: 'No agent named', unreached: true },
  }
  const run = fx.dollar.process.run
  Object.assign(fx.dollar.process, {
    run: (argv: readonly string[], options?: { stdin?: string }) => argv[0] === '/usr/bin/ssh' && argv.at(-2) === 'izno' && options?.stdin === PULL_COMMAND
      ? Promise.resolve({ exitCode: 0, stdout: `@root /srv/owner/.claude/claude-orchestrator\n${JSON.stringify(owned)}\n`, stderr: '' })
      : (run as (a: readonly string[], o?: unknown) => Promise<unknown>)(argv, options),
  })
  await waking['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  const timer = fx.later.filter(t => t.ms === 30000 && !t.cancelled).at(-1)
  await timer!.fn()
  const replica = JSON.parse(fx.files.get(`${state}/round/${id}.json`) ?? 'null')
  expect(replica).toMatchObject({ id, status: 'open', seq: 1, origin: { machine: 'IznoServer', address: 'ssh:iznoserver' } })
  expect(replica.replica).toBeUndefined()
  forgetViews()
  forgetPulls()
})

test('a pull that never answers holds the wake no longer than its bound: the wake says so and arms the next one, which starts no second pull', async () => {
  const waking = mounted(registerWake).handlers
  // The wake is the module's one chain: the one an earlier spec left armed ends first.
  const endWake = () => mounted(registerSupervision).handlers['session.end'](coordinatorSession().dollar, endEvent, (x: unknown) => x)
  await endWake()
  forgetViews()
  forgetPulls()
  const fx = coordinatorSession()
  fx.files.set(`${HOME}/.claude/claude-orchestrator/remote-machines.json`, JSON.stringify({ version: 1, machines: { iznoserver: 'izno' } }))
  const hung: (() => void)[] = []
  const run = fx.dollar.process.run
  Object.assign(fx.dollar.process, {
    run: (argv: readonly string[], options?: { stdin?: string }) => argv[0] === '/usr/bin/ssh' && options?.stdin === PULL_COMMAND
      ? new Promise(resolve => { hung.push(() => resolve({ exitCode: 255, stdout: '', stderr: 'released' })) })
      : (run as (a: readonly string[], o?: unknown) => Promise<unknown>)(argv, options),
  })
  await waking['session.start'](fx.dollar, startEvent, (x: unknown) => x)
  const wakes = () => fx.later.filter(t => t.ms === 30000 && !t.cancelled)
  // The deadline runs on the global timer: its bound, and no other delay, is made short here.
  const real = globalThis.setTimeout
  globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === PULL_BOUND_MS ? 1 : ms)) as typeof globalThis.setTimeout
  const wake = () => Promise.race([
    Promise.resolve(wakes().at(-1)!.fn()).then(() => 'ended'),
    new Promise(resolve => { real(() => resolve('held'), 1000) }),
  ])
  try {
    const armed = wakes().length
    expect(await wake()).toBe('ended')
    expect(logged(fx, `round pull: did not finish within ${PULL_BOUND_MS} ms`)).toBe(true)
    expect(wakes().length).toBe(armed + 1)
    expect(await wake()).toBe('ended')
    expect(hung.length).toBe(1)
  } finally {
    globalThis.setTimeout = real
    for (const release of hung) release()
    await endWake()
    forgetViews()
    forgetPulls()
  }
})

// --- what stops the work unseen --------------------------------------------------------------

test('a question written in prose, and what an orchestration waits on while nobody works, are drawn in the pane', async () => {
  const chains: Partial<Record<keyof Events, Call[]>> = {}
  for (const hook of capture((on: On<Host<Noun>>) => {
    registerSupervision(on)
    registerWaitDeadline(on)
    registerProse(on)
  })) (chains[hook.event] ??= []).push(callOf(hook))
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  fx.env['ITERM_SESSION_ID'] = 'w0t1p0:OWNER-1'
  fx.files.set(`${SESSIONS}/s-one`, JSON.stringify(row({ role: 'orchestrator', name: 'Orch: phase-3' })) + '\n')
  fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys001.jsonl`, JSON.stringify({ tab_id: 't-9', tty: '/dev/ttys009', owner: 'OWNER-1' }) + '\n')
  // An agent idle with a command running, as the host records it.
  fx.files.set(`${HOME}/.claude/sessions/777.json`, JSON.stringify({ sessionId: 's-agent', name: 'Work: guard', status: 'shell' }))
  fx.files.set(`${SESSIONS}/s-agent`, JSON.stringify(row({ name: 'Work: guard' })) + '\n')
  fx.files.set(SESSIONS.replace('/sessions', '/shown/s-agent'), JSON.stringify({ awaits: { since: '2026-12-02T15:26:00.000Z', on: 'Run the whole suite', until: null } }) + '\n')
  await drive(chains, 'turn.start', fx.dollar, { turnId: 't' })
  await drive(chains, 'classic.Stop', fx.dollar, { background_tasks: [{ type: 'shell', status: 'running', command: 'gh run watch 12', description: 'Watch the CI run' }], session_crons: [] })
  const answer = 'Tu m\'as écrit « tu vois ce que je tape ? » ce matin.\n\nUne question pour confirmer : le terminal est-il bien celui du bureau ?'
  await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, answer })
  const { handlers } = mounted(registerSupervision)
  await handlers['command.run'](fx.dollar, supervisionRun)
  // The same pane draws: `handlers` holds the module memory its command opened.
  const drawn = JSON.stringify(await handlers['ui.render'](fx.dollar, renderEvent, (x: unknown) => ({ passed: x })))
  const asked = JSON.stringify(await handlers['ui.render'](fx.dollar, askedEvent, (x: unknown) => ({ passed: x })))
  expect(asked).toContain('onglet Orch: phase-3')
  expect(asked).toContain('Une question pour confirmer : le terminal est-il bien celui du bureau ?')
  expect(asked).not.toContain('tu vois ce que je tape')
  expect(drawn).toContain('Nobody works — waiting on:')
  expect(drawn).toContain('Orch: phase-3 · Watch the CI run · no end announced')
  expect(drawn).toContain('Work: guard · Run the whole suite · no end announced')
})

test('a question the session quotes back, in « » or a quoted line, is not one it asks', () => {
  expect(proseQuestions('Vous m\'aviez demandé : « est-ce que ça\nmarche vraiment ? » ; oui.\n> et celui-là, tu le vois ?')).toEqual([])
  expect(proseQuestions('**Question :** voulez-vous que je relance ?')).toEqual(['Question : voulez-vous que je relance ?'])
})

test('a need addressed to the operator, or opening a list, is read wherever the answer puts it', () => {
  expect(proseNeeds('Pour lire l\'essai, **il me faut** la position de votre ceinture.\n\nJe surveille la CI.')).toEqual(['Pour lire l\'essai, il me faut la position de votre ceinture.'])
  expect(proseNeeds('Il me manque deux choses :\n\n1. la position ;\n2. l\'étape debout.\n\nJe reprends ensuite.')).toEqual(['Il me manque deux choses : la position ; l\'étape debout.'])
  for (const one of ['J\'ai encore besoin de ce que vous voyez sur la ceinture.', 'Il me faudrait ton accord.', 'I still need your APK.', 'I need the two photos from you.',
    'I am waiting on you for the labels.', 'Il manque toujours trois éléments de votre part.', 'Ce qui me manque : qu\'as-tu fait ?']) {
    expect(proseNeeds(one)).toEqual([one])
  }
})

test('a need the session narrates for itself, quoted, reported of another or denied is none', () => {
  for (const none of [
    // Seen on real turn ends: its own work, or a limit of its own, addressed to nobody.
    'Il me manque les trois lectures en cours avant d\'écrire le rapport.', 'Il me faudra ensuite relancer un agent.',
    'Il me manque une preuve directe : mon accès ne permet pas de lire le journal.', 'Il me faut les prêtes et les têtes.',
    'Vous m\'aviez écrit : « il me manque votre câble ».', '> il me manque votre câble', '| Work: p1 | il me manque votre câble |', '```\nil me manque votre câble\n```',
    'Le worker signale qu\'il lui manque votre accès.', 'Il ne me manque rien de votre côté.', 'Il ne me faut plus rien de vous.', 'Je n\'ai pas besoin de vous.',
    'Il manque toujours des preuves pour la ligne 960.', 'Il manque la relecture, rien à faire de votre part.', 'J\'attends votre merge de infra#195.', 'The worker says it is waiting on the CI.',
  ]) expect(proseNeeds(none)).toEqual([])
})

test('a need a stored question carries, or one restating a question of the session, is none', () => {
  const need = 'Il me manque toujours votre photo du câblage.'
  expect(proseNeeds(need, [need])).toEqual([])
  expect(proseNeeds(need, [], ['Peux-tu envoyer la photo du câblage ?'])).toEqual([])
  expect(proseNeeds(need, ['Which one?'], ['Quel poste utilise Arthur ?'])).toEqual([need])
})

test('a short question is one, though a stored question holds its words', () => {
  for (const short of ['Voulez-vous continuer ?', 'Tu confirmes ?', 'On merge ?']) {
    expect(proseQuestions(`Le build est vert. ${short}`, ['On merge infra#195 maintenant ?'])).toEqual([short])
  }
  // The block of a question stored with `ask` is still not one the answer asks.
  expect(proseQuestions('_Question_ : On merge ?', ['Le build est vert. On merge ?'])).toEqual([])
})

// Row 881: Orch: TorrentMate asked with `ask`, then closed a later turn on its question reworded, raised as not asked.
const TM_ASK = 'Puis-je allumer le client qBittorrent sur tm-design, sachant qu\'il téléchargera réellement ce qui est suivi en dev ?'
const TM_RESTATED = 'Ma question précédente reste ouverte : puis-je allumer qBittorrent sur tm-design, sachant qu\'il téléchargera réellement ce qui est suivi en dev ?'

test('a question of the session restated in other words is not raised; a new one of the same session still is', () => {
  const answer = `Je surveille la CI.\n\n${TM_RESTATED} Je recommande B.`
  expect(proseQuestions(answer, [TM_ASK])).toEqual([TM_RESTATED])
  expect(proseQuestions(answer, [TM_ASK], [TM_ASK])).toEqual([])
  // Seen 2026-12-10 on mini-tech2: a question never asked, beside the session's earlier one.
  const fresh = 'Je l\'ouvre en PR en brouillon sur `geonative-api` ?'
  expect(proseQuestions(`Le correctif tient en 2 lignes.\n\n${fresh}`, [], ['Comment j\'améliore ggf pour faire descendre ce patch ?'])).toEqual(['Je l\'ouvre en PR en brouillon sur … ?'])
  // One word in common is no restatement, though it is all a short question holds.
  expect(proseQuestions('Le build est vert. On merge infra#196 ?', [], ['On merge ?'])).toEqual(['On merge infra#196 ?'])
})

test('a notice restating a question of the session leaves at its turn end, and when its answer reaches the session', async () => {
  const restating = async (event: 'turn.complete' | 'prompt.submit', status: string): Promise<string[]> => {
    const chains = composedChains()
    const fx = fakeDollar({ launchName: 'Orch: TorrentMate' })
    const file = SESSIONS.replace('/sessions', '/shown/s-one')
    const asked = askedObject('s-one', 'Orch: TorrentMate', '2026-12-10T13:31:35.632Z', { ask: TM_ASK, status, ...(status === 'answered' ? { answer: { text: 'A', by: 'pane', at: '2026-12-10T14:05:39.098Z', settler: 'Coord: general' } } : {}) })
    fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
    fx.files.set(file, JSON.stringify({ prose: [{ at: '2026-12-10T13:37:17.845Z', text: TM_RESTATED }, { at: '2026-12-10T13:38:00.000Z', text: 'Puis-je arrêter le serveur oublié ?' }] }) + '\n')
    if (event === 'turn.complete') {
      await drive(chains, 'turn.start', fx.dollar, { turnId: 't', text: '' })
      await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, answer: 'Fait.' })
    } else {
      // The module's message telling the session his answer given in the pane: a prompt he did not type.
      await drive(chains, 'prompt.submit', fx.dollar, { text: '[module] The operator answered your question', origin: { kind: 'plugin' } })
    }
    return JSON.parse(String(fx.files.get(file))).prose.map((one: { text: string }) => one.text)
  }
  expect(await restating('turn.complete', 'open')).toEqual(['Puis-je arrêter le serveur oublié ?'])
  expect(await restating('prompt.submit', 'answered')).toEqual(['Puis-je arrêter le serveur oublié ?'])
})

test('a coordinator recalling an open question of the session that asked it raises no notice', async () => {
  const chains = composedChains()
  const fx = fakeDollar({ launchName: 'Coord: general' })
  const asked = askedObject('s-two', 'Orch: TorrentMate', '2026-12-10T13:31:35.632Z', { ask: TM_ASK })
  fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
  await drive(chains, 'turn.start', fx.dollar, { turnId: 't', text: '' })
  await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, answer: 'J\'attends ta réponse à Orch: TorrentMate : puis-je allumer le client qBittorrent sur tm-design ?\n' })
  expect(JSON.parse(String(fx.files.get(SESSIONS.replace('/sessions', '/shown/s-one')) ?? '{}')).prose).toBeUndefined()
})

test('the last paragraph of an answer asks the operator, and so does a question of an earlier one that addresses him; any other one above reports', () => {
  expect(proseQuestions('Voulez-vous continuer ? Je lance sinon.')).toEqual(['Voulez-vous continuer ?'])
  expect(proseQuestions('Le worker demande est-ce qu\'il le montre avant son premier tour ? Il attend.\n\nJe tranche.')).toEqual([])
  expect(proseQuestions('Le build est vert.\n\nVoulez-vous continuer ? On merge ?')).toEqual(['Voulez-vous continuer ?', 'On merge ?'])
  // Seen on real turn ends of 2026-12-16 and 2026-12-21.
  expect(proseQuestions('Avez-vous un PICkit ?\n\nJ\'ai dû ajouter NPB2 à la liste pour lui envoyer la commande.')).toEqual(['Avez-vous un PICkit ?'])
  expect(proseQuestions('Le worker m\'a laissé une question : fallait-il fermer quand même l\'ancienne session ?\n\nJ\'ai prévenu Orch: geo-git-flow du numéro de PR.')).toEqual([])
  expect(proseQuestions('Tu veux que je relance ?\n\nTu veux que je relance ?')).toEqual(['Tu veux que je relance ?'])
})

test('a blank line inside a fenced block cuts no paragraph: the code under it is not the session\'s words', () => {
  // The block closes the answer, or sits above its last paragraph and holds a word that addresses him.
  expect(proseQuestions('Le correctif :\n\n```ts\nconst at = now()\n\nconst mode = dry ? plan : run\n```')).toEqual([])
  expect(proseQuestions('Le script :\n\n~~~sh\nset -e\n\ntest -n $you ?\n~~~\n\nJe surveille la CI.')).toEqual([])
  // A question in prose beside such a block is still one, where it was one before.
  expect(proseQuestions('Le script :\n\n```sh\nset -e\n\nnpm test\n```\n\nJe le lance ?')).toEqual(['Je le lance ?'])
  expect(proseQuestions('Voulez-vous ce script ?\n\n```sh\nset -e\n\nnpm test\n```')).toEqual(['Voulez-vous ce script ?'])
  // A block stays a paragraph of its own: a question above it that does not address him still reports.
  expect(proseQuestions('Pourquoi la suite cassait ?\n\n```\ntrace\n\nat line 3\n```')).toEqual([])
})

test('only a fenced block that closes is taken out before the cut: a fence that pairs with nothing hides no question under it', () => {
  const asked = ['Je l\'envoie ?']
  for (const above of [
    // A fence of four marks, alone or around one of three (a brief quoted whole), and one closed by a longer fence.
    'Le brief :\n\n````md\nFais ceci.\n````', 'Le brief :\n\n````md\nLance :\n\n```sh\nnpm test\n```\n\nFin.\n````', 'Le brief :\n\n~~~~\ntexte\n~~~~',
    'Code :\n\n```\nx\n````',
    // No block at all, or one that never closes: a closing fence followed by words, three marks in a line, a fence under a list mark.
    '```\nx\n``` (fin)', '```npm test``` lance la suite.', '- ```sh\n  npm test\n  ```', 'Le diff :\n\n```diff\n- a\n+ b',
  ]) expect(proseQuestions(`${above}\n\nJe l'envoie ?`)).toEqual(asked)
  // A block under a list mark closes like any other: the fence that ends it opens nothing with the next block's.
  expect(proseQuestions('- ```sh\n  npm test\n  ```\n\nTu veux que je le lance ?\n\n```\nfin\n```')).toEqual(['Tu veux que je le lance ?'])
  // The code of a block of four marks, a blank line in it, is still no question.
  expect(proseQuestions('Le brief :\n\n````md\nLance :\n\n```sh\ntest -n $you ?\n```\n````\n\nJe surveille la CI.')).toEqual([])
})

test('what it asks him to tell it, with no « ? », is a need wherever the answer puts it; quoted or reported, it is none', () => {
  // Seen on real turn ends of 2026-12-16 to 2026-12-21.
  for (const one of ['Dites-moi si vous avez ce matériel sous la main.', 'Dites-moi lesquelles.', 'Si vous la voyez communiquer quelque part, dites-moi où et à quelle heure.',
    'Je ne les ai pas relancés : dis-moi si tu veux que je le fasse.', 'À vous de dire si elles entrent avant la coupe vers staging.', 'Tell me which one to keep.', 'Let me know when the device is on its charger.']) {
    expect(proseNeeds(`${one}\n\nJe surveille la CI.`)).toEqual([one])
  }
  for (const none of ['Vous m\'aviez écrit : « dites-moi lesquelles ».', '> dites-moi lesquelles', 'Le worker demande `dis-moi laquelle`.', 'Je vous redis moins de détails.', 'Tell me nothing would be odd.']) {
    expect(proseNeeds(none)).toEqual([])
  }
})

test('a worker\'s prose question never reaches the operator\'s pane', async () => {
  const raised = async (launchName: string): Promise<unknown> => {
    const chains = composedChains()
    const fx = fakeDollar({ launchName })
    const file = SESSIONS.replace('/sessions', '/shown/s-one')
    await drive(chains, 'turn.start', fx.dollar, { turnId: 't', text: '' })
    await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, answer: 'Puis-je éditer les assertions ?' })
    return JSON.parse(String(fx.files.get(file) ?? '{}')).prose
  }
  expect(await raised('Work: leak')).toBeUndefined()
  expect(await raised('Orch: phase-3')).toEqual([expect.objectContaining({ text: 'Puis-je éditer les assertions ?' })])
})

test('a need stated with no question open reaches the pane, and none while one is', async () => {
  const raised = async (status: string | null): Promise<string[] | undefined> => {
    const chains = composedChains()
    const fx = fakeDollar({ launchName: 'Orch: phase-3' })
    const file = SESSIONS.replace('/sessions', '/shown/s-one')
    if (status !== null) {
      const asked = askedObject('s-one', 'Orch: phase-3', '2026-12-10T13:31:35.632Z', { ask: 'Which one?', status })
      fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
    }
    await drive(chains, 'turn.start', fx.dollar, { turnId: 't', text: '' })
    await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, answer: 'Il me manque ta photo du câblage.' })
    return JSON.parse(String(fx.files.get(file) ?? '{}')).prose?.map((one: { text: string }) => one.text)
  }
  expect(await raised(null)).toEqual(['Il me manque ta photo du câblage.'])
  expect(await raised('open')).toBeUndefined()
})

test('a turn end that runs after the next turn started notes no wait, and still replaces what its own ask replaced', async () => {
  const chains = composedChains()
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  const file = SESSIONS.replace('/sessions', '/shown/s-one')
  fx.files.set(file, JSON.stringify({ prose: [{ at: '2026-12-02T10:00:00.000Z', text: 'Une première question ?' }] }) + '\n')
  await drive(chains, 'turn.start', fx.dollar, { turnId: 'first', text: '' })
  askedInTurn('q-1')
  // A message queued for the session: its turn starts while the end of the first still runs.
  await drive(chains, 'turn.start', fx.dollar, { turnId: 'queued', text: '' })
  await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, turnId: 'first', answer: 'Fait.' })
  const held = JSON.parse(String(fx.files.get(file)))
  expect(held.awaits ?? null).toBeNull()
  expect(held.prose).toEqual([])
})

// 2026-12-28: an orchestrator opened again on an expired login ended its four turns on it, and its line said that
// no session said what would wake it.
test('a turn the host ended on an error leaves what it failed on, and a turn answered next takes it away', async () => {
  const chains = composedChains()
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  const file = SESSIONS.replace('/sessions', '/shown/s-one')
  const ends = async (turnId: string, end: Record<string, unknown>) => {
    await drive(chains, 'turn.start', fx.dollar, { turnId, text: '' })
    await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, turnId, ...end })
    return JSON.parse(String(fx.files.get(file))).awaits
  }
  const failed = await ends('first', { answer: 'Login expired · Please run /login', reason: 'error' })
  expect(failed).toMatchObject({ on: 'its last turn failed: Login expired · Please run /login', until: null })
  expect(standstillLines({ name: 'Orch: phase-3', waiting: null, awaits: failed } as SessionRow, [])?.[0]).toMatch(/^Orch: phase-3 · its last turn failed: Login expired · Please run \/login · no end announced, since /)
  expect((await ends('second', { answer: '', reason: 'error' })).on).toBe('its last turn failed: an API error')
  expect((await ends('third', { answer: 'Fait.' })).on).toBeNull()
})

test('a question taken out of the answer after a stop the gate refused is no notice; one the answer still holds is', async () => {
  const chains = composedChains()
  const fx = fakeDollar({ launchName: 'Orch: phase-3' })
  const file = SESSIONS.replace('/sessions', '/shown/s-one')
  const noted = (): string[] => (JSON.parse(String(fx.files.get(file) ?? '{}')).prose ?? []).map((one: { text: string }) => one.text)
  await drive(chains, 'turn.start', fx.dollar, { turnId: 'first', text: '' })
  // The stop is refused: the turn goes on, and the session takes its sentences out of the answer.
  await drive(chains, 'classic.Stop', fx.dollar, { last_assistant_message: 'Le build est vert. Voulez-vous continuer ?\nOn merge ?' })
  await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, turnId: 'first', answer: 'Attente déclarée.' })
  expect(noted()).toEqual([])
  // A turn whose answer still asks after the refusal is noted.
  await drive(chains, 'turn.start', fx.dollar, { turnId: 'second', text: '' })
  await drive(chains, 'classic.Stop', fx.dollar, { last_assistant_message: 'Le build est vert. Voulez-vous continuer ?' })
  await drive(chains, 'turn.complete', fx.dollar, { ...firstTurn, turnId: 'second', answer: 'Le build est vert. Voulez-vous continuer ?' })
  expect(noted()).toEqual(['Voulez-vous continuer ?'])
})

test('a coordinator\'s pane draws an auditor\'s prose question, and what an orchestration waits on while nobody works', async () => {
  const pane = fleet({ a: fleetRow('Orch: a'), u: orch('Audit: a', { role: 'auditor' }), 's-1': row({ name: 'Agent: s-1' }) }, { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  // The agent is idle with a command running.
  pane.fx.files.set(`${PLAN2}/sessions/901.json`, JSON.stringify({ sessionId: 's-1', name: 'Agent: s-1', status: 'shell' }))
  const store = SESSIONS.replace('/sessions', '/shown')
  const since = '2026-12-02T15:26:00.000Z'
  pane.fx.files.set(`${store}/a`, JSON.stringify({ awaits: { since, on: 'Watch the CI run', until: null } }) + '\n')
  pane.fx.files.set(`${store}/s-1`, JSON.stringify({ awaits: { since, on: 'Run the whole suite', until: null } }) + '\n')
  pane.fx.files.set(`${store}/u`, JSON.stringify({ prose: [{ at: since, text: 'Le terminal est-il celui du bureau ?' }] }) + '\n')
  await pane.open()
  const drawn = shown(await pane.draw()).join('\n')
  const asked = shown(await pane.drawAsked()).join('\n')
  expect(asked).toContain('Not asked with ask — answer in the tab of Audit: a')
  expect(asked).toContain('Le terminal est-il celui du bureau ?')
  expect(drawn).toContain('Nobody works — waiting on:')
  expect(drawn).toContain('Orch: a · Watch the CI run · no end announced')
  expect(drawn).toContain('Agent: s-1 · Run the whole suite · no end announced')
})

test('a coordinator\'s « Questions » tab lists the question a session asks in a dialog of its tab, once, and no other dialog', async () => {
  const pane = fleet({ a: fleetRow('Orch: a'), u: orch('Audit: a', { role: 'auditor' }) }, {})
  const waits = SESSIONS.replace('/sessions', '/waits')
  const wait = (name: string, call: string) => JSON.stringify({ name, pid: null, waiting: 'operator', blocks: `permission dialog: ${call}`, waiting_since: '2026-12-02T15:26:00.000Z' })
  pane.fx.files.set(`${waits}/a`, wait('Orch: a', 'AskUserQuestion Which page goes first?'))
  pane.fx.files.set(`${waits}/u`, wait('Audit: a', 'Bash ls'))
  await pane.open()
  const asked = shown(await pane.drawAsked()).join('\n')
  expect(asked).toContain('Asked in a dialog — answer in the tab of Orch: a')
  expect(asked).toContain('Which page goes first?')
  expect(asked).not.toContain('waits for you')
  expect(asked).not.toContain('Bash ls')
})

// Row 722: after row 704 a remote orchestrator's own prose and wait reached the pane, its workers' did not.
test('a coordinator\'s pane draws the workers of an orchestrator on another machine: the one on a permission dialog, its question in prose and what it waits on', async () => {
  const pane = fleet({}, {})
  const store = `${HOME}/.claude/claude-orchestrator/store`
  const since = '2026-12-02T15:26:00.000Z'
  pane.fx.files.set(`${store}/remote-rows/Orch__r`, JSON.stringify({
    name: 'Orch: r', role: 'orchestrator', context_tokens: 47000, context_percent: 30, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: AGO(), machine: 'mini',
    repo: null, prs: [], held: null, account: 'compte 2', agents: 3,
  }))
  pane.fx.files.set(`${store}/remote-shown/Orch__r`, JSON.stringify({ awaits: { since, on: 'Watch the CI run', until: null } }) + '\n')
  pane.fx.files.set(`${store}/remote-workers/Orch__r`, JSON.stringify({ workers: [
    { name: 'Impl: stuck', wait: { since, blocks: 'permission dialog: Bash ls' } },
    { name: 'Impl: asks', prose: [{ at: since, text: 'Which branch should I rebase on ?' }] },
    { name: 'Impl: idle', awaits: { since, on: 'Run the whole suite', until: null } },
  ] }) + '\n')
  await pane.open()
  const drawn = shown(await pane.draw()).join('\n')
  const asked = shown(await pane.drawAsked()).join('\n')
  // The worker on the dialog is a block of its own, as a local one is, on its machine.
  expect(drawn).toContain('● Impl: stuck · worker · remote mini · compte 2')
  // And it is one of the sessions that wait for the operator, as a local worker on a dialog is.
  expect(asked).toContain('none in the pane — 1 session waits for you: ask the coordinator')
  expect(asked).toContain('Not asked with ask — answer in the tab of Impl: asks on mini')
  expect(asked).toContain('Which branch should I rebase on ?')
  expect(drawn).toContain('Nobody works — waiting on:')
  expect(drawn).toContain('Orch: r · Watch the CI run · no end announced')
  expect(drawn).toContain('Impl: stuck · waiting for the operator since')
  expect(drawn).toContain('— blocks: permission dialog: Bash ls')
  expect(drawn).toContain('Impl: idle · Run the whole suite · no end announced')
  // A worker with nothing but a question or a wait is no block of its own.
  expect(drawn).not.toContain('● Impl: idle')
  expect(drawn).not.toContain('● Impl: asks')
})

test('a coordinator\'s pane says a worker on a permission dialog in what its orchestration waits on', async () => {
  const pane = fleet({ a: fleetRow('Orch: a'), 's-1': row({ name: 'Agent: s-1' }) }, { '901': 's-1' })
  pane.fx.files.set(CHAIN, chainOf({ tty: 'ttys003' }))
  pane.fx.files.set(`${PLAN2}/sessions/901.json`, JSON.stringify({ sessionId: 's-1', name: 'Agent: s-1', status: 'shell' }))
  const since = '2026-12-02T15:26:00.000Z'
  pane.fx.files.set(`${SESSIONS.replace('/sessions', '/shown')}/a`, JSON.stringify({ awaits: { since, on: 'Watch the CI run', until: null } }) + '\n')
  pane.fx.files.set(`${SESSIONS.replace('/sessions', '/waits')}/s-1`, JSON.stringify({ name: 'Agent: s-1', pid: '901', waiting: 'operator', waiting_since: since, blocks: 'permission dialog: Bash ls', relayed: null }) + '\n')
  await pane.open()
  const drawn = shown(await pane.draw()).join('\n')
  expect(drawn).toContain('Nobody works — waiting on:')
  expect(drawn).toContain('Agent: s-1 · waiting for the operator since')
  expect(drawn).toContain('— blocks: permission dialog: Bash ls')
})
