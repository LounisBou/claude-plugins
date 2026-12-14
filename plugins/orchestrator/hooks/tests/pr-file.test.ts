// hooks/tests/pr-file.test.ts
// The machine's pull request file: the one query for every repository the records name, its answer
// read, the change log, and the refresh over a faked $: one forge call per interval whatever the
// sessions reading it, a failed call keeping what was read before, a lock another session holds.
import { expect, test } from 'claude-code/testing'
import { changeLines, LOG_KEPT, parsePrAnswer, prQuery, refreshPrFile, reposToRead, trackedPrs, withEnded, withLogLines } from '../pr-file.ts'
import {
  ENDED_KEPT_MS, isFresh, READING_KEPT_MS, parsePrFile, prFilePath, prLogPath, prsOfRepo, prWantedPath, repoGone, PR_FILE_INTERVAL_MS, repoOfOrigin, wantedRepos, withWanted, type FilePr, type PrFile,
} from '../pr-file-format.ts'
import { logLineOf, lockRun, prQueryRun } from './fakes.ts'
import { hostOf } from '../../core/capture.ts'

const HOME = '/tmp/pr-file-home'
const STATE = `${HOME}/.claude/claude-orchestrator`
const RECORD = '/briefs/app/dispatch-record.jsonl'
const LIB_RECORD = '/briefs/lib/dispatch-record.jsonl'
const NOW = Date.parse('2026-11-17T16:00:00Z')

const ledger = (repo: string, pr: number) =>
  JSON.stringify({ v: 1, ledger: 'pr', repo, pr, status: 'working', agent: 'Agent: x', since: '2026-11-17T09:00:00Z', updated: '2026-11-17T09:00:00Z' })

function world(forge: Record<string, string | null> = { 'acme/app': JSON.stringify([{ number: 7 }, { number: 9 }]), 'acme/lib': '[]' }) {
  const files = new Map<string, string>([
    [`${STATE}/records/s-one`, `${RECORD}\n`],
    [`${STATE}/records/s-two`, `${RECORD}\n${LIB_RECORD}\n`],
    [RECORD, `${JSON.stringify({ id: 1, state: 'open', label: 'a row' })}\n${ledger('acme/app', 7)}\n${ledger('acme/app', 8)}\n`],
    [LIB_RECORD, `${ledger('acme/lib', 3)}\n`],
  ])
  const calls: string[][] = []
  const logs: string[] = []
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    clock: { sleep: async () => undefined },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file', size: 1, mtimeMs: Date.now() } },
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file', size: 1, isLink: false })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const log = logLineOf(argv)
        if (log !== null) { logs.push(log); return { exitCode: 0, stdout: '', stderr: '' } }
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!); return { exitCode: 0, stdout: '', stderr: '' } }
        if (argv[0] === 'rm') { for (const p of argv.slice(2)) files.delete(p); return { exitCode: 0, stdout: '', stderr: '' } }
        calls.push([...argv])
        return prQueryRun(argv, repo => forge[repo] ?? null, { 'acme/app': { 8: 'CLOSED' } }) ?? { exitCode: 1, stdout: '', stderr: 'unexpected' }
      },
    },
  })
  const file = (): PrFile | undefined => parsePrFile(files.get(prFilePath(STATE)) ?? '')
  return { dollar, files, calls, logs, file }
}

test('the pull requests the records on the machine name are gathered by repository, every registry read once per record', async () => {
  const { dollar } = world()
  expect([...await trackedPrs(dollar, STATE)]).toEqual([['acme/app', [7, 8]], ['acme/lib', [3]]])
})

test('one query asks every repository its open pull requests and each recorded one by its number, and no CI: that is the gate\'s', () => {
  const query = prQuery(new Map([['acme/app', [7, 8]], ['acme/lib', []]]))
  expect(query.startsWith('query{viewer{login} rateLimit{cost remaining} ')).toBe(true)
  expect(query).toContain('r0:repository(owner:"acme",name:"app"){open:pullRequests(states:OPEN,first:100,orderBy:{field:CREATED_AT,direction:DESC})')
  expect(query).toContain('n7:pullRequest(number:7)')
  expect(query).toContain('n8:pullRequest(number:8)')
  expect(query).toContain('r1:repository(owner:"acme",name:"lib")')
  expect(query).not.toContain('statusCheckRollup')
  expect(query).not.toContain('commits(')
  expect(query).toContain('ended:pullRequests(states:[MERGED,CLOSED],first:50,orderBy:{field:UPDATED_AT,direction:DESC})')
})

