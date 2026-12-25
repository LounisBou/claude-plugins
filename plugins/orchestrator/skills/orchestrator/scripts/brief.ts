// brief — the briefs printed from the state, never typed.
//
//   brief.sh phase --record <dispatch record> --row <id> --worktree <dir> --branch <b>
//     --orchestrator "<name [ref]>" --out <path> [--plan <phase file> [--phase "<heading>"]] [--base <ref>] [--spec <path>]
//     [--report <path>] [--scope "<text>"] [--repo <owner/name>]
//   brief.sh audit --subject <s> --repository <dir> --briefs <dir> --words "<his words>"
//   brief.sh rotation --record <dispatch record> --row <id> --phase-brief <path> --worktree <dir> --orchestrator "<name [ref]>"
//     --tty <old agent's tty> --title "<Work: x>" --out <path> [--base <ref>] [--plan <path> [--phase "<heading>"]]
//     [--report <the old agent's report>] [--new-report <path>] [--in-flight "<line>"] [--decisions "<line>"] [--repo <owner/name>]
//   brief.sh auditor-takeover --name "<Audit: x>" --tty <tty> --report <path> --repository <dir> [--brief <path>]
//   brief.sh coordinator-takeover --name "<Coord: x>" --tty <tty>
//
// Each fills a template of the plugin (`templates/`) from what the state already holds: `phase` from
// the dispatch record's row, the plan's phase (its file, or its section with --phase), the spec
// `goals.md` names and the sections of it that phase cites, and the base's head (--base, else origin's
// head branch, here and in `rotation`); `rotation` from the
// row, git (branch, head, the commits landed since the base, what is uncommitted), the plan's open
// items and the replaced agent's last report, the agent's two lines (in flight, decisions) when it
// gave them, and says the launcher's line that starts the replacement on it (`rotate`, or `spawn` for an
// agent already gone);
// `audit` from his words, which are the auditor's whole mission, and the repository; the two
// takeovers from what the operator sent the session handing over (lib/operator-words.ts), printed first, its
// to-do list and, for the coordinator, its notes, for the auditor his words in its launch brief and the last section of its report. The
// session that dispatches passes paths and, at most, a few words of its own judgment; a brief typed by
// hand cost its orchestrator thousands of tokens of context each. `phase`, `rotation` and `audit`
// write the brief to a file and say its path; a takeover prints its text, as `succession.sh takeover` does. A field the
// template holds that this command does not fill is refused, so no brief leaves with a `{{FIELD}}`.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readText } from '../../../core/store.ts'
import type { Env } from '../../../core/paths.ts'
import { openTodos, todoItems, todoPath, type TodoItem } from '../../../hooks/todo-format.ts'
import { parseRecord, protectedRoot, stateRoot, type Row } from './dispatch-record.ts'
import { sentOn, wordsSection, type Sent } from './lib/operator-words.ts'
import { isEntry, processIo, type Io } from './lib/process.ts'
import { goalsFileOf } from './lib/record-paths.ts'
import { placeholdersOf } from './review-brief.ts'
import { fill, projectOf, tmuxWindow, tmuxWindowName } from './succession.ts'

export const USAGE = 'usage: brief.sh {phase|rotation|audit|auditor-takeover|coordinator-takeover} --<field> <value>... (see header)'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..', '..')
const template = (name: string): string => join(root, 'templates', name)
export const TEMPLATES = {
  phase: template('agent-phase-brief.md'),
  rotation: template('agent-rotation-brief.md'),
  audit: template('agent-audit-brief.md'),
  'auditor-takeover': template('auditor-succession-brief.md'),
  'coordinator-takeover': template('coordinator-succession-brief.md'),
} as const
type Command = keyof typeof TEMPLATES
/** The handshake both takeovers open on, written once and put in place of `{{TAKEOVER_HANDSHAKE}}`. */
export const HANDSHAKE = template('takeover-handshake.md')

const SCRIPT = join(here, 'brief.sh')
const LAUNCHER = join(root, 'skills', 'iterm-agents', 'scripts', 'iterm-agent.sh')
const COORDINATOR = join(root, 'skills', 'coordinator', 'scripts', 'coordinator.sh')
const CHECKLIST = join(root, 'skills', 'orchestrator', 'references', 'screenshot-checklist.md')
/** The coordinator's notes are printed this far, at most. */
export const NOTES_CAP = 4000

