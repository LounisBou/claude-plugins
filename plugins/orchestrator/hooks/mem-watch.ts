// hooks/mem-watch.ts
// The machine's memory, watched before swap runs out (seen 2026-12-03: a panic, the compressor at 100 % of its
// segments with 17 swapfiles and low swap space). One reading is one `sysctl`: the kernel's pressure level (1 normal,
// 2 warn, 4 critical) first, the compressor full being what kills, and the swap used second. The launcher refuses a
// spawn, a resumed one included, and a rotation at the refusal limits (launcher.ts); each orchestrator's and the
// coordinator's module reads the machine every minute; the coordinator's tells its session when the state changes
// (alert, refusal, calm again), and the first of them on the machine pushes the operator, again every 30 minutes while
// it lasts.
// Each line names the biggest processes and those that grew since the last reading by their executable, never its
// arguments, each with the session that started it, else its working directory. The phone's push carries the machine,
// the figure and its limit, and the two biggest by owner and size, within the 200 characters it shows.
// At each reading over a limit the watch also ends what nobody holds (seen the same day: two test runners left at
// ppid 1 by their script's timeout, grown from 345 MB to 4.58 GB in five minutes): a process that grew by 256 MiB or
// more in the minute, whose parent is 1, with no session's record on it, and whose working directory is a session's
// or below one, is sent TERM, then KILL when it still lives five seconds later. The log, the line and the push say it.
// So is a steady one (seen 2026-12-10: three vite servers left by their sessions held 2.5 GiB of a 7.4 GiB swap floor
// for days): an orphan of a session directory of 256 MiB or more, alive for 30 minutes or more, however little it grew,
// or such a server under the runner a session left at ppid 1 (`yarn dev`).
// The reading, the refusal and the ending, pure but for the probe they are given; the module's tick is mem-watch-tick.ts.
import { hostRecordOf } from './session-name.ts'

const GIB = 1024 ** 3
/** The file the launcher appends each refusal to, under the module's directory; the next reading pushes the operator. */
export const REFUSED_FILE = 'mem-watch-refused'

export type Reading = { level: number; swapBytes: number; memBytes: number }
export type Limits = { alertLevel: number; refuseLevel: number; alertSwap: number; refuseSwap: number }
export type State = 'calm' | 'alert' | 'refuse'
/*
 * A process: its resident size (`rss`), the memory it holds compressed or swapped included where top names it
 * (`footprint`, top's MEM), its size as said (`kb`: the second, else the first), all in KiB, and how long it has been
 * alive, in seconds (NaN when unread).
 */
export type Proc = { pid: number; ppid: number; kb: number; rss: number; footprint: number | null; secs: number; exe: string }
/*
 * One process named: its executable, its size, what it grew by, and who started it (a session) or where it runs.
 * `orphan`: its parent is 1 and no session's record, named or not, is on it.
 */
export type Culprit = { pid: number; exe: string; kb: number; grew: number; secs: number; session: string | null; dir: string | null; orphan: boolean }
/** An orphan the rule designates, growing or steady, and the session directory it runs in or below. */
export type Target = { one: Culprit; under: string; steady: boolean }
/** An orphan the watch signalled: the signal that ended it, null when it outlived both. */
export type Ended = Target & { by: 'TERM' | 'KILL' | null }
/** What a reading needs of its process: a command's status and output, a file's text or null, and the machine's name. */
export type Probe = {
  run: (argv: [string, ...string[]]) => Promise<{ code: number | null; stdout: string }>; read: (path: string) => Promise<string | null>; config: string; machine: string
}

export const READ_ARGV: [string, ...string[]] = ['sysctl', '-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage', 'hw.memsize']
/*
 * `ucomm`: the kernel's name of the executable (16 characters at most), which a process cannot rewrite; `comm` is its
 * argv[0], which a process that sets its title fills with its arguments (npm does), a secret among them.
 */
export const PS_ARGV: [string, ...string[]] = ['ps', '-axo', 'pid=,ppid=,rss=,etime=,ucomm=']
/*
 * The biggest by footprint: the resident size misses what the compressor holds, and the compressor full is what kills
 * (a 1 GiB orphan read 1.7 MiB resident, 1 GiB here). About 0.6 s of one core, read only while not calm. A hundred,
 * so a steady orphan paged out is read by its footprint: 40 processes held 256 MiB or more on 2026-12-10, and an
 * orphan of 294 MiB outside the 30 biggest read 31 MiB resident.
 */
export const TOP_ARGV: [string, ...string[]] = ['top', '-l', '1', '-o', 'mem', '-n', '100', '-stats', 'pid,mem']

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

// « [[dd-]hh:]mm:ss », the time `etime` says a process has been alive, in seconds; NaN for any other text.
function secsOf(text: string): number {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text)
  return match ? Number(match[1] ?? 0) * 86_400 + Number(match[2] ?? 0) * 3_600 + Number(match[3]) * 60 + Number(match[4]) : NaN
}

