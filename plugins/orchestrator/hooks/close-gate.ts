// hooks/close-gate.ts
// The close gate's own side, in the session a close is asked of (core's close-gate.ts says the
// files). His order of 2026-11-28: « Laisser peut-être 3 minutes sans texte envoyé, et sans texte
// dans la zone de saisie, ensuite on prévient succession engagée, on laisse 1 min (temps pour
// l'opérateur de décider s'il parle ou attend), il peut demander de patienter ou d'y aller. Et si
// pas de réponse alors on y va. » While the launcher's ask stands, the module looks every few
// seconds: (a) three minutes since his last input, a prompt sent, a dialog answered, or a look
// that saw his box hold text (read through the host, `$.prompt.read`: what he typed, and a
// dictation's words still being heard, which the screen draws faint like a placeholder) or a
// dialog open; then (b) « succession engagée » shown in the session; then (c) a minute: « vas-y »
// alone goes at once, « patiente » or any other input of his goes back to (a), silence goes. A
// released gate is taken back the same way until the close comes, and expires a minute past the
// notice's minute with no close: the next close asks anew. The session's own end_session asks its
// gate the same way, and the module ends the session on its « go ». An observation for the
// launcher, which decides: a failure is a log line.
import {
  CLOSE_GATE_DIR, CLOSE_GATE_GO_MARGIN_MS, CLOSE_GATE_NOTICE_MS, CLOSE_GATE_QUIET_MS, CLOSE_GATE_TICK_MS, CLOSE_GATE_VERSION,
  gateAskPath, gateHerePath, gateStatePath, parseGateAsk, parseGateState, type GateAsk, type GateState,
} from '../core/close-gate.ts'
import { typedByOperator } from './models-guard.ts'
import { logLine, moduleDir, writeAtomic } from './module-io.ts'
import { fieldsOf, messageOf, type Events, type Host, type On, type Timer } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'ui' | 'command'>

/** The notice of (b), shown in the session. */
export const NOTICE_TEXT = 'succession engagée : cette session sera fermée dans 1 min. Répondez « patiente » pour la garder, « vas-y » pour fermer tout de suite ; sans réponse, elle est fermée.'

/** The ask the session's own end_session writes: its module ends the session on the gate's « go ». */
export const SELF_CLOSE = 'end_session'

/** His answers to the notice: the word alone, its case, spaces and closing punctuation aside. */
const GO_WORD = /^vas?[\s-]*y[\s.!]*$/i
const HOLD_WORD = /^patiente?[\s.!]*$/i
export const isGo = (text: string): boolean => GO_WORD.test(text.trim())
export const isHold = (text: string): boolean => HOLD_WORD.test(text.trim())

/** His last input in this session: when, and its text ("" for a dialog answered). */
export type Spoken = { readonly at: number; readonly text: string }

/** What a look reads: now, the ask's `at`, his last input, the box (null: not read), a dialog open. */
export type GateFacts = { readonly now: number; readonly askAt: string; readonly spoken: Spoken; readonly box: string | null; readonly dialog?: boolean }

const iso = (ms: number): string => new Date(ms).toISOString()
const seconds = (ms: number): number => Math.max(0, Math.round(ms / 1000))

/** The box read as holding nothing of his: a draft of spaces alone. A box not read is never taken for empty. */
const boxEmpty = (box: string | null): boolean => box !== null && box.trim() === ''

/**
 * The next state of the gate from the last one and what this look reads, and whether the notice
 * is to be shown now. A state of another ask is no state: the gate starts at (a).
 */
