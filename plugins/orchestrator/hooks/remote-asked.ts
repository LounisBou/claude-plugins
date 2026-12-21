// hooks/remote-asked.ts
// A question asked with `ask` (question.ts) whose coordinator runs on another machine. Its owner is
// its asker's machine, whose module sends nothing there: the coordinator's machine reads the object
// over ssh (remote-pull.ts) and keeps it as a replica (the object with its `origin`) for the pane,
// and writes into the owner's inbox the acknowledgment of the seq it read. The operator's answer
// given on the replica, in the pane or by the coordinator's `settle`, travels back as a `reply`
// line written into that inbox: the owner applies it while the question is open, and its close,
// read at the next pull, delivers the answer on the replica. An answer written into the inbox waits
// for that close however long its asker is busy: it is no failure. One whose inbox could not be
// written is written again every ANSWER_RESEND_MS, ANSWER_SENDS times in all, then failed, said in
// the log and in the pane.
// The handlers' `$` is the supervision's.
import { roundEntryPath } from '../core/orchestration.ts'
import { updateOver } from '../core/store-io.ts'
import { currentSessionName, orchForm } from '../core/names.ts'
import { dataDir, logLine, storeIo } from './module-io.ts'
import { messageOf, type Host } from './host.ts'
import { askedAsEntry, parseAsked, readAsked, type Asked } from './question.ts'
import { ALREADY_ANSWERED, ANSWER_RESEND_MS, ANSWER_SENDS, closesItself, coordinatorReadsHere, readSessions, refreshLeftRow, selfOf, sessionKey, tellSettled } from './supervision.ts'
import { parseQ, parseQAck, qAckLine, qReplyLine, SSH_ADDRESS, type QAck, type QReply } from './remote-round.ts'
import { readInboxLines, sendOverSsh, TODO_INBOX_DIR } from './remote-pull.ts'
import { givenFields, settledMessage } from './settle.ts'
import { parseTodoLine, takeTodoLine, takeWaiting, whoAmI } from './todo.ts'

// The nouns the replicas and the replies hold: the supervision's.
type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'clock' | 'session' | 'ui' | 'prompt'>

async function pathOf($: Host<'env' | 'fs'>, id: string): Promise<string> {
  return roundEntryPath(await dataDir($), id)
}

// The answers a replica sends its owner: those given on its own machine.
const REPLICA_ANSWERS: readonly string[] = ['pane', 'coordinator']

/**
 * A replica failed as already answered that the pane draws no line for, the owner's close having been
 * delivered: one that keeps the words given here (`dropped`), the owner's tab having answered first, which
 * is no failure; or one an earlier release failed (only it wrote `tried`) whose owner closed with an answer
 * given on a replica, naming no tab: the answer given here, which that release did not keep to compare.
 */
export function closedWithOwnAnswer({ delivery, answer }: Asked): boolean {
  if (delivery?.reason !== ALREADY_ANSWERED) return false
  if (delivery.dropped !== undefined) return true
  return delivery.tried !== undefined && answer !== null && answer.tab === undefined && REPLICA_ANSWERS.includes(answer.by)
}

/**
 * A question owned here, written: while it is open and no coordinator runs on this machine, its
 * answer may come through the inbox, whose timer is armed. A replica arms nothing. Never throws: a
 * failure is a log line.
 */
export async function awaitAnswer($: Host<'plugin' | 'env' | 'fs' | 'process' | 'clock' | 'session'>, entry: Asked): Promise<void> {
  if (entry.origin !== undefined || !awaitsInbox(entry)) return
  try {
    // The timer's reading is the supervision's, which holds every noun it needs.
    if (!await coordinatorReadsHere($)) armInbox($ as Inboxing)
  } catch (err) {
    await logLine($, 'question', `${entry.id}: the inbox not armed: ${messageOf(err)}`)
  }
}

// --- the inbox the coordinator's machine writes over ssh (remote-pull.ts) -------------------------

