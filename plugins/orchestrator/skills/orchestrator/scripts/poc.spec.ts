import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  cites, feedbackOf, main, matching, parseConfig, parsePublished, parseSeen, parseState, problemsOf, statePath, stepsPoints,
  takeoverLines, routeOf, withoutPoint, type Deps, type Page, type Seen,
} from './poc.ts'
import { run, type Ran } from './lib/process.ts'

let dir = ''
test.beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'poc-')) })
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

const NOW = new Date('2026-12-12T15:00:00Z')
const ok = (stdout = ''): Ran => ({ status: 0, stdout, stderr: '' })

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
}

/** A checkout with one commit and its preview configuration; its HEAD. */
function checkout(name: string, config: object = { local: '127.0.0.1:8790', sweep: ['cloudflared.*--url', 'vite.*\\.phone-link'] }): string {
  const path = join(dir, name)
  mkdirSync(join(path, '.claude'), { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', path])
  writeFileSync(join(path, '.claude', 'preview.json'), JSON.stringify(config))
  sh(path, 'add', '-f', join('.claude', 'preview.json'))
  sh(path, 'commit', '-q', '-m', 'one')
  return path
}

/** An open pull request as the github engine's `pr-list --json` gives it. */
const pr = (number: number, base: string, ref: string, sha = '0'.repeat(40)): unknown => ({ number, head: { sha, ref }, base: { ref: base } })

const commit = (path: string, message: string): string => {
  sh(path, 'commit', '-q', '--allow-empty', '-m', message)
  return sh(path, 'rev-parse', 'HEAD')
}

interface World {
  deps: Deps
  readonly calls: string[][]
  readonly pages: Page[][]
  readonly killed: number[]
  seen: (page: Page) => Partial<Seen>
  /** What preview.sh publish gives for the steps' points (default: one link each). */
  points: (points: { point: string; title: string; link: string }[]) => unknown[]
  readonly logins: unknown[]
  prs: Record<string, unknown[]>
  previewStatus: number
  /** The commit each preview id serves. */
  readonly served: Map<string, string>
}

function world(): World {
  const previous = new Map<string, string | undefined>()
  const calls: string[][] = []
  const pages: Page[][] = []
  const killed: number[] = []
  const w: World = {
    calls, pages, killed,
    seen: () => ({}),
    points: points => points,
    logins: [],
    prs: {},
    previewStatus: 0,
    served: new Map(),
    deps: undefined as unknown as Deps,
  }
  const deps: Deps = {
    env: { ORCHESTRATOR_STATE_DIR: join(dir, 'state'), HOME: dir },
    io: { out: () => {}, err: () => {} },
    now: () => NOW,
    run,
    preview: async args => {
      calls.push([...args])
      if (w.previewStatus !== 0) return { status: w.previewStatus, stdout: '', stderr: 'build failed' }
      const id = args[2] ?? ''
      if (args[0] === 'revert') {
        const before = previous.get(id)
        if (before === undefined) w.served.delete(id)
        else w.served.set(id, before)
        return ok(JSON.stringify(before === undefined ? { id, commit: null } : { id, url: `https://preview.example/?poc=${id}`, commit: before, published_at: NOW.toISOString() }))
      }
      if (args[0] !== 'publish') return ok()
      const head = sh(args[4] ?? '', 'rev-parse', 'HEAD')
      previous.set(id, w.served.get(id))
      w.served.set(id, head)
      const points = stepsPoints(readFileSync(args[6] ?? '', 'utf8')).map(point => ({ point, title: `title ${point}`, link: `https://preview.example/${point}?demo=${point}` }))
      return ok(JSON.stringify({ id, url: `https://preview.example/?poc=${id}`, commit: head, points: w.points(points) }))
    },
    openPrs: async repo => ok(JSON.stringify(w.prs[repo] ?? [])),
    browse: async (list, cookie, route, login) => {
      pages.push([...list])
      w.logins.push(login)
      assert.deepEqual([cookie.name, cookie.url, route.origin, route.to], ['poc', 'https://preview.example', 'https://preview.example', 'http://127.0.0.1:8790'])
      return ok(JSON.stringify(list.map(page => ({ key: page.key, width: page.width, status: 200, text: 120, media: 2, console: [], errors: [], capture: page.capture, final: page.url, ...w.seen(page) }))))
    },
    ps: () => '  100 cloudflared tunnel --url http://localhost:5173\n  200 node vite .phone-link\n  300 caddy run\n  400 bash poc.sh sweep .phone-link\n',
    kill: pid => { killed.push(pid) },
    pid: 400,
  }
  return Object.assign(w, { deps })
}

/** One command: `<code>|<stdout>|<stderr>`. */
async function cli(w: World, ...argv: string[]): Promise<string> {
  const out: string[] = []
  const err: string[] = []
  const code = await main(argv, { ...w.deps, io: { out: t => out.push(t), err: t => err.push(t) } })
  return `${code}|${out.join('')}|${err.join('')}`
}

const stateOf = (w: World): ReturnType<typeof parseState> => {
  const path = statePath(w.deps.env, 'p')
  return parseState(readFileSync(path, 'utf8'), path)
}

const steps = (id: string): string => join(dir, 'state', 'poc', 'p', 'steps', `${id}.md`)

async function opened(w: World, a: string, b = a): Promise<void> {
  const args = a === b ? ['--checkout', a] : ['--checkout', `185-A=${a}`, '--checkout', `185-B=${b}`]
  assert.match(await cli(w, 'init', '185', '--variants', '185-A,185-B', ...args, '--project', 'p', '--stack', 'o/f:poc/185'), /^0\|poc set 185 opened in p/)
}

test('the steps: points, a block removed whole, a feedback cited by its id or his words', () => {
  const text = '## A-1 one — /a?demo=x\n- tap : opens\n\n## A-11 eleven — /b\n- swipe : closes F3\n\n## A-2 two — /c\n- see : it\n'
  assert.deepEqual(stepsPoints(text), ['A-1', 'A-11', 'A-2'])
  assert.equal(withoutPoint(text, 'A-1'), '## A-11 eleven — /b\n- swipe : closes F3\n\n## A-2 two — /c\n- see : it\n')
  assert.equal(withoutPoint(text, 'A-11'), '## A-1 one — /a?demo=x\n- tap : opens\n\n## A-2 two — /c\n- see : it\n')
  const item = { id: 'F3', set: '185', target: 'A-11', words: 'La  carte trop petite', said_at: '' }
  assert.equal(cites(text, item), true)
  assert.equal(cites('- x : F30', item), false)
  assert.equal(cites('- agrandie : la carte trop   PETITE avant', item), true)
  assert.equal(cites('- nothing', item), false)
})

test('the parsers: preview config, publish output, browser facts, a state that is not one', () => {
  assert.deepEqual(parseConfig('{"local":"127.0.0.1:1","sweep":["abc"]}', 'c'), { local: '127.0.0.1:1', sweep: ['abc'], consoleIgnore: [] })
  assert.deepEqual(parseConfig('{}', 'c'), { sweep: [], consoleIgnore: [] })
  assert.throws(() => parseConfig(undefined, 'c'), /no preview configuration at c/)
  assert.throws(() => parseConfig('[', 'c'), /c is not JSON/)
  assert.throws(() => parseConfig('[]', 'c'), /not an object/)
  assert.throws(() => parseConfig('{"sweep":"x"}', 'c'), /not a list/)
  assert.throws(() => parseConfig('{"local":1}', 'c'), /not an address/)
  assert.throws(() => parsePublished('built'), /printed no JSON/)
  assert.throws(() => parsePublished('{"id":"a"}'), /without id, url, commit and points/)
  assert.throws(() => parsePublished('{"id":"a","url":"u","commit":"c","points":[{}]}'), /a point without point and link/)
  assert.deepEqual(parsePublished('{"id":"a","url":"u","commit":"c","points":[{"point":"A-1","link":"l"}]}').points, [{ point: 'A-1', title: '', link: 'l' }])
  assert.throws(() => parseSeen('x'), /no JSON/)
  assert.throws(() => parseSeen('{}'), /no list/)
  assert.throws(() => parseSeen('[{}]'), /without key and width/)
  assert.deepEqual(parseSeen('[{"key":"A","width":390}]'), [{ key: 'A', width: 390, status: null, text: 0, media: 0, console: [], errors: [], capture: '' }])
  assert.deepEqual(routeOf('https://preview.example/devices/3?demo=A-14#x', '127.0.0.1:8790'), { origin: 'https://preview.example', to: 'http://127.0.0.1:8790' })
  assert.throws(() => parseState('{', 's'), /s is not JSON/)
  assert.throws(() => parseState('{"version":2}', 's'), /not a poc state of version 1/)
  assert.throws(() => parseState('{"version":1,"project":"p","sets":[{}],"feedback":[],"validated":[]}', 's'), /a set is malformed/)
  assert.throws(() => parseState('{"version":1,"project":"p","sets":[],"feedback":[{}],"validated":[]}', 's'), /a feedback is malformed/)
  assert.throws(() => parseState('{"version":1,"project":"p","sets":[],"feedback":[],"validated":[{}]}', 's'), /a validated point is malformed/)
})

test('a screen fails on a blank page, a console error, a page error, an HTTP error, « Failed to resolve component »', () => {
  const fine: Seen = { key: 'A-1', width: 390, status: 200, text: 10, media: 0, console: [{ type: 'warning', text: 'slow' }], errors: [], capture: '' }
  assert.deepEqual(problemsOf(fine), [])
  assert.deepEqual(problemsOf({ ...fine, text: 0 }), ['blank page'])
  assert.deepEqual(problemsOf({ ...fine, console: [{ type: 'error', text: 'boom' }] }), ['console error: boom'])
  assert.deepEqual(problemsOf({ ...fine, console: [{ type: 'warning', text: '[Vue warn]: Failed to resolve component: Carte' }] }), ['Failed to resolve component: [Vue warn]: Failed to resolve component: Carte'])
  assert.deepEqual(problemsOf({ ...fine, errors: ['TypeError: x'] }), ['page error: TypeError: x'])
  assert.deepEqual(problemsOf({ ...fine, status: 404 }), ['HTTP 404'])
  assert.deepEqual(problemsOf({ ...fine, text: 0, failure: 'timeout' }), ['not opened: timeout'])
})

test('init: two variants, three at most, and one open set per project until it is closed', async () => {
  const w = world()
  const a = checkout('a')
  assert.match(await cli(w), /^2\|\|ERROR: usage: poc\.sh/)
  assert.match(await cli(w, 'init', '185', '--variants', '185-A', '--checkout', a), /^1\|\|ERROR: a set has two variants, three at most: --variants 185-A\n$/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B,C,D', '--checkout', a), /^1\|\|ERROR: a set has two variants, three at most/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,A', '--checkout', a), /a variant is named twice/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B', '--checkout', 'rel'), /not an absolute path/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B'), /A has no checkout/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B', '--checkout', a, '--steps', '/x.md'), /--steps is given per variant/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B', '--checkout', a, '--stack', 'nope'), /is not <owner\/repo>:<base branch>/)
  assert.match(await cli(w, 'init', '185', '--bogus'), /^2\|\|ERROR: unknown argument --bogus/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B', '--checkout', a), /^2\|\|ERROR: init needs the set's pile: --stack <owner\/repo>:<the set's own branch>/)
  for (const shared of ['main', 'develop']) {
    assert.match(await cli(w, 'init', '185', '--variants', 'A,B', '--checkout', a, '--stack', `o/f:${shared}`), new RegExp(`^2\\|\\|ERROR: --stack o/f:${shared}: ${shared} carries other work than the set's`))
  }
  await opened(w, a)
  const p186 = ['--checkout', a, '--project', 'p', '--stack', 'o/f:poc/186']
  assert.match(await cli(w, 'init', '186', '--variants', 'A,B', ...p186), /^1\|\|ERROR: p already has the open set 185 \(185-A, 185-B\)/)
  assert.match(await cli(w, 'close', '186'), /^2\|\|ERROR: the open set of p is 185/)
  assert.match(await cli(w, 'close', '185'), /^0\|185-A unpublished\n185-B unpublished\npoc set 185 closed\n\|$/)
  assert.match(await cli(w, 'init', '186', '--variants', 'A,B,C', ...p186), /^0\|poc set 186 opened in p: A .*; B .*; C /)
  assert.deepEqual(stateOf(w).sets.map(s => s.variants.length), [2, 3])
  assert.match(await cli(w, 'status'), /^0\|poc set 186 .*\nA: not published.*\nB: not published.*\nC: not published/s)
})

