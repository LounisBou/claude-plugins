// hooks/remote-pull.ts
// The questions asked with `ask` on another machine, carried whatever account each session
// runs on. The host reaches only the sessions of its own account, by name and by a Remote Control
// address alike (measured for row 582: a `bridge:` send from another account is refused « session not
// found »), so a session's send reaches no coordinator on another account. The coordinator's
// machine reaches every remote one over the ssh its views already use (remote-machines.json): at
// each reading of its round it reads there the owner's objects whose push it has not acknowledged,
// and those it holds that carry no push state, and takes each as a push from `ssh:<machine>`
// (receiveAsked). Its lines to the owner — the acknowledgment of a push, the answer given on a
// replica — are written as files in the owner's inbox (`round/inbox/` under the data root the
// question was read under), which the owner's module reads at its turn ends and on a timer while
// one of its questions is open (readInbox). The coordinator learns that an answer it sent there
// was applied from the owner's next object, closed with that answer. The same read takes the rows
// its orchestrators left under that root (`left-rows/`), stored as rows received (keepRows), their
// closing proposals (`left-entries/`), entered in the round here (enterLeftEntry), and the lines its
// sessions left for this machine (`left-lines/`, leaveLine), taken by their holder here.
// The handlers' `$` is the supervision's.
import { ROUND_DIR, roundEntryPath } from '../core/orchestration.ts'
import { CHILD_CWD, dataDir, logLine, stateDir, writeAtomic } from './module-io.ts'
import { messageOf, type Host, type ProcessRunResult } from './host.ts'
import { MACHINES_FILE, parseMachines } from './remote-view.ts'
import { OPQ_DIR, parseRemoteCopy, remoteCopyFile } from './op-question-format.ts'
import { parseAsked, type Asked } from './question.ts'
import { readdressReplica, receiveAsked } from './remote-asked.ts'
import { isRemoteStale, parseLeftShown, parseLeftWorkers, parseRemoteRow, REMOTE_STALE_AFTER_MS, ROW_MARKER, ROWS_LEFT_DIR, seenKey, SHOWN_LEFT_DIR, WORKERS_LEFT_DIR } from './remote-row.ts'
import { ASKED_CAP, SAID_CAP, wordsOf } from './turns.ts'
import { keepRemoteSessions, parseSessionLine, SESSION_LINE, SESSIONS_READ, SHOWN_LINE as SESSION_SHOWN_LINE, WAIT_LINE as SESSION_WAIT_LINE, type RemoteSession, type SessionAsks } from './remote-session.ts'
import { endGoneRows, enterLeftEntry, keepRemoteRow, keepRemoteShown, keepRemoteWorkers, parseShown, parseWaitRecord, storeOf, withdrawTakenBack } from './supervision.ts'
import { askedId, SSH_ADDRESS } from './remote-round.ts'
import { carryWaiting, parseMessageLine, parseTodoLine, rowHere, takeMessage, takeTodoLine } from './todo.ts'

// The address of an owner's machine reached over ssh (SSH_ADDRESS, remote-round.ts), from its label.
export const sshAddress = (machine: string): string => `ssh:${machine.toLowerCase()}`

// The directory of the inbox under the round, and the suffix of its files.
export const INBOX_DIR = 'inbox'
// The directory of the requests carried with `todo` (todo.ts todoLine), read by the same reader: a
// module of an earlier release lists only INBOX_DIR, and drops and removes a line it does not know.
export const TODO_INBOX_DIR = 'todo-inbox'
const INBOX_SUFFIX = '.line'
// A file a reader claimed (renamed to `.taken-<ms>-<tag>-<name>`) and never put back nor removed
// past this age: its reader is gone, the line is put back for the next one.
export const TAKEN_BOUND_MS = 60_000
const TAKEN = /^\.taken-(\d+)-[0-9a-z]*-(.+)$/

// How often a machine's round is read, and how long a read or a write may take; a machine that did
// not answer is read again after a wait doubled at each failure, up to the cap. The whole pull of a
// wake is bounded (PULL_BOUND_MS): past it the wake goes on, and no other pull starts meanwhile.
export const PULL_EVERY_MS = 30_000
export const PULL_CAP_MS = 10 * 60 * 1000
const SSH_TIMEOUT_MS = 20_000
export const PULL_BOUND_MS = 25_000

const SSH = '/usr/bin/ssh'
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10'] as const
// The remote command: a POSIX shell reading its script on its standard input. The user's login
// shell only starts it, so its own rules never apply to the script: zsh aborts a command list on a
// glob that matches nothing (measured on a remote machine, in review).
export const REMOTE_SHELL = '/bin/sh -s'

