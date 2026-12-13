// hooks/agents-fold.ts
// The workers of an orchestrator, unfolded under its block in the coordinator's supervision pane
// (supervision.ts), folded at first. Unfolded, a worker takes two rows at most, each cut and never
// wrapped: its name, its state and for how long, then what it blocks while it waits for the operator (said short, so that
// the time stays at a narrow width),
// else the open row of its orchestrator's dispatch record that names it. A remote orchestrator shows
// the workers its machine sends (remote-row.ts RemoteWorker) and counts the others.
import { type Host, type UiElements } from '../core/host.ts'
import { dataDir } from './module-io.ts'
import { type RemoteRow } from './remote-row.ts'
import { rowsOwnedBy } from './row-owner.ts'
import { isDegradedPass, orchestrationOf, withDeadline } from './stop-gate.ts'
import { ageLabel, type AgentView, type SessionRow } from './supervision.ts'
import { linesOf, projectRecords, registered } from './unattended.ts'

// The order they are listed in: the ones waiting for the operator, the ones at work, the rest.
const ORDER = { waiting: 0, busy: 1, done: 2, idle: 3 } as const
const COLOUR = { waiting: { color: 'warning' }, busy: { color: 'suggestion' }, done: { color: 'success' }, idle: { dimColor: true } } as const

type Line = { name: string; tone: keyof typeof ORDER; state: string; detail: string | null }
export type Fold = { open: boolean; waiting: number; lines: Line[]; more: string | null }
// A worker of this machine as its orchestrator's chain reads it: `since`, when the host's record took its status.
export type FoldAgent = AgentView & { sessionId: string; since?: number | undefined }

// The blocks unfolded, by their key, for the module's life.
const unfolded = new Set<string>()

const stated = (words: string, since: string | null | undefined, now: number): string => {
  const age = since ? ageLabel(since, now) : null
  return age === null ? words : `${words} ${age}`
}

function localLine(agent: FoldAgent, work: string | undefined, now: number): Line {
  const name = agent.name ?? agent.row?.name ?? 'unnamed'
  const row: SessionRow | null = agent.row
  if (row?.waiting === 'operator') return { name, tone: 'waiting', state: stated('waiting for you', row.waiting_since, now), detail: row.blocks ?? 'unsaid' }
  const since = agent.since === undefined ? null : new Date(agent.since).toISOString()
  const detail = work ?? null
  if (agent.status !== 'busy' && row?.waiting) {
    const tone = row.waiting === 'done' || row.waiting === 'delivered' ? 'done' : 'idle'
    return { name, tone, state: stated(row.waiting, row.waiting_since, now), detail }
  }
  return { name, tone: agent.status === 'busy' ? 'busy' : 'idle', state: stated(agent.status ?? 'status unknown', since, now), detail }
}

// A worker of another machine shows only what it is sent for: its wait, its question in prose or what it waits on.
function remoteLines(row: RemoteRow, now: number): Line[] {
  return (row.workers ?? []).map(worker => {
    const { name, wait, prose, awaits } = worker
    if (wait) return { name, tone: 'waiting', state: stated('waiting for you', wait.since, now), detail: wait.blocks }
    const asked = prose?.at(-1)
    if (asked) return { name, tone: 'idle', state: stated('asked in prose', asked.at, now), detail: asked.text }
    return { name, tone: 'idle', state: stated('waiting', awaits?.since, now), detail: awaits?.on ?? null }
  })
}

// What each of those workers does, by its name: the id and label of the last open row of the orchestration's records that
// names it. The records its session registered are read; a successor that registered none yet has its project's looked up,
// a walk of every session's registry too long to make at each drawing otherwise.
async function workOf($: Host<'env' | 'fs'>, sessionId: string, orchestrator: string | null, names: readonly string[]): Promise<Map<string, string>> {
  const own = orchestrationOf(orchestrator)
  const state = await dataDir($)
  const mine = await registered($, state, sessionId)
  const records = await linesOf($, mine.length > 0 ? mine : await projectRecords($, state, sessionId, own), own)
  return new Map(names.flatMap((name): [string, string][] => {
    const held = rowsOwnedBy(name, undefined, records).at(-1)
    const text = records.find(record => record.path === held?.path)?.text ?? ''
    for (const line of text.split('\n')) {
      try {
        const row: unknown = JSON.parse(line)
        if (typeof row !== 'object' || row === null || !('id' in row) || !('label' in row)) continue
        if (row.id === held?.id && typeof row.label === 'string') return [[name, `${row.id} ${row.label}`]]
      } catch {
        continue
      }
    }
    return []
  }))
}

