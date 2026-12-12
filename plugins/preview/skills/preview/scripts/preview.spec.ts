// preview.sh's commands on a fake build, a fake router and a fake Cloudflare: what they print, write and start.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import type { ApiAnswer, CloudflareDeps } from './lib/cloudflare.ts'
import { parseConfig } from './lib/config.ts'
import { parseSteps, pointsOf } from './lib/steps.ts'
import { envValue, main, type Deps } from './preview.ts'

const WEB = join(import.meta.dirname, '..', 'web')
const SHA = 'a'.repeat(40)
const STEPS = `## A-11 Fiche d'un dispositif — /devices?demo=fiche
- Touche « … » : ses actions dans un menu
## A-14 Pastilles — /devices?demo=pastilles
- Après 10 s elle part
`

interface World {
  readonly root: string
  readonly checkout: string
  readonly home: string
  readonly config: string
  readonly out: string[]
  readonly err: string[]
  readonly runs: { argv: readonly string[]; env: Readonly<Record<string, string>> }[]
  readonly started: string[]
  readonly killed: number[]
  readonly processes: Map<number, string>
  buildCode: number
  reloadCode: number
  listening: boolean
  cloudflare?: CloudflareDeps
}

const CONFIG = {
  base_url: 'https://preview.example.dev',
  host: 'preview.example.dev',
  local: '127.0.0.1:8790',
  access: { team: 'example', account: 'example', policy: { emails: ['someone@example.com'] } },
  build: {
    command: ['fake-build', '--base={base}', '--out={out}'],
    env: { VITE_API_BASE_URI: '{base_url}', MODE: 'web-{id}' },
  },
  api_relay: { from: 'VITE_API_BASE_URI' },
  sweep: ['vite --config node_modules/.phone-link'],
}

function world(): World {
  const root = mkdtempSync(join(tmpdir(), 'preview-'))
  const checkout = join(root, 'checkout')
  mkdirSync(join(checkout, '.claude'), { recursive: true })
  const config = join(checkout, '.claude', 'preview.json')
  writeFileSync(config, JSON.stringify(CONFIG))
  writeFileSync(join(checkout, '.env.development'), 'VITE_API_BASE_URI=https://api.example.local/\n')
  writeFileSync(join(root, 'steps.md'), STEPS)
  return { root, checkout, home: join(root, 'home'), config, out: [], err: [], runs: [], started: [], killed: [], processes: new Map(), buildCode: 0, reloadCode: 0, listening: false }
}

function depsOf(w: World): Deps {
  let pid = 100
  return {
    env: { PREVIEW_HOME: w.home },
    web: WEB,
    out: line => w.out.push(line),
    err: line => w.err.push(line),
    run: async (argv, _cwd, env, log) => {
      w.runs.push({ argv, env })
      if (argv[0] === 'caddy') return w.reloadCode
      const out = argv.find(word => word.startsWith('--out='))?.slice(6) ?? ''
      writeFileSync(log, 'building\n')
      if (w.buildCode !== 0) return w.buildCode
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'index.html'), '<head><link rel="manifest" href="/m.json"></head><body>app</body>')
      writeFileSync(join(out, 'favicon-32x32.png'), 'icon')
      return 0
    },
    git: (_checkout, args) => (args.join(' ') === 'rev-parse HEAD' ? SHA : args[0] === 'log' ? 'the subject' : 'feat/x'),
    start: async (argv, log) => {
      pid++
      w.started.push(argv.join(' '))
      w.processes.set(pid, argv.join(' '))
      if (argv[0] === 'cloudflared' && argv.includes('--url')) writeFileSync(log, 'INF https://quick-words-here.trycloudflare.com\n')
      if (argv.includes('--strictPort')) w.listening = true
      return pid
    },
    commandOf: number => w.processes.get(number) ?? '',
    kill: number => {
      w.killed.push(number)
      w.processes.delete(number)
    },
    listening: async () => w.listening,
    sleep: async () => {},
    now: () => new Date('2026-12-12T15:00:00Z'),
    cloudflare: () => {
      if (w.cloudflare === undefined) throw new Error('no fake cloudflare')
      return w.cloudflare
    },
  }
}

async function run(w: World, ...argv: string[]): Promise<number> {
  return await main(argv, depsOf(w))
}

const catalog = (w: World): { id: string; commit: string; steps: { title: string }[]; title: string; api?: string }[] => JSON.parse(readFileSync(join(w.home, 'run', 'catalog.json'), 'utf8'))

