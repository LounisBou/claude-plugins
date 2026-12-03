// hooks/mem-watch.ts
// The machine's memory, watched before swap runs out (seen 2026-12-03: a panic, the compressor at 100 % of its
// segments with 17 swapfiles and low swap space). One reading is one `sysctl`: the kernel's pressure level (1 normal,
// 2 warn, 4 critical) first, the compressor full being what kills, and the swap used second. The launcher refuses a
// spawn, a resumed one included, and a rotation at the refusal limits (launcher.ts); each orchestrator's and the
// coordinator's module reads the machine every minute, tells its own session when the state changes (alert, refusal,
// calm again) and again every 30 minutes while it lasts, and the first of them on the machine pushes the operator.
// Each line names the biggest processes and those that grew since the last reading by their executable, never its
// arguments, each with the session that started it, else its working directory. The phone's push carries the machine,
// the figure and its limit, and the two biggest by owner and size, within the 200 characters it shows.
// The reading and the refusal, pure but for the probe they are given; the module's tick is mem-watch-tick.ts.
import { hostRecordOf } from './session-name.ts'

const GIB = 1024 ** 3
/** The file the launcher appends each refusal to, under the module's directory; the next reading pushes the operator. */
export const REFUSED_FILE = 'mem-watch-refused'

export type Reading = { level: number; swapBytes: number; memBytes: number }
export type Limits = { alertLevel: number; refuseLevel: number; alertSwap: number; refuseSwap: number }
export type State = 'calm' | 'alert' | 'refuse'
/** A process, its size the memory it holds compressed or swapped included (top's MEM), else its resident size, in KiB. */
export type Proc = { pid: number; ppid: number; kb: number; exe: string }
/** One process named: its executable, its size, what it grew by, and who started it (a session) or where it runs. */
export type Culprit = { pid: number; exe: string; kb: number; grew: number; session: string | null; dir: string | null }
/** What a reading needs of its process: a command's status and output, a file's text or null, and the machine's name. */
export type Probe = {
  run: (argv: [string, ...string[]]) => Promise<{ code: number | null; stdout: string }>; read: (path: string) => Promise<string | null>; config: string; machine: string
}

export const READ_ARGV: [string, ...string[]] = ['sysctl', '-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage', 'hw.memsize']
/*
 * `ucomm`: the kernel's name of the executable (16 characters at most), which a process cannot rewrite; `comm` is its
 * argv[0], which a process that sets its title fills with its arguments (npm does), a secret among them.
 */
export const PS_ARGV: [string, ...string[]] = ['ps', '-axo', 'pid=,ppid=,rss=,ucomm=']
/*
 * The biggest by footprint: the resident size misses what the compressor holds, and the compressor full is what kills
 * (a 1 GiB orphan read 1.7 MiB resident, 1 GiB here). About 0.6 s of one core, read only while not calm.
 */
export const TOP_ARGV: [string, ...string[]] = ['top', '-l', '1', '-o', 'mem', '-n', '30', '-stats', 'pid,mem']

// « 1,25G » or « 512.00M », as the locale writes it.
function sizeOf(text: string): number {
  const match = /^([\d.,]+)([KMG])$/.exec(text)
  if (!match) return NaN
  return Number(match[1]?.replace(',', '.')) * { K: 1024, M: 1024 ** 2, G: GIB }[match[2] as 'K' | 'M' | 'G']
}

/** The reading `READ_ARGV` prints, or null for one that is not whole (a machine without these names). */
export function readingOf(text: string): Reading | null {
  const [level = '', swap = '', mem = ''] = text.trim().split('\n')
  const used = sizeOf(/used = (\S+)/.exec(swap)?.[1] ?? '')
  const reading = { level: Number(level), swapBytes: used, memBytes: Number(mem) }
  return Object.values(reading).every(value => Number.isFinite(value) && value >= 0) && level.trim() !== '' ? reading : null
}

/*
 * The limits: the pressure level the kernel sets, critical (4) only, since warn (2) comes and goes on an ordinary day
 * (seen at half the memory free, no swap); then the swap as a share of the memory (half of it refused, a third alerted:
 * 12 and 8 GiB on 24 GiB, against the 17 swapfiles of the panic). The swap's are provisional, to be set on a day of
 * readings, which the module's log carries; each is overridden by its variable, the real trial's way.
 */
