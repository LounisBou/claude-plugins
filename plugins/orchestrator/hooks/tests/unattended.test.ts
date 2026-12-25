// hooks/tests/unattended.test.ts
// The pull requests nobody attends, over a faked $: the machine file's open pull requests against the
// session's own ledger lines (a pull request no line of its record names is nobody's), the agents the
// launcher lists running; the lines of the pull requests merged or closed read apart; the line the turn end leaves for the next
// prompt's context and the session's row; and the one refusal of a done or a deferred wait.
import { expect, test } from 'claude-code/testing'
import { readUnattended, register as registerUnattended, unattendedRefusal } from '../unattended.ts'
import { forgetClosed, RESUMABLE_MS } from '../closed-delivery.ts'
import { openOf, readOr, republish } from '../unattended.ts'
import { PR_FILE_VERSION } from '../pr-file-format.ts'
import { register as registerWait, Declarations, ASK_FIRST, MERGES_ONLY, parseDeclaration } from '../wait.ts'
import { WAIT_TOOL } from '../../core/orchestration.ts'
import { addTodo, deferTodo, parseWait } from '../todo-format.ts'
import { logLineOf, lockRun, prQueryRun } from './fakes.ts'
import type { Reply } from 'claude-code/testing'
import { capture, hookOf, hooksOn, hostOf } from '../../core/capture.ts'
import type { Events, Host, Noun, On } from '../../core/host.ts'

const HOME = '/tmp/unattended-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const RECORD = '/briefs/app/dispatch-record.jsonl'
const OTHER_RECORD = '/briefs/web/dispatch-record.jsonl'
const NOW = Date.parse('2026-11-14T11:00:00Z')

const line = (pr: number, status: string, detail: Record<string, string>, updated = '2026-11-14T10:50:00Z') =>
  JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr, status, ...detail, since: '2026-11-14T09:00:00Z', updated })

// A row measured now: a live session on the clock a hook reads (the turn end) as on the fixed one of a reading.
const row = (role: string, name: string, repo: string | null = 'acme/app', extra: Record<string, unknown> = {}) =>
  JSON.stringify({ role, name, repo, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString(), ...extra })

// `extra`: lines of the session's own record beside the ones it has (pull requests 7, 8, 5, 6 and 9).
// `autoMerge`: what github's `auto-merge-list` answers (a thrown error when absent).
type Answers = { autoMerge?: unknown; forge?: Record<string, string | null>; launcher?: string | null; ps?: string | null | undefined; extra?: string[]; session?: string; unresolved?: string[]; gone?: string[] }

// Pull request 11, an agent that does not run on it, last set well before.
const ELEVEN = line(11, 'working', { agent: 'Agent: eleven' }, '2026-11-11T08:00:00Z')

function world(answers: Answers = {}) {
  const files = new Map<string, string>([
    [`${MODULE}/store/sessions/s-orch`, row('orchestrator', 'Orch: app')],
    [`${MODULE}/records/s-orch`, `${RECORD}\n`],
    [`${RECORD}.owner`, 'Orch: app\n'],
    [RECORD, [
      JSON.stringify({ id: 1, state: 'open', label: 'a row' }),
      line(7, 'working', { agent: 'Agent: seven' }),
      line(8, 'waiting', { on: 'la CI' }, '2026-11-14T10:00:00Z'),
      line(5, 'working', { agent: 'Agent: five' }),
      line(6, 'parked', { ruling: 'plus tard, 2026-11-14' }),
      line(9, 'working', { agent: 'Agent: nine' }),
      ...(answers.extra ?? []),
    ].join('\n') + '\n'],
    // A successor of the same orchestration: it has registered no record.
    [`${MODULE}/store/sessions/s-fresh`, row('orchestrator', 'Orch: app')],
    [`${MODULE}/store/sessions/s-other`, row('orchestrator', 'Orch: web')],
    [`${MODULE}/records/s-other`, `${OTHER_RECORD}\n`],
    [OTHER_RECORD, line(10, 'working', { agent: 'Agent: ten' }) + '\n'],
  ])
  const logs: string[] = []
  const runs: string[][] = []
  const asked: unknown[] = []
  const forge = answers.forge ?? { 'acme/app': JSON.stringify([7, 8, 6, 9, 10].map(n => ({ number: n, createdAt: `2026-11-1${n % 10}T08:00:00Z` }))) }
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    session: { id: async () => answers.session ?? 's-orch' },
    clock: { sleep: async () => undefined },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file', size: files.get(p)!.length, mtimeMs: NOW } },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file', size: 1, isLink: false })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const log = logLineOf(argv)
        if (log !== null) { logs.push(log); return { exitCode: 0, stdout: '', stderr: '' } }
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        runs.push([...argv])
        const [verb, , from = '', to = ''] = argv
        if (verb === 'mv') { files.set(to, files.get(from)!); files.delete(from); return { exitCode: 0, stdout: '', stderr: '' } }
        if (argv[0] === 'rm') { for (const p of argv.slice(2)) files.delete(p); return { exitCode: 0, stdout: '', stderr: '' } }
        const asked = prQueryRun(argv, repo => (answers.unresolved?.includes(repo) ? undefined : forge[repo] ?? null), {}, answers.gone)
        if (asked !== null) return asked
        if (argv[0] === 'ps') {
          return answers.ps === undefined || answers.ps === null ? { exitCode: 1, stdout: '', stderr: '' } : { exitCode: 0, stdout: answers.ps, stderr: '' }
        }
        if (argv[0] === 'bash' && argv[2] === 'list') {
          const listed = answers.launcher === undefined ? 'w1/t1 | /dev/ttys001 | ✳ Agent: seven | Agent: seven\nw1/t2 | /dev/ttys002 | zsh | Agent: five' : answers.launcher
          return listed === null ? { exitCode: 1, stdout: '', stderr: '' } : { exitCode: 0, stdout: listed, stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
    ui: { invalidate: () => undefined },
    tool: answers.autoMerge === undefined ? {} : { call: async (input: unknown) => { asked.push(input); return answers.autoMerge as Reply } },
  })
  return { dollar, files, logs, runs, asked }
}

test('an open pull request of the record with no live agent or a stale wait is unattended; a parked one, one whose agent runs, or one no line of the record names is not', async () => {
  const { dollar } = world()
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.list.map(u => u.pr)).toEqual([8, 9])
  expect(reading?.unread).toEqual([])
  expect(reading?.line).toBe('En anomalie : acme/app#8 (sans worker depuis 2026-11-14T10:00Z), acme/app#9 (sans worker depuis 2026-11-14T10:50Z)')
})

test('a line in a repository the forge says no longer exists is read closed, none of the repositories unread; one the forge merely could not answer stays unread', async () => {
  const ghost = JSON.stringify({ v: 1, ledger: 'pr', repo: 'ghost/trial', pr: 3, status: 'working', agent: 'Agent: trial', since: '2026-11-14T09:00:00Z', updated: '2026-11-14T10:50:00Z' })
  const deleted = await readUnattended(world({ extra: [ghost], unresolved: ['ghost/trial'], gone: ['ghost/trial'] }).dollar, 's-orch', NOW)
  expect(deleted?.unread).toEqual([])
  expect(deleted?.ended.filter(e => e.line.repo === 'ghost/trial').map(e => [e.line.pr, e.state])).toEqual([[3, 'CLOSED']])
  expect(deleted?.openKeys).not.toContain('ghost/trial#3')
  // Unresolved with no NOT_FOUND on the repository's path (a refused token, a cut network): unknown, not closed.
  const refused = await readUnattended(world({ extra: [ghost], unresolved: ['ghost/trial'] }).dollar, 's-orch', NOW)
  expect(refused?.unread).toEqual(['ghost/trial'])
  expect(refused?.ended.filter(e => e.line.repo === 'ghost/trial')).toEqual([])
  expect(refused?.openKeys).toContain('ghost/trial#3')
})

test('a pull request whose line names a reviewer since closed is attended while the implementer put on it before still runs', async () => {
  // beltv5_fw_legacy#12, 2026-11-18: the reviewer put on the line at 16:08, closed at 16:19, the implementer running all along.
  const reviewed = JSON.stringify({ v: 1, ledger: 'pr', repo: 'acme/app', pr: 11, status: 'working', agent: 'Agent: review 11 r1', earlier: ['Agent: seven'], since: '2026-11-14T10:00:00Z', updated: '2026-11-14T10:00:00Z' })
  const forge = { 'acme/app': JSON.stringify([7, 8, 6, 9, 10, 11].map(n => ({ number: n, createdAt: '2026-11-11T08:00:00Z' }))) }
  const { dollar } = world({ forge, extra: [reviewed] })
  expect((await readUnattended(dollar, 's-orch', NOW))?.list.map(u => u.pr)).toEqual([8, 9])
  // The implementer gone too: the pull request is nobody's.
  const { dollar: gone } = world({ forge, extra: [reviewed], launcher: 'w1/t2 | /dev/ttys002 | zsh | Agent: five' })
  expect((await readUnattended(gone, 's-orch', NOW))?.list.map(u => u.pr)).toEqual([7, 8, 9, 11])
})

