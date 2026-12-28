#!/bin/bash
# Status line:
#   1. directory │ branch[*↑↓{n}] │ open PR │ model │ session name │ machine │ plan
#   2. context │ 5-hour quota │ 7-day quota │ lines +/-
#   3. only while a quota window, at its pace so far, runs out before it resets
#
# Every value comes from the JSON payload the host sends on stdin. No network
# calls, no credentials. Git status is the only external command. The one thing it keeps is the
# account's quota, as the file keep_quota writes (see there).
#
# The 5-hour and 7-day quotas are read from `.rate_limits` in that payload:
# the host exposes them natively, so no web session cookie is involved. See
# docs/design-v3.md and the "Migrating from a session-cookie install" section
# of the README.
#
# STATUSBAR_CONFIG points at an alternate settings file (the test
# suite uses it to isolate each case). Otherwise the settings file lives in
# ${CLAUDE_CONFIG_DIR:-$HOME/.claude}, the same directory install.sh uses.

config_file="${STATUSBAR_CONFIG:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/statusline-config.txt}"
# The settings are data, never code: only `KNOWN_KEY=0|1` lines are read, the rest is ignored.
if [ -f "$config_file" ]; then
  while IFS='=' read -r key value || [ -n "$key" ]; do
    value=${value%$'\r'}
    case "$key" in
      SHOW_DIRECTORY|SHOW_BRANCH|SHOW_USAGE|SHOW_PROGRESS_BAR|SHOW_RESET_TIME|SHOW_SEVEN_DAY|SHOW_PR|SHOW_MODEL|\
      SHOW_CONTEXT|SHOW_CONTEXT_TOKENS|SHOW_GIT_STATUS|SHOW_SESSION_NAME|SHOW_LINES_CHANGED|SHOW_MACHINE|SHOW_PLAN|RESET_COUNTDOWN)
        case "$value" in 0|1) printf -v "$key" '%s' "$value" ;; esac ;;
    esac
  done < "$config_file"
fi
# A status line runs beside agents: it never takes the index lock they may need.
export GIT_OPTIONAL_LOCKS=0
show_dir=${SHOW_DIRECTORY:-1}
show_branch=${SHOW_BRANCH:-1}
show_usage=${SHOW_USAGE:-1}
show_bar=${SHOW_PROGRESS_BAR:-1}
show_reset=${SHOW_RESET_TIME:-1}
show_seven=${SHOW_SEVEN_DAY:-1}
show_pr=${SHOW_PR:-1}
show_model=${SHOW_MODEL:-1}
show_ctx=${SHOW_CONTEXT:-1}
show_ctx_tokens=${SHOW_CONTEXT_TOKENS:-1}
show_gitst=${SHOW_GIT_STATUS:-1}
show_sname=${SHOW_SESSION_NAME:-1}
show_lines=${SHOW_LINES_CHANGED:-1}
show_machine=${SHOW_MACHINE:-1}
show_plan=${SHOW_PLAN:-1}
countdown=${RESET_COUNTDOWN:-1}

input=$(cat)

BLUE=$'\033[0;34m'
GREEN=$'\033[0;32m'
GRAY=$'\033[0;90m'
YELLOW=$'\033[0;33m'
RED=$'\033[0;31m'
CYAN=$'\033[0;36m'
MAGENTA=$'\033[0;35m'
RESET=$'\033[0m'

# Orange between yellow and red. 256-colour 208 (#ff8700) is bright enough
# on a dark background and saturated enough to stay legible on a light one.
ORANGE=$'\033[38;5;208m'

# Dark yellow for 41-70 %. The basic yellow (0;33) is nearly invisible on a
# light background, and a bright yellow is worse. 256-colour 136 (#af8700) reads
# on white and on near-black alike, and stays clearly apart from the orange.
AMBER=$'\033[38;5;136m'
ITALIC=$'\033[3m'
DIM=$'\033[2m'

separator=" │ "

# A single jq call: each fork costs ~5 ms and the status line is rendered
# continuously. The field separator is 0x1F (unit separator) and deliberately
# NOT a tab: tabs belong to IFS whitespace, so bash collapses consecutive tabs
# and two empty fields in a row would silently shift every field after them.
# cur_path stays LAST: read assigns the remainder of the line to its final
# variable, so a missing field elsewhere cannot corrupt it.
US=$'\037'
IFS="$US" read -r h5_pct h5_reset d7_pct d7_reset pr_num pr_state model_name \
  ctx_pct ctx_used ctx_size lines_add lines_del session_name session_id cur_path <<<"$(
  printf '%s' "$input" | jq -r --arg us "$US" '[
    .rate_limits.five_hour.used_percentage  // "",
    .rate_limits.five_hour.resets_at        // "",
    .rate_limits.seven_day.used_percentage  // "",
    .rate_limits.seven_day.resets_at        // "",
    .pr.number                              // "",
    .pr.review_state                        // "",
    .model.display_name                     // "",
    .context_window.used_percentage         // "",
    (.context_window.current_usage
      | if type == "object"
        then ([.input_tokens, .cache_creation_input_tokens, .cache_read_input_tokens] | map(numbers)
              | if length == 0 then "" else add end)
        else "" end),
    .context_window.context_window_size     // "",
    .cost.total_lines_added                 // "",
    .cost.total_lines_removed               // "",
    .session_name                           // "",
    .session_id                             // "",
    .workspace.current_dir // .cwd          // ""
  ] | map(tostring) | join($us)' 2>/dev/null
)"

