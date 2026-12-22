// hooks/pr-file.ts
// The machine's one pull request file: `<state>/prs.json`, every pull request the dispatch records on
// the machine name (their ledger lines), every open one of their repositories and of those the
// workspace checkouts are clones of (`prs.wanted`, the sweep's), those the rows of the operator's open requests name (requests.ts),
// and those seen merged or closed within ENDED_KEPT_MS (past it while an open request names them), with its state,
// draft, head, base and their commits, labels, mergeable and fork, beside `<state>/prs.log`, one line per change.
// It reads no CI: the module's CI is the github gate's (`pr-gate`, read by `relay.ts`). No daemon refreshes it: a reader that finds it older than PR_FILE_INTERVAL_MS refreshes
// it, under the file's lock, in one forge call for every repository (one GraphQL query), so the
// machine pays one call per interval whatever the number of orchestrators or pull requests. A call
// that fails keeps the pull requests read before and says so on the log; the next try waits a whole
// interval, never a loop: the try is written to the file before the call, and a file that cannot be
// written makes no call. A call the machine slept through is no failure and says nothing.
import { deployedAt, parseDeployState } from '../core/deploy-state.ts'
import { ledgerLines, prKey, type ReleaseRead } from '../core/pr-ledger.ts'
import { withLockOver } from '../core/store-io.ts'
import { RECORDS_DIR } from '../core/orchestration.ts'
import { messageOf, type Host } from './host.ts'
import { CHILD_CWD, dataDir, logLine, storeIo, writeAtomic } from './module-io.ts'
import {
  ENDED_KEPT_MS, filePrOf, isFresh, parsePrFile, prFilePath, prLogPath, prWantedPath, PR_FILE_VERSION, wantedRepos, type FilePr, type PrFile,
} from './pr-file-format.ts'
import { requestedPrs } from './requests.ts'

// The nouns a refresh holds.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'clock'>

/** The bound of the one forge call. */
export const PR_FILE_CALL_MS = 15_000
/** The open and the ended pull requests read per repository, and the labels per pull request. */
export const OPEN_PAGE = 100
export const ENDED_PAGE = 50
const LABELS_PAGE = 10
const HOUR_MS = 60 * 60 * 1000
/*
 * A repository still not found this long after its first « not found » is taken for deleted and never asked again. A day,
 * not an hour: the module archives the ledger line of a pull request read closed, so one the token stops seeing for a
 * while must get the chance to come back first.
 */
const GONE_AFTER_MS = 24 * HOUR_MS
/** The change log's last lines kept. */
export const LOG_KEPT = 500

const literal = (value: string): string => JSON.stringify(value)
const BASE = 'number state isDraft createdAt headRefName headRefOid baseRefName baseRefOid mergeable author{login} isCrossRepository headRepositoryOwner{login}'
const FIELDS = `${BASE} labels(first:${LABELS_PAGE}){nodes{name}}`
const ENDED = `ended:pullRequests(states:[MERGED,CLOSED],first:${ENDED_PAGE},orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${BASE}}}`

/**
 * The one query: per repository, its open pull requests (one page of OPEN_PAGE, the newest), the last
 * ones merged or closed (one page of ENDED_PAGE, for the sweep's clones) and each pull request the
 * records name, by its number; the viewer; the call's cost.
 */
export function prQuery(tracked: ReadonlyMap<string, readonly number[]>): string {
  const parts = [...tracked].map(([repo, numbers], i) => {
    const [owner = '', name = ''] = repo.split('/')
    const named = numbers.map(n => `n${n}:pullRequest(number:${n}){${FIELDS}}`).join(' ')
    return `r${i}:repository(owner:${literal(owner)},name:${literal(name)}){open:pullRequests(states:OPEN,first:${OPEN_PAGE},orderBy:{field:CREATED_AT,direction:DESC}){pageInfo{hasNextPage} nodes{${FIELDS}}} ${ENDED} ${named}}`
  })
  return `query{viewer{login} rateLimit{cost remaining} ${parts.join(' ')}}`
}

export function prQueryArgv(tracked: ReadonlyMap<string, readonly number[]>): string[] {
  return ['gh', 'api', 'graphql', '-f', `query=${prQuery(tracked)}`]
}

/**
 * What one answer read: the viewer, the pull requests kept, the repositories read and not, the repositories the forge says
 * no longer exist (`gone`: their recorded pull requests are held closed), the cost and the repositories whose open list ran past its page.
 */
