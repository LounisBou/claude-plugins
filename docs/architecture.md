# Architecture

How the repository is built, and the rules that keep it from drifting. The conventions every
change follows are in `conventions.md`; the formats plugins share are in `contracts.md`; each
decision that shaped this file, with its reason, is under `decisions/`.

## The parts

```
.claude-plugin/marketplace.json   the catalogue: authored header, generated plugin list
packages/core/                    the shared library: paths, store, deadlines, session names, the shell
                                  reader, shared environment names, the plugin locator, the pinned
                                  Playwright's install, and the typed contracts (the method's
                                  formats, PR records, readiness, the orchestration's
                                  measure file, gate, launcher line and ListAgents reading)
plugins/<name>/                   one installable plugin per directory, named as its manifest
scripts/                          the repository's own tooling, strict TypeScript, tested
evals/outcome/                    the outcome evals' cases and spend caps, read by scripts/outcome.ts
ci/plugins.json                   where each plugin's suite blocks the build
ci/prompts.json                   the prompt budgets and the duplicate ceiling
ci/scenarios.json                 what each kind of session loads, summed by `npm run context`
.github/workflows/ci.yml          the one workflow: the repository rules, the plugin suites, then `ci`,
                                  the one check GitHub requires (core's readiness contract)
docs/                             architecture, conventions, contracts, migration, objectives, decisions, specs
```

A plugin is the unit of installation, versioning and release. The repository is the unit of
change: a change that crosses plugins is one pull request.

## Layers and the direction of dependencies

```
            host (Claude Code: events, tools, sessions)
                              ▲
   packages/core   ◀──────────┤   knows no plugin
        ▲                     │
        │      plugins/method ◀── implement, orchestrator
        │      plugins/github ◀── norms, pr-review, orchestrator
        │      plugins/orchestrator ◀── bugs-bot, implement
        │      plugins/cloudflare ◀── preview
        └───── bugs-bot, cloudflare, drift, github, implement, learning, norms, orchestrator,
               pr-review, preview, statusbar, telemetry (a copy in core/)
```

- `core` depends on the host's API and on nothing in `plugins/`.
- A plugin depends on `core`, and on another plugin only through that plugin's published
  contract (`contracts.md`) and a dependency declared, with a version range, in its manifest.
- The edges above are the dependencies the manifests declare. statusbar, cloudflare, telemetry, learning, drift and method depend on no plugin (learning reads the journals the others write through the contract in `contracts.md`).
- The graph is acyclic. A plugin never imports another plugin's source and never reads another
  plugin's private state.

These rules are checked by `npm run deps`, not by review: a dependency on a plugin of this
repository is declared `{ "name", "marketplace": "lounisbou", "version": ">=a.b.c" }`, its range
holds for that plugin's current version, the graph has no cycle, and no TypeScript file
imports a path outside its plugin. A dependency from another catalogue may omit its range.

## One method, many roles

The lifecycle, the definition of done and the artifact formats belong to the `method` plugin
(decision 0008). The others are roles in it and point at it: implement runs it alone, the
orchestrator runs it with implementer sessions for work ending in a pull request, norms and
pr-review supply reviews to github's ready gate, bugs-bot turns
reports into its inputs, statusbar shows a session's context against the orchestrator's gate.
cloudflare stands outside it, and preview, which serves a project's PoCs and pull requests at one address, beside it; telemetry observes every role and changes only what it has archived (the files of closed rows, below the orchestrator's module directory, removed once the logs repository holds them); learning reads what the roles journal and changes none.