/** The flags each command takes: required, then optional. */
const FLAGS: Record<Command, { readonly required: readonly string[]; readonly optional: readonly string[]; readonly paths: readonly string[] }> = {
  phase: {
    required: ['record', 'row', 'worktree', 'branch', 'orchestrator', 'out'],
    optional: ['plan', 'base', 'spec', 'report', 'scope', 'repo', 'phase'],
    paths: ['record', 'plan', 'worktree', 'out', 'report'],
  },
  rotation: {
    required: ['record', 'row', 'phase-brief', 'worktree', 'orchestrator', 'tty', 'title', 'out'],
    optional: ['base', 'plan', 'phase', 'report', 'new-report', 'in-flight', 'decisions', 'repo'],
    paths: ['record', 'phase-brief', 'worktree', 'out', 'plan', 'report', 'new-report'],
  },
  audit: {
    required: ['subject', 'repository', 'briefs', 'words'],
    optional: [],
    paths: ['repository', 'briefs'],
  },
  'auditor-takeover': { required: ['name', 'tty', 'report', 'repository'], optional: ['brief'], paths: ['report', 'repository', 'brief'] },
  'coordinator-takeover': { required: ['name', 'tty'], optional: [], paths: [] },
}

export type Fields = Readonly<Record<string, string>>

/** The command and its fields from the command line, or the line that says what is wrong. */
export function parseArgs(argv: readonly string[]): { readonly command: Command; readonly fields: Fields } | { readonly error: string } {
  const [command = '', ...rest] = argv
  if (!(command in FLAGS)) return { error: USAGE }
  const spec = FLAGS[command as Command]
  const fields: Record<string, string> = {}
  for (let k = 0; k < rest.length; k += 2) {
    const flag = rest[k] ?? ''
    const name = flag.slice(2)
    if (!flag.startsWith('--') || ![...spec.required, ...spec.optional].includes(name)) return { error: `${command}: unknown argument: ${flag} (${USAGE})` }
    const value = rest[k + 1]
    if (value === undefined || value.startsWith('--')) return { error: `${command}: ${flag} needs a value` }
    fields[name] = value
  }
  for (const name of spec.required) if ((fields[name] ?? '').trim() === '') return { error: `${command}: --${name} is required (${USAGE})` }
  for (const name of spec.paths) if (fields[name] !== undefined && !isAbsolute(fields[name] ?? '')) return { error: `${command}: --${name} is an absolute path, got: ${fields[name]}` }
  if (fields['row'] !== undefined && !/^[1-9][0-9]*$/.test(fields['row'])) return { error: `${command}: --row is the row's id, got: ${fields['row']}` }
  return { command: command as Command, fields }
}

export interface Deps {
  readonly env: Env
  readonly now: () => Date
  /** `git -C <dir> <args>`'s stdout trimmed, undefined when it fails. */
  readonly git: (dir: string, args: readonly string[]) => string | undefined
  /** The index of the home-session window a tty is, undefined for a tab (default: tmux's own answer). */
  readonly paneWindow?: (tty: string) => number | undefined
  /** The name of the window a tty is in: the replaced agent's title, which the launcher guards on (default: tmux's own answer). */
  readonly paneName?: (tty: string) => string | undefined
  /** What the operator sent the session on a tty (default: the launcher's `words`). */
  readonly words?: (tty: string) => Sent
}

/**
 * The refusal when the report a brief names is taken: an existing file (the new agent would overwrite it), or the
 * replaced agent's own report. Undefined when the path is free. `flag` is the one the operator passes to choose another.
 */
function reportTaken(path: string, flag: string, replaced?: string): string | undefined {
  if (path === replaced) return `${path} is the report of the worker replaced: pass ${flag} <a new path>`
  if (existsSync(path)) return `${path} already exists, and the worker would overwrite it: pass ${flag} <a new path>`
  return undefined
}

/** The command's values, or the reason it cannot fill them. */
type Values = Record<string, string> | { readonly error: string }

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined)

const goalsValue = (goals: string | undefined, key: string): string => new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(goals ?? '')?.[1]?.trim() ?? ''

/** The row's tier as the agent reads it: the tier, else the model and effort the dispatch chose. */
export function tierOf(row: Row): string {
  const words = (key: string): string => (typeof row[key] === 'string' ? (row[key] as string) : '')
  const model = words('model') === '' ? '' : `model ${words('model')}${words('effort') === '' ? '' : `, effort ${words('effort')}`}`
  return [words('tier'), model].filter(part => part !== '').join(', ') || 'the host default'
}

/** A section of a markdown file: its heading line and its lines, 1-based and inclusive. */
export interface Section {
  readonly heading: string
  readonly from: number
  readonly to: number
  readonly text: string
}

