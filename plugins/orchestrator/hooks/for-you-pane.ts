// hooks/for-you-pane.ts
// The « À vous » tab /supervision opens beside the questions tab: what waits on the operator alone,
// one card an item, with since when and the tab to act in. Read from what the module already keeps:
// the sessions' rows (a permission dialog, a question written in prose, the pull requests waiting on
// his merge), the round's questions asked with `ask`, and the to-dos whose wait is marked `him`.
// The merges and to-dos of other machines do not travel here: a line names those machines. Nothing is
// answered or written from here.
import { DIALOG_BLOCKS, hostsOf, readRemoteRows, readSessions, sessionKey, storeOf } from './supervision.ts'
import { askedAsEntry, askedGroups, readAsked } from './question.ts'
import { waitingOnMerge } from './unattended.ts'
import { namesPr } from './wait.ts'
import { when } from './op-question-pane.ts'
import { isAbsent, textOf } from './op-question.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { REMOTE_STALE_AFTER_MS, remoteKey, withRemote, withRemoteWorkers } from './remote-row.ts'
import { openTodos, todoItems, TODO_CONTRACT } from './todo-format.ts'
import { dataDir, logLine, stateDir, storeIo } from './module-io.ts'
import { prKey, WAITS_HEAD } from '../core/pr-ledger.ts'
import { ROUND_DIR } from '../core/orchestration.ts'
import { messageOf, type Host, type On, type UiOpenResult } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui' | 'clock' | 'prompt'>

export const FOR_YOU_PANE = 'for-you'
const TITLE = 'À vous'
const POLL_MS = 2000
const REDRAW_MS = 20 * 1000

// The kinds, in the order drawn: a dialog stops its session now.
const KINDS = [
  { kind: 'dialog', head: 'Autorisations', color: 'error' },
  { kind: 'question', head: 'Questions à trancher', color: 'warning' },
  { kind: 'merge', head: 'Fusions à valider', color: 'success' },
  { kind: 'trial', head: 'Essais demandés', color: 'autoAccept' },
] as const

export type Waiting = {
  kind: (typeof KINDS)[number]['kind']
  what: string
  /** A pull request's address: `what` then starts with its name, the link's text. */
  link?: { href: string; text: string }
  blocks: string | null
  since: string | null
  tab: string
  machine: string | null
}
export type ForYou = { entries: readonly Waiting[]; machines: readonly string[]; unread: readonly string[] }

// `generation` ends the clock of before: a shot still pending runs nothing.
type Memory = { watching: boolean; generation: number; seen: string; sinceDraw: number }
const memory: Memory = { watching: false, generation: 0, seen: '', sinceDraw: 0 }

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
    for (const row of Object.values(rows)) {
      const at = { tab: row.name ?? 'sans nom', machine: row.machine ?? null }
      if (row.machine) machines.set(row.machine.toLowerCase(), row.machine)
      const dialog = row.waiting === 'operator' && row.blocks?.startsWith(DIALOG_BLOCKS) ? row.blocks.slice(DIALOG_BLOCKS.length) : null
      if (dialog !== null) entries.push({ kind: 'dialog', what: dialog, blocks: null, since: row.waiting_since ?? null, ...at })
      for (const one of row.prose ?? []) entries.push({ kind: 'question', what: one.text, blocks: null, since: one.at, ...at })
      // The wait he declared on, when it is neither a dialog nor the module's own listing of the pull requests.
      const declared = row.waiting === 'operator' && dialog === null && !row.blocks?.startsWith(WAITS_HEAD) ? row.blocks ?? '' : ''
      for (const pr of waitingOnMerge(row.unattended?.prs ?? [])) {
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
      entries.push({ kind: 'question', what: asked.subject, blocks: asked.blocks, since: asked.at, tab: asked.sender.name, machine: asked.origin?.machine ?? null })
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

function draw($: Held, e: Parameters<Held['ui']['resolve']>[0], found: ForYou, now: number): unknown {
  const el = $.ui.resolve(e)
  const text = (children: unknown, style: object = {}) => el.Text({ ...style, children })
  const cut = (children: string, style: object = {}) => text(oneLine(children) || ' ', { ...style, wrap: 'truncate-end' })
  const card = (entry: Waiting, color: string) => {
    const since = entry.since && Number.isFinite(Date.parse(entry.since)) ? `depuis ${when(entry.since, now)} (${age(entry.since, now)})` : 'depuis ?'
    const what = entry.link && typeof el.Link === 'function'
      ? text([el.Link({ href: entry.link.href, children: entry.link.text }), oneLine(entry.what.slice(entry.link.text.length)) ? ` ${oneLine(entry.what.slice(entry.link.text.length))}` : ''], { bold: true, wrap: 'truncate-end' })
      : cut(entry.what, { bold: true })
    return el.Box({
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: color,
      paddingX: 1,
      children: [
        what,
        ...(entry.blocks ? [cut(`bloque : ${entry.blocks}`)] : []),
        text(`${since} · onglet ${entry.tab}${entry.machine ? ` · ${entry.machine}` : ''}`, { dimColor: true }),
      ],
    })
  }
  const groups = KINDS.flatMap(({ kind, head, color }) => {
    const own = found.entries.filter(entry => entry.kind === kind)
    return own.length === 0 ? [] : [el.Box({ flexDirection: 'column', marginBottom: 1, children: [text(`${head} (${own.length})`, { bold: true, color }), ...own.map(entry => card(entry, color))] })]
  })
  return el.Box({
    flexDirection: 'column',
    children: [
      // With a source not read, an empty list says nothing about what waits.
      ...(groups.length === 0 && found.unread.length === 0 ? [text('Rien n’attend que vous.')] : groups),
      ...found.unread.map(line => text(line, { color: 'error' })),
      ...(found.machines.length === 0 ? [] : [text(`Fusions et essais de ${found.machines.join(', ')} : non portés jusqu’ici.`, { dimColor: true })]),
    ],
  })
}

export async function forYouShown($: Host<'ui'>): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === FOR_YOU_PANE)
}

