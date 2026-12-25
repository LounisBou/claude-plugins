// hooks/tests/resting.test.ts
// The launched sessions that are not working, over a faked $: the store's rows, wait files, chains and host records of
// one orchestrator's tick, what it closes, and what a launched session's own rest ends.
import { expect, test } from 'claude-code/testing'
import { CLOSE_MS, endOwn, ownRest, REST_MS, RESTING_RETRY_MS, RESTING_TICK_MS, register as registerResting, restingSessions, restingTick, restSince, sentToEnded } from '../resting.ts'
import { ENDED_KEPT_MS, keepEnded } from '../ended-rest.ts'
import { deliveredPass, HOLD_MS, register as registerDelivered } from '../delivered.ts'
import { atRestPastCache } from '../supervision.ts'
import { register as registerSupervision, relayTurnEnd } from '../supervision.ts'
import { HANDED_MS } from '../ledger.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { register } from '../register.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/resting-home'
const DATA = `${HOME}/.claude/claude-orchestrator`
const SESSIONS = `${HOME}/.claude/sessions`
const NOW = Date.parse('2026-12-02T11:00:00Z')
const LONG_AGO = NOW - 12 * 3600_000

type One = { id: string; pid: string; tty: string; name: string; status: string; since?: number; wait?: object; role?: string }

// This orchestrator, its own agent on its chain, an orchestrator elsewhere with its own, then sessions whose orchestrator
// is gone: the chain that names them (ttys090) has no live owner.
const SESSIONS_HELD: readonly One[] = [
  { id: 's-me', pid: '501', tty: 'ttys001', name: 'Orch: billing', status: 'idle', role: 'orchestrator' },
  { id: 's-mine', pid: '502', tty: 'ttys002', name: 'Work: mine', status: 'shell', wait: { waiting: 'waiting', blocks: 'the merge' } },
  { id: 's-other', pid: '503', tty: 'ttys003', name: 'Orch: payments', status: 'busy', role: 'orchestrator' },
  { id: 's-theirs', pid: '504', tty: 'ttys004', name: 'Work: theirs', status: 'idle' },
  // The case that stayed open 12 hours: no pull request, no row, no live orchestrator, a last turn with no status line.
  { id: 's-lost', pid: '505', tty: 'ttys005', name: 'Agent: lost', status: 'idle' },
  { id: 's-done', pid: '506', tty: 'ttys006', name: 'Work: done', status: 'idle', wait: { waiting: 'delivered', blocks: 'delivered' } },
  { id: 's-asked', pid: '507', tty: 'ttys007', name: 'Work: asked', status: 'idle', wait: { waiting: 'operator', blocks: 'his word' } },
  { id: 's-dated', pid: '508', tty: 'ttys008', name: 'Work: dated', status: 'idle', wait: { waiting: 'waiting', blocks: 'until 2026-12-03T08:00:00Z' } },
  { id: 's-busy', pid: '509', tty: 'ttys009', name: 'Work: busy', status: 'busy' },
  { id: 's-fresh', pid: '510', tty: 'ttys010', name: 'Work: fresh', status: 'idle', since: NOW - REST_MS + 1000 },
  { id: 's-kept', pid: '511', tty: 'ttys011', name: 'Work: resident', status: 'idle' },
  { id: 's-bounded', pid: '512', tty: 'ttys012', name: 'Work: bounded', status: 'idle', wait: { waiting: 'blocked', blocks: 'the rebase — wakes: your reply — until 2026-12-03T08:00:00Z' } },
]

// `delivered`: sessions whose last turn ended on done besides; `shell`: sessions whose host keeps a background shell.
function world(options: { delivered?: readonly string[]; shell?: readonly string[] } = {}) {
  const chain = (tty: string, extra: object = {}) => `${JSON.stringify({ tab_id: 't', tty: `/dev/${tty}`, owner: 'w1', ...extra })}\n`
  const files = new Map<string, string>([
    [`${DATA}/chains/ttys001.jsonl`, chain('ttys002')],
    [`${DATA}/chains/ttys003.jsonl`, chain('ttys004')],
    [`${DATA}/chains/ttys090.jsonl`, ['ttys005', 'ttys006', 'ttys007', 'ttys008', 'ttys009', 'ttys010', 'ttys012'].map(tty => chain(tty)).join('')],
    [`${DATA}/chains/ttys099.jsonl`, chain('ttys011', { resident: true })],
  ])
  for (const one of SESSIONS_HELD) {
    files.set(`${DATA}/store/sessions/${one.id}`, JSON.stringify({ role: one.role ?? 'worker', name: one.name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString(), pid: one.pid, tty: `/dev/${one.tty}` }))
    files.set(`${SESSIONS}/${one.pid}.json`, JSON.stringify({ sessionId: one.id, name: one.name, status: one.status, statusUpdatedAt: one.since ?? LONG_AGO, cwd: '/w/clone' }))
    if (one.wait !== undefined) files.set(`${DATA}/store/waits/${one.id}`, JSON.stringify({ name: one.name, pid: one.pid, ...one.wait }))
  }
  for (const id of options.delivered ?? []) files.set(`${DATA}/store/waits/${id}`, JSON.stringify({ name: id, pid: null, waiting: 'delivered', blocks: 'delivered' }))
  for (const one of SESSIONS_HELD) {
    if (options.shell?.includes(one.id)) files.set(`${SESSIONS}/${one.pid}.json`, JSON.stringify({ sessionId: one.id, name: one.name, status: 'shell', statusUpdatedAt: LONG_AGO, cwd: '/w/clone' }))
  }
  // When a file was last written: long ago, unless a case says otherwise.
  const written = new Map<string, number>()
  // What a case makes fail: a path whose listing or reading throws, and a submit that throws.
  const broken = { path: '', submit: false }
  const prompts: string[] = []
  const closes: string[][] = []
  const closeEnvs: (Record<string, string> | undefined)[] = []
  const pushes: string[] = []
  const logs: string[] = []
  const runs: string[][] = []
  const dropped = { next: false }
  // What the launcher exports in a session it spawned, and the host commands the module ran.
  const env: Record<string, string> = { HOME }
  const commands: string[] = []
  // The session's state, which the host holds across a reload of the module.
  const state = new Map<string, unknown>()
  // What a case makes of an agent's checkout and of the launcher's close.
  const checkout = { status: '', ahead: '0\n', closeFails: false }
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => env[key] },
    session: { id: async () => 's-me' },
    command: { run: async ({ command }: { command: string }) => { commands.push(command); return {} } },
    state: {
      get: async (ref: { plugin: string; key: string }) => (state.has(`${ref.plugin}.${ref.key}`) ? { value: state.get(`${ref.plugin}.${ref.key}`) } : undefined),
      set: async (ref: { plugin: string; key: string }, value: unknown) => { state.set(`${ref.plugin}.${ref.key}`, value); return undefined },
    },
    clock: { sleep: async () => undefined, after: () => ({ cancel: () => undefined }) },
    ui: { toast: () => undefined },
    tool: { call: async (input: Record<string, unknown>) => { pushes.push(String(input['message'])); return {} } },
    prompt: { submit: async ({ text }: { text: string }) => { if (broken.submit) throw new Error('no host'); prompts.push(text); return dropped.next ? { drop: 'busy' } : undefined } },
    fs: {
      read: async (p: string) => { if (p === broken.path) throw new Error('EIO'); if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: files.get(p)!.length, mtimeMs: NOW } },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => dir === broken.path ? Promise.reject(new Error('EIO')) : [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false, mtimeMs: written.get(`${dir}/${p.slice(dir.length + 1)}`) ?? LONG_AGO })),
    },
    process: {
      run: async (argv: readonly string[], opts?: { env?: Record<string, string> }) => {
        const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
        const log = logLineOf(argv)
        if (log !== null) { logs.push(log); return ok() }
        runs.push([...argv])
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        if (argv[0] === 'ps' && argv[1] === '-A') return ok(SESSIONS_HELD.map(one => `${one.pid} S+ ${one.tty}`).join('\n'))
        if (argv[0] === 'git') return ok(argv[1] === 'rev-list' ? checkout.ahead : checkout.status)
        if (argv[0] === 'bash' && argv[2] === 'close' && checkout.closeFails) return { exitCode: 1, stdout: '', stderr: 'ERROR: close: refused' }
        if (argv[0] === 'bash' && argv[2] === 'close') { closes.push([...argv]); closeEnvs.push(opts?.env) }
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!) }
        if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return ok()
      },
    },
  })
  const closed = () => closes.map(argv => argv[4])
  const news = (session: string) => files.get(`${DATA}/store/news/sessions/${session}`) ?? ''
  return { dollar, files, prompts, closes, closeEnvs, closed, pushes, dropped, broken, written, logs, runs, checkout, env, commands, news }
}

