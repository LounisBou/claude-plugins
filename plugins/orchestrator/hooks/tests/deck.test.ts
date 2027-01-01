// hooks/tests/deck.test.ts
// The machine's deck (deck.ts, written by supervision.ts's writeDeck): the coordinator, the
// orchestrators local and remote, each agent under the orchestrator its chain names, the
// round's open questions counted, the sleepers listed; written to the state directory's
// deck.json in one rename, and written again only when it is news.
import { expect, test } from 'claude-code/testing'
import { deckOf, deckIsNews, deckText, DECK_REFRESH_MS, DECK_VERSION, type DeckInput, type DeckUsage } from '../deck.ts'
import { register, refreshUsage, writeDeck, TRANSCRIPT_RETRY_MS, type SessionRow } from '../supervision.ts'
import type { RemoteRow } from '../remote-row.ts'
import type { RoundEntry } from '../round.ts'
import { periodStarts } from '../usage.ts'
import { logLineOf, lockRun, ownerRun } from './fakes.ts'
import { register as registerTurns } from '../turns.ts'
import { beatDeck, register as registerBeat, DECK_BEAT_MS } from '../deck-beat.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Host, Noun, ProcessRunResult } from '../../core/host.ts'
import { parseDeck } from '../../core/deck.ts'
import { GOLDEN_DECK } from './golden-deck.ts'

type Deck = ReturnType<typeof deckOf>

const NOW = Date.parse('2026-10-28T14:00:00Z')
const AT = new Date(NOW - 30_000).toISOString()

function row(over: Partial<SessionRow> = {}): SessionRow {
  return {
    role: 'orchestrator', name: 'Orch: belt', pid: '501', repo: 'acme/app', tty: '/dev/ttys003',
    context_percent: 21, context_tokens: 210000, window: 1000000, model: 'a-model', busy: false,
    updated_at: AT, ...over,
  }
}

function remote(over: Partial<RemoteRow> = {}): RemoteRow {
  return {
    name: 'Orch: far', role: 'orchestrator', context_tokens: 120000, context_percent: 12, window: 1000000,
    waiting: null, blocks: null, waiting_since: null, updated_at: AT, machine: 'mini',
    repo: 'acme/site', prs: ['acme/site#7'], held: null, account: 'compte 2', agents: 1, ...over,
  }
}

function entry(over: Partial<RoundEntry> = {}): RoundEntry {
  return {
    id: 'x', from: 'Orch: belt', session: 's-orch', kind: 'operator', since: AT, blocks: 'the schema',
    question: 'Which?', choices: [], recommendation: null, status: 'open', at: AT, answer: null, ...over,
  }
}

const chain = (tty: string) => JSON.stringify({ tab_id: 't1', tty, owner: 'o1' }) + '\n'

function input(over: Partial<DeckInput> = {}): DeckInput {
  return {
    machine: 'mbp', now: NOW,
    local: {
      'sessions/s-coord': row({ role: 'coordinator', name: 'Coord: all', tty: '/dev/ttys001', repo: null }),
      'sessions/s-orch': row({ waiting: 'operator', blocks: 'the schema', waiting_since: AT }),
      'sessions/s-agent': row({ role: 'worker', name: 'Agent: one', tty: '/dev/ttys005', context_tokens: 320000, context_percent: 32 }),
      'sessions/s-loose': row({ role: 'worker', name: 'Agent: loose', tty: '/dev/ttys009' }),
    },
    remote: [remote()],
    round: [entry({ urgent: true }), entry({ id: 'y', status: 'answered' }), entry({ id: 'z', kind: 'done' })],
    chains: [{ name: 'ttys003.jsonl', mtimeMs: 1, text: chain('/dev/ttys005') }],
    prs: new Map([['sessions/s-orch', ['acme/app#12']]]),
    sleepingText: JSON.stringify([{ name: 'Orch: nap', slept: AT, dir: '/w/nap', prs: ['acme/app#3 feat/x'] }]),
    ...over,
  }
}

// --- the shape ------------------------------------------------------------------------

test('the deck lists what waits on the operator as the supervision does, in a file its reader takes', () => {
  const at = { blocks: null, since: AT, tab: 'Orch: belt', machine: null }
  const deck = deckOf(input({ waiting: [
    { kind: 'question', what: 'Which label?', ...at, blocks: 'the form', answerable: true },
    { kind: 'dialog', what: 'question', detail: 'Which one?', ...at },
    { kind: 'merge', what: 'app#12 · Ready', link: { href: 'https://github.com/acme/app/pull/12', text: 'app#12' }, ...at },
    // A build's state is drawn in the pane and left out of the file, whose reader knows no such kind.
    { kind: 'build', what: 'En cours : buts 2/3 atteints · 4 ligne(s) hors but', ...at, since: null, shown: true },
  ] }))
  expect(deck.for_you).toEqual([
    { kind: 'question', what: 'Which label?', detail: null, blocks: 'the form', since: AT, tab: 'Orch: belt', machine: null, url: null, answerable: true },
    { kind: 'dialog', what: 'question', detail: 'Which one?', blocks: null, since: AT, tab: 'Orch: belt', machine: null, url: null, answerable: false },
    { kind: 'merge', what: 'app#12 · Ready', detail: null, blocks: null, since: AT, tab: 'Orch: belt', machine: null, url: 'https://github.com/acme/app/pull/12', answerable: false },
  ])
  expect(parseDeck(deckText(deck))).toEqual(deck)
  expect('for_you' in deckOf(input())).toBe(false)
})

test('the deck names its version, its machine and its coordinator', () => {
  const deck = deckOf(input())
  expect(deck.version).toBe(DECK_VERSION)
  expect(deck.machine).toBe('mbp')
  expect(deck.generated_at).toBe('2026-10-28T14:00:00.000Z')
  expect(deck.coordinator?.name).toBe('Coord: all')
  expect(deck.coordinator?.tty).toBe('/dev/ttys001')
})

test("a session names its window in a home session, null outside one", () => {
  const deck = deckOf(input({
    local: {
      ...input().local,
      'sessions/s-agent': row({ role: 'worker', name: 'Agent: one', tty: '/dev/ttys005', tmux: 'home:@3.%7' }),
    },
  }))
  expect(deck.orchestrators[0]!.agents[0]!.tmux).toBe('home:@3.%7')
  expect(deck.orchestrators[0]!.tmux).toBeNull()
  expect(deck.coordinator?.tmux).toBeNull()
  expect(deck.unattached_agents[0]!.tmux).toBeNull()
  // A remote session has no window here, whatever its row says.
  expect(deckOf(input()).orchestrators.find(o => o.machine)?.tmux).toBeNull()
  expect(JSON.parse(deckText(deck)).orchestrators[0]!.agents[0]!.tmux).toBe('home:@3.%7')
})

test('no coordinator row is a null coordinator', () => {
  const local = { ...input().local }
  delete local['sessions/s-coord']
  expect(deckOf(input({ local })).coordinator).toBeNull()
})

