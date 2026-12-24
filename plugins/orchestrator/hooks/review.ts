// hooks/review.ts
// The orchestrator's review verdict: once its review round has read a pull request's head, the
// orchestrator records the verdict for the github ready gate, a pass, a fail, or an acceptance
// that sets non-critical points aside, each with its reason. The record is github's (core's
// pr-record.ts): this tool writes it from an orchestrator session, or a pass or a fail from a review
// session outside an orchestration (implement's /implement:review, `Review: <subject>`), the
// acceptance, the check plan and the row staying the orchestrator's; github checks the rest
// at the head of the clean checkout it reads: the caller's plugin, a session that did not push
// that head, and no pass over a failed review there. In place of a verdict, the same tool writes the pull
// request's check plan (github's check-plan.ts), which github takes from this plugin only.
// Given the dispatch record and its row, the same call then writes level 1 of the review into the
// row (dispatch-record.sh verdict): the verdict, a few words and the path of the review session's
// findings index, the one reading the orchestrator makes of a round.
import { ACCEPTANCE, acceptanceDetail, DETAIL_MAX } from '../core/pr-record.ts'
import { AUDIT_CONTRACT, type Decision, type FindingSeverity } from '../core/learning.ts'
import { parseFindingId, parseLensFindings } from '../core/lens.ts'
import { PLAN_NEEDS, REVIEW_ROUNDS, reviewNeed } from '../core/readiness.ts'
import { isOrchestratorSession, REFERENCED, sessionNameOf } from './supervision.ts'
import { roleOf } from '../core/names.ts'
import { messageOf, type FsEntry, type Host, type On } from './host.ts'
import { CHILD_CWD, configDir, dataDir, logLine, prRecordsRoot, storeIo } from './module-io.ts'
import { reviewsIn } from './delivered.ts'
import { updateOver } from '../core/store-io.ts'
import { planNotePath } from '../skills/orchestrator/scripts/lib/record-paths.ts'
import { wakeReconciler } from '../core/reconcile-wake.ts'
import { countRound, headOf, repositoryOf } from './review-rounds.ts'
import { askerOf, handOver, keepVerdict, oweRound } from './review-close.ts'

type Held = Host<'plugin' | 'env' | 'process' | 'tool' | 'session' | 'fs' | 'clock' | 'command'>

// The tool's short name: the model calls it as mcp__orchestrator__review.
export const REVIEW_TOOL = 'review'
const RECORD_TOOL = 'mcp__github__record'
const VERDICTS = ['pass', 'fail', ACCEPTANCE.result] as const

// A finding as the tool takes it: its point, and its file, line and severity when known.
const FINDING = {
  point: { type: 'string' },
  file: { type: 'string', description: 'its repository path' },
  line: { type: 'integer' },
  severity: { type: 'string', enum: [...AUDIT_CONTRACT.finding_severities] },
}

// A review session given record, row or findings is refused on purpose (the row is the orchestrator's): the refusal names the call that works.
export const NOT_ORCHESTRATOR = 'Only an orchestrator session records an acceptance, a check plan or a dispatch row, and a review session (`Review: <subject>`) a pass or a fail: the review round and the scope are theirs. A review session records its pass or fail with pr, verdict and detail alone, without record and row nor findings: that call works. The orchestrator then carries the verdict to its row with `dispatch-record.sh verdict <record> <row> --head <sha> --result <verdict> --words "<a few words>"`, which is what lets its succession go.'

// A review session's name: `Review: <subject>`, or, as sessions already running carry it, an agent
// whose subject starts with « review ».
export function isReviewSessionName(name: string | null): boolean {
  return roleOf(name) === 'worker' && /^(?:Review ?:|\S+ ?: review) \S/u.test(name ?? '')
}

// Whether a session that is no orchestrator records this verdict: a review session, a pass or a fail at
// the head with no row. Inside an orchestration its review session records its pass or fail before its report (its
// brief): the orchestrator's own verdict is then admitted (unreviewed), and on a head the orchestrator pushed
// itself, which the forge refuses it, the reader's stands.
async function mayReview($: Held, input: Record<string, unknown>, target: RowTarget | string | null, session: string): Promise<boolean> {
  if (input['plan'] !== undefined || target !== null || text(input['verdict']) === ACCEPTANCE.result) return false
  return isReviewSessionName(await sessionNameOf($, session))
}

// The needs a plan may give a check, as core's readiness contract lists them.
export const needsOf = (check: keyof typeof PLAN_NEEDS): string => PLAN_NEEDS[check].join(', ')

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

