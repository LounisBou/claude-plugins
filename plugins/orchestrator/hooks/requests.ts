// hooks/requests.ts
// His requests and where each stands, for the « Demandes » tab (requests-pane.ts). A request is an item of a to-do list
// (his voie rapide left out), the same words said at the same time in two lists being one. Its state is computed, never typed: from the rows it
// names, in the dispatch record its list's holder owns; from their pull requests (the row's own, and the ledger lines
// that name its agent); and from the machine's pull request file, with no call to the forge. A row's prose is never
// read, its `proof` lines apart, whose grammar the dispatch record imposes.
import { RECORDS_DIR } from '../core/orchestration.ts'
import { prFilePath } from '../core/pr-file.ts'
import { archiveOf, everyAgentOf, isLedgerMarked, ledgerLines, parsePrRef, prKey, type LedgerLine } from '../core/pr-ledger.ts'
import { dataDir, logLine, stateDir } from './module-io.ts'
import { isAbsent, textOf } from './op-question.ts'
import { parsePrFile } from './pr-file-format.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { ownerOf } from './stop-gate.ts'
import { DROPPED, todoFile, todoItems, TODO_CONTRACT, type TodoItem } from './todo-format.ts'
import { realOf } from './unattended.ts'
import { messageOf, type Host } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process'>

// How long a closed request stays in the tab.
export const CLOSED_KEPT_MS = 48 * 60 * 60 * 1000

// No word is both an open request's and a closed one's.
export type OpenState = 'reçue' | 'en cours' | 'à confirmer' | 'preuve attendue' | 'à clore' | 'illisible'
export type State = OpenState | 'terminée' | 'prouvée' | 'abandonnée'

/** `isDelivered`: closed, or every pull request of it that was not closed unmerged is merged, one at least. */
export type RequestRow = { id: number; record: string; isClosed: boolean; isDelivered: boolean; prs: readonly { ref: string; state: string | null }[]; proofs: readonly { machine: string; at: string }[] }
export type Request = {
  key: string
  holder: string
  /** The open items it is drawn from, the same words in two lists being one request. */
  copies: readonly { holder: string; id: number }[]
  /** What it waits on, and whether that is him; null for a closed one. */
  waits: { on: string; isHim: boolean } | null
  label: string
  words: string
  saidAt: string
  isClosed: boolean
  /** What closed it, as its list keeps it. */
  outcome: string
  state: State
  /** Why its state cannot be read. */
  cause: string | null
  rows: readonly RequestRow[]
}
export type Requests = { open: readonly Request[]; closed: readonly Request[]; machines: readonly string[]; unread: readonly string[] }

type Item = { item: TodoItem; holder: string }
type Said = Item & { copies: readonly Item[] }
type Row = Record<string, unknown>
type Record_ = { path: string; owner: string; rows: Map<number, Row>; lines: readonly LedgerLine[]; error: string | null }

// A proof in real use, as the dispatch record takes it (`proof <machine> <UTC date>: <what was seen>`): « not concerned » is none.
const PROOF = /\bproof ([A-Za-z0-9_-]+) (\d{4}-\d{2}-\d{2}(?:T[0-9:.]+Z)?)(?:(?!: )[^|\n])*: (?!not concerned)\S/gi

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function rowsOf(content: string): Map<number, Row> {
  const found = new Map<number, Row>()
  for (const line of content.split('\n')) {
    try {
      const row = JSON.parse(line) as Row | null
      if (row !== null && typeof row === 'object' && !isLedgerMarked(row) && typeof row['id'] === 'number') found.set(row['id'], row)
    } catch {
      continue
    }
  }
  return found
}

// The dispatch records the machine's sessions registered whose owner is one of `holders` (a list's file name), each once
// by its real path.
async function recordsOf($: Held, root: string, holders: ReadonlySet<string>): Promise<Record_[]> {
  const registry = `${root}/${RECORDS_DIR}`
  const registered = new Set<string>()
  for (const entry of await $.fs.list(registry).catch((err: unknown) => { if (isAbsent(err)) return []; throw err })) {
    if (entry.kind !== 'file' || entry.name.includes('.tmp-')) continue
    const listed = await textOf($, `${registry}/${entry.name}`)
    if (typeof listed === 'string') for (const path of listed.split('\n')) if (path.trim() !== '') registered.add(path.trim())
  }
  const found = new Map<string, Record_>()
  for (const path of registered) {
    const named = await textOf($, `${path}.owner`)
    const owner = typeof named === 'string' ? ownerOf(named) : null
    if (owner === null || !holders.has(todoFile(owner))) continue
    const real = await realOf($, path)
    if (found.has(real)) continue
    const content = await textOf($, real)
    const archive = await textOf($, archiveOf(real))
    const failed = typeof content !== 'string' ? content.error : typeof archive !== 'string' ? archive.error : null
    // The archive first: a pull request opened again has its newer line in the record.
    const lines = ledgerLines(`${typeof archive === 'string' ? archive : ''}\n${typeof content === 'string' ? content : ''}`)
    found.set(real, { path: real, owner: todoFile(owner), rows: rowsOf(typeof content === 'string' ? content : ''), lines, error: failed })
  }
  return [...found.values()]
}

