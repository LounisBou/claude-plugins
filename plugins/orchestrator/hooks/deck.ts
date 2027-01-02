// hooks/deck.ts
// The machine's supervision as one file a program outside the host reads: D3vDeck, the
// Stream Deck plugin, draws its keys from it. The store, the remote rows and the round stay
// the module's own and change shape with it; this file is the one contract, versioned, so a
// reader never parses the module's internals. Written whole and renamed into place by the
// supervision (supervision.ts, writeDeck) on every change the pane would show, and at least
// once per DECK_REFRESH_MS so a reader can tell a live file from a frozen one. Pure on
// purpose, like round.ts: the handler holds the $ and passes its reads in here. The format and
// its parser are core's (core/deck.ts), read there by every reader.
import { DECK_VERSION, type Deck, type DeckAgent, type DeckContext, type DeckOrchestrator, type DeckPeriod, type DeckSession, type DeckSleeping, type DeckUsage } from '../core/deck.ts'
import { tripGate } from '../core/orchestration.ts'
import { chainOwnerTty } from './relay.ts'
import type { Waiting } from './for-you-pane.ts'
import type { RemoteRow } from './remote-row.ts'
import type { RemoteSession } from './remote-session.ts'
import type { RoundEntry } from './round.ts'
import type { SessionRow } from './supervision.ts'
import { periodStarts, USAGE_TIMEZONE } from './usage.ts'

export { DECK_FILE, DECK_VERSION, type Deck, type DeckUsage } from '../core/deck.ts'

// A file unchanged but for its stamp is written again after this long: the reader's
// freshness proof. Shorter than its own stale bound (D3vDeck greys the keys past 3 minutes).
export const DECK_REFRESH_MS = 60 * 1000

export type DeckInput = {
  machine: string
  now: number
  local: Record<string, SessionRow>
  remote: readonly RemoteRow[]
  sessions?: readonly RemoteSession[]   // those of no role on the other machines
  round: readonly RoundEntry[]
  waiting?: readonly Waiting[]          // what the supervision's tabs list as waiting on the operator
  chains: readonly { name: string; mtimeMs: number; text: string }[]
  prs: ReadonlyMap<string, string[]>    // store key of a local orchestrator → its pull requests in flight
  sleepingText: string
}

// Whether the deck lists a local row: a coordinator, an orchestrator or a worker always; a
// session of no role, or an auditor, in a named tab of this machine, since the operator watches
// every session he can go to, whoever launched it. The one condition the deck and the read of
// a session's own usage share (supervision.ts, readOwnUsage): what is listed is read.
export const deckLists = (row: SessionRow): boolean => (row.role !== null && row.role !== 'auditor') || (Boolean(row.name) && Boolean(row.tty) && !row.machine)

