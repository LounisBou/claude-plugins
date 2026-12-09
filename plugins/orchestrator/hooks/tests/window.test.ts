// hooks/tests/window.test.ts
// The window the module keeps over a tab (window.ts), on cards of a known height.
import { expect, test } from 'claude-code/testing'
import { ownWindow, type Piece } from '../window.ts'

type Tree = { type: string; props: Record<string, unknown> }

const element = (type: string) => (props: object) => ({ type, props })
const el = { Box: element('Box'), Text: element('Text') } as unknown as Parameters<ReturnType<typeof ownWindow>['draw']>[0]

// Cards of 4 rows each, in a window of 20 rows.
const cards = (ids: readonly number[]): Piece[] => ids.map(n => ({ id: `card-${n}`, form: '4', rows: 4, isOpen: false, node: null }))

test('the card at the window\'s top gone, the window stays at the row it was last drawn on, however the list moved above it', () => {
  const own = ownWindow('test', 'top')
  let ids = Array.from({ length: 30 }, (_, n) => n)
  // The rows above the window.
  const above = (): number => {
    const tree = own.draw(el, cards(ids), 20, 40) as Tree
    return Math.abs(Number(((tree.props['children'] as Tree[])[0]!.props['children'] as Tree[])[0]!.props['marginTop']))
  }
  above()
  own.move(20)
  own.move(20)
  expect(above()).toBe(40)
  // Five cards leave above: the window follows card 10 up.
  ids = ids.filter(n => n >= 5)
  expect(above()).toBe(20)
  // Then card 10 leaves too.
  ids = ids.filter(n => n !== 10)
  expect(above()).toBe(20)
})
