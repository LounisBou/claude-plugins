// hooks/tests/settle.test.ts
// The `settle` tool over a faked $: a call validated, then the one closure of a round question —
// an object `ask` stored, closed by its asker or by the coordinator, its answer sent to its asker at
// once when another session settles it, his answer journaled, the work its answer asks recorded as a
// to-do of the asker; and the relay's entry closed by its own sender as the answered tool closed it.
import { expect, test } from 'claude-code/testing'
import { answerAskedFromPane, askTurnStarted, callAsk, settle, registerSettle } from '../question.ts'
import { parseSettle, planAsked, planClaimed, planPane, planWithdrawal, type SettleRequest } from '../settle.ts'
import { todoPath } from '../todo-format.ts'
import { waitKey, writeDeck } from '../supervision.ts'
import { entryFingerprint, type RoundEntry } from '../round.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { parseRoundQuestion } from '../../core/round-question.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import { fieldsOf, type Host, type Noun, type ToolSpec } from '../../core/host.ts'

type World = Host<Noun>
// What the settle tool answers: its text, and whether it is an error.
type Out = { readonly result: string; readonly isError?: boolean }

const HOME = '/tmp/settle-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const ROUND = `${MODULE}/round`
const SESSIONS = `${MODULE}/store/sessions`
const NOW = new Date('2026-11-14T15:00:00Z')
const ASKER = 'Orch: acme [a1b2c3]'
const COORD = 'Coord: general'

const row = (role: string, name: string) =>
  JSON.stringify({ role, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() })

const QUESTION = {
  subject: 'merge order of acme/app#1', context: 'Two pull requests touch one file.', question: 'Which one merges first?',
  choice_a: 'acme/app#1 first', choice_b: 'acme/app#2 first', recommended: 'A', why: 'no rebase', blocks: 'acme/app#1',
}

// One machine: the asker (s-ask) and the coordinator (s-coord) share the files; `as` picks whose $ it is.
function machine(options: { refuse?: string; drop?: string } = {}) {
  const files = new Map<string, string>([[`${SESSIONS}/s-ask`, row('orchestrator', ASKER)], [`${SESSIONS}/s-coord`, row('coordinator', COORD)]])
  const sent: { to: unknown; text: string }[] = []
  // The prompts submitted to each session's own turn, by its session.
  const submitted: { session: string; text: string }[] = []
  const as = (session: string): World => hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: {
      id: async () => session,
      send: async (args: { to: unknown; text: string }) => {
        sent.push(args)
        return options.refuse ? { isDelivered: false, reason: options.refuse } : { isDelivered: true }
      },
    },
    clock: { sleep: async () => undefined },
    ui: { log: () => undefined, invalidate: () => undefined },
    prompt: {
      submit: async (input: { text: string }) => {
        submitted.push({ session, text: input.text })
        return options.drop ? { drop: options.drop } : undefined
      },
    },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: 1, mtimeMs: NOW.getTime() } },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        if (logLineOf(argv) !== null) return { exitCode: 0, stdout: '', stderr: '' }
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        if (argv[0] === 'hostname') return { exitCode: 0, stdout: 'box-1.local\n', stderr: '' }
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!) }
        if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { files, sent, submitted, asker: as('s-ask'), coordinator: as('s-coord'), as }
}

// A question the asker asked with `ask`, its id. Each asks its own, so that none is answered from
// the record of one settled before it (question.ts recordedAsked).
let askedCount = 0
async function asked(m: ReturnType<typeof machine>, extra: Record<string, unknown> = {}): Promise<string> {
  askTurnStarted()
  askedCount += 1
  const answer = await callAsk(m.asker, { ...QUESTION, context: `${QUESTION.context} (${askedCount})`, ...extra }, NOW)
  return /Asked as (\S+?):/.exec(answer.result)![1]!
}

const entryOf = (m: ReturnType<typeof machine>, id: string) => JSON.parse(m.files.get(`${ROUND}/${id}.json`)!)
const request = (id: string, over: Partial<SettleRequest> = {}): SettleRequest => ({ id, outcome: 'answered-here', text: 'A', author: null, work: null, ...over })
const AT = new Date('2026-11-14T15:05:00Z')

// --- the call ------------------------------------------------------------------------------------

test('a call names its entry, its outcome and what that outcome needs; anything else is refused', () => {
  expect(parseSettle({ id: 'q-1', outcome: 'answered-here', answer: ' A ' })).toEqual({ request: request('q-1') })
  expect(parseSettle({ id: 'q-1', outcome: 'withdrawn', reason: 'merged' })).toEqual({ request: request('q-1', { outcome: 'withdrawn', text: 'merged' }) })
  expect(parseSettle({ id: 'q-1', outcome: 'answered-by-message', answer: 'B', author: 'Coord: x' })).toEqual({ request: request('q-1', { outcome: 'answered-by-message', text: 'B', author: 'Coord: x' }) })
  expect(parseSettle({ id: 'q-1', outcome: 'answered-here', answer: 'B, and port it', work: 'port the fix to next' })).toEqual({ request: request('q-1', { text: 'B, and port it', work: 'port the fix to next' }) })
  for (const [input, refusal] of [
    [{ outcome: 'answered-here', answer: 'A' }, /id is the id/],
    // A settle with no id is no settle, whatever consent fields it carries.
    [{ consent_kind: 'auto-merge', consent_repo: 'acme/app', outcome: 'answered-here', answer: "Accorder l'auto-merge sur acme/app" }, /id is the id/],
    [{ id: '../x', outcome: 'answered-here', answer: 'A' }, /id is the id/],
    [{ id: 'q-1', outcome: 'closed', answer: 'A' }, /outcome is one of/],
    [{ id: 'q-1', outcome: 'answered-here' }, /answer is his answer/],
    [{ id: 'q-1', outcome: 'withdrawn', answer: 'A' }, /reason says why/],
    [{ id: 'q-1', outcome: 'answered-by-message', answer: 'A' }, /author is the session/],
    [{ id: 'q-1', outcome: 'withdrawn', reason: 'moot', work: 'x' }, /asks no work/],
    [{ id: 'q-1', outcome: 'answered-here', answer: 'A', work: 3 }, /work is a string/],
  ] as const) {
    const parsed = parseSettle(input as Record<string, unknown>)
    expect('error' in parsed && parsed.error).toMatch(refusal)
  }
})

