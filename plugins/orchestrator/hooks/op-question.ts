// hooks/op-question.ts
// The operator's own questions to a session, kept in his store (op-question-format.ts holds the
// file): a message he types that carries a question (hisQuestion), and the words of his command
// `/question <words>`, for a question with no question mark. The module writes the question itself
// and records the visible text of the turn that takes it as the answer; the command also hands its
// words to the session as a prompt. Registered in every main session, whatever its
// role. His ruling of 2026-12-22 replaced the first form, a tool the model owed a call to: it cost a
// rule beside each prompt he typed, in every session, and a nudge when the call was missed. With the
// command alone no question of his entered the store (none from 2026-12-22 to 2026-12-24, on three
// machines), which he read as the tab broken: the module now keeps what he types, the session told nothing.
import { updateOver } from '../core/store-io.ts'
import { roleOf } from '../core/names.ts'
import { typedByOperator } from './models-guard.ts'
import { machineOf, sessionNameOf } from './supervision.ts'
import { dataDir, logLine, storeIo } from './module-io.ts'
import { fieldsOf, messageOf, type Host, type On, type OnStream, type StreamEvents, type StreamNext } from './host.ts'
import { headOf, keptWords, monthFile, opQuestionId, orchestrationFor, withChanged, withQuestion, OPQ_VERSION, STEP_JOINT, type OpQuestion } from './op-question-format.ts'

type Held = Host<'plugin' | 'env' | 'process' | 'session' | 'fs' | 'clock' | 'command' | 'prompt'>

export const QUESTION_COMMAND = 'question'

/*
 * His answer A of 2026-12-15 (q-f0db3044-9fd-mxosgetc-fg36): sessions ran tools 1 to 7 minutes before their first
 * word to him, which he lived as « no session answers me ». Every role but a worker writes its first line first.
 */
export const FIRST_WORD = '[orchestrator module] Before any tool call, write one line telling him what you are about to do; then work.'

/** What the asked session reads: his words, and that its turn's text is his answer. */
export const questionPrompt = (id: string, words: string): string =>
  `[orchestrator module] Your operator asks you, by /${QUESTION_COMMAND} (${id}):\n${words}\nAnswer him in your message: the text of this turn is kept as his answer.`

/**
 * A question and the month file that holds it. `from`: the steps of the running turn already said when he typed it,
 * which are no part of its answer. `typed`: kept from a message he typed, not from his command. `heard`: what the turns
 * that ended without answering it said since he typed it, the head of its answer.
 */
type Asked = { readonly id: string; readonly path: string; readonly from?: number; readonly typed?: true; readonly heard?: readonly string[] }

/** The questions handed to the session that no turn took yet, by session. */
const asked = new Map<string, Asked[]>()

/** The questions the next main turn to start takes, by session. */
const upcoming = new Map<string, Asked[]>()

/** The questions whose answer is the visible text of the running turn, by session. */
const pending = new Map<string, Asked[]>()

/**
 * The visible text of the running turn, step by step, by session: what he reads in the session. The
 * turn's final text alone is not it: a turn that answers, then declares its wait, ends on a line
 * after the answer (the real trial of 2026-12-03).
 */
const said = new Map<string, string[]>()

/** The sessions whose main turn is running: a prompt handed to one of them is that turn's. */
const busy = new Set<string>()

/** Forgets every question in flight: a test's fresh module. */
export function forgetOpQuestions(): void {
  asked.clear()
  upcoming.clear()
  pending.clear()
  said.clear()
  busy.clear()
}

const turnOf = (e: unknown): string | null => {
  const turn = fieldsOf(e)?.['turnId']
  return typeof turn === 'string' && turn !== '' ? turn : null
}

const trimmed = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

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

/** Whether a read or a listing failed only because there is nothing there. */
export const isAbsent = (err: unknown): boolean => /ENOENT|no such/i.test(messageOf(err))

/** The file's text, '' when it is absent: one that cannot be read gives its error, never an empty text. */
export function textOf($: Host<'fs'>, path: string): Promise<string | { error: string }> {
  return $.fs.read(path).then(read => String(read), (err: unknown) => (isAbsent(err) ? '' : { error: messageOf(err) }))
}

