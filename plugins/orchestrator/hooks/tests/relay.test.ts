// hooks/tests/relay.test.ts
// An orchestrator's end of turn read by the module (relay.ts, wired in supervision.ts):
// the machine line parsed into the row's wait fields, one entry in the round of a
// coordinator on this machine per wait, one report to a coordinator on another, none
// twice, none without a coordinator, none from a session that is no orchestrator, and a
// write or a send that fails never holding the turn's end.
import { expect, test } from 'claude-code/testing'
import { declaredWait, waitPatch, fingerprint, relayText, coordinatorOf, waitLabel, waitParts, heldQuestion, openQuestions, confirmsTakeover, RELAY_CAP } from '../relay.ts'
import { roundEntry, type RoundEntry } from '../round.ts'
import { hostsOf, keptText, settledText, successorText, parseSessionRow, paneRows, withWait, writeSession, readSessions, leaveOwnRow, proseNotices, readRemoteRows, standstillLines, ALREADY_ANSWERED, ANSWER_RESEND_MS, WORKS_AGAIN, HANDED_ON, type SessionRow } from '../supervision.ts'
import { register } from '../register.ts'
import { answerAskedFromPane, askTurnStarted, callAsk, clearFailed, moveAsked, settle, withdrawAsked } from '../question.ts'
import { callTodo } from '../todo.ts'
import { sentToCoordinator } from '../resting.ts'
import { armInboxDue, forgetInboxTimer, INBOX_EVERY_MS, TODO_INBOX_EVERY_MS, readInbox, resendReplies } from '../remote-asked.ts'
import { forgetPulls, PULL_CAP_MS, PULL_COMMAND, PULL_EVERY_MS, pullRemoteAsked, readInboxLines, REMOTE_SHELL, TAKEN_BOUND_MS } from '../remote-pull.ts'
import { DECLARATIONS } from '../wait.ts'
import { parseRemoteRow, ROW_MARKER, REMOTE_STALE_AFTER_MS, ROW_REFRESH_MS, withRemote, withRemoteWorkers, workerViews } from '../remote-row.ts'
import type { DeclaredWait } from '../stop-gate.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hookOf, hooksOn, hostOf, type Captured } from '../../core/capture.ts'
import { fieldsOf, type Events, type Host, type Noun, type ProcessRunInit, type SessionSendResult } from '../../core/host.ts'
import { parseQ } from '../remote-round.ts'

const HOME = '/tmp/h'
const ROW = `${HOME}/.claude/claude-orchestrator/store/sessions/s-one`
const WAIT = `${HOME}/.claude/claude-orchestrator/store/waits/s-one`
const RECORD = `${HOME}/.claude/claude-orchestrator/coordinator.json`
const LEARNT = `${HOME}/.claude/claude-orchestrator/store/coordinator-learnt`
const ROUND = `${HOME}/.claude/claude-orchestrator/round`
const QUESTION = 'Question 1 of 1 — merge the scraper pull request now?\n_Context._ It is green.'

function answerOf(question: string, line: string): string {
  return `${question}\n\n${line}\n`
}

// A test's turn as its model ends it: the wait its last line names is the one it declared
// (declare_wait), and the line is no part of the answer the relay reads.
function declaredOf(answer: string): { wait: DeclaredWait | null; text: string } {
  const lines = answer.replace(/\s+$/, '').split('\n')
  const last = (lines.at(-1) ?? '').replace(/\*/g, '').trim()
  const text = lines.slice(0, -1).join('\n').trim()
  const operator = /^waiting:\s*operator\s*(\(urgent\)\s*)?(?:—|–|--|-)\s*blocks:\s*(.*)$/i.exec(last)
  if (operator) return { wait: { kind: 'operator', blocks: (operator[2] ?? '').trim(), ...(operator[1] ? { urgent: true as const } : {}) }, text }
  if (/^waiting:\s*done$/i.test(last)) return { wait: { kind: 'done', blocks: '' }, text }
  const deferred = /^waiting:\s*deferred\s*(?:—|–|--|-)\s*(.+)$/i.exec(last)
  if (deferred) return { wait: { kind: 'deferred', blocks: (deferred[1] ?? '').trim() }, text }
  return { wait: null, text: answer }
}
const parseWait = (answer: string) => {
  const declared = declaredOf(answer)
  return declaredWait(declared.wait, declared.text)
}

// A turn that ends on the closing proposal: the relay's one round entry.
const PROPOSAL = answerOf('Everything merged.', 'waiting: done')

// --- the pure half ------------------------------------------------------------------------

test('the declared wait is the relay\'s: the operator with what it blocks, or done, the answer its question', () => {
  expect(declaredWait({ kind: 'operator', blocks: 'phase 3' }, `${QUESTION}\n`)).toEqual({ kind: 'operator', blocks: 'phase 3', question: QUESTION })
  expect(declaredWait({ kind: 'done', blocks: '' }, 'All merged.')).toEqual({ kind: 'done', question: 'All merged.' })
  expect(declaredWait({ kind: 'operator', blocks: 'x', urgent: true }, QUESTION)).toEqual({ kind: 'operator', blocks: 'x', question: QUESTION, urgent: true })
  // No declaration is no wait, whatever the answer's last line says; the deferred ending asks him nothing.
  expect(declaredWait(null, answerOf('All merged.', 'waiting: done'))).toBeNull()
  expect(declaredWait({ kind: 'deferred', blocks: 'row 5, G5, G6' }, 'Nothing left to move.')).toBeNull()
  expect(declaredWait({ kind: 'stopped', blocks: '« tu arrêtes » 10:44' }, 'Stopped.')).toBeNull()
})

test('the row fields: the wait since now, kept while the same wait lasts', () => {
  const wait = parseWait(answerOf(QUESTION, 'waiting: operator — blocks: phase 3'))!
  const first = waitPatch(null, wait, '2026-10-14T10:00:00.000Z')
  expect(first).toEqual({ waiting: 'operator', blocks: 'phase 3', waiting_since: '2026-10-14T10:00:00.000Z' })
  const row = { ...first }
  expect(waitPatch(row, wait, '2026-10-14T10:05:00.000Z').waiting_since).toBe('2026-10-14T10:00:00.000Z')
  const other = parseWait(answerOf(QUESTION, 'waiting: operator — blocks: phase 4'))!
  expect(waitPatch(row, other, '2026-10-14T10:05:00.000Z').waiting_since).toBe('2026-10-14T10:05:00.000Z')
})

test('the fingerprint is the wait and its line, never the progress written above it', () => {
  const a = parseWait(answerOf(QUESTION, 'waiting: operator — blocks: phase 3'))!
  const b = parseWait(answerOf('The review of #12 has started.', 'waiting: operator — blocks: phase 3'))!
  const c = parseWait(answerOf(QUESTION, 'waiting: operator — blocks: phase 4'))!
  expect(fingerprint(a)).toBe(fingerprint(b))
  expect(fingerprint(a)).not.toBe(fingerprint(c))
  expect(fingerprint({ kind: 'delivered', blocks: 'PR #12', question: 'head abc' }))
    .not.toBe(fingerprint({ kind: 'delivered', blocks: 'PR #12', question: 'head def' }))
})

test('the report: a header naming the session and its wait, then the question, cut past the cap and said', () => {
  const wait = parseWait(answerOf(QUESTION, 'waiting: operator — blocks: phase 3'))!
  expect(relayText('Orch: belt', wait, '2026-10-14T10:00:00.000Z')).toBe(
    `[module] Orch: belt waits for the operator since 2026-10-14T10:00:00.000Z — blocks: phase 3\nreply with SendMessage to: Orch: belt\n\n${QUESTION}`)
  const long = parseWait(answerOf('x'.repeat(RELAY_CAP + 10), 'waiting: operator — blocks: phase 3'))!
  const text = relayText('Orch: belt', long, 'T')
  expect(text).toContain(`[cut at ${RELAY_CAP} of ${RELAY_CAP + 10} characters]`)
  expect(text.length).toBeLessThan(RELAY_CAP + 200)
  expect(relayText('Orch: belt', { kind: 'done', question: 'x' }, 'T')).toBe('[module] Orch: belt reports its work done and proposes to be closed\nreply with SendMessage to: Orch: belt')
})

test('the coordinator is read from its record, and no record names nobody', () => {
  expect(coordinatorOf('{"name":"Coord: ops [abc]","tty":"/dev/ttys1"}')).toBe('Coord: ops [abc]')
  expect(coordinatorOf('')).toBeNull()
  expect(coordinatorOf('{"tty":"/dev/ttys1"}')).toBeNull()
})

test('the pane and status label carry the wait', () => {
  const since = '2026-10-14T10:07:00.000Z'
  const at = new Date(since)
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  const row: SessionRow = { role: 'orchestrator', name: 'Orch: belt', repo: null, context_percent: 20, context_tokens: 1, window: 100, model: 'a-model',
    busy: false, updated_at: new Date().toISOString(), waiting: 'operator', blocks: 'phase 3', waiting_since: since }
  expect(waitLabel(row)).toBe(`waiting for the operator since ${hhmm} — blocks: phase 3`)
  expect(only(paneRows({ a: row })).label).toContain(`waiting for the operator since ${hhmm} — blocks: phase 3`)
  expect(waitLabel({ ...row, waiting: 'done' })).toBe(`done since ${hhmm}, proposes to be closed`)
  expect(waitLabel({ ...row, waiting: null })).toBeNull()
})

test('the wait is split at its source: the status words and what it blocks, joined back by the label', () => {
  const since = '2026-10-14T10:07:00.000Z'
  const at = new Date(since)
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  const row: SessionRow = { role: 'orchestrator', name: 'Orch: belt', repo: null, context_percent: 20, context_tokens: 1, window: 100, model: 'a-model',
    busy: false, updated_at: new Date().toISOString(), waiting: 'operator', blocks: 'phase 3', waiting_since: since }
  expect(waitParts(row)).toEqual({ status: `waiting for the operator since ${hhmm}`, blocks: 'phase 3' })
  expect(waitParts({ ...row, blocks: null })).toEqual({ status: `waiting for the operator since ${hhmm}`, blocks: 'unsaid' })
  expect(waitParts({ ...row, waiting: 'done' })).toEqual({ status: `done since ${hhmm}, proposes to be closed`, blocks: null })
  expect(waitParts({ ...row, waiting: null })).toBeNull()
  expect(waitParts({ ...row, waiting_since: null })).toEqual({ status: 'waiting for the operator', blocks: 'phase 3' })
})

test('a held question is the operator wait whose own fingerprint was relayed', () => {
  const key = fingerprint({ kind: 'operator', blocks: 'phase 3', question: '' })
  const held = { waiting: 'operator' as const, blocks: 'phase 3', waiting_since: 'T', relayed: key }
  expect(heldQuestion(held)).toEqual({ blocks: 'phase 3', since: 'T' })
  expect(heldQuestion({ ...held, waiting: null, last_waiting: 'operator' })).toEqual({ blocks: 'phase 3', since: 'T' })
  expect(heldQuestion({ ...held, waiting_since: null })).toEqual({ blocks: 'phase 3', since: null })
  expect(heldQuestion({ ...held, relayed: fingerprint({ kind: 'operator', blocks: 'phase 4', question: '' }) })).toBeNull()
  expect(heldQuestion({ ...held, relayed: null })).toBeNull()
  expect(heldQuestion({ ...held, waiting: 'done' })).toBeNull()
  expect(heldQuestion({ ...held, blocks: '' })).toBeNull()
  expect(heldQuestion(null)).toBeNull()
})

test('a live operator wait whose blocks is empty vouches for nothing: unknown, never none held', () => {
  const key = fingerprint({ kind: 'operator', blocks: '', question: '' })
  const wait = { waiting: 'operator' as const, blocks: '', waiting_since: 'T', relayed: key }
  expect(openQuestions(wait)).toBeNull()
  expect(openQuestions({ ...wait, blocks: 'phase 3', relayed: fingerprint({ kind: 'operator', blocks: 'phase 3', question: '' }) })).toEqual([{ since: 'T', blocks: 'phase 3' }])
})

// A coordinator's record left on the asker's machine by a coordinator whose process ended (a reboot) is no coordinator there:
// the inbox the coordinator's machine writes the answer into is read on its timer all the same.
test('a coordinator record whose process ended arms the inbox timer, and the answer written there is applied', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  sender.files.set(RECORD, JSON.stringify({ name: 'Coord: gone', tty: '/dev/ttys7', pid: 7002 }))
  const run = sender.dollar.process.run
  sender.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => argv[0] === 'ps' && argv[1] === '-A'
    ? { exitCode: 0, stdout: '  501 S+ ttys002\n', stderr: '' }
    : run(argv, init)
  forgetInboxTimer()
  sender.later.splice(0)
  await armInboxDue(sender.dollar, 's-one')
  const timers = sender.later.filter(t => t.ms === INBOX_EVERY_MS && !t.cancelled)
  expect(timers.length).toBe(1)
  await pullRemoteAsked(coordinator.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  await timers[0]!.fn()
  expect(objectAt(sender, id).status).toBe('answered')
  expect(submitted.length).toBe(1)
})

// --- the wiring over a faked $ ------------------------------------------------------------

// The coordinator is registered on this machine unless `remote`, where none is: the file an earlier
// release learnt one in (coordinator-learnt) is left there, and read by no route. `roundWrite: 'fail'`
// refuses every rename into the round, `refuseInto` the renames into that one file.
function fake(over: { name?: string; role?: SessionRow['role']; coordinator?: string | null; remote?: boolean; send?: 'reject' | 'refuse'; roundWrite?: 'fail'; refuseInto?: string } = {}) {
  const files = new Map<string, string>()
  const sent: Parameters<World['session']['send']>[0][] = []
  // The messages as sent, a turn's end being one of several lines.
  const messages: string[] = []
  const logged: string[] = []
  const later: { ms: number; fn: () => unknown; cancelled: boolean }[] = []
  const invalidated: string[] = []
  files.set(ROW, JSON.stringify({
    role: over.role === undefined ? 'orchestrator' : over.role, name: over.name ?? 'Orch: belt', pid: '501', repo: null,
    context_percent: 20, context_tokens: 1, window: 100, model: 'a-model', busy: false, updated_at: '2026-10-14T09:00:00.000Z',
  }) + '\n')
  if (over.coordinator !== null && over.remote) files.set(LEARNT, JSON.stringify({ name: over.coordinator ?? 'Coord: ops [abc]', from: null, at: 'T' }) + '\n')
  else if (over.coordinator !== null) files.set(RECORD, JSON.stringify({ name: over.coordinator ?? 'Coord: ops [abc]', tty: '/dev/ttys9' }))
  const dollar: World = hostOf({
    session: {
      id: async () => 's-one',
      send: async (args: Parameters<World['session']['send']>[0]): Promise<SessionSendResult> => {
        if (over.send === 'reject') throw new Error('the send was rejected')
        if (over.send === 'refuse') return { isDelivered: false, reason: 'nobody by that name' }
        messages.push(args.text)
        sent.push(args)
        return { isDelivered: true }
      },
    },
    env: { get: async (name: string) => ({ HOME } as Record<string, string>)[name] },
    plugin: { root: '/plugins/orch-root' },
    fs: {
      read: async (p: string) => {
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return text
      },
      write: async (p: string, text: string) => { files.set(p, text) },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })),
      stat: async (p: string) => { throw new Error(`ENOENT: ${p}`) },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const locked = lockRun(argv, files)
        if (locked) return locked
        const line = logLineOf(argv)
        if (line !== null) logged.push(line)
        if (argv[0] === 'mv' && over.roundWrite === 'fail' && String(argv[3]).startsWith(`${ROUND}/`)) return { exitCode: 1, stdout: '', stderr: 'refused' }
        if (argv[0] === 'mv' && over.refuseInto !== undefined && argv[3] === over.refuseInto) return { exitCode: 1, stdout: '', stderr: 'refused' }
        const [, , from = '', to = ''] = argv
        if (argv[0] === 'mv' && files.has(from)) {
          files.set(to, files.get(from)!)
          files.delete(from)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'mkdir') return { exitCode: 0, stdout: '', stderr: '' }
        if (argv[0] === 'rm') {
          for (const p of argv.slice(2)) files.delete(p)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
    },
    command: { run: async () => undefined },
    // The session's state, which the resting module keeps its last stop in: no case here reads it.
    state: { get: async () => undefined, set: async () => undefined },
    prompt: { submit: async () => undefined },
    settings: { read: async () => ({}) },
    // The coordinator's round wake is armed on the clock, and a round write redraws the pane.
    clock: {
      after: (ms: number, fn: () => unknown) => {
        const timer = { ms, fn, cancelled: false }
        later.push(timer)
        return { cancel: () => { timer.cancelled = true } }
      },
      every: () => ({ cancel: () => undefined }),
    },
    ui: { invalidate: (what: string) => { invalidated.push(what) } },
  })
  return { dollar, files, sent, messages, logged, later, invalidated, row: () => withWait(parseSessionRow(files.get(ROW) ?? '')!, files.get(WAIT) ?? '') }
}

// The round's entries as the files hold them, in the order their files were first written; a
// file that does not parse is no entry.
function entries(fx: ReturnType<typeof fake>): RoundEntry[] {
  return [...fx.files.entries()].filter(([p]) => p.startsWith(`${ROUND}/`)).flatMap(([, text]) => {
    try {
      return [JSON.parse(text) as RoundEntry]
    } catch {
      return []
    }
  })
}

// The host a hook under test is handed: every noun, those a test does not set throwing.
type World = Host<Noun>
type Hooks = Array<Captured<World>>

function mounted(): Hooks {
  return capture<World>(register)
}

// Raises `event` through the module's hooks on it, in their order, each one's `next` the one after;
// `budget` is the bound the host leaves them.
async function drive<K extends keyof Events>(chains: Hooks, event: K, dollar: World, e: Events[K], budget?: { readonly remainingMs: number }): Promise<unknown> {
  const chain = hooksOn(chains, event)
  const declared = declaredIn.get(e)
  if (declared !== undefined) {
    DECLARATIONS.turnStarted()
    if (declared !== null) DECLARATIONS.declare(declared)
  }
  const run = async (i: number, ev: Events[K]): Promise<unknown> => {
    const hook = chain[i]
    return hook === undefined ? ev : hook.handler(dollar, ev, Object.assign((x: Events[K]) => run(i + 1, x), budget === undefined ? {} : { budget }))
  }
  return run(0, e)
}

// The item at `i` of a list the test expects it in.
function only<T>(items: readonly T[], i = 0): T {
  const item = items[i]
  if (item === undefined) throw new Error(`no item ${i} among ${items.length}`)
  return item
}

// What a delivery's chain answered, as the tests read it: consumed by the module, or passed on with its text.
async function receive(chains: Hooks, dollar: World, e: Events['session.receive']): Promise<{ consumed: unknown; text: unknown }> {
  const answer = fieldsOf(await drive(chains, 'session.receive', dollar, e))
  return { consumed: answer?.['consumed'], text: answer?.['text'] }
}

// A turn's end: driven, it is a new turn of the session, the wait its answer's last line names declared in it.
const declaredIn = new WeakMap<object, DeclaredWait | null>()
const waitOfEnd = (e: { answer: string }) => declaredWait(declaredIn.get(e) ?? null, e.answer)
const turnEnd = (answer: string) => {
  const declared = declaredOf(answer)
  const e = { answer: declared.text, reason: 'answer', isAborted: false, turnId: 't' }
  declaredIn.set(e, declared.wait)
  return e
}

// The operator's ruling of 2026-11-14 (a): a wait on questions asked with `ask` is no entry of the
// relay's, the questions being their own objects in the round; its row still shows it waiting.
test('an operator wait on questions asked with ask enters no entry and sends nothing, and its row shows it waiting', async () => {
  const chains = mounted()
  const fx = fake()
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare({ kind: 'operator', blocks: 'phase 3', asked: ['q-s-one-1'] })
  await drive(chains, 'turn.complete', fx.dollar, { answer: 'J\'attends sa réponse.', reason: 'answer', isAborted: false, turnId: 't' })
  expect(entries(fx)).toEqual([])
  expect(fx.sent.length).toBe(0)
  const row = fx.row()!
  expect([row.waiting, row.blocks]).toEqual(['operator', 'phase 3'])
  expect(only(paneRows({ a: row })).label).toContain('waiting for the operator since')
  expect(only(paneRows({ a: row })).label).toContain('blocks: phase 3')
  // The next turn ends on the closing proposal: that one is entered.
  DECLARATIONS.turnStarted()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
  expect(entries(fx).length).toBe(1)
})

test('done is one closing proposal', async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf('Everything merged.', 'waiting: done')))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf('Everything merged.', 'waiting: done')))
  expect(entries(fx).map(e => [e.kind, e.from, e.blocks, e.question, e.status])).toEqual([['done', 'Orch: belt', null, 'Everything merged.', 'open']])
  expect(fx.sent.length).toBe(0)
  expect(fx.row()!.waiting).toBe('done')
})

// The fake host answering what a turn end reads besides: the session's tty, its launch name, an empty launcher listing.
function atStop(fx: ReturnType<typeof fake>, name: string): World {
  const env: Record<string, string> = { HOME, ITERM_SESSION_ID: 'w0t0:2:17', ORCHESTRATOR_HOST_CLI: 'hostcli' }
  return {
    ...fx.dollar,
    env: { get: async (key: string) => env[key] },
    process: { ...fx.dollar.process, run: async (argv, init) => {
      if (argv[0] === 'sh') return { exitCode: 0, stdout: '123 ttys001\n', stderr: '' }
      if (argv[0] === 'ps' && argv[2] === 'ttys001') return { exitCode: 0, stdout: `  501 hostcli --name ${name}\n`, stderr: '' }
      if (argv[0] === 'bash' && argv[2] === 'list') return { exitCode: 0, stdout: '', stderr: '' }
      return fx.dollar.process.run(argv, init)
    } },
  }
}

test('a wait the round wake\'s turn keeps is published again at its end: the row waits on it still, the closing proposal is the one first made', async () => {
  const wake = '[module] A question of the round is now due in this tab: Orch: low. Run coordinator.sh round.'
  const waits: DeclaredWait[] = [{ kind: 'done', blocks: '' }, { kind: 'operator', blocks: 'acme/app#1', asked: [] }]
  for (const wait of waits) {
    const chains = mounted()
    const fx = fake({ role: 'coordinator', name: 'Coord: general', coordinator: 'Coord: general' })
    DECLARATIONS.turnStarted()
    DECLARATIONS.declare(wait)
    await drive(chains, 'turn.complete', fx.dollar, { answer: 'Everything merged.', reason: 'answer', isAborted: false, turnId: 't1' })
    const first = fx.row()!
    const proposed = entries(fx).map(e => [e.id, e.question, e.status])
    expect([first.waiting, proposed.length]).toEqual([wait.kind, wait.kind === 'done' ? 1 : 0])
    DECLARATIONS.keepsThrough(wake)
    const opens: { agentId?: string; text: string; turnId: string } = { text: wake, turnId: 't2' }
    await drive(chains, 'turn.start', fx.dollar, opens)
    expect(fx.row()!.waiting).toBeNull()
    const stopped = await drive(chains, 'classic.Stop', atStop(fx, 'Coord: general'), { session_id: 's-one', transcript_path: '/tmp/h/none.jsonl', stop_hook_active: false, background_tasks: [], session_crons: [] })
    expect(fieldsOf(stopped)?.['block']).toBeUndefined()
    await drive(chains, 'turn.complete', fx.dollar, { answer: 'Nothing new in the round.', reason: 'answer', isAborted: false, turnId: 't2' })
    expect([fx.row()!.waiting, fx.row()!.waiting_since]).toEqual([wait.kind, first.waiting_since])
    expect(entries(fx).map(e => [e.id, e.question, e.status])).toEqual(proposed)
  }
})

test('a turn that starts, or ends without a machine line, clears the wait', async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf(QUESTION, 'waiting: operator — blocks: phase 3')))
  await drive(chains, 'turn.start', fx.dollar, {})
  expect(fx.row()!.waiting).toBeNull()
  expect(fx.row()!.waiting_since).toBeNull()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf(QUESTION, 'waiting: operator — blocks: phase 3')))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working on phase 3.'))
  expect(fx.row()!.waiting).toBeNull()
  expect(fx.row()!.blocks).toBeNull()
})

test('no coordinator registered: the row is written, nothing is sent', async () => {
  const chains = mounted()
  const fx = fake({ coordinator: null })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf(QUESTION, 'waiting: operator — blocks: phase 3')))
  expect(fx.sent.length).toBe(0)
  expect(entries(fx)).toEqual([])
  expect(fx.row()!.waiting).toBe('operator')
})

for (const [name, role] of [['Agent: belt-p3', 'worker']] as const) {
  test(`a session that is no orchestrator, coordinator or auditor (${role}) writes nothing and sends nothing`, async () => {
    const chains = mounted()
    const fx = fake({ name, role })
    const before = fx.files.get(ROW)
    await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf(QUESTION, 'waiting: operator — blocks: phase 3')))
    expect(fx.sent.length).toBe(0)
    expect(entries(fx)).toEqual([])
    expect(fx.files.get(ROW)).toBe(before)
    expect(fx.files.has(WAIT)).toBe(false)
  })
}

