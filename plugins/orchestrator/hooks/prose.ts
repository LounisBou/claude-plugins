// hooks/prose.ts
// A question written to the operator in a turn's answer instead of asked with `ask`, or a need of the session's stated
// there with no question open: it waits in a tab nobody reads (seen 2026-12-02: an auditor wrote three in four hours,
// none in the pane). The stop gate refuses it once (guards.ts), and the turn's end raises what its answer still holds
// on the session's shown file, which the « Questions » tab draws. A sentence the session took out after the refusal is
// none: it was no question for him, or `ask` now carries it (seen 2026-12-23: of ten refusals not followed by `ask`,
// nine sentences were taken out, each raised all the same, one for eleven hours; the tenth stayed in the answer). It
// stays until the operator types in that tab, or a turn of the session asks with `ask`. A question of the session's restated is none (seen 2026-12-10), nor a recall of one still open, whatever
// session asked it (seen 2026-12-16).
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

// A fenced block that closes, from its opening line (three marks or more, alone on their line or under a list mark,
// then a word naming the language) to the line that closes it (the same mark, as many or more, alone). A fence that
// pairs with no such line opens nothing here.
const CLOSED_BLOCK = /^[ \t]*(?:(?:[-*+]|\d+\.)[ \t]+)?((`|~)\2{2,})[^`\n]*$[\s\S]*?^[ \t]*\1\2*[ \t]*$/gm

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

const LIST_MARK = /^\s*(?:[-*+]|\d+\.)\s+/

// The sentences of one line, each bare of its list mark, its label and its emphasis.
const sentencesOf = (line: string): string[] => line.split(/(?<=[.!?][*_)\]]*)\s+/)
  .map(sentence => sentence.trim().replace(LIST_MARK, '').replace(/^_[^_]+_\s*:\s*/, '').replace(/\*\*/g, '').replace(/[*_)\]\s]+$/, ''))

// The sentences of a text's own words that end in « ? » and hold a word, however short (« On merge ? »).
function questionsOf(text: string): string[] {
  return ownWords(text).split('\n').flatMap(sentencesOf).filter(sentence => sentence.endsWith('?') && /\p{L}/u.test(sentence))
}

