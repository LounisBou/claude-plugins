#!/bin/bash
# e2e-host.sh - what the live-host scripts (pane-e2e.sh) decide before they drive a host, kept
# apart so run-tests.sh can hold it without a host, and the tmux directory every script that runs
# the launcher takes first. Sourced, never run.
#
#   e2e_plugin_args <plugin root> <copies dir>   fills E2E_PLUGIN_ARGS, the host's `--plugin-dir`
#                   flags, and E2E_PLUGIN_ROOT, the copy of the plugin under test
#   e2e_banner_ok <brand> <plan> <screen>   0 when the banner reads a subscription
#   e2e_reply_asked_twice <pane> <word> <seconds>   0 when a reply carries the word, a turn ended
#                   on a reply that dropped one of its words asked once more
#   e2e_trial_env <dir>   fills E2E_TRIAL_ENV, the two assignments that keep a host's writes in <dir>
#   e2e_trial_wrapper <file> <host>   writes <file>, a host that exports E2E_TRIAL_ENV and execs <host>
#   own_tmux_root   makes a tmux directory, sets OWN_TMUX_ROOT to it, exports TMUX_TMPDIR and
#                   ORCHESTRATOR_TEST_TMUX_ROOT to it and unsets TMUX and TMUX_PANE; returns 1
#                   when none can be made, and the caller then stops
#
# The host runs with the user's settings left out (`--setting-sources project`), and those
# settings are where `enabledPlugins` lives: a plugin the module's own `dependencies` name
# (method, github) is then "not installed", the host never loads the module, and the pane never
# draws. The module's dependencies are therefore loaded from this repository, beside the module,
# as `--plugin-dir` folders: the host takes a dependency from there as from an installed plugin.

# The plugin under test first, then each plugin its `plugin.json` lists under `dependencies`,
# found as a sibling folder of the same name, all copied side by side into `$2` and loaded from
# there. A host writes in a `--plugin-dir` folder (its typings, among them a link into a
# dependency's folder, and a tsconfig.json), and a script run from a folder leaves its
# `__pycache__` in it: a caller runs the plugin's scripts from E2E_PLUGIN_ROOT, and the checkout,
# its ignored files included, stays as it was. A dependency with no sibling folder is an error
# (printed, return 1): a host started without it would load nothing and say nothing.
e2e_plugin_args() {
  local root="$1" copies="$2" name dir
  E2E_PLUGIN_ROOT="$copies/${root##*/}"
  rm -rf "${E2E_PLUGIN_ROOT:?}" && mkdir -p "$copies" && cp -R "$root" "$E2E_PLUGIN_ROOT" || return 1
  E2E_PLUGIN_ARGS=(--plugin-dir "$E2E_PLUGIN_ROOT")
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    dir="$root/../$name"
    [ -f "$dir/.claude-plugin/plugin.json" ] || {
      echo "refused: the plugin depends on '$name', which is not a sibling folder of $root" >&2
      return 1
    }
    rm -rf "${copies:?}/$name" && cp -R "$dir" "$copies/$name" || return 1
    E2E_PLUGIN_ARGS+=(--plugin-dir "$copies/$name")
  done < <(jq -r '.dependencies[]? | if type == "object" then .name else . end' "$root/.claude-plugin/plugin.json")
}

# A host keeps the real HOME, for its login, so it also reaches the machine's pr-records and, through
# gh, the operator's GitHub token (`gh auth token` reads it from the keychain, whatever GH_CONFIG_DIR
# says): a record it writes lands in the live records and a status on the forge. PR_RECORDS_DIR moves
# the records into <dir>; GH_TOKEN, which gh and the engine read first, holds a value that is no
# credential, so the forge answers 401 to every call. Both go in the env -i of every host started.
e2e_trial_env() {
  mkdir -p "$1/pr-records" || return 1
  E2E_TRIAL_ENV=("GH_TOKEN=trial-host-no-credential" "PR_RECORDS_DIR=$1/pr-records")
}