export function limitsOf(env: Readonly<Record<string, string | undefined>>, memBytes: number): Limits {
  const given = (name: string, fallback: number): number => {
    const value = Number(env[`ORCHESTRATOR_MEMWATCH_${name}`])
    return env[`ORCHESTRATOR_MEMWATCH_${name}`] !== undefined && Number.isFinite(value) ? value : fallback
  }
  return {
    alertLevel: given('ALERT_LEVEL', 4), refuseLevel: given('REFUSE_LEVEL', 4),
    alertSwap: given('ALERT_SWAP_GIB', memBytes / 3 / GIB) * GIB, refuseSwap: given('REFUSE_SWAP_GIB', memBytes / 2 / GIB) * GIB,
  }
}

export function stateOf(reading: Reading, limits: Limits): State {
  if (reading.level >= limits.refuseLevel || reading.swapBytes >= limits.refuseSwap) return 'refuse'
  return reading.level >= limits.alertLevel || reading.swapBytes >= limits.alertSwap ? 'alert' : 'calm'
}

export const gib = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GiB`

/** The figures and the limits, in one clause. */
export function figuresOf(reading: Reading, limits: Limits): string {
  return `pressure level ${reading.level} (alert at ${limits.alertLevel}, refused at ${limits.refuseLevel}), swap used ${gib(reading.swapBytes)}`
    + ` (alert at ${gib(limits.alertSwap)}, refused at ${gib(limits.refuseSwap)}, provisional) of ${gib(reading.memBytes)} memory`
}

/** The processes `PS_ARGV` lists, each sized by `TOP_ARGV`'s reading where it names it. */
export function procsOf(ps: string, top: string): Proc[] {
  const footprint = new Map(top.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+([\d.]+)([KMG])[+-]?\s*$/.exec(line)
    return match ? [[Number(match[1]), Number(match[2]) * { K: 1, M: 1024, G: 1024 ** 2 }[match[3] as 'K' | 'M' | 'G']] as const] : []
  }))
  return ps.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!match) return []
    const pid = Number(match[1])
    return [{ pid, ppid: Number(match[2]), kb: footprint.get(pid) ?? Number(match[3]), exe: (match[4] ?? '').trim() }]
  })
}

/** The processes now, or none when they cannot be read. */
export async function readProcs(probe: Probe): Promise<Proc[]> {
  const ps = await probe.run(PS_ARGV).catch(() => null)
  const top = await probe.run(TOP_ARGV).catch(() => null)
  return ps?.code === 0 ? procsOf(ps.stdout, top?.code === 0 ? top.stdout : '') : []
}

/** Who started the process: the session of its nearest host ancestor, else the directory it runs in. */
async function ownerOf(proc: Proc, byPid: ReadonlyMap<number, Proc>, probe: Probe): Promise<{ session: string | null; dir: string | null }> {
  for (let at: Proc | undefined = proc, hops = 0; at !== undefined && at.pid > 1 && hops < 40; at = byPid.get(at.ppid), hops++) {
    const name = hostRecordOf((await probe.read(`${probe.config}/sessions/${at.pid}.json`)) ?? '')?.name
    if (name) return { session: name, dir: null }
  }
  const cwd = (await probe.run(['lsof', '-a', '-p', String(proc.pid), '-d', 'cwd', '-Fn']).catch(() => null))?.stdout.split('\n').find(line => line.startsWith('n'))?.slice(1)
  return { session: null, dir: cwd ?? null }
}

/** The five biggest processes, and the three grown most since `before` (pid to KiB, 256 MiB or more), each named. */
export async function culpritsOf(procs: readonly Proc[], before: ReadonlyMap<number, number> | null, probe: Probe): Promise<{ biggest: Culprit[]; growing: Culprit[] }> {
  const byPid = new Map(procs.map(proc => [proc.pid, proc]))
  const named = (proc: Proc, grew = 0): Promise<Culprit> => ownerOf(proc, byPid, probe).then(owner => ({ pid: proc.pid, exe: proc.exe, kb: proc.kb, grew, ...owner }))
  const biggest = [...procs].sort((a, b) => b.kb - a.kb).slice(0, 5)
  const grown = before === null ? [] : procs.map(proc => ({ proc, grew: proc.kb - (before.get(proc.pid) ?? proc.kb) }))
    .filter(one => one.grew >= 256 * 1024).sort((a, b) => b.grew - a.grew).slice(0, 3)
  return { biggest: await Promise.all(biggest.map(proc => named(proc))), growing: await Promise.all(grown.map(one => named(one.proc, one.grew))) }
}

const ownerText = (one: Culprit): string => (one.session !== null ? `session « ${one.session} »` : `no session, in ${one.dir ?? 'an unread directory'}`)

/** The culprits in a session's line: pid, executable, size, growth and owner, no argument. */
export function culpritsText(culprits: { biggest: readonly Culprit[]; growing: readonly Culprit[] }): string {
  const said = (one: Culprit): string => `${one.pid} ${one.exe} ${gib(one.kb * 1024)}${one.grew > 0 ? ` (+${gib(one.grew * 1024)} in a minute)` : ''}, ${ownerText(one)}`
  const parts = [`biggest: ${culprits.biggest.map(said).join('; ')}`]
  if (culprits.growing.length > 0) parts.push(`growing: ${culprits.growing.map(said).join('; ')}`)
  return parts.join('. ')
}

/** The figure that set the state against its limit, or the two figures when calm. */
export function triggerOf(reading: Reading, limits: Limits): string {
  const swap = `swap ${gib(reading.swapBytes)}`
  const state = stateOf(reading, limits)
  if (state === 'calm') return `pressure ${reading.level}, ${swap}`
  const [level, bytes] = state === 'refuse' ? [limits.refuseLevel, limits.refuseSwap] : [limits.alertLevel, limits.alertSwap]
  return reading.level >= level ? `pressure ${reading.level} ≥ ${level}` : `${swap} ≥ ${gib(bytes)}`
}

export const PUSH_ROOM = 200

/*
 * The phone's text: the machine, the state, the figure against its limit, then the two biggest by owner and size. What
 * does not fit is dropped whole, never cut: a directory shortened to its last name first, then the second culprit.
 */
export function pushText(head: string, reading: Reading, limits: Limits, biggest: readonly Culprit[], machine: string, prefix = ''): string {
  const start = `${prefix}${machine}: ${head}, ${triggerOf(reading, limits)}`
  const owner = (one: Culprit, short: boolean): string =>
    one.session !== null ? `« ${one.session} »` : short ? `…/${(one.dir ?? one.exe).split('/').pop()}` : one.dir ?? one.exe
  const tries = [[2, false], [2, true], [1, false], [1, true]] as const
  for (const [n, short] of tries) {
    const named = biggest.slice(0, n).map(one => `${owner(one, short)} ${gib(one.kb * 1024)}`)
    const text = named.length > 0 ? `${start}. Biggest: ${named.join(', ')}` : start
    if (text.length <= PUSH_ROOM) return text
  }
  return start.slice(0, PUSH_ROOM)
}

/** The machine's reading now, or null where it cannot be read. */
export async function readReading(probe: Probe): Promise<Reading | null> {
  const read = await probe.run(READ_ARGV).catch(() => null)
  return read?.code === 0 ? readingOf(read.stdout) : null
}

/** The launcher's refusal, or null when the machine may take one more session (or cannot be read). */
export async function spawnRefusal(command: string, env: Readonly<Record<string, string | undefined>>, probe: Probe): Promise<string | null> {
  const reading = await readReading(probe)
  if (reading === null) return null
  const limits = limitsOf(env, reading.memBytes)
  if (stateOf(reading, limits) !== 'refuse') return null
  return `${command}: refused: memory on ${probe.machine}: ${figuresOf(reading, limits)}. ${culpritsText(await culpritsOf(await readProcs(probe), null, probe))}.`
    + ' Nothing was spawned: end or wait for the processes named, then run the same command again; the operator is pushed.'
}