const HEADING = /^(#{1,6})\s+(.*)$/

/** The first section whose heading holds `words`, up to the next heading of its level or above; undefined when none does. */
export function sectionOf(text: string, words: string): Section | undefined {
  const lines = text.split('\n')
  const at = lines.findIndex(line => HEADING.test(line) && line.includes(words))
  if (at < 0) return undefined
  const level = (HEADING.exec(lines[at] ?? '')?.[1] ?? '#').length
  let end = at + 1
  while (end < lines.length && !((HEADING.exec(lines[end] ?? '')?.[1]?.length ?? 99) <= level)) end++
  while (end > at + 1 && (lines[end - 1] ?? '').trim() === '') end--
  return { heading: (lines[at] ?? '').trim(), from: at + 1, to: end, text: lines.slice(at, end).join('\n') }
}

const where = (section: Section): string => `section « ${section.heading} », lines ${section.from}–${section.to}`

/** The spec's sections a text cites as `§<n>`, found by their heading's number; each once, in the order cited. */
export function citedSections(cites: string, spec: string): Section[] {
  const numbers = [...new Set([...cites.matchAll(/§\s?([0-9]+(?:\.[0-9]+)*)/g)].map(m => m[1] ?? ''))]
  return numbers.flatMap(n => {
    const line = spec.split('\n').find(l => new RegExp(`^#{1,6}\\s+(?:§\\s?)?${n.replace(/\./g, '\\.')}(?:[.)]?\\s|$)`).test(l))
    const found = line === undefined ? undefined : sectionOf(spec, line.replace(HEADING, '$2'))
    return found === undefined ? [] : [found]
  })
}

/** The row of the record, open, or the reason it cannot be read. */
function openRow(f: Fields): { readonly row: Row } | { readonly error: string } {
  const recordText = readText(f['record'] ?? '')
  if (recordText === undefined) return { error: `no dispatch record at ${f['record']}` }
  const row = parseRecord(recordText).find(r => String(r['id']) === f['row'])
  if (row === undefined) return { error: `row ${f['row']} is not in ${f['record']}` }
  if (row['state'] !== 'open') return { error: `row ${f['row']} is not open` }
  return { row }
}

/** The rules for the work's checks: the browser captures and the E2E. */
const CHECK_RULES = [
  `- A frontend surface created or substantially changed is tested in a real browser with Playwright, on seeded or fixture data, its screenshots in the pull request's description, never committed. The report names the Playwright run. No secret, token, personal data, internal host or local path is visible in a capture. Audit each capture against \`${CHECKLIST}\`; the report carries \`<image>: clean\` or \`<image>: <defect>\` per image. A capture that shows a defect is not delivered: fix it, retake, audit again. A screen with no data for your account is seeded, never skipped; if you cannot, STOP. A minor change says so and why in the report.`,
  '- E2E as the pull request\'s check plan requires; the report carries `E2E: <test path(s)> — <command> — passed` or `E2E: none — <reason>`, never the description.',
].join('\n')

/** The delivery lines: the push, the draft pull request and the turn's last line. */
const deliveryOf = (branch: string, base: string, report: string): string => [
  `- Push with one bare command, \`git push -u origin ${branch}\`.`,
  `- Draft pull request on \`${base}\`, opened with the github tool's \`pr-create --draft\` (where the repository's own instructions ask for a pull request opened ready for review, \`pr-create\` with \`draft: false\` instead). Never put the \`Ready\` label: that is the github ready gate's; its title and description follow the rules that tool shows. Figures once, on the final head. You never watch its checks.`,
  `- Your turn ends on \`<repo>#<pr> <head7> — <verdict> — blocking: <file:line, …|none> — report: ${report}\`, then the status line. You may be closed when your pull request is Ready: the orchestrator resumes you or starts a fresh worker for later work.`,
].join('\n')

/** An investigation's delivery: its report alone, never a push or a pull request. */
const reportDeliveryOf = (report: string): string =>
  `- No commit, push or pull request: your delivery is the report.\n- Your turn ends on \`report: ${report}\`, then the status line.`

/*
 * The base a brief names when none is given: the head branch the origin itself answers. The checkout's
 * `origin/HEAD` is not it: a clone of a local source records the branch that source had checked out.
 */
function defaultBase(worktree: string, deps: Deps): string {
  const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(deps.git(worktree, ['ls-remote', '--symref', 'origin', 'HEAD']) ?? '')?.[1]
  return `origin/${branch ?? 'main'}`
}

/**
 * The brief's first block: what the operator said that turned into the row, each item of the orchestration's
 * to-do list that names it, word for word and dated, above everything the orchestrator adds; with none, the
 * brief says the work comes from a session. Then the heading the orchestrator's own lines stand under.
 */
export function hisWordsOn(text: string | undefined, row: string): string {
  const said = todoItems(text ?? '').filter(item => (item.rows ?? []).map(String).includes(row))
  const words = said.length === 0
    ? 'None: no request of his turned into this row, the work comes from a session.'
    : said.map(item => `- ${item.said_at}: « ${item.words} »`).join('\n')
  return `## His words, which outrank everything below\n\n${words}\n\n## The orchestrator's additions\n\n`
}

/** The row's definition of done as its opening wrote it: the goal it serves and what is true when it is finished. */
export function finishOf(row: Row): string {
  const said = (key: string): string => (typeof row[key] === 'string' ? (row[key] as string).trim() : '')
  return `${said('goal') === '' ? '' : ` — goal: ${said('goal')}`}${said('done') === '' ? '' : ` — finished when: ${said('done')}`}`
}

function phaseValues(f: Fields, deps: Deps): Values {
  const found = openRow(f)
  if ('error' in found) return found
  const row = found.row
  // A defect the operator reported is dispatched on its row alone: no plan, and then no spec is owed.
  const planned = f['plan'] !== undefined
  const plan = planned ? readText(f['plan'] ?? '') : ''
  if (plan === undefined) return { error: `no plan file at ${f['plan']}` }
  if (!planned && f['phase'] !== undefined) return { error: '--phase names a heading of --plan, and none is given' }
  const section = f['phase'] === undefined ? undefined : sectionOf(plan, f['phase'])
  if (f['phase'] !== undefined && section === undefined) return { error: `no heading of ${f['plan']} holds « ${f['phase']} »` }
  const spec = f['spec'] ?? goalsValue(readText(goalsFileOf(f['record'] ?? '')), 'spec')
  if (planned && spec === '') return { error: `--spec is required: no goals.md beside ${f['record']} names one` }
  const worktree = f['worktree'] ?? ''
  if (!existsSync(worktree)) return { error: `no checkout at ${worktree}` }
  const base = f['base'] ?? defaultBase(worktree, deps)
  const label = typeof row['label'] === 'string' ? row['label'] : ''
  const note = typeof row['note'] === 'string' && row['note'] !== '' ? ` — note: ${row['note']}` : ''
  const out = f['out'] ?? ''
  const report = f['report'] ?? join(dirname(out), `report-${basename(out)}`)
  const taken = reportTaken(report, '--report')
  if (taken !== undefined) return { error: taken }
  const title = section?.heading.replace(HEADING, '$2') ?? /^# +(.+)$/m.exec(plan)?.[1]?.trim() ?? (label || basename(f['plan'] ?? '') || `row ${f['row']}`)
  // The phase's section and the spec's sections it cites are named, so the agent reads those and not both files whole.
  const cited = section === undefined ? [] : citedSections(section.text, readText(spec) ?? '')
  return {
    PROJECT: (f['repo'] ?? projectOf(worktree, f['record'] ?? '')).split('/').at(-1) ?? '',
    TITLE: title,
    HIS_WORDS: hisWordsOn(readText(todoPath(stateRoot(deps.env), f['orchestrator'] ?? '')), f['row'] ?? ''),
    ROW_ID: f['row'] ?? '',
    ROW: `${f['row']} ${label}${note}${finishOf(row)}`,
    SPEC: spec === '' || spec === 'none' ? 'none' : `\`${spec}\`${cited.length === 0 ? '' : `, ${cited.map(where).join('; ')}`}`,
    PLAN: planned
      ? `\`${f['plan'] ?? ''}\`${section === undefined ? '' : `, ${where(section)}`} — its scope, non-goals, files, contracts, tests and definition of done are yours, nothing beyond.`
      : 'none — the row is your whole scope: the defect it names, its fix and the one test that fails without the fix. No other test, message, rename or refactor.',
    READ: !planned ? 'the row' : section === undefined ? 'the spec, the plan' : cited.length === 0 ? 'the plan\'s section above, the spec by the sections it names' : 'the plan\'s section and the spec\'s sections above',
    SCOPE: f['scope'] === undefined ? '' : `Scope from the orchestrator: ${f['scope']}\n`,
    WORKTREE: worktree,
    BRANCH: f['branch'] ?? '',
    BASE: base,
    BASE_HEAD: deps.git(worktree, ['rev-parse', '--short=12', base]) ?? 'a head this command could not read',
    TIER: tierOf(row),
    ORCHESTRATOR: f['orchestrator'] ?? '',
    REPORT_PATH: report,
    CHECK_RULES,
    DELIVERY: row['class'] === 'investigation' ? reportDeliveryOf(report) : deliveryOf(f['branch'] ?? '', base, report),
  }
}

/** At most `cap` lines, the rest counted. */
const capped = (lines: readonly string[], cap: number): string =>
  lines.length === 0 ? 'none' : [...lines.slice(0, cap), ...(lines.length > cap ? [`… and ${lines.length - cap} more`] : [])].map(line => `\n  - ${line}`).join('')

/** The last review verdict a row recorded, as one line. */
function lastGate(row: Row): string {
  const verdict = field(field(row['review'], 'verdict'), 'result')
  if (typeof verdict !== 'string') return 'none recorded'
  const head = field(field(row['review'], 'verdict'), 'head')
  const words = field(field(row['review'], 'verdict'), 'words')
  return `${verdict}${typeof head === 'string' ? ` at ${head.slice(0, 12)}` : ''}${typeof words === 'string' && words !== '' ? ` — ${words}` : ''}`
}

/** The rotation's values; the `rotate` or `spawn` line is the caller's to print. */
function rotationValues(f: Fields, deps: Deps): Values {
  const found = openRow(f)
  if ('error' in found) return found
  const row = found.row
  const worktree = f['worktree'] ?? ''
  const phaseBrief = readText(f['phase-brief'] ?? '')
  // A closed agent's checkout is swept once its resume window has passed: the refusal says how to make it again.
  if (!existsSync(worktree)) {
    const pushed = /^Branch: `?([^`,\s]+)/m.exec(phaseBrief ?? '')?.[1] ?? '<the pushed branch>'
    return { error: `no checkout at ${worktree}: make it again from the pushed branch, \`workspace.sh create <the ${basename(dirname(worktree))} repository> ${basename(worktree)} --base ${pushed}\`, then print this brief again` }
  }
  if (phaseBrief === undefined) return { error: `no phase brief at ${f['phase-brief']}` }
  const base = f['base'] ?? defaultBase(worktree, deps)
  const branch = deps.git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'a branch this command could not read'
  const plan = f['plan'] === undefined ? undefined : readText(f['plan'])
  if (f['plan'] !== undefined && plan === undefined) return { error: `no plan file at ${f['plan']}` }
  const section = plan === undefined || f['phase'] === undefined ? undefined : sectionOf(plan, f['phase'])
  if (f['phase'] !== undefined && plan !== undefined && section === undefined) return { error: `no heading of ${f['plan']} holds « ${f['phase']} »` }
  const scope = section?.text ?? plan ?? ''
  const open = scope.split('\n').filter(line => /^\s*[-*] \[ \]/.test(line)).map(line => line.replace(/^\s*[-*] \[ \]\s*/, ''))
  const scopeAt = f['plan'] === undefined ? 'the phase brief\'s plan' : `\`${f['plan']}\`${section === undefined ? '' : `, ${where(section)}`}`
  const report = f['report'] ?? ''
  const out = f['out'] ?? ''
  const label = typeof row['label'] === 'string' ? row['label'] : ''
  const newReport = f['new-report'] ?? join(dirname(out), `report-${basename(out)}`)
  const taken = reportTaken(newReport, '--new-report', f['report'])
  if (taken !== undefined) return { error: taken }
  return {
    PROJECT: (f['repo'] ?? projectOf(worktree, f['record'] ?? '')).split('/').at(-1) ?? '',
    TITLE: label || (f['title'] ?? ''),
    ROW_ID: f['row'] ?? '',
    PHASE_BRIEF: f['phase-brief'] ?? '',
    WORKTREE: worktree,
    BRANCH: branch,
    BASE: base,
    BASE_HEAD: deps.git(worktree, ['rev-parse', '--short=12', base]) ?? 'a head this command could not read',
    HEAD: deps.git(worktree, ['rev-parse', '--short=12', 'HEAD']) ?? 'unread',
    LANDED: capped((deps.git(worktree, ['log', '--oneline', '--no-decorate', `${base}..HEAD`]) ?? '').split('\n').filter(line => line !== ''), 30),
    UNCOMMITTED: capped((deps.git(worktree, ['status', '--porcelain']) ?? '').split('\n').filter(line => line.trim() !== ''), 20),
    IN_FLIGHT: f['in-flight'] ?? 'nothing said: the worker gave no line (gone, or nothing in flight); read the uncommitted files above',
    LAST_GATE: lastGate(row),
    LAST_REPORT: report !== '' && existsSync(report) ? `\`${report}\`` : 'none',
    REMAINING: open.length > 0 ? `The open items of ${scopeAt}:${capped(open, 30)}` : `${scopeAt}, less what Landed lists.`,
    DECISIONS: f['decisions'] ?? 'none beyond the phase brief',
    TIER: tierOf(row),
    ORCHESTRATOR: f['orchestrator'] ?? '',
    REPORT_PATH: newReport,
  }
}