test('the answer keeps every open pull request, the last ones ended, every recorded one and the fork a head comes from; a repository with no data is unread', () => {
  const node = (n: number, state: string, login: string, extra: object = {}) => ({
    number: n, state, isDraft: n === 9, createdAt: 't', headRefName: `b${n}`, headRefOid: 's', mergeable: 'MERGEABLE', author: { login }, labels: { nodes: [{ name: 'Ready' }, {}] }, ...extra,
  })
  const answer = parsePrAnswer(new Map([['acme/app', [8]], ['acme/lib', []]]), JSON.stringify({ data: {
    viewer: { login: 'me' }, rateLimit: { cost: 2 },
    r0: { open: { pageInfo: { hasNextPage: true }, nodes: [node(7, 'OPEN', 'me'), node(9, 'OPEN', 'someone', { isCrossRepository: true, headRepositoryOwner: { login: 'fan' } }), {}] }, ended: { nodes: [node(5, 'CLOSED', 'me')] }, n8: node(8, 'MERGED', 'someone', { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } }) },
    r1: null,
  } }))
  expect(answer?.viewer).toBe('me')
  expect(answer?.cost).toBe(2)
  expect(answer?.repos).toEqual(['acme/app'])
  expect(answer?.unread).toEqual(['acme/lib'])
  expect(answer?.truncated).toEqual(['acme/app'])
  const common = { draft: false, sha: 's', createdAt: 't', labels: ['Ready'], mergeable: 'MERGEABLE' }
  expect(answer?.prs).toEqual([
    { repo: 'acme/app', pr: 5, state: 'CLOSED', head: 'b5', author: 'me', fork: null, ...common },
    { repo: 'acme/app', pr: 7, state: 'OPEN', head: 'b7', author: 'me', fork: null, ...common },
    { repo: 'acme/app', pr: 9, state: 'OPEN', head: 'b9', author: 'someone', fork: 'fan', ...common, draft: true },
    { repo: 'acme/app', pr: 8, state: 'MERGED', head: 'b8', author: 'someone', fork: null, ...common },
  ])
  expect(parsePrAnswer(new Map(), 'not json')).toBe(undefined)
  expect(parsePrAnswer(new Map(), '{"errors":[{"message":"rate limited"}]}')).toBe(undefined)
  expect(parsePrAnswer(new Map(), '{"data":{"viewer":null}}')).toBe(undefined)
})

const pr = (n: number, state: FilePr['state'], more: Partial<FilePr> = {}): FilePr =>
  ({ repo: 'acme/app', pr: n, state, draft: false, head: `b${n}`, sha: 's', author: 'me', createdAt: null, labels: [], mergeable: null, fork: null, ...more })

test('only a repository the forge answers NOT_FOUND on its own path is gone, its recorded pull requests closed; every other failure leaves it unread', () => {
  const tracked = new Map([['acme/app', [8]], ['acme/lib', [3, 4]]])
  const answer = (error: object | undefined) => parsePrAnswer(tracked, JSON.stringify({ data: { viewer: { login: 'me' }, r0: { open: { nodes: [] } }, r1: null }, ...(error === undefined ? {} : { errors: [error] }) }))
  const missing = { type: 'NOT_FOUND', path: ['r1'], message: "Could not resolve to a Repository with the name 'acme/lib'." }
  const gone = answer(missing)
  expect([gone?.gone, gone?.unread, gone?.repos]).toEqual([['acme/lib'], [], ['acme/app']])
  expect(gone?.prs.map(p => [p.repo, p.pr, p.state])).toEqual([['acme/lib', 3, 'CLOSED'], ['acme/lib', 4, 'CLOSED']])
  for (const other of [undefined, { ...missing, path: undefined }, { ...missing, path: ['r0'] }, { ...missing, type: 'FORBIDDEN' }, { ...missing, message: 'Bad credentials' }]) {
    const read = answer(other)
    expect([other, read?.gone, read?.unread, read?.prs]).toEqual([other, [], ['acme/lib'], []])
  }
})

