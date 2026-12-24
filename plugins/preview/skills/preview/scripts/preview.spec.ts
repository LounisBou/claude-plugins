// preview.sh's commands on a fake build, a fake router and a fake Cloudflare: what they print, write and start.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import type { ApiAnswer, CloudflareDeps } from './lib/cloudflare.ts'
import { parseConfig } from './lib/config.ts'
import { parseSteps, pointsOf } from './lib/steps.ts'
import { processDeps } from './lib/adapters.ts'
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
  readonly runs: { argv: readonly string[]; env: Readonly<Record<string, string>>; seconds: number | undefined }[]
  readonly started: string[]
  readonly killed: number[]
  readonly processes: Map<number, string>
  buildCode: number
  installCode: number
  reloadCode: number
  listening: boolean
  /** The followed branch's head on origin, and the branch the checkout is on. */
  head: string
  branch: string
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
  return { root, checkout, home: join(root, 'home'), config, out: [], err: [], runs: [], started: [], killed: [], processes: new Map(), buildCode: 0, installCode: 0, reloadCode: 0, listening: false, head: SHA, branch: 'feat/x' }
}

function depsOf(w: World): Deps {
  let pid = 100
  return {
    env: { PREVIEW_HOME: w.home },
    web: WEB,
    out: line => w.out.push(line),
    err: line => w.err.push(line),
    run: async (argv, _cwd, env, log, seconds) => {
      w.runs.push({ argv, env, seconds })
      if (argv[0] === 'caddy') return w.reloadCode
      if (argv[0] === 'fake-install') return w.installCode
      const out = argv.find(word => word.startsWith('--out='))?.slice(6) ?? ''
      writeFileSync(log, 'building\n')
      if (w.buildCode !== 0) return w.buildCode
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'index.html'), '<head><link rel="manifest" href="/m.json"></head><body>app</body>')
      writeFileSync(join(out, 'favicon-32x32.png'), 'icon')
      return 0
    },
    git: (_checkout, args) => {
      if (args[0] === 'ls-remote') return `${w.head}\trefs/heads/feat/x`
      if (args.join(' ') === 'rev-parse HEAD') return w.head
      if (args[0] === 'log') return 'the subject'
      return w.branch
    },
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