describe('publish, steps, unpublish, list', () => {
  let w: World
  beforeEach(() => (w = world()))
  afterEach(() => rmSync(w.root, { recursive: true, force: true }))

  it('builds the checkout, serves it and prints the contract', async () => {
    assert.equal(await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--steps', join(w.root, 'steps.md'), '--json'), 0, w.err.join('\n'))
    const printed = JSON.parse(w.out.at(-1) ?? '')
    assert.deepEqual(printed, {
      id: '185-A',
      url: 'https://preview.example.dev/?poc=185-A',
      commit: SHA,
      points: [
        { point: 'A-11', title: "Fiche d'un dispositif", link: 'https://preview.example.dev/devices?demo=fiche&poc=185-A' },
        { point: 'A-14', title: 'Pastilles', link: 'https://preview.example.dev/devices?demo=pastilles&poc=185-A' },
      ],
    })
    const build = w.runs[0]
    assert.deepEqual(build?.argv, ['fake-build', '--base=/_poc/185-A/', `--out=${join(w.home, 'site', '.185-A.new')}`])
    assert.deepEqual(build?.env, { VITE_API_BASE_URI: 'https://preview.example.dev', MODE: 'web-185-A' })
    const page = readFileSync(join(w.home, 'site', '185-A', 'index.html'), 'utf8')
    assert.match(page, new RegExp(`data-poc="185-A" data-commit="${SHA}"`))
    assert.doesNotMatch(page, /m\.json/)
    assert.equal(catalog(w)[0]?.api, 'https://api.example.local')
    assert.equal(catalog(w)[0]?.title, 'the subject')
    const caddy = readFileSync(join(w.home, 'run', 'Caddyfile'), 'utf8')
    assert.match(caddy, /reverse_proxy https:\/\/api\.example\.local/)
    assert.match(caddy, /admin 127\.0\.0\.1:8791/)
    assert.ok(existsSync(join(w.home, 'run', 'web', 'banner.js')))
    assert.ok(existsSync(join(w.home, 'run', 'public', 'favicon-32x32.png')))
    const visible = JSON.parse(readFileSync(join(w.home, 'run', 'public', 'catalog.json'), 'utf8'))
    assert.equal(visible[0].checkout, undefined)
    assert.ok(w.started.some(line => line.startsWith('caddy run')))
    assert.match(w.err.join('\n'), /no tunnel yet/)
  })

  it('a second publication reloads the running router and keeps title and steps', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--steps', join(w.root, 'steps.md'), '--title', 'Mine', '--json')
    w.runs.length = 0
    assert.equal(await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json'), 0)
    assert.ok(w.runs.some(entry => entry.argv[0] === 'caddy' && entry.argv[1] === 'reload'))
    assert.equal(catalog(w)[0]?.title, 'Mine')
    assert.equal(catalog(w)[0]?.steps.length, 2)
    assert.equal(w.started.filter(line => line.startsWith('caddy run')).length, 1)
  })

  it('a router that refuses the configuration fails the publication', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    w.reloadCode = 1
    assert.equal(await run(w, 'publish', '--id', '185-B', '--checkout', w.checkout, '--json'), 1)
    assert.match(w.err.at(-1) ?? '', /caddy refused/)
  })

  it('a failed build changes nothing served', async () => {
    w.buildCode = 3
    assert.equal(await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json'), 1)
    assert.match(w.err.at(-1) ?? '', /the build failed \(exit 3\)/)
    assert.equal(existsSync(join(w.home, 'run', 'catalog.json')), false)
  })

  it('lists the entries', async () => {
    await run(w, 'publish', '--id', '185-B', '--checkout', w.checkout, '--json')
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    w.out.length = 0
    assert.equal(await run(w, 'list', '--json', '--config', w.config), 0)
    assert.deepEqual(JSON.parse(w.out[0] ?? ''), [
      { id: '185-A', url: 'https://preview.example.dev/?poc=185-A', commit: SHA, published_at: catalog(w)[0]?.['published' as 'id'] },
      { id: '185-B', url: 'https://preview.example.dev/?poc=185-B', commit: SHA, published_at: catalog(w)[1]?.['published' as 'id'] },
    ])
    assert.match(JSON.parse(w.out[0] ?? '')[0].published_at, /^2026-12-12T\d\d:00[+-]\d\d:\d\d$/)
  })

  it('steps rewrites the steps served, with no build', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--steps', join(w.root, 'steps.md'), '--json')
    const builds = w.runs.length
    writeFileSync(join(w.root, 'fewer.md'), STEPS.split('## A-14')[0] ?? '')
    assert.equal(await run(w, 'steps', '--id', '185-A', '--steps', join(w.root, 'fewer.md'), '--config', w.config), 0)
    assert.equal(w.runs.length, builds)
    assert.deepEqual(catalog(w)[0]?.steps.map(point => point.title), ["A-11 Fiche d'un dispositif"])
    const visible = JSON.parse(readFileSync(join(w.home, 'run', 'public', 'catalog.json'), 'utf8'))
    assert.equal(visible[0].steps.length, 1)
    assert.equal(await run(w, 'steps', '--id', 'gone', '--steps', join(w.root, 'fewer.md'), '--config', w.config), 1)
    assert.equal(await run(w, 'steps', '--id', '185-A', '--steps', join(w.root, 'none.md'), '--config', w.config), 2)
  })

  it('unpublish drops the entry and its build, and an absent id is no error', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    assert.equal(await run(w, 'unpublish', '--id', '185-A', '--config', w.config), 0)
    assert.deepEqual(catalog(w), [])
    assert.equal(existsSync(join(w.home, 'site', '185-A')), false)
    assert.doesNotMatch(readFileSync(join(w.home, 'run', 'Caddyfile'), 'utf8'), /185-A/)
    assert.equal(await run(w, 'unpublish', '--id', '185-A', '--config', w.config), 0)
  })

  it('refuses a wrong call with exit 2', async () => {
    assert.equal(await run(w), 2)
    assert.equal(await run(w, 'publish', '--id', '../x', '--checkout', w.checkout), 2)
    assert.equal(await run(w, 'publish', '--id', 'x', '--checkout', 'relative'), 2)
    assert.equal(await run(w, 'publish', '--id', 'x', '--checkout', join(w.root, 'none')), 2)
    assert.equal(await run(w, 'publish', '--id', 'x', '--checkout', w.checkout, '--bogus', '1'), 2)
    assert.equal(await run(w, 'publish', '--id'), 2)
    assert.equal(await run(w, 'publish', 'loose'), 2)
    assert.equal(await run(w, 'list', '--json'), 2)
  })

  it('a checkout without configuration, or without an API to relay, fails', async () => {
    rmSync(w.config)
    assert.equal(await run(w, 'publish', '--id', 'x', '--checkout', w.checkout, '--json'), 1)
    assert.match(w.err.at(-1) ?? '', /no preview configuration/)
    writeFileSync(w.config, JSON.stringify(CONFIG))
    rmSync(join(w.checkout, '.env.development'))
    assert.equal(await run(w, 'publish', '--id', 'x', '--checkout', w.checkout, '--json'), 1)
    assert.match(w.err.at(-1) ?? '', /no API to relay/)
  })
})

