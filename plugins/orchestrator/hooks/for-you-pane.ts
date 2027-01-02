// hooks/for-you-pane.ts
// The « Décisions » and « Questions » tabs of /supervision, and what its bar counts in each: what waits on the operator alone,
// one card an item, with since when and the tab to act in, its lines cut to one row each and unfolded whole by its
// button when one is cut (« Décisions » is unfolded from the start); his questions are cards of « Questions »
// (a coordinator's draws them with their controls, supervision.ts), the rest of « Décisions ».
// Read from what the module already keeps:
// the sessions' rows (a permission dialog, a question asked in one or written in prose, the pull requests waiting on
// his merge), the round's questions asked with `ask`, and the to-dos whose wait is marked `him`.
// The merges and to-dos of other machines do not travel here: a line names those machines. A card of « Décisions » says
// what it asks of him and is settled there by its buttons (decisions.ts), but for a dialog, answered in its tab alone. Drawn in a window the module keeps itself (window.ts), from its top.
import { askedInDialog, DIALOG_BLOCKS, readOpenSessions, storeOf, TRACK_COLUMNS, wrapWords, type OpenSessions } from './supervision.ts'
import { fitsWindow, keptPresses, ownWindow, type Piece } from './window.ts'
import { askedGroups, readAsked, type Asked } from './question.ts'
import { waitingOnMerge } from './unattended.ts'
import { namesPr } from './wait.ts'
import { parsePrFile } from './pr-file-format.ts'
import { prFilePath } from '../core/pr-file.ts'
import { when } from './op-question-pane.ts'
import { isAbsent, textOf } from './op-question.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { isForHim, openTodos, todoItems, TODO_CONTRACT } from './todo-format.ts'
import { dataDir, logLine, stateDir, storeIo } from './module-io.ts'
import { prKey, WAITS_HEAD } from '../core/pr-ledger.ts'
import { ROUND_DIR } from '../core/orchestration.ts'
import { ownPane, type TabId } from './tabs.ts'
import { answeredFor, asksOf, choicesOf, decide, laterTimes, parisHour, readDecisions, type Card, type Choice, type Decision } from './decisions.ts'
import { messageOf, type Events, type Host } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui' | 'clock' | 'prompt'>

export const FOR_YOU_PANE = 'for-you'
export const ASKED_PANE = 'questions'
const POLL_MS = 2000
const REDRAW_MS = 20 * 1000
// A card's cells beside its text: its border and its padding.
const CARD_COLUMNS = 4
// The cells a card's fold button takes before its title, the space after it included.
const FOLD_COLUMNS = 4
// How long a first press on a button that takes two waits for the second.
const CONFIRM_MS = 10 * 1000
// A button's cells beside its label, the gap after it included.
const BUTTON_COLUMNS = 6

// The kinds, in the order drawn: a dialog stops its session now.
const KINDS = [
  { kind: 'dialog', head: 'Autorisations', color: 'error' },
  { kind: 'question', head: 'Questions à trancher', color: 'warning' },
  { kind: 'merge', head: 'Fusions à valider', color: 'success' },
  { kind: 'trial', head: 'Essais demandés', color: 'autoAccept' },
  { kind: 'finding', head: 'Constats à trancher', color: 'warning' },
  { kind: 'build', head: 'Chantiers', color: 'autoAccept' },
] as const

// His questions are in « Questions » alone, nothing counted twice (his answer of 2026-12-07T19:36Z).
const isAsked = (entry: Waiting): boolean => entry.kind === 'question'
const isDecision = (entry: Waiting): boolean => !isAsked(entry) && entry.shown !== true

// The entries each tab lists; `isAsked` and `isDecision` are what the bar counts.
const TABS = {
  [ASKED_PANE]: { lists: isAsked, empty: 'Aucune question pour vous.' },
  [FOR_YOU_PANE]: { lists: (entry: Waiting): boolean => !isAsked(entry), empty: 'Aucune décision à prendre.' },
} as const
type Tab = keyof typeof TABS