// The deck the inputs describe. Orchestrators come sorted by name, a remote one after a
// local one of the same name never (the local row wins, as in the pane); a worker follows the
// chain that launched it to the orchestrator measured on that chain's tty. A session of no
// role, or an auditor, stands with the unattached agents even when a chain names it.
export function deckOf(input: DeckInput): Deck {
  const urgentOf = new Map<string, boolean>()
  for (const entry of input.round) if (entry.status === 'open' && entry.urgent) urgentOf.set(entry.session, true)
  const starts = periodStarts(input.now)
  const session = (key: string, row: SessionRow): DeckSession => ({
    key,
    name: row.name ?? 'unnamed',
    tty: row.machine ? null : row.tty ?? null,
    tmux: row.machine ? null : row.tmux ?? null,
    repo: row.repo ?? null,
    context: contextOf(row),
    waiting: row.waiting === 'operator' || row.waiting === 'done'
      ? { kind: row.waiting, blocks: row.blocks ?? null, since: row.waiting_since ?? null, urgent: urgentOf.get(sessionIdOf(key)) ?? false }
      : null,
    updated_at: row.updated_at,
    usage: row.machine ? null : rowUsageOf(row.usage, starts),
    ...(row.turn ? { turn: row.turn } : {}),
  })

  const entries = Object.entries(input.local)
  const coordinatorRow = entries
    .filter(([, row]) => row.role === 'coordinator')
    .sort(([, a], [, b]) => b.updated_at.localeCompare(a.updated_at))[0]
  const orchestrators: DeckOrchestrator[] = entries
    .filter(([, row]) => row.role === 'orchestrator')
    .map(([key, row]) => ({ ...session(key, row), machine: null, prs: input.prs.get(key) ?? [], agents: [] as DeckAgent[] }))
  const localNames = new Set(orchestrators.map(o => o.name))
  for (const row of input.remote) {
    if (localNames.has(row.name)) continue
    orchestrators.push({
      key: `remote/${row.name}`, name: row.name, tty: null, tmux: null, repo: row.repo, context: contextOf(row),
      waiting: row.waiting ? { kind: row.waiting, blocks: row.blocks, since: row.waiting_since, urgent: false } : null,
      updated_at: row.updated_at, usage: null, machine: row.machine, prs: [...row.prs], agents: [],
    })
  }
  orchestrators.sort((a, b) => a.name.localeCompare(b.name))

  const byTty = new Map<string, DeckOrchestrator>()
  for (const o of orchestrators) {
    if (!o.tty) continue
    const held = byTty.get(o.tty)
    if (!held || o.updated_at > held.updated_at) byTty.set(o.tty, o)
  }
  const unattached: DeckAgent[] = []
  for (const [key, row] of entries.filter(([, row]) => row.role !== 'coordinator' && row.role !== 'orchestrator' && deckLists(row)).sort(([, a], [, b]) => (a.name ?? '').localeCompare(b.name ?? ''))) {
    // Only a worker follows its chain: a session of no role, or an auditor, is one the operator
    // talks to himself, so it stands on its own whoever launched it.
    const owner = row.role === 'worker' && row.tty ? chainOwnerTty(input.chains, row.tty, owner => byTty.has(owner)) : null
    const orchestrator = owner ? byTty.get(owner) : undefined
    ;(orchestrator ? orchestrator.agents : unattached).push(session(key, row))
  }
  // One of no role on another machine, the operator's to talk to there: its machine says where.
  for (const one of input.sessions ?? []) {
    unattached.push({
      key: `remote/${one.machine}/${one.id}`, name: one.name, tty: null, tmux: null, machine: one.machine, repo: one.repo,
      context: contextOf(one), updated_at: one.updated_at, usage: null,
      waiting: one.waiting === 'operator' || one.waiting === 'done' ? { kind: one.waiting, blocks: one.blocks ?? null, since: one.waiting_since ?? null, urgent: false } : null,
      ...(one.turn ? { turn: one.turn } : {}),
    })
  }

  const open = input.round.filter(entry => entry.status === 'open' && entry.kind === 'operator')
  const coordinator = coordinatorRow ? session(coordinatorRow[0], coordinatorRow[1]) : null
  const listed = [
    ...(coordinator ? [coordinator] : []),
    ...orchestrators.flatMap(o => [o, ...o.agents]),
    ...unattached,
  ]
  return {
    version: DECK_VERSION,
    generated_at: new Date(input.now).toISOString(),
    machine: input.machine,
    coordinator,
    orchestrators,
    unattached_agents: unattached,
    sleeping: sleepingOf(input.sleepingText),
    round: {
      open: open.length,
      urgent: open.filter(entry => entry.urgent).length,
      oldest_since: open.map(entry => entry.since).sort()[0] ?? null,
    },
    ...(input.waiting === undefined ? {} : {
      // A build's state is the pane's alone: its rows to rule on reach him as the session's question.
      for_you: input.waiting.flatMap(one => (one.kind === 'build' || one.answered ? [] : [{
        kind: one.kind, what: one.what, detail: one.detail ?? one.asks ?? null, blocks: one.blocks, since: one.since,
        tab: one.tab, machine: one.machine, url: one.link?.href ?? null, answerable: one.answerable === true,
      }])),
    }),
    usage_totals: totalsOf(listed.map(s => s.usage), starts, input.now),
    usage_basis: { currency: 'USD', prices: 'api-list-equivalent', timezone: USAGE_TIMEZONE },
  }
}

