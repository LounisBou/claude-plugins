// The supervision as the pages show it, read from the orchestrator's data root through core's own
// parsers: the deck, the dispatch records, the goals, the to-do lists, the questions, the pull request
// file and the reports. Pure of any write; the clock is given.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { parseDeck, type Deck, type DeckOrchestrator } from '../core/deck.ts'
import { parseGoals, type GoalsFile } from '../core/goals-file.ts'
import { orchForm, ownerOf, roleOf } from '../core/names.ts'
import { monthFile, OPQ_DIR, OPQ_REMOTE_DIR, opQuestionsOf, parseRemoteCopy, previousMonth, type OpQuestion } from '../core/op-question-format.ts'
import { ROUND_DIR } from '../core/orchestration.ts'
import { parsePrFile, prFilePath, type FilePr } from '../core/pr-file-format.ts'
import { blockerFallen, fallOf, heldByDate, ledgerLines, parsePrRef, prKey, prStatesOf, rowsIn, statusText, untilOf, type LedgerLine, type PrStates } from '../core/pr-ledger.ts'
import { parseRoundQuestion } from '../core/round-question.ts'
import { holderOf, openTodos, TODO_CONTRACT, todoFile, todoItems, type TodoItem } from '../core/todo-format.ts'
import type { Files } from './files.ts'
import type { Asked, Card, Detail, Goal, Pr, Presence, Question, RecordCount, Report, Row, RowState, Snapshot, Todo } from './model.ts'

const BRIEFS = 'briefs'
const RECORD = 'dispatch-record.jsonl'
const GOALS = 'goals.md'
/** How many settled questions a page keeps under the open ones. */
const SETTLED_KEPT = 10

export const REPORT_NAME = /^report-[A-Za-z0-9._-]+\.md$/

type Fields = Record<string, unknown>
const filled = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const newestFirst = <T extends { readonly at: string }>(list: readonly T[]): T[] => [...list].sort((a, b) => b.at.localeCompare(a.at))

/** A card's address: its name in letters a path keeps, and six of its digest, so that two names never meet. */
export function cardId(name: string): string {
  const slug = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return `${slug}-${createHash('sha256').update(name).digest('hex').slice(0, 6)}`
}

// --- one project's files ---------------------------------------------------------------------

interface RecordText { readonly rows: readonly Fields[]; readonly ledger: readonly LedgerLine[]; readonly counted: number }

/** A record's text; `counted` finds the open rows on the raw lines, so that a row the parser dropped shows as a gap. */
function recordOf(text: string): RecordText {
  const counted = text.split('\n').filter(line => /"state"\s*:\s*"open"/.test(line) && !/"ledger"\s*:/.test(line)).length
  return { rows: rowsIn(text), ledger: ledgerLines(text), counted }
}

function goalsOf(text: string): GoalsFile | null {
  try {
    return parseGoals(text, GOALS)
  } catch {
    return null
  }
}

const titleOf = (head: string, file: string): string => /^#\s+(.+)$/m.exec(head)?.[1]?.trim() ?? file.replace(/^report-/, '').replace(/\.md$/, '')

interface Facts { readonly rows: readonly Fields[]; readonly prs: ReadonlyMap<string, FilePr>; readonly states: PrStates; readonly live: ReadonlySet<string>; readonly now: number }

const prsOfRow = (row: Fields): string[] => (Array.isArray(row['prs']) ? row['prs'] : [])
  .flatMap(one => (isFields(one) ? filled(one['pr']) ?? [] : []))

/**
 * Where an open row stands, the first that holds: put off, held by a live agent or an open pull request, its date
 * passed, its blocker standing, else free. A date to come on a row nobody launched holds it only as core says (`heldByDate`).
 */
export function rowState(row: Fields, facts: Facts): RowState {
  if (filled(row['deferred']) !== null) return 'deferred'
  const agent = filled(row['agent'])
  if (agent !== null && facts.live.has(holderOf(agent))) return 'working'
  if (prsOfRow(row).some(ref => facts.prs.get(ref.toLowerCase())?.state === 'OPEN')) return 'working'
  const blocker = filled(row['blocker'])
  if (blocker === null || blocker === 'none') return 'ready'
  if (untilOf(blocker) !== undefined) return blockerFallen(blocker, facts.now) ? 'due' : heldByDate(row, facts.now, facts.states) ? 'waiting' : 'ready'
  const fall = fallOf(blocker, {
    rows: facts.rows, now: facts.now, installed: () => '',
    prState: (repo, pr) => facts.prs.get(prKey(repo, pr).toLowerCase())?.state,
  })
  return fall === 'fallen' ? 'ready' : 'waiting'
}

