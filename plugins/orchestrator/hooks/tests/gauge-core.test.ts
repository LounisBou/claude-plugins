// hooks/tests/gauge-core.test.ts
import { expect, test } from 'claude-code/testing'
import { tripGate, parseMeasure, measureFilePath, newerInstalled, runtimeChanges, runtimeDiffArgv, generationLived, type Newer } from '../gauge-core.ts'
import { currentReading, driftAnnouncement, writeMeasure, takeDrift, register as registerGauge } from '../gauge.ts'
import { briefRowOf } from '../ledger.ts'
import { logLineOf, disk, emptied, MEASURES } from './fakes.ts'
import { capture, hooksOn, hostOf, type HostParts } from '../../core/capture.ts'
import type { Events, SessionContextUsage } from '../../core/host.ts'

// The gauge's hooks, each called with a host made of the parts a test hands it.
type GaugeEvent = 'session.start' | 'session.measure' | 'session.compact' | 'session.end'
function gaugeHooks(): { [K in GaugeEvent]: (parts: HostParts, e: Events[K]) => Promise<unknown> } {
  const hooks = capture(registerGauge)
  const call = <K extends GaugeEvent>(event: K) => (parts: HostParts, e: Events[K]) => {
    const hook = hooksOn(hooks, event)[0]
    if (hook === undefined) throw new Error(`no hook ${event}`)
    return hook.handler(hostOf(parts), e, async (x: Events[K]) => x)
  }
  return { 'session.start': call('session.start'), 'session.measure': call('session.measure'), 'session.compact': call('session.compact'), 'session.end': call('session.end') }
}
// A measure event: the gauge reads its figures from the session, not from the event.
const MEASURED: Events['session.measure'] = { context: { window: 0 } }

test('the gate trips at 80 percent of the window', () => {
  expect(tripGate(79, 79000, 100000).tripped).toBe(false)
  expect(tripGate(80, 80000, 100000).tripped).toBe(true)
})

test('the gate trips at 300,000 tokens on a window of 1,000,000 or more', () => {
  expect(tripGate(29, 299999, 1000000).tripped).toBe(false)
  expect(tripGate(30, 300000, 1000000).tripped).toBe(true)
  expect(tripGate(31, 310000, 1200000).tripped).toBe(true)
})

test('a 300,000 window, an agent compacting there, trips at 240,000 and a 1,000,000 window still at 300,000', () => {
  expect(tripGate(79, 239999, 300000).tripped).toBe(false)
  expect(tripGate(80, 240000, 300000).tripped).toBe(true)
  expect(tripGate(29, 299999, 1000000).tripped).toBe(false)
  expect(tripGate(30, 300000, 1000000).tripped).toBe(true)
})

test('a window under a million no longer defers the token gate', () => {
  expect(tripGate(50, 300000, 400000).tripped).toBe(true)
  expect(tripGate(50, 299999, 400000).tripped).toBe(false)
})

test('an unreadable reading never trips', () => {
  expect(tripGate(null, null, null).tripped).toBe(false)
})

test('the tripped words name what was read', () => {
  expect(tripGate(80, 80000, 100000).words).toBe('80% (gate 80%)') // the gate: the smaller of 300,000 tokens (30 %) and 80 % of the reported window: 300,000 on 1,000,000; 160,000 on 200,000
  expect(tripGate(30, 300000, 1000000).words).toBe('300,000 tokens (gate 300,000 on a 1M window)')
})

test('env overrides move the thresholds', () => {
  expect(tripGate(50, 50000, 100000, { gate: 50 }).tripped).toBe(true)
  expect(tripGate(10, 100000, 1000000, { gateTokens: 100000 }).tripped).toBe(true)
})