// Seen 2026-12-24: a review session no live orchestrator held, its verdict recorded, 21 min at rest, and the coordinator
// wrote the operator the close command to type. Mutation: `if (!closable(one) || now - one.since < CLOSE_MS) continue`
// turned into a plain `continue` in restingTick: nothing is closed.
test('a session no live orchestrator holds, still at rest past the bound, is closed by the tick, and nobody is told', async () => {
  const { dollar, prompts, closes, pushes, logs } = world()
  expect(await restingTick(dollar, NOW)).toBe(RESTING_TICK_MS)
  // The orphans, done or with no status line; this orchestrator's own waits on a merge, another's is that one's.
  expect(closes.map(argv => argv.slice(3))).toEqual([['--tty', '/dev/ttys005', '--expect-title', 'Agent: lost'], ['--tty', '/dev/ttys006', '--expect-title', 'Work: done']])
  expect(prompts).toEqual([])
  expect(pushes).toEqual([])
  expect(logs.filter(line => line.includes('closed past the bound'))).toHaveLength(2)
  // And an orchestrator arms the reading at its turn's end; launched by nobody, it arms no reading of its own rest.
  const armed: number[] = []
  dollar.clock.after = (ms: number) => { armed.push(ms); return { cancel: () => undefined } }
  await hooksOn(capture<World>(registerResting), 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  expect(armed).toEqual([RESTING_TICK_MS])
})

// « Work: x » resumed by the operator himself, with the host's own resume: the launcher made no chain entry for it. Mutation: `&& !one.chained`
// removed from restingTick: both are closed.
test('a session named like a worker that no chain names is the operator\'s own: no reading closes it', async () => {
  const { dollar, files, closed } = world()
  files.delete(`${DATA}/chains/ttys090.jsonl`)
  await restingTick(dollar, NOW)
  expect(closed()).toEqual([])
  // Nor one a chain names on a tty since recycled, in another window than the one the launcher made.
  const entry = JSON.stringify({ tab_id: 'tmux:/tmp/home.sock:@9', tty: '/dev/ttys005', owner: 'w1' })
  files.set(`${DATA}/chains/ttys090.jsonl`, `${entry}\n`)
  const row = `${DATA}/store/sessions/s-lost`
  files.set(row, JSON.stringify({ ...JSON.parse(files.get(row)!) as object, tmux: 'home:@4.%7', chain_owner: 'tmux:/tmp/home.sock:%7' }))
  await restingTick(dollar, NOW)
  expect(closed()).toEqual([])
  files.set(`${DATA}/chains/ttys090.jsonl`, `${entry.replace('@9', '@4')}\n`)
  await restingTick(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys005'])
})

test('a reading that cannot be made whole closes and tells nothing', async () => {
  const { dollar, files, prompts, closed, broken } = world({ delivered: ['s-mine', 's-theirs', 's-kept'] })
  for (const path of [`${DATA}/chains`, `${DATA}/chains/ttys003.jsonl`, `${DATA}/chains/ttys099.jsonl`, `${DATA}/store/sessions/s-other`]) {
    broken.path = path
    await expect(restingTick(dollar, NOW)).rejects.toThrow('nothing judged')
  }
  broken.path = ''
  const chain = files.get(`${DATA}/chains/ttys099.jsonl`)!
  files.set(`${DATA}/chains/ttys099.jsonl`, '{ torn')
  await expect(restingTick(dollar, NOW)).rejects.toThrow('is no chain')
  expect(closed()).toEqual([])
  expect(prompts).toEqual([])
  files.set(`${DATA}/chains/ttys099.jsonl`, chain)
  await restingTick(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002', '/dev/ttys005', '/dev/ttys006'])
})

test('a delivered session whose host keeps a background shell is closed', async () => {
  const { dollar, closed } = world({ shell: ['s-done'] })
  await restingTick(dollar, NOW)
  expect(closed()).toContain('/dev/ttys006')
})

test('a session whose chain was just handed to a successor with no row yet is held, nothing of it judged', async () => {
  const { dollar, files, prompts, closed, written } = world({ delivered: ['s-mine'] })
  written.set(`${DATA}/chains/ttys050.jsonl`, NOW)
  files.set(`${DATA}/chains/ttys050.jsonl`, files.get(`${DATA}/chains/ttys001.jsonl`)!)
  files.delete(`${DATA}/chains/ttys001.jsonl`)
  await restingTick(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys005', '/dev/ttys006'])
  expect(prompts).toEqual([])
  // Past the bound with still no row, nobody holds it.
  await restingTick(dollar, NOW + HANDED_MS)
  expect(closed()).toContain('/dev/ttys002')
})

const HEAD = 'a'.repeat(40)
const MARK = `${DATA}/store/closed-delivered/s-mine`
const HELD = `${DATA}/store/held-deliveries/Orch__billing`
const LINE = '[module] Work: x reports its delivery; verify on the artifact'

// The wait file of a session whose delivery is recorded.
const deliveredBy = (files: Map<string, string>, session: string, extra: object = {}) =>
  void files.set(`${DATA}/store/waits/${session}`, JSON.stringify({ name: session, pid: null, waiting: 'delivered', blocks: 'delivered', delivered_head: HEAD, ...extra }))

// This orchestrator's chain, naming these ttys.
const chainOf = (files: Map<string, string>, ...ttys: string[]) =>
  void files.set(`${DATA}/chains/ttys001.jsonl`, ttys.map(tty => `${JSON.stringify({ tab_id: 't', tty: `/dev/${tty}`, owner: 'w1' })}\n`).join(''))

// Timers the module arms, run by hand.
function timersOf(dollar: ReturnType<typeof world>['dollar']): (() => Promise<void>)[] {
  const timers: (() => Promise<void>)[] = []
  dollar.clock.after = (_ms: number, run: () => unknown) => { timers.push(async () => { await run() }); return { cancel: () => undefined } }
  return timers
}

const fromPeer = (name: string, body: string) => ({ origin: { kind: 'peer' }, text: `<cross-session-message from="uds:/tmp/s.sock" from-name="${name}">\n${body}\n</cross-session-message>` })

test('a recorded delivery is closed at once, its orchestrator told how to resume it', async () => {
  const { dollar, files, prompts, closed } = world()
  // This orchestrator is at work: its own rest is not what is read here.
  files.set(`${SESSIONS}/501.json`, JSON.stringify({ sessionId: 's-me', name: 'Orch: billing', status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone' }))
  deliveredBy(files, 's-mine', { unanswered: '2026-12-02T10:59:00.000Z' })
  // It has rested no time at all.
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Work: mine', status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone' }))
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('spawn --resume s-mine --dir "/w/clone" --title "Work: mine"')
  // The launcher is named, its deployed path never spelled out in each line.
  expect(prompts[0]).not.toContain('iterm-agent.sh')
  expect(JSON.parse(files.get(MARK)!)).toEqual({ session: 's-mine', agent: 'Work: mine', orchestration: 'Orch: billing', head: HEAD, unanswered: '2026-12-02T10:59:00.000Z', at: new Date(NOW).toISOString() })
})

test('a recorded delivery its facts keep open says why in the log', async () => {
  const { dollar, files, closed, logs, checkout } = world()
  deliveredBy(files, 's-mine')
  checkout.status = ' M a.ts\n'
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual([])
  expect(logs.some(line => line.includes('Work: mine kept open on its delivery: tree not clean'))).toBe(true)
})

test('deliveries waiting together reach their orchestrator in one prompt, kept in the store until it is taken', async () => {
  const { dollar, prompts, broken } = world()
  const timers: number[] = []
  dollar.clock.after = (ms: number) => { timers.push(ms); return { cancel: () => undefined } }
  const receive = hooksOn(capture<World>(registerDelivered), 'session.receive')[0]!.handler
  for (const name of ['Work: mine', 'Work: theirs']) {
    const text = `<cross-session-message from="uds:/tmp/s.sock" from-name="${name}">\n[module] ${name} reports its delivery; verify on the artifact\nreply with SendMessage to: ${name}\n</cross-session-message>`
    expect(await receive(dollar, { origin: { kind: 'peer' }, text }, async () => 'passed')).toHaveProperty('consumed')
  }
  expect(timers).toEqual([HOLD_MS])
  expect(prompts).toEqual([])
  // A prompt not taken loses nothing: the lines are read in the store, with no memory of the module.
  broken.submit = true
  await expect(deliveredPass(dollar, NOW)).rejects.toThrow('no host')
  broken.submit = false
  await deliveredPass(dollar, NOW)
  await deliveredPass(dollar, NOW)
  expect(prompts).toHaveLength(1)
  for (const name of ['Work: mine', 'Work: theirs']) expect(prompts[0]).toContain(`${name} reports its delivery`)
})

test('an agent whose tree, commits, host or close forbid it stays open, unmarked and unsaid', async () => {
  const answered = (stdout: string, exitCode = 0) => ({ exitCode, stdout, stderr: '' })
  const forbidding: Record<string, (argv: readonly string[]) => ReturnType<typeof answered> | null> = {
    dirty: argv => (argv[0] === 'git' && argv[1] === 'status' ? answered(' M a.ts\n') : null),
    unpushed: argv => (argv[0] === 'git' && argv[1] === 'rev-list' ? answered('1\n') : null),
    'close refused': argv => (argv[0] === 'bash' && argv[2] === 'close' ? answered('', 3) : null),
    busy: () => null,
  }
  for (const [why, forbids] of Object.entries(forbidding)) {
    const { dollar, files, prompts, closed } = world()
    deliveredBy(files, 's-mine')
    if (why === 'busy') files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Work: mine', status: 'busy', statusUpdatedAt: LONG_AGO, cwd: '/w/clone' }))
    const run = dollar.process.run
    dollar.process.run = async (argv, init) => forbids(argv) ?? run(argv, init)
    await deliveredPass(dollar, NOW)
    expect([why, closed(), files.has(MARK), prompts]).toEqual([why, [], false, []])
    if (why === 'busy') expect((await restingSessions(dollar, NOW, 0)).map(one => one.session)).not.toContain('s-mine')
  }
})

test('of the agents that say done, only its own worker with a recorded delivery is closed, never a review session', async () => {
  const { dollar, files, closed } = world()
  chainOf(files, 'ttys002', 'ttys006', 'ttys005', 'ttys010')
  deliveredBy(files, 's-mine')
  deliveredBy(files, 's-done', { delivered_head: null })
  deliveredBy(files, 's-lost', { waiting: 'waiting', blocks: 'the merge' })
  deliveredBy(files, 's-theirs')
  deliveredBy(files, 's-fresh')
  files.set(`${DATA}/prompts/launch-Work--fresh-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `abcdef0`, base main\n')
  expect((await restingSessions(dollar, NOW, 0)).find(one => one.session === 's-lost')?.delivered).toBe(null)
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
})

// torrent-mate#1015 to #1017, 2026-12-02: the closes owed at the orchestrator's verdicts, held in memory, were lost at a reload.
test('after a reload, a delivered review is closed on a review another session recorded at its head since it started, one recorded before keeps it open', async () => {
  const { dollar, files, closed, logs } = world()
  const timers = timersOf(dollar)
  chainOf(files, 'ttys002', 'ttys006')
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `aaaaaaa`, base main\n')
  for (const [session, launch, pid, startedAt] of [['s-mine', 'Work--mine', '502', NOW - 120_000], ['s-done', 'Work--done', '506', NOW - 30_000]] as const) {
    deliveredBy(files, session)
    files.set(`${DATA}/prompts/launch-${launch}-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
    const row = `${DATA}/store/sessions/${session}`
    files.set(row, JSON.stringify({ ...JSON.parse(files.get(row)!) as object, repo: 'Acme/App' }))
    files.set(`${SESSIONS}/${pid}.json`, JSON.stringify({ sessionId: session, status: 'idle', statusUpdatedAt: 0, cwd: '/w/clone', startedAt }))
  }
  files.set(`${HOME}/.claude/pr-records/acme/app/${HEAD}/review.20261202T105900Z.orchestrator.json`,
    JSON.stringify({ v: 1, repo: 'acme/app', pr: 7, head: HEAD, kind: 'review', result: 'fail', producer: 'orchestrator', detail: '', session: 's-me', at: '2026-12-02T10:59:00Z' }))
  // The module reloaded owes nothing: its start arms the reading.
  await hooksOn(capture<World>(registerDelivered), 'session.start')[0]!.handler(dollar, { cwd: '/w' }, async () => undefined)
  await timers.shift()!()
  expect(closed()).toEqual(['/dev/ttys002'])
  // The one kept says why, as a pass that skips silently leaves its case unreadable (Review: 1013 merge, 2026-12-02).
  expect(logs.some(line => line.includes(`Work: done kept open: no review read at ${HEAD} (1 recorded there, none since it started), no verdict of its own (no relayed turn end)`))).toBe(true)
})

// Review: 1971 r1, 2026-12-04: its own review stood at its head, and the log said six times that none was recorded.
test('a delivered review kept open says which input its readings lacked, and that none is recorded only when they met none', async () => {
  const { dollar, files, closed, logs } = world()
  chainOf(files, 'ttys002', 'ttys005', 'ttys006', 'ttys008', 'ttys010')
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `aaaaaaa`, base main\n')
  const OTHER = 'c'.repeat(40)
  // What each one lacks: s-mine a repository on its row and a relayed turn end, s-lost a repository and a turn end sent after
  // its verdict (10:59), s-done a start time, s-fresh a record since it started; s-dated lacks nothing, and its head holds none.
  const lacks = [
    { session: 's-mine', launch: 'Work--mine', pid: '502', repo: null, startedAt: LONG_AGO, wait: {} },
    { session: 's-lost', launch: 'Agent--lost', pid: '505', repo: null, startedAt: LONG_AGO, wait: { relayed_at: '2026-12-02T10:58:00.000Z' } },
    { session: 's-done', launch: 'Work--done', pid: '506', repo: 'Acme/App', startedAt: undefined, wait: { relayed_at: '2026-12-02T10:59:30.000Z' } },
    { session: 's-fresh', launch: 'Work--fresh', pid: '510', repo: 'Acme/App', startedAt: NOW - 30_000, wait: { relayed_at: '2026-12-02T10:59:45.000Z' } },
    { session: 's-dated', launch: 'Work--dated', pid: '508', repo: 'Acme/App', startedAt: LONG_AGO, wait: { relayed_at: '2026-12-02T10:59:30.000Z', delivered_head: OTHER } },
  ]
  for (const { session, launch, pid, repo, startedAt, wait } of lacks) {
    deliveredBy(files, session, wait)
    files.set(`${DATA}/prompts/launch-${launch}-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
    const row = `${DATA}/store/sessions/${session}`
    files.set(row, JSON.stringify({ ...JSON.parse(files.get(row)!) as object, repo }))
    files.set(`${SESSIONS}/${pid}.json`, JSON.stringify({ sessionId: session, status: 'idle', statusUpdatedAt: LONG_AGO, cwd: '/w/clone', startedAt }))
  }
  const records = `${HOME}/.claude/pr-records`
  for (const [session, stamp] of [['s-mine', '105900'], ['s-lost', '105901']] as const) {
    files.set(`${records}/acme/app/${HEAD}/review.20261202T${stamp}Z.orchestrator.json`,
      JSON.stringify({ v: 1, repo: 'acme/app', pr: 7, head: HEAD, kind: 'review', result: 'pass', producer: 'orchestrator', detail: '', session, at: '2026-12-02T10:59:00Z' }))
  }
  // The records' directories, which this world's listing leaves out.
  const list = dollar.fs.list
  const dir = (name: string) => [{ name, kind: 'dir' as const, size: 0, isLink: false, mtimeMs: NOW }]
  dollar.fs.list = async (path: string) => (path === records ? dir('acme') : path === `${records}/acme/app` ? dir(HEAD) : list(path))
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual([])
  const kept = (name: string) => logs.find(line => line.includes(`${name} kept open: `))?.split(' kept open: ')[1]
  expect(kept('Work: mine')).toBe(`no review read at ${HEAD} (no repository on its row), no verdict of its own (no relayed turn end)`)
  expect(kept('Agent: lost')).toBe(`no review read at ${HEAD} (no repository on its row), no verdict of its own (1 recorded since it started, none before its relayed turn end)`)
  expect(kept('Work: done')).toBe(`no review read at ${HEAD} (no start time read), no verdict of its own (no start time read)`)
  expect(kept('Work: fresh')).toBe(`no review read at ${HEAD} (2 recorded there, none since it started), no verdict of its own (none recorded in the 1 head(s) written since it started)`)
  expect(kept('Work: dated')).toBe(`no review recorded at ${OTHER} since it started, one recorded there closes it`)
})

// torrent-mate#1025, Review: 1025 m1, 2026-12-02: asked to record its own verdict, it answered in a turn with no status line.
test('a delivered review is closed on its recorded verdict though a later turn ended with no status line, a worker is not', async () => {
  const { dollar, files, closed } = world()
  chainOf(files, 'ttys002', 'ttys006')
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `aaaaaaa`, base main\n')
  files.set(`${DATA}/prompts/launch-Work--mine-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
  // The wait file as that later turn leaves it: its start clears the wait, its end declares none.
  for (const [session, pid] of [['s-mine', '502'], ['s-done', '506']] as const) {
    deliveredBy(files, session, { waiting: null, last_waiting: 'delivered' })
    const row = `${DATA}/store/sessions/${session}`
    files.set(row, JSON.stringify({ ...JSON.parse(files.get(row)!) as object, repo: 'Acme/App' }))
    files.set(`${SESSIONS}/${pid}.json`, JSON.stringify({ sessionId: session, status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone', startedAt: NOW - 120_000 }))
  }
  files.set(`${HOME}/.claude/pr-records/acme/app/${HEAD}/review.20261202T105900Z.orchestrator.json`,
    JSON.stringify({ v: 1, repo: 'acme/app', pr: 7, head: HEAD, kind: 'review', result: 'pass', producer: 'orchestrator', detail: '', session: 's-mine', at: '2026-12-02T10:59:00Z' }))
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
})

// A delivered review, its verdict recorded, whose later turn ends with no status line, as the relay is about to send it:
// its delivery was sent before (relayed_at), so only that turn's own send may close it.
function lateTurn(send: () => Promise<{ isDelivered: boolean }>) {
  const made = world()
  const { dollar, files } = made
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `aaaaaaa`, base main\n')
  files.set(`${DATA}/prompts/launch-Work--mine-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
  deliveredBy(files, 's-mine', { waiting: null, last_waiting: 'delivered', relayed: 'delivery', relayed_at: '2026-12-02T10:58:00.000Z' })
  const row = `${DATA}/store/sessions/s-mine`
  files.set(row, JSON.stringify({ ...JSON.parse(files.get(row)!) as object, repo: 'Acme/App' }))
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', status: 'idle', statusUpdatedAt: LONG_AGO, cwd: '/w/clone', startedAt: LONG_AGO }))
  files.set(`${HOME}/.claude/pr-records/acme/app/${HEAD}/review.20261202T105900Z.orchestrator.json`,
    JSON.stringify({ v: 1, repo: 'acme/app', pr: 7, head: HEAD, kind: 'review', result: 'pass', producer: 'orchestrator', detail: '', session: 's-mine', at: '2026-12-02T10:59:00Z' }))
  const relaying = dollar as unknown as Parameters<typeof relayTurnEnd>[0]
  Object.assign(relaying.session, { id: async () => 's-mine', send, usage: async () => ({ context: null }), list: async () => [], root: async () => '', cwd: async () => '' })
  // The turn end is read by its session, the passes by its orchestrator. `held` is the turn it ended in: a try again
  // made once a later turn started (startTurn) carries the earlier one.
  const turnStart = hooksOn(capture<World>(registerSupervision), 'turn.start')[0]!.handler
  const asSession = () => { dollar.session.id = async () => 's-mine' }
  const startTurn = () => { asSession(); return turnStart(dollar, {}, async () => undefined) }
  const relay = (turn: string, held = { turn: 0 }, answer = 'One more thing the round did not read.') => {
    asSession()
    return relayTurnEnd(relaying, answer, turn, null, 'answer', undefined, held)
  }
  const asOrchestrator = () => { dollar.session.id = async () => 's-me' }
  return { ...made, relay, startTurn, asOrchestrator }
}

test('a delivered review is not closed while its later turn with no status line is being sent, and is at the pass after the send', async () => {
  let reached!: () => void
  let deliver!: () => void
  const sending = new Promise<void>(done => { reached = done })
  const { dollar, closed, relay, asOrchestrator } = lateTurn(async () => {
    reached()
    await new Promise<void>(done => { deliver = done })
    return { isDelivered: true }
  })
  const turn = relay('t-late-sent')
  await sending
  asOrchestrator()
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual([])
  deliver()
  await turn
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
})

test('a delivered review whose later turn with no status line is refused is not closed on its delivery', async () => {
  const { dollar, closed, relay, asOrchestrator } = lateTurn(async () => ({ isDelivered: false }))
  await relay('t-late-refused')
  asOrchestrator()
  await deliveredPass(dollar, NOW)
  expect(closed()).not.toContain('/dev/ttys002')
})

test('a delivered review stays open when an older late turn is sent while a newer one is not, until the newer is', async () => {
  let refused = true
  const { dollar, closed, relay, startTurn, asOrchestrator } = lateTurn(async () => ({ isDelivered: !refused }))
  await startTurn()
  await relay('t-older', { turn: 1 })
  await startTurn()
  await relay('t-newer', { turn: 2 })
  refused = false
  await relay('t-older', { turn: 1 })
  asOrchestrator()
  await deliveredPass(dollar, NOW)
  expect(closed()).not.toContain('/dev/ttys002')
  await relay('t-newer', { turn: 2 })
  asOrchestrator()
  await deliveredPass(dollar, NOW)
  expect(closed()).toContain('/dev/ttys002')
})

test('a delivered review stays open while the stop of a later turn is not sent, and is closed once it is', async () => {
  let refused = true
  const { dollar, closed, relay, asOrchestrator } = lateTurn(async () => ({ isDelivered: !refused }))
  const stop = () => relay('t-stop', { turn: 0 }, 'API Error: 529 overloaded_error')
  await stop()
  asOrchestrator()
  await deliveredPass(dollar, NOW)
  expect(closed()).not.toContain('/dev/ttys002')
  refused = false
  await stop()
  asOrchestrator()
  await deliveredPass(dollar, NOW)
  expect(closed()).toContain('/dev/ttys002')
})

// Review: 866 c, 867 and 867 c, 2026-12-03: each recorded its own verdict and stayed open (no status line, no repository
// on its row, no delivered head, a verdict at a head pushed after its brief).
test('a review session whose own verdict is recorded is closed once a turn after it is sent, with no status line, row repository or delivered head', async () => {
  const { dollar, files, closed } = world()
  chainOf(files, 'ttys002', 'ttys005', 'ttys006', 'ttys008', 'ttys010', 'ttys012')
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `bbbbbbb`, base main\n')
  for (const [session, launch, pid] of [['s-mine', 'Work--mine', '502'], ['s-lost', 'Agent--lost', '505'], ['s-done', 'Work--done', '506'], ['s-fresh', 'Work--fresh', '510'], ['s-dated', 'Work--dated', '508'], ['s-bounded', 'Work--bounded', '512']] as const) {
    files.set(`${DATA}/prompts/launch-${launch}-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
    // s-bounded started after its verdict (10:59): that record is an earlier process's.
    const startedAt = session === 's-bounded' ? NOW - 30_000 : LONG_AGO
    files.set(`${SESSIONS}/${pid}.json`, JSON.stringify({ sessionId: session, status: 'idle', statusUpdatedAt: LONG_AGO, cwd: '/w/clone', startedAt }))
    // A turn's end sent before the verdicts, or after them for s-lost, s-dated and s-bounded.
    const sent = session === 's-mine' || session === 's-done' || session === 's-fresh' ? '58:00' : '59:30'
    files.set(`${DATA}/store/waits/${session}`, JSON.stringify({ name: session, pid, relayed: 'no-status:t0', relayed_at: `2026-12-02T10:${sent}.000Z` }))
  }
  const records = `${HOME}/.claude/pr-records`
  // s-dated's verdict is on another pull request than its brief's.
  for (const [session, stamp, pr] of [['s-mine', '105900', 7], ['s-lost', '105901', 7], ['s-fresh', '105902', 7], ['s-dated', '105903', 8], ['s-bounded', '105904', 7]] as const) {
    files.set(`${records}/acme/app/${HEAD}/review.20261202T${stamp}Z.orchestrator.json`,
      JSON.stringify({ v: 1, repo: 'acme/app', pr, head: HEAD, kind: 'review', result: 'fail', producer: 'orchestrator', detail: '', session, at: '2026-12-02T10:59:00Z' }))
  }
  // The records' directories, which this world's listing leaves out.
  const list = dollar.fs.list
  const dir = (name: string) => [{ name, kind: 'dir' as const, size: 0, isLink: false, mtimeMs: NOW }]
  dollar.fs.list = async (path: string) => (path === records ? dir('acme') : path === `${records}/acme/app` ? dir(HEAD) : list(path))
  // The relay itself, after the verdicts: s-mine's turn with no status line is sent, s-lost's status line is refused.
  // s-done is sent too, with no verdict of its own: another session's stands at its head. s-fresh, its verdict recorded,
  // has sent nothing since.
  const relaying = dollar as unknown as Parameters<typeof relayTurnEnd>[0]
  for (const [session, answer, isDelivered] of [['s-mine', 'The round passes.', true], ['s-lost', 'status: blocked — the gate', false], ['s-done', 'Read.', true]] as const) {
    Object.assign(relaying.session, { id: async () => session, send: async () => ({ isDelivered }), usage: async () => ({ context: null }), list: async () => [], root: async () => '', cwd: async () => '' })
    await relayTurnEnd(relaying, answer, `t-${session}`)
  }
  dollar.session.id = async () => 's-me'
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
  expect(JSON.parse(files.get(MARK)!).head).toBe(HEAD)
})

// Review: contrôle 2104 and geo-git-flow#158 r2, 2026-12-16: closed here on its own verdict, its pin was deleted by the
// close and the orchestrator's next record named a directory that was gone.
test('a review session closed on its own verdict leaves its pin', async () => {
  const { dollar, files, closed, closeEnvs } = world()
  chainOf(files, 'ttys002')
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `aaaaaaa`, base main\n')
  deliveredBy(files, 's-mine', { delivered_head: HEAD, relayed: 'delivery', relayed_at: '2026-12-02T10:59:30.000Z', unanswered: '2026-12-02T10:59:30.000Z' })
  files.set(`${DATA}/prompts/launch-Work--mine-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
  const row = `${DATA}/store/sessions/s-mine`
  files.set(row, JSON.stringify({ ...JSON.parse(files.get(row)!) as object, repo: 'Acme/App' }))
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone', startedAt: NOW - 600_000 }))
  const records = `${HOME}/.claude/pr-records`
  files.set(`${records}/acme/app/${HEAD}/review.20261202T105900Z.orchestrator.json`,
    JSON.stringify({ v: 1, repo: 'acme/app', pr: 7, head: HEAD, kind: 'review', result: 'fail', producer: 'orchestrator', detail: '2 important', session: 's-mine', at: '2026-12-02T10:59:00Z' }))
  const list = dollar.fs.list
  const dir = (name: string) => [{ name, kind: 'dir' as const, size: 0, isLink: false, mtimeMs: NOW }]
  dollar.fs.list = async (path: string) => (path === records ? dir('acme') : path === `${records}/acme/app` ? dir(HEAD) : list(path))
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
  expect(closeEnvs.map(env => env?.['ORCHESTRATOR_LEAVE_PIN'])).toEqual(['1'])
})

// IznoServer, 2026-12-21, five times: review sessions launched with no ORCHESTRATOR_BRIEF, closed on their delivery, read as
// no review's: the close removed the pin the orchestrator's pass then named.
test('a session closed on its delivery with no review brief to read leaves its pin', async () => {
  const { dollar, files, closed, closeEnvs } = world()
  chainOf(files, 'ttys002')
  deliveredBy(files, 's-mine', { delivered_head: HEAD, relayed: 'delivery', relayed_at: '2026-12-02T10:59:30.000Z', unanswered: '2026-12-02T10:59:30.000Z' })
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone', startedAt: NOW - 600_000 }))
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
  expect(closeEnvs.map(env => env?.['ORCHESTRATOR_LEAVE_PIN'])).toEqual(['1'])
})

// Review: 1048 r1 and Review: geo-git-flow#98, 2026-12-04: each delivered findings, no fail was recorded at the head it
// delivered, and it stayed open until its orchestrator closed it by hand or recorded at a later head. Its brief now has it
// record its fail before its report: one turn, the record then the delivery, and no word nor record of its orchestrator.
test('a review session that recorded its own fail before its delivery is closed with no word of its orchestrator, one that recorded none is kept open', async () => {
  const { dollar, files, closed, logs } = world()
  chainOf(files, 'ttys002', 'ttys006')
  files.set('/briefs/review.md', '# app — review: x\nYou are the REVIEW worker for this round.\n4. The delivery: pull request 7 (x), branch `b`, head `aaaaaaa`, base main\n')
  const OTHER = 'c'.repeat(40)
  // Each ended its only turn on done, its delivery sent at 10:59:30; s-done delivered another head, where nothing is recorded.
  for (const [session, launch, pid, head] of [['s-mine', 'Work--mine', '502', HEAD], ['s-done', 'Work--done', '506', OTHER]] as const) {
    deliveredBy(files, session, { delivered_head: head, relayed: 'delivery', relayed_at: '2026-12-02T10:59:30.000Z', unanswered: '2026-12-02T10:59:30.000Z' })
    files.set(`${DATA}/prompts/launch-${launch}-1.sh`, 'export ORCHESTRATOR_BRIEF=/briefs/review.md\n')
    const row = `${DATA}/store/sessions/${session}`
    files.set(row, JSON.stringify({ ...JSON.parse(files.get(row)!) as object, repo: 'Acme/App' }))
    files.set(`${SESSIONS}/${pid}.json`, JSON.stringify({ sessionId: session, status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone', startedAt: NOW - 600_000 }))
  }
  const records = `${HOME}/.claude/pr-records`
  files.set(`${records}/acme/app/${HEAD}/review.20261202T105900Z.orchestrator.json`,
    JSON.stringify({ v: 1, repo: 'acme/app', pr: 7, head: HEAD, kind: 'review', result: 'fail', producer: 'orchestrator', detail: '2 important', session: 's-mine', at: '2026-12-02T10:59:00Z' }))
  // The records' directories, which this world's listing leaves out.
  const list = dollar.fs.list
  const dir = (name: string) => [{ name, kind: 'dir' as const, size: 0, isLink: false, mtimeMs: NOW }]
  dollar.fs.list = async (path: string) => (path === records ? dir('acme') : path === `${records}/acme/app` ? dir(HEAD) : list(path))
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
  expect(JSON.parse(files.get(MARK)!)).toMatchObject({ session: 's-mine', head: HEAD, unanswered: '2026-12-02T10:59:30.000Z' })
  expect(logs.find(line => line.includes('Work: done kept open: '))?.split(' kept open: ')[1]).toBe(`no review recorded at ${OTHER} since it started, one recorded there closes it`)
})

test('a worker, a held successor or a predecessor whose successor confirmed tells and closes nothing', async () => {
  const stands: Record<string, (w: ReturnType<typeof world>) => void> = {
    worker: ({ dollar }) => { dollar.session.id = async () => 's-mine' },
    'held successor': ({ files }) => {
      files.set(`${DATA}/succession/Orch: billing.hold.json`, JSON.stringify({ v: 1, words: 'hold it', at: 'T' }))
      files.set(`${DATA}/succession/Orch: billing.flight.json`, JSON.stringify({ v: 1, name: 'Orch: billing', from: '/dev/ttys099', to: '/dev/ttys001', session: 's-before', fromOwner: 'w0', toOwner: 'w1', fromTab: 'a', toTab: 'b', landed: false }))
    },
    'successor confirmed': ({ files }) => { files.set(`${DATA}/store/successors/s-me`, JSON.stringify({ name: 'Orch: billing', session: 's-next' })) },
  }
  for (const [who, make] of Object.entries(stands)) {
    const made = world()
    made.files.set(HELD, JSON.stringify([LINE]))
    deliveredBy(made.files, 's-mine')
    make(made)
    await deliveredPass(made.dollar, NOW)
    expect([who, made.prompts, made.closed()]).toEqual([who, [], []])
  }
})

test('only a worker\'s delivery report received by its orchestrator is consumed', async () => {
  const { dollar, files } = world()
  timersOf(dollar)
  const receive = hooksOn(capture<World>(registerDelivered), 'session.receive')[0]!.handler
  const report = (name: string) => `[module] ${name} reports its delivery; verify on the artifact`
  const passed = [
    fromPeer('Work: mine', '[module] Work: mine asks\nreply with SendMessage to: Work: mine'),
    fromPeer('Work: mine', 'my own words'),
    fromPeer('Orch: payments', report('Orch: payments')),
    { ...fromPeer('Work: mine', report('Work: mine')), agentId: 'sub' },
    { ...fromPeer('Work: mine', report('Work: mine')), origin: { kind: 'composer' } },
  ]
  for (const e of passed) expect(await receive(dollar, e, async () => 'passed')).toBe('passed')
  dollar.session.id = async () => 's-mine'
  expect(await receive(dollar, fromPeer('Work: theirs', report('Work: theirs')), async () => 'passed')).toBe('passed')
  expect(files.has(HELD)).toBe(false)
})

test('lines left in the store are told by a module reloaded, kept when the prompt is dropped and tried again', async () => {
  const { dollar, files, prompts, dropped } = world()
  const timers = timersOf(dollar)
  const hooks = capture<World>(registerDelivered)
  files.set(HELD, JSON.stringify([LINE]))
  files.set(`${DATA}/store/closed-delivered/s-me`, '{}')
  await hooksOn(hooks, 'session.start')[0]!.handler(dollar, { cwd: '/w' }, async () => undefined)
  // A session resumed is closed no longer.
  expect(files.has(`${DATA}/store/closed-delivered/s-me`)).toBe(false)
  expect(timers).toHaveLength(1)
  dropped.next = true
  await timers.shift()!()
  expect(JSON.parse(files.get(HELD)!)).toEqual([LINE])
  expect(timers).toHaveLength(1)
  dropped.next = false
  await timers.shift()!()
  expect(prompts.at(-1)).toContain(LINE)
  expect(JSON.parse(files.get(HELD)!)).toEqual([])
  expect(timers).toHaveLength(0)
  await hooksOn(hooks, 'turn.complete')[0]!.handler(dollar, {}, async () => undefined)
  expect(timers).toHaveLength(1)
})

test('lines told while the session\'s working directory is removed are taken out of the store, told once', async () => {
  const { dollar, files, prompts } = world()
  // A child started in the session's directory, the host's default, does not start once that directory is removed.
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => {
    if (init?.cwd === undefined) throw new Error('spawn sh ENOENT')
    return run(argv, init)
  }
  files.set(HELD, JSON.stringify([LINE]))
  await deliveredPass(dollar, NOW)
  await deliveredPass(dollar, NOW)
  expect(prompts).toHaveLength(1)
  expect(JSON.parse(files.get(HELD)!)).toEqual([])
})

test('the lines a predecessor left are told by the session that holds the orchestration after it', async () => {
  const { dollar, files, prompts } = world()
  files.set(HELD, JSON.stringify([LINE]))
  files.set(`${DATA}/store/sessions/s-next`, files.get(`${DATA}/store/sessions/s-me`)!)
  dollar.session.id = async () => 's-next'
  await deliveredPass(dollar, NOW)
  expect(prompts.join('\n')).toContain(LINE)
})

test('held lines that cannot be read are never written over: the delivery received reaches the session as it came', async () => {
  const { dollar, files, broken } = world()
  timersOf(dollar)
  files.set(HELD, JSON.stringify([LINE]))
  broken.path = HELD
  const receive = hooksOn(capture<World>(registerDelivered), 'session.receive')[0]!.handler
  await expect(Promise.resolve(receive(dollar, fromPeer('Work: mine', '[module] Work: mine reports its delivery; verify on the artifact'), async () => 'passed'))).rejects.toThrow('EIO')
  expect(JSON.parse(files.get(HELD)!)).toEqual([LINE])
})

test('a store that fails keeps no agent open unsaid: unmarked it stays open for later, closed it is said from memory', async () => {
  const { dollar, files, prompts, closed } = world()
  // This orchestrator is at work: its own rest is not what is read here.
  files.set(`${SESSIONS}/501.json`, JSON.stringify({ sessionId: 's-me', name: 'Orch: billing', status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone' }))
  chainOf(files, 'ttys002', 'ttys006')
  deliveredBy(files, 's-mine')
  deliveredBy(files, 's-done')
  const write = dollar.fs.write
  let failing = 'closed-delivered/s-mine'
  dollar.fs.write = async (path: string, text: string) => { if (path.includes(failing)) throw new Error('ENOSPC'); return write(path, text) }
  await deliveredPass(dollar, NOW)
  // The one not marked stays open, and keeps the other from nothing.
  expect(closed()).toEqual(['/dev/ttys006'])
  failing = 'held-deliveries'
  await deliveredPass(dollar, NOW)
  expect(closed()).toContain('/dev/ttys002')
  expect(prompts.at(-1)).toContain('[module] Work: mine is closed on its delivery; within the hour the launcher\'s `spawn --resume s-mine --dir "/w/clone" --title "Work: mine"` resumes it.')
})

const RECORD = '/briefs/billing/dispatch-record.jsonl'
const ROWS = [
  { id: 647, state: 'open', label: 'a proof owed', agent: 'Work: mine', blocker: 'until 2026-12-09T08:00:00Z' },
  { id: 674, state: 'open', label: 'another', agent: 'Work: mine' },
]

// The worker held by this orchestrator, delivered, with its record of two rows and the machine's file of pull requests.
function delivered(prs: { pr: number; state: string; sha?: string }[], lines: number[] = [], waits: number[] = []) {
  const made = world()
  deliveredBy(made.files, 's-mine')
  // At rest short of the bound a tick closes at: only its pull requests are read here.
  made.files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Work: mine', status: 'shell', statusUpdatedAt: NOW - CLOSE_MS + 60_000, cwd: '/w/clone' }))
  const line = (pr: number) => ({ v: 1, ledger: 'pr', repo: 'acme/app', pr, status: 'working', agent: 'Work: mine', since: '2026-12-02T09:00:00Z', updated: '2026-12-02T09:00:00Z' })
  made.files.set(`${DATA}/records/s-me`, `${RECORD}\n`)
  made.files.set(`${RECORD}.owner`, 'Orch: billing\n')
  // A line gone to a wait keeps the worker among those that worked it.
  const waiting = (pr: number) => ({ ...line(pr), status: 'waiting', agent: undefined, on: 'his word', worked: ['Work: mine'] })
  made.files.set(RECORD, [...ROWS, ...lines.map(line), ...waits.map(waiting)].map(one => JSON.stringify(one)).join('\n') + '\n')
  made.files.set(`${DATA}/prs.json`, JSON.stringify({ v: 1, at: '2026-12-02T10:59:00Z', tried: '2026-12-02T10:59:00Z', viewer: null, repos: ['acme/app'], unread: [], prs: prs.map(one => ({ repo: 'acme/app', sha: 'b'.repeat(40), ...one })) }))
  const released = () => made.runs.filter(argv => argv[2] === 'agent').map(argv => argv.slice(3))
  return { ...made, released }
}

for (const [label, prs, lines] of [
  ['the head it delivered', [{ pr: 17, state: 'MERGED', sha: HEAD }], []],
  ['the line that names it', [{ pr: 17, state: 'MERGED' }], [17]],
] as const) {
  test(`a held worker delivered on a pull request merged, read by ${label}, is closed and its rows released, at a later reading too`, async () => {
    const { dollar, files, prompts, closed, released } = delivered([{ pr: 17, state: 'OPEN', sha: HEAD }], [...lines])
    await restingTick(dollar, NOW)
    expect(closed()).not.toContain('/dev/ttys002')
    expect(prompts).toEqual([])
    files.set(`${DATA}/prs.json`, JSON.stringify({ v: 1, at: '2026-12-02T11:00:00Z', tried: '2026-12-02T11:00:00Z', viewer: null, repos: ['acme/app'], unread: [], prs: prs.map(one => ({ repo: 'acme/app', sha: 'b'.repeat(40), ...one })) }))
    await restingTick(dollar, NOW + 500)
    expect(closed()).toContain('/dev/ttys002')
    expect(released()).toEqual([[RECORD, '647', '', 'Work: mine'], [RECORD, '674', '', 'Work: mine']])
    expect(prompts.at(-1)).toContain('Work: mine (/dev/ttys002')
    expect(prompts.at(-1)).toContain('released row 647 (billing), row 674 (billing): put whoever runs each on it')
  })
}

for (const [label, prs, lines] of [
  ['an open pull request of its own beside the merged one', [{ pr: 17, state: 'MERGED', sha: HEAD }, { pr: 21, state: 'OPEN' }], [21]],
  ['a pull request the file does not hold beside the merged one', [{ pr: 17, state: 'MERGED', sha: HEAD }], [21]],
  ['no merged pull request', [{ pr: 17, state: 'CLOSED', sha: HEAD }], []],
] as const) {
  test(`a held worker delivered with ${label} is not closed on it, its rows kept, and nothing is asked of its orchestrator`, async () => {
    const { dollar, prompts, closed, released } = delivered([...prs], [...lines])
    await restingTick(dollar, NOW)
    expect(closed()).not.toContain('/dev/ttys002')
    expect(released()).toEqual([])
    expect(prompts).toEqual([])
  })
}

test('a held worker whose own open pull request waits on its line is not closed on a merged one', async () => {
  const { dollar, closed, released } = delivered([{ pr: 17, state: 'MERGED', sha: HEAD }, { pr: 21, state: 'OPEN' }], [], [21])
  await restingTick(dollar, NOW)
  expect(closed()).not.toContain('/dev/ttys002')
  expect(released()).toEqual([])
})

test('a held worker whose last turn did not end on done is not closed on a merged pull request', async () => {
  const { dollar, files, closed } = delivered([{ pr: 17, state: 'MERGED' }], [17])
  files.set(`${DATA}/store/waits/s-mine`, JSON.stringify({ name: 's-mine', pid: null, waiting: 'waiting', blocks: 'the merge', delivered_head: HEAD }))
  await restingTick(dollar, NOW)
  expect(closed()).not.toContain('/dev/ttys002')
})

test('the line of a merged close the host dropped is said at the next reading', async () => {
  const { dollar, files, prompts, dropped } = delivered([{ pr: 17, state: 'MERGED' }], [17])
  dropped.next = true
  await expect(restingTick(dollar, NOW)).rejects.toThrow('dropped')
  dropped.next = false
  // The closed session is gone: only the line kept can say it.
  files.delete(`${DATA}/store/sessions/s-mine`)
  await restingTick(dollar, NOW + 500)
  expect(prompts.at(-1)).toContain('was done on a merged pull request and is closed')
})

// The held worker delivered on a merged pull request, which closes it unless a case keeps it.
const onMerged = () => delivered([{ pr: 17, state: 'MERGED', sha: HEAD }], [17])

for (const [label, spoil] of [
  ['whose tree is dirty', (made: ReturnType<typeof onMerged>) => { made.checkout.status = ' M a.ts\n' }],
  ['with unpushed commits', (made: ReturnType<typeof onMerged>) => { made.checkout.ahead = '2\n' }],
  ['whose host turned busy since it was read resting', (made: ReturnType<typeof onMerged>) => {
    const read = made.dollar.fs.read
    let reads = 0
    made.dollar.fs.read = (async (path: string) => {
      const text = String(await read(path))
      return path === `${SESSIONS}/502.json` && ++reads > 1 ? text.replace('"status":"shell"', '"status":"busy"').replace('"status":"idle"', '"status":"busy"') : text
    }) as typeof read
  }],
  ['whose close the launcher refuses', (made: ReturnType<typeof onMerged>) => { made.checkout.closeFails = true }],
  ['whose own open pull request is on a parked line', (made: ReturnType<typeof onMerged>) => {
    made.files.set(RECORD, `${made.files.get(RECORD)}${JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr: 21, status: 'parked', ruling: 'later, 2026-12-02', worked: ['Work: mine'], since: '2026-12-02T09:00:00Z', updated: '2026-12-02T09:00:00Z' })}\n`)
    made.files.set(`${DATA}/prs.json`, made.files.get(`${DATA}/prs.json`)!.replace('"prs":[', '"prs":[{"repo":"acme/app","pr":21,"state":"OPEN","sha":"c"},'))
  }],
  ['that is a review session', (made: ReturnType<typeof onMerged>) => {
    made.files.set(`${DATA}/prompts/launch-Work--mine-1700000000000.sh`, "export ORCHESTRATOR_BRIEF='/briefs/billing/review.md'\n")
    made.files.set('/briefs/billing/review.md', `# app — review: r1\n\nYou are the REVIEW worker for this round.\n\n4. The delivery: pull request 17 (acme), branch \`x\`, head \`${HEAD.slice(0, 7)}\`, base main\n`)
  }],
] as const) {
  test(`a held worker ${label} is not closed on a merged pull request, and no row released`, async () => {
    const made = onMerged()
    spoil(made)
    await restingTick(made.dollar, NOW)
    // The refused close is asked, and releases nothing.
    if (!made.checkout.closeFails) expect(made.closed()).not.toContain('/dev/ttys002')
    expect(made.released()).toEqual([])
    expect(made.prompts.join('\n')).not.toContain('was done on a merged pull request')
  })
}

for (const [label, path] of [
  ['record', RECORD], ['record\'s owner', `${RECORD}.owner`], ['registry', `${DATA}/records/s-me`], ['registries\' directory', `${DATA}/records`], ['launch prompts', `${DATA}/prompts`],
] as const) {
  test(`a held worker is not closed on a merged pull request while the ${label} cannot be read`, async () => {
    const made = delivered([{ pr: 17, state: 'MERGED', sha: HEAD }, { pr: 21, state: 'OPEN' }], [21])
    // Its open pull request is read from the record: merged alone, everything else readable, it would be closed.
    if (path === `${DATA}/prompts`) made.files.set(RECORD, `${ROWS.map(row => JSON.stringify(row)).join('\n')}\n`)
    made.broken.path = path
    await restingTick(made.dollar, NOW)
    expect(made.closed()).not.toContain('/dev/ttys002')
    expect(made.released()).toEqual([])
  })
}

test('arming the reading is logged with its session and the next reading due', async () => {
  const { dollar, logs } = world()
  await hooksOn(capture<World>(registerResting), 'session.start').at(-1)!.handler(dollar, {} as never, (async () => undefined) as never)
  expect(logs.filter(line => line.includes('armed for session s-me, next reading due '))).toHaveLength(1)
})

// Seen 2026-12-03 (row 751): only an orchestrator's own tick asked the reload with no turn after the install, so an idle
// coordinator, auditor or orchestrator with nothing watched ran the old commit. Their five-minute beat asks it.
// Mutation: `await beatReload($)` removed from `arm` in resting.ts: that beat's roles ask nothing.
test('an idle coordinator, auditor and orchestrator with nothing watched ask the reload of a newer installed commit on their beat', async () => {
  const [running, installed] = ['a'.repeat(40), 'b'.repeat(40)]
  const cache = '/cfg/deploys/lounisbou'
  const state = JSON.stringify({
    version: 1, repo: 'owner/name', marketplace: 'lounisbou', skipped: [], pending: false, plugins: {},
    history: [{ commit: installed, at: '2026-01-01T00:00:00Z' }, { commit: running, at: '2026-01-01T00:00:00Z' }],
  })
  // An orchestrator's generation that has lived: 170,000 tokens held.
  const lived = JSON.stringify({ context_tokens: 170000, context_window: 1000000, context_percent: 17, model: 'a-model', updated_at: 't' })
  for (const name of ['Coord: this Mac', 'Audit: billing', 'Orch: billing']) {
    const files = new Map([[`${cache}/installed.json`, state], [`${DATA}/measure/s-me.json`, lived]])
    const beats: Array<() => unknown> = []
    const commands: string[] = []
    const dollar = hostOf({
      plugin: { root: `${cache}/${running}/plugins/orchestrator` },
      env: { get: async (key: string) => ({ HOME, ORCHESTRATOR_HOST_CLI: 'hostcli' } as Record<string, string>)[key] },
      session: { id: async () => 's-me' },
      settings: { read: async () => ({}) },
      command: { run: async ({ command }: { command: string }) => { commands.push(command); return {} } },
      clock: { sleep: async () => undefined, after: (ms: number, beat: () => unknown) => { if (ms === RESTING_TICK_MS) beats.push(beat); return { cancel: () => undefined } } },
      fs: {
        read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
        write: async (p: string, text: string) => { files.set(p, text) },
        list: async () => [],
        exists: async (p: string) => files.has(p),
      },
      process: {
        run: async (argv: readonly string[]) => {
          const ok = (stdout = '', exitCode = 0) => ({ exitCode, stdout, stderr: '' })
          if (argv[0] === 'sh' && String(argv[2]).startsWith('ps ')) return ok('123 ttys001\n')
          if (argv[0] === 'ps' && argv[1] === '-t') return ok(`  501 hostcli --name ${name}\n`)
          if (argv[0] === 'diff') return ok(`Files ${cache}/${running}/plugins/orchestrator/hooks/guards.ts and ${cache}/${installed}/plugins/orchestrator/hooks/guards.ts differ\n`, 1)
          if (argv[0] === 'mv') files.set(argv[3]!, files.get(argv[2]!)!)
          return ok()
        },
      },
    })
    // The whole module mounted, and its session started: a start's other hooks fail on this host, as each may.
    for (const hook of hooksOn(capture<World>(register), 'session.start')) {
      await hook.handler(dollar, { cwd: '/w' } as never, (async () => undefined) as never).catch(() => undefined)
    }
    for (const beat of beats.splice(0)) await beat()
    expect([name, commands]).toEqual([name, ['reload-plugins']])
  }
})

// 2026-12-07: none of the 25 wakes read on a turn with no status line led its orchestrator to anything.
test('a worker whose turn ends with no status line sends nothing; a verdict line is sent at once', async () => {
  const { dollar, files } = world()
  const sent: string[] = []
  const relaying = dollar as unknown as Parameters<typeof relayTurnEnd>[0]
  const send = async ({ text }: { text: string }) => { sent.push(text); return { isDelivered: true as const } }
  Object.assign(relaying.session, { id: async () => 's-mine', send, usage: async () => ({ context: null }), list: async () => [], root: async () => '', cwd: async () => '' })
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Work: mine', status: 'idle', statusUpdatedAt: NOW - REST_MS, cwd: '/w/clone' }))
  await relayTurnEnd(relaying, 'The form is sent, its answer awaited.', 't-quiet')
  expect(sent).toEqual([])
  await relayTurnEnd(relaying, 'acme/app#7 abcdef0 — gate green — blocking: none — report: /r.md', 't-verdict')
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('acme/app#7 abcdef0')
})

test('a status changed with no model call since still reads at rest past the cache', async () => {
  const { dollar, files } = world()
  files.set(`${SESSIONS}/501.json`, JSON.stringify({ sessionId: 's-me', status: 'idle', statusUpdatedAt: NOW }))
  const transcript = `${HOME}/.claude/projects/p/s-me.jsonl`
  const reply = (at: number, model: string) => JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { model } })
  files.set(transcript, [reply(NOW - 2 * 3600_000, 'm'), reply(NOW, '<synthetic>'), JSON.stringify({ type: 'mode' })].join('\n'))
  const { list } = dollar.fs
  dollar.fs.list = async (dir: string) => dir === `${HOME}/.claude/projects` ? [{ name: 'p', kind: 'dir' as never, size: 1, isLink: false, mtimeMs: NOW }] : list(dir)
  const { run } = dollar.process
  dollar.process.run = async (argv: readonly string[]) => argv[0] === 'tail' ? { exitCode: 0, stdout: files.get(argv[3]!)!, stderr: '' } : run(argv)
  expect(await atRestPastCache(dollar, 's-me', NOW)).toBe(2 * 3600_000)
})

test('close lines alone wake no orchestrator at rest past its cache: they are kept for its next prompt', async () => {
  const { dollar, files, prompts, closed } = world()
  deliveredBy(files, 's-mine')
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
  expect(prompts).toEqual([])
  expect([...files].find(([path]) => path.endsWith('/store/news/sessions/s-me'))?.[1]).toContain('[module] Work: mine is closed on its delivery; within the hour the launcher\'s `spawn --resume s-mine --dir "/w/clone" --title "Work: mine"` resumes it.')
  expect(JSON.parse(files.get(HELD)!)).toEqual([])
})

// A session of no role (s-me) that launched one of no role (s-mine, window @2); s-lost, of no role too, sits on a tty
// its chain still names for a window long gone.
function launchedWorld() {
  const made = world()
  const { files } = made
  const row = (id: string, pid: string, tty: string, name: string, pane: number) => files.set(`${DATA}/store/sessions/${id}`, JSON.stringify({
    role: null, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString(),
    pid, tty: `/dev/${tty}`, tmux: `home:@${pane}.%${pane}`, chain_owner: `tmux:/s:%${pane}`,
  }))
  row('s-me', '501', 'ttys001', 'Fable: plugins', 1)
  row('s-mine', '502', 'ttys002', 'Fix: mine', 2)
  row('s-lost', '505', 'ttys005', 'Notes', 5)
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Fix: mine', status: 'idle', statusUpdatedAt: LONG_AGO, cwd: '/w/clone' }))
  files.delete(`${DATA}/store/waits/s-mine`)
  const entry = (window: number, tty: string) => JSON.stringify({ tab_id: `tmux:/s:@${window}`, tty: `/dev/${tty}`, owner: 'tmux:/s:%1' })
  files.set(`${DATA}/chains/ttys001.jsonl`, `${entry(2, 'ttys002')}\n${entry(9, 'ttys005')}\n`)
  return made
}

// The holder's reading is the net under a session's own rest: a module still loaded from before, an exit the host kept.
test('a session of no role closes the session it launched that is still at rest past the bound, and nothing else of the machine', async () => {
  const { dollar, prompts, closes, checkout, logs, news } = launchedWorld()
  // A tree that holds work keeps it open, logged once a rest; nothing is asked of anybody.
  checkout.status = ' M a.ts\n'
  await restingTick(dollar, NOW)
  await restingTick(dollar, NOW + 500)
  expect(closes).toEqual([])
  expect(logs.filter(line => line.includes('Fix: mine') && line.includes('at rest past the bound not closed: tree not clean'))).toHaveLength(1)
  // Clean, it is closed by the launcher's close: its own alone, no orphan, nothing of the operator's own session on a recycled tty.
  checkout.status = ''
  await restingTick(dollar, NOW + 1500)
  expect(closes.map(argv => argv.slice(3))).toEqual([['--tty', '/dev/ttys002', '--expect-title', 'Fix: mine']])
  // It has no row: no cost is looked for, and the log says none is missing. Seen 2026-12-24, at each of two such closes.
  expect(logs.filter(line => line.includes('the cost of'))).toEqual([])
  // Said with its next prompt, with how its session is taken back: no prompt of the module's wakes it.
  expect(prompts).toEqual([])
  for (const part of ['Fix: mine (session s-mine) rested 720 min and is closed', `until ${new Date(LONG_AGO + 3600_000).toISOString()} the launcher's \`spawn --resume s-mine --dir "/w/clone" --title "Fix: mine"\``]) expect(news('s-me')).toContain(part)
})

/*
 * Seen 2026-12-24: « Fable: onglet Réponses », launched by a session of no role, was still open 31 min into its rest. Its
 * holder's turns ran one into the next on the messages queued for it: its host record read `busy` for an hour, and a
 * reading by a holder in a turn read nothing. Mutation: `if (me?.pid && await hostBusy($, me.pid)) return RESTING_RETRY_MS`
 * put back at the head of restingTick: nothing is closed.
 */
test('a holder in a turn still closes the session it launched that is at rest past the bound, its line left for its next prompt', async () => {
  const { dollar, files, prompts, closes, news } = launchedWorld()
  files.set(`${SESSIONS}/501.json`, JSON.stringify({ sessionId: 's-me', name: 'Fable: plugins', status: 'busy', statusUpdatedAt: NOW - 3600_000, cwd: '/w' }))
  expect(await restingTick(dollar, NOW)).toBe(RESTING_TICK_MS)
  expect(closes.map(argv => argv.slice(3))).toEqual([['--tty', '/dev/ttys002', '--expect-title', 'Fix: mine']])
  expect(prompts).toEqual([])
  expect(news('s-me')).toContain('Fix: mine (session s-mine) rested 720 min and is closed')
})

// The line of a merged close is a prompt of the module's: a holder in a turn takes none, so it is kept and said once it rests.
test('the line of a merged close made while its orchestrator is in a turn is kept, and said at the first reading that finds it at rest', async () => {
  const { dollar, files, prompts, closed } = delivered([{ pr: 17, state: 'MERGED', sha: HEAD }], [17])
  const mine = (status: string) => files.set(`${SESSIONS}/501.json`, JSON.stringify({ sessionId: 's-me', name: 'Orch: billing', status, statusUpdatedAt: NOW, cwd: '/w/clone' }))
  mine('busy')
  expect(await restingTick(dollar, NOW)).toBe(RESTING_RETRY_MS)
  expect(closed()).toContain('/dev/ttys002')
  expect(prompts).toEqual([])
  mine('idle')
  files.delete(`${DATA}/store/sessions/s-mine`)
  expect(await restingTick(dollar, NOW + 60_000)).toBe(RESTING_TICK_MS)
  expect(prompts.at(-1)).toContain('was done on a merged pull request and is closed')
})

test('a session at rest short of the close bound is not closed by the one that holds it, nor one that waits on something', async () => {
  const { dollar, files, prompts, closes } = launchedWorld()
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Fix: mine', status: 'idle', statusUpdatedAt: NOW - CLOSE_MS + 60_000, cwd: '/w/clone' }))
  await restingTick(dollar, NOW)
  expect(closes).toEqual([])
  // Past the bound a minute later, but waiting on work of its own: kept.
  files.set(`${DATA}/store/waits/s-mine`, JSON.stringify({ name: 'Fix: mine', pid: '502', waiting: 'waiting', blocks: 'the merge' }))
  await restingTick(dollar, NOW + 120_000)
  expect(closes).toEqual([])
  expect(prompts).toEqual([])
})

test('an orchestrator\'s worker still at rest past the bound is closed too', async () => {
  const { dollar, files, prompts, closed, news } = world()
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Work: mine', status: 'idle', statusUpdatedAt: LONG_AGO, cwd: '/w/clone' }))
  files.delete(`${DATA}/store/waits/s-mine`)
  await restingTick(dollar, NOW)
  expect(closed()).toContain('/dev/ttys002')
  expect(prompts).toEqual([])
  expect(news('s-me')).toContain('Work: mine (session s-mine) rested 720 min and is closed')
})

test('a session of no role arms its reading once it launched a session that lives, and no longer once none does', async () => {
  const { dollar, files } = launchedWorld()
  const timers: (() => Promise<void>)[] = []
  dollar.clock.after = (_ms: number, run: () => Promise<void>) => { timers.push(run); return { cancel: () => undefined } }
  const turnEnd = () => hooksOn(capture<World>(registerResting), 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  // One that launched nothing arms nothing.
  const chain = files.get(`${DATA}/chains/ttys001.jsonl`)!
  files.delete(`${DATA}/chains/ttys001.jsonl`)
  await turnEnd()
  expect(timers).toHaveLength(0)
  files.set(`${DATA}/chains/ttys001.jsonl`, chain)
  await turnEnd()
  expect(timers).toHaveLength(1)
  // The session it launched is gone: the reading runs once more and arms nothing after it.
  files.delete(`${DATA}/store/sessions/s-mine`)
  await timers[0]!()
  expect(timers).toHaveLength(1)
})

test('a rest is dated from the end of the session\'s last turn when the host dates its idle state later with no turn run', async () => {
  const hostSince = NOW - 5 * 60_000
  const ended = NOW - 80 * 60_000
  expect(restSince({ busy: false, updated_at: new Date(ended).toISOString() }, hostSince)).toBe(ended)
  // A turn under way, a row with no instant, a row written after the host's instant: the host's stands.
  expect(restSince({ busy: true, updated_at: new Date(ended).toISOString() }, hostSince)).toBe(hostSince)
  expect(restSince({ busy: false, updated_at: '' }, hostSince)).toBe(hostSince)
  expect(restSince({ busy: false, updated_at: new Date(NOW).toISOString() }, hostSince)).toBe(hostSince)
  // The host dated s-fresh idle less than REST_MS ago (it compacted the idle session); its row says its turn ended long before.
  const { dollar, files } = world()
  const resting = async () => (await restingSessions(dollar, NOW)).map(one => [one.session, one.since])
  expect((await resting()).map(([session]) => session)).not.toContain('s-fresh')
  const path = `${DATA}/store/sessions/s-fresh`
  files.set(path, JSON.stringify({ ...JSON.parse(files.get(path)!), updated_at: new Date(ended).toISOString() }))
  expect(await resting()).toContainEqual(['s-fresh', ended])
})


// ---- a launched session's own rest ----

// The session `id` reads its own rest: launched by the launcher, its host idle since `since`, with what its wait file says.
function resting(made: ReturnType<typeof world>, id: string, pid: string, name: string, since: number = NOW - REST_MS, wait?: object) {
  made.env['ORCHESTRATOR_SPAWNED'] = '1'
  made.dollar.session.id = async () => id
  made.files.set(`${SESSIONS}/${pid}.json`, JSON.stringify({ sessionId: id, name, status: 'idle', statusUpdatedAt: since, cwd: '/w/clone' }))
  if (wait === undefined) made.files.delete(`${DATA}/store/waits/${id}`)
  else made.files.set(`${DATA}/store/waits/${id}`, JSON.stringify({ name, pid, ...wait }))
  return made
}

const RESUME = `until ${new Date(NOW - REST_MS + 3600_000).toISOString()} the launcher's \`spawn --resume s-mine --dir "/w/clone" --title "Work: mine"\` takes it back, past that a fresh agent.`

/*
 * Seen 2026-12-24 on IznoServer: five workers of one orchestrator rested from 00:06-00:46 Z to 08:10 Z, 39 h between them,
 * behind an orchestrator that waited on the operator; the reading told it of each two to four times and closed none of
 * the five. At 13:50 Z nine more were idle behind its permission dialog. Mutation: `await armLaunched($, own)` removed from
 * the turn's end in resting.ts: no exit is run.
 */
test('a worker at rest behind an orchestrator that waits on the operator ends itself, a line left for that orchestrator\'s next prompt', async () => {
  const made = resting(world(), 's-mine', '502', 'Work: mine')
  const { dollar, files, commands, prompts, closes, news, logs } = made
  files.set(`${SESSIONS}/501.json`, JSON.stringify({ sessionId: 's-me', name: 'Orch: billing', status: 'waiting', waitingFor: 'permission prompt', statusUpdatedAt: NOW - 20 * 60_000 }))
  const due = await ownRest(dollar, [], NOW)
  expect(due.kind).toBe('ends')
  if (due.kind !== 'ends') return
  await endOwn(dollar, due.one, NOW)
  expect(commands).toEqual(['exit'])
  // The act is its own: no launcher's close, no prompt to anybody, and what its orchestrator needs is data it reads later.
  expect(closes).toEqual([])
  expect(prompts).toEqual([])
  expect(news('s-me')).toBe(`[module] Work: mine (session s-mine) rested 10 min with nothing of its own running (no status line) and ended itself, its tree clean and pushed; ${RESUME}`)
  expect(logs.at(-1)).toContain('Work: mine on /dev/ttys002 (session s-mine) ends itself after 10 min at rest, said to Orch: billing')
  // The module's own wiring: the stop lists nothing running, the turn's end arms the reading, the reading runs the exit.
  commands.length = 0
  const timers = timersOf(dollar)
  const hooks = capture<World>(registerResting)
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [], session_crons: [] }, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  expect(timers).toHaveLength(1)
  await timers[0]!()
  expect(commands).toEqual(['exit'])
  expect(timers).toHaveLength(1)
})

test('a launched session with a command, a subagent or a wake-up of its own still running is kept, and read again', async () => {
  const { dollar, commands } = resting(world(), 's-mine', '502', 'Work: mine')
  const timers = timersOf(dollar)
  const hooks = capture<World>(registerResting)
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [{ command: 'gh pr checks 7 --watch', status: 'running' }], session_crons: [] }, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  await timers[0]!()
  expect(commands).toEqual([])
  expect(timers).toHaveLength(2)
  // A later turn that leaves nothing running: the next reading ends it.
  await hooksOn(hooks, 'turn.start').at(-1)!.handler(dollar, {}, async () => undefined)
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [{ command: 'gh pr checks 7 --watch', status: 'completed' }] }, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual(['exit'])
})

/*
 * A session no stop of which was kept (one started under a module that kept none, then reloaded) has nothing known of
 * what it left running (a scheduled wake-up, a subagent), and so does a turn the operator interrupted, which ends with no
 * stop. Mutation: `inFlight === null ||` removed from ownRest: the exit is run.
 */
test('a session whose last stop is not known stays open until a turn\'s end says what it left running', async () => {
  const { dollar, commands } = resting(world(), 's-mine', '502', 'Work: mine')
  const timers = timersOf(dollar)
  const hooks = capture<World>(registerResting)
  // The reload: the start arms the reading, no stop was kept.
  await hooksOn(hooks, 'session.start').at(-1)!.handler(dollar, { cwd: '/w/clone' }, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual([])
  // The interrupted turn: what the turn before listed is forgotten.
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [], session_crons: [] }, async () => undefined)
  await hooksOn(hooks, 'turn.start').at(-1)!.handler(dollar, {}, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual([])
  // Its next turn's end says nothing runs: it ends.
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [], session_crons: [] }, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual(['exit'])
})

