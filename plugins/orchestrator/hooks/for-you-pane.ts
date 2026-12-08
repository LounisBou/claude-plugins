// hooks/for-you-pane.ts
// The « Décisions » and « Questions » tabs of /supervision, and what its bar counts in each: what waits on the operator alone,
// one card an item, with since when and the tab to act in; his questions are cards of « Questions »
// (a coordinator's draws them with their controls, supervision.ts), the rest of « Décisions ».
// Read from what the module already keeps:
// the sessions' rows (a permission dialog, a question written in prose, the pull requests waiting on
// his merge), the round's questions asked with `ask`, and the to-dos whose wait is marked `him`.
// The merges and to-dos of other machines do not travel here: a line names those machines. Nothing is
// answered or written from here. A list taller than the pane has the scroll track of « Sessions » (supervision.ts).
import { DIALOG_BLOCKS, hostsOf, readRemoteRows, readSessions, scrollTrack, sessionKey, storeOf, trackBox, TRACK_COLUMNS, wrapWords } from './supervision.ts'
import { askedAsEntry, askedGroups, readAsked } from './question.ts'
import { waitingOnMerge } from './unattended.ts'
import { namesPr } from './wait.ts'
import { parsePrFile } from './pr-file-format.ts'
import { prFilePath } from '../core/pr-file.ts'
import { when } from './op-question-pane.ts'
import { isAbsent, textOf } from './op-question.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { REMOTE_STALE_AFTER_MS, remoteKey, withRemote, withRemoteWorkers } from './remote-row.ts'
import { openTodos, todoItems, TODO_CONTRACT } from './todo-format.ts'
import { dataDir, logLine, stateDir, storeIo } from './module-io.ts'
import { prKey, WAITS_HEAD } from '../core/pr-ledger.ts'
import { ROUND_DIR } from '../core/orchestration.ts'
import { ownPane, type TabId } from './tabs.ts'
import { messageOf, type Host } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui' | 'clock' | 'prompt'>

export const FOR_YOU_PANE = 'for-you'
export const ASKED_PANE = 'questions'
const POLL_MS = 2000
const REDRAW_MS = 20 * 1000
// A card's cells beside its text: its border and its padding.
const CARD_COLUMNS = 4

// The kinds, in the order drawn: a dialog stops its session now.
const KINDS = [
  { kind: 'dialog', head: 'Autorisations', color: 'error' },
  { kind: 'question', head: 'Questions à trancher', color: 'warning' },
  { kind: 'merge', head: 'Fusions à valider', color: 'success' },
  { kind: 'trial', head: 'Essais demandés', color: 'autoAccept' },
] as const

// His questions are in « Questions » alone, nothing counted twice (his answer of 2026-12-07T19:36Z).
const isAsked = (entry: Waiting): boolean => entry.kind === 'question'
const isDecision = (entry: Waiting): boolean => !isAsked(entry)

// The entries each tab lists and counts.
const TABS = {
  [ASKED_PANE]: { lists: isAsked, empty: 'Aucune question pour vous.' },
  [FOR_YOU_PANE]: { lists: isDecision, empty: 'Aucune décision à prendre.' },
} as const
type Tab = keyof typeof TABS

