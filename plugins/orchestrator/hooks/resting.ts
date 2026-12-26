// hooks/resting.ts
// The launched sessions of this machine that are not working (restingSessions), and what the module does with each: by
// code, with no brief, row or pull request needed. A launched session ends itself: REST_MS after a turn that left nothing
// of its own running, its own module runs the host's exit, whatever the session that holds it is doing; its cost is on
// its row, and a line left for that session, given with its next prompt, says since when, what its checkout holds and how
// it is resumed. Every RESTING_TICK_MS each orchestrator, the coordinator and a session of no role that launched sessions
// read the machine: a worker of its own done on a merged pull request, with none of its own still open, is closed, its
// other rows released and said; one its own module did not end, still at rest CLOSE_MS, is closed by the launcher's
// close. A reading that cannot be made whole judges nothing. The same beat tells an orchestrator the rows whose date has
// come (row-due.ts).
import { chainPath, chainTtyOf, parseChain } from '../core/chain-entries.ts'
import { ROUND_DIR } from '../core/orchestration.ts'
import { everyAgentOf, prKey, untilOf } from '../core/pr-ledger.ts'
import { isTemporary } from '../core/store-io.ts'
import { checkoutWork, closeAgent, closeFacts, cwdOf, workText, writeCost, type ToClose } from './close-agent.ts'
import { keepClosed } from './closed-delivery.ts'
import { endedAnswer, endedNamed, forgetEnded, keepEnded, resumeText } from './ended-rest.ts'
import { beatReload, newsPath, type Ticking } from './guards.ts'
import { messageOf, type Host, type On } from './host.ts'
import { costRowOf, HANDED_MS, releasableRows, releaseRows, rowName } from './ledger.ts'
import { CHILD_CWD, configDir, dataDir, logLine, stateDir, writeAtomic } from './module-io.ts'
import { monthFile, opQuestionsOf, previousMonth } from './op-question-format.ts'
import { readPrFile } from './pr-file.ts'
import { parseAsked } from './question.ts'
import { releasedText } from './ready-agent.ts'
import { dueRowsTick, hostBusy } from './row-due.ts'
import { chainOwnerTty } from './relay.ts'
import { readingOfAgent } from './review-close.ts'
import { hostRecordOf } from './session-name.ts'
import { hostTasks, orchestrationOf, waitDeadline } from './stop-gate.ts'
import { standingDown } from './succession-standing.ts'
import { leaveMessage } from './todo.ts'
import { isStale, livePids, livePidsArgv, parseSessionRow, parseWaitRecord, REFERENCED, sessionKey, sessionNameOf, sessionRole, storeOf, waitKey, type ProcessTable, type SessionRow, type WaitRecord } from './supervision.ts'
import { entriesOf, listedText, presentText, readOr, wholeRecords } from './unattended.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool'>
type Reads = Host<'env' | 'fs' | 'process'>
// The beat's own nouns: the reading's, and those of the reload it asks.
type Beating = Held & Ticking

/** How long a launched session rests, nothing of its own running, before it ends itself. */
export const REST_MS = 10 * 60_000
export const RESTING_TICK_MS = 5 * 60_000
/** How long one rests before a supervising session closes it: its own module did not end it. */
export const CLOSE_MS = 3 * REST_MS
/** A session in a turn of its own, a reading that failed, or one whose line waits for its holder's rest, is read again this soon. */
export const RESTING_RETRY_MS = 60_000

