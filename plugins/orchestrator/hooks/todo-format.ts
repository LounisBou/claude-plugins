// hooks/todo-format.ts
// The to-do list of a session, owned by the orchestrator: what the operator asked of it that does
// not end within the turn, or that is for another session. One file per holder, `<state>/todo/<name>.jsonl`,
// one line per item, in the grammar of the dispatch record's rows (`id`, `opened`, `label`, `state`,
// `deferred`, `verdict`) plus `words`, `said_at`, `from`, `images`, `rows`, `agent`, `waits` and `surfaced`: the item
// keeps his words, who takes it (the dispatch rows it turned into, or an agent) or what it waits on, never the rows'
// state, which is their own. Written by the orchestrator's hooks module
// alone, under the store's lock; read by its declared wait, its status command and the
// coordinator's end (docs/contracts.md).
import { FORMER_PREFIXES, ROLES } from '../core/names.ts'

/** The version a line carries, and where the lists live under the state directory. */
export const TODO_CONTRACT = { version: 1, dir: 'todo', suffix: '.jsonl' } as const

export const TODO_VERSION = TODO_CONTRACT.version

/** A label is the first words of the item, at most this long. */
export const TODO_LABEL_MAX = 80

export interface TodoItem {
  readonly v: number
  readonly id: number
  readonly opened: string
  readonly label: string
  readonly state: 'open' | 'closed'
  /** The operator's ruling that put the item off; absent while it is pending. */
  readonly deferred?: string
  /** The to-do of his « voie rapide »: shown on its holder's pane line and status line while open. Written only when true. */
  readonly fast?: true
  /** What closed it: its proof, or the words that dropped it; empty while open. */
  readonly verdict: string
  /** His request, as he said it. */
  readonly words: string
  /** When he said it. */
  readonly said_at: string
  /** The session that recorded it for the holder. */
  readonly from: string
  /** The absolute paths of the images he gave with his words. */
  readonly images?: readonly string[]
  readonly closed?: string
  /** The dispatch rows the item turned into; their state is read in the record, never copied here. */
  readonly rows?: readonly number[]
  /** The agent that takes it, by its session name. */
  readonly agent?: string
  /** The id of the write that carried it from another machine (todo.ts todoLine): a line read again is that item. */
  readonly ref?: string
  /** When its holder was told of it, for an item carried from another machine. */
  readonly told?: string
  /** What it waits on, why, until when, and its deadline: the module surfaces it when each date passes. */
  readonly waits?: TodoWait
  /** The dates of `waits` the module already surfaced it for. */
  readonly surfaced?: readonly TodoDate[]
  /** Closed by the operator from the « Demandes » tab, its holder not told yet: said beside its next prompt. Written only when true. */
  readonly untold?: true
}

/** What the verdict of an item dropped, closed without being done, starts with. */
export const DROPPED = 'dropped: '

/** What an item waits on: the fact, why, the instant the wait ends, and the instant it is owed by (ISO, UTC). */
export interface TodoWait {
  readonly on: string
  readonly why: string
  readonly until: string
  readonly deadline: string
  /** A trial or a gesture asked of the operator, since this instant: the « Décisions » tab lists it (for-you-pane.ts). */
  readonly him?: string
  /** The instant that trial is shown to him from, his own hour or the session's; absent, at once. */
  readonly shown?: string
}

/** The two dates of a wait the module surfaces an item at. */
export type TodoDate = 'until' | 'deadline'
const DATES: readonly TodoDate[] = ['until', 'deadline']

/** Who takes an item, or what it waits on: one of them at least, never neither. */
export interface TodoOwner {
  readonly rows?: readonly number[]
  readonly agent?: string
  readonly waits?: TodoWait
}

/** What a caller records: his words, when he said them, who carries them, and a label if it has one. */
export interface TodoAdd {
  readonly words: string
  readonly said_at: string
  readonly from: string
  readonly label?: string
  readonly images?: readonly string[]
  /** Who takes it or what it waits on; the tool refuses an add without (parseOwner). */
  readonly owner?: TodoOwner
  readonly fast?: true
  /** The id of the write that carries it to another machine. */
  readonly ref?: string
}

/** The images one item keeps at most. */
export const TODO_IMAGES_MAX = 10

