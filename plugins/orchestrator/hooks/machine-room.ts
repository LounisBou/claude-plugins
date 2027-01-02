// hooks/machine-room.ts
// What the machine has left, said to a session of no role as it launches an agent, as one of its own ends, and after a
// command that held it for minutes: on the night of 2027-01-02 two sessions working alone spent 57 and 43 % of their time
// behind such commands, on free cores, and heard the first two only once their work was written. The operator, 2027-01-02: « en fonction de la charge, je dois pouvoir
// mieux découper ma tâche pour pouvoir la refiler à plusieurs agents si j'ai de la place […] et inversement […] en lancer
// moins sur des tâches plus regroupées, plus grosses », then « on doit pas se tromper sur les conseils qu'on donne aux
// agents […] parce qu'on pourrait se mettre à bloquer le travail pour rien ». So it says two things only, each on a sign
// that is sure: cores free with no run waiting, and a run that has truly waited long. Between the two, or on a reading
// that is not whole, it says nothing. It never says to launch nothing, wakes nobody, refuses and holds nothing: what
// protects the machine is its queue (machine-queue.ts). A bound on the agents at work was tried on the recorded day of
// 2027-01-01 and left out: on eight cores it held for 106 minutes out of 604, 98 of them with no run waiting. Free cores
// are the usual state, and the account's week runs out before them: its share used stands beside them, as a fact.
import { isStale, parseQuota, QUOTA_DIR } from '../core/quota.ts'
import { messageOf, type Host, type On } from './host.ts'
import { CHILD_CWD, configDir, logLine, stateDir } from './module-io.ts'
import { limitsOf, READ_ARGV, readingOf, stateOf } from './mem-watch.ts'
import { mayGoOn } from './machine-queue.ts'
import { sessionRole } from './supervision.ts'

/** The host's list of a session's agents, which core's type does not name. */
export type Agents = { readonly agent: { list(): Promise<ReadonlyArray<{ readonly status: string }>> } }
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session'> & Agents

/**
 * How long a command holds a session whose agents are at work: the host's own limit when a call names none. Past it the
 * host lets the command go on in the background, whole, and tells its end. Seen 2027-01-02: one session of three named up to ten
 * minutes at each call, and was behind its commands 71 % of two hours, its agents' reports waiting with it (the operator:
 * « trouve pourquoi et améliore ça ! »).
 */
export const FOREGROUND_MS = 120_000
export const MOVED = `[module] Agents of this session are at work, so a command holds it ${FOREGROUND_MS / 60_000} min at most: this one goes on whole in the background and its end will be told. Go on with what is ready.`

/** The machine as read: its cores, those idle over a second, the runs its queue holds, the seconds the oldest has waited, and whether its memory is short. */
export type Room = { cores: number; free: number; waiting: number; oldest: number; short: boolean }

/** The cores one agent's test run takes (machine-queue.ts coresOf). */
const CORES_EACH = 2
/** A run that waited this long waits for the machine, not for its turn: on the recorded day none of 2300 did. */
export const LONG_SECONDS = 300
/** The same sign is said again only after this long: a line read at every agent's end is no longer read. */
export const AGAIN_MS = 30 * 60_000
/** A command of this long in the foreground held a session that could have gone on. */
export const HELD_MS = 3 * 60_000
/** Agents launched or ended together are read once. */
export const TOGETHER_MS = 20_000

// Prints the cores, the idle share, the runs waiting and the seconds the oldest has waited.
const READER = `PATH="$PATH:/usr/sbin:/sbin:/usr/bin:/bin"; LC_ALL=C; export LC_ALL
sysctl -n hw.ncpu
iostat -n 0 -c 2 -w 1 | awk 'END { print $3 }'
for ticket in "\${MACHINE_QUEUE_HOME:-/tmp/machine-queue-$(id -u)}"/[01].*; do kill -0 "\${ticket##*.}" 2>/dev/null && echo "\${ticket##*/}"; done |
  awk -F. -v now="$(date +%s)" '{ n++; if (now - $2 > old) old = now - $2 } END { print n + 0; print old + 0 }'`

/** What the reader printed, null when it is not whole (a machine without these programs). */
export function roomOf(text: string, short: boolean): Room | null {
  const figures = text.trim().split('\n').map(line => (/^\s*\d+(\.\d+)?\s*$/.test(line) ? Number(line) : NaN))
  const [cores = NaN, idle = NaN, waiting = NaN, oldest = NaN] = figures
  if (figures.length !== 4 || figures.some(Number.isNaN) || cores === 0) return null
  return { cores, free: Math.floor(idle * cores / 100), waiting, oldest, short }
}

/** The sign a reading shows, null for neither. */
export type Sign = 'free' | 'waits' | null
export function signOf(room: Room): Sign {
  if (room.waiting > 0) return room.oldest >= LONG_SECONDS ? 'waits' : null
  return !room.short && room.free >= CORES_EACH ? 'free' : null
}

/** The line a reading gives, null when it shows neither sign; `week`, the account's week, stands beside free cores. */
export function roomText(room: Room, week = ''): string | null {
  const sign = signOf(room)
  if (sign === 'free') {
    return `[module] ${room.free} of this machine's ${room.cores} cores are free and no run waits: if what is left splits into parts that touch different files, more agents can take them now.${week && ` ${week}`}`
  }
  if (sign === 'waits') {
    return `[module] On this machine ${room.waiting} run${room.waiting > 1 ? 's wait' : ' waits'} for a free core, the oldest for ${Math.floor(room.oldest / 60)} min. Nothing has to stop: among the parts not started yet, fewer and larger ones will now go faster than many small ones.`
  }
  return null
}

