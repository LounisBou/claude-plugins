---
description: Install or update the two-line status bar
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/install.sh:*), Read
disable-model-invocation: true
---

Run `${CLAUDE_PLUGIN_ROOT}/install.sh` and report its output to the user.

Nothing is deleted: migrated files are moved to
`${CLAUDE_CONFIG_DIR:-$HOME/.claude}/backups/statusbar-<timestamp>/`.

Once it finishes, tell the user to restart their session for the bar to appear.

$ARGUMENTS