// The few words of level 1: dispatch-record.ts's VERDICT_WORDS_MAX, which refuses longer ones.
const WORDS_MAX = 120
const ROW_RUN_MS = 10_000
// What stands in github's answer for the detail the verdict sent, which it repeats.
const ECHOED_DETAIL = 'the detail sent'

// github's line of the gate, cut to its verdict: « Ready at <head> », or « Not Ready at <head>.
// Missing: <what> » without the review's own words, which the orchestrator wrote and knows. A line
// of another shape is left whole.
export function gateWords(line: string): string {
  const ready = /^github: \S+ (Ready at \w+)(?::|$)/.exec(line)
  if (ready?.[1] !== undefined) {
    // What the gate carried from an earlier head, or the operator waived, is not the orchestrator's own review: said.
    const carried = /\((?:[^()]|\([^()]*\))*(?:carried from|waived by the operator)(?:[^()]|\([^()]*\))*\)\.$/.exec(line)?.[0]
    return carried === undefined ? ready[1] : `${ready[1]} ${carried.slice(0, -1)}`
  }
  const missing = /^github: \S+ (not Ready yet|back to Not Ready) at (\w+)\. (?:.*?\. )?(Missing: .*)$/.exec(line)
  if (missing?.[1] === undefined || missing[2] === undefined || missing[3] === undefined) return line
  const state = missing[1] === 'not Ready yet' ? 'Not Ready' : 'back to Not Ready'
  return `${state} at ${missing[2]}. ${missing[3].split(` by orchestrator, ${ECHOED_DETAIL}`).join('')}`
}

// The row, as one short piece: the round the count raised and the verdict the row took, when each
// is said in the form of its writer. What is not that form (a count that raised none, a warning, a
// row line of another shape) is returned in `extra`, whole. `rowLine` is the record script's output
// of a row written, null when none was.
export function rowWords(counted: string, rowLine: string | null): { piece: string; extra: string[] } {
  const raised = /^rounds: row (\d+) of .+ raised to (\d+)$/.exec(counted)
  const [first = '', ...rest] = rowLine === null ? [] : rowLine.split('\n')
  const written = /^row (\d+): (\w+) — /.exec(first)
  const extra = [...(raised === null ? [counted] : []), ...(rowLine === null ? [] : written === null ? [rowLine] : rest)].filter(Boolean)
  if (raised !== null && written !== null && raised[1] === written[1]) return { piece: `row ${written[1]}: ${written[2]}, round ${raised[2]}`, extra }
  const pieces = [raised === null ? '' : `row ${raised[1]} round ${raised[2]}`, written === null ? '' : `row ${written[1]}: ${written[2]}`]
  return { piece: pieces.filter(Boolean).join(' · '), extra }
}

// The verdict's answer: the record's path line, which the audit reads, then one line, the gate's
// verdict and the row. A github line of an unknown shape and every warning stay as they are.
export function answerLines(gate: string, counted: string, rowLine: string | null): string {
  const lines = gate.split('\n')
  const at = lines.map((l) => l.startsWith('github: ')).lastIndexOf(true)
  const { piece, extra } = rowWords(counted, rowLine)
  const said = lines.map((l) => (l.startsWith('github: ') ? gateWords(l) : l))
  if (at >= 0 && piece !== '') said[at] = `${said[at]} · ${piece}`
  else if (piece !== '') said.push(piece)
  return [...said, ...extra].join('\n')
}

type RowTarget = { record: string; row: number; findings: string }

// The dispatch record's row a verdict writes level 1 into: null with no record named, or the line
// that says what the input lacks.
export function rowTarget(input: Record<string, unknown>): RowTarget | null | string {
  const record = text(input['record'])
  const row = input['row']
  const findings = text(input['findings'])
  if (record === '' && row === undefined && findings === '') return null
  if (input['plan'] !== undefined) return 'a check plan names no row: record, row and findings go with a verdict'
  if (!record.startsWith('/')) return 'record is the absolute path of the dispatch record, with row'
  if (!(typeof row === 'number' && Number.isInteger(row) && row >= 1)) return 'row is the id of the dispatch record\'s row, with record'
  if (findings !== '' && !findings.startsWith('/')) return 'findings is the absolute path of the review session\'s findings index'
  return { record, row, findings }
}

