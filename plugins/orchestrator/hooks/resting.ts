// hooks/resting.ts
// The launched sessions of this machine that are not working (restingSessions), and what the module does with each: by
// code, with no brief, row or pull request needed. Read every RESTING_TICK_MS by each orchestrator and the coordinator.
// One of an orchestrator's own chain is told to it, which sends its next step or closes it; one done on a merged pull
// request, with none of its own still open, is closed instead, its other rows released and said. One no live orchestrator
// holds is closed when its last turn ended on done and the close's facts allow it (close-agent.ts), else the operator is
// told, with the command that closes it. Each rest is acted on once for the one it was told to, by whichever session
// claims it first. A reading that cannot be made whole judges nothing. The same beat tells an orchestrator the rows
// whose date has come (row-due.ts). A session of no role that launched sessions is read the same for those alone, of
// any role or none; and one told to the session that holds it, left at rest CLOSE_MS, is closed by the module.
import { chainPath, chainTtyOf, parseChain } from '../core/chain-entries.ts'
import { launcherOf } from '../core/orchestration.ts'
import { everyAgentOf, prKey, untilOf } from '../core/pr-ledger.ts'
import { isTemporary, withLockOver, writeAtomicOver } from '../core/store-io.ts'
import { closeAgent, closeFacts, type ToClose } from './close-agent.ts'
import { beatReload, type Ticking } from './guards.ts'
import { messageOf, type Host, type On } from './host.ts'
import { costRowOf, HANDED_MS, releasableRows, releaseRows, rowName } from './ledger.ts'
import { CHILD_CWD, configDir, dataDir, logLine, stateDir, storeIo } from './module-io.ts'
import { readPrFile } from './pr-file.ts'
import { releasedText } from './ready-agent.ts'
import { dueRowsTick, hostBusy } from './row-due.ts'
import { chainOwnerTty } from './relay.ts'
import { readingOfAgent } from './review-close.ts'
import { hostRecordOf } from './session-name.ts'
import { orchestrationOf, waitDeadline } from './stop-gate.ts'
import { standingDown } from './succession-standing.ts'
import { isStale, livePids, livePidsArgv, parseSessionRow, parseWaitRecord, REFERENCED, restedKey, sessionKey, sessionNameOf, sessionRole, storeOf, waitKey, type SessionRow, type WaitRecord } from './supervision.ts'
import { entriesOf, listedText, presentText, readOr, wholeRecords } from './unattended.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool'>
type Reads = Host<'env' | 'fs' | 'process'>
// The beat's own nouns: the reading's, and those of the reload it asks.
type Beating = Held & Ticking

/** How long a session rests before it is told. */
export const IDLE_MS = 20 * 60_000
export const RESTING_TICK_MS = 5 * 60_000
/** How long a session told to the one that holds it rests before the module closes it. */
export const CLOSE_MS = 90 * 60_000
/** A session in a turn of its own, or a reading that failed, is read again this soon. */
export const RESTING_RETRY_MS = 60_000

/** A launched session that is not working: since when, what its wait file says, and the live orchestrator whose chain names it. */
export type Resting = {
  session: string; name: string; tty: string; since: number; waiting: NonNullable<WaitRecord['waiting']> | null
  orchestrator: { session: string; name: string } | null
  /** The session that holds it has no role: one that launched it. */
  launched?: true
  /** Set once its delivery is recorded (relay.ts deliveredHead): `unanswered`, the delivery's instant until its orchestrator answers it. */
  delivered: { head: string; unanswered: string | null } | null
  /** The delivery a later turn left behind: it declared no wait, so the file's wait is none and its last one `delivered`. */
  lapsed: { head: string; unanswered: string | null } | null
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
  const alive = argv ? livePids(await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)) : null
  return rows.filter(([, row]) => !isStale(row, now, alive))
}

// The window a session runs in, as a chain's entry names the tab it launched; null out of a home session.
function tabOf(row: SessionRow): string | null {
  const socket = /^tmux:(.+):%\d+$/.exec(row.chain_owner ?? '')?.[1]
  const window = /:(@\d+)\./.exec(row.tmux ?? '')?.[1]
  return socket && window ? `tmux:${socket}:${window}` : null
}

