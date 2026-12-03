// hooks/red-tests.ts
// A light CI that failed holds whoever holds the pull request, whatever the gate reads (green checks stand over a failed
// run there): the session whose own `light_ci` run answered « tests fail », and the orchestrator of the pull request, which
// reads the failed record at its head. Its turn end is refused once (guards.ts), its operator wait is refused (wait.ts) and
// the tick tells it once per head (ledger.ts, `prWake`), until the head is replayed green, a new head is pushed, or a
// question to the operator names the failure. Seen 2026-12-02: a run failed 8 tests, the checks turned green, the pull
// request was labelled Ready and announced delivered, its failure never read.
import { prKey } from '../core/pr-ledger.ts'
import { parseReconcile, reconcilePath } from '../core/pr-reconcile.ts'
import { accepts, parsePrRecord, SCRIPTED, type PrRecord } from '../core/pr-record.ts'
import { updateOver } from '../core/store-io.ts'
import { answerText } from './audit-events.ts'
import { messageOf, type Host, type On } from './host.ts'
import { configDir, dataDir, logLine, prRecordsRoot, storeIo } from './module-io.ts'
import { readPrFile } from './pr-file.ts'
import { whoAmI } from './todo.ts'
import { readOr, type Reading } from './unattended.ts'

export const LIGHT_CI = 'mcp__github__light_ci'
const ASK = 'mcp__orchestrator__ask'

type Reads = Host<'env' | 'fs'>
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock'>

/** A failed light CI run: the pull request, the head it failed at, and the file its output is in. */
export type Red = { readonly repo: string; readonly pr: number; readonly head: string; readonly log: string }

// What a session keeps: the failures its own runs answered, those its turn end was already refused for, and the words of
// the questions it asked that name a pull request.
type Kept = { failures: Red[]; refused: string[]; asked: string[] }

export const redKey = (red: Red): string => `${prKey(red.repo, red.pr)} red-tests ${red.head}`

async function keptPath($: Reads, session: string): Promise<string> {
  return `${await dataDir($)}/red-tests/${session}.json`
}

function parseKept(text: string | undefined): Kept {
  let raw: Partial<Kept> = {}
  try {
    raw = JSON.parse(text ?? '{}') as Partial<Kept>
  } catch {
    // A file torn or absent holds nothing.
  }
  return { failures: raw.failures ?? [], refused: raw.refused ?? [], asked: raw.asked ?? [] }
}

async function keptOf($: Reads, session: string): Promise<Kept> {
  return parseKept(await readOr($, await keptPath($, session)))
}

async function keep($: Held, session: string, change: (kept: Kept) => Kept): Promise<void> {
  await updateOver(storeIo($), await keptPath($, session), current => `${JSON.stringify(change(parseKept(current)))}\n`)
}

// The tests record that decides at a head, as github's gate reads it (the later instant, on the same second the failure),
// with the path of the file it was read in.
async function latestAt($: Reads, repo: string, head: string): Promise<{ record: PrRecord; path: string } | undefined> {
  const dir = `${await prRecordsRoot($, await configDir($))}/${repo.toLowerCase()}/${head}`
  let latest: { record: PrRecord; path: string } | undefined
  for (const entry of await $.fs.list(dir).catch(() => [])) {
    if (!entry.name.startsWith(`${SCRIPTED.kind}.`) || !entry.name.endsWith('.json')) continue
    const path = `${dir}/${entry.name}`
    let record: PrRecord | undefined
    try {
      record = parsePrRecord(JSON.parse(await readOr($, path)))
    } catch {
      continue
    }
    if (record === undefined || record.head !== head) continue
    if (latest === undefined || record.at > latest.record.at || (record.at === latest.record.at && !accepts(record))) latest = { record, path }
  }
  return latest
}

// Whether a question's words carry the failure: the light CI, its pull request and its head. A question that names the pull
// request alone, a merge asked before the run, says nothing of it.
function names(words: string, red: Red): boolean {
  const name = (red.repo.split('/')[1] ?? red.repo).replace(/[.]/g, '\\.')
  return /light[ _-]?ci/i.test(words) && new RegExp(`${name}#${red.pr}(?![0-9])`, 'i').test(words) && words.includes(red.head.slice(0, 7))
}

/**
 * The failed light CI runs that still hold the session: those its own runs answered and, for an orchestrator, those recorded
 * at the head of an open pull request of its `reading`. None replayed green, left by a new head or the pull request's end,
 * or named in a question to the operator.
 */
