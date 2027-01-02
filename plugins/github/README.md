# github

A Claude Code mod that talks to the GitHub API through one native tool and a PR
pane, over a Python 3.9+ standard-library engine. No third-party packages and no
npm dependencies in the mod: `gh` only supplies the GitHub token, unless
`GH_TOKEN` is set.

The tool, the commands and the pane need Claude Code v2.1.287 or later with
mods enabled (tested against 2.1.292). Where mods do not load (`claude -p`, an
older Claude Code), the `github-curl` skill runs the same engine from Bash.
`skills/github-curl/gh.py` stays as an entry point for plugins built on earlier
releases and runs `engine/gh.py` unchanged.

## Install

Add the marketplace, then install the plugin:

```
/plugin marketplace add LounisBou/claude-plugins
/plugin install github@lounisbou
```

Then run `/github:install`. When no GitHub token is found, it installs `gh` if it
is missing (Homebrew on macOS; on Linux the system package manager when it runs
without a password, otherwise the official release archive, checked against its published
sha256 checksum, into `~/.local/bin`) and starts `gh auth login --web`: the GitHub device page opens in the browser
and the command prints the one-time code to enter there. The token stays in the
system credential store where `gh` keeps it; the plugin never prints or writes
it. `/github:doctor` then confirms everything is ready.

## What you get

- **The `mcp__github__gh` tool** — pull requests, review threads, comments,
  reviews, labels, reviewers, issues, search and image attachments. Arguments
  travel as JSON, so multi-line markdown bodies (backticks, quotes, `$VAR`,
  CRLF) arrive byte-identical: the mod hands the request to `gh.py
  --stdin-json`, which maps it onto its own parser, refuses any argument that
  parser does not declare, and passes each body as a private temporary file it
  removes afterwards. A body or comments file the session wrote passes as its
  resolved path (`body-file`, `comments-file`), never with `body` or
  `comments`, and only from a temp directory (`/tmp`, `$TMPDIR`): the dialog
  shows the path, not the content. Failures come back as `isError` with the
  engine's `error:` line; exit codes 1–5 are documented in
  `engine/REFERENCE.md`. Calls follow the session's permission rules: a
  `deny` rule refuses, reads run unless a rule asks, and every write asks
  first unless a rule or the permission mode allows it, a merge excepted (below). The dialog offers
  « Allow for this session », which covers that one command on that one
  repository until the session ends; it is never offered for `pr-merge` or
  `comment-delete`, nor where an explicit rule asks.
- **Writing rules refused** — `pr-create` and `pr-update`, through the tool or
  `engine/gh.py` run from Bash, refuse a title or a description that breaks a
  mechanical rule of `engine/writing/` and send nothing, the refusal naming each
  rule: no semicolon in prose (code spans, fenced blocks and URLs are not prose),
  no trailer of any kind (`Co-Authored-By`, `Signed-off-by`, `Claude-Session`,
  any `<word>-by`, `Change-Id`), a title on one line and within 72 characters,
  no heading in a description, every CVE id a link to its advisory, and a
  security update's tables, one per advisory. No description carries a
  horizontal rule but the `---` between two screenshots, nor a negative phrasing
  of `engine/negative-phrases.json` in its summary. In a GeoNative repository
  (owner `geonativefr`) a description also ends with the four sections
  `TODO Staging`, `TODO Prod`, `PRs Dependency` and `Related PRs`, in that
  order, `none` where empty, with nothing after them, carries no other bold
  label (a screenshot's bold title, with no colon at its end, is none), and has
  no pull request reference in its summary. A request the engine would read from
  stdin (`--stdin-json`) is refused from Bash, as nothing on the line shows it.
  `pr-create` opens a
  draft unless the call says otherwise. Opening out of draft (`draft: false`)
  goes through; outside a repository in auto-merge (below), leaving draft
  (`pr-ready`) is asked as any write no rule allows, the readiness gate refusing a pull request
  whose CI is not green or whose record failed (« Ready pull requests »); a merge
  (`pr-merge`) is asked outside auto-merge, whatever the rules allow, and runs inside it once
  the gate lets it.
- **Ready and Not Ready labels** — `pr-readiness <pr> ready|not-ready` puts
  the `Ready` (`27e760`) or `Not Ready` (`8c1455`) label on a pull request and
  takes the other off, and `labels-ensure` creates both on a repository that
  lacks them. A pull request just opened carries neither: `Not Ready` only goes on one that
  carried `Ready` and lost it, each label write being an event a repository's CI may run on.
  `Ready` is the gate's: put by the module once the pull request is ready (« Ready pull
  requests »). `pr-readiness <pr> ready` puts it only on a pull request the gate reads
  ready, through the check `pr-ready` and `pr-merge` run, and otherwise answers, with no error,
  the label the pull request carries and what is missing.
