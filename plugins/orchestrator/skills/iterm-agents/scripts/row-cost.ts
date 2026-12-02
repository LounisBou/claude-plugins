// row-cost — the cost of a worker the launcher closes (`close`, a rotation's included), written on its row
// once the close is proved: the row its brief names (`Row: <id>`, hooks/row-owner.ts) or, for a review brief,
// the row its cost goes on (`Cost row: <id>`, hooks/review-reading.ts), in the dispatch record beside the brief,
// by `dispatch-record.sh cost`, which counts a session once. The adapter (iterm_agent.py) reads the session and
// the brief of the host before it ends it.
//
//   row-cost.ts <session id> <session name> <brief>
//
// The session is already closed when this is said: what cannot be written is a warning, never a failure.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { roleOf } from '../../../core/names.ts'
import { costRowOf } from '../../../hooks/review-reading.ts'
import { rowOfBrief } from '../../../hooks/row-owner.ts'
import { isEntry, run, type Run } from '../../orchestrator/scripts/lib/process.ts'

/** The session the launcher closed: its id, its name and the brief it was launched on. */
export interface Closed {
  readonly session: string
  readonly title: string
  readonly brief: string
}

export interface CostDeps {
  /** A file's text, or null when it cannot be read. */
  readonly read: (path: string) => string | null
  /** The names of the files of a directory, empty when it cannot be read. */
  readonly list: (dir: string) => readonly string[]
  readonly run: Run
  /** `dispatch-record.sh`. */
  readonly script: string
  /** One line of the close, said on stderr. */
  readonly say: (line: string) => void
}

/** Whether a record's text holds the row of that id, open or closed. */
const holdsRow = (text: string, id: number): boolean => text.split('\n').some(line => {
  try {
    return (JSON.parse(line) as { id?: unknown } | null)?.id === id
  } catch {
    return false
  }
})

const lastLine = (text: string): string => text.trim().split('\n').at(-1) ?? ''

export async function recordCost(closed: Closed, deps: CostDeps): Promise<void> {
  const { session, title, brief } = closed
  if (roleOf(title) !== 'worker') return
  const unwritten = `close: warning: the cost of ${title} (session ${session}) is not written`
  const text = deps.read(brief)
  if (text === null) return deps.say(`${unwritten}: its brief ${brief} cannot be read`)
  const row = rowOfBrief(text) ?? costRowOf(text)
  if (row === undefined) return
  const records = deps.list(dirname(brief)).filter(name => name.endsWith('.jsonl') && !name.endsWith('.archive.jsonl'))
    .map(name => join(dirname(brief), name)).filter(path => holdsRow(deps.read(path) ?? '', Number(row)))
  const [record] = records
  if (record === undefined || records.length > 1) {
    return deps.say(`${unwritten}: ${record === undefined ? `no dispatch record beside ${brief} holds row ${row}` : `row ${row} is in ${records.join(', ')}`}`)
  }
  const done = await deps.run(['bash', deps.script, 'cost', record, row, '--session', session], { stderr: 'pipe' })
  if (done.status !== 0) return deps.say(`${unwritten} on row ${row}: ${lastLine(done.stderr || done.stdout) || `dispatch-record.sh exited ${done.status}`}`)
  const said = lastLine(done.stdout || done.stderr)
  if (said !== '') deps.say(`close: ${said}`)
}

/* node:coverage disable */
if (isEntry(import.meta.url)) {
  const [session = '', title = '', brief = ''] = process.argv.slice(2)
  await recordCost({ session, title, brief }, {
    run,
    script: join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'orchestrator', 'scripts', 'dispatch-record.sh'),
    say: line => process.stderr.write(`${line}\n`),
    read: path => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return null
      }
    },
    list: dir => {
      try {
        return readdirSync(dir)
      } catch {
        return []
      }
    },
  })
}
/* node:coverage enable */