test('the measure file is one JSON line at the session path, put there in one rename', async () => {
  const d = disk()
  const $ = { ...d, env: { get: async (name: string) => (name === 'CLAUDE_CONFIG_DIR' ? '/cfg' : undefined) } }
  await writeMeasure(hostOf($), 's1',
    { context_tokens: 123, context_window: 1000, context_percent: 12, model: 'a-model', updated_at: 't' })
  expect(measureFilePath('/cfg', 's1')).toBe('/cfg/claude-orchestrator/measure/s1.json')
  expect(measureFilePath('/cfg', 's1', '/sandbox/module')).toBe('/sandbox/module/measure/s1.json')
  expect(d.files.get('/cfg/claude-orchestrator/measure/s1.json')).toBe('{"context_tokens":123,"context_window":1000,"context_percent":12,"model":"a-model","updated_at":"t"}\n')
  // Never written in place: a reader between the host's create and its write would see an empty file.
  expect(d.inPlace).toEqual([])
  expect([...d.files.keys()]).toEqual(['/cfg/claude-orchestrator/measure/s1.json'])
})

test('a model change is announced once, naming both models', () => {
  const a = driftAnnouncement('a-model', 'another-model')
  expect(a).toBe('MODEL DRIFT: this session now answers as a-model; it answered as another-model until now. The host switched on its own (a refusal, an outage): say it to the operator in your next message; a succession does not repair it.')
})

test('a partial or empty measure line reads as unmeasured, never throws', () => {
  expect(parseMeasure('')).toBeNull()
  expect(parseMeasure('{"context_tokens":123')).toBeNull()
  expect(parseMeasure('{"context_tokens":123,"context_window":1000,"context_percent":12,"model":"a-model","updated_at":"t"}')).toMatchObject({ context_tokens: 123 })
})

test('a fresh module load announces no drift, and a later change is announced once', async () => {
  // A reload re-evaluates the module file, so lastModel starts at null on every
  // load (the host refuses import() in module code, so the reload is pinned by its
  // observable rule): the first measure of a load announces nothing — there is no
  // previous model to drift from — and a change between two measures of the same
  // load is announced exactly once, never re-announced on the next measure.
  const toasts: string[] = []
  let answersAs = 'a-model'
  const handlers = gaugeHooks()
  const $ = {
    ...disk(),
    session: {
      usage: async () => ({ context: { tokens: 1, window: 2, percent: 3 } }),
      model: async () => answersAs,
      id: async () => 's1',
    },
    env: { get: async (name: string) => (name === 'HOME' ? '/tmp/h' : undefined) },
    ui: { toast: (text: string) => { toasts.push(text) }, invalidate: () => undefined },
  }
  await handlers['session.measure']($, MEASURED)
  expect(toasts).toEqual([])
  answersAs = 'another-model'
  await handlers['session.measure']($, MEASURED)
  expect(toasts).toEqual([driftAnnouncement('another-model', 'a-model')])
  await handlers['session.measure']($, MEASURED)
  expect(toasts).toEqual([driftAnnouncement('another-model', 'a-model')])
  // The toast fades; the line itself waits for the model's next prompt, handed once.
  expect(takeDrift()).toBe(driftAnnouncement('another-model', 'a-model'))
  expect(takeDrift()).toBeNull()
})

test('a compaction removes the measure file, and a measure without figures forgets the old ones, none leaves an empty file', async () => {
  // After /compact the figures measured before it are no longer the conversation's:
  // the gate reads the measure file, and the next prompt was told the old fill. The file goes
  // (an unmeasured session has none); it is never rewritten empty, which left 0-byte files behind.
  const handlers = gaugeHooks()
  let usage: { context: SessionContextUsage } = { context: { tokens: 850, window: 1000, percent: 85 } }
  const d = disk()
  const $ = {
    ...d,
    session: { usage: async () => usage, model: async () => 'a-model', id: async () => 's-compact' },
    env: { get: async (name: string) => (name === 'CLAUDE_CONFIG_DIR' ? '/tmp/cfg' : undefined) },
    ui: { toast: () => undefined, invalidate: () => undefined },
  }
  const path = measureFilePath('/tmp/cfg', 's-compact')
  await handlers['session.measure']($, MEASURED)
  expect(d.files.has(path)).toBe(true)
  const e = {}
  expect(await handlers['session.compact']($, e)).toBe(e)
  expect(d.files.has(path)).toBe(false)
  // A subagent's compaction is its own.
  await handlers['session.measure']($, MEASURED)
  await handlers['session.compact']($, { ...e, agentId: 'a-1' })
  expect(d.files.has(path)).toBe(true)
  // Then a measure with no token count: the figures are forgotten.
  usage = { context: { window: 1000 } }
  await handlers['session.measure']($, MEASURED)
  expect(d.files.has(path)).toBe(false)
  expect(emptied(d)).toEqual([])
  takeDrift()
})