test('a project from the checkout, and the one open set found from any session', async () => {
  const w = world()
  const a = checkout('front')
  sh(a, 'remote', 'add', 'origin', 'git@github.com:o/front-office.git')
  assert.match(await cli(w, 'status'), /^1\|\|ERROR: no project has an open poc set/)
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B', '--checkout', a, '--stack', 'o/f:poc/185'), /^0\|poc set 185 opened in front-office/)
  assert.match(await cli(w, 'status'), /^0\|poc set 185 \(front-office\)/)
  assert.match(await cli(w, 'init', '9', '--variants', 'A,B', '--checkout', a, '--project', 'other', '--stack', 'o/f:poc/9'), /^0\|/)
  assert.match(await cli(w, 'status'), /^2\|\|ERROR: several projects have an open poc set \(front-office, other\)/)
  assert.match(await cli(w, 'status', '--project', 'other'), /^0\|poc set 9 \(other\)/)
  assert.match(await cli(w, 'status', '--project', '../x'), /not a project name/)
})

test('publish refuses an id outside the set', async () => {
  const w = world()
  await opened(w, checkout('a'))
  assert.equal(await cli(w, 'publish', '181'), '1||ERROR: 181 is not a variant of the set 185: it publishes 185-A, 185-B and nothing else\n')
  assert.deepEqual(w.calls, [])
})