// The count in the tab's title; opening an open id retitles it and moves nothing.
async function entitle($: Host<'ui'>, count: number): Promise<void> {
  const title = count === 0 ? TITLE : `${TITLE} (${count})`
  const shown = (await $.ui.panes()).find(pane => pane.id === FOR_YOU_PANE)
  if (shown && shown.title !== title) await $.ui.open({ id: FOR_YOU_PANE, title })
}

// What moves when a question, a to-do, a session's wait or another machine's row is written.
async function storeMoved($: Host<'env' | 'fs'>): Promise<string> {
  const [data, store] = [await dataDir($), await storeOf($)]
  const dirs = [`${data}/${ROUND_DIR}`, `${data}/${TODO_CONTRACT.dir}`, `${store}/waits`, `${store}/remote-rows`]
  const stamps = await Promise.all(dirs.map(path => $.fs.stat(path).then(at => String(at.mtimeMs), () => '')))
  return stamps.join(' ')
}

function stop(): void {
  memory.generation += 1
  memory.watching = false
}

// One tick: once the store moved, or REDRAW_MS passed, the tab is drawn again and its title brought up
// to date, since a tab behind another is never drawn.
async function tick($: Held): Promise<void> {
  const stamp = await storeMoved($)
  if (stamp === memory.seen && ++memory.sinceDraw * POLL_MS < REDRAW_MS) return
  memory.seen = stamp
  memory.sinceDraw = 0
  $.ui.invalidate('ui.render')
  if (await forYouShown($)) await entitle($, (await readWaiting($)).entries.length)
}

// The tab's own clock, in every session while it is there: one shot, armed again once its tick ended,
// so a slow reading is never run twice at once.
function watch($: Held): void {
  stop()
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

/** The tab put there, one already shown left as it is; `focus` asks for the keys. */
export async function showForYou($: Held, focus: boolean): Promise<UiOpenResult | undefined> {
  if (await forYouShown($)) {
    if (!memory.watching) watch($)
    return undefined
  }
  const placed = await $.ui.open({ id: FOR_YOU_PANE, title: TITLE, ...(focus ? { focus } : {}) })
  watch($)
  return placed
}

export async function hideForYou($: Held): Promise<void> {
  stop()
  if (await forYouShown($)) await $.ui.close({ id: FOR_YOU_PANE })
}

export function register(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    stop()
    try {
      // A reload's start finds the pane the host still shows.
      if (await forYouShown($)) watch($)
    } catch (err) {
      await logLine($, 'supervision', `for-you: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('ui.close', { id: FOR_YOU_PANE }, async (_$, e, next) => {
    stop()
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: FOR_YOU_PANE }, async ($, e, _next) => {
    const now = Number(await $.clock.now())
    const found = await readWaiting($)
    if (!memory.watching) watch($)
    void entitle($, found.entries.length).catch((err: unknown) => logLine($, 'supervision', `for-you: ${messageOf(err)}`))
    return draw($, e, found, now)
  }).catch(async ($, e, next) => {
    await logLine($, 'supervision', `for-you not drawn (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
