// hooks/tests/todo-format.test.ts
// The to-do list's format (todo-format.ts): the grammar of a line, the numbering, the closing and the deferring.
import { expect, test } from 'claude-code/testing'
import {
  addTodo, closeTodo, deferTodo, deferredTodos, holderOf, openTodos, ownTodos, parseTodoItem, pendingTodos, rowTodo, waitTodo, todoImagesLine, todoItems, todoFile, todoLabel, todoName, todoPath, TODO_VERSION,
} from '../todo-format.ts'

const NOW = new Date('2026-11-14T15:00:00Z')
const SAID = '2026-11-14T14:58:00Z'

const added = (text: string | undefined, words: string, change: Record<string, unknown> = {}) =>
  addTodo(text ?? '', { words, said_at: SAID, from: 'Coord: general', ...change }, NOW)

test('belongs to the holder\'s name, without its reference and in the current shape', () => {
  expect(holderOf('Orch: Billing app [a1b2c3]')).toBe('Orch: Billing app')
  expect(holderOf('Orch : Billing app')).toBe('Orch: Billing app')
  expect(holderOf('Orch:Billing app [abc]')).toBe('Orch: Billing app')
  expect(holderOf('  Coord: general  ')).toBe('Coord: general')
  expect(todoPath('/state', 'Orch: Billing app [a1b2c3]')).toBe('/state/todo/Orch: Billing app.jsonl')
  expect(todoPath('/state', 'Audit: a/b..c')).toBe('/state/todo/Audit: a_b..c.jsonl')
  expect(todoPath('/state', 'Orch: x [1]')).toBe(todoPath('/state', 'Orch: x [2]'))
  expect(todoFile('Orch: x [1]')).toBe('Orch: x.jsonl')
})

test('adds an item with his words as given, dated, numbered after the last, open', () => {
  const first = added(undefined, 'merge it once ready')
  expect(first.item).toEqual({
    v: TODO_VERSION, id: 1, opened: '2026-11-14T15:00:00Z', label: 'merge it once ready', state: 'open', verdict: '',
    words: 'merge it once ready', said_at: SAID, from: 'Coord: general',
  })
  const second = added(first.text, 'and the other one', { label: 'the other' })
  expect(second.item.id).toBe(2)
  expect(second.item.label).toBe('the other')
  expect(todoItems(second.text).map(item => item.id)).toEqual([1, 2])
  expect(second.text.endsWith('\n')).toBe(true)
})

test('numbers after the highest id, a closed item\'s included', () => {
  const one = added(undefined, 'a')
  const closed = closeTodo(one.text, 1, 'acme/app#1', NOW)
  expect('item' in closed).toBe(true)
  expect(added('item' in closed ? closed.text : '', 'b').item.id).toBe(2)
})

test('labels an item with its first words when none is given, flattened and cut', () => {
  expect(todoLabel('two\nlines   here')).toBe('two lines here')
  expect(todoLabel('x'.repeat(200)).length).toBe(80)
  expect(added(undefined, 'a\n  b').item.label).toBe('a b')
})

test('closes an item with its outcome, once, and refuses what it does not hold', () => {
  const { text } = added(undefined, 'do it')
  const closed = closeTodo(text, 1, 'row 170', NOW)
  expect('item' in closed).toBe(true)
  if (!('item' in closed)) return
  expect(closed.item.state).toBe('closed')
  expect(closed.item.verdict).toBe('row 170')
  expect(closed.item.closed).toBe('2026-11-14T15:00:00Z')
  expect(openTodos(todoItems(closed.text))).toEqual([])
  expect(closeTodo(closed.text, 1, 'again', NOW)).toEqual({ error: 'to-do 1 is already closed' })
  expect(closeTodo(text, 7, 'x', NOW)).toEqual({ error: 'no to-do 7 in this list' })
})

test('defers an item with his ruling: still open, no longer pending', () => {
  const { text } = added(undefined, 'later')
  const put = deferTodo(text, 1, 'after the release, 2026-11-14')
  expect('item' in put).toBe(true)
  if (!('item' in put)) return
  const items = todoItems(put.text)
  expect(openTodos(items).map(item => item.id)).toEqual([1])
  expect(deferredTodos(items).map(item => item.id)).toEqual([1])
  expect(pendingTodos(items)).toEqual([])
  expect(pendingTodos(todoItems(text)).map(item => item.id)).toEqual([1])
  expect(deferTodo(put.text, 2, 'x')).toEqual({ error: 'no to-do 2 in this list' })
  const closed = closeTodo(put.text, 1, 'done', NOW)
  expect('item' in closed).toBe(true)
  if ('item' in closed) expect(deferredTodos(todoItems(closed.text))).toEqual([])
})

