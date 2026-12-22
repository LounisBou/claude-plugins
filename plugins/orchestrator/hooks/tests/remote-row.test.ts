// hooks/tests/remote-row.test.ts
// An orchestrator's row carried to a coordinator on another machine (remote-row.ts, wired
// in supervision.ts): left under its data root for the pull at each turn's end, sent to nobody,
// none left when the coordinator runs on this machine; read by the pull — a malformed or
// oversized one refused — kept under the store's lock, and drawn in the pane, stale rows
// dropped, a live local row beating a remote one.
import { expect, test } from 'claude-code/testing'
import { DECLARATIONS } from '../wait.ts'
import {
  ROW_MARKER, ROW_REFRESH_MS, ROW_TEXT_CAP, REMOTE_STALE_AFTER_MS, PRS_CAP, parseRemoteRow, rowText, deliveryOf, remoteRowOf, withRemote,
  prsInFlight, workersOf, parseLeftWorkers, leftWorkersText, withRemoteWorkers, replicaDrawn, type RemoteWorker, type RemoteRow,
} from '../remote-row.ts'
import { paneRows, leaveOwnRow, keepRemoteRow, readRemoteRows, type SessionRow } from '../supervision.ts'
import { register } from '../register.ts'
import { fingerprint } from '../relay.ts'
import { logLineOf, lockRun, ownerRun, prQueryRun } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import { fieldsOf, type Events, type Host, type Noun, type SessionSendResult } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/h'
const STORE = `${HOME}/.claude/claude-orchestrator/store`
const ROW = `${STORE}/sessions/s-one`
const WAIT = `${STORE}/waits/s-one`
// Where the row is left for the pull of the coordinator's machine (remote-pull.ts).
const LEFT = `${HOME}/.claude/claude-orchestrator/left-rows/Orch__belt.json`
const LEARNT = `${STORE}/coordinator-learnt`
const RECORD = `${HOME}/.claude/claude-orchestrator/coordinator.json`
const COORD_FROM = 'bridge:session_01AbCdEf'

function storeRow(over: Partial<SessionRow> = {}): string {
  return JSON.stringify({
    role: 'orchestrator', name: 'Orch: belt', pid: '501', repo: 'acme/app', tty: '/dev/ttys3',
    context_percent: 21, context_tokens: 210000, window: 1000000, model: 'a-model', busy: false,
    updated_at: new Date().toISOString(), ...over,
  }) + '\n'
}

const RECORD_PATH = '/briefs/belt/dispatch-record.jsonl'

// `record`: the orchestration's dispatch record, registered by the session s-one, with a line saying the operator's merge is awaited
// on acme/app#8, which the forge (`forge`) lists Ready.
function fake(over: { learnt?: boolean; local?: boolean; refuseAddress?: boolean; record?: boolean; ps?: string | 'fails'; tmux?: string } = {}) {
  const files = new Map<string, string>()
  const sent: { to: unknown; text: string }[] = []
  const logged: string[] = []
  const mtimes = new Map<string, number>()
  const later: { ms: number; fn: () => unknown }[] = []
  files.set(ROW, storeRow())
  if (over.learnt !== false) files.set(LEARNT, JSON.stringify({ name: 'Coord: ops', from: COORD_FROM, at: 'T' }) + '\n')
  if (over.local) files.set(RECORD, JSON.stringify({ name: 'Coord: here', tty: '/dev/ttys9' }))
  if (over.record) {
    files.set(`${HOME}/.claude/claude-orchestrator/records/s-one`, `${RECORD_PATH}\n`)
    files.set(`${RECORD_PATH}.owner`, 'Orch: belt\n')
    files.set(RECORD_PATH, JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr: 8, status: 'waiting', on: 'le merge de l\'opérateur', since: '2026-11-14T09:00:00Z', updated: '2026-11-14T09:30:00Z' }) + '\n')
  }
  const dollar = hostOf({
    session: {
      id: async () => 's-one',
      send: async (args: { to: unknown; text: string }): Promise<SessionSendResult> => {
        if (over.refuseAddress && args.to === COORD_FROM) return { isDelivered: false, reason: 'gone' }
        sent.push(args)
        return { isDelivered: true }
      },
    },
    env: { get: async (name: string) => ({ HOME, ...(over.tmux ? { TMUX: over.tmux } : {}) } as Record<string, string>)[name] },
    plugin: { root: '/plugins/orch-root' },
    clock: { after: (ms: number, fn: () => unknown) => { later.push({ ms, fn }); return { cancel: () => undefined } } },
    fs: {
      read: async (p: string) => {
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return text
      },
      write: async (p: string, text: string) => { files.set(p, text) },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => {
        const names = [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        if (names.length === 0) throw new Error(`ENOENT: ${dir}`)
        return names.map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 0, mtimeMs: mtimes.get(p) ?? 0, isLink: false }))
      },
      stat: async (p: string) => { throw new Error(`ENOENT: ${p}`) },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const locked = lockRun(argv, files) ?? ownerRun(argv, files)
        if (locked) return locked
        const line = logLineOf(argv)
        if (line !== null) logged.push(line)
        if (argv[0] === 'hostname') return { exitCode: 0, stdout: 'bench-mac.local\n', stderr: '' }
        const asked = prQueryRun(argv, repo => (repo === 'acme/app' ? JSON.stringify([{ number: 8, createdAt: '2026-11-14T08:00:00Z', labels: [{ name: 'Ready' }] }]) : null))
        if (asked !== null) return asked
        const [verb, , from = '', to = ''] = argv
        if (verb === 'mv' && files.has(from)) {
          files.set(to, files.get(from)!)
          files.delete(from)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'rm') {
          for (const p of argv.slice(2)) files.delete(p)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'ps' && argv[1] === '-A' && over.ps !== undefined) return over.ps === 'fails' ? { exitCode: 1, stdout: '', stderr: 'no' } : { exitCode: 0, stdout: over.ps, stderr: '' }
        if (argv[0] === 'ps') return { exitCode: 0, stdout: '1\n501\n', stderr: '' }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
    },
    ui: {
      resolve: () => ({
        Box: (props: Readonly<Record<string, unknown>>) => ({ box: props }),
        Text: (props: Readonly<Record<string, unknown>>) => props['children'],
        Button: (props: Readonly<Record<string, unknown>>) => props['label'],
        Link: (props: Readonly<Record<string, unknown>>) => props['children'],
      }),
    },
  })
  return { dollar, files, sent, logged, mtimes, later }
}

// The row left for the pull, as its reader reads it.
function leftText(fx: { files: Map<string, string> }): string {
  return ROW_MARKER + (fx.files.get(LEFT) ?? '').trim()
}

function mounted() {
  return capture<World>(register)
}


