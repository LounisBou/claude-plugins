// The round's questions as the host's question box takes them (AskUserQuestion), for
// `round --box`: the list of what waits on the operator, the boxes ready to pass as they stand,
// and the questions the box cannot hold. The limits are the host's own schema's (read in the
// 2.1.332 build): 1 to 4 questions a call, 2 to 4 options a question (several picks included), a header of 12 characters, question
// texts unique in a call, option labels unique in a question; the host adds « Other », a free text
// field, and answers each question with a text.

const QUESTIONS_A_SCREEN = 4
const OPTIONS_A_BOX = 4

/** One question's box, as AskUserQuestion takes it. */
export type Box = { question: string; header: string; options: { label: string; description: string }[]; multiSelect: boolean }

/** One screen: the call's input, and the round ids of its questions, in the same order. */
export type Screen = { ids: string[]; call: { questions: Box[] } }

export type Boxes = { waiting: string[]; screens: Screen[]; chat: { id: string; question: string }[] }

/** What the session does with the boxes, printed beside them: the command and the skill only point here. */
export const BOX_HOW = 'Before the first box, write the `waiting` lines as one short list. Then the first of `screens` alone: re-verify its items on their artifacts '
  + '(one found settled leaves the call), call AskUserQuestion with its `call` as it stands, and `settle` each of its `ids`, in the questions\' order, `answered-here`: '
  + 'the answer is the letter each tapped label opens with (several: « A, C »), any other text his words as given. A box he dismisses settles nothing and ends the round. '
  + 'The screens and their numbers are those of this first listing: before each later screen, run the same command again only to drop from that screen the ids it no longer gives; '
  + 'an id new to it is announced and added as the round\'s rule says. A question he left unanswered is not asked twice. '
  + 'A `chat` entry, which the box cannot hold, is asked in the chat, in its place in the count.'

type Entry = Record<string, unknown>
type Choice = { letter: string; text: string }

const said = (value: unknown): string => (typeof value === 'string' ? value : '')

function choiceOf(value: unknown): Choice | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { letter, text } = value as Record<string, unknown>
  return typeof letter === 'string' && typeof text === 'string' ? { letter, text } : undefined
}

/** The choices of a question `ask` stored (`v` 2) that a box can offer: two or more; else none. */
function offered(entry: Entry): Choice[] {
  const read = entry['v'] === 2 && Array.isArray(entry['choices']) ? entry['choices'] : []
  const choices = read.flatMap(value => choiceOf(value) ?? [])
  return choices.length === read.length && choices.length >= 2 ? choices : []
}

/** The box of one question: its recommended choice first and marked, a choice past the fourth written whole in the question. */
function boxOf(entry: Entry, choices: readonly Choice[], number: { i: number; n: number }): Box {
  const recommended = said(entry['recommended'])
  const sorted = [...choices].sort((a, b) => Number(b.letter === recommended) - Number(a.letter === recommended))
  const beyond = sorted.slice(OPTIONS_A_BOX)
  // The host may show him the box alone: each question stands on its own.
  const question = [
    `Question ${number.i}/${number.n} — from ${said(entry['from'])}`,
    said(entry['subject']), said(entry['context']), said(entry['ask']),
    `Blocks: ${said(entry['blocks'])}`,
    ...beyond.map(choice => `Not among the options, type ${choice.letter} in « Other »: ${choice.letter} — ${choice.text}`),
  ].join('\n')
  return {
    question,
    header: `Q ${number.i}/${number.n}`,
    options: sorted.slice(0, OPTIONS_A_BOX).map(choice => choice.letter === recommended
      ? { label: `${choice.letter} — ${choice.text} (Recommended)`, description: said(entry['why']) }
      : { label: `${choice.letter} — ${choice.text}`, description: '' }),
    multiSelect: entry['multi'] === true,
  }
}

/** The boxes of the questions given, in their order, numbered over all of them. */
export function boxesOf(entries: readonly Entry[]): Boxes {
  const waiting: string[] = []
  const boxed: { id: string; box: Box }[] = []
  const chat: Boxes['chat'] = []
  for (const [at, entry] of entries.entries()) {
    const number = { i: at + 1, n: entries.length }
    const id = said(entry['id'])
    const from = said(entry['from'])
    const blocks = said(entry['blocks']) || '-'
    const subject = said(entry['subject']) || (said(entry['question']).split('\n')[0] ?? '')
    waiting.push(`${number.i}/${number.n} — ${from} — ${subject} — blocks: ${blocks}`)
    const choices = offered(entry)
    if (choices.length > 0) boxed.push({ id, box: boxOf(entry, choices, number) })
    else chat.push({ id, question: `Question ${number.i}/${number.n} — from ${from}\n${said(entry['question'])}\nBlocks: ${blocks}` })
  }
  const screens: Screen[] = []
  for (let at = 0; at < boxed.length; at += QUESTIONS_A_SCREEN) {
    const some = boxed.slice(at, at + QUESTIONS_A_SCREEN)
    screens.push({ ids: some.map(one => one.id), call: { questions: some.map(one => one.box) } })
  }
  return { waiting, screens, chat }
}