test('a repository gone is held closed in the file, neither read nor unread, until its lines leave the records', async () => {
  const forge: Record<string, string | null | undefined> = { 'acme/app': JSON.stringify([{ number: 7 }]), 'acme/lib': undefined }
  const { dollar, file, files } = world(forge as Record<string, string | null>)
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => prQueryRun(argv, repo => forge[repo], { 'acme/app': { 8: 'CLOSED' } }, ['acme/lib']) ?? run(argv, init)
  await refreshPrFile(dollar, NOW)
  expect([file()?.repos, file()?.unread, file()?.gone]).toEqual([['acme/app'], [], ['acme/lib']])
  expect(file()?.prs.filter(p => p.repo === 'acme/lib').map(p => [p.pr, p.state, p.ended])).toEqual([[3, 'CLOSED', '2026-11-17T16:00:00Z']])
  expect(files.get(prLogPath(STATE))).toBe("2026-11-17T16:00:00Z read in part: gh exited 1: gh: Could not resolve to a Repository with the name 'acme/lib'.\n")
  // Seen closed once: the stamp holds at the next reading.
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(file()?.prs.find(p => p.repo === 'acme/lib')?.ended).toBe('2026-11-17T16:00:00Z')
  expect(repoGone(file(), 'acme/lib', NOW + PR_FILE_INTERVAL_MS)).toBe(true)
  expect(repoGone(file(), 'acme/lib', NOW + READING_KEPT_MS * 2)).toBe(false)
  expect(repoGone(file(), 'acme/app', NOW)).toBe(false)
})

test('the change log says each state change once, one line each, nothing on the first file and no CI', () => {
  const before: PrFile = { v: 1, at: 'x', tried: 'x', viewer: 'me', repos: ['acme/app'], unread: [], prs: [pr(7, 'OPEN', { draft: true, ci: 'pending' } as Partial<FilePr>), pr(8, 'OPEN'), pr(9, 'OPEN'), pr(10, 'CLOSED')] }
  // A CI word an older file or answer still carries makes no line: CI is the gate's.
  const after = [pr(7, 'OPEN', { ci: 'success' } as Partial<FilePr>), pr(8, 'MERGED'), pr(10, 'OPEN'), pr(11, 'OPEN')]
  expect(changeLines(before, after, ['acme/app'], 'T')).toEqual([
    'T acme/app#7 ready for review', 'T acme/app#8 merged', 'T acme/app#10 reopened', 'T acme/app#11 opened', 'T acme/app#9 no longer open',
  ])
  expect(changeLines(before, after, [], 'T')).not.toContain('T acme/app#9 no longer open')
  expect(changeLines(undefined, after, ['acme/app'], 'T')).toEqual([])
  // A pull request first seen already ended (the ended page) is no change: no line.
  expect(changeLines(before, [...after, pr(20, 'MERGED'), pr(21, 'CLOSED')], ['acme/app'], 'T')).toHaveLength(5)
  expect(withLogLines('a\nb\n', ['c'])).toBe('a\nb\nc\n')
  expect(withLogLines(Array.from({ length: LOG_KEPT }, (_, i) => `l${i}`).join('\n'), ['last']).split('\n').filter(Boolean).length).toBe(LOG_KEPT)
})

test('the file is fresh within its interval, and one that breaks the shape is none', () => {
  expect(isFresh(undefined, NOW)).toBe(false)
  const at = (iso: string) => parsePrFile(JSON.stringify({ v: 1, tried: iso, prs: [] }))
  expect(isFresh(at('2026-11-17T15:59:30Z'), NOW)).toBe(true)
  expect(isFresh(at('2026-11-17T15:59:00Z'), NOW)).toBe(false)
  expect(parsePrFile('{"v":2,"tried":"t","prs":[]}')).toBe(undefined)
  expect(parsePrFile('nope')).toBe(undefined)
  expect(parsePrFile('{"v":1,"tried":"t","prs":[{"repo":"a/b","pr":0,"state":"OPEN"},{"repo":"a/b","pr":3,"state":"OPEN"}]}')?.prs.map(p => p.pr)).toEqual([3])
  // A file written when it still held a CI word reads without it.
  expect(parsePrFile('{"v":1,"tried":"t","prs":[{"repo":"a/b","pr":3,"state":"OPEN","ci":"failure"}]}')?.prs[0]).not.toHaveProperty('ci')
})

