// hooks/permission-wait.ts
// An agent parked on a permission dialog, told to its orchestrator as the dialog appears. The host
// raises the classic PermissionRequest as it is about to show the dialog; the ask `tool.check`
// announced for the call, bound to it by core's rule (permission-ask.ts), gives the call's id and the
// host's reason; the call's end (`tool.call`), or its loop's turn end, is the dialog's answer at the
// latest. One line per dialog, and one reminder when its call has not ended past the busy bound
// (stop-gate.ts NOTICE_TTL_MS): the host raises nothing at the operator's answer, and an approved call
// runs inside the same `tool.call`, so the reminder says the dialog may still wait or the call runs on,
// and the dialog is forgotten once reminded. The line is a side effect: the hook hands back what the chain beneath
// answered at once, and the relay runs after it, bounded and never awaited, so no read or send of it
// holds the dialog. Only the operator answers a dialog: they are pushed on their phone (the host's
// PushNotification) for an agent's and for an orchestrator's, and an orchestrator's row waits on them
// (supervision.ts), on the coordinator's pane, until the dialog is forgotten; so does an agent's, on its
// orchestrator's pane and the coordinator's. An auditor's, a coordinator's or a named session's of no role
// waits too, with no push and no line, for the « Décisions » tab (for-you-pane.ts): the last is the operator's own
// tab, which they may have left, or left on another machine (remote-session.ts). The module's
// one hook on `tool.check` is here, so an agent's removal ask is refused (removal-refusal.ts)
// before it is noted: a refused call shows no dialog.
import { NOTICE_TTL_MS, isDegradedPass, withDeadline } from './stop-gate.ts'
import { DIALOG_BLOCKS, endDialogWait, holdDialogWait, orchestratorOn, refreshDeck, selfOf } from './supervision.ts'
import { roleOf } from './session-name.ts'
import { logLine } from './module-io.ts'
import { askOfDialog, stableJson } from '../core/permission-ask.ts'
import { refuseRemoval } from './removal-refusal.ts'
import { dialogOf, fieldsOf, messageOf, type Caught, type Events, type Host, type On } from './host.ts'

// The bound on the relay of one line: the session's row, its orchestrator found, the send.
export const PERMISSION_BOUND_MS = 5000
// The room the target and the host's reason get on the line, each cut between words past it.
export const TARGET_ROOM = 120
export const REASON_ROOM = 200
// The asks and the dialogs the module remembers at once, the oldest dropped: a call that never ends leaves one.
export const ASKS_KEPT = 50
// The room of the phone notification: the host cuts a longer one.
const PUSH_ROOM = 200
// The host sends no push while it holds the person present, the last minute's input among its signs:
// asked again after that minute, while the dialog is open.
export const PUSH_AGAIN_MS = 60_000

// An ask `tool.check` announced for a call: its id, tool, loop (a subagent's id, undefined for the
// main one), arguments (core's stableJson) and the host's reason.
export type Ask = { readonly id: string; readonly tool: string; readonly agent: string | undefined; readonly input: string; readonly reason: string | null }
// A dialog shown: the ask it matched (`id` null when none did), its tool, loop and arguments, and the target the line names.
export type Dialog = { readonly id: string | null; readonly tool: string; readonly agent: string | undefined; readonly input: string; readonly target: string; readonly reason: string | null }
// `held`: the dialogs whose orchestrator's row waits on them, each with what ends that wait.
export type DialogMemory = { asks: Ask[]; open: Dialog[]; held: Map<Dialog, () => Promise<void>> }

export function newDialogMemory(): DialogMemory {
  return { asks: [], open: [], held: new Map() }
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

// What the call's arguments name plainly, on one line: a path, a command line, a URL, a skill, a
// pattern, or the first line of a question dialog's first question; '' when they name none.
export function dialogTarget(input: unknown): string {
  const args = fieldsOf(input) ?? {}
  const named = ['file_path', 'notebook_path', 'path', 'command', 'url', 'skill', 'pattern'].map(key => textOf(args[key])).find(value => value !== null)
  return (named ?? dialogOf(args).question.trim().split('\n')[0]!).replace(/\s+/g, ' ').trim()
}

// An http(s) URL's origin, which carries no credentials; null for anything else.
function originOf(text: string): string | null {
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
  } catch {
    return null
  }
}