A session of no role is primary or secondary (the operator's words, 2026-12-25). A primary one is a
session he starts, or one started on his order. A secondary one is started by a primary as an
agent: for a task of its own, to help it, for a review. A secondary is under its primary's
tutelage, which means the primary starts it and ends it, and says nothing of whom it obeys. The
place says which it is: a primary has a tmux server of its own, or a tab of the app, and the
sessions it launches are windows of its server, past window 0 (or the windows of its agents'
server when it runs in a tab). One the coordinator starts on his order for new work, tied to no
session and to no orchestration already there, is a primary. What follows: a secondary ends itself
at rest and comes up without remote control, as a worker does; a primary is ended by no rule and
comes up under remote control when the launcher starts it again, as a coordinator, an orchestrator
and an auditor do. Two gaps on 2026-12-25: the rest rule still reads who launched a session in the
launcher's chains, not in its place; and the launcher has no path that starts a primary session of
no role on his order from another session (`spawn --open` is an orchestrator's), so such a session
is launched as a secondary of its caller.

## Packaging

The host installs a plugin by copying its directory into its cache: nothing outside
`plugins/<name>/` exists at run time. `core` therefore reaches each plugin as a generated copy
in its `core/` directory, written by `npm run core` and checked identical to the source by CI
(decision 0002). A plugin imports `../core/<module>.ts`; nobody edits the copy. The copy holds only
what the plugin uses: the modules its TypeScript imports from `core/` and the modules those import,
and each of core's JSON contracts a file of the plugin names (`orchestration.json` read by a shell
or Python script). A new import, then `npm run core`, brings the module in.

## State

Each plugin owns one state directory under the host's configuration directory and writes it
only through `core`'s store, which locks and writes atomically. A file another plugin or an
outside program reads (`deck.json`, the measure file) is a contract: typed in `core`,
versioned, written in one rename by its owner alone.

The orchestrator's state has two roots (core's `orchestration.ts`): the protected one under the
configuration directory, for what runs or is trusted, and a data root the protected root's
`data-root.json` places, for what any session writes. Nothing read from the data root decides what
runs, but for one bounded exception: a remote orchestrator's row picks which view the coordinator
opens, among the destinations the protected root maps and the sockets of a home server's shape.
`plugins/orchestrator/docs/state.md` gives each file its root.

## Tools installed once per machine

A heavy tool several plugins may drive (a browser and its test runner) is never a dependency of
the repository's `package.json` nor of a plugin: the host copies a plugin into its cache, where
an install would be repeated per plugin and per version, and lost on each update. `core` pins its
version in one constant and installs it once per machine under the host's configuration
directory, in a directory named by the pin, outside every plugin's cache; a plugin locates it
through `core` and names its own install command when it is missing.

- Playwright: `packages/core/src/playwright.ts`, `PLAYWRIGHT_VERSION`; `@playwright/test` and its
  Chromium headless shell in `<config dir>/playwright/<version>/` (the browser under `browsers/`,
  through `PLAYWRIGHT_BROWSERS_PATH`); a marker written last tells a complete install from a
  half-done one, which is removed and redone. Installed by `/drift:install`, which the continuous
  deploy runs itself (« Continuous deploy »).

The pin is raised in that constant, with the integrity the registry publishes for each package it
installs (`PLAYWRIGHT_PACKAGES`, read with `npm view <name>@<version> dist.integrity`): the install
writes them into a lockfile and runs `npm ci`, which refuses a tarball of another hash. Then
`npm run core`: every plugin carrying core ships the change, and the next release pull request
raises its version. Once released, the next install lands beside the old one, and the CI cache
keyed on the module installs the new one. An old version's directory is removed by hand.

## Languages

