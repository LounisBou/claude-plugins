// hooks/tests/succession-quiet.test.ts
import { expect, test } from 'claude-code/testing'
import { register } from '../succession-quiet.ts'
import { refusalCode } from '../audit.ts'
import { logLineOf } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Events, Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const CONFIG = '/cfg'
const DATA = `${CONFIG}/claude-orchestrator`
const STORE = `${DATA}/store`
const RECORD = '/work/dispatch.jsonl'
const SELF = 's-orch'
const OWNER = 'OWNER-1'
const DELIVERED_AT = Date.parse('2026-11-30T16:45:11.500Z')
const SPAWN = 'bash /plugins/orch/skills/iterm-agents/scripts/iterm-agent.sh spawn --dir /work --permission-mode auto --successor --prompt \'x\''

type Agent = {
  name: string
  tty: string
  // The wait file's `waiting`; absent: the agent has no wait file.
  waiting?: string | null | undefined
  // False: no process left on its tty (the tab was closed).
  live?: boolean
  owner?: string
}

type Setup = {
  agents?: Agent[]
  // The rows of the dispatch record, as JSON lines.
  rows?: object[]
  role?: string
  // Fails the listing of an agent's tty.
  noPs?: boolean
}

const AGENT: Agent = { name: 'Agent: belt', tty: '/dev/ttys021', waiting: 'delivered' }
const row = (agent: string, at: string | null, id = 1) => ({
  id, state: 'open', label: 'a row', agent, ...(at === null ? {} : { review: { head: 'abcdef1', verdict: { head: 'abcdef1', result: 'pass', words: 'fine', at } } }),
})