test("a subagent's turn and an interrupted one are not read", async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, { ...turnEnd(answerOf(QUESTION, 'waiting: done')), agentId: 'a1' })
  await drive(chains, 'turn.complete', fx.dollar, { ...turnEnd(answerOf(QUESTION, 'waiting: done')), reason: 'aborted', isAborted: true })
  expect(fx.sent.length).toBe(0)
  expect(fx.row()!.waiting).toBeUndefined()
})

test('a measure write after the relay write keeps waiting, blocks and waiting_since', async () => {
  // The race the wait's own file closes: the measure read the row before the relay
  // wrote the wait, and writes its merge after it. The row's file is the measure's
  // alone, so its stale base carries no wait to put back.
  const chains = mounted()
  const fx = fake()
  const stale = fx.files.get(ROW)!
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf(QUESTION, 'waiting: operator — blocks: phase 3')))
  const since = fx.row().waiting_since
  const read = fx.dollar.fs.read
  fx.dollar.fs.read = async (p: string) => (p === ROW ? stale : read(p))
  await writeSession(fx.dollar, 's-one', { context_percent: 55 })
  fx.dollar.fs.read = read
  const row = (await readSessions(fx.dollar))['sessions/s-one']!
  expect(row.context_percent).toBe(55)
  expect(row.waiting).toBe('operator')
  expect(row.blocks).toBe('phase 3')
  expect(row.waiting_since).toBe(since)
})

test('two turns ending on the same wait keep the first waiting_since, the turn between them notwithstanding', async () => {
  const chains = mounted()
  const fx = fake()
  const same = turnEnd(answerOf(QUESTION, 'waiting: operator — blocks: phase 3'))
  await drive(chains, 'turn.complete', fx.dollar, same)
  const first = '2026-10-14T08:00:00.000Z'
  fx.files.set(WAIT, JSON.stringify({ ...JSON.parse(fx.files.get(WAIT)!), waiting_since: first }) + '\n')
  await drive(chains, 'turn.start', fx.dollar, {})
  expect(fx.row().waiting).toBeNull()
  await drive(chains, 'turn.complete', fx.dollar, same)
  expect(fx.row().waiting_since).toBe(first)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf(QUESTION, 'waiting: operator — blocks: phase 4')))
  expect(fx.row().waiting_since).not.toBe(first)
})

// --- a closing proposal entered in the round ---------------------------------------------------

const QUESTION_LINE = 'waiting: operator — blocks: phase 3'

async function relayedProposal(over: Parameters<typeof fake>[0] = {}) {
  const chains = mounted()
  const fx = fake(over)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
  fx.sent.length = 0
  return { chains, fx }
}

// --- a coordinator on this machine reads the round; one elsewhere is sent the message ---------

test('a round entry that cannot be written is logged, never holds the turn\'s end, and is tried again on the same wait', async () => {
  const chains = mounted()
  const over: { roundWrite?: 'fail' } = { roundWrite: 'fail' }
  const fx = fake(over)
  const e = turnEnd(PROPOSAL)
  expect(await drive(chains, 'turn.complete', fx.dollar, e)).toBe(e)
  expect(fx.logged.some(l => l.includes('| supervision |') && l.includes('relay:') && l.includes('/round/'))).toBe(true)
  expect(entries(fx)).toEqual([])
  expect(fx.row().relayed ?? null).toBeNull()
  expect(fx.sent.length).toBe(0)
  delete over.roundWrite
  await drive(chains, 'turn.complete', fx.dollar, e)
  expect(entries(fx).length).toBe(1)
  expect(fx.row().relayed).toBe(fingerprint(waitOfEnd(e)!))
})

// --- an entry its sender no longer waits on ---------------------------------------------------

test('a later turn that ends on no machine line leaves the sender\'s open entries as they are', async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working on phase 3.'))
  expect(entries(fx).map(e => [e.status, e.answer])).toEqual([['open', null]])
  expect(fx.logged.some(l => l.includes('round: withdrawn by the sender'))).toBe(false)
})

test('a turn the operator did not start, ending on deferred, withdraws the closing proposal alone, leaves every other open entry open and enters none', async () => {
  const { chains, fx } = await relayedProposal()
  const proposal = only(entries(fx))
  const question: RoundEntry = { ...proposal, id: 's-one-question', kind: 'operator', blocks: 'phase 3', question: QUESTION }
  fx.files.set(`${ROUND}/${question.id}.json`, JSON.stringify(question) + '\n')
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(answerOf('Nothing left to move.', 'waiting: deferred — G5, G6')))
  const after = new Map(entries(fx).map(e => [e.id, e]))
  expect(after.size).toBe(2)
  expect(after.get(question.id)).toEqual(question)
  expect([after.get(proposal.id)!.status, after.get(proposal.id)!.answer?.text, after.get(proposal.id)!.answer?.by]).toEqual(['withdrawn', WORKS_AGAIN, 'sender'])
  expect(fx.logged.filter(l => l.includes('round: withdrawn by the sender')).map(l => l.slice(l.indexOf('round:')))).toEqual([`round: withdrawn by the sender: ${proposal.id}`])
  expect(fx.row().waiting ?? null).toBeNull()
})

// --- a sender that is gone or handed over ----------------------------------------------------

// A sender with one open operator question in the round, beside another session's and a settled one. Its
// turn ended on a closing proposal, whose entry gives way to the question: a closing proposal is never moved.
async function senderWithEntries() {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
  const proposal = only(entries(fx))
  fx.files.delete(`${ROUND}/${proposal.id}.json`)
  const asked = roundEntry('s-one', 'Orch: belt', parseWait(answerOf(QUESTION, QUESTION_LINE))!, proposal.since, proposal.at)
  fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
  const other: RoundEntry = { ...asked, id: 'other-session', session: 's-two', from: 'Orch: other' }
  const settled: RoundEntry = { ...asked, id: 'already-closed', status: 'closed', answer: { text: 'x', by: 'coordinator', at: 'T' } }
  for (const kept of [other, settled]) fx.files.set(`${ROUND}/${kept.id}.json`, JSON.stringify(kept) + '\n')
  return { chains, fx, asked, other, settled }
}

function expectWithdrawn(fx: ReturnType<typeof fake>, asked: RoundEntry, other: RoundEntry, settled: RoundEntry, why: string) {
  const after = new Map(entries(fx).map(e => [e.id, e]))
  expect([after.get(asked.id)!.status, after.get(asked.id)!.answer?.text, after.get(asked.id)!.answer?.by]).toEqual(['withdrawn', why, 'sender'])
  expect(fx.logged.filter(l => l.includes(`round: withdrawn by the sender: ${asked.id}`)).length).toBe(1)
  expect(after.get(other.id)).toEqual(other)
  expect(after.get(settled.id)).toEqual(settled)
}

// The operator's report of 2026-11-18: Orch: Blitz's closing proposal of 13:01Z, moved through two
// successions, was still presented at 19:14Z while its third session worked. A done says the
// orchestrator has nothing left to do: the moment its session works again, its turn starting,
// the proposal is no longer what it waits on, and its own turn end enters a new one if it is.
test('a turn that starts withdraws the session\'s open closing proposal, moved to it or its own, and nothing else', async () => {
  const { chains, fx, asked: question, other, settled } = await senderWithEntries()
  const own: RoundEntry = { ...question, id: 's-one-done', kind: 'done', blocks: null, question: 'Everything merged.' }
  const moved: RoundEntry = { ...own, id: 's-zero-moved', since: '2026-11-18T13:01:19.813Z', movedFrom: 's-zero' }
  for (const kept of [own, moved]) fx.files.set(`${ROUND}/${kept.id}.json`, JSON.stringify(kept) + '\n')
  await drive(chains, 'turn.start', fx.dollar, {})
  const after = new Map(entries(fx).map(e => [e.id, e]))
  for (const done of [own, moved]) {
    expect([after.get(done.id)!.status, after.get(done.id)!.answer?.text, after.get(done.id)!.answer?.by]).toEqual(['withdrawn', WORKS_AGAIN, 'sender'])
  }
  expect(after.get(question.id)).toEqual(question)
  expect(after.get(other.id)).toEqual(other)
  expect(after.get(settled.id)).toEqual(settled)
  // The turn ends on done again: a new proposal, open.
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
  expect(entries(fx).filter(e => e.kind === 'done' && e.status === 'open').length).toBe(1)
})

test('the sender\'s session ending withdraws its open entries, and no other session\'s', async () => {
  const { chains, fx, asked, other, settled } = await senderWithEntries()
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  expectWithdrawn(fx, asked, other, settled, "the sender's session ended")
})

test('the sender\'s row is deleted before the withdrawal runs, and a withdrawal that hangs does not hold the end past what the host leaves', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  let rowThere: boolean | null = null
  const list = fx.dollar.fs.list
  fx.dollar.fs.list = async (dir: string) => {
    if (dir !== ROUND) return list(dir)
    rowThere = fx.files.has(ROW)
    return new Promise<never>(() => undefined)
  }
  const ended = { sessionId: 's-one' }
  const budget = { remainingMs: 20 }
  expect(await drive(chains, 'session.end', fx.dollar, ended, budget)).toBe(ended)
  expect(rowThere).toBe(false)
  expect(fx.files.has(ROW)).toBe(false)
  expect(fx.logged.some(l => l.includes('round: did not finish within 20 ms'))).toBe(true)
  expect(entries(fx).find(e => e.id === asked.id)!.status).toBe('open')
})

test('another session\'s end leaves this sender\'s open entries open', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-two' })
  expect(entries(fx).find(e => e.id === asked.id)!.status).toBe('open')
})

for (const [label, send] of [
  ['the model\'s own « handed over »', { text: 'handed over', origin: { kind: 'model' } }],
  ['another message of the model', { text: 'not handed over yet', origin: { kind: 'model' } }],
  ['a plugin\'s send', { text: 'handed over', origin: { kind: 'plugin' } }],
  ['a subagent\'s send', { text: 'handed over', origin: { kind: 'model' }, agentId: 'a-1' }],
] as const) {
  test(`${label} withdraws nothing`, async () => {
    const { chains, fx, asked } = await senderWithEntries()
    await drive(chains, 'session.send', fx.dollar, send)
    expect(entries(fx).find(e => e.id === asked.id)!.status).toBe('open')
  })
}

// --- the successor holds the open questions -------------------------------------------------

// The operator's report of 2026-10-30: a question withdrawn when its sender's tab was closed by
// its successor, which never asked it again. The successor's « takeover confirmed » teaches the
// sender who it is; the hand-over and the session end then move the open entries to it.
const SUCCESSOR_FROM = 'uds:/tmp/peer-s-two.sock'
const confirmed = (name: string, body = 'takeover confirmed') => ({
  origin: { kind: 'peer' },
  text: `<cross-session-message from="${SUCCESSOR_FROM}" from-name="${name}" from-mode="prompting">\n${body}\n</cross-session-message>`,
})

// The successor runs on this machine: the host's registry names its session, and its row is live.
function successorRunning(fx: ReturnType<typeof fake>, name = 'Orch: belt-2') {
  fx.files.set(`${HOME}/.claude/sessions/9002.json`, JSON.stringify({ pid: 9002, sessionId: 's-two', name }))
  fx.files.set(`${HOME}/.claude/claude-orchestrator/store/sessions/s-two`, JSON.stringify({
    role: 'orchestrator', name, pid: '9002', repo: null, context_percent: 5, context_tokens: 1, window: 100,
    model: 'a-model', busy: false, updated_at: '2026-10-30T16:20:00.000Z',
  }) + '\n')
}

function expectMoved(fx: ReturnType<typeof fake>, asked: RoundEntry, other: RoundEntry, settled: RoundEntry) {
  const after = new Map(entries(fx).map(e => [e.id, e]))
  expect(after.get(asked.id)).toEqual({ ...asked, session: 's-two', from: 'Orch: belt-2', movedFrom: 's-one' })
  expect(fx.logged.filter(l => l.includes(`round: moved to the successor Orch: belt-2: ${asked.id}`)).length).toBe(1)
  expect(fx.logged.some(l => l.includes('withdrawn by the sender'))).toBe(false)
  expect(after.get(other.id)).toEqual(other)
  expect(after.get(settled.id)).toEqual(settled)
}

for (const [label, end] of [
  ['the turn end of the session that spawned it', async (chains: Hooks, fx: ReturnType<typeof fake>) => {
    DECLARATIONS.handOver('s-one')
    try {
      await drive(chains, 'turn.complete', fx.dollar, turnEnd('Takeover confirmed by the successor.'))
    } finally {
      DECLARATIONS.handOver('')
    }
  }],
  ['the session end', async (chains: Hooks, fx: ReturnType<typeof fake>) => drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })],
] as const) {
  test(`« takeover confirmed » from an orchestrator, then ${label}, moves the open entries to it, still open`, async () => {
    const { chains, fx, asked, other, settled } = await senderWithEntries()
    successorRunning(fx)
    await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
    await end(chains, fx)
    expectMoved(fx, asked, other, settled)
    expect(entries(fx).find(e => e.id === asked.id)?.session).toBe('s-two')
  })
}

// The operator's report of 2026-11-18: a closing proposal moved through two successions stayed open
// while the orchestration worked on. The successor working, the proposal is withdrawn at the hand-over.
test('at the hand-over a closing proposal is withdrawn, never moved, and the open questions move', async () => {
  const { chains, fx, asked, other, settled } = await senderWithEntries()
  const proposal: RoundEntry = { ...asked, id: 's-one-done', kind: 'done', blocks: null, question: 'Everything merged.' }
  fx.files.set(`${ROUND}/${proposal.id}.json`, JSON.stringify(proposal) + '\n')
  successorRunning(fx)
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  DECLARATIONS.handOver('s-one')
  try {
    await drive(chains, 'turn.complete', fx.dollar, turnEnd('Takeover confirmed by the successor.'))
  } finally {
    DECLARATIONS.handOver('')
  }
  const after = new Map(entries(fx).map(e => [e.id, e]))
  expect([after.get(proposal.id)!.session, after.get(proposal.id)!.status, after.get(proposal.id)!.answer?.text, after.get(proposal.id)!.answer?.by])
    .toEqual(['s-one', 'withdrawn', HANDED_ON, 'sender'])
  expect(after.get(proposal.id)!.movedFrom).toBeUndefined()
  expect(after.get(asked.id)).toEqual({ ...asked, session: 's-two', from: 'Orch: belt-2', movedFrom: 's-one' })
  expect(after.get(other.id)).toEqual(other)
  expect(after.get(settled.id)).toEqual(settled)
})

test('a session that spawned its successor hands it the open entries at its « takeover confirmed », and tells its agents who it is', async () => {
  const { chains, fx, asked, other, settled } = await senderWithEntries()
  successorRunning(fx)
  // The successor's tty carries the chain the launcher handed it: one agent, live on its tty.
  fx.files.set(`${HOME}/.claude/claude-orchestrator/store/sessions/s-two`, JSON.stringify({
    role: 'orchestrator', name: 'Orch: belt-2', pid: '9002', tty: '/dev/ttys009', repo: null, context_percent: 5, context_tokens: 1, window: 100,
    model: 'a-model', busy: false, updated_at: '2026-10-30T16:20:00.000Z',
  }) + '\n')
  fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys009.jsonl`, JSON.stringify({ tab_id: 'tab-p4', tty: '/dev/ttys011', owner: 'w9' }) + '\n')
  fx.files.set(`${HOME}/.claude/sessions/9011.json`, JSON.stringify({ pid: 9011, sessionId: 's-agent', name: 'Agent: belt-p4', status: 'idle' }))
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[], init?: Parameters<typeof run>[1]) =>
    argv[0] === 'ps' && argv[2] === 'ttys011' ? { exitCode: 0, stdout: '9011\n', stderr: '' } : run(argv, init)
  DECLARATIONS.handOver('s-one')
  try {
    await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  } finally {
    DECLARATIONS.handOver('')
  }
  expectMoved(fx, asked, other, settled)
  expect(fx.sent.filter(s => s.text === successorText({ name: 'Orch: belt-2', session: 's-two' })).map(s => s.to)).toEqual([{ sessionId: 's-agent' }])
  // The line is recorded as told: the successor's own module passes this agent at its next measure.
  expect(JSON.parse(fx.files.get(`${HOME}/.claude/claude-orchestrator/store/told/s-agent`)!).session).toBe('s-two')
})

test('a « takeover confirmed » to a session that spawned no successor moves nothing before its end', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  successorRunning(fx)
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  expect(entries(fx).find(e => e.id === asked.id)!.session).toBe('s-one')
})

// A question asked with `ask` (question.ts, `v` 2) follows its asker as the relay's entries do:
// withdrawn when its session ends or hands over with no successor, moved to a successor it learnt.
const askedObject = (id: string, session: string, over: Record<string, unknown> = {}) => ({
  v: 2, id, sender: { session, name: session === 's-one' ? 'Orch: belt' : 'Orch: other', role: 'orchestrator', machine: 'box-1' },
  subject: 'merge order', context: 'Two pull requests touch one file.', ask: 'Which merges first?',
  choices: [], recommended: null, why: null, blocks: 'phase 3', status: 'open', at: '2026-10-30T16:00:00.000Z', answer: null, seq: 1, ...over,
})
function withAsked(fx: ReturnType<typeof fake>) {
  const mine = askedObject('q-mine', 's-one')
  const theirs = askedObject('q-theirs', 's-two')
  const done = askedObject('q-done', 's-one', { status: 'answered', answer: { text: 'A', by: 'tab', at: 'T', settler: 'Orch: belt' } })
  for (const asked of [mine, theirs, done]) fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
  const read = (id: string) => JSON.parse(fx.files.get(`${ROUND}/${id}.json`)!)
  return { mine, theirs, done, read }
}

for (const [label, end, why] of [
  ['its session end', async (chains: Hooks, fx: ReturnType<typeof fake>) => drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' }), "the sender's session ended"],
] as const) {
  test(`a question asked with ask is withdrawn by ${label}, and no other session's, and none settled`, async () => {
    const chains = mounted()
    const fx = fake()
    const { theirs, done, read } = withAsked(fx)
    await end(chains, fx)
    expect([read('q-mine').status, read('q-mine').answer?.text, read('q-mine').answer?.by]).toEqual(['withdrawn', why, 'sender'])
    expect(read('q-theirs')).toEqual(theirs)
    expect(read('q-done')).toEqual(done)
  })
}

// The end of the process a resume replaces runs before the new one starts, and cannot know one follows
// (the audit of 2026-12-15: a question withdrawn two seconds before its session was resumed): the start of
// the same id opens again what that end withdrew, and only that.
test('a session resumed under the same id has the questions its end withdrew open again, and only those', async () => {
  const chains = mounted()
  const fx = fake()
  const { theirs, done, read } = withAsked(fx)
  const again = askedObject('q-again', 's-one', { subject: 'rebase', ask: 'Rebase first?' })
  fx.files.set(`${ROUND}/${again.id}.json`, JSON.stringify(again) + '\n')
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  expect([read('q-mine').status, read('q-again').status]).toEqual(['withdrawn', 'withdrawn'])
  // One of them asked anew meanwhile: its twin is not doubled.
  const twin = askedObject('q-twin', 's-one', { subject: 'rebase', ask: 'Rebase first?' })
  fx.files.set(`${ROUND}/${twin.id}.json`, JSON.stringify(twin) + '\n')
  await drive(chains, 'session.start', fx.dollar, { cwd: '/w' })
  expect([read('q-mine').status, read('q-mine').answer, read('q-mine').seq]).toEqual(['open', null, 3])
  expect(read('q-again').status).toBe('withdrawn')
  expect(read('q-twin').status).toBe('open')
  expect(read('q-theirs')).toEqual(theirs)
  expect(read('q-done')).toEqual(done)
})

// The same for a session killed with no end: the read of the store that removes its row withdraws its question
// as its end would have, and the start of the same id opens it again, the question it was.
test('a session killed with no end, then resumed under the same id, has the question the store\'s read withdrew open again', async () => {
  const chains = mounted()
  const fx = fake()
  const { mine, theirs, read } = withAsked(fx)
  // The machine's listing no longer holds the pid of its row.
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => (argv[0] === 'ps' ? { exitCode: 0, stdout: '  777 S ttys001\n', stderr: '' } : run(argv, init))
  await readSessions(fx.dollar)
  expect([read('q-mine').status, read('q-mine').answer?.text]).toEqual(['withdrawn', "the sender's session ended"])
  await drive(chains, 'session.start', fx.dollar, { cwd: '/w' })
  expect([read('q-mine').id, read('q-mine').status, read('q-mine').answer, read('q-mine').ask, read('q-mine').sender]).toEqual(['q-mine', 'open', null, mine.ask, mine.sender])
  expect(read('q-theirs')).toEqual(theirs)
})

test('a question answered or withdrawn by another hand is not reopened by a start of its session', async () => {
  const chains = mounted()
  const fx = fake()
  for (const [id, over] of [
    ['q-pane', { status: 'answered', answer: { text: 'A', by: 'pane', at: 'T', settler: 'Coord: ops' } }],
    ['q-handed', { status: 'withdrawn', answer: { text: 'its sender handed over: the successor works on', by: 'sender', at: 'T', settler: 'Orch: belt' } }],
  ] as const) fx.files.set(`${ROUND}/${id}.json`, JSON.stringify(askedObject(id, 's-one', over)) + '\n')
  const before = [...fx.files.entries()].filter(([path]) => path.startsWith(ROUND))
  await drive(chains, 'session.start', fx.dollar, { cwd: '/w' })
  expect([...fx.files.entries()].filter(([path]) => path.startsWith(ROUND))).toEqual(before)
})

// The operator's report of 2026-12-02: an auditor's question withdrawn « the sender's session ended »
// at its succession (no « takeover confirmed » is learnt but an orchestrator's) and at a pause: both
// leave a session of the same name, which takes the question over. Ended for good, it still withdraws.
for (const [label, name, before] of [
  ['an auditor whose successor of its name runs', 'Audit: belt', async (fx: ReturnType<typeof fake>) => {
    fx.files.set(`${HOME}/.claude/sessions/9002.json`, JSON.stringify({ pid: 9002, sessionId: 's-two', name: 'Audit: belt' }))
  }],
  ['an orchestrator asked to pause', 'Orch: belt', async (fx: ReturnType<typeof fake>, chains: Hooks) => {
    await drive(chains, 'session.receive', fx.dollar, confirmed('Coord: ops [abc]', 'The operator asks you to pause, relayed by Coord: ops [abc] at 2026-12-02T19:30:00Z.'))
  }],
] as const) {
  test(`a question asked with ask stays open, held by the name of its ended session, for ${label}`, async () => {
    const chains = mounted()
    const fx = fake({ name, role: name.startsWith('Audit') ? 'auditor' : 'orchestrator' })
    const { mine, theirs, read } = withAsked(fx)
    await before(fx, chains)
    await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
    expect(read('q-mine')).toEqual({ ...mine, sender: { ...mine.sender, session: '', name }, movedFrom: 's-one', seq: 2 })
    expect(read('q-theirs')).toEqual(theirs)
  })
}

// A session's end removes its row before it hands its questions on. Another session's read of the store that listed
// the row before, and reads it after, reads nothing: no row it knows dead, and the questions stay the end's to move.
for (const [label, before, sender] of [
  ['its learnt successor', async (fx: ReturnType<typeof fake>, chains: Hooks) => {
    successorRunning(fx)
    await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  }, { session: 's-two', name: 'Orch: belt-2' }],
  ['its name, asked to pause', async (fx: ReturnType<typeof fake>, chains: Hooks) => {
    await drive(chains, 'session.receive', fx.dollar, confirmed('Coord: ops [abc]', 'The operator asks you to pause, relayed by Coord: ops [abc] at 2026-12-02T19:30:00Z.'))
  }, { session: '', name: 'Orch: belt' }],
] as const) {
  test(`a read of the store between the listing of a row and its read, its end removing it meanwhile, leaves its question to ${label}`, async () => {
    const chains = mounted()
    const fx = fake()
    const { mine, read } = withAsked(fx)
    await before(fx, chains)
    const { list } = fx.dollar.fs
    const { run } = fx.dollar.process
    let reader: 'idle' | 'listed' | 'done' = 'idle'
    // The other session's listing still names the row, which its read no longer finds.
    fx.dollar.fs.list = async (dir: string) => {
      const now = await list(dir)
      return reader === 'listed' && dir.endsWith('/store/sessions') ? [...now, { name: 's-one', kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false }] : now
    }
    fx.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => {
      // The machine's listing answers, and holds no pid of a row.
      if (argv[0] === 'ps') return { exitCode: 0, stdout: '  777 S ttys009\n', stderr: '' }
      const done = await run(argv, init)
      if (reader === 'idle' && argv[0] === 'rm' && argv.includes(ROW)) {
        reader = 'listed'
        await readSessions(fx.dollar)
        reader = 'done'
      }
      return done
    }
    await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
    expect(reader).toBe('done')
    expect(read('q-mine')).toEqual({ ...mine, sender: { ...mine.sender, ...sender }, movedFrom: 's-one', seq: 2 })
  })
}

