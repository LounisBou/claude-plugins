---
name: github-curl
description: |
  Use when making GitHub API calls and the mcp__github__gh tool is not in the
  tool list (a session where mods do not load: claude -p, an older Claude Code).
  Runs the same Python standard-library engine from Bash: pull requests, review
  threads, comments, reviews, metadata, issues and image attachments.
  WHEN: a GitHub API call is needed and mcp__github__gh is unavailable.
  WHEN NOT: mcp__github__gh is available (use it), or a non-GitHub API.
---

# github-curl

When the `mcp__github__gh` tool is listed, use it instead: it takes the same
subcommands as JSON and needs no shell quoting.

Otherwise, run the engine from Bash. Check the prerequisites first and stop on a
non-zero exit:

```bash
bash "${CLAUDE_PLUGIN_ROOT}/scripts/preflight.sh"
```

Then:

```bash
GH="${CLAUDE_PLUGIN_ROOT}/engine/gh.py"

PR=$(python3 "$GH" pr-get --format pr-number)
python3 "$GH" pr-threads "$PR" --format thread-summary
```

Subcommands, formatters and exit codes: `${CLAUDE_PLUGIN_ROOT}/engine/REFERENCE.md`.
Its tables give the CLI arguments (`<pr>`, `--body-file P`); its "Calling" section is the
tool's JSON form, not this route's.

A text body travels by file (`--body-file`), never as an argument. Before writing a text, read its rules
in `${CLAUDE_PLUGIN_ROOT}/engine/writing/`: `commits.md` for a commit message,
`pull-requests.md` for a pull request title or description (and `security-updates.md`
when it fixes advisories), `comments.md` for a comment, review or reply, each with
`references.md`.
