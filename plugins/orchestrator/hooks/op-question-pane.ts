// hooks/op-question-pane.ts
// The operator's pane on his own questions (op-question-format.ts), the « Réponses » tab /supervision
// opens and closes (supervision.ts): beside the supervision pane, alone in a session that has none. The thread
// of both months, oldest first, drawn open at its end so that he scrolls back up; at its foot the ones still unanswered, with the session that owes
// each, and one line for each other machine whose questions are missing or old. This machine's are
// read from the store; the others' from the copies the coordinator's pull keeps (remote-pull.ts).
// A file that is there and cannot be read has its line too: it is never drawn as an empty one.
// Each question is a card: when and who, dim, his question in colour, the answer as its Markdown reads, the button in the accent colour.
// An answer too long for its place is unfolded whole, and folded back, by the button under it.
// Nothing is answered or written from here. Redrawn when the store moves, as the supervision pane
// watches its round. A thread taller than the pane has the scroll track of « Sessions » (supervision.ts).
import { dataDir, logLine, stateDir } from './module-io.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { localMinute } from './relay.ts'
import { isAbsent, textOf } from './op-question.ts'
import { monthFile, opQuestionsOf, parseRemoteCopy, previousMonth, remoteCopyFile, OPQ_DIR, OPQ_REMOTE_DIR, type OpQuestion } from './op-question-format.ts'
import { scrollTrack, trackBox, TRACK_COLUMNS, wrapWords } from './supervision.ts'
import { tabTitle } from './tabs.ts'
import { messageOf, type Host, type On, type Timer, type UiOpenResult } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'ui' | 'clock'>

export const QUESTIONS_PANE = 'op-questions'
const POLL_MS = 2000
const REDRAW_MS = 60 * 1000
// A machine is read every half minute while a coordinator runs here: past this, nobody reads it.
export const REMOTE_OLD_MS = 3 * 60 * 1000
const SHOWN = 100
// What a folded answer shows (his choice of 2026-12-03, to-do 220); the button under it shows the rest (2026-12-07, to-do 233).
const ANSWER_LINES = 3
const ANSWER_CHARS = 240
const FOOT_WORDS = 80
const SCROLL_AFTER_DRAW_MS = 150
// A card's cells beside its text: its border and its padding.
const CARD_COLUMNS = 4

// `drawn` names the content last drawn; `measure` is the host's own count of its rows, told at the person's move.
type Memory = { ticker: Timer | null; seen: string; sinceDraw: number; thread: string; unfolded: Set<string>; drawn: string; measure: { rows: number; drawn: string } | null }
const memory: Memory = { ticker: null, seen: '', sinceDraw: 0, thread: '', unfolded: new Set(), drawn: '', measure: null }

export type Thread = { entries: readonly OpQuestion[]; machines: readonly string[]; unread: readonly string[] }

// The day is said only for another day than today, in the machine's local time.
export function when(iso: string, now: number): string {
  const [at, today] = [new Date(iso), new Date(now)]
  const day = at.toDateString() === today.toDateString() ? '' : `${String(at.getDate()).padStart(2, '0')}/${String(at.getMonth() + 1).padStart(2, '0')} `
  return `${day}${localMinute(iso)}`
}