# --- helpers ----------------------------------------------------------------

is_number() { case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }

# Level colour for an integer percentage: the default foreground up to 40
# (prints nothing), dark yellow to 70, orange to 79, red from 80.
usage_color() {
  local p=$1
  if   [ "$p" -le 40 ]; then :
  elif [ "$p" -le 70 ]; then printf '%s' "$AMBER"
  elif [ "$p" -le 79 ]; then printf '%s' "$ORANGE"
  else printf '%s' "$RED"
  fi
}

# Level colour of a quota's percentage: green until it is worth a look, at 75, orange until it is
# nearly spent, red from 95. A quota is there to be used: half of it gone is no warning.
quota_color() {
  if   [ "$1" -lt 75 ]; then printf '%s' "$GREEN"
  elif [ "$1" -lt 95 ]; then printf '%s' "$ORANGE"
  else printf '%s' "$RED"
  fi
}

# Ten-block bar, rounded to nearest.
make_bar() {
  local p=$1 filled i=0 bar=""
  if   [ "$p" -le 0 ];   then filled=0
  elif [ "$p" -ge 100 ]; then filled=10
  else filled=$(( (p * 10 + 50) / 100 ))
  fi
  while [ $i -lt $filled ]; do bar="${bar}▓"; i=$((i + 1)); done
  while [ $i -lt 10 ];     do bar="${bar}░"; i=$((i + 1)); done
  printf ' %s' "$bar"
}

# Local time, honouring the system 12h/24h preference.
# LC_ALL=C matters: under some locales %p renders empty and 20:30 would come
# out as 08:30.
# An epoch in a format: BSD date (-r <epoch>), else GNU date (-d @<epoch>).
epoch_date() { date -r "$1" "$2" 2>/dev/null || date -d "@$1" "$2" 2>/dev/null; }

fmt_time() {
  if [ "$(defaults read -g AppleICUForce24HourTime 2>/dev/null)" = "1" ]; then
    epoch_date "$1" "+%H:%M"
  else
    LC_ALL=C epoch_date "$1" "+%I:%M %p"
  fi
}

# The 7-day reset lands days away, so a date reads better than a clock time.
fmt_date() { epoch_date "$1" "+%d/%m"; }

# Time left before an epoch: "3d" (rounded to the day), "2h13", "47m".
fmt_countdown() {
  local rem=$(( $1 - $(date +%s) ))
  [ "$rem" -gt 0 ] || return 1
  if [ "$rem" -ge 86400 ]; then
    printf '%dd' $(( (rem + 43200) / 86400 ))
  elif [ "$rem" -ge 3600 ]; then
    printf '%dh%02d' $(( rem / 3600 )) $(( (rem % 3600) / 60 ))
  else
    printf '%dm' $(( rem / 60 ))
  fi
}

# Assembles "label: NN% [bar] → reset" for one quota window.
# $1 label, $2 percentage (float), $3 reset epoch,
# $4 time|date (format used when RESET_COUNTDOWN=0)
window_text() {
  local label=$1 pct=${2%%.*} epoch=$3 mode=$4 bar="" tail="" reset color mark="" end=""

  is_number "$pct" || return 1
  [ "$show_bar" = "1" ] && bar=$(make_bar "$pct")

  if [ "$show_reset" = "1" ] && is_number "$epoch"; then
    if [ "$countdown" = "1" ]; then reset=$(fmt_countdown "$epoch")
    elif [ "$mode" = "date" ]; then reset=$(fmt_date "$epoch")
    else reset=$(fmt_time "$epoch")
    fi
    [ -n "$reset" ] && tail=" → ${reset}"
  fi

  color=$(quota_color "$pct"); end=$RESET
  [ "$pct" -ge 95 ] && mark="⚠ "
  printf '%s%s%s: %s%%%s%s%s' "$color" "$mark" "$label" "$pct" "$bar" "$tail" "$end"
}