/*
 * Seen 2026-12-24: « Fable: onglet Réponses », resumed, ended its turn at 16:41:24 with nothing of its own running and was
 * reloaded right after (an install's pass); the reloaded module read its last stop as not known and kept it open, with
 * no line, until its holder's net at thirty minutes. What the stop listed is the session's, in its state: a module
 * registered anew reads it. Mutation: the stop kept in a variable of `register`: no exit is run.
 */
test('a session reloaded after a turn\'s end that left nothing running still ends itself at its ten minutes', async () => {
  const { dollar, commands, logs } = resting(world(), 's-mine', '502', 'Work: mine')
  const timers = timersOf(dollar)
  const before = capture<World>(registerResting)
  await hooksOn(before, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [], session_crons: [] }, async () => undefined)
  await hooksOn(before, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  // The reload: the module registers again, its variables started over, and the start arms the reading.
  const reloaded = capture<World>(registerResting)
  await hooksOn(reloaded, 'session.start').at(-1)!.handler(dollar, { cwd: '/w/clone' }, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual(['exit'])
  expect(logs.at(-1)).toContain('Work: mine on /dev/ttys002 (session s-mine) ends itself after ')
})

// What the stop listed still running holds across the reload as well: the reloaded module ends nothing over it.
test('a session reloaded after a turn\'s end that left a command running stays open', async () => {
  const { dollar, commands } = resting(world(), 's-mine', '502', 'Work: mine')
  const timers = timersOf(dollar)
  await hooksOn(capture<World>(registerResting), 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [{ command: 'gh pr checks 12 --watch', status: 'running' }], session_crons: [] }, async () => undefined)
  await hooksOn(capture<World>(registerResting), 'session.start').at(-1)!.handler(dollar, { cwd: '/w/clone' }, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual([])
})

/*
 * The operator, 2026-12-24: « une session recharge à sa fin de tour dès qu'une installation change le code qu'elle exécute ».
 * A reload at the end of the turn a session rests from must not hold it open: a launched session of no role ends a turn
 * under a newer install with the whole module mounted, which asks the reload; the resting hooks then register anew, as the
 * installed module's do, and it still ends itself at its ten minutes.
 */
test('a launched session reloaded at its turn\'s end for a newer install still ends itself at its ten minutes', async () => {
  const [running, installed] = ['a'.repeat(40), 'b'.repeat(40)]
  const cache = '/cfg/deploys/lounisbou'
  const { dollar, files, commands } = resting(launchedWorld(), 's-mine', '502', 'Fix: mine')
  files.set(`${cache}/installed.json`, JSON.stringify({
    version: 1, repo: 'owner/name', marketplace: 'lounisbou', skipped: [], pending: false, plugins: {},
    history: [{ commit: installed, at: '2026-01-01T00:00:00Z' }, { commit: running, at: '2026-01-01T00:00:00Z' }],
  }))
  const run = dollar.process.run
  Object.assign(dollar, {
    plugin: { root: `${cache}/${running}/plugins/orchestrator` },
    process: { run: async (argv: readonly string[], opts?: never) => (argv[0] === 'diff'
      ? { exitCode: 1, stdout: `Files ${cache}/${running}/plugins/orchestrator/hooks/guards.ts and ${cache}/${installed}/plugins/orchestrator/hooks/guards.ts differ\n`, stderr: '' }
      : run(argv, opts)) },
  })
  // Its turn, under the whole module: a hook this host cannot serve fails alone, as each may.
  const before = capture<World>(register)
  const pass = async (event: Parameters<typeof hooksOn>[1], input: object) => {
    for (const hook of hooksOn(before, event)) await hook.handler(dollar, input as never, (async () => undefined) as never).catch(() => undefined)
  }
  await pass('prompt.submit', { text: 'go' })
  await pass('classic.Stop', { background_tasks: [], session_crons: [] })
  await pass('turn.complete', {})
  expect(commands).toEqual(['reload-plugins'])
  // The reload: the installed module's resting hooks register, their variables started over, and their start arms the reading.
  Object.assign(dollar, { plugin: { root: `${cache}/${installed}/plugins/orchestrator` } })
  const timers = timersOf(dollar)
  await hooksOn(capture<World>(registerResting), 'session.start').at(-1)!.handler(dollar, { cwd: '/w/clone' }, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual(['reload-plugins', 'exit'])
})

/*
 * The line is all its holder will know of it. Mutation: `return false` removed from the catch of endOwn: the exit is run with
 * no line left.
 */
test('a session whose line cannot be left for its holder does not end itself, and is read again', async () => {
  const { dollar, commands, logs, news } = resting(world(), 's-mine', '502', 'Work: mine')
  const write = dollar.fs.write
  const failing = { on: true }
  dollar.fs.write = async (path: string, text: string) => { if (failing.on && path.includes('/store/news/')) throw new Error('ENOSPC'); return write(path, text) }
  const timers = timersOf(dollar)
  const hooks = capture<World>(registerResting)
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [], session_crons: [] }, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  await timers.at(-1)!()
  expect(commands).toEqual([])
  expect(logs.at(-1)).toContain('Work: mine on /dev/ttys002 (session s-mine) at rest does not end itself, its line not left: ')
  expect(timers).toHaveLength(2)
  failing.on = false
  await timers.at(-1)!()
  expect(commands).toEqual(['exit'])
  expect(news('s-me')).toContain('Work: mine (session s-mine) rested ')
})

// A message that came in while its cost and its checkout were read opened a turn: that turn's end reads the rest anew.
test('a session a turn started in while it was ending writes no line and runs no exit', async () => {
  const made = resting(world(), 's-mine', '502', 'Work: mine')
  const due = await ownRest(made.dollar, [], NOW)
  if (due.kind !== 'ends') throw new Error(`kept: ${due.kind}`)
  made.files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Work: mine', status: 'busy', statusUpdatedAt: NOW, cwd: '/w/clone' }))
  expect(await endOwn(made.dollar, due.one, NOW)).toBe(false)
  expect([made.commands, made.news('s-me')]).toEqual([[], ''])
})

// Seen 2026-12-24: « Review: pti-default-alert-policie » and « Review: awaiting-communication-st » (geonative-api), launched
// by a session of no role, their verdict recorded, 48 and 21 min at rest with no live orchestrator holding them.
test('a review session no live session holds ends itself on its own reading, with nobody to tell', async () => {
  const made = world()
  const row = `${DATA}/store/sessions/s-done`
  made.files.set(row, JSON.stringify({ ...JSON.parse(made.files.get(row)!) as object, name: 'Review: pti-default-alert-policie' }))
  const { dollar, files, commands, prompts, closes, logs } = resting(made, 's-done', '506', 'Review: pti-default-alert-policie', NOW - REST_MS, { waiting: 'delivered', blocks: 'delivered' })
  const due = await ownRest(dollar, [], NOW)
  expect(due.kind).toBe('ends')
  if (due.kind !== 'ends') return
  await endOwn(dollar, due.one, NOW)
  expect(commands).toEqual(['exit'])
  expect([closes, prompts]).toEqual([[], []])
  expect([...files.keys()].filter(path => path.includes('/store/news/'))).toEqual([])
  expect(logs.at(-1)).toContain('Review: pti-default-alert-policie on /dev/ttys006 (session s-done) ends itself after 10 min at rest, no live session holds it')
})

/*
 * Seen 2026-12-24 on IznoServer: « Work: source refused 2 » and « Work: off service state 2 », launched by « Audit:
 * TorrentMate », ended themselves after 50 and 20 min with nothing of their own running. An auditor holds nothing, so
 * nobody held them, and each launch of the auditor wrote its chain anew less than five minutes before one of their
 * readings: seven readings out of seven. A chain just written holds a session for a successor that has no row yet, and
 * the auditor's row is there. Mutation: `tty => !sat.has(tty)` removed from restingSessions: the first is kept.
 */
test('a session launched by an auditor ends itself at its ten minutes though the auditor\'s chain was just written, one handed to a successor with no row yet is still kept', async () => {
  const made = world()
  const row = `${DATA}/store/sessions/s-other`
  made.files.set(row, JSON.stringify({ ...JSON.parse(made.files.get(row)!) as object, role: 'auditor', name: 'Audit: payments' }))
  made.written.set(`${DATA}/chains/ttys003.jsonl`, NOW)
  const { dollar, commands, logs } = resting(made, 's-theirs', '504', 'Work: theirs')
  const due = await ownRest(dollar, [], NOW)
  expect(due.kind).toBe('ends')
  if (due.kind !== 'ends') return
  await endOwn(dollar, due.one, NOW)
  expect(commands).toEqual(['exit'])
  expect(logs.at(-1)).toContain('Work: theirs on /dev/ttys004 (session s-theirs) ends itself after 10 min at rest, no live session holds it')
  // The succession: the chain that names it moved under a tty no row sits on yet.
  const handed = resting(world(), 's-mine', '502', 'Work: mine')
  handed.written.set(`${DATA}/chains/ttys050.jsonl`, NOW)
  handed.files.set(`${DATA}/chains/ttys050.jsonl`, handed.files.get(`${DATA}/chains/ttys001.jsonl`)!)
  handed.files.delete(`${DATA}/chains/ttys001.jsonl`)
  expect((await ownRest(handed.dollar, [], NOW)).kind).toBe('kept')
  expect((await ownRest(handed.dollar, [], NOW + HANDED_MS)).kind).toBe('ends')
})

/*
 * The review of that change, 2026-12-25: « a session sits on the tty » was read from the rows kept, and a listing that
 * failed keeps every row with a pid, the dead ones too, while a row with no pid is kept an hour on its age alone. A dead
 * row left on the tty the successor was just given let the guard go, towards the close. Mutation: `alive !== null` or
 * `row.pid &&` removed from liveRows: the session ends itself, or is closed.
 */
test('a session whose chain was just handed over is held though a row not proved live is left on the successor\'s tty', async () => {
  // The succession under way, and a row left on the tty its chain moved under.
  const handedWith = (left: object, since: number = NOW - REST_MS) => {
    const made = resting(world(), 's-mine', '502', 'Work: mine', since)
    made.written.set(`${DATA}/chains/ttys050.jsonl`, NOW)
    made.files.set(`${DATA}/chains/ttys050.jsonl`, made.files.get(`${DATA}/chains/ttys001.jsonl`)!)
    made.files.delete(`${DATA}/chains/ttys001.jsonl`)
    made.files.set(`${DATA}/store/sessions/s-gone`, JSON.stringify({ role: 'worker', name: 'Work: gone', repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString(), tty: '/dev/ttys050', ...left }))
    return made
  }
  // The listing that fails: every row is kept, none is proved.
  const unlisted = (made: ReturnType<typeof world>) => {
    const run = made.dollar.process.run
    made.dollar.process.run = async (argv: readonly string[], opts?: never) => (argv[0] === 'ps' && argv[1] === '-A' ? { exitCode: 1, stdout: '', stderr: 'denied' } : run(argv, opts))
    return made
  }
  // A dead row with its pid, the listing failed; a row with no pid, written less than an hour ago. The log says which.
  const unproved = { kind: 'kept', why: 'a chain just written names it, and the session on /dev/ttys050 is not proved running (the process listing failed, or its row holds no pid)' }
  expect(await ownRest(unlisted(handedWith({ pid: '999' })).dollar, [], NOW)).toEqual(unproved)
  expect(await ownRest(handedWith({}).dollar, [], NOW)).toEqual(unproved)
  // The reading of a supervising session, past the close bound, the listing failed.
  const net = unlisted(handedWith({ pid: '999' }, NOW - CLOSE_MS))
  net.dollar.session.id = async () => 's-me'
  await restingTick(net.dollar, NOW)
  expect(net.closed()).not.toContain('/dev/ttys002')
  // A session proved there, whatever its role, is no successor still to come: nobody holds the worker.
  const sat = handedWith({ pid: '999', role: 'auditor', name: 'Audit: billing' })
  const run = sat.dollar.process.run
  sat.dollar.process.run = async (argv: readonly string[], opts?: never) => {
    const out = await run(argv, opts)
    return argv[0] === 'ps' && argv[1] === '-A' ? { ...out, stdout: `${String(out.stdout)}\n999 S+ ttys050` } : out
  }
  expect((await ownRest(sat.dollar, [], NOW)).kind).toBe('ends')
})

/*
 * The same rests, read: a row written when its session's walk did not finish holds the pid of the host's record and no
 * tty, and the process listing the reading has just made names the tty of that pid. Mutation: `ttyListed` taken out of
 * liveRows: the session is not listed, ends nothing and is closed by nobody.
 */
test('a session whose row holds its pid and no tty is read on the tty the process listing names: it ends itself, and the one that holds it closes it past the bound', async () => {
  const untied = (made: ReturnType<typeof world>) => {
    const row = `${DATA}/store/sessions/s-mine`
    const { tty: _tty, ...rest } = JSON.parse(made.files.get(row)!) as { tty: string }
    made.files.set(row, JSON.stringify(rest))
    return made
  }
  const { dollar, commands, logs } = untied(resting(world(), 's-mine', '502', 'Work: mine'))
  const due = await ownRest(dollar, [], NOW)
  expect(due.kind).toBe('ends')
  if (due.kind !== 'ends') return
  await endOwn(dollar, due.one, NOW)
  expect(commands).toEqual(['exit'])
  expect(logs.at(-1)).toContain('Work: mine on /dev/ttys002 (session s-mine) ends itself after 10 min at rest, said to Orch: billing')
  // Its orchestrator's own reading, past the close bound.
  const held = untied(resting(world(), 's-mine', '502', 'Work: mine', NOW - CLOSE_MS))
  held.dollar.session.id = async () => 's-me'
  await restingTick(held.dollar, NOW)
  expect(held.closed()).toContain('/dev/ttys002')
  // A pid the listing gives no terminal is on none: nothing is read of it.
  const off = untied(resting(world(), 's-mine', '502', 'Work: mine'))
  const run = off.dollar.process.run
  off.dollar.process.run = async (argv: readonly string[], opts?: never) => {
    const out = await run(argv, opts)
    return argv[0] === 'ps' && argv[1] === '-A' ? { ...out, stdout: String(out.stdout).replace('502 S+ ttys002', '502 S ??') } : out
  }
  expect((await ownRest(off.dollar, [], NOW)).kind).toBe('kept')
})

/*
 * Seen 2026-12-24 and 25 on three machines: sessions kept open past their ten minutes, 20 min to 22 h, and the log held
 * no line of any; which line of the reading had kept each took five read-only scripts and two rounds on each machine.
 * Mutation: the `logLine` of armOwn's kept reading removed: the log says nothing.
 */
test('a session its own reading keeps open says why in the log, once a reason', async () => {
  const { dollar, files, commands, logs } = resting(world(), 's-mine', '502', 'Work: mine')
  const timers = timersOf(dollar)
  const hooks = capture<World>(registerResting)
  const kept = () => logs.filter(line => line.includes('at rest is kept open'))
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [{ command: 'gh pr checks 7 --watch', status: 'running' }], session_crons: [] }, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  await timers.at(-1)!()
  expect(kept()).toHaveLength(1)
  expect(kept()[0]).toContain('session s-mine at rest is kept open, read again every 10 min: still running at its last stop: gh pr checks 7 --watch')
  // The same reason at the next reading is not said again.
  await timers.at(-1)!()
  expect(kept()).toHaveLength(1)
  // Another reason is: its command ended, and a question it asked the operator is open.
  const asked = { v: 2, id: 'Q1', sender: { session: 's-mine', name: 'Work: mine', role: 'none', machine: 'mac' }, subject: 's', context: 'c', ask: 'which one?', choices: [], recommended: null, why: null, blocks: 'the merge', at: '2026-12-02T10:40:00.000Z', answer: null, seq: 1 }
  files.set(`${DATA}/round/q1.json`, JSON.stringify({ ...asked, status: 'open' }))
  await dollar.state.set({ plugin: 'orchestrator', key: 'restInFlight' }, [])
  await timers.at(-1)!()
  expect(kept()).toHaveLength(2)
  expect(kept()[1]).toContain('session s-mine at rest is kept open, read again every 10 min: a question is open between it and the operator')
  files.set(`${DATA}/round/q1.json`, JSON.stringify({ ...asked, status: 'answered', answer: { text: 'A', at: '2026-12-02T10:45:00.000Z' } }))
  await timers.at(-1)!()
  expect([commands, kept().length]).toEqual([['exit'], 2])
  // A turn's end starts another rest: a reason said in the one before is said in this one.
  await hooksOn(hooks, 'classic.Stop').at(-1)!.handler(dollar, { background_tasks: [{ command: 'gh pr checks 7 --watch', status: 'running' }], session_crons: [] }, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  await timers.at(-1)!()
  expect(kept()).toHaveLength(3)
  expect(kept()[2]).toContain('session s-mine at rest is kept open, read again every 10 min: still running at its last stop: gh pr checks 7 --watch')
  // What the reading says of the rests seen: a stop not known, a row no walk gave a pid or a tty, a chain handed over.
  expect(await ownRest(resting(world(), 's-mine', '502', 'Work: mine').dollar, null, NOW)).toEqual({ kind: 'kept', why: 'what its last stop left running is not known' })
  const bare = resting(world(), 's-mine', '502', 'Work: mine')
  const { pid: _pid, tty: _tty, ...rest } = JSON.parse(bare.files.get(`${DATA}/store/sessions/s-mine`)!) as { pid: string; tty: string }
  bare.files.set(`${DATA}/store/sessions/s-mine`, JSON.stringify(rest))
  expect(await ownRest(bare.dollar, [], NOW)).toEqual({ kind: 'kept', why: 'its row holds no tty' })
  const handed = resting(world(), 's-mine', '502', 'Work: mine')
  handed.written.set(`${DATA}/chains/ttys050.jsonl`, NOW)
  handed.files.set(`${DATA}/chains/ttys050.jsonl`, handed.files.get(`${DATA}/chains/ttys001.jsonl`)!)
  handed.files.delete(`${DATA}/chains/ttys001.jsonl`)
  expect(await ownRest(handed.dollar, [], NOW)).toEqual({ kind: 'kept', why: 'a chain just written names it, for a successor whose row is not written yet' })
  handed.files.delete(`${DATA}/store/sessions/s-mine`)
  expect(await ownRest(handed.dollar, [], NOW)).toEqual({ kind: 'kept', why: 'no live row of its session' })
})

test('what keeps a launched session open: a turn, a rest short of the bound, the operator\'s answer, a resident\'s place, a role that waits', async () => {
  const kind = async (id: string, pid: string, name: string, change: (made: ReturnType<typeof world>) => void = () => undefined, inFlight: readonly string[] | null = []) => {
    const made = world()
    const status = JSON.parse(made.files.get(`${SESSIONS}/${pid}.json`)!) as { status: string; statusUpdatedAt: number }
    const wait = made.files.get(`${DATA}/store/waits/${id}`)
    resting(made, id, pid, name, status.statusUpdatedAt, wait === undefined ? undefined : JSON.parse(wait) as object)
    made.files.set(`${SESSIONS}/${pid}.json`, JSON.stringify({ sessionId: id, name, status: status.status, statusUpdatedAt: status.statusUpdatedAt, cwd: '/w/clone' }))
    change(made)
    return (await ownRest(made.dollar, inFlight, NOW)).kind
  }
  expect(await kind('s-busy', '509', 'Work: busy')).toBe('busy')
  expect(await kind('s-fresh', '510', 'Work: fresh')).toBe('kept')
  expect(await kind('s-asked', '507', 'Work: asked')).toBe('kept')
  expect(await kind('s-kept', '511', 'Work: resident')).toBe('kept')
  expect(await kind('s-other', '503', 'Orch: payments', made => made.files.set(`${SESSIONS}/503.json`, JSON.stringify({ sessionId: 's-other', status: 'idle', statusUpdatedAt: LONG_AGO })))).toBe('kept')
  /*
   * A question between it and the operator, whatever its wait file says: a session of no role has no tool to declare a wait.
   * One it asked him with `ask`, still open, and one he typed in its tab that its turn left unanswered. Mutation: `asking.has`
   * removed from restingSessions: both end.
   */
  const asked = { v: 2, id: 'Q1', sender: { session: 's-mine', name: 'Fix: mine', role: 'none', machine: 'mac' }, subject: 's', context: 'c', ask: 'which one?', choices: [], recommended: null, why: null, blocks: 'the merge', at: '2026-12-02T10:40:00.000Z', answer: null, seq: 1 }
  expect(await kind('s-mine', '502', 'Work: mine', made => made.files.set(`${DATA}/round/q1.json`, JSON.stringify({ ...asked, status: 'open' })))).toBe('kept')
  expect(await kind('s-mine', '502', 'Work: mine', made => made.files.set(`${DATA}/round/q1.json`, JSON.stringify({ ...asked, status: 'answered', answer: { text: 'A', at: '2026-12-02T10:45:00.000Z' } })))).toBe('ends')
  const typed = { v: 1, id: 'oq-1', at: '2026-12-02T10:40:00.000Z', words: 'where does the count come from?', excerpt: null, session: 's-mine', name: 'Work: mine', role: null, orchestration: null, machine: 'mac', opened_at: '2026-12-02T10:40:00.000Z', answer: null, withdrawn: null }
  expect(await kind('s-mine', '502', 'Work: mine', made => made.files.set(`${DATA}/op-questions/2026-12.jsonl`, `${JSON.stringify({ ...typed, status: 'open' })}\n`))).toBe('kept')
  expect(await kind('s-mine', '502', 'Work: mine', made => made.files.set(`${DATA}/op-questions/2026-11.jsonl`, `${JSON.stringify({ ...typed, status: 'open' })}\n`))).toBe('kept')
  expect(await kind('s-mine', '502', 'Work: mine', made => made.files.set(`${DATA}/op-questions/2026-12.jsonl`, `${JSON.stringify({ ...typed, status: 'withdrawn', withdrawn: { reason: 'r', at: '2026-12-02T10:45:00.000Z' } })}\n`))).toBe('ends')
  // A wait's date holds nothing by itself: nothing of its own runs, so what it waits for is another session's to bring.
  expect(await kind('s-dated', '508', 'Work: dated')).toBe('ends')
  expect(await kind('s-bounded', '512', 'Work: bounded')).toBe('ends')
  // Something of its own runs, as its last stop listed it; a stop not known says nothing, and keeps it.
  expect(await kind('s-mine', '502', 'Work: mine', undefined, ['npm test'])).toBe('kept')
  expect(await kind('s-lost', '505', 'Agent: lost', undefined, null)).toBe('kept')
  expect(await kind('s-lost', '505', 'Agent: lost')).toBe('ends')
})

test('no reading of its own rest is armed in a session the launcher did not spawn, nor in an orchestrator\'s', async () => {
  for (const [id, spawned, armed] of [['s-mine', '', 0], ['s-me', '1', 0], ['s-mine', '1', 1]] as const) {
    const { dollar, env } = world()
    if (spawned !== '') env['ORCHESTRATOR_SPAWNED'] = spawned
    dollar.session.id = async () => id
    const delays: number[] = []
    dollar.clock.after = (ms: number) => { delays.push(ms); return { cancel: () => undefined } }
    await hooksOn(capture<World>(registerResting), 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
    expect([id, spawned, delays.filter(ms => ms === REST_MS).length]).toEqual([id, spawned, armed])
  }
})

test('a session that ends itself leaves its work in its checkout, said in its line with its last status, and its cost on its row', async () => {
  const made = resting(world(), 's-mine', '502', 'Work: mine', NOW - REST_MS, { waiting: 'question', blocks: 'which of the two migrations runs first?' })
  const { dollar, files, commands, news, runs, checkout } = made
  files.set(`${DATA}/prompts/launch-Work--mine-1700000000000.sh`, "export ORCHESTRATOR_BRIEF='/briefs/billing/brief-mine.md'\n")
  files.set('/briefs/billing/brief-mine.md', '# billing\nRow: 647\n')
  files.set(`${DATA}/records/s-me`, `${RECORD}\n`)
  files.set(`${RECORD}.owner`, 'Orch: billing\n')
  files.set(RECORD, `${ROWS.map(row => JSON.stringify(row)).join('\n')}\n`)
  checkout.status = ' M a.ts\n'
  checkout.ahead = '2\n'
  const due = await ownRest(dollar, [], NOW)
  if (due.kind !== 'ends') throw new Error(`kept: ${due.kind}`)
  await endOwn(dollar, due.one, NOW)
  // Nothing refuses it: the checkout stays, and the sweep deletes none that holds work.
  expect(commands).toEqual(['exit'])
  expect(news('s-me')).toBe(`[module] Work: mine (session s-mine) rested 10 min with nothing of its own running (question: which of the two migrations runs first?) and ended itself, its checkout holds 1 paths changed, 2 commits unpushed; ${RESUME}`)
  expect(runs.filter(argv => argv[2] === 'cost').map(argv => argv.slice(3))).toEqual([[RECORD, '647', '--session', 's-mine']])
  // A cost that cannot be read keeps neither the line nor the exit.
  const again = resting(world(), 's-mine', '502', 'Work: mine')
  again.broken.path = `${DATA}/records`
  const next = await ownRest(again.dollar, [], NOW)
  if (next.kind !== 'ends') throw new Error(`kept: ${next.kind}`)
  again.broken.path = `${DATA}/records`
  await endOwn(again.dollar, next.one, NOW)
  expect(again.commands).toEqual(['exit'])
  expect(again.news('s-me')).toContain('its cost not recorded: ')
})

// Mutation: the `keepClosed` of endOwn removed: no mark, and the pull request it delivered reads unattended at once.
test('a session that ends itself on a recorded delivery is kept as one closed on it', async () => {
  const made = resting(world(), 's-mine', '502', 'Work: mine', NOW - REST_MS, { waiting: 'delivered', blocks: 'delivered', delivered_head: HEAD, relayed_at: '2026-12-02T10:50:00.000Z', unanswered: '2026-12-02T10:50:00.000Z' })
  const due = await ownRest(made.dollar, [], NOW)
  if (due.kind !== 'ends') throw new Error(`kept: ${due.kind}`)
  await endOwn(made.dollar, due.one, NOW)
  expect(JSON.parse(made.files.get(MARK)!)).toEqual({ session: 's-mine', agent: 'Work: mine', orchestration: 'Orch: billing', head: HEAD, unanswered: '2026-12-02T10:50:00.000Z', at: new Date(NOW).toISOString() })
  expect(made.commands).toEqual(['exit'])
})

test('a session of no role launched by one of no role ends itself too, the operator\'s own never', async () => {
  const made = launchedWorld()
  const { dollar, commands, news, runs } = resting(made, 's-mine', '502', 'Fix: mine')
  const due = await ownRest(dollar, [], NOW)
  if (due.kind !== 'ends') throw new Error(`kept: ${due.kind}`)
  await endOwn(dollar, due.one, NOW)
  expect(commands).toEqual(['exit'])
  expect(news('s-me')).toContain('[module] Fix: mine (session s-mine) rested 10 min with nothing of its own running (no status line) and ended itself')
  expect(runs.filter(argv => argv[2] === 'cost')).toEqual([])
  // « Notes », on a tty a chain still names for a window long gone, was launched by nobody.
  const own = resting(launchedWorld(), 's-lost', '505', 'Notes', LONG_AGO)
  expect((await ownRest(own.dollar, [], NOW)).kind).toBe('kept')
})

// ---- a message sent to a session that ended at rest ----

// What the host answers a send to a name nobody carries, as read 2026-12-24 by sending one to a closed review session.
const NOBODY = { result: { success: false, message: "No agent named 'Work: mine' is reachable.\nUse ListAgents to see everyone you can message." }, text: 'No agent named…', ref: 7 }
const ENDED = `${DATA}/store/ended-rest/s-mine`

// The worker ends itself at NOW, held by « Orch: billing » (s-me); the world that is left is its holder's.
async function endedWorld(change: (made: ReturnType<typeof world>) => void = () => undefined) {
  const made = resting(world(), 's-mine', '502', 'Work: mine')
  change(made)
  const due = await ownRest(made.dollar, [], NOW)
  if (due.kind !== 'ends') throw new Error(`kept: ${due.kind}`)
  await endOwn(made.dollar, due.one, NOW)
  made.dollar.session.id = async () => 's-me'
  return made
}

/*
 * The line left for a holder is read once; what it writes to the session later is answered by the host « No agent named …
 * is reachable », which says nothing of what happened. Mutation: the `tool.call` hook of SendMessage removed from register:
 * the answer comes back as the host gave it.
 */
test('a message its holder sends to a session that ended at rest is answered with what happened and how it is taken back', async () => {
  const { dollar, files, logs } = await endedWorld(made => { made.checkout.status = ' M a.ts\n' })
  expect(JSON.parse(files.get(ENDED)!)).toEqual({ session: 's-mine', name: 'Work: mine', how: 'ended itself', cwd: '/w/clone', holds: 'its checkout holds 1 paths changed, 0 commits unpushed', since: NOW - REST_MS, at: new Date(NOW).toISOString(), holder: { session: 's-me', name: 'Orch: billing' } })
  const send = hooksOn(capture<World>(on => registerResting(on, () => NOW + 60_000)), 'tool.call').at(-1)!.handler
  const out = await send(dollar, { tool: 'SendMessage', to: 'Work: mine', message: 'the review asks for one change' }, async () => NOBODY) as typeof NOBODY & { context: string[] }
  // The host's answer is kept as it came, and one line is added for the model.
  expect({ result: out.result, text: out.text, ref: out.ref }).toEqual(NOBODY)
  const HEAD_LINE = `[module] Work: mine (session s-mine) ended itself at rest at ${new Date(NOW).toISOString()}, its checkout holds 1 paths changed, 0 commits unpushed`
  expect(out.context).toEqual([`${HEAD_LINE}; the launcher's \`spawn --resume s-mine --dir "/w/clone" --title "Work: mine" --prompt "<this message>"\` takes it back.`])
  // Past the hour its last turn ended at, the launcher refuses the resume: no command it would refuse is given.
  // Mutation: the `now > one.since + RESUMABLE_MS` line removed from endedAnswer: the command is given all day.
  const hour = NOW - REST_MS + 3600_000
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, hour)).toContain('spawn --resume s-mine')
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, hour + 1)).toBe(`${HEAD_LINE}; past the hour its conversation is resumed in: a fresh agent, in its checkout /w/clone, with this message in its brief.`)
  expect(logs.at(-1)).toContain(' | resting | a message sent to Work: mine (session s-mine), which ended itself at rest: its sender is told how it is taken back')
  // Spelled with its reference, the same; a context the answer already carried is kept ahead.
  const again = await send(dollar, { tool: 'SendMessage', to: 'Work: mine [a1b2c3]' }, async () => ({ ...NOBODY, context: ['kept'] })) as { context: string[] }
  expect(again.context).toHaveLength(2)
  expect(again.context[0]).toBe('kept')
})