test('two sessions reading in the same interval make one forge call; past the interval, one more, its changes on the log', async () => {
  const forge: Record<string, string | null> = { 'acme/app': JSON.stringify([{ number: 7 }, { number: 9 }]), 'acme/lib': '[]' }
  const { dollar, calls, file, files } = world(forge)
  await refreshPrFile(dollar, NOW)
  await refreshPrFile(dollar, NOW + 1000)
  expect(calls.length).toBe(1)
  expect(file()?.repos).toEqual(['acme/app', 'acme/lib'])
  expect(file()?.prs.map(p => [p.pr, p.state])).toEqual([[7, 'OPEN'], [9, 'OPEN'], [8, 'CLOSED'], [3, 'MERGED']])
  expect(file()?.cost).toBe(1)
  expect(files.has(prLogPath(STATE))).toBe(false)
  forge['acme/app'] = JSON.stringify([{ number: 7 }])
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(calls.length).toBe(2)
  expect(files.get(prLogPath(STATE))).toBe('2026-11-17T16:01:00Z acme/app#9 no longer open\n')
})

test('on a data root placed apart, the file is written there from the registries there, nothing on the state directory', async () => {
  const DATA = '/tmp/shared/claude-orchestrator'
  const { dollar, files } = world()
  for (const key of [...files.keys()].filter(path => path.startsWith(`${STATE}/records/`))) {
    files.set(key.replace(STATE, DATA), files.get(key)!)
    files.delete(key)
  }
  files.set(`${STATE}/data-root.json`, JSON.stringify({ version: 1, dir: DATA }))
  await refreshPrFile(dollar, NOW)
  expect(parsePrFile(files.get(prFilePath(DATA)) ?? '')?.repos).toEqual(['acme/app', 'acme/lib'])
  expect([...files.keys()].filter(path => path.startsWith(`${STATE}/`))).toEqual([`${STATE}/data-root.json`])
})

test('a failed call keeps the pull requests read before, says so on the log, and waits a whole interval before the next', async () => {
  const forge: Record<string, string | null> = { 'acme/app': JSON.stringify([{ number: 7 }]), 'acme/lib': '[]' }
  const { dollar, calls, file, files, logs } = world(forge)
  await refreshPrFile(dollar, NOW)
  forge['acme/app'] = null
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(file()?.prs.map(p => p.pr)).toEqual([7, 8, 3])
  expect(file()?.at).toBe('2026-11-17T16:00:00Z')
  expect(file()?.error).toBe('gh exited 1: HTTP 502')
  expect(files.get(prLogPath(STATE))).toBe('2026-11-17T16:01:00Z refresh failed: gh exited 1: HTTP 502\n')
  expect(logs.some(l => l.includes('refresh failed, the file kept: gh exited 1: HTTP 502'))).toBe(true)
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS + 1000)
  expect(calls.length).toBe(2)
})

test('a call the machine slept through marks no failure and says nothing: the next reader calls again', async () => {
  const { dollar, file, files, logs } = world()
  await refreshPrFile(dollar, NOW)
  const run = dollar.process.run
  const real = Date
  let clock = NOW + PR_FILE_INTERVAL_MS
  // Started in a DarkWake, the Mac asleep 2 s later: the bound is seen passed at the next wake.
  dollar.process.run = async (argv, init) => {
    if (argv[0] !== 'gh') return run(argv, init)
    clock += 929_000
    throw new Error('$.process.run(gh) aborted: still running after 15000ms')
  }
  globalThis.Date = class extends real { static override now = () => clock } as DateConstructor
  try {
    await refreshPrFile(dollar, clock)
  } finally {
    globalThis.Date = real
  }
  expect(file()?.error).toBe(undefined)
  expect(files.has(prLogPath(STATE))).toBe(false)
  expect(logs).toEqual([])
  expect(isFresh(file(), clock)).toBe(false)
})

test('a call that never started leaves no try: the next reader calls at once', async () => {
  const { dollar, calls, file } = world()
  const run = dollar.process.run
  // This session cannot start the call; the next one can.
  dollar.process.run = async (argv, init) => {
    if (argv[0] === 'gh') throw new Error('ENOENT: no such file or directory, posix_spawn \'gh\'')
    return run(argv, init)
  }
  await refreshPrFile(dollar, NOW)
  dollar.process.run = run
  await refreshPrFile(dollar, NOW + 1000)
  expect(calls.length).toBe(1)
  expect(file()?.at).toBe('2026-11-17T16:00:01Z')
})

