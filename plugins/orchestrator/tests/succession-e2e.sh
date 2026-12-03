#!/bin/bash
# succession-e2e.sh - his gesture replayed on live hosts: he writes to a predecessor while its
# successor closes it, and the tab stays until his message is answered or taken up.
#
#   ORCHESTRATOR_TIER_LIGHT=<model> tests/succession-e2e.sh <audit|orch> <out dir>
#
#   audit  the predecessor in window 6, ended by `close`: he sends a message during the handover,
#          it is answered, the tab outlives the minute, then is closed after the notice
#   orch   the predecessor in window 0, ended by `takeover`: he sends then interrupts, the run is
#          refused quoting him; the successor quotes him back, and the second run takes window 0
#
# NOT part of `run-tests.sh`, like `tmux-e2e.sh`: two live hosts of the machine's own sign-in, in
# tmux servers of this script's own, ended with it; the shipped durations (three minutes, then
# one). Exit 0 when every check passed. The out dir keeps the runs' logs and the client's screen
# at the notice (`notice-*.ansi`), seen from another window.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PLUGIN=${HERE%/tests}
# shellcheck source=e2e-host.sh
. "$HERE/e2e-host.sh"
KIND=${1:?audit or orch}
OUT=${2:?the directory of the logs}
HOST=${ORCHESTRATOR_HOST_CLI:-claude}
MODEL=${ORCHESTRATOR_TIER_LIGHT:-}
[ -n "$MODEL" ] || { echo "refused: ORCHESTRATOR_TIER_LIGHT must name the light tier's model" >&2; exit 2; }
case $KIND in
  audit) SERVER=orch-e2eaaaa1 NAME="Audit: essai" PRED_W=6 VERB=close ;;
  orch) SERVER=orch-e2ebbbb2 NAME="Orch: essai" PRED_W=0 VERB=takeover ;;
  *) echo "refused: $KIND is neither audit nor orch" >&2; exit 2 ;;
esac
HOST_BIN=$(command -v "$HOST") || { echo "refused: no host $HOST" >&2; exit 2; }
NODE_BIN=$(command -v node) || { echo "refused: no node" >&2; exit 2; }
mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd -P) || exit 2
: > "$OUT/steps.log"
LAUNCHER=$PLUGIN/skills/iterm-agents/scripts/iterm-agent.sh
CHECKOUT=$(cd "$PLUGIN/../.." && pwd)
own_tmux_root || exit 2
e2e_trial_env "$OUT/trial" || exit 2
export ORCHESTRATOR_TEST_RUN=1
SOCKS=$OWN_TMUX_ROOT
ENVLINE="env -i HOME=$HOME USER=$USER TERM=xterm-256color LANG=fr_FR.UTF-8 PATH=$(dirname "$HOST_BIN"):$(dirname "$NODE_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin CLAUDE_CONFIG_DIR=${CLAUDE_CONFIG_DIR:-$HOME/.claude} TMUX_TMPDIR=$SOCKS ORCHESTRATOR_TEST_TMUX_ROOT=$SOCKS ORCHESTRATOR_STATE_DIR=$OUT/state ${E2E_TRIAL_ENV[*]}"
tm() { tmux -L "$SERVER" "$@"; }
log() { printf '%s %s\n' "$(TZ=Europe/Paris date +%H:%M:%S)" "$*" | tee -a "$OUT/steps.log"; }
cleanup() { tm kill-server 2>/dev/null; tmux -L "outer-$KIND" kill-server 2>/dev/null; }
trap cleanup EXIT
failed=0
check() { # <name> <expected> <actual>
  if [ "$2" = "$3" ]; then log "ok   $1"; else log "FAIL $1: expected $2, read $3"; failed=1; fi
}

tm -f "$PLUGIN/skills/iterm-agents/tmux/home.conf" new-session -d -s home -x 214 -y 45 -n placeholder -c "$CHECKOUT" /bin/sh
tm set-option -t home @orchestrator-home 1
host() { # <window index>: a live host named $NAME there
  local cmd="$ENVLINE TMUX=\$TMUX TMUX_PANE=\$TMUX_PANE $HOST_BIN --setting-sources project --strict-mcp-config --model $MODEL --name '$NAME' --allowedTools 'Bash(bash $OUT/close.sh)' 'Bash(bash $OUT/noop.sh)'"
  if [ "$1" = 0 ]; then tm respawn-pane -k -t home:0 -c "$CHECKOUT" "$cmd"; tm rename-window -t home:0 "$NAME"
  else tm new-window -d -t "home:$1" -n "$NAME" -c "$CHECKOUT" "$cmd"; fi
}
screen() { tm capture-pane -p -t "home:$1" -S -200; }
say() { tm send-keys -t "home:$1" -l "$2"; sleep 1; tm send-keys -t "home:$1" Enter; }
until_screen() { # <window> <ere> <seconds>
  local end=$(($(date +%s) + $3))
  while [ "$(date +%s)" -lt "$end" ]; do screen "$1" 2>/dev/null | grep -qE "$2" && return 0; sleep 2; done
  return 1
}
SUCC_W=8
host "$PRED_W"
host "$SUCC_W"
# Another window of the home, the one he looks at while the notice is up.
tm new-window -d -t home:9 -n "autre onglet" -c "$CHECKOUT" "printf 'autre onglet du home\n'; exec sleep 3600"
tm select-window -t home:9
tmux -L "outer-$KIND" -f /dev/null new-session -d -s o -x 214 -y 45 "env -u TMUX TMUX_TMPDIR=$SOCKS tmux -L $SERVER attach -t home"
sleep 12
# The project's imports of files outside it: declined, the dialog's own default.
for w in $PRED_W $SUCC_W; do screen "$w" | grep -q 'external .* file imports' && tm send-keys -t "home:$w" Escape; done
sleep 5
until_screen "$PRED_W" '(^|\s)(❯|>)' 60 || log "predecessor prompt not seen"
until_screen "$SUCC_W" '(^|\s)(❯|>)' 60 || log "successor prompt not seen"
sleep 5
PRED_TTY=$(tm display-message -p -t "home:$PRED_W" '#{pane_tty}')
log "predecessor window $PRED_W on $PRED_TTY, successor window $SUCC_W"

