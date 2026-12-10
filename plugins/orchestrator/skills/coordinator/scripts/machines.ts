// machine-add: a remote machine's ssh destination, given at run time, written in the machine file
// (remote-view.ts MACHINES_FILE) once ssh to it answers with that machine's host name, under the
// file's lock (core/store-io.ts, `<path>.lock`), over what the file holds then. The address lives in
// that local file only. view-reopen (`--reopen`): a view the operator closed, forgotten from the
// closed views file (remote-view.ts CLOSED_FILE) the same way, so that the coordinator opens it again.
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lockOf, removeArgv, renameArgv, takeLockArgv, temporaryOf, STALE_MS } from '../../../core/store-io.ts'
import { HOME_SHAPE, machineLabel } from '../../../hooks/remote-row.ts'
import { CLOSED_FILE, MACHINES_FILE, destShaped, homeKey, parseClosed, parseMachines, probeArgv, withClosed, withMachine } from '../../../hooks/remote-view.ts'
import { Refusal, die, stateOf, type Context } from './context.ts'
import { processContext } from './coordinator.ts'

const LOCK_TRIES = 50
const LOCK_POLL_MS = 100

function readOrNone(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

// Runs `work` holding the file's lock, the module's own convention: an exclusive create, a stale
// one broken past the store's bound, released whatever `work` does.
function withFileLock<T>(ctx: Context, path: string, work: () => T): T {
  const lock = lockOf(path)
  const [sh = 'sh', ...args] = takeLockArgv(lock)
  for (let tried = 0; ; tried++) {
    if (ctx.run(sh, args).status === 0) break
    let since: number | undefined
    try {
      since = statSync(lock).mtimeMs
    } catch {
      since = undefined
    }
    if (since !== undefined && ctx.now().getTime() - since > STALE_MS) {
      const [rm = 'rm', ...rmArgs] = removeArgv(lock)
      ctx.run(rm, rmArgs)
      continue
    }
    if (tried >= LOCK_TRIES) die(`${path} stayed locked by another process`)
    ctx.sleep(LOCK_POLL_MS)
  }
  try {
    return work()
  } finally {
    const [rm = 'rm', ...rmArgs] = removeArgv(lock)
    ctx.run(rm, rmArgs)
  }
}

/** machine-add.sh <machine> <destination>: prints « added <machine> <destination> ». */
export function machineAdd(ctx: Context, args: readonly string[]): number {
  const [label = '', dest = '', ...rest] = args
  if (rest.length > 0 || !/^[A-Za-z0-9_-]{1,64}$/.test(label) || !destShaped(dest)) die('usage: machine-add.sh <machine> <user@host or alias>')
  const [ssh = '', ...probe] = probeArgv(dest)
  const probed = ctx.run(ssh, probe)
  if (probed.status !== 0) die(`${dest} did not answer (exit ${probed.status}${probed.stderr.trim() ? `: ${probed.stderr.trim().split('\n')[0]!.slice(0, 200)}` : ''}): nothing written`)
  const answered = machineLabel(probed.stdout)
  if (answered.toLowerCase() !== label.toLowerCase()) die(`${dest} answers as ${answered}, not ${label}: nothing written`)
  const path = join(stateOf(ctx.env), MACHINES_FILE)
  withFileLock(ctx, path, () => {
    const current = readOrNone(path)
    if (current !== undefined && typeof parseMachines(current) === 'string') die(`the machine file ${path} is refused: ${String(parseMachines(current))}: nothing written`)
    const next = withMachine(current, label, dest, true)
    if (next === undefined) die(`the machine file ${path} could not be read: nothing written`)
    const temporary = temporaryOf(path, String(ctx.pid))
    writeFileSync(temporary, next)
    const [mv = 'mv', ...mvArgs] = renameArgv(temporary, path)
    if (ctx.run(mv, mvArgs).status !== 0) die(`${path} could not be renamed into place: nothing written`)
  })
  ctx.out(`added ${label.toLowerCase()} ${dest}`)
  return 0
}

/** view-reopen.sh <machine> <socket>: prints « reopened <machine> <socket> ». */
export function viewReopen(ctx: Context, args: readonly string[]): number {
  const [label = '', socket = '', ...rest] = args
  if (rest.length > 0 || !/^[A-Za-z0-9_-]{1,64}$/.test(label) || !HOME_SHAPE.test(socket)) die('usage: view-reopen.sh <machine> <socket>')
  const path = join(stateOf(ctx.env), CLOSED_FILE)
  withFileLock(ctx, path, () => {
    const current = readOrNone(path)
    const next = withClosed(current, homeKey(label, socket), undefined)
    if (next === undefined) die(`no closed view of ${socket} on ${label.toLowerCase()}; closed: ${[...parseClosed(current).keys()].join(', ') || 'none'}`)
    const temporary = temporaryOf(path, String(ctx.pid))
    writeFileSync(temporary, next)
    const [mv = 'mv', ...mvArgs] = renameArgv(temporary, path)
    if (ctx.run(mv, mvArgs).status !== 0) die(`${path} could not be renamed into place: nothing written`)
  })
  ctx.out(`reopened ${label.toLowerCase()} ${socket}: the coordinator opens it at its next check of that server, within a minute or two`)
  return 0
}

/** The entry point: a refusal is said on the error stream and exits 1. */
export function main(ctx: Context, args: readonly string[]): number {
  const reopen = args[0] === '--reopen'
  try {
    return reopen ? viewReopen(ctx, args.slice(1)) : machineAdd(ctx, args)
  } catch (error) {
    ctx.err(`${reopen ? 'view-reopen' : 'machine-add'}: ${error instanceof Refusal || error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

/* node:coverage disable */
const script = process.argv[1]
if (script !== undefined && realpathSync(script) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(processContext(), process.argv.slice(2))
/* node:coverage enable */
