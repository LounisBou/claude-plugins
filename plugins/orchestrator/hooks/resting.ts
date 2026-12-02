// hooks/resting.ts
// The launched sessions of this machine that are not working (restingSessions), and what the module does with each: by
// code, with no brief, row or pull request needed. Read every RESTING_TICK_MS by each orchestrator and the coordinator.
// One of an orchestrator's own chain is told to it, which sends its next step or closes it; one done on a merged pull
// request, with none of its own still open, is closed instead, its other rows released and said. One no live orchestrator
// holds is closed when its last turn ended on done and the close's facts allow it (close-agent.ts), else the operator is
// told, with the command that closes it. Each rest is acted on once for the one it was told to, by whichever session
// claims it first. A reading that cannot be made whole judges nothing.
import { parseChain } from '../core/chain-entries.ts'
import { launcherOf, RECORDS_DIR, recordsRegistryPath } from '../core/orchestration.ts'
import { everyAgentOf, ledgerLines, prKey, untilOf, type LedgerLine } from '../core/pr-ledger.ts'
import { isTemporary, withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { IDLE_MS } from './auditor-causes.ts'
import { closeAgent, closeFacts, type ToClose } from './close-agent.ts'
import { messageOf, type FsEntry, type Host, type On } from './host.ts'
import { costRowOf, HANDED_MS, releasableRows, releaseRows, rowName } from './ledger.ts'
import { configDir, dataDir, logLine, stateDir, storeIo } from './module-io.ts'
import { readPrFile } from './pr-file.ts'
import { releasedText } from './ready-agent.ts'
import { chainOwnerTty } from './relay.ts'
import { readingOfAgent } from './review-close.ts'
import { hostRecordOf } from './session-name.ts'
import { isOwnRecord, orchestrationOf, ownerOf, waitDeadline } from './stop-gate.ts'
import { standingDown } from './succession-standing.ts'
import { isStale, livePids, livePidsArgv, parseSessionRow, parseWaitRecord, REFERENCED, restedKey, sessionKey, sessionNameOf, sessionRole, storeOf, waitKey, type SessionRow, type WaitRecord } from './supervision.ts'
import { readOr } from './unattended.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool'>
type Reads = Host<'env' | 'fs' | 'process'>

export const RESTING_TICK_MS = 5 * 60_000
/** A session in a turn of its own, or a reading that failed, is read again this soon. */
export const RESTING_RETRY_MS = 60_000

/** A launched session that is not working: since when, what its wait file says, and the live orchestrator whose chain names it. */
export type Resting = {
  session: string; name: string; tty: string; since: number; waiting: NonNullable<WaitRecord['waiting']> | null
  orchestrator: { session: string; name: string } | null
  /** Set once its delivery is recorded (relay.ts deliveredHead): `unanswered`, the delivery's instant until its orchestrator answers it. */
  delivered: { head: string; unanswered: string | null } | null
}

// The entries of a directory, none when it is not there; any other failure throws.
async function entriesOf($: Reads, dir: string): Promise<readonly FsEntry[]> {
  try {
    return await $.fs.list(dir)
  } catch (err) {
    if (/ENOENT/.test(messageOf(err))) return []
    throw new Error(`nothing judged, ${dir} unread: ${messageOf(err)}`)
  }
}

// The text of a file its directory listed; a read that fails throws.
async function listedText($: Reads, path: string): Promise<string> {
  try {
    return String(await $.fs.read(path))
  } catch (err) {
    throw new Error(`nothing judged, ${path} unread: ${messageOf(err)}`)
  }
}

// The text of a file that may not be there: '' then; a read that fails otherwise throws.
async function presentText($: Reads, path: string): Promise<string> {
  try {
    return String(await $.fs.read(path))
  } catch (err) {
    if (/ENOENT/.test(messageOf(err))) return ''
    throw new Error(`nothing judged, ${path} unread: ${messageOf(err)}`)
  }
}

/*
 * The lines of the orchestration's records (unattended.ts projectRecords and linesOf, which read a failure as nothing):
 * those this session registered, owned by it or by none, and those another registered that name it. Any read that fails throws.
 */
async function recordsOf($: Reads, self: string, orchestration: string | null): Promise<{ path: string; text: string; lines: LedgerLine[] }[]> {
  const state = await dataDir($)
  const dir = `${state}/${RECORDS_DIR}`
  const mine = recordsRegistryPath(state, self)
  const found = new Map<string, { path: string; text: string; lines: LedgerLine[] }>()
  for (const entry of await entriesOf($, dir)) {
    if (entry.kind !== 'file' || isTemporary(entry.name)) continue
    const registry = `${dir}/${entry.name}`
    for (const path of (await listedText($, registry)).split('\n').map(line => line.trim()).filter(Boolean)) {
      const owner = ownerOf(await presentText($, `${path}.owner`))
      if (!isOwnRecord(owner, orchestration) || (registry !== mine && owner !== orchestration)) continue
      const text = await presentText($, path)
      found.set(path, { path, text, lines: ledgerLines(text) })
    }
  }
  return [...found.values()]
}

// The chains, which say who holds a session and which one is resident: one unread, or a text that is no chain, throws.
async function chainsOf($: Reads): Promise<{ name: string; mtimeMs: number; text: string }[]> {
  const dir = `${await dataDir($)}/chains`
  const chains: { name: string; mtimeMs: number; text: string }[] = []
  for (const entry of await entriesOf($, dir)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.jsonl')) continue
    const text = await listedText($, `${dir}/${entry.name}`)
    if (text.trim() !== '' && parseChain(text).length === 0) throw new Error(`nothing judged, ${dir}/${entry.name} is no chain`)
    // One the host does not date counts as just written: what it names is held.
    chains.push({ name: entry.name, mtimeMs: entry.mtimeMs ?? (await $.fs.stat(`${dir}/${entry.name}`)).mtimeMs ?? Infinity, text })
  }
  return chains
}

// The store's rows of the live sessions, by session id, read here and never through readSessions: that read takes a row
// it cannot read for an empty one, and an orchestrator left out would make its sessions look held by nobody.
async function liveRows($: Reads, now: number): Promise<[string, SessionRow][]> {
  const dir = `${await storeOf($)}/sessions`
  const rows: [string, SessionRow][] = []
  for (const entry of await entriesOf($, dir)) {
    if (entry.kind !== 'file' || isTemporary(entry.name)) continue
    const row = parseSessionRow(await listedText($, `${dir}/${entry.name}`))
    if (row) rows.push([entry.name, row])
  }
  const argv = livePidsArgv(rows.map(([, row]) => String(row.pid ?? '')))
  const alive = argv ? livePids(await $.process.run(argv, { timeoutMs: 5000 }).catch(() => null)) : null
  return rows.filter(([, row]) => !isStale(row, now, alive))
}

/*
 * The launched sessions (role worker) of this machine that have not been working for `idleMs`: its host idle, or in no
 * turn (a background shell alive) while its wait file says it delivered, or waits on background work or a merge. Left
 * out: one that waits on the operator, one whose wait carries a date still to come (`until <instant>`, or a status
 * line's deadline), one spawned resident, and one a succession is handing over. Throws when the rows or the chains
 * cannot be read whole.
 */
export async function restingSessions($: Reads, now: number, idleMs: number = IDLE_MS): Promise<Resting[]> {
  const rows = await liveRows($, now)
  const chains = await chainsOf($)
  const resident = new Set(chains.flatMap(chain => parseChain(chain.text).filter(entry => entry.resident).map(entry => entry.tty)))
  const orchestrators = new Map<string, { session: string; name: string; at: string }>()
  for (const [session, row] of rows) {
    if (row.role !== 'orchestrator' || !row.name || !row.tty || (orchestrators.get(row.tty)?.at ?? '') > row.updated_at) continue
    orchestrators.set(row.tty, { session, name: row.name, at: row.updated_at })
  }
  const store = await storeOf($)
  // `spawn --successor` moves a chain before its successor's row is written (ledger.ts handedChain, the same bound).
  const written = chains.filter(chain => now - chain.mtimeMs < HANDED_MS)
  const found: Resting[] = []
  for (const [session, row] of rows) {
    if (row.role !== 'worker' || !row.name || !row.tty || !row.pid || resident.has(row.tty)) continue
    const record = hostRecordOf(await readOr($, `${row.config || await configDir($)}/sessions/${row.pid}.json`))
    if (!record?.sessionId || sessionKey(record.sessionId) !== `sessions/${session}` || record.since === undefined || record.status === 'busy' || now - record.since < idleMs) continue
    const wait = parseWaitRecord(await readOr($, `${store}/${waitKey(session)}`))
    const waiting = wait?.waiting ?? null
    if (record.status !== 'idle' && waiting !== 'waiting' && waiting !== 'delivered') continue
    if (waiting === 'operator' || (waiting !== null && (untilOf(wait?.blocks ?? '') ?? waitDeadline(wait?.blocks ?? '') ?? 0) > now)) continue
    const owner = chainOwnerTty(chains, row.tty, tty => orchestrators.has(tty))
    const held = owner === null ? undefined : orchestrators.get(owner)
    // Named by a chain just written whose orchestrator has no row yet: held, so nothing of it is judged.
    if (held === undefined && chainOwnerTty(written, row.tty) !== null) continue
    found.push({ session, name: row.name.replace(REFERENCED, '').trim(), tty: row.tty, since: record.since, waiting, orchestrator: held ? { session: held.session, name: held.name } : null,
      delivered: waiting === 'delivered' && wait?.delivered_head ? { head: wait.delivered_head, unanswered: wait.unanswered ?? null } : null })
  }
  return found
}

// Whether this rest of the session is still to be acted on for `mark`, the instant it began and who it goes to (its
// orchestrator's session, else the operator): claimed by writing the mark under the file's lock. Another instant, or
// another to go to (a successor, or nobody left), is not claimed yet.
async function claim($: Held, path: string, mark: string): Promise<boolean> {
  const io = storeIo($)
  return withLockOver(io, path, async () => {
    if ((await io.read(path))?.trim() === mark) return false
    await writeAtomicOver(io, path, `${mark}\n`)
    return true
  })
}

// The claims of a reading that did not tell, given back: acted on again at the next one.
async function giveBack($: Held, claims: readonly string[]): Promise<void> {
  if (claims.length === 0) return
  const done = await $.process.run(['rm', '-f', ...claims], { timeoutMs: 5000 }).catch(() => null)
  if (done?.exitCode !== 0) await logLine($, 'resting', `claims not given back: ${claims.join(', ')}`)
}

/*
 * Closes a worker this orchestrator holds that is done with a merged pull request: its wait `delivered`, a pull request
 * of its own read merged (one its line names, or the head it delivered), none of its own still open, and the close's
 * facts allow it. Its other rows are released. The line that says it, or null: it stays, told as any resting one.
 */
async function closeMerged($: Held, one: Resting, self: string): Promise<string | null> {
  if (one.waiting !== 'delivered' || one.orchestrator === null) return null
  const prompts = `${await stateDir($)}/prompts`
  const files = (await entriesOf($, prompts)).map(entry => entry.name)
  // A review session is closed at its verdict (review-close.ts), which puts its cost on a row.
  if (await readingOfAgent(one.name, prompts, files, path => presentText($, path)) !== null) return null
  const records = await recordsOf($, self, orchestrationOf(one.orchestrator.name))
  const file = await readPrFile($)
  const states = new Map((file?.prs ?? []).map(pr => [prKey(pr.repo, pr.pr), pr.state]))
  const delivered = (file?.prs ?? []).filter(pr => pr.sha === one.delivered?.head).map(pr => pr.state)
  // Every line it worked, whatever its status.
  const named = records.flatMap(record => record.lines).filter(line => everyAgentOf(line).includes(one.name)).map(line => states.get(prKey(line.repo, line.pr)))
  const own = [...named, ...delivered]
  // One the file does not hold is not known to have ended: it keeps the worker.
  if (!own.includes('MERGED') || own.some(state => state !== 'MERGED' && state !== 'CLOSED')) return null
  const target: ToClose = { agent: one.name, tty: one.tty, session: one.session, cost: await costRowOf($, one.name, records) }
  if ((await closeFacts($, target)).kind !== 'close') return null
  const rows = await releasableRows($, one.name, records)
  const done = await closeAgent($, target)
  if (!done.closed) {
    await logLine($, 'resting', `${one.name} not closed on its merged pull request: ${done.why ?? 'no reason given'}`)
    return null
  }
  const { released, failed } = await releaseRows($, one.name, rows)
  const said = [released.length > 0 ? releasedText(released.map(rowName)) : null, failed, done.why].filter((part): part is string => part !== null)
  return `[module] ${one.name} (${one.tty}, session ${one.session}) was done on a merged pull request and is closed (resumable within the hour)${said.map(part => `; ${part}`).join('')}.`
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

// The lines of closes whose prompt was not taken, by session: the worker they name is gone, so no later reading says them.
const unsaid = new Map<string, string[]>()

/** One reading, and how long until the next. One that fails or whose line is dropped gives its claims back. */
export async function restingTick($: Held, now: number = Date.now()): Promise<number> {
  const self = await $.session.id()
  if (await standingDown($, self, () => sessionNameOf($, self))) return RESTING_TICK_MS
  const store = await storeOf($)
  const pid = parseSessionRow(await readOr($, `${store}/${sessionKey(self)}`))?.pid
  if (pid && hostRecordOf(await readOr($, `${await configDir($)}/sessions/${pid}.json`))?.status === 'busy') return RESTING_RETRY_MS
  const claims: string[] = []
  const told: { one: Resting; line: string }[] = []
  const closedLines: string[] = [...unsaid.get(self) ?? []]
  const said = (one: Resting, what: string) => logLine($, 'resting', `${one.name} on ${one.tty} (session ${one.session}) ${what}`)
  try {
    for (const one of await restingSessions($, now)) {
      if (one.orchestrator !== null && one.orchestrator.session !== self) continue
      // Judged at every reading, claimed or not: its pull request may be merged long after the rest was told.
      const closed = await closeMerged($, one, self).catch(async err => { await said(one, `not judged for a merged close: ${messageOf(err)}`); return null })
      if (closed !== null) {
        closedLines.push(closed)
        await said(one, 'closed')
        continue
      }
      const path = `${store}/${restedKey(one.session)}`
      if (!await claim($, path, `${one.since} ${one.orchestrator?.session ?? 'operator'}`)) continue
      claims.push(path)
      const line = await actOn($, one, now)
      if (line !== null) told.push({ one, line })
      else {
        claims.pop()
        await said(one, 'closed')
      }
    }
    if (told.length === 0 && closedLines.length === 0) return RESTING_TICK_MS
    const taken: unknown = await $.prompt.submit({ text: [...closedLines, ...told.map(({ line }) => line)].join('\n') })
    if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the line: ${String(taken.drop)}`)
  } catch (err) {
    if (closedLines.length > 0) unsaid.set(self, closedLines)
    await giveBack($, claims)
    throw err
  }
  unsaid.delete(self)
  for (const { one, line } of told) {
    await said(one, one.orchestrator === null ? 'told to the operator' : 'told to its orchestrator')
    if (one.orchestrator === null) await push($, line)
  }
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
    if (role !== 'orchestrator' && role !== 'coordinator') return
    arm($, memory, sessionId, RESTING_TICK_MS)
    await logLine($, 'resting', `armed for session ${sessionId}, next reading due ${new Date(Date.now() + RESTING_TICK_MS).toISOString()}`)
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
