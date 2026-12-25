// poc — one project's set of proofs of concept, its state and the guards of its publication.
//
//   poc.sh init <set> --variants <A>,<B>[,<C>] --checkout <path>|<id>=<path>... --stack <owner/repo>:<the set's own branch> [--steps <id>=<path>]... [--project <name>]
//   poc.sh feedback <point|variant> "<his words>" --said-at <ISO> [--project <name>]
//   poc.sh validate <point> --pr <owner/repo#n>... [--project <name>]
//   poc.sh publish <variant> [--project <name>]
//   poc.sh status [--project <name>]
//   poc.sh sweep [--project <name>]
//   poc.sh close <set> [--project <name>]
//
// The state of a project is `<data root>/poc/<project>/state.json`, written under its lock; the
// project is the repository name of the first checkout's `origin` (else its directory), and a
// command without `--project` takes the one project with an open set. A set has two variants, three
// at most, the first one « A »: every other variant is built on it. Each variant has a checkout (one
// for all, or one each) and a steps file (`## <POINT> <title> — <path?demo=…>`, then `- <gesture> :
// <expected result>` lines), by default `<data root>/poc/<project>/steps/<id>.md`. A variant is served
// under the preview id `<set>-<variant>` (`185-A`), itself when already named so.
//
// What each command refuses, so that a defect paid once cannot come back:
// - init: fewer than two or more than three variants, a second open set in the project, no `--stack`,
//   or a stack based on a shared branch (`main`, `develop`…): the pile's base is the set's own branch.
//   His feedback and the validated points belong to the set; `close` unpublishes every variant, and
//   closes the set only once each is unpublished.
// - feedback: records his words open, with the time he said them; a steps line cites it by its id
//   (`F3`) or by his words, and the publication of a variant whose steps cite it closes it.
// - validate: a pull request not open, or not based on the head of the set's one pile (the stack's
//   base, then each validated pull request's head in turn). Then removes the point's block from every
//   variant's steps and from the served catalogue (`preview.sh steps`) in the same call.
// - publish: an id outside the set; a steps file holding a validated point; an open feedback no
//   steps line of the set cites; an open pull request head of the stack (the open pull requests on
//   the set's branch and on each other, and those of the validated points) that is not an ancestor
//   of the variant's checkout; A not an ancestor of the variant, or the very commit A serves. Then `preview.sh publish --json`:
//   a point of the steps it gives no link for, or a point it adds, is refused. Every point's screen
//   is opened at its public address, served by the local router, at 390 px and 1280 px, after the
//   sign-in `preview.json` describes (`login`: its path and steps, the credentials read from the
//   environment variables it names): a page that lands elsewhere than the point's path (the sign-in
//   screen), a blank page, a console error `console_ignore` does not match, a page error or « Failed
//   to resolve component » fails it; a console error about another origin than the point's (a failed
//   load, a CORS refusal, a script served elsewhere) does not. The links are printed only when every
//   screen passed, with a phone and a desktop capture of each point. A publication that fails this
//   check is undone (`preview.sh revert`): the id serves again what it served before, or nothing.
//   While the check runs, the address already serves the build being checked.
// - sweep: kills the processes the project's `preview.json` names (`sweep`, `pgrep -f` patterns).
//
// `preview.sh` is the preview plugin's (`ORCHESTRATOR_POC_PREVIEW` names another one), its project
// configuration `<first checkout>/.claude/preview.json` (each variant's own checkout's for a revert and for `close`). Pull requests are read through the github
// plugin's engine. Exit 0 done, 1 refused or failed (one `ERROR:` line per reason on stderr), 2 usage.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENV } from '../../../core/env.ts'
import { locatePlugin, NotInstalled } from '../../../core/locate.ts'
import { setting, type Env } from '../../../core/paths.ts'
import { orchestratorRoots } from '../../../core/roots.ts'
import { createOnly, readText, update, withLock, writeAtomic } from '../../../core/store.ts'
import { isEntry, processIo, run, type Io, type Ran, type Run } from './lib/process.ts'

export const USAGE = 'usage: poc.sh {init|feedback|validate|publish|status|sweep|close} ... (see the header of poc.ts)'

/** The variable that names a `preview.sh` other than the installed preview plugin's. */
export const PREVIEW_OVERRIDE = 'ORCHESTRATOR_POC_PREVIEW'

/** The two widths every point is opened at, with the name its capture takes. */
export const WIDTHS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 800 },
] as const

const POINT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const PR = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([0-9]+)$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/

// --- the state ---------------------------------------------------------------------------------

export interface Publication {
  readonly commit: string
  readonly at: string
  readonly url: string
}

export interface Variant {
  readonly id: string
  readonly checkout: string
  readonly steps: string
  readonly published?: Publication
}

export interface PocSet {
  readonly name: string
  readonly variants: readonly Variant[]
  readonly stack?: { readonly repo: string; readonly base: string }
  /** The head branch of the last pull request on the set's one pile: the next point's pull request is based on it. */
  readonly tip?: string
  readonly opened_at: string
  readonly closed_at?: string
}

export interface Feedback {
  readonly id: string
  /** The set it was said on: it binds that set only. */
  readonly set: string
  readonly target: string
  readonly words: string
  readonly said_at: string
  readonly closed?: { readonly variant: string; readonly commit: string; readonly at: string }
}

export interface Validated {
  readonly point: string
  /** The set it was validated in: it binds that set only. */
  readonly set: string
  readonly prs: readonly string[]
  readonly at: string
}

export interface PocState {
  readonly version: 1
  readonly project: string
  readonly sets: readonly PocSet[]
  readonly feedback: readonly Feedback[]
  readonly validated: readonly Validated[]
}

/** A refusal or a failure: its reasons, one `ERROR:` line each, and the exit code. */
export class Refused extends Error {
  readonly reasons: readonly string[]
  readonly code: number