- **Reconciler** — one session per machine (the holder of `<config>/pr-reconcile/.lease`; a session
  on the installed commit takes it from one on another, never the reverse) keeps the
  label on the gate without anyone asking: each minute it lists the open pull requests of the
  repositories it follows (records written within 30 days, and those the orchestrator's `prs.json`
  read) in one GraphQL query a repository (`pr-panel --reconcile`), and runs the gate on a pull
  request only when its head, base, draft, labels, CI rollup, records, check plan or exemption
  changed. It acts on the pull requests of the token's user only: any other is neither copied, posted,
  gated nor labelled, and its kept reading is removed; a listing that names no account does nothing.
  A pull request carrying neither label keeps none. One another machine carries (labelled,
  and its records here all copied from the forge) is listed and copied but not
  gated, its reading removed; under `Ready`, a head holding none is gated once. That machine off, a change of CI alone is not
  reflected here; `pr-ready` and `pr-merge` read the gate again. An idle repository is listed
  less often, up to every five minutes; a low quota waits for its reset (the quota is the account's, shared by
  every session of every machine: a `gh run watch` a session runs with no `--interval` is given 30 seconds, its
  own 3 seconds spending the hour's quota in two watches); touching
  `<config>/pr-reconcile/.edge` lists at the next beat. A GitHub that cannot be reached is one
  line an outage, with its first reason; the outage is over, said in one line, at a listing that goes
  through five minutes or more after the first that did, none having found it unreachable between. Those two
  lines are shown to the holder only when it waits on GitHub (a call of its own in flight, or refused by the
  outage). Its other lines go to the host's debug log (`claude --debug`), except a failure on a pull request
  whose head the holder pushed. An archived repository and a head that cannot be fingerprinted are the debug
  log's in every case. A line a session's own call leads to is shown to it. Each reading is kept in
  `<config>/pr-reconcile/<owner>/<name>/<pr>.json` (core's `pr-reconcile.ts`), where the
  orchestrator reads CI; the lease file counts its beats, listings, gates, label moves and statuses
  posted, and a renewal of the lease journals the first four since the previous one at most once an
  hour (an audit event of kind `reconcile`, which telemetry's sweep records).
- **Records on the forge** — each record, check plan and E2E exemption is copied as a commit
  status at the pull request's head, `readiness/<kind|plan|exemption|lane>`, `v1 <at> <body>` in its
  description (core's `forge-status.ts`), so the operator's two machines judge on the same truth:
  `mcp__github__record` and `mcp__github__light_ci` post a record's status before they write the record,
  and write nothing when the forge refuses it (the refusal names its HTTP status); the reconciler, from the
  same listing, imports here what the operator's account posted newer than this machine's copy, and posts
  the plan and the exemption this machine holds newer, eight statuses a beat at most. The CI the gate, the
  reconciler and the pane's CI cell read leaves them out. The github engine posts them (`engine/forge_status.py`,
  and `engine/light_ci.py` for its tests record).
  A label never moves ahead of the copy that justifies it: a record is on the forge before it is written, and
  a move to `Ready` waits for the head's plan and exemption to reach the forge, ten minutes at most. `Ready` does not go
  back over a `Not Ready` this machine did not set (or of unknown origin) before the forge was listed two beats
  after it was first seen and its statuses imported, on the reconciler's beat, on a `pr-gate` or `pr-checks` read and on
  `pr-readiness ready`, `pr-ready` and `pr-merge` alike; the gate then decides as before. A listing counts only once its statuses are imported here: one that
  names no account, or whose statuses cannot be copied, does not. Ten minutes after the first sighting the label alone goes,
  with a line, and only on a stale listing whose import succeeded: never while the import of the other machine's statuses
  fails, never with no import known, and never for `pr-readiness ready`, `pr-ready` or `pr-merge`. What the machine saw of each label is kept in `label-seen/` of the plugin's data
  directory, shared by its sessions; the Not Ready its own tools put is noted there as its own, and `label-seen/.writes.log` names who wrote each label.
- **Auto-merge list** — `auto-merge-set` puts a repository in auto-merge or
  takes it out, on the operator's quoted, dated words, and `auto-merge-list`
  prints the list (below).
- **Deploy list** — `auto-deploy-set` grants a repository's deploy to one environment or
  withdraws it, on the operator's quoted, dated words, and `auto-deploy-list` prints
  the list (« Repositories in auto-deploy »).
- **`/checks [pr]`** — combined CI status of a PR, with the failed checks
  named, defaulting to the current branch's. It is the ready guard's verdict
  (« Ready pull requests »), `pr-gate`'s `ci.result`. The pane reads the head's rollup instead, so it can
  differ from that verdict.
- **`/threads [pr]`** — the open review threads of a PR, as a markdown table.
- **`/prs`** — opens a pane listing the open PRs (the newest 100): number, title and draft
  flag, CI state and comment count, with a Refresh button, all read in one GraphQL query
  (`pr-panel`). While it is shown it reads the PRs again every five minutes and after each
  write through the tool, and a toast says when a PR's CI ends in success or failure. A pane
  that is not shown (behind another tab, or waiting undrawn) reads nothing; it reads once
  when it shows again if its rows are older than five minutes or a write made them stale.
- **`/github:protect [apply] [ci]`** — whether the default branch refuses a force-push and a
  deletion on GitHub itself (a ruleset, or the classic branch protection); `apply` puts
  the ruleset « protect the default branch » in place, administrators included. `ci` also
  reads, or with `apply` requires, the status check core's readiness contract names
  (`conditions.ci.check`), so GitHub refuses a merge until it is green; a check the ruleset
  already requires stays when it is rewritten. Apply `ci` only once the workflow's job of that
  name runs on the default branch: a required check no job reports blocks every pull request.
- **`ci-cost`** (a read of the tool, `{"days", "workflow", "sample"}`) — what a repository's CI costs,
  in figures with no threshold, the same on every repository: per workflow its runs by event and
  conclusion, their median and p90 duration, wall minutes, what was cancelled, runs per pull request
  branch and runs past the first at one head (`same_head`: started again with no new commit), the runs that tested nothing counted apart
  (`stood_down`: skipped, or relying on an earlier run); what a
  green run of the heaviest workflow is billed, whole and by event; and the workflow files a label
  event starts, each file it could not read named. A span of more than 1 000 runs is read in halves,
  and `truncated` says when runs were left unread.
- **`/github:install`, `/github:doctor`** — set up `gh` and its sign-in
  (install only), run the dependency diagnostic and name its exit code with no
  model turn; where mods do not load, the markdown commands run the same
  script.

The engine (`engine/gh.py` + `ghlib/`) is plain Python standard library; the
mod (`hooks/register.ts`) is TypeScript loaded directly by Claude Code — no
build step. Writing rules for commits, PR titles, descriptions and review
comments live in `engine/writing/`, one file per kind of text; the tool's description
points Claude at them.

Images are attached by committing them to a dedicated `pr-assets` branch
through the Contents API, named after the SHA-256 of their bytes so the same
screenshot uploads once. Only an image (PNG, JPEG, GIF or WebP, by its first bytes) is
uploaded. GitHub's own web upload endpoint would need
whole-account browser cookies; that route is deliberately not used.

## Repositories in auto-merge

No write is asked on a repository listed in `auto-merge.json`, in the
plugin's data directory: `$CLAUDE_PLUGIN_DATA` when the host sets it, else
`~/.claude/plugins/data/github-lounisbou/`.

```json
{ "repositories": ["owner/name"] }
```

Names compare without regard to case. The repository is the call's `repo`,
else `GH_REPO`, else the checkout's `origin`, the order the engine itself
follows. There, opening a pull request out of draft, `pr-ready`, a merge
and every other write run without a question, which ends agents held on a
dialog nobody answers in a repository that merges on its own. A deny rule
still refuses, an ask from an explicit rule still asks, and the writing
rules still apply. Elsewhere a write is asked as before. An absent file
lists no repository; an unreadable or malformed one lists none either and
says so in one transcript line.

The list changes only through the tool, on the operator's word:
`auto-merge-set {"repo": "owner/name", "on": true|false, "words": "« <his words> », <their date>"}`
adds or removes a repository, under a lock on the file, when `words` quote the operator with their
date, as a waiver's `detail` does, and `auto-merge-list` prints it. A Write or an Edit of the file is
refused.

## Repositories in auto-deploy

A deploy is refused unless the repository is listed for its environment in `auto-deploy.json`,
beside `auto-merge.json` in the plugin's data directory. The file holds the grants and, per
repository, the commands that are its deploys:

```json
{
  "repositories": [{ "repo": "owner/name", "env": "dev|staging|prod" }],
  "commands": [
    { "repo": "owner/name", "kind": "command", "argv": ["composer", "deploy:api:prod"], "env": "prod" },
    { "repo": "owner/name", "kind": "script", "path": "scripts/deploy.sh" },
    { "repo": "owner/name", "kind": "workflow", "workflow": "deploy.yml", "input": "environment" },
    { "repo": "owner/name", "kind": "skill", "name": "deploy-staging", "env": "staging" }
  ]
}
```

A Bash line runs a deploy when one of its simple commands (those of a `bash -c` line included)
is a declared command: the first words of a `command`, a `script` by the end of its path, alone
or under an interpreter, its environment the later word that names one, a `gh workflow run` of
a `workflow`, its environment the value of its `input` field. A Skill call is a deploy when it
names a declared `skill`. The environment reads `dev`, `staging` or `prod` (`production` too).
A deploy the list does not grant, or whose call names no environment, is refused with one line
naming how the operator adds it. A path no repository declares is not read here: the host's own
protections stand behind it. The list only refuses; it never allows, so what is granted
still meets the host's permission decision. An absent file grants nothing, and an unreadable or
malformed one declares nothing and says so in one transcript line.

The file changes only through the tool, on the operator's word:
`auto-deploy-set {"repo": "owner/name", "env": "dev|staging|prod", "on": true|false, "words": "« <his words> », <their date>", "commands": [...]}`
grants or withdraws one environment under a lock on the file, when `words` quote the operator with
their date. `commands` adds declarations for the repository (`repo` implied); the tool never removes
one. `auto-deploy-list` prints
each granted environment. A Write, an Edit or a shell command on the file is refused.

## Ready pull requests

What Ready needs at a head, who holds each condition and what a new head voids are core's
readiness contract (`core/readiness.ts`); the gate computes it there (`missingEvidence`). The
records are small JSON files under
`${CLAUDE_CONFIG_DIR:-~/.claude}/pr-records/<owner>/<name>/<head>/` (`PR_RECORDS_DIR`, when set, is that
directory itself: a trial host's, with `GH_TOKEN` set to a non-credential), written by the producers
core's `pr-record.ts` declares; a review record written by the session that pushed the head is
refused (the pushed heads are kept on disk, `pushed-heads/`), unless the host says the caller is an
`implement:reviewer` agent, which did not push it itself; an E2E pass or fail is computed from a
run observed in the session's Bash calls (`ran`): the E2E command alone, one foreground line (a leading
`cd <checkout> &&`, its env as leading `NAME=value`, no pipe, no `; echo`, no `&&` chain); a refusal names in one word
why the closest run did not match (`pipe`, `chain`, `background`, `text`, `directory`, `moved`). With none, or a `ran` not seen,
it is written marked `stated, not computed`, and observed. `engine/REFERENCE.md` « Records » holds the record contract.

The operator's standing exemption of a repository (`mcp__github__record {repo, exempt: true, paths?, labels?,
until?, detail}`, his words quoted with their date in `detail`) stands for the E2E record of the pull requests it
covers: all, or those one of its rules names.

His lane with no review is an object apart: the same call with `review: true` writes it to a file of its own
(`review-exempt/`, beside `e2e-exempt/`) and leaves the E2E exemption as it is, so each keeps its own scope;
`{exempt: false, review: true}` revokes the lane alone, `{exempt: false}` the E2E exemption alone. The lane stands for
the review and the E2E of a narrower set: a pull request with no check plan that every rule given holds for (its files
all in `paths`, one of `labels` carried; one rule at least is required), whatever its title, and none of
whose files matches a glob of `except_file`. That file is the repository's own list of what keeps its review inside
the scope (one glob a line, `#` for a comment), read on the pull request's base branch and never at its head; unread,
absent or empty, it excuses no review, and none is read for a stacked pull request. Green CI is then all such a pull
request owes. The tool writes a lane only on `question`, the id of a question asked with `ask` that the operator
answered himself, in his pane or in the asker's tab: the round file says who settled it. For another pull request the
gate adds, beside the review it misses, the first rule that failed: `Review exemption of <repo> does not cover its
review: <why>`. A `review` left in an E2E exemption's file excuses none.

The module puts `Ready` itself: after a record is written, and after a
`pr-gate` or `pr-checks` read through the tool, it reads readiness at the head, CI included,
and puts `Ready` when nothing is missing, or `Not Ready` back on a pull request that
carries `Ready` and no longer is ready, with one line of its own. That label
is the gate's act, not the session's, though a read brought it about. What the module
writes unasked (that label, the `Not Ready` of a refused act or after a push, the draft left for CI) it writes on
the token user's own pull requests only (`pr-gate`'s `mine`): none while the author or the account
cannot be read, and the next gate that reads both writes it. The account is asked once per token and
its login kept in the engine's `rest-cache`. What a session asks for is not held. The head
is read again just before the label is written: a head that moved gets none.
`pr-gate`'s answer stays JSON, with the labels the gate left. A CI that turns
green after the last record is followed by the next read of the gate; the
orchestrator makes one when its CI watch says green, the call printed on its
green line.

A draft that misses only its CI, which the draft state keeps from passing (no check ran, or its workflow
skips or fails it on a draft: `ci.draft_skipped`, `ci.draft_failed`), leaves draft by itself at the gate's next
read, still not `Ready`; a CI that runs, or fails for its own reason, leaves it a draft. The gate never puts
a pull request back to draft: once out of draft, for its CI or by the operator, it stays out, and
`Ready` lands on it as it stands. That undraft runs in every repository but one that has a
label to run a draft's CI (`ci` and `draft` among the words of its name, as `run-ci-on-draft`), with one transcript line:

```
github: <owner/name>#<n> out of draft to run CI, still not Ready
```

### Stacked pull requests: the light CI

A stacked pull request, whose base is the head branch of another open pull request (neither
the default branch nor a protected one, so a release pull request's head is no stacked base),
often runs no CI at all: most workflows filter their pull requests on `main`, `develop` or
`staging`. Such a pull request is ready on its review; in a repository where the operator
configured light CI, also on a `tests` record passed at its head or its checks green there, which
stand over a failed run. A failed check blocks it. The bottom pull
request keeps the full CI. A `tests` record of an earlier head of the same diff carries, as the
other kinds do.

The record is written by the **`mcp__github__light_ci`** tool alone, never by
`mcp__github__record` nor by a waiver:

- `{"action": "run", "pr": <n>, "dir"?}` checks that the checkout is the pull request's head and
  clean, runs the repository's `prepare` then `command` (argument lists, no shell, under a
  timeout, `{base}` replaced by the merge base for a tests-impact command such as
  `npx jest --changedSince={base}`), and records `pass` or `fail` with the command, its time and
  its test count. The tool stops at 570 seconds, the host's limit, and records nothing then: a
  command that needs longer is no light CI.
- `{"action": "status", "repo"?}` answers in one line what the repository's file holds.

Each repository's command lives outside the repository, in
`${CLAUDE_CONFIG_DIR:-~/.claude}/light-ci/<owner>-<name>.json`:

```json
{ "command": ["vendor/bin/pest", "--parallel", "--compact"],
  "prepare": ["docker", "compose", "up", "-d", "--wait", "mysql", "redis"],
  "waits": "Waiting for a slot",
  "timeoutSeconds": 600,
  "decided": { "at": "2026-11-14T18:30:00Z", "words": "<the operator's answer>" } }
```

or, for a repository where the operator refused it, `{ "off": "<his words>", "at": "…" }`. With
no file, or that refusal, its stacked pull requests are ready on their review and their forge checks: a check
still running at their head blocks them (`CI still running`), a failed one blocks them, and no check at all
leaves them ready on their review. The `Ready` line says so. The gate reads that key alone, never the command.

`waits`, optional, is the start of the line `command` prints when the place it needs is taken, by
another run for instance. At that line the tool ends the run and its process group, records nothing,
and answers `place taken, seen at <time>: « <line> », nothing recorded: run it again later`.

### Stacks

`pr-merge` with `stack: true` lands the stack the pull request is in, in one merge, its top's. Every member
meets its ready gate first, and every gap is said at once, nothing written if one misses. The engine then
checks that the top's head holds every member's head and the base (else it names the late one, or the base),
retargets the top onto the stack's base, runs the full CI of its head there (a base change starts none, so the
top is closed and opened again, its head unchanged: `GH_STACK_CI_START`, 45 s for the first check run, and
`GH_STACK_CI_WAIT`, 300 s from the reopening for them all; a red or unfinished one stops there, the top left retargeted and
said so), and merges it once, with a merge commit; GitHub marks each member below merged,
its head reachable from the base, and the engine waits for it (`GH_STACK_WAIT`, 45 s) and names any left
open. A failure after the top merged says it merged. A stack that is wholly one of GitHub's is merged by its top as it is: GitHub's merge lands every
member. The retarget landing needs merge commits and head branches deleted on merge: GitHub then deletes
each member's branch, retargets the next onto the base and marks it merged. A repository without either, or a
squash or rebase asked, is refused before anything. A stack that is no chain, or whose members in one of GitHub's stacks are not its bottom ones, is
refused before anything.

