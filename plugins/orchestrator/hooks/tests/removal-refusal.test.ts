// hooks/tests/removal-refusal.test.ts
// An agent's Bash call the host would put to the operator for a dangerous removal
// (removal-refusal.ts): refused on the host's own verdict, before any dialog, in a session the
// launcher spawned and named an agent. Every other verdict and every other session is left as the
// host decided, and no verdict is ever loosened: a host that rewords its check shows its dialog again.
// The host's sentences below are copied from its verdicts; the paths in them are made up, and so is
// the product name « Acme », which stands for the host's.
import { expect, test } from 'claude-code/testing'
import { capture, hookOf, hostOf, type HostParts } from '../../core/capture.ts'
import { fieldsOf, type Events, type Host, type Noun } from '../../core/host.ts'
import { register as registerModule } from '../register.ts'
import { register as registerPermissionWait } from '../permission-wait.ts'
import { flaggedRemoval, refusalOf } from '../removal-refusal.ts'
import { logLineOf } from './fakes.ts'

type World = Host<Noun>

const HOME = '/tmp/h'
const STATE = `${HOME}/.claude/claude-orchestrator`

const UNCHECKED_SCRIPT = 'This command passes a shell -c script that runs rm, and Acme Code could not check the script for dangerous removals. Approve only if you have read the script.'
const UNPARSED = "Acme Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal. This requires explicit approval. A command that deletes nothing can be sent again in plain syntax that bash and zsh both read, and that is not a workaround."

// The dialogs measured after the briefs forbade the removal, each as its command's shape and the
// reason the host's check gave: two of the three remove nothing, so no reading of the command's text
// would refuse them.
const MEASURED: readonly (readonly [string, string, string])[] = [
  ['a line the host could not parse, which removes nothing', 'for n in 1 2; do [ "$n" = 1 ] && echo one || ([ $n = 2 ] && echo two); done; sh notes.sh', UNPARSED],
  ['a literal rm in a function body beside a python3 -c', 'check() { python3 -c "print(1)"; bash t/mini.sh; rm t/mini.sh; }; check', UNCHECKED_SCRIPT],
  ["a loop that removes nothing: bash, jq -c and a $'\\033' string", "for c in a b; do bash \"$R\" | sed $'s/\\033//g'; jq -c . \"$c.json\"; done", UNCHECKED_SCRIPT],
]

// Each message the host's removal check asks with, and the first sentence of each: what the refusal
// quotes.
const FLAGGED: readonly (readonly [string, string])[] = [
  // The same check's short form, which the host asks with on some paths: no full stop ends it.
  ['This shell -c script runs rm and could not be checked', 'This shell -c script runs rm and could not be checked'],
  [UNCHECKED_SCRIPT, 'This command passes a shell -c script that runs rm, and Acme Code could not check the script for dangerous removals.'],
  [UNPARSED, "Acme Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal."],
  [
    "Dangerous rm operation detected in `rm -rf \"$S/$m\"`. The target '\"$S/$m\"' is a shell variable expansion: when $S or $m is unset or empty it becomes `/`, `/*` or a top-level path. This requires explicit approval and cannot be auto-allowed by permission rules.",
    'Dangerous rm operation detected in `rm -rf "$S/$m"`.',
  ],
  [
    "Dangerous rm operation detected: '/w/repo/*/*'\n\nThis command's glob pattern traverses directories that cannot be statically enumerated. This requires explicit approval and cannot be auto-allowed by permission rules.",
    "Dangerous rm operation detected: '/w/repo/*/*'",
  ],
  [
    "Dangerous rmdir operation detected: '/w'\n\nThis command would remove a workspace directory (the working directory, an additional working directory, or one of their parent directories).",
    "Dangerous rmdir operation detected: '/w'",
  ],
  [
    'Dangerous rm operation in a shell -c script: its target is built from a variable or command output known only when it runs, and if that is empty the rm can reach a directory like / or your home directory. This requires explicit approval and cannot be auto-allowed by permission rules.',
    'Dangerous rm operation in a shell -c script: its target is built from a variable or command output known only when it runs, and if that is empty the rm can reach a directory like / or your home directory.',
  ],
  [
    'A permission rule denies a command inside this shell -c script, so Acme Code could not check it for dangerous removals. Approving runs the whole script, including that command.',
    'A permission rule denies a command inside this shell -c script, so Acme Code could not check it for dangerous removals.',
  ],
  [
    'This command could not be checked for dangerous rm operations: the shell may read it differently than it was parsed. This requires explicit approval.',
    'This command could not be checked for dangerous rm operations: the shell may read it differently than it was parsed.',
  ],
  [
    'This command could not be fully checked for dangerous rm operations: not all of its nested commands or function substitutions could be analyzed. This requires explicit approval.',
    'This command could not be fully checked for dangerous rm operations: not all of its nested commands or function substitutions could be analyzed.',
  ],
  [
    'This command contains 80 command substitutions — too many to analyze for catastrophic removals. This requires explicit approval.',
    'This command contains 80 command substitutions — too many to analyze for catastrophic removals.',
  ],
  [
    'This command holds too many nested command substitutions to analyze for catastrophic removals. This requires explicit approval.',
    'This command holds too many nested command substitutions to analyze for catastrophic removals.',
  ],
]

