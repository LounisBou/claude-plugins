import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestOn } from 'claude-code/testing'
import { LOTS_TOOL } from './lots.ts'
import { carrierIn, ago, forAgents, hasRoom, homeOf, lotText, lotsGiven, nextLot, nextLots, parseLot, sharing, SILENT_MS, standings, type Lot, type Pull, type Seen } from './lots-core.ts'
import { fieldsOf, listOf } from '../core/host.ts'

const NOW = Date.parse('2027-01-02T09:00:00Z')
const at = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString()

const lot = (name: string, more: Partial<Lot> = {}): Lot => ({
  name, title: `Lot ${name}`, files: [], after: [], branch: `feat/${name}`, on: '', done: 'its test passes', by: '', at: '', added: at(600), brief: 'Do it.', ...more,
})
const pull = (more: Partial<Pull> = {}): Pull => ({ number: 7, state: 'OPEN', isDraft: false, checks: 'SUCCESS', merge: 'CLEAN', isConflicting: false, at: at(5), ...more })
const placeOf = (one: Lot, seen: Seen, others: readonly Lot[] = []) => standings([one, ...others], { [one.name]: seen }, NOW).find(other => other.lot.name === one.name)!

// The forge in memory: the list's branch, and what it says of each lot's branch and pull request.
type Forge = { head: number | null; files: Record<string, string>; pulls: Record<string, unknown>; branches: Record<string, string>; intrude?: () => void; messages: string[]; refusal?: string; visibility: string; settings: string | null; written: string[]; agents: { type: string; status: string }[]; spawned: { subagentType: string; prompt: string }[]; noLaunch?: string; uptime: string; pass: (ms?: number) => Promise<unknown> }