## Guards

**Ready.** Taking a pull request out of draft and merging it
(`gh pr merge --auto` included) meet the gate, which puts the `Ready` label itself
just before the act when the whole contract holds at the head, CI green included (a check the base
branch requires that has not reported at the head yet is not green), through the tool (`pr-ready`, `pr-merge`) and through the
shell (`gh pr ready`, `gh pr merge`, `gh api` on a pull request's merge, and the
engine's own subcommands, `python3 engine/gh.py pr-merge 12 --repo owner/name`).
An act that misses only records absent at the head (`<kind>: no record at <head7>`) goes through
without `Ready`. On anything else missing (CI not green, a
record that failed at the head) the act is refused before anyone is asked, and a pull request still carrying
`Ready` goes back to `Not Ready`:

```
github: <act> refused on <owner/name>#<n> at <head7>: not ready. Missing: <item>, <item>. What Ready needs is core's readiness contract (core/readiness.ts).
```

A pull request opened out of draft is not gated, and a
readiness GitHub did not answer is refused with `github: readiness of <owner/name>#<n> unverified: <error>`. Going back to
draft (`pr-draft`, `gh pr ready --undo`) always passes and moves no label, and the gate never does it, nor puts Ready on a draft, but for the act that leaves draft:
Ready follows the records at the head; a pull request just opened carries no label. A merge or an undraft in the
shell names its repository, else it is refused with `github: <command> refused: name
the repository with -R owner/name.`; a GraphQL merge or undraft names none and is
always refused, with the tool call to run instead.

**Outside the method.** On `LounisBou/claude-plugins`, the repository that builds the method, the ready
guard refuses no act and no `Ready` or `Not Ready` label is written (`OUTSIDE_METHOD`, `hooks/ready.ts`): its sessions verify what they judge useful and merge.

**Auto-merge split.** In the shell, a merge runs only in a
repository listed in `auto-merge.json`, and the ready guard applies on top.
Elsewhere it is refused, so the operator is asked in the
conversation through the tool (leaving draft there meets the ready guard):

```
github: gh pr merge refused on <owner/name>: this repository is not in auto-merge, so a merge needs the operator's explicit word. When they gave it, run mcp__github__gh pr-merge {"pr": <n>} on <owner/name>: it checks that the pull request is ready, then asks them in the conversation.
```

A CI undraft, as above, is the exception, through the shell and the tool alike.

**Git-flow into main.** Into `main` of `geonativefr/front-office`, `back-office`, `geonative-api` and `infra`, a
pull request is opened or merged from `release/X.Y.Z` or `hotfix/*` only (`MAIN_HEAD_RULE` in `hooks/main-head.ts`):
any other head, or one that cannot be read, is refused before the engine runs, through the tool (`pr-create`,
`pr-merge`, each member of a stack merged) and the shell (`gh pr create`, `gh pr merge`, `gh api` on a merge, the
engine's `pr-create` and `pr-merge`). A merge reads the pull request's base and head; an opening reads the base it
names, else the engine's `main` or gh's default branch, and the head it names, else the checkout's branch.

**Records.** No guard reads the records' path: a Write, an Edit, a MultiEdit, a NotebookEdit or a
shell command under the records root goes through.
`mcp__github__record` writes at the head the
checkout and the pull request share, on a clean tree, one kind per caller: E2E
for a session, each other kind for the plugin the record contract names its
producer. The waiver's rule is in `engine/REFERENCE.md`, « Records ». Once a
day at most, the start of a session prunes the head directories whose newest
record is older than 90 days.

## Observed guards

The guards of this module refuse only what cannot be taken back: a merge, a Write or an Edit of the auto-merge
and deploy lists, a shell command naming the deploy list, a deploy, a pull request
whose CI is not green or whose record failed (the gate every merge and undraft meets), a readiness that cannot be read. Every other guard observes: the call goes through and one refusal
event is written into the module's journal (`<config dir>/github/journal/`, core's learning
contract, under the guard's stable code), with no command or text in it. A journal that cannot be
written is one line in the transcript, and the call still goes through.

| Code | A call that |
|---|---|
| `github.exemption.write` | writes an E2E exemption or a check plan with Write or Edit |
| `github.record.e2e-stated` | records an E2E pass or fail with no run the tool performed or observed |

A refusal that protects something writes one refusal event too, under its own code (`REFUSED` in
`hooks/observe.ts`): `github.ready.held` (the Ready gate), `github.auto-merge.*` and `github.auto-deploy.*`
(the lists and their tools), `github.deploy.unlisted`, `github.net.blocked`, `github.main-head.refused` (git-flow into main), and `github.record.*` for each
refusal of `mcp__github__record`. A refusal that only
asks for a missing or malformed argument writes none.

Each of these events names its repository (`subject.repo`) and the pull request the call names (`subject.pr`):
the repository the call names, or the one a refused deploy is declared for, else that of the checkout it is
refused in. It is left null when it cannot be read; for a Bash act that names none while its line hides what
it acts on (a request on stdin, a GraphQL mutation, a pull request or a path that cannot be read), speaks of
`GH_REPO` or changes directory; and for any act of a line whose `-R` or `--repo` a substitution computes.

## Tests

Two suites, both offline — no network, no account:

```
bash tests/run-tests.sh        # the Python engine, served from fixtures, then the mod's tests
claude plugin test             # the mod alone, with stubbed process/fs/ui calls
```

## Licence

MIT.