// The head of a line holding a row an orchestrator left under its data root (supervision.ts leaveRow).
const ROW_LINE = '@row '
// The head of a line holding what an orchestrator's session shows the pane, left beside its row (supervision.ts leaveShown).
const SHOWN_LINE = '@shown '
// The head of a line holding what an orchestrator's workers show the pane, left beside its row (supervision.ts leaveWorkers).
const WORKERS_LINE = '@workers '
// Where an orchestrator leaves its closing proposal for the coordinator's machine, under its data
// root, one file per entry (supervision.ts leaveProposal); the head of its line in a read.
export const ENTRIES_LEFT_DIR = 'left-entries'
const ENTRY_LINE = '@entry '
// Where a session leaves a line for the coordinator's machine, under its data root, one file per
// line (leaveLine); the head of its line in a read, followed by its file's name.
export const LINES_LEFT_DIR = 'left-lines'
const LINE_LINE = '@line '
const LEFT_NAME = /^[A-Za-z0-9._-]+\.line$/
// The head of a line of the operator's questions store there (op-question-format.ts): the lines of
// its two latest month files, the last OPQ_LINES of each and every earlier one still open, kept here
// for the questions pane.
const OPQ_LINE = '@opq '
// Said for each root before them: the read looked there, with no line when none is there.
const OPQ_MARK = '@opq-read'
const OPQ_LINES = 50
// As JSON.stringify writes an open line; inside his words the quotes are escaped, so it matches none.
const OPQ_OPEN = '"status":"open"'
// An awk program, in file order: a line is rewritten in place, so an old open one keeps its place.
const OPQ_PICK = `{ l[NR] = $0 } END { for (i = 1; i <= NR; i++) if (i > NR - ${OPQ_LINES} || index(l[i], ${JSON.stringify(OPQ_OPEN)})) print "${OPQ_LINE}" l[i] }`

// What tells that a question was written or changed on the owner's machine: a checksum of the listing
// of its round objects, under every module root as the read finds them. A read says it first, on a
// line headed SIG_LINE, so that it is never newer than the objects read after it.
const SIG_LINE = '@sig '
const SIG = /^[0-9]+ [0-9]+$/
const SIG_FN = [
  'sig() { for r in "$HOME"/.claude*/claude-orchestrator; do',
  '[ -d "$r" ] || continue;',
  'p=$(cd -P "$r" && pwd) || continue;',
  `d=$(sed -n 's/.*"dir"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$p/data-root.json" 2>/dev/null);`,
  '[ -n "$d" ] && p=$d;',
  `ls -l "$p"/${ROUND_DIR}/q-*.json 2>/dev/null;`,
  'done | cksum; };',
].join(' ')
// How long one wait stays on the owner's machine, read there every second, and how long its ssh may
// take: a question asked there ends it at once, and the coordinator's machine reads the round then
// rather than at its next PULL_EVERY_MS.
export const WATCH_WAIT_S = 28
const WATCH_TIMEOUT_MS = (WATCH_WAIT_S + 15) * 1000
export const WATCH_CHANGED = 'changed'

/** The wait run on the owner's machine: it ends, saying WATCH_CHANGED, once its round is no longer the one read as `sig`. */
export function watchScript(sig: string): string {
  return `${SIG_FN} i=0; while [ "$i" -lt ${WATCH_WAIT_S} ]; do [ "$(sig)" = ${quoted(sig)} ] || { echo ${WATCH_CHANGED}; exit 0; }; sleep 1; i=$((i+1)); done; echo same\n`
}

/*
 * The read run on the owner's machine: each module root of the user's config directories once (two
 * config directories may share one through a link), its data root where its data-root file names
 * one, then a line `@root <path>`, each round object on a line of its own, and each row left there
 * on a line headed ROW_LINE, each entry left there on a line headed ENTRY_LINE, and each line left
 * there headed LINE_LINE and its file's name, each live session of no role of its store headed
 * SESSION_LINE and its id with what it waits on the operator for, and the latest lines of its questions store headed
 * OPQ_LINE, last: an output the host cuts loses them before a round object.
 */
export const PULL_COMMAND = [
  `${SIG_FN} echo "${SIG_LINE}$(sig)";`,
  'seen=;',
  'for r in "$HOME"/.claude*/claude-orchestrator; do',
  '[ -d "$r" ] || continue;',
  'p=$(cd -P "$r" && pwd) || continue;',
  `d=$(sed -n 's/.*"dir"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$p/data-root.json" 2>/dev/null);`,
  '[ -n "$d" ] && p=$d;',
  'case " $seen " in *" $p "*) continue;; esac;',
  'seen="$seen $p";',
  'echo "@root $p";',
  `for f in "$p"/${ROUND_DIR}/q-*.json; do [ -f "$f" ] && { cat "$f"; echo; }; done;`,
  `for f in "$p"/${ROWS_LEFT_DIR}/*.json; do [ -f "$f" ] && { printf '%s' '${ROW_LINE}'; cat "$f"; echo; }; done;`,
  `for f in "$p"/${SHOWN_LEFT_DIR}/*.json; do [ -f "$f" ] && { printf '%s' '${SHOWN_LINE}'; cat "$f"; echo; }; done;`,
  `for f in "$p"/${WORKERS_LEFT_DIR}/*.json; do [ -f "$f" ] && { printf '%s' '${WORKERS_LINE}'; cat "$f"; echo; }; done;`,
  `for f in "$p"/${ENTRIES_LEFT_DIR}/*.json; do [ -f "$f" ] && { printf '%s' '${ENTRY_LINE}'; cat "$f"; echo; }; done;`,
  `for f in "$p"/${LINES_LEFT_DIR}/*${INBOX_SUFFIX}; do [ -f "$f" ] && { printf '${LINE_LINE}%s ' "\${f##*/}"; cat "$f"; echo; }; done;`,
  SESSIONS_READ,
  `echo '${OPQ_MARK}';`,
  `ls "$p"/${OPQ_DIR}/*.jsonl 2>/dev/null | tail -n 2 | while IFS= read -r f; do awk '${OPQ_PICK}' "$f"; done;`,
  'done; true',
].join(' ')