test('reads only what is an item: a torn line, a foreign shape or another version is none', () => {
  const good = added(undefined, 'keep').item
  const text = [JSON.stringify(good), '{"id":2,"state":"open"', 'not json', JSON.stringify({ ...good, id: 3, v: 2 }),
    JSON.stringify({ ...good, id: 4, words: '' }), JSON.stringify({ ...good, id: 5, state: 'weird' }), JSON.stringify({ ...good, id: 0 }), JSON.stringify({ ...good, id: 6, from: 3 }), ''].join('\n')
  expect(todoItems(text).map(item => item.id)).toEqual([1])
  for (const raw of [null, [], 'x', 3]) expect(parseTodoItem(raw)).toBeUndefined()
})

test('names an item by its id and label, as the refusals list it', () => {
  const { item } = added(undefined, 'rewrite the wait')
  expect(todoName(item)).toBe('1 (rewrite the wait)')
})

test('an item names the rows it turned into, never their state; a line whose rows are no row ids is no item', () => {
  const one = added(undefined, 'a')
  const linked = rowTodo(one.text, 1, 7)
  if ('error' in linked) throw new Error(linked.error)
  expect(linked.item.rows).toEqual([7])
  expect(todoItems(linked.text)[0]?.rows).toEqual([7])
  expect(rowTodo(one.text, 1, 1.5)).toEqual({ error: 'a dispatch row id is a positive integer' })
  expect(rowTodo(one.text, 2, 7)).toEqual({ error: 'no to-do 2 in this list' })
  expect(parseTodoItem({ ...linked.item, rows: ['7'] })).toBe(undefined)
  expect(parseTodoItem({ ...linked.item, rows: 7 })).toBe(undefined)
})

test('keeps the images he gave with his words, and prints them on one line', () => {
  const made = added(undefined, 'fix this screen', { images: ['/tmp/shots/a.png', '/tmp/shots/b.png'] })
  expect(made.item.images).toEqual(['/tmp/shots/a.png', '/tmp/shots/b.png'])
  expect(todoItems(made.text)[0]?.images).toEqual(['/tmp/shots/a.png', '/tmp/shots/b.png'])
  expect(todoImagesLine(made.item)).toBe('images: /tmp/shots/a.png, /tmp/shots/b.png')
  // None given: no field, no line.
  const plain = added(undefined, 'merge it')
  expect('images' in plain.item).toBe(false)
  expect(todoImagesLine(plain.item)).toBe(null)
  // A line whose images are no absolute paths is no item.
  expect(parseTodoItem({ ...plain.item, images: ['relative.png'] })).toBe(undefined)
  expect(parseTodoItem({ ...plain.item, images: 'a.png' })).toBe(undefined)
})

test('writes the former shape of a holder under the former prefix the current way, its prefix kept', () => {
  expect(holderOf('Agent : x [abc]')).toBe('Agent: x')
  expect(holderOf('Agent:x')).toBe('Agent: x')
})

test('the items a session holds itself: open, put off by no ruling, taken by no row nor agent, and waiting on nothing still ahead', () => {
  const wait = { on: 'acme/app#46 merged', why: 'the port needs its fix', until: '2026-11-15T09:00:00Z', deadline: '2026-11-17T18:00:00Z' }
  let text = ''
  for (const set of [{ words: 'mine' }, { words: 'an agent\'s', owner: { agent: 'Agent: takes-it [9]' } }, { words: 'a row\'s', owner: { rows: [4] } }, { words: 'waits', owner: { waits: wait } }, { words: 'put off' }, { words: 'closed' }, { words: 'his voie rapide', fast: true as const }]) {
    text = addTodo(text, { said_at: '2026-11-14T14:58:00Z', from: 'Fix the login bug', ...set }, new Date('2026-11-14T15:00:00Z')).text
  }
  const deferred = deferTodo(text, 5, 'after the release')
  const closed = closeTodo('text' in deferred ? deferred.text : text, 6, 'acme/app#52', new Date('2026-11-14T16:00:00Z'))
  const items = todoItems('text' in closed ? closed.text : text)
  expect(ownTodos(items, Date.parse(wait.until) - 1).map(item => item.words)).toEqual(['mine'])
  // The end of a wait passed: the item is its holder's again.
  expect(ownTodos(items, Date.parse(wait.until)).map(item => item.words)).toEqual(['mine', 'waits'])
  const again = waitTodo('text' in closed ? closed.text : text, 4, { ...wait, until: '2026-11-16T09:00:00Z' })
  expect(ownTodos(todoItems('text' in again ? again.text : ''), Date.parse(wait.until)).map(item => item.words)).toEqual(['mine'])
})

