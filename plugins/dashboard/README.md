# dashboard

The supervision on a phone or a desktop: one card per orchestration, and behind it its open rows, pull
requests, goals, questions, to-dos and reports, as the orchestrator's files say them. The pages follow
the files as they change, and install on a phone's home screen.

It reads the orchestrator's data root and writes nothing: the server answers `GET` and `HEAD` alone. It
is a proof of concept of the look and the navigation; what it does not do yet: answer a question,
launch a row, read the rows of another machine (its pull requests, questions and to-dos are shown).

Requires node 22.18 or later. No dependency.

## Run

```
node --experimental-strip-types plugins/dashboard/server/main.ts [--port 8795] [--root <data root>]
```

It listens on 127.0.0.1 and refuses a request that names another host. Without `--root`, the data root is
the orchestrator's (`ORCHESTRATOR_STATE_DIR`, `data-root.json`).

## Parts

- `server/state.ts`: the files read into one snapshot, through the parsers the orchestrator uses
  (`core/`). A row that cannot be read is counted and said on its page, never left out in silence.
- `server/server.ts`: the pages, the snapshot as JSON, and `/api/events`, which says that something shown changed.
- `web/`: the pages. `lib/` and `app.js` are the engine, the same under every look; `ui.js` and `style.css` are the look.
- `build.sh <out> <base>`: the pages as a static build for the `preview` plugin (`.claude/preview.json`),
  the server relayed behind them.

## Tests

`tests/run-tests.sh`. The browser part (`tests/e2e.py`) runs where Python's Playwright has its Chromium
and says so when it is skipped. `node tests/fixture.ts <directory>` writes the invented data root the
tests and the screenshots use.