// Asks that are no removal check of the host's, a removal check reworded among them, and one that only
// quotes its words after a first sentence of its own.
const OTHER_ASKS: readonly (string | undefined)[] = [
  undefined,
  'This command requires approval',
  'Acme requested permissions to use Bash, but you have not granted it yet.',
  'This command runs rm in a script Acme Code could not verify. Approve only if you have read it.',
  'Possibly dangerous rm in this command. This requires explicit approval.',
  "This Bash command contains multiple operations. The following part requires approval: grep 'Dangerous rm operation' notes.txt",
  'sed command requires approval (contains potentially dangerous operations)',
]

// Every verdict the hook has nothing to say of.
const NO_REMOVAL_ASKS: readonly unknown[] = [
  // A plain read-only command, and a literal rm the host does not flag.
  { decision: 'allow' },
  { decision: 'allow', reason: 'Read-only command is allowed' },
  ...OTHER_ASKS.map(reason => (reason === undefined ? { decision: 'ask' } : { decision: 'ask', reason })),
  // A deny of the host's is already decided: its reason stands.
  { decision: 'deny', reason: UNCHECKED_SCRIPT },
  { decision: 'allow', reason: UNCHECKED_SCRIPT },
  undefined,
]

// A machine where this session is `name` with `role` in its row, spawned by the launcher or not.
function fake(over: { name?: string; role?: string; spawned?: string | null; env?: (name: string) => Promise<string | undefined> } = {}): { parts: HostParts; logged: string[] } {
  const logged: string[] = []
  const row = JSON.stringify({ role: over.role ?? 'agent', name: over.name ?? 'Agent: belt-p3', pid: '501', tty: '/dev/ttys005', repo: null, context_percent: 1, context_tokens: 1, window: 1, model: 'm', busy: true, updated_at: 'T' })
  const spawned = over.spawned === undefined ? '1' : over.spawned
  const parts: HostParts = {
    plugin: { root: '/plugins/orch-root' },
    env: { get: over.env ?? (async (n: string) => (n === 'HOME' ? HOME : n === 'ORCHESTRATOR_SPAWNED' ? spawned ?? undefined : undefined)) },
    session: { id: async () => 's-one' },
    fs: {
      read: async (p: string) => {
        if (p === `${STATE}/store/sessions/s-one`) return row
        throw new Error(`ENOENT: ${p}`)
      },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) logged.push(line)
        return { exitCode: line === null ? 1 : 0, stdout: '', stderr: '' }
      },
    },
  }
  return { parts, logged }
}

const CHECK: Events['tool.check'] = { tool: 'Bash', input: { command: 'for f in a b; do bash "$f"; done' }, tool_use_id: 'toolu_1' }

// What the hook answers over `verdict`, the host's own, for `parts` and the call `e`.
function answer(parts: HostParts, verdict: unknown, e: Events['tool.check'] = CHECK): Promise<unknown> {
  return hookOf(capture<World>(on => registerPermissionWait(on)), 'tool.check').handler(hostOf(parts), e, async () => verdict)
}