/** A value as one shell word. */
const shellQuote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

/** An agent already gone: no tty, or the `none` the record gives it. Nothing is open to rotate. */
const isGone = (f: Fields): boolean => (f['tty'] ?? '') === '' || f['tty'] === 'none'

/**
 * The launch flags of a replacement, from the row: its tier, else the model and its effort (the launcher takes
 * the pair together). A row with neither gives '': the launcher refuses a spawn that names no launch.
 */
function spawnArgsOf(row: Row): string {
  const words = (key: string): string => (typeof row[key] === 'string' ? (row[key] as string) : '')
  if (words('tier') !== '') return `--tier ${shellQuote(words('tier'))}`
  if (words('model') === '' || words('effort') === '') return ''
  return `--model ${shellQuote(words('model'))} --effort ${shellQuote(words('effort'))}`
}

/**
 * The launcher's line that starts the replacement on the rotation brief and closes the old agent. For a
 * window of a home session (`window`) it carries `--expect-title`, which the launcher requires there: the
 * window's name is fixed, and the tty printed here may be another agent's by the time the line runs. `expect` is
 * that name, the replaced agent's window: the new agent's title is not in it. An agent already gone (`isGone`)
 * has nothing to rotate: its line is a `spawn` with the row's launch flags (`launch`).
 */
