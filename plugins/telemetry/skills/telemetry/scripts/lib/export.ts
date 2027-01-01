// The export: the day files, and every transcript of this machine, its subagents' included, committed to a local
// clone of the logs repository and pushed, each day file and every transcript passed through the
// redaction first. The repository is named only by the environment; its
// address never reaches an output, git's own messages included.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync, closeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readText, update, withLock, writeAtomic } from '../../../../core/store.ts'
import { lockOf } from '../../../../core/store-io.ts'
import { EVENT_SCHEMA, type KindSpec } from '../../../../hooks/schema.ts'
import type { ArchiveItem, ArchiveSource } from './archive.ts'
import { buildManifest } from './manifest.ts'
import { dayFiles, eventsDir, parseEvent } from './store.ts'
import { redactText, redactValue, type EnvSecrets } from './redact.ts'
import { INDEX_DIR, PROJECTS_DIR, schemaFiles, type IndexFile } from './schema-docs.ts'

/** The directory of the repository that holds each machine's day files and transcripts. */
export const MACHINES_DIR = 'machines'

/** The variable that names the logs repository, in the environment or in ~/.env. */
export const REPO_VARIABLE = 'CLAUDE_LOGS_REPO'

export interface GitResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

/** Runs git with `args` in `cwd` (undefined: the caller's directory). */
export type Git = (args: readonly string[], cwd?: string) => GitResult

export interface ExportOptions {
  readonly stateDir: string
  readonly secrets: EnvSecrets
  readonly repo: string | undefined
  readonly machine: string
  readonly git: Git
  /** The kinds the index documents: the declared list unless a caller passes another. */
  readonly kinds?: Readonly<Record<string, KindSpec>>
  /** The file of a session's transcript on this machine; undefined when it is gone. Its redacted copy goes to the repository. */
  readonly transcript?: (session: string) => string | undefined
  /**
   * Every transcript of this machine by its name in the repository (`<session>`, `<session>/subagents/<name>`): the
   * subagents' and those of the sessions no day file names go beside the ones `transcript` gives.
   */
  readonly transcripts?: () => ReadonlyMap<string, string>
  /** What one export takes of the transcripts: the defaults, `MAX_TRANSCRIPT_BYTES` and `MAX_RUN_BYTES`, unless a caller passes another. */
  readonly limits?: { readonly transcriptBytes?: number; readonly runBytes?: number }
  /**
   * The files of closed work the orchestrator's module holds (`archive.ts`): they go to the repository
   * after the same scan, and leave this machine only once the push that carries them is done.
   */
  readonly archive?: ArchiveSource
  /** The time, in milliseconds, against which a transcript's age is read; the clock's unless a caller passes another. */
  readonly now?: () => number
  /** Called before each git command and each transcript: the export is alive, and goes on. */
  readonly heartbeat?: () => void
}

/**
 * The most one file of the repository holds of a transcript, in bytes of its redacted copy: GitHub refuses a file
 * over 100 MB and warns over 50 MB. A longer transcript is cut between two lines into parts, `<name>.jsonl`, then
 * `<name>.2.jsonl` and on: the host only appends, so a part once full is the same at each export.
 */
export const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024

/**
 * The most one push takes of the transcripts' files, in bytes: everything it takes goes in one commit, held with `git add` and `git commit` to the deadline of
 * a git command (300 s, `GIT_TIMEOUT_MS`). The rest goes in the next push, and the day files never wait.
 */
export const MAX_RUN_BYTES = 256 * 1024 * 1024

/**
 * While transcripts wait, one export makes another push until it has run this long: at one push a day, 1,840
 * transcripts (5.2 GB) were waiting on one machine on 2026-12-29. What still waits goes at the next export.
 */
export const MAX_EXPORT_MS = 1_800_000

/**
 * A transcript last written longer ago than this is not copied into the repository: the operator
 * keeps raw transcripts 90 days there, and the host keeps its own file longer (365 days), so a
 * transcript dropped by the yearly rewrite would otherwise be copied back. One the repository holds
 * already and whose file has not changed stays.
 */
export const MAX_TRANSCRIPT_AGE_DAYS = 90

export interface ExportResult {
  readonly lines: string[]
  readonly code: number
  /** The transcripts the push left for another, when it left any. */
  readonly waiting?: number
}

/**
 * A lock not refreshed for this long is a holder that died. A running export refreshes it before each git
 * command (bounded at 300 s, `GIT_TIMEOUT_MS`), each transcript and each of its parts (a read
 * and a redaction of seconds), so what must stay under it is the slowest of those steps, never the whole export.
 */
export const EXPORT_LOCK_STALE_MS = 600_000

/** The logs repository: the environment's value, else ~/.env's. */
export function logsRepo(env: Readonly<Record<string, string | undefined>>, secrets: EnvSecrets): string | undefined {
  const value = env[REPO_VARIABLE] || secrets.get(REPO_VARIABLE)
  return value === undefined || value === '' ? undefined : value
}

