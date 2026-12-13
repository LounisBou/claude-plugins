# preview

One fixed address for every PoC and pull request of a project with a mobile interface. Each build is
published under an id (`185-A`, `171A+175C`, a pull request's number) at
`<base_url>/?poc=<id>`, behind Cloudflare Access (a code sent by e-mail, a 30-day session); the
address alone opens the catalogue of what is published, with each entry's test steps. A banner on
each build shows its id, opens the steps of the screen, and reloads a page left open on an older
build than the one the catalogue serves.

Requires node 22.18 or later, `caddy` and `cloudflared` on the PATH, and, to provision the address,
the `cloudflare` plugin with the account's API token.

## Commands

The launcher is `skills/preview/scripts/preview.sh`; its header lists every command, its output and
its exit codes. `publish` builds the checkout, swaps the build in, writes the catalogue and the
router's configuration, starts the router and the tunnel when they are not running, and prints one
JSON object with each point's link. `steps` replaces an entry's steps with no build, so a validated
point leaves the catalogue at once. Publishing an id again replaces its build; its title and steps
are kept when not given. The build and entry it replaces are kept until the next publication, and
`revert` puts them back, once: what `poc.sh` runs when the screens of a publication fail its check.

A home takes one publication at a time: `publish`, `follow`, `steps`, `revert`, `unpublish` and `up` wait for
one under way, and fail after 10 minutes. A holder that died is taken over.

`follow` keeps an entry up to date with a branch of `origin` (below).

`link` gives a change still being made an address of its own: a Cloudflare quick tunnel (a random
`https://<words>.trycloudflare.com`, new at each start) to the checkout's Vite server, which relays
what is no file of the application to the project's API.

## Configuration

`<checkout>/.claude/preview.json`, or `--config <path>`, kept in the project's own repository. An
example, for a Vite project:

```json
{
  "base_url": "https://preview.example.dev",
  "host": "preview.example.dev",
  "local": "127.0.0.1:8790",
  "access": { "team": "example-team", "account": "example", "policy": { "emails": ["someone@example.com"] } },
  "build": {
    "command": ["node", "node_modules/.bin/vite", "build", "--base={base}", "--outDir={out}", "--emptyOutDir"],
    "env": { "API_URL": "{base_url}" }
  },
  "api_relay": { "from": "API_URL" },
  "sweep": ["node_modules/.phone-link/vite.config.mjs", "cloudflared tunnel --no-autoupdate --url"]
}
```

- `base_url`, `host`: the public address and its host name (a name under a zone of the account).
- `local`: where the router listens on this machine (default `127.0.0.1:8790`); its admin port is
  the next one. A headless check opens a build there with the cookie `poc=<id>`.
- `access`: the Zero Trust team, the Cloudflare account by its name in the `cloudflare` plugin
  (`<NAME>_CLOUDFLARE_API_TOKEN`, `<NAME>_CLOUDFLARE_ACCOUNT_ID`), and the addresses let in.
- `build.command`: run in the checkout without a shell; `build.env` is added to its environment.
  In both, `{id}`, `{out}` (the directory the build writes), `{base}` (`/_poc/<id>/`, the path its
  assets are served under) and `{base_url}` are replaced. The build must leave an `index.html` in
  `{out}`; one that points its API at `{base_url}` has its requests relayed.
- `build.install` (optional): a command `follow` runs in the checkout before the build when the branch
  moved, for the dependencies the new head adds (`["yarn", "install", "--frozen-lockfile"]`). One that
  fails, or is cut after 30 minutes, is tried again at the next look.
- `api_relay`: where a request that is no file of the build goes: the value of the variable `from`
  in the checkout's `.env.local`, `.env.development` or `.env`, else the address `to`; either is an
  `http(s)://` address of scheme, host and port only (`https://api.example.com:8443`, no path), the
  only form Caddy relays to. Without it, such a request is answered 404. A catalogue published
  before this check with an api holding a path is refused until that api is cut to its scheme, host
  and port in `run/catalog.json`; publishing the entry again then rewrites it.
- `sweep`: `ps` patterns of the servers and tunnels a session may leave behind.

## Following a branch

`preview.sh follow --id <id> --checkout <abs path> --branch <name>` looks once at `origin/<name>`. When
its head moved since the last look, it resets the checkout to it, runs `build.install`, and publishes;
else it prints nothing. A head that does not build is not built again: the entry keeps its previous build
until the next head (delete `run/<id>.sha` in the home to try again). The `node` the checkout's `.nvmrc`
pins is used where nvm holds it. **The checkout belongs to the follower**: `git reset --hard` throws its
local work away, untracked files aside (its `.claude/preview.json` can be one). Stop the follower before
`unpublish`ing its id, or its next look publishes it again.

On macOS a LaunchAgent does the looking,
`~/Library/LaunchAgents/<label>.plist`, loaded with `launchctl bootstrap gui/$(id -u) <plist>` and stopped
with `launchctl bootout gui/$(id -u)/<label>`. An installed plugin's directory changes at each update, so
the job asks the host's install record for it at every run:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>preview.follow.my-branch</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>-c</string>
    <string>exec "$(node -p "require(process.env.HOME+'/.claude/plugins/installed_plugins.json').plugins['preview@lounisbou'][0].installPath")/skills/preview/scripts/preview.sh" "$@"</string>
    <string>preview</string>
    <string>follow</string>
    <string>--id</string><string>my-branch</string>
    <string>--checkout</string><string>/abs/path/to/the/followers/checkout</string>
    <string>--branch</string><string>my/branch</string>
  </array>
  <key>StartInterval</key><integer>180</integer>
  <key>RunAtLoad</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>/abs/path/to/follow.log</string>
  <key>StandardErrorPath</key><string>/abs/path/to/follow.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <!-- the directories of node, git, caddy and cloudflared: launchd gives a job none of them -->
    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>GIT_SSH_COMMAND</key><string>ssh -o BatchMode=yes -o ConnectTimeout=20</string>
  </dict>
</dict>
</plist>
```

## A home another tool started

A router already serving the address keeps its state where it was started. Without stopping it, and
with no entry lost, make the plugin's home for that host a link to it, then hand it the plugin's
configuration:

```bash
mkdir -p ~/.claude/preview
ln -s <that home> ~/.claude/preview/<host>
<this plugin>/skills/preview/scripts/preview.sh up --config <preview.json>
```

The home must hold `run/` (catalogue, `Caddyfile`, pids, tunnel token) and `site/`, the plugin's own
layout. `up` reloads the running router, nothing restarts. One link per configuration directory whose
sessions publish. While the home has web files of its own (`web/banner.js`), the router keeps serving
them and the plugin writes neither them nor `run/web`, so the two tools never undo each other. Once the
other tool is retired, move its web files away and run `up` again, in one line, to serve the plugin's:
`mv <that home>/web <that home>/web.retired && preview.sh up --config <preview.json>`.

## How it works

The state of an address lives under `<config dir>/preview/<host>/` (or `PREVIEW_HOME`): `site/<id>`
holds each build, `run/` the catalogue, a copy of the configuration, the router's `Caddyfile`, its web
files, the logs and the tunnel's token. `steps`, `unpublish` and `list` given neither `--config` nor a
checkout read that copy: `PREVIEW_HOME`'s, else that of the one address under `<config dir>/preview/`
(with several, `--config` is required). A Caddy on `local` serves the build the cookie `poc` chooses (`?poc=<id>` sets it),
its files under `/_poc/<id>/`, the catalogue on `/` and `/_preview/`, and relays the rest to the
entry's API, Mercure included. The named tunnel is the only way in, and itself refuses a request
without an Access token. The service worker served in place of each build's own caches nothing.

`provision` creates the Zero Trust organization and its one-time PIN provider when missing, the
Access application, the tunnel and its ingress, then the DNS record through the `cloudflare`
plugin's engine, last, so the address never answers before Access guards it. `destroy` removes the
record, the tunnel and the application; the organization and its PIN provider stay.

`publish` and `up` refuse, writing nothing, when a program other than the home's router listens on
`local`: an address served by a router started elsewhere is adopted as above.