/** His questions, withdrawn ones left out, oldest first, with a line per machine not read as it is now and per file not read. */
export async function readThread($: Host<'plugin' | 'env' | 'fs' | 'process'>, now: number): Promise<Thread> {
  const root = await dataDir($)
  const unread: string[] = []
  const failed = async (path: string, error: string): Promise<void> => {
    unread.push(`Not read: ${path.slice(path.lastIndexOf('/') + 1)} (${error})`)
    await logLine($, 'op-question', `pane: ${path} not read: ${error}`)
  }
  // Null once its failure is said; an absent file is an empty one.
  const read = async (path: string): Promise<string | null> => {
    const text = await textOf($, path)
    if (typeof text === 'string') return text
    await failed(path, text.error)
    return null
  }
  const entriesOf = async (dir: string) => $.fs.list(dir).catch(async (err: unknown) => {
    if (!isAbsent(err)) await failed(dir, messageOf(err))
    return []
  })
  const iso = new Date(now).toISOString()
  const found = new Map<string, OpQuestion>()
  const keep = (text: string) => { for (const entry of opQuestionsOf(text)) found.set(entry.id, entry) }
  for (const at of [previousMonth(iso), iso]) keep(await read(monthFile(root, at)) ?? '')
  const machines: string[] = []
  const named = parseMachines(await read(`${await stateDir($)}/${MACHINES_FILE}`) || '{"version":1,"machines":{}}')
  if (typeof named === 'string') machines.push(`Other machines not shown: ${named}`)
  // The copies too: another account's session reads the same data root and may have no machine file.
  const kept = (await entriesOf(`${root}/${OPQ_DIR}/${OPQ_REMOTE_DIR}`)).map(file => file.name)
  const listed = new Set([...(typeof named === 'string' ? [] : named.keys()), ...kept.filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length))])
  for (const machine of listed) {
    const text = await read(remoteCopyFile(root, machine))
    if (text === null) continue
    const copy = parseRemoteCopy(text)
    if (copy === undefined) {
      machines.push(`${machine}: never read — a coordinator running here reads it`)
      continue
    }
    keep(copy.lines.join('\n'))
    if (copy.cause !== null) machines.push(`${machine}: unreachable at ${when(copy.at, now)} (${copy.cause})`)
    else if (now - Date.parse(copy.at) > REMOTE_OLD_MS) machines.push(`${machine}: not read since ${when(copy.at, now)} — no coordinator running here`)
  }
  const entries = [...found.values()].filter(entry => entry.status !== 'withdrawn').sort((a, b) => a.at.localeCompare(b.at))
  return { entries, machines, unread }
}

/** The answer's first non-empty lines, ANSWER_CHARS at most, then what is left. */
export function shortAnswer(answer: string): string[] {
  const lines = answer.split('\n').filter(line => line.trim() !== '')
  const shown: string[] = []
  let room = ANSWER_CHARS
  for (const line of lines.slice(0, ANSWER_LINES)) {
    if (room <= 0) break
    shown.push(line.slice(0, room))
    room -= line.length
  }
  const left = lines.length - shown.length
  if (left > 0) return [...shown, `… (+${left} ligne${left > 1 ? 's' : ''})`]
  return room < 0 ? [...shown, '…'] : shown
}

const cellsOf = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim())
/** The answer with each Markdown table as a list, a row an item naming its columns: the host draws a table at a width of its own, broken in a card. Code blocks are left as they are. */
export function listedTables(answer: string): string {
  return answer.split(/(^```[\s\S]*?^```)/m).map((part, i) => (i % 2 === 1 ? part : part.replace(/^ *\|.*\| *\n *\|[-:| ]+\| *(?:\n *\|.*\| *)*/gm, table => {
    const [head = '', , ...rows] = table.split('\n')
    const names = cellsOf(head)
    return rows.map(row => `- ${cellsOf(row).map((cell, at) => (names[at] ? `**${names[at]}** : ${cell}` : cell)).join(' · ')}`).join('\n')
  }))).join('')
}

