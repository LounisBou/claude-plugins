// hooks/tests/resting.test.ts
// The launched sessions that are not working, over a faked $: the store's rows, wait files, chains and host records of
// one orchestrator's tick, and what it closes, tells itself and tells the operator.
import { expect, test } from 'claude-code/testing'
import { RESTING_TICK_MS, register as registerResting, restingTick } from '../resting.ts'
import { deliveredPass, HOLD_MS, register as registerDelivered } from '../delivered.ts'
import { IDLE_MS } from '../auditor-causes.ts'
import { HANDED_MS } from '../ledger.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const HOME = '/tmp/resting-home'
const DATA = `${HOME}/.claude/claude-orchestrator`
const SESSIONS = `${HOME}/.claude/sessions`
const NOW = Date.parse('2026-12-02T11:00:00Z')
const LONG_AGO = NOW - 12 * 3600_000

type One = { id: string; pid: string; tty: string; name: string; status: string; since?: number; wait?: object; role?: string }

// This orchestrator, its own agent on its chain, an orchestrator elsewhere with its own, then sessions no chain names.
const SESSIONS_HELD: readonly One[] = [
  { id: 's-me', pid: '501', tty: 'ttys001', name: 'Orch: billing', status: 'idle', role: 'orchestrator' },
  { id: 's-mine', pid: '502', tty: 'ttys002', name: 'Work: mine', status: 'shell', wait: { waiting: 'waiting', blocks: 'the merge' } },
  { id: 's-other', pid: '503', tty: 'ttys003', name: 'Orch: payments', status: 'busy', role: 'orchestrator' },
  { id: 's-theirs', pid: '504', tty: 'ttys004', name: 'Work: theirs', status: 'idle' },
  // The case that stayed open 12 hours: no pull request, no row, no chain, a last turn with no status line.
  { id: 's-lost', pid: '505', tty: 'ttys005', name: 'Agent: lost', status: 'idle' },
  { id: 's-done', pid: '506', tty: 'ttys006', name: 'Work: done', status: 'idle', wait: { waiting: 'delivered', blocks: 'delivered' } },
  { id: 's-asked', pid: '507', tty: 'ttys007', name: 'Work: asked', status: 'idle', wait: { waiting: 'operator', blocks: 'his word' } },
  { id: 's-dated', pid: '508', tty: 'ttys008', name: 'Work: dated', status: 'idle', wait: { waiting: 'waiting', blocks: 'until 2026-12-03T08:00:00Z' } },
  { id: 's-busy', pid: '509', tty: 'ttys009', name: 'Work: busy', status: 'busy' },
  { id: 's-fresh', pid: '510', tty: 'ttys010', name: 'Work: fresh', status: 'idle', since: NOW - IDLE_MS + 1000 },
  { id: 's-kept', pid: '511', tty: 'ttys011', name: 'Work: resident', status: 'idle' },
  { id: 's-bounded', pid: '512', tty: 'ttys012', name: 'Work: bounded', status: 'idle', wait: { waiting: 'blocked', blocks: 'the rebase — wakes: your reply — until 2026-12-03T08:00:00Z' } },
]

