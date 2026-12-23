// When a pull request needs no E2E record. Two routes, both decided here as pure functions:
// - its files hold no runtime (documentation, tests, CI configuration, prompt text, a plugin
//   manifest whose version alone moves), and a not-applicable E2E record giving the reason is
//   accepted for it;
// - the operator exempted its repository, every pull request or those a rule names (labels,
//   paths), in one file per repository under the plugin's data directory. A lane with no review
//   is an object apart, of the same shape with `review`, in a file of its own beside it: it excuses
//   the review and E2E of the pull requests every rule it gives holds for, which then owe green CI alone.
// register.ts reads GitHub and the files, and answers the calls.

import { RECORD_VERSION } from '../core/pr-record.ts'
import { LIGHT_EXCEPT } from '../core/readiness.ts'

// One file of pr-files, as far as the rule reads it.
export type PrFile = { filename: string; previous_filename?: string; patch?: string }

// pr-files' answer, or a throw: an answer that lists no files (none, or none yet after a push) is
// never read as none.
export function parsePrFiles(text: string): PrFile[] {
  const raw: unknown = JSON.parse(text)
  if (!Array.isArray(raw)) throw new Error('pr-files answered no list of files')
  if (raw.length === 0) throw new Error('pr-files answered no files')
  return raw.map((entry: unknown) => {
    const { filename, previous_filename: previous, patch } = (entry ?? {}) as Record<string, unknown>
    if (typeof filename !== 'string' || filename === '') throw new Error('pr-files answered a file with no name')
    return {
      filename,
      ...(typeof previous === 'string' && previous !== '' ? { previous_filename: previous } : {}),
      ...(typeof patch === 'string' ? { patch } : {}),
    }
  })
}

// Documentation: a Markdown, reStructuredText or AsciiDoc file anywhere (prompt text included:
// skills, commands, agents and their references are Markdown), the top-level docs directory, and
// the repository's notices.
const DOC_FILE = /\.(md|mdx|markdown|rst|adoc)$/i
const DOC_TOP = new Set(['docs', 'doc'])
const NOTICE = /^(LICEN[CS]E|NOTICE|AUTHORS|CODEOWNERS|CHANGELOG|CONTRIBUTING)(\.[A-Za-z]+)?$/
// Tests: a directory of tests at any depth, or a test file by its name.
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'e2e'])
const TEST_FILE = /[._](test|spec)\.[A-Za-z0-9]+$|^test_[^/]*\.py$|^conftest\.py$/
// CI configuration: its top-level directories and files.
const CI_TOP = new Set(['.github', '.gitlab', '.circleci', '.buildkite', 'ci'])
const CI_FILE = new Set(['.gitlab-ci.yml', '.travis.yml', 'azure-pipelines.yml', 'Jenkinsfile'])
// A plugin manifest, whose diff may only move its version.
const MANIFEST = /(^|\/)\.claude-plugin\/[^/]+\.json$/
const VERSION_LINE = /^[+-]\s*"version"\s*:\s*"[^"]*"\s*,?\s*$/

// Whether a path, by itself, holds no runtime.
function quietPath(path: string): boolean {
  const parts = path.split('/')
  const base = parts[parts.length - 1] ?? ''
  if (DOC_FILE.test(base) || NOTICE.test(base) || TEST_FILE.test(base) || CI_FILE.has(base)) return true
  if (parts.length > 1 && (DOC_TOP.has(parts[0] ?? '') || CI_TOP.has(parts[0] ?? ''))) return true
  return parts.slice(0, -1).some((dir) => TEST_DIRS.has(dir))
}

// Whether a diff only moves version lines: each line it adds or removes is one.
function versionOnly(patch: string | undefined): boolean {
  if (!patch) return false
  const changed = patch.split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---)( |$)/.test(line))
  return changed.length > 0 && changed.every((line) => VERSION_LINE.test(line))
}