/** The line of `one` rewritten under the file's lock, while it is still open. */
async function close($: Held, one: Asked, change: (entry: OpQuestion) => OpQuestion): Promise<void> {
  await updateOver(storeIo($), one.path, current => withChanged(current, one.id, entry => (entry.status === 'open' ? change(entry) : entry)))
}

// What of a message is not his own words: what he pasted, an image's mark, code, an address.
const NOT_HIS_WORDS = /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content[^>]*>|```[\s\S]*?```|`[^`\n]*`|\[Image #\d+\]|\bhttps?:\/\/\S+/g
// A question mark that ends a word of his, a closing quote or bracket after it or not.
const ASKS = /[^\s?!]\s?\?+["'»)\]]*(?:\s|$)/

/*
 * A sentence of his that opens on a question's words: he dictates, and what he dictates carries no mark. Of his 621
 * messages of 2026-12-15 to 2026-12-24 on this machine, 123 held a question mark and 12 more opened a sentence this
 * way, each a question; « quand », « qui » and « où » opened 4 others, none a question, and are left out.
 */
const OPENS = /(?:^|[.!?…:;\n])\s*(?:est-ce qu|pourquoi\b|qu['’]est-ce|c['’]est quoi)/i

/** Whether a message he typed carries a question of his: a question mark in his own words or a sentence that opens on a question's, what he pasted set aside. */
export function hisQuestion(text: string): boolean {
  const own = text.replace(NOT_HIS_WORDS, ' ')
  return (ASKS.test(own) || OPENS.test(own)) && own.trim().split(/\s+/).length >= 2
}

/** What a question has been told since he typed it: what the turns before said of it, then the running turn's steps from his question on. */
const toldTo = (one: Asked, steps: readonly string[]): string[] => [...(one.heard ?? []), ...steps.slice(one.from ?? 0)]

/** The told steps as his store holds them: joined, with where the longest begins. */
function keptText(told: readonly string[]): { text: string; head?: number } {
  const head = headOf(told)
  return { text: told.join(STEP_JOINT), ...(head > 0 ? { head } : {}) }
}

/**
 * What the running turn has said so far to each question it owes, written on the open question at each step: he reads
 * it in « Réponses » while the turn runs. The answer was written at the turn's end alone, and his questions of
 * 2026-12-24 (13:27:22Z, 13:32:04Z) stayed bare for the three and four minutes their turns still ran.
 */
async function keepSaid($: Held, sessionId: string, steps: readonly string[]): Promise<void> {
  const owed = pending.get(sessionId) ?? []
  if (owed.length === 0) return
  const at = (await nowOf($)).toISOString()
  for (const one of owed) {
    const told = toldTo(one, steps)
    if (told.length > 0) await close($, one, entry => ({ ...entry, said: { ...keptText(told), at } })).catch((err: unknown) => logLine($, 'op-question', `said to ${one.id} not kept: ${messageOf(err)}`))
  }
}

/** The question as his store holds it, and where. */
async function entryOf($: Held, sessionId: string, words: string): Promise<{ entry: OpQuestion; one: Asked }> {
  const now = await nowOf($)
  const at = now.toISOString()
  const name = await nameOf($, sessionId)
  const role = roleOf(name)
  const entry: OpQuestion = {
    v: OPQ_VERSION, id: opQuestionId(sessionId, now), at, words: keptWords(words), excerpt: null,
    session: sessionId, name, role, orchestration: orchestrationFor(role, name, trimmed(await $.env.get('ORCHESTRATOR_REPORTS_TO'))), machine: await machineOf($),
    opened_at: at, status: 'open', answer: null, withdrawn: null,
  }
  return { entry, one: { id: entry.id, path: monthFile(await dataDir($), at) } }
}

/**
 * A message he typed that carries a question: written in his store and tied to the turn that takes it, the running one
 * (its text from here on) or the next to start. The session is told nothing; a store that cannot be written is one log line.
 */
export async function keepTyped($: Held, sessionId: string, text: string, turn: string | null): Promise<void> {
  const words = trimmed(text)
  if (words === null || !hisQuestion(words) || await isLaunchPrompt($, words)) return
  const { entry, one } = await entryOf($, sessionId, words)
  await updateOver(storeIo($), one.path, current => withQuestion(current, entry))
  const running = turn !== null || busy.has(sessionId)
  const kept: Asked = { ...one, typed: true, ...(running ? { from: (said.get(sessionId) ?? []).length } : {}) }
  const into = running ? pending : upcoming
  into.set(sessionId, [...(into.get(sessionId) ?? []), kept])
}

/**
 * Whether these words are the prompt the launcher typed to start this session (`ORCHESTRATOR_PROMPT_FILE`, the file it
 * typed from: iterm_agent.py, build_command): a brief, in the place of his words, kept as a question of his on its first day in service
 * (« # torrent-mate — row 960: … », 2026-12-24). A file that cannot be read tells nothing: the words are his.
 */
async function isLaunchPrompt($: Held, words: string): Promise<boolean> {
  // The host takes a variable's name written out.
  const path = trimmed(await $.env.get('ORCHESTRATOR_PROMPT_FILE'))
  if (path === null) return false
  const typed = await $.fs.read(path).catch(() => null)
  return typeof typed === 'string' && typed.trim() === words
}

/** His command: the question written in his store, then handed to this session. What he reads back. */
export async function ask($: Held, args: unknown): Promise<string> {
  const words = trimmed(args)
  if (words === null) return `Usage : /${QUESTION_COMMAND} <votre question>. La réponse de cette session est gardée dans l'onglet « Réponses ».`
  const sessionId = await $.session.id()
  const { entry, one } = await entryOf($, sessionId, words)
  const at = entry.at
  try {
    await updateOver(storeIo($), one.path, current => withQuestion(current, entry))
  } catch (err) {
    await logLine($, 'op-question', `not kept: ${messageOf(err)}`)
    return `Question non gardée : votre fichier n'a pas pu être écrit (${messageOf(err)}). Rien n'a été envoyé à la session.`
  }
  asked.set(sessionId, [...(asked.get(sessionId) ?? []), one])
  try {
    const drop = fieldsOf(await $.prompt.submit({ text: questionPrompt(entry.id, entry.words) }))?.['drop']
    if (typeof drop === 'string') throw new Error(`the host dropped it: ${drop}`)
  } catch (err) {
    asked.set(sessionId, (asked.get(sessionId) ?? []).filter(kept => kept.id !== one.id))
    const reason = `not handed to the session: ${messageOf(err)}`
    await logLine($, 'op-question', `${entry.id} ${reason}`)
    await close($, one, held => ({ ...held, status: 'withdrawn', withdrawn: { reason, at } })).catch((failed: unknown) => logLine($, 'op-question', `${entry.id} not withdrawn: ${messageOf(failed)}`))
    return `Question non transmise à la session (${messageOf(err)}) : retapez-la.`
  }
  return `Question posée (${entry.id}) : la réponse de cette session sera gardée dans l'onglet « Réponses ».`
}