test('the tool is registered with flat fields, for every main session but an agent, and a subagent\'s call is refused', async () => {
  const m = machine()
  const hooks = capture<World>(registerSettle)
  const registered: ToolSpec[] = []
  m.asker.tool.register = async (spec: ToolSpec) => { registered.push(spec) }
  await hooksOn(hooks, 'session.start').at(-1)!.handler(m.asker, { cwd: '/w' }, async () => undefined)
  expect(registered.map(spec => spec.name)).toEqual(['settle'])
  const settleHook = hooksOn(hooks, 'tool.call').filter(h => h.matcher?.['tool'] === 'mcp__orchestrator__settle').at(-1)!
  const call = async (dollar: World, e: Record<string, unknown>) => await settleHook.handler(dollar, e, async () => undefined) as Out
  expect(Object.keys(fieldsOf(registered[0]?.inputSchema?.['properties']) ?? {}).sort()).toEqual(['agent', 'answer', 'author', 'deadline', 'given_at', 'id', 'outcome', 'reason', 'row', 'tab', 'until', 'waits_on', 'why', 'work'])
  const id = await asked(m)
  expect((await call(m.asker, { id, outcome: 'answered-here', answer: 'A', agentId: 'a-1' })).isError).toBe(true)
  expect((await call(m.asker, { id, outcome: 'answered-here', answer: 'A' })).isError).toBeUndefined()
  expect(entryOf(m, id).status).toBe('answered')
})

// --- a question asked with ask -----------------------------------------------------------------

test('its asker settles it answered in its own tab: answered, by the tab, nothing sent', async () => {
  const m = machine()
  const id = await asked(m)
  const answer = await settle(m.asker, request(id, { text: 'A, ship it' }), AT)
  expect(answer.isError).toBeUndefined()
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', seq: 2, answer: { text: 'A, ship it', by: 'tab', at: AT.toISOString(), settler: ASKER } })
  expect(entryOf(m, id).delivery).toBeUndefined()
  expect(m.sent).toEqual([])
})

test('the coordinator settles it answered in its tab: the asker is sent the answer at once, and the delivery written', async () => {
  const m = machine()
  const id = await asked(m)
  const answer = await settle(m.coordinator, request(id, { text: 'B' }), AT)
  expect(answer.result).toContain(`Sent to ${ASKER}`)
  expect(m.sent).toEqual([{ to: { sessionId: 's-ask' }, text: `[module] The operator answered your question ${id} « ${QUESTION.subject} » (blocks: acme/app#1) through ${COORD} at ${AT.toISOString()} — B` }])
  const entry = entryOf(m, id)
  expect([entry.status, entry.answer.by, entry.delivery.state, entry.delivery.attempts]).toEqual(['answered', 'coordinator', 'delivered', 1])
})

test('a send the host refuses leaves the answer, its delivery failed with the reason, and says so', async () => {
  const m = machine({ refuse: 'nobody by that name' })
  const id = await asked(m)
  const answer = await settle(m.coordinator, request(id), AT)
  expect(answer.result).toContain('Not delivered')
  expect(entryOf(m, id).delivery).toMatchObject({ state: 'failed', attempts: 1, reason: 'nobody by that name' })
  expect(entryOf(m, id).status).toBe('answered')
})

// A question whose asker ran under the former name « Orch : x » and is not live: the answer is sent to the name in
// the house shape « Orch: x », a name no session holds being refused by the host.
test('an answer to a question whose asker is not live, named in the former shape « Orch : x », is sent to « Orch: x »', async () => {
  const m = machine()
  const id = await asked(m)
  const entry = entryOf(m, id)
  m.files.set(`${ROUND}/${id}.json`, JSON.stringify({ ...entry, sender: { ...entry.sender, name: 'Orch : acme [a1b2c3]' } }) + '\n')
  m.files.delete(`${SESSIONS}/s-ask`)
  await settle(m.coordinator, request(id, { text: 'B' }), AT)
  expect(m.sent).toEqual([{ to: 'Orch: acme [a1b2c3]', text: `[module] The operator answered your question ${id} « ${QUESTION.subject} » (blocks: acme/app#1) through ${COORD} at ${AT.toISOString()} — B` }])
})

// The work an answer asks, for an asker that is not live and named in the former shape « Orch : x »: its to-do is
// sent to the name in the house shape « Orch: x », the send the last one of the settle.
test('the work an answer asks for an absent asker named in the former shape « Orch : x » is sent to « Orch: x »', async () => {
  const m = machine()
  const id = await asked(m)
  const entry = entryOf(m, id)
  m.files.set(`${ROUND}/${id}.json`, JSON.stringify({ ...entry, sender: { ...entry.sender, name: 'Orch : acme [a1b2c3]' } }) + '\n')
  m.files.delete(`${SESSIONS}/s-ask`)
  const answer = await settle(m.coordinator, request(id, { text: 'B', work: 'port the fix to next', owner: { row: 12 } }), AT)
  expect(answer.result).toContain('Sent to Orch: acme, which has no row on this machine')
  expect(m.sent.at(-1)?.to).toBe('Orch: acme [a1b2c3]')
})

test('the coordinator withdraws it: withdrawn, and the asker told why, never that he answered', async () => {
  const m = machine()
  const id = await asked(m)
  await settle(m.coordinator, request(id, { outcome: 'withdrawn', text: 'acme/app#1 merged' }), AT)
  expect(entryOf(m, id)).toMatchObject({ status: 'withdrawn', answer: { by: 'coordinator', text: 'acme/app#1 merged' } })
  expect(m.sent.map(s => s.text)).toEqual([`[module] ${COORD} withdrew your question ${id} « ${QUESTION.subject} » (blocks: acme/app#1): acme/app#1 merged`])
})

