// hooks/window.ts
// The window the module keeps itself over a tab's content, in place of the host's scroll: the tree under the bar is
// exactly as tall as the window and hides what passes it, so the bar cannot move, the host's own moves answered here.
// The content is moved by a negative margin, the person's moves answered by the module (supervision.ts).
// The place is a card and the rows hidden of it, never a row of the tree, so a height learnt late above moves nothing;
// with no place the window is where the tab is read from: its top, or its end, laid against the bottom of its box, which
// needs no height. A card gone since leaves the window at the row it was on.
// A card's height is the caller's count until measure.ts, beside the card, has told the one the host laid out.
import { scrollTrack, trackBox, TRACK_COLUMNS } from './supervision.ts'
import { BAR_ROWS } from './tabs.ts'
import { fieldsOf, type Events, type UiElements } from './host.ts'

export type Piece = {
  readonly id: string
  // What of the card changes its height beside its id, part of the key its measured height is kept under.
  readonly form: string
  // Its rows as counted, until measured.
  readonly rows: number
  readonly isOpen: boolean
  readonly node: unknown
  // The elements it holds that take the ring, on one row `fromEnd` above its end, drawn alone while the card is far.
  readonly stop?: { readonly keys: readonly string[]; readonly fromEnd: number; readonly node: unknown }
}

/** Whether a pane drawn with these props can hold a window of the module's. */
export const fitsWindow = (e: Events['ui.render']): boolean => e.props?.scroll !== undefined && (e.props.bodyColumns ?? 0) > TRACK_COLUMNS

