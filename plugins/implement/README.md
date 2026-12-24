# implement

The feature lifecycle in a repository — brainstorm, branch, plan, phases, close —
with nothing in it that belongs to one project. It runs the `method` plugin's lifecycle
alone, in one session; the review of its pull request is made by another session
(`/implement:review`).

## Requires three plugins

- `superpowers@claude-plugins-official`. Installed is not the same as enabled: a
  plugin can sit on disk and be inert, so the preflight reads the `enabledPlugins`
  map rather than looking for files. If it is missing or disabled, every skill
  stops before doing anything and prints the command that fixes it.
- `method@lounisbou`, the lifecycle, the definition of done and the formats this plugin's
  skills follow. Until the session has loaded its kernel (`method:lifecycle`), the hooks
  module leads each skill's text with a line asking to load it.
- `orchestrator@lounisbou`, whose launcher starts the reviewer's session (`/implement:review`).

## Install

```
/plugin marketplace add LounisBou/claude-plugins
/plugin install implement@lounisbou
/implement:install
```

`/implement:install` writes nothing and checks only the dependency, so it runs
from any directory. Run `/implement:doctor` any time to repeat the check. The
git repository is checked by each of the five commands below when it starts:
outside one, it stops with an `error:`/`fix:` pair.

One thing the target repository has to provide: in the default mode,
`docs/features` and `ROADMAP.md` must be ignored there, see `.implement.json`
below.

## The five commands

- **`/implement:feature`** — start a feature: brainstorm, confirm the codename,
  title, branch type and bump type once, create the branch, write the plan.
- **`/implement:phase`** — run the plan's phases, gated and checked, one sub-phase
  at a time, without pausing unless a phase number is given.
- **`/implement:check`** — verify a delivery against the plan and the design, on
  any commit range.
- **`/implement:close`** — the full project gate, the version bump, the final
  summary; its steps end at the branch: a push and a draft pull request need no
  consent, and ready and merge follow the method's gate (the `method` plugin).
- **`/implement:prepare`** — plan a future feature onto `ROADMAP.md` without
  touching a branch, so it coexists with a feature in progress on another one.

One more command, answered by the hooks module:

- **`/implement:review`** — typed, or asked by the session itself through the Skill tool:
  launch the review of the branch's pull request in another
  session: on macOS with the orchestrator installed, an iTerm tab through its launcher, on the
  model and effort of the session that asks;
  anywhere else, a headless `claude -p` session whose report goes to
  `implement-review.log` in the checkout's git directory, both named `Review: <codename>`. The reviewer reads the diff
  with `orchestrator:lens` readers and records its pass or fail through `mcp__orchestrator__review`,
  which takes a verdict from a session of that name; github's ready gate refuses a record written
  by the session that pushed the head. A reviewer launched through the launcher sends the session
  that asked its verdict and its report when its turn ends, then closes by itself (one an
  orchestrator launched is left to its orchestration): there is nothing to wait for or poll. The
  headless one's verdict is read on its record alone. It needs the orchestrator plugin installed.

## The hooks module

`hooks/` holds a module the host loads beside the skills. Where it loads, it
does what follows; where it does not, every skill and command runs from its
markdown exactly as before, and each of its hooks falls back to that path when
it fails.

- **The commands answer at once.** `/implement:install` and `/implement:doctor`
  are answered by the module, without a model turn, from the merged settings of
  every scope; so is `/implement:review`.
- **The preflight runs before the skill.** The module checks the dependency and
  the repository as the skill's text is loaded: a failure replaces the text with
  the `error:`/`fix:` lines, a pass leads it with a `Preflight: passed` line and
  the state derived from the branch, and the skill skips its own preflight call.
- **A close is where the learning retrospective may start.** When the turn that ran
  `implement:close` ends, and only where the `learning` plugin is enabled, the module runs that
  plugin's start command (`hooks/retrospective.ts`; core's `retrospectiveStartArgv`), which starts
  another session when enough candidates wait. What it answered is one line of the host's log; a
  start that fails changes nothing of the close.
