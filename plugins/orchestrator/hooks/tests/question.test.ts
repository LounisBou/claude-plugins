// hooks/tests/question.test.ts
// The `ask` tool over a faked $: the call's flat fields validated against the method's question
// format, one object stored in the round per call with the module's own id, the asker and a format
// version that the relay's entries do not carry, its block written to the transcript by the module;
// and the lines the pane draws from those objects, grouped by asker.
import { expect, test } from 'claude-code/testing'
import { ASK_TOOL, ASK_VERSION, EXCHANGE_MS, NO_ROLE, STOP_SPOKEN, stopAnswered, stopDeclared, stopDue, stopLifted, stopQuestion, stopSpoken, askTurnStarted, askedGroups, askedLines, askId, callAsk, claimAsked, parseAsk, parseAsked, questionBlock, settle, settleClaimed, register as registerQuestion, type Asked } from '../question.ts'
import { parseRoundEntry } from '../supervision.ts'
import { DECLARATIONS, Declarations, register as registerWait } from '../wait.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import { fieldsOf, type Events, type Host, type Next, type Noun, type ToolSpec } from '../../core/host.ts'

const HOME = '/tmp/ask-home'
const MODULE = `${HOME}/.claude/claude-orchestrator`
const ROUND = `${MODULE}/round`
const NOW = new Date('2026-11-14T15:00:00Z')

const row = (role: string, name: string) =>
  JSON.stringify({ role, name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date().toISOString() })

// A row written by a measure whose walk did not finish: no name, no role.
const bareRow = () => JSON.stringify({ ...JSON.parse(row('orchestrator', 'x')), role: null, name: null })

// Every field of the call filled, as the method's question.
const FULL = {
  subject: 'merge order of acme/app#1',
  context: 'Two pull requests touch the same file. Merging acme/app#1 first spares a rebase of acme/app#2.',
  question: 'Which one merges first?',
  choice_a: 'acme/app#1 first — cost: none — gain: no rebase',
  choice_b: 'acme/app#2 first — cost: a rebase — gain: the fix ships an hour sooner',
  choice_c: 'hold both — cost: a day — gain: one review for both',
  recommended: 'A',
  why: 'it costs nothing, and the hour B saves buys nobody anything today',
  blocks: 'acme/app#1, acme/app#2',
  urgent: true,
}

// `walk`: the name the host holds for the session, on its tty (the walk's own reads: the process table and
// the host's record of the process). `bare`: a row written by a measure whose walk did not finish.
type Options = { me?: [role: string, name: string] | null; logThrows?: string; files?: Record<string, string>; walk?: string; bare?: boolean; session?: string }

function world(options: Options = {}) {
  // Each world is a fresh turn of the main thread: the questions it asks are numbered from one.
  askTurnStarted()
  const files = new Map<string, string>(Object.entries(options.files ?? {}))
  const me: [role: string, name: string] | null = options.me === undefined ? ['coordinator', 'Coord: general [a1b2c3]'] : options.me
  const sid = options.session ?? 's-me'
  if (me !== null) files.set(`${MODULE}/store/sessions/${sid}`, options.bare ? bareRow() : row(me[0], me[1]))
  if (options.walk !== undefined) files.set(`${HOME}/.claude/sessions/4242.json`, JSON.stringify({ pid: 4242, sessionId: sid, name: options.walk, status: 'busy' }))
  const shown: string[] = []
  const logs: string[] = []
  // The timers the module armed, in order: a test fires one by calling its `run`.
  const timers: { ms: number; run: () => Promise<void> }[] = []
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => sid },
    clock: { sleep: async () => undefined, after: (ms: number, run: () => Promise<void>) => { timers.push({ ms, run }) } },
    ui: {
      log: (text: string) => {
        if (options.logThrows) throw new Error(options.logThrows)
        shown.push(text)
      },
    },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file', size: 1, mtimeMs: NOW.getTime() } },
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
        if (options.walk !== undefined && argv[0] === 'sh' && String(argv[2]).startsWith('ps -o ppid=')) return { exitCode: 0, stdout: '1 ttys001\n', stderr: '' }
        if (options.walk !== undefined && argv[0] === 'ps') return { exitCode: 0, stdout: '4242 host --resume 043603d9 --name Orch: launched\n', stderr: '' }
        if (argv[0] === 'hostname') return { exitCode: 0, stdout: 'box-1.local\n', stderr: '' }
        const [verb, , from = '', to = ''] = argv
        if (verb === 'mv') { files.set(to, files.get(from)!); files.delete(from) }
        if (verb === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, files, shown, logs, timers }
}

const stored = (files: Map<string, string>): Asked[] =>
  [...files.entries()].filter(([p]) => p.startsWith(`${ROUND}/`) && p.endsWith('.json')).map(([, text]) => JSON.parse(text) as Asked)

// Two entries, in their order: a test that asked two questions reads both.
const pair = (entries: Asked[]): [Asked, Asked] => {
  const [first, second] = entries
  if (first === undefined || second === undefined) throw new Error(`two entries expected, ${entries.length} stored`)
  return [first, second]
}

const ask = (dollar: Host<Noun>, input: Record<string, unknown>, now = NOW) => callAsk(dollar, { tool: `mcp__orchestrator__${ASK_TOOL}`, ...input }, now)

// --- validation ---------------------------------------------------------------------------------

test('a question in the method\'s format is taken, its choices lettered in order', () => {
  const parsed = parseAsk(FULL)
  expect('fields' in parsed).toBe(true)
  if (!('fields' in parsed)) return
  expect(parsed.fields).toEqual({
    subject: FULL.subject, context: FULL.context, ask: FULL.question,
    choices: [{ letter: 'A', text: FULL.choice_a }, { letter: 'B', text: FULL.choice_b }, { letter: 'C', text: FULL.choice_c }],
    recommended: 'A', why: FULL.why, blocks: FULL.blocks, urgent: true,
  })
})

test('a question with no choice is taken, recommending none', () => {
  const { choice_a: _a, choice_b: _b, choice_c: _c, recommended: _r, why: _w, ...free } = FULL
  const parsed = parseAsk(free)
  expect('fields' in parsed && parsed.fields.choices).toEqual([])
  expect('fields' in parsed && parsed.fields.recommended).toBe(null)
})

for (const [name, input, refusal] of [
  ['one choice alone', { ...FULL, choice_b: undefined, choice_c: undefined }, /one choice is no choice/],
  ['a skipped letter', { ...FULL, choice_b: undefined }, /no letter skipped/],
  ['six choices', { ...FULL, choice_d: 'd', choice_e: 'e', choice_f: 'f' }, null],
  ['no recommendation beside choices', { ...FULL, recommended: undefined }, /letter of one of the choices: A, B, C/],
  ['a recommendation no choice holds', { ...FULL, recommended: 'D' }, /letter of one of the choices/],
  ['a recommendation with no argument', { ...FULL, why: '' }, /bare letter is no recommendation/],
  ['a bare letter for argument', { ...FULL, why: 'A.' }, /bare letter is no recommendation/],
  ['a recommendation without choices', { subject: 's', context: 'c', question: 'q?', recommended: 'A', blocks: 'b' }, /recommends none/],
  ['a question with no question mark', { ...FULL, question: 'Which one merges first' }, /ending in a question mark/],
  ['no subject', { ...FULL, subject: ' ' }, /subject/],
  ['no context', { ...FULL, context: undefined }, /context/],
  ['nothing blocked', { ...FULL, blocks: '' }, /blocks names what waits/],
  ['a nested field instead of a flat one', { ...FULL, choices: ['x', 'y'], choice_a: undefined, choice_b: undefined, choice_c: undefined }, /recommends none|letter of one/],
  ['a number for a text', { ...FULL, context: 3 }, /context is a string/],
] as const) test(`a question with ${name} is ${refusal === null ? 'read for its five letters alone' : 'refused'}`, () => {
  const parsed = parseAsk(input as Record<string, unknown>)
  if (refusal === null) {
    expect('fields' in parsed && parsed.fields.choices.map(c => c.letter)).toEqual(['A', 'B', 'C', 'D', 'E'])
    return
  }
  expect('error' in parsed && parsed.error).toMatch(refusal)
})

