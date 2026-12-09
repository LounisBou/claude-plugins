// hooks/tabs.ts
// The one pane /supervision opens and the tab bar the module draws over its content: the tabs in their
// one order, which one is shown, and the bar. The tab shown is in the pane's title, which the host draws
// nowhere while the pane is alone and keeps through a reload. The bar is drawn over the first rows of the
// host's window, wherever it scrolled to, the content under it starting BAR_ROWS lower; over a window the
// module keeps (window.ts), it is the tree's first rows.
//
// The releases before opened a pane a tab, under the ids of TAB_ORDER: one of them is kept as the pane
// (keepOnePane), none opened, since the host may not draw a pane opened unasked. Transitional: once no
// session started before the one pane still runs, PANE_IDS is PANE_ID alone.
import { type Events, type Host, type UiElements, type UiPane } from './host.ts'
import { keptPresses } from './window.ts'

export const PANE_ID = 'supervision'
export const TAB_ORDER = [PANE_ID, 'questions', 'op-questions', 'for-you', 'requests'] as const
export type TabId = (typeof TAB_ORDER)[number]
export const PANE_IDS: readonly string[] = TAB_ORDER

const NAMES: Readonly<Record<TabId, string>> = { supervision: 'Sessions', questions: 'Questions', 'op-questions': 'Réponses', 'for-you': 'Décisions', requests: 'Demandes' }
const SHORT: Readonly<Partial<Record<TabId, string>>> = { questions: 'Quest.', 'op-questions': 'Rép.', 'for-you': 'Déc.', requests: 'Dem.' }
const TITLE = 'Supervision · '

export const paneTitle = (tab: TabId): string => `${TITLE}${NAMES[tab]}`

/** The tab a pane shows: the one its title names, or, opened by a release before, the one it was. */
export function shownTab(id: string | undefined, title: unknown): TabId {
  return TAB_ORDER.find(tab => title === paneTitle(tab)) ?? TAB_ORDER.find(tab => tab === id) ?? PANE_ID
}

/** The module's pane, the one drawn first where a release before left several; undefined with none. */
export async function ownPane($: Host<'ui'>): Promise<UiPane | undefined> {
  const own = (await $.ui.panes()).filter(pane => PANE_IDS.includes(pane.id))
  const drawn = own.filter(pane => pane.isPlaced !== false)
  return drawn.find(pane => pane.id === PANE_ID) ?? drawn[0] ?? own[0]
}

/** The pane there, alone and under its title; the tabs of a release before become it, on the one he was reading. */
export async function keepOnePane($: Host<'ui'>): Promise<UiPane | undefined> {
  const kept = await ownPane($)
  if (!kept) return undefined
  const own = (await $.ui.panes()).filter(pane => PANE_IDS.includes(pane.id))
  const read = own.find(pane => pane.isShown) ?? kept
  const title = paneTitle(shownTab(read.id, read.title))
  if (kept.title !== title) await $.ui.open({ id: kept.id, title })
  for (const pane of own) if (pane.id !== kept.id) await $.ui.close({ id: pane.id })
  return kept
}

// The bar's rows: the frames' top, the names, and the line the shown tab's frame opens through.
export const BAR_ROWS = 3
const ACCENT = { color: 'suggestion' }

/** The event a tab's content is drawn with: its window is what the bar leaves of the pane's. */
export function underBar(e: Events['ui.render']): Events['ui.render'] {
  const scroll = e.props?.scroll
  return scroll ? { ...e, props: { ...e.props, scroll: { ...scroll, bodyRows: Math.max(1, scroll.bodyRows - BAR_ROWS) } } } : e
}

/** The elements a tab's content is drawn with. The host does not know the bar covers the window's first rows, nor
 * `keyRows()` more under it: a Box of no width, drawn before each element that takes the ring and under its key, spans
 * the element and those rows above it, and a scroll to the key, which takes the first drawn, brings both into view.
 */