/** A machine's directory name in the repository: letters, digits and dashes. */
export function machineName(raw: string): string {
  return raw.split('.')[0]?.replace(/[^A-Za-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'machine'
}

/**
 * The forms git prints the repository's address in, longest first: as given, without its
 * credentials (`https://host/owner/name.git/` in an error), without `.git`, and its path.
 */
export function addressForms(repo: string): string[] {
  const bare = repo.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1')
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(bare)?.[1] ?? /^(?:[^@/:]+@)?[^/:]+:(?!\/)(.+)$/.exec(bare)?.[1]
  const forms = [repo, bare, ...(path?.includes('/') === true ? [path] : [])].flatMap(form => [form, form.replace(/\.git\/?$/, '')])
  return [...new Set(forms)].filter(form => form !== '').sort((a, b) => b.length - a.length)
}

/** Git's output made safe to print: the repository's address hidden in each of its forms, then every secret. */
export function safeOutput(output: string, repo: string, secrets: EnvSecrets): string {
  const hidden = addressForms(repo).reduce((out, form) => out.split(form).join('<logs repository>'), output)
  return redactText(hidden, secrets).text.trim()
}

/** Whether the clone holds a commit `origin/main` lacks: absent there, or another one. */
function unpushed(git: Git, clone: string): boolean {
  const head = git(['rev-parse', '--verify', '--quiet', 'HEAD'], clone)
  if (head.status !== 0) return false
  const remote = git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], clone)
  return remote.status !== 0 || remote.stdout.trim() !== head.stdout.trim()
}

/** Where a transcript is in the repository, relative to its root; `part` over 1 for what follows its first file. */
const transcriptPath = (machine: string, name: string, part = 1): string => `${MACHINES_DIR}/${machine}/transcripts/${name}${part === 1 ? '' : `.${part}`}.jsonl`

/**
 * What stands for a line that is no JSON. Its text is never kept: a value of ~/.env sits in it as
 * JSON wrote it (`\"`, `\\`, `é`), so the redaction, which looks for the value itself, would
 * pass it, and a value cut short is no value at all.
 */
const NOT_JSON_MARK = '[REDACTED:not-json]'

/** What stands for a line longer than a file of the repository may be. */
const TOO_LONG_MARK = '[REDACTED:too-long]'

/**
 * A transcript's line with every secret masked: parsed, and each of its strings redacted
 * at any depth (the same redaction as an event, so a value of ~/.env or a token inside a message
 * is masked wherever it sits). Wrapped, so no field of the line is held to the shape of an event's
 * identifier. A line that is no JSON becomes a mark.
 */
function redactLine(line: string, secrets: EnvSecrets): string {
  if (line.trim() === '') return `${line}\n`
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return `${NOT_JSON_MARK}\n`
  }
  return `${JSON.stringify((redactValue({ line: parsed }, secrets).value as { line: unknown }).line)}\n`
}

/** What a transcript is read by, in bytes: the largest seen held 693 MB, more than one string can. */
const READ_BYTES = 8 * 1024 * 1024

/**
 * A transcript's file redacted, in texts of at most `cap` bytes cut between two lines; one text, empty, for an empty
 * file. The text after the last newline, which the host is still writing, is left for the export that finds it ended.
 * A line over `cap` is a text of its own, and one over 2.5 times that (80 MB, GitHub refusing 100) a mark. Each comes
 * with where its first line starts in the file, and the reading may start at one of these places, `from`.
 */
function* redactedParts(source: string, secrets: EnvSecrets, cap: number, from: number): Generator<{ text: string; at: number }> {
  const fd = openSync(source, 'r')
  try {
    const chunk = Buffer.allocUnsafe(READ_BYTES)
    let position = from
    let at = from
    let next = from
    let rest: Buffer[] = []
    let part: string[] = []
    let bytes = 0
    let given = false
    const readOn = (): number => readSync(fd, chunk, 0, READ_BYTES, position)
    for (let read = readOn(); read > 0; read = readOn()) {
      position += read
      const end = chunk.subarray(0, read).lastIndexOf(10) + 1
      if (end > 0) {
        const lines = Buffer.concat([...rest, chunk.subarray(0, end)]).toString('utf8').split('\n')
        lines.pop()
        rest = []
        for (const line of lines) {
          let redacted = redactLine(line, secrets)
          if (Buffer.byteLength(redacted) > 2.5 * cap) redacted = `${TOO_LONG_MARK}\n`
          const length = Buffer.byteLength(redacted)
          if (part.length > 0 && bytes + length > cap) {
            yield { text: part.join(''), at }
            given = true
            part = []
            bytes = 0
            at = next
          }
          part.push(redacted)
          bytes += length
          next += Buffer.byteLength(line) + 1
        }
      }
      // Copied: the chunk is written over by the next read.
      rest.push(Buffer.from(chunk.subarray(end, read)))
    }
    if (part.length > 0 || !given) yield { text: part.join(''), at }
  } finally {
    closeSync(fd)
  }
}

/** Whether a line of the file starts at `at`: what a place kept from an earlier reading must still be. */
function startsLine(source: string, at: number): boolean {
  const fd = openSync(source, 'r')
  try {
    const byte = Buffer.alloc(1)
    return readSync(fd, byte, 0, 1, at - 1) === 1 && byte[0] === 10
  } finally {
    closeSync(fd)
  }
}

/** The passes of the redaction a stored line is given before it is left out of the exported copy. */
export const REMASK_PASSES = 4

/** A stored line as it is exported: redacted again until a pass changes nothing; undefined when it is no event or never settles. */
function remaskLine(line: string, secrets: EnvSecrets): string | undefined {
  const event = parseEvent(line)
  if (typeof event === 'string') return undefined
  let value: unknown = event
  for (let pass = 0; pass <= REMASK_PASSES; pass++) {
    const next = redactValue(value, secrets)
    if (next.hits.length === 0) return pass === 0 ? line : JSON.stringify(value)
    value = next.value
  }
  return undefined
}

