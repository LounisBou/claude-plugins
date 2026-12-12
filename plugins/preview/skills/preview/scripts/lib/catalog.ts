// The catalogue: every published entry, kept whole in `run/catalog.json` under the preview's home,
// and its public part in `run/public/catalog.json`, which the catalogue page and the banner read.
import { join } from 'node:path'
import { readText, update, writeAtomic } from '../../../../core/store.ts'
import { HTTP_ADDRESS, PreviewError } from './config.ts'
import type { Point } from './steps.ts'

export interface Entry {
  readonly id: string
  readonly title: string
  readonly branch: string
  /** The checkout's HEAD the build was made from (an entry published before the plugin may hold it short). */
  readonly commit: string
  /** When it was published, ISO 8601 with its offset. */
  readonly published: string
  readonly steps: readonly Point[]
  readonly checkout: string
  readonly api?: string
}

export interface Home {
  readonly root: string
  readonly run: string
  readonly sites: string
  readonly public: string
  readonly web: string
  readonly catalog: string
  readonly caddyfile: string
  readonly token: string
  readonly cloudflare: string
}

export function homeOf(root: string): Home {
  const run = join(root, 'run')
  return {
    root,
    run,
    sites: join(root, 'site'),
    public: join(run, 'public'),
    web: join(run, 'web'),
    catalog: join(run, 'catalog.json'),
    caddyfile: join(run, 'Caddyfile'),
    token: join(run, 'tunnel.token'),
    cloudflare: join(run, 'cloudflare.json'),
  }
}

const isText = (value: unknown): value is string => typeof value === 'string'

function point(value: unknown): Point {
  if (typeof value !== 'object' || value === null) throw new PreviewError('a catalogue point is not an object')
  const { title, path, steps } = value as Record<string, unknown>
  if (!isText(title) || !isText(path) || !Array.isArray(steps) || !steps.every(isText)) throw new PreviewError('a catalogue point is malformed')
  return { title, path, steps }
}

function entry(value: unknown): Entry {
  if (typeof value !== 'object' || value === null) throw new PreviewError('a catalogue entry is not an object')
  const raw = value as Record<string, unknown>
  for (const key of ['id', 'title', 'branch', 'commit', 'published', 'checkout'] as const) {
    if (!isText(raw[key])) throw new PreviewError(`a catalogue entry has no ${key}`)
  }
  if (!Array.isArray(raw['steps'])) throw new PreviewError('a catalogue entry has no steps')
  if (raw['api'] !== undefined && !(isText(raw['api']) && HTTP_ADDRESS.test(raw['api']))) throw new PreviewError(`the catalogue entry ${String(raw['id'])} has an api that is no http(s) address of scheme, host and port only: cut that api to its scheme, host and port in run/catalog.json of the preview's home, then publish the entry again`)
  return { ...(raw as unknown as Entry), steps: raw['steps'].map(point) }
}

export function parseCatalog(text: string | undefined): Entry[] {
  if (text === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PreviewError('the catalogue is not JSON')
  }
  if (!Array.isArray(parsed)) throw new PreviewError('the catalogue is not a list')
  return parsed.map(entry)
}

export function readCatalog(home: Home): Entry[] {
  return parseCatalog(readText(home.catalog))
}

/** Changes the catalogue and writes its public part, sorted by id, both under the catalogue's lock. */
export function changeCatalog(home: Home, change: (entries: Entry[]) => Entry[]): Entry[] {
  let result: Entry[] = []
  update(home.catalog, current => {
    result = change(parseCatalog(current)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    // Inside the lock: a public part written after it could land over a later change's
    const visible = result.map(({ id, title, branch, commit, published, steps }) => ({ id, title, branch, commit, published, steps }))
    writeAtomic(join(home.public, 'catalog.json'), JSON.stringify(visible), 0o644)
    return JSON.stringify(result, null, 2)
  })
  return result
}
