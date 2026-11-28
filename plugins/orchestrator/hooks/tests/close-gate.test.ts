// hooks/tests/close-gate.test.ts
// The close gate in the session a close is asked of (his order of 2026-11-28): (a) three minutes
// since his last prompt and an empty box, a dictation's words in it included; (b) « succession
// engagée » shown; (c) a minute: « vas-y » goes, « patiente » or another prompt goes back to (a),
// silence goes.
import { expect, test } from 'claude-code/testing'
import type { Reply } from 'claude-code/testing'
import { capture, hookOf, hostOf, type CapturedOn } from '../../core/capture.ts'
import type { Events, Host, Noun } from '../../core/host.ts'
import {
  CLOSE_GATE_GO_MARGIN_MS, CLOSE_GATE_NOTICE_MS, CLOSE_GATE_QUIET_MS, CLOSE_GATE_TICK_MS, gateAskPath, gateHerePath, gateStatePath, parseGateState, type GateState,
} from '../../core/close-gate.ts'
import { answerContext, draftOf, look, NOTICE_TEXT, register, stepGate, type GateFacts } from '../close-gate.ts'
import { register as root } from '../register.ts'

type World = Host<Noun>
const SID = 's-coord'
const ASK_AT = '2026-11-28T11:47:30.000Z'
const T0 = Date.parse(ASK_AT)
const MIN = 60_000

const facts = (over: Partial<GateFacts> = {}): GateFacts => ({ now: T0, askAt: ASK_AT, spoken: { at: T0 - 4 * MIN, text: 'une question' }, box: '', ...over })

// The gate walked look after look over a clock and his prompts, as the module walks it.
function walk() {
  let state: GateState | null = null
  const notices: number[] = []
  const at = (now: number, over: Partial<GateFacts> = {}) => {
    const out = stepGate(state, facts({ now, ...over }), SID)
    state = out.state
    if (out.notice) notices.push(now)
    return out.state
  }
  return { at, notices }
}

test('(a): no notice while his last prompt is under three minutes old', () => {
  const w = walk()
  const spoken = { at: T0 - MIN, text: 'je réponds' }
  expect(w.at(T0, { spoken }).phase).toBe('wait')
  expect(w.at(T0 + MIN, { spoken }).phase).toBe('wait')
  expect(w.notices).toEqual([])
  expect(w.at(T0 + 2 * MIN, { spoken }).phase).toBe('notice')
  expect(w.notices).toEqual([T0 + 2 * MIN])
})

test('(a): a box holding his words, a dictation still heard among them, or a box not read keeps it waiting', () => {
  const w = walk()
  expect(w.at(T0, { box: 'je dicte ma réponse' }).why).toMatch(/box holds text/)
  expect(w.at(T0 + MIN, { box: null }).why).toMatch(/cannot be read/)
  expect(w.notices).toEqual([])
  // Emptied: three minutes from the last look that saw his box busy, not from his last prompt.
  expect(w.at(T0 + 2 * MIN, { box: '  ' }).phase).toBe('wait')
  expect(w.at(T0 + MIN + CLOSE_GATE_QUIET_MS - CLOSE_GATE_TICK_MS).phase).toBe('wait')
  expect(w.at(T0 + MIN + CLOSE_GATE_QUIET_MS).phase).toBe('notice')
})

test('(a): a draft held ten minutes, then erased, waits three minutes from its erasing', () => {
  const w = walk()
  for (let t = T0; t <= T0 + 10 * MIN; t += MIN) expect(w.at(t, { box: 'une longue réponse' }).phase).toBe('wait')
  expect(w.at(T0 + 10 * MIN + 5_000).phase).toBe('wait')
  expect(w.at(T0 + 10 * MIN + CLOSE_GATE_QUIET_MS).phase).toBe('notice')
})

test('(a): a dialog open holds it, and its answer is input of his', () => {
  const w = walk()
  expect(w.at(T0, { dialog: true }).why).toMatch(/dialog is open/)
  expect(w.at(T0 + 2 * MIN, { dialog: true }).phase).toBe('wait')
  const answered = { at: T0 + 2 * MIN + 5_000, text: '' }
  expect(w.at(T0 + 2 * MIN + 10_000, { spoken: answered }).phase).toBe('wait')
  expect(w.at(answered.at + CLOSE_GATE_QUIET_MS, { spoken: answered }).phase).toBe('notice')
  const v = walk()
  v.at(T0)
  expect(v.at(T0 + CLOSE_GATE_NOTICE_MS).phase).toBe('go')
  expect(v.at(T0 + CLOSE_GATE_NOTICE_MS + 5_000, { dialog: true }).phase).toBe('wait')
})