export interface PrAnswer {
  readonly viewer: string
  readonly prs: FilePr[]
  readonly repos: string[]
  readonly unread: string[]
  readonly gone: string[]
  readonly cost: number | null
  readonly truncated: string[]
}

function nodePr(repo: string, node: unknown): FilePr | undefined {
  if (typeof node !== 'object' || node === null) return undefined
  const n = node as Record<string, unknown>
  const author = (n['author'] as { login?: unknown } | null | undefined)?.login
  const labels = ((n['labels'] as { nodes?: unknown } | null | undefined)?.nodes)
  return filePrOf({
    repo, pr: n['number'], state: n['state'], draft: n['isDraft'], head: n['headRefName'], sha: n['headRefOid'], base: n['baseRefName'], baseSha: n['baseRefOid'],
    author: typeof author === 'string' ? author : null, createdAt: n['createdAt'],
    labels: Array.isArray(labels) ? labels.flatMap(label => (typeof (label as { name?: unknown } | null)?.name === 'string' ? [(label as { name: string }).name] : [])) : [],
    mergeable: n['mergeable'],
    fork: n['isCrossRepository'] === true ? (n['headRepositoryOwner'] as { login?: unknown } | null | undefined)?.login ?? '?' : null,
  })
}

/*
 * What the forge answers does not exist, by its path: a repository (`r0`) or a pull request's number in one (`r0.n9`),
 * each an error typed NOT_FOUND on its own path. An error with no such path, or any other type (a refused token, a
 * network failure), names nothing gone.
 */
function goneAliases(errors: unknown): Set<string> {
  const gone = new Set<string>()
  if (!Array.isArray(errors)) return gone
  for (const error of errors) {
    const { type, path, message } = (error ?? {}) as { type?: unknown; path?: unknown; message?: unknown }
    const at = Array.isArray(path) ? path.join('.') : ''
    const what = /^r\d+$/.test(at) ? 'Repository' : /^r\d+\.n\d+$/.test(at) ? 'PullRequest' : null
    if (type === 'NOT_FOUND' && what !== null && typeof message === 'string' && message.startsWith(`Could not resolve to a ${what}`)) gone.add(at)
  }
  return gone
}

/**
 * The forge's answer to prQuery read: per repository, its open pull requests, its last ones merged or
 * closed, and those the records name, whatever their state; a repository the answer has no data for
 * is unread, unless the forge says it does not exist: gone, each of its recorded pull requests then closed.
 * Undefined when the answer is no data at all.
 */
export function parsePrAnswer(tracked: ReadonlyMap<string, readonly number[]>, stdout: string): PrAnswer | undefined {
  let value: unknown
  try {
    value = JSON.parse(stdout)
  } catch {
    return undefined
  }
  const data = (value as { data?: unknown } | null)?.data
  if (typeof data !== 'object' || data === null) return undefined
  const d = data as Record<string, unknown>
  const viewer = (d['viewer'] as { login?: unknown } | null | undefined)?.login
  if (typeof viewer !== 'string') return undefined
  const cost = (d['rateLimit'] as { cost?: unknown } | null | undefined)?.cost
  const answer: PrAnswer = { viewer, prs: [], repos: [], unread: [], gone: [], cost: typeof cost === 'number' ? cost : null, truncated: [] }
  const missing = goneAliases((value as { errors?: unknown }).errors)
  ;[...tracked].forEach(([repo, numbers], i) => {
    const r = d[`r${i}`] as Record<string, unknown> | null | undefined
    const open = r?.['open'] as { nodes?: unknown; pageInfo?: { hasNextPage?: unknown } } | undefined
    if (typeof r !== 'object' || r === null || !Array.isArray(open?.nodes)) {
      if (r === null && missing.has(`r${i}`)) {
        answer.gone.push(repo)
        for (const n of numbers) {
          const pr = filePrOf({ repo, pr: n, state: 'CLOSED' })
          if (pr !== undefined) answer.prs.push(pr)
        }
      } else answer.unread.push(repo)
      return
    }
    answer.repos.push(repo)
    if (open.pageInfo?.hasNextPage === true) answer.truncated.push(repo)
    const byNumber = new Map<number, FilePr>()
    const ended = (r['ended'] as { nodes?: unknown } | null | undefined)?.nodes
    for (const node of [...(Array.isArray(ended) ? ended : []), ...open.nodes]) {
      const pr = nodePr(repo, node)
      if (pr !== undefined) byNumber.set(pr.pr, pr)
    }
    for (const n of numbers) {
      const pr = nodePr(repo, r[`n${n}`]) ?? (missing.has(`r${i}.n${n}`) ? filePrOf({ repo, pr: n, state: 'CLOSED' }) : undefined)
      if (pr !== undefined) byNumber.set(n, pr)
    }
    answer.prs.push(...byNumber.values())
  })
  return answer
}