// A folded answer is cut anywhere, a pair of marks included: it is shown without its marks.
const unmarked = (line: string): string => line.replace(/\*\*|`|^#+ /g, '')

const asker = (entry: OpQuestion): string => `${entry.name ?? `session ${entry.session.slice(0, 8)}`} · ${entry.machine}`
const asked = (entry: OpQuestion): string => entry.excerpt ?? entry.words

function draw($: Held, e: Parameters<Held['ui']['resolve']>[0], thread: Thread, now: number): unknown {
  const el = $.ui.resolve(e)
  const text = (children: string, style: object = {}) => el.Text({ ...style, children: children === '' ? ' ' : children })
  const columns: number = e.props?.bodyColumns ?? 0
  const width = columns - TRACK_COLUMNS
  // The rows the tree takes, counted as drawn, for the track: the host tells them only at the person's own move.
  let counted = 0
  const count = (line: string, at: number = width): void => {
    if (width > 0) counted += line.split('\n').reduce((sum, one) => sum + wrapWords(one, Math.max(1, at)).length, 0)
  }
  const said = (line: string, style: object = {}) => {
    count(line)
    return text(line, style)
  }
  const block = (entry: OpQuestion) => {
    const open = entry.status === 'open'
    const state = ` · unanswered${entry.nudged_at === undefined ? '' : `, nudged ${when(entry.nudged_at, now)}`}`
    const answer = listedTables(entry.answer?.text.trim() ?? '')
    const unfenced = answer.replace(/^```.*$/gm, '')
    const short = shortAnswer(unfenced)
    const isCut = short.join('\n') !== unfenced.split('\n').filter(line => line.trim() !== '').join('\n')
    const isUnfolded = isCut && memory.unfolded.has(entry.id)
    const isWhole = isUnfolded || !isCut
    const lines = isWhole ? answer.split('\n') : short.slice(0, -1).map(unmarked)
    const shown = isWhole && typeof el.Markdown === 'function' ? [el.Markdown({ text: answer })] : lines.map(line => text(line))
    const name = entry.name ?? `session ${entry.session.slice(0, 8)}`
    const fold = isUnfolded ? '▾ Replier' : `▸ Déplier ${short.at(-1)}`
    counted += 2
    for (const line of [`${when(entry.at, now)} · ${name} · ${entry.machine}${open ? state : ''}`, `❯ ${asked(entry)}`, ...(isCut ? [fold] : [])]) count(line, width - CARD_COLUMNS)
    if (answer !== '') for (const line of lines) count(line, width - CARD_COLUMNS - 2)
    const turn = () => {
      if (!memory.unfolded.delete(entry.id)) memory.unfolded.add(entry.id)
      $.ui.invalidate('ui.render')
    }
    return el.Box({
      flexDirection: 'column',
      borderStyle: 'round',
      ...(open ? { borderColor: 'warning' } : { borderDimColor: true }),
      paddingX: 1,
      children: [
        el.Text({ children: [text(`${when(entry.at, now)} · `, { dimColor: true }), text(name, { color: 'success' }), text(` · ${entry.machine}`, { dimColor: true }), ...(open ? [text(state, { color: 'warning' })] : [])] }),
        text(`❯ ${asked(entry)}`, { bold: true, color: 'autoAccept' }),
        ...(answer === '' ? [] : [el.Box({ flexDirection: 'column', paddingLeft: 2, children: shown })]),
        ...(isCut ? [el.Button({ key: `fold-${entry.id}`, label: fold, variant: 'primary', onPress: turn })] : []),
      ],
    })
  }
  const open = thread.entries.filter(entry => entry.status === 'open')
  // With a file not read, an empty thread or foot says nothing about what he asked.
  const whole = thread.unread.length === 0
  const children = [
    ...(thread.entries.length === 0 && whole ? [said('No question of yours in the store.')] : thread.entries.slice(-SHOWN).map(block)),
    ...(open.length === 0 && !whole ? [] : [said(open.length === 0 ? 'Nothing unanswered.' : `Unanswered (${open.length})`, open.length === 0 ? { dimColor: true } : { bold: true, color: 'warning' })]),
    ...open.map(entry => said(`• ${when(entry.at, now)} · ${asker(entry)}: ${asked(entry).replace(/\s+/g, ' ').replace(new RegExp(`^(.{${FOOT_WORDS}}).+$`), '$1…')}`, { color: 'warning' })),
    ...[...thread.unread, ...thread.machines].map(line => said(line, { color: 'error' })),
  ]
  const scroll: { offset: number; bodyRows: number } | undefined = e.props?.scroll
  memory.drawn = JSON.stringify([thread, [...memory.unfolded], columns, scroll?.bodyRows ?? null])
  const measured = memory.measure?.drawn === memory.drawn ? memory.measure.rows : null
  const track = scroll && width > 0 ? scrollTrack(scroll.offset, scroll.bodyRows, measured ?? counted) : null
  return el.Box({
    flexDirection: 'column',
    ...(track ? { paddingRight: TRACK_COLUMNS } : {}),
    children: [...children, ...(scroll && track ? [trackBox(el, scroll.offset, track)] : [])],
  })
}