export type Waiting = {
  kind: (typeof KINDS)[number]['kind']
  what: string
  /** A question dialog's question, under its title. */
  detail?: string
  /** Shown and not counted: a build's state while a goal is still to reach, which asks him nothing. */
  shown?: true
  /** A pull request's address: `what` then starts with its name, the link's text. */
  link?: { href: string; text: string }
  blocks: string | null
  since: string | null
  tab: string
  machine: string | null
  /** Asked with `ask`: a coordinator's tab answers it. */
  answerable?: true
  /** What he is asked to do, in one sentence. */
  asks?: string
  /** The to-do a trial is the wait of. */
  todo?: { holder: string; id: number }
  /** His answer from this tab, left to its session for a while: shown and not counted. */
  answered?: Decision
}
export type ForYou = { entries: readonly Waiting[]; machines: readonly string[]; unread: readonly string[] }

// `generation` ends the clock of before: a shot still pending runs nothing.
// `read` is the last reading of a tab's cards, kept for the draws of a move until the clock sees the store change.
// `turned`: the cards he folded or unfolded, by their id, until the pane closes; `asked`: a first press waiting for its second;
// `putting`: the card whose hours are shown; `settling`: the cards being settled, and `failed` why one was not.
type Memory = { counts: Partial<Record<TabId, number>> | null; watching: boolean; generation: number; seen: string; sinceDraw: number; read: ForYou | null; turned: Set<string>; asked: { key: string; choice: string; at: number } | null; putting: string | null; settling: Set<string>; failed: Map<string, string> }
const memory: Memory = { counts: null, watching: false, generation: 0, seen: '', sinceDraw: 0, read: null, turned: new Set(), asked: null, putting: null, settling: new Set(), failed: new Map() }
// One for the two tabs: only one is shown, and a tab shown again starts at its top.
export const cardsWindow = ownWindow('cards', 'top')

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * Everything that waits on him now, the oldest first, with the other machines and the sources not read. `known`: what the
 * caller has just read of the store and of the round, never read twice.
 */