test('a send that was delivered, one to another name, one refused by a guard and a subagent\'s are left as they came', async () => {
  const { dollar } = await endedWorld()
  const send = hooksOn(capture<World>(on => registerResting(on, () => NOW + 60_000)), 'tool.call').at(-1)!.handler
  const delivered = { result: { success: true, message: 'delivered' } }
  expect(await send(dollar, { tool: 'SendMessage', to: 'Work: mine' }, async () => delivered)).toBe(delivered)
  expect(await send(dollar, { tool: 'SendMessage', to: 'Work: theirs' }, async () => NOBODY)).toBe(NOBODY)
  const denied = { deny: 'held' }
  expect(await send(dollar, { tool: 'SendMessage', to: 'Work: mine' }, async () => denied)).toBe(denied)
  expect(await send(dollar, { tool: 'SendMessage', to: 'Work: mine', agentId: 'a1' }, async () => NOBODY)).toBe(NOBODY)
  // An answer that is an error is completed too.
  const failed = await send(dollar, { tool: 'SendMessage', to: 'Work: mine' }, async () => ({ result: 'no such agent', isError: true })) as { context: string[] }
  expect(failed.context).toHaveLength(1)
})

/*
 * Seen 2026-12-24: two repositories each had a reviewer named « Review: legacy-geosecure-migratio ». A name is one
 * repository's: its sender is answered about the session it held, whichever ended last. Mutation: `own.length > 0 ? own :
 * named` turned into `named` in endedNamed: the holder of the first is answered about the other's.
 */