// The forge's list of the world's pull requests, each with the labels given (Not Ready unless said).
const labelled = (labels: Record<number, string[]>, numbers: number[] = [7, 8, 6, 9, 10]) =>
  ({ 'acme/app': JSON.stringify(numbers.map(n => ({ number: n, createdAt: `2026-11-1${n % 10}T08:00:00Z`, labels: (labels[n] ?? ['Not Ready']).map(name => ({ name })) }))) })

test('a pull request no agent holds is told apart: Ready and On Hold wait on the operator, only Not Ready with no agent and no wait is in anomaly', async () => {
  const { dollar } = world({ forge: labelled({ 8: ['On Hold'], 9: ['Ready'], 11: ['Not Ready'] }, [7, 8, 6, 9, 10, 11]), extra: [ELEVEN] })
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.list.map(u => [u.pr, u.waits?.why])).toEqual([[8, 'hold'], [9, 'ready'], [11, undefined]])
  expect(reading?.line).toBe([
    'Attend ton geste : acme/app#8 (en pause), acme/app#9 (Ready)',
    'En anomalie : acme/app#11 (sans worker depuis 2026-11-11T08:00Z)',
  ].join('\n'))
})

test('a Ready pull request leaves the operator\'s line only when github\'s auto-merge list names its repository; absent from it, or the list unreadable, it stays on his line', async () => {
  const forge = labelled({ 8: ['On Hold'], 9: ['Ready'] })
  const waiting = [[8, 'hold'], [9, 'ready']]
  const read = async (autoMerge?: unknown) => {
    const { dollar, asked } = world({ forge, autoMerge })
    const reading = await readUnattended(dollar, 's-orch', NOW)
    return { shown: reading?.list.map(u => [u.pr, u.waits?.why]), line: reading?.line, asked }
  }
  // Named (any case): the orchestrator's to merge, off his line; the pull request On Hold stays on it.
  const named = await read({ result: 'other/thing\nAcme/App' })
  expect(named.shown).toEqual([[8, 'hold']])
  expect(named.line).toBe('Attend ton geste : acme/app#8 (en pause)')
  expect(named.asked).toEqual([{ tool: 'mcp__github__gh', command: 'auto-merge-list' }])
  // Absent from the list, an empty list, an unreadable list, a refused or failed call, no tool: on his line, as before.
  for (const answer of [{ result: 'other/thing' }, { result: 'no repository in auto-merge' }, { result: '/data/auto-merge.json: malformed\nacme/app', isError: true }, { deny: 'refused' }, undefined]) {
    const kept = await read(answer)
    expect(kept.shown).toEqual(waiting)
    expect(kept.line).toBe('Attend ton geste : acme/app#8 (en pause), acme/app#9 (Ready)')
  }
  // A list that cannot be read says so in the log, once.
  const broken = world({ forge, autoMerge: { result: '/data/auto-merge.json: malformed', isError: true } })
  await readUnattended(broken.dollar, 's-orch', NOW)
  expect(broken.logs.filter(text => text.includes('auto-merge list unread'))).toHaveLength(1)
  // The list is asked only when a pull request carries Ready.
  const none = world({ forge: labelled({ 8: ['On Hold'] }), autoMerge: { result: 'acme/app' } })
  await readUnattended(none.dollar, 's-orch', NOW)
  expect(none.asked).toEqual([])
})

test('a Ready pull request the auto-merge list takes off the operator\'s line is still the session\'s to merge: a done is refused on it, an operator wait need not name it', async () => {
  const declare = declaring(new Declarations())
  const forge = labelled({ 8: ['On Hold'], 9: ['Ready'] })
  const listed = world({ forge, autoMerge: { result: 'acme/app' } })
  closedRows(listed.files)
  const reading = await readUnattended(listed.dollar, 's-orch', NOW)
  expect(reading?.line).toBe('Attend ton geste : acme/app#8 (en pause)')
  expect(reading?.toMerge.map(u => u.pr)).toEqual([9])
  const refused = await declare(listed.dollar, { kind: 'done' })
  expect(refused.isError).toBe(true)
  expect(refused.result).toContain('acme/app#9 (Ready)')
  expect(refused.result).toContain('in auto-merge')
  // Outside the list the pull request is his, and nothing is left to merge.
  const other = world({ forge, autoMerge: { result: 'acme/other' } })
  expect((await readUnattended(other.dollar, 's-orch', NOW))?.toMerge).toEqual([])
})

test('a pull request the forge reads in conflict is in anomaly « en conflit », Ready or not; mergeable and unknown are left as they were', async () => {
  const listed = (state: Record<number, string>) => ({ 'acme/app': JSON.stringify([8, 9, 11].map(n => ({ number: n, createdAt: '2026-11-11T08:00:00Z', labels: [{ name: 'Ready' }], mergeable: state[n] }))) })
  const { dollar } = world({ forge: listed({ 8: 'CONFLICTING', 9: 'MERGEABLE', 11: 'UNKNOWN' }), extra: [ELEVEN] })
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.line).toBe([
    'Attend ton geste : acme/app#9 (Ready), acme/app#11 (Ready)',
    'En anomalie : acme/app#8 (en conflit)',
  ].join('\n'))
})

test('a line that waits on the operator is told so, even set a moment ago; one that waits on the CI is attended while fresh', async () => {
  const { dollar, files } = world({ forge: labelled({}, [8, 9]) })
  files.set(RECORD, [line(8, 'waiting', { on: 'le merge de l\'opérateur' }, '2026-11-14T10:59:00Z'), line(9, 'waiting', { on: 'la CI' }, '2026-11-14T10:59:00Z')].join('\n') + '\n')
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.line).toBe("Attend ton geste : acme/app#8 (attend le merge de l'opérateur depuis 2026-11-14T09:00Z)")
})

test('the turn end says both lines, publishes the kind of each pull request, and declare_wait refuses a done only for an anomaly', async () => {
  const handlers = mounted()
  const waitsOnly = world({ forge: labelled({ 8: ['On Hold'], 9: ['Ready'] }) })
  await handlers['turn.complete'](waitsOnly.dollar, { reason: 'answer' })
  const published = JSON.parse(waitsOnly.files.get(`${MODULE}/store/sessions/s-orch`) ?? '{}').unattended
  expect(published.prs.map((u: { pr: number; waits?: { why: string } }) => [u.pr, u.waits?.why])).toEqual([[8, 'hold'], [9, 'ready']])
  expect(published.line).toBe('Attend ton geste : acme/app#8 (en pause), acme/app#9 (Ready)')
  expect((await handlers['prompt.submit'](waitsOnly.dollar, { text: 'go' })).context).toEqual([published.line])
  // Rows closed, only what rests on the operator left: nothing alarms, but a done is refused while a Ready pull
  // request waits on his merge (the one On Hold is his own pause, not named); an operator wait naming it is taken.
  const declare = declaring(new Declarations())
  waitsOnly.files.set(RECORD, (waitsOnly.files.get(RECORD) ?? '').replace('"state":"open"', '"state":"closed"'))
  const pending = await declare(waitsOnly.dollar, { kind: 'done' })
  expect(pending.isError).toBe(true)
  expect(pending.result).toContain('Not done: Attend ton geste : acme/app#9 (Ready)')
  // What the refusal tells to do is what the wait takes: no blocks, which name them is refused.
  expect(pending.result).toContain('declare an operator wait without blocks')
  expect((await declare(waitsOnly.dollar, { kind: 'operator', blocks: 'acme/app#9' })).isError).toBe(true)
  expect(pending.result).not.toContain('acme/app#8')
  expect((await declare(waitsOnly.dollar, { kind: 'operator' })).isError).toBe(undefined)
  // The same with one pull request in anomaly: the refusal names it alone.
  const withAnomaly = world({ forge: labelled({ 8: ['On Hold'], 9: ['Ready'] }, [7, 8, 6, 9, 10, 11]), extra: [ELEVEN] })
  withAnomaly.files.set(RECORD, (withAnomaly.files.get(RECORD) ?? '').replace('"state":"open"', '"state":"closed"'))
  const refused = await declare(withAnomaly.dollar, { kind: 'done' })
  expect(refused.isError).toBe(true)
  expect(refused.result).toContain('Not done: En anomalie : acme/app#11')
  expect(refused.result).not.toContain('Attend ton geste')
  expect(refused.result).not.toContain('acme/app#9')
})