test('a move into a home session holds the question at the end it makes, and no longer at a later end with no successor', async () => {
  for (const [agoMs, status] of [[1_000, 'open'], [3 * 24 * 3_600_000, 'withdrawn']] as const) {
    const chains = mounted()
    const fx = fake()
    const { read } = withAsked(fx)
    fx.files.set(`${HOME}/.claude/claude-orchestrator/store/paused/s-one`, JSON.stringify({ at: new Date(Date.now() - agoMs).toISOString(), moved: true }))
    await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
    expect(read('q-mine').status).toBe(status)
  }
})

test('a paused session takes back what it held once its own id runs again, under another name too; with no pause it does not', async () => {
  for (const [paused, taken] of [[true, ['q-mine']], [false, []]] as const) {
    const fx = fake()
    fx.files.set(`${HOME}/.claude/sessions/9003.json`, JSON.stringify({ pid: 9003, sessionId: 's-one', name: 'Orch: belt' }))
    if (paused) fx.files.set(`${HOME}/.claude/claude-orchestrator/store/paused/s-one`, JSON.stringify({ at: '2026-12-07T04:15:27.000Z' }))
    const held = { id: 'q-mine', from: 'Orch : belt', session: '', status: 'open', movedFrom: 's-one' } as RoundEntry
    const { hosted } = await hostsOf(fx.dollar, [held], null, new Set(['q-mine']))
    expect([...hosted]).toEqual([...taken])
  }
})

test('a question asked with ask withdrawn at its session end is told settled to the coordinator that was shown it, the other not', async () => {
  const chains = mounted()
  const fx = fake()
  withAsked(fx)
  const other = askedObject('q-unseen', 's-one', { subject: 'tag order' })
  fx.files.set(`${ROUND}/${other.id}.json`, JSON.stringify(other) + '\n')
  fx.files.set(`${HOME}/.claude/claude-orchestrator/round-listed.json`, JSON.stringify(['q-mine']) + '\n')
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  const told = fx.sent.filter(s => s.text.startsWith('[module] Settled'))
  expect(told.map(s => s.to)).toEqual(['Coord: ops [abc]'])
  expect(only(told).text).toBe("[module] Settled: Orch: belt's question since 2026-10-30T16:00:00.000Z (entry q-mine) — session ended. Already closed: drop it, never ask or relay it again, present the next.")
})

test('a question asked with ask moves to the successor the takeover named, still open, at the session end', async () => {
  const chains = mounted()
  const fx = fake()
  const { mine, theirs, read } = withAsked(fx)
  successorRunning(fx)
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  expect(read('q-mine')).toEqual({ ...mine, sender: { ...mine.sender, session: 's-two', name: 'Orch: belt-2' }, movedFrom: 's-one', seq: 2 })
  expect(read('q-theirs')).toEqual(theirs)
})

test('a successor not found on this machine is recorded by its name: the entries move to that name', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2', 'Takeover confirmed.\nAgents re-addressed.'))
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  const moved = entries(fx).find(e => e.id === asked.id)!
  expect([moved.status, moved.session, moved.from]).toEqual(['open', '', 'Orch: belt-2'])
})

// A successor whose session the registry did not name yet when its « takeover confirmed » came:
// the move resolves it again, or the moved entry names no session, never drawn nor due.
test('a successor the registry names only after its « takeover confirmed » is resolved at the move', async () => {
  const { chains, fx, asked, other, settled } = await senderWithEntries()
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  successorRunning(fx)
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  expectMoved(fx, asked, other, settled)
})

// The successor's real word of 2026-11-04T17:15:27Z: the phrase, then its report on the same
// line. Read as no takeover, the hand-over withdrew the open questions instead of moving them.
// Runs `move` in a session that spawned its successor (the guards' mark), the mark taken off after.
async function spawned(move: () => Promise<unknown>): Promise<void> {
  DECLARATIONS.handOver('s-one')
  try {
    await move()
  } finally {
    DECLARATIONS.handOver('')
  }
}

const TAKEOVER_REPORT = 'takeover confirmed — Orch: belt-2 [a1b2c3] holds the orchestration; the agents are re-addressed and the round is read.'

test('takeover confirmed followed by the successor\'s report confirms the takeover', async () => {
  expect(confirmsTakeover(TAKEOVER_REPORT)).toBe(true)
  expect(confirmsTakeover(`**Takeover confirmed**: ${TAKEOVER_REPORT.slice(19)}\nNext line.`)).toBe(true)
  expect(confirmsTakeover('takeover confirmedly')).toBe(false)
  expect(confirmsTakeover('the takeover confirmed')).toBe(false)
  const { chains, fx, asked, other, settled } = await senderWithEntries()
  successorRunning(fx)
  await spawned(() => drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2', TAKEOVER_REPORT)))
  expectMoved(fx, asked, other, settled)
})

test('the successor\'s own wait file is left as it is by the move', async () => {
  const { chains, fx } = await senderWithEntries()
  successorRunning(fx)
  const theirs = `${HOME}/.claude/claude-orchestrator/store/waits/s-two`
  const wait = JSON.stringify({ waiting: 'operator', blocks: 'phase 9', waiting_since: 'T', relayed: 'its-own', name: 'Orch: belt-2', pid: '9002' }) + '\n'
  fx.files.set(theirs, wait)
  await spawned(() => drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2')))
  expect(fx.files.get(theirs)).toBe(wait)
})

for (const [label, delivery] of [
  ['an agent', confirmed('Agent: belt-p3')],
  ['a coordinator', confirmed('Coord: ops')],
  ['an orchestrator saying something else', confirmed('Orch: belt-2', 'takeover not confirmed yet')],
  ['the operator', { origin: { kind: 'user' }, text: 'takeover confirmed' }],
] as const) {
  test(`« takeover confirmed » from ${label} learns no successor: nothing moves, and the session end withdraws`, async () => {
    const { chains, fx, asked, other, settled } = await senderWithEntries()
    successorRunning(fx)
    await spawned(() => drive(chains, 'session.receive', fx.dollar, delivery))
    expect(entries(fx).find(e => e.id === asked.id)!.status).toBe('open')
    await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
    expectWithdrawn(fx, asked, other, settled, "the sender's session ended")
  })
}

test('a later « takeover confirmed » replaces the successor learnt before it', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  successorRunning(fx)
  fx.files.set(`${HOME}/.claude/sessions/9003.json`, JSON.stringify({ pid: 9003, sessionId: 's-three', name: 'Orch: belt-3' }))
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-3'))
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  const moved = entries(fx).find(e => e.id === asked.id)!
  expect([moved.status, moved.session, moved.from]).toEqual(['open', 's-three', 'Orch: belt-3'])
})

test('a session that is no orchestrator learns no successor', async () => {
  const chains = mounted()
  const agent = fake({ name: 'Agent: belt-p3', role: 'worker' })
  await drive(chains, 'session.receive', agent.dollar, confirmed('Orch: belt-2'))
  expect([...agent.files.keys()].some(p => p.includes('/store/successors/'))).toBe(false)
})

test('two sessions share the successor\'s name, one of them the receiver\'s own: the other is the successor', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  fx.files.set(`${HOME}/.claude/sessions/501.json`, JSON.stringify({ pid: 501, sessionId: 's-one', name: 'Orch: belt-2' }))
  successorRunning(fx)
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  expect(fx.logged.filter(l => l.includes('round: successor learnt: Orch: belt-2 (session s-two)')).length).toBe(1)
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  const moved = entries(fx).find(e => e.id === asked.id)!
  expect([moved.status, moved.session, moved.from]).toEqual(['open', 's-two', 'Orch: belt-2'])
})

test('several sessions share the successor\'s name besides the receiver: the reply address\'s process id chooses', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  fx.files.set(`${HOME}/.claude/sessions/501.json`, JSON.stringify({ pid: 501, sessionId: 's-one', name: 'Orch: belt-2' }))
  successorRunning(fx)
  fx.files.set(`${HOME}/.claude/sessions/9003.json`, JSON.stringify({ pid: 9003, sessionId: 's-three', name: 'Orch: belt-2' }))
  await drive(chains, 'session.receive', fx.dollar, {
    origin: { kind: 'peer' },
    text: '<cross-session-message from="uds:/tmp/claude-sockets/9003.sock" from-name="Orch: belt-2" from-mode="prompting">\ntakeover confirmed\n</cross-session-message>',
  })
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  const moved = entries(fx).find(e => e.id === asked.id)!
  expect([moved.status, moved.session, moved.from]).toEqual(['open', 's-three', 'Orch: belt-2'])
})

// --- a settled question leaves the coordinator's tab -------------------------------------------

// The operator answered « A » in the pane at 21:10:00Z, then the coordinator, which had presented
// the same question in its tab, relayed the same « A » again at 21:10:30Z (his report of
// 2026-10-25). An entry the coordinator was shown — listed by its `round`, or woken for — is
// closed by the module when its sender withdraws it, and the coordinator told once, with no
// command to run; one it never saw is only withdrawn, and tells it nothing.
const LISTED = `${HOME}/.claude/claude-orchestrator/round-listed.json`
const DROP = 'Already closed: drop it, never ask or relay it again, present the next.'

test('a closing proposal the coordinator was shown is closed and told once at its session\'s next turn, and entered again is no longer shown', async () => {
  const { chains, fx } = await relayedProposal()
  const proposal = only(entries(fx))
  fx.files.set(LISTED, JSON.stringify([proposal.id]) + '\n')
  await drive(chains, 'turn.start', fx.dollar, {})
  const closed = only(entries(fx))
  expect([closed.status, closed.answer?.text, closed.answer?.by]).toEqual(['closed', `withdrawn: ${WORKS_AGAIN}`, 'sender'])
  expect(fx.sent.filter(s => s.text.startsWith('[module] Settled') && s.text.includes(proposal.id)).length).toBe(1)
  // The turn ends on done again: the same id, open, and the coordinator's list no longer marks it shown.
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
  expect(only(entries(fx)).status).toBe('open')
  expect(JSON.parse(fx.files.get(LISTED)!)).toEqual([])
  // Its next withdrawal, never shown, tells the coordinator nothing.
  fx.sent.length = 0
  await drive(chains, 'turn.start', fx.dollar, {})
  expect(only(entries(fx)).status).toBe('withdrawn')
  expect(fx.sent.filter(s => s.text.startsWith('[module] Settled')).length).toBe(0)
})

test('a sender that ends with a successor learnt withdraws its closing proposal and moves its questions', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  const proposal: RoundEntry = { ...asked, id: 's-one-done', kind: 'done', blocks: null, question: 'Everything merged.' }
  fx.files.set(`${ROUND}/${proposal.id}.json`, JSON.stringify(proposal) + '\n')
  successorRunning(fx)
  await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  const after = new Map(entries(fx).map(e => [e.id, e]))
  expect([after.get(proposal.id)!.session, after.get(proposal.id)!.status, after.get(proposal.id)!.answer?.text]).toEqual(['s-one', 'withdrawn', HANDED_ON])
  expect([after.get(asked.id)!.session, after.get(asked.id)!.status]).toEqual(['s-two', 'open'])
})

test('the settled notice is worded by the answer the entry was closed with, and carries no command', () => {
  const asked = roundEntry('s-one', 'Orch: belt', parseWait(answerOf(QUESTION, QUESTION_LINE))!, '2026-10-25T21:00:00.000Z', 'T')
  const head = `Orch: belt's question since 2026-10-25T21:00:00.000Z (entry ${asked.id})`
  const at = '2026-10-25T21:10:00.000Z'
  for (const [text, by, expected] of [
    ['answered from the pane: A : "ship" it', 'pane', `[module] Settled in the pane: ${head} — answered at ${at}. ${DROP}`],
    ["withdrawn: answered in the sender's own tab", 'tab', `[module] Settled in Orch: belt's tab: ${head} — answered there. ${DROP}`],
    ["withdrawn: answered in the sender's own tab", 'sender', `[module] Settled in Orch: belt's tab: ${head} — answered there. ${DROP}`],
    ['withdrawn: superseded by s-one-17-abc', 'sender', `[module] Settled superseded: ${head} — by s-one-17-abc, present that one. ${DROP}`],
    ["withdrawn: the sender's session ended", 'sender', `[module] Settled: ${head} — session ended. ${DROP}`],
    ['withdrawn: handed over to its successor', 'sender', `[module] Settled: ${head} — handed over to its successor. ${DROP}`],
  ] as const) {
    expect(settledText(asked, { text, by, at })).toBe(expected)
  }
  expect(settledText(asked, { text: 'answered from the pane: A : "ship" it', by: 'pane', at })).not.toContain('ship')
})

// A coordinator recorded by its bare name shares it with another session the host lists (a
// session of the same name kept by the host's remote control, say): the host refuses a send to
// that name as ambiguous, and the settled notice would be lost. The registry's own record of the
// session on this machine gives it unambiguously; without one, the refusal names it.
const AMBIGUOUS = "2 agents are named 'Coord: e2e'. Re-send with the ref of the one you mean:\n"
  + '  Coord: e2e [abc] — a session, on this machine, active 36s ago\n'
  + '  Coord: e2e [xyz] — a session, on another machine (Remote Control), active 30m ago'
async function ambiguousCoordinator(registry: Record<string, object>) {
  const { chains, fx } = await relayedProposal()
  fx.files.set(RECORD, JSON.stringify({ name: 'Coord: e2e' }))
  for (const [pid, record] of Object.entries(registry)) fx.files.set(`${HOME}/.claude/sessions/${pid}.json`, JSON.stringify(record))
  const tried: unknown[] = []
  fx.dollar.session.send = async (args: Parameters<World['session']['send']>[0]): Promise<SessionSendResult> => {
    tried.push(args.to)
    if (args.to === 'Coord: e2e') return { isDelivered: false, reason: AMBIGUOUS }
    fx.sent.push(args)
    return { isDelivered: true }
  }
  const asked = only(entries(fx))
  fx.files.set(LISTED, JSON.stringify([asked.id]) + '\n')
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  return { fx, asked, tried }
}

test('a coordinator recorded by a name another session shares is sent the settled notice by its session id', async () => {
  const { fx, asked, tried } = await ambiguousCoordinator({
    4242: { pid: 4242, sessionId: 'coord-session', name: 'Coord: e2e', kind: 'interactive' },
    4343: { pid: 4343, sessionId: 'other-session', name: 'Orch: belt', kind: 'interactive' },
  })
  expect(only(entries(fx)).status).toBe('closed')
  expect(tried).toEqual([{ sessionId: 'coord-session' }])
  expect(fx.sent).toEqual([{ to: { sessionId: 'coord-session' }, text: `[module] Settled: Orch: belt's question since ${asked.since} (entry ${asked.id}) — session ended. ${DROP}` }])
})

test('with no record of it in the registry, the refusal of an ambiguous name is sent again to the one on this machine', async () => {
  const { fx, tried } = await ambiguousCoordinator({})
  expect(tried).toEqual(['Coord: e2e', 'Coord: e2e [abc]'])
  expect(fx.sent.map(s => s.to)).toEqual(['Coord: e2e [abc]'])
  expect(fx.logged.filter(l => !l.includes('round: withdrawn by the sender') && !l.includes('| resting | armed for '))).toEqual([])
})

for (const [label, end, why] of [
  ['its session ending', async (chains: Hooks, fx: ReturnType<typeof fake>) => drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' }), 'session ended'],
] as const) {
  test(`${label} closes every entry the coordinator was shown before it tells it of the first`, async () => {
    const { chains, fx, asked } = await senderWithEntries()
    const second: RoundEntry = { ...asked, id: 'second', blocks: 'phase 9' }
    fx.files.set(`${ROUND}/second.json`, JSON.stringify(second) + '\n')
    fx.files.set(LISTED, JSON.stringify([asked.id, 'second']) + '\n')
    const seen: string[][] = []
    const send = fx.dollar.session.send
    fx.dollar.session.send = async (args: Parameters<World['session']['send']>[0]): Promise<SessionSendResult> => {
      if (args.text.startsWith('[module] Settled')) seen.push([asked.id, 'second'].map(id => entries(fx).find(e => e.id === id)!.status))
      return send(args)
    }
    await end(chains, fx)
    expect(seen).toEqual([['closed', 'closed'], ['closed', 'closed']])
    expect(fx.sent.filter(s => s.text.startsWith('[module] Settled')).map(s => s.text)).toEqual([asked, second].map(e =>
      `[module] Settled: Orch: belt's question since ${e.since} (entry ${e.id}) — ${why}. ${DROP}`))
  })
}

test('a notice that does not fit in what the session end leaves is one log line, the entries closed all the same', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  const second: RoundEntry = { ...asked, id: 'second', blocks: 'phase 9' }
  fx.files.set(`${ROUND}/second.json`, JSON.stringify(second) + '\n')
  fx.files.set(LISTED, JSON.stringify([asked.id, 'second']) + '\n')
  fx.dollar.session.send = () => new Promise<never>(() => undefined)
  const ended = { sessionId: 's-one' }
  const budget = { remainingMs: 60 }
  expect(await drive(chains, 'session.end', fx.dollar, ended, budget)).toBe(ended)
  expect([asked.id, 'second'].map(id => entries(fx).find(e => e.id === id)!.status)).toEqual(['closed', 'closed'])
  for (const id of [asked.id, 'second']) expect(fx.logged.filter(l => l.endsWith(`| round: no time left to tell Coord: ops [abc] that ${id} is settled`)).length).toBe(1)
})

test('a coordinator on another machine is told nothing of a withdrawal in this round, and the entry is only withdrawn', async () => {
  const chains = mounted()
  const fx = fake({ remote: true })
  // The round on this machine holds the sender's entry, listed as if shown: only a coordinator on
  // this machine reads it, so it is neither closed nor told.
  const asked = roundEntry('s-one', 'Orch: belt', parseWait(answerOf(QUESTION, QUESTION_LINE))!, '2026-10-25T21:00:00.000Z', 'T')
  fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
  fx.files.set(LISTED, JSON.stringify([asked.id]) + '\n')
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  expect([only(entries(fx)).status, only(entries(fx)).answer?.text]).toEqual(['withdrawn', "the sender's session ended"])
  expect(fx.sent.filter(s => s.text.startsWith('[module] Settled'))).toEqual([])
})

// --- what a turn truly waits on ------------------------------------------------------------

// A turn that waits on a command of its own, or that declares a wait on the operator blocking
// nothing, asks him nothing: neither is entered in the round, nor sent, nor kept as a wait.
test('an operator wait blocking nothing is no wait', () => {
  for (const blocks of ['nothing', 'Nothing.', 'none', 'nothing yet', 'n/a', '-', '']) {
    expect([blocks, declaredWait({ kind: 'operator', blocks }, 'Watching.')]).toEqual([blocks, null])
  }
  expect(declaredWait({ kind: 'operator', blocks: 'none', urgent: true }, 'Watching.')).toBeNull()
})

for (const line of ['waiting: tool — the deploy monitor', 'waiting: operator — blocks: nothing', 'waiting: deferred — row 5, G5, G6']) {
  test(`a turn ending on « ${line} » enters nothing, sends nothing, and clears the wait`, async () => {
    const chains = mounted()
    const local = fake()
    await drive(chains, 'turn.complete', local.dollar, turnEnd(answerOf('Monitor event: deploy 1 done.', line)))
    expect(entries(local).length).toBe(0)
    expect(local.sent.length).toBe(0)
    expect(local.row()!.waiting ?? null).toBeNull()
    expect(local.row()!.blocks ?? null).toBeNull()
    const remote = fake({ remote: true })
    await drive(chains, 'turn.complete', remote.dollar, turnEnd(answerOf('Monitor event: deploy 1 done.', line)))
    // The row the measure sends a remote coordinator may follow; no wait is reported in it.
    expect(remote.sent.filter(s => /waits for the operator|reports its work done/.test(s.text))).toEqual([])
    expect(remote.sent.every(s => !s.text.includes('the deploy monitor') && !s.text.includes('blocks: nothing'))).toBe(true)
  })
}

test('after the coordinator settles it, the same proposal made again is entered again', async () => {
  const chains = mounted()
  const fx = fake()
  const ask = turnEnd(PROPOSAL)
  await drive(chains, 'turn.complete', fx.dollar, ask)
  const first = only(entries(fx))
  // The coordinator's close, as its settle writes it: the entry closed (the wait file left to the relay).
  const path = `${ROUND}/${first.id}.json`
  fx.files.set(path, JSON.stringify({ ...first, status: 'closed', answer: { text: 'A', by: 'coordinator', at: first.at } }) + '\n')
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, ask)
  const again = JSON.parse(fx.files.get(path)!) as RoundEntry
  expect(entries(fx).length).toBe(1)
  expect(again.status).toBe('open')
  expect(again.answer).toBeNull()
  expect(fx.row()!.relayed).toBe(fingerprint(parseWait(PROPOSAL)!))
  expect(fx.sent.length).toBe(0)
  // An entry the coordinator archived is no file at all: entered again as well.
  fx.files.delete(path)
  await drive(chains, 'turn.complete', fx.dollar, ask)
  expect((JSON.parse(fx.files.get(path)!) as RoundEntry).status).toBe('open')
})

test('an open entry, the same wait again, is not entered twice', async () => {
  const chains = mounted()
  const fx = fake()
  const ask = turnEnd(PROPOSAL)
  await drive(chains, 'turn.complete', fx.dollar, ask)
  const first = only(entries(fx))
  const path = `${ROUND}/${first.id}.json`
  // A mark only the first writing carries: a second writing would erase it.
  const at = '2026-11-18T13:01:19.825Z'
  fx.files.set(path, JSON.stringify({ ...first, at, marked: true }) + '\n')
  await drive(chains, 'turn.complete', fx.dollar, ask)
  expect(entries(fx).length).toBe(1)
  expect((JSON.parse(fx.files.get(path)!) as { marked?: boolean }).marked).toBe(true)
  // A done declared again after the session worked is a new fact, dated by its declaration: one entry, open, the old one gone.
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, ask)
  const again = only(entries(fx))
  expect([again.id, again.status]).toEqual([first.id, 'open'])
  expect(again.at).not.toBe(at)
  expect((JSON.parse(fx.files.get(path)!) as { marked?: boolean }).marked).toBeUndefined()
})

// --- a coordinator on another machine: the entry carried to its round, acknowledged ------------

// Two machines, each its own module over its own files: the sender, an orchestrator whose
// coordinator a peer delivery taught, and the coordinator, registered on its own machine. A line
// one sends is handed to the other's receive as the host delivers it, in its envelope.
const SENDER_AT = 'uds:/tmp/cc-socks/501.sock'
const COORD_ROW = `${HOME}/.claude/claude-orchestrator/store/sessions/s-coord`

function coordinatorMachine(over: Parameters<typeof fake>[0] = {}) {
  const fx = fake({ name: 'Coord: ops [abc]', role: 'coordinator', ...over })
  fx.files.set(COORD_ROW, fx.files.get(ROW)!)
  fx.files.delete(ROW)
  fx.dollar.session.id = async () => 's-coord'
  return fx
}

function delivered(from: string, fromName: string, body: string) {
  return { text: `<cross-session-message from="${from}" from-name="${fromName}">\n${body}\n</cross-session-message>`, origin: { kind: 'peer' } }
}

// --- an answer that reached the orchestrator by a message --------------------------------------

test('the orchestrator settles its own open question when it acts on an answer by message: answered, by message, with its author', async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
  const asked = only(entries(fx))
  const call = await toolHandler()(fx.dollar, byMessage(asked.id, 'Coord: ops [abc]'))
  expect(call.isError).toBeUndefined()
  const now = only(entries(fx))
  expect([now.id, now.status, now.answer?.by, now.answer?.author]).toEqual([asked.id, 'answered', 'message', 'Coord: ops [abc]'])
  expect((await toolHandler()(fx.dollar, byMessage(asked.id, ''))).isError).toBe(true)
  expect((await toolHandler()(fx.dollar, { ...byMessage(asked.id, 'x'), agentId: 'a' })).isError).toBe(true)
})

// A coordinator's and an auditor's question is closed by the tool as an orchestrator's is (row 161-bis).
for (const [name, role] of [['Coord: ops [abc]', 'coordinator'], ['Audit: method', 'auditor']] as const) {
  test(`a tool call from a ${role} marks its open question answered by message`, async () => {
    const chains = mounted()
    const fx = fake({ name, role })
    await drive(chains, 'turn.complete', fx.dollar, turnEnd(PROPOSAL))
    const asked = only(entries(fx))
    const call = await toolHandler()(fx.dollar, byMessage(asked.id, 'Coord: other [def]'))
    expect(call.isError).toBeUndefined()
    const now = only(entries(fx))
    expect([now.id, now.status, now.answer?.by, now.answer?.author]).toEqual([asked.id, 'answered', 'message', 'Coord: other [def]'])
  })
}

test('a tool call from a session that is no orchestrator, coordinator or auditor settles nothing', async () => {
  const fx = fake({ name: 'Agent: belt-p3', role: 'worker' })
  const asked = { ...roundEntry('s-one', 'Orch: belt', parseWait(answerOf(QUESTION, QUESTION_LINE))!, 'T', 'T') }
  fx.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify(asked) + '\n')
  expect((await toolHandler()(fx.dollar, byMessage(asked.id, 'x'))).isError).toBe(true)
  expect(entries(fx).map(e => e.status)).toEqual(['open'])
})

// The settle call of an answer that reached the asker by a message.
const byMessage = (id: string, author: string) => ({ id, outcome: 'answered-by-message', answer: 'A, ship it', author })