const envelope = (body: string, name = 'Orch: belt', from = 'bridge:session_02Xy') =>
  `<cross-session-message from="${from}" from-name="${name}" from-mode="prompting">\n${body}\n</cross-session-message>`

function remote(over: Partial<RemoteRow> = {}): RemoteRow {
  return {
    name: 'Orch: far', role: 'orchestrator', context_tokens: 120000, context_percent: 12, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: new Date().toISOString(), machine: 'bench-mac',
    repo: null, prs: [], held: null, account: null, agents: null, ...over,
  }
}

// The row as 0.58 and 0.59 sent it: the ten fields, no repository and no pull request.
function oldRowText(row: RemoteRow): string {
  const { repo: _repo, prs: _prs, held: _held, account: _account, agents: _agents, ...ten } = row
  return ROW_MARKER + JSON.stringify(ten)
}

// The row as 0.60 sent it: the twelve fields, no word on the questions held.
function twelveRowText(row: RemoteRow): string {
  const { held: _held, account: _account, agents: _agents, ...twelve } = row
  return ROW_MARKER + JSON.stringify(twelve)
}

// The thirteen fields of the release in service: the questions held, no account and no agent count.
function thirteenRowText(row: RemoteRow): string {
  const { account: _account, agents: _agents, ...thirteen } = row
  return ROW_MARKER + JSON.stringify(thirteen)
}

// --- the row left for the pull ---------------------------------------------------------

test('the row is left for the pull with the pane\'s fields alone, and sent to nobody', async () => {
  const fx = fake()
  await leaveOwnRow(fx.dollar, 's-one')
  expect(fx.sent).toEqual([])
  expect(leftText(fx).startsWith(ROW_MARKER)).toBe(true)
  const row = parseRemoteRow(leftText(fx))!
  expect(row.name).toBe('Orch: belt')
  expect(row.machine).toBe('bench-mac')
  // Only the pane's fields, the repository and its pull requests travel: no path, no tty, no pid, no model.
  expect(row.repo).toBe('acme/app')
  expect(leftText(fx)).not.toContain('ttys3')
  expect(leftText(fx)).not.toContain('a-model')
  expect([...fx.files.keys()].some(p => p.includes('.tmp-'))).toBe(false)
})

test('an orchestrator in a home server leaves its home with its row', async () => {
  const fx = fake({ tmux: '/private/tmp/tmux-501/orch-cdc52505,123,0' })
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))!.home).toBe('orch-cdc52505')
})

test('the row left follows the wait and the fill at each leave', async () => {
  const fx = fake()
  await leaveOwnRow(fx.dollar, 's-one')
  fx.files.set(ROW, storeRow({ context_percent: 27, context_tokens: 270000 }))
  fx.files.set(WAIT, JSON.stringify({ waiting: 'operator', blocks: 'phase 3', waiting_since: new Date().toISOString(), relayed: null, name: 'Orch: belt', pid: '501' }) + '\n')
  await leaveOwnRow(fx.dollar, 's-one')
  const row = parseRemoteRow(leftText(fx))!
  expect([row.waiting, row.blocks, row.context_percent]).toEqual(['operator', 'phase 3', 27])
  expect(fx.sent).toEqual([])
})

test('a coordinator on this machine reads the store itself: no row is left', async () => {
  const fx = fake({ local: true })
  await leaveOwnRow(fx.dollar, 's-one')
  expect([fx.files.has(LEFT), fx.sent]).toEqual([false, []])
})

test('a coordinator record whose process ended is no coordinator here: the row is left for the pull', async () => {
  const fx = fake({ ps: '  501 S+ ttys002\n' })
  fx.files.set(RECORD, JSON.stringify({ name: 'Coord: gone', tty: '/dev/ttys7', pid: 7002 }))
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))!.name).toBe('Orch: belt')
})

test('no coordinator known here: the row is left all the same, for a coordinator elsewhere whose pull reads this machine', async () => {
  const fx = fake({ learnt: false })
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))!.name).toBe('Orch: belt')
  expect(fx.sent).toEqual([])
})

test('a turn end with no coordinator here leaves its closing proposal and its row for the pull, and sends nothing', async () => {
  const chains = mounted()
  const fx = fake()
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare({ kind: 'done', blocks: '' })
  for (const hook of hooksOn(chains, 'turn.complete')) {
    await hook.handler(fx.dollar, { answer: 'Everything merged.', reason: 'answer', isAborted: false, turnId: 't' }, async e => e)
  }
  expect(fx.sent).toEqual([])
  const left = [...fx.files.entries()].filter(([p]) => p.startsWith(`${HOME}/.claude/claude-orchestrator/left-entries/`)).map(([, text]) => JSON.parse(text))
  expect(left.map(entry => [entry.kind, entry.blocks])).toEqual([['done', null]])
  expect(parseRemoteRow(leftText(fx))!.waiting).toBe('done')
})

test('the row a turn end leaves carries the pull requests of the record that turn end reads, with no earlier turn to have published them', async () => {
  const chains = mounted()
  const fx = fake({ record: true })
  DECLARATIONS.turnStarted()
  for (const hook of hooksOn(chains, 'turn.complete')) {
    await hook.handler(fx.dollar, { answer: 'Waiting.', reason: 'answer', isAborted: false, turnId: 't' }, async e => e)
  }
  expect(parseRemoteRow(leftText(fx))?.prs).toEqual(['acme/app#8'])
})

test('leaveOwnRow lists the record\'s open pull requests its row published, beside those its watches cover', async () => {
  const fx = fake()
  fx.files.set(ROW, storeRow({ unattended: { at: 'T', line: null, prs: [], unread: [], open: ['acme/web#2', 'acme/app#8'] } }))
  fx.files.set(`${HOME}/.claude/claude-orchestrator/ci-watch/acme_app-pr3.log`, '')
  fx.files.set(`${HOME}/.claude/claude-orchestrator/ci-watch/acme_app-pr3.log.session`, 's-one\n')
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))?.prs).toEqual(['acme/app#3', 'acme/app#8', 'acme/web#2'])
})

test('the fill a row is left with is the host\'s own, not the store row\'s one turn old', async () => {
  const fx = fake()
  fx.dollar.session.usage = async () => ({ context: { tokens: 400000, window: 1000000, percent: 40 } })
  await leaveOwnRow(fx.dollar, 's-one')
  const row = parseRemoteRow(leftText(fx))!
  expect([row.context_percent, row.context_tokens]).toEqual([40, 400000])
})

// --- the receive -----------------------------------------------------------------------