// A verdict's few words: its line's first, or what it decided counted.
export function wordsOf(input: Record<string, unknown>): string {
  const count = (raw: unknown): number => (Array.isArray(raw) ? raw.length : 0)
  const verdict = text(input['verdict'])
  const said = verdict === ACCEPTANCE.result ? '' : text(input['detail']).split('\n')[0]?.trim() ?? ''
  const words = said || (verdict === ACCEPTANCE.result ? `${count(input['set_asides'])} point(s) set aside`
    : verdict === 'fail' ? `${count(input['kept'])} kept` : 'clean')
  return words.slice(0, WORDS_MAX).trimEnd()
}

// The head github's answer says the gate's record is written at: the directory of its path line
// (`<records>/<owner>/<name>/<head>/<file>.json`, core's pr-record.ts), or null when the line names none.
function recordHead(gate: string): string | null {
  return /^\/.*\/([0-9a-f]{40})\/[^/]+\.json$/.exec(gate.split('\n')[0] ?? '')?.[1] ?? null
}

// Level 1 written into the row, or `fixed` at a correction head, which no review round read, at the head the
// gate's record was just written at: a checkout removed since (a closed review session's) loses no row. A record
// line that names no head leaves the checkout's. The record script's line, or why not.
async function writeRow($: Held, input: Record<string, unknown>, target: RowTarget, call: Record<string, unknown>, gate: string, sub: 'verdict' | 'fixed'): Promise<{ line: string; ok: boolean }> {
  let sha = recordHead(gate) ?? ''
  if (sha === '') {
    const dir = text(input['dir'])
    const head = await $.process.run(['git', 'rev-parse', 'HEAD'], { ...(dir ? { cwd: dir } : {}), timeoutMs: ROW_RUN_MS })
    sha = head.stdout.trim()
    if (head.exitCode !== 0 || sha === '') return { line: `no head read in ${dir || 'the session\'s directory'}: ${head.stderr.trim()}`, ok: false }
  }
  // What the record script reads of the session's environment: its owner, its registry, its state.
  const read: Record<string, string | undefined> = {
    PATH: await $.env.get('PATH'),
    HOME: await $.env.get('HOME'),
    CLAUDE_CONFIG_DIR: await $.env.get('CLAUDE_CONFIG_DIR'),
    ORCHESTRATOR_STATE_DIR: await $.env.get('ORCHESTRATOR_STATE_DIR'),
    ORCHESTRATOR_JOURNAL_DIR: await $.env.get('ORCHESTRATOR_JOURNAL_DIR'),
  }
  const env: Record<string, string> = { CLAUDE_CODE_SESSION_ID: await $.session.id() }
  for (const [key, value] of Object.entries(read)) if (value !== undefined) env[key] = value
  const argv = [
    'bash', `${$.plugin.root}/skills/orchestrator/scripts/dispatch-record.sh`, sub, target.record, String(target.row), '--head', sha,
    ...(sub === 'fixed' ? [] : [
      '--result', text(input['verdict']), '--words', wordsOf(input), ...(target.findings ? ['--findings', target.findings] : []),
      // This verdict is the review of that head: the row needs no `review` first.
      '--reviewed',
    ]),
  ]
  const run = await $.process.run(argv, { env, timeoutMs: ROW_RUN_MS, cwd: CHILD_CWD })
  // A warning of a write that succeeded (a row no review touched) rides the line.
  // `fixed` writes without a word: its row line is made here, in the form rowWords reads.
  const out = run.stdout.trim() || (sub === 'fixed' && run.exitCode === 0 ? `row ${target.row}: fixed — ${sha.slice(0, 7)}` : '')
  const said = [out, run.stderr.trim()].filter(Boolean).join('\n')
  if (run.exitCode !== 0) return { line: said || `dispatch-record.sh exited ${run.exitCode}`, ok: false }
  await writeFacts($, input, target, call, sha, env).catch((err: unknown) => logLine($, 'review', `yield data of row ${target.row} not written: ${messageOf(err)}`))
  return { line: said, ok: true }
}