export async function readWaiting($: Held, known?: { open: OpenSessions; asked: readonly Asked[] }, now: number = Date.now()): Promise<ForYou> {
  const entries: Waiting[] = []
  const unread: string[] = []
  const machines = new Map<string, string>()
  const failed = async (what: string, error: string): Promise<void> => {
    unread.push(`Non lu : ${what} (${error})`)
    await logLine($, 'supervision', `for-you: ${what} not read: ${error}`)
  }
  const root = await dataDir($)
  try {
    const { rows } = known?.open ?? await readOpenSessions($)
    const merges = new Map<string, Waiting>()
    // A session publishes its pull requests between its turns only: one the machine's file says ended waits on him no more.
    const prFile = await textOf($, prFilePath(root))
    if (typeof prFile !== 'string') await failed('prs.json', prFile.error)
    const ended = new Set((typeof prFile === 'string' ? parsePrFile(prFile)?.prs ?? [] : []).filter(pr => pr.state !== 'OPEN').map(pr => prKey(pr.repo, pr.pr).toLowerCase()))
    for (const row of Object.values(rows)) {
      const at = { tab: row.name ?? 'sans nom', machine: row.machine ?? null }
      if (row.machine) machines.set(row.machine.toLowerCase(), row.machine)
      const dialog = row.waiting === 'operator' && row.blocks?.startsWith(DIALOG_BLOCKS) ? row.blocks.slice(DIALOG_BLOCKS.length) : null
      // A question dialog names its question, not a call (permission-wait.ts): a question, titled as what it is, never by its tool.
      const question = dialog === null ? null : askedInDialog(row.blocks)
      if (question !== null) entries.push({ kind: 'question', what: 'question posée dans l’onglet', ...(question ? { detail: question } : {}), blocks: null, since: row.waiting_since ?? null, ...at })
      else if (dialog !== null) entries.push({ kind: 'dialog', what: dialog, blocks: null, since: row.waiting_since ?? null, ...at })
      for (const one of row.prose ?? []) entries.push({ kind: 'question', what: one.text, blocks: null, since: one.at, ...at })
      // The wait he declared on, when it is neither a dialog nor the module's own listing of the pull requests.
      const declared = row.waiting === 'operator' && dialog === null && !row.blocks?.startsWith(WAITS_HEAD) ? row.blocks ?? '' : ''
      for (const pr of waitingOnMerge(row.unattended?.prs ?? [])) {
        if (ended.has(prKey(pr.repo, pr.pr).toLowerCase())) continue
        const name = `${pr.repo.slice(pr.repo.lastIndexOf('/') + 1)}#${pr.pr}`
        merges.set(prKey(pr.repo, pr.pr), {
          kind: 'merge',
          what: `${name} · ${pr.waits?.why === 'ready' ? 'Ready' : pr.waits?.on ?? '?'}`,
          link: { href: `https://github.com/${pr.repo}/pull/${pr.pr}`, text: name },
          blocks: namesPr(declared, pr) ? declared : null,
          since: pr.since,
          ...at,
        })
      }
    }
    entries.push(...merges.values())
    // A session's open findings, one card each: read in code and seen by nobody, they wait on his ruling, said in that tab.
    for (const row of Object.values(rows)) {
      for (const one of row.unattended?.findings ?? []) {
        entries.push({ kind: 'finding', what: `${one.subject} (ligne ${one.id})`, blocks: null, since: null, tab: row.name ?? 'sans nom', machine: row.machine ?? null })
      }
    }
    // A session's build: its goals met and its open rows outside them. Once no goal is left to reach, those rows are his to rule on.
    for (const row of Object.values(rows)) {
      const goals = row.unattended?.goals
      if (goals === undefined || goals.total === 0) continue
      const ended = goals.left === 0
      const outside = goals.outside === 0 ? 'aucune ligne hors but' : `${goals.outside} ligne(s) hors but${ended ? ' à trancher' : ''}`
      entries.push({
        kind: 'build', what: `${ended ? 'Chantier terminé' : 'En cours'} : buts ${goals.met}/${goals.total} atteints · ${outside}`,
        blocks: null, since: null, tab: row.name ?? 'sans nom', machine: row.machine ?? null, ...(ended && goals.outside > 0 ? {} : { shown: true as const }),
      })
    }
    // Every open question, whatever is known here of the session that asks it (the operator, 2027-01-01).
    for (const asked of askedGroups(known?.asked ?? await readAsked($)).flat()) {
      entries.push({ kind: 'question', what: asked.subject, blocks: asked.blocks, since: asked.at, tab: asked.sender.name, machine: asked.origin?.machine ?? null, answerable: true })
    }
  } catch (err) {
    await failed('les sessions', messageOf(err))
  }
  const todos = `${root}/${TODO_CONTRACT.dir}`
  const files = await $.fs.list(todos).catch(async (err: unknown) => {
    if (!isAbsent(err)) await failed('les to-dos', messageOf(err))
    return []
  })
  for (const file of files) {
    if (file.kind !== 'file' || !file.name.endsWith(TODO_CONTRACT.suffix) || file.name.includes('.tmp-')) continue
    const text = await textOf($, `${todos}/${file.name}`)
    if (typeof text !== 'string') {
      await failed(file.name, text.error)
      continue
    }
    const tab = file.name.slice(0, -TODO_CONTRACT.suffix.length)
    for (const item of openTodos(todoItems(text))) {
      if (item.waits?.him === undefined || !isForHim(item, now)) continue
      const since = item.waits.shown ?? item.waits.him
      entries.push({ kind: 'trial', what: item.label, asks: item.waits.on, blocks: item.waits.why, since, tab, machine: null, todo: { holder: tab, id: item.id } })
    }
  }
  const decided = entries.some(entry => entry.kind !== 'question') ? await readDecisions($) : []
  for (const entry of entries) {
    if (entry.kind === 'question' || entry.shown) continue
    const asks = entry.asks ?? asksOf(entry.kind, entry.tab)
    if (asks !== null) entry.asks = asks
    const answered = answeredFor(decided, entry, now)
    if (answered) Object.assign(entry, { answered, shown: true })
  }
  // The machines this one is told of, a session running there or not.
  const named = parseMachines(String(await storeIo($).read(`${await stateDir($)}/${MACHINES_FILE}`).catch(() => undefined) ?? '{"version":1,"machines":{}}'))
  if (typeof named !== 'string') for (const label of named.keys()) if (!machines.has(label)) machines.set(label, label)
  entries.sort((a, b) => (a.since ?? '').localeCompare(b.since ?? ''))
  return { entries, machines: [...machines.values()].sort(), unread }
}

function age(since: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000))
  if (minutes < 60) return `${minutes} min`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
  return `${Math.floor(minutes / (24 * 60))} j`
}