for (const [label, body] of [
  ['not JSON', `${ROW_MARKER}{oops`],
  ['an extra field', `${ROW_MARKER}${JSON.stringify({ ...remote(), path: '/srv/x' })}`],
  ['no orchestrator prefix', rowText(remote({ name: 'Coord: ops' }))],
  ['a machine with a slash', rowText(remote({ machine: 'a/b' }))],
  ['a percent past 100', rowText(remote({ context_percent: 101 }))],
  // Valid JSON, valid fields: only the size cap refuses it.
  ['oversized', rowText(remote()).replace('{', `{${' '.repeat(ROW_TEXT_CAP)}`)],
] as const) {
  test(`a row that is malformed (${label}) is refused by its reader`, () => {
    expect(parseRemoteRow(body)).toBeNull()
  })
}

test('the envelope is read for its sender, and a text without one is its own body', () => {
  expect(deliveryOf(envelope('hi', 'Coord: ops', COORD_FROM))).toEqual({ from: COORD_FROM, fromName: 'Coord: ops', body: 'hi' })
  expect(deliveryOf('hi')).toEqual({ from: null, fromName: null, body: 'hi' })
})

// --- the pane --------------------------------------------------------------------------

test('the pane shows a remote row with its machine and drops a stale one', () => {
  const now = Date.now()
  const old = remote({ name: 'Orch: old', updated_at: new Date(now - REMOTE_STALE_AFTER_MS - 60000).toISOString() })
  const rows = paneRows(withRemote({}, [remote(), old], now, REMOTE_STALE_AFTER_MS))
  expect(rows.length).toBe(1)
  expect(rows[0]!.label).toContain('Orch: far · orchestrator · remote bench-mac · 12%')
})

test('a live local row beats a remote one of the same name', () => {
  const local = JSON.parse(storeRow({ name: 'Orch: far', context_percent: 40 })) as SessionRow
  const rows = paneRows(withRemote({ 'sessions/x': local }, [remote()], Date.now(), REMOTE_STALE_AFTER_MS))
  expect(rows.length).toBe(1)
  expect(rows[0]!.label).toContain('40%')
  expect(rows[0]!.label).not.toContain('remote')
})

test('a received row is read back from the store, and a stale one is swept as it is met', async () => {
  const fx = fake()
  await keepRemoteRow(fx.dollar, remote())
  const read = await readRemoteRows(fx.dollar)
  expect(read.map(r => r.name)).toEqual(['Orch: far'])
  fx.files.set(`${STORE}/remote-rows/Orch__old`, JSON.stringify(remote({ name: 'Orch: old', updated_at: '2020-01-01T00:00:00.000Z' })))
  expect((await readRemoteRows(fx.dollar)).map(r => r.name)).toEqual(['Orch: far'])
  expect(fx.files.has(`${STORE}/remote-rows/Orch__old`)).toBe(false)
})

// `store/remote/` is what the earlier releases read, removing a row they cannot read: a received row
// is kept where none of them looks. That directory is still read, never changed, for what they hold.
test('a received row is written outside the directory the earlier releases read, and that one is only read', async () => {
  const fx = fake()
  await keepRemoteRow(fx.dollar, remote())
  expect([...fx.files.keys()].filter(path => path.startsWith(`${STORE}/remote/`))).toEqual([])
  expect(fx.files.has(`${STORE}/remote-rows/Orch__far`)).toBe(true)
  const earlier = `${STORE}/remote/Orch__other`
  fx.files.set(earlier, JSON.stringify(remote({ name: 'Orch: other' })))
  expect((await readRemoteRows(fx.dollar)).map(r => r.name)).toEqual(['Orch: far', 'Orch: other'])
  expect(fx.files.has(earlier)).toBe(true)
})

test('the earlier releases\' directory gives the rows of the names the new one lacks, within a day, and is never changed', async () => {
  const fx = fake()
  const hour = 60 * 60 * 1000
  const row = (name: string, over: Partial<RemoteRow> = {}) => JSON.stringify(remote({ name, ...over }))
  const old = new Map([
    ['Orch__cut', row('Orch: cut', { updated_at: new Date(Date.now() - 23 * hour).toISOString() })],
    ['Orch__both', row('Orch: both', { context_percent: 90 })],
    // The new directory holds this name's file, unread by this release: the old row never stands in for it.
    ['Orch__newer', row('Orch: newer')],
    ['Orch__day', row('Orch: day', { updated_at: new Date(Date.now() - 25 * hour).toISOString() })],
    ['Orch__torn', '{"name":'],
    ['Orch__half.tmp-1', row('Orch: half')],
  ])
  for (const [file, text] of old) fx.files.set(`${STORE}/remote/${file}`, text)
  fx.files.set(`${STORE}/remote-rows/Orch__both`, row('Orch: both', { context_percent: 40 }))
  fx.files.set(`${STORE}/remote-rows/Orch__newer`, JSON.stringify({ ...remote({ name: 'Orch: newer' }), added_later: 1 }))
  const ran: string[] = []
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[]) => { ran.push(argv.join(' ')); return run(argv) }
  for (let read = 0; read < 2; read++) {
    expect((await readRemoteRows(fx.dollar)).map(r => [r.name, r.context_percent])).toEqual([['Orch: both', 40], ['Orch: cut', 12]])
  }
  for (const [file, text] of old) expect(fx.files.get(`${STORE}/remote/${file}`)).toBe(text)
  expect(ran.filter(line => line.includes(`${STORE}/remote/`))).toEqual([])
  // One line for the row taken, however often it is read.
  expect(fx.logged.filter(l => l.includes('is read from store/remote/')).map(l => l.includes('Orch: cut'))).toEqual([true])
})

// The store is shared by every session of the machine, each running the release it loaded: a row a
// later release wrote is one this release cannot read, and it is another reader's live row.
for (const [label, text] of [
  ['a field this release does not know', JSON.stringify({ ...remote(), added_later: 1 })],
  ['no JSON', '{"name":"Orch: far",'],
  ['no object', 'null'],
  ['no update time', JSON.stringify({ name: 'Orch: far' })],
  ['an update time that is no time', JSON.stringify({ name: 'Orch: far', updated_at: 'soon' })],
] as const) {
  test(`a stored row this release cannot read (${label}) stays in the store and is not drawn`, async () => {
    const fx = fake()
    const path = `${STORE}/remote-rows/Orch__far`
    fx.files.set(path, text)
    expect(await readRemoteRows(fx.dollar)).toEqual([])
    expect(fx.files.get(path)).toBe(text)
  })
}

test('a stored row this release cannot read is swept once its update time is past a day', async () => {
  const fx = fake()
  const path = `${STORE}/remote-rows/Orch__far`
  const updated = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  fx.files.set(path, JSON.stringify({ ...remote({ updated_at: updated }), added_later: 1 }))
  expect(await readRemoteRows(fx.dollar)).toEqual([])
  expect(fx.files.has(path)).toBe(false)
})

