#!/bin/bash
# preview.sh — one fixed address for every PoC and pull request of a project with a mobile interface.
#
#   preview.sh publish --id <id> --checkout <abs path> [--steps <abs path>] [--title <text>] [--config <path>] --json
#       builds the checkout with the project's build command and serves it at the project's address; stdout, one
#       JSON object: {"id", "url": "<base>/?poc=<id>", "commit": "<HEAD's sha>", "points": [{"point", "title", "link"}]}
#   preview.sh follow --id <id> --checkout <abs path> --branch <name> [--steps <abs path>] [--title <text>] [--config <path>]
#       one look at origin's branch, for a timer: when its head moved since the last look, resets the checkout to it,
#       runs build.install (cut after 30 minutes) and publishes (a head that does not build is not built again);
#       else prints nothing
#   preview.sh steps --id <id> --steps <abs path> [--config <path>]   the entry's steps replaced in the catalogue, no build
#   preview.sh revert --id <id> [--config <path>]                     the last publication of the id undone, once: the
#       build and entry it replaced served again (stdout {"id", "url", "commit", "published_at"}), or the id removed
#       when it served nothing ({"id", "commit": null})
#   preview.sh unpublish --id <id> [--config <path>]                  the entry and its build removed (exit 0 when absent);
#       refused, as publish is, while another program than its router holds `local`
#   preview.sh list --json [--config <path>]                          [{"id", "url", "commit", "published_at"}]
#   preview.sh up | down [--config <path>]                            the router and the tunnel, started or stopped
#   preview.sh provision | destroy [--config <path>]                  the Access application, the tunnel, the DNS record
#   preview.sh link --checkout <abs path> --port <n> [--config <path>] | unlink --port <n> --config <path> | links --config <path>
#       a quick tunnel of its own to the checkout's Vite server, for a change still being made
#
# One publication at a time per home: publish, follow, steps, revert, unpublish and up wait for one under way, and
# fail after 10 minutes.
#
# The configuration is <checkout>/.claude/preview.json, or --config; its keys are in the plugin's README. The state
# (builds, catalogue, router configuration, logs, tunnel token) lives under <config dir>/preview/<host>/, or PREVIEW_HOME.
# Without --config or --checkout, a command reads the configuration its address's last publication kept: PREVIEW_HOME's,
# else the one address's under <config dir>/preview/ (with none or several, exit 2).
#
# Exit: 0 done; 1 the work failed (a build, the router, Cloudflare, an id absent from `steps`), its reason on stderr as
# `preview: <reason>`; 2 a wrong call.

launcher_error() {
  echo "preview: $1" >&2
  exit 2
}

version=$(node -p 'process.versions.node' 2>/dev/null) || launcher_error "node not found: preview needs node 22.18 or later"
IFS=. read -r major minor _ <<<"$version"
case "$major.$minor" in
  *[!0-9.]* | . | *.) launcher_error "node $version unreadable: preview needs node 22.18 or later" ;;
esac
if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 18 ]; } || { [ "$major" -eq 23 ] && [ "$minor" -lt 6 ]; }; then
  launcher_error "node $version is too old: preview needs node 22.18 or later"
fi

shopt -s execfail
exec node --no-warnings "$(dirname "$0")/preview.ts" "$@"
launcher_error "node could not be started"
