# The orchestrator's machine-wide state

Every file the orchestrator writes under its state, who writes it, and how. The state has three
roots (core's `orchestration.ts` and `roots.ts`):

- **protected**: `<config dir>/claude-orchestrator/`, or `ORCHESTRATOR_STATE_DIR`. What runs or is
  trusted: `venv/`, the launch files under `prompts/`, `mcp.json`, `models.json`, `routing/`,
  `container-hosts` (it picks the machines a spawned session's `docker run` runs on), `quota/` (a reading picks the configuration directory a `--plan auto` spawn runs on), `home-release.log` (the launch script's shell appends to it), the status line tap's files, `sleeping.json`, `plan-switch.json` (it picks a successor's configuration directory), `coordinator.json` and its lock, `iterm-restart/`, `iterm-order.json`, `remote-machines.json` (it picks the ssh destination of a remote view), `remote-machines-proven.json` (the destinations it is written back from), `remote-views-closed.json` (the views the operator closed, opened no more), `views/` (the launch files iTerm2 runs), and
  `data-root.json`;
- **data**: the directory the protected root's `data-root.json` names (`{"version": 1, "dir":
  "<absolute path>"}`), else the protected root. What any session writes. Nothing read there decides
  what runs, but a remote row (`store/remote-rows/<name>`, under the module root): its `machine` and
  `home` pick the view the coordinator opens, bounded to a destination `remote-machines.json` maps
  and a socket of a home server's shape (`orch-<8 hex>`), checked again at each read. Every item not named protected above is data, the table's and these: the briefs and
  dispatch records, `records/`, `todo/`, `words/`, `coordinator/` and `coordinator-check.json`, `round/`, `op-questions/`,
  `round-woken.json`, `round-listed.json`, `chains/`, `auditors/`, `ci-watch/`, `ci-gate/`,
  `draft-guard/`, `prs.json`, `prs.log`, `prs.wanted`, `sweep.stamp`, `sweep.at`, `deck.json`, `pane-asked.json`,
  `pane.json`, `pane-open-*`, `close.log`, `home-ended/`, `audits/`;
- **module**: the hooks module's own files, `ORCHESTRATOR_MODULE_DIR`, else the data root of
  `<config dir>/claude-orchestrator/`.

Goal 1 of the orchestrator's refoundation design (the repository's specs): every such fact is kept by core's
store (a lock `<path>.lock`, a unique temporary name, one rename). A hooks module has no
`node:fs`; it reaches the same convention through `core/store-io.ts` over its own `$`, a script
through `core/store.ts`. A temporary file older than core's `STALE_MS` was left by a writer
killed between its write and its rename: the module removes those at each session start and at
each read of the store and of the round.

Concurrent writers are separate processes: the hooks module of each session, the scripts, the
Python launcher.

| File | Root | Writers | Discipline |
|---|---|---|---|
| `store/sessions/<id>` | module | the session's own hooks (measure, usage); any reader removes a dead row | one writer, one rename |
| `store/gates/<id>`, `store/successors/<id>`, `store/reloads/<id>` | module | the session's own hooks (`reloads`: the last reload its module asked the host for, read by the module that follows it and by the status line, the repository's `../../../docs/contracts.md`, « Reload record ») | one writer, one rename |
| `store/copies/<id>` | module | the session's own hooks, at its start, a reload's too: the directory of the module's copy it runs, so that a replaced copy's beats decide no reload (`guards.ts`) | one writer, one rename |
| `store/due/<id>` | module | the orchestrator `<id>`: the rows it was told had reached their `until` date, one a line, record, row and blocker (`row-due.ts`) | one rename; removed with the session's row |
| `store/held-deliveries/<orchestration>` | module | the hooks of the session holding the orchestration: the delivery reports and close lines not told yet, a JSON list, each removed once its prompt is taken (`delivered.ts`) | under its `.lock`, one rename |
| `store/closed-delivered/<id>` | module | the orchestrator's hooks, before the close of the session `<id>` on its delivery, removed when the close fails and by that session when it is resumed (`closed-delivery.ts`) | under `<id>.lock`, one rename |
| `store/ended-rest/<id>` | module | the launched session `<id>` as it ends itself at rest, or the supervising session that closes it there: its name, its checkout and what it holds, the end of its last turn, the session that held it; removed by that session's start when it is resumed, and a day old by the next one written (`ended-rest.ts`) | under `<id>.lock`, one rename |
| `store/remote-rows/<name>` | module | the coordinator's pull (`keepRemoteRow`), which keeps a row read over ssh only when newer than the one held; any reader removes a row whose update time is read and past a day, and leaves one it cannot read | one rename under `<name>.lock`; a reader removes a row met stale only after reading it again, still stale, under that lock |
| `store/remote-sessions/<machine>.json` | module | the coordinator's pull (`keepRemoteSessions`): the live sessions of no role of that machine, each with its open wait and the questions it wrote in its tab, read in its own store, `{"at", "sessions"}`; read by the deck and `view-show.sh`, none past `SESSIONS_STALE_AFTER_MS` | replaced whole at each read, one rename |
| `left-rows/<name>.json` | data | the orchestrator's own hooks, at each turn's end and start (`leaveOwnRow`), unless the coordinator runs on this machine; removed at its session end when no live session of that name runs (`forgetLeftRow`); stamped again on the inbox timer once older than `ROW_REFRESH_MS` (`refreshLeftRow`) | replaced whole, one rename; read over ssh by the coordinator's pull (`hooks/remote-pull.ts`) |
| `left-entries/<id>.json` | data | the orchestrator's own hooks, at each turn's end, unless the coordinator runs on this machine: its closing proposal while its wait is one, every other file of its session removed (`leaveProposal`), none at its session end | replaced whole, one rename; read over ssh by the coordinator's pull, which enters it once in its round, its archived entry included (`enterLeftEntry`), and withdraws the open entry of one no longer there on a reading whole (`withdrawTakenBack`) |
| `left-lines/<id>.line` | data | the session whose `todo add` with no image is for a coordinator not registered here (`leaveLine`), one file a request, named by its `ref`; the coordinator's pull, which removes over ssh each it took or that is no request, and says once each it leaves (`takeLines`) | one rename; the `[module-todo]` line of `round/todo-inbox/`, read over ssh and recorded once by its `ref` |
| `store/carried/<holder>.jsonl` | module | the session whose `todo add` for an orchestrator on another machine was not written there (`keepWaiting`); the coordinator's pull, which takes out each request it wrote into that orchestrator's inbox (`carryWaiting`); a session of that name running on this machine, which takes out each request it was told (`takeWaiting`) | one JSON line a request, `{to, set, at, reason}`, appended or rewritten under the store's lock; shown as `carried` lines in the coordinator's facts |
| `store/remote-seen/<name>` | module | the coordinator's pull, the first time it reads a row of that name (`seenOn`) | `{"name", "machine", "at"}`, one rename, never removed: a request for that name with no current row is kept waiting for the pull, never sent (`todo.ts remoteOf`) |
| `round/<id>.json` | data | the hooks of every session (sender, pane, delivery, successor move); the coordinator's `settle` (hooks too), `round-archive` and `succession.sh takeover` | read-modify-write under the entry's lock |
| `op-questions/<YYYY-MM>.jsonl` | data | the hooks of the asked session, on a message he types that holds a question mark in his own words or a sentence opening on a question's (the prompt the launcher typed to start the session, the file `ORCHESTRATOR_PROMPT_FILE` names, set aside), and on his command `/question <words>` (the question, then the answer taken from the visible text of the turn that takes it, steps joined, with where its longest step begins, `head`; while the question is open, what the turn has said so far, `said`, rewritten at each step; withdrawn when the session could not be handed his command's; a typed one stays open until a turn answers it) | read-modify-write of the month's file under its lock, one line a question rewritten in place; a line that does not parse is kept and skipped |
| `op-questions/remote/<machine>.json` | data | the coordinator's pull, at each read of that machine | one temporary file renamed into place: the instant, why the read failed if it did, the month files' latest lines of the last read that did; read by the « Réponses » tab alone (`hooks/op-question-pane.ts`) |
| `store/waits/<id>` | module | the session's own relay and its wait's deadline (`wait-deadline.ts`); the coordinator's hooks and its `settle`, forgetting a fingerprint | under the file's lock; a write merged with what another process changed since this one read it (`mergeWait`) |
| `auditors/<tty>.json` | data | the launcher, at an auditor given a tab: its placement (`session`, `launcher`), which `move` reads | replaced whole, one rename |
| `chains/<tty>.jsonl` | data | every launcher process (spawn, close, move, takeover) | read-modify-write under the chain's lock (`chains.ts`, through the launcher's `chain_store`), a unique temporary name |
| `round-woken.json` | data | the coordinator's hooks (two at a succession) | ids added under the file's lock, the list read again first |
| `store/coordinator-learnt` | module | written by earlier releases only: the last coordinator a peer message taught | read by no route of this release |
| `pane-open-<name>` | data | the session's own hooks, on his word (the command, the tool, his ✕): present while the role's supervision pane is open, `<name>` the session name without its reference; read by the successor's first turn start | one rename; removed by his close |
| `deck.json` | data | every session | a view of the store, written only when it differs from the file or the file's stamp is a minute old (`DECK_REFRESH_MS`), looked at about once a minute while every session rests (`hooks/deck-beat.ts`); format fixed by `hooks/tests/golden-deck.ts` |
| `pane-asked.json` | data | a program outside the sessions, by `desk.sh show`: the session and the tab its supervision pane is asked to be on, and when; looked at by every session about twice a second (`hooks/pane-asked.ts`), obeyed once by the one it names, not past ten seconds | replaced whole, one rename |
| `sleeping.json`, `coordinator.json` | protected | the coordinator's scripts | under the coordinator's lock |
| `plan-switch.json` | protected | `coordinator.sh facts --switch`; the launcher reads it at a succession with no `--plan`, for a caller launched before its `at` | written whole, one rename |
| `remote-machines.json` | protected | the coordinator's hooks, adding a machine a remote row names once ssh to an alias or a `~/.env` login of its name answers with its host name, and `machine-add.sh`, the same check on a destination given at run time (remote-view.ts, machines.ts); read by the coordinator's hooks | `{"version": 1, "machines": {"<label>": "<ssh destination>"}}`, read whole, refused whole when a label or a destination is not of its shape; written under `<path>.lock` over the file as it stands then, a refused file never written over |
| `remote-machines-proven.json` | protected | the coordinator's hooks, copying each entry of `remote-machines.json` it lacks (remote-view.ts keepProven) | the same shape; read by the coordinator's hooks, which write a machine it holds back into `remote-machines.json`, gone or lacking it, once that destination answers again with the machine's host name |
| `remote-views-closed.json` | protected | the coordinator's hooks, keeping a view whose tab the operator closed while its server runs, forgetting it once that server ends or another starts under its socket (remote-view.ts), and `view-reopen.sh` (machines.ts); read by the coordinator's hooks | `{"version": 1, "closed": {"<machine>\|<socket>": "<server start>"}}`, a refused file read as none; written under `<path>.lock` over the file as it stands then |
| `views/<machine>-<socket>.sh` | protected | the coordinator's hooks, opening a remote view | one rename, under `<path>.lock`, held across the process table read again, the server's check and the opening |
| dispatch records, `records/<session>` | data | `dispatch-record.ts` | under core's lock |
| `measure/<id>.json` | module | the session's own gauge | one writer, replaced whole in one rename, removed (never emptied) at compaction, kept at session end and pruned by `install.sh` past 90 days; read as unmeasured when empty or partial |
| `measure/<id>.brief` | module | the session's own gauge | the brief path of a launch that exports one, replaced whole in one rename; kept at compaction and session end for a resumed session's cost, pruned by `install.sh` as `measure/<id>.json` |
| module log | module | every process | appends, refusing a link |
| `close.log` | data | the launcher | appends, refusing a link |
| `iterm-restart/<UTC time>/` (`state.json`, `report.md`, `log`) | protected | the coordinator's `restart`, then the process it starts | one writer at a time, `state.json` in one rename, it and `report.md` their owner's alone to read (they hold the lines that resume a session); a state that is not the user's own, under this root, is not read |
| `iterm-order.json` | protected | the launcher: before each tab it closes or makes, when a `verify` takes a predecessor's place, after each `spawn`, `close`, `move`, `rotate`, `list`, `home` or `home-release` that reached the app, and the restart's live read and its restored order when whole | read and written under its lock, one rename; `windows`, the tabs' order of the app as its last read found it, what a restart keeps when iTerm2 does not answer; `places` (`tab_order.py`), each window's tabs in that order with the closed ones kept where they were, what a reopened session goes back to; not written in a dry run |
| `home-release.log` | protected | the launch script of a home move | appends |
| `sweep.stamp` | data | every session's stop gate | one rename, before the sweep runs |
| `sweep.log` | data | `workspace.ts sweep` | appends, one line before each removal, refusing a link |
| `sweep.at` | data | `workspace.ts sweep` | one rename before each pass and item: what this sweep is on (the stop gate logs it), then the cursor the next one takes up |
| `draft-guard/<kind>-<hash>.json` | data | `draft-guard.ts` | a unique temporary name, one rename (core's `writeAtomic`); a cache that cannot be written is no cache |

A link a session plants in the data root at the last name of a file a writer uses is never written
through. A file replaced whole is renamed into place: the rename replaces the link and its target keeps its bytes (a
hooks module's `mv -f` onto a link to a directory moves the file into that directory under its unique
temporary name, never an executable's, and the name keeps no fact until the link is gone). An append
or a truncation opens its file refusing a link (`O_NOFOLLOW`, `[ -L ]` in `log-append.sh`) in a
directory that is none. What remains is a race, not a link planted beforehand: one planted between
`log-append.sh`'s `[ -L ]` test and its `>>`, between the launcher's walk of the home-end marker's
directories (`open_data_file`) and its open, or between `openLog`'s `lstat` of the log's directory and
its open, is followed once. A link at a directory between the data root and the file is refused by
the appends and by the `draft-guard/` cache (which is then no cache); the store's writers, their
`rm -f` and the prunes of `store/` and `measure/` follow it. A hooks module's temporary name is
unpredictable (the time and six random characters), not refused when it exists.

A writer in another language reads the convention as data, `core/store.json` (the launcher,
`iterm_agent.py`, `path_lock`).
