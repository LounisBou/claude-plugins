# claude-statusbar

A two-line status bar for your terminal coding agent. No network, no credentials; it keeps the
account's quota and plan name, and the plugins each session loaded (below).

```
geonative-api │ ⎇ main* ↑1↓2 {3} │ a-model │ Fix the status bar…
ctx: 26% │ 5h: 47% ▓▓▓▓▓░░░░░ → 2h13 │ 7d: 50% ▓▓▓▓▓░░░░░ → 3d │ +649/-167
```

**Line 1** — current directory · enriched git branch · open PR · model · session name · machine · plan · open questions
**Line 2** — context consumed · 5-hour quota · 7-day quota · lines added/removed. A quota is green under 75 %, orange under 95 %, red with a `⚠` from there.
**Line 3** — only while a quota window, at its pace so far, is used up before it resets. When the
window's projected use at its reset is 150 % of its quota or more, a quarter
of it gone, in red:
`⚠ at this rate the 5h window is exhausted before its reset (at 14:30)`; otherwise as information, without a colour nor the `⚠`:
`at this pace the 5h window ends before its reset (at 14:30)`. It reads the `rate_limits`
the host already sends (the percentage used and the reset; the window is 5 hours or 7 days long) and
nothing else: no call, no file. A window says nothing during its first tenth. It follows `SHOW_USAGE`
and, for the 7-day window, `SHOW_SEVEN_DAY`.

## Install

### From the plugin marketplace

```
/plugin marketplace add LounisBou/claude-plugins
/plugin install statusbar@lounisbou
/statusbar:install
```

That last step is required: `statusLine` is a key in `settings.json` and a
plugin manifest cannot declare it. The command writes it for you.

### Without the plugin system

```bash
git clone https://github.com/LounisBou/claude-plugins.git
cd claude-plugins/plugins/statusbar && ./install.sh
```

`./install.sh --dry-run` shows what would happen without changing anything.

The installer copies two scripts into `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/statusbar/`:
`statusline.sh`, the entry point `settings.json` names, and `statusline-core.sh`, a copy of the
status line. The entry point runs the status line of the plugin install the host records as
active, so a plugin update takes effect without re-running the installer; it falls back to the
copy when no install is found. A `statusLine` another tool wrote is replaced, after a backup in
`backups/statusbar-<timestamp>/settings.json.before`; a command that already carries this
status bar's path (a wrapper) is left alone. `settings.json` is rewritten in one rename, through
its symlink when it is one.

Restart your session to see the bar.


### Upgrade from claude-statusbar (1.x)

The plugin is now named `statusbar`: the host reserves the `claude-` prefix. The status
line itself keeps running through the change, since its entry point finds the active
install under either name.

```
/plugin uninstall claude-statusbar@lounisbou
/plugin install statusbar@lounisbou
/statusbar:install
```

Uninstall the old plugin with `/plugin uninstall` alone, never with its own
`/claude-statusbar:uninstall`, which would remove the installed status line.

## Requirements

- `jq` — the stdin payload is parsed in a **single** `jq` call (each fork costs
  ~5 ms and the bar is rendered continuously)
- `bash` — compatible with bash 3.2, the version macOS ships
- `git` optional — without it the branch segment is simply absent

## Settings

The status line is a shell command that reads `statusline-config.txt` in
`${CLAUDE_CONFIG_DIR:-$HOME/.claude}`, one `KEY=1` or `KEY=0` per line. The file is read as data,
never run: a line with an unknown key or another value is ignored and the key keeps its default.

