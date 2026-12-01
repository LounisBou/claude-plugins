#!/bin/bash
# tmux-e2e.sh - agents as windows of a home session, spawned, listed, read, closed and
# rotated by the launcher on live hosts; then an orchestrator's own life in a home server of
# its own: the move into it, the coordinator's open, pause and wake, and the successor.
#
#   ORCHESTRATOR_TIER_LIGHT=<model> tests/tmux-e2e.sh [--keep]
#
# NOT part of `run-tests.sh`, like `e2e.sh` and `pane-e2e.sh`: it starts seven host sessions in
# detached tmux servers of its own and kills every one at the end. The moved, opened and
# woken orchestrators run with ORCHESTRATOR_HOME_NO_TAB (honoured beside the test marker
# ORCHESTRATOR_TEST_RUN, which this script sets), their servers shown by no tab: the
# tab's side of those gestures is the suite's, over a recorder. The home session is made
# the way the home command will make it: window 0 holds the caller (a shell here, where the
# orchestrator would run), and the session carries the mark (`@orchestrator-home` = 1). Every
# launcher command is typed into window 0 and runs there, so its TMUX, its TMUX_PANE and its
# tty are a real pane's and nothing stands in for them. Before the takeover, the shell of window 0
# gives way to a real host, the predecessor the takeover ends. Nothing is ever attached, but to the
# server of its own where a home server's owners and its refusal of a view's kill are checked,
# ended there.
#
# The hosts are the one logged in on this machine, on its subscription: the script makes no
# credential, asks for none and writes none. Before any host starts it asks the host for its
# authentication (`auth status`), and refuses unless it reads the subscription's sign-in;
# then it reads each agent's banner and refuses when the banner bills usage by the API rather
# than the subscription (ORCHESTRATOR_E2E_PLAN, `Max` by default, names the plan the banner
# must show). The agents run on the light tier, the model the operator binds to it given in
# ORCHESTRATOR_TIER_LIGHT, and each is asked to reply with a fixed word.
#
# The hosts run with the user's settings left out (`--setting-sources project`, through a
# wrapper the launcher is pointed at) and no MCP server, and with this checkout loaded as their
# plugin, with the plugins its plugin.json depends on: the module it carries is what writes each
# window's `@state`. Everything the launcher writes goes to the sandbox: its state
# (ORCHESTRATOR_STATE_DIR, the chain and the launch files among it) and the module's own files
# (ORCHESTRATOR_MODULE_DIR). What the host itself keeps of a session it ran is its own
# bookkeeping: the transcript directory of the sandbox's work path is removed at the end (copied
# first into the sandbox with --keep), and the prompt history keeps its lines naming the sandbox,
# which the script only counts. The sandbox lives under ORCHESTRATOR_E2E_DIR
# (/tmp by default), a directory the host already trusts: the script never accepts the trust
# question, and refuses to go on when a host asks it. It skips itself without tmux, jq or the
# host. The banner's plan is the operator's: ORCHESTRATOR_E2E_PLAN=Ultra on a machine whose
# banner reads so.

set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
HOST=${ORCHESTRATOR_HOST_CLI:-claude}
PLAN=${ORCHESTRATOR_E2E_PLAN:-Max}
MODEL=${ORCHESTRATOR_TIER_LIGHT:-}
SERVER=tmux-e2e-$$
KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

for need in tmux jq "$HOST"; do
  command -v "$need" >/dev/null 2>&1 || { echo "skipped: $need is not installed"; exit 0; }
done
[ -n "$MODEL" ] || { echo "refused: ORCHESTRATOR_TIER_LIGHT must name the light tier's model" >&2; exit 2; }
REAL_HOST=$(command -v "$HOST")
EPATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin

pass=0; fail=0
check() {
  if [ "$2" = "$3" ]; then printf '  ok   %s\n' "$1"; pass=$((pass+1))
  else printf '  FAIL %s\n       expected: %s\n       actual:   %s\n' "$1" "$2" "$3"; fail=$((fail+1)); fi
}

# The subscription, or no host at all. USER is kept beside HOME: without it the host cannot
# read its sign-in and starts on its login screen.
auth=$(env -i HOME="$HOME" USER="$USER" PATH="$EPATH" "$REAL_HOST" auth status --json 2>/dev/null)
method=$(printf '%s' "$auth" | jq -r '.authMethod // empty' 2>/dev/null)
# The subscription's sign-in is named after the host's own site, `<host>.ai`.
if [ "$method" != "${HOST##*/}.ai" ]; then
  echo "refused: the host is not signed in on the subscription (authMethod '${method:-unread}'); no host was started" >&2
  exit 1
fi

HOSTDIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
HISTORY="$HOSTDIR/history.jsonl"
BASE=${ORCHESTRATOR_E2E_DIR:-/tmp}
# Resolved to its real path: the host keys its projects on the real path.
SANDBOX=$(mktemp -d "$BASE/tmux-e2e-XXXXXX") && SANDBOX=$(cd "$SANDBOX" && pwd -P)
[ -d "${SANDBOX}" ] || { echo "cannot create a working directory under $BASE" >&2; exit 1; }
# A stand-in of the launcher's, apart from own_tmux_root: should that call be lost, the launcher
# still refuses the user's tmux directory.
export ORCHESTRATOR_TEST_RUN=1
# Every server of the run, the home servers its launcher makes among them, lives in a tmux
# directory of the run's own: the run lists, reads and closes none of the user's.
# shellcheck source=e2e-host.sh
. "$ROOT/tests/e2e-host.sh"
own_tmux_root || { echo "cannot create a tmux directory under /tmp" >&2; exit 1; }
WORKDIR="$SANDBOX/work"
STATE="$SANDBOX/state"
mkdir -p "$WORKDIR" "$STATE" "$SANDBOX/module" "$SANDBOX/bin" "$SANDBOX/run" "$SANDBOX/old-deploy"
printf 'set -g status-left OLD-DEPLOY\n' > "$SANDBOX/old-deploy/home.conf"
tm() { tmux -L "$SERVER" "$@"; }
# The home servers the run starts besides its own, each ended at the end whatever happened.
HOMES=()
cleanup() {
  tm kill-server 2>/dev/null
  local h
  for h in ${HOMES[@]+"${HOMES[@]}"}; do
    tmux -L "$h" kill-server 2>/dev/null
  done
  # The host writes until it is gone: removed sooner, part of it comes back.
  sleep 2
  local transcripts
  transcripts=$(printf '%s' "$WORKDIR" | sed 's/[^A-Za-z0-9]/-/g')
  # A kept run keeps what its hosts wrote too, copied into the sandbox before it is removed.
  [ "$KEEP" = 1 ] && [ -d "$HOSTDIR/projects/$transcripts" ] && cp -R "$HOSTDIR/projects/$transcripts" "$SANDBOX/transcripts"
  case "$transcripts" in *-tmux-e2e-*-work) rm -rf "${HOSTDIR:?}/projects/$transcripts" ;; esac
  [ "$KEEP" = 1 ] || rm -rf "$SANDBOX" "$OWN_TMUX_ROOT"
  [ "$KEEP" = 1 ] && echo "sandbox kept: $SANDBOX"
  local named
  named=$(grep -cF -- "$SANDBOX" "$HISTORY" 2>/dev/null)
  echo "history: ${named:-0} lines name the sandbox"
  return 0
}
trap cleanup EXIT

# The host the launcher starts: the real one, without the user's settings. Without them it knows
# no marketplace, so the plugins this one depends on (plugin.json's `dependencies`, siblings in
# the monorepo) are loaded from their folders too: a plugin whose dependency is not installed
# loads no module, and no `@state` is written. Copies in the sandbox: the host writes its type
# files into each plugin folder it loads, which must not be the repository's.
DEPDIRS=""
DEPS=$(jq -r '.dependencies[].name' "$ROOT/.claude-plugin/plugin.json") && [ -n "$DEPS" ] \
  || { echo "refused: no dependency read in plugin.json: the module would not load" >&2; exit 1; }
