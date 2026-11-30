// succession-state — the launcher's reads and writes of his hold and of the succession in flight
// (hooks/succession-hold.ts): the adapter (iterm_agent.py) runs it, so the paths, the formats and
// the lock are the scripts' own and Python builds none. One JSON object on stdout.
//
//   succession-state.ts read <data> <name>        {"holdPath", "hold": Hold|null}
//   succession-state.ts flight <data> <name>      {"flightPath", "flight": Flight|null}
//   succession-state.ts closing <data> <tty>      {"side": "predecessor"|"successor"|null, "holdPath", "hold", "flight"}
//   succession-state.ts fly <data> <name> <from> <to> <session> <from owner> <to owner> <from tab> <to tab>
//   succession-state.ts land <data> <name>        {"landed": whether a flight in the air was landed}
//
// A malformed line: one line on stderr, exit 2. A state that cannot be read or written: exit 1, so
// the launcher refuses what it asked for.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readText, withLock, writeAtomic } from '../../../core/store.ts'
import { FLIGHT_SUFFIX, SUCCESSION_DIR, flightPath, holdPath, parseFlight, parseHold, type Flight, type Hold } from '../../../hooks/succession-hold.ts'
import { isEntry } from '../../orchestrator/scripts/lib/process.ts'

export class Usage extends Error {}

export interface HoldState {
  readonly holdPath: string
  readonly hold: Hold | null
}

export interface Closing extends Partial<HoldState> {
  /** The place of the tty in a succession in flight, or null when it is in none. */
  readonly side: 'predecessor' | 'successor' | null
  readonly flight?: Flight
}

export function holdState(data: string, name: string): HoldState {
  const path = holdPath(data, name)
  return { holdPath: path, hold: parseHold(readText(path)) ?? null }
}

function flights(data: string): Flight[] {
  let names: string[]
  try {
    names = readdirSync(join(data, SUCCESSION_DIR))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return names.sort().flatMap(name => (name.endsWith(FLIGHT_SUFFIX) ? parseFlight(readText(join(data, SUCCESSION_DIR, name))) ?? [] : []))
}

export function flightState(data: string, name: string): { flightPath: string; flight: Flight | null } {
  const path = flightPath(data, name)
  return { flightPath: path, flight: parseFlight(readText(path)) ?? null }
}

const device = (tty: string): string => tty.slice(tty.lastIndexOf('/') + 1)

/**
 * What a close of `tty` ends: a side of a succession still in the air. A tty is recycled, so a
 * flight left in the air by a session since gone may name it too: the held one answers first.
 */
export function closing(data: string, tty: string): Closing {
  const found = flights(data).flatMap((flight): Closing[] => {
    const side = flight.landed ? null : device(flight.from) === device(tty) ? 'predecessor' : device(flight.to) === device(tty) ? 'successor' : null
    return side === null ? [] : [{ side, flight, ...holdState(data, flight.name) }]
  })
  return found.find(one => one.hold !== null) ?? found[0] ?? { side: null }
}

export function fly(data: string, flight: Flight): void {
  writeAtomic(flightPath(data, flight.name), `${JSON.stringify(flight)}\n`)
}

/** The succession of `name` over: its predecessor's tab, or its successor's, is closed. */
export function land(data: string, name: string): boolean {
  const path = flightPath(data, name)
  if (parseFlight(readText(path))?.landed !== false) return false
  return withLock(path, () => {
    const flight = parseFlight(readText(path))
    if (flight === undefined || flight.landed) return false
    writeAtomic(path, `${JSON.stringify({ ...flight, landed: true })}\n`)
    return true
  })
}

/** The answer to a line. */
export function answer(argv: readonly string[]): object {
  const [command, data = '', ...rest] = argv
  const need = (count: number, filled: readonly number[]): void => {
    if (data === '' || rest.length !== count || filled.some(i => rest[i] === '')) throw new Usage(`${command}: wrong arguments`)
  }
  switch (command) {
    case 'read':
      need(1, [0])
      return holdState(data, rest[0] ?? '')
    case 'flight':
      need(1, [0])
      return flightState(data, rest[0] ?? '')
    case 'closing':
      need(1, [0])
      return closing(data, rest[0] ?? '')
    case 'fly': {
      // The chain's keys and the tab ids may be unknown, never the name, the ttys and the session.
      need(8, [0, 1, 2, 3])
      const [name = '', from = '', to = '', session = '', fromOwner = '', toOwner = '', fromTab = '', toTab = ''] = rest
      fly(data, { v: 1, name, from, to, session, fromOwner, toOwner, fromTab, toTab, landed: false })
      return { flying: true }
    }
    case 'land':
      need(1, [0])
      return { landed: land(data, rest[0] ?? '') }
    default:
      throw new Usage(`unknown command ${command ?? '(none)'}`)
  }
}

/** The command's run: its output and its exit code. */
export function main(argv: readonly string[], out: (text: string) => void, err: (text: string) => void): number {
  try {
    out(`${JSON.stringify(answer(argv))}\n`)
    return 0
  } catch (error) {
    err(`succession-state: ${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof Usage ? 2 : 1
  }
}

if (isEntry(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), text => process.stdout.write(text), text => process.stderr.write(text))
}