test('a question asked with multi admits several of its choices, and one without it carries no such mark', () => {
  const several = parseAsk({ ...FULL, multi: true })
  expect('fields' in several && several.fields.multi).toBe(true)
  const one = parseAsk({ ...FULL, multi: false })
  expect('fields' in one && Object.keys(one.fields)).not.toContain('multi')
})

test('multi is refused when it is not true or false, and on a question with no choice', () => {
  const word = parseAsk({ ...FULL, multi: 'yes' })
  expect('error' in word && word.error).toMatch(/multi is true or false/)
  const free = parseAsk({ subject: 's', context: 'c', question: 'q?', blocks: 'b', multi: true })
  expect('error' in free && free.error).toMatch(/multi goes with choices/)
})

test('the multi mark is stored in the round and read back, as a coordinator on another machine reads it', async () => {
  const { dollar, files } = world()
  await ask(dollar, { ...FULL, multi: true })
  const entry = stored(files)[0]!
  expect(entry.multi).toBe(true)
  expect(parseAsked(JSON.stringify(entry))?.multi).toBe(true)
})

test('a question carries no consent subject: consent rests on his quoted, dated words', () => {
  const parsed = parseAsk({ ...FULL, choice_c: undefined, choice_a: 'Accorder', choice_b: 'Refuser', consent_kind: 'e2e-waiver', consent_repo: 'acme/app', consent_pr: 7 })
  expect('fields' in parsed && Object.keys(parsed.fields)).not.toContain('consent')
})

// --- creation -----------------------------------------------------------------------------------

test('a call stores one object in the round with every field it was given, its id the module\'s, and shows its block', async () => {
  const { dollar, files, shown } = world()
  const answer = await ask(dollar, FULL)
  expect(answer.isError).toBeUndefined()
  const entry = stored(files)[0]!
  expect(stored(files).length).toBe(1)
  expect(entry).toEqual({
    v: ASK_VERSION,
    id: entry.id,
    sender: { session: 's-me', name: 'Coord: general [a1b2c3]', role: 'coordinator', machine: 'box-1' },
    subject: FULL.subject, context: FULL.context, ask: FULL.question,
    choices: [{ letter: 'A', text: FULL.choice_a }, { letter: 'B', text: FULL.choice_b }, { letter: 'C', text: FULL.choice_c }],
    recommended: 'A', why: FULL.why, blocks: FULL.blocks, urgent: true,
    status: 'open', at: NOW.toISOString(), answer: null, seq: 1,
  })
  expect(files.has(`${ROUND}/${entry.id}.json`)).toBe(true)
  expect(entry.id).toMatch(/^q-s-me-[a-z0-9]+-[a-z0-9]{4}$/)
  expect(answer.result).toContain(`Asked as ${entry.id}`)
  expect(answer.result).toContain('Write this block in your message as it stands')
  expect(answer.result).toContain(questionBlock(entry, { i: 1, n: 1 }))
  expect(shown).toEqual([])
  expect([...files.keys()].some(p => p.includes('.tmp-') || p.endsWith('.lock'))).toBe(false)
})

test('the block is the method\'s shape, from the fields alone', () => {
  const entry = { id: 'q-1', subject: 's', context: 'c', ask: 'q?', choices: [{ letter: 'A', text: 'a' }, { letter: 'B', text: 'b' }], recommended: 'B', why: 'cheaper' } as Asked
  expect(questionBlock(entry, { i: 2, n: 3 })).toBe([
    '**Question 2 of 3** (q-1)', '_Subject_ : s', '_Context_ : c', '_Question_ : q?',
    '_Choices_ :', '- **A** : a', '- **B** : b', '_Free answer_ : or answer in your own words', '_Recommendation_ : B — cheaper',
  ].join('\n'))
})

test('a turn asks one question: a second call in it is refused and stores nothing, the first block stays the only one', async () => {
  const { dollar, files } = world()
  const first = await ask(dollar, FULL)
  const second = await ask(dollar, { ...FULL, subject: 'a second matter', urgent: undefined }, new Date(NOW.getTime() + 1))
  const [only, ...rest] = stored(files)
  expect(rest).toEqual([])
  expect([only?.status, only?.seq]).toEqual(['open', 1])
  expect(first.result).toContain(`Question 1 of 1** (${only?.id})`)
  expect(second.isError).toBe(true)
  expect(second.result).toContain(`this turn already asked ${only?.id}: one question per turn`)
  expect(second.result).not.toContain('Question 1 of 1')
})

// --- where the block goes: a viewer on Remote Control is shown the turn's last text alone ----------

// `declare_wait` through its hook, on the same world as the `ask` before it.
const declareWait = async (dollar: Host<Noun>) => {
  const hook = hookOf(capture<Host<Noun>>(on => registerWait(on, new Declarations())), 'tool.call', { tool: 'mcp__orchestrator__declare_wait' })
  const out = await hook.handler(dollar, { tool: 'mcp__orchestrator__declare_wait', kind: 'operator' }, async () => ({}))
  return String(fieldsOf(out)?.['result'])
}