export function clearOfBar(el: UiElements, keyRows = () => 0): UiElements {
  const cleared = (draw: UiElements['Box']): UiElements['Box'] => props => el.Box({
    flexDirection: 'column', flexShrink: 0,
    children: [el.Box({ key: props['key'], position: 'absolute', top: -BAR_ROWS - keyRows(), bottom: 0, left: 0, width: 0, children: [] }), draw(props)],
  })
  return { ...el, Button: cleared(el.Button), ...(el.Select ? { Select: cleared(el.Select) } : {}), ...(el.Input ? { Input: cleared(el.Input) } : {}) }
}

export type Bar = { shown: TabId; first: string | null; counts: Partial<Record<TabId, number>>; press: (tab: TabId) => void }

/** The content under its bar; `isWindow` when the content is a window of the module's own. `first` names the first tab, null in a session that has none; a count is
 * what waits on him there. Frames too wide for the pane lose their gaps, then the other tabs' whole names,
 * then the spaces around the names.
 */
export function withBar(raw: UiElements, e: Events['ui.render'], bar: Bar, content: unknown, isWindow = false, hasSpareRow = false): unknown {
  const el = keptPresses(raw)
  const columns = e.props?.bodyColumns ?? 0
  const tabs = TAB_ORDER.filter(tab => tab !== PANE_ID || bar.first !== null)
  const labelled = (short: boolean, pad: string) => tabs.map(tab => {
    const whole = tab === PANE_ID ? bar.first ?? '' : NAMES[tab]
    const name = short && tab !== bar.shown ? SHORT[tab] ?? `${whole.slice(0, 4)}.` : whole
    const count = bar.counts[tab] ? ` (${bar.counts[tab]})` : ''
    return { tab, name: `${pad}${name}`, count: `${count}${pad}`, waits: count !== '', width: name.length + count.length + 2 * pad.length }
  })
  const widthOf = (labels: ReturnType<typeof labelled>, gap: number) => labels.reduce((sum, label) => sum + label.width + 2 + gap, -gap)
  const forms = [[1, labelled(false, ' ')], [0, labelled(false, ' ')], [0, labelled(true, ' ')], [0, labelled(true, '')]] as const
  const [gap, labels] = forms.find(([space, each]) => widthOf(each, space) <= columns) ?? forms[3]
  const left = Math.max(0, columns - widthOf(labels, gap))
  const text = (children: unknown, style: object = {}) => el.Text({ ...style, children })
  const row = (of: (label: (typeof labels)[number], isShown: boolean, style: object) => unknown[], between: string, rest: string) => el.Box({
    flexDirection: 'row',
    children: [...labels.flatMap((label, at) => {
      const isShown = label.tab === bar.shown
      return [...(at > 0 && gap > 0 ? [text(between, ACCENT)] : []), ...of(label, isShown, isShown ? ACCENT : label.waits ? { color: 'warning' } : { dimColor: true })]
    }), text(rest.repeat(left), ACCENT)],
  })
  const bars = el.Box({
    ...(isWindow ? { flexShrink: 0 } : { position: 'absolute', top: e.props?.scroll?.offset ?? 0, left: 0 }),
    width: columns, height: BAR_ROWS, overflow: 'hidden', flexDirection: 'column',
    children: [
      row((label, _isShown, style) => [text(`╭${'─'.repeat(label.width)}╮`, style)], ' ', ' '),
      row((label, isShown, style) => [
        text('│', style),
        el.Button({
          key: `tab:${label.tab}`, label: `${label.name}${label.count}`, plain: true, onPress: () => bar.press(label.tab),
          children: [text(label.name, { ...style, bold: isShown }), text(label.count, label.waits ? { color: 'warning', bold: isShown } : style)],
        }),
        text('│', style),
      ], ' ', ' '),
      row((label, isShown) => [text(isShown ? `╯${' '.repeat(label.width)}╰` : `┴${'─'.repeat(label.width)}┴`, ACCENT)], '─', '─'),
    ],
  })
  // As tall as the pane: the bar cannot move. With a spare row under it the host has something to scroll, so that its
  // arrows come as moves, not as the ring's, and its Home and End are told from a page; the module answers them.
  if (isWindow) return el.Box({ flexDirection: 'column', height: e.props?.scroll?.bodyRows, ...(hasSpareRow ? { marginBottom: 1 } : {}), children: [bars, content] })
  return el.Box({ flexDirection: 'column', paddingTop: BAR_ROWS, children: [content, bars] })
}