test('a row written again between its stale read and the sweep is kept, never removed', async () => {
  const fx = fake()
  const path = `${STORE}/remote-rows/Orch__far`
  fx.files.set(path, JSON.stringify(remote({ updated_at: '2020-01-01T00:00:00.000Z' })))
  const fresh = JSON.stringify(remote({ context_percent: 40 }))
  const read = fx.dollar.fs.read
  let landed = false
  fx.dollar.fs.read = async (p: string) => {
    const text = await read(p)
    // The coordinator's module writes the sender's newer row right after this stale read.
    if (p === path && !landed) { landed = true; fx.files.set(path, fresh) }
    return text
  }
  const rows = await readRemoteRows(fx.dollar)
  expect(fx.files.get(path)).toBe(fresh)
  expect(rows.map(r => r.context_percent)).toEqual([40])
})

// The sweep judges the text it reads under the lock: what it first read may be another release's row by then.
test('a live row this release cannot read, landing over a stale one before the sweep, is kept', async () => {
  const fx = fake()
  const path = `${STORE}/remote-rows/Orch__far`
  fx.files.set(path, JSON.stringify(remote({ updated_at: '2020-01-01T00:00:00.000Z' })))
  const later = JSON.stringify({ ...remote(), added_later: 1 })
  const read = fx.dollar.fs.read
  let landed = false
  fx.dollar.fs.read = async (p: string) => {
    const text = await read(p)
    if (p === path && !landed) { landed = true; fx.files.set(path, later) }
    return text
  }
  expect(await readRemoteRows(fx.dollar)).toEqual([])
  expect(landed).toBe(true)
  expect(fx.files.get(path)).toBe(later)
})

// The writer holds the row's lock while the sweep meets the row stale: the sweep waits for that
// lock, and once the writer's newer row is in and the lock released, reads it live and keeps it. A
// sweep that took no lock would read the stale row again at once and remove it.
test('a row its writer holds locked during the sweep is kept: the sweep waits for the lock and reads the newer row', async () => {
  const fx = fake()
  const path = `${STORE}/remote-rows/Orch__far`
  const lock = `${path}.lock`
  fx.files.set(path, JSON.stringify(remote({ updated_at: '2020-01-01T00:00:00.000Z' })))
  fx.files.set(lock, '1\n')
  fx.mtimes.set(lock, Date.now())
  const fresh = JSON.stringify(remote({ context_percent: 40 }))
  const run = fx.dollar.process.run
  let refused = 0
  fx.dollar.process.run = async (argv: readonly string[]) => {
    const out = await run(argv)
    // The sweep found the lock held: the writer lands its newer row, then releases the lock.
    if (out.exitCode !== 0 && argv.some(a => String(a).includes(lock)) && ++refused === 1) {
      fx.files.set(path, fresh)
      fx.files.delete(lock)
    }
    return out
  }
  fx.dollar.clock = { ...fx.dollar.clock, sleep: async () => undefined }
  const rows = await readRemoteRows(fx.dollar)
  expect(fx.files.get(path)).toBe(fresh)
  expect(rows.map(r => r.context_percent)).toEqual([40])
  expect(refused).toBe(1)
})

test('a live row whose read fails once is not swept', async () => {
  const fx = fake()
  const path = `${STORE}/remote-rows/Orch__far`
  fx.files.set(path, JSON.stringify(remote()))
  const read = fx.dollar.fs.read
  let failed = false
  fx.dollar.fs.read = async (p: string) => {
    if (p === path && !failed) { failed = true; throw new Error('EIO') }
    return read(p)
  }
  expect((await readRemoteRows(fx.dollar)).map(r => r.name)).toEqual(['Orch: far'])
  expect(fx.files.has(path)).toBe(true)
})

test('a received row is written under the lock the sweep takes, and the lock is no row', async () => {
  const fx = fake()
  const path = `${STORE}/remote-rows/Orch__far`
  fx.files.set(`${path}.lock`, '1\n')
  fx.mtimes.set(`${path}.lock`, Date.now())
  const run = fx.dollar.process.run
  let polled = 0
  fx.dollar.process.run = async (argv: readonly string[]) => {
    const out = await run(argv)
    if (out.exitCode !== 0 && String(argv[4] ?? '') === `${path}.lock` && ++polled === 2) fx.files.delete(`${path}.lock`)
    return out
  }
  fx.dollar.clock = { ...fx.dollar.clock, sleep: async () => undefined }
  await keepRemoteRow(fx.dollar, remote())
  expect(polled).toBe(2)
  expect(JSON.parse(fx.files.get(path)!).name).toBe('Orch: far')
  fx.files.set(`${path}.lock`, '1\n')
  expect((await readRemoteRows(fx.dollar)).map(r => r.name)).toEqual(['Orch: far'])
  expect(fx.files.has(`${path}.lock`)).toBe(true)
})

test('a row whose lock stays held is not stored: the keep fails (the pull says it and stores it at its next reading: relay.test.ts)', async () => {
  const fx = fake()
  const path = `${STORE}/remote-rows/Orch__far`
  // Another writer holds the row's lock past every try.
  fx.files.set(`${path}.lock`, '1\n')
  fx.mtimes.set(`${path}.lock`, Date.now())
  fx.dollar.clock = { ...fx.dollar.clock, sleep: async () => undefined }
  const failed = await keepRemoteRow(fx.dollar, remote()).then(() => false, () => true)
  expect(failed).toBe(true)
  expect(fx.files.has(path)).toBe(false)
})

test('the row out of a store row: an orchestrator only, its waits only when shown', () => {
  expect(remoteRowOf(JSON.parse(storeRow({ role: 'worker', name: 'Agent: x' })), 'm')).toBeNull()
  const row = remoteRowOf({ ...JSON.parse(storeRow()), waiting: 'delivered', blocks: 'x' }, 'm.local')!
  expect(row.waiting).toBeNull()
  expect(row.blocks).toBeNull()
  expect(row.machine).toBe('m')
})

test('a remote orchestrator waiting on the operator stays drawn for hours; past a day it is dropped and swept', async () => {
  const hour = 60 * 60 * 1000
  const fx = fake()
  const waiting = { waiting: 'operator' as const, blocks: 'phase 3', waiting_since: new Date(Date.now() - 3 * hour).toISOString() }
  fx.files.set(`${STORE}/remote-rows/Orch__waits`, JSON.stringify(remote({ name: 'Orch: waits', ...waiting, updated_at: new Date(Date.now() - 3 * hour).toISOString() })))
  fx.files.set(`${STORE}/remote-rows/Orch__gone`, JSON.stringify(remote({ name: 'Orch: gone', ...waiting, updated_at: new Date(Date.now() - 25 * hour).toISOString() })))
  const read = await readRemoteRows(fx.dollar)
  expect(read.map(r => r.name)).toEqual(['Orch: waits'])
  expect(fx.files.has(`${STORE}/remote-rows/Orch__gone`)).toBe(false)
  const rows = paneRows(withRemote({}, read, Date.now(), REMOTE_STALE_AFTER_MS))
  expect(rows.length).toBe(1)
  expect(rows[0]!.label).toContain('Orch: waits · orchestrator · remote bench-mac')
  expect(rows[0]!.label).toContain('3h')
  expect(rows[0]!.label).toContain('waiting for the operator')
})