test('validate removes the point from every steps and from the served catalogue, in one call', async () => {
  const w = world()
  await opened(w, checkout('a'))
  writeFileSync(steps('185-A'), '## A-4 card — /devices\n- tap : opens\n\n## A-5 groups — /groups\n- see : drawer\n')
  writeFileSync(steps('185-B'), '## A-4 card B — /devices\n- tap : opens\n')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|/)
  w.calls.length = 0
  assert.match(await cli(w, 'validate', 'A-4'), /^2\|\|ERROR: validate needs the pull request/)
  assert.match(await cli(w, 'validate', 'A-4', '--pr', '1952'), /is not <owner\/repo#n>/)
  w.prs['o/front-office'] = [pr(1952, 'poc/185', 'p/a4'), pr(1953, 'p/a4', 'p/a4b'), pr(1960, 'p/a4b', 'p/a5')]
  assert.equal(await cli(w, 'validate', 'A-4', '--pr', 'o/front-office#1952'), '0|A-4 validated (o/front-office#1952): its block removed from 185-A, 185-B; the next point\'s pull request is based on p/a4\ncatalogue of 185-A: A-4 removed\n|')
  assert.equal(readFileSync(steps('185-A'), 'utf8'), '## A-5 groups — /groups\n- see : drawer\n')
  assert.equal(readFileSync(steps('185-B'), 'utf8'), '')
  assert.deepEqual(w.calls, [['steps', '--id', '185-A', '--steps', steps('185-A')]])
  assert.match(await cli(w, 'validate', 'A-4', '--pr', 'o/front-office#1953'), /^0\|A-4 validated \(o\/front-office#1953\): its block removed from no steps/)
  assert.deepEqual(stateOf(w).validated, [{ point: 'A-4', set: '185', prs: ['o/front-office#1952', 'o/front-office#1953'], at: NOW.toISOString() }])
  w.previewStatus = 1
  assert.match(await cli(w, 'validate', 'A-5', '--pr', 'o/front-office#1960'), /^1\|A-5 validated.*\|ERROR: the catalogue of 185-A still shows A-5: preview\.sh steps exited 1: build failed/s)
})

test('validate keeps the set\'s pull requests on one pile, each on the previous one\'s head', async () => {
  const w = world()
  assert.match(await cli(w, 'init', '185', '--variants', '185-A,185-B', '--checkout', checkout('a'), '--project', 'p', '--stack', 'o/f:refactor/design'), /^0\|/)
  w.prs['o/f'] = [pr(10, 'main', 'p/x'), pr(11, 'refactor/design', 'p/a10'), pr(12, 'p/a10', 'p/a10b'), pr(13, 'refactor/design', 'p/a12'), pr(14, 'p/a10b', 'p/a12')]
  assert.equal(await cli(w, 'validate', 'A-10', '--pr', 'o/f#9'), '1||ERROR: o/f#9 is not an open pull request: a point\'s pull request stays open on the set\'s pile\n')
  assert.equal(await cli(w, 'validate', 'A-10', '--pr', 'o/f#10'), '1||ERROR: o/f#10 is based on main: the set\'s pull requests form one pile, each on the previous one\'s head; base it on refactor/design\n')
  assert.equal(await cli(w, 'validate', 'A-10', '--pr', 'o/f#12', '--pr', 'o/f#11'), '1||ERROR: o/f#12 is based on p/a10: the set\'s pull requests form one pile, each on the previous one\'s head; base it on refactor/design\n')
  assert.deepEqual(stateOf(w).validated, [])
  assert.match(await cli(w, 'validate', 'A-10', '--pr', 'o/f#11', '--pr', 'o/f#12'), /^0\|.*based on p\/a10b\n\|$/s)
  assert.equal(await cli(w, 'validate', 'A-12', '--pr', 'o/f#13'), '1||ERROR: o/f#13 is based on refactor/design: the set\'s pull requests form one pile, each on the previous one\'s head; base it on p/a10b\n')
  assert.match(await cli(w, 'validate', 'A-12', '--pr', 'o/f#14'), /^0\|.*based on p\/a12\n\|$/s)
  w.prs['o/f'] = []
  assert.match(await cli(w, 'validate', 'A-10', '--pr', 'o/f#11'), /^0\|.*based on p\/a12\n\|$/s)
  assert.equal(stateOf(w).sets[0]?.tip, 'p/a12')
})

test('publish refuses a steps file holding a validated point', async () => {
  const w = world()
  await opened(w, checkout('a'))
  writeFileSync(steps('185-A'), '## A-4 card — /devices\n- tap : opens\n')
  w.prs['o/f'] = [pr(1, 'poc/185', 'p/a4', sh(join(dir, 'a'), 'rev-parse', 'HEAD'))]
  assert.match(await cli(w, 'validate', 'A-4', '--pr', 'o/f#1'), /^0\|/)
  writeFileSync(steps('185-A'), '## A-4 card — /devices\n- tap : opens\n')
  assert.equal(await cli(w, 'publish', '185-A'), `1||ERROR: ${steps('185-A')} holds A-4, validated: remove its block (poc.sh validate A-4 --pr <owner/repo#n> removes it)\n`)
  assert.deepEqual(w.calls, [])
})

test('publish refuses an open feedback no steps line cites, and the publication citing it closes it', async () => {
  const w = world()
  await opened(w, checkout('a'))
  assert.match(await cli(w, 'feedback', 'A-11', 'la carte trop petite'), /^2\|\|ERROR: --said-at <ISO> is required/)
  assert.match(await cli(w, 'feedback', 'A-11'), /^2\|\|ERROR: usage: poc\.sh feedback/)
  assert.equal(await cli(w, 'feedback', 'A-11', 'la carte trop petite', '--said-at', '2026-12-12T14:01:00+01:00'), '0|F1 open on A-11: a steps line cites « F1 » or his words, and the publication that shows it closes it\n|')
  writeFileSync(steps('185-A'), '## A-11 map — /map\n- open : bigger map\n')
  assert.equal(await cli(w, 'publish', '185-A'), '1||ERROR: F1 on A-11, said 2026-12-12T13:01:00.000Z, is cited by no steps line: « la carte trop petite »\n')
  assert.deepEqual(w.calls, [])
  writeFileSync(steps('185-A'), '## A-11 map — /map\n- open : bigger map (F1)\n')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|.*closed: F1\n\|$/s)
  assert.deepEqual(stateOf(w).feedback[0]?.closed, { variant: '185-A', commit: sh(join(dir, 'a'), 'rev-parse', 'HEAD'), at: NOW.toISOString() })
  assert.match(await cli(w, 'status'), /open feedback: none/)
})

test('publish refuses an open pull request head of the stack that is not in the variant', async () => {
  const w = world()
  const a = checkout('a')
  const merged = commit(a, 'pr 1 head')
  sh(a, 'checkout', '-q', '-b', 'side', 'HEAD~1')
  const outside = commit(a, 'pr 2 head')
  const validated = commit(a, 'pr 3 head')
  sh(a, 'checkout', '-q', 'main')
  assert.match(await cli(w, 'init', '185', '--variants', '185-A,185-B', '--checkout', a, '--project', 'p', '--stack', 'o/f:refactor/design'), /^0\|/)
  w.prs['o/f'] = [
    { number: 1, head: { sha: merged, ref: 'feat/one' }, base: { ref: 'refactor/design' } },
    { number: 2, head: { sha: outside, ref: 'feat/two' }, base: { ref: 'feat/one' } },
    { number: 5, head: { sha: outside, ref: 'feat/other' }, base: { ref: 'main' } },
  ]
  assert.equal(await cli(w, 'publish', '185-A'), `1||ERROR: the head ${outside.slice(0, 8)} of o/f#2, open, is not in 185-A: merge it into 185-A first\n`)
  w.prs['o/f'] = w.prs['o/f']?.slice(0, 1) ?? []
  w.prs['o/g'] = [{ number: 3, head: { sha: validated, ref: 'feat/three' }, base: { ref: 'refactor/design' } }]
  writeFileSync(steps('185-A'), '## A-3 x — /x\n- a : b\n')
  assert.match(await cli(w, 'validate', 'A-3', '--pr', 'o/g#3'), /^0\|/)
  assert.equal(await cli(w, 'publish', '185-A'), `1||ERROR: the head ${validated.slice(0, 8)} of o/g#3, open, is not in 185-A: merge it into 185-A first\n`)
  w.prs['o/g'] = [{ number: 3, head: { sha: 'f'.repeat(40), ref: 'feat/three' }, base: { ref: 'x' } }]
  assert.match(await cli(w, 'publish', '185-A'), /^1\|\|ERROR: .* does not have ffffffff: git -C .* fetch origin, then publish again\n$/)
  w.prs['o/g'] = []
  assert.match(await cli(w, 'publish', '185-A'), /^0\|185-A published/)
  w.prs = { 'o/f': {} as unknown as unknown[] }
  assert.match(await cli(w, 'publish', '185-A'), /^0\|/)
  w.deps = { ...w.deps, openPrs: async () => ({ status: 1, stdout: '', stderr: 'HTTP 401' }) }
  assert.equal(await cli(w, 'publish', '185-A'), '1||ERROR: the open pull requests of o/f cannot be read: HTTP 401\n')
  w.deps = { ...w.deps, openPrs: async () => ok('not json') }
  assert.equal(await cli(w, 'publish', '185-A'), '1||ERROR: the open pull requests of o/f are not JSON\n')
})

test('publish refuses a variant A is not an ancestor of, and B before A is published', async () => {
  const w = world()
  const a = checkout('a')
  sh(dir, 'clone', '-q', a, join(dir, 'b'))
  const b = join(dir, 'b')
  await opened(w, a, b)
  commit(a, 'a moves on')
  assert.match(await cli(w, 'publish', '185-B'), /^1\|\|ERROR: 185-A \([0-9a-f]{8}\) is not an ancestor of 185-B \([0-9a-f]{8}\): merge 185-A into 185-B first\n$/)
  sh(b, 'pull', '-q', '--no-rebase', a, 'main')
  commit(b, 'b variant')
  assert.match(await cli(w, 'publish', '185-B'), /^0\|185-B published/)
  const w2 = world()
  rmSync(join(dir, 'state'), { recursive: true })
  await opened(w2, a)
  assert.equal(await cli(w2, 'publish', '185-B'), '1||ERROR: 185-B is built on 185-A: publish 185-A first\n')
  assert.match(await cli(w2, 'publish', '185-A'), /^0\|/)
  commit(a, 'b variant')
  assert.match(await cli(w2, 'publish', '185-B'), /^0\|185-B published/)
})

test('publish opens every point at 390 and 1280 px through the local router, and announces nothing on a broken screen', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  writeFileSync(steps('185-A'), '## A-11 map — /map?demo=A-11\n- open : bigger (F1)\n\n## A-14 dots — /devices?demo=A-14\n- see : dots\n')
  assert.match(await cli(w, 'feedback', 'A-11', 'bigger map', '--said-at', '2026-12-12T14:00:00Z'), /^0\|/)
  w.seen = page => (page.key === 'A-14' && page.width === 390 ? { console: [{ type: 'warning', text: '[Vue warn]: Failed to resolve component: DotBadge' }] } : page.key === 'A-11' && page.width === 1280 ? { text: 0, media: 0 } : {})
  const failed = await cli(w, 'publish', '185-A')
  const sha = sh(a, 'rev-parse', 'HEAD').slice(0, 8)
  assert.equal(failed, `1||ERROR: 185-A A-11 at 1280 px: blank page\nERROR: 185-A A-14 at 390 px: Failed to resolve component: [Vue warn]: Failed to resolve component: DotBadge\nERROR: 185-A unpublished, nothing of it is served: fix it, then poc.sh publish 185-A\n`)
  assert.deepEqual(w.pages[0]?.map(p => `${p.key} ${p.width}x${p.height} ${p.url}`), [
    'A-11 390x844 https://preview.example/A-11?demo=A-11', 'A-11 1280x800 https://preview.example/A-11?demo=A-11',
    'A-14 390x844 https://preview.example/A-14?demo=A-14', 'A-14 1280x800 https://preview.example/A-14?demo=A-14',
  ])
  assert.equal(stateOf(w).feedback[0]?.closed, undefined)
  assert.equal(stateOf(w).sets[0]?.variants[0]?.published, undefined)
  w.seen = page => (page.width === 390 ? { console: [{ type: 'error', text: 'Uncaught' }], errors: ['TypeError'] } : {})
  assert.match(await cli(w, 'publish', '185-A'), /ERROR: 185-A A-11 at 390 px: console error: Uncaught\nERROR: 185-A A-11 at 390 px: page error: TypeError\n/)
  w.seen = () => ({})
  const captures = join(dir, 'state', 'poc', 'p', 'captures', '185-A', sha)
  assert.equal(await cli(w, 'publish', '185-A'), `0|185-A published at ${sha}: https://preview.example/?poc=185-A\n`
    + `A-11 title A-11 — https://preview.example/A-11?demo=A-11\n  phone ${captures}/A-11-phone.png  desktop ${captures}/A-11-desktop.png\n`
    + `A-14 title A-14 — https://preview.example/A-14?demo=A-14\n  phone ${captures}/A-14-phone.png  desktop ${captures}/A-14-desktop.png\nclosed: F1\n|`)
  assert.equal(stateOf(w).sets[0]?.variants[0]?.published?.url, 'https://preview.example/?poc=185-A')
})