// How often this machine's inbox is read while one of its questions is open and no coordinator runs
// here: an asker waiting on the operator ends no turn that would read it.
export const INBOX_EVERY_MS = 15_000

// The nouns the inbox's reader holds: an answer to this session's own question is submitted to it.
type Inboxing = Host<'plugin' | 'env' | 'fs' | 'process' | 'clock' | 'session' | 'ui' | 'prompt'>

// A question owned here, open: an answer to it may come through the inbox.
function awaitsInbox(entry: Asked): boolean {
  return entry.origin === undefined && entry.status === 'open'
}

// How often a session that keeps a list, its coordinator not on this machine, reads the inbox for the
// requests carried to it (todo.ts carryOverSsh) when none of its questions is open, however idle.
export const TODO_INBOX_EVERY_MS = 60_000

// The inbox's one timer: the period it was armed at, and its turn, so that one a shorter period
// replaced reads nothing when it fires.
let inboxTimer: { ms: number; turn: number } | null = null
let inboxTurn = 0
function armInbox($: Inboxing, ms = INBOX_EVERY_MS): void {
  if (inboxTimer !== null && inboxTimer.ms <= ms) return
  const turn = ++inboxTurn
  try {
    $.clock.after(ms, () => (inboxTimer?.turn === turn ? inboxTick($) : undefined))
    inboxTimer = { ms, turn }
  } catch {
    // A host with no timer: the turns' ends read the inbox.
  }
}

/** The inbox's timer forgotten, as at a module load. */
export function forgetInboxTimer(): void {
  inboxTimer = null
}

// The period this session reads the inbox at with no turn ending: INBOX_EVERY_MS while a question
// (its own when `session` is given) is open, TODO_INBOX_EVERY_MS for a session that keeps a list,
// none when the coordinator runs on this machine.
async function inboxPeriod($: Inboxing, session: string | null): Promise<number | null> {
  if (await coordinatorReadsHere($)) return null
  if ((await readAsked($)).some(entry => (session === null || entry.sender.session === session) && awaitsInbox(entry))) return INBOX_EVERY_MS
  return (await whoAmI($)) !== null ? TODO_INBOX_EVERY_MS : null
}

/** The inbox's timer armed when this session has a reason to read it: at its start and at each turn end. */
export async function armInboxDue($: Inboxing, session: string | null = null): Promise<void> {
  const ms = await inboxPeriod($, session)
  if (ms !== null) armInbox($, ms)
}

async function inboxTick($: Inboxing): Promise<void> {
  inboxTimer = null
  try {
    await readInbox($)
    await refreshLeftRow($)
    await armInboxDue($)
  } catch (err) {
    await logLine($, 'question', `inbox: ${messageOf(err)}`)
  }
}

/**
 * The lines the coordinator's machine wrote in this machine's inbox: a request recorded with `todo`
 * (todo.ts takeTodoLine), the acknowledgment of a push,
 * taken as one from the coordinator, and an answer given on a replica, applied as its reply. An
 * answer to a question another live session here asked is left for that session, which alone can
 * submit it to its own model; one to this session's question is submitted to it. Never throws.
 */
