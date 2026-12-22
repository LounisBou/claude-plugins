// hooks/refused-writes.ts
// A refused launch and what it holds. The kill guard's hook (guards.ts) keeps the launcher's refusal in the session's
// store file; the turn end asks for it to be put to the operator. The turn end comes after the substitute work (seen
// 2026-12-21: a refused resume, then the worker's CI fix pushed by the orchestrator 36 s later), so here that work
// itself is refused: until the same launch goes through or the operator is asked, an orchestrator or a coordinator, its
// subagents too, edits, commits and pushes nothing in the refused launch's checkout (`--dir`) nor on its branch. Work
// elsewhere passes, and a refusal with no `--dir` (a succession, a takeover) holds nothing.
import { readAsked } from './question.ts'
import { roleOf } from './session-name.ts'
import { refusedKey, sessionNameOf, storeOf } from './supervision.ts'
import { CHILD_CWD, logLine, writeAtomic } from './module-io.ts'
import { gitSubcommand, simpleCommands, unwrapPath } from '../core/shell.ts'
import { fieldsOf, type Host, type On } from './host.ts'

type Held = Host<'clock' | 'env' | 'fs' | 'plugin' | 'process' | 'session'>

// The refusal line with its instant and its --dir: a reload of the module forgets nothing. `held`: a turn end already said it.
export type Refusal = { line: string; at: number; dir: string | null; held?: boolean }

export async function keepRefusal($: Held, sessionId: string, refusal: Refusal | null): Promise<void> {
  await writeAtomic($, `${await storeOf($)}/${refusedKey(sessionId)}`, refusal === null ? '' : `${JSON.stringify(refusal)}\n`)
}

export async function recallRefusal($: Held, sessionId: string): Promise<Refusal | null> {
  try {
    const kept = fieldsOf(JSON.parse(String(await $.fs.read(`${await storeOf($)}/${refusedKey(sessionId)}`))))
    return typeof kept?.['line'] === 'string' && typeof kept['at'] === 'number'
      ? { line: kept['line'], at: kept['at'], dir: typeof kept['dir'] === 'string' ? kept['dir'] : null, held: kept['held'] === true }
      : null
  } catch {
    return null
  }
}

/** Whether this session asked the operator anything since the refusal. */
export async function askedSince($: Held, sessionId: string, at: number): Promise<boolean> {
  return (await readAsked($)).some(entry => entry.sender.session === sessionId && Date.parse(entry.at) >= at)
}

const deny = (refusal: string, dir: string): string =>
  `The launcher refused a launch: ${refusal}\nUntil that launch goes through, that session's work is not yours, even a correction of `
  + `a few lines (method:lifecycle, « Defects »): no edit, commit or push in ${dir} or on its branch. Take the way out the refusal `
  + 'names (a fresh worker: `brief.sh rotation`), or tell the operator now with `ask`, quoting the refusal, and do that work only on his word.'

// One write of a tool call: the directory it lands in, and a push's words (they may name a branch it is not on).
type Write = { dir: string; words: readonly string[] }

// The commits and pushes of a command line, each in the directory its `cd`s and git's `-C` lead to.
function commandWrites(command: string): Write[] {
  const writes: Write[] = []
  let at = '.'
  const from = (base: string, to: string): string => /^[/~]/.test(to) ? to : `${base}/${to}`
  for (const line of simpleCommands(command)) {
    const { argv } = unwrapPath(line)
    if (argv[0] === 'cd' && argv[1] !== undefined) { at = from(at, argv[1]); continue }
    const git = gitSubcommand(argv)
    if (git === undefined || (argv[git.at] !== 'commit' && argv[git.at] !== 'push')) continue
    const dir = argv.slice(0, git.at).reduce((base, word, k) => argv[k - 1] === '-C' ? from(base, word) : base, at)
    writes.push({ dir, words: argv[git.at] === 'push' ? argv.slice(git.at + 1) : [] })
  }
  return writes
}

// The origin and the branch ('' when detached) of the checkout holding `dir`, or null.
async function checkoutOf($: Held, dir: string): Promise<{ origin: string; branch: string } | null> {
  const run = (args: readonly string[]) => $.process.run(['git', '-C', dir, ...args], { timeoutMs: 5000, cwd: CHILD_CWD })
  const origin = await run(['remote', 'get-url', 'origin'])
  if (origin.exitCode !== 0) return null
  const branch = await run(['symbolic-ref', '--short', '-q', 'HEAD'])
  return { origin: origin.stdout.trim(), branch: branch.exitCode === 0 ? branch.stdout.trim() : '' }
}

// Whether a write is the refused session's work: in its checkout, or on its branch in the same repository.
async function isItsWork($: Held, write: Write, held: string): Promise<boolean> {
  if (write.dir === held || write.dir.startsWith(`${held}/`)) return true
  const theirs = await checkoutOf($, held)
  if (theirs === null || theirs.branch === '') return false
  const mine = await checkoutOf($, write.dir)
  return mine !== null && mine.origin === theirs.origin
    && (mine.branch === theirs.branch || write.words.some(word => word === theirs.branch || word.endsWith(`:${theirs.branch}`)))
}

export function register(on: On<Held>): void {
  // Fails open, the turn end's hold behind it.
  on('tool.call', { tool: ['Bash', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit'] }, async ($, e, next) => {
    const tool = String(e['tool'])
    const file = String(e['file_path'] ?? e['notebook_path'] ?? '')
    const writes = tool === 'Bash' ? commandWrites(String(e['command'] ?? '')) : [{ dir: file.replace(/\/[^/]*$/, ''), words: [] }]
    if (writes.length === 0) return next(e)
    const sessionId = await $.session.id()
    const kept = await recallRefusal($, sessionId)
    // A rotation whose replacement runs was launched: it holds nothing.
    if (!kept?.dir || /the replacement runs/.test(kept.line)) return next(e)
    const cwd = await $.session.cwd()
    const home = (await $.env.get('HOME')) ?? ''
    const full = (path: string): string => path.startsWith('~') ? path.replace('~', home) : path.startsWith('/') ? path : `${cwd}/${path}`
    const held = full(kept.dir).replace(/\/+$/, '')
    let refused = false
    for (const write of writes) refused ||= await isItsWork($, { ...write, dir: full(write.dir).replace(/(\/\.)+$/, '') }, held)
    if (!refused) return next(e)
    if (await askedSince($, sessionId, kept.at)) {
      await keepRefusal($, sessionId, null)
      return next(e)
    }
    const role = roleOf(await sessionNameOf($, sessionId))
    if (role !== 'orchestrator' && role !== 'coordinator') return next(e)
    await logLine($, 'guards', `refused launch: a ${tool} write denied`)
    return { deny: deny(kept.line, held) }
  }).catch(async ($, e, next) => {
    await logLine($, 'guards', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
    return next(e)
  })
}
