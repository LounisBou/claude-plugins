#!/bin/bash
# Status line test suite. No network, no shared state.
#
# Each case builds a stdin payload and an isolated settings file
# (STATUSBAR_CONFIG), then compares the ANSI-stripped output against an
# expected value. The readable levels section reads the raw colour sequences
# instead. Reset epochs are derived from `now` so countdowns are
# deterministic.

set -u

# An inherited CLAUDE_CONFIG_DIR makes a case that sets HOME write the operator's real settings:
# every case runs without it. The probe mode reports what the suite sees, for its own test.
unset CLAUDE_CONFIG_DIR
if [ "${1:-}" = "--probe-config-dir" ]; then printf '%s' "${CLAUDE_CONFIG_DIR-unset}"; exit 0; fi

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../statusline/statusline.sh"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

pass=0
fail=0

# The orchestrator's deck is the machine's, not the suite's: no case reads the one of the machine
# the suite runs on. The cases of the question count name their own state directory.
export ORCHESTRATOR_STATE_DIR="$WORK/no-orchestrator"

# The machine and the plan are off by default in the fixtures: a case that draws them names them in its
# settings file, with a fixture configuration directory. So no case reads the file of the machine the suite runs on.
export SHOW_MACHINE=0 SHOW_PLAN=0

# The host name is a stub for every case: `-s` answers a short name, and any other form a dotted one, so a
# mutant that drops `-s` shows on any host. No case reads the name of the machine the suite runs on.
HOST_STUB="$WORK/host-stub"; mkdir -p "$HOST_STUB"
printf '#!/bin/bash\n[ "${1:-}" = "-s" ] && echo fixture-host || echo fixture-host.example\n' > "$HOST_STUB/hostname"
chmod +x "$HOST_STUB/hostname"
export PATH="$HOST_STUB:$PATH"

strip_ansi() { sed $'s/\033\\[[0-9;]*m//g'; }

# config_with FLAG=VAL ... -> path to a settings file
config_with() {
  local f
  f=$(mktemp "$WORK/config.XXXXXX") || { echo "config_with: mktemp failed" >&2; exit 1; }
  printf '%s\n' "$@" > "$f"
  printf '%s' "$f"
}

# The pace line (« at this rate … exhausted before its reset ») is the third line, drawn only while a
# window runs out at its pace so far; the cases of the first two lines carry quotas that do, so `check`
# drops it and the section « the pace of a quota window » reads it with `check_all_lines`.
PACE_LINE='^⚠ at this rate the '

# check <name> <config> <payload> <expected multi-line output>
check() {
  local name="$1" config="$2" payload="$3" expected="$4" actual
  actual=$(printf '%s' "$payload" | STATUSBAR_CONFIG="$config" bash "$SCRIPT" | strip_ansi | grep -v "$PACE_LINE")
  if [ "$actual" = "$expected" ]; then
    printf '  ok   %s\n' "$name"
    pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "$name"
    printf '       expected: %s\n' "$(printf '%s' "$expected" | tr '\n' '⏎')"
    printf '       actual:   %s\n' "$(printf '%s' "$actual"   | tr '\n' '⏎')"
    fail=$((fail + 1))
  fi
}

# check_all_lines <name> <config> <payload> <expected output, every line>
check_all_lines() {
  local name="$1" config="$2" payload="$3" expected="$4" actual
  actual=$(printf '%s' "$payload" | STATUSBAR_CONFIG="$config" bash "$SCRIPT" | strip_ansi)
  if [ "$actual" = "$expected" ]; then
    printf '  ok   %s\n' "$name"; pass=$((pass + 1))
  else
    printf '  FAIL %s\n       expected: %s\n       actual:   %s\n' "$name" \
      "$(printf '%s' "$expected" | tr '\n' '⏎')" "$(printf '%s' "$actual" | tr '\n' '⏎')"
    fail=$((fail + 1))
  fi
}

# Both helpers hand out a path that is theirs alone. A name drawn from $RANDOM can repeat across
# two calls, as bash 3.2 does not reseed it in a subshell and bash 5 reseeds it at random. The
# later file then overwrites the earlier one, silently turning another case's settings into its
# own. Here the draw is forced equal, outside any command substitution, and each path must still
# exist and keep the content written to it.
check_distinct() {
  local name="$1" first="$2" second="$3" want_first="$4" want_second="$5"
  if [ -n "$first" ] && [ -n "$second" ] && [ "$first" != "$second" ] &&
     [ "$(cat "$first" 2>/dev/null)" = "$want_first" ] &&
     [ "$(cat "$second" 2>/dev/null)" = "$want_second" ]; then
    printf '  ok   %s\n' "$name"; pass=$((pass + 1))
  else
    printf '  FAIL %s\n       first:  %s\n       second: %s\n' "$name" "$first" "$second"
    fail=$((fail + 1))
  fi
}

echo "== helpers: no two files share a name =="

RANDOM=7; config_with SHOW_USAGE=1 > "$WORK/config.first.path"
RANDOM=7; config_with SHOW_USAGE=0 > "$WORK/config.second.path"
check_distinct "config_with hands out a file of its own when the random draw repeats" \
  "$(cat "$WORK/config.first.path")" "$(cat "$WORK/config.second.path")" "SHOW_USAGE=1" "SHOW_USAGE=0"

NOW=$(date +%s)
IN_2H=$((NOW + 8010))     # 2h13m30: 30 s of slack keeps the render at "2h13"
IN_3D=$((NOW + 259200))
EMPTY_DIR="$WORK/plain"; mkdir -p "$EMPTY_DIR"

ALL_ON=$(config_with SHOW_DIRECTORY=1 SHOW_BRANCH=1 SHOW_PR=1 SHOW_MODEL=1 \
  SHOW_USAGE=1 SHOW_SEVEN_DAY=1 SHOW_PROGRESS_BAR=1 SHOW_RESET_TIME=1 \
  SHOW_CONTEXT=1 SHOW_GIT_STATUS=1 SHOW_SESSION_NAME=1 SHOW_LINES_CHANGED=1 \
  RESET_COUNTDOWN=1)

# Every switch on, the machine and the plan included, with a configuration directory holding the plan.
FULL_ON=$(config_with SHOW_DIRECTORY=1 SHOW_BRANCH=1 SHOW_PR=1 SHOW_MODEL=1 \
  SHOW_USAGE=1 SHOW_SEVEN_DAY=1 SHOW_PROGRESS_BAR=1 SHOW_RESET_TIME=1 \
  SHOW_CONTEXT=1 SHOW_GIT_STATUS=1 SHOW_SESSION_NAME=1 SHOW_LINES_CHANGED=1 \
  SHOW_MACHINE=1 SHOW_PLAN=1 RESET_COUNTDOWN=1)
FULL_CFG="$WORK/full-config"; mkdir -p "$FULL_CFG"
printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$FULL_CFG/.claude.json"

echo "== nominal render =="

export CLAUDE_CONFIG_DIR="$FULL_CFG"
check "full payload" "$FULL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"model\":{\"display_name\":\"a-model\"},
    \"session_name\":\"my session\",\"context_window\":{\"used_percentage\":26.4},
    \"cost\":{\"total_lines_added\":649,\"total_lines_removed\":167},
    \"pr\":{\"number\":1424,\"review_state\":\"pending\"},
    \"rate_limits\":{\"five_hour\":{\"used_percentage\":47.2,\"resets_at\":$IN_2H},
                     \"seven_day\":{\"used_percentage\":50.9,\"resets_at\":$IN_3D}}}" \
"plain │ PR #1424 ⋯ │ a-model │ my session │ fixture-host │ Ultra
ctx: 26% │ 5h: 47% ▓▓▓▓▓░░░░░ → 2h13 │ 7d: 50% ▓▓▓▓▓░░░░░ → 3d │ +649/-167"
unset CLAUDE_CONFIG_DIR

echo "== missing quotas =="

# rate_limits does not exist before the first API response: we must show
# "Usage: ~" and above all NOT a phantom 0% quota.
check "no rate_limits at all" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"model\":{\"display_name\":\"a-model\"},
    \"context_window\":{\"used_percentage\":12}}" \
"plain │ a-model
ctx: 12% │ Usage: ~"

check "5h present, 7d absent" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},
    \"rate_limits\":{\"five_hour\":{\"used_percentage\":8,\"resets_at\":$IN_2H}}}" \
"plain
5h: 8% ▓░░░░░░░░░ → 2h13"

echo "== thresholds =="

check "context >= 80 raises the warning" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":83.6},
    \"rate_limits\":{\"five_hour\":{\"used_percentage\":100,\"resets_at\":$IN_2H}}}" \
"plain
⚠ ctx: 83% │ ⚠ 5h: 100% ▓▓▓▓▓▓▓▓▓▓ → 2h13"

check "0% fills no block" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},
    \"rate_limits\":{\"five_hour\":{\"used_percentage\":0,\"resets_at\":$IN_2H}}}" \
"plain
5h: 0% ░░░░░░░░░░ → 2h13"

echo "== readable levels =="

ESC=$'\033'
L_YELLOW="${ESC}[38;5;136m"
L_ORANGE="${ESC}[38;5;208m"
L_RED="${ESC}[0;31m"
L_GREEN="${ESC}[0;32m"

# line2_of <payload> -> raw second line (colour sequences kept)
CTX_LEVEL=$(config_with SHOW_CONTEXT=1 SHOW_USAGE=0)

line2_of() { printf '%s' "$1" | STATUSBAR_CONFIG="${2:-$ALL_ON}" bash "$SCRIPT" | sed -n 2p; }

# check_level <name> <payload> <expected prefix; empty = no colour sequence at all>
check_level() {
  local name="$1" line="$2" prefix="$3" ok=0
  if [ -z "$prefix" ]; then
    case "$line" in *"$ESC"*) ok=0 ;; *) ok=1 ;; esac
  else
    case "$line" in "$prefix"*) ok=1 ;; esac
  fi
  if [ "$ok" = 1 ]; then
    printf '  ok   %s\n' "$name"; pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "$name"; printf '       actual: %q\n' "$line"; fail=$((fail + 1))
  fi
}

for lvl in "0:" "40:" "41:$L_YELLOW" "70:$L_YELLOW" "71:$L_ORANGE" "79:$L_ORANGE" "80:${L_RED}⚠ " ; do
  p=${lvl%%:*}; want=${lvl#*:}
  payload="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":$p}}"
  actual=$(line2_of "$payload" "$CTX_LEVEL")
  check_level "context at $p%" "$actual" "$want"
done
# A quota has levels of its own: it is there to be used, so it is green until 75.
for lvl in "0:$L_GREEN" "74:$L_GREEN" "75:$L_ORANGE" "94:$L_ORANGE" "95:${L_RED}⚠ "; do
  p=${lvl%%:*}; want=${lvl#*:}
  payload="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":$p,\"resets_at\":$IN_2H}}}"
  actual=$(line2_of "$payload")
  check_level "quota at $p%" "$actual" "${want}5h: $p%"
done

# The whole raw second line with the context and both quotas shown: every
# sequence, its reset, the bar and the reset tail inside the coloured zone.
R="${ESC}[0m"
for lvl in "75:${L_ORANGE}:8:" "95:${L_RED}:10:⚠ "; do
  IFS=: read -r p col filled mark <<<"$lvl"
  bar=$(printf '%*s' "$filled" '' | sed 's/ /▓/g')$(printf '%*s' "$((10 - filled))" '' | sed 's/ /░/g')
  want="${col}${mark}ctx: ${p}%${R} │ ${col}${mark}5h: ${p}% ${bar} → 2h13${R} │ ${col}${mark}7d: ${p}% ${bar} → 3d${R}"
  payload="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":$p},\"rate_limits\":{\"five_hour\":{\"used_percentage\":$p,\"resets_at\":$IN_2H},\"seven_day\":{\"used_percentage\":$p,\"resets_at\":$IN_3D}}}"
  actual=$(line2_of "$payload")
  if [ "$actual" = "$want" ]; then
    printf '  ok   %s\n' "whole line 2 at $p%"; pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "whole line 2 at $p%"
    printf '       want:   %q\n       actual: %q\n' "$want" "$actual"; fail=$((fail + 1))
  fi
done

check "quota at 95 carries the warning" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":95,\"resets_at\":$IN_2H}}}" \
"plain
⚠ 5h: 95% ▓▓▓▓▓▓▓▓▓▓ → 2h13"

check "quota at 94 carries no warning" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":94,\"resets_at\":$IN_2H}}}" \
"plain
5h: 94% ▓▓▓▓▓▓▓▓▓░ → 2h13"

# The separator and the session name are drawn in the default foreground.
raw1=$(printf '%s' "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"model\":{\"display_name\":\"a-model\"},\"session_name\":\"my session\"}" \
  | STATUSBAR_CONFIG="$ALL_ON" bash "$SCRIPT" | sed -n 1p)
case "$raw1" in
  *"${ESC}[0;90m"*) printf '  FAIL %s\n' "separator and session name avoid the grey 0;90"; fail=$((fail + 1)) ;;
  *) printf '  ok   %s\n' "separator and session name avoid the grey 0;90"; pass=$((pass + 1)) ;;
esac
case "$raw1" in
  *"${ESC}[3mmy session"*) printf '  ok   %s\n' "session name is italic"; pass=$((pass + 1)) ;;
  *) printf '  FAIL %s\n' "session name is italic"; fail=$((fail + 1)) ;;
esac

echo "== context tokens against the gate =="

