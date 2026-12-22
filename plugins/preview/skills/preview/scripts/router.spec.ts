// The router: a real Caddy in front of two fixture builds and a fake API. Skipped where no caddy is installed.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import { createServer as createNetServer, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { caddyfile, stamp } from './lib/router.ts'

const hasCaddy = spawnSync('caddy', ['version'], { stdio: 'ignore' }).status === 0

async function freePort(): Promise<number> {
  return await new Promise(resolve => {
    const server = createNetServer().listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address !== null ? address.port : 0))
    })
  })
}

interface Answer {
  readonly status: number
  readonly headers: IncomingMessage['headers']
  readonly body: string
}

describe('the router', { skip: hasCaddy ? false : 'caddy is not installed' }, () => {
  let api: Server
  let caddy: ChildProcess
  let port = 0
  let scratch = ''

  before(async () => {
    api = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/ld+json', 'Set-Cookie': 'mercureAuthorization=x; Domain=.example.local; Path=/; HttpOnly' })
      res.end(JSON.stringify({ path: req.url, host: req.headers.host }))
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const address = api.address()
    const apiPort = typeof address === 'object' && address !== null ? address.port : 0
    scratch = mkdtempSync(join(tmpdir(), 'preview-router-'))
    const sites = join(scratch, 'site')
    for (const id of ['185-A', '171A+175C']) {
      mkdirSync(join(sites, id, 'app'), { recursive: true })
      writeFileSync(join(sites, id, 'index.html'), stamp(`<head><link rel="manifest" href="/manifest.webmanifest"></head><body>app of ${id}</body>`, id, 'c0ffee'))
      writeFileSync(join(sites, id, 'app', 'main.js'), `// ${id}`)
      mkdirSync(join(sites, id, 'assets'), { recursive: true })
      writeFileSync(join(sites, id, 'assets', 'index-DiIXtz2p.js'), `// hashed ${id}`)
      writeFileSync(join(sites, id, 'logo.png'), id)
    }
    const web = join(scratch, 'web')
    mkdirSync(web)
    writeFileSync(join(web, 'index.html'), 'catalogue')
    writeFileSync(join(web, 'sw.js'), '// no cache')
    port = await freePort()
    // The admin port is the next one: find a pair free together
    while (!(await freePortIs(port + 1))) port = await freePort()
    const config = join(scratch, 'Caddyfile')
    const entries = ['185-A', '171A+175C'].map(id => ({ id, api: `http://127.0.0.1:${apiPort}` }))
    writeFileSync(config, caddyfile(entries, { sites, public: join(scratch, 'public'), web }, port))
    caddy = spawn('caddy', ['run', '--config', config, '--adapter', 'caddyfile'], { stdio: 'ignore' })
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await reachable(port)) return
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('caddy did not start')
  })

  after(async () => {
    caddy.kill()
    await new Promise(resolve => caddy.once('exit', resolve))
    api.close()
    rmSync(scratch, { recursive: true, force: true })
  })

  async function get(path: string, cookie?: string, accept = '*/*', site?: string): Promise<Answer> {
    const headers: Record<string, string> = { Accept: accept }
    if (cookie !== undefined) headers['Cookie'] = `other=1; poc=${cookie}`
    if (site !== undefined) headers['Sec-Fetch-Site'] = site
    return await new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, headers }, res => {
        let body = ''
        res.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
      })
      req.on('error', reject)
      req.end()
    })
  }

  const page = (path: string, cookie?: string, site = 'same-origin'): Promise<Answer> => get(path, cookie, 'text/html,*/*', site)

  it('a link chooses the build and keeps the screen', async () => {
    let answer = await page('/history/rides?poc=185-A&tab=2')
    assert.equal(answer.status, 302)
    assert.match(String(answer.headers['set-cookie']), /poc=185-A;/)
    assert.equal(answer.headers.location, '/history/rides?r=1&tab=2')
    answer = await page('/?poc=171A%2B175C')
    assert.match(String(answer.headers['set-cookie']), /poc=171A\+175C;/)
  })

  it('each cookie gets its own application', async () => {
    for (const id of ['185-A', '171A+175C']) {
      const { body } = await page('/devices', id)
      assert.ok(body.includes(`app of ${id}`))
      assert.ok(body.includes(`data-poc="${id}"`))
      assert.ok(body.includes('href="/_preview/manifest.webmanifest" crossorigin="use-credentials"'))
      assert.equal((await get('/logo.png', id)).body, id)
    }
  })

  it('assets follow their path, not the cookie', async () => {
    assert.equal((await get('/_poc/185-A/app/main.js', '171A+175C')).body, '// 185-A')
  })

  it('only a content-hashed name is cached for a year; every other name revalidates', async () => {
    const hashed = await get('/_poc/185-A/assets/index-DiIXtz2p.js')
    assert.equal(hashed.headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.equal((await get('/_poc/185-A/index.html')).headers['cache-control'], 'no-cache')
    assert.equal((await get('/_poc/185-A/')).headers['cache-control'], 'no-cache')
    assert.equal((await get('/_poc/185-A/app/main.js')).headers['cache-control'], 'no-cache')
  })

  it('the API is relayed with a host-only cookie', async () => {
    let answer = await get('/devices?page=2', '185-A', 'application/ld+json')
    assert.equal(JSON.parse(answer.body).path, '/devices?page=2')
    assert.doesNotMatch(String(answer.headers['set-cookie']), /Domain/)
    answer = await get('/.well-known/mercure?topic=*', '185-A', 'text/event-stream')
    assert.equal(JSON.parse(answer.body).path, '/.well-known/mercure?topic=*')
  })

  it('the catalogue is the home page', async () => {
    assert.equal((await page('/')).body, 'catalogue')
    assert.equal((await page('/', '185-A', 'none')).body, 'catalogue')
    assert.equal((await page('/_preview/', '185-A')).body, 'catalogue')
    assert.ok((await page('/', '185-A')).body.includes('app of 185-A'))
    assert.equal((await page('/devices')).status, 302)
    assert.equal((await page('/?poc=gone', '185-A')).status, 302)
    assert.equal((await get('/service-worker.js', '185-A')).body, '// no cache')
  })
})

async function reachable(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

async function freePortIs(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const server = createNetServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}