/**
 * The fold of one orchestrator's block, `key` its store key; null when it has no worker to show. `views` are its workers
 * read on this machine, `remote` the row its own machine sent; the records are read only while the block is unfolded.
 */
export async function foldOf($: Host<'env' | 'fs'>, key: string, name: string | null, views: readonly FoldAgent[] | undefined, remote: RemoteRow | undefined, boundMs: number): Promise<Fold | null> {
  const now = Date.now()
  const open = unfolded.has(key)
  const agents = [...new Map((views ?? []).map(agent => [agent.sessionId, agent])).values()]
  const named = agents.map(agent => agent.name ?? agent.row?.name ?? 'unnamed')
  const read = open && agents.length > 0 ? await withDeadline(workOf($, key.slice(key.indexOf('/') + 1), name, named), boundMs) : new Map<string, string>()
  const work = isDegradedPass(read) ? new Map<string, string>() : read
  const lines = remote ? remoteLines(remote, now) : agents.map((agent, i) => localLine(agent, work.get(named[i]!), now))
  const unsent = remote ? (remote.agents ?? 0) - lines.length : 0
  const more = remote && unsent > 0 ? `${unsent} more on ${remote.machine}, not detailed` : null
  if (lines.length === 0 && more === null) return null
  lines.sort((a, b) => ORDER[a.tone] - ORDER[b.tone])
  return { open, waiting: lines.filter(line => line.tone === 'waiting').length, lines, more }
}

/** The fold as drawn under its block, and the rows it takes: none of its lines wraps. `aside` stands before its button. */
export function foldDrawn(el: UiElements, key: string, fold: Fold, redraw: () => void, aside: unknown = null): { node: unknown; rows: number; head: unknown } {
  const cut = (children: unknown, style: object = {}) => el.Text({ ...style, wrap: 'truncate-end', children })
  const indented = (child: unknown) => el.Box({ paddingLeft: 2, children: [child] })
  const turn = () => {
    if (!unfolded.delete(key)) unfolded.add(key)
    redraw()
  }
  const head = el.Box({
    flexDirection: 'row',
    children: [
      ...(aside ? [aside, el.Text({ children: ' ' })] : []),
      el.Button({ key: `workers:${key}`, label: `${fold.open ? '▾' : '▸'} workers`, variant: 'primary', onPress: turn }),
      ...(fold.waiting > 0 ? [cut(` · ${fold.waiting} waiting for you`, { color: 'warning' })] : []),
    ],
  })
  const body = !fold.open ? [] : [
    ...fold.lines.flatMap(line => [
      cut([
        el.Text({ ...COLOUR[line.tone], children: '●' }),
        el.Text({ children: ' ' }),
        el.Text({ bold: true, children: line.name }),
        el.Text({ children: ' · ' }),
        el.Text({ ...COLOUR[line.tone], children: line.state }),
      ]),
      ...(line.detail === null ? [] : [indented(cut(line.detail.replace(/\s+/g, ' ')))]),
    ]),
    ...(fold.more === null ? [] : [cut(fold.more, { dimColor: true })]),
  ]
  return {
    node: el.Box({ paddingLeft: 2, flexDirection: 'column', children: [head, ...body] }),
    head: el.Box({ paddingLeft: 2, children: [head] }),
    rows: 1 + (fold.open ? fold.lines.reduce((sum, line) => sum + (line.detail === null ? 1 : 2), 0) + (fold.more === null ? 0 : 1) : 0),
  }
}
