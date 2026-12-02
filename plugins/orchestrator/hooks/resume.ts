// hooks/resume.ts
// A keeper's turn dead on the connection: the machine slept mid-response, or woke before its network.
// What was served into it (a to-do due, a watch's finding, a message) is counted told, and nothing else
// starts the session again: the module takes it up, RESUME_AFTER_MS after the dead turn, further apart
// while turns keep dying, one relaunch pending at most, until a turn ends otherwise. The failure is the
// host's own class of it, never its words. An agent's dead turn is its orchestrator's to take up (the
// stop the relay reports). A session stopped on his order, and the successor of a succession he holds,
// are sent nothing, both read when the relaunch is due.
import { logLine } from './module-io.ts'
import { standingDown } from './succession-standing.ts'
import { whoAmI } from './todo.ts'
import { DECLARATIONS, type Declarations } from './wait.ts'
import { messageOf, type Host, type On } from './host.ts'

type Held = Parameters<typeof whoAmI>[0] & Host<'prompt'>

/** The wait before each relaunch of dead turns in a row; the last one holds for every one after. */
export const RESUME_AFTER_MS = [60_000, 120_000, 300_000] as const

export const RESUME_TEXT = '[module] Your last turn died on an API error: the machine slept, or the network was away. Take your work up again now: '
  + 'serve what was due and what you were told meanwhile, and read again the sessions you follow.'

// The relaunches of one session: the one pending, the relaunches armed since a turn last ended
// otherwise, the turns started, which tells a dead turn another one has followed already, and the
// session's declared waits, a stop on his order among them.
type Memory = { pending: object | null; armed: number; turns: number; declarations: Declarations }

// One relaunch armed when none is: a timer no longer the one pending sends nothing.
async function arm($: Held, memory: Memory, sessionId: string, name: string): Promise<void> {
  if (memory.pending !== null) return
  const mine = {}
  memory.pending = mine
  const wait = RESUME_AFTER_MS[Math.min(memory.armed++, RESUME_AFTER_MS.length - 1)]!
  $.clock.after(wait, async () => {
    if (memory.pending !== mine) return
    memory.pending = null
    try {
      if (await $.session.id() !== sessionId) return
      // The successor of a succession he holds rests, and a stop on his order ends on his word alone.
      const held = await standingDown($, sessionId, async () => name)
      if (held || memory.declarations.standing()?.kind === 'stopped') {
        await logLine($, 'resume', `session ${sessionId} not relaunched: ${held ? 'its succession is held' : 'it stopped on his order'}`)
        return
      }
      const taken: unknown = await $.prompt.submit({ text: RESUME_TEXT })
      if (typeof taken === 'object' && taken !== null && 'drop' in taken && taken.drop) throw new Error(`the host dropped the relaunch: ${String(taken.drop)}`)
      await logLine($, 'resume', `session ${sessionId} relaunched`)
    } catch (err) {
      await logLine($, 'resume', messageOf(err))
      await arm($, memory, sessionId, name)
    }
  })
  await logLine($, 'resume', `session ${sessionId}: a turn died on the connection, relaunched in ${wait / 1000} s`)
}

export function register(on: On<Held>, declarations: Declarations = DECLARATIONS): void {
  const memory: Memory = { pending: null, armed: 0, turns: 0, declarations }

  on('classic.StopFailure', {}, async ($, e, next) => {
    try {
      if (!e.agent_id && e.error === 'server_error') {
        const turns = memory.turns
        const sessionId = await $.session.id()
        const me = await whoAmI($)
        if (me !== null && turns === memory.turns) await arm($, memory, sessionId, me.name)
      }
    } catch (err) {
      await logLine($, 'resume', messageOf(err))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resume', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // A turn runs: its own end says whether a relaunch is owed.
  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) {
      memory.pending = null
      memory.turns++
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resume', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId && e.reason !== 'error') {
      memory.pending = null
      memory.armed = 0
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'resume', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