# The gate is the orchestrator's: its module writes it in the session's measure file, under the
# config dir, and the bar reads it there. Each window size below has its session, whose measure
# file holds the gate the orchestrator computes on that window.
saved_config_dir=${CLAUDE_CONFIG_DIR-}
export CLAUDE_CONFIG_DIR="$WORK/measured"
# measure_file <session id> <gate tokens>
measure_file() {
  mkdir -p "$CLAUDE_CONFIG_DIR/claude-orchestrator/measure"
  printf '{"version":1,"context_tokens":1,"context_window":1,"context_percent":1,"model":"m","updated_at":"t","gate_tokens":%s}\n' "$2" \
    > "$CLAUDE_CONFIG_DIR/claude-orchestrator/measure/$1.json"
}
measure_file w1000000 300000
measure_file w200000 160000

# ctx_payload <session_name> <window size> <input> <cache creation> <cache read> <pct> [<session id>]
# An empty session name leaves the field out of the payload. The session id is w<window size>
# unless given.
ctx_payload() {
  local name=""
  [ -n "$1" ] && name="\"session_name\":\"$1\","
  printf '{%s"session_id":"%s","workspace":{"current_dir":"%s"},"context_window":{"used_percentage":%s,"context_window_size":%s,"current_usage":{"input_tokens":%s,"cache_creation_input_tokens":%s,"cache_read_input_tokens":%s}}}' \
    "$name" "${7:-w$2}" "$EMPTY_DIR" "$6" "$2" "$3" "$4" "$5"
}
CTX_ONLY=$(config_with SHOW_DIRECTORY=0 SHOW_USAGE=0 SHOW_CONTEXT=1 SHOW_CONTEXT_TOKENS=1 \
  SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0)

check "orchestrator session on a 1M window shows the 300k gate" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: build' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/300k"

check "a session named in the former shape, « Orch : build », shows the gate too" "$CTX_ONLY" \
  "$(ctx_payload 'Orch : build' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/300k"

check "and so does a former-shape agent" "$CTX_ONLY" \
  "$(ctx_payload 'Agent : phase 2' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/300k"

check "agent session on a 1M window shows the 300k gate" "$CTX_ONLY" \
  "$(ctx_payload 'Agent: phase 2' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/300k"

check "a Work: session shows the gate, the prefix core writes for a worker" "$CTX_ONLY" \
  "$(ctx_payload 'Work: phase 2' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/300k"

check "audit session shows the gate" "$CTX_ONLY" \
  "$(ctx_payload 'Audit: method' 1000000 1000 0 99000 10)" \
"ctx: 10% · 100k/300k"
check "coordinator session shows the gate" "$CTX_ONLY" \
  "$(ctx_payload 'Coord: machine' 1000000 1000 0 99000 10)" \
"ctx: 10% · 100k/300k"

check "quoted orchestrator name still counts" "$CTX_ONLY" \
  "$(ctx_payload '\"Orch: x\"' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/300k"

check "unnamed session shows the tokens alone" "$CTX_ONLY" \
  "$(ctx_payload '' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k"

check "another session name shows the tokens alone" "$CTX_ONLY" \
  "$(ctx_payload 'my session' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k"

check "200k window: the gate is 80% of the window" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: small' 200000 1000 0 99000 50)" \
"ctx: 50% · 100k/160k"

measure_file tuned 250000
check "the measure file's gate is shown as the orchestrator wrote it" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: tuned' 1000000 1000 0 99000 10 tuned)" \
"ctx: 10% · 100k/250k"
measure_file halved 100000
check "a gate of half a small window is shown as written" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: small' 200000 1000 0 99000 50 halved)" \
"ctx: 50% · 100k/100k"
actual=$(ctx_payload 'Orch: tuned' 1000000 1000 0 99000 10 \
  | ORCHESTRATOR_CONTEXT_GATE_TOKENS=250000 STATUSBAR_CONFIG="$CTX_ONLY" bash "$SCRIPT" | strip_ansi)
if [ "$actual" = "ctx: 10% · 100k/300k" ]; then
  echo "  ok   the variables never move the gate the measure file holds"; pass=$((pass + 1))
else
  echo "  FAIL the variables never move the gate the measure file holds: got « $actual »"; fail=$((fail + 1))
fi
check "an orchestration session with no measure file shows the tokens alone" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: new' 1000000 4000 2603 290000 30 unmeasured)" \
"ctx: 30% · 296k"

check "under 1,000 tokens printed as is" "$CTX_ONLY" \
  "$(ctx_payload '' 200000 400 100 99 1)" \
"ctx: 1% · 599"

check "tokens absent: the segment stays as before" "$CTX_ONLY" \
  "{\"session_name\":\"Orch: x\",\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":30,\"context_window_size\":1000000}}" \
"ctx: 30%"

check "window size absent: tokens alone, no gate" "$CTX_ONLY" \
  "{\"session_name\":\"Orch: x\",\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":30,\"current_usage\":{\"input_tokens\":296000}}}" \
"ctx: 30% · 296k"

check "toggle off restores the plain segment" \
  "$(config_with SHOW_DIRECTORY=0 SHOW_USAGE=0 SHOW_CONTEXT=1 SHOW_CONTEXT_TOKENS=0 SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0)" \
  "$(ctx_payload 'Orch: build' 1000000 4000 2603 290000 30)" \
"ctx: 30%"

check "a non-numeric token field leaves the other segments and no tokens" \
  "$(config_with SHOW_DIRECTORY=0 SHOW_USAGE=0 SHOW_MODEL=1 SHOW_CONTEXT=1 SHOW_CONTEXT_TOKENS=1 \
    SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0)" \
  "{\"model\":{\"display_name\":\"a-model\"},\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":30,\"context_window_size\":1000000,\"current_usage\":{\"input_tokens\":\"abc\"}}}" \
"a-model
ctx: 30%"

check "the warning keeps its mark with the tokens" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: full' 200000 1000 0 169000 85)" \
"⚠ ctx: 85% · 170k/160k"

if [ -n "$saved_config_dir" ]; then export CLAUDE_CONFIG_DIR="$saved_config_dir"; else unset CLAUDE_CONFIG_DIR; fi

# The orchestrator's data root: its state directory's data-root file (core's roots.json names it)
# places the data elsewhere, and the bar reads the measure and the deck there, and keeps the quota on the state directory.
DR_CONFIG="$WORK/dr-config"; DR_DATA="$WORK/dr-data"
mkdir -p "$DR_CONFIG/claude-orchestrator/measure" "$DR_DATA/measure"
printf '{"version":1,"dir":"%s/"}\n' "$DR_DATA" > "$DR_CONFIG/claude-orchestrator/data-root.json"
printf '{"version":1,"context_tokens":1,"context_window":1,"context_percent":1,"model":"m","updated_at":"t","gate_tokens":%s}\n' 300000 > "$DR_DATA/measure/w1000000.json"
printf '{"version":1,"context_tokens":1,"context_window":1,"context_percent":1,"model":"m","updated_at":"t","gate_tokens":%s}\n' 500000 > "$DR_CONFIG/claude-orchestrator/measure/w1000000.json"
CLAUDE_CONFIG_DIR="$DR_CONFIG" check "the gate is read from the measure file under the data root" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: build' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/300k"
printf '{"version":2,"dir":"%s"}\n' "$DR_DATA" > "$DR_CONFIG/claude-orchestrator/data-root.json"
CLAUDE_CONFIG_DIR="$DR_CONFIG" check "a data-root file of another version leaves the measure under the config dir" "$CTX_ONLY" \
  "$(ctx_payload 'Orch: build' 1000000 4000 2603 290000 30)" \
"ctx: 30% · 296k/500k"

echo "== the voie rapide =="

# `fast` in the session's shown file (the orchestrator's module writes it while the voie rapide is on).
FAST_CONFIG="$WORK/fast-config"
mkdir -p "$FAST_CONFIG/claude-orchestrator/store/shown"
printf '{"fast":true}\n' > "$FAST_CONFIG/claude-orchestrator/store/shown/laned"
printf '{"prose":[]}\n' > "$FAST_CONFIG/claude-orchestrator/store/shown/plain"
for lane in $'laned|fastlane\nctx: 10% · 100k' "plain|ctx: 10% · 100k"; do
  actual=$(ctx_payload '' 1000000 1000 0 99000 10 "${lane%%|*}" \
    | CLAUDE_CONFIG_DIR="$FAST_CONFIG" STATUSBAR_CONFIG="$CTX_ONLY" bash "$SCRIPT" | strip_ansi)
  if [ "$actual" = "${lane#*|}" ]; then
    echo "  ok   the shown file of a ${lane%%|*} session gives « ${lane#*|} »"; pass=$((pass + 1))
  else
    echo "  FAIL the shown file of a ${lane%%|*} session: got « $actual »"; fail=$((fail + 1))
  fi
done

echo "== regression: consecutive empty fields =="

# The separator is 0x1F rather than a tab precisely so two empty fields in a
# row cannot shift the ones after them. Here pr, model and session_name are
# all absent: current_dir, read last, must survive.
check "three empty fields in a row do not shift current_dir" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":5},
    \"cost\":{\"total_lines_added\":1,\"total_lines_removed\":0},
    \"rate_limits\":{\"five_hour\":{\"used_percentage\":10,\"resets_at\":$IN_2H}}}" \
"plain
ctx: 5% │ 5h: 10% ▓░░░░░░░░░ → 2h13 │ +1/-0"

echo "== open questions: the deck's round =="

# The orchestrator publishes deck.json under its state directory and rewrites it at least once a
# minute; a coordinator's status line shows the machine's round open count while the file is fresh. A file stamped more
# than three minutes ago (core's deck-reader.json) is a stale one: it still shows its last count,
# marked « ? » and dimmed, urgent ones red, so the operator sees what was open when it froze.
Q_ONLY=$(config_with SHOW_DIRECTORY=1 SHOW_BRANCH=0 SHOW_PR=0 SHOW_MODEL=0 SHOW_SESSION_NAME=0 \
  SHOW_CONTEXT=0 SHOW_USAGE=0 SHOW_LINES_CHANGED=0)
# Only a coordinator shows the machine's total: the cases below run in one. An orchestrator and an
# auditor count their own questions (the next section).
Q_PAYLOAD="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"session_name\":\"Coord: machine\"}"

# deck_at <age in seconds> -> the stamp of a deck written that long ago, as the orchestrator writes it
deck_at() {
  local epoch=$((NOW - $1))
  { date -u -r "$epoch" +%Y-%m-%dT%H:%M:%S.000Z || date -u -d "@$epoch" +%Y-%m-%dT%H:%M:%S.000Z; } 2>/dev/null ||
    { echo "deck_at: no date form formats an epoch" >&2; exit 1; }
}

# deck_state <name> <deck text> -> the state directory holding that deck
deck_state() {
  mkdir -p "$WORK/state-$1"
  printf '%s\n' "$2" > "$WORK/state-$1/deck.json"
  printf '%s' "$WORK/state-$1"
}

# deck_text <open> <urgent> <age> [<version>]
deck_text() {
  printf '{"version":%s,"generated_at":"%s","machine":"m","round":{"open":%s,"urgent":%s,"oldest_since":null}}' \
    "${4:-3}" "$(deck_at "$3")" "$1" "$2"
}

# check_deck <name> <state dir> <expected output>
check_deck() {
  ORCHESTRATOR_STATE_DIR="$2" check "$1" "$Q_ONLY" "$Q_PAYLOAD" "$3"
}

check_deck "no open question shows nothing" "$(deck_state none "$(deck_text 0 0 5)")" "plain"
check_deck "open questions show their count" "$(deck_state open "$(deck_text 3 0 5)")" "plain │ ✋ 3"
check_deck "urgent ones are told apart" "$(deck_state urgent "$(deck_text 3 2 5)")" "plain │ ✋ 3 (2 urgent)"
check_deck "a deck written two minutes ago still counts" "$(deck_state fresh "$(deck_text 1 0 120)")" "plain │ ✋ 1"
check_deck "a deck written four minutes ago is stale: its last count, marked" "$(deck_state stale "$(deck_text 3 0 240)")" "plain │ ✋ 3?"
check_deck "a stale deck keeps its urgent ones apart" "$(deck_state stale_urgent "$(deck_text 3 1 240)")" "plain │ ✋ 3? (1 urgent)"
check_deck "a stale deck with nothing open shows nothing" "$(deck_state stale_none "$(deck_text 0 0 240)")" "plain"

# The machine's total is the coordinator's: a session that does not handle the operator's questions
# shows none, a brand-new one (no name) included, and an orchestrator or an auditor shows its own
# questions, never the deck's.
Q_BUSY=$(deck_state busy "$(deck_text 3 2 5)")
check_named() { # <name> <session name> <expected output>
  ORCHESTRATOR_STATE_DIR="$Q_BUSY" check "$1" "$Q_ONLY" \
    "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"session_name\":\"$2\"}" "$3"
}
check_named "a coordinator session shows the machine's count" "Coord: machine" "plain │ ✋ 3 (2 urgent)"
check_named "a blank before the colon still shows the count" "Coord : machine" "plain │ ✋ 3 (2 urgent)"
check_named "an orchestrator session does not show the machine's count" "Orch: Claude plugins" "plain"
check_named "an auditor session does not show the machine's count" "Audit: method" "plain"
check_named "an agent session shows nothing" "Agent: statusbar" "plain"
check_named "a session of another name shows nothing" "my session" "plain"
check_named "an unnamed (brand-new) session shows nothing" "" "plain"
check_named "a prefix inside a name is no orchestration session" "Review Orch: x" "plain"

