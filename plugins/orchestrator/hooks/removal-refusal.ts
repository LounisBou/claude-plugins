// hooks/removal-refusal.ts
// An agent's call the host would put to the operator for a dangerous removal, refused before any
// dialog. The host's own check decides what it flags: a removal on a target it cannot trust, and
// also a line or a script it cannot read, which may remove nothing. Its reading is not copied here:
// the permission check's verdict is read, and an ask whose reason is one of that check's becomes a
// deny, in a session the launcher spawned and named an agent. No verdict is ever loosened, and a
// check the host rewords, or a session that cannot be read, keeps the host's ask: its dialog. An
// agent's ask for a command that names a path climbing out of `/tmp` is refused the same: a word of
// a command or a redirection's target, never text held as data. The module's one hook on
// `tool.check` (permission-wait.ts) calls it.
import { selfOf } from './supervision.ts'
import { roleOf } from './session-name.ts'
import { logLine } from './module-io.ts'
import { readCommands, simpleCommands } from '../core/shell.ts'
import { fieldsOf, messageOf, type Events, type Host, type ToolCheckResult } from './host.ts'

/*
 * How the host's removal check starts each reason it asks with. Anchored at the start: an ask of
 * another check may quote these words further on, from the command it names. `\S+ Code` stands for
 * the host's product name.
 */
const HOST_REMOVAL_CHECKS: readonly RegExp[] = [
  // A target it cannot trust: a variable, a glob, a workspace directory, a command's output.
  /^Dangerous rm(?:dir)? operation\b/,
  // A script given to a shell's -c that it could not check.
  /^This command passes a shell -c script that runs rm, and \S+ Code could not check the script for dangerous removals\b/,
  /^This shell -c script runs rm and could not be checked\b/,
  /^A permission rule denies a command inside this shell -c script, so \S+ Code could not check it for dangerous removals\b/,
  // A line, or the commands nested in it, that it could not read.
  /^\S+ Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal\b/,
  /^This command could not be (?:fully )?checked for dangerous rm operations\b/,
  /^This command (?:contains \d+|holds too many nested) command substitutions\b[^.]*\bcatastrophic removals\b/,
]

/** The reason of a verdict that asks for the host's removal check, or null for any other verdict. */
export function flaggedRemoval(verdict: unknown): string | null {
  const answer = fieldsOf(verdict)
  const reason = answer?.['reason']
  if (answer?.['decision'] !== 'ask' || typeof reason !== 'string') return null
  return HOST_REMOVAL_CHECKS.some(check => check.test(reason)) ? reason : null
}

// The first sentence of a reason: up to its first line's end, or to a full stop a capital follows.
function firstSentence(reason: string): string {
  const line = reason.split('\n')[0] ?? ''
  return /^.*?\.(?=\s+[A-Z])/.exec(line)?.[0] ?? line
}

// `/tmp` is a link on macOS: `/tmp/..` is `/private`, so such a path lands outside the allowed folders and the host asks.
const CLIMBS_OUT_OF_TMP = '/tmp/../'
const CLIMB_REFUSAL = 'write the real path, without `/tmp/..`: `/tmp` is a link to `/private/tmp`, so `/tmp/../private/tmp/…` resolves to `/private/private/tmp/…`, outside the allowed folders. Write `/private/tmp/…`.'
// The programs whose words are the text they print, not paths they touch.
const PRINTS = /(^|\/)(echo|printf)$/
// A redirection straight onto a path that climbs out of `/tmp`: `>`, `>>`, `>|`, `&>`, quoted or not,
// its target on the next line after a backslash, which the shell joins.
const CLIMB_REDIRECT = /&?>>?\|?(?:\s|\\\n)*["']?\/tmp\/\.\.\//

/**
 * Whether a command line names a path that climbs out of `/tmp`: a word of a command (a path, one
 * word with no blank in it, from its own program, not an `echo` or `printf` printing it) or a
 * redirection's target. Text the line holds as data, a heredoc body or a quoted sentence, is not a
 * path. A line the shell reader cannot read keeps the plain test: it is refused when it holds the text.
 */
export function climbsOutOfTmp(command: string): boolean {
  if (!command.includes(CLIMBS_OUT_OF_TMP)) return false
  try {
    // A heredoc body is data: the redirection is read on the line without it. A body starts after
    // a newline and follows its line, so each is cut where a newline opens its last match, the last
    // first: a body repeating the redirection's own path leaves that path, and a here-string, on
    // the line itself, stays read.
    const line = readCommands(command).flatMap(read => read.stdin).reduceRight((rest, body) => {
      const at = rest.lastIndexOf(`\n${body}`)
      return at < 0 ? rest : rest.slice(0, at + 1) + rest.slice(at + 1 + body.length)
    }, command)
    if (CLIMB_REDIRECT.test(line)) return true
    return simpleCommands(command).some(argv => !PRINTS.test(argv[0] ?? '') && argv.some(word => word.includes(CLIMBS_OUT_OF_TMP) && !/\s/.test(word)))
  } catch {
    return true
  }
}

/** What the agent reads in place of the dialog: what to do, whether or not its command removes anything. */
export function refusalOf(reason: string): string {
  return `the host cannot check this script: remove nothing (temporary files stay in your scratchpad) and rewrite it as simpler separate commands. The host: ${firstSentence(reason)}`
}

type Reader = Host<'plugin' | 'env' | 'fs' | 'process' | 'session'>

// The session's name when the launcher spawned it as an agent, else null: the operator's own
// sessions and every other role keep the host's dialog.
async function spawnedAgent($: Reader): Promise<string | null> {
  if (!(await $.env.get('ORCHESTRATOR_SPAWNED'))) return null
  const { name } = await selfOf($, await $.session.id())
  return roleOf(name) === 'worker' ? name : null
}

/**
 * What the permission check of the call `e` is answered with: a refusal in place of a Bash call's ask
 * in an agent's session, when it is a removal ask or its command climbs out of `/tmp`, else the host's
 * own `verdict`, untouched.
 */
export async function refuseRemoval($: Reader, e: Events['tool.check'], verdict: unknown): Promise<unknown> {
  try {
    if (e.tool !== 'Bash' || fieldsOf(verdict)?.['decision'] !== 'ask') return verdict
    const climbs = climbsOutOfTmp(String(fieldsOf(e.input)?.['command'] ?? ''))
    const reason = flaggedRemoval(verdict)
    if (reason === null && !climbs) return verdict
    const agent = await spawnedAgent($)
    if (agent === null) return verdict
    await logLine($, 'guards', `removal refusal: ${agent}: ${reason === null ? 'a path through /tmp/..' : firstSentence(reason)}`)
    return { decision: 'deny', reason: reason === null ? CLIMB_REFUSAL : refusalOf(reason) } satisfies ToolCheckResult
  } catch (err) {
    // Nothing to protect here: the host's ask stands, and its dialog with it.
    await logLine($, 'guards', `removal refusal: ${messageOf(err)}`)
    return verdict
  }
}
