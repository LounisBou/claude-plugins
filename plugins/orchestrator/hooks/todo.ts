// hooks/todo.ts
// The `todo` tool: what the operator asks of a session that will not be done within the turn, or that
// is for another session, recorded in the holder's own list (todo-format.ts, docs/contracts.md). No item
// is left aside: each names who takes it (a dispatch row, an agent) or what it waits on, why, until when
// and its deadline (but for his voie rapide, `fast`, which waits on his own words), and the module
// surfaces it to its holder when either date passes (registerSurface). A session of no role keeps a list too, under the
// name it has: an item of its list names no taker when the work is its own, and the module wakes it at rest while one
// is open, taken by no one and waiting on nothing (wakeOwn).
// The model judges that a request is one and records it; code keeps the list, under the store's lock, and
// holds the session's « done » while an item is open (the declared wait and the
// coordinator's end). A request for another session is written into that session's list first, then
// sent, in one call: no relay goes out unrecorded. A session on another machine is sent nothing: the
// request is written into its machine's inbox over ssh when its row came from a mapped machine, its
// module recording it there (carryOverSsh), else kept waiting for that row. A coordinator not
// registered here is written its list here, and the request left under this machine's data root for
// the pull of its machine (leaveLine).
import { updateOver, withLockOver } from '../core/store-io.ts'
import {
  addTodo, answerTodo, CARRIED_DIR, closeTodo, toldTodo, deferTodo, deferredTodos, dueTodos, holderOf, openTodos, ownTodos, parseOwner, parseWait, pendingTodos, postponeTodo, rowTodo, surfaceTodos, todoFile, todoImagesLine, todoItems, todoName, todoPath,
  isImageList, parseTodoItem, untoldTodos, waitTodo, DROPPED, TODO_CONTRACT, TODO_IMAGES_MAX, TODO_VERSION, type DueTodo, type TodoAdd, type TodoItem,
} from './todo-format.ts'
import { todoOpen, type DeclaredWait } from './stop-gate.ts'
import { coordinatorAddress, machineOf, parseSessionRow, publishShown, sessionKey, sessionNameOf, sessionRole, storeOf, walkedName } from './supervision.ts'
import { roleOf } from './session-name.ts'
import { parseRemoteRow, REMOTE_ROWS_DIR, REMOTE_SEEN_DIR, ROW_MARKER, type RemoteRow } from './remote-row.ts'
import { inboxFilesDir, leaveLine, machinesOf, rootOver, ROW_ROOT, TODO_INBOX_DIR, writeOver, type InboxFile } from './remote-pull.ts'
import { CHILD_CWD, dataDir, logLine, storeIo, writeAtomic } from './module-io.ts'
import { standingDown } from './succession-standing.ts'
import { fieldsOf, messageOf, type Host, type On, type Timer } from './host.ts'

// What a list's reader and writer hold: a session's own name, and the store's lock.
type Listing = Host<'plugin' | 'env' | 'process' | 'session' | 'fs' | 'clock'>
type Held = Listing & Host<'tool'>
type Shows = Parameters<typeof publishShown>[0]
type Surfacing = Held & Host<'prompt'>

export const TODO_TOOL = 'todo'

// The roles that keep a list: the ones that take the operator's word and hold no code of their own.
const KEEPERS: readonly string[] = ['orchestrator', 'coordinator', 'auditor']

const ACTIONS = ['add', 'row', 'wait', 'done', 'drop', 'defer', 'list', 'take'] as const
type Answer = { result: string; isError?: true }

const refuse = (result: string): Answer => ({ result, isError: true })

// The sessions whose own walk found no keeper's name, by session id and the instant of the walk: a
// session that is none (an operator's, an agent's with no row yet) is not walked again at every call.
const UNNAMED_FOR_MS = 60_000
const unnamed = new Map<string, number>()

// The session itself: its name and role, from the row the module keeps for it, else from its own
// walk. The row is written when a turn ends (session.measure), so a session in its first turn has
// none, a woken orchestrator's first turn included, and a row written while the walk did not finish
// carries no name: the name the host already holds for the session (its record, its launch title)
// answers then. A row that names a role other than a keeper's is an agent's: no walk. Null when the
// name is not known or the session keeps no list.
export async function whoAmI($: Listing): Promise<{ name: string; role: string } | null> {
  const sessionId = await $.session.id()
  const row = parseSessionRow(String(await $.fs.read(`${await storeOf($)}/${sessionKey(sessionId)}`).catch(() => '')))
  if (row?.name && row.role) return KEEPERS.includes(row.role) ? { name: row.name, role: row.role } : null
  const seen = unnamed.get(sessionId)
  if (seen !== undefined && Date.now() - seen < UNNAMED_FOR_MS) return null
  let walked: { known: boolean; name: string | null }
  try {
    walked = await walkedName($, sessionId)
  } catch (err) {
    await logLine($, 'todo', `own name not walked: ${messageOf(err)}`)
    return null
  }
  if (!walked.known) {
    await logLine($, 'todo', 'own name not walked: the walk read no session of its own (unfinished, or on no terminal of its own), so the name stays unknown')
    return null
  }
  const role = roleOf(walked.name)
  if (walked.name && role && KEEPERS.includes(role)) return { name: walked.name, role }
  unnamed.set(sessionId, Date.now())
  return null
}

/** The session's orchestration when it is an orchestrator, else null. */
export async function ownOrchestrator($: Held): Promise<string | null> {
  const me = await whoAmI($)
  return me?.role === 'orchestrator' ? me.name : null
}

/** The role a session of no role carries where one is written: it keeps its list and asks as it is, and takes none. */
export const NO_ROLE = 'none'

/**
 * The session as the holder of a list: a keeper by its role (whoAmI), else a session of no role under the name it has.
 * Null for an agent, which keeps none and asks the session that launched it. `named`: null too while it has no name,
 * for a list, which is kept under one.
 */
export async function holderSelf($: Listing, named = false): Promise<{ name: string; role: string } | null> {
  const me = await whoAmI($)
  if (me !== null) return me
  const sessionId = await $.session.id()
  const name = (await sessionNameOf($, sessionId).catch(() => null))?.trim() ?? ''
  if (roleOf(name) !== null || (named && name === '')) return null
  return { name: name || `session ${sessionId.slice(0, 8)}`, role: NO_ROLE }
}

/** The items a holder's list keeps, open or closed; none when there is no list. */
export async function readTodos($: Listing, name: string): Promise<TodoItem[]> {
  return todoItems(String(await $.fs.read(todoPath(await dataDir($), name)).catch(() => '')))
}

// One change of a store file under the store's lock: null once changed or left by `change`
// (undefined), else why it was not read. An absent file (ENOENT) starts empty; a file that cannot be
// read for any other reason is changed in nothing, since the write that follows would replace what it
// holds. The store's own read answers undefined for both, so the read is made here, beside it.
async function changeFile($: Listing, path: string, change: (text: string) => string | undefined): Promise<string | null> {
  let unreadable: string | null = null
  const io = {
    ...storeIo($),
    read: (at: string) => $.fs.read(at).then(text => String(text), err => {
      if (!/ENOENT|no such/i.test(messageOf(err))) unreadable = messageOf(err)
      return undefined
    }),
  }
  await updateOver(io, path, current => (unreadable !== null ? undefined : change(current ?? '')))
  return unreadable
}