# The pace of one quota window: "<label>|<reset>|<kind>" when, at the pace of the window so far, its
# quota is exhausted before it resets, nothing otherwise. The kind is « mild » when what is missing
# at the reset (the projected use minus 100, in % of the window) is under 50, « short » from 50 on once a quarter of the window is gone. The window's length is its own (5 hours,
# 7 days), its start the reset minus that length; the pace is read once a tenth of the window has
# gone, because the first minutes of a window say nothing. Only the percentage and the reset the
# host sends are read. $1 label, $2 percentage, $3 reset epoch, $4 window seconds,
# $5 time|date (the format of the reset it names).
window_pace() {
  local pct=${2%%.*} epoch=$3 span=$4 rem elapsed kind
  is_number "$pct" && is_number "$epoch" || return 1
  rem=$(( epoch - $(date +%s) ))
  [ "$rem" -gt 0 ] && [ "$rem" -le "$span" ] || return 1
  elapsed=$(( span - rem ))
  [ $(( elapsed * 10 )) -ge "$span" ] || return 1
  # pct / elapsed * span >= 100, in integers.
  [ $(( pct * span )) -ge $(( 100 * elapsed )) ] || return 1
  # The projected use is pct * span / elapsed: under 150, a third of the window at most is without quota.
  # Before a quarter of the window is gone, a busy start is no trend: the line stays informative.
  kind=short
  { [ $(( pct * span )) -lt $(( 150 * elapsed )) ] || [ $(( elapsed * 4 )) -lt "$span" ]; } && kind=mild
  if [ "$5" = "date" ]; then printf '%s|%s|%s' "$1" "$(fmt_date "$epoch")" "$kind"
  else printf '%s|%s|%s' "$1" "$(fmt_time "$epoch")" "$kind"
  fi
}

# Concatenates with the separator. No nameref: macOS ships bash 3.2.
# $1 accumulator, $2 segment; prints the new value.
join_sep() {
  if [ -n "$1" ]; then printf '%s%s%s' "$1" "$separator" "$2"; else printf '%s' "$2"; fi
}

# Core's contracts as data: where the measure files lie (orchestration.ts) and the prefixes of
# the session names (names.ts). Read before the first line: the plan is named on line 1.
case ${BASH_SOURCE[0]} in */*) here=${BASH_SOURCE[0]%/*} ;; *) here=. ;; esac
contract="$here/../core/orchestration.json"

# Where the quota's files lie, their version and how old a kept reading may be: core's quota.json and
# orchestration.json, read once a render by the first that asks (the plan's line, before its
# subshells, else the quota kept at the end).
quota_contract() {
  [ -n "${q_refresh:-}" ] && return 0
  IFS=' ' read -r q_dir q_version q_refresh q_state <<<"$(jq -r --slurpfile o "$contract" \
    '"\(.dir) \(.file_version) \(.refresh_seconds) \($o[0].measure.module_dir)"' "$here/../core/quota.json" 2>/dev/null)"
}

# One value of a host's `.claude.json`, a file of megabytes: `host_value <kind> <directory> <file>
# <jq filter> [always]`. Its answer is kept in a marker of its own beside the quota's,
# `.<kind>-<directory>`, holding « <read-at> <value> »: read again only when the marker is missing, a
# refresh old, or dated in the future. Without an orchestrator state directory there is no marker:
# with `always` the file is read at each render, else not at all. Prints the value.
host_value() {
  local kind=$1 named=$2 host=$3 filter=$4 always=${5:-}
  local config=${CLAUDE_CONFIG_DIR:-$HOME/.claude} state qdir marker now m_at='' m_value='' tmp
  now=$(date +%s)
  quota_contract
  is_number "$q_refresh" || return 0
  state=${ORCHESTRATOR_STATE_DIR:-$config/$q_state}
  if [ -d "$state" ]; then
    qdir="$state/$q_dir"
    marker="$qdir/.$kind-${named//[!A-Za-z0-9._-]/_}"
    [ -f "$marker" ] && read -r m_at m_value < "$marker"
    if is_number "$m_at" && [ "$now" -ge "$m_at" ] && [ $(( now - m_at )) -lt "$q_refresh" ]; then
      printf '%s' "$m_value"
      return 0
    fi
  elif [ -z "$always" ]; then
    return 0
  fi
  m_value=$(jq -r "$filter" "$host" 2>/dev/null)
  if [ -d "$state" ] && mkdir -p "$qdir" 2>/dev/null; then
    tmp="$marker.tmp-$$"
    printf '%s %s\n' "$now" "$m_value" > "$tmp" && mv -f "$tmp" "$marker" || rm -f "$tmp"
  fi
  printf '%s' "$m_value"
}

# The plan of the account: the host's `oauthAccount.planDisplayName`, else the plan its
# `organizationType` names (claude_pro: Pro, claude_max: Max), else nothing. Only a plain name of
# letters, digits and a few signs, 32 characters at most, is shown. Kept in `.plan-<directory>`
# (host_value); with no orchestrator state the file is read at each render. That happens only on a
# machine with no orchestrator state, and is accepted. Prints the name.
plan_name() {
  local config=${CLAUDE_CONFIG_DIR:-$HOME/.claude} host=$HOME/.claude.json plan re='^[A-Za-z0-9][A-Za-z0-9 .+_()-]{0,31}$'
  [ -n "${CLAUDE_CONFIG_DIR:-}" ] && host=$CLAUDE_CONFIG_DIR/.claude.json
  plan=$(host_value plan "$config" "$host" '(.oauthAccount // {}) | ((.planDisplayName | select(type == "string" and length > 0))
      // (if .organizationType == "claude_pro" then "Pro" elif .organizationType == "claude_max" then "Max" else empty end))' always)
  [[ $plan =~ $re ]] && printf '%s' "$plan"
  return 0
}

# The number of the account a session runs on: 1 for the home's .claude, 2 for its .claude-bis,
# nothing for any other, trailing slashes aside: the number the supervision pane gives. The two
# directories signed in to one account (the same `oauthAccount.accountUuid` in both `.claude.json`,
# each kept in `.account-<directory>` by host_value) spend one quota: the number is followed by that
# mix-up, in either. An account that cannot be read, or no orchestrator state to keep it in, says none.
# The plugin reads no file of
# another one, so the rule of the directories is written here too; its two other copies are
# planOfConfig (packages/core/src/quota.ts) and plan_of_config
# (plugins/orchestrator/skills/iterm-agents/scripts/iterm_agent.py).
account_number() {
  local path=${CLAUDE_CONFIG_DIR:-$HOME/.claude} number other first second
  while [[ $path == */ ]]; do path=${path%/}; done
  case $path in
    "$HOME/.claude")     number=1 other=2 ;;
    "$HOME/.claude-bis") number=2 other=1 ;;
    *) return 0 ;;
  esac
  printf %s "$number"
  first=$(host_value account "$HOME/.claude" "$HOME/.claude.json" '.oauthAccount.accountUuid // empty')
  second=$(host_value account "$HOME/.claude-bis" "$HOME/.claude-bis/.claude.json" '.oauthAccount.accountUuid // empty')
  case "$first" in ''|*[!A-Za-z0-9-]*) ;; "$second") printf ' ⚠ même connexion que le %s' "$other" ;; esac
}