test('a session end keeps its measure file, and one never measured leaves none: no empty file is ever written', async () => {
  const handlers = gaugeHooks()
  const d = disk()
  const $ = (id: string) => ({
    ...d,
    session: { usage: async () => ({ context: { tokens: 5, window: 10, percent: 50 } }), model: async () => 'a-model', id: async () => id },
    env: { get: async (name: string) => (name === 'CLAUDE_CONFIG_DIR' ? '/tmp/cfg' : undefined) },
    ui: { toast: () => undefined, invalidate: () => undefined },
  })
  await handlers['session.measure']($('s-end'), MEASURED)
  expect(d.files.has(`${MEASURES}/s-end.json`)).toBe(true)
  await handlers['session.end']($('s-end'), { sessionId: 's-end' })
  // A subagent, or a session that ended before its first answer, was never measured.
  await handlers['session.end']($('s-never'), { sessionId: 's-never' })
  // The closed session's last figures stay: the series of closed sessions is what shows whether a change of method helped.
  expect([...d.files.keys()]).toEqual([`${MEASURES}/s-end.json`])
  expect(emptied(d)).toEqual([])
  // A compaction still removes it: the gate reads that file, and the conversation no longer has those figures.
  await handlers['session.compact']($('s-end'), {})
  expect([...d.files.keys()]).toEqual([])
})

test('a measure before the first answer writes nothing and logs nothing', async () => {
  // Live finding: the host leaves the token count and the percentage out until the
  // session's first answer, and a reading carrying them as undefined crashed every
  // reader on toLocaleString. Such a measure is no measure: no file, no log line.
  const handlers = gaugeHooks()
  const writes: string[] = []
  const $ = {
    session: {
      usage: async () => ({ context: { window: 1000000 } }),
      model: async () => 'a-model',
      id: async () => 's-early',
    },
    fs: { write: async (p: string) => { writes.push(p) }, read: async () => '' },
    env: { get: async (name: string) => (name === 'HOME' ? '/tmp/h' : undefined) },
    ui: { toast: () => undefined, invalidate: () => undefined },
  }
  const e = MEASURED
  expect(await handlers['session.measure']($, e)).toBe(e)
  expect(writes).toEqual([])
})

test('a measure with figures fills the reading the pane and the store read', async () => {
  const handlers = gaugeHooks()
  const $ = {
    ...disk(),
    session: {
      usage: async () => ({ context: { tokens: 42000, window: 100000, percent: 42 } }),
      model: async () => 'a-model',
      id: async () => 's-reading',
    },
    env: { get: async (name: string) => (name === 'HOME' ? '/tmp/h' : undefined) },
    ui: { toast: () => undefined, invalidate: () => undefined },
  }
  await handlers['session.measure']($, MEASURED)
  expect(currentReading()?.context_percent).toBe(42)
  expect(currentReading()?.context_tokens).toBe(42000)
  takeDrift()
})

test('a measure line without its figures reads as unmeasured', () => {
  expect(parseMeasure('{"context_window":1000000,"model":"a-model","updated_at":"t"}')).toBeNull()
  expect(parseMeasure('{"context_tokens":null,"context_window":1000,"context_percent":1}')).toBeNull()
  expect(parseMeasure('null')).toBeNull()
})