describe('up and down', () => {
  let w: World
  beforeEach(() => (w = world()))
  afterEach(() => rmSync(w.root, { recursive: true, force: true }))

  it('starts the router and the tunnel once, and down stops both', async () => {
    mkdirSync(join(w.home, 'run'), { recursive: true })
    writeFileSync(join(w.home, 'run', 'tunnel.token'), 'secret')
    assert.equal(await run(w, 'up', '--config', w.config), 0)
    assert.equal(await run(w, 'up', '--config', w.config), 0)
    assert.deepEqual(w.started.map(line => line.split(' ')[0]), ['caddy', 'cloudflared'])
    assert.equal(await run(w, 'down', '--config', w.config), 0)
    assert.equal(w.killed.length, 2)
    assert.equal(existsSync(join(w.home, 'run', 'caddy.pid')), false)
  })

  it('a pid now held by another program is not ours', async () => {
    mkdirSync(join(w.home, 'run'), { recursive: true })
    writeFileSync(join(w.home, 'run', 'caddy.pid'), '7')
    w.processes.set(7, 'something else')
    assert.equal(await run(w, 'down', '--config', w.config), 0)
    assert.deepEqual(w.killed, [])
  })
})

describe('the configuration', () => {
  const valid = JSON.stringify(CONFIG)
  const broken = (change: (config: Record<string, unknown>) => void): string => {
    const config = JSON.parse(valid) as Record<string, unknown>
    change(config)
    return JSON.stringify(config)
  }

  it('reads every key', () => {
    const config = parseConfig(valid, 'x')
    assert.equal(config.local.port, 8790)
    assert.deepEqual(config.access, { team: 'example', emails: ['someone@example.com'], account: 'example' })
    assert.deepEqual(config.sweep, ['vite --config node_modules/.phone-link'])
    const bare = parseConfig(broken(c => (delete c['local'], delete c['api_relay'], delete c['sweep'])), 'x')
    assert.equal(bare.local.address, '127.0.0.1:8790')
    assert.equal(bare.apiRelay, undefined)
  })

  it('names the first wrong key', () => {
    const cases: [string, RegExp][] = [
      ['{', /not JSON/],
      ['[]', /not an object/],
      [broken(c => (c['base_url'] = 'http://x')), /base_url must be https/],
      [broken(c => (c['host'] = 'other.dev')), /not the host of base_url/],
      [broken(c => (c['local'] = '0.0.0.0:80')), /local must be/],
      [broken(c => ((c['access'] as Record<string, unknown>)['policy'] = { emails: [] })), /access\.policy\.emails/],
      [broken(c => ((c['build'] as Record<string, unknown>)['env'] = { A: 1 })), /build\.env\.A/],
      [broken(c => ((c['build'] as Record<string, unknown>)['command'] = 'npm run build')), /build\.command/],
      [broken(c => (c['api_relay'] = {})), /neither from nor to/],
      [broken(c => (c['api_relay'] = { to: 'ftp://x' })), /api_relay\.to/],
      [broken(c => (c['sweep'] = [''])), /sweep\[0\]/],
    ]
    for (const [raw, message] of cases) assert.throws(() => parseConfig(raw, 'x'), message)
  })

  it('reads the API from the most local env file, else api_relay.to', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-env-'))
    writeFileSync(join(dir, '.env'), 'API=https://far\n')
    writeFileSync(join(dir, '.env.local'), 'API=\nAPI="https://near"\n')
    assert.equal(envValue(dir, 'API'), 'https://near')
    assert.equal(envValue(dir, 'NONE'), undefined)
    rmSync(dir, { recursive: true })
  })
})

