// hooks/prose.ts
// A question written to the operator in a turn's answer instead of asked with `ask`: it waits in a tab nobody
// reads (seen 2026-12-02: an auditor wrote three in four hours, none in the pane). The turn's end raises it on the
// session's shown file, which the « Questions » tab draws; nothing is refused. It stays until the operator types in
// that tab, or a turn of the session asks with `ask`. A question of the session's restated is none (seen 2026-12-10),
// nor a recall of one still open, whatever session asked it (seen 2026-12-16).
import { askedThisTurn, readAsked, type Asked } from './question.ts'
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

// The sentences of a text's own words that end in « ? » and hold a word, however short (« On merge ? »).
function questionsOf(text: string): string[] {
  return ownWords(text).split('\n')
    .flatMap(line => line.split(/(?<=[.!?][*_)\]]*)\s+/))
    .map(sentence => sentence.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '').replace(/^_[^_]+_\s*:\s*/, '').replace(/\*\*/g, '').replace(/[*_)\]\s]+$/, ''))
    .filter(sentence => sentence.endsWith('?') && /\p{L}/u.test(sentence))
}

// The last paragraph of a text: what the turn closes on. A sentence ending in « ? » in an earlier paragraph reports,
// it does not ask the operator.
const lastParagraph = (text: string): string => text.split(/\n[ \t]*\n/).filter(paragraph => paragraph.trim() !== '').at(-1) ?? ''

// A question the session asked with `ask`, restated in its own words (« Ma question précédente reste ouverte :
// puis-je … ? », seen 2026-12-10): it holds half the significant words of that question, two at least. Measured
// over two days of turn ends on three machines: the four restatements held 0.80 to 1.00 of them, the sixteen
// questions never asked with `ask` less than half.
const SIGNIFICANT_LETTERS = 4
const RESTATED_SHARE = 0.5
const RESTATED_FLOOR = 2
const significant = (text: string): Set<string> => new Set(text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= SIGNIFICANT_LETTERS))

/** Whether `sentence` restates the question `ask`, the words `ask` quotes left out as the sentence's are. */
function restates(sentence: string, ask: string): boolean {
  const said = significant(sentence)
  const asked = [...significant(ownWords(ask))]
  const shared = asked.filter(word => said.has(word)).length
  return shared >= RESTATED_FLOOR && shared >= asked.length * RESTATED_SHARE
}

// A question still open, recalled: the sentence holds its id, or names its asker and restates it (a coordinator
// recalls the ones it relays, which are not its own).
function recalls(sentence: string, open: Asked): boolean {
  const asker = letters(open.sender.name)
  return sentence.includes(open.id) || (asker !== '' && letters(sentence).includes(asker) && restates(sentence, open.ask))
}

/**
 * The questions the last paragraph of `answer` puts in its own words, but those that are whole questions of the
 * fields of one stored with `ask` (`asked`), whose block the answer rightly shows, those that restate one of
 * the session's own questions (`own`), which its wait already carries, and those that recall one of `open`.
 */
export function proseQuestions(answer: string, asked: readonly string[] = [], own: readonly string[] = [], open: readonly Asked[] = []): string[] {
  const stored = new Set(asked.flatMap(questionsOf).map(letters))
  // An open question's id written as code would be dropped with the rest of what is quoted.
  const bare = open.reduce((text, one) => text.replaceAll(`\`${one.id}\``, one.id), answer)
  return questionsOf(lastParagraph(bare))
    .filter(sentence => !stored.has(letters(sentence)) && !own.some(ask => restates(sentence, ask)) && !open.some(one => recalls(sentence, one)))
}

// The questions the session asked with `ask`, whatever their state: a restatement after the answer is no new one.
const ownAsks = (entries: readonly Asked[], sessionId: string): string[] => entries.filter(entry => entry.sender.session === sessionId).map(entry => entry.ask)