/**
 * A day file's text as it is exported: a line today's redaction would still change (one written
 * under older patterns) is redacted again, and one that cannot be is left out, so no stored line
 * holds the export back or leaves as it is. The store's file is not rewritten.
 */
export function remask(text: string, secrets: EnvSecrets): { text: string; remasked: number; left: number } {
  let remasked = 0
  let left = 0
  const kept = text.split('\n').flatMap(line => {
    const out = line === '' ? line : remaskLine(line, secrets)
    if (out === undefined) left++
    else if (out !== line) remasked++
    return out === undefined ? [] : [out]
  })
  return { text: remasked + left === 0 ? text : kept.join('\n'), remasked, left }
}

/**
 * The index of the repository: the schema pages, the manifest of each day file of the store, and the
 * sessions those name. A manifest points at a session's transcript when `has` says the repository holds it.
 */
function indexFiles(options: ExportOptions, text: (day: string) => string, days: readonly string[], has: (session: string) => boolean): { files: IndexFile[]; sessions: Set<string> } {
  const sessions = new Set<string>()
  const projects = projectsOfSessions(days, text)
  const manifests: IndexFile[] = []
  const views: IndexFile[] = []
  // One day's text in memory at a time: each is read once for its manifest and its project views.
  for (const name of days) {
    const day = name.slice(0, 10)
    const dayText = text(name)
    const manifest = buildManifest({
      day,
      machine: options.machine,
      text: dayText,
      transcript: session => {
        sessions.add(session)
        return has(session) ? transcriptPath(options.machine, session) : undefined
      },
    })
    manifests.push({ path: `${INDEX_DIR}/${options.machine}/${day}.json`, text: `${JSON.stringify(manifest, null, 2)}\n` })
    views.push(...projectViews(options, day, dayText, projects, has))
  }
  return { files: [...schemaFiles(options.kinds ?? EVENT_SCHEMA), ...manifests, ...views], sessions }
}

/** A project's name as a directory name: `owner/name` becomes `owner-name`, in lower case (one repository written in two cases is one directory), and nothing else escapes the directory. */
export function projectDir(project: string): string {
  const name = project.replace(/[^A-Za-z0-9._-]/g, '-').toLowerCase()
  return /^\.+$/.test(name) ? '_' : name
}

/** The project each session names, over every day file, read one at a time: only its `session_start` carries it, and a session outlives a UTC day. */
function projectsOfSessions(days: readonly string[], text: (day: string) => string): Map<string, string> {
  const projects = new Map<string, string>()
  for (const day of days) {
    for (const line of text(day).split('\n')) {
      try {
        const e = JSON.parse(line) as { session?: unknown; project?: unknown }
        if (typeof e.session === 'string' && typeof e.project === 'string') projects.set(e.session, e.project)
      } catch {
        // A line that is no JSON names no project.
      }
    }
  }
  return projects
}

/**
 * A day's manifest once per project: the same manifest as the day's, built from the events of the
 * sessions that name that project (`projects`, read over every day), at `index/projects/<owner-name>/<machine>/<day>.json`.
 * A session naming none is in no project's view.
 */
function projectViews(options: ExportOptions, day: string, text: string, projects: ReadonlyMap<string, string>, has: (session: string) => boolean): IndexFile[] {
  const lines = text.split('\n').filter(line => line.trim() !== '')
  const parsed = lines.map(line => {
    try {
      const e = JSON.parse(line) as { session?: unknown }
      return typeof e.session === 'string' ? e.session : undefined
    } catch {
      return undefined
    }
  })
  const byDirectory = new Map<string, string[]>()
  parsed.forEach((session, i) => {
    const project = session === undefined ? undefined : projects.get(session)
    if (project === undefined) return
    const directory = projectDir(project)
    const own = byDirectory.get(directory)
    if (own === undefined) byDirectory.set(directory, [lines[i] ?? ''])
    else own.push(lines[i] ?? '')
  })
  return [...byDirectory].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([directory, own]): IndexFile => ({
    path: `${PROJECTS_DIR}/${directory}/${options.machine}/${day}.json`,
    text: `${JSON.stringify(buildManifest({ day, machine: options.machine, text: own.join('\n'), transcript: session => (has(session) ? transcriptPath(options.machine, session) : undefined) }), null, 2)}\n`,
  }))
}

/** The secrets an index would carry, one line each; none when it is clean. */
const leaksOf = (index: readonly IndexFile[], secrets: EnvSecrets): string[] =>
  index.flatMap(file => [...new Set(redactText(file.text, secrets).hits)].map(pattern => `  ${file.path}: ${pattern}`))

const refusal = (leaks: readonly string[]): ExportResult => ({ lines: [`export refused: the index would carry ${leaks.length} secret(s), nothing pushed`, ...leaks], code: 1 })

/** Replaces the generated index of `machine` in the clone: schema pages, the machine's manifests and its slice of each project's view, nothing stale left. */
function writeIndex(clone: string, machine: string, files: readonly IndexFile[]): void {
  rmSync(join(clone, INDEX_DIR, 'schema'), { recursive: true, force: true })
  rmSync(join(clone, INDEX_DIR, machine), { recursive: true, force: true })
  const projects = join(clone, PROJECTS_DIR)
  if (existsSync(projects)) for (const project of readdirSync(projects)) rmSync(join(projects, project, machine), { recursive: true, force: true })
  for (const file of files) {
    const path = join(clone, file.path)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, file.text)
  }
}