  constructor(reasons: string | readonly string[], code = 1) {
    const all = typeof reasons === 'string' ? [reasons] : reasons
    super(all.join('; '))
    this.reasons = all
    this.code = code
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)

/** The state a file holds, checked field by field; a fault names the file. */
export function parseState(text: string, path: string): PocState {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Refused(`${path} is not JSON`)
  }
  const fault = (what: string): never => {
    throw new Refused(`${path}: ${what}`)
  }
  if (!isRecord(raw) || raw['version'] !== 1 || !isString(raw['project'])) return fault('not a poc state of version 1')
  const sets = Array.isArray(raw['sets']) ? raw['sets'] : fault('no sets')
  const feedback = Array.isArray(raw['feedback']) ? raw['feedback'] : fault('no feedback')
  const validated = Array.isArray(raw['validated']) ? raw['validated'] : fault('no validated')
  for (const set of sets) {
    if (!isRecord(set) || !isString(set['name']) || !isString(set['opened_at']) || !Array.isArray(set['variants'])) fault('a set is malformed')
    for (const variant of (set as Record<string, unknown[]>)['variants'] ?? []) {
      if (!isRecord(variant) || !isString(variant['id']) || !isString(variant['checkout']) || !isString(variant['steps'])) fault('a variant is malformed')
    }
  }
  for (const item of feedback) {
    if (!isRecord(item) || !isString(item['id']) || !isString(item['set']) || !isString(item['target']) || !isString(item['words']) || !isString(item['said_at'])) fault('a feedback is malformed')
  }
  for (const item of validated) {
    if (!isRecord(item) || !isString(item['point']) || !isString(item['set']) || !strings(item['prs']) || !isString(item['at'])) fault('a validated point is malformed')
  }
  return raw as unknown as PocState
}

export const renderState = (state: PocState): string => `${JSON.stringify(state, null, 2)}\n`

/** The set still open, if any. */
export const openSet = (state: PocState): PocSet | undefined => state.sets.find(set => set.closed_at === undefined)

/** The feedback and the validated points of one set: a closed set's bind no other. */
export const feedbackOf = (state: PocState, set: PocSet): Feedback[] => state.feedback.filter(f => f.set === set.name)
export const validatedOf = (state: PocState, set: PocSet): Validated[] => state.validated.filter(v => v.set === set.name)

/** The branches a set's pile is never based on: they carry other work than the set's. */
export const SHARED_BRANCHES = ['main', 'master', 'develop', 'dev', 'staging', 'production', 'release']

/** The id a variant is served under: `<set>-<variant>`, so that no other set's « A » is taken for it. */
export const servedId = (set: string, variant: string): string => variant.startsWith(`${set}-`) ? variant : `${set}-${variant}`

// --- the steps ---------------------------------------------------------------------------------

/** The point a steps heading names (`## A-11 title — /path`), or undefined for any other line. */
export function headingPoint(line: string): string | undefined {
  return /^##\s+(\S+)/.exec(line)?.[1]
}

/** The points a steps file holds, in order. */
export function stepsPoints(text: string): string[] {
  return text.split('\n').map(headingPoint).filter((point): point is string => point !== undefined)
}

/** The steps without the point's block: its heading up to the next heading of level 1 or 2. */
export function withoutPoint(text: string, point: string): string {
  const out: string[] = []
  let skipping = false
  for (const line of text.split('\n')) {
    if (/^#{1,2}\s/.test(line)) skipping = headingPoint(line) === point
    if (!skipping) out.push(line)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** Whether a line of the steps cites the feedback: its id as a word, or his words. */
export function cites(steps: string, feedback: Feedback): boolean {
  const id = new RegExp(`(^|[^A-Za-z0-9])${feedback.id}([^A-Za-z0-9]|$)`)
  const words = collapse(feedback.words)
  return steps.split('\n').some(line => id.test(line) || (words !== '' && collapse(line).includes(words)))
}

// --- the preview's configuration and output ----------------------------------------------------

/** One step of the sign-in: a field filled from an environment variable, or a click. */
export type LoginStep = { readonly fill: string; readonly env: string } | { readonly click: string }

/** How a screen signs in before it opens a point: the sign-in page's path and its steps. */
export interface Login {
  readonly path: string
  readonly steps: readonly LoginStep[]
}

export interface PreviewConfig {
  readonly local?: string
  readonly sweep: readonly string[]
  readonly login?: Login
  /** Console errors the project expects, as regular expressions: they fail no screen. */
  readonly consoleIgnore: readonly RegExp[]
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function parseLogin(raw: unknown, path: string): Login {
  const fault = (what: string): never => {
    throw new Refused(`${path}: "login" ${what}`)
  }
  if (!isRecord(raw) || !isString(raw['path']) || !raw['path'].startsWith('/')) return fault('needs "path", the sign-in page\'s path from the root')
  const steps = Array.isArray(raw['steps']) && raw['steps'].length > 0 ? raw['steps'] : fault('needs "steps", a list')
  return {
    path: raw['path'],
    steps: steps.map(step => {
      if (isRecord(step) && isString(step['fill']) && isString(step['env']) && ENV_NAME.test(step['env'])) return { fill: step['fill'], env: step['env'] }
      if (isRecord(step) && isString(step['click'])) return { click: step['click'] }
      return fault('has a step that is neither {"fill": <selector>, "env": <variable name>} nor {"click": <selector>}')
    }),
  }
}

/** The parts of `preview.json` this script reads: the local router's address, the sweep's patterns, the sign-in and the console errors expected. */
export function parseConfig(text: string | undefined, path: string): PreviewConfig {
  if (text === undefined) throw new Refused(`no preview configuration at ${path}`)
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Refused(`${path} is not JSON`)
  }
  if (!isRecord(raw)) throw new Refused(`${path} is not an object`)
  const sweep = raw['sweep'] ?? []
  if (!strings(sweep)) throw new Refused(`${path}: "sweep" is not a list of patterns`)
  const local = raw['local']
  if (local !== undefined && !isString(local)) throw new Refused(`${path}: "local" is not an address`)
  const ignore = raw['console_ignore'] ?? []
  if (!strings(ignore)) throw new Refused(`${path}: "console_ignore" is not a list of patterns`)
  const consoleIgnore = ignore.map(pattern => {
    try {
      return new RegExp(pattern)
    } catch {
      throw new Refused(`${path}: the console_ignore pattern ${pattern} is not a regular expression`)
    }
  })
  return { ...(local === undefined ? {} : { local }), sweep, ...(raw['login'] === undefined ? {} : { login: parseLogin(raw['login'], path) }), consoleIgnore }
}

export interface Published {
  readonly id: string
  readonly url: string
  readonly commit: string
  readonly points: readonly { readonly point: string; readonly title: string; readonly link: string }[]
}

/** What `preview.sh revert` prints: the publication the id serves again, or `{}` when it serves none; undefined for anything else. */
export function parseReverted(text: string): { readonly publication?: Publication } | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(raw)) return undefined
  if (raw['commit'] === null) return {}
  const { commit, url, published_at: at } = raw
  return isString(commit) && isString(url) && isString(at) ? { publication: { commit, url, at } } : undefined
}

/** The JSON `preview.sh publish --json` prints. */
export function parsePublished(text: string): Published {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Refused(`preview.sh publish printed no JSON: ${text.slice(0, 200)}`)
  }
  if (!isRecord(raw) || !isString(raw['id']) || !isString(raw['url']) || !isString(raw['commit']) || !Array.isArray(raw['points'])) {
    throw new Refused('preview.sh publish printed JSON without id, url, commit and points')
  }
  const points = raw['points'].map(point => {
    if (!isRecord(point) || !isString(point['point']) || !isString(point['link'])) throw new Refused('preview.sh publish printed a point without point and link')
    return { point: point['point'], title: isString(point['title']) ? point['title'] : '', link: point['link'] }
  })
  return { id: raw['id'], url: raw['url'], commit: raw['commit'], points }
}