function world(setup: Setup = {}) {
  const logged: string[] = []
  const agents = setup.agents ?? [AGENT]
  const files = new Map<string, string>()
  const role = setup.role ?? 'orchestrator'
  files.set(`${STORE}/sessions/${SELF}`, JSON.stringify({ role, name: role === 'orchestrator' ? 'Orch: belt [abc123]' : 'Coord: all', tty: 'ttys001', updated_at: 't' }))
  files.set(`${DATA}/chains/ttys001.jsonl`, agents.map((a, n) => JSON.stringify({ tab_id: `T${n}`, tty: a.tty, owner: a.owner ?? OWNER })).join('\n') + '\n')
  agents.forEach((a, n) => {
    files.set(`${CONFIG}/sessions/${900 + n}.json`, JSON.stringify({ sessionId: `s-agent-${n}`, name: a.name, status: 'idle' }))
    if (a.waiting !== undefined) files.set(`${STORE}/waits/s-agent-${n}`, JSON.stringify({ name: a.name, pid: String(900 + n), waiting: a.waiting }))
  })
  files.set(`${DATA}/records/${SELF}`, `${RECORD}\n`)
  files.set(RECORD, (setup.rows ?? []).map(one => JSON.stringify(one)).join('\n') + '\n')
  const dollar = hostOf({
    session: { id: async () => SELF, cwd: async () => '/work' },
    plugin: { root: '/plugins/orch' },
    env: { get: async (name: string) => ({ HOME: '/home/u', CLAUDE_CONFIG_DIR: CONFIG, ITERM_SESSION_ID: `w0t0p0:${OWNER}` })[name] },
    fs: {
      read: async (p: string) => {
        const found = files.get(p)
        if (found === undefined) throw new Error('ENOENT')
        return found
      },
      stat: async (p: string) => {
        if (!files.has(p)) throw new Error('ENOENT')
        return { kind: 'file' as const, size: files.get(p)!.length, mtimeMs: DELIVERED_AT }
      },
      list: async () => [],
      exists: async (p: string) => files.has(p),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) {
          logged.push(line)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'ps' && argv[1] === '-t') {
          if (setup.noPs) throw new Error('ps could not start')
          const at = agents.findIndex(a => a.tty.endsWith(`/${argv[2]}`) || a.tty === argv[2])
          return { exitCode: 0, stdout: at >= 0 && agents[at]!.live !== false ? `${900 + at}\n` : '', stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, logged }
}

async function call(dollar: World, command = SPAWN, extra: object = {}): Promise<{ ran: boolean; deny: string | undefined }> {
  let ran = false
  const e = { tool: 'Bash', tool_use_id: 't1', command, ...extra } as unknown as Events['tool.call']
  const out = await hooksOn(capture<World>(on => register(on)), 'tool.call')[0]!.handler(dollar, e, async () => { ran = true; return { result: 'done' } })
  return { ran, deny: (out as { deny?: string }).deny }
}

test('a delivery with no verdict and no reply refuses the successor, naming the agent and how it ends', async () => {
  const { deny, ran } = await call(world().dollar)
  expect(ran).toBe(false)
  expect(deny).toContain('Agent: belt')
  expect(deny).toContain('The succession goes after it')
  expect(deny).toContain('SendMessage')
})

test('every agent whose delivery waits is named, and no other', async () => {
  const agents = [AGENT, { name: 'Agent: second', tty: '/dev/ttys022', waiting: 'delivered' }, { name: 'Agent: busy', tty: '/dev/ttys023', waiting: null }]
  const { deny } = await call(world({ agents }).dollar)
  expect(deny).toContain('Agent: belt, Agent: second')
  expect(deny).not.toContain('Agent: busy')
})

test('a delivery answered ends it: the reply starts the agent\'s turn, which clears its wait', async () => {
  const { ran, deny } = await call(world({ agents: [{ ...AGENT, waiting: null }] }).dollar)
  expect({ ran, deny }).toEqual({ ran: true, deny: undefined })
})

test('an agent that waits on something else than a verdict holds nothing', async () => {
  for (const waiting of ['question', 'blocked', 'waiting', undefined]) {
    const { ran } = await call(world({ agents: [{ ...AGENT, waiting }] }).dollar)
    expect(ran).toBe(true)
  }
})

test('a verdict on the agent\'s row since the delivery ends it, with no reply', async () => {
  // To the second, as the record stamps it: the delivery's own second counts.
  const { ran } = await call(world({ rows: [row('Agent: belt', '2026-11-30T16:45:11Z')] }).dollar)
  expect(ran).toBe(true)
})

test('a verdict of an earlier round, or on another agent\'s row, judges nothing', async () => {
  for (const rows of [[row('Agent: belt', '2026-11-30T16:45:10Z')], [row('Agent: other', '2026-11-30T17:00:00Z')], [row('Agent: belt', null)]]) {
    const { ran, deny } = await call(world({ rows }).dollar)
    expect(ran).toBe(false)
    expect(deny).toContain('Agent: belt')
  }
})

test('an agent whose tab is closed holds nothing', async () => {
  const { ran } = await call(world({ agents: [{ ...AGENT, live: false }] }).dollar)
  expect(ran).toBe(true)
})

test('another owner\'s entry on this tty\'s chain is not this orchestrator\'s agent', async () => {
  const { ran } = await call(world({ agents: [{ ...AGENT, owner: 'OWNER-OTHER' }] }).dollar)
  expect(ran).toBe(true)
})

test('only an orchestrator\'s successor is held: every other command, session and a subagent pass', async () => {
  for (const command of ['bash iterm-agent.sh spawn --title "Agent: x" --tier light', 'bash iterm-agent.sh spawn --coordinator-successor --title "Coord: all"', 'bash iterm-agent.sh list']) {
    expect((await call(world().dollar, command)).ran).toBe(true)
  }
  expect((await call(world({ role: 'coordinator' }).dollar)).ran).toBe(true)
  expect((await call(world().dollar, SPAWN, { agentId: 'sub-1' })).ran).toBe(true)
})

test('a state that cannot be read lets the successor start and says so in the log', async () => {
  const w = world({ noPs: true })
  expect((await call(w.dollar)).ran).toBe(true)
  expect(w.logged.join('\n')).toContain('ps could not start')
})

test('the refusal is journalled under its stable code', async () => {
  const { deny } = await call(world().dollar)
  expect(refusalCode('Bash', { deny })).toBe('orchestrator.succession.unjudged')
})
