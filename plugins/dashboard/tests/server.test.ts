// The server over HTTP: what it serves, what it refuses, and the change it announces.
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { filesReader } from '../server/files.ts'
import { dashboardServer } from '../server/server.ts'
import { cardId } from '../server/state.ts'
import { writeFixture } from './fixture.ts'

const root = mkdtempSync(join(tmpdir(), 'dashboard-'))
const server = dashboardServer({ root, web: resolve(import.meta.dirname, '..', 'web'), files: filesReader(), now: () => new Date(), pollMs: 20 })
let base = ''
before(async () => {
  writeFixture(root, new Date())
  writeFileSync(join(root, 'briefs', 'secret.md'), 'hors des rapports')
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => {
  server.closeAllConnections()
  server.close()
  rmSync(root, { recursive: true, force: true })
})

/** A request sent as written: fetch would resolve `..` and refuse a foreign Host. */
const raw = (path: string, headers: Record<string, string> = {}): Promise<number> => new Promise((done, failed) => {
  request(`${base}/`, { path, headers }, answer => {
    answer.resume()
    done(answer.statusCode ?? 0)
  }).on('error', failed).end()
})

describe('the server', () => {
  it('serves the page at every address of the application, its files under the root', async () => {
    for (const path of ['/', '/o/x/pr', '/rapports/atelier/report-panier.md']) {
      const answer = await fetch(base + path, { headers: { accept: 'text/html' } })
      const text = await answer.text()
      assert.equal(answer.status, 200, path)
      assert.match(text, /<script type="module" src="\/app\.js">/)
    }
    assert.equal((await fetch(`${base}/manifest.webmanifest`)).headers.get('content-type'), 'application/manifest+json')
    assert.equal((await fetch(`${base}/absent.js`)).status, 404)
  })
  it('gives the state, and 304 to who holds it already', async () => {
    const answer = await fetch(`${base}/api/state`)
    assert.equal(((await answer.json()) as { totals: { rows: number } }).totals.rows, 14)
    assert.equal((await fetch(`${base}/api/state`, { headers: { 'if-none-match': answer.headers.get('etag') ?? '' } })).status, 304)
  })
  it('gives one orchestration, the open questions and the reports', async () => {
    const detail = await (await fetch(`${base}/api/orchestrations/${cardId('Orch: boutique')}`)).json() as { rowList: unknown[] }
    assert.equal(detail.rowList.length, 9)
    assert.equal((await (await fetch(`${base}/api/questions`)).json() as unknown[]).length, 2)
    const reports = await (await fetch(`${base}/api/reports`)).json() as { file: string }[]
    assert.deepEqual(reports.map(one => one.file), ['report-panier.md', 'report-images.md', 'report-contact.md'])
    const rows = await (await fetch(`${base}/api/rows`)).json() as { orchestration: string }[]
    assert.equal(rows.length, 14)
    assert.equal(rows.filter(row => row.orchestration === cardId('Orch: boutique')).length, 9)
    assert.equal((await fetch(`${base}/api/orchestrations/none`)).status, 404)
  })
  it('reads a listed report and nothing else', async () => {
    const report = await (await fetch(`${base}/api/reports/atelier/report-panier.md`)).json() as { title: string; text: string }
    assert.match(report.text, /^# Panier vidé/)
    for (const path of ['/api/reports/atelier/brief-panier.md', '/api/reports/../secret.md', '/api/reports/atelier/..%2f..%2fsecret.md', '/api/reports/atelier/dispatch-record.jsonl', '/../server/main.ts', '/..%2fserver%2fmain.ts']) {
      assert.equal(await raw(path), 404, path)
    }
  })
  it('has no route that writes', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await fetch(`${base}/api/state`, { method })).status, 405, method)
  })
  it('refuses a host that is not this machine', async () => {
    assert.equal(await raw('/api/state', { host: 'ailleurs.example' }), 403)
    assert.equal(await raw('/api/state', { host: 'localhost:8795' }), 200)
  })
  it('announces a change of what is shown', async () => {
    const stop = new AbortController()
    const answer = await fetch(`${base}/api/events`, { signal: stop.signal })
    const reader = answer.body?.getReader()
    assert.ok(reader)
    const decoder = new TextDecoder()
    assert.match(decoder.decode((await reader.read()).value), /^retry/)
    appendFileSync(join(root, 'briefs/tri/dispatch-record.jsonl'), `${JSON.stringify({ id: 2, label: 'Une ligne de plus', state: 'open', blocker: 'none' })}\n`)
    assert.match(decoder.decode((await reader.read()).value), /^event: change/)
    stop.abort()
  })
})