test('only the pull requests its own record has a line for are its: one another orchestrator records, or none does, is nobody\'s here', async () => {
  // 10 is recorded by a live orchestrator, 12 by none; both are open and Ready, neither is drawn.
  const forge = labelled({ 10: ['Ready'], 12: ['Ready'] }, [7, 8, 6, 9, 10, 12])
  const { dollar, files } = world({ forge })
  expect((await readUnattended(dollar, 's-orch', NOW))?.list.map(u => u.pr)).toEqual([8, 9])
  // The other orchestrator gone, its line stale: still not this one's.
  files.set(`${MODULE}/store/sessions/s-other`, row('orchestrator', 'Orch: web', 'acme/app', { updated_at: '2026-11-14T08:00:00Z' }))
  files.set(OTHER_RECORD, line(10, 'working', { agent: 'Agent: ten' }) + '\n')
  expect((await readUnattended(dollar, 's-orch', NOW))?.list.map(u => u.pr)).toEqual([8, 9])
  // A record with lines for 4 and 5, the file listing 4, 5 and 6 open: 4 and 5 only.
  const own = world({ forge: labelled({}, [4, 5, 6]) })
  own.files.set(RECORD, [line(4, 'working', { agent: 'Agent: four' }), line(5, 'working', { agent: 'Agent: five' })].join('\n') + '\n')
  const reading = await readUnattended(own.dollar, 's-orch', NOW)
  expect(reading?.list.map(u => u.pr)).toEqual([4, 5])
  expect(reading?.line).toBe('En anomalie : acme/app#4 (sans worker depuis 2026-11-14T10:50Z), acme/app#5 (sans worker depuis 2026-11-14T10:50Z)')
})

test('only the repositories of the session\'s dispatch record are read, never its checkout\'s own', async () => {
  const { dollar, files, runs } = world({ forge: { 'acme/app': '[]', 'acme/home': JSON.stringify([{ number: 45, createdAt: '2026-11-13T08:00:00Z' }]) } })
  files.set(`${MODULE}/store/sessions/s-orch`, row('orchestrator', 'Orch: app', 'acme/home'))
  const reading = await readUnattended(dollar, 's-orch', NOW)
  const queries = runs.filter(argv => argv[0] === 'gh').map(argv => String(argv[4]))
  expect(queries.length).toBe(1)
  expect(queries[0]).toContain('repository(owner:"acme",name:"app")')
  expect(queries[0]).not.toContain('"home"')
  expect(reading?.line).toBe(null)
  // A record with no pull request line asks the forge nothing.
  const empty = world({ forge: { 'acme/home': JSON.stringify([{ number: 45, createdAt: '2026-11-13T08:00:00Z' }]) } })
  empty.files.set(`${MODULE}/store/sessions/s-orch`, row('orchestrator', 'Orch: app', 'acme/home'))
  empty.files.set(RECORD, JSON.stringify({ id: 1, state: 'open', label: 'a row' }) + '\n')
  expect((await readUnattended(empty.dollar, 's-orch', NOW))?.list).toEqual([])
  expect(empty.runs.filter(argv => argv[0] === 'gh')).toEqual([])
  // Unless the sweep, the coordinator or a takeover want a repository read: the turn end refreshes the machine's file for them.
  empty.files.set(`${MODULE}/prs.wanted`, `acme/home ${new Date(NOW).toISOString()}\n`)
  await readUnattended(empty.dollar, 's-orch', NOW)
  const asked = empty.runs.filter(argv => argv[0] === 'gh').map(argv => String(argv[4]))
  expect(asked.length).toBe(1)
  expect(asked[0]).toContain('repository(owner:"acme",name:"home")')
})

test('the line of a pull request the file reads merged or closed has ended: read apart, left for the tick to tell and archive', async () => {
  const { dollar, files } = world()
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.ended.map(e => [e.line.pr, e.state, e.path])).toEqual([[5, 'MERGED', RECORD]])
  expect(reading?.kept.map(l => l.pr)).toEqual([7, 8, 6, 9])
  expect(files.has('/briefs/app/dispatch-record.archive.jsonl')).toBe(false)
})

test('a repository the forge did not list is said unknown, never « none », and nothing of it is archived', async () => {
  const { dollar, files, logs } = world({ forge: { 'acme/app': null } })
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.list).toEqual([])
  expect(reading?.line).toBe('En anomalie : inconnues pour acme/app (forge illisible)')
  expect(files.has('/briefs/app/dispatch-record.archive.jsonl')).toBe(false)
  expect(logs.some(l => l.includes('refresh failed, the file kept: gh exited 1: HTTP 502'))).toBe(true)
})

test('a file whose last refresh failed says its repositories unknown, even after an earlier good read', async () => {
  const forge: Record<string, string | null> = { 'acme/app': JSON.stringify([{ number: 8 }]) }
  const { dollar } = world({ forge })
  expect((await readUnattended(dollar, 's-orch', NOW))?.unread).toEqual([])
  forge['acme/app'] = null
  const reading = await readUnattended(dollar, 's-orch', NOW + 60_000)
  expect(reading?.unread).toEqual(['acme/app'])
  expect(reading?.list).toEqual([])
})

test('a file whose last refresh failed names no head Ready: the label it holds is an earlier read, never a Ready to announce or to merge on', async () => {
  // geo-git-flow#151, 2026-12-16: Ready read at 08:09Z, Not Ready since 08:43Z, the refresh failing; the module said Ready at 08:51Z.
  const forge: Record<string, string | null> = labelled({ 7: ['Ready'] })
  const { dollar } = world({ forge })
  const read = await readUnattended(dollar, 's-orch', NOW)
  expect([...read?.readyHeads.keys() ?? []]).toEqual(['acme/app#7'])
  expect(read?.atReady.map(l => l.pr)).toEqual([7])
  forge['acme/app'] = null
  const failed = await readUnattended(dollar, 's-orch', NOW + 60_000)
  expect(failed?.unread).toEqual(['acme/app'])
  expect([...failed?.readyHeads.keys() ?? []]).toEqual([])
  expect(failed?.atReady).toEqual([])
})

test('a launcher listing that cannot be read takes every agent a line names for running', async () => {
  // Unread listing: the agents of 7 and 9 are taken for running, only 8 (a stale wait) is left.
  const { dollar } = world({ launcher: null })
  expect((await readUnattended(dollar, 's-orch', NOW))?.list.map(u => u.pr)).toEqual([8])
  const { dollar: other } = world({ launcher: '' })
  expect((await readUnattended(other, 's-orch', NOW))?.list.map(u => u.pr)).toEqual([7, 8, 9])
})

// The record's rows beside its ledger lines: one ready with nobody on it, and one each held by what the method says.
const readyRecord = (rows: object[]) => `${rows.map(r => JSON.stringify(r)).join('\n')}\n${line(7, 'working', { agent: 'Agent: seven' })}\n`
const ROW = (id: number, label: string, more: Record<string, unknown> = {}) => ({ id, state: 'open', label, blocker: 'none', ...more })
const READY_ROWS = [
  ROW(21, 'IDLEWORK: nobody on it'),
  ROW(22, 'FIVEWORK: its worker runs', { agent: 'Agent: fivework' }),
  ROW(23, 'LATERWORK: waits', { blocker: 'row 4 closed' }),
  ROW(24, 'PUTOFF: deferred', { deferred: 'later, 2026-11-14' }),
  ROW(25, 'SEVEN: its pull request is open', { agent: 'Agent: seven' }),
  ROW(26, 'DONEWORK: closed', { state: 'closed' }),
]

test('an open row with blocker none, no live agent and no open pull request is ready: named, and the others are not', async () => {
  const { dollar, files } = world()
  files.set(RECORD, readyRecord(READY_ROWS))
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.ready).toEqual([{ id: 21, keyword: 'IDLEWORK', subject: 'nobody on it' }, { id: 22, keyword: 'FIVEWORK', subject: 'its worker runs' }])
  expect(reading?.readyLine).toBe('Sujets prêts sans worker : nobody on it (ligne 21) ; its worker runs (ligne 22)')
  // The agent of the second row is running: the launcher's listing says it so.
  const { dollar: running, files: again } = world({ launcher: 'w1/t1 | /dev/ttys001 | ✳ Agent: fivework | Agent: fivework' })
  again.set(RECORD, readyRecord(READY_ROWS))
  expect((await readUnattended(running, 's-orch', NOW))?.readyLine).toBe('Sujets prêts sans worker : nobody on it (ligne 21)')
})

