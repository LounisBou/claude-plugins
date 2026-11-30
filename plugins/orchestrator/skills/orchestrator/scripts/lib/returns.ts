// The returns of a subject, counted by code. A subject is a code anchor, `file::top-level function`, that
// the non-test diff of a pull request closing a row touches. A return is a defect-class row closed on an
// anchor another one fixed in the 7 days before it, or one marked escaped. At 3 returns on one anchor in
// 7 days, a line says to step back before a 4th fix: a signal, nothing is refused. Pure: the reading of
// the record and of the pull requests is the caller's (dispatch-record.ts, `returns`).
import { prRefsOf } from '../../../../core/learning.ts'

export const RETURN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
export const RETURN_THRESHOLD = 3

const CODE = /\.(?:[cm]?[jt]sx?|py|sh|bash|php)$/
const TESTS = /(?:^|\/)(?:tests?|__tests__|fixtures|evals)\/|\.(?:spec|test)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$|Test\.php$/
const SHELL = /\.(?:sh|bash)$/
// A copy a script writes from a source: its functions are the source's, counted there.
const GENERATED = /Generated from |@generated/

// A top-level definition, its name captured: functions and classes, an arrow or function constant.
const DEFINITIONS: readonly RegExp[] = [
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\b\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^(?:export\s+)?(?:default\s+)?(?:abstract\s+|final\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::.+?)?\s=\s*(?:async\s+)?(?:function\b|[A-Za-z_$][\w$]*\s*=>|(?:<.*?>\s*)?\((?:.*=>|\s*$))/,
  /^([A-Za-z_][\w-]*)\s*\(\)\s*\{?/,
]
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#)/
// A bracket closing a top-level block, alone on its line: `}`, `})`. One followed by more (`): void {`) goes on.
const CLOSER = /^[)\]}]+[;,)\]]*\s*(?:(?:\/\/|#).*)?$/
// What a line at column 0 may start with and leave the definition open: a signature or a block going on.
const GOES_ON = /^(?:\s|[)\]}{@])/

/** Where a line leaves the reading: the definition it belongs to, then the one open after it. */
function step(open: string | null, line: string, shell: boolean): { own: string | null; after: string | null } {
  const same = { own: open, after: open }
  if (line === '' || COMMENT.test(line)) return same
  if (CLOSER.test(line)) return { own: open, after: null }
  for (const definition of DEFINITIONS) {
    const name = definition.exec(line)?.[1]
    if (name !== undefined) return { own: name, after: name }
  }
  // In a shell script only the closing brace ends a function: a heredoc's text starts at column 0.
  return GOES_ON.test(line) || shell ? same : { own: null, after: null }
}

interface Hunk {
  /** The lines of the head file before the hunk. */
  readonly before: number
  readonly lines: string[]
}

interface FileDiff {
  readonly path: string
  readonly deleted: boolean
  readonly hunks: Hunk[]
}

/** The files of a unified diff, as `git diff` writes it, each with its hunks. */
function filesOf(diff: string): FileDiff[] {
  const files: FileDiff[] = []
  let hunk: Hunk | undefined
  let left = 0
  let right = 0
  for (const line of diff.split('\n')) {
    if (hunk !== undefined && (left > 0 || right > 0)) {
      if (line.startsWith('\\')) continue
      if (!line.startsWith('+')) left--
      if (!line.startsWith('-')) right--
      hunk.lines.push(line)
      continue
    }
    const file = /^diff --git a\/.+? b\/(.+)$/.exec(line)?.[1]
    if (file !== undefined) {
      files.push({ path: file, deleted: false, hunks: [] })
      continue
    }
    const current = files.at(-1)
    if (current === undefined) continue
    if (line === '+++ /dev/null') files[files.length - 1] = { ...current, deleted: true }
    const at = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (at === null) continue
    left = Number(at[1] ?? 1)
    right = Number(at[3] ?? 1)
    // A hunk that adds nothing names the line it follows; any other, its own first line.
    hunk = { before: right === 0 ? Number(at[2]) : Number(at[2]) - 1, lines: [] }
    current.hunks.push(hunk)
  }
  return files
}