export async function redTests($: Reads, session: string, reading: Reading | null): Promise<Red[]> {
  const kept = await keptOf($, session)
  const found = new Map(kept.failures.map(red => [redKey(red), red]))
  for (const pr of reading?.forge.values() ?? []) {
    if (pr.state !== 'OPEN' || pr.sha === '') continue
    const head = pr.sha.toLowerCase()
    const latest = await latestAt($, pr.repo, head)
    if (latest === undefined || accepts(latest.record)) continue
    // github's light CI keeps its log's path beside the record; a record with none is named itself.
    const log = (await readOr($, latest.path.replace(/\.json$/, '.output'))).trim() || latest.path
    const red = { repo: pr.repo, pr: pr.pr, head, log }
    if (!found.has(redKey(red))) found.set(redKey(red), red)
  }
  // A reading's forge holds open pull requests alone: one merged or closed is read in the machine's file.
  const ended = new Set((await readPrFile($))?.prs.filter(pr => pr.state !== 'OPEN').map(pr => prKey(pr.repo, pr.pr)))
  const held: Red[] = []
  for (const red of found.values()) {
    if (kept.asked.some(words => names(words, red)) || ended.has(prKey(red.repo, red.pr))) continue
    const forge = reading?.forge.get(prKey(red.repo, red.pr))
    if (forge !== undefined && forge.sha !== '' && forge.sha.toLowerCase() !== red.head) continue
    const read = parseReconcile(await readOr($, reconcilePath(await configDir($), red.repo, red.pr)))
    if (read !== undefined && read.head.toLowerCase() !== red.head) continue
    const latest = await latestAt($, red.repo, red.head)
    if (latest !== undefined && accepts(latest.record)) continue
    held.push(red)
  }
  return held
}

const named = (found: readonly Red[]): string =>
  found.map(red => `the light CI tests of ${prKey(red.repo, red.pr)} at ${red.head.slice(0, 7)} failed (log: ${red.log})`).join(', ')

// `asks`: whether `ask` takes this session's questions (a keeper's); a worker's it refuses.
const wayOut = (found: readonly Red[], asks: boolean): string =>
  `Read the log, then replay the light CI green at the head (${LIGHT_CI} run), push a new head, or `
  + (asks
    ? `ask the operator with \`ask\`, naming ${found.map(red => `${prKey(red.repo, red.pr)} and ${red.head.slice(0, 7)}`).join(', ')} with the light CI failure in the question.`
    : 'end your turn, with no operator wait, telling the session that launched you what explains the failure.')

/** What holds the turn's end, once per failure: what the session answers is its explanation for that turn. */
export async function redBlock($: Held, session: string, reading: Reading | null): Promise<string | null> {
  const { refused } = await keptOf($, session)
  const fresh = (await redTests($, session, reading)).filter(red => !refused.includes(redKey(red)))
  if (fresh.length === 0) return null
  const asks = await whoAmI($) !== null
  await keep($, session, kept => ({ ...kept, refused: [...kept.refused, ...fresh.map(redKey)] }))
  return `Do not end this turn: ${named(fresh)}. ${wayOut(fresh, asks)} If none applies, end your turn on what explains the failure: you are held here once.`
}

/** What refuses an operator wait; null when no failure holds. */
export async function redRefusal($: Held, reading: Reading | null): Promise<string | null> {
  const found = await redTests($, await $.session.id(), reading)
  return found.length === 0 ? null : `An operator wait cannot pass over it: ${named(found)}. ${wayOut(found, await whoAmI($) !== null)}`
}

/** The line the tick wakes the orchestrator with, once per head. */
export const redLine = (red: Red): string => `[module] ${named([red])}. ${wayOut([red], true)}`

// A failed run's answer (github's light_ci.py), its output and its record named: the record's directory is the full head.
const FAILED = /^tests fail at [0-9a-f]{7} of ([^\s#]+)#([0-9]+): [^\n]*; output ([^;\n]+); record ([^\n]+)/

export function register(on: On<Held>): void {
  on('tool.call', { tool: LIGHT_CI }, async ($, e, next) => {
    const result = await next(e)
    try {
      const [, repo, pr, log, record] = FAILED.exec(answerText(result) ?? '') ?? []
      const head = record?.split('/').at(-2) ?? ''
      if (repo !== undefined && pr !== undefined && log !== undefined && /^[0-9a-f]{40}$/.test(head)) {
        const red = { repo, pr: Number(pr), head, log }
        await keep($, await $.session.id(), kept => ({ ...kept, failures: [...kept.failures.filter(other => redKey(other) !== redKey(red)), red] }))
      }
    } catch (err) {
      await logLine($, 'red-tests', `a light CI answer not kept: ${messageOf(err)}`)
    }
    return result
  }).catch(async ($, e, next) => {
    await logLine($, 'red-tests', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // Mounted ahead of the tool's own hook, which answers without calling on: a question stored keeps its words.
  on('tool.call', { tool: ASK }, async ($, e, next) => {
    const result = await next(e)
    try {
      const words = Object.values(e).filter((value): value is string => typeof value === 'string').join('\n')
      if (!e.agentId && answerText(result) !== null && words.includes('#')) {
        await keep($, await $.session.id(), kept => ({ ...kept, asked: [...kept.asked, words] }))
      }
    } catch (err) {
      await logLine($, 'red-tests', `a question not kept: ${messageOf(err)}`)
    }
    return result
  }).catch(async ($, e, next) => {
    await logLine($, 'red-tests', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
