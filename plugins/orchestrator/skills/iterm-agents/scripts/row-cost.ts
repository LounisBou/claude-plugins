// row-cost — the cost of a worker the launcher closes (`close`, a rotation's included), written on its row
// once the close is proved: the row its brief names (`Row: <id>`, hooks/row-owner.ts) or, for a review brief,
// the row its cost goes on (`Cost row: <id>`, hooks/review-reading.ts), in the dispatch record beside the brief
// (else in its parent, else the one the closing session registered that holds the row and names the agent), by `dispatch-record.sh cost`, which counts a session once and, run again once it grew, adds the difference.
// The adapter (iterm_agent.py) reads the session and the brief of the host before it ends it; a resumed host
// exports no brief, and the one its session started on is read where the gauge keeps it (hooks/gauge-core.ts).
//
//   row-cost.ts <session id> <session name> <brief|"">
//
// The session is already closed when this is said: what cannot be written is a warning, never a failure.
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configDirOf } from '../../../core/env.ts'
import { roleOf } from '../../../core/names.ts'
import { dataRootFileOf, dataRootOf, measureFilePath, moduleDirOf, recordsRegistryPath } from '../../../core/orchestration.ts'
import { keptBrief, keptBriefPath } from '../../../hooks/gauge-core.ts'
import { costRowOf } from '../../../hooks/review-reading.ts'
import { recordNaming, rowOfBrief } from '../../../hooks/row-owner.ts'
import { stateRoot } from '../../orchestrator/scripts/dispatch-record.ts'
import { isEntry, run, type Run } from '../../orchestrator/scripts/lib/process.ts'

/** The session the launcher closed: its id, its name and the brief its host was launched on, '' when none. */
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
  /** The brief the session started on, or null when none is kept. */
  readonly startBrief: (session: string) => string | null
  /** The records the closing session registered, each once. */
  readonly registered: () => readonly string[]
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
  const { session, title } = closed
  if (roleOf(title) !== 'worker') return
  const brief = closed.brief || deps.startBrief(session)
  if (!brief) return
  const unwritten = `close: warning: the cost of ${title} (session ${session}) is not written`
  const text = deps.read(brief)
  if (text === null) return deps.say(`${unwritten}: its brief ${brief} cannot be read`)
  const row = rowOfBrief(text) ?? costRowOf(text)
  if (row === undefined) return
  // The record beside the brief, else in its parent: an orchestration may keep its briefs in a directory of their own.
  const holding = (dir: string): string[] => deps.list(dir).filter(name => name.endsWith('.jsonl') && !name.endsWith('.archive.jsonl'))
    .map(name => join(dir, name)).filter(path => holdsRow(deps.read(path) ?? '', Number(row)))
  const beside = holding(dirname(brief))
  const near = beside.length > 0 ? beside : holding(dirname(dirname(brief)))
  const named = near.length > 0 ? undefined : recordNaming(deps.registered().map(path => ({ path, text: deps.read(path) ?? '' })), Number(row), title)
  const records = named === undefined ? near : [named.path]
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
  const read = (path: string): string | null => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  }
  // The module's directory as the module itself finds it: the data root of the config dir's claude-orchestrator.
  const config = configDirOf(process.env, homedir())
  const base = moduleDirOf(config)
  const moduleDir = process.env['ORCHESTRATOR_MODULE_DIR'] || dataRootOf(base, read(dataRootFileOf(base)) ?? undefined)
  await recordCost({ session, title, brief }, {
    run,
    script: join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'orchestrator', 'scripts', 'dispatch-record.sh'),
    say: line => process.stderr.write(`${line}\n`),
    startBrief: id => {
      const measure = measureFilePath(config, id, moduleDir)
      return keptBrief(read(keptBriefPath(measure)), read(measure)) ?? null
    },
    read,
    registered: () => {
      const closer = process.env['CLAUDE_CODE_SESSION_ID'] ?? ''
      const listed = closer === '' ? '' : read(recordsRegistryPath(stateRoot(process.env), closer)) ?? ''
      // By their real paths: one record registered under two spellings is one record, not two candidates.
      return [...new Set(listed.split('\n').map(line => line.trim()).filter(Boolean).map(path => {
        try {
          return realpathSync(path)
        } catch {
          return path
        }
      }))]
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