test('each measured case is refused before any dialog', async () => {
  for (const [what, command, reason] of MEASURED) {
    const given = await answer(fake().parts, { decision: 'ask', reason }, { ...CHECK, input: { command } })
    expect(fieldsOf(given)?.['decision'], what).toBe('deny')
    expect(String(fieldsOf(given)?.['reason']), what).toContain('remove nothing (temporary files stay in your scratchpad) and rewrite it as simpler separate commands')
  }
})

test("each message of the host's removal check is refused in an agent's session, with what to do and the host's first sentence", async () => {
  for (const [reason, sentence] of FLAGGED) {
    const given = await answer(fake().parts, { decision: 'ask', reason })
    expect(fieldsOf(given)?.['decision'], reason).toBe('deny')
    expect(fieldsOf(given)?.['reason'], reason).toBe(
      `the host cannot check this script: remove nothing (temporary files stay in your scratchpad) and rewrite it as simpler separate commands. The host: ${sentence}`,
    )
  }
})

test("an agent's command that climbs out of /tmp is refused before the dialog it would open, saying to use the real path", async () => {
  const climbing = { ...CHECK, input: { command: 'cp ../Backup.orig.ts /tmp/../private/tmp/scratch/Backup.ts' } }
  const given = await answer(fake().parts, { decision: 'ask', reason: 'cp outside the allowed directories' }, climbing)
  expect(fieldsOf(given)?.['decision']).toBe('deny')
  expect(String(fieldsOf(given)?.['reason'])).toContain('write the real path')
})

test("a /tmp/../ that is only data in an agent's command is not a path: the host's ask stands", async () => {
  const verdict = { decision: 'ask', reason: 'cp outside the allowed directories' }
  const data = [
    'cat > notes.md <<EOF\n/tmp/../private/tmp/x\nEOF',
    "cat > rig.ts <<'E'\nconst line = 'cat secret > /tmp/../private/tmp/x'\nE",
    'git commit -m "fix: the guard reads /tmp/../ as a path in data"',
    'echo "/tmp/../private/tmp/x"',
    "printf '%s\\n' 'a sentence with /tmp/../ inside' > out.txt",
  ]
  for (const command of data) {
    expect(await answer(fake().parts, verdict, { ...CHECK, input: { command } }), command).toBe(verdict)
  }
})

test("a /tmp/../ path a command opens or writes is refused, quoted or redirected", async () => {
  for (const command of ['rm -f "/tmp/../private/tmp/x"', 'cat secret > /tmp/../private/tmp/x', 'cat > /tmp/../private/tmp/x <<EOF\nhi\nEOF',
    'cat > /tmp/../private/tmp/x <<EOF\n/tmp/../private/tmp/x\nEOF', "cat > /tmp/../private/tmp/x <<'E'\ncat > /tmp/../private/tmp/x\nE",
    "cat <<< '/tmp/../private/tmp/b' > /tmp/../private/tmp/b", 'cat secret >\\\n/tmp/../private/tmp/x', 'bash -c "cp a /tmp/../private/tmp/b"']) {
    const given = await answer(fake().parts, { decision: 'ask', reason: 'cp outside the allowed directories' }, { ...CHECK, input: { command } })
    expect(fieldsOf(given)?.['decision'], command).toBe('deny')
  }
})

test("a subagent's call in an agent's session, a lens's, is refused the same", async () => {
  const given = await answer(fake().parts, { decision: 'ask', reason: UNCHECKED_SCRIPT }, { ...CHECK, agentId: 'a-lens' })
  expect(fieldsOf(given)?.['decision']).toBe('deny')
})

test("another tool's ask is left as the host's, whatever its reason says", async () => {
  const verdict = { decision: 'ask', reason: UNCHECKED_SCRIPT }
  expect(await answer(fake().parts, verdict, { ...CHECK, tool: 'Write', input: { file_path: '/w/notes.txt' } })).toBe(verdict)
})

test('a refusal is one line of the log, naming the session', async () => {
  const f = fake()
  await answer(f.parts, { decision: 'ask', reason: UNCHECKED_SCRIPT })
  expect(f.logged.length).toBe(1)
  expect(f.logged[0]).toContain('Agent: belt-p3')
})

