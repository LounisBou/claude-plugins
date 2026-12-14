// hooks/requests-pane.ts
// The « Demandes » tab of /supervision, the last of the bar: each of his requests and where it stands (requests.ts),
// the open ones first, the last said first, one cut line each, unfolded by its button into his whole words and the facts
// of its state. Every hour shown is Paris time. An open one is closed from there by his press alone (act): « Ça marche » or
// « Abandonner », each request's list written by todo.ts, the proof on its rows by the dispatch record. Nothing is read while
// the tab is not drawn: its clock starts with its first draw and stops with its close. Drawn in a window the module keeps
// itself (window.ts), from its top.
import { CHILD_CWD, dataDir, logLine } from './module-io.ts'
import { prFilePath } from '../core/pr-file.ts'
import { readRequests, shortRef, type Request, type Requests, type RequestRow, type State } from './requests.ts'
import { machineOf, TRACK_COLUMNS, wrapWords } from './supervision.ts'
import { fitsWindow, keptPresses, ownWindow, type Piece } from './window.ts'
import { closeByHim } from './todo.ts'
import { DROPPED, TODO_CONTRACT } from './todo-format.ts'
import { messageOf, type Events, type Host, type Timer } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'ui' | 'clock' | 'session' | 'prompt'>

const POLL_MS = 2000
const REDRAW_MS = 60 * 1000
// How long a first press waits for the second.
export const CONFIRM_MS = 10 * 1000
const PROOF_BOUND_MS = 20 * 1000

const COLOUR: Readonly<Record<State, object>> = {
  'reçue': { color: 'warning' }, 'en cours': { color: 'suggestion' }, 'à confirmer': { color: 'warning', bold: true }, 'preuve attendue': { color: 'autoAccept' },
  'à clore': { color: 'success' }, illisible: { color: 'error' }, 'prouvée': { color: 'success' }, 'terminée': { dimColor: true }, 'abandonnée': { dimColor: true },
}
const STATE_WIDTH = 'preuve attendue'.length
const PR_WORDS: Readonly<Record<string, string>> = { MERGED: 'fusionnée', OPEN: 'ouverte', CLOSED: 'fermée sans fusion' }

// A card's cells beside its text: its indent, its border and its padding.
const CARD_COLUMNS = 6

// The two ways he closes a request, by the button's label.
const ACTIONS = { works: 'Ça marche', drop: 'Abandonner' } as const
type Action = keyof typeof ACTIONS
// Nothing delivered, or nobody knows: « Ça marche » is asked twice too.
const UNDELIVERED: readonly State[] = ['reçue', 'en cours', 'illisible']

// `asked` is the first press waiting for its second, `closing` the requests being closed, `failed` why one was not,
// `read` the last reading, kept for the draws of a move until the clock or a close sees the requests change.
type Memory = { ticker: Timer | null; seen: string; sinceDraw: number; unfolded: Set<string>; asked: { key: string; action: Action; at: number } | null; closing: Set<string>; failed: Map<string, string>; read: Requests | null }
const memory: Memory = { ticker: null, seen: '', sinceDraw: 0, unfolded: new Set(), asked: null, closing: new Set(), failed: new Map(), read: null }
export const requestsWindow = ownWindow('requests', 'top')

const PARIS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

// The Paris day (`dd/mm`, `date` with its year) and hour of an instant; null for what is none.
function paris(instant: number): { date: string; day: string; time: string } | null {
  if (!Number.isFinite(instant)) return null
  const part = Object.fromEntries(PARIS.formatToParts(new Date(instant)).map(one => [one.type, one.value]))
  return { date: `${part['year']}-${part['month']}-${part['day']}`, day: `${part['day']}/${part['month']}`, time: `${part['hour']}:${part['minute']}` }
}

// A proof's date may carry no hour (`2026-07-02`): its day alone is said.
function provedAt(at: string): string {
  const read = at.includes('T') ? paris(Date.parse(at)) : null
  return read ? `${read.day} ${read.time}` : `${at.slice(8, 10)}/${at.slice(5, 7)}`
}