/** Whether a value is a list of images an item keeps: absolute paths, at most TODO_IMAGES_MAX. */
export function isImageList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= TODO_IMAGES_MAX && value.every(path => typeof path === 'string' && path.startsWith('/') && !path.includes('\n'))
}

/** The line that prints an item's images, `images: <path>, <path>`, or null when it has none. */
export function todoImagesLine(item: Pick<TodoItem, 'images'>): string | null {
  return item.images !== undefined && item.images.length > 0 ? `images: ${item.images.join(', ')}` : null
}

const REFERENCE = / \[[^\]\s]+\]$/
const ROLE_COLON = new RegExp(`^(${Object.keys({ ...ROLES, ...FORMER_PREFIXES }).join('|')}) ?: *`, 'u')

// The store's directory of the requests kept waiting for a session on another machine, one file per
// holder (todo.ts keepWaiting), shown in the coordinator's facts.
export const CARRIED_DIR = 'carried'

/** The name a list belongs to: the session's name without its reference, in the current shape. */
export function holderOf(name: string): string {
  return name.trim().replace(REFERENCE, '').trim().replace(ROLE_COLON, '$1: ')
}

/** The file name of a holder's list, in the directory of the lists. */
export function todoFile(name: string): string {
  return `${holderOf(name).replace(/[^\p{L}\p{N} :._-]/gu, '_')}${TODO_CONTRACT.suffix}`
}

/** The list of a holder under the state directory. */
export function todoPath(stateDir: string, name: string): string {
  return `${stateDir}/${TODO_CONTRACT.dir}/${todoFile(name)}`
}

/** An item's label when the caller gives none: its words flattened, cut. */
export function todoLabel(words: string): string {
  return words.replace(/\s+/g, ' ').trim().slice(0, TODO_LABEL_MAX)
}

const isRowId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1

const filled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

const isWait = (value: unknown): value is TodoWait => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const o = value as Record<string, unknown>
  return filled(o['on']) && filled(o['why']) && filled(o['until']) && filled(o['deadline'])
}

// An ISO instant with its zone, `Z` or an offset: one without would be read in the machine's own zone.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/
const instant = (value: unknown): number => (typeof value === 'string' && ISO_INSTANT.test(value.trim()) ? Date.parse(value.trim()) : NaN)

const WAIT_FIELDS = ['waits_on', 'why', 'until', 'deadline'] as const

/** The flat fields of a call that name who takes an item or what it waits on (parseOwner). */
export const TODO_OWNER_FIELDS = ['row', 'agent', ...WAIT_FIELDS] as const

/**
 * What an item waits on, read from a call's flat fields `waits_on`, `why`, `until` and `deadline`, the
 * two dates ISO instants, the deadline not before the end of the wait: none when no field is given.
 * `him: true` beside them stamps the wait as asked of the operator at `now`, and `show_at` says the instant he is shown it from.
 */
export function parseWait(e: Record<string, unknown>, now: Date = new Date()): { waits?: TodoWait } | { error: string } {
  if (e['him'] !== undefined && typeof e['him'] !== 'boolean') return { error: 'him is true or false.' }
  const shown = e['show_at'] === undefined ? undefined : instant(e['show_at'])
  if (shown !== undefined && (e['him'] !== true || !Number.isFinite(shown))) return { error: 'show_at is the ISO instant a wait marked him: true is shown to him from.' }
  if (WAIT_FIELDS.every(field => e[field] === undefined)) {
    return e['him'] === true ? { error: 'him marks a wait: give waits_on, why, until and deadline with it.' } : {}
  }
  const missing = WAIT_FIELDS.filter(field => !filled(e[field]))
  if (missing.length > 0) return { error: `a wait names all of waits_on, why, until and deadline: ${missing.join(', ')} missing.` }
  const until = instant(e['until'])
  const deadline = instant(e['deadline'])
  if (!Number.isFinite(until) || !Number.isFinite(deadline)) return { error: 'until and deadline are ISO instants, 2026-11-20T09:00:00Z.' }
  if (deadline < until) return { error: 'the deadline falls before the wait ends: deadline is the later date.' }
  return { waits: { on: String(e['waits_on']).trim(), why: String(e['why']).trim(), until: stampOf(until), deadline: stampOf(deadline), ...(e['him'] === true ? { him: stamp(now) } : {}), ...(shown === undefined ? {} : { shown: stampOf(shown) }) } }
}

