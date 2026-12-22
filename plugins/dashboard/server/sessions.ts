// The « Sessions » tab: every session the orchestrator's deck lists, with what its row in the store, its
// host's record and its dispatch record add, in the panel's order and by its rules (supervision.ts,
// agents-fold.ts in the orchestrator).
import { join } from 'node:path'
import type { Deck, DeckSession } from '../core/deck.ts'
import { currentRole } from '../core/names.ts'
import { unattendedPaneLines, type Unattended as Read } from '../core/pr-ledger.ts'
import { planOfConfig } from '../core/quota.ts'
import { tripGate } from '../core/orchestration.ts'
import { todoFile } from '../core/todo-format.ts'
import { filled, isFields, list, objectOf, oneLine, type Fields } from './fields.ts'
import type { Files } from './files.ts'
import type { Awaits, Session, Still, Unattended, Wait, Worker } from './model.ts'
import type { OwnedRecord } from './records.ts'

const STORE = 'store'
const REMOTE = 'remote/'
const ACCOUNTS: Readonly<Record<string, string>> = { plan1: 'plan 1', plan2: 'plan 2' }
const TONES: readonly Worker['tone'][] = ['waiting', 'busy', 'done', 'idle']

/** A session with the parts of its row the other tabs read: its prose questions, its pull requests. */
export interface Live extends Session {
  readonly id: string
  readonly prose: readonly { readonly at: string; readonly text: string }[]
  readonly prs: readonly Read[]
}

/** The name of a store file for a session of another machine. */
const remoteFile = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, '_')

const awaitsOf = (raw: unknown): Awaits | null => {
  const since = isFields(raw) ? filled(raw['since']) : null
  return !isFields(raw) || since === null ? null : { since, on: filled(raw['on']), until: filled(raw['until']) }
}
const proseOf = (raw: unknown): Live['prose'] => list(raw).flatMap(one => {
  const [at, text] = isFields(one) ? [filled(one['at']), filled(one['text'])] : [null, null]
  return at === null || text === null ? [] : [{ at, text }]
})
const isRead = (raw: unknown): raw is Read => isFields(raw) && typeof raw['repo'] === 'string' && typeof raw['pr'] === 'number'

/** The figures of a session, null before its first measure. */
const contextOf = ({ context, updated_at: at }: DeckSession): Session['context'] => (at === '' ? null
  : { percent: context.percent, past: context.past_gate || tripGate(context.percent, context.tokens, context.window).tripped, at })
const waitOf = ({ waiting }: Pick<DeckSession, 'waiting'>): Wait | null => (waiting === null ? null : { kind: waiting.kind, since: waiting.since, blocks: waiting.blocks })

interface Host { readonly status: 'idle' | 'busy' | null; readonly since: string | null }

/** What a session's host says of it, from the record it keeps under its configuration directory; undefined when it names another session. */
function hostOf(files: Files, row: Fields, id: string): Host | undefined {
  const [config, pid] = [filled(row['config']), filled(row['pid'])]
  const read = config === null || pid === null || !/^\d+$/.test(pid) ? null : files.parsed(join(config, 'sessions', `${pid}.json`), objectOf) ?? null
  if (read?.['sessionId'] !== id) return undefined
  const [status, at] = [read['status'], read['statusUpdatedAt']]
  return { status: status === 'idle' || status === 'busy' ? status : null, since: typeof at === 'number' ? new Date(at).toISOString() : null }
}

/** The last open row of an orchestration's records that names the worker. */
function workOf(records: readonly OwnedRecord[], owner: string, worker: string): string | null {
  const row = records.filter(one => one.owner === todoFile(owner)).flatMap(one => one.rows).filter(one => one['state'] === 'open' && one['agent'] === worker).at(-1)
  return row === undefined ? null : `${String(row['id'])} ${filled(row['label']) ?? ''}`.trim()
}

const unattendedOf = (prs: readonly Read[], unread: readonly string[]): Unattended[] => unattendedPaneLines(prs, unread, iso => iso ?? '')
  .map(line => ({ anomaly: line.anomaly, label: line.label, text: line.text, on: line.on ?? null, since: line.time || null }))

