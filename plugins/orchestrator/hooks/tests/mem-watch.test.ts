// hooks/tests/mem-watch.test.ts
// The memory watch's reading over a faked $: the machine's figures as each case sets them, the push the host sends or
// not, the line the session takes now, later or never, and the processes a case lists, with what a signal does to each.
import { expect, test } from 'claude-code/testing'
import { MEM_TICK_MS, memTick, NOTHING_TOLD, register, type Memory } from '../mem-watch-tick.ts'
import { lockRun, logLineOf } from './fakes.ts'
import { hostOf } from '../../core/capture.ts'

const GIB = 1024 ** 3
const NOW = Date.parse('2026-12-03T15:00:00Z')

// A listed process: its size, its age in seconds (ten minutes when absent), its directory (unread when absent), and
// what it does of a signal: `gone` is listed but ended before any signal reaches it, `deaf` outlives TERM, or KILL too.
// Its executable is `node` when absent; `args` is its command line, read of one process at a time. `mib` is what it
// holds, compressed and swapped included; `resident` what `ps` reads of it when that is less, and `unranked` leaves it
// out of top's list.
type Listed = { pid: number; ppid: number; mib: number; resident?: number; unranked?: boolean; secs?: number; cwd?: string; exe?: string; args?: string; gone?: boolean; deaf?: 'TERM' | 'KILL' }

// An age as `etime` writes it: « [[dd-]hh:]mm:ss ».
const etimeOf = (secs: number): string => {
  const two = (n: number) => String(n).padStart(2, '0')
  const [d, h, m, s] = [Math.floor(secs / 86_400), Math.floor(secs / 3_600) % 24, Math.floor(secs / 60) % 60, secs % 60]
  return `${d > 0 ? `${d}-` : ''}${d > 0 || h > 0 ? `${two(h)}:` : ''}${two(m)}:${two(s)}`
}