// What the round knows and the verdict's line does not: its pull requests, and each point kept or set aside by its
// severity, the one given, else the one of the findings index line at its file and line (dispatch-record.sh facts).
// A failure is a log line, never the verdict's.
async function writeFacts($: Held, input: Record<string, unknown>, target: RowTarget, call: Record<string, unknown>, sha: string, env: Record<string, string>): Promise<void> {
  const repo = await repositoryOf($, text(input['repo']), text(input['dir']) || text(input['cwd']) || undefined)
  const companions = Array.isArray(input['companions']) ? (input['companions'] as Record<string, unknown>[]) : []
  const refs = [...(repo === null ? [] : [`${repo}#${Number(call['pr'])}`]), ...companions.map(c => `${text(c['repo'])}#${Number(c['pr'])}`)]
  const index = target.findings === '' ? null : await $.fs.read(target.findings).then(String, () => null)
  if (target.findings !== '' && index === null) await logLine($, 'review', `findings index not read: ${target.findings}`)
  const severities = (name: 'kept' | 'set_asides'): string[] => {
    const items = itemsOf(input[name], name)
    return typeof items === 'string' ? [] : items.map(item => item.severity ?? severityAt(index, item.file, item.line) ?? 'unknown')
  }
  const argv = [
    'bash', `${$.plugin.root}/skills/orchestrator/scripts/dispatch-record.sh`, 'facts', target.record, String(target.row), '--head', sha,
    ...refs.flatMap(ref => ['--pr', ref]),
    ...severities('kept').flatMap(severity => ['--kept', severity]),
    ...severities('set_asides').flatMap(severity => ['--set-aside', severity]),
  ]
  const run = await $.process.run(argv, { env, timeoutMs: ROW_RUN_MS, cwd: CHILD_CWD })
  if (run.exitCode !== 0) throw new Error(run.stderr.trim() || `dispatch-record.sh exited ${run.exitCode}`)
}

// The rounds a plan gave a pull request's review, noted for the lane of its row (record-paths.ts).
async function notePlan($: Held, call: Record<string, unknown>, cwd: string | undefined): Promise<void> {
  const repo = await repositoryOf($, text(call['repo']), text(call['dir']) || cwd)
  const [need = '', ...rest] = (text((call['plan'] as Record<string, unknown>)['review']) || 'required').split(':')
  const review = reviewNeed(need, rest.join(':'))
  if (repo === null || typeof review === 'string') return
  const note = { v: 1, repo, pr: call['pr'], rounds: review.max, at: new Date(Date.now()).toISOString() }
  await updateOver(storeIo($), planNotePath(await dataDir($), repo, Number(call['pr'])), () => `${JSON.stringify(note)}\n`)
}

// The record tool's call for a verdict, or the line that says what the input lacks.
export function verdictCall(input: Record<string, unknown>): { tool: string } & Record<string, unknown> | string {
  const pr = Number(String(input['pr'] ?? '').replace('#', ''))
  if (!Number.isInteger(pr) || pr < 1) return 'pr is the pull request number'
  const repo = text(input['repo']) ? { repo: text(input['repo']) } : {}
  const dir = text(input['dir']) ? { dir: text(input['dir']) } : {}
  // The pull requests of other repositories that carry the same change: github records the verdict on each (its `companions`).
  const companions = input['companions'] === undefined ? {} : { companions: input['companions'] }
  const plan = input['plan']
  if (plan !== undefined) {
    if (input['companions'] !== undefined) return 'companions go with a verdict, never with a plan'
    if (typeof plan !== 'object' || plan === null || Array.isArray(plan)) return 'plan is {"e2e": …, "norms": …, "review": …}'
    return input['verdict'] === undefined ? { tool: RECORD_TOOL, pr, ...repo, ...dir, plan } : 'a plan goes in place of the verdict'
  }
  const verdict = text(input['verdict'])
  if (!VERDICTS.some((v) => v === verdict)) return 'verdict is pass, fail or ' + ACCEPTANCE.result
  const setAsides = itemsOf(input['set_asides'], 'set_asides')
  const kept = itemsOf(input['kept'], 'kept')
  if (typeof setAsides === 'string') return setAsides
  if (typeof kept === 'string') return kept
  if (verdict === ACCEPTANCE.result && (setAsides.length === 0 || setAsides.some((s) => !s.reason))) {
    return 'set_asides lists each point set aside with its one-line reason: [{"point": "...", "reason": "..."}]'
  }
  if (verdict === 'pass' && input['set_asides'] !== undefined) return 'set_asides goes with the verdict ' + ACCEPTANCE.result + ' or fail only'
  if (setAsides.some((s) => !s.reason)) return 'each point set aside carries its one-line reason'
  if (verdict !== 'fail' && input['kept'] !== undefined) return 'kept goes with the verdict fail only: the findings its correction round fixes'
  const set = setAsides.length > 0 ? acceptanceDetail(setAsides) : ''
  const detail = verdict === ACCEPTANCE.result ? set : [text(input['detail']), set].filter(Boolean).join('; ').slice(0, DETAIL_MAX)
  return { tool: RECORD_TOOL, pr, ...repo, ...dir, kind: ACCEPTANCE.kind, result: verdict, detail, ...companions }
}

