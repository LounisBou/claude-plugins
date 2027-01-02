# implement

The feature lifecycle in a repository — brainstorm, branch, plan, phases, close —
with nothing in it that belongs to one project. It runs the `method` plugin's lifecycle
in one session, with agents for what can go in parallel; the review of its pull request is made
by a fresh agent (`/implement:review`).

## Requires three plugins

- `superpowers@claude-plugins-official`. Installed is not the same as enabled: a
  plugin can sit on disk and be inert, so the preflight reads the `enabledPlugins`
  map rather than looking for files. If it is missing or disabled, every skill
  stops before doing anything and prints the command that fixes it.
- `method@lounisbou`, the lifecycle, the definition of done and the formats this plugin's
  skills follow. Until the session has loaded its kernel (`method:lifecycle`), the hooks
  module leads each skill's text with a line asking to load it.
- `github@lounisbou`, which keeps the review's record and the ready gate.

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
- **`/implement:phase`** — run the plan's phases, one sub-phase at a time, without pausing unless a phase
  number is given. Each sub-phase runs the tests of what it touched, each phase is checked once.
- **`/implement:check`** — verify a delivery against the plan and the design, on
  any commit range.
- **`/implement:close`** — the version bump, the whole suite where no CI runs it, the final
  summary; its steps end at the branch: a push and a draft pull request need no
  consent, and ready and merge follow the method's gate (the `method` plugin).
- **`/implement:prepare`** — plan a future feature onto `ROADMAP.md` without
  touching a branch, so it coexists with a feature in progress on another one.

## The agents, and three more commands

Claude Code runs the agents: they report to the session that launched them, which waits for nothing.

- **`implement:coder`** (Sonnet) writes one bounded change in a worktree of its own and leaves it in a
  draft pull request, or on the branch its brief names: several coders then cost one CI, not one each.
- **`implement:reviewer`** (Opus) reads a pull request it did not write and records its pass or fail
  through `mcp__github__record`. github takes the record when the host says the caller is this agent
  and it did not push the head itself.
- **`/implement:review`** gives the branch's pull request to a fresh `implement:reviewer`.
- **`/implement:workflow <task>`** runs a large task (an audit, a migration, a cross-checked search) as a
  workflow of Claude Code: many agents, followed in `/workflows`.
- **`/implement:team <question>`** has two to four named agents debate a question, writing to each other
  directly. In a session started with `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` they are a Claude Code agent
  team; without it, agents that talk to each other, at less cost.

## The list of ready lots

Work prepared ahead, that any session of any machine takes by itself: `mcp__implement__lots` for a
session, `/lots` to read it. Without it, a session that ends its work waits for the one that leads.

| Action | What it does |
| --- | --- |
| `list` | what is finished and only to merge, free, to correct, under way, and silent for too long |
| `take` | gives the next free lots with their briefs, so that the session has two at work (`count` for another number), or the one named. Two sessions never get the same one |
| `add` | prepares lots, or rewrites one: title, brief, files, what it comes `after`, and `done`, the sentence that says when it is finished. A lot without that sentence is refused |
| `back` | frees a lot whose session no longer works on it, with the reason |
| `done` | closes a lot that ends with no pull request, with its result |

- **Where it lives.** On the branch `agents/lots` of the project's own repository, one file a lot. That
  branch shares no history with the code: no checkout, pull request or CI goes through it, and it is made
  at the first `add`. Each write names the commit it was decided on, and GitHub refuses it when another
  came first; the tool then reads again and takes the next lot.
- **Never public by surprise.** In a public repository `add` is refused until the project names a private one in its
  `.implement.json`, on the default branch: `{"lots": "owner/private"}`. The lots then live there, under
  `lots/<project>/`, and the branches and pull requests are still the project's. `public: true` writes them in the open.
- **What is under way is never written.** It is read from each lot's branch and pull request, so the list
  cannot lag behind the work. A merged lot leaves at the next write. A pull request closed with words that name
  another (« Carried by #12 ») gives its lot the state of that one: several lots joined for one run of the checks
  are followed to the pull request that carries them.
- **Silent** means 90 minutes with no commit and no change of the pull request. On 60 merged pull requests,
  99 pauses in 100 were under 48 minutes, and the work really stopped had been so for over three hours.
- **Two lots at once, and the tool launches the agent.** `take` leaves one lot to the session and starts `implement:coder` on
  each other one, its text the prompt. Asked in words, it was not done: on TorrentMate's night of 2027-01-02 two sessions
  launched no agent but reviewers while their own commands held them over 80 % of the time. A lot whose pull request is open
  leaves its place to the next, and the second never shares a file with the work under way.
- **Free lots do not wait for a session to end its own.** At the end of a command, every ten minutes at most, a session that
  has a lot at work and no agent takes the next free one and an agent starts on it, unless the machine's load has reached its
  cores. `count: 1` keeps a session alone.
- **Preparing the next lots is a lot too.** When fewer are free than there are sessions at work, `take` starts an agent on
  `next-lots`: what the operator asked and is still owed, then defects seen in use, then the project's plan, nothing
  invented. One session holds it at a time, and it leaves the list as soon as enough are free. Ten lots were all taken within an
  hour on 2027-01-02, and a sentence asking for more had changed nothing.
- **The merge is looked at first.** `take` says when this machine's `auto-merge-list` does not name the repository.
- **Nothing is refused for caution.** A lot that shares files with the work under way is offered last and
  says so; one that comes after another can still be taken by its name, from that other's branch. The list
  never waits for a person: a lot that needs an answer is prepared on the recommended one.

## The hooks module

`hooks/` holds a module the host loads beside the skills. Where it loads, it
does what follows; where it does not, every skill and command runs from its
markdown exactly as before, and each of its hooks falls back to that path when
it fails.

- **The commands answer at once.** `/implement:install` and `/implement:doctor`
  are answered by the module, without a model turn, from the merged settings of
  every scope.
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
- **One list of lots.** `mcp__implement__lots`, above (`hooks/lots.ts`, its decisions in `hooks/lots-core.ts`).
- **No commit trailer is asked for** while `feature`, `phase` or `close` is armed. Nothing else
  is watched or refused at the call: a check's reading, a phase's agents, a push, a merge or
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
holds the sha the phase started from; once the row is `done` it holds the phase's last
commit; a `todo` row leaves it empty.
`/implement:phase` resumes at the first row that is not done and refuses to run
without this file; `/implement:close` refuses while a row is not done.
`/implement:prepare` appends `- <codename> — <title> (<bump>)` to `ROADMAP.md` and
writes no state file, which is what makes a prepared feature recognisable.

Each of the three reading commands takes `--docs <path>` naming the feature
directory, for the case where the default — `docs/features/<codename>`, the
codename read from the branch name — is not what should be read: a worktree does
not see an ignored directory of the main checkout.

## .implement.json

Optional, at the repository root, two keys: `lots`, above, and `artifacts`:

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