# A host the launcher spawns into a tab runs through the operator's login shell, and the launcher
# starts a home server with a short list of variables: neither carries the caller's exports. The
# assignments go in the program the launcher runs as the host (ORCHESTRATOR_HOST_CLI), which sets
# them and execs the real one.
e2e_trial_wrapper() {
  local file="$1" real="$2" assignment
  mkdir -p "$(dirname "$file")" || return 1
  {
    printf '#!/bin/sh\n'
    for assignment in "${E2E_TRIAL_ENV[@]}"; do printf 'export %s=%q\n' "${assignment%%=*}" "${assignment#*=}"; done
    printf 'exec %q "$@"\n' "$real"
  } > "$file" && chmod +x "$file"
}

# The banner's product line reads `<model> · <Brand> <Plan>`: any plan is a subscription, and the
# API billing line anywhere on the screen is not. `$2`, when set, names the one plan accepted
# (escaped, so a name with a dot or a bracket matches itself). The version line above
# it names the program, not a plan, and is not matched: the plan follows the middle dot.
e2e_banner_ok() {
  local brand="$1" plan="$2" screen="$3" plan_re='[A-Z][A-Za-z0-9]*'
  [ -n "$plan" ] && plan_re=$(printf '%s' "$plan" | sed 's/[][\\.*^$(){}?+|\/-]/\\&/g')
  printf '%s\n' "$screen" | grep -qF 'API Usage Billing' && return 1
  printf '%s\n' "$screen" | head -12 | grep -qE "· $brand $plan_re( |$)"
}

# 0 when, on the screen read on stdin, the last reply line below the turn's prompt (the line that
# spells the word's words apart), the host's bullet aside, holds nothing but those words, in their
# order, with at least one left out: « e2e-again » for E2E-ONE-AGAIN.
e2e_dropped_a_word() { # <word>
  awk -v word="$1" '
    BEGIN { spelled = tolower(word); gsub(/-/, " ", spelled) }
    index(tolower($0), spelled) { prompted = 1; last = ""; next }
    prompted && /^[[:space:]]*⏺/ { last = $0 }
    END {
      sub(/^[[:space:]]*⏺[[:space:]]*/, "", last)
      sub(/[[:space:]]+$/, "", last)
      asked = split(tolower(word), want, "-")
      held = split(tolower(last), got, "-")
      j = 1
      for (i = 1; i <= held; i++) {
        while (j <= asked && want[j] != got[i]) j++
        if (j > asked) exit 1
        j++
      }
      exit !(held > 0 && held < asked)
    }'
}

# The reply to a turn typed into a pane, from a model that may drop one of the words asked for:
# the turn then ends within seconds on a reply no wait turns into the word. Only that is asked
# once more, which the output says: the window idle, and the turn's last reply made of the word's
# own words with one or more left out. The word is held as strictly the second time. A turn still
# running, with no reply, on an error or on any other reply is not asked again: it falls.
# The caller defines `wait_reply <pane> <word> <seconds>`, `state_is <pane> <state> <seconds>`,
# `screen_of <pane>` and `ask <pane> <word>`, which types the turn.
e2e_reply_asked_twice() { # <pane> <word> <seconds>
  wait_reply "$1" "$2" "$3" && return 0
  state_is "$1" idle 1 || return 1
  screen_of "$1" | e2e_dropped_a_word "$2" || return 1
  echo "  retry: the turn on $1 ended on a reply that dropped a word of $2; asked once more"
  ask "$1" "$2"
  wait_reply "$1" "$2" "$3"
}

# The user's home servers listen under tmux's default directory: a launcher run by a test lists,
# reads and closes whatever it finds where TMUX_TMPDIR leads. ORCHESTRATOR_TEST_TMUX_ROOT is what
# makes the launcher refuse a socket anywhere else. A test that wants a tmux directory apart makes
# it under OWN_TMUX_ROOT. Whoever calls removes the directory at its end. It sits directly under
# /tmp: a socket's address holds about a hundred bytes, and the platform's temporary directory
# can use most of them. It must exist: tmux falls back to /tmp, saying nothing, when it does not.
own_tmux_root() {
  local made
  made=$(mktemp -d /tmp/ot.XXXXXX) || return 1
  OWN_TMUX_ROOT=$(cd "$made" && pwd -P) || return 1
  unset TMUX TMUX_PANE
  export TMUX_TMPDIR="$OWN_TMUX_ROOT" ORCHESTRATOR_TEST_TMUX_ROOT="$OWN_TMUX_ROOT"
}
