// hooks/tests/mem-watch.test.ts
// The memory watch's reading over a faked $: the machine's figures as each case sets them, the push the host sends or
// not, and the line the session takes now, later or never.
import { expect, test } from 'claude-code/testing'
import { MEM_TICK_MS, memTick, NOTHING_TOLD, type Memory } from '../mem-watch-tick.ts'
import { lockRun, logLineOf } from './fakes.ts'
import { hostOf } from '../../core/capture.ts'

const GIB = 1024 ** 3
const NOW = Date.parse('2026-12-03T15:00:00Z')

function world() {
  const files = new Map<string, string>([['/cfg/sessions/70.json', JSON.stringify({ name: 'Orch: Acme' })]])
  // What the machine reads now, and what the host does with a push and a prompt.
  const machine = { level: 1, swapGib: 0 }
  const host = { pushSent: true, submit: 'take' as 'take' | 'drop' | 'hang' | 'late', late: [] as ((answer: unknown) => void)[] }
  const pushes: string[] = []
  const prompts: string[] = []
  const logs: string[] = []
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => ({ HOME: '/home', CLAUDE_CONFIG_DIR: '/cfg', ORCHESTRATOR_MODULE_DIR: '/mod' } as Record<string, string>)[key] },
    session: { id: async () => 's-me' },
    clock: { sleep: async () => undefined, after: () => ({ cancel: () => undefined }) },
    tool: {
      call: async (input: Record<string, unknown>) => {
        pushes.push(String(input['message']))
        return { result: host.pushSent ? { pushSent: true } : { pushSent: false, disabledReason: 'user_present' } }
      },
    },
    prompt: {
      submit: ({ text }: { text: string }) => {
        prompts.push(text)
        if (host.submit === 'late') return new Promise(resolve => { host.late.push(resolve) })
        return host.submit === 'hang' ? new Promise(() => undefined) : Promise.resolve(host.submit === 'drop' ? { drop: 'busy' } : undefined)
      },
    },
    fs: {
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
      write: async (p: string, text: string) => { files.set(p, text) },
      stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { kind: 'file' as const, size: 1, mtimeMs: NOW } },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
        const log = logLineOf(argv)
        if (log !== null) { logs.push(log); return ok() }
        const lock = lockRun(argv, files)
        if (lock !== null) return lock
        if (argv[0] === 'hostname') return ok('box\n')
        if (argv[0] === 'sysctl') return ok(`${machine.level}\ntotal = 20480,00M  used = ${(machine.swapGib * 1024).toFixed(2)}M  free = 0,00M\n${24 * GIB}\n`)
        // The kernel's name under `ucomm`; under any other column, the title a process gave itself, its arguments in it.
        if (argv[0] === 'ps') {
          return ok(String(argv[2]).endsWith('ucomm=') ? '  90     1 1048576 node\n  80    70 2097152 node\n  70     1  204800 hostcli\n'
            : '  90     1 1048576 npm exec --token=FAKESECRET tool\n  80    70 2097152 /usr/local/bin/node\n  70     1  204800 /opt/bin/hostcli\n')
        }
        if (argv[0] === 'top') return ok('PID    MEM\n90     3072M\n')
        if (argv[0] === 'lsof') return ok(`p90\nn/work/${'deep/'.repeat(30)}checkout-a\n`)
        if (argv[0] === 'mv') { files.set(argv[3]!, files.get(argv[2]!)!); files.delete(argv[2]!) }
        if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
        return ok()
      },
    },
  })
  const memory: Memory = { armed: null, told: NOTHING_TOLD, before: null, lines: 0 }
  // `n` readings a minute apart from `from`, each with the figures `at` gives.
  const readings = async (n: number, from: number, at: (i: number) => { level: number; swapGib: number } = () => machine) => {
    for (let i = 0; i < n; i++) {
      Object.assign(machine, at(i))
      await memTick(dollar, memory, from + i * MEM_TICK_MS)
    }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 5))
  return { dollar, files, machine, host, pushes, prompts, logs, memory, readings, settle }
}

test('the push goes out while the session is in a turn: the line waits on the host, the reading does not', async () => {
  const { host, pushes, prompts, readings } = world()
  await readings(2, NOW, () => ({ level: 1, swapGib: 9 }))
  const before = pushes.length
  host.submit = 'hang'
  const done = readings(1, NOW + 2 * MEM_TICK_MS, () => ({ level: 4, swapGib: 9 })).then(() => 'read')
  expect(await Promise.race([done, new Promise(resolve => setTimeout(() => resolve('waiting on the prompt'), 500))])).toBe('read')
  expect(pushes.length).toBe(before + 1)
  expect(prompts.at(-1)).toContain('memory critical')
})

test('a push the host did not send and a line it dropped are tried again at the next reading', async () => {
  const { host, pushes, prompts, logs, readings, settle } = world()
  await readings(2, NOW, () => ({ level: 1, swapGib: 9 }))
  host.pushSent = false
  host.submit = 'drop'
  await readings(1, NOW + 2 * MEM_TICK_MS, () => ({ level: 4, swapGib: 9 }))
  await settle()
  const [pushed, told] = [pushes.length, prompts.length]
  host.pushSent = true
  host.submit = 'take'
  await readings(1, NOW + 3 * MEM_TICK_MS)
  await settle()
  expect([pushes.length, prompts.length]).toEqual([pushed + 1, told + 1])
  expect(logs.some(line => line.includes('no push, tried again at the next reading: user_present'))).toBe(true)
  // Sent and taken: not again within the half hour.
  await readings(3, NOW + 4 * MEM_TICK_MS)
  expect([pushes.length, prompts.length]).toEqual([pushed + 1, told + 1])
})