test('publish: a failed build, a browser that cannot start, a page not seen, a config without its router', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  w.previewStatus = 1
  assert.equal(await cli(w, 'publish', '185-A'), '1||ERROR: preview.sh publish 185-A exited 1: build failed\n')
  w.previewStatus = 0
  w.deps = { ...w.deps, browse: async () => ({ status: 3, stdout: '', stderr: 'playwright is not installed' }) }
  assert.equal(await cli(w, 'publish', '185-A'), '1||ERROR: the browser could not open the screens (exit 3): playwright is not installed\nERROR: 185-A unpublished, nothing of it is served: fix it, then poc.sh publish 185-A\n')
  w.deps = { ...w.deps, browse: async () => ok('[]') }
  assert.match(await cli(w, 'publish', '185-A'), /^1\|\|ERROR: 185-A home at 390 px: not opened\n/)
  writeFileSync(join(a, '.claude', 'preview.json'), '{"sweep":[]}')
  assert.match(await cli(w, 'publish', '185-A'), /has no "local": the local router's address/)
})

test('sweep kills what the project names, never itself; the takeover prints the status and sweeps', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  assert.deepEqual(matching(' 1 abc\n 2 x\nnoise\n 3 abcd\n', ['abc', 'ab'], 3), [{ pid: 1, command: 'abc' }])
  assert.throws(() => matching(' 1 a', ['(abc'], 0), /the sweep pattern \(abc is not a regular expression/)
  assert.equal(await cli(w, 'sweep'), '0|swept 100 cloudflared tunnel --url http://localhost:5173\nswept 200 node vite .phone-link\n|')
  assert.deepEqual(w.killed, [100, 200])
  writeFileSync(join(a, '.claude', 'preview.json'), '{"sweep":["x"]}')
  assert.match(await cli(w, 'sweep'), /^1\|\|ERROR: .*a sweep pattern shorter than three characters/)
  writeFileSync(join(a, '.claude', 'preview.json'), '{"sweep":["nothing-runs"]}')
  assert.equal(await cli(w, 'sweep'), '0|p: nothing to sweep\n|')
  writeFileSync(join(a, '.claude', 'preview.json'), '{"sweep":["caddy run"]}')
  const failing = { ...w.deps, kill: () => { throw new Error('EPERM') } }
  assert.deepEqual(takeoverLines(w.deps.env, failing), [
    'poc set 185 (p), opened 2026-12-12T15:00:00.000Z, stack o/f:poc/185', '185-A: not published; open points: none', '185-B: not published; open points: none',
    'pile: the next point\'s pull request is based on poc/185', 'validated: none', 'open feedback: none', 'not swept 300 caddy run: EPERM',
  ])
  mkdirSync(join(dir, 'state', 'poc', 'broken'))
  writeFileSync(join(dir, 'state', 'poc', 'broken', 'state.json'), '{')
  assert.match(takeoverLines(w.deps.env, w.deps)[0] ?? '', /^broken: .* is not JSON$/)
  assert.match(await cli(w, 'close', '185'), /^0\|/)
  assert.deepEqual(takeoverLines({ ORCHESTRATOR_STATE_DIR: join(dir, 'none') }, w.deps), [])
})

