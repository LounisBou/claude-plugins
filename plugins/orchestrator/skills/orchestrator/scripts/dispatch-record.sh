#!/bin/bash
# dispatch-record.sh - one row per dispatch, and the signal the routing rule needs.
#
#   dispatch-record.sh open    <record> --class <c> (--tier <deep|standard|light> | --model <alias> [--effort <level>]) [--label <text>] [--blocker <b>] [--cascade] [--explore] [--from <owner/name>#<n>|none] [--seen "<what was seen, where, when>"] [--goal <G>] --done "<what is true when it is finished>"
#   dispatch-record.sh seen    <record> <id> "<what was seen, where, when, or the operator's dated words>"   (a finding becomes a defect)
#   dispatch-record.sh finish  <record> <id> [--goal <G>|none] [--done "<what is true when it is finished>"]
#   dispatch-record.sh round   <record> <id>
#   dispatch-record.sh review  <record> <id> --head <sha> [--norms tool|none]
#   dispatch-record.sh verdict <record> <id> --head <sha> --result <pass|fail|accepted> --words "<a few words>" [--findings <index path>] [--reviewed]
#   dispatch-record.sh fixed   <record> <id> --head <sha>   (the correction round, verified)
#   dispatch-record.sh surface <record> <id> (--ui <owner/repo>#<n> | --minor <reason> | --none)
#   dispatch-record.sh audit   <record> <id> --head <sha> --images <n> [--defect "<text>"]...
#   dispatch-record.sh ready   <record> <id> --head <sha>
#   dispatch-record.sh close   <record> <id> --verdict <text> [--from <owner/name>#<n>|none]
#   dispatch-record.sh defer   <record> <id> --ruling "<his words, dated>"   (the operator deferred this open row; its blocker is first its revisit date, `until <ISO UTC time> — <reason>`)
#   dispatch-record.sh undefer <record> <id>
#   dispatch-record.sh blocker <record> <id> <b>   (what the open row waits on: none | PR <owner/repo>#<n> merged | row <n> closed | release installed | until <ISO UTC time> — <reason> | measure <what>)
#   dispatch-record.sh note    <record> <id> "<text>"   (the open row's note of judgment; "" removes it)
#   dispatch-record.sh agent   <record> <id> "Work: <subject>" [--setting <key>=<value>]... | "" "<name>"   (the session working the open row; the launcher writes it at a spawn or a rotation given the brief, with the settings it launched it with, `launch`; "" takes <name> off a row that still holds it)
#   dispatch-record.sh escaped <record> <id>      (a defect got past this row's review)
#   dispatch-record.sh cost    <record> <id> --session <session id> [--recount]   (adds that session's measured cost)
#   dispatch-record.sh facts   <record> <id> --head <sha> [--pr <owner/name>#<n>]... [--kept <severity>]... [--set-aside <severity>]...   (the review tool writes it; severity: critical, important, minor or unknown)
#   dispatch-record.sh summary <record> [--open [--ids | --label <id>[,<id>...]]]
#   dispatch-record.sh yield   <record> [--since <date>] [--until <date>] [--repo <owner/name>]...   (what each class and lane found and cost, then the defects per merged pull request of each repository; reads only)
#   dispatch-record.sh goals   <record> init --spec <path>|none [--aim "<text>"] [--goal "<text>"]... [--replace]
#   dispatch-record.sh goals   <record> status | plan <G> --phase "<text>" | met <G> --evidence "<token>"...
#   dispatch-record.sh goals   <record> rule-out <G> --ruling "<his words>" | defer <G> --ruling "<his words, dated>"
#   dispatch-record.sh goals   <record> reopen <G> | check [--json]
#   dispatch-record.sh pr      <record> <owner/name>#<n> (--working "<agent>" | --review "<agent>" | --waiting "<what>" | --parked "<his words, dated>")
#   dispatch-record.sh pr-archive <record> <owner/name>#<n>
#
# `pr` sets the pull request's one line in the ledger the record carries beside its rows, and
# prints it in the operator's words; `pr-archive` moves the line to the archive beside the record.
# `--review` is a review session's `--working` (the launcher's, at its spawn): a line gone to a wait takes
# back the agents it kept. The line's shape, its statuses and what « unattended » means are core's (`pr-ledger.ts`,
# docs/contracts.md); the hooks module archives on its own the line of a pull request the forge no
# longer lists open.
#
# A row holds its own state: every planned item and ruling is a row from the moment it is decided,
# its blocker (`--blocker`, then `blocker`) what it waits on, its note the judgment a successor
# needs on it. `summary --open` prints both; the takeover (`succession.sh takeover`) checks each
# blocker on its artifact and reads an open row whose blocker fell and that no live agent holds as
# READY NOT STARTED. A row written without a blocker has none recorded.
#
# An open row times itself (lib/row-wait.ts): `phase` (blocked, unheld, held) since `phase_since`, and on every
# write that ends a phase `blocked_ms`, `unheld_ms` and `unheld_max_ms`, which the weekly report reads. A blocker
# with no date is named in `phase_on` and its stretches kept in `waits`, for the report to end them. A row
# opened before these fields is not tracked; an agent that died and was left on its row counts as present.
#
# A row holds its agent: the launcher writes the name of the session it spawns (or rotates in) on the row its
# brief's `Row:` line names, `agent`; the takeover, the « Sujets prêts sans worker » line and the module's wake
# read that name against the sessions the launcher lists running, and nothing else. An agent put on another
# row later is written by `agent`; a session that ends frees its row with no write, but one the module closes
# done at the merge of its pull request has its name removed from the other open rows that held it.
#
# A blocker that waits on a moment is `until <ISO UTC time> — <reason>` (`until 2026-11-15T11:00:00Z — the
# change window`, the time to the second, `Z` only): it falls once that time has passed, read on the clock by
# the takeover and by the « Sujets prêts sans worker » line. The reason is required at `open` and `blocker`
# (the row's `why`, which the takeover prints beside the date); a reason that names a measure,
# a figure or a question id is refused toward `measure`, but on a deferred row or a row with no
# agent, which take none. A blocker that waits on a measure is `measure <what>`
# (free words): it never falls by itself; the orchestrator sets it to `none` or closes the row. A
# row with no agent takes none, whatever its class but a planned reading, and no date either, at `open` or
# `blocker`: it gets an agent, whose first phase is the measure, or waits on an artifact the module reads (`PR … merged`,
# `row … closed`, `release installed`). No row with no agent takes a date, whatever its class, but a reading planned at an instant
# (class `measure`, `investigation` or `proof`): a date alone is that, and the operator's deferral (`defer`). The module names a defect row nobody is on, at each turn end
# (« Défauts sans worker ni date ») and to the watch, unless what its blocker waits on is still to come.
# A defect nobody saw happen is a finding: `open` of a class `defect`, `fix` or `bugfix` with no `--seen` writes the row
# as class `finding` and says so. A finding calls no worker and holds no wait; the module names the open ones once
# (« Constats de lecture non lancés »), for one question to the operator. `seen` makes it a defect: what was seen in
# service, at a trial or by a red test, or his dated words that order the fix; his refusal closes it.
# A row's definition of done is written at its opening: `--done`, one sentence of what is true when it is finished,
# and `--goal`, the goals.md goal it serves. No row opens without its sentence (the operator, 2026-12-26: « on ne
# laisse pas de ligne sans fin »); one with no goal opens, counts outside the goals, and `open` says so. `finish`
# gives or changes them on an open row; the phase brief carries both, and `close` says the sentence again. A row
# opened before the sentence was required has the end of its class (core's `rowEnd`): a reading is reported, any
# other work is merged. Once every goal is met or ruled out, the module names the open rows outside them for the
# operator's ruling.
# A deferred row carries its revisit date as its blocker, `until <ISO UTC time> — <reason>`: `defer` refuses a row
# without one (a defect with no agent gets it from `defer --until "until <ISO UTC time> — <reason>"`), and `blocker` leaves a deferred row its date. When the date comes, the takeover reads the row
# DEFERRED DUE and the « Sujets différés » line puts it to the operator, relaunched or dropped.
#
# `open` prints the row id. `summary --open` prints only the open rows, for a takeover that
# has no use for the statistics. `--ids` narrows it to one `<state>=<count>` line per state, then
# `ids: <id> <id> ...`, no label; `--label <ids>` prints the full line of the open rows named,
# nothing else, and says on stderr which named row is closed or absent. A successor reads the
# counts and the ids, then the labels of the rows its Live state omits: 99 open rows printed
# whole once cost a birth 25,371 characters. A row (or a goal) the operator deferred stays open and carries
# his ruling; the summary shows it as `deferred=` with that ruling, and `declare_wait` takes the
# deferred wait `<n> items`, n the deferred rows and goals together, once every row and goal
# still open is one. The record is JSON lines: appendable and greppable.
#
# Why it exists: the routing rule says a tier drop that costs more than one round is
# reverted for its class. Nothing measured that, so the rule could only be applied from
# memory - and an economy nobody measures is one that always looks free, because its cost
# lands rounds later where nobody attributes it. `summary` names the classes where the
# drop did not pay, so the reversion is a reading rather than an impression.
#
# A row closes at its merge; one whose defect is seen again is opened again.
# Words that claim no occurrence (`0 occurrence`, `not seen again`...) at `close`, `defer`, `note` or a
# dating `blocker` name what was read for it, `detector: <what was read>`.
#
# `review` records the head a review session read, and `fixed` the correction round the
# orchestrator verified on the artifact (with no review, or at another head, it records what it was
# given and warns; the same head again records nothing). Whether a pull request is ready at its
# head is the github ready gate's, never this script's: `ready` checks the surface and the
# screenshots' audit only, and prints no label command.
#
# `verdict` keeps level 1 of a review, the only one the orchestrator reads: the verdict, a few
# words, the rounds the row counted then, and the path of the review session's findings index (level 2, one line per finding, each
# naming its detail file, level 3, which only the fixing session reads). The review tool
# (`mcp__orchestrator__review` given `record` and `row`) writes it with the gate's record, in one
# call; `summary --open` prints it, at its head, on the row's line. A new review round voids it.
# A verdict, an acceptance too, is refused unless github holds, at that head, a review pass or fail posted by another session than
# the one writing (a review session's): the orchestrator's own word never lifts the succession guard.
#
# `surface` and `ready` carry one rule: a pull request that changes what a user sees carries
# screenshots of it. The rule was in the rulebook, the phase brief and the review brief, and
# five front-office pull requests were still declared ready without one image - two
# « skipped, no data on the reference account », three never shot at all. So the row says,
# once, whether its pull request changes a frontend surface (`--ui`, naming the pull
# request), makes a change the orchestrator ruled minor (`--minor`, with the reason the
# operator will read), or changes none (`--none`); `ready` refuses a row that says nothing,
# and on a `--ui` row reads the pull request's description and refuses it when no image is
# there. The surface lives beside the review, not in it: a new review round must not erase
# it. This is a default refusal, unlike the warning of `fixed`; a project with no frontend
# says `--none` on its rows.
#
# `audit` and `ready` carry another: an image is looked at, not only counted. On one day three
# captures showing a defect - an off-centre icon in a control unlike its neighbours, a button
# pushed onto its own row past the edge of the controls above, an « after » image with stray
# text left in a search field - were each read by an orchestrator and passed, because every
# check asked only whether the images were there and showed the surface. So the orchestrator
# records the audit of the images at a head, made by the screenshots agent (a read-only agent
# that opens each image on its own, so the orchestrator's context never carries them): how many
# images it audited (`--images`) and each defect it reported (`--defect`, once per defect; none
# means every image is clean). A new audit replaces the previous one, and a review round does
# not erase it. On a `--ui` row, `ready`
# refuses when no audit is recorded at the head in front of it or at the reviewed or fixed
# head, when the audit covers fewer images than the description
# carries, and when it recorded any defect: the defect is fixed, the capture retaken, and the
# images audited again. `--minor` and `--none` rows are not held to it. Whether the audit was
# honest stays the orchestrator's; the record makes it a step nobody can skip by forgetting.
#
# A pair row names the model alias and the effort it ran on, and `cost` adds each session's
# measured cost to it - the corrective rounds of a dispatch are part of what it cost. A
# session whose model has no price marks the row `cost_incomplete`, and the summary's
# `cost_avg` leaves it out rather than rank a pair on part of its cost. `--explore` marks a
# dispatch one notch below its class's pair: one that costs a corrective round, or lets a
# defect escape, freezes the class (`frozen=`); three that close in one round promote the
# lower pair (`promote=`). Rows written before pairs existed read as tier rows, unchanged.
#
# What sizing the review is decided on is written on the row by the steps themselves (lib/yield.ts):
# `open` and the first `agent` the accounts' quotas (`spend`), `verdict` one reading per round
# (`reads`), `facts` the findings it kept and set aside by severity and, with `close` and a `note` that says `<ref> merged`, each pull
# request's lines outside tests, read on the forge, and its lane (`prs`, `lines`, `lane`). `--from` names the pull
# request a defect came from (`from`, with whether it left unreviewed); `close` asks it of a defect
# row that says none. `yield` prints the table of the rows opened in a period; a row written before
# carries none of it, and the table counts what it could not.
#
# The record belongs to the PROJECT being built, not to this plugin: the default table
# ships here, a project's corrections belong with that project's state. Inside it a record
# has ONE owner, the orchestration whose stop gate and pane answer for its rows: the first write of an
# orchestration names it in `<record>.owner` (its name as the host spells it, without its reference), and a
# takeover passes it on. The owner refuses no write: any session that takes up the project's work, of
# another orchestration or of none, writes its rows; such a write leaves the owner as it is and registers
# nothing. A read (`summary`, `goals status|check`) claims nothing, and registers the record only for its owner.
#
# Every write by the owner or on a record with none, and every read by the owner, also registers the record's absolute path under the host session that ran
# it, in `<state dir>/records/<CLAUDE_CODE_SESSION_ID>` (one path per line, no duplicate). An
# order noted « to plan after the round » in prose alone was lost once: nothing read it back.
# A row opened for it is read back by `declare_wait` (hooks/wait.ts), which refuses a done
# while a registered row is open, and by `summary`, which lists the open rows. Registering never fails a command.
#
# `goals` keeps the spec's goals of the build in `goals.md`, beside the record (the grammar
# and the reasons are `goals.ts`'s header). A build was once declared done against its plan
# while its plan had moved three of the spec's five goals « after the build », and no row was
# ever opened for them. So `open` refuses while no `goals.md` sits beside the record (a build
# with no spec says `goals <record> init --spec none`), warns on every open goal no phase
# carries, and `declare_wait` refuses a done while a goal is open, lacks evidence, or was ruled
# out without the operator's words. `goals init` registers the record even before its first
# row, so the declaration finds the goals from the first write.
#
# The subcommands themselves are dispatch-record.ts, beside this launcher; this header documents both.

. "$(dirname "$0")/node-ts.sh"
node_ts_exec dispatch-record "$(dirname "$0")/dispatch-record.ts" "$@"