test('a row whose until time has passed is ready, one before it is not; a measure is never ready', async () => {
  const { dollar, files } = world()
  files.set(RECORD, readyRecord([
    ROW(31, 'WAKEUP: at ten', { class: 'investigation', blocker: 'until 2026-11-14T10:00:00Z' }),
    ROW(32, 'LATEWAKE: at noon', { class: 'investigation', blocker: 'until 2026-11-14T12:00:00Z' }),
    ROW(33, 'SPEED: p95', { blocker: 'measure p95 under 300 ms' }),
  ]))
  expect((await readUnattended(dollar, 's-orch', NOW))?.ready).toEqual([{ id: 31, keyword: 'WAKEUP', subject: 'at ten' }])
  expect((await readUnattended(dollar, 's-orch', Date.parse('2026-11-14T12:00:00Z')))?.ready).toEqual([{ id: 31, keyword: 'WAKEUP', subject: 'at ten' }, { id: 32, keyword: 'LATEWAKE', subject: 'at noon' }])
})

const DEFECT = (id: number, label: string, more: Record<string, unknown> = {}) => ROW(id, label, { class: 'defect', blocker: 'measure the cause', ...more })
const DEFECTS_SAID = 'Défauts sans worker ni date : '

test('the reading names the open defect rows with no live agent and no date, whatever blocker parks them', async () => {
  const rows = [DEFECT(41, 'PARKED: nobody on it'), DEFECT(42, 'HELD: its worker runs', { agent: 'Agent: held' }), DEFECT(43, 'DATED: put off', { blocker: 'until 2026-11-14T12:00:00Z', deferred: 'later, 2026-11-14' }), ROW(44, 'FEATURE: no defect', { blocker: 'measure the load' })]
  // No row is ready here: the launcher's listing is read for the defect rows alone.
  const { dollar, files } = world({ launcher: 'w1/t1 | /dev/ttys001 | ✳ Agent: held | Agent: held' })
  files.set(RECORD, readyRecord(rows))
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.ready).toEqual([])
  expect(reading?.defectLine).toBe(`${DEFECTS_SAID}PARKED (ligne 41)`)
  // A date alone hides a defect nobody launched from none.
  files.set(RECORD, readyRecord([DEFECT(45, 'LATER: waits for tomorrow', { blocker: 'until 2999-01-01T00:00:00Z' })]))
  expect((await readUnattended(dollar, 's-orch', NOW))?.defectLine).toBe(`${DEFECTS_SAID}LATER (ligne 45)`)
  // A listing that cannot be read names none: an agent may be on each.
  const unread = world({ launcher: null })
  unread.files.set(RECORD, readyRecord(rows))
  expect((await readUnattended(unread.dollar, 's-orch', NOW))?.defectLine).toBe(null)
})

const GOALS = (...statuses: string[]) => `# Goals\nspec: none\nrepo: .\naim: ship\n\n| id | status | goal (verbatim from the spec) | plan | evidence or ruling |\n|---|---|---|---|---|\n${statuses.map((status, n) => `| G${n + 1} | ${status} | goal ${n + 1} | p |  |`).join('\n')}\n`

test('the reading counts the build\'s goals and its open rows outside them, and gives those rows to the operator once no goal is left to reach', async () => {
  const { dollar, files } = world({ launcher: '' })
  files.set(RECORD, readyRecord([ROW(71, 'EXPORT: the csv header', { goal: 'G1' }), ROW(72, 'TIDY: rename a helper'), ROW(73, 'OLD: closed', { state: 'closed' })]))
  // No goals file beside the record: nothing is counted.
  expect((await readUnattended(dollar, 's-orch', NOW))?.goals).toBe(null)
  files.set('/briefs/app/goals.md', GOALS('met', 'open', 'ruled-out'))
  const building = await readUnattended(dollar, 's-orch', NOW)
  expect(building?.goals).toEqual({ met: 1, total: 3, left: 1 })
  expect(building?.outside.map(r => r.id)).toEqual([72])
  expect(building?.finishedLine).toBe(null)
  files.set('/briefs/app/goals.md', GOALS('met', 'met', 'ruled-out'))
  const finished = await readUnattended(dollar, 's-orch', NOW)
  expect(finished?.goals).toEqual({ met: 2, total: 3, left: 0 })
  expect(finished?.finishedLine).toBe("Chantier terminé : buts 2/3 atteints. Lignes hors but encore ouvertes, à faire trancher par l'opérateur en une question : rename a helper (ligne 72)")
})

test('the reading names the open findings for the operator: none is ready, none is a defect to staff', async () => {
  const { dollar, files } = world({ launcher: '' })
  files.set(RECORD, readyRecord([ROW(61, 'READ: a path that would lose a file', { class: 'finding', blocker: 'none' }), ROW(62, 'CLOSED: ruled out', { class: 'finding', state: 'closed' })]))
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.ready).toEqual([])
  expect(reading?.defectLine).toBe(null)
  expect(reading?.findingLine).toBe("Constats de lecture non lancés, à faire trancher par l'opérateur en une question : a path that would lose a file (ligne 61)")
  expect(reading?.findings).toEqual([{ id: 61, keyword: 'READ', subject: 'a path that would lose a file' }])
})

test('the defect line leaves out the rows whose blocker is still to come, a release read on the continuous deploy\'s last install', async () => {
  const rows = [
    ROW(50, 'the row waited on', { class: 'feature', blocker: 'measure the load' }),
    DEFECT(51, 'ROWWAIT: behind row 50', { blocker: 'row 50 closed' }),
    DEFECT(52, 'PRWAIT: behind pull request 9', { blocker: 'PR acme/app#9 merged' }),
    DEFECT(53, 'SHIPPED: in the installed release', { blocker: 'release installed', prs: [{ pr: 'acme/app#4' }] }),
    DEFECT(54, 'UNSHIPPED: merged after the last install', { blocker: 'release installed', prs: [{ pr: 'acme/app#3' }] }),
  ]
  const { dollar, files } = world()
  const deploys = `${HOME}/.claude/deploys/lounisbou`
  const sha = 'a'.repeat(40)
  Object.assign(dollar.plugin, { root: `${deploys}/${sha}/plugins/orchestrator` })
  files.set(`${deploys}/installed.json`, JSON.stringify({
    version: 1, repo: 'o/r', marketplace: 'lounisbou', history: [{ commit: sha, at: '2026-11-14T10:00:00Z' }, { commit: 'b'.repeat(40), at: '2026-11-14T08:00:00Z' }], skipped: [], pending: false, plugins: {},
  }))
  const pr = (n: number, state: string, ended?: string) => ({ repo: 'acme/app', pr: n, state, draft: false, head: 'h', sha: 's', labels: [], ...(ended === undefined ? {} : { ended }) })
  // The record names no pull request of its own: the machine's file is read as it stands.
  files.set(`${MODULE}/prs.json`, JSON.stringify({ v: PR_FILE_VERSION, at: '2026-11-14T10:59:00Z', tried: '2026-11-14T10:59:00Z', viewer: null, repos: ['acme/app'], unread: [], prs: [
    pr(9, 'OPEN'), pr(4, 'MERGED', '2026-11-14T09:00:00Z'), pr(3, 'MERGED', '2026-11-14T10:30:00Z'),
  ] }))
  files.set(RECORD, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  expect((await readUnattended(dollar, 's-orch', NOW))?.defectLine).toBe(`${DEFECTS_SAID}SHIPPED (ligne 53)`)
})

test('the defect line is said when it changes, never again while it stands; each row leaves it with an agent, a date or the operator\'s ruling', async () => {
  const handlers = mounted()
  const { dollar, files } = world({ forge: { 'acme/app': JSON.stringify([{ number: 7 }]) }, launcher: 'w1/t1 | /dev/ttys001 | ✳ Agent: seven | Agent: seven\nw1/t2 | /dev/ttys002 | ✳ Agent: second | Agent: second' })
  const turn = async (rows: object[]): Promise<string[]> => {
    files.set(RECORD, readyRecord(rows))
    await handlers['turn.complete'](dollar, { reason: 'answer' })
    const context = (await handlers['prompt.submit'](dollar, { text: 'go' })).context ?? []
    return context.filter((said: string) => said.startsWith(DEFECTS_SAID)).map((said: string) => said.slice(DEFECTS_SAID.length).split(' — ')[0]!)
  }
  const parked = [DEFECT(41, 'FIRST: parked'), DEFECT(42, 'SECOND: parked'), DEFECT(43, 'THIRD: parked')]
  const all = ['FIRST (ligne 41) ; SECOND (ligne 42) ; THIRD (ligne 43)']
  expect(await turn(parked)).toEqual(all)
  // Nothing changed: it is not said again, as the other lines.
  expect(await turn(parked)).toEqual([])
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  expect(await turn(parked)).toEqual([])
  // An agent on the second, his ruling on the first, then on the third: each leaves the line, then the line goes.
  expect(await turn([parked[0]!, DEFECT(42, 'SECOND: parked', { agent: 'Agent: second' }), parked[2]!])).toEqual(['FIRST (ligne 41) ; THIRD (ligne 43)'])
  // A date alone holds no defect nobody launched: the line stands unchanged, and is not said again.
  expect(await turn([DEFECT(41, 'FIRST: parked', { blocker: 'until 2999-01-01T00:00:00Z' }), DEFECT(42, 'SECOND: parked', { agent: 'Agent: second' }), parked[2]!])).toEqual([])
  expect(await turn([DEFECT(41, 'FIRST: parked', { blocker: 'until 2999-01-01T00:00:00Z', deferred: 'later, 2026-11-14' }), DEFECT(42, 'SECOND: parked', { agent: 'Agent: second' }), parked[2]!])).toEqual(['THIRD (ligne 43)'])
  expect(await turn([DEFECT(43, 'THIRD: parked', { blocker: 'until 2999-01-01T00:00:00Z', deferred: 'later, 2026-11-14' })])).toEqual([])
})

test('an open pull request in the ledger holds its row, with no agent running; the launcher is asked once, and only when a row may be ready', async () => {
  // Line 7 names Agent: seven; the listing shows nobody running, so the pull request alone holds row 25.
  const { dollar, files, runs } = world({ launcher: 'w1/t1 | /dev/ttys001 | zsh | zsh' })
  files.set(RECORD, readyRecord([READY_ROWS[4]!]))
  expect((await readUnattended(dollar, 's-orch', NOW))?.ready).toEqual([])
  expect(runs.filter(r => r[0] === 'bash' && r[2] === 'list').length).toBe(1)
  // No line names an agent and no row is ready: the launcher is never asked.
  const { dollar: quiet, files: none, runs: asked } = world()
  none.set(RECORD, `${JSON.stringify(READY_ROWS[2])}\n`)
  expect((await readUnattended(quiet, 's-orch', NOW))?.readyLine).toBe(null)
  expect(asked.filter(r => r[0] === 'bash' && r[2] === 'list')).toEqual([])
})

test('a launcher listing that cannot be read names no row ready, and a record with no ready row leaves no line', async () => {
  const { dollar, files, logs } = world({ launcher: null })
  files.set(RECORD, readyRecord(READY_ROWS))
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.ready).toEqual([])
  expect(reading?.readyLine).toBe(null)
  expect(logs.some(l => l.includes('the launcher\'s listing unread'))).toBe(true)
  const { dollar: none } = world()
  expect((await readUnattended(none, 's-orch', NOW))?.readyLine).toBe(null)
})