test('an orchestrator launched with a 75 percent gate trips at 300,000 tokens on either reading', () => {
  const env = { gate: 75 }
  expect(tripGate(29, 299999, 1000000, env).tripped).toBe(false)
  expect(tripGate(30, 300000, 1000000, env).tripped).toBe(true)
  expect(tripGate(74, 299999, 400000, env).tripped).toBe(false)
  expect(tripGate(75, 300000, 400000, env).tripped).toBe(true)
  expect(tripGate(75, 300000, 400000, env).words).toBe('75% (gate 75%)')
})

test('an explicit 75 percent gate trips at 300,000 tokens on a 400,000 window', () => {
  expect(tripGate(75, 300000, 400000, { gate: 75 }).tripped).toBe(true)
  expect(tripGate(88, 350000, 400000, { gate: 75 }).tripped).toBe(true)
})

// The gate is a token count no window moves: the smaller of the gate in tokens and the
// percentage of the reported window, the model's window, so a session hands over at the
// same token count on any large window, 533,000 as 1,000,000.
const SMALL_WINDOW = 200000
const SMALL_GATE = SMALL_WINDOW * 4 / 5

test('an orchestrator trips at the same token count on 1,000,000 and on 533,000, and by percentage on a small window', () => {
  for (const window of [1000000, 533000]) {
    expect(tripGate(56, 299999, window).tripped).toBe(false)
    expect(tripGate(56, 300000, window).tripped).toBe(true)
  }
  expect(tripGate(79, SMALL_GATE - 1, SMALL_WINDOW).tripped).toBe(false)
  expect(tripGate(80, SMALL_GATE, SMALL_WINDOW).tripped).toBe(true)
})

test('an agent trips at the same token count on 1,000,000 and on 533,000, and by percentage on a small window', () => {
  const env = { gateTokens: 240000 }
  for (const window of [1000000, 533000]) {
    expect(tripGate(45, 239999, window, env).tripped).toBe(false)
    expect(tripGate(45, 240000, window, env).tripped).toBe(true)
  }
  expect(tripGate(79, SMALL_GATE - 1, SMALL_WINDOW, env).tripped).toBe(false)
  expect(tripGate(80, SMALL_GATE, SMALL_WINDOW, env).tripped).toBe(true)
})

test('on 533,000 the words name the token gate, not the percentage', () => {
  expect(tripGate(57, 304000, 533000).words).toBe('304,000 tokens (gate 300,000 on a 533,000 window)')
})

test('a compaction that cannot remove the measure file is said, and blocks nothing', async () => {
  // The every-handler-logs rule: the compaction is never held on the store's own
  // failure, but the failure is not swallowed either — one line, the gauge's
  // own stamp naming the half that failed.
  const handlers = gaugeHooks()
  const written: string[] = []
  const $ = {
    session: { id: async () => 's1' },
    env: { get: async (name: string) => (name === 'HOME' ? '/tmp/h' : undefined) },
    fs: { read: async () => '' },
    ui: { toast: () => undefined, invalidate: () => undefined },
    plugin: { name: 'orchestrator', root: '/plugins/orch-root' },
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) { written.push(line); return { exitCode: 0, stdout: '', stderr: '' } }
        return { exitCode: 1, stdout: '', stderr: 'EIO: the measure file cannot be removed' }
      },
    },
  }
  const e = {}
  const answer = await handlers['session.compact']($, e)
  expect(answer).toBe(e)
  expect(written.length).toBe(1)
  expect(written[0]).toContain('| gauge |')
  expect(written[0]).toContain('EIO')
})

