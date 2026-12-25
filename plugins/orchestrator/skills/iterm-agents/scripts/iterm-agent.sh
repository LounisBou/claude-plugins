#!/bin/bash
# iterm-agent.sh - the entry point. Resolves the adapter's interpreter, then runs launcher.ts,
# which reads the command line by core's argument set (core/launcher.ts, version 1) and hands
# the request to the adapter beside it (iterm_agent.py), which drives iTerm2 through the app's
# own API.
#
#   iterm-agent.sh list
#   iterm-agent.sh spawn --dir <path> (--tier deep|standard|light | --model <id> --effort <level> | --inherit-model)
#                        [--effort low|medium|high|xhigh|max] [--permission-mode auto] [--title <t>]
#                        (--prompt <text> | --prompt-file <path> | --brief <path> --orchestrator <name>)
#                        [--left-of <tty> | --right-of <tty> | --right-of self | --successor] [--no-verify]
#                        [--gate-tokens <positive integer>] [--compact-window <positive integer>] [--resident]
#                        [--keep-tool <name>] [--drop-tool <name>] [--keep-synced-skills]
#     --successor and --coordinator-successor owe no --dir: they take the directory the caller's session was launched in.
#     Every launch carries its model and its effort: an agent's are its orchestrator's (a tier,
#     whose effort is the map's, else the plugin's shipped one;
#     or --model with --effort), and an agent given neither --tier nor --model is refused. A
#     succession of any role (--successor, --coordinator-successor, an inheriting
#     spawn, a rotation given no pair) runs on its predecessor's live pair, read on its
#     transcript; --tier, --model and --effort are refused beside --successor.
#     An agent given no placement flag is placed as --right-of self: after the caller's last
#     agent while that tab is still contiguous with the caller's group, otherwise directly
#     right of the caller, never at the window's end.
#     A title "Orch: ..." is refused without --successor, --open or --wake, and from an
#     auditor at all: its only successor is its own audit session.
#     A successor, at its spawn and at `takeover`, takes the predecessor's whole chain and the
#     predecessor's chain file is removed; a chain file whose every agent has ended is pruned
#     on the next chain write, and `list` names the ended orchestrator of each orphaned agent.
#     --keep-tool / --drop-tool: take a tool out of, or add one to, the set the launch removes
#     from the session (§65). Both repeat; an empty name, or one name on both, is refused.
#     --keep-synced-skills: leave the account's synced skills in; the launch hides them otherwise.
#     --resident marks an agent meant to stay idle while a background command of its own
#     waits: its idle window is not read for a pull request. It is still closed when its purpose ends.
#     --gate-tokens sets THIS session's context gate, in tokens: the launch exports
#     ORCHESTRATOR_CONTEXT_GATE_TOKENS beside ORCHESTRATOR_SPAWNED. Absent, nothing is
#     exported and the default holds. With --brief, the startup prompt also says the gate.
#     A spawn or a rotation given --brief whose title is `Work: <subject>` and whose brief names a row
#     (`Row: <id>`, or a rotation brief's « resume brief for row <id> ») writes the agent's name on that row
#     of the dispatch record, once the agent is verified running (`dispatch-record.sh agent`): the row's
#     fact of who holds it. The row's pull requests follow it: their ledger lines are set `working` with it
#     (a review brief's: the line of the pull request it reads), each said in the hooks module's log.
#     A record that cannot be found or written is said on stderr; the launch stands.
#     --tier also exports the tier's name, ORCHESTRATOR_TIER, for what records the session's
#     events; a launch by --model, or on the caller's own pair, exports none.
#   iterm-agent.sh spawn --dir <path> --auditor [--of <tty> | --of self] --title "Audit: <subject>" [--model <id> --effort <level>] [--plan 1|2|auto] (--prompt <text> | --prompt-file <path>)
#     an auditor: immediately left of the orchestrator it audits (the caller, else the one --of
#     names; a coordinator names it), its model and effort (the pair given, else the newest Fable at high effort),
#     remote control on, no chain; `move` places an auditor its own launcher made without --force.
#     Called by an auditor, it launches the next auditor of the orchestrator that one audits: in
#     the home it is a window of, else the one home whose orchestrator carries its subject
#   iterm-agent.sh spawn [--dir <path>] --coordinator-successor --title "Coord: <subject>" [--plan 1|2|auto] (--prompt <text> | --prompt-file <path>)
#     the coordinator's own successor: first place of the caller's window, its model and effort,
#     remote control on, no chain
#   iterm-agent.sh spawn --dir <path> --wake --title "Orch: <subject>" [--model <id> --effort <level>] [--resume <session id>] [--plan 1|2|auto] (--prompt <text> | --prompt-file <path>)
#     a paused orchestrator relaunched: its recorded name; the pair its resumed transcript
#     holds, else its recorded model and effort, else the host's default; remote control on,
#     no chain, in window 0 of a home session of its own shown by a tab immediately right of
#     the caller; --resume brings back its recorded conversation; --plan wakes it on that plan
#     (a move across plans: its conversation is not resumed there)
#     (--open makes its home session the same way, the server named after the id it is given)
#     --no-tab, with --wake or --open: the home server is made, for a line run over ssh; its tab
#     is made by AppleScript where the app answers, else opens from the graphic session (none: it fails)
#     ORCHESTRATOR_NO_VIEW=1 on the line marks its home server as launched for a proof: the
#     coordinator's machine opens no view of it
#   iterm-agent.sh spawn --dir <path> --title "<its name>" --resume <session id> (--prompt <text> | --prompt-file <path>)
#     a closed session resumed in its checkout under the name it had, refused when its last turn is over an hour old
#   iterm-agent.sh spawn --open --title "Orch: <subject>" --dir <path> [--model <id> --effort <level>] [--plan 1|2|auto] (--prompt <text> | --prompt-file <path>)
#     a new orchestrator opened on the operator's order, by a coordinator or an orchestrator
#     only: immediately right of the caller, the pair the order names or the host's default
#     (a model alone, a tier and --inherit-model are refused), remote control on,
#     no chain. `--open` comes right after `spawn`: that is the form the rule every
#     `install.sh` run writes names
#   iterm-agent.sh home --session <id> [--name "Orch: <subject>"] [--prompt <text>]
#     run by the hooks module at the end of an orchestrator's naming turn, or of a successor's
#     takeover turn (no --name: the session's own, read on its tty): a home server of
#     its own (-L orch-<id>, -f the plugin's tmux/home.conf) whose window 0 resumes the same
#     session once it has ended in its tab, and a tab right of that one showing it. Prints
#     `moved: …` or `stay: <why>`; nothing is ended, and a failure leaves the session in place
#   iterm-agent.sh home-reload
#     run by the hooks module of a session that sees a newer install, with the installed
#     commit's launcher: every live home server sources that commit's tmux/home.conf, with no
#     restart; one line per server, exit 1 when one was not reloaded
#   iterm-agent.sh home-release --tty /dev/ttysNNN --session-id <app session id> --pane-tty /dev/ttysNNN --resumed <session id>
#     window 0's watcher closing the tab a moved orchestrator left, once the resumed host is
#     proved running on window 0's tty, guarded by that tab's own id
#   iterm-agent.sh bench-open --bench <dir> --dir <dir inside the bench> --title "Orch: <subject>"
#                             --plugin-dir <abs dir> [--plugin-dir ...] [--settings <file>]
#                             (--prompt <text> | --prompt-file <path>) [--model <id>] [--effort <level>]
#                             [--permission-mode <mode>] [--mcp <names>] [--trust] [--no-verify]
#     an orchestrator a harness opens and drives with no operator, from any process: a home
#     server on a socket inside the bench's own tmux directory (<bench>/tmux), the
#     orchestrator in window 0, so the agents it spawns are windows of that home; no tab, no
#     remote control, the plugin directories and the settings file it is given. Refused unless
#     --dir is a directory inside --bench, and the socket's file, a link followed, is too.
#     Prints `socket=`, `tty=` (window 0's) and `session=` (the id naming its transcript).
#   iterm-agent.sh close --bench <dir> --socket <orch-NNNNNNNN>
#     ends that home server, every window of it, and proves no host is left on any of them;
#     a home that is not running is closed already
#   iterm-agent.sh takeover --tty /dev/ttysNNN --expect-title <substring>
#     a successor's close of its predecessor in their home session: it waits for the
#     predecessor's « handed over » on its transcript, or ORCHESTRATOR_TAKEOVER_IDLE seconds
#     (300) of an idle transcript, and prints which; then the window 0 is killed and proved
#     gone, and the successor's window moved to index 0
#   iterm-agent.sh words --tty /dev/ttysNNN
#     every message the operator sent the session on that tty, from its transcript, one JSON line
#     (`[{"at", "text"}]`, masked): what a takeover prints first
#   iterm-agent.sh restart [--check] [--on <machine>]
#     the registered coordinator's: iTerm2 stopped (SIGKILL) and started again, every session it
#     shows kept (iterm_restart.py). Prints what it read, then the report's lines, « DEFECT » the
#     ones to act on; exit 0 when everything is proved, 1 on a defect or a refusal. --check reads
#     and refuses, and does nothing. A run left unfinished is finished by the next one. --on runs
#     it over ssh on a machine of remote-machines.json, which takes it from a line of no session
#     (--from-fleet). --run and --from-fleet are the command's own, never typed
#   iterm-agent.sh switch --tty /dev/ttysNNN --expect-title "<name>" --plan <1|2> [--trust]
#     the session at rest in that tmux pane started again there on the other plan's account
#     (iterm_restart.py): the same conversation under its id and its name, its window, the
#     directory it works in, the chains naming its new tty. No key is sent to the host: the trust
#     of its directory and its owner are written ahead. Refused: a turn in progress, text typed and
#     not sent, a tty that is no pane of a home or an agents' server. Prints `switched <name> to
#     plan <n> on <tty>`; a host that does not come back at its prompt dies with its screen
#   iterm-agent.sh resume-line --pid <pid>
#     prints the line that resumes that running session once it has ended, built as a restart's:
#     its directory, plan, kept ORCHESTRATOR_* variables, options and name; read while it runs.
#     coordinator.sh facts and check put it on a module-lost line
#   iterm-agent.sh tools [--transcript <path>]
#     what a session is given and what each item costs per call, from a transcript
#   iterm-agent.sh verify --tty /dev/ttysNNN [--pid <pid>]
#   iterm-agent.sh resolve-tier <deep|standard|light>
#   iterm-agent.sh pair
#     the calling session's model and effort now, read on its transcript:
#     `model=<model> effort=<level>`, or exit 1 and the reason
#   iterm-agent.sh close --tty /dev/ttysNNN [--expect-title <substring>] [--keep-checkout] [--end-agents] [--discard-typed "<his words>"]
#     --discard-typed: his order to close past the text he typed in the prompt and has not sent, his
#     words as he said them (refused empty): the text is saved in a file of the data root, its path
#     printed before the close; without it the guard waits for his text and refuses (exit 3)
#     a tab that shows a home session closes window 0 and keeps the server for the agents still
#     running (`home: kept the server <name> …`); with none, or with --end-agents, the whole server
#     ends first, every window of it proved gone (`home: ended the server <name> …, session <id>`)
#     window 0 of a home session is closed only by takeover: close refuses it, before any kill
#     a close of a session of the caller's own role (Orch, Audit, Coord) is a succession: it
#     waits on his guard as takeover does, under the tool call's `timeout: 600000`
#   iterm-agent.sh move --tty /dev/ttysNNN (--left-of <tty> | --right-of <tty> | --right-of self | --leftmost)
#   iterm-agent.sh rotate --old-tty /dev/ttysNNN [--expect-title <s>] <spawn options...>
#     given no --tier and no --model, the replacement runs on the rotated agent's live pair
#     window 0 of a home session is refused before anything is spawned: only takeover closes it
#   iterm-agent.sh trust prune [--apply]
#     list, then remove with --apply, the trust entries whose directory is gone
#
#   A startup prompt is REQUIRED on every spawn and rotate: the host writes a session's
#   transcript only once it has one, so a promptless launch is refused before any tab is
#   made — --no-verify does not lift it.
#
# Interpreter of the adapter: the environment the installer builds, when it is there; otherwise any
# python3. The module iTerm2 needs is imported only by the subcommands that talk to the
# app, so reading a tty works on a machine with no environment and no
# window server at all.
#
# Safety model:
#   - `close` targets a tty (unique per session). With --expect-title, the session's
#     current title must contain it or the close is refused.
#   - `rotate` spawns the replacement FIRST and verifies it is running, then closes the
#     old session, so a spawn failure never leaves you with zero agents; it refuses
#     --no-verify, which would remove that check.
#   - `spawn` HANDS the command to the app rather than typing it into a shell. Everything
#     the typed path cost is gone with it: a command truncated past a few hundred
#     characters while the script reported success, a startup question eating the first
#     keystroke, quoting that died on a non-ASCII byte under a C locale.
#   - `spawn` types no model argument for an orchestrator it opens or wakes when neither a
#     tier nor an explicit identifier says which: the host applies its own default rather than
#     a name this plugin would be choosing for every operator. A worker given neither is refused.
#   - The tty a spawn prints is a claim; the process on it is the fact. `spawn` waits for
#     the host CLI in `ps` and fails loudly if it never appears.
#   - `move` reorders through the app. It needs no Accessibility grant, does not bring
#     iTerm2 to the front and flickers no focus, which the menu-driven version all did.
#
# Environment:
#   ORCHESTRATOR_HOST_CLI        the CLI to launch in a spawned tab
#   ORCHESTRATOR_STATE_DIR       prompt files, the environment and the tier map live here
#   ORCHESTRATOR_SPAWN_TIMEOUT   seconds to wait for the CLI process on the new tty (30)
#   ORCHESTRATOR_PYTHON          an interpreter to use instead of the resolved one
#   ORCHESTRATOR_MODELS_MAP      the tier map to read
#   ORCHESTRATOR_TIER_DEEP       override the map's binding for one run
#   ORCHESTRATOR_TIER_STANDARD   idem
#   ORCHESTRATOR_TIER_LIGHT      idem
#   ORCHESTRATOR_DRY_RUN         `spawn` prints what it would ask for and touches nothing
#   ORCHESTRATOR_BACKEND         auto (default: api, then applescript) or one of
#                                api|applescript, to pin a single rung
#   ORCHESTRATOR_PROBE_TIMEOUT   seconds the app has to answer before a rung gives up (8)
#   ORCHESTRATOR_CLOSE_TIMEOUT   seconds a close waits for the process to leave the tty (10)
#   ORCHESTRATOR_TMUX            the tmux to run inside a home session (tmux)
#   ORCHESTRATOR_HOME_WAIT       seconds window 0 waits for a moved session to end in its tab (120)
#   ORCHESTRATOR_HOST_ARGV       a JSON list standing in for a process's own words (tests)
#   ORCHESTRATOR_HOME_NO_TAB     `home`, a wake and an open make the server and no tab (the live tests, which have none);
#                                honoured only beside ORCHESTRATOR_TEST_RUN, which the test scripts set and no launch does
#   ORCHESTRATOR_TEST_TMUX_ROOT  the one directory a test run's tmux sockets live in (tests): a socket
#                                outside it is refused; the test scripts set it, no launch does.
#                                Without it, a process holding a test stand-in (TEST_SIGNS,
#                                iterm_agent.py) is refused tmux's default directory
#
# When iTerm2 does not answer:
#   - no AppleScript here is ever unbounded, the library's own cookie request included: the
#     app is asked for its version under a deadline THIS process holds before the API
#     library is entered, because the library's authentication is a blocking read no
#     timeout inside the call could reach;
#   - the cause is NAMED from a main-thread sample. The one that cost four hours — a
#     context menu left open, which runs a nested event loop in which AppleEvents are not
#     dispatched at all — is cleared by pressing Escape, with no restart and no settings
#     change and no session lost;
#   - the command falls to AppleScript, which drove this plugin before the API existed, and
#     SAYS which rung served it. There is no rung outside the app: an agent is a window of
#     its orchestrator's home session or an iTerm2 tab, and no OTHER terminal is a rung.
#     When both are down the app is wedged, and the launcher names it and
#     stops rather than handing back a terminal nobody asked for.

set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
state="${ORCHESTRATOR_STATE_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/claude-orchestrator}"

if [ -n "${ORCHESTRATOR_PYTHON:-}" ]; then
    python="$ORCHESTRATOR_PYTHON"
elif [ -x "$state/venv/bin/python" ]; then
    python="$state/venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
    python=python3
else
    echo "ERROR: python3 is required" >&2
    exit 1
fi

export ORCHESTRATOR_ADAPTER_PYTHON="$python" ORCHESTRATOR_ADAPTER_DIR="$here"
. "$here/../../orchestrator/scripts/node-ts.sh"
node_ts_exec iterm-agent "$here/launcher.ts" "$@"