export function rotateLine(f: Fields, window = false, launch = '', expect = f['title'] ?? ''): string {
  const q = shellQuote
  if (isGone(f)) return [LAUNCHER, 'spawn', '--dir', q(f['worktree'] ?? ''), '--trust', '--right-of', 'self', launch,
    '--title', q(f['title'] ?? ''), '--brief', q(f['out'] ?? ''), '--orchestrator', q(f['orchestrator'] ?? '')].filter(part => part !== '').join(' ')
  return [LAUNCHER, 'rotate', '--old-tty', f['tty'] ?? '', '--dir', q(f['worktree'] ?? ''), '--title', q(f['title'] ?? ''),
    '--brief', q(f['out'] ?? ''), '--orchestrator', q(f['orchestrator'] ?? ''), '--right-of', 'self',
    ...(window ? ['--expect-title', q(expect)] : [])].join(' ')
}

/** The line the rotation prints after its brief: `rotate`, or `spawn` for an agent already gone. */
function rotationSaid(f: Fields, deps: Deps): string {
  if (isGone(f)) {
    const found = openRow(f)
    const launch = 'error' in found ? '' : spawnArgsOf(found.row)
    return launch === '' ? 'spawn: none — the row names neither a tier nor a model with its effort: choose the launch before spawning'
      : `spawn: ${rotateLine(f, false, launch)}`
  }
  const tty = f['tty'] ?? ''
  const window = (deps.paneWindow ?? tmuxWindow)(tty) !== undefined
  return `rotate: ${rotateLine(f, window, '', (deps.paneName ?? tmuxWindowName)(tty) ?? f['title'] ?? '')}`
}