/** The paths of a pull request that hold runtime: the files, and the old path of a moved one, the rule does not clear. */
export function runtimeFiles(files: readonly PrFile[]): string[] {
  const held: string[] = []
  for (const file of files) {
    const quiet = quietPath(file.filename) || (MANIFEST.test(file.filename) && versionOnly(file.patch))
    if (!quiet) held.push(file.filename)
    if (file.previous_filename && !quietPath(file.previous_filename)) held.push(file.previous_filename)
  }
  return held
}

// ---- the standing exemption of a repository ----

export const EXEMPT_DIR = 'e2e-exempt'
// The lanes with no review, one file per repository as well: an exemption's shape, with `review`.
export const LANE_DIR = 'review-exempt'

export type Exemption = {
  readonly v: number
  readonly repo: string
  // false once revoked: the file keeps the words that revoked it.
  readonly exempt: boolean
  readonly paths: readonly string[]
  readonly labels: readonly string[]
  readonly detail: string
  readonly session: string
  readonly at: string
  // The instant (ISO, UTC, to the second) the operator limited it to: past it the exemption counts for nothing. Absent, it stands until revoked.
  readonly until?: string
  // The operator's lane where green CI is enough, kept in a file of its own (LANE_DIR): it excuses the review and E2E. Absent, the E2E exemption.
  readonly review?: true
  // With `review`: the question asked with `ask` whose answer, his own, the lane rests on. Absent on a copy from the forge.
  readonly question?: string
  // With `review`: a file of the repository, read on the pull request's base branch, listing the globs the lane leaves out.
  readonly except_file?: string
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

/** Whether a repository is named owner/name, neither part made of dots only (`.`, `..`): a name that never leaves its directory. */
export function isRepoName(repo: string): boolean {
  return REPO.test(repo) && repo.split('/').every((part) => !/^\.+$/.test(part))
}
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

/** Whether a text is an instant as the exemption writes it, `2026-11-15T22:00:00Z`: a real date, in UTC, to the second. */
export function isInstant(text: string): boolean {
  const ms = Date.parse(text)
  return INSTANT.test(text) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) + 'Z' === text
}
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string' && v !== '')

/** The exemption a file holds, or undefined when it breaks its shape: then no pull request is exempt. */
export function parseExemption(raw: unknown): Exemption | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const { v, repo, exempt, paths, labels, detail, session, at, until, review, question, except_file: list } = raw as Record<string, unknown>
  if (v !== RECORD_VERSION || typeof repo !== 'string' || !isRepoName(repo) || typeof exempt !== 'boolean') return undefined
  if (!strings(paths) || !strings(labels) || typeof detail !== 'string' || typeof session !== 'string' || typeof at !== 'string') return undefined
  // An expiry that cannot be read is a file that breaks its shape: it exempts nothing rather than for good.
  if (until !== undefined && (typeof until !== 'string' || !isInstant(until))) return undefined
  // A review field that is not `true` breaks the shape as well; a revocation keeps none.
  if (review !== undefined && review !== true) return undefined
  // An exception list goes with the review alone, as a path inside the repository.
  if (list !== undefined && (review !== true || typeof list !== 'string' || !isRepoPath(list))) return undefined
  return {
    v, repo, exempt, paths, labels, detail, session, at, ...(until === undefined ? {} : { until }),
    ...(exempt && review ? { review, ...(typeof question === 'string' ? { question } : {}), ...(list === undefined ? {} : { except_file: list }) } : {}),
  }
}

