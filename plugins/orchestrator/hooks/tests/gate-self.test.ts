// hooks/tests/gate-self.test.ts
// An agent crossing its context gate is submitted nothing in its own session (the gate's line stands
// beside its next prompt, context-gate.test.ts); its orchestrator gets one line, at the measure that
// crossed (supervision.ts reportGate).
import { expect, test } from 'claude-code/testing'
import { gateText } from '../relay.ts'
import { reportGate } from '../supervision.ts'
import { logLineOf } from './fakes.ts'

const HOME = '/tmp/gs'
const GATE = `${HOME}/.claude/claude-orchestrator/store/gates/s-one`
const AGENT = 'Agent: belt-p3'
const ORCH = 'Orch: belt'

// How each send to the orchestrator answers in turn, the rest delivered: delivered or not, `hang`
// never answering, `late` delivered at release, `throw` failing.
type Deliver = boolean | 'hang' | 'late' | 'throw'

function fake(over: { orchestrator?: boolean; deliver?: Deliver[] } = {}) {
  const files = new Map<string, string>()
  const submitted: string[] = []
  const held: (() => void)[] = []
  const deliver = [...over.deliver ?? []]
  const sent: { to: unknown; text: string }[] = []
  const logged: string[] = []
  const env: Record<string, string> = { HOME, ORCHESTRATOR_CONTEXT_GATE_TOKENS: '200000' }
  if (over.orchestrator !== false) {
    env['ORCHESTRATOR_REPORTS_TO'] = `${ORCH} [a1b2c3]`
    files.set(`${HOME}/.claude/sessions/620.json`, JSON.stringify({ pid: 620, sessionId: 's-orch', name: ORCH, startedAt: 1, kind: 'interactive', entrypoint: 'cli' }))
  }
  const dollar = {
    env: { get: async (name: string) => env[name] },
    plugin: { name: 'orchestrator', root: '/plugins/orch-root' },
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
        const line = logLineOf(argv)
        if (line !== null) logged.push(line)
        if (argv[0] === 'ps' && argv[1] === '-A') return { exitCode: 0, stdout: '620\n', stderr: '' }
        // The store's rename (core's renameArgv, `mv -f <temporary> <path>`): the mark lands on its name.
        if (argv[0] === 'mv') {
          files.set(String(argv[3]), files.get(String(argv[2])) ?? '')
          files.delete(String(argv[2]))
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: line !== null ? 0 : 1, stdout: '', stderr: '' }
      },
    },
    prompt: { submit: async ({ text }: { text: string }) => { submitted.push(text) } },
    session: {
      id: async () => 's-one',
      send: async (args: { to: unknown; text: string }) => {
        sent.push(args)
        const how = deliver.shift() ?? true
        if (how === 'hang') return new Promise<never>(() => undefined)
        if (how === 'late') return new Promise<{ isDelivered: boolean }>(resolve => held.push(() => resolve({ isDelivered: true })))
        if (how === 'throw') throw new Error('the peer is gone')
        return { isDelivered: how }
      },
    },
  }
  // The host answers every send it held.
  const release = () => held.splice(0).forEach(take => take())
  return { dollar, files, submitted, sent, logged, release }
}

const reading = (tokens: number) => ({ context_tokens: tokens, context_percent: Math.round(tokens / 10000), context_window: 1000000 })
// The fake holds only the nouns reportGate calls.
const report = (fx: ReturnType<typeof fake>, tokens: number, bound?: number) => reportGate(fx.dollar as never, 's-one', AGENT, '/dev/ttys005', reading(tokens), bound)
// A report's bound where one is meant to run out, and the time a test gives what waits on it.
const BOUND = 50
const within = (work: Promise<unknown>, ms: number) => Promise.race([work.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))])
const toOrchestrator = (tokens: number) => ({ to: { sessionId: 's-orch' }, text: gateText(AGENT, tokens, Math.round(tokens / 10000)) })
// Every promise the fake's nouns answer is settled by the next macrotask: they run no timer.
const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0))
// A measure's report, and what it queued, all written.
const measure = async (fx: ReturnType<typeof fake>, tokens: number) => {
  await report(fx, tokens)
  await settled()
}