export async function readInbox($: Inboxing): Promise<void> {
  try {
    const own = await $.session.id()
    const live = await readSessions($)
    await readInboxLines($, async line => {
      const acked = parseQAck(line)
      if (acked !== null) {
        if (acked.of === 'asked') await receiveAskedAck($, acked)
        return true
      }
      const q = parseQ(line)
      if (q?.event.kind !== 'reply') {
        await logLine($, 'question', `inbox: a line that is neither an acknowledgment of a push nor a reply, dropped (${line.slice(0, 80)})`)
        return true
      }
      const asker = (await readAsked($)).find(entry => entry.id === q.id)?.sender.session ?? ''
      if (asker !== own && asker !== '' && sessionKey(asker) in live) return false
      const received = await receiveReply($, q.id, q.event.reply)
      // Not applied (its question's file locked or not written): left for the next reading.
      if ('unapplied' in received) return false
      // Not awaited: the host holds a prompt submitted over a running turn until that turn ends, and
      // this reading, the timer's, would stay under it with its line claimed, the next answers unread
      // and their questions open on this machine (their asker's ✋ kept) for the turn's length.
      if ('readable' in received) void Promise.resolve($.prompt.submit({ text: received.readable })).catch((err: unknown) => logLine($, 'question', `the answer to ${q.id} not submitted: ${messageOf(err)}`))
      return true
    })
    // The requests carried with `todo`, in a directory of their own (TODO_INBOX_DIR).
    await readInboxLines($, async line => {
      const request = parseTodoLine(line)
      if (request !== null) return takeTodoLine($, request)
      await logLine($, 'todo', `inbox: a line that is no request, dropped (${line.slice(0, 80)})`)
      return true
    }, Date.now(), TODO_INBOX_DIR)
    // Those kept waiting on this machine for a name that runs here now.
    await takeWaiting($)
  } catch (err) {
    await logLine($, 'question', `inbox: ${messageOf(err)}`)
  }
}

/**
 * The owner's object received on the coordinator's machine, its line consumed whatever it holds: one
 * that parses is written as the replica, with where it came from, when its `seq` is newer than the
 * replica's, and acknowledged. An answer given here still on its way to the owner is kept over an
 * open push; a close the owner made is told to the coordinator here when it was shown the question.
 * `acked` is called once the acknowledgment reached the owner.
 */