/** The question prompts a turn takes: the running one's when the host names it or one runs, else the next to start. */
export function promptTaken(sessionId: string, text: string, turn: string | null): void {
  const mine = (asked.get(sessionId) ?? []).filter(one => text.includes(`(${one.id})`))
  if (mine.length === 0) return
  asked.set(sessionId, (asked.get(sessionId) ?? []).filter(one => !mine.includes(one)))
  const into = turn !== null || busy.has(sessionId) ? pending : upcoming
  into.set(sessionId, [...(into.get(sessionId) ?? []), ...mine])
}

/** A main turn started: the questions waiting for the next turn are its own. */
export function turnStarted(sessionId: string): void {
  busy.add(sessionId)
  said.set(sessionId, [])
  const taken = upcoming.get(sessionId) ?? []
  upcoming.delete(sessionId)
  if (taken.length > 0) pending.set(sessionId, [...(pending.get(sessionId) ?? []), ...taken])
}

/**
 * The answers the ended turn owes: its visible text, steps joined (from the step he typed his question at) with where
 * the longest begins, else its final text; none when it was interrupted, and his command's question then stays open. A question kept from a message
 * he typed is never withdrawn by a turn's end: a turn that ends with no answer to it hands it to the next one with what
 * was said since, and the turn that answers records the whole. The host cuts the running turn and starts another when
 * he sends a message it cannot hand to that turn: six of his twelve questions of 2026-12-24 were withdrawn that way,
 * five of them at 13:22:22Z after lines said on the way, and the turn started next answered them a minute later, to no
 * question. A turn whose start was not heard owes what waited for one.
 */