- **One state tool.** `mcp__implement__state` answers `get` (branch, codename,
  artifacts path and mode, ignore-guard verdict, head, clean tree, the parsed
  `IMPLEMENTATION.md` and its next phase) and `mark` (one row, its sha resolved
  from `HEAD`). The skills use it in place of their derivation blocks when it is
  listed.
- **No commit trailer is asked for** while `feature`, `phase` or `close` is armed. Nothing else
  is watched or refused at the call: a check's reading, a phase's subagents, a push, a merge or
  a pull request are the skills' own rules, written in them.
- **A band above the prompt** shows the phase run: phase N of M, its status, the
  sha it started from, and the head.

What a skill arms (the band, the silenced trailer) stays armed across turns, so a phase stopped on a
question resumes as it was. It is released by another implement skill starting (`implement:check` apart: it arms and releases nothing), an interrupted turn,
and the conversation ending or being cleared.

## The artifact layout

```
docs/features/<codename>/
  DESIGN.md              the design implement:feature writes from the brainstorm's content (superpowers:brainstorming, architectural path)
  plan/INDEX.md          the phase list (superpowers:writing-plans)
  plan/phase-NN-<slug>.md  one file per phase: sub-phases, files, tests, definition of done
  IMPLEMENTATION.md      the state, and the only source of truth for progress
ROADMAP.md               at the repository root: one line per prepared feature
.implement.json          at the repository root, optional: {"artifacts": "local" | "committed"}
```

`/implement:feature` writes all of it; `/implement:phase`, `/implement:check` and
`/implement:close` read it. `IMPLEMENTATION.md` carries six header lines — codename,
title, branch, bump type, artifacts mode, and the commit the branch was cut from —
then one row per phase:

```
| phase | title | status | milestone |
|---|---|---|---|
| 01 | the first phase | done | 82525e4 |
| 02 | the second one | doing | 9f31a0c |
```

Status is `todo`, `doing` or `done`. While a row is `doing` the milestone column
holds the sha the current sub-phase started from, rewritten before each one; once
the row is `done` it holds the phase's last commit; a `todo` row leaves it empty.
`/implement:phase` resumes at the first row that is not done and refuses to run
without this file; `/implement:close` refuses while a row is not done.
`/implement:prepare` appends `- <codename> — <title> (<bump>)` to `ROADMAP.md` and
writes no state file, which is what makes a prepared feature recognisable.

Each of the three reading commands takes `--docs <path>` naming the feature
directory, for the case where the default — `docs/features/<codename>`, the
codename read from the branch name — is not what should be read: a worktree does
not see an ignored directory of the main checkout.

## .implement.json

Optional, at the repository root, one key:

```json
{"artifacts": "local"}
```

**Local, the default** — also what an absent file means. Both `docs/features` and
`ROADMAP.md` must be ignored, which `/implement:feature`, `/implement:prepare`,
`/implement:phase` and `/implement:close` verify with `git check-ignore -q` on each
path separately, refusing to run without and naming the fix. Neither is ever
staged; the artifacts are working notes, and a closed feature's own directory is
deleted by `/implement:close`, along with its line in `ROADMAP.md`.

**Committed** — `{"artifacts": "committed"}`. The test inverts on both paths, and is
never simply skipped: neither `docs/features` nor `ROADMAP.md` may be ignored. The
design, the plan, the state and the roadmap travel with the code — in the commit
that opens the feature, in one commit per finished phase, and in the closing
commit — and nothing is deleted at close.

`/implement:phase` and `/implement:close` take `--docs <path>`, and an explicit path
skips this test altogether: whoever names a directory outside the repository's
excludes has taken the responsibility for it.

## Tests

```
bash tests/run-tests.sh
```

The suite runs the hooks module's tests in the host's kit (`claude plugin test`).

## Licence

MIT.
