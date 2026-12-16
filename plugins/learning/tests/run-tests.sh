#!/bin/bash
# learning's suite: the plugin validates, the scripts' tests pass (the reader and the report over
# scratch journals, the hooks module over a fake host), then the command line end to end: no
# journal, one journal, a file that is not an event, then the distiller's candidates and the
# retrospective's digest and judgment.
#
# Requires bash, node and the claude CLI.
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
SCRIPTS="$HERE/skills/learning/scripts"
TMPDIR="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${TMPDIR%/}/learning-suite-XXXXXX")
trap 'rm -rf "$WORK"' EXIT
fail=0
NODE=(node --experimental-strip-types --no-warnings)

claude plugin validate "$HERE" >/dev/null || { echo "FAIL claude plugin validate"; fail=1; }
"${NODE[@]}" --test "$SCRIPTS"/*.spec.ts || { echo "FAIL the scripts' tests"; fail=1; }

check() { # check <name> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1"; echo "       expected: $2"; echo "       actual:   $3"; fail=1; fi
}
CONFIG="$WORK/config"
mkdir -p "$CONFIG"
health() { "${NODE[@]}" "$SCRIPTS/health.ts" --config "$CONFIG"; }

check "no journal is said in one line" "learning health: no journal found, no plugin writes learning events yet." "$(health)"

mkdir -p "$CONFIG/github/journal"
# The window is 30 days: the base event is one day old, whatever the day the suite runs.
EVENT_AT=$("${NODE[@]}" -e 'console.log(new Date(Date.now() - 864e5).toISOString().slice(0, 19) + "Z")')
EVENT_ID="$(printf '%s' "$EVENT_AT" | tr -d ':-')-0a1b2c3d"
EVENT='{"v":1,"id":"'"$EVENT_ID"'","at":"'"$EVENT_AT"'","kind":"refusal","source":{"plugin":"github","code":"github.ready.missing-review"},"subject":{"repo":null,"pr":null,"head":null},"context":{"role":null,"mode":null,"paths":[],"languages":[],"session":null},"evidence":[],"trust":"computed"}'
printf '%s\n' "$EVENT" > "$CONFIG/github/journal/$EVENT_ID.json"
out=$(health)
check "a journal's refusal is counted by its code" "1" "$(printf '%s\n' "$out" | grep -c 'github.ready.missing-review  *1$')"
check "no file is called unreadable" "0" "$(printf '%s\n' "$out" | grep -c 'of the contract')"

printf '%s\n' '{"v":1,"command":"git push"}' > "$CONFIG/github/journal/foreign.json"
check "a file that is not an event is counted" "1" "$(health | grep -c '1 file in the journals is not an event of the contract')"

OLD_AT=$("${NODE[@]}" -e 'console.log(new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 19) + "Z")')
OLD_ID="$(printf '%s' "$OLD_AT" | tr -d ':-')-0a1b2c3e"
printf '%s\n' "$EVENT" | sed -e "s/$EVENT_ID/$OLD_ID/" -e "s/$EVENT_AT/$OLD_AT/" -e 's/github.ready.missing-review/github.ready.old-guard/' > "$CONFIG/github/journal/$OLD_ID.json"
check "a guard code silent over the window is listed with its days" "1" "$(health | grep -c 'github.ready.old-guard  *github 45 days silent$')"

distil() { "${NODE[@]}" "$SCRIPTS/distil.ts" --config "$CONFIG"; }
check "a cluster under the thresholds is no candidate" "" "$(distil)"
NOW_AT=$("${NODE[@]}" -e 'console.log(new Date(Date.now() - 864e5).toISOString().slice(0, 19) + "Z")')
n=0
for pr in 1 1 2; do
  n=$((n + 1))
  ID="$(printf '%s' "$NOW_AT" | tr -d ':-')-0000000$n"
  printf '%s\n' "$EVENT" | sed -e "s/$EVENT_ID/$ID/" -e "s/$EVENT_AT/$NOW_AT/" -e 's/github.ready.missing-review/github.writing.rule/' -e "s|\"repo\":null,\"pr\":null|\"repo\":\"acme/app\",\"pr\":$pr|" > "$CONFIG/github/journal/$ID.json"
done
check "three events from two pull requests are one candidate" '"refusal:github.writing.rule" ["acme/app#1","acme/app#2"]' "$(distil | "${NODE[@]}" -e 'const c = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(JSON.stringify(c.signature), JSON.stringify(c.prs))')"
"${NODE[@]}" "$SCRIPTS/distil.ts" >/dev/null 2>&1; code=$?
check "the distiller called with no configuration directory exits 2" "2" "$code"

retro() { "${NODE[@]}" "$SCRIPTS/retrospective.ts" "$@" --config "$CONFIG"; }
check "the retrospective's digest names the candidate that waits" "candidate refusal:github.writing.rule" "$(retro digest | sed -n 2p)"
check "under the threshold, no session is started" "learning retrospective: not started, 1 candidates wait and it starts at 3" "$(retro start)"
FIRST="$(printf '%s' "$NOW_AT" | tr -d ':-')-00000001"
JUDGEMENT='{"signature":"refusal:github.writing.rule","cause":{"resolved":true,"first_failure":"the rules are read after the text","counterfactual":"read first, the commit passes","evidence":["'"$FIRST"'"],"alternatives":["the rules changed"],"confidence":"low"},"remedy":{"scope":"project","rung":"lint","target":"acme/app","proof":{"type":"test","path":"tests/writing.test.ts"}}}'
check "a judgment is kept as the candidate's state" "refusal:github.writing.rule: proposed" "$(printf '%s' "$JUDGEMENT" | retro judge)"
check "the state is one file under the plugin's directory" "proposed" "$("${NODE[@]}" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).state)' "$CONFIG/learning/candidates/refusal_github.writing.rule.json")"
check "a judged candidate waits no more" "learning retrospective: 0 of 1 candidates to judge" "$(retro digest)"
printf '%s' '{"signature":"refusal:github.writing.rule","cause":{"resolved":true},"remedy":null}' | retro judge >/dev/null 2>&1; code=$?
check "a judgment of a candidate that does not wait exits 1" "1" "$code"

check "with no escape and no learned guard, the outcomes ask no forge" "learning outcomes: no guard in warn left a would-be refusal, and no learned guard is kept." "$("${NODE[@]}" "$SCRIPTS/outcomes.ts" --config "$CONFIG")"
check "a proposed remedy is no merged one to check" "learning forget: no merged remedy to check." "$("${NODE[@]}" "$SCRIPTS/forget.ts" --config "$CONFIG")"

"${NODE[@]}" "$SCRIPTS/health.ts" >/dev/null 2>&1; code=$?
check "a call with no configuration directory exits 2" "2" "$code"

[ "$fail" -eq 0 ] && echo "learning: all checks passed"
exit "$fail"
