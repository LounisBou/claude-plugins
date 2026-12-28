// hooks/turns.ts
// Each session's turn, kept in its shown file for the deck: whether one runs, since when, the last thing the operator asked
// it and its last answer. A program outside the host tells from it who works and who stopped, and reads a session with no tab
// opened. Those of a session of no role are copied, cut, to the machine whose coordinator pulls its row (remote-pull.ts).
import type { DeckTurn, DeckWords } from '../core/deck.ts'
import { fieldsOf, messageOf, type Host, type On } from './host.ts'
import { typedByOperator } from './models-guard.ts'
import { logLine } from './module-io.ts'
import { publishShown, refreshDeck } from './supervision.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'prompt' | 'ui'>

/** What is kept of a request, and of an answer. */
export const ASKED_CAP = 300
export const SAID_CAP = 1500

/** A text said, cut and without a control character but its line ends; null for one that says nothing. */
export function wordsOf(words: DeckWords | null, cap: number): DeckWords | null {
  if (words === null || !Number.isFinite(Date.parse(words.at))) return null
  const text = words.text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim()
  return text === '' ? null : { at: words.at, text: text.length > cap ? `${text.slice(0, cap - 1).trimEnd()}…` : text }
}

/** The turn of a session nothing was kept of: at a date the host's record is always later than, for a guess never to stand. */
const UNKNOWN: DeckTurn = { busy: false, since: new Date(0).toISOString(), asked: null, said: null }

/** The turn written with what changed of it, null for nothing. A failure is one log line, never the turn's. */
async function keep($: Held, change: (held: DeckTurn, now: string) => Partial<DeckTurn> | null): Promise<void> {
  try {
    const now = new Date().toISOString()
    await publishShown($, await $.session.id(), ({ turn }) => {
      const held = turn ?? UNKNOWN
      const changed = change(held, now)
      return changed && { turn: { ...held, ...changed } }
    })
  } catch (err) {
    await logLine($, 'turns', messageOf(err))
  }
}

export function register(on: On<Held>): void {
  // The latest turn started: a queued message's begins while the end of the one before still runs, and the session works on.
  let latest: unknown = null
  on('prompt.submit', {}, async ($, e, next) => {
    // A command typed alone asks the host, not the session.
    if (!e.agentId && typedByOperator(String(e.origin?.kind ?? '')) && !/^\s*\/\S+\s*$/.test(String(e.text ?? ''))) {
      await keep($, (_held, at) => {
        const asked = wordsOf({ at, text: String(e.text ?? '') }, ASKED_CAP)
        return asked && { asked }
      })
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'turns', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  on('turn.start', {}, async ($, e, next) => {
    if (!e.agentId) {
      latest = fieldsOf(e)?.['turnId'] ?? null
      await keep($, (held, since) => (held.busy ? null : { busy: true, since }))
      // Detached: the turn does not wait for the file others read.
      void refreshDeck($)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'turns', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })

  // Any end, one he interrupted included. The supervision writes the deck behind this hook.
  on('turn.complete', {}, async ($, e, next) => {
    if (!e.agentId) {
      const over = latest === null || latest === e.turnId
      await keep($, (held, at) => ({ said: wordsOf({ at, text: String(e.answer ?? '') }, SAID_CAP) ?? held.said, ...(over ? { busy: false, since: at } : {}) }))
    }
    return next(e)
  }).catch(async ($, e, next) => {
    await logLine($, 'turns', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