test('of two sessions of one name ended at rest, a sender is answered about the one it held', async () => {
  const { dollar, files } = await endedWorld()
  files.set(`${DATA}/store/ended-rest/s-twin`, `${JSON.stringify({
    session: 's-twin', name: 'Work: mine', how: 'ended itself', cwd: '/w/other', holds: 'its tree clean and pushed', since: NOW, at: new Date(NOW + 30_000).toISOString(),
    holder: { session: 's-other', name: 'Orch: payments' },
  })}\n`)
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, NOW + 60_000)).toContain('spawn --resume s-mine --dir "/w/clone"')
  dollar.session.id = async () => 's-other'
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, NOW + 60_000)).toContain('spawn --resume s-twin --dir "/w/other"')
  // One that held neither is answered about the last that ended.
  dollar.session.id = async () => 's-third'
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, NOW + 60_000)).toContain('Work: mine (session s-twin)')
})

// It would be resumed under the sender, in the sender's chain, and no longer under the session that holds its work.
test('a sender that did not hold the session is told who did, and no command', async () => {
  const made = await endedWorld()
  const { dollar } = made
  dollar.session.id = async () => 's-other'
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, NOW + 60_000)).toBe(`[module] Work: mine (session s-mine) ended itself at rest at ${new Date(NOW).toISOString()}, its tree clean and pushed; Orch: billing holds it and takes it back.`)
  // Rows that cannot be read leave it its holder's.
  const { broken, files } = made
  broken.path = `${DATA}/store/sessions`
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, NOW + 60_000)).toContain('Orch: billing holds it')
  broken.path = ''
  // Its holder gone (the operator closed it), whoever writes to it takes it back. Mutation: `held` always true for another sender.
  files.delete(`${DATA}/store/sessions/s-me`)
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, NOW + 60_000)).toContain('spawn --resume s-mine --dir "/w/clone" --title "Work: mine" --prompt "<this message>"')
})