# Colours of the deck segment, read raw: the fresh count keeps its colour, the stale one is dimmed
# (red once urgent), the marked « ? » is what tells it from a live count.
deck_raw() {
  printf '%s' "$Q_PAYLOAD" | ORCHESTRATOR_STATE_DIR="$1" STATUSBAR_CONFIG="$Q_ONLY" bash "$SCRIPT"
}
check_colour() {
  local name="$1" state="$2" sequence="$3" token="$4"
  if deck_raw "$state" | grep -qF "$sequence$token"; then
    printf '  ok   %s\n' "$name"; pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "$name"
    printf '       expected %s before %s\n' "$(printf '%s' "$sequence" | od -c | head -1)" "$token"
    printf '       actual:  %s\n' "$(deck_raw "$state" | tr '\n' '⏎')"
    fail=$((fail + 1))
  fi
}
check_colour "a fresh count stays yellow" "$(deck_state fresh_colour "$(deck_text 3 0 5)")" $'\033[0;33m' "✋ 3"
check_colour "a stale count is dimmed" "$(deck_state stale_colour "$(deck_text 3 0 240)")" $'\033[2m' "✋ 3?"
check_colour "a stale urgent count is red" "$(deck_state stale_red "$(deck_text 3 1 240)")" $'\033[0;31m' "✋ 3?"
check_colour "a fresh urgent count is red" "$(deck_state fresh_red "$(deck_text 3 2 5)")" $'\033[0;31m' "✋ 3 (2 urgent)"
check_colour "the coloured count is closed by a reset" "$(deck_state stale_reset "$(deck_text 3 1 240)")" $'\033[0;31m' "✋ 3? (1 urgent)"$'\033[0m'
check_deck "a deck stamped a little ahead, within the bound, still counts as fresh" "$(deck_state ahead "$(deck_text 3 0 -100)")" "plain │ ✋ 3"
check_deck "a deck stamped ten minutes ahead is no live file: nothing" "$(deck_state future "$(deck_text 3 1 -600)")" "plain"
check_deck "no deck file shows nothing" "$WORK/state-missing" "plain"
check_deck "a deck caught mid-write shows nothing" "$(deck_state torn "$(deck_text 3 1 5 | head -c 40)")" "plain"
check_deck "a deck of another version shows nothing" "$(deck_state version "$(deck_text 3 1 5 99)")" "plain"
shapeless='{"version":3,"generated_at":"'"$(deck_at 5)"'","round":{"open":"3"}}'
check_deck "a round without figures shows nothing" "$(deck_state shape "$shapeless")" "plain"
check_deck "a deck without a stamp shows nothing" "$(deck_state unstamped '{"version":3,"round":{"open":3,"urgent":0}}')" "plain"

# The state directory is the config directory's claude-orchestrator unless ORCHESTRATOR_STATE_DIR names one.
mkdir -p "$WORK/qconfig/claude-orchestrator"
deck_text 2 0 5 > "$WORK/qconfig/claude-orchestrator/deck.json"
actual=$(printf '%s' "$Q_PAYLOAD" | env -u ORCHESTRATOR_STATE_DIR CLAUDE_CONFIG_DIR="$WORK/qconfig" STATUSBAR_CONFIG="$Q_ONLY" bash "$SCRIPT" | strip_ansi)
if [ "$actual" = "plain │ ✋ 2" ]; then
  printf '  ok   %s\n' "without ORCHESTRATOR_STATE_DIR the deck is the config directory's"; pass=$((pass + 1))
else
  printf '  FAIL %s (got: %s)\n' "without ORCHESTRATOR_STATE_DIR the deck is the config directory's" "$actual"; fail=$((fail + 1))
fi
DR_STATE="$WORK/dr-state"; mkdir -p "$DR_STATE" "$WORK/dr-deck"
printf '{"version":1,"dir":"%s"}\n' "$WORK/dr-deck" > "$DR_STATE/data-root.json"
deck_text 4 0 5 > "$WORK/dr-deck/deck.json"
deck_text 1 0 5 > "$DR_STATE/deck.json"
check_deck "the deck is read under the data root the state directory places" "$DR_STATE" "plain │ ✋ 4"

# An orchestrator or an auditor counts the questions it asked itself: the round's entries, one file
# each under the state directory's round/. An open question that asks the operator, whose asker is the
# session by name (a successor keeps its predecessor's), else by id; the other sessions' are not its.
round_state() { # <name> -> a state directory with an empty round
  mkdir -p "$WORK/state-$1/round/archive"; printf '%s\n' "$WORK/state-$1"
}
# ask_entry <state> <file> <session name> <session id> <status> [<urgent>] [<kind: omit for ask>]
ask_entry() {
  printf '{"v":2,"id":"%s","status":"%s","urgent":%s,"sender":{"session":"%s","name":"%s","role":"orchestrator"}}\n' \
    "$2" "$5" "${6:-false}" "$4" "$3" > "$1/round/$2.json"
}
relay_entry() { # <state> <file> <from> <session id> <status> <kind> [<urgent>]
  printf '{"id":"%s","from":"%s","session":"%s","status":"%s","kind":"%s","urgent":%s}\n' \
    "$2" "$3" "$4" "$5" "$6" "${7:-false}" > "$1/round/$2.json"
}
OWN=$(round_state own)
ask_entry "$OWN" a1 "Orch: Claude plugins" sess-mine open
ask_entry "$OWN" a2 "Orch: Claude plugins" sess-mine open true
ask_entry "$OWN" a3 "Orch: Claude plugins" sess-old open
ask_entry "$OWN" a4 "Orch: Claude plugins" sess-mine answered
ask_entry "$OWN" a5 "Orch: geo-git-flow" sess-other open true
ask_entry "$OWN" a6 "Orch: geo-git-flow" sess-other open
relay_entry "$OWN" r1 "Orch: Claude plugins" sess-mine open operator
relay_entry "$OWN" r2 "Orch: Claude plugins" sess-mine open done
relay_entry "$OWN" r3 "Orch: geo-git-flow" sess-other open operator true
printf '{"v":2,"id":"torn","status":"open","sender":{"name":"Orch: Cla' > "$OWN/round/torn.json"
# Sorting before every other file, a torn one must not hide the files after it.
printf '{"v":2,"id":"0torn","status":"open","sender":{"name":"Orch: Cla' > "$OWN/round/0torn.json"
printf '{"v":2,"id":"nosender","status":"open","sender":"Orch: Claude plugins"}\n' > "$OWN/round/nosender.json"
printf '{"v":2,"id":"archived","status":"open","urgent":true,"sender":{"session":"sess-mine","name":"Orch: Claude plugins"}}\n' > "$OWN/round/archive/archived.json"
own_named() { # <name> <session name> <session id> <expected output> [<state>]
  ORCHESTRATOR_STATE_DIR="${5:-$OWN}" check "$1" "$Q_ONLY" \
    "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"session_name\":\"$2\",\"session_id\":\"$3\"}" "$4"
}
own_named "an orchestrator counts its own questions, by its name, asked or relayed" "Orch: Claude plugins" sess-mine "plain │ ✋ 4 (1 urgent)"
own_named "another orchestrator counts its own, not the first one's" "Orch: geo-git-flow" sess-other "plain │ ✋ 3 (2 urgent)"
own_named "a successor, under its predecessor's name, counts its predecessor's questions" "Orch: Claude plugins" sess-new "plain │ ✋ 4 (1 urgent)"
own_named "a renamed session still counts the questions its id asked" "Orch: renamed" sess-other "plain │ ✋ 3 (2 urgent)"
own_named "an auditor counts its own questions" "Audit: method" sess-nobody "plain"
own_named "an unnamed session shows nothing, whatever its id asked" "" sess-mine "plain"
own_named "a session with no id counts by its name" "Orch: Claude plugins" "" "plain │ ✋ 4 (1 urgent)"
own_named "a session that asked nothing shows nothing" "Orch: nobody" sess-none "plain"
own_named "a state with no round shows nothing" "Orch: Claude plugins" sess-mine "plain" "$WORK/state-missing"
own_named "an empty round shows nothing" "Orch: Claude plugins" sess-mine "plain" "$(round_state empty)"
OWN_AUDIT=$(round_state audit)
ask_entry "$OWN_AUDIT" a1 "Audit: method" sess-audit open true
own_named "an auditor shows the open question it asked, urgent" "Audit: method" sess-audit "plain │ ✋ 1 (1 urgent)" "$OWN_AUDIT"
own_named "a deck's total is not the orchestrator's count" "Orch: Claude plugins" sess-mine "plain" "$Q_BUSY"
check_colour_own() {
  ORCHESTRATOR_STATE_DIR="$OWN_AUDIT" STATUSBAR_CONFIG="$Q_ONLY" bash "$SCRIPT" \
    <<<"{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"session_name\":\"Audit: method\",\"session_id\":\"sess-audit\"}" | grep -qF $'\033[0;31m✋ 1 (1 urgent)'
}
check_colour_own \
  && { printf '  ok   %s\n' "an own urgent count is red"; pass=$((pass + 1)); } \
  || { printf '  FAIL %s\n' "an own urgent count is red"; fail=$((fail + 1)); }

# The count is yellow, red once one of the questions is urgent.
count_color() {
  ORCHESTRATOR_STATE_DIR="$1" STATUSBAR_CONFIG="$Q_ONLY" bash "$SCRIPT" <<<"$Q_PAYLOAD" | sed -n 1p | sed -n "s/.*│ \(${ESC}\[[0-9;]*m\)✋.*/\1/p"
}
[ "$(count_color "$WORK/state-open")" = "${ESC}[0;33m" ] \
  && { printf '  ok   %s\n' "the count is yellow"; pass=$((pass + 1)); } \
  || { printf '  FAIL %s\n' "the count is yellow"; fail=$((fail + 1)); }
[ "$(count_color "$WORK/state-urgent")" = "${ESC}[0;31m" ] \
  && { printf '  ok   %s\n' "the count is red when one is urgent"; pass=$((pass + 1)); } \
  || { printf '  FAIL %s\n' "the count is red when one is urgent"; fail=$((fail + 1)); }

echo "== settings =="

check "everything off renders nothing" "$(config_with SHOW_DIRECTORY=0 SHOW_BRANCH=0 SHOW_PR=0 \
  SHOW_MODEL=0 SHOW_USAGE=0 SHOW_CONTEXT=0 SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0)" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"model\":{\"display_name\":\"a-model\"},
    \"rate_limits\":{\"five_hour\":{\"used_percentage\":47,\"resets_at\":$IN_2H}}}" \
""

check "bar and reset disabled" "$(config_with SHOW_PROGRESS_BAR=0 SHOW_RESET_TIME=0 \
  SHOW_DIRECTORY=0 SHOW_CONTEXT=0 SHOW_LINES_CHANGED=0)" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},
    \"rate_limits\":{\"five_hour\":{\"used_percentage\":47,\"resets_at\":$IN_2H}}}" \
"5h: 47%"

echo "== git =="

REPO="$WORK/repo"
mkdir -p "$REPO"
git -C "$REPO" init -q -b main 2>/dev/null
git -C "$REPO" config user.email t@t.t; git -C "$REPO" config user.name t
echo one > "$REPO/a.txt"; git -C "$REPO" add a.txt
git -C "$REPO" commit -qm init
check "clean repository" "$(config_with SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 SHOW_CONTEXT=0 \
  SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0)" \
  "{\"workspace\":{\"current_dir\":\"$REPO\"}}" \
"repo │ ⎇ main"

echo two > "$REPO/b.txt"
check "dirty repository marked with *" "$(config_with SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 \
  SHOW_CONTEXT=0 SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0)" \
  "{\"workspace\":{\"current_dir\":\"$REPO\"}}" \
"repo │ ⎇ main*"

check "outside a repository: no git segment" "$(config_with SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 \
  SHOW_CONTEXT=0 SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0)" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}" \
"plain"

echo "== robustness =="

check "empty stdin does not crash" "$ALL_ON" "" \
"Usage: ~"

check "invalid JSON does not crash" "$ALL_ON" "not json at all" \
"Usage: ~"

echo "== the pace of a quota window =="

# A window's length and the reset the host sends give its start; the pace so far gives the end.
# Reset times print as the status line does, so the expectation reads the platform's date.
reset_clock() {
  if [ "$(defaults read -g AppleICUForce24HourTime 2>/dev/null)" = "1" ]; then date -r "$1" +%H:%M 2>/dev/null || date -d "@$1" +%H:%M
  else LC_ALL=C date -r "$1" "+%I:%M %p" 2>/dev/null || LC_ALL=C date -d "@$1" "+%I:%M %p"
  fi
}
H5="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":"
CLOCK_2H=$(reset_clock "$IN_2H")
# 2h13 left: 2h47 of 5h gone. 85 % used at that pace is 153 % at the reset.
check_all_lines "5h over its pace says it runs out before its reset" "$ALL_ON" \
  "${H5}{\"used_percentage\":85,\"resets_at\":$IN_2H}}}" \
"plain
5h: 85% ▓▓▓▓▓▓▓▓▓░ → 2h13
⚠ at this rate the 5h window is exhausted before its reset (at $CLOCK_2H)"
# Under one and a half times the quota at the reset, the line is informative and has no colour. At 2h13m30
# left, 58 % used is 104.5 % at the reset, 83 % is 149.6 % and 84 % is 151.4 %.
check_all_lines "5h a little over its pace says it ends before its reset" "$ALL_ON" \
  "${H5}{\"used_percentage\":58,\"resets_at\":$IN_2H}}}" \