export async function receiveAsked($: Held, from: string, object: Record<string, unknown>, acked: () => void = () => undefined): Promise<{ consumed: string }> {
  const asked = parseAsked(JSON.stringify(object))
  if (asked === null || asked.origin !== undefined || asked.replica !== undefined) {
    await logLine($, 'question', `a remote question asked with ask was refused (${String(object['id'])})`)
    return { consumed: 'orchestrator: a malformed remote question asked with ask, refused' }
  }
  let owned = false
  // Held in an object: what the store's callback sets is read after it.
  const seen: { written: Asked | null; closed: Asked | null } = { written: null, closed: null }
  try {
    await updateOver(storeIo($), await pathOf($, asked.id), current => {
      const held = current === undefined ? null : parseAsked(current)
      // A file here that is no replica of that machine's (this machine's own question, or one it cannot read) is never overwritten.
      // Any session of the owner's machine pushes, from its own address: the replica follows the last one.
      owned = current !== undefined && (held === null || held.origin === undefined || held.origin.machine !== asked.sender.machine)
      if (owned || (held !== null && held.seq >= asked.seq)) return undefined
      const pending = held?.delivery?.state === 'pending' || held?.delivery?.state === 'sent'
      const keeps = asked.status === 'open' && pending
      // Read over ssh, the owner's close is the only acknowledgment of an answer sent from here, and
      // it may come after the sends ran out: it settles that failure too.
      const ssh = SSH_ADDRESS.test(from)
      const unheard = ssh && held?.delivery?.state === 'failed' && held.delivery.reason === noAcknowledgment()
      const settles = pending || unheard
      // An open push after that failure takes the answer off the replica: the delivery keeps it for the close.
      const dropped = unheard && asked.status === 'open' && held!.answer !== null
        ? { text: held!.answer.text, at: held!.answer.at } : undefined
      const given = held?.answer ?? held?.delivery?.dropped
      // Closed by its owner with other words while the answer given here was on its way: that one lost.
      // The same words given twice differ by their `at`, and the owner applies whichever it reads first;
      // given in a tab, their text carries the tab and the time around them (settle.ts).
      const lost = settles && asked.status !== 'open' && saidIn(asked.answer) !== saidIn(given)
      // By session, the owner's acknowledgment says it, but a close the replica cannot send back (its
      // asker's own) leaves no send to be acknowledged: it settles the answer itself.
      const applied = settles && !lost && asked.status !== 'open' && (ssh || !REPLICA_ANSWERS.includes(asked.answer?.by ?? ''))
      // The words given here that lost are kept in the delivery (`dropped`): the owner's close replaces them
      // on the replica, and the pane draws no failure for a question its owner's tab answered.
      const lostWords = held?.answer != null ? { text: held.answer.text, at: held.answer.at } : held?.delivery?.dropped
      const delivery = lost ? { ...held!.delivery!, state: 'failed' as const, at: new Date().toISOString(), reason: ALREADY_ANSWERED, ...(lostWords !== undefined ? { dropped: lostWords } : {}) }
        : applied ? delivered(held!.delivery!) : dropped ? { ...held!.delivery!, dropped } : held?.delivery
      const { claimed: _claimed, ...unclaimed } = asked
      const next: Asked = {
        ...(keeps ? { ...unclaimed, status: held!.status, answer: held!.answer } : asked),
        origin: { machine: asked.sender.machine, address: from },
        ...(delivery !== undefined ? { delivery } : {}),
      }
      seen.written = next
      // A pushed answer naming a tab closes a replica shown as open: it is told, whatever its `by` says of where it was given.
      seen.closed = held?.status === 'open' && next.status !== 'open' && (next.answer?.tab !== undefined || !REPLICA_ANSWERS.includes(next.answer?.by ?? '')) ? next : null
      return `${JSON.stringify(next)}\n`
    })
  } catch (err) {
    await logLine($, 'question', `the replica of ${asked.id} not written: ${messageOf(err)}`)
    return { consumed: 'orchestrator: a remote question asked with ask, not written' }
  }
  if (owned) {
    await logLine($, 'question', `a remote push of ${asked.id} from ${asked.sender.machine} meets a question here that is no replica of that machine's, ignored`)
    return { consumed: 'orchestrator: a remote push of a question owned here, ignored' }
  }
  if (await ack($, from, { id: asked.id, seq: asked.seq, of: 'asked' })) acked()
  const done = seen.closed
  if (done !== null && done.answer !== null && await closesItself($, done.id)) {
    const text = done.status === 'withdrawn' ? `withdrawn: ${done.answer.text}` : done.answer.text
    const { by, at, tab } = done.answer
    await tellSettled($, [{ entry: askedAsEntry(done), answer: { text, by, at, ...(tab !== undefined ? { tab } : {}) } }])
  }
  if (seen.written !== null) {
    await logLine($, 'question', `the replica of ${asked.id} from ${asked.sender.machine} now at ${asked.seq}`)
    $.ui.invalidate('ui.render')
  }
  return { consumed: 'orchestrator: a remote question asked with ask, replicated' }
}

/**
 * A replica an earlier release wrote from a peer push keeps that peer's address, which no write of an
 * answer reaches now: an open question of its machine read by the pull gives it the machine's `ssh:`
 * address, nothing else changed, whatever their seqs. Never throws: a failure is a log line.
 */
export async function readdressReplica($: Held, from: string, asked: Asked): Promise<void> {
  if (asked.status !== 'open' || !SSH_ADDRESS.test(from)) return
  const path = await pathOf($, asked.id)
  const stale = (held: Asked | null): held is Asked & { origin: NonNullable<Asked['origin']> } =>
    held?.origin !== undefined && held.origin.machine === asked.sender.machine && held.origin.address !== from && !SSH_ADDRESS.test(held.origin.address)
  if (!stale(parseAsked(String(await $.fs.read(path).catch(() => ''))))) return
  try {
    let moved = false
    await updateOver(storeIo($), path, current => {
      const held = current === undefined ? null : parseAsked(current)
      if (!stale(held)) return undefined
      moved = true
      return `${JSON.stringify({ ...held, origin: { ...held.origin, address: from } })}\n`
    })
    if (moved) await logLine($, 'question', `the replica of ${asked.id}, pushed by an earlier release, now answers to ${from}`)
  } catch (err) {
    await logLine($, 'question', `the replica of ${asked.id} not given its machine's address: ${messageOf(err)}`)
  }
}