/** The processes `PS_ARGV` lists, each sized by `TOP_ARGV`'s reading where it names it. */
export function procsOf(ps: string, top: string): Proc[] {
  const footprint = new Map(top.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+([\d.]+)([KMG])[+-]?\s*$/.exec(line)
    return match ? [[Number(match[1]), Number(match[2]) * { K: 1, M: 1024, G: 1024 ** 2 }[match[3] as 'K' | 'M' | 'G']] as const] : []
  }))
  return ps.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!match) return []
    const pid = Number(match[1])
    const rss = Number(match[3])
    return [{ pid, ppid: Number(match[2]), kb: footprint.get(pid) ?? rss, rss, footprint: footprint.get(pid) ?? null, secs: secsOf(match[4] ?? ''), exe: (match[5] ?? '').trim() }]
  })
}

/** The processes now, or none when they cannot be read. */
export async function readProcs(probe: Probe): Promise<Proc[]> {
  const ps = await probe.run(PS_ARGV).catch(() => null)
  const top = await probe.run(TOP_ARGV).catch(() => null)
  return ps?.code === 0 ? procsOf(ps.stdout, top?.code === 0 ? top.stdout : '') : []
}

const cwdOf = async (pid: number, probe: Probe): Promise<string | null> =>
  (await probe.run(['lsof', '-a', '-p', String(pid), '-d', 'cwd', '-Fn']).catch(() => null))?.stdout.split('\n').find(line => line.startsWith('n'))?.slice(1) ?? null

/*
 * Who started the process: the session of its nearest host ancestor, else the directory it runs in. `atOne`: the process,
 * or the runner that holds it, has a parent of 1.
 */
async function ownerOf(proc: Proc, byPid: ReadonlyMap<number, Proc>, probe: Probe, atOne = proc.ppid === 1): Promise<{ session: string | null; dir: string | null; orphan: boolean }> {
  let hosted = false
  for (let at: Proc | undefined = proc, hops = 0; at !== undefined && at.pid > 1 && hops < 40; at = byPid.get(at.ppid), hops++) {
    const record = hostRecordOf((await probe.read(`${probe.config}/sessions/${at.pid}.json`)) ?? '')
    hosted ||= record !== null
    if (record?.name) return { session: record.name, dir: null, orphan: false }
  }
  return { session: null, dir: await cwdOf(proc.pid, probe), orphan: atOne && !hosted }
}

const namedOf = (proc: Proc, grew: number, byPid: ReadonlyMap<number, Proc>, probe: Probe, atOne?: boolean): Promise<Culprit> =>
  ownerOf(proc, byPid, probe, atOne).then(owner => ({ pid: proc.pid, exe: proc.exe, kb: proc.kb, grew, secs: proc.secs, ...owner }))

/*
 * What a process grew by since the reading before, in KiB, measured on one size: its footprint where both readings hold
 * it, else its resident size. A footprint against a resident size is no growth: what the compressor holds of a process
 * paged out, which top reads and `ps` does not.
 */
function grewBy(proc: Proc, before: Proc | undefined): number {
  if (before === undefined) return 0
  return proc.footprint !== null && before.footprint !== null ? proc.footprint - before.footprint : proc.rss - before.rss
}

/** The five biggest processes, and the three grown most since the reading `before` (by pid, 256 MiB or more), each named. */
export async function culpritsOf(procs: readonly Proc[], before: ReadonlyMap<number, Proc> | null, probe: Probe): Promise<{ biggest: Culprit[]; growing: Culprit[] }> {
  const byPid = new Map(procs.map(proc => [proc.pid, proc]))
  const named = (proc: Proc, grew = 0): Promise<Culprit> => namedOf(proc, grew, byPid, probe)
  const biggest = [...procs].sort((a, b) => b.kb - a.kb).slice(0, 5)
  const grown = before === null ? [] : procs.map(proc => ({ proc, grew: grewBy(proc, before.get(proc.pid)) }))
    .filter(one => one.grew >= 256 * 1024).sort((a, b) => b.grew - a.grew).slice(0, 3)
  return { biggest: await Promise.all(biggest.map(proc => named(proc))), growing: await Promise.all(grown.map(one => named(one.proc, one.grew))) }
}

/** The age from which an orphan that does not grow is ended, and the size under which it is left (a small helper). */
export const STEADY_SECS = 30 * 60
export const STEADY_KIB = 256 * 1024

/* yarn or npm, as a command line shows them: the script node runs, or the title npm writes over it. */
const LAUNCHER = /^(?:(?:\S*\/)?node(?: -\S+)* )?(?:\S*\/)?(?:yarn|npm)(?:-cli)?(?:\.c?js)?(?:\s|$)/

