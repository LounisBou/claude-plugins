// hooks/resting.ts
// The launched sessions of this machine that are not working (restingSessions), and what the module does with each: by
// code, with no brief, row or pull request needed. Read every RESTING_TICK_MS by each orchestrator and the coordinator.
// One of an orchestrator's own chain is told to it, which sends its next step or closes it. One no live orchestrator
// holds is closed when its last turn ended on done and the close's facts allow it (close-agent.ts), else the operator is
// told, with the command that closes it. Each rest is acted on once, by whichever session claims it first.
import { parseChain } from '../core/chain-entries.ts'
import { launcherOf } from '../core/orchestration.ts'
import { untilOf } from '../core/pr-ledger.ts'
import { withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { IDLE_MS } from './auditor-causes.ts'
import { closeAgent, closeFacts } from './close-agent.ts'
import { messageOf, type FsEntry, type Host, type On } from './host.ts'
import { configDir, dataDir, logLine, storeIo } from './module-io.ts'
import { chainOwnerTty } from './relay.ts'
import { hostRecordOf } from './session-name.ts'
import { standingDown } from './succession-standing.ts'
import { parseSessionRow, parseWaitRecord, readSessions, REFERENCED, restedKey, sessionKey, sessionNameOf, sessionRole, storeOf, waitKey, type WaitRecord } from './supervision.ts'
import { readOr } from './unattended.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool' | 'ui'>

export const RESTING_TICK_MS = 5 * 60_000
/** A session in a turn of its own, or a reading that failed, is read again this soon. */
export const RESTING_RETRY_MS = 60_000

/** A launched session that is not working: since when, what its wait file says, and the live orchestrator whose chain names it. */
export type Resting = {
  session: string; name: string; tty: string; since: number; waiting: NonNullable<WaitRecord['waiting']> | null
  orchestrator: { session: string; name: string } | null
}

/*
 * The launched sessions (role worker) of this machine that have not been working for IDLE_MS: its host idle, or its wait
 * file saying it waits on background work or a merge while its host is in no turn. Left out: one that waits on the
 * operator, one whose wait carries a date still to come (`until <instant>`), and one spawned resident.
 */
export async function restingSessions($: Held, now: number): Promise<Resting[]> {
  const rows = Object.entries(await readSessions($))
  const dir = `${await dataDir($)}/chains`
  const chains: { name: string; mtimeMs: number; text: string }[] = []
  for (const entry of await $.fs.list(dir).catch((): FsEntry[] => [])) {
    if (entry.kind === 'file' && entry.name.endsWith('.jsonl')) chains.push({ name: entry.name, mtimeMs: entry.mtimeMs ?? 0, text: await readOr($, `${dir}/${entry.name}`) })
  }
  const resident = new Set(chains.flatMap(chain => parseChain(chain.text).filter(entry => entry.resident).map(entry => entry.tty)))
  const orchestrators = new Map<string, { session: string; name: string; at: string }>()
  for (const [key, row] of rows) {
    if (row.role !== 'orchestrator' || !row.name || !row.tty || (orchestrators.get(row.tty)?.at ?? '') > row.updated_at) continue
    orchestrators.set(row.tty, { session: key.slice('sessions/'.length), name: row.name, at: row.updated_at })
  }
  const store = await storeOf($)
  const found: Resting[] = []
  for (const [key, row] of rows) {
    if (row.role !== 'worker' || !row.name || !row.tty || !row.pid || resident.has(row.tty)) continue
    const record = hostRecordOf(await readOr($, `${row.config || await configDir($)}/sessions/${row.pid}.json`))
    if (!record?.sessionId || sessionKey(record.sessionId) !== key || record.since === undefined || record.status === 'busy' || now - record.since < IDLE_MS) continue
    const session = key.slice('sessions/'.length)
    const wait = parseWaitRecord(await readOr($, `${store}/${waitKey(session)}`))
    const waiting = wait?.waiting ?? null
    if (record.status !== 'idle' && waiting !== 'waiting') continue
    if (waiting === 'operator' || (waiting !== null && (untilOf(wait?.blocks ?? '') ?? 0) > now)) continue
    const owner = chainOwnerTty(chains, row.tty, tty => orchestrators.has(tty))
    const held = owner === null ? undefined : orchestrators.get(owner)
    found.push({ session, name: row.name.replace(REFERENCED, '').trim(), tty: row.tty, since: record.since, waiting, orchestrator: held ? { session: held.session, name: held.name } : null })
  }
  return found
}

// Whether this rest of the session is still nobody's: claimed by writing the instant it began, under the file's lock.
async function claim($: Held, path: string, since: number): Promise<boolean> {
  const io = storeIo($)
  return withLockOver(io, path, async () => {
    if ((await io.read(path))?.trim() === String(since)) return false
    await writeAtomicOver(io, path, `${since}\n`)
    return true
  })
}

// What is told of one resting session, held by this orchestrator or by none, or null when the module closed it.
async function actOn($: Held, one: Resting, now: number): Promise<string | null> {
  const command = `bash ${launcherOf($.plugin.root)} close --tty ${one.tty} --expect-title "${one.name}"`
  const head = `[module] ${one.name} (${one.tty}, session ${one.session}) has not been working for ${Math.floor((now - one.since) / 60_000)} min`
  if (one.orchestrator !== null) return `${head} (${one.waiting ?? 'no status line'}): send it its next step, or close it with \`${command}\`.`
  let why = ''
  if (one.waiting === 'delivered') {
    const target = { agent: one.name, tty: one.tty, session: one.session }
    const facts = await closeFacts($, target)
    const done = facts.kind === 'close' ? await closeAgent($, target) : { closed: false, why: facts.why }
    if (done.closed) return null
    why = ` (not closed: ${done.why ?? 'no reason given'})`
  }
  return `${head} and no live orchestrator holds it${why}: tell the operator in one line that \`${command}\` closes it, its session kept.`
}

// The operator told on their phone too: the host's own notification, best effort.
async function push($: Held, line: string): Promise<void> {
  try {
    await $.tool.call({ tool: 'PushNotification', message: line.replace('[module] ', '').slice(0, 200), status: 'proactive' })
  } catch (err) {
    await logLine($, 'resting', `no push: ${messageOf(err)}`)
  }
}

/** One reading, and how long until the next. A line the host drops gives its claims back: told at the next reading. */
export async function restingTick($: Held, now: number = Date.now()): Promise<number> {
  const self = await $.session.id()
  if (await standingDown($, self, () => sessionNameOf($, self))) return RESTING_TICK_MS
  const store = await storeOf($)
  const pid = parseSessionRow(await readOr($, `${store}/${sessionKey(self)}`))?.pid
  if (pid && hostRecordOf(await readOr($, `${await configDir($)}/sessions/${pid}.json`))?.status === 'busy') return RESTING_RETRY_MS
  const lines: string[] = []
  const orphans: string[] = []
  const claims: string[] = []
  for (const one of await restingSessions($, now)) {
    const path = `${store}/${restedKey(one.session)}`
    if ((one.orchestrator !== null && one.orchestrator.session !== self) || !await claim($, path, one.since)) continue
    const line = await actOn($, one, now)
    await logLine($, 'resting', `${one.name} on ${one.tty} (session ${one.session}) ${line === null ? 'closed' : one.orchestrator === null ? 'told to the operator' : 'told to its orchestrator'}`)
    if (line === null) continue
    claims.push(path)
    lines.push(line)
    if (one.orchestrator === null) orphans.push(line)
  }
  if (lines.length === 0) return RESTING_TICK_MS
  const taken: unknown = await $.prompt.submit({ text: lines.join('\n') })
  if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) {
    await $.process.run(['rm', '-f', ...claims], { timeoutMs: 5000 })
    throw new Error(`the host dropped the line: ${String(taken.drop)}`)
  }
  for (const line of orphans) await push($, line)
  return RESTING_TICK_MS
}