// --- the repository and the pull requests in flight ------------------------------------

const CI_WATCH = `${HOME}/.claude/claude-orchestrator/ci-watch`
const ME = 's-one'

// The row left for the pull names its session's account and live agent count, read from the session's own facts: its
// configuration directory, its tty's chain, and the process table.
const PLAN2 = [HOME, '.claude'].join('/') + '-bis'
function senderFacts(ps: string | 'fails') {
  const fx = fake({ ps })
  fx.files.set(ROW, storeRow({ pid: '900', tty: '/dev/ttys002', config: PLAN2, chain_owner: 'OWNER' }))
  fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys002.jsonl`, JSON.stringify({ tab_id: 't-1', tty: '/dev/ttys003', owner: 'OWNER' }) + '\n')
  fx.files.set(`${PLAN2}/sessions/901.json`, JSON.stringify({ sessionId: 's-2', name: 'Agent: x', status: 'busy' }))
  return fx
}

test('the row left for the pull carries its session\'s account and live agent count', async () => {
  const fx = senderFacts('900 S+ ttys002\n901 S+ ttys003\n')
  await leaveOwnRow(fx.dollar, ME)
  expect([fx.sent, fx.files.has(LEFT)]).toEqual([[], true])
  const row = parseRemoteRow(leftText(fx))!
  expect([row.account, row.agents]).toEqual(['plan 2', 1])
})

test('a process listing that fails leaves the account and no count', async () => {
  const fx = senderFacts('fails')
  await leaveOwnRow(fx.dollar, ME)
  const row = parseRemoteRow(leftText(fx))!
  expect([row.account, row.agents]).toEqual(['plan 2', null])
})

test('prsInFlight keeps only the watches this session armed, and drops one merged to its base', () => {
  const owners = new Map([
    ['acme_app-pr7.log', ME],
    ['acme_app-pr8.log', 'S-OTHER'],
    ['acme_app-pr9.log', ME],
    ['acme_app-pr9-base.log', ME],
  ])
  const names = ['acme_app-pr7.log', 'acme_app-pr7.log.session', 'acme_app-pr8.log', 'acme_app-pr9.log', 'acme_app-pr9-base.log']
  expect(prsInFlight(names, owners, ME, 'acme/app')).toEqual(['acme/app#7'])
})

test('prsInFlight keeps nothing for a log with no owner file', () => {
  expect(prsInFlight(['acme_app-pr5.log'], new Map(), ME, 'acme/app')).toEqual([])
})

test('prsInFlight names a here log by the repository argument, and none without one', () => {
  const owners = new Map([['here-pr3.log', ME]])
  expect(prsInFlight(['here-pr3.log'], owners, ME, 'acme/app')).toEqual(['acme/app#3'])
  expect(prsInFlight(['here-pr3.log'], owners, ME, null)).toEqual([])
})

test('prsInFlight splits a slug at its first underscore, so a repository name holding one survives', () => {
  const owners = new Map([['acme_app_v2-pr4.log', ME]])
  expect(prsInFlight(['acme_app_v2-pr4.log'], owners, ME, null)).toEqual(['acme/app_v2#4'])
})

test('prsInFlight drops an entry the receiver would refuse, so one bad name never refuses the row', () => {
  const owners = new Map([['acme.x_app-pr2.log', ME]])
  expect(prsInFlight(['acme.x_app-pr2.log'], owners, ME, null)).toEqual([])
})

test('prsInFlight is unique, sorted and cut to the cap', () => {
  const names: string[] = []
  const owners = new Map<string, string>()
  for (let n = 1; n <= 25; n++) {
    names.push(`acme_app-pr${n}.log`)
    owners.set(`acme_app-pr${n}.log`, ME)
  }
  names.push('here-pr1.log')
  owners.set('here-pr1.log', ME)
  const all = Array.from({ length: 25 }, (_, i) => `acme/app#${i + 1}`).sort()
  expect(prsInFlight(names, owners, ME, 'acme/app')).toEqual(all.slice(0, PRS_CAP))
})

test('the receiver takes the new field set and reads the repository and its pull requests back', () => {
  const row = remote({ repo: 'acme/app', prs: ['acme/app#7', 'acme/app_v2#12'] })
  expect(parseRemoteRow(rowText(row))).toEqual(row)
})

test('the ten fields of 0.58 and 0.59 are accepted as no repository and no pull request', () => {
  const row = remote()
  expect(parseRemoteRow(oldRowText(row))).toEqual({ ...row, repo: null, prs: [] })
})

test('a row carrying exactly one of the two new fields is refused', () => {
  const ten = JSON.parse(oldRowText(remote()).slice(ROW_MARKER.length))
  expect(parseRemoteRow(ROW_MARKER + JSON.stringify({ ...ten, repo: 'acme/app' }))).toBeNull()
  expect(parseRemoteRow(ROW_MARKER + JSON.stringify({ ...ten, prs: [] }))).toBeNull()
})

test('twenty pull requests are the most a row carries', () => {
  const twenty = Array.from({ length: PRS_CAP }, (_, i) => `acme/app#${i + 1}`)
  expect(parseRemoteRow(rowText(remote({ repo: 'acme/app', prs: twenty })))!.prs.length).toBe(PRS_CAP)
})

for (const [label, prs] of [
  ['a missing hash', ['acme/app7']],
  ['a zero number', ['acme/app#0']],
  ['a leading zero', ['acme/app#07']],
  ['no owner', ['app#7']],
  ['a space', ['acme/app #7']],
  ['not an array', 'acme/app#7'],
  ['21 entries', Array.from({ length: PRS_CAP + 1 }, (_, i) => `acme/app#${i + 1}`)],
] as const) {
  test(`a row whose pull requests are malformed (${label}) is refused`, () => {
    expect(parseRemoteRow(rowText(remote({ repo: 'acme/app', prs: prs as unknown as string[] })))).toBeNull()
  })
}

for (const [label, repo] of [['a path', '/srv/x'], ['a space', 'acme app'], ['no name', 'acme/']] as const) {
  test(`a row whose repository is malformed (${label}) is refused`, () => {
    expect(parseRemoteRow(rowText(remote({ repo, prs: [] })))).toBeNull()
  })
}