test('the turn end leaves the ready rows beside the unattended pull requests for the next prompt, once', async () => {
  const { dollar, files } = world()
  // Beside the ready row, the record's line of pull request 8: its wait is stale, no agent is on it.
  files.set(RECORD, `${readyRecord(READY_ROWS.slice(0, 1))}${line(8, 'waiting', { on: 'la CI' }, '2026-11-14T10:00:00Z')}\n`)
  const handlers = mounted()
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  const first = await handlers['prompt.submit'](dollar, { text: 'go', context: ['before'] })
  expect(first.context?.[0]).toBe('before')
  expect(first.context?.[1]).toContain('En anomalie : acme/app#8')
  expect(first.context?.slice(2)).toEqual(['Sujets prêts sans worker : nobody on it (ligne 21)'])
  expect((await handlers['prompt.submit'](dollar, { text: 'go' })).context).toBe(undefined)
  // Nothing ready, nothing unattended: no line at all.
  const { dollar: quiet } = world({ forge: { 'acme/app': JSON.stringify([{ number: 7 }, { number: 6 }]) } })
  await handlers['turn.complete'](quiet, { reason: 'answer' })
  expect((await handlers['prompt.submit'](quiet, { text: 'go' })).context).toBe(undefined)
})

test('a change of one of the two lines says that line alone at the next prompt', async () => {
  const handlers = mounted()
  const first = world({ forge: labelled({ 9: ['Ready'] }, [7, 8, 6, 9, 10, 11]), extra: [ELEVEN] })
  await handlers['turn.complete'](first.dollar, { reason: 'answer' })
  const said = (await handlers['prompt.submit'](first.dollar, { text: 'go' })).context
  expect(said).toEqual(['Attend ton geste : acme/app#9 (Ready)', 'En anomalie : acme/app#8 (sans worker depuis 2026-11-14T10:00Z), acme/app#11 (sans worker depuis 2026-11-11T08:00Z)'])
  // A new Ready pull request: the anomaly line, unchanged, is not told again.
  const next = world({ forge: labelled({ 9: ['Ready'], 12: ['Ready'] }, [7, 8, 6, 9, 10, 11, 12]), extra: [ELEVEN, line(12, 'working', { agent: 'Agent: twelve' })] })
  await handlers['turn.complete'](next.dollar, { reason: 'answer' })
  const then = (await handlers['prompt.submit'](next.dollar, { text: 'go' })).context
  expect(then).toEqual(['Attend ton geste : acme/app#9 (Ready), acme/app#12 (Ready)'])
})

test('a session that is no orchestrator reads nothing', async () => {
  const { dollar, files, runs } = world()
  files.set(`${MODULE}/store/sessions/s-orch`, row('agent', 'Agent: seven'))
  expect(await readUnattended(dollar, 's-orch', NOW)).toBe(null)
  expect(runs).toEqual([])
})

// What a hook answered, as a test reads it.
const answered = (x: unknown): Reply => x as Reply
const through = async <E>(e: E): Promise<E> => e

function mounted() {
  const hooks = capture(registerUnattended)
  const hook = <K extends keyof Events>(event: K) => {
    const found = hooksOn(hooks, event)[0]
    if (found === undefined) throw new Error(`no hook ${event}`)
    return found
  }
  return {
    'turn.complete': (dollar: Host<Noun>, e: Events['turn.complete']) => hook('turn.complete').handler(dollar, e, through),
    'prompt.submit': async (dollar: Host<Noun>, e: Events['prompt.submit']) => answered(await hook('prompt.submit').handler(dollar, e, through)),
  }
}

// declare_wait's hook over these declarations: the tool's input called with no hook beneath.
function declaring(declarations: Declarations) {
  const hooks = capture((on: On<Host<Noun>>) => registerWait(on, declarations))
  const hook = hookOf(hooks, 'tool.call', { tool: `mcp__orchestrator__${WAIT_TOOL}` })
  return async (dollar: Host<Noun>, input: Readonly<Record<string, unknown>>) =>
    answered(await hook.handler(dollar, { tool: `mcp__orchestrator__${WAIT_TOOL}`, ...input }, async () => { throw new Error('declare_wait calls nothing beneath') }))
}

test('the turn end leaves the line for the next prompt\'s context, once, and on the session\'s row', async () => {
  const { dollar, files } = world()
  const handlers = mounted()
  await handlers['turn.complete'](dollar, { reason: 'answer', answer: 'x' })
  const published = JSON.parse(files.get(`${MODULE}/store/sessions/s-orch`) ?? '{}').unattended
  expect(published.prs.map((u: { pr: number }) => u.pr)).toEqual([8, 9])
  expect(published.line).toContain('En anomalie : acme/app#8')
  const first = await handlers['prompt.submit'](dollar, { text: 'go', context: ['before'] })
  expect(first.context).toEqual(['before', published.line])
  const second = await handlers['prompt.submit'](dollar, { text: 'go' })
  expect(second.context).toBe(undefined)
})

test('a line already said at the previous turn end is not said again, until it changes or goes away', async () => {
  const { dollar } = world()
  const handlers = mounted()
  const said = async (target: Host<Noun>) => {
    await handlers['turn.complete'](target, { reason: 'answer' })
    return (await handlers['prompt.submit'](target, { text: 'go' })).context
  }
  expect((await said(dollar))?.[0]).toContain('En anomalie : acme/app#8')
  // The same reading at the next wakes: nothing is added to the prompt.
  expect(await said(dollar)).toBe(undefined)
  expect(await said(dollar)).toBe(undefined)
  // One more pull request left unattended: the line is said again, whole.
  const { dollar: more } = world({ forge: { 'acme/app': JSON.stringify([7, 8, 6, 9, 10, 11].map(n => ({ number: n, createdAt: '2026-11-11T08:00:00Z' }))) }, extra: [ELEVEN] })
  expect((await said(more))?.[0]).toContain('acme/app#11')
  // Nothing unattended any more, then the same line back: said again, it is news.
  const { dollar: quiet } = world({ forge: { 'acme/app': JSON.stringify([{ number: 7 }, { number: 6 }]) } })
  expect(await said(quiet)).toBe(undefined)
  expect((await said(dollar))?.[0]).toContain('En anomalie : acme/app#8')
})