/** The ssh of a read or a write on `dest`: its script goes on the standard input. */
export function sshArgv(dest: string): string[] {
  return [SSH, ...SSH_OPTIONS, dest, REMOTE_SHELL]
}

// A word quoted for a POSIX shell.
function quoted(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`
}

// The write of one line into the inbox under `root` on the owner's machine: a temporary file renamed
// into place, so that its reader never reads half of it.
export function inboxScript(root: string, name: string, line: string, sub = INBOX_DIR): string {
  const dir = `${root}/${ROUND_DIR}/${sub}`
  return `mkdir -p ${quoted(dir)} && printf '%s\\n' ${quoted(line)} > ${quoted(`${dir}/.tmp-${name}`)} && mv ${quoted(`${dir}/.tmp-${name}`)} ${quoted(`${dir}/${name}`)}\n`
}

// What a read of a machine gives: its roots, each object, each row, each entry and each line left
// with the root it was read under, and how many lines under a root were no object (a file being written, or no JSON).
type Read = { root: string; object: Record<string, unknown> }
type Left = { root: string; name: string; text: string }
export type Pulled = { roots: string[]; objects: Read[]; rows: Read[]; shown: Read[]; workers: Read[]; entries: Read[]; lines: Left[]; sessions: string[]; opq: string[] | null; unreadable: number; sig: string | null }
export function pulledObjects(stdout: string): Pulled {
  const pulled: Pulled = { roots: [], objects: [], rows: [], shown: [], workers: [], entries: [], lines: [], sessions: [], opq: null, unreadable: 0, sig: null }
  let root: string | null = null
  for (const line of stdout.split('\n')) {
    if (root === null && line.startsWith(SIG_LINE)) {
      const sig = line.slice(SIG_LINE.length).trim()
      pulled.sig = SIG.test(sig) ? sig : null
      continue
    }
    if (line.startsWith('@root /')) {
      root = line.slice('@root '.length).trim()
      pulled.roots.push(root)
      continue
    }
    if (root === null || line.trim() === '') continue
    if (line === OPQ_MARK) {
      pulled.opq ??= []
      continue
    }
    if (line.startsWith(OPQ_LINE)) {
      pulled.opq?.push(line.slice(OPQ_LINE.length))
      continue
    }
    if ([SESSION_LINE, SESSION_WAIT_LINE, SESSION_SHOWN_LINE].some(head => line.startsWith(head))) {
      pulled.sessions.push(line)
      continue
    }
    if (line.startsWith(LINE_LINE)) {
      const [name = '', ...text] = line.slice(LINE_LINE.length).split(' ')
      if (LEFT_NAME.test(name) && text.join(' ').trim() !== '') pulled.lines.push({ root, name, text: text.join(' ').trim() })
      else pulled.unreadable++
      continue
    }
    const head = [ROW_LINE, ENTRY_LINE, SHOWN_LINE, WORKERS_LINE].find(marker => line.startsWith(marker)) ?? ''
    try {
      const object: unknown = JSON.parse(line.slice(head.length))
      const into = head === ROW_LINE ? pulled.rows : head === ENTRY_LINE ? pulled.entries : head === SHOWN_LINE ? pulled.shown : head === WORKERS_LINE ? pulled.workers : pulled.objects
      if (object !== null && typeof object === 'object' && !Array.isArray(object)) into.push({ root, object: object as Record<string, unknown> })
      else pulled.unreadable++
    } catch {
      pulled.unreadable++
    }
  }
  return pulled
}

// An owner's object whose push this coordinator has not acknowledged: never pushed and open, or its
// push of another seq, or not acknowledged.
export function owedHere(asked: Asked): boolean {
  if (asked.origin !== undefined) return false
  const push = asked.replica
  return push === undefined ? asked.status === 'open' : push.seq !== asked.seq || push.state !== 'acked'
}

// An object with no push state whose replica is held here, one its owner may have closed before it
// read an acknowledgment: owed whatever its status.
async function heldHere($: Host<'env' | 'fs'>, asked: Asked): Promise<boolean> {
  if (asked.origin !== undefined || asked.replica !== undefined) return false
  const held = await $.fs.read(roundEntryPath(await dataDir($), asked.id)).then(text => parseAsked(String(text)), () => null)
  return held?.origin?.machine === asked.sender.machine && held.seq <= asked.seq
}

// The module's memory of the reads: the root each question of each machine was last read under,
// when each machine is read next, its wait after a failure, the cause last said for it, what was
// said once already, the owner's object each acknowledgment written into an inbox answered,
// whether a pull is running, and the machines a wait (watchMachine) stays on.
type Pulls = {
  roots: Map<string, Map<string, string>>
  next: Map<string, number>
  wait: Map<string, number>
  cause: Map<string, string>
  said: Set<string>
  acked: Map<string, string>
  running: boolean
  watching: Set<string>
}
const pulls: Pulls = { roots: new Map(), next: new Map(), wait: new Map(), cause: new Map(), said: new Set(), acked: new Map(), running: false, watching: new Set() }

/** The memory forgotten, as at a module load. */
export function forgetPulls(): void {
  pulls.roots.clear()
  pulls.next.clear()
  pulls.wait.clear()
  pulls.cause.clear()
  pulls.said.clear()
  pulls.acked.clear()
  pulls.running = false
  pulls.watching.clear()
}

type Pulling = Host<'plugin' | 'env' | 'fs' | 'process' | 'clock' | 'session' | 'ui' | 'prompt'>

export async function machinesOf($: Host<'env' | 'fs'>): Promise<ReadonlyMap<string, string>> {
  const text = await $.fs.read(`${await stateDir($)}/${MACHINES_FILE}`).then(String, () => null)
  const machines = text === null ? 'none' : parseMachines(text)
  return typeof machines === 'string' ? new Map() : machines
}

// One read of a machine's round over ssh: its output, or why there is none (the first line ssh or
// the shell said).
async function readRound($: Host<'process'>, dest: string): Promise<{ stdout: string } | { cause: string }> {
  const run: ProcessRunResult | { thrown: string } = await $.process.run(sshArgv(dest), { stdin: PULL_COMMAND, timeoutMs: SSH_TIMEOUT_MS, cwd: CHILD_CWD })
    .catch((err: unknown) => ({ thrown: messageOf(err) }))
  if ('thrown' in run) return { cause: `no answer: ${run.thrown}` }
  if (run.exitCode !== 0) {
    const said = String(run.stderr ?? '').trim().split('\n')[0]?.slice(0, 200)
    return { cause: `exit ${run.exitCode}${said ? `: ${said}` : ''}` }
  }
  return { stdout: String(run.stdout ?? '') }
}

// The machine's questions as read at `now`, kept for the questions pane; a read that failed
// (`lines` null) keeps those of the last that did, and says why.
async function keepQuestions($: Pulling, machine: string, now: number, cause: string | null, lines: readonly string[] | null): Promise<void> {
  try {
    const path = remoteCopyFile(await dataDir($), machine)
    const held = lines ?? parseRemoteCopy(await $.fs.read(path).then(String, () => ''))?.lines ?? []
    await writeAtomic($, path, JSON.stringify({ at: new Date(now).toISOString(), cause, lines: held }) + '\n')
  } catch (err) {
    await logLine($, 'question', `the questions of ${machine} were not kept: ${messageOf(err)}`)
  }
}

// The roots each question of a machine was read under, by its id, and each row left there, by its
// name after ROW_ROOT.
export const ROW_ROOT = 'row:'
function rememberRoots(machine: string, pulled: Pulled): void {
  const roots = new Map<string, string>()
  for (const { root, object } of pulled.objects) if (askedId(object['id'])) roots.set(String(object['id']), root)
  for (const { root, object } of pulled.rows) if (typeof object['name'] === 'string') roots.set(`${ROW_ROOT}${object['name']}`, root)
  pulls.roots.set(machine, roots)
}

// A line said once per change of what it says for that key: the same failure at every read is no news.
async function sayOnChange($: Host<'plugin' | 'env' | 'process'>, key: string, cause: string | null, text: string): Promise<void> {
  const was = pulls.cause.get(key) ?? null
  if (was === cause) return
  if (cause === null) pulls.cause.delete(key)
  else pulls.cause.set(key, cause)
  await logLine($, 'question', text)
}

// One wait on a machine whose round was just read as `sig`, none started while one stays there: its
// round changed, the machine is read now, whenever its next read was due, after a pull that runs.
// A wait that ends on nothing, or fails, starts no other: the next read of the machine does.
// Never throws.
async function watchMachine($: Pulling, machine: string, dest: string, sig: string): Promise<void> {
  if (pulls.watching.has(machine)) return
  pulls.watching.add(machine)
  const run: ProcessRunResult | null = await $.process.run(sshArgv(dest), { stdin: watchScript(sig), timeoutMs: WATCH_TIMEOUT_MS, cwd: CHILD_CWD })
    .catch(() => null)
  pulls.watching.delete(machine)
  if (run === null || run.exitCode !== 0 || String(run.stdout ?? '').trim() !== WATCH_CHANGED) return
  try {
    for (let tries = 20; pulls.running && tries > 0; tries--) await $.clock.sleep(500)
    pulls.next.delete(machine)
    await pullRemoteAsked($)
  } catch (err) {
    await logLine($, 'question', `the round of ${machine}, changed, was not read at once: ${messageOf(err)}`).catch(() => undefined)
  }
}

/**
 * The coordinator's reading of every remote machine's round, each machine once per PULL_EVERY_MS:
 * each object owned there and not acknowledged here, or held here with no push state, is taken as
 * its push. A machine that does not answer is read again after its wait, its cause said once per change. One pull at a time; `signal`
 * aborted stops it before the next machine and before any write. Never throws.
 */
export async function pullRemoteAsked($: Pulling, now: number = Date.now(), signal?: AbortSignal): Promise<void> {
  if (pulls.running) return
  pulls.running = true
  try {
    for (const [machine, dest] of await machinesOf($)) {
      if (signal?.aborted) return
      if (now < (pulls.next.get(machine) ?? 0)) continue
      try {
        await pullMachine($, machine, dest, now, signal)
      } catch (err) {
        await logLine($, 'question', `the round of ${machine}: ${messageOf(err)}`)
      }
    }
  } finally {
    pulls.running = false
  }
}

async function pullMachine($: Pulling, machine: string, dest: string, now: number, signal?: AbortSignal): Promise<void> {
  const read = await readRound($, dest)
  if ('cause' in read) {
    const wait = Math.min((pulls.wait.get(machine) ?? PULL_EVERY_MS / 2) * 2, PULL_CAP_MS)
    pulls.wait.set(machine, wait)
    pulls.next.set(machine, now + wait)
    await sayOnChange($, machine, read.cause, `the round of ${machine} could not be read over ssh (${read.cause}): read again later`)
    await keepQuestions($, machine, now, read.cause, null)
    return
  }
  pulls.wait.delete(machine)
  pulls.next.set(machine, now + PULL_EVERY_MS)
  const pulled = pulledObjects(read.stdout)
  if (pulled.roots.length === 0) {
    await sayOnChange($, machine, 'no root', `the round of ${machine} was read over ssh, but no module root is there (no ~/.claude*/claude-orchestrator)`)
    await keepQuestions($, machine, now, 'no module root there', null)
    return
  }
  await sayOnChange($, machine, null, `the round of ${machine} is read over ssh (${pulled.roots.length} module root${pulled.roots.length > 1 ? 's' : ''})`)
  rememberRoots(machine, pulled)
  if (pulled.sig !== null) void watchMachine($, machine, dest, pulled.sig)
  if (pulled.opq !== null) await keepQuestions($, machine, now, null, pulled.opq)
  await keepRows($, machine, pulled.rows, pulled.shown, pulled.workers, now, pulled.unreadable === 0)
  // A line that is no session, one cut mid-write, is left out until the next read.
  const sessions = remoteSessionsOf(pulled.sessions, machine)
  await keepRemoteSessions($, machine, sessions, now).catch((err: unknown) => logLine($, 'supervision', `the sessions of ${machine} were not kept: ${messageOf(err)}`))
  await takeLines($, machine, dest, pulled.lines, signal)
  if (pulled.unreadable > 0) await sayOnChange($, `${machine}:unreadable`, String(pulled.unreadable), `${pulled.unreadable} line(s) of the round of ${machine} are no object: left until written whole`)
  else pulls.cause.delete(`${machine}:unreadable`)
  for (const { object } of pulled.objects) {
    if (signal?.aborted) return
    const id = object['id']
    if (!askedId(id)) {
      await sayOnce($, `${machine}:id:${String(id)}`, `an object of the round of ${machine} has an id ask never gives (${JSON.stringify(id)?.slice(0, 80)}): refused`)
      continue
    }
    const asked = parseAsked(JSON.stringify(object))
    if (asked === null) {
      await sayOnce($, `${machine}:object:${String(id)}`, `the object ${String(id)} of the round of ${machine} is no question this module reads: left out`)
      continue
    }
    await readdressReplica($, sshAddress(machine), asked)
    if (!owedHere(asked) && !await heldHere($, asked)) continue
    // An acknowledgment stays in the owner's inbox until read: another one is written only once
    // the owner's object changed in more than its push's time, which a retry of a failed push moves.
    const key = `${machine}:${id}`
    const answers = JSON.stringify({ ...object, replica: { ...asked.replica, at: undefined } })
    if (pulls.acked.get(key) === answers) continue
    // The object taken as a push: no push state, no delivery.
    const { replica: _replica, delivery: _delivery, ...pushed } = object
    await receiveAsked($, sshAddress(machine), pushed, () => pulls.acked.set(key, answers))
  }
  // The closing proposals last: entering one redraws the deck, which reads the sessions here.
  for (const { object } of pulled.entries) {
    await enterLeftEntry($, machine, object).catch((err: unknown) => logLine($, 'supervision', `an entry left on ${machine} was not entered: ${messageOf(err)}`))
  }
  // Those no longer left there were taken back by their sender, judged only on a reading whole.
  if (pulled.unreadable === 0) {
    const left = new Set(pulled.entries.map(({ object }) => String(object['id'])))
    await withdrawTakenBack($, machine, left).catch((err: unknown) => logLine($, 'supervision', `the entries taken back on ${machine} were not withdrawn: ${messageOf(err)}`))
  }
}

// What is kept of a session's questions and of the call its dialog names, as another machine wrote them.
const ASKS_KEPT = 3
const ASK_CAP = 300
const askText = (text: string): string => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, ASK_CAP)
const isInstant = (at: string | null | undefined): at is string => typeof at === 'string' && Number.isFinite(Date.parse(at))

// What the lines of one session say it waits on the operator for: its own declared wait or its open dialog, and
// the questions it wrote in its tab.
function asksOf(wait: string, shown: string): SessionAsks {
  const { waiting, blocks, waiting_since } = parseWaitRecord(wait) ?? {}
  const { prose: written, turn } = parseShown(shown)
  const prose = (written ?? []).filter(one => isInstant(one.at))
    .map(one => ({ at: one.at, text: askText(one.text) })).filter(one => one.text !== '').slice(-ASKS_KEPT)
  return {
    ...(waiting === 'operator' || waiting === 'done' ? { waiting, blocks: blocks ? askText(blocks) : null, waiting_since: isInstant(waiting_since) ? waiting_since : null } : {}),
    ...(prose.length > 0 ? { prose } : {}),
    ...(turn && Date.parse(turn.since) > 0 ? { turn: { busy: turn.busy, since: turn.since, asked: wordsOf(turn.asked, ASKED_CAP), said: wordsOf(turn.said, SAID_CAP) } } : {}),
  }
}

/** The sessions of no role a read of `machine` printed, each with what it waits on the operator for; a line that is none is left out. */
export function remoteSessionsOf(lines: readonly string[], machine: string): RemoteSession[] {
  const beside = (head: string, id: string): string => lines.find(line => line.startsWith(`${head}${id} `))?.slice(head.length + id.length + 1) ?? ''
  return lines.filter(line => line.startsWith(SESSION_LINE)).flatMap((line) => {
    const session = parseSessionLine(line, machine)
    return session === null ? [] : [{ ...session, ...asksOf(beside(SESSION_WAIT_LINE, session.id), beside(SESSION_SHOWN_LINE, session.id)) }]
  })
}

// The rows orchestrators left on a machine, each stored as a row received when it passes the
// receiver's checks, is within the stale bound and is newer than the one held; then the requests
// kept waiting for those sessions are written into their inbox (todo.ts carryWaiting).
async function keepRows($: Pulling, machine: string, rows: readonly Read[], shown: readonly Read[], workers: readonly Read[], now: number, whole: boolean): Promise<void> {
  const fresh: string[] = []
  for (const { object } of rows) {
    const row = parseRemoteRow(`${ROW_MARKER}${JSON.stringify(object)}`)
    if (row === null) {
      await sayOnce($, `${machine}:row:${String(object['name'])}`, `a row left on ${machine} is no row this module reads (${String(object['name']).slice(0, 80)}): left out`)
      continue
    }
    if (isRemoteStale(row, now, REMOTE_STALE_AFTER_MS)) continue
    fresh.push(row.name)
    await seenOn($, machine, row.name)
    await keepRemoteRow($, row, true).catch((err: unknown) => logLine($, 'supervision', `the row of ${row.name} read on ${machine} was not stored: ${messageOf(err)}`))
    // Its shown files, `fast` in one of its own (fastLeftName), taken together.
    const mine = shown.map(one => parseLeftShown(one.object)).flatMap(one => (one?.name === row.name ? [one.shown] : []))
    await keepRemoteShown($, row.name, mine.length > 0 ? Object.assign({}, ...mine) : null)
      .catch((err: unknown) => logLine($, 'supervision', `what ${row.name} shows, read on ${machine}, was not kept: ${messageOf(err)}`))
    await keepRemoteWorkers($, row.name, workers.map(one => parseLeftWorkers(one.object)).find(one => one?.name === row.name)?.workers ?? null)
      .catch((err: unknown) => logLine($, 'supervision', `what the workers of ${row.name} show, read on ${machine}, was not kept: ${messageOf(err)}`))
  }
  // A reading cut short may lack a row that is there: only a whole one says a row is gone.
  if (whole) await endGoneRows($, machine, new Set(rows.map(({ object }) => String(object['name'])))).catch((err: unknown) => logLine($, 'supervision', `the rows gone from ${machine} were not ended: ${messageOf(err)}`))
  await carryWaiting($, machine, fresh).catch((err: unknown) => logLine($, 'todo', `the requests waiting on ${machine}: ${messageOf(err)}`))
}

// A session's name once read on `machine`, kept (REMOTE_SEEN_DIR) the first time. A write that fails
// is one log line: the next pull writes it again.
async function seenOn($: Pulling, machine: string, name: string): Promise<void> {
  const path = `${await storeOf($)}/${seenKey(name)}`
  if (await $.fs.exists(path).catch(() => false)) return
  await writeAtomic($, path, JSON.stringify({ name, machine, at: new Date().toISOString() }) + '\n')
    .catch((err: unknown) => logLine($, 'supervision', `the name ${name} read on ${machine} was not kept: ${messageOf(err)}`))
}

/*
 * The lines sessions of a machine left for this one (leaveLine), each taken as a line of the request
 * directory is (todo.ts takeTodoLine): recorded once by its id, told to its holder here. One for another
 * session with its row here is written into this machine's request directory, which that session reads
 * (remote-asked.ts readInbox). Those taken or written, and those that are no request, are removed there
 * in one write; one for a session not here stays for its holder, said once, and one read again before
 * its removal is recorded no second time.
 */
async function takeLines($: Pulling, machine: string, dest: string, lines: readonly Left[], signal?: AbortSignal): Promise<void> {
  const taken: string[] = []
  for (const { root, name, text } of lines) {
    if (signal?.aborted) return
    const message = parseMessageLine(text)
    if (message !== null) {
      // Given once, though its removal there failed and it is read again.
      const key = `${machine}:given:${root}/${name}`
      if (!pulls.said.has(key)) {
        if (!await takeMessage($, message, machine)) {
          await sayOnce($, `${machine}:left:${root}/${name}`, `a message left on ${machine} for ${message.to} (${name}) is not taken by this session: left there`)
          continue
        }
        pulls.said.add(key)
      }
      taken.push(`${root}/${LINES_LEFT_DIR}/${name}`)
      continue
    }
    const request = parseTodoLine(text)
    if (request === null) await sayOnce($, `${machine}:line:${name}`, `a line left on ${machine} is no request (${text.slice(0, 80)}): removed`)
    else if (!await takeTodoLine($, request) && !await handedHere($, request.to, name, text)) {
      await sayOnce($, `${machine}:left:${root}/${name}`, `a line left on ${machine} for ${request.to} (${name}) is not taken by this session: left there`)
      continue
    }
    taken.push(`${root}/${LINES_LEFT_DIR}/${name}`)
  }
  if (taken.length === 0) return
  const run = await $.process.run(sshArgv(dest), { stdin: `rm -f ${taken.map(quoted).join(' ')}\n`, timeoutMs: SSH_TIMEOUT_MS, cwd: CHILD_CWD })
    .catch((err: unknown) => ({ exitCode: -1, stderr: messageOf(err) }))
  if (run.exitCode !== 0) await logLine($, 'todo', `${taken.length} line(s) taken from ${machine} not removed there (exit ${run.exitCode}): read again, recorded once`)
}

// A line for another session with its row on this machine, written into this machine's request
// directory under its file's name, so a line read again is written once: true once written.
async function handedHere($: Pulling, to: string, name: string, text: string): Promise<boolean> {
  if (!await rowHere($, to)) return false
  return writeAtomic($, `${await dataDir($)}/${ROUND_DIR}/${TODO_INBOX_DIR}/${name}`, `${text}\n`).then(() => true, async (err: unknown) => {
    await logLine($, 'todo', `a line left for ${to} (${name}) is not written into this machine's request directory: ${messageOf(err)}`)
    return false
  })
}

