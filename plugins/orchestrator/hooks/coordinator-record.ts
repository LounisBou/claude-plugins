// hooks/coordinator-record.ts
// The coordinator's record after a resume. coordinator.json keeps the pid and the tty of the session that registered it:
// a resume runs the coordinator in a new process on a new tty, and nothing registers it again, so the record names a
// process that is gone and every reader takes the coordinator for stopped. At each session start, a session the record
// names by name re-registers itself on its own pid and tty (`coordinator.sh register`, under the same lock); a record
// of another name, or one that already names this process, is left alone. The record may carry the reference the host
// lists beside the name (« Coord: general [a1b2c3] »), which the session's own name never has and which changes with the
// process: the names are compared without it.
import { readName } from './guards.ts'
import { CHILD_CWD, logLine, stateDir } from './module-io.ts'
import { messageOf, type Host, type On } from './host.ts'
import { REFERENCED } from './supervision.ts'

type Held = Parameters<typeof readName>[0]

/** This session's name, tty and pid as the host reports them. */
export interface Own {
  readonly name: string
  readonly tty: string
  readonly pid: string
}

/** `registered`: the record now names this session; `current`: it already did; `not-recorded`: it names another, or none. */
export type Refresh = 'registered' | 'current' | 'not-recorded'

const REGISTER_BOUND_MS = 60_000

const bareTty = (tty: string): string => tty.replace(/^\/dev\//, '')

export async function refreshRecord($: Host<'plugin' | 'env' | 'fs' | 'process'>, own: Own): Promise<Refresh> {
  let record: unknown
  try {
    record = JSON.parse(String(await $.fs.read(`${await stateDir($)}/coordinator.json`)))
  } catch {
    return 'not-recorded'
  }
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return 'not-recorded'
  const fields = record as Record<string, unknown>
  if (String(fields['name'] ?? '').replace(REFERENCED, '') !== own.name.replace(REFERENCED, '')) return 'not-recorded'
  if (String(fields['pid'] ?? '') === own.pid && bareTty(String(fields['tty'] ?? '')) === bareTty(own.tty)) return 'current'
  const done = await $.process.run(
    ['bash', `${$.plugin.root}/skills/coordinator/scripts/coordinator.sh`, 'register', '--name', own.name, '--tty', own.tty],
    { timeoutMs: REGISTER_BOUND_MS, cwd: CHILD_CWD },
  )
  if (done.exitCode !== 0) throw new Error(`coordinator.sh register exited ${done.exitCode}: ${done.stderr.trim()}`)
  return 'registered'
}

export function registerCoordinatorRecord(on: On<Held>): void {
  on('session.start', {}, async ($, e, next) => {
    try {
      const self = await readName($, '', await $.session.id())
      if (self.tty !== null && self.name !== null && self.pid !== null) {
        const done = await refreshRecord($, { name: self.name, tty: self.tty, pid: self.pid })
        if (done === 'registered') await logLine($, 'coordinator', `record re-registered on ${self.tty} (pid ${self.pid}) after a resume`)
      }
    } catch (err) {
      await logLine($, 'coordinator', `record: ${messageOf(err)}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'coordinator', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