// --- the browser's facts and what they mean ----------------------------------------------------

export interface Page {
  readonly key: string
  readonly url: string
  readonly width: number
  readonly height: number
  readonly capture: string
}

/** A console message and where Chromium places it: the script that logged it, or the resource whose load failed. */
export interface ConsoleLine {
  readonly type: string
  readonly text: string
  readonly url?: string
}

export interface Seen {
  readonly key: string
  readonly width: number
  readonly status: number | null
  readonly text: number
  readonly media: number
  readonly console: readonly ConsoleLine[]
  readonly errors: readonly string[]
  readonly capture: string
  /** The address the page ended on. */
  readonly final?: string
  readonly failure?: string
}

const pathOf = (url: string): string => new URL(url).pathname.replace(/(.)\/+$/, '$1')

/**
 * Where a screen ended, when it is not its point's: the sign-in path, or a path neither the link's nor
 * under it (a demo link may open a sheet below its path: `/devices` ends on `/devices/devices/<id>`).
 */
function landedElsewhere(final: string, url: string, login: string | undefined): boolean {
  const at = pathOf(final)
  const point = pathOf(url)
  const under = (path: string, root: string): boolean => path === root || path.startsWith(root === '/' ? '/' : `${root}/`)
  return (login !== undefined && under(at, pathOf(`http://x${login}`))) || !under(at, point)
}

/** A CORS refusal names the resource it refused; Chromium places the message itself on the page. */
const CORS_REFUSAL = /^Access to [\w ]+ at '(https?:\/\/[^']+)' from origin /

/** Whether a console error is about another origin than the point's: its failed load, CORS refusal or script says nothing of the build. */
function aboutAnotherOrigin(line: ConsoleLine, url: string): boolean {
  const about = CORS_REFUSAL.exec(line.text)?.[1] ?? line.url
  return about !== undefined && /^https?:/.test(about) && new URL(about).origin !== new URL(url).origin
}

/**
 * What is wrong with one screen, nothing when it passes: `url` is the point's link, `ignore` the
 * console errors expected, `login` the sign-in path. A page opened without the address it ended on
 * fails: the landing cannot be checked.
 */
export function problemsOf(seen: Seen, url?: string, ignore: readonly RegExp[] = [], login?: string): string[] {
  const problems: string[] = []
  if (seen.failure !== undefined) problems.push(`not opened: ${seen.failure}`)
  else if (url !== undefined && seen.final === undefined) problems.push('the browser gave no final address: the landing cannot be checked')
  else if (url !== undefined && seen.final !== undefined && landedElsewhere(seen.final, url, login)) problems.push(`landed on ${pathOf(seen.final)}, not the point's ${pathOf(url)}`)
  if (seen.status !== null && seen.status >= 400) problems.push(`HTTP ${seen.status}`)
  if (seen.failure === undefined && seen.text === 0 && seen.media === 0) problems.push('blank page')
  for (const message of seen.console) {
    if (/Failed to resolve component/.test(message.text)) problems.push(`Failed to resolve component: ${message.text.slice(0, 200)}`)
    else if (message.type === 'error' && !(url !== undefined && aboutAnotherOrigin(message, url)) && !ignore.some(pattern => pattern.test(message.text))) problems.push(`console error: ${message.text.slice(0, 200)}`)
  }
  for (const error of seen.errors) problems.push(`page error: ${error.slice(0, 200)}`)
  return problems
}

/**
 * The route that serves a public link from the local router: the browser opens the public address,
 * which the build's absolute API calls need, and every request to its origin is answered by
 * `http://<local>`, so the access gate in front of the public name is never reached.
 */
export interface Route {
  readonly origin: string
  readonly to: string
}
export function routeOf(link: string, local: string): Route {
  return { origin: new URL(link).origin, to: `http://${local}` }
}

/**
 * The one line a failed browser is reported with: its exception's, else the first of its stderr. The
 * rest of a Playwright trace repeats the request's headers, the session cookie and its user among them.
 */
export function failureLine(stderr: string): string {
  const lines = stderr.split('\n').map(line => line.trimEnd()).filter(line => line !== '')
  return (lines.findLast(line => /^[\w.]*(?:Error|Exception): /.test(line)) ?? lines[0] ?? '').slice(0, 200)
}

/** The browser's answer, one fact list per page. */
export function parseSeen(text: string): Seen[] {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    // What it printed instead is not repeated: it can hold a trace, and the request's headers with it.
    throw new Refused('the browser printed no JSON')
  }
  if (!Array.isArray(raw)) throw new Refused('the browser printed no list')
  return raw.map(item => {
    if (!isRecord(item) || !isString(item['key']) || typeof item['width'] !== 'number') throw new Refused('the browser printed a page without key and width')
    const consoleLines = Array.isArray(item['console']) ? item['console'].filter(isRecord).map(line => ({ type: String(line['type']), text: String(line['text']), ...(isString(line['url']) && line['url'] !== '' ? { url: line['url'] } : {}) })) : []
    return {
      key: item['key'],
      width: item['width'],
      status: typeof item['status'] === 'number' ? item['status'] : null,
      text: typeof item['text'] === 'number' ? item['text'] : 0,
      media: typeof item['media'] === 'number' ? item['media'] : 0,
      console: consoleLines,
      errors: strings(item['errors']) ? item['errors'] : [],
      capture: isString(item['capture']) ? item['capture'] : '',
      ...(isString(item['final']) ? { final: item['final'] } : {}),
      ...(isString(item['failure']) ? { failure: item['failure'] } : {}),
    }
  })
}

// --- what the command reaches outside itself ---------------------------------------------------