export function sessionsOf(files: Files, root: string, deck: Deck, records: readonly OwnedRecord[], home: string): Live[] {
  const store = (path: string): Fields => files.parsed(join(root, STORE, path), objectOf) ?? {}

  /** One agent of this machine: its line under its orchestrator, and its own entry while it waits on the operator. */
  const local = (session: DeckSession, role: Session['role'], agents: readonly DeckSession[]): { live: Live; host: Host | undefined; awaits: Awaits | null; delivered: string | null } => {
    const id = session.key.slice(session.key.indexOf('/') + 1)
    const [row, wait, shown] = [store(`sessions/${id}`), store(`waits/${id}`), store(`shown/${id}`)]
    const read = isFields(row['unattended']) ? row['unattended'] : {}
    const prs = list(read['prs']).filter(isRead)
    const under = agents.map(agent => ({ agent, ...local(agent, 'worker', []) }))
    const config = filled(row['config'])
    const awaits = awaitsOf(shown['awaits'])
    const kind = filled(wait['waiting'])
    const still: Still[] = [{ who: session.name, wait: waitOf(session), awaits }, ...under.map(one => ({ who: one.live.name, wait: one.live.wait, awaits: one.awaits }))]
      .filter(one => one.wait !== null || one.awaits?.on)
    const stands = role === 'orchestrator' && awaits !== null && session.waiting?.kind !== 'done' && !under.some(one => one.host?.status === 'busy')
    return {
      host: hostOf(files, row, id), awaits,
      delivered: kind !== null && kind !== 'operator' && kind !== 'done' ? kind : null,
      live: {
        id, key: session.key, name: session.name, role, machine: null, fast: shown['fast'] === true,
        account: config === null ? null : ACCOUNTS[planOfConfig(config, home)] ?? null,
        agents: agents.length, context: contextOf(session), wait: waitOf(session),
        still: stands ? (still.length > 0 ? still : [{ who: '', wait: null, awaits }]) : null,
        unattended: unattendedOf(prs, list(read['unread']).filter(one => typeof one === 'string')),
        workers: under.map(({ live, host, delivered }): Worker => {
          const since = host?.since ?? null
          const detail = workOf(records, session.name, live.name)
          const { name, wait: held } = live
          if (held?.kind === 'operator') return { name, tone: 'waiting', said: 'waiting for you', since: held.since, detail: held.blocks ?? 'unsaid' }
          if (host?.status === 'busy') return { name, tone: 'busy', said: 'busy', since, detail }
          if (held !== null) return { name, tone: 'done', said: held.kind, since: held.since, detail }
          return { name, tone: delivered === 'delivered' ? 'done' : 'idle', said: delivered ?? host?.status ?? 'status unknown', since, detail }
        }).sort((a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone)),
        prose: proseOf(shown['prose']), prs,
      },
    }
  }

  const remote = (session: DeckSession, machine: string): Live[] => {
    const file = remoteFile(session.name)
    const [row, shown, crew] = [store(`remote-rows/${file}`), store(`remote-shown/${file}`), store(`remote-workers/${file}`)]
    const read = list(crew['workers']).filter(isFields).flatMap(one => {
      const name = filled(one['name'])
      const held = isFields(one['wait']) ? one['wait'] : null
      return name === null ? [] : [{
        name, prose: proseOf(one['prose']), awaits: awaitsOf(one['awaits']),
        wait: held === null ? null : { kind: 'operator' as const, since: filled(held['since']), blocks: filled(held['blocks']) },
      }]
    })
    const awaits = awaitsOf(shown['awaits'])
    const said: Still[] = [{ who: session.name, wait: waitOf(session), awaits }, ...read.map(one => ({ who: one.name, wait: one.wait, awaits: one.awaits }))]
      .filter(one => one.wait !== null || one.awaits?.on)
    const base = { machine, fast: false, account: null, agents: 0, context: null, still: null, unattended: [], workers: [], prs: [] }
    return [{
      ...base, id: session.key, key: session.key, name: session.name, role: 'orchestrator', fast: shown['fast'] === true, account: filled(row['account']),
      agents: typeof row['agents'] === 'number' ? row['agents'] : 0, context: contextOf(session), wait: waitOf(session),
      still: awaits === null || session.waiting?.kind === 'done' ? null : said.length > 0 ? said : [{ who: '', wait: null, awaits }],
      workers: read.map((one): Worker => {
        const asked = one.prose.at(-1)
        return one.wait !== null ? { name: one.name, tone: 'waiting', said: 'waiting for you', since: one.wait.since, detail: one.wait.blocks }
          : asked !== undefined ? { name: one.name, tone: 'idle', said: 'asked in prose', since: asked.at, detail: asked.text }
            : { name: one.name, tone: 'idle', said: 'waiting', since: one.awaits?.since ?? null, detail: one.awaits?.on ?? null }
      }).sort((a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone)),
      prose: proseOf(shown['prose']),
    }, ...read.map((one): Live => ({ ...base, id: `${session.key}/${one.name}`, key: `${session.key}/${one.name}`, name: one.name, role: 'worker', wait: one.wait, prose: one.prose }))]
  }

  // The deck lists no auditor: one whose host still runs it is read from the store.
  const auditors = files.names(join(root, STORE, 'sessions')).flatMap((id): Live[] => {
    const row = store(`sessions/${id}`)
    const name = filled(row['name'])
    if (name === null || currentRole(String(row['role'])) !== 'auditor' || hostOf(files, row, id) === undefined) return []
    const figure = (key: string): number => (typeof row[key] === 'number' ? row[key] : 0)
    const wait = store(`waits/${id}`)
    const kind = wait['waiting'] === 'operator' || wait['waiting'] === 'done' ? wait['waiting'] : null
    return [local({
      key: `sessions/${id}`, name, tty: null, tmux: null, repo: null, usage: null, updated_at: filled(row['updated_at']) ?? '',
      context: { percent: figure('context_percent'), tokens: figure('context_tokens'), window: figure('window'), past_gate: false },
      waiting: kind === null ? null : { kind, blocks: filled(wait['blocks']), since: filled(wait['waiting_since']), urgent: false },
    }, 'auditor', []).live]
  })
  const urgency = ({ context }: Live): number => (context === null ? -1 : (context.past ? 1000 : 0) + context.percent)
  return [
    ...(deck.coordinator === null ? [] : [local(deck.coordinator, 'coordinator', []).live]),
    ...deck.orchestrators.flatMap(one => (one.key.startsWith(REMOTE) ? remote(one, one.machine ?? '?')
      : [local(one, 'orchestrator', one.agents).live, ...one.agents.map(agent => local(agent, 'worker', []).live)])),
    ...deck.unattached_agents.map(agent => local(agent, 'worker', []).live),
    ...auditors,
  ].sort((a, b) => urgency(b) - urgency(a))
}

/** The entries of the tab: every session, a worker only while it waits on the operator. */
export const listed = (sessions: readonly Live[]): Session[] => sessions.filter(one => one.role !== 'worker' || one.wait?.kind === 'operator')
  .map(({ id: _id, prose: _prose, prs: _prs, ...session }) => ({ ...session, wait: session.wait === null ? null : { ...session.wait, blocks: session.wait.blocks === null ? null : oneLine(session.wait.blocks) } }))
