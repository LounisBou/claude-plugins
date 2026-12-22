# claude-plugins

LounisBou's Claude Code plugins, in one repository: each plugin is installed, versioned and
released on its own, and every change that crosses plugins is one pull request.

| Plugin | What it does |
|---|---|
| [method](plugins/method) | The development method every role follows: the lifecycle, the definition of done, the report, plan and question formats. |
| [orchestrator](plugins/orchestrator) | One session supervises implementer sessions: briefs, evidence-based reviews, rotation, succession, terminal tabs, a context gauge. |
| [github](plugins/github) | The GitHub API as a native tool: pull requests, reviews, comments, labels, issues, records. |
| [norms](plugins/norms) | Evidence-based code norms: review agents, a conformity check, rules learned from review threads. |
| [pr-review](plugins/pr-review) | Interactive pull request review: walkthrough, comment processing, a review-fix loop. |
| [implement](plugins/implement) | A single-session feature lifecycle: design, phases, check, close. |
| [statusbar](plugins/statusbar) | A two-line status bar read from the host's own payload. |
| [bugs-bot](plugins/bugs-bot) | A resident agent relaying testers' bug reports from Telegram and Slack. |
| [cloudflare](plugins/cloudflare) | Cloudflare and Caddy operations from a native tool, with backups. |
| [telemetry](plugins/telemetry) | What every session does, as redacted JSON lines, and the weekly report read from them. |
| [learning](plugins/learning) | Reads the learning journals the plugins write: refusals per guard code, findings by severity. |
| [drift](plugins/drift) | Proves that a change meant to change nothing changed nothing: two refs built and compared. |
| [preview](plugins/preview) | One fixed address for the PoCs and pull requests of a project with a mobile interface. |

**Status: in service.** The operator's machines install the plugins from this repository's
catalogue, each merge on `main` deployed once its CI is green (`docs/architecture.md`,
« Continuous deploy »). What the repository aims at is `docs/objectives.md`.

## Reading order

1. `docs/architecture.md` — the parts, the direction of dependencies, packaging, state.
2. `docs/conventions.md` — the rules every change follows.
3. `docs/contracts.md` — what plugins share, and who owns it.
4. `docs/migration.md` — how this repository replaces the former ones.
5. `docs/decisions/` — why.

## Working here

```bash
npm ci
npm run typecheck                     # strict TypeScript
npm test                              # the repository's tooling
npm run marketplace                   # regenerate the catalogue from the manifests
npm run core                          # rewrite each plugin's copy of core from packages/core/src
plugins/<name>/tests/run-tests.sh     # one plugin's suite
```

What exists to verify a change, none imposed, is listed in `CLAUDE.md`.

## License

MIT
