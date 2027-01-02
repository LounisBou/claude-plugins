# orchestrator

One session supervises implementer sessions, writing itself only a correction of a few lines:
it writes their briefs, reviews every delivery on the artifact rather than on
the report, replaces a worker that no longer advances, and once compacted reads its
state again from its dispatch record. This plugin packages that method, the terminal tab
tooling it needs on macOS, the briefs as templates, and a context gauge any
session can read without depending on a particular status bar.

## What you get

| Piece | What it does |
|---|---|
| skill `orchestrator` | The rulebook. For work ending in a pull request it loads the `method` plugin's `method:lifecycle`, which owns the lifecycle, done and the formats; an investigation is a row delivering a report. Ten principles, then the references read at the moment of the action: phase and PR rules, the worker prompt recipe, the workers' lifecycle (the orchestrator launches, verifies, controls, terminates and replaces them), review on evidence, review rounds run in disposable sessions, what a round costs and the three ways to shorten it, context rotation, the orchestrator's own succession, shared-machine discipline. Its `workspace.sh` makes a clone per phase (`create`) and a pinned worktree per review round (`pin`, `--pr <n>` recording the pull request it reviews), deletes either together with the host's temporary directory it used (`delete`), and sweeps the leftovers whose pull request is merged or closed (`sweep`) — never a dirty tree, unpushed commits, a pin whose head is on no branch nor at its pull request's head on the origin, or a directory a live process works in. |
| skill `iterm-agents` | `list`, `spawn`, `verify`, `resolve-tier`, `close`, `move`, `rotate` iTerm2 tabs running agent sessions, through the app's own API rather than by typing into a shell. Placement anchors on a tty or on `self` — after the caller's last open worker, so a window reads as launch order. The prompt goes to a file and the typed command stays short; the tab runs the launch through the operator's login shell, so the agent inherits the full PATH; spawn waits for the host CLI on the new tty and fails loudly otherwise; tty-exact close with a title guard, which also deletes the stood-down session's checkout or pin once its process is proved gone, a worker's clone excepted: it stays for `spawn --resume` and the sweep ends it (`--keep-checkout` keeps it from the sweep once its owner is gone); spawn-and-verify before close on rotate. A session with no role name is outside the method: the launcher lets it launch any session, with a role (`--open` an orchestrator, `--wake` one) or with none (`--title-free`). |
| skill `model-routing` | Which model/effort pair a dispatch gets: pay for judgment nothing downstream re-checks. A table by class of work, five readings for the cases off the table, escalation as a rotation, and the false-economy rule. Dispatches run on a model/effort pair, picked from the most specific table that names one. Its `routing.py` reads what a session cost and picks the pair for a class. Tables in the operator's state directory name models; only tier/effort defaults ship in the plugin. |
| skill `coordination` | The coordinator's role, outside every orchestration on one machine: answers from the facts, flags collisions to both sides, gates nothing, relays to the operator what is his. The orchestrator's and the auditor's skills say nothing of it. |
| `templates/` | Phase brief, rotation resume brief, orchestrator takeover text, review brief, audit brief, with the sections the rulebook makes mandatory. |
| script `poc.sh` | A project's set of proofs of concept (two variants, three at most), its state under the data root, and the guards of its publication: his feedback recorded and closed by the publication that cites it, a validated point removed from every steps file and from the served catalogue at once, the set's pull requests kept on one pile, and a publication refused on an id outside the set, a validated point still shown, an open feedback no steps line cites, an open head of the stack missing from the variant, or A missing from B; then the preview plugin's `preview.sh publish`, and every point's screen opened at 390 and 1280 px through the local router after the project's sign-in (Playwright, `poc-browse.py`), the links printed only when each one reaches its point and none is blank or logs an error of its own origin, the publication undone otherwise (the id serves again what it served before, or nothing); each variant served under `<set>-<variant>`. A failure that shows only as a failed load from another origin (an API on another domain that is down, say) does not fail a screen. `status`, and `sweep` (the `pgrep -f` patterns of the project's `<checkout>/.claude/preview.json`), both run by the takeover. The header of `poc.ts` gives each command. |
| script `rhythm.sh` | An audit's net balance read from git alone: merges per week by conventional-commit type, and lines added and removed under product globs against instrument globs. |
| `/orchestrator:install` | Creates the state directory, unwires any tap a previous install left in front of your status line, prunes what the tap left behind, and writes the short names as user commands, and sources the plugin's shell file from your `.zshrc` or `.bashrc` with one added line. Idempotent; refuses a host older than 2.1.287. |
| `/orchestrator-uninstall` | Restores the previous status line, removes the state directory, the short names' user commands and the profile's line. |
| `/orchestrator:status` | Context fill: an orchestrator reads itself and its workers, any other session every live one. |
| `/supervision` | Opens one pane whose first rows are a bar of five tabs, always in this order, « Sessions » (« Workers » in an orchestrator), « Questions », « Réponses », « Décisions » and « Demandes » (below), and closes it when typed again; in a session that is neither coordinator nor orchestrator, the last four. The shown tab is in colour and bold, its frame open onto its content; the others are framed and dim, « Questions » and « Décisions » in the warning colour while something waits for you there. A click on a name shows its tab, and so does Enter once `Tab` reached it in the pane holding the keys (`ctrl+x tab`). The pane opens on the first tab, on « Questions » when a coordinator has one to answer. The bar stays in view while the content scrolls, and shortens the other names in a pane too narrow for them. Showing a tab starts it at its top, « Réponses » at its end. The pane's ✕ closes it whole. The first tab, the supervision pane, is kept on screen with each session's fill and redrawn every 20 seconds while open, and within 2 seconds of a change in the round: in a coordinator session (`Coord:`), the orchestrators, auditors, coordinators and named sessions of no role of this machine, its own line marked `(this session)`, each line with its role, its account, the workers it has alive at that drawing (`compte 2 · 3 workers`, no count at none; a figure the facts do not carry is drawn as nothing, and logged once in `hooks-module.log`) and its context — the orchestrators on another machine too, labelled `remote <machine>`: their module sends the row silently, only when the wait or a 5 % band of the fill changes, and the coordinator's module stores it without a model turn, and its pull reads the live sessions of no role there — its own workers in an orchestrator session (`Orch:`). It opens when typed, or when the operator asks in plain words to open or close the supervision, through the module's `supervision` tool; the role keeps whether its pane is open, so a successor puts it as it was — open stays open, a pane he closed stays closed — and nothing else opens it; the other tabs come with it each time. While no session of an orchestration works, its block says what each waits on, and until when (this machine's sessions only). In a coordinator, each orchestrator with workers has under its block a button `▸ workers` (saying how many wait for you), folded at first, that lists them on two cut rows each: name, state and for how long, then what it blocks or the dispatch record's open row that names it (of an orchestrator on another machine, only the workers its machine sends, the others counted). |
| `/orchestrator:succeed` | Runs the orchestrator succession, on the operator's word alone: a full orchestrator is compacted by the host where it runs (`hooks/compaction.ts`). |
| module `session.compact`, `prompt.submit` | One compaction, the host's (`hooks/compaction.ts`): the module lowers the window of an orchestrator and an auditor so that it falls near 300,000 tokens, and adds one line after the summary telling the session where its state is read again (an orchestrator, `succession.sh state <dispatch record>`: its open rows and their notes; an auditor, his words in its brief, then the last section of its report). A change of the model answering a session is said to the model in front of its next prompt, in every session. |
| module gate `tool.call` (Bash) | The kill guard enforced in-process by the hooks module, in sessions the launcher spawned only: a kill by name or pattern is refused, a kill by the recorded pid, `pkill -P "$(cat <file>)"` of it, or `pkill -f <path>` of a path under the session's own scratchpad passes; the operator's own sessions are untouched. A forced push is refused by the forge (`/github:protect`). |
| module gate `tool.check` (Bash) | In a session the launcher spawned and named `Work:` or `Review:`, its subagents included, a call the host would put to the operator for a dangerous removal is refused before any dialog, with what to do and the host's first sentence: a removal on a variable, a glob or a workspace directory, and a script or a line the host cannot read, which may remove nothing. The host's check decides what it flags; the hook reads its verdict's reason, never the command, and loosens no verdict: a check the host rewords, or a session that cannot be read, keeps the host's dialog. In the same sessions, a call the host would put to the operator whose command holds `/tmp/../` is refused too, saying to write the real path: `/tmp` is a link to `/private/tmp` on macOS. Every other session keeps its dialog. |
| module gate `tool.call` (Bash) and `session.start` | No session of the host runs in the background, by the operator's order, in every session: a Bash line that runs the host's CLI to start or resume one (`--bg`, `--background`, `attach`, `respawn`) or to run its daemon (`daemon run`, or `daemon` bare) is refused, a print run asking for `--bg` included; a session the host started as a background one ends at start, its own process signalled once its host record proves it. A print run (`-p`) and `plugin test` pass. |
| module gate `tool.call` (Bash) | The tier map's guard: in a session of the orchestration (its name gives it a role), a Bash line that overwrites `models.json` in the state directory (a redirection, `tee`, `sed -i`, `mv`, `cp`, `install`, `ln`) is refused, since it destroys the operator's bindings with no backup. The last prompt he typed in that session naming the map or a tier lifts the refusal. Reads pass. |
| module tools | Registered by the hooks module in every session: `declare_wait` (the turn's wait, above; an `operator` wait waits on the session's open questions asked with `ask`, and with none open it is taken only when open pull requests of the dispatch record wait on the operator's merge (Ready, or a line that says it waits on him), which the module names itself: it takes no `blocks` then, anything else asked of him being a question; a `done` is refused while one waits), `rename_session` (an orchestrator or coordinator takes its role name), `end_session`, `supervision` (the pane, below), `ask` and `settle` (an orchestrator, a coordinator, an auditor or a session of no role asks the operator a question, then closes it by its id: answered in a tab, answered by a peer's message, or withdrawn), `review` (an orchestrator records its review round's verdict at a pull request's head through github's record tool: pass, fail, or accepted with each point set aside and its reason; given `record` and `row`, the same call writes the verdict, a few words and the review's findings index into that dispatch-record row, the one reading the orchestrator makes of a round)., `todo` (a request of the operator's that will not be done within the turn, or that is for another session: recorded in his words in the session's list, shown in the « Demandes » tab, and closed with its proof), `ask` (one question to the operator in the method's format, stored in the round). His own questions to a session go through the `/question` command, which stores his words and takes the session's answer from its message. |
| hook `Stop` | The turn end, in-process in the hooks module. A launched worker's turn that ends on a `status: waiting` or `blocked` line not ending `— wakes: <what> — until <UTC instant still to come>` is refused once; one with no status line that leaves background work running is written as a wait with a default deadline (the latest timeout of the commands still running, else two hours). Past the deadline with no turn since, the module sends the wait to the worker's orchestrator. An orchestrator's or a coordinator's turn that declared no wait and has nothing of its own running (no busy worker, none resting on a background command of its own under two hours, unless it ended `blocked` with no deadline still to come, no background task or wake-up the host lists) is refused once, toward `ask` then `declare_wait` (an auditor's is never refused: he is who wakes it); the stop after the refusal passes. It is not refused once the session handed over, nor while an operator wait on its questions stands (they are still the session's open ones, none answered in its tab, the operator typed nothing since, no row is ready with nobody on it: that wait is the turn's own, published again at its end, whatever else reached the session, with nothing declared again), nor in a turn opened by the coordinator's round wake while any other declared wait stands (nothing new reached the session), nor when the tasks or the workers cannot be read, or the round of questions does not answer in time. The rest is an orchestrator's session's alone (its name, launched or renamed, starts with `Orch:`). The one prose the hook reads: a question the last paragraph of an orchestrator's, a coordinator's or an auditor's message puts to the operator without `ask`, or an earlier paragraph puts to him by address (« Avez-vous… ? »), refuses that stop once, a recall of a question still open passing (its id, or its asker's name with its question); so does, anywhere in that message and while the session has no question open, a need it states to him, addressed to him or opening a list (« il me manque … », « I need … from you »), or what it asks him to tell it (« dites-moi … », « tell me which … »). A question is asked by `ask` alone, and a turn that waits on the operator or ends declares it with the module's `declare_wait` tool (`operator`, `done`, `deferred` or `stopped`), which refuses a done or a deferred wait while the records hold open rows, goals or to-dos. A session the operator ordered to stop declares `stopped` with his words: nothing holds that wait, and it stands through the turns the module opens until he, a peer or a delivery reaches the session. At a stop that passes it arms the module's tick on its busy workers and on the pull requests of its records, shows each idle worker's pull request on its window (over once merged or closed, review or done by the `Ready` label), and runs `workspace.sh sweep` within what is left of its deadline, at most once per ten minutes, logging each deletion. Its own failures let the stop pass and are logged in the module's log. Between turns, the module's tick wakes the orchestrator on a worker of its own busy past two hours in one turn, and reads the machine's pull request file every minute to wake it on a pull request of its own merged or closed (with the open rows waiting on it), Ready, entering the anomaly, or turned conflicting with its base while a worker still holds it (its worker named to rebase it, once per head and base head; `UNKNOWN`, still computed by the forge, is no conflict). A merge or a close with nothing else to say, of a pull request no open row holds and the session did not open itself, does not wake a session at rest over an hour: it stands beside its next prompt. |
| module hooks `prompt.submit` and `turn.complete` (newer version) | A coordinator, an orchestrator whose generation has lived, an auditor, or an agent spawned `--resident` or a session with no role (those two at their turns only) that runs an older commit of the plugins than the installed one, where it changes a file the session runs, asks the host to reload the plugins at its turn's end, or while it rests idle at the module's next beat (the guards tick or the resting sessions' beat): the host runs `/reload-plugins` once the session is idle, loads the new module, fires its session start and ends the former module's timers, with nothing typed. A reload that loaded nothing is marked for the status line and told to the session at its next prompt, once, as a `NEWER VERSION` line naming `/reload-plugins`; each installed commit is asked once, as soon as it is read (`store/reloads/sessions/<id>`). At each such install a session with a role, an auditor apart, also has every live home server read the installed commit's tmux conf (`home-reload`). The tools' texts as the model reads them are the session's first ones until it ends. |
| module timer (resting sessions) | A launched session (a worker, or a session of no role a live session of none launched) ends itself: ten minutes after a turn that left nothing of its own running (no background command, task or wake-up its last stop listed) and no question open between it and the operator, its own module runs the host's exit, whatever the session that holds it is doing, a reload of the module in between changing nothing. A reading that keeps it open writes why in the module's log, once a reason. Its conversation is kept, and a line left for the session that holds it, given with its next prompt, says since when it rested, what its checkout holds and the command that resumes it; a message sent to its name afterwards is answered with that same command. Every five minutes each orchestrator, the coordinator and a session of no role that launched sessions read the machine: a worker done on a merged pull request with none of its own still open is closed, and a session of its own still at rest after thirty minutes, which its own module did not end, is closed by the launcher, the reading session in a turn or not. Never ended: an orchestrator, a coordinator, an auditor, a session spawned resident, one a succession is handing over, one that waits on the operator, and a session the launcher did not spawn (`hooks/resting.ts`, `hooks/ended-rest.ts`). |
| module timer (memory watch) | In each orchestrator's and the coordinator's session, every minute, one `sysctl` reads the kernel's memory pressure level and the swap used. Refused at pressure level 4 (critical) or swap at half the memory, alerted at swap a third of it (the swap's limits provisional, the module log keeping one reading a minute per machine); `ORCHESTRATOR_MEMWATCH_ALERT_LEVEL`, `_REFUSE_LEVEL`, `_ALERT_SWAP_GIB` and `_REFUSE_SWAP_GIB` override them. At those limits `iterm-agent.sh spawn` (`--resume` included) and `rotate` are refused with the figures, the limits, the biggest processes and what to do. A rise above the state last said is said at its first reading, a fall once three readings of the lower state have held, and a state already said no sooner than 30 minutes after: to the coordinator alone, only on a change of state, one those 30 minutes held back said once they are over (a line submitted without waiting on it, said again when the host drops it; an orchestrator learns of it at a refused launch; one at rest over an hour reads an alert or a calm again beside its next prompt, kept across a reload of the module, and is woken by a refusal), and to the operator's phone (first, by whichever session reads first; tried again at the next reading when the host did not send it, while memory is not calm), and at each new refusal while memory is not calm, for 30 minutes at most. A line names the biggest processes and those that grew in a minute, by footprint, each by the kernel's name of its executable (`ps -o ucomm`), never its arguments, and by the session of its nearest host ancestor, else its working directory. The push carries the machine, the figure against its limit and the two biggest by owner and size, within 200 characters. At each reading over a limit the watch ends a process that grew by 256 MiB or more in the minute, whose parent is 1, with no session's record on it, and whose working directory is a session's or below one (a directory strictly below the home that the host keeps transcripts for): TERM, then KILL when it still lives five seconds later; so is such an orphan that holds 256 MiB or more by footprint without growing, alive 30 minutes or more, unless a live session works in its session directory or above its own (strictly below the home), and none when the session records cannot be listed; the module's log, the line and the push say it. A refusal stops a rotation, a resume and a succession too while memory is critical. |
| module hook `tool.call` (the machine's queue) | In every session and every subagent, whatever the project, a Bash or Monitor command that is not known to be light waits until the machine has cores free (two for a test run, a build or a type check, one for any other program), then runs as it was written. One started over ssh on a machine of `remote-machines.json` waits in that machine's queue. What no session starts (a deployment run by a timer) takes its place with one line before its build: `sh ~/.claude/deploys/lounisbou/current/plugins/orchestrator/hooks/machine-queue.sh "$(date +%s)" 0 2 540 "targeted <name>" \|\| :`. One core more stays free while someone is at the screen, from afar included, and a session puts its own process at priority 10 as it starts, which all it starts takes. Nothing is refused, and with room nothing waits. One queue for the machine, in the order asked, the targeted runs before the whole suites; a demand 15 minutes old starts on a busy machine all the same. A script, a Makefile or a push whose hooks start a test run is held as the run itself would be. After a wait of 20 seconds or more the agent reads how long it was, and the module's log keeps a line. |
| module hooks `tool.call` and `prompt.submit` (the machine's room) | A session of no role reads, as it launches an agent and as one ends, that cores are free with no run waiting, so that independent parts can go to more agents, with the share of its account's week already used when it was read lately; or that a run has waited five minutes for a core, so that the parts not started are better grouped. After a command of three minutes or more in the foreground, it reads the same free cores, so that the next such check runs in the background. While its agents work, a check, a script, an installation, a wait or a push holds it two minutes at most, whatever time the call names: past it the host lets the command go on whole in the background and tells its end. A program the module does not know, the project's own for one, keeps the time it was given. Anything else, a reading that fails included, says nothing; it never asks to launch nothing, wakes nobody, and says the same sign again only after half an hour. |
| module timer (background watch) | In every session, every minute: a background command that has written nothing for 30 minutes is told once to the session, and an agent's still silent at 60 minutes to the coordinator. An agent that hands its work back reads which of its commands still run. A machine with less than 10 % of its cores free for three minutes with someone at its screen, for ten without, is told to the coordinator, once an hour, with the five programs that take the most, and an account whose week is past 90 % once a week. On a machine without a coordinator the line waits for the coordinator's pull; with nobody to read it, the operator is pushed. A loop that only waits (`while` or `until` on `sleep`) is ended after 30 minutes, or after the seconds its line gives in `WAIT_MAX`, with the reason in its output: its end wakes whoever started it. No other command is stopped |
| module hook `classic.StopFailure` | In an orchestrator's, an auditor's or a coordinator's session, a turn dead on the connection (`server_error`: the machine slept mid-response, or woke before its network) is taken up again by one prompt, 60 s later, then 2 min, then every 5 min while turns keep dying, never two pending; a turn that starts or ends otherwise drops it. A session stopped on his order, or the successor of a succession he holds, is sent none, both read when it is due. No newer version is reloaded at such a turn's end, which would end the timer. An agent's dead turn is its orchestrator's to take up. |
| module hook `classic.PermissionRequest` | In an agent's session (named `Agent:`), each permission dialog the host is about to show is told to the agent's orchestrator in one line: the tool, its target, the host's reason (the ask `tool.check` gave the call) and the tty where the operator answers it. The line goes after the hook has answered, within five seconds, so nothing it reads or sends holds the dialog; once per dialog, then one reminder if its call has not ended past two hours, none once the call has ended. The host raises nothing at the operator's answer, and an approved call ends only once it has run, so the reminder says the dialog may still wait or the call runs on. In an orchestrator's session the operator is pushed on their phone (the host's `PushNotification`, asked again each minute while the host holds them present and the dialog is open) and the orchestrator's row waits on them, `permission dialog: <tool> <target>`, on the coordinator's pane, a remote one's included, until the call ends. An agent's dialog pushes the operator the same way, as it appears, and its row waits on them too: its orchestrator's pane and the coordinator's show its name and the command. A dialog in a named session of no role holds that session's row alone, for the « Décisions » tab, here or on another machine: nothing is sent. One in an unnamed session is in the operator's own tab: nothing is said. |
| `deck.json` | The machine's supervision as one versioned file for programs outside the host (D3vDeck, the Stream Deck plugin): the coordinator, the orchestrators local and remote with their pull requests in flight, each worker under the orchestrator its chain names, the fill against the gate, the waits, the round's open questions, what waits on the operator as the « Questions » and « Décisions » tabs list it (`for_you`), the sleepers, each session's token use with its API-equivalent cost for the day and the week, and its turn (`turn`: whether it works, since when, your last request to it and its last answer, cut to 300 and 1500 characters). Written by the hooks module in one rename under the state directory, on every change the pane would show and at least once a minute, so a reader can tell a live file from a frozen one. See « The deck file » below. |
| `/orchestrator:workers` | The running workers with their measured context, the most urgent first, answered by the hooks module without a model turn; the ask of each worker and its verification on the artifact are the command body's steps, run by hand or when that answer fails. |
| `/orchestrator:progress` | The goals line of each record's `goals.md` (`goals met=m/n … open: …`), the dispatch rows still open and the record's tally, answered by the hooks module without a model turn; the full report — done, in flight, remaining, decisions pending, the orchestrator's own context — is the command body's steps, run by hand or when that answer fails. |
| `/orchestrator:decide` | Runs a decision round with the user: every open question back to back, one per message, in the method's question format (two to five choices, a free answer, an argued recommendation) — each ruling recorded at once; the rulings are relayed and the work launched when the wave ends, and a second wave is chained at once if the work raises new questions. The session's questions already asked with `ask` are asked in the host's question box (four a screen) when he types the command, or while the supervision pane is closed. |
| `/orchestrator-audit` | Launches, on the operator's words, an auditor: a session titled `Audit: <subject>`, a window of the audited orchestrator's home directly right of window 0, under remote control, in no chain. Its brief is his words and nothing else sets its mission; a takeover reads them again. The module wakes it for nothing and never refuses its turn's end. |
| `/coordinator` | Starts, on the operator's word and in a session he opened, the machine's coordinator, for when he runs several orchestrations at once: a session outside every one of them, in the leftmost tab, titled `Coord: <subject>`. It tells each orchestrator it exists and may be asked, and asks each once to confirm the pull requests the facts give it. It reads the sessions, checkouts, heavy runs and open pull requests now, answers « whose pull request is this », « is anyone on this branch or file », « may I or must I wait » from them, flags a collision to both sides, names a live `Coord:`, `Orch:` or `Audit:` session whose orchestrator module is not loaded (read from its transcript, so its next model call after the loss), with the command that resumes it, relays to the operator what is his, carries his orders to all, and gates nothing. At the gate it hands over to its own successor. A coordinator the launcher starts redraws its status bar every 2 seconds, the other sessions at their own interval: its launch carries a copy of your `statusLine` (the user's, project's or local settings, the last that sets one), taken at that launch, so a change of yours reaches it at its next launch; with none set, nothing is added. |
| `/coordinator-end` | Ends the coordinator on the operator's word only: every orchestrator is told, and the record is cleared, proved by a lookup that prints nothing. |
| `/orchestrator:coordinator-decide` | The operator's machine-wide decide: one decision round over the open questions of every orchestrator, coordinator and auditor of the machine, the urgent first, then within each level grouped by orchestrator, the groups ordered by their oldest wait; each ruling goes verbatim to the orchestrator that asked as soon as it is recorded, by `settle`. While a coordinator is live it runs in the coordinator's tab, and any other session is told where; with none live it runs in any orchestrator's tab (`Orch:`), `answered-here` being the one outcome such a session may settle on another's question. Its questions are asked in the host's question box, after one list of what waits on him and what each blocks (`coordinator.sh round --box`). |
| `/orchestrator-sleeping` | The orchestrators the coordinator paused on the operator's word: name, slept since, directory, open pull requests, brief. `drop <name>` abandons one for good after one confirmation; its brief moves to `abandoned/`, its pull requests, branches and checkouts are left to the operator. |
| `/agents-view` | Opens the host's agents screen: type a task there and a session does it with no tab, listed on that screen. It opens in a window of the session's own tmux server, on this machine or a remote one, else in an iTerm2 tab. Only the sessions started there run with no tab: a session starting one itself stays refused. |
| `/terminal` | Opens a shell in a pane right of the session it is typed in, in that session's directory and on the machine that runs it: a tmux pane where the session runs in a window (a home session, a worker, an auditor; it shows in a remote view too), iTerm2's own split in a plain tab. Its border is dragged to resize it, and it closes when its own shell ends, which leaves the session. In a tmux pane whose shell is zsh, the up and down arrows recall one command at a time even where `~/.zshrc` loads zsh-autocomplete (`shell/terminal-zsh`; no file of yours is edited). The hooks module registers and answers the command with no model turn and no prompt, then follows the pane: what is typed and printed there is sent to the session, which wakes it or enters its running turn, once the screen has stood still for 2 to 4 seconds (30 seconds at most for an output that never pauses); while a program runs in a tmux pane, a screen that asks for an answer is sent as fast, any other pause only after 15 seconds (5 minutes at most). A clack question (◆, or ◇ ending on `?`) is sent within 4 seconds, though answered and past by then. A long output keeps its last 60 lines with the count of those cut; a key typed on the cursor's line sends nothing. The watch ends with the pane, said once, and a reload of the plugins finds a tmux pane again by the mark it carries. A conversation moved to the background has its tmux pane followed by the process it goes on in. |
| the « Questions » tab | The questions the sessions ask you, with their count in its title. In a coordinator, the first open question of its round, urgent first then in the order asked, with its lettered choices, answered there; elsewhere, the same questions as cards naming the tab to answer in, read only. A question a session wrote in its answer instead of asking it with `ask` is listed too, with the tab to answer it in, until the operator types there or that session asks with `ask`, and so is one asked in a dialog of its tab, until it is answered. |
| Your questions and the « Réponses » tab | A message you type in any session, role or none, that holds a question mark in your own words, or a sentence opening on « est-ce que », « pourquoi », « qu'est-ce » or « c'est quoi » when you dictate with no mark (what you paste, code, links and images set aside), is kept by the module as a question, the session told nothing, with the text of the turn that takes it as its answer (typed over a running turn: what that turn says from there on); a turn cut or ended before it answers hands the question to the next one, and the answer is what was said since you typed it. `/question <your question>` does the same for any other, handing it to the session; a turn you interrupt leaves that one unanswered. The tab shows your questions to the sessions, in whatever session `/supervision` is typed in. The thread of this month's and the last one's, oldest first, drawn at its end so you scroll back up, each a card (the session and your question in colour, an unanswered one framed in the warning colour, with what its session has said so far while its turn runs, « réponse en cours », a whole answer drawn as Markdown) with the first 3 lines of its answer, taken from its longest step when the turn said several (the lines said on the way and the line of its wait come with the whole answer; 240 characters at most, then a button, « Déplier … (+N lignes) », that shows the whole answer there and « Replier » that folds it back); at its foot the unanswered ones with the session that owes each; one of this machine whose session has ended is said « session fermée sans réponse » on its card and is no longer counted. Questions asked on the machines of `remote-machines.json` come from the copies a coordinator running on this machine reads there over ssh; one it cannot reach, or has not read for 3 minutes, is said on a line. Nothing is answered from the pane. |
| the « Décisions » tab | What waits on a gesture of yours, the same in every session: the permission dialogs of orchestrators, workers, auditors, the coordinator and the named sessions of no role (one that asks a question is in « Questions »), the pull requests waiting on your merge (Ready outside auto-merge, or a line that waits on you), and the trials or gestures a session asked of you (a to-do whose wait is marked `him`, until it is closed, put off or waited again without the mark; with `show_at`, from that hour only). One card each, a colour per kind, the oldest first, with what it asks of you (« À faire »), why or what it blocks when its source says it, since when and its tab; a card with a line too long for the pane's width is shown whole, and a button (▾) folds it; their count is in the tab's title. Of other machines, the dialogs of orchestrators, workers and named sessions of no role are here, and the questions the last wrote in their tab are in « Questions »; their auditors' and coordinators' dialogs, their merges and their to-dos are not, and a line names those machines for the last two. Each card of this machine but a dialog is settled there by its buttons: a trial with « C’est fait », « Ça ne marche pas », « Expliquez-moi » (its session asks you again with `ask`, in plain words), « Plus tard » (in an hour, tonight at 20:00, tomorrow at 9:00: the card is gone until then) or « Abandonner », a merge, a finding and the rows left of a build with their own. « Abandonner » and « Fusionner » take a second press. The session of the card is told at once, and does the work; your press on a card that is no trial is kept in `decisions.jsonl` under the data root, and that card, marked answered, is counted again after an hour if it still waits. A dialog is answered in its own tab, which the card names. |
| the « Demandes » tab | Each request of yours and where it stands, the same in every session: the items of this machine's to-do lists (the voie rapide left out; the same words said at the same time in two lists drawn once), the open ones first, then those closed less than 48 hours ago, the last said first, one line each with its state, when you said it (Paris time) and its label, unfolded by its button into your whole words and the facts. The state is computed, and no word is both an open request's and a closed one's. Closed: `abandonnée` (dropped), else `terminée`, its reason shown unfolded. Open, in this order: `illisible` (a row it names is missing or in two records, its cause said), then, every row delivered (closed, or its pull requests merged as `prs.json` reads them), `à confirmer` (it waits on you) or `à clore` (its holder closes it), then `illisible` (a pull request no longer in `prs.json`), `en cours` (a row has a worker or a pull request), `reçue`. Unfolded, an open request first says what it waits on, and whether that is you, and has two buttons. « Ça marche » closes it; « Abandonner » drops it. A second press within 10 seconds confirms « Abandonner », and « Ça marche » on `reçue`, `en cours` and `illisible`; folding the request forgets the first. Every copy of the request is closed. Its holder reads the close beside its next prompt and is not woken, but once for an `en cours` request you drop. `prs.json` reads the pull requests of your open requests by number and keeps the ended ones: a merged one is not read again, a closed one is asked again at most once an hour. No call to the forge of its own, nothing read while the tab is not drawn. Requests held on other machines are not shown, and a line names those machines. |

A command the model is never offered is listed under its short name, which the installer writes
as a user command (`/orchestrator-install` writes them, `/orchestrator-uninstall` removes them);
the plugin's own form, `/orchestrator:<file>` (`/orchestrator:sleeping`), reaches the same
command. The others are listed under that plugin form alone: the model's list already holds it,
and a copy would list the command twice. A file of yours with the same name is left alone, and a
plugin update rewrites the copies at the next session start.

## Tests

`./tests/run-tests.sh` runs everywhere: no network, no terminal automation, isolated home
per case. `./tests/e2e.sh` plays one real round against a live terminal — a brief, a
session at a tier, a placed tab, a verified close — and is kept out of the default suite on
purpose, because it costs tokens and needs the app running.

A real host a script starts keeps the real `HOME`, for its login, so `tests/e2e-host.sh`'s
`e2e_trial_env <dir>` moves what it could write for real: `PR_RECORDS_DIR` (github's records)
and `GH_TOKEN=trial-host-no-credential` (gh reads the real token from the keychain otherwise;
the forge answers 401) go in the host's `env -i`. A trial rig of your own does the same; a real pull request is never its subject.

## Install

From the `lounisbou` catalogue (this repository's root; its migration document says how it is
used before the cutover):

```
/plugin install orchestrator@lounisbou
/orchestrator-install
```

The plugin depends on `method` from the same catalogue, whose lifecycle the skill loads. The last
step creates the state directory, unwires any tap a previous install left in front of your
status line, writes the short names (`/coordinator`, `/orchestrator-sleeping` and the rest) as
user commands, and needs the host at 2.1.287 or later (the hooks module's events). The gauge
itself needs no wiring: the module measures every session in-process, and a session restart
makes it take effect.

## The shell file

`shell/profile.sh` holds the plugin's own shell configuration, a guard and the docker shim's place: an
interactive login shell on a terminal drops the nine variables of a session's identity and nesting
(a host command typed in a tab opened by hand, from an app a session started, would otherwise
take itself for that session's child and keep no transcript); any other shell keeps them. The install
copies the file to `~/.claude/claude-orchestrator/orchestrator-profile.sh` and adds one line to your
profile (`.zshrc` for zsh, `.bashrc` for bash, from `$SHELL`; `ZDOTDIR` honoured), the profile
saved under `~/.claude/backups/` first:

```
[ -r "$HOME/.claude/claude-orchestrator/orchestrator-profile.sh" ] && . "$HOME/.claude/claude-orchestrator/orchestrator-profile.sh" # orchestrator shell file
```

The session start's sync rewrites the copy after an update, so the profile is written once and no
other line of it is ever touched: an earlier hand-written block that does the same is named by the
install, to delete by hand. A bash login shell reads `.bash_profile` first: have it source `.bashrc`.
`/orchestrator-uninstall` removes the line.

## The state directory and the data root

`~/.claude/claude-orchestrator` (`$CLAUDE_CONFIG_DIR` when set) holds what runs or is trusted:
the environment, the launch files, the server catalogue, the tier map, the routing tables, the
coordinator's and the sleepers' records. What the sessions write (the round, the records, the
briefs' registry, the to-do lists, the chains, the logs, the measure files, the deck) can live
elsewhere, in a directory any session may write without a prompt: name it in
`~/.claude/claude-orchestrator/data-root.json`, `{"version": 1, "dir": "<absolute path>"}`, and move
the data there. Without that file, everything stays in the state directory. Nothing read from the
data root decides what runs. `docs/state.md` lists each file and its root; an install names the data
root it reads, or the file that names none, and an uninstall removes the state directory and leaves
a data root placed elsewhere.

## Requirements

- `bash` 3.2 (the version macOS ships), `jq`
- `node` 22.18 or later: the scripts' launchers run their TypeScript directly
- `python3` for the tab tooling's environment
- for `model-routing`: bind `deep`, `standard` and `light` in
  `~/.claude/claude-orchestrator/models.json` (the installer creates it empty, to be bound before any worker) to the
  host's family aliases, which it resolves to each family's latest model — never to a
  versioned identifier, which goes stale silently (the launcher warns when it finds one).
  The map is the last fallback, not the default: `routing.py pick` reads, class by class,
  the project's table, its profile's, the global one, the shipped defaults, and
  only then the tier table, through the map. Every class no table names is decided by
  the map, so a fresh install routes everything through the map.
  The map must be bound before any worker: a spawn, resume or rotation on an unbound tier is
  refused, naming the map, the tier and the form to write. You bind the map yourself: a session of the
  orchestration whose Bash line overwrites it is refused unless your last typed prompt names it or a tier.
- for `iterm-agents`: name in `~/.claude/claude-orchestrator/mcp.json` (the installer
  creates it empty) the servers this machine offers, in the host's own shape, and list
  the elementary ones under `default`. An agent gets that set plus what its spawn line
  adds; an empty catalogue means every session launches with no server at all.
- for `iterm-agents` only: macOS, iTerm2 with its API enabled (Preferences > General >
  Magic), and the environment `/orchestrator-install` builds under the state directory
  (~19 MB). One macOS approval, on the first connection. Tab placement needs no
  Accessibility grant and brings nothing to the front: the app reorders its own tabs

## How the gauge works

The hooks module measures every session in-process. After each turn the host
fires a measure event that carries the fill itself — tokens, window,
percentage, the model that answered — and the module writes one line to
`measure/<session-id>.json` under the data root (`~/.claude/claude-orchestrator` by default), the only file
external processes read: any tool of your own can read the figures the same way. `start`
keeps the session's first figure and, for a session the launcher opened, the brief it started
on and its size, so each start is measured.

```bash
cat ~/.claude/claude-orchestrator/measure/$CLAUDE_CODE_SESSION_ID.json
# {"context_tokens":91000,"context_window":250000,"context_percent":36.4,
#  "model":"...","updated_at":"...",
#  "start":{"tokens":42000,"at":"...","brief":"/path/to/brief.md","brief_bytes":6100}}
```

The host compacts every session where it runs, about 33,000 tokens under its window: 332,000 for an
orchestrator and an auditor (set by the module), 300,000 for a `Work:` agent unless `--compact-window` says
otherwise, the operator's settings for every other;
`/orchestrator:status` answers the same figures: to an orchestrator for itself and its workers; to any other
session for every session on the machine, and for the orchestrators on other machines whose rows reached it. Measured beats estimated: in observed runs, agents' self-estimates
ran 13 points above the gauge.

## The deck file

`deck.json`, under the data root (the directory `~/.claude/claude-orchestrator/data-root.json` names, else
`~/.claude/claude-orchestrator`), is the one contract between the module and a program that draws the
supervision elsewhere. Its shape is `hooks/deck.ts`'s `Deck`, and
`version` changes on any change a reader must know of.

```jsonc
{
  "version": 3, "generated_at": "…", "machine": "mbp",
  "coordinator": { "key": "sessions/…", "name": "Coord: …", "tty": "/dev/ttys001", "tmux": null, "repo": null,
                   "context": { "percent": 12, "tokens": 120000, "window": 1000000, "past_gate": false },
                   "waiting": null, "updated_at": "…",
                   "turn": { "busy": false, "since": "…", "asked": { "at": "…", "text": "…" }, "said": { "at": "…", "text": "…" } },
                   "usage": { "day":  { "from": "2026-10-28T23:00:00.000Z",
                                        "tokens": { "input": 1200, "output": 34000, "cache_read": 5200000, "cache_write": 310000 },
                                        "cost_usd": 4.71 },
                              "week": { "from": "2026-10-25T23:00:00.000Z", "tokens": { "…": 0 }, "cost_usd": 22.9 },
                              "at": "…" } },
  "orchestrators": [ { "…the same fields…", "machine": null, "prs": ["owner/repo#12"],
                       "agents": [ { "…the same fields…" } ] } ],
  "unattached_agents": [],
  "sleeping": [ { "name": "Orch: …", "since": "…", "dir": "…", "prs": ["owner/repo#3 branch"] } ],
  "round": { "open": 3, "urgent": 1, "oldest_since": "…" },
  "usage_totals": { "day": { "…the same fields…" }, "week": { "…" }, "at": "…" },
  "usage_basis": { "currency": "USD", "prices": "api-list-equivalent", "timezone": "Europe/Paris" }
}
```

`unattached_agents` holds the workers no live orchestrator's chain names, and every session of no
role, or auditor, in a named tab of this machine, whoever launched it.

A remote orchestrator has `machine` set and `tty` null: there is no tab to focus on this
machine. `tmux` names a session's window in a home session (`<session>:@N.%N`), null elsewhere. `waiting.kind` is `operator` or `done`; `urgent` is true when the sender marked its
open question so. Orchestrators come sorted by name.

`usage` is what a session spent, read from its transcript and its subagents' transcripts:

- `day` starts at 00:00 Paris time of the current day, `week` at 00:00 Paris time on Monday
  of the current ISO week; `from` is that start as an ISO UTC instant. A message counts in a
  period by its transcript entry's timestamp.
- `tokens` are counts of tokens, one usage per message: `input` the fresh input,
  `output` the output, `cache_read` the cache reads, `cache_write` the cache writes (the
  5-minute and the 1-hour ones together).
- `cost_usd` is in US dollars at the API list prices of
  `~/.claude/claude-orchestrator/routing/prices.json`, under `routing.py cost`'s rule (the
  tiered price, the two cache-write durations priced apart). It is `null` when a message of
  the period ran on a model that file has no price for; the tokens still count.
- `at` is when the sums were read, an ISO UTC instant.

The machine runs on a subscription and nothing is billed per token: `cost_usd` is what the
same tokens would cost at API list prices, an equivalent, never a bill. `usage` is `null` for
a remote orchestrator and for a local session whose transcript is not found.
`usage_totals` sums the `usage` of every session the file lists, the coordinator included and
the remote ones excluded, its `at` the file's `generated_at`; a total's `cost_usd` is `null`
when any summed period's is. `usage_basis` names the currency, the price basis and the time
zone of the periods. Each session reads its own transcripts, never another session's, from
where its previous read stopped, so keeping the sums current costs the lines appended since;
the read runs beside the hook that starts it, never in its way, and the file is written again
when it completes. A session not read since a period began shows that period empty until its
next read. A new `at` alone is no reason to write the file again.

## The method in five lines

1. You orchestrate. A correction of a few lines (at most 30 changed outside tests) you write yourself, at once, with no agent, and tell the operator in one line after. Past 30 lines you ask him once a session, never waiting on the answer: unanswered is no, his yes holds for the session, and his own order comes before the bound. The rest goes to implementers, which run in separate sessions, one worker, one phase, one draft PR stacked on the previous phase's branch head. Merges are never awaited.
2. Every brief is a file the fresh session can open, with contracts verbatim, a non-goals list ending in "STOP and ask", and state-verification commands.
3. Review on evidence: diff it yourself, re-run the one command that decides the verdict, treat every claim — cleanup claims included — as a claim. Heavy reading goes to a review session spawned for the round (its readers sized by you, from its own reading to several lenses, and it reports once); the verdict stays with you, a fail apart, which the session records itself before its report, and the module closes the session once a verdict is recorded.
4. Context is a gate: never dispatch a phase to a worker past it; a worker crossing it mid-work goes on until its work is delivered. Rotation, a resume brief for a fresh session, is for an agent the host stopped or one that no longer advances.
5. A full orchestrator is compacted by the host where it runs and reads its state again from its dispatch record. A succession is the operator's to ask (`/orchestrator:succeed`), with a standing pointer-based brief; the successor verifies the state on the artifacts, confirms the takeover (the module tells the workers who their orchestrator is now), then closes the predecessor's tab (in a home session, takes its window 0, and the workers stay in their windows).

## Where containers run

A spawned session's `docker run` runs on the least loaded machine of `container-hosts`, under the
protected root (one `user@host` a line, reached by ssh with your key; no file, everything runs here).
A `docker build` stays here, and so does a run whose image is not here or has another id there, or
that names a path that is not there. The files git lists are sent by content, then the files git
ignores under each path the run names (`.env`, `node_modules`, a build directory) by size and date,
against the copy the host keeps per repository: the first run sends them all, the next ones what
changed. When the command ends, what it created, changed, renamed or removed there is done here too,
as a run here would, whatever the dates it left; a file changed here since it was sent is kept, and
named on stderr. An interrupted run, or one whose ssh dropped (exit 255), changes nothing here; the latter's copy is kept there. In the shells of a session the launcher spawned, the shell file puts
`docker-shim` of the protected root first on PATH: a link to the plugin's `shell/docker-shim`, which
the install and the session start's sync keep pointed at the plugin. Any other docker subcommand is
the real docker's, and so is a run when no node can run the script. `skills/orchestrator/scripts/remote-docker.ts` says what stays here and why, how
the checkout is copied there under `~/remote-docker/` and cleaned after, and how the machine is chosen
(the memory watch's reading, cached a minute). Each run that stays says why on stderr in one line.
`ORCHESTRATOR_CONTAINERS=local` keeps a command, or a session, here.

## Where agents run

An orchestrator's tab is a real terminal holding a tmux session of its own, its
home session: the orchestrator runs in window 0 and every agent it spawns is a
window after it, shown in a tab bar with one block per window and a state icon
after its name (the legend below). There is nothing to
type for it: the module moves the orchestrator's own tab into the home session
by itself, at the end of the turn that names it or of the first turn of one resumed
outside a home session. A session with background work in flight is not moved, as
ending it would ask you to stop that work: it moves at the next turn end with none.
A prompt typed in the old tab after the move is refused,
naming the new tab; an old session that does not end, or that you keep with « Stay »,
is said in its tab and the module log, and its server and new tab are closed. Click a block, or press `C-b n` / `C-b p`, to switch; a bar too
narrow for every tab shows those around the current one. The wheel anywhere on it, a swipe there (sideways from tmux 3.3,
or up and down) or a click on its `<` or `>` marker selects the tab before or after, a swipe stopping at the first and
last tab. `C-b C-b`
sends a Ctrl-B to the program in the pane. Closing the tab ends the server,
the orchestrator and every agent, once the tab's client is attached; a successor a
takeover moved into window 0 ends the same way. An
auditor is the window right of its orchestrator's, and the coordinator runs in a home server of its own.

A home server refuses every client's `kill-window`, `kill-pane`, `kill-session` and `unlink-window`, so a view ends nothing; known limitation: the host's tmux backend for teammates closes its panes with `kill-pane`, refused there too.

The tab bar's legend, one row per state. The icon keeps its colour on the selected
tab, where it is drawn in a small dark block.

| Icon | State | Who waits on whom, and what you do | Colour |
|---|---|---|---|
| ▶ | working | The worker is in a turn; nothing to do. | green |
| ● | at rest | The worker is idle; with nothing of its own running it ends itself ten minutes into its rest, its session kept. | blue |
| ✋ | question | The worker asks you something and waits for your answer: answer it. | orange |
| ⏸ | waits on its orchestrator | The worker waits for a decision or an event only its orchestrator gives; nothing to do. | grey |
| ⧖ | delivered, under review | The worker delivered, but a pull request entrusted to it does not carry `Ready` yet (review or correction, draft or not); nothing to do, the orchestrator reviews. | lilac |
| ✓ | delivered, waits for the merge | The worker delivered and every open pull request entrusted to it carries `Ready`: merge them, or let the orchestrator merge them. | pale green |
| ⏹ | over, to close | The pull request is merged or closed: the worker's work is over and the module closes it. | red |

The module writes the state on each window when a turn starts or ends. The
orchestrator's stop reads the pull request of each idle worker, the read it
already makes, with each other one the dispatch record entrusts to it, and writes
⏹ when all are merged or closed, and moves a delivery between ⧖ and ✓ by the
`Ready` label of its open ones.

A session in no home session (one with no role, in a plain tab) gets one tmux server for
the agents it launches, shown by a single tab right of its own, « Agents: <its name> »: the
first agent starts it in window 0 and each later one is a window after it, under the same tab
bar. The launching session stays in its own tab. The server and its tab end with its last agent,
and closing the tab ends every agent in it; they outlive the session that launched them.

From a plain shell, or on a machine with no tmux, a worker is an iTerm2 tab, and the orchestrator's tab
sits immediately left of its implementer's tab. `--right-of self` resolves the calling session's own tty from the process tree.
`--left-of <tty>` covers the mirror case, and `move` repairs the layout after
the fact.

An orchestrator that runs on another machine keeps its home session on that machine's own home server, with its agents as windows of it; its agents never run here. You see it here through a view: the coordinator's module opens one iTerm2 tab per remote home server, in the window that holds this Mac's home tabs, a tmux client attached over ssh to that server's `home` session. It finds each machine's ssh destination in `remote-machines.json`, in the state directory (see « The state directory and the data root »). Each tick, a live view is kept, a view whose link is lost (this Mac asleep, a network gone) keeps its tab and connects again in it, a view that ended is opened again while its server still runs, unless you closed its tab (see below), and if a second view of one server appears, the module's next tick closes it and keeps the first. Closing a view only detaches your client: nothing ends on the remote, and the orchestrator and its agents keep running. A view whose tab you close stays closed (`remote-views-closed.json` in the state directory) until its server ends and a new one starts there, or until `skills/coordinator/scripts/view-reopen.sh <machine> <socket>` (the module log names both) reopens it within a minute or two; a lost link, or iTerm2 closed with all its tabs, is no close. An orchestrator of another machine with no view here has a button « open here » under its block in the coordinator's « Sessions » tab: it forgets your close, opens the view at once and says what came of it. A program outside the sessions does the same with `skills/coordinator/scripts/view-show.sh <orchestrator's name>`, which opens the view only where none is live and prints its tab's terminal, for the caller to bring forward (the Stream Deck's keys). A remote server ends only when its own tab on its own machine is closed. A view holds and kills nothing on the remote.

Voice dictation works in a view where it is on for you here: Space on an empty prompt starts it, Space again stops it and pastes the text, which is sent from three words on; Esc cancels. The text is given only to the same empty prompt it started on: where a question opened meanwhile, the window changed or the remote does not answer, nothing is pasted or sent, the text is put on this Mac's clipboard (replacing what it held) and the tab's title says so. When the dictation cannot record, a microphone whose input level is 0 included, the title says why and what you typed meanwhile reaches the view. This Mac records, with one hidden session of the CLI shared by every view, started at the first dictation and ended with the last view; the remote is given the text, never the audio. The sign (`● REC`) and the words heard so far show on the view's bottom line while you speak, in place of its tabs and for this view alone, and in the tab's title; a dictation that fails or is not given says why at both places. `hold` mode is not served. A view already open gets it once it is closed and opened again. The file `views/voice-off` in the state directory turns it off.

A file dropped on a view's tab, or its path pasted, reaches the remote session as a file it can read: when the paste names an image of this Mac (png, jpg, gif or webp, 20 MB at most, ten per paste), this Mac copies it to the remote at once, over a second connection of the view's own ssh, into `orchestrator-view-drops` in the remote's temporary directory (private to you there; each copy removes what that directory holds since more than a day), and the path the remote receives is the copy's. Whatever else the paste holds is kept as typed, and so is the path when the copy fails, which the tab's title says. Only a paste the remote program asked to receive bracketed is read; an image on the clipboard (Ctrl+V) is not served. A view already open gets it once it is closed and opened again.

Nobody writes `remote-machines.json` by hand. For a machine a row names and the file does not, the coordinator's module tries the `~/.ssh/config` aliases and the `<NAME>_LOGIN` logins of `~/.env` whose name is the machine's, digits or `server` aside (`izno` for IznoServer, `MINITECH` for mini-tech2, a name holding `prod` or `staging` never), each with `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes <destination> hostname -s` (a host key `known_hosts` lacks is refused), and adds the first that answers with the machine's host name. The module log gives each candidate's answer when none does, and the machine is tried again after a bound. Each destination written is also kept in `remote-machines-proven.json`: a machine file deleted, or lacking a machine, is written back from it, each destination tried first and written only once it answers again as its machine. A destination this Mac holds nowhere is given once, and written only once it proves the machine the same way:

```
skills/coordinator/scripts/machine-add.sh <machine> <user@host>
```

The file reads `{ "version": 1, "machines": { "<label>": "<destination>" } }`, the label the machine's host name up to its first dot, as the pane shows it. The home servers of each machine it maps are listed over ssh once a minute (`tmux has-session -t home` on each `orch-*` server), and each gets its view with no row needed: an idle orchestrator stays visible. Where the check reads a home server on another tmux than its machine's, the attach is first tried with no tab (a read-only client that detaches at once): refused, no view is opened and the log says it once, with tmux's words, until that server starts again. Any other view that ends as soon as it opens, three times in a row, is opened no more.

A restarted coordinator keeps the remote rows and tells each remote orchestrator whose row it has ever received that it is there, however it was started and however long that orchestrator was idle, so that their module learns its new address; a hello not delivered is sent again at each reading of its round until it is, or until a row from that orchestrator comes.

## Uninstall

```
/orchestrator-uninstall     # or ./uninstall.sh
```

## License

MIT