export function stepGate(prev: GateState | null, facts: GateFacts, sid: string): { state: GateState; notice: boolean } {
  const { now, askAt, spoken, box, dialog = false } = facts
  const last = prev !== null && prev.ask_at === askAt ? prev : null
  // His input under way at this look: text in his box, a box not read, a dialog open.
  const busy = dialog || !boxEmpty(box)
  const prevInput = last?.input_at ? Date.parse(last.input_at) : null
  const inputAt = busy ? now : prevInput
  const make = (phase: GateState['phase'], why: string, noticeAt: number | null = null): GateState => ({
    v: CLOSE_GATE_VERSION, sid, ask_at: askAt, phase, notice_at: noticeAt === null ? null : iso(noticeAt), input_at: inputAt === null ? null : iso(inputAt), why, seen_at: iso(now),
  })
  const waiting = (): { state: GateState; notice: boolean } => {
    if (dialog) return { state: make('wait', 'a dialog is open, waiting for his answer'), notice: false }
    if (!boxEmpty(box)) return { state: make('wait', box === null ? 'its box cannot be read' : 'its box holds text of his (typed or dictated)'), notice: false }
    const quiet = now - Math.max(spoken.at, inputAt ?? -Infinity)
    if (quiet < CLOSE_GATE_QUIET_MS) return { state: make('wait', `his last input is ${seconds(quiet)}s old, under ${seconds(CLOSE_GATE_QUIET_MS)}s`), notice: false }
    return { state: make('notice', `« succession engagée » shown, ${seconds(CLOSE_GATE_NOTICE_MS)}s for his answer`, now), notice: true }
  }
  if (last === null || last.phase === 'wait') return waiting()
  if (last.phase === 'expired') return { state: { ...last, seen_at: iso(now) }, notice: false }
  const since = Date.parse(last.notice_at ?? last.seen_at)
  // His « vas-y » alone, said within the notice's minute.
  const goSaid = spoken.at > since && spoken.at - since <= CLOSE_GATE_NOTICE_MS && isGo(spoken.text)
  if (last.phase === 'notice') {
    if (spoken.at > since) return goSaid ? { state: make('go', 'he said « vas-y »', since), notice: false } : waiting()
    if (busy) return waiting()
    if (now - since >= CLOSE_GATE_NOTICE_MS) return { state: make('go', `no answer ${seconds(now - since)}s after « succession engagée »`, since), notice: false }
    return { state: make('notice', `« succession engagée » shown ${seconds(now - since)}s ago, waiting for his answer`, since), notice: false }
  }
  // Released: taken back by any input of his after the notice but his « vas-y » within it; expired when no close came.
  if ((spoken.at > since && !goSaid) || busy) return waiting()
  if (now - since >= CLOSE_GATE_NOTICE_MS + CLOSE_GATE_GO_MARGIN_MS) {
    return { state: make('expired', `released ${seconds(now - since)}s after its notice and no close came: the next close asks anew`, since), notice: false }
  }
  return { state: { ...last, input_at: inputAt === null ? null : iso(inputAt), seen_at: iso(now) }, notice: false }
}

/** The context the session's model reads beside his answer to the notice: one line, the module having taken it. */
export function answerContext(text: string, phase: GateState['phase'] | null): string | null {
  if (phase !== 'notice') return null
  if (isGo(text)) return 'The close gate took the operator\'s « vas-y »: the succession closes this session now. Answer him in one short line.'
  if (isHold(text)) return 'The close gate took the operator\'s « patiente »: the succession of this session waits, three minutes from his last input again. Answer him in one short line.'
  return null
}

/** The box's draft as `$.prompt.read` answers it, or null when the answer is none. */
export function draftOf(read: unknown): string | null {
  const text = fieldsOf(read)?.['text']
  return typeof text === 'string' ? text : null
}

async function readText($: Held, path: string): Promise<string | null> {
  try {
    return String(await $.fs.read(path))
  } catch {
    return null
  }
}

async function readAsk($: Held, store: string, sid: string): Promise<GateAsk | null> {
  const text = await readText($, gateAskPath(store, sid))
  const ask = text === null ? null : parseGateAsk(text)
  return ask !== null && ask.sid === sid ? ask : null
}

/**
 * One look of the module at its own session's gate: nothing without an ask; the notice shown
 * before the state that says so is written, so a notice that could not be shown is no notice;
 * the state written. On the « go » of the session's own end_session, the session is ended.
 */
export async function look($: Held, sid: string, spoken: Spoken, dialog = false): Promise<GateState | null> {
  const store = `${await moduleDir($)}/store`
  const ask = await readAsk($, store, sid)
  if (ask === null) return null
  const prevText = await readText($, gateStatePath(store, sid))
  const prev = prevText === null ? null : parseGateState(prevText)
  let box: string | null
  try {
    box = draftOf(await $.prompt.read())
  } catch {
    box = null
  }
  const now = await $.clock.now()
  let { state, notice } = stepGate(prev, { now, askAt: ask.at, spoken, box, dialog }, sid)
  if (notice) {
    try {
      $.ui.log(NOTICE_TEXT)
    } catch (err) {
      state = { ...state, phase: 'wait', notice_at: null, why: `the notice could not be shown (${messageOf(err)}): tried again at the next look` }
      notice = false
      await logLine($, 'close-gate', state.why)
    }
  }
  if (notice) {
    try {
      $.ui.toast(NOTICE_TEXT)
    } catch (err) {
      await logLine($, 'close-gate', `the notice's toast failed, its line shown: ${messageOf(err)}`)
    }
    await logLine($, 'close-gate', `notice shown for the close asked by ${ask.by}`)
  }
  await writeAtomic($, gateStatePath(store, sid), `${JSON.stringify(state)}\n`)
  if (state.phase === 'go' && ask.by === SELF_CLOSE) {
    await writeAtomic($, gateStatePath(store, sid), `${JSON.stringify({ ...state, phase: 'expired', why: 'the session ended itself on its gate\'s « go »' })}\n`)
    await logLine($, 'close-gate', 'end_session released by the gate: the session ends')
    $.command.run({ command: 'exit' }).catch((err: unknown) => logLine($, 'close-gate', `exit failed: ${messageOf(err)}`))
  }
  return state
}

