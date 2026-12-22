// hooks/auditor-wake.ts
// The module's wake of a watching auditor (its watch record, stop-gate.ts, says whom it watches;
// auditor-watch.ts writes the operator's stop in it).
// In an auditor's session one timer reads the audited orchestration in this machine's files, never
// the forge: the round's questions, the store's rows and the host's records of the orchestrator and
// its agents, its dispatch records, the machines remote-machines.json names (no ssh), its launched
// sessions at rest (resting.ts). What auditor-causes.ts finds due goes as one wake, ending with the
// state of each of those sessions, and what was told is kept in the store with the session. The
// launcher's listing, read for a defect alone, is the same rule the orchestrator's own turn end
// names its defects by.
import { prStatesOf, unstaffedDefects, type LedgerLine, type PrStates, type ReadyRow, type ReleaseRead } from '../core/pr-ledger.ts'
import { readPrFile, releaseRead } from './pr-file.ts'
import { costFindings, defectFindings, idleFinding, parisDay, COST_LEVEL_DAYS, type DayFigures, openWork, parseMemory, productPass, proofFindings, questionFindings, restingFindings, toSay, wakeText, type Rest, type SessionState } from './auditor-causes.ts'
import { beatReload, readName, type Ticking } from './guards.ts'
import { readAsked } from './question.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { restingSessions, type Resting } from './resting.ts'
import { bytesOfBase64, hostRecordOf, roleOf } from './session-name.ts'
import { parseSessionName } from '../core/names.ts'
import { BIG_CONTEXT, weightedOf } from '../core/usage-cost.ts'
import { launcherOf } from '../core/orchestration.ts'
import { listing, liveNames, orchestrationOf, watchedIn, watchRecordPath } from './stop-gate.ts'
import { chainAgents, parseSessionRow, parseWaitRecord, pidsAsked, readNoted, sessionKey, sessionRole, storeOf, waitKey, watchedKey, type SessionRow } from './supervision.ts'
import { linesOf, projectRecords } from './unattended.ts'
import { CHILD_CWD, configDir, dataDir, logLine, stateDir, writeAtomic } from './module-io.ts'
import { fieldsOf, messageOf, type Host, type On } from './host.ts'

// The nouns the wake holds.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'tool' | 'ui' | 'settings'>
// The beat's own nouns: the wake's, and those of the reload it asks.
type Beating = Held & Ticking

export const WATCH_TICK_MS = 5 * 60_000
/** An auditor in a turn of its own, or a reading that failed, is read again this soon. */
export const WATCH_RETRY_MS = 60_000
const LIST_MS = 20_000
// A telemetry day file weighs 10 to 16 MB and $.fs.read refuses past 4 MiB: it is read in windows of
// this size from dd, each bounded by WINDOW_MS.
const WINDOW_BYTES = 1_048_576
const WINDOW_MS = 15_000

const read = async ($: Host<'fs'>, path: string): Promise<string> => String(await $.fs.read(path).catch(() => ''))

type Orchestrator = { sessionId: string; row: SessionRow; tty: string; config: string; rest: Rest }

// The live sessions that bear the audited orchestrator's name, two during a succession: each store
// row whose pid's host record, in the row's own configuration directory, is that session's.
async function orchestratorsOf($: Held, own: string): Promise<Orchestrator[]> {
  const dir = `${await storeOf($)}/sessions`
  const found: Orchestrator[] = []
  for (const file of await $.fs.list(dir).catch(() => [])) {
    if (file.kind !== 'file' || file.name.includes('.tmp-')) continue
    const row = parseSessionRow(await read($, `${dir}/${file.name}`))
    if (row?.role !== 'orchestrator' || orchestrationOf(row.name) !== own || !row.pid || !row.tty) continue
    const config = row.config || await configDir($)
    const record = hostRecordOf(await read($, `${config}/sessions/${row.pid}.json`))
    if (!record?.sessionId || sessionKey(record.sessionId) !== `sessions/${file.name}`) continue
    found.push({ sessionId: record.sessionId, row, tty: row.tty, config, rest: { status: record.status, since: record.since } })
  }
  return found
}