export function ownWindow(name: string, from: 'top' | 'end') {
  const isTop = from === 'top'
  const heights = new Map<string, number>()
  let place: { readonly at: string; readonly hidden: number; readonly isOpen: boolean; readonly row: number } | null = null
  let drawn: { readonly pieces: readonly Piece[]; readonly body: number; readonly width: number } | null = null
  // The element the ring landed on, kept in view until the person moves the window or presses.
  let followed: string | null = null

  const keyOf = (piece: Piece, width: number): string => `${name}|${piece.id}|${piece.form}|${width}`
  const high = (piece: Piece): number => heights.get(keyOf(piece, drawn!.width)) ?? piece.rows
  const total = (): number => drawn!.pieces.reduce((sum, piece) => sum + high(piece), 0)
  const most = (): number => Math.max(0, total() - drawn!.body)
  const topOf = (index: number): number => drawn!.pieces.slice(0, index).reduce((sum, piece) => sum + high(piece), 0)

  const offset = (): number => {
    if (!place) return isTop ? 0 : most()
    const index = drawn!.pieces.findIndex(piece => piece.id === place!.at)
    const piece = drawn!.pieces[index]
    if (!piece) return Math.min(most(), place.row)
    // A card folded since, or now shorter than the rows hidden of it, is shown from its head.
    const hidden = (place.isOpen && !piece.isOpen) || place.hidden >= high(piece) ? 0 : place.hidden
    return Math.min(most(), topOf(index) + hidden)
  }
  const anchor = (row: number): void => {
    let top = 0
    for (const piece of drawn!.pieces) {
      if (top + high(piece) > row) {
        place = { at: piece.id, hidden: row - top, isOpen: piece.isOpen, row }
        return
      }
      top += high(piece)
    }
  }
  const moveTo = (to: number): void => {
    const row = Math.max(0, Math.min(most(), to))
    if (isTop ? row <= 0 : row >= most()) place = null
    else anchor(row)
  }
  // The least move that shows the element of that key.
  const reveal = (key: string): void => {
    const index = drawn!.pieces.findIndex(piece => piece.stop?.keys.includes(key))
    const piece = drawn!.pieces[index]
    if (!piece?.stop) return
    const row = topOf(index) + high(piece) - piece.stop.fromEnd
    const now = offset()
    if (row < now) moveTo(row)
    else if (row >= now + drawn!.body) moveTo(row - drawn!.body + 1)
  }

  return {
    isOn: (): boolean => drawn !== null,
    reset(): void { place = null; drawn = null; followed = null },
    toEnd(): void { place = null; followed = null },
    // At most a window at a time: the host's page counts the rows of the whole pane, the bar's among them. A move past
    // that page is Home or End, the tree's rows (tabs.ts): the whole way.
    move(by: number): void {
      followed = null
      if (!drawn) return
      const step = Math.max(-drawn.body, Math.min(drawn.body, by))
      moveTo(Math.abs(by) > drawn.body + BAR_ROWS ? (by < 0 ? 0 : most()) : offset() + step)
    },
    // Before a press changes a card: what it changes is read from where he is, not from the end.
    hold(): void {
      followed = null
      if (drawn) anchor(offset())
    },
    follow(key: string | null): void {
      followed = key
      if (drawn && key !== null) reveal(key)
    },
    /** A height measure.ts posted; true when it changes what is drawn. */
    measured(data: unknown): boolean {
      const { id, rows } = fieldsOf(data) ?? {}
      if (typeof id !== 'string' || !id.startsWith(`${name}|`) || typeof rows !== 'number' || !(rows > 0) || heights.get(id) === rows) return false
      heights.set(id, rows)
      return true
    },
    /**
     * The window of `body` rows over the pieces, `width` columns wide, the track beside it once they pass it, unless `hasNoTrack`.
     * `held` is the key of the element that holds the ring: the host gives keys to an element in view only (2.1.340), so once
     * the window has left its card the element is drawn beside the window, nearest its place, which is left empty, and
     * the window is as many rows shorter.
     */
    draw(el: UiElements, pieces: readonly Piece[], body: number, width: number, hasNoTrack = false, held: string | null = null): unknown {
      drawn = { pieces, body, width }
      if (followed !== null) reveal(followed)
      const row = offset()
      // The row it is on, for the card gone later: cards may have come or left above since the last move.
      if (place) place = { ...place, row }
      const isLong = total() > body
      const isPinned = !isTop && place === null && isLong
      const { Client } = el
      const heldAt = held === null ? -1 : pieces.findIndex(piece => piece.stop?.keys.includes(held))
      const heldFrom = heldAt < 0 ? 0 : topOf(heldAt)
      const heldRows = heldAt < 0 ? 0 : high(pieces[heldAt]!)
      const edge = heldAt < 0 || heldRows >= body ? null : heldFrom + heldRows > row + body ? 'bottom' : heldFrom < row ? 'top' : null
      const shown = edge === null ? body : body - heldRows
      let top = 0
      const children = pieces.map((piece, index) => {
        const rows = high(piece)
        if (edge !== null && index === heldAt) {
          top += rows
          return el.Box({ flexShrink: 0, height: rows })
        }
        const isFar = Client !== undefined && heights.has(keyOf(piece, width)) && (top + rows < row - body || top > row + 2 * body)
        top += rows
        // A card more than a window away is its height and its element: one drawing holds 100000 characters.
        if (isFar) return el.Box({ flexDirection: 'column', flexShrink: 0, height: rows, children: piece.stop ? [piece.stop.node] : [] })
        return el.Box({
          flexDirection: 'column', flexShrink: 0,
          children: [
            piece.node,
            // In the empty column beside the track: over the content it left a stale cell of the drawing before.
            ...(Client === undefined ? [] : [el.Box({ position: 'absolute', top: 0, bottom: 0, left: width, width: 1, children: [Client({ key: `measure:${piece.id}`, module: './measure.ts', props: { id: keyOf(piece, width) }, width: 1, height: '100%' })] })]),
          ],
        })
      })
      const track = scrollTrack(row, body, total())
      const clipped = el.Box({
        flexDirection: 'column', flexShrink: 0, height: shown, overflow: 'hidden', ...(isPinned ? { justifyContent: 'flex-end' } : {}),
        children: [el.Box({ flexDirection: 'column', flexShrink: 0, width, ...(isPinned ? {} : { marginTop: -row }), children })],
      })
      const beside = edge === null ? [] : [el.Box({ flexDirection: 'column', flexShrink: 0, width, children: [pieces[heldAt]!.node] })]
      return el.Box({
        flexDirection: 'column', height: body,
        children: [
          ...(edge === 'top' ? beside : []),
          clipped,
          ...(edge === 'bottom' ? beside : []),
          ...(track && !hasNoTrack ? [trackBox(el, 0, track)] : []),
        ],
      })
    },
  }
}

// The host runs a press's closure of the drawing it was made on: replaced meanwhile, there is none (« no handler is held
// under handle »), and the press would be lost. The last drawing's closure of that key is kept for it.
const presses = new Map<string, () => void>()

/** The elements whose presses are kept by their key; a button's `onLost` is kept instead of its press, where a press lost must do less. */
export function keptPresses(el: UiElements): UiElements {
  return {
    ...el,
    Button: ({ onLost, ...props }) => {
      const run = onLost ?? props['onPress']
      if (typeof run === 'function') presses.set(String(props['key']), () => { run() })
      return el.Button(props)
    },
  }
}

/** The press of the last drawing under `key`, when `error` says the host held no closure for it. */
export const lostPress = (key: string, error: string): (() => void) | undefined => error.includes('no handler is held') ? presses.get(key) : undefined