# --- line 1: context --------------------------------------------------------

line1=""

if [ "$show_dir" = "1" ] && [ -n "$cur_path" ]; then
  line1=$(join_sep "$line1" "${BLUE}$(basename "$cur_path")${RESET}")
fi

# -C "$cur_path": the branch must describe the directory being displayed, not
# the process working directory, which can differ after a mid-session cd.
# One git call yields branch, dirty/clean, ahead/behind and stash count.
if [ "$show_branch" = "1" ] && [ -n "$cur_path" ]; then
  git_out=$(git -C "$cur_path" status --porcelain=v2 --branch --show-stash 2>/dev/null)
  if [ -n "$git_out" ]; then
    branch="" ahead=0 behind=0 stash=0 dirty=0
    while IFS= read -r gline; do
      case "$gline" in
        "# branch.head "*) branch=${gline#"# branch.head "} ;;
        "# branch.ab "*)   set -- ${gline#"# branch.ab "}; ahead=${1#+}; behind=${2#-} ;;
        "# stash "*)       stash=${gline#"# stash "} ;;
        "#"*)              : ;;
        ?*)                dirty=1 ;;
      esac
    done <<<"$git_out"
    if [ -n "$branch" ]; then
      seg="${GREEN}⎇ ${branch}${RESET}"
      if [ "$show_gitst" = "1" ]; then
        [ "$dirty" = "1" ] && seg="${seg}${YELLOW}*${RESET}"
        arrows=""
        is_number "$ahead"  && [ "$ahead"  -gt 0 ] && arrows="↑${ahead}"
        is_number "$behind" && [ "$behind" -gt 0 ] && arrows="${arrows}↓${behind}"
        [ -n "$arrows" ] && seg="${seg} ${CYAN}${arrows}${RESET}"
        is_number "$stash" && [ "$stash" -gt 0 ] && seg="${seg} ${GRAY}{${stash}}${RESET}"
      fi
      line1=$(join_sep "$line1" "$seg")
    fi
  fi
fi

# pr is only present while an open PR exists for the current branch.
if [ "$show_pr" = "1" ] && is_number "$pr_num"; then
  case "$pr_state" in
    approved)          pr_color="$GREEN";  pr_mark="✓" ;;
    changes_requested) pr_color="$RED";    pr_mark="✗" ;;
    draft)             pr_color="$GRAY";   pr_mark="✎" ;;
    pending)           pr_color="$YELLOW"; pr_mark="⋯" ;;
    *)                 pr_color="$CYAN";   pr_mark=""  ;;
  esac
  [ -n "$pr_mark" ] && pr_mark=" ${pr_mark}"
  line1=$(join_sep "$line1" "${pr_color}PR #${pr_num}${pr_mark}${RESET}")