test('a reader of an empty or partial measure file reads it as unmeasured and writes nothing', async () => {
  const d = disk(new Map([[`${MEASURES}/s-empty.json`, ''], [`${MEASURES}/s-partial.json`, '{"context_tokens":12']]))
  const $ = { ...d, env: { get: async (name: string) => (name === 'CLAUDE_CONFIG_DIR' ? '/tmp/cfg' : undefined) } }
  for (const id of ['s-empty', 's-partial']) {
    expect(parseMeasure(await $.fs.read(`${MEASURES}/${id}.json`))).toBeNull()
  }
  // The gauge's own read-back (the start kept across a reload) is a read: the file stays as it was.
  const handlers = gaugeHooks()
  d.history.length = 0
  await handlers['session.measure']({
    ...$, session: { usage: async () => ({ context: { tokens: 1, window: 2, percent: 3 } }), model: async () => 'a-model', id: async () => 's-empty' },
    ui: { toast: () => undefined, invalidate: () => undefined },
  }, MEASURED)
  expect(parseMeasure(d.files.get(`${MEASURES}/s-empty.json`)!)).toMatchObject({ context_tokens: 1 })
  expect(d.files.get(`${MEASURES}/s-partial.json`)).toBe('{"context_tokens":12')
  takeDrift()
})

// Each role's starting context, and the brief it started on with its size, measured at every
// start: the first figure of a session is kept in its measure file on every later measure, read
// back after a reload of the module, and the launcher's ORCHESTRATOR_BRIEF names the brief.
test('the measure file keeps the session\'s start: its first figure and the brief it started on', async () => {
  const handlers = gaugeHooks()
  const d = disk(new Map<string, string>([['/w/brief.md', 'x'.repeat(4321)]]))
  const files = d.files
  const usage = { context: { tokens: 21000, window: 1000000, percent: 2 } }
  const $ = (id: string, env: Record<string, string>) => ({
    ...d,
    session: { id: async () => id, usage: async () => usage, model: async () => 'a-model' },
    env: { get: async (name: string) => ({ HOME: '/tmp/h', ...env } as Record<string, string>)[name] },
    ui: { toast: () => undefined, invalidate: () => undefined },
  })
  const measure = (dollar: HostParts) => handlers['session.measure'](dollar, { context: usage.context })
  const fileOf = (id: string) => JSON.parse(files.get(`/tmp/h/.claude/claude-orchestrator/measure/${id}.json`)!)
  await measure($('s-start', { ORCHESTRATOR_BRIEF: '/w/brief.md' }))
  usage.context = { tokens: 90000, window: 1000000, percent: 9 }
  await measure($('s-start', { ORCHESTRATOR_BRIEF: '/w/brief.md' }))
  const kept = fileOf('s-start')
  expect(kept.context_tokens).toBe(90000)
  expect(kept.start.tokens).toBe(21000)
  expect(kept.start.brief).toBe('/w/brief.md')
  expect(kept.start.brief_bytes).toBe(4321)
  // A session the module never measured, whose file holds a start (a reload): the start is kept.
  files.set('/tmp/h/.claude/claude-orchestrator/measure/s-reloaded.json', JSON.stringify({ ...kept, start: { ...kept.start, tokens: 7 } }) + '\n')
  await measure($('s-reloaded', {}))
  expect(fileOf('s-reloaded').start.tokens).toBe(7)
  // A session started on no brief, or on one that cannot be read.
  await measure($('s-plain', {}))
  expect(fileOf('s-plain').start).toMatchObject({ tokens: 90000, brief: null, brief_bytes: null })
  await measure($('s-gone', { ORCHESTRATOR_BRIEF: '/w/gone.md' }))
  expect(fileOf('s-gone').start).toMatchObject({ brief: '/w/gone.md', brief_bytes: null })
})