test('status: published variants, open points, validated points with their pull requests, open feedback', async () => {
  const w = world()
  const a = checkout('a')
  assert.match(await cli(w, 'init', '185', '--variants', '185-A,185-B', '--checkout', a, '--project', 'p', '--stack', 'o/f:refactor/design'), /^0\|/)
  writeFileSync(steps('185-A'), '## A-11 map — /map\n- a : b\n\n## A-4 card — /c\n- a : b\n')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|/)
  w.prs['o/f'] = [pr(1952, 'refactor/design', 'p/a4')]
  assert.match(await cli(w, 'validate', 'A-4', '--pr', 'o/f#1952'), /^0\|/)
  assert.match(await cli(w, 'feedback', '185-B', 'la barre trop haute', '--said-at', '2026-12-12T14:30:00Z'), /^0\|F1 open on 185-B/)
  const sha = sh(a, 'rev-parse', 'HEAD').slice(0, 8)
  assert.equal(await cli(w, 'status'), `0|poc set 185 (p), opened 2026-12-12T15:00:00.000Z, stack o/f:refactor/design\n`
    + `185-A: published ${sha} at 2026-12-12T15:00:00.000Z https://preview.example/?poc=185-A; open points: A-11\n185-B: not published; open points: none\n`
    + 'pile: the next point\'s pull request is based on p/a4\nvalidated: A-4 (o/f#1952)\nopen feedback:\n  F1 on 185-B, said 2026-12-12T14:30:00.000Z: « la barre trop haute »\n|')
  assert.match(await cli(w, 'status', '--project', 'q'), /^1\|\|ERROR: q has no poc state/)
  assert.match(await cli(w, 'publish'), /^2\|\|ERROR: usage: poc\.sh publish/)
  assert.match(await cli(w, 'validate'), /^2\|\|ERROR: usage: poc\.sh validate/)
  assert.match(await cli(w, 'init'), /^2\|\|ERROR: init needs a set name/)
  assert.match(await cli(w, 'status', '--project', 'p', '--project', 'p'), /--project is given twice/)
  assert.match(await cli(w, 'status', '--project'), /--project needs a value/)
})

test('a screen that lands elsewhere than its point fails, and a console error the project expects does not', () => {
  const at = (final: string): Seen => ({ key: 'A-1', width: 390, status: 200, text: 34, media: 2, console: [], errors: [], capture: '', final })
  assert.deepEqual(problemsOf(at('https://p.example/login?next=/devices'), 'https://p.example/devices?demo=fiche'), ['landed on /login, not the point\'s /devices'])
  assert.deepEqual(problemsOf(at('https://p.example/devices/'), 'https://p.example/devices?demo=fiche'), [])
  assert.deepEqual(problemsOf(at('https://p.example/devices/devices/01KYW9AQ8R'), 'https://p.example/devices?demo=fiche', [], '/login'), [])
  assert.deepEqual(problemsOf(at('https://p.example/devicesold'), 'https://p.example/devices?demo=fiche'), ['landed on /devicesold, not the point\'s /devices'])
  assert.deepEqual(problemsOf(at('https://p.example/login?redirect=/devices'), 'https://p.example/devices?demo=fiche', [], '/login'), ['landed on /login, not the point\'s /devices'])
  assert.deepEqual(problemsOf(at('https://p.example/login/sso'), 'https://p.example/?demo=home', [], '/login'), ['landed on /login/sso, not the point\'s /'])
  assert.deepEqual(problemsOf(at('https://p.example/devices'), 'https://p.example/?demo=home', [], '/login'), [])
  const { final: _dropped, ...noFinal } = at('https://p.example/devices')
  assert.deepEqual(problemsOf(noFinal, 'https://p.example/devices'), ['the browser gave no final address: the landing cannot be checked'])
  assert.deepEqual(problemsOf(parseSeen('[{"key":"A-1","width":390,"status":200,"text":34,"media":2}]')[0]!, 'https://p.example/devices'), ['the browser gave no final address: the landing cannot be checked'])
  const forbidden = { ...at('https://p.example/devices'), console: [{ type: 'error', text: 'Failed to load resource: 403 (Forbidden)' }, { type: 'error', text: 'boom' }] }
  assert.deepEqual(problemsOf(forbidden, 'https://p.example/devices', [/403 \(Forbidden\)/]), ['console error: boom'])
  const config = parseConfig(JSON.stringify({
    local: '127.0.0.1:1', console_ignore: ['403 \\(Forbidden\\)'],
    login: { path: '/login', steps: [{ fill: 'input[type=email]', env: 'POC_LOGIN' }, { click: 'button#go' }, { fill: 'input[type=password]', env: 'POC_PASSWORD' }] },
  }), 'c')
  assert.deepEqual(config.login, { path: '/login', steps: [{ fill: 'input[type=email]', env: 'POC_LOGIN' }, { click: 'button#go' }, { fill: 'input[type=password]', env: 'POC_PASSWORD' }] })
  assert.equal(config.consoleIgnore[0]?.test('GET /api 403 (Forbidden)'), true)
  assert.throws(() => parseConfig('{"login":{"path":"login","steps":[{"click":"b"}]}}', 'c'), /c: "login" needs "path"/)
  assert.throws(() => parseConfig('{"login":{"path":"/login","steps":[]}}', 'c'), /c: "login" needs "steps"/)
  assert.throws(() => parseConfig('{"login":{"path":"/login","steps":[{"fill":"i","value":"secret"}]}}', 'c'), /has a step that is neither/)
  assert.throws(() => parseConfig('{"console_ignore":"x"}', 'c'), /"console_ignore" is not a list/)
  assert.throws(() => parseConfig('{"console_ignore":["("]}', 'c'), /the console_ignore pattern \( is not a regular expression/)
  assert.equal(parseSeen('[{"key":"A","width":390,"final":"https://p.example/x"}]')[0]?.final, 'https://p.example/x')
})

test('publish signs in as preview.json says, and refuses a point that lands on the sign-in screen', async () => {
  const w = world()
  const a = checkout('a', { local: '127.0.0.1:8790', sweep: [], console_ignore: ['expected'], login: { path: '/login', steps: [{ fill: '#email', env: 'POC_LOGIN' }, { click: '#go' }] } })
  await opened(w, a)
  writeFileSync(steps('185-A'), '## A-11 map — /A-11?demo=A-11\n- open : bigger\n')
  w.seen = page => ({ final: `https://preview.example/login?next=${new URL(page.url).pathname}`, console: [{ type: 'error', text: 'expected 403' }] })
  assert.equal(await cli(w, 'publish', '185-A'), `1||ERROR: 185-A A-11 at 390 px: landed on /login, not the point's /A-11\nERROR: 185-A A-11 at 1280 px: landed on /login, not the point's /A-11\nERROR: 185-A unpublished, nothing of it is served: fix it, then poc.sh publish 185-A\n`)
  assert.deepEqual(w.logins[0], { path: '/login', steps: [{ fill: '#email', env: 'POC_LOGIN' }, { click: '#go' }] })
  w.points = points => points.map(point => ({ ...point, link: 'https://preview.example/?demo=A-11' }))
  assert.match(await cli(w, 'publish', '185-A'), /^1\|\|ERROR: 185-A A-11 at 390 px: landed on \/login, not the point's \/\n/)
  w.seen = page => ({ final: `https://preview.example/devices/devices/01KY?from=${new URL(page.url).search}`, console: [{ type: 'error', text: 'expected 403' }] })
  assert.match(await cli(w, 'publish', '185-A'), /^0\|185-A published/)
})

test('publish refuses a point of the steps the preview gives no link for, and a link for a point the steps do not hold', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  writeFileSync(steps('185-A'), '## A-11 map — /map\n- open : bigger\n\n## A-14 dots — /dots\n- see : dots\n')
  const sha = sh(a, 'rev-parse', 'HEAD').slice(0, 8)
  w.points = () => []
  assert.equal(await cli(w, 'publish', '185-A'), `1||ERROR: 185-A A-11: preview.sh publish gave no link for it\nERROR: 185-A A-14: preview.sh publish gave no link for it\nERROR: 185-A unpublished, nothing of it is served: fix it, then poc.sh publish 185-A\n`)
  w.points = points => [...points.slice(1), { point: 'A-99', title: '', link: 'https://preview.example/x' }]
  assert.equal(await cli(w, 'publish', '185-A'), `1||ERROR: 185-A A-11: preview.sh publish gave no link for it\nERROR: 185-A A-99: preview.sh publish gave a link for it, and the steps do not hold it\nERROR: 185-A unpublished, nothing of it is served: fix it, then poc.sh publish 185-A\n`)
  assert.deepEqual(w.pages, [])
})

test('a closed set\'s feedback and validated points bind no later set', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  writeFileSync(steps('185-A'), '## A-4 card — /devices\n- tap : opens\n')
  sh(a, 'checkout', '-q', '-b', 'p/a4')
  const outside = commit(a, 'A-4 on the old pile, never merged into 186')
  sh(a, 'checkout', '-q', 'main')
  w.prs['o/f'] = [pr(1, 'poc/185', 'p/a4', outside)]
  assert.match(await cli(w, 'validate', 'A-4', '--pr', 'o/f#1'), /^0\|/)
  assert.match(await cli(w, 'feedback', 'A-11', 'trop petite', '--said-at', '2026-12-12T14:00:00Z'), /^0\|F1 open/)
  assert.match(await cli(w, 'close', '185'), /^0\|/)
  assert.match(await cli(w, 'init', '186', '--variants', '186-A,186-B', '--checkout', a, '--project', 'p', '--stack', 'o/f:poc/186'), /^0\|/)
  writeFileSync(steps('186-A'), '## A-4 card again — /devices\n- tap : opens\n')
  assert.match(await cli(w, 'publish', '186-A'), /^0\|186-A published/)
  assert.match(await cli(w, 'status'), /validated: none\nopen feedback: none\n\|$/)
  const state = stateOf(w)
  assert.deepEqual([state.feedback[0]?.set, state.validated[0]?.set], ['185', '185'])
  assert.deepEqual(feedbackOf(state, state.sets[1] ?? state.sets[0]!), [])
})

