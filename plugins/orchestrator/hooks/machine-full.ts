// hooks/machine-full.ts
// A machine with no core left for a while is told to the coordinator by itself, whatever runs on it, with what takes its
// cores. Each session reads the machine it runs on, so every machine where one runs is read; one tells, once an hour.
import { tellAnomaly } from './anomaly.ts'
import { messageOf, type Host, type On, type Timer } from './host.ts'
import { CHILD_CWD, logLine, moduleDir, writeAtomic } from './module-io.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'tool'>

/** Not five minutes sharp, the period of another timer of the module. */
export const FULL_TICK_MS = 5 * 60 * 1000 + 1000
/** Less than this share of the cores idle, at this many readings in a row: fifteen minutes without room. */
export const FULL_IDLE = 5
export const FULL_READINGS = 3
const AGAIN_MS = 60 * 60 * 1000
const TOLD_FILE = 'machine-full'

/** The idle share `iostat -n 0 -c 2` last printed (user, system, idle, then the loads), null when it is not one. */
export function idleOf(iostat: string): number | null {
  const idle = Number(iostat.trim().split('\n').at(-1)?.trim().split(/\s+/)[2])
  return Number.isFinite(idle) && idle >= 0 && idle <= 100 ? idle : null
}

/** The programs that take the most of the cores, as `ps` lists them (share, age, line): a name and its script's, never its arguments. */
export function greediest(ps: string): string {
  const name = (line: string): string => {
    const [program = '', ...args] = line.split(/\s+/).map(word => word.replace(/^.*\//, ''))
    const script = args.find(arg => /^[\w.-]+\.(ts|[cm]?js|py|sh|rb|pl)$/.test(arg))
    return script === undefined ? program : `${program} ${script}`
  }
  return ps.split('\n').map(line => /^\s*([\d.,]+)\s+(\S+)\s+(\S.*)$/.exec(line)).filter(match => match !== null)
    .map(([, share = '', age = '', line = '']) => ({ share: Number(share.replace(',', '.')), age, name: name(line) }))
    .sort((a, b) => b.share - a.share).slice(0, 5).map(one => `${one.name} ${Math.round(one.share)} % since ${one.age}`).join(', ')
}

type Memory = { timer: Timer | null; full: number }

export async function readMachine($: Held, memory: Memory, now: number): Promise<void> {
  const read = await $.process.run(['iostat', '-n', '0', '-c', '2', '-w', '1'], { timeoutMs: 10_000, cwd: CHILD_CWD })
  const idle = read.exitCode === 0 ? idleOf(String(read.stdout)) : null
  memory.full = idle !== null && idle < FULL_IDLE ? memory.full + 1 : 0
  if (memory.full < FULL_READINGS) return
  const path = `${await moduleDir($)}/${TOLD_FILE}`
  if (now - Number(await $.fs.read(path).catch(() => '0')) < AGAIN_MS) return
  await writeAtomic($, path, String(now))
  const ps = await $.process.run(['ps', '-Ao', 'pcpu=,etime=,args='], { timeoutMs: 10_000, cwd: CHILD_CWD })
  await tellAnomaly($, `no core has been free for ${Math.round((memory.full - 1) * FULL_TICK_MS / 60_000)} min. What takes them now: ${greediest(String(ps.stdout))}.`)
}

export function register(on: On<Held>): void {
  const memory: Memory = { timer: null, full: 0 }
  on('session.start', {}, async ($, e, next) => {
    memory.timer?.cancel()
    memory.timer = $.clock.every(FULL_TICK_MS, () => void readMachine($, memory, Date.now()).catch(err => logLine($, 'machine-full', messageOf(err))))
    return next(e)
  }).catch(async (_$, e, next) => next(e))
}
