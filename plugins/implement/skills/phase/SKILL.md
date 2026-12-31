---
name: phase
description: Use to run the plan's phases, continue a feature already branched and planned, or execute one phase by number.
---

# Phase

## Overview

Runs every phase of the plan that is not done, in order, without pausing between
them; given a number, that phase only, then stops and reports. Each sub-phase is
written: failing tests first, the code, the tests of what it touched, one commit. The phase ends on
one `implement:check`. The whole suite runs once, in CI, on the pull request. A sub-phase whose
files no other one touches may go to an `implement:coder` agent, several at once: name this branch
in its brief as the one its work joins, and merge its branch here.

**Preflight:** unless this text opens on a `Preflight: passed` line, run
`bash "${CLAUDE_PLUGIN_ROOT}/scripts/preflight.sh"` first; a non-zero exit stops the skill: print its
output verbatim and do nothing else.

Speak to the user in the user's language; write every artifact in English.

---

## Inputs

`implement:phase [N] [--docs <path>]`

- `N` — one phase, by its number in the state table. Without it: every phase not
  done, in order, to the end of the plan. `N` is written on two digits everywhere it
  is interpolated: `implement:phase 3` reads row `03` and `plan/phase-03-*.md`.
- `--docs <path>` — the feature directory. Without it the path is derived from the
  branch name (`feat/<codename>` or `fix/<codename>`). In a worktree the main checkout's
  ignored directory is not seen: pass the path.

With `--docs <path>`, `export DOCS_OVERRIDE=<path>` before EVERY block below: each
block is its own shell.

When the `mcp__implement__state` tool is listed, `get` (with `docs` when `--docs` was
given) answers these values and the parsed state file in one call; a verdict other than
`ok` is the stop it names, `artifacts path given, ignore guard skipped` is not one.
`mark` (`phase`, `status`, `milestone: "HEAD"`) writes one row of the table, resolving
the sha itself. Without the tool, the blocks below compute the same values.

```bash
BRANCH=$(git branch --show-current) || exit 1
CODENAME=${BRANCH#*/}
DOCS=${DOCS_OVERRIDE:-docs/features/$CODENAME}
[ -f "$DOCS/IMPLEMENTATION.md" ] || { echo "no IMPLEMENTATION.md under $DOCS: run implement:feature first, or pass --docs <path>"; exit 1; }
MODE=$(python3 -c 'import json,os; print(json.load(open(".implement.json")).get("artifacts","local") if os.path.exists(".implement.json") else "local")')
if [ -n "${DOCS_OVERRIDE:-}" ]; then
  echo "artifacts path given, ignore guard skipped"
elif [ "$MODE" = committed ]; then
  if git check-ignore -q docs/features/probe || git check-ignore -q ROADMAP.md; then
    echo "docs/features and ROADMAP.md must not be ignored in committed mode"; exit 1
  fi
elif ! git check-ignore -q docs/features/probe || ! git check-ignore -q ROADMAP.md; then
  echo "docs/features and ROADMAP.md must be ignored in local mode: add them to the excludes, or set artifacts to committed in .implement.json"; exit 1
fi
echo "$CODENAME on $BRANCH, artifacts $MODE, state $DOCS/IMPLEMENTATION.md"
```

`IMPLEMENTATION.md` is the only source of truth for progress, in the method's
state-file shape: a header, then one row per phase, status `todo`, `doing` or `done`.
The milestone column holds the commit the phase started from while its row is `doing`, and the
phase's last commit once it is `done`. A `todo` row leaves it empty. A run taken up again reads
from that commit's log which sub-phases are written.

---

## The loop

Read the table. The phase to run is `N` when a number was given, else the first row
whose status is not `done`. Mark a `todo` row `doing`, its milestone the current head
(`git rev-parse --short HEAD`), before anything else. Read its file,
`<docs>/plan/phase-NN-<slug>.md`, in full before writing a line: it names the
sub-phases, the files, the tests and the definition of done.

Then, for each sub-phase of that file, in its order:

1. **Tests first.** `superpowers:test-driven-development`: the failing test is
   written and seen to fail before the code that makes it pass. A test that has
   never been red proves nothing.
2. **The code.** Only what the sub-phase names. A file the sub-phase does not name
   is scope drift, and drift is a decision, not an initiative: see Stops.
3. **The gate.** The tests covering the files just touched, and the repository's type check and
   linter, never its whole suite. Run each one synchronously, in
   the call that waits for it, and state it with its exit code. A red run is explained before
   it is run again: the code or the test? At most two fixes: a third red run stops the phase `blocked`.
4. **The commit.** Read the convention rather than impose one:

```bash
git log --format=%s -10
```

   A conventional prefix in those ten lines means the sub-phase uses one; plain
   imperative subjects mean plain imperative prose. A body only when the reason is
   not obvious from the subject. No trailer of any kind, whatever the convention.

When the last sub-phase is green, run `implement:check <milestone>..HEAD --phase <N> --docs <path when given>`
once. A `FAIL` is repaired inline and its failing rows alone are checked again. A second `FAIL` stops the
phase `blocked`, with the table and the verdict quoted in the report.

Then close the phase: set its row to `done`, its milestone the last commit of the phase.

```bash
BRANCH=$(git branch --show-current) || exit 1
CODENAME=${BRANCH#*/}
DOCS=${DOCS_OVERRIDE:-docs/features/$CODENAME}
MODE=$(python3 -c 'import json,os; print(json.load(open(".implement.json")).get("artifacts","local") if os.path.exists(".implement.json") else "local")')
git rev-parse --short HEAD   # the milestone to write into "$DOCS/IMPLEMENTATION.md"
echo "artifacts $MODE"
```

In `committed` mode, and only there, the updated state and the plan travel in one
commit `chore(<codename>): phase N gate — <title>` after the sub-phase commits. In `local` mode the
file is written and nothing under `docs/features/` is ever staged.

Then: with `N`, stop and report that phase. Without `N`, start the next row that is
not done, with no question and no progress narration in between. When no row is
left, say that `implement:close` is next.

---

## Stops

| Situation | The one line |
|---|---|
| The preflight block above refuses (no `IMPLEMENTATION.md`, ignore guard) | the line it prints |
| A gate still red after two fixes | `gate red after two fixes: <command> exit <code>` — status `blocked` |
| A second `FAIL` of the check | `check failed twice on phase <N>: <the failing rows>` — status `blocked` |
| The plan does not settle a scope question | the question in one line — status `question` |
| An outward-facing or irreversible action is needed that no instruction calls for | name it and wait; it is not taken on the skill's own account |

Each stop says its line once (`method:lifecycle`). No narration between sub-phases.

---

## Report

Named sections, in this order, one report per phase:

```
branch:    <type>/<codename>, base <sha>
commits:   <short sha> <subject>   (one line per commit of the phase)
files:     <path>   (one line per file the phase touched)
gate:      <command> exit <code>   (one line per command, every run)
checks:    PASS | FAIL: <rows>   (one line per implement:check run)
deviations: what departs from the plan file, and the line that justified it
open questions: what the plan does not settle, one line each
status:    done|blocked|question — <one line>
```

`done` when every sub-phase is green and the check passed, a deviation named under
`deviations`. `blocked` on a red gate or a twice-failed check. `question` on a scope
question the plan does not answer.

---

## The Iron Rule

```
NEVER report an exit code that was not read, or skip the gate because the change looks small
NEVER mark a phase done while its check is red or its gate is untested
```

This skill's own steps end at the branch; the self-review before the pull request, consent, ready
and merge are `method:lifecycle`'s.