export interface Deps {
  readonly env: Env
  readonly io: Io
  readonly now: () => Date
  /** git, ps and the other local commands. */
  readonly run: Run
  /** `preview.sh` with these arguments. */
  readonly preview: (args: readonly string[]) => Promise<Ran>
  /** The github engine's `pr-list --json` of one repository. */
  readonly openPrs: (repo: string) => Promise<Ran>
  /** The browser over these pages, with the cookie that picks the variant, the route to the local router and the sign-in. */
  readonly browse: (pages: readonly Page[], cookie: { readonly name: string; readonly value: string; readonly url: string }, route: Route, login?: Login) => Promise<Ran>
  /** The processes of the machine, `<pid> <command>` a line. */
  readonly ps: () => string
  readonly kill: (pid: number) => void
  readonly pid: number
}

// --- arguments ---------------------------------------------------------------------------------

interface Args {
  readonly positional: string[]
  readonly flags: Map<string, string[]>
}

const VALUED = new Set(['--variants', '--checkout', '--steps', '--stack', '--project', '--said-at', '--pr'])

export function parseArgs(argv: readonly string[]): Args {
  const positional: string[] = []
  const flags = new Map<string, string[]>()
  for (let k = 0; k < argv.length; k++) {
    const word = argv[k] ?? ''
    if (!word.startsWith('--')) {
      positional.push(word)
      continue
    }
    if (!VALUED.has(word)) throw new Refused(`unknown argument ${word}`, 2)
    const value = argv[k + 1]
    if (value === undefined) throw new Refused(`${word} needs a value`, 2)
    flags.set(word, [...(flags.get(word) ?? []), value])
    k++
  }
  return { positional, flags }
}

const one = (args: Args, flag: string): string | undefined => {
  const values = args.flags.get(flag) ?? []
  if (values.length > 1) throw new Refused(`${flag} is given twice`, 2)
  return values[0]
}

// --- where the state lives ---------------------------------------------------------------------

const pocRoot = (env: Env): string => join(orchestratorRoots(env, setting(env, 'HOME')).dataRoot, 'poc')
export const statePath = (env: Env, project: string): string => join(pocRoot(env), project, 'state.json')

function readState(env: Env, project: string): PocState | undefined {
  const path = statePath(env, project)
  const text = readText(path)
  return text === undefined ? undefined : parseState(text, path)
}

/** The project a command acts on: the one named, else the one project with an open set. */
export function projectFor(env: Env, named: string | undefined): string {
  if (named !== undefined) {
    if (!POINT.test(named)) throw new Refused(`--project ${named} is not a project name`, 2)
    return named
  }
  const root = pocRoot(env)
  // A project whose state cannot be read is not the one meant: it is named, and refused, with --project.
  const open = (existsSync(root) ? readdirSync(root).sort() : []).filter(project => {
    try {
      const state = readState(env, project)
      return state !== undefined && openSet(state) !== undefined
    } catch {
      return false
    }
  })
  if (open.length === 1 && open[0] !== undefined) return open[0]
  if (open.length === 0) throw new Refused('no project has an open poc set: poc.sh init <set> --variants A,B --checkout <path>')
  throw new Refused(`several projects have an open poc set (${open.join(', ')}): name one with --project`, 2)
}

function stateOf(env: Env, project: string): { state: PocState; set: PocSet } {
  const state = readState(env, project)
  const set = state === undefined ? undefined : openSet(state)
  if (state === undefined || set === undefined) throw new Refused(`${project} has no open poc set: poc.sh init <set> --variants A,B --checkout <path>`)
  return { state, set }
}

/** Reads, changes and writes the project's state under its lock. */
function changeState(env: Env, project: string, change: (state: PocState) => PocState): PocState {
  const path = statePath(env, project)
  let next: PocState | undefined
  update(path, text => {
    if (text === undefined) throw new Refused(`no poc state at ${path}`)
    next = change(parseState(text, path))
    return renderState(next)
  })
  return next as PocState
}

const short = (sha: string): string => sha.slice(0, 8)

async function git(deps: Deps, dir: string, args: readonly string[]): Promise<Ran> {
  return deps.run(['git', '-C', dir, ...args], { stderr: 'pipe' })
}

async function head(deps: Deps, dir: string): Promise<string> {
  const ran = await git(deps, dir, ['rev-parse', 'HEAD'])
  if (ran.status !== 0) throw new Refused(`${dir} has no HEAD: ${ran.stderr.trim()}`)
  return ran.stdout.trim()
}

/** Whether `commit` is an ancestor of the checkout's HEAD; a commit the checkout lacks is refused, with the fetch to run. */
async function contains(deps: Deps, dir: string, commit: string): Promise<boolean> {
  const ran = await git(deps, dir, ['merge-base', '--is-ancestor', commit, 'HEAD'])
  if (ran.status === 0) return true
  if (ran.status === 1) return false
  throw new Refused(`${dir} does not have ${short(commit)}: git -C ${dir} fetch origin, then publish again`)
}

const configPath = (set: PocSet): string => join(set.variants[0]?.checkout ?? '', '.claude', 'preview.json')

// --- the commands ------------------------------------------------------------------------------