for (const [role, name] of [['orchestrator', 'Orch: belt [a1b2c3]'], ['coordinator', 'Coord: general [a1b2c3]'], ['auditor', 'Audit: belt [a1b2c3]']] as const) {
  test(`the ${role}'s ask puts the block in the turn's last text, and its operator wait of that turn says so again, by the question's id`, async () => {
    const { dollar, files } = world({ me: [role, name] })
    const asked = await ask(dollar, FULL)
    expect(asked.result).toMatch(/in your turn's last text, after every tool call \(declare_wait included\)/)
    const id = stored(files)[0]!.id
    const waited = await declareWait(dollar)
    expect(waited).toContain(`Wait declared: waiting: operator`)
    expect(waited).toContain(`End the turn with the block of ${id} as its last text.`)
  })
}

test('an operator wait in a later turn, on the question still open, asks for no second block', async () => {
  const { dollar } = world()
  await ask(dollar, FULL)
  askTurnStarted()
  expect(await declareWait(dollar)).toBe(`Wait declared: waiting: operator — blocks: ${FULL.blocks}. End the turn now.`)
})

test('with an older question still open, the wait names the question this turn asked, not the older one', async () => {
  const { dollar, files } = world()
  await ask(dollar, FULL)
  const older = stored(files)[0]!.id
  askTurnStarted()
  await ask(dollar, { ...FULL, subject: 'a second matter' }, new Date(NOW.getTime() + 1))
  const newer = stored(files).find(entry => entry.id !== older)!.id
  const waited = await declareWait(dollar)
  expect(waited).toContain(`End the turn with the block of ${newer} as its last text`)
  expect(waited).not.toContain(`the block of ${older}`)
})

test('an open question asked again in a later turn can be shown again, in the last text, and the wait says so', async () => {
  const { dollar, files } = world()
  await ask(dollar, FULL)
  const id = stored(files)[0]!.id
  askTurnStarted()
  const again = await ask(dollar, FULL, new Date(NOW.getTime() + 60_000))
  expect(again.result).not.toContain('the operator has it')
  expect(again.result).toContain('unless he never got its block in a turn\'s last text or you present it to him again: then write it in this turn\'s last text, after every tool call (declare_wait included)')
  expect(await declareWait(dollar)).toContain(`End the turn with the block of ${id} as its last text if you show it again.`)
  // The next turn asked nothing: the re-show is over.
  askTurnStarted()
  expect(await declareWait(dollar)).toContain('End the turn now.')
})

test('asking an open question again does not use up the turn\'s question, and the new one is the wait\'s', async () => {
  const { dollar, files } = world()
  await ask(dollar, FULL)
  const older = stored(files)[0]!.id
  askTurnStarted()
  await ask(dollar, FULL, new Date(NOW.getTime() + 1))
  expect((await ask(dollar, { ...FULL, subject: 'a second matter' }, new Date(NOW.getTime() + 2))).isError).toBeUndefined()
  const newer = stored(files).find(entry => entry.id !== older)!.id
  expect(await declareWait(dollar)).toContain(`End the turn with the block of ${newer} as its last text.`)
})

test('the same question asked again in the turn is answered by its open twin, not refused', async () => {
  const { dollar, files } = world()
  const first = await ask(dollar, FULL)
  const again = await ask(dollar, FULL, new Date(NOW.getTime() + 1))
  expect(again.isError).toBeUndefined()
  expect(again.result).toContain(`already open as ${stored(files)[0]?.id}`)
  expect(first.result).toContain('Write this block in your message as it stands')
  expect(stored(files).length).toBe(1)
})

test('two calls made together in one turn store one: the place is taken before any write is awaited', async () => {
  const { dollar, files } = world()
  const calls = await Promise.all([ask(dollar, FULL), ask(dollar, { ...FULL, subject: 'a second matter' }, new Date(NOW.getTime() + 1))])
  expect(stored(files).length).toBe(1)
  expect(calls.map(call => call.isError === true).sort()).toEqual([false, true])
})

test('a call that stores nothing leaves the turn its question: a refused field or a failed write', async () => {
  const { dollar, files } = world()
  expect((await ask(dollar, { ...FULL, question: 'no question mark' })).isError).toBe(true)
  const write = dollar.process.run
  dollar.process.run = async (argv: readonly string[]) => (argv[0] === 'mv' ? { exitCode: 1, stdout: '', stderr: 'refused' } : write(argv))
  expect((await ask(dollar, FULL)).isError).toBe(true)
  dollar.process.run = write
  expect(stored(files)).toEqual([])
  const made = await ask(dollar, FULL)
  expect(made.isError).toBeUndefined()
  expect(made.result).toContain('Write this block in your message as it stands')
})

test('a later turn asks again, the first still open: each turn\'s block reads 1 of 1', async () => {
  const { dollar, files } = world()
  const heads: string[] = []
  const head = (answer: { readonly result: string }) => heads.push(String(/Question \d+ of \d+/.exec(String(answer.result))?.[0]))
  head(await ask(dollar, FULL))
  await mounted()['turn.start'](dollar, {}, async () => undefined)
  head(await ask(dollar, { ...FULL, subject: 'a later matter' }, new Date(NOW.getTime() + 1)))
  const [first, second] = pair(stored(files).sort((a, b) => (a.at < b.at ? -1 : 1)))
  expect([first.status, second.status]).toEqual(['open', 'open'])
  expect(heads).toEqual(['Question 1 of 1', 'Question 1 of 1'])
  // A subagent's turn is not the main thread's: it starts no new place.
  await mounted()['turn.start'](dollar, { agentId: 'a-1' }, async () => undefined)
  expect((await ask(dollar, { ...FULL, subject: 'a third matter' }, new Date(NOW.getTime() + 2))).isError).toBe(true)
  expect(stored(files).length).toBe(2)
})

test('a question stored with its sender under the former role agent reads as a worker\'s', async () => {
  const { dollar, files } = world()
  await ask(dollar, FULL)
  const first = stored(files)[0]!
  const read = (role: string) => parseAsked(JSON.stringify({ ...first, sender: { ...first.sender, role } }))?.sender.role
  expect([read('agent'), read('worker'), read('coordinator')]).toEqual(['worker', 'worker', 'coordinator'])
})

test('an object ask stored is no entry of the relay\'s, and an entry of the relay\'s is no object of ask\'s', async () => {
  const { dollar, files } = world()
  await ask(dollar, FULL)
  const [text = ''] = [...files.entries()].filter(([p]) => p.startsWith(`${ROUND}/`)).map(([, t]) => t)
  expect(parseAsked(text)).not.toBeNull()
  expect(parseRoundEntry(text)).toBeNull()
  const old = JSON.stringify({ id: 'x', from: 'Orch: a', session: 's', kind: 'operator', since: 't', blocks: 'b', question: 'q', choices: [], recommendation: null, status: 'open', at: 't', answer: null })
  expect(parseRoundEntry(old)).not.toBeNull()
  expect(parseAsked(old)).toBeNull()
})

test('an invalid call stores nothing and shows nothing', async () => {
  const { dollar, files, shown } = world()
  const answer = await ask(dollar, { ...FULL, recommended: 'E' })
  expect(answer.isError).toBe(true)
  expect(stored(files)).toEqual([])
  expect(shown).toEqual([])
})

test('an agent is refused, and told to ask the session that launched it', async () => {
  const { dollar, files, shown } = world({ me: ['agent', 'Agent: a1'] })
  const answer = await ask(dollar, FULL)
  expect(answer.isError).toBe(true)
  expect(answer.result).toBe('A worker asks the session that launched it, by message.')
  expect(stored(files)).toEqual([])
  expect(shown).toEqual([])
})

for (const role of ['coordinator', 'auditor']) {
  test(`${role === 'auditor' ? 'an' : 'a'} ${role} asks, named as its row names it`, async () => {
    const { dollar, files } = world({ me: [role, `${role === 'auditor' ? 'Audit' : 'Coord'}: acme [a1b2c3]`] })
    expect((await ask(dollar, FULL)).isError).toBeUndefined()
    expect(stored(files)[0]?.sender.role).toBe(role)
  })
}

// A woken orchestrator has no row in its first turn (the measure writes it when a turn ends), and a
// row written while the walk did not finish carries no name: the name the host holds answers.
for (const [when, options] of [
  ['in its first turn, no row written yet', { me: null, walk: 'Orch: acme', session: 's-first' }],
  ['after a turn whose measure could not name it', { me: ['orchestrator', 'Orch: acme'], bare: true, walk: 'Orch: acme', session: 's-bare' }],
] as const) {
  test(`a woken orchestrator asks ${when}, named as the host names it`, async () => {
    const { dollar, files } = world(options as Options)
    const answer = await ask(dollar, FULL)
    expect(answer.isError).toBeUndefined()
    expect(stored(files)[0]?.sender).toMatchObject({ role: 'orchestrator', name: 'Orch: acme' })
    expect(answer.result).toContain(`Question 1 of 1** (${stored(files)[0]?.id})`)
  })
}

test('an agent with no row yet is still refused', async () => {
  const { dollar, files } = world({ me: null, walk: 'Agent: a1', session: 's-agent' })
  expect((await ask(dollar, FULL)).isError).toBe(true)
  expect(stored(files)).toEqual([])
})

// A session of no role asks as it is: its question carries the name it has and no role, and names it nothing else.
for (const [who, options, name] of [
  ['an operator\'s session named by no role', { me: null, walk: 'Fix the login bug', session: 's-operator' }, 'Fix the login bug'],
  ['a session with no name', { me: null, session: 's-nothing' }, 'session s-nothin'],
] as const) {
  test(`${who} asks as it is, its question stored and shown under its name with no role`, async () => {
    const { dollar, files } = world(options as Options)
    const answer = await ask(dollar, FULL)
    expect(answer.isError).toBeUndefined()
    expect(stored(files)[0]?.sender).toMatchObject({ role: NO_ROLE, name, session: options.session })
    expect(answer.result).toContain(`Question 1 of 1** (${stored(files)[0]?.id})`)
  })
}

test('a row naming an agent is refused without a walk, whatever its host names', async () => {
  const { dollar, files } = world({ me: ['agent', 'Agent: a1'], walk: 'Orch: acme', session: 's-agent-row' })
  expect((await ask(dollar, FULL)).isError).toBe(true)
  expect(stored(files)).toEqual([])
})

test('a walk that does not finish is said in the log, and the question refused', async () => {
  const { dollar, files, logs } = world({ me: null, walk: 'Orch: acme', session: 's-unfinished' })
  const run = dollar.process.run
  dollar.process.run = async (argv: readonly string[]) => (argv[0] === 'sh' && String(argv[2]).startsWith('ps -o ppid=') ? Promise.reject(new Error('ps timed out')) : run(argv))
  expect((await ask(dollar, FULL)).isError).toBe(true)
  expect(stored(files)).toEqual([])
  expect(logs.join('\n')).toMatch(/own name not walked/)
})

test('an orchestrator asks as well, its question stored and shown', async () => {
  const { dollar, files } = world({ me: ['orchestrator', 'Orch: acme [a1b2c3]'] })
  const answer = await ask(dollar, FULL)
  expect(answer.isError).toBeUndefined()
  expect(stored(files)[0]?.sender.role).toBe('orchestrator')
  expect(answer.result).toContain(`Question 1 of 1** (${stored(files)[0]?.id})`)
})

// The ✋ is an open question's: the tmux runs that set a window's state, read on a session whose row names its window.
function windowStates(w: ReturnType<typeof world>, session = 's-me'): string[] {
  const path = `${MODULE}/store/sessions/${session}`
  w.files.set(path, JSON.stringify({ ...JSON.parse(w.files.get(path)!), tmux: 'home:@1.%1', chain_owner: 'tmux:/tmp/home.sock:%1' }))
  const states: string[] = []
  const run = w.dollar.process.run
  w.dollar.process.run = async (argv: readonly string[], init?: unknown) => {
    if (argv.includes('set-option')) states.push(String(argv.at(-1)))
    return (run as (argv: readonly string[], init?: unknown) => Promise<{ exitCode: number; stdout: string; stderr: string }>)(argv, init)
  }
  return states
}

test('a question answered from the record leaves its asker\'s window as it is; one put to him sets it to asks', async () => {
  const fields = { ...FULL, urgent: undefined }
  const before = world()
  const asking = windowStates(before)
  await ask(before.dollar, fields)
  expect(asking).toEqual(['asks'])
  const first = stored(before.files)[0]!
  const recorded = world({ files: { [`${ROUND}/q-old.json`]: JSON.stringify({ ...first, id: 'q-old', sender: { ...first.sender, session: 's-old' }, status: 'answered', answer: { text: 'B', by: 'tab', at: '2026-11-10T10:00:00.000Z', settler: 'x' } }) } })
  const states = windowStates(recorded)
  expect((await ask(recorded.dollar, fields)).result).toContain('Answered from the record, not asked again')
  expect(states).toEqual([])
})

// The operator's answer already recorded (§ 4.7 d): a question of the same project asking the same,
// answered by him in a tab, the pane or through the coordinator, is answered from it and not asked again.
test('a question its project already had answered is answered from the newest record, not asked again; a message or a withdrawal is no record', async () => {
  const fields = { ...FULL, urgent: undefined }
  const before = world()
  await ask(before.dollar, fields)
  const first = stored(before.files)[0]!
  const answered = (id: string, by: string, at: string, over: Record<string, unknown> = {}) =>
    JSON.stringify({ ...first, id, sender: { ...first.sender, session: 's-old' }, status: 'answered', answer: { text: `B from ${id}`, by, at, settler: 'x' }, ...over })
  const { dollar, files, shown } = world({
    files: {
      [`${ROUND}/q-old.json`]: answered('q-old', 'tab', '2026-11-10T10:00:00.000Z'),
      [`${ROUND}/archive/q-newer.json`]: answered('q-newer', 'coordinator', '2026-11-12T10:00:00.000Z'),
      [`${ROUND}/q-message.json`]: answered('q-message', 'message', '2026-11-13T10:00:00.000Z'),
      [`${ROUND}/q-moot.json`]: answered('q-moot', 'sender', '2026-11-13T11:00:00.000Z', { status: 'withdrawn' }),
      [`${ROUND}/q-other.json`]: answered('q-other', 'tab', '2026-11-13T12:00:00.000Z', { blocks: 'another thing' }),
    },
  })
  const answer = await ask(dollar, fields)
  const mine = stored(files).find(entry => entry.sender.session === 's-me')!
  expect(mine.status).toBe('answered')
  expect(mine.answer).toEqual({ text: 'B from q-newer', by: 'coordinator', at: '2026-11-12T10:00:00.000Z', settler: 'Coord: general [a1b2c3]', record: 'q-newer' })
  expect(answer.result).toContain('Answered from the record, not asked again')
  expect(answer.result).toContain('B from q-newer')
  expect(shown).toEqual([])
})

// An identical question still open in the round is not stored a second time: the call answers with
// the entry already there and says it is not to be written again.
test('a question identical to one still open stores nothing: the open entry\'s id and block come back, to be written no more', async () => {
  const fields = { ...FULL, urgent: undefined }
  const { dollar, files, shown } = world()
  const first = await ask(dollar, fields)
  const open = stored(files)[0]!
  // Asked again later, by a successor's session: the same project, so the same question.
  const later = world({ files: Object.fromEntries(files), session: 's-successor' })
  const again = await ask(later.dollar, fields, new Date(NOW.getTime() + 60_000))
  expect(again.isError).toBeUndefined()
  expect(stored(later.files).length).toBe(1)
  expect(stored(later.files)[0]).toEqual(open)
  expect(first.result).toContain('Write this block in your message as it stands')
  expect(again.result).toContain(`already open as ${open.id}`)
  expect(again.result).toContain('do not write it again in the chat')
  expect(again.result).toContain(questionBlock(open, { i: 1, n: 1 }))
  expect(again.result).not.toContain('Write this block in your message as it stands')
  expect(shown).toEqual([])
  // The same session asking it again, in a later turn, is no other.
  const twice = await ask(dollar, fields, new Date(NOW.getTime() + 1))
  expect(stored(files).length).toBe(1)
  expect(twice.result).toContain(`already open as ${open.id}`)
})

test('a question that differs by one field, or whose twin is withdrawn or answered by a message, is stored as a new entry', async () => {
  const fields = { ...FULL, urgent: undefined }
  const before = world()
  await ask(before.dollar, fields)
  const first = stored(before.files)[0]!
  const twin = (id: string, over: Record<string, unknown>) => JSON.stringify({ ...first, id, sender: { ...first.sender, session: 's-old' }, ...over })
  const answer = { text: 'B', by: 'message', at: '2026-11-13T10:00:00.000Z', settler: 'x' }
  const { dollar, files } = world({
    files: {
      [`${ROUND}/q-withdrawn.json`]: twin('q-withdrawn', { status: 'withdrawn', answer: { ...answer, by: 'sender' } }),
      [`${ROUND}/q-message.json`]: twin('q-message', { status: 'answered', answer }),
      [`${ROUND}/q-other-project.json`]: twin('q-other-project', { sender: { ...first.sender, session: 's-old', name: 'Coord: another' } }),
      // Open, but a replica of another machine's question, or claimed by the words he typed: neither is a twin.
      [`${ROUND}/q-replica.json`]: twin('q-replica', { origin: { machine: 'box-2', address: 'box-2.local' } }),
      [`${ROUND}/q-claimed.json`]: twin('q-claimed', { claimed: { typed: 'let me think', at: '2026-11-13T10:00:00.000Z' } }),
    },
  })
  const same = await ask(dollar, fields)
  expect(same.result).toContain('Write this block in your message as it stands')
  expect(stored(files).filter(entry => entry.sender.session === 's-me').map(entry => entry.status)).toEqual(['open'])
  // A different key, now that an open entry exists, asked in a later turn: another entry, not the first's.
  askTurnStarted()
  const other = await ask(dollar, { ...fields, question: 'Which one merges last?' }, new Date(NOW.getTime() + 1))
  expect(other.result).toContain('Write this block in your message as it stands')
  expect(stored(files).filter(entry => entry.sender.session === 's-me').length).toBe(2)
})

test('an open twin does not hold back an answered record: the record still answers the new question', async () => {
  const fields = { ...FULL, urgent: undefined }
  const before = world()
  await ask(before.dollar, fields)
  const first = stored(before.files)[0]!
  const { dollar, files } = world({
    files: {
      [`${ROUND}/q-open.json`]: JSON.stringify({ ...first, id: 'q-open', sender: { ...first.sender, session: 's-old' } }),
      [`${ROUND}/q-done.json`]: JSON.stringify({ ...first, id: 'q-done', sender: { ...first.sender, session: 's-old' }, status: 'answered', answer: { text: 'b', by: 'pane', at: '2026-11-12T10:00:00.000Z', settler: 'x' } }),
    },
  })
  const answer = await ask(dollar, fields)
  expect(answer.result).toContain('Answered from the record, not asked again')
  expect(stored(files).find(entry => entry.sender.session === 's-me')?.status).toBe('answered')
})

test('words typed in a tab are a record only when they name one choice: free prose newer than a lettered answer is passed over', async () => {
  const fields = { ...FULL, urgent: undefined }
  const before = world()
  await ask(before.dollar, fields)
  const first = stored(before.files)[0]!
  const typed = (id: string, text: string, at: string) =>
    JSON.stringify({ ...first, id, sender: { ...first.sender, session: 's-old' }, status: 'answered', answer: { text, by: 'tab', at, settler: 'x' } })
  const { dollar, files } = world({
    files: {
      [`${ROUND}/q-lettered.json`]: typed('q-lettered', 'b', '2026-11-10T10:00:00.000Z'),
      [`${ROUND}/q-prose.json`]: typed('q-prose', 'hold on, look at the logs first', '2026-11-12T10:00:00.000Z'),
    },
  })
  await ask(dollar, fields)
  const mine = stored(files).find(entry => entry.sender.session === 's-me')!
  expect(mine.answer).toMatchObject({ text: 'b', by: 'tab', record: 'q-lettered' })
})

// His answer typed in the asker's own tab (§ 4.3): a prompt naming a choice of an open question claims
// it, which leaves the pane at once; the turn's end answers it with his words, unless its operator
// wait keeps it. Words that name no choice claim nothing, and the question stays open and drawn.
test('a prompt he types claims only the one open question whose choice it names, and the turn\'s end answers that question with his words', async () => {
  const { dollar, files } = world()
  await ask(dollar, { ...FULL, urgent: undefined })
  askTurnStarted()
  await ask(dollar, { ...FULL, urgent: undefined, subject: 'tag order' })
  askTurnStarted()
  await ask(dollar, { ...FULL, urgent: undefined, subject: 'release yes or no', choice_a: 'Yes', choice_b: 'No', choice_c: undefined, recommended: 'A' })
  const bySubject = (subject: string) => stored(files).find(entry => entry.subject === subject)!
  const [first, second, yesNo] = [bySubject('merge order of acme/app#1'), bySubject('tag order'), bySubject('release yes or no')]
  // A model's own prompt, or a command, claims nothing.
  expect(await claimAsked(dollar, 'model', 'B')).toEqual([])
  expect(await claimAsked(dollar, 'composer', '/compact')).toEqual([])
  // Free words name no choice: they claim nothing, and the three questions stay open and drawn.
  expect(await claimAsked(dollar, 'composer', '  B, and tag it after  ', NOW)).toEqual([])
  expect(stored(files).every(entry => entry.status === 'open' && entry.claimed === undefined)).toBe(true)
  expect(askedGroups(stored(files)).flat().length).toBe(3)
  // A choice's text names the one question it belongs to; a letter that two open questions both offer names neither.
  expect(await claimAsked(dollar, 'composer', ' No ', NOW)).toEqual([yesNo.id])
  expect(await claimAsked(dollar, 'composer', ' B ', NOW)).toEqual([])
  expect(stored(files).find(entry => entry.id === yesNo.id)?.claimed?.typed).toBe('No')
  expect(askedGroups(stored(files)).flat().map(entry => entry.id).sort()).toEqual([first.id, second.id].sort())
  await settleClaimed(dollar, [], new Date('2026-11-14T15:01:00Z'))
  const after = new Map(stored(files).map(entry => [entry.id, entry]))
  expect(after.get(yesNo.id)).toMatchObject({ status: 'answered', answer: { text: 'No', by: 'tab', at: '2026-11-14T15:01:00.000Z', settler: 'Coord: general [a1b2c3]' } })
  expect(after.get(yesNo.id)!.claimed).toBeUndefined()
  for (const open of [first, second]) {
    expect(after.get(open.id)).toMatchObject({ status: 'open' })
    expect(after.get(open.id)!.claimed).toBeUndefined()
  }
})

// The kept question's reopening is written first; when that write fails it stays claimed, and the
// close that follows still leaves it: the wait keeps it, his words answer it at no turn's end.
test('a question the wait keeps whose reopening cannot be written is never answered by the turn\'s end', async () => {
  const { dollar, files, logs } = world()
  await ask(dollar, { ...FULL, urgent: undefined })
  const kept = stored(files)[0]!
  await claimAsked(dollar, 'composer', 'B', NOW)
  const run = dollar.process.run
  let refused = 0
  dollar.process.run = async (argv: readonly string[]) => {
    if (argv[0] === 'mv' && argv[3] === `${ROUND}/${kept.id}.json` && refused++ === 0) return { exitCode: 1, stdout: '', stderr: 'refused' }
    return run(argv)
  }
  await settleClaimed(dollar, [kept.id], new Date('2026-11-14T15:01:00Z'))
  expect(stored(files)[0]).toMatchObject({ status: 'open', claimed: { typed: 'B' } })
  expect(logs.some(line => line.includes(`${kept.id} answered in its asker's tab`))).toBe(false)
})

test('no answer typed in a session\'s own tab writes a consent file, its letter included', async () => {
  const consent = { consent_kind: 'auto-merge', consent_repo: 'acme/app', choice_a: 'Accorder', choice_b: 'Refuser', choice_c: undefined, recommended: 'A' }
  const records = async (me: [string, string], typed: string) => {
    const { dollar, files } = world({ me })
    await ask(dollar, { ...FULL, urgent: undefined, ...consent })
    await claimAsked(dollar, 'composer', typed, NOW)
    await settleClaimed(dollar, [], NOW)
    return {
      consent: [...files.entries()].filter(([p]) => p.includes('/consents/acme/app/')).map(([, text]) => JSON.parse(text).answer),
      status: stored(files)[0]?.status,
    }
  }
  for (const me of [['coordinator', 'Coord: general [a1b2c3]'], ['orchestrator', 'Orch: belt [a1b2c3]']] as [string, string][]) {
    // A letter or a choice's text answers the question, and records no consent.
    for (const typed of ['A', 'a) Accorder', 'Accorder', 'Refuser']) expect(await records(me, typed)).toEqual({ consent: [], status: 'answered' })
    // Words that name no choice leave the question open, and record no consent.
    for (const typed of ['Accorder la dispense et fusionner, merci', "Ok Accorder pour l'auto-merge !!! \n\nLAnce le push forcé go !", 'Accorder ?', 'Accorder pour acme/other']) {
      expect(await records(me, typed)).toEqual({ consent: [], status: 'open' })
    }
  }
})

test('cut words that name no choice grant nothing, whatever their first line says: they claim no question, so no consent is recorded', async () => {
  const consent = { consent_kind: 'auto-merge', consent_repo: 'acme/app', choice_a: 'Accorder', choice_b: 'Refuser', choice_c: undefined, recommended: 'A' }
  const { dollar, files } = world({ me: ['coordinator', 'Coord: general [a1b2c3]'] })
  await ask(dollar, { ...FULL, urgent: undefined, ...consent })
  const long = `Accorder l'auto-merge !\n\n${'Lance le push forcé et range les logs. '.repeat(14)}\nMais seulement si la CI est verte, sinon annule tout.`
  expect(long.length).toBeGreaterThan(500)
  expect(await claimAsked(dollar, 'composer', long, NOW)).toEqual([])
  await settleClaimed(dollar, [], NOW)
  expect(stored(files)[0]).toMatchObject({ status: 'open' })
  expect(stored(files)[0]!.claimed).toBeUndefined()
  expect([...files.keys()].filter(p => p.includes('/consents/acme/app/'))).toEqual([])
})

test('a choice whose text is longer than 500 characters is claimed by it, and stored whole', async () => {
  const { dollar, files } = world()
  const long = `Relancer le lot de tests ${'sans attendre la revue '.repeat(24)}`.trim()
  expect(long.length).toBeGreaterThan(500)
  await ask(dollar, { ...FULL, urgent: undefined, choice_a: long, recommended: 'A' })
  expect(await claimAsked(dollar, 'composer', long, NOW)).toHaveLength(1)
  expect(stored(files)[0]?.claimed?.typed).toBe(long)
  await settleClaimed(dollar, [], NOW)
  expect(stored(files)[0]).toMatchObject({ status: 'answered' })
})

test('his free words typed in place of a choice leave the question open and drawn for its asker, and record no consent', async () => {
  const consent = { consent_kind: 'auto-merge', consent_repo: 'acme/app', choice_a: 'Accorder', choice_b: 'Refuser', choice_c: undefined, recommended: 'A' }
  const { dollar, files } = world({ me: ['orchestrator', 'Orch: belt [a1b2c3]'] })
  await ask(dollar, { ...FULL, urgent: undefined, ...consent })
  const typedWords = "Ok Accorder pour l'auto-merge !!!\n\nLAnce le push forcé go !"
  expect(await claimAsked(dollar, 'composer', typedWords, NOW)).toEqual([])
  await settleClaimed(dollar, [], NOW)
  expect(stored(files)[0]).toMatchObject({ status: 'open' })
  expect(stored(files)[0]!.claimed).toBeUndefined()
  expect(askedGroups(stored(files)).flat().length).toBe(1)
  expect([...files.keys()].filter(p => p.includes('/consents/acme/app/')).length).toBe(0)
  // Its asker then settles it with his words, here: answered with them, and no consent recorded.
  await settle(dollar, { id: stored(files)[0]!.id, outcome: 'answered-here', text: typedWords, author: null, work: null }, NOW)
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: typedWords } })
  expect([...files.keys()].filter(p => p.includes('/consents/acme/app/')).length).toBe(0)
})