/*
 * Whether only `node` processes in the process's own directory stand between it and ppid 1, the one at 1 being yarn or
 * npm: `yarn dev` left by its session stays at 1, small, and the server it runs holds the memory (seen 2026-12-12: yarn
 * at 1, its vite child 0.8 GiB for 11 h). Any other program at 1 keeps what it runs: another node one (`tsx`, `pm2`), a
 * terminal, a multiplexer, a service's shell (`mysqld_safe`). The arguments are read of that one process, and never said.
 */
async function underOrphanRunner(proc: Proc, byPid: ReadonlyMap<number, Proc>, probe: Probe): Promise<boolean> {
  const runners: Proc[] = []
  for (let at = byPid.get(proc.ppid); at !== undefined && at.exe === 'node' && runners.length < 40; at = byPid.get(at.ppid)) {
    runners.push(at)
    if (at.ppid !== 1) continue
    const command = await probe.run(['ps', '-ww', '-o', 'command=', '-p', String(at.pid)]).catch(() => null)
    if (!LAUNCHER.test(command?.stdout ?? '')) return false
    const dir = await cwdOf(proc.pid, probe)
    return dir !== null && (await Promise.all(runners.map(one => cwdOf(one.pid, probe)))).every(other => other === dir)
  }
  return false
}

/*
 * The orphans that hold memory without growing: a parent of 1 or an orphaned runner's (`underOrphanRunner`),
 * `STEADY_KIB` or more, alive `STEADY_SECS` or more, and not among `growing`, each named. The size is the footprint where
 * top names it, a server paged out holding its memory in the compressor and the swap, not resident (a vite server read
 * 755 MiB there and 6 MiB resident).
 */
export async function steadyOf(procs: readonly Proc[], growing: readonly Culprit[], probe: Probe): Promise<Culprit[]> {
  const byPid = new Map(procs.map(proc => [proc.pid, proc]))
  const held = procs.filter(proc => proc.pid > 1 && proc.kb >= STEADY_KIB && proc.secs >= STEADY_SECS && !growing.some(one => one.pid === proc.pid))
  const steady = await Promise.all(held.map(async proc => (proc.ppid === 1 || await underOrphanRunner(proc, byPid, probe) ? namedOf(proc, 0, byPid, probe, true) : null)))
  return steady.filter(one => one !== null)
}

/*
 * The session's working directory `dir` is or lies below, or null: the nearest of `dir` and its ancestors, strictly
 * below the home, that the host keeps a transcripts directory for (`<config>/projects/<the path, each character that
 * is no letter nor digit a dash>`), which outlives the session. A session opened in the home itself makes no
 * directory a session's.
 */
export async function sessionDirOf(dir: string, home: string, probe: Probe): Promise<string | null> {
  for (let at = dir; home !== '' && at.startsWith(`${home}/`); at = at.slice(0, at.lastIndexOf('/'))) {
    const kept = await probe.run(['test', '-d', `${probe.config}/projects/${at.replace(/[^a-zA-Z0-9]/g, '-')}`]).catch(() => null)
    if (kept?.code === 0) return at
  }
  return null
}

/** How long an orphan is given to end on TERM before KILL (a runner looping on microtasks never runs its handler), then to be gone after KILL. */
const TERM_WAIT_MS = 5_000
const KILL_WAIT_MS = 1_000

/*
 * The working directories of the live sessions: each record under `<config>/sessions` whose `pid` (else its file's
 * name) is among the processes now, with its `cwd` strictly below the home, as `sessionDirOf` takes them (the
 * coordinator works in the home itself, and would spare every orphan). A record unread or without them is skipped;
 * null when the records cannot be listed, which spares every steady orphan.
 */
async function liveDirsOf(byPid: ReadonlyMap<number, Proc>, home: string, probe: Probe): Promise<string[] | null> {
  const listed = await probe.run(['ls', `${probe.config}/sessions`]).catch(() => null)
  if (listed?.code !== 0) return null
  const dirs: string[] = []
  for (const name of listed.stdout.split('\n').filter(name => /^\d+\.json$/.test(name.trim()))) {
    let record: unknown = null
    try {
      record = JSON.parse((await probe.read(`${probe.config}/sessions/${name.trim()}`)) ?? '')
    } catch {
      continue
    }
    const fields = record !== null && typeof record === 'object' ? record as { pid?: unknown; cwd?: unknown } : {}
    const pid = typeof fields.pid === 'number' ? fields.pid : Number.parseInt(name, 10)
    if (typeof fields.cwd === 'string' && home !== '' && fields.cwd.startsWith(`${home}/`) && byPid.has(pid)) dirs.push(fields.cwd)
  }
  return dirs
}

