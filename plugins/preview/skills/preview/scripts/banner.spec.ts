// The banner's commit check, banner.js run as the page runs it, on a stand-in for the browser: a page
// left on an older build than the catalogue serves reloads once, then shows a notice.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { runInNewContext } from 'node:vm'

const BANNER = readFileSync(join(import.meta.dirname, '..', 'web', 'banner.js'), 'utf8')

/** Any element: every property is another one, every call returns one, every write is kept. */
function element(kept: Map<string, unknown> = new Map()): unknown {
  const target = function () {}
  return new Proxy(target, {
    get: (_, key) => {
      if (key === Symbol.toPrimitive) return () => ''
      if (typeof key === 'string' && kept.has(key)) return kept.get(key)
      return element()
    },
    set: (_, key, value) => {
      if (typeof key === 'string') kept.set(key, value)
      return true
    },
    apply: () => element(),
  })
}

interface Page {
  readonly reloads: number
  readonly noticeShown: boolean
}

async function open(own: string | undefined, served: string, stored: Record<string, string> = {}): Promise<Page> {
  let reloads = 0
  const notice = new Map<string, unknown>([['hidden', true], ['addEventListener', () => {}]])
  const stale = element(notice)
  const root = element(new Map<string, unknown>([['querySelector', (selector: string) => (selector === '.stale' ? stale : element())]]))
  const storage = new Map(Object.entries(stored))
  const context = {
    document: element(new Map<string, unknown>([
      ['currentScript', { dataset: { poc: '185-A', ...(own === undefined ? {} : { commit: own }) } }],
      ['createElement', () => element(new Map<string, unknown>([['attachShadow', () => root]]))],
    ])),
    window: {
      location: { reload: () => reloads++, pathname: '/' },
      sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
      addEventListener: () => {},
    },
    fetch: async () => ({ ok: true, json: async () => [{ id: '185-A', commit: served, title: 't', steps: [] }] }),
  }
  runInNewContext(BANNER, context)
  await new Promise(resolve => setTimeout(resolve, 10))
  return { reloads, noticeShown: notice.get('hidden') === false }
}

describe('the banner', () => {
  it('reloads a page whose build is older than the catalogue', async () => {
    assert.deepEqual(await open('a'.repeat(40), 'b'.repeat(40)), { reloads: 1, noticeShown: false })
  })

  it('after one reload for that commit, shows the notice instead of reloading again', async () => {
    assert.deepEqual(await open('a'.repeat(40), 'b'.repeat(40), { 'preview-reloaded-185-A': 'b'.repeat(40) }), { reloads: 0, noticeShown: true })
  })

  it('leaves the current build, a short commit of it and a build published before the check alone', async () => {
    assert.deepEqual(await open('a'.repeat(40), 'a'.repeat(40)), { reloads: 0, noticeShown: false })
    assert.deepEqual(await open('a'.repeat(40), 'a'.repeat(8)), { reloads: 0, noticeShown: false })
    assert.deepEqual(await open(undefined, 'b'.repeat(40)), { reloads: 0, noticeShown: false })
  })
})
