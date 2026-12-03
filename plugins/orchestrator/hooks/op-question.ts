// hooks/op-question.ts
// The `op_question` tool: a question the operator asked this session, opened in his store by the
// session itself before it seeks the answer (its judgment: he dictates, a « ? » proves nothing),
// then answered or withdrawn (op-question-format.ts holds the file). His words are never the
// model's: each prompt he types in this session (`prompt.submit` of his keyboard or of Remote
// Control, typed over a running turn too) is kept here until the end of the turn that takes it, and
// `open` copies the one that holds the question, with the instant it was typed. `answer` without a text takes the visible text of the turn
// the call ran in, so the answer in his store is the answer the session wrote him. Registered in
// every main session, whatever its role. No guard, no refusal at a turn's end: a question never
// opened is counted later, by hand.
import { updateOver } from '../core/store-io.ts'
import { roleOf } from '../core/names.ts'
import { typedByOperator } from './models-guard.ts'
import { machineOf, sessionNameOf } from './supervision.ts'
import { dataDir, logLine, storeIo } from './module-io.ts'
import { fieldsOf, messageOf, type Host, type On, type OnStream, type StreamEvents, type StreamNext } from './host.ts'
import {
  excerptIn, keptWords, monthFile, openedAt, opQuestionId, opQuestionsOf, orchestrationFor, previousMonth, sameQuestion, withChanged, withQuestion,
  OPQ_VERSION, type OpQuestion,
} from './op-question-format.ts'

type Held = Host<'plugin' | 'env' | 'process' | 'session' | 'fs' | 'clock' | 'tool'>

export const OPQ_TOOL = 'op_question'
const ACTIONS = ['open', 'answer', 'withdraw'] as const

export const OPQ_DESCRIPTION = "The operator's questions to you, kept in his store. open, first, before seeking the answer: the module takes his words "
  + "from his message (excerpt: the question's own words in it, when the message carries more). Then answer in your message and call answer "
  + '(id; text only when the message answers more than this question), or withdraw (id, reason) what was no question. Main thread only.'

/** What the model reads beside each prompt he types: the rule, never a test of the words. */
export const OPQ_REMINDER = '[orchestrator module] The operator typed this. If it asks you something (your judgment; a « ? » proves nothing), call op_question open first, before seeking the answer, then answer.'

type Answer = { result: string; isError?: true }
const refuse = (result: string): Answer => ({ result, isError: true })

/**
 * His prompts this module read, by session, the latest last, each with the turn that takes it: the
 * running turn the host names on a prompt typed over it (the host of 2026-12-03 hands it to that
 * turn), else the next turn to start (null until it starts). The end of that turn forgets them: a
 * turn a module wake or a peer starts later holds no words of his.
 */
type Typed = { text: string; at: string; turn: string | null }
const TYPED_KEPT = 20
const typed = new Map<string, Typed[]>()

/** The main turn running, by session, as its start named it; null when the host names none. */
const running = new Map<string, string | null>()

const turnOf = (e: unknown): string | null => {
  const turn = fieldsOf(e)?.['turnId']
  return typeof turn === 'string' && turn !== '' ? turn : null
}

/** The questions whose answer is the visible text of the running turn, by session. */
const pending = new Map<string, Set<string>>()

/**
 * The visible text of the running turn, step by step, by session: what he reads in the session. The
 * turn's final text alone is not it: a turn that answers, then declares its wait, ends on a line
 * after the answer (the real trial of 2026-12-03).
 */
const said = new Map<string, string[]>()

/** Keeps a prompt he typed in `sessionId`, at `at`, for `turn`, the running turn it was typed over (null: the next to start). */
export function noteTyped(sessionId: string, text: string, at: string, turn: string | null = null): void {
  if (text.trim() === '') return
  typed.set(sessionId, [...(typed.get(sessionId) ?? []), { text, at, turn }].slice(-TYPED_KEPT))
}

/** A main turn started: the prompts waiting for the next turn are its own. */
export function turnStarted(sessionId: string, turn: string | null): void {
  running.set(sessionId, turn)
  if (turn !== null) typed.set(sessionId, (typed.get(sessionId) ?? []).map(one => (one.turn === null ? { ...one, turn } : one)))
}