/** The change log's lines from `before` to `after`, at `at`, in the repositories read: none when there was no file before. */
export function changeLines(before: PrFile | undefined, after: readonly FilePr[], read: readonly string[], at: string): string[] {
  if (before === undefined) return []
  const was = new Map(before.prs.map(pr => [prKey(pr.repo, pr.pr), pr]))
  const lines: string[] = []
  const say = (pr: { repo: string; pr: number }, what: string) => lines.push(`${at} ${prKey(pr.repo, pr.pr)} ${what}`)
  const now = new Set<string>()
  for (const pr of after) {
    const key = prKey(pr.repo, pr.pr)
    now.add(key)
    const old = was.get(key)
    if (old === undefined) {
      if (pr.state === 'OPEN') say(pr, 'opened')
      continue
    }
    if (old.state !== pr.state) say(pr, pr.state === 'OPEN' ? 'reopened' : pr.state.toLowerCase())
    if (old.draft !== pr.draft) say(pr, pr.draft ? 'draft' : 'ready for review')
  }
  for (const old of before.prs) {
    if (old.state === 'OPEN' && read.includes(old.repo) && !now.has(prKey(old.repo, old.pr))) say(old, 'no longer open')
  }
  return lines
}

/** The log's text with `lines` appended, its LOG_KEPT last lines kept. */
export function withLogLines(log: string, lines: readonly string[]): string {
  return [...log.split('\n').filter(line => line !== ''), ...lines].slice(-LOG_KEPT).map(line => `${line}\n`).join('')
}

async function readOr($: Host<'fs'>, path: string): Promise<string> {
  return String(await $.fs.read(path).catch(() => ''))
}

/** The pull requests the dispatch records on the machine name, by repository: the records every session registered. */
export async function trackedPrs($: Host<'fs'>, state: string): Promise<Map<string, number[]>> {
  const registries: { name: string; kind: string }[] = await $.fs.list(`${state}/${RECORDS_DIR}`).catch(() => [])
  const records = new Set<string>()
  for (const entry of registries) {
    if (entry.kind !== 'file') continue
    for (const path of (await readOr($, `${state}/${RECORDS_DIR}/${entry.name}`)).split('\n')) if (path.trim() !== '') records.add(path.trim())
  }
  const tracked = new Map<string, number[]>()
  for (const path of records) {
    for (const line of ledgerLines(await readOr($, path))) {
      const numbers = tracked.get(line.repo) ?? []
      if (!numbers.includes(line.pr)) numbers.push(line.pr)
      tracked.set(line.repo, numbers)
    }
  }
  return tracked
}

/** Whether the sweep asks the file to hold a repository at `now` (`prs.wanted`). */
export async function fileWanted($: Host<'fs'>, state: string, now: number): Promise<boolean> {
  return wantedRepos(await readOr($, prWantedPath(state)), now).length > 0
}

/** The pull requests the rows of his open requests name, by `owner/name#n` in lower case; none when they cannot be read. */
export async function askedPrs($: Held, state: string): Promise<Map<string, { repo: string; pr: number }>> {
  const found = await requestedPrs($, state).catch(async (err: unknown) => {
    await logLine($, 'prs', `the open requests' pull requests not read: ${messageOf(err)}`)
    return []
  })
  return new Map(found.map(one => [prKey(one.repo, one.pr).toLowerCase(), one]))
}

/**
 * The repositories to read: those the records name, with their numbers, those of his open requests' pull requests the
 * file (`before`) does not hold settled, and those the sweep wants. Only a merged one is final: read once, then kept.
 * A closed one may be reopened, or have been answered NOT_FOUND for a moment (a repository the token does not see):
 * it is asked again at the first refresh whose UTC hour differs from the one the file was last read in. One held
 * closed for want of an answer (no head) for GONE_AFTER_MS at that reading is final: a repository that comes back later
 * keeps its pull requests closed in the file.
 */