// The handler registered for the settle tool, its matcher read.
function toolHandler(): (dollar: World, e: Events['tool.call']) => Promise<{ isError: unknown }> {
  const hook = hookOf(mounted(), 'tool.call', { tool: 'mcp__orchestrator__settle' })
  return async (dollar, e) => ({ isError: fieldsOf(await hook.handler(dollar, e, async x => x))?.['isError'] })
}

test('the notice of a question settled in the tab carries his words on one line', () => {
  const asked = roundEntry('s-one', 'Orch: belt', parseWait(answerOf(QUESTION, QUESTION_LINE))!, '2026-10-14T08:00:00.000Z', 'T')
  const notice = settledText(asked, { text: "withdrawn: answered in the sender's own tab", by: 'tab', at: 'T', typed: 'B,\nkeep it small' })
  expect(notice).toContain(`(entry ${asked.id}) — answered there: "B, keep it small". ${DROP}`)
  expect(settledText(asked, { text: "withdrawn: answered in the sender's own tab", by: 'tab', at: 'T' })).toContain(`— answered there. ${DROP}`)
})

// --- a question asked with ask, its coordinator on another machine (remote-asked.ts) ------------

// The asker's machine owns the question; the coordinator's machine keeps a replica, which its pane
// draws and answers. Each module over its own files, a line one sends handed to the other's receive.
const ASKED_FIELDS = {
  subject: 'merge order', context: 'Two pull requests touch one file.', question: 'Which merges first?',
  choice_a: 'acme/app#1 first', choice_b: 'acme/app#2 first', recommended: 'A', why: 'no rebase', blocks: 'acme/app#1',
}
const objectAt = (fx: ReturnType<typeof fake>, id: string) => JSON.parse(fx.files.get(`${ROUND}/${id}.json`)!)
// A session's start as the host hands it to the module.
const STARTED = { cwd: '/tmp/w', surface: 'terminal', isInteractive: true }

// The coordinator's own module reads the settle: the host refuses a message to oneself. Its record's
// pid, in the host's registry, names the session the module runs in.
function recordedAsSelf(fx: ReturnType<typeof fake>, name = 'Coord: ops [abc]') {
  fx.files.set(RECORD, JSON.stringify({ name, tty: '/dev/ttys9', pid: 7001 }))
  fx.files.set(`${HOME}/.claude/sessions/7001.json`, JSON.stringify({ pid: 7001, sessionId: 's-coord', name: 'Coord: ops' }))
  const submitted: string[] = []
  fx.dollar.prompt.submit = async (args: { text: string }) => { submitted.push(args.text); return undefined }
  const send = fx.dollar.session.send
  fx.dollar.session.send = async (args: Parameters<World['session']['send']>[0]): Promise<SessionSendResult> => {
    const self = typeof args.to === 'string' ? args.to === name : args.to.sessionId === 's-coord'
    return self ? { isDelivered: false, reason: `'${name}' is this session itself` } : send(args)
  }
  return submitted
}
const settleLoop = () => new Promise<void>(resolve => { setTimeout(resolve, 0) })

test("a settle read by another session's module is sent to the coordinator its record's pid names, and submitted nowhere", async () => {
  const chains = mounted()
  const fx = fake()
  fx.files.set(RECORD, JSON.stringify({ name: 'Coord: ops [abc]', tty: '/dev/ttys9', pid: 7001 }))
  fx.files.set(`${HOME}/.claude/sessions/7001.json`, JSON.stringify({ pid: 7001, sessionId: 's-coord', name: 'Coord: ops' }))
  const submitted: string[] = []
  fx.dollar.prompt.submit = async (args: { text: string }) => { submitted.push(args.text); return undefined }
  withAsked(fx)
  fx.files.set(LISTED, JSON.stringify(['q-mine']) + '\n')
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  await settleLoop()
  expect(fx.sent.filter(s => s.text.startsWith('[module] Settled')).map(s => s.to)).toEqual(['Coord: ops [abc]'])
  expect(submitted).toEqual([])
})

test('a question the coordinator asked itself, withdrawn as its session ends, is no settled notice to it', async () => {
  const chains = mounted()
  // The asker is named without the reference the coordinator's record carries.
  const coordinator = coordinatorMachine({ name: 'Coord: ops' })
  coordinator.dollar.ui.log = () => undefined
  const submitted = recordedAsSelf(coordinator)
  askTurnStarted()
  const asked = await callAsk(coordinator.dollar, { tool: 'mcp__orchestrator__ask', ...ASKED_FIELDS })
  const id = /Asked as (q-\S+?):/.exec(asked.result)![1]!
  coordinator.files.set(LISTED, JSON.stringify([id]))
  await drive(chains, 'session.end', coordinator.dollar, { sessionId: 's-coord' })
  await settleLoop()
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'withdrawn' })
  expect(submitted).toEqual([])
  expect(coordinator.logged.filter(l => l.includes('settled notice'))).toEqual([])
})

// --- a sender on one account, its coordinator on another (row 582, 2026-11-30) --------------------

// The host reaches no session of another account, by name or by Remote Control address: every send
// from the sender's machine to the coordinator is refused. The coordinator's machine reaches the
// sender's over ssh (remote-machines.json): the pull reads its round, the inbox takes its lines.
const ORCH_ROOT = `${HOME}/.claude/claude-orchestrator`
const OTHER_ACCOUNT = "No agent named 'Coord: ops [abc]' is reachable."

// The line an inbox write carries, its shell quoting undone, and the root it is written under.
function inboxLineOf(script: string): { root: string; sub: string; name: string; line: string } | null {
  const found = /printf '%s\\n' ('(?:[^']|'\\'')*') > '([^']*)\/round\/(inbox|todo-inbox)\/\.tmp-([^']+)'/.exec(script)
  return found ? { root: found[2]!, sub: found[3]!, name: found[4]!, line: found[1]!.slice(1, -1).replace(/'\\''/g, "'") } : null
}

// The files a write over ssh decodes before its line (an image a to-do carries), at the path each is moved to.
function filesOf(script: string): { path: string; text: string }[] {
  return [...script.matchAll(/base64 -d > '([^']*)' <<'B64'\n([\s\S]*?)\nB64\nmv -f '\1' '([^']*)'/g)]
    .map(found => ({ path: found[3]!, text: atob(found[2]!.replace(/\n/g, '')) }))
}

// The owner's machine as the coordinator's ssh reaches it: `izno`, its round read from the sender's
// files under ORCH_ROOT and from any other root's, an inbox line written under the root it names.
// `fail` makes the next reads fail as ssh would, `stdout` replaces what a read prints.
type Remote = {
  calls: string[]
  roots: Map<string, Map<string, string>>
  fail: { exitCode: number; stderr: string } | 'throw' | null
  inboxFail: { exitCode: number; stderr: string } | null
  stdout: string | null
  // A removal of the lines taken that throws, as an ssh cut would.
  removeFail?: 'throw'
  // An inbox write refused by `inboxFail` whose line lands all the same, as an ssh cut after the write.
  landed?: true
}
// Where a session leaves its lines for the coordinator's machine (remote-pull.ts leaveLine), and an
// orchestrator its closing proposal (supervision.ts leaveProposal).
const LEFT_LINES = `${ORCH_ROOT}/left-lines/`
const LEFT_ENTRIES = `${ORCH_ROOT}/left-entries/`
const leftEntries = (fx: ReturnType<typeof fake>) => [...fx.files.keys()].filter(p => p.startsWith(LEFT_ENTRIES))
function sshTo(coordinator: ReturnType<typeof fake>, sender: ReturnType<typeof fake>): Remote {
  const remote: Remote = { calls: [], roots: new Map(), fail: null, inboxFail: null, stdout: null }
  coordinator.files.set(`${ORCH_ROOT}/remote-machines.json`, JSON.stringify({ version: 1, machines: { iznoserver: 'izno' } }))
  const run = coordinator.dollar.process.run
  coordinator.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => {
    if (argv[0] !== '/usr/bin/ssh') return (run as (a: readonly string[], o?: unknown) => Promise<never>)(argv, init)
    expect(argv.slice(-2)).toEqual(['izno', REMOTE_SHELL])
    const script = init?.stdin ?? ''
    if (script === PULL_COMMAND) {
      remote.calls.push('pull')
      if (remote.fail === 'throw') throw new Error('ssh: timed out')
      if (remote.fail !== null) return { ...remote.fail, stdout: '' }
      if (remote.stdout !== null) return { exitCode: 0, stdout: remote.stdout, stderr: '' }
      const objects = [...sender.files.entries()].filter(([p]) => p.startsWith(`${ROUND}/q-`)).map(([, text]) => text.trim())
      const rows = [...sender.files.entries()].filter(([p]) => p.startsWith(`${HOME}/.claude/claude-orchestrator/left-rows/`)).map(([, text]) => `@row ${text.trim()}`)
      const shown = [...sender.files.entries()].filter(([p]) => p.startsWith(`${HOME}/.claude/claude-orchestrator/left-shown/`)).map(([, text]) => `@shown ${text.trim()}`)
      const workers = [...sender.files.entries()].filter(([p]) => p.startsWith(`${HOME}/.claude/claude-orchestrator/left-workers/`)).map(([, text]) => `@workers ${text.trim()}`)
      const left = [...sender.files.entries()].filter(([p]) => p.startsWith(LEFT_ENTRIES) && p.endsWith('.json')).map(([, text]) => `@entry ${text.trim()}`)
      const lines = [...sender.files.entries()].filter(([p]) => p.startsWith(LEFT_LINES) && p.endsWith('.line')).map(([p, text]) => `@line ${p.slice(LEFT_LINES.length)} ${text.trim()}`)
      const others = [...remote.roots.entries()].flatMap(([root, files]) => [`@root ${root}`, ...[...files.entries()]
        .map(([p, text]) => (p.startsWith(`${root}/left-lines/`) ? `@line ${p.slice(root.length + '/left-lines/'.length)} ${text.trim()}` : text.trim()))])
      return { exitCode: 0, stdout: [`@root ${ORCH_ROOT}`, ...objects, ...rows, ...shown, ...workers, ...left, ...lines, ...others, ''].join('\n'), stderr: '' }
    }
    // The removal of the lines the pull took there: `rm -f` and their quoted paths.
    if (script.startsWith('rm -f ')) {
      remote.calls.push('remove')
      if (remote.removeFail === 'throw') throw new Error('ssh: connection reset')
      for (const found of script.matchAll(/'([^']*)'/g)) for (const files of [sender.files, ...remote.roots.values()]) files.delete(found[1]!)
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    const inbox = inboxLineOf(script)
    if (inbox === null) return { exitCode: 1, stdout: '', stderr: 'unknown command' }
    remote.calls.push(inbox.root === ORCH_ROOT ? 'inbox' : `inbox ${inbox.root}`)
    if (remote.inboxFail !== null && remote.landed !== true) return { ...remote.inboxFail, stdout: '' }
    const files = inbox.root === ORCH_ROOT ? sender.files : remote.roots.get(inbox.root)
    for (const file of filesOf(script)) files?.set(file.path, file.text)
    files?.set(`${inbox.root}/round/${inbox.sub}/${inbox.name}`, `${inbox.line}\n`)
    return remote.inboxFail !== null ? { ...remote.inboxFail, stdout: '' } : { exitCode: 0, stdout: '', stderr: '' }
  }
  return remote
}

function acrossAccounts(over: Parameters<typeof fake>[0] = {}) {
  forgetInboxTimer()
  forgetPulls()
  const chains = mounted()
  const sender = fake({ remote: true, ...over })
  sender.dollar.ui.log = () => undefined
  sender.dollar.session.send = async () => ({ isDelivered: false, reason: OTHER_ACCOUNT })
  const submitted: string[] = []
  sender.dollar.prompt.submit = async (input: { text: string }) => { submitted.push(input.text); return undefined }
  const coordinator = coordinatorMachine()
  const remote = sshTo(coordinator, sender)
  return { chains, sender, coordinator, remote, ssh: remote.calls, submitted }
}

async function askedAcross(over: Parameters<typeof fake>[0] = {}) {
  const world = acrossAccounts(over)
  askTurnStarted()
  const asked = await callAsk(world.sender.dollar, { tool: 'mcp__orchestrator__ask', ...ASKED_FIELDS })
  const id = /Asked as (q-\S+?):/.exec(asked.result)![1]!
  // Nothing is sent to the coordinator's machine: its pull reads the question there.
  expect([objectAt(world.sender, id).replica, world.sender.sent]).toEqual([undefined, []])
  return { ...world, id }
}

test('a question asked on another account reaches the coordinator\'s round over ssh, and the push is acknowledged through the inbox', async () => {
  const { sender, coordinator, ssh, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  expect(objectAt(coordinator, id)).toMatchObject({ id, status: 'open', seq: 1, origin: { address: 'ssh:iznoserver' } })
  expect(ssh).toEqual(['pull', 'inbox'])
  await readInbox(sender.dollar)
  expect(objectAt(sender, id).replica.state).toBe('acked')
  expect([...sender.files.keys()].filter(p => p.startsWith(`${ROUND}/inbox/`))).toEqual([])
  // Acknowledged: the next pull takes nothing again and writes nothing.
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(ssh).toEqual(['pull', 'inbox', 'pull'])
})

test('the pane\'s answer on another account\'s question goes through the inbox to its asker\'s model, and the owner\'s close delivers it', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  expect(objectAt(coordinator, id).delivery).toMatchObject({ state: 'sent', attempts: 1 })
  expect(objectAt(coordinator, id).delivery.reason).toBeUndefined()
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', seq: 2, answer: { text: 'B : acme/app#2 first', by: 'pane' } })
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toContain('B : acme/app#2 first')
  // The owner's close, read at the next pull, is the answer's acknowledgment.
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', seq: 2, delivery: { state: 'delivered' } })
  await readInbox(sender.dollar)
  expect(objectAt(sender, id).replica).toMatchObject({ seq: 2, state: 'acked' })
})

test('the inbox reading ends and removes its line while the host holds the asker\'s model prompt, so the next answer is read at once', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  // The host holds a prompt submitted over a running turn until that turn ends.
  sender.dollar.prompt.submit = () => new Promise(() => undefined)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  const read = await Promise.race([readInbox(sender.dollar).then(() => 'ended'), new Promise(resolve => setTimeout(() => resolve('held'), 200))])
  expect(read).toBe('ended')
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered' })
  expect([...sender.files.keys()].filter(p => p.startsWith(`${ROUND}/inbox/`))).toEqual([])
})

test('a question withdrawn on another account while the coordinator never reached it closes its replica at the next pull', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await settle(sender.dollar, { id, outcome: 'withdrawn', text: 'moot now', author: null, work: null })
  // Nothing is sent: the close waits for the pull, its replica state still the seq last read there.
  expect([objectAt(sender, id).replica, sender.sent]).toEqual([expect.objectContaining({ seq: 1, state: 'acked' }), []])
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ id, status: 'withdrawn', seq: 2 })
})

test('an asker waiting on the operator reads its inbox on a timer, with no turn ending', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  const timers = () => sender.later.filter(t => t.ms === INBOX_EVERY_MS && !t.cancelled)
  expect(timers().length).toBe(1)
  await pullRemoteAsked(coordinator.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  await timers().at(-1)!.fn()
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', answer: { by: 'pane' } })
  expect(submitted.length).toBe(1)
  // Answered: no question of its own is open, the timer is not armed again.
  expect(timers().length).toBe(1)
})

test('an answer to a question another live session here asked is left in the inbox for that session', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  const other = { ...sender.dollar, session: { ...sender.dollar.session, id: async () => 's-other' } }
  await readInbox(other as typeof sender.dollar)
  expect(objectAt(sender, id).status).toBe('open')
  expect(submitted).toEqual([])
  expect([...sender.files.keys()].filter(p => p.startsWith(`${ROUND}/inbox/`) && !p.slice(`${ROUND}/inbox/`.length).startsWith('.')).length).toBe(1)
})

test('a turn end reads the inbox', async () => {
  const { chains, sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await drive(chains, 'turn.complete', sender.dollar, turnEnd(PROPOSAL))
  expect(objectAt(sender, id).replica.state).toBe('acked')
})

// --- review round 1 ------------------------------------------------------------------------------

const inboxFiles = (fx: ReturnType<typeof fake>, root = ORCH_ROOT) => [...fx.files.keys()].filter(p => p.startsWith(`${root}/round/inbox/`))
// The request lines carried with `todo`, in their own directory beside the inbox.
const todoFiles = (fx: ReturnType<typeof fake>) => [...fx.files.keys()].filter(p => p.startsWith(`${ORCH_ROOT}/round/todo-inbox/`) && !p.includes('/images/'))
// The answer's last send made ANSWER_RESEND_MS ago, as the next wake finds it.
function ageDelivery(fx: ReturnType<typeof fake>, id: string): void {
  const now = objectAt(fx, id)
  fx.files.set(`${ROUND}/${id}.json`, `${JSON.stringify({ ...now, delivery: { ...now.delivery, at: new Date(Date.now() - ANSWER_RESEND_MS - 1000).toISOString() } })}\n`)
}
// An open question owned on the far machine under another module root, never pushed.
function ownedElsewhere(id: string): string {
  return `${JSON.stringify({
    v: 2, id, sender: { session: 's-perso', name: 'Orch: perso', role: 'orchestrator', machine: 'IznoServer' }, subject: 'torrent order',
    context: 'Two downloads compete.', ask: 'Which first?', choices: [{ letter: 'A', text: 'one' }, { letter: 'B', text: 'two' }],
    recommended: 'A', why: 'smaller', blocks: 'tm#1', status: 'open', at: new Date().toISOString(), answer: null, seq: 1,
  })}\n`
}
const PERSO_ROOT = '/srv/owner/.claude-perso/claude-orchestrator'

test('item 3: on a machine with two module roots, the answer to a question goes to the inbox of the root it was read under', async () => {
  const { sender, coordinator, remote, ssh, id } = await askedAcross()
  const other = 'q-perso-mx000000-0000'
  remote.roots.set(PERSO_ROOT, new Map([[`${PERSO_ROOT}/round/${other}.json`, ownedElsewhere(other)]]))
  await pullRemoteAsked(coordinator.dollar)
  expect(objectAt(coordinator, other)).toMatchObject({ origin: { address: 'ssh:iznoserver' } })
  // Each push acknowledged under its own root.
  expect(ssh).toEqual(['pull', 'inbox', `inbox ${PERSO_ROOT}`])
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  expect(ssh.at(-1)).toBe('inbox')
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', answer: { text: 'B : acme/app#2 first' } })
})

test('item 3: a module loaded again reads the machine once to find the root of the question it writes about', async () => {
  const { sender, coordinator, remote, ssh, id } = await askedAcross()
  const other = 'q-perso-mx000000-0000'
  remote.roots.set(PERSO_ROOT, new Map([[`${PERSO_ROOT}/round/${other}.json`, ownedElsewhere(other)]]))
  await pullRemoteAsked(coordinator.dollar)
  forgetPulls()
  await answerAskedFromPane(coordinator.dollar, other, 'A : one')
  expect(ssh.slice(-2)).toEqual(['pull', `inbox ${PERSO_ROOT}`])
  expect(inboxFiles(sender).length).toBe(1)
  expect(objectAt(coordinator, id).delivery).toBeUndefined()
})

test('item 4: a pulled object whose id is no id ask gives writes no file, and is said once', async () => {
  const { coordinator, remote } = acrossAccounts()
  const evil = JSON.parse(ownedElsewhere('q-x-mx000000-0000'))
  remote.stdout = `@root ${ORCH_ROOT}\n${JSON.stringify({ ...evil, id: '../../../evil' })}\n`
  const before = new Set(coordinator.files.keys())
  await pullRemoteAsked(coordinator.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect([...coordinator.files.keys()].filter(p => !before.has(p) && !p.endsWith('.log'))).toEqual([])
  expect(coordinator.logged.filter(l => l.includes('has an id ask never gives')).length).toBe(1)
  expect(remote.calls).toEqual(['pull', 'pull'])
})

test('item 5: an owner that learnt no coordinator is read over ssh, takes the acknowledgment and the answer from its inbox, and its close delivers the answer', async () => {
  const { sender, coordinator, ssh, submitted, id } = await askedAcross({ coordinator: null })
  expect(objectAt(sender, id).replica).toBeUndefined()
  // No coordinator learnt: the inbox is still read on a timer while the question is open.
  const timers = () => sender.later.filter(t => t.ms === INBOX_EVERY_MS && !t.cancelled)
  expect(timers().length).toBe(1)
  await pullRemoteAsked(coordinator.dollar)
  await timers().at(-1)!.fn()
  expect(objectAt(sender, id).replica).toMatchObject({ seq: 1, state: 'acked' })
  // Acknowledged: the next pull writes nothing.
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(ssh).toEqual(['pull', 'inbox', 'pull'])
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  await timers().at(-1)!.fn()
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', seq: 2, answer: { text: 'A : acme/app#1 first', by: 'pane' } })
  expect(submitted.length).toBe(1)
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', seq: 2, delivery: { state: 'delivered' } })
})

test('item 5: an answer reaching the inbox of an owner that learnt no coordinator before the acknowledgment is applied all the same', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross({ coordinator: null })
  await pullRemoteAsked(coordinator.dollar)
  for (const p of inboxFiles(sender)) sender.files.delete(p)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', seq: 2, replica: { seq: 1, state: 'acked' } })
  expect(submitted.length).toBe(1)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(coordinator, id).delivery.state).toBe('delivered')
})

test('item 6: a read that fails says its cause with ssh\'s words, once while it stays the same, again when it changes', async () => {
  const { coordinator, remote } = acrossAccounts()
  remote.fail = { exitCode: 255, stderr: 'Host key verification failed.\nmore' }
  const t0 = Date.now()
  await pullRemoteAsked(coordinator.dollar, t0)
  await pullRemoteAsked(coordinator.dollar, t0 + 30_000)
  const failures = () => coordinator.logged.filter(l => l.includes('could not be read over ssh'))
  expect(failures().length).toBe(1)
  expect(failures()[0]).toContain('(exit 255: Host key verification failed.)')
  remote.fail = 'throw'
  await pullRemoteAsked(coordinator.dollar, t0 + 90_000)
  expect(failures().length).toBe(2)
  expect(failures()[1]).toContain('no answer: ssh: timed out')
  remote.fail = null
  await pullRemoteAsked(coordinator.dollar, t0 + 210_000)
  expect(coordinator.logged.filter(l => l.includes('the round of iznoserver is read over ssh')).length).toBe(1)
})

