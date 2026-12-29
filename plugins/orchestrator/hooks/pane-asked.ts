// hooks/pane-asked.ts
// The tab of /supervision a program outside the host asks for: the Stream Deck, whose key says « Questions » or
// « Décisions » and brings the terminal forward, asks the session's pane to be on that tab (`desk.sh show`). The
// host lets no program reach a module, so the request is a file of the data root, the same for every session and written
// over by the next request, which each session looks at PANE_ASKED_MS apart. The press is his word: it may open a
// coordinator's pane he had closed. Nothing is typed in the session.
import { showAskedTab } from './supervision.ts'
import { TAB_ORDER, type TabId } from './tabs.ts'
import { messageOf, type Host, type On, type Timer } from './host.ts'
import { dataDir, logLine } from './module-io.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui' | 'prompt' | 'clock'>

/** The request's file under the data root, which desk.py writes. */
export const PANE_ASKED_FILE = 'pane-asked.json'
/** Short, for he is looking at the terminal by then; no other timer of the module has this period. */
export const PANE_ASKED_MS = 450
/** Past it a request is no longer obeyed: a session that wakes with the Mac finds the last one there. */
export const PANE_ASKED_LIFE_MS = 10_000

export type PaneAsked = { session: string; tab: TabId; at: number }

/** The request a file's text holds, null when it holds none. */
export function parsePaneAsked(text: string): PaneAsked | null {
  try {
    const { session, tab, at } = JSON.parse(text) as Record<string, unknown>
    const known = TAB_ORDER.find(one => one === tab)
    return typeof session === 'string' && known !== undefined && typeof at === 'number' ? { session, tab: known, at } : null
  } catch {
    return null
  }
}

type Memory = { timer: Timer | null; running: boolean; seen: string; started: number | null }

/**
 * One look: a request not seen yet, meant for this session, fresh and written since the module started, is obeyed once.
 * It is taken up again at the next look where the session's name was not read in time.
 */
async function look($: Held, memory: Memory): Promise<void> {
  if (memory.running) return
  memory.running = true
  try {
    memory.started ??= await $.clock.now() - PANE_ASKED_MS
    const text = String(await $.fs.read(`${await dataDir($)}/${PANE_ASKED_FILE}`).catch(() => ''))
    if (text === memory.seen) return
    memory.seen = text
    const asked = parsePaneAsked(text)
    if (asked === null || asked.session !== await $.session.id()) return
    if (asked.at < memory.started || Math.abs(await $.clock.now() - asked.at) > PANE_ASKED_LIFE_MS) return
    if (!await showAskedTab($, asked.tab)) memory.seen = ''
  } catch (err) {
    await logLine($, 'pane-asked', messageOf(err))
  } finally {
    memory.running = false
  }
}

export function register(on: On<Held>): void {
  const memory: Memory = { timer: null, running: false, seen: '', started: null }
  on('session.start', {}, async ($, e, next) => {
    memory.timer?.cancel()
    memory.timer = $.clock.every(PANE_ASKED_MS, () => void look($, memory))
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'pane-asked', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