test('a session nobody held, and one a supervising session closed at rest, are kept the same', async () => {
  const made = world()
  const row = `${DATA}/store/sessions/s-done`
  made.files.set(row, JSON.stringify({ ...JSON.parse(made.files.get(row)!) as object, name: 'Review: late' }))
  resting(made, 's-done', '506', 'Review: late', NOW - REST_MS, { waiting: 'delivered', blocks: 'delivered' })
  const due = await ownRest(made.dollar, [], NOW)
  if (due.kind !== 'ends') throw new Error(`kept: ${due.kind}`)
  await endOwn(made.dollar, due.one, NOW)
  made.dollar.session.id = async () => 's-other'
  expect(await sentToEnded(made.dollar, 'Review: late', NOBODY, NOW)).toContain('spawn --resume s-done --dir "/w/clone" --title "Review: late"')
  // The close of the supervising sessions, past the bound.
  const { dollar, files } = world()
  await restingTick(dollar, NOW)
  expect(JSON.parse(files.get(`${DATA}/store/ended-rest/s-lost`)!)).toEqual({ session: 's-lost', name: 'Agent: lost', how: 'was closed', cwd: '/w/clone', holds: 'its tree clean and pushed', since: LONG_AGO, at: new Date(NOW).toISOString(), holder: null })
  expect(await sentToEnded(dollar, 'Agent: lost', NOBODY, NOW)).toContain('Agent: lost (session s-lost) was closed at rest at ')
})