"plain
5h: 58% ▓▓▓▓▓▓░░░░ → 2h13
at this pace the 5h window ends before its reset (at $CLOCK_2H)"
check_all_lines "5h under one and a half times over stays informative" "$ALL_ON" \
  "${H5}{\"used_percentage\":83,\"resets_at\":$IN_2H}}}" \
"plain
5h: 83% ▓▓▓▓▓▓▓▓░░ → 2h13
at this pace the 5h window ends before its reset (at $CLOCK_2H)"
check_all_lines "5h one and a half times over is in red" "$ALL_ON" \
  "${H5}{\"used_percentage\":84,\"resets_at\":$IN_2H}}}" \
"plain
5h: 84% ▓▓▓▓▓▓▓▓░░ → 2h13
⚠ at this rate the 5h window is exhausted before its reset (at $CLOCK_2H)"
# 55 % at 56 % of the window is 99 % at the reset: no line.
check_all_lines "5h within its pace shows no third line" "$ALL_ON" \
  "${H5}{\"used_percentage\":55,\"resets_at\":$IN_2H}}}" \
"plain
5h: 55% ▓▓▓▓▓▓░░░░ → 2h13"
# Under a tenth of the window gone, the pace says nothing: 9 % in the first 20 minutes.
check_all_lines "the first tenth of a window says nothing" "$ALL_ON" \
  "${H5}{\"used_percentage\":9,\"resets_at\":$((NOW + 16830))}}}" \
"plain
5h: 9% ▓░░░░░░░░░ → 4h40"
# Under a quarter of the window gone, a busy start is no alarm: 40 % in the first hour is 200 %.
check_all_lines "the first quarter of a window is never in red" "$ALL_ON" \
  "${H5}{\"used_percentage\":40,\"resets_at\":$((NOW + 14430))}}}" \
"plain
5h: 40% ▓▓▓▓░░░░░░ → 4h00
at this pace the 5h window ends before its reset (at $(reset_clock $((NOW + 14430))))"
# A reset in the past or beyond the window's length is no window.
check_all_lines "a reset already past gives no line" "$ALL_ON" \
  "${H5}{\"used_percentage\":90,\"resets_at\":$((NOW - 60))}}}" \
"plain
5h: 90% ▓▓▓▓▓▓▓▓▓░"
check_all_lines "a reset beyond the window's length gives no line" "$ALL_ON" \
  "${H5}{\"used_percentage\":90,\"resets_at\":$((NOW + 20010))}}}" \
"plain
5h: 90% ▓▓▓▓▓▓▓▓▓░ → 5h33"
# No rate_limits, no line.
check_all_lines "without rate_limits there is no third line" "$ALL_ON" \
  "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}" \
"plain
Usage: ~"
# The 7-day window is named when the 5-hour one is fine: 3d left of 7d, 87 % used = 152 %.
D7="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":10,\"resets_at\":$IN_2H},\"seven_day\":"
check_all_lines "7d over its pace is named with its reset date" "$ALL_ON" \
  "${D7}{\"used_percentage\":87,\"resets_at\":$IN_3D}}}" \
"plain
5h: 10% ▓░░░░░░░░░ → 2h13 │ 7d: 87% ▓▓▓▓▓▓▓▓▓░ → 3d
⚠ at this rate the 7d window is exhausted before its reset (at $(LC_ALL=C date -r "$IN_3D" +%d/%m 2>/dev/null || date -d "@$IN_3D" +%d/%m))"
# The line is red, and the quota setting hides it with the quotas.
RED_LINE=$(printf '%s' "${H5}{\"used_percentage\":85,\"resets_at\":$IN_2H}}}" | STATUSBAR_CONFIG="$ALL_ON" bash "$SCRIPT" | sed -n 3p)
case "$RED_LINE" in
  "${ESC}[0;31m⚠ at this rate"*"${ESC}[0m") printf '  ok   the pace line is red\n'; pass=$((pass + 1)) ;;
  *) printf '  FAIL the pace line is red\n       actual: %q\n' "$RED_LINE"; fail=$((fail + 1)) ;;
esac
MILD_LINE=$(printf '%s' "${H5}{\"used_percentage\":58,\"resets_at\":$IN_2H}}}" | STATUSBAR_CONFIG="$ALL_ON" bash "$SCRIPT" | sed -n 3p)
case "$MILD_LINE" in
  "at this pace"*"(at $CLOCK_2H)") printf '  ok   the mild pace line has no colour\n'; pass=$((pass + 1)) ;;
  *) printf '  FAIL the mild pace line has no colour\n       actual: %q\n' "$MILD_LINE"; fail=$((fail + 1)) ;;
esac
# The 7-day window follows the same rule: 3d left of 7d (4d gone), 58 % is 101.5 %, 85 % is 148.75 %.
check_all_lines "7d a little over its pace says it ends before its reset" "$ALL_ON" \
  "${D7}{\"used_percentage\":58,\"resets_at\":$IN_3D}}}" \
"plain
5h: 10% ▓░░░░░░░░░ → 2h13 │ 7d: 58% ▓▓▓▓▓▓░░░░ → 3d
at this pace the 7d window ends before its reset (at $(LC_ALL=C date -r "$IN_3D" +%d/%m 2>/dev/null || date -d "@$IN_3D" +%d/%m))"
check_all_lines "7d under one and a half times over stays informative" "$ALL_ON" \
  "${D7}{\"used_percentage\":85,\"resets_at\":$IN_3D}}}" \
"plain
5h: 10% ▓░░░░░░░░░ → 2h13 │ 7d: 85% ▓▓▓▓▓▓▓▓▓░ → 3d
at this pace the 7d window ends before its reset (at $(LC_ALL=C date -r "$IN_3D" +%d/%m 2>/dev/null || date -d "@$IN_3D" +%d/%m))"
# A mild 5h line does not hide a red 7d one; a red 5h line stays first.
D7M="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":58,\"resets_at\":$IN_2H},\"seven_day\":"
check_all_lines "a mild 5h line gives way to a red 7d one" "$ALL_ON" \
  "${D7M}{\"used_percentage\":87,\"resets_at\":$IN_3D}}}" \
"plain
5h: 58% ▓▓▓▓▓▓░░░░ → 2h13 │ 7d: 87% ▓▓▓▓▓▓▓▓▓░ → 3d
⚠ at this rate the 7d window is exhausted before its reset (at $(LC_ALL=C date -r "$IN_3D" +%d/%m 2>/dev/null || date -d "@$IN_3D" +%d/%m))"
check_all_lines "a mild 5h line stays before a mild 7d one" "$ALL_ON" \
  "${D7M}{\"used_percentage\":58,\"resets_at\":$IN_3D}}}" \
"plain
5h: 58% ▓▓▓▓▓▓░░░░ → 2h13 │ 7d: 58% ▓▓▓▓▓▓░░░░ → 3d
at this pace the 5h window ends before its reset (at $CLOCK_2H)"
check_all_lines "SHOW_USAGE=0 hides the pace line with the quotas" "$(config_with SHOW_USAGE=0 SHOW_DIRECTORY=1)" \
  "${H5}{\"used_percentage\":85,\"resets_at\":$IN_2H}}}" \
"plain"

echo "== exit status: the host logs a non-zero exit as a warning =="

# The script ends on a line that prints only when a line exists: it must still exit 0.
for exit_case in "no pace line:{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}" \
                 "with the pace line:${H5}{\"used_percentage\":80,\"resets_at\":$IN_2H}}}"; do
  label=${exit_case%%:*}
  payload=${exit_case#*:}
  printf '%s' "$payload" | STATUSBAR_CONFIG="$ALL_ON" bash "$SCRIPT" >/dev/null
  code=$?
  if [ "$code" -eq 0 ]; then
    printf '  ok   the status line exits 0 %s\n' "$label"; pass=$((pass + 1))
  else
    printf '  FAIL the status line exits %s %s\n' "$code" "$label"; fail=$((fail + 1))
  fi
done

echo "== the account's quota is kept =="

# A payload with `rate_limits` writes `<state>/quota/<account>.json` (core's quota.ts); the output is
# the one it would be without, and the exit status is 0.
QK_STATE="$WORK/qk-state"; mkdir -p "$QK_STATE"
QK_CONFIG_ONE="$WORK/qk-config-one"; mkdir -p "$QK_CONFIG_ONE"
QK_CONFIG_TWO="$WORK/qk-config-two"; mkdir -p "$QK_CONFIG_TWO"
QK_ONE=11111111-2222-3333-4444-555555555555
QK_TWO=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
printf '{"numStartups":1,"oauthAccount":{"accountUuid":"%s","emailAddress":"a@b.c"}}' "$QK_ONE" > "$QK_CONFIG_ONE/.claude.json"
printf '{"oauthAccount":{"accountUuid":"%s"}}' "$QK_TWO" > "$QK_CONFIG_TWO/.claude.json"
QK_BOTH="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":47.2,\"resets_at\":$IN_2H},\"seven_day\":{\"used_percentage\":50,\"resets_at\":$IN_3D}}}"
qk_run() { # <payload> <state> <config dir>: the status line's output and exit status
  printf '%s' "$1" | ORCHESTRATOR_STATE_DIR="$2" CLAUDE_CONFIG_DIR="$3" STATUSBAR_CONFIG="$ALL_ON" bash "$SCRIPT"
}
qk_check() { # <name> <expected> <actual>
  if [ "$2" = "$3" ]; then printf '  ok   %s\n' "$1"; pass=$((pass + 1))
  else printf '  FAIL %s\n       expected: %s\n       actual:   %s\n' "$1" "$2" "$3"; fail=$((fail + 1)); fi
}

with_state=$(qk_run "$QK_BOTH" "$QK_STATE" "$QK_CONFIG_ONE"; echo "exit $?")
without_state=$(qk_run "$QK_BOTH" "$WORK/qk-absent" "$QK_CONFIG_ONE"; echo "exit $?")
qk_check "keeping the quota changes neither the output nor the exit status" "$without_state" "$with_state"
QK_FILE="$QK_STATE/quota/$QK_ONE.json"
qk_check "the quota file holds the account, the configuration and both windows" \
  "1 $QK_ONE $QK_CONFIG_ONE 47.2 $IN_2H 50 $IN_3D" \
  "$(jq -r '"\(.version) \(.account) \(.config) \(.five_hour.used_percentage) \(.five_hour.resets_at) \(.seven_day.used_percentage) \(.seven_day.resets_at)"' "$QK_FILE" 2>&1)"
qk_check "its time is ISO UTC" "yes" "$(jq -r 'if (.at | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$")) then "yes" else "no" end' "$QK_FILE" 2>&1)"
qk_check "no temporary file is left in the quota directory" "" "$(ls -A "$QK_STATE/quota" | grep '\.tmp-')"
QK_SPLIT="$WORK/qk-split"; mkdir -p "$QK_SPLIT" "$WORK/qk-split-data"
printf '{"version":1,"dir":"%s"}\n' "$WORK/qk-split-data" > "$QK_SPLIT/data-root.json"
qk_run "$QK_BOTH" "$QK_SPLIT" "$QK_CONFIG_ONE" >/dev/null
qk_check "the quota file stays under the state directory, nothing under the data root: it picks a spawn's configuration" "$QK_ONE ok" \
  "$(jq -r '.account' "$QK_SPLIT/quota/$QK_ONE.json" 2>&1) $([ -e "$WORK/qk-split-data/quota" ] && echo planted || echo ok)"

# Unchanged figures write nothing: the file is told apart by a sentinel the second run must leave.
printf 'sentinel\n' > "$QK_FILE"
qk_run "$QK_BOTH" "$QK_STATE" "$QK_CONFIG_ONE" >/dev/null
qk_check "unchanged figures are not written again" "sentinel" "$(cat "$QK_FILE")"
qk_inode() { ls -i "$1" | awk '{print $1}'; }
qk_inode_before=$(qk_inode "$QK_FILE")
qk_run "${QK_BOTH/47.2/48}" "$QK_STATE" "$QK_CONFIG_ONE" >/dev/null
qk_check "a figure that changed is written" "48" "$(jq -r '.five_hour.used_percentage' "$QK_FILE" 2>&1)"
# A rename gives the file a new inode; a write over it keeps the one it had, and a reader could catch it half-written.
qk_check "the file is replaced in one rename, never written over" "changed" \
  "$([ "$(qk_inode "$QK_FILE")" != "$qk_inode_before" ] && echo changed || echo same)"

# An unchanged reading is still renewed once its marker is a refresh old, so a live account never reads stale.
printf 'sentinel\n' > "$QK_FILE"
QK_MARKER="$QK_STATE/quota/.config-${QK_CONFIG_ONE//[!A-Za-z0-9._-]/_}"
read -r qk_account qk_read qk_at qk_fig < "$QK_MARKER"
printf '%s %s %s %s\n' "$qk_account" "$qk_read" "$((qk_at - 400))" "$qk_fig" > "$QK_MARKER"
qk_run "${QK_BOTH/47.2/48}" "$QK_STATE" "$QK_CONFIG_ONE" >/dev/null
qk_check "an unchanged reading is renewed once the marker is 5 minutes old" "$QK_ONE" "$(jq -r '.account' "$QK_FILE" 2>&1)"

