// hooks/prose.ts
// A question written to the operator in a turn's answer instead of asked with `ask`: it waits in a tab nobody
// reads (seen 2026-12-02: an auditor wrote three in four hours, none in the pane). The turn's end raises it on the
// session's shown file, which the supervision pane draws; nothing is refused. It stays until the operator types in
// that tab, or a turn of the session asks with `ask`.
import { askedThisTurn, readAsked } from './question.ts'
import { typedByOperator } from './models-guard.ts'
import { fieldsOf, messageOf, type Host, type On } from './host.ts'
import { logLine } from './module-io.ts'
import { roleOf } from './session-name.ts'
import { publishShown, selfOf, type ProseQuestion } from './supervision.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt'>

// What a session keeps of them: the latest ones, each cut.
const KEPT = 3
const TEXT_CAP = 300

// The text with what is not the session's own words dropped: fenced code, headings, table and quoted lines, and
// anything between quotes or backticks — a question of the operator's that the session quotes back is not its own.
function ownWords(text: string): string {
  return text
    .replace(/^\s*(```|~~~)[\s\S]*?(^\s*\1\s*$|(?![\s\S]))/gm, '')
    .replace(/^\s*[>|#].*$/gm, '')
    .replace(/«[^»]*»|“[^”]*”|"[^"\n]*"|`[^`\n]*`/g, '…')
    .replace(/https?:\/\/\S+/g, '…')
}

const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

// The sentences of a text's own words, one per entry, a list marker, a label and emphasis taken off.
function sentencesOf(text: string): string[] {
  return ownWords(text).split('\n')
    .flatMap(line => line.split(/(?<=[.!?][*_)\]]*)\s+/))
    .map(sentence => sentence.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '').replace(/^_[^_]+_\s*:\s*/, '').replace(/\*\*/g, '').replace(/[*_)\]\s]+$/, ''))
    .filter(sentence => sentence !== '')
}

// The sentences of a text's own words that end in « ? » and hold a word, however short (« On merge ? »).
const isQuestion = (sentence: string): boolean => sentence.endsWith('?') && /\p{L}/u.test(sentence)
const questionsOf = (text: string): string[] => sentencesOf(text).filter(isQuestion)

/**
 * The question `answer` closes on, in its own words: a sentence that reports or quotes, earlier in the text, is
 * not one asked of the operator. None when it is a whole question of the fields of one stored with `ask`
 * (`asked`), whose block the answer rightly shows.
 */
export function proseQuestions(answer: string, asked: readonly string[] = []): string[] {
  const stored = new Set(asked.flatMap(questionsOf).map(letters))
  const closing = sentencesOf(answer).at(-1)
  return closing !== undefined && isQuestion(closing) && !stored.has(letters(closing)) ? [closing] : []
}

// The turn's end: its questions added to those kept, a turn that asked with `ask` replacing the earlier ones. A
// worker's answer, with or without a status line, goes to the session that launched it, never to the operator.
async function note($: Held, answer: string, askedByIt: () => boolean): Promise<void> {
  const sessionId = await $.session.id()
  const role = roleOf((await selfOf($, sessionId)).name)
  if (role === null || role === 'worker') return
  const asked = (await readAsked($)).flatMap(entry => [entry.subject, entry.context, entry.ask, ...entry.choices.map(choice => choice.text), entry.why ?? '', entry.blocks])
  const at = new Date().toISOString()
  const found: ProseQuestion[] = proseQuestions(answer, asked).map(text => ({ at, text: text.slice(0, TEXT_CAP) }))
  const replaces = askedByIt()
  await publishShown($, sessionId, shown => {
    const held = replaces ? [] : shown.prose ?? []
    if (found.length === 0 && held.length === (shown.prose ?? []).length) return null
    return { prose: [...held.filter(one => !found.some(other => other.text === one.text)), ...found].slice(-KEPT) }
  })
}

export function register(on: On<Held>): void {
  // The latest main turn to start, and whether the one before it asked: a queued message's turn starts while an
  // end still runs. This hook is registered ahead of the question module's, which empties that at a start.
  let latest: unknown = null
  let askedBefore = false
  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) {
      askedBefore = askedThisTurn()
      latest = fieldsOf(e)?.['turnId'] ?? null
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'prose', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId && (e.reason ?? 'answer') === 'answer') {
      try {
        await note($, String(e.answer ?? ''), () => (latest === null || latest === e.turnId ? askedThisTurn() : askedBefore))
      } catch (err) {
        await logLine($, 'prose', messageOf(err))
      }
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'prose', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // He typed in this tab: he has read what it wrote.
  on('prompt.submit', {}, async ($, e, next) => {
    try {
      if (typedByOperator(String(e.origin?.kind ?? ''))) await publishShown($, await $.session.id(), shown => ((shown.prose?.length ?? 0) > 0 ? { prose: [] } : null))
    } catch (err) {
      await logLine($, 'prose', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'prose', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