export async function reposToRead($: Held, state: string, now: number, before?: PrFile, asked?: ReadonlyMap<string, { repo: string; pr: number }>): Promise<Map<string, number[]>> {
  const tracked = await trackedPrs($, state)
  const hourOf = (at: string | null | undefined) => Math.floor(Date.parse(at ?? '') / HOUR_MS)
  const isSameHour = Math.floor(now / HOUR_MS) === hourOf(before?.at)
  const isGone = (pr: FilePr) => pr.head === '' && Date.parse(before?.at ?? '') - Date.parse(pr.ended ?? '') >= GONE_AFTER_MS
  const settled = new Set((before?.prs ?? []).filter(pr => pr.state === 'MERGED' || (pr.state === 'CLOSED' && (isSameHour || isGone(pr)))).map(pr => prKey(pr.repo, pr.pr).toLowerCase()))
  for (const [key, { repo, pr }] of asked ?? await askedPrs($, state)) {
    if (settled.has(key)) continue
    const named = [...tracked.keys()].find(known => known.toLowerCase() === repo.toLowerCase()) ?? repo
    const numbers = tracked.get(named) ?? []
    if (!numbers.includes(pr)) numbers.push(pr)
    tracked.set(named, numbers)
  }
  for (const repo of wantedRepos(await readOr($, prWantedPath(state)), now)) if (!tracked.has(repo)) tracked.set(repo, [])
  return tracked
}

/**
 * The pull requests a new reading holds: the answer's, each merged or closed one stamped with when the
 * file first saw it ended, then those of the file before, ended and not in the answer: those `asked`
 * (his open requests', in lower case), and those ended within ENDED_KEPT_MS in a repository read.
 */
export function withEnded(before: PrFile | undefined, answer: readonly FilePr[], read: readonly string[], now: number, at: string, asked: { has(key: string): boolean } = new Set<string>()): FilePr[] {
  const was = new Map((before?.prs ?? []).map(pr => [prKey(pr.repo, pr.pr), pr]))
  const fresh = answer.map(pr => (pr.state === 'OPEN' ? pr : { ...pr, ended: was.get(prKey(pr.repo, pr.pr))?.ended ?? at }))
  const seen = new Set(fresh.map(pr => prKey(pr.repo, pr.pr).toLowerCase()))
  const kept = (before?.prs ?? []).filter(pr => {
    const key = prKey(pr.repo, pr.pr).toLowerCase()
    return pr.ended !== undefined && !seen.has(key) && (asked.has(key) || (read.includes(pr.repo) && now - Date.parse(pr.ended) <= ENDED_KEPT_MS))
  })
  return [...fresh, ...kept]
}

/** The file as it stands, undefined when there is none. */
export async function readPrFile($: Host<'env' | 'fs'>): Promise<PrFile | undefined> {
  return parsePrFile(await readOr($, prFilePath(await dataDir($))))
}

/*
 * What a row's `release installed` is read by (core's `unstaffedDefects`): the continuous deploy's last install, and when
 * the file first saw each of `prs` merged. Undefined when the plugin runs from no deploy directory or the state cannot be
 * read: no row is then taken to wait on a release.
 */
export async function releaseRead($: Host<'plugin' | 'fs'>, prs: readonly FilePr[]): Promise<ReleaseRead | undefined> {
  const deployed = deployedAt($.plugin.root)
  if (deployed === null) return undefined
  try {
    const installedAt = Date.parse(parseDeployState(String(await $.fs.read(deployed.state))).history[0]!.at)
    return { installedAt, endedAt: new Map(prs.flatMap(pr => (pr.ended === undefined ? [] : [[prKey(pr.repo, pr.pr).toLowerCase(), Date.parse(pr.ended)] as const]))) }
  } catch {
    return undefined
  }
}

/**
 * The file refreshed when it is older than the interval: under its lock, one session of the machine
 * at a time, read again under it so a refresh another session just made counts. A lock another
 * session holds is its refresh: this one reads what is there. Never throws.
 */
export async function refreshPrFile($: Held, now: number = Date.now()): Promise<void> {
  try {
    const state = await dataDir($)
    const path = prFilePath(state)
    if (isFresh(parsePrFile(await readOr($, path)), now)) return
    await withLockOver(storeIo($), path, async () => {
      const before = parsePrFile(await readOr($, path))
      if (isFresh(before, now)) return
      await refreshUnder($, state, before, now)
    }, { tries: 0 })
  } catch (err) {
    if (!/stayed locked/.test(messageOf(err))) await logLine($, 'prs', `refresh failed: ${messageOf(err)}`)
  }
}

