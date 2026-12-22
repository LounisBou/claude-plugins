// The « Demandes » tab: the operator's requests and where each stands, by the panel's rules (requests.ts in
// the orchestrator). A state is computed from the rows a request names, their pull requests and the
// machine's pull request file; no prose is read but the `proof` lines, whose grammar the record imposes.
import { join } from 'node:path'
import { everyAgentOf, prKey } from '../core/pr-ledger.ts'
import { DROPPED, TODO_CONTRACT, todoItems, type TodoItem } from '../core/todo-format.ts'
import { filled, isFields, list, oneLine, type Fields } from './fields.ts'
import type { Files } from './files.ts'
import type { Request, RequestRow, RequestState } from './model.ts'
import type { OwnedRecord } from './records.ts'

/** How long a closed request stays in the tab. */
const CLOSED_KEPT_MS = 48 * 60 * 60 * 1000
const PROOF = /\bproof ([A-Za-z0-9_-]+) (\d{4}-\d{2}-\d{2}(?:T[0-9:.]+Z)?)(?:(?!: )[^|\n])*: (?!not concerned)\S/gi

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A row's pull requests: those written on it, and each ledger line naming its agent since the row was opened. */
function prsOf(row: Fields, { lines }: OwnedRecord): string[] {
  const agent = text(row['agent'])
  const named = [...list(row['prs']), row['surface']].flatMap(one => (isFields(one) ? filled(one['pr']) ?? [] : [])).filter(ref => ref.includes('#'))
  const worked = lines.filter(line => agent !== '' && everyAgentOf(line).includes(agent) && Date.parse(line.since) >= Date.parse(text(row['opened'])))
  return [...new Set([...named, ...worked.map(line => prKey(line.repo, line.pr))])]
}

/** What an open request with no wait of its own waits on. */
function waitOf(state: RequestState, { agent }: TodoItem, holder: string): string {
  if (state === 'illisible') return 'inconnu, son suivi est illisible'
  if (state === 'à clore') return `que ${holder} la ferme`
  if (state === 'reçue') return `que ${holder} la lance`
  if (state === 'en cours') return agent === undefined ? 'la fin du travail en cours' : `la fin du travail de ${agent}`
  return 'une preuve en usage réel'
}

function requestOf(item: TodoItem, holder: string, records: readonly OwnedRecord[], states: ReadonlyMap<string, string>): Request {
  const own = records.filter(record => record.owner === `${holder}${TODO_CONTRACT.suffix}`)
  const causes: string[] = []
  let taken = false
  const rows = (item.rows ?? []).flatMap((id): (RequestRow & { readonly delivered: boolean })[] => {
    // A row written again later in its record is the one that counts.
    const holding = own.flatMap(record => record.rows.filter(row => row['id'] === id).slice(-1).map(row => ({ record, row })))
    const [held] = holding
    if (held === undefined || holding.length > 1) {
      causes.push(held === undefined ? `ligne ${id} introuvable` : `ligne ${id} dans ${holding.length} registres`)
      return []
    }
    const { record, row } = held
    const prs = prsOf(row, record).map(ref => ({ ref, state: states.get(ref.toLowerCase()) ?? null }))
    const closed = row['state'] === 'closed'
    const kept = prs.filter(pr => pr.state !== 'CLOSED')
    taken ||= text(row['agent']) !== '' || prs.length > 0
    const proofs = [...`${text(row['note'])}\n${text(row['verdict'])}`.matchAll(PROOF)].map(found => ({ machine: found[1] ?? '', at: found[2] ?? '' }))
    return [{ id, closed, prs, proofs, delivered: closed || (kept.length > 0 && kept.every(pr => pr.state === 'MERGED')) }]
  })
  const lost = rows.flatMap(row => row.prs).find(pr => pr.state === null)
  const delivered = rows.length > 0 && rows.every(row => row.delivered)
  const proved = rows.length > 0 && causes.length === 0 && rows.every(row => row.proofs.length > 0)
  const him = item.waits?.him !== undefined
  const closed = item.state === 'closed'
  const dropped = item.verdict.startsWith(DROPPED)
  const [state, cause]: [RequestState, string | null] = closed ? [dropped ? 'abandonnée' : proved ? 'prouvée' : 'terminée', causes[0] ?? null]
    : causes[0] !== undefined ? ['illisible', causes[0]]
      : delivered ? [him ? 'à confirmer' : proved && rows.every(row => row.closed) ? 'à clore' : 'preuve attendue', null]
        : lost !== undefined ? ['illisible', `${lost.ref.slice(lost.ref.indexOf('/') + 1)} absente de prs.json`]
          : [taken || (rows.length === 0 && item.agent !== undefined) ? 'en cours' : 'reçue', null]
  return {
    key: `${holder}#${item.id}`, holder, label: oneLine(item.label) || oneLine(item.words), words: item.words, saidAt: item.said_at, closed, state, cause,
    outcome: dropped ? item.verdict.slice(DROPPED.length) : item.verdict,
    waits: closed ? null : { on: item.waits?.on ?? waitOf(state, item, holder), him },
    rows: rows.map(({ delivered: _delivered, ...row }) => row),
  }
}

/** The open requests and those closed less than two days ago, the last said first; the same words said at the same time in two lists are one. */
export function requestsOf(files: Files, root: string, records: readonly OwnedRecord[], states: ReadonlyMap<string, string>, now: number): Request[] {
  const dir = join(root, TODO_CONTRACT.dir)
  const said = new Map<string, { readonly item: TodoItem; readonly holder: string }>()
  // The copy drawn: the one with rows, else the open one, else an orchestrator's.
  const rank = ({ item, holder }: { item: TodoItem; holder: string }): number => (item.rows?.length ? 4 : 0) + (item.state === 'open' ? 2 : 0) + (holder.startsWith('Orch') ? 1 : 0)
  for (const file of files.names(dir).filter(name => name.endsWith(TODO_CONTRACT.suffix))) {
    const holder = file.slice(0, -TODO_CONTRACT.suffix.length)
    for (const item of files.parsed(join(dir, file), todoItems) ?? []) {
      if (item.fast) continue
      const key = `${item.said_at} ${oneLine(item.words)}`
      const kept = said.get(key)
      if (kept === undefined || rank({ item, holder }) > rank(kept)) said.set(key, { item, holder })
    }
  }
  return [...said.values()].filter(({ item }) => item.state === 'open' || now - Date.parse(item.closed ?? '') < CLOSED_KEPT_MS)
    .map(({ item, holder }) => requestOf(item, holder, records, states))
    .sort((a, b) => Date.parse(b.saidAt) - Date.parse(a.saidAt))
}