test('a question without choices stays open against his free words, and only its asker closes it', async () => {
  const { dollar, files } = world({ me: ['orchestrator', 'Orch: belt [a1b2c3]'] })
  await ask(dollar, { subject: 'release tag', context: FULL.context, question: 'Tag the release now?', blocks: 'acme/app#1' })
  expect(stored(files)[0]?.choices).toEqual([])
  expect(await claimAsked(dollar, 'composer', 'yes, tag it', NOW)).toEqual([])
  await settleClaimed(dollar, [], NOW)
  expect(stored(files)[0]).toMatchObject({ status: 'open' })
  expect(stored(files)[0]!.claimed).toBeUndefined()
  expect(askedGroups(stored(files)).flat().length).toBe(1)
  await settle(dollar, { id: stored(files)[0]!.id, outcome: 'answered-here', text: 'yes, tag it', author: null, work: null }, NOW)
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'yes, tag it' } })
})

test('a subagent\'s call is refused', async () => {
  const { dollar, files } = world()
  expect((await ask(dollar, { ...FULL, agentId: 'agent-1' })).isError).toBe(true)
  expect(stored(files)).toEqual([])
})

test('an id is safe as a file name and differs by instant and draw', () => {
  expect(askId('a/b c', NOW, 0)).toBe(`q-a_b_c-${NOW.getTime().toString(36)}-0000`)
  expect(askId('s', NOW, 0.5)).not.toBe(askId('s', NOW, 0.25))
})

