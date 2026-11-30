// hooks/succession-hold.ts
// The operator's hold on a succession (his word to stop, cancel or hold it) and the succession in
// flight, one file each per orchestration under `<state>/succession/`. Apart from the to-do list,
// which both sessions of a succession share by name and either may close. The hold is written by
// `succession.sh hold` and lifted by `release` alone; the flight is the launcher's, from its
// `spawn --successor` until the predecessor's tab is closed (`landed`). Pure: the scripts and the
// hooks module read the same two files through these.
import { todoFile, TODO_CONTRACT } from './todo-format.ts'

export const SUCCESSION_DIR = 'succession'
export const HOLD_SUFFIX = '.hold.json'
export const FLIGHT_SUFFIX = '.flight.json'

export interface Hold {
  readonly v: 1
  /** His words, as he said them. */
  readonly words: string
  readonly at: string
}

export interface Flight {
  readonly v: 1
  readonly name: string
  /** The predecessor's tty and the successor's. */
  readonly from: string
  readonly to: string
  /** The predecessor's session id. */
  readonly session: string
  /** The chain's keys, which hand the agents back when the succession is cancelled. */
  readonly fromOwner: string
  readonly toOwner: string
  readonly fromTab: string
  readonly toTab: string
  /** The predecessor's tab is closed: the succession is complete and nothing is left to cancel. */
  readonly landed: boolean
  /** His hold said while it was in the air: its successor stays cancelled, a release lifting the hold alone. */
  readonly cancelled?: Hold
}

const stem = (name: string): string => todoFile(name).slice(0, -TODO_CONTRACT.suffix.length)

export const holdPath = (state: string, name: string): string => `${state}/${SUCCESSION_DIR}/${stem(name)}${HOLD_SUFFIX}`
export const flightPath = (state: string, name: string): string => `${state}/${SUCCESSION_DIR}/${stem(name)}${FLIGHT_SUFFIX}`

function fields(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** The hold a file's text records; none for an absent file. A file that cannot be understood still holds: the guard fails closed. */
export function parseHold(text: string | undefined): Hold | undefined {
  if (text === undefined || text.trim() === '') return undefined
  const read = fields(text)
  return {
    v: 1,
    words: typeof read?.['words'] === 'string' ? read['words'] : '(unreadable record)',
    at: typeof read?.['at'] === 'string' ? read['at'] : 'unknown',
  }
}

const FLIGHT_TEXTS = ['name', 'from', 'to', 'session', 'fromOwner', 'toOwner', 'fromTab', 'toTab'] as const

export function parseFlight(text: string | undefined): Flight | undefined {
  const read = text === undefined ? undefined : fields(text)
  if (read === undefined || read['v'] !== 1 || typeof read['landed'] !== 'boolean' || FLIGHT_TEXTS.some(key => typeof read[key] !== 'string')) return undefined
  // A mark that cannot be understood still cancels, as a hold file does.
  const cancelled = read['cancelled'] === undefined ? undefined : parseHold(JSON.stringify(read['cancelled']))
  return { ...read, ...(cancelled === undefined ? {} : { cancelled }) } as unknown as Flight
}

/** Whether `session` is the successor of a held or cancelled succession whose predecessor is still there: it takes nothing over, and nothing pushes it. */
export const standsDown = (hold: Hold | undefined, flight: Flight | undefined, session: string): boolean =>
  flight !== undefined && !flight.landed && flight.session !== session && (hold ?? flight.cancelled) !== undefined

/** Whether `session` is the predecessor of a held succession still in flight: it stays the orchestrator and takes back what it handed over. */
export const keepsOn = (hold: Hold | undefined, flight: Flight | undefined, session: string): boolean =>
  hold !== undefined && flight !== undefined && !flight.landed && flight.session === session

const HOLD_COMMAND = /\bsuccession\.(?:sh|ts)["']?[ \t]+hold(?=\s|$)/
/** Whether a Bash command records his hold (`succession.sh hold`). */
export const runsHold = (command: string): boolean => HOLD_COMMAND.test(command)

/** The hold as a line names it. */
export const heldBy = (hold: Hold): string => `his hold on this succession: « ${hold.words} » (recorded ${hold.at})`
