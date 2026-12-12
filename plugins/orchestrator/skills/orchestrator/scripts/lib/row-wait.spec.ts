import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { openWait, phaseOf, settleWait } from './row-wait.ts'

const T = Date.parse('2026-11-08T10:00:00Z')
const MIN = 60_000

/** A row after `writes`, each at its minute: the change it makes, accounted as a write of the record accounts it. */
function after(opened: Record<string, unknown>, writes: readonly [number, Record<string, unknown>][]): Record<string, unknown> {
  const row: Record<string, unknown> = { state: 'open', ...opened }
  Object.assign(row, openWait(row, T))
  for (const [minute, change] of writes) {
    const before = { ...row }
    Object.assign(row, change)
    settleWait(before, row, T + minute * MIN)
  }
  return row
}

test('a row is executable with no agent until one is put on it, and again once it is taken off: the longest stretch is kept', () => {
  const row = after({}, [[20, { agent: 'Work: a' }], [30, { agent: '' }], [35, { agent: 'Work: b' }], [50, { state: 'closed' }]])
  assert.equal(row['unheld_ms'], 25 * MIN)
  assert.equal(row['unheld_max_ms'], 20 * MIN)
  assert.equal(row['blocked_ms'], 0)
  assert.equal('phase' in row, false)
})

test('a blocked or deferred row waits on no agent; a write that changes no phase keeps the stretch whole', () => {
  const row = after({ blocker: 'row 3 closed' }, [[10, { blocker: 'none' }], [15, { note: 'x' }], [30, { agent: 'Work: a' }], [40, { deferred: 'later', agent: '' }], [45, { note: 'y' }]])
  assert.equal(row['blocked_ms'], 10 * MIN)
  assert.equal(row['unheld_max_ms'], 20 * MIN)
  assert.equal(row['phase'], 'blocked')
  assert.equal(row['phase_since'], '2026-11-08T10:40:00Z')
})

test('a dated blocker falls at its date with no write: the row is executable from then', () => {
  const row = after({ blocker: 'until 2026-11-08T10:30:00Z' }, [[50, { agent: 'Work: a' }]])
  assert.equal(row['blocked_ms'], 30 * MIN)
  assert.equal(row['unheld_ms'], 20 * MIN)
  assert.equal(row['phase'], 'held')
  assert.equal(phaseOf({ blocker: 'until 2026-11-08T10:30:00Z' }, T), 'blocked')
  assert.equal(phaseOf({ blocker: 'until 2026-11-08T09:00:00Z' }, T), 'unheld')
})

test('an undated blocker does not hide an agent, and each stretch spent on it is kept with the idle time that followed', () => {
  const held = after({ blocker: 'PR acme/app#1 merged' }, [[600, { agent: 'Work: a' }], [610, { note: 'x' }], [700, { state: 'closed' }]])
  assert.equal(held['blocked_ms'], 600 * MIN)
  assert.equal(phaseOf({ blocker: 'PR acme/app#1 merged', agent: 'Work: a' }, T), 'held')
  assert.deepEqual(held['waits'], [{ on: 'PR acme/app#1 merged', from: '2026-11-08T10:00:00Z', to: '2026-11-08T20:00:00Z' }])
  assert.equal('phase_on' in held, false)
  const moved = after({ blocker: 'row 3 closed' }, [[10, { blocker: 'release installed' }], [30, { blocker: 'none' }], [45, { agent: 'Work: a' }]])
  assert.deepEqual(moved['waits'], [
    { on: 'row 3 closed', from: '2026-11-08T10:00:00Z', to: '2026-11-08T10:10:00Z' },
    { on: 'release installed', from: '2026-11-08T10:10:00Z', to: '2026-11-08T10:30:00Z', free: 15 * MIN },
  ])
  assert.equal(after({ blocker: 'measure x' }, [])['phase_on'], 'measure x')
  assert.equal('waits' in after({ blocker: 'until 2026-11-08T10:30:00Z' }, [[50, { agent: 'Work: a' }]]), false)
})

test('a row opened before these fields is left as it is', () => {
  const row: Record<string, unknown> = { state: 'open', agent: 'Work: a' }
  settleWait({ state: 'open' }, row, T)
  assert.deepEqual(row, { state: 'open', agent: 'Work: a' })
})
