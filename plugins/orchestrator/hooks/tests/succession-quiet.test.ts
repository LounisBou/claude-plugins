// hooks/tests/succession-quiet.test.ts
import { expect, test } from 'claude-code/testing'
import { register } from '../succession-quiet.ts'
import { register as registerModule } from '../register.ts'
import { refusalCode } from '../audit.ts'
import { isSuccessorSpawn } from '../stop-gate.ts'
import { DECLARATIONS } from '../wait.ts'
import { logLineOf, prQueryRun } from './fakes.ts'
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
  // The wait file's `unanswered`: absent as a module that never wrote it leaves it.
  unanswered?: string | null
}

type Setup = {
  agents?: Agent[]
  // The rows of the dispatch record, as JSON lines.
  rows?: object[]
  role?: string
  // Fails the listing of an agent's tty.
  noPs?: boolean
  // What a listing that exits non-zero says on stderr, in place of the pids.
  psSays?: string
  // Files that are there and cannot be read.
  unreadable?: string[]
  // Files whose read never answers.
  hanging?: string[]
  // Files added, or taken away when null.
  files?: Record<string, string | null>
  // The session this hook runs in.
  self?: string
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
  const self = setup.self ?? SELF
  files.set(`${STORE}/sessions/${self}`, JSON.stringify({ role, name: role === 'orchestrator' ? 'Orch: belt [a1b2c3]' : 'Coord: all', tty: 'ttys001', updated_at: 't' }))
  files.set(`${DATA}/chains/ttys001.jsonl`, agents.map((a, n) => JSON.stringify({ tab_id: `T${n}`, tty: a.tty, owner: a.owner ?? OWNER })).join('\n') + '\n')
  agents.forEach((a, n) => {
    files.set(`${CONFIG}/sessions/${900 + n}.json`, JSON.stringify({ sessionId: `s-agent-${n}`, name: a.name, status: 'idle' }))
    if (a.waiting !== undefined) files.set(`${STORE}/waits/s-agent-${n}`, JSON.stringify({ name: a.name, pid: String(900 + n), waiting: a.waiting, ...(a.unanswered === undefined ? {} : { unanswered: a.unanswered }) }))
  })
  files.set(`${DATA}/records/${self}`, `${RECORD}\n`)
  files.set(RECORD, (setup.rows ?? []).map(one => JSON.stringify(one)).join('\n') + '\n')
  for (const [path, text] of Object.entries(setup.files ?? {})) {
    if (text === null) files.delete(path)
    else files.set(path, text)
  }
  const dollar = hostOf({
    session: { id: async () => self, cwd: async () => '/work' },
    plugin: { root: '/plugins/orch' },
    env: { get: async (name: string) => ({ HOME: '/tmp/h', CLAUDE_CONFIG_DIR: CONFIG, ITERM_SESSION_ID: `w0t0p0:${OWNER}` })[name] },
    fs: {
      read: async (p: string) => {
        if (setup.hanging?.includes(p)) return new Promise<string>(() => undefined)
        if (setup.unreadable?.includes(p)) throw new Error('EACCES: permission denied')
        const found = files.get(p)
        if (found === undefined) throw new Error('ENOENT')
        return found
      },
      stat: async (p: string) => {
        if (!files.has(p)) throw new Error('ENOENT')
        return { kind: 'file' as const, size: files.get(p)!.length, mtimeMs: DELIVERED_AT }
      },
      list: async (dir: string) => {
        if (setup.unreadable?.includes(dir)) throw new Error('EACCES: permission denied')
        return [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
          .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false }))
      },
      exists: async (p: string) => files.has(p) || (setup.unreadable?.includes(p) ?? false),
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
          if (setup.psSays !== undefined) return { exitCode: 1, stdout: '', stderr: setup.psSays }
          const at = agents.findIndex(a => a.tty.endsWith(`/${argv[2]}`) || a.tty === argv[2])
          return { exitCode: 0, stdout: at >= 0 && agents[at]!.live !== false ? `${900 + at}\n` : '', stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, logged, files }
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

test('a spawn cut over two lines with a backslash is held as the one-line form is', async () => {
  const cut = SPAWN.replace(' --successor', ' \\\n  --successor')
  expect(cut).toContain('\\\n')
  expect(isSuccessorSpawn(cut)).toBe(true)
  expect(isSuccessorSpawn(SPAWN.replace(' spawn ', ' \\\r\n  spawn '))).toBe(true)
  // Two commands, no continuation: no successor's spawn.
  expect(isSuccessorSpawn('bash iterm-agent.sh spawn --dir /w\necho --successor')).toBe(false)
  const { ran, deny } = await call(world().dollar, cut)
  expect({ ran, held: deny?.includes('Agent: belt') }).toEqual({ ran: false, held: true })
})

test('a resume whose prompt names --successor is no succession and is not held', async () => {
  const resume = 'bash /p/iterm-agent.sh spawn --resume 50984a65-435b-4717-b93e-2557f0deccfd --dir "/w" --title "Work: belt" --prompt "Play it: spawn --successor of the throwaway orchestrator is no longer refused. It\\"s the point."'
  expect(isSuccessorSpawn(resume)).toBe(false)
  expect(isSuccessorSpawn(`bash /p/iterm-agent.sh spawn --resume s1 --prompt 'then spawn --successor' --title "Work: belt"`)).toBe(false)
  // The flag itself stays held, whatever its prompt says.
  expect(isSuccessorSpawn('bash /p/iterm-agent.sh spawn --successor --prompt "load the skill, then run takeover"')).toBe(true)
  expect(isSuccessorSpawn('bash /p/iterm-agent.sh spawn --prompt "x" --successor')).toBe(true)
  const { ran, deny } = await call(world().dollar, resume)
  expect({ ran, deny }).toEqual({ ran: true, deny: undefined })
})

const REVIEWED = 'abcdef0123456789abcdef0123456789abcdef01'
const REVIEWER: Agent = { name: 'Agent: review 699 r1', tty: '/dev/ttys024', waiting: 'delivered' }
const LAUNCH = `${DATA}/prompts/launch-Agent--review-699-r1-1795386718957.sh`
const REVIEW_FILES = {
  [LAUNCH]: '#!/bin/sh\ncd /w && export ORCHESTRATOR_BRIEF=/briefs/review.md && exec sh\n',
  '/briefs/review.md': [
    '# app — review: the delivery', '', 'You are the REVIEW agent for this round. You read; you never implement.', '',
    `4. The delivery: pull request 699 (the implementer's report, \`/b/report.md\`), branch \`fix/x\`, head \`${REVIEWED}\`, base \`origin/main\``,
  ].join('\n'),
}
const verdictAt = (head: string, at: string) => ({ id: 1, state: 'open', label: 'a row', agent: 'Agent: belt', review: { head, verdict: { head, result: 'pass', words: 'fine', at } } })

test('a review session stands on no row: the verdict on the head it reviewed judges its delivery', async () => {
  const held = async (rows: object[], files: Record<string, string> = REVIEW_FILES) => (await call(world({ agents: [REVIEWER], rows, files }).dollar)).deny
  expect(await held([verdictAt(REVIEWED, '2026-11-30T17:00:00Z')])).toBeUndefined()
  // A short head on the row is the same commit.
  expect(await held([verdictAt(REVIEWED.slice(0, 7), '2026-11-30T17:00:00Z')])).toBeUndefined()
  // Another head's verdict, an earlier one, or none: held.
  expect(await held([verdictAt('1234567', '2026-11-30T17:00:00Z')])).toContain('Agent: review 699 r1')
  expect(await held([verdictAt(REVIEWED, '2026-11-30T16:00:00Z')])).toContain('Agent: review 699 r1')
  expect(await held([])).toContain('the row it reviewed')
  // An agent with no review brief is judged on its own row alone.
  expect(await held([verdictAt(REVIEWED, '2026-11-30T17:00:00Z')], {})).toContain('Agent: review 699 r1')
})

test('a review session whose brief, launch script or prompts listing is unread, or whose brief is gone, holds nothing, said in the log', async () => {
  const cases: [string, Setup][] = [
    ['/briefs/review.md: EACCES', { files: REVIEW_FILES, unreadable: ['/briefs/review.md'] }],
    [`${LAUNCH}: EACCES`, { files: REVIEW_FILES, unreadable: [LAUNCH] }],
    [`${DATA}/prompts: EACCES`, { files: REVIEW_FILES, unreadable: [`${DATA}/prompts`] }],
    ['/briefs/review.md: not there', { files: { [LAUNCH]: REVIEW_FILES[LAUNCH] } }],
  ]
  for (const [said, setup] of cases) {
    const w = world({ agents: [REVIEWER], rows: [verdictAt(REVIEWED, '2026-11-30T17:00:00Z')], ...setup })
    const { ran, deny } = await call(w.dollar)
    expect({ said, ran, deny }).toEqual({ said, ran: true, deny: undefined })
    expect(w.logged.join('\n')).toContain(`it holds nothing: ${said}`)
  }
})

test('an implementer with no verdict whose launch script is unread holds nothing: it may be a review session', async () => {
  const launch = `${DATA}/prompts/launch-Agent--belt-1795386718957.sh`
  const w = world({ files: { [launch]: REVIEW_FILES[LAUNCH] }, unreadable: [launch] })
  expect((await call(w.dollar)).ran).toBe(true)
  expect(w.logged.join('\n')).toContain(`it holds nothing: ${launch}`)
})

test('a brief unread frees its own delivery alone: the others stay held', async () => {
  const { deny } = await call(world({ agents: [REVIEWER, AGENT], files: REVIEW_FILES, unreadable: ['/briefs/review.md'] }).dollar)
  expect(deny).toContain('Agent: belt')
  expect(deny).not.toContain('Agent: review 699 r1')
})

const JUDGED = [row('Agent: belt', '2026-11-30T17:00:00Z')]

test('a record, an owner file or a registry that is there and unread lets the successor start, said in the log', async () => {
  for (const path of [RECORD, `${RECORD}.owner`, `${DATA}/records/${SELF}`]) {
    const w = world({ rows: JUDGED, unreadable: [path] })
    const { ran, deny } = await call(w.dollar)
    expect({ path, ran, deny }).toEqual({ path, ran: true, deny: undefined })
    expect(w.logged.join('\n')).toContain(path)
  }
})

test('a delivery with no dispatch record to read is judged by nothing: the successor starts, said in the log', async () => {
  const w = world({ files: { [RECORD]: null } })
  expect((await call(w.dollar)).ran).toBe(true)
  expect(w.logged.join('\n')).toContain('no dispatch record could be read')
})

test('an agent state that is there and unread holds nothing and is said in the log', async () => {
  const cases: [string, Setup][] = [
    [`${STORE}/waits/s-agent-0`, { unreadable: [`${STORE}/waits/s-agent-0`] }],
    [`${DATA}/chains/ttys001.jsonl`, { unreadable: [`${DATA}/chains/ttys001.jsonl`] }],
    [`${CONFIG}/sessions/900.json`, { unreadable: [`${CONFIG}/sessions/900.json`] }],
    ['operation not permitted', { psSays: 'ps: operation not permitted' }],
    [`${STORE}/waits/s-agent-0`, { files: { [`${STORE}/waits/s-agent-0`]: '{cut' } }],
  ]
  for (const [said, setup] of cases) {
    const w = world(setup)
    const { ran } = await call(w.dollar)
    expect({ said, ran }).toEqual({ said, ran: true })
    expect(w.logged.join('\n')).toContain(said)
  }
})

test('one agent unread leaves the others\' deliveries held', async () => {
  const agents = [AGENT, { name: 'Agent: second', tty: '/dev/ttys022', waiting: 'delivered' }]
  const w = world({ agents, unreadable: [`${STORE}/waits/s-agent-0`] })
  const { deny } = await call(w.dollar)
  expect(deny).toContain('Agent: second')
  expect(deny).not.toContain('Agent: belt')
  expect(w.logged.join('\n')).toContain(`${STORE}/waits/s-agent-0`)
})

test('a tty with no process, or gone, and an absent file are no unread state: nothing is logged', async () => {
  for (const setup of [{ psSays: '' }, { psSays: 'ps: /dev/ttys021: No such file or directory' }, { agents: [{ ...AGENT, waiting: undefined }] }] as Setup[]) {
    const w = world(setup)
    expect((await call(w.dollar)).ran).toBe(true)
    expect(w.logged).toEqual([])
  }
})

test('a session whose own name is not read in time lets the successor start, said in the log', async () => {
  const w = world({ files: { [`${STORE}/sessions/${SELF}`]: null } })
  const run = w.dollar.process.run
  const dollar = { ...w.dollar, process: { run: async (argv: readonly string[]) => {
    if (argv[0] === 'sh' && String(argv[2]).includes('ppid=')) throw new Error('no process')
    return run(argv)
  } } } as World
  expect((await call(dollar)).ran).toBe(true)
  expect(w.logged.join('\n')).toContain('name was not read')
})

test('a delivery stays held through the agent\'s later turns, until it is answered', async () => {
  const since = '2026-11-30T16:45:11.500Z'
  for (const waiting of [null, 'waiting', 'delivered']) {
    const { deny } = await call(world({ agents: [{ ...AGENT, waiting, unanswered: since }] }).dollar)
    expect(deny).toContain('Agent: belt')
  }
  // Answered, the wait not cleared yet: nothing is held.
  expect((await call(world({ agents: [{ ...AGENT, waiting: 'delivered', unanswered: null }] }).dollar)).ran).toBe(true)
})

test('a verdict is held to the instant of the delivery, not to when its wait file was last written', async () => {
  // The delivery is at 17:00; the file's own time (16:45:11) is another turn's write.
  const agents = [{ ...AGENT, waiting: null, unanswered: '2026-11-30T17:00:00.200Z' }]
  expect((await call(world({ agents, rows: [row('Agent: belt', '2026-11-30T16:59:59Z')] }).dollar)).ran).toBe(false)
  expect((await call(world({ agents, rows: [row('Agent: belt', '2026-11-30T17:00:00Z')] }).dollar)).ran).toBe(true)
})

test('a verdict in a record another orchestration owns judges nothing', async () => {
  const other = '/work/other.jsonl'
  const { deny } = await call(world({ files: {
    [`${DATA}/records/${SELF}`]: `${RECORD}\n${other}\n`,
    [other]: `${JSON.stringify(JUDGED[0])}\n`,
    [`${other}.owner`]: 'Orch: other\n',
  } }).dollar)
  expect(deny).toContain('Agent: belt')
})

test('reads that never answer let the successor start at the bound, said in the log', async () => {
  const w = world({ hanging: [RECORD] })
  let ran = false
  const hook = hooksOn(capture<World>(on => register(on, 20)), 'tool.call')[0]!
  await hook.handler(w.dollar, { tool: 'Bash', tool_use_id: 't1', command: SPAWN } as unknown as Events['tool.call'], async () => { ran = true; return { result: 'done' } })
  expect(ran).toBe(true)
  expect(w.logged.join('\n')).toContain('not read within 20 ms')
})

test('the guard\'s own failure lets the command through, said in the log', async () => {
  const w = world()
  let ran = false
  const net = hooksOn(capture<World>(on => register(on)), 'tool.call')[0]!.net!
  const next = Object.assign(async () => { ran = true; return { result: 'done' } }, { error: { kind: 'timeout', message: 'the hook ran too long' } })
  await net(w.dollar, { tool: 'Bash', tool_use_id: 't1', command: SPAWN } as never, next as never)
  expect(ran).toBe(true)
  expect(w.logged.join('\n')).toContain('the hook ran too long')
})

// The whole module, as the host mounts it: every Bash hook in its order, each handing on to the next.
async function throughModule(dollar: World, command: string): Promise<{ ran: boolean; deny: string | undefined }> {
  const chain = hooksOn(capture<World>(on => registerModule(on)), 'tool.call')
    .filter(hook => hook.matcher === undefined || (hook.matcher as { tool?: string }).tool === 'Bash')
  let ran = false
  const run = async (i: number, e: unknown): Promise<unknown> => {
    const hook = chain[i]
    if (hook === undefined) { ran = true; return { result: '/dev/ttys030' } }
    return hook.handler(dollar, e as Events['tool.call'], async (x: unknown) => run(i + 1, x))
  }
  const out = await run(0, { tool: 'Bash', tool_use_id: 't1', command })
  return { ran, deny: (out as { deny?: string }).deny }
}

test('the module mounts the guard: the successor is refused there, and no hand-over is taken from the refusal', async () => {
  const held = await throughModule(world({ self: 's-orch-held' }).dollar, SPAWN)
  expect({ ran: held.ran, named: held.deny?.includes('Agent: belt') }).toEqual({ ran: false, named: true })
  expect(DECLARATIONS.handedOver('s-orch-held')).toBe(false)
  // The same chain, nothing waiting: the spawn runs and the guards take the hand-over.
  const free = await throughModule(world({ self: 's-orch-free', rows: JUDGED }).dollar, SPAWN)
  expect(free).toEqual({ ran: true, deny: undefined })
  expect(DECLARATIONS.handedOver('s-orch-free')).toBe(true)
})

test('the unanswered delivery of a worker closed on it still holds the successor', async () => {
  const { deny } = await call(world({ agents: [], files: { [`${STORE}/closed-delivered/s-gone`]: JSON.stringify(GONE) } }).dollar)
  expect(deny).toContain('Agent: gone')
})

const GONE = { session: 's-gone', agent: 'Agent: gone', orchestration: 'Orch: belt', unanswered: '2026-11-30T17:00:00.000Z', head: 'b'.repeat(40), at: '2026-11-30T17:00:10.000Z' }
const MARKED = (mark: object = {}) => ({ [`${STORE}/closed-delivered/s-gone`]: JSON.stringify({ ...GONE, ...mark }) })
// The machine's pull request file, read at `at`, holding one pull request at a head.
const prFile = (state: string, sha: string, at = '2026-11-30T18:00:00.000Z', unread: string[] = [], labels: string[] = []) => ({ [`${DATA}/prs.json`]: JSON.stringify({ v: 1, at, tried: at, viewer: 'me', repos: ['acme/app'], unread,
  prs: [{ repo: 'acme/app', pr: 7, state, draft: false, head: 'b7', sha, author: 'me', createdAt: null, labels, mergeable: null, fork: null }] }) })

test('a delivery of a closed worker that is answered, another orchestration\'s, or of a session running again holds nothing', async () => {
  for (const mark of [{ unanswered: null }, { orchestration: 'Orch: other' }]) {
    expect([mark, (await call(world({ agents: [], files: MARKED(mark) }).dollar)).ran]).toEqual([mark, true])
  }
  const running = [{ ...AGENT, waiting: 'delivered', unanswered: null }]
  expect((await call(world({ agents: running, files: MARKED({ session: 's-agent-0' }) }).dollar)).ran).toBe(true)
})

test('the hold of a closed worker ends with a verdict on its head, or once its pull request stands open at that head no longer', async () => {
  const held = async (files: Record<string, string>, rows: object[] = []) => !(await call(world({ agents: [], rows, files: { ...MARKED(), ...files } }).dollar)).ran
  expect(await held(prFile('OPEN', GONE.head))).toBe(true)
  // Read before the delivery, the file says nothing of what came since.
  expect(await held(prFile('OPEN', 'c'.repeat(40), '2026-11-30T16:00:00.000Z'))).toBe(true)
  expect(await held(prFile('MERGED', GONE.head))).toBe(false)
  expect(await held(prFile('OPEN', 'c'.repeat(40)))).toBe(false)
  // Its row renamed to a fresh worker: the verdict on the head counts all the same.
  const verdict = { id: 1, state: 'open', label: 'a row', agent: 'Agent: fresh', review: { verdict: { head: GONE.head.slice(0, 7), result: 'fail', words: 'x', at: '2026-11-30T18:00:00Z' } } }
  expect(await held(prFile('OPEN', GONE.head), [verdict])).toBe(false)
})

// In the light lane no verdict is ever due: the gate's Ready is what judges the delivery.
test('the hold of a closed worker ends once its pull request is Ready at the head delivered', async () => {
  const held = async (labels: string[]) => !(await call(world({ agents: [], files: { ...MARKED(), ...prFile('OPEN', GONE.head, undefined, [], labels) } }).dollar)).ran
  expect(await held(['Not Ready'])).toBe(true)
  expect(await held(['Ready'])).toBe(false)
})

// A delivery with no pull request of its own, from a checkout at an open one's head: no verdict is ever recorded for it.
test('a closed worker\'s delivery ends once its row is closed since, its head still an open pull request\'s', async () => {
  const held = async (closed: string, agent = GONE.agent) => !(await call(world({ agents: [], rows: [{ id: 45, state: 'closed', label: 'a row', agent, closed }], files: { ...MARKED(), ...prFile('OPEN', GONE.head) } }).dollar)).ran
  expect(await held('2026-11-30T17:00:00Z')).toBe(false)
  // A row closed before the delivery, or another agent's, judges nothing of it.
  expect(await held('2026-11-30T16:59:59Z')).toBe(true)
  expect(await held('2026-11-30T18:00:00Z', 'Agent: gone actions')).toBe(true)
})

test('a closed worker\'s head is judged by its own pull request: another repository unread holds it only when the head is in none the file reads', async () => {
  const held = async (files: Record<string, string>) => !(await call(world({ agents: [], files: { ...MARKED(), ...files } }).dollar)).ran
  const lost = ['ghost/trial']
  // The head's pull request is merged, moved on: held no more, whatever repository is unreadable.
  expect(await held(prFile('MERGED', GONE.head, undefined, lost))).toBe(false)
  expect(await held(prFile('CLOSED', GONE.head, undefined, lost))).toBe(false)
  expect(await held(prFile('OPEN', GONE.head, undefined, lost))).toBe(true)
  // No pull request at the head in the file: it may be in the repository unread, which holds it; none unread, it holds nothing.
  expect(await held(prFile('OPEN', 'c'.repeat(40), undefined, lost))).toBe(true)
  expect(await held(prFile('OPEN', 'c'.repeat(40)))).toBe(false)
})

// Whether the successor starts with the gate's record alone, no verdict on any row. The fake lists files only: here
// the records' directories too.
async function recorded(at: string, session: string = SELF): Promise<boolean> {
  const record = { v: 1, repo: 'acme/app', pr: 7, head: GONE.head, kind: 'review', result: 'pass', producer: 'orchestrator', detail: 'clean', session, at }
  const w = world({ agents: [], files: { ...MARKED(), [`${CONFIG}/pr-records/acme/app/${GONE.head}/review.json`]: JSON.stringify(record) } })
  const list = w.dollar.fs.list
  const under = (dir: string) => [...w.files.keys()].filter(p => p.startsWith(`${dir}/`)).map(p => p.slice(dir.length + 1).split('/')[0]!)
  const fs = { ...w.dollar.fs, list: async (dir: string) => dir.startsWith(`${CONFIG}/pr-records`) ? [...new Set(under(dir))].map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) : list(dir) }
  return (await call({ ...w.dollar, fs } as World)).ran
}

test('a closed delivery ends on a review the gate recorded at its head, its row refused, or on a head moved since the file\'s last reading', async () => {
  expect(await recorded('2026-11-30T17:05:00Z')).toBe(true)
  // A record older than the delivery is an earlier reading's.
  expect(await recorded('2026-11-30T16:00:00Z')).toBe(false)

  // The file was read after the delivery, then the head moved: the forge is read again.
  const w = world({ agents: [], files: { ...MARKED(), ...prFile('OPEN', GONE.head), [`${DATA}/prs.wanted`]: `acme/app ${new Date().toISOString()}\n` } })
  const run = w.dollar.process.run
  const dollar = {
    ...w.dollar,
    fs: { ...w.dollar.fs, write: async (p: string, text: string) => { w.files.set(p, text) } },
    process: { run: async (argv: readonly string[]) => {
      if (argv[0] === 'mv') w.files.set(String(argv[3]), w.files.get(String(argv[2]))!)
      return prQueryRun(argv, () => JSON.stringify([{ number: 7, sha: 'c'.repeat(40) }])) ?? run(argv)
    } },
  } as unknown as World
  expect((await call(dollar)).ran).toBe(true)
})

// A review session records its verdict before the turn that delivers it ends: the record is older than the delivery.
test('a closed session\'s own review record at its head ends the hold, whatever its instant', async () => {
  expect(await recorded('2026-11-30T16:59:00Z', GONE.session)).toBe(true)
  expect(await recorded('2026-11-30T16:59:00Z', 's-earlier-round')).toBe(false)
})

// A rotation puts its successor's name on the row; the sessions whose cost the row counted stay listed.
test('a closed row judges the delivery of a session it lists, though a rotation renamed its agent', async () => {
  const held = async (sessions: string[], closed = '2026-11-30T18:00:00Z') => !(await call(world({ agents: [], rows: [{ id: 45, state: 'closed', label: 'a row', agent: 'Agent: fresh', sessions, closed }], files: { ...MARKED(), ...prFile('OPEN', GONE.head) } }).dollar)).ran
  expect(await held([GONE.session, 's-fresh'])).toBe(false)
  expect(await held(['s-fresh'])).toBe(true)
  // Closed before the delivery, the row judges nothing of it.
  expect(await held([GONE.session], '2026-11-30T16:59:59Z')).toBe(true)
})

// A failed refresh keeps the instant and the pull requests of the last good reading.
test('a file whose last refresh failed is judged on the reading it keeps, one never read holds', async () => {
  const held = async (files: Record<string, string>) => !(await call(world({ agents: [], files: { ...MARKED(), ...files } }).dollar)).ran
  const failed = (file: Record<string, string>, mark: object = {}) => ({ [`${DATA}/prs.json`]: JSON.stringify({ ...JSON.parse(file[`${DATA}/prs.json`]!), error: 'posix_spawn \'gh\'', ...mark }) })
  expect(await held(failed(prFile('MERGED', GONE.head)))).toBe(false)
  expect(await held(failed(prFile('OPEN', 'c'.repeat(40))))).toBe(false)
  expect(await held(failed(prFile('OPEN', GONE.head)))).toBe(true)
  // Never read whole.
  expect(await held(failed(prFile('MERGED', GONE.head), { at: null, prs: [] }))).toBe(true)
})

test('a refusal on a worker that no longer exists says so and what ends it, never a message nor a verdict written by hand', async () => {
  const { deny } = await call(world({ agents: [], files: MARKED() }).dollar)
  for (const said of ['Agent: gone', 'no longer exists', 'brief.sh rotation', 'review verdict', 'new head']) expect(deny).toContain(said)
  for (const unsaid of ['record the verdict', 'SendMessage on what it delivered', 'dispatch-record']) expect(deny).not.toContain(unsaid)
  // A push just made may not be in the file yet: the line says when to try again.
  expect(deny).toContain('A new head is seen once the machine\'s pull request file is a minute old: if the refusal came right after the push, spawn again a minute later.')
})