# The account is read from the host's file once per refresh, not at each render: a change of account
# in it is not seen while the marker's reading is fresh, and is seen once that reading is old, even
# while the figures keep changing.
printf '{"oauthAccount":{"accountUuid":"%s"}}' "$QK_TWO" > "$QK_CONFIG_ONE/.claude.json"
qk_run "${QK_BOTH/47.2/49}" "$QK_STATE" "$QK_CONFIG_ONE" >/dev/null
qk_check "the account of a fresh marker is not read again at each render" "$QK_ONE 49" \
  "$(jq -r '"\(.account) \(.five_hour.used_percentage)"' "$QK_FILE" 2>&1)"
read -r qk_account qk_read qk_at qk_fig < "$QK_MARKER"
printf '%s %s %s %s\n' "$qk_account" "$((qk_read - 400))" "$qk_at" "$qk_fig" > "$QK_MARKER"
qk_run "${QK_BOTH/47.2/50}" "$QK_STATE" "$QK_CONFIG_ONE" >/dev/null
qk_check "a changed figure does not keep an old account: it is read again once its reading is old" "50" \
  "$(jq -r '.five_hour.used_percentage' "$QK_STATE/quota/$QK_TWO.json" 2>&1)"
printf '{"oauthAccount":{"accountUuid":"%s"}}' "$QK_ONE" > "$QK_CONFIG_ONE/.claude.json"
rm -f "$QK_STATE/quota/$QK_TWO.json" "$QK_MARKER"
qk_run "${QK_BOTH/47.2/48}" "$QK_STATE" "$QK_CONFIG_ONE" >/dev/null

# Each configuration keeps its own account's file.
qk_run "${QK_BOTH/47.2/12}" "$QK_STATE" "$QK_CONFIG_TWO" >/dev/null
qk_check "another configuration writes its own account's file" "12 $QK_CONFIG_TWO" \
  "$(jq -r '"\(.five_hour.used_percentage) \(.config)"' "$QK_STATE/quota/$QK_TWO.json" 2>&1)"
qk_check "and leaves the first one's alone" "48" "$(jq -r '.five_hour.used_percentage' "$QK_FILE" 2>&1)"

# The quota is kept whatever the operator shows: with the usage, or the seven-day figures, hidden,
# the file holds both windows and the line drawn is the one it would be without the file.
for qk_hidden in SHOW_USAGE=0 SHOW_SEVEN_DAY=0; do
  qk_off=$(config_with SHOW_DIRECTORY=1 SHOW_USAGE=1 SHOW_SEVEN_DAY=1 "$qk_hidden")
  qk_dir="$WORK/qk-state-$qk_hidden"; mkdir -p "$qk_dir"
  qk_with=$(printf '%s' "$QK_BOTH" | ORCHESTRATOR_STATE_DIR="$qk_dir" CLAUDE_CONFIG_DIR="$QK_CONFIG_ONE" STATUSBAR_CONFIG="$qk_off" bash "$SCRIPT"; echo "exit $?")
  qk_without=$(printf '%s' "$QK_BOTH" | ORCHESTRATOR_STATE_DIR="$WORK/qk-absent" CLAUDE_CONFIG_DIR="$QK_CONFIG_ONE" STATUSBAR_CONFIG="$qk_off" bash "$SCRIPT"; echo "exit $?")
  qk_check "with $qk_hidden the quota is kept, both windows" "47.2 50" \
    "$(jq -r '"\(.five_hour.used_percentage) \(.seven_day.used_percentage)"' "$qk_dir/quota/$QK_ONE.json" 2>&1)"
  qk_check "with $qk_hidden the output is the same with and without the file" "$qk_without" "$qk_with"
done

# With no CLAUDE_CONFIG_DIR the host keeps the account in ~/.claude.json, and the configuration is ~/.claude.
QK_HOME="$WORK/qk-home"; mkdir -p "$QK_HOME/.claude" "$WORK/qk-state-h"
printf '{"oauthAccount":{"accountUuid":"%s"}}' "$QK_ONE" > "$QK_HOME/.claude.json"
printf '{"oauthAccount":{"accountUuid":"%s"}}' "$QK_TWO" > "$QK_HOME/.claude/.claude.json"
printf '%s' "$QK_BOTH" | env -u CLAUDE_CONFIG_DIR HOME="$QK_HOME" ORCHESTRATOR_STATE_DIR="$WORK/qk-state-h" STATUSBAR_CONFIG="$ALL_ON" bash "$SCRIPT" >/dev/null
qk_check "with no CLAUDE_CONFIG_DIR the account is ~/.claude.json's, the configuration ~/.claude" "$QK_ONE $QK_HOME/.claude" \
  "$(jq -r '"\(.account) \(.config)"' "$WORK/qk-state-h/quota/$QK_ONE.json" 2>&1)"

# A window with a figure missing, or already reset, is left out; with none, nothing is written.
QK_STATE_R="$WORK/qk-state-r"; mkdir -p "$QK_STATE_R"
qk_run "{\"rate_limits\":{\"five_hour\":{\"used_percentage\":99,\"resets_at\":$((NOW - 60))},\"seven_day\":{\"used_percentage\":9,\"resets_at\":$IN_3D}}}" "$QK_STATE_R" "$QK_CONFIG_ONE" >/dev/null
qk_check "a window already reset is not kept" "9 false" \
  "$(jq -r '"\(.seven_day.used_percentage) \(has("five_hour"))"' "$QK_STATE_R/quota/$QK_ONE.json" 2>&1)"

QK_STATE_B="$WORK/qk-state-b"; mkdir -p "$QK_STATE_B"
qk_run "{\"rate_limits\":{\"five_hour\":{\"used_percentage\":30,\"resets_at\":$IN_2H},\"seven_day\":{\"used_percentage\":9}}}" "$QK_STATE_B" "$QK_CONFIG_ONE" >/dev/null
qk_check "a window without its reset is not kept" "30 false" \
  "$(jq -r '"\(.five_hour.used_percentage) \(has("seven_day"))"' "$QK_STATE_B/quota/$QK_ONE.json" 2>&1)"
QK_STATE_C="$WORK/qk-state-c"; mkdir -p "$QK_STATE_C"
qk_run "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}" "$QK_STATE_C" "$QK_CONFIG_ONE" >/dev/null
qk_run '{"rate_limits":{"five_hour":{"used_percentage":"high","resets_at":1}}}' "$QK_STATE_C" "$QK_CONFIG_ONE" >/dev/null
qk_check "a payload with no quota, or no usable one, writes nothing" "" "$(ls -A "$QK_STATE_C")"

# Nothing is written without the orchestrator's state directory, nor without an account to name the file.
qk_check "no state directory is created" "no" "$([ -e "$WORK/qk-absent" ] && echo yes || echo no)"
QK_STATE_D="$WORK/qk-state-d"; mkdir -p "$QK_STATE_D" "$WORK/qk-config-none"
qk_check "an unreadable account is no file, and the line still draws" "plain|" \
  "$(qk_run "$QK_BOTH" "$QK_STATE_D" "$WORK/qk-config-none" | strip_ansi | sed -n 1p)|$(ls -A "$QK_STATE_D")"
printf '{"oauthAccount":{"accountUuid":"../../x"}}' > "$WORK/qk-config-none/.claude.json"
qk_run "$QK_BOTH" "$QK_STATE_D" "$WORK/qk-config-none" >/dev/null
qk_check "an account that is no file name is never written" "" "$(ls -A "$QK_STATE_D")"

# With no ORCHESTRATOR_STATE_DIR the state is the configuration directory's claude-orchestrator.
mkdir -p "$QK_CONFIG_TWO/claude-orchestrator"
printf '%s' "${QK_BOTH/47.2/21}" | env -u ORCHESTRATOR_STATE_DIR CLAUDE_CONFIG_DIR="$QK_CONFIG_TWO" STATUSBAR_CONFIG="$ALL_ON" bash "$SCRIPT" >/dev/null
qk_check "without ORCHESTRATOR_STATE_DIR the quota lies in the configuration directory's state" "21" \
  "$(jq -r '.five_hour.used_percentage' "$QK_CONFIG_TWO/claude-orchestrator/quota/$QK_TWO.json" 2>&1)"

echo "== the machine and the plan =="

# The name line of a named session, with only the machine and the plan drawn; the plan is read from the
# config directory's own file, so each case names its own.
MP_ONLY=$(config_with SHOW_DIRECTORY=0 SHOW_BRANCH=0 SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 SHOW_CONTEXT=0 \
  SHOW_LINES_CHANGED=0 SHOW_SESSION_NAME=1 SHOW_MACHINE=1 SHOW_PLAN=1)
MP_MACHINE=fixture-host
mp_line() { # <settings file> <config directory> [payload]: line 1, ANSI stripped
  local payload=${3-}
  [ -n "$payload" ] || payload="{\"session_name\":\"Orch: build\",\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}"
  printf '%s' "$payload" | CLAUDE_CONFIG_DIR="$2" STATUSBAR_CONFIG="$1" bash "$SCRIPT" | strip_ansi | sed -n 1p
}
mp_home() { # <name> <.claude.json content>: a configuration directory holding that file
  local dir="$WORK/mp-$1"; mkdir -p "$dir"; printf '%s' "$2" > "$dir/.claude.json"; printf '%s' "$dir"
}
MP_ULTRA=$(mp_home ultra '{"oauthAccount":{"planDisplayName":"Ultra","organizationType":"claude_max"}}')
MP_PRO=$(mp_home pro '{"oauthAccount":{"organizationType":"claude_pro"}}')
MP_MAX=$(mp_home max '{"oauthAccount":{"organizationType":"claude_max"}}')
MP_BLANK=$(mp_home blank '{"oauthAccount":{"planDisplayName":"","organizationType":"claude_max"}}')
MP_OTHER=$(mp_home other '{"oauthAccount":{"organizationType":"team"}}')
MP_UNSAFE=$(mp_home unsafe '{"oauthAccount":{"planDisplayName":"Ul<tra>"}}')
MP_ABSENT="$WORK/mp-absent"; mkdir -p "$MP_ABSENT"

mp_check() { # <name> <expected> <actual>
  if [ "$2" = "$3" ]; then printf '  ok   %s\n' "$1"; pass=$((pass + 1))
  else printf '  FAIL %s\n       expected: %s\n       actual:   %s\n' "$1" "$2" "$3"; fail=$((fail + 1)); fi
}

mp_check "the machine follows the session name, the plan of planDisplayName after it" \
  "Orch: build │ $MP_MACHINE │ Ultra" "$(mp_line "$MP_ONLY" "$MP_ULTRA")"
mp_check "a plan with no planDisplayName: claude_pro is Pro" "Orch: build │ $MP_MACHINE │ Pro" "$(mp_line "$MP_ONLY" "$MP_PRO")"
mp_check "a plan with no planDisplayName: claude_max is Max" "Orch: build │ $MP_MACHINE │ Max" "$(mp_line "$MP_ONLY" "$MP_MAX")"
mp_check "an empty planDisplayName falls back to the organization type" "Orch: build │ $MP_MACHINE │ Max" \
  "$(mp_line "$MP_ONLY" "$MP_BLANK")"
mp_check "an unknown organization type shows no plan" "Orch: build │ $MP_MACHINE" "$(mp_line "$MP_ONLY" "$MP_OTHER")"
mp_check "a missing file shows no plan" "Orch: build │ $MP_MACHINE" "$(mp_line "$MP_ONLY" "$MP_ABSENT")"
mp_check "a planDisplayName with characters outside a plain name shows no plan" "Orch: build │ $MP_MACHINE" \
  "$(mp_line "$MP_ONLY" "$MP_UNSAFE")"
MP_NOPLAN=$(config_with SHOW_DIRECTORY=0 SHOW_BRANCH=0 SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 SHOW_CONTEXT=0 \
  SHOW_LINES_CHANGED=0 SHOW_SESSION_NAME=1 SHOW_MACHINE=1 SHOW_PLAN=0)
mp_check "SHOW_PLAN=0 hides the plan alone" "Orch: build │ $MP_MACHINE" "$(mp_line "$MP_NOPLAN" "$MP_ULTRA")"
MP_NOMACHINE=$(config_with SHOW_DIRECTORY=0 SHOW_BRANCH=0 SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 SHOW_CONTEXT=0 \
  SHOW_LINES_CHANGED=0 SHOW_SESSION_NAME=1 SHOW_MACHINE=0 SHOW_PLAN=1)
mp_check "SHOW_MACHINE=0 hides the machine alone" "Orch: build │ Ultra" "$(mp_line "$MP_NOMACHINE" "$MP_ULTRA")"
MP_HIDDEN_NAME=$(config_with SHOW_DIRECTORY=0 SHOW_BRANCH=0 SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 SHOW_CONTEXT=0 \
  SHOW_LINES_CHANGED=0 SHOW_SESSION_NAME=0 SHOW_MACHINE=1 SHOW_PLAN=1)
mp_check "a hidden session name takes the machine and the plan with it" "" "$(mp_line "$MP_HIDDEN_NAME" "$MP_ULTRA")"
mp_check "an unnamed session shows neither" "" \
  "$(mp_line "$MP_ONLY" "$MP_ULTRA" "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}")"