function rowOf(project: string, row: Fields, facts: Facts): Row {
  const id = Number(row['id'])
  const blocker = filled(row['blocker'])
  return {
    project, id,
    label: filled(row['label_full']) ?? filled(row['label']) ?? `ligne ${id}`,
    state: rowState(row, facts),
    phase: filled(row['phase']),
    blocker: blocker === 'none' ? null : blocker,
    why: filled(row['why']), note: filled(row['note']), deferred: filled(row['deferred']),
    agent: filled(row['agent']), class: filled(row['class']), opened: filled(row['opened']),
    prs: prsOfRow(row),
  }
}

interface Project {
  readonly name: string
  readonly owner: string | null
  readonly record: RecordText | undefined
  readonly goals: GoalsFile | null
  readonly reports: readonly Report[]
}

function projectOf(files: Files, root: string, name: string): Project {
  const dir = join(root, BRIEFS, name)
  const record = join(dir, RECORD)
  const reports = files.names(dir).filter(file => REPORT_NAME.test(file)).flatMap((file): Report[] => {
    const head = files.head(join(dir, file))
    return head === undefined ? [] : [{ project: name, orchestration: '', file, title: titleOf(head.text, file), at: new Date(head.mtimeMs).toISOString(), size: head.size }]
  })
  return {
    name, reports: newestFirst(reports),
    owner: files.parsed(`${record}.owner`, ownerOf) ?? null,
    record: files.parsed(record, recordOf),
    goals: files.parsed(join(dir, GOALS), goalsOf) ?? null,
  }
}

// --- the questions ---------------------------------------------------------------------------

// The machine a question comes from: a relayed one says its origin, one asked here its sender's.
const machineOf = (raw: Fields): string | null => (isFields(raw['origin']) ? filled(raw['origin']['machine']) : null)
  ?? (isFields(raw['sender']) ? filled(raw['sender']['machine']) : null)

/** A question of the round with its words; null for a file that holds none. */
export function questionOf(text: string): Question | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const read = parseRoundQuestion(raw)
  if (read === undefined || !isFields(raw)) return null
  const answer = isFields(raw['answer']) ? raw['answer'] : {}
  const choices = (Array.isArray(raw['choices']) ? raw['choices'] : [])
    .flatMap(one => (isFields(one) && typeof one['letter'] === 'string' && typeof one['text'] === 'string' ? [{ letter: one['letter'], text: one['text'] }] : []))
  return {
    id: read.id, asker: read.asker, at: read.at, status: read.status, urgent: read.urgent,
    subject: filled(raw['subject']), context: filled(raw['context']),
    ask: filled(raw['ask']) ?? filled(raw['question']) ?? '',
    choices, recommended: read.recommended, why: filled(raw['why']), blocks: filled(raw['blocks']),
    answer: filled(answer['typed']) ?? filled(answer['text']),
    machine: machineOf(raw),
  }
}

const remoteQuestions = (text: string): OpQuestion[] => (parseRemoteCopy(text)?.lines ?? []).flatMap(line => opQuestionsOf(line))

function askedOf(files: Files, root: string, now: Date): OpQuestion[] {
  const month = now.toISOString()
  const local = [month, previousMonth(month)].flatMap(at => files.parsed(monthFile(root, at), opQuestionsOf) ?? [])
  const remote = join(root, OPQ_DIR, OPQ_REMOTE_DIR)
  return [...local, ...files.names(remote).flatMap(file => files.parsed(join(remote, file), remoteQuestions) ?? [])]
}

// --- the cards -------------------------------------------------------------------------------

const todoOf = (item: TodoItem): Todo => ({
  id: item.id, label: item.label, words: item.words, saidAt: item.said_at, deferred: item.deferred ?? null,
  agent: item.agent ?? null, rows: item.rows ?? [],
  waits: item.waits === undefined ? null : { on: item.waits.on, why: item.waits.why, until: item.waits.until, deadline: item.waits.deadline },
})