fi

if [ "$show_model" = "1" ] && [ -n "$model_name" ]; then
  line1=$(join_sep "$line1" "${MAGENTA}${model_name}${RESET}")
fi

if [ "$show_sname" = "1" ] && [ -n "$session_name" ]; then
  sname=$session_name
  [ "${#sname}" -gt 24 ] && sname="${sname:0:24}…"
  line1=$(join_sep "$line1" "${ITALIC}${sname}${RESET}")
fi

# The machine and the plan follow the session name, on every named session (every role), and go with it
# when it is hidden. Each has its own switch.
if [ "$show_sname" = "1" ] && [ -n "$session_name" ]; then
  if [ "$show_machine" = "1" ]; then
    machine=$(hostname -s 2>/dev/null)
    [ -n "$machine" ] && line1=$(join_sep "$line1" "$machine")
  fi
  if [ "$show_plan" = "1" ]; then
    quota_contract
    plan=$(plan_name)
    if [ -n "$plan" ]; then
      account=$(account_number)
      line1=$(join_sep "$line1" "${CYAN}${plan}${account:+ - Compte $account}${RESET}")
    fi
  fi
fi

# --- line 2: metrics --------------------------------------------------------

line2=""

# 296603 -> 296k, rounded down; under 1,000 printed as is.
fmt_tokens() {
  if [ "$1" -ge 1000 ]; then printf '%dk' $(( $1 / 1000 )); else printf '%d' "$1"; fi
}

