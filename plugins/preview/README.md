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
- `api_relay`: where a request that is no file of the build goes: the value of the variable `from`
  in the checkout's `.env.local`, `.env.development` or `.env`, else the address `to`; either is an
  `http(s)://` address of scheme, host and port only (`https://api.example.com:8443`, no path), the
  only form Caddy relays to. Without it, such a request is answered 404. A catalogue published
  before this check with an api holding a path is refused until that api is cut to its scheme, host
  and port in `run/catalog.json`; publishing the entry again then rewrites it.
- `sweep`: `ps` patterns of the servers and tunnels a session may leave behind.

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

An address already served by a router started elsewhere keeps its state there: run every command with
`PREVIEW_HOME` set to that router's home, or stop that router and publish again from the plugin's
home. `publish` and `up` refuse, writing nothing, when a program other than the home's router listens
on `local`.