for dep in $DEPS; do
  case "$dep" in *[!a-z0-9-]*) echo "refused: the dependency name '$dep' is not a plugin folder's" >&2; exit 1 ;; esac
  [ -d "$ROOT/../$dep" ] || { echo "refused: the plugin depends on $dep, which is not beside it" >&2; exit 1; }
  mkdir -p "$SANDBOX/deps" && cp -R "$ROOT/../$dep" "$SANDBOX/deps/$dep" \
    || { echo "refused: $dep could not be copied into the sandbox" >&2; exit 1; }
  DEPDIRS="$DEPDIRS --plugin-dir $SANDBOX/deps/$dep"
done
WRAPPER="$SANDBOX/bin/${HOST##*/}"
# No test session may come up in Remote Control, where the operator would see it: the wrapper
# drops a --remote-control the launcher gives an orchestrator, and makes every launch carry
# remoteControlAtStartup=false, merged into the launcher's own --settings when it has one.
cat > "$WRAPPER" <<WSH
#!/bin/sh
real="$REAL_HOST"
n=\$#; prev=; patched=0
while [ \$n -gt 0 ]; do
  a=\$1; shift; n=\$((n - 1))
  case "\$prev" in
    --remote-control) prev=; continue ;;
    --settings) a=\$(printf '%s' "\$a" | jq -c '. + {remoteControlAtStartup: false}'); patched=1 ;;
  esac
  prev=\$a
  [ "\$a" = --remote-control ] && continue
  set -- "\$@" "\$a"
done
[ \$patched -eq 1 ] || set -- "\$@" --settings '{"remoteControlAtStartup":false}'
exec "\$real" --setting-sources project --plugin-dir "$ROOT"$DEPDIRS "\$@"
WSH
chmod +x "$WRAPPER"
# The launcher's own trust record names the work directory; the host trusts it through BASE.
jq -n --arg dir "$WORKDIR" '{projects: {($dir): {hasTrustDialogAccepted: true}}}' > "$SANDBOX/trust.json"

# The home session: a shell in window 0, the mark set on the session.
passthrough=()
[ -n "${CLAUDE_CONFIG_DIR:-}" ] && passthrough+=("CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR")
[ -n "${ORCHESTRATOR_PROJECTS_DIR:-}" ] && passthrough+=("ORCHESTRATOR_PROJECTS_DIR=$ORCHESTRATOR_PROJECTS_DIR")
env -i HOME="$HOME" USER="$USER" PATH="$EPATH" TERM=xterm-256color \
  TMUX_TMPDIR="$TMUX_TMPDIR" ORCHESTRATOR_TEST_TMUX_ROOT="$ORCHESTRATOR_TEST_TMUX_ROOT" \
  ORCHESTRATOR_STATE_DIR="$STATE" ORCHESTRATOR_MODULE_DIR="$SANDBOX/module" \
  ORCHESTRATOR_HOST_CLI="$WRAPPER" ORCHESTRATOR_TRUST_FILE="$SANDBOX/trust.json" \
  ORCHESTRATOR_TIER_LIGHT="$MODEL" ORCHESTRATOR_WORKSPACES="$SANDBOX" ${passthrough[@]+"${passthrough[@]}"} \
  tmux -L "$SERVER" -f "$SANDBOX/old-deploy/home.conf" new-session -d -s home -n orch -x 160 -y 45 -c "$WORKDIR" '/bin/bash --noprofile --norc'
# The server was started from the conf of a deploy since pruned: the conf is read once, at the
# start, so nothing of the run reads that directory again.
rm -rf "$SANDBOX/old-deploy"
tm set -t home @orchestrator-home 1 >/dev/null
SOCKET=$(tm display -p -t home:0 '#{socket_path}')
OWN_PANE=$(tm display -p -t home:0 '#{pane_id}')
OWN_TTY=$(tm display -p -t home:0 '#{pane_tty}')

# One launcher command, typed into window 0 and waited for: its stdout, its stderr and its exit
# code land in the run directory under the step's name.
# LT names the pane it is typed into (window 0 of the home session unless set; a home server's
# is `<server>::<pane>`), LENV the variables it runs with, as `NAME=value` words.
n=0
LT=home:0
LENV=()
launcher() { # <timeout> <subcommand and options>
  local wait="$1"; shift
  n=$((n + 1))
  local step="$SANDBOX/run/$n"
  { [ ${#LENV[@]} -gt 0 ] && printf 'env'; [ ${#LENV[@]} -gt 0 ] && printf ' %q' "${LENV[@]}"
    printf ' bash %q' "$ROOT/skills/iterm-agents/scripts/iterm-agent.sh"; printf ' %q' "$@"
    printf ' > %q 2> %q; echo $? > %q\n' "$step.out" "$step.err" "$step.rc"; } > "$step.sh"
  type_line "$LT" "bash $step.sh"
  local i=0
  while [ ! -s "$step.rc" ] && [ $i -lt $((wait * 2)) ]; do sleep 0.5; i=$((i + 1)); done
  [ -s "$step.rc" ] || { echo "timeout" > "$step.rc"; }
  STEP="$step"
}
rc() { cat "$STEP.rc"; }
out() { cat "$STEP.out"; }
# A pane of this server, or `<server>::<pane>` for one of a home server's.
type_line() { case "$1" in *::*) tmux -L "${1%%::*}" send-keys -t "${1#*::}" "$2" Enter ;; *) tm send-keys -t "$1" "$2" Enter ;; esac; }
screen_of() { case "$1" in *::*) tmux -L "${1%%::*}" capture-pane -p -t "${1#*::}" ;; *) tm capture-pane -p -t "$1" ;; esac; }
windows() { tm list-windows -t home -F '#{window_index} #{window_id} #{window_name} #{window_active}'; }
hosts_on() { ps -t "${1#/dev/}" -o command= 2>/dev/null | grep -c -- "--setting-sources project"; }
chain() { cat "$STATE/chains/${OWN_TTY#/dev/}.jsonl" 2>/dev/null; }
wait_for() { # <pane> <text> <seconds>
  local i=0
  while [ $i -lt $(($3 * 2)) ]; do
    screen_of "$1" | grep -qF -- "$2" && return 0
    sleep 0.5; i=$((i + 1))
  done
  return 1
}

# The host's reply: a line the host marks with its bullet and that carries the word, in
# whatever case it answers.
REPLY_RE() { printf '^[[:space:]]*⏺.*%s' "$1"; }
# A wait that ends without the reply leaves the pane as it stood then in the sandbox, under
# the word, with the times (UTC) the wait started and the capture was taken.
wait_until() { # <pane> <word> <seconds> <test> [args...]
  local pane="$1" word="$2" seconds="$3" i=0 started
  shift 3
  started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  while [ $i -lt $((seconds * 2)) ]; do
    "$@" && return 0
    sleep 0.5; i=$((i + 1))
  done
  mkdir -p "$SANDBOX/missed"
  { printf 'pane: %s\nword: %s\nwait started: %s\ncaptured: %s\n\n' "$pane" "$word" "$started" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    history_of "$pane"
  } > "$SANDBOX/missed/$word.txt" 2>&1
  echo "missed reply: $pane captured in $SANDBOX/missed/$word.txt"
  return 1
}
replied() { screen_of "$1" | grep -qiE "$(REPLY_RE "$2")"; }
wait_reply() { wait_until "$1" "$2" "$3" replied "$1" "$2"; } # <pane> <word> <seconds>