/*
 * Ends the orphans among `growing` and `steady` that run in a session's working directory or below one: TERM, then
 * KILL for one that still lives `TERM_WAIT_MS` later. Never a process with a session's record on it or above it (`orphan`), one
 * whose directory was not read, a steady one a live session works over (`liveDirsOf`), nor this module's own process
 * or an ancestor of it; none at all when its own process
 * cannot be read, each designated one then given back in `unsent`, for the log to say the watch ended nothing. One
 * that TERM does not reach is already gone, ended by another session's watch: it is left unsaid.
 */
export async function endOrphans(
  growing: readonly Culprit[], procs: readonly Proc[], home: string, wait: (ms: number) => Promise<void>, probe: Probe, steady: readonly Culprit[] = [],
): Promise<{ ended: Ended[]; unsent: Target[] }> {
  const byPid = new Map(procs.map(proc => [proc.pid, proc]))
  const targets: Target[] = []
  for (const [one, still] of [...growing.map(one => [one, false] as const), ...steady.map(one => [one, true] as const)]) {
    const under = one.orphan && one.pid > 1 && one.dir !== null ? await sessionDirOf(one.dir, home, probe) : null
    if (under !== null) targets.push({ one, under, steady: still })
  }
  // A steady one is spared while a live session works in its session directory or above its own: a server it detached.
  const live = targets.some(target => target.steady) ? await liveDirsOf(byPid, home, probe) : []
  const working = (target: Target): boolean =>
    live === null || live.some(cwd => cwd === target.under || target.one.dir === cwd || (target.one.dir ?? '').startsWith(`${cwd}/`))
  targets.splice(0, targets.length, ...targets.filter(target => !target.steady || !working(target)))
  if (targets.length === 0) return { ended: [], unsent: [] }
  const self = Number((await probe.run(['sh', '-c', 'echo $PPID']).catch(() => null))?.stdout.trim() || NaN)
  if (!Number.isInteger(self)) return { ended: [], unsent: targets }
  const own = new Set([self])
  for (let at = byPid.get(self), hops = 0; at !== undefined && hops < 40; at = byPid.get(at.ppid), hops++) own.add(at.pid)
  const sent = (signal: string, pid: number): Promise<boolean> => probe.run(['kill', `-${signal}`, String(pid)]).then(done => done.code === 0, () => false)
  const ended = await Promise.all(targets.filter(target => !own.has(target.one.pid)).map(async (target): Promise<Ended | null> => {
    const pid = target.one.pid
    if (!await sent('TERM', pid)) return null
    await wait(TERM_WAIT_MS)
    if (!await sent('0', pid) || !await sent('KILL', pid)) return { ...target, by: 'TERM' }
    await wait(KILL_WAIT_MS)
    return { ...target, by: await sent('0', pid) ? null : 'KILL' }
  }))
  return { ended: ended.filter(one => one !== null), unsent: [] }
}

const ageText = (secs: number): string => (secs >= 3_600 ? `${Math.floor(secs / 3_600)} h` : `${Math.floor(secs / 60)} min`)

/** The orphans designated, in the module's log: pid, executable, size, growth (or steady, and its age) and directory, no argument. */
export function targetsText(targets: readonly Target[]): string {
  return targets.map(({ one, under, steady }) => `${one.pid} ${one.exe} ${gib(one.kb * 1024)} (${steady ? `steady, ${ageText(one.secs)} old` : `+${gib(one.grew * 1024)} in a minute`}), in ${one.dir}`
    + `${under === one.dir ? '' : `, below the session directory ${under}`}`).join('; ')
}

/** The orphans signalled, in the module's log and a session's line: what `targetsText` says of each, and its outcome. */
export function endedText(ended: readonly Ended[]): string {
  return ended.map(one => `${targetsText([one])}, ${one.by === null ? 'survived TERM and KILL' : `ended by ${one.by}`}`).join('; ')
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
 * The phone's text: the machine, the state, the figure against its limit, the orphans the watch ended by executable,
 * size and directory's last name, then the two biggest left by owner and size. What does not fit is dropped whole,
 * never cut: the last orphan ended first; of the biggest, a directory shortened to its last name first, then the
 * second culprit.
 */
export function pushText(head: string, reading: Reading, limits: Limits, biggest: readonly Culprit[], machine: string, prefix = '', ended: readonly Ended[] = []): string {
  const gone = ended.filter(one => one.by !== null).map(({ one }) => `${one.exe} ${gib(one.kb * 1024)} in …/${(one.dir ?? '').split('/').pop()}`)
  biggest = biggest.filter(one => !ended.some(other => other.by !== null && other.one.pid === one.pid))
  let start = `${prefix}${machine}: ${head}, ${triggerOf(reading, limits)}`
  for (let n = gone.length; n > 0; n--) {
    const text = `${start}. Ended: ${gone.slice(0, n).join(', ')}`
    if (text.length <= PUSH_ROOM) { start = text; break }
  }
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