/**
 * The coordinator's acknowledgment of the seq it read over ssh, on the owner's machine, from its
 * inbox, which only the coordinator's machine writes: that seq stands as the replica's state, so
 * that the next pull reads nothing it holds already.
 */
export async function receiveAskedAck($: Held, ack: QAck): Promise<{ consumed: string }> {
  let taken = false
  try {
    await updateOver(storeIo($), await pathOf($, ack.id), current => {
      const now = current === undefined ? null : parseAsked(current)
      if (now === null || now.origin !== undefined) return undefined
      const at = new Date().toISOString()
      if (now.seq === ack.seq && now.replica?.seq !== ack.seq) {
        taken = true
        return `${JSON.stringify({ ...now, replica: { seq: ack.seq, state: 'acked', attempts: 0, at } })}\n`
      }
      if (now.replica?.seq !== ack.seq) return undefined
      const { reason: _reason, ...replica } = now.replica
      taken = true
      return `${JSON.stringify({ ...now, replica: { ...replica, state: 'acked', at } })}\n`
    })
  } catch (err) {
    await logLine($, 'question', `the acknowledgment of ${ack.id} not written: ${messageOf(err)}`)
  }
  if (!taken) await logLine($, 'question', `an acknowledgment of ${ack.id} at ${ack.seq} matches no question here`)
  return { consumed: 'orchestrator: an acknowledgment of the coordinator\'s read, recorded' }
}

/**
 * The operator's answer or the coordinator's withdrawal given on the replica's machine, read by the
 * owner from its inbox: applied while the question is open, and told to its asker — this session's
 * model, by the readable line, or its asker's session by a message. Settled first here, or the same
 * reply read again: applied nowhere; the owner's state, read at the next pull, says which answer
 * stands. One whose write failed is `unapplied`: its line stays in the inbox, read again.
 */
export async function receiveReply($: Held, id: string, reply: QReply): Promise<{ consumed: string } | { readable: string } | { unapplied: string }> {
  // Held in an object: what the store's callback sets is read after it.
  const seen: { held: Asked | null; applied: Asked | null } = { held: null, applied: null }
  try {
    await updateOver(storeIo($), await pathOf($, id), current => {
      const entry = current === undefined ? null : parseAsked(current)
      seen.held = entry
      if (entry === null || entry.origin !== undefined || entry.status !== 'open') return undefined
      const { claimed: _claimed, ...rest } = entry
      // The coordinator's machine held the question at its seq, which stands as its replica's state,
      // so that its close is read there at the next pull.
      const replica = entry.replica ?? { seq: entry.seq, state: 'acked' as const, attempts: 0, at: new Date().toISOString() }
      seen.applied = { ...rest, replica, status: reply.status, answer: { text: reply.text, by: reply.by, at: reply.at, settler: reply.settler, ...givenFields(reply.text) }, seq: entry.seq + 1 }
      return `${JSON.stringify(seen.applied)}\n`
    })
  } catch (err) {
    await logLine($, 'question', `the remote reply to ${id} not applied, left in the inbox for the next reading: ${messageOf(err)}`)
    return { unapplied: messageOf(err) }
  }
  const was = seen.held
  const done = seen.applied
  if (was === null || was.origin !== undefined) {
    await logLine($, 'question', `a remote reply to ${id} matches no question asked here`)
    return { consumed: 'orchestrator: a remote reply to no question here, dropped' }
  }
  if (done === null) {
    const again = was.answer?.at === reply.at && was.answer.text === reply.text && was.answer.by === reply.by
    if (!again) await logLine($, 'question', `a remote reply to ${id} crossed its close here: its close, read at the next pull, says it answered first`)
    return { consumed: again ? 'orchestrator: a remote reply received already' : 'orchestrator: a remote reply to a question settled here first' }
  }
  await logLine($, 'question', `${id} ${done.status} on the coordinator's machine by ${reply.settler}`)
  const text = settledMessage(done, { session: '', name: reply.settler, role: 'coordinator' })
  const own = await $.session.id()
  if (done.sender.session !== '' && done.sender.session === own) return { readable: text }
  // A successor of the asker's name takes this delivery: no message reaches its own sender, so with
  // the asker gone its model reads the answer here.
  let successor = false
  try {
    // A name that cannot be read makes no successor: the answer still goes to the asker by message.
    successor = await selfOf($, own).then(self => bare(self.name ?? '') === bare(done.sender.name), () => false)
    const live = done.sender.session !== '' && sessionKey(done.sender.session) in await readSessions($)
    if (live || !successor) {
      const sent = await $.session.send({ to: live ? { sessionId: done.sender.session } : currentSessionName(done.sender.name), text })
      if (sent?.isDelivered) return { consumed: 'orchestrator: a remote reply, applied and sent to its asker' }
      await logLine($, 'question', `the remote answer to ${id} was not delivered to ${done.sender.name}: ${sent?.reason ?? 'no answer'}`)
    }
  } catch (err) {
    await logLine($, 'question', `the remote answer to ${id} was not delivered to ${done.sender.name}: ${messageOf(err)}`)
  }
  return successor ? { readable: text } : { consumed: 'orchestrator: a remote reply, applied and sent to its asker' }
}