test('item 6: a read with no module root, or with lines that are no question, says so; a question it cannot read is said once', async () => {
  const { coordinator, remote } = acrossAccounts()
  remote.stdout = ''
  await pullRemoteAsked(coordinator.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(coordinator.logged.filter(l => l.includes('no module root is there')).length).toBe(1)
  const bad = JSON.stringify({ ...JSON.parse(ownedElsewhere('q-bad-mx000000-0000')), status: 'pondering' })
  remote.stdout = `@root ${ORCH_ROOT}\n{"id":"q-half-mx000000-0000","sub\n${bad}\n`
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  await pullRemoteAsked(coordinator.dollar, Date.now() + 3 * PULL_EVERY_MS)
  expect(coordinator.logged.filter(l => l.includes('1 line(s) of the round of iznoserver are no object')).length).toBe(1)
  expect(coordinator.logged.filter(l => l.includes('the object q-bad-mx000000-0000 of the round of iznoserver is no question')).length).toBe(1)
  expect(coordinator.files.has(`${ROUND}/q-bad-mx000000-0000.json`)).toBe(false)
})

// --- the row of an orchestrator on another account (row 619, 2026-11-30) ------------------------
// No send crosses accounts: the orchestrator leaves its row under its data root, and the coordinator's
// pull stores it as a row received.
const PULLED_ROW = `${HOME}/.claude/claude-orchestrator/store/remote-rows/Orch__belt`

// What a session's module submitted to its own model.
function promptsOf(fx: ReturnType<typeof fake>): string[] {
  const prompted: string[] = []
  fx.dollar.prompt.submit = async (input: { text: string }) => { prompted.push(input.text); return undefined }
  return prompted
}

test('an orchestrator on another account, every send to its coordinator refused, shows in the coordinator\'s store through the pull', async () => {
  const { sender, coordinator, ssh } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  await leaveOwnRow(sender.dollar, 's-one')
  expect(sender.sent).toEqual([])
  await pullRemoteAsked(coordinator.dollar)
  expect(ssh).toEqual(['pull'])
  // The module alone carried it: the coordinator's model was handed nothing.
  expect([coordinator.sent, prompted]).toEqual([[], []])
  expect(parseRemoteRow(`${ROW_MARKER}${coordinator.files.get(PULLED_ROW) ?? ''}`)).toMatchObject({ name: 'Orch: belt', role: 'orchestrator' })
})

// Row 986: a remote close or pause removes the row its orchestrator left on its own machine (session end), and nothing
// ended the copy held here, drawn live until the stale bound, a day.
test('a row its machine no longer leaves ends here with what it showed', async () => {
  const { sender, coordinator } = acrossAccounts()
  const home = `${HOME}/.claude/claude-orchestrator`
  sender.files.set(`${home}/store/shown/s-one`, JSON.stringify({ prose: [{ at: '2026-12-02T15:26:00.000Z', text: 'On merge acme/app#816 ?' }] }) + '\n')
  await leaveOwnRow(sender.dollar, 's-one')
  await pullRemoteAsked(coordinator.dollar)
  const shownHere = `${HOME}/.claude/claude-orchestrator/store/remote-shown/Orch__belt`
  expect([coordinator.files.has(PULLED_ROW), coordinator.files.has(shownHere)]).toEqual([true, true])
  // The session ended there: its left files went with it (supervision.ts forgetLeftRow).
  for (const path of [...sender.files.keys()]) if (path.startsWith(`${home}/left-`)) sender.files.delete(path)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect([coordinator.files.has(PULLED_ROW), coordinator.files.has(shownHere)]).toEqual([false, false])
  expect(await readRemoteRows(coordinator.dollar)).toEqual([])
})

// Row 704: a prose question and an idle wait of an orchestrator on another machine reached the sender's pane only.
test('a question an orchestrator wrote in prose, and what its orchestration waits on, reach a coordinator on another machine through its row', async () => {
  const { sender, coordinator } = acrossAccounts()
  const since = '2026-12-02T15:26:00.000Z'
  // Its own agents read: none lives on its tab, so none works.
  sender.files.set(ROW, JSON.stringify({ ...JSON.parse(sender.files.get(ROW)!), config: `${HOME}/.claude/plan`, tty: 'ttys001', chain_owner: 'OWN-1' }) + '\n')
  const run = sender.dollar.process.run
  sender.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => argv[0] === 'ps' && argv[1] === '-A'
    ? { exitCode: 0, stdout: '  501 S+ ttys001\n', stderr: '' }
    : run(argv, init)
  sender.files.set(`${HOME}/.claude/claude-orchestrator/store/shown/s-one`, JSON.stringify({
    prose: [{ at: since, text: 'On merge acme/app#816 ?' }],
    awaits: { since, on: 'Watch the CI run', until: null },
  }) + '\n')
  await leaveOwnRow(sender.dollar, 's-one')
  // The line of the row is the sixteen fields a coordinator of an earlier release reads: what it shows is a file beside it.
  const line = JSON.parse(sender.files.get(`${HOME}/.claude/claude-orchestrator/left-rows/Orch__belt.json`)!)
  expect(Object.keys(line)).not.toContain('shown')
  expect(parseRemoteRow(`${ROW_MARKER}${JSON.stringify(line)}`)).not.toBeNull()
  await pullRemoteAsked(coordinator.dollar)
  const row = JSON.parse(coordinator.files.get(PULLED_ROW)!)
  expect(Object.keys(row)).not.toContain('shown')
  coordinator.files.set(PULLED_ROW, JSON.stringify({ ...row, machine: 'IznoServer' }) + '\n')
  const merged = Object.values(withRemote({}, await readRemoteRows(coordinator.dollar), Date.now(), REMOTE_STALE_AFTER_MS))
  expect(proseNotices(merged).map(one => [one.head.replace(/\(.*\)$/, '()'), one.text])).toEqual([['Not asked with ask — answer in the tab of Orch: belt on IznoServer ()', 'On merge acme/app#816 ?']])
  expect(standstillLines(merged[0]!, [])?.[0]).toMatch(/^Orch: belt · Watch the CI run · no end announced, since /)
  // The operator typed in its tab: nothing is shown any more, the file beside the row goes, and so does the copy kept here.
  const shownFile = `${HOME}/.claude/claude-orchestrator/store/shown/s-one`
  sender.files.set(shownFile, '{}\n')
  await leaveOwnRow(sender.dollar, 's-one')
  expect([...sender.files.keys()].some(path => path.includes('/left-shown/'))).toBe(false)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  const after = Object.values(withRemote({}, await readRemoteRows(coordinator.dollar), Date.now(), REMOTE_STALE_AFTER_MS))
  expect(after.map(row => [row.prose ?? null, row.awaits ?? null])).toEqual([[null, null]])
})

// An earlier release refuses whole a left file holding a field it does not know: `fast` goes in a file of its own.
test('the voie rapide crosses to another machine in a file of its own, the shown file an earlier release reads unchanged', async () => {
  const { sender, coordinator } = acrossAccounts()
  const since = '2026-12-02T15:26:00.000Z'
  const home = `${HOME}/.claude/claude-orchestrator`
  const prose = [{ at: since, text: 'On merge acme/app#816 ?' }]
  sender.files.set(`${home}/store/shown/s-one`, JSON.stringify({ prose, fast: true }) + '\n')
  await leaveOwnRow(sender.dollar, 's-one')
  expect(Object.keys(JSON.parse(sender.files.get(`${home}/left-shown/Orch__belt.json`)!))).toEqual(['name', 'prose'])
  const merged = async (now?: number) => {
    await pullRemoteAsked(coordinator.dollar, now)
    return Object.values(withRemote({}, await readRemoteRows(coordinator.dollar), Date.now(), REMOTE_STALE_AFTER_MS))[0]!
  }
  const on = await merged()
  expect([on.fast, on.prose]).toEqual([true, prose])
  sender.files.set(`${home}/store/shown/s-one`, JSON.stringify({ prose }) + '\n')
  await leaveOwnRow(sender.dollar, 's-one')
  expect([...sender.files.keys()].filter(path => path.includes('/left-shown/'))).toEqual([`${home}/left-shown/Orch__belt.json`])
  expect((await merged(Date.now() + PULL_EVERY_MS)).fast).toBe(undefined)
})

// Row 722: the workers of an orchestrator on another machine, stopped, their prose and their waits, reached no pane after row 704.
test('the workers of an orchestrator on another machine — one on a permission dialog, one with a question in prose, one idle with a wait — reach a coordinator through the pull', async () => {
  const { sender, coordinator } = acrossAccounts()
  const since = '2026-12-02T15:26:00.000Z'
  const home = `${HOME}/.claude/claude-orchestrator`
  const plan = `${HOME}/.claude/plan`
  sender.files.set(ROW, JSON.stringify({ ...JSON.parse(sender.files.get(ROW)!), config: plan, tty: 'ttys001', chain_owner: 'OWN-1' }) + '\n')
  // Three agents on its tab, none busy.
  sender.files.set(`${home}/chains/ttys001.jsonl`, ['ttys005', 'ttys006', 'ttys007'].map(tty => `${JSON.stringify({ tab_id: `t-${tty}`, tty: `/dev/${tty}`, owner: 'OWN-1' })}\n`).join(''))
  const agents = [['771', 'ttys005', 's-w1', 'Impl: stuck'], ['772', 'ttys006', 's-w2', 'Impl: asks'], ['773', 'ttys007', 's-w3', 'Impl: idle']] as const
  for (const [pid, , id, name] of agents) {
    sender.files.set(`${plan}/sessions/${pid}.json`, JSON.stringify({ sessionId: id, name, status: 'idle' }))
    sender.files.set(`${home}/store/sessions/${id}`, JSON.stringify({ role: 'worker', name, pid, repo: null, context_percent: 5, context_tokens: 1, window: 100, model: 'a-model', busy: false, updated_at: since }) + '\n')
  }
  const run = sender.dollar.process.run
  sender.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => argv[0] === 'ps' && argv[1] === '-A'
    ? { exitCode: 0, stdout: `  501 S+ ttys001\n${agents.map(([pid, tty]) => `  ${pid} S+ ${tty}\n`).join('')}`, stderr: '' }
    : run(argv, init)
  sender.files.set(`${home}/store/waits/s-w1`, JSON.stringify({ name: 'Impl: stuck', pid: '771', waiting: 'operator', waiting_since: since, blocks: 'permission dialog: Bash ls', relayed: null }) + '\n')
  sender.files.set(`${home}/store/shown/s-w2`, JSON.stringify({ prose: [{ at: since, text: 'Which branch ?' }] }) + '\n')
  sender.files.set(`${home}/store/shown/s-w3`, JSON.stringify({ awaits: { since, on: 'Run the whole suite', until: null } }) + '\n')
  sender.files.set(`${home}/store/shown/s-one`, JSON.stringify({ awaits: { since, on: 'Watch the CI run', until: null } }) + '\n')
  await leaveOwnRow(sender.dollar, 's-one')
  // A file of its own beside the row: the row's line stays the sixteen fields a coordinator of an earlier release reads.
  const left = `${home}/left-workers/Orch__belt.json`
  expect(JSON.parse(sender.files.get(`${home}/left-rows/Orch__belt.json`)!)).not.toHaveProperty('workers')
  expect(JSON.parse(sender.files.get(left)!).workers.map((one: { name: string }) => one.name)).toEqual(['Impl: stuck', 'Impl: asks', 'Impl: idle'])
  await pullRemoteAsked(coordinator.dollar)
  const row = JSON.parse(coordinator.files.get(PULLED_ROW)!)
  coordinator.files.set(PULLED_ROW, JSON.stringify({ ...row, machine: 'IznoServer' }) + '\n')
  const remote = await readRemoteRows(coordinator.dollar)
  const merged = withRemoteWorkers(withRemote({}, remote, Date.now(), REMOTE_STALE_AFTER_MS), remote)
  expect(Object.values(merged).map(one => [one.role, one.name, one.waiting])).toEqual([['orchestrator', 'Orch: belt', null], ['worker', 'Impl: stuck', 'operator'], ['worker', 'Impl: asks', null], ['worker', 'Impl: idle', null]])
  expect(proseNotices(Object.values(merged)).map(one => [one.head.replace(/\(.*\)$/, '()'), one.text])).toEqual([['Not asked with ask — answer in the tab of Impl: asks on IznoServer ()', 'Which branch ?']])
  const lines = standstillLines(Object.values(merged)[0]!, workerViews(remote[0]!)) ?? []
  expect(lines.map(line => line.replace(/,? since \d\d:\d\d/, ''))).toEqual([
    'Orch: belt · Watch the CI run · no end announced',
    'Impl: stuck · waiting for the operator — blocks: permission dialog: Bash ls',
    'Impl: idle · Run the whole suite · no end announced',
  ])
  // A worker that works leaves nothing to say of what the others wait on; one that no longer shows anything goes with its file.
  sender.files.set(`${home}/store/waits/s-w1`, JSON.stringify({ name: 'Impl: stuck', pid: '771', waiting: null, waiting_since: null, blocks: null, relayed: null }) + '\n')
  sender.files.set(`${home}/store/shown/s-w2`, '{}\n')
  sender.files.set(`${home}/store/shown/s-w3`, '{}\n')
  await leaveOwnRow(sender.dollar, 's-one')
  expect(sender.files.has(left)).toBe(false)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect((await readRemoteRows(coordinator.dollar)).map(one => one.workers ?? null)).toEqual([null])
})

test('a worker that works says nothing of what the others of its orchestrator wait on, and a worker on a dialog is still drawn', async () => {
  const { sender } = acrossAccounts()
  const since = '2026-12-02T15:26:00.000Z'
  const home = `${HOME}/.claude/claude-orchestrator`
  const plan = `${HOME}/.claude/plan`
  sender.files.set(ROW, JSON.stringify({ ...JSON.parse(sender.files.get(ROW)!), config: plan, tty: 'ttys001', chain_owner: 'OWN-1' }) + '\n')
  sender.files.set(`${home}/chains/ttys001.jsonl`, ['ttys005', 'ttys006'].map(tty => `${JSON.stringify({ tab_id: `t-${tty}`, tty: `/dev/${tty}`, owner: 'OWN-1' })}\n`).join(''))
  for (const [pid, id, name, status] of [['771', 's-w1', 'Impl: stuck', 'idle'], ['772', 's-w2', 'Impl: busy', 'busy']]) {
    sender.files.set(`${plan}/sessions/${pid}.json`, JSON.stringify({ sessionId: id, name, status }))
    sender.files.set(`${home}/store/sessions/${id}`, JSON.stringify({ role: 'worker', name, pid, repo: null, context_percent: 5, context_tokens: 1, window: 100, model: 'a-model', busy: false, updated_at: since }) + '\n')
  }
  const run = sender.dollar.process.run
  sender.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => argv[0] === 'ps' && argv[1] === '-A'
    ? { exitCode: 0, stdout: '  501 S+ ttys001\n  771 S+ ttys005\n  772 S+ ttys006\n', stderr: '' }
    : run(argv, init)
  sender.files.set(`${home}/store/waits/s-w1`, JSON.stringify({ name: 'Impl: stuck', pid: '771', waiting: 'operator', waiting_since: since, blocks: 'permission dialog: Bash ls', relayed: null }) + '\n')
  sender.files.set(`${home}/store/shown/s-w1`, JSON.stringify({ awaits: { since, on: 'Run the whole suite', until: null } }) + '\n')
  await leaveOwnRow(sender.dollar, 's-one')
  const left = JSON.parse(sender.files.get(`${home}/left-workers/Orch__belt.json`)!)
  expect(left.workers).toEqual([{ name: 'Impl: stuck', wait: { since, blocks: 'permission dialog: Bash ls' } }])
})

// Review of row 722, round 1: the workers file follows a worker whose state changes while its orchestrator takes no
// turn, and goes with the orchestrator's session.
async function oneWorkerOnADialog() {
  const world = acrossAccounts()
  const { sender } = world
  const since = '2026-12-02T15:26:00.000Z'
  const home = `${HOME}/.claude/claude-orchestrator`
  const plan = `${HOME}/.claude/plan`
  sender.files.set(ROW, JSON.stringify({ ...JSON.parse(sender.files.get(ROW)!), config: plan, tty: 'ttys001', chain_owner: 'OWN-1' }) + '\n')
  sender.files.set(`${home}/chains/ttys001.jsonl`, `${JSON.stringify({ tab_id: 't-ttys005', tty: '/dev/ttys005', owner: 'OWN-1' })}\n`)
  sender.files.set(`${plan}/sessions/771.json`, JSON.stringify({ sessionId: 's-w1', name: 'Impl: stuck', status: 'idle' }))
  sender.files.set(`${home}/store/sessions/s-w1`, JSON.stringify({ role: 'worker', name: 'Impl: stuck', pid: '771', repo: null, context_percent: 5, context_tokens: 1, window: 100, model: 'a-model', busy: false, updated_at: since }) + '\n')
  const run = sender.dollar.process.run
  sender.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => argv[0] === 'ps' && argv[1] === '-A'
    ? { exitCode: 0, stdout: '  501 S+ ttys001\n  771 S+ ttys005\n', stderr: '' }
    : run(argv, init)
  const dialog = JSON.stringify({ name: 'Impl: stuck', pid: '771', waiting: 'operator', waiting_since: since, blocks: 'permission dialog: Bash ls', relayed: null }) + '\n'
  sender.files.set(`${home}/store/waits/s-w1`, dialog)
  return { ...world, home, since, dialog, left: `${home}/left-workers/Orch__belt.json` }
}

test('a worker whose dialog is answered while its orchestrator takes no turn leaves the file on the next tick of the inbox timer', async () => {
  const { chains, sender, home, left } = await oneWorkerOnADialog()
  await leaveOwnRow(sender.dollar, 's-one')
  await drive(chains, 'session.start', sender.dollar, STARTED)
  const tick = sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS).at(-1)!
  expect(JSON.parse(sender.files.get(left)!).workers.map((one: { name: string }) => one.name)).toEqual(['Impl: stuck'])
  // Still on its dialog: a tick leaves the same file.
  await tick.fn()
  expect(JSON.parse(sender.files.get(left)!).workers[0].wait.blocks).toBe('permission dialog: Bash ls')
  // The dialog answered at the worker's tab: nothing tells its idle orchestrator, its row is fresh, and its file goes at the tick.
  sender.files.set(`${home}/store/waits/s-w1`, JSON.stringify({ name: 'Impl: stuck', pid: '771', waiting: null, waiting_since: null, blocks: null, relayed: null }) + '\n')
  await sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS).at(-1)!.fn()
  expect(sender.files.has(left)).toBe(false)
})

test('a worker that waits on the operator after its orchestrator took its last turn is left at the next tick of the inbox timer', async () => {
  const { chains, sender, home, dialog, left } = await oneWorkerOnADialog()
  sender.files.delete(`${home}/store/waits/s-w1`)
  await leaveOwnRow(sender.dollar, 's-one')
  await drive(chains, 'session.start', sender.dollar, STARTED)
  expect(sender.files.has(left)).toBe(false)
  sender.files.set(`${home}/store/waits/s-w1`, dialog)
  await sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS).at(-1)!.fn()
  expect(JSON.parse(sender.files.get(left)!).workers).toEqual([{ name: 'Impl: stuck', wait: { since: '2026-12-02T15:26:00.000Z', blocks: 'permission dialog: Bash ls' } }])
})

test("the end of an orchestrator's session takes the file of its workers with its row", async () => {
  const { chains, sender, home, left } = await oneWorkerOnADialog()
  await leaveOwnRow(sender.dollar, 's-one')
  expect(sender.files.has(left)).toBe(true)
  await drive(chains, 'session.end', sender.dollar, { sessionId: 's-one' })
  expect(sender.files.has(left)).toBe(false)
  expect(sender.files.has(`${home}/left-rows/Orch__belt.json`)).toBe(false)
})

test('a row read over ssh replaces no newer row held, and one past the stale bound is not stored', async () => {
  const { sender, coordinator } = acrossAccounts()
  await leaveOwnRow(sender.dollar, 's-one')
  const left = `${HOME}/.claude/claude-orchestrator/left-rows/Orch__belt.json`
  const row = JSON.parse(sender.files.get(left)!)
  sender.files.set(left, JSON.stringify({ ...row, updated_at: new Date(Date.now() - 60_000).toISOString() }) + '\n')
  const newer = JSON.stringify({ ...row, context_percent: 33 }) + '\n'
  coordinator.files.set(PULLED_ROW, newer)
  await pullRemoteAsked(coordinator.dollar)
  expect(coordinator.files.get(PULLED_ROW)).toBe(newer)
  coordinator.files.delete(PULLED_ROW)
  sender.files.set(left, JSON.stringify({ ...row, updated_at: new Date(Date.now() - REMOTE_STALE_AFTER_MS - 1000).toISOString() }) + '\n')
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(coordinator.files.has(PULLED_ROW)).toBe(false)
})

// --- a to-do for an orchestrator on another account (row 619, 2026-11-30) -----------------------
// The coordinator writes it, its images with it, into the inbox of the root the orchestrator's row
// was read under; the orchestrator, idle, reads it on its own timer, records it in its list and is told.
test('a to-do for an orchestrator on another account lands in its list and reaches its model through the inbox, its image with it', async () => {
  const { chains, sender, coordinator, ssh, submitted } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  await leaveOwnRow(sender.dollar, 's-one')
  await pullRemoteAsked(coordinator.dollar)
  const row = JSON.parse(coordinator.files.get(PULLED_ROW)!)
  coordinator.files.set(PULLED_ROW, JSON.stringify({ ...row, machine: 'IznoServer' }) + '\n')
  const image = '/tmp/uploads/bug.jpg'
  const run = coordinator.dollar.process.run
  coordinator.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => argv[0] === 'base64' && argv[2] === image
    ? { exitCode: 0, stdout: `${btoa('the image')}\n`, stderr: '' }
    : run(argv, init)
  const added = await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'Plex scans the dispatch temp folders', images: [image] })
  expect(added).toEqual({ result: 'Sent to Orch: belt on IznoServer through its inbox: its module records it in its list there and tells it.' })
  expect(ssh).toEqual(['pull', 'inbox'])
  await drive(chains, 'session.start', sender.dollar, STARTED)
  const poll = sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS && !t.cancelled)
  expect(poll.length).toBe(1)
  await poll[0]!.fn()
  const list = (sender.files.get(`${ORCH_ROOT}/todo/Orch: belt.jsonl`) ?? '').trim().split('\n').map(line => JSON.parse(line))
  expect(list).toMatchObject([{ id: 1, state: 'open', words: 'Plex scans the dispatch temp folders', from: 'Coord: ops' }])
  const [copied] = list[0].images as string[]
  expect(copied!.startsWith(`${ORCH_ROOT}/round/todo-inbox/images/`)).toBe(true)
  expect(sender.files.get(copied!)).toBe('the image')
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toContain('Plex scans the dispatch temp folders')
  expect(submitted[0]).toContain(copied!)
  // Idle still, it polls again; the coordinator's model was handed nothing past its own call.
  expect(sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS && !t.cancelled).length).toBe(2)
  expect([coordinator.sent, prompted]).toEqual([[], []])
})

test('a request read from the inbox by another session of that machine is left for its live holder, and taken by none other', async () => {
  const { sender, coordinator, submitted } = acrossAccounts()
  await leaveOwnRow(sender.dollar, 's-one')
  await pullRemoteAsked(coordinator.dollar)
  const row = JSON.parse(coordinator.files.get(PULLED_ROW)!)
  coordinator.files.set(PULLED_ROW, JSON.stringify({ ...row, machine: 'IznoServer' }) + '\n')
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  const agent = { ...sender.dollar, session: { ...sender.dollar.session, id: async () => 's-agent' } }
  await readInbox(agent as typeof sender.dollar)
  expect(sender.files.has(`${ORCH_ROOT}/todo/Orch: belt.jsonl`)).toBe(false)
  expect(submitted).toEqual([])
  await readInbox(sender.dollar)
  expect(sender.files.get(`${ORCH_ROOT}/todo/Orch: belt.jsonl`)).toContain('check the scanner')
  expect(submitted.length).toBe(1)
})

// --- a to-do for an orchestrator whose module leaves no row yet (row 619, 2026-11-30) --------------
// Kept waiting in the coordinator's store, shown in its facts, written into the request directory by
// the pull that first reads that orchestrator's left row; recorded once by the write's id, told once.
const STORE = `${HOME}/.claude/claude-orchestrator/store`
const CARRIED = `${STORE}/carried/Orch__belt.jsonl`
const LEFT_ROW = `${ORCH_ROOT}/left-rows/Orch__belt.json`
const LIST = `${ORCH_ROOT}/todo/Orch: belt.jsonl`
const listOf = (fx: ReturnType<typeof fake>) => (fx.files.get(LIST) ?? '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
const waitingWords = (fx: ReturnType<typeof fake>) => (fx.files.get(CARRIED) ?? '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).set.words)

// The coordinator holds a row of Orch: belt from IznoServer; the sender leaves its own or not.
async function routed(left: boolean) {
  const world = acrossAccounts()
  world.coordinator.dollar.session.send = async () => ({ isDelivered: false, reason: OTHER_ACCOUNT })
  await leaveOwnRow(world.sender.dollar, 's-one')
  world.coordinator.files.set(PULLED_ROW, JSON.stringify({ ...JSON.parse(world.sender.files.get(LEFT_ROW)!), machine: 'IznoServer' }) + '\n')
  if (!left) world.sender.files.delete(LEFT_ROW)
  else await pullRemoteAsked(world.coordinator.dollar)
  return world
}

// A base64 that fails for one image path, as an image gone would.
function imageReads(fx: ReturnType<typeof fake>, readable: () => boolean) {
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => argv[0] === 'base64'
    ? (readable() ? { exitCode: 0, stdout: `${btoa('the image')}\n`, stderr: '' } : { exitCode: 1, stdout: '', stderr: 'No such file' })
    : run(argv, init)
}

test('a to-do for an orchestrator whose module leaves no row yet is kept waiting, then written by the pull that reads its row', async () => {
  const { sender, coordinator, submitted } = await routed(false)
  const prompted = promptsOf(coordinator)
  const added = await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  expect(added.isError).toBeUndefined()
  expect(added.result).toContain('Kept waiting for Orch: belt')
  expect(waitingWords(coordinator)).toEqual(['check the scanner'])
  expect(todoFiles(sender)).toEqual([])
  await leaveOwnRow(sender.dollar, 's-one')
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(coordinator.files.get(CARRIED)).toBe('')
  await readInbox(sender.dollar)
  expect(listOf(sender).map(item => item.words)).toEqual(['check the scanner'])
  expect(submitted.length).toBe(1)
  expect([coordinator.sent, prompted]).toEqual([[], []])
})

test('requests kept waiting are all kept, one the pull cannot write stays, and the next pull carries it', async () => {
  const { sender, coordinator, submitted } = await routed(false)
  let readable = false
  imageReads(coordinator, () => readable)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'first order' })
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'second order', images: ['/tmp/uploads/gone.jpg'] })
  expect(waitingWords(coordinator)).toEqual(['first order', 'second order'])
  await leaveOwnRow(sender.dollar, 's-one')
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(waitingWords(coordinator)).toEqual(['second order'])
  expect(todoFiles(sender).length).toBe(1)
  readable = true
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  expect(waitingWords(coordinator)).toEqual([])
  await readInbox(sender.dollar)
  expect(listOf(sender).map(item => item.words)).toEqual(['first order', 'second order'])
  expect(submitted.length).toBe(2)
})

test('a request waiting for an orchestrator whose left row is stale is not written', async () => {
  const { sender, coordinator } = await routed(false)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  await leaveOwnRow(sender.dollar, 's-one')
  const row = JSON.parse(sender.files.get(LEFT_ROW)!)
  sender.files.set(LEFT_ROW, JSON.stringify({ ...row, updated_at: new Date(Date.now() - REMOTE_STALE_AFTER_MS - 1000).toISOString() }) + '\n')
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(todoFiles(sender)).toEqual([])
  expect(waitingWords(coordinator)).toEqual(['check the scanner'])
})

