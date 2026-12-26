// hooks/for-you-pane.ts
// The « Décisions » and « Questions » tabs of /supervision, and what its bar counts in each: what waits on the operator alone,
// one card an item, with since when and the tab to act in, its lines cut to one row each and unfolded whole by its
// button when one is cut; his questions are cards of « Questions »
// (a coordinator's draws them with their controls, supervision.ts), the rest of « Décisions ».
// Read from what the module already keeps:
// the sessions' rows (a permission dialog, a question asked in one or written in prose, the pull requests waiting on
// his merge), the round's questions asked with `ask`, and the to-dos whose wait is marked `him`.
// The merges and to-dos of other machines do not travel here: a line names those machines. Nothing is
// answered or written from here. Drawn in a window the module keeps itself (window.ts), from its top.
import { askedInDialog, DIALOG_BLOCKS, hostsOf, readOpenSessions, sessionKey, storeOf, TRACK_COLUMNS, wrapWords, type OpenSessions } from './supervision.ts'
import { fitsWindow, keptPresses, ownWindow, type Piece } from './window.ts'
import { askedAsEntry, askedGroups, readAsked, type Asked } from './question.ts'
import { waitingOnMerge } from './unattended.ts'
import { namesPr } from './wait.ts'
import { parsePrFile } from './pr-file-format.ts'
import { prFilePath } from '../core/pr-file.ts'
import { when } from './op-question-pane.ts'
import { isAbsent, textOf } from './op-question.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { replicaDrawn } from './remote-row.ts'
import { openTodos, todoItems, TODO_CONTRACT } from './todo-format.ts'
import { dataDir, logLine, stateDir, storeIo } from './module-io.ts'
import { prKey, WAITS_HEAD } from '../core/pr-ledger.ts'
import { ROUND_DIR } from '../core/orchestration.ts'
import { ownPane, type TabId } from './tabs.ts'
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
}
export type ForYou = { entries: readonly Waiting[]; machines: readonly string[]; unread: readonly string[] }

// `generation` ends the clock of before: a shot still pending runs nothing.
// `read` is the last reading of a tab's cards, kept for the draws of a move until the clock sees the store change.
// `unfolded`: the cards he unfolded to read whole, by their id, until the pane closes.
type Memory = { counts: Partial<Record<TabId, number>> | null; watching: boolean; generation: number; seen: string; sinceDraw: number; read: ForYou | null; unfolded: Set<string> }
const memory: Memory = { counts: null, watching: false, generation: 0, seen: '', sinceDraw: 0, read: null, unfolded: new Set() }
// One for the two tabs: only one is shown, and a tab shown again starts at its top.
export const cardsWindow = ownWindow('cards', 'top')

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * Everything that waits on him now, the oldest first, with the other machines and the sources not read. `known`: what the
 * caller has just read of the store and of the round, never read twice.
 */
export async function readWaiting($: Held, known?: { open: OpenSessions; asked: readonly Asked[] }): Promise<ForYou> {
  const entries: Waiting[] = []
  const unread: string[] = []
  const machines = new Map<string, string>()
  const failed = async (what: string, error: string): Promise<void> => {
    unread.push(`Non lu : ${what} (${error})`)
    await logLine($, 'supervision', `for-you: ${what} not read: ${error}`)
  }
  const root = await dataDir($)
  try {
    const { local, rows } = known?.open ?? await readOpenSessions($)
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
    // The coordinator's pane's rule, read only: its asker has a row, or, moved to a successor, a record the host runs.
    const open = (known?.asked ?? await readAsked($)).filter(asked => asked.status === 'open')
    const moved = open.filter(asked => asked.origin === undefined && asked.movedFrom !== undefined && !(sessionKey(asked.sender.session) in local))
    const ids = new Set(moved.map(asked => asked.id))
    const hosted = moved.length === 0 ? new Set<string>() : (await hostsOf($, moved.map(askedAsEntry), undefined, ids)).hosted
    const there = open.filter(asked => asked.origin !== undefined
      ? replicaDrawn(asked.sender, asked.origin.machine, rows)
      : sessionKey(asked.sender.session) in local || hosted.has(asked.id))
    for (const asked of askedGroups(there).flat()) {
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
      if (item.waits?.him === undefined || item.deferred) continue
      entries.push({ kind: 'trial', what: item.waits.on, blocks: item.waits.why, since: item.waits.him, tab, machine: null })
    }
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
  const card = (entry: Waiting, color: string, isLast: boolean) => {
    const key = own(`${entry.kind}|${entry.tab}|${entry.machine}|${entry.since}|${entry.what.slice(0, 80)}`)
    const inner = width - CARD_COLUMNS
    const since = entry.since && Number.isFinite(Date.parse(entry.since)) ? `depuis ${when(entry.since, now)} (${age(entry.since, now)})` : 'depuis ?'
    const blocks = entry.blocks ? `bloque : ${oneLine(entry.blocks)}` : null
    const detail = entry.detail ? oneLine(entry.detail) : null
    // A card one of whose lines is cut has a button that unfolds it: every line then wraps, whole.
    const isCut = count(oneLine(entry.what), inner) > 1 || (detail !== null && count(detail, inner) > 1) || (blocks !== null && count(blocks, inner) > 1)
    const isOpen = isCut && memory.unfolded.has(key)
    const turn = () => {
      if (!memory.unfolded.delete(key)) memory.unfolded.add(key)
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
        ...(detail !== null ? [line(detail)] : []),
        ...(blocks !== null ? [line(blocks)] : []),
        text(from, { dimColor: true }),
      ],
    })
    // The button is on the title's first row, under the border.
    piece(key, rows, isLast ? el.Box({ flexDirection: 'column', marginBottom: 1, children: [node] }) : node, isOpen, fold === null ? undefined : { keys: [`card:${key}`], fromEnd: rows - 1, node: fold })
  }
  for (const { kind, head, color } of KINDS) {
    const own = found.entries.filter(entry => entry.kind === kind && tab.lists(entry))
    if (own.length === 0) continue
    said(`head:${kind}`, `${head} (${own.length})`, { bold: true, color })
    own.forEach((entry, n) => card(entry, color, n === own.length - 1))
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
  memory.unfolded.clear()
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
  const found = isMove && memory.read && cardsWindow.isOn() ? memory.read : memory.read = await readWaiting($)
  countIn(found.entries)
  return draw($, e, id, found, now)
}