function prOf(ref: string, prs: ReadonlyMap<string, FilePr>, ledger: ReadonlyMap<string, LedgerLine>): Pr[] {
  const named = parsePrRef(ref)
  if (named === undefined) return []
  const read = prs.get(ref.toLowerCase())
  const line = ledger.get(ref.toLowerCase())
  return [{
    repo: named.repo, number: named.pr, state: read?.state ?? 'UNREAD', draft: read?.draft ?? false, labels: read?.labels ?? [],
    branch: read?.head ?? null, conflict: read?.mergeable === 'CONFLICTING', createdAt: read?.createdAt ?? null,
    ledger: line === undefined ? null : statusText(line, iso => iso ?? '?'),
  }]
}

const PR_ORDER = ['OPEN', 'UNREAD', 'MERGED', 'CLOSED'] as const
const ROW_ORDER = ['due', 'ready', 'working', 'waiting', 'deferred'] as const
const PRESENCE_ORDER: readonly Presence[] = ['live', 'remote', 'asleep', 'none']
const ROLE_ORDER = ['orchestrator', 'coordinator', 'auditor'] as const

const nameOf = (raw: string): string => holderOf(orchForm(raw))
const cardRole = (name: string): Card['role'] => {
  const role = roleOf(name)
  return role === 'auditor' || role === 'coordinator' ? role : 'orchestrator'
}

/** The deck's own names: every session it lists as running, its agents included. */
function liveNames(deck: Deck | null): Set<string> {
  const sessions = deck === null ? [] : [...deck.orchestrators, ...deck.orchestrators.flatMap(one => one.agents), ...deck.unattached_agents]
  return new Set(sessions.map(one => nameOf(one.name)))
}