test('close unpublishes first, and stays open to be run again when an unpublish fails', async () => {
  const w = world()
  await opened(w, checkout('a'))
  w.previewStatus = 1
  assert.equal(await cli(w, 'close', '185'), '1||ERROR: 185-A is still served: preview.sh unpublish exited 1: build failed\nERROR: 185-B is still served: preview.sh unpublish exited 1: build failed\nERROR: the set 185 stays open: poc.sh close 185 again\n')
  assert.equal(stateOf(w).sets[0]?.closed_at, undefined)
  w.previewStatus = 0
  assert.equal(await cli(w, 'close', '185'), '0|185-A unpublished\n185-B unpublished\npoc set 185 closed\n|')
  assert.equal(stateOf(w).sets[0]?.closed_at, NOW.toISOString())
})

test('close names each variant\'s preview configuration while its checkout holds one, and the takeover names PREVIEW_HOME', async () => {
  const w = world()
  const a = checkout('a')
  const b = checkout('b')
  await opened(w, a, b)
  writeFileSync(steps('185-A'), '## A-1 bar — /bar\n- see : bar\n')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|/)
  assert.match(takeoverLines(w.deps.env, w.deps).join('\n'), /PREVIEW_HOME/)
  rmSync(join(b, '.claude', 'preview.json'))
  w.calls.length = 0
  assert.match(await cli(w, 'close', '185'), /^0\|/)
  assert.deepEqual(w.calls, [['unpublish', '--id', '185-A', '--config', join(a, '.claude', 'preview.json')], ['unpublish', '--id', '185-B']])
})

test('with one checkout for both, B is refused when A\'s published commit is not its ancestor', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  const published = commit(a, 'a published')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|/)
  sh(a, 'checkout', '-q', '-b', 'b-variant', 'HEAD~1')
  const b = commit(a, 'b without a')
  assert.equal(await cli(w, 'publish', '185-B'), `1||ERROR: 185-A (${published.slice(0, 8)}) is not an ancestor of 185-B (${b.slice(0, 8)}): merge 185-A into 185-B first\n`)
  sh(a, 'merge', '-q', '--no-edit', 'main')
  assert.match(await cli(w, 'publish', '185-B'), /^0\|185-B published/)
})

test('with one checkout for both, B is refused while the checkout stands on the commit A serves', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  const published = commit(a, 'a published')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|/)
  assert.equal(await cli(w, 'publish', '185-B'), `1||ERROR: 185-B would serve the code of 185-A: ${a} stands on ${published.slice(0, 8)}, the commit 185-A serves; check out 185-B's own commit there, then publish again\n`)
  assert.equal(w.served.get('185-B'), undefined)
  const b = commit(a, 'b variant')
  assert.match(await cli(w, 'publish', '185-B'), /^0\|185-B published/)
  assert.equal(w.served.get('185-B'), b)
})

test('a feedback cited only in B\'s steps passes A\'s publication open, and B\'s closes it', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  assert.match(await cli(w, 'feedback', '185-B', 'la barre trop haute', '--said-at', '2026-12-12T14:00:00Z'), /^0\|F1 open/)
  writeFileSync(steps('185-A'), '## A-1 bar — /bar\n- see : bar\n')
  writeFileSync(steps('185-B'), '## B-1 bar — /bar\n- see : lower bar (F1)\n')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|185-A published.*\|$/s)
  assert.doesNotMatch(await cli(w, 'status'), /open feedback: none/)
  assert.equal(stateOf(w).feedback[0]?.closed, undefined)
  commit(a, 'b variant')
  assert.match(await cli(w, 'publish', '185-B'), /^0\|185-B published.*closed: F1\n\|$/s)
  assert.equal(stateOf(w).feedback[0]?.closed?.variant, '185-B')
})

