// hooks/remote-session.ts
// The sessions of no role on another machine: the ones the operator talks to himself there. An
// orchestrator leaves its row for the pull (remote-row.ts); such a session leaves none, so the deck
// never listed it. The pull (remote-pull.ts) prints each live one from its machine's own store, the
// coordinator's machine keeps them, one file a machine, and the deck lists them with that machine. What
// each waits on the operator for (its open dialog, the questions it wrote in its tab) comes with it, from
// the two files it keeps beside its row (supervision.ts WaitRecord, Shown).
import type { Host } from './host.ts'
import { moduleDir, writeAtomic } from './module-io.ts'
import { HOME_SHAPE, accountOf, machineLabel } from './remote-row.ts'
import type { SessionRow } from './supervision.ts'

export type RemoteSession = {
  id: string
  name: string
  machine: string
  repo: string | null
  context_percent: number
  context_tokens: number
  window: number
  updated_at: string
  // The account it runs on, as the pane names it: null when its row names no directory of one.
  account: string | null
  // The home server it runs in and its window there, `<session>:@N.%N`: null for a plain tab, which no view shows.
  home: string | null
  tmux: string | null
} & SessionAsks

/** What a session waits on the operator for, each absent when it waits on nothing, and its turn: the fields its row has on its own machine. */
export type SessionAsks = Pick<SessionRow, 'waiting' | 'blocks' | 'waiting_since' | 'prose' | 'turn'>

// The head of a line holding a session's store row, followed by the session's id.
export const SESSION_LINE = '@session '
// Those of the lines holding what it keeps beside that row, by the store's directory they come from.
export const WAIT_LINE = '@session-waits '
export const SHOWN_LINE = '@session-shown '

// The part of the read run on the machine, its data root `$p`: each row of no role whose process lives,
// then its wait and its shown file when it has them.
export const SESSIONS_READ = `for f in "$p"/store/sessions/*; do [ -f "$f" ] && grep -q '"role":null' "$f" || continue; i=$(sed -n 's/.*"pid":"\\([0-9][0-9]*\\)".*/\\1/p' "$f"); [ -n "$i" ] && kill -0 "$i" 2>/dev/null && { printf '${SESSION_LINE}%s ' "\${f##*/}"; tr -d '\\n' < "$f"; echo; for k in waits shown; do g="$p/store/$k/\${f##*/}"; [ -f "$g" ] && { printf '@session-%s %s ' "$k" "\${f##*/}"; tr -d '\\n' < "$g"; echo; }; done; }; done;`

/** The directory of the store they are kept in, one file a machine. */
export const REMOTE_SESSIONS_DIR = 'remote-sessions'

// A machine not read for this long lists no session: past the pull's longest wait between two tries.
export const SESSIONS_STALE_AFTER_MS = 15 * 60 * 1000

const NAME_CAP = 120
const ID = /^[A-Za-z0-9._-]{1,80}$/
const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
/** A window of a home session: the one text of a session, with its home, that reaches a command line. */
export const TMUX_WINDOW = /^home:(@\d+)\.%\d+$/

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const figure = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/** A line of the pull as the session it holds, or null for one that is none: another machine's text is checked whole. */
export function parseSessionLine(line: string, machine: string): RemoteSession | null {
  const [id = '', ...text] = line.slice(SESSION_LINE.length).split(' ')
  let row: unknown
  try { row = JSON.parse(text.join(' ')) } catch { return null }
  if (!ID.test(id) || !isRecord(row) || row['role'] !== null) return null
  const { name, repo, context_percent, context_tokens, window, updated_at, config, tmux, chain_owner } = row
  if (typeof name !== 'string' || name === '' || name.length > NAME_CAP || /[\u0000-\u001f]/.test(name)) return null
  if (!figure(context_percent) || !figure(context_tokens) || !figure(window)) return null
  if (typeof updated_at !== 'string' || !Number.isFinite(Date.parse(updated_at))) return null
  // The owner its launcher writes names the server's socket: `tmux:<path>/<home server>:%N`.
  const socket = typeof chain_owner === 'string' ? /\/([^/:]+):%\d+$/.exec(chain_owner)?.[1] ?? '' : ''
  const homed = HOME_SHAPE.test(socket) && typeof tmux === 'string' && TMUX_WINDOW.test(tmux)
  // That machine's home is not known here: a directory of an account lies in it, so it is the one that holds it.
  const account = typeof config === 'string' ? accountOf(config, config.replace(/\/+[^/]*\/*$/, '')) : null
  return {
    id, name, machine: machineLabel(machine), repo: typeof repo === 'string' && REPO.test(repo) ? repo : null,
    context_percent, context_tokens, window, updated_at, account, home: homed ? socket : null, tmux: homed ? tmux : null,
  }
}

/** The rows with those sessions added, each a row of no role on its machine, as the pane draws them. */
export function withRemoteSessions(rows: Record<string, SessionRow>, sessions: readonly RemoteSession[]): Record<string, SessionRow> {
  return { ...rows, ...Object.fromEntries(sessions.map((one): [string, SessionRow] => [`remote/${one.machine}/${one.id}`, {
    role: null, name: one.name, repo: one.repo, context_percent: one.context_percent, context_tokens: one.context_tokens, window: one.window,
    model: '', busy: false, updated_at: one.updated_at, machine: one.machine, account: one.account ?? null,
    waiting: one.waiting ?? null, blocks: one.blocks ?? null, waiting_since: one.waiting_since ?? null, prose: one.prose ?? [],
  }])) }
}

async function dirOf($: Host<'env' | 'fs'>): Promise<string> {
  return `${await moduleDir($)}/store/${REMOTE_SESSIONS_DIR}`
}

/** The live sessions of a machine as just read there, in place of those of its last read; a machine that never had one gets no file. */
export async function keepRemoteSessions($: Host<'clock' | 'env' | 'fs' | 'process'>, machine: string, sessions: readonly RemoteSession[], now: number): Promise<void> {
  const path = `${await dirOf($)}/${machine.replace(/[^A-Za-z0-9._-]/g, '_')}.json`
  if (sessions.length === 0 && !(await $.fs.exists(path))) return
  await writeAtomic($, path, JSON.stringify({ at: new Date(now).toISOString(), sessions }) + '\n')
}

/** Every session kept, of the machines read lately. */
export async function readRemoteSessions($: Host<'env' | 'fs'>, now: number): Promise<RemoteSession[]> {
  const dir = await dirOf($)
  const files: { name: string; kind: string }[] = await $.fs.list(dir).catch(() => [])
  const read = await Promise.all(files.filter(file => file.kind === 'file' && file.name.endsWith('.json')).map(async file => {
    try {
      const kept = JSON.parse(String(await $.fs.read(`${dir}/${file.name}`))) as { at: string; sessions: RemoteSession[] }
      return now - Date.parse(kept.at) <= SESSIONS_STALE_AFTER_MS ? kept.sessions : []
    } catch {
      return []
    }
  }))
  return read.flat().sort((a, b) => a.name.localeCompare(b.name))
}