// `delivered`: sessions whose last turn ended on done besides; `shell`: sessions whose host keeps a background shell.
function world(options: { delivered?: readonly string[]; shell?: readonly string[] } = {}) {
  const chain = (tty: string, extra: object = {}) => `${JSON.stringify({ tab_id: 't', tty: `/dev/${tty}`, owner: 'w1', ...extra })}\n`
  const files = new Map<string, string>([
    [`${DATA}/chains/ttys001.jsonl`, chain('ttys002')],
    [`${DATA}/chains/ttys003.jsonl`, chain('ttys004')],
    [`${DATA}/chains/ttys099.jsonl`, chain('ttys011', { resident: true })],
  ])
  for (const one of SESSIONS_HELD) {
    files.set(`${DATA}/store/sessions/${one.id}`, JSON.stringify({ role: one.role ?? 'worker', name: one.name, repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString(), pid: one.pid, tty: `/dev/${one.tty}` }))
    files.set(`${SESSIONS}/${one.pid}.json`, JSON.stringify({ sessionId: one.id, name: one.name, status: one.status, statusUpdatedAt: one.since ?? LONG_AGO, cwd: '/w/clone' }))
    if (one.wait !== undefined) files.set(`${DATA}/store/waits/${one.id}`, JSON.stringify({ name: one.name, pid: one.pid, ...one.wait }))
  }
  for (const id of options.delivered ?? []) files.set(`${DATA}/store/waits/${id}`, JSON.stringify({ name: id, pid: null, waiting: 'delivered', blocks: 'delivered' }))
  for (const one of SESSIONS_HELD) {
    if (options.shell?.includes(one.id)) files.set(`${SESSIONS}/${one.pid}.json`, JSON.stringify({ sessionId: one.id, name: one.name, status: 'shell', statusUpdatedAt: LONG_AGO, cwd: '/w/clone' }))
  }
  // When a file was last written: long ago, unless a case says otherwise.
  const written = new Map<string, number>()
  // What a case makes fail: a path whose listing or reading throws, and a submit that throws.
  const broken = { path: '', submit: false }
  const prompts: string[] = []
  const closes: string[][] = []
  const pushes: string[] = []
  const dropped = { next: false }
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => (key === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's-me' },
    clock: { sleep: async () => undefined, after: () => ({ cancel: () => undefined }) },
    ui: { toast: () => undefined },
    tool: { call: async (input: Record<string, unknown>) => { pushes.push(String(input['message'])); return {} } },
    prompt: { submit: async ({ text }: { text: string }) => { if (broken.submit) throw new Error('no host'); prompts.push(text); return dropped.next ? { drop: 'busy' } : undefined } },
    fs: {
      read: async (p: string) => { if (p === broken.path) throw new Error('EIO'); if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: files.get(p)!.length, mtimeMs: NOW } },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => dir === broken.path ? Promise.reject(new Error('EIO')) : [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file' as const, size: 1, isLink: false, mtimeMs: written.get(`${dir}/${p.slice(dir.length + 1)}`) ?? LONG_AGO })),
    },
    process: {
      run: async (argv: readonly string[]) => {
        const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
        if (logLineOf(argv) !== null) return ok()
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        if (argv[0] === 'ps' && argv[1] === '-A') return ok(SESSIONS_HELD.map(one => `${one.pid} S+ ${one.tty}`).join('\n'))
        if (argv[0] === 'git') return ok(argv[1] === 'rev-list' ? '0\n' : '')
        if (argv[0] === 'bash' && argv[2] === 'close') closes.push([...argv])
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!) }
        if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return ok()
      },
    },
  })
  const closed = () => closes.map(argv => argv[4])
  return { dollar, files, prompts, closes, closed, pushes, dropped, broken, written }
}

test('a launched session not working is closed once done, else told once to its orchestrator or the operator with the close command', async () => {
  const { dollar, prompts, closes, pushes, dropped } = world()
  dropped.next = true
  await expect(restingTick(dollar, NOW)).rejects.toThrow('dropped')
  expect(pushes).toEqual([])
  dropped.next = false
  expect(await restingTick(dollar, NOW)).toBe(RESTING_TICK_MS)
  // The orphan done and clean is closed by the module, with no line.
  expect(closes.map(argv => argv.slice(3))).toEqual([['--tty', '/dev/ttys006', '--expect-title', 'Work: done']])
  const told = prompts.at(-1)!.split('\n')
  expect(told).toHaveLength(2)
  expect(told.find(line => line.includes('Work: mine'))).toContain('send it its next step')
  const lost = told.find(line => line.includes('Agent: lost'))!
  for (const part of ['720 min', 'tell the operator', 'close --tty /dev/ttys005 --expect-title "Agent: lost"']) expect(lost).toContain(part)
  expect(pushes).toHaveLength(1)
  expect(pushes[0]).toContain('Agent: lost')
  // Once a rest: nothing more of the same one.
  await restingTick(dollar, NOW + 500)
  expect(prompts).toHaveLength(2)
  expect(pushes).toHaveLength(1)
  // And an orchestrator arms the reading at its turn's end.
  const armed: number[] = []
  dollar.clock.after = (ms: number) => { armed.push(ms); return { cancel: () => undefined } }
  await hooksOn(capture<World>(registerResting), 'turn.complete').at(-1)!.handler(dollar, {}, async () => undefined)
  expect(armed).toEqual([RESTING_TICK_MS])
})

