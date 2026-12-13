import '../../../core/test-tmp.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { flightPath, holdPath, SUCCESSION_DIR, type Flight } from '../../../hooks/succession-hold.ts'
import { answer, closing, main } from './succession-state.ts'

const NAME = 'Orch: belt'
const FLIGHT: Flight = { v: 1, name: NAME, from: '/dev/ttys001', to: '/dev/ttys009', session: 's-one', fromOwner: 'w1', toOwner: '', fromTab: 'a', toTab: 'b', landed: false }
const fly = (data: string, over: Partial<Flight> = {}): void => {
  const f = { ...FLIGHT, ...over }
  assert.deepEqual(answer(['fly', data, f.name, f.from, f.to, f.session, f.fromOwner, f.toOwner, f.fromTab, f.toTab]), { flying: true })
}
const hold = (data: string, name = NAME, text = JSON.stringify({ v: 1, words: 'hold it', at: 'T' })): void => {
  mkdirSync(join(data, SUCCESSION_DIR), { recursive: true })
  writeFileSync(holdPath(data, name), text)
}
const state = (): string => mkdtempSync(join(tmpdir(), 'succession-state-'))

test('read names the hold file and the hold in it, one that cannot be understood still holding', () => {
  const data = state()
  assert.deepEqual(answer(['read', data, `${NAME} [ref-1]`]), { holdPath: holdPath(data, NAME), hold: null })
  hold(data)
  assert.deepEqual(answer(['read', data, NAME]), { holdPath: holdPath(data, NAME), hold: { v: 1, words: 'hold it', at: 'T' } })
  hold(data, NAME, 'not json')
  assert.deepEqual(answer(['read', data, NAME]), { holdPath: holdPath(data, NAME), hold: { v: 1, words: '(unreadable record)', at: 'unknown' } })
})

test('closing says which side of a succession in flight a tty is, with its hold, and none once landed', () => {
  const data = state()
  assert.deepEqual(closing(data, '/dev/ttys001'), { side: null })
  fly(data)
  assert.deepEqual(closing(data, 'ttys001'), { side: 'predecessor', flight: FLIGHT, holdPath: holdPath(data, NAME), hold: null })
  assert.equal(closing(data, '/dev/ttys009').side, 'successor')
  assert.deepEqual(closing(data, '/dev/ttys002'), { side: null })
  assert.deepEqual(answer(['land', data, NAME]), { landed: true })
  assert.deepEqual(answer(['land', data, NAME]), { landed: false })
  assert.deepEqual(closing(data, '/dev/ttys009'), { side: null })
})

test('of two flights naming a recycled tty, the held one answers', () => {
  const data = state()
  fly(data, { name: 'Orch: aaa' })
  fly(data)
  hold(data)
  assert.equal(closing(data, '/dev/ttys001').flight?.name, NAME)
})

test('a malformed line exits 2, and a hold that cannot be read exits 1 so the launcher refuses', () => {
  const data = state()
  const said: string[] = []
  const run = (argv: string[]): number => main(argv, () => undefined, line => said.push(line))
  assert.equal(run(['read', data]), 2)
  assert.equal(run(['fly', data, NAME, '/dev/ttys001', '', 's', '', '', '', '']), 2)
  assert.equal(run(['nothing', data]), 2)
  mkdirSync(holdPath(data, NAME), { recursive: true })
  assert.equal(run(['read', data, NAME]), 1)
  assert.equal(run(['land', data, NAME]), 0)
  assert.equal(flightPath(data, NAME).endsWith('.flight.json'), true)
})

test('flight names the flight file and the flight in it, with what cancelled it; null where none is recorded', () => {
  const data = state()
  assert.deepEqual(answer(['flight', data, NAME]), { flightPath: flightPath(data, NAME), flight: null })
  fly(data)
  assert.deepEqual(answer(['flight', data, `${NAME} [ref-1]`]), { flightPath: flightPath(data, NAME), flight: FLIGHT })
  const cancelled = { v: 1 as const, words: 'annulé', at: 'T' }
  writeFileSync(flightPath(data, NAME), JSON.stringify({ ...FLIGHT, cancelled }))
  assert.deepEqual(answer(['flight', data, NAME]), { flightPath: flightPath(data, NAME), flight: { ...FLIGHT, cancelled } })
  assert.deepEqual(answer(['land', data, NAME]), { landed: true })
  assert.deepEqual(answer(['flight', data, NAME]), { flightPath: flightPath(data, NAME), flight: { ...FLIGHT, cancelled, landed: true } })
})