test('a lock another session holds is its refresh: this one makes no call and logs nothing', async () => {
  const { dollar, calls, files, logs } = world()
  files.set(`${prFilePath(STATE)}.lock`, '1\n')
  await refreshPrFile(dollar, NOW)
  expect(calls).toEqual([])
  expect(logs).toEqual([])
})

test('a machine whose records name no pull request asks the forge nothing', async () => {
  const { dollar, calls, file, files } = world()
  files.delete(RECORD)
  files.delete(LIB_RECORD)
  await refreshPrFile(dollar, NOW)
  expect(calls).toEqual([])
  expect(file()?.repos).toEqual([])
})

test('a query the forge resolves in part is read for the rest: the repository it cannot resolve unread, its errors said once on the log', async () => {
  const forge: Record<string, string | null | undefined> = { 'acme/app': JSON.stringify([{ number: 7 }]), 'acme/lib': undefined }
  const { dollar, file, files } = world(forge as Record<string, string | null>)
  // world maps a missing answer to null; this one answers the unresolved repository as the forge does.
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => prQueryRun(argv, repo => forge[repo], { 'acme/app': { 8: 'CLOSED' } }) ?? run(argv, init)
  await refreshPrFile(dollar, NOW)
  expect(file()?.repos).toEqual(['acme/app'])
  expect(file()?.unread).toEqual(['acme/lib'])
  expect(file()?.error).toBe(undefined)
  expect(file()?.prs.map(p => [p.pr, p.state])).toEqual([[7, 'OPEN'], [8, 'CLOSED']])
  expect(files.get(prLogPath(STATE))).toBe("2026-11-17T16:00:00Z read in part: gh exited 1: gh: Could not resolve to a Repository with the name 'acme/lib'.\n")
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(files.get(prLogPath(STATE))?.split('\n').filter(Boolean).length).toBe(1)
})

test('a pull request seen ended is stamped when first seen so, kept a week in the repositories read, then dropped', () => {
  const at = '2026-11-17T16:00:00Z'
  const before: PrFile = { v: 1, at, tried: at, viewer: 'me', repos: ['acme/app', 'acme/lib'], unread: [], prs: [
    pr(3, 'MERGED', { ended: '2026-11-15T00:00:00Z' }), pr(4, 'CLOSED', { ended: '2026-11-01T00:00:00Z' }), pr(6, 'MERGED', { repo: 'acme/lib', ended: '2026-11-15T00:00:00Z' }), pr(7, 'OPEN'),
  ] }
  const next = withEnded(before, [pr(7, 'MERGED'), pr(8, 'OPEN')], ['acme/app'], NOW, 'T')
  expect(next.map(p => [p.repo, p.pr, p.state, p.ended])).toEqual([
    ['acme/app', 7, 'MERGED', 'T'], ['acme/app', 8, 'OPEN', undefined], ['acme/app', 3, 'MERGED', '2026-11-15T00:00:00Z'],
  ])
  expect(withEnded(undefined, [pr(3, 'CLOSED')], ['acme/app'], NOW, 'T')[0]?.ended).toBe('T')
  expect(ENDED_KEPT_MS).toBe(7 * 24 * 3600 * 1000)
})

test('the repositories the checkouts want are read beside the records\', each wanted a week after it was last asked', async () => {
  const { dollar, files } = world()
  files.set(prWantedPath(STATE), withWanted('acme/old 2026-11-01T00:00:00.000Z\nacme/app 2026-11-17T00:00:00.000Z\n', ['acme/web'], NOW))
  expect(wantedRepos(files.get(prWantedPath(STATE)) ?? '', NOW)).toEqual(['acme/app', 'acme/web'])
  expect([...await reposToRead(dollar, STATE, NOW)]).toEqual([['acme/app', [7, 8]], ['acme/lib', [3]], ['acme/web', []]])
  expect(wantedRepos('not a repo 2026-11-17T00:00:00Z\nacme/x never\n', NOW)).toEqual([])
})

test('a repository named only by a record\'s pull request line is read, with no wanted list at all', async () => {
  const { dollar, files, calls } = world()
  expect(files.has(prWantedPath(STATE))).toBe(false)
  expect([...await reposToRead(dollar, STATE, NOW)]).toEqual([['acme/app', [7, 8]], ['acme/lib', [3]]])
  await refreshPrFile(dollar, NOW)
  expect(calls.length).toBe(1)
  const query = calls[0]?.at(-1) ?? ''
  expect(query).toContain('repository(owner:"acme",name:"lib")')
  expect(query).toContain('n3:pullRequest(number:3)')
})