test('orchestrators come sorted by name, the remote one without a tty and with its machine', () => {
  const deck = deckOf(input())
  expect(deck.orchestrators.map(o => o.name)).toEqual(['Orch: belt', 'Orch: far'])
  const far = deck.orchestrators[1]!
  expect(far.tty).toBeNull()
  expect(far.machine).toBe('mini')
  expect(far.prs).toEqual(['acme/site#7'])
  expect(far.repo).toBe('acme/site')
  expect(deck.orchestrators[0]!.machine).toBeNull()
  expect(deck.orchestrators[0]!.prs).toEqual(['acme/app#12'])
})

test('a remote row a live local row names is dropped: local wins', () => {
  const deck = deckOf(input({ remote: [remote({ name: 'Orch: belt' })] }))
  expect(deck.orchestrators.map(o => o.name)).toEqual(['Orch: belt'])
  expect(deck.orchestrators[0]!.machine).toBeNull()
})

test('an agent goes under the orchestrator its chain names; one no chain names is unattached', () => {
  const deck = deckOf(input())
  expect(deck.orchestrators[0]!.agents.map(a => a.name)).toEqual(['Agent: one'])
  expect(deck.unattached_agents.map(a => a.name)).toEqual(['Agent: loose'])
})

test('a session of no role, or an auditor, in a named tab is listed with the unattached agents', () => {
  const deck = deckOf(input({
    local: {
      ...input().local,
      'sessions/s-solo': row({ role: null, name: 'Port statistics', tty: '/dev/ttys013' }),
      'sessions/s-audit': row({ role: 'auditor', name: 'Audit: belt', tty: '/dev/ttys014' }),
    },
  }))
  expect(deck.unattached_agents.map(a => a.name)).toEqual(['Agent: loose', 'Audit: belt', 'Port statistics'])
  expect(deck.unattached_agents.find(a => a.name === 'Port statistics')?.tty).toBe('/dev/ttys013')
})

test('a session of no role with no name or no tab is left out: there is nowhere to go', () => {
  const deck = deckOf(input({
    local: {
      ...input().local,
      'sessions/s-bare': row({ role: null, name: null, tty: null }),
      'sessions/s-untabbed': row({ role: null, name: 'No tab', tty: null }),
      'sessions/s-unnamed': row({ role: null, name: null, tty: '/dev/ttys015' }),
    },
  }))
  expect(deck.unattached_agents.map(a => a.name)).toEqual(['Agent: loose'])
})

test('a session of no role, or an auditor, a chain names stands on its own: only a worker goes under the orchestrator that launched it', () => {
  for (const role of [null, 'auditor'] as const) {
    const deck = deckOf(input({
      local: { ...input().local, 'sessions/s-agent': row({ role, name: 'Launched', tty: '/dev/ttys005' }) },
    }))
    expect(deck.orchestrators[0]?.agents.map(a => a.name)).toEqual([])
    expect(deck.unattached_agents.map(a => a.name)).toEqual(['Agent: loose', 'Launched'])
  }
})

test('an agent whose tty a newer chain of a dead owner also names stays under the live owner', () => {
  const deck = deckOf(input({
    chains: [
      { name: 'ttys003.jsonl', mtimeMs: 1, text: chain('/dev/ttys005') },
      { name: 'ttys004.jsonl', mtimeMs: 2, text: chain('/dev/ttys005') },
    ],
  }))
  expect(deck.orchestrators[0]!.agents.map(a => a.name)).toEqual(['Agent: one'])
  expect(deck.unattached_agents.map(a => a.name)).toEqual(['Agent: loose'])
})

test('a context past 300,000 tokens on a wide window is marked for the deck\'s reader', () => {
  const deck = deckOf(input())
  expect(deck.orchestrators[0]!.agents[0]!.context.past_gate).toBe(true)
  expect(deck.orchestrators[0]!.context.past_gate).toBe(false)
})

test('a wait is carried with what it blocks, urgent when its open round entry is', () => {
  const deck = deckOf(input())
  expect(deck.orchestrators[0]!.waiting).toEqual({ kind: 'operator', blocks: 'the schema', since: AT, urgent: true })
  expect(deck.orchestrators[1]!.waiting).toBeNull()
  const calm = deckOf(input({ round: [entry()] }))
  expect(calm.orchestrators[0]!.waiting?.urgent).toBe(false)
})

test('the round counts open operator questions only, the oldest first', () => {
  const older = new Date(NOW - 600_000).toISOString()
  const deck = deckOf(input({ round: [entry({ urgent: true }), entry({ id: 'o', since: older }), entry({ id: 'y', status: 'closed' }), entry({ id: 'z', kind: 'done' })] }))
  expect(deck.round).toEqual({ open: 2, urgent: 1, oldest_since: older })
  expect(deckOf(input({ round: [] })).round).toEqual({ open: 0, urgent: 0, oldest_since: null })
})

test('the sleepers are read from sleeping.json; anything unreadable is none', () => {
  expect(deckOf(input()).sleeping).toEqual([{ name: 'Orch: nap', since: AT, dir: '/w/nap', prs: ['acme/app#3 feat/x'] }])
  expect(deckOf(input({ sleepingText: '' })).sleeping).toEqual([])
  expect(deckOf(input({ sleepingText: '{"name":"x"}' })).sleeping).toEqual([])
})

test('the deck is byte for byte the format the Stream Deck reads', () => {
  const local = input().local
  const usage = {
    day: { from: '2026-10-27T23:00:00.000Z', tokens: { input: 10, output: 20, cache_read: 30, cache_write: 40 }, cost_usd: 0.5 },
    week: { from: '2026-10-25T23:00:00.000Z', tokens: { input: 100, output: 200, cache_read: 300, cache_write: 400 }, cost_usd: null },
    at: AT,
  }
  const withUsage = { ...local, 'sessions/s-orch': { ...local['sessions/s-orch']!, usage } }
  expect(deckText(deckOf(input({ local: withUsage })))).toBe(GOLDEN_DECK)
})

test('the text is one line of JSON', () => {
  const text = deckText(deckOf(input()))
  expect(text.endsWith('\n')).toBe(true)
  expect(text.trim().includes('\n')).toBe(false)
  expect(JSON.parse(text).version).toBe(DECK_VERSION)
})

// --- the usage ------------------------------------------------------------------------

function usage(input: number, cost: number | null, at = AT): DeckUsage {
  const period = (from: string) => ({ from, tokens: { input, output: 2 * input, cache_read: 3 * input, cache_write: 4 * input }, cost_usd: cost })
  return { day: period('2026-10-27T23:00:00.000Z'), week: period('2026-10-25T23:00:00.000Z'), at }
}

test('the deck is version 3 and names the basis of its costs', () => {
  const deck = deckOf(input())
  expect(DECK_VERSION).toBe(3)
  expect(deck.usage_basis).toEqual({ currency: 'USD', prices: 'api-list-equivalent', timezone: 'Europe/Paris' })
})