// --- registration -------------------------------------------------------------------------------

function mounted() {
  const hooks = capture(registerQuestion)
  const tool = `mcp__orchestrator__${ASK_TOOL}`
  return {
    'session.start': (dollar: Host<Noun>, e: Events['session.start'], next: Next<Events['session.start']>) => hookOf(hooks, 'session.start', {}).handler(dollar, e, next),
    'turn.start': (dollar: Host<Noun>, e: Events['turn.start'], next: Next<Events['turn.start']>) => hookOf(hooks, 'turn.start', {}).handler(dollar, e, next),
    'prompt.submit': (dollar: Host<Noun>, e: Events['prompt.submit'], next: Next<Events['prompt.submit']>) => hookOf(hooks, 'prompt.submit', {}).handler(dollar, e, next),
    'turn.complete': (dollar: Host<Noun>, e: Events['turn.complete'], next: Next<Events['turn.complete']>) => hookOf(hooks, 'turn.complete', {}).handler(dollar, e, next),
    // The tool's hook answers the call itself: nothing beneath it is called.
    [`tool.call:${tool}`]: (dollar: Host<Noun>, e: Events['tool.call']) => hookOf(hooks, 'tool.call', { tool }).handler(dollar, e, async () => { throw new Error('the tool calls nothing beneath') }),
  }
}