test('an answer by message settles its asker\'s own question, with its author; another session\'s settle is refused', async () => {
  const m = machine()
  const id = await asked(m)
  m.files.set(`${SESSIONS}/s-audit`, row('auditor', 'Audit: method'))
  for (const [who, input] of [[m.coordinator, request(id, { outcome: 'answered-by-message', author: 'Orch: z' })], [m.as('s-audit'), request(id)], [m.as('s-nobody'), request(id)]] as const) {
    expect((await settle(who, input, AT)).isError).toBe(true)
  }
  expect(entryOf(m, id).status).toBe('open')
  await settle(m.asker, request(id, { outcome: 'answered-by-message', author: COORD }), AT)
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', answer: { by: 'message', author: COORD } })
  expect(m.sent).toEqual([])
})

test('a question settled once is not settled again, and an id the round lacks is refused', async () => {
  const m = machine()
  const id = await asked(m)
  await settle(m.asker, request(id), AT)
  const second = await settle(m.coordinator, request(id, { text: 'B' }), AT)
  expect([second.isError, second.result]).toEqual([true, `${id} is answered already: nothing to settle.`])
  expect(entryOf(m, id).answer.text).toBe('A')
  expect((await settle(m.asker, request('q-absent'), AT)).result).toBe('no entry q-absent in the round.')
})

test('no settle writes a consent file: a consent rests on his quoted, dated words', async () => {
  const m = machine()
  const mine = await asked(m, { choice_a: 'Accorder', choice_b: 'Refuser' })
  await settle(m.asker, request(mine, { text: 'A' }), AT)
  const theirs = await asked(m, { choice_a: 'Accorder', choice_b: 'Refuser' })
  await settle(m.coordinator, request(theirs, { text: 'Accorder' }), AT)
  expect(entryOf(m, theirs).status).toBe('answered')
  expect([...m.files.keys()].filter(p => p.includes('/consents/'))).toEqual([])
})

test('a half-written entry is refused, and stays as it was', async () => {
  const m = machine()
  m.files.set(`${ROUND}/r-half.json`, '{"id":"r-half","status":"op')
  const answer = await settle(m.coordinator, request('r-half'), AT)
  expect(answer.isError).toBe(true)
  expect(answer.result).toContain('r-half')
  expect(m.files.get(`${ROUND}/r-half.json`)).toBe('{"id":"r-half","status":"op')
  expect(m.sent).toEqual([])
})

test('a store write that fails is refused, nothing changed, nothing sent', async () => {
  const m = machine()
  const id = await asked(m)
  const before = m.files.get(`${ROUND}/${id}.json`)
  const write = m.coordinator.fs.write
  m.coordinator.fs.write = async (p: string, text: string) => { if (p.startsWith(`${ROUND}/`)) throw new Error('disk full'); return write(p, text) }
  const answer = await settle(m.coordinator, request(id, { text: 'B' }), AT)
  expect([answer.isError, answer.result]).toEqual([true, `${id} could not be written (disk full); nothing changed, settle it again.`])
  expect(m.files.get(`${ROUND}/${id}.json`)).toBe(before)
  expect(m.sent).toEqual([])
})

test('an answer that asks work records it as a to-do of the asker, in its list, sent to it when another session settles', async () => {
  const m = machine()
  const id = await asked(m)
  const answer = await settle(m.coordinator, request(id, { text: 'B, and port it', work: 'port the fix to next', owner: { row: 12 } }), AT)
  expect(answer.result).toContain(`Recorded as to-do 1 in the list of ${ASKER.replace(/ \[.*\]$/, '')}`)
  expect(m.files.get(todoPath(MODULE, ASKER))).toContain('port the fix to next')
  expect(m.sent.length).toBe(2)
  const own = await asked(m)
  const mine = await settle(m.asker, request(own, { work: 'write the runbook', owner: { agent: 'Agent: runbook [4]' } }), AT)
  expect(mine.result).toContain('Recorded as to-do 2 in your list')
  expect(m.sent.length).toBe(2)
})

test('the work an answer asks carries who takes it or what it waits on; its asker\'s own work without either is not recorded, and the settle stands', async () => {
  expect(parseSettle({ id: 'q-1', outcome: 'answered-here', answer: 'B', work: 'port it', row: 12, why: 'w' })).toEqual({ request: request('q-1', { text: 'B', work: 'port it', owner: { row: 12, why: 'w' } }) })
  const m = machine()
  const id = await asked(m)
  const handed = await settle(m.coordinator, request(id, { text: 'B, and port it', work: 'port the fix to next' }), AT)
  expect(handed.result).toContain('Recorded as to-do 1 in the list of')
  const own = await asked(m)
  const mine = await settle(m.asker, request(own, { work: 'write the runbook' }), AT)
  expect(mine.result).toContain('The work it asks is not recorded')
  // A to-do written whose message did not reach its asker is recorded, and said so.
  const deaf = machine({ refuse: 'no such session' })
  const unsent = await settle(deaf.coordinator, request(await asked(deaf), { text: 'B, and port it', work: 'port the fix to next' }), AT)
  expect(unsent.result).toContain('Recorded as to-do 1 in the list of')
  expect(unsent.result).not.toContain('is not recorded')
  expect(mine.result).toContain('who takes it')
  expect(entryOf(m, own).status).toBe('answered')
  expect(m.files.get(todoPath(MODULE, ASKER))).not.toContain('write the runbook')
})

// --- a closing proposal the relay wrote --------------------------------------------------------------------

const relayed = (over: Record<string, unknown> = {}) => ({
  id: 'r-1', from: ASKER, session: 's-ask', kind: 'done', since: '2026-11-14T14:00:00.000Z', blocks: null,
  question: '**Question 1 of 1**', choices: [], recommendation: null, status: 'open', at: '2026-11-14T14:00:00.000Z', answer: null, ...over,
})