// A compaction removes the measure file, its start with it, and a resumed launch exports no brief:
// the brief has a file of its own, which no later measure without one rewrites.
test('a resumed session\'s cost row is found after a compaction removed its measure', async () => {
  const handlers = gaugeHooks()
  const d = disk(new Map([['/briefs/app/row.md', '# brief\n\nRow: 9\n']]))
  const launch = (env: Record<string, string>) => ({
    ...d,
    fs: { ...d.fs, list: async () => [] },
    session: { id: async () => 's-resumed', usage: async () => ({ context: { tokens: 1, window: 2, percent: 3 } }), model: async () => 'a-model' },
    env: { get: async (name: string) => ({ CLAUDE_CONFIG_DIR: '/tmp/cfg', ...env } as Record<string, string>)[name] },
    ui: { toast: () => undefined, invalidate: () => undefined },
  })
  const first = launch({ ORCHESTRATOR_BRIEF: '/briefs/app/row.md' })
  await handlers['session.measure'](first, MEASURED)
  await handlers['session.end'](first, { sessionId: 's-resumed' } as Events['session.end'])
  const resumed = launch({})
  await handlers['session.compact'](resumed, {} as Events['session.compact'])
  await handlers['session.measure'](resumed, MEASURED)
  expect(await briefRowOf(hostOf(resumed), 'Agent: x', 's-resumed')).toEqual({ row: 9, dir: '/briefs/app' })
  takeDrift()
})

test('a session start removes the module\'s own empty measure files older than a day, and nothing else', async () => {
  const handlers = gaugeHooks()
  const DAY = 24 * 3600 * 1000
  const now = Date.now()
  const d = disk(new Map([
    [`${MEASURES}/old-empty.json`, ''], [`${MEASURES}/new-empty.json`, ''],
    [`${MEASURES}/old-full.json`, '{"context_tokens":1}\n'], [`${MEASURES}/old-empty.json.tmp-1-abc`, ''],
  ]))
  const age: Record<string, number> = { 'old-empty.json': 2 * DAY, 'new-empty.json': 1000, 'old-full.json': 9 * DAY, 'old-empty.json.tmp-1-abc': 2 * DAY }
  const $ = {
    ...d,
    fs: { ...d.fs, list: async () => [...d.files.keys()].map(path => {
      const name = path.slice(path.lastIndexOf('/') + 1)
      return { name, kind: 'file' as const, size: d.files.get(path)!.length, isLink: false, mtimeMs: now - (age[name] ?? 0) }
    }) },
    env: { get: async (name: string) => (name === 'CLAUDE_CONFIG_DIR' ? '/tmp/cfg' : undefined) },
  }
  const e = { cwd: '/w' }
  expect(await handlers['session.start']($, e)).toBe(e)
  expect([...d.files.keys()].sort()).toEqual([`${MEASURES}/new-empty.json`, `${MEASURES}/old-empty.json.tmp-1-abc`, `${MEASURES}/old-full.json`])
})

// The gate the session is held to, in tokens, is written beside its figures: the readers that
// show it (statusbar) take the owner's figure instead of re-deriving it from the variables.
test('the measure file carries its version and the session\'s gate in tokens on its window', async () => {
  const handlers = gaugeHooks()
  const d = disk()
  const files = d.files
  const $ = (id: string, window: number, env: Record<string, string>) => ({
    ...d,
    session: { id: async () => id, usage: async () => ({ context: { tokens: 1000, window, percent: 1 } }), model: async () => 'a-model' },
    env: { get: async (name: string) => ({ HOME: '/tmp/h', ...env } as Record<string, string>)[name] },
    ui: { toast: () => undefined, invalidate: () => undefined },
  })
  const gateOf = async (id: string, window: number, env: Record<string, string> = {}) => {
    await handlers['session.measure']($(id, window, env), MEASURED)
    const file = JSON.parse(files.get(`/tmp/h/.claude/claude-orchestrator/measure/${id}.json`)!)
    expect(file.version).toBe(1)
    return file.gate_tokens
  }
  expect(await gateOf('g-large', 1000000)).toBe(300000)
  expect(await gateOf('g-small', 200000)).toBe(160000)
  expect(await gateOf('g-tokens', 1000000, { ORCHESTRATOR_CONTEXT_GATE_TOKENS: '250000' })).toBe(250000)
  expect(await gateOf('g-percent', 200000, { ORCHESTRATOR_CONTEXT_GATE: '50' })).toBe(100000)
  takeDrift()
})

