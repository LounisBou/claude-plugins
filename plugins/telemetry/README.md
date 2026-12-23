# telemetry

Records what every session of the machine does, as redacted JSON lines, one file per UTC day under
`${CLAUDE_CONFIG_DIR:-~/.claude}/telemetry/events/`, and exports them, on demand and by itself once
a day, to a private repository named by the environment. The design, its events and its fields
(`hooks/schema.ts`), and what is deliberately not recorded: `docs/specs/telemetry-design.md` in the
repository.

## What it records

Session start and end (role from the title, model, effort, launch latency, time to the first
turn, duration, cost, context), each turn's end (duration, tokens, context, the session's
cumulative cost and the turn's own, and, read from the transcript, who opened it, `opened_by`: the operator, a plugin's module with the `cause` of its message, another session or a task), each API call of the session's own loop and of its subagents (raw, from the transcripts:
ids, model, stop reason, the `usage` object as the host wrote it, the names of the tools it used and its
times; no derived value), each tool call (tool, MCP server, outcome, who refused it,
duration, a redacted Bash line), subagents (each of their runs, with its type, task, models, effort, calls and token sums, read from the child's transcript; a review reader's lens, pull request, range and findings by severity with their ids) and launched sessions spawned and closed, questions put
to the operator and the letters chosen (the orchestrator's round questions with their id and asker, read once settled), the dispatch record's writes (read from the events its script publishes in the orchestrator's journal). Each fix opened or committed whose text names pull requests is an `escape` candidate, the names kept as written. Every line names the session that acted (`title` and `role`, once the
module has learned them; `parent` and `launch_tier` in a session the orchestrator's launcher spawned for an orchestrator, on a tier; `plan`, the account it runs on, `plan1` or `plan2`) and each GitHub act the repository, pull request and head it names
(`target`). Each permission dialog shown to the operator is a `permission_ask` event, written when it appears (hook `classic.PermissionRequest`): the tool, its target (a path, a redacted command line, a URL), Claude Code's reason as `tool.check` gave it (`ask_reason`) and the call's id; his answer is the `outcome` of the `tool_call` of the same id, the time from the dialog to its end its `ask_ms`. A call that failed or was refused keeps the first paragraph of its message, redacted and cut to 800 characters (`error_message`); no prompt, answer or other tool output is kept in the events; the
session's transcript, which holds them, is exported beside them, redacted (see Commands).

## Commands

- `/telemetry:export`: passes every day file through the redaction again (a stored line the scan
  would flag leaves redacted again, one that cannot be is left out, both counted in the result; the
  store's file is not rewritten), then
  commits the day files to `machines/<machine>/` of the repository `CLAUDE_LOGS_REPO` names (in the
  environment or in `~/.env`), with the raw transcript of each session they name, redacted, in
  `machines/<machine>/transcripts/<session>.jsonl` (but a session listed in
  `<config>/telemetry/transcripts-excluded`, one id or prefix of 8 characters and more a line, `#`
  opening a comment: its transcript stays on the machine, counted in the result), and the generated `index/` (a schema page per
  event kind and a manifest per day, pointing at those transcripts, and the same manifest per project at
  `index/projects/<owner-name>/<machine>/<day>.json`), and pushes `main`. A session's project is the
  `owner/name` of its git remote, the same from any worktree (the directory's name when it has none).
  Its own clone, `<config>/telemetry/export`, is partial: it does not download the other machines'
  files nor check out this machine's transcripts (git 2.34 or later).
  Unset, it pushes nothing and says so. Git and git-credential-manager are told never to prompt; a
  credential helper that blocks all the same is cut off with git at the deadline, and leaves
  `git-remote-https` and the helper running. The export also runs by itself: a session's end starts it,
  detached, at most once a UTC day, one at a time per machine; one failing for over a day is said in
  one line of the log of each session that writes, once a UTC day in each (`telemetry: export failing since <day>, <n> attempts: <reason>`).
  It also archives the files of closed work the orchestrator's module directory holds (`lib/archive.ts`), a day after the row closed,
  at `<project>/<YYYY-MM>/<machine>/<kind>/<name>` of the same repository: the brief of a closed
  dispatch row (the `Row:` line of its header), the report it asks for, the review index its verdict
  records and the reports its verdict names; the pull request ledger's archived lines of a month already
  over, and the round's archived questions of a month already over, copied only: the orchestrator's
  live readers (`recordedAsked`, the takeover's settled list) read them where they are, so they stay.
  A file goes through the same scan, JSON read as the text it stores and as its parsed strings (one with
  a hit stays where it is and is named, never its value), and leaves the machine only once the push that carries it is
  done and the repository holds its bytes, and each one that leaves a project's directory is first
  written in `briefs/<project>.moved.log`, beside that directory, with the path of its copy in the
  export's clone. A file no closed row names, or one an open row or the `goals.md` beside a record
  names, is never touched, and nothing is deleted from the repository. The result says how many files were
  exported, removed from this machine and kept.
- `telemetry.ts export --auto [--foreground] --config <dir>`: the automatic export.
- `telemetry.ts check --config <dir>`: the scan of the day files, alone: a report, which holds no export back (the export scans the archive's files).
- `telemetry.ts backfill [--calls] --config <dir> <transcript.jsonl>...`: one `session_summary` per past
  transcript; with `--calls`, also one `api_call` per API call of the transcript, for a week the live events
  do not cover. A transcript backfilled twice is written twice; the report counts a call once, by its message id.
- `telemetry.ts sweep [--auto] --config <dir>`: over the last seven day files, one
  `session_summary` (`source: sweep`) per session idle for a day that never reached its end, and one
  `question` event per settled question of the orchestrator's round, and one `dispatch` event per
  `dispatch` entry of the orchestrator's journal (`source: journal`, once per entry). A session's end starts it,
  detached, at most once a UTC day (`--auto`).
- `/telemetry:errors [--since <ISO>] [--orchestration <name> [--plugins]]` (`telemetry.ts errors`): the failed and refused calls since its last reading
  (a byte offset per day file, in `errors.json` of the state directory; the first reading looks back a day;
  `--since` reads from a time and moves no cursor). `--orchestration "Orch: x"` keeps the calls of that
  orchestration's own sessions: a session is told by any of its events (its title, or the orchestrator its `parent` names,
  a reference such as `[a1b2c3]` ignored, so a successor reads as its predecessors), and a call is dropped only when its
  session is known as another's, so the failure of a first turn, before the title, is shown. It has a cursor of its own
  (`errors-<name>.json`, which keeps the sessions learnt), so one reader never swallows another's calls; `--plugins` adds the plugins' errors of every session. Without `--orchestration` the whole machine is read. One line per group: the decider or tool, the command
  and the message with its repository and pull request, shas, paths and numbers normalised, with its count,
  first and last time, sessions and one example verbatim. The plugins' own (`plugin:*` refusals, errors of
  a plugin's tools and scripts) come first, then the rest, then the permission prompts shown to the operator, grouped by tool and
  reason, with the answers (allowed, denied, unanswered) and the longest wait of the calls that ended in the same reading.
- `telemetry.ts report --config <dir> [--week <first day>] [--tool <owner/name>]...`: the weekly
  report, read-only, on the seven Paris days from `--week` (the seven ending today by default). It
  reads this machine's store and, from the export's clone, the day files the other machines pushed
  to the logs repository (fetched first, read from the remote's `main`, nothing checked out): a
  `machines:` line says each machine with its sessions of the week and its last event, or why this
  machine is read alone. What is read from this machine's own files stays its own, and a line says
  so: the refusals per guard source, the dispatch rows, the round's questions and the installs. It
  prints the spend of the tool against the products' and the unattributed (by repository, from the
  events, a session's directory naming its repository), with the tool's share held to its 20 % cap, each pull request merged with its delay
  (`gh`) and the cost of the sessions that name only it, questions and refusals per day (the round
  files, the events; of the refusals, those a plugin decided and, apart, those a hook of the settings decided, the operator's or the project's), the week's refusals per guard source (plugin and guard code, from the learning
  journals, which are where the code is kept, with a coverage line: its count against the role table's and the plugins that refused with no journal) and per role (orchestrator, coordinator, auditor, worker,
<<<<<<< HEAD
  other, from the role a session's events carry, a session of another role or of none counted as other), a line of cold rewrites per role, computed from the `api_call` times (a turn's first call after an idle gap that wrote more than it read, counted and in tokens written by gap: under 55 minutes, 55 to 65, over 65), unit costs per day (USD per agent session by tier and effort, USD per review reader by model and effort priced from the `api_call` events at the orchestrator's `routing/prices.json`, readers per merged pull request, the share of closed dispatch rows reviewed in two rounds or more, and each `escape` joined to the review that read the pull request it names), with a flag line for each unit cost that moved more than 50 % against the previous day with at least 5 sessions or readers on both, the weighted spend of each day (share over 300k of context, by role and by model), the turns a plugin's message opened by cause, the refused turn ends and the repeated `declare_wait` calls, the dispatch rows' figures (blocked and unattended time, rounds per pull request, escaped defects, review yield, cost per row and per launch setting), the operator's wait, the sessions' idle time, and the ten figures of the target: one with no data in the week prints `n/a` and why, never an estimate. The context height counts the turns that ended above the context gate (300,000 tokens, where the orchestrator's module compacts a session in place), with each role's median; a launched orchestrator's first call is held to 50,000 tokens (a session with no plugin starts at 27,000, measured 2026-12-23; the launches in service at a median of 48,000). A « drift » block follows, three figures said and never judged: the week's turns by who opened them (him, a plugin's module, another session, a task: `opened_by`, read from the transcript), the dispatch rows open now against those the week opened, by class, and closed, and the compactions read in the turn ends (a context of 100k or more that fell to 60 % of itself or less between two turn ends of a session), by role with the median context before and after. Under « main green », a line says the conclusion of the tool's last scheduled `ci.yml` run on `main` and, when it is not green, how many of its jobs failed and how many never got a runner, and since when. The tool
||||||| 90cd2948
  other, from the role a session's events carry, a session of another role or of none counted as other), a line of cold rewrites per role, computed from the `api_call` times (a turn's first call after an idle gap that wrote more than it read, counted and in tokens written by gap: under 55 minutes, 55 to 65, over 65), unit costs per day (USD per agent session by tier and effort, USD per review reader by model and effort priced from the `api_call` events at the orchestrator's `routing/prices.json`, readers per merged pull request, the share of closed dispatch rows reviewed in two rounds or more, and each `escape` joined to the review that read the pull request it names), with a flag line for each unit cost that moved more than 50 % against the previous day with at least 5 sessions or readers on both, the weighted spend of each day (share over 300k of context, by role and by model), the turns a plugin's message opened by cause, the refused turn ends and the repeated `declare_wait` calls, the dispatch rows' figures (blocked and unattended time, rounds per pull request, escaped defects, review yield, cost per row and per launch setting), the operator's wait, the sessions' idle time, and the ten figures of the target: one with no data in the week prints `n/a` and why, never an estimate. The context height counts the turns that ended above the context gate (300,000 tokens, where the orchestrator's module compacts a session in place), with each role's median; a launched orchestrator's first call is held to 50,000 tokens (a session with no plugin starts at 27,000, measured 2026-12-23; the launches in service at a median of 48,000). A « drift » block follows, three figures said and never judged: the week's turns by who opened them (him, a plugin's module, another session, a task: `opened_by`, read from the transcript), the dispatch rows open now against those the week opened, by class, and closed, and the compactions read in the turn ends (a context of 100k or more that fell to 60 % of itself or less between two turn ends of a session), by role with the median context before and after. Under « main green », a line says the conclusion of the tool's last scheduled `ci.yml` run on `main` and, when it is not green, since when. The tool
=======
  other, from the role a session's events carry, a session of another role or of none counted as other), a line of cold rewrites per role, computed from the `api_call` times (a turn's first call after an idle gap that wrote more than it read, counted and in tokens written by gap: under 55 minutes, 55 to 65, over 65), unit costs per day (USD per agent session by tier and effort, USD per review reader by model and effort priced from the `api_call` events at the orchestrator's `routing/prices.json`, readers per merged pull request, the share of closed dispatch rows reviewed in two rounds or more, and each `escape` joined to the review that read the pull request it names), with a flag line for each unit cost that moved more than 50 % against the previous day with at least 5 sessions or readers on both, the weighted spend of each day (share over 300k of context, by role and by model), the turns a plugin's message opened by cause, the refused turn ends and the repeated `declare_wait` calls, the dispatch rows' figures (blocked and unattended time, rounds per pull request, escaped defects, review yield, cost per row and per launch setting), the operator's wait, the sessions' idle time, and the ten figures of the target: one with no data in the week prints `n/a` and why, never an estimate. The context height counts the turns that ended above the context gate (300,000 tokens, where the orchestrator's module compacts a session in place), with each role's median; the life of an orchestrator's session is followed by an auditor's and a coordinator's, the roles that hold a mission across sessions; a launched orchestrator's first call is held to 50,000 tokens (a session with no plugin starts at 27,000, measured 2026-12-23; the launches in service at a median of 48,000). A « drift » block follows, three figures said and never judged: the week's turns by who opened them (him, a plugin's module, another session, a task: `opened_by`, read from the transcript), the dispatch rows open now against those the week opened, by class, and closed, and the compactions read in the turn ends (a context of 100k or more that fell to 60 % of itself or less between two turn ends of a session), by role with the median context before and after. Under « main green », a line says the conclusion of the tool's last scheduled `ci.yml` run on `main` and, when it is not green, since when. The tool
>>>>>>> origin/main
  is the deployed catalogue's repository (`installed.json`), else the working directory's, unless
  `--tool` names it. It reads the orchestrator's
  record registry, round and measure files, the deploy state and the learning journals (`docs/contracts.md`, « Weekly report reads »). Three lines
  close it, the checks CI reports and does not block on, read from `npm run -s prompts -- --json` and
  `npm run -s rules -- --json` run in the working directory (the tooling's checkout): the prompt
  budgets by plugin (over or under), the duplicates against their ceiling, the rules held by prose
  alone. From any other directory they print `n/a` and why.

## Retention

The day files of events are kept for ever (a few MB a day, about a tenth of that packed), and the
raw transcripts 90 days in the logs repository (`docs/specs/learning-design.md`, question 9). Git never forgets, so dropping them is a rewrite of the
repository, once a year, and the operator's act: no command, hook or schedule does it.

### Yearly rewrite

Once a year, from a clone of the repository `CLAUDE_LOGS_REPO` names, with no export running:

1. List the transcripts older than 90 days: those under `machines/<machine>/transcripts/` whose
   last commit is more than 90 days old (`git log -1 --format=%cs -- <path>`).
2. Rewrite the history without them (`git filter-repo --invert-paths --path <file> …`, or
   `--paths-from-file` with the list), keeping the day files and `index/`. A pointer to a
   transcript that is gone is missing evidence to the retrospective.
3. Check that the day files are all still there, then force-push `main`, and expire the old objects
   (`git reflog expire --expire=now --all && git gc --prune=now --aggressive`) in every clone,
   the machine's own included.

The export does not put them back: it leaves out a transcript last written over 90 days ago
(`MAX_TRANSCRIPT_AGE_DAYS` in `lib/export.ts`) and says how many, though the host keeps its file 365
days. A transcript the repository holds already, whose file has not changed, stays until a rewrite.

The host keeps its own copy of each transcript 365 days (`cleanupPeriodDays`), which this does
not touch. The yearly size to expect: about 6 GB packed at 365 days, about 1.6 GB at 90.

## Redaction

Applied to every line before it is written, and run again by the export: the values of
`~/.env`, token shapes, `Authorization` and `Bearer` credentials, credentials in URLs, secret
options and assignments, and high-entropy runs, at any depth, each whole value before it is cut.
The export passes each transcript through the same redaction before it leaves the machine: every
line is parsed and each of its strings and keys redacted, so a value of `~/.env` is masked wherever
it sits in a message. A line that is no JSON becomes `[REDACTED:not-json]`; the last line, while the
host is still writing it, waits for the next export. A transcript that cannot be read or redacted, or
is over `MAX_TRANSCRIPT_BYTES`, is skipped and named in the result, its manifest entry null. One
export takes at most `MAX_RUN_BYTES` of transcripts (both in `lib/export.ts`): the rest is said and
waits for the next, and a transcript already pushed whose file has not changed is not read again.
A match becomes `[REDACTED:<pattern>]`. An `~/.env` that exists but cannot be read refuses every
write and export.

## Tests

`tests/run-tests.sh`: the scripts' tests, then the command line end to end against a scratch
repository.