test('a variant is served under <set>-<variant>: publish, validate, status and close name that id', async () => {
  const w = world()
  const a = checkout('a')
  const cookies: string[] = []
  const browse = w.deps.browse
  w.deps = { ...w.deps, browse: (pages, cookie, route, login) => (cookies.push(cookie.value), browse(pages, cookie, route, login)) }
  assert.match(await cli(w, 'init', '185', '--variants', 'A,B', '--checkout', a, '--project', 'p', '--stack', 'o/f:poc/185'), /^0\|/)
  writeFileSync(steps('A'), '## P-1 one — /one\n- a : b\n\n## P-2 two — /two\n- a : b\n')
  assert.match(await cli(w, 'publish', 'A'), /^0\|185-A published/)
  assert.deepEqual([w.calls.find(c => c[0] === 'publish')?.[2], cookies], ['185-A', ['185-A']])
  w.calls.length = 0
  w.prs['o/f'] = [pr(1, 'poc/185', 'p/1')]
  assert.match(await cli(w, 'validate', 'P-1', '--pr', 'o/f#1'), /^0\|.*removed from 185-A;.*catalogue of 185-A: P-1 removed\n\|$/s)
  assert.deepEqual(w.calls, [['steps', '--id', '185-A', '--steps', steps('A')]])
  assert.match(await cli(w, 'status'), /\nA: published .*, preview id 185-A; open points: P-2\nB: not published, preview id 185-B; /)
  w.calls.length = 0
  assert.match(await cli(w, 'close', '185'), /^0\|185-A unpublished\n185-B unpublished\n/)
  assert.deepEqual(w.calls.map(c => c[2]), ['185-A', '185-B'])
  assert.match(await cli(w, 'init', '186', '--variants', 'A,186-A', '--checkout', a, '--project', 'p', '--stack', 'o/f:poc/186'), /^1\|\|ERROR: a variant is named twice/)
})

test('a publication that fails its check serves nothing new: an id served by nothing before is removed', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  writeFileSync(steps('185-A'), '## A-1 bar — /bar\n- see : bar\n')
  const config = join(a, '.claude', 'preview.json')
  const gone = 'ERROR: 185-A unpublished, nothing of it is served: fix it, then poc.sh publish 185-A\n'
  const withdrawn = async (): Promise<void> => {
    w.calls.length = 0
    assert.equal((await cli(w, 'publish', '185-A')).endsWith(gone), true)
    assert.deepEqual(w.calls.map(c => c[0]), ['publish', 'revert'])
    assert.deepEqual(w.calls[1], ['revert', '--id', '185-A', '--config', config])
    assert.equal(w.served.has('185-A'), false)
  }
  w.seen = () => ({ text: 0, media: 0 })
  await withdrawn()
  w.seen = () => ({})
  w.points = () => []
  await withdrawn()
  w.points = points => points
  const { browse, preview } = w.deps
  w.deps = { ...w.deps, browse: async () => ok('not json') }
  await withdrawn()
  w.deps = { ...w.deps, browse: async () => { throw new Error('python3 is gone') } }
  w.calls.length = 0
  await assert.rejects(cli(w, 'publish', '185-A'), /python3 is gone/)
  assert.deepEqual(w.calls.map(c => c[0]), ['publish', 'revert'])
  w.seen = () => ({ text: 0, media: 0 })
  for (const refused of [{ status: 1, stdout: '', stderr: 'router refused' }, ok('reverted')]) {
    w.deps = { ...w.deps, browse, preview: async args => (args[0] === 'revert' ? refused : preview(args)) }
    assert.match(await cli(w, 'publish', '185-A'), /ERROR: 185-A: [0-9a-f]{8} failed its check and may still be served: preview\.sh revert exited [01]: (router refused|reverted)\n$/)
  }
})

test('a new head that fails its check leaves the previous publication served, and the state with it', async () => {
  const w = world()
  const a = checkout('a')
  await opened(w, a)
  writeFileSync(steps('185-A'), '## A-1 bar — /bar\n- see : bar\n')
  assert.match(await cli(w, 'publish', '185-A'), /^0\|/)
  const first = stateOf(w).sets[0]?.variants[0]?.published
  const before = sh(a, 'rev-parse', 'HEAD')
  const next = commit(a, 'a broken head')
  w.seen = () => ({ text: 0, media: 0 })
  const said = await cli(w, 'publish', '185-A')
  assert.equal(said.endsWith(`ERROR: 185-A: ${next.slice(0, 8)} not published, its check failed; ${before.slice(0, 8)} is served again: fix it, then poc.sh publish 185-A\n`), true, said)
  assert.equal(w.served.get('185-A'), before)
  assert.deepEqual(stateOf(w).sets[0]?.variants[0]?.published, first)
  // Served by something else than this state's publications: what the preview serves again is what status says.
  w.served.set('185-B', before)
  sh(a, 'checkout', '-q', '-b', 'b', 'HEAD')
  writeFileSync(steps('185-B'), '## B-1 bar — /bar\n- see : bar\n')
  assert.match(await cli(w, 'publish', '185-B'), new RegExp(`${before.slice(0, 8)} is served again`))
  assert.match(await cli(w, 'status'), new RegExp(`\\n185-B: published ${before.slice(0, 8)} `))
})

test('another origin\'s failed load, CORS refusal or script fails no screen; an error of the point\'s own origin does', () => {
  const own = 'https://preview.example/devices'
  const error = (text: string, url: string): { type: string; text: string; url: string } => ({ type: 'error', text, url })
  const cors = (kind: string, asked: string): { type: string; text: string; url: string } => error(`Access to ${kind} at '${asked}' from origin 'https://preview.example' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.`, own)
  const seen = (...console: { type: string; text: string; url: string }[]): Seen => parseSeen(JSON.stringify([{ key: 'A-1', width: 390, status: 200, text: 10, media: 1, console, final: own }]))[0]!
  assert.deepEqual(problemsOf(seen(
    cors('image', 'https://cdn.example/avatars/1.jpg'),
    error('Failed to load resource: net::ERR_FAILED', 'https://cdn.example/avatars/1.jpg'),
    error('third boom', 'https://widgets.example/t.js'),
  ), own), [])
  assert.deepEqual(problemsOf(seen(
    error('Failed to load resource: the server responded with a status of 404 (Not Found)', 'https://preview.example/assets/app.js'),
    cors('XMLHttpRequest', 'https://preview.example/api/devices'),
    error('boom', ''),
  ), own).map(problem => problem.slice(0, 48)), [
    'console error: Failed to load resource: the serv', 'console error: Access to XMLHttpRequest at \'http', 'console error: boom',
  ])
})

test('a browser that crashes is reported by one line of its error, never by its trace and the headers in it', async () => {
  const w = world()
  await opened(w, checkout('a'))
  const secrets = /jwt_hp|eyJfake|someone@example\.com|cookie:/i
  const callLog = 'Call log:\n  - → GET http://127.0.0.1:8790/api/me?user=someone@example.com\n  -     - cookie: poc=185-A; jwt_hp=eyJfake.eyJfake\n'
  const trace = `Error occurred in event listener\nTraceback (most recent call last):\n  File "x.py", line 1, in handle\nplaywright._impl._errors.TargetClosedError: Route.fetch: closed\n${callLog}\nDuring handling of the above exception, another exception occurred:\n\nTraceback (most recent call last):\n  File "y.py", line 2, in main\nplaywright._impl._errors.TargetClosedError: Browser.new_context: "Route.fetch: Target page has been closed\n${callLog}" while running route callback.\n`
  const crashed = async (ran: Ran): Promise<string> => {
    w.deps = { ...w.deps, browse: async () => ran }
    const said = await cli(w, 'publish', '185-A')
    assert.doesNotMatch(said, secrets)
    return said.split('\n')[0] ?? ''
  }
  assert.equal(await crashed({ status: 1, stdout: '', stderr: trace }), '1||ERROR: the browser could not open the screens (exit 1): playwright._impl._errors.TargetClosedError: Browser.new_context: "Route.fetch: Target page has been closed')
  assert.equal(await crashed({ status: 1, stdout: '', stderr: `Traceback (most recent call last):\n${callLog}` }), '1||ERROR: the browser could not open the screens (exit 1): Traceback (most recent call last):')
  assert.equal(await crashed(ok(callLog)), '1||ERROR: the browser printed no JSON')
})