// Mutation: the `.catch` of `keepEnded` removed from endOwn: the session stays open on a record it never depended on.
test('a record that cannot be kept is logged, and the session still ends itself', async () => {
  const made = resting(world(), 's-mine', '502', 'Work: mine')
  const write = made.dollar.fs.write
  made.dollar.fs.write = async (path: string, text: string) => { if (path.includes('/store/ended-rest/')) throw new Error('ENOSPC'); return write(path, text) }
  const due = await ownRest(made.dollar, [], NOW)
  if (due.kind !== 'ends') throw new Error(`kept: ${due.kind}`)
  expect(await endOwn(made.dollar, due.one, NOW)).toBe(true)
  expect(made.commands).toEqual(['exit'])
  expect(made.logs.some(line => line.includes('Work: mine ends itself at rest, its record not kept: '))).toBe(true)
  expect(made.news('s-me')).toContain('Work: mine (session s-mine) rested 10 min')
})

// Mutation: `forgetEnded` removed from the start of the session: a later agent of the same name is said ended at rest.
test('a session taken back removes its record at its start, and a record a day old is another agent\'s', async () => {
  const { dollar, files, logs } = await endedWorld()
  const hooks = capture<World>(registerResting)
  dollar.session.id = async () => 's-mine'
  await hooksOn(hooks, 'session.start').at(-1)!.handler(dollar, { cwd: '/w/clone' }, async () => undefined)
  expect(files.has(ENDED)).toBe(false)
  expect(logs.at(-1)).toContain(' | resting | session s-mine ended at rest is taken back')
  dollar.session.id = async () => 's-me'
  expect(await sentToEnded(dollar, 'Work: mine', NOBODY, NOW)).toBe(null)
  // Not taken back: read for a day, then no more, and dropped by the next session that ends.
  const later = await endedWorld()
  expect(await sentToEnded(later.dollar, 'Work: mine', NOBODY, NOW + ENDED_KEPT_MS)).not.toBe(null)
  expect(await sentToEnded(later.dollar, 'Work: mine', NOBODY, NOW + ENDED_KEPT_MS + 1)).toBe(null)
  await keepEnded(later.dollar, { session: 's-new', name: 'Work: new', how: 'ended itself', cwd: null, holds: 'its checkout unread', since: NOW, at: new Date(NOW + ENDED_KEPT_MS + 1).toISOString(), holder: null })
  expect([...later.files.keys()].filter(path => path.includes('/store/ended-rest/'))).toEqual([`${DATA}/store/ended-rest/s-new`])
})