test('a waiting file that cannot be read is replaced by no new request, and the add is refused', async () => {
  const { coordinator } = await routed(false)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'first order' })
  const read = coordinator.dollar.fs.read
  coordinator.dollar.fs.read = async (p: string) => (p === CARRIED ? Promise.reject(new Error('EIO: i/o error')) : read(p))
  const added = await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'second order' })
  expect(added).toEqual({ result: expect.stringContaining('not kept waiting'), isError: true })
  coordinator.dollar.fs.read = read
  expect(waitingWords(coordinator)).toEqual(['first order'])
})

test('a write refused on a known route keeps the request waiting, and sends nothing', async () => {
  const { sender, coordinator, remote } = await routed(true)
  remote.inboxFail = { exitCode: 255, stderr: 'ssh: connect to host izno port 22: Connection timed out' }
  const sends: unknown[] = []
  coordinator.dollar.session.send = async (args: unknown) => { sends.push(args); return { isDelivered: true } }
  for (const words of ['first order', 'second order']) {
    const kept = await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words })
    expect(kept).toEqual({ result: expect.stringContaining('Kept waiting for Orch: belt (the inbox of iznoserver could not be written (exit 255') })
  }
  expect(waitingWords(coordinator)).toEqual(['first order', 'second order'])
  expect([todoFiles(sender), sends]).toEqual([[], []])
})

test('an image that cannot be read writes no line', async () => {
  const { sender, coordinator } = await routed(true)
  imageReads(coordinator, () => false)
  const added = await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'see this', images: ['/tmp/uploads/gone.jpg'] })
  expect(added.result).toContain('Kept waiting for Orch: belt (the image /tmp/uploads/gone.jpg could not be read)')
  expect(todoFiles(sender)).toEqual([])
  expect([...sender.files.keys()].filter(p => p.includes('/images/'))).toEqual([])
})

test('a request line sits where a reader of the earlier release never looks', async () => {
  const { sender, coordinator } = await routed(true)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  // The earlier release lists the inbox alone, and takes every line there.
  await readInboxLines(sender.dollar, async () => true)
  expect(inboxFiles(sender)).toEqual([])
  expect(todoFiles(sender).length).toBe(1)
})

test('one write read twice is recorded and told once; two writes of the same words are two to-dos', async () => {
  const { sender, coordinator, submitted } = await routed(true)
  const twice = { action: 'add', to: 'Orch: belt', words: 'go', said_at: '2026-11-30' }
  await callTodo(coordinator.dollar, twice)
  const [line] = todoFiles(sender)
  const text = sender.files.get(line!)!
  await readInbox(sender.dollar)
  sender.files.set(line!, text)
  await readInbox(sender.dollar)
  expect(listOf(sender).length).toBe(1)
  expect(submitted.length).toBe(1)
  expect(todoFiles(sender)).toEqual([])
  await callTodo(coordinator.dollar, twice)
  await readInbox(sender.dollar)
  expect(listOf(sender).map(item => [item.words, item.said_at])).toEqual([['go', '2026-11-30'], ['go', '2026-11-30']])
  expect(submitted.length).toBe(2)
})

test('a request its holder could not be told of is kept and told at the next reading, recorded once', async () => {
  const { sender, coordinator } = await routed(true)
  const told: string[] = []
  let answer: 'throw' | 'drop' | 'ok' = 'throw'
  sender.dollar.prompt.submit = async (input: { text: string }) => {
    if (answer === 'throw') throw new Error('the host is busy')
    if (answer === 'drop') return { drop: 'queue full' } as never
    told.push(input.text)
    return undefined
  }
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  await readInbox(sender.dollar)
  expect(todoFiles(sender).length).toBe(1)
  answer = 'drop'
  await readInbox(sender.dollar)
  expect(todoFiles(sender).length).toBe(1)
  expect(listOf(sender)[0].told).toBeUndefined()
  answer = 'ok'
  await readInbox(sender.dollar)
  expect(todoFiles(sender)).toEqual([])
  expect(told.length).toBe(1)
  expect(listOf(sender).length).toBe(1)
  expect(typeof listOf(sender)[0].told).toBe('string')
})

test('a request for a holder that runs nowhere here is left for it by every other session, recorded by none', async () => {
  const { sender, coordinator, submitted } = await routed(true)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  const row = sender.files.get(ROW)!
  sender.files.set(ROW, JSON.stringify({ ...JSON.parse(row), name: 'Orch: other' }) + '\n')
  await readInbox(sender.dollar)
  expect(sender.files.has(LIST)).toBe(false)
  expect(submitted).toEqual([])
  expect(todoFiles(sender).length).toBe(1)
})

test('a waiting file that cannot be read again after the pull wrote a request removes none of them', async () => {
  const { sender, coordinator } = await routed(false)
  let readable = false
  imageReads(coordinator, () => readable)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'first order' })
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'second order', images: ['/tmp/uploads/gone.jpg'] })
  await leaveOwnRow(sender.dollar, 's-one')
  const read = coordinator.dollar.fs.read
  let reads = 0
  coordinator.dollar.fs.read = async (p: string) => (p === CARRIED && ++reads > 1 ? Promise.reject(new Error('EIO: i/o error')) : read(p))
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  coordinator.dollar.fs.read = read
  expect(reads).toBeGreaterThan(1)
  expect(waitingWords(coordinator)).toEqual(['first order', 'second order'])
})

test('a request kept waiting for a name once seen from another machine is taken by its session running here', async () => {
  const { coordinator } = acrossAccounts()
  coordinator.dollar.session.send = async () => ({ isDelivered: false, reason: OTHER_ACCOUNT })
  // Its row read from a machine no route reaches: the request is kept waiting for that pull.
  coordinator.files.set(`${STORE}/remote-rows/Orch__belt`, JSON.stringify({ name: 'Orch: belt', role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 100, waiting: null, blocks: null, waiting_since: null, updated_at: new Date().toISOString(), machine: 'elsewhere', repo: null, prs: [], held: null }) + '\n')
  const added = await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'local order' })
  expect(added.result).toContain('Kept waiting for Orch: belt')
  coordinator.files.set(`${STORE}/sessions/s-belt`, JSON.stringify({ ...JSON.parse(coordinator.files.get(COORD_ROW)!), role: 'orchestrator', name: 'Orch: belt' }) + '\n')
  const told = promptsOf(coordinator)
  const holder = { ...coordinator.dollar, session: { ...coordinator.dollar.session, id: async () => 's-belt' } }
  await readInbox(holder as typeof coordinator.dollar)
  expect(listOf(coordinator).map(item => item.words)).toEqual(['local order'])
  expect(told.length).toBe(1)
  expect(told[0]).toContain('local order')
  expect(waitingWords(coordinator)).toEqual([])
  await readInbox(holder as typeof coordinator.dollar)
  expect([listOf(coordinator).length, told.length]).toEqual([1, 1])
})

// Row 655: an answer from an orchestrator on another machine and account to a session of the
// coordinator's machine, whose name no row there gives, crosses by the pull and lands in its list.
test('a to-do for a session known nowhere on its machine is left for the pull, which hands it to that session on the coordinator\'s machine', async () => {
  const { sender, coordinator } = acrossAccounts()
  const added = await callTodo(sender.dollar, { action: 'add', to: 'Orch: home', words: 'merged without a dialog, thanks' })
  expect(added.result).toContain('Left under this machine\'s data root for the pull')
  coordinator.files.set(`${STORE}/sessions/s-home`, JSON.stringify({ ...JSON.parse(coordinator.files.get(COORD_ROW)!), role: 'orchestrator', name: 'Orch: home' }) + '\n')
  await pullRemoteAsked(coordinator.dollar)
  expect(leftLines(sender)).toEqual([])
  const told = promptsOf(coordinator)
  await readInbox({ ...coordinator.dollar, session: { ...coordinator.dollar.session, id: async () => 's-home' } } as typeof coordinator.dollar)
  expect(told.length).toBe(1)
  expect(told[0]).toContain('merged without a dialog, thanks')
})

// --- a to-do from an orchestrator on another account to its coordinator (row 621, 2026-11-30) -------
// No send crosses accounts: the orchestrator leaves the request under its data root, and the
// coordinator's pull hands it to the coordinator's module, which records it once and tells its model.
const COORD_LIST = `${ORCH_ROOT}/todo/Coord: ops.jsonl`
const coordListOf = (fx: ReturnType<typeof fake>) => (fx.files.get(COORD_LIST) ?? '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
const leftLines = (fx: ReturnType<typeof fake>) => [...fx.files.keys()].filter(p => p.startsWith(LEFT_LINES))

/*
 * Seen 2026-12-26: a question answered on the coordinator's machine left ✋ on its asker's window until its turn ended,
 * seven minutes later. Mutation: the settleWindow call removed from receiveReply: the last write is `asks`.
 */
test('an answer given on the coordinator\'s machine takes the ✋ off its asker\'s window, which shows its running turn', async () => {
  for (const [status, shown] of [['busy', 'busy'], ['idle', 'idle']] as const) {
    const { sender, coordinator, id } = await askedAcross()
    const row = JSON.parse(sender.files.get(ROW)!) as Record<string, unknown>
    sender.files.set(ROW, JSON.stringify({ ...row, pid: '4242', tmux: 'home:@1.%7', chain_owner: 'tmux:/tmp/orch.sock:%7' }))
    sender.files.set(`${HOME}/.claude/sessions/4242.json`, JSON.stringify({ pid: 4242, sessionId: 's-me', name: 'Orch: belt', status }))
    const states: string[] = []
    const run = sender.dollar.process.run
    sender.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => {
      if (argv.includes('set-option')) states.push(String(argv.at(-1)))
      return run(argv, init)
    }
    await pullRemoteAsked(coordinator.dollar)
    await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
    await readInbox(sender.dollar)
    expect(states).toEqual([shown])
  }
})

/*
 * Seen 2026-12-26: an orchestrator wrote to the coordinator of another machine, the host answered that nobody of that
 * name is reachable, and the message was lost. Mutation: the parseMessageLine branch removed from takeLines.
 */
test('a message the host refuses to carry to the coordinator of another machine is left for its pull, and given to it once', async () => {
  const { sender, coordinator } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  const refused = { result: { success: false, message: OTHER_ACCOUNT } }
  expect(await sentToCoordinator(sender.dollar, 'Coord: ops [abc]', 'the key file is missing', refused)).toContain('your message is left for it')
  const [path] = leftLines(sender)
  const text = sender.files.get(path!)!
  await pullRemoteAsked(coordinator.dollar)
  // Its removal did not reach the remote: read again, it is not given again.
  sender.files.set(path!, text)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(prompted).toEqual([expect.stringMatching(/^\[module\] Orch: belt on iznoserver writes to you:\nthe key file is missing$/)])
  expect(leftLines(sender)).toEqual([])
  expect(coordListOf(coordinator)).toEqual([])
  // A send delivered, one a guard refused, one to another session, and one from the coordinator's own machine: left as they came.
  expect(await sentToCoordinator(sender.dollar, 'Coord: ops [abc]', 'x', { result: { success: true } })).toBeNull()
  expect(await sentToCoordinator(sender.dollar, 'Coord: ops [abc]', 'x', { result: { success: false, message: 'refused by a guard' } })).toBeNull()
  expect(await sentToCoordinator(sender.dollar, 'Orch: other', 'x', refused)).toBeNull()
  expect(await sentToCoordinator(coordinator.dollar, 'Coord: elsewhere', 'x', refused)).toBeNull()
  expect(leftLines(sender)).toEqual([])
})

test('a to-do from an orchestrator on another account to its coordinator, every send refused, lands in the coordinator\'s list at the next pull', async () => {
  const { sender, coordinator, ssh } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  const added = await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  expect(added).toEqual({ result: expect.stringContaining('Left under this machine\'s data root for the pull of its coordinator\'s machine'), isError: true })
  expect(coordListOf(sender).map(item => item.words)).toEqual(['row 621 is ready for review'])
  expect(leftLines(sender).length).toBe(1)
  await pullRemoteAsked(coordinator.dollar)
  expect(coordListOf(coordinator)).toMatchObject([{ id: 1, state: 'open', words: 'row 621 is ready for review', from: 'Orch: belt' }])
  // The coordinator's model is handed the to-do alone, once; the line is removed there.
  expect(prompted.length).toBe(1)
  expect(prompted[0]).toContain('row 621 is ready for review')
  expect(coordinator.sent).toEqual([])
  expect(ssh).toEqual(['pull', 'remove'])
  expect(leftLines(sender)).toEqual([])
})

test('a to-do for a coordinator this machine never learnt is recorded in the list here, and left for the pull, which records it there', async () => {
  const { sender, coordinator } = acrossAccounts({ coordinator: null })
  const prompted = promptsOf(coordinator)
  const added = await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  expect(added).toEqual({ result: expect.stringContaining('Recorded as to-do 1 in the list of Coord: ops, but not sent'), isError: true })
  expect(added.result).toContain('nothing here confirms it')
  // A coordinator that starts on this machine reads its list here.
  expect(coordListOf(sender).map(item => item.words)).toEqual(['row 621 is ready for review'])
  await pullRemoteAsked(coordinator.dollar)
  expect(coordListOf(coordinator).map(item => item.words)).toEqual(['row 621 is ready for review'])
  expect(prompted.length).toBe(1)
  expect(leftLines(sender)).toEqual([])
})

test('a to-do for the coordinator registered on this machine, its send refused, is recorded here and left for no pull', async () => {
  const fx = fake({ send: 'refuse' })
  const added = await callTodo(fx.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  expect(added.isError).toBe(true)
  expect(added.result).not.toContain('pull')
  expect(coordListOf(fx).map(item => item.words)).toEqual(['row 621 is ready for review'])
  expect(leftLines(fx)).toEqual([])
})

test('a to-do for a coordinator an earlier release learnt from its socket address, no longer registered, is recorded here once and told as no success', async () => {
  const fx = fake({ coordinator: null, send: 'refuse' })
  fx.files.set(LEARNT, JSON.stringify({ name: 'Coord: ops [abc]', from: 'uds:/tmp/claude-peers/777.sock', at: 'T' }) + '\n')
  const added = await callTodo(fx.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  expect(added).toEqual({ result: expect.stringContaining('Recorded as to-do 1 in the list of Coord: ops, but not sent'), isError: true })
  expect(added.result).toContain('nothing here confirms it')
  expect(coordListOf(fx).map(item => item.words)).toEqual(['row 621 is ready for review'])
})

test('a to-do with images for a coordinator no send reaches is not left, and the answer says the images stay here', async () => {
  const { sender } = acrossAccounts()
  sender.dollar.process.run = (run => async (argv: readonly string[], init?: ProcessRunInit) => (argv[0] === 'hostname' ? { exitCode: 0, stdout: 'izno\n', stderr: '' } : run(argv, init)))(sender.dollar.process.run)
  const added = await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'see this', images: ['/tmp/uploads/a.png'] })
  expect(added).toEqual({ result: expect.stringContaining('a line left there carries no image, and his images stay on'), isError: true })
  expect(leftLines(sender)).toEqual([])
})

test('a line that cannot be left is refused, and nothing is said left', async () => {
  const { sender } = acrossAccounts()
  const run = sender.dollar.process.run
  sender.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => (argv[0] === 'mv' && String(argv[3]).startsWith(LEFT_LINES) ? { exitCode: 1, stdout: '', stderr: 'Permission denied' } : run(argv, init))
  const added = await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  expect(added).toEqual({ result: expect.stringContaining('could not be left'), isError: true })
  expect(added.result).not.toContain('nothing here confirms it')
  expect(leftLines(sender)).toEqual([])
})

test('a line left for the coordinator and pulled twice is recorded and told once', async () => {
  const { sender, coordinator } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  const [path] = leftLines(sender)
  const text = sender.files.get(path!)!
  await pullRemoteAsked(coordinator.dollar)
  // Its removal did not reach the remote: the next pull reads it again.
  sender.files.set(path!, text)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(coordListOf(coordinator).length).toBe(1)
  expect(prompted.length).toBe(1)
  expect(leftLines(sender)).toEqual([])
})

test('a line left for another session than the coordinator is said once, and left there', async () => {
  const { sender, coordinator } = acrossAccounts()
  sender.files.set(`${LEFT_LINES}1-x.line`, `[module-todo] ${JSON.stringify({ to: 'Coord: other', words: 'not yours', said_at: '2026-11-30', from: 'Orch: belt', ref: '1-x' })}\n`)
  await pullRemoteAsked(coordinator.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(coordinator.logged.filter(line => line.includes('for Coord: other (1-x.line) is not taken by this session')).length).toBe(1)
  expect(leftLines(sender).length).toBe(1)
})

test('lines under two roots: one for another session first, one for the coordinator, one no request; each taken is removed from its own root', async () => {
  const { sender, coordinator, remote } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  const other = `${HOME}/.claude-perso/claude-orchestrator`
  const line = (to: string, ref: string) => `[module-todo] ${JSON.stringify({ to, words: `for ${to}`, said_at: '2026-11-30', from: 'Orch: belt', ref })}\n`
  sender.files.set(`${LEFT_LINES}0-a.line`, line('Orch: other', '0-a'))
  sender.files.set(`${LEFT_LINES}1-junk.line`, 'no request at all\n')
  remote.roots.set(other, new Map([[`${other}/left-lines/2-b.line`, line('Coord: ops [abc]', '2-b')]]))
  await pullRemoteAsked(coordinator.dollar)
  expect(coordListOf(coordinator).map(item => item.words)).toEqual(['for Coord: ops [abc]'])
  expect(prompted.length).toBe(1)
  expect([...remote.roots.get(other)!.keys()]).toEqual([])
  expect(leftLines(sender)).toEqual([`${LEFT_LINES}0-a.line`])
  expect(coordinator.logged.filter(text => text.includes('is no request')).length).toBe(1)
})

test('a removal that throws leaves the pull going: the question owed is taken, and the line not removed is said', async () => {
  const { sender, coordinator, remote, id } = await askedAcross()
  remote.removeFail = 'throw'
  await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  await pullRemoteAsked(coordinator.dollar)
  expect(objectAt(coordinator, id)).toMatchObject({ id, origin: { address: 'ssh:iznoserver' } })
  expect(coordListOf(coordinator).length).toBe(1)
  expect(coordinator.logged.some(text => text.includes('not removed there'))).toBe(true)
})

test('a line left for another session than the coordinator stays there for it', async () => {
  const { sender, coordinator, ssh } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  sender.files.set(`${LEFT_LINES}1-x.line`, `[module-todo] ${JSON.stringify({ to: 'Orch: other', words: 'not yours', said_at: '2026-11-30', from: 'Orch: belt', ref: '1-x' })}\n`)
  await pullRemoteAsked(coordinator.dollar)
  expect(prompted).toEqual([])
  expect(ssh).toEqual(['pull'])
  expect(leftLines(sender).length).toBe(1)
})

test('under his hold, the successor leaves a carried request for its predecessor, who takes it', async () => {
  const { sender, coordinator, submitted } = await routed(true)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  sender.files.set(FLIGHT, JSON.stringify({ v: 1, name: 'Orch: belt', from: '/dev/ttys001', to: '/dev/ttys009', session: 's-predecessor', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }) + '\n')
  sender.files.set(`${SUCCESSION}/Orch: belt.hold.json`, JSON.stringify({ v: 1, words: 'no succession before the tests end', at: '2026-11-30T16:49:00Z' }) + '\n')
  await readInbox(sender.dollar)
  expect(submitted).toEqual([])
  expect(todoFiles(sender).length).toBe(1)
  expect(sender.files.has(LIST)).toBe(false)
  sender.files.set(`${STORE}/sessions/s-predecessor`, sender.files.get(ROW)!)
  const predecessor = { ...sender.dollar, session: { ...sender.dollar.session, id: async () => 's-predecessor' } }
  await readInbox(predecessor as typeof sender.dollar)
  expect(submitted.length).toBe(1)
  expect(todoFiles(sender)).toEqual([])
})

// --- one route between machines (row 623): the pull and the inbox carry every module line ----------

// The three cases set aside by the review of pull request 716 (its items 1-3).
test('case 1: a to-do for a coordinator not registered here is left for the pull and sent to nobody, a send that would throw notwithstanding', async () => {
  const { sender } = acrossAccounts({ coordinator: null })
  let sends = 0
  sender.dollar.session.send = async () => { sends++; throw new Error('socket closed') }
  const added = await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'row 621 is ready for review' })
  expect(added.isError).toBe(true)
  expect(added.result).toContain('Left under this machine\'s data root for the pull of its coordinator\'s machine')
  expect(sends).toBe(0)
  expect(leftLines(sender).length).toBe(1)
  expect(coordListOf(sender).map(item => item.words)).toEqual(['row 621 is ready for review'])
})

test('case 2: a to-do for a coordinator not registered here, another one registered on this machine, is recorded with its id and left for the pull', async () => {
  const fx = fake()
  const added = await callTodo(fx.dollar, { action: 'add', to: 'Coord: general', words: 'row 621 is ready for review' })
  expect(added.result).toContain('Left under this machine\'s data root for the pull of its coordinator\'s machine')
  expect(fx.sent).toEqual([])
  const [line] = leftLines(fx)
  expect(leftLines(fx).length).toBe(1)
  const listed = (fx.files.get(`${ORCH_ROOT}/todo/Coord: general.jsonl`) ?? '').trim().split('\n').map(text => JSON.parse(text))
  expect(listed.length).toBe(1)
  expect(typeof listed[0].ref).toBe('string')
  expect(fx.files.get(line!)).toContain(`"ref":"${listed[0].ref}"`)
})

test('case 3: a to-do with images for a coordinator not registered here records nothing, so the request added again without them is one item', async () => {
  const { sender } = acrossAccounts({ coordinator: null })
  const refused = await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'see this', images: ['/tmp/uploads/a.png'] })
  expect(refused).toEqual({ result: expect.stringContaining('Add it again without them'), isError: true })
  expect([coordListOf(sender), leftLines(sender)]).toEqual([[], []])
  await callTodo(sender.dollar, { action: 'add', to: 'Coord: ops [abc]', words: 'see this: the capture is in /tmp/uploads on izno' })
  expect(coordListOf(sender).length).toBe(1)
  expect(leftLines(sender).length).toBe(1)
})

// A closing proposal of an orchestrator whose coordinator runs on another machine, left for the pull.
test('a closing proposal on another account is left for the pull and entered once in the coordinator\'s round, with its machine, and no model is handed it', async () => {
  const { chains, sender, coordinator, ssh } = acrossAccounts()
  const prompted = promptsOf(coordinator)
  const ask = turnEnd(PROPOSAL)
  await drive(chains, 'turn.complete', sender.dollar, ask)
  const asked = roundEntry('s-one', 'Orch: belt', waitOfEnd(ask)!, sender.row().waiting_since!, 'T')
  expect(leftEntries(sender)).toEqual([`${LEFT_ENTRIES}${asked.id}.json`])
  await pullRemoteAsked(coordinator.dollar)
  const entry = only(entries(coordinator))
  expect(entry).toEqual({ ...asked, at: entry.at, origin: { machine: 'unknown', address: 'ssh:iznoserver' } })
  expect([coordinator.sent, prompted]).toEqual([[], []])
  // Closed by the coordinator, then read again: entered no second time, never reopened.
  coordinator.files.set(`${ROUND}/${asked.id}.json`, JSON.stringify({ ...entry, status: 'closed' }) + '\n')
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(entries(coordinator).map(one => one.status)).toEqual(['closed'])
  expect(ssh).toEqual(['pull', 'pull'])
})

test('a closing proposal that is no longer the wait is taken back from the pull: at a turn ending on no wait, and at the session\'s end', async () => {
  const { chains, sender } = acrossAccounts()
  await drive(chains, 'turn.complete', sender.dollar, turnEnd(PROPOSAL))
  expect(leftEntries(sender).length).toBe(1)
  await drive(chains, 'turn.complete', sender.dollar, turnEnd('Still merging.'))
  expect(leftEntries(sender)).toEqual([])
  await drive(chains, 'turn.complete', sender.dollar, turnEnd(PROPOSAL))
  expect(leftEntries(sender).length).toBe(1)
  await drive(chains, 'session.end', sender.dollar, { sessionId: 's-one' })
  expect(leftEntries(sender)).toEqual([])
})