/*
 * What the live sessions of no role launched, by the window launched: the entries their own pane wrote in the chain their
 * tty names. A tty is recycled and a chain outlives its sessions, so the pane and the window are read, never the tty alone.
 */
function launchedBy(rows: readonly [string, SessionRow][], chains: readonly { name: string; text: string }[]): Map<string, { session: string; name: string }> {
  const launched = new Map<string, { session: string; name: string }>()
  for (const [session, row] of rows) {
    if (row.role !== null || !row.name || !row.tty || !row.chain_owner) continue
    for (const chain of chains) {
      if (chainTtyOf(chain.name) !== row.tty) continue
      for (const entry of parseChain(chain.text)) if (entry.owner === row.chain_owner) launched.set(`${entry.tab_id} ${entry.tty}`, { session, name: row.name })
    }
  }
  return launched
}

/*
 * Since when a session rests: the end of its last turn as its own row holds it, when the host dates its idle state
 * later. The host dates it anew with no turn run (it compacts an idle session), which would start the rest again:
 * told twice, and closed that much later. A row in a turn, or with no instant, leaves the host's.
 */
export function restSince(row: Pick<SessionRow, 'busy' | 'updated_at'>, hostSince: number): number {
  const ended = row.busy ? NaN : Date.parse(row.updated_at)
  return Number.isFinite(ended) && ended < hostSince ? ended : hostSince
}

/*
 * The launched sessions (role worker, or of no role and launched by a live session of none) of this machine that have not been working for `idleMs`: its host idle, or in no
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
  const launched = launchedBy(rows, chains)
  const store = await storeOf($)
  // `spawn --successor` moves a chain before its successor's row is written (ledger.ts handedChain, the same bound).
  const written = chains.filter(chain => now - chain.mtimeMs < HANDED_MS)
  const found: Resting[] = []
  for (const [session, row] of rows) {
    if ((row.role !== 'worker' && row.role !== null) || !row.name || !row.tty || !row.pid || resident.has(row.tty)) continue
    const launcher = launched.get(`${tabOf(row)} ${row.tty}`)
    // A session of no role that none launched is the operator's own: never read.
    if (row.role === null && launcher === undefined) continue
    const record = hostRecordOf(await readOr($, `${row.config || await configDir($)}/sessions/${row.pid}.json`))
    if (!record?.sessionId || sessionKey(record.sessionId) !== `sessions/${session}` || record.since === undefined || record.status === 'busy') continue
    const since = restSince(row, record.since)
    if (now - since < idleMs) continue
    const wait = parseWaitRecord(await readOr($, `${store}/${waitKey(session)}`))
    const waiting = wait?.waiting ?? null
    if (record.status !== 'idle' && waiting !== 'waiting' && waiting !== 'delivered') continue
    if (waiting === 'operator' || (waiting !== null && (untilOf(wait?.blocks ?? '') ?? waitDeadline(wait?.blocks ?? '') ?? 0) > now)) continue
    const owner = chainOwnerTty(chains, row.tty, tty => orchestrators.has(tty))
    const held = row.role === null ? launcher : (owner === null ? undefined : orchestrators.get(owner)) ?? launcher
    // Named by a chain just written whose orchestrator has no row yet: held, so nothing of it is judged.
    if (held === undefined && chainOwnerTty(written, row.tty) !== null) continue
    // `relayed_at` null: a later turn end is not yet sent (supervision.ts), and no delivery is read until it is.
    const delivery = wait?.delivered_head && wait.relayed_at !== null ? { head: wait.delivered_head, unanswered: wait.unanswered ?? null } : null
    found.push({ session, name: row.name.replace(REFERENCED, '').trim(), tty: row.tty, since, waiting, orchestrator: held ? { session: held.session, name: held.name } : null, ...(held !== undefined && held === launcher ? { launched: true as const } : {}),
      delivered: waiting === 'delivered' ? delivery : null, lapsed: waiting === null && wait?.last_waiting === 'delivered' ? delivery : null })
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
  const done = await $.process.run(['rm', '-f', ...claims], { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)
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
  const records = await wholeRecords($, self, orchestrationOf(one.orchestrator.name))
  const file = await readPrFile($)
  const states = new Map((file?.prs ?? []).map(pr => [prKey(pr.repo, pr.pr), pr.state]))
  const delivered = (file?.prs ?? []).filter(pr => pr.sha === one.delivered?.head).map(pr => pr.state)
  // Every line it worked, whatever its status.
  const named = records.flatMap(record => record.lines).filter(line => everyAgentOf(line).includes(one.name)).map(line => states.get(prKey(line.repo, line.pr)))
  const own = [...named, ...delivered]
  // One the file does not hold is not known to have ended: it keeps the worker.
  if (!own.includes('MERGED') || own.some(state => state !== 'MERGED' && state !== 'CLOSED')) return null
  const target: ToClose = { agent: one.name, tty: one.tty, session: one.session, cost: await costRowOf($, one.name, records, one.session) }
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

// A rest the module closes past CLOSE_MS: nothing is waited for but its work, done or not said.
const closable = (one: Resting): boolean => one.waiting === null || one.waiting === 'delivered'

/*
 * Closes a session this one holds, told and left at rest past CLOSE_MS, by the module's close: its facts (host idle, tree
 * clean and pushed) and the launcher's own refusals keep it open. `line`: what is said, null for a close to try again.
 */
