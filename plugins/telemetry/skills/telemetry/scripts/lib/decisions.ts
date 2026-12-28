// What became of the operator's answers: for each way he answered a recommendation, how many of the
// questions name the work they decide, and how many of those saw a fix name the same work after. A
// question and a fix are joined on a pull request both name, or on a row of the asker's dispatch
// record marked `escaped`. It counts what followed, never why: a fix that names a pull request may
// correct something the question did not decide. Each question is followed for the same time, and
// one too recent for it is left out of the rate.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { num, record, text } from './manifest.ts'
import { dayFiles, eventsDir, parseEvent } from './store.ts'

/** How long after its answer a question's work is followed. */
export const FOLLOWED_DAYS = 14
/** Under this many followed questions a group's rate says nothing. */
export const RATE_MIN = 30

/** The ways a recommendation is answered: its letter, words that open on it, another choice, words that name none. */
export const ANSWER_KINDS = ['followed', 'followed with words', 'another choice', 'own words'] as const
export type AnswerKind = typeof ANSWER_KINDS[number]

export interface Outcome {
  readonly kind: AnswerKind
  readonly questions: number
  /** Those that name a pull request or a row. */
  readonly named: number
  /** Those named and old enough to have been followed for FOLLOWED_DAYS. */
  readonly followed: number
  /** Those followed whose work a fix named in that time. */
  readonly fixed: number
}

export interface Decisions {
  readonly version: 1
  readonly since: string
  /** Answered questions with no recommendation, counted apart. */
  readonly unrecommended: number
  readonly outcomes: readonly Outcome[]
}

interface Question {
  readonly at: number
  readonly kind: AnswerKind
  readonly asker: string
  readonly pulls: ReadonlySet<string>
  readonly rows: ReadonlySet<string>
}

/** A work named by a fix: a pull request, or a row of the record of the orchestrator `asker`. */
interface Fix {
  readonly at: number
  readonly pull?: string
  readonly row?: string
  readonly session?: string
}

const DAY_MS = 86_400_000
const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter(word => typeof word === 'string') : [])
/** A pull request by its repository's own name and its number; none for a bare `#N`, which names no repository. */
const pullKey = (name: string): string[] => {
  const [, repo, pr] = /^(?:.*\/)?([^/#]+)#(\d+)$/.exec(name) ?? []
  return repo === undefined || pr === undefined ? [] : [`${repo.toLowerCase()}#${pr}`]
}
/** An orchestrator's name without the mark of its session: a successor keeps the first and changes the second. */
const nameOf = (title: string): string => title.replace(/\s*\[[^\]]*\]$/, '')

function answerKind(e: Record<string, unknown>, recommended: string): AnswerKind {
  const chosen = words(e['chosen'])[0]
  if (chosen === recommended) return 'followed'
  if (chosen !== undefined && chosen !== 'other') return 'another choice'
  const opening = text(e['opening'])
  if (opening === undefined) return 'own words'
  return opening === recommended ? 'followed with words' : 'another choice'
}

/** The outcomes of the questions answered since `since`, read from this machine's day files. */
export function decisions(stateDir: string, since: number, now: number): Decisions {
  const questions = new Map<string, Question>()
  const fixes: Fix[] = []
  const titles = new Map<string, string>()
  let unrecommended = 0
  const dir = eventsDir(stateDir)
  for (const name of dayFiles(dir).filter(day => day.slice(0, 10) >= new Date(since).toISOString().slice(0, 10))) {
    for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
      const e = line === '' ? '' : parseEvent(line)
      if (typeof e === 'string') continue
      const at = Date.parse(e.ts)
      const title = text(e['title'])
      if (title !== undefined) titles.set(e.session, nameOf(title))
      if (!(at >= since && at <= now)) continue
      if (e.event === 'escape') {
        // A fix that names its own pull request corrects nothing before it.
        const target = record(e['target'])
        const own = pullKey(`${text(target['repo']) ?? ''}#${num(target['pr']) ?? ''}`)[0]
        for (const pull of words(e['names']).flatMap(pullKey)) if (pull !== own) fixes.push({ at, pull })
      }
      const row = text(e['row'])
      if (e.event === 'dispatch' && e['sub'] === 'escaped' && row !== undefined) fixes.push({ at, row, session: e.session })
      if (e.event !== 'question' || e['source'] !== 'round_file' || e['kind'] !== 'operator' || e['status'] === 'withdrawn' || words(e['chosen'])[0] === '-') continue
      const id = text(e['id'])
      if (id === undefined || questions.has(id)) continue
      const recommended = text(e['recommended'])
      if (recommended === undefined) {
        unrecommended++
        continue
      }
      questions.set(id, { at, kind: answerKind(e, recommended), asker: nameOf(title ?? ''), pulls: new Set(words(e['pulls']).flatMap(pullKey)), rows: new Set(words(e['rows'])) })
    }
  }
  const fixed = (q: Question): boolean => fixes.some(fix =>
    fix.at > q.at && fix.at <= q.at + FOLLOWED_DAYS * DAY_MS
    && ((fix.pull !== undefined && q.pulls.has(fix.pull)) || (fix.row !== undefined && q.rows.has(fix.row) && q.asker !== '' && titles.get(fix.session ?? '') === q.asker)))
  const outcomes = ANSWER_KINDS.map((kind): Outcome => {
    const own = [...questions.values()].filter(q => q.kind === kind)
    const named = own.filter(q => q.pulls.size > 0 || q.rows.size > 0)
    const followed = named.filter(q => now - q.at >= FOLLOWED_DAYS * DAY_MS)
    return { kind, questions: own.length, named: named.length, followed: followed.length, fixed: followed.filter(fixed).length }
  })
  return { version: 1, since: new Date(since).toISOString(), unrecommended, outcomes }
}

/** The outcomes as lines for a person: a rate only where enough questions were followed. */
export function render(d: Decisions): string[] {
  const total = d.outcomes.reduce((sum, one) => sum + one.questions, 0)
  return [
    `decisions since ${d.since.slice(0, 10)}: ${total} answered question(s) with a recommendation, ${d.unrecommended} without`,
    ...d.outcomes.map(one => {
      const rate = one.followed < RATE_MIN ? `too few to compare (${RATE_MIN} needed)` : `${Math.round((100 * one.fixed) / one.followed)} %`
      return `  ${one.kind}: ${one.questions}, ${one.named} naming their work; a fix named it within ${FOLLOWED_DAYS} days for ${one.fixed} of ${one.followed} followed: ${rate}`
    }),
    'It counts the fixes that followed, not their cause.',
  ]
}