// A session's name as two spellings of it compare: no reference, no former « Orch : ».
const bare = (name: string): string => currentSessionName(orchForm(name))

/**
 * One write of the answer a replica holds into the inbox of its owner's machine, at the address its
 * last read came from (`ssh:<machine>`). The delivery is written `sent` with one more attempt, the
 * refusal kept as its reason, while it is still the one this write moves. Answers the refusal, or null.
 */
export async function sendReply($: Held, id: string): Promise<string | null> {
  const path = await pathOf($, id)
  let read = ''
  try {
    read = String(await $.fs.read(path))
  } catch (err) {
    await logLine($, 'question', `the answer to ${id} not sent: its replica could not be read (${messageOf(err)})`)
    return `its replica could not be read: ${messageOf(err)}`
  }
  const entry = parseAsked(read)
  const was = entry?.delivery
  // Only an answer given here, still on its way: one its owner's close replaced is not sent back to it.
  if (entry === null || entry.origin === undefined || entry.answer === null || !REPLICA_ANSWERS.includes(entry.answer.by) || (was?.state !== 'pending' && was?.state !== 'sent')) {
    await logLine($, 'question', `the answer to ${id} not sent: no answer given here waits to go`)
    return 'no answer given here waits to go'
  }
  const reply: QReply = {
    status: entry.status === 'withdrawn' ? 'withdrawn' : 'answered', text: entry.answer.text,
    by: entry.answer.by === 'coordinator' ? 'coordinator' : 'pane', at: entry.answer.at, settler: entry.answer.settler,
  }
  const reason = await sendOverSsh($, entry.origin.address, qReplyLine(id, entry.seq, reply), id).catch((err: unknown) => messageOf(err))
  const delivery = {
    state: 'sent' as const, at: new Date().toISOString(), attempts: Math.min(was.attempts + 1, ANSWER_SENDS), ...(reason === null ? {} : { reason }),
    ...(was.tried ? { tried: was.tried } : {}), ...(was.again ? { again: true as const } : {}),
  }
  try {
    await updateOver(storeIo($), path, current => {
      const now = current === undefined ? null : parseAsked(current)
      return now?.delivery?.state === was.state && now.delivery.attempts === was.attempts ? `${JSON.stringify({ ...now, delivery })}\n` : undefined
    })
  } catch (err) {
    await logLine($, 'question', `the send of the answer to ${id} not written: ${messageOf(err)}`)
  }
  // A refusal repeated is said once, not at every write.
  if (reason !== null && reason !== was.reason) await logLine($, 'question', `the answer to ${id} was not delivered to ${entry.sender.name} on ${entry.origin.machine}: ${reason}`)
  return reason
}