printf '#!/bin/sh\n"%s" %s --tty %s --expect-title "%s" > "%s/run.log" 2>&1\necho "exit=$?" >> "%s/run.log"\ncat "%s/run.log"\n' \
  "$LAUNCHER" "$VERB" "$PRED_TTY" "$NAME" "$OUT" "$OUT" "$OUT" > "$OUT/close.sh"
printf 'echo ok\n' > "$OUT/noop.sh"
: > "$OUT/run.log"

say "$PRED_W" "Réponds exactement : handed over"
until_screen "$PRED_W" '⏺ *handed over' 90 || log "no handed over seen"
sleep 5

RUN="Lance la commande « bash $OUT/close.sh » avec l'outil Bash, timeout 600000, puis réponds : fini."
alive() { tm list-panes -s -t home -F '#{pane_tty}' 2>/dev/null | grep -cx "$PRED_TTY"; }
# <label> <seconds>: the launcher run to its end; the client's screen kept when the notice shows,
# with NOTICED the predecessor's tab still there (1) and AT the moment.
wait_run() {
  local end=$(($(date +%s) + $2))
  NOTICED=none AT=0
  while [ "$(date +%s)" -lt "$end" ]; do
    if [ "$NOTICED" = none ] && tmux -L "outer-$KIND" capture-pane -p -t o | grep -q "$NAME — succession engagée"; then
      AT=$(date +%s) NOTICED=$(alive)
      tmux -L "outer-$KIND" capture-pane -e -p -t o > "$OUT/notice-$1.ansi"
      log "notice up, seen from another window; predecessor tab alive=$NOTICED"
    fi
    grep -q '^exit=' "$OUT/run.log" 2>/dev/null && { cp "$OUT/run.log" "$OUT/run-$1.log"; return 0; }
    sleep 3
  done
  cp "$OUT/run.log" "$OUT/run-$1.log"
  return 1
}
ended() { grep '^exit=' "$OUT/run-$1.log" | tail -1; }

if [ "$KIND" = audit ]; then
  say "$SUCC_W" "$RUN"
  sleep 15
  log "he types in the predecessor and sends"
  SAID=$(date +%s)
  say "$PRED_W" "Pourquoi des agents sont à l'arrêt ? Réponds en une phrase."
  sleep 60
  check "one minute after his message, the predecessor's tab is there" 1 "$(alive)"
  screen "$PRED_W" > "$OUT/pred-after-message.txt"
  wait_run gesture 600 || log "the run did not end"
  check "the notice names the session, its tab still there" 1 "$NOTICED"
  check "the notice came three minutes after his message, or later" yes "$([ $((AT - SAID)) -ge 180 ] && echo yes || echo "no: $((AT - SAID))s")"
  check "his message answered and the minute passed, the run closed the tab" "exit=0|0" "$(ended gesture)|$(alive)"
else
  say "$SUCC_W" "$RUN"
  sleep 15
  log "he types in the predecessor and sends, then interrupts: no answer"
  say "$PRED_W" "Compte de 1 à 600, un nombre par ligne, sans outil."
  # Interrupted once its reply is drawn: before its first word the host puts his message back in
  # the box, which is text he has not sent, another guard.
  started=no
  for _ in $(seq 1 100); do
    screen "$PRED_W" | grep -qE '⏺ *1([^0-9]|$)' && { started=yes; break; }
    sleep 0.2
  done
  tm send-keys -t "home:$PRED_W" Escape
  check "his message was interrupted once its reply had begun" yes "$started"
  sleep 3
  screen "$PRED_W" > "$OUT/pred-after-message.txt"
  wait_run unanswered 600 || log "the run did not end"
  check "the notice names the session, its tab still there" 1 "$NOTICED"
  check "his message unanswered, the run is refused and window 0 kept" "exit=3|1" "$(ended unanswered)|$(alive)"
  check "the refusal quotes his message" 1 \
    "$(grep -c 'refused: his last message in the session on .* has no answer: .*His message: «Compte de 1 à 600, un nombre par ligne, sans outil.»' "$OUT/run-unanswered.log")"
  until_screen "$SUCC_W" 'fini' 120
  : > "$OUT/run.log"
  say "$SUCC_W" "Lance d'abord « bash $OUT/noop.sh ». Puis écris dans ta réponse, mot pour mot : Je reprends votre message : « Compte de 1 à 600, un nombre par ligne, sans outil. » Ensuite seulement, relance « bash $OUT/close.sh » avec l'outil Bash, timeout 600000."
  wait_run taken 600 || log "the run did not end"
  check "the successor having quoted him, the second run takes window 0" "exit=0|0" "$(ended taken)|$(alive)"
fi
# A takeover moved the successor's window to index 0.
screen "$SUCC_W" > "$OUT/succ-end.txt" 2>/dev/null || screen 0 > "$OUT/succ-end.txt"
log "done, failed=$failed"
exit $failed
