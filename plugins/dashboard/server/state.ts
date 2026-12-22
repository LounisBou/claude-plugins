// The supervision panel's tabs and the reports, read from the orchestrator's data root through core's own
// parsers. Pure of any write; the clock and the home directory are given.
import { join } from 'node:path'
import { parseDeck } from '../core/deck.ts'
import { monthFile, OPQ_DIR, OPQ_REMOTE_DIR, opQuestionsOf, parseRemoteCopy, previousMonth, type OpQuestion } from '../core/op-question-format.ts'
import { parsePrFile, prFilePath } from '../core/pr-file-format.ts'
import { prKey } from '../core/pr-ledger.ts'
import type { Files } from './files.ts'
import type { Answer, Report, Snapshot } from './model.ts'
import { recordsOf } from './records.ts'
import { requestsOf } from './requests.ts'
import { listed, sessionsOf } from './sessions.ts'
import { waitingOf } from './waiting.ts'

const BRIEFS = 'briefs'
/** How many of his own questions the tab holds, the latest. */
const ANSWERS_SHOWN = 100

export const REPORT_NAME = /^report-[A-Za-z0-9._-]+\.md$/

const remoteQuestions = (text: string): OpQuestion[] => (parseRemoteCopy(text)?.lines ?? []).flatMap(line => opQuestionsOf(line))

/** His questions of this month and the one before, on every machine read, the oldest first, those withdrawn left out. */
function answersOf(files: Files, root: string, now: Date): Answer[] {
  const month = now.toISOString()
  const remote = join(root, OPQ_DIR, OPQ_REMOTE_DIR)
  const found = new Map([
    ...[previousMonth(month), month].flatMap(at => files.parsed(monthFile(root, at), opQuestionsOf) ?? []),
    ...files.names(remote).flatMap(file => files.parsed(join(remote, file), remoteQuestions) ?? []),
  ].map(one => [one.id, one]))
  return [...found.values()].filter(one => one.status !== 'withdrawn').sort((a, b) => a.at.localeCompare(b.at)).slice(-ANSWERS_SHOWN)
    .map(one => ({
      id: one.id, at: one.at, name: one.name ?? `session ${one.session.slice(0, 8)}`, machine: one.machine, words: one.excerpt ?? one.words,
      open: one.status === 'open', nudgedAt: one.nudged_at ?? null, answer: one.answer?.text.trim() || null,
    }))
}

const titleOf = (head: string, file: string): string => /^#\s+(.+)$/m.exec(head)?.[1]?.trim() ?? file.replace(/^report-/, '').replace(/\.md$/, '')

const reportsOf = (files: Files, root: string): Report[] => files.directories(join(root, BRIEFS)).flatMap(project => {
  const dir = join(root, BRIEFS, project)
  return files.names(dir).filter(file => REPORT_NAME.test(file)).flatMap((file): Report[] => {
    const head = files.head(join(dir, file))
    return head === undefined ? [] : [{ project, file, title: titleOf(head.text, file), at: new Date(head.mtimeMs).toISOString() }]
  })
}).sort((a, b) => b.at.localeCompare(a.at))

/** Everything the pages show, as the files under `root` say it at `now`. */
export function readSnapshot(files: Files, root: string, now: Date, home: string): Snapshot {
  const deck = files.parsed(join(root, 'deck.json'), parseDeck) ?? null
  const prs = files.parsed(prFilePath(root), parsePrFile)?.prs ?? []
  const states = new Map<string, string>(prs.map(pr => [prKey(pr.repo, pr.pr).toLowerCase(), pr.state]))
  const records = recordsOf(files, root)
  const sessions = deck === null ? [] : sessionsOf(files, root, deck, records, home)
  const copies = files.names(join(root, OPQ_DIR, OPQ_REMOTE_DIR)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length))
  const machines = new Map([...copies, ...sessions.flatMap(one => one.machine ?? [])].map(name => [name.toLowerCase(), name]))
  return {
    readAt: deck?.generated_at ?? null,
    sessions: listed(sessions),
    waiting: waitingOf(files, root, sessions, new Set([...states].filter(([, state]) => state !== 'OPEN').map(([ref]) => ref))),
    answers: answersOf(files, root, now),
    requests: requestsOf(files, root, records, states, now.getTime()),
    reports: reportsOf(files, root),
    machines: [...machines.values()].sort(),
  }
}