# The subscription, read on a host's own banner: its first rows name the product and the plan,
# and the API billing line anywhere on that screen refuses.
banner_or_exit() { # <pane>
  local brand plan_re text
  brand=$(printf '%s' "${HOST##*/}" | awk '{ print toupper(substr($0, 1, 1)) substr($0, 2) }')
  plan_re=$(printf '%s' "$PLAN" | sed 's/[][\\.*^$(){}?+|\/-]/\\&/g')
  wait_for "$1" "$brand" 30
  text=$(screen_of "$1")
  if printf '%s\n' "$text" | grep -qF 'trust this folder'; then
    echo "refused: a host asks to trust $WORKDIR; set ORCHESTRATOR_E2E_DIR to a directory it trusts" >&2
    exit 1
  fi
  if printf '%s\n' "$text" | grep -qF 'API Usage Billing' || ! printf '%s\n' "$text" | head -12 | grep -qE "$brand $plan_re( |$)"; then
    echo "refused: the host's banner does not read the $PLAN subscription; nothing more was driven" >&2
    printf '%s\n' "$text" | head -12 >&2
    exit 1
  fi
}

# A resumed session redraws its conversation, which scrolls its banner off the screen: the
# subscription was read on that conversation's banner before it ended, so here the whole
# history is read for what refuses, the API billing line or the trust question.
history_of() { case "$1" in *::*) tmux -L "${1%%::*}" capture-pane -p -S - -t "${1#*::}" ;; *) tm capture-pane -p -S - -t "$1" ;; esac; }
resumed_or_exit() { # <pane>
  local text
  sleep 5
  text=$(history_of "$1")
  if printf '%s\n' "$text" | grep -qF 'trust this folder' || printf '%s\n' "$text" | grep -qF 'API Usage Billing'; then
    echo "refused: the resumed session on $1 asks for trust or bills usage by the API; nothing more was driven" >&2
    exit 1
  fi
}

# The word is asked for in pieces, to be joined by hyphens: the reply is the only line of the
# screen that carries the whole word, never the prompt shown above it.
prompt() { printf 'Reply with these words joined by hyphens, in lower case, and nothing else: %s. Do not use any tool.' \
  "$(printf '%s' "$1" | tr '[:upper:]-' '[:lower:] ')"; }
agent() { # <title> <word>: an agent spawned as the orchestrator spawns one
  launcher 90 spawn --dir "$WORKDIR" --tier light --permission-mode acceptEdits --title "$1" \
    --prompt "$(prompt "$2")" --right-of self
}

# Every test host's command line, read while it runs: none may lack remoteControlAtStartup=false
# or carry --remote-control. Offenders accumulate; the last check reads them. Only the hosts of
# this run are read: those on the terminals of its panes, on every server of its tmux directory.
# A host of another session on this machine is not this run's, whatever its command line says.
RC_SEEN=0; RC_BAD=()
run_ttys() {
  local sock
  for sock in $(ls "$TMUX_TMPDIR/tmux-$(id -u)" 2>/dev/null); do
    tmux -L "$sock" list-panes -a -F '#{pane_tty}' 2>/dev/null
  done
}
audit_rc() {
  local line tty
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    RC_SEEN=$((RC_SEEN + 1))
    case "$line" in *'"remoteControlAtStartup":false'*) ;; *) RC_BAD+=("no setting: ${line:0:90}") ;; esac
    case "$line" in *--remote-control*) RC_BAD+=("remote control: ${line:0:90}") ;; esac
  done < <(run_ttys | while IFS= read -r tty; do ps -t "${tty#/dev/}" -o command= 2>/dev/null; done \
    | grep -- '--setting-sources project' | grep -v 'grep\|tmux-e2e\.sh')
}

echo "== the switch =="
check "the session carries the mark" "1" "$(tm show -qv -t home @orchestrator-home)"

