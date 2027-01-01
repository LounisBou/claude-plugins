// hooks/machine-full.ts
// A machine with no room left for a while is told to the coordinator by itself, whatever runs on it, with what takes its
// cores. Each session reads the machine it runs on, so every machine where one runs is read; one tells, once an hour. An
// account whose week is nearly used up is told the same way, once a week: every session on it stops at once at its end.
import { tellAnomaly } from './anomaly.ts'
import { isStale, parseQuota, planOfConfig, QUOTA_DIR } from '../core/quota.ts'
import { messageOf, type Host, type On, type Timer } from './host.ts'
import { CHILD_CWD, logLine, moduleDir, stateDir, writeAtomic } from './module-io.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'tool'>

/** Not a minute sharp, the period of another timer of the module. */
export const FULL_TICK_MS = 61_000
/** Less than this share of the cores idle, at this many readings in a row: three minutes with someone at the screen, ten without. */
export const FULL_IDLE = 10
export const FULL_READINGS = 10
export const FULL_READINGS_SEEN = 3
const AWAY_SECONDS = 300
const AGAIN_MS = 60 * 60 * 1000
const TOLD_FILE = 'machine-full'
/** The share of an account's week past which it is told. */
export const QUOTA_HIGH = 90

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
  if (memory.full < FULL_READINGS_SEEN) return
  if (memory.full < FULL_READINGS) {
    const input = await $.process.run(['ioreg', '-c', 'IOHIDSystem', '-d', '4', '-r', '-k', 'HIDIdleTime'], { timeoutMs: 10_000, cwd: CHILD_CWD }).catch(() => null)
    const still = /"HIDIdleTime" = (\d+)/.exec(String(input?.stdout ?? ''))?.[1]
    if (still === undefined || Number(still) / 1e9 >= AWAY_SECONDS) return
  }
  const path = `${await moduleDir($)}/${TOLD_FILE}`
  if (now - Number(await $.fs.read(path).catch(() => '0')) < AGAIN_MS) return
  await writeAtomic($, path, String(now))
  const ps = await $.process.run(['ps', '-Ao', 'pcpu=,etime=,args='], { timeoutMs: 10_000, cwd: CHILD_CWD })
  await tellAnomaly($, `the machine has had no room left for ${memory.full} min. What takes them now: ${greediest(String(ps.stdout))}.`)
}

/** Each account whose week is past QUOTA_HIGH in the status lines' own readings, kept under the config dir whatever the data root, told once until its week starts again. */
export async function readQuotas($: Held, now: number): Promise<void> {
  const dir = `${await stateDir($)}/${QUOTA_DIR}`
  const home = (await $.env.get('HOME')) ?? ''
  for (const file of await $.fs.list(dir).catch(() => [])) {
    if (!file.name.endsWith('.json')) continue
    const quota = await $.fs.read(`${dir}/${file.name}`).then(text => parseQuota(JSON.parse(String(text))), () => null)
    const week = quota?.seven_day
    if (!quota || !week || isStale(quota, now) || week.used_percentage < QUOTA_HIGH) continue
    const told = `${dir}/.told-${quota.account}`
    if (String(await $.fs.read(told).catch(() => '')) === String(week.resets_at)) continue
    await writeAtomic($, told, String(week.resets_at))
    const until = new Date(week.resets_at * 1000).toISOString().slice(0, 16)
    await tellAnomaly($, `account ${planOfConfig(quota.config, home).replace('plan', '')} has used ${Math.round(week.used_percentage)} % of its week, which starts again at ${until}Z. At 100 % its sessions answer no more.`)
  }
}

export function register(on: On<Held>): void {
  const memory: Memory = { timer: null, full: 0 }
  on('session.start', {}, async ($, e, next) => {
    memory.timer?.cancel()
    memory.timer = $.clock.every(FULL_TICK_MS, () => {
      for (const read of [readMachine($, memory, Date.now()), readQuotas($, Date.now())]) void read.catch(err => logLine($, 'machine-full', messageOf(err)))
    })
    return next(e)
  }).catch(async (_$, e, next) => next(e))
}