test('(b) then (c): silence a minute after the notice releases the close', () => {
  const w = walk()
  expect(w.at(T0).phase).toBe('notice')
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS - CLOSE_GATE_TICK_MS).phase).toBe('notice')
  const go = w.at(T0 + CLOSE_GATE_NOTICE_MS)
  expect(go.phase).toBe('go')
  expect(go.why).toMatch(/no answer/)
  expect(w.notices).toEqual([T0])
})

test('(c): « vas-y » releases it at once', () => {
  const w = walk()
  w.at(T0)
  expect(w.at(T0 + 10_000, { spoken: { at: T0 + 5_000, text: 'Vas-y' } }).phase).toBe('go')
  expect(w.at(T0 + 15_000, { spoken: { at: T0 + 5_000, text: 'vas y' } }).phase).toBe('go')
  const v = walk()
  v.at(T0)
  expect(v.at(T0 + 10_000, { spoken: { at: T0 + 5_000, text: ' vas-y ! ' } }).phase).toBe('go')
})

test('(c): a prompt that only starts with « vas-y » or « va y » is no answer: it goes back to (a)', () => {
  for (const text of ['va y avoir un souci, attends', 'vas-y, merge la PR']) {
    const w = walk()
    w.at(T0)
    expect(w.at(T0 + 10_000, { spoken: { at: T0 + 5_000, text } }).phase).toBe('wait')
  }
  // Released, then « vas-y, lance les tests » long after: taken back, never kept as his go.
  const v = walk()
  v.at(T0)
  expect(v.at(T0 + CLOSE_GATE_NOTICE_MS).phase).toBe('go')
  expect(v.at(T0 + CLOSE_GATE_NOTICE_MS + 10_000, { spoken: { at: T0 + CLOSE_GATE_NOTICE_MS + 5_000, text: 'vas-y, lance les tests' } }).phase).toBe('wait')
  // And his « vas-y » alone said after the notice's minute is no answer to it either.
  const u = walk()
  u.at(T0)
  u.at(T0 + CLOSE_GATE_NOTICE_MS)
  expect(u.at(T0 + CLOSE_GATE_NOTICE_MS + 10_000, { spoken: { at: T0 + CLOSE_GATE_NOTICE_MS + 5_000, text: 'vas-y' } }).phase).toBe('wait')
})

test('a release no close follows expires a minute past the notice\'s minute, and never releases again', () => {
  const w = walk()
  w.at(T0)
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS).phase).toBe('go')
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS + CLOSE_GATE_GO_MARGIN_MS - CLOSE_GATE_TICK_MS).phase).toBe('go')
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS + CLOSE_GATE_GO_MARGIN_MS).phase).toBe('expired')
  expect(w.at(T0 + 25 * MIN).phase).toBe('expired')
  expect(w.notices).toEqual([T0])
})

test('(c): « patiente » goes back to (a), three minutes from it, and a new notice follows', () => {
  const w = walk()
  w.at(T0)
  const spoken = { at: T0 + 5_000, text: 'patiente' }
  expect(w.at(T0 + 10_000, { spoken }).phase).toBe('wait')
  expect(w.at(T0 + 10_000 + CLOSE_GATE_NOTICE_MS, { spoken }).phase).toBe('wait')
  expect(w.at(spoken.at + CLOSE_GATE_QUIET_MS, { spoken }).phase).toBe('notice')
  expect(w.notices).toEqual([T0, spoken.at + CLOSE_GATE_QUIET_MS])
})

test('(c): any other prompt of his, or his box filling, goes back to (a)', () => {
  const w = walk()
  w.at(T0)
  expect(w.at(T0 + 10_000, { spoken: { at: T0 + 5_000, text: 'attends, une dernière chose' } }).phase).toBe('wait')
  const v = walk()
  v.at(T0)
  expect(v.at(T0 + 10_000, { box: 'je commence' }).phase).toBe('wait')
})

test('a released gate is taken back by a prompt of his or his box until the close comes', () => {
  const w = walk()
  w.at(T0)
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS).phase).toBe('go')
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS + 5_000).phase).toBe('go')
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS + 10_000, { box: 'oh' }).phase).toBe('wait')
  const v = walk()
  v.at(T0)
  v.at(T0 + 5_000, { spoken: { at: T0 + 1_000, text: 'vas-y' } })
  expect(v.at(T0 + 10_000, { spoken: { at: T0 + 1_000, text: 'vas-y' } }).phase).toBe('go')
  expect(v.at(T0 + 20_000, { spoken: { at: T0 + 15_000, text: 'non, attends' } }).phase).toBe('wait')
})