/**
 * A line left under this machine's data root for the coordinator's machine, whose pull reads it and
 * hands it to its holder there (takeLines), whatever account each runs on: null once written, else why
 * not. `id` names its file: a write retried is one line.
 */
export async function leaveLine($: Host<'env' | 'fs' | 'process' | 'clock'>, to: string, text: string, id: string): Promise<string | null> {
  const path = `${await dataDir($)}/${LINES_LEFT_DIR}/${id.replace(/[^A-Za-z0-9._-]/g, '_')}${INBOX_SUFFIX}`
  return writeAtomic($, path, `${text}\n`).then(() => null, (err: unknown) => `the line for ${to} could not be left: ${messageOf(err)}`)
}

// A line said once in the module's life.
async function sayOnce($: Host<'plugin' | 'env' | 'process'>, key: string, text: string): Promise<void> {
  if (pulls.said.has(key)) return
  pulls.said.add(key)
  await logLine($, 'question', text)
}

/**
 * One line about the question `id`, written into the inbox of the owner's machine an `ssh:` address
 * names, under the root that question was last read under: the host's refusal, or null once written.
 */
export async function sendOverSsh($: Host<'env' | 'fs' | 'process'>, to: string, line: string, id: string): Promise<string | null> {
  const machine = SSH_ADDRESS.exec(to)?.[1]
  if (machine === undefined) return `${to} is no machine's address`
  const at = await rootOver($, machine, id)
  return 'refused' in at ? at.refused : writeOver($, machine, at, line)
}