/**
 * Who takes an item, or what it waits on, read from a call's flat fields: `row` (a dispatch row),
 * `agent` (an agent's session name, never the list's holder), or the wait (parseWait). An item written
 * to another session (`handed`) is that session's to take: it needs none of them.
 */
export function parseOwner(e: Record<string, unknown>, holder: string, handed = false): { owner: TodoOwner } | { error: string } {
  const row = e['row']
  if (row !== undefined && !isRowId(row)) return { error: 'row is the dispatch row that takes it, a positive integer.' }
  const agent = e['agent']
  if (agent !== undefined && !filled(agent)) return { error: 'agent names the agent that takes it, by its session name.' }
  if (filled(agent) && holderOf(agent) === holderOf(holder)) return { error: 'agent is the session whose list keeps it: name another one, or give a row or waits_on, why, until and deadline. For his voie rapide: only words, said_at and fast: true.' }
  const wait = parseWait(e)
  if ('error' in wait) return wait
  if (!handed && row === undefined && !filled(agent) && wait.waits === undefined) {
    return { error: 'a to-do names who takes it, `row` (a dispatch row) or `agent` (an agent\'s session name), or what it waits on: waits_on, why, until and deadline.' }
  }
  return { owner: { ...(isRowId(row) ? { rows: [row] } : {}), ...(filled(agent) ? { agent: agent.trim() } : {}), ...(wait.waits ? { waits: wait.waits } : {}) } }
}

/** An item as a line holds it, each field of its type, or undefined. */
export function parseTodoItem(raw: unknown): TodoItem | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  if (o['v'] !== TODO_VERSION || typeof o['id'] !== 'number' || !Number.isInteger(o['id']) || o['id'] < 1) return undefined
  if (o['state'] !== 'open' && o['state'] !== 'closed') return undefined
  if (!filled(o['words']) || !filled(o['said_at']) || !filled(o['from']) || !filled(o['opened'])) return undefined
  if (typeof o['label'] !== 'string' || typeof o['verdict'] !== 'string') return undefined
  if (o['deferred'] !== undefined && typeof o['deferred'] !== 'string') return undefined
  if (o['closed'] !== undefined && typeof o['closed'] !== 'string') return undefined
  if (o['rows'] !== undefined && !(Array.isArray(o['rows']) && o['rows'].every(isRowId))) return undefined
  if (o['images'] !== undefined && !isImageList(o['images'])) return undefined
  if (o['agent'] !== undefined && !filled(o['agent'])) return undefined
  if (o['ref'] !== undefined && !filled(o['ref'])) return undefined
  if (o['fast'] !== undefined && o['fast'] !== true) return undefined
  if (o['told'] !== undefined && !filled(o['told'])) return undefined
  if (o['waits'] !== undefined && !isWait(o['waits'])) return undefined
  if (o['surfaced'] !== undefined && !(Array.isArray(o['surfaced']) && o['surfaced'].every(date => DATES.includes(date)))) return undefined
  if (o['untold'] !== undefined && o['untold'] !== true) return undefined
  return raw as TodoItem
}

/** The items of a list's text; a line that is no item (torn by a write in flight) is skipped. */
export function todoItems(text: string): TodoItem[] {
  return text.split('\n').flatMap(line => {
    if (line.trim() === '') return []
    try {
      const item = parseTodoItem(JSON.parse(line))
      return item === undefined ? [] : [item]
    } catch {
      return []
    }
  })
}

const textOf = (items: readonly TodoItem[]): string => items.map(item => `${JSON.stringify(item)}\n`).join('')

const stamp = (now: Date): string => `${now.toISOString().slice(0, 19)}Z`

const stampOf = (ms: number): string => stamp(new Date(ms))