| Key | Default | Effect |
|---|---|---|
| `SHOW_DIRECTORY` | 1 | current directory name |
| `SHOW_BRANCH` | 1 | git branch |
| `SHOW_GIT_STATUS` | 1 | `*` when dirty, `↑n↓n` ahead/behind, `{n}` stashes |
| `SHOW_PR` | 1 | number and state of the open PR |
| `SHOW_MODEL` | 1 | model name |
| `SHOW_SESSION_NAME` | 1 | session name set with `/rename` |
| `SHOW_CONTEXT` | 1 | context consumed, turns red at ≥ 80% |
| `SHOW_CONTEXT_TOKENS` | 1 | tokens next to the context percentage (`296k`, or `296k/300k` against the gate in an orchestration session: one named `Orch:`, `Work:`, `Review:`, `Audit:` or `Coord:`) |
| `SHOW_USAGE` | 1 | 5-hour quota |
| `SHOW_SEVEN_DAY` | 1 | 7-day quota |
| `SHOW_PROGRESS_BAR` | 1 | ten-block bar |
| `SHOW_RESET_TIME` | 1 | reset deadline |
| `RESET_COUNTDOWN` | 1 | `1` = `2h13`, `0` = absolute time/date |
| `SHOW_LINES_CHANGED` | 1 | `+added/-removed` |
| `SHOW_MACHINE` | 1 | machine name (`hostname -s`), after the session name |
| `SHOW_PLAN` | 1 | Claude plan of the account (`planDisplayName`, else Pro / Max from `organizationType`), after the session name, as `<plan> - Compte 1` for `~/.claude`, `<plan> - Compte 2` for `~/.claude-bis` (followed by `⚠ même connexion que le 1`, or `2`, when both are signed in to one account), the plan alone for another configuration directory |

Or in session: `/statusbar:config hide the session name`.
`/statusbar:config` alone lists the current values.

### Settings menu

On a host that loads plugin modules, the same sixteen settings are rows in the
host's `/config` menu, and `/statusbar:install`,
`/statusbar:uninstall` and the bare config command answer without a
model turn.

The status line stays a shell command, because the host runs it from
`settings.json` and a module cannot replace it. The shell command cannot be
handed a plugin's options, so the file stays the source it reads:

- a setting you change in `/config` is written into the file, and wins over a
  hand edit of the same key;
- a setting you never changed in `/config` leaves its line alone, so an existing
  file keeps working as it was;
- on a host that does not load modules, or under a non-interactive run, edit the
  file or use the command above. Nothing else changes.

## Migrating from a session-cookie install

**If your status bar keeps asking for a web session cookie on every start,
`install.sh` fixes that.**

An earlier generation of this script fetched the 5-hour quota by calling the
vendor's web API with a session cookie, and a `SessionStart` hook reopened an
input dialog as soon as that cookie looked dead. Two facts make the whole
arrangement obsolete:

1. **The data is native.** The host puts `rate_limits.five_hour` and
   `rate_limits.seven_day` straight into the JSON it sends to the status line
   on stdin, with `resets_at` as a Unix epoch. No secret is needed.

2. **The validity check could never have worked.** That web API sits behind a
   bot challenge: it answers `HTTP 403` carrying `cf-mitigated: challenge` to
   any non-browser client — **with a valid cookie exactly as with a bogus
   one**. The code treated `403` as `401`, i.e. "session expired". The verdict
   was structurally always the same, the cookie was never actually evaluated,
   and the dialog came back indefinitely. The giveaway symptom: clicking
   "Cancel" breaks nothing, because the quotas had already stopped depending
   on that cookie.

`install.sh` strips the offending `SessionStart` hook from `settings.json`
(preserving every other hook) and **moves** — never deletes — the fetcher
script, the credentials file and the associated cache files into
`~/.claude/backups/statusbar-<timestamp>/`.

That folder holds your old session cookie. Delete it whenever you like, and
revoke the cookie by signing out on the web if it matters to you.

## How it works

Most values come from the JSON payload the host sends on stdin, read by one `jq` call. The one
command run on the repository is a single
`git status --porcelain=v2 --branch --show-stash`, which yields branch,
cleanliness, ahead/behind and stash count in one shot; `hostname -s` names the machine and `date`
formats the reset times. The `git status` runs with
`GIT_OPTIONAL_LOCKS=0`, so the bar never takes the index lock an agent beside it may need.