async function world(on: TestOn, forge: Partial<Forge> = {}, self = 'Lead') {
  const state: Forge = { head: 1, files: {}, pulls: {}, branches: {}, messages: [], visibility: 'PRIVATE', settings: null, written: [], agents: [], spawned: [], uptime: '14\n 9:00  up 1 day, load averages: 3,10 3,00 2,90\n', pass: async () => undefined, ...forge }
  const clock = mock.clock(on, { now: NOW })
  const ok = (body: unknown, exitCode = 0) => ({ value: { exitCode, stdout: typeof body === 'string' ? body : JSON.stringify(body), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  state.pass = (ms = 3_000) => clock.advance(ms)
  on('session.start', () => ({ cwd: '/work' }))
  on('tool.call', { tool: 'Bash' }, () => ({ result: 'ran' }))
  const agents = on as unknown as (event: string, hook: (_$: unknown, e: { subagent_type: string; prompt: string }) => unknown) => void
  agents('agent.list', () => ({ value: state.agents.map((one, i) => ({ id: `agent-${i}`, ...one })) }))
  agents('agent.spawn', (_$, e) => {
    if (state.noLaunch) return { deny: state.noLaunch }
    state.spawned.push({ subagentType: e.subagent_type, prompt: e.prompt })
    state.agents.push({ type: e.subagent_type, status: 'running' })
    return { model: 'm', agentId: `agent-${state.agents.length - 1}` }
  })
  on('tool.register', () => ({ value: undefined }))
  on('tool.check', () => ({ decision: 'allow' }))
  on('command.register', () => ({ value: undefined }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('env.get', (_$, e) => ({ value: ({ HOME: '/home/op' } as Record<string, string>)[e.name] }))
  on('fs.list', () => ({ value: [{ name: '4.json', kind: 'file', size: 1, isLink: false }] }))
  on('fs.read', () => ({ value: JSON.stringify({ sessionId: 'sess-1', name: self }) }))
  on('process.run', (_$, e) => {
    if (e.argv[0] === 'git') return ok('git@github.com:Acme/app.git\n')
    if (e.argv[0] === 'hostname') return ok('Studio\n')
    if (e.argv[0] === 'sh') return ok(state.uptime)
    const body = fieldsOf(JSON.parse(String(e.init?.stdin))) ?? {}
    const path = String(e.argv[2])
    if (path.endsWith('/git/refs')) { state.head = 1; return ok({ ref: 'x' }) }
    if (path !== 'graphql') return ok({ sha: 'abc' })
    const source = String(body['query'])
    if (source.startsWith('mutation')) {
      state.intrude?.()
      if (state.refusal) return ok({ errors: [{ message: state.refusal }] }, 1)
      const input = fieldsOf(fieldsOf(body['variables'])?.['input'])
      if (input?.['expectedHeadOid'] !== `oid-${state.head}`) return ok({ errors: [{ message: `is at oid-${state.head} but expected another` }] }, 1)
      const change = fieldsOf(input?.['fileChanges'])
      state.written.push(String(fieldsOf(input?.['branch'])?.['repositoryNameWithOwner']))
      for (const file of listOf(change?.['deletions'])) delete state.files[String(fieldsOf(file)?.['path'])]
      for (const file of listOf(change?.['additions'])) {
        const bytes = atob(String(fieldsOf(file)?.['contents']))
        state.files[String(fieldsOf(file)?.['path'])] = decodeURIComponent([...bytes].map(one => `%${one.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''))
      }
      state.head = (state.head ?? 0) + 1
      state.messages.push(String(fieldsOf(input?.['message'])?.['headline']))
      return ok({ data: { createCommitOnBranch: { commit: { oid: 'x' } } } })
    }
    if (source.includes('visibility')) {
      const dir = /agents\/lots:([^"]+)"/.exec(source)?.[1] ?? ''
      const isHome = fieldsOf(body['variables'])?.['name'] === 'private'
      const entries = Object.entries(state.files).filter(([file]) => file.slice(0, file.lastIndexOf('/')) === dir).map(([file, text]) => ({ name: file.slice(dir.length + 1), object: { text } }))
      return ok({ data: { repository: { visibility: isHome ? 'PRIVATE' : state.visibility, defaultBranchRef: { name: 'main' }, settings: state.settings === null ? null : { text: state.settings }, ref: state.head === null ? null : { target: { oid: `oid-${state.head}` } }, object: state.head === null ? null : { entries } } } })
    }
    const answer: Record<string, unknown> = {}
    for (const [, index = '', branch = ''] of source.matchAll(/p(\d+):pullRequests\(headRefName:"([^"]+)"/g)) {
      answer[`b${index}`] = state.branches[branch] ? { target: { committedDate: state.branches[branch] } } : null
      answer[`p${index}`] = { nodes: state.pulls[branch] ? [state.pulls[branch]] : [] }
    }
    for (const [, number = ''] of source.matchAll(/c(\d+):issueOrPullRequest/g)) answer[`c${number}`] = Object.values(state.pulls).find(one => fieldsOf(one)?.['number'] === Number(number)) ?? {}
    return ok({ data: { repository: answer } })
  })
  return state
}

const put = (...lots: Lot[]): Record<string, string> => Object.fromEntries(lots.map(one => [`lots/${one.name}.md`, lotText(one)]))

// `again` lets the time pass that a second try waits for.
async function lots($: Engine, input: Record<string, unknown>, again?: Forge): Promise<{ text: string; isError: boolean }> {
  await $.session.start({ cwd: '/work' })
  let isOver = false
  const call = Promise.resolve($.tool.call({ tool: LOTS_TOOL, ...input })).finally(() => { isOver = true })
  for (let turn = 0; again && !isOver && turn < 50; turn++) await again.pass()
  const out = fieldsOf(await call)
  return { text: String(out?.['result'] ?? out?.['deny']), isError: out?.['isError'] === true }
}

test('a lot reads back as it was written, accents and a brief with its own rules included', async () => {
  const one = lot('a', { title: 'Écrire : « à » jour', files: ['src/a', 'src/b.ts'], after: ['z'], on: 'Studio', by: 'Lead (Studio)', at: at(3), brief: 'First.\n\n---\n\nkey: value' })
  expect(parseLot('a', lotText(one))).toEqual(one)
})

test('add refuses a lot with no end, an unknown or circular wait, and a branch another lot has', async () => {
  const errorOf = (given: unknown, held: readonly Lot[] = []) => { const out = lotsGiven(given, held, at(0), 'Studio'); return 'error' in out ? out.error : '' }
  const base = { title: 'T', brief: 'B', done: 'D' }
  expect(errorOf([{ name: 'a', title: 'T', brief: 'B' }])).toContain('"done" is missing')
  expect(errorOf([{ ...base, name: 'a', after: ['gone'] }])).toContain('"gone", which is not in the list')
  expect(errorOf([{ ...base, name: 'a', after: ['b'] }, { ...base, name: 'b', after: ['a'] }])).toContain('waiting on itself')
  expect(errorOf([{ ...base, name: 'a', branch: 'feat/b' }], [lot('b')])).toContain('same branch')
  expect(errorOf([{ ...base, name: 'A b' }])).toContain('is no lot name')
  expect(errorOf([{ ...base, name: 'a' }])).toBe('')
})

test('rewriting a lot keeps who holds it, its place and what is not given', async () => {
  const held = lot('a', { by: 'Mac 2 (Studio)', at: at(9), files: ['src/a'] })
  const out = lotsGiven([{ name: 'a', title: 'Better' }], [held], at(0), 'Studio')
  expect('lots' in out && out.lots[0]).toEqual({ ...held, title: 'Better' })
})

test('where a lot stands is its pull request and its branch', async () => {
  const one = lot('a', { by: 'Lead (Studio)', at: at(30) })
  const standing = (more: Partial<Pull>) => placeOf(one, { branchAt: null, pull: pull(more) }).place
  expect(placeOf(one, { branchAt: null, pull: null }).place).toBe('taken')
  expect(standing({})).toBe('merge')
  expect(standing({ isDraft: true })).toBe('checks')
  expect(standing({ merge: 'BLOCKED', checks: 'PENDING' })).toBe('checks')
  expect(standing({ merge: 'UNSTABLE', checks: 'FAILURE' })).toBe('correct')
  expect(standing({ isConflicting: true, merge: 'DIRTY' })).toBe('correct')
  expect(standing({ state: 'MERGED' })).toBe('merged')
  expect(standing({ state: 'CLOSED' })).toBe('taken')
})

test('a red line left by a replaced run does not hide a pull request the forge calls clean', async () => {
  expect(placeOf(lot('a'), { branchAt: null, pull: pull({ checks: 'FAILURE', merge: 'CLEAN' }) }).place).toBe('merge')
})

test('a lot waits until the one before is merged, or has left the list', async () => {
  const second = lot('b', { after: ['a'] })
  const place = (seen: Record<string, Seen>, others: Lot[]) => standings([second, ...others], seen, NOW).find(one => one.lot.name === 'b')!.place
  expect(place({}, [lot('a')])).toBe('waits')
  expect(place({ a: { branchAt: null, pull: pull({ state: 'MERGED' }) } }, [lot('a')])).toBe('free')
  expect(place({}, [])).toBe('free')
})

test('a held lot is silent only past the limit, and any sign of work ends it', async () => {
  const held = lot('a', { by: 'Lead (Studio)', at: at(600) })
  const limit = SILENT_MS / 60_000
  expect(placeOf(held, { branchAt: at(limit + 1), pull: null }).silentMs).toBe((limit + 1) * 60_000)
  expect(placeOf(held, { branchAt: at(limit - 1), pull: null }).silentMs).toBe(0)
  expect(placeOf(held, { branchAt: null, pull: pull({ isDraft: true, at: at(2) }) }).silentMs).toBe(0)
  expect(placeOf(lot('a'), { branchAt: at(600), pull: null }).silentMs).toBe(0)
  expect(ago(130 * 60_000)).toBe('2 h 10')
})

test('the next lot is work left by everyone, then one apart from the work under way, never one of another machine', async () => {
  const busy = lot('busy', { by: 'Mac 2 (Studio)', at: at(5), files: ['src/a/'] })
  const near = lot('near', { files: ['src/a/x.ts'], added: at(500) })
  const apart = lot('apart', { files: ['src/ab'], added: at(400) })
  const other = lot('other', { on: 'Server', added: at(700) })
  const left = lot('left', { added: at(1) })
  const next = (lots: Lot[], seen: Record<string, Seen> = {}) => nextLot(standings(lots, seen, NOW), 'studio')?.lot.name
  expect(next([busy, near, apart, other])).toBe('apart')
  expect(next([busy, near, other])).toBe('near')
  expect(next([busy, other])).toBe(undefined)
  expect(next([busy, near, apart, left], { left: { branchAt: null, pull: pull({ merge: 'UNSTABLE', checks: 'FAILURE' }) } })).toBe('left')
  expect(sharing(near, standings([busy, near, apart], {}, NOW)).map(one => one.lot.name)).toEqual(['busy'])
})

test('two lots at work at once, the second apart from the first and from the others, and a lot delivered leaves its place', async () => {
  const me = 'Lead (Studio)'
  const one = lot('one', { files: ['src/a'], added: at(500) })
  const near = lot('near', { files: ['src/a/x.ts'], added: at(400) })
  const apart = lot('apart', { files: ['src/b'], added: at(300) })
  const names = (lots: Lot[], count: number, seen: Record<string, Seen> = {}) => nextLots(standings(lots, seen, NOW), 'Studio', me, count).map(other => other.lot.name)
  expect(names([one, near, apart], 2)).toEqual(['one', 'apart'])
  expect(names([one, near, apart], 1)).toEqual(['one'])
  expect(names([one, near], 2)).toEqual(['one'])
  const mine = { ...one, by: me, at: at(20) }
  expect(names([mine, near, apart], 2)).toEqual(['apart'])
  expect(names([mine, near], 2)).toEqual([])
  const delivered = { one: { branchAt: at(5), pull: pull({ isDraft: true, merge: 'DRAFT', checks: 'PENDING' }) } }
  expect(names([mine, lot('c', { files: ['src/c'], added: at(200) }), apart], 2, delivered)).toEqual(['apart', 'c'])
})

test('take hands two lots, one for an agent launched now, and a third that prepares the next when none is left', async ($, on) => {
  const forge = await world(on, { files: put(lot('a'), lot('b', { added: at(500) })) })
  const first = await lots($, { action: 'take' })
  expect(first.text).toContain('a is yours')
  expect(first.text).toContain('b is at work: an agent')
  expect(first.text).toContain('next-lots is at work: an agent')
  expect(first.text).not.toContain('b is yours')
  expect(forge.spawned.map(one => one.subagentType)).toEqual(['implement:coder', 'general-purpose'])
  expect(forge.spawned[0]!.prompt).toContain('Branch: feat/b, from main.')
  expect(forge.spawned[0]!.prompt).toContain('already taken, by Lead (Studio)')
  expect(forge.messages).toEqual(['chore: Lead (Studio) takes a, b, next-lots'])
  const again = await lots($, { action: 'take' })
  expect(again.text).toContain('You already have 2 at work, a and b. For another, call take with count 3.')
  expect(forge.messages.length).toBe(1)
  expect(forge.spawned.length).toBe(2)
})

test('a launch refused leaves the lot with its text, and an agent or another repository launches none', async ($, on) => {
  const forge = await world(on, { files: put(lot('a'), lot('b', { added: at(500) }), lot('c'), lot('d'), lot('e'), lot('f')), noLaunch: 'agents are off' })
  const refused = await lots($, { action: 'take' })
  expect(refused.text).toContain('the launch was refused (agents are off)')
  expect(refused.text).toContain('Branch: feat/c, from main.')
  delete forge.noLaunch
  forge.files = put(lot('a'), lot('b', { added: at(500) }), lot('c'), lot('d'), lot('e'), lot('f'))
  const elsewhere = await lots($, { action: 'take', repo: 'Acme/other' })
  expect(elsewhere.text).toContain('Each other one is an agent\'s')
  expect(forge.spawned).toEqual([])
})

test('a lot named beside one at work goes to an agent, and one already begun stays with whoever names it', async ($, on) => {
  const free = [lot('c'), lot('d'), lot('e')]
  const forge = await world(on, { files: put(lot('a', { by: 'Lead (Studio)', at: at(9) }), lot('b'), ...free), branches: { 'feat/c': at(5) } })
  expect((await lots($, { action: 'take', name: 'b' })).text).toContain('b is at work: an agent')
  expect((await lots($, { action: 'take', name: 'c' })).text).toContain('feat/c already holds work: go on from it.')
  expect((await lots($, { action: 'take', name: 'd', count: 1 })).text).toContain('d is yours')
  expect(forge.spawned.length).toBe(1)
})

// What a command of the main conversation ends with, `minutes` after the last look.
async function command($: Engine, forge: Forge, minutes: number): Promise<string> {
  await forge.pass(minutes * 60_000)
  return JSON.stringify(await $.tool.call({ tool: 'Bash', command: 'ls' }))
}

test('with no agent left at work, the end of a command takes the next free lot and launches one', async ($, on) => {
  const many = ['c', 'd', 'e', 'f', 'g'].map(name => lot(name))
  const forge = await world(on, { files: put(lot('a', { added: at(900) }), lot('b', { added: at(800) }), ...many) })
  await lots($, { action: 'take' })
  expect(await command($, forge, 11)).not.toContain('implement:')
  forge.agents = [{ type: 'implement:coder', status: 'completed' }, { type: 'implement:reviewer', status: 'running' }]
  // b is delivered: its place is free.
  forge.pulls['feat/b'] = { number: 4, state: 'OPEN', isDraft: false, mergeStateStatus: 'CLEAN', updatedAt: at(0), closedAt: null }
  expect(await command($, forge, 5)).not.toContain('implement:')
  expect(await command($, forge, 6)).toContain('c is at work: an agent')
  expect(forge.spawned.length).toBe(2)
})

test('no lot is taken by itself on a loaded machine, by a session alone by choice, or by one with nothing at work', async ($, on) => {
  const all = ['a', 'b', 'c', 'd', 'e'].map(name => lot(name))
  const forge = await world(on, { files: put(...all) })
  await lots($, { action: 'take', count: 1 })
  await command($, forge, 11)
  await lots($, { action: 'take', count: 2 })
  const taken = forge.spawned.length
  forge.agents = []
  forge.pulls['feat/b'] = { number: 4, state: 'OPEN', isDraft: false, mergeStateStatus: 'CLEAN', updatedAt: at(0), closedAt: null }
  forge.uptime = '8\n 9:00 up 1 day, load average: 8.20, 7.00, 6.00\n'
  await command($, forge, 11)
  forge.uptime = ''
  forge.pulls['feat/a'] = forge.pulls['feat/b']
  await command($, forge, 11)
  expect([taken, forge.spawned.length]).toEqual([1, 1])
})

test('the load is read on both systems, and one that cannot be read holds nothing back', async () => {
  expect(hasRoom('14\n 9:00  up 1 day, 3 users, load averages: 13,95 12,00 11,00')).toBe(true)
  expect(hasRoom('14\n 9:00  up 1 day, 3 users, load averages: 14,01 12,00 11,00')).toBe(false)
  expect(hasRoom('8\n 09:00:00 up 9 days, load average: 8.00, 7.00, 6.00')).toBe(false)
  expect(hasRoom('')).toBe(true)
})

test('the session keeps one lot, its agents have the others', async () => {
  const taken = standings([lot('a'), lot('b'), lot('next-lots')], {}, NOW)
  const names = (held: number, count: number) => forAgents(taken, held, count).map(one => one.lot.name)
  expect(names(0, 2)).toEqual(['b', 'next-lots'])
  expect(names(1, 3)).toEqual(['a', 'b', 'next-lots'])
  expect(names(0, 1)).toEqual(['next-lots'])
})

test('the next lots are prepared by one session at a time, whether a lot is taken by name or nothing is found', async ($, on) => {
  const forge = await world(on, { files: put(lot('a'), lot('b', { by: 'Two (Studio)', at: at(9) })) })
  expect((await lots($, { action: 'take', name: 'a' })).text).toContain('next-lots is at work')
  expect((await lots($, { action: 'list' })).text).toContain('No lot is free: Lead (Studio) prepares the next ones.')
  forge.files = put(lot('b', { by: 'Two (Studio)', at: at(9) }), lot('next-lots', { by: 'Two (Studio)', at: at(9) }))
  expect((await lots($, { action: 'take' })).text).toContain('Nothing is free.')
  forge.files = put(lot('b', { by: 'Two (Studio)', at: at(9) }))
  expect((await lots($, { action: 'take' })).text).toContain('next-lots is at work')
})

test('with enough free lots nothing more is handed, and the lot that prepares them ends as soon as they are there', async ($, on) => {
  const forge = await world(on, { files: put(lot('a'), lot('c'), lot('d'), lot('e')) })
  await lots($, { action: 'take' })
  expect(forge.messages).toEqual(['chore: Lead (Studio) takes a, c'])
  forge.files = put(lot('a', { by: 'One (Studio)', at: at(9) }), lot('b', { by: 'Two (Studio)', at: at(9) }), lot('next-lots', { by: 'Two (Studio)', at: at(9) }))
  const one = { title: 'T', brief: 'B', done: 'D' }
  await lots($, { action: 'add', lots: [{ ...one, name: 'f' }] })
  expect(Object.keys(forge.files)).toContain('lots/next-lots.md')
  await lots($, { action: 'add', lots: [{ ...one, name: 'g' }] })
  expect(Object.keys(forge.files)).toEqual(['lots/a.md', 'lots/b.md', 'lots/f.md', 'lots/g.md'])
})

test('a project with no list is given none by a take', async ($, on) => {
  const forge = await world(on, { head: null })
  expect((await lots($, { action: 'take' })).text).toContain('Nothing is free.')
  expect(forge.written).toEqual([])
})

test('count 1 takes one lot and speaks of no agent', async ($, on) => {
  const forge = await world(on, { files: put(lot('a'), lot('b', { added: at(500) })) })
  const { text } = await lots($, { action: 'take', count: 1 })
  expect(text).toContain('a is yours:')
  expect(text).not.toContain('b is yours')
  expect(forge.spawned).toEqual([])
})

test('a repository this machine may not merge in is said as the work starts, and not where it may', async ($, on) => {
  await world(on, { files: put(lot('a')) })
  let listed = 'Acme/other'
  on('tool.call', { tool: 'mcp__github__gh' }, () => ({ result: listed }))
  expect((await lots($, { action: 'take' })).text).toContain('a merge in Acme/app is the operator\'s')
  listed = 'Acme/other\nacme/App'
  expect((await lots($, { action: 'take' })).text).not.toContain('a merge in')
})

test('fewer free lots than sessions at work is said before the list is empty', async ($, on) => {
  await world(on, { files: put(lot('a', { by: 'One (Studio)', at: at(9) }), lot('b', { by: 'Two (Studio)', at: at(9) }), lot('c')) })
  expect((await lots($, { action: 'list' })).text).toContain('1 free for 2 sessions at work')
})

test('take gives the brief, writes the taker, and the merged lots leave', async ($, on) => {
  const forge = await world(on, {
    files: put(lot('old', { added: at(900) }), lot('a', { brief: 'Read é.' })),
    pulls: { 'feat/old': { number: 3, state: 'MERGED', closedAt: at(10), updatedAt: at(10) } },
  })
  const out = await lots($, { action: 'take' })
  expect(out.text).toContain('a is yours: Lot a')
  expect(out.text).toContain('Branch: feat/a, from main.')
  expect(out.text).toContain('Read é.')
  expect(Object.keys(forge.files)).toEqual(['lots/a.md', 'lots/next-lots.md'])
  expect(parseLot('a', forge.files['lots/a.md']!)).toEqual(lot('a', { brief: 'Read é.', by: 'Lead (Studio)', at: at(0) }))
})

test('the closing words name the pull request that carries a closed one, whatever their form, and nothing else does', () => {
  const said = (body: string, ago = 10): number | undefined => carrierIn('Acme/app', 7, at(10), { body, at: at(ago) })
  expect(said('Carried by #12, with #9, in one run.')).toBe(12)
  expect(said('Joined to Acme/app#12, for one run of the checks.')).toBe(12)
  expect(said('Merged as app#12: the same content in one commit.')).toBe(12)
  expect(said('#7 is replaced by #12')).toBe(12)
  for (const none of ['No longer needed.', 'See other/app#12', 'See api#12', '']) expect(said(none)).toBe(undefined)
  expect(said('Based on #12', 90)).toBe(undefined)
  expect(carrierIn('Acme/app', 7, at(10), null)).toBe(undefined)
})

test('a lot closed for a pull request that carries it stands where that one does, through as many as were opened', async ($, on) => {
  const closed = (number: number, by: string) => ({ number, state: 'CLOSED', closedAt: at(200), updatedAt: at(200), comments: { nodes: [{ body: by, createdAt: at(200) }] } })
  const forge = await world(on, {
    files: put(lot('a', { by: 'Mac 2 (Studio)', at: at(400), added: at(900) }), lot('b', { by: 'Mac 2 (Studio)', at: at(400), added: at(900) }), lot('after-a', { after: ['a'] })),
    pulls: {
      'feat/a': closed(3, 'Carried by #5, with the other lots.'), 'feat/b': closed(4, 'Left aside, see #404.'), 'feat/two': closed(5, 'Replaced by #6.'),
      'feat/two-again': { number: 6, state: 'OPEN', isDraft: false, mergeStateStatus: 'BLOCKED', headRefName: 'feat/two-again', updatedAt: at(2) },
    },
  })
  const list = (await lots($, { action: 'list' })).text
  expect(list).toContain('- a: Lot a | app#6 | its checks are not all green yet | Mac 2 (Studio) | last sign 2 min ago')
  expect(list).toContain('- b: Lot b | Mac 2 (Studio) | SILENT for')
  expect((await lots($, { action: 'take', name: 'after-a' })).text).toContain('Branch: feat/after-a, from feat/two-again.')
  forge.pulls['feat/two-again'] = { number: 6, state: 'MERGED', closedAt: at(1), updatedAt: at(1) }
  await lots($, { action: 'back', name: 'after-a', text: 'later' })
  expect(Object.keys(forge.files)).not.toContain('lots/a.md')
  expect(Object.keys(forge.files)).toContain('lots/b.md')
})

test('a lot another session took in between is not taken twice: the next one is', async ($, on) => {
  const forge = await world(on, { files: put(lot('a'), lot('b', { added: at(500) })) })
  let isFirst = true
  forge.intrude = () => {
    if (!isFirst) return
    isFirst = false
    forge.files = { ...forge.files, ...put(lot('a', { by: 'Mac 2 (Studio)', at: at(0) })) }
    forge.head = 2
  }
  expect((await lots($, { action: 'take' }, forge)).text).toContain('b is yours')
  expect(parseLot('a', forge.files['lots/a.md']!).by).toBe('Mac 2 (Studio)')
})

test('a lot held by another is refused by name, and its own holder reads it again', async ($, on) => {
  const forge = await world(on, { files: put(lot('a', { by: 'Mac 2 (Studio)', at: at(1) }), lot('b', { by: 'Lead (Studio)', at: at(1) })) })
  const refused = await lots($, { action: 'take', name: 'a' })
  expect(refused.isError).toBe(true)
  expect(refused.text).toContain('a is held by Mac 2 (Studio)')
  expect((await lots($, { action: 'take', name: 'b' })).text).toContain('b is yours')
  expect(forge.messages).toEqual([])
})

test('a refusal of the forge is told, and not tried again as if the list had moved', async ($, on) => {
  await world(on, { files: put(lot('a')), refusal: 'Resource not accessible' })
  const out = await lots($, { action: 'take' })
  expect(out.isError).toBe(true)
  expect(out.text).toContain('Resource not accessible')
})

test('the first add opens the list', async ($, on) => {
  const forge = await world(on, { head: null })
  const out = await lots($, { action: 'add', lots: [{ name: 'a', title: 'T', brief: 'B', done: 'D', on: 'here' }] }, forge)
  expect(out.text).toContain('FREE, TO TAKE (1)\n- a: T | on Studio')
  expect(Object.keys(forge.files)).toEqual(['lots/a.md'])
})

test('nothing is written in a public repository unless the caller says it may be read by all', async ($, on) => {
  const forge = await world(on, { visibility: 'PUBLIC' })
  const given = [{ name: 'a', title: 'T', brief: 'B', done: 'D' }]
  const refused = await lots($, { action: 'add', lots: given })
  expect(refused.isError).toBe(true)
  expect(refused.text).toContain('Acme/app is public: everyone would read these lots')
  expect(forge.written).toEqual([])
  expect((await lots($, { action: 'add', lots: given, public: true })).text).toContain('FREE, TO TAKE (1)')
})

test('a project that names a private home keeps its lots there, and its pull requests stay its own', async ($, on) => {
  const forge = await world(on, { visibility: 'PUBLIC', settings: '{"lots":"Acme/private"}', files: put(lot('elsewhere')), pulls: { 'feat/a': { number: 8, state: 'OPEN', mergeStateStatus: 'CLEAN', updatedAt: at(4) } } })
  const out = await lots($, { action: 'add', lots: [{ name: 'a', title: 'T', brief: 'B', done: 'D' }] })
  expect(Object.keys(forge.files)).toEqual(['lots/elsewhere.md', 'lots/app/a.md'])
  expect(forge.written).toEqual(['Acme/private'])
  expect(out.text).not.toContain('elsewhere')
  expect((await lots($, { action: 'list' })).text).toContain('a: T | app#8')
})

test('a home that cannot be read as a repository is an error, never a silent return to the public one', async () => {
  expect(homeOf('{"artifacts":"local"}')).toBe('')
  expect(homeOf('{"lots":"Acme/private"}')).toBe('Acme/private')
  expect(() => homeOf('{"lots":"private"}')).toThrow('owner/name')
})

test('list says what is finished, what fails, what is silent and that nothing is free', async ($, on) => {
  const open = (number: number, more: Record<string, unknown>) => ({ number, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', updatedAt: at(12), commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] }, ...more })
  const by = 'Mac 2 (Studio)'
  await world(on, {
    files: put(lot('a', { by, at: at(60) }), lot('b', { by, at: at(60) }), lot('c', { by, at: at(200) })),
    pulls: { 'feat/a': open(4, {}), 'feat/b': open(5, { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' }) },
  })
  const { text } = await lots($, { action: 'list' })
  expect(text).toContain('FINISHED, TO MERGE (1)\n- a: Lot a | app#4 | Mac 2 (Studio) | green, its last change 12 min ago')
  expect(text).toContain('TO CORRECT (1)\n- b: Lot b | app#5 | conflicts with its base')
  expect(text).toContain('- c: Lot c | Mac 2 (Studio) | SILENT for 3 h 20')
  expect(text).toContain('No lot is free')
})

test('back frees a lot with its reason, done closes one with its result, and each asks for it', async ($, on) => {
  const forge = await world(on, { files: put(lot('a', { by: 'Mac 2 (Studio)', at: at(300) }), lot('b')) })
  expect((await lots($, { action: 'back', name: 'a' })).isError).toBe(true)
  expect((await lots($, { action: 'back', name: 'a', text: 'its session ended' })).text).toContain('FREE, TO TAKE (2)')
  await lots($, { action: 'done', name: 'b', text: 'nothing to change' })
  expect(Object.keys(forge.files)).toEqual(['lots/a.md'])
  expect(forge.messages).toEqual(['chore: a is free again: its session ended', 'docs: b is done: nothing to change'])
})