test('a GitHub origin names its repository in every form; the file answers for a repository only when its reading is current', () => {
  for (const url of ['https://github.com/acme/app.git', 'git@github.com:acme/app.git', 'ssh://git@github.com/acme/app', 'https://user@github.com/acme/app/']) expect(repoOfOrigin(url)).toBe('acme/app')
  expect(repoOfOrigin('https://gitlab.com/acme/app.git')).toBe(undefined)
  const at = '2026-11-17T16:00:00Z'
  const file: PrFile = { v: 1, at, tried: at, viewer: 'me', repos: ['acme/app'], unread: [], prs: [pr(7, 'OPEN'), pr(1, 'OPEN', { repo: 'acme/lib' })] }
  expect(prsOfRepo(file, 'acme/app', NOW)?.map(p => p.pr)).toEqual([7])
  expect(prsOfRepo(file, 'acme/lib', NOW)).toBe(undefined)
  expect(prsOfRepo({ ...file, error: 'down' }, 'acme/app', NOW)).toBe(undefined)
  expect(prsOfRepo(undefined, 'acme/app', NOW)).toBe(undefined)
  // A reading older than READING_KEPT_MS, or none yet (the try written before the first call), is no current one.
  expect(prsOfRepo(file, 'acme/app', NOW + READING_KEPT_MS)?.length).toBe(1)
  expect(prsOfRepo(file, 'acme/app', NOW + READING_KEPT_MS + 1)).toBe(undefined)
  expect(prsOfRepo({ ...file, at: null }, 'acme/app', NOW)).toBe(undefined)
})

test('the forge call starts at the root: a session whose directory was removed reads the file all the same', async () => {
  const { dollar, file } = world()
  const run = dollar.process.run
  // The host's default is the session's directory, where no child starts once it is removed.
  dollar.process.run = async (argv, init) => {
    if (argv[0] === 'gh' && init?.cwd !== '/') throw new Error('ENOENT: no such file or directory, posix_spawn \'gh\'')
    return run(argv, init)
  }
  await refreshPrFile(dollar, NOW)
  expect(file()?.error).toBe(undefined)
  expect(file()?.at).toBe('2026-11-17T16:00:00Z')
})

test('a file that cannot be written after the call still holds its try: a reader within the interval makes no second call', async () => {
  const { dollar, calls, file } = world()
  const run = dollar.process.run
  // The file written after the call does not land.
  dollar.process.run = async (argv, init) => {
    if (argv[0] === 'mv' && argv[3] === prFilePath(STATE) && calls.length > 0) return { exitCode: 1, stdout: '', stderr: 'disk full' }
    return run(argv, init)
  }
  await refreshPrFile(dollar, NOW)
  expect(calls.length).toBe(1)
  expect(file()?.tried).toBe('2026-11-17T16:00:00Z')
  await refreshPrFile(dollar, NOW + 1000)
  expect(calls.length).toBe(1)
})

test('a file that cannot be written makes no call, and says so on the log', async () => {
  const { dollar, calls, logs } = world()
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => (argv[0] === 'mv' && argv[3] === prFilePath(STATE) ? { exitCode: 1, stdout: '', stderr: 'read-only' } : run(argv, init))
  await refreshPrFile(dollar, NOW)
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(calls).toEqual([])
  expect(logs.filter(l => l.includes('refresh failed') && l.includes('read-only')).length).toBe(2)
})

test('no pull request is said gone from an open list that ran past its page', async () => {
  const forge: Record<string, string | null> = { 'acme/app': JSON.stringify([{ number: 7 }, { number: 9 }]), 'acme/lib': '[]' }
  const { dollar, calls, files, file } = world(forge)
  await refreshPrFile(dollar, NOW)
  // The page now runs past 50: #9 is beyond it, not gone.
  forge['acme/app'] = JSON.stringify([{ number: 7 }])
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => {
    const ran = await run(argv, init)
    return argv[0] === 'gh' ? { ...ran, stdout: String(ran.stdout).replace('"pageInfo":{"hasNextPage":false}', '"pageInfo":{"hasNextPage":true}') } : ran
  }
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(calls.length).toBe(2)
  expect(files.get(prLogPath(STATE))).toBe('2026-11-17T16:01:00Z acme/app open past 100: the rest unread\n')
  expect([file()?.repos, file()?.unread]).toEqual([['acme/lib'], ['acme/app']])
})