// What moves when a question is written here or a machine's copy is.
async function storeMoved($: Host<'env' | 'fs'>): Promise<string> {
  const dir = `${await dataDir($)}/${OPQ_DIR}`
  const stamps = await Promise.all([dir, `${dir}/${OPQ_REMOTE_DIR}`].map(path => $.fs.stat(path).then(at => String(at.mtimeMs), () => '')))
  return stamps.join(' ')
}

function stop(): void {
  memory.ticker?.cancel()
  memory.ticker = null
}

function watch($: Held): void {
  stop()
  memory.ticker = $.clock.every(POLL_MS, () => {
    void storeMoved($).then(stamp => {
      if (stamp === memory.seen && ++memory.sinceDraw * POLL_MS < REDRAW_MS) return
      memory.seen = stamp
      memory.sinceDraw = 0
      $.ui.invalidate('ui.render')
    }).catch((err: unknown) => logLine($, 'op-question', `pane: ${messageOf(err)}`))
  })
}

export async function questionsShown($: Host<'ui'>): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === QUESTIONS_PANE)
}

/** The « Réponses » tab put there, one already shown left as it is; `focus` asks for the keys. */
export async function showQuestions($: Held, focus: boolean): Promise<UiOpenResult | undefined> {
  if (await questionsShown($)) return undefined
  memory.thread = ''
  memory.unfolded.clear()
  return $.ui.open({ id: QUESTIONS_PANE, title: tabTitle('Réponses'), ...(focus ? { focus } : {}) })
}

export async function hideQuestions($: Held): Promise<void> {
  stop()
  if (await questionsShown($)) await $.ui.close({ id: QUESTIONS_PANE })
}

export function register(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    stop()
    try {
      // A reload's start finds the pane the host still shows.
      if (await questionsShown($)) watch($)
    } catch (err) {
      await logLine($, 'op-question', `pane: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  // The window moving at the person's wheel or keys: the host's count of the rows is kept for the track.
  on('ui.scroll', { component: 'Pane', requestId: QUESTIONS_PANE }, async (_$, e, next) => {
    memory.measure = { rows: e.contentRows, drawn: memory.drawn }
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('ui.close', { id: QUESTIONS_PANE }, async (_$, e, next) => {
    stop()
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: QUESTIONS_PANE }, async ($, e, _next) => {
    const now = Number(await $.clock.now())
    const thread = await readThread($, now)
    // The clock starts with the first draw: a tab never shown ticks for nothing.
    if (!memory.ticker) watch($)
    // Brought to its end at the open and when a question or an answer comes, never at a redraw alone.
    const news = thread.entries.map(entry => `${entry.id}:${entry.status}`).join(' ')
    if (news !== memory.thread) {
      memory.thread = news
      $.clock.after(SCROLL_AFTER_DRAW_MS, () => {
        // Drawn again once there: the host draws nothing after a plugin's own move, and the track sits at the offset it read.
        void Promise.resolve($.ui.scroll({ to: 'end', in: QUESTIONS_PANE })).then(() => $.ui.invalidate('ui.render')).catch(() => undefined)
      })
    }
    return draw($, e, thread, now)
  }).catch(async ($, e, next) => {
    await logLine($, 'op-question', `pane not drawn (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