test('a changed line is said without the lines that did not change: the ready rows alone when the pull requests are as they were', async () => {
  const { dollar, files } = world()
  const handlers = mounted()
  const turn = async () => {
    await handlers['turn.complete'](dollar, { reason: 'answer' })
    return (await handlers['prompt.submit'](dollar, { text: 'go' })).context
  }
  expect((await turn())?.length).toBe(1)
  files.set(RECORD, `${files.get(RECORD)}${JSON.stringify(READY_ROWS[0])}\n`)
  expect(await turn()).toEqual(['Sujets prêts sans worker : nobody on it (ligne 21)'])
})

test('a line no prompt has said yet is kept across turn ends, while it still holds, beside what changed since', async () => {
  const { dollar, files } = world()
  const handlers = mounted()
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  // Nothing was said between: a ready row appears, and the unattended line still waits for its prompt.
  files.set(RECORD, `${files.get(RECORD)}${JSON.stringify(READY_ROWS[0])}\n`)
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  const said = (await handlers['prompt.submit'](dollar, { text: 'go' })).context
  expect(said?.length).toBe(2)
  expect(said?.[0]).toContain('En anomalie : acme/app#8')
  expect(said?.[1]).toBe('Sujets prêts sans worker : nobody on it (ligne 21)')
  // A line that stopped holding before its prompt is not said.
  const { dollar: quiet } = world({ forge: { 'acme/app': JSON.stringify([{ number: 7 }, { number: 6 }]) } })
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  await handlers['turn.complete'](quiet, { reason: 'answer' })
  expect((await handlers['prompt.submit'](quiet, { text: 'go' })).context).toBe(undefined)
})

test('a line owed by a turn end whose prompt has not come yet is dropped by the quiet turn end that follows', async () => {
  const handlers = mounted()
  const { dollar: owing } = world()
  const { dollar: quiet } = world({ forge: { 'acme/app': JSON.stringify([{ number: 7 }, { number: 6 }]) } })
  // The memory is shared by the file's tests: a prompt empties whatever an earlier one left owed.
  await handlers['prompt.submit'](owing, { text: 'first' })
  // A turn end leaves its line owed, no prompt is submitted, then a quiet turn end: the line stopped holding.
  await handlers['turn.complete'](owing, { reason: 'answer' })
  await handlers['turn.complete'](quiet, { reason: 'answer' })
  expect((await handlers['prompt.submit'](quiet, { text: 'go' })).context).toBe(undefined)
})

test('a turn end with nothing unattended leaves no line', async () => {
  const { dollar } = world({ forge: { 'acme/app': JSON.stringify([{ number: 7 }, { number: 6 }]) } })
  const handlers = mounted()
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  expect((await handlers['prompt.submit'](dollar, { text: 'go' })).context).toBe(undefined)
  // A subagent's turn end reads nothing.
  const { dollar: quiet, runs } = world()
  await handlers['turn.complete'](quiet, { agentId: 'a-1' })
  expect(runs).toEqual([])
})

test('declare_wait refuses done and deferred while a pull request is unattended, naming it, and takes every other kind', async () => {
  const declarations = new Declarations()
  const declare = declaring(declarations)
  const { dollar } = world()
  const done = await declare(dollar, { kind: 'done' })
  expect(done.isError).toBe(true)
  expect(done.result).toContain('Not done: En anomalie : acme/app#8')
  expect(done.result).toContain('acme/app#9')
  expect(declarations.current()).toBe(null)
  expect((await declare(dollar, { kind: 'deferred', blocks: '1 items' })).isError).toBe(true)
  // An operator wait waits on a question the session asked with `ask` (question.ts).
  await dollar.fs.write(`${MODULE}/round/q-s-orch-1.json`, JSON.stringify({
    v: 2, id: 'q-s-orch-1', sender: { session: 's-orch', name: 'Orch: app', role: 'orchestrator', machine: 'box-1' },
    subject: 'the merge', context: 'what is known', ask: 'Merge it?', choices: [], recommended: null, why: null,
    blocks: 'the merge', status: 'open', at: '2026-11-14T10:00:00Z', answer: null, seq: 1,
  }))
  const asked = await declare(dollar, { kind: 'operator', blocks: 'the merge' })
  expect(asked.isError).toBe(undefined)
  expect(declarations.current()?.kind).toBe('operator')
  // The record's own row closed: an open one holds a done by itself (wait.ts holdsRecord).
  const closed = (files: Map<string, string>) => files.set(RECORD, (files.get(RECORD) ?? '').replace('"state":"open"', '"state":"closed"'))
  const { dollar: clear, files: clearFiles } = world({ forge: { 'acme/app': JSON.stringify([{ number: 7 }]) } })
  closed(clearFiles)
  expect((await declare(clear, { kind: 'done' })).isError).toBe(undefined)
  expect(declarations.current()?.kind).toBe('done')
  // A forge that cannot be read holds nothing: the refusal is for a pull request known unattended.
  const { dollar: unread, files: unreadFiles } = world({ forge: { 'acme/app': null } })
  closed(unreadFiles)
  expect((await declare(unread, { kind: 'done' })).isError).toBe(undefined)
  expect(unattendedRefusal('En anomalie : x#1 (sans worker depuis ?)')).toContain('dispatch-record.sh pr <record>')
})

const closedRows = (files: Map<string, string>) => files.set(RECORD, (files.get(RECORD) ?? '').replace('"state":"open"', '"state":"closed"'))

test('declare_wait refuses a done while a Ready pull request or a wait on the operator is left, saying both ways out; one On Hold is not left', async () => {
  const declare = declaring(new Declarations())
  const ready = world({ forge: labelled({ 8: ['On Hold'], 9: ['Ready'] }) })
  closedRows(ready.files)
  const refused = await declare(ready.dollar, { kind: 'done' })
  expect(refused.isError).toBe(true)
  expect(refused.result).toContain('acme/app#9 (Ready)')
  expect(refused.result).toContain('in auto-merge')
  expect(refused.result).toContain('operator wait')
  // A line of the record that waits on him, set a moment ago, is a merge waiting too.
  const waiting = world({ forge: labelled({}, [8]) })
  closedRows(waiting.files)
  waiting.files.set(RECORD, [JSON.stringify({ id: 1, state: 'closed', label: 'a row' }), line(8, 'waiting', { on: 'le merge de l\'opérateur' }, '2026-11-14T10:59:00Z')].join('\n') + '\n')
  expect((await declare(waiting.dollar, { kind: 'done' })).result).toContain('acme/app#8 (attend le merge de l\'opérateur')
  // On Hold alone: his own pause, nothing waits on his merge; and a deferred wait is the done's alone to be held.
  const paused = world({ forge: labelled({ 8: ['On Hold'], 9: ['On Hold'] }) })
  closedRows(paused.files)
  expect((await declare(paused.dollar, { kind: 'done' })).isError).toBe(undefined)
  expect((await declare(ready.dollar, { kind: 'deferred', blocks: '1 items' })).isError).toBe(true)  // the deferred wait is refused for its own reason: nothing the operator put off
  expect((await declare(ready.dollar, { kind: 'deferred', blocks: '1 items' })).result).not.toContain('Attend ton geste')
})

// The incident of 2026-12-14 (Orch: Correction MCP): « Accord tapé ici pour le rebase hotfix (ligne 11) ; merge : … » named every
// pull request and passed; his pane showed nine merges to make, against his order, and no question for 70 minutes.
test('an operator wait with no question asked takes no blocks of the session\'s: the module says the pull requests waiting on his merge itself', async () => {
  const declarations = new Declarations()
  const declare = declaring(declarations)
  const { dollar, files } = world({ forge: labelled({ 8: ['Ready'], 9: ['Ready'] }) })
  closedRows(files)
  // Words of its own are refused, whether they name no pull request, one, or every one beside a request.
  for (const blocks of ['the schema', 'merge app#9 please', 'Accord tapé ici pour le rebase (ligne 11) ; merge : app#8, acme/app#9']) {
    const refused = await declare(dollar, { kind: 'operator', blocks })
    expect([blocks, refused.isError, refused.result]).toEqual([blocks, true, MERGES_ONLY])
    expect(declarations.current()).toBe(null)
  }
  // Blocks left out: the wait is the pull requests' line, its wait carries no question, and his urgency stays.
  expect((await declare(dollar, { kind: 'operator', urgent: true })).isError).toBe(undefined)
  expect(declarations.current()).toEqual({ kind: 'operator', blocks: 'Attend ton geste : acme/app#8 (Ready), acme/app#9 (Ready)', urgent: true, asked: [] })
  // Nothing waits on his merge (Not Ready): an operator wait still needs a question asked with `ask`.
  const idle = world()
  closedRows(idle.files)
  expect((await declare(idle.dollar, { kind: 'operator', blocks: 'acme/app#9' })).result).toBe(ASK_FIRST)
  // The same where the forge cannot be read: nothing is known to wait, the question comes first.
  const unreadable = world({ forge: { 'acme/app': null } })
  closedRows(unreadable.files)
  expect((await declare(unreadable.dollar, { kind: 'operator', blocks: 'acme/app#9' })).result).toBe(ASK_FIRST)
})