test('the tool is registered with flat fields only, and answers its calls', async () => {
  const { dollar, files } = world()
  const registered: ToolSpec[] = []
  dollar.tool.register = async (spec: ToolSpec) => { registered.push(spec) }
  const handlers = mounted()
  await handlers['session.start'](dollar, { cwd: '/w' }, async () => undefined)
  expect(registered.map(spec => spec.name)).toEqual([ASK_TOOL])
  const properties = fieldsOf(registered[0]?.inputSchema?.['properties']) ?? {}
  expect(Object.values(properties).every(p => fieldsOf(p)?.['type'] !== 'object' && fieldsOf(p)?.['type'] !== 'array')).toBe(true)
  expect(Object.keys(properties).sort()).toEqual(['blocks', 'choice_a', 'choice_b', 'choice_c', 'choice_d', 'choice_e', 'context', 'multi', 'question', 'recommended', 'subject', 'urgent', 'why'])
  await handlers[`tool.call:mcp__orchestrator__${ASK_TOOL}`](dollar, FULL)
  expect(stored(files).length).toBe(1)
})

test('his prompt in the tab claims through the hook, and the turn\'s end answers, keeping what its declared operator wait waits on', async () => {
  const { dollar, files } = world()
  await ask(dollar, { ...FULL, urgent: undefined })
  const entry = stored(files)[0]!
  const handlers = mounted()
  const next = async (x: unknown) => x
  await handlers['prompt.submit'](dollar, { origin: { kind: 'composer' }, text: 'B' }, next)
  expect(stored(files)[0]?.claimed?.typed).toBe('B')
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare({ kind: 'operator', blocks: entry.blocks, asked: [entry.id] })
  await handlers['turn.complete'](dollar, { reason: 'answer', answer: 'Noted.' }, next)
  expect(stored(files)[0]).toMatchObject({ status: 'open' })
  expect(stored(files)[0]?.claimed).toBeUndefined()
  await handlers['prompt.submit'](dollar, { origin: { kind: 'composer' }, text: 'B' }, next)
  DECLARATIONS.turnStarted()
  await handlers['turn.complete'](dollar, { reason: 'answer', answer: 'Merging acme/app#2 first.' }, next)
  expect(stored(files)[0]).toMatchObject({ status: 'answered', answer: { text: 'B', by: 'tab' } })
})

// --- the pane's lines ---------------------------------------------------------------------------