// Every text of the stored questions a message may rightly show: their fields and their block.
const askedTexts = (entries: readonly Asked[]): string[] =>
  entries.flatMap(entry => [entry.subject, entry.context, entry.ask, ...entry.choices.map(choice => choice.text), entry.why ?? '', entry.blocks])

const stillOpen = (entries: readonly Asked[]): Asked[] => entries.filter(entry => entry.status === 'open')

/** The questions the last paragraph of `message` puts to the operator in prose, the session's stored asks read now: the stop gate refuses a turn end that carries one. */
export async function proseQuestionsOf($: Held, sessionId: string, message: string): Promise<string[]> {
  const entries = await readAsked($)
  return proseQuestions(message, askedTexts(entries), ownAsks(entries, sessionId), stillOpen(entries))
}

// The notices kept but those that restate a question of the session's.
const unrestated = (prose: readonly ProseQuestion[], own: readonly string[]): ProseQuestion[] => prose.filter(one => !own.some(ask => restates(one.text, ask)))

// The turn's end: its questions, those of its refused stops too, added to those kept, a turn that asked with `ask`
// replacing the earlier ones. A worker's answer, with or without a status line, goes to the session that launched it,
// never to the operator.
async function note($: Held, answer: string, carried: readonly string[], askedByIt: () => boolean): Promise<void> {
  const sessionId = await $.session.id()
  const role = roleOf((await selfOf($, sessionId)).name)
  if (role === null || role === 'worker') return
  const entries = await readAsked($)
  const asked = askedTexts(entries)
  const own = ownAsks(entries, sessionId)
  const at = new Date().toISOString()
  const found: ProseQuestion[] = [...new Set(proseQuestions([...carried, answer].join('\n'), asked, own, stillOpen(entries)))].map(text => ({ at, text: text.slice(0, TEXT_CAP) }))
  const replaces = askedByIt()
  await publishShown($, sessionId, shown => {
    const held = replaces ? [] : unrestated(shown.prose ?? [], own)
    if (found.length === 0 && held.length === (shown.prose ?? []).length) return null
    return { prose: [...held.filter(one => !found.some(other => other.text === one.text)), ...found].slice(-KEPT) }
  })
}

export function register(on: On<Held>): void {
  // The latest main turn to start, and whether the one before it asked: a queued message's turn starts while an
  // end still runs. This hook is registered ahead of the question module's, which empties that at a start.
  let latest: unknown = null
  let askedBefore = false
  // What the turn's stops carried: a stop the gate refuses goes on in the same turn, and `turn.complete` holds only
  // the last text, so a question written before the refusal would never reach the pane.
  let stopped: string[] = []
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

  on('classic.Stop', {}, async (_$, e, next) => {
    if (e.last_assistant_message) stopped.push(e.last_assistant_message)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'prose', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    const carried = e.agentId ? [] : stopped
    if (!e.agentId) stopped = []
    if (!e.agentId && (e.reason ?? 'answer') === 'answer') {
      try {
        await note($, String(e.answer ?? ''), carried, () => (latest === null || latest === e.turnId ? askedThisTurn() : askedBefore))
      } catch (err) {
        await logLine($, 'prose', messageOf(err))
      }
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'prose', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // He typed in this tab: he has read what it wrote. Any other prompt, the answer to a question of the session's
  // given in the pane or through another session among them: a notice restating one of its questions leaves.
  on('prompt.submit', {}, async ($, e, next) => {
    try {
      const sessionId = await $.session.id()
      if (typedByOperator(String(e.origin?.kind ?? ''))) await publishShown($, sessionId, shown => ((shown.prose?.length ?? 0) > 0 ? { prose: [] } : null))
      else {
        const own = ownAsks(await readAsked($), sessionId)
        await publishShown($, sessionId, shown => {
          const kept = unrestated(shown.prose ?? [], own)
          return kept.length === (shown.prose ?? []).length ? null : { prose: kept }
        })
      }
    } catch (err) {
      await logLine($, 'prose', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'prose', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
