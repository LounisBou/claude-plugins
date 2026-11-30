// hooks/succession-standing.ts
// Where this session stands under his hold on a succession (succession-hold.ts): the successor of a
// held one stands down, and no hook pushes it; its predecessor keeps the orchestration. Each read
// lists the directory first: with no file there, nothing else is read. A directory that cannot be
// read answers that nothing stands: the scripts and the launcher refuse on their own reading.
import { updateOver } from '../core/store-io.ts'
import { dataDir, logLine, storeIo } from './module-io.ts'
import { messageOf, type Host } from './host.ts'
import {
  FLIGHT_SUFFIX, HOLD_SUFFIX, SUCCESSION_DIR, flightPath, holdPath, keepsOn, parseFlight, parseHold, standsDown, type Flight, type Hold,
} from './succession-hold.ts'

type Reads = Host<'plugin' | 'env' | 'fs' | 'process'>

export interface Held {
  readonly hold: Hold
  readonly flight: Flight | undefined
}

async function files($: Reads): Promise<{ dir: string; names: string[] }> {
  const dir = `${await dataDir($)}/${SUCCESSION_DIR}`
  try {
    return { dir, names: (await $.fs.list(dir)).map(entry => entry.name) }
  } catch (err) {
    if (!/ENOENT|no such/i.test(messageOf(err))) await logLine($, 'succession', `${dir} not listed: ${messageOf(err)}`)
    return { dir, names: [] }
  }
}

function textOf($: Reads, path: string): Promise<string | undefined> {
  return $.fs.read(path).then(text => String(text), () => undefined)
}

// The hold of a listed file: one that cannot be read still holds.
async function holdAt($: Reads, path: string): Promise<Hold | undefined> {
  return parseHold(await $.fs.read(path).then(text => String(text), err => (/ENOENT|no such/i.test(messageOf(err)) ? undefined : '(unreadable)')))
}

/** The hold on the succession of the orchestration `name`, with its flight; null with none. */
export async function holdOn($: Reads, name: string): Promise<Held | null> {
  const { names } = await files($)
  const data = await dataDir($)
  const path = holdPath(data, name)
  if (!names.includes(path.slice(path.lastIndexOf('/') + 1))) return null
  const hold = await holdAt($, path)
  return hold === undefined ? null : { hold, flight: parseFlight(await textOf($, flightPath(data, name))) }
}

/** Whether a listed flight still in the air carries his cancel. */
async function anyCancelled($: Reads, dir: string, names: readonly string[]): Promise<boolean> {
  for (const name of names.filter(name => name.endsWith(FLIGHT_SUFFIX))) {
    const flight = parseFlight(await textOf($, `${dir}/${name}`))
    if (flight?.cancelled !== undefined && !flight.landed) return true
  }
  return false
}

/**
 * Whether `sessionId` is the successor of a held or cancelled succession whose predecessor is still
 * there. `who` answers its orchestration, null when it is no orchestrator, and is asked only once a
 * hold or a cancelled flight exists.
 */
export async function standingDown($: Reads, sessionId: string, who: () => Promise<string | null>): Promise<boolean> {
  const { dir, names } = await files($)
  if (!names.some(name => name.endsWith(HOLD_SUFFIX)) && !await anyCancelled($, dir, names)) return false
  const name = await who()
  if (name === null) return false
  const flight = parseFlight(await textOf($, flightPath(await dataDir($), name)))
  return standsDown((await holdOn($, name))?.hold, flight, sessionId)
}

/** The successions `sessionId` started, as their predecessor. */
export async function flightsOf($: Reads, sessionId: string): Promise<Flight[]> {
  const { dir, names } = await files($)
  const mine: Flight[] = []
  for (const name of names.filter(name => name.endsWith(FLIGHT_SUFFIX))) {
    const flight = parseFlight(await textOf($, `${dir}/${name}`))
    if (flight !== undefined && flight.session === sessionId) mine.push(flight)
  }
  return mine
}

/** The end of `sessionId`: a succession it started is over, its successor the orchestrator left. */
export async function landFlightsOf($: Reads & Host<'clock'>, sessionId: string): Promise<void> {
  for (const flight of (await flightsOf($, sessionId)).filter(flight => !flight.landed)) {
    await updateOver(storeIo($), flightPath(await dataDir($), flight.name), current => {
      const fresh = parseFlight(current)
      return fresh === undefined || fresh.session !== sessionId ? undefined : `${JSON.stringify({ ...fresh, landed: true })}\n`
    })
  }
}

/**
 * The held successions `sessionId` is the predecessor of: any under a hold standing now, landed or
 * not, and any still in flight that his hold cancelled before its release.
 */
export async function heldSuccessions($: Reads, sessionId: string): Promise<{ hold: Hold; flight: Flight }[]> {
  const held: { hold: Hold; flight: Flight }[] = []
  for (const flight of await flightsOf($, sessionId)) {
    const hold = (await holdOn($, flight.name))?.hold ?? (flight.landed ? undefined : flight.cancelled)
    if (hold !== undefined) held.push({ hold, flight })
  }
  return held
}

/** Whether `sessionId` is the predecessor of a held succession still in flight. */
export async function keepingOn($: Reads, sessionId: string): Promise<boolean> {
  // A hold standing now: once released, the session may end beside a successor left cancelled.
  for (const flight of await flightsOf($, sessionId)) {
    if (keepsOn((await holdOn($, flight.name))?.hold, flight, sessionId)) return true
  }
  return false
}