const awaitsSecond = (key: string, choice: string, now: number): boolean => memory.asked?.key === key && memory.asked.choice === choice && now - memory.asked.at < CONFIRM_MS

// A card settled by his press, once at a time, its failure said under it; the store is read again for the next draw.
async function settle($: Held, entry: Waiting, key: string, choice: Choice, until?: number): Promise<void> {
  if (memory.settling.has(key)) return
  memory.settling.add(key)
  memory.asked = null
  memory.putting = null
  memory.failed.delete(key)
  try {
    const card: Card = { kind: entry.kind, what: entry.what, tab: entry.tab, ...(entry.todo ? { todo: entry.todo } : {}) }
    const why = await decide($, card, choice, Number(await $.clock.now()), until)
    if (why !== null) throw new Error(why)
  } catch (err) {
    memory.failed.set(key, messageOf(err))
    await logLine($, 'supervision', `decisions: ${key} not settled: ${messageOf(err)}`)
  } finally {
    memory.settling.delete(key)
    memory.read = null
    $.ui.invalidate('ui.render')
  }
}

// A button pressed: « Plus tard » shows its hours, one that takes two presses asks for the second, any other settles the card.
// `confirms` is what the button pressed read: two presses on the same drawing are one.
async function press($: Held, entry: Waiting, key: string, choice: Choice, confirms: boolean): Promise<void> {
  const now = Number(await $.clock.now())
  if (choice.id === 'later') memory.putting = memory.putting === `later:${key}` ? null : `later:${key}`
  else if (choice.twice && !(confirms && awaitsSecond(key, choice.id, now))) {
    memory.asked = { key, choice: choice.id, at: now }
    $.clock.after(CONFIRM_MS, () => $.ui.invalidate('ui.render'))
  } else return settle($, entry, key, choice)
  $.ui.invalidate('ui.render')
}