// One change of a holder's list (changeFile): the item it made, or why it made none.
async function writeTodos($: Listing, name: string, change: (text: string) => { text: string; item: TodoItem } | { error: string } | null): Promise<{ item: TodoItem } | { error: string }> {
  let made: { item: TodoItem } | { error: string } = { error: 'nothing was written' }
  const unreadable = await changeFile($, todoPath(await dataDir($), name), current => {
    const next = change(current)
    if (next !== null) made = 'error' in next ? next : { item: next.item }
    return next === null || 'error' in next ? undefined : next.text
  })
  if (unreadable === null) return made
  await logLine($, 'todo', `list of ${holderOf(name)} not read, left as it is: ${unreadable}`)
  return { error: `the list of ${holderOf(name)} could not be read (${unreadable}); nothing was written, so no request of his is lost.` }
}

/**
 * The list of `before` given to `after`: whole when that one has none, else its open items, numbered after the others.
 * How many were open.
 */
export async function carryList($: Host<'env' | 'fs' | 'process' | 'clock'>, before: string, after: string): Promise<number> {
  const root = await dataDir($)
  const from = todoPath(root, before)
  const io = storeIo($)
  return withLockOver(io, from, async () => {
    const text = String(await $.fs.read(from).catch(() => ''))
    const open = openTodos(todoItems(text))
    if (open.length === 0) return 0
    await updateOver(io, todoPath(root, after), current => {
      const kept = todoItems(current ?? '')
      if (kept.length === 0) return text
      const last = kept.reduce((highest, item) => Math.max(highest, item.id), 0)
      return `${current!.replace(/\n*$/, '\n')}${open.map((item, k) => `${JSON.stringify({ ...item, id: last + 1 + k })}\n`).join('')}`
    })
    await writeAtomic($, from, '')
    return open.length
  })
}

// The open requests of a session that runs no more, taken by the one that takes its work up, whatever its role (the
// operator, 2026-12-26: the work is taken up by any agent). A session that runs keeps its own.
async function take($: Held, me: { name: string }, from: unknown): Promise<Answer> {
  if (typeof from !== 'string' || from.trim() === '') return refuse('take names in `from` the session whose open requests this one takes up.')
  const [holder, own] = [holderOf(from), holderOf(me.name)]
  if (holder === own) return refuse('that list is this session\'s own.')
  if (await rowHere($, from)) return refuse(`${holder} runs here and keeps its list: write to it.`)
  const taken = await carryList($, from, me.name)
  if (taken === 0) return refuse(`no open request under ${holder} on this machine.`)
  await logLine($, 'todo', `${own} took the ${taken} open to-do of ${holder}, which runs no more`)
  return { result: `${taken} open to-do of ${holder} taken into your list: read them with todo list.` }
}

const waitLine = (item: TodoItem): string => item.waits === undefined ? ''
  : `, waits on ${item.waits.on} (${item.waits.why}) until ${item.waits.until}, deadline ${item.waits.deadline}`

// Who takes an item, what holds it (`wait`) and what he gave with it.
const state = (item: TodoItem, wait: string): string => {
  const images = todoImagesLine(item)
  return `${item.rows ? `, rows ${item.rows.join(', ')}` : ''}${item.agent ? `, taken by ${item.agent}` : ''}`
    + `${wait}${item.deferred ? `, put off: ${item.deferred}` : ''}${images ? `, ${images}` : ''}`
}

// An item whole, and its one line in the list: its label and dates, not his words nor what it waits on.
const shown = (item: TodoItem): string => `${todoName(item)}: « ${item.words} » (said ${item.said_at}, by ${item.from})${state(item, waitLine(item))}`
const briefly = (item: TodoItem): string => `${todoName(item)}${state(item, item.waits === undefined ? '' : `, waits until ${item.waits.until}, deadline ${item.waits.deadline}`)}`

// How a session is known to run on another machine: its row read here (`row`), or its name once read there by the pull, its row gone since (`seen`). Null for
// a session with a row on this machine, whatever else is said, and for one never seen from another
// machine. A coordinator not registered here may run on either: `unregistered`, whatever other
// coordinator is registered here. Any other session with no row here, never seen from another
// machine, may run on another machine or account: `nowhere`.
async function remoteOf($: Held, to: string): Promise<'row' | 'seen' | 'unregistered' | 'nowhere' | null> {
  const holder = holderOf(to)
  const store = await storeOf($)
  for (const dir of ['sessions', REMOTE_ROWS_DIR]) {
    const entries = await $.fs.list(`${store}/${dir}`).catch(() => [])
    for (const entry of entries) {
      if (entry.kind !== 'file' || entry.name.includes('.tmp-')) continue
      const text = String(await $.fs.read(`${store}/${dir}/${entry.name}`).catch(() => ''))
      const name = dir === 'sessions' ? parseSessionRow(text)?.name : parseRemoteRow(`${ROW_MARKER}${text}`)?.name
      if (name && holderOf(name) === holder) return dir === REMOTE_ROWS_DIR ? 'row' : null
    }
  }
  for (const entry of await $.fs.list(`${store}/${REMOTE_SEEN_DIR}`).catch(() => [])) {
    if (entry.kind !== 'file' || entry.name.includes('.tmp-')) continue
    const seen = parseSeen(String(await $.fs.read(`${store}/${REMOTE_SEEN_DIR}/${entry.name}`).catch(() => '')))
    if (seen !== null && holderOf(seen) === holder) return 'seen'
  }
  const coordinator = await coordinatorAddress($)
  const registered = coordinator !== null && holderOf(coordinator.name) === holder
  if (roleOf(to) === 'coordinator') return registered ? null : 'unregistered'
  return 'nowhere'
}

/** Whether a session of `to`'s name has its row on this machine (the store's `sessions`). */
export async function rowHere($: Host<'env' | 'fs'>, to: string): Promise<boolean> {
  const dir = `${await storeOf($)}/sessions`
  for (const entry of await $.fs.list(dir).catch(() => [])) {
    if (entry.kind !== 'file' || entry.name.includes('.tmp-')) continue
    const name = parseSessionRow(String(await $.fs.read(`${dir}/${entry.name}`).catch(() => '')))?.name
    if (name && holderOf(name) === holderOf(to)) return true
  }
  return false
}

// The name a record of REMOTE_SEEN_DIR keeps, or null.
function parseSeen(text: string): string | null {
  try {
    const name = (JSON.parse(text) as Record<string, unknown>)['name']
    return typeof name === 'string' && name.trim() !== '' ? name : null
  } catch {
    return null
  }
}

// The message a recorded request travels as: his words, when he said them, who carried them, the item's number. To a
// session that may run on another machine (`elsewhere`) no number is given: its own list, there, has its own.
function messageOfRequest(item: TodoItem, set: { words: string; said_at: string; from: string; images?: readonly string[] }, now: Date, elsewhere = false): string {
  const closing = item.fast ? 'His voie rapide: it holds no done, closed only on his ending words.' : `close it with todo done ${item.id} and its outcome.`
  const images = todoImagesLine(set)
  if (elsewhere) {
    return `A request carried by ${set.from} at ${now.toISOString().slice(0, 19)}Z: « ${set.words} » (he said it at ${set.said_at}).${images ? ` His ${images}.` : ''}`
      + ' Read your list with todo list: if it is not there yet, record it with todo add, and close it there with its outcome.'
  }
  return `To-do ${item.id}, recorded in your list, carried by ${set.from} at ${now.toISOString().slice(0, 19)}Z: « ${set.words} » (he said it at ${set.said_at}).${images ? ` His ${images}.` : ''}`
    + ` Read your list with todo list; ${closing}`
}