/**
 * A main turn ended: the prompts it took are spent. A prompt typed at rest waits for its own turn,
 * whose start may come before this end runs; on a host that names no turn, every prompt is spent.
 */
export function turnEnded(sessionId: string, turn: string | null): void {
  const ended = turn ?? running.get(sessionId) ?? null
  typed.set(sessionId, (typed.get(sessionId) ?? []).filter(one => one.turn !== ended))
}

/** Forgets every prompt and pending answer: a test's fresh module. */
export function forgetOpQuestions(): void {
  typed.clear()
  running.clear()
  pending.clear()
  said.clear()
}

const trimmed = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const bare = (name: string | null): string | null => (name === null ? null : name.trim().replace(/ \[[^\]\s]+\]$/, ''))

async function nowOf($: Host<'clock'>): Promise<Date> {
  try {
    const now = Number(await $.clock.now())
    return new Date(Number.isFinite(now) ? now : Date.now())
  } catch {
    return new Date()
  }
}

async function nameOf($: Held, sessionId: string): Promise<string | null> {
  try {
    return await sessionNameOf($, sessionId)
  } catch (err) {
    await logLine($, 'op-question', `own name not read: ${messageOf(err)}`)
    return null
  }
}

type Found = { path: string; entry: OpQuestion } | { unread: string } | null

/**
 * The question `id` and its file: the month its id was opened in and the one before (his words were
 * typed in one of them), else, for an id of no instant, this month and the one before. A file absent
 * holds none; a file that cannot be read is said, never taken for an empty one.
 */
async function findQuestion($: Held, id: string, now: Date): Promise<Found> {
  const root = await dataDir($)
  const opened = openedAt(id) ?? now.toISOString()
  for (const at of [opened, previousMonth(opened)]) {
    const path = monthFile(root, at)
    const text = await $.fs.read(path).then(read => String(read), (err: unknown) => (/ENOENT|no such/i.test(messageOf(err)) ? '' : { error: messageOf(err) }))
    if (typeof text !== 'string') {
      await logLine($, 'op-question', `${path} not read: ${text.error}`)
      return { unread: `his store was not read (${text.error}): ${id} is neither found nor closed; the module's log says why.` }
    }
    const entry = opQuestionsOf(text).find(one => one.id === id)
    if (entry !== undefined) return { path, entry }
  }
  return null
}

const notFound = (id: string): string => `no question ${id} in his store (the month it was opened in, or the one before).`

/** Why this session may not close `entry`, or null: it was asked here, or in a session of the same name before it. */
function notOwned(entry: OpQuestion, sessionId: string, name: string | null): string | null {
  if (entry.session === sessionId || (entry.name !== null && bare(entry.name) === bare(name))) {
    return entry.status === 'open' ? null : `${entry.id} is already ${entry.status}.`
  }
  return `${entry.id} was asked of ${entry.name ?? `session ${entry.session}`}: only that session, or the next of its name, closes it.`
}

/** Closes `id` under the file's lock, as `close` makes it; null once written, else why not. */
async function closeQuestion($: Held, id: string, sessionId: string, name: string | null, now: Date, close: (entry: OpQuestion) => OpQuestion): Promise<string | null> {
  const found = await findQuestion($, id, now)
  if (found === null) return notFound(id)
  if ('unread' in found) return found.unread
  let refused: string | null = null
  await updateOver(storeIo($), found.path, current => withChanged(current, id, entry => {
    refused = notOwned(entry, sessionId, name)
    return refused === null ? close(entry) : entry
  }))
  return refused
}

