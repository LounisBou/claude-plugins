// What opened a turn, and how often its end was refused, read from the transcript's user entries:
// who sent the opening message (the operator, a plugin's module, another session, a task) and, for a
// module's, which of its messages it was. The cause is read from the message's first words, which are
// not kept; a message no pattern names is `other`, so a new or reworded one shows as such.

type Fields = Record<string, unknown>
const record = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {})

export interface Opening {
  readonly opened_by: 'operator' | 'module' | 'session' | 'task' | 'other'
  /** A module's message: which one. */
  readonly cause?: string
  /** Stop hooks' refusals to let the turn end. */
  readonly stop_refusals: number
}

const CAUSES: readonly (readonly [string, RegExp])[] = [
  ['todo-due', /^\[module\] (\d+ to-dos of your list are due|A to-do of your list is due)/],
  ['question-due', /^\[module\] (A question of the round is now due|\d+ questions of the round are now due)/],
  ['pr-event', /^\[module\] \S+#\d+ (merged|closed|is Ready)/],
  ['pr-attention', /^\[module\] \S+#\d+ (CI |en anomalie|is conflicting|lacks)/],
  ['memory', /^.{0,80}memory (alert|calm|critical)/],
  ['worker-messages', /^\[module\] What your workers sent/],
  ['worker-busy', /^\[module\] (Work|Review|Agent|Audit): .{0,120}? busy \S+ in one turn/],
  ['worker-closing', /^\[module\] (Work|Review|Agent|Audit): .{0,120}?\((\/dev\/ttys|row \d+ )/],
  ['row-closed', /^\[module\] row \d+ \(.{0,60}\) is closed/],
  ['auditor-watch', /^\[module\] You watch /],
  ['context-gate', /^\[module\] Your context is/],
  ['relief', /^\[orchestrator module\] Your context was compacted in place/],
  ['question', /^\[orchestrator module\] Your operator asks you, by \//],
  ['takeover', /^Your takeover is done/],
  ['api-error-resume', /^\[module\] Your last turn died/],
  ['terminal', /^TERMINAL /],
  ['workspace-sweep', /^\[module\] workspace sweep:/],
  ['settled-in-pane', /^\[module\] Settled in the pane/],
  ['command', /^<(local-command-caveat|command-name)>/],
]

const SENDERS: Readonly<Record<string, Opening['opened_by']>> = { human: 'operator', plugin: 'module', peer: 'session', 'task-notification': 'task' }

const causeOf = (message: string): string => {
  const head = message.replace(/^The [\w-]+ plugin sent a message:\n/, '').slice(0, 200)
  return CAUSES.find(([, pattern]) => pattern.test(head))?.[0] ?? 'other'
}

/** Gathers the user entries of a transcript and answers, for one prompt, what opened its turn. */
export function openings(): { add: (entry: Fields) => void; of: (prompt: string) => Opening | undefined } {
  /** The earliest message of each prompt: a reader of a tail may see a later one first. */
  const opened = new Map<string, { at: string; opening: Omit<Opening, 'stop_refusals'> }>()
  const refused = new Map<string, Set<string>>()
  return {
    add: entry => {
      const prompt = entry['promptId']
      const content = record(entry['message'])['content']
      const blocks = Array.isArray(content) ? content.map(record) : []
      if (typeof prompt !== 'string' || blocks.some(block => block['type'] === 'tool_result')) return
      const message = typeof content === 'string' ? content : blocks.map(block => (typeof block['text'] === 'string' ? block['text'] : '')).join('\n')
      if (message.startsWith('Stop hook feedback:')) {
        refused.set(prompt, (refused.get(prompt) ?? new Set()).add(String(entry['uuid'] ?? entry['timestamp'])))
        return
      }
      const at = typeof entry['timestamp'] === 'string' ? entry['timestamp'] : ''
      const known = opened.get(prompt)
      if (known !== undefined && known.at <= at) return
      const kind = record(entry['origin'])['kind']
      const by = SENDERS[typeof kind === 'string' ? kind : ''] ?? 'other'
      opened.set(prompt, { at, opening: by === 'module' ? { opened_by: by, cause: causeOf(message) } : { opened_by: by } })
    },
    of: prompt => {
      const found = opened.get(prompt)
      return found === undefined ? undefined : { ...found.opening, stop_refusals: refused.get(prompt)?.size ?? 0 }
    },
  }
}