/** The list with the item added, numbered after the highest id; the item too. */
export function addTodo(text: string, set: TodoAdd, now: Date): { text: string; item: TodoItem } {
  const items = todoItems(text)
  const item: TodoItem = {
    v: TODO_VERSION,
    id: items.reduce((highest, kept) => Math.max(highest, kept.id), 0) + 1,
    opened: stamp(now),
    label: set.label !== undefined && set.label.trim() !== '' ? set.label.trim() : todoLabel(set.words),
    state: 'open',
    verdict: '',
    words: set.words,
    said_at: set.said_at,
    from: set.from,
    ...(set.images !== undefined && set.images.length > 0 ? { images: [...set.images] } : {}),
    ...(set.owner ?? {}),
    ...(set.fast ? { fast: true as const } : {}),
    ...(set.ref !== undefined ? { ref: set.ref } : {}),
  }
  return { text: textOf([...items, item]), item }
}

/** The list with the item carried by write `ref` marked told; null when no item has that ref. */
export function toldTodo(text: string, ref: string, now: Date): { text: string; item: TodoItem } | null {
  const items = todoItems(text)
  const found = items.find(item => item.ref === ref)
  if (found === undefined) return null
  const item = { ...found, told: stamp(now) }
  return { text: textOf(items.map(one => (one === found ? item : one))), item }
}

function change(text: string, id: number, apply: (item: TodoItem) => TodoItem | { error: string }): { text: string; item: TodoItem } | { error: string } {
  const items = todoItems(text)
  const found = items.find(item => item.id === id)
  if (found === undefined) return { error: `no to-do ${id} in this list` }
  const next = apply(found)
  if ('error' in next) return next
  return { text: textOf(items.map(item => (item === found ? next : item))), item: next }
}

/** The list with the item closed by its outcome, `untold` when its holder is still to be told, or why it cannot be. */
export function closeTodo(text: string, id: number, verdict: string, now: Date, untold = false): { text: string; item: TodoItem } | { error: string } {
  return change(text, id, item => (item.state === 'closed' ? { error: `to-do ${id} is already closed` }
    : { ...item, state: 'closed', verdict, closed: stamp(now), ...(untold ? { untold: true as const } : {}) }))
}

/** The list with the items of `ids` marked untold, or told. */
export function untoldTodos(text: string, ids: readonly number[], untold: boolean): string {
  return textOf(todoItems(text).map(item => {
    if (!ids.includes(item.id)) return item
    const { untold: _untold, ...rest } = item
    return untold ? { ...rest, untold: true as const } : rest
  }))
}

/** The list with the item put off by his ruling, still open, or why it cannot be. */
export function deferTodo(text: string, id: number, ruling: string): { text: string; item: TodoItem } | { error: string } {
  return change(text, id, item => (item.state === 'closed' ? { error: `to-do ${id} is already closed` } : { ...item, deferred: ruling }))
}

/** The list with a row the item turned into added to the ones it names, or why it cannot be. */
export function rowTodo(text: string, id: number, row: number): { text: string; item: TodoItem } | { error: string } {
  if (!isRowId(row)) return { error: 'a dispatch row id is a positive integer' }
  return change(text, id, item => (item.state === 'closed' ? { error: `to-do ${id} is already closed` }
    : { ...item, rows: [...new Set([...(item.rows ?? []), row])].sort((a, b) => a - b) }))
}

/** The list with the item's wait set anew, its surfacing started over, marked `fast` when said, or why it cannot be. */
export function waitTodo(text: string, id: number, waits: TodoWait, fast = false): { text: string; item: TodoItem } | { error: string } {
  return change(text, id, item => {
    if (item.state === 'closed') return { error: `to-do ${id} is already closed` }
    const { surfaced: _surfaced, ...rest } = item
    // Marked again, a trial keeps the instant it was first asked of him.
    const since = item.waits?.him
    return { ...rest, waits: waits.him && since ? { ...waits, him: since } : waits, ...(fast ? { fast: true as const } : {}) }
  })
}

/** Whether the item waits on the operator and is to be shown to him at `now`: marked, not put off, its hour come. */
export const isForHim = (item: TodoItem, now: number): boolean =>
  item.waits?.him !== undefined && item.deferred === undefined && !(item.waits.shown !== undefined && Date.parse(item.waits.shown) > now)

/** The list with the item's trial put off by him until `at`, the wait's own dates moved after it when they fall before; or why it cannot be. */
export function postponeTodo(text: string, id: number, at: Date): { text: string; item: TodoItem } | { error: string } {
  return change(text, id, item => {
    if (item.state === 'closed' || item.waits?.him === undefined) return { error: `to-do ${id} no longer waits on him` }
    const { surfaced: _surfaced, ...rest } = item
    const after = (date: string): string => (Date.parse(date) < at.getTime() ? stamp(at) : date)
    return { ...rest, waits: { ...item.waits, shown: stamp(at), until: after(item.waits.until), deadline: after(item.waits.deadline) } }
  })
}