export async function answerFromTurn($: Held, e: { readonly reason?: string; readonly answer?: string }): Promise<void> {
  const sessionId = await $.session.id()
  const waiting = busy.has(sessionId) ? [] : upcoming.get(sessionId) ?? []
  if (waiting.length > 0) upcoming.delete(sessionId)
  busy.delete(sessionId)
  const owed = [...(pending.get(sessionId) ?? []), ...waiting]
  const steps = said.get(sessionId) ?? []
  said.delete(sessionId)
  pending.delete(sessionId)
  if (owed.length === 0) return
  const at = (await nowOf($)).toISOString()
  const left: string[] = []
  for (const one of owed) {
    const since = toldTo(one, steps)
    const whole = keptText(since.length > 0 || steps.length > 0 ? since : [e.answer ?? ''])
    try {
      if (e.reason === 'answer' && whole.text.trim() !== '') await close($, one, ({ said: _told, ...entry }) => ({ ...entry, status: 'answered', answer: { ...whole, at, from: 'message' } }))
      else if (one.typed) {
        left.push(`${one.id} handed to the next turn`)
        upcoming.set(sessionId, [...(upcoming.get(sessionId) ?? []), { id: one.id, path: one.path, typed: true, heard: since }])
      } else left.push(`${one.id} left open`)
    } catch (err) {
      await logLine($, 'op-question', `answer of ${one.id} not recorded: ${messageOf(err)}`)
    }
  }
  if (left.length > 0) await logLine($, 'op-question', `the turn ended without an answer (${e.reason ?? 'no reason'}): ${left.join(', ')}`)
}

export function register(on: On<Held>): void {
  let owned = false
  on('session.start', {}, async ($, e, next) => {
    try {
      await $.command.register({ name: QUESTION_COMMAND, description: 'Ask this session a question; its answer is kept in « Réponses »', argumentHint: '<question>' })
      owned = true
    } catch (err) {
      owned = false
      await logLine($, 'op-question', `/${QUESTION_COMMAND} not registered: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'op-question', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('command.run', { command: QUESTION_COMMAND }, async ($, e, next) => {
    if (!owned) return next(e)
    try {
      return { text: await ask($, e?.args) }
    } catch (err) {
      await logLine($, 'op-question', `command: ${messageOf(err)}`)
      return { text: `Question non posée : ${messageOf(err)}` }
    }
  }).catch(async () => ({ text: 'Question non posée : le plugin orchestrator lui-même a échoué.' }))

  // A prompt as its turn takes it. His question's, handed by the command above, is tied to that turn; a message he
  // typed that carries a question is kept and tied to it too. Beside a prompt he typed, a session with a role other
  // than a worker's is told to write its first line first.
  on('prompt.submit', {}, async ($, e, next) => {
    try {
      if (e.agentId !== undefined) return next(e)
      const sessionId = await $.session.id()
      promptTaken(sessionId, String(e.text ?? ''), turnOf(e))
      const fields = e as Record<string, unknown>
      if (typedByOperator(String(e.origin?.kind ?? '')) && fields['command'] === undefined && fields['isMeta'] !== true) {
        await keepTyped($, sessionId, String(e.text ?? ''), turnOf(e)).catch((err: unknown) => logLine($, 'op-question', `typed question not kept: ${messageOf(err)}`))
        const role = roleOf(await nameOf($, sessionId))
        // A session with no role is outside the method: the module tells it nothing.
        if (role === null || role === 'worker') return next(e)
        return next({ ...e, context: [...(e.context ?? []), FIRST_WORD] })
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
        turnStarted(await $.session.id())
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
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'op-question', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

/** Each step's visible text, kept for the answer the turn owes and written on the questions it owes one to; the response passes on as it came. */
export async function* keepStepText($: Held, e: StreamEvents['turn.step'], next: StreamNext<StreamEvents['turn.step']>): AsyncGenerator<unknown, unknown> {
  const response = yield* next(e)
  if (e.agentId !== undefined) return response
  try {
    const text = (response as { answer?: unknown } | null)?.answer
    if (typeof text === 'string' && text.trim() !== '') {
      const sessionId = await $.session.id()
      const steps = [...(said.get(sessionId) ?? []), text]
      said.set(sessionId, steps)
      await keepSaid($, sessionId, steps)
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