/** Whether a text is the path of a file inside a repository: relative, no `.` or `..` segment, no blank, 200 characters at most. */
export function isRepoPath(path: string): boolean {
  return path !== '' && path.length <= 200 && !/\s/.test(path) && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/** Whether an exemption with an expiry has reached it at `now` (ms): it counts until that instant, not at it. */
export function expired(exemption: Exemption, now: number): boolean {
  return exemption.until !== undefined && !(now < Date.parse(exemption.until))
}

// How every line about an exemption opens: what it excuses, then its repository.
const named = (exemption: Exemption): string => (exemption.review ? 'Review' : 'E2E') + ' exemption of ' + exemption.repo
const NAMED = /^(?:Review|E2E) exemption of /

/** What the ready gate says of an exemption that ran out: it no longer excuses what it did. */
export function expiryLine(exemption: Exemption): string {
  return named(exemption) + ' expired at ' + exemption.until + (exemption.review ? EXPIRY_END_REVIEW : EXPIRY_END)
}

const EXPIRY_END = ': it no longer excuses E2E'
const EXPIRY_END_REVIEW = ': it no longer excuses the review or E2E'

/** Whether a line is the one the ready gate says of an exemption that ran out. */
export function isExpiryLine(line: string): boolean {
  return NAMED.test(line) && (line.endsWith(EXPIRY_END) || line.endsWith(EXPIRY_END_REVIEW))
}

/** The file of a repository's exemption under the plugin's data directory, or a throw for a name that is no repository. */
export function exemptionPath(dataDir: string, repo: string): string {
  if (!isRepoName(repo)) throw new Error('github: no repository named ' + JSON.stringify(repo))
  return dataDir + '/' + EXEMPT_DIR + '/' + repo.toLowerCase() + '.json'
}

/** The file of a repository's lane with no review, beside its exemption's, or a throw for a name that is no repository. */
export function lanePath(dataDir: string, repo: string): string {
  if (!isRepoName(repo)) throw new Error('github: no repository named ' + JSON.stringify(repo))
  return dataDir + '/' + LANE_DIR + '/' + repo.toLowerCase() + '.json'
}

/**
 * Whether a path matches a glob: `*` and `?` within a directory, `**` across them when it is a whole
 * segment (`a/**` + `/b`, `a/**`), a trailing `/` for all below. A `**` inside a segment (`a**`) is a `*`.
 */
export function globMatches(glob: string, path: string): boolean {
  const pattern = glob.endsWith('/') ? glob + '**' : glob
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] ?? ''
    const segment = (i === 0 || pattern[i - 1] === '/') && (i + 2 === pattern.length || pattern[i + 2] === '/')
    if (c === '*' && pattern[i + 1] === '*' && segment) {
      // `**/` is any directories, none included; a final `**` is anything below.
      const last = i + 2 === pattern.length
      source += last ? '.*' : '(?:[^/]*/)*'
      i += last ? 1 : 2
    } else if (c === '*' && pattern[i + 1] === '*') {
      source += '[^/]*'
      i++
    } else if (c === '*') source += '[^/]*'
    else if (c === '?') source += '[^/]'
    else source += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + source + '$').test(path)
}

/**
 * Whether an exemption covers a pull request: with no rule, every one; else one that carries one of
 * its labels, or whose files (read, and not none) all match its paths, a moved file's old path too.
 */
export function covers(exemption: Exemption, labels: readonly string[], files: readonly PrFile[] | undefined): boolean {
  if (!exemption.exempt) return false
  if (exemption.paths.length === 0 && exemption.labels.length === 0) return true
  const carried = new Set(labels.map((label) => label.toLowerCase()))
  if (exemption.labels.some((label) => carried.has(label.toLowerCase()))) return true
  if (exemption.paths.length === 0 || !files || files.length === 0) return false
  return outsidePaths(exemption, files).length === 0
}

// The paths a pull request's files touch, a moved file's old path too, each once.
const touched = (files: readonly PrFile[]): string[] =>
  [...new Set(files.flatMap((file) => [file.filename, ...(file.previous_filename ? [file.previous_filename] : [])]))]
const matches = (globs: readonly string[], path: string): boolean => globs.some((glob) => globMatches(glob, path))