# The orchestrator's data root under its protected root $1: the first group of the `dir` the
# protected root's data-root file names, matched in full by roots.json's `dir_pattern`, once the
# file's whole text matched its `text_pattern` in full (its name, version and patterns core's,
# parseDataRoot the reader), else $1 itself. The text is read raw: jq's parser takes more than JSON.
# Prints the directory.
data_root() {
  local roots="$here/../core/roots.json" name dir=''
  name=$(jq -r '.file' "$roots" 2>/dev/null)
  case $name in ''|*/*) ;; *)
    dir=$(jq -r -R -s --slurpfile r "$roots" '$r[0] as $c | . as $t | select(first(match($c.text_pattern)).string == $t)
      | fromjson | select(type == "object" and .version == $c.file_version and (.dir | type) == "string")
      | .dir as $d | first($d | match($c.dir_pattern)) | select(.string == $d) | .captures[0].string' "$1/$name" 2>/dev/null) ;;
  esac
  printf '%s\n' "${dir:-$1}"
}

# The session's context gate, in tokens: the figure the orchestrator's module writes in the
# session's measure file at each turn, so the bar shows the gate the session is held to.
# Prints nothing without a measure file.
# The gate only applies to orchestration sessions: a name of one of core's prefixes, a blank
# before its colon or none.
ctx_gate_tokens() {
  local name=${session_name#\"} module dir file
  case "$session_id" in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac
  [ -f "$contract" ] || return 0
  IFS=' ' read -r module dir <<<"$(jq -r --arg name "$name" --slurpfile names "$here/../core/names.json" 'select(($names[0].roles + $names[0].former + $names[0].review) | keys
    | any(. as $w | $name | startswith($w + ":") or startswith($w + " :"))) | .measure | "\(.module_dir) \(.dir)"' "$contract" 2>/dev/null)"
  [ -n "$dir" ] || return 0
  # The module's directory is the data root of the config dir's, as the module writes it.
  file="$(data_root "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/$module")/$dir/$session_id.json"
  [ -f "$file" ] || return 0
  jq -r '.gate_tokens // empty' "$file" 2>/dev/null
}

# The operator's open questions, for the sessions that handle them: an orchestrator, a coordinator
# or an auditor (a name of those prefixes, a blank before its colon or none); any other session
# prints nothing. Core's contracts say where the orchestrator's state lies (the data root of the
# module's directory in orchestration.json, or of ORCHESTRATOR_STATE_DIR when set, as the
# orchestrator itself resolves it).
# Prints "<open> <urgent> <stale>" when some are open, nothing when none are. Reads only; nothing
# here is written.
#
# An orchestrator or an auditor counts the questions IT asked: the round's entries (round-reader.json
# names the directory and the rule, `<state>/round/<id>.json`, one file each), the open ones that ask
# the operator and whose asker is the session by name (a successor keeps its predecessor's), else by
# id. Each file is live, so the count is never stale (<stale> is 0); a torn file counts for nothing.
# A coordinator watches every orchestration: it keeps the machine's total, the `round` of the
# machine's deck.json (its version, its name and how old its stamp may be: deck-reader.json), where
# <stale> is 1 when the stamp is older than the bound, the last count the frozen deck holds, marked as
# stale by the caller. A deck absent, torn, of another version, or stamped ahead past the bound (a
# stamp from the future is no live file either) gives nothing.
open_questions() {
  local reader="$here/../core/deck-reader.json" rounds="$here/../core/round-reader.json"
  local state file version stale dir total urgent line open_status operator_kind name=${session_name#\"} own=1
  case $name in
    Orch:*|"Orch :"*|Audit:*|"Audit :"*) ;;
    Coord:*|"Coord :"*) own=0 ;;
    *) return 0 ;;
  esac
  [ -f "$contract" ] && [ -f "$reader" ] && [ -f "$rounds" ] || return 0
  IFS=' ' read -r state file version stale <<<"$(jq -r --slurpfile o "$contract" \
    '"\($o[0].measure.module_dir) \(.file) \(.deck_version) \(.stale_after_ms)"' "$reader" 2>/dev/null)"
  [ -n "$stale" ] || return 0
  if [ -n "${ORCHESTRATOR_STATE_DIR:-}" ]; then state=$ORCHESTRATOR_STATE_DIR
  else state="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/$state"
  fi
  state=$(data_root "$state")
  if [ "$own" = "0" ]; then
    [ -f "$state/$file" ] || return 0
    jq -r --argjson now "$(date +%s)" --argjson version "$version" --argjson stale "$stale" '
      select(.version == $version and (.generated_at | type) == "string"
             and (.round.open | type) == "number" and (.round.urgent | type) == "number")
      | (($now - (.generated_at | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601)) * 1000) as $age
      | select(($age >= 0 or ($age | fabs) <= $stale) and .round.open > 0)
      | "\(.round.open) \(.round.urgent) \(if $age > $stale then 1 else 0 end)"' "$state/$file" 2>/dev/null
    return 0
  fi
  IFS=' ' read -r dir open_status operator_kind <<<"$(jq -r '"\(.dir) \(.open_status) \(.operator_kind)"' "$rounds" 2>/dev/null)"
  [ -n "$operator_kind" ] && [ -d "$state/$dir" ] || return 0
  set -- "$state/$dir"/*.json
  [ -e "$1" ] || return 0
  # Only the files that say « open » are read, each by a jq of its own: one that does not parse (a
  # write caught half-way) stops its jq, so it must not be in a call that holds the others. A line
  # a question of the session's: 1 when urgent, else 0.
  total=0; urgent=0
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      total=$((total + 1)); [ "$line" = "1" ] && urgent=$((urgent + 1))
    done <<<"$(jq -r --arg name "$name" --arg sid "$session_id" --arg open "$open_status" --arg operator "$operator_kind" '
      select(type == "object" and .status == $open)
      | (if .v == 2 then (.sender | objects | {name, session}) else select(.v == null and .kind == $operator) | {name: .from, session} end) as $asker
      | select(($name != "" and $asker.name == $name) or ($sid != "" and $asker.session == $sid))
      | if .urgent == true then 1 else 0 end' "$file" 2>/dev/null)"
  done <<<"$(grep -l "\"status\"[[:space:]]*:[[:space:]]*\"$open_status\"" "$@" 2>/dev/null)"
  [ "$total" -gt 0 ] && printf '%s %s 0\n' "$total" "$urgent"
  return 0
}

# Whether the operator's voie rapide is on for this session: `fast` in its shown file, in the store of
# the orchestrator's module, which writes it (docs/contracts.md).
fast_lane() {
  local module
  case "$session_id" in ''|*[!A-Za-z0-9_-]*) return 1 ;; esac
  module=$(jq -r '.measure.module_dir // empty' "$contract" 2>/dev/null)
  [ -n "$module" ] || return 1
  # The module's directory is the data root of the config dir's, as for the measure file.
  jq -e '.fast == true' "$(data_root "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/$module")/store/shown/$session_id" >/dev/null 2>&1
}

# A session keeps the plugins it loaded: the module records the deploy directory they came from
# (hooks/loaded.ts). The sign shows while the `current` link beside it names another commit and the
# orchestrator's automatic reload of what the session runs failed (docs/contracts.md).
reload_due() {
  local record loaded='' installed module asked left='' mark=''
  case "$session_id" in ''|*[!A-Za-z0-9_-]*) return 1 ;; esac
  record="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/statusbar/loaded/$session_id"
  [ -f "$record" ] && read -r loaded < "$record"
  [ -n "$loaded" ] && installed=$(readlink "${loaded%/*}/current" 2>/dev/null) || return 1
  [ "${installed##*/}" != "${loaded##*/}" ] || return 1
  module=$(jq -r '.measure.module_dir // empty' "$contract" 2>/dev/null)
  [ -n "$module" ] || return 1
  asked="$(data_root "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/$module")/store/reloads/sessions/$session_id"
  # A session no automatic reload was asked for has no record: no sign.
  [ -f "$asked" ] || return 1
  read -r _ _ left mark < "$asked"
  [ "$mark" = "failed" ] && [ "$left" = "${loaded##*/}" ]
}