// The incident of 2026-12-15 (Orch: refactor design): a stack of Ready pull requests with no line of the record, a to-do `him: true`
// beside each, and an operator wait refused for want of a question: « no wait declared », the auditor woken every hour.
test('an operator wait with no question asked rests on a to-do of its own list that waits on him (`him: true`), not on one put off or waiting on someone else', async () => {
  const declare = declaring(new Declarations())
  const todos = (him: boolean, put: boolean) => {
    const read = parseWait({ waits_on: 'merge of app#9 by him', why: 'he merges himself', until: '2099-01-01T00:00:00Z', deadline: '2099-01-02T00:00:00Z', ...(him ? { him: true } : {}) }, new Date(NOW))
    if ('error' in read || !read.waits) throw new Error('no wait')
    const added = addTodo('', { words: 'merge', said_at: '2026-11-14T10:00:00Z', from: 'Orch: app', label: 'Fusion app#9', owner: { waits: read.waits } }, new Date(NOW))
    if (!put) return added.text
    const off = deferTodo(added.text, added.item.id, 'later')
    if ('error' in off) throw new Error(off.error)
    return off.text
  }
  const idle = (text: string) => {
    const { dollar, files } = world()
    closedRows(files)
    files.set(`${MODULE}/todo/Orch: app.jsonl`, text)
    return dollar
  }
  const taken = await declare(idle(todos(true, false)), { kind: 'operator' })
  expect([taken.isError, taken.result]).toEqual([undefined, expect.stringContaining('Wait declared')])
  expect(taken.result).toContain('to-do 1 (Fusion app#9)')
  // Words of the session's own beside it are refused, as beside a Ready pull request.
  expect((await declare(idle(todos(true, false)), { kind: 'operator', blocks: 'the merge' })).result).toBe(MERGES_ONLY)
  // A to-do waiting on someone else, or one he put off, waits nothing on him.
  expect((await declare(idle(todos(false, false)), { kind: 'operator' })).result).toBe(ASK_FIRST)
  expect((await declare(idle(todos(true, true)), { kind: 'operator' })).result).toBe(ASK_FIRST)
})

// A question the session asked with `ask`: an operator wait with it open is taken, but for a row ready with nobody on it.
const QUESTION = JSON.stringify({
  v: 2, id: 'q-s-orch-1', sender: { session: 's-orch', name: 'Orch: app', role: 'orchestrator', machine: 'box-1' },
  subject: 'the merge', context: 'what is known', ask: 'Merge it?', choices: [], recommended: null, why: null,
  blocks: 'the merge', status: 'open', at: '2026-11-14T10:00:00Z', answer: null, seq: 1,
})

test('an operator wait is refused while a row is ready with nobody on it, naming the rows and the way out, whatever it names or asks', async () => {
  // The incident of 2026-11-21: « merges …; then rows 6 and 11 » passed with both rows open, unassigned and ready.
  const declarations = new Declarations()
  const declare = declaring(declarations)
  const { dollar, files } = world({ forge: labelled({ 9: ['Ready'] }) })
  files.set(RECORD, `${readyRecord([ROW(6, 'SIX: first stacked row'), ROW(11, 'ELEVEN: second stacked row')])}${line(9, 'working', { agent: 'Agent: nine' })}\n`)
  for (const input of [{ kind: 'operator', blocks: 'merges acme/app#9; then rows 6 and 11' }, { kind: 'operator' }, { kind: 'operator', blocks: 'the merge', urgent: true }]) {
    const refused = await declare(dollar, input)
    expect(refused.isError).toBe(true)
    expect(refused.result).toContain('Sujets prêts sans worker : first stacked row (ligne 6) ; second stacked row (ligne 11)')
    expect(refused.result).toContain('Dispatch them now, stacked on the branch heads they need: a merge is never awaited')
    expect(refused.result).toContain('dispatch-record.sh blocker <id> "measure …"')
    expect(declarations.current()).toBe(null)
  }
  // With a question of the session's open too, the rows still hold the wait.
  files.set(`${MODULE}/round/q-s-orch-1.json`, QUESTION)
  expect((await declare(dollar, { kind: 'operator', blocks: 'the merge' })).result).toContain('ligne 6')
  // A session that handed over leaves its rows to its successor.
  declarations.handOver('s-orch')
  expect((await declare(dollar, { kind: 'operator', blocks: 'the merge' })).isError).toBe(undefined)
  expect(declarations.current()?.kind).toBe('operator')
})

test('an operator wait is taken once no row is ready: an agent runs on it, a measure or a future until holds it, or the operator put it off', async () => {
  const declare = declaring(new Declarations())
  const taken = async (rows: object[], launcher?: string | null) => {
    const { dollar, files } = world(launcher === undefined ? {} : { launcher })
    files.set(RECORD, readyRecord(rows))
    files.set(`${MODULE}/round/q-s-orch-1.json`, QUESTION)
    return (await declare(dollar, { kind: 'operator', blocks: 'the merge' })).isError === undefined
  }
  expect(await taken([ROW(6, 'SIX: nobody on it')])).toBe(false)
  // An agent the launcher lists running holds the row.
  expect(await taken([ROW(6, 'SIX: its worker runs', { agent: 'Agent: six' })], 'w1/t1 | /dev/ttys001 | ✳ Agent: six | Agent: six')).toBe(true)
  // A blocker the row carries: a measure never falls, an until still to come, a row another closes.
  expect(await taken([ROW(6, 'SIX: waits on a measure', { blocker: 'measure p95 under 300 ms' })])).toBe(true)
  expect(await taken([ROW(6, 'SIX: waits on a date', { class: 'investigation', blocker: 'until 2999-01-01T00:00:00Z' })])).toBe(true)
  expect(await taken([ROW(6, 'SIX: its date has passed', { class: 'investigation', blocker: 'until 2026-11-14T12:00:00Z' })])).toBe(false)
  expect(await taken([ROW(6, 'SIX: waits on a row', { blocker: 'row 4 closed' })])).toBe(true)
  // A row the operator put off, its date not come, or any row closed.
  expect(await taken([ROW(6, 'SIX: put off', { deferred: 'later', blocker: 'until 2999-01-01T00:00:00Z' })])).toBe(true)
  expect(await taken([ROW(6, 'SIX: closed', { state: 'closed' })])).toBe(true)
  // An open pull request of the record on the row holds it (line 7 names Agent: seven).
  expect(await taken([ROW(6, 'SEVEN: its pull request is open', { agent: 'Agent: seven' })], 'w1/t1 | /dev/ttys001 | zsh | zsh')).toBe(true)
  // A listing that cannot be read names no row ready.
  expect(await taken([ROW(6, 'SIX: nobody on it')], null)).toBe(true)
})

test('a deferred wait is refused while a row is ready, by the record\'s own reading of its open rows', async () => {
  const { dollar, files } = world()
  files.set(RECORD, readyRecord([ROW(6, 'SIX: nobody on it')]))
  const refused = await declaring(new Declarations())(dollar, { kind: 'deferred', blocks: '1 items' })
  expect(refused.isError).toBe(true)
  expect(refused.result).toContain('Not done: row 6 (SIX: nobody on it) is open')
  expect(refused.result).not.toContain('operator wait parks work')
})

test('parseDeclaration takes the pull requests waiting on his merge beside a question already asked: the question\'s wait is the one it was', () => {
  const merging = [{ repo: 'acme/app', pr: 9, since: null, waits: { why: 'ready' as const } }]
  const asked = [{ id: 'q-1', blocks: 'the schema' }]
  expect(parseDeclaration({ kind: 'operator' }, asked, merging)).toEqual({ wait: { kind: 'operator', blocks: 'the schema', asked: ['q-1'] } })
  expect(parseDeclaration({ kind: 'operator', blocks: 'the schema' }, asked, merging)).toEqual({ wait: { kind: 'operator', blocks: 'the schema', asked: ['q-1'] } })
})

test('the turn end publishes the pull requests of the record that the forge reads open, attended or not', async () => {
  const handlers = mounted()
  const { dollar, files } = world({ forge: labelled({ 9: ['Ready'] }) })
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  // Each line whose pull request the forge lists (7 has its agent, 8 waits on the CI, 6 is parked); 5 is not listed.
  expect(JSON.parse(files.get(`${MODULE}/store/sessions/s-orch`) ?? '{}').unattended.open).toEqual(['acme/app#7', 'acme/app#8', 'acme/app#6', 'acme/app#9'])
})