/** The paths of a pull request's files that match none of an exemption's paths, a moved file's old path too, each once. */
export function outsidePaths(exemption: Exemption, files: readonly PrFile[]): string[] {
  return touched(files).filter((path) => !matches(exemption.paths, path))
}

/** The globs an exception list holds: one a line, blank lines and `#` lines left out. */
export function parseExcepted(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'))
}

/*
 * Whether an exemption stands for a pull request's review. `why`: the reason it does not, as the gate says it; none
 * when a doubt leaves nothing to name. `list`: its exception list alone is missing, every other rule holds.
 */
export type ReviewCover = { readonly excused: true } | { readonly excused: false; readonly why?: string; readonly list?: true }

const OUTSIDE_NAMED = 3

/**
 * Whether an exemption that excuses the review (`review`) covers a pull request: every rule it gives holds, where one
 * is enough for E2E (`covers`). Its files (read, and not none) all match its paths, a moved file's old path too; none
 * of them matches a glob of its exception list (`excepted`: read, and not empty); it carries one of its labels; its
 * title opens no feature. One with neither paths nor labels covers none. The first rule that fails is the reason.
 */
export function coversReview(
  exemption: Exemption, labels: readonly string[], files: readonly PrFile[] | undefined, title: string | undefined, excepted?: readonly string[],
): ReviewCover {
  if (!exemption.exempt || !exemption.review) return { excused: false }
  if (exemption.paths.length === 0 && exemption.labels.length === 0) return { excused: false, why: 'it names neither paths nor labels' }
  const list = exemption.except_file
  if (exemption.paths.length > 0 || list !== undefined) {
    if (!files || files.length === 0) return { excused: false }
    const outside = exemption.paths.length > 0 ? outsidePaths(exemption, files) : []
    const more = outside.length - OUTSIDE_NAMED
    if (outside.length > 0) return { excused: false, why: 'outside its paths, ' + outside.slice(0, OUTSIDE_NAMED).join(', ') + (more > 0 ? ' and ' + more + ' more' : '') }
    const left = touched(files).find((path) => matches(excepted ?? [], path))
    if (left !== undefined) return { excused: false, why: left + ' is in its exception list ' + list }
  }
  const carried = new Set(labels.map((label) => label.toLowerCase()))
  if (exemption.labels.length > 0 && !exemption.labels.some((label) => carried.has(label.toLowerCase()))) {
    return { excused: false, why: 'it carries none of its labels (' + exemption.labels.join(', ') + ')' }
  }
  if (title === undefined) return { excused: false }
  if (LIGHT_EXCEPT.test(title)) return { excused: false, why: 'its title opens a feature' }
  if (list !== undefined && (excepted ?? []).length === 0) return { excused: false, why: 'its exception list ' + list + ' cannot be read on its base branch, or is empty', list: true }
  return { excused: true }
}

const UNCOVERED = ' does not cover its review: '

/** What the ready gate says of a pull request whose review the exemption does not stand for, and why. */
export function uncoveredLine(exemption: Exemption, why: string): string {
  return named(exemption) + UNCOVERED + why
}

/** Whether a line is the one the ready gate says of a review the exemption does not stand for. */
export function isUncoveredLine(line: string): boolean {
  return NAMED.test(line) && line.includes(UNCOVERED)
}

/** How the gate names the exemption that stands for a pull request's E2E, and for its review when it excuses it. */
export function exemptionLine(exemption: Exemption): string {
  const rules = [
    ...(exemption.labels.length > 0 ? ['labels ' + exemption.labels.join(', ')] : []),
    ...(exemption.paths.length > 0 ? ['paths ' + exemption.paths.join(', ')] : []),
  ]
  return named(exemption) + (rules.length > 0 ? ' (' + rules.join(', ') + ')' : '') + ', '
    + exemption.at.slice(0, 10) + (exemption.until ? ', until ' + exemption.until : '') + ': ' + exemption.detail
}