test('the row left carries the pull requests this session watches, read from the ci-watch directory', async () => {
  const fx = fake()
  fx.files.set(`${CI_WATCH}/acme_app-pr7.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr7.log.session`, `${ME}\n`)
  fx.files.set(`${CI_WATCH}/acme_app-pr8.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr8.log.session`, 'S-OTHER\n')
  fx.files.set(`${CI_WATCH}/here-pr3.log`, '')
  fx.files.set(`${CI_WATCH}/here-pr3.log.session`, `${ME}\n`)
  await leaveOwnRow(fx.dollar, ME)
  expect([fx.sent, fx.files.has(LEFT)]).toEqual([[], true])
  const row = parseRemoteRow(leftText(fx))!
  expect(row.repo).toBe('acme/app')
  expect(row.prs).toEqual(['acme/app#3', 'acme/app#7'])
})

test('a watch armed later is in the row left at the next leave, with its pull request added', async () => {
  const fx = fake()
  fx.files.set(`${CI_WATCH}/acme_app-pr7.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr7.log.session`, `${ME}\n`)
  await leaveOwnRow(fx.dollar, ME)
  fx.files.set(`${CI_WATCH}/acme_app-pr9.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr9.log.session`, `${ME}\n`)
  await leaveOwnRow(fx.dollar, ME)
  expect(fx.sent).toEqual([])
  expect(parseRemoteRow(leftText(fx))!.prs).toEqual(['acme/app#7', 'acme/app#9'])
})

test('a ci-watch directory that cannot be read means no pull request, never a failure', async () => {
  const fx = fake()
  await leaveOwnRow(fx.dollar, ME)
  expect([fx.sent, fx.files.has(LEFT)]).toEqual([[], true])
  expect(parseRemoteRow(leftText(fx))!.prs).toEqual([])
})

test('a ci-watch listing that rejects, not only a missing directory, means no pull request and the row is still left', async () => {
  const fx = fake()
  fx.files.set(`${CI_WATCH}/acme_app-pr7.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr7.log.session`, `${ME}\n`)
  const list = fx.dollar.fs.list
  fx.dollar.fs.list = async (dir: string) => {
    if (dir === CI_WATCH) throw new Error('EACCES: permission denied')
    return list(dir)
  }
  await leaveOwnRow(fx.dollar, ME)
  expect([fx.sent, fx.files.has(LEFT)]).toEqual([[], true])
  expect(parseRemoteRow(leftText(fx))!.prs).toEqual([])
})

test('a store row whose repository is not the receiver\'s shape is left with none', async () => {
  const fx = fake()
  fx.files.set(ROW, storeRow({ repo: '/srv/app' }))
  await leaveOwnRow(fx.dollar, ME)
  expect([fx.sent, fx.files.has(LEFT)]).toEqual([[], true])
  expect(parseRemoteRow(leftText(fx))!.repo).toBeNull()
})

test('a received row keeps its repository and pull requests, and an old row is stored with none', async () => {
  const fx = fake()
  await keepRemoteRow(fx.dollar, remote({ name: 'Orch: far', repo: 'acme/app', prs: ['acme/app#7'] }))
  await keepRemoteRow(fx.dollar, parseRemoteRow(oldRowText(remote({ name: 'Orch: old' })))!)
  const stored = JSON.parse(fx.files.get(`${STORE}/remote-rows/Orch__far`)!)
  expect([stored.repo, stored.prs]).toEqual(['acme/app', ['acme/app#7']])
  const old = JSON.parse(fx.files.get(`${STORE}/remote-rows/Orch__old`)!)
  expect([old.repo, old.prs]).toEqual([null, []])
})

test('twenty maximum-length pull requests: the row is cut from the end to fit the cap, left, and parses', async () => {
  const fx = fake()
  const slugs: string[] = []
  for (let i = 0; i < PRS_CAP; i++) {
    const slug = `acme_${'r'.repeat(130)}-${String(i).padStart(2, '0')}`
    const log = `${slug}-pr${100000000 + i}.log`
    slugs.push(log)
    fx.files.set(`${CI_WATCH}/${log}`, '')
    fx.files.set(`${CI_WATCH}/${log}.session`, `${ME}\n`)
  }
  await leaveOwnRow(fx.dollar, ME)
  expect([fx.sent, fx.files.has(LEFT)]).toEqual([[], true])
  expect(leftText(fx).length).toBeLessThanOrEqual(ROW_TEXT_CAP)
  const row = parseRemoteRow(leftText(fx))!
  expect(row).not.toBeNull()
  expect(row.prs.length).toBeGreaterThan(0)
  expect(row.prs.length).toBeLessThan(PRS_CAP)
  const sorted = Array.from({ length: PRS_CAP }, (_, i) => `acme/${'r'.repeat(130)}-${String(i).padStart(2, '0')}#${100000000 + i}`).sort()
  expect(row.prs).toEqual(sorted.slice(0, row.prs.length))
})

test('past 256 listed entries, the newest watches are still read and a base log is seen wherever it sits', async () => {
  const fx = fake()
  for (let i = 1; i <= 254; i++) {
    fx.files.set(`${CI_WATCH}/acme_app-pr${i}.log`, '')
    fx.mtimes.set(`${CI_WATCH}/acme_app-pr${i}.log`, 1000)
  }
  // Listed in this order: 254 older watches; pull request 1001, its owner file within the first
  // 256 entries; its base log at entry 257, past the cut, so it is merged; then pull request
  // 1000, still in flight, at entry 258, also past the cut.
  fx.files.set(`${CI_WATCH}/acme_app-pr1001.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr1001.log.session`, `${ME}\n`)
  fx.files.set(`${CI_WATCH}/acme_app-pr1001-base.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr1000.log`, '')
  fx.files.set(`${CI_WATCH}/acme_app-pr1000.log.session`, `${ME}\n`)
  fx.mtimes.set(`${CI_WATCH}/acme_app-pr1001.log`, 4000)
  fx.mtimes.set(`${CI_WATCH}/acme_app-pr1000.log`, 5000)
  await leaveOwnRow(fx.dollar, ME)
  expect([fx.sent, fx.files.has(LEFT)]).toEqual([[], true])
  expect(parseRemoteRow(leftText(fx))!.prs).toEqual(['acme/app#1000'])
})

// --- the questions a row holds open ------------------------------------------------------

const FIRST_HELD = { since: '2026-11-14T10:00:00.000Z', blocks: 'phase 3' }
const HELD = [FIRST_HELD]