function world() {
  // The processes a case lists (the three below when it lists none), the transcripts directories the host keeps, the
  // signals sent, and the pid a child of the module reads as its parent's.
  const table = { procs: null as Listed[] | null, kept: new Set<string>(['/cfg/projects/-h-dev-app']), signals: [] as string[], self: '70', listed: true, top: true }
  const files = new Map<string, string>([['/cfg/sessions/70.json', JSON.stringify({ name: 'Orch: Acme' })]])
  // What the machine reads now, and what the host does with a push and a prompt.
  const machine = { level: 1, swapGib: 0 }
  const host = { pushSent: true, submit: 'take' as 'take' | 'drop' | 'hang' | 'late', late: [] as ((answer: unknown) => void)[] }
  const pushes: string[] = []
  const prompts: string[] = []
  const logs: string[] = []
  const dollar = hostOf({
    plugin: { root: '/plugins/orch' },
    env: { get: async (key: string) => ({ HOME: '/h', CLAUDE_CONFIG_DIR: '/cfg', ORCHESTRATOR_MODULE_DIR: '/mod' } as Record<string, string>)[key] },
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
        if (argv[0] === 'sh' && argv[2] === 'echo $PPID') return ok(`${table.self}\n`)
        if (argv[0] === 'ls') {
          const under = `${String(argv[1])}/`
          return table.listed ? ok([...files.keys()].filter(p => p.startsWith(under)).map(p => `${p.slice(under.length)}\n`).join('')) : { exitCode: 1, stdout: '', stderr: 'denied' }
        }
        if (argv[0] === 'test') return { exitCode: table.kept.has(String(argv[2])) ? 0 : 1, stdout: '', stderr: '' }
        if (argv[0] === 'kill') {
          const [signal, pid] = [String(argv[1]).slice(1), Number(argv[2])]
          table.signals.push(`${signal} ${pid}`)
          const at = table.procs?.find(one => one.pid === pid && !one.gone)
          if (at === undefined) return { exitCode: 1, stdout: '', stderr: 'No such process' }
          if ((signal === 'TERM' && at.deaf === undefined) || (signal === 'KILL' && at.deaf !== 'KILL')) table.procs = table.procs!.filter(one => one !== at)
          return ok()
        }
        if (table.procs !== null) {
          if (argv[0] === 'ps' && argv.includes('-p')) return ok(`${table.procs.find(one => String(one.pid) === argv.at(-1))?.args ?? 'node'}\n`)
          if (argv[0] === 'ps') return ok(table.procs.map(one => `${one.pid} ${one.ppid} ${(one.resident ?? one.mib) * 1024} ${etimeOf(one.secs ?? 600)} ${one.exe ?? 'node'}\n`).join(''))
          if (argv[0] === 'top') return table.top ? ok(`PID    MEM\n${table.procs.filter(one => !one.unranked).map(one => `${one.pid}  ${one.mib}M\n`).join('')}`) : { exitCode: 1, stdout: '', stderr: 'timed out' }
          const cwd = argv[0] === 'lsof' ? table.procs.find(one => String(one.pid) === argv[3])?.cwd : undefined
          if (argv[0] === 'lsof') return cwd === undefined ? { exitCode: 1, stdout: '', stderr: '' } : ok(`p${argv[3]}\nn${cwd}\n`)
        }
        if (argv[0] === 'ps') {
          return ok(String(argv[2]).endsWith('ucomm=') ? '  90     1 1048576 10:00 node\n  80    70 2097152 10:00 node\n  70     1  204800 10:00 hostcli\n'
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
  const memory: Memory = { armed: null, told: NOTHING_TOLD, before: null, lines: 0, coordinator: true }
  // `n` readings a minute apart from `from`, each with the figures `at` gives.
  const readings = async (n: number, from: number, at: (i: number) => { level: number; swapGib: number } = () => machine) => {
    for (let i = 0; i < n; i++) {
      Object.assign(machine, at(i))
      await memTick(dollar, memory, from + i * MEM_TICK_MS)
    }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 5))
  // Two readings a minute apart over the alert, the listed processes as `procs` gives them at 300 then at `then` MiB.
  const grown = async (procs: (mib: number) => Listed[], then = 700, second = { level: 1, swapGib: 9 }) => {
    table.procs = procs(300)
    await readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
    table.procs = procs(then)
    await readings(1, NOW + MEM_TICK_MS, () => second)
  }
  return { dollar, files, machine, host, pushes, prompts, logs, memory, readings, settle, table, grown }
}

const HOST: Listed = { pid: 70, ppid: 1, mib: 200 }
const ENDED = 'growing orphan of a session directory'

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

test('a growing orphan below a session directory is ended by TERM, and the log, the line and the push say it', async () => {
  const { table, logs, pushes, prompts, grown } = world()
  await grown(mib => [HOST, { pid: 90, ppid: 1, mib, cwd: '/h/dev/app/packages/web' }], 700, { level: 4, swapGib: 9 })
  expect(table.signals).toEqual(['TERM 90', '0 90'])
  expect(logs.filter(line => line.includes(ENDED)).map(line => line.split(' | ').pop())).toEqual([
    `${ENDED}: 90 node 0.7 GiB (+0.4 GiB in a minute), in /h/dev/app/packages/web, below the session directory /h/dev/app, ended by TERM`,
  ])
  // The push names what was ended, then the biggest of what is left.
  expect(pushes.at(-1)).toBe('box: memory critical, spawns, resumes and rotations refused, pressure 4 ≥ 4. Ended: node 0.7 GiB in …/web. Biggest: « Orch: Acme » 0.2 GiB')
  expect(prompts.at(-1)).toContain('Growing orphans of a session directory: 90 node 0.7 GiB (+0.4 GiB in a minute), in /h/dev/app/packages/web')
  // The first reading has nothing to measure a growth against: nothing was signalled at it.
  expect(prompts[0]).not.toContain('Growing orphans')
})

test('an orphan ended at a reading that says nothing is ended all the same, with its line in the log', async () => {
  const { table, logs, pushes, prompts, grown } = world()
  await grown(mib => [HOST, { pid: 90, ppid: 1, mib, cwd: '/h/dev/app' }])
  expect([pushes.length, prompts.length]).toEqual([1, 1])
  expect(table.signals).toEqual(['TERM 90', '0 90'])
  expect(logs.filter(line => line.includes(ENDED)).map(line => line.split(' | ').pop())).toEqual([`${ENDED}: 90 node 0.7 GiB (+0.4 GiB in a minute), in /h/dev/app, ended by TERM`])
})

test('an orphan that outlives TERM is sent KILL, and one that outlives both is said to have survived', async () => {
  const { table, logs, pushes, grown } = world()
  await grown(mib => [HOST, { pid: 90, ppid: 1, mib, cwd: '/h/dev/app', deaf: 'TERM' }, { pid: 91, ppid: 1, mib: mib + 1, cwd: '/h/dev/app', deaf: 'KILL' }], 700, { level: 4, swapGib: 9 })
  expect(table.signals.filter(sent => sent.endsWith(' 90'))).toEqual(['TERM 90', '0 90', 'KILL 90', '0 90'])
  expect(logs.filter(line => line.includes(ENDED)).map(line => line.split(', ').pop()).sort()).toEqual(['ended by KILL', 'survived TERM and KILL'])
  expect(pushes.at(-1)).toContain('. Ended: node 0.7 GiB in …/app. ')
})

test('a growing process a session started, or that is a session, is never signalled', async () => {
  const { table, files, logs, grown } = world()
  // 91 carries a session's record without a name: an unnamed session is no orphan.
  files.set('/cfg/sessions/91.json', JSON.stringify({ sessionId: 's-unnamed', status: 'busy' }))
  await grown(mib => [HOST, { pid: 80, ppid: 70, mib, cwd: '/h/dev/app' }, { pid: 91, ppid: 1, mib, cwd: '/h/dev/app' }])
  expect(table.signals).toEqual([])
  expect(logs.some(line => line.includes(ENDED))).toBe(false)
})

test('a growing orphan outside every session directory, in the home itself or in an unread directory is never signalled', async () => {
  const { table, grown } = world()
  for (const kept of ['/cfg/projects/-h', '/cfg/projects/-work-app', '/cfg/projects/-']) table.kept.add(kept)
  await grown(mib => [
    HOST, { pid: 90, ppid: 1, mib, cwd: '/h/dev/other/app' }, { pid: 91, ppid: 1, mib, cwd: '/h' }, { pid: 92, ppid: 1, mib, cwd: '/work/app' }, { pid: 93, ppid: 1, mib },
  ])
  expect(table.signals).toEqual([])
})

test('an orphan of a session directory that grew less than 256 MiB in the minute is never signalled', async () => {
  const { table, grown } = world()
  await grown(mib => [HOST, { pid: 90, ppid: 1, mib, cwd: '/h/dev/app' }], 555)
  expect(table.signals).toEqual([])
})

// A server paged out holds its memory in the compressor: `ps` reads a few MiB of it, top its whole. Read by `ps` alone
// at one reading (top did not answer, or ranked it below its list) and by top at the next, it had « grown » by the
// difference of the two, and was ended as growing, young or under a live session as it was.
test('an orphan top did not size at one reading and sizes at the next has not grown: it is never signalled as growing', async () => {
  for (const missed of ['top failed', 'unranked'] as const) {
    const { table, logs, readings } = world()
    const paged = (unranked: boolean): Listed[] => [HOST, { pid: 90, ppid: 1, mib: 755, resident: 6, unranked, cwd: '/h/dev/app' }]
    table.procs = paged(missed === 'unranked')
    table.top = missed !== 'top failed'
    await readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
    table.procs = paged(false)
    table.top = true
    await readings(1, NOW + MEM_TICK_MS, () => ({ level: 1, swapGib: 9 }))
    expect(table.signals).toEqual([])
    expect(logs.some(line => line.includes(ENDED))).toBe(false)
  }
})

test('an orphan that entered top\'s list by growing is ended on what it grew by in resident size, one that left it too', async () => {
  for (const ranked of [[false, true], [true, false], [false, false]] as const) {
    const { table, readings } = world()
    const sized = (mib: number, unranked: boolean): Listed[] => [HOST, { pid: 90, ppid: 1, mib, unranked, cwd: '/h/dev/app' }]
    table.procs = sized(50, !ranked[0])
    await readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
    table.procs = sized(700, !ranked[1])
    await readings(1, NOW + MEM_TICK_MS, () => ({ level: 1, swapGib: 9 }))
    expect(table.signals).toEqual(['TERM 90', '0 90'])
  }
})

test('nothing is signalled while memory is calm', async () => {
  const { table, readings } = world()
  table.procs = [HOST, { pid: 90, ppid: 1, mib: 300, cwd: '/h/dev/app' }]
  await readings(1, NOW, () => ({ level: 1, swapGib: 2 }))
  table.procs = [HOST, { pid: 90, ppid: 1, mib: 900, cwd: '/h/dev/app' }]
  await readings(1, NOW + MEM_TICK_MS, () => ({ level: 1, swapGib: 2 }))
  expect(table.signals).toEqual([])
})

test('an orphan already gone when TERM is sent is claimed by no log line, no line and no push', async () => {
  const { table, logs, pushes, prompts, grown } = world()
  await grown(mib => [HOST, { pid: 90, ppid: 1, mib, cwd: '/h/dev/app', gone: true }], 700, { level: 4, swapGib: 9 })
  expect(table.signals).toEqual(['TERM 90'])
  expect(logs.some(line => line.includes(ENDED))).toBe(false)
  expect(pushes.at(-1)).not.toContain('Ended')
  expect(prompts.at(-1)).not.toContain('Growing orphans')
})

test('the module\'s own process and its ancestors are never signalled, and nothing is when its own process cannot be read', async () => {
  const first = world()
  first.files.delete('/cfg/sessions/70.json')
  await first.grown(mib => [{ pid: 60, ppid: 1, mib, cwd: '/h/dev/app' }, { pid: 70, ppid: 60, mib: 200 }])
  expect(first.table.signals).toEqual([])
  expect(first.logs.some(line => line.includes(ENDED))).toBe(false)
  // Its own process unread: no signal, and the log alone names what the rule designated, at a reading that is said.
  const second = world()
  second.table.self = ''
  await second.grown(mib => [HOST, { pid: 90, ppid: 1, mib, cwd: '/h/dev/app/packages/web' }, { pid: 91, ppid: 1, mib: mib + 1, cwd: '/h/dev/app' }], 700, { level: 4, swapGib: 9 })
  expect(second.table.signals).toEqual([])
  expect(second.logs.filter(line => line.includes(ENDED)).map(line => line.split(' | ').pop())).toEqual([
    `${ENDED}, not signalled: the module's own process could not be read: 90 node 0.7 GiB (+0.4 GiB in a minute), in /h/dev/app/packages/web, below the session directory /h/dev/app; 91 node 0.7 GiB (+0.4 GiB in a minute), in /h/dev/app`,
  ])
  expect(second.pushes.at(-1)).not.toContain('Ended')
  expect(second.pushes.at(-1)).toContain('Biggest: /h/dev/app 0.7 GiB')
  expect(second.prompts.at(-1)).not.toContain('Growing orphans')
})

test('a push that names three orphans ended holds in 200 characters, the last dropped whole when it does not fit', async () => {
  const { pushes, grown } = world()
  const cwd = (name: string) => `/h/dev/app/${name}-${'checkout'.repeat(3)}`
  await grown(mib => [HOST, { pid: 90, ppid: 1, mib: mib + 2, cwd: cwd('a') }, { pid: 91, ppid: 1, mib: mib + 1, cwd: cwd('b') }, { pid: 92, ppid: 1, mib, cwd: cwd('c') }], 700, { level: 4, swapGib: 9 })
  expect(pushes.at(-1)!.length).toBeLessThanOrEqual(200)
  expect(pushes.at(-1)).toContain(`. Ended: node 0.7 GiB in …/a-${'checkout'.repeat(3)}, node 0.7 GiB in …/b-${'checkout'.repeat(3)}`)
  expect(pushes.at(-1)).not.toContain('…/c-')
})

test('the coordinator is told each change of state, never the same state again; the push says it again', async () => {
  const { pushes, prompts, readings } = world()
  await readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  await readings(1, NOW + 31 * 60_000)
  expect([pushes.length, prompts.length]).toEqual([2, 1])
  await readings(3, NOW + 32 * 60_000, () => ({ level: 1, swapGib: 0 }))
  expect(prompts).toHaveLength(2)
  expect(prompts[1]).toContain('memory calm again')
})

test('a change the half hour holds back is said once it is over', async () => {
  const { prompts, readings } = world()
  await readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  await readings(1, NOW + MEM_TICK_MS, () => ({ level: 4, swapGib: 9 }))
  await readings(35, NOW + 2 * MEM_TICK_MS, () => ({ level: 1, swapGib: 9 }))
  expect(prompts).toHaveLength(3)
  expect(prompts[2]).toContain('memory alert')
})

test("an orchestrator's reading submits no line, and its push goes out all the same", async () => {
  const { pushes, prompts, memory, readings } = world()
  memory.coordinator = false
  await readings(1, NOW, () => ({ level: 4, swapGib: 0 }))
  expect([pushes.length, prompts.length]).toEqual([1, 0])
  expect(pushes[0]).toContain('memory critical')
})

// The coordinator orders the one session at fault to stop: its line names it, at the alert as at the refusal.
test("the coordinator's line names the biggest processes and their session, at the alert and at the refusal", async () => {
  const { prompts, readings } = world()
  await readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  await readings(1, NOW + MEM_TICK_MS, () => ({ level: 4, swapGib: 9 }))
  expect(prompts).toHaveLength(2)
  for (const line of prompts) expect(line).toContain('80 node 2.0 GiB, session « Orch: Acme »')
})

// The session's row and its host record, idle since `restMs`.
const atRest = (files: Map<string, string>, restMs: number) => {
  files.set('/mod/store/sessions/s-me', JSON.stringify({ role: 'coordinator', name: 'Coord: x', repo: null, context_percent: 1, context_tokens: 1, window: 100, model: 'm', busy: false, updated_at: new Date(NOW).toISOString(), pid: '71' }))
  files.set('/cfg/sessions/71.json', JSON.stringify({ sessionId: 's-me', status: 'idle', statusUpdatedAt: NOW - restMs }))
}

// What a module just loaded adds to the session's next prompt.
const nextPrompt = async (dollar: unknown): Promise<readonly string[]> => {
  const hooks = new Map<string, (...args: unknown[]) => Promise<{ context?: readonly string[] }>>()
  register(((name: string, _match: unknown, hook: never) => { hooks.set(name, hook); return { catch: () => undefined } }) as never)
  return (await hooks.get('prompt.submit')!(dollar, { text: 'go' }, async (e: unknown) => e)).context ?? []
}

// A coordinator at rest over an hour has lost its cache: the line waits for its next prompt, the push does not. A
// refusal wakes it all the same: nobody else is told of it.
test('a coordinator at rest over an hour is submitted a refusal, never an alert, which stands for its next prompt; under an hour it is woken', async () => {
  for (const [rest, level, swapGib, submitted, head] of [
    [2 * 3600_000, 4, 0, 1, 'memory critical'], [2 * 3600_000, 1, 9, 0, 'memory alert'], [600_000, 1, 9, 1, 'memory alert'],
  ] as const) {
    const { dollar, files, pushes, prompts, readings } = world()
    atRest(files, rest)
    await readings(1, NOW, () => ({ level, swapGib }))
    expect([pushes.length, prompts.length]).toEqual([1, submitted])
    const said = await nextPrompt(dollar)
    expect(said).toHaveLength(1 - submitted)
    expect([...prompts, ...said].join()).toContain(head)
  }
})

test('a kept line outlives a reload of the module, said once; a calm reached since the reload takes its place', async () => {
  const first = world()
  atRest(first.files, 2 * 3600_000)
  await first.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  expect((await nextPrompt(first.dollar)).join()).toContain('memory alert')
  expect(await nextPrompt(first.dollar)).toEqual([])
  const second = world()
  atRest(second.files, 2 * 3600_000)
  await second.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  second.memory.told = NOTHING_TOLD
  await second.readings(3, NOW + MEM_TICK_MS, () => ({ level: 1, swapGib: 0 }))
  const said = await nextPrompt(second.dollar)
  expect(said).toHaveLength(1)
  expect(said[0]).toContain('memory calm again')
})

test('a line not said to an orchestrator, and one kept for a resting coordinator, are one log line each, at the change alone', async () => {
  const orch = world()
  orch.memory.coordinator = false
  await orch.readings(3, NOW, () => ({ level: 4, swapGib: 0 }))
  const coord = world()
  atRest(coord.files, 2 * 3600_000)
  await coord.readings(3, NOW, () => ({ level: 1, swapGib: 9 }))
  expect([...orch.logs, ...coord.logs].filter(line => /not said to|kept for/.test(line)).map(line => line.split(' | ').slice(1).join(' | '))).toEqual([
    'mem-watch | refuse not said to s-me: not the coordinator', "mem-watch | alert kept for Coord: x's next prompt (at rest 120 min)",
  ])
})

const STEADY = 'steady orphan of a session directory'
const HOURS = 3_600
// One reading over the alert, the listed processes as given: a steady orphan needs no reading before it.
const steadyAt = async (procs: Listed[], at = { level: 1, swapGib: 9 }) => {
  const one = world()
  one.table.procs = procs
  await one.readings(1, NOW, () => at)
  return one
}

test('a steady orphan of a session directory alive 30 minutes or more is ended at the alert, and the log, the line and the push say it', async () => {
  const { table, logs, pushes, prompts } = await steadyAt([HOST, { pid: 90, ppid: 1, mib: 760, secs: 2 * 86_400 + 2 * HOURS, cwd: '/h/dev/app/poc' }])
  expect(table.signals).toEqual(['TERM 90', '0 90'])
  expect(logs.filter(line => line.includes(STEADY)).map(line => line.split(' | ').pop())).toEqual([
    `${STEADY}: 90 node 0.7 GiB (steady, 50 h old), in /h/dev/app/poc, below the session directory /h/dev/app, ended by TERM`,
  ])
  expect(pushes.at(-1)).toContain('. Ended: node 0.7 GiB in …/poc.')
  expect(prompts.at(-1)).toContain('Steady orphans of a session directory: 90 node 0.7 GiB (steady, 50 h old), in /h/dev/app/poc')
  expect(prompts.at(-1)).not.toContain('Growing orphans')
})

test('a steady orphan under 30 minutes, or under 256 MiB, is never signalled', async () => {
  const { table } = await steadyAt([HOST, { pid: 90, ppid: 1, mib: 760, secs: 29 * 60 + 59, cwd: '/h/dev/app' }, { pid: 91, ppid: 1, mib: 255, secs: 9 * HOURS, cwd: '/h/dev/app' }])
  expect(table.signals).toEqual([])
  // From 30 minutes on, at the refusal as at the alert.
  const later = await steadyAt([HOST, { pid: 90, ppid: 1, mib: 256, secs: 30 * 60, cwd: '/h/dev/app' }], { level: 4, swapGib: 9 })
  expect(later.table.signals).toEqual(['TERM 90', '0 90'])
  expect(later.logs.find(line => line.includes(STEADY))).toContain('(steady, 30 min old)')
})

test('a steady orphan outside every session directory, in the home itself or in an unread directory is never signalled', async () => {
  const one = world()
  for (const kept of ['/cfg/projects/-h', '/cfg/projects/-work-app']) one.table.kept.add(kept)
  one.table.procs = [
    HOST, { pid: 90, ppid: 1, mib: 900, secs: 9 * HOURS, cwd: '/h/dev/other/app' }, { pid: 91, ppid: 1, mib: 900, secs: 9 * HOURS, cwd: '/h' },
    { pid: 92, ppid: 1, mib: 900, secs: 9 * HOURS, cwd: '/work/app' }, { pid: 93, ppid: 1, mib: 900, secs: 9 * HOURS },
  ]
  await one.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  expect(one.table.signals).toEqual([])
})

test('a steady process a live session started, or that is a session, is never signalled', async () => {
  const one = world()
  one.files.set('/cfg/sessions/91.json', JSON.stringify({ sessionId: 's-unnamed', status: 'busy' }))
  one.table.procs = [HOST, { pid: 80, ppid: 70, mib: 900, secs: 9 * HOURS, cwd: '/h/dev/app' }, { pid: 91, ppid: 1, mib: 900, secs: 9 * HOURS, cwd: '/h/dev/app' }]
  await one.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  expect(one.table.signals).toEqual([])
})

test('no steady orphan is signalled while memory is calm', async () => {
  const { table } = await steadyAt([HOST, { pid: 90, ppid: 1, mib: 900, secs: 9 * HOURS, cwd: '/h/dev/app' }], { level: 1, swapGib: 2 })
  expect(table.signals).toEqual([])
})

test('an old orphan that grew is ended once, as growing; one unsent is in the log under its own kind', async () => {
  const { table, logs, grown } = world()
  // Under the size at the first reading, so nothing ends it before it grows.
  await grown(mib => [HOST, { pid: 90, ppid: 1, mib: mib - 100, secs: 9 * HOURS, cwd: '/h/dev/app' }])
  expect(table.signals).toEqual(['TERM 90', '0 90'])
  expect(logs.filter(line => line.includes('orphan of a session directory')).map(line => line.split(' | ').pop())).toEqual([
    `${ENDED}: 90 node 0.6 GiB (+0.4 GiB in a minute), in /h/dev/app, ended by TERM`,
  ])
  const unread = world()
  unread.table.self = ''
  unread.table.procs = [HOST, { pid: 90, ppid: 1, mib: 900, secs: 9 * HOURS, cwd: '/h/dev/app' }]
  await unread.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  expect(unread.table.signals).toEqual([])
  expect(unread.logs.filter(line => line.includes('orphan of a session directory')).map(line => line.split(' | ').pop())).toEqual([
    `${STEADY}, not signalled: the module's own process could not be read: 90 node 0.9 GiB (steady, 9 h old), in /h/dev/app`,
  ])
})

test('a steady orphan a live session works over is never signalled: a server it detached; one whose session ended is', async () => {
  const STEADY_ONE = { pid: 90, ppid: 1, mib: 700, secs: 50 * HOURS, cwd: '/h/dev/app/poc' }
  // The live session's own directory is the session directory, or one the orphan's lies below.
  for (const cwd of ['/h/dev/app', '/h/dev/app/poc']) {
    const one = world()
    one.files.set('/cfg/sessions/75.json', JSON.stringify({ pid: 75, sessionId: 's-live', cwd }))
    one.table.procs = [HOST, { pid: 75, ppid: 60, mib: 200 }, STEADY_ONE]
    await one.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
    expect(one.table.signals).toEqual([])
  }
  // Its session ended (no process 75), it works elsewhere, or in the home itself (the coordinator): the orphan is ended.
  for (const [cwd, alive] of [['/h/dev/app', false], ['/h/dev/other', true], ['/h', true]] as const) {
    const one = world()
    one.files.set('/cfg/sessions/75.json', JSON.stringify({ pid: 75, sessionId: 's-live', cwd }))
    one.table.procs = [HOST, ...(alive ? [{ pid: 75, ppid: 60, mib: 200 }] : []), STEADY_ONE]
    await one.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
    expect(one.table.signals).toEqual(['TERM 90', '0 90'])
  }
})

// Measured 2026-12-12: `yarn dev` left at ppid 1 (under 256 MiB), its vite child holding 0.8 GiB for 11 hours.
test('a steady server under an orphaned `yarn dev` is ended; one a live session works over, or whose parent is no runner of it, is kept', async () => {
  const yarn: Listed = { pid: 60, ppid: 1, mib: 47, secs: 11 * HOURS, cwd: '/h/dev/app', args: 'node /h/.nvm/versions/node/v22/bin/yarn dev --port 5183' }
  const vite: Listed = { pid: 61, ppid: 60, mib: 760, secs: 11 * HOURS, cwd: '/h/dev/app' }
  const { table, logs } = await steadyAt([HOST, yarn, vite])
  expect(table.signals).toEqual(['TERM 61', '0 61'])
  expect(logs.find(line => line.includes(STEADY))).toContain('61 node 0.7 GiB (steady, 11 h old), in /h/dev/app, ended by TERM')
  const live = world()
  live.files.set('/cfg/sessions/75.json', JSON.stringify({ pid: 75, sessionId: 's-live', cwd: '/h/dev/app' }))
  live.table.procs = [HOST, { pid: 75, ppid: 50, mib: 200 }, yarn, vite]
  await live.readings(1, NOW, () => ({ level: 1, swapGib: 9 }))
  expect(live.table.signals).toEqual([])
  // A tmux server or a service's shell (mysqld_safe) at 1, and a node at 1 that runs elsewhere, are no runner of the server.
  for (const parent of [{ ...yarn, exe: 'tmux' }, { ...yarn, exe: 'bash' }, { ...yarn, cwd: '/' }]) {
    expect((await steadyAt([HOST, parent, vite])).table.signals).toEqual([])
  }
})

test('a server under a node program at ppid 1 that is neither yarn nor npm (a simulator run by tsx) is not named; one under npm is', async () => {
  const server: Listed = { pid: 61, ppid: 60, mib: 760, secs: 11 * HOURS, cwd: '/h/dev/app' }
  const top = { pid: 60, ppid: 1, mib: 47, secs: 11 * HOURS, cwd: '/h/dev/app' }
  const tsx = await steadyAt([HOST, { ...top, args: '/h/bin/node /h/dev/app/node_modules/tsx/dist/cli.mjs src/simulator/main.ts --port 7777' }, server])
  expect(tsx.table.signals).toEqual([])
  expect(tsx.logs.some(line => line.includes(STEADY))).toBe(false)
  // npm writes its command over its own title.
  expect((await steadyAt([HOST, { ...top, args: 'npm run dev' }, server])).table.signals).toEqual(['TERM 61', '0 61'])
})

test('no steady orphan is signalled when the session records cannot be listed; a growing one still is', async () => {
  const one = world()
  one.table.listed = false
  await one.grown(mib => [HOST, { pid: 90, ppid: 1, mib: mib - 100, secs: 9 * HOURS, cwd: '/h/dev/app' }, { pid: 91, ppid: 1, mib: 900, secs: 50 * HOURS, cwd: '/h/dev/app' }])
  expect(one.table.signals).toEqual(['TERM 90', '0 90'])
})