/**
 * The list with the item's trial answered by him: it waits on him no more, and is due at once, so its holder is told of it
 * by the module's beat when the message about it is lost.
 */
export function answerTodo(text: string, id: number, answer: string, now: Date): { text: string; item: TodoItem } | { error: string } {
  return change(text, id, item => {
    if (item.state === 'closed' || item.waits?.him === undefined) return { error: `to-do ${id} no longer waits on him` }
    const { surfaced: _surfaced, ...rest } = item
    const due = stamp(now)
    return { ...rest, waits: { on: `his answer, given in « Décisions »: ${answer}`, why: item.waits.on, until: due, deadline: Date.parse(item.waits.deadline) < now.getTime() ? due : item.waits.deadline } }
  })
}

/** An open item whose wait date has passed and was not surfaced yet, with the date. */
export type DueTodo = { readonly item: TodoItem; readonly date: TodoDate }

/** The open items a wait date of which passed at `now` that the module has not surfaced them for: the later date only, when both did. */
export function dueTodos(items: readonly TodoItem[], now: number): DueTodo[] {
  return owedTodos(items).flatMap(item => {
    if (item.waits === undefined) return []
    const passed = DATES.filter(date => Date.parse(item.waits![date]) <= now)
    const date = passed.at(-1)
    return date === undefined || item.surfaced?.includes(date) ? [] : [{ item, date }]
  })
}

/** The first open item whose wait date is still ahead at `now`, with that date: the module's beat wakes its holder then (todo.ts surfaceDue). */
export function laterTodo(items: readonly TodoItem[], now: number): { readonly id: number; readonly at: string } | undefined {
  for (const item of owedTodos(items)) {
    const date = item.waits === undefined ? undefined : DATES.find(one => Date.parse(item.waits![one]) > now)
    if (date !== undefined) return { id: item.id, at: item.waits![date] }
  }
  return undefined
}

/** The list with each item marked surfaced for its date and every earlier one. */
export function surfaceTodos(text: string, due: readonly DueTodo[]): string {
  const marks = new Map(due.map(entry => [entry.item.id, DATES.slice(0, DATES.indexOf(entry.date) + 1)]))
  return textOf(todoItems(text).map(item => {
    const dates = marks.get(item.id)
    return dates === undefined || item.state === 'closed' ? item : { ...item, surfaced: [...new Set([...(item.surfaced ?? []), ...dates])] }
  }))
}

const isDeferred = (item: TodoItem): boolean => typeof item.deferred === 'string' && item.deferred.trim() !== ''

/** The items still open, put off or not. */
export const openTodos = (items: readonly TodoItem[]): TodoItem[] => items.filter(item => item.state === 'open')

// The open items that are work due. His voie rapide (`fast`) is a state in force, closed by his ending words
// alone: it holds no done and no deferred, and is never surfaced.
const owedTodos = (items: readonly TodoItem[]): TodoItem[] => openTodos(items).filter(item => !item.fast)

/** The open items he did not put off. */
export const pendingTodos = (items: readonly TodoItem[]): TodoItem[] => owedTodos(items).filter(item => !isDeferred(item))

/** The open items he put off. */
export const deferredTodos = (items: readonly TodoItem[]): TodoItem[] => owedTodos(items).filter(isDeferred)

/**
 * The open items a session of no role holds itself at `now`: put off by no ruling, taken by no row nor agent, and
 * waiting on nothing still ahead. The work nobody else does, which its holder at rest is woken for (todo.ts wakeOwn).
 */
export const ownTodos = (items: readonly TodoItem[], now: number): TodoItem[] =>
  pendingTodos(items).filter(item => (item.rows ?? []).length === 0 && item.agent === undefined && (item.waits === undefined || Date.parse(item.waits.until) <= now))

/** `<id> (<label>)`, the way a refusal lists an item. */
export const todoName = (item: TodoItem): string => `${item.id} (${item.label === '' ? 'no label' : item.label})`