async function refreshUnder($: Held, state: string, before: PrFile | undefined, now: number): Promise<void> {
  const at = new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const asked = await askedPrs($, state)
  const tracked = await reposToRead($, state, now, before, asked)
  const kept = { at: before?.at ?? null, viewer: before?.viewer ?? null, repos: before?.repos ?? [], unread: before?.unread ?? [], prs: before?.prs ?? [] }
  let answer: PrAnswer | undefined
  let failure = ''
  if (tracked.size > 0) {
    // The try is on the file before the call: a reader of any session waits the interval even when
    // the file cannot be written after it, and a file that cannot be written now makes no call. A
    // call that never started takes its try back: this session's failure spends no other's turn.
    await writeAtomic($, prFilePath(state), `${JSON.stringify(before === undefined ? { v: PR_FILE_VERSION, ...kept, tried: at } : { ...before, tried: at })}\n`)
    const started = Date.now()
    const ran = await $.process.run(prQueryArgv(tracked), { timeoutMs: PR_FILE_CALL_MS, cwd: CHILD_CWD }).catch((err: unknown) => {
      failure = messageOf(err)
      return null
    })
    // `process.run` rejects a call that cannot start or one still running at its bound: a rejection well
    // inside the bound is one that never started.
    if (ran === null && Date.now() - started < PR_FILE_CALL_MS / 2) {
      await writeAtomic($, prFilePath(state), `${JSON.stringify(before ?? { v: PR_FILE_VERSION, ...kept, tried: '' })}\n`)
      await logLine($, 'prs', `refresh not started: ${failure}`)
      return
    }
    // A query some of whose parts the forge cannot resolve (a repository gone, a number that never
    // was) exits 1 with the rest of its data: the data is read, its errors said once on the log.
    if (ran !== null) answer = parsePrAnswer(tracked, String(ran.stdout ?? ''))
    if (ran !== null && ran.exitCode !== 0) failure = `gh exited ${ran.exitCode}: ${String(ran.stderr ?? '').trim()}`
    else if (ran !== null && answer === undefined) failure = 'the answer holds no data'
    // No answer and the wall clock long past the bound: the call ran across the Mac's sleep (started in a
    // DarkWake of a few seconds, cut at the next wake). Nothing is marked: the try above is already old.
    if (answer === undefined && Date.now() - started > 2 * PR_FILE_CALL_MS) return
  }
  const partial = answer !== undefined && failure !== '' ? failure : undefined
  const truncated = answer?.truncated ?? []
  const file: PrFile = answer === undefined
    ? { v: PR_FILE_VERSION, ...kept, tried: at, ...(tracked.size > 0 ? { error: failure } : { repos: [], unread: [], prs: withEnded(before, [], [], now, at, asked) }) }
    : {
      // A repository whose open list ran past its page is read only in part: unread for every reader.
      v: PR_FILE_VERSION, at, tried: at, viewer: answer.viewer, repos: answer.repos.filter(repo => !truncated.includes(repo)), unread: [...answer.unread, ...truncated],
      ...(answer.gone.length === 0 ? {} : { gone: answer.gone }),
      ...(answer.cost === null ? {} : { cost: answer.cost }), ...(partial === undefined ? {} : { partial }), prs: withEnded(before, answer.prs, [...answer.repos, ...answer.gone], now, at, asked),
    }
  const lines = answer === undefined
    ? (tracked.size > 0 ? [`${at} refresh failed: ${failure}`] : [])
    : [
        // A repository whose open list ran past its page is not read whole: no pull request is said gone from it.
        ...changeLines(before, file.prs, answer.repos.filter(repo => !truncated.includes(repo)), at), ...answer.truncated.map(repo => `${at} ${repo} open past ${OPEN_PAGE}: the rest unread`),
        ...(partial !== undefined && partial !== before?.partial ? [`${at} read in part: ${partial}`] : []),
      ]
  await writeAtomic($, prFilePath(state), `${JSON.stringify(file)}\n`)
  if (lines.length > 0) await writeAtomic($, prLogPath(state), withLogLines(await readOr($, prLogPath(state)), lines))
  if (answer === undefined && tracked.size > 0) await logLine($, 'prs', `refresh failed, the file kept: ${failure}`)
}