/** Everything the pages show, as the files under `root` say it at `now`. */
export function readSnapshot(files: Files, root: string, now: Date): Snapshot {
  const deck = files.parsed(join(root, 'deck.json'), parseDeck) ?? null
  const prs = new Map((files.parsed(prFilePath(root), parsePrFile)?.prs ?? []).map(pr => [prKey(pr.repo, pr.pr).toLowerCase(), pr]))
  const states = prStatesOf([...prs.values()])
  const live = liveNames(deck)
  const projects = files.directories(join(root, BRIEFS)).map(name => projectOf(files, root, name))
    .filter(one => one.record !== undefined || one.goals !== null || one.reports.length > 0)
  const roundDir = join(root, ROUND_DIR)
  const questions = files.names(roundDir).filter(file => file.endsWith('.json')).flatMap(file => files.parsed(join(roundDir, file), questionOf) ?? [])
  const asked = askedOf(files, root, now)
  const running = new Map<string, DeckOrchestrator>((deck?.orchestrators ?? []).map(one => [nameOf(one.name), one]))
  const asleep = new Map((deck?.sleeping ?? []).map(one => [nameOf(one.name), one]))
  const coordinator = deck?.coordinator ?? null
  const ownerOfProject = (one: Project): string => (one.owner === null ? one.name : nameOf(one.owner))
  // A list's file name drops what a path cannot hold (`#`): a name already known is found by its own file name.
  const todoDir = join(root, TODO_CONTRACT.dir)
  const known = new Map([...running.keys(), ...asleep.keys(), ...projects.map(ownerOfProject)].map(name => [todoFile(name), name]))
  const todos = new Map(files.names(todoDir).filter(file => file.endsWith(TODO_CONTRACT.suffix))
    .map(file => [known.get(file) ?? nameOf(file.slice(0, -TODO_CONTRACT.suffix.length)), openTodos(files.parsed(join(todoDir, file), todoItems) ?? [])]))
  const names = new Set([
    ...running.keys(), ...asleep.keys(), ...(coordinator === null ? [] : [nameOf(coordinator.name)]),
    ...projects.map(ownerOfProject),
    ...[...todos].filter(([, items]) => items.length > 0).map(([name]) => name),
    ...questions.filter(one => one.status === 'open').map(one => nameOf(one.asker)),
  ])

  const details = [...names].map((name): Detail => {
    const session = running.get(name) ?? (coordinator !== null && nameOf(coordinator.name) === name ? { ...coordinator, machine: null, prs: [], agents: [] } : undefined)
    const own = projects.filter(one => ownerOfProject(one) === name)
    const records: RecordCount[] = []
    const rowList = own.flatMap(({ name: project, record }) => {
      if (record === undefined) return []
      const facts = { rows: record.rows, prs, states, live, now: now.getTime() }
      const rows = record.rows.filter(row => row['state'] === 'open').map(row => rowOf(project, row, facts))
      records.push({ project, counted: record.counted, shown: rows.length })
      return rows
    }).sort((a, b) => ROW_ORDER.indexOf(a.state) - ROW_ORDER.indexOf(b.state) || a.project.localeCompare(b.project) || b.id - a.id)
    const ledger = new Map(own.flatMap(one => one.record?.ledger ?? []).map(line => [prKey(line.repo, line.pr).toLowerCase(), line]))
    const refs = new Map([...session?.prs ?? [], ...asleep.get(name)?.prs ?? [], ...[...ledger.values()].map(line => prKey(line.repo, line.pr)), ...rowList.flatMap(row => row.prs)]
      .map(ref => [ref.toLowerCase(), ref]))
    const prList = [...refs.values()].flatMap(ref => prOf(ref, prs, ledger))
      .sort((a, b) => PR_ORDER.indexOf(a.state) - PR_ORDER.indexOf(b.state) || a.repo.localeCompare(b.repo) || b.number - a.number)
    const goalList = own.flatMap(({ name: project, goals }) => (goals?.rows ?? []).map((goal): Goal => ({ project, ...goal })))
    const asks = newestFirst(questions.filter(one => nameOf(one.asker) === name))
    const words = newestFirst(asked.filter(one => one.orchestration !== null && nameOf(one.orchestration) === name))
      .map((one): Asked => ({ id: one.id, at: one.at, words: one.excerpt ?? one.words, status: one.status, answer: one.answer?.text ?? one.withdrawn?.reason ?? null }))
    const openFirst = <T extends { readonly status: string }>(list: readonly T[]): T[] =>
      [...list.filter(one => one.status === 'open'), ...list.filter(one => one.status !== 'open').slice(0, SETTLED_KEPT)]
    const questionList = openFirst(asks)
    const todoList = (todos.get(name) ?? []).map(todoOf).sort((a, b) => Number(a.deferred !== null) - Number(b.deferred !== null) || b.id - a.id)
    const reports = own.reduce((sum, one) => sum + one.reports.length, 0)
    const count = (state: RowState): number => rowList.filter(row => row.state === state).length
    const presence: Presence = session === undefined ? (asleep.has(name) ? 'asleep' : 'none') : session.machine === null ? 'live' : 'remote'
    return {
      id: cardId(name), name, role: cardRole(name), machine: session?.machine ?? asks.flatMap(one => one.machine ?? [])[0] ?? deck?.machine ?? '?', presence,
      context: session === undefined ? null : session.context.percent,
      agents: (session?.agents ?? []).map(one => one.name),
      projects: own.map(one => one.name),
      rows: { open: rowList.length, working: count('working'), due: count('due'), ready: count('ready'), waiting: count('waiting'), deferred: count('deferred') },
      prs: prList.filter(pr => pr.state === 'OPEN').length,
      goals: { met: goalList.filter(goal => goal.status === 'met').length, total: goalList.length },
      questions: questionList.filter(one => one.status === 'open').length,
      todos: todoList.length, reports,
      aims: own.flatMap(one => filled(one.goals?.head.aim) ?? []),
      records, rowList, prList, goalList, questionList, askedList: openFirst(words), todoList,
    }
  }).sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role)
    || PRESENCE_ORDER.indexOf(a.presence) - PRESENCE_ORDER.indexOf(b.presence)
    || b.rows.open - a.rows.open || a.name.localeCompare(b.name))

  const total = (figure: (card: Detail) => number): number => details.reduce((sum, card) => sum + figure(card), 0)
  return {
    overview: {
      machine: deck?.machine ?? '?', readAt: deck?.generated_at ?? null,
      totals: {
        rows: total(card => card.rows.open), prs: new Set(details.flatMap(card => card.prList.filter(pr => pr.state === 'OPEN').map(pr => prKey(pr.repo, pr.number)))).size,
        questions: total(card => card.questions), todos: total(card => card.todos), reports: total(card => card.reports),
      },
      cards: details.map(({ aims: _a, records: _r, rowList: _l, prList: _p, goalList: _g, questionList: _q, askedList: _k, todoList: _t, ...card }) => card),
    },
    details: new Map(details.map(detail => [detail.id, detail])),
    reports: newestFirst(projects.flatMap(one => one.reports.map((report): Report => ({ ...report, orchestration: cardId(ownerOfProject(one)) })))),
  }
}