test('its sender settles the relay\'s entry answered in its tab, or withdraws it: answered or withdrawn, nothing sent', async () => {
  const m = machine()
  m.files.set(`${ROUND}/r-1.json`, JSON.stringify(relayed()))
  m.files.set(`${ROUND}/r-2.json`, JSON.stringify(relayed({ id: 'r-2' })))
  await settle(m.asker, request('r-1', { text: 'B' }), AT)
  await settle(m.asker, request('r-2', { outcome: 'withdrawn', text: 'no longer needed' }), AT)
  expect(entryOf(m, 'r-1')).toMatchObject({ status: 'answered', answer: { by: 'tab', text: "answered in the sender's own tab", typed: 'B' } })
  expect(entryOf(m, 'r-2')).toMatchObject({ status: 'withdrawn', answer: { by: 'sender', text: 'no longer needed' } })
  expect(m.sent).toEqual([])
})

test('a question asked with ask the coordinator here was shown is settled by its asker in its own tab, and the coordinator told once; one never shown, or settled by the coordinator, tells it nothing', async () => {
  const m = machine()
  m.files.set(`${MODULE}/coordinator.json`, JSON.stringify({ name: COORD, tty: '/dev/ttys009' }))
  const [shown, unseen, held] = [await asked(m), await asked(m), await asked(m)]
  m.files.set(`${MODULE}/round-listed.json`, JSON.stringify([shown, held]))
  await settle(m.asker, request(unseen), AT)
  expect(m.sent).toEqual([])
  await settle(m.asker, request(shown), AT)
  expect(entryOf(m, shown)).toMatchObject({ status: 'answered', answer: { by: 'tab' } })
  expect(m.sent.length).toBe(1)
  expect(m.sent[0]?.text).toContain(shown)
  expect(JSON.stringify(m.sent[0]?.to)).not.toContain('s-ask')
  // The coordinator's own settle sends the answer to its asker, and itself no notice.
  await settle(m.coordinator, request(held), AT)
  expect(m.sent.length).toBe(2)
  expect(m.sent[1]?.to).toEqual({ sessionId: 's-ask' })
})

test('a relay\'s entry the coordinator here was shown is closed by its sender\'s settle, and the coordinator told so', async () => {
  const m = machine()
  m.files.set(`${MODULE}/coordinator.json`, JSON.stringify({ name: COORD, tty: '/dev/ttys009' }))
  m.files.set(`${ROUND}/r-1.json`, JSON.stringify(relayed()))
  m.files.set(`${MODULE}/round-listed.json`, JSON.stringify(['r-1']))
  await settle(m.asker, request('r-1', { outcome: 'answered-by-message', author: COORD }), AT)
  expect(entryOf(m, 'r-1')).toMatchObject({ status: 'closed', answer: { by: 'message', author: COORD, text: `withdrawn: answered by a message from ${COORD}` } })
  expect(m.sent.map(s => s.text)).toEqual([expect.stringContaining('[module] Settled')])
})

test('its sender settles only its open relay\'s entry; the coordinator closes one and forgets its fingerprint in the sender\'s wait', async () => {
  const m = machine()
  m.files.set(`${ROUND}/r-1.json`, JSON.stringify(relayed({ status: 'withdrawn', answer: { text: 'moot', by: 'sender', at: 'T' } })))
  expect((await settle(m.asker, request('r-1'), AT)).result).toBe('r-1 is withdrawn already: nothing to settle.')
  const open = relayed({ id: 'r-2' })
  m.files.set(`${ROUND}/r-2.json`, JSON.stringify(open))
  const wait = `${MODULE}/store/${waitKey('s-ask')}`
  m.files.set(wait, JSON.stringify({ waiting: 'done', relayed: entryFingerprint(open as RoundEntry) }))
  await settle(m.coordinator, request('r-2', { text: 'B' }), AT)
  expect(entryOf(m, 'r-2')).toMatchObject({ status: 'closed', answer: { text: 'B', by: 'coordinator' } })
  expect(JSON.parse(m.files.get(wait)!).relayed).toBeNull()
})

test('the coordinator closes a relay\'s entry, of this machine or of another, and sends its sender nothing', async () => {
  const m = machine()
  m.files.set(`${ROUND}/r-1.json`, JSON.stringify(relayed()))
  m.files.set(`${ROUND}/r-2.json`, JSON.stringify(relayed({ id: 'r-2', origin: { machine: 'bench-mac', address: 'bridge:peer' } })))
  const here = await settle(m.coordinator, request('r-1', { text: 'B' }), AT)
  const there = await settle(m.coordinator, request('r-2', { text: 'B' }), AT)
  expect([here.result, there.result]).toEqual(['Settled r-1: closed.', 'Settled r-2: closed.'])
  expect([entryOf(m, 'r-1').status, entryOf(m, 'r-2').status]).toEqual(['closed', 'closed'])
  expect(m.sent).toEqual([])
})

// --- the planners every module close goes through (closeRound) ----------------------------------------

const ME = { session: 's-coord', name: COORD, role: 'coordinator' }
const object = (over: Record<string, unknown> = {}) => ({
  v: 2, id: 'q-1', sender: { session: 's-ask', name: ASKER, role: 'orchestrator', machine: 'box-1' }, subject: 's', context: 'c', ask: 'a',
  choices: [{ letter: 'A', text: 'yes' }], recommended: 'A', why: null, blocks: 'b', status: 'open', at: 'T0', answer: null, seq: 3, ...over,
})