type SessionRest = Rest & { sessionId: string; name: string }

// Each orchestrator and the agents of its chain; null when one of the reads failed, since an agent
// left out could be the one at work.
async function restsOf($: Held, orchestrators: readonly Orchestrator[]): Promise<SessionRest[] | null> {
  const failed: string[] = []
  const unread = (what: string): void => { failed.push(what) }
  const rests: SessionRest[] = []
  for (const one of orchestrators) {
    const agents = await chainAgents($, one.tty, one.row.chain_owner ?? null, { config: one.config, pidsOn: pidsAsked($, unread) }, unread)
    rests.push({ ...one.rest, sessionId: one.sessionId, name: one.row.name ?? one.sessionId },
      ...agents.map(agent => ({ status: agent.status, since: agent.since, sessionId: agent.sessionId, name: agent.name ?? agent.sessionId })))
  }
  if (failed.length === 0) return rests
  await logLine($, 'auditor-wake', `rest not judged: ${failed.join('; ')}`)
  return null
}

// The launched sessions at rest that the audited orchestrator holds; none judged on a reading not whole.
async function restingOf($: Held, own: string, now: number): Promise<Resting[]> {
  try {
    return (await restingSessions($, now)).filter(one => orchestrationOf(one.orchestrator?.name) === own)
  } catch (err) {
    await logLine($, 'auditor-wake', `sessions at rest not judged: ${messageOf(err)}`)
    return []
  }
}

// Each session once, with the wait its own file declares; null when one of those files is there and unread.
async function statesOf($: Held, sessions: readonly SessionRest[], resting: readonly Resting[]): Promise<SessionState[] | null> {
  const store = await storeOf($)
  const states: SessionState[] = []
  const failed: string[] = []
  for (const session of new Map(sessions.map(one => [one.sessionId, one])).values()) {
    const path = `${store}/${waitKey(session.sessionId)}`
    const text = await readNoted($, path, what => failed.push(what))
    const wait = parseWaitRecord(text)
    if (text !== '' && wait === null) failed.push(`${path}: no wait record`)
    const rested = resting.some(one => `sessions/${one.session}` === sessionKey(session.sessionId))
    states.push({ ...session, resting: rested, waiting: wait?.waiting, blocks: wait?.blocks, waiting_since: wait?.waiting_since })
  }
  if (failed.length === 0) return states
  await logLine($, 'auditor-wake', `sessions not given: ${failed.join('; ')}`)
  return null
}

// Whether an audited orchestrator's declared wait stands on the operator, as its wait file beside its row says.
async function waitsOnOperator($: Held, orchestrators: readonly Orchestrator[]): Promise<boolean> {
  const store = await storeOf($)
  for (const one of orchestrators) {
    if (parseWaitRecord(await read($, `${store}/${waitKey(one.sessionId)}`))?.waiting === 'operator') return true
  }
  return false
}

type Records = { texts: string[]; lines: LedgerLine[]; states: PrStates; release?: ReleaseRead }

async function recordsOf($: Held, orchestrators: readonly Orchestrator[], own: string): Promise<Records> {
  const state = await dataDir($)
  const records = new Map<string, { text: string; lines: LedgerLine[] }>()
  for (const one of orchestrators) {
    for (const record of await linesOf($, await projectRecords($, state, one.sessionId, own), own)) records.set(record.path, record)
  }
  const all = [...records.values()]
  const prs = (await readPrFile($))?.prs ?? []
  const release = await releaseRead($, prs)
  return { texts: all.map(record => record.text), lines: all.flatMap(record => record.lines), states: prStatesOf(prs), ...(release === undefined ? {} : { release }) }
}