// A finding the verdict names: its point and reason for the record's line, and what the audit trail
// keeps of it — its file, line and severity when the orchestrator gives them, never its words.
type Finding = { point: string; reason: string; file: string | null; line: number | null; severity: FindingSeverity | null }

// The findings of `kept` or `set_asides`, none when absent, or the line that says what is wrong.
function itemsOf(raw: unknown, name: string): Finding[] | string {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return `${name} is a list: [{"point": "...", ...}]`
  const items: Finding[] = []
  for (const item of raw) {
    const fields = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>
    const point = text(fields['point'])
    if (!point) return `each item of ${name} names its point`
    const { file, line, severity } = fields
    if (file !== undefined && typeof file !== 'string') return `file is the finding's repository path`
    if (line !== undefined && !(typeof line === 'number' && Number.isInteger(line) && line >= 1)) return 'line is a line number, from 1'
    if (severity !== undefined && !AUDIT_CONTRACT.finding_severities.some((s) => s === severity)) return `severity is ${AUDIT_CONTRACT.finding_severities.join(', ')}`
    items.push({ point, reason: text(fields['reason']), file: text(file) || null, line: typeof line === 'number' ? line : null, severity: (severity as FindingSeverity | undefined) ?? null })
  }
  return items
}

// An acceptance over a findings index: one set-aside of severity important per `[important]` line
// of the index, each with a reason of its own, or the line that says what is missing.
export function importantUncovered(index: string, input: Record<string, unknown>): string | null {
  const important = index.split('\n').filter((l) => /^\s*\d+\.\s*\[important\]/i.test(l)).length
  if (important === 0) return null
  const items = itemsOf(input['set_asides'], 'set_asides')
  const given = typeof items === 'string' ? [] : items.filter((s) => s.severity === 'important')
  const reasons = new Set(given.map((s) => s.reason.toLowerCase()))
  if (given.length >= important && reasons.size === given.length) return null
  return `the findings index holds ${important} important finding(s): accepted sets each aside in its own set_asides entry, severity "important", with its own reason against the design (${given.length} given, ${reasons.size} distinct reason(s))`
}

// The orchestrator's decision on each finding a valid verdict names: kept, then set aside.
export function findingsOf(input: Record<string, unknown>): { decision: Decision; file: string | null; line: number | null; severity: FindingSeverity | null }[] {
  const decided = (raw: unknown, decision: Decision) => {
    const items = itemsOf(raw, '')
    return typeof items === 'string' ? [] : items.map(({ file, line, severity }) => ({ decision, file, line, severity }))
  }
  return [...decided(input['kept'], 'kept'), ...decided(input['set_asides'], 'set-aside')]
}

// A finding of the review index (`<n>. [severity] file:line — title — <id> — <detail>`): after its number, the
// finding line core's lens reading takes, whatever the shape of its location (`file:~337`, a range, a list); a
// line it does not take (another dash, no space after the number, a second file location) is read by its start,
// the severity and the first `file:line`, as the index's lines always were.
const INDEX_NUMBER = /^\s*\d+\.\s+/
const INDEX_START = /^\s*\d+\.\s*\[(critical|important|minor)\]\s+`?([^\s`:]+):~?(\d+)/i

function indexFinding(line: string): { severity: string; file: string; line: number } | undefined {
  const [read] = INDEX_NUMBER.test(line) ? parseLensFindings(line.replace(INDEX_NUMBER, '')) : []
  if (read !== undefined) return { severity: read.severity, file: read.file, line: read.line }
  const m = INDEX_START.exec(line)
  return m === null ? undefined : { severity: (m[1] ?? '').toLowerCase(), file: m[2] ?? '', line: Number(m[3]) }
}

type Decided = ReturnType<typeof findingsOf>[number]

// The severity of the index line at a file and line, undefined when none names them.
function severityAt(index: string | null, file: string | null, line: number | null): string | undefined {
  return (index ?? '').split('\n').map(indexFinding).find(found => found !== undefined && found.file === file && found.line === line)?.severity
}