// Each session's row carries its own usage (supervision.ts, readOwnUsage): the deck reads it
// from there.
function withUsage(usages: Record<string, DeckUsage | null>): DeckInput['local'] {
  const local = { ...input().local }
  for (const [key, u] of Object.entries(usages)) local[key] = { ...local[key]!, usage: u }
  return local
}

test('every local session carries the usage its row does; a remote one and a row without usage carry null', () => {
  const deck = deckOf(input({ local: withUsage({ 'sessions/s-coord': usage(1, 0.5), 'sessions/s-orch': usage(10, 1), 'sessions/s-agent': usage(100, 2), 'sessions/s-loose': null }) }))
  expect(deck.coordinator?.usage).toEqual(usage(1, 0.5))
  expect(deck.orchestrators[0]!.usage).toEqual(usage(10, 1))
  expect(deck.orchestrators[0]!.agents[0]!.usage).toEqual(usage(100, 2))
  expect(deck.orchestrators[1]!.usage).toBeNull()
  expect(deck.unattached_agents[0]!.usage).toBeNull()
  expect(deckOf(input()).orchestrators[0]!.usage).toBeNull()
  const far = deckOf(input({ local: { 'sessions/s-far': row({ name: 'Orch: x', machine: 'mini', usage: usage(10, 1) }) } }))
  expect(far.orchestrators[0]!.usage).toBeNull()
})

test('a period a row read before the boundary is the new one, empty, until the session is read again', () => {
  const deck = deckOf(input({ now: Date.parse('2026-10-29T09:00:00Z'), local: withUsage({ 'sessions/s-orch': usage(10, 1) }) }))
  const read = deck.orchestrators[0]!.usage!
  expect(read.day).toEqual({ from: '2026-10-28T23:00:00.000Z', tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, cost_usd: 0 })
  expect(read.week).toEqual(usage(10, 1).week)
  expect(deck.usage_totals.day.tokens.input).toBe(0)
  expect(deck.usage_totals.week.tokens.input).toBe(10)
})

test('the totals sum every listed session, the coordinator included, from the deck\'s own periods', () => {
  const local = withUsage({
    'sessions/s-coord': usage(1, 0.5), 'sessions/s-orch': usage(10, 1),
    'sessions/s-agent': usage(100, 2), 'sessions/s-loose': usage(1000, 0.25),
  })
  const totals = deckOf(input({ local })).usage_totals
  expect(totals.day).toEqual({ from: '2026-10-27T23:00:00.000Z', tokens: { input: 1111, output: 2222, cache_read: 3333, cache_write: 4444 }, cost_usd: 3.75 })
  expect(totals.week.from).toBe('2026-10-25T23:00:00.000Z')
  expect(totals.at).toBe('2026-10-28T14:00:00.000Z')
})

test('a total costs null when one summed period does; no session at all is zero', () => {
  const totals = deckOf(input({ local: withUsage({ 'sessions/s-orch': usage(10, 1), 'sessions/s-agent': usage(100, null) }) })).usage_totals
  expect(totals.day.cost_usd).toBeNull()
  expect(totals.day.tokens.input).toBe(110)
  const none = deckOf(input()).usage_totals
  expect(none.day).toEqual({ from: '2026-10-27T23:00:00.000Z', tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, cost_usd: 0 })
})

test('a usage read again with the same sums is no news; new sums are', () => {
  const deck = deckOf(input({ local: withUsage({ 'sessions/s-orch': usage(10, 1) }) }))
  const restamped = deckOf(input({ now: NOW + 5000, local: withUsage({ 'sessions/s-orch': usage(10, 1, new Date(NOW + 5000).toISOString()) }) }))
  expect(deckIsNews(restamped, { deck, at: NOW }, NOW + 5000)).toBe(false)
  const grown = deckOf(input({ local: withUsage({ 'sessions/s-orch': usage(11, 1) }) }))
  expect(deckIsNews(grown, { deck, at: NOW }, NOW + 5000)).toBe(true)
})

test('only the usage stamps are stripped: an `at` anywhere else in the deck is news', () => {
  const deck = deckOf(input())
  // A round that carries an `at` of its own: the deck's type has none, the stripping must not care.
  const stampedRound = { ...deck.round, at: AT }
  const movedRound = { ...deck.round, at: new Date(NOW).toISOString() }
  const stamped: Deck = { ...deck, round: stampedRound }
  const moved: Deck = { ...deck, round: movedRound }
  expect(deckIsNews(moved, { deck: stamped, at: NOW }, NOW + 1000)).toBe(true)
  const restamped = { ...deck, usage_totals: { ...deck.usage_totals, at: new Date(NOW + 1000).toISOString() } }
  expect(deckIsNews(restamped, { deck, at: NOW }, NOW + 1000)).toBe(false)
})

// --- when it is news ------------------------------------------------------------------

test('a deck is news when nothing was written, when it changed, or when the last write is old', () => {
  const deck = deckOf(input())
  expect(deckIsNews(deck, null, NOW)).toBe(true)
  expect(deckIsNews(deck, { deck, at: NOW }, NOW + 1000)).toBe(false)
  const later = deckOf(input({ now: NOW + 5000 }))
  expect(deckIsNews(later, { deck, at: NOW }, NOW + 5000)).toBe(false)
  const changed = deckOf(input({ round: [] }))
  expect(deckIsNews(changed, { deck, at: NOW }, NOW + 1000)).toBe(true)
  expect(deckIsNews(deck, { deck, at: NOW }, NOW + DECK_REFRESH_MS)).toBe(true)
})

// --- the write ------------------------------------------------------------------------

const HOME = '/tmp/h'
const STATE = `${HOME}/.claude/claude-orchestrator`
const STORE = `${STATE}/store`
const DECK = `${STATE}/deck.json`

type Held = { release: () => void }