/** A launched session that is not working: since when, what its wait file says, and the live orchestrator whose chain names it. */
export type Resting = {
  session: string; name: string; tty: string; since: number; waiting: NonNullable<WaitRecord['waiting']> | null
  /** What its wait says it waits for. */
  blocks: string | null
  /** A chain names its tty, and its window when it runs in one: the launcher made it. */
  chained: boolean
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
// it cannot read for an empty one, and an orchestrator left out would make its sessions look held by nobody. `sat` is
// given the ttys a session is proved to sit on: a row whose pid the listing shows running. A listing that failed keeps
// every row and proves none, and a row with no pid is kept on its age alone.
async function liveRows($: Reads, now: number, sat?: Set<string>): Promise<[string, SessionRow][]> {
  const dir = `${await storeOf($)}/sessions`
  const rows: [string, SessionRow][] = []
  for (const entry of await entriesOf($, dir)) {
    if (entry.kind !== 'file' || isTemporary(entry.name)) continue
    const row = parseSessionRow(await listedText($, `${dir}/${entry.name}`))
    if (row) rows.push([entry.name, row])
  }
  const argv = livePidsArgv(rows.map(([, row]) => String(row.pid ?? '')))
  const alive = argv ? livePids(await $.process.run(argv, { timeoutMs: 5000, cwd: CHILD_CWD }).catch(() => null)) : null
  const live = rows.filter(([, row]) => !isStale(row, now, alive)).map(([session, row]): [string, SessionRow] => [session, row.tty ? row : { ...row, ...ttyListed(alive, row.pid) }])
  if (alive !== null) for (const [, row] of live) if (row.pid && row.tty) sat?.add(row.tty)
  return live
}

// The tty of a row that holds none: its pid's on the listing. A row written when its session's walk did not finish
// holds the pid of the host's record and no tty (supervision.ts writeOwnRow), and a row with no tty is read by nothing.
function ttyListed(alive: ProcessTable | null, pid: SessionRow['pid']): { tty?: string } {
  const tty = pid ? alive?.get(String(pid))?.tty : null
  return tty && /^[\w/]+$/.test(tty) ? { tty: `/dev/${tty}` } : {}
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
 * The sessions with a question between them and the operator: one they asked him with `ask`, still open (the round), or
 * one he typed in their tab, still unanswered (op-question-format.ts). His to settle, whatever their wait file says: a
 * session of no role declares no wait. Throws when either cannot be read.
 */
async function withOperator($: Reads, now: number): Promise<Set<string>> {
  const data = await dataDir($)
  const held = new Set<string>()
  for (const entry of await entriesOf($, `${data}/${ROUND_DIR}`)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json') || isTemporary(entry.name)) continue
    // One answered and archived since the listing is there no more.
    const asked = parseAsked(await presentText($, `${data}/${ROUND_DIR}/${entry.name}`))
    if (asked?.status === 'open' && asked.sender.session !== '') held.add(sessionKey(asked.sender.session))
  }
  const at = new Date(now).toISOString()
  for (const path of [monthFile(data, at), monthFile(data, previousMonth(at))]) {
    for (const question of opQuestionsOf(await presentText($, path))) if (question.status === 'open') held.add(sessionKey(question.session))
  }
  return held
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
 * out: one that waits on the operator (its wait file, or a question between them still open: `withOperator`), one whose wait carries a date still to come (`until <instant>`, or a status
 * line's deadline) unless `dated` asks for it, one spawned resident, and one a succession is handing over. Throws when
 * the rows or the chains cannot be read whole.
 */
export async function restingSessions($: Reads, now: number, idleMs: number = REST_MS, dated = false, left?: Map<string, string>): Promise<Resting[]> {
  const sat = new Set<string>()
  const rows = await liveRows($, now, sat)
  const chains = await chainsOf($)
  const resident = new Set(chains.flatMap(chain => parseChain(chain.text).filter(entry => entry.resident).map(entry => entry.tty)))
  const orchestrators = new Map<string, { session: string; name: string; at: string }>()
  for (const [session, row] of rows) {
    if (row.role !== 'orchestrator' || !row.name || !row.tty || (orchestrators.get(row.tty)?.at ?? '') > row.updated_at) continue
    orchestrators.set(row.tty, { session, name: row.name, at: row.updated_at })
  }
  const launched = launchedBy(rows, chains)
  const store = await storeOf($)
  const asking = await withOperator($, now)
  // `spawn --successor` moves a chain before its successor's row is written (ledger.ts handedChain, the same bound).
  const written = chains.filter(chain => now - chain.mtimeMs < HANDED_MS)
  const found: Resting[] = []
  for (const [session, row] of rows) {
    // Why this one is left out, for the reading that asked.
    const out = (why: string): void => void left?.set(session, why)
    if ((row.role !== 'worker' && row.role !== null) || !row.name || !row.tty || !row.pid || resident.has(row.tty) || asking.has(`sessions/${session}`)) {
      out(row.role !== 'worker' && row.role !== null ? `its role is ${row.role}` : !row.name ? 'its row holds no name' : !row.tty ? 'its row holds no tty' : !row.pid ? 'its row holds no pid'
        : resident.has(row.tty) ? 'it was spawned resident' : 'a question is open between it and the operator')
      continue
    }
    const launcher = launched.get(`${tabOf(row)} ${row.tty}`)
    // A session of no role that none launched is the operator's own: never read.
    if (row.role === null && launcher === undefined) { out('of no role, and no live session of no role launched it'); continue }
    const record = hostRecordOf(await readOr($, `${row.config || await configDir($)}/sessions/${row.pid}.json`))
    if (!record?.sessionId || sessionKey(record.sessionId) !== `sessions/${session}` || record.since === undefined || record.status === 'busy') {
      out(!record?.sessionId ? `no host record of pid ${row.pid} read` : sessionKey(record.sessionId) !== `sessions/${session}` ? `the host's record of pid ${row.pid} names another session`
        : record.since === undefined ? `the host's record of pid ${row.pid} dates no state` : 'its host is in a turn')
      continue
    }
    const since = restSince(row, record.since)
    if (now - since < idleMs) { out(`at rest less than ${Math.round(idleMs / 60_000)} min`); continue }
    const wait = parseWaitRecord(await readOr($, `${store}/${waitKey(session)}`))
    const waiting = wait?.waiting ?? null
    if (record.status !== 'idle' && waiting !== 'waiting' && waiting !== 'delivered') { out('its host is not idle, and its wait is neither a delivery nor background work'); continue }
    if (waiting === 'operator' || (!dated && waiting !== null && (untilOf(wait?.blocks ?? '') ?? waitDeadline(wait?.blocks ?? '') ?? 0) > now)) {
      out(waiting === 'operator' ? 'it waits on the operator' : 'its wait carries a date still to come')
      continue
    }
    const owner = chainOwnerTty(chains, row.tty, tty => orchestrators.has(tty))
    const held = row.role === null ? launcher : (owner === null ? undefined : orchestrators.get(owner)) ?? launcher
    // Named by a chain just written whose orchestrator has no row yet: held, so nothing of it is judged. A chain a
    // session is proved to sit on is no successor's still to come: an auditor's launches write its chain, and it holds
    // nothing. A row not proved live (the listing failed, a row with no pid) proves no session there, and it stays held.
    const handed = held === undefined ? chainOwnerTty(written, row.tty, tty => !sat.has(tty)) : null
    if (handed !== null) {
      out(rows.some(([, other]) => other.tty === handed) ? `a chain just written names it, and the session on ${handed} is not proved running (the process listing failed, or its row holds no pid)`
        : 'a chain just written names it, for a successor whose row is not written yet')
      continue
    }
    // `relayed_at` null: a later turn end is not yet sent (supervision.ts), and no delivery is read until it is.
    const delivery = wait?.delivered_head && wait.relayed_at !== null ? { head: wait.delivered_head, unanswered: wait.unanswered ?? null } : null
    found.push({ session, name: row.name.replace(REFERENCED, '').trim(), tty: row.tty, since, waiting, blocks: wait?.blocks ?? null, chained: chains.some(chain => parseChain(chain.text).some(entry => entry.tty === row.tty && (tabOf(row) === null || entry.tab_id === tabOf(row)))), orchestrator: held ? { session: held.session, name: held.name } : null, ...(held !== undefined && held === launcher ? { launched: true as const } : {}),
      delivered: waiting === 'delivered' ? delivery : null, lapsed: waiting === null && wait?.last_waiting === 'delivered' ? delivery : null })
  }
  return found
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

// A rest a supervising session closes past CLOSE_MS: nothing is waited for but its work, done or not said.
const closable = (one: Resting): boolean => one.waiting === null || one.waiting === 'delivered'

// A line left for a session's next prompt (guards.ts gives it), each once: it wakes nobody.
async function leaveNews($: Held, session: string, line: string): Promise<void> {
  const path = await newsPath($, session)
  const held = (await readOr($, path)).split('\n').filter(kept => kept !== '')
  if (!held.includes(line)) await writeAtomic($, path, [...held, line].join('\n'))
}

// The rests a close was refused for, each logged once.
const refused = new Set<string>()

/*
 * Closes a session still at rest past CLOSE_MS, which its own module did not end, by the launcher's close: its facts
 * (host idle, tree clean and pushed) and the launcher's own refusals keep it open, logged once a rest. The line that
 * says it closed, or null.
 */
async function closeRested($: Held, one: Resting, now: number): Promise<string | null> {
  // As it ends itself (endOwn): a session nobody holds, or one a session of no role launched, has no row for its cost.
  const target: ToClose = { agent: one.name, tty: one.tty, session: one.session, ended: true, ...(one.orchestrator === null || one.launched ? { cost: null } : {}) }
  const cwd = await cwdOf($, one.session)
  const facts = await closeFacts($, target)
  const done = facts.kind === 'close' ? await closeAgent($, target) : { closed: false, why: facts.why }
  if (done.closed) {
    const ended = { session: one.session, name: one.name, how: 'was closed' as const, cwd: cwd ?? null, holds: 'its tree clean and pushed', since: one.since, at: new Date(now).toISOString(), holder: one.orchestrator }
    await keepEnded($, ended).catch((err: unknown) => logLine($, 'resting', `${one.name} closed at rest, its record not kept: ${messageOf(err)}`))
    return `[module] ${one.name} (session ${one.session}) rested ${Math.floor((now - one.since) / 60_000)} min and is closed; ${resumeText(ended)}.${done.why === null ? '' : ` (${done.why})`}`
  }
  const mark = `${one.session} ${one.since}`
  if (!refused.has(mark)) await logLine($, 'resting', `${one.name} on ${one.tty} (session ${one.session}) at rest past the bound not closed: ${done.why ?? 'no reason given'}`)
  refused.add(mark)
  return null
}

// The lines of closes whose prompt was not taken, by session: the worker they name is gone, so no later reading says them.
const unsaid = new Map<string, string[]>()

/** One reading, and how long until the next. One that fails or whose line is dropped keeps its lines for the next. */
export async function restingTick($: Held, now: number = Date.now()): Promise<number> {
  const self = await $.session.id()
  if (await standingDown($, self, () => sessionNameOf($, self))) return RESTING_TICK_MS
  const store = await storeOf($)
  const me = parseSessionRow(await readOr($, `${store}/${sessionKey(self)}`))
  // A holder in a turn closes all the same: only a line that is a prompt of the module's waits for its rest.
  const busy = Boolean(me?.pid && await hostBusy($, me.pid))
  // A session of no role is read what it launched, and nothing else of the machine.
  const mineOnly = me !== null && me.role === null
  const closedLines: string[] = [...unsaid.get(self) ?? []]
  const said = (one: Resting, what: string) => logLine($, 'resting', `${one.name} on ${one.tty} (session ${one.session}) ${what}`)
  try {
    for (const one of await restingSessions($, now)) {
      if (one.orchestrator?.session !== self && (mineOnly || one.orchestrator !== null)) continue
      const closed = one.launched ? null : await closeMerged($, one, self).catch(async err => { await said(one, `not judged for a merged close: ${messageOf(err)}`); return null })
      if (closed !== null) {
        closedLines.push(closed)
        await said(one, 'closed')
        continue
      }
      // One nobody holds that no chain names was launched by nobody: the operator's own, whatever its name.
      if (!closable(one) || now - one.since < CLOSE_MS || (one.orchestrator === null && !one.chained)) continue
      const line = await closeRested($, one, now)
      if (line === null) continue
      await said(one, 'closed past the bound')
      // Its own is said with its next prompt; one nobody holds is said to nobody.
      if (one.orchestrator !== null) await leaveNews($, self, line)
    }
    if (closedLines.length === 0) return RESTING_TICK_MS
    if (busy) {
      unsaid.set(self, closedLines)
      return RESTING_RETRY_MS
    }
    const taken: unknown = await $.prompt.submit({ text: closedLines.join('\n') })
    if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the line: ${String(taken.drop)}`)
  } catch (err) {
    if (closedLines.length > 0) unsaid.set(self, closedLines)
    throw err
  }
  unsaid.delete(self)
  return RESTING_TICK_MS
}

// ---- a launched session's own rest ----

type Ending = Held & Host<'command' | 'state'>

// What this session's last stop listed still running, kept in the session's state: a reload of the module starts its
// own variables over, and a session is reloaded at its turn's end as often as not (seen 2026-12-24: a session reloaded
// right after its turn's end, nothing of its own running, stayed open past its ten minutes).
const IN_FLIGHT = { plugin: 'orchestrator', key: 'restInFlight' } as const

/** What the state holds of the last stop: the list it gave, null for none known. */
export const inFlightOf = (value: unknown): readonly string[] | null => (Array.isArray(value) && value.every(one => typeof one === 'string') ? value : null)

/**
 * What this session's own rest asks at `now`: `ends`, launched and at rest REST_MS with nothing of its own running (`inFlight`,
 * what its last stop listed still running) and no question between it and the operator; `busy`, in a turn, whose end
 * reads again; else `kept`, read again later, with what keeps it. A stop that listed nothing known (null: no stop seen since the session
 * started, or the turn was interrupted) keeps it until the next turn's end says. A wait's date holds nothing by itself: with nothing
 * running, what it waits for is another session's to bring.
 */
export async function ownRest($: Reads & Host<'session'>, inFlight: readonly string[] | null, now: number): Promise<{ kind: 'ends'; one: Resting } | { kind: 'busy' } | { kind: 'kept'; why: string }> {
  const self = await $.session.id()
  const left = new Map<string, string>()
  const one = (await restingSessions($, now, REST_MS, true, left)).find(found => found.session === self)
  if (one === undefined) {
    const me = parseSessionRow(await readOr($, `${await storeOf($)}/${sessionKey(self)}`))
    return me?.pid && await hostBusy($, me.pid) ? { kind: 'busy' } : { kind: 'kept', why: left.get(self) ?? 'no live row of its session' }
  }
  if (inFlight === null) return { kind: 'kept', why: 'what its last stop left running is not known' }
  return inFlight.length > 0 ? { kind: 'kept', why: `still running at its last stop: ${inFlight.join(', ').slice(0, 200)}` } : { kind: 'ends', one }
}

/*
 * Ends this session at rest: its cost on its row, its recorded delivery kept as closed, a line for the session that holds
 * it (its last status, what its checkout holds that no remote has, how it is resumed), then the host's own exit. A dirty
 * tree refuses nothing: its checkout stays, and the sweep deletes none that holds work. A cost that fails is said in the
 * line. False, and no exit, when a turn started meanwhile or its line could not be left: it is read again.
 */
export async function endOwn($: Ending, one: Resting, now: number): Promise<boolean> {
  const holder = one.orchestrator
  const rested = Math.floor((now - one.since) / 60_000)
  try {
    // A session of no role has no row; a worker with none found has none to write.
    const unwritten = holder === null || one.launched ? null : await (async () => {
      const cost = await costRowOf($, one.name, await wholeRecords($, one.session, orchestrationOf(holder.name)), one.session)
      return cost === undefined ? null : writeCost($, cost, one.session)
    })().catch((err: unknown) => `its cost not recorded: ${messageOf(err)}`)
    const cwd = await cwdOf($, one.session)
    const work = cwd === undefined ? null : await checkoutWork($, cwd)
    // What came in while the cost and the checkout were read is a turn: its end reads the rest anew.
    const me = parseSessionRow(await readOr($, `${await storeOf($)}/${sessionKey(one.session)}`))
    if (!me?.pid || await hostBusy($, me.pid)) return false
    const holds = work === null ? 'its checkout unread' : work.dirty === 0 && work.ahead === 0 ? 'its tree clean and pushed' : `its checkout holds ${workText(work)}`
    // Kept for whoever writes to it next: the line below is read once.
    const ended = { session: one.session, name: one.name, how: 'ended itself' as const, cwd: cwd ?? null, holds, since: one.since, at: new Date(now).toISOString(), holder }
    await keepEnded($, ended).catch((err: unknown) => logLine($, 'resting', `${one.name} ends itself at rest, its record not kept: ${messageOf(err)}`))
    if (holder !== null) {
      const status = one.waiting === null ? 'no status line' : `${one.waiting}${one.blocks === null || one.blocks === one.waiting ? '' : `: ${one.blocks.slice(0, 200)}`}`
      // A delivery recorded stands as one closed on it does (closed-delivery.ts): its pull request is attended while it is resumed.
      const delivery = one.delivered ?? one.lapsed
      const orchestration = orchestrationOf(holder.name)
      if (delivery !== null && orchestration !== null) await keepClosed($, { session: one.session, agent: one.name, orchestration, ...delivery, at: new Date(now).toISOString() })
      await leaveNews($, holder.session, `[module] ${one.name} (session ${one.session}) rested ${rested} min with nothing of its own running (${status}) and ended itself, ${holds}; ${resumeText(ended)}.${unwritten === null ? '' : ` (${unwritten})`}`)
    }
  } catch (err) {
    await logLine($, 'resting', `${one.name} on ${one.tty} (session ${one.session}) at rest does not end itself, its line not left: ${messageOf(err)}`)
    return false
  }
  await logLine($, 'resting', `${one.name} on ${one.tty} (session ${one.session}) ends itself after ${rested} min at rest, ${holder === null ? 'no live session holds it' : `said to ${holder.name}`}`)
  // Queued by the host until the session is idle: it is.
  $.command.run({ command: 'exit' }).catch((err: unknown) => logLine($, 'resting', `exit at rest failed: ${messageOf(err)}`))
  return true
}

/** A launched session's own reading: the one timer armed, and what kept the session open that its log already says. */
type Own = { armed: object | null; said: Set<string> }

// One timer: a reading that keeps the session arms the next, a turn's end arms it anew.
function armOwn($: Ending, own: Own): void {
  const mine = {}
  own.armed = mine
  $.clock.after(REST_MS, async () => {
    if (own.armed !== mine) return
    own.armed = null
    try {
      const now = Date.now()
      const due = await ownRest($, inFlightOf((await $.state.get(IN_FLIGHT))?.value), now)
      // Each reason once a rest: a session kept open with no line was understood only by reading its machine.
      if (due.kind === 'kept' && !own.said.has(due.why)) {
        own.said.add(due.why)
        await logLine($, 'resting', `session ${await $.session.id()} at rest is kept open, read again every ${REST_MS / 60_000} min: ${due.why}`)
      }
      if (due.kind === 'kept' || (due.kind === 'ends' && !await endOwn($, due.one, now))) armOwn($, own)
    } catch (err) {
      await logLine($, 'resting', `own rest not read: ${messageOf(err)}`)
      armOwn($, own)
    }
  })
}

// Armed in a session the launcher spawned that is a worker's or of no role: no other ends itself.
async function armLaunched($: Ending, own: Own): Promise<void> {
  try {
    if (!await $.env.get('ORCHESTRATOR_SPAWNED')) return
    const role = await sessionRole($, await $.session.id())
    if (role !== null && role !== 'worker') return
    own.said.clear()
    armOwn($, own)
  } catch (err) {
    await logLine($, 'resting', `own rest not armed: ${messageOf(err)}`)
  }
}

// The lines a tool's answer already carries for the model.
const contextOf = (out: object): string[] => {
  const context = (out as { context?: unknown }).context
  return Array.isArray(context) ? context.filter((line): line is string => typeof line === 'string') : []
}

/**
 * What completes a send's answer: the send was not delivered (the tool's `success: false`, or an error) and its recipient
 * names a session that ended at rest. Null otherwise. Logged, each: how often a session ended at rest is written to.
 */
export async function sentToEnded($: Host<'plugin' | 'env' | 'fs' | 'process' | 'session'>, to: string, out: unknown, now: number): Promise<string | null> {
  if (typeof out !== 'object' || out === null) return null
  const answer = out as { result?: unknown; isError?: unknown }
  const refused = answer.isError === true || (typeof answer.result === 'object' && answer.result !== null && (answer.result as { success?: unknown }).success === false)
  // A recipient is spelled by its name, with its reference when two sessions carry it.
  const name = to.replace(/ \[[^\]]+\]$/, '').trim()
  if (!refused || name === '') return null
  const self = await $.session.id()
  const one = await endedNamed($, name, now, self)
  if (one === null) return null
  await logLine($, 'resting', `a message sent to ${one.name} (session ${one.session}), which ${one.how} at rest: its sender is told how it is taken back`)
  // Another session's, while that session lives; rows that cannot be read leave it that session's.
  const holder = one.holder
  const held = holder !== null && holder.session !== self
    && await liveRows($, now).then(rows => rows.some(([session]) => `sessions/${session}` === sessionKey(holder.session)), () => true)
  return endedAnswer(one, now, held)
}

/**
 * What completes a send the host refused because nobody of that name is reachable, to a coordinator on another machine:
 * the message is left for it (todo.ts leaveMessage), or why it could not be. Null for any other answer.
 */
export async function sentToCoordinator($: Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'tool'>, to: string, message: unknown, out: unknown): Promise<string | null> {
  const result = typeof out === 'object' && out !== null ? (out as { result?: { success?: unknown; message?: unknown } }).result : undefined
  if (result?.success !== false || !String(result.message).startsWith('No agent named') || typeof message !== 'string') return null
  const left = await leaveMessage($, to, message)
  if (left === undefined) return null
  if (left !== null) return `[module] ${to} is on another machine, and ${left}.`
  await logLine($, 'resting', `a message for ${to}, on another machine, left for the pull of its machine`)
  return `[module] ${to} is on another machine: your message is left for it, and its machine takes it at its next reading, within a minute while it runs. Do not send it again.`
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

export function register(on: On<Beating & Host<'state'>>, now: () => number = Date.now): void {
  const memory: Arming = { armed: null }
  const own: Own = { armed: null, said: new Set() }
  // What the stop lists still running is the turn's: a turn that starts forgets the last one's.
  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) await $.state.set(IN_FLIGHT, null)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resting', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('classic.Stop', {}, async ($, e, next) => {
    await $.state.set(IN_FLIGHT, hostTasks(e.background_tasks, e.session_crons))
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resting', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  /*
   * A message sent to a name nobody carries: when a session of that name ended at rest, the host's answer is completed with
   * what happened to it and how it is taken back. The answer itself is the host's, untouched.
   */
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const out = await next(e)
    if (e.agentId) return out
    try {
      const to = String(e['to'] ?? '')
      const said = await sentToEnded($, to, out, now()) ?? await sentToCoordinator($, to, e['message'], out)
      if (said !== null && typeof out === 'object' && out !== null) return { ...out, context: [...contextOf(out), said] }
    } catch (err) {
      await logLine($, 'resting', `a send refused by the host not completed: ${messageOf(err)}`)
    }
    return out
  }).catch(async ($, e, next) => {
    await logLine($, 'resting', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('session.start', {}, async ($, e, next) => {
    // A session that ended at rest and runs again: its record is no more.
    try {
      const sessionId = await $.session.id()
      if (await forgetEnded($, sessionId)) await logLine($, 'resting', `session ${sessionId} ended at rest is taken back`)
    } catch (err) {
      await logLine($, 'resting', `the record of a rest ended not removed: ${messageOf(err)}`)
    }
    await armSupervisor($, memory)
    await armLaunched($, own)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resting', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId) {
      await armSupervisor($, memory)
      await armLaunched($, own)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resting', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
