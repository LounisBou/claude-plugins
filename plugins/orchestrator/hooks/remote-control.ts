// hooks/remote-control.ts
// Remote Control the host gave up on is asked for again: the operator reaches a session from
// elsewhere, and after that notice the host retries no more by itself.
import { messageOf, type Host, type On } from './host.ts'
import { logLine } from './module-io.ts'

type Held = Host<'plugin' | 'env' | 'process' | 'command' | 'ui' | 'clock'>

// The host's own notice. The reasons that ask for a login end otherwise, and are left to him.
const GIVEN_UP = /^Remote Control disconnected\b.*\brun \/remote-control to reconnect/
// Waited before the command: the network that dropped may not be back, and a hook the row waits on
// cannot run a command.
const DELAY_MS = 60_000
// One try in this time: a server that keeps dropping is not asked again and again.
const EVERY_MS = 30 * 60_000
const BY_HAND = 'Remote Control is down: type /remote-control in this tab.'

const textOf = (content: unknown): string => Array.isArray(content)
  ? content.map(block => String((block as { text?: unknown } | null)?.text ?? '')).join('')
  : ''

export function register(on: On<Held>): void {
  let askedAt: number | undefined
  let waiting = false
  // Run by hand during the wait, the command is not run again: on a connected session it opens the
  // host's disconnect dialog.
  on('command.run', { command: 'remote-control' }, ($, e, next) => {
    waiting = false
    return next(e)
  }).catch(($, e, next) => next(e))
  on('session.append', { door: 'notice' }, async ($, e, next) => {
    const row = await next(e)
    if (e.agentId || !GIVEN_UP.test(textOf(e.message.content))) return row
    const now = await $.clock.now()
    if (askedAt !== undefined && now - askedAt < EVERY_MS) {
      $.ui.log(BY_HAND)
      return row
    }
    askedAt = now
    waiting = true
    $.clock.after(DELAY_MS, () => waiting && $.command.run({ command: 'remote-control' })
      .then(() => logLine($, 'remote-control', 'asked again after the host gave up'))
      .catch(async (err: unknown) => {
        $.ui.log(BY_HAND)
        await logLine($, 'remote-control', `refused: ${messageOf(err)}`)
      }))
    return row
  }).catch(async ($, e, next) => {
    await logLine($, 'remote-control', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
