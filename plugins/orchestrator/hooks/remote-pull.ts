// hooks/remote-pull.ts
// The questions asked with `ask` on another machine, carried whatever Claude account each session
// runs on. The host reaches only the sessions of its own account, by name and by a Remote Control
// address alike (measured for row 582: a `bridge:` send from another account is refused « session not
// found »), so the push of remote-asked.ts reaches no coordinator on another account. The coordinator's
// machine reaches every remote one over the ssh its views already use (remote-machines.json): at
// each reading of its round it reads there the owner's objects whose push it has not acknowledged,
// and takes each as a push from `ssh:<machine>` (receiveAsked). Its lines to the owner — the
// acknowledgment of a push, the answer given on a replica — are written as files in the owner's
// inbox (`round/inbox/` under the owner's data root), which the owner's module reads at its turn
// ends and on a timer while one of its questions is open (readInbox). The coordinator learns that an
// answer it sent there was applied from the owner's next object, closed with that answer.
// The handlers' `$` is the supervision's.
import { ROUND_DIR } from '../core/orchestration.ts'
import { dataDir, logLine, stateDir } from './module-io.ts'
import { messageOf, type Host } from './host.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { parseAsked, type Asked } from './question.ts'
import { receiveAsked } from './remote-asked.ts'

// The address of an owner's machine reached over ssh: its label in the machine file.
export const SSH_ADDRESS = /^ssh:([a-z0-9_-]{1,64})$/
export const sshAddress = (machine: string): string => `ssh:${machine.toLowerCase()}`

// The sender a line read from this machine's inbox is taken from: only the coordinator's machine
// writes there, over ssh to this user's account.
export const INBOX_FROM = 'inbox:'

// The directory of the inbox under the round, and the suffix of its files.
export const INBOX_DIR = 'inbox'
const INBOX_SUFFIX = '.line'

// How often a machine's round is read, and how long a read or a write may take; a machine that did
// not answer is read again after a wait doubled at each failure, up to the cap.
export const PULL_EVERY_MS = 30_000
const PULL_CAP_MS = 10 * 60 * 1000
const SSH_TIMEOUT_MS = 20_000

const SSH = '/usr/bin/ssh'
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10'] as const

/*
 * The read run on the owner's machine, by its user's shell: each module root of the user's config
 * directories once (two config directories may share one through a link), its data root where its
 * data-root file names one, then a line `@root <path>` and each round object on a line of its own.
 */
export const PULL_COMMAND = [
  'seen=;',
  'for r in "$HOME"/.claude*/claude-orchestrator; do',
  '[ -d "$r" ] || continue;',
  'p=$(cd -P "$r" && pwd) || continue;',
  `d=$(sed -n 's/.*"dir"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$p/data-root.json" 2>/dev/null);`,
  '[ -n "$d" ] && p=$d;',
  'case " $seen " in *" $p "*) continue;; esac;',
  'seen="$seen $p";',
  'echo "@root $p";',
  `for f in "$p"/${ROUND_DIR}/q-*.json; do [ -f "$f" ] && { cat "$f"; echo; }; done;`,
  'done; true',
].join(' ')

export function pullArgv(dest: string): string[] {
  return [SSH, ...SSH_OPTIONS, dest, PULL_COMMAND]
}