test('the row left says the question the wait file vouches for, delivered or sent and not acknowledged', async () => {
  const fx = fake()
  const wait = { waiting: 'operator', blocks: 'phase 3', waiting_since: FIRST_HELD.since, name: 'Orch: belt', pid: '501' }
  fx.files.set(WAIT, JSON.stringify({ ...wait, relayed: fingerprint({ kind: 'operator', blocks: 'phase 3', question: '' }) }) + '\n')
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))!.held).toEqual(HELD)
  fx.files.set(WAIT, JSON.stringify({ ...wait, relayed: null, pending: 'x', pending_key: fingerprint({ kind: 'operator', blocks: 'phase 3', question: '' }) }) + '\n')
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))!.held).toEqual(HELD)
})

test('a session that works on while its question stays held says so: its wait cleared, the question still listed', async () => {
  const fx = fake()
  const wait = { waiting: null, last_waiting: 'operator', blocks: 'phase 3', waiting_since: FIRST_HELD.since, name: 'Orch: belt', pid: '501',
    relayed: fingerprint({ kind: 'operator', blocks: 'phase 3', question: '' }) }
  fx.files.set(WAIT, JSON.stringify(wait) + '\n')
  await leaveOwnRow(fx.dollar, 's-one')
  const row = parseRemoteRow(leftText(fx))!
  expect([row.waiting, row.held]).toEqual([null, HELD])
})

test('a question withdrawn says none held; a wait that vouches for nothing says unknown', async () => {
  const fx = fake()
  const wait = { waiting: null, last_waiting: 'operator', blocks: 'phase 3', waiting_since: FIRST_HELD.since, name: 'Orch: belt', pid: '501', relayed: null }
  fx.files.set(WAIT, JSON.stringify(wait) + '\n')
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))!.held).toEqual([])
  fx.files.set(WAIT, JSON.stringify({ ...wait, waiting: 'done', blocks: null, last_waiting: null }) + '\n')
  await leaveOwnRow(fx.dollar, 's-one')
  expect(parseRemoteRow(leftText(fx))!.held).toBeNull()
})

test('the row of 0.60 and the older ones are read as no word on the questions held, never as none held', () => {
  expect(parseRemoteRow(twelveRowText(remote()))!.held).toBeNull()
  expect(parseRemoteRow(oldRowText(remote()))!.held).toBeNull()
  expect(parseRemoteRow(rowText(remote({ held: HELD })))!.held).toEqual(HELD)
  expect(parseRemoteRow(rowText(remote({ held: [] })))!.held).toEqual([])
})

for (const [label, held] of [
  ['two entries', [...HELD, ...HELD]],
  ['a start that is no time', [{ since: 'soon', blocks: 'phase 3' }]],
  ['a field more', [{ ...FIRST_HELD, extra: 1 }]],
  ['blocks past the cap', [{ since: FIRST_HELD.since, blocks: 'x'.repeat(201) }]],
  ['not an array', 'phase 3'],
] as const) {
  test(`a row whose held questions are malformed (${label}) is refused`, () => {
    expect(parseRemoteRow(rowText(remote({ held: held as never })))).toBeNull()
  })
}

test('a row carrying its account and agent count reads them back; a row of an older release reads none', () => {
  const row = remote({ account: 'plan 2', agents: 2 })
  expect(parseRemoteRow(rowText(row))).toEqual(row)
  const old = remote()
  expect(parseRemoteRow(twelveRowText(old))).toEqual(old)
})

test('the thirteen fields of the release in service are read with their questions held and no account or count', () => {
  const row = remote({ held: HELD })
  expect(parseRemoteRow(thirteenRowText(row))).toEqual(row)
})

test('an account of the wrong shape, or an agent count that is no whole number, refuses the row', () => {
  expect(parseRemoteRow(rowText(remote({ account: 'plan 2<x>', agents: 1 })))).toBeNull()
  expect(parseRemoteRow(rowText(remote({ account: 'plan 2', agents: 1.5 })))).toBeNull()
  expect(parseRemoteRow(rowText(remote({ account: 'plan 2', agents: -1 })))).toBeNull()
})


// Row 722: what the workers of an orchestrator show, carried beside its row.
const SINCE = '2026-12-02T15:26:00.000Z'
const agentRow = (over: Partial<SessionRow> = {}): SessionRow => ({
  role: 'worker', name: 'Impl: a', repo: null, context_percent: 5, context_tokens: 1, window: 100, model: '', busy: false, updated_at: SINCE, ...over,
})

test('the workers carried are those that wait on the operator, wrote a question in prose, or wait on something while nobody works; the others are left out', () => {
  const workers = workersOf([
    { name: 'Impl: quiet', row: agentRow() },
    { name: 'Impl: idle', row: agentRow({ awaits: { since: SINCE, on: 'Run the suite', until: null } }) },
    { name: 'Impl: asks', row: agentRow({ prose: [{ at: SINCE, text: 'Which branch ?' }] }) },
    { name: 'Impl: dialog', row: agentRow({ waiting: 'operator', waiting_since: SINCE, blocks: 'permission dialog: Bash ls' }) },
    { name: 'Impl: unsaid', row: agentRow({ awaits: { since: SINCE, on: null, until: null } }) },
    { name: 'Impl: unmeasured', row: null },
  ], true)
  expect(workers.map(one => one.name)).toEqual(['Impl: dialog', 'Impl: asks', 'Impl: idle'])
  expect(workers[0]).toEqual({ name: 'Impl: dialog', wait: { since: SINCE, blocks: 'permission dialog: Bash ls' } })
  // One of the agents works: what the others wait on is no standstill, and the rest is still said.
  expect(workersOf([{ name: 'Impl: idle', row: agentRow({ awaits: { since: SINCE, on: 'Run the suite', until: null } }) }], false)).toEqual([])
})

test('the workers file is read back whole, and refused when it holds more than it says or what no worker shows', () => {
  const workers = workersOf([{ name: 'Impl: dialog', row: agentRow({ waiting: 'operator', waiting_since: SINCE, blocks: 'a\nb' }) }, { name: 'Impl: asks', row: agentRow({ prose: [{ at: SINCE, text: 'Which ?' }] }) }], true)
  const file = JSON.parse(leftWorkersText('Orch: belt', workers)) as Record<string, unknown>
  expect(parseLeftWorkers(file)).toEqual({ name: 'Orch: belt', workers })
  // A control character is a space: the receiver refuses one.
  expect(JSON.stringify(workers)).not.toMatch(/\\n/)
  expect(parseLeftWorkers({ ...file, extra: 1 })).toBeNull()
  expect(parseLeftWorkers({ ...file, name: 'someone' })).toBeNull()
  expect(parseLeftWorkers({ ...file, workers: [] })).toBeNull()
  expect(parseLeftWorkers({ ...file, workers: [{ name: 'Impl: nothing' }] })).toBeNull()
  expect(parseLeftWorkers({ ...file, workers: [{ name: 'Impl: x', wait: { since: 'never', blocks: '' } }] })).toBeNull()
  expect(parseLeftWorkers({ ...file, workers: [{ name: 'Impl: x', prose: [{ at: SINCE, text: '' }] }] })).toBeNull()
  expect(parseLeftWorkers({ ...file, workers: Array.from({ length: 13 }, (_, n) => ({ name: `Impl: w${n}`, wait: { since: null, blocks: '' } })) })).toBeNull()
})