// Each decision with the id and lens of the index line it names, matched by file and line, then by
// severity when several share them; each line names one decision. A decision with no file and line,
// or none of the index's, keeps them unknown.
export function withIndexIds(findings: readonly Decided[], index: string | null): (Decided & { finding_id: string | null; lens: string | null })[] {
  const lines = (index ?? '').split('\n').flatMap(line => {
    const finding = indexFinding(line)
    const id = parseFindingId(line)
    return finding === undefined || id === undefined ? [] : [{ ...finding, ...id }]
  })
  const taken = new Set<number>()
  return findings.map(finding => {
    const same = lines.map((l, at) => ({ l, at })).filter(({ l, at }) => !taken.has(at) && l.file === finding.file && l.line === finding.line)
    const match = same.find(({ l }) => l.severity === finding.severity) ?? same[0]
    if (match === undefined) return { ...finding, finding_id: null, lens: null }
    taken.add(match.at)
    return { ...finding, finding_id: match.l.id, lens: match.l.lens }
  })
}

// Why an orchestrator's verdict is refused before anything is written: no review session read what it would
// judge. Another session's pass or fail for the pull request at the checkout's head admits it, as does its fail at any
// other head of it, one a rebase left behind included (`correction`: a correction head, which no review session reads).
// A checkout that does not read is github's to refuse.
async function unreviewed($: Held, call: Record<string, unknown>): Promise<{ refusal?: string; correction?: boolean }> {
  const dir = text(call['dir'])
  const run = await $.process.run(['git', 'rev-list', '--max-count=1', 'HEAD'], { ...(dir ? { cwd: dir } : {}), timeoutMs: ROW_RUN_MS }).catch(() => null)
  const head = run?.exitCode === 0 ? run.stdout.trim() : ''
  if (head === '') return {}
  const repo = text(call['repo']) || await repositoryOf($, '', dir || await $.session.cwd())
  if (repo === null) return {}
  const me = await $.session.id()
  const records = `${await prRecordsRoot($, await configDir($))}/${repo.toLowerCase()}`
  const posted = async (sha: string, results: readonly string[]): Promise<boolean> =>
    (await reviewsIn($, `${records}/${sha}`)).some(r => r.pr === call['pr'] && r.session !== me && results.includes(r.result))
  if (await posted(head, ['pass', 'fail'])) return {}
  const heads = (await $.fs.list(records).catch((): FsEntry[] => [])).map(entry => entry.name)
  if ((await Promise.all(heads.map(sha => posted(sha, ['fail'])))).includes(true)) return { correction: true }
  return { refusal: `No review session has posted a verdict at ${head.slice(0, 7)} of ${repo}#${String(call['pr'])}, nor a fail at another head of it: nothing written, no round counted. In the light lane (no check plan, a small diff) or under the operator's exemption from the review, no verdict is due: the gate puts Ready on its green CI. Otherwise have the review session record its verdict at this head first, then record yours.` }
}

// The record tool's answer as the tool's own: its text, an error when it refused or failed.
function answerOf(written: unknown): { result: string; isError?: boolean } {
  const w = (typeof written === 'object' && written !== null ? written : {}) as { result?: unknown; deny?: unknown; isError?: unknown }
  if (typeof w.deny === 'string') return { result: w.deny, isError: true }
  const text = typeof w.result === 'string' ? w.result : JSON.stringify(w.result ?? null)
  return w.isError === true ? { result: text, isError: true } : { result: text }
}

// The row the count raised, from the line that says it (review-rounds.ts), or undefined when it raised none.
export function countedRow(counted: string): { record: string; row: number } | undefined {
  const raised = /^rounds: row (\d+) of (.+) raised to \d+$/.exec(counted)
  return raised?.[1] === undefined || raised[2] === undefined ? undefined : { record: raised[2], row: Number(raised[1]) }
}

// The line that says the round's review session is closed by the module, and owes it that close: its repository and head
// read where the verdict was recorded, its cost on the row the verdict names, else the row the round was counted on.
async function closeLine($: Held, e: Record<string, unknown>, call: Record<string, unknown>, counted: string, target: RowTarget | null): Promise<string | null> {
  const cwd = text(call['dir']) || text(e['cwd']) || undefined
  const round = async () => {
    const repo = await repositoryOf($, text(call['repo']), cwd)
    const head = await headOf($, cwd)
    return repo === null || head === null ? null : { repo, head }
  }
  const cost = target !== null ? { record: target.record, row: target.row } : countedRow(counted)
  return oweRound($, { session: await $.session.id(), pr: Number(call['pr']), round, cost })
}