/** The one timer armed, and the session it was armed for. */
type Arming = { armed: { sessionId: string; timer: unknown } | null }

// One timer, armed again after each reading, so a slow one never overlaps the next.
function arm($: Held, memory: Arming, sessionId: string, delay: number): void {
  const mine = { sessionId, timer: undefined as unknown }
  memory.armed = mine
  mine.timer = $.clock.after(delay, async () => {
    if (memory.armed !== mine) return
    let next = RESTING_RETRY_MS
    try {
      next = await restingTick($)
    } catch (err) {
      await logLine($, 'resting', messageOf(err))
    }
    if (memory.armed === mine) arm($, memory, sessionId, next)
  })
}

// Armed at the start too: a module reloaded under a resting orchestrator sees no turn end of its own.
async function armSupervisor($: Held, memory: Arming): Promise<void> {
  try {
    const sessionId = await $.session.id()
    const role = memory.armed?.sessionId === sessionId ? null : await sessionRole($, sessionId)
    if (role === 'orchestrator' || role === 'coordinator') arm($, memory, sessionId, RESTING_TICK_MS)
  } catch (err) {
    await logLine($, 'resting', `not armed: ${messageOf(err)}`)
  }
}

export function register(on: On<Held>): void {
  const memory: Arming = { armed: null }
  on('session.start', {}, async ($, e, next) => {
    await armSupervisor($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resting', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId) await armSupervisor($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resting', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