// The newer installed commit: the session's own is its plugin root's deploy directory, the
// installed one the state file beside it, read through an injected reader.
const OWN = 'a'.repeat(40)
const NEWER = 'b'.repeat(40)
const DEPLOYED_ROOT = `/cfg/deploys/lounisbou/${OWN}/plugins/orchestrator`
const deployState = (...history: string[]): string => JSON.stringify({
  version: 1, repo: 'owner/name', marketplace: 'lounisbou', history: history.map(commit => ({ commit, at: '2026-01-01T00:00:00Z' })), skipped: [], pending: false, plugins: {},
})
const DIRS = (installed: string): { ownDir: string; installedDir: string } => ({ ownDir: `/cfg/deploys/lounisbou/${OWN}`, installedDir: `/cfg/deploys/lounisbou/${installed}` })
const reading = (text: string) => {
  const paths: string[] = []
  return { paths, read: async (path: string) => { paths.push(path); return text } }
}

test('a session running the installed commit is told nothing', async () => {
  expect(await newerInstalled(DEPLOYED_ROOT, reading(deployState(OWN)).read, null)).toBe(null)
})

test('a commit installed over the session\'s own is named, read from the state file beside its directory', async () => {
  const file = reading(deployState(NEWER, OWN))
  expect(await newerInstalled(DEPLOYED_ROOT, file.read, null)).toEqual({ own: OWN, installed: NEWER, ...DIRS(NEWER) })
  expect(file.paths).toEqual(['/cfg/deploys/lounisbou/installed.json'])
})

test('a commit already told is not told again, and the next one is', async () => {
  const later = 'c'.repeat(40)
  expect(await newerInstalled(DEPLOYED_ROOT, reading(deployState(NEWER, OWN)).read, NEWER)).toBe(null)
  expect(await newerInstalled(DEPLOYED_ROOT, reading(deployState(later, NEWER, OWN)).read, NEWER)).toEqual({ own: OWN, installed: later, ...DIRS(later) })
})

test('a plugin that does not run from a deploy directory reads nothing and is told nothing', async () => {
  const file = reading(deployState(NEWER))
  expect(await newerInstalled('/cfg/plugins/cache/lounisbou/orchestrator/1.2.3', file.read, null)).toBe(null)
  expect(file.paths).toEqual([])
})

test('a state file that cannot be read, or is not valid, is silence', async () => {
  expect(await newerInstalled(DEPLOYED_ROOT, async () => { throw new Error('ENOENT') }, null)).toBe(null)
  expect(await newerInstalled(DEPLOYED_ROOT, reading('not json').read, null)).toBe(null)
  expect(await newerInstalled(DEPLOYED_ROOT, reading('{"version":2}').read, null)).toBe(null)
})

test('a newer install is told only once no other has followed it for half an hour', async () => {
  const at = Date.parse('2026-01-01T00:00:00Z')
  const file = reading(deployState(NEWER, OWN))
  expect(await newerInstalled(DEPLOYED_ROOT, file.read, null, at + 29 * 60_000)).toBe(null)
  expect(await newerInstalled(DEPLOYED_ROOT, file.read, null, at + 30 * 60_000)).toEqual({ own: OWN, installed: NEWER, ...DIRS(NEWER) })
})

// A state file whose entries carry their own install times, newest first.
const timedState = (...history: Array<[string, string]>): string => JSON.stringify({
  version: 1, repo: 'owner/name', marketplace: 'lounisbou', history: history.map(([commit, at]) => ({ commit, at })), skipped: [], pending: false, plugins: {},
})