# The plan is kept in its own marker, `.plan-<directory>`, beside the quota's: « <read-at> <plan> ».
# A fresh marker answers each render without reading the file; an old or future one is read again.
MP_STATE="$WORK/mp-state"; mkdir -p "$MP_STATE"
MP_CFG="$WORK/mp-cfg"; mkdir -p "$MP_CFG"
printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$MP_CFG/.claude.json"
MP_MARK="$MP_STATE/quota/.plan-${MP_CFG//[!A-Za-z0-9._-]/_}"
mp_state_line() { # <payload-less render against the state directory>
  printf '%s' "{\"session_name\":\"Orch: build\",\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}" \
    | ORCHESTRATOR_STATE_DIR="$MP_STATE" CLAUDE_CONFIG_DIR="$MP_CFG" STATUSBAR_CONFIG="$MP_ONLY" bash "$SCRIPT" | strip_ansi | sed -n 1p
}
mp_check "the first render names the plan" "Orch: build │ $MP_MACHINE │ Ultra" "$(mp_state_line)"
mp_check "the plan marker holds the read time and the plan" "Ultra" "$(awk '{print $2}' "$MP_MARK" 2>&1)"
mp_check "no quota marker is written by the plan" "" "$(ls -A "$MP_STATE/quota" | grep -v '^\.plan-' | tr '\n' ' ')"
printf '{"oauthAccount":{"organizationType":"claude_pro"}}' > "$MP_CFG/.claude.json"
mp_check "a fresh plan marker is not read again at each render" "Orch: build │ $MP_MACHINE │ Ultra" "$(mp_state_line)"
printf '%s Ultra\n' "$((NOW - 400))" > "$MP_MARK"
mp_check "a plan marker a refresh old is read again" "Orch: build │ $MP_MACHINE │ Pro" "$(mp_state_line)"
mp_check "and rewritten with the new plan" "Pro" "$(awk '{print $2}' "$MP_MARK" 2>&1)"
printf '%s Max\n' "$((NOW + 3600))" > "$MP_MARK"
mp_check "a plan marker dated in the future is read again" "Orch: build │ $MP_MACHINE │ Pro" "$(mp_state_line)"
rm -f "$MP_MARK"
mp_check "a missing plan marker is read and written" "Orch: build │ $MP_MACHINE │ Pro" "$(mp_state_line)"
mp_check "the plan marker is written in the quota directory" "Pro" "$(awk '{print $2}' "$MP_MARK" 2>&1)"
qk_check_none=""
mp_nostate=$(printf '%s' "{\"session_name\":\"Orch: build\",\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}" \
  | ORCHESTRATOR_STATE_DIR="$WORK/mp-no-state" CLAUDE_CONFIG_DIR="$MP_CFG" STATUSBAR_CONFIG="$MP_ONLY" bash "$SCRIPT" | strip_ansi | sed -n 1p)
mp_check "with no orchestrator state the file is read at each render, and no state is created" \
  "Orch: build │ $MP_MACHINE │ Pro|no" "$mp_nostate|$([ -e "$WORK/mp-no-state" ] && echo yes || echo no)"

# With no CLAUDE_CONFIG_DIR the session's file is the home's ~/.claude.json; the decoy beside it is not read.
DP_HOME="$WORK/dp-home"; mkdir -p "$DP_HOME/.claude"
printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$DP_HOME/.claude.json"
printf '{"oauthAccount":{"planDisplayName":"Pro"}}' > "$DP_HOME/.claude/.claude.json"
MP_PAYLOAD="{\"session_name\":\"Orch: build\",\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}"
DP_LINE=$(printf '%s' "$MP_PAYLOAD" | env -u CLAUDE_CONFIG_DIR HOME="$DP_HOME" STATUSBAR_CONFIG="$MP_ONLY" bash "$SCRIPT" | strip_ansi | sed -n 1p)
mp_check "with no CLAUDE_CONFIG_DIR the plan is read from the home's .claude.json" "Orch: build │ $MP_MACHINE │ Ultra - Compte 1" "$DP_LINE"

# The two switches are on by default in the script: a settings file that names neither shows both.
MP_BARE=$(config_with SHOW_DIRECTORY=0 SHOW_BRANCH=0 SHOW_PR=0 SHOW_MODEL=0 SHOW_USAGE=0 SHOW_CONTEXT=0 \
  SHOW_LINES_CHANGED=0 SHOW_SESSION_NAME=1)
BARE_LINE=$(printf '%s' "$MP_PAYLOAD" | env -u SHOW_MACHINE -u SHOW_PLAN CLAUDE_CONFIG_DIR="$MP_ULTRA" STATUSBAR_CONFIG="$MP_BARE" bash "$SCRIPT" | strip_ansi | sed -n 1p)
mp_check "a settings file naming neither switch shows the machine and the plan" "Orch: build │ $MP_MACHINE │ Ultra" "$BARE_LINE"

# An account with no plan keeps its marker with the read time alone: a fresh one is not read again.
EP_STATE="$WORK/ep-state"; mkdir -p "$EP_STATE"
EP_CFG="$WORK/ep-cfg"; mkdir -p "$EP_CFG"
printf '{"oauthAccount":{"organizationType":"team"}}' > "$EP_CFG/.claude.json"
ep_line() {
  printf '%s' "{\"session_name\":\"Orch: build\",\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"}}" \
    | ORCHESTRATOR_STATE_DIR="$EP_STATE" CLAUDE_CONFIG_DIR="$EP_CFG" STATUSBAR_CONFIG="$MP_ONLY" bash "$SCRIPT" | strip_ansi | sed -n 1p
}
mp_check "an account with no plan draws no plan" "Orch: build │ $MP_MACHINE" "$(ep_line)"
printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$EP_CFG/.claude.json"
mp_check "a fresh marker holding no plan is not read again at each render" "Orch: build │ $MP_MACHINE" "$(ep_line)"

# « <plan> - Compte <n> »: 1 for the home's .claude, 2 for the home's .claude-bis, the plan alone elsewhere.
AC_HOME="$WORK/ac-home"; mkdir -p "$AC_HOME/.claude" "$AC_HOME/.claude-bis"
printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$AC_HOME/.claude.json"
printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$AC_HOME/.claude/.claude.json"
printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$AC_HOME/.claude-bis/.claude.json"
ac_line() { # <CLAUDE_CONFIG_DIR, "" leaves it unset>: line 1 of a session of the fixture home
  local -a vars=(-u CLAUDE_CONFIG_DIR HOME="$AC_HOME" STATUSBAR_CONFIG="$MP_ONLY")
  [ -n "$1" ] && vars=(HOME="$AC_HOME" CLAUDE_CONFIG_DIR="$1" STATUSBAR_CONFIG="$MP_ONLY")
  printf '%s' "$MP_PAYLOAD" | env "${vars[@]}" bash "$SCRIPT" | strip_ansi | sed -n 1p
}
mp_check "account 1: a session with no CLAUDE_CONFIG_DIR" "Orch: build │ $MP_MACHINE │ Ultra - Compte 1" "$(ac_line "")"
mp_check "account 1: a session whose CLAUDE_CONFIG_DIR is the home's .claude" "Orch: build │ $MP_MACHINE │ Ultra - Compte 1" \
  "$(ac_line "$AC_HOME/.claude")"
mp_check "account 2: a session on the home's .claude-bis" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" \
  "$(ac_line "$AC_HOME/.claude-bis")"
mp_check "account 2: a trailing slash on the directory changes nothing" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" \
  "$(ac_line "$AC_HOME/.claude-bis/")"
# A third configuration directory, and one that only shares an account's name outside the home.
for ac_dir in "$AC_HOME/.claude-perso" "$WORK/ac-elsewhere/.claude"; do
  mkdir -p "$ac_dir"; printf '{"oauthAccount":{"planDisplayName":"Ultra"}}' > "$ac_dir/.claude.json"
done
mp_check "a third configuration directory shows the plan alone" "Orch: build │ $MP_MACHINE │ Ultra" \
  "$(ac_line "$AC_HOME/.claude-perso")"
mp_check "a .claude outside the home is no account" "Orch: build │ $MP_MACHINE │ Ultra" \
  "$(ac_line "$WORK/ac-elsewhere/.claude")"
printf '{"oauthAccount":{"organizationType":"claude_max"}}' > "$AC_HOME/.claude-bis/.claude.json"
mp_check "another plan takes the same form" "Orch: build │ $MP_MACHINE │ Max - Compte 2" "$(ac_line "$AC_HOME/.claude-bis")"
printf '{"oauthAccount":{"organizationType":"team"}}' > "$AC_HOME/.claude-bis/.claude.json"
mp_check "an account with no plan draws no bare number" "Orch: build │ $MP_MACHINE" "$(ac_line "$AC_HOME/.claude-bis")"

# The number is the directory's, as in the supervision pane; the two signed in to one account are said mixed up
# (2026-12-28: a session on .claude-bis read « Compte 1 », .claude being signed in to the second account).
# The account is `oauthAccount.accountUuid` of each directory's own file (the home's `.claude.json` for
# the first), kept in `.account-<directory>` beside the quota's markers.
as_home() { # <name> <account of the first directory> <account of the second>: a fixture home, "" writes no account
  local home="$WORK/as-$1" one='{"oauthAccount":{"planDisplayName":"Ultra"}}' two='{"oauthAccount":{"planDisplayName":"Ultra"}}'
  mkdir -p "$home/.claude" "$home/.claude-bis" "$home/state"
  [ -n "$2" ] && one="{\"oauthAccount\":{\"planDisplayName\":\"Ultra\",\"accountUuid\":\"$2\"}}"
  [ -n "$3" ] && two="{\"oauthAccount\":{\"planDisplayName\":\"Ultra\",\"accountUuid\":\"$3\"}}"
  printf '%s' "$one" > "$home/.claude.json"
  printf '{"oauthAccount":{"planDisplayName":"Ultra","accountUuid":"account-decoy"}}' > "$home/.claude/.claude.json"
  printf '%s' "$two" > "$home/.claude-bis/.claude.json"
  printf '%s' "$home"
}
as_line() { # <fixture home> [state directory]: line 1 of a session on its .claude-bis
  printf '%s' "$MP_PAYLOAD" | env HOME="$1" CLAUDE_CONFIG_DIR="$1/.claude-bis" ORCHESTRATOR_STATE_DIR="${2:-$1/state}" \
    STATUSBAR_CONFIG="$MP_ONLY" bash "$SCRIPT" | strip_ansi | sed -n 1p
}
AS_SAME=$(as_home same account-one account-one)
mp_check "the second directory signed in to the first's account stays account 2, the mix-up said" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2 ⚠ même connexion que le 1" "$(as_line "$AS_SAME")"
mp_check "each directory's account is kept in a marker of its own" "account-one account-one" \
  "$(awk '{print $2}' "$AS_SAME/state/quota/.account-${AS_SAME//[!A-Za-z0-9._-]/_}_.claude-bis" "$AS_SAME/state/quota/.account-${AS_SAME//[!A-Za-z0-9._-]/_}_.claude" 2>&1 | tr '\n' ' ' | sed 's/ $//')"
printf '{"oauthAccount":{"planDisplayName":"Ultra","accountUuid":"account-two"}}' > "$AS_SAME/.claude-bis/.claude.json"
mp_check "a fresh account marker is not read again at each render" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2 ⚠ même connexion que le 1" "$(as_line "$AS_SAME")"
printf '%s account-one\n' "$((NOW - 400))" > "$AS_SAME/state/quota/.account-${AS_SAME//[!A-Za-z0-9._-]/_}_.claude-bis"
mp_check "an account marker a refresh old is read again: signed in to its own account, the directory is mixed up no more" \
  "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" "$(as_line "$AS_SAME")"
mp_check "two directories on two accounts: the second is account 2" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" \
  "$(as_line "$(as_home two account-one account-two)")"
mp_check "the first directory's account is the home's .claude.json, not the file inside it" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" \
  "$(as_line "$(as_home decoy account-one account-decoy)")"
mp_check "an account that cannot be read in the second directory leaves it account 2" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" \
  "$(as_line "$(as_home unread-two account-one "")")"
mp_check "an account that cannot be read in the first directory leaves the second account 2" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" \
  "$(as_line "$(as_home unread-one "" account-one)")"
mp_check "neither account read is no match" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" "$(as_line "$(as_home unread-both "" "")")"
mp_check "an account that is no plain identifier is no match" "Orch: build │ $MP_MACHINE │ Ultra - Compte 2" \
  "$(as_line "$(as_home unsafe "../x y" "../x y")")"
AS_BARE=$(as_home bare account-one account-one)
mp_check "with no orchestrator state no account is read, the directory names it, and no state is created" \
  "Orch: build │ $MP_MACHINE │ Ultra - Compte 2|no" "$(as_line "$AS_BARE" "$WORK/as-no-state")|$([ -e "$WORK/as-no-state" ] && echo yes || echo no)"
mp_check "the first directory is account 1 whatever its account" "Orch: build │ $MP_MACHINE │ Ultra - Compte 1" \
  "$(printf '%s' "$MP_PAYLOAD" | env -u CLAUDE_CONFIG_DIR HOME="$AS_SAME" ORCHESTRATOR_STATE_DIR="$AS_SAME/state" STATUSBAR_CONFIG="$MP_ONLY" bash "$SCRIPT" | strip_ansi | sed -n 1p)"

AS_MIXED=$(as_home mixed account-one account-one)
mp_check "a session on the first directory says the mix-up too" "Orch: build │ $MP_MACHINE │ Ultra - Compte 1 ⚠ même connexion que le 2" \
  "$(printf '%s' "$MP_PAYLOAD" | env -u CLAUDE_CONFIG_DIR HOME="$AS_MIXED" ORCHESTRATOR_STATE_DIR="$AS_MIXED/state" STATUSBAR_CONFIG="$MP_ONLY" bash "$SCRIPT" | strip_ansi | sed -n 1p)"

echo "== settings are data, dates are portable, git takes no lock =="

# A line of the settings file that is code runs nothing: only KEY=0|1 lines are read.
PWNED="$WORK/pwned"
INJECT=$(config_with 'SHOW_DIRECTORY=0' "touch $PWNED" 'SHOW_USAGE=$(touch '"$PWNED"')' 'SHOW_CONTEXT=1' 'SHOW_MODEL=0' 'SHOW_SESSION_NAME=0' 'SHOW_LINES_CHANGED=0')
printf '%s' "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":26}}" \
  | STATUSBAR_CONFIG="$INJECT" bash "$SCRIPT" >/dev/null