/*
 * `text` within `room` characters, cut between words and never inside one: a secret in it is kept
 * whole or left out, so the transcripts' redaction, which matches whole values, still finds it. A
 * single word too long for the room is a path kept by its end (the file's name), a URL by its origin,
 * or left out.
 */
export function cutWords(text: string, room: number): string {
  if (text.length <= room) return text
  const space = text.lastIndexOf(' ', room - 2)
  if (space > 0) return `${text.slice(0, space)} …`
  if (/^[/~]\S*$/.test(text)) return `…${text.slice(text.length - room + 1)}`
  const origin = originOf(text)
  return origin !== null && origin.length < room ? `${origin}…` : '…'
}

// The ask a `tool.check` verdict is, kept: an `ask` on a real call (it has an id); anything else, nothing.
export function noteAsk(memory: DialogMemory, e: Events['tool.check'], verdict: unknown): void {
  const answer = fieldsOf(verdict)
  if (answer?.['decision'] !== 'ask' || typeof e.tool_use_id !== 'string') return
  memory.asks = [...memory.asks.filter(ask => ask.id !== e.tool_use_id), {
    id: e.tool_use_id, tool: e.tool, agent: e.agentId, input: stableJson(e.input), reason: textOf(answer['reason']),
  }].slice(-ASKS_KEPT)
}

/*
 * The dialog a request opens, or null for a second request in a dialog already open (the same tool,
 * loop and arguments, and no new ask for them). An ask matched by core's rule is a new call: a dialog
 * of the same arguments still remembered is one whose end the module did not see, and gives way.
 */
export function openDialog(memory: DialogMemory, tool: string, input: unknown, agent: string | undefined): Dialog | null {
  const key = stableJson(input)
  const same = (d: Dialog): boolean => d.tool === tool && d.agent === agent && d.input === key
  const ask = askOfDialog(memory.asks, tool, input, agent)
  if (ask === undefined && memory.open.some(same)) return null
  memory.asks = memory.asks.filter(kept => kept !== ask)
  const dialog: Dialog = { id: ask?.id ?? null, tool, agent, input: key, target: dialogTarget(input), reason: ask?.reason ?? null }
  memory.open = [...memory.open.filter(d => !same(d)), dialog].slice(-ASKS_KEPT)
  return dialog
}

// The call ended, so its dialog was answered: its ask and its dialog are forgotten, and so is a dialog
// no ask matched of the same tool and loop.
export function settleCall(memory: DialogMemory, e: Events['tool.call']): void {
  const id = typeof e['tool_use_id'] === 'string' ? e['tool_use_id'] : null
  const tool = String(e['tool'] ?? '')
  const agent = e.agentId
  memory.asks = memory.asks.filter(ask => ask.id !== id)
  memory.open = memory.open.filter(d => (d.id === null ? !(d.tool === tool && d.agent === agent) : d.id !== id))
}

// A loop's turn ended: none of its dialogs is still on screen, and none of its asks will be shown.
export function settleLoop(memory: DialogMemory, agent: string | undefined): void {
  memory.asks = memory.asks.filter(ask => ask.agent !== agent)
  memory.open = memory.open.filter(d => d.agent !== agent)
}

// What the dialog asks for, as every line names it.
const dialogWhat = (dialog: Dialog): string => (dialog.target === '' ? dialog.tool : `${dialog.tool} ${cutWords(dialog.target, TARGET_ROOM)}`)

// The line the orchestrator is sent; `reminder` for the one past the busy bound, which says only what
// is known then: the call has not ended, its dialog still open or the call running once approved.
export function dialogLine(agent: string, dialog: Dialog, tty: string | null, reminder = false): string {
  const hours = Math.floor(NOTICE_TTL_MS / 3_600_000)
  const minutes = Math.floor((NOTICE_TTL_MS % 3_600_000) / 60_000)
  const what = dialogWhat(dialog)
  const reason = dialog.reason === null ? '' : ` — ${cutWords(dialog.reason.replace(/\s+/g, ' ').trim().replace(/\.$/, ''), REASON_ROOM)}`
  const tab = tty === null ? '' : ` (${tty.replace(/^\/dev\//, '')})`
  if (reminder) {
    return `[module] ${agent}: the call that opened a permission dialog ${hours}h${String(minutes).padStart(2, '0')} ago has not ended: ${what}${reason}; its dialog may still wait in the operator's tab${tab}, or the call runs on`
  }
  return `[module] ${agent} waits on a permission dialog: ${what}${reason}; the operator answers it in its tab${tab}`
}