/** Why a read or a write failed, as the error's code. */
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'unreadable'

/** What a transcript's file was when its copy was pushed: unchanged, it is not read again. */
interface Stamp {
  readonly size: number
  readonly mtimeMs: number
  /** Its last part, and where that one starts in the file: a transcript only grows, so the parts before it stand. */
  readonly last?: { readonly part: number; readonly at: number }
}

const STAMPS_FILE = 'export-transcripts.json'

/** The stamps of the copies pushed, by session; none when the file is absent or no stamps (everything is then copied again). */
function readStamps(stateDir: string): Map<string, Stamp> {
  const stamps = new Map<string, Stamp>()
  let parsed: unknown
  try {
    parsed = JSON.parse(readText(join(stateDir, STAMPS_FILE)) ?? '{}')
  } catch {
    return stamps
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return stamps
  for (const [session, entry] of Object.entries(parsed)) {
    const { size, mtimeMs, last } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
    if (typeof size !== 'number' || typeof mtimeMs !== 'number') continue
    const { part, at } = (typeof last === 'object' && last !== null ? last : {}) as Record<string, unknown>
    stamps.set(session, { size, mtimeMs, ...(Number.isInteger(part) && Number.isInteger(at) ? { last: { part: part as number, at: at as number } } : {}) })
  }
  return stamps
}

const writeStamps = (stateDir: string, stamps: ReadonlyMap<string, Stamp>): void => writeAtomic(join(stateDir, STAMPS_FILE), `${JSON.stringify(Object.fromEntries(stamps))}\n`)

/** The file of the telemetry directory that lists the sessions whose transcript stays on this machine. */
export const EXCLUDED_FILE = 'transcripts-excluded'

/** The session ids, or their prefixes of 8 characters and more, that file lists: one a line, `#` opening a comment; none when it is absent. */
function excludedSessions(stateDir: string): string[] {
  return (readText(join(stateDir, EXCLUDED_FILE)) ?? '').split('\n').map(line => line.replace(/#.*$/, '').trim()).filter(entry => entry.length >= 8)
}

interface Copied {
  /** The names of the transcripts in the repository after this export. */
  readonly exported: ReadonlySet<string>
  /** How many transcripts were written to the clone, and their files there, a long one in several. */
  readonly count: number
  readonly written: readonly string[]
  /** The stamp of each exported transcript's file. */
  readonly stamps: ReadonlyMap<string, Stamp>
  /** How many wait for another push. */
  readonly waiting: number
  /** What to say of the transcripts left out, for the result. */
  readonly notes: readonly string[]
}

/**
 * Copies each transcript of `files` (its file by its name in the repository) redacted into the clone. One of a session
 * listed in `EXCLUDED_FILE`, a subagent's included, is left out and counted. A transcript that cannot be read or
 * redacted is skipped and named; one beyond the push's bound waits for the next; one the repository holds and whose
 * file has not changed since is left as it is. None holds the day files back. Answers what was copied, or the line of a
 * failure of the clone itself.
 */
function copyTranscripts(options: ExportOptions, clone: string, files: ReadonlyMap<string, string>, stamped: ReadonlyMap<string, Stamp>, held: ReadonlySet<string>): Copied | string {
  const cap = options.limits?.transcriptBytes ?? MAX_TRANSCRIPT_BYTES
  const bound = options.limits?.runBytes ?? MAX_RUN_BYTES
  const exported = new Set<string>()
  const stamps = new Map<string, Stamp>()
  const notes: string[] = []
  const written: string[] = []
  let count = 0
  let taken = 0
  let waiting = 0
  let waitingBytes = 0
  let old = 0
  let excluded = 0
  const listed = excludedSessions(options.stateDir)
  const oldest = (options.now ?? Date.now)() - MAX_TRANSCRIPT_AGE_DAYS * 86_400_000
  for (const name of [...files.keys()].sort()) {
    options.heartbeat?.()
    const source = files.get(name) ?? ''
    if (listed.some(entry => name.startsWith(entry))) {
      excluded++
      continue
    }
    const skip = (reason: string): void => void notes.push(`export: transcript ${name} skipped (${reason})`)
    let stamp: Stamp
    try {
      const { size, mtimeMs } = statSync(source)
      stamp = { size, mtimeMs }
    } catch (error) {
      skip(codeOf(error))
      continue
    }
    const before = stamped.get(name)
    if (before?.size === stamp.size && before.mtimeMs === stamp.mtimeMs && held.has(transcriptPath(options.machine, name))) {
      exported.add(name)
      stamps.set(name, before)
      continue
    }
    if (stamp.mtimeMs < oldest) {
      old++
      continue
    }
    // Grown since: the full parts the repository holds are the same, and only the last one is read on. A long session's
    // whole transcript was redacted again each day, 800 MB and 18 minutes of a core on 2027-01-01.
    let last = { part: 1, at: 0 }
    try {
      if (before?.last !== undefined && before.last.part > 1 && stamp.size >= before.size && held.has(transcriptPath(options.machine, name, before.last.part - 1))
        && startsLine(source, before.last.at)) last = { ...before.last }
    } catch { /* unreadable: the reading below says so */ }
    const size = stamp.size - last.at
    if (taken > 0 && taken + size > bound) {
      waiting++
      waitingBytes += size
      continue
    }
    taken += size
    const first = last.part
    const parts = redactedParts(source, options.secrets, cap, last.at)
    const paths: string[] = []
    let failed: string | undefined
    for (;;) {
      options.heartbeat?.()
      let next: IteratorResult<{ text: string; at: number }>
      try {
        next = parts.next()
      } catch (error) {
        failed = (error as NodeJS.ErrnoException).code ?? `redaction failed: ${error instanceof Error ? error.name : 'error'}`
        break
      }
      if (next.done === true) break
      last = { part: first + paths.length, at: next.value.at }
      const path = transcriptPath(options.machine, name, last.part)
      try {
        const file = join(clone, path)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, next.value.text)
      } catch (error) {
        return `export failed at transcript ${name} (${codeOf(error)})`
      }
      paths.push(path)
    }
    // The parts written before the failure are pushed as they are; with no stamp, the next export copies it all again.
    written.push(...paths)
    if (failed !== undefined) {
      skip(failed)
      continue
    }
    exported.add(name)
    stamps.set(name, { ...stamp, last })
    count++
  }
  if (excluded > 0) notes.push(`export: ${excluded} transcript(s) listed in ${EXCLUDED_FILE} left on this machine`)
  if (old > 0) notes.push(`export: ${old} transcript(s) last written over ${MAX_TRANSCRIPT_AGE_DAYS} days ago left out`)
  if (waiting > 0) notes.push(`export: ${waiting} transcript(s) left for the next push (${waitingBytes} bytes; one takes up to ${bound})`)
  return { exported, count, written, stamps, waiting, notes }
}

/** The archive's plan; a failure to make it is said, and the export goes on without an archive. */
function planOf(options: ExportOptions, machine: string): { readonly items: readonly ArchiveItem[]; readonly kept: number; readonly notes: readonly string[] } {
  try {
    return options.archive?.(machine, (options.now ?? Date.now)()) ?? { items: [], kept: 0, notes: [] }
  } catch (error) {
    return { items: [], kept: 0, notes: [`export: the archive was skipped (${codeOf(error)})`] }
  }
}

/** What the archive scan leaves of a plan: the files to export, those it holds back, and what to say of them. */
interface Scanned {
  readonly items: readonly ArchiveItem[]
  readonly kept: number
  readonly notes: readonly string[]
}

/** Every string, key or value, of the JSON a text holds whole or line by line: a value the text stores escaped is read as it is. */
function jsonStrings(body: string): string[] {
  const out: string[] = []
  const walk = (value: unknown): void => {
    if (typeof value === 'string') out.push(value)
    else if (Array.isArray(value)) value.forEach(walk)
    else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        out.push(key)
        walk(item)
      }
    }
  }
  try {
    walk(JSON.parse(body))
    return out
  } catch { /* not one document: its lines may each be one */ }
  for (const line of body.split('\n')) {
    if (line === '') continue
    try {
      walk(JSON.parse(line))
    } catch { /* a line that is no JSON is read as the text it is */ }
  }
  return out
}