function draw($: Held, e: Events['ui.render'], id: Tab, found: ForYou, now: number): unknown {
  const el = keptPresses($.ui.resolve(e))
  const tab = TABS[id]
  const text = (children: unknown, style: object = {}) => el.Text({ ...style, children })
  const cut = (children: string, style: object = {}) => text(oneLine(children) || ' ', { ...style, wrap: 'truncate-end' })
  const columns: number = e.props?.bodyColumns ?? 0
  const width = columns - TRACK_COLUMNS
  // The rows a line takes: the window's first guess of a piece's height.
  const count = (line: string, at: number = width): number => (width > 0 ? wrapWords(line, Math.max(1, at)).length : 0)
  const pieces: Piece[] = []
  // Two entries alike keep an id each.
  const alike = new Map<string, number>()
  const own = (id: string): string => {
    const nth = alike.get(id) ?? 0
    alike.set(id, nth + 1)
    return nth === 0 ? id : `${id}#${nth}`
  }
  const piece = (id: string, rows: number, node: unknown, isOpen = false, stop?: Piece['stop']): void => {
    pieces.push({ id, form: `${rows}${isOpen ? ' open' : ''}`, rows, isOpen, node, ...(stop ? { stop } : {}) })
  }
  const said = (id: string, line: string, style: object = {}) => piece(own(id), count(line), text(line, style))
  const card = (entry: Waiting, color: string, isLast: boolean): string => {
    const key = own(`${entry.kind}|${entry.tab}|${entry.machine}|${entry.since}|${entry.what.slice(0, 80)}`)
    const inner = width - CARD_COLUMNS
    const since = entry.since && Number.isFinite(Date.parse(entry.since)) ? `depuis ${when(entry.since, now)} (${age(entry.since, now)})` : 'depuis ?'
    const blocks = entry.blocks ? `${entry.kind === 'trial' ? 'Pourquoi' : 'bloque'} : ${oneLine(entry.blocks)}` : null
    const detail = entry.detail ? oneLine(entry.detail) : entry.asks ? `À faire : ${oneLine(entry.asks)}` : null
    // A card one of whose lines is cut has a button that unfolds it: every line then wraps, whole.
    const isCut = count(oneLine(entry.what), inner) > 1 || (detail !== null && count(detail, inner) > 1) || (blocks !== null && count(blocks, inner) > 1)
    const isOpen = isCut && memory.turned.has(key) !== (id === FOR_YOU_PANE)
    const turn = () => {
      if (!memory.turned.delete(key)) memory.turned.add(key)
      $.ui.invalidate('ui.render')
    }
    const fold = isCut ? el.Button({ key: `card:${key}`, label: isOpen ? '▾' : '▸', variant: 'primary', onPress: turn }) : null
    const line = (children: string, style: object = {}) => (isOpen ? text(children, style) : cut(children, style))
    const rest = oneLine(entry.what.slice(entry.link?.text.length ?? 0))
    const what = entry.link && typeof el.Link === 'function'
      ? text([el.Link({ href: entry.link.href, children: entry.link.text }), rest ? ` ${rest}` : ''], { bold: true, ...(isOpen ? {} : { wrap: 'truncate-end' }) })
      : line(oneLine(entry.what) || ' ', { bold: true })
    const title = fold === null ? what : el.Box({ flexDirection: 'row', children: [fold, text(' '), el.Box({ flexGrow: 1, flexShrink: 1, children: [what] })] })
    const from = `${since} · onglet ${entry.tab}${entry.machine ? ` · ${entry.machine}` : ''}`
    // The border, then each line on one row, or on all its rows once unfolded; the blank row under the group's last.
    const high = (text: string | null, at: number = inner): number => (text === null ? 0 : isOpen ? count(text, at) : 1)
    const rows = 2 + high(oneLine(entry.what), inner - FOLD_COLUMNS) + high(detail) + high(blocks) + count(from, inner) + (isLast ? 1 : 0)
    const node = el.Box({
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: color,
      paddingX: 1,
      children: [
        title,
        ...(detail !== null ? [line(detail, entry.asks ? { color: 'warning' } : {})] : []),
        ...(blocks !== null ? [line(blocks)] : []),
        text(from, { dimColor: true }),
      ],
    })
    // The button is on the title's first row, under the border.
    piece(key, rows, isLast ? el.Box({ flexDirection: 'column', marginBottom: 1, children: [node] }) : node, isOpen, fold === null ? undefined : { keys: [`card:${key}`], fromEnd: rows - 1, node: fold })
    return key
  }
  // The buttons under a card, as many a row as the width holds, a piece each row so that the ring is followed to it; then why a press failed.
  const settles = (entry: Waiting, card: string): void => {
    const row = (name: string, buttons: { key: string; label: string; strong?: boolean; run: () => void; lost?: () => void }[]): void => {
      const lines: (typeof buttons)[] = [[]]
      let used = 0
      for (const one of buttons) {
        const wide = one.label.length + BUTTON_COLUMNS
        if (used > 0 && width > 0 && used + wide > width) { lines.push([]); used = 0 }
        lines.at(-1)!.push(one)
        used += wide
      }
      lines.forEach((line, n) => {
        const node = el.Box({ flexDirection: 'row', gap: 2, paddingLeft: 2, children: line.map(one => el.Button({ key: one.key, label: one.label, ...(one.strong ? { variant: 'primary' } : {}), onPress: one.run, ...(one.lost ? { onLost: one.lost } : {}) })) })
        pieces.push({ id: `${card}|${name}:${n}`, form: '1', rows: 1, isOpen: false, node, stop: { keys: line.map(one => one.key), fromEnd: 1, node } })
      })
    }
    if (entry.answered) return said(`${card}|answered`, `  Répondu à ${parisHour(Date.parse(entry.answered.at))} : « ${entry.answered.answer} ». « ${entry.tab} » s’en occupe.`, { color: 'success' })
    const choices = entry.machine === null && !entry.shown ? choicesOf(entry.kind) : []
    if (choices.length > 0) {
      row('choices', choices.map(choice => {
        const key = `${choice.id}:${card}`
        const confirms = awaitsSecond(card, choice.id, now)
        return {
          key, strong: confirms || memory.putting === key, label: confirms ? `Confirmer : ${choice.label.toLowerCase()}` : choice.label,
          run: () => press($, entry, card, choice, confirms), lost: () => press($, entry, card, choice, false),
        }
      }))
      if (memory.putting === `later:${card}`) row('hours', laterTimes(now).map(one => ({ key: `${one.id}:${card}`, label: one.label, run: () => settle($, entry, card, { id: 'later', label: 'Plus tard' }, one.at) })))
    }
    const failed = memory.failed.get(card)
    if (failed !== undefined) said(`${card}|failed`, `  Pas enregistré : ${failed}`, { color: 'error' })
  }
  for (const { kind, head, color } of KINDS) {
    const own = found.entries.filter(entry => entry.kind === kind && tab.lists(entry))
    if (own.length === 0) continue
    said(`head:${kind}`, `${head} (${own.length})`, { bold: true, color })
    own.forEach((entry, n) => {
      const buttons = id === FOR_YOU_PANE
      const key = card(entry, color, n === own.length - 1 && !buttons)
      if (!buttons) return
      settles(entry, key)
      piece(`${key}|gap`, 1, text(' '))
    })
  }
  // With a source not read, an empty list says nothing about what waits.
  if (pieces.length === 0 && found.unread.length === 0) said('empty', tab.empty)
  for (const line of found.unread) said('unread', line, { color: 'error' })
  if (found.machines.length > 0 && id !== ASKED_PANE) said('machines', `Fusions et essais des autres machines non montrés ici : ${found.machines.join(', ')}.`, { dimColor: true })
  const scroll = e.props?.scroll
  if (!scroll || !fitsWindow(e)) return el.Box({ flexDirection: 'column', children: pieces.map(one => one.node) })
  return cardsWindow.draw(el, pieces, scroll.bodyRows, width)
}

