// hooks/deck-beat.ts
// The machine's deck kept fresh while every session rests: its writers are the sessions' own hooks,
// so with no turn under way its stamp stopped, and its reader took the file for a frozen one
// (D3vDeck, past 3 minutes). Each session looks about once a minute and writes the deck only when its
// file is DECK_REFRESH_MS old, so one session writes it and the others read one file's date.
import { DECK_FILE, DECK_REFRESH_MS } from './deck.ts'
import { writeDeck } from './supervision.ts'
import { withDeadline, isDegradedPass } from './stop-gate.ts'
import { messageOf, type Host, type On, type Timer } from './host.ts'
import { dataDir, logLine } from './module-io.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui' | 'prompt' | 'clock'>

/** About a minute; not 60 s nor 59 s, the periods of the module's other timers, which their tests pick by it. */
export const DECK_BEAT_MS = 57_000
/** How long one write may take before it is given up, said in the log. */
const WRITE_BOUND_MS = 10_000

/** One look: the deck written again when its file is DECK_REFRESH_MS old or missing. Answers whether it was due. */
export async function beatDeck($: Held): Promise<boolean> {
  const path = `${await dataDir($)}/${DECK_FILE}`
  const writtenAt = await $.fs.stat(path).then(stat => stat.mtimeMs ?? 0, () => 0)
  if (await $.clock.now() - writtenAt < DECK_REFRESH_MS) return false
  if (isDegradedPass(await withDeadline(writeDeck($), WRITE_BOUND_MS))) await logLine($, 'deck-beat', `did not finish within ${WRITE_BOUND_MS} ms`)
  return true
}

/** What one session keeps: its timer, and whether a look is under way. */
type Memory = { timer: Timer | null; running: boolean }

/** One look at a time: a slow one is not joined by the next. */
async function beat($: Held, memory: Memory): Promise<void> {
  if (memory.running) return
  memory.running = true
  try {
    await beatDeck($)
  } catch (err) {
    await logLine($, 'deck-beat', messageOf(err))
  } finally {
    memory.running = false
  }
}

export function register(on: On<Held>): void {
  const memory: Memory = { timer: null, running: false }
  on('session.start', {}, async ($, e, next) => {
    memory.timer?.cancel()
    memory.timer = $.clock.every(DECK_BEAT_MS, () => void beat($, memory))
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'deck-beat', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