/**
 * The replicas' answers on their way, read at each round wake. One written into its owner's inbox
 * waits there for the owner's close, read at a pull, however long its asker is busy: it is neither
 * written again nor failed. One not written yet, or whose write was refused, is written again
 * ANSWER_RESEND_MS after the last try, then failed after ANSWER_SENDS tries.
 */
export async function resendReplies($: Held, now: number = Date.now()): Promise<void> {
  for (const entry of await readAsked($)) {
    const delivery = entry.delivery
    if (entry.origin === undefined || delivery === undefined || (delivery.state !== 'pending' && delivery.state !== 'sent')) continue
    if (delivery.state === 'sent' && delivery.reason === undefined) continue
    if (now - Date.parse(delivery.at) < ANSWER_RESEND_MS) continue
    try {
      if (delivery.attempts < ANSWER_SENDS) {
        await sendReply($, entry.id)
        continue
      }
      const reason = noAcknowledgment()
      let written = false
      await updateOver(storeIo($), await pathOf($, entry.id), current => {
        const read = current === undefined ? null : parseAsked(current)
        written = read?.delivery?.state === delivery.state && read.delivery.attempts === delivery.attempts
        const kept = { ...(delivery.tried === undefined ? {} : { tried: delivery.tried }), ...givenSeq(delivery) }
        return written ? `${JSON.stringify({ ...read, delivery: { state: 'failed', at: new Date().toISOString(), attempts: delivery.attempts, reason, ...kept } })}\n` : undefined
      })
      if (!written) continue
      await logLine($, 'question', `the answer to ${entry.id} on ${entry.origin.machine} failed: ${reason}`)
      $.ui.invalidate('ui.render')
    } catch (err) {
      await logLine($, 'question', `the answer to ${entry.id} not sent again: ${messageOf(err)}`)
    }
  }
}

// The failure of an answer none of whose writes reached its owner's inbox (read at a call:
// supervision.ts, which holds ANSWER_SENDS, imports this file).
const noAcknowledgment = (): string => `no acknowledgment after ${ANSWER_SENDS} sends`

// His words in an answer: those he gave in a tab, without the tab and the time its text words around them.
function saidIn(answer: { text: string } | null | undefined): string | undefined {
  return answer === null || answer === undefined ? undefined : givenFields(answer.text).typed ?? answer.text
}

// The seq a replica's answer was given at (settle.ts), kept by a delivery rebuilt for it.
function givenSeq(was: NonNullable<Asked['delivery']>): { seq?: number } {
  return was.seq === undefined ? {} : { seq: was.seq }
}

// A delivery written delivered, the refusal it kept dropped, as an acknowledgment writes it.
function delivered(was: NonNullable<Asked['delivery']>): NonNullable<Asked['delivery']> {
  const { reason: _reason, refused: _refused, ...kept } = was
  return { ...kept, state: 'delivered', at: new Date().toISOString() }
}

// The acknowledgment of a read written into the owner's inbox (`ssh:<machine>`): whether it was written.
async function ack($: Held, to: string, ack: QAck): Promise<boolean> {
  try {
    const refused = await sendOverSsh($, to, qAckLine(ack), ack.id)
    if (refused === null) return true
    await logLine($, 'question', `the acknowledgment of the ${ack.of} of ${ack.id} was not written for ${to}: ${refused}`)
  } catch (err) {
    await logLine($, 'question', `the acknowledgment of the ${ack.of} of ${ack.id} was not written: ${messageOf(err)}`)
  }
  return false
}