/**
 * Where a question (its id) or a row (ROW_ROOT and its name) was last read on `machine`: the ssh
 * destination and the module root, or why there is none. Not read by this module yet (a module
 * loaded again, a session other than the coordinator's): the machine's round is read once for it.
 */
export async function rootOver($: Host<'env' | 'fs' | 'process'>, machine: string, key: string): Promise<{ dest: string; root: string } | { refused: string }> {
  const dest = (await machinesOf($)).get(machine)
  if (dest === undefined) return { refused: `${machine} is not in ${MACHINES_FILE}` }
  if (pulls.roots.get(machine)?.has(key) !== true) {
    const read = await readRound($, dest)
    if ('cause' in read) return { refused: `the round of ${machine} could not be read for its inbox (${read.cause})` }
    rememberRoots(machine, pulledObjects(read.stdout))
  }
  const root = pulls.roots.get(machine)?.get(key)
  return root === undefined ? { refused: `${key} is in no round of ${machine}` } : { dest, root }
}

// A file a line carries, written on the owner's machine before the line, decoded from its base64.
export type InboxFile = { path: string; base64: string }

// The directory under a root where the files a line carries are written.
export const INBOX_FILES_DIR = 'images'
export function inboxFilesDir(root: string, sub = INBOX_DIR): string {
  return `${root}/${ROUND_DIR}/${sub}/${INBOX_FILES_DIR}`
}