test('an install more than twenty minutes newer than the session\'s own is told once before the settle, then only after it', async () => {
  const own = Date.parse('2026-01-01T00:00:00Z')
  const newer = own + 21 * 60_000
  const file = reading(timedState([NEWER, new Date(newer).toISOString()], [OWN, new Date(own).toISOString()]))
  // Five minutes after the newer install: the settle has not passed, the cap has.
  expect(await newerInstalled(DEPLOYED_ROOT, file.read, null, newer + 5 * 60_000)).toEqual({ own: OWN, installed: NEWER, ...DIRS(NEWER) })
  // A session already told once waits for the settle.
  expect(await newerInstalled(DEPLOYED_ROOT, file.read, null, newer + 5 * 60_000, true)).toBe(null)
  expect(await newerInstalled(DEPLOYED_ROOT, file.read, null, newer + 30 * 60_000, true)).toEqual({ own: OWN, installed: NEWER, ...DIRS(NEWER) })
  // Nineteen minutes apart is under the cap: the settle alone decides.
  const close = own + 19 * 60_000
  const near = reading(timedState([NEWER, new Date(close).toISOString()], [OWN, new Date(own).toISOString()]))
  expect(await newerInstalled(DEPLOYED_ROOT, near.read, null, close + 5 * 60_000)).toBe(null)
})

const NEWER_DIRS: Newer = { own: OWN, installed: NEWER, ...DIRS(NEWER) }
const OWN_PLUGINS = `/cfg/deploys/lounisbou/${OWN}/plugins`
const NEW_PLUGINS = `/cfg/deploys/lounisbou/${NEWER}/plugins`

test('the comparison leaves out the parts of a plugin that never run', () => {
  expect(runtimeDiffArgv(NEWER_DIRS)).toEqual(['diff', '-rq', '-x', 'tests', '-x', 'docs', '-x', 'ci', '-x', 'evals', '-x', '.claude-plugin', OWN_PLUGINS, NEW_PLUGINS])
})

test('only a runtime file of a loaded plugin counts as a change', () => {
  const out = [
    `Files ${OWN_PLUGINS}/orchestrator/hooks/guards.ts and ${NEW_PLUGINS}/orchestrator/hooks/guards.ts differ`,
    `Files ${OWN_PLUGINS}/orchestrator/README.md and ${NEW_PLUGINS}/orchestrator/README.md differ`,
    `Files ${OWN_PLUGINS}/orchestrator/skills/x/evals/a.json and ${NEW_PLUGINS}/orchestrator/skills/x/evals/a.json differ`,
    `Only in ${NEW_PLUGINS}/github/engine: new.py`,
    `Only in ${NEW_PLUGINS}/orchestrator: agents`,
    `Only in ${NEW_PLUGINS}: brand-new`,
    `Files ${OWN_PLUGINS}/norms/hooks/a.ts and ${NEW_PLUGINS}/norms/hooks/a.ts differ`,
  ].join('\n')
  expect(runtimeChanges(out, NEWER_DIRS, new Set(['orchestrator', 'github']))).toEqual(['orchestrator/hooks/guards.ts', 'github/engine/new.py', 'orchestrator/agents'])
  // Settings unread: every plugin of the session's own commit counts.
  expect(runtimeChanges(out, NEWER_DIRS, null)).toEqual(['orchestrator/hooks/guards.ts', 'github/engine/new.py', 'orchestrator/agents', 'norms/hooks/a.ts'])
  expect(runtimeChanges(`Files ${OWN_PLUGINS}/orchestrator/docs/design.md and ${NEW_PLUGINS}/orchestrator/docs/design.md differ`, NEWER_DIRS, null)).toEqual([])
})

test('an orchestrator\'s generation has lived after two hours or 150,000 tokens', () => {
  const start = (at: string) => ({ tokens: 1, at, brief: null, brief_bytes: null })
  const now = Date.parse('2026-01-01T02:00:00Z')
  expect(generationLived(null, now)).toBe(false)
  expect(generationLived({ context_tokens: 149_999, start: start('2026-01-01T00:00:01Z') }, now)).toBe(false)
  expect(generationLived({ context_tokens: 150_000 }, now)).toBe(true)
  expect(generationLived({ context_tokens: 10, start: start('2026-01-01T00:00:00Z') }, now)).toBe(true)
  expect(generationLived({ context_tokens: 10 }, now)).toBe(false)
})