const PAGES: Record<string, string> = {
  '/point': `<!doctype html><body><script>
    document.body.textContent = 'w'.repeat(Math.round(innerWidth / 10))
    console.error('boom')
    console.warn('[Vue warn]: Failed to resolve component: Carte')
    setTimeout(() => { throw new Error('late') })
  </script></body>`,
  '/login': `<!doctype html><body><p>Sign in</p><input id="email" type="email"><button id="go" onclick="
    if (document.getElementById('email').value === 'tester') { document.cookie = 'session=1; path=/'; location = '/secret' }
  ">Go</button><script>console.error('Failed to load resource: 403 (Forbidden)')</script></body>`,
  '/secret': '<!doctype html><body><h1>The point behind the sign-in</h1></body>',
  '/asset': '<!doctype html><body><p>An asset of another origin</p><img src="http://127.0.0.1:1/avatar.png"></body>',
}

test('the browser adapter: widths, console, page errors, the route, the cookie, the sign-in, the address it ended on', { timeout: 180000 }, async t => {
  const adapter = join(dirname(fileURLToPath(import.meta.url)), 'poc-browse.py')
  if ((await run(['python3', '-c', 'import playwright'], { stderr: 'pipe' })).status !== 0) return t.skip('no Playwright for python3')
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname
    const cookie = request.headers.cookie ?? ''
    if (path === '/secret' && !(cookie.includes('session=1') && cookie.includes('poc=185-A'))) {
      response.writeHead(302, { location: '/login' }).end()
      return
    }
    const page = PAGES[path]
    response.writeHead(page === undefined ? 404 : 200, { 'content-type': 'text/html' }).end(page ?? 'missing')
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  try {
    const origin = 'http://preview.test'
    const to = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const browse = async (pages: Page[], login?: unknown, env: Record<string, string> = {}): Promise<{ ran: Ran; seen: Seen[] }> => {
      const ran = await run(['python3', adapter], { stderr: 'pipe', env, input: JSON.stringify({ pages, cookie: { name: 'poc', value: '185-A', url: origin }, route: { origin, to }, login }) })
      return { ran, seen: ran.status === 0 ? parseSeen(ran.stdout) : [] }
    }
    const page = (key: string, path: string, width: number): Page => ({ key, url: `${origin}${path}`, width, height: 800, capture: join(dir, `${key}-${width}.png`) })
    const plain = await browse([page('point', '/point', 390), page('point', '/point', 1280), page('secret', '/secret', 390)])
    if (plain.ran.status === 3) return t.skip(`Chromium cannot start: ${plain.ran.stderr.trim()}`)
    assert.equal(plain.ran.status, 0, plain.ran.stderr)
    const [phone, desktop, secret] = plain.seen
    assert.deepEqual([phone?.text, desktop?.text], [39, 128])
    assert.deepEqual(problemsOf(phone!, `${origin}/point`), [
      'console error: boom', 'Failed to resolve component: [Vue warn]: Failed to resolve component: Carte', 'page error: late',
    ])
    assert.equal(existsSync(join(dir, 'point-390.png')) && existsSync(join(dir, 'point-1280.png')), true)
    const elsewhere = await browse([page('asset', '/asset', 390)])
    assert.match(elsewhere.seen[0]?.console[0]?.text ?? '', /^Failed to load resource/)
    assert.deepEqual(problemsOf(elsewhere.seen[0]!, `${origin}/asset`), [])
    assert.deepEqual(problemsOf(secret!, `${origin}/secret`), ['landed on /login, not the point\'s /secret', 'console error: Failed to load resource: 403 (Forbidden)'])
    const login = { path: '/login', steps: [{ fill: '#email', env: 'POC_BROWSE_TEST_LOGIN' }, { click: '#go' }] }
    const signed = await browse([page('secret', '/secret', 390)], login, { POC_BROWSE_TEST_LOGIN: 'tester' })
    assert.equal(signed.seen[0]?.final, `${origin}/secret`)
    assert.deepEqual(problemsOf(signed.seen[0]!, `${origin}/secret`), [])
    assert.doesNotMatch(signed.ran.stdout, /tester/)
    const absent = await browse([page('secret', '/secret', 390)], { ...login, steps: [{ fill: '#email', env: 'POC_BROWSE_TEST_ABSENT' }, { click: '#go' }] })
    assert.equal(problemsOf(absent.seen[0]!, `${origin}/secret`)[0], 'not opened: sign-in step 1 (fill #email): POC_BROWSE_TEST_ABSENT is set neither in the environment nor in ~/.env')
    const wrong = await browse([page('secret', '/secret', 390)], login, { POC_BROWSE_TEST_LOGIN: 'intruder' })
    assert.match(problemsOf(wrong.seen[0]!, `${origin}/secret`)[0] ?? '', /^not opened: sign-in: still on \/login after its steps/)
    assert.doesNotMatch(wrong.ran.stdout, /intruder/)
  } finally {
    server.close()
  }
})

test('the browser adapter registers no service worker: its script is not routed, and would be asked of the public name', { timeout: 180000 }, async t => {
  const adapter = join(dirname(fileURLToPath(import.meta.url)), 'poc-browse.py')
  if ((await run(['python3', '-c', 'import playwright'], { stderr: 'pipe' })).status !== 0) return t.skip('no Playwright for python3')
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><body><p>An app with a worker</p><script>
      navigator.serviceWorker.register('/sw.js').catch(error => console.error(error.message))
    </script></body>`)
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  try {
    // A secure origin, where a browser has service workers; the name resolves nowhere, as the gate in front of a real one.
    const origin = 'https://preview.test'
    const pages = [{ key: 'worker', url: `${origin}/`, width: 390, height: 800, capture: join(dir, 'worker.png') }]
    const ran = await run(['python3', adapter], { stderr: 'pipe', env: {}, input: JSON.stringify({ pages, cookie: { name: 'poc', value: '185-A', url: origin }, route: { origin, to: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } }) })
    if (ran.status === 3) return t.skip(`Chromium cannot start: ${ran.stderr.trim()}`)
    assert.equal(ran.status, 0, ran.stderr)
    assert.deepEqual(problemsOf(parseSeen(ran.stdout)[0]!, `${origin}/`), [])
  } finally {
    server.close()
  }
})

test('the browser adapter closes a page with a request still on its way to the router, and opens the next', { timeout: 180000 }, async t => {
  const adapter = join(dirname(fileURLToPath(import.meta.url)), 'poc-browse.py')
  if ((await run(['python3', '-c', 'import playwright'], { stderr: 'pipe' })).status !== 0) return t.skip('no Playwright for python3')
  const server = createServer((request, response) => {
    if (request.url === '/slow') return void setTimeout(() => response.end('late'), 8000).unref()
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><body><p>A screen that polls</p><script>fetch('/slow')</script></body>`)
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  try {
    const origin = 'http://preview.test'
    const pages = [390, 1280].map(width => ({ key: 'slow', url: `${origin}/`, width, height: 800, capture: join(dir, `slow-${width}.png`) }))
    const ran = await run(['python3', adapter], { stderr: 'pipe', env: {}, input: JSON.stringify({ pages, cookie: { name: 'poc', value: '185-A', url: origin }, route: { origin, to: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } }) })
    if (ran.status === 3) return t.skip(`Chromium cannot start: ${ran.stderr.trim()}`)
    assert.equal(ran.status, 0, ran.stderr)
    assert.equal(parseSeen(ran.stdout).length, 2)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