async function add($: Held, me: { name: string; role: string }, e: Record<string, unknown>, now: Date): Promise<Answer> {
  const words = typeof e['words'] === 'string' ? e['words'].trim() : ''
  if (words === '') return refuse('add records his words: pass them as given in `words`.')
  if (e['said_at'] !== undefined && (typeof e['said_at'] !== 'string' || e['said_at'].trim() === '')) return refuse('said_at is when he said it, as a date.')
  if (e['label'] !== undefined && typeof e['label'] !== 'string') return refuse('label is a string.')
  if (e['to'] !== undefined && (typeof e['to'] !== 'string' || e['to'].trim() === '')) return refuse('to names the session the request is for.')
  const images = e['images']
  if (images !== undefined && !isImageList(images)) return refuse(`images lists the absolute paths of the images he gave, at most ${TODO_IMAGES_MAX}.`)
  const from = holderOf(me.name)
  const to = typeof e['to'] === 'string' ? e['to'].trim() : null
  // His voie rapide waits on his own ending words: the bare call is enough. So is one a session of no role takes itself.
  const owned = parseOwner(e, to ?? me.name, e['fast'] === true || (to !== null && holderOf(to) !== from) || me.role === NO_ROLE)
  if ('error' in owned) return refuse(owned.error)
  const set = {
    words, said_at: typeof e['said_at'] === 'string' ? e['said_at'].trim() : `${now.toISOString().slice(0, 19)}Z`, from,
    ...(typeof e['label'] === 'string' ? { label: e['label'] } : {}), ...(images !== undefined && images.length > 0 ? { images } : {}),
    owner: owned.owner,
    ...(e['fast'] === true ? { fast: true as const } : {}),
  }
  if (to === null || holderOf(to) === from) {
    const made = await writeTodos($, me.name, text => addTodo(text, set, now))
    return 'error' in made ? refuse(made.error) : { result: `Recorded as to-do ${made.item.id} in your list.` }
  }
  const remote = await remoteOf($, to)
  // The write's own id, repeated by every retry of it: its holder records it once (takeTodoLine).
  const write = { ...set, ref: `${now.getTime()}-${Math.random().toString(36).slice(2, 10)}` }
  if (remote === 'row') {
    // Written into its inbox over ssh; no route yet, it is kept waiting for the pull that reads its row.
    const carried = await carryOverSsh($, to, write)
    return typeof carried === 'string' ? keepWaiting($, to, write, carried, now) : carried
  }
  // Its row gone since: kept waiting for the pull that reads it again, sent to nobody.
  if (remote === 'seen') return keepWaiting($, to, write, `no current row of ${holderOf(to)} is read here`, now)
  if (remote === 'unregistered') return leaveForCoordinator($, to, write, now)
  // The list first, the message after: a send that fails leaves the item written.
  const made = await writeTodos($, to, text => addTodo(text, remote === 'nowhere' ? write : set, now))
  if ('error' in made) return refuse(made.error)
  // A session known nowhere here that the send did not reach may run on another machine or account:
  // the request is also left for the pull of the coordinator's machine, which carries it to its holder there.
  const left = async (): Promise<string> => {
    if (remote !== 'nowhere') return ''
    const failed = await leaveLine($, to, todoLine(to, write), write.ref)
    return failed === null ? ' Left under this machine\'s data root for the pull of the coordinator\'s machine, which carries it to its holder there; nothing here confirms it.' : ` Not left for the pull either: ${failed}.`
  }
  // A send that throws is a send that failed: the item is written, and the model must be told so, or it retries and duplicates it.
  let sent: Awaited<ReturnType<Held['session']['send']>>
  try {
    sent = await $.session.send({ to, text: messageOfRequest(made.item, set, now, remote === 'nowhere') })
  } catch (err) {
    await logLine($, 'todo', `to-do ${made.item.id} recorded for ${holderOf(to)}, the send threw: ${messageOf(err)}`)
    return refuse(`Recorded as to-do ${made.item.id} in the list of ${holderOf(to)}; the send failed: ${messageOf(err)}${await left()}`)
  }
  if (sent.isDelivered && remote === 'nowhere') return { result: `Sent to ${holderOf(to)}, which has no row on this machine: its own list gives the request its number.` }
  if (sent.isDelivered) return { result: `Recorded as to-do ${made.item.id} in the list of ${holderOf(to)}, and sent.` }
  return refuse(`Recorded as to-do ${made.item.id} in the list of ${holderOf(to)}, but not sent: ${sent.reason}. The next session of that name reads the list; send it the words again if it must know now.${await left()}`)
}

/*
 * A request for a coordinator not registered on this machine, which may run on this one or on another
 * whatever account: written in its list here and left under this machine's data root for the pull of
 * its machine, both with the write's id, which records it once; no message is sent, a send by name
 * reaching another machine. Images refuse it before anything is written: a line left carries none,
 * and the request added again without them is then recorded once.
 */
async function leaveForCoordinator($: Held, to: string, write: TodoAdd & { ref: string }, now: Date): Promise<Answer> {
  if ((write.images ?? []).length > 0) {
    return refuse(`Not recorded: ${to} is not registered on this machine, so the request goes by a line left for the pull of its machine; a line left there carries no image, and his images stay on ${await machineOf($)}. Add it again without them, saying in its words where they are.`)
  }
  const made = await writeTodos($, to, text => addTodo(text, write, now))
  if ('error' in made) return refuse(made.error)
  const failed = await leaveLine($, to, todoLine(to, write), write.ref)
  const left = failed === null
    ? 'Left under this machine\'s data root for the pull of its coordinator\'s machine: recorded there only once that pull reads this machine; nothing here confirms it.'
    : `Not left for the pull of its machine: ${failed}.`
  return refuse(`Recorded as to-do ${made.item.id} in the list of ${holderOf(to)}, but not sent: it is not registered on this machine, and no message goes to another machine. ${left}`)
}

// --- a request carried to a session on another machine over ssh (remote-pull.ts) ------------------

// The line a request travels as into the inbox of its holder's machine: who it is for, and the item's
// own fields but its number, its state and its dates, which the holder's list gives it.
export const TODO_LINE = '[module-todo] '

type Carried = { to: string; set: TodoAdd }

export function todoLine(to: string, set: TodoAdd): string {
  const { owner, ...fields } = set
  return TODO_LINE + JSON.stringify({ to, ...fields, ...(owner ?? {}) })
}

// The line a message a session sent to the coordinator of another machine travels as (leaveMessage).
const MESSAGE_LINE = '[module-message] '

type Message = { to: string; from: string; text: string }