test('the pane\'s plan: an open question answered and sent to its asker now, a replica sent to its owner, its seq the owner\'s; none closed or claimed', () => {
  expect(planPane(object({ status: 'answered' }), 'A : yes', ME, 'T1')).toBeNull()
  expect(planPane(object({ claimed: { typed: 'B', at: 'T1' } }), 'A : yes', ME, 'T1')).toBeNull()
  const here = planPane(object(), 'A : yes', ME, 'T1')!
  expect(here).toMatchObject({ deliver: 'now', answeredBy: 'pane', answerWords: 'A : yes', relayed: false, told: false, asker: { session: 's-ask', name: ASKER, remote: false } })
  expect(here.entry).toMatchObject({ status: 'answered', seq: 4, answer: { text: 'A : yes', by: 'pane', at: 'T1', settler: COORD } })
  const origin = { machine: 'box-2', address: 'bridge:peer' }
  const there = planPane(object({ origin }), 'A : yes', ME, 'T1')!
  expect(there).toMatchObject({ deliver: 'remote', answeredBy: null })
  expect(there.entry).toMatchObject({ status: 'answered', seq: 3, origin, delivery: { state: 'pending', at: 'T1', attempts: 0 } })
})

test('the tab\'s plan: the claim goes, his words the answer by the tab', () => {
  const claimed = object({ claimed: { typed: 'A', at: 'T1' } })
  const plan = planClaimed(claimed, 'T2')
  expect('claimed' in plan.entry).toBe(false)
  expect(plan.entry).toMatchObject({ status: 'answered', seq: 4, answer: { text: 'A', by: 'tab', at: 'T2', settler: ASKER } })
  expect(plan).toMatchObject({ deliver: null, answeredBy: null, answerWords: '', relayed: false, told: false })
  // The coordinator here that was shown the question is told it was answered in its asker's tab; one that was not is told nothing.
  expect(planClaimed(claimed, 'T2', true).told).toBe(true)
})

test('the withdrawal\'s plan: a question asked with ask withdrawn by its asker; the relay\'s entry withdrawn, or closed when the coordinator here was shown it', () => {
  const asked = planWithdrawal(object(), 'ended', 'T1', true)
  expect(asked.entry).toMatchObject({ status: 'withdrawn', seq: 4, answer: { text: 'ended', by: 'sender', at: 'T1', settler: ASKER } })
  expect(asked).toMatchObject({ deliver: null, answeredBy: null, relayed: false, told: false })
  const quiet = planWithdrawal(relayed(), 'ended', 'T1', false)
  expect(quiet.entry).toMatchObject({ status: 'withdrawn', answer: { text: 'ended', by: 'sender', at: 'T1' } })
  expect(quiet).toMatchObject({ relayed: true, told: false, asker: { session: 's-ask', name: ASKER, remote: false } })
  expect(planWithdrawal(relayed(), 'ended', 'T1', true).entry).toMatchObject({ status: 'closed', answer: { text: 'withdrawn: ended' } })
  expect(planWithdrawal(relayed({ origin: { machine: 'box-2', address: 'bridge:peer' } }), 'ended', 'T1', false).asker.remote).toBe(true)
})

// The pane's answer goes through closeRound, which pushes a question to a coordinator on another
// machine: the pane is the coordinator's own, so nothing but the answer is sent.
test('the pane\'s answer to a question asked here sends its asker the answer and pushes nothing', async () => {
  const m = machine()
  m.files.set(`${MODULE}/coordinator.json`, JSON.stringify({ name: COORD, tty: '/dev/ttys009' }))
  const id = await asked(m)
  m.sent.length = 0
  await answerAskedFromPane(m.coordinator, id, 'B : acme/app#2 first', AT)
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', answer: { by: 'pane' } })
  expect(m.sent.map(s => s.text)).toEqual([expect.stringMatching(/^\[module\] The operator answered your question/)])
})

// The coordinator's status line counts the open questions from deck.json: a pane answer makes no turn
// there, so the close itself writes the deck, or the count waits for some session's turn end.
test('the pane\'s answer writes the deck with the question no longer open', async () => {
  const m = machine()
  const id = await asked(m)
  await writeDeck(m.coordinator)
  expect(JSON.parse(m.files.get(`${MODULE}/deck.json`)!).round.open).toBe(1)
  await answerAskedFromPane(m.coordinator, id, 'B : acme/app#2 first', AT)
  expect(JSON.parse(m.files.get(`${MODULE}/deck.json`)!).round.open).toBe(0)
})