async function init(args: Args, deps: Deps): Promise<void> {
  const [name] = args.positional
  if (name === undefined || !POINT.test(name)) throw new Refused('init needs a set name: poc.sh init <set> --variants A,B --checkout <path>', 2)
  const ids = (one(args, '--variants') ?? '').split(',').map(id => id.trim()).filter(id => id !== '')
  if (ids.length < 2 || ids.length > 3) throw new Refused(`a set has two variants, three at most: --variants ${ids.join(',') || '<none>'}`)
  if (new Set(ids.map(id => servedId(name, id))).size !== ids.length) throw new Refused(`a variant is named twice: --variants ${ids.join(',')}`)
  for (const id of ids) if (!POINT.test(id)) throw new Refused(`${id} is not a variant id`, 2)
  const perVariant = (flag: string): { all?: string; each: Map<string, string> } => {
    const each = new Map<string, string>()
    let all: string | undefined
    for (const value of args.flags.get(flag) ?? []) {
      const at = value.indexOf('=')
      const id = at === -1 ? '' : value.slice(0, at)
      if (at !== -1 && ids.includes(id)) each.set(id, value.slice(at + 1))
      else if (all === undefined) all = value
      else throw new Refused(`${flag} ${value} names no variant of the set`, 2)
    }
    return { ...(all === undefined ? {} : { all }), each }
  }
  const checkouts = perVariant('--checkout')
  const steps = perVariant('--steps')
  if (steps.all !== undefined) throw new Refused('--steps is given per variant: --steps <id>=<path>', 2)
  const variants: Variant[] = []
  for (const id of ids) {
    const checkout = checkouts.each.get(id) ?? checkouts.all
    if (checkout === undefined) throw new Refused(`${id} has no checkout: --checkout <path> or --checkout ${id}=<path>`, 2)
    if (!isAbsolute(checkout)) throw new Refused(`the checkout of ${id} is not an absolute path: ${checkout}`, 2)
    await head(deps, checkout)
    const own = steps.each.get(id)
    if (own !== undefined && !isAbsolute(own)) throw new Refused(`the steps of ${id} are not an absolute path: ${own}`, 2)
    variants.push({ id, checkout: resolve(checkout), steps: own ?? '' })
  }
  const stackText = one(args, '--stack')
  if (stackText === undefined) throw new Refused('init needs the set\'s pile: --stack <owner/repo>:<the set\'s own branch>, every pull request of the set based on it or on another of the set', 2)
  const stackMatch = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+):(\S+)$/.exec(stackText)
  if (stackMatch === null) throw new Refused(`--stack ${stackText} is not <owner/repo>:<base branch>`, 2)
  if (SHARED_BRANCHES.includes(stackMatch[2] ?? '')) throw new Refused(`--stack ${stackText}: ${stackMatch[2]} carries other work than the set's; base the pile on the set's own branch, made from it`, 2)
  const project = projectFor(deps.env, one(args, '--project') ?? (await projectOfCheckout(deps, variants[0]?.checkout ?? '')))
  const stepsDir = join(pocRoot(deps.env), project, 'steps')
  const set: PocSet = {
    name,
    variants: variants.map(variant => ({ ...variant, steps: variant.steps || join(stepsDir, `${variant.id}.md`) })),
    stack: { repo: stackMatch[1] ?? '', base: stackMatch[2] ?? '' },
    opened_at: deps.now().toISOString(),
  }
  const path = statePath(deps.env, project)
  withLock(path, () => {
    const text = readText(path)
    const state: PocState = text === undefined ? { version: 1, project, sets: [], feedback: [], validated: [] } : parseState(text, path)
    const open = openSet(state)
    if (open !== undefined) throw new Refused(`${project} already has the open set ${open.name} (${open.variants.map(v => v.id).join(', ')}): validate its points into it, or poc.sh close ${open.name}`)
    writeAtomic(path, renderState({ ...state, sets: [...state.sets, set] }))
  })
  for (const variant of set.variants) {
    mkdirSync(dirname(variant.steps), { recursive: true })
    createOnly(variant.steps, '')
  }
  say(deps, `poc set ${name} opened in ${project}: ${set.variants.map(v => `${v.id} (${v.checkout}, steps ${v.steps})`).join('; ')}`)
}

async function projectOfCheckout(deps: Deps, checkout: string): Promise<string> {
  const ran = await git(deps, checkout, ['remote', 'get-url', 'origin'])
  const named = ran.status === 0 ? /([^/:]+?)(?:\.git)?\/?$/.exec(ran.stdout.trim())?.[1] : undefined
  return named ?? basename(checkout)
}

async function feedback(args: Args, deps: Deps): Promise<void> {
  const [target, words] = args.positional
  if (target === undefined || !POINT.test(target) || words === undefined || words.trim() === '' || args.positional.length > 2) {
    throw new Refused('usage: poc.sh feedback <point|variant> "<his words>" --said-at <ISO>', 2)
  }
  const saidAt = one(args, '--said-at')
  if (saidAt === undefined || !ISO.test(saidAt) || Number.isNaN(Date.parse(saidAt))) throw new Refused('--said-at <ISO> is required: when he said it, e.g. 2026-12-12T14:01:00Z', 2)
  const project = projectFor(deps.env, one(args, '--project'))
  const { set } = stateOf(deps.env, project)
  let id = ''
  changeState(deps.env, project, state => {
    id = `F${state.feedback.length + 1}`
    return { ...state, feedback: [...state.feedback, { id, set: set.name, target, words: words.trim(), said_at: new Date(saidAt).toISOString() }] }
  })
  say(deps, `${id} open on ${target}: a steps line cites « ${id} » or his words, and the publication that shows it closes it`)
}