const asked = (session: string, name: string, at: string, over: Partial<Asked> = {}): Asked => ({
  v: ASK_VERSION, id: `q-${session}-${at}`, sender: { session, name, role: 'orchestrator', machine: 'box-1' },
  subject: `subject of ${at}`, context: 'what is known', ask: 'Which?', choices: [{ letter: 'A', text: 'one' }, { letter: 'B', text: 'two' }],
  recommended: 'B', why: 'cheaper', blocks: 'acme/app#1', status: 'open', at, answer: null, seq: 1, ...over,
})

test('the open questions are grouped by asker, the askers with an urgent one first, each group\'s urgent first, then in the order asked', () => {
  const entries = [
    asked('s1', 'Orch: one', '2026-11-14T10:00:00Z'),
    asked('s2', 'Orch: two', '2026-11-14T10:01:00Z'),
    asked('s1', 'Orch: one', '2026-11-14T10:02:00Z'),
    asked('s3', 'Audit: three', '2026-11-14T10:03:00Z', { urgent: true }),
    asked('s2', 'Orch: two', '2026-11-14T10:04:00Z', { status: 'answered' }),
    asked('s2', 'Orch: two', '2026-11-14T10:05:00Z', { urgent: true }),
  ]
  expect(askedGroups(entries).map(group => group.map(entry => entry.id))).toEqual([
    ['q-s3-2026-11-14T10:03:00Z'],
    ['q-s2-2026-11-14T10:05:00Z', 'q-s2-2026-11-14T10:01:00Z'],
    ['q-s1-2026-11-14T10:00:00Z', 'q-s1-2026-11-14T10:02:00Z'],
  ])
})

test('the pane draws one question only, the first in its order: its asker once, then its fields, the recommended choice marked, no numbering', () => {
  const lines = askedLines([
    asked('s1', 'Orch: one', '2026-11-14T10:00:00Z'),
    asked('s1', 'Orch: one', '2026-11-14T10:02:00Z', { choices: [], recommended: null, why: null, urgent: true }),
  ])
  expect(lines).toEqual([
    { text: 'Orch: one · orchestrator · box-1', look: 'asker', indent: 0 },
    { text: 'Urgent — subject of 2026-11-14T10:02:00Z', look: 'subject', indent: 2 },
    { text: 'what is known', look: 'context', indent: 4 },
    { text: 'Which?', look: 'question', indent: 4 },
    { text: 'Blocks: acme/app#1', look: 'label', indent: 4 },
  ])
  expect(askedLines([asked('s1', 'Orch: one', '2026-11-14T10:00:00Z')]).slice(4)).toEqual([
    { text: '[A] one', look: 'choice', indent: 4 },
    { text: '[B] two  ★', look: 'recommended', indent: 4 },
    { text: '★ Recommendation: B — cheaper', look: 'plain', indent: 4 },
    { text: 'Blocks: acme/app#1', look: 'label', indent: 4 },
  ])
  expect(askedLines([])).toEqual([])
})

test('of three open questions from two askers, the later asker\'s one urgent, the pane draws the urgent one, then the earliest of the rest once it is closed', () => {
  const entries = [
    asked('s1', 'Orch: one', '2026-11-14T10:00:00Z'),
    asked('s1', 'Orch: one', '2026-11-14T10:02:00Z'),
    asked('s2', 'Orch: two', '2026-11-14T10:03:00Z', { urgent: true }),
  ]
  const drawn = (list: readonly Asked[]) => askedLines(list).filter(line => line.look === 'subject' || line.look === 'asker').map(line => line.text)
  expect(drawn(entries)).toEqual(['Orch: two · orchestrator · box-1', 'Urgent — subject of 2026-11-14T10:03:00Z'])
  const settled = entries.map(entry => (entry.urgent ? { ...entry, status: 'answered' as const } : entry))
  expect(drawn(settled)).toEqual(['Orch: one · orchestrator · box-1', 'subject of 2026-11-14T10:00:00Z'])
})

test('a session of no role closes the question it asked, not one another session asked, and no work is put on a list', async () => {
  const { dollar, files } = world({ me: null, walk: 'Fix the login bug', session: 's-operator' })
  await ask(dollar, FULL)
  const own = stored(files)[0]!
  const path = [...files.keys()].find(p => p.startsWith(`${ROUND}/`))!
  // Another session's question, in the same round.
  files.set(`${ROUND}/q-other.json`, JSON.stringify({ ...own, id: 'q-other', sender: { ...own.sender, session: 's-else', name: 'Orch: acme', role: 'orchestrator' } }))
  const refused = await settle(dollar, { id: 'q-other', outcome: 'answered-here', text: 'yes', author: null, work: null }, NOW)
  expect(refused.isError).toBe(true)
  expect(refused.result).toBe('q-other is not a question this session asked: nothing changed.')
  const done = await settle(dollar, { id: own.id, outcome: 'answered-here', text: 'yes, tag it', author: null, work: 'tag the release' }, NOW)
  expect(done.isError).toBeUndefined()
  expect(done.result).not.toContain('to-do')
  expect(parseAsked(files.get(path) ?? '')?.status ?? 'archived').not.toBe('open')
})

test('a question a session of no role asked is drawn in the pane as any other, under its name and its machine alone', () => {
  const sender = { session: 's9', name: 'Fix the login bug', role: NO_ROLE, machine: 'box-1' }
  const entries = [asked('s1', 'Orch: one', '2026-11-14T10:00:00Z'), asked('s9', 'Fix the login bug', '2026-11-14T10:01:00Z', { sender, urgent: true })]
  // Read back as the store holds it: a role no keeper carries is no reason to drop the entry.
  const read = entries.map(entry => parseAsked(JSON.stringify(entry))!)
  expect(askedGroups(read).map(group => group.map(entry => entry.sender.name))).toEqual([['Fix the login bug'], ['Orch: one']])
  expect(askedLines(read).slice(0, 2)).toEqual([
    { text: 'Fix the login bug · box-1', look: 'asker', indent: 0 },
    { text: 'Urgent — subject of 2026-11-14T10:01:00Z', look: 'subject', indent: 2 },
  ])
})

// --- a stop on his order, put back to him ---------------------------------------------------------

const STOP = '« arrête-toi et réponds-moi », 23/12 à 17 h 12'
const STOPS = `${MODULE}/store/stops/s-me`
const BELT: [string, string] = ['orchestrator', 'Orch: belt [a1b2c3]']
const T0 = NOW.getTime()
const kept = (files: Map<string, string>): unknown => (files.get(STOPS) ? JSON.parse(files.get(STOPS)!) : null)
const answer = (files: Map<string, string>, id: string, text: string) => {
  const path = `${ROUND}/${id}.json`
  files.set(path, JSON.stringify({ ...JSON.parse(files.get(path)!), status: 'answered', answer: { text, by: 'pane', at: NOW.toISOString(), settler: 'Coord: general [a1b2c3]' } }))
}

test('his own words date the exchange, and what reaches the session from anyone else dates nothing', () => {
  const declarations = new Declarations()
  expect(declarations.spokeAt()).toBe(null)
  declarations.heard(true, 1000)
  declarations.heard(false, 2000)
  expect(declarations.spokeAt()).toBe(1000)
})

test('a stop whose exchange is over is asked back to him in the session\'s name: two choices, none recommended, read back whole', async () => {
  const { dollar, files, logs, timers } = world({ me: BELT })
  const id = await stopDeclared(dollar, STOP, T0 - EXCHANGE_MS, NOW)
  const [entry] = stored(files)
  expect(entry?.id).toBe(id)
  expect(entry?.sender.name).toBe(BELT[1])
  expect(entry?.sender.role).toBe('orchestrator')
  expect(entry?.status).toBe('open')
  expect(entry?.context).toContain(STOP)
  expect(entry?.choices.map(choice => choice.letter)).toEqual(['A', 'B'])
  expect(entry?.recommended).toBe(null)
  expect(parseAsked(JSON.stringify(entry))).toEqual(entry)
  expect(questionBlock(entry!, { i: 1, n: 1 })).toContain('_Question_ : Cet ordre tient-il encore ?')
  expect(kept(files)).toEqual({ asked: id })
  expect(timers).toEqual([])
  expect(logs.some(line => line.includes(`its stop on his order asked back to him as ${id}`))).toBe(true)
  // A later turn that ends on the same stop asks nothing more, whatever his last words' date.
  expect(await stopDeclared(dollar, STOP, null, new Date(T0 + 1))).toBe(null)
  expect(stored(files).length).toBe(1)
  expect(stopQuestion(BELT[1], STOP).blocks).toBe(`le travail de ${BELT[1]}`)
})