if [ ! -e "$PWNED" ]; then printf '  ok   a settings line that is code is never run\n'; pass=$((pass + 1))
else printf '  FAIL a settings line that is code is never run\n'; fail=$((fail + 1)); fi
# Two settings files under their own names.
printf '%s\n' SHOW_DIRECTORY=0 SHOW_USAGE=yes SHOW_CONTEXT=1 SHOW_MODEL=0 SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0 SHOW_PROGRESS_BAR=0 RESET_COUNTDOWN=1 > "$WORK/malformed.txt"
printf '%s\n' SHOW_DIRECTORY=0 SHOW_USAGE=1 SHOW_CONTEXT=1 SHOW_MODEL=0 SHOW_SESSION_NAME=0 SHOW_LINES_CHANGED=0 SHOW_PROGRESS_BAR=0 RESET_COUNTDOWN=1 > "$WORK/defaulted.txt"
QUOTA="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"context_window\":{\"used_percentage\":26},\"rate_limits\":{\"five_hour\":{\"used_percentage\":8,\"resets_at\":$IN_2H}}}"
check "an unknown or malformed value keeps the default" "$WORK/malformed.txt" "$QUOTA" \
  "$(printf '%s' "$QUOTA" | STATUSBAR_CONFIG="$WORK/defaulted.txt" bash "$SCRIPT" | strip_ansi)"

# A reset shown as a clock time renders on BSD and on GNU date alike.
CLOCK=$(printf '%s' "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":8,\"resets_at\":$IN_2H}}}" \
  | STATUSBAR_CONFIG="$(config_with SHOW_DIRECTORY=0 SHOW_USAGE=1 SHOW_RESET_TIME=1 RESET_COUNTDOWN=0 SHOW_PROGRESS_BAR=0)" bash "$SCRIPT" | strip_ansi)
case "$CLOCK" in
  *[0-9][0-9]:[0-9][0-9]*) printf '  ok   a reset time renders on this platform'"'"'s date\n'; pass=$((pass + 1)) ;;
  *) printf '  FAIL a reset time renders on this platform'"'"'s date\n       actual:   %s\n' "$CLOCK"; fail=$((fail + 1)) ;;
esac

# The status line never takes the index lock an agent's git may need.
if grep -q '^export GIT_OPTIONAL_LOCKS=0$' "$SCRIPT"; then printf '  ok   git runs without optional locks\n'; pass=$((pass + 1))
else printf '  FAIL git runs without optional locks\n'; fail=$((fail + 1)); fi

# The launcher runs this catalogue's install still on disk, not the record's first entry.
LCFG="$WORK/launch"; mkdir -p "$LCFG/plugins" "$LCFG/good/statusline" "$LCFG/other/statusline"
printf '#!/bin/bash\necho good\n' > "$LCFG/good/statusline/statusline.sh"
printf '#!/bin/bash\necho other\n' > "$LCFG/other/statusline/statusline.sh"
printf '{"plugins":{"statusbar@elsewhere":[{"installPath":"%s"}],"statusbar@lounisbou":[{"installPath":"%s"},{"installPath":"%s"}]}}' \
  "$LCFG/other" "$LCFG/gone" "$LCFG/good" > "$LCFG/plugins/installed_plugins.json"
got=$(printf '{}' | CLAUDE_CONFIG_DIR="$LCFG" bash "$HERE/../statusline/launcher.sh")
if [ "$got" = "good" ]; then printf '  ok   the launcher runs this catalogue'"'"'s install that still exists\n'; pass=$((pass + 1))
else printf '  FAIL the launcher runs this catalogue'"'"'s install that still exists\n       actual:   %s\n' "$got"; fail=$((fail + 1)); fi

# The launcher hands the host's payload to the status line it runs. Its own reading of the install
# list must not take that stdin: the install's script reads the payload, not the paths.
PAYLOAD='{"model":{"display_name":"fixture-model"}}'
PLCFG="$WORK/launch-stdin"; mkdir -p "$PLCFG/plugins" "$PLCFG/install/statusline"
printf '#!/bin/bash\ncat\n' > "$PLCFG/install/statusline/statusline.sh"
printf '{"plugins":{"statusbar@lounisbou":[{"installPath":"%s"}]}}' "$PLCFG/install" > "$PLCFG/plugins/installed_plugins.json"
got=$(printf '%s' "$PAYLOAD" | CLAUDE_CONFIG_DIR="$PLCFG" bash "$HERE/../statusline/launcher.sh")
if [ "$got" = "$PAYLOAD" ]; then printf '  ok   the launcher hands the payload to the install'"'"'s status line\n'; pass=$((pass + 1))
else printf '  FAIL the launcher hands the payload to the install'"'"'s status line\n       actual:   %s\n' "$got"; fail=$((fail + 1)); fi

# With no install on disk, the launcher falls back to the status line copied beside it at install time.
FBDIR="$WORK/launch-fallback"; mkdir -p "$FBDIR/empty"
cp "$HERE/../statusline/launcher.sh" "$FBDIR/launcher.sh"
printf '#!/bin/bash\ncat\n' > "$FBDIR/statusline-core.sh"
got=$(printf '%s' "$PAYLOAD" | CLAUDE_CONFIG_DIR="$FBDIR/empty" bash "$FBDIR/launcher.sh")
if [ "$got" = "$PAYLOAD" ]; then printf '  ok   the launcher hands the payload to the fallback status line\n'; pass=$((pass + 1))
else printf '  FAIL the launcher hands the payload to the fallback status line\n       actual:   %s\n' "$got"; fail=$((fail + 1)); fi

echo "== independence: no credentials, no network =="

# The core of the fix: not a trace of the old session-cookie mechanism.
code_only=$(grep -vE '^[[:space:]]*#' "$SCRIPT")
if printf '%s' "$code_only" | grep -qiE 'sessionkey|usage-credentials|/api/organizations|fetch-.*-usage|curl |urllib'; then
  echo "  FAIL the script still references a credential or network mechanism"
  printf '%s' "$code_only" | grep -niE 'sessionkey|usage-credentials|/api/organizations|fetch-.*-usage|curl |urllib' | sed 's/^/       /'
  fail=$((fail + 1))
else
  echo "  ok   no session cookie and no network call anywhere in the code"
  pass=$((pass + 1))
fi

# A pristine HOME stands in for a freshly provisioned machine: the status line
# must render quotas without a single credential file.
FAKE_HOME="$WORK/fresh"; mkdir -p "$FAKE_HOME"
out=$(printf '%s' "{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":47,\"resets_at\":$IN_2H}}}" \
  | env HOME="$FAKE_HOME" STATUSBAR_CONFIG="$FAKE_HOME/absent.txt" bash "$SCRIPT" | strip_ansi)