type Relay = Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session' | 'tool' | 'ui' | 'prompt'>

// The operator told on their phone: the host's own notification, which says when it sends none.
async function push($: Relay, memory: DialogMemory, dialog: Dialog, text: string, again = false): Promise<void> {
  if (!memory.open.includes(dialog)) return
  const answer = fieldsOf(await $.tool.call({ tool: 'PushNotification', message: cutWords(text, PUSH_ROOM), status: 'proactive' }))
  const result = fieldsOf(answer?.['result'])
  if (result?.['pushSent'] === true) return logLine($, 'supervision', 'permission: the operator was pushed')
  if (result?.['disabledReason'] === 'user_present') {
    $.clock.after(PUSH_AGAIN_MS, () => void push($, memory, dialog, text, true).catch(err => logLine($, 'supervision', `permission: ${messageOf(err)}`)))
  }
  if (!again) await logLine($, 'supervision', `permission: no push: ${String(answer?.['deny'] ?? result?.['disabledReason'] ?? answer?.['text'] ?? 'no answer')}`)
}

// A session's dialog still open: its row waits on the operator, until the dialog is no longer open. The deck is written
// at both, as the pane reads the row itself: a deck left to its beat shows a question a minute after its answer.
async function hold($: Relay, memory: DialogMemory, dialog: Dialog, name: string, pid: string | null): Promise<void> {
  const sessionId = await $.session.id()
  if (!memory.open.includes(dialog)) return
  const blocks = `${DIALOG_BLOCKS}${dialogWhat(dialog)}`
  const held = holdDialogWait($, sessionId, name, pid, blocks).catch(err => logLine($, 'supervision', `permission: the row was not held: ${messageOf(err)}`))
  memory.held.set(dialog, () => held.then(() => endDialogWait($, sessionId, blocks)).then(() => refreshDeck($)))
  await held
  void refreshDeck($)
}

// An orchestrator's dialog still open: its row waits on the operator, and the operator is pushed.
async function alert($: Relay, memory: DialogMemory, dialog: Dialog, name: string, pid: string | null): Promise<void> {
  await Promise.all([hold($, memory, dialog, name, pid), push($, memory, dialog, `${name} waits on a permission dialog: ${dialogWhat(dialog)}`)])
}

// The waits of the dialogs no longer open, ended; never awaited by the call or the turn that closed them.
function endWaits($: Relay, memory: DialogMemory): void {
  for (const [dialog, end] of memory.held) {
    if (memory.open.includes(dialog)) continue
    memory.held.delete(dialog)
    void end().catch(err => logLine($, 'supervision', `permission: the row's wait was not ended: ${messageOf(err)}`))
  }
}

/*
 * The line sent to the agent's orchestrator within the bound, nothing sent once it passed. An agent's
 * dialog pushes the operator as it appears, orchestrator found or not, and is given its reminder at
 * the busy bound as soon as its session is known to be an agent's, whatever becomes of the first line. An orchestrator's goes to the operator (alert); an auditor's,
 * a coordinator's or a named session's of no role holds its row alone. No other session's sends or arms anything; a failure is one log line.
 */