/** The session's own end_session: an ask of its gate, which ends the session on its « go ». */
export async function askSelfClose($: Held): Promise<void> {
  const sid = await $.session.id()
  const store = `${await moduleDir($)}/store`
  await $.process.run(['mkdir', '-p', `${store}/${CLOSE_GATE_DIR}`], { timeoutMs: 5000 })
  await writeAtomic($, gateAskPath(store, sid), `${JSON.stringify({ v: CLOSE_GATE_VERSION, sid, at: iso(await $.clock.now()), by: SELF_CLOSE })}\n`)
}

/** What the module keeps across its hooks: his last input, the gate's phase at the last look, the session's timer, a dialog open. */
type Memory = {
  spoken: Spoken | null; phase: GateState['phase'] | null; armed: { sid: string; timer: Timer } | null
  running: boolean; again: boolean; here: string | null; dialog: boolean
}

/** Now on the host's clock, or the wall's where a host gives none. */
async function nowOf($: Held): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

/** One look, never two at once: one asked while another runs is made once that one ends; a failure is a log line. */
async function tick($: Held, memory: Memory, sid: string): Promise<void> {
  if (memory.running) {
    memory.again = true
    return
  }
  memory.running = true
  try {
    do {
      memory.again = false
      memory.spoken ??= { at: await nowOf($), text: '' }
      await declareHere($, memory, sid)
      memory.phase = (await look($, sid, memory.spoken, memory.dialog))?.phase ?? null
    } while (memory.again)
  } catch (err) {
    await logLine($, 'close-gate', messageOf(err))
  } finally {
    memory.running = false
  }
}

/**
 * The session's timer, armed once per session id: a /clear's new session arms its own. Until an
 * input of his comes, his last one is taken as the module's start, so a module just loaded
 * never takes an older one for none.
 */
async function arm($: Held, memory: Memory): Promise<string> {
  const sid = await $.session.id()
  memory.spoken ??= { at: await nowOf($), text: '' }
  if (memory.armed?.sid === sid) return sid
  memory.armed?.timer.cancel()
  memory.armed = { sid, timer: $.clock.every(CLOSE_GATE_TICK_MS, () => void tick($, memory, sid)) }
  memory.here = null
  return sid
}

/** Said to the launcher once per session, at its first look: a close of this session asks its gate here, and waits for its answer. */
async function declareHere($: Held, memory: Memory, sid: string): Promise<void> {
  if (memory.here === sid) return
  const store = `${await moduleDir($)}/store`
  await $.process.run(['mkdir', '-p', `${store}/${CLOSE_GATE_DIR}`], { timeoutMs: 5000 })
  await writeAtomic($, gateHerePath(store, sid), `${JSON.stringify({ v: CLOSE_GATE_VERSION, sid, at: new Date(await nowOf($)).toISOString() })}\n`)
  memory.here = sid
}

/** His input counted at once, a look made on it so a release on disk is taken back before the launcher reads it again. */
async function input($: Held, memory: Memory, text: string): Promise<void> {
  const sid = await arm($, memory)
  memory.spoken = { at: await nowOf($), text }
  await tick($, memory, sid)
}

/** His prompt counted, and his answer to the notice told to the model beside it. */
async function heard($: Held, memory: Memory, e: Events['prompt.submit']): Promise<Events['prompt.submit']> {
  await arm($, memory)
  if (!typedByOperator(String(e.origin?.kind ?? ''))) return e
  const text = String(e.text ?? '')
  const said = answerContext(text, memory.phase)
  await input($, memory, text)
  return said === null ? e : { ...e, context: [...(e.context ?? []), said] }
}

/** The timer armed, a failure a log line. */
async function armLogged($: Held, memory: Memory): Promise<void> {
  try {
    await arm($, memory)
  } catch (err) {
    await logLine($, 'close-gate', messageOf(err))
  }
}

export function register(on: On<Held>): void {
  const memory: Memory = { spoken: null, phase: null, armed: null, running: false, again: false, here: null, dialog: false }
  on('session.start', {}, async ($, e, next) => {
    await armLogged($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'close-gate', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('prompt.submit', {}, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    try {
      return next(await heard($, memory, e))
    } catch (err) {
      await logLine($, 'close-gate', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'close-gate', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  // A dialog of the main loop (AskUserQuestion) holds the gate while it is open; his answer is input of his.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    memory.dialog = true
    try {
      await tick($, memory, await arm($, memory))
    } catch (err) {
      await logLine($, 'close-gate', messageOf(err))
    }
    try {
      return await next(e)
    } finally {
      memory.dialog = false
      await input($, memory, '').catch((err: unknown) => logLine($, 'close-gate', messageOf(err)))
    }
  }).catch(async ($, e, next) => {
    await logLine($, 'close-gate', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId === undefined) await armLogged($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'close-gate', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