describe('the steps', () => {
  it('reads points, their lines and a block before the first point', () => {
    const points = parseSteps('loose line\n## B-2 Title — /a?demo=x\n- one\ntwo\n## C-3 No path\n')
    assert.deepEqual(points, [
      { title: '', path: '', steps: ['loose line'] },
      { title: 'B-2 Title', path: '/a?demo=x', steps: ['one', 'two'] },
      { title: 'C-3 No path', path: '', steps: [] },
    ])
    assert.deepEqual(pointsOf(points, 'https://p.dev', '171A+175C').map(point => point.link), ['https://p.dev/a?demo=x&poc=171A%2B175C', 'https://p.dev/?poc=171A%2B175C'])
  })
})

describe('provision and destroy', () => {
  let w: World
  beforeEach(() => (w = world()))
  afterEach(() => rmSync(w.root, { recursive: true, force: true }))

  function fake(records: unknown[], answers: Record<string, ApiAnswer> = {}): { calls: string[]; engine: string[]; state: Record<string, string> } {
    const calls: string[] = []
    const engine: string[] = []
    const state: Record<string, string> = {}
    w.cloudflare = {
      accountId: 'acc',
      call: async (method, path) => {
        calls.push(`${method} ${path}`)
        const fixed = answers[`${method} ${path}`]
        if (fixed !== undefined) return fixed
        if (method === 'GET' && path.endsWith('/organizations')) return { success: false, status: 404, message: 'none' }
        if (method === 'GET' && path.endsWith('/token')) return { success: true, result: 'tunnel-secret' }
        if (method === 'GET') return { success: true, result: [] }
        return { success: true, result: { id: `${method}-id`, auth_domain: 'example.cloudflareaccess.com', aud: 'aud-1' } }
      },
      engine: async (request, write) => {
        engine.push(`${write ? 'write' : 'read'} ${request.command} ${JSON.stringify(request.args)} ${request.account}`)
        if (request.command === 'dns-get') return records.length === 0 ? { code: 2, stdout: '', stderr: 'cf: no record' } : { code: 0, stdout: JSON.stringify(records), stderr: '' }
        return { code: 0, stdout: 'created', stderr: '' }
      },
      save: values => Object.assign(state, values),
      state: () => state,
      saveToken: secret => (state['token'] = secret),
      dropToken: () => delete state['token'],
      out: line => w.out.push(line),
    }
    return { calls, engine, state }
  }

  it('guards the address before it answers: Access, then the tunnel, then the record through the cloudflare engine', async () => {
    const { calls, engine, state } = fake([])
    assert.equal(await run(w, 'provision', '--config', w.config), 0, w.err.join('\n'))
    const posts = calls.filter(call => !call.startsWith('GET'))
    assert.deepEqual(posts, [
      'POST /accounts/acc/access/organizations',
      'POST /accounts/acc/access/identity_providers',
      'POST /accounts/acc/access/apps',
      'POST /accounts/acc/cfd_tunnel',
      'PUT /accounts/acc/cfd_tunnel/POST-id/configurations',
    ])
    assert.deepEqual(engine, [
      'read dns-get {"zone":"example.dev","record":"preview.example.dev","json":true} example',
      'write dns-create {"zone":"example.dev","name":"preview.example.dev","type":"CNAME","content":"POST-id.cfargotunnel.com","proxied":true,"comment":"preview address (preview plugin)"} example',
    ])
    assert.equal(state['token'], 'tunnel-secret')
    assert.equal(state['audience'], 'aud-1')
  })

  it('leaves a record of another target untouched', async () => {
    fake([{ type: 'A', content: '203.0.113.1', id: 'r1' }])
    assert.equal(await run(w, 'provision', '--config', w.config), 1)
    assert.match(w.err.at(-1) ?? '', /already has a record \(A 203\.0\.113\.1\): not touched/)
  })

  it('reports a refusal of the API without the account id', async () => {
    fake([], { 'GET /accounts/acc/access/identity_providers': { success: false, status: 403, message: '10000: forbidden' } })
    assert.equal(await run(w, 'provision', '--config', w.config), 1)
    assert.equal(w.err.at(-1), 'preview: GET /accounts/<account>/access/identity_providers refused 403 10000: forbidden')
  })

  it('destroy removes the record, the tunnel and the application it made', async () => {
    const { calls, engine, state } = fake([])
    Object.assign(state, { zone: 'example.dev', record: 'r1', tunnel: 't1', application: 'a1', token: 'x' })
    assert.equal(await run(w, 'destroy', '--config', w.config), 0)
    assert.deepEqual(engine, ['write dns-delete {"zone":"example.dev","record":"r1"} example'])
    assert.deepEqual(calls, ['DELETE /accounts/acc/cfd_tunnel/t1/connections', 'DELETE /accounts/acc/cfd_tunnel/t1', 'DELETE /accounts/acc/access/apps/a1'])
    assert.equal(state['token'], undefined)
  })

  it('needs an account', async () => {
    fake([])
    writeFileSync(w.config, JSON.stringify({ ...CONFIG, access: { team: 'example', policy: { emails: ['a@example.com'] } } }))
    assert.equal(await run(w, 'provision', '--config', w.config), 1)
    assert.match(w.err.at(-1) ?? '', /access\.account/)
  })
})