# >= 80% is roughly the auto-compaction threshold: context loss is close.
if [ "$show_ctx" = "1" ]; then
  cpct=${ctx_pct%%.*}
  if is_number "$cpct"; then
    ctx_text="ctx: ${cpct}%"
    if [ "$show_ctx_tokens" = "1" ] && is_number "$ctx_used"; then
      ctx_text="${ctx_text} · $(fmt_tokens "$ctx_used")"
      gate=$(ctx_gate_tokens)
      is_number "$gate" && ctx_text="${ctx_text}/$(fmt_tokens "$gate")"
    fi
    if [ "$cpct" -ge 80 ]; then
      line2=$(join_sep "$line2" "${RED}⚠ ${ctx_text}${RESET}")
    else
      color=$(usage_color "$cpct")
      end=""; [ -n "$color" ] && end=$RESET
      line2=$(join_sep "$line2" "${color}${ctx_text}${end}")
    fi
  fi
fi

if [ "$show_usage" = "1" ]; then
  quota_shown=0
  if text=$(window_text "5h" "$h5_pct" "$h5_reset" time); then
    line2=$(join_sep "$line2" "$text"); quota_shown=1
  fi
  if [ "$show_seven" = "1" ] && text=$(window_text "7d" "$d7_pct" "$d7_reset" date); then
    line2=$(join_sep "$line2" "$text"); quota_shown=1
  fi
  # rate_limits only shows up after the session's first API response.
  [ "$quota_shown" = "0" ] && line2=$(join_sep "$line2" "${YELLOW}Usage: ~${RESET}")
fi

if [ "$show_lines" = "1" ] && is_number "$lines_add" && is_number "$lines_del" &&
   [ $(( lines_add + lines_del )) -gt 0 ]; then
  line2=$(join_sep "$line2" "${GREEN}+${lines_add}${RESET}/${RED}-${lines_del}${RESET}")
fi

# The count closes the first line: yellow, red once one of the questions is urgent. A stale deck's
# count is marked « ? » and dimmed (red while urgent), its last figures, no longer news.
read -r q_open q_urgent q_stale <<<"$(open_questions)"
if is_number "$q_open" && [ "$q_open" -gt 0 ]; then
  q_mark=""; [ "$q_stale" = "1" ] && q_mark="?"
  if is_number "$q_urgent" && [ "$q_urgent" -gt 0 ]; then
    q_text="✋ ${q_open}${q_mark} (${q_urgent} urgent)"; q_colour=$RED
  else
    q_text="✋ ${q_open}${q_mark}"; q_colour=$YELLOW
    [ "$q_stale" = "1" ] && q_colour=$DIM
  fi
  line1=$(join_sep "$line1" "${q_colour}${q_text}${RESET}")
fi

fast_lane && line1=$(join_sep "$line1" "${YELLOW}fastlane${RESET}")

reload_due && line1=$(join_sep "$line1" "${YELLOW}⟳ /reload-plugins${RESET}")

# Line 3, only while it is true: at the pace so far a quota window is used up before it resets.
# Computed from the rate_limits above, nothing else; the 5-hour window is named first. Red when the
# window would be used one and a half times over, informative and without a colour below that.
if [ "$show_usage" = "1" ]; then
  pace=$(window_pace "5h" "$h5_pct" "$h5_reset" 18000 time)
  # The 7-day window is read when the 5-hour one says nothing or only the mild line: a calm line
  # must not hide a red one.
  if [ "$show_seven" = "1" ] && { [ -z "$pace" ] || [ "${pace##*|}" = "mild" ]; }; then
    pace7=$(window_pace "7d" "$d7_pct" "$d7_reset" 604800 date)
    [ -n "$pace7" ] && { [ -z "$pace" ] || [ "${pace7##*|}" = "short" ]; } && pace=$pace7
  fi
  if [ -n "$pace" ]; then
    IFS='|' read -r pace_label pace_reset pace_kind <<<"$pace"
    if [ "$pace_kind" = "mild" ]; then
      line3="at this pace the ${pace_label} window ends before its reset (at ${pace_reset})"
    else
      line3="${RED}⚠ at this rate the ${pace_label} window is exhausted before its reset (at ${pace_reset})${RESET}"
    fi
  fi
fi

# --- the account's quota, kept ----------------------------------------------