async function tell($: Relay, memory: DialogMemory, dialog: Dialog, bound: number, reminder: boolean): Promise<void> {
  let who = 'this session'
  const told = await withDeadline(async (signal: AbortSignal) => {
    const self = await selfOf($, await $.session.id())
    if (self.name && roleOf(self.name) === 'orchestrator') {
      who = self.name
      if (!signal.aborted) await alert($, memory, dialog, self.name, self.pid)
      return
    }
    const role = self.name ? roleOf(self.name) : null
    // A named session of no role is the operator's own, maybe on another machine: its row says it waits on them.
    if (self.name && (role === null || role === 'auditor' || role === 'coordinator')) {
      who = self.name
      if (!signal.aborted) await hold($, memory, dialog, self.name, self.pid)
      return
    }
    if (!self.name || role !== 'worker') return
    who = self.name
    if (!reminder) {
      // The operator too, and first: only they answer a dialog, and an orchestrator may be long to carry it to them.
      if (!signal.aborted) void push($, memory, dialog, `${self.name} waits on a permission dialog: ${dialogWhat(dialog)}`).catch(err => logLine($, 'supervision', `permission: ${messageOf(err)}`))
      // Its row waits on them too, so its orchestrator's pane and the coordinator's show the worker's name and the command.
      if (!signal.aborted) void hold($, memory, dialog, self.name, self.pid).catch(err => logLine($, 'supervision', `permission: ${messageOf(err)}`))
      $.clock.after(NOTICE_TTL_MS, () => {
        if (!memory.open.includes(dialog)) return
        // Reminded, forgotten: a call whose end the module missed holds no later request of the same arguments.
        memory.open = memory.open.filter(d => d !== dialog)
        void tell($, memory, dialog, bound, true).catch(err => logLine($, 'supervision', `permission: ${messageOf(err)}`))
      })
    }
    if (signal.aborted) return
    const to = await orchestratorOn($, self.tty, self.name, 'permission')
    if (!to) {
      await logLine($, 'supervision', `permission: no orchestrator found for ${self.name} on ${self.tty ?? 'an unknown tty'}`)
      return
    }
    if (signal.aborted) return
    const sent = await $.session.send({ to, text: dialogLine(self.name, dialog, self.tty, reminder) })
    if (!sent?.isDelivered) await logLine($, 'supervision', `permission: not delivered to ${typeof to === 'string' ? to : `session ${to.sessionId}`}: ${sent?.reason ?? 'no answer'}`)
  }, bound)
  if (isDegradedPass(told)) await logLine($, 'supervision', `permission: the line of ${who} did not go within ${bound} ms`)
}

const net = async ($: Relay, next: Caught): Promise<void> =>
  logLine($, 'supervision', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)

export function register(on: On<Relay>, bound: number = PERMISSION_BOUND_MS): void {
  const memory = newDialogMemory()
  on('tool.check', async ($, e, next) => {
    const verdict = await refuseRemoval($, e, await next(e))
    try {
      noteAsk(memory, e, verdict)
    } catch (err) {
      // An observer: the verdict stands, and the log says why the dialog will go without its reason.
      void logLine($, 'supervision', `permission: an ask was not kept: ${messageOf(err)}`)
    }
    return verdict
  }).catch(async ($, e, next) => {
    await net($, next)
    return next(e)
  })
  // A request a settings hook answered (a `decision` on the chain's answer) shows no dialog.
  on('classic.PermissionRequest', async ($, e, next) => {
    const answer = await next(e)
    try {
      if (fieldsOf(answer)?.['decision'] !== undefined) return answer
      const dialog = openDialog(memory, typeof e.tool_name === 'string' ? e.tool_name : '', e.tool_input, typeof e.agent_id === 'string' ? e.agent_id : undefined)
      if (dialog !== null) {
        void tell($, memory, dialog, bound, false).catch(err => logLine($, 'supervision', `permission: ${messageOf(err)}`))
      }
    } catch (err) {
      // An observer: the dialog goes on, and the log says why it was not told.
      void logLine($, 'supervision', `permission: a dialog was not told: ${messageOf(err)}`)
    }
    return answer
  }).catch(async ($, e, next) => {
    await net($, next)
    return next(e)
  })
  // Every call and every turn end, under the empty matcher: the host takes one hook without a matcher per event.
  on('tool.call', {}, async ($, e, next) => {
    try {
      return await next(e)
    } finally {
      settleCall(memory, e)
      endWaits($, memory)
    }
  }).catch(async ($, e, next) => {
    await net($, next)
    return next(e)
  })
  on('turn.complete', {}, async ($, e, next) => {
    try {
      return await next(e)
    } finally {
      settleLoop(memory, e.agentId)
      endWaits($, memory)
    }
  }).catch(async ($, e, next) => {
    await net($, next)
    return next(e)
  })
}
