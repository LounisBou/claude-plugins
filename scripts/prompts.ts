// What the plugins put in front of a model, measured: the tokens of each plugin's prompt files
// and the sentences said more than once. Both are ratchets held by ci/prompts.json: a budget
// or the duplicate count may fall, never rise (docs/conventions.md, « Prompts »).
//
//   npm run prompts              check against ci/prompts.json
//   npm run prompts -- --json    the same as one JSON object on stdout (what the weekly report reads)
//   npm run prompts -- --balance also print the prompt tokens gained or lost since the last release
//   npm run prompts -- --lower   rewrite ci/prompts.json down to what is measured (the release runs it)
//   npm run prompts -- --base <ref>   also refuse a ceiling lowered since <ref>, unless a commit since is the release
//   npm run prompts -- --growth <ref> refuse a plugin whose prompt tokens rose since the merge base with <ref> (what CI runs on a pull request)
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { processIo, type Io } from './lib/io.ts'
import { isEntry, isRecord, PLUGINS_DIR, readPlugins } from './lib/plugins.ts'

export const CEILINGS_PATH = join('ci', 'prompts.json')

/** Files under a plugin that no model reads: for people, for tests, for the record. */
const NOT_PROMPT = [/^README\.md$/, /^CHANGELOG\.md$/, /^LICENSE/, /^docs\//, /^tests\//, /^evals\//, /^trigger-evals\//, /(^|\/)node_modules\//, /(^|\/)\.pytest_cache\//]

/** A sentence shorter than this is a phrase, and phrases may recur. */
const MIN_WORDS = 12

export interface PromptFile {
  readonly plugin: string
  readonly path: string
  readonly text: string
}

export interface Measure {
  readonly tokens: Readonly<Record<string, number>>
  readonly duplicates: readonly Duplicate[]
}

export interface Duplicate {
  readonly sentence: string
  readonly paths: readonly string[]
}

export interface Ceilings {
  readonly budgets: Readonly<Record<string, number>>
  readonly duplicates: number
}

/**
 * The estimate every budget is kept in: stable and cheap. Four characters a token reads about
 * 1.4 times low on prose, where 2.9 characters a token was measured on the host's own count, and
 * about right on tool schemas; budgets and scenarios stay in this estimate, so they compare with
 * each other, and a figure meant as real tokens on prose is this one times 1.4.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function isPromptPath(pathInPlugin: string): boolean {
  return pathInPlugin.endsWith('.md') && !NOT_PROMPT.some(pattern => pattern.test(pathInPlugin))
}

export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n\s*\n/)
    .map(sentence => sentence.toLowerCase().replace(/[`*_>#|-]/g, ' ').split(/\s+/).filter(Boolean))
    .filter(words => words.length >= MIN_WORDS)
    .map(words => words.join(' '))
}

export function measure(files: readonly PromptFile[]): Measure {
  const tokens: Record<string, number> = {}
  const seen = new Map<string, string[]>()
  for (const file of files) {
    tokens[file.plugin] = (tokens[file.plugin] ?? 0) + estimateTokens(file.text)
    for (const sentence of sentencesOf(file.text)) {
      const paths = seen.get(sentence) ?? []
      paths.push(file.path)
      seen.set(sentence, paths)
    }
  }
  const duplicates = [...seen].filter(([, paths]) => paths.length > 1).map(([sentence, paths]) => ({ sentence, paths }))
  return { tokens, duplicates }
}

/** One line per ceiling the measure exceeds; empty when every ratchet holds. */
export function breaches(measured: Measure, ceilings: Ceilings): string[] {
  const faults: string[] = []
  for (const [plugin, tokens] of Object.entries(measured.tokens)) {
    const budget = ceilings.budgets[plugin]
    if (budget === undefined) faults.push(`${plugin}: no prompt budget in ${CEILINGS_PATH}`)
    else if (tokens > budget) faults.push(`${plugin}: ${tokens} prompt tokens, over its budget of ${budget}`)
  }
  if (measured.duplicates.length > ceilings.duplicates) {
    faults.push(`${measured.duplicates.length} sentences said more than once, over the ceiling of ${ceilings.duplicates}`)
  }
  return faults
}

/** One line per ceiling lower than at the base, which only the release lowers; none when `released`. */
export function loweredOutsideRelease(ceilings: Ceilings, base: Ceilings, released: boolean): string[] {
  if (released) return []
  const faults: string[] = []
  for (const [plugin, before] of Object.entries(base.budgets)) {
    const now = ceilings.budgets[plugin]
    if (now !== undefined && now < before) faults.push(`${plugin}: budget lowered from ${before} to ${now}, which only the release does`)
  }
  if (ceilings.duplicates < base.duplicates) faults.push(`duplicates: ceiling lowered from ${base.duplicates} to ${ceilings.duplicates}, which only the release does`)
  return faults
}

/** One line per plugin whose tokens rose against its base; a plugin absent from the base is new, and has none to rise from. */
export function grown(now: Readonly<Record<string, number>>, base: Readonly<Record<string, number>>): string[] {
  return Object.entries(now).flatMap(([plugin, tokens]) => {
    const before = base[plugin]
    return before !== undefined && tokens > before ? [`${plugin}: prompt tokens rose from ${before} to ${tokens} against the base, and a pull request raises none`] : []
  })
}

/** A release commit's subject: `chore(release): …`, or `chore: release <n>` as releases 2 to 3.1 read. */
const RELEASE_GREP = '^chore(\\(release\\):|: release )'
export const isReleaseSubject = (subject: string): boolean => new RegExp(RELEASE_GREP).test(subject)

/** The ceilings at `ref`, and whether a commit since `ref` is a release. */
function sinceBase(root: string, ref: string): { readonly base: Ceilings; readonly released: boolean } {
  const git = (args: readonly string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const base = parseCeilings(JSON.parse(git(['show', `${ref}:${CEILINGS_PATH}`]))).ceilings
  const released = git(['log', '--format=%s', `${ref}..HEAD`]).split('\n').some(isReleaseSubject)
  return { base, released }
}

/** The ceilings, and the file's authored fields to keep when it is rewritten. */
export function parseCeilings(raw: unknown): { readonly ceilings: Ceilings; readonly authored: Readonly<Record<string, unknown>> } {
  if (!isRecord(raw) || !isRecord(raw['budgets']) || typeof raw['duplicates'] !== 'number') {
    throw new Error(`${CEILINGS_PATH}: expected { "budgets": { <plugin>: <tokens> }, "duplicates": <count> }`)
  }
  const budgets: Record<string, number> = {}
  for (const [plugin, value] of Object.entries(raw['budgets'])) {
    if (typeof value !== 'number') throw new Error(`${CEILINGS_PATH}: budget of "${plugin}" is not a number`)
    budgets[plugin] = value
  }
  return { ceilings: { budgets, duplicates: raw['duplicates'] }, authored: raw }
}

export interface Balance {
  readonly since: string
  readonly released: number
  readonly now: number
}

/** The prompt files of `plugins/` at `ref`: paths from `git ls-tree`, texts in one `git cat-file --batch`. */
function promptFilesAt(root: string, ref: string): PromptFile[] {
  const git = (args: readonly string[], input = ''): Buffer => execFileSync('git', args, { cwd: root, input, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] })
  const paths = git(['ls-tree', '-r', '--name-only', ref, '--', PLUGINS_DIR]).toString('utf8').split('\n').filter(path => {
    const rest = path.split('/').slice(2).join('/')
    return rest !== '' && isPromptPath(rest)
  })
  if (paths.length === 0) return []
  const out = git(['cat-file', '--batch'], paths.map(path => `${ref}:${path}\n`).join(''))
  const files: PromptFile[] = []
  let at = 0
  for (const path of paths) {
    const end = out.indexOf(0x0a, at)
    const size = Number(out.subarray(at, end).toString('utf8').split(' ')[2])
    files.push({ plugin: path.split('/')[1] ?? '', path, text: out.subarray(end + 1, end + 1 + size).toString('utf8') })
    at = end + 1 + size + 1
  }
  return files
}

/**
 * The tokens the plugins' prompt files weigh now against the last release (the last commit whose
 * subject is a release's, `isReleaseSubject`), in the estimate the budgets use: program figure 8,
 * read as what a session loads. Undefined outside a git history holding a release.
 */
export function balance(root: string): Balance | undefined {
  let since: string
  try {
    since = execFileSync('git', ['log', '-1', '-E', '--format=%H', `--grep=${RELEASE_GREP}`, 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return undefined
  }
  if (since === '') return undefined
  const sum = (files: readonly PromptFile[]): number => files.reduce((total, file) => total + estimateTokens(file.text), 0)
  return { since: since.slice(0, 8), released: sum(promptFilesAt(root, since)), now: sum(promptFiles(root)) }
}

/** The balance as one line, a warning when the prompts weigh more than at the last release. */
export function balanceLine(figures: Balance): string {
  const difference = figures.now - figures.released
  const signed = difference > 0 ? `+${difference}` : `${difference}`
  return `${difference > 0 ? 'warning: ' : ''}balance since the last release (${figures.since}): ${signed} prompt tokens (${figures.released} -> ${figures.now})`
}

/** The tokens the plugins' prompt files weigh in the tree at `root`: what a deploy records of the commit it installs. */
export function promptTokens(root: string): number {
  // Every directory under plugins/, its manifest not read: a deployed tree is measured as it is.
  const dirs = readdirSync(join(root, PLUGINS_DIR), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  return promptFiles(root, dirs).reduce((total, file) => total + estimateTokens(file.text), 0)
}

function promptFiles(root: string, dirs: readonly string[] = readPlugins(root).map(plugin => plugin.dir)): PromptFile[] {
  const files: PromptFile[] = []
  for (const dir of dirs) {
    const base = join(root, PLUGINS_DIR, dir)
    for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(entry.parentPath, entry.name)
      if (isPromptPath(relative(base, path))) files.push({ plugin: dir, path: relative(root, path), text: readFileSync(path, 'utf8') })
    }
  }
  return files
}

/** The prompt tokens of each plugin at the merge base of `ref` and HEAD. */
function tokensAtMergeBase(root: string, ref: string): Record<string, number> {
  const mergeBase = execFileSync('git', ['merge-base', ref, 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  return { ...measure(promptFilesAt(root, mergeBase)).tokens }
}

export function run(root: string, args: readonly string[], io: Io): number {
  const growth = args.indexOf('--growth')
  if (growth >= 0) {
    const ref = args[growth + 1]
    if (ref === undefined) throw new Error('--growth needs a git ref')
    const faults = grown(measure(promptFiles(root)).tokens, tokensAtMergeBase(root, ref))
    for (const fault of faults) io.err(fault)
    return faults.length > 0 ? 1 : 0
  }
  const lower = args.includes('--lower')
  const measured = measure(promptFiles(root))
  const { ceilings, authored } = parseCeilings(JSON.parse(readFileSync(join(root, CEILINGS_PATH), 'utf8')))
  const at = args.indexOf('--base')
  const ref = at >= 0 ? args[at + 1] : undefined
  if (at >= 0 && ref === undefined) throw new Error('--base needs a git ref')
  const faults = breaches(measured, ceilings)
  if (ref !== undefined) {
    const { base, released } = sinceBase(root, ref)
    faults.push(...loweredOutsideRelease(ceilings, base, released))
  }
  if (args.includes('--json')) {
    const budgets = Object.fromEntries(Object.entries(measured.tokens).map(([plugin, tokens]) => [plugin, { tokens, budget: ceilings.budgets[plugin] ?? null }]))
    const figures = balance(root)
    io.out(JSON.stringify({ budgets, duplicates: { count: measured.duplicates.length, ceiling: ceilings.duplicates }, faults, balance: figures === undefined ? null : { ...figures, line: balanceLine(figures) } }))
  } else {
    for (const fault of faults) io.err(fault)
    for (const { sentence, paths } of measured.duplicates) io.out(`said ${paths.length}×: « ${sentence.slice(0, 90)}… » in ${paths.join(', ')}`)
    if (args.includes('--balance')) {
      const figures = balance(root)
      io.out(figures === undefined ? 'balance: no release in this history' : balanceLine(figures))
    }
  }
  if (faults.length > 0) return 1
  if (lower) {
    writeFileSync(join(root, CEILINGS_PATH), `${JSON.stringify({ ...authored, budgets: measured.tokens, duplicates: measured.duplicates.length }, null, 2)}\n`)
  }
  return 0
}

/* node:coverage ignore next */
if (isEntry(import.meta.url)) process.exit(run(process.cwd(), process.argv.slice(2), processIo))