test('a state of another ask is no state: a new close starts at (a)', () => {
  const w = walk()
  w.at(T0)
  expect(w.at(T0 + CLOSE_GATE_NOTICE_MS).phase).toBe('go')
  const other = stepGate(parseGateState(JSON.stringify(w.at(T0 + CLOSE_GATE_NOTICE_MS + 1))), facts({ now: T0 + 2 * MIN, askAt: '2026-11-28T12:00:00.000Z' }), SID)
  expect(other.state.phase).toBe('notice')
  expect(other.notice).toBe(true)
})

test('his answer to the notice is told to the model beside it; outside the notice nothing is added', () => {
  expect(answerContext('patiente', 'notice')).toMatch(/« patiente »/)
  expect(answerContext('vas-y', 'notice')).toMatch(/« vas-y »/)
  expect(answerContext('patiente', 'wait')).toBeNull()
  expect(answerContext('autre chose', 'notice')).toBeNull()
})

test('the box\'s draft as the host answers it', () => {
  expect(draftOf({ text: 'je dicte', cursor: 8 })).toBe('je dicte')
  expect(draftOf(undefined)).toBeNull()
})

// A host over files in memory, the box and the clock the test's.
function world(box: () => unknown) {
  const files = new Map<string, string>()
  const shown: string[] = []
  let now = T0
  const $ = hostOf({
    plugin: { root: '/plugin' },
    env: { get: async (name: string) => (name === 'ORCHESTRATOR_MODULE_DIR' ? '/mod' : name === 'HOME' ? '/home' : undefined) },
    fs: {
      read: async (p: string) => { const text = files.get(p); if (text === undefined) throw new Error('ENOENT'); return text },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async () => { throw new Error('ENOENT') },
    },
    process: {
      run: async (argv: readonly string[]) => {
        if (argv[0] === 'mv') { const text = files.get(String(argv[argv.length - 2])); if (text !== undefined) files.set(String(argv[argv.length - 1]), text) }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
    clock: { now: async () => now, sleep: async () => undefined },
    prompt: { read: async () => box() },
    ui: { log: (text: string) => { shown.push(`log:${text}`) }, toast: (text: string) => { shown.push(`toast:${text}`) } },
  })
  return { $, files, shown, at: (ms: number) => { now = ms } }
}

test('a look reads the box through the host, writes the state, and shows the notice in the session once', async () => {
  let draft = 'je dicte'
  const w = world(() => ({ text: draft, cursor: 0 }))
  expect(await look(w.$, SID, { at: T0 - 4 * MIN, text: '' })).toBeNull()
  w.files.set(gateAskPath('/mod/store', SID), JSON.stringify({ v: 1, sid: SID, at: ASK_AT, by: 'takeover' }))
  expect((await look(w.$, SID, { at: T0 - 4 * MIN, text: '' }))?.phase).toBe('wait')
  expect(w.shown).toEqual([])
  draft = ''
  w.at(T0 + 5_000)
  expect((await look(w.$, SID, { at: T0 - 4 * MIN, text: '' }))?.phase).toBe('wait')
  w.at(T0 + CLOSE_GATE_QUIET_MS)
  expect((await look(w.$, SID, { at: T0 - 4 * MIN, text: '' }))?.phase).toBe('notice')
  w.at(T0 + CLOSE_GATE_QUIET_MS + 5_000)
  await look(w.$, SID, { at: T0 - 4 * MIN, text: '' })
  expect(w.shown).toEqual([`log:${NOTICE_TEXT}`, `toast:${NOTICE_TEXT}`])
  const state = parseGateState(w.files.get(gateStatePath('/mod/store', SID)) ?? '')
  expect(state?.phase).toBe('notice')
  expect(state?.ask_at).toBe(ASK_AT)
})

test('the module counts his prompts, not a peer\'s, and tells the model of his « patiente » during the notice', async () => {
  const w = world(() => ({ text: '', cursor: 0 }))
  const ticks: Array<() => void> = []
  const $ = { ...w.$, session: { ...w.$.session, id: async () => SID }, clock: { ...w.$.clock, every: (_ms: number, fn: () => void) => { ticks.push(fn); return { cancel: () => undefined } } } } as World
  const hooks = capture<World>(register)
  const submit = hookOf(hooks, 'prompt.submit', {}) as CapturedOn<World, 'prompt.submit'>
  const pass = async (e: Events['prompt.submit']) => e
  const tick = async () => { ticks[0]?.(); for (let i = 0; i < 200; i++) await Promise.resolve() }
  w.files.set(gateAskPath('/mod/store', SID), JSON.stringify({ v: 1, sid: SID, at: ASK_AT, by: 'close' }))
  // His prompt at T0: three minutes from it before any notice; a peer's message counts for nothing.
  await submit.handler($, { text: 'une question', origin: { kind: 'composer' } }, pass)
  w.at(T0 + CLOSE_GATE_QUIET_MS - 1)
  await submit.handler($, { text: 'takeover confirmed', origin: { kind: 'peer' } }, pass)
  await tick()
  expect(parseGateState(w.files.get(gateStatePath('/mod/store', SID)) ?? '')?.phase).toBe('wait')
  // Its first look says the module runs here: the launcher asks a gate of this session only then.
  expect(JSON.parse(w.files.get(gateHerePath('/mod/store', SID)) ?? '{}')).toMatchObject({ v: 1, sid: SID })
  w.at(T0 + CLOSE_GATE_QUIET_MS)
  await tick()
  expect(parseGateState(w.files.get(gateStatePath('/mod/store', SID)) ?? '')?.phase).toBe('notice')
  w.at(T0 + CLOSE_GATE_QUIET_MS + 5_000)
  const answered = await submit.handler($, { text: 'patiente', origin: { kind: 'bridge' } }, pass) as Reply
  expect(answered.context?.join('\n')).toMatch(/« patiente »/)
  w.at(T0 + CLOSE_GATE_QUIET_MS + CLOSE_GATE_NOTICE_MS + 5_000)
  await tick()
  expect(parseGateState(w.files.get(gateStatePath('/mod/store', SID)) ?? '')?.phase).toBe('wait')
})

// The module wired over the world: its hooks captured from `reg`, its timer the test's, his ask set.
function wired(box: () => unknown = () => ({ text: '', cursor: 0 }), reg: (on: never) => void = register as never, ui?: { log: (t: string) => void }) {
  const w = world(box)
  const ticks: Array<() => void> = []
  const ran: string[] = []
  const $ = {
    ...w.$, session: { ...w.$.session, id: async () => SID },
    clock: { ...w.$.clock, every: (_ms: number, fn: () => void) => { ticks.push(fn); return { cancel: () => undefined } } },
    command: { ...w.$.command, run: async (c: { command: string }) => { ran.push(c.command); return undefined } },
    ...(ui ? { ui: { ...w.$.ui, ...ui } } : {}),
  } as World
  const hooks = capture<World>(reg as never)
  const tick = async () => { for (const fn of ticks) fn(); for (let i = 0; i < 300; i++) await Promise.resolve() }
  const state = () => parseGateState(w.files.get(gateStatePath('/mod/store', SID)) ?? '')
  const ask = (by = 'close') => w.files.set(gateAskPath('/mod/store', SID), JSON.stringify({ v: 1, sid: SID, at: ASK_AT, by }))
  const pass = async <E>(e: E) => e
  return { ...w, $, hooks, ticks, tick, state, ask, ran, pass }
}

test('the root register mounts the close gate: a dialog of the main loop writes its state', async () => {
  const m = wired(undefined, root as never)
  m.ask()
  const dialog = hookOf(m.hooks, 'tool.call', { tool: 'AskUserQuestion' }) as CapturedOn<World, 'tool.call'>
  await dialog.handler(m.$, {}, async () => ({ result: 'answered' }))
  expect(m.state()?.why).toMatch(/his last input is 0s old/)
  expect(m.files.has(gateHerePath('/mod/store', SID))).toBe(true)
})

test('a dialog holds the gate while open, and its answer restarts the three minutes', async () => {
  const m = wired()
  m.ask()
  const dialog = hookOf(m.hooks, 'tool.call', { tool: 'AskUserQuestion' }) as CapturedOn<World, 'tool.call'>
  await hookOf(m.hooks, 'session.start', {}).handler(m.$, {} as never, m.pass as never)
  m.at(T0 + CLOSE_GATE_QUIET_MS)
  let during: string | undefined
  await dialog.handler(m.$, {}, async () => { m.at(T0 + CLOSE_GATE_QUIET_MS + 30_000); await m.tick(); during = m.state()?.why; return { result: 'ok' } })
  expect(during).toMatch(/dialog is open/)
  m.at(T0 + CLOSE_GATE_QUIET_MS + 35_000)
  await m.tick()
  expect(m.state()?.phase).toBe('wait')
  m.at(T0 + CLOSE_GATE_QUIET_MS + 30_000 + CLOSE_GATE_QUIET_MS)
  await m.tick()
  expect(m.state()?.phase).toBe('notice')
})

test('a prompt of his takes a release on disk back at once, before the next tick', async () => {
  const m = wired()
  m.ask()
  const submit = hookOf(m.hooks, 'prompt.submit', {}) as CapturedOn<World, 'prompt.submit'>
  await hookOf(m.hooks, 'session.start', {}).handler(m.$, {} as never, m.pass as never)
  m.at(T0 + CLOSE_GATE_QUIET_MS)
  await m.tick()
  m.at(T0 + CLOSE_GATE_QUIET_MS + CLOSE_GATE_NOTICE_MS)
  await m.tick()
  expect(m.state()?.phase).toBe('go')
  m.at(T0 + CLOSE_GATE_QUIET_MS + CLOSE_GATE_NOTICE_MS + 1_000)
  await submit.handler(m.$, { text: 'attends', origin: { kind: 'composer' } }, m.pass)
  expect(m.state()?.phase).toBe('wait')
})

test('session.start and turn.complete alone arm the timer: .here written and the notice three minutes after the load', async () => {
  for (const event of ['session.start', 'turn.complete'] as const) {
    const m = wired()
    m.ask()
    await hookOf(m.hooks, event, {}).handler(m.$, {} as never, m.pass as never)
    expect(m.ticks.length).toBe(1)
    m.at(T0 + CLOSE_GATE_QUIET_MS - CLOSE_GATE_TICK_MS)
    await m.tick()
    expect(m.files.has(gateHerePath('/mod/store', SID))).toBe(true)
    expect(m.state()?.phase).toBe('wait')
    m.at(T0 + CLOSE_GATE_QUIET_MS)
    await m.tick()
    expect(m.state()?.phase).toBe('notice')
  }
})

test('a box that cannot be read is never empty: a look whose prompt.read throws waits, no notice', async () => {
  const w = world(() => { throw new Error('no box') })
  w.files.set(gateAskPath('/mod/store', SID), JSON.stringify({ v: 1, sid: SID, at: ASK_AT, by: 'takeover' }))
  w.at(T0 + 10 * MIN)
  const state = await look(w.$, SID, { at: T0 - 10 * MIN, text: '' })
  expect(state?.phase).toBe('wait')
  expect(state?.why).toMatch(/cannot be read/)
  expect(w.shown).toEqual([])
})

test('a notice that could not be shown is no notice: its minute does not run', async () => {
  let broken = true
  const m = wired(undefined, register as never, { log: (t: string) => { if (broken) throw new Error('no ui'); m.shown.push(`log:${t}`) } })
  m.ask()
  await hookOf(m.hooks, 'session.start', {}).handler(m.$, {} as never, m.pass as never)
  m.at(T0 + CLOSE_GATE_QUIET_MS)
  await m.tick()
  expect(m.state()?.phase).toBe('wait')
  expect(m.state()?.why).toMatch(/could not be shown/)
  m.at(T0 + CLOSE_GATE_QUIET_MS + CLOSE_GATE_NOTICE_MS)
  await m.tick()
  expect(m.state()?.phase).not.toBe('go')
  broken = false
  m.at(T0 + CLOSE_GATE_QUIET_MS + CLOSE_GATE_NOTICE_MS + 5_000)
  await m.tick()
  expect(m.state()?.phase).toBe('notice')
})

test('the session\'s own end_session ends it on its gate\'s « go » alone, never while his box holds text', async () => {
  const m = wired()
  m.ask('end_session')
  await hookOf(m.hooks, 'session.start', {}).handler(m.$, {} as never, m.pass as never)
  m.at(T0 + CLOSE_GATE_QUIET_MS)
  await m.tick()
  expect(m.state()?.phase).toBe('notice')
  expect(m.ran).toEqual([])
  m.at(T0 + CLOSE_GATE_QUIET_MS + CLOSE_GATE_NOTICE_MS)
  await m.tick()
  expect(m.ran).toEqual(['exit'])
  m.at(T0 + CLOSE_GATE_QUIET_MS + CLOSE_GATE_NOTICE_MS + 5_000)
  await m.tick()
  expect(m.ran).toEqual(['exit'])
  const typing = wired(() => ({ text: 'je réponds', cursor: 0 }))
  typing.ask('end_session')
  await hookOf(typing.hooks, 'session.start', {}).handler(typing.$, {} as never, typing.pass as never)
  for (let t = T0; t <= T0 + 10 * MIN; t += MIN) { typing.at(t); await typing.tick() }
  expect(typing.state()?.phase).toBe('wait')
  expect(typing.ran).toEqual([])
})