/**
 * A message the host could not deliver to a coordinator that is not on this machine, left as a request for it is, for
 * the pull of its machine: null once left, why it could not be, or undefined when `to` is no such coordinator. A
 * machine that maps others is the coordinator's own, which nobody pulls: nothing is left there.
 */
export async function leaveMessage($: Held, to: string, text: string, now: Date = new Date()): Promise<string | null | undefined> {
  if (text.trim() === '' || roleOf(to) !== 'coordinator' || (await machinesOf($)).size > 0 || await remoteOf($, to) === null) return undefined
  const me = await whoAmI($)
  if (me === null) return undefined
  const line: Message = { to, from: holderOf(me.name), text }
  return leaveLine($, to, MESSAGE_LINE + JSON.stringify(line), `${now.getTime()}-${Math.random().toString(36).slice(2, 10)}`)
}

// Whoever coordinates: what a machine that knows no coordinator's name writes to.
const ANY_COORDINATOR = 'the coordinator'

/** A message left for the coordinator that pulls this machine, whatever its name: null once left, why it could not be otherwise. */
export async function leaveForAnyCoordinator($: Host<'env' | 'fs' | 'process' | 'clock' | 'session'>, text: string, now: number = Date.now()): Promise<string | null> {
  if ((await machinesOf($)).size > 0) return 'this machine is the one that pulls the others'
  const line: Message = { to: ANY_COORDINATOR, from: 'The module', text }
  return leaveLine($, ANY_COORDINATOR, MESSAGE_LINE + JSON.stringify(line), `${now}-${Math.random().toString(36).slice(2, 10)}`)
}

/** A message left on another machine, or null for any other line. */
export function parseMessageLine(line: string): Message | null {
  if (!line.startsWith(MESSAGE_LINE)) return null
  try {
    const { to, from, text } = JSON.parse(line.slice(MESSAGE_LINE.length)) as Record<string, unknown>
    return typeof to === 'string' && typeof from === 'string' && typeof text === 'string' ? { to, from, text } : null
  } catch {
    return null
  }
}

/** A message left for this session, given to it: false for another's, left there. */
export async function takeMessage($: Listing & Host<'prompt'>, message: Message, machine: string): Promise<boolean> {
  const me = await whoAmI($)
  if (me === null || (message.to === ANY_COORDINATOR ? roleOf(me.name) !== 'coordinator' : holderOf(me.name) !== holderOf(message.to))) return false
  if (await standingDown($, await $.session.id(), async () => me.name)) return false
  // Not awaited: the host holds a prompt submitted over a running turn until that turn ends, and the pull would wait with it.
  void Promise.resolve($.prompt.submit({ text: `[module] ${message.from} on ${machine} writes to you:\n${message.text}` }))
    .catch((err: unknown) => logLine($, 'todo', `a message of ${message.from} on ${machine} not submitted: ${messageOf(err)}`))
  return true
}