// The defect rows nobody is on, the launcher's listing read only when a row may be one; null when it is unread.
async function defectsOf($: Held, records: Records, now: number): Promise<ReadyRow[] | null> {
  if (unstaffedDefects({ ...records, live: new Set(), now }).length === 0) return []
  const listed = await $.process.run(['bash', launcherOf($.plugin.root), 'list'], { timeoutMs: LIST_MS, cwd: CHILD_CWD }).catch(() => null)
  if (listed?.exitCode === 0) return unstaffedDefects({ ...records, live: liveNames(listing(String(listed.stdout ?? ''))), now })
  await logLine($, 'auditor-wake', "defects not read: the launcher's listing unread")
  return null
}

// This machine and the remote ones the machine file names, where a fix is proved; null when unread.
async function machinesOf($: Held): Promise<string[] | null> {
  const run = await $.process.run(['hostname', '-s'], { timeoutMs: 2000, cwd: CHILD_CWD }).catch(() => null)
  const here = run?.exitCode === 0 ? String(run.stdout ?? '').trim() : ''
  const text = await read($, `${await stateDir($)}/${MACHINES_FILE}`)
  const remote = text === '' ? new Map<string, string>() : parseMachines(text)
  if (here !== '' && typeof remote !== 'string') return [here, ...remote.keys()]
  await logLine($, 'auditor-wake', `proofs not judged: ${typeof remote === 'string' ? `${MACHINES_FILE}: ${remote}` : "this machine's name unread"}`)
  return null
}

/*
 * Each line of a file of any size, in windows of WINDOW_BYTES read by dd (as bytes, base64 across the
 * process API): a window is cut only at a newline byte, so a character or a line the window ends in
 * is joined whole with its rest before it is decoded. Throws when a window is unread.
 */
async function eachLine($: Held, path: string, take: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  const size = (await $.fs.stat(path)).size
  let carry = new Uint8Array(0)
  for (let index = 0; index * WINDOW_BYTES < size; index++) {
    const { exitCode, stdout } = await $.process.run(
      ['sh', '-c', 'dd if="$1" bs="$2" skip="$3" count=1 2>/dev/null | base64', 'sh', path, String(WINDOW_BYTES), String(index)],
      { timeoutMs: WINDOW_MS, cwd: CHILD_CWD },
    )
    if (exitCode !== 0) throw new Error(`dd exited ${exitCode}`)
    const block = bytesOfBase64(String(stdout ?? ''))
    const chunk = new Uint8Array(carry.length + block.length)
    chunk.set(carry)
    chunk.set(block, carry.length)
    const end = chunk.lastIndexOf(0x0a)
    if (end < 0) {
      carry = chunk
      continue
    }
    for (const line of decoder.decode(chunk.subarray(0, end)).split('\n')) take(line)
    carry = chunk.slice(end + 1)
  }
  if (carry.length > 0) for (const line of decoder.decode(carry).split('\n')) take(line)
}

/*
 * The calls of each Paris day, `day` and the COST_LEVEL_DAYS before it, from the telemetry events of
 * this machine's host configuration directories (each holds the calls of its own
 * sessions): a call read twice is one, by its message. Null when a day file is there and unread.
 */
