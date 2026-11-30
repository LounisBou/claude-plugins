// What `returns` reads and keeps: a closing pull request through gh, its anchors (returns.ts), and the
// cache beside the record, `<record>.returns.json`, which also holds the anchors already signalled.
import { anchoredPaths, anchorsOf } from './returns.ts'
import type { Run } from './process.ts'

export interface PrEntry {
  /** Set once the pull request is read: its anchors, none and `merged` false for one closed unmerged. */
  readonly merged?: boolean
  readonly anchors?: readonly string[]
  /** The reads that failed, while it is unread. */
  readonly tries?: number
}

export interface ReturnsCache {
  readonly version: 1
  readonly prs: Readonly<Record<string, PrEntry>>
  readonly told: readonly string[]
}

/** The reads that give nothing after which a pull request is left (a diff too large for the forge stays so). */
export const READ_TRIES = 3
/*
 * The forge's quota is shared by every session of the operator: a run starts no other pull request once
 * it has spent this many calls, and the next run goes on.
 */
export const CALLS_PER_RUN = 40
/** A pull request of more files of code is a sweep, no subject: left unanchored, its files unread. */
export const FILES_PER_PR = 30

export const returnsFileOf = (record: string): string => `${record}.returns.json`

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const texts = (value: unknown): string[] | undefined => (Array.isArray(value) && value.every(one => typeof one === 'string') ? value : undefined)

function entryOf(value: unknown): PrEntry | undefined {
  if (!isRecord(value)) return undefined
  const { merged, anchors, tries } = value
  const read = texts(anchors)
  if (typeof merged === 'boolean' && read !== undefined) return { merged, anchors: read }
  return typeof tries === 'number' ? { tries } : undefined
}

/** The cache of a file's text; whatever does not read is dropped, so it is read or said again. */
export function parseCache(content: string | undefined): ReturnsCache {
  let value: unknown
  try {
    value = JSON.parse(content ?? '')
  } catch {
    value = undefined
  }
  const held = isRecord(value) ? value : {}
  const prs = Object.entries(isRecord(held['prs']) ? held['prs'] : {}).flatMap(([key, raw]) => {
    const entry = entryOf(raw)
    return entry === undefined ? [] : [[key, entry] as const]
  })
  return { version: 1, prs: Object.fromEntries(prs), told: texts(held['told']) ?? [] }
}

export const serializeCache = (cache: ReturnsCache): string => `${JSON.stringify(cache)}\n`

export const isSettled = (entry: PrEntry | undefined): boolean => entry !== undefined && (entry.merged !== undefined || (entry.tries ?? 0) >= READ_TRIES)

export type Unread = 'open' | 'unread' | 'wide' | 'limited'

const failed = (stderr: string): Unread => (/rate limit/i.test(stderr) ? 'limited' : 'unread')

/**
 * A pull request read through gh, 2 calls and 1 a file of code: its entry once merged or closed; `open`,
 * which closes no row yet; `wide`, more files than are read; `limited`, the forge's quota spent;
 * `unread`, any other failed read.
 */
export async function readPr(run: Run, repo: string, pr: number): Promise<PrEntry | Unread> {
  const viewed = await run(['gh', 'pr', 'view', String(pr), '-R', repo, '--json', 'headRefOid,state'], { stderr: 'pipe' })
  if (viewed.status !== 0) return failed(viewed.stderr)
  let view: unknown
  try {
    view = JSON.parse(viewed.stdout)
  } catch {
    return 'unread'
  }
  if (!isRecord(view) || typeof view['headRefOid'] !== 'string') return 'unread'
  if (view['state'] === 'OPEN') return 'open'
  if (view['state'] !== 'MERGED') return { merged: false, anchors: [] }
  const diff = await run(['gh', 'pr', 'diff', String(pr), '-R', repo], { stderr: 'pipe' })
  if (diff.status !== 0) return failed(diff.stderr)
  const files = anchoredPaths(diff.stdout).filter(file => !file.deleted)
  if (files.length > FILES_PER_PR) return 'wide'
  const heads = new Map<string, string>()
  for (const { path } of files) {
    const at = path.split('/').map(encodeURIComponent).join('/')
    const file = await run(['gh', 'api', `repos/${repo}/contents/${at}?ref=${view['headRefOid']}`, '-H', 'Accept: application/vnd.github.raw+json'], { stderr: 'pipe' })
    if (file.status !== 0) return failed(file.stderr)
    heads.set(path, file.stdout)
  }
  return { merged: true, anchors: anchorsOf(diff.stdout, path => heads.get(path)) }
}