# The quota is the account's, not the session's: any session of it shows the same figures, and only
# the payloads carry them. So each payload with `rate_limits` writes them to
# `<orchestrator state>/quota/<account>.json` (core's quota.ts, quota.json here), where the
# coordinator reads each plan's room, and the launcher the configuration directory a spawn runs on:
# the protected root, which no session writes, never the data root. Nothing is written without the
# orchestrator's state directory: a machine with the status line alone keeps nothing. A window already reset is no reading. The
# account is `oauthAccount.accountUuid` of the host's `.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`,
# else `~/.claude.json`), a file of megabytes: it is read once per refresh, and a marker beside the
# quota files (`.config-<directory>`: account, when it was read, when the file was written, figures)
# answers every other render. A reading is rewritten when its figures change, or when it is a refresh
# old, so the time it carries tells how long ago a session of the account last drew it.
keep_quota() {
  local config=${CLAUDE_CONFIG_DIR:-$HOME/.claude} host=$HOME/.claude.json
  local state dir version refresh qdir marker now fig h5 d7 m_account='' m_read='' m_at='' m_fig='' account at file tmp body
  quota_contract
  dir=$q_dir version=$q_version refresh=$q_refresh
  [ -n "${CLAUDE_CONFIG_DIR:-}" ] && host=$CLAUDE_CONFIG_DIR/.claude.json
  now=$(date +%s)
  # A window is kept only with both its figures, and while it has not reset: « <percentage> <reset> », or « - - ».
  h5="- -"; quota_window "$h5_pct" "$h5_reset" "$now" && h5="$h5_pct ${h5_reset%%.*}"
  d7="- -"; quota_window "$d7_pct" "$d7_reset" "$now" && d7="$d7_pct ${d7_reset%%.*}"
  fig="$h5 $d7"
  [ "$fig" = "- - - -" ] && return 0
  is_number "$refresh" && is_number "$version" || return 0
  state=${ORCHESTRATOR_STATE_DIR:-$config/$q_state}
  [ -d "$state" ] || return 0
  qdir="$state/$dir"
  marker="$qdir/.config-${config//[!A-Za-z0-9._-]/_}"
  [ -f "$marker" ] && read -r m_account m_read m_at m_fig < "$marker"
  is_number "$m_read" && is_number "$m_at" || { m_account=''; m_read=0; m_at=0; }
  [ "$m_fig" = "$fig" ] && [ -n "$m_account" ] && [ "$now" -ge "$m_at" ] && [ $(( now - m_at )) -lt "$refresh" ] && return 0
  account=$m_account
  if [ -z "$account" ] || [ "$now" -lt "$m_read" ] || [ $(( now - m_read )) -ge "$refresh" ]; then
    account=$(jq -r '.oauthAccount.accountUuid // empty' "$host" 2>/dev/null)
    m_read=$now
  fi
  case "$account" in ''|*[!A-Za-z0-9-]*) return 0 ;; esac
  [ "${#account}" -le 64 ] || return 0
  mkdir -p "$qdir" || return 0
  at=$(date -u -r "$now" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$now" +%Y-%m-%dT%H:%M:%SZ) || return 0
  body="{\"version\":$version,\"account\":\"$account\",\"config\":\"$(json_text "$config")\""
  [ "$h5" != "- -" ] && body="$body,\"five_hour\":{\"used_percentage\":${h5% *},\"resets_at\":${h5#* }}"
  [ "$d7" != "- -" ] && body="$body,\"seven_day\":{\"used_percentage\":${d7% *},\"resets_at\":${d7#* }}"
  body="$body,\"at\":\"$at\"}"
  file="$qdir/$account.json"
  tmp="$file.tmp-$$"
  printf '%s\n' "$body" > "$tmp" && mv -f "$tmp" "$file" || { rm -f "$tmp"; return 0; }
  tmp="$marker.tmp-$$"
  printf '%s %s %s %s\n' "$account" "$m_read" "$now" "$fig" > "$tmp" && mv -f "$tmp" "$marker" || rm -f "$tmp"
}

# Whether a window is a reading: a percentage (decimals allowed) and the epoch second it resets at,
# still ahead of `$3`, now.
quota_window() {
  case "$1" in ''|*[!0-9.]*|.*|*.|*.*.*) return 1 ;; esac
  is_number "${2%%.*}" && [ "${2%%.*}" -gt "$3" ]
}

# A string as the inside of a JSON string: the backslash and the quote escaped.
json_text() {
  local text=${1//\\/\\\\}
  printf '%s' "${text//\"/\\\"}"
}

[ -n "$line1" ] && printf '%s\n' "$line1"
[ -n "$line2" ] && printf '%s\n' "$line2"
[ -n "${line3:-}" ] && printf '%s\n' "$line3"

# Keeps the account's quota, after the line is out and whatever happens to it: the output is never
# changed by it, nor the exit status.
keep_quota >/dev/null 2>&1
exit 0