/** A subject as a file name takes it. */
export const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'audit'

/** The local calendar date, as `date +%F` prints it. */
const localDate = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

/** Where `audit` writes the brief of a subject, and where a takeover given no --brief looks for it. */
export const auditBriefPath = (briefs: string, subject: string): string => join(briefs, `audit-${slug(subject)}-brief.md`)

function auditValues(f: Fields, deps: Deps): Values {
  const repository = f['repository'] ?? ''
  if (!existsSync(repository)) return { error: `no repository at ${repository}` }
  const briefs = f['briefs'] ?? ''
  const subject = f['subject'] ?? ''
  return {
    PROJECT: projectOf(repository, join(repository, 'x')).split('/').at(-1) ?? '',
    SUBJECT: subject,
    WORDS: f['words'] ?? '',
    REPOSITORY: repository,
    REPORT_PATH: join(briefs, 'audits', `${localDate(deps.now())}-${slug(subject)}.md`),
    BRIEF_PATH: auditBriefPath(briefs, subject),
    SUCCESSION_TEMPLATE: TEMPLATES['auditor-takeover'],
    ITERM_AGENT_SH: LAUNCHER,
    BRIEF_SH: SCRIPT,
  }
}

/** A holder's open to-do items, one line each with his words and when he said them. */
export function todoLines(text: string | undefined): string {
  const open = openTodos(todoItems(text ?? ''))
  if (open.length === 0) return 'none'
  const line = (item: TodoItem): string => `[${item.id}] ${item.label}: « ${item.words} » (${item.said_at})${item.deferred ? ` deferred: ${item.deferred}` : ''}`
  return open.map(item => `\n  - ${line(item)}`).join('')
}

/** The subject of a session's name, its role and reference left off. */
const subjectOf = (name: string): string => name.trim().replace(/ \[[^\]\s]+\]$/, '').replace(/^[A-Za-z]+ ?: */, '').trim()

