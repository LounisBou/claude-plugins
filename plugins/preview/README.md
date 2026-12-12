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
are kept when not given.

`link` gives a change still being made an address of its own: a Cloudflare quick tunnel (a random
`https://<words>.trycloudflare.com`, new at each start) to the checkout's Vite server, which relays
what is no file of the application to the project's API.

## Configuration

`<checkout>/.claude/preview.json`, or `--config <path>`. The front-office's:

```json
{
  "base_url": "https://preview.geonative.dev",
  "host": "preview.geonative.dev",
  "local": "127.0.0.1:8790",
  "access": { "team": "geonative", "account": "geonative", "policy": { "emails": ["<the operator's address>"] } },
  "build": {
    "command": ["node", "node_modules/.bin/vite", "build", "--mode=web", "--base={base}", "--outDir={out}", "--emptyOutDir"],
    "env": {
      "APP_ENV": "web",
      "VITE_API_BASE_URI": "{base_url}",
      "VITE_MERCURE_HUB": "{base_url}/.well-known/mercure",
      "VITE_SENTRY_DSN": "",
      "VITE_GOOGLE_TAG_MANAGER_ID": "",
      "SENTRY_AUTH_TOKEN": ""
    }
  },
  "api_relay": { "from": "VITE_API_BASE_URI" },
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
  in the checkout's `.env.local`, `.env.development` or `.env`, else the address `to`. Without it,
  such a request is answered 404.
- `sweep`: `ps` patterns of the servers and tunnels a session may leave behind.

## How it works

The state of an address lives under `<config dir>/preview/<host>/` (or `PREVIEW_HOME`): `site/<id>`
holds each build, `run/` the catalogue, the router's `Caddyfile`, its web files, the logs and the
tunnel's token. A Caddy on `local` serves the build the cookie `poc` chooses (`?poc=<id>` sets it),
its files under `/_poc/<id>/`, the catalogue on `/` and `/_preview/`, and relays the rest to the
entry's API, Mercure included. The named tunnel is the only way in, and itself refuses a request
without an Access token. The service worker served in place of each build's own caches nothing.

`provision` creates the Zero Trust organization and its one-time PIN provider when missing, the
Access application, the tunnel and its ingress, then the DNS record through the `cloudflare`
plugin's engine, last, so the address never answers before Access guards it. `destroy` removes the
record, the tunnel and the application; the organization and its PIN provider stay.