/**
 * The plan's files held to the secret scan, as the index is: one with a hit stays where it is and
 * is named with the patterns it matched, never a value; the rest are exported.
 */
function scanArchive(plan: { readonly items: readonly ArchiveItem[]; readonly kept: number; readonly notes: readonly string[] }, secrets: EnvSecrets): Scanned {
  const items: ArchiveItem[] = []
  const notes = [...plan.notes]
  let kept = plan.kept
  for (const item of plan.items) {
    const body = item.body.toString('utf8')
    const hits = [...new Set([...redactText(body, secrets).hits, ...jsonStrings(body).flatMap(each => redactText(each, secrets).hits)])]
    if (hits.length === 0) {
      items.push(item)
      continue
    }
    kept++
    notes.push(`export: ${item.rel} left in place (secret pattern: ${hits.join(', ')})`)
  }
  return { items, kept, notes }
}

/**
 * Writes the archive's files into the clone. A ledger month joins the lines the repository holds
 * of it already, in their order, each once: the lines that left the machine earlier are not here.
 * A file that cannot be written is left out and named; the day files never wait on it.
 */
function writeArchive(clone: string, scanned: Scanned): Scanned {
  const items: ArchiveItem[] = []
  const notes = [...scanned.notes]
  for (const item of scanned.items) {
    try {
      const file = join(clone, item.rel)
      mkdirSync(dirname(file), { recursive: true })
      if (item.lines === undefined) {
        writeFileSync(file, item.body)
      } else {
        const held = (readText(file) ?? '').split('\n').filter(line => line !== '')
        writeFileSync(file, `${[...new Set([...held, ...item.lines])].join('\n')}\n`)
      }
      items.push(item)
    } catch (error) {
      notes.push(`export: ${item.rel} left in place (not written to the clone: ${codeOf(error)})`)
    }
  }
  return { items, kept: scanned.kept + scanned.items.length - items.length, notes }
}

/** What leaving the machine came to: how many files went, and why each of the others, pushed all the same, stays. */
interface Removal {
  readonly removed: number
  /** The files pushed that a live session still reads: copied, never removed. */
  readonly copied: number
  readonly stays: readonly string[]
}