test('an entry left on another machine that is no closing proposal is entered nowhere, and said once', async () => {
  const { sender, coordinator } = acrossAccounts()
  const asked = roundEntry('s-one', 'Orch: belt', parseWait(answerOf(QUESTION, 'waiting: operator — blocks: phase 3'))!, '2026-11-30T10:00:00.000Z', 'T')
  sender.files.set(`${LEFT_ENTRIES}${asked.id}.json`, JSON.stringify({ ...asked, machine: 'izno' }) + '\n')
  await pullRemoteAsked(coordinator.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(entries(coordinator)).toEqual([])
  expect(coordinator.logged.filter(l => l.includes('is no closing proposal this module reads')).length).toBe(1)
})

test('a machine line an earlier release sends by peer is consumed and said, and reaches no model nor any store', async () => {
  const chains = mounted()
  const coordinator = coordinatorMachine()
  const row = `${ROW_MARKER}${JSON.stringify({ name: 'Orch: belt', role: 'orchestrator', context_tokens: 1, context_percent: 20, window: 100, waiting: null, blocks: null, waiting_since: null, updated_at: new Date().toISOString(), machine: 'izno' })}`
  const lines = [row, '[module-q] {"id":"x","seq":1,"event":{"kind":"ask"}}', '[module-q-ack] {"id":"q-abc-1-abcd","seq":1,"of":"asked"}', '[module-coordinator] the coordinator is here']
  for (const line of lines) {
    const read = await receive(chains, coordinator.dollar, delivered(SENDER_AT, 'Orch: belt', line))
    expect([typeof read.consumed, read.text]).toEqual(['string', undefined])
  }
  expect(coordinator.logged.filter(l => l.includes('a machine line of an earlier release')).length).toBe(lines.length)
  expect([...coordinator.files.keys()].filter(p => p.includes('/remote-rows/') || p.includes('/remote-senders/') || p.startsWith(`${ROUND}/`))).toEqual([])
  expect(coordinator.sent).toEqual([])
})

// A busy recipient (report-619-p3b.md, « Constaté hors des preuves »): an answer written into its
// owner's inbox waits there for the owner's close however long its asker is busy, never failed.
test('an answer written into the inbox of a busy asker is written once and never failed, whatever the pulls and wakes, and its close delivers it', async () => {
  const { sender, coordinator, ssh, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  const written = inboxWrites(ssh)
  for (const n of [1, 2, 3, 4]) {
    ageDelivery(coordinator, id)
    await resendReplies(coordinator.dollar)
    await pullAgain(coordinator, n)
  }
  expect(objectAt(coordinator, id).delivery).toMatchObject({ state: 'sent', attempts: 1 })
  expect(objectAt(coordinator, id).delivery.reason).toBeUndefined()
  expect(inboxWrites(ssh)).toBe(written)
  await readInbox(sender.dollar)
  await pullAgain(coordinator, 5)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', delivery: { state: 'delivered' } })
})

// What the replies carried by message did, carried by the inbox.
test('the coordinator\'s withdrawal of a replica by settle is written into the owner\'s inbox, applied there, and told by message to its asker\'s session', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  const settled = await settle(coordinator.dollar, { id, outcome: 'withdrawn', text: 'merged meanwhile', author: null, work: null })
  expect(settled.result).toContain('The answer goes to Orch: belt on its machine now.')
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'withdrawn', seq: 1, answer: { by: 'coordinator', text: 'merged meanwhile' }, delivery: { state: 'sent', attempts: 1 } })
  expect(coordinator.sent).toEqual([])
  // Another session of the owner's machine reads the inbox: the asker's own is sent the message.
  sender.files.set(ROW.replace('s-one', 's-other'), sender.files.get(ROW)!.replaceAll('Orch: belt', 'Orch: other'))
  sender.files.delete(ROW)
  sender.dollar.session.send = async (args: Parameters<World['session']['send']>[0]) => { sender.sent.push(args); return { isDelivered: true } }
  const other = { ...sender.dollar, session: { ...sender.dollar.session, id: async () => 's-other' } }
  await readInbox(other as typeof sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'withdrawn', seq: 2, answer: { text: 'merged meanwhile', by: 'coordinator', settler: 'Coord: ops [abc]' } })
  expect(sender.sent.filter(s => s.text.startsWith('[module] '))).toEqual([{ to: 'Orch: belt', text: `[module] Coord: ops [abc] withdrew your question ${id} « merge order » (blocks: acme/app#1): merged meanwhile` }])
})

// Row 1005: the asker's name on its owner's machine is the one it was asked under, « Orch : belt » once the
// former shape; an answer sent to it by name reaches the session now named « Orch: belt ».
test('a reply read by another session for an asker gone, stored under its former name « Orch : belt », is sent to « Orch: belt »', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  const held = objectAt(sender, id)
  sender.files.set(`${ROUND}/${id}.json`, JSON.stringify({ ...held, sender: { ...held.sender, name: 'Orch : belt' } }) + '\n')
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  sender.files.set(ROW.replace('s-one', 's-other'), sender.files.get(ROW)!.replaceAll('Orch: belt', 'Orch: other'))
  sender.files.delete(ROW)
  sender.dollar.session.send = async (args: Parameters<World['session']['send']>[0]) => { sender.sent.push(args); return { isDelivered: true } }
  const other = { ...sender.dollar, session: { ...sender.dollar.session, id: async () => 's-other' } }
  await readInbox(other as typeof sender.dollar)
  expect(sender.sent.filter(s => s.text.startsWith('[module] ')).map(s => s.to)).toEqual(['Orch: belt'])
})

test('a reply read by the successor of an asker gone from its machine is handed to the successor\'s own model', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  // The asker's session is gone; another one of its name runs on its machine and reads the inbox.
  sender.files.set(ROW.replace('s-one', 's-two'), sender.files.get(ROW)!)
  sender.files.delete(ROW)
  sender.dollar.session.id = async () => 's-two'
  await readInbox(sender.dollar)
  expect(submitted).toEqual([expect.stringContaining('B : acme/app#2 first')])
  expect(sender.sent.filter(s => s.text.startsWith('[module] '))).toEqual([])
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', seq: 2 })
})

test('a close its owner makes reaches an open replica at the next pull, and the coordinator here that was shown it is told', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  coordinator.files.set(LISTED, JSON.stringify([id]))
  await settle(sender.dollar, { id, outcome: 'withdrawn', text: 'moot now', author: null, work: null })
  await pullAgain(coordinator, 1)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'withdrawn', seq: 2 })
  const told = coordinator.sent.filter(s => s.text.startsWith('[module] Settled'))
  expect(told.length).toBe(1)
  expect(only(told).text).toContain(`(entry ${id}) — moot now`)
})

// A wake for a replica records it as shown, as the round's listing does: its close elsewhere is then told.
test('a replica the coordinator was woken for, closed by its owner, is told settled at the next pull, once', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  coordinator.files.set(`${HOME}/.claude/claude-orchestrator/round-woken.json`, JSON.stringify([id]))
  await settle(sender.dollar, { id, outcome: 'withdrawn', text: 'moot now', author: null, work: null })
  await pullAgain(coordinator, 1)
  const told = coordinator.sent.filter(s => s.text.startsWith('[module] Settled'))
  expect(told.length).toBe(1)
  expect(only(told).text).toContain(`(entry ${id}) — moot now`)
})

for (const [label, name] of [['with its reference', 'Coord: ops [abc]'], ['by its bare name', 'Coord: ops']] as const) {
  test(`a close pulled by the coordinator's own module, recorded ${label}, is submitted to that session and sent to nobody`, async () => {
    const { sender, coordinator, id } = await askedAcross()
    const submitted = recordedAsSelf(coordinator, name)
    await pullRemoteAsked(coordinator.dollar)
    coordinator.files.set(LISTED, JSON.stringify([id]))
    await settle(sender.dollar, { id, outcome: 'withdrawn', text: 'moot now', author: null, work: null })
    await pullAgain(coordinator, 1)
    await settleLoop()
    expect(submitted).toEqual([expect.stringContaining(`(entry ${id}) — moot now`)])
    expect(coordinator.sent.filter(s => s.text.startsWith('[module] Settled'))).toEqual([])
    expect(coordinator.logged.filter(l => l.includes('settled notice'))).toEqual([])
  })
}

for (const [label, submit, said] of [
  ['dropped', async () => ({ drop: 'the session is ending' }), 'the host dropped it: the session is ending'],
  ['refused', async () => { throw new Error('no prompt taken') }, 'no prompt taken'],
] as const) {
  test(`a settled notice to this session the host ${label} is one log line, the close pulled all the same`, async () => {
    const { sender, coordinator, id } = await askedAcross()
    recordedAsSelf(coordinator)
    coordinator.dollar.prompt.submit = submit
    await pullRemoteAsked(coordinator.dollar)
    coordinator.files.set(LISTED, JSON.stringify([id]))
    await settle(sender.dollar, { id, outcome: 'withdrawn', text: 'moot now', author: null, work: null })
    await pullAgain(coordinator, 1)
    await settleLoop()
    expect(coordinator.logged.filter(l => l.endsWith(`| round: the settled notice of ${id} was not submitted to this session: ${said}`)).length).toBe(1)
    expect(objectAt(coordinator, id)).toMatchObject({ status: 'withdrawn' })
  })
}

test('a settled notice does not wait for the turn that takes it: the pull finishes while the prompt is queued', async () => {
  const { sender, coordinator, id } = await askedAcross()
  recordedAsSelf(coordinator)
  coordinator.dollar.prompt.submit = () => new Promise<never>(() => undefined)
  await pullRemoteAsked(coordinator.dollar)
  coordinator.files.set(LISTED, JSON.stringify([id]))
  await settle(sender.dollar, { id, outcome: 'withdrawn', text: 'moot now', author: null, work: null })
  await pullAgain(coordinator, 1)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'withdrawn', seq: 2 })
})

test('the row an orchestrator left for the pull goes with its session end', async () => {
  const { chains, sender } = acrossAccounts()
  await leaveOwnRow(sender.dollar, 's-one')
  expect(sender.files.has(LEFT_ROW)).toBe(true)
  await drive(chains, 'session.end', sender.dollar, { sessionId: 's-one' })
  expect(sender.files.has(LEFT_ROW)).toBe(false)
})

test('the left row stays while another live session of that name runs', async () => {
  const { chains, sender } = acrossAccounts()
  await leaveOwnRow(sender.dollar, 's-one')
  sender.files.set(`${STORE}/sessions/s-two`, sender.files.get(ROW)!.replace('"pid":"501"', '"pid":"502"'))
  await drive(chains, 'session.end', sender.dollar, { sessionId: 's-one' })
  expect(sender.files.has(LEFT_ROW)).toBe(true)
})

test('an orchestrator that learnt no coordinator leaves its row for the pull, and sends nothing', async () => {
  const { sender } = acrossAccounts({ coordinator: null })
  await leaveOwnRow(sender.dollar, 's-one')
  expect(parseRemoteRow(`${ROW_MARKER}${sender.files.get(LEFT_ROW) ?? ''}`)).toMatchObject({ name: 'Orch: belt' })
  expect(sender.sent).toEqual([])
})

test('a newer left row replaces the row held', async () => {
  const { sender, coordinator } = acrossAccounts()
  await leaveOwnRow(sender.dollar, 's-one')
  const row = JSON.parse(sender.files.get(LEFT_ROW)!)
  coordinator.files.set(PULLED_ROW, JSON.stringify({ ...row, updated_at: new Date(Date.now() - 60_000).toISOString(), context_percent: 5 }) + '\n')
  await pullRemoteAsked(coordinator.dollar)
  expect(JSON.parse(coordinator.files.get(PULLED_ROW)!)).toEqual(row)
})

test('an idle orchestrator stamps its left row again on its inbox timer once it is older than the refresh age', async () => {
  const { chains, sender } = acrossAccounts({ coordinator: null })
  await leaveOwnRow(sender.dollar, 's-one')
  await drive(chains, 'session.start', sender.dollar, STARTED)
  const old = new Date(Date.now() - ROW_REFRESH_MS - 1000).toISOString()
  sender.files.set(LEFT_ROW, JSON.stringify({ ...JSON.parse(sender.files.get(LEFT_ROW)!), updated_at: old }) + '\n')
  await sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS).at(-1)!.fn()
  expect(Date.parse(JSON.parse(sender.files.get(LEFT_ROW)!).updated_at)).toBeGreaterThan(Date.now() - 60_000)
})

test('the inbox has one timer: a question replaces the 60 s one by a 15 s one, and the one replaced reads nothing', async () => {
  const { chains, sender, coordinator } = await routed(true)
  await drive(chains, 'session.start', sender.dollar, STARTED)
  const [slow] = sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS)
  expect(slow).toBeDefined()
  askTurnStarted()
  await callAsk(sender.dollar, { tool: 'mcp__orchestrator__ask', ...ASKED_FIELDS })
  const fast = sender.later.filter(t => t.ms === INBOX_EVERY_MS)
  expect(fast.length).toBe(1)
  await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'check the scanner' })
  const armed = sender.later.length
  await slow!.fn()
  expect(todoFiles(sender).length).toBe(1)
  expect(sender.later.length).toBe(armed)
  await fast[0]!.fn()
  expect(todoFiles(sender)).toEqual([])
  expect(sender.later.length).toBe(armed + 1)
})

test('a list keeper whose name its start did not know reads its inbox on a timer from its next turn end', async () => {
  const { chains, sender } = acrossAccounts()
  const row = sender.files.get(ROW)!
  sender.files.delete(ROW)
  await drive(chains, 'session.start', sender.dollar, STARTED)
  const polls = () => sender.later.filter(t => t.ms === TODO_INBOX_EVERY_MS)
  expect(polls().length).toBe(0)
  sender.files.set(ROW, row)
  await drive(chains, 'turn.complete', sender.dollar, { answer: 'Done.', reason: 'answer', isAborted: false, turnId: 't' })
  expect(polls().length).toBe(1)
})

test('item 7: an inbox line that cannot be read is left in place and said; a claim whose reader is gone is put back and read', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  const [ack] = inboxFiles(sender)
  const read = sender.dollar.fs.read
  sender.dollar.fs.read = async (p: string) => (p.includes('/.taken-') ? Promise.reject(new Error('EIO: i/o error')) : read(p))
  await readInbox(sender.dollar)
  expect(inboxFiles(sender)).toEqual([ack])
  expect(objectAt(sender, id).replica?.state).not.toBe('acked')
  expect(sender.logged.some(l => l.includes('could not be read (EIO: i/o error): left for the next reading'))).toBe(true)
  sender.dollar.fs.read = read
  // A claim left by a reader killed between its rename and its removal.
  const name = ack!.slice(`${ROUND}/inbox/`.length)
  const stale = `${ROUND}/inbox/.taken-${Date.now() - TAKEN_BOUND_MS - 1}-abc123-${name}`
  sender.files.set(stale, sender.files.get(ack!)!)
  sender.files.delete(ack!)
  await readInbox(sender.dollar)
  expect(objectAt(sender, id).replica.state).toBe('acked')
  expect(inboxFiles(sender)).toEqual([])
  expect(sender.logged.some(l => l.includes(`inbox: ${name} claimed by a reader gone, put back`))).toBe(true)
})

test('item 7: a young claim is left to its reader; a line neither acknowledgment nor reply is said as it is dropped', async () => {
  const { sender } = acrossAccounts()
  const young = `${ROUND}/inbox/.taken-${Date.now()}-abc123-1-x.line`
  sender.files.set(young, '[module-q-ack] {"id":"q-a-mx000000-0000","seq":1,"of":"asked"}\n')
  sender.files.set(`${ROUND}/inbox/2-y.line`, 'hello there\n')
  await readInbox(sender.dollar)
  expect(sender.files.has(young)).toBe(true)
  expect(sender.files.has(`${ROUND}/inbox/2-y.line`)).toBe(false)
  expect(sender.logged.some(l => l.includes('inbox: a line that is neither an acknowledgment of a push nor a reply, dropped (hello there)'))).toBe(true)
})

test('item 8: a machine that does not answer is read again after 30 s, 60 s, 120 s…, never past the cap, and not before', async () => {
  const { coordinator, remote } = acrossAccounts()
  remote.fail = { exitCode: 255, stderr: 'ssh: connect to host izno port 22: Connection refused' }
  let at = Date.now()
  await pullRemoteAsked(coordinator.dollar, at)
  for (const wait of [30_000, 60_000, 120_000, 240_000, 480_000, PULL_CAP_MS, PULL_CAP_MS]) {
    const before = remote.calls.length
    await pullRemoteAsked(coordinator.dollar, at + wait - 1)
    expect(remote.calls.length).toBe(before)
    at += wait
    await pullRemoteAsked(coordinator.dollar, at)
    expect(remote.calls.length).toBe(before + 1)
  }
  expect(coordinator.logged.filter(l => l.includes('could not be read over ssh')).length).toBe(1)
  // Answering again: read every PULL_EVERY_MS, not before.
  remote.fail = null
  at += PULL_CAP_MS
  await pullRemoteAsked(coordinator.dollar, at)
  const calls = remote.calls.length
  await pullRemoteAsked(coordinator.dollar, at + 1000)
  expect(remote.calls.length).toBe(calls)
  await pullRemoteAsked(coordinator.dollar, at + PULL_EVERY_MS)
  expect(remote.calls.length).toBe(calls + 1)
})

test('item 8: a pull still running when the next wake comes starts no second one', async () => {
  const { coordinator, remote } = acrossAccounts()
  const run = coordinator.dollar.process.run
  let release: () => void = () => undefined
  coordinator.dollar.process.run = async (argv: readonly string[], init?: ProcessRunInit) => {
    if (argv[0] === '/usr/bin/ssh') await new Promise<void>(resolve => { release = resolve })
    return run(argv, init)
  }
  const first = pullRemoteAsked(coordinator.dollar)
  await new Promise(resolve => setTimeout(resolve, 0))
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  release()
  await first
  expect(remote.calls).toEqual(['pull'])
})

test('item 8: an answer whose inbox cannot be written is sent again, then failed; a machine gone from the file, or a round unread after a reload, is refused', async () => {
  const { coordinator, remote, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  remote.inboxFail = { exitCode: 1, stderr: 'mkdir: Permission denied' }
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  expect(objectAt(coordinator, id).delivery).toMatchObject({ state: 'sent', attempts: 1, reason: 'the inbox of iznoserver could not be written (exit 1: mkdir: Permission denied)' })
  for (const attempts of [2, 3]) {
    ageDelivery(coordinator, id)
    await resendReplies(coordinator.dollar)
    expect(objectAt(coordinator, id).delivery).toMatchObject({ state: 'sent', attempts })
  }
  ageDelivery(coordinator, id)
  await resendReplies(coordinator.dollar)
  expect(objectAt(coordinator, id).delivery).toMatchObject({ state: 'failed', reason: 'no acknowledgment after 3 sends' })
  // A reload with the machine unreachable: no root to write under.
  const second = await askedAcross()
  await pullRemoteAsked(second.coordinator.dollar)
  forgetPulls()
  second.remote.fail = { exitCode: 255, stderr: 'Connection timed out' }
  await answerAskedFromPane(second.coordinator.dollar, second.id, 'A : acme/app#1 first')
  expect(objectAt(second.coordinator, second.id).delivery.reason).toBe('the round of iznoserver could not be read for its inbox (exit 255: Connection timed out)')
  // The machine taken out of the file.
  const third = await askedAcross()
  await pullRemoteAsked(third.coordinator.dollar)
  third.coordinator.files.set(`${ORCH_ROOT}/remote-machines.json`, JSON.stringify({ version: 1, machines: { other: 'elsewhere' } }))
  await answerAskedFromPane(third.coordinator.dollar, third.id, 'A : acme/app#1 first')
  expect(objectAt(third.coordinator, third.id).delivery.reason).toBe('iznoserver is not in remote-machines.json')
})

test('item 8: a module loaded again with a question open arms the inbox timer at its start', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  forgetInboxTimer()
  sender.later.splice(0)
  await armInboxDue(sender.dollar, 's-one')
  const timers = sender.later.filter(t => t.ms === INBOX_EVERY_MS && !t.cancelled)
  expect(timers.length).toBe(1)
  await pullRemoteAsked(coordinator.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  await timers[0]!.fn()
  expect(objectAt(sender, id).status).toBe('answered')
  expect(submitted.length).toBe(1)
})

// The replica's answer written again as many times as it may be, each write refused.
async function unacknowledged(coordinator: ReturnType<typeof fake>, id: string): Promise<void> {
  for (let i = 0; i < 3; i++) {
    ageDelivery(coordinator, id)
    await resendReplies(coordinator.dollar)
  }
}

// An answer written over ssh that ran out of its writes, each refused by ssh though its line landed
// (the connection cut after the write), its line not read yet; then, after `before`, its question
// moved on its owner's machine to a successor, still open, and that push pulled before the owner
// reads the line.
async function movedBeforeRead(before: (coordinator: ReturnType<typeof fake>, id: string) => Promise<void> = async () => undefined) {
  const world = await askedAcross()
  const { sender, coordinator, remote, id } = world
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  remote.inboxFail = { exitCode: 255, stderr: 'Connection reset by peer' }
  remote.landed = true
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  await unacknowledged(coordinator, id)
  remote.inboxFail = null
  delete remote.landed
  await before(coordinator, id)
  await moveAsked(sender.dollar, 's-one', { session: 's-two', name: 'Orch: belt' })
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  return world
}

test('after an open push of a successor\'s move, the close carrying the answer sent from here delivers it', async () => {
  const { sender, coordinator, id } = await movedBeforeRead()
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'open', seq: 2, sender: { session: 's-two' }, answer: null, delivery: { state: 'failed', reason: 'no acknowledgment after 3 sends' } })
  await readInbox(sender.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', seq: 3, answer: { text: 'B : acme/app#2 first' }, delivery: { state: 'delivered' } })
  expect(objectAt(coordinator, id).delivery.reason).toBe(undefined)
})

test('after a successor\'s move, a close with another answer still fails the one sent from here as already answered', async () => {
  const { sender, coordinator, id } = await movedBeforeRead()
  for (const p of inboxFiles(sender)) sender.files.delete(p)
  const now = objectAt(sender, id)
  sender.files.set(`${ROUND}/${id}.json`, `${JSON.stringify({ ...now, status: 'answered', answer: { text: 'A', by: 'tab', at: new Date().toISOString(), settler: 'Orch: belt' }, seq: now.seq + 1 })}\n`)
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', seq: 3, answer: { text: 'A', by: 'tab' }, delivery: { state: 'failed', reason: ALREADY_ANSWERED } })
})

test('the same choice given again while the question is reopened is delivered when its owner applies the first one', async () => {
  const { sender, coordinator, id } = await movedBeforeRead()
  const first = inboxFiles(sender).length
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first', new Date(Date.now() + 1000))
  const again = objectAt(coordinator, id).answer.at
  expect(inboxFiles(sender).length).toBe(first + 1)
  await readInbox(sender.dollar)
  expect(objectAt(sender, id).answer.at === again).toBe(false)
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', seq: 3, answer: { text: 'B : acme/app#2 first' }, delivery: { state: 'delivered' } })
  expect(objectAt(coordinator, id).delivery.reason).toBe(undefined)
})

test('the same words settled in the asker\'s tab before the pane\'s reply is read deliver it: no « already answered »', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  await settle(sender.dollar, { id, outcome: 'answered-here', text: 'B : acme/app#2 first', author: null, work: null })
  await readInbox(sender.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', answer: { text: 'B : acme/app#2 first', by: 'tab' }, delivery: { state: 'delivered' } })
  expect(objectAt(coordinator, id).delivery.reason).toBe(undefined)
})

test('another choice given while the question is reopened still reads already answered when its owner applies the first one', async () => {
  const { sender, coordinator, id } = await movedBeforeRead()
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first', new Date(Date.now() + 1000))
  await readInbox(sender.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', seq: 3, answer: { text: 'B : acme/app#2 first' }, delivery: { state: 'failed', reason: ALREADY_ANSWERED } })
})

test('an answer whose writes were all refused leaves its question answerable here again once its owner pushes it open', async () => {
  const { sender, coordinator, remote, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  remote.inboxFail = { exitCode: 1, stderr: 'mkdir: Permission denied' }
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  await unacknowledged(coordinator, id)
  remote.inboxFail = null
  await moveAsked(sender.dollar, 's-one', { session: 's-two', name: 'Orch: belt' })
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'open', answer: null })
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', answer: { text: 'A : acme/app#1 first' }, delivery: { state: 'sent', attempts: 1 } })
})

test('a line cleared before its owner pushes the question open leaves that question open here', async () => {
  const { coordinator, id } = await movedBeforeRead((fx, cleared) => clearFailed(fx.dollar, [cleared]))
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'open', answer: null, delivery: { state: 'failed' } })
  expect(typeof objectAt(coordinator, id).delivery.cleared).toBe('string')
})

test('an open replica with a failed answer behind it takes its owner\'s claim', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  const delivery = { state: 'failed', at: new Date().toISOString(), attempts: 3, reason: 'no acknowledgment after 3 sends' }
  coordinator.files.set(`${ROUND}/${id}.json`, `${JSON.stringify({ ...objectAt(coordinator, id), delivery })}\n`)
  const claimed = { typed: 'A', at: new Date().toISOString() }
  const owned = objectAt(sender, id)
  sender.files.set(`${ROUND}/${id}.json`, `${JSON.stringify({ ...owned, claimed, seq: owned.seq + 1 })}\n`)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'open', seq: 2, claimed })
})

// --- review round 2 ------------------------------------------------------------------------------

// The inbox lines the coordinator wrote on the owner's machine so far.
const inboxWrites = (ssh: readonly string[]) => ssh.filter(call => call === 'inbox').length
// A pull `n` periods after the first one.
const pullAgain = (coordinator: ReturnType<typeof fake>, n: number) => pullRemoteAsked(coordinator.dollar, Date.now() + n * PULL_EVERY_MS)

