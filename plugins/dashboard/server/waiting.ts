// What waits on the operator, for the « Questions » and « Décisions » tabs, by the panel's rules
// (for-you-pane.ts in the orchestrator): the permission dialogs, the questions, the merges and the trials.
import { join } from 'node:path'
import { ROUND_DIR } from '../core/orchestration.ts'
import { prKey, WAITS_HEAD } from '../core/pr-ledger.ts'
import { openTodos, TODO_CONTRACT, todoItems } from '../core/todo-format.ts'
import { filled, isFields, list, objectOf, oneLine } from './fields.ts'
import type { Files } from './files.ts'
import type { Asked, Waiting } from './model.ts'
import type { Live } from './sessions.ts'

const DIALOG = 'permission dialog: '
const shortRef = (repo: string, pr: number): string => `${repo.slice(repo.lastIndexOf('/') + 1)}#${pr}`
/** Whether a declared wait names a pull request, its repository's owner said or not. */
const names = (blocks: string, repo: string, pr: number): boolean => [prKey(repo, pr), shortRef(repo, pr)]
  .some(ref => new RegExp(`(?<![\\w./-])${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`, 'i').test(blocks))

interface Question { readonly id: string; readonly subject: string; readonly blocks: string | null; readonly at: string; readonly session: string; readonly name: string; readonly origin: string | null; readonly asked: Asked }

/** An open question asked with `ask`; null for a settled one, one he is answering in its tab, and any other file. */
function questionOf(text: string): Question | null {
  const raw = objectOf(text)
  const sender = raw !== null && isFields(raw['sender']) ? raw['sender'] : null
  if (raw === null || sender === null || raw['v'] !== 2 || raw['status'] !== 'open' || isFields(raw['claimed'])) return null
  const [id, subject, question, at, session, name] = [raw['id'], raw['subject'], raw['ask'], raw['at'], sender['session'], sender['name']].map(filled)
  if (!id || !subject || !question || !at || !session || !name) return null
  return {
    id, subject, at, session, name, blocks: filled(raw['blocks']), origin: isFields(raw['origin']) ? filled(raw['origin']['machine']) : null,
    asked: {
      context: filled(raw['context']), question, recommended: filled(raw['recommended']), why: filled(raw['why']), urgent: raw['urgent'] === true,
      choices: list(raw['choices']).flatMap(one => (isFields(one) && typeof one['letter'] === 'string' && typeof one['text'] === 'string' ? [{ letter: one['letter'], text: one['text'] }] : [])),
    },
  }
}

/** Every entry, the oldest first. `ended` holds the pull requests the machine's file says merged or closed, as `owner/name#n` in lower case. */
export function waitingOf(files: Files, root: string, sessions: readonly Live[], ended: ReadonlySet<string>): Waiting[] {
  const entries: Omit<Waiting, 'id'>[] = []
  const merges = new Map<string, Omit<Waiting, 'id'>>()
  const none = { detail: null, link: null, blocks: null, asked: null }
  for (const one of sessions) {
    const at = { tab: one.name, machine: one.machine }
    const said = one.wait?.kind === 'operator' ? one.wait.blocks ?? '' : ''
    const dialog = said.startsWith(DIALOG) ? said.slice(DIALOG.length) : null
    if (dialog !== null) {
      // A question dialog is titled as what it is, never by its tool.
      const question = /^AskUserQuestion(?: (.*))?$/s.exec(dialog)
      entries.push({ ...none, kind: 'dialog', what: question === null ? dialog : 'question posée dans l’onglet', detail: question?.[1] ?? null, since: one.wait?.since ?? null, ...at })
    }
    for (const { at: since, text } of one.prose) entries.push({ ...none, kind: 'question', what: text, since, ...at })
    const declared = dialog === null && !said.startsWith(WAITS_HEAD) ? said : ''
    for (const { repo, pr, waits, since } of one.prs) {
      if ((waits?.why !== 'ready' && waits?.why !== 'record') || ended.has(prKey(repo, pr).toLowerCase())) continue
      merges.set(prKey(repo, pr), {
        ...none, kind: 'merge', what: waits.why === 'ready' ? 'Ready' : waits.on ?? '?', since, ...at,
        link: { href: `https://github.com/${repo}/pull/${pr}`, text: shortRef(repo, pr) }, blocks: names(declared, repo, pr) ? declared : null,
      })
    }
  }
  entries.push(...merges.values())
  const round = join(root, ROUND_DIR)
  for (const file of files.names(round).filter(name => name.endsWith('.json'))) {
    const one = files.parsed(join(round, file), questionOf)
    if (!one) continue
    // Its asker has a row here or left its name to a successor; one of another machine is hidden only by a row of its asker's name from a third.
    const there = one.origin === null ? sessions.some(live => live.id === one.session || live.name === one.name)
      : !sessions.some(live => live.name === one.name && live.machine !== null && live.machine !== one.origin)
    if (there) entries.push({ ...none, kind: 'question', what: one.subject, blocks: one.blocks, since: one.at, tab: one.name, machine: one.origin, asked: one.asked })
  }
  const todos = join(root, TODO_CONTRACT.dir)
  for (const file of files.names(todos).filter(name => name.endsWith(TODO_CONTRACT.suffix))) {
    for (const { waits, deferred } of openTodos(files.parsed(join(todos, file), todoItems) ?? [])) {
      if (waits?.him === undefined || deferred) continue
      entries.push({ ...none, kind: 'trial', what: waits.on, blocks: waits.why, since: waits.him, tab: file.slice(0, -TODO_CONTRACT.suffix.length), machine: null })
    }
  }
  return entries.map(one => ({ ...one, what: oneLine(one.what), id: [one.kind, one.tab, one.since, one.link?.text ?? one.what.slice(0, 60)].join('|') }))
    .sort((a, b) => (a.since ?? '').localeCompare(b.since ?? ''))
}