/**
 * The step of a coordinator's or an auditor's takeover that ends its predecessor, as an orchestrator's
 * does: where the predecessor is window 0 of the home session the successor was spawned in, the launcher's
 * `takeover`, which waits for its « handed over », kills that window and moves the successor's to index 0;
 * else the `close` of its tab, introduced by `tab` and followed by `after`. `expect` is the title the
 * launcher checks before it ends anything.
 */
export function closeStep(tty: string, expect: string, deps: Deps, tab: string, after = ''): string {
  const line = (verb: string): string => `\n\n   \`\`\`\n   ${LAUNCHER} ${verb} --tty ${tty} --expect-title "${expect}"\n   \`\`\``
  if ((deps.paneWindow ?? tmuxWindow)(tty) === 0) {
    return `**TAKE WINDOW 0**, nothing asked of the operator: your predecessor runs in window 0 of your home session. Run at once, with \`timeout: 600000\`; it waits for its « handed over », or five minutes of an idle transcript, then ends it and moves your window to index 0; its \`took window 0\` line is the proof:${line('takeover')}`
  }
  return `${tab}${line('close')}\n\n   Run it with \`timeout: 600000\`: his guard of a succession waits in it, and a refusal keeps the tab.${after}`
}

/** His words to the predecessor of a takeover and to the sessions of its name before it, the section printed first. */
const hisWords = (name: string, tty: string, deps: Deps): string =>
  wordsSection(stateRoot(deps.env), name, tty, deps.words ?? (on => sentOn(LAUNCHER, on, deps.env)), deps.now())

/** What a report's last section may weigh in a takeover. */
export const REPORT_STATE_CAP = 12000

/**
 * What an auditor's successor reads of the report: its last `## ` section, where the predecessor wrote
 * what it holds, within REPORT_STATE_CAP characters. The sections above are history, read by no takeover.
 */
export function reportState(text: string | undefined): string {
  if (text === undefined || text.trim() === '') return 'none: the report is not written'
  const lines = text.replace(/\n+$/, '').split('\n')
  const start = Math.max(0, lines.findLastIndex(line => line.startsWith('## ')))
  const section = lines.slice(start).join('\n')
  if (section.length <= REPORT_STATE_CAP) return section
  const kept = [...section].slice(0, REPORT_STATE_CAP).join('')
  return `${kept}\n[… cut at ${REPORT_STATE_CAP} characters: the section starts at line ${start + 1} of the report]`
}

/**
 * His words as an auditor's launch brief holds them: its « His words » section, else the whole brief
 * (one written before that section existed, or by hand), within REPORT_STATE_CAP characters. A brief
 * that is not there is said, with where it was looked for: the successor asks him, it invents no mission.
 */
export function missionOf(text: string | undefined, path: string): string {
  if (text === undefined || text.trim() === '') return `none: no launch brief at ${path}. Ask him what your mission is before anything else.`
  const lines = text.replace(/\n+$/, '').split('\n')
  const start = lines.findIndex(line => line.trim() === '## His words')
  const rest = start < 0 ? lines : lines.slice(start + 1)
  const end = start < 0 ? -1 : rest.findIndex(line => line.startsWith('## '))
  const section = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim()
  return section.length <= REPORT_STATE_CAP ? section : `${[...section].slice(0, REPORT_STATE_CAP).join('')}\n[… cut at ${REPORT_STATE_CAP} characters: read the rest in ${path}]`
}

function auditorValues(f: Fields, deps: Deps): Values {
  const repository = f['repository'] ?? ''
  const name = f['name'] ?? ''
  // The brief the launch wrote: named, else beside the report's directory under the subject's name.
  const brief = f['brief'] ?? auditBriefPath(dirname(dirname(f['report'] ?? '')), subjectOf(name))
  return {
    HIS_WORDS: hisWords(name, f['tty'] ?? '', deps),
    MISSION: missionOf(readText(brief), brief),
    BRIEF_PATH: brief,
    REPORT_STATE: reportState(readText(f['report'] ?? '')),
    PROJECT: projectOf(repository, join(repository, 'x')).split('/').at(-1) ?? '',
    SUBJECT: subjectOf(name),
    PREDECESSOR: name,
    PREDECESSOR_TTY: f['tty'] ?? '',
    REPORT_PATH: f['report'] ?? '',
    CLOSE_STEP: closeStep(f['tty'] ?? '', `Audit: ${subjectOf(name)}`, deps,
      `**Close its tab**, once \`list\` still shows an \`Audit:\` session on ${f['tty'] ?? ''} that is not yours; its \`closed 1 session\` line is the proof:`),
    OPERATOR_WORK: todoLines(readText(todoPath(stateRoot(deps.env), name))),
    ITERM_AGENT_SH: LAUNCHER,
    BRIEF_SH: SCRIPT,
    REPOSITORY: repository,
  }
}