async function callsOf($: Held, day: string): Promise<DayFigures[] | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const configs = [...new Set([await configDir($), [home, '.claude'].join('/'), `${home}/.claude-bis`])]
  const first = parisDay(Date.parse(`${day}T12:00:00Z`), -COST_LEVEL_DAYS - 1)
  const last = parisDay(Date.parse(`${day}T12:00:00Z`), 1)
  const seen = new Set<string>()
  const figures = new Map<string, DayFigures>()
  for (const config of configs) {
    const dir = `${config}/telemetry/events`
    for (const file of await $.fs.list(dir).catch(() => [])) {
      const utc = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(file.name)?.[1]
      if (file.kind !== 'file' || utc === undefined || utc < first || utc > last) continue
      const take = (line: string): void => {
        if (!line.includes('"event":"api_call"')) return
        let event: unknown
        try {
          event = JSON.parse(line)
        } catch {
          return
        }
        const fields = fieldsOf(event)
        const cost = fields === undefined ? undefined : weightedOf(fields)
        const message = fields?.['message']
        const at = Date.parse(String(fields?.['ts']))
        if (fields === undefined || cost === undefined || typeof message !== 'string' || seen.has(message) || Number.isNaN(at)) return
        seen.add(message)
        const own = parisDay(at)
        const figure = figures.get(own) ?? { day: own, calls: 0, weighted: 0, big: 0 }
        figure.calls += 1
        figure.weighted += cost.weighted
        if (cost.context > BIG_CONTEXT) figure.big += 1
        figures.set(own, figure)
      }
      try {
        await eachLine($, `${dir}/${file.name}`, take)
      } catch (err) {
        await logLine($, 'auditor-wake', `spend not judged: ${dir}/${file.name}: ${messageOf(err)}`)
        return null
      }
    }
  }
  return [...figures.values()]
}

// The auditor's own rank after its subject (« Audit: billing 3 »), and the reference a tab shows after a name.
const RANK = / \d+$/
const SHOWN_REFERENCE = / \[[^\]\s]+\]$/

/*
 * The orchestrator an auditor with no watch record watches: the one its name says (« Audit: billing »
 * or « Audit: billing 3 » audits « Orch: billing ») when a live session bears that name, written
 * as its record once. An auditor in service since before the launcher wrote these records has none,
 * and is watched from its next reading on, with no relaunch. A record the launcher wrote, an empty
 * one too, is left as it is.
 */
async function watchedByName($: Held, path: string, tty: string, name: string | null): Promise<string | null> {
  const subject = parseSessionName((name ?? '').trim().replace(SHOWN_REFERENCE, ''))?.subject
  if (subject === undefined) return null
  for (const candidate of new Set([subject, subject.replace(RANK, '')])) {
    const audited = orchestrationOf(`Orch: ${candidate}`)
    if (audited === null || (await orchestratorsOf($, audited)).length === 0) continue
    await writeAtomic($, path, `${JSON.stringify({ tty: `/dev/${tty.split('/').pop()}`, audited, auditor: name })}\n`)
    await logLine($, 'auditor-wake', `no watch record on ${tty}: ${audited} written as the one ${name} watches, by its name`)
    return audited
  }
  return null
}

/*
 * One reading, and how long until the next. Nothing is read for a session that is no auditor or
 * watches no one, which the operator's stop makes it. An auditor in a turn of its own is read again
 * a minute later. A wake the host drops throws before anything is marked told.
 */