export type Waiting = {
  kind: (typeof KINDS)[number]['kind']
  what: string
  /** A question dialog's question, under its title. */
  detail?: string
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

// `generation` ends the clock of before: a shot still pending runs nothing. `drawn` names the content last drawn;
// `measure` is the host's own count of its rows, told at the person's move.
type Memory = { counts: Partial<Record<TabId, number>> | null; watching: boolean; generation: number; seen: string; sinceDraw: number; drawn: string; measure: { rows: number; drawn: string } | null }
const memory: Memory = { counts: null, watching: false, generation: 0, seen: '', sinceDraw: 0, drawn: '', measure: null }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Everything that waits on him now, the oldest first, with the other machines and the sources not read. */
export async function readWaiting($: Held): Promise<ForYou> {
  const entries: Waiting[] = []
  const unread: string[] = []
  const machines = new Map<string, string>()
  const failed = async (what: string, error: string): Promise<void> => {
    unread.push(`Non lu : ${what} (${error})`)
    await logLine($, 'supervision', `for-you: ${what} not read: ${error}`)
  }
  const root = await dataDir($)
  try {
    const local = await readSessions($)
    const remote = await readRemoteRows($)
    const rows = withRemoteWorkers(withRemote(local, remote, Date.now(), REMOTE_STALE_AFTER_MS), remote)
    const merges = new Map<string, Waiting>()
    // A session publishes its pull requests between its turns only: one the machine's file says ended waits on him no more.
    const prFile = await textOf($, prFilePath(root))
    if (typeof prFile !== 'string') await failed('prs.json', prFile.error)
    const ended = new Set((typeof prFile === 'string' ? parsePrFile(prFile)?.prs ?? [] : []).filter(pr => pr.state !== 'OPEN').map(pr => prKey(pr.repo, pr.pr).toLowerCase()))
    for (const row of Object.values(rows)) {
      const at = { tab: row.name ?? 'sans nom', machine: row.machine ?? null }
      if (row.machine) machines.set(row.machine.toLowerCase(), row.machine)
      const dialog = row.waiting === 'operator' && row.blocks?.startsWith(DIALOG_BLOCKS) ? row.blocks.slice(DIALOG_BLOCKS.length) : null
      // A question dialog names its question, not a call (permission-wait.ts): titled as what it is, never by its tool.
      const question = /^AskUserQuestion(?: (.*))?$/.exec(dialog ?? '')
      const title = question ? { what: 'question posée dans l’onglet', ...(question[1] ? { detail: question[1] } : {}) } : { what: dialog ?? '' }
      if (dialog !== null) entries.push({ kind: 'dialog', ...title, blocks: null, since: row.waiting_since ?? null, ...at })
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
    // The coordinator's pane's rule, read only: its asker has a row, or, moved to a successor, a record the host runs.
    const open = (await readAsked($)).filter(asked => asked.status === 'open')
    const moved = open.filter(asked => asked.origin === undefined && asked.movedFrom !== undefined && !(sessionKey(asked.sender.session) in local))
    const ids = new Set(moved.map(asked => asked.id))
    const hosted = moved.length === 0 ? new Set<string>() : (await hostsOf($, moved.map(askedAsEntry), undefined, ids)).hosted
    const there = open.filter(asked => asked.origin !== undefined
      ? rows[remoteKey(asked.sender.name)]?.machine === asked.origin.machine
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

function draw($: Held, e: Parameters<Held['ui']['resolve']>[0], id: Tab, found: ForYou, now: number): unknown {
  const el = $.ui.resolve(e)
  const tab = TABS[id]
  const text = (children: unknown, style: object = {}) => el.Text({ ...style, children })
  const cut = (children: string, style: object = {}) => text(oneLine(children) || ' ', { ...style, wrap: 'truncate-end' })
  const columns: number = e.props?.bodyColumns ?? 0
  const width = columns - TRACK_COLUMNS
  // The rows the tree takes, counted as drawn, for the track: the host tells them only at the person's own move.
  let counted = 0
  const count = (line: string, at: number = width): void => {
    if (width > 0) counted += wrapWords(line, Math.max(1, at)).length
  }
  const said = (line: string, style: object = {}) => {
    count(line)
    return text(line, style)
  }
  const card = (entry: Waiting, color: string) => {
    const since = entry.since && Number.isFinite(Date.parse(entry.since)) ? `depuis ${when(entry.since, now)} (${age(entry.since, now)})` : 'depuis ?'
    const what = entry.link && typeof el.Link === 'function'
      ? text([el.Link({ href: entry.link.href, children: entry.link.text }), oneLine(entry.what.slice(entry.link.text.length)) ? ` ${oneLine(entry.what.slice(entry.link.text.length))}` : ''], { bold: true, wrap: 'truncate-end' })
      : cut(entry.what, { bold: true })
    const from = `${since} · onglet ${entry.tab}${entry.machine ? ` · ${entry.machine}` : ''}`
    // The border and the title, then the lines cut to one row each.
    counted += 3 + (entry.detail ? 1 : 0) + (entry.blocks ? 1 : 0)
    count(from, width - CARD_COLUMNS)
    return el.Box({
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: color,
      paddingX: 1,
      children: [
        what,
        ...(entry.detail ? [cut(entry.detail)] : []),
        ...(entry.blocks ? [cut(`bloque : ${entry.blocks}`)] : []),
        text(from, { dimColor: true }),
      ],
    })
  }
  const groups = KINDS.flatMap(({ kind, head, color }) => {
    const own = found.entries.filter(entry => entry.kind === kind && tab.lists(entry))
    if (own.length === 0) return []
    // The blank row under the group.
    counted += 1
    return [el.Box({ flexDirection: 'column', marginBottom: 1, children: [said(`${head} (${own.length})`, { bold: true, color }), ...own.map(entry => card(entry, color))] })]
  })
  const children = [
    // With a source not read, an empty list says nothing about what waits.
    ...(groups.length === 0 && found.unread.length === 0 ? [said(tab.empty)] : groups),
    ...found.unread.map(line => said(line, { color: 'error' })),
    ...(found.machines.length === 0 || id === ASKED_PANE ? [] : [said(`Fusions et essais non portés jusqu’ici : ${found.machines.join(', ')}.`, { dimColor: true })]),
  ]
  const scroll: { offset: number; bodyRows: number } | undefined = e.props?.scroll
  memory.drawn = JSON.stringify([id, found, columns, scroll?.bodyRows ?? null])
  const measured = memory.measure?.drawn === memory.drawn ? memory.measure.rows : null
  const track = scroll && width > 0 ? scrollTrack(scroll.offset, scroll.bodyRows, measured ?? counted) : null
  return el.Box({
    flexDirection: 'column',
    ...(track ? { paddingRight: TRACK_COLUMNS } : {}),
    children: [...children, ...(scroll && track ? [trackBox(el, scroll.offset, track)] : [])],
  })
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

/** The host's own count of the content's rows, told at the person's move, kept for the track. */
export function measureCards(rows: number): void {
  memory.measure = { rows, drawn: memory.drawn }
}

/** One of the two tabs as cards. */
export async function drawCards($: Held, e: Parameters<Held['ui']['resolve']>[0], id: Tab, now: number): Promise<unknown> {
  const found = await readWaiting($)
  countIn(found.entries)
  return draw($, e, id, found, now)
}