function coordinatorValues(f: Fields, deps: Deps): Values {
  const state = stateRoot(deps.env)
  const name = f['name'] ?? ''
  const notesFile = join(state, 'coordinator', 'notes.md')
  const notes = readText(notesFile)
  return {
    HIS_WORDS: hisWords(name, f['tty'] ?? '', deps),
    SUBJECT: subjectOf(name),
    PREDECESSOR: name,
    PREDECESSOR_TTY: f['tty'] ?? '',
    CLOSE_STEP: closeStep(f['tty'] ?? '', 'Coord:', deps,
      `**CLOSE ITS TAB**, nothing asked of the operator, one the launcher did not open included, once \`list\` still shows a session on ${f['tty'] ?? ''} that is not \`self\`; its \`closed 1 session\` line is the proof (a predecessor the launcher did not open: the title \`list\` printed for it as \`--expect-title\`):`,
      `\n\n   Where the host refuses the close, message \`${name}\` « call mcp__orchestrator__end_session », prove its end with \`verify --tty ${f['tty'] ?? ''}\` silent at exit 1, and tell the operator in one line that its tab holds only a shell.`),
    NOTES_CAP: String(NOTES_CAP),
    NOTES_FILE: notesFile,
    NOTES: notes === undefined || notes.trim() === '' ? 'none' : [...notes].slice(0, NOTES_CAP).join('').replace(/\n+$/, ''),
    TODO: todoLines(readText(todoPath(state, name))),
    ITERM_AGENT_SH: LAUNCHER,
    COORDINATOR_SH: COORDINATOR,
    BRIEF_SH: SCRIPT,
    STATE_DIR: protectedRoot(deps.env),
    DATA_DIR: state,
  }
}

const VALUES: Record<Command, (f: Fields, deps: Deps) => Values> = {
  phase: phaseValues,
  rotation: rotationValues,
  audit: auditValues,
  'auditor-takeover': auditorValues,
  'coordinator-takeover': coordinatorValues,
}

/** `git -C <dir>`, its stdout less the blank at its end (a status line starts with its column, a space when unstaged); undefined when it fails or prints nothing. */
export function git(dir: string, args: readonly string[]): string | undefined {
  try {
    const out = execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trimEnd()
    return out.trim() === '' ? undefined : out
  } catch {
    return undefined
  }
}

/**
 * Fills the command's template and writes it (`phase`, `rotation`, `audit`) or prints it (the takeovers); returns
 * the exit status. `templates` stands in for the plugin's files in a test.
 */
export function main(argv: readonly string[], io: Io, deps: Deps, templates: Readonly<Record<Command, string>> = TEMPLATES, handshake: string = HANDSHAKE): number {
  const parsed = parseArgs(argv)
  const fail = (message: string): number => {
    io.err(`brief: ${message}\n`)
    return 2
  }
  if ('error' in parsed) return fail(parsed.error)
  const own = readText(templates[parsed.command])
  if (own === undefined) return fail(`the plugin's template ${templates[parsed.command]} cannot be read`)
  const shared = own.includes('{{TAKEOVER_HANDSHAKE}}') ? readText(handshake) : ''
  if (shared === undefined) return fail(`the plugin's template ${handshake} cannot be read`)
  const text = own.replace('{{TAKEOVER_HANDSHAKE}}', shared.replace(/\n+$/, ''))
  const values = VALUES[parsed.command](parsed.fields, deps)
  if ('error' in values) return fail(`${parsed.command}: ${values.error}`)
  const unknown = placeholdersOf(text).filter(name => !(name in values))
  if (unknown.length > 0) return fail(`the template has fields this command does not fill: ${unknown.map(name => `{{${name}}}`).join(', ')}`)
  const filled = fill(text, values)
  if (parsed.command === 'phase' || parsed.command === 'rotation' || parsed.command === 'audit') {
    const out = parsed.command === 'audit' ? auditBriefPath(parsed.fields['briefs'] ?? '', parsed.fields['subject'] ?? '') : parsed.fields['out'] ?? ''
    try {
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, filled)
    } catch (error) {
      return fail(`${out} cannot be written: ${(error as Error).message}`)
    }
    io.out(`${parsed.command} brief: ${out}\nreport: ${values['REPORT_PATH']}\n${parsed.command === 'rotation' ? `${rotationSaid(parsed.fields, deps)}\n` : ''}`)
    return 0
  }
  io.out(filled.endsWith('\n') ? filled : `${filled}\n`)
  return 0
}

/* node:coverage ignore next */
if (isEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2), processIo, { env: process.env, now: () => new Date(), git })