// A word quoted for a POSIX shell.
function quoted(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`
}

// The write of one line into the inbox under `root` on the owner's machine: a temporary file renamed
// into place, so that its reader never reads half of it.
export function inboxArgv(dest: string, root: string, name: string, line: string): string[] {
  const dir = `${root}/${ROUND_DIR}/${INBOX_DIR}`
  const command = `mkdir -p ${quoted(dir)} && printf '%s\\n' ${quoted(line)} > ${quoted(`${dir}/.tmp-${name}`)} && mv ${quoted(`${dir}/.tmp-${name}`)} ${quoted(`${dir}/${name}`)}`
  return [SSH, ...SSH_OPTIONS, dest, command]
}

// What a read of a machine gives: each object with the root it was read under.
export function pulledObjects(stdout: string): { root: string; object: Record<string, unknown> }[] {
  const found: { root: string; object: Record<string, unknown> }[] = []
  let root: string | null = null
  for (const line of stdout.split('\n')) {
    if (line.startsWith('@root /')) {
      root = line.slice('@root '.length).trim()
      continue
    }
    if (root === null || !line.trim().startsWith('{')) continue
    try {
      const object: unknown = JSON.parse(line)
      if (object !== null && typeof object === 'object' && !Array.isArray(object)) found.push({ root, object: object as Record<string, unknown> })
    } catch { /* a file being written, or no object: not one */ }
  }
  return found
}

// An owner's object whose push this coordinator has not acknowledged: never pushed and open, or its
// push of another seq, or not acknowledged.
export function owedHere(asked: Asked): boolean {
  if (asked.origin !== undefined) return false
  const push = asked.replica
  return push === undefined ? asked.status === 'open' : push.seq !== asked.seq || push.state !== 'acked'
}

// The module's memory of the reads: the root each machine's round was last read under, when each
// machine is read next, and its wait after a failure.
type Pulls = { roots: Map<string, string>; next: Map<string, number>; wait: Map<string, number> }
const pulls: Pulls = { roots: new Map(), next: new Map(), wait: new Map() }

/** The memory forgotten, as at a module load. */
export function forgetPulls(): void {
  pulls.roots.clear()
  pulls.next.clear()
  pulls.wait.clear()
}

type Pulling = Host<'plugin' | 'env' | 'fs' | 'process' | 'clock' | 'session' | 'ui'>

async function machinesOf($: Host<'env' | 'fs'>): Promise<ReadonlyMap<string, string>> {
  const text = await $.fs.read(`${await stateDir($)}/${MACHINES_FILE}`).then(String, () => null)
  const machines = text === null ? 'none' : parseMachines(text)
  return typeof machines === 'string' ? new Map() : machines
}

/**
 * The coordinator's reading of every remote machine's round, each machine once per PULL_EVERY_MS:
 * each object owned there and not acknowledged here is taken as its push. A machine that does not
 * answer is one log line, and read again after its wait. Never throws.
 */
export async function pullRemoteAsked($: Pulling, now: number = Date.now()): Promise<void> {
  for (const [machine, dest] of await machinesOf($)) {
    if (now < (pulls.next.get(machine) ?? 0)) continue
    try {
      const run = await $.process.run(pullArgv(dest), { timeoutMs: SSH_TIMEOUT_MS }).catch(() => null)
      if (!run || run.exitCode !== 0) {
        const wait = Math.min((pulls.wait.get(machine) ?? PULL_EVERY_MS / 2) * 2, PULL_CAP_MS)
        if (!pulls.wait.has(machine)) await logLine($, 'question', `the round of ${machine} could not be read over ssh (${run ? `exit ${run.exitCode}` : 'no answer'}): read again later`)
        pulls.wait.set(machine, wait)
        pulls.next.set(machine, now + wait)
        continue
      }
      pulls.wait.delete(machine)
      pulls.next.set(machine, now + PULL_EVERY_MS)
      const stdout = String(run.stdout ?? '')
      const [first] = stdout.split('\n').filter(line => line.startsWith('@root /'))
      if (first !== undefined) pulls.roots.set(machine, first.slice('@root '.length).trim())
      for (const { root, object } of pulledObjects(stdout)) {
        const asked = parseAsked(JSON.stringify(object))
        if (asked === null || !owedHere(asked)) continue
        pulls.roots.set(machine, root)
        // The object as its owner pushes it (remote-asked.ts replicate): no push state, no delivery.
        const { replica: _replica, delivery: _delivery, ...pushed } = object
        await receiveAsked($, sshAddress(machine), pushed)
      }
    } catch (err) {
      await logLine($, 'question', `the round of ${machine}: ${messageOf(err)}`)
    }
  }
}

/**
 * One line written into the inbox of the owner's machine an `ssh:` address names, under the root its
 * round was last read under: the host's refusal, or null once written.
 */
export async function sendOverSsh($: Host<'env' | 'fs' | 'process'>, to: string, line: string): Promise<string | null> {
  const machine = SSH_ADDRESS.exec(to)?.[1]
  if (machine === undefined) return `${to} is no machine's address`
  const dest = (await machinesOf($)).get(machine)
  if (dest === undefined) return `${machine} is not in ${MACHINES_FILE}`
  // A module loaded again since the last read: the machine's round is read once for its root.
  if (!pulls.roots.has(machine)) {
    const run = await $.process.run(pullArgv(dest), { timeoutMs: SSH_TIMEOUT_MS }).catch(() => null)
    const [first] = run?.exitCode === 0 ? String(run.stdout ?? '').split('\n').filter(l => l.startsWith('@root /')) : []
    if (first !== undefined) pulls.roots.set(machine, first.slice('@root '.length).trim())
  }
  const root = pulls.roots.get(machine)
  if (root === undefined) return `the round of ${machine} could not be read for its inbox`
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${INBOX_SUFFIX}`
  const run = await $.process.run(inboxArgv(dest, root, name, line), { timeoutMs: SSH_TIMEOUT_MS }).catch((err: unknown) => ({ exitCode: -1, stderr: messageOf(err) }))
  return run.exitCode === 0 ? null : `the inbox of ${machine} could not be written (exit ${run.exitCode}${String(run.stderr ?? '').trim() ? `: ${String(run.stderr).trim().split('\n')[0]!.slice(0, 200)}` : ''})`
}

/**
 * The lines of this machine's inbox, each taken by one reader alone (renamed to a name of its own
 * first), read and removed: what `take` makes of each, a line it leaves (false) put back.
 */
export async function readInboxLines($: Host<'env' | 'fs' | 'process' | 'clock'>, take: (line: string) => Promise<boolean>): Promise<void> {
  const dir = `${await dataDir($)}/${ROUND_DIR}/${INBOX_DIR}`
  const files = await $.fs.list(dir).catch(() => [])
  for (const file of files) {
    if (!file || file.kind !== 'file' || !file.name.endsWith(INBOX_SUFFIX) || file.name.startsWith('.')) continue
    const path = `${dir}/${file.name}`
    const mine = `${dir}/.taken-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${file.name}`
    const moved = await $.process.run(['mv', '-f', path, mine], { timeoutMs: 5000 }).catch(() => null)
    if (!moved || moved.exitCode !== 0) continue
    const line = String(await $.fs.read(mine).catch(() => '')).trim()
    let taken = true
    try {
      taken = line === '' || await take(line)
    } finally {
      await $.process.run(taken ? ['rm', '-f', mine] : ['mv', '-f', mine, path], { timeoutMs: 5000 }).catch(() => null)
    }
  }
}