// What the session says it lacks from him, stated and not asked (seen 2026-12-22: « il me manque toujours : la photo du
// câblage… » ended a turn over a to-do dated ahead, and he read it as nothing asked of him). First person, or said to be
// of his part, so that what it reports of another's need is none; « il ne me manque rien » denies one.
const NEED = /\bme (?:manque|manquent|faut|faudra|faudrait)\b(?!(?: plus)? rien\b)|\bj['’]ai (?:(?:encore|toujours) )?besoin d|\bI (?:still )?need (?:\S+ ){0,3}from you\b|\bI (?:still )?need your\b|\bwaiting on you for\b|\bil manque (?:(?!\brien\b)[^.!?;:,])*\bde (?:ta|votre) part\b/i
// A session narrates its own needs too (« il me faudra relancer un agent »), and a turn refused for one costs a turn: a
// need is one of him only when its sentence addresses him or opens a list.
const HIM = /(?<!\p{L})(?:vous|votre|vos|toi|tu|ton|ta|tes|you|your)(?!\p{L})/iu

// What it asks him to tell it, with no « ? » (seen in the transcripts of 2026-12-16 to 2026-12-21, nine turn ends:
// « dites-moi si vous avez ce matériel », « dis-moi si tu veux que je le fasse »): the form itself addresses him.
const TELL = /(?<!\p{L})(?:dis|dites)[- ]moi(?!\p{L})|(?<!\p{L})à (?:toi|vous) de (?:me )?dire(?!\p{L})|\btell me (?:if|whether|which|what|when|where)\b|\blet me know\b/iu

// The items of the list that follows line `at`, blank lines before it skipped.
function listUnder(lines: readonly string[], at: number): string[] {
  const rest = lines.slice(at + 1)
  const first = rest.findIndex(line => line.trim() !== '')
  if (first < 0) return []
  const items = rest.slice(first)
  const end = items.findIndex(line => !LIST_MARK.test(line))
  return items.slice(0, end < 0 ? items.length : end).flatMap(item => sentencesOf(item.replace(LIST_MARK, '')))
}

// The sentences of `text`'s own words that state a need of him; one that opens a list carries its items.
function needsOf(text: string): string[] {
  const lines = ownWords(text).split('\n')
  return lines.flatMap((line, at) => sentencesOf(line).filter(sentence => NEED.test(sentence) || TELL.test(sentence)).flatMap((sentence) => {
    const items = sentence.endsWith(':') ? listUnder(lines, at) : []
    return items.length > 0 || HIM.test(sentence) || TELL.test(sentence) ? [[sentence, ...items].join(' ')] : []
  }))
}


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

// An open question's id written as code would be dropped with the rest of what is quoted.
const bareIds = (text: string, open: readonly Asked[]): string => open.reduce((bare, one) => bare.replaceAll(`\`${one.id}\``, one.id), text)

/**
 * The questions `answer` puts to him in its own words: those of its last paragraph, what the turn closes on, and those
 * of an earlier one that address him (seen 2026-12-16: « Avez-vous un PICkit ? », then a paragraph on something else);
 * any other sentence ending in « ? » above the last paragraph reports. All but those that are whole questions of the
 * fields of one stored with `ask` (`asked`), whose block the answer rightly shows, those that restate one of
 * the session's own questions (`own`), which its wait already carries, and those that recall one of `open`.
 */
export function proseQuestions(answer: string, asked: readonly string[] = [], own: readonly string[] = [], open: readonly Asked[] = []): string[] {
  const stored = new Set(asked.flatMap(questionsOf).map(letters))
  // A fenced block that closes is taken out before the cut, a mark left where it stood: a blank line it holds cuts no
  // paragraph. One that does not close is left to its paragraph, which `ownWords` reads to its end.
  const paragraphs = bareIds(answer, open).replace(CLOSED_BLOCK, '…').split(/\n[ \t]*\n/).filter(paragraph => paragraph.trim() !== '')
  const found = [...paragraphs.slice(0, -1).flatMap(questionsOf).filter(sentence => HIM.test(sentence)), ...questionsOf(paragraphs.at(-1) ?? '')]
  return [...new Set(found)]
    .filter(sentence => !stored.has(letters(sentence)) && !own.some(ask => restates(sentence, ask)) && !open.some(one => recalls(sentence, one)))
}

/**
 * The needs `answer` states to the operator, wherever it puts them, but those a question stored with `ask` carries
 * (`asked`, its block shown), those restating one of the session's own questions (`own`) and those recalling one of
 * `open`.
 */
export function proseNeeds(answer: string, asked: readonly string[] = [], own: readonly string[] = [], open: readonly Asked[] = []): string[] {
  const stored = new Set(asked.flatMap(needsOf).map(letters))
  return needsOf(bareIds(answer, open))
    .filter(need => !stored.has(letters(need)) && !own.some(ask => restates(need, ask)) && !open.some(one => recalls(need, one)))
}

// The questions the session asked with `ask`, whatever their state: a restatement after the answer is no new one.
const ownAsks = (entries: readonly Asked[], sessionId: string): string[] => entries.filter(entry => entry.sender.session === sessionId).map(entry => entry.ask)

// Every text of the stored questions a message may rightly show: their fields and their block.
const askedTexts = (entries: readonly Asked[]): string[] =>
  entries.flatMap(entry => [entry.subject, entry.context, entry.ask, ...entry.choices.map(choice => choice.text), entry.why ?? '', entry.blocks])

const stillOpen = (entries: readonly Asked[]): Asked[] => entries.filter(entry => entry.status === 'open')

// What `text` puts to the operator without `ask`: its questions, and, no question of the session's being open for him to
// answer, the needs it states.
function unasked(text: string, entries: readonly Asked[], sessionId: string): string[] {
  const open = stillOpen(entries)
  const waiting = open.some(entry => entry.sender.session === sessionId)
  const asked = askedTexts(entries)
  const own = ownAsks(entries, sessionId)
  return [...new Set([...proseQuestions(text, asked, own, open), ...(waiting ? [] : proseNeeds(text, asked, own, open))])]
}

/** What `message` puts to the operator in prose, the session's stored asks read now: the stop gate refuses a turn end that carries any. */
export async function proseQuestionsOf($: Held, sessionId: string, message: string): Promise<string[]> {
  return unasked(message, await readAsked($), sessionId)
}

// The notices kept but those that restate a question of the session's.
const unrestated = (prose: readonly ProseQuestion[], own: readonly string[]): ProseQuestion[] => prose.filter(one => !own.some(ask => restates(one.text, ask)))

// The turn's end: the questions of its answer, added to those kept, a turn that asked with `ask` replacing the
// earlier ones. A worker's answer, with or without a status line, goes to the session that launched it,
// never to the operator.
async function note($: Held, answer: string, askedByIt: () => boolean): Promise<void> {
  const sessionId = await $.session.id()
  const role = roleOf((await selfOf($, sessionId)).name)
  if (role === 'worker') return
  const entries = await readAsked($)
  const own = ownAsks(entries, sessionId)
  const at = new Date().toISOString()
  const found: ProseQuestion[] = unasked(answer, entries, sessionId).map(text => ({ at, text: text.slice(0, TEXT_CAP) }))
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