test('an agent crossing its gate is submitted nothing; its orchestrator is sent the figures once per crossing', async () => {
  const fx = fake()
  await measure(fx, 120000)
  await measure(fx, 210000)
  await measure(fx, 230000)
  expect(fx.sent).toEqual([{ to: { sessionId: 's-orch' }, text: `[module] ${AGENT} context 210,000 (21%) — at the gate` }])
  // Back under the gate (a compaction), then over again: a new crossing, sent again.
  await measure(fx, 40000)
  await measure(fx, 205000)
  expect(fx.sent).toEqual([toOrchestrator(210000), toOrchestrator(205000)])
  expect(fx.submitted).toEqual([])
  expect(fx.files.get(GATE)).toBe('reported\n')
})

test('with no orchestrator found nothing is sent, submitted or marked', async () => {
  const fx = fake({ orchestrator: false })
  await measure(fx, 210000)
  expect([fx.sent, fx.submitted, fx.files.get(GATE)]).toEqual([[], [], undefined])
})

test('two measures at once past the gate send one line to the orchestrator', async () => {
  const fx = fake()
  await Promise.all([report(fx, 210000), report(fx, 211000)])
  await settled()
  expect(fx.sent).toEqual([toOrchestrator(210000)])
  expect(fx.files.get(GATE)).toBe('reported\n')
})

test("a line not delivered to the orchestrator is sent at the next measure", async () => {
  const fx = fake({ deliver: [false] })
  await measure(fx, 210000)
  expect(fx.files.get(GATE)).toBeUndefined()
  await measure(fx, 220000)
  await measure(fx, 230000)
  expect(fx.sent).toEqual([toOrchestrator(210000), toOrchestrator(220000)])
  expect(fx.files.get(GATE)).toBe('reported\n')
})

test('a send that throws fails its own measure alone: the next one sends and reports the crossing', async () => {
  const fx = fake({ deliver: ['throw'] })
  await report(fx, 210000).catch(() => undefined)
  await settled()
  await measure(fx, 220000)
  expect(fx.sent).toEqual([toOrchestrator(210000), toOrchestrator(220000)])
  expect(fx.files.get(GATE)).toBe('reported\n')
})

test("a send that never answers holds no later measure past its bound: the next one sends, and the stuck one is logged", async () => {
  const fx = fake({ deliver: ['hang'] })
  void report(fx, 210000, BOUND)
  await settled()
  expect(await within(measure(fx, 220000), BOUND * 10)).toBe(true)
  expect(fx.sent).toEqual([toOrchestrator(210000), toOrchestrator(220000)])
  expect(fx.files.get(GATE)).toBe('reported\n')
  expect(fx.logged.some(line => line.includes(`gate: a report of ${AGENT} did not finish within ${BOUND} ms`))).toBe(true)
})

test('a fall under the gate behind a send that never answers still clears the mark, and the next crossing is reported', async () => {
  const fx = fake({ deliver: ['hang'] })
  void report(fx, 210000, BOUND)
  await settled()
  expect(await within(measure(fx, 40000), BOUND * 10)).toBe(true)
  expect(fx.files.get(GATE) ?? '').toBe('')
  await measure(fx, 205000)
  expect(fx.sent).toEqual([toOrchestrator(210000), toOrchestrator(205000)])
  expect(fx.files.get(GATE)).toBe('reported\n')
})

test('a send delivered past its bound writes nothing: a fall behind it stays cleared, and the next crossing is sent', async () => {
  const fx = fake({ deliver: ['late'] })
  void report(fx, 210000, BOUND)
  await settled()
  expect(await within(measure(fx, 40000), BOUND * 10)).toBe(true)
  fx.release()
  await settled()
  expect(fx.files.get(GATE) ?? '').toBe('')
  await measure(fx, 205000)
  expect(fx.sent).toEqual([toOrchestrator(210000), toOrchestrator(205000)])
  expect(fx.files.get(GATE)).toBe('reported\n')
})