// The pane is its own session's: a question that session asked itself cannot be reached by a
// message (« no live session … has id »), so its answer is submitted to its own turn.
test('the pane\'s answer to a question its own session asked is submitted to that session\'s turn, never sent by message', async () => {
  const m = machine()
  askTurnStarted()
  askedCount += 1
  const asking = await callAsk(m.coordinator, { ...QUESTION, context: `${QUESTION.context} (${askedCount})` }, NOW)
  const id = /Asked as (\S+?):/.exec(asking.result)![1]!
  expect(entryOf(m, id).sender).toMatchObject({ session: 's-coord' })
  m.sent.length = 0
  await answerAskedFromPane(m.coordinator, id, 'B : acme/app#2 first', AT)
  expect(m.sent).toEqual([])
  expect(m.submitted).toEqual([{ session: 's-coord', text: expect.stringMatching(/^\[module\] The operator answered your question .*B : acme\/app#2 first$/) }])
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', answer: { by: 'pane' }, delivery: { state: 'delivered', attempts: 1 } })
})

test('the pane\'s answer to its own session\'s question that the host drops is written failed with the host\'s reason', async () => {
  const m = machine({ drop: 'the session is closing' })
  askTurnStarted()
  askedCount += 1
  const asking = await callAsk(m.coordinator, { ...QUESTION, context: `${QUESTION.context} (${askedCount})` }, NOW)
  const id = /Asked as (\S+?):/.exec(asking.result)![1]!
  await answerAskedFromPane(m.coordinator, id, 'A : acme/app#1 first', AT)
  expect(m.sent).toEqual([])
  expect(m.submitted.map(s => s.session)).toEqual(['s-coord'])
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', delivery: { state: 'failed', reason: 'the session is closing' } })
})

test('an answer of the operator is kept in the journal as what was asked and how he answered, never his words; a withdrawal keeps none', async () => {
  const m = machine()
  const chosen = await asked(m)
  await settle(m.coordinator, request(chosen, { text: 'B : acme/app#2 first' }), AT)
  const moot = await asked(m)
  await settle(m.coordinator, request(moot, { outcome: 'withdrawn', text: 'moot' }), AT)
  const events = [...m.files.entries()].filter(([p]) => p.startsWith(`${HOME}/.claude/orchestrator/`) && p.endsWith('.json')).map(([, text]) => JSON.parse(text))
  expect(events.map(event => [event.kind, event.trust, event.source.code])).toEqual([['answer', 'operator', 'orchestrator.answer.other']])
  expect(events[0].evidence).toEqual([{ type: 'ruling', path: `claude-orchestrator/round/${chosen}.json`, line: 1 }])
  expect(JSON.stringify(events)).not.toContain('acme/app#2 first')
})

// --- the machine-wide decide: no coordinator live ----------------------------------------------

const OTHER = 'Orch: other [a1b2c3]'
const COORD_PID = '4242'

// A machine where a second orchestrator (s-other) and an implementer agent (s-agent) are named, and
// the coordinator's record is as `record` says (none when absent); `ps` lists `listing`, or fails.
function decideMachine(record: Record<string, unknown> | null, listing: string | null = `${COORD_PID} Ss ttys009\n`) {
  const m = machine()
  m.files.set(`${SESSIONS}/s-other`, row('orchestrator', OTHER))
  m.files.set(`${SESSIONS}/s-agent`, row('agent', 'Agent: worker [a1b2c3]'))
  if (record !== null) m.files.set(`${MODULE}/coordinator.json`, JSON.stringify(record))
  const as = (session: string): World => {
    const dollar = m.as(session)
    const run = dollar.process.run
    dollar.process.run = async (argv: readonly string[], options?: never) =>
      argv[0] === 'ps' ? (listing === null ? { exitCode: 1, stdout: '', stderr: 'ps failed' } : { exitCode: 0, stdout: listing, stderr: '' }) : run(argv, options)
    return dollar
  }
  return { ...m, other: as('s-other'), agent: as('s-agent'), auditor: as('s-audit'), coordinator: as('s-coord') }
}
const RUNNING = { name: COORD, tty: '/dev/ttys009', pid: Number(COORD_PID) }

test('with no coordinator live, another orchestrator settles an open question answered-here: its asker is sent the answer', async () => {
  const m = decideMachine(null)
  const id = await asked(m, { choice_a: 'Accorder', choice_b: 'Refuser' })
  const answer = await settle(m.other, request(id, { text: 'Accorder' }), AT)
  expect(answer.isError).toBeUndefined()
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', answer: { text: 'Accorder', by: 'coordinator', settler: OTHER, at: AT.toISOString() } })
  expect(m.sent).toEqual([{ to: { sessionId: 's-ask' }, text: `[module] The operator answered your question ${id} « ${QUESTION.subject} » (blocks: acme/app#1) through ${OTHER} at ${AT.toISOString()} — Accorder` }])
})

test('a coordinator record whose process is gone, or now on another tty, is no coordinator live; a record of a process that runs, one with no pid, and a listing that fails are', async () => {
  for (const gone of [decideMachine({ ...RUNNING, pid: 31337 }), decideMachine({ ...RUNNING, tty: '/dev/ttys777' })]) {
    expect((await settle(gone.other, request(await asked(gone)), AT)).isError).toBeUndefined()
  }
  for (const m of [decideMachine(RUNNING), decideMachine({ name: COORD, tty: '/dev/ttys009' }), decideMachine({ ...RUNNING, pid: 31337 }, null)]) {
    const id = await asked(m)
    const refused = await settle(m.other, request(id), AT)
    expect(refused.isError).toBe(true)
    expect(entryOf(m, id).status).toBe('open')
    expect(m.sent).toEqual([])
  }
})

test('while a coordinator is live it settles any question, as before', async () => {
  const m = decideMachine(RUNNING)
  const id = await asked(m)
  expect((await settle(m.coordinator, request(id, { text: 'B' }), AT)).isError).toBeUndefined()
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', answer: { by: 'coordinator', settler: COORD } })
})

test('with no coordinator live, another orchestrator still cannot withdraw another session\'s question, nor settle it by message', async () => {
  const m = decideMachine(null)
  const id = await asked(m)
  for (const input of [request(id, { outcome: 'withdrawn', text: 'moot' }), request(id, { outcome: 'answered-by-message', author: COORD })]) {
    expect((await settle(m.other, input, AT)).isError).toBe(true)
  }
  expect(entryOf(m, id).status).toBe('open')
  expect(m.sent).toEqual([])
})

test('with no coordinator live, an implementer agent, an auditor and a subagent settle nothing of another session', async () => {
  const m = decideMachine(null)
  m.files.set(`${SESSIONS}/s-audit`, row('auditor', 'Audit: method'))
  const id = await asked(m)
  for (const who of [m.agent, m.auditor]) expect((await settle(who, request(id), AT)).isError).toBe(true)
  const hooks = capture<World>(registerSettle)
  const registered: ToolSpec[] = []
  m.other.tool.register = async (spec: ToolSpec) => { registered.push(spec) }
  await hooksOn(hooks, 'session.start').at(-1)!.handler(m.other, { cwd: '/w' }, async () => undefined)
  const settleHook = hooksOn(hooks, 'tool.call').filter(h => h.matcher?.['tool'] === 'mcp__orchestrator__settle').at(-1)!
  expect(((await settleHook.handler(m.other, { id, outcome: 'answered-here', answer: 'A', agentId: 'a-1' }, async () => undefined)) as Out).isError).toBe(true)
  expect(entryOf(m, id).status).toBe('open')
  expect(m.sent).toEqual([])
})

test('the closing proposal of another session stays the coordinator\'s: another orchestrator settles none, coordinator live or not', async () => {
  const m = decideMachine(null)
  const relayed = { id: 'r-1', from: ASKER, session: 's-ask', since: '2026-11-14T14:00:00Z', status: 'open', kind: 'done', question: 'done?' }
  m.files.set(`${ROUND}/r-1.json`, JSON.stringify(relayed))
  expect((await settle(m.other, request('r-1'), AT)).isError).toBe(true)
  expect(entryOf(m, 'r-1').status).toBe('open')
})

test('a record that exists and cannot be read counts as a coordinator live; the refusal says a coordinator is recorded', async () => {
  const m = decideMachine(RUNNING)
  const id = await asked(m)
  const read = m.other.fs.read
  m.other.fs.read = async (p: string) => { if (p === `${MODULE}/coordinator.json`) throw new Error('EACCES'); return read(p) }
  const refused = await settle(m.other, request(id), AT)
  expect([refused.isError, refused.result]).toEqual([true, expect.stringContaining('A coordinator is recorded live')])
  expect(entryOf(m, id).status).toBe('open')
})

test('a replica of another machine is its owner\'s: no stand-in settles it, whatever the coordinator\'s state', () => {
  const entry = { id: 'q-r', status: 'open', sender: { session: 's-far', name: 'Orch: far' }, origin: { address: 'peer' }, seq: 1 }
  const me = { session: 's-other', name: OTHER, role: 'orchestrator' }
  const refused = planAsked(entry, request('q-r'), me, AT.toISOString(), false, false)
  expect('error' in refused && refused.error).toContain("only it, or the coordinator, settles it")
  expect('error' in planAsked({ ...entry, origin: undefined }, request('q-r'), me, AT.toISOString(), false, false)).toBe(false)
})

// --- his answer given in a third session's tab ----------------------------------------------------

const AUDIT = 'Audit: method'
const GIVEN = { tab: AUDIT, at: '2026-11-14T15:02:00Z' }
const HIS = `B — given by him in ${AUDIT}'s tab at ${GIVEN.at}`

// The two-session machine with an auditor named, and a coordinator here recorded as running.
function thirdTab() {
  const m = machine()
  m.files.set(`${SESSIONS}/s-audit`, row('auditor', AUDIT))
  m.files.set(`${MODULE}/coordinator.json`, JSON.stringify({ name: COORD, tty: '/dev/ttys009' }))
  return { ...m, auditor: m.as('s-audit') }
}

test('a call carries tab and given_at together, with answered-here alone', () => {
  expect(parseSettle({ id: 'q-1', outcome: 'answered-here', answer: 'B', tab: ` ${AUDIT} `, given_at: GIVEN.at })).toEqual({ request: request('q-1', { text: 'B', given: GIVEN }) })
  // Empty fields are no tab.
  expect(parseSettle({ id: 'q-1', outcome: 'answered-here', answer: 'B', tab: '', given_at: '' })).toEqual({ request: request('q-1', { text: 'B' }) })
  for (const over of [
    { tab: AUDIT }, { given_at: GIVEN.at }, { tab: AUDIT, given_at: 'this evening' }, { tab: AUDIT, given_at: '2026-11-14T15:02:00' },
    { tab: AUDIT, given_at: '2026-13-40T15:02:00Z' }, { tab: 'Audit: x\nAudit: y', given_at: GIVEN.at },
  ]) {
    const parsed = parseSettle({ id: 'q-1', outcome: 'answered-here', answer: 'B', ...over })
    expect('error' in parsed && parsed.error).toMatch(/tab is the session/)
  }
  for (const other of [{ outcome: 'withdrawn', reason: 'moot' }, { outcome: 'answered-by-message', answer: 'B', author: AUDIT }]) {
    const parsed = parseSettle({ id: 'q-1', ...other, tab: AUDIT, given_at: GIVEN.at })
    expect('error' in parsed && parsed.error).toMatch(/go with answered-here/)
  }
})

test('the auditor in whose tab he answered settles an orchestrator\'s question once: its asker is sent his words, the tab and the time, and the coordinator shown it is told', async () => {
  const m = thirdTab()
  const id = await asked(m)
  m.files.set(`${MODULE}/round-listed.json`, JSON.stringify([id]))
  const answer = await settle(m.auditor, request(id, { text: 'B', given: GIVEN }), AT)
  expect(answer.isError).toBeUndefined()
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', answer: { text: HIS, typed: 'B', tab: AUDIT, by: 'coordinator', settler: AUDIT, at: AT.toISOString() }, delivery: { state: 'delivered' } })
  expect(m.sent.filter(s => JSON.stringify(s.to).includes('s-ask')).map(s => s.text))
    .toEqual([`[module] The operator answered your question ${id} « ${QUESTION.subject} » (blocks: acme/app#1) through ${AUDIT} at ${AT.toISOString()} — ${HIS}`])
  expect(m.sent.filter(s => !JSON.stringify(s.to).includes('s-ask')).map(s => s.text))
    .toEqual([expect.stringMatching(new RegExp(`^\\[module\\] Settled in ${AUDIT}'s tab: .*\\(entry ${id}\\) — answered there\\. Already closed`))])
  // The letter other plugins read stays the one he gave.
  expect(parseRoundQuestion(entryOf(m, id))?.answer?.letter).toBe('B')
  const again = await settle(m.coordinator, request(id, { text: 'A' }), AT)
  expect([again.isError, again.result]).toEqual([true, `${id} is answered already: nothing to settle.`])
  expect(m.sent.length).toBe(2)
})

test('a session a peer quoted him to, the peer naming its tab, settles with that tab: the coordinator, told nothing of its own close, and an orchestrator with a coordinator live', async () => {
  const m = thirdTab()
  m.files.set(`${SESSIONS}/s-other`, row('orchestrator', 'Orch: other [a1b2c3]'))
  const [held, others] = [await asked(m), await asked(m)]
  m.files.set(`${MODULE}/round-listed.json`, JSON.stringify([held]))
  expect((await settle(m.coordinator, request(held, { text: 'B', given: GIVEN }), AT)).isError).toBeUndefined()
  expect(entryOf(m, held)).toMatchObject({ status: 'answered', answer: { text: HIS, tab: AUDIT, settler: COORD } })
  expect(m.sent.map(s => s.to)).toEqual([{ sessionId: 's-ask' }])
  expect((await settle(m.as('s-other'), request(others, { text: 'B', given: GIVEN }), AT)).isError).toBeUndefined()
  expect(entryOf(m, others)).toMatchObject({ status: 'answered', answer: { text: HIS, tab: AUDIT, settler: 'Orch: other [a1b2c3]' } })
})

test('without his words\' tab and time a relayed answer settles nothing, and each refusal says how his answer in a tab is closed', async () => {
  const m = thirdTab()
  const id = await asked(m)
  for (const [who, input] of [
    [m.coordinator, request(id, { outcome: 'answered-by-message', author: AUDIT })],
    [m.auditor, request(id)],
  ] as const) {
    const refused = await settle(who, input, AT)
    expect(refused.isError).toBe(true)
    expect(refused.result).toContain('answered-here with tab and given_at')
  }
  // A withdrawal is no answer of his: its refusal offers no tab.
  expect((await settle(m.auditor, request(id, { outcome: 'withdrawn', text: 'moot' }), AT)).result).not.toContain('given_at')
  expect(entryOf(m, id).status).toBe('open')
  expect(m.sent).toEqual([])
})

test('a tab opens no other close: an agent settles nothing, a closing proposal stays the coordinator\'s, and an asker\'s own question takes none', async () => {
  const m = thirdTab()
  m.files.set(`${SESSIONS}/s-agent`, row('agent', 'Agent: worker [a1b2c3]'))
  m.files.set(`${ROUND}/r-1.json`, JSON.stringify(relayed()))
  const id = await asked(m)
  expect((await settle(m.as('s-agent'), request(id, { given: GIVEN }), AT)).isError).toBe(true)
  expect((await settle(m.auditor, request('r-1', { given: GIVEN }), AT)).isError).toBe(true)
  const own = await settle(m.asker, request(id, { given: GIVEN }), AT)
  expect([own.isError, own.result]).toEqual([true, expect.stringContaining('your own question takes no tab')])
  expect([entryOf(m, id).status, entryOf(m, 'r-1').status]).toEqual(['open', 'open'])
  expect(m.sent).toEqual([])
})

test('a replica of another machine answered in a third tab is closed there with his words, the tab and the time, and no session is sent it', async () => {
  const m = thirdTab()
  const id = await asked(m)
  m.files.set(`${ROUND}/${id}.json`, JSON.stringify({ ...entryOf(m, id), origin: { machine: 'bench-mac', address: 'bridge:peer' } }))
  m.sent.length = 0
  expect((await settle(m.auditor, request(id, { text: 'B', given: GIVEN }), AT)).isError).toBeUndefined()
  expect(entryOf(m, id)).toMatchObject({ status: 'answered', seq: 1, answer: { text: HIS, tab: AUDIT, by: 'coordinator' }, delivery: { state: 'sent', attempts: 1 } })
  // The reply is a line of its owner's inbox, written over ssh (relay.test.ts): no session is sent it.
  expect(m.sent).toEqual([])
})

test('a replica closed from a third tab tells the coordinator here that was shown it, and a coordinator closing one is told nothing', async () => {
  const m = thirdTab()
  const [other, own] = [await asked(m), await asked(m)]
  for (const id of [other, own]) m.files.set(`${ROUND}/${id}.json`, JSON.stringify({ ...entryOf(m, id), origin: { machine: 'bench-mac', address: 'bridge:peer' } }))
  m.files.set(`${MODULE}/round-listed.json`, JSON.stringify([other, own]))
  const notices = () => m.sent.filter(s => s.text.startsWith('[module] Settled')).map(s => s.text)
  await settle(m.coordinator, request(own, { text: 'B', given: GIVEN }), AT)
  expect(notices()).toEqual([])
  await settle(m.auditor, request(other, { text: 'B', given: GIVEN }), AT)
  expect(notices()).toEqual([expect.stringMatching(new RegExp(`^\\[module\\] Settled in ${AUDIT}'s tab: .*\\(entry ${other}\\)`))])
})

test('a closing proposal takes no tab, from the coordinator as from its own sender: nothing is closed without saying where and when', async () => {
  const m = thirdTab()
  m.files.set(`${ROUND}/r-1.json`, JSON.stringify(relayed()))
  for (const who of [m.coordinator, m.asker]) {
    const refused = await settle(who, request('r-1', { text: 'B', given: GIVEN }), AT)
    expect([refused.isError, refused.result]).toEqual([true, expect.stringContaining('takes no tab')])
  }
  expect(entryOf(m, 'r-1').status).toBe('open')
  expect(m.sent).toEqual([])
})

test('a session of no role that asked is sent the answer the coordinator settles, by its session', async () => {
  const m = machine()
  m.files.set(`${SESSIONS}/s-plain`, row('', 'Fix the login bug').replace('"role":""', '"role":null'))
  askTurnStarted()
  const asking = await callAsk(m.as('s-plain'), { ...QUESTION, context: `${QUESTION.context} (asked by a session of no role)` }, NOW)
  const id = /Asked as (\S+?):/.exec(asking.result)![1]!
  expect(entryOf(m, id).sender).toMatchObject({ session: 's-plain', name: 'Fix the login bug', role: 'none' })
  const answer = await settle(m.coordinator, request(id, { text: 'B' }), AT)
  expect(answer.result).toContain('Sent to Fix the login bug')
  expect(m.sent).toEqual([{ to: { sessionId: 's-plain' }, text: `[module] The operator answered your question ${id} « ${QUESTION.subject} » (blocks: acme/app#1) through ${COORD} at ${AT.toISOString()} — B` }])
  expect(entryOf(m, id).delivery).toMatchObject({ state: 'delivered', attempts: 1 })
})