export async function watchTick($: Held, now: number = Date.now()): Promise<number> {
  const sessionId = await $.session.id()
  const { tty, pid, name } = await readName($, '', sessionId)
  if (tty === null || roleOf(name) !== 'auditor') return WATCH_TICK_MS
  const recordPath = watchRecordPath(await dataDir($), tty)
  const record = await read($, recordPath)
  const audited = record.trim() === '' ? await watchedByName($, recordPath, tty, name) : watchedIn(record)
  const own = orchestrationOf(audited)
  if (audited === null || own === null) return WATCH_TICK_MS
  if (pid && hostRecordOf(await read($, `${await configDir($)}/sessions/${pid}.json`))?.status === 'busy') return WATCH_RETRY_MS
  const path = `${await storeOf($)}/${watchedKey(sessionId)}`
  const memory = parseMemory(await read($, path))
  const orchestrators = await orchestratorsOf($, own)
  const waiting = await waitsOnOperator($, orchestrators)
  const findings = questionFindings(await readAsked($), audited, now, waiting)
  let seen = memory.seen
  let cost = memory.cost
  let pass = memory.pass
  let rests: SessionRest[] | null = null
  let resting: Resting[] = []
  if (orchestrators.length === 0) await logLine($, 'auditor-wake', `${audited}: no live session read here, its rest and defects not judged`)
  else {
    const records = await recordsOf($, orchestrators, own)
    rests = await restsOf($, orchestrators)
    const rest = rests === null ? null : idleFinding(rests, openWork(records.texts, records.lines, now, records.states), now, waiting)
    if (rest !== null) findings.push(rest)
    const defects = await defectsOf($, records, now)
    if (defects !== null) {
      const standing = defectFindings(defects, memory.seen, now)
      findings.push(...standing.findings)
      seen = standing.seen
    }
    const machines = await machinesOf($)
    if (machines !== null) findings.push(...proofFindings(records.texts, machines, now))
    // First in the wake: the auditor's own mission, before what the pull requests ask.
    const product = productPass(records.texts, pass, now)
    findings.unshift(...product.findings)
    pass = product.pass
    // The morning reading: the day before, once for each Paris day.
    const yesterday = parisDay(now, -1)
    if (cost !== yesterday) {
      const days = await callsOf($, yesterday)
      if (days !== null) {
        findings.push(...costFindings(days, yesterday, machines?.[0] ?? 'this machine'))
        cost = yesterday
      }
    }
    resting = await restingOf($, own, now)
    findings.push(...restingFindings(resting, now))
  }
  const { due, told } = toSay(findings, memory.told, now)
  if (due.length > 0) {
    const states = rests === null ? null : await statesOf($, rests, resting)
    const taken: unknown = await $.prompt.submit({ text: wakeText(audited, due, states, now) })
    if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the wake: ${String(taken.drop)}`)
    await logLine($, 'auditor-wake', `woken on ${due.map(finding => finding.key).join(', ')}`)
  }
  // Nothing due: said when what is found changes, not at every reading.
  const none = due.length > 0 ? undefined : findings.map(finding => finding.told ?? finding.key).join(', ')
  if (none !== undefined && none !== memory.none) {
    const each = findings.map(finding => `${finding.key} told at ${new Date(memory.told[finding.told ?? finding.key] ?? now).toISOString()}`)
    await logLine($, 'auditor-wake', `${findings.length} findings, none due${each.length === 0 ? '' : `: ${each.join(', ')}`}`)
  }
  await writeAtomic($, path, `${JSON.stringify({ told, seen, none, cost, pass })}\n`)
  return WATCH_TICK_MS
}

/** The one timer armed, and the session it was armed for. */
type Arming = { armed: { sessionId: string; timer: unknown } | null }

// One timer, armed again after each reading, so a slow one never overlaps the next.
function arm($: Beating, memory: Arming, sessionId: string, delay: number): void {
  const mine = { sessionId, timer: undefined as unknown }
  memory.armed = mine
  mine.timer = $.clock.after(delay, async () => {
    if (memory.armed !== mine) return
    let next = WATCH_RETRY_MS
    try {
      next = await watchTick($)
    } catch (err) {
      await logLine($, 'auditor-wake', messageOf(err))
    }
    // After the reading, so that a reload cuts none of it short.
    try {
      await beatReload($)
    } catch (err) {
      await logLine($, 'auditor-wake', `reload not decided: ${messageOf(err)}`)
    }
    if (memory.armed === mine) arm($, memory, sessionId, next)
  })
}

// Armed at the start too: a module reloaded under a resting auditor sees no turn end of its own.
async function armAuditor($: Beating, memory: Arming): Promise<void> {
  try {
    const sessionId = await $.session.id()
    if (memory.armed?.sessionId === sessionId || await sessionRole($, sessionId) !== 'auditor') return
    arm($, memory, sessionId, WATCH_TICK_MS)
  } catch (err) {
    await logLine($, 'auditor-wake', `not armed: ${messageOf(err)}`)
  }
}

export function register(on: On<Beating>): void {
  const memory: Arming = { armed: null }
  on('session.start', {}, async ($, e, next) => {
    await armAuditor($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'auditor-wake', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId) await armAuditor($, memory)
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'auditor-wake', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