In an orchestration session, the context segment shows the tokens against the
orchestrator's context gate, read from the session's measure file the orchestrator plugin
writes (`docs/contracts.md` of the repository, « Measure file »).

While the operator's voie rapide is on for an orchestration, line 1 of its orchestrator's session
says `fastlane`, read from the session's shown file the orchestrator plugin writes
(`docs/contracts.md` of the repository, « To-do list »).

Where the plugins run from a deploy directory, line 1 ends with `⟳ /reload-plugins` while the session
runs older plugins than the installed ones and the orchestrator plugin's automatic reload of them
failed: the hooks module records what the session loaded
(`<config dir>/statusbar/loaded/<session id>`), and the script compares it with the deploy's
`current` link and reads the orchestrator's reload record (`docs/contracts.md` of the repository,
« Reload record »).

When the orchestrator plugin runs on the machine, line 1 of an orchestration session ends with `✋ N`
(red, `✋ N (U urgent)`, once U of the N are urgent): the operator's open questions
(`docs/contracts.md` of the repository, « Round files » and « `deck.json` »). Each session counts
**its own**: an `Orch:` or `Audit:` session counts the open questions to the operator that it asked, read
from the round's files under the orchestrator's state directory (`round/<id>.json`; the directory and
the rule are core's, `round-reader.json`): the asker is the session by name (a successor keeps its
predecessor's), else by id. Another orchestration's questions are not counted. The files are live, so
the count is never stale. A `Coord:` session, which watches every orchestration, shows the machine's
total, the `round` of the machine's `deck.json`; when its stamp is older than the contract's bound
(`deck-reader.json`), the deck is stale: the last count it holds shows marked `✋ N?`, dimmed, or red
with `(U urgent)` while one is urgent. Any other session, a brand-new one included, shows nothing.
Nothing shows when none is open, when the round is empty or absent, or, for a coordinator, when the deck
is absent or torn, of another version, or stamped ahead past the bound. The files are only read.

When the orchestrator's state directory exists, each payload carrying `rate_limits` also writes the
account's quota to `<state>/quota/<accountUuid>.json` (`docs/contracts.md`, « Quota file »): the
quota is the account's, and the payloads are the only place the host shows it. The account is the
`oauthAccount.accountUuid` of the host's `.claude.json`, read once per refresh (a marker beside the
quota files answers the renders between). The file is rewritten when a figure changes, or when it is
a refresh old (`refresh_seconds` of `quota.json`); the line drawn and the exit status are the same with or without it.

Reset times are formatted with BSD `date -r`, else GNU `date -d @…`, so they show on macOS and
Linux alike.

Two implementation details are worth knowing before editing the script:

- **The jq field separator is `0x1F`, not a tab.** Tabs belong to IFS
  *whitespace*: bash collapses consecutive tabs, so two empty fields in a row
  would silently shift every field after them.
- **`current_dir` is read last.** `read` assigns the remainder of the line to
  its final variable, so a missing field elsewhere cannot corrupt it.

The quota shows `Usage: ~` while `rate_limits` is absent: that field only
appears after the session's first API response, and only for subscription
accounts.

## Tests

```bash
./tests/run-tests.sh      # the status line, install and uninstall, then the hooks module's tests
claude plugin test .      # the hooks module (the /config rows and the commands), inside the host
```

No network: nominal render, missing or partial quotas, the context and quota
warning thresholds, the gate in each kind of orchestration session, the
consecutive-empty-fields regression, disabled and malformed settings,
clean/dirty/absent git repository, empty or invalid stdin, install and
uninstall against a scratch configuration directory, plus a check that no
session cookie and no network call survive anywhere — including under a
pristine `HOME`.

## Uninstall

```bash
./uninstall.sh          # or /statusbar:uninstall
```

It removes this status bar's `statusLine` (only its own path when another tool wrapped it, and
nothing when the key is another tool's) and the installed scripts; the settings file and the
backups stay.

## License

MIT
