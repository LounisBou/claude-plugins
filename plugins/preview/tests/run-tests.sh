#!/bin/bash
# preview's suite: the plugin validates, the commands' tests pass (a fake build, router and Cloudflare), the router's
# tests pass on a real Caddy (skipped where none is installed), the banner's commit check holds, and the launcher
# reaches the command.
#
# Requires bash, node and the claude CLI.
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
SCRIPTS="$HERE/skills/preview/scripts"
fail=0
claude plugin validate "$HERE" >/dev/null || { echo "FAIL claude plugin validate"; fail=1; }
node --no-warnings --test "$SCRIPTS"/*.spec.ts || { echo "FAIL the tests"; fail=1; }
out=$("$SCRIPTS/preview.sh" 2>&1)
code=$?
case "$code:$out" in
  "2:preview: usage: preview.sh publish"*) ;;
  *) echo "FAIL preview.sh without a command: exit $code, $out"; fail=1 ;;
esac
[ "$fail" -eq 0 ] && echo "preview: all checks passed"
exit "$fail"