/** One line written into the inbox under `root` on `machine`, the files it carries first: null once written, else why not. */
export async function writeOver($: Host<'process'>, machine: string, at: { dest: string; root: string }, line: string, files: readonly InboxFile[] = [], sub = INBOX_DIR): Promise<string | null> {
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${INBOX_SUFFIX}`
  const script = files.length === 0 ? inboxScript(at.root, name, line, sub) : `set -e\n${files.map(fileScript).join('')}${inboxScript(at.root, name, line, sub)}`
  const run = await $.process.run(sshArgv(at.dest), { stdin: script, timeoutMs: SSH_TIMEOUT_MS, cwd: CHILD_CWD })
    .catch((err: unknown) => ({ exitCode: -1, stderr: messageOf(err) }))
  return run.exitCode === 0 ? null : `the inbox of ${machine} could not be written (exit ${run.exitCode}${String(run.stderr ?? '').trim() ? `: ${String(run.stderr).trim().split('\n')[0]!.slice(0, 200)}` : ''})`
}

// The write of one file on the owner's machine: its base64 decoded into a temporary file renamed into
// place, so that no reader sees half of it.
function fileScript(file: InboxFile): string {
  const dir = file.path.slice(0, file.path.lastIndexOf('/'))
  const tmp = `${dir}/.tmp-${file.path.slice(dir.length + 1)}`
  const body = file.base64.replace(/\s/g, '').replace(/(.{76})/g, '$1\n').replace(/\n$/, '')
  return `mkdir -p ${quoted(dir)} && base64 -d > ${quoted(tmp)} <<'B64'\n${body}\nB64\nmv -f ${quoted(tmp)} ${quoted(file.path)}\n`
}

/**
 * The lines of this machine's inbox, each taken by one reader alone (renamed to a name of its own
 * first), read and removed: what `take` makes of each, a line it leaves (false) put back. A line
 * that cannot be read is put back and said; a claim older than TAKEN_BOUND_MS, its reader gone, is
 * put back first.
 */
export async function readInboxLines($: Host<'plugin' | 'env' | 'fs' | 'process' | 'clock'>, take: (line: string) => Promise<boolean>, now: number = Date.now(), sub = INBOX_DIR): Promise<void> {
  const dir = `${await dataDir($)}/${ROUND_DIR}/${sub}`
  const mv = (from: string, to: string) => $.process.run(['mv', '-f', from, to], { timeoutMs: 5000, cwd: CHILD_CWD }).then(run => run.exitCode === 0, () => false)
  const files = await $.fs.list(dir).catch(() => [])
  const names: string[] = []
  for (const file of files) {
    if (!file || file.kind !== 'file') continue
    const claim = TAKEN.exec(file.name)
    if (claim === null) {
      if (file.name.endsWith(INBOX_SUFFIX) && !file.name.startsWith('.')) names.push(file.name)
      continue
    }
    if (now - Number(claim[1]) < TAKEN_BOUND_MS) continue
    if (await mv(`${dir}/${file.name}`, `${dir}/${claim[2]}`)) {
      await logLine($, 'question', `inbox: ${claim[2]} claimed by a reader gone, put back`)
      names.push(claim[2]!)
    } else await logLine($, 'question', `inbox: ${claim[2]} claimed by a reader gone could not be put back`)
  }
  for (const name of names) {
    const path = `${dir}/${name}`
    const mine = `${dir}/.taken-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`
    if (!await mv(path, mine)) continue
    const read = await $.fs.read(mine).then(text => ({ text: String(text).trim() }), (err: unknown) => ({ error: messageOf(err) }))
    let taken = false
    try {
      if ('error' in read) await logLine($, 'question', `inbox: ${name} could not be read (${read.error}): left for the next reading`)
      else if (read.text === '') {
        await logLine($, 'question', `inbox: ${name} is empty: removed`)
        taken = true
      } else taken = await take(read.text)
    } finally {
      const done = taken ? await $.process.run(['rm', '-f', mine], { timeoutMs: 5000, cwd: CHILD_CWD }).then(run => run.exitCode === 0, () => false) : await mv(mine, path)
      if (!done) await logLine($, 'question', `inbox: ${name} could not be ${taken ? 'removed' : 'put back'}`)
    }
  }
}