// A session's usage as its row carries it (supervision.ts, readOwnUsage: each session reads
// its own). A period that started before the deck's own was read before the boundary passed:
// the session has not been read since, so nothing it did in the new period is counted yet,
// and the period is the new one, empty, until its next read.
function rowUsageOf(usage: DeckUsage | null | undefined, starts: { day: number; week: number }): DeckUsage | null {
  if (!usage || typeof usage !== 'object' || !usage.day || !usage.week) return null
  const current = (period: DeckPeriod, from: number): DeckPeriod => Date.parse(period.from) >= from ? period
    : { from: new Date(from).toISOString(), tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, cost_usd: 0 }
  return { day: current(usage.day, starts.day), week: current(usage.week, starts.week), at: usage.at }
}

// The listed sessions' usage summed, a session with none left out; a period's cost is null
// when any summed one's is. The periods start where the deck's `now` puts them.
function totalsOf(usages: readonly (DeckUsage | null)[], starts: { day: number; week: number }, now: number): DeckUsage {
  const total = (from: number, pick: (u: DeckUsage) => DeckPeriod): DeckPeriod => {
    const period: DeckPeriod = { from: new Date(from).toISOString(), tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, cost_usd: 0 }
    for (const usage of usages) {
      if (!usage) continue
      const p = pick(usage)
      period.tokens.input += p.tokens.input
      period.tokens.output += p.tokens.output
      period.tokens.cache_read += p.tokens.cache_read
      period.tokens.cache_write += p.tokens.cache_write
      period.cost_usd = period.cost_usd === null || p.cost_usd === null ? null : period.cost_usd + p.cost_usd
    }
    return period
  }
  return { day: total(starts.day, u => u.day), week: total(starts.week, u => u.week), at: new Date(now).toISOString() }
}

// The text the file holds: what a reader parses, one line.
export function deckText(deck: Deck): string {
  return JSON.stringify(deck) + '\n'
}

// Whether the deck is worth a write: its content changed, or the last write is old enough
// that the stamp alone must move. `last` is what was written last, null when nothing was.
// The usage stamps (the `at` of a session's usage and of the totals) move on every read, like
// generated_at: neither is news, the sums they stamp are. Stripped by their path alone, so a
// key of the same name anywhere else still counts.
export function deckIsNews(deck: Deck, last: { deck: Deck; at: number } | null, now: number): boolean {
  if (!last) return true
  if (now - last.at >= DECK_REFRESH_MS) return true
  const unstamped = (key: string, value: unknown) =>
    (key === 'usage' || key === 'usage_totals') && value && typeof value === 'object' ? { ...value, at: '' } : value
  const content = (d: Deck) => JSON.stringify({ ...d, generated_at: '' }, unstamped)
  return content(deck) !== content(last.deck)
}

function contextOf(row: { context_percent: number; context_tokens: number; window: number }): DeckContext {
  return {
    percent: row.context_percent,
    tokens: row.context_tokens,
    window: row.window,
    past_gate: tripGate(row.context_percent, row.context_tokens, row.window).tripped,
  }
}

// A store key `sessions/<sanitised id>` back to the id a round entry names; ids are
// host-generated and already in the sanitiser's alphabet, so the two agree.
function sessionIdOf(key: string): string {
  return key.startsWith('sessions/') ? key.slice('sessions/'.length) : key
}

// coordinator.sh's sleeping.json: an array of {"name","brief","dir","model","effort","slept",
// "prs","checkouts"}. Anything else is no sleeper, never a failure.
function sleepingOf(text: string): DeckSleeping[] {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((s: unknown) => {
      if (!s || typeof s !== 'object') return []
      const { name, slept, dir, prs } = s as Record<string, unknown>
      if (typeof name !== 'string') return []
      return [{
        name,
        since: typeof slept === 'string' ? slept : null,
        dir: typeof dir === 'string' ? dir : null,
        prs: Array.isArray(prs) ? prs.filter((p: unknown): p is string => typeof p === 'string') : [],
      }]
    })
  } catch {
    return []
  }
}
