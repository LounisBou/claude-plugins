// hooks/remote-control.ts
// A session whose Remote Control the host gave up on is reconnected: the operator reaches it from
// elsewhere, and after its notice the host retries no more by itself. The host's notice is in the
// transcript only: each beat reads the session's own record, and the notice confirms a lost connection.
import { transcriptPathOf } from './guards.ts'
import { CHILD_CWD, configDir, logLine } from './module-io.ts'
import { hostRecordOf } from './session-name.ts'
import { messageOf, type Host, type On } from './host.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'command' | 'ui' | 'clock'>

const BEAT_MS = 60_000
// One try in this time: a server that keeps dropping is not asked again and again.
const EVERY_MS = 30 * 60_000
// The record may still name the connection a moment after the notice is written.
const LAG_MS = 10_000
const GREP_MS = 5000
// The reasons that ask for a login end otherwise, and are left to the operator.
const GIVEN_UP = /^Remote Control disconnected\b.*\brun \/remote-control to reconnect/
export const BY_HAND = 'Remote Control is down: type /remote-control in this tab.'

async function ownRecord($: Held): Promise<ReturnType<typeof hostRecordOf>> {
  const dir = `${await configDir($)}/sessions`
  const id = await $.session.id()
  for (const entry of await $.fs.list(dir)) {
    if (!entry.name.endsWith('.json')) continue
    const record = hostRecordOf(await $.fs.read(`${dir}/${entry.name}`).catch(() => ''))
    if (record?.sessionId === id) return record
  }
  return null
}

function noticeAt(line: string): number {
  try {
    const row = JSON.parse(line) as { type?: unknown; content?: unknown; timestamp?: unknown } | null
    return row?.type === 'system' && GIVEN_UP.test(String(row.content)) ? Date.parse(String(row.timestamp)) || 0 : 0
  } catch {
    return 0
  }
}

// When the host last wrote in the transcript that it gave up, 0 where it never did.
async function givenUpAt($: Held): Promise<number> {
  const path = await transcriptPathOf($, await $.session.id())
  if (path === '') return 0
  const found = await $.process.run(['grep', '-F', '"subtype":"informational"', path], { timeoutMs: GREP_MS, cwd: CHILD_CWD })
  return Math.max(0, ...found.stdout.split('\n').map(noticeAt))
}

// What the beats remember: the last one that saw the session connected, unset once its loss is dealt
// with, and the last time the command was run.
type Seen = { connectedAt?: number | undefined; askedAt?: number }

async function beat($: Held, seen: Seen): Promise<void> {
  const record = await ownRecord($)
  if (record === null) return
  const now = await $.clock.now()
  if (record.bridge !== undefined) {
    seen.connectedAt = now
    return
  }
  // A command run while a turn is on waits for its end, and the session may be connected by then.
  if (seen.connectedAt === undefined || record.status === 'busy') return
  // No notice: disconnected on purpose, ended from another device, or a drop the host still retries.
  if (await givenUpAt($) < seen.connectedAt - LAG_MS) return
  seen.connectedAt = undefined
  if (seen.askedAt !== undefined && now - seen.askedAt < EVERY_MS) {
    $.ui.log(BY_HAND)
    return
  }
  // Read again: run on a connected session, the command opens the host's disconnect dialog.
  if ((await ownRecord($))?.bridge !== undefined) return
  seen.askedAt = now
  try {
    await $.command.run({ command: 'remote-control' })
    await logLine($, 'remote-control', 'asked again after the host gave up')
  } catch (err) {
    $.ui.log(BY_HAND)
    await logLine($, 'remote-control', `refused: ${messageOf(err)}`)
  }
}

export function register(on: On<Held>): void {
  const seen: Seen = {}
  on('session.start', {}, async ($, e, next) => {
    $.clock.every(BEAT_MS, () => beat($, seen).catch(err => logLine($, 'remote-control', `beat failed: ${messageOf(err)}`)))
    return next(e)
  }).catch(($, e, next) => next(e))
}