/** A run with its own environment: no PREVIEW_HOME, the state under `env`'s configuration directory. */
async function runWith(w: World, env: Readonly<Record<string, string>>, ...argv: string[]): Promise<number> {
  return await main(argv, { ...depsOf(w), env })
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

  it('revert puts back the build and the entry the id served before its last publication, or removes the id', async () => {
    const publishAt = (sha: string, id: string, steps: string): Promise<number> => {
      const deps = depsOf(w)
      return main(['publish', '--id', id, '--checkout', w.checkout, '--steps', steps, '--json'], { ...deps, git: (at, args) => (args.join(' ') === 'rev-parse HEAD' ? sha : deps.git(at, args)) })
    }
    const next = 'b'.repeat(40)
    const other = join(w.root, 'next.md')
    writeFileSync(other, '## A-14 Pastilles — /devices?demo=pastilles\n- elle part\n## A-20 Nouveau — /new\n- là\n')
    const page = (): string => readFileSync(join(w.home, 'site', '185-A', 'index.html'), 'utf8')
    assert.equal(await publishAt(SHA, '185-A', join(w.root, 'steps.md')), 0, w.err.join('\n'))
    const before = catalog(w)
    assert.equal(await publishAt(next, '185-A', other), 0)
    assert.equal(await run(w, 'revert', '--id', '185-A'), 0, w.err.join('\n'))
    assert.deepEqual(catalog(w), before)
    assert.equal(page().includes(SHA) && !page().includes(next), true)
    assert.match(readFileSync(join(w.home, 'run', 'public', 'catalog.json'), 'utf8'), new RegExp(SHA))
    assert.deepEqual(JSON.parse(w.out.at(-1) ?? ''), { id: '185-A', url: 'https://preview.example.dev/?poc=185-A', commit: SHA, published_at: (before[0] as unknown as { published: string }).published })
    assert.equal(await run(w, 'revert', '--id', '185-A'), 1, 'a publication is reverted once')
    assert.deepEqual(catalog(w), before)
    // A point validated while the new build was up does not come back with the previous one.
    assert.equal(await publishAt(next, '185-A', other), 0)
    assert.equal(await run(w, 'steps', '--id', '185-A', '--steps', other), 0)
    assert.equal(await run(w, 'revert', '--id', '185-A'), 0)
    assert.deepEqual(catalog(w)[0]?.steps.map(point => point.title.split(' ')[0]), ['A-14'])
    assert.equal(await publishAt(next, '185-B', other), 0)
    assert.equal(await run(w, 'revert', '--id', '185-B'), 0)
    assert.deepEqual(JSON.parse(w.out.at(-1) ?? ''), { id: '185-B', commit: null })
    assert.deepEqual([catalog(w).map(entry => entry.id), existsSync(join(w.home, 'site', '185-B'))], [['185-A'], false])
    assert.equal(await publishAt(next, '185-A', other), 0)
    assert.equal(await run(w, 'unpublish', '--id', '185-A'), 0)
    assert.equal(await run(w, 'revert', '--id', '185-A'), 1, 'unpublish keeps nothing to bring back')
    assert.equal(existsSync(join(w.home, 'site', '.185-A.previous')), false)
  })

  it('after a publication, unpublish, list and steps find its configuration with no --config', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    w.out.length = 0
    assert.equal(await run(w, 'list', '--json'), 0, w.err.join('\n'))
    assert.deepEqual(JSON.parse(w.out[0] ?? '').map((entry: { id: string }) => entry.id), ['185-A'])
    assert.equal(await run(w, 'steps', '--id', '185-A', '--steps', join(w.root, 'steps.md')), 0, w.err.join('\n'))
    assert.equal(catalog(w)[0]?.steps.length, 2)
    assert.equal(await run(w, 'unpublish', '--id', '185-A'), 0, w.err.join('\n'))
    assert.deepEqual(catalog(w), [])
  })

  it('with no PREVIEW_HOME, the one address under the plugin state is found; two need --config', async () => {
    const env = { CLAUDE_CONFIG_DIR: join(w.root, 'claude') }
    assert.equal(await runWith(w, env, 'list', '--json'), 2)
    assert.match(w.err.at(-1) ?? '', /no address published yet/)
    assert.equal(await runWith(w, env, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json'), 0, w.err.join('\n'))
    w.out.length = 0
    assert.equal(await runWith(w, env, 'list', '--json'), 0, w.err.join('\n'))
    assert.equal(JSON.parse(w.out[0] ?? '')[0].url, 'https://preview.example.dev/?poc=185-A')
    const other = join(w.root, 'other.json')
    writeFileSync(other, JSON.stringify({ ...CONFIG, base_url: 'https://other.example.dev', host: 'other.example.dev', local: '127.0.0.1:8792' }))
    assert.equal(await runWith(w, env, 'publish', '--id', '185-B', '--checkout', w.checkout, '--config', other, '--json'), 0, w.err.join('\n'))
    assert.equal(await runWith(w, env, 'list', '--json'), 2)
    assert.match(w.err.at(-1) ?? '', /several addresses \(other\.example\.dev, preview\.example\.dev\)/)
  })

  it('its own router on local is no obstacle: publishing again reloads it; up refuses a foreign listener', async () => {
    assert.equal(await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json'), 0, w.err.join('\n'))
    w.listening = true
    w.runs.length = 0
    assert.equal(await run(w, 'publish', '--id', '185-B', '--checkout', w.checkout, '--json'), 0, w.err.join('\n'))
    assert.ok(w.runs.some(entry => entry.argv[0] === 'caddy' && entry.argv[1] === 'reload'))
    assert.equal(await run(w, 'up', '--config', w.config), 0, w.err.join('\n'))
    assert.equal(await run(w, 'down', '--config', w.config), 0)
    assert.equal(await run(w, 'up', '--config', w.config), 1)
    assert.match(w.err.at(-1) ?? '', /127\.0\.0\.1:8790 is held by another program than the router of /)
    assert.equal(w.started.filter(line => line.startsWith('caddy run')).length, 1)
  })

  it('a program other than its router on local stops the publication before anything is written', async () => {
    w.listening = true
    assert.equal(await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json'), 1)
    assert.match(w.err.at(-1) ?? '', /127\.0\.0\.1:8790 is held by another program than the router of .*: set PREVIEW_HOME/)
    assert.deepEqual(w.runs, [])
    assert.equal(existsSync(join(w.home, 'run', 'catalog.json')), false)
    assert.equal(existsSync(join(w.home, 'site', '185-A')), false)
    assert.deepEqual(w.started, [])
  })

  it('unpublish from a home whose router is not the one on local is refused, and the id stays served', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    w.listening = true
    assert.equal(await runWith(w, { CLAUDE_CONFIG_DIR: join(w.root, 'claude') }, 'unpublish', '--id', '185-A', '--config', w.config), 1)
    assert.match(w.err.at(-1) ?? '', /127\.0\.0\.1:8790 is held by another program than the router of .*: set PREVIEW_HOME/)
    assert.deepEqual(catalog(w).map(entry => entry.id), ['185-A'])
  })

  it('an API in the checkout\'s env files that is no single http(s) address fails and changes nothing served', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    const before = readFileSync(join(w.home, 'run', 'catalog.json'), 'utf8')
    const router = readFileSync(join(w.home, 'run', 'Caddyfile'), 'utf8')
    for (const value of ['http://127.0.0.1:1 http://evil.example:80', 'http://api.example.local/{', 'http://api.example.local/"x', 'https://api.example.com/api', 'https://api.example.com?x=1', 'http://localhost:port']) {
      writeFileSync(join(w.checkout, '.env.development'), `VITE_API_BASE_URI=${value}\n`)
      assert.equal(await run(w, 'publish', '--id', '185-B', '--checkout', w.checkout, '--json'), 1, value)
      assert.match(w.err.at(-1) ?? '', /VITE_API_BASE_URI in the checkout's \.env files is no http\(s\) address of scheme, host and port only/)
    }
    assert.equal(readFileSync(join(w.home, 'run', 'catalog.json'), 'utf8'), before)
    assert.equal(readFileSync(join(w.home, 'run', 'Caddyfile'), 'utf8'), router)
    assert.equal(existsSync(join(w.home, 'site', '185-B')), false)
  })

  it('two publications started together run one after the other, and both ids are served', async () => {
    // A preview process is alive under its pid, as `ps` shows it
    w.processes.set(process.pid, 'node preview.ts publish')
    const deps = depsOf(w)
    const events: string[] = []
    const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5))
    const slow: Deps = {
      ...deps,
      sleep: tick,
      run: async (argv, cwd, env, log) => {
        if (argv[0] !== 'fake-build') return await deps.run(argv, cwd, env, log)
        const id = argv[1]?.split('/')[2]
        events.push(`start ${id}`)
        await tick()
        await tick()
        events.push(`end ${id}`)
        return await deps.run(argv, cwd, env, log)
      },
    }
    const publish = async (id: string): Promise<number> => await main(['publish', '--id', id, '--checkout', w.checkout, '--json'], slow)
    assert.deepEqual(await Promise.all([publish('185-A'), publish('185-B')]), [0, 0], w.err.join('\n'))
    assert.deepEqual(events, ['start 185-A', 'end 185-A', 'start 185-B', 'end 185-B'])
    assert.deepEqual(catalog(w).map(entry => entry.id), ['185-A', '185-B'])
    assert.match(readFileSync(join(w.home, 'run', 'Caddyfile'), 'utf8'), /poc=185-A[\s\S]*poc=185-B/)

    // A holder that stays: refused after the bound, nothing built
    writeFileSync(join(w.home, 'run', 'publication.pid'), '7')
    w.processes.set(7, 'node preview.ts publish')
    w.runs.length = 0
    assert.equal(await run(w, 'publish', '--id', '185-C', '--checkout', w.checkout, '--json'), 1)
    assert.match(w.err.at(-1) ?? '', /another publication .* after 10 minutes/)
    assert.deepEqual(w.runs, [])
    // A holder that died is taken over
    w.processes.delete(7)
    assert.equal(await run(w, 'publish', '--id', '185-C', '--checkout', w.checkout, '--json'), 0, w.err.join('\n'))
  })

  it('steps, unpublish and up wait their turn: behind a holder that stays they are refused and write nothing', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--steps', join(w.root, 'steps.md'), '--json')
    writeFileSync(join(w.root, 'fewer.md'), STEPS.split('## A-14')[0] ?? '')
    writeFileSync(join(w.home, 'run', 'publication.pid'), '7')
    w.processes.set(7, 'node preview.ts publish')
    const written = (): string[] => ['catalog.json', 'Caddyfile'].map(name => readFileSync(join(w.home, 'run', name), 'utf8'))
    const before = written()
    const started = w.started.length
    w.runs.length = 0
    for (const argv of [['steps', '--id', '185-A', '--steps', join(w.root, 'fewer.md')], ['unpublish', '--id', '185-A'], ['up']]) {
      assert.equal(await run(w, ...argv, '--config', w.config), 1, argv[0])
      assert.match(w.err.at(-1) ?? '', /another publication still holds/, argv[0])
    }
    assert.deepEqual(written(), before)
    assert.ok(existsSync(join(w.home, 'site', '185-A')))
    assert.deepEqual(w.runs, [])
    assert.equal(w.started.length, started)
  })

  it('revert waits its turn: started with a publication it runs after it, and the catalogue keeps both', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    w.processes.set(process.pid, 'node preview.ts publish')
    const deps = depsOf(w)
    const events: string[] = []
    const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5))
    const slow: Deps = {
      ...deps,
      sleep: tick,
      out: line => events.push(`answer ${(JSON.parse(line) as { id: string }).id}`),
      run: async (argv, cwd, env, log) => {
        if (argv[0] === 'fake-build') {
          events.push('build starts')
          await tick()
          await tick()
          events.push('build ends')
        }
        return await deps.run(argv, cwd, env, log)
      },
    }
    const publication = main(['publish', '--id', '185-B', '--checkout', w.checkout, '--json'], slow)
    const reversal = main(['revert', '--id', '185-A', '--config', w.config], slow)
    assert.deepEqual(await Promise.all([publication, reversal]), [0, 0], w.err.join('\n'))
    assert.deepEqual(events, ['build starts', 'build ends', 'answer 185-B', 'answer 185-A'])
    assert.deepEqual(catalog(w).map(entry => entry.id).sort(), ['185-A', '185-B'])
    assert.match(readFileSync(join(w.home, 'run', 'Caddyfile'), 'utf8'), /poc=185-B/)

    // Behind a holder that stays it is refused, and the publication it would undo stays
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    writeFileSync(join(w.home, 'run', 'publication.pid'), '7')
    w.processes.set(7, 'node preview.ts publish')
    const before = readFileSync(join(w.home, 'run', 'catalog.json'), 'utf8')
    assert.equal(await run(w, 'revert', '--id', '185-A', '--config', w.config), 1)
    assert.match(w.err.at(-1) ?? '', /another publication still holds/)
    assert.equal(readFileSync(join(w.home, 'run', 'catalog.json'), 'utf8'), before)
    assert.ok(existsSync(join(w.home, 'site', '.185-A.previous')))
  })

  it('steps reads its file once it is its turn, not before the wait', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    const file = join(w.root, 'validated.md')
    writeFileSync(file, STEPS)
    writeFileSync(join(w.home, 'run', 'publication.pid'), '7')
    w.processes.set(7, 'node preview.ts publish')
    // A point is validated while this call waits, then the holder ends
    const sleep = async (): Promise<void> => {
      writeFileSync(file, STEPS.split('## A-14')[0] ?? '')
      w.processes.delete(7)
    }
    assert.equal(await main(['steps', '--id', '185-A', '--steps', file, '--config', w.config], { ...depsOf(w), sleep }), 0, w.err.join('\n'))
    assert.deepEqual(catalog(w)[0]?.steps.map(point => point.title), ["A-11 Fiche d'un dispositif"])
  })

  it('a catalogue entry whose api is no single http(s) address is refused', async () => {
    await run(w, 'publish', '--id', '185-A', '--checkout', w.checkout, '--json')
    const entries = catalog(w)
    writeFileSync(join(w.home, 'run', 'catalog.json'), JSON.stringify([{ ...entries[0], api: 'http://a.example http://evil.example' }]))
    assert.equal(await run(w, 'list', '--json'), 1)
    assert.match(w.err.at(-1) ?? '', /the catalogue entry 185-A has an api that is no http\(s\) address of scheme, host and port only: cut that api/)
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

describe('follow', () => {
  let w: World
  beforeEach(() => (w = world()))
  afterEach(() => rmSync(w.root, { recursive: true, force: true }))

  it('republishes only when the branch moved, on a home another tool started, reached through a link', async () => {
    // The home of a router already running, which the plugin's own address for the host is a link to
    mkdirSync(join(w.home, 'run'), { recursive: true })
    const old = realpathSync(w.home)
    writeFileSync(join(old, 'run', 'caddy.pid'), '7')
    w.processes.set(7, `caddy run --config ${join(old, 'run', 'Caddyfile')} --adapter caddyfile`)
    w.listening = true
    // That tool's own web files, which it routes to and publishes again beside the plugin
    mkdirSync(join(old, 'web'))
    writeFileSync(join(old, 'web', 'banner.js'), 'the other banner')
    const claude = join(w.root, 'claude')
    mkdirSync(join(claude, 'preview'), { recursive: true })
    symlinkSync(old, join(claude, 'preview', 'preview.example.dev'))
    writeFileSync(w.config, JSON.stringify({ ...CONFIG, build: { ...CONFIG.build, install: ['fake-install'] } }))
    writeFileSync(join(w.checkout, '.nvmrc'), 'v1.2.3\n')
    const node = join(w.root, '.nvm', 'versions', 'node', 'v1.2.3', 'bin')
    mkdirSync(node, { recursive: true })
    const env = { CLAUDE_CONFIG_DIR: claude, HOME: w.root, PATH: '/usr/bin' }
    const look = async (): Promise<number> => await runWith(w, env, 'follow', '--checkout', w.checkout, '--id', 'x', '--branch', 'feat/x')
    const ran = (): (string | undefined)[] => w.runs.splice(0).map(entry => entry.argv[0])

    assert.equal(await look(), 0, w.err.join('\n'))
    assert.match(w.runs[0]?.env['PATH'] ?? '', new RegExp(`^${node}:/usr/bin$`))
    assert.deepEqual(ran(), ['fake-install', 'fake-build', 'caddy'])
    assert.equal(catalog(w)[0]?.commit, SHA)
    const router = readFileSync(join(old, 'run', 'Caddyfile'), 'utf8')
    assert.ok(router.includes(`root * "${join(old, 'web')}"`))
    assert.ok(!router.includes(join(old, 'run', 'web')))
    assert.equal(readFileSync(join(old, 'web', 'banner.js'), 'utf8'), 'the other banner')

    assert.equal(await look(), 0)
    assert.deepEqual(ran(), [])

    w.head = 'b'.repeat(40)
    w.buildCode = 3
    assert.equal(await look(), 1)
    assert.match(w.err.at(-1) ?? '', / x: the build failed \(exit 3\)/)
    assert.deepEqual(ran(), ['fake-install', 'fake-build'])
    // A head that does not build is not built again at the next look
    assert.equal(await look(), 0)
    assert.deepEqual(ran(), [])

    w.head = 'c'.repeat(40)
    w.branch = 'someone-elses'
    assert.equal(await look(), 1)
    assert.match(w.err.at(-1) ?? '', /is not on feat\/x/)
    assert.deepEqual(ran(), [])

    w.branch = 'feat/x'
    w.buildCode = 0
    assert.equal(await look(), 0, w.err.join('\n'))
    assert.equal(catalog(w)[0]?.commit, w.head)
  })

  const look = async (): Promise<number> => await run(w, 'follow', '--id', 'x', '--checkout', w.checkout, '--branch', 'feat/x')
  const installing = (): void => writeFileSync(w.config, JSON.stringify({ ...CONFIG, build: { ...CONFIG.build, install: ['fake-install'] } }))

  it('leaves the checkout alone while another look runs', async () => {
    mkdirSync(join(w.home, 'run'), { recursive: true })
    writeFileSync(join(w.home, 'run', 'follow-x.pid'), '7')
    w.processes.set(7, 'node preview.ts follow')
    assert.equal(await look(), 0, w.err.join('\n'))
    assert.deepEqual([w.runs, w.out], [[], []])
    assert.equal(readFileSync(join(w.home, 'run', 'follow-x.pid'), 'utf8'), '7')
  })

  it('gives the install 30 minutes, and tries a failed one again at the next look', async () => {
    installing()
    // Under the node .nvmrc pins, the runner is wrapped: the deadline must pass through
    writeFileSync(join(w.checkout, '.nvmrc'), 'v1.2.3\n')
    mkdirSync(join(w.root, '.nvm', 'versions', 'node', 'v1.2.3', 'bin'), { recursive: true })
    const env = { PREVIEW_HOME: w.home, HOME: w.root }
    w.installCode = 124
    assert.equal(await runWith(w, env, 'follow', '--id', 'x', '--checkout', w.checkout, '--branch', 'feat/x'), 1)
    assert.match(w.err.at(-1) ?? '', /the install failed \(exit 124\)/)
    assert.deepEqual(w.runs.map(entry => [entry.argv[0], entry.seconds]), [['fake-install', 1800]])
    assert.equal(existsSync(join(w.home, 'run', 'x.sha')), false)
    w.installCode = 0
    assert.equal(await look(), 0, w.err.join('\n'))
    assert.equal(catalog(w)[0]?.commit, SHA)
  })

  it('publishes an unpublished id again at its next look', async () => {
    assert.equal(await look(), 0, w.err.join('\n'))
    assert.equal(await run(w, 'unpublish', '--id', 'x', '--config', w.config), 0, w.err.join('\n'))
    assert.deepEqual(catalog(w), [])
    assert.equal(await look(), 0, w.err.join('\n'))
    assert.equal(catalog(w)[0]?.commit, SHA)
  })
})

// The real runner, on real processes: a fake one cannot show a deadline
describe('a command under a deadline', () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'preview-run-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  // A command whose own child would hang for long, its pid written to `grandchild`
  const HUNG = ['bash', '-c', 'sleep 30 & echo $! > grandchild; wait']
  const until = async (done: () => boolean): Promise<boolean> => {
    for (let at = 0; at < 100 && !done(); at++) await new Promise(resolve => setTimeout(resolve, 50))
    return done()
  }
  const alive = (): boolean => {
    try {
      return process.kill(Number(readFileSync(join(dir, 'grandchild'), 'utf8')), 0)
    } catch {
      return false
    }
  }

  it('is cut past it with what it started, and answers 124', async () => {
    const begun = Date.now()
    assert.equal(await processDeps().run(HUNG, dir, {}, join(dir, 'log'), 1), 124)
    assert.ok(Date.now() - begun < 10_000, 'it ran to its end')
    assert.ok(await until(() => !alive()), 'its child survived')
  })

  it('is cut with what it started when this process is told to stop', async () => {
    const script = `const { processDeps } = await import(${JSON.stringify(join(import.meta.dirname, 'lib', 'adapters.ts'))})
await processDeps().run(${JSON.stringify(HUNG)}, ${JSON.stringify(dir)}, {}, ${JSON.stringify(join(dir, 'log'))}, 60)`
    const follower = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], { stdio: 'ignore' })
    const ended = new Promise(resolve => follower.on('close', (_code, signal) => resolve(signal)))
    assert.ok(await until(() => existsSync(join(dir, 'grandchild')) && readFileSync(join(dir, 'grandchild'), 'utf8').endsWith('\n')))
    follower.kill('SIGTERM')
    assert.equal(await ended, 'SIGTERM')
    assert.ok(await until(() => !alive()), 'the command survived its follower')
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

  type Request = { request: { command: string; args: Record<string, unknown>; account: string }; write: boolean }

  function fake(records: Record<string, unknown>[], answers: Record<string, ApiAnswer> = {}, refusal?: { code: number; stderr: string }): { calls: string[]; engine: string[]; requests: Request[]; records: Record<string, unknown>[]; state: Record<string, string> } {
    const calls: string[] = []
    const engine: string[] = []
    const requests: Request[] = []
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
        requests.push({ request, write })
        if (refusal !== undefined) return { ...refusal, stdout: '' }
        const { command, args } = request
        if (command === 'dns-list') return { code: 0, stdout: JSON.stringify(records), stderr: '' }
        if (command === 'dns-create') records.push({ id: `rec-${records.length + 1}`, type: args['type'], name: args['name'], content: args['content'] })
        if (command === 'dns-delete') records.splice(records.findIndex(item => item['id'] === args['record']), 1)
        return { code: 0, stdout: `${command} done`, stderr: '' }
      },
      save: values => Object.assign(state, values),
      state: () => state,
      saveToken: secret => (state['token'] = secret),
      dropToken: () => delete state['token'],
      out: line => w.out.push(line),
    }
    return { calls, engine, requests, records, state }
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
      'read dns-list {"zone":"example.dev","name":"preview.example.dev","json":true} example',
      'write dns-create {"zone":"example.dev","name":"preview.example.dev","type":"CNAME","content":"POST-id.cfargotunnel.com","proxied":true,"comment":"preview address (preview plugin)"} example',
      'read dns-list {"zone":"example.dev","name":"preview.example.dev","json":true} example',
    ])
    assert.equal(state['token'], 'tunnel-secret')
    assert.equal(state['audience'], 'aud-1')
    assert.equal(state['zone'], 'example.dev')
    assert.equal(state['record'], 'rec-1')
  })

  it('destroy deletes the record provision created', async () => {
    const { records, engine } = fake([])
    assert.equal(await run(w, 'provision', '--config', w.config), 0, w.err.join('\n'))
    assert.equal(records.length, 1)
    assert.equal(await run(w, 'destroy', '--config', w.config), 0, w.err.join('\n'))
    assert.equal(engine.at(-1), 'write dns-delete {"zone":"example.dev","record":"rec-1"} example')
    assert.deepEqual(records, [])
  })

  it('an engine refusal of the record lookup is no « no record »: nothing is created', async () => {
    const { engine } = fake([], {}, { code: 2, stderr: 'cf: no zone example.dev on account example' })
    assert.equal(await run(w, 'provision', '--config', w.config), 1)
    assert.equal(w.err.at(-1), 'preview: the cloudflare engine refused dns-list (exit 2): cf: no zone example.dev on account example')
    assert.equal(engine.some(line => line.includes('dns-create')), false)
  })

  const ENGINE = join(import.meta.dirname, '..', '..', '..', '..', 'cloudflare', 'engine')
  it('every request to the cloudflare engine passes its own stdin parser, reads to cf.py and writes to cf-write.py', { skip: existsSync(join(ENGINE, 'cf.py')) ? false : 'the cloudflare plugin is not beside this one' }, async () => {
    const { requests } = fake([])
    assert.equal(await run(w, 'provision', '--config', w.config), 0, w.err.join('\n'))
    assert.equal(await run(w, 'destroy', '--config', w.config), 0, w.err.join('\n'))
    const check = [
      'import json, sys',
      'sys.path.insert(0, sys.argv[1])',
      'import cf',
      'from cflib import stdinjson',
      'parser = cf.build_parser()',
      'out = []',
      'for item in json.load(sys.stdin):',
      '    args = parser.parse_args(stdinjson.build_argv(parser, item["request"]))',
      '    out.append([args.command, cf.is_read(parser, args.command) != item["write"]])',
      'print(json.dumps(out))',
    ].join('\n')
    const answer = JSON.parse(execFileSync('python3', ['-I', '-c', check, ENGINE], { input: JSON.stringify(requests), encoding: 'utf8' }))
    assert.deepEqual(answer, [['dns-list', true], ['dns-create', true], ['dns-list', true], ['dns-delete', true]])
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
    assert.equal(await run(w, 'unlink', '--port', 'abc', '--config', w.config), 2)
    assert.equal(w.killed.length, 0)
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