/**
 * Removes from this machine the archive's files the repository holds, as pushed: the clone's HEAD is
 * what the remote has (the push was done, or nothing was left to push), the file is in its tree and
 * its bytes are the local file's, and the same plan made again still names it. A ledger month's
 * lines leave their archive under its lock, the lines that came in meanwhile staying. Where a
 * file goes is written first, in the file its item names. A file that stays is named with its
 * reason, and the next export tries it again.
 */
function removeArchived(options: ExportOptions, git: Git, clone: string, items: readonly ArchiveItem[], machine: string): Removal {
  if (items.length === 0) return { removed: 0, copied: 0, stays: [] }
  const roots = [...new Set(items.map(item => item.rel.split('/')[0] ?? ''))]
  // NUL-separated: git quotes a name with a non-ASCII or control character otherwise.
  const listed = git(['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...roots], clone)
  if (listed.status !== 0) return { removed: 0, copied: items.filter(item => item.stays !== undefined).length, stays: items.filter(item => item.stays === undefined).map(item => `export: ${item.rel} stays on this machine (the repository's tree could not be listed)`) }
  const held = new Set(listed.stdout.split('\0'))
  const still = new Set(planOf(options, machine).items.map(item => item.rel))
  let removed = 0
  let copied = 0
  const stays: string[] = []
  for (const item of items) {
    options.heartbeat?.()
    if (item.stays !== undefined) {
      copied++
      continue
    }
    const stay = (reason: string): void => void stays.push(`export: ${item.rel} stays on this machine (${reason})`)
    if (!held.has(item.rel)) {
      stay('not in the repository\'s tree')
      continue
    }
    if (!still.has(item.rel)) {
      stay('no longer a closed row\'s alone')
      continue
    }
    try {
      if (item.lines === undefined) {
        if (!readFileSync(item.source).equals(readFileSync(join(clone, item.rel)))) {
          stay('changed since it was copied')
          continue
        }
        if (item.said !== undefined) appendFileSync(item.said, `${new Date((options.now ?? Date.now)()).toISOString()} ${item.source} -> ${join(clone, item.rel)}\n`)
        rmSync(item.source)
        if (item.dir !== undefined) {
          try {
            rmdirSync(item.dir)
          } catch { /* the directory still holds a file that stays */ }
        }
      } else {
        const gone = new Set(item.lines)
        if (!existsSync(item.source)) continue
        update(item.source, current => (current ?? '').split('\n').filter(line => line !== '' && !gone.has(line)).map(line => `${line}\n`).join(''))
      }
      removed++
    } catch (error) {
      stay(`not removed: ${codeOf(error)}`)
    }
  }
  return { removed, copied, stays }
}

/** The archive's line of the result: files exported, removed from this machine, kept (those held back, and those pushed that stay); and what was said of each. */
function archiveLines(scanned: Scanned, removal: Removal): string[] {
  if (scanned.items.length + scanned.kept === 0) return []
  return [`export: archive: ${scanned.items.length} file(s) exported, ${removal.removed} removed from this machine, ${scanned.kept + removal.copied + removal.stays.length} kept`, ...scanned.notes, ...removal.stays]
}

/**
 * Limits what the clone checks out, and so what it downloads (a partial clone fetches a file's content
 * to check it out), to what the export reads or removes and this machine's own files, bar its
 * transcripts, which it only writes. A clone made whole is limited the same way. The patterns are
 * written by hand: git 2.34 has no `sparse-checkout set --no-cone`.
 */
function limitCheckout(git: Git, clone: string, machine: string): GitResult {
  const own = `/${MACHINES_DIR}/${machine}/`
  const patterns = [own, `!${own}transcripts/`, `/${INDEX_DIR}/README.md`, `/${INDEX_DIR}/schema.json`, `/${INDEX_DIR}/schema/`, `/${INDEX_DIR}/${machine}/`, `/${PROJECTS_DIR}/*/${machine}/`, `/*/*/${machine}/`]
  mkdirSync(join(clone, '.git', 'info'), { recursive: true })
  writeFileSync(join(clone, '.git', 'info', 'sparse-checkout'), `${patterns.join('\n')}\n`)
  const sparse = git(['config', 'core.sparseCheckout', 'true'], clone)
  return sparse.status !== 0 ? sparse : git(['config', 'core.sparseCheckoutCone', 'false'], clone)
}

/** The most paths one git command is given: a command line has a bounded length (1 MB on macOS). */
const PATHS_PER_COMMAND = 300

/** Runs git with `args` over `paths`, a batch at a time: every output joined, or the first command that failed. */
function inBatches(git: Git, clone: string, args: readonly string[], paths: readonly string[]): GitResult {
  let stdout = ''
  for (let at = 0; at < paths.length; at += PATHS_PER_COMMAND) {
    const result = git([...args, '--', ...paths.slice(at, at + PATHS_PER_COMMAND)], clone)
    if (result.status !== 0) return result
    stdout += result.stdout
  }
  return { status: 0, stdout, stderr: '' }
}

/** The files of `written` the clone's index does not hold as they are on disk, or the git command that could not say. */
function notStaged(git: Git, clone: string, written: readonly string[]): readonly string[] | GitResult {
  const hashed = inBatches(git, clone, ['hash-object'], written)
  if (hashed.status !== 0) return hashed
  // NUL-separated: git quotes a name with a non-ASCII character otherwise.
  const listed = inBatches(git, clone, ['ls-files', '--stage', '-z'], written)
  if (listed.status !== 0) return listed
  const staged = new Map(listed.stdout.split('\0').map(entry => [entry.slice(entry.indexOf('\t') + 1), entry.split(' ')[1]]))
  const ids = hashed.stdout.split('\n')
  // macOS: git records a decomposed file name composed.
  return written.filter((path, i) => (staged.get(path) ?? staged.get(path.normalize())) !== ids[i])
}

/**
 * The directory beside the clone where each day file's exported copy waits, so one export holds a
 * single day's text in memory (the store held 423 MB of day files on one machine): made anew by
 * each export, removed when it ends.
 */
export const STAGING_DIR = 'export-staging'

/** Exports the store; answers the lines to print and the exit code. */
export function exportStore(options: ExportOptions): ExportResult {
  const staging = join(options.stateDir, STAGING_DIR)
  rmSync(staging, { recursive: true, force: true })
  try {
    return exportStaged(options, staging)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** The export, each day file's exported copy written to `staging` and read back from it a day at a time. */
function exportStaged(options: ExportOptions, staging: string): ExportResult {
  const { stateDir, secrets, repo, machine } = options
  const git: Git = (args, cwd) => {
    options.heartbeat?.()
    return options.git(args, cwd)
  }
  const events = eventsDir(stateDir)
  if (repo === undefined) return { lines: [`export: ${REPO_VARIABLE} is not set; the events stay local in ${events}, nothing pushed`], code: 0 }
  const days = dayFiles(events)
  // What leaves is each day file through today's redaction: the index is made from it, and it is what is copied.
  let remasked = 0
  let left = 0
  if (days.length > 0) mkdirSync(staging, { recursive: true, mode: 0o700 })
  for (const day of days) {
    options.heartbeat?.()
    const out = remask(readFileSync(join(events, day), 'utf8'), secrets)
    writeFileSync(join(staging, day), out.text, { mode: 0o600 })
    remasked += out.remasked
    left += out.left
  }
  const text = (day: string): string => readFileSync(join(staging, day), 'utf8')
  const masked = remasked + left > 0 ? [`export: ${remasked} stored line(s) redacted again in the exported copy, ${left} left out of it`] : []
  let scanned = scanArchive(planOf(options, machine), secrets)
  if (days.length === 0 && scanned.items.length === 0) return { lines: ['export: no event recorded yet, nothing pushed', ...archiveLines(scanned, { removed: 0, copied: 0, stays: [] })], code: 0 }
  // The index is generated from the same events, and held to the same scan before anything is cloned:
  // as planned, every transcript here in the repository; it is made again once the copy says which are.
  const planned = indexFiles(options, text, days, session => options.transcript?.(session) !== undefined)
  const leaks = leaksOf(planned.files, secrets)
  if (leaks.length > 0) return refusal(leaks)
  const clone = join(stateDir, 'export')
  const fail = (step: string, result: GitResult): ExportResult => ({
    lines: [`export failed at ${step} (git exit ${result.status}): ${safeOutput(`${result.stderr}\n${result.stdout}`, repo, secrets)}`],
    code: 1,
  })
  if (!existsSync(join(clone, '.git'))) {
    // Without the files' contents: the checkout below asks for those it needs, not the other machines'.
    const cloned = git(['clone', '--quiet', '--filter=blob:none', '--no-checkout', repo, clone])
    if (cloned.status !== 0) return fail('clone', cloned)
  } else {
    // A clone made for an earlier value of the variable pushes to the repository named now.
    const pointed = git(['remote', 'set-url', 'origin', repo], clone)
    if (pointed.status !== 0) return fail('remote set-url', pointed)
  }
  const limited = limitCheckout(git, clone, machine)
  if (limited.status !== 0) return fail('config', limited)
  const fetched = git(['fetch', '--quiet', '--filter=blob:none', 'origin'], clone)
  if (fetched.status !== 0) return fail('fetch', fetched)
  if (git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], clone).status === 0) {
    const reset = git(['checkout', '--quiet', '-B', 'main', 'origin/main'], clone)
    if (reset.status !== 0) return fail('checkout', reset)
  } else {
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], clone)
  }
  const target = join(clone, MACHINES_DIR, machine)
  mkdirSync(target, { recursive: true })
  for (const day of days) copyFileSync(join(staging, day), join(target, day))
  // The copies the repository holds now: a transcript is left alone only when its copy is there and its file is as pushed.
  const listed = git(['ls-tree', '-r', '--name-only', 'HEAD', '--', `${MACHINES_DIR}/${machine}/transcripts`], clone)
  const held = new Set(listed.status === 0 ? listed.stdout.split('\n') : [])
  const stamped = readStamps(stateDir)
  const files = new Map(options.transcripts?.())
  // The file `transcript` gives a session is the one its manifests point at.
  const offered = [...planned.sessions].filter(session => {
    const source = options.transcript?.(session)
    if (source !== undefined) files.set(session, source)
    return source !== undefined
  })
  const copied = copyTranscripts(options, clone, files, stamped, held)
  if (typeof copied === 'string') return { lines: [copied], code: 1 }
  const counted = `${days.length} day file(s)${copied.count > 0 ? ` and ${copied.count} transcript(s)` : ''}${scanned.items.length > 0 ? `, ${scanned.items.length} archived file(s)` : ''}`
  let index = planned.files
  if (offered.some(session => !copied.exported.has(session))) {
    // A manifest points at the transcript the repository holds, never at one that was skipped.
    index = indexFiles(options, text, days, session => copied.exported.has(session)).files
    const again = leaksOf(index, secrets)
    if (again.length > 0) return refusal(again)
  }
  // With no day file the machine's index is not rewritten: what the repository holds of it stays.
  if (days.length > 0) writeIndex(clone, machine, index)
  scanned = writeArchive(clone, scanned)
  const projects = [...new Set(scanned.items.map(item => item.rel.split('/')[0] ?? ''))]
  // A transcript the repository holds is marked checked out: git 2.34 leaves its rewrite out unsaid otherwise.
  const marked = inBatches(git, clone, ['update-index', '--no-skip-worktree'], copied.written.filter(path => held.has(path)))
  if (marked.status !== 0) return fail('update-index', marked)
  // Forced: an ignore rule of the clone or the machine matching a day file would leave it out unsaid.
  // Sparse: the transcripts are outside the checkout.
  const added = git(['add', '--sparse', '--force', '--', ...[join(MACHINES_DIR, machine), INDEX_DIR, ...projects].filter(path => existsSync(join(clone, path)))], clone)
  if (added.status !== 0) return fail('add', added)
  // What is counted as pushed, and what leaves this machine, is what the commit holds.
  const missed = notStaged(git, clone, [...copied.written, ...scanned.items.map(item => item.rel)])
  if ('status' in missed) return fail('index check', missed)
  if (missed.length > 0) return { lines: [`export failed at add: ${missed.length} file(s) written to the clone are not in its index, nothing pushed`], code: 1 }
  if (git(['diff', '--cached', '--quiet'], clone).status !== 0) {
    const committed = git(['commit', '--quiet', '-m', `chore(telemetry): ${machine}, ${counted} up to ${days[days.length - 1]?.slice(0, 10) ?? ''}`], clone)
    if (committed.status !== 0) return fail('commit', committed)
  } else if (!unpushed(git, clone)) {
    writeStamps(stateDir, new Map([...stamped, ...copied.stamps]))
    const gone = removeArchived(options, git, clone, scanned.items, machine)
    return { lines: ['export: the logs repository already holds every event, nothing pushed', ...masked, ...copied.notes, ...archiveLines(scanned, gone)], code: 0 }
  }
  // HEAD now holds a commit main lacks: the new files, or a former export's commit whose push was refused.
  const push = (): GitResult => git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], clone)
  let sent = push()
  // Another machine pushed while this one copied: each writes its own directories, so its commits join as they are.
  for (let again = 0; again < 3 && sent.status !== 0; again++) {
    const before = git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], clone).stdout
    if (git(['fetch', '--quiet', '--filter=blob:none', 'origin'], clone).status !== 0) break
    if (git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], clone).stdout === before) break
    if (git(['merge', '--quiet', '--no-edit', 'origin/main'], clone).status !== 0) {
      git(['merge', '--abort'], clone)
      break
    }
    sent = push()
  }
  if (sent.status !== 0) {
    // A partial clone cannot copy the former repository's history to one that holds none of it.
    const emptied = git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], clone).status === 0 && git(['ls-remote', '--exit-code', 'origin', 'refs/heads/main'], clone).status === 2
    return fail(emptied ? 'push (the repository has no main and this clone lacks history: delete telemetry/export)' : 'push', sent)
  }
  writeStamps(stateDir, new Map([...stamped, ...copied.stamps]))
  const gone = removeArchived(options, git, clone, scanned.items, machine)
  return { lines: [`export: ${counted} of ${machine} pushed to the logs repository`, ...masked, ...copied.notes, ...archiveLines(scanned, gone)], code: 0, ...(copied.waiting > 0 ? { waiting: copied.waiting } : {}) }
}