test('the first reading over a limit is said at once, a critical level that comes and goes included', async () => {
  const { pushes, prompts, readings } = world()
  await readings(6, NOW, i => ({ level: i % 2 === 0 ? 4 : 1, swapGib: 0 }))
  expect(pushes).toHaveLength(1)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('box: memory critical, spawns, resumes and rotations refused')
})

test('a swap hovering at its limit is said once, and calm again only once it held three readings', async () => {
  const { pushes, prompts, readings } = world()
  // 8 GiB is the alert on 24 GiB: two readings over, two under, for twenty minutes.
  await readings(20, NOW, i => ({ level: 1, swapGib: Math.floor(i / 2) % 2 === 0 ? 8.5 : 7.5 }))
  expect([pushes.length, prompts.length]).toEqual([1, 1])
  await readings(3, NOW + 20 * MEM_TICK_MS, () => ({ level: 1, swapGib: 2 }))
  expect([pushes.length, prompts.length]).toEqual([2, 2])
  expect(prompts[1]).toContain('memory calm again')
})

test('the push names the machine, the figure against its limit and the two biggest by owner, whole, within 200 characters', async () => {
  const { pushes, prompts, readings } = world()
  await readings(1, NOW, () => ({ level: 1, swapGib: 13 }))
  expect(pushes[0]).toBe('box: memory critical, spawns, resumes and rotations refused, swap 13.0 GiB ≥ 12.0 GiB. Biggest: …/checkout-a 3.0 GiB, « Orch: Acme » 2.0 GiB')
  expect(pushes[0]!.length).toBeLessThanOrEqual(200)
  // The session's line names each by its executable, never an argument.
  expect(prompts[0]).toContain('biggest: 90 node 3.0 GiB, no session, in /work/')
  expect(prompts[0]).toContain('80 node 2.0 GiB, session « Orch: Acme »')
})

test('back to critical after calm again is said at once, whatever was said within the half hour', async () => {
  const { pushes, prompts, readings } = world()
  await readings(1, NOW, () => ({ level: 4, swapGib: 0 }))
  await readings(3, NOW + MEM_TICK_MS, () => ({ level: 1, swapGib: 0 }))
  await readings(1, NOW + 4 * MEM_TICK_MS, () => ({ level: 4, swapGib: 0 }))
  expect([pushes.length, prompts.length]).toEqual([3, 3])
  expect(prompts.at(-1)).toContain('memory critical')
  expect(pushes.at(-1)).toContain('memory critical')
})

test('a fall is said only once three readings of the same lower state held', async () => {
  const { prompts, readings } = world()
  await readings(1, NOW, () => ({ level: 4, swapGib: 0 }))
  await readings(3, NOW + MEM_TICK_MS, i => ({ level: 1, swapGib: i === 1 ? 0 : 9 }))
  expect(prompts).toHaveLength(1)
})

test('a line the host drops long after it was submitted is said again at the next reading', async () => {
  const { host, prompts, logs, readings, settle } = world()
  host.submit = 'late'
  await readings(3, NOW, () => ({ level: 4, swapGib: 0 }))
  expect(prompts).toHaveLength(1)
  host.late[0]!({ drop: 'busy' })
  await settle()
  host.submit = 'take'
  await readings(1, NOW + 3 * MEM_TICK_MS)
  expect(prompts).toHaveLength(2)
  expect(logs.some(line => line.includes('line not submitted, said again at the next reading: the host dropped it: busy'))).toBe(true)
})

test('a refusal push holds in 200 characters, its prefix counted, and never carries an argument', async () => {
  const { files, pushes, prompts, readings } = world()
  files.set('/cfg/sessions/70.json', JSON.stringify({ name: `Orch: ${'a long orchestration name '.repeat(2).trim()}` }))
  files.set('/mod/mem-watch-refused', `${new Date(NOW).toISOString()} spawn: refused: memory on box\n`)
  await readings(1, NOW, () => ({ level: 1, swapGib: 13 }))
  expect(pushes[0]!.startsWith('spawn refused, box: memory critical')).toBe(true)
  expect(pushes[0]!.length).toBeLessThanOrEqual(200)
  for (const text of [...pushes, ...prompts]) expect(text).not.toContain('FAKESECRET')
  expect(prompts[0]).toContain('90 node 3.0 GiB')
})

test('a refusal push the host never sends is tried again no longer once memory is calm', async () => {
  const { host, files, pushes, readings } = world()
  host.pushSent = false
  files.set('/mod/mem-watch-refused', `${new Date(NOW).toISOString()} spawn: refused: memory on box\n`)
  await readings(2, NOW, () => ({ level: 4, swapGib: 0 }))
  const tried = pushes.length
  await readings(40, NOW + 2 * MEM_TICK_MS, () => ({ level: 1, swapGib: 0 }))
  expect(pushes.length - tried).toBeLessThanOrEqual(1)
  expect(pushes.slice(tried).every(text => !text.startsWith('spawn refused'))).toBe(true)
})

test('a calm again the host does not send is not tried again', async () => {
  const { host, pushes, readings } = world()
  await readings(1, NOW, () => ({ level: 4, swapGib: 0 }))
  host.pushSent = false
  await readings(40, NOW + MEM_TICK_MS, () => ({ level: 1, swapGib: 0 }))
  expect(pushes).toHaveLength(2)
  expect(pushes[1]).toContain('memory calm again')
})