test('a reading that cannot be made whole closes and tells nothing', async () => {
  const { dollar, files, prompts, closed, broken } = world({ delivered: ['s-mine', 's-theirs', 's-kept'] })
  for (const path of [`${DATA}/chains`, `${DATA}/chains/ttys003.jsonl`, `${DATA}/chains/ttys099.jsonl`, `${DATA}/store/sessions/s-other`]) {
    broken.path = path
    await expect(restingTick(dollar, NOW)).rejects.toThrow('nothing judged')
  }
  broken.path = ''
  const chain = files.get(`${DATA}/chains/ttys099.jsonl`)!
  files.set(`${DATA}/chains/ttys099.jsonl`, '{ torn')
  await expect(restingTick(dollar, NOW)).rejects.toThrow('is no chain')
  expect(closed()).toEqual([])
  expect(prompts).toEqual([])
  files.set(`${DATA}/chains/ttys099.jsonl`, chain)
  await restingTick(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys006'])
})

test('a reading that throws after its claims tells them at the next one', async () => {
  const { dollar, prompts, broken } = world()
  broken.submit = true
  await expect(restingTick(dollar, NOW)).rejects.toThrow('no host')
  broken.submit = false
  await restingTick(dollar, NOW)
  for (const part of ['Work: mine', 'Agent: lost']) expect(prompts.at(-1)).toContain(part)
})

test('a session told to its orchestrator is closed once that orchestrator is gone', async () => {
  const { dollar, files, closed } = world({ delivered: ['s-mine'] })
  await restingTick(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys006'])
  files.delete(`${DATA}/store/sessions/s-me`)
  await restingTick(dollar, NOW + 500)
  expect(closed()).toContain('/dev/ttys002')
})

test('a delivered session whose host keeps a background shell is closed', async () => {
  const { dollar, closed } = world({ shell: ['s-done'] })
  await restingTick(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys006'])
})

test('a session whose chain was just handed to a successor with no row yet is held, nothing of it judged', async () => {
  const { dollar, files, prompts, closed, written } = world({ delivered: ['s-mine'] })
  written.set(`${DATA}/chains/ttys050.jsonl`, NOW)
  files.set(`${DATA}/chains/ttys050.jsonl`, files.get(`${DATA}/chains/ttys001.jsonl`)!)
  files.delete(`${DATA}/chains/ttys001.jsonl`)
  await restingTick(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys006'])
  expect(prompts.join('\n')).not.toContain('Work: mine')
  expect(files.has(`${DATA}/store/rested/s-mine`)).toBe(false)
  // Past the bound with still no row, nobody holds it.
  await restingTick(dollar, NOW + HANDED_MS)
  expect(closed()).toContain('/dev/ttys002')
})

test('a recorded delivery is closed at once, its orchestrator told how to resume it', async () => {
  const { dollar, files, prompts, closed } = world()
  files.set(`${DATA}/store/waits/s-mine`, JSON.stringify({ name: 'Work: mine', pid: '502', waiting: 'delivered', blocks: 'delivered', delivered_head: 'a'.repeat(40) }))
  // It has rested no time at all.
  files.set(`${SESSIONS}/502.json`, JSON.stringify({ sessionId: 's-mine', name: 'Work: mine', status: 'idle', statusUpdatedAt: NOW, cwd: '/w/clone' }))
  await deliveredPass(dollar, NOW)
  expect(closed()).toEqual(['/dev/ttys002'])
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('spawn --resume s-mine --dir "/w/clone" --title "Work: mine"')
  expect(files.has(`${DATA}/store/closed-delivered/s-mine`)).toBe(true)
})

test('deliveries waiting together reach their orchestrator in one prompt, kept in the store until it is taken', async () => {
  const { dollar, prompts, broken } = world()
  const timers: number[] = []
  dollar.clock.after = (ms: number) => { timers.push(ms); return { cancel: () => undefined } }
  const receive = hooksOn(capture<World>(registerDelivered), 'session.receive')[0]!.handler
  for (const name of ['Work: mine', 'Work: theirs']) {
    const text = `<cross-session-message from="uds:/tmp/s.sock" from-name="${name}">\n[module] ${name} reports its delivery; verify on the artifact\nreply with SendMessage to: ${name}\n</cross-session-message>`
    expect(await receive(dollar, { origin: { kind: 'peer' }, text }, async () => 'passed')).toHaveProperty('consumed')
  }
  expect(timers).toEqual([HOLD_MS])
  expect(prompts).toEqual([])
  // A prompt not taken loses nothing: the lines are read in the store, with no memory of the module.
  broken.submit = true
  await expect(deliveredPass(dollar, NOW)).rejects.toThrow('no host')
  broken.submit = false
  await deliveredPass(dollar, NOW)
  await deliveredPass(dollar, NOW)
  expect(prompts).toHaveLength(1)
  for (const name of ['Work: mine', 'Work: theirs']) expect(prompts[0]).toContain(`${name} reports its delivery`)
})