const rowLine = (row: RequestRow): string => [
  `ligne ${row.id} (${row.isClosed ? 'close' : 'ouverte'})`,
  ...row.prs.map(pr => `${shortRef(pr.ref)} ${pr.state === null ? 'état non lu' : PR_WORDS[pr.state] ?? pr.state}`),
].join(' · ')

// His proof on one row for this machine: null once written, else why not. Run as from his own shell, outside any session:
// the tab is drawn in sessions that do not own the record, and the press is his, not theirs.
async function prove($: Held, row: RequestRow, machine: string, now: number): Promise<string | null> {
  const script = `${$.plugin.root}/skills/orchestrator/scripts/dispatch-record.sh`
  const line = `proof ${machine} ${new Date(now).toISOString().slice(0, 19)}Z: son regard, depuis le volet`
  try {
    const ran = await $.process.run(['env', '-u', 'CLAUDE_CODE_SESSION_ID', 'bash', script, 'proof', row.record, String(row.id), line], { timeoutMs: PROOF_BOUND_MS, cwd: CHILD_CWD })
    return ran.exitCode === 0 ? null : String(ran.stderr ?? '').trim().split('\n').at(-1) || `dispatch-record.sh exited ${ran.exitCode}`
  } catch (err) {
    return messageOf(err)
  }
}

// One request closed by his press. A proof that could not be written is said in the outcome, and never holds the close.
// Every open copy is closed, or the one left would be drawn open again; only work in progress he drops wakes its holder.
async function act($: Held, request: Request, action: Action, now: number): Promise<void> {
  const unproved: string[] = []
  if (action === 'works') {
    const machine = await machineOf($)
    for (const row of request.rows.filter(one => one.isDelivered)) {
      const why = await prove($, row, machine, now)
      if (why !== null) unproved.push(`ligne ${row.id} (${why})`)
    }
  }
  const at = paris(now)
  const seen = `${action === 'works' ? 'son regard' : `${DROPPED}son choix`}, depuis le volet, ${at?.day} ${at?.time}`
  const verdict = `${seen}${unproved.length === 0 ? '' : ` ; preuve non écrite : ${unproved.join(', ')}`}`
  const failed: string[] = []
  for (const copy of request.copies) {
    const wakes = action === 'drop' && request.state === 'en cours' && `${copy.holder}#${copy.id}` === request.key
    const why = await closeByHim($, copy.holder, copy.id, verdict, new Date(now), wakes)
    if (why !== null) failed.push(why)
  }
  if (failed.length > 0) throw new Error(failed.join(' ; '))
}

// A button pressed: closed at once, or at the second press while the first still stands. `confirms` is what the button
// pressed read: two presses on the same drawing are one.
async function press($: Held, request: Request, action: Action, confirms: boolean): Promise<void> {
  const { key } = request
  if (memory.closing.has(key)) return
  const now = Number(await $.clock.now())
  const needsTwo = action === 'drop' || UNDELIVERED.includes(request.state)
  if (needsTwo && !(confirms && isAsked(key, action, now))) {
    memory.asked = { key, action, at: now }
    $.clock.after(CONFIRM_MS, () => $.ui.invalidate('ui.render'))
    $.ui.invalidate('ui.render')
    return
  }
  memory.asked = null
  memory.failed.delete(key)
  memory.closing.add(key)
  try {
    await act($, request, action, now)
  } catch (err) {
    memory.failed.set(key, messageOf(err))
    await logLine($, 'supervision', `requests: ${key} not closed: ${messageOf(err)}`)
  } finally {
    memory.closing.delete(key)
    memory.read = null
    $.ui.invalidate('ui.render')
  }
}

const isAsked = (key: string, action: Action, now: number): boolean =>
  memory.asked?.key === key && memory.asked.action === action && now - memory.asked.at < CONFIRM_MS

