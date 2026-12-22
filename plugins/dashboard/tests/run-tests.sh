#!/bin/bash
# dashboard's suite: the plugin validates, the server and the pages' rules pass their tests, and the pages
# work in a real browser at a phone's and a desktop's width (skipped where Playwright has no browser).
#
# Requires bash, node and the claude CLI; python3 with Playwright and its Chromium for the browser part.
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
fail=0
claude plugin validate "$HERE" >/dev/null || { echo "FAIL claude plugin validate"; fail=1; }
node --experimental-strip-types --no-warnings --test "$HERE"/tests/*.test.ts "$HERE"/tests/*.test.js || { echo "FAIL the tests"; fail=1; }
python3 "$HERE/tests/e2e.py" || { echo "FAIL the browser tests"; fail=1; }
[ "$fail" -eq 0 ] && echo "dashboard: all checks passed"
exit "$fail"