describe('a link of its own', () => {
  let w: World
  beforeEach(() => (w = world()))
  afterEach(() => rmSync(w.root, { recursive: true, force: true }))

  it('starts a quick tunnel and Vite, prints the address, lists it and stops both', async () => {
    mkdirSync(join(w.checkout, 'node_modules', '.bin'), { recursive: true })
    writeFileSync(join(w.checkout, 'node_modules', '.bin', 'vite'), '')
    assert.equal(await run(w, 'link', '--checkout', w.checkout, '--port', '5185'), 0, w.err.join('\n'))
    assert.equal(w.out.at(-1), 'https://quick-words-here.trycloudflare.com')
    assert.ok(existsSync(join(w.checkout, 'node_modules', '.phone-link', 'vite.config.mjs')))
    w.out.length = 0
    assert.equal(await run(w, 'links', '--config', w.config), 0)
    assert.match(w.out[0] ?? '', /^5185\thttps:\/\/quick-words-here\.trycloudflare\.com\t/)
    assert.equal(await run(w, 'unlink', '--port', '5185', '--config', w.config), 0)
    assert.equal(w.killed.length, 2)
    w.out.length = 0
    await run(w, 'links', '--config', w.config)
    assert.deepEqual(w.out, [])
  })

  it('refuses a taken port and a checkout without Vite', async () => {
    assert.equal(await run(w, 'link', '--checkout', w.checkout, '--port', '5185'), 1)
    assert.match(w.err.at(-1) ?? '', /no node_modules/)
    mkdirSync(join(w.checkout, 'node_modules', '.bin'), { recursive: true })
    writeFileSync(join(w.checkout, 'node_modules', '.bin', 'vite'), '')
    w.listening = true
    assert.equal(await run(w, 'link', '--checkout', w.checkout, '--port', '5185'), 1)
    assert.match(w.err.at(-1) ?? '', /port 5185 is taken/)
    assert.equal(await run(w, 'link', '--checkout', w.checkout, '--port', '80'), 2)
  })
})