function draw($: Held, e: Parameters<Held['ui']['resolve']>[0], found: Requests, now: number): unknown {
  const el = keptPresses($.ui.resolve(e))
  const text = (children: unknown, style: object = {}) => el.Text({ ...style, children })
  const today = paris(now)?.date
  const columns: number = e.props?.bodyColumns ?? 0
  const width = columns - TRACK_COLUMNS
  // The rows a line takes: the window's first guess of a piece's height.
  const count = (text: string, at: number = width): number =>
    width > 0 ? text.split('\n').reduce((sum, line) => sum + wrapWords(line, Math.max(1, at)).length, 0) : 0
  const pieces: Piece[] = []
  const piece = (id: string, rows: number, node: unknown, stop?: Piece['stop']): void => {
    pieces.push({ id, form: String(rows), rows, isOpen: false, node, ...(stop ? { stop } : {}) })
  }
  const said = (id: string, line: string, style: object = {}) => piece(id, count(line), text(line, style))
  const card = (id: string, request: Request) => {
    const when = paris(Date.parse(request.saidAt))
    const facts = [
      `dite le ${when ? `${when.day} à ${when.time}` : '?'} · ${request.holder}`,
      ...request.rows.map(rowLine),
      ...request.rows.flatMap(row => row.proofs.map(proof => `ligne ${row.id} : preuve ${proof.machine} ${provedAt(proof.at)}`)),
      ...(request.isClosed && request.outcome !== '' ? [`${request.state === 'abandonnée' ? 'Raison' : 'Résultat'} : ${request.outcome}`] : []),
      ...(request.cause === null ? [] : [`Illisible : ${request.cause}`]),
    ]
    const { waits } = request
    const waited = waits === null ? [] : [`Attend : ${waits.isHim ? 'vous — ' : ''}${waits.on}`]
    const failed = memory.failed.get(request.key)
    const refused = failed === undefined ? [] : [`Pas fermée : ${failed}`]
    const button = (action: Action) => {
      const confirms = isAsked(request.key, action, now)
      const label = confirms ? `Confirmer : ${ACTIONS[action].toLowerCase()}` : ACTIONS[action]
      // A press lost may be a second click on the drawing before, which asked for no confirmation: it never gives one.
      return el.Button({ key: `${action}:${request.key}`, label, ...(confirms ? { variant: 'primary' } : {}), onPress: () => press($, request, action, confirms), onLost: () => press($, request, action, false) })
    }
    let rows = request.isClosed ? 2 : 3
    for (const line of [...waited, request.words, ...facts, ...refused]) rows += count(line, width - CARD_COLUMNS)
    const buttons = request.isClosed ? null : el.Box({ flexDirection: 'row', gap: 2, children: [button('works'), button('drop')] })
    const node = el.Box({
      paddingLeft: 2,
      flexDirection: 'column',
      children: [el.Box({
        flexDirection: 'column',
        borderStyle: 'round',
        ...(request.isClosed ? { borderDimColor: true } : { borderColor: 'warning' }),
        paddingX: 1,
        children: [
          ...waited.map(line => text(line, waits?.isHim ? { color: 'warning' } : {})),
          text(request.words, { bold: true }),
          ...facts.map(fact => text(fact, { dimColor: true })),
          ...refused.map(line => text(line, { color: 'error' })),
          ...(buttons === null ? [] : [buttons]),
        ],
      })],
    })
    // The buttons are the card's last row but one, above its border.
    piece(id, rows, node, buttons === null ? undefined : { keys: [`works:${request.key}`, `drop:${request.key}`], fromEnd: 2, node: buttons })
  }
  // `section` is part of the id: a request closed under his eyes leaves the window where it is, never takes it along.
  const entry = (section: string) => (request: Request) => {
    const isOpen = memory.unfolded.has(request.key)
    const at = paris(Date.parse(request.saidAt))
    const when = at === null ? '?' : at.date === today ? at.time : at.day
    const turn = () => {
      if (!memory.unfolded.delete(request.key)) memory.unfolded.add(request.key)
      else if (memory.asked?.key === request.key) memory.asked = null
      $.ui.invalidate('ui.render')
    }
    const fold = el.Button({ key: `request:${request.key}`, label: isOpen ? '▾' : '▸', variant: 'primary', onPress: turn })
    const line = el.Box({
      flexDirection: 'row',
      children: [
        fold,
        text([
          text(` ${request.state.padEnd(STATE_WIDTH)}`, COLOUR[request.state]),
          text(` ${when.padEnd(5)}  ${request.label.replace(/\s+/g, ' ')}`),
          ...(request.state === 'illisible' ? [text(` — ${request.cause}`, { color: 'error' })] : []),
        ], { wrap: 'truncate-end' }),
      ],
    })
    piece(`${section}:${request.key}`, 1, line, { keys: [`request:${request.key}`], fromEnd: 1, node: fold })
    if (isOpen) card(`${section}-card:${request.key}`, request)
  }
  const { open, closed, unread, machines } = found
  const head = { bold: true }
  // With a source not read, an empty list says nothing about what he asked.
  if (open.length === 0 && unread.length === 0) said('head', 'Aucune demande ouverte.')
  else said('head', `Ouvertes (${open.length})`, head)
  open.forEach(entry('open'))
  if (closed.length > 0) {
    const line = `Closes depuis moins de 48 h (${closed.length})`
    piece('closed-head', 1 + count(line), el.Box({ marginTop: 1, children: [text(line, head)] }))
    closed.forEach(entry('closed'))
  }
  unread.forEach((line, n) => said(`unread:${n}`, line, { color: 'error' }))
  if (machines.length > 0) said('machines', `Demandes des autres machines non montrées : ${machines.join(', ')}.`, { dimColor: true })
  const scroll = e.props?.scroll
  if (!scroll || !fitsWindow(e)) return el.Box({ flexDirection: 'column', children: pieces.map(one => one.node) })
  return requestsWindow.draw(el, pieces, scroll.bodyRows, width)
}