TypeScript, strict, for every hook, module and tool. Python is kept where an engine already
lives in it (the github and cloudflare engines, bugs-bot, pr-review's comment triage and its github
resolver, the orchestrator's routing reader and its PoC browser) and for the orchestrator's iTerm2
adapter, the one API that exists only in Python, and for the relays of a remote view, which need a
terminal of their own that only Python's standard library gives with no dependency. Bash is limited to entry points
(`install.sh`, `tests/run-tests.sh`) with no logic of their own, the status bar apart: its status
line and its installer are shell. A rule is written in ONE
language; when another language needs it, it reads it as data, never as a re-implementation
(decision 0003).

## Release

A plugin's version lives in its `plugin.json`; the catalogue is generated from it. A pull request
raises no version. The release pull request (`npm run release`) raises the version of every plugin
changed since its last release, because the host caches by version; a plugin already raised by that
pull request keeps its version on a re-run, and one that carries its own `marketplace.json` (the
orchestrator) has it raised with its manifest.
A release runs at the end of each merge wave, and at least daily.
A release is its merge: the host installs the version the catalogue names, and no tag is made.
Once the release is installed on a machine, a new session loads it; a running session keeps the
version it loaded until its module reloads the plugins in place (« Continuous deploy », below).
The release pull request also asks the operator whether to re-run the outcome measure (cap
`measure` of `evals/outcome/caps.json`) when its monthly run falls due or a learned method change
awaits its proof, not at each minor version (`docs/specs/learning-design.md`, question 4); nothing
runs without their yes.

## Continuous deploy

A machine may run every green commit of `main` rather than the last release: `npm run deploy`
installs the newest commit whose `ci` run for a push to `main` succeeded; the usage, the layout
under `<config dir>/deploys/` and what is kept are the header of `scripts/deploy.ts`. The host
reads a plugin of a directory marketplace in place, so each commit is extracted once into a
directory of its own, never changed after, its manifests' versions stamped with the commit, and
the marketplace is pointed at it, in the configuration directory that owns the `plugins` and in
every `<owner>-*` sibling whose `plugins` is a link to them, whichever runs the deploy (a config that cannot be pointed fails the
run, named): a new session reads the new directory, and a running coordinator, auditor, resident worker, session
with no role or orchestrator whose generation has lived asks the host to reload the plugins at the end
of its turn, or at the module's next beat while it rests idle, once an install changes a file it runs
(the orchestrator's README, « newer version »); a worker keeps the one it loaded. `--rollback` points back at the commit installed before; `--status` prints the
installed commit in one line, and `installed.json` is what another machine reads (`contracts.md`).
Run every 5 minutes by the machine's scheduler, from the installed tree itself (a commit whose own
`deploy.ts --status` fails is refused before `current` moves), its output and errors kept in a
log, which every run writes to, no-op runs included. The script is the one deploy mechanism and
the scheduler only calls it: on Linux, cron:

```
*/5 * * * * PATH=<node, git, gh and claude> node --experimental-strip-types --no-warnings ~/.claude/deploys/lounisbou/current/scripts/deploy.ts >>~/.claude/deploys/lounisbou/deploy.log 2>&1
```

On macOS, a LaunchAgent runs the same command, in `~/Library/LaunchAgents/<label>.plist`, `<label>`
being the `Label` below (launchd expands no `~` and gives a job a minimal `PATH`, so both are
written out; replace every `<…>` placeholder), loaded with
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist`. The marketplace update,
the plugin updates and the choice of the commit are all `deploy.ts`'s own steps. `npm run deploy`
runs by hand first: it creates the `deploys/lounisbou/` directory the log goes in, which launchd
does not create, whatever it finds, and `current` only once it has installed a green commit of
`main` (with none yet it says so and leaves no `current`, so the agent has nothing to run until a
later run installs one).

At each run, no-op runs included (a machine's settings change without a commit here), every plugin
of the marketplace that the `settings.json` of the deploy's configuration directory enables and the
host does not have at the user scope is installed, when the installed commit carries it; a failed
install, one the host's list does not show afterwards included, leaves the deploy pending, like a
failed update. A `settings.json` that cannot be read installs nothing and fails the run, which
leaves nothing pending: the commit and the updates go on.

How `settings.json` reaches a machine: each run but a rollback first pulls the repository of the
configuration directory that owns the `plugins`, when that directory is one, on the branch it is on:
what `git pull --autostash` does on a fast-forward, by steps of its own
(`scripts/lib/config-pull.ts` has them and the cases), its local changes kept. Every refusal, a
conflict with those changes among them, comes before any file, the index or the stashes are written.
The local changes are then set aside in one stash entry, named by the deploy and the commit pulled: a
failure after that resets nothing, keeps the entry and names it, and no later run pulls until it is
dropped, the files lacking the local changes until someone applies it. A refusal or a failure is said
in one line as the run's failure, holds back nothing else of the run, and the next run says it again
or tries again.

Of the plugins' `install.sh`, which set up what the host's plugin update does not, `deploy.ts` runs
only those its `INSTALL_STEPS` lists, each one asking nothing and writing no setting: drift's, for an
enabled and installed drift, while the Playwright it pins is not installed whole, in the directory
that owns the `plugins` (a sibling links to it when its launcher next starts). It runs after the
plugins, the deploy's lock released, under a lock of its own: while it runs, however long, another
run deploys and rolls back, and starts no second one (a scheduler that starts no run while one is
running, as launchd does, waits for its deadline). A rollback runs none. A failure holds no plugin
back, is the run's last failure, kept while the step is still to run, and is retried by the next
run. The others are not run (the orchestrator's state directory and short commands, the status bar's
copy of its script in the config directory; github's and pr-review's sign in). Two copies it does keep
current itself: at each run, no-op runs included, it
writes the installed tree's status line launcher (`plugins/statusbar/statusline/launcher.sh`) over
`<config>/statusbar/statusline.sh`, and the script the launcher falls back on (`statusline.sh`) over
`<config>/statusbar/statusline-core.sh`, in every configuration directory sharing the plugins, where that
file exists and differs (atomically, mode 755, through a link to its target, `settings.json`
untouched), since `settings.json` runs the launcher's copy and no plugin update reaches either. A machine that
has run the rest keeps them current by running it again after each deploy: the `install.sh` of the installed tree, `bash ~/.claude/deploys/lounisbou/current/plugins/<name>/install.sh`
for `orchestrator` and `statusbar`, idempotent, as its own job on the same period (a second
LaunchAgent or cron line) or by hand. The agent below is `deploy.ts` alone:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.example.claude-plugins-autodeploy</string>
  <key>ProgramArguments</key>
  <array>
    <string><path of node></string>
    <string>--experimental-strip-types</string>
    <string>--no-warnings</string>
    <string><home>/.claude/deploys/lounisbou/current/scripts/deploy.ts</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string><home></string>
    <key>PATH</key><string><dir of node>:<dir of gh>:<dir of claude>:/usr/bin:/bin</string>
  </dict>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string><home>/.claude/deploys/lounisbou/deploy.log</string>
  <key>StandardErrorPath</key><string><home>/.claude/deploys/lounisbou/deploy.log</string>
</dict>
</plist>
```

The last failure is also kept in `installed.json` until a run succeeds, and `--status` prints it.

The first run moves the marketplace from its GitHub source, which follows `main` green or not,
to the directory; `claude plugin marketplace add LounisBou/claude-plugins` moves it back. The
release still raises the versions other machines install.

## What CI holds

| Check | Source of truth |
|---|---|
| strict types | `tsconfig.base.json`, coverage ratcheted in `tsconfig.json` |
| tests of the tooling, of core and of the plugins' strict scripts, with the coverage floor | `npm test` (`scripts/**/*.test.ts`, `packages/*/src/**/*.test.ts`, `plugins/*/skills/*/scripts/**/*.spec.ts`) |
| dependencies declared, acyclic, no import across plugins, shared variables named in core | `npm run deps` |
| no committed permission grant, every installer rule listed | `npm run permissions`, `contracts.md` |
| every copy of core matches the source | `npm run core -- --check`, `packages/core/src` |
| catalogue matches the manifests | `npm run marketplace -- --check`, `plugins/*/.claude-plugin/plugin.json` |
| every changed plugin's version raised (the release pull request, not run by CI) | `npm run version-bump -- <last-release-ref>`, the same manifests against the last release |
| prompt budgets and duplicates against their ceilings, and the balance: the prompt tokens gained or lost since the last release (a report: a warning and the run's summary, never a red check; a line of the weekly report) | `npm run prompts`, `ci/prompts.json` |
| no plugin's prompt tokens higher than at the pull request's merge base (a red check on a pull request) | `npm run prompts -- --growth <base>` |
| tokens by scenario, and the pull request's difference (a report in the run's summary, a warning when the script fails) | `npm run context`, `ci/scenarios.json` |
| rules a prompt states that nothing holds (a report in the run's summary; a line of the weekly report) | `npm run rules` |
| the release prints the balance, then raises every changed plugin and lowers the prompt budgets in one commit | `npm run release`, `scripts/release.ts` |
| every plugin's suite | `plugins/<name>/tests/run-tests.sh`, blocking per `ci/plugins.json` (`npm run plugin-matrix`) |
| each plugin's Python held to its coverage floor, lines and branches together, measured per plugin over every Python process its suite starts; a suite split in parts (the orchestrator's Linux shards) is measured only in the cell that runs it whole | `scripts/python-coverage.ts`, `ci/python-coverage.json` |
| the repository rules and every blocking cell passed, as one check the default branch requires (`/github:protect apply ci`, once that job runs on `main`) | the `ci` job, named by `packages/core/src/readiness.ts` |

What runs when (a pull request, the release, a push to `main`, the night) is the table at the head of
`scripts/plugin-matrix.ts`.

A push to `main` skips what its tree already passed. The merge of a pull request is usually the very
tree its `pull_request` run tested; `scripts/tested-tree.ts` finds that run (green, on the pull
request's head), reads the merge commit its checkout fetched, and when that commit's tree equals the
pushed tree, `main` leaves out the repository rules and the Linux cells that run passed. It runs
everything else: a tree that differs (`main` moved and the merge is another tree), a run that failed
or is gone, a cell the pull request did not run, and any lookup that fails. The `ci` check still
reports on `main`: a skipped step is a passed job, and a matrix with no cell left runs the cell
without a suite. It makes the push to `main` a net for what no pull request tested, not a second run
of what one did.

A push to `main` also runs only the plugins its merge commit changes (its diff against its first
parent): a change of `packages/core` or `ci/` runs every plugin but drift, which a push to `main` never
runs, a merge that changes none runs the cell without a suite, and a diff git cannot read runs every
plugin but drift and says so. The night keeps every
plugin on macOS, three jobs at a time: asked for all at once, the forge's macOS runners served a few
and dropped the rest unrun, which read as a red night with no suite failing. The weekly report says,
of a night that is not green, how many jobs failed and how many got no runner.