function fake(id = 's-orch') {
  const files = new Map<string, string>()
  const renames: string[] = []
  const reads: string[] = []
  const touched: string[] = []
  const logged: string[] = []
  const held: Held[] = []
  let hold = false
  const fresh = new Date().toISOString()
  files.set(`${STORE}/sessions/s-orch`, JSON.stringify(row({ updated_at: fresh })) + '\n')
  files.set(`${STORE}/sessions/s-agent`, JSON.stringify(row({ role: 'worker', name: 'Agent: one', pid: '502', tty: '/dev/ttys005', updated_at: fresh })) + '\n')
  files.set(`${STORE}/remote-rows/Orch_far`, JSON.stringify(remote({ updated_at: fresh })) + '\n')
  files.set(`${STATE}/chains/ttys003.jsonl`, chain('/dev/ttys005'))
  files.set(`${STATE}/round/x.json`, JSON.stringify({
    v: 2, id: 'q-s-orch-0', sender: { session: 's-orch', name: 'Orch: belt', role: 'orchestrator', machine: 'bench-mac' },
    subject: 'the schema', context: 'c', ask: 'Which one?', choices: [], recommended: null, why: null, blocks: 'the schema', status: 'open', at: AT, answer: null, seq: 1,
  }) + '\n')
  // An entry of the relay's old form, which the pane does not draw: not counted.
  files.set(`${STATE}/round/y.json`, JSON.stringify(entry({ session: 's-orch' })) + '\n')
  const dollar = hostOf({
    session: { id: async () => id },
    env: { get: async (name: string) => ({ HOME } as Record<string, string>)[name] },
    plugin: { root: '/plugins/orch-root' },
    fs: {
      read: async (p: string) => {
        touched.push(p)
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return text
      },
      write: async (p: string, text: string) => { files.set(p, text) },
      exists: async (p: string) => {
        touched.push(p)
        return files.has(p) || [...files.keys()].some(k => k.startsWith(`${p}/`))
      },
      list: async (dir: string) => {
        touched.push(`${dir}/`)
        const below = [...files.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1))
        if (below.length === 0) throw new Error(`ENOENT: ${dir}`)
        const dirs = [...new Set(below.filter(k => k.includes('/')).map(k => k.split('/')[0] ?? ''))]
        return [
          ...below.filter(k => !k.includes('/')).map(name => ({ name, kind: 'file' as const, size: 0, isLink: false, mtimeMs: 1 })),
          ...dirs.map(name => ({ name, kind: 'dir' as const, size: 0, isLink: false, mtimeMs: 1 })),
        ]
      },
      stat: async (p: string) => {
        touched.push(p)
        if (!files.has(p)) throw new Error(`ENOENT: ${p}`)
        return { kind: 'file' as const, size: new TextEncoder().encode(files.get(p)!).length, mtimeMs: 1 }
      },
    },
    process: {
      run: async (argv: readonly string[]): Promise<ProcessRunResult> => {
        const locked = lockRun(argv, files) ?? ownerRun(argv, files)
        const [verb, , a2 = '', a3 = '', a4 = '', a5, a6] = argv
        if (locked) return locked
        const log = logLineOf(argv)
        if (log !== null) {
          logged.push(log)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        // supervision.ts reads the host name once per module load: the same name as
        // remote-row.test.ts's, so the suite reads alike whichever file loads it first.
        if (argv[0] === 'hostname') return { exitCode: 0, stdout: 'bench-mac.local\n', stderr: '' }
        if (verb === 'mv' && files.has(a2)) {
          renames.push(a3)
          files.set(a3, files.get(a2)!)
          files.delete(a2)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'rm') {
          for (const p of argv.slice(2)) files.delete(p)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'ps') return { exitCode: 0, stdout: '501\n502\n', stderr: '' }
        if (verb === 'perl') {
          reads.push(a3)
          touched.push(a3)
          const answer = () => appended(files.get(a3) ?? '', Number(a4), Number(a5))
          if (!hold) return answer()
          return new Promise(done => held.push({ release: () => done(answer()) }))
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, files, renames, reads, touched, logged, held, holdReads: (on: boolean) => { hold = on } }
}

// The transcript reader's answer (usage.ts, appendedArgv), spelled over the fake's files:
// the complete lines of the window that may carry a usage, then the bytes they spanned.
let answerLines = Infinity
function appended(text: string, offset: number, length: number) {
  const bytes = new TextEncoder().encode(text).slice(offset, offset + length)
  const whole = bytes.lastIndexOf(10) + 1
  // As the reader does, an answer stops before what it may hold: here, the first lines past `answerLines`.
  let end = 0
  for (let n = 0; n < answerLines && end < whole; n++) end = bytes.indexOf(10, end) + 1
  const lines = new TextDecoder().decode(bytes.slice(0, end)).split('\n').filter(l => l.includes('"usage"') && l.includes('assistant'))
  return { exitCode: 0, stdout: lines.map(l => `${l}\n`).join('') + `\x1e${end}\n`, stderr: '' }
}

const PROJECT = `${HOME}/.claude/projects/-w-app`
const PRICES = JSON.stringify({ 'a-model': { input: 4, output: 20, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.2 } })
function said(id: string | null, input: number, model = 'a-model'): string {
  const message: Record<string, unknown> = { model, usage: { input_tokens: input, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
  if (id) message['id'] = id
  return JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message }) + '\n'
}

test('writeDeck writes deck.json in one rename, with the store, the remote rows and the round', async () => {
  const fx = fake()
  await writeDeck(fx.dollar)
  expect(fx.renames).toEqual([DECK])
  const deck: Deck = JSON.parse(fx.files.get(DECK)!)
  expect(deck.machine).toBe('bench-mac')
  expect(deck.orchestrators.map(o => o.name)).toEqual(['Orch: belt', 'Orch: far'])
  expect(deck.orchestrators[0]?.agents.map(a => a.name)).toEqual(['Agent: one'])
  expect(deck.round.open).toBe(1)
  expect([...fx.files.keys()].some(k => k.includes('.tmp-'))).toBe(false)
})

test('a session carries its turn, the later word of its shown file and of the host\'s record', async () => {
  const at = (minute: number) => `2026-10-28T14:0${minute}:00.000Z`
  const turnOf = async (kept: object | null, status: string, minute: number, sessionId = 's-orch') => {
    const fx = fake()
    if (kept) fx.files.set(`${STORE}/shown/s-orch`, JSON.stringify({ turn: kept }))
    fx.files.set(`${HOME}/.claude/sessions/501.json`, JSON.stringify({ sessionId, status, statusUpdatedAt: Date.parse(at(minute)) }))
    await writeDeck(fx.dollar)
    return parseDeck(fx.files.get(DECK)!)?.orchestrators[0]?.turn
  }
  const kept = { busy: true, since: at(3), asked: { at: at(3), text: 'Fix it' }, said: null }
  // A process killed in the middle of a turn, then resumed: the record says it rests.
  expect(await turnOf(kept, 'idle', 5)).toEqual({ ...kept, busy: false, since: at(5) })
  expect([await turnOf(kept, 'idle', 1), await turnOf(kept, 'busy', 5), await turnOf(kept, 'shell', 5), await turnOf(kept, 'idle', 5, 's-other')]).toEqual([kept, kept, kept, kept])
  expect(await turnOf(null, 'busy', 5)).toEqual({ busy: true, since: at(5), asked: null, said: null })
  expect(await turnOf(null, 'shell', 5)).toBeUndefined()
})

test('a request typed in a turn nothing was kept of leaves the host\'s record say whether the session works', async () => {
  const typed = async (status: string | null) => {
    const fx = fake()
    if (status) fx.files.set(`${HOME}/.claude/sessions/501.json`, JSON.stringify({ sessionId: 's-orch', status, statusUpdatedAt: Date.parse('2026-10-28T14:00:00.000Z') }))
    await hooksOn(capture<Host<Noun>>(registerTurns), 'prompt.submit').at(-1)!.handler(fx.dollar, { text: 'And also this', origin: { kind: 'composer' } } as never, async () => undefined)
    await writeDeck(fx.dollar)
    return parseDeck(fx.files.get(DECK)!)?.orchestrators[0]?.turn
  }
  const since = '2026-10-28T14:00:00.000Z'
  expect(await typed('busy')).toMatchObject({ busy: true, since, asked: { text: 'And also this' } })
  expect(await typed('idle')).toMatchObject({ busy: false, since })
  expect(await typed(null)).toBeUndefined()
})

test('a turn kept holds no prompt: the row an orchestrator left elsewhere is not left again, and a turn already running writes nothing', async () => {
  const hooks = capture<Host<Noun>>(registerTurns)
  const fx = fake()
  const ran: string[] = []
  const run = fx.dollar.process.run
  fx.dollar.process.run = (async (argv: readonly string[]) => { ran.push(String(argv[0])); return run(argv) }) as typeof run
  await hooksOn(hooks, 'prompt.submit').at(-1)!.handler(fx.dollar, { text: 'Fix it', origin: { kind: 'composer' } } as never, async () => undefined)
  await hooksOn(hooks, 'turn.complete').at(-1)!.handler(fx.dollar, { turnId: 't', answer: 'Done' } as never, async () => undefined)
  expect(ran).toEqual(['mv', 'mv'])
  await hooksOn(hooks, 'turn.start').at(-1)!.handler(fx.dollar, { turnId: 'a' } as never, async () => undefined)
  const started = fx.files.get(`${STORE}/shown/s-orch`)
  await new Promise(done => setTimeout(done, 5))
  await hooksOn(hooks, 'turn.start').at(-1)!.handler(fx.dollar, { turnId: 'b' } as never, async () => undefined)
  expect(fx.renames.filter(path => path.endsWith('/shown/s-orch'))).toHaveLength(3)
  expect(fx.files.get(`${STORE}/shown/s-orch`)).toBe(started)
})

test('a session\'s turn is kept from its events: what he asked, whether it works, and what it answered', async () => {
  const hooks = capture<Host<Noun>>(registerTurns)
  const fx = fake()
  const drive = async (event: 'prompt.submit' | 'turn.start' | 'turn.complete', e: object) => {
    await hooksOn(hooks, event).at(-1)!.handler(fx.dollar, e as never, async () => undefined)
    return JSON.parse(fx.files.get(`${STORE}/shown/s-orch`) ?? '{}').turn
  }
  expect(await drive('prompt.submit', { text: 'Fix the export\u0007', origin: { kind: 'composer' } })).toMatchObject({ busy: false, asked: { text: 'Fix the export' }, said: null })
  const started = await drive('turn.start', { turnId: 't1' })
  expect(started).toMatchObject({ busy: true, asked: { text: 'Fix the export' } })
  // Another session's word, a command typed alone and a subagent's turn change nothing.
  await drive('prompt.submit', { text: 'Status?', origin: { kind: 'peer' } })
  await drive('prompt.submit', { text: '/reload-plugins', origin: { kind: 'composer' } })
  expect(await drive('turn.complete', { turnId: 'x', agentId: 'a', answer: 'Found' })).toEqual(started)
  // A queued message's turn begins before the end of this one is told: the session still works.
  await drive('turn.start', { turnId: 't2' })
  expect(await drive('turn.complete', { turnId: 't1', answer: 'It is fixed.\r\n\r\nThe tests pass.' })).toMatchObject({ busy: true, since: started.since, said: { text: 'It is fixed.\n\nThe tests pass.' } })
  // He interrupts it: it rests, and its last answer stays.
  expect(await drive('turn.complete', { turnId: 't2', reason: 'aborted', answer: '' })).toMatchObject({ busy: false, asked: { text: 'Fix the export' }, said: { text: 'It is fixed.\n\nThe tests pass.' } })
})

test('a beat writes the deck a minute old or missing, and leaves a younger one', async () => {
  const fx = fake()
  let now = 1 + DECK_REFRESH_MS
  fx.dollar.clock.now = async () => now
  expect(await beatDeck(fx.dollar)).toBe(true)
  expect(fx.renames).toEqual([DECK])
  // The fake dates every file at 1 ms.
  now = DECK_REFRESH_MS
  expect(await beatDeck(fx.dollar)).toBe(false)
  expect(fx.renames).toEqual([DECK])
})

test('a session start arms one beat, a second start replacing it, and the beat writes with no turn under way', async () => {
  const start = hooksOn(capture<Host<Noun>>(registerBeat), 'session.start').at(-1)!.handler
  const fx = fake()
  const beats: { ms: number; run: () => void; cancelled: boolean }[] = []
  fx.dollar.clock.now = async () => 1 + DECK_REFRESH_MS
  fx.dollar.clock.every = (ms: number, run: () => void) => {
    const beat = { ms, run, cancelled: false }
    beats.push(beat)
    return { cancel: () => { beat.cancelled = true } }
  }
  await start(fx.dollar, { cwd: '/work' }, async () => undefined)
  await start(fx.dollar, { cwd: '/work' }, async () => undefined)
  expect(beats.map(({ ms, cancelled }) => [ms, cancelled])).toEqual([[DECK_BEAT_MS, true], [DECK_BEAT_MS, false]])
  expect(fx.renames).toEqual([])
  beats[1]!.run()
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(fx.renames).toEqual([DECK])
})

// A question asked with `ask` is its own object in the round, not a relay entry: the deck counts it
// all the same, open and urgent, and its stamp is the oldest start.
test('writeDeck counts the questions asked with ask in the round, open and urgent, whatever session asks', async () => {
  const fx = fake()
  const asked = {
    v: 2, id: 'q-s-orch-1', sender: { session: 's-orch', name: 'Orch: belt', role: 'orchestrator', machine: 'bench-mac' },
    subject: 'merge order', context: 'Two pull requests touch one file.', ask: 'Which merges first?',
    choices: [], recommended: null, why: null, blocks: 'phase 3', status: 'open', at: '2020-01-01T00:00:00.000Z', answer: null, seq: 1, urgent: true,
  }
  fx.files.set(`${STATE}/round/${asked.id}.json`, JSON.stringify(asked) + '\n')
  fx.files.set(`${STATE}/round/q-s-none-1.json`, JSON.stringify({ ...asked, id: 'q-s-none-1', at: AT, urgent: undefined, sender: { session: 's-none', name: 'A new one', role: 'none', machine: 'bench-mac' } }) + '\n')
  fx.files.set(`${STATE}/round/q-s-orch-2.json`, JSON.stringify({ ...asked, id: 'q-s-orch-2', status: 'answered' }) + '\n')
  await writeDeck(fx.dollar)
  const deck = JSON.parse(fx.files.get(DECK)!)
  expect([deck.round.open, deck.round.urgent, deck.round.oldest_since]).toEqual([3, 1, asked.at])
})

test('writeDeck leaves out a question asked with ask that his prompt in its asker\'s tab claimed', async () => {
  const fx = fake()
  const asked = {
    v: 2, id: 'q-s-orch-1', sender: { session: 's-orch', name: 'Orch: belt', role: 'orchestrator', machine: 'bench-mac' },
    subject: 'merge order', context: 'Two pull requests touch one file.', ask: 'Which merges first?',
    choices: [], recommended: null, why: null, blocks: 'phase 3', status: 'open', at: '2020-01-01T00:00:00.000Z', answer: null, seq: 1, urgent: true,
    claimed: { typed: 'A', at: '2020-01-01T00:01:00.000Z' },
  }
  fx.files.set(`${STATE}/round/${asked.id}.json`, JSON.stringify(asked) + '\n')
  await writeDeck(fx.dollar)
  const deck = JSON.parse(fx.files.get(DECK)!)
  expect([deck.round.open, deck.round.urgent]).toEqual([1, 0])
})

// A successor owns none of its predecessor's ci-watch files: the open pull requests its dispatch
// record holds (the row's `unattended.open`, read at its turn end) are listed beside the watched ones.
test('writeDeck lists the open pull requests of the orchestrator\'s record beside those its watches cover', async () => {
  const fx = fake()
  fx.files.set(`${STORE}/sessions/s-orch`, JSON.stringify(row({
    updated_at: new Date().toISOString(),
    unattended: { at: AT, line: null, prs: [], unread: [], open: ['acme/app#9', 'acme/web#2', 'acme/app#9', 'not a pull request'] },
  })) + '\n')
  fx.files.set(`${STATE}/ci-watch/acme_app-pr12.log`, '')
  fx.files.set(`${STATE}/ci-watch/acme_app-pr12.log.session`, 's-orch\n')
  await writeDeck(fx.dollar)
  const deck: Deck = JSON.parse(fx.files.get(DECK)!)
  expect(deck.orchestrators.find(o => o.name === 'Orch: belt')?.prs).toEqual(['acme/app#12', 'acme/app#9', 'acme/web#2'])
})

// A read is a call to the host, and a loaded machine answers each late: hundreds of them in one
// write passed the hook's bound (measured 2026-12-21).
test('writeDeck reads no watch\'s owner file and each round file once, however many orchestrators', async () => {
  const fx = fake()
  const fresh = new Date().toISOString()
  fx.files.set(`${STORE}/sessions/s-orch`, JSON.stringify(row({ updated_at: fresh })) + '\n')
  fx.files.set(`${STORE}/sessions/s-two`, JSON.stringify(row({ name: 'Orch: two', pid: '502', tty: '/dev/ttys007', updated_at: fresh })) + '\n')
  for (const [n, owner] of [[12, 's-orch'], [13, 's-two'], [14, 's-gone']] as const) {
    fx.files.set(`${STATE}/ci-watch/acme_app-pr${n}.log`, '')
    fx.files.set(`${STATE}/ci-watch/acme_app-pr${n}.log.session`, `${owner}\n`)
  }
  await writeDeck(fx.dollar)
  const deck: Deck = JSON.parse(fx.files.get(DECK)!)
  expect(deck.orchestrators.filter(o => o.machine !== 'far').map(o => [o.name, o.prs])).toEqual(expect.arrayContaining([['Orch: belt', ['acme/app#12']], ['Orch: two', ['acme/app#13']]]))
  expect(fx.touched.filter(p => p.endsWith('.session'))).toEqual([])
  expect(fx.touched.filter(p => p === `${STATE}/round/x.json`)).toHaveLength(1)
})

test('a search of the watch owners that fails is said in the log, and the deck is still written', async () => {
  const fx = fake()
  fx.files.set(`${STORE}/sessions/s-orch`, JSON.stringify(row({ updated_at: new Date().toISOString() })) + '\n')
  fx.files.set(`${STATE}/ci-watch/acme_app-pr12.log`, '')
  fx.files.set(`${STATE}/ci-watch/acme_app-pr12.log.session`, 's-orch\n')
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[]) => argv[0] === 'grep' ? { exitCode: 2, stdout: '', stderr: 'no' } : run(argv)
  await writeDeck(fx.dollar)
  expect(fx.files.has(DECK)).toBe(true)
  expect(fx.logged.filter(l => l.includes('the owner search of'))).toHaveLength(1)
})

test('writeDeck writes nothing when the deck is not news', async () => {
  const fx = fake()
  await writeDeck(fx.dollar)
  await writeDeck(fx.dollar)
  expect(fx.renames.length).toBeLessThanOrEqual(1)
})

test('writeDeck writes nothing over a deck another session already wrote, and the stamp\'s refresh is the machine\'s', async () => {
  // Every session computes the same view of the same store: a process that never wrote the deck
  // finds the file current and leaves it; one past DECK_REFRESH_MS is written again, by one of them.
  const fx = fake()
  await writeDeck(fx.dollar)
  const written = JSON.parse(fx.files.get(DECK)!)
  fx.renames.length = 0
  fx.files.set(DECK, JSON.stringify({ ...written, generated_at: new Date(Date.now() - 5_000).toISOString() }) + '\n')
  await writeDeck(fx.dollar)
  expect(fx.renames).toEqual([])
  fx.files.set(DECK, JSON.stringify({ ...written, generated_at: new Date(Date.now() - DECK_REFRESH_MS - 1_000).toISOString() }) + '\n')
  await writeDeck(fx.dollar)
  expect(fx.renames).toEqual([DECK])
  // A deck of another content, or a file that holds no deck, is written over.
  fx.renames.length = 0
  fx.files.set(DECK, JSON.stringify({ ...written, machine: 'elsewhere', generated_at: new Date().toISOString() }) + '\n')
  await writeDeck(fx.dollar)
  fx.files.set(DECK, 'half a deck')
  await writeDeck(fx.dollar)
  expect(fx.renames).toEqual([DECK, DECK])
})

test('writeDeck reads no transcript: the usage is each row\'s', async () => {
  const fx = fake()
  fx.files.set(`${PROJECT}/s-orch.jsonl`, said('m1', 100))
  const rowPath = `${STORE}/sessions/s-orch`
  const starts = periodStarts(Date.now())
  const current = { ...usage(7, 0.5), day: { ...usage(7, 0.5).day, from: new Date(starts.day).toISOString() }, week: { ...usage(7, 0.5).week, from: new Date(starts.week).toISOString() } }
  fx.files.set(rowPath, JSON.stringify({ ...JSON.parse(fx.files.get(rowPath)!), usage: current }) + '\n')
  await writeDeck(fx.dollar)
  expect(fx.reads).toEqual([])
  expect(fx.touched.some(p => p.startsWith(`${HOME}/.claude/projects`))).toBe(false)
  const deck = JSON.parse(fx.files.get(DECK)!)
  expect(deck.orchestrators[0]!.usage.day.tokens.input).toBe(7)
  expect(deck.orchestrators[0]!.agents[0]!.usage).toBeNull()
})

// Each test runs as its own session: the book is module memory, kept across reads as it is
// across a session's turns, and a session books its own transcripts alone.
function solo(name: string) {
  const fx = fake(name)
  fx.files.set(`${STORE}/sessions/${name}`, JSON.stringify(row({ role: 'worker', name: `Agent: ${name}`, pid: '502', tty: null, updated_at: new Date().toISOString() })) + '\n')
  fx.files.set(`${STATE}/routing/prices.json`, PRICES)
  const mine = () => JSON.parse(fx.files.get(DECK)!).unattached_agents.find((a: { key: string }) => a.key === `sessions/${name}`)
  const ownRow = () => JSON.parse(fx.files.get(`${STORE}/sessions/${name}`)!)
  return { fx, mine, ownRow }
}

test('the read books the session\'s own transcript and its subagents\', into its row and the deck', async () => {
  const { fx, mine, ownRow } = solo('s-u1')
  fx.files.set(`${PROJECT}/s-u1.jsonl`, said('m1', 100) + said('m1', 100) + JSON.stringify({ type: 'user' }) + '\n')
  fx.files.set(`${PROJECT}/s-u1/subagents/agent-1.jsonl`, said('m2', 1000))
  await refreshUsage(fx.dollar)
  expect(ownRow().usage.day.tokens).toEqual({ input: 1100, output: 0, cache_read: 0, cache_write: 0 })
  const deck = JSON.parse(fx.files.get(DECK)!)
  expect(deck.version).toBe(3)
  expect(mine().usage.day.tokens).toEqual({ input: 1100, output: 0, cache_read: 0, cache_write: 0 })
  expect(Math.abs(mine().usage.week.cost_usd - 1100 * 4 / 1e6) < 1e-12).toBe(true)
  expect(deck.orchestrators[0]!.usage).toBeNull()
  expect(deck.orchestrators[1]!.usage).toBeNull()
  expect(deck.usage_totals.day.tokens.input).toBe(1100)
})

test('a session of no role, or an auditor, in a named tab reads its usage as the deck lists it: its row, the deck and the totals carry it', async () => {
  for (const [id, over] of [['s-free', { role: null, name: 'Port statistics' }], ['s-audit', { role: 'auditor', name: 'Audit: belt' }]] as const) {
    const { fx, mine, ownRow } = solo(id)
    fx.files.set(`${STORE}/sessions/${id}`, JSON.stringify(row({ ...over, pid: '502', tty: '/dev/ttys013', updated_at: new Date().toISOString() })) + '\n')
    fx.files.set(`${PROJECT}/${id}.jsonl`, said('m1', 100))
    fx.files.set(`${PROJECT}/${id}/subagents/agent-1.jsonl`, said('m2', 1000))
    await refreshUsage(fx.dollar)
    expect(ownRow().usage.day.tokens.input).toBe(1100)
    expect(mine().usage.day.tokens.input).toBe(1100)
    expect(JSON.parse(fx.files.get(DECK)!).usage_totals.day.tokens.input).toBe(1100)
  }
})

test('a session of no role the deck does not list, with no name or no tab, reads nothing: no transcript, no prices, no row written', async () => {
  for (const [id, over] of [['s-bare', { name: null, tty: null }], ['s-untabbed', { name: 'No tab', tty: null }], ['s-unnamed', { name: null, tty: '/dev/ttys015' }]] as const) {
    const { fx, ownRow } = solo(id)
    fx.files.set(`${STORE}/sessions/${id}`, JSON.stringify(row({ role: null, pid: '502', ...over, updated_at: new Date().toISOString() })) + '\n')
    fx.files.set(`${PROJECT}/${id}.jsonl`, said('m1', 100))
    await refreshUsage(fx.dollar)
    expect(fx.reads).toEqual([])
    expect(fx.touched.filter(p => p.startsWith(`${HOME}/.claude/projects`) || p.endsWith('/prices.json'))).toEqual([])
    expect(fx.renames).toEqual([])
    expect(ownRow().usage).toBeUndefined()
  }
})

test('the read writes the usage into the row through one rename, no temporary file left', async () => {
  const { fx, ownRow } = solo('s-u9')
  fx.files.set(`${PROJECT}/s-u9.jsonl`, said('m1', 100))
  await refreshUsage(fx.dollar)
  expect(ownRow().usage.day.tokens.input).toBe(100)
  expect(fx.renames).toContain(`${STORE}/sessions/s-u9`)
  expect([...fx.files.keys()].some(k => k.includes('.tmp-'))).toBe(false)
})

test('a process never opens another session\'s transcript', async () => {
  const { fx, ownRow } = solo('s-u6')
  fx.files.set(`${PROJECT}/s-u6.jsonl`, said('m1', 10))
  fx.files.set(`${PROJECT}/s-orch.jsonl`, said('o1', 500))
  fx.files.set(`${PROJECT}/s-orch/subagents/agent-1.jsonl`, said('o2', 500))
  fx.files.set(`${PROJECT}/s-agent.jsonl`, said('a1', 500))
  await refreshUsage(fx.dollar)
  await refreshUsage(fx.dollar)
  expect(ownRow().usage.day.tokens.input).toBe(10)
  const opened = fx.touched.filter(p => p.startsWith(`${PROJECT}/`))
  expect(opened.length > 0).toBe(true)
  expect(opened.every(p => p.startsWith(`${PROJECT}/s-u6.jsonl`) || p.startsWith(`${PROJECT}/s-u6/`))).toBe(true)
})

test('a hook returns without waiting for the read; the read then writes the row and the deck', async () => {
  const { fx, mine, ownRow } = solo('s-u7')
  fx.files.set(`${PROJECT}/s-u7.jsonl`, said('m1', 42))
  fx.files.set(`${STORE}/waits/s-u7`, JSON.stringify({ waiting: 'operator', blocks: 'x', waiting_since: AT, relayed: null, name: 'Agent: s-u7', pid: '502' }) + '\n')
  const start = hooksOn(capture<Host<Noun>>(register), 'turn.start')[0]!
  fx.holdReads(true)
  const e = {}
  let passed: unknown = null
  const answer = await start.handler(fx.dollar, e, async x => { passed = x; return x })
  expect(passed).toBe(e)
  expect(answer).toBe(e)
  expect(fx.held.length).toBe(1)
  expect(ownRow().usage).toBeUndefined()
  expect(mine().usage).toBeNull()
  expect(mine().waiting).toBeNull()
  const reading = refreshUsage(fx.dollar)
  fx.held[0]!.release()
  await reading
  expect(ownRow().usage.day.tokens.input).toBe(42)
  expect(mine().usage.day.tokens.input).toBe(42)
})

test('the read takes only what was appended since, and a rewritten transcript from the start', async () => {
  const { fx, mine } = solo('s-u2')
  const main = `${PROJECT}/s-u2.jsonl`
  // A partial last line is left for the next read, not lost.
  fx.files.set(main, said('m1', 10) + said('m2', 20).slice(0, 30))
  await refreshUsage(fx.dollar)
  expect(mine().usage.day.tokens.input).toBe(10)
  fx.files.set(main, said('m1', 10) + said('m2', 20))
  fx.reads.length = 0
  await refreshUsage(fx.dollar)
  expect(fx.reads).toEqual([main])
  expect(mine().usage.day.tokens.input).toBe(30)
  await refreshUsage(fx.dollar)
  expect(fx.reads).toEqual([main])
  fx.files.set(main, said('m3', 5))
  await refreshUsage(fx.dollar)
  expect(mine().usage.day.tokens.input).toBe(5)
})

test('a transcript longer than one answer is read on from where the answer stopped, whole in one pass, and never again', async () => {
  const { fx, mine } = solo('s-u9')
  const main = `${PROJECT}/s-u9.jsonl`
  fx.files.set(main, said('m1', 10) + said('m2', 20) + said('m3', 30))
  answerLines = 1
  try { await refreshUsage(fx.dollar) } finally { answerLines = Infinity }
  expect(mine().usage.day.tokens.input).toBe(60)
  expect(fx.reads).toEqual([main, main, main])
  await refreshUsage(fx.dollar)
  expect(fx.reads.length).toBe(3)
})

test('a subagent transcript gone is forgotten with what it gave', async () => {
  const { fx, mine } = solo('s-u4')
  fx.files.set(`${PROJECT}/s-u4.jsonl`, said('m1', 10))
  fx.files.set(`${PROJECT}/s-u4/subagents/agent-1.jsonl`, said('m2', 1000))
  await refreshUsage(fx.dollar)
  expect(mine().usage.day.tokens.input).toBe(1010)
  fx.files.delete(`${PROJECT}/s-u4/subagents/agent-1.jsonl`)
  await refreshUsage(fx.dollar)
  expect(mine().usage.day.tokens.input).toBe(10)
})

test('a model without a price leaves the period\'s cost null and counts its tokens', async () => {
  const { fx, mine } = solo('s-u3')
  fx.files.set(`${PROJECT}/s-u3.jsonl`, said('m1', 100) + said(null, 7, 'c-model'))
  await refreshUsage(fx.dollar)
  const deck = JSON.parse(fx.files.get(DECK)!)
  expect(mine().usage.day.cost_usd).toBeNull()
  expect(mine().usage.day.tokens.input).toBe(107)
  expect(deck.usage_totals.day.cost_usd).toBeNull()
})

test('a main transcript gone is usage null, its book dropped, said once', async () => {
  const { fx, ownRow } = solo('s-u8')
  const main = `${PROJECT}/s-u8.jsonl`
  fx.files.set(main, said('m1', 10))
  fx.files.set(`${PROJECT}/other.jsonl`, '')
  await refreshUsage(fx.dollar)
  expect(ownRow().usage.day.tokens.input).toBe(10)
  // Gone between the search and the read: the cached path no longer answers.
  const stat = fx.dollar.fs.stat
  fx.dollar.fs.stat = async (p: string) => { if (p === main) throw new Error('EACCES'); return stat(p) }
  await refreshUsage(fx.dollar)
  await refreshUsage(fx.dollar)
  expect(ownRow().usage).toBeNull()
  expect(fx.logged.filter(l => l.includes(`the transcript ${main} cannot be read`)).length).toBe(1)
  // Readable again: booked from its first byte, nothing of the old book left over.
  fx.dollar.fs.stat = stat
  fx.files.set(main, said('m3', 4) + said('m4', 2))
  await refreshUsage(fx.dollar)
  expect(ownRow().usage.day.tokens.input).toBe(6)
})

test('a transcript not found is said once, and no later read searches for it again', async () => {
  const { fx, ownRow } = solo('s-u9')
  fx.files.set(`${PROJECT}/other.jsonl`, '')
  await refreshUsage(fx.dollar)
  const searched = fx.touched.filter(p => p === `${HOME}/.claude/projects/`).length
  await refreshUsage(fx.dollar)
  await refreshUsage(fx.dollar)
  expect(ownRow().usage).toBeUndefined()
  expect(searched).toBe(1)
  expect(fx.touched.filter(p => p === `${HOME}/.claude/projects/`).length).toBe(1)
  expect(fx.logged.filter(l => l.includes('no transcript found for session s-u9')).length).toBe(1)
})

test('a transcript written after the first miss is found by a read a minute later, not before', async () => {
  const { fx, ownRow } = solo('s-u12')
  fx.files.set(`${PROJECT}/other.jsonl`, '')
  let at = Date.now()
  const clock = () => at
  await refreshUsage(fx.dollar, clock)
  fx.files.set(`${PROJECT}/s-u12.jsonl`, said('m1', 10))
  at += TRANSCRIPT_RETRY_MS - 1000
  await refreshUsage(fx.dollar, clock)
  expect(ownRow().usage).toBeUndefined()
  at += 1000
  await refreshUsage(fx.dollar, clock)
  expect(ownRow().usage.day.tokens.input).toBe(10)
  expect(fx.logged.filter(l => l.includes('no transcript found for session s-u12')).length).toBe(1)
})

test('prices missing or no JSON are said once per text the file holds', async () => {
  const { fx } = solo('s-u10')
  fx.files.set(`${PROJECT}/s-u10.jsonl`, said('m1', 10))
  const prices = `${STATE}/routing/prices.json`
  await refreshUsage(fx.dollar)
  fx.files.delete(prices)
  await refreshUsage(fx.dollar)
  await refreshUsage(fx.dollar)
  expect(fx.logged.filter(l => l.includes(`no ${prices}`)).length).toBe(1)
  fx.files.set(prices, '{ s-u10')
  await refreshUsage(fx.dollar)
  await refreshUsage(fx.dollar)
  fx.files.set(prices, '{ s-u10 again')
  await refreshUsage(fx.dollar)
  expect(fx.logged.filter(l => l.includes(`${prices} is no JSON object`)).length).toBe(2)
})

test('malformed transcript lines are said once per change of their count', async () => {
  const { fx, ownRow } = solo('s-u11')
  const main = `${PROJECT}/s-u11.jsonl`
  const broken = '{"type":"assistant","message":{"usage":\n'
  fx.files.set(main, said('m1', 10) + broken)
  await refreshUsage(fx.dollar)
  fx.files.set(main, said('m1', 10) + broken + said('m2', 1))
  await refreshUsage(fx.dollar)
  fx.files.set(main, said('m1', 10) + broken + said('m2', 1) + broken)
  await refreshUsage(fx.dollar)
  expect(ownRow().usage.day.tokens.input).toBe(11)
  const said_ = fx.logged.filter(l => l.includes('malformed lines dropped from the transcripts of session s-u11'))
  expect(said_.length).toBe(2)
  expect(said_[0]?.includes('deck: 1 malformed')).toBe(true)
  expect(said_[1]?.includes('deck: 2 malformed')).toBe(true)
})