test('two sessions refreshing at once make one forge call: the lock holds the second off', async () => {
  const { dollar, calls, file } = world()
  await Promise.all([refreshPrFile(dollar, NOW), refreshPrFile(dollar, NOW)])
  expect(calls.length).toBe(1)
  expect(file()?.repos).toEqual(['acme/app', 'acme/lib'])
})

test('a refresh another session made between the read and the lock counts: read again under the lock, no call', async () => {
  const { dollar, calls, files } = world()
  const run = dollar.process.run
  // The other session's refresh lands just before this one takes the lock.
  dollar.process.run = async (argv, init) => {
    if (lockRun(argv, new Map()) !== null) files.set(prFilePath(STATE), `${JSON.stringify({ v: 1, at: 'x', tried: '2026-11-17T16:00:00Z', prs: [] })}\n`)
    return run(argv, init)
  }
  await refreshPrFile(dollar, NOW + 1000)
  expect(calls).toEqual([])
})

test('a file read before whose next write fails after the call keeps its pull requests and its new try: no second call within the interval', async () => {
  const { dollar, calls, file } = world()
  await refreshPrFile(dollar, NOW)
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => {
    if (argv[0] === 'mv' && argv[3] === prFilePath(STATE) && calls.length > 1) return { exitCode: 1, stdout: '', stderr: 'disk full' }
    return run(argv, init)
  }
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(calls.length).toBe(2)
  expect(file()?.tried).toBe('2026-11-17T16:01:00Z')
  expect(file()?.at).toBe('2026-11-17T16:00:00Z')
  expect(file()?.prs.length).toBeGreaterThan(0)
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS + 1000)
  expect(calls.length).toBe(2)
})

// An open request of the operator whose row, added to the app record, names `prs`.
function asks(files: Map<string, string>, ...prs: string[]): void {
  files.set(`${STATE}/todo/Orch: app.jsonl`, `${JSON.stringify({ v: 1, id: 1, opened: '2026-11-01T00:00:00Z', label: 'a request', state: 'open', verdict: '', words: 'a request', said_at: '2026-11-01T00:00:00Z', from: 'Orch: app', rows: [2] })}\n`)
  files.set(`${RECORD}.owner`, 'Orch: app\n')
  files.set(RECORD, `${files.get(RECORD) ?? ''}${JSON.stringify({ id: 2, state: 'open', label: 'asked', opened: '2026-11-01T00:00:00Z', prs: prs.map(pr => ({ pr })) })}\n`)
}
// The numbers the last query asked, in order.
const asked = (calls: string[][]): number[] => [...(calls.at(-1)?.at(-1) ?? '').matchAll(/\bn(\d+):pullRequest/g)].map(found => Number(found[1])).sort((a, b) => a - b)
const held = (file: PrFile | undefined, repo: string) => file?.prs.filter(p => p.repo === repo).map(p => [p.pr, p.state])

test('a pull request merged long ago that an open request names stays in the file and is not read again', async () => {
  const { dollar, files, calls, file } = world()
  asks(files, 'acme/old#20', 'acme/app#21')
  const ended = new Date(NOW - ENDED_KEPT_MS - 3 * 24 * 60 * 60 * 1000).toISOString()
  const merged = (repo: string, pr: number) => ({ repo, pr, state: 'MERGED', draft: false, head: 'h', sha: 's', author: 'me', createdAt: ended, labels: [], mergeable: null, fork: null, ended })
  files.set(prFilePath(STATE), JSON.stringify({ v: 1, at: null, tried: ended, viewer: 'me', repos: ['acme/app', 'acme/old'], unread: [], prs: [merged('acme/old', 20), merged('acme/app', 21)] }))
  await refreshPrFile(dollar, NOW)
  expect(asked(calls)).toEqual([3, 7, 8])
  expect(calls.at(-1)?.at(-1)).not.toContain('name:"old"')
  expect(held(file(), 'acme/old')).toEqual([[20, 'MERGED']])
  expect(file()?.prs.find(p => p.repo === 'acme/app' && p.pr === 21)?.ended).toBe(ended)
})