async function open($: Held, e: Record<string, unknown>, sessionId: string, now: Date): Promise<Answer> {
  const kept = typed.get(sessionId) ?? []
  const latest = kept.at(-1)
  if (latest === undefined) return refuse('No words of his started this turn or reached it while it ran: there is nothing of his to open.')
  const excerpt = trimmed(e['excerpt'])
  const prompt = excerpt === null ? latest : kept.findLast(one => excerptIn(one.text, excerpt))
  if (prompt === undefined) {
    return refuse(`excerpt is not in his messages to this session, spacing and case aside; his latest begins « ${latest.text.slice(0, 200)} ».`)
  }
  const name = await nameOf($, sessionId)
  const role = roleOf(name)
  const reportsTo = trimmed(await $.env.get('ORCHESTRATOR_REPORTS_TO'))
  const entry: OpQuestion = {
    v: OPQ_VERSION, id: opQuestionId(sessionId, now), at: prompt.at, words: keptWords(prompt.text), excerpt,
    session: sessionId, name, role, orchestration: orchestrationFor(role, name, reportsTo), machine: await machineOf($),
    opened_at: now.toISOString(), status: 'open', answer: null, withdrawn: null,
  }
  let id = entry.id
  await updateOver(storeIo($), monthFile(await dataDir($), prompt.at), current => {
    const known = opQuestionsOf(current).find(one => sameQuestion(one, sessionId, prompt.at, entry.words, excerpt))
    if (known !== undefined) {
      id = known.id
      return undefined
    }
    return withQuestion(current, entry)
  })
  const said = id === entry.id ? `Opened ${id}` : `Already open as ${id}`
  return { result: `${said}: his words of ${prompt.at}. Seek the answer, write it in your message, then call ${OPQ_TOOL} answer with id ${id}.` }
}

async function answer($: Held, e: Record<string, unknown>, sessionId: string, now: Date): Promise<Answer> {
  const id = trimmed(e['id'])
  if (id === null) return refuse('answer names the question by its id.')
  const name = await nameOf($, sessionId)
  const text = trimmed(e['text'])
  if (text === null) {
    const found = await findQuestion($, id, now)
    if (found === null) return refuse(notFound(id))
    if ('unread' in found) return refuse(found.unread)
    const refused = notOwned(found.entry, sessionId, name)
    if (refused !== null) return refuse(refused)
    pending.set(sessionId, new Set([...(pending.get(sessionId) ?? []), id]))
    return { result: `The text you write in this turn is recorded as the answer of ${id} when the turn ends: write the answer there. An interrupted turn records nothing: call answer again in the next turn, whose text it then takes.` }
  }
  const refused = await closeQuestion($, id, sessionId, name, now, entry => ({ ...entry, status: 'answered', answer: { text, at: now.toISOString(), from: 'text' } }))
  return refused === null ? { result: `Answer of ${id} recorded.` } : refuse(refused)
}

async function withdraw($: Held, e: Record<string, unknown>, sessionId: string, now: Date): Promise<Answer> {
  const id = trimmed(e['id'])
  const reason = trimmed(e['reason'])
  if (id === null) return refuse('withdraw names the question by its id.')
  if (reason === null) return refuse('withdraw gives its reason: why it was no question, or his words that withdrew it.')
  const refused = await closeQuestion($, id, sessionId, await nameOf($, sessionId), now, entry => ({ ...entry, status: 'withdrawn', withdrawn: { reason, at: now.toISOString() } }))
  return refused === null ? { result: `${id} withdrawn.` } : refuse(refused)
}

/** One call of the tool. */
export async function callOpQuestion($: Held, e: Record<string, unknown>): Promise<Answer> {
  if (e['agentId']) return refuse("only the session's main thread keeps his questions.")
  const action = e['action']
  const sessionId = await $.session.id()
  const now = await nowOf($)
  if (action === 'open') return open($, e, sessionId, now)
  if (action === 'answer') return answer($, e, sessionId, now)
  if (action === 'withdraw') return withdraw($, e, sessionId, now)
  return refuse(`action is one of ${ACTIONS.join(', ')}.`)
}