// A row's pull requests: those the review and the screenshots wrote on it, and each ledger line of its record that names
// its agent since the row was opened.
function prsOf(row: Row, lines: readonly LedgerLine[]): string[] {
  const named = [...(Array.isArray(row['prs']) ? row['prs'] : []), row['surface']].map(one => text((one as Row | null | undefined)?.['pr']))
  const agent = text(row['agent'])
  const worked = lines.filter(line => agent !== '' && everyAgentOf(line).includes(agent) && Date.parse(line.since) >= Date.parse(text(row['opened'])))
  return [...new Set([...named.filter(ref => ref.includes('#')), ...worked.map(line => prKey(line.repo, line.pr))])]
}

/** An item's state with the rows that give it, `states` the pull request file's state of each, by `owner/name#n` in lower case. */
function requestOf({ item, holder, copies }: Said, records: readonly Record_[], states: ReadonlyMap<string, string>): Request {
  const own = records.filter(record => record.owner === `${holder}${TODO_CONTRACT.suffix}`)
  const broken = own.find(record => record.error !== null)
  const causes: string[] = []
  const rows: RequestRow[] = []
  let isTaken = false
  for (const id of item.rows ?? []) {
    const holding = own.filter(record => record.rows.has(id))
    const [record] = holding
    const row = record?.rows.get(id)
    if (holding.length > 1) causes.push(`ligne ${id} dans ${holding.length} registres`)
    else if (!record || !row) causes.push(broken ? `registre non lu (${broken.error})` : `ligne ${id} introuvable`)
    if (holding.length !== 1 || !record || !row) continue
    const refs = prsOf(row, record.lines)
    const isClosed = row['state'] === 'closed'
    const proofs = [...`${text(row['note'])}\n${text(row['verdict'])}`.matchAll(PROOF)].map(found => ({ machine: found[1]!, at: found[2]! }))
    const prs = refs.map(ref => ({ ref, state: states.get(ref.toLowerCase()) ?? null }))
    const kept = prs.filter(pr => pr.state !== 'CLOSED')
    rows.push({ id, record: record.path, isClosed, isDelivered: isClosed || (kept.length > 0 && kept.every(pr => pr.state === 'MERGED')), proofs, prs })
    isTaken ||= text(row['agent']) !== '' || refs.length > 0
  }
  const lost = rows.flatMap(row => row.prs).find(pr => pr.state === null)
  const isDelivered = rows.length > 0 && rows.every(row => row.isDelivered)
  const isProved = rows.length > 0 && causes.length === 0 && rows.every(row => row.proofs.length > 0)
  const isHim = item.waits?.him !== undefined
  const [state, cause]: [State, string | null] = item.state === 'closed' ? [item.verdict.startsWith(DROPPED) ? 'abandonnée' : isProved ? 'prouvée' : 'terminée', causes[0] ?? null]
    : causes.length > 0 ? ['illisible', causes[0]!]
    : isDelivered ? [isHim ? 'à confirmer' : isProved && rows.every(row => row.isClosed) ? 'à clore' : 'preuve attendue', null]
    : lost ? ['illisible', `${shortRef(lost.ref)} absente de prs.json`]
    : isTaken || (rows.length === 0 && item.agent !== undefined) ? ['en cours', null]
    : ['reçue', null]
  return {
    key: `${holder}#${item.id}`, holder, copies: copies.filter(copy => copy.item.state === 'open').map(copy => ({ holder: copy.holder, id: copy.item.id })),
    waits: item.state === 'closed' ? null : { on: item.waits?.on ?? waitOf(state as OpenState, item, holder), isHim }, label: item.label, words: item.words, saidAt: item.said_at,
    isClosed: item.state === 'closed', outcome: item.verdict.startsWith(DROPPED) ? item.verdict.slice(DROPPED.length) : item.verdict, state, cause, rows,
  }
}

// What an open request with no wait of its own waits on.
function waitOf(state: OpenState, item: TodoItem, holder: string): string {
  switch (state) {
    case 'illisible': return 'inconnu, son suivi est illisible'
    case 'à clore': return `que ${holder} la ferme`
    case 'reçue': return `que ${holder} la lance`
    case 'en cours': return item.agent === undefined ? 'la fin du travail en cours' : `la fin du travail de ${item.agent}`
    default: return 'une preuve en usage réel'
  }
}

