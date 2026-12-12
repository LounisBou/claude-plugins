---
name: preview
description: Use when a build of a project with a mobile interface (a PoC variant, a pull request) must be opened on a phone at the project's fixed preview address - publishes it under an id with its test steps, replaces its steps, unpublishes it, or lists what is served.
---

# preview

```bash
<this skill's directory>/scripts/preview.sh publish --id <id> --checkout <abs path> [--steps <abs path>] --json
<this skill's directory>/scripts/preview.sh steps --id <id> --steps <abs path> --config <path>
<this skill's directory>/scripts/preview.sh unpublish --id <id> --config <path>
<this skill's directory>/scripts/preview.sh list --json --config <path>
```

The project's `.claude/preview.json` gives the address, the build and the API (README). Steps:
`## <POINT> <title> — <path?demo=…>`, then `- <gesture> : <expected result>` lines. Give the
operator the `points` links `publish` prints, never an address built by hand.