async function closeRested($: Held, one: Resting, now: number): Promise<{ closed: boolean; line: string | null }> {
  const target: ToClose = { agent: one.name, tty: one.tty, session: one.session, ended: true }
  const head = `[module] ${one.name} (${one.tty}, session ${one.session}) rested ${Math.floor((now - one.since) / 60_000)} min`
  const facts = await closeFacts($, target)
  const done = facts.kind === 'close' ? await closeAgent($, target) : { closed: false, why: facts.why, ...(facts.kind === 'later' ? { later: true as const } : {}) }
  if (done.closed) return { closed: true, line: `${head} and is closed; the launcher's \`spawn --resume ${one.session}\` takes it back.${done.why === null ? '' : ` (${done.why})`}` }
  if (done.later) {
    await logLine($, 'resting', `${one.name} at rest past the bound not closed yet: ${done.why ?? 'no reason given'}`)
    return { closed: false, line: null }
  }
  return { closed: false, line: `${head} and is not closed: ${done.why ?? 'no reason given'}.` }
}

// What is told of one resting session, held by this orchestrator or by none, or null when the module closed it.
async function actOn($: Held, one: Resting, now: number): Promise<string | null> {
  const command = `bash ${launcherOf($.plugin.root)} close --tty ${one.tty} --expect-title "${one.name}"`
  const head = `[module] ${one.name} (${one.tty}, session ${one.session}) has not been working for ${Math.floor((now - one.since) / 60_000)} min`
  if (one.orchestrator !== null) return `${head} (${one.waiting ?? 'no status line'}): send it its next step, or close it with \`${command}\`.${closable(one) ? ` Left at rest, the module closes it ${CLOSE_MS / 60_000} min into its rest.` : ''}`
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
  const me = parseSessionRow(await readOr($, `${store}/${sessionKey(self)}`))
  if (me?.pid && await hostBusy($, me.pid)) return RESTING_RETRY_MS
  // A session of no role is read what it launched, and nothing else of the machine.
  const mineOnly = me !== null && me.role === null
  const claims: string[] = []
  const told: { one: Resting; line: string }[] = []
  const closedLines: string[] = [...unsaid.get(self) ?? []]
  const said = (one: Resting, what: string) => logLine($, 'resting', `${one.name} on ${one.tty} (session ${one.session}) ${what}`)
  try {
    for (const one of await restingSessions($, now)) {
      if (one.orchestrator?.session !== self && (mineOnly || one.orchestrator !== null)) continue
      // Judged at every reading, claimed or not: its pull request may be merged long after the rest was told.
      const closed = one.launched ? null : await closeMerged($, one, self).catch(async err => { await said(one, `not judged for a merged close: ${messageOf(err)}`); return null })
      if (closed !== null) {
        closedLines.push(closed)
        await said(one, 'closed')
        continue
      }
      const path = `${store}/${restedKey(one.session)}`
      const mark = `${one.since} ${one.orchestrator?.session ?? 'operator'}`
      const kept = `${mark} open`
      // Its own, told at an earlier reading and still at rest past the bound: closed, or said once what keeps it open.
      const marked = one.orchestrator !== null && closable(one) && now - one.since >= CLOSE_MS ? (await readOr($, path)).trim() : ''
      if (marked === mark || marked === kept) {
        const rested = await closeRested($, one, now)
        if (rested.closed) {
          closedLines.push(rested.line!)
          await said(one, 'closed past the bound')
        } else if (rested.line !== null && marked !== kept && await claim($, path, kept)) {
          claims.push(path)
          told.push({ one, line: rested.line })
        }
        continue
      }
      if (!await claim($, path, mark)) continue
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
    await said(one, one.orchestrator === null ? 'told to the operator' : one.launched ? 'told to the session that launched it' : 'told to its orchestrator')
    if (one.orchestrator === null) await push($, line)
  }
  return RESTING_TICK_MS
}

/** The one timer armed, and the session it was armed for. */
type Arming = { armed: { sessionId: string; timer: unknown } | null }

// Whether this session of no role launched a session that lives: the one fact that arms its reading.
async function holdsLaunched($: Reads, sessionId: string): Promise<boolean> {
  const tty = parseSessionRow(await readOr($, `${await storeOf($)}/${sessionKey(sessionId)}`))?.tty
  // No chain of its own: it launched nothing, and nothing more is read.
  if (!tty || await readOr($, chainPath(await dataDir($), tty)) === '') return false
  const rows = await liveRows($, Date.now())
  const launched = launchedBy(rows.filter(([session]) => session === sessionId), await chainsOf($))
  return rows.some(([, row]) => launched.has(`${tabOf(row)} ${row.tty}`))
}

// One timer, armed again after each reading, so a slow one never overlaps the next. `own`: a session of no role, read
// what it launched and nothing else (no row's date, no reload), and armed no more once none of those lives.
function arm($: Beating, memory: Arming, sessionId: string, delay: number, reads = true, own = false): void {
  const mine = { sessionId, timer: undefined as unknown }
  memory.armed = mine
  mine.timer = $.clock.after(delay, async () => {
    if (memory.armed !== mine) return
    let next = reads ? RESTING_RETRY_MS : RESTING_TICK_MS
    if (reads) {
      try {
        next = await restingTick($)
      } catch (err) {
        await logLine($, 'resting', messageOf(err))
      }
      // Apart from it: a resting reading that judges nothing keeps no row's date from being told.
      try {
        if (!own) await dueRowsTick($)
      } catch (err) {
        await logLine($, 'row-due', messageOf(err))
      }
    }
    // After the reading, so that a reload cuts none of it short.
    try {
      if (!own) await beatReload($)
    } catch (err) {
      await logLine($, 'resting', `reload not decided: ${messageOf(err)}`)
    }
    if (memory.armed !== mine) return
    if (own && !await holdsLaunched($, sessionId).catch(() => true)) memory.armed = null
    else arm($, memory, sessionId, next, reads, own)
  })
}

// Armed at the start too: a module reloaded under a resting orchestrator sees no turn end of its own.
async function armSupervisor($: Beating, memory: Arming): Promise<void> {
  try {
    const sessionId = await $.session.id()
    if (memory.armed?.sessionId === sessionId) return
    const role = await sessionRole($, sessionId)
    const own = role === null && await holdsLaunched($, sessionId)
    if (role !== 'orchestrator' && role !== 'coordinator' && role !== 'auditor' && !own) return
    // An auditor is read nothing and told nothing: its beat only decides the reload of the plugins.
    arm($, memory, sessionId, RESTING_TICK_MS, role !== 'auditor', own)
    await logLine($, 'resting', `armed for session ${sessionId}, next reading due ${new Date(Date.now() + RESTING_TICK_MS).toISOString()}`)
  } catch (err) {
    await logLine($, 'resting', `not armed: ${messageOf(err)}`)
  }
}

export function register(on: On<Beating>): void {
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