/** `name#n`, the repository's owner left out. */
export const shortRef = (ref: string): string => ref.slice(ref.indexOf('/') + 1)

/**
 * The pull requests the rows of his open requests name. The pull request file reads each by its number (pr-file.ts):
 * once its ledger line is archived it would else leave the file within a week, its delivered request then unreadable.
 */
export async function requestedPrs($: Held, root: string): Promise<{ repo: string; pr: number }[]> {
  const lists = `${root}/${TODO_CONTRACT.dir}`
  const open: Item[] = []
  for (const file of await $.fs.list(lists).catch((err: unknown) => { if (isAbsent(err)) return []; throw err })) {
    if (file.kind !== 'file' || !file.name.endsWith(TODO_CONTRACT.suffix) || file.name.includes('.tmp-')) continue
    const content = await textOf($, `${lists}/${file.name}`)
    if (typeof content !== 'string') continue
    const holder = file.name.slice(0, -TODO_CONTRACT.suffix.length)
    open.push(...todoItems(content).filter(item => !item.fast && item.state === 'open' && item.rows?.length).map(item => ({ item, holder })))
  }
  const records = await recordsOf($, root, new Set(open.map(({ holder }) => `${holder}${TODO_CONTRACT.suffix}`)))
  return open.flatMap(item => requestOf({ ...item, copies: [] }, records, new Map()).rows.flatMap(row => row.prs.flatMap(one => parsePrRef(one.ref) ?? [])))
}

// The copy of the same words that is drawn: the one with rows, else the open one, else an orchestrator's.
const rank = ({ item, holder }: Item): number => (item.rows?.length ? 4 : 0) + (item.state === 'open' ? 2 : 0) + (holder.startsWith('Orch') ? 1 : 0)

/** His requests, the last said first: the open ones, those closed less than CLOSED_KEPT_MS ago, the machines whose requests are not here and what could not be read. */
export async function readRequests($: Held, now: number): Promise<Requests> {
  const root = await dataDir($)
  const unread: string[] = []
  const failed = async (what: string, error: string): Promise<void> => {
    unread.push(`Non lu : ${what} (${error})`)
    await logLine($, 'supervision', `requests: ${what} not read: ${error}`)
  }
  const lists = `${root}/${TODO_CONTRACT.dir}`
  const files = await $.fs.list(lists).catch(async (err: unknown) => {
    if (!isAbsent(err)) await failed('les to-dos', messageOf(err))
    return []
  })
  const said = new Map<string, Said>()
  for (const file of files) {
    if (file.kind !== 'file' || !file.name.endsWith(TODO_CONTRACT.suffix) || file.name.includes('.tmp-')) continue
    const content = await textOf($, `${lists}/${file.name}`)
    if (typeof content !== 'string') {
      await failed(file.name, content.error)
      continue
    }
    const holder = file.name.slice(0, -TODO_CONTRACT.suffix.length)
    for (const item of todoItems(content)) {
      if (item.fast) continue
      const key = `${item.said_at} ${item.words.replace(/\s+/g, ' ').trim()}`
      const kept = said.get(key)
      const one = { item, holder }
      said.set(key, { ...(!kept || rank(one) > rank(kept) ? one : kept), copies: [...(kept?.copies ?? []), one] })
    }
  }
  const shown = [...said.values()].filter(({ item }) => item.state === 'open' || now - Date.parse(item.closed ?? '') < CLOSED_KEPT_MS)
  let records: Record_[] = []
  try {
    records = await recordsOf($, root, new Set(shown.filter(({ item }) => item.rows?.length).map(({ holder }) => `${holder}${TODO_CONTRACT.suffix}`)))
  } catch (err) {
    await failed('les registres', messageOf(err))
  }
  const prFile = await textOf($, prFilePath(root))
  const parsed = typeof prFile === 'string' ? parsePrFile(prFile) : undefined
  if (typeof prFile !== 'string') await failed('prs.json', prFile.error)
  else if (prFile !== '' && !parsed) await failed('prs.json', 'format inconnu')
  const states = new Map((parsed?.prs ?? []).map(pr => [prKey(pr.repo, pr.pr).toLowerCase(), pr.state]))
  const requests = shown.map(item => requestOf(item, records, states)).sort((a, b) => Date.parse(b.saidAt) - Date.parse(a.saidAt))
  const named = await textOf($, `${await stateDir($)}/${MACHINES_FILE}`)
  const machines = typeof named === 'string' && named !== '' ? parseMachines(named) : undefined
  return {
    open: requests.filter(request => !request.isClosed),
    closed: requests.filter(request => request.isClosed),
    machines: machines && typeof machines !== 'string' ? [...machines.keys()].sort() : [],
    unread,
  }
}