// What waits in each of the two tabs, as the bar counts it.
function countIn(entries: readonly Waiting[]): void {
  memory.counts = { [ASKED_PANE]: entries.filter(isAsked).length, [FOR_YOU_PANE]: entries.filter(isDecision).length }
}

// What moves when a question, a to-do, a session's wait or another machine's row is written.
async function storeMoved($: Host<'env' | 'fs'>): Promise<string> {
  const [data, store] = [await dataDir($), await storeOf($)]
  const dirs = [`${data}/${ROUND_DIR}`, `${data}/${TODO_CONTRACT.dir}`, `${store}/waits`, `${store}/remote-rows`]
  const stamps = await Promise.all(dirs.map(path => $.fs.stat(path).then(at => String(at.mtimeMs), () => '')))
  return stamps.join(' ')
}

/** The pane closed: its clock ends. */
export function stopCounts(): void {
  memory.counts = null
  memory.read = null
  for (const kept of [memory.turned, memory.settling, memory.failed]) kept.clear()
  memory.asked = null
  memory.putting = null
  memory.generation += 1
  memory.watching = false
}

// One tick: once the store moved, or REDRAW_MS passed, the counts are read and the pane drawn again,
// whichever tab it shows; the clock stops with the pane, however it was closed.
async function tick($: Held): Promise<void> {
  if (!(await ownPane($))) return stopCounts()
  const stamp = await storeMoved($)
  if (stamp === memory.seen && ++memory.sinceDraw * POLL_MS < REDRAW_MS) return
  memory.seen = stamp
  memory.sinceDraw = 0
  memory.read = null
  countIn((await readWaiting($)).entries)
  $.ui.invalidate('ui.render')
}

// The counts' own clock, in every session while the pane is there: one shot, armed again once its tick
// ended, so a slow reading is never run twice at once.
function watch($: Held): void {
  stopCounts()
  memory.watching = true
  memory.seen = ''
  const armed = memory.generation
  const arm = (): void => {
    $.clock.after(POLL_MS, () => {
      if (armed !== memory.generation) return
      void tick($).catch((err: unknown) => logLine($, 'supervision', `for-you: ${messageOf(err)}`)).then(() => {
        if (armed === memory.generation) arm()
      })
    })
  }
  arm()
}

/** The counts of the bar, read once and then by the clock started here. */
export async function waitingCounts($: Held): Promise<Partial<Record<TabId, number>>> {
  if (!memory.watching) watch($)
  if (memory.counts === null) countIn((await readWaiting($)).entries)
  return memory.counts ?? {}
}

/**
 * One of the two tabs as cards. A draw that is only a move of its window (`isMove`) reads nothing, as long as the window is
 * the one drawn from that reading: another tab shown, or the pane opened again, reads.
 */
export async function drawCards($: Held, e: Events['ui.render'], id: Tab, now: number, isMove = false): Promise<unknown> {
  const found = isMove && memory.read && cardsWindow.isOn() ? memory.read : memory.read = await readWaiting($, undefined, now)
  countIn(found.entries)
  return draw($, e, id, found, now)
}