/** A request read from the inbox, checked as an item of a list is (parseTodoItem); null for any other line. */
export function parseTodoLine(line: string): Carried | null {
  if (!line.startsWith(TODO_LINE)) return null
  let raw: unknown
  try {
    raw = JSON.parse(line.slice(TODO_LINE.length))
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { to, ...fields } = raw as Record<string, unknown>
  if (typeof to !== 'string' || to.trim() === '' || (fields['label'] !== undefined && typeof fields['label'] !== 'string')) return null
  const item = parseTodoItem({ ...fields, label: fields['label'] ?? '', v: TODO_VERSION, id: 1, state: 'open', verdict: '', opened: 'carried' })
  if (item === undefined) return null
  const owner = { ...(item.rows ? { rows: item.rows } : {}), ...(item.agent ? { agent: item.agent } : {}), ...(item.waits ? { waits: item.waits } : {}) }
  return {
    to: to.trim(),
    set: { words: item.words, said_at: item.said_at, from: item.from, ...(item.label ? { label: item.label } : {}), ...(item.images ? { images: item.images } : {}), owner, ...(item.fast ? { fast: true as const } : {}), ...(item.ref ? { ref: item.ref } : {}) },
  }
}

// The remote row of the session a request is for: the machine it was measured on.
async function remoteRowOfHolder($: Held, holder: string): Promise<RemoteRow | null> {
  const dir = `${await storeOf($)}/${REMOTE_ROWS_DIR}`
  for (const entry of await $.fs.list(dir).catch(() => [])) {
    if (entry.kind !== 'file' || entry.name.includes('.tmp-')) continue
    const row = parseRemoteRow(`${ROW_MARKER}${String(await $.fs.read(`${dir}/${entry.name}`).catch(() => ''))}`)
    if (row && holderOf(row.name) === holder) return row
  }
  return null
}

// A request for a session whose row was read over ssh from a mapped machine is written into the inbox
// of the root that row was read under, its images copied beside it first: its module records it in
// that session's list and tells it. Else why not (no route yet, or the write failed): the caller
// keeps it waiting for the pull that reads its row.
async function carryOverSsh($: Held, to: string, set: TodoAdd): Promise<Answer | string> {
  const row = await remoteRowOfHolder($, holderOf(to))
  if (row === null) return `no row of ${holderOf(to)} is read here`
  const machine = row.machine.toLowerCase()
  const at = await rootOver($, machine, `${ROW_ROOT}${row.name}`)
  const refused = 'refused' in at ? at.refused : await carryTo($, machine, at, to, set)
  if (refused === null) return { result: `Sent to ${to} on ${row.machine} through its inbox: its module records it in its list there and tells it.` }
  await logLine($, 'todo', `a request for ${holderOf(to)} is not carried over ssh: ${refused}`)
  return refused
}

// One request written into the request directory under `at` on `machine`, its images first: null once
// written, else why not; an image that cannot be read writes nothing.
async function carryTo($: Host<'process'>, machine: string, at: { dest: string; root: string }, to: string, set: TodoAdd): Promise<string | null> {
  const files: InboxFile[] = []
  const stamp = Date.now()
  for (const [i, image] of (set.images ?? []).entries()) {
    const read = await $.process.run(['base64', '-i', image], { timeoutMs: 20_000, cwd: CHILD_CWD }).catch((err: unknown) => ({ exitCode: -1, stdout: '', stderr: messageOf(err) }))
    const base64 = String(read.stdout ?? '').replace(/\s/g, '')
    if (read.exitCode !== 0 || base64 === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return `the image ${image} could not be read`
    files.push({ path: `${inboxFilesDir(at.root, TODO_INBOX_DIR)}/${stamp}-${i}-${image.slice(image.lastIndexOf('/') + 1).replace(/[^A-Za-z0-9._-]/g, '_')}`, base64 })
  }
  const carried: TodoAdd = { ...set, ...(files.length > 0 ? { images: files.map(file => file.path) } : {}) }
  return writeOver($, machine, at, todoLine(to, carried), files, TODO_INBOX_DIR)
}

// --- a request kept waiting for a session whose module leaves no row yet ---------------------------
// Its module predates the route, or it is not running: the request waits in the store, one file per
// holder, until the coordinator's pull reads that session's left row and writes it into its inbox
// (carryWaiting); the facts show it waiting meanwhile (skills/coordinator/scripts/facts.ts).
type Waiting = { to: string; set: TodoAdd; at: string; reason: string }

const carriedPath = (store: string, holder: string): string => `${store}/${CARRIED_DIR}/${holder.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`

function waitingOf(text: string): { line: string; waiting: Waiting }[] {
  return text.split('\n').flatMap(line => {
    try {
      const raw: unknown = JSON.parse(line)
      const o = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
      const set = o['set'] as TodoAdd | undefined
      return typeof o['to'] === 'string' && typeof set?.words === 'string' && typeof set.said_at === 'string' && typeof set.from === 'string'
        ? [{ line, waiting: raw as Waiting }] : []
    } catch {
      return []
    }
  })
}

async function keepWaiting($: Held, to: string, set: TodoAdd, reason: string, now: Date): Promise<Answer> {
  const path = carriedPath(await storeOf($), holderOf(to))
  const waiting: Waiting = { to, set, at: `${now.toISOString().slice(0, 19)}Z`, reason }
  let unread: string | null
  try {
    unread = await changeFile($, path, current => `${current}${JSON.stringify(waiting)}\n`)
  } catch (err) {
    unread = messageOf(err)
  }
  if (unread !== null) return refuse(`Not sent to ${to} (${reason}), and not kept waiting: the requests waiting for it could not be read (${unread}).`)
  return { result: `Kept waiting for ${to} (${reason}): the coordinator's pull writes it into its inbox once its module leaves its row there; the facts show it waiting until then.` }
}

/**
 * The requests kept waiting for the sessions whose rows were just read on `machine` (remote-pull.ts
 * keepRows), written into their inbox there; each written is taken out of its file, one that fails stays.
 */
export async function carryWaiting($: Listing, machine: string, names: readonly string[]): Promise<void> {
  const store = await storeOf($)
  for (const name of names) {
    const path = carriedPath(store, holderOf(name))
    const read = await $.fs.read(path).then(text => String(text), (err: unknown) => (/ENOENT|no such/i.test(messageOf(err)) ? '' : { error: messageOf(err) }))
    if (typeof read !== 'string') {
      await logLine($, 'todo', `the requests waiting for ${holderOf(name)} could not be read: ${read.error}`)
      continue
    }
    const waiting = waitingOf(read)
    if (waiting.length === 0) continue
    const at = await rootOver($, machine, `${ROW_ROOT}${name}`)
    if ('refused' in at) {
      await logLine($, 'todo', `the requests waiting for ${holderOf(name)} are not carried: ${at.refused}`)
      continue
    }
    const written = new Set<string>()
    for (const { line, waiting: one } of waiting) {
      const refused = await carryTo($, machine, at, one.to, one.set)
      if (refused === null) written.add(line)
      else await logLine($, 'todo', `a request waiting for ${holderOf(name)} is not carried: ${refused}`)
    }
    if (written.size === 0) continue
    const unread = await changeFile($, path, current => current.split('\n').filter(line => line !== '' && !written.has(line)).map(line => `${line}\n`).join(''))
    if (unread !== null) await logLine($, 'todo', `the requests written for ${holderOf(name)} are still waiting: their file could not be read again (${unread})`)
    else await logLine($, 'todo', `${written.size} request(s) waiting for ${holderOf(name)} written into its inbox on ${machine}`)
  }
}

/**
 * A request read from this machine's request directory (remote-asked.ts readInbox), taken by its
 * holder alone: recorded in its list once (by the write's `ref`), submitted to it, and marked told. Any
 * other session, or the holder before it is told, leaves the line for the next reading (false).
 */
export async function takeTodoLine($: Listing & Host<'prompt'>, carried: Carried, now: Date = new Date()): Promise<boolean> {
  const holder = holderOf(carried.to)
  try {
    const me = await whoAmI($)
    if (me === null || holderOf(me.name) !== holder) return false
    // The successor of a held succession takes nothing: the request is its predecessor's to be told.
    if (await standingDown($, await $.session.id(), async () => me.name)) return false
    const ref = carried.set.ref
    let item = ref === undefined ? undefined : (await readTodos($, carried.to)).find(one => one.ref === ref)
    if (item?.told !== undefined) {
      await logLine($, 'todo', `to-do ${item.id} of ${holder}, read from the inbox again, was told already: the line is removed`)
      return true
    }
    if (item === undefined) {
      const made = await writeTodos($, carried.to, text => addTodo(text, carried.set, now))
      if ('error' in made) {
        await logLine($, 'todo', `a request for ${holder} read from the inbox is not recorded: ${made.error}`)
        return false
      }
      item = made.item
      await logLine($, 'todo', `to-do ${item.id} from ${carried.set.from}, read from the inbox, recorded in the list of ${holder}`)
    }
    const taken: unknown = await $.prompt.submit({ text: messageOfRequest(item, carried.set, now) })
    if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) {
      await logLine($, 'todo', `to-do ${item.id} of ${holder} not told (the host dropped it: ${String(taken.drop)}): left for the next reading`)
      return false
    }
    if (ref !== undefined) {
      const marked = await writeTodos($, carried.to, text => toldTodo(text, ref, now))
      if ('error' in marked) await logLine($, 'todo', `to-do ${item.id} of ${holder} told, not marked told: ${marked.error}`)
    }
    return true
  } catch (err) {
    await logLine($, 'todo', `a request for ${holder} read from the inbox is left for the next reading: ${messageOf(err)}`)
    return false
  }
}

/**
 * The requests kept waiting here for this session's own name (keepWaiting), taken as a line of the
 * request directory is (takeTodoLine): a name once seen from another machine may run on this one now,
 * where no pull carries them. Each taken leaves its file; one left stays for the next reading.
 */
export async function takeWaiting($: Listing & Host<'prompt'>, now: Date = new Date()): Promise<void> {
  const me = await whoAmI($)
  if (me === null) return
  const path = carriedPath(await storeOf($), holderOf(me.name))
  const taken = new Set<string>()
  for (const { line, waiting } of waitingOf(String(await $.fs.read(path).catch(() => '')))) {
    if (await takeTodoLine($, { to: waiting.to, set: waiting.set }, now)) taken.add(line)
  }
  if (taken.size === 0) return
  const unread = await changeFile($, path, current => current.split('\n').filter(line => line !== '' && !taken.has(line)).map(line => `${line}\n`).join(''))
  if (unread !== null) await logLine($, 'todo', `the requests taken by ${holderOf(me.name)} here are still waiting: their file could not be read again (${unread})`)
}

async function closing($: Held, me: { name: string }, action: 'row' | 'wait' | 'done' | 'drop' | 'defer', e: Record<string, unknown>, now: Date): Promise<Answer> {
  const id = e['id']
  if (typeof id !== 'number' || !Number.isInteger(id)) return refuse(`${action} names the to-do by its \`id\`, a number.`)
  if (action === 'wait') {
    // What it waits on and why are kept when the call does not give them anew: new dates are enough.
    const kept = (await readTodos($, me.name)).find(item => item.id === id)?.waits
    const wait = parseWait(kept ? { ...e, waits_on: e['waits_on'] ?? kept.on, why: e['why'] ?? kept.why } : e)
    if ('error' in wait) return refuse(wait.error)
    if (wait.waits === undefined) return refuse('wait names what it waits on anew: waits_on, why, until and deadline.')
    const waits = wait.waits
    const made = await writeTodos($, me.name, text => waitTodo(text, id, waits, e['fast'] === true))
    // The dates alone: what was kept is not said again.
    const on = e['waits_on'] === undefined && e['why'] === undefined ? '' : `on ${waits.on} `
    return 'error' in made ? refuse(made.error) : { result: `To-do ${id} waits ${on}until ${waits.until}, deadline ${waits.deadline}.` }
  }
  if (action === 'row') {
    const row = e['row']
    if (typeof row !== 'number' || !Number.isInteger(row) || row < 1) return refuse('row names in `row` the dispatch row the to-do turned into, a positive integer.')
    const made = await writeTodos($, me.name, text => rowTodo(text, id, row))
    return 'error' in made ? refuse(made.error) : { result: `To-do ${id} names rows ${made.item.rows?.join(', ')}; their state is the record's.` }
  }
  // The list is shared with the predecessor, whose items are not a stood-down successor's to close.
  if (await standingDown($, await $.session.id(), async () => me.name)) {
    return refuse(`${action} is refused while his hold on this succession stands: the list is your predecessor's.`)
  }
  const said = (field: 'outcome' | 'words'): string => (typeof e[field] === 'string' ? e[field].trim() : '')
  if (action === 'done' && said('outcome') === '') return refuse('done names in `outcome` the proof: a pull request, a file, or « row 170 ».')
  if (action === 'drop' && said('words') === '') return refuse('drop passes in `words` his own words that drop it, dated: it is closed without being done.')
  if (action === 'defer' && said('words') === '') return refuse('defer passes in `words` his ruling that puts it off, dated.')
  const made = await writeTodos($, me.name, text => {
    if (action === 'done') return closeTodo(text, id, said('outcome'), now)
    if (action === 'drop') return closeTodo(text, id, `${DROPPED}${said('words')}`, now)
    return deferTodo(text, id, said('words'))
  })
  if ('error' in made) return refuse(made.error)
  return { result: action === 'defer' ? `To-do ${id} put off; it stays open.` : `To-do ${id} closed.` }
}

const closedLine = (item: TodoItem): string => `- to-do ${todoName(item)}: ${item.verdict}. ` + (item.verdict.startsWith(DROPPED)
  ? 'He dropped it: stop its work, and close its rows that no other open to-do names.'
  : 'He saw it work: ask him nothing more about it.')

/** The line a holder is told for the items he closed from the « Demandes » tab. */
export const closedText = (items: readonly TodoItem[]): string => ['[module] The operator closed from his « Demandes » tab:', ...items.map(closedLine)].join('\n')

/** What his press says told to the session named `holder`, this one or another: null once delivered, else why not. */
export async function tellByHim($: Listing & Host<'prompt'>, holder: string, text: string): Promise<string | null> {
  try {
    const me = await holderSelf($)
    if (me !== null && todoFile(me.name) === todoFile(holder)) return dropped(await $.prompt.submit({ text }))
    const sent = await $.session.send({ to: holder, text })
    return sent.isDelivered ? null : sent.reason
  } catch (err) {
    return messageOf(err)
  }
}

/** A trial of `holder`'s list put off by his press in « Décisions » until `at`: null once written, else why not. */
export async function postponeByHim($: Listing, holder: string, id: number, at: Date): Promise<string | null> {
  const made = await writeTodos($, holder, text => postponeTodo(text, id, at))
  return 'error' in made ? made.error : null
}

/** A trial of `holder`'s list answered by his press: written in the list, then told; a message lost leaves the item due, told by the beat. */
export async function answerByHim($: Listing & Host<'prompt'>, holder: string, id: number, answer: string, text: string, now: Date): Promise<string | null> {
  const made = await writeTodos($, holder, list => answerTodo(list, id, answer, now))
  if ('error' in made) return made.error
  const why = await tellByHim($, holder, `${text}\n(to-do ${id} of this session's list)`)
  if (why === null) await markSurfaced($, holder, dueTodos([made.item], now.getTime()), now.getTime())
  else await logLine($, 'todo', `to-do ${id} of ${holder} answered from the tab, its holder told at its next beat: ${why}`)
  return null
}

/**
 * An item of `holder`'s list closed by his press in the « Demandes » tab: null once closed, else why not.
 * Its holder reads it beside its next prompt; `wakes` sends it one message instead.
 */
export async function closeByHim($: Listing & Host<'prompt'>, holder: string, id: number, verdict: string, now: Date, wakes: boolean): Promise<string | null> {
  const made = await writeTodos($, holder, text => closeTodo(text, id, verdict, now, !wakes))
  if ('error' in made) return made.error
  if (!wakes) return null
  const why = await tellByHim($, holder, closedText([made.item]))
  if (why === null) return null
  await logLine($, 'todo', `to-do ${id} of ${holder} dropped from the tab, its holder not woken, told at its next prompt: ${why}`)
  await markTold($, holder, [made.item], true)
  return null
}

// The items told to their holder, or, `untold`, still to be said beside its next prompt.
async function markTold($: Listing, name: string, items: readonly TodoItem[], untold = false): Promise<void> {
  await updateOver(storeIo($), todoPath(await dataDir($), name), current => (current === undefined ? undefined : untoldTodos(current, items.map(item => item.id), untold)))
}

/** What the tool answers to one call; `now` is the instant it records. */
export async function callTodo($: Held, e: Record<string, unknown>, now: Date = new Date()): Promise<Answer> {
  if (e['agentId']) return refuse("only the session's main thread keeps a to-do list.")
  const action = ACTIONS.find(known => known === e['action'])
  if (action === undefined) return refuse(`action is one of ${ACTIONS.join(', ')}.`)
  const me = await holderSelf($, true)
  if (me === null) return refuse('This session keeps no to-do list.')
  if (action === 'list') {
    const items = await readTodos($, me.name)
    if (e['id'] !== undefined) {
      const item = items.find(one => one.id === e['id'])
      return item === undefined ? refuse(`no to-do ${String(e['id'])} in this list`) : { result: shown(item) }
    }
    const open = openTodos(items)
    return { result: open.length === 0 ? 'no open to-do.' : [`${open.length} open to-do (one whole: list with its id):`, ...open.map(briefly)].join('\n') }
  }
  const answer = action === 'add' ? await add($, me, e, now) : action === 'take' ? await take($, me, e['from']) : await closing($, me, action, e, now)
  await showFast($, me)
  return answer
}

// Whether an open to-do of the holder's list is marked `fast`,
// copied into what its session shows (the shown file: the pane, the status line, the other machine), the field
// dropped, never false, once none is.
async function showFast($: Shows, me: { name: string }): Promise<void> {
  try {
    const fast = openTodos(await readTodos($, me.name)).some(item => item.fast)
    await publishShown($, await $.session.id(), shown => ((shown.fast ?? false) === fast ? null : { fast: fast || undefined }))
  } catch (err) {
    await logLine($, 'todo', `the voie rapide not shown: ${messageOf(err)}`)
  }
}

/** The count of open items in each list, by the list's file name (todo-format.ts's todoFile of the holder). */
export async function todoCounts($: Held): Promise<Map<string, number>> {
  const dir = `${await dataDir($)}/${TODO_CONTRACT.dir}`
  const counts = new Map<string, number>()
  for (const entry of await $.fs.list(dir).catch(() => [])) {
    if (entry.kind !== 'file' || !entry.name.endsWith(TODO_CONTRACT.suffix) || entry.name.includes('.tmp-')) continue
    const open = openTodos(todoItems(String(await $.fs.read(`${dir}/${entry.name}`).catch(() => ''))))
    if (open.length > 0) counts.set(entry.name, open.length)
  }
  return counts
}

/** The open items of a holder, split: the ones he did not put off, and the ones he did. */
export async function openFor($: Held, name: string): Promise<{ pending: TodoItem[]; deferred: TodoItem[] }> {
  const items = await readTodos($, name)
  return { pending: pendingTodos(items), deferred: deferredTodos(items) }
}

// What the declared wait asks before it takes a done or a deferred: the refusal while an item is open
// that the kind cannot take (a done takes none; a deferred takes only those he put off), else null.
export async function holdsTodos($: Held, wait: DeclaredWait): Promise<string | null> {
  if (wait.kind !== 'done' && wait.kind !== 'deferred') return null
  const me = await whoAmI($)
  if (me === null) return null
  const { pending, deferred } = await openFor($, me.name)
  const left = wait.kind === 'done' ? [...pending, ...deferred] : pending
  return left.length === 0 ? null : todoRefusal(left, wait.kind)
}

/** The refusal that names the open items and what to do with each. */
export const todoRefusal = (left: readonly TodoItem[], kind: 'done' | 'deferred'): string => todoOpen(left.map(todoName), kind)

// The role of the session at its start, null when it cannot be told: the tool is then kept, never dropped on a guess.
async function roleAtStart($: Held): Promise<string | null> {
  try {
    return await sessionRole($, await $.session.id())
  } catch (err) {
    await logLine($, 'todo', `role at start not read: ${messageOf(err)}`)
    return null
  }
}

/** How often the module reads its holder's list for a wait date passed. */
export const SURFACE_TICK_MS = 5 * 60_000

const toldKey = ({ item, date }: DueTodo): string => `${item.id} ${date} ${item.waits?.until} ${item.waits?.deadline}`

/** What the holder is told for the items a wait date of which passed: one line each, its wait read with `list`. */
export function surfaceText(due: readonly DueTodo[]): string {
  return [`[module] ${due.length === 1 ? 'A to-do of your list is' : `${due.length} to-dos of your list are`} due:`,
    ...due.map(({ item, date }) => `- to-do ${todoName(item)}${date === 'deadline' ? ', deadline passed' : ''}`),
    'What one waited on: todo list with its id. Do it and close it (todo done), hand it to a row or an agent (todo row, todo add … agent), or wait again with a new date (todo wait).'].join('\n')
}

// The items he closed from the tab and not said yet; none for the successor of a held succession.
async function untoldClosed($: Surfacing, name: string): Promise<TodoItem[]> {
  const closed = (await readTodos($, name)).filter(item => item.untold)
  return closed.length === 0 || await standingDown($, await $.session.id(), async () => name) ? [] : closed
}

// The items due and not said yet; none for the successor of a held succession.
async function unsaidDue($: Surfacing, name: string, now: number): Promise<DueTodo[]> {
  const due = dueTodos(await readTodos($, name), now)
  return due.length === 0 || await standingDown($, await $.session.id(), async () => name) ? [] : due
}

// Marked only as told: the same item, date and wait. One whose wait was set anew meanwhile is left due.
async function markSurfaced($: Listing, name: string, due: readonly DueTodo[], now: number): Promise<void> {
  const told = new Set(due.map(entry => toldKey(entry)))
  await updateOver(storeIo($), todoPath(await dataDir($), name), current => current === undefined ? undefined
    : surfaceTodos(current, dueTodos(todoItems(current), now).filter(entry => told.has(toldKey(entry)))))
}

// Why the host did not take a prompt, or null once it did.
const dropped = (taken: unknown): string | null =>
  (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop ? String(taken.drop) : null)

/**
 * One reading of the holder's list: the items a wait date of which passed and that were not surfaced
 * for it, told in one line, then marked under the store's lock. A mark that fails tells them again at
 * the next reading: a to-do told twice, never one left untold. Answers the items told.
 */
export async function surfaceDue($: Surfacing, name: string, now: number = Date.now()): Promise<DueTodo[]> {
  const due = await unsaidDue($, name, now)
  if (due.length === 0) return []
  const why = dropped(await $.prompt.submit({ text: surfaceText(due) }))
  if (why !== null) throw new Error(`the host dropped the wake: ${why}`)
  await markSurfaced($, name, due, now)
  return due
}

/** How long a session of no role rests on the same open items of its own before it is woken again: doubled at each wake, up to OWN_REST_MAX_MS. */
export const OWN_REST_MS = 10 * 60_000
export const OWN_REST_MAX_MS = 2 * 60 * 60_000

/** What a session of no role at rest is told of the items of its list that are its own to carry on. */
export function ownText(own: readonly TodoItem[]): string {
  return [`[module] This session is at rest and ${own.length === 1 ? 'a request of the operator in its list is' : `${own.length} requests of the operator in its list are`} open, taken by no one and waiting on nothing:`,
    ...own.map(item => `- to-do ${todoName(item)}`),
    'Carry one on now. One that cannot go on: say what it waits on and until when (todo wait), or close it with its proof (todo done).'].join('\n')
}

/** The one timer armed and whose it is, whether a reading is under way, the session's turns (one running, when the last ended), the due items last held back, and the wakes made for the same items of its own. */
type Surface = { armed: { sessionId: string; name: string; timer: Timer } | null; running: boolean; inTurn: boolean; ended: number; held: string; own: { keys: string; wakes: number; at: number } }

/**
 * One reading of the list of a session of no role at rest: the items that are its own to carry on, told in one line.
 * The same items are told again after OWN_REST_MS, doubled at each wake: a session that leaves them is woken less and
 * less often, never left. Answers the items told.
 */
export async function wakeOwn($: Surfacing, memory: Pick<Surface, 'own'>, name: string, now: number = Date.now()): Promise<TodoItem[]> {
  const own = ownTodos(await readTodos($, name), now)
  const keys = own.map(item => item.id).join()
  if (keys !== memory.own.keys) memory.own = { keys, wakes: 0, at: 0 }
  const rest = memory.own.wakes === 0 ? 0 : Math.min(OWN_REST_MS * 2 ** (memory.own.wakes - 1), OWN_REST_MAX_MS)
  if (own.length === 0 || now - memory.own.at < rest || await standingDown($, await $.session.id(), async () => name)) return []
  const why = dropped(await $.prompt.submit({ text: ownText(own) }))
  if (why !== null) throw new Error(`the host dropped the wake: ${why}`)
  memory.own = { keys, wakes: memory.own.wakes + 1, at: now }
  await logLine($, 'todo', `${own.length} open to-dos of its own told to the session at rest (wake ${memory.own.wakes})`)
  return own
}

// The host's clock, which a test sets; the machine's when it gives none.
async function clockMs($: Surfacing): Promise<number> {
  try {
    const now = Number(await $.clock.now())
    return Number.isFinite(now) ? now : Date.now()
  } catch {
    return Date.now()
  }
}

// A session in a turn, or whose last ended less than a beat ago, is told beside its next prompt, not woken.
const isActive = async ($: Surfacing, memory: Surface): Promise<boolean> => memory.inTurn || await clockMs($) - memory.ended < SURFACE_TICK_MS

// The timer armed for this holder; answers the reading it runs. `own`: a session of no role, woken at rest for the
// items it holds itself, in a reading that told none due.
function armSurface($: Surfacing, memory: Surface, sessionId: string, name: string, own = false): () => Promise<void> {
  memory.armed?.timer.cancel()
  const tick = async (): Promise<void> => {
    if (memory.running) return
    memory.running = true
    try {
      const due = await surfaceDue($, name)
      if (own && due.length === 0 && !await isActive($, memory)) await wakeOwn($, memory, name, await clockMs($))
    } catch (err) {
      await logLine($, 'todo', `surface: ${messageOf(err)}`)
    } finally {
      memory.running = false
    }
  }
  // Said when what is held back changes: the beat takes the same decision again.
  const hold = async (): Promise<void> => {
    try {
      const due = await unsaidDue($, name, Date.now())
      const keys = due.map(toldKey).join()
      if (keys !== memory.held && due.length > 0) await logLine($, 'todo', `${due.length} due to-dos not woken: session active`)
      memory.held = keys
    } catch (err) {
      await logLine($, 'todo', `surface: ${messageOf(err)}`)
    }
  }
  memory.armed = { sessionId, name, timer: $.clock.every(SURFACE_TICK_MS, () => void isActive($, memory).then(active => (active ? hold() : tick()))) }
  return tick
}

// The reading armed at a keeper's turn end and at its session's start, once per session id (a /clear's new
// session arms its own), read every SURFACE_TICK_MS, and at once when a turn end armed it. The start's is for a
// module reloaded under a resting session, which sees no turn end of its own: nothing is submitted during it.
// The beat wakes a resting session alone: an active one reads what fell due beside its next prompt.
export function registerSurface(on: On<Surfacing>): void {
  const memory: Surface = { armed: null, running: false, inTurn: false, ended: 0, held: '', own: { keys: '', wakes: 0, at: 0 } }
  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) memory.inTurn = true
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'todo', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('prompt.submit', {}, async ($, e, next) => {
    const now = Date.now()
    const armed = memory.armed
    let due: DueTodo[] = []
    let closed: TodoItem[] = []
    try {
      // Not the beat's own wake, which says them itself, nor a command's line, whose context no model reads.
      if (armed !== null && !memory.running && e.agentId === undefined && fieldsOf(e)?.['command'] === undefined && armed.sessionId === await $.session.id()) {
        due = await unsaidDue($, armed.name, now)
        closed = await untoldClosed($, armed.name)
      }
    } catch (err) {
      await logLine($, 'todo', `surface: ${messageOf(err)}`)
    }
    if (armed === null || (due.length === 0 && closed.length === 0)) return next(e)
    const taken = await next({ ...e, context: [...(e.context ?? []), ...(due.length === 0 ? [] : [surfaceText(due)]), ...(closed.length === 0 ? [] : [closedText(closed)])] })
    if (dropped(taken) !== null) return taken
    const failed = (err: unknown) => logLine($, 'todo', `surface: ${messageOf(err)}`)
    if (due.length > 0) {
      await logLine($, 'todo', `${due.length} due to-dos given beside the prompt`)
      await markSurfaced($, armed.name, due, now).catch(failed)
    }
    if (closed.length > 0) await markTold($, armed.name, closed).catch(failed)
    return taken
  }).catch(async ($, e, next) => {
    await logLine($, 'todo', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('session.start', {}, async ($, e, next) => {
    try {
      const sessionId = await $.session.id()
      // Not whoAmI: it keeps « no name » a minute, and the first turn's end would then arm nothing.
      const name = memory.armed?.sessionId === sessionId ? null : await sessionNameOf($, sessionId)
      const role = roleOf(name)
      if (name && (role === null || KEEPERS.includes(role))) armSurface($, memory, sessionId, name, role === null)
    } catch (err) {
      await logLine($, 'todo', `surface: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'todo', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId) return next(e)
    memory.inTurn = false
    memory.ended = await clockMs($)
    try {
      const sessionId = await $.session.id()
      const me = await holderSelf($, true)
      if (me === null) return next(e)
      // At every turn's end: a successor shows the list it took over.
      await showFast($, me)
      // A session of no role named since its start reads the list of the name it has now.
      if (memory.armed?.sessionId === sessionId && memory.armed.name === me.name) return next(e)
      await armSurface($, memory, sessionId, me.name, me.role === NO_ROLE)()
    } catch (err) {
      await logLine($, 'todo', `surface: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'todo', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}

export function register(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    try {
      // An agent carries no list, and the tool's text is about a thousand characters of its context:
      // it is not registered for it. The role is the row's, else the launch name's; a role not known
      // yet (an operator's session, named after its first turn) keeps the tool.
      if (await roleAtStart($) === 'worker') return next(e)
      await $.tool.register({
        name: TODO_TOOL,
        isDeferred: false,
        description: "Records, as the operator said it, a request of his that will not be done within this turn or that is for another session, and closes it later. "
          + 'action: `add` (words: as given; said_at: when; to: another session, whose list is written first and which is sent the message; label: a short name; images: absolute paths of the images he gave; '
          + 'and, unless to names another session, which then takes it, who takes it, row: a dispatch row or agent: an agent\'s session name, or what it waits on, waits_on, why, until and deadline: ISO instants), '
          + '`row` (id, row: a dispatch row it turned into), `wait` (id, waits_on, why, until, deadline: a new wait; waits_on and why left out are kept), `done` (id, outcome: the proof, a pull request, a file or a row), `drop` (id, words: his words that drop it), `defer` (id, words: his ruling that puts it off), `list` (a line an item; with id, that one whole, his words and its wait), `take` (from: a session that runs no more, whose open requests this one takes up). '
          + '`fast: true` (add, wait): his « voie rapide » state, no taker nor wait, closed on his ending words. `him: true`: the wait is a trial or gesture of his, shown to him as you write it: waits_on is one plain sentence to him (what to do, where, the full address); show_at: the ISO instant he is shown it from.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: [...ACTIONS] },
            words: { type: 'string' },
            said_at: { type: 'string' },
            to: { type: 'string' },
            from: { type: 'string' },
            label: { type: 'string' },
            images: { type: 'array', items: { type: 'string' } },
            id: { type: 'integer' },
            outcome: { type: 'string' },
            row: { type: 'integer' },
            agent: { type: 'string' },
            waits_on: { type: 'string' },
            why: { type: 'string' },
            until: { type: 'string' },
            deadline: { type: 'string' },
            fast: { type: 'boolean' },
            him: { type: 'boolean' },
            show_at: { type: 'string' },
          },
          required: ['action'],
        },
      })
    } catch (err) {
      await logLine($, 'todo', `${TODO_TOOL} not registered: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'todo', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('tool.call', { tool: `mcp__orchestrator__${TODO_TOOL}` }, async ($, e) => callTodo($, e)).catch(async ($, e, next) => {
    await logLine($, 'todo', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return { result: 'the to-do could not be recorded; the module\'s log says why', isError: true }
  })
}
