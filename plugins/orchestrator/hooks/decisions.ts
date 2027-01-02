// hooks/decisions.ts
// How the operator settles a card of « Décisions » from the tab (for-you-pane.ts): what each kind asks of him in one
// sentence, the buttons it has, and what a press does. A trial asked of him is a to-do's wait: his press writes it in its
// holder's list (todo.ts), put off to an hour he picks or answered, and tells the holder. Any other kind has no list: his
// press is kept in `decisions.jsonl` under the data root, his word for whoever checks it, and sent to the session of the card.
// Code never acts in his place: the session told does the work.
import { updateOver } from '../core/store-io.ts'
import { dataDir, logLine, storeIo } from './module-io.ts'
import { isAbsent, textOf } from './op-question.ts'
import { answerByHim, closeByHim, postponeByHim, tellByHim } from './todo.ts'
import { DROPPED } from './todo-format.ts'
import type { Host } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt'>

export const DECISIONS_FILE = 'decisions.jsonl'
// The presses kept: the file says what was decided lately, no history.
const KEPT = 200
/** How long a card he answered is left to its session before it asks him again. */
export const ANSWERED_MS = 60 * 60 * 1000

/** A card as a press needs it: its kind, its subject, the session it is from, and the to-do of a trial. */
export type Card = { kind: string; what: string; tab: string; todo?: { holder: string; id: number } }

/** A button: its label, what the session is told when it is pressed (none: the tab alone acts), and whether it takes a second press. */
export type Choice = { id: string; label: string; says?: string; twice?: true }

const ASK_PLAINLY = 'He does not understand what this asks of him. Ask him again with `ask`: what he has to do, step by step, in plain words, where, with full addresses, and what he should see.'
const EXPLAIN: Choice = { id: 'explain', label: 'Expliquez-moi', says: ASK_PLAINLY }

const CHOICES: Readonly<Record<string, readonly Choice[]>> = {
  trial: [
    { id: 'done', label: 'C’est fait', says: 'He says it is done. Read the result yourself, then carry on or close the to-do.' },
    { id: 'fails', label: 'Ça ne marche pas', says: 'He tried and it does not work. Look for the cause yourself first; what only he saw, ask it with `ask`.' },
    EXPLAIN,
    { id: 'later', label: 'Plus tard' },
    { id: 'drop', label: 'Abandonner', twice: true },
  ],
  merge: [
    { id: 'merge', label: 'Fusionner', says: 'He gives his word to merge it. Merge it once its checks are green.', twice: true },
    { id: 'refuse', label: 'Ne pas fusionner', says: 'He refuses this merge. Ask him with `ask` what is to change, unless it is already said.' },
    EXPLAIN,
  ],
  finding: [
    { id: 'fix', label: 'À corriger', says: 'He wants it corrected.' },
    { id: 'leave', label: 'À laisser', says: 'He leaves it as it is: close it on these words.' },
    EXPLAIN,
  ],
  build: [
    { id: 'finish', label: 'Terminer ces lignes', says: 'He wants the rows outside the goals finished.' },
    { id: 'leave', label: 'Les abandonner', says: 'He drops the rows outside the goals: close them on these words.', twice: true },
    EXPLAIN,
  ],
}

/** The buttons of a kind; none where the tab can settle nothing. */
export const choicesOf = (kind: string): readonly Choice[] => CHOICES[kind] ?? []

/** What a card asks of him, in one sentence; null for a trial, whose own words say it. */
export function asksOf(kind: string, tab: string): string | null {
  switch (kind) {
    case 'dialog': return `accepter ou refuser cette commande, dans l’onglet « ${tab} » : elle ne peut pas l’être d’ici.`
    case 'merge': return 'accepter ou refuser cette fusion.'
    case 'finding': return 'dire si ce défaut est à corriger.'
    case 'build': return 'dire quoi faire des lignes qui restent.'
    default: return null
  }
}

const PARIS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const HOUR = 60 * 60 * 1000