const isAnchored = (path: string): boolean => CODE.test(path) && !TESTS.test(path)

/** The files of the diff whose functions may be anchors: code that is no test. */
export function anchoredPaths(diff: string): { path: string; deleted: boolean }[] {
  return filesOf(diff).filter(file => isAnchored(file.path)).map(({ path, deleted }) => ({ path, deleted }))
}

/**
 * The anchors a diff touches, sorted: each changed line of code, blank and comment lines aside, held by a
 * top-level function or class. `head` is a file as the pull request leaves it, which says what holds the
 * lines before a hunk; a deleted file has none.
 */
export function anchorsOf(diff: string, head: (path: string) => string | undefined): string[] {
  const found = new Set<string>()
  for (const file of filesOf(diff)) {
    if (!isAnchored(file.path)) continue
    const lines = (file.deleted ? '' : head(file.path) ?? '').split('\n')
    if (lines.slice(0, 3).some(line => GENERATED.test(line))) continue
    const shell = SHELL.test(file.path)
    for (const hunk of file.hunks) {
      let open: string | null = null
      for (const line of lines.slice(0, hunk.before)) open = step(open, line, shell).after
      // The two sides read apart: a removed definition opens nothing in the file the pull request leaves.
      let was = open
      let is = open
      for (const marked of hunk.lines) {
        const mark = marked.charAt(0)
        const line = marked.slice(1)
        const removed = step(was, line, shell)
        const added = step(is, line, shell)
        if (mark !== '+') was = removed.after
        if (mark !== '-') is = added.after
        if (mark !== '+' && mark !== '-') continue
        const own = mark === '-' ? removed.own : added.own
        if (own !== null && line.trim() !== '' && !COMMENT.test(line)) found.add(`${file.path}::${own}`)
      }
    }
  }
  return [...found].sort()
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The pull requests that close a row: its surface's and its verdict's; else those its note says merged. */
export function closingRefs(row: Readonly<Record<string, unknown>>): string[] {
  const surface = row['surface']
  const shown = typeof surface === 'object' && surface !== null && 'pr' in surface ? textOf(surface.pr) : ''
  const named = [...new Set(prRefsOf(`${shown} ${textOf(row['verdict'])}`))]
  return named.length > 0 ? named : [...new Set(textOf(row['note']).match(/[\w./-]+#\d+(?= merged\b)/g) ?? [])]
}

/** A defect-class row closed: when, whether marked escaped, the pull requests closing it and their anchors. */
export interface Fix {
  readonly id: number
  readonly closed: number
  readonly escaped: boolean
  readonly prs: readonly string[]
  readonly anchors: readonly string[]
}

export interface Crossing {
  readonly anchor: string
  readonly rows: readonly number[]
}

const apart = (a: Fix, b: Fix): boolean => !a.prs.some(pr => b.prs.includes(pr))

/** The anchors with 3 returns or more in the 7 days up to `now`, each with the rows that returned. */
export function crossings(fixes: readonly Fix[], now: number): Crossing[] {
  const ordered = [...fixes].sort((a, b) => a.closed - b.closed || a.id - b.id)
  const found: Crossing[] = []
  for (const anchor of [...new Set(ordered.flatMap(fix => fix.anchors))].sort()) {
    const touching = ordered.filter(fix => fix.anchors.includes(anchor) && fix.closed <= now)
    const returned: Fix[] = []
    touching.forEach((fix, at) => {
      if (fix.closed <= now - RETURN_WINDOW_MS) return
      const again = touching.slice(0, at).some(prior => fix.closed - prior.closed <= RETURN_WINDOW_MS && apart(prior, fix))
      // Two rows one pull request closed are one fix, so one return.
      if ((fix.escaped || again) && returned.every(other => apart(other, fix))) returned.push(fix)
    })
    if (returned.length >= RETURN_THRESHOLD) found.push({ anchor, rows: returned.map(fix => fix.id) })
  }
  return found
}

export function warningLine({ anchor, rows }: Crossing): string {
  return `Return signal: ${rows.length} returns in 7 days on ${anchor} (rows ${rows.join(', ')}): step back before a 4th fix (nothing is refused).`
}