/** The answers the ended turn owes: its visible text, steps joined, else its final text; none when it was interrupted. */
export async function answerFromTurn($: Held, e: { readonly reason?: string; readonly answer?: string }): Promise<void> {
  const sessionId = await $.session.id()
  const ids = pending.get(sessionId)
  const steps = said.get(sessionId) ?? []
  said.delete(sessionId)
  if (ids === undefined) return
  pending.delete(sessionId)
  const whole = steps.length > 0 ? steps.join('\n\n') : e.answer ?? ''
  const text = whole.trim()
  if (e.reason !== 'answer' || text === '') {
    await logLine($, 'op-question', `the turn ended without an answer (${e.reason ?? 'no reason'}): ${[...ids].join(', ')} left open`)
    return
  }
  const now = await nowOf($)
  const name = await nameOf($, sessionId)
  for (const id of ids) {
    try {
      const refused = await closeQuestion($, id, sessionId, name, now, entry => ({ ...entry, status: 'answered', answer: { text: whole, at: now.toISOString(), from: 'message' } }))
      if (refused !== null) await logLine($, 'op-question', `answer of ${id} not recorded: ${refused}`)
    } catch (err) {
      await logLine($, 'op-question', `answer of ${id} not recorded: ${messageOf(err)}`)
    }
  }
}

export function register(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    try {
      await $.tool.register({
        name: OPQ_TOOL,
        isDeferred: false,
        description: OPQ_DESCRIPTION,
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: [...ACTIONS] },
            excerpt: { type: 'string' },
            id: { type: 'string' },
            text: { type: 'string' },
            reason: { type: 'string' },
          },
          required: ['action'],
        },
      })
    } catch (err) {
      await logLine($, 'op-question', `${OPQ_TOOL} not registered: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'op-question', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // His prompt, typed here: kept with its instant, and the tool's rule put beside it, unseen by him (the
  // tool's text alone was not enough: the real trial of 2026-12-03 answered his question and opened
  // nothing). A command's line and a hidden prompt are left out.
  on('prompt.submit', {}, async ($, e, next) => {
    try {
      const fields = e as Record<string, unknown>
      if (e.agentId === undefined && typedByOperator(String(e.origin?.kind ?? '')) && fields['command'] === undefined && fields['isMeta'] !== true) {
        noteTyped(await $.session.id(), String(e.text ?? ''), (await nowOf($)).toISOString(), turnOf(e))
        return next({ ...e, context: [...(e.context ?? []), OPQ_REMINDER] })
      }
    } catch (err) {
      await logLine($, 'op-question', `prompt: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'op-question', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.start', {}, async ($, e, next) => {
    if (e.agentId === undefined) {
      try {
        const sessionId = await $.session.id()
        said.set(sessionId, [])
        turnStarted(sessionId, turnOf(e))
      } catch (err) {
        await logLine($, 'op-question', `turn start: ${messageOf(err)}`)
      }
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'op-question', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    try {
      await answerFromTurn($, e)
    } catch (err) {
      await logLine($, 'op-question', `answer: ${messageOf(err)}`)
    }
    try {
      turnEnded(await $.session.id(), turnOf(e))
    } catch (err) {
      await logLine($, 'op-question', `turn end: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'op-question', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('tool.call', { tool: `mcp__orchestrator__${OPQ_TOOL}` }, async ($, e) => callOpQuestion($, e)).catch(async ($, e, next) => {
    await logLine($, 'op-question', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return { result: "his question could not be kept; the module's log says why", isError: true }
  })
}

/** Each step's visible text, kept for the answer the turn owes; the response passes on as it came. */
export async function* keepStepText($: Held, e: StreamEvents['turn.step'], next: StreamNext<StreamEvents['turn.step']>): AsyncGenerator<unknown, unknown> {
  const response = yield* next(e)
  if (e.agentId !== undefined) return response
  try {
    const text = (response as { answer?: unknown } | null)?.answer
    if (typeof text === 'string' && text.trim() !== '') {
      const sessionId = await $.session.id()
      said.set(sessionId, [...(said.get(sessionId) ?? []), text])
    }
  } catch (err) {
    await logLine($, 'op-question', `step: ${messageOf(err)}`)
  }
  return response
}

/** The step hook, on the stream the turn's requests run through. */
export function registerSteps(on: OnStream<Held>): void {
  on('turn.step', keepStepText)
}