if [ "$out" = "plain
5h: 47% ▓▓▓▓▓░░░░░ → 2h13" ]; then
  echo "  ok   pristine HOME with no credentials: quotas still render"
  pass=$((pass + 1))
else
  echo "  FAIL pristine HOME: got « $(printf '%s' "$out" | tr '\n' '⏎') »"
  fail=$((fail + 1))
fi

echo "== install / uninstall: a wrapped statusLine survives =="

# A second tool (the context tap) can wrap statusLine.command into
# "<tap script> <previous command>". install.sh and uninstall.sh must not
# clobber that wrapper: only this status bar's own path is theirs to manage.

INSTALL="$HERE/../install.sh"
UNINSTALL="$HERE/../uninstall.sh"

# fresh_config [settings-json] -> path to an isolated CLAUDE_CONFIG_DIR,
# pre-seeded with $1 as settings.json when given.
fresh_config() {
  local dir
  dir=$(mktemp -d "$WORK/cfg.XXXXXX") || { echo "fresh_config: mktemp failed" >&2; exit 1; }
  [ -n "${1:-}" ] && printf '%s' "$1" > "$dir/settings.json"
  printf '%s' "$dir"
}

dest_for() { printf '%s/statusbar/statusline.sh' "$1"; }

RANDOM=7; fresh_config '{"n":1}' > "$WORK/cfg.first.path"
RANDOM=7; fresh_config '{"n":2}' > "$WORK/cfg.second.path"
check_distinct "fresh_config hands out a directory of its own when the random draw repeats" \
  "$(cat "$WORK/cfg.first.path")/settings.json" "$(cat "$WORK/cfg.second.path")/settings.json" '{"n":1}' '{"n":2}'

# check_json <name> <config-dir> <jq filter> <expected>
check_json() {
  local name="$1" dir="$2" filter="$3" expected="$4" actual
  actual=$(jq -r "$filter" "$dir/settings.json" 2>/dev/null)
  if [ "$actual" = "$expected" ]; then
    printf '  ok   %s\n' "$name"; pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "$name"
    printf '       expected: %s\n' "$expected"
    printf '       actual:   %s\n' "$actual"
    fail=$((fail + 1))
  fi
}

echo "-- plugins behind the installed ones --"

# The module records, per session, the deploy directory its plugins were loaded from; the sign shows
# while the `current` link beside it names another commit.
RL_CFG="$WORK/reload-config"; RL_DEPLOYS="$WORK/deploys"; mkdir -p "$RL_CFG/statusbar/loaded"
RL_OLD="$RL_DEPLOYS/$(printf 'a%.0s' {1..40})"; RL_NEW="$RL_DEPLOYS/$(printf 'b%.0s' {1..40})"
mkdir -p "$RL_OLD" "$RL_NEW"; printf '%s\n' "$RL_OLD" > "$RL_CFG/statusbar/loaded/sess-reload"
RL_PAYLOAD="{\"workspace\":{\"current_dir\":\"$EMPTY_DIR\"},\"session_id\":\"sess-reload\"}"
ln -s "$RL_NEW" "$RL_DEPLOYS/current"
# The sign needs the orchestrator's record of an automatic reload that failed to leave what the session runs.
RL_ASKED="$RL_CFG/claude-orchestrator/store/reloads/sessions"; mkdir -p "$RL_ASKED"
printf '%s 2026-01-01T00:00:00Z %s\n' "${RL_NEW##*/}" "${RL_OLD##*/}" > "$RL_ASKED/sess-reload"
CLAUDE_CONFIG_DIR="$RL_CFG" check "a session behind, whose reload is asked and not failed, shows no sign" "$Q_ONLY" "$RL_PAYLOAD" "plain"
printf '%s 2026-01-01T00:00:00Z %s failed\n' "${RL_NEW##*/}" "${RL_OLD##*/}" > "$RL_ASKED/sess-reload"
CLAUDE_CONFIG_DIR="$RL_CFG" check "a session behind the installed plugins is told to reload" \
  "$Q_ONLY" "$RL_PAYLOAD" "plain │ ⟳ /reload-plugins"
rm "$RL_DEPLOYS/current"; ln -s "$RL_OLD" "$RL_DEPLOYS/current"
CLAUDE_CONFIG_DIR="$RL_CFG" check "a session on the installed plugins shows no sign" "$Q_ONLY" "$RL_PAYLOAD" "plain"

echo "-- install --"

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
mkdir -p "$CFG/real"
printf '{"statusLine":{"type":"command","command":"/other/line.sh"},"kept":1}' > "$CFG/real/settings.json"
ln -s real/settings.json "$CFG/settings.json"
out=$(CLAUDE_CONFIG_DIR="$CFG" bash "$INSTALL")
if [ -L "$CFG/settings.json" ] && [ "$(jq -r .statusLine.command "$CFG/real/settings.json")" = "$DEST" ] && [ "$(jq -r .kept "$CFG/real/settings.json")" = "1" ]; then
  printf '  ok   a symlinked settings.json stays a link, its target rewritten\n'; pass=$((pass + 1))
else
  printf '  FAIL a symlinked settings.json stays a link, its target rewritten\n'; fail=$((fail + 1))
fi
if printf '%s' "$out" | grep -qF 'replaced the previous statusLine: /other/line.sh'; then
  printf '  ok   install names the foreign statusLine it replaced, and its backup\n'; pass=$((pass + 1))
else
  printf '  FAIL install names the foreign statusLine it replaced, and its backup\n'; fail=$((fail + 1))
fi
if [ -z "$(find "$CFG" "$CFG/real" -maxdepth 1 -name '.settings.json.*')" ]; then
  printf '  ok   install leaves no temporary file beside settings.json\n'; pass=$((pass + 1))
else
  printf '  FAIL install leaves no temporary file beside settings.json\n'; fail=$((fail + 1))
fi

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
CLAUDE_CONFIG_DIR="$CFG" bash "$INSTALL" >/dev/null
check_json "fresh install writes statusLine" "$CFG" '.statusLine.command' "$DEST"
# Without a refresh interval the host runs the line on events only: an idle session never redraws
# its stale-plugin sign.
check_json "fresh install sets the refresh interval" "$CFG" '.statusLine.refreshInterval' "30"

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
WRAPPED="/opt/tap.sh $DEST"
printf '{"statusLine":{"type":"command","command":"%s","padding":0},"other":true}' \
  "$WRAPPED" > "$CFG/settings.json"
out=$(CLAUDE_CONFIG_DIR="$CFG" bash "$INSTALL")
check_json "install over a wrapped command leaves it unchanged" "$CFG" \
  '.statusLine.command' "$WRAPPED"
check_json "install over a wrapped command keeps the other key" "$CFG" '.other' "true"
check_json "install over a wrapped command adds the refresh interval" "$CFG" '.statusLine.refreshInterval' "30"
if printf '%s' "$out" | grep -qF "$WRAPPED"; then
  printf '  ok   %s\n' "install over a wrapped command reports the current command"
  pass=$((pass + 1))
else
  printf '  FAIL %s\n' "install over a wrapped command reports the current command"
  fail=$((fail + 1))
fi

CFG=$(fresh_config '{"statusLine":{"type":"command","command":"/some/other/statusline.sh","padding":0}}')
DEST=$(dest_for "$CFG")
CLAUDE_CONFIG_DIR="$CFG" bash "$INSTALL" >/dev/null
check_json "install over a foreign command replaces it" "$CFG" '.statusLine.command' "$DEST"
if grep -rq "/some/other/statusline.sh" "$CFG"/backups/*/settings.json.before 2>/dev/null; then
  printf '  ok   %s\n' "install over a foreign command backs it up"
  pass=$((pass + 1))
else
  printf '  FAIL %s\n' "install over a foreign command backs it up"
  fail=$((fail + 1))
fi

CFG=$(fresh_config "")
mkdir -p "$CFG/real"
printf '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/x/usage-key.sh"}]}]},"kept":1}' > "$CFG/real/settings.json"
ln -s real/settings.json "$CFG/settings.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$INSTALL" >/dev/null
if [ -L "$CFG/settings.json" ] && [ "$(jq -r 'has("hooks")' "$CFG/real/settings.json")" = "false" ] && [ "$(jq -r .kept "$CFG/real/settings.json")" = "1" ]; then
  printf '  ok   install removing a legacy hook keeps a symlinked settings.json a link, its target rewritten\n'; pass=$((pass + 1))
else
  printf '  FAIL install removing a legacy hook keeps a symlinked settings.json a link, its target rewritten\n'; fail=$((fail + 1))
fi

echo "-- uninstall --"

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
printf '{"statusLine":{"type":"command","command":"%s","padding":0}}' "$DEST" > "$CFG/settings.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$UNINSTALL" >/dev/null
check_json "uninstall of our own command deletes statusLine" "$CFG" 'has("statusLine")' "false"

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
mkdir -p "$CFG/real"
printf '{"statusLine":{"type":"command","command":"%s","padding":0},"kept":1}' "$DEST" > "$CFG/real/settings.json"
ln -s real/settings.json "$CFG/settings.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$UNINSTALL" >/dev/null
if [ -L "$CFG/settings.json" ] && [ "$(jq -r 'has("statusLine")' "$CFG/real/settings.json")" = "false" ] && [ "$(jq -r .kept "$CFG/real/settings.json")" = "1" ]; then
  printf '  ok   uninstall of our own command keeps a symlinked settings.json a link, its target rewritten\n'; pass=$((pass + 1))
else
  printf '  FAIL uninstall of our own command keeps a symlinked settings.json a link, its target rewritten\n'; fail=$((fail + 1))
fi

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
mkdir -p "$CFG/real"
printf '{"statusLine":{"type":"command","command":"/opt/tap.sh %s","padding":0},"kept":1}' "$DEST" > "$CFG/real/settings.json"
ln -s real/settings.json "$CFG/settings.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$UNINSTALL" >/dev/null
if [ -L "$CFG/settings.json" ] && [ "$(jq -r .statusLine.command "$CFG/real/settings.json")" = "/opt/tap.sh" ] && [ "$(jq -r .kept "$CFG/real/settings.json")" = "1" ]; then
  printf '  ok   uninstall of a wrapped command keeps a symlinked settings.json a link, its target rewritten\n'; pass=$((pass + 1))
else
  printf '  FAIL uninstall of a wrapped command keeps a symlinked settings.json a link, its target rewritten\n'; fail=$((fail + 1))
fi

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
WRAPPED="/opt/tap.sh $DEST"
printf '{"statusLine":{"type":"command","command":"%s","padding":0},"other":true}' \
  "$WRAPPED" > "$CFG/settings.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$UNINSTALL" >/dev/null
check_json "uninstall of a wrapped command keeps the wrapper, drops our path" "$CFG" \
  '.statusLine.command' "/opt/tap.sh"
check_json "uninstall of a wrapped command keeps the other key" "$CFG" '.other' "true"

CFG=$(fresh_config "")
DEST=$(dest_for "$CFG")
DEGENERATE="$DEST $DEST"
printf '{"statusLine":{"type":"command","command":"%s","padding":0}}' "$DEGENERATE" > "$CFG/settings.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$UNINSTALL" >/dev/null
check_json "uninstall leaving nothing runnable leaves statusLine untouched" "$CFG" \
  '.statusLine.command' "$DEGENERATE"

CFG=$(fresh_config '{"statusLine":{"type":"command","command":"/some/other/statusline.sh","padding":0}}')
CLAUDE_CONFIG_DIR="$CFG" bash "$UNINSTALL" >/dev/null
check_json "uninstall of a foreign command leaves statusLine untouched" "$CFG" \
  '.statusLine.command' "/some/other/statusline.sh"

echo "-- \$HOME spelling --"

# settings.json is free text: a wrapper written by hand, or templated, may
# spell our path "$HOME/.claude/statusbar/statusline.sh" instead of
# expanding it. These runs leave CLAUDE_CONFIG_DIR unset and override HOME
# instead, so CONFIG_DIR resolves the default way ($HOME/.claude) and the
# literal "$HOME/…" spelling in the fixture really does name our script.

FAKE_HOME=$(fresh_config "")
mkdir -p "$FAKE_HOME/.claude"
WRAPPED_HOME='/opt/tap.sh $HOME/.claude/statusbar/statusline.sh'
printf '{"statusLine":{"type":"command","command":"%s","padding":0},"other":true}' \
  "$WRAPPED_HOME" > "$FAKE_HOME/.claude/settings.json"
out=$(env HOME="$FAKE_HOME" bash "$INSTALL")
check_json "install over a \$HOME-spelled wrapped command leaves it unchanged" \
  "$FAKE_HOME/.claude" '.statusLine.command' "$WRAPPED_HOME"
check_json "install over a \$HOME-spelled wrapped command keeps the other key" \
  "$FAKE_HOME/.claude" '.other' "true"
if printf '%s' "$out" | grep -qF "$WRAPPED_HOME"; then
  printf '  ok   %s\n' "install over a \$HOME-spelled wrapped command reports the current command"
  pass=$((pass + 1))
else
  printf '  FAIL %s\n' "install over a \$HOME-spelled wrapped command reports the current command"
  fail=$((fail + 1))
fi

FAKE_HOME=$(fresh_config "")
mkdir -p "$FAKE_HOME/.claude"
WRAPPED_HOME='/opt/tap.sh $HOME/.claude/statusbar/statusline.sh'
printf '{"statusLine":{"type":"command","command":"%s","padding":0},"other":true}' \
  "$WRAPPED_HOME" > "$FAKE_HOME/.claude/settings.json"
env HOME="$FAKE_HOME" bash "$UNINSTALL" >/dev/null
check_json "uninstall of a \$HOME-spelled wrapped command keeps the wrapper, drops our path" \
  "$FAKE_HOME/.claude" '.statusLine.command' "/opt/tap.sh"
check_json "uninstall of a \$HOME-spelled wrapped command keeps the other key" \
  "$FAKE_HOME/.claude" '.other' "true"

echo "-- config directory --"

# The status line reads its settings from CLAUDE_CONFIG_DIR, not ~/.claude.
CFG=$(fresh_config "")
printf 'SHOW_MODEL=1\nSHOW_DIRECTORY=0\nSHOW_USAGE=0\nSHOW_CONTEXT=0\nSHOW_LINES_CHANGED=0\nSHOW_SESSION_NAME=0\nSHOW_PR=0\nSHOW_BRANCH=0\n' > "$CFG/statusline-config.txt"
actual=$(printf '{"model":{"display_name":"fixture-model"}}' | env -u STATUSBAR_CONFIG CLAUDE_CONFIG_DIR="$CFG" bash "$SCRIPT" | strip_ansi)
if [ "$actual" = "fixture-model" ]; then
  printf '  ok   %s\n' "settings are read from CLAUDE_CONFIG_DIR"; pass=$((pass + 1))
else
  printf '  FAIL %s (got: %s)\n' "settings are read from CLAUDE_CONFIG_DIR" "$actual"; fail=$((fail + 1))
fi

# The registered entry point runs the active plugin install, not a frozen copy.
CFG=$(fresh_config "")
mkdir -p "$CFG/plugins" "$WORK/active/statusline"
printf '#!/bin/bash\necho active-install\n' > "$WORK/active/statusline/statusline.sh"
printf '{"plugins":{"claude-statusbar@some-market":[{"installPath":"%s"}]}}' "$WORK/active" \
  > "$CFG/plugins/installed_plugins.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$INSTALL" >/dev/null
actual=$(printf '{}' | CLAUDE_CONFIG_DIR="$CFG" bash "$(dest_for "$CFG")")
if [ "$actual" = "active-install" ]; then
  printf '  ok   %s\n' "installed entry point runs the active plugin install"; pass=$((pass + 1))
else
  printf '  FAIL %s (got: %s)\n' "installed entry point runs the active plugin install" "$actual"; fail=$((fail + 1))
fi

# The plugin is named `statusbar` (the host reserves the `claude-` prefix); the entry point
# finds it under that name, and still under the old one until a machine reinstalls.
CFG=$(fresh_config "")
mkdir -p "$CFG/plugins" "$WORK/renamed/statusline"
printf '#!/bin/bash\necho renamed-install\n' > "$WORK/renamed/statusline/statusline.sh"
printf '{"plugins":{"statusbar@some-market":[{"installPath":"%s"}]}}' "$WORK/renamed" \
  > "$CFG/plugins/installed_plugins.json"
CLAUDE_CONFIG_DIR="$CFG" bash "$INSTALL" >/dev/null
actual=$(printf '{}' | CLAUDE_CONFIG_DIR="$CFG" bash "$(dest_for "$CFG")")
if [ "$actual" = "renamed-install" ]; then
  printf '  ok   %s\n' "installed entry point runs the active install under the plugin's new name"; pass=$((pass + 1))
else
  printf '  FAIL %s (got: %s)\n' "installed entry point runs the active install under the plugin's new name" "$actual"; fail=$((fail + 1))
fi

# The manifest's options are exactly the keys the default settings file names.
expected=$(sed 's/=.*//' "$HERE/../statusline/statusline-config.default.txt" | sort)
declared=$(jq -r '.userConfig | keys[]' "$HERE/../.claude-plugin/plugin.json" | sort)
if [ "$declared" = "$expected" ]; then
  printf '  ok   %s\n' "plugin options match the default settings keys"; pass=$((pass + 1))
else
  printf '  FAIL %s\n' "plugin options match the default settings keys"; fail=$((fail + 1))
fi
nonbool=$(jq -r '.userConfig | to_entries[] | select(.value.type != "boolean" or .value.default != true) | .key' "$HERE/../.claude-plugin/plugin.json")
if [ -z "$nonbool" ]; then
  printf '  ok   %s\n' "every plugin option is a boolean that defaults to on"; pass=$((pass + 1))
else
  printf '  FAIL %s (%s)\n' "every plugin option is a boolean that defaults to on" "$nonbool"; fail=$((fail + 1))
fi

# The hooks module's tests (hooks/tests/*.test.ts) run only in the host's kit. Without `claude`
# the check fails: it does not skip.
if command -v claude >/dev/null 2>&1 && claude plugin test "$HERE/.." >/dev/null 2>&1; then
  printf '  ok   %s\n' "the module's tests pass in the host's kit"; pass=$((pass + 1))
else
  printf '  FAIL %s\n' "the module's tests pass in the host's kit (claude plugin test)"; fail=$((fail + 1))
fi

echo "-- isolation --"

# The suite runs without the operator's CLAUDE_CONFIG_DIR, even when one is inherited: a case that
# sets HOME would otherwise write the real settings. The probe runs the suite's own first lines
# with a scratch CLAUDE_CONFIG_DIR inherited; it reports « unset » only if the unset is in place.
PROBE_DIR=$(mktemp -d "$WORK/probe.XXXXXX")
probed=$(env CLAUDE_CONFIG_DIR="$PROBE_DIR" bash "$HERE/run-tests.sh" --probe-config-dir)
if [ "$probed" = "unset" ]; then
  printf '  ok   %s\n' "the suite runs without an inherited CLAUDE_CONFIG_DIR"; pass=$((pass + 1))
else
  printf '  FAIL %s (got: %s)\n' "the suite runs without an inherited CLAUDE_CONFIG_DIR" "$probed"; fail=$((fail + 1))
fi

echo
printf '%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