// The wall clock of Paris at an instant, as if it were UTC: the difference between the two is the offset.
function wall(at: number): Date {
  const part = Object.fromEntries(PARIS.formatToParts(new Date(at)).map(one => [one.type, Number(one.value)]))
  return new Date(Date.UTC(part['year']!, part['month']! - 1, part['day'], part['hour'], part['minute']))
}

// The instant it is `hour` o'clock in Paris, `days` after the day of `now`.
function parisAt(now: number, days: number, hour: number): number {
  const day = wall(now)
  const wanted = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + days, hour)
  const near = wanted - (wall(wanted).getTime() - wanted)
  return near - (wall(near).getTime() - wanted)
}

/** The hours he can put a trial off to, each ahead of `now`. */
export function laterTimes(now: number): { id: string; label: string; at: number }[] {
  return [
    { id: 'hour', label: 'Dans 1 h', at: now + HOUR },
    { id: 'evening', label: 'Ce soir, 20 h', at: parisAt(now, 0, 20) },
    { id: 'tomorrow', label: 'Demain, 9 h', at: parisAt(now, 1, 9) },
  ].filter(one => one.at > now)
}

/** The hour of Paris, `18 h 40`. */
export function parisHour(at: number): string {
  const day = wall(at)
  return `${day.getUTCHours()} h ${String(day.getUTCMinutes()).padStart(2, '0')}`
}

export type Decision = { at: string; kind: string; what: string; tab: string; answer: string }

/** The presses kept, the last one last; what is not read is said by the caller's log, never an error of the tab. */
export async function readDecisions($: Host<'env' | 'fs' | 'plugin' | 'process'>): Promise<Decision[]> {
  const text = await textOf($, `${await dataDir($)}/${DECISIONS_FILE}`)
  if (typeof text !== 'string') {
    await logLine($, 'supervision', `decisions: not read: ${text.error}`)
    return []
  }
  return text.split('\n').flatMap(line => {
    try {
      const one = JSON.parse(line) as Partial<Decision> | null
      return one && typeof one.at === 'string' && typeof one.kind === 'string' && typeof one.what === 'string' && typeof one.tab === 'string' && typeof one.answer === 'string' ? [one as Decision] : []
    } catch {
      return []
    }
  })
}

/** His last answer to a card, while its session still has the time to act on it. */
export const answeredFor = (kept: readonly Decision[], card: Card, now: number): Decision | undefined =>
  kept.findLast(one => one.kind === card.kind && one.tab === card.tab && one.what === card.what && now - Date.parse(one.at) < ANSWERED_MS)

/** What the session of a card is told. */
export const toldText = (card: Card, label: string, says: string, now: number): string =>
  `[module] The operator pressed « ${label} » in his « Décisions » tab at ${parisHour(now)} (Paris), on: ${card.what}\n${says}`

/** His press on a card: null once done, else why it could not be. `until`: the hour a trial is put off to. */
export async function decide($: Held, card: Card, choice: Choice, now: number, until?: number): Promise<string | null> {
  const at = new Date(now)
  if (card.todo) {
    const { holder, id } = card.todo
    if (choice.id === 'drop') return closeByHim($, holder, id, `${DROPPED}son choix, depuis « Décisions », ${at.toISOString()}`, at, true)
    if (until !== undefined) return postponeByHim($, holder, id, new Date(until))
    return answerByHim($, holder, id, `« ${choice.label} » at ${parisHour(now)} (Paris)`, toldText(card, choice.label, choice.says ?? '', now), at)
  }
  const line: Decision = { at: at.toISOString(), kind: card.kind, what: card.what, tab: card.tab, answer: choice.label }
  const path = `${await dataDir($)}/${DECISIONS_FILE}`
  const why = await tellByHim($, card.tab, toldText(card, choice.label, `${choice.says ?? ''} His press is kept in ${path}.`, now))
  if (why !== null) return why
  await updateOver(storeIo($), path, current => [...(current ?? '').split('\n').filter(one => one !== '').slice(1 - KEPT), JSON.stringify(line)].join('\n') + '\n')
  return null
}