// What moves when a to-do or the pull request file is written; a dispatch record's write waits for REDRAW_MS.
async function storeMoved($: Host<'env' | 'fs'>): Promise<string> {
  const root = await dataDir($)
  const stamps = await Promise.all([`${root}/${TODO_CONTRACT.dir}`, prFilePath(root)].map(path => $.fs.stat(path).then(at => String(at.mtimeMs), () => '')))
  return stamps.join(' ')
}

/** The tab no longer drawn: its clock ends, the next draw starts it again, a first press forgotten; once the pane is closed, every request folded too. */
export function stopRequests(isClosed: boolean): void {
  memory.asked = null
  memory.read = null
  if (isClosed) for (const kept of [memory.unfolded, memory.failed]) kept.clear()
  requestsWindow.reset()
  memory.ticker?.cancel()
  memory.ticker = null
}

function watch($: Held): void {
  memory.ticker?.cancel()
  memory.ticker = $.clock.every(POLL_MS, () => {
    void storeMoved($).then(stamp => {
      if (stamp === memory.seen && ++memory.sinceDraw * POLL_MS < REDRAW_MS) return
      memory.seen = stamp
      memory.sinceDraw = 0
      memory.read = null
      $.ui.invalidate('ui.render')
    }).catch((err: unknown) => logLine($, 'supervision', `requests: ${messageOf(err)}`))
  })
}

/**
 * The tab drawn. A draw that is only a move of its window (`isMove`: the wheel, the keys, the ring, a height measured) reads
 * nothing: reading every list, record and archive at each tick of the wheel left the window seconds behind (2026-12-11).
 */
export async function drawRequests($: Held, e: Events['ui.render'], isMove = false): Promise<unknown> {
  const now = Number(await $.clock.now())
  const found = isMove && memory.read ? memory.read : memory.read = await readRequests($, now)
  if (!memory.ticker) watch($)
  return draw($, e, found, now)
}