test('a stop ordered within the exchange is kept, and asked back by its timer when the exchange ends, a reload of the module between the two included', async () => {
  const { dollar, files, timers } = world({ me: BELT })
  expect(await stopDeclared(dollar, STOP, T0 - 5 * 60_000, NOW)).toBe(null)
  expect(stored(files)).toEqual([])
  expect(kept(files)).toEqual({ due: T0 + EXCHANGE_MS - 5 * 60_000, blocks: STOP })
  expect(timers.map(timer => timer.ms)).toEqual([EXCHANGE_MS - 5 * 60_000])
  // The session's start after a reload reads what was kept: not due, it arms again; due, it asks.
  expect(await stopDue(dollar, new Date(T0 + 60_000))).toBe(null)
  expect(timers.map(timer => timer.ms)).toEqual([EXCHANGE_MS - 5 * 60_000, EXCHANGE_MS - 6 * 60_000])
  // The first timer is no longer the one armed: it asks nothing. The second asks once its time has come.
  await timers[0]!.run()
  expect(stored(files)).toEqual([])
  const id = await stopDue(dollar, new Date(T0 + EXCHANGE_MS))
  expect(stored(files).map(entry => entry.id)).toEqual([id!])
  expect(kept(files)).toEqual({ asked: id })
  expect(await stopDue(dollar, new Date(T0 + 2 * EXCHANGE_MS))).toBe(null)
})

test('a stop kept within the exchange and declared again once the module no longer knows his words waits for the time kept', async () => {
  const { dollar, files, timers } = world({ me: BELT })
  expect(await stopDeclared(dollar, STOP, T0 - 5 * 60_000, NOW)).toBe(null)
  // The module reloaded: the turn that declares the same stop again gives no date for his words.
  expect(await stopDeclared(dollar, STOP, null, new Date(T0 + 60_000))).toBe(null)
  expect(stored(files)).toEqual([])
  expect(kept(files)).toEqual({ due: T0 + EXCHANGE_MS - 5 * 60_000, blocks: STOP })
  expect(timers.map(timer => timer.ms)).toEqual([EXCHANGE_MS - 5 * 60_000, EXCHANGE_MS - 6 * 60_000])
  expect(stopQuestion(BELT[1], STOP).context).not.toContain('min')
})

test('a stop with no word of his known, as after a reload, is asked back at once', async () => {
  const { dollar, files } = world({ me: BELT })
  expect(await stopDeclared(dollar, STOP, null, NOW)).not.toBe(null)
  expect(stored(files).length).toBe(1)
})

test('a stop kept that stands no longer is asked of nobody', async () => {
  const { dollar, files } = world({ me: BELT })
  await stopDeclared(dollar, STOP, T0, NOW)
  await stopLifted(dollar)
  expect(kept(files)).toBe(null)
  expect(await stopDue(dollar, new Date(T0 + EXCHANGE_MS))).toBe(null)
  expect(stored(files)).toEqual([])
})

test('a worker\'s stop is asked of nobody: it asks the session that launched it', async () => {
  const { dollar, files } = world({ me: ['worker', 'Work: belt c1'] })
  expect(await stopDeclared(dollar, STOP, null, NOW)).toBe(null)
  expect(stored(files)).toEqual([])
})

test('his words in the session\'s own tab withdraw the question of its stop, and a later stop is asked again', async () => {
  const { dollar, files } = world({ me: BELT })
  const id = await stopDeclared(dollar, STOP, null, NOW)
  await stopSpoken(dollar, NOW)
  const [entry] = stored(files)
  expect(entry?.status).toBe('withdrawn')
  expect(entry?.answer?.text).toBe(STOP_SPOKEN)
  expect(kept(files)).toBe(null)
  const again = await stopDeclared(dollar, STOP, null, new Date(T0 + 1))
  expect(again).not.toBe(null)
  expect(again).not.toBe(id)
  // A stop only kept, or none: his words withdraw nothing.
  const { dollar: other, files: none } = world({ me: BELT })
  await stopDeclared(other, STOP, T0, NOW)
  await stopSpoken(other, NOW)
  expect(kept(none)).toBe(null)
  expect(stored(none)).toEqual([])
})

test('a stop asked whose question he closed is kept no longer once the stop stands no more: the next stop is asked on its own', async () => {
  const { dollar, files } = world({ me: BELT })
  const id = (await stopDeclared(dollar, STOP, null, NOW))!
  // While its question is open, a turn that ends on no stop keeps it.
  await stopLifted(dollar)
  expect(kept(files)).toEqual({ asked: id })
  // He answers to go on; a reload had emptied the module of the stop, so nothing marked it ended. The session works again.
  answer(files, id, 'A')
  await stopLifted(dollar)
  expect(kept(files)).toBe(null)
  const next = await stopDeclared(dollar, STOP, null, new Date(T0 + 60_000))
  expect(next).not.toBe(null)
  expect(next).not.toBe(id)
})

test('his answer to the question of a stop ends the stop once, and no stop is asked back again until he speaks in the tab', async () => {
  const { dollar, files } = world({ me: BELT })
  expect(await stopAnswered(dollar)).toBe(false)
  const id = (await stopDeclared(dollar, STOP, null, NOW))!
  expect(await stopAnswered(dollar)).toBe(false)
  answer(files, id, 'B')
  expect(await stopAnswered(dollar)).toBe(true)
  expect(kept(files)).toEqual({ asked: id, ended: true })
  expect(await stopAnswered(dollar)).toBe(false)
  expect(await stopDeclared(dollar, STOP, null, new Date(T0 + 1))).toBe(null)
  // His words then withdraw nothing, the question being closed, and free the next stop.
  await stopSpoken(dollar, NOW)
  expect(stored(files)[0]?.status).toBe('answered')
  expect(await stopDeclared(dollar, STOP, null, new Date(T0 + 2))).not.toBe(null)
})

test('through the hooks: a turn that ends on a stop within the exchange asks nothing, the same stop once he has left is put to him, and his answer ends it', async () => {
  const { dollar, files, timers } = world({ me: BELT })
  const handlers = mounted()
  const next = async (x: unknown) => x
  const ends = () => handlers['turn.complete'](dollar, {} as Events['turn.complete'], next)
  DECLARATIONS.heard(true)
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare({ kind: 'stopped', blocks: STOP })
  await ends()
  expect(stored(files)).toEqual([])
  expect(timers.length).toBe(1)
  // His last words are now as old as the bound: the same stop, at a later turn's end, is put to him, once.
  DECLARATIONS.heard(true, Date.now() - EXCHANGE_MS)
  DECLARATIONS.declare({ kind: 'stopped', blocks: STOP })
  await ends()
  await ends()
  expect(stored(files).map(entry => entry.subject)).toEqual(['Arrêt sur ton ordre'])
  // His answer closes the question: the next turn's start ends the stop that stood.
  answer(files, stored(files)[0]!.id, 'A')
  expect(DECLARATIONS.standing()?.kind).toBe('stopped')
  await handlers['turn.start'](dollar, {} as Events['turn.start'], next)
  expect(DECLARATIONS.standing()).toBe(null)
  // His words typed in the tab empty what was kept.
  await handlers['prompt.submit'](dollar, { text: 'reprends', origin: { kind: 'composer' } } as unknown as Events['prompt.submit'], next)
  expect(kept(files)).toBe(null)
  DECLARATIONS.turnStarted()
})