/** Marks `lock` as held a moment longer: its age is what tells a holder that died from one that works. */
function refreshLock(lock: string): void {
  try {
    const now = new Date()
    utimesSync(lock, now, now)
  } catch (error) {
    // The lock is gone (taken over, or removed): there is nothing to refresh, and the export is not the one to say so.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/**
 * The export, one at a time on this machine: it takes the lock beside the clone and waits for it up to
 * `waitMs`. A holder is a session's export running; when the lock stays held, nothing is pushed.
 * `when`, asked once the lock is held, declines the export by answering false (`skipped`).
 */
export function exportExclusive(
  options: ExportOptions,
  lock: { readonly waitMs: number; readonly when?: () => boolean },
): ExportResult & { readonly busy: boolean; readonly skipped?: true } {
  const name = join(options.stateDir, 'export')
  try {
    return withLock(name, () => {
      if (lock.when?.() === false) return { lines: [], code: 0, busy: false, skipped: true as const }
      const heartbeat = (): void => {
        refreshLock(lockOf(name))
        options.heartbeat?.()
      }
      const clock = options.now ?? Date.now
      const started = clock()
      let result = exportStore({ ...options, heartbeat })
      const pushed: string[] = []
      while (result.code === 0 && result.waiting !== undefined && clock() - started < MAX_EXPORT_MS) {
        pushed.push(result.lines[0] ?? '')
        result = exportStore({ ...options, heartbeat })
      }
      return { ...result, lines: [...pushed, ...result.lines], busy: false }
    }, { waitMs: lock.waitMs, staleMs: EXPORT_LOCK_STALE_MS })
  } catch (error) {
    if (error instanceof Error && /stayed locked/.test(error.message)) return { lines: ['export: another export is running, nothing pushed'], code: 1, busy: true }
    throw error
  }
}