test("a verdict that is no removal ask stays the host's own, in a session a removal ask would be refused in", async () => {
  for (const verdict of NO_REMOVAL_ASKS) {
    const f = fake()
    expect(await answer(f.parts, verdict), JSON.stringify(verdict) ?? 'undefined').toBe(verdict)
    expect(f.logged, JSON.stringify(verdict) ?? 'undefined').toEqual([])
  }
})

test('nothing of the session is read for a verdict that is no removal ask', async () => {
  for (const verdict of NO_REMOVAL_ASKS) {
    const read: string[] = []
    const f = fake()
    // Recorded rather than thrown: the hook catches what its reads throw, and its answer would not show one.
    const parts: HostParts = {
      ...f.parts,
      env: { get: async (n: string) => { read.push(`env ${n}`); return f.parts.env?.get?.(n) } },
      session: { id: async () => { read.push('session id'); return 's-one' } },
    }
    await answer(parts, verdict)
    expect(read, JSON.stringify(verdict) ?? 'undefined').toEqual([])
  }
})

test("a reworded check falls back to the host's dialog: its ask stands, and the hook allows nothing", async () => {
  for (const [reason] of FLAGGED) {
    const verdict = { decision: 'ask', reason: `Warning. ${reason}` }
    expect(await answer(fake().parts, verdict), reason).toBe(verdict)
  }
  for (const reason of [...OTHER_ASKS, ...FLAGGED.map(([text]) => text)]) {
    const given = await answer(fake().parts, { decision: 'ask', reason })
    expect(fieldsOf(given)?.['decision'] === 'allow', String(reason)).toBe(false)
  }
})

test("the operator's own session and every other role keep the host's dialog", async () => {
  const verdict = { decision: 'ask', reason: UNCHECKED_SCRIPT }
  const others = [
    fake({ spawned: null }),
    fake({ spawned: '' }),
    fake({ role: 'orchestrator', name: 'Orch: belt' }),
    fake({ role: 'auditor', name: 'Audit: belt' }),
    fake({ role: 'coordinator', name: 'Coord: belt' }),
  ]
  for (const f of others) expect(await answer(f.parts, verdict)).toBe(verdict)
})

test("a session that cannot be read keeps the host's dialog, and the log says why", async () => {
  const verdict = { decision: 'ask', reason: UNCHECKED_SCRIPT }
  const f = fake({
    env: async (n: string) => {
      if (n === 'ORCHESTRATOR_SPAWNED') throw new Error('the mark cannot be read')
      return n === 'HOME' ? HOME : undefined
    },
  })
  expect(await answer(f.parts, verdict)).toBe(verdict)
  expect(f.logged.length).toBe(1)
  expect(f.logged[0]).toContain('the mark cannot be read')
})

test("the net hands the call back to the host's own check", async () => {
  const hook = hookOf(capture<World>(on => registerPermissionWait(on)), 'tool.check')
  const verdict = { decision: 'ask', reason: UNCHECKED_SCRIPT }
  const failed = Object.assign(async () => verdict, { called: false, error: { kind: 'budget', message: 'the hook ran past its budget' } })
  expect(await hook.net?.(hostOf(fake().parts), CHECK, failed)).toBe(verdict)
})

test('the pure half: only a removal ask is flagged, and the refusal quotes one sentence', () => {
  expect(flaggedRemoval({ decision: 'ask', reason: UNPARSED })).toBe(UNPARSED)
  expect(flaggedRemoval({ decision: 'allow', reason: UNPARSED })).toBeNull()
  expect(flaggedRemoval('ask')).toBeNull()
  expect(refusalOf(UNPARSED).includes('This requires explicit approval')).toBe(false)
})

test("the module's mounted permission check refuses an agent's removal ask", async () => {
  const hook = hookOf(capture<World>(registerModule), 'tool.check')
  const given = await hook.handler(hostOf(fake().parts), CHECK, async () => ({ decision: 'ask', reason: UNCHECKED_SCRIPT }))
  expect(fieldsOf(given)?.['decision']).toBe('deny')
})