async function validate(args: Args, deps: Deps): Promise<void> {
  const [point] = args.positional
  if (point === undefined || !POINT.test(point) || args.positional.length > 1) throw new Refused('usage: poc.sh validate <point> --pr <owner/repo#n>...', 2)
  const prs = args.flags.get('--pr') ?? []
  if (prs.length === 0) throw new Refused('validate needs the pull request of the choice: --pr <owner/repo#n>', 2)
  for (const pr of prs) if (!PR.test(pr)) throw new Refused(`--pr ${pr} is not <owner/repo#n>`, 2)
  const project = projectFor(deps.env, one(args, '--project'))
  const { state: read, set } = stateOf(deps.env, project)
  const known = new Set(validatedOf(read, set).flatMap(v => v.prs))
  let tip = set.tip ?? set.stack?.base
  for (const pr of prs.filter(p => !known.has(p))) {
    const [, repo = '', number = ''] = PR.exec(pr) ?? []
    const found = (await openPullRequests(repo, deps)).find(p => p.number === Number(number))
    if (found === undefined) throw new Refused(`${pr} is not an open pull request: a point's pull request stays open on the set's pile`)
    if (tip !== undefined && found.base !== tip) throw new Refused(`${pr} is based on ${found.base}: the set's pull requests form one pile, each on the previous one's head; base it on ${tip}`)
    tip = found.ref
  }
  const removed: string[] = []
  changeState(deps.env, project, state => {
    for (const variant of set.variants) {
      const text = readText(variant.steps) ?? ''
      const kept = withoutPoint(text, point)
      if (kept !== text) {
        writeAtomic(variant.steps, kept, 0o644)
        removed.push(servedId(set.name, variant.id))
      }
    }
    const before = state.validated.find(v => v.point === point && v.set === set.name)
    const entry: Validated = { point, set: set.name, prs: [...new Set([...(before?.prs ?? []), ...prs])], at: before?.at ?? deps.now().toISOString() }
    const sets = state.sets.map(s => s.name !== set.name || s.closed_at !== undefined || tip === undefined ? s : { ...s, tip })
    return { ...state, sets, validated: [...state.validated.filter(v => v !== before), entry] }
  })
  say(deps, `${point} validated (${prs.join(', ')}): its block removed from ${removed.length === 0 ? 'no steps (none held it)' : removed.join(', ')}${tip === undefined ? '' : `; the next point's pull request is based on ${tip}`}`)
  const failed: string[] = []
  for (const variant of set.variants.filter(v => v.published !== undefined)) {
    const served = servedId(set.name, variant.id)
    const ran = await deps.preview(['steps', '--id', served, '--steps', variant.steps])
    if (ran.status === 0) say(deps, `catalogue of ${served}: ${point} removed`)
    else failed.push(`the catalogue of ${served} still shows ${point}: preview.sh steps exited ${ran.status}: ${ran.stderr.trim()}; run poc.sh validate ${point} --pr ${prs[0]} again`)
  }
  if (failed.length > 0) throw new Refused(failed)
}

interface OpenPr {
  readonly number: number
  readonly sha: string
  readonly ref: string
  readonly base: string
}

/** The open pull requests of a repository, read through the github engine. */
async function openPullRequests(repo: string, deps: Deps): Promise<OpenPr[]> {
  const ran = await deps.openPrs(repo)
  if (ran.status !== 0) throw new Refused(`the open pull requests of ${repo} cannot be read: ${ran.stderr.trim() || `exit ${ran.status}`}`)
  let list: unknown
  try {
    list = JSON.parse(ran.stdout)
  } catch {
    throw new Refused(`the open pull requests of ${repo} are not JSON`)
  }
  return (Array.isArray(list) ? list : []).filter(isRecord).map(pr => {
    const headPart = isRecord(pr['head']) ? pr['head'] : {}
    const basePart = isRecord(pr['base']) ? pr['base'] : {}
    return { number: Number(pr['number']), sha: String(headPart['sha'] ?? ''), ref: String(headPart['ref'] ?? ''), base: String(basePart['ref'] ?? '') }
  })
}

/** The open pull requests whose heads must be in every publication: the stack's and the validated points'. */
async function stackHeads(set: PocSet, state: PocState, deps: Deps): Promise<{ name: string; sha: string }[]> {
  const validated = validatedOf(state, set).flatMap(v => v.prs).map(pr => PR.exec(pr)).filter(m => m !== null)
  const repos = new Set([...(set.stack === undefined ? [] : [set.stack.repo]), ...validated.map(m => m[1] ?? '')])
  const heads = new Map<string, string>()
  for (const repo of repos) {
    const open = await openPullRequests(repo, deps)
    if (set.stack?.repo === repo) {
      const bases = new Set([set.stack.base])
      for (let grew = true; grew;) {
        grew = false
        for (const pr of open) {
          if (bases.has(pr.base) && !bases.has(pr.ref)) {
            bases.add(pr.ref)
            grew = true
          }
        }
      }
      for (const pr of open) if (bases.has(pr.base)) heads.set(`${repo}#${pr.number}`, pr.sha)
    }
    for (const m of validated) {
      const pr = m[1] === repo ? open.find(p => p.number === Number(m[2])) : undefined
      if (pr !== undefined) heads.set(`${repo}#${pr.number}`, pr.sha)
    }
  }
  return [...heads].map(([name, sha]) => ({ name, sha }))
}

/** The state with what the open set's variant has served: a publication, or nothing. */
function withPublication(state: PocState, set: string, id: string, publication: Publication | undefined): PocState {
  const changed = (variant: Variant): Variant => {
    const { published: _before, ...bare } = variant
    return publication === undefined ? bare : { ...bare, published: publication }
  }
  return { ...state, sets: state.sets.map(s => s.name !== set || s.closed_at !== undefined ? s : { ...s, variants: s.variants.map(v => v.id === id ? changed(v) : v) }) }
}

async function publish(args: Args, deps: Deps): Promise<void> {
  const [id] = args.positional
  if (id === undefined || args.positional.length > 1) throw new Refused('usage: poc.sh publish <variant>', 2)
  const project = projectFor(deps.env, one(args, '--project'))
  const { state, set } = stateOf(deps.env, project)
  const variant = set.variants.find(v => v.id === id)
  if (variant === undefined) throw new Refused(`${id} is not a variant of the set ${set.name}: it publishes ${set.variants.map(v => v.id).join(', ')} and nothing else`)
  const served = servedId(set.name, id)
  const steps = new Map(set.variants.map(v => [v.id, readText(v.steps) ?? '']))
  const mine = steps.get(id) ?? ''
  const reasons: string[] = []
  const validatedPoints = new Set(validatedOf(state, set).map(v => v.point))
  for (const point of stepsPoints(mine).filter(p => validatedPoints.has(p))) {
    reasons.push(`${variant.steps} holds ${point}, validated: remove its block (poc.sh validate ${point} --pr <owner/repo#n> removes it)`)
  }
  const open = feedbackOf(state, set).filter(f => f.closed === undefined)
  for (const item of open.filter(f => ![...steps.values()].some(text => cites(text, f)))) {
    reasons.push(`${item.id} on ${item.target}, said ${item.said_at}, is cited by no steps line: « ${item.words} »`)
  }
  if (reasons.length > 0) throw new Refused(reasons)
  const checkoutHead = await head(deps, variant.checkout)
  for (const pr of await stackHeads(set, state, deps)) {
    if (!(await contains(deps, variant.checkout, pr.sha))) reasons.push(`the head ${short(pr.sha)} of ${pr.name}, open, is not in ${served}: merge it into ${served} first`)
  }
  const first = set.variants[0]
  if (first !== undefined && first.id !== id) {
    const base = first.checkout === variant.checkout ? first.published?.commit : await head(deps, first.checkout)
    // A's commits, from its own checkout, so the check says « not an ancestor » rather than « fetch ».
    if (first.checkout !== variant.checkout) await git(deps, variant.checkout, ['fetch', '-q', first.checkout, 'HEAD'])
    const under = servedId(set.name, first.id)
    if (base === undefined) reasons.push(`${served} is built on ${under}: publish ${under} first`)
    // The same commit is the same code: a checkout shared with A, still on what A serves, or one on the head of A's, would publish A again as B.
    else if (base === checkoutHead) reasons.push(`${served} would serve the code of ${under}: ${variant.checkout} stands on ${short(base)}, the commit of ${under}; check out ${served}'s own commit there, then publish again`)
    else if (!(await contains(deps, variant.checkout, base))) reasons.push(`${under} (${short(base)}) is not an ancestor of ${served} (${short(checkoutHead)}): merge ${under} into ${served} first`)
  }
  if (reasons.length > 0) throw new Refused(reasons)
  const config = parseConfig(readText(configPath(set)), configPath(set))
  const { local } = config
  if (local === undefined) throw new Refused(`${configPath(set)} has no "local": the local router's address the screens are opened through`)
  const ran = await deps.preview(['publish', '--id', served, '--checkout', variant.checkout, '--steps', variant.steps, '--json'])
  if (ran.status !== 0) throw new Refused(`preview.sh publish ${served} exited ${ran.status}: ${ran.stderr.trim()}`)
  const check = async (): Promise<{ published: Published; captures: string }> => {
    const published = parsePublished(ran.stdout)
    const captures = join(pocRoot(deps.env), project, 'captures', served, short(published.commit))
    mkdirSync(captures, { recursive: true })
    const wanted = stepsPoints(mine)
    for (const point of wanted.filter(p => !published.points.some(q => q.point === p))) reasons.push(`${served} ${point}: preview.sh publish gave no link for it`)
    for (const point of published.points.filter(q => !wanted.includes(q.point))) reasons.push(`${served} ${point.point}: preview.sh publish gave a link for it, and the steps do not hold it`)
    if (reasons.length > 0) throw new Refused(reasons)
    const points = wanted.length > 0 ? published.points : [{ point: 'home', title: '', link: published.url }]
    const pages = points.flatMap(point => WIDTHS.map(w => ({
      key: point.point, url: point.link, width: w.width, height: w.height, capture: join(captures, `${point.point}-${w.name}.png`),
    })))
    const route = routeOf(published.url, local)
    const browsed = await deps.browse(pages, { name: 'poc', value: served, url: route.origin }, route, config.login)
    if (browsed.status !== 0) throw new Refused(`the browser could not open the screens (exit ${browsed.status}): ${failureLine(browsed.stderr)}`)
    const seen = parseSeen(browsed.stdout)
    for (const page of pages) {
      const found = seen.find(s => s.key === page.key && s.width === page.width)
      const problems = found === undefined ? ['not opened'] : problemsOf(found, page.url, config.consoleIgnore, config.login?.path)
      for (const problem of problems) reasons.push(`${served} ${page.key} at ${page.width} px: ${problem}`)
    }
    if (reasons.length > 0) throw new Refused(reasons)
    return { published, captures }
  }
  const { published, captures } = await check().catch(async (error: unknown) => {
    // A publication that failed its check does not stay served: the id gets back what it served before, or nothing.
    const ran = await deps.preview(['revert', '--id', served, '--config', join(variant.checkout, '.claude', 'preview.json')])
    const reverted = ran.status === 0 ? parseReverted(ran.stdout) : undefined
    if (reverted !== undefined) changeState(deps.env, project, current => withPublication(current, set.name, id, reverted.publication))
    const line = reverted === undefined
      ? `${served}: ${short(checkoutHead)} failed its check and may still be served: preview.sh revert exited ${ran.status}: ${(ran.stderr || ran.stdout).trim()}`
      : reverted.publication === undefined
        ? `${served} unpublished, nothing of it is served: fix it, then poc.sh publish ${id}`
        : `${served}: ${short(checkoutHead)} not published, its check failed; ${short(reverted.publication.commit)} is served again: fix it, then poc.sh publish ${id}`
    if (error instanceof Refused) throw new Refused([...error.reasons, line], error.code)
    deps.io.err(`ERROR: ${line}\n`)
    throw error
  })
  const at = deps.now().toISOString()
  const closing = open.filter(f => cites(mine, f)).map(f => f.id)
  changeState(deps.env, project, current => ({
    ...withPublication(current, set.name, id, { commit: published.commit, at, url: published.url }),
    feedback: current.feedback.map(f => closing.includes(f.id) && f.closed === undefined ? { ...f, closed: { variant: id, commit: published.commit, at } } : f),
  }))
  say(deps, `${served} published at ${short(published.commit)}: ${published.url}`)
  for (const point of published.points) {
    say(deps, `${point.point} ${point.title} — ${point.link}`)
    say(deps, `  phone ${join(captures, `${point.point}-phone.png`)}  desktop ${join(captures, `${point.point}-desktop.png`)}`)
  }
  if (closing.length > 0) say(deps, `closed: ${closing.join(', ')}`)
}

/** The state of the project's set, as the takeover and anyone else read it. */
export function statusLines(state: PocState): string[] {
  const set = openSet(state)
  if (set === undefined) return [`${state.project}: no open poc set`]
  const lines = [`poc set ${set.name} (${state.project}), opened ${set.opened_at}${set.stack === undefined ? '' : `, stack ${set.stack.repo}:${set.stack.base}`}`]
  for (const variant of set.variants) {
    const points = stepsPoints(readText(variant.steps) ?? '')
    const published = variant.published === undefined ? 'not published' : `published ${short(variant.published.commit)} at ${variant.published.at} ${variant.published.url}`
    const served = servedId(set.name, variant.id)
    lines.push(`${variant.id}: ${published}${served === variant.id ? '' : `, preview id ${served}`}; open points: ${points.length === 0 ? 'none' : points.join(', ')}`)
  }
  const tip = set.tip ?? set.stack?.base
  if (tip !== undefined) lines.push(`pile: the next point's pull request is based on ${tip}`)
  const validated = validatedOf(state, set)
  lines.push(`validated: ${validated.length === 0 ? 'none' : validated.map(v => `${v.point} (${v.prs.join(', ')})`).join(', ')}`)
  const open = feedbackOf(state, set).filter(f => f.closed === undefined)
  lines.push(`open feedback: ${open.length === 0 ? 'none' : ''}`.trimEnd())
  for (const item of open) lines.push(`  ${item.id} on ${item.target}, said ${item.said_at}: « ${item.words} »`)
  return lines
}

function status(args: Args, deps: Deps): void {
  const project = projectFor(deps.env, one(args, '--project'))
  const state = readState(deps.env, project)
  if (state === undefined) throw new Refused(`${project} has no poc state`)
  for (const line of statusLines(state)) say(deps, line)
}

/** The processes a pattern (an extended regular expression, as `pgrep -f` reads one) names, never this one: `ps` lines `<pid> <command>`. */
export function matching(ps: string, patterns: readonly string[], self: number): { pid: number; command: string }[] {
  const usable = patterns.filter(pattern => pattern.trim().length >= 3).map(pattern => {
    try {
      return new RegExp(pattern)
    } catch {
      throw new Refused(`the sweep pattern ${pattern} is not a regular expression`)
    }
  })
  return ps.split('\n').map(line => /^\s*(\d+)\s+(.*)$/.exec(line)).filter(m => m !== null)
    .map(m => ({ pid: Number(m[1]), command: m[2] ?? '' }))
    .filter(p => p.pid !== self && usable.some(pattern => pattern.test(p.command)))
}

/** Kills what the project's preview configuration names; the lines it says. */
export function sweepProject(state: PocState, deps: Pick<Deps, 'ps' | 'kill' | 'pid'>): string[] {
  const set = openSet(state) ?? state.sets.at(-1)
  if (set === undefined) return []
  const config = parseConfig(readText(configPath(set)), configPath(set))
  if (config.sweep.some(pattern => pattern.trim().length < 3)) throw new Refused(`${configPath(set)}: a sweep pattern shorter than three characters would match too much`)
  const lines: string[] = []
  for (const process of matching(deps.ps(), config.sweep, deps.pid)) {
    try {
      deps.kill(process.pid)
      lines.push(`swept ${process.pid} ${process.command}`)
    } catch (error) {
      lines.push(`not swept ${process.pid} ${process.command}: ${(error as Error).message}`)
    }
  }
  return lines.length === 0 ? [`${state.project}: nothing to sweep`] : lines
}

function sweep(args: Args, deps: Deps): void {
  const project = projectFor(deps.env, one(args, '--project'))
  const { state } = stateOf(deps.env, project)
  for (const line of sweepProject(state, deps)) say(deps, line)
}

async function close(args: Args, deps: Deps): Promise<void> {
  const [name] = args.positional
  const project = projectFor(deps.env, one(args, '--project'))
  const { set } = stateOf(deps.env, project)
  if (name !== set.name) throw new Refused(`the open set of ${project} is ${set.name}: poc.sh close ${set.name}`, 2)
  const failed: string[] = []
  for (const variant of set.variants) {
    const served = servedId(set.name, variant.id)
    const config = join(variant.checkout, '.claude', 'preview.json')
    const ran = await deps.preview(['unpublish', '--id', served, ...(existsSync(config) ? ['--config', config] : [])])
    if (ran.status === 0) say(deps, `${served} unpublished`)
    else failed.push(`${served} is still served: preview.sh unpublish exited ${ran.status}: ${ran.stderr.trim()}`)
  }
  // The set stays open until nothing of it is served, so that poc.sh close can be run again.
  if (failed.length > 0) throw new Refused([...failed, `the set ${name} stays open: poc.sh close ${name} again`])
  changeState(deps.env, project, state => ({ ...state, sets: state.sets.map(s => s.name === name && s.closed_at === undefined ? { ...s, closed_at: deps.now().toISOString() } : s) }))
  say(deps, `poc set ${name} closed`)
}

const PREVIEW_HOME_NOTE = 'preview: poc.sh publish and close work in PREVIEW_HOME when set, else in the preview plugin\'s own home; when another home\'s router serves the address, set PREVIEW_HOME to it'

/**
 * What a takeover prints of the PoC sets: each open set's status, after its sweep. Never throws:
 * a state that cannot be read is a line, and the takeover goes on.
 */
export function takeoverLines(env: Env, deps: Pick<Deps, 'ps' | 'kill' | 'pid'>): string[] {
  const root = pocRoot(env)
  const lines: string[] = []
  for (const project of existsSync(root) ? readdirSync(root).sort() : []) {
    try {
      const state = readState(env, project)
      if (state === undefined || openSet(state) === undefined) continue
      lines.push(...statusLines(state), ...sweepProject(state, deps))
      if (openSet(state)?.variants.some(v => v.published !== undefined)) lines.push(PREVIEW_HOME_NOTE)
    } catch (error) {
      lines.push(`${project}: ${(error as Error).message}`)
    }
  }
  return lines
}

function say(deps: Deps, line: string): void {
  deps.io.out(`${line}\n`)
}

const COMMANDS: Record<string, (args: Args, deps: Deps) => void | Promise<void>> = { init, feedback, validate, publish, status, sweep, close }

export async function main(argv: readonly string[], deps: Deps): Promise<number> {
  const [command = '', ...rest] = argv
  const handler = COMMANDS[command]
  try {
    if (handler === undefined) throw new Refused(USAGE, 2)
    await handler(parseArgs(rest), deps)
    return 0
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    for (const reason of error.reasons) deps.io.err(`ERROR: ${reason}\n`)
    return error.code
  }
}

// --- the adapters ------------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url))

/* node:coverage ignore next 10 */
function previewScript(env: Env): string {
  const forced = setting(env, PREVIEW_OVERRIDE)
  if (forced !== undefined) return forced
  try {
    return join(locatePlugin('preview', ['lounisbou'], env), 'skills', 'preview', 'scripts', 'preview.sh')
  } catch (error) {
    if (!(error instanceof NotInstalled)) throw error
    throw new Refused(`${error.message} (${error.fix})`)
  }
}

/* node:coverage ignore next 10 */
async function openPrs(env: Env, repo: string): Promise<Ran> {
  let root: string
  try {
    root = locatePlugin('github', ['lounisbou'], env, { override: ENV.githubRoot })
  } catch (error) {
    if (!(error instanceof NotInstalled)) throw error
    return { status: 1, stdout: '', stderr: `${error.message} (${error.fix})` }
  }
  return run(['python3', join(root, 'engine', 'gh.py'), '--repo', repo, 'pr-list', '--json'], { stderr: 'pipe' })
}

/** This machine's processes, for the sweep. */
/* node:coverage ignore next 5 */
export const machine: Pick<Deps, 'ps' | 'kill' | 'pid'> = {
  ps: () => execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }),
  kill: pid => process.kill(pid, 'SIGTERM'),
  pid: process.pid,
}

/* node:coverage ignore next 19 */
if (isEntry(import.meta.url)) {
  const env = process.env
  process.exitCode = await main(process.argv.slice(2), {
    env,
    io: processIo,
    now: () => new Date(),
    run,
    preview: async args => {
      try {
        return await run(['bash', previewScript(env), ...args], { stderr: 'pipe' })
      } catch (error) {
        return { status: 1, stdout: '', stderr: (error as Error).message }
      }
    },
    openPrs: repo => openPrs(env, repo),
    browse: (pages, cookie, route, login) => run(['python3', join(here, 'poc-browse.py')], { stderr: 'pipe', input: JSON.stringify({ pages, cookie, route, login }) }),
    ...machine,
  })
}