/** The line after a command that held the session for `ms`, null when the machine had no room to spare. */
export function heldText(room: Room, ms: number, week = ''): string | null {
  if (signOf(room) !== 'free') return null
  return `[module] That command held this session for ${Math.floor(ms / 60_000)} min, and ${room.free} of this machine's ${room.cores} cores are free with no run waiting. Run a check that long in the background and go on meanwhile: another part, another ready lot, or an agent launched on one.${week && ` ${week}`}`
}

async function readRoom($: Held): Promise<Room | null> {
  const [read, memory] = await Promise.all([
    $.process.run(['sh', '-c', READER, 'machine-room'], { timeoutMs: 10_000, cwd: CHILD_CWD }),
    $.process.run(READ_ARGV, { timeoutMs: 10_000, cwd: CHILD_CWD }),
  ])
  const reading = readingOf(String(memory.stdout))
  return roomOf(String(read.stdout), reading === null || stateOf(reading, limitsOf({}, reading.memBytes)) !== 'calm')
}

/** The share of its week the session's account has used, as a fact; empty when no status line has read it lately. */
async function weekOf($: Held, now: number): Promise<string> {
  const config = await configDir($)
  const dir = `${await stateDir($)}/${QUOTA_DIR}`
  for (const file of await $.fs.list(dir).catch(() => [])) {
    if (!file.name.endsWith('.json')) continue
    const quota = await $.fs.read(`${dir}/${file.name}`).then(text => parseQuota(JSON.parse(String(text))), () => null).catch(() => null)
    const week = quota?.seven_day
    if (!quota || !week || quota.config.replace(/\/+$/, '') !== config || isStale(quota, now) || week.resets_at * 1000 <= now) continue
    return `Your account has used ${Math.round(week.used_percentage)} % of its week, which starts again at ${new Date(week.resets_at * 1000).toISOString().slice(0, 16)}Z.`
  }
  return ''
}

/** An agent's own end, as the host tells it: a command's has another summary, and an agent that waits on its own work is not done. */
export const agentEnded = (text: string): boolean => /<summary>Agent "[\s\S]*<\/summary>/.test(text) && !/<summary>Agent "[^<]*" is waiting on /.test(text)

type Memory = { readAt: number; told: Sign; toldAt: number; heldAt: number; clock: () => number }

/** The line to add, null when there is none to say; a reading that fails says nothing. */
async function lineNow($: Held, memory: Memory): Promise<string | null> {
  const now = memory.clock()
  if (now - memory.readAt < TOGETHER_MS) return null
  memory.readAt = now
  try {
    if ((await sessionRole($, await $.session.id())) !== null) return null
    const room = await readRoom($)
    const sign = room === null ? null : signOf(room)
    if (room === null || sign === null || (sign === memory.told && now - memory.toldAt < AGAIN_MS)) return null
    memory.told = sign
    memory.toldAt = now
    return roomText(room, await weekOf($, now))
  } catch (err) {
    await logLine($, 'machine-room', messageOf(err))
    return null
  }
}

/** The line for a command that held the session, once per half hour. */
async function heldLine($: Held, memory: Memory, ms: number): Promise<string | null> {
  const now = memory.clock()
  if (ms < HELD_MS || now - memory.heldAt < AGAIN_MS) return null
  try {
    if ((await sessionRole($, await $.session.id())) !== null) return null
    const room = await readRoom($)
    const line = room === null ? null : heldText(room, ms, await weekOf($, now))
    if (line !== null) memory.heldAt = now
    return line
  } catch (err) {
    await logLine($, 'machine-room', messageOf(err))
    return null
  }
}

/** Whether a command asks to hold the main conversation past the limit while its agents work. */
async function holdsAgents($: Held, e: { readonly agentId?: string; readonly [argument: string]: unknown }): Promise<boolean> {
  if (e.agentId || e['run_in_background'] === true || !(Number(e['timeout']) > FOREGROUND_MS) || !mayGoOn(String(e['command'] ?? ''))) return false
  if (!(await $.agent.list()).some(agent => ['pending', 'running', 'waiting'].includes(agent.status))) return false
  return (await sessionRole($, await $.session.id())) === null
}

export function register(on: On<Held>, clock: () => number = Date.now): void {
  const memory: Memory = { readAt: -Infinity, told: null, toldAt: -Infinity, heldAt: -Infinity, clock }
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const out = await next(e)
    if (e.agentId || typeof out !== 'object' || out === null || 'deny' in out || ('isError' in out && out.isError)) return out
    const line = await lineNow($, memory)
    const told = out as { context?: readonly string[] }
    return line === null ? out : { ...told, context: [...(told.context ?? []), line] } as typeof out
  }).catch(async (_$, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const from = clock()
    const isShortened = await holdsAgents($, e).catch(() => false)
    const out = await next(isShortened ? { ...e, timeout: FOREGROUND_MS } : e)
    if (isShortened && typeof out === 'object' && out !== null && !('deny' in out) && /moved to the background/.test(JSON.stringify(out))) {
      const told = out as { context?: readonly string[] }
      return { ...told, context: [...(told.context ?? []), MOVED] } as typeof out
    }
    if (e.agentId || e['run_in_background'] === true || typeof out !== 'object' || out === null || 'deny' in out) return out
    const line = await heldLine($, memory, clock() - from)
    const told = out as { context?: readonly string[] }
    return line === null ? out : { ...told, context: [...(told.context ?? []), line] } as typeof out
  }).catch(async (_$, e, next) => next(e))

  on('prompt.submit', {}, async ($, e, next) => {
    if (String(e.origin?.kind ?? '') !== 'task-notification' || !agentEnded(String(e.text ?? ''))) return next(e)
    const line = await lineNow($, memory)
    return next(line === null ? e : { ...e, context: [...(e.context ?? []), line] })
  }).catch(async (_$, e, next) => next(e))
}