test('one absent from the file is read once, then no more', async () => {
  const { dollar, files, calls, file } = world()
  // No ledger line and no wanted list: the open request alone names a pull request.
  files.set(RECORD, '')
  files.set(LIB_RECORD, '')
  asks(files, 'acme/app#20')
  await refreshPrFile(dollar, NOW)
  expect(asked(calls)).toEqual([20])
  for (const later of [PR_FILE_INTERVAL_MS, ENDED_KEPT_MS * 2]) await refreshPrFile(dollar, NOW + later)
  expect(calls.length).toBe(1)
  expect(held(file(), 'acme/app')).toContainEqual([20, 'MERGED'])
})

test('a number or a repository the forge says does not exist is not asked again within the hour', async () => {
  const { dollar, files, calls, file } = world()
  asks(files, 'acme/app#99', 'acme/gone#1')
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => {
    const answer = prQueryRun(argv, repo => (repo === 'acme/gone' ? undefined : '[]'), { 'acme/app': { 99: 'MISSING' } }, ['acme/gone'])
    if (answer !== null) calls.push([...argv])
    return answer ?? run(argv, init)
  }
  await refreshPrFile(dollar, NOW)
  expect(asked(calls)).toEqual([1, 3, 7, 8, 99])
  await refreshPrFile(dollar, NOW + PR_FILE_INTERVAL_MS)
  expect(asked(calls)).toEqual([3, 7, 8])
  expect(calls.at(-1)?.at(-1)).not.toContain('name:"gone"')
  expect(file()?.prs.find(p => p.repo === 'acme/app' && p.pr === 99)?.state).toBe('CLOSED')
  expect(held(file(), 'acme/gone')).toEqual([[1, 'CLOSED']])
})

test('a repository still not found a day after its first « not found » is never asked again, its pull requests held closed', async () => {
  const { dollar, files, calls, file } = world()
  asks(files, 'acme/gone#1')
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => {
    const answer = prQueryRun(argv, repo => (repo === 'acme/gone' ? undefined : '[]'), {}, ['acme/gone'])
    if (answer !== null) calls.push([...argv])
    return answer ?? run(argv, init)
  }
  for (const later of [0, HOUR, 24 * HOUR + HOUR, 24 * HOUR + 2 * HOUR]) await refreshPrFile(dollar, NOW + later)
  expect(calls.map(argv => argv.at(-1)?.includes('name:"gone"'))).toEqual([true, true, true, false])
  expect(held(file(), 'acme/gone')).toEqual([[1, 'CLOSED']])
})

// An open request alone names acme/priv#5, which the forge answers as `answers.now` says; `at` refreshes that long after NOW and reads its state in the file.
function priv() {
  const { dollar, files, file } = world()
  files.set(RECORD, '')
  files.set(LIB_RECORD, '')
  asks(files, 'acme/priv#5')
  const answers: { now: 'OPEN' | 'CLOSED' | 'NOT_FOUND' } = { now: 'OPEN' }
  const run = dollar.process.run
  dollar.process.run = async (argv, init) => prQueryRun(argv, () => (answers.now === 'NOT_FOUND' ? undefined : answers.now === 'OPEN' ? '[{"number":5}]' : '[]'), { 'acme/priv': { 5: 'CLOSED' } }, ['acme/priv']) ?? run(argv, init)
  const at = async (later: number) => {
    await refreshPrFile(dollar, NOW + later)
    return file()?.prs.find(p => p.pr === 5)?.state
  }
  return { answers, at }
}
const HOUR = 60 * 60 * 1000

test('an open one answered NOT_FOUND once is held closed until the next hour, then read open again', async () => {
  const { answers, at } = priv()
  const seen = [await at(0)]
  answers.now = 'NOT_FOUND'
  seen.push(await at(PR_FILE_INTERVAL_MS))
  answers.now = 'OPEN'
  for (const later of [2 * PR_FILE_INTERVAL_MS, 3 * PR_FILE_INTERVAL_MS, HOUR - PR_FILE_INTERVAL_MS, HOUR]) seen.push(await at(later))
  expect(seen).toEqual(['OPEN', 'CLOSED', 'CLOSED', 'CLOSED', 'CLOSED', 'OPEN'])
})

test('a closed one reopened is seen again at the next hour', async () => {
  const { answers, at } = priv()
  answers.now = 'CLOSED'
  const seen = [await at(0)]
  answers.now = 'OPEN'
  seen.push(await at(PR_FILE_INTERVAL_MS), await at(HOUR))
  expect(seen).toEqual(['CLOSED', 'CLOSED', 'OPEN'])
})