test('a forge that could not be read leaves the record\'s lines of its repository listed open, never dropped', async () => {
  const { dollar } = world({ forge: { 'acme/app': null } })
  const reading = await readUnattended(dollar, 's-orch', NOW)
  expect(reading?.unread).toEqual(['acme/app'])
  expect(reading?.openKeys).toEqual(['acme/app#7', 'acme/app#8', 'acme/app#5', 'acme/app#6', 'acme/app#9'])
})

test('the tick republishes the row\'s pull requests once, and leaves the row alone when the reading did not change', async () => {
  const { dollar, files } = world({ forge: labelled({ 9: ['Ready'] }) })
  const path = `${MODULE}/store/sessions/s-orch`
  const read = async () => readUnattended(dollar, 's-orch', NOW)
  expect(await republish(dollar, 's-orch', (await read())!)).toBe(true)
  const first = files.get(path)
  expect(JSON.parse(first ?? '{}').unattended.open).toEqual(['acme/app#7', 'acme/app#8', 'acme/app#6', 'acme/app#9'])
  // The same reading again writes nothing, not even a newer stamp.
  await new Promise(done => setTimeout(done, 5))
  expect(await republish(dollar, 's-orch', (await read())!)).toBe(false)
  expect(files.get(path)).toBe(first)
})

test('a successor that never read or wrote the record, a session id it has registered nothing under, answers for the project\'s pull requests all the same', async () => {
  const declare = declaring(new Declarations())
  const { dollar, files } = world({ session: 's-fresh', forge: labelled({ 8: ['On Hold'], 9: ['Ready'] }) })
  closedRows(files)
  expect(files.has(`${MODULE}/records/s-fresh`)).toBe(false)
  const reading = await readUnattended(dollar, 's-fresh', NOW)
  expect(reading?.list.map(u => [u.pr, u.waits?.why])).toEqual([[8, 'hold'], [9, 'ready']])
  expect(reading?.openKeys).toEqual(['acme/app#7', 'acme/app#8', 'acme/app#6', 'acme/app#9'])
  const refused = await declare(dollar, { kind: 'done' })
  expect(refused.isError).toBe(true)
  expect(refused.result).toContain('acme/app#9 (Ready)')
  expect((await declare(dollar, { kind: 'operator' })).isError).toBe(undefined)
  // Another orchestration's record, or one no owner file names, is not the project's: pull request 10 is nobody's here.
  expect(reading?.list.some(u => u.pr === 10)).toBe(false)
})

test('declare_wait takes a done from a session that handed over: the unattended pull requests are its successor\'s', async () => {
  const declarations = new Declarations()
  const declare = declaring(declarations)
  const { dollar } = world()
  expect((await declare(dollar, { kind: 'done' })).isError).toBe(true)
  declarations.handOver('another-session')
  expect((await declare(dollar, { kind: 'done' })).isError).toBe(true)
  declarations.handOver('s-orch')
  expect((await declare(dollar, { kind: 'done' })).isError).toBe(undefined)
  expect(declarations.current()?.kind).toBe('done')
})

test('the helper every reader of a registered record shares: a read that gives "" for a file that is not there', async () => {
  const $ = hostOf({ fs: { read: async (p: string) => { if (p !== '/there') throw new Error('ENOENT'); return 'text' } } })
  expect(await readOr($, '/there')).toBe('text')
  expect(await readOr($, '/gone')).toBe('')
})

test('the open pull requests of a repository are the file\'s, whoever opened them; none where the file holds no current reading', () => {
  const pr = (n: number, author: string, state: 'OPEN' | 'MERGED' = 'OPEN') =>
    ({ repo: 'acme/app', pr: n, state, draft: false, head: `b${n}`, sha: 's', author, createdAt: null, labels: [], mergeable: null, fork: null })
  const at = new Date(NOW).toISOString()
  const file = { v: 1, at, tried: at, viewer: 'me', repos: ['acme/app'], unread: [], prs: [pr(1, 'me'), pr(2, 'teammate'), pr(3, 'teammate'), pr(4, 'me', 'MERGED')] }
  expect(openOf(file, 'acme/app', NOW)?.map(p => p.pr)).toEqual([1, 2, 3])
  expect(openOf(file, 'acme/lib', NOW)).toBe(undefined)
  expect(openOf({ ...file, error: 'HTTP 502' }, 'acme/app', NOW)).toBe(undefined)
})

// His hold on `Orch: app`, the session under test the successor of the succession in flight.
const standDown = (files: Map<string, string>) => {
  files.set(`${MODULE}/succession/Orch: app.hold.json`, JSON.stringify({ v: 1, words: 'hold it', at: 'T' }))
  files.set(`${MODULE}/succession/Orch: app.flight.json`, JSON.stringify({ v: 1, name: 'Orch: app', from: '/dev/ttys001', to: '/dev/ttys009', session: 's-predecessor', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }))
}

test('declare_wait holds the successor of a held succession on none of its predecessor\'s work: pull requests, ready rows, open rows', async () => {
  const declare = declaring(new Declarations())
  const taken = async (made: ReturnType<typeof world>, input: Readonly<Record<string, unknown>>) => {
    expect((await declare(made.dollar, input)).isError).toBe(true)
    standDown(made.files)
    expect((await declare(made.dollar, input)).isError).toBe(undefined)
  }
  // Unattended pull requests alone hold a done: every row is closed.
  const pulls = world()
  closedRows(pulls.files)
  await taken(pulls, { kind: 'done' })
  // A row ready with nobody on it holds an operator wait.
  const ready = world()
  ready.files.set(RECORD, readyRecord([ROW(6, 'SIX: nobody on it')]))
  ready.files.set(`${MODULE}/round/q-s-orch-1.json`, QUESTION)
  await taken(ready, { kind: 'operator', blocks: 'the merge' })
  // An open row of the record alone holds a done: the forge lists no pull request.
  await taken(world({ forge: { 'acme/app': '[]' } }), { kind: 'done' })
})

test('the successor of a held succession is told no line at its next prompt, its hold said after the turn end that read them; released, they are said', async () => {
  const handlers = mounted()
  const { dollar, files } = world()
  files.set(RECORD, readyRecord([READY_ROWS[0]!, DEFECT(41, 'PARKED: nobody on it')]))
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  standDown(files)
  expect((await handlers['prompt.submit'](dollar, { text: 'go' })).context).toBe(undefined)
  files.delete(`${MODULE}/succession/Orch: app.hold.json`)
  const said: readonly string[] = (await handlers['prompt.submit'](dollar, { text: 'go' })).context ?? []
  expect(said.filter(text => text.startsWith('Sujets prêts sans worker : ')).length).toBe(1)
  expect(said.filter(text => text.startsWith(DEFECTS_SAID)).length).toBe(1)
})

test('under his hold, the predecessor that keeps the orchestration is still told its lines', async () => {
  const handlers = mounted()
  const { dollar, files } = world({ session: 's-orch' })
  files.set(RECORD, readyRecord([READY_ROWS[0]!]))
  await handlers['turn.complete'](dollar, { reason: 'answer' })
  standDown(files)
  const flight = `${MODULE}/succession/Orch: app.flight.json`
  files.set(flight, files.get(flight)!.replace('"s-predecessor"', '"s-orch"'))
  expect((await handlers['prompt.submit'](dollar, { text: 'go' })).context).toContain('Sujets prêts sans worker : nobody on it (ligne 21)')
})

test('a pull request whose worker was closed on its delivery is not in anomaly while the worker is resumable and the head the delivered one', async () => {
  const listed = async (head: string, at: number) => {
    const { dollar, files } = world()
    files.set(`${MODULE}/store/closed-delivered/s-nine`, JSON.stringify({ session: 's-nine', agent: 'Agent: nine', orchestration: 'Orch: app', unanswered: null, head, at: new Date(at).toISOString() }))
    return (await readUnattended(dollar, 's-orch', NOW))?.list.map(u => u.pr)
  }
  // The forge's head of the world's pull requests.
  expect(await listed('a'.repeat(40), NOW - 60_000)).toEqual([])
  expect(await listed('a'.repeat(40), NOW - RESUMABLE_MS)).toEqual([8, 9])
  expect(await listed('d'.repeat(40), NOW - 60_000)).toEqual([8, 9])
})

test('a closed delivery is forgotten though the session\'s working directory is removed', async () => {
  const { dollar, files } = world()
  const run = dollar.process.run
  // The host's default is the session's directory, where no child starts once it is removed.
  dollar.process.run = async (argv, init) => {
    if (init?.cwd === undefined) throw new Error('spawn rm ENOENT')
    return run(argv, init)
  }
  files.set(`${MODULE}/store/closed-delivered/s-nine`, '{}')
  await forgetClosed(dollar, 's-nine')
  expect(files.has(`${MODULE}/store/closed-delivered/s-nine`)).toBe(false)
})