test('past its cap the workers file drops the last workers, the ones waiting on the operator staying', () => {
  const many = Array.from({ length: 40 }, (_, n) => ({ name: `Impl: w${String(n).padStart(2, '0')}`, row: agentRow({ prose: [1, 2, 3].map(i => ({ at: SINCE, text: `q${i} ${'x'.repeat(230)}` })) }) }))
  const workers = workersOf([...many, { name: 'Impl: zz dialog', row: agentRow({ waiting: 'operator', blocks: 'permission dialog: Bash ls' }) }], true)
  expect(workers.length).toBeLessThanOrEqual(12)
  expect(workers[0]?.name).toBe('Impl: zz dialog')
  expect(leftWorkersText('Orch: belt', workers).length).toBeLessThanOrEqual(16 * 1024)
  expect(parseLeftWorkers(JSON.parse(leftWorkersText('Orch: belt', workers)))).not.toBeNull()
})

// Review of row 722, round 1: the guards and the cap of the workers carried were pinned by no test.
test('the workers of an orchestrator whose row is gone, stale or from another machine are drawn nowhere', () => {
  const now = Date.now()
  const workers: RemoteWorker[] = [{ name: 'Impl: stuck', wait: { since: SINCE, blocks: 'permission dialog: Bash ls' } }]
  const live = remote({ name: 'Orch: live', workers })
  const stale = remote({ name: 'Orch: stale', workers, updated_at: new Date(now - REMOTE_STALE_AFTER_MS - 60000).toISOString() })
  const rows = withRemote({}, [live, stale], now, REMOTE_STALE_AFTER_MS)
  // The stale row is no row of the pane (withRemote): nobody under it either.
  expect(Object.values(withRemoteWorkers(rows, [live, stale])).map(row => row.name)).toEqual(['Orch: live', 'Impl: stuck'])
  // A row of the same name read from another machine than the one drawn does not carry its workers under the drawn one.
  const elsewhere = remote({ name: 'Orch: live', machine: 'another-mac', workers: [{ name: 'Impl: elsewhere', wait: { since: SINCE, blocks: 'permission dialog: Bash ls' } }] })
  expect(Object.values(withRemoteWorkers(rows, [elsewhere])).map(row => row.name)).toEqual(['Orch: live'])
})

test('a worker named like a row already in the pane is not drawn twice: the local row wins', () => {
  const local = JSON.parse(storeRow({ name: 'Impl: stuck', role: 'worker', context_percent: 40 })) as SessionRow
  const far = remote({ name: 'Orch: live', workers: [{ name: 'Impl: stuck', wait: { since: SINCE, blocks: 'permission dialog: Bash ls' } }, { name: 'Impl: other', wait: { since: SINCE, blocks: 'permission dialog: Bash ls' } }] })
  const rows = withRemoteWorkers(withRemote({ 'sessions/x': local }, [far], Date.now(), REMOTE_STALE_AFTER_MS), [far])
  const named = Object.values(rows).filter(row => row.name === 'Impl: stuck')
  expect(named.length).toBe(1)
  expect(named[0]).toBe(local)
  expect(Object.values(rows).map(row => row.name).sort()).toEqual(['Impl: other', 'Impl: stuck', 'Orch: live'])
})

// Twelve workers each at the caps of what they show: more than the file may hold.
const FULL = (n: number) => agentRow({
  waiting: 'operator', waiting_since: SINCE, blocks: 'b'.repeat(300),
  prose: [1, 2, 3].map(i => ({ at: SINCE, text: `q${n}${i} ${'t'.repeat(300)}` })),
  awaits: { since: SINCE, on: 'o'.repeat(300), until: SINCE },
})

test('the workers file never passes 16 KiB: the sender drops the last workers, and the receiver refuses a file that does', () => {
  const agents = Array.from({ length: 12 }, (_, n) => ({ name: `Impl: ${'n'.repeat(100)}${String(n).padStart(2, '0')}`, row: FULL(n) }))
  const kept = workersOf(agents, true)
  expect(kept.length).toBeGreaterThan(0)
  expect(kept.length).toBeLessThan(12)
  expect(leftWorkersText('x'.repeat(120), kept).length).toBeLessThanOrEqual(16 * 1024)
  expect(parseLeftWorkers(JSON.parse(leftWorkersText('Orch: belt', kept)))).not.toBeNull()
  // The same twelve, none dropped: an otherwise valid file the receiver refuses whole.
  const all = Array.from({ length: 12 }, (_, n) => ({ name: agents[n]!.name, wait: { since: SINCE, blocks: 'b'.repeat(200) }, prose: [1, 2, 3].map(() => ({ at: SINCE, text: 't'.repeat(240) })), awaits: { since: SINCE, on: 'o'.repeat(200), until: SINCE } }))
  const over = JSON.parse(leftWorkersText('Orch: belt', all)) as Record<string, unknown>
  expect(JSON.stringify(over).length).toBeGreaterThan(16 * 1024)
  expect(parseLeftWorkers(over)).toBeNull()
  expect(parseLeftWorkers({ ...over, workers: all.slice(0, 2) })).not.toBeNull()
})

// A replica open in the round is counted by the status bar: it is drawn whether a row of its asker
// travels or not (a coordinator registered on its machine stops its orchestrators leaving theirs),
// hidden only by a row of its asker's name measured on another machine than the one it was asked on.
test('a replica is drawn with no row of its asker, and hidden by its asker\'s row from another machine', () => {
  const rows = withRemote({}, [remote()], Date.now(), REMOTE_STALE_AFTER_MS)
  expect(replicaDrawn({ name: 'Audit: far', role: 'auditor' }, 'bench-mac', rows)).toBe(true)
  expect(replicaDrawn({ name: 'Audit: far', role: 'auditor' }, 'other-mac', rows)).toBe(true)
  expect(replicaDrawn({ name: 'Orch: far', role: 'orchestrator' }, 'bench-mac', rows)).toBe(true)
  expect(replicaDrawn({ name: 'Orch: far', role: 'orchestrator' }, 'other-mac', rows)).toBe(false)
  expect(replicaDrawn({ name: 'Orch: no row', role: 'orchestrator' }, 'bench-mac', {})).toBe(true)
})