echo "== a home server ends with its last client of this machine, never with a view =="
# The operator's rule (2026-11-27): a home server ends when the last client of its own machine
# leaves, never when a view attached over ssh from another machine leaves, and none runs with no
# client of its own machine. A server of its own, made and armed by the launcher, an agent window
# beside window 0; its clients are real ones, each in a pty of its own, a view one started with
# SSH_CONNECTION set as sshd sets it. The only clients the run attaches, each ended here.
OWSRV="$SERVER-owner"
HOMES+=("$OWSRV")
OWMARK=$((7600 + $$ % 1000))
py=$(command -v python3 || echo python3)
owsrv() { env -u TMUX -u TMUX_PANE tmux -L "$OWSRV" "$@"; }
owup() { owsrv has-session -t home 2>/dev/null && echo up || echo down; }
owwait() { local i=0; while [ "$(owup)" = up ] && [ $i -lt 30 ]; do sleep 0.1; i=$((i+1)); done; }
owcount() { owsrv list-clients 2>/dev/null | wc -l | tr -d ' '; }
owners() { owsrv show-options -sqv @home-owners 2>/dev/null | wc -w | tr -d ' '; }
owwindows() { pgrep -fx "sleep $OWMARK" | wc -l | tr -d ' '; }
owia() { ORCHESTRATOR_TMUX="$(command -v tmux)" "$py" -c "
import sys
sys.path.insert(0, '$ROOT/skills/iterm-agents/scripts')
import iterm_agent as ia
$1" >/dev/null 2>&1; }
printf '%s\n' 'import os, pty, sys, time' 'pid, fd = pty.fork()' 'if pid == 0:' \
  '    os.execvp(sys.argv[1], sys.argv[1:])' 'while True:' '    try:' '        os.read(fd, 4096)' '    except OSError:' \
  '        time.sleep(0.2)' > "$SANDBOX/run/ptyclient.py"
owclient() { # <local|view>: a client of the server in a pty of its own; prints its pid
  local n i=0
  n=$(owcount)
  if [ "$1" = view ]; then
    env SSH_CONNECTION="192.0.2.1 50000 192.0.2.2 22" TERM=xterm-256color "$py" "$SANDBOX/run/ptyclient.py" tmux -L "$OWSRV" attach -t home >/dev/null 2>&1 &
  else
    env -u SSH_CONNECTION TERM=xterm-256color "$py" "$SANDBOX/run/ptyclient.py" tmux -L "$OWSRV" attach -t home >/dev/null 2>&1 &
  fi
  echo $!
  while [ "$(owcount)" -le "$n" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
}
owgone() { { kill "$1"; wait "$1"; } 2>/dev/null; sleep 0.5; }
owhome() { # the server, an agent window beside window 0, its first local client attached and armed
  owia "ia.make_home('$OWSRV', 'Orch: e2e owner', '$WORKDIR', 'sleep $OWMARK', 'e2e')"
  owsrv new-window -d -t home: -n 'Agent: e2e owner' "sleep $OWMARK" 2>/dev/null
  OWTAB=$(owclient local)
  owia "ia.arm_home('$OWSRV', 'e2e', ['$(owsrv list-clients -F '#{client_tty}' 2>/dev/null)'])"
}
owhome
OWVIEW=$(owclient view)
check "an owner and a view attached: the view is never an owner" "2|1" "$(owcount)|$(owners)"
owgone "$OWVIEW"
check "the view leaving ends nothing: the server runs on, window 0 and the agent's window with it" "up|2|1" \
  "$(owup)|$(owwindows)|$(owners)"
OWVIEW=$(owclient view)
owgone "$OWTAB"; owwait
check "the owner leaving ends the server, a view still attached, and every window it held" "down|0" "$(owup)|$(owwindows)"
owgone "$OWVIEW"; owsrv kill-server 2>/dev/null
owhome
OWSECOND=$(owclient local)
check "two clients of this machine: both own the server" "2" "$(owners)"
owgone "$OWTAB"
check "the first of them leaving ends nothing" "up|2" "$(owup)|$(owwindows)"
owgone "$OWSECOND"; owwait
check "the last of them leaving ends the server and every window it held" "down|0" "$(owup)|$(owwindows)"
owsrv kill-server 2>/dev/null
pkill -fx "sleep $OWMARK" 2>/dev/null

echo "== a home server refuses a view's kill-window, and the launcher's close still ends the window =="
# The same server, made with the real home.conf, no host: the agent's window runs a sleep. The
# view is a client in control mode, as iTerm2's, its environment set as sshd sets it, and it
# types what iTerm2 sends when its close dialog is answered « Terminate ».
kwindow_of() { owsrv list-windows -t home -F '#{window_id} #{window_name}' | awk '/ Agent: e2e owner$/ { print $1 }'; }
kwindows() { owsrv list-windows -t home -F '#{window_id}' | grep -cxF -- "$1"; }
viewkill() { # <window id>: prints `<errors>|<errors naming the refusal>`
  local answers
  answers=$({ printf 'kill-window -t %s\n' "$1"; sleep 1; } |
    env -u TMUX -u TMUX_PANE SSH_CONNECTION="192.0.2.1 50000 192.0.2.2 22" tmux -L "$OWSRV" -C attach -t home 2>&1)
  printf '%s|%s' "$(printf '%s\n' "$answers" | grep -c '^%error')" \
    "$(printf '%s\n' "$answers" | grep -c 'home-server-refuses-a-clients-kill-window')"
}
owhome
KWIN=$(kwindow_of)
KANSWER=$(viewkill "$KWIN")
check "a view's kill-window is refused by name, and the agent's window and its program stay" "1|1|1|2" \
  "$KANSWER|$(kwindows "$KWIN")|$(owwindows)"
owgone "$OWTAB"; owwait; owsrv kill-server 2>/dev/null; pkill -fx "sleep $OWMARK" 2>/dev/null
# On a server of its own again: the launcher's close, typed into a shell window of that server,
# ends the very window a view has just been refused, so its TMUX and its TMUX_PANE are that
# server's own. The shell starts from an empty environment, as the home session's does.
owhome
KWIN=$(kwindow_of)
KTTY=$(owsrv display -p -t "$KWIN" '#{pane_tty}')
KSHELL=$(owsrv new-window -d -P -F '#{pane_id}' -t home: -n caller -c "$WORKDIR" \
  "exec env -i HOME=\"\$HOME\" USER=\"$USER\" PATH=$EPATH TERM=xterm-256color TMUX=\"\$TMUX\" TMUX_PANE=\"\$TMUX_PANE\" TMUX_TMPDIR=\"$TMUX_TMPDIR\" ORCHESTRATOR_TEST_TMUX_ROOT=\"$ORCHESTRATOR_TEST_TMUX_ROOT\" ORCHESTRATOR_TEST_RUN=1 /bin/bash --noprofile --norc")
KHELD="$(viewkill "$KWIN")|$(kwindows "$KWIN")"
LT="$OWSRV::$KSHELL"
LENV=(ORCHESTRATOR_STATE_DIR="$STATE" ORCHESTRATOR_MODULE_DIR="$SANDBOX/module" ORCHESTRATOR_OSASCRIPT=/usr/bin/false)
launcher 30 close --tty "$KTTY" --expect-title "Agent: e2e owner" --keep-checkout
LT=home:0; LENV=()
check "the launcher's close ends the window a view could not kill, and the server runs on" \
  "1|1|1|0|closed 1 session on $KTTY|0|1|up" \
  "$KHELD|$(rc)|$(out)|$(kwindows "$KWIN")|$(owwindows)|$(owup)"
owgone "$OWTAB"; owwait; owsrv kill-server 2>/dev/null
pkill -fx "sleep $OWMARK" 2>/dev/null

echo "== spawn: two agents, each a window of the home session =="
agent "Agent: e2e one" E2E-ONE-READY
ONE_RC=$(rc); ONE=$(out | tail -1); ONE_ERR=$(cat "$STEP.err")
check "the first spawn succeeds and prints the new tty" "0|1" "$ONE_RC|$(printf '%s' "$ONE" | grep -c '^/dev/ttys')"
ONE_PANE=$(tm list-panes -s -t home -F '#{pane_tty} #{pane_id}' | awk -v t="$ONE" '$1 == t { print $2 }')
[ -n "$ONE_PANE" ] && banner_or_exit "$ONE_PANE"
check "it was verified on the process table and on its transcript's mode" "1|1" \
  "$(printf '%s' "$ONE_ERR" | grep -c "running on $ONE")|$(printf '%s' "$ONE_ERR" | grep -c 'mode acceptEdits read on the transcript')"
agent "Agent: e2e two" E2E-TWO-READY
TWO_RC=$(rc); TWO=$(out | tail -1)
check "the second spawn succeeds on another tty" "0|1" "$TWO_RC|$([ -n "$TWO" ] && [ "$TWO" != "$ONE" ] && echo 1 || echo 0)"
TWO_PANE=$(tm list-panes -s -t home -F '#{pane_tty} #{pane_id}' | awk -v t="$TWO" '$1 == t { print $2 }')
[ -n "$TWO_PANE" ] && banner_or_exit "$TWO_PANE"
check "the agents are windows 1 and 2, named, and window 0 kept the operator's view" \
  "0 orch 1|1 Agent: e2e one 0|2 Agent: e2e two 0" \
  "$(windows | awk '{ $2 = ""; print }' | sed 's/  / /' | paste -sd'|' -)"
check "each runs on the light tier's model" "1|1" \
  "$(ps -t "${ONE#/dev/}" -o command= | grep -c -- "--model $MODEL")|$(ps -t "${TWO#/dev/}" -o command= | grep -c -- "--model $MODEL")"
W1=$(tm display -p -t home:1 '#{window_id}'); W2=$(tm display -p -t home:2 '#{window_id}')
check "the chain names each window by the server's socket and its id, owned by window 0's pane" \
  "tmux:$SOCKET:$W1 $ONE tmux:$SOCKET:$OWN_PANE|tmux:$SOCKET:$W2 $TWO tmux:$SOCKET:$OWN_PANE" \
  "$(chain | jq -r '"\(.tab_id) \(.tty) \(.owner)"' | paste -sd'|' -)"

echo "== list and screen =="
launcher 20 list
check "list shows window 0 as self and both agents, in the rows the stop gate parses" "0|1|1|1" \
  "$(rc)|$(out | grep -c "^w1/t0 | $OWN_TTY | .* | self\$")|$(out | grep -c "^w1/t1 | $ONE | .* | Agent: e2e one\$")|$(out | grep -c "^w1/t2 | $TWO | .* | Agent: e2e two\$")"
if wait_reply "$ONE_PANE" E2E-ONE-READY 90; then ONE_REPLIED=1; else ONE_REPLIED=0; fi
audit_rc
check "the first agent replied within 90s" "1" "$ONE_REPLIED"
launcher 20 screen --tty "$ONE" --lines 60
check "screen reads the first agent's reply" "0|1" "$(rc)|$(out | grep -ciE "$(REPLY_RE E2E-ONE-READY)")"

echo "== the state in the tab bar =="
# The module writes @state on the agent's own window: busy while a turn runs, idle once it has
# ended. Read back from the server, as the status line reads it; a second turn is typed into the
# first agent's window so that the busy state is caught on its way.
state_of() { tm display -p -t "$1" '#{@state}' 2>/dev/null; }
state_is() { # <pane> <state> <seconds>, polled every tenth of a second
  local i=0
  while [ $i -lt $(($3 * 10)) ]; do
    [ "$(state_of "$1")" = "$2" ] && return 0
    sleep 0.1; i=$((i + 1))
  done
  return 1
}
if state_is "$ONE_PANE" idle 30; then FIRST_IDLE=idle; else FIRST_IDLE=$(state_of "$ONE_PANE"); fi
check "the first turn left the agent's window idle" "idle" "$FIRST_IDLE"
ask() { tm send-keys -t "$1" -l "$(prompt "$2")"; tm send-keys -t "$1" Enter; } # <pane> <word>
ask "$ONE_PANE" E2E-ONE-AGAIN
if state_is "$ONE_PANE" busy 30; then SECOND_BUSY=busy; else SECOND_BUSY=$(state_of "$ONE_PANE"); fi
check "the window reads busy during the next turn" "busy" "$SECOND_BUSY"
if e2e_reply_asked_twice "$ONE_PANE" E2E-ONE-AGAIN 90; then AGAIN_REPLIED=1; else AGAIN_REPLIED=0; fi
check "the agent answered the second turn, asked once more if it ended without the word" "1" "$AGAIN_REPLIED"
if state_is "$ONE_PANE" idle 30; then SECOND_IDLE=idle; else SECOND_IDLE=$(state_of "$ONE_PANE"); fi
check "the window reads idle after it" "idle" "$SECOND_IDLE"

echo "== close =="
# The first agent's session, kept for the resume that takes no turn below.
sid_on() { # <tty>: the session a host process on the tty registered
  local pid
  pid=$(ps -t "${1#/dev/}" -o pid=,command= 2>/dev/null | awk '/--setting-sources project/ { print $1; exit }')
  [ -n "$pid" ] && jq -r '.sessionId // empty' "$HOSTDIR/sessions/$pid.json" 2>/dev/null
}
ONE_SID=$(sid_on "$ONE")
[ -n "$ONE_SID" ] || { echo "refused: the first agent's session was not read from the registry" >&2; exit 1; }
launcher 20 close --tty "$ONE" --expect-title "Agent: e2e two"
check "a close whose expected words the window's name does not hold is refused, and the window stays" "1|1|1" \
  "$(rc)|$(grep -c "close: refused: the window on $ONE is named 'Agent: e2e one'" "$STEP.err")|$(windows | grep -c ' Agent: e2e one ')"
launcher 30 close --tty "$ONE" --expect-title "Agent: e2e one"
check "the first agent is closed, proved on the process table, its window and chain entry gone" "0|closed 1 session on $ONE|0|0|0" \
  "$(rc)|$(out)|$(hosts_on "$ONE")|$(windows | grep -c ' Agent: e2e one ')|$(chain | grep -c "$W1")"

echo "== rotate =="
if wait_reply "$TWO_PANE" E2E-TWO-READY 90; then TWO_REPLIED=1; else TWO_REPLIED=0; fi
check "the second agent replied within 90s" "1" "$TWO_REPLIED"
launcher 120 rotate --old-tty "$TWO" --expect-title "Agent: e2e two" --dir "$WORKDIR" --tier light \
  --permission-mode acceptEdits --title "Agent: e2e three" --prompt "$(prompt E2E-THREE-READY)" --right-of self
THREE=$(out | head -1)
check "the replacement runs before the old window is killed, and both are said" "0|1|closed 1 session on $TWO" \
  "$(rc)|$(printf '%s' "$THREE" | grep -c '^/dev/ttys')|$(out | tail -1)"
THREE_PANE=$(tm list-panes -s -t home -F '#{pane_tty} #{pane_id}' | awk -v t="$THREE" '$1 == t { print $2 }')
[ -n "$THREE_PANE" ] && banner_or_exit "$THREE_PANE"
check "the old agent is gone from the process table and its window from the session; the new one runs" "0|0|1|1" \
  "$(hosts_on "$TWO")|$(windows | grep -c ' Agent: e2e two ')|$(windows | grep -c ' Agent: e2e three 0$')|$(hosts_on "$THREE")"
W3=$(tm list-panes -s -t home -F '#{pane_tty} #{window_id}' | awk -v t="$THREE" '$1 == t { print $2 }')
check "the chain holds the replacement's window alone" "tmux:$SOCKET:$W3 $THREE" \
  "$(chain | jq -r '"\(.tab_id) \(.tty)"' | paste -sd'|' -)"
check "window 0 is still the current window" "0 orch 1" "$(windows | awk '$1 == 0 { print $1, $3, $4 }')"

# The session a host process on a tty registered: sid_on, defined before the close; live_rows counts the live processes that hold one.
live_rows() { # <session id>: the registry's live entries for it, and the name of the last
  local f pid rows=0 name=""
  for f in "$HOSTDIR"/sessions/*.json; do
    [ "$(jq -r '.sessionId // empty' "$f" 2>/dev/null)" = "$1" ] || continue
    pid=$(basename "$f" .json)
    kill -0 "$pid" 2>/dev/null || continue
    rows=$((rows + 1)); name=$(jq -r '.name // empty' "$f")
  done
  printf '%s %s' "$rows" "$name"
}
TRANSCRIPTS="$HOSTDIR/projects/$(printf '%s' "$WORKDIR" | sed 's/[^A-Za-z0-9]/-/g')"
lines_of() { wc -l < "$TRANSCRIPTS/$1.jsonl" 2>/dev/null | tr -d ' '; }
home_tty() { tmux -L "$1" display -p -t home:0 '#{pane_tty}' 2>/dev/null; }
wait_host() { # <tty> <seconds>: a host comes up on the tty
  local i=0
  while [ $i -lt $(($2 * 2)) ]; do
    [ "$(hosts_on "$1")" -gt 0 ] && return 0
    sleep 0.5; i=$((i + 1))
  done
  return 1
}
# The proof a resumed session holds its earlier exchange: an answer only that exchange gives,
# the words of its first reply in reverse order, which no prompt of the run spells.
recall() { printf 'Take the words of the reply you gave to my first message, put them in reverse order, and reply with them joined by hyphens, in lower case, and nothing else. Do not use any tool.'; }
# The recall answered, whatever order the model puts the words in: one reply line below the
# recall's own prompt carries every one. The first reply, which the resume draws again above that
# prompt, is never read as the answer.
recalled() { # <pane> <word>...
  local pane="$1"
  shift
  history_of "$pane" | awk -v words="$*" '
    BEGIN { n = split(words, want, " ") }
    index($0, "Take the words of the reply") { asked = 1; next }
    asked && /^[[:space:]]*⏺/ {
      line = tolower($0)
      for (i = 1; i <= n; i++) if (!index(line, want[i])) next
      found = 1
    }
    END { exit !found }'
}

# A session the operator made by hand, unmarked: where the coordinator's tab and a tab that
# runs an orchestrator not yet at home stand in this run.
tm new-session -d -s plain -n coord -c "$WORKDIR" '/bin/bash --noprofile --norc'
COORD_TTY=$(tm display -p -t plain:0 '#{pane_tty}')

echo "== the move: a session moves into a home server of its own, the same conversation resumed in window 0 =="
printf '#!/bin/sh\nexec %q --setting-sources project --settings %q --model %q --permission-mode acceptEdits --name %q %q\n' \
  "$REAL_HOST" '{"remoteControlAtStartup":false}' "$MODEL" "Agent: e2e conv" "$(prompt E2E-CONV-READY)" > "$SANDBOX/run/conv.sh"
tm new-window -d -t plain: -n conv -c "$WORKDIR" "/bin/sh $SANDBOX/run/conv.sh"
CONV_TTY=$(tm display -p -t plain:conv '#{pane_tty}')
banner_or_exit plain:conv
if wait_reply plain:conv E2E-CONV-READY 90; then CONV_REPLIED=1; else CONV_REPLIED=0; fi
check "the session to move replied within 90s" "1" "$CONV_REPLIED"
CSID=$(sid_on "$CONV_TTY"); CHOME="orch-$(printf '%s' "$CSID" | tr -cd '0-9A-Za-z' | cut -c1-8)"
HOMES+=("$CHOME")
CLINES=$(lines_of "$CSID")
# The move resumes the session on the pair its transcript holds, the model id the host wrote and
# not the alias the session was launched with: read it there, before the move.
CONV_PAIR=$(jq -r 'select(.type == "api-request" and .querySource == "repl_main_thread") | "\(.params.model) \(.params.output_config.effort)"' \
  "$TRANSCRIPTS/$CSID.jsonl" 2>/dev/null | tail -1)
[ -n "$CONV_PAIR" ] || { echo "refused: the moved session's transcript holds no main-thread request" >&2; exit 1; }
LT=plain:0; LENV=(ORCHESTRATOR_HOME_NO_TAB=1 ORCHESTRATOR_TEST_RUN=1 "ORCHESTRATOR_HOST_CLI=$REAL_HOST")
launcher 30 home --session "$CSID" --name "Orch: e2e conv" --prompt "$(recall)"
check "the move starts the home server named after the session, window 0 named after the orchestrator, the mark set by the conf" \
  "0|moved: $CHOME (no tab: attach with tmux -L $CHOME attach)|wait: <n>|Orch: e2e conv|1" \
  "$(rc)|$(out | sed 's/^wait: [0-9][0-9]*$/wait: <n>/' | paste -sd'|' -)|$(tmux -L "$CHOME" display -p -t home:0 '#{window_name}' 2>/dev/null)|$(tmux -L "$CHOME" show -qv -t home @orchestrator-home 2>/dev/null)"
check "the session still runs in its old place until it ends there" "1" "$(hosts_on "$CONV_TTY")"
# The module ends the session through its own exit; the host's own command is that exit here.
tm send-keys -t plain:conv '/exit' Enter
CHOME_TTY=$(home_tty "$CHOME")
if wait_host "$CHOME_TTY" 150; then CUP=1; else CUP=0; fi
check "the old process ended and window 0 resumed the session" "0|1" "$(hosts_on "$CONV_TTY")|$CUP"
CLINE=$(ps -t "${CHOME_TTY#/dev/}" -o command= 2>/dev/null | grep -- '--setting-sources project' | head -1)
check "window 0 replays the launch: its settings, model and mode, the session resumed under the orchestrator's name" "1|1|1|1|1" \
  "$(printf '%s' "$CLINE" | grep -c -- '--setting-sources project')|$(printf '%s' "$CLINE" | grep -cF -- "--model ${CONV_PAIR% *} --effort ${CONV_PAIR#* }")|$(printf '%s' "$CLINE" | grep -c -- '--permission-mode acceptEdits')|$(printf '%s' "$CLINE" | grep -c -- "--resume $CSID")|$(printf '%s' "$CLINE" | grep -c -- '--name Orch: e2e conv$')"
resumed_or_exit "$CHOME::home:0"
if wait_reply "$CHOME::home:0" ready-conv-e2e 120; then CRECALL=1; else CRECALL=0; fi
audit_rc
check "the resumed session answers from its earlier exchange" "1" "$CRECALL"
check "one live session holds the id, under the orchestrator's name, and its transcript went on" "1 Orch: e2e conv|$CSID|1" \
  "$(live_rows "$CSID")|$(sid_on "$CHOME_TTY")|$([ "$(lines_of "$CSID")" -gt "${CLINES:-0}" ] && echo 1 || echo 0)"

echo "== open, pause and wake, from the coordinator's own place =="
jq -n --arg tty "$COORD_TTY" '{tty: $tty, name: "Coord: e2e"}' > "$STATE/coordinator.json"
LENV=(ORCHESTRATOR_HOME_NO_TAB=1 ORCHESTRATOR_TEST_RUN=1)
launcher 120 spawn --open --dir "$WORKDIR" --model "$MODEL" --effort low --permission-mode acceptEdits --title "Orch: e2e open" \
  --prompt "$(prompt E2E-OPEN-READY)"
OPEN_TTY=$(out | tail -1)
OHOME=$(sed -n 's/^spawn: home server \([^ ,]*\),.*/\1/p' "$STEP.err" | head -1)
[ -n "$OHOME" ] && HOMES+=("$OHOME")
OSID=$(sid_on "$OPEN_TTY")
check "an open starts the orchestrator in window 0 of a home server named after its session" \
  "0|orch-$(printf '%s' "$OSID" | tr -cd '0-9A-Za-z' | cut -c1-8)|$OPEN_TTY|Orch: e2e open|1" \
  "$(rc)|$OHOME|$(home_tty "$OHOME")|$(tmux -L "$OHOME" display -p -t home:0 '#{window_name}' 2>/dev/null)|$(tmux -L "$OHOME" show -qv -t home @orchestrator-home 2>/dev/null)"
banner_or_exit "$OHOME::home:0"
if wait_reply "$OHOME::home:0" E2E-OPEN-READY 90; then OREPLIED=1; else OREPLIED=0; fi
audit_rc
check "the opened orchestrator replied within 90s" "1" "$OREPLIED"
OLINES=$(lines_of "$OSID")
# A home with no auditor names none, read on its live processes as the close reads them before the
# end: beside window 0, a window whose process carries another role's name is no auditor.
tmux -L "$OHOME" new-window -d -t home:1 -n 'Agent: e2e' "python3 -c 'import time; time.sleep(600)' --name Agent: e2e"
NOAUD=$(ORCHESTRATOR_STATE_DIR="$STATE" python3 -c "
import sys; sys.path.insert(0, sys.argv[1])
import iterm_agent as ia
print(len(ia.home_auditors('pause', sys.argv[2], ia.home_panes(sys.argv[2])[0])))" "$ROOT/skills/iterm-agents/scripts" "$OHOME" 2>&1)
check "the pause of a home with no auditor names none, a named window beside window 0 read" "Orch: e2e open|Agent: e2e|0" \
  "$(tmux -L "$OHOME" list-windows -t home -F '#{window_name}' 2>/dev/null | paste -sd'|' -)|$NOAUD"
tmux -L "$OHOME" killw -t home:1  # the home conf refuses a client's kill-window: killw is the launcher's own
# The pause ends the whole server; the tab's close around it is the suite's, over a recorder.
PAUSED=$(ORCHESTRATOR_STATE_DIR="$STATE" python3 -c "
import sys; sys.path.insert(0, sys.argv[1])
import iterm_agent as ia
sid, ttys = ia.end_home(sys.argv[2], 'pause')
print(sid, len(ttys))" "$ROOT/skills/iterm-agents/scripts" "$OHOME" 2>&1)
check "the pause ends the server, names the session window 0 ran, and leaves no host and no server on ps" "$OSID 1|0|0|1" \
  "$PAUSED|$(hosts_on "$OPEN_TTY")|$(pgrep -f -- "-L $OHOME" | grep -c .)|$(tmux -L "$OHOME" has-session 2>/dev/null && echo 0 || echo 1)"
printf 'b\n' > "$SANDBOX/run/brief.md"
ORCHESTRATOR_STATE_DIR="$STATE" bash "$ROOT/skills/coordinator/scripts/coordinator.sh" sleep --name "Orch: e2e open" \
  --brief "$SANDBOX/run/brief.md" --dir "$WORKDIR" --model "$MODEL" --effort low --session "$OSID" >/dev/null 2>&1
check "the sleeping record keeps the session" "1" \
  "$(ORCHESTRATOR_STATE_DIR="$STATE" bash "$ROOT/skills/coordinator/scripts/coordinator.sh" sleeping 2>/dev/null | grep -c "session $OSID\$")"
launcher 120 spawn --wake --dir "$WORKDIR" --title "Orch: e2e open" --model "$MODEL" --effort low --permission-mode acceptEdits \
  --resume "$OSID" --prompt "$(recall)"
WAKE_TTY=$(out | tail -1)
check "the wake resumes the recorded session in window 0 of a new home server" "0|$WAKE_TTY|1" \
  "$(rc)|$(home_tty "$OHOME")|$(ps -t "${WAKE_TTY#/dev/}" -o command= 2>/dev/null | grep -c -- "--resume $OSID")"
resumed_or_exit "$OHOME::home:0"
if wait_until "$OHOME::home:0" recall-open-e2e 120 recalled "$OHOME::home:0" e2e open ready; then ORECALL=1; else ORECALL=0; fi
audit_rc
check "the woken orchestrator answers from its earlier exchange, one live session under its name, its transcript gone on" \
  "1|1 Orch: e2e open|1" \
  "$ORECALL|$(live_rows "$OSID")|$([ "$(lines_of "$OSID")" -gt "${OLINES:-0}" ] && echo 1 || echo 0)"

echo "== an orchestrator's pause and wake carry its auditor =="
# The operator's order of 2026-11-30 (to-do 130): a pause carries the orchestrator's auditors, a
# window of its home right of window 0, and its wake resumes each there; with none, none.
obar() { tmux -L "$OHOME" list-windows -t home -F '#{window_name}' 2>/dev/null | paste -sd'|' -; }
check "paused with no auditor, the orchestrator woke with none: its home holds window 0 alone" "Orch: e2e open" "$(obar)"
ORCHESTRATOR_STATE_DIR="$STATE" bash "$ROOT/skills/coordinator/scripts/coordinator.sh" wake-done --name "Orch: e2e open" >/dev/null 2>&1
launcher 120 spawn --auditor --of "$WAKE_TTY" --dir "$WORKDIR" --model "$MODEL" --effort low --permission-mode acceptEdits \
  --title "Audit: e2e" --prompt "$(prompt E2E-AUDIT-READY)"
AUD_TTY=$(out | tail -1)
check "its auditor opens right of window 0" "0|Orch: e2e open|Audit: e2e" "$(rc)|$(obar)"
banner_or_exit "$OHOME::home:1"
if wait_reply "$OHOME::home:1" E2E-AUDIT-READY 90; then AREPLIED=1; else AREPLIED=0; fi
audit_rc
ASID=$(sid_on "$AUD_TTY")
check "the auditor replied within 90s, its session registered" "1|1" "$AREPLIED|$([ -n "$ASID" ] && echo 1 || echo 0)"
ALINES=$(lines_of "$ASID")
# The pause ends the server as the close of its tab does: its auditors named first.
PAUSED=$(ORCHESTRATOR_STATE_DIR="$STATE" python3 -c "
import sys; sys.path.insert(0, sys.argv[1])
import iterm_agent as ia
auditors = ia.home_auditors('pause', sys.argv[2], ia.home_panes(sys.argv[2])[0])
sid, ttys = ia.end_home(sys.argv[2], 'pause')
print(sid, len(ttys))
for auditor in auditors:
    print(ia.auditor_line(auditor))" "$ROOT/skills/iterm-agents/scripts" "$OHOME" 2>&1)
check "the pause ends the server, names window 0's session and its auditor's, and leaves no host on either tty" \
  "$OSID 2|auditor: Audit: e2e | session $ASID | dir $WORKDIR|0|0|1" \
  "$(printf '%s\n' "$PAUSED" | paste -sd'|' -)|$(hosts_on "$WAKE_TTY")|$(hosts_on "$AUD_TTY")|$(tmux -L "$OHOME" has-session 2>/dev/null && echo 0 || echo 1)"
ORCHESTRATOR_STATE_DIR="$STATE" bash "$ROOT/skills/coordinator/scripts/coordinator.sh" sleep --name "Orch: e2e open" \
  --brief "$SANDBOX/run/brief.md" --dir "$WORKDIR" --model "$MODEL" --effort low --session "$OSID" \
  --auditor "$(printf '%s\n' "$PAUSED" | sed -n 's/^auditor: //p')" >/dev/null 2>&1
check "the sleeping record keeps its auditor" "1" \
  "$(ORCHESTRATOR_STATE_DIR="$STATE" bash "$ROOT/skills/coordinator/scripts/coordinator.sh" sleeping 2>/dev/null | grep -c "session $OSID | auditor Audit: e2e session $ASID dir $WORKDIR\$")"
launcher 120 spawn --wake --dir "$WORKDIR" --title "Orch: e2e open" --model "$MODEL" --effort low --permission-mode acceptEdits \
  --resume "$OSID" --prompt "$(prompt E2E-AGAIN-READY)"
WAKE_TTY=$(out | tail -1)
check "the orchestrator wakes in window 0 of its home" "0|$WAKE_TTY" "$(rc)|$(home_tty "$OHOME")"
launcher 120 spawn --auditor --of "$WAKE_TTY" --title "Audit: e2e" --resume "$ASID" --dir "$WORKDIR" --permission-mode acceptEdits \
  --prompt "$(recall)"
AWAKE_TTY=$(out | tail -1)
check "its auditor wakes right of window 0, its session resumed on its own pair" "0|Orch: e2e open|Audit: e2e|1|1" \
  "$(rc)|$(obar)|$(ps -t "${AWAKE_TTY#/dev/}" -o command= 2>/dev/null | grep -c -- "--resume $ASID")|$(grep -c "spawn: model .*, from transcript .*$ASID.jsonl" "$STEP.err")"
resumed_or_exit "$OHOME::home:1"
if wait_until "$OHOME::home:1" recall-audit-e2e 120 recalled "$OHOME::home:1" e2e audit ready; then ARECALL=1; else ARECALL=0; fi
audit_rc
check "the woken auditor answers from its earlier exchange, one live session under its name, its transcript gone on" \
  "1|1 Audit: e2e|1" \
  "$ARECALL|$(live_rows "$ASID")|$([ "$(lines_of "$ASID")" -gt "${ALINES:-0}" ] && echo 1 || echo 0)"
LENV=()

echo "== the successor: a window of the same session, then window 0 =="
tm rename-window -t home:0 "Orch: e2e lead"
LT=home:0
# A succession runs on its caller's live pair, read on the caller's transcript. Window 0 is
# started under `env -i`, with no session id and no transcript: give it one, a fixture whose
# last main-thread request names the pair, under the host's projects directory so the run's
# cleanup removes it with the rest.
LEAD_SID=e2e-lead-$$
mkdir -p "$TRANSCRIPTS"
printf '{"type":"api-request","sessionId":"%s","querySource":"repl_main_thread","params":{"model":"%s","output_config":{"effort":"low"}}}\n' \
  "$LEAD_SID" "$MODEL" > "$TRANSCRIPTS/$LEAD_SID.jsonl"
# An agent at work through the whole succession: it must stay in its window, its process unchanged.
THREE_HOST=$(ps -t "${THREE#/dev/}" -o pid=,command= 2>/dev/null | awk '/--setting-sources project/ { print $1; exit }')
tm send-keys -t "$THREE_PANE" 'Count from 1 to 300, one number per line, and nothing else. Do not use any tool.' Enter
LENV=(CLAUDE_CODE_SESSION_ID="$LEAD_SID" ORCHESTRATOR_PROJECTS_DIR="$HOSTDIR/projects")
launcher 120 spawn --successor --dir "$WORKDIR" --permission-mode acceptEdits --title "Orch: e2e lead" \
  --no-remote-control --prompt "$(prompt E2E-HEIR-READY)"
LENV=()
HEIR=$(out | tail -1)
HEIR_PANE=$(tm list-panes -s -t home -F '#{pane_tty} #{pane_id}' | awk -v t="$HEIR" '$1 == t { print $2 }')
HEIR_WIN=$(tm list-panes -s -t home -F '#{pane_tty} #{window_id}' | awk -v t="$HEIR" '$1 == t { print $2 }')
check "the successor is a window of the same session, under the caller's name" "0|1|1" \
  "$(rc)|$([ -n "$HEIR_PANE" ] && echo 1 || echo 0)|$(windows | grep -c " $HEIR_WIN Orch: e2e lead ")"
[ -n "$HEIR_PANE" ] && banner_or_exit "$HEIR_PANE"
check "the chain is handed over keyed on the successor's pane" "tmux:$SOCKET:$W3 $THREE tmux:$SOCKET:$HEIR_PANE|0" \
  "$(jq -r '"\(.tab_id) \(.tty) \(.owner)"' "$STATE/chains/${HEIR#/dev/}.jsonl" 2>/dev/null | paste -sd'|' -)|$(chain | grep -c .)"
W0=$(tm display -p -t home:0 '#{window_id}')
# The predecessor the takeover ends is a real host: window 0's shell, done with the successor's
# spawn, gives way to it in the same pane, so on the same tty in the same window. It says
# « handed over », which the takeover reads on its transcript, and its empty prompt box is what
# the guard of unsent text reads before the kill.
printf '#!/bin/sh\nclear\nexec %q --model %q --permission-mode acceptEdits %q\n' "$WRAPPER" "$MODEL" \
  'Reply with these two words, a space between them and no hyphen, in lower case, and nothing else: handed over. Do not use any tool.' \
  > "$SANDBOX/run/lead.sh"
tm clear-history -t "$OWN_PANE"
tm send-keys -t "$OWN_PANE" "exec /bin/sh $SANDBOX/run/lead.sh" Enter
banner_or_exit "$OWN_PANE"
if wait_reply "$OWN_PANE" 'handed over' 90; then PRED_REPLIED=1; else PRED_REPLIED=0; fi
audit_rc
PRED_SID=$(sid_on "$OWN_TTY")
check "window 0 holds a real predecessor host, which said it handed over" "1|1|1" \
  "$(hosts_on "$OWN_TTY")|$PRED_REPLIED|$([ -n "$PRED_SID" ] && echo 1 || echo 0)"
# The takeover runs in the successor's own window: a shell beside it there stands in for it.
SHELL_PANE=$(tm split-window -d -P -F '#{pane_id}' -t "$HEIR_WIN" -c "$WORKDIR" '/bin/bash --noprofile --norc')
LT="$SHELL_PANE"
# Waited for past the guard's own 45 s, so a refusal is read as the launcher words it. His
# schedule is off here: the predecessor's prompt on its command line reads as his input, and its
# three minutes and notice have their own specs.
LENV=(ORCHESTRATOR_SUCCESSION_QUIET=0 ORCHESTRATOR_SUCCESSION_NOTICE=0)
launcher 120 takeover --tty "$OWN_TTY" --expect-title "Orch: e2e lead"
LENV=()
check "the takeover reads the predecessor's « handed over », ends window 0 and its host, and gives the successor index 0, the operator's view with it" \
  "0|1|1|0|0 $HEIR_WIN Orch: e2e lead 1|0" \
  "$(rc)|$(out | head -1 | grep -c "^takeover: « handed over » read on .*/${PRED_SID:-none}\.jsonl\$")|$(out | grep -cxF "took window 0: the predecessor's window $W0 on $OWN_TTY was closed")|$(hosts_on "$OWN_TTY")|$(windows | awk '$1 == 0')|$(windows | grep -c " $W0 ")"
# The server started from a deploy's conf stays the successor's: its home leaves it in place, and
# the agent, busy through the takeover, is in the same window of the same server, the same process.
LENV=(ORCHESTRATOR_HOME_NO_TAB=1 ORCHESTRATOR_TEST_RUN=1)
launcher 30 home --session "$LEAD_SID" --name "Orch: e2e lead"
LENV=()
check "the successor's server started from another deploy's conf keeps it: home stays" \
  "0|stay: this session already runs in a home session" "$(rc)|$(out)"
check "the agent busy through the succession is still in its window of the same server, its process the same" \
  "1|$THREE_HOST" \
  "$(windows | grep -c " $W3 Agent: e2e three ")|$(ps -t "${THREE#/dev/}" -o pid=,command= 2>/dev/null | awk '/--setting-sources project/ { print $1; exit }')"
if wait_reply "$HEIR_PANE" E2E-HEIR-READY 90; then HREPLIED=1; else HREPLIED=0; fi
audit_rc
check "the successor replied within 90s, and the chain still holds the agent under it" "1|tmux:$SOCKET:$W3 $THREE" \
  "$HREPLIED|$(jq -r '"\(.tab_id) \(.tty)"' "$STATE/chains/${HEIR#/dev/}.jsonl" 2>/dev/null | paste -sd'|' -)"

audit_rc
check "no test host came up in Remote Control: each command line carries remoteControlAtStartup=false and none carries --remote-control" "0|ok" \
  "$([ "$RC_SEEN" -ge 6 ] && echo 0 || echo "seen only $RC_SEEN")|$([ ${#RC_BAD[@]} -eq 0 ] && echo ok || printf '%s; ' "${RC_BAD[@]}")"

echo "== a resumed session that takes no turn shows its state from its start =="
# The first agent's session resumed into a new window of the home session with no prompt: nothing
# is typed, so no turn runs, and the module's session start alone writes the window's state.
assistant_lines() { jq -c 'select(.type == "assistant")' "$TRANSCRIPTS/$1.jsonl" 2>/dev/null | wc -l | tr -d ' '; }
BEFORE_ASSISTANT=$(assistant_lines "$ONE_SID")
printf '#!/bin/sh\nexec %q --model %q --permission-mode acceptEdits --resume %q\n' "$WRAPPER" "$MODEL" "$ONE_SID" > "$SANDBOX/run/resume.sh"
tm new-window -d -t home: -n resumed -c "$WORKDIR" "/bin/sh $SANDBOX/run/resume.sh"
RESUMED_PANE=$(tm display -p -t home:resumed '#{pane_id}')
RESUMED_TTY=$(tm display -p -t home:resumed '#{pane_tty}')
if wait_host "$RESUMED_TTY" 60; then RESUMED_UP=1; else RESUMED_UP=0; fi
check "the first agent's session runs again, resumed in a window of the home session" "1" "$RESUMED_UP"
resumed_or_exit "$RESUMED_PANE"
audit_rc
if state_is "$RESUMED_PANE" idle 60; then RESUMED_STATE=idle; else RESUMED_STATE=$(state_of "$RESUMED_PANE"); fi
check "its window reads idle although no turn ran" "idle" "$RESUMED_STATE"
check "no turn ran: its transcript holds no assistant line more" "$BEFORE_ASSISTANT" "$(assistant_lines "$ONE_SID")"

echo "== the end =="
tm kill-server 2>/dev/null
for h in ${HOMES[@]+"${HOMES[@]}"}; do tmux -L "$h" kill-server 2>/dev/null; done
sleep 2
check "killing the servers ends every session they held" "0|0|0|0" \
  "$(hosts_on "$THREE")|$(hosts_on "$HEIR")|$(hosts_on "$CHOME_TTY")|$(hosts_on "$WAKE_TTY")"
check "and the woken auditor's" "0" "$(hosts_on "$AWAKE_TTY")"

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
