# dashboard

The orchestrator's supervision panel, on a phone or a desktop: the same tabs in the same order (Sessions,
Questions, Réponses, Décisions, Demandes), the same entries and words, and one more, Rapports. An entry
shows what the panel's card shows; a tap opens its detail. One line of quick figures heads Sessions. The pages follow the files as they change, and
install on a phone's home screen.

It reads the orchestrator's data root and writes nothing: the server answers `GET` and `HEAD` alone. It
is a proof of concept of the look and the navigation. The panel's buttons (answer, merge, close) are not
there, and what another machine keeps to itself (its merges, trials and requests) is named as not shown.

Requires node 22.18 or later. No dependency.

## Run

```
node --experimental-strip-types plugins/dashboard/server/main.ts [--port 8795] [--root <data root>]
```

It listens on 127.0.0.1 and refuses a request that names another host. Without `--root`, the data root is
the orchestrator's (`ORCHESTRATOR_STATE_DIR`, `data-root.json`).

## Parts

- `server/state.ts`: the files read into one snapshot, through the parsers the orchestrator uses (`core/`),
  one module for each part: `sessions.ts`, `waiting.ts` (questions and decisions), `requests.ts`, `records.ts`.
- `server/server.ts`: the pages, each tab's entries as JSON, and `/api/events`, which says that something shown changed.
- `web/`: the pages. `lib/` and `app.js` are the engine, the same under every look; `ui.js` and `style.css` are the look.
- `build.sh <out> <base>`: the pages as a static build for the `preview` plugin (`.claude/preview.json`),
  the server relayed behind them. Its files' addresses change with their content, and no service worker is
  installed there: that address is shared with other projects.

## Tests

`tests/run-tests.sh`. The browser part (`tests/e2e.py`) runs where Python's Playwright has its Chromium
and says so when it is skipped. `node tests/fixture.ts <directory>` writes the invented data root the
tests and the screenshots use.