// A review session's verdict, kept for the session that launched it when that one is no orchestrator (review-close.ts):
// the line the answer carries, or null when no such session did. The findings kept are said by their severity, file and line.
async function keepForAsker($: Held, e: Record<string, unknown>, call: Record<string, unknown>, session: string, said: string): Promise<string | null> {
  const asker = await askerOf($, session)
  if (asker === null) return null
  const repo = text(call['repo']) || await repositoryOf($, '', text(call['dir']) || text(e['cwd']) || undefined)
  const name = (await sessionNameOf($, session) ?? 'A review session').replace(REFERENCED, '').trim()
  const items = itemsOf(e['kept'], 'kept')
  const kept = typeof items === 'string' ? [] : items.map(item => `- ${item.severity === null ? '' : `[${item.severity}] `}${item.file === null ? '' : `${item.file}${item.line === null ? '' : `:${item.line}`} — `}${item.point}`)
  const detail = text(e['detail'])
  keepVerdict(session, { asker, head: `[module] ${name} recorded ${String(call['result'])} on ${repo ?? 'pull request '}#${String(call['pr'])}${detail ? `: ${detail}` : ''}`, said, kept })
  return `handed to ${asker.name} with your report when this turn ends; this session then ends.`
}

export function register(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    try {
      await $.tool.register({
        name: REVIEW_TOOL,
        isDeferred: false,
        description: 'Records the review round\'s verdict at a pull request\'s head for the github ready gate: pass, fail, or accepted with each point set aside and its reason. From a clean checkout at the head; in an orchestrator session, or a pass or a fail in a review session (`Review: <subject>`). A verdict counts a round on the row it names (record and row), else on the row whose label names the pull request. In place of the verdict, plan sets the proofs the pull request owes.',
        inputSchema: {
          type: 'object',
          properties: {
            pr: { type: 'integer', description: 'the pull request number' },
            repo: { type: 'string', description: 'owner/name; omitted, the checkout\'s origin' },
            dir: { type: 'string', description: 'absolute path of a clean checkout at the head; omitted, the session\'s directory' },
            verdict: { type: 'string', enum: [...VERDICTS] },
            set_asides: {
              type: 'array',
              description: 'accepted, or fail: each point set aside in a few words, its reason in a few words',
              items: { type: 'object', properties: { ...FINDING, reason: { type: 'string' } }, required: ['point', 'reason'] },
            },
            kept: {
              type: 'array',
              description: 'fail: each finding the correction round fixes',
              items: { type: 'object', properties: FINDING, required: ['point'] },
            },
            detail: { type: 'string', description: 'pass or fail: one line on what was reviewed or found' },
            record: { type: 'string', description: 'with row: the dispatch record\'s absolute path; the verdict, a few words and findings go into that row' },
            row: { type: 'integer', description: 'with record: the row\'s id' },
            findings: { type: 'string', description: 'with record: the absolute path of the review session\'s findings index' },
            companions: {
              type: 'array',
              description: 'the pull requests of other repositories that carry the same change: the verdict is recorded on each, from its own clean checkout at its head',
              items: { type: 'object', properties: { repo: { type: 'string' }, pr: { type: 'integer' }, dir: { type: 'string' } }, required: ['repo', 'pr', 'dir'] },
            },
            plan: {
              type: 'object',
              description: 'in place of the verdict: each "<need>" or "<need>: <reason>"; a required review "required: max <n>", its rounds from 1 to ' + REVIEW_ROUNDS.cap + '; the review is never skipped, "one-pass" for a mechanical pull request is one round with no correction round',
              properties: {
                e2e: { type: 'string', description: needsOf('e2e') },
                norms: { type: 'string', description: needsOf('norms') },
                review: { type: 'string', description: needsOf('review') },
              },
            },
          },
          required: ['pr'],
        },
      })
    } catch (err) {
      await logLine($, 'review', `review tool not registered: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'review', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('tool.call', { tool: `mcp__orchestrator__${REVIEW_TOOL}` }, async ($, e) => {
    if (e.agentId) return { result: "only the session's main thread records a review verdict", isError: true }
    const call = verdictCall(e)
    if (typeof call === 'string') return { result: call, isError: true }
    const target = rowTarget(e)
    const session = await $.session.id()
    const orchestrator = await isOrchestratorSession($, session)
    // The session before the row's fields: a review session told to complete them would then be refused the completed call.
    if (!orchestrator && !(await mayReview($, e, target, session))) return { result: NOT_ORCHESTRATOR, isError: true }
    if (typeof target === 'string') return { result: target, isError: true }
    if (target !== null && target.findings !== '' && text(e['verdict']) === ACCEPTANCE.result) {
      const index = await $.fs.read(target.findings).catch(() => null)
      if (index === null) await logLine($, 'review', `findings index not read: ${target.findings}`)
      const missing = index === null ? null : importantUncovered(index, e)
      if (missing !== null) return { result: missing, isError: true }
    }
    // github's plan path reads no dir: the repository a plan names is given, else read here from dir's origin.
    if ('plan' in call && call['repo'] === undefined && typeof call['dir'] === 'string') {
      const repo = await repositoryOf($, '', call['dir'])
      if (repo === null) return { result: `the repository of ${call['dir']} is not known (no origin): give repo`, isError: true }
      call['repo'] = repo
    }
    const { refusal, correction = false } = orchestrator && 'result' in call ? await unreviewed($, call) : {}
    if (refusal !== undefined) return { result: refusal, isError: true }
    const written = answerOf(await $.tool.call(call))
    if (written.isError !== true && 'plan' in call) {
      await notePlan($, call, text(e['cwd']) || undefined).catch((err: unknown) => logLine($, 'review', `plan of ${String(call['pr'])} not noted: ${messageOf(err)}`))
    }
    // A verdict is a review round: the row of the pull request counts it, and the answer says which row, or that none matched.
    if (written.isError === true || !('result' in call)) return written
    await wakeReconciler($)
    // github's line repeats the detail the orchestrator just wrote, in the two places its gate puts
    // it (« orchestrator (<detail>) », « by orchestrator, <detail> »): named there, never carried back.
    const sent = text(call['detail'])
    const answer = sent ? { result: written.result.split(`orchestrator (${sent})`).join(`orchestrator (${ECHOED_DETAIL})`)
      .split(`orchestrator, ${sent}`).join(`orchestrator, ${ECHOED_DETAIL}`) } : written
    // A review session's verdict counts no round: no dispatch record is its own. It is kept for the session that launched it, an orchestrator apart.
    if (!orchestrator) {
      const said = answerLines(answer.result, '', null)
      const handed = await keepForAsker($, e, call, session, said).catch(async (err: unknown) => {
        await logLine($, 'review', `the session that asked for the review of ${String(call['pr'])} not found: ${messageOf(err)}`)
        return null
      })
      return { result: handed === null ? said : `${said}\n${handed}` }
    }
    // A correction head is no review round: its row takes `fixed`, which counts it, so nothing is counted here.
    const counted = correction ? '' : await countRound($, { pr: Number(call['pr']), repo: text(call['repo']), ...(typeof call['dir'] === 'string' ? { dir: call['dir'] } : {}), ...(typeof e['cwd'] === 'string' ? { cwd: e['cwd'] } : {}), ...(target === null ? {} : { at: { record: target.record, row: target.row } }) })
    // The round's review session is closed by the module once its turn ends (review-close.ts): the line says it, last.
    const closing = await closeLine($, e, call, counted, target)
    const said = (answer: string): { result: string } => ({ result: closing === null ? answer : `${answer}\n${closing}` })
    const alone = (line: string) => said(`${answerLines(answer.result, counted, null)}\n${line}`)
    // A fail there leaves the correction unverified: the gate's record holds it closed, the row takes nothing.
    if (correction && call['result'] === 'fail') {
      return alone(`${target === null ? 'no' : `row ${target.row} left as it is, no`} round counted: correct, then call this tool again at the new head.`)
    }
    if (target === null) return correction ? alone('no round counted: dispatch-record.sh fixed on the row counts it.') : said(answerLines(answer.result, counted, null))
    const sub = correction ? 'fixed' : 'verdict'
    // Level 1 after the count, so its rounds include this one. The gate's record is written: a row that
    // fails is a warning on a success, never an error, so the audit trail keeps the verdict
    // (audit-events.ts answerText) and nobody writes the record twice.
    const row = await writeRow($, e, target, call, written.result, sub).catch((err: unknown) => ({ line: messageOf(err), ok: false }))
    if (row.ok) return said(answerLines(answer.result, counted, row.line))
    return said(`${answerLines(answer.result, counted, null)}\nWARNING: the gate's record is written, the row is not: write it with dispatch-record.sh ${sub}, never this tool again: ${row.line}`)
  }).catch(async ($, e, next) => {
    await logLine($, 'review', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return { result: 'the review verdict could not be recorded; the log says why', isError: true }
  })
  // The verdict a review session recorded in the turn that ends is handed to the session that asked, and the review session ends.
  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId) await handOver($, await $.session.id(), e.answer ?? '', e.isAborted === true || e.reason === 'aborted')
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'review', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