test('finding 1: once the answer\'s close is acknowledged, the replica of an owner that learnt no coordinator is at its seq and no pull writes its inbox again', async () => {
  const { sender, coordinator, ssh, id } = await askedAcross({ coordinator: null })
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  await readInbox(sender.dollar)
  await pullAgain(coordinator, 1)
  expect(objectAt(coordinator, id).delivery.state).toBe('delivered')
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ seq: 2, replica: { seq: 2, state: 'acked' } })
  const written = inboxWrites(ssh)
  for (const n of [2, 3]) {
    await pullAgain(coordinator, n)
    await readInbox(sender.dollar)
  }
  expect(inboxWrites(ssh)).toBe(written)
  expect(sender.logged.filter(l => l.includes('matches no push'))).toEqual([])
})

test('finding 1: an acknowledgment its owner never reads is written once: no later pull writes it while the owner\'s object is unchanged', async () => {
  const { sender, coordinator, ssh, id } = await askedAcross({ coordinator: null })
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  await readInbox(sender.dollar)
  // The asker's session goes idle, or ends: nothing reads the inbox from here on.
  const before = inboxWrites(ssh)
  for (const n of [1, 2, 3, 4]) await pullAgain(coordinator, n)
  expect(inboxWrites(ssh)).toBe(before + 1)
  expect(inboxFiles(sender).length).toBe(1)
  // Read at last, it is that push's acknowledgment.
  await readInbox(sender.dollar)
  expect(objectAt(sender, id).replica).toMatchObject({ seq: 2, state: 'acked' })
})

for (const [how, status, close] of [
  ['answered in its own pane', 'answered', (sender: ReturnType<typeof fake>, id: string) => answerAskedFromPane(sender.dollar, id, 'B : acme/app#2 first')],
  ['withdrawn as its session ends', 'withdrawn', (sender: ReturnType<typeof fake>) => withdrawAsked(sender.dollar, 's-one', 'the sender\'s session ended')],
] as const) {
  test(`finding 2: a question never pushed, ${how} before its owner read the acknowledgment, closes its replica, though nothing reads that inbox`, async () => {
    const { sender, coordinator, ssh, id } = await askedAcross({ coordinator: null })
    await pullRemoteAsked(coordinator.dollar)
    await close(sender, id)
    expect(objectAt(sender, id)).toMatchObject({ status, seq: 2 })
    expect(objectAt(sender, id).replica).toBeUndefined()
    for (const n of [1, 2, 3]) await pullAgain(coordinator, n)
    expect(objectAt(coordinator, id)).toMatchObject({ status, seq: 2 })
    // The close's acknowledgment written once, beside the first one.
    expect(inboxWrites(ssh)).toBe(2)
  })

  test(`finding 2: a question never pushed, ${how} before its owner read the acknowledgment, stays owed until an acknowledgment is read`, async () => {
    const { sender, coordinator, remote, ssh, id } = await askedAcross({ coordinator: null })
    await pullRemoteAsked(coordinator.dollar)
    await close(sender, id)
    // The owner reads the acknowledgment of the seq it closed past: no push state comes of it.
    await readInbox(sender.dollar)
    expect(objectAt(sender, id).replica).toBeUndefined()
    // The close is taken, but its acknowledgment cannot be written: it is owed still.
    remote.inboxFail = { exitCode: 1, stderr: 'mkdir: Permission denied' }
    await pullAgain(coordinator, 1)
    expect(objectAt(coordinator, id)).toMatchObject({ status, seq: 2 })
    expect(inboxFiles(sender)).toEqual([])
    remote.inboxFail = null
    await pullAgain(coordinator, 2)
    expect(inboxFiles(sender).length).toBe(1)
    await readInbox(sender.dollar)
    expect(objectAt(sender, id).replica).toMatchObject({ seq: 2, state: 'acked' })
    const written = inboxWrites(ssh)
    await pullAgain(coordinator, 3)
    expect(inboxWrites(ssh)).toBe(written)
  })
}

test('finding 2: a question closed on its owner that this coordinator never held is not taken', async () => {
  const { coordinator, remote } = acrossAccounts()
  const old = { ...JSON.parse(ownedElsewhere('q-old-mx000000-0000')), status: 'answered', seq: 2, answer: { text: 'A : one', by: 'tab', at: '2026-11-20T10:00:00.000Z', settler: 'Orch: perso' } }
  remote.stdout = `@root ${ORCH_ROOT}\n${JSON.stringify(old)}\n`
  await pullRemoteAsked(coordinator.dollar)
  expect(coordinator.files.has(`${ROUND}/q-old-mx000000-0000.json`)).toBe(false)
  expect(remote.calls).toEqual(['pull'])
})

// --- his hold on a succession (succession-hold.ts) -----------------------------------------

const SUCCESSION = `${HOME}/.claude/claude-orchestrator/succession`
const FLIGHT = `${SUCCESSION}/Orch: belt.flight.json`
// The session under test spawned the successor whose tty is ttys009.
function flying(fx: ReturnType<typeof fake>, held: boolean) {
  fx.files.set(FLIGHT, JSON.stringify({ v: 1, name: 'Orch: belt', from: '/dev/ttys001', to: '/dev/ttys009', session: 's-one', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }) + '\n')
  if (held) fx.files.set(`${SUCCESSION}/Orch: belt.hold.json`, JSON.stringify({ v: 1, words: 'no succession before the tests end', at: '2026-11-30T16:49:00Z' }) + '\n')
}
// One agent on the chain the launcher handed the successor, live on its tty.
function handedAgent(fx: ReturnType<typeof fake>) {
  const row = `${HOME}/.claude/claude-orchestrator/store/sessions/s-two`
  fx.files.set(row, JSON.stringify({ ...JSON.parse(fx.files.get(row)!), tty: '/dev/ttys009' }) + '\n')
  fx.files.set(`${HOME}/.claude/claude-orchestrator/chains/ttys009.jsonl`, JSON.stringify({ tab_id: 'tab-p4', tty: '/dev/ttys011', owner: 'w9' }) + '\n')
  fx.files.set(`${HOME}/.claude/sessions/9011.json`, JSON.stringify({ pid: 9011, sessionId: 's-agent', name: 'Agent: belt-p4', status: 'idle' }))
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[], init?: Parameters<typeof run>[1]) =>
    argv[0] === 'ps' && argv[2] === 'ttys011' ? { exitCode: 0, stdout: '9011\n', stderr: '' } : run(argv, init)
}
const toAgent = (fx: ReturnType<typeof fake>) => fx.sent.filter(s => fieldsOf(s.to)?.['sessionId'] === 's-agent').map(s => s.text)
const learnt = (fx: ReturnType<typeof fake>) => [...fx.files.keys()].some(p => p.includes('/store/successors/'))

test('under his hold, a « takeover confirmed » hands nothing over: no successor learnt, no entry moved, no agent told', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  successorRunning(fx)
  handedAgent(fx)
  flying(fx, true)
  DECLARATIONS.handOver('s-one')
  try {
    await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
    expect(learnt(fx)).toBe(false)
    expect(entries(fx).find(e => e.id === asked.id)).toEqual(asked)
    expect(toAgent(fx)).toEqual([])
  } finally {
    DECLARATIONS.handOver('')
  }
})

test('a hold said after the hand-over: the predecessor takes back the successor learnt, the questions moved and the agents told, once', async () => {
  const { chains, fx, asked, other } = await senderWithEntries()
  const mine = askedObject('q-mine', 's-one')
  fx.files.set(`${ROUND}/${mine.id}.json`, JSON.stringify(mine) + '\n')
  successorRunning(fx)
  handedAgent(fx)
  flying(fx, false)
  DECLARATIONS.handOver('s-one')
  try {
    await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
    expect(entries(fx).find(e => e.id === asked.id)!.session).toBe('s-two')
    expect(toAgent(fx)).toHaveLength(1)
    flying(fx, true)
    await drive(chains, 'turn.complete', fx.dollar, turnEnd('The succession is held.'))
    expect(DECLARATIONS.handedOver('s-one')).toBe(false)
    expect(learnt(fx)).toBe(false)
    const back = entries(fx).find(e => e.id === asked.id)!
    expect([back.session, back.from, back.movedFrom, back.status]).toEqual(['s-one', 'Orch: belt', undefined, 'open'])
    expect(entries(fx).find(e => e.id === other.id)).toEqual(other)
    const question = JSON.parse(fx.files.get(`${ROUND}/${mine.id}.json`)!)
    expect([question.sender.session, question.sender.name, question.movedFrom, question.status]).toEqual(['s-one', 'Orch: belt', undefined, 'open'])
    expect(toAgent(fx)).toEqual([successorText({ name: 'Orch: belt-2', session: 's-two' }), keptText('Orch: belt', 's-one')])
    await drive(chains, 'turn.complete', fx.dollar, turnEnd('Still held.'))
    expect(toAgent(fx)).toHaveLength(2)
  } finally {
    DECLARATIONS.handOver('')
  }
})

// The flight as his hold marked it, the hold since released.
function released(fx: ReturnType<typeof fake>, landed: boolean) {
  flying(fx, false)
  fx.files.set(FLIGHT, JSON.stringify({ ...JSON.parse(fx.files.get(FLIGHT)!), cancelled: { v: 1, words: 'no succession before the tests end', at: 'T' }, landed }) + '\n')
}

test('a hold released before the predecessor\'s turn end: it still takes back what it handed over; nothing once the flight landed', async () => {
  for (const [landed, back] of [[false, true], [true, false]] as const) {
    const { chains, fx, asked } = await senderWithEntries()
    successorRunning(fx)
    handedAgent(fx)
    flying(fx, false)
    DECLARATIONS.handOver('s-one')
    try {
      await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
      released(fx, landed)
      await drive(chains, 'turn.complete', fx.dollar, turnEnd('Released.'))
      expect(DECLARATIONS.handedOver('s-one')).toBe(!back)
      expect(learnt(fx)).toBe(!back)
      expect(entries(fx).find(e => e.id === asked.id)!.session).toBe(back ? 's-one' : 's-two')
    } finally {
      DECLARATIONS.handOver('')
    }
  }
})

test('a turn end under his hold takes nothing back for a session whose succession it is not', async () => {
  const { chains, fx, asked } = await senderWithEntries()
  successorRunning(fx)
  handedAgent(fx)
  flying(fx, false)
  DECLARATIONS.handOver('s-one')
  try {
    await drive(chains, 'session.receive', fx.dollar, confirmed('Orch: belt-2'))
    const told = toAgent(fx)
    flying(fx, true)
    fx.files.set(FLIGHT, JSON.stringify({ ...JSON.parse(fx.files.get(FLIGHT)!), session: 's-another' }) + '\n')
    await drive(chains, 'turn.complete', fx.dollar, turnEnd('Held, and not mine.'))
    expect(DECLARATIONS.handedOver('s-one')).toBe(true)
    expect(learnt(fx)).toBe(true)
    expect(entries(fx).find(e => e.id === asked.id)!.session).toBe('s-two')
    expect(toAgent(fx)).toEqual(told)
  } finally {
    DECLARATIONS.handOver('')
  }
})

test('the end of the session that spawned a successor lands the succession: nothing is left to cancel', async () => {
  const chains = mounted()
  const fx = fake()
  flying(fx, false)
  await drive(chains, 'session.end', fx.dollar, { sessionId: 's-one' })
  expect(JSON.parse(fx.files.get(FLIGHT)!).landed).toBe(true)
})

// --- the one route, review round 1: what the peer send carried, read on the file route ----------

const inboxLines = (fx: ReturnType<typeof fake>) => inboxFiles(fx).filter(p => !p.slice(`${ROUND}/inbox/`.length).includes('/') && !p.slice(`${ROUND}/inbox/`.length).startsWith('.'))
// A lock held past every try by another writer of this machine.
function locked(fx: ReturnType<typeof fake>, path: string): void {
  fx.dollar.clock = { ...fx.dollar.clock, sleep: async () => undefined }
  fx.files.set(`${path}.lock`, '1\n')
}

test('a reply the owner cannot apply stays in its inbox, and the next reading applies it: the answer is never lost', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  locked(sender, `${ROUND}/${id}.json`)
  await readInbox(sender.dollar)
  expect([objectAt(sender, id).status, submitted, inboxLines(sender).length]).toEqual(['open', [], 1])
  sender.files.delete(`${ROUND}/${id}.json.lock`)
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', answer: { text: 'B : acme/app#2 first', by: 'pane' } })
  expect([submitted.length, inboxLines(sender)]).toEqual([1, []])
  await pullAgain(coordinator, 1)
  expect(objectAt(coordinator, id).delivery.state).toBe('delivered')
})

test('a closing proposal its sender takes back is withdrawn from the coordinator\'s round at the next pull, once', async () => {
  const { chains, sender, coordinator } = acrossAccounts()
  await drive(chains, 'turn.complete', sender.dollar, turnEnd(PROPOSAL))
  await pullRemoteAsked(coordinator.dollar)
  expect(entries(coordinator).map(one => one.status)).toEqual(['open'])
  await drive(chains, 'turn.complete', sender.dollar, turnEnd('Still merging.'))
  await pullAgain(coordinator, 1)
  expect(only(entries(coordinator))).toMatchObject({ status: 'withdrawn', answer: { by: 'sender' } })
  await pullAgain(coordinator, 2)
  expect(coordinator.logged.filter(l => l.includes('withdrawn by the sender')).length).toBe(1)
  expect(coordinator.sent).toEqual([])
})

test('a pull that cannot read every line of a machine withdraws none of its proposals', async () => {
  const { chains, sender, coordinator, remote } = acrossAccounts()
  await drive(chains, 'turn.complete', sender.dollar, turnEnd(PROPOSAL))
  await pullRemoteAsked(coordinator.dollar)
  await drive(chains, 'turn.complete', sender.dollar, turnEnd('Still merging.'))
  remote.stdout = `@root ${ORCH_ROOT}\n{"half": \n`
  await pullAgain(coordinator, 1)
  expect(only(entries(coordinator)).status).toBe('open')
})

test('a closing proposal still left is entered no second time once its settled entry is archived', async () => {
  const { chains, sender, coordinator } = acrossAccounts()
  await drive(chains, 'turn.complete', sender.dollar, turnEnd(PROPOSAL))
  await pullRemoteAsked(coordinator.dollar)
  const entry = only(entries(coordinator))
  coordinator.files.delete(`${ROUND}/${entry.id}.json`)
  coordinator.files.set(`${ROUND}/archive/${entry.id}.json`, JSON.stringify({ ...entry, status: 'closed' }) + '\n')
  await pullAgain(coordinator, 1)
  expect(coordinator.files.has(`${ROUND}/${entry.id}.json`)).toBe(false)
  coordinator.files.delete(`${ROUND}/archive/${entry.id}.json`)
  coordinator.files.set(`${ROUND}/archive/withdrawn/${entry.id}.json`, JSON.stringify({ ...entry, status: 'withdrawn' }) + '\n')
  await pullAgain(coordinator, 2)
  expect(coordinator.files.has(`${ROUND}/${entry.id}.json`)).toBe(false)
})

test('a to-do for an orchestrator once read from another machine, its row gone since, is kept waiting, sent to nobody, and carried by the pull that reads its row again', async () => {
  const { sender, coordinator, submitted } = await routed(true)
  coordinator.files.delete(PULLED_ROW)
  let sends = 0
  coordinator.dollar.session.send = async () => { sends++; return { isDelivered: true } }
  const added = await callTodo(coordinator.dollar, { action: 'add', to: 'Orch: belt', words: 'rebase row 7' })
  expect(added.result).toContain('Kept waiting for Orch: belt')
  expect([sends, listOf(coordinator), waitingWords(coordinator)]).toEqual([0, [], ['rebase row 7']])
  await leaveOwnRow(sender.dollar, 's-one')
  await pullAgain(coordinator, 1)
  expect(waitingWords(coordinator)).toEqual([])
  await readInbox(sender.dollar)
  expect(listOf(sender).map(item => item.words)).toEqual(['rebase row 7'])
  expect(submitted.length).toBe(1)
})

test('a replica an earlier release pushed by peer is given its machine\'s ssh address at the next pull: the answer given on it reaches its owner', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  const pushed = objectAt(coordinator, id)
  coordinator.files.set(`${ROUND}/${id}.json`, `${JSON.stringify({ ...pushed, origin: { ...pushed.origin, address: SENDER_AT } })}\n`)
  await answerAskedFromPane(coordinator.dollar, id, 'A : acme/app#1 first')
  expect(objectAt(coordinator, id).delivery.reason).toContain('is no machine\'s address')
  await pullAgain(coordinator, 1)
  expect(objectAt(coordinator, id).origin.address).toBe('ssh:iznoserver')
  ageDelivery(coordinator, id)
  await resendReplies(coordinator.dollar)
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', answer: { text: 'A : acme/app#1 first' } })
  expect(submitted.length).toBe(1)
  await pullAgain(coordinator, 2)
  expect(objectAt(coordinator, id).delivery.state).toBe('delivered')
})

test('a reply that crosses a close made in the owner\'s tab is applied nowhere: the owner keeps its own answer, said once, nothing submitted', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  await settle(sender.dollar, { id, outcome: 'withdrawn', text: 'moot now', author: null, work: null })
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'withdrawn', seq: 2, answer: { text: 'moot now' } })
  expect([submitted, inboxLines(sender)]).toEqual([[], []])
  expect(sender.logged.filter(l => l.includes('crossed its close here')).length).toBe(1)
})

test('the same reply read twice from the inbox is applied and submitted once', async () => {
  const { sender, coordinator, submitted, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B : acme/app#2 first')
  const [line] = inboxLines(sender)
  const text = sender.files.get(line!)!
  await readInbox(sender.dollar)
  sender.files.set(`${ROUND}/inbox/again.line`, text)
  await readInbox(sender.dollar)
  expect(objectAt(sender, id)).toMatchObject({ status: 'answered', seq: 2 })
  expect([submitted.length, inboxLines(sender)]).toEqual([1, []])
  expect(sender.logged.filter(l => l.includes('crossed its close here'))).toEqual([])
})

test('a pulled object meeting a question this machine owns leaves it as it is, and writes no acknowledgment', async () => {
  const { sender, coordinator, ssh, id } = await askedAcross()
  // Pushed newer than the one held here: only its owner's machine keeps it from being written over.
  sender.files.set(`${ROUND}/${id}.json`, `${JSON.stringify({ ...objectAt(sender, id), seq: 2 })}\n`)
  const own = `${JSON.stringify({ ...JSON.parse(ownedElsewhere(id)), sender: { session: 's-coord', name: 'Coord: ops [abc]', role: 'coordinator', machine: 'here' } })}\n`
  coordinator.files.set(`${ROUND}/${id}.json`, own)
  await pullRemoteAsked(coordinator.dollar)
  expect(coordinator.files.get(`${ROUND}/${id}.json`)).toBe(own)
  expect(ssh).toEqual(['pull'])
  expect(coordinator.logged.filter(l => l.includes('no replica of that machine')).length).toBe(1)
})

test('a pulled object older than the replica held changes nothing', async () => {
  const { coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  const newer = `${JSON.stringify({ ...objectAt(coordinator, id), seq: 2, context: 'Read at a later push.' })}\n`
  coordinator.files.set(`${ROUND}/${id}.json`, newer)
  // A module loaded again: it reads the owner's object anew, at seq 1.
  forgetPulls()
  await pullRemoteAsked(coordinator.dollar)
  expect(coordinator.files.get(`${ROUND}/${id}.json`)).toBe(newer)
})

test('a row the pull cannot store, its lock held, is said once, and the next pull stores it', async () => {
  const { sender, coordinator } = acrossAccounts()
  await leaveOwnRow(sender.dollar, 's-one')
  locked(coordinator, PULLED_ROW)
  await pullRemoteAsked(coordinator.dollar)
  expect(coordinator.files.has(PULLED_ROW)).toBe(false)
  expect(coordinator.logged.filter(l => l.includes('was not stored')).length).toBe(1)
  coordinator.files.delete(`${PULLED_ROW}.lock`)
  await pullAgain(coordinator, 1)
  expect(parseRemoteRow(`${ROW_MARKER}${coordinator.files.get(PULLED_ROW) ?? ''}`)).toMatchObject({ name: 'Orch: belt' })
})


// --- his answer given in a third session's tab, across two machines --------------------------------

const AUDIT_ROW = `${HOME}/.claude/claude-orchestrator/store/sessions/s-audit`
const IN_AUDIT = { tab: 'Audit: method', at: '2026-11-14T15:02:00Z' }
const HIS_IN_AUDIT = `B — given by him in ${IN_AUDIT.tab}'s tab at ${IN_AUDIT.at}`

// The auditor of a machine settles `id` with his « B » given in its tab; the machine's own session after it.
async function settledByAuditor(fx: ReturnType<typeof fake>, id: string) {
  fx.files.set(AUDIT_ROW, JSON.stringify({ ...JSON.parse(fx.files.get(ROW) ?? fx.files.get(COORD_ROW)!), role: 'auditor', name: IN_AUDIT.tab }) + '\n')
  const was = fx.dollar.session.id
  fx.dollar.session.id = async () => 's-audit'
  try {
    return await settle(fx.dollar, { id, outcome: 'answered-here', text: 'B', author: null, work: null, given: IN_AUDIT })
  } finally {
    fx.dollar.session.id = was
  }
}

const settledNotices = (fx: ReturnType<typeof fake>) => fx.sent.filter(s => s.text.startsWith('[module] Settled'))

test('a third tab\'s close on the owner\'s machine tells the coordinator elsewhere that was shown the question, once, naming the tab', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  coordinator.files.set(LISTED, JSON.stringify([id]))
  expect((await settledByAuditor(sender, id)).isError).toBeUndefined()
  for (const again of [1, 2]) await pullRemoteAsked(coordinator.dollar, Date.now() + again * PULL_EVERY_MS)
  expect(settledNotices(coordinator).map(s => s.text)).toEqual([expect.stringContaining(`Settled in ${IN_AUDIT.tab}'s tab`)])
})

test('the same words closed from a third tab on the owner\'s machine deliver the answer given in the pane: no « already answered »', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  await answerAskedFromPane(coordinator.dollar, id, 'B')
  expect((await settledByAuditor(sender, id)).isError).toBeUndefined()
  await readInbox(sender.dollar)
  await pullRemoteAsked(coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ status: 'answered', answer: { text: HIS_IN_AUDIT, typed: 'B' }, delivery: { state: 'delivered' } })
  expect(objectAt(coordinator, id).delivery.reason).toBe(undefined)
  // Other words closed there still say so.
  const other = await askedAcross()
  await pullRemoteAsked(other.coordinator.dollar)
  await readInbox(other.sender.dollar)
  await answerAskedFromPane(other.coordinator.dollar, other.id, 'A')
  await settledByAuditor(other.sender, other.id)
  await readInbox(other.sender.dollar)
  await pullRemoteAsked(other.coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(other.coordinator, other.id).delivery).toMatchObject({ state: 'failed', reason: ALREADY_ANSWERED })
})

test('a pane answer ruled lost by its owner\'s tab keeps its words in the delivery, pending or after its sends ran out', async () => {
  const pending = await askedAcross()
  await pullRemoteAsked(pending.coordinator.dollar)
  await readInbox(pending.sender.dollar)
  await answerAskedFromPane(pending.coordinator.dollar, pending.id, 'A : acme/app#1 first')
  const given = objectAt(pending.coordinator, pending.id).answer
  await settle(pending.sender.dollar, { id: pending.id, outcome: 'answered-here', text: 'B : acme/app#2 first', author: null, work: null })
  await pullRemoteAsked(pending.coordinator.dollar, Date.now() + PULL_EVERY_MS)
  expect(objectAt(pending.coordinator, pending.id)).toMatchObject({ answer: { by: 'tab' }, delivery: { state: 'failed', reason: ALREADY_ANSWERED, dropped: { text: 'A : acme/app#1 first', at: given.at } } })
  // Its sends run out, then the owner's close with other words: the same.
  const { sender, coordinator, id } = await movedBeforeRead()
  for (const p of inboxFiles(sender)) sender.files.delete(p)
  const now = objectAt(sender, id)
  sender.files.set(`${ROUND}/${id}.json`, `${JSON.stringify({ ...now, status: 'answered', answer: { text: 'A', by: 'tab', at: new Date().toISOString(), settler: 'Orch: belt' }, seq: now.seq + 1 })}\n`)
  await pullRemoteAsked(coordinator.dollar, Date.now() + 2 * PULL_EVERY_MS)
  expect(objectAt(coordinator, id)).toMatchObject({ answer: { text: 'A', by: 'tab' }, delivery: { state: 'failed', reason: ALREADY_ANSWERED, dropped: { text: 'B : acme/app#2 first' } } })
})

test('a replica read over ssh closed from a third tab goes into its owner\'s inbox at once, whatever the coordinator here', async () => {
  const { sender, coordinator, id } = await askedAcross()
  await pullRemoteAsked(coordinator.dollar)
  await readInbox(sender.dollar)
  coordinator.files.delete(RECORD)
  const closed = await settledByAuditor(coordinator, id)
  expect(closed.result).toContain('on its machine now')
  expect(objectAt(coordinator, id).delivery).toMatchObject({ state: 'sent', attempts: 1 })
  // The line carries his words, the tab and the time to its owner.
  const lines = inboxFiles(sender).map(p => parseQ(sender.files.get(p)!)?.event)
  expect(lines).toEqual([{ kind: 'reply', reply: expect.objectContaining({ status: 'answered', text: HIS_IN_AUDIT, by: 'coordinator', settler: IN_AUDIT.tab }) }])
})
