#!/bin/bash
# Test suite. No network, no plugin installation, isolated HOME per case.
#
# Each case runs a script against a temporary state directory or a temporary
# HOME and compares its output or its side effects with an expected value.

set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
# A template, for macOS's mktemp ignores TMPDIR without one: the engine takes a body file from TMPDIR.
TEMP=${TMPDIR:-/tmp}
WORK=$(mktemp -d "${TEMP%/}/tmp.XXXXXXXXXX")
trap 'rm -rf "$WORK"' EXIT

pass=0
fail=0

# Lines joined on ⏎, the same on GNU and BSD: GNU tr is not multibyte and writes one byte of it.
joinlines() { python3 -c 'import sys; sys.stdout.write(sys.stdin.read().replace("\n", "⏎"))'; }

# check <name> <expected> <actual>
check() {
  if [ "$2" = "$3" ]; then
    printf '  ok   %s\n' "$1"
    pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "$1"
    printf '       expected: %s\n' "$(printf '%s' "$2" | joinlines)"
    printf '       actual:   %s\n' "$(printf '%s' "$3" | joinlines)"
    fail=$((fail + 1))
  fi
}

# check_status <name> <expected-exit-code> <command...>
check_status() {
  local name="$1" expected="$2"
  shift 2
  "$@" >/dev/null 2>&1
  local code=$?
  check "$name" "exit $expected" "exit $code"
}

echo "== manifests =="

check "plugin name" "github" \
  "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["name"])' "$ROOT/.claude-plugin/plugin.json")"

check "plugin license" "MIT" \
  "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["license"])' "$ROOT/.claude-plugin/plugin.json")"

# The product name belongs only in load-bearing identifiers: host paths, host
# environment variables, the plugin name and the manifest directory.

echo "== preflight: system tools =="

# A PATH containing none of the required tools.
mkdir -p "$WORK/emptybin"
check_status "missing python3 exits 11" 11 \
  env PATH="$WORK/emptybin" HOME="$WORK" /bin/bash "$ROOT/scripts/preflight.sh"

# Not a git repository at all.
mkdir -p "$WORK/norepo"
check_status "not a git repo exits 13" 13 \
  env HOME="$WORK" sh -c "cd '$WORK/norepo' && /bin/bash '$ROOT/scripts/preflight.sh'"

# A git repository whose origin is not GitHub.
mkdir -p "$WORK/gitlab" && git -C "$WORK/gitlab" init -q -b main
git -C "$WORK/gitlab" remote add origin https://gitlab.com/acme/thing.git
check_status "non-github origin exits 13" 13 \
  env HOME="$WORK" sh -c "cd '$WORK/gitlab' && /bin/bash '$ROOT/scripts/preflight.sh'"

# The failure message names the remedy.
msg=$(env PATH="$WORK/emptybin" HOME="$WORK" /bin/bash "$ROOT/scripts/preflight.sh" 2>&1 >/dev/null | grep -c '^fix:')
check "failure prints a fix line" "1" "$msg"

echo "== preflight: GitHub token =="

mkdir -p "$WORK/repo" && git -C "$WORK/repo" init -q -b main
git -C "$WORK/repo" remote add origin https://github.com/acme/thing.git

# Missing token, missing gh
mkdir -p "$WORK/fakebin"
printf '#!/bin/sh\nexit 1\n' > "$WORK/fakebin/gh"
chmod +x "$WORK/fakebin/gh"
check_status "missing token exits 12" 12 \
  env -u GH_TOKEN HOME="$WORK" PATH="$WORK/fakebin:$PATH" \
    sh -c "cd '$WORK/repo' && bash '$ROOT/scripts/preflight.sh'"

# Token via environment variable
check_status "GH_TOKEN set exits 0" 0 \
  env HOME="$WORK" GH_TOKEN="dummy-token-12345" \
    sh -c "cd '$WORK/repo' && bash '$ROOT/scripts/preflight.sh'"

echo "== preflight has no plugin dependency check =="

check "no enabledPlugins read" "" \
  "$(grep -o 'enabledPlugins' "$ROOT/scripts/preflight.sh" | head -1)"

# The brief's suggested pipeline for this ("grep -o 'exit 10\|\" 10$|10$' | grep -c
# '^10$' | grep -v '^0$'") never actually fires: grep -o's alternation prints the
# *matched text itself* ("exit 10", not "10"), so the follow-up "^10$" line-match
# never sees a bare "10" and the check reads "" whether or not exit 10 is present.
# This version matches the token "10" as an exit-code argument directly (bounded by
# non-digits so it can't be fooled by "11"/"110"/etc.) and reports the offending
# line so a failure is legible instead of just a bare mismatch.
check "no exit 10 in preflight.sh" "" \
  "$(grep -nE '(^|[^0-9])10([^0-9]|$)' "$ROOT/scripts/preflight.sh")"

# A settings file naming no plugins at all must not stop this plugin.
printf '{"enabledPlugins":{}}' > "$WORK/empty-settings.json"
mkdir -p "$WORK/ghrepo" && git -C "$WORK/ghrepo" init -q 2>/dev/null
git -C "$WORK/ghrepo" remote add origin https://github.com/o/n.git 2>/dev/null
check_status "no plugins enabled still exits 0" 0 \
  env HOME="$WORK" GH_TOKEN=x PR_REVIEW_SETTINGS="$WORK/empty-settings.json" \
  /bin/bash -c "cd '$WORK/ghrepo' && bash '$ROOT/scripts/preflight.sh'"

echo "== http transport =="

GHDIR="$ROOT/engine"
FIX="$WORK/fix"; mkdir -p "$FIX"

printf '%s' '{"number":42,"title":"A title"}' > "$FIX/GET_repos_acme_thing_pulls_42.json"

out=$(env GH_FIXTURES="$FIX" GH_TOKEN=x python3 -c "
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import http
print(http.rest('GET', '/repos/acme/thing/pulls/42')['title'])
")
check "reads a fixture instead of the network" "A title" "$out"

# Pagination: two pages joined into a single list.
printf '%s' '[{"id":1}]' > "$FIX/GET_repos_acme_thing_pulls_42_comments__per_page=1.json"
printf '%s' '[{"id":2}]' > "$FIX/GET_repos_acme_thing_pulls_42_comments__per_page=1&page=2.json"
# GH_PAGE_SIZE=1 makes a one-item page a full page, so a second is fetched.
# The third request finds no fixture, returns nothing, and ends the loop.
out=$(env GH_FIXTURES="$FIX" GH_TOKEN=x GH_PAGE_SIZE=1 python3 -c "
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import http
print(len(http.rest('GET', '/repos/acme/thing/pulls/42/comments', paginate=True)))
")
check "paginates until a short page" "2" "$out"

# The bug this guards against: GitHub's own default page size is 30, not the
# value the loop compares chunk lengths against. Without per_page on every
# request, a full 30-item first page still looks "short" against the default
# size of 100 and pagination silently truncates with no signal. Assert on the
# transmitted paths themselves, not on a page count that a fixture can fake.
paths=$(python3 -c "
import json
rows = [json.loads(line) for line in open('$FIX/sent.jsonl')]
matches = [r['path'] for r in rows if r['path'].startswith('/repos/acme/thing/pulls/42/comments')]
print('|'.join(matches[:2]))
")
check "paginated requests carry per_page" \
  "/repos/acme/thing/pulls/42/comments?per_page=1|/repos/acme/thing/pulls/42/comments?per_page=1&page=2" \
  "$paths"

# Each HTTP status maps to its own exit code.
raises() {  # raises <name> <status> <message> <expected-exit>
  printf '{"__status":%s,"message":"%s"}' "$2" "$3" > "$FIX/GET_repos_acme_thing_err_$2.json"
  check_status "$1" "$4" \
    env GH_FIXTURES="$FIX" GH_TOKEN=x python3 -c "
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import http, errors
try:
    http.rest('GET', '/repos/acme/thing/err/$2')
except errors.GhError as e:
    sys.exit(e.code)
sys.exit(0)
"
}

raises "a 401 raises AuthError"          401 "Bad credentials"        2
raises "a 403 rate limit raises code 5"  403 "API rate limit exceeded" 5
raises "a 404 raises NotFound"           404 "Not Found"              4
raises "a 422 raises ApiError"           422 "Validation Failed"      3
raises "a 429 raises code 5"             429 "You have exceeded a secondary rate limit" 5

# Requests are recorded for later assertion.
sent=$(wc -l < "$FIX/sent.jsonl" | tr -d ' ')
check "records every request sent" "9" "$sent"

# GitHub sends "message": null on some error responses. .get("message", ...)
# substitutes its default only for an absent key, so a present null survives
# to reach message.lower() unguarded and raises AttributeError -- inside the
# error mapper itself, which is not a GhError and so prints as a bare
# traceback. That line only runs for a 401/403, where the rate-limit check
# short-circuits it for every other status.
printf '%s' '{"__status":401,"message":null}' > "$FIX/GET_repos_acme_thing_err_nullmsg.json"

check_status "a null message still maps to AuthError" 2 \
  env GH_FIXTURES="$FIX" GH_TOKEN=x python3 -c "
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import http, errors
try:
    http.rest('GET', '/repos/acme/thing/err/nullmsg')
except errors.GhError as e:
    sys.exit(e.code)
sys.exit(0)
"

out=$(env GH_FIXTURES="$FIX" GH_TOKEN=x python3 -c "
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import http, errors
try:
    http.rest('GET', '/repos/acme/thing/err/nullmsg')
except errors.GhError as e:
    print('error: ' + str(e.message))
    sys.exit(e.code)
" 2>&1)
check "a null message prints an error line" "1" "$(printf '%s' "$out" | grep -c '^error:')"
check "a null message has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|AttributeError')"

# Test that _request survives non-JSON responses (like diffs).
# Mock urllib.request.urlopen to return plain text, verify _request returns it as a string.
result=$(python3 -c "
import sys
sys.path.insert(0, '$GHDIR')
from unittest.mock import Mock, patch
from ghlib import http

# Mock response with plain text (like a diff)
mock_resp = Mock()
mock_resp.read.return_value = b'--- file\n+++ file\n'
mock_resp.status = 200
mock_resp.__enter__ = Mock(return_value=mock_resp)
mock_resp.__exit__ = Mock(return_value=False)

with patch('urllib.request.urlopen', return_value=mock_resp):
    status, data = http._request('GET', 'http://example.com/diff', None, {})
    # data should be a string, not a dict
    if isinstance(data, str) and data.startswith('---'):
        print('ok')
    else:
        print('fail')
")
check "transport survives non-JSON response" "ok" "$result"

# A refusal of the rate limit: a spent primary quota fails at once with its reset time, a
# secondary limit waits Retry-After, a request that is no rate limit is asked once.
cat > "$WORK/ratelimit_case.py" <<'EOF'
import email.message, io, sys, time, urllib.error
from zoneinfo import ZoneInfo
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
from ghlib import errors, http

RESET = "1798974300"  # 2027-01-03 11:05:00 UTC, 12:05 in Paris


def refusal(code, message, **headers):
    body = ('{"message": "%s"}' % message).encode()
    received = email.message.Message()  # what a real response carries: names are case-insensitive
    for name, value in headers.items():
        received[name] = value
    return urllib.error.HTTPError("http://x", code, "x", received, io.BytesIO(body))


class Ok(io.BytesIO):
    status = 200
    headers = {}

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def run(answers, api="rest"):
    calls, sleeps = [], []

    def urlopen(req, **_):
        calls.append(req.full_url)
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    env = {"GH_TOKEN": "x", "GH_FIXTURES": ""}
    with patch("urllib.request.urlopen", urlopen), patch("time.sleep", sleeps.append), patch.dict("os.environ", env):
        try:
            result = http.rest("GET", "/repos/a/b") if api == "rest" else http.graphql("query", {})
        except errors.GhError as exc:
            result = (exc.code, exc.message)
    return result, len(calls), sleeps


spent = {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": RESET}
case = sys.argv[2]
if case == "spent":
    result, calls, sleeps = run([refusal(403, "API rate limit exceeded", **spent), Ok(b"{}")])
    try:
        ZoneInfo("Europe/Paris")
        paris = "12:05 Paris" in result[1]
    except KeyError:  # a machine with no tz database reports the UTC time alone
        paris = True
    print(result[0], calls, sleeps, paris and "11:05 UTC" in result[1])
elif case == "spent-near-reset":
    near = {"x-ratelimit-remaining": "0", "x-ratelimit-reset": str(int(time.time()) + 30)}
    for second in (Ok(b'{"ok": 1}'), refusal(403, "API rate limit exceeded", **near)):
        result, calls, sleeps = run([refusal(403, "API rate limit exceeded", **near), second, Ok(b"{}")])
        if isinstance(result, tuple):
            result = (result[0], result[1].startswith("rate limit, retry at "))
        print(result, calls, [28 < s <= 31 for s in sleeps])
elif case == "spent-no-reset":
    result, calls, sleeps = run([refusal(429, "slow down", **{"x-ratelimit-remaining": "0"}), Ok(b"{}")])
    print(result[0], calls, sleeps, "unknown" in result[1])
elif case == "spent-bad-reset":
    for reset in ("abc", "99999999999999999999"):
        headers = {"x-ratelimit-remaining": "0", "x-ratelimit-reset": reset}
        result, calls, sleeps = run([refusal(403, "API rate limit exceeded", **headers), Ok(b"{}")])
        print(result[0], calls, sleeps, "unknown" in result[1])
elif case == "retry-after-odd":
    for value in ("-5", "Wed, 21 Oct 2026 07:28:00 GMT"):
        print(run([refusal(429, "wait", **{"retry-after": value}), Ok(b'{"ok": 1}')])[2])
elif case == "spent-graphql":
    result, calls, sleeps = run([refusal(403, "API rate limit exceeded", **spent), Ok(b"{}")], "graphql")
    print(result[0], calls, sleeps)
elif case == "secondary":
    headers = {"retry-after": "7", "x-ratelimit-remaining": "12"}
    print(*run([refusal(403, "You have exceeded a secondary rate limit", **headers), Ok(b'{"ok": 1}')]))
elif case == "secondary-capped":
    print(*run([refusal(429, "wait", **{"retry-after": "3600"}), Ok(b'{"ok": 1}')]))
elif case == "backoff":
    result, calls, sleeps = run([refusal(429, "wait") for _ in range(3)])
    print(result[0], calls, sleeps)
elif case == "server-error":
    print(*run([refusal(500, "Server Error"), Ok(b'{"ok": 1}')]))
    result, calls, sleeps = run([refusal(502, "Bad Gateway") for _ in range(3)])
    print(result[0], calls, sleeps)
    result, calls, sleeps = run([refusal(500, "Server Error"), Ok(b"{}")], "graphql")
    print(calls, sleeps)
    calls, sleeps = [], []
    with patch("urllib.request.urlopen", lambda req, **_: calls.append(1) or (_ for _ in ()).throw(refusal(500, "x"))), \
            patch("time.sleep", sleeps.append), patch.dict("os.environ", {"GH_TOKEN": "x", "GH_FIXTURES": ""}):
        try:
            http.graphql("mutation { x }", {})
        except errors.GhError:
            pass
    print(len(calls), sleeps)
elif case == "budget":
    # A call has a budget the hooks module's 120 s outlasts: a wait it cannot hold is refused naming the retry,
    # a request starts with the time left at most, and none starts once the budget is spent.
    try:
        http.begin(30)
        result, calls, sleeps = run([refusal(429, "wait", **{"retry-after": "60"}), Ok(b'{"ok": 1}')])
        print(result[0], result[1], calls, sleeps)
        timeouts = []
        http.begin(7)
        with patch("urllib.request.urlopen", lambda req, **kw: timeouts.append(kw["timeout"]) or Ok(b"{}")), \
                patch.dict("os.environ", {"GH_TOKEN": "x", "GH_FIXTURES": ""}):
            http.rest("GET", "/repos/a/b")
        print(0 < timeouts[0] <= 7)
        http.begin(0.5)
        result, calls, sleeps = run([Ok(b"{}")])
        print(result[0], calls)
    finally:
        http._end = None
elif case == "permission":
    headers = {"x-ratelimit-remaining": "4000"}
    result, calls, sleeps = run([refusal(403, "Resource not accessible by integration", **headers), Ok(b"{}")])
    print(result[0], calls, sleeps)
EOF
rl() { python3 "$WORK/ratelimit_case.py" "$GHDIR" "$1" 2>&1; }
check "a spent primary quota fails at once, reset in Paris and UTC, no retry" "5 1 [] True" "$(rl spent)"
check "a spent quota resetting within a minute is asked once more after it, then refused with that time" \
  "$(printf "{'ok': 1} 2 [True]\n(5, True) 2 [True]")" "$(rl spent-near-reset)"
check "a spent primary quota with no reset header still fails at once" "5 1 [] True" "$(rl spent-no-reset)"
check "an unreadable reset header still fails at once" "$(printf '5 1 [] True\n5 1 [] True')" "$(rl spent-bad-reset)"
check "a negative or non-numeric Retry-After never breaks the wait" "$(printf '[0]\n[1]')" "$(rl retry-after-odd)"
check "graphql fails at once on a spent primary quota too" "5 1 []" "$(rl spent-graphql)"
check "a secondary limit waits Retry-After, then asks again" "{'ok': 1} 2 [7]" "$(rl secondary)"
check "a Retry-After beyond a minute waits a minute" "{'ok': 1} 2 [60]" "$(rl secondary-capped)"
check "a limit with no Retry-After backs off 1 s, 2 s, then fails" "5 3 [1, 2]" "$(rl backoff)"
check "a call's budget refuses a wait it cannot hold with the retry time, bounds each request and starts none past it" \
  "$(printf '5 rate limit, retry in 60 s: waiting for it would pass the 90 s a call has 1 []\nTrue\n3 0')" "$(rl budget)"
check "a permission 403 is asked once" "2 1 []" "$(rl permission)"
check "a read GitHub fails on its side (5xx) is asked again after 1 s then 2 s, a GraphQL query too; a mutation is asked once" \
  "$(printf "{'ok': 1} 2 [1]\n3 3 [1, 2]\n2 [1]\n1 []")" "$(rl server-error)"

echo "== api-get: the cached REST reads D3vDeck calls =="

# gh.py api-get through its own entry point, GitHub answered by a scripted urlopen under a
# throwaway HOME, so the cache lands there.
cat > "$WORK/apiget_case.py" <<'EOF'
import contextlib, email.message, io, json, os, sys, tempfile, time, urllib.error
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
import gh
from ghlib import cache

os.environ.update(HOME=tempfile.mkdtemp(dir=sys.argv[3]), GH_TOKEN="x", GH_FIXTURES="")
asked = []


def headers(**named):
    out = email.message.Message()
    for name, value in named.items():
        out[name.replace("_", "-")] = str(value)
    return out


class Answer(io.BytesIO):
    status = 200

    def __init__(self, body, etag='"e1"', **named):
        super().__init__(json.dumps(body).encode())
        self.headers = headers(etag=etag, **named)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def refusal(code, body=b"", **named):
    return urllib.error.HTTPError("http://x", code, "x", headers(**named), io.BytesIO(body))


def quota(remaining, reset=None, **named):
    return dict(x_ratelimit_remaining=remaining, x_ratelimit_reset=reset or int(time.time()) + 600, **named)


def run(argv, answers=(), stdin=""):
    """(exit code, the lines written) of one api-get; `asked` keeps what GitHub was sent."""
    answers = list(answers)
    del asked[:]

    def urlopen(req, **_):
        asked.append((req.full_url.replace("https://api.github.com", ""), req.get_header("If-none-match")))
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    out = io.StringIO()
    with patch("urllib.request.urlopen", urlopen), patch("time.sleep", lambda _: None), patch("sys.stdin", io.StringIO(stdin)), \
            contextlib.redirect_stdout(out):
        try:
            code = gh.main(["api-get"] + argv)
        except SystemExit as exc:
            code = exc.code
    return code, [json.loads(line) for line in out.getvalue().splitlines()]


def stored(name):
    return os.path.join(cache.directory(), name)


case = sys.argv[2]
if case == "line":
    code, lines = run(["--path", "/repos/a/b"], [Answer({"n": 1})])
    print(code, lines == [{"path": "/repos/a/b", "status": 0, "body": {"n": 1}}], cache.directory()
          == os.path.join(os.environ["HOME"], ".claude/plugins/data/github-lounisbou/rest-cache"))
elif case == "etag":
    run(["--path", "/repos/a/b"], [Answer({"n": 1})])
    first = asked[0][1]
    code, lines = run(["--path", "/repos/a/b"], [refusal(304)])
    print(first, asked[0][1], code, lines[0]["body"])
elif case == "max-age":
    run(["--path", "/repos/a/b"], [Answer({"n": 1})])
    code, lines = run(["--path", "/repos/a/b", "--max-age", "60"])
    young = (code, lines[0]["body"], len(asked))
    run(["--path", "/repos/a/b", "--max-age", "0"], [Answer({"n": 2}, etag='"e2"')])
    print(*young, len(asked))
elif case == "errors":
    for path, answers in (("/repos/a/gone", [refusal(404, b'{"message": "Not Found"}')]),
                          ("/repos/a/broken", [refusal(500, b'{"message": "boom"}') for _ in range(3)]),
                          ("@elsewhere/x", []), ("https://elsewhere/x", []), ("//elsewhere/x", []), ("", [])):
        code, lines = run(["--path", path], answers)
        print(code, lines[0]["status"], lines[0]["error"].split(" (")[0], len(asked))
elif case == "batch":
    code, lines = run([], [Answer([1]), refusal(404, b'{"message": "Not Found"}'), Answer([3])],
                      stdin="/one\n/two\n\n/three\n")
    print(code, [(line["path"], line["status"]) for line in lines])
elif case == "paginate":
    os.environ["GH_PAGE_SIZE"] = "1"
    run(["--path", "/list", "--paginate"], [Answer([1], '"p1"'), Answer([2], '"p2"'), Answer([], '"p3"')])
    code, lines = run(["--path", "/list", "--paginate"], [refusal(304), refusal(304), refusal(304)])
    print(code, lines[0]["body"], [tag for _, tag in asked])
    code, lines = run(["--path", "/object", "--paginate"], [Answer({"total_count": 1})])
    print(code, lines[0]["status"])
elif case == "rate":
    reset = int(time.time()) + 600
    run(["--path", "/a"], [Answer({}, **quota(150, reset))])
    run(["--path", "/search/issues?q=x"], [Answer({}, **quota(9, reset, x_ratelimit_resource="search"))])
    print(json.load(open(stored("rate.json"))) == {"remaining": 150, "reset": reset})
elif case == "reserve":
    run(["--path", "/first"], [Answer({}, **quota(5000))])
    code, lines = run([], [Answer({}, **quota(199, 4102444800))], stdin="/a\n/b\n/first\n")
    print(code, [line["status"] for line in lines], lines[1]["error"], len(asked))
    print(run(["--path", "/b", "--reserve", "100"], [Answer({}, **quota(199, 4102444800))])[0])  # above it
    run(["--path", "/c", "--reserve", "100"], [Answer({}, **quota(1, int(time.time()) - 5))])
    print(run(["--path", "/d"], [Answer({}, **quota(5000))])[0])
elif case == "counters":
    run(["--path", "/a"], [Answer({}, **quota(100, 4102444800))])
    run(["--path", "/b", "--reserve", "0"], [Answer({}, **quota(4900, 4102448400))])
    code, lines = run(["--path", "/c"], [Answer({})])
    print(code, lines[0].get("error"), len(asked))
elif case == "redirect":
    # urllib's own redirect handling, with only the connection scripted.
    import urllib.request, urllib.response
    moves = {"/zipball": "https://elsewhere.example/z", "/renamed": "https://api.github.com/there"}
    sent = []

    def https_open(_, req):
        sent.append((req.host, req.get_header("Authorization")))
        to = moves.get(req.selector) if req.host == "api.github.com" else None
        answer = urllib.response.addinfourl(io.BytesIO(b"{}"), headers(**({"location": to} if to else {})),
                                            req.full_url, 302 if to else 200)
        answer.msg = "x"
        return answer

    for path in ("/zipball", "/renamed"):
        del sent[:]
        out = io.StringIO()
        with patch.object(urllib.request.HTTPSHandler, "https_open", https_open), contextlib.redirect_stdout(out):
            try:
                code = gh.main(["api-get", "--path", path])
            except SystemExit as exc:
                code = exc.code
        print(code, json.loads(out.getvalue())["status"], sent)
elif case == "binary":
    class Binary(Answer):
        def read(self, *_):
            return b"PK\x80\x81"

    code, lines = run([], [Binary({}), Answer({})], stdin="/zip\n/second\n")
    print(code, [line["status"] for line in lines])
elif case == "purge":
    run(["--path", "/old"], [Answer({}, **quota(5000))])
    run(["--path", "/kept"], [Answer({})])
    def age(days):
        for name in os.listdir(cache.directory()):
            then = os.path.getmtime(stored(name)) - days * 86400
            os.utime(stored(name), (then, then))

    age(6)
    run(["--path", "/kept", "--max-age", "999999999"])  # a read keeps its entry
    print(len(asked), len(os.listdir(cache.directory())))
    age(2)
    run(["--path", "/kept", "--max-age", "999999999"])
    print(len(asked), "rate.json" in os.listdir(cache.directory()), len(os.listdir(cache.directory())))
EOF
ag() { python3 "$WORK/apiget_case.py" "$GHDIR" "$1" "$WORK" 2>&1; }
# The contract line D3vDeck reads (docs/contracts.md).
check "api-get writes one JSON line {path,status,body}, exits 0, caches under the plugin's data" "0 True True" "$(ag line)"
check "a second read sends If-None-Match and a 304 serves the cached body" "None \"e1\" 0 {'n': 1}" "$(ag etag)"
check "--max-age serves a younger entry with no call" "0 {'n': 1} 0 1" "$(ag max-age)"
check "--path exits with the line's status: 4 not found, 3 API error, 1 a path off the API, never asked" \
  "$(off="1 1 a path starts with one / and holds no space 0"; printf '4 4 Not Found 1\n3 3 boom 3\n%s\n%s\n%s\n%s' "$off" "$off" "$off" "$off")" "$(ag errors)"
check "paths on stdin give one line each in order and exit 0" \
  "0 [('/one', 0), ('/two', 4), ('/three', 0)]" "$(ag batch)"
check "--paginate caches each page by its URL, and refuses an answer that is no list" \
  "$(printf "0 [1, 2] ['\"p1\"', '\"p2\"', '\"p3\"']\n3 3")" "$(ag paginate)"
check "the core quota of each answer is written to rate.json, another resource's is not" "True" "$(ag rate)"
check "under --reserve that path and the following are refused with no call, until the reset" \
  "$(printf '0 [0, 3, 3] quota: reset 2100-01-01T00:00:00Z 1\n0\n0')" "$(ag reserve)"
check "of two counters answering for the token, the lowest still to reset is kept, whichever answered last" \
  "3 quota: reset 2100-01-01T00:00:00Z 0" "$(ag counters)"
check "a redirect off api.github.com is refused before the token follows it, one within it is followed" \
  "$(printf "1 1 [('api.github.com', 'Bearer x')]\n0 0 [('api.github.com', 'Bearer x'), ('api.github.com', 'Bearer x')]")" "$(ag redirect)"
check "a body that is not UTF-8 is its path's error line, and the batch goes on" "0 [3, 0]" "$(ag binary)"
check "an entry unread for 7 days is purged, a read one and rate.json stay" "$(printf '0 3\n0 True 2')" "$(ag purge)"

echo "== cli skeleton =="

check "resolves owner/repo from the origin remote" "acme/thing" \
  "$(sh -c "cd '$WORK/repo' && python3 -c \"
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import repo
print(repo.nwo())
\"")"

check "--repo overrides the remote" "other/name" \
  "$(env GH_REPO=other/name python3 -c "
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import repo
print(repo.nwo())
")"

mkdir -p "$WORK/home/.claude/deploys/x/engine" && git -C "$WORK/home/.claude" init -q 2>/dev/null
git -C "$WORK/home/.claude" remote add origin https://github.com/acme/private.git 2>/dev/null
check "no repository is read from the origin of the configuration directory" "exit 1 pass --repo owner/name" \
  "$(sh -c "cd '$WORK/home/.claude/deploys/x/engine' && env -u GH_REPO HOME='$WORK/home' python3 -c \"
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import repo, errors
try:
    repo.nwo()
except errors.UsageError as e:
    print('exit 1', str(e)[str(e).index('pass'):])
\"")"
check "the configuration directory itself is still a project" "acme/private" \
  "$(sh -c "cd '$WORK/home/.claude' && env -u GH_REPO HOME='$WORK/home' python3 -c \"
import sys; sys.path.insert(0, '$GHDIR')
from ghlib import repo
print(repo.nwo())
\"")"

check_status "an unknown subcommand exits 1" 1 \
  env GH_TOKEN=x python3 "$GHDIR/gh.py" no-such-command

check_status "no subcommand exits 1" 1 \
  env GH_TOKEN=x python3 "$GHDIR/gh.py"

echo "== formatters =="

render() {
  printf '%s' "$2" | python3 -c "
import json, sys
sys.path.insert(0, '$GHDIR')
from ghlib import fmt
print(fmt.render('$1', json.load(sys.stdin)))
"
}

check "pr-number from a list" "42" "$(render pr-number '[{"number":42}]')"
check "pr-number from an object" "42" "$(render pr-number '{"number":42}')"
check "pr-number when absent" "" "$(render pr-number '[]')"
check "pr-url" "https://x/1" "$(render pr-url '{"html_url":"https://x/1"}')"
check "pr-merge-status merged" "merged" "$(render pr-merge-status '{"state":"closed","merged":true}')"
check "pr-merge-status open" "open" "$(render pr-merge-status '{"state":"open","merged":false}')"
check "pr-merge-status closed" "closed" "$(render pr-merge-status '{"state":"closed","merged":false}')"

# checks-status must be genuinely combined: pr-checks fetches both legacy
# commit statuses and check runs, and the docs and the subcommand help both
# call the result "combined". A repo relying on statuses (not check runs)
# would otherwise read SUCCESS over a red CI. All check runs pass here; only
# the legacy status fails.
check "checks-status folds a failing commit status into the verdict" "FAILURE" \
  "$(render checks-status '{"check_runs":[{"name":"build","status":"completed","conclusion":"success"}],"statuses":{"state":"failure","statuses":[{"state":"failure","context":"ci/legacy"}]}}' \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"

check "checks-status names the failing legacy status" "ci/legacy" \
  "$(render checks-status '{"check_runs":[{"name":"build","status":"completed","conclusion":"success"}],"statuses":{"state":"failure","statuses":[{"state":"failure","context":"ci/legacy"}]}}' \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["failed_checks"][0])')"
# checks-status gives the ready guard's verdict, the one pr-gate reads: a
# skipped check proves nothing, and any conclusion but success, neutral or
# skipped is a failure.
check "checks-status never reads a skipped check as green" "PENDING" \
  "$(render checks-status '{"check_runs":[{"name":"test","status":"completed","conclusion":"skipped"}],"statuses":{"statuses":[]}}' \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
check "checks-status names a check that failed to start" "FAILURE build" \
  "$(render checks-status '{"check_runs":[{"name":"build","status":"completed","conclusion":"startup_failure"}],"statuses":{"statuses":[]}}' \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["result"], ",".join(d["failed_checks"]))')"
check "checks-status reads a neutral check outside draft as green" "SUCCESS" \
  "$(render checks-status '{"check_runs":[{"name":"scan","status":"completed","conclusion":"neutral"}],"statuses":{"statuses":[]}}' \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
# Only the latest run of a check counts, the greatest id: older runs are neither
# failed, nor running, nor in the total.
ci_field() { python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["result"], ",".join(d["failed_checks"]))'; }
check "checks-status reads a newer success over older failures of one check" "SUCCESS " \
  "$(render checks-status '{"check_runs":[{"id":1,"name":"wip-check","status":"completed","conclusion":"failure"},{"id":2,"name":"wip-check","status":"completed","conclusion":"failure"},{"id":9,"name":"wip-check","status":"completed","conclusion":"success"},{"id":8,"name":"wip-check","status":"completed","conclusion":"success"}],"statuses":{"statuses":[]},"workflows":{}}' | ci_field)"
check "checks-status reads a newer failure over an older success" "FAILURE wip-check" \
  "$(render checks-status '{"check_runs":[{"id":9,"name":"wip-check","status":"completed","conclusion":"failure"},{"id":2,"name":"wip-check","status":"completed","conclusion":"success"}],"statuses":{"statuses":[]},"workflows":{}}' | ci_field)"
check "checks-status keeps a check of the same name from two apps" "FAILURE wip-check" \
  "$(render checks-status '{"check_runs":[{"id":9,"name":"wip-check","app":{"id":1},"status":"completed","conclusion":"success"},{"id":2,"name":"wip-check","app":{"id":2},"status":"completed","conclusion":"failure"}],"statuses":{"statuses":[]},"workflows":{}}' | ci_field)"
check "gate_ci counts a check once and a newer running run over a failure as running" "PENDING 0 2 1" \
  "$(python3 -c '
import json, sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
runs = json.loads(sys.argv[2])
ci = fmt.gate_ci({"statuses": []}, runs, False, {})
print(ci["result"], len(ci["failed"]), ci["total"], ci["running"])
' "$GHDIR" '[{"id":1,"name":"a","status":"completed","conclusion":"failure"},{"id":2,"name":"a","status":"in_progress"},{"id":3,"name":"b","app":{"slug":"s"},"status":"completed","conclusion":"success"}]')"
# No check at a head: CI not started (PENDING), or, in a repository with no CI configured, NONE.
check "gate_ci reads no check as PENDING, and as NONE where the repository has no CI" "PENDING NONE PENDING" \
  "$(python3 -c '
import sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
print(fmt.gate_ci({"statuses": []}, [], False, {})["result"], fmt.gate_ci({"statuses": []}, [], False, {}, no_ci=True)["result"],
      fmt.gate_ci({"statuses": []}, [], False, {}, required=["ci"], no_ci=True)["result"])
' "$GHDIR")"
# A run without an integer id, or tied on the greatest id, is never dropped.
check "gate_ci keeps a success and a running run without an id" "PENDING 2" \
  "$(python3 -c '
import json, sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
ci = fmt.gate_ci({"statuses": []}, json.loads(sys.argv[2]), False, {})
print(ci["result"], ci["total"])
' "$GHDIR" '[{"name":"a","status":"completed","conclusion":"success"},{"name":"a","status":"in_progress"}]')"
check "gate_ci keeps two runs of one check with the same id" "FAILURE a 2" \
  "$(python3 -c '
import json, sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
ci = fmt.gate_ci({"statuses": []}, json.loads(sys.argv[2]), False, {})
print(ci["result"], ",".join(ci["failed"]), ci["total"])
' "$GHDIR" '[{"id":5,"name":"a","status":"completed","conclusion":"success"},{"id":5,"name":"a","status":"completed","conclusion":"failure"}]')"
# A fresh head has no check yet: CI has not started, which is not green.
check "gate_ci reads no check at all as pending, not green" "PENDING 0 0" \
  "$(python3 -c '
import sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
for draft in (False, True):
    ci = fmt.gate_ci({"statuses": []}, [], draft, {})
    assert ci["result"] == "PENDING", ci
ci = fmt.gate_ci(None, [], False)
print(ci["result"], ci["total"], ci["running"])
' "$GHDIR")"
check "gate_ci keeps a commit status alone green" "SUCCESS 1" \
  "$(python3 -c '
import sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
ci = fmt.gate_ci({"statuses": [{"context": "legacy", "state": "success"}]}, [], False, {})
print(ci["result"], ci["total"])
' "$GHDIR")"
# The checks it counted, each with its bucket and link: the one reading its callers classify, never a second read of CI.
check "gate_ci lists each check it counted with its bucket and link" "a:pass:https://x/actions/runs/1/job/1 b:fail:https://x/actions/runs/2/job/2 n:skipping: c:pending: legacy:pass:https://s" \
  "$(python3 -c '
import json, sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
runs = json.loads(sys.argv[2])
ci = fmt.gate_ci({"statuses": [{"context": "legacy", "state": "success", "target_url": "https://s"}]}, runs, False, {})
print(" ".join("%s:%s:%s" % (c["name"], c["bucket"], c["link"]) for c in ci["checks"]))
' "$GHDIR" '[{"id":1,"name":"a","status":"completed","conclusion":"success","details_url":"https://x/actions/runs/1/job/1"},{"id":2,"name":"b","status":"completed","conclusion":"cancelled","details_url":"https://x/actions/runs/2/job/2"},{"id":3,"name":"n","status":"completed","conclusion":"skipped"},{"id":4,"name":"c","status":"queued"}]')"
check "open-threads keeps only unresolved" "1" \
  "$(render open-threads '[{"id":"a","isResolved":false},{"id":"b","isResolved":true}]' | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"
check "resolve-status" "resolved" "$(render resolve-status '{"resolveReviewThread":{"thread":{"isResolved":true}}}')"

check "thread-summary with null author renders ?" "| ? |" \
  "$(render thread-summary '[{"id":"t1","path":"f.py","line":"10","comments":{"nodes":[{"author":null}]},"isResolved":false}]' | grep -o '| ? |')"

check "issue-comments-summary with null user renders ?" "| ? |" \
  "$(render issue-comments-summary '[{"id":"c1","user":null,"body":"test comment"}]' | grep -o '| ? |')"

check_status "resolve-status with null mutation payload exits 3" 3 \
  sh -c "printf '{\"resolveReviewThread\":null}' | python3 -c \"
import json, sys
sys.path.insert(0, '$GHDIR')
from ghlib import fmt, errors
try:
    fmt.render('resolve-status', json.load(sys.stdin))
except errors.GhError as e:
    sys.exit(e.code)
\""

check_status "an unknown formatter exits 1" 1 \
  sh -c "printf '{}' | python3 -c \"
import json, sys
sys.path.insert(0, '$GHDIR')
from ghlib import fmt, errors
try:
    fmt.render('nope', json.load(sys.stdin))
except errors.GhError as e:
    sys.exit(e.code)
\""

echo "== carried-over reads =="

F2="$WORK/fix2"; mkdir -p "$F2"
gh() { env GH_FIXTURES="$F2" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }

printf '%s' '{"login":"someone"}' > "$F2/GET_user.json"
check "auth-check reaches /user" "someone" "$(gh auth-check --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["login"])')"

printf '%s' '[{"number":7,"title":"T","state":"open","html_url":"u","head":{"ref":"h"},"base":{"ref":"main"},"draft":false}]' \
  > "$F2/GET_repos_acme_thing_pulls__head=acme:feature-x.json"
check "pr-get resolves the branch PR number" "7" "$(gh pr-get --branch feature-x --format pr-number)"

# pr-get falls back to the current branch when none is given. Outside a git
# checkout (or in detached HEAD, where git prints nothing useful) that
# resolves to an empty string, and an unguarded request would go out as
# "head=owner:" -- probably matching every open PR. pr-create already guards
# this the same way; pr-get must too.
check_status "pr-get with no resolvable branch exits 1" 1 \
  sh -c "cd '$WORK/norepo' && env GH_FIXTURES='$F2' GH_TOKEN=x GH_REPO=acme/thing python3 '$GHDIR/gh.py' pr-get"

out=$(sh -c "cd '$WORK/norepo' && env GH_FIXTURES='$F2' GH_TOKEN=x GH_REPO=acme/thing python3 '$GHDIR/gh.py' pr-get" 2>&1)
check "unresolvable branch has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

# A detached HEAD has no branch either: git names none, and the commands say so, as outside a checkout.
DETACHED="$WORK/detached"; git init -q -b main "$DETACHED"
git -C "$DETACHED" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m one
git -C "$DETACHED" checkout -q --detach
detached() { sh -c "cd '$DETACHED' && env GH_FIXTURES='$F2' GH_TOKEN=x GH_REPO=acme/thing python3 '$GHDIR/gh.py' \"\$@\"" sh "$@" 2>&1; }
check "pr-get on a detached HEAD asks for the number or the branch" \
  "error: no branch here (detached HEAD, or no git checkout): name the pull request by its number, or pass --branch" "$(detached pr-get)"
check "pr-create on a detached HEAD asks for the head" "error: no branch here (detached HEAD, or no git checkout): pass --head" \
  "$(detached pr-create --title 'fix: one')"

# A connection that fails is one error line and the exit code of an API failure, never a traceback.
unreached() {
  env GH_FIXTURES="$F2" GH_TOKEN=x GH_REPO=acme/thing python3 -c "
import sys, urllib.error
sys.path.insert(0, sys.argv[1])
import gh
from ghlib import http
def call(*a, **kw):
    raise urllib.error.URLError('[Errno 8] nodename nor servname provided, or not known')
http._call = call
sys.exit(gh.main(sys.argv[2:]))
" "$GHDIR" "$@"
}
check "a command GitHub cannot be reached for says so in one line and exits 3" \
  "error: GitHub could not be reached: [Errno 8] nodename nor servname provided, or not known|3" \
  "$(out=$(unreached pr-status 7 2>&1); echo "$out|$?")"
check "the light CI GitHub cannot be reached for says so in one line and exits 1" \
  "error: cannot read acme/thing#12: <urlopen error [Errno 8] nodename nor servname provided, or not known>|1" \
  "$(out=$(env GH_TOKEN=x python3 -c "
import sys, urllib.error
sys.path.insert(0, sys.argv[1])
import light_ci
def rest(*a, **kw):
    raise urllib.error.URLError('[Errno 8] nodename nor servname provided, or not known')
light_ci.http.rest = rest
sys.exit(light_ci.main(['run', '--pr', '12', '--repo', 'acme/thing']))
" "$GHDIR" 2>&1); echo "$out|$?")"

printf '%s' '{"number":7,"state":"closed","merged":true}' > "$F2/GET_repos_acme_thing_pulls_7.json"
check "pr-status reports merged" "merged" "$(gh pr-status 7 --format pr-merge-status)"

# pr-get by number answers in the shape it answers for a branch: a list of one.
check "pr-get by number returns that PR" "7" "$(gh pr-get --pr 7 --format pr-number)"
check "pr-get by number is a list, as for a branch" "list 7" \
  "$(gh pr-get --pr 7 --format raw | python3 -c 'import json,sys; d=json.load(sys.stdin); print(type(d).__name__, d[0]["number"])')"
printf '%s' '{"__status":404,"message":"Not Found"}' > "$F2/GET_repos_acme_thing_pulls_404.json"
check_status "pr-get with an unknown number exits 4" 4 gh pr-get --pr 404
check "pr-get with an unknown number names it" "error: no pull request #404 in acme/thing" \
  "$(gh pr-get --pr 404 2>&1 >/dev/null)"
check_status "pr-get with both a number and a branch exits 1" 1 gh pr-get --pr 7 --branch feature-x
check "pr-get still resolves a branch beside a number fixture" "7" "$(gh pr-get --branch feature-x --format pr-number)"

printf '%s' '[{"id":11,"body":"hello","user":{"login":"bob"}}]' > "$F2/GET_repos_acme_thing_issues_7_comments__per_page=100.json"
check "pr-issue-comments returns the comments" "11" \
  "$(gh pr-issue-comments 7 --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["id"])')"

# --format is defined on the parent parser but also mirrored (via SUPPRESS) onto
# every subparser, so it must work on either side of the subcommand, and the
# parent's "raw" default must still apply when the flag is given on neither.
check "--format also works before the subcommand" "someone" \
  "$(gh --format raw auth-check | python3 -c 'import json,sys; print(json.load(sys.stdin)["login"])')"

check "--format defaults to raw when omitted on both sides" "someone" \
  "$(gh auth-check | python3 -c 'import json,sys; print(json.load(sys.stdin)["login"])')"

# comments-resolved-batch must map a missing or malformed file to a usage exit
# instead of leaking a raw FileNotFoundError/JSONDecodeError traceback.
check_status "comments-resolved-batch on a missing file exits 1" 1 \
  gh comments-resolved-batch "$F2/does-not-exist.json"

out=$(gh comments-resolved-batch "$F2/does-not-exist.json" 2>&1)
check "missing file prints an error line" "1" "$(printf '%s' "$out" | grep -c '^error:')"
check "missing file has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

printf 'not json' > "$F2/bad.json"
check_status "comments-resolved-batch on malformed json exits 1" 1 \
  gh comments-resolved-batch "$F2/bad.json"

out=$(gh comments-resolved-batch "$F2/bad.json" 2>&1)
check "malformed file prints an error line" "1" "$(printf '%s' "$out" | grep -c '^error:')"
check "malformed file has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

# A non-numeric pr must fail via argparse's own mapped usage exit, not an
# unguarded int() conversion inside the handler.
check_status "pr-threads with a non-numeric pr exits 1" 1 \
  gh pr-threads abc

out=$(gh pr-threads abc 2>&1)
check "non-numeric pr has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

echo "== body-file fidelity =="

F3="$WORK/fix3"; mkdir -p "$F3"
gh3() { env GH_FIXTURES="$F3" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }

# Every character class that breaks shell quoting, in one body.
BODY="$WORK/body.md"
{
  printf 'Line one with `backticks` and a $VAR sequence\n'
  printf 'A "double quoted" phrase and a '\''single quoted'\'' one\n'
  printf '\n'
  printf '```bash\n'
  printf 'echo "$(whoami)" && rm -rf /tmp/nothing\n'
  printf '```\n'
  printf 'Trailing line with an accent: éàü\n'
  # A CRLF line, so that removing newline="" from bodies.read is detectable.
  # Without one, the setting this test exists to protect is never exercised.
  printf 'A line ending in CRLF\r\n'
} > "$BODY"

printf '%s' '{"id":99}' > "$F3/POST_repos_acme_thing_issues_7_comments.json"
gh3 pr-comment 7 --body-file "$BODY" >/dev/null

# Compare through files, never through "$(...)": command substitution strips
# every trailing newline from BOTH sides before check() sees them, so a real
# stripping regression in bodies.read would compare equal and pass.
python3 -c "
import json, sys
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['path'].endswith('/issues/7/comments'):
        sys.stdout.write(row['body']['body'])
        break
" > "$WORK/sent-body.md"
check_status "body-file arrives byte-identical" 0 cmp -s "$BODY" "$WORK/sent-body.md"

check_status "a missing body file exits 1" 1 gh3 pr-comment 7 --body-file "$WORK/nope.md"
check_status "an abbreviated --body-file is refused as a usage error" 1 gh3 pr-comment 7 --body-f "$BODY"
check_status "an abbreviated flag is refused on every subcommand" 1 gh3 pr-merge 7 --meth squash
# The mod's argv shape: flags as --key=value first, positionals after "--".
check_status "the mod's argv shape posts a comment" 0 gh3 pr-comment --body-file="$BODY" --repo=acme/thing -- 7
check_status "a flag-looking positional after -- is not read as a flag" 1 gh3 pr-comment --body-file="$BODY" -- --body-file=/etc/hosts
check_status "an empty body file exits 1" 1 sh -c ": > '$WORK/empty.md'; $(printf '%q ' env GH_FIXTURES="$F3" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py") pr-comment 7 --body-file '$WORK/empty.md'"

echo "== review writes =="

printf '%s' '{"id":5,"state":"COMMENTED"}' > "$F3/POST_repos_acme_thing_pulls_7_reviews.json"
cat > "$WORK/inline.json" <<'JSON'
[{"path":"src/a.py","line":12,"side":"RIGHT","body":"Consider renaming this."}]
JSON
gh3 review-submit 7 --event COMMENT --body-file "$BODY" --comments-file "$WORK/inline.json" >/dev/null

payload=$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['path'].endswith('/pulls/7/reviews'):
        print(row['body']['event'], len(row['body']['comments']), row['body']['comments'][0]['path'])
")
check "review-submit sends event and inline comments" "COMMENT 1 src/a.py" "$payload"

# Task 5 overrode ArgumentParser.error() so argparse's own exit 2 becomes the
# CLI's documented usage code. An invalid --event choice therefore exits 1.
check_status "an invalid event exits 1 as a usage error" 1 gh3 review-submit 7 --event NOPE --body-file "$BODY"

echo "== pr content =="

printf '%s' '[{"filename":"src/a.py","status":"modified","patch":"@@ -1 +1 @@"}]' \
  > "$F3/GET_repos_acme_thing_pulls_7_files__per_page=100.json"
check "pr-files lists changed paths" "src/a.py" \
  "$(gh3 pr-files 7 --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["filename"])')"

# pr-commits: returns a list
printf '%s' '[{"sha":"abc123","message":"Fix bug"}]' > "$F3/GET_repos_acme_thing_pulls_7_commits__per_page=100.json"
check "pr-commits returns commits list" "abc123" \
  "$(gh3 pr-commits 7 --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["sha"])')"

# file-at-ref: valid UTF-8 content round-trips unchanged with binary=false
printf '%s' '{"content":"aGVsbG8=","encoding":"base64"}' \
  > "$F3/GET_repos_acme_thing_contents_README.md__ref=main.json"
check "file-at-ref decodes base64 content" "hello" \
  "$(gh3 file-at-ref README.md main --format raw | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["content"] if not d.get("binary") else "BINARY")')"

# file-at-ref: directory response (JSON array) exits 1 with error line, no traceback
printf '%s' '[{"name":"file1.txt"},{"name":"file2.txt"}]' \
  > "$F3/GET_repos_acme_thing_contents_docs__ref=main.json"
check_status "file-at-ref on directory exits 1" 1 gh3 file-at-ref docs main
out=$(gh3 file-at-ref docs main 2>&1)
check "directory error has error line" "1" "$(printf '%s' "$out" | grep -c '^error:')"
check "directory error has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

# file-at-ref: malformed base64 exits 3 with error line, no traceback
printf '%s' '{"content":"not-valid-base64!!!","encoding":"base64"}' \
  > "$F3/GET_repos_acme_thing_contents_broken.bin__ref=main.json"
check_status "file-at-ref on malformed base64 exits 3" 3 gh3 file-at-ref broken.bin main
out=$(gh3 file-at-ref broken.bin main 2>&1)
check "malformed base64 has error line" "1" "$(printf '%s' "$out" | grep -c '^error:')"
check "malformed base64 has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

# file-at-ref: binary content (non-UTF8) returns binary=true and base64-encoded content
# PNG magic bytes: 89 50 4E 47 = iVBORw== in base64
printf '%s' '{"content":"iVBORw==","encoding":"base64"}' \
  > "$F3/GET_repos_acme_thing_contents_image.png__ref=main.json"
out=$(gh3 file-at-ref image.png main --format raw)
binary_flag=$(printf '%s' "$out" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("true" if d.get("binary") else "false")')
check "binary content returns binary=true" "true" "$binary_flag"
# Verify round-trip: base64-encode the content and it should match
content=$(printf '%s' "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["content"])')
check "binary content is base64-encoded" "iVBORw==" "$content"

# pr-diff: plain text response returns the diff (fixture as JSON string)
printf '%s' '"--- a/file\n+++ b/file\n@@ -1 +1 @@"' > "$F3/GET_repos_acme_thing_pulls_42.json"
check "pr-diff returns plain text diff" "--- a/file
+++ b/file" \
  "$(gh3 pr-diff 42 --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["diff"][:21])')"

# pr-diff: dict response (missing fixture or wrong response) exits 3 with error line
# Fixture is a plain dict with no __status, so it flows through transport untouched to the handler
printf '%s' '{"diff":""}' \
  > "$F3/GET_repos_acme_thing_pulls_999.json"
check_status "pr-diff on dict response exits 3" 3 gh3 pr-diff 999
out=$(gh3 pr-diff 999 2>&1)
check "pr-diff dict response has error line" "1" "$(printf '%s' "$out" | grep -c '^error:')"
check "pr-diff dict response has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

echo "== metadata and issues =="

printf '%s' '{"number":7,"title":"New","state":"open","html_url":"https://github.com/acme/thing/pull/7","head":{"ref":"fix/x"},"base":{"ref":"main"},"user":{"login":"bot"},"body":"long body"}' > "$F3/PATCH_repos_acme_thing_pulls_7.json"
gh3 pr-update 7 --title "New" >/dev/null
title=$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PATCH' and row['path'].endswith('/pulls/7'):
        print(row['body']['title'])
")
check "pr-update sends only the given fields" "New" "$title"
out=$(gh3 pr-update 7 --title "New")
check "pr-update answers the line of the pull request" "1 pull request
acme/thing#7: New [open] fix/x -> main | bot" "$out"
check "pr-update --json answers the pull request" "7" "$(gh3 pr-update 7 --title "New" --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["number"])')"

check_status "pr-update with no field exits 1" 1 gh3 pr-update 7

echo "== writing rules refused by pr-create and pr-update =="

check "each writing rule holds case by case" "" \
  "$(python3 -I "$ROOT/tests/writing_cases.py" "$GHDIR" | grep -v '^ok ')"

# A text that breaks a rule is refused as a usage error naming the rule, and nothing reaches GitHub.
sent_lines() { wc -l < "$F3/sent.jsonl" | tr -d ' '; }
printf 'Adds the reset; at last.\n' > "$WORK/semicolon.md"
before=$(sent_lines)
check_status "pr-create with a semicolon in its body exits 1" 1 gh3 pr-create --title 'fix: reset' --body-file "$WORK/semicolon.md" --head feature-x
check "…the refusal names the rule and its field" "- body: no semicolon in prose (writing/pull-requests.md and writing/comments.md); code in backticks or a fenced block may keep one" \
  "$(gh3 pr-create --title 'fix: reset' --body-file "$WORK/semicolon.md" --head feature-x 2>&1 | grep '^- ')"
check_status "pr-update with a title on two lines exits 1" 1 gh3 pr-update 7 --title "$(printf 'fix: one\ntwo')"
check "…and nothing is sent for either" "$before" "$(sent_lines)"
# The four sections bind a repository of the geonativefr organisation, whatever the case, and no other.
printf 'Adds the reset.\n' > "$WORK/summary.md"
check_status "pr-update of a GeoNative repository without the four sections exits 1" 1 \
  env GH_FIXTURES="$F3" GH_TOKEN=x GH_REPO=GeoNativeFr/api python3 "$GHDIR/gh.py" pr-update 7 --body-file "$WORK/summary.md"
check "…and sends nothing" "$before" "$(sent_lines)"
check_status "pr-update of another repository with the summary alone runs" 0 gh3 pr-update 7 --body-file "$WORK/summary.md"

printf '%s' '[{"name":"bug"}]' > "$F3/POST_repos_acme_thing_issues_7_labels.json"
check "label-add returns the label set" "bug" \
  "$(gh3 label-add 7 bug --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["name"])')"

# label-remove interpolates the label name raw into a DELETE path. A
# multi-word label like "good first issue" carries a literal space, a control
# character to http.client, which previously escaped only as an uncaught
# http.client.InvalidURL -- not a GhError -- surfacing as a raw traceback on a
# live connection. quote() must run before the name reaches the URL. That
# InvalidURL only reproduces against a real socket, which this offline suite
# never opens, so -- exactly as the issue-search tests above do -- assert on
# the recorded outgoing path: it fails the moment quote() is dropped, because
# the request would then be recorded (and looked up) under a path with a
# literal space instead of "%20".
printf '%s' '{}' > "$F3/DELETE_repos_acme_thing_issues_7_labels_good%20first%20issue.json"
check_status "label-remove with a multi-word label exits 0" 0 \
  gh3 label-remove 7 "good first issue"

out=$(gh3 label-remove 7 "good first issue" 2>&1)
check "label-remove multi-word label has no traceback" "0" \
  "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

encoded_path=$(python3 -c "
import json
rows = [json.loads(line) for line in open('$F3/sent.jsonl')]
matches = [r['path'] for r in rows if r['path'].startswith('/repos/acme/thing/issues/7/labels/')]
print(matches[-1])
")
check "label-remove percent-encodes a multi-word label" \
  "/repos/acme/thing/issues/7/labels/good%20first%20issue" "$encoded_path"

# GitHub's own API deletes one label per call, so a "names" list secretly
# dropped everything past the first. label-remove takes a single "name"
# positional instead, which makes a second label a usage error rather than a
# silent loss.
check_status "label-remove rejects a second label" 1 gh3 label-remove 7 foo bar

printf '%s' '{"number":3,"title":"An issue"}' > "$F3/GET_repos_acme_thing_issues_3.json"
check "issue-view fetches the issue" "An issue" \
  "$(gh3 issue-view 3 --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["title"])')"

# A non-numeric issue number must fail via argparse's own mapped usage exit,
# like every other numeric positional, not an unguarded conversion or a raw
# lookup miss inside the handler.
check_status "issue-view with a non-numeric number exits 1" 1 gh3 issue-view abc
out=$(gh3 issue-view abc 2>&1)
check "non-numeric issue number has no traceback" "0" "$(printf '%s' "$out" | grep -cE 'Traceback|^[A-Za-z]*Error:')"

printf '%s' '{"items":[{"number":9}]}' > "$F3/GET_search_issues__q=repo%3Aacme%2Fthing%20bug.json"
check "issue-search queries the search API" "9" \
  "$(gh3 issue-search bug --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["items"][0]["number"])')"

# issue-search must percent-encode the whole query, not just replace spaces
# with "+". A raw "#" opens a URL fragment (the server never sees anything
# after it) and a raw "&" starts a second query parameter -- both would
# silently change what is actually searched for. Assert on the transmitted
# path recorded in sent.jsonl, not on the (fixture-less) response, so the
# check fails if quote() is ever replaced by a plainer substitution.
gh3 issue-search 'C#' >/dev/null
hash_path=$(python3 -c "
import json
rows = [json.loads(line) for line in open('$F3/sent.jsonl')]
matches = [r for r in rows if r['path'].startswith('/search/issues')]
print(matches[-1]['path'])
")
check "issue-search percent-encodes a # term" "/search/issues?q=repo%3Aacme%2Fthing%20C%23" "$hash_path"

gh3 issue-search 'foo&bar' >/dev/null
amp_path=$(python3 -c "
import json
rows = [json.loads(line) for line in open('$F3/sent.jsonl')]
matches = [r for r in rows if r['path'].startswith('/search/issues')]
print(matches[-1]['path'])
")
check "issue-search percent-encodes a & term" "/search/issues?q=repo%3Aacme%2Fthing%20foo%26bar" "$amp_path"

echo "== image upload =="

printf '\211PNG\r\n\032\nnot really a png' > "$WORK/shot.png"
# A 403 that refuses a permission is final; only a rate limit is waited out and retried.
check "a permission 403 is not retried, a rate limit is" "False True True" \
  "$(python3 -c 'import sys; sys.path.insert(0, sys.argv[1]); from ghlib import http; print(http._rate_limited(403, {"message": "Resource not accessible by integration"}), http._rate_limited(403, {"message": "API rate limit exceeded"}), http._rate_limited(429, {}))' "$GHDIR")"
# A file that is no image is never pushed to the repository, whatever its name.
printf 'ssh-ed25519 AAAA...' > "$WORK/key.png"
check_status "image-upload refuses a file that is no image, as a usage error" 1 env GH_FIXTURES="$F3" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" image-upload "$WORK/key.png"
check "…and sends nothing for it" "" "$(grep -c 'key' "$F3/sent.jsonl" 2>/dev/null | grep -v '^0$')"
SHA=$(python3 -c "import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest())" "$WORK/shot.png")

printf '%s' '{"__status":404,"message":"Not Found"}' > "$F3/GET_repos_acme_thing_contents_${SHA}.png__ref=pr-assets.json"
printf '%s' '{"ref":"refs/heads/pr-assets"}' > "$F3/GET_repos_acme_thing_git_ref_heads_pr-assets.json"
printf '%s' '{"content":{"path":"'"$SHA"'.png"}}' > "$F3/PUT_repos_acme_thing_contents_${SHA}.png.json"

out=$(gh3 image-upload "$WORK/shot.png" --format raw)
check "url points at the assets branch through github.com" \
  "https://github.com/acme/thing/blob/pr-assets/$SHA.png?raw=true" \
  "$(printf '%s' "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["url"])')"
check "markdown is ready to paste" \
  "![](https://github.com/acme/thing/blob/pr-assets/$SHA.png?raw=true)" \
  "$(printf '%s' "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["markdown"])')"

# An identical file already on the branch is not re-uploaded.
printf '%s' '{"sha":"abc","path":"'"$SHA"'.png"}' > "$F3/GET_repos_acme_thing_contents_${SHA}.png__ref=pr-assets.json"
check "an existing asset is reused" "True" \
  "$(gh3 image-upload "$WORK/shot.png" --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["reused"])')"

check_status "a missing image exits 1" 1 gh3 image-upload "$WORK/absent.png"

titled=$(gh3 image-upload "$WORK/shot.png" --title "Login screen" --format raw)
check "a title becomes a bold line above the image" \
  "**Login screen**
![Login screen](https://github.com/acme/thing/blob/pr-assets/$SHA.png?raw=true)" \
  "$(printf '%s' "$titled" | python3 -c 'import json,sys; print(json.load(sys.stdin)["markdown"])')"
check "the title is echoed back in the JSON" "Login screen" \
  "$(printf '%s' "$titled" | python3 -c 'import json,sys; print(json.load(sys.stdin)["title"])')"

untitled=$(gh3 image-upload "$WORK/shot.png" --format raw)
check "without --title the markdown stays bare" \
  "![](https://github.com/acme/thing/blob/pr-assets/$SHA.png?raw=true)" \
  "$(printf '%s' "$untitled" | python3 -c 'import json,sys; print(json.load(sys.stdin)["markdown"])')"
check "without --title the JSON carries no title key" "False" \
  "$(printf '%s' "$untitled" | python3 -c 'import json,sys; print("title" in json.load(sys.stdin))')"

check_status "a title over 100 characters exits 1" 1 \
  gh3 image-upload "$WORK/shot.png" --title "$(printf 'x%.0s' {1..101})"
check "a descriptive title of 66 characters is kept" "Export dialog, open with a month of invoices, mobile 390 px, after" \
  "$(gh3 image-upload "$WORK/shot.png" --title "Export dialog, open with a month of invoices, mobile 390 px, after" --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin).get("title"))')"
check "asterisks and closing brackets are taken out of a title" \
  "**Login screen [v2**
![Login screen [v2](https://github.com/acme/thing/blob/pr-assets/$SHA.png?raw=true)" \
  "$(gh3 image-upload "$WORK/shot.png" --title "**Login** screen [v2]" --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["markdown"])')"
check_status "a title made only of asterisks exits 1" 1 gh3 image-upload "$WORK/shot.png" --title "**"
check_status "a title ending with a colon once its asterisks are out exits 1" 1 gh3 image-upload "$WORK/shot.png" --title "Login screen:**"
check "a title of exactly 100 characters is kept" "$(printf 'x%.0s' {1..100})" \
  "$(gh3 image-upload "$WORK/shot.png" --title "$(printf 'x%.0s' {1..100})" --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin).get("title"))')"
check_status "a title ending with a colon exits 1" 1 gh3 image-upload "$WORK/shot.png" --title "Login screen:"
for refused in "Login; logout" "Login screen #12" "Login screen acme/thing#12" "Login screen, see acme/thing#12" \
  "Login screen unchanged" "Login screen, no dependency" "The list does not load" "The list doesn't load" \
  "The list doesn’t load" "Login is not changed" "Login left untouched" "No other pull request" \
  "Login without conflict" "UNCHANGED login" "Login https://github.com/acme/thing/pull/12"; do
  check_status "a title the lint would refuse exits 1: $refused" 1 gh3 image-upload "$WORK/shot.png" --title "$refused"
done
check "a title made only of asterisks says it is empty, not that it spans lines" \
  "error: image title is empty once its asterisks and closing brackets are taken out" \
  "$(gh3 image-upload "$WORK/shot.png" --title "**" 2>&1 >/dev/null | head -1)"
check "a title with no refused phrase near its words is kept" "Undo changed items, no dependency-free build" \
  "$(gh3 image-upload "$WORK/shot.png" --title "Undo changed items, no dependency-free build" --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin).get("title"))')"
# The phrases are engine/negative-phrases.json alone: a copy of the engine holding another list refuses that one.
copy="$WORK/engine-phrases"
rm -rf "$copy" && mkdir -p "$copy" && cp -R "$ROOT/engine/." "$copy/"
printf '{"phrases": ["zzz-engine-phrase"]}\n' > "$copy/negative-phrases.json"
check "the engine refuses a phrase the file holds and no other" "refused accepted" \
  "$(PYTHONPATH="$copy" python3 -c '
from ghlib import assets, errors
def verdict(title):
    try:
        assets._clean_title(title)
        return "accepted"
    except errors.UsageError:
        return "refused"
print(verdict("Login zzz-engine-phrase screen"), verdict("Login screen unchanged"))
')"
check "the file's phrases are the engine's" "$(python3 -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1]))["phrases"]))' "$ROOT/engine/negative-phrases.json")" \
  "$(PYTHONPATH="$ROOT/engine" python3 -c 'from ghlib import writing; print("\n".join(writing.NEGATIVE_PHRASES))')"
check_status "an empty title after trim exits 1" 1 gh3 image-upload "$WORK/shot.png" --title "   "

# The block written for each surviving title passes the description rules pr-create refuses.
blocks="$WORK/blocks.json"
F3="$F3" GHDIR="$GHDIR" python3 - "$WORK" > "$blocks" <<'PY'
import json, os, subprocess, sys
env = dict(os.environ, GH_FIXTURES=os.environ["F3"], GH_TOKEN="x", GH_REPO="acme/thing")
out = []
for title in ("Login screen", "**Login** screen [v2]", "Undo changed items, no dependency-free build",
              "Devices list, desktop 1440 px, after", "Fish & chips <b>", "Price in $ and 100% done", "x" * 100):
    run = subprocess.run(
        ["python3", os.environ["GHDIR"] + "/gh.py", "image-upload", sys.argv[1] + "/shot.png", "--title", title, "--format", "raw"],
        env=env, capture_output=True, text=True)
    out.append(json.loads(run.stdout)["markdown"])
print(json.dumps(out))
PY
check "a block written for each surviving title passes the description rules" "7 blocks, 0 refused" \
  "$(python3 -I - "$GHDIR" "$blocks" <<'PY'
import json, sys
sys.path.insert(0, sys.argv[1])
from ghlib import writing
blocks = json.load(open(sys.argv[2]))
none = "**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none"
refused = sum(1 for block in blocks if writing.body_rules("Adds the screenshots.\n\n" + block + "\n\n" + none))
print("%d blocks, %d refused" % (len(blocks), refused))
PY
)"
# Each phrase of the file is refused in a description's summary and in an image title: one list.
check "a description and an image title refuse the same phrases, those of the file" "all refused by both" \
  "$(python3 -I - "$GHDIR" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from ghlib import assets, errors, writing
none = "**TODO Staging:** none\n**TODO Prod:** none\n**PRs Dependency:** none\n**Related PRs:** none"
both = 0
for phrase in writing.NEGATIVE_PHRASES:
    body = bool(writing.body_rules("Adds it. The rest " + phrase + " here.\n\n" + none))
    try:
        assets._clean_title("Screen " + phrase)
        title = False
    except errors.UsageError:
        title = True
    both += body and title
print("all refused by both" if both == len(writing.NEGATIVE_PHRASES) and both else "%d of %d" % (both, len(writing.NEGATIVE_PHRASES)))
PY
)"

printf '\377\330\377another capture' > "$WORK/second.png"
SHA2=$(python3 -c "import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest())" "$WORK/second.png")
printf '%s' '{"__status":404,"message":"Not Found"}' > "$F3/GET_repos_acme_thing_contents_${SHA2}.png__ref=pr-assets.json"
printf '%s' '{"content":{"path":"'"$SHA2"'.png"}}' > "$F3/PUT_repos_acme_thing_contents_${SHA2}.png.json"

multi=$(gh3 image-upload "$WORK/shot.png" "$WORK/second.png" --title "First" --title "Second" --format raw)
check "two titled files are joined by one separator" \
  "**First**
![First](https://github.com/acme/thing/blob/pr-assets/$SHA.png?raw=true)

---

**Second**
![Second](https://github.com/acme/thing/blob/pr-assets/$SHA2.png?raw=true)" \
  "$(printf '%s' "$multi" | python3 -c 'import json,sys; print(json.load(sys.stdin)["markdown"])')"
check "the separator appears exactly once" "1" \
  "$(printf '%s' "$multi" | python3 -c 'import json,sys; print(json.load(sys.stdin)["markdown"].count("\n\n---\n\n"))')"
check "multi-file JSON lists one entry per image" "2" \
  "$(printf '%s' "$multi" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["images"]))')"

check_status "a title count not matching the file count exits 1" 1 \
  gh3 image-upload "$WORK/shot.png" "$WORK/second.png" --title "Only one"
check_status "several files without --title exit 1" 1 \
  gh3 image-upload "$WORK/shot.png" "$WORK/second.png"
check "several files without --title say a title is required for each" "True" \
  "$(gh3 image-upload "$WORK/shot.png" "$WORK/second.png" 2>&1 | grep -q 'requires --title' && echo True || echo False)"

echo "== opening and merging a pull request =="

printf '%s' '{"number":12,"html_url":"https://github.com/acme/thing/pull/12"}' \
  > "$F3/POST_repos_acme_thing_pulls.json"
printf 'Body from a file with `backticks`\n' > "$WORK/prbody.md"

check "pr-create returns the new number" "12" \
  "$(gh3 pr-create --title 'A title' --body-file "$WORK/prbody.md" --head feature-x --format pr-number)"

# The title, base and head reach the request, and the body comes from the file.
created=$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'POST' and row['path'].endswith('/pulls'):
        b = row['body']
        print(b['title'], b['base'], b['head'], repr(b['body']))
")
check "pr-create sends title, base, head and the file body" \
  "A title main feature-x 'Body from a file with \`backticks\`\n'" "$created"

check "pr-create without --draft sends no draft key" "" \
  "$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'POST' and row['path'].endswith('/pulls'):
        print('draft' if 'draft' in row['body'] else '', end='')
")"

check "pr-create --draft returns the new number" "12" \
  "$(gh3 pr-create --title 'A title' --body-file "$WORK/prbody.md" --head feature-x --draft --format pr-number)"

draft_sent=$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'POST' and row['path'].endswith('/pulls'):
        last = row
print(last['body'].get('draft'))
")
check "pr-create --draft sends draft true" "True" "$draft_sent"

check_status "pr-create without a title exits 1" 1 gh3 pr-create --head feature-x

printf '%s' '{"merged":true,"message":"Pull Request successfully merged"}' \
  > "$F3/PUT_repos_acme_thing_pulls_7_merge.json"
check "pr-merge reports the merge" "True" \
  "$(gh3 pr-merge 7 --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["merged"])')"

merged=$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PUT' and row['path'].endswith('/merge'):
        print(row['body']['merge_method'])
")
check "pr-merge defaults to the merge method" "merge" "$merged"

# A squash of commits that carry Claude lines sends a message built without them; GitHub's default would copy them.
cp "$F3/GET_repos_acme_thing_pulls_7_commits__per_page=100.json" "$WORK/commits7-orig.json"
printf '%s' '[{"sha":"932493ee5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Claude","email":"noreply@anthropic.com"},"message":"feat: x\n\nbody line\n\nClaude-Session: https://claude.ai/code/session_1\nCo-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"}}]' \
  > "$F3/GET_repos_acme_thing_pulls_7_commits__per_page=100.json"
printf '%s' '{"number":7,"title":"Add x"}' > "$F3/GET_repos_acme_thing_pulls_7.json"
: > "$F3/sent.jsonl"
gh3 pr-merge 7 --method squash >/dev/null
check "a squash of attributed commits sends no Claude line" "Add x (#7)|body line|0" \
  "$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PUT' and row['path'].endswith('/merge'):
        b = row['body']
        print(b['commit_title'], b['commit_message'], sum(w in (b['commit_message'] + b['commit_title']).lower() for w in ('claude', 'anthropic')), sep='|')
")"
printf '%s' '[{"sha":"1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"L","email":"l@example.com"},"message":"fix: ok"}}]' \
  > "$F3/GET_repos_acme_thing_pulls_7_commits__per_page=100.json"
: > "$F3/sent.jsonl"
gh3 pr-merge 7 --method squash >/dev/null
check "a squash of clean commits keeps GitHub's own message" "False" \
  "$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PUT' and row['path'].endswith('/merge'):
        print('commit_message' in row['body'])
")"
# A pull request with more commits than GitHub lists is refused, not read clean.
printf '%s' '{"number":7,"title":"Add x","commits":300}' > "$F3/GET_repos_acme_thing_pulls_7.json"
python3 -c "
import json
print(json.dumps([{'sha': '%040d' % i, 'commit': {'author': {'name': 'L', 'email': 'l@example.com'}, 'message': 'fix: ok'}} for i in range(250)]))
" > "$F3/GET_repos_acme_thing_pulls_7_commits__per_page=100.json"
: > "$F3/sent.jsonl"
check_status "a squash of a pull request GitHub lists only in part is refused" 3 gh3 pr-merge 7 --method squash
check "a refused squash sends no merge" "0" "$(grep -c '/merge' "$F3/sent.jsonl" || true)"
cp "$WORK/commits7-orig.json" "$F3/GET_repos_acme_thing_pulls_7_commits__per_page=100.json"
rm "$F3/GET_repos_acme_thing_pulls_7.json"

check_status "pr-merge rejects an unknown method" 1 gh3 pr-merge 7 --method fast-forward
check_status "pr-merge rejects a non-numeric PR" 1 gh3 pr-merge abc

# --sha pins the head that was verified: it travels as the API's own "sha", so
# GitHub refuses the merge when the head moved. Without it no key is sent.
HEAD_SHA=0123456789abcdef0123456789abcdef01234567
: > "$F3/sent.jsonl"
gh3 pr-merge 7 --method squash --sha "$HEAD_SHA" >/dev/null
check "pr-merge --sha sends the sha and the method" "squash $HEAD_SHA" \
  "$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PUT' and row['path'].endswith('/merge'):
        print(row['body']['merge_method'], row['body'].get('sha'))
")"

: > "$F3/sent.jsonl"
gh3 pr-merge 7 >/dev/null
check "pr-merge without --sha sends no sha key" "False" \
  "$(python3 -c "
import json
for line in open('$F3/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PUT' and row['path'].endswith('/merge'):
        print('sha' in row['body'])
")"

# A short or malformed sha would be refused by GitHub as a moved head, which
# reads as a race rather than as a typo: refuse it here, before any request.
: > "$F3/sent.jsonl"
check_status "pr-merge refuses a short sha" 1 gh3 pr-merge 7 --sha abc123
check_status "pr-merge refuses a 64-character sha" 1 gh3 pr-merge 7 --sha "$(printf 'a%.0s' {1..64})"
check_status "pr-merge refuses a sha with a trailing newline" 1 gh3 pr-merge 7 --sha "$HEAD_SHA
"
check "a refused sha sends no request" "0" "$(wc -l < "$F3/sent.jsonl" | tr -d ' ')"

# A PR that GitHub counts as part of a stack refuses the synchronous endpoint
# with a 403 and asks for the asynchronous one. pr-merge follows that pointer,
# with the same method and sha, then reads the PR until it is merged.
F5="$WORK/fix5"; mkdir -p "$F5"
gh5() { env GH_FIXTURES="$F5" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
STACKED_MSG='Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead.'
MERGE_SHA=fedcba9876543210fedcba9876543210fedcba98
# sent_rows <dir> <method> <path-suffix>: how many recorded requests match.
sent_rows() {
  python3 -c "
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1] + '/sent.jsonl')]
print(sum(1 for r in rows if r['method'] == sys.argv[2] and r['path'].endswith(sys.argv[3])))
" "$1" "$2" "$3"
}

printf '{"__status":403,"message":"%s"}' "$STACKED_MSG" > "$F5/PUT_repos_acme_thing_pulls_7_merge.json"
printf '%s' '{"status":"pending","details":{"message":"Merge request enqueued.","uuid":"u-1234","merge_method":"squash","merge_action":"default","expected_head_sha":"'"$HEAD_SHA"'"}}' \
  > "$F5/PUT_repos_acme_thing_pulls_7_merge-async.json"
printf '%s' '{"number":7,"state":"closed","merged":true,"merged_at":"2026-09-25T10:00:00Z","merge_commit_sha":"'"$MERGE_SHA"'"}' \
  > "$F5/GET_repos_acme_thing_pulls_7.json"

out=$(gh5 pr-merge 7 --method squash --sha "$HEAD_SHA" --format raw)
check "a stacked refusal falls back to async and reports the merge sha" "True $MERGE_SHA" \
  "$(printf '%s' "$out" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["merged"], d["sha"])')"
check "the async request carries the same method and sha" "squash $HEAD_SHA" \
  "$(python3 -c "
import json
for line in open('$F5/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PUT' and row['path'].endswith('/merge-async'):
        print(row['body']['merge_method'], row['body'].get('sha'))
")"
check "the synchronous endpoint is tried once, first" "1" "$(sent_rows "$F5" PUT /pulls/7/merge)"

# Only the stacked refusal is followed. Any other 403 surfaces as it is and no
# asynchronous request is made.
printf '%s' '{"__status":403,"message":"Resource not accessible by personal access token"}' \
  > "$F5/PUT_repos_acme_thing_pulls_8_merge.json"
check_status "a non-stacked 403 is not retried and exits 2" 2 gh5 pr-merge 8
check "a non-stacked 403 makes no async request" "0" "$(sent_rows "$F5" PUT /pulls/8/merge-async)"
check "a non-stacked 403 is sent once" "1" "$(sent_rows "$F5" PUT /pulls/8/merge)"

# A merge that never shows up inside GH_MERGE_WAIT is a failure that names the
# uuid, so the merge can still be looked up afterwards.
printf '{"__status":403,"message":"%s"}' "$STACKED_MSG" > "$F5/PUT_repos_acme_thing_pulls_9_merge.json"
printf '%s' '{"status":"pending","details":{"uuid":"u-9"}}' > "$F5/PUT_repos_acme_thing_pulls_9_merge-async.json"
printf '%s' '{"number":9,"state":"open","merged":false,"merged_at":null,"merge_commit_sha":null}' \
  > "$F5/GET_repos_acme_thing_pulls_9.json"
# The status read may not answer at all: the PR's own state stays the authority,
# so a 404 there is a wait that goes on, not a failure of its own.
printf '%s' '{"__status":404,"message":"Not Found"}' > "$F5/GET_repos_acme_thing_pulls_9_merge-async_u-9.json"
check_status "a merge not seen within GH_MERGE_WAIT exits 3" 3 \
  env GH_MERGE_WAIT=0 GH_FIXTURES="$F5" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-merge 9
timeout_err=$(GH_MERGE_WAIT=0 gh5 pr-merge 9 2>&1 >/dev/null)
check "the timeout names the uuid" "u-9" "$(printf '%s' "$timeout_err" | grep -o 'u-9' | head -1)"
check "the timeout says so" "timed out" "$(printf '%s' "$timeout_err" | grep -o 'timed out' | head -1)"
check "the timeout is one error line and no traceback" "1 0" \
  "$(printf '%s\n' "$timeout_err" | grep -c '^error:') $(printf '%s\n' "$timeout_err" | grep -c Traceback)"

# The async status, when it answers, ends the wait early on "failed".
printf '{"__status":403,"message":"%s"}' "$STACKED_MSG" > "$F5/PUT_repos_acme_thing_pulls_10_merge.json"
printf '%s' '{"status":"pending","details":{"uuid":"u-10"}}' > "$F5/PUT_repos_acme_thing_pulls_10_merge-async.json"
printf '%s' '{"number":10,"state":"open","merged":false,"merged_at":null}' > "$F5/GET_repos_acme_thing_pulls_10.json"
printf '%s' '{"status":"failed"}' > "$F5/GET_repos_acme_thing_pulls_10_merge-async_u-10.json"
failed_err=$(GH_MERGE_WAIT=0 gh5 pr-merge 10 2>&1 >/dev/null)
check "a failed async status ends the wait as a failure" "failed u-10" \
  "$(printf '%s' "$failed_err" | grep -oE 'failed|u-10' | paste -sd' ' -)"

# An accepted request with no uuid under "details" is not a merge to wait for.
printf '{"__status":403,"message":"%s"}' "$STACKED_MSG" > "$F5/PUT_repos_acme_thing_pulls_11_merge.json"
printf '%s' '{"status":"pending"}' > "$F5/PUT_repos_acme_thing_pulls_11_merge-async.json"
check_status "an async answer with no uuid exits 3" 3 env GH_MERGE_WAIT=0 \
  GH_FIXTURES="$F5" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-merge 11
check "an async answer with no uuid is refused for it" "did not return a uuid" \
  "$(GH_MERGE_WAIT=0 gh5 pr-merge 11 2>&1 >/dev/null | grep -o 'did not return a uuid')"

check_status "a non-numeric GH_MERGE_WAIT exits 1" 1 \
  env GH_MERGE_WAIT=soon GH_FIXTURES="$F5" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-merge 7

# Fixtures answer the same way every time, so the wait itself is checked with
# the transport replaced: two reads that find the PR open, then one that finds
# it merged, and a sleep between reads.
polled=$(GH_MERGE_WAIT=60 python3 -c "
import sys, types
sys.path.insert(0, '$GHDIR')
from unittest.mock import patch
from ghlib import errors, http, pr

pulls = iter([
    {'merged_at': None},
    {'merged_at': None},
    {'merged_at': '2026-09-25T10:00:00Z', 'merge_commit_sha': 'abc'},
])
reads = []

def fake_rest(method, path, body=None, **kw):
    if method == 'PUT' and path.endswith('/merge'):
        raise errors.AuthError('$STACKED_MSG')
    if method == 'PUT':
        return {'status': 'pending', 'details': {'uuid': 'u-1'}}
    if path.endswith('/pulls/7'):
        reads.append(path)
        return next(pulls)
    return {'status': 'pending'}

sleeps = []
args = types.SimpleNamespace(pr=7, method='squash', sha=None)
with patch.object(http, 'rest', fake_rest), \\
        patch.object(pr.repo, 'owner_repo', lambda: ('acme', 'thing')), \\
        patch.object(pr.time, 'sleep', sleeps.append):
    result = pr.pr_merge(args)
print(result['sha'], len(sleeps), len(reads))
")
check "the wait keeps reading until the PR is merged" "abc 2 3" "$polled"

# The status endpoint is unmeasured, so whatever it answers with, an error of any
# kind included, cannot end the wait: the PR's merged_at is the authority.
status_err=$(GH_MERGE_WAIT=60 python3 -c "
import sys, types
sys.path.insert(0, '$GHDIR')
from unittest.mock import patch
from ghlib import errors, http, pr

pulls = iter([
    {'merged_at': None},
    {'merged_at': '2026-09-25T10:00:00Z', 'merge_commit_sha': 'abc'},
])

def fake_rest(method, path, body=None, **kw):
    if method == 'PUT' and path.endswith('/merge'):
        raise errors.AuthError('$STACKED_MSG')
    if method == 'PUT':
        return {'status': 'pending', 'details': {'uuid': 'u-1'}}
    if '/merge-async/' in path:
        raise errors.ApiError('Validation Failed')
    return next(pulls)

args = types.SimpleNamespace(pr=7, method='squash', sha=None)
with patch.object(http, 'rest', fake_rest), \\
        patch.object(pr.repo, 'owner_repo', lambda: ('acme', 'thing')), \\
        patch.object(pr.time, 'sleep', lambda s: None):
    print(pr.pr_merge(args)['sha'])
")
check "a status read that fails with a 422 does not end the wait" "abc" "$status_err"

# Without --method, pr-merge takes the first method the repository allows (merge,
# squash, rebase). Each line: the method sent, then the method reported in the output.
method_out=$(GHDIR="$GHDIR" python3 - <<'PY'
import os, sys, types
sys.path.insert(0, os.environ['GHDIR'])
from unittest.mock import patch
from ghlib import errors, http, pr

def run(info, method):
    sent = []
    def fake_rest(verb, path, body=None, **kw):
        if verb == 'GET' and path == '/repos/acme/thing':
            if isinstance(info, Exception):
                raise info
            return info
        if verb == 'PUT':
            sent.append(body['merge_method'])
            return {'merged': True, 'sha': 'abc'}
        raise AssertionError(path)
    args = types.SimpleNamespace(pr=7, method=method, sha=None)
    with patch.object(http, 'rest', fake_rest), \
            patch.object(pr.repo, 'owner_repo', lambda: ('acme', 'thing')):
        result = pr.pr_merge(args)
    return '%s %s' % (sent[0], result['merge_method'])

squash_only = {'allow_merge_commit': False, 'allow_squash_merge': True, 'allow_rebase_merge': False}
rebase_only = {'allow_merge_commit': False, 'allow_squash_merge': False, 'allow_rebase_merge': True}
all_allowed = {'allow_merge_commit': True, 'allow_squash_merge': True, 'allow_rebase_merge': True}
print(run(squash_only, None))
print(run(all_allowed, None))
print(run(rebase_only, None))
print(run(squash_only, 'merge'))
print(run(errors.ApiError('Not Found'), None))
PY
)
check "pr-merge without --method on a squash-only repository sends squash" "squash squash" \
  "$(printf '%s\n' "$method_out" | sed -n 1p)"
check "pr-merge without --method on a repository allowing merge sends merge" "merge merge" \
  "$(printf '%s\n' "$method_out" | sed -n 2p)"
check "pr-merge without --method on a rebase-only repository sends rebase" "rebase rebase" \
  "$(printf '%s\n' "$method_out" | sed -n 3p)"
check "pr-merge --method merge on a squash-only repository sends merge" "merge merge" \
  "$(printf '%s\n' "$method_out" | sed -n 4p)"
check "pr-merge keeps merge when the repository read fails" "merge merge" \
  "$(printf '%s\n' "$method_out" | sed -n 5p)"

# GitHub can refuse the method pr-merge chose: the read lacks the flags, or a branch rule allows fewer
# methods than they say. Each line: the methods sent with their sha, then the method reported or the refusal.
refused_out=$(GHDIR="$GHDIR" python3 - <<'PY'
import os, sys, types
sys.path.insert(0, os.environ['GHDIR'])
from unittest.mock import patch
from ghlib import http, pr

NAMES = {'merge': 'Merge commits', 'squash': 'Squash merges', 'rebase': 'Rebase merges'}
HEAD = 'a' * 40

def run(info, accepted, method=None, other=None):
    sent = []
    def fake_rest(verb, path, body=None, **kw):
        if verb == 'GET' and path == '/repos/acme/thing':
            return info
        if verb == 'PUT':
            tried = body['merge_method']
            sent.append(tried if body.get('sha') == HEAD else tried + ':unpinned')
            if tried not in accepted:
                refusal = other or '%s are not allowed on this repository.' % NAMES[tried]
                http._raise_for(405, {'message': refusal})
            return {'merged': True, 'sha': 'abc'}
        raise AssertionError(path)
    args = types.SimpleNamespace(pr=7, method=method, sha=HEAD)
    with patch.object(http, 'rest', fake_rest), \
            patch.object(pr.repo, 'owner_repo', lambda: ('acme', 'thing')):
        try:
            outcome = pr.pr_merge(args)['merge_method']
        except Exception as exc:
            outcome = str(exc)
    return '%s %s' % (','.join(sent), outcome)

all_allowed = {'allow_merge_commit': True, 'allow_squash_merge': True, 'allow_rebase_merge': True}
print(run({}, ['squash']))
print(run({}, ['rebase']))
print(run(all_allowed, ['squash']))
print(run({}, ['squash'], method='merge'))
print(run({}, [], other='Pull Request is not mergeable'))
print(run({}, []))
PY
)
check "pr-merge on a squash-only repository whose read lacks the flags merges with squash" "merge,squash squash" \
  "$(printf '%s\n' "$refused_out" | sed -n 1p)"
check "pr-merge on a rebase-only repository whose read lacks the flags merges with rebase" "merge,squash,rebase rebase" \
  "$(printf '%s\n' "$refused_out" | sed -n 2p)"
check "pr-merge merges with squash when a rule refuses the merge the flags allow" "merge,squash squash" \
  "$(printf '%s\n' "$refused_out" | sed -n 3p)"
check "pr-merge --method merge refused is not retried" \
  "merge Merge commits are not allowed on this repository. (HTTP 405)" \
  "$(printf '%s\n' "$refused_out" | sed -n 4p)"
check "pr-merge retries no other 405" "merge Pull Request is not mergeable (HTTP 405)" \
  "$(printf '%s\n' "$refused_out" | sed -n 5p)"
check "pr-merge tries each method once, then reports the last refusal" \
  "merge,squash,rebase Rebase merges are not allowed on this repository. (HTTP 405)" \
  "$(printf '%s\n' "$refused_out" | sed -n 6p)"


echo "== skill documents =="

SKILLDOC="$ROOT/engine/REFERENCE.md"

echo "== pending reviews =="

# A fixture directory of its own, so the PR, user and reviews fixtures below
# never overwrite the ones earlier sections rely on.
F4="$WORK/fix4"; mkdir -p "$F4"
gh4() { env GH_FIXTURES="$F4" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
# The shape of a failure: how many error: lines and how many tracebacks reached
# stderr. An exit code alone does not tell a mapped error from a crash.
errshape() {
  local out
  out=$("$@" 2>&1 >/dev/null)
  printf '%s %s' "$(printf '%s\n' "$out" | grep -c '^error:')" "$(printf '%s\n' "$out" | grep -c Traceback)"
}

printf '%s' '{"login":"me"}' > "$F4/GET_user.json"
printf '%s' '{"number":7,"node_id":"PR_kwDO","head":{"sha":"abc123"}}' > "$F4/GET_repos_acme_thing_pulls_7.json"
printf '%s' '[{"id":5,"node_id":"PRR_5","state":"PENDING","user":{"login":"me"}},{"id":6,"node_id":"PRR_6","state":"COMMENTED","user":{"login":"me"}},{"id":7,"node_id":"PRR_7","state":"PENDING","user":null}]' \
  > "$F4/GET_repos_acme_thing_pulls_7_reviews__per_page=100.json"
printf '%s' '[{"path":"src/a.py","position":3,"commit_id":"abc123","body":"x"},{"path":"src/b.py","position":9,"commit_id":"abc123","body":"y"}]' \
  > "$F4/GET_repos_acme_thing_pulls_7_reviews_5_comments__per_page=100.json"

check "login formatter prints the token login" "me" "$(gh4 auth-check --format login)"

check "review-pending returns the pending review and its comments" "5 2 me" \
  "$(gh4 review-pending 7 | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["review"]["id"], len(d["comments"]), d["login"])')"

check "review-pending for another author finds nothing" "None 0 nobody" \
  "$(gh4 review-pending 7 --author nobody | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["review"], len(d["comments"]), d["login"])')"

printf '%s' '{"id":9,"node_id":"PRR_9","state":"PENDING","user":{"login":"me"}}' > "$F4/POST_repos_acme_thing_pulls_7_reviews.json"
cat > "$WORK/pending.json" <<'JSON'
[{"path":"src/a.py","line":12,"body":"Consider renaming this."},
 {"path":"src/b.py","line":30,"start_line":25,"body":"This block repeats the one above."}]
JSON

# No PENDING review by "me" yet: the fixture holds only a submitted one and a
# pending one by a deleted account.
printf '%s' '[{"id":6,"node_id":"PRR_6","state":"COMMENTED","user":{"login":"me"}},{"id":7,"node_id":"PRR_7","state":"PENDING","user":null}]' \
  > "$F4/GET_repos_acme_thing_pulls_7_reviews__per_page=100.json"
: > "$F4/sent.jsonl"
gh4 review-pending-create 7 --comments-file "$WORK/pending.json" >/dev/null
payload=$(python3 -c "
import json
for line in open('$F4/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'POST' and row['path'].endswith('/pulls/7/reviews'):
        b = row['body']
        print(b['commit_id'], 'event' in b, len(b['comments']), b['comments'][0]['side'], b['comments'][1]['start_line'], b['comments'][1]['start_side'])
")
check "review-pending-create sends commit_id and comments, never event" "abc123 False 2 RIGHT 25 RIGHT" "$payload"

printf '%s' '[{"id":5,"node_id":"PRR_5","state":"PENDING","user":{"login":"me"}},{"id":6,"node_id":"PRR_6","state":"COMMENTED","user":{"login":"me"}},{"id":7,"node_id":"PRR_7","state":"PENDING","user":null}]' \
  > "$F4/GET_repos_acme_thing_pulls_7_reviews__per_page=100.json"
check_status "review-pending-create refuses when a PENDING review exists" 1 gh4 review-pending-create 7 --comments-file "$WORK/pending.json"
check "the refusal names the existing review and the add subcommand" "id 5 review-pending-add" \
  "$(gh4 review-pending-create 7 --comments-file "$WORK/pending.json" 2>&1 >/dev/null | grep -oE 'id 5|review-pending-add' | paste -sd' ' -)"
check "the refusal is one error line and no traceback" "1 0" "$(errshape gh4 review-pending-create 7 --comments-file "$WORK/pending.json")"

# Each malformed comments file is refused by the validator, before any request:
# the message names the defect, so a refusal by the guard above cannot pass for it.
printf '%s' '{"path":"x"}' > "$WORK/bad-object.json"
printf '%s' '[]' > "$WORK/bad-empty.json"
printf '%s' '[{"path":"a","line":3}]' > "$WORK/bad-nobody.json"
printf '%s' '[{"path":"a","line":"3","body":"b"}]' > "$WORK/bad-line.json"
printf '%s' '[{"path":"a","line":3,"start_line":3,"body":"b"}]' > "$WORK/bad-range.json"
for case in object empty nobody line range; do
  check_status "a bad comments file ($case) exits 1" 1 gh4 review-pending-create 7 --comments-file "$WORK/bad-$case.json"
  check "a bad comments file ($case) is one error line and no traceback" "1 0" "$(errshape gh4 review-pending-create 7 --comments-file "$WORK/bad-$case.json")"
done
check "the validator names the array rule (object)" "non-empty JSON array" \
  "$(gh4 review-pending-create 7 --comments-file "$WORK/bad-object.json" 2>&1 >/dev/null | grep -o 'non-empty JSON array' | head -1)"
check "the validator names the array rule (empty)" "non-empty JSON array" \
  "$(gh4 review-pending-create 7 --comments-file "$WORK/bad-empty.json" 2>&1 >/dev/null | grep -o 'non-empty JSON array' | head -1)"
check "the validator names the field" "body" \
  "$(gh4 review-pending-create 7 --comments-file "$WORK/bad-nobody.json" 2>&1 >/dev/null | grep -o 'body' | head -1)"
check "the validator names the line rule" "line must be an integer" \
  "$(gh4 review-pending-create 7 --comments-file "$WORK/bad-line.json" 2>&1 >/dev/null | grep -o 'line must be an integer' | head -1)"
check "the validator names the range rule" "start_line" \
  "$(gh4 review-pending-create 7 --comments-file "$WORK/bad-range.json" 2>&1 >/dev/null | grep -o 'start_line' | head -1)"
check "no request is sent for a bad comments file" "0" \
  "$(: > "$F4/sent.jsonl"; gh4 review-pending-create 7 --comments-file "$WORK/bad-range.json" >/dev/null 2>&1; wc -l < "$F4/sent.jsonl" | tr -d ' ')"
check_status "a missing comments file exits 1" 1 gh4 review-pending-create 7 --comments-file "$WORK/nope.json"

printf '%s' '{"id":5,"node_id":"PRR_5","state":"PENDING","user":{"login":"me"}}' > "$F4/GET_repos_acme_thing_pulls_7_reviews_5.json"
printf '%s' '{"id":6,"node_id":"PRR_6","state":"COMMENTED","user":{"login":"me"}}' > "$F4/GET_repos_acme_thing_pulls_7_reviews_6.json"
printf '%s' '{"id":8,"node_id":"PRR_8","state":"PENDING","user":{"login":"someone-else"}}' > "$F4/GET_repos_acme_thing_pulls_7_reviews_8.json"
printf '%s' '{"addPullRequestReviewThread":{"thread":{"id":"PRRT_1","comments":{"nodes":[{"id":"PRRC_1"}]}}}}' > "$F4/graphql.json"
printf 'Rename `foo` to say what it holds.\n' > "$WORK/thread.md"

: > "$F4/sent.jsonl"
gh4 review-pending-add 7 --review-id 5 --path src/a.py --line 12 --body-file "$WORK/thread.md" >/dev/null
mutation=$(python3 -c "
import json
rows = [json.loads(l) for l in open('$F4/sent.jsonl') if '\"query\"' in l]
q, v = rows[-1]['query'], rows[-1]['variables']
print('addPullRequestReviewThread' in q, 'pullRequestReviewId' in q, v['review'], v['pr'], v['path'], v['line'], v['side'], 'startLine' in v, v['body'].startswith('Rename'))
")
check "review-pending-add sends the thread mutation with both ids" "True True PRR_5 PR_kwDO src/a.py 12 RIGHT False True" "$mutation"

: > "$F4/sent.jsonl"
gh4 review-pending-add 7 --review-id 5 --path src/a.py --line 12 --start-line 8 --body-file "$WORK/thread.md" >/dev/null
check "review-pending-add sends a range as startLine and startSide" "8 RIGHT" \
  "$(python3 -c "
import json
rows = [json.loads(l) for l in open('$F4/sent.jsonl') if '\"query\"' in l]
v = rows[-1]['variables']
print(v.get('startLine'), v.get('startSide'))
")"

check_status "a start line not below the line exits 1" 1 gh4 review-pending-add 7 --review-id 5 --path src/a.py --line 12 --start-line 12 --body-file "$WORK/thread.md"
check "a submitted review is refused by state" "not PENDING" \
  "$(gh4 review-pending-add 7 --review-id 6 --path src/a.py --line 12 --body-file "$WORK/thread.md" 2>&1 >/dev/null | grep -o 'not PENDING' | head -1)"
check "another user's pending review is refused by name" "someone-else" \
  "$(gh4 review-pending-add 7 --review-id 8 --path src/a.py --line 12 --body-file "$WORK/thread.md" 2>&1 >/dev/null | grep -o 'someone-else' | head -1)"
check "a refused add is one error line and no traceback" "1 0" \
  "$(errshape gh4 review-pending-add 7 --review-id 8 --path src/a.py --line 12 --body-file "$WORK/thread.md")"
check_status "a missing review exits 4" 4 gh4 review-pending-add 7 --review-id 404 --path src/a.py --line 12 --body-file "$WORK/thread.md"
check "no mutation is sent for a refused add" "0" \
  "$(: > "$F4/sent.jsonl"; gh4 review-pending-add 7 --review-id 6 --path src/a.py --line 12 --body-file "$WORK/thread.md" >/dev/null 2>&1; grep -c '"query"' "$F4/sent.jsonl")"
check_status "an empty body file exits 1" 1 sh -c ": > '$WORK/empty-thread.md'; $(printf '%q ' env GH_FIXTURES="$F4" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py") review-pending-add 7 --review-id 5 --path src/a.py --line 12 --body-file '$WORK/empty-thread.md'"

printf '%s' '[{"user":{"login":"other"},"body":"Merci."},{"user":{"login":"me"},"body":"Please rename this."},{"user":{"login":"me"},"body":"Second one."},{"user":null,"body":"ghost"}]' \
  > "$F4/GET_repos_acme_thing_pulls_comments__sort=created&direction=desc&per_page=100.json"
check "repo-review-comments filters on the author" "2" \
  "$(gh4 repo-review-comments --author me --json | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"
check "repo-review-comments honours --limit" "1" \
  "$(gh4 repo-review-comments --author me --limit 1 --json | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"
check "a deleted-account author does not crash the filter" "2" \
  "$(gh4 repo-review-comments --author me --json | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"
check "repo-review-comments asks for the newest first" "1" \
  "$(: > "$F4/sent.jsonl"; gh4 repo-review-comments >/dev/null; grep -c 'sort=created&direction=desc&per_page=100' "$F4/sent.jsonl")"
check "comment-bodies prints the bodies only" "Please rename this.|---|Second one." \
  "$(gh4 repo-review-comments --author me --format comment-bodies | paste -sd'|' -)"
check "comment-bodies on an empty list prints nothing" "" \
  "$(gh4 repo-review-comments --author nobody --format comment-bodies)"
check "login formatter on a list of comments prints empty" "" \
  "$(gh4 repo-review-comments --format login)"
check_status "login formatter on a list of comments exits 0" 0 gh4 repo-review-comments --format login

summary=$(gh4 review-pending 7 --format pending-review-summary)
check "pending-review-summary heads with id, node_id, state, count" "id 5 node_id PRR_5 state PENDING comments 2" \
  "$(printf '%s\n' "$summary" | head -4 | paste -sd' ' -)"
check "pending-review-summary tables path, position and commit" "| src/b.py | 9 | abc123 |" \
  "$(printf '%s\n' "$summary" | tail -1)"
check "pending-review-summary prints none without a review" "none" \
  "$(gh4 review-pending 7 --author nobody --format pending-review-summary)"

# A separate fixture write, restored right after: the review-5 comments
# fixture above is shared with the count and table checks just above, so a
# third entry here would change their expected values.
cp "$F4/GET_repos_acme_thing_pulls_7_reviews_5_comments__per_page=100.json" "$WORK/reviews-5-comments-orig.json"
printf '%s' '[{"path":"src/a.py","position":3,"commit_id":"abc123","body":"x"},{"path":"src/b.py","position":9,"commit_id":"abc123","body":"y"},{"path":"src/c.py","line":4,"body":"z"}]' \
  > "$F4/GET_repos_acme_thing_pulls_7_reviews_5_comments__per_page=100.json"
check "pending-review-summary uses a sentinel for a missing commit_id" "| src/c.py | 4 | ? |" \
  "$(gh4 review-pending 7 --format pending-review-summary | tail -1)"
cp "$WORK/reviews-5-comments-orig.json" "$F4/GET_repos_acme_thing_pulls_7_reviews_5_comments__per_page=100.json"


for needle in '--sha' 'GH_MERGE_WAIT' 'asynchronous merge endpoint'; do
  check "REFERENCE.md documents '$needle'" "1" \
    "$(grep -qF -- "$needle" "$SKILLDOC" && echo 1 || echo 0)"
done

# Read the live parser: a subcommand that exists but is not written down is one
# no skill will ever call, so the suite enforces the documentation rather than
# trusting the author to remember.
undocumented=$(python3 - "$GHDIR" "$SKILLDOC" <<'PYDOC'
import sys
sys.path.insert(0, sys.argv[1])
import gh
parser = gh.build_parser()
actions = [a for a in parser._actions if a.dest == "command"]
names = sorted(actions[0].choices) if actions else []
doc = open(sys.argv[2], encoding="utf-8").read()
print(" ".join(n for n in names if "`%s`" % n not in doc))
PYDOC
)
check "every subcommand is documented" "" "$undocumented"

undocumented_formats=$(python3 - "$GHDIR" "$SKILLDOC" <<'PYFMT'
import sys
sys.path.insert(0, sys.argv[1])
from ghlib import fmt
doc = open(sys.argv[2], encoding="utf-8").read()
print(" ".join(n for n in sorted(fmt._FORMATTERS) if "`%s`" % n not in doc))
PYFMT
)
check "every formatter is documented" "" "$undocumented_formats"

# No relative .claude/skills path may survive the move into a plugin.
stale=$(grep -rn '\.claude/skills/' "$ROOT/engine" 2>/dev/null || true)
check "no relative skill paths" "" "$stale"


echo "== fallback skill =="

# Plugins built on earlier releases run skills/github-curl/gh.py: it must keep
# behaving as the engine itself, output and exit codes alike.
SHIM="$ROOT/skills/github-curl/gh.py"
check "the former entry point runs the engine" "someone" \
  "$(env GH_FIXTURES="$F2" GH_TOKEN=x GH_REPO=acme/thing python3 "$SHIM" auth-check --format login)"
check_status "the former entry point keeps the engine's exit codes" 1 \
  env GH_FIXTURES="$F2" GH_TOKEN=x GH_REPO=acme/thing python3 "$SHIM" pr-comment 7 --body-file "$WORK/nope.md"
check "the fallback skill points at the engine" "1" \
  "$(grep -cF '${CLAUDE_PLUGIN_ROOT}/engine/gh.py' "$ROOT/skills/github-curl/SKILL.md")"
check "the fallback skill defers to the native tool" "1" \
  "$(grep -qF 'mcp__github__gh' "$ROOT/skills/github-curl/SKILL.md" && echo 1 || echo 0)"

echo "== writing rules =="

# One file per kind of text, and the references every kind follows.
for name in commits.md pull-requests.md security-updates.md comments.md references.md; do
  check "engine/writing/$name exists" "yes" "$([ -f "$ROOT/engine/writing/$name" ] && echo yes || echo no)"
done
# A refusal (the rule strings of engine/ghlib/writing.py, its comments left out) that names a file and a section sends the model to a heading that exists there.
dangling=$(python3 - "$ROOT" <<'PYCITE'
import re, sys
root = sys.argv[1]
src = "".join(l for l in open(root + "/engine/ghlib/writing.py", encoding="utf-8") if not l.lstrip().startswith("#"))
missing = []
for name, section in sorted(set(re.findall(r"writing/([\w-]+\.md), « ([^»]+) »", src))):
    try:
        text = open(root + "/engine/writing/" + name, encoding="utf-8").read()
    except OSError:
        missing.append(name)
        continue
    if not re.search(r"^#+ " + re.escape(section) + r"$", text, re.M):
        missing.append(name + " « " + section + " »")
for name in sorted(set(re.findall(r"writing/([\w-]+\.md)", src))):
    try:
        open(root + "/engine/writing/" + name, encoding="utf-8").close()
    except OSError:
        missing.append(name)
print(",".join(sorted(set(missing))))
PYCITE
)
check "every file and section a writing refusal cites exists" "" "$dangling"
check "REFERENCE.md gives the image title bound" "1" \
  "$(grep -qF -- '100 characters or fewer' "$SKILLDOC" && echo 1 || echo 0)"

# Fence-aware: a ";" inside a fenced example is code, not prose.
semicolons=$(python3 - "$ROOT"/engine/writing/*.md <<'PYSEMI'
import sys
FENCE = chr(96) * 3
count = 0
for path in sys.argv[1:]:
    in_fence = False
    for line in open(path, encoding="utf-8"):
        stripped = line.rstrip("\n")
        if stripped.startswith(FENCE):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        count += stripped.count(";")
print(count)
PYSEMI
)
check "no semicolon outside fences in the writing rules" "0" "$semicolons"


echo "== install =="

# commands/install.md and commands/doctor.md both tell the user to run
# "${CLAUDE_PLUGIN_ROOT}/install.sh" directly, and their allowed-tools scope
# Bash to that exact executable path. Invoking it through "/bin/bash" (as the
# rest of this suite does, below) works regardless of the file's own mode and
# would never catch a missing execute bit, so this checks the mode itself.
check "install.sh is executable" "executable" \
  "$([ -x "$ROOT/install.sh" ] && echo executable || echo not-executable)"

mkdir -p "$WORK/cfg"

inst() {
  env HOME="$WORK" GH_SKIP_AUTH=1 \
    sh -c "cd '$WORK/repo' && /bin/bash '$ROOT/install.sh'"
}

check_status "install.sh succeeds" 0 inst

# It must write nothing: compare the whole listing before and after.
before=$(find "$WORK/cfg" -type f | sort)
inst >/dev/null 2>&1
check "install.sh writes nothing" "$before" "$(find "$WORK/cfg" -type f | sort)"

check "every command declares a description" "$(ls "$ROOT"/commands/*.md | wc -l | tr -d ' ')" \
  "$(grep -l '^description:' "$ROOT"/commands/*.md 2>/dev/null | wc -l | tr -d ' ')"

check "no uninstall script exists" "" \
  "$(ls "$ROOT/uninstall.sh" 2>/dev/null || true)"

echo "== install: gh and its browser sign-in =="

# Every external command install.sh may run is faked: nothing is installed and
# no browser opens. PATH holds only the fakes and a few links to system tools,
# so a real gh or brew on this machine is never found.
SYS="$WORK/sysbin"
mkdir -p "$SYS"
for t in bash sh git curl sed awk head mktemp seq nohup sleep rm cp chmod mkdir tar cat grep tr dirname env ls touch shasum sha256sum gzip; do
  p=$(command -v "$t") && ln -sf "$p" "$SYS/$t" || :
done
# The interpreter itself, not a version-manager shim that needs its own PATH.
ln -sf "$(python3 -c 'import sys; print(sys.executable)')" "$SYS/python3"

# A token value the fake gh holds once signed in. It must never reach output.
SECRET="gho_FAKESECRET0123456789"

# new_fakes <dir>: an empty fake-bin directory with a call log.
new_fakes() {
  rm -rf "$1" && mkdir -p "$1" && : > "$1/calls.log"
  # open / xdg-open: log the URL instead of starting a browser.
  for t in open xdg-open; do
    printf '#!/bin/sh\necho "%s $*" >> "%s/calls.log"\n' "$t" "$1" > "$1/$t"
    chmod +x "$1/$t"
  done
  printf '#!/bin/sh\nexit 1\n' > "$1/sudo" && chmod +x "$1/sudo"
}

# fake_gh <file> <dir>: a gh with no token until "$dir/authed" exists. Its
# login prints a one-time code the way gh does without a terminal.
fake_gh() {
  cat > "$1" <<GH
#!/bin/sh
echo "gh \$*" >> "$2/calls.log"
case "\$1 \$2" in
  "auth token") [ -f "$2/authed" ] && { echo "$SECRET"; exit 0; }; exit 1 ;;
  "auth login") echo "! First copy your one-time code: ABCD-1234" >&2
                echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2 ;;
esac
GH
  chmod +x "$1"
}

# fake_uname <dir> <system> <machine>
fake_uname() {
  printf '#!/bin/sh\ncase "$1" in -m) echo %s ;; *) echo %s ;; esac\n' "$3" "$2" > "$1/uname"
  chmod +x "$1/uname"
}

# run_install <dir> <home> [args...]: install.sh from the GitHub clone.
run_install() {
  local dir="$1" home="$2"
  shift 2
  env -u GH_TOKEN HOME="$home" PATH="$dir:$SYS" \
    /bin/bash -c "cd '$WORK/repo' && /bin/bash '$ROOT/install.sh' $*" </dev/null 2>&1
}

# macOS, no gh: Homebrew installs it, then the sign-in starts.
F="$WORK/fk-mac"
new_fakes "$F"
fake_uname "$F" Darwin arm64
cat > "$F/brew" <<BREW
#!/bin/sh
echo "brew \$*" >> "$F/calls.log"
BREW
printf 'cp "%s/gh.src" "%s/gh"\n' "$F" "$F" >> "$F/brew"
chmod +x "$F/brew"
fake_gh "$F/gh.src" "$F"
out=$(run_install "$F" "$WORK/home-mac"); code=$?
check "missing gh on macOS: brew install gh" "brew install gh" "$(grep '^brew' "$F/calls.log")"
check "missing gh on macOS: web sign-in started" "gh auth login --web --git-protocol https --hostname github.com" \
  "$(grep '^gh auth login' "$F/calls.log")"
check "sign-in opens the device page" "open https://github.com/login/device" "$(grep '^open' "$F/calls.log")"
check "sign-in prints the one-time code" "1" "$(printf '%s' "$out" | grep -c 'ABCD-1234')"
check "sign-in started exits 14" "14" "$code"

# gh present, no token: nothing installed, the sign-in starts.
F="$WORK/fk-notoken"
new_fakes "$F"
fake_uname "$F" Darwin arm64
printf '#!/bin/sh\necho "brew $*" >> "%s/calls.log"\n' "$F" > "$F/brew" && chmod +x "$F/brew"
fake_gh "$F/gh" "$F"
out=$(run_install "$F" "$WORK/home-notoken"); code=$?
check "no token: brew not run" "" "$(grep '^brew' "$F/calls.log")"
check "no token: gh auth login --web run" "gh auth login --web --git-protocol https --hostname github.com" \
  "$(grep '^gh auth login' "$F/calls.log")"
check "no token: exits 14" "14" "$code"

# gh prints its code and exits between the loop's read of the log and its
# liveness check. The fake gh waits until the fake sed has taken its read, then
# prints and exits. The fake sed holds the output for 0.5 s, so the check comes
# after gh has exited.
F="$WORK/fk-race"
new_fakes "$F"
fake_uname "$F" Darwin arm64
fake_gh "$F/gh" "$F"
sed -i.bak 's|^  "auth login") echo|  "auth login") i=0; while [ ! -f "'"$F"'/read" ] \&\& [ \$i -lt 100 ]; do sleep 0.05; i=\$((i+1)); done; echo|' "$F/gh" && rm -f "$F/gh.bak"
cat > "$F/sed" <<SED
#!/bin/sh
out=\$("$SYS/sed" "\$@")
touch "$F/read"
sleep 0.5
printf '%s\n' "\$out"
SED
chmod +x "$F/sed"
out=$(run_install "$F" "$WORK/home-race"); code=$?
check "gh exits right after printing its code: exits 14" "14" "$code"
check "gh exits right after printing its code: the code is shown" "1" "$(printf '%s' "$out" | grep -c 'ABCD-1234')"

# Token present: nothing installed, no sign-in, no browser, and the token
# never shows.
touch "$F/authed"
: > "$F/calls.log"
out=$(run_install "$F" "$WORK/home-notoken"); code=$?
check "token present: exits 0" "0" "$code"
check "token present: only asks gh whether a token exists" "" \
  "$(grep -v '^gh auth token' "$F/calls.log")"
check "token present: the token never appears in output" "0" "$(printf '%s' "$out" | grep -c "$SECRET")"

# --check (/github:doctor) installs nothing and starts no sign-in.
F="$WORK/fk-check"
new_fakes "$F"
fake_uname "$F" Darwin arm64
printf '#!/bin/sh\necho "brew $*" >> "%s/calls.log"\n' "$F" > "$F/brew" && chmod +x "$F/brew"
out=$(run_install "$F" "$WORK/home-check" --check); code=$?
check "--check without gh: nothing run" "" "$(cat "$F/calls.log")"
check "--check without gh: exits 12" "12" "$code"
check "--check without gh: names /github:install" "fix:   /github:install" "$(printf '%s' "$out" | grep '^fix:')"

# Linux without root: the release archive lands in ~/.local/bin.
F="$WORK/fk-linux"
new_fakes "$F"
fake_uname "$F" Linux x86_64
printf '#!/bin/sh\necho 1000\n' > "$F/id" && chmod +x "$F/id"
printf '#!/bin/sh\necho "apt-get $*" >> "%s/calls.log"\n' "$F" > "$F/apt-get" && chmod +x "$F/apt-get"
mkdir -p "$WORK/rel/gh_9.9.9_linux_amd64/bin"
fake_gh "$WORK/rel/gh_9.9.9_linux_amd64/bin/gh" "$F"
tar -czf "$WORK/rel/gh.tar.gz" -C "$WORK/rel" gh_9.9.9_linux_amd64
sum=$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$WORK/rel/gh.tar.gz")
printf '%s  gh_9.9.9_linux_amd64.tar.gz\n' "$sum" > "$WORK/rel/checksums.txt"
cat > "$F/curl" <<CURL
#!/bin/sh
echo "curl \$*" >> "$F/calls.log"
out=""; url=""
while [ \$# -gt 0 ]; do
  case "\$1" in -o) out="\$2"; shift ;; -*) ;; *) url="\$1" ;; esac
  shift
done
case "\$url" in
  */releases/latest) echo '{"tag_name": "v9.9.9"}' ;;
  */gh_9.9.9_linux_amd64.tar.gz) cp "$WORK/rel/gh.tar.gz" "\$out" ;;
  */gh_9.9.9_checksums.txt) cp "$WORK/rel/checksums.txt" "\$out" ;;
  *) exit 22 ;;
esac
CURL
chmod +x "$F/curl"
out=$(run_install "$F" "$WORK/home-linux"); code=$?
check "Linux without root: gh in ~/.local/bin" "executable" \
  "$([ -x "$WORK/home-linux/.local/bin/gh" ] && echo executable || echo missing)"
check "Linux without root: package manager not run" "" "$(grep '^apt-get' "$F/calls.log")"
check "Linux without root: sign-in started" "gh auth login --web --git-protocol https --hostname github.com" \
  "$(grep '^gh auth login' "$F/calls.log")"
check "Linux opens the device page with xdg-open" "xdg-open https://github.com/login/device" \
  "$(rm -f "$F/open"; : > "$F/calls.log"; run_install "$F" "$WORK/home-linux" >/dev/null; grep '^xdg-open' "$F/calls.log")"

# A checksum mismatch, or no checksum line for the archive, installs nothing.
for case in mismatch missing; do
  if [ "$case" = mismatch ]; then
    printf '%s  gh_9.9.9_linux_amd64.tar.gz\n' "$(printf '0%.0s' $(seq 1 64))" > "$WORK/rel/checksums.txt"
  else
    printf '%s  gh_9.9.9_linux_arm64.tar.gz\n' "$sum" > "$WORK/rel/checksums.txt"
  fi
  : > "$F/calls.log"
  out=$(run_install "$F" "$WORK/home-$case"); code=$?
  check "checksum $case: ~/.local/bin/gh absent" "absent" \
    "$([ -e "$WORK/home-$case/.local/bin/gh" ] && echo present || echo absent)"
  check "checksum $case: refused with exit 11" "11" "$code"
  check "checksum $case: no sign-in" "" "$(grep '^gh auth login' "$F/calls.log")"
done

# Linux as root: the system package manager installs gh.
F="$WORK/fk-root"
new_fakes "$F"
fake_uname "$F" Linux x86_64
printf '#!/bin/sh\necho 0\n' > "$F/id" && chmod +x "$F/id"
fake_gh "$F/gh.src" "$F"
printf '#!/bin/sh\necho "apt-get $*" >> "%s/calls.log"\ncp "%s/gh.src" "%s/gh"\n' "$F" "$F" "$F" > "$F/apt-get"
chmod +x "$F/apt-get"
out=$(run_install "$F" "$WORK/home-root"); code=$?
check "Linux as root: apt-get install -y gh" "apt-get install -y gh" "$(grep '^apt-get' "$F/calls.log")"

# The engine's own message, when a call needs a token and finds none.
F="$WORK/fk-engine"
new_fakes "$F"
fake_gh "$F/gh" "$F"
check "engine without a token names /github:install" "error: no GitHub token; run /github:install" \
  "$(env -u GH_TOKEN HOME="$WORK/home-engine" PATH="$F:$SYS" python3 "$ROOT/engine/gh.py" auth-check 2>&1 | grep '^error:')"

# preflight's fix line for a missing token.
check "preflight without a token names /github:install" "fix:   /github:install" \
  "$(env -u GH_TOKEN HOME="$WORK/home-engine" PATH="$F:$SYS" /bin/bash -c "cd '$WORK/repo' && /bin/bash '$ROOT/scripts/preflight.sh'" 2>&1 | grep '^fix:')"

echo "== install and doctor need no repository =="

# Outside any git repository, with the sign-in present: both succeed.
F="$WORK/fk-norepo"
new_fakes "$F"
fake_gh "$F/gh" "$F"
touch "$F/authed"
mkdir -p "$WORK/plain-dir"
for args in "" "--check"; do
  check "install.sh${args:+ $args} outside a repository exits 0" "0" \
    "$(env -u GH_TOKEN HOME="$WORK/home-norepo" PATH="$F:$SYS" \
      /bin/bash -c "cd '$WORK/plain-dir' && /bin/bash '$ROOT/install.sh' $args" </dev/null >/dev/null 2>&1; echo $?)"
done

# A call that works on a repository still refuses outside one, with its pair.
out=$(env -u GH_TOKEN HOME="$WORK/home-norepo" PATH="$F:$SYS" \
  /bin/bash -c "cd '$WORK/plain-dir' && /bin/bash '$ROOT/scripts/preflight.sh'" 2>&1); code=$?
check "preflight outside a repository exits 13" "13" "$code"
check "preflight outside a repository names the remedy" \
  "error: no git remote named origin⏎fix:   run this from a GitHub repository clone" \
  "$(printf '%s' "$out" | joinlines)"
check "engine outside a repository refuses" "error: no GitHub origin remote; pass --repo owner/name" \
  "$(env GH_TOKEN=x HOME="$WORK/home-norepo" PATH="$F:$SYS" \
    /bin/bash -c "cd '$WORK/plain-dir' && python3 '$ROOT/engine/gh.py' pr-list" 2>&1 | grep '^error:')"

echo "== doctor.md matches the retired exit code =="

check "doctor.md documents no exit 10" "" \
  "$(grep -c '^| `10`' "$ROOT/commands/doctor.md" | grep -v '^0$')"

echo "== repository policy =="

check "no attribution trailers in history" "0" \
  "$(cd "$ROOT" && git log --format='%B' | grep -ciE 'claude-session|co-authored-by|generated with')"

# The old plugin (the one this tool was extracted from) must not still be named
# anywhere a user or Claude actually reads or runs: the manifests, the command
# docs, the skill doc, the README, install.sh's own output, and the
# preflight/CLI code whose User-Agent header is sent to GitHub on every
# request. tests/run-tests.sh itself is deliberately excluded: it is a
# developer-only harness (never shipped to, or read by, a plugin user), and it
# necessarily spells out the very string this check searches for in its own
# source. A prior version of a similar check filtered grep -r output by the
# repository's own path, which happened to contain the string being searched
# for -- every line matched the exclusion and nothing was left to examine, so
# the check passed on broken code. This check never filters by path: it reads
# each file's content directly through git ls-files, so the search string
# appearing in this very file (or in $ROOT) cannot silently swallow a real hit.
# "pr-reviews" (the GitHub review-list subcommand and its docs) is a genuine,
# unrelated feature name that happens to start with the same prefix, so the
# pattern requires the character after "pr-review" not be "s".
#
# The file set is every file this repository ships and tracks (git ls-files),
# minus this test suite itself -- a developer-only harness, never installed
# or read as part of using the plugin, and the one file guaranteed to spell
# out the search string in its own source.
#
# The review's plugin is pr-review in this repository; claude-review, the name it
# carried in its own repository, is the old one. The hooks test files are
# never installed either: this suite runs them at its end, in the host's kit.
old_name_hits=""
for f in $(cd "$ROOT" && git ls-files); do
  case "$f" in
    tests/run-tests.sh) continue ;;
    hooks/*.test.ts) continue ;;
  esac
  hit=$(grep -inE 'claude-review' "$ROOT/$f" 2>/dev/null || true)
  if [ -n "$hit" ]; then
    old_name_hits="$old_name_hits
$f: $hit"
  fi
done
check "no user-facing file names the old plugin" "" "$old_name_hits"


echo "== comment minimisation =="

# comment-resolve must minimise a comment, not resolve a thread: the read side
# asks isMinimized, so using the thread mutation set a state nothing produced.
printf '%s' '{"minimizeComment":{"minimizedComment":{"isMinimized":true}}}' > "$F3/graphql.json"
gh3 comment-resolve IC_abc123 >/dev/null

mutation=$(python3 -c "
import json
rows = [json.loads(l) for l in open('$F3/sent.jsonl') if '\"query\"' in l]
q = rows[-1]['query']
print('minimize' if 'minimizeComment' in q and 'unminimize' not in q else
      'resolveThread' if 'resolveReviewThread' in q else 'other')
")
check "comment-resolve minimises the comment" "minimize" "$mutation"

gh3 comment-unresolve IC_abc123 >/dev/null
unmutation=$(python3 -c "
import json
rows = [json.loads(l) for l in open('$F3/sent.jsonl') if '\"query\"' in l]
print('unminimize' if 'unminimizeComment' in rows[-1]['query'] else 'other')
")
check "comment-unresolve restores the comment" "unminimize" "$unmutation"

# thread-resolve keeps using the thread mutation — the two are not interchangeable.
gh3 thread-resolve PRRT_xyz >/dev/null
tmutation=$(python3 -c "
import json
rows = [json.loads(l) for l in open('$F3/sent.jsonl') if '\"query\"' in l]
print('resolveThread' if 'resolveReviewThread' in rows[-1]['query'] else 'other')
")
check "thread-resolve still resolves a thread" "resolveThread" "$tmutation"

# comment-resolved must read isMinimized off the Minimizable interface, not
# just IssueComment: a review body (PRR_...), a commit comment or a review
# comment answer an empty node under the old query and read as "not minimized".
printf '%s' '{"node":{"isMinimized":true,"minimizedReason":"resolved"}}' > "$F3/graphql.json"
gh3 comment-resolved PRR_kwDOFgZ9Fc8AAAABN_aweg >/dev/null
resolved_query=$(python3 -c "
import json
rows = [json.loads(l) for l in open('$F3/sent.jsonl') if '\"query\"' in l]
print('minimizable' if 'Minimizable' in rows[-1]['query'] else 'other')
")
check "comment-resolved asks the Minimizable interface" "minimizable" "$resolved_query"

resolved_state=$(gh3 comment-resolved PRR_kwDOFgZ9Fc8AAAABN_aweg | python3 -c 'import json,sys; print(json.load(sys.stdin)["node"]["isMinimized"])')
check "a minimized review body reads as minimized" "True" "$resolved_state"


echo "== skills call only what exists =="

# The reverse of the documentation check. That one asks "is everything that exists
# written down"; this one asks "does everything written down exist". Its absence is
# what let process-comments ship calling ten subcommands that were never there.
phantom=$(python3 - "$GHDIR" "$ROOT" <<'PYREV'
import os, re, sys
sys.path.insert(0, sys.argv[1])
import gh
from ghlib import fmt
subs = set([a for a in gh.build_parser()._actions if a.dest == "command"][0].choices)
fmts = set(fmt._FORMATTERS)
bad = []
name = "REFERENCE.md"
path = os.path.join(sys.argv[2], "engine", name)
for i, line in enumerate(open(path, encoding="utf-8"), 1):
    m = re.search(r'python3\s+"\$GH"\s+([a-z][a-z0-9-]+)', line)
    if m and m.group(1) not in subs:
        bad.append("%s:%d subcommand %s" % (name, i, m.group(1)))
    for f in re.finditer(r'--format\s+([a-z][a-z0-9-]+)', line):
        if f.group(1) not in fmts:
            bad.append("%s:%d format %s" % (name, i, f.group(1)))
print(" ".join(bad))
PYREV
)
check "every skill invocation names something real" "" "$phantom"


echo "== stdin json =="

F6="$WORK/fix6"; mkdir -p "$F6"
gh6() { env GH_FIXTURES="$F6" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }

# argv6 <json>: the argument vector --stdin-json builds, without running it.
argv6() {
  printf '%s' "$1" | python3 -c "
import json, sys, tempfile
sys.path.insert(0, '$GHDIR')
import gh
from ghlib import errors, stdinjson
with tempfile.TemporaryDirectory() as d:
    try:
        print(' '.join(stdinjson.build_argv(gh.build_parser(), json.load(sys.stdin), d)))
    except errors.GhError as e:
        print('error: ' + e.message)
"
}

check "stdin json puts flags before -- and positionals after" \
  "pr-checks --format=checks-status --repo=acme/thing -- 12" \
  "$(argv6 '{"command":"pr-checks","args":{"format":"checks-status","pr":12},"repo":"acme/thing"}')"
check "stdin json maps the mod's positional names onto argparse dests" \
  "label-add -- 12 bug ui" \
  "$(argv6 '{"command":"label-add","args":{"pr":12,"label":["bug","ui"]}}')"
check "stdin json repeats append flags" \
  "image-upload --title=B --title=A -- a.png b.png" \
  "$(argv6 '{"command":"image-upload","args":{"file":["a.png","b.png"],"title":["B","A"]}}')"
check "stdin json asks the full object for a request that says full" \
  "pr-list --json" "$(argv6 '{"command":"pr-list","full":true}')"
check "stdin json leaves a named format to a request that says full" \
  "pr-get --format=pr-number" "$(argv6 '{"command":"pr-get","args":{"format":"pr-number"},"full":true}')"
check "stdin json leaves full out when it is not true" \
  "pr-list" "$(argv6 '{"command":"pr-list","full":false}')"
check "stdin json passes pr-get's pr as its flag" \
  "pr-get --pr=12" \
  "$(argv6 '{"command":"pr-get","args":{"pr":12}}')"
check "stdin json sets store_true flags" \
  "pr-create --title=T --draft" \
  "$(argv6 '{"command":"pr-create","args":{"title":"T","draft":true}}')"
check "stdin json leaves out -- when there are no positionals" \
  "pr-list" "$(argv6 '{"command":"pr-list"}')"
printf 'A body.\n' > "$WORK/given-body.md"
printf '[]' > "$WORK/given-comments.json"
ln -sf /etc/hosts "$WORK/hosts-link.md"
REALWORK=$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$WORK")
SCRATCH='error: body-file must be a file in the session scratchpad (a temp directory)'
check "stdin json passes a scratchpad body-file as its resolved path" \
  "pr-comment --body-file=$REALWORK/given-body.md -- 7" \
  "$(argv6 '{"command":"pr-comment","args":{"pr":7,"body-file":"'"$WORK"'/given-body.md"}}')"
check "stdin json passes a scratchpad comments-file as its resolved path" \
  "review-submit --event=COMMENT --comments-file=$REALWORK/given-comments.json -- 7" \
  "$(argv6 '{"command":"review-submit","args":{"pr":7,"event":"COMMENT","comments-file":"'"$WORK"'/given-comments.json"}}')"
check "stdin json refuses body and body-file together" \
  'error: pass "body" or "body-file", not both' \
  "$(argv6 '{"command":"pr-comment","args":{"pr":7,"body":"x","body-file":"'"$WORK"'/given-body.md"}}')"
check "stdin json refuses a body-file outside a temp directory" \
  "$SCRATCH" "$(argv6 '{"command":"pr-comment","args":{"pr":7,"body-file":"/etc/hosts"}}')"
check "stdin json refuses a relative body-file" \
  "$SCRATCH" "$(argv6 '{"command":"pr-comment","args":{"pr":7,"body-file":"given-body.md"}}')"
check "stdin json refuses a temp link to a file outside" \
  "$SCRATCH" "$(argv6 '{"command":"pr-comment","args":{"pr":7,"body-file":"'"$WORK"'/hosts-link.md"}}')"
check "stdin json refuses a body-file that does not exist" \
  "$SCRATCH" "$(argv6 '{"command":"pr-comment","args":{"pr":7,"body-file":"'"$WORK"'/nope.md"}}')"
check "stdin json refuses a comments-file outside a temp directory" \
  'error: comments-file must be a file in the session scratchpad (a temp directory)' \
  "$(argv6 '{"command":"review-submit","args":{"pr":7,"event":"COMMENT","comments-file":"/etc/hosts"}}')"
check "stdin json refuses json_file" \
  'error: "json_file" is managed by the engine; pass nodes' \
  "$(argv6 '{"command":"comments-resolved-batch","args":{"json_file":"/etc/hosts"}}')"
check "stdin json refuses an abbreviated flag" \
  'error: unknown argument "body-f" for pr-comment' \
  "$(argv6 '{"command":"pr-comment","args":{"pr":7,"body-f":"/etc/hosts"}}')"
check "stdin json refuses an array on a single positional" \
  'error: "pr" takes a single value, not an array' \
  "$(argv6 '{"command":"pr-update","args":{"pr":["7","--body-file=/etc/hosts"]}}')"
check "stdin json refuses an unknown key" \
  'error: unknown argument "nope" for pr-list' \
  "$(argv6 '{"command":"pr-list","args":{"nope":1}}')"

# A value shaped like a flag stays a value: after "--" for positionals, glued
# to its flag for options.
injected=$(printf '%s' '{"command":"label-add","args":{"pr":7,"label":["--body-file=/etc/hosts"]}}' | python3 -c "
import json, sys, tempfile
sys.path.insert(0, '$GHDIR')
import gh
from ghlib import stdinjson
with tempfile.TemporaryDirectory() as d:
    a = gh.build_parser().parse_args(stdinjson.build_argv(gh.build_parser(), json.load(sys.stdin), d))
print(a.names[0])
")
check "a positional starting with -- is not read as a flag" "--body-file=/etc/hosts" "$injected"
check "an option value starting with -- is not read as a flag" \
  "pr-create --title=--draft" "$(argv6 '{"command":"pr-create","args":{"title":"--draft"}}')"

# The body travels inside the JSON and must reach the API byte-identical.
printf '%s' '{"id":99}' > "$F6/POST_repos_acme_thing_issues_7_comments.json"
python3 -c "
import json, sys
print(json.dumps({'command': 'pr-comment', 'args': {'pr': 7, 'body': open(sys.argv[1], encoding='utf-8', newline='').read()}}))
" "$BODY" | gh6 --stdin-json >/dev/null
python3 -c "
import json, sys
for line in open('$F6/sent.jsonl'):
    row = json.loads(line)
    if row['path'].endswith('/issues/7/comments'):
        sys.stdout.write(row['body']['body'])
        break
" > "$WORK/sent-body6.md"
check_status "a stdin json body arrives byte-identical" 0 cmp -s "$BODY" "$WORK/sent-body6.md"

check_status "stdin that is not JSON exits 1" 1 \
  sh -c "printf 'nope' | env GH_FIXTURES='$F6' GH_TOKEN=x python3 '$GHDIR/gh.py' --stdin-json"

# The mod's command enum is a static list; it must name exactly the engine's
# subcommands and the mod's own (MOD_COMMANDS), which the engine never sees.
enum_drift=$(python3 - "$GHDIR" "$ROOT/hooks/register.ts" <<'PYENUM'
import re, sys
sys.path.insert(0, sys.argv[1])
import gh
subs = set([a for a in gh.build_parser()._actions if a.dest == "command"][0].choices)
src = open(sys.argv[2], encoding="utf-8").read()
if "export const COMMANDS = [" not in src:
    print("no COMMANDS list in register.ts")
    sys.exit()
block = src.split("export const COMMANDS = [", 1)[1].split("]", 1)[0]
names = set(re.findall(r"'([a-z-]+)'", block))
own = set()
if "export const MOD_COMMANDS = new Set([" in src:
    own = set(re.findall(r"'([a-z-]+)'", src.split("export const MOD_COMMANDS = new Set([", 1)[1].split("]", 1)[0]))
print(" ".join(sorted((subs | own) ^ names | (own & subs))))
PYENUM
)
check "the mod's COMMANDS match the engine's subcommands" "" "$enum_drift"


echo "== Ready and Not Ready labels =="

# One fixture directory per scenario, so the recorded requests of one never
# show in the next. sent7 prints the requests that carry a body or change state.
new7() { F7="$WORK/fix7-$1"; rm -rf "$F7"; mkdir -p "$F7"; }
gh7() { env GH_FIXTURES="$F7" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
sent7() {
  python3 -c "
import json, sys
for line in open(sys.argv[1] + '/sent.jsonl'):
    row = json.loads(line)
    if row['method'] != 'GET' and row['path'] != '/graphql':
        print(row['method'], row['path'], json.dumps(row['body'], sort_keys=True))
" "$F7" 2>/dev/null
}

echo "== The forge's protection =="

protect_fix() {
  new7 "protect-$1"
  printf '%s' '{"default_branch":"main"}' > "$F7/GET_repos_acme_thing.json"
  printf '%s' "$2" > "$F7/GET_repos_acme_thing_rules_branches_main__per_page=100.json"
  printf '%s' "$3" > "$F7/GET_repos_acme_thing_branches_main_protection.json"
  printf '%s' "$4" > "$F7/GET_repos_acme_thing_rulesets__per_page=100.json"
}
NONE='{"__status":404,"message":"Branch not protected"}'

protect_fix bare '[]' "$NONE" '[]'
check "protect-check names what a bare default branch allows" "unprotected main: force-push and deletion allowed
force-push: allowed
deletion: allowed" "$(gh7 protect-check)"
check "protect-check writes nothing" "" "$(sent7)"
gh7 protect-apply >/dev/null
check "protect-apply creates the ruleset on the default branch, administrators included" \
  'POST /repos/acme/thing/rulesets {"bypass_actors": [], "conditions": {"ref_name": {"exclude": [], "include": ["~DEFAULT_BRANCH"]}}, "enforcement": "active", "name": "protect the default branch", "rules": [{"type": "non_fast_forward"}, {"type": "deletion"}], "target": "branch"}' "$(sent7)"

protect_fix held '[{"type":"non_fast_forward","ruleset_id":3},{"type":"deletion","ruleset_id":3}]' "$NONE" '[]'
check "protect-check reads the rules a ruleset holds" "protected main
force-push: refused by the ruleset
deletion: refused by the ruleset" "$(gh7 protect-check)"
check "protect-apply writes nothing when both are refused" "already protected main" "$(gh7 protect-apply | head -1)"
check "protect-apply's no-op sends nothing" "" "$(sent7)"

protect_fix classic '[]' '{"allow_force_pushes":{"enabled":false},"allow_deletions":{"enabled":true}}' '[{"id":9,"name":"protect the default branch"}]'
check "protect-check reads the classic protection, and names what it leaves" "unprotected main: deletion allowed
force-push: refused by the branch protection
deletion: allowed" "$(gh7 protect-check)"
gh7 protect-apply >/dev/null
check "protect-apply updates its own ruleset rather than making a second" "PUT /repos/acme/thing/rulesets/9" "$(sent7 | cut -d' ' -f1-2)"

CI_CHECK=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["conditions"]["ci"]["check"])' "$ROOT/core/readiness.json")
protect_fix ci-bare '[{"type":"non_fast_forward","ruleset_id":3},{"type":"deletion","ruleset_id":3}]' "$NONE" '[{"id":3,"name":"protect the default branch"}]'
check "protect-check --require-ci names the CI check readiness requires when nothing requires it" "protected main; the $CI_CHECK check not required
force-push: refused by the ruleset
deletion: refused by the ruleset
the $CI_CHECK check: not required" "$(gh7 protect-check --require-ci)"
gh7 protect-apply --require-ci >/dev/null
check "protect-apply --require-ci rewrites its ruleset with the CI check readiness names, nothing bypassing it" \
  'PUT /repos/acme/thing/rulesets/3 {"bypass_actors": [], "conditions": {"ref_name": {"exclude": [], "include": ["~DEFAULT_BRANCH"]}}, "enforcement": "active", "name": "protect the default branch", "rules": [{"type": "non_fast_forward"}, {"type": "deletion"}, {"parameters": {"required_status_checks": [{"context": "'"$CI_CHECK"'"}], "strict_required_status_checks_policy": false}, "type": "required_status_checks"}], "target": "branch"}' "$(sent7)"

protect_fix ci-held '[{"type":"non_fast_forward","ruleset_id":3},{"type":"deletion","ruleset_id":3},{"type":"required_status_checks","ruleset_id":3,"parameters":{"required_status_checks":[{"context":"'"$CI_CHECK"'"}]}}]' "$NONE" '[{"id":3,"name":"protect the default branch"}]'
check "protect-apply --require-ci writes nothing when the ruleset requires the check already" "already protected main" "$(gh7 protect-apply --require-ci | head -1)"
check "protect-apply --require-ci's no-op sends nothing" "" "$(sent7)"

protect_fix ci-other '[{"type":"non_fast_forward","ruleset_id":3},{"type":"required_status_checks","ruleset_id":3,"parameters":{"required_status_checks":[{"context":"'"$CI_CHECK"'"}]}}]' "$NONE" '[{"id":3,"name":"protect the default branch"}]'
gh7 protect-apply >/dev/null
check "protect-apply without --require-ci keeps the CI check its ruleset already requires" "required_status_checks" \
  "$(sent7 | sed -n 's/.*"type": "\(required_status_checks\)".*/\1/p')"

new7 ensure-empty
check "labels-ensure creates both labels on a bare repository" "created Ready
created Not Ready" "$(gh7 labels-ensure)"
check "labels-ensure sends the house names and colours, no description" \
  'POST /repos/acme/thing/labels {"color": "27e760", "name": "Ready"}
POST /repos/acme/thing/labels {"color": "8c1455", "name": "Not Ready"}' "$(sent7)"

new7 ensure-present
printf '%s' '[{"name":"ready","color":"ffffff"},{"name":"Not Ready","color":"8c1455"},{"name":"bug","color":"d73a4a"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
check "labels-ensure reports a label present, with its colour when it differs" "present ready #ffffff
present Not Ready" "$(gh7 labels-ensure)"
check "labels-ensure never renames or recolours a present label" "" "$(sent7)"

new7 ready-swap
printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
printf '%s' '[{"name":"Not Ready"},{"name":"bug"}]' \
  > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
check "pr-readiness ready prints the state now carried" "ready" "$(gh7 pr-readiness 7 ready)"
check "pr-readiness adds the wanted label and removes the other" \
  'POST /repos/acme/thing/issues/7/labels {"labels": ["Ready"]}
DELETE /repos/acme/thing/issues/7/labels/Not%20Ready null' "$(sent7)"

new7 ready-carried-spelling
printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
printf '%s' '[{"name":"NOT READY"}]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
gh7 pr-readiness 7 ready >/dev/null
check "pr-readiness removes the other label under the spelling the pull request carries" \
  'POST /repos/acme/thing/issues/7/labels {"labels": ["Ready"]}
DELETE /repos/acme/thing/issues/7/labels/NOT%20READY null' "$(sent7)"

new7 ready-idempotent
printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
printf '%s' '[{"name":"Ready"}]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
check "pr-readiness says so when nothing changes" "ready (unchanged)" "$(gh7 pr-readiness 7 ready)"
check "pr-readiness changes nothing on a second call" "" "$(sent7)"
check "pr-readiness reads no list of the repository's labels when the pull request carries the label already" "0" \
  "$(grep -c '"path": "/repos/acme/thing/labels?' "$F7/sent.jsonl")"

# The shortcut is only for a pull request that carries the wanted label and not the other one.
new7 ready-both-carried
printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
printf '%s' '[{"name":"Ready"},{"name":"Not Ready"}]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
gh7 pr-readiness 7 ready >/dev/null
check "pr-readiness takes the other label off a pull request that carries both, after reading the repository's labels" \
  "1 DELETE /repos/acme/thing/issues/7/labels/Not%20Ready null" \
  "$(grep -c '"path": "/repos/acme/thing/labels?' "$F7/sent.jsonl") $(sent7)"
new7 ready-missing
printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
printf '%s' '[]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
gh7 pr-readiness 7 ready >/dev/null
check "pr-readiness reads the repository's labels before it puts a label the pull request lacks" "1" \
  "$(grep -c '"path": "/repos/acme/thing/labels?' "$F7/sent.jsonl")"

new7 notready-creates
printf '%s' '[{"name":"Ready"}]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
check "pr-readiness not-ready creates the missing labels first" "created Ready
created Not Ready
not-ready" "$(gh7 pr-readiness 7 not-ready)"
check "pr-readiness not-ready swaps the label" \
  'POST /repos/acme/thing/labels {"color": "27e760", "name": "Ready"}
POST /repos/acme/thing/labels {"color": "8c1455", "name": "Not Ready"}
POST /repos/acme/thing/issues/7/labels {"labels": ["Not Ready"]}
DELETE /repos/acme/thing/issues/7/labels/Ready null' "$(sent7)"

# offfails7 <scenario> <label carried> <its path> <status> <message>: both labels exist, the pull
# request is read with the one to take off, and GitHub refuses the DELETE.
offfails7() {
  new7 "$1"
  printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
    > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
  printf '[{"name":"%s"}]' "$2" > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
  printf '{"__status":%s,"message":"%s"}' "$4" "$5" > "$F7/DELETE_repos_acme_thing_issues_7_labels_$3.json"
}
offfails7 notready-gone "Not Ready" Not%20Ready 404 "Label does not exist"
out=$(gh7 pr-readiness 7 ready 2>&1)
check "pr-readiness ready succeeds when another writer took Not Ready off since the read" "0 ready" "$? $out"
offfails7 ready-gone "Ready" Ready 404 "Label does not exist"
out=$(gh7 pr-readiness 7 not-ready 2>&1)
check "pr-readiness not-ready succeeds when another writer took Ready off since the read" "0 not-ready" "$? $out"
offfails7 off-forbidden "Not Ready" Not%20Ready 403 "Resource not accessible by personal access token"
out=$(gh7 pr-readiness 7 ready 2>&1)
check "a forbidden removal still fails pr-readiness with GitHub's message" \
  "2 error: Resource not accessible by personal access token" "$? $out"
offfails7 off-notfound "Not Ready" Not%20Ready 404 "Not Found"
out=$(gh7 pr-readiness 7 ready 2>&1)
check "another 404 on the removal still fails pr-readiness" "4 error: Not Found" "$? $out"

check_status "pr-readiness refuses an unknown state" 1 gh7 pr-readiness 7 maybe

new7 bare-carries-ready
printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
printf '%s' '[{"name":"Ready"}]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
check "a bare pr-readiness prints the state the pull request carries" "ready" "$(gh7 pr-readiness 7)"
check "a bare pr-readiness writes no label" "" "$(sent7)"

new7 bare-carries-not-ready
printf '%s' '[{"name":"Ready","color":"27e760"},{"name":"Not Ready","color":"8c1455"}]' \
  > "$F7/GET_repos_acme_thing_labels__per_page=100.json"
printf '%s' '[{"name":"Not Ready"}]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
check "a bare pr-readiness prints not-ready when only Not Ready is carried" "not-ready" "$(gh7 pr-readiness 7)"
check "a bare pr-readiness on Not Ready writes nothing" "" "$(sent7)"

new7 bare-carries-none
printf '%s' '[{"name":"bug","color":"d73a4a"}]' > "$F7/GET_repos_acme_thing_issues_7_labels__per_page=100.json"
check "a bare pr-readiness prints none when no readiness label is carried" "none" "$(gh7 pr-readiness 7)"
check "a bare pr-readiness on a pull request with no readiness label writes nothing" "" "$(sent7)"
check "stdin json maps a bare pr-readiness with no state" \
  "pr-readiness -- 12" \
  "$(argv6 '{"command":"pr-readiness","args":{"pr":12}}')"

new7 create-draft
printf '%s' '{"number":12,"html_url":"https://github.com/acme/thing/pull/12"}' > "$F7/POST_repos_acme_thing_pulls.json"
check "pr-create --draft still answers the new number" "12" \
  "$(gh7 pr-create --title T --head feature-x --draft --format pr-number)"
check "pr-create --draft sends the pull request and no label: one that never was Ready carries none" \
  'POST /repos/acme/thing/pulls {"base": "main", "body": "", "draft": true, "head": "feature-x", "title": "T"}' "$(sent7)"
check "pr-create --draft reads no label either" "0" "$(grep -c 'labels' "$F7/sent.jsonl" || true)"

new7 create-line
CREATED7='{"number":12,"html_url":"https://github.com/acme/thing/pull/12","head":{"sha":"0123456789abcdef0123456789abcdef01234567"}}'
printf '%s' "$CREATED7" > "$F7/POST_repos_acme_thing_pulls.json"
check "pr-create answers one line: repository and number, URL, head, labels" \
  "acme/thing#12 https://github.com/acme/thing/pull/12 head 0123456789abcdef0123456789abcdef01234567 labels none" \
  "$(gh7 pr-create --title T --head feature-x --draft)"
check "pr-create --json answers the full pull request, as the forge sent it" "True" \
  "$(gh7 pr-create --title T --head feature-x --draft --json | python3 -c 'import json,sys; print(json.load(sys.stdin) == json.loads(sys.argv[1]))' "$CREATED7")"
new7 create-ready
printf '%s' '{"number":12,"html_url":"https://github.com/acme/thing/pull/12"}' > "$F7/POST_repos_acme_thing_pulls.json"
gh7 pr-create --title T --head feature-x >/dev/null
check "pr-create without --draft puts no label either" "0" "$(grep -c 'labels' "$F7/sent.jsonl" || true)"

new7 create-related
NEWPR=https://github.com/acme/thing/pull/12
printf '%s' '{"number":12,"html_url":"'$NEWPR'"}' > "$F7/POST_repos_acme_thing_pulls.json"
printf '%s' '{"state":"open","body":"Adds A.\n\n**TODO Staging:** none\n\n**TODO Prod:** none\n\n**PRs Dependency:** none\n\n**Related PRs:** none"}' > "$F7/GET_repos_acme_api_pulls_5.json"
printf '%s' '{"state":"open","body":"Adds B.\n\n**PRs Dependency:** none\n\n**Related PRs:**\n- https://github.com/acme/api/pull/5"}' > "$F7/GET_repos_acme_front_pulls_6.json"
printf '%s' '{"state":"closed","body":"Adds C.\n\n**Related PRs:** none"}' > "$F7/GET_repos_acme_front_pulls_8.json"
printf '%s' '{"state":"open","body":"Adds D.\n\n**Related PRs:**\n- '$NEWPR'"}' > "$F7/GET_repos_acme_front_pulls_9.json"
printf '%s' '{"state":"open","body":"Adds E.\n\n**PRs Dependency:**\n- https://github.com/acme/front/pull/5\n\n**Related PRs:** none"}' > "$F7/GET_repos_acme_front_pulls_10.json"
printf '%s\n' 'Adds the new one.' '' '**PRs Dependency:**' '- https://github.com/acme/front/pull/10' '' '**Related PRs:**' \
  '- https://github.com/acme/api/pull/5' '- https://github.com/acme/front/pull/6' '- https://github.com/acme/front/pull/8' \
  '- https://github.com/acme/front/pull/9' > "$WORK/related-body.md"
check "pr-create names the new pull request in the open ones its Related PRs list" \
  "acme/thing#12 $NEWPR head  labels none related acme/api#5, acme/front#6" \
  "$(gh7 pr-create --title T --body-file "$WORK/related-body.md" --head feature-x --draft)"
check "pr-create writes the new pull request into a Related PRs section holding none, and after the last item of a list" \
  'PATCH /repos/acme/api/pulls/5 {"body": "Adds A.\n\n**TODO Staging:** none\n\n**TODO Prod:** none\n\n**PRs Dependency:** none\n\n**Related PRs:**\n- '$NEWPR'"}
PATCH /repos/acme/front/pulls/6 {"body": "Adds B.\n\n**PRs Dependency:** none\n\n**Related PRs:**\n- https://github.com/acme/api/pull/5\n- '$NEWPR'"}' \
  "$(sent7 | grep PATCH)"

new7 create-related-fails
printf '%s' '{"number":12,"html_url":"https://github.com/acme/thing/pull/12"}' > "$F7/POST_repos_acme_thing_pulls.json"
printf '%s' '{"__status":404,"message":"Not Found"}' > "$F7/GET_repos_acme_api_pulls_5.json"
gh7 pr-create --title T --body-file "$WORK/related-body.md" --head feature-x --draft --format pr-number >"$WORK/out7" 2>"$WORK/err7"
check "a related pull request that cannot be read leaves pr-create succeeding and is printed" "0 12 1" \
  "$(echo $? | tr -d '\n') $(cat "$WORK/out7") $(grep -c '^error: related pull request acme/api#5' "$WORK/err7")"

new7 create-related-odd
printf '%s' '{"number":12,"html_url":"https://github.com/acme/thing/pull/12"}' > "$F7/POST_repos_acme_thing_pulls.json"
printf '%s' '"not a pull request"' > "$F7/GET_repos_acme_api_pulls_5.json"
printf '%s' '{"state":"open","body":"Adds B.\n\n**Related PRs:** None"}' > "$F7/GET_repos_acme_front_pulls_6.json"
gh7 pr-create --title T --body-file "$WORK/related-body.md" --head feature-x --draft --format pr-number >"$WORK/out7" 2>"$WORK/err7"
check "an unreadable answer for a related pull request leaves pr-create succeeding, and the next one is still updated" "0 12 1 1" \
  "$(echo $? | tr -d '\n') $(cat "$WORK/out7") $(grep -c '^error: related pull request acme/api#5' "$WORK/err7") $(sent7 | grep -c 'PATCH /repos/acme/front/pulls/6')"

new7 ready-out-of-draft
printf '%s' '{"number":7,"node_id":"PR_x"}' > "$F7/GET_repos_acme_thing_pulls_7.json"
gh7 pr-ready 7 >/dev/null
check "pr-ready leaves the labels to the gate, never Ready" "" "$(sent7 | grep '/issues/')"

check "stdin json maps pr-readiness positionals by name" \
  "pr-readiness -- 12 not-ready" \
  "$(argv6 '{"command":"pr-readiness","args":{"pr":12,"state":"not-ready"}}')"
check "stdin json accepts labels-ensure with no positional" \
  "labels-ensure" "$(argv6 '{"command":"labels-ensure"}')"

echo "== readiness reads =="

GATEHEAD=89abcdef0123456789abcdef0123456789abcdef
# gate8 <scenario> <pull json> <combined status json> <check runs json>: one
# fixture directory with the reads pr-gate makes, and <workflow runs json> (the
# Actions runs of the head, optional) as its fourth.
gate8() {
  F8="$WORK/fix8-$1"; rm -rf "$F8"; mkdir -p "$F8"
  printf '%s' "$2" > "$F8/GET_repos_acme_thing_pulls_12.json"
  # The pull request's commits as it counts them, clean: a listing short of the count reads as unverified.
  python3 -c 'import json,sys; n=json.loads(sys.argv[1]).get("commits") or 0; print(json.dumps([{"sha": "%040d" % i, "commit": {"author": {"name": "L", "email": "l@example.com"}, "message": "fix: ok"}} for i in range(n)]))' "$2" \
    > "$F8/GET_repos_acme_thing_pulls_12_commits__per_page=100.json" 2>/dev/null || true
  printf '%s' "$3" > "$F8/GET_repos_acme_thing_commits_${GATEHEAD}_status.json"
  printf '%s' "$4" > "$F8/GET_repos_acme_thing_commits_${GATEHEAD}_check-runs__per_page=100.json"
  if [ -n "${5:-}" ]; then printf '%s' "$5" > "$F8/GET_repos_acme_thing_actions_runs__head_sha=${GATEHEAD}&per_page=100.json"; fi
}
gh8() { env GH_FIXTURES="$F8" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
# net8 runs gh.py with the Actions runs request failing as a dropped connection.
net8() {
  env GH_FIXTURES="$F8" GH_TOKEN=x GH_REPO=acme/thing python3 -c "
import sys, urllib.error
sys.path.insert(0, sys.argv[1])
import gh
from ghlib import http
real = http._call
def call(method, path, *rest, **kw):
    if '/actions/runs' in path:
        raise urllib.error.URLError('connection dropped')
    return real(method, path, *rest, **kw)
http._call = call
sys.exit(gh.main(sys.argv[2:]))
" "$GHDIR" "$@"
}
ci8() { gh8 pr-gate 12 | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], ",".join(c["failed"]), ",".join(c["skipped"]), c["total"])'; }
PULL8='{"number":12,"state":"open","draft":false,"commits":3,"head":{"sha":"'$GATEHEAD'","ref":"feat"},"labels":[{"name":"Not Ready"},{"name":"bug"}]}'

gate8 shape "$PULL8" '{"state":"success","statuses":[{"context":"ci/legacy","state":"success"}]}' '{"total_count":1,"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}'
check "pr-gate answers repo, pr, state, draft, head, labels, commits and ci" \
  "acme/thing 12 open False $GATEHEAD Not Ready|bug 3 SUCCESS 2" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["repo"], d["pr"], d["state"], d["draft"], d["head"], "|".join(d["labels"]), d["commits"], d["ci"]["result"], d["ci"]["total"])')"
# A commit of base..head authored or co-authored by Claude is named by the gate; a clean list names none.
COMMITS8='[{"sha":"932493ee5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Claude","email":"noreply@anthropic.com"},"committer":{"name":"Claude","email":"noreply@anthropic.com"},"message":"feat: x\n\nClaude-Session: https://claude.ai/code/session_1\nCo-authored-by: Claude"}},{"sha":"1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Lounis","email":"l@example.com"},"committer":{"name":"GitHub","email":"noreply@github.com"},"message":"fix(claude-plugins): a prompt about claude"}},{"sha":"2222222aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Lounis","email":"l@example.com"},"message":"chore: bump @anthropic-ai/sdk"}}]'
printf '%s' "$COMMITS8" > "$F8/GET_repos_acme_thing_pulls_12_commits__per_page=100.json"
check "pr-gate names the commits that carry Claude attribution" "932493e (author, committer, message)" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print("|".join(json.load(sys.stdin)["attribution"]))')"
printf '%s' '[{"sha":"1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Lounis","email":"l@example.com"},"message":"fix: ok"}},{"sha":"2222222aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Claude Martin","email":"claude.martin@x.fr"},"message":"docs: anthropic.com docs, bump @anthropic-ai/sdk"}},{"sha":"3333333aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Lounis","email":"l@example.com"},"message":"fix: ok too\n\nCo-authored-by: Claude Martin <claude.martin@x.fr>"}}]' > "$F8/GET_repos_acme_thing_pulls_12_commits__per_page=100.json"
check "pr-gate names no attribution for clean commits, a human named Claude and a line that names Anthropic" "absent" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin).get("attribution", "absent"))')"
# A listing GitHub caps leaves commits out: the gate names them unverified, not clean.
printf '%s' '[{"sha":"1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Lounis","email":"l@example.com"},"message":"fix: ok"}}]' > "$F8/GET_repos_acme_thing_pulls_12_commits__per_page=100.json"
check "pr-gate names commits the listing leaves out as unverified" "unverified: 2 of 3 commits not listed" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print("|".join(json.load(sys.stdin)["attribution"]))')"
# A leading emoji does not hide the signature.
printf '%s' '[{"sha":"1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"author":{"name":"Lounis","email":"l@example.com"},"message":"fix: ok\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)"}},{"sha":"2222222aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"message":"a"}},{"sha":"3333333aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"message":"b"}}]' > "$F8/GET_repos_acme_thing_pulls_12_commits__per_page=100.json"
check "pr-gate names a signature led by an emoji" "1111111 (message)" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print("|".join(json.load(sys.stdin)["attribution"]))')"
rm "$F8/GET_repos_acme_thing_pulls_12_commits__per_page=100.json"

check "pr-gate answers the lines the diff changes, and none when the pull request says no size" "37|absent" \
  "$(gate8 size "${PULL8%\}},\"additions\":30,\"deletions\":7}" '{"state":"success","statuses":[]}' '{"total_count":0,"check_runs":[]}'; gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["changed"])')|$(gate8 shape "$PULL8" '{"state":"success","statuses":[{"context":"ci/legacy","state":"success"}]}' '{"total_count":1,"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}'; gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin).get("changed", "absent"))')"
# Seen 2026-12-01 on 18 pull requests of one project: tests were more than half of each diff, and a line count that held
# them let one of the 18 into the light lane. The size the gate reads is the diff outside its tests and lock files.
PULL8BIG="${PULL8%\}},\"additions\":300,\"deletions\":20,\"changed_files\":4}"
gate8 files "$PULL8BIG" '{"state":"success","statuses":[]}' '{"total_count":0,"check_runs":[]}'
printf '%s' '[{"filename":"src/a.ts","additions":40,"deletions":5},{"filename":"tests/unit/a.test.ts","additions":150,"deletions":5},{"filename":"src/a.spec.ts","additions":50,"deletions":5},{"filename":"bun.lock","additions":60,"deletions":5}]' > "$F8/GET_repos_acme_thing_pulls_12_files__per_page=100.json"
check "pr-gate counts a diff past the light lane's lines outside its tests and lock files" "45" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["changed"])')"
gate8 nofiles "$PULL8BIG" '{"state":"success","statuses":[]}' '{"total_count":0,"check_runs":[]}'
check "pr-gate counts the diff whole when its files cannot be read, or are not all listed" "320|320" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["changed"])')|$(printf '%s' '[{"filename":"src/a.ts","additions":40,"deletions":5}]' > "$F8/GET_repos_acme_thing_pulls_12_files__per_page=100.json"; gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["changed"])')"
gate8 shape "$PULL8" '{"state":"success","statuses":[{"context":"ci/legacy","state":"success"}]}' '{"total_count":1,"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}'
gh8 pr-gate 12 > /dev/null
check "pr-gate makes five reads, the commits of the pull request, the check runs and the Actions runs a full page" \
  "GET /repos/acme/thing/pulls/12|GET /repos/acme/thing/commits/$GATEHEAD/status|GET /repos/acme/thing/commits/$GATEHEAD/check-runs?per_page=100|GET /repos/acme/thing/actions/runs?head_sha=$GATEHEAD&per_page=100|GET /repos/acme/thing/pulls/12/commits?per_page=100" \
  "$(python3 -c 'import json,sys; print("|".join(json.loads(l)["method"] + " " + json.loads(l)["path"] for l in open(sys.argv[1])))' "$F8/sent.jsonl")"

check "pr-status answers a few lines by default: state, mergeable, head, labels, checks" \
  "pr 12: open|mergeable: unknown|head: $GATEHEAD|labels: Not Ready, bug|checks: SUCCESS (2 total, 0 running, failed: none)" \
  "$(gh8 pr-status 12 | paste -sd'|' -)"
check "pr-status --json answers the full pull request" "12 3" \
  "$(gh8 pr-status 12 --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["number"], d["commits"])')"
check "pr-status under a --format answers the full pull request to that format" "open" \
  "$(gh8 pr-status 12 --format pr-merge-status)"

check "pr-gate reads a pull request with no base as not stacked" "False" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"])')"
# Whose pull request it is: its author against the token's account, asked once per token and kept as the login alone.
gate8 mine "${PULL8%\}},\"user\":{\"login\":\"operator\"}}" '{"statuses":[]}' '{"check_runs":[]}'
MINEHOME="$WORK/home-mine"
mine8() {
  env HOME="$MINEHOME" GH_FIXTURES="$F8" GH_TOKEN="${1:-first-token}" GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-gate 12 2>/dev/null |
    python3 -c 'import json,sys; print(json.load(sys.stdin).get("mine", "absent"))'
}
asked8() { grep -c '"path": "/user"' "$F8/sent.jsonl"; }
printf '%s' '{"__status":401,"message":"Bad credentials"}' > "$F8/GET_user.json"
UNREAD8=$(mine8)
printf '%s' '{"login":"operator","email":"op@example.org"}' > "$F8/GET_user.json"
READ8="$(mine8)|$(mine8)|$(asked8)"
check "pr-gate says nothing of the owner while the account cannot be read, and reads it again, once" "absent|True|True|2" "$UNREAD8|$READ8"
check "the account is kept as its login alone, no token written" "operator|0" \
  "$(cat "$MINEHOME"/.claude/plugins/data/github-lounisbou/rest-cache/*.json | python3 -c 'import json,sys; print(json.load(sys.stdin)["body"])')|$(grep -r first-token "$MINEHOME" | grep -c .)"
printf '%s' '{"login":"colleague"}' > "$F8/GET_user.json"
check "another token's account is asked again, and the pull request is not its own" "False|3" "$(mine8 second-token)|$(asked8)"
gate8 conflict '{"number":12,"state":"open","draft":false,"commits":3,"mergeable":false,"mergeable_state":"dirty","head":{"sha":"'$GATEHEAD'","ref":"feat"},"labels":[]}' '{"statuses":[]}' '{"check_runs":[]}'
check "pr-gate answers the head's mergeability and its state, read with the pull request" \
  "False dirty" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["mergeable"], d["mergeable_state"])')"
STACK8='{"number":12,"state":"open","draft":false,"commits":1,"head":{"sha":"'$GATEHEAD'","ref":"feat-b"},"base":{"ref":"feat-a","repo":{"default_branch":"main"}},"labels":[]}'
gate8 stacked "$STACK8" '{"statuses":[]}' '{"check_runs":[]}'
printf '%s' '[{"number":11,"head":{"ref":"feat-a"}}]' > "$F8/GET_repos_acme_thing_pulls__state=open&head=acme%3Afeat-a&per_page=100.json"
check "pr-gate reads a base that is another open pull request's head as stacked" "feat-a True" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["base"], d["stacked"])')"
printf '%s' '{"name":"feat-a","protected":true}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
check "pr-gate never reads a protected base as stacked, though a release pull request heads it" "False" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"])')"
printf '%s' '{"name":"feat-a","protected":false}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
printf '%s' '[{"type":"deletion"}]' > "$F8/GET_repos_acme_thing_rules_branches_feat-a__per_page=100.json"
check "pr-gate never reads a base under a ruleset as stacked" "False" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"])')"
rm "$F8/GET_repos_acme_thing_rules_branches_feat-a__per_page=100.json"
printf '%s' '[]' > "$F8/GET_repos_acme_thing_pulls__state=open&head=acme%3Afeat-a&per_page=100.json"
check "pr-gate reads a base no open pull request heads as not stacked" "False" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"])')"
gate8 bottom "$(printf '%s' "$STACK8" | sed 's/"ref":"feat-a"/"ref":"main"/')" '{"statuses":[]}' '{"check_runs":[]}'
gh8 pr-gate 12 >/dev/null
check "pr-gate never reads the default branch as a stacked base, nor asks" "0" \
  "$(grep -c 'state=open&head=' "$F8/sent.jsonl")"

# A draft whose only failures are the draft state's own: the gate says so (ci.draft_failed), from the workflow files, never from a name.
DRAFT8='{"number":12,"state":"open","draft":true,"commits":3,"head":{"sha":"'$GATEHEAD'","ref":"feat"},"labels":[{"name":"Not Ready"}]}'
WIPRUN8='{"id":1,"name":"wip-check / wip-check","status":"completed","conclusion":"failure","check_suite":{"id":501}}'
APPRUN8='{"id":2,"name":"tests","status":"completed","conclusion":"failure","check_suite":{"id":501}}'
ACTIONS8='{"workflow_runs":[{"id":901,"check_suite_id":501,"workflow_id":7,"path":".github/workflows/app.yml","event":"pull_request","status":"completed","conclusion":"failure"}]}'
workflow8() { printf '{"content":"%s"}' "$(printf '%s' "$2" | base64 | tr -d '\n')" > "$F8/GET_repos_acme_thing_contents_.github_workflows_$1__ref=$GATEHEAD.json"; }
draft8() {
  gate8 "$1" "$DRAFT8" '{"statuses":[]}' '{"total_count":2,"check_runs":['"$2"']}' "$ACTIONS8"
  workflow8 app.yml "$(printf 'jobs:\n  wip-check:\n    uses: ./.github/workflows/wip-check.yml\n  tests:\n    needs: wip-check\n    runs-on: ubuntu\n')"
  workflow8 wip-check.yml "$(printf 'jobs:\n  wip-check:\n    steps:\n      - run: if [[ "${{ github.event.pull_request.draft }}" == "true" ]]; then exit 1; fi\n')"
}
draftflag8() { gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["ci"].get("draft_failed", False))'; }
draft8 draftcheck "$WIPRUN8"
check "pr-gate says the failures of a draft are the draft's own when the called workflow reads the draft state" "True" "$(draftflag8)"
draft8 draftreal "$WIPRUN8,$APPRUN8"
check "pr-gate does not say it when another check of the draft failed for its own reason" "False" "$(draftflag8)"
draft8 draftunread "$WIPRUN8"
rm "$F8/GET_repos_acme_thing_contents_.github_workflows_wip-check.yml__ref=$GATEHEAD.json"
check "pr-gate does not say it when the workflow a failure rests on cannot be read" "False" "$(draftflag8)"
draft8 draftdirect "$WIPRUN8"
workflow8 app.yml "$(printf 'jobs:\n  wip-check:\n    runs-on: ubuntu\n    steps:\n      - run: test "${{ github.event.pull_request.draft }}" = false\n')"
check "pr-gate says it when the failed job itself reads the draft state" "True" "$(draftflag8)"
draft8 draftpush "$WIPRUN8"
printf '%s' "${ACTIONS8/pull_request/push}" > "$F8/GET_repos_acme_thing_actions_runs__head_sha=${GATEHEAD}&per_page=100.json"
check "pr-gate does not say it of a failure in a run of another event than the pull request's" "False" "$(draftflag8)"
draft8 draftother "$WIPRUN8"
workflow8 wip-check.yml "$(printf 'jobs:\n  wip-check:\n    steps:\n      - run: exit 1\n  other:\n    if: github.event.pull_request.draft\n')"
check "pr-gate does not say it when the draft state is read by another job of the called workflow" "False" "$(draftflag8)"
draft8 draftstatus "$WIPRUN8"
printf '%s' '{"statuses":[{"context":"ci/legacy","state":"failure"}]}' > "$F8/GET_repos_acme_thing_commits_${GATEHEAD}_status.json"
check "pr-gate does not say it when a commit status failed beside the draft's own failures" "False" "$(draftflag8)"
draft8 notdraft "$WIPRUN8"
printf '%s' "$(cat "$F8/GET_repos_acme_thing_pulls_12.json" | sed 's/"draft":true/"draft":false/')" > "$F8/GET_repos_acme_thing_pulls_12.json"
check "pr-gate says nothing of it on a pull request out of draft" "False" "$(draftflag8)"

# torrent-mate#1233: an always() aggregator passes on a draft while the checks the base requires are skipped there.
draft8 draftskip '{"id":1,"name":"tests","status":"completed","conclusion":"skipped","check_suite":{"id":501}},{"id":2,"name":"aggregate","status":"completed","conclusion":"success","check_suite":{"id":501}}'
printf '%s' '[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"tests"}]}}]' > "$F8/GET_repos_acme_thing_rules_branches_main__per_page=100.json"
printf '%s' "$(sed 's/"draft":true/"draft":true,"base":{"ref":"main"}/' "$F8/GET_repos_acme_thing_pulls_12.json")" > "$F8/GET_repos_acme_thing_pulls_12.json"
workflow8 app.yml "$(printf 'jobs:\n  tests:\n    if: github.event.pull_request.draft == false\n    runs-on: ubuntu\n  aggregate:\n    if: always()\n')"
check "pr-gate says a draft's CI is skipped as a draft when a skipped job reads the draft state" "PENDING True" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c.get("draft_skipped", False))')"

# The base branch and its rules are read once per computation, by the stacked test and the required checks alike.
gate8 base-once "$STACK8" '{"statuses":[]}' '{"check_runs":[]}'
printf '%s' '[{"number":11,"head":{"ref":"feat-a"}}]' > "$F8/GET_repos_acme_thing_pulls__state=open&head=acme%3Afeat-a&per_page=100.json"
printf '%s' '{"name":"feat-a","protected":false}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
gh8 pr-gate 12 >/dev/null
check "pr-gate reads the base branch once and its rules once" "1 1" \
  "$(grep -c '"path": "/repos/acme/thing/branches/feat-a"' "$F8/sent.jsonl" | tr -d '\n') $(grep -c '"path": "/repos/acme/thing/rules/branches/feat-a?' "$F8/sent.jsonl" | tr -d '\n')"
printf '%s' '{"name":"feat-a","protected":true}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
rm "$F8/sent.jsonl"; gh8 pr-gate 12 >/dev/null
check "pr-gate reads a protected base once, its rules once" "1 1" \
  "$(grep -c '"path": "/repos/acme/thing/branches/feat-a"' "$F8/sent.jsonl" | tr -d '\n') $(grep -c '"path": "/repos/acme/thing/rules/branches/feat-a?' "$F8/sent.jsonl" | tr -d '\n')"

# The rules read for the stacked test are the rules the required checks use: a required check the head has not reported is pending.
gate8 rules-shared "$STACK8" '{"statuses":[]}' '{"check_runs":[]}'
printf '%s' '[{"number":11,"head":{"ref":"feat-a"}}]' > "$F8/GET_repos_acme_thing_pulls__state=open&head=acme%3Afeat-a&per_page=100.json"
printf '%s' '{"name":"feat-a","protected":false}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
printf '%s' '[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"build"}]}}]' > "$F8/GET_repos_acme_thing_rules_branches_feat-a__per_page=100.json"
check "pr-gate uses the rules it read for the stacked test as the base's required checks" "False PENDING 1 1" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["stacked"], d["ci"]["result"], d["ci"]["total"], end=" ")')$(grep -c '"path": "/repos/acme/thing/rules/branches/feat-a?' "$F8/sent.jsonl")"

# A base whose rules GitHub refuses as no rules (403 « Upgrade to GitHub Pro » on a private repository
# without them, or 404) reads as stacked from its branch read alone, silently. Any other error of the
# rules read is named on stderr, and the base reads as not stacked.
stackbase8() {
  gate8 "$1" "$STACK8" '{"statuses":[]}' '{"check_runs":[]}'
  printf '%s' '[{"number":11,"head":{"ref":"feat-a"}}]' > "$F8/GET_repos_acme_thing_pulls__state=open&head=acme%3Afeat-a&per_page=100.json"
  printf '%s' '{"name":"feat-a","protected":false}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
  printf '%s' "$2" > "$F8/GET_repos_acme_thing_rules_branches_feat-a__per_page=100.json"
}
UPGRADE8='{"__status":403,"message":"Upgrade to GitHub Pro or make this repository public to enable this feature."}'
stackbase8 stack-plan "$UPGRADE8"
check "pr-gate reads a stacked base whose rules a free plan refuses: stacked, nothing on stderr" "True 0" \
  "$(gh8 pr-gate 12 2>"$F8/err" | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"], end=" ")')$(grep -c 'cannot read whether' "$F8/err" || true)"
stackbase8 stack-404 '{"__status":404,"message":"Not Found"}'
check "pr-gate reads a stacked base whose rules answer 404: stacked, nothing on stderr" "True 0" \
  "$(gh8 pr-gate 12 2>"$F8/err" | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"], end=" ")')$(grep -c 'cannot read whether' "$F8/err" || true)"
stackbase8 stack-500 '{"__status":500,"message":"boom"}'
check "pr-gate names a failed rules read of a stacked base and reads it as not stacked" "False 1" \
  "$(gh8 pr-gate 12 2>"$F8/err" | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"], end=" ")')$(grep -c 'cannot read whether' "$F8/err" || true)"
# A rate limit is no « no rules », though it is a 403 too: the rules read is named and the base reads as not stacked.
stackbase8 stack-limit '{"__status":403,"message":"API rate limit exceeded for user."}'
check "pr-gate names a rate-limited rules read of a stacked base and reads it as not stacked" "False 1" \
  "$(gh8 pr-gate 12 2>"$F8/err" | python3 -c 'import json,sys; print(json.load(sys.stdin)["stacked"], end=" ")')$(grep -c 'cannot read whether' "$F8/err" || true)"

gate8 head-only "$PULL8" '{"state":"success","statuses":[]}' '{"check_runs":[]}'
check "pr-gate --head-only answers the head, the draft, the state and the labels" \
  "acme/thing 12 open False $GATEHEAD Not Ready|bug" \
  "$(gh8 pr-gate 12 --head-only | python3 -c 'import json,sys; d=json.load(sys.stdin); assert sorted(d) == ["draft", "head", "labels", "pr", "repo", "state"], sorted(d); print(d["repo"], d["pr"], d["state"], d["draft"], d["head"], "|".join(d["labels"]))')"
check "pr-gate --head-only is one read, of the pull request" "GET /repos/acme/thing/pulls/12" \
  "$(python3 -c 'import json,sys; print("|".join(json.loads(l)["method"] + " " + json.loads(l)["path"] for l in open(sys.argv[1])))' "$F8/sent.jsonl")"

gate8 none "$PULL8" '{"state":"pending","statuses":[]}' '{"total_count":0,"check_runs":[]}'
check "pr-gate reads no check at all as pending, total 0" "PENDING   0" "$(ci8)"

gate8 failed "$PULL8" '{"state":"failure","statuses":[{"context":"ci/legacy","state":"error"}]}' '{"check_runs":[{"name":"lint","status":"completed","conclusion":"failure"},{"name":"test","status":"completed","conclusion":"success"}]}'
check "pr-gate names the failed checks and statuses" "FAILURE lint,ci/legacy  3" "$(ci8)"

# The readiness/ statuses are the gate's own copies of its records on the forge (engine/forge_status.py): no CI.
gate8 readiness "$PULL8" '{"state":"failure","statuses":[{"context":"readiness/review","state":"failure"},{"context":"ci/legacy","state":"success"}]}' '{"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}'
check "pr-gate leaves the readiness/ statuses out of CI" "SUCCESS   2" "$(ci8)"
gate8 readiness-only "$PULL8" '{"state":"success","statuses":[{"context":"readiness/plan","state":"success"}]}' '{"total_count":0,"check_runs":[]}'
check "pr-gate reads a head whose only statuses are readiness/ copies as one with no check" "PENDING   0" "$(ci8)"
gate8 readiness-checks "$PULL8" '{"state":"failure","statuses":[{"context":"readiness/review","state":"failure"},{"context":"ci/legacy","state":"success"}]}' '{"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}'
check "pr-checks leaves the readiness/ statuses out of CI, as pr-gate does" "checks: SUCCESS (2 total, 0 running, 0 failed, 0 skipped)|ci/legacy" \
  "$(gh8 pr-checks 12)|$(gh8 pr-checks 12 --json | python3 -c 'import json,sys; print(",".join(s["context"] for s in json.load(sys.stdin)["statuses"]["statuses"]))')"
# A repository with no CI: the readiness/ copies on its default branch's head are no CI either.
gate8 readiness-no-ci "$(printf '%s' "$PULL8" | sed 's/"labels"/"base":{"ref":"main","repo":{"default_branch":"main"}},"labels"/')" '{"state":"success","statuses":[{"context":"readiness/plan","state":"success"}]}' '{"total_count":0,"check_runs":[]}'
printf '%s' '{"workflows":[]}' > "$F8/GET_repos_acme_thing_actions_workflows__per_page=100.json"
printf '%s' '{"total_count":0,"check_runs":[]}' > "$F8/GET_repos_acme_thing_commits_main_check-runs__per_page=1.json"
printf '%s' '{"state":"success","statuses":[{"context":"readiness/review","state":"success"}]}' > "$F8/GET_repos_acme_thing_commits_main_status.json"
check "pr-gate reads a repository whose default branch holds only readiness/ copies as one with no CI" "NONE   0" "$(ci8 2>/dev/null)"

# A head no workflow starts on, in a repository that has CI (seen 2026-12-01: workflows held to other paths): nothing
# at it, out of draft, and the pull request untouched for ten minutes.
QUIET8="$(python3 -c 'import calendar; print(calendar.timegm((2026, 12, 1, 8, 0, 0)))')"
unstarted8() { GH_NOW="$1" gh8 pr-gate 12 | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c.get("unstarted", "absent"))'; }
gate8 unstarted "$(printf '%s' "$PULL8" | sed 's/"labels"/"updated_at":"2026-12-01T08:00:00Z","labels"/')" '{"statuses":[]}' '{"total_count":0,"check_runs":[]}' '{"workflow_runs":[]}'
check "pr-gate waits ten minutes on a head with nothing at it, then reads it as one no workflow starts on" "PENDING absent|NONE True" \
  "$(unstarted8 $((QUIET8 + 599)))|$(unstarted8 $((QUIET8 + 600)))"
gate8 unstarted-draft "$(printf '%s' "$PULL8" | sed 's/"draft":false/"draft":true/; s/"labels"/"updated_at":"2026-12-01T08:00:00Z","labels"/')" '{"statuses":[]}' '{"total_count":0,"check_runs":[]}' '{"workflow_runs":[]}'
check "pr-gate keeps waiting on a draft with nothing at its head" "PENDING absent" "$(unstarted8 $((QUIET8 + 6000)))"
gate8 unstarted-run "$(printf '%s' "$PULL8" | sed 's/"labels"/"updated_at":"2026-12-01T08:00:00Z","labels"/')" '{"statuses":[]}' '{"total_count":0,"check_runs":[]}' '{"workflow_runs":[{"id":901,"check_suite_id":501,"workflow_id":7,"status":"queued","conclusion":null}]}'
check "pr-gate keeps waiting on a head whose workflow run reported no check yet" "PENDING absent" "$(unstarted8 $((QUIET8 + 6000)))"

gate8 running "$PULL8" '{"statuses":[]}' '{"check_runs":[{"name":"test","status":"in_progress","conclusion":null}]}'
check "pr-gate reads a running check as pending" "PENDING   1" "$(ci8)"

gate8 skipped "$PULL8" '{"statuses":[]}' '{"check_runs":[{"name":"test","status":"completed","conclusion":"skipped"},{"name":"lint","status":"completed","conclusion":"success"}]}'
check "pr-gate reads a skipped check the base does not require as green, beside a check that passed" "SUCCESS   2" "$(ci8)"

# The base requires the check its workflow skipped: the skip proves nothing the base asks, Ready stays held.
STACKREQ8='{"number":12,"state":"open","draft":false,"commits":3,"head":{"sha":"'$GATEHEAD'","ref":"feat-b"},"base":{"ref":"feat-a","repo":{"default_branch":"main"}},"labels":[]}'
gate8 skipped-required "$STACKREQ8" '{"statuses":[]}' '{"check_runs":[{"name":"test","status":"completed","conclusion":"skipped"},{"name":"lint","status":"completed","conclusion":"success"}]}'
printf '%s' '[{"number":11,"head":{"ref":"feat-a"}}]' > "$F8/GET_repos_acme_thing_pulls__state=open&head=acme%3Afeat-a&per_page=100.json"
printf '%s' '{"name":"feat-a","protected":false}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
printf '%s' '[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"test"}]}}]' > "$F8/GET_repos_acme_thing_rules_branches_feat-a__per_page=100.json"
check "pr-gate never reads a skipped check the base requires as green" "PENDING  test 2" "$(ci8)"
check "pr-checks prints the verdict of pr-gate for a skipped check the base requires" "checks: PENDING (2 total, 0 running, 0 failed, 1 skipped)" \
  "$(gh8 pr-checks 12 | head -1)"
# The torrent-mate case (torrent-mate#907): a path-filtered matrix job skipped on a backend pull request, the
# base requiring another check that passed.
gate8 skipped-path-filtered "$STACKREQ8" '{"statuses":[]}' '{"check_runs":[{"name":"test","status":"completed","conclusion":"success"},{"name":"harness-full (shard ${{ matrix.shard }}/4)","status":"completed","conclusion":"skipped"}]}'
printf '%s' '[{"number":11,"head":{"ref":"feat-a"}}]' > "$F8/GET_repos_acme_thing_pulls__state=open&head=acme%3Afeat-a&per_page=100.json"
printf '%s' '{"name":"feat-a","protected":false}' > "$F8/GET_repos_acme_thing_branches_feat-a.json"
printf '%s' '[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"test"}]}}]' > "$F8/GET_repos_acme_thing_rules_branches_feat-a__per_page=100.json"
check "pr-gate does not hold Ready for a path-filtered job its workflow skipped and the base does not require" "SUCCESS   2" "$(ci8)"

gate8 neutral-open "$PULL8" '{"statuses":[]}' '{"check_runs":[{"name":"scan","status":"completed","conclusion":"neutral"}]}'
check "pr-gate reads a neutral check out of draft as green" "SUCCESS   1" "$(ci8)"

gate8 neutral-draft "$(printf '%s' "$PULL8" | sed 's/"draft":false/"draft":true/')" '{"statuses":[]}' '{"check_runs":[{"name":"scan","status":"completed","conclusion":"neutral"}]}'
check "pr-gate never reads a neutral check on a draft as green" "PENDING  scan 1" "$(ci8)"

gate8 startup "$PULL8" '{"statuses":[]}' '{"check_runs":[{"name":"build","status":"completed","conclusion":"startup_failure"},{"name":"lint","status":"completed","conclusion":"success"}]}'
check "pr-gate reads a check that failed to start as failed" "FAILURE build  2" "$(ci8)"

gate8 checks-draft "$(printf '%s' "$PULL8" | sed 's/"draft":false/"draft":true/')" '{"statuses":[]}' '{"check_runs":[]}'
printf '%s' '{"check_runs":[{"name":"scan","status":"completed","conclusion":"neutral"}]}' > "$F8/GET_repos_acme_thing_commits_${GATEHEAD}_check-runs.json"
cp "$F8/GET_repos_acme_thing_commits_${GATEHEAD}_check-runs.json" "$F8/GET_repos_acme_thing_commits_${GATEHEAD}_check-runs__per_page=100.json"
check "pr-checks reads a neutral check on a draft as pr-gate does" "PENDING" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"

gate8 checks-page "$PULL8" '{"statuses":[]}' '{"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}'
gh8 pr-checks 12 >/dev/null
check "pr-checks reads the check runs and the Actions runs a full page, as pr-gate does" \
  "GET /repos/acme/thing/pulls/12|GET /repos/acme/thing/commits/$GATEHEAD/status|GET /repos/acme/thing/commits/$GATEHEAD/check-runs?per_page=100|GET /repos/acme/thing/actions/runs?head_sha=$GATEHEAD&per_page=100" \
  "$(python3 -c 'import json,sys; print("|".join(json.loads(l)["method"] + " " + json.loads(l)["path"] for l in open(sys.argv[1])))' "$F8/sent.jsonl")"

gate8 checks-neutral "$PULL8" '{"statuses":[]}' '{"check_runs":[{"name":"scan","status":"completed","conclusion":"neutral"}]}'
check "pr-checks reads a neutral check out of draft as pr-gate does" "SUCCESS" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"

gate8 merged "$(printf '%s' "$PULL8" | sed 's/"state":"open"/"state":"closed","merged_at":"2026-11-01T00:00:00Z"/')" '{"statuses":[]}' '{"check_runs":[]}'
check "pr-gate says merged for a merged pull request" "merged" \
  "$(gh8 pr-gate 12 | python3 -c 'import json,sys; print(json.load(sys.stdin)["state"])')"
# A check the base branch requires that has not reported at the head is running: the workflow
# behind it may start a minute after another check (a secret scan) has passed, and until then the
# runs hold the other check alone.
PULL8B=$(printf '%s' "$PULL8" | sed 's/"ref":"feat"}/"ref":"feat"},"base":{"ref":"main"}/')
RULES8='[{"type":"deletion"},{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"ci"}]}}]'
SCAN8='{"check_runs":[{"name":"GitGuardian Security Checks","status":"completed","conclusion":"success"}]}'
req8() {
  printf '%s' "$1" > "$F8/GET_repos_acme_thing_rules_branches_main__per_page=100.json"
  if [ -n "${2:-}" ]; then printf '%s' "$2" > "$F8/GET_repos_acme_thing_branches_main.json"; fi
}
running8() { gh8 pr-gate 12 | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"])'; }
gate8 req-wait "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 "$RULES8"
check "pr-gate reads a required check not reported yet as running, not green" "PENDING 1 2" "$(running8)"
check "pr-checks reads a required check not reported yet as pr-gate does" "PENDING" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
check "pr-gate reads the base's rulesets and its protection" \
  "GET /repos/acme/thing/rules/branches/main?per_page=100|GET /repos/acme/thing/branches/main" \
  "$(python3 -c 'import json,sys; print("\n".join(json.loads(l)["method"] + " " + json.loads(l)["path"] for l in open(sys.argv[1]) if "/branches/" in json.loads(l)["path"]))' "$F8/sent.jsonl" | sort -ru | paste -sd'|' -)"
gate8 req-done "$PULL8B" '{"statuses":[]}' '{"check_runs":[{"name":"GitGuardian Security Checks","status":"completed","conclusion":"success"},{"name":"ci","status":"completed","conclusion":"success"}]}'; req8 "$RULES8"
check "pr-gate reads green once the required check has reported" "SUCCESS 0 2" "$(running8)"
gate8 req-status "$PULL8B" '{"statuses":[{"context":"ci","state":"success"}]}' "$SCAN8"; req8 "$RULES8"
check "pr-gate counts a required check reported as a commit status" "SUCCESS 0 2" "$(running8)"
gate8 req-classic "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 '[]' '{"protection":{"required_status_checks":{"contexts":["build"],"checks":[]}}}'
check "pr-gate reads a check the branch protection requires, not reported yet, as running" "PENDING 1 2" "$(running8)"
gate8 req-down "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 '{"__status":500,"message":"boom"}'
check "pr-gate never reads green when the required checks cannot be read" "PENDING 0 1" "$(running8 2>/dev/null)"
check "pr-gate prints one error line naming the required checks call failure" \
  "error: cannot read the checks main requires: boom (HTTP 500)" "$(gh8 pr-gate 12 2>&1 >/dev/null)"
check "pr-gate names the failed rulesets read in ci.unverified" "rulesets of main: boom (HTTP 500)" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; print("|".join(json.load(sys.stdin)["ci"]["unverified"]))')"
check "pr-checks reads the required checks that cannot be read as pr-gate does" "PENDING" \
  "$(gh8 pr-checks 12 --format checks-status 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
# The protection call fails alone: the rulesets' checks stay listed (the ci check not reported
# yet is running), and the failed read still makes the answer unverified.
gate8 req-prot-down "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 "$RULES8" '{"__status":500,"message":"boom"}'
check "pr-gate keeps the rulesets' checks when the protection read fails, and is unverified" \
  "PENDING 1 2 branch protection of main: boom (HTTP 500)" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"], "|".join(c["unverified"]))')"
gate8 req-prot-green "$PULL8B" '{"statuses":[]}' '{"check_runs":[{"name":"GitGuardian Security Checks","status":"completed","conclusion":"success"},{"name":"ci","status":"completed","conclusion":"success"}]}'; req8 "$RULES8" '{"__status":500,"message":"boom"}'
check "pr-gate never reads green when the protection read fails alone" "PENDING 0 2" "$(running8 2>/dev/null)"
# The rules call fails alone: the protection's checks stay listed.
gate8 req-rules-down "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 '{"__status":500,"message":"boom"}' '{"protection":{"required_status_checks":{"contexts":["build"],"checks":[]}}}'
check "pr-gate keeps the protection's checks when the rulesets read fails, and is unverified" \
  "PENDING 1 2 rulesets of main: boom (HTTP 500)" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"], "|".join(c["unverified"]))')"
gate8 req-both-down "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 '{"__status":500,"message":"boom"}' '{"__status":500,"message":"bang"}'
check "pr-gate names both reads when both fail" \
  "PENDING rulesets of main: boom (HTTP 500)|branch protection of main: bang (HTTP 500)" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], "|".join(c["unverified"]))')"
gate8 req-ok "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 "$RULES8" '{"protection":{"required_status_checks":{"contexts":["build"],"checks":[]}}}'
check "pr-gate with both reads readable lists the checks of both, nothing unverified" "PENDING 2 3 0" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"], len(c["unverified"]))')"

# A private repository on the free plan has no rulesets and no branch protection to read: GitHub
# answers 403 « Upgrade to GitHub Pro » on both. That feature does not exist here, so it requires
# no check and is not an unverified read. Any other 403 stays unverified.
PLAN403='{"__status":403,"message":"Upgrade to GitHub Pro or make this repository public to enable this feature."}'
gate8 req-plan "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 "$PLAN403" "$PLAN403"
check "pr-gate reads a free plan's refusal of the rulesets and protection as nothing required" "SUCCESS 0 1 0" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"], len(c["unverified"]))')"
check "pr-gate prints no error line for a free plan's refusal of the required checks" "" \
  "$(gh8 pr-gate 12 2>&1 >/dev/null)"
gate8 req-plan-prot "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 "$PLAN403" '{"protection":{"required_status_checks":{"contexts":["build"],"checks":[]}}}'
check "pr-gate keeps the protection's checks when the free plan refuses the rulesets, nothing unverified" "PENDING 1 2 0" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"], len(c["unverified"]))')"
gate8 req-plan-rules "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 "$RULES8" "$PLAN403"
check "pr-gate keeps the rulesets' checks when the free plan refuses the protection, nothing unverified" "PENDING 1 2 0" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"], len(c["unverified"]))')"
gate8 req-perm "$PULL8B" '{"statuses":[]}' "$SCAN8"; req8 '{"__status":403,"message":"Resource not accessible by integration"}' "$PLAN403"
check "pr-gate stays unverified on a permission 403 of the rulesets, beside a free plan refusal" \
  "PENDING 0 1 rulesets of main: Resource not accessible by integration" \
  "$(gh8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], c["running"], c["total"], "|".join(c["unverified"]))')"

# A check is its workflow's too: every Actions run shares one app, so two workflows
# each with a job "test" are two checks, and a success of one never hides the
# failure of the other. The workflow of a run is read from its check suite.
RUNS2='{"check_runs":[{"id":1,"name":"test","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"failure"},{"id":2,"name":"test","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}'
gate8 wf-two "$PULL8" '{"statuses":[]}' "$RUNS2" '{"workflow_runs":[{"check_suite_id":100,"workflow_id":1},{"check_suite_id":200,"workflow_id":2}]}'
check "pr-gate keeps a failure of one workflow under a newer success of another" "FAILURE test  2" "$(ci8)"
check "pr-checks keeps a failure of one workflow under a newer success of another" "FAILURE" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
gate8 wf-same "$PULL8" '{"statuses":[]}' "$RUNS2" '{"workflow_runs":[{"check_suite_id":100,"workflow_id":1},{"check_suite_id":200,"workflow_id":1}]}'
check "pr-gate reads a newer success of the same workflow from another event over a failure" "SUCCESS   1" "$(ci8)"
gate8 wf-down "$PULL8" '{"statuses":[]}' "$RUNS2" '{"__status":500,"message":"boom"}'
check "pr-gate counts every run when the Actions runs call fails" "FAILURE test  2" "$(ci8 2>/dev/null)"
check "pr-gate prints one error line naming the Actions runs call failure" \
  "error: cannot read the Actions runs of $GATEHEAD: boom (HTTP 500)" "$(gh8 pr-gate 12 2>&1 >/dev/null)"
# On a failing call nothing is deduplicated, a re-run of one suite included: older
# failure and newer success of one suite, every run counted.
RUNS1='{"check_runs":[{"id":1,"name":"test","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"failure"},{"id":2,"name":"test","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"success"}]}'
gate8 wf-down-checks "$PULL8" '{"statuses":[]}' "$RUNS1" '{"__status":500,"message":"boom"}'
check "pr-checks counts every run when the Actions runs call fails" "FAILURE" \
  "$(gh8 pr-checks 12 --format checks-status 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
gate8 wf-net "$PULL8" '{"statuses":[]}' "$RUNS2"
check "pr-gate counts every run when the Actions runs call drops the connection" "FAILURE test  2" \
  "$(net8 pr-gate 12 2>/dev/null | python3 -c 'import json,sys; c=json.load(sys.stdin)["ci"]; print(c["result"], ",".join(c["failed"]), ",".join(c["skipped"]), c["total"])')"
check "pr-gate prints one error line naming a dropped Actions runs connection" \
  "error: cannot read the Actions runs of $GATEHEAD: <urlopen error connection dropped>" "$(net8 pr-gate 12 2>&1 >/dev/null)"
# Without a mapping (None, or no key at all) no run is placed: nothing is deduplicated.
check "gate_ci and the checks-status format count every run with no mapping" "FAILURE FAILURE" \
  "$(python3 -c "
import json, sys; sys.path.insert(0, '$GHDIR')
from ghlib import fmt
runs = json.loads(sys.argv[1])['check_runs']
print(fmt.gate_ci(None, runs, False)['result'], json.loads(fmt._checks_status({'check_runs': runs}))['result'])
" "$RUNS1")"
gate8 wf-none "$PULL8" '{"statuses":[]}' "$RUNS2"
check "pr-gate never merges the runs of two suites no Actions run places" "FAILURE test  2" "$(ci8)"
RUNS3='{"check_runs":[{"id":1,"name":"test","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"failure"},{"id":2,"name":"test","app":{"id":15368},"check_suite":{"id":300},"status":"completed","conclusion":"success"},{"id":3,"name":"test","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"success"}]}'
gate8 wf-partial "$PULL8" '{"statuses":[]}' "$RUNS3" '{"workflow_runs":[{"check_suite_id":100,"workflow_id":1}]}'
check "pr-gate never merges two suites a non-empty mapping lacks, nor places them with a mapped one" "FAILURE test  3" "$(ci8)"
gate8 wf-nosuite "$PULL8" '{"statuses":[]}' '{"check_runs":[{"id":1,"name":"test","app":{"id":1},"status":"completed","conclusion":"failure"},{"id":2,"name":"test","app":{"id":1},"status":"completed","conclusion":"success"}]}'
check "pr-gate keys on name and app a run with no check suite" "SUCCESS   1" "$(ci8)"
# Only the latest workflow run of each workflow counts: the jobs a draft-time run
# skipped, named without the matrix suffix the run after ready_for_review gives
# them, count as nothing once that newer run exists.
RUNS4='{"check_runs":[{"id":1,"name":"wip-check","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"failure"},{"id":2,"name":"build","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"skipped"},{"id":3,"name":"tests","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"skipped"},{"id":4,"name":"code-style","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"skipped"},{"id":11,"name":"wip-check","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"},{"id":12,"name":"build (8.4)","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"},{"id":13,"name":"tests (8.4)","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"},{"id":14,"name":"code-style (8.4)","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}'
WFRUNS4='{"workflow_runs":[{"id":20,"check_suite_id":200,"workflow_id":1},{"id":10,"check_suite_id":100,"workflow_id":1}]}'
gate8 wf-stale "$PULL8" '{"statuses":[]}' "$RUNS4" "$WFRUNS4"
check "pr-gate reads only the latest workflow run, its jobs the total" "SUCCESS   4" "$(ci8)"
check "pr-checks reads only the latest workflow run" "SUCCESS" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
# The latest run of each workflow: an older run of another workflow is kept.
RUNS5='{"check_runs":[{"id":1,"name":"lint","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"skipped"},{"id":2,"name":"test","app":{"id":15368},"check_suite":{"id":150},"status":"completed","conclusion":"failure"},{"id":3,"name":"lint (8.4)","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}'
gate8 wf-each "$PULL8" '{"statuses":[]}' "$RUNS5" '{"workflow_runs":[{"id":10,"check_suite_id":100,"workflow_id":1},{"id":15,"check_suite_id":150,"workflow_id":2},{"id":20,"check_suite_id":200,"workflow_id":1}]}'
check "pr-gate keeps the latest workflow run of each workflow" "FAILURE test  2" "$(ci8)"
# A re-run keeps its run id: the re-run of the latest run is still that run, and
# its newer attempt of a job is the one read.
RUNS6='{"check_runs":[{"id":1,"name":"build","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"skipped"},{"id":5,"name":"build (8.4)","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"failure"},{"id":9,"name":"build (8.4)","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}'
gate8 wf-rerun "$PULL8" '{"statuses":[]}' "$RUNS6" '{"workflow_runs":[{"id":20,"run_attempt":2,"check_suite_id":200,"workflow_id":1},{"id":10,"run_attempt":1,"check_suite_id":100,"workflow_id":1}]}'
check "pr-gate reads a re-run of the latest workflow run as that run" "SUCCESS   1" "$(ci8)"
# A latest workflow run with no check run yet (queued, waiting, failed at startup)
# proves nothing: the older run of its workflow keeps every check.
RUNS7='{"check_runs":[{"id":1,"name":"wip-check","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"failure"},{"id":2,"name":"build","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"skipped"}]}'
gate8 wf-unchecked "$PULL8" '{"statuses":[]}' "$RUNS7" '{"workflow_runs":[{"id":20,"check_suite_id":200,"workflow_id":1,"status":"queued"},{"id":10,"check_suite_id":100,"workflow_id":1}]}'
check "pr-gate hides nothing behind a latest workflow run with no check run" "FAILURE wip-check build 2" "$(ci8)"
# A newer run of the workflow on another event only hides what the older run
# skipped: its failed job still counts.
RUNS8='{"check_runs":[{"id":1,"name":"test","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"failure"},{"id":11,"name":"test (8.4)","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}'
gate8 wf-event "$PULL8" '{"statuses":[]}' "$RUNS8" '{"workflow_runs":[{"id":20,"event":"pull_request","check_suite_id":200,"workflow_id":1},{"id":10,"event":"push","check_suite_id":100,"workflow_id":1}]}'
check "pr-gate keeps the failed job of an older workflow run" "FAILURE test  2" "$(ci8)"
# A workflow that cancels its in-progress run when a newer one starts (a label write fires two runs
# at one head): the cancelled run is superseded, and only the latest run of its workflow counts. The
# jobs of the cancelled run 10 (suite 100) that the newer run 20 (suite 200) has not created yet are
# not failures, and neither are those it has.
CANC_JOBS='{"id":1,"name":"guards","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"cancelled"},{"id":2,"name":"secrets","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"cancelled"},{"id":3,"name":"changes","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"cancelled"}'
CANC_RUNS='{"workflow_runs":[{"id":20,"event":"pull_request","status":"in_progress","check_suite_id":200,"workflow_id":1},{"id":10,"event":"pull_request","status":"completed","conclusion":"cancelled","check_suite_id":100,"workflow_id":1}]}'
RUNS9='{"check_runs":['"$CANC_JOBS"',{"id":11,"name":"changes","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"},{"id":12,"name":"lint","app":{"id":15368},"check_suite":{"id":200},"status":"in_progress","conclusion":null}]}'
gate8 wf-cancelled-running "$PULL8" '{"statuses":[]}' "$RUNS9" "$CANC_RUNS"
check "pr-gate counts no cancelled job of a superseded run, the newer run still running" "PENDING   2" "$(ci8)"
check "pr-checks counts no cancelled job of a superseded run" "PENDING" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
check "pr-status names no failed check for a superseded cancelled run" \
  "checks: PENDING (2 total, 1 running, failed: none)" "$(gh8 pr-status 12 | grep '^checks:')"
RUNS10='{"check_runs":['"$CANC_JOBS"',{"id":11,"name":"changes","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"},{"id":12,"name":"guards","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"},{"id":13,"name":"secrets","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}'
gate8 wf-cancelled-green "$PULL8" '{"statuses":[]}' "$RUNS10" \
  '{"workflow_runs":[{"id":20,"status":"completed","conclusion":"success","check_suite_id":200,"workflow_id":1},{"id":10,"status":"completed","conclusion":"cancelled","check_suite_id":100,"workflow_id":1}]}'
check "pr-gate is green when the newer run of the workflow passed over a cancelled one" "SUCCESS   3" "$(ci8)"
# The cancelled run is the latest of its workflow and none of its runs succeeded at the head: it counts as not passed.
gate8 wf-cancelled-latest "$PULL8" '{"statuses":[]}' '{"check_runs":['"$CANC_JOBS"']}' \
  '{"workflow_runs":[{"id":20,"status":"completed","conclusion":"cancelled","check_suite_id":100,"workflow_id":1}]}'
check "pr-gate counts the cancelled jobs of the latest run of their workflow" "FAILURE guards,secrets,changes  3" "$(ci8)"
gate8 wf-cancelled-after-failure "$PULL8" '{"statuses":[]}' '{"check_runs":['"$CANC_JOBS"',{"id":4,"name":"test","app":{"id":15368},"check_suite":{"id":50},"status":"completed","conclusion":"failure"}]}' \
  '{"workflow_runs":[{"id":20,"status":"completed","conclusion":"cancelled","check_suite_id":100,"workflow_id":1},{"id":10,"status":"completed","conclusion":"failure","check_suite_id":50,"workflow_id":1}]}'
check "pr-gate counts the cancelled run after a failed one: no success speaks for the workflow" "FAILURE guards,secrets,changes,test  4" "$(ci8)"
# A newer run still going with no check run yet is a run going, not a failure: the cancelled job it
# has not created yet is not counted, and the head is not green.
gate8 wf-cancelled-unchecked "$PULL8" '{"statuses":[]}' '{"check_runs":['"$CANC_JOBS"']}' \
  '{"workflow_runs":[{"id":20,"status":"queued","check_suite_id":200,"workflow_id":1},{"id":10,"status":"completed","conclusion":"cancelled","check_suite_id":100,"workflow_id":1}]}'
check "pr-status counts a newer run with no check run as running, no cancelled job failed" \
  "checks: PENDING (0 total, 1 running, failed: none)" "$(gh8 pr-status 12 | grep '^checks:')"
# Jobs the newer run creates later (needs:) are not created yet: green so far is still running.
gate8 wf-cancelled-needs "$PULL8" '{"statuses":[]}' '{"check_runs":['"$CANC_JOBS"',{"id":11,"name":"changes","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}' "$CANC_RUNS"
check "pr-status reads a newer run going, its created jobs all green, as running" \
  "checks: PENDING (1 total, 1 running, failed: none)" "$(gh8 pr-status 12 | grep '^checks:')"
# The cancelled run is not superseded when no run of its workflow is newer, nor when the call fails.
gate8 wf-cancelled-down "$PULL8" '{"statuses":[]}' "$RUNS9" '{"__status":500,"message":"boom"}'
check "pr-gate counts the cancelled jobs when the Actions runs call fails" "FAILURE guards,secrets,changes  5" "$(ci8 2>/dev/null)"
gate8 wf-cancelled-noid "$PULL8" '{"statuses":[]}' '{"check_runs":['"$CANC_JOBS"',{"id":11,"name":"changes","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}' \
  '{"workflow_runs":[{"status":"completed","conclusion":"success","check_suite_id":200,"workflow_id":1},{"status":"completed","conclusion":"cancelled","check_suite_id":100,"workflow_id":1}]}'
check "pr-gate counts a cancelled run whose workflow run has no id" "FAILURE guards,secrets  3" "$(ci8)"
# A cancelled run is not superseded by a newer run of a different workflow.
gate8 wf-cancelled-other "$PULL8" '{"statuses":[]}' '{"check_runs":['"$CANC_JOBS"',{"id":11,"name":"changes","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}' \
  '{"workflow_runs":[{"id":20,"status":"completed","conclusion":"success","check_suite_id":200,"workflow_id":2},{"id":10,"status":"completed","conclusion":"cancelled","check_suite_id":100,"workflow_id":1}]}'
check "pr-gate keeps the cancelled run of a workflow no newer run of it replaced" "FAILURE guards,secrets,changes  4" "$(ci8)"
# Only a cancelled job of a superseded run is dropped: its failed job still counts.
gate8 wf-cancelled-failed "$PULL8" '{"statuses":[]}' '{"check_runs":['"$CANC_JOBS"',{"id":4,"name":"test","app":{"id":15368},"check_suite":{"id":100},"status":"completed","conclusion":"failure"},{"id":11,"name":"changes","app":{"id":15368},"check_suite":{"id":200},"status":"completed","conclusion":"success"}]}' "$CANC_RUNS"
check "pr-gate keeps the failed job of a superseded cancelled run" "FAILURE test  2" "$(ci8)"
# The sequence of a repository whose CI reruns on every label write and cancels its in-progress run:
# the head passed (suite 50, workflow 1; suite 60, workflow 2), the gate's label flip fires a run that
# the next flip cancels. A run after the last settled success that has not settled decides nothing, so
# Ready stays through the whole sequence; a settled failure after it, or a head that never passed,
# is what moves it.
job() { printf '{"id":%s,"name":"%s","app":{"id":15368},"check_suite":{"id":%s},"status":"%s","conclusion":%s}' "$1" "$2" "$3" "$4" "$5"; }
WF() { printf '{"id":%s,"status":"%s","conclusion":%s,"check_suite_id":%s,"workflow_id":%s}' "$1" "$2" "$3" "$4" "$5"; }
PASSED="$(job 1 changes 50 completed '"success"'),$(job 2 guards 50 completed '"success"'),$(job 3 harness 60 completed '"success"')"
PASSEDWF="$(WF 5 completed '"success"' 50 1),$(WF 6 completed '"success"' 60 2)"
seq8() { gate8 "seq-$1" "$PULL8" '{"statuses":[]}' '{"check_runs":['"$2"']}' '{"workflow_runs":['"$3"']}'; }
seq8 passed "$PASSED" "$PASSEDWF"
check "#907 sequence: the head passed" "SUCCESS   3" "$(ci8)"
seq8 flip "$PASSED,$(job 11 guards 100 completed '"cancelled"'),$(job 21 changes 200 completed '"success"'),$(job 22 lint 200 in_progress null)" \
  "$PASSEDWF,$(WF 10 completed '"cancelled"' 100 1),$(WF 20 in_progress null 200 1),$(WF 11 queued null 110 2)"
check "#907 sequence: the flip's runs, one cancelled and one going, leave the head green" "SUCCESS   3" "$(ci8)"
check "#907 sequence: pr-checks reads the same" "SUCCESS" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
seq8 superseded "$PASSED,$(job 11 guards 100 completed '"cancelled"'),$(job 21 changes 200 completed '"cancelled"'),$(job 31 changes 300 completed '"success"'),$(job 32 lint 300 in_progress null)" \
  "$PASSEDWF,$(WF 10 completed '"cancelled"' 100 1),$(WF 20 completed '"cancelled"' 200 1),$(WF 30 in_progress null 300 1)"
check "#907 sequence: a run cancelled by the next one, which goes, leaves the head green" "SUCCESS   3" "$(ci8)"
seq8 failed "$PASSED,$(job 31 changes 300 completed '"success"'),$(job 32 lint 300 completed '"failure"')" \
  "$PASSEDWF,$(WF 30 completed '"failure"' 300 1)"
check "#907 sequence: a settled failure after the success is a failure" "FAILURE lint  4" "$(ci8)"
seq8 failed-going "$PASSED,$(job 31 changes 300 completed '"success"'),$(job 32 lint 300 completed '"failure"')" \
  "$PASSEDWF,$(WF 30 completed '"failure"' 300 1),$(WF 40 in_progress null 400 1)"
check "#907 sequence: a failure is not hidden by a run going after it" "FAILURE lint  4" "$(ci8)"
seq8 new-head "$(job 11 guards 100 completed '"cancelled"'),$(job 21 changes 200 completed '"success"'),$(job 22 lint 200 in_progress null)" \
  "$(WF 10 completed '"cancelled"' 100 1),$(WF 20 in_progress null 200 1)"
check "#907 sequence: a head no run succeeded at is not green" "PENDING   2" "$(ci8)"
# A run started again keeps its run id and goes: what its earlier attempt did was not a success.
seq8 rerun "$PASSED,$(job 31 changes 300 completed '"success"'),$(job 32 lint 300 in_progress null)" \
  "$PASSEDWF,$(WF 30 in_progress null 300 1 | sed 's/"conclusion"/"run_attempt":2,"conclusion"/')"
check "#907 sequence: a failed run started again holds the head while it goes" "PENDING   4" "$(ci8)"
# A run that ended with no check run to name it (the workflow file refused, a startup failure) is a failure.
seq8 startup "$PASSED" "$PASSEDWF,$(WF 30 completed '"startup_failure"' 300 1)"
check "#907 sequence: a run after the success that ended with no check run is a failure" "FAILURE workflow run (startup_failure)  3" "$(ci8)"
# A run whose state the Actions runs do not give proves nothing and hides nothing behind a success.
seq8 unknown "$PASSED,$(job 31 lint 300 completed '"failure"')" "$PASSEDWF,{\"id\":30,\"check_suite_id\":300,\"workflow_id\":1}"
check "#907 sequence: a run of unknown state hides its failure from no success" "FAILURE lint  4" "$(ci8)"
# A workflow run waiting for its first check run, with no older run, holds the head.
seq8 lone-queued "" "$(WF 30 queued null 300 1)"
check "#907 sequence: a lone run that has not started holds the head" "PENDING   0" "$(ci8)"
# A job that failed in a run newer than the success blocks at once, the run going on or cancelled after it.
seq8 failed-job-going "$PASSED,$(job 31 test 300 completed '"failure"'),$(job 32 lint 300 in_progress null)" "$PASSEDWF,$(WF 30 in_progress null 300 1)"
check "#907 sequence: a failed job of a run going after the success is a failure" "FAILURE test  5" "$(ci8)"
seq8 failed-job-cancelled "$PASSED,$(job 31 test 300 completed '"failure"')" "$PASSEDWF,$(WF 30 completed '"cancelled"' 300 1)"
check "#907 sequence: a failed job of a run cancelled after the success is a failure" "FAILURE test  4" "$(ci8)"
# Two label writes fire two runs of a workflow at one head (torrent-mate#1453): the second (run 40) ends first and
# passes, the first (run 30) still goes and creates a job late, whose id is the greatest of its check.
OLDER() { printf '%s' "$PASSED,$(job 41 changes 400 completed '"success"'),$(job 42 guards 400 completed "$1"),$(job 31 changes 300 completed '"success"'),$(job 99 guards 300 "$2" "$3")"; }
OLDERWF="$PASSEDWF,$(WF 30 in_progress null 300 1),$(WF 40 completed '"success"' 400 1)"
seq8 older-going "$(OLDER '"success"' queued null)" "$OLDERWF"
check "#907 sequence: a job not finished in a run older than a success that passed it leaves the head green" "SUCCESS   3" "$(ci8)"
seq8 older-failed "$(OLDER '"success"' completed '"failure"')" "$OLDERWF"
check "#907 sequence: that job, once it failed, is a failure" "FAILURE guards  3" "$(ci8)"
seq8 older-unproved "$(OLDER '"skipped"' queued null)" "$OLDERWF"
check "#907 sequence: a job not finished in an older run holds the head when the newer run skipped it" "PENDING   3" "$(ci8)"
# A success that skipped a job speaks for no newer run that runs it (torrent-mate#1467: the draft-time run passes, its
# shards skipped; the run started at the undraft runs them). One that skips it again runs nothing more and stays hidden.
DRAFTED="$PASSED,$(job 4 shards 60 completed '"skipped"')"
seq8 stronger "$DRAFTED,$(job 21 shards 210 in_progress null)" "$PASSEDWF,$(WF 21 in_progress null 210 2)"
check "#907 sequence: a run going that runs what the success before it skipped holds the head" "PENDING   4" "$(ci8)"
seq8 stronger-done "$DRAFTED,$(job 21 shards 210 completed '"success"'),$(job 22 harness 210 queued null)" "$PASSEDWF,$(WF 21 in_progress null 210 2)"
check "#907 sequence: so does that run once the job passed, its other jobs still to come" "PENDING   4" "$(ci8)"
seq8 stronger-matrix "$PASSED,$(job 4 'shard ${{ matrix.n }}/4' 60 completed '"skipped"'),$(job 21 'shard 1/4' 210 in_progress null)" "$PASSEDWF,$(WF 21 in_progress null 210 2)"
check "#907 sequence: a skipped matrix job, its name unexpanded, is every job of that shape" "PENDING   4" "$(ci8)"
seq8 not-stronger "$DRAFTED,$(job 21 shards 210 completed '"skipped"'),$(job 22 harness 210 in_progress null)" "$PASSEDWF,$(WF 21 in_progress null 210 2)"
check "#907 sequence: a run going that skips what the success skipped decides nothing" "SUCCESS   4" "$(ci8)"
# A run that skips its jobs because the head already passed them takes no proof away (torrent-mate#1488: the label's
# run, its thirteen jobs skipped with no runner, left the checks the base requires skipped, and Ready went off).
REQ8G='[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"guards"}]}}]'
SKIPS="$(job 31 changes 300 completed '"success"'),$(job 32 guards 300 completed '"skipped"')"
SKIPSWF="$PASSEDWF,$(WF 30 completed '"success"' 300 1)"
skip8() { gate8 "seq-$1" "$PULL8B" '{"statuses":[]}' '{"check_runs":['"$2"']}' '{"workflow_runs":['"$3"']}'; req8 "$REQ8G"; }
skip8 skip-proved "$PASSED,$SKIPS" "$SKIPSWF"
check "#907 sequence: a required check a later run skipped keeps the success of the run that ran it" "SUCCESS   3" "$(ci8)"
skip8 skip-unproved "$(job 1 changes 50 completed '"success"'),$(job 3 harness 60 completed '"success"'),$SKIPS" "$SKIPSWF"
check "#907 sequence: skipped by every run, it did not run" "PENDING  guards 3" "$(ci8)"
skip8 skip-failed "$(job 1 changes 50 completed '"success"'),$(job 2 guards 50 completed '"failure"'),$(job 3 harness 60 completed '"success"'),$SKIPS" \
  "$(WF 5 completed '"failure"' 50 1),$(WF 6 completed '"success"' 60 2),$(WF 30 completed '"success"' 300 1)"
check "#907 sequence: nor does a later run that skips a check take its failure away" "FAILURE guards  3" "$(ci8)"
# The run that skipped them speaks for its workflow, and a run going after it proves nothing more: an earlier success passed them.
skip8 skip-going "$PASSED,$SKIPS,$(job 41 changes 400 completed '"success"'),$(job 42 guards 400 in_progress null)" "$SKIPSWF,$(WF 40 in_progress null 400 1)"
check "#907 sequence: a run going that runs what a success skipped and an earlier one passed decides nothing" "SUCCESS   3" "$(ci8)"
skip8 skip-going-matrix "$PASSED,$(job 4 'shard 1/4' 50 completed '"success"'),$SKIPS,$(job 33 'shard ${{ matrix.n }}/4' 300 completed '"skipped"'),$(job 41 'shard 1/4' 400 in_progress null)" "$SKIPSWF,$(WF 40 in_progress null 400 1)"
check "#907 sequence: nor one that runs a matrix job an earlier success passed" "SUCCESS   5" "$(ci8)"
# The check runs of a head are read in full: the success run sits on the second page once the label-fired
# runs fill the first, and the gate does not read PENDING for want of it.
pages8() {
  gate8 "seq-pages" "$PULL8" '{"statuses":[]}' "$(python3 -c '
import json
runs = [{"id": 1000 + i, "name": "job%d" % i, "app": {"id": 15368}, "check_suite": {"id": 200}, "status": "completed", "conclusion": "cancelled"} for i in range(100)]
print(json.dumps({"total_count": 103, "check_runs": runs}))')" '{"workflow_runs":['"$PASSEDWF,$(WF 20 in_progress null 200 1)"']}'
  printf '{"total_count":103,"check_runs":['"$PASSED"']}' > "$F8/GET_repos_acme_thing_commits_${GATEHEAD}_check-runs__per_page=100&page=2.json"
}
pages8
check "#907 sequence: the success run on the second page of check runs keeps the head green" "SUCCESS   3" "$(ci8)"
check "pr-gate reads the second page of check runs" "yes" \
  "$(grep -q 'check-runs?per_page=100&page=2' "$F8/sent.jsonl" && echo yes || echo no)"
check "pr-checks reads the second page of check runs" "SUCCESS" \
  "$(gh8 pr-checks 12 --format checks-status | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"])')"
seq8 other-workflow "$PASSED,$(job 21 harness 210 in_progress null)" "$PASSEDWF,$(WF 21 in_progress null 210 2)"
check "#907 sequence: a run going after a success holds nothing back, its workflow's success speaks" "SUCCESS   3" "$(ci8)"
# The Actions runs listing lags the check runs: the runs a label write has just cancelled or started are in no listed suite.
seq8 unlisted "$PASSED,$(job 41 changes 400 completed '"cancelled"'),$(job 42 guards 400 in_progress null)" "$PASSEDWF"
check "a cancelled or unfinished run of a suite not listed yet decides nothing over the check's success" "SUCCESS   3" "$(ci8)"
seq8 never "$(job 21 harness 210 in_progress null),$(job 1 changes 50 completed '"success"')" "$(WF 5 completed '"success"' 50 1),$(WF 21 in_progress null 210 2)"
check "#907 sequence: a workflow that never succeeded at the head still holds it" "PENDING   2" "$(ci8)"
# Ready stays: the same sequence through the guard's decision (hooks/ready.ts), read through bun.
if command -v bun >/dev/null 2>&1; then
  moves8() {
    GATE="$(gh8 pr-gate 12 | python3 -c 'import json,sys; g=json.load(sys.stdin); g["labels"]=["Ready"]; print(json.dumps(g))')" ROOT="$ROOT" HEAD="$GATEHEAD" bun -e '
const { parseGate, missingItems, labelMove } = await import(process.env.ROOT + "/hooks/ready.ts")
const gate = parseGate(process.env.GATE)
const at = "2026-11-01T10:00:00Z"
const rec = (kind) => ({ name: kind + ".20261101T100000Z.p-" + kind + ".json", text: JSON.stringify({ v: 1, repo: "acme/thing", pr: 12, head: process.env.HEAD, kind, result: "pass", producer: "p-" + kind, detail: "", session: "", at }) })
const missing = missingItems(gate, [rec("review"), rec("norms"), rec("e2e")])
console.log((labelMove(gate, missing) ?? "stays") + " " + missing.join("; "))
'
  }
  seq8 flip "$PASSED,$(job 11 guards 100 completed '"cancelled"'),$(job 21 changes 200 completed '"success"'),$(job 22 lint 200 in_progress null)" \
    "$PASSEDWF,$(WF 10 completed '"cancelled"' 100 1),$(WF 20 in_progress null 200 1),$(WF 11 queued null 110 2)"
  check "#907 sequence: Ready stays on the flip's runs, one cancelled and one going" "stays " "$(moves8)"
  seq8 failed "$PASSED,$(job 31 changes 300 completed '"success"'),$(job 32 lint 300 completed '"failure"')" "$PASSEDWF,$(WF 30 completed '"failure"' 300 1)"
  check "#907 sequence: Ready goes back to Not Ready on a settled failure" "not-ready CI failed: lint" "$(moves8)"
  seq8 failed-job-going "$PASSED,$(job 31 test 300 completed '"failure"'),$(job 32 lint 300 in_progress null)" "$PASSEDWF,$(WF 30 in_progress null 300 1)"
  check "#907 sequence: Ready goes back to Not Ready on a failed job of a run going" "not-ready CI failed: test" "$(moves8)"
  seq8 new-head "$(job 11 guards 100 completed '"cancelled"'),$(job 22 lint 200 in_progress null)" "$(WF 10 completed '"cancelled"' 100 1),$(WF 20 in_progress null 200 1)"
  check "#907 sequence: Ready goes back to Not Ready on a head no run succeeded at" "not-ready CI still running" "$(moves8)"
  # torrent-mate#1057 (2026-12-07): GitHub left a job of a finished run in_progress with its conclusion success; read
  # as running it took Ready off, the label started CI again, and so on. A conclusion says the check run is over.
  stuck8() { seq8 "stuck-$1" "$PASSED,$(job 31 changes 300 in_progress "\"$1\"" | sed 's/}$/,"completed_at":"2026-12-07T10:41:28Z"}/')" "$PASSEDWF,$(WF 30 completed '"success"' 300 1)"; }
  stuck8 success
  check "a job left in_progress with a success is read green" "SUCCESS   3" "$(ci8)"
  check "a job left in_progress with a success keeps Ready" "stays " "$(moves8)"
  stuck8 failure
  check "a job left in_progress with a failure is a failure" "FAILURE changes  3" "$(ci8)"
  stuck8 cancelled
  check "a job left in_progress cancelled is a failure" "FAILURE changes  3" "$(ci8)"
  # A real relaunch has check runs with no conclusion: it still takes Ready off.
  seq8 relaunch "$PASSED,$(job 31 changes 300 queued null),$(job 32 lint 300 in_progress null)" \
    "$PASSEDWF,$(WF 30 in_progress null 300 1 | sed 's/"conclusion"/"run_attempt":2,"conclusion"/')"
  check "a relaunch, its jobs queued and going, takes Ready off" "not-ready CI still running" "$(moves8)"
fi
gate8 unknown '{"__status":404,"message":"Not Found"}' '{}' '{}'
check_status "pr-gate of an unknown pull request exits 4" 4 gh8 pr-gate 12
gate8 nohead '{"number":12,"state":"open","head":{}}' '{}' '{}'
check_status "pr-gate of a pull request with no head sha exits 3" 3 gh8 pr-gate 12
gate8 sha-newline '{"number":12,"state":"open","head":{"sha":"'$GATEHEAD'\n"}}' '{"state":"success","statuses":[]}' '{"total_count":0,"check_runs":[]}'
check_status "pr-gate of a head sha with a trailing newline exits 3" 3 gh8 pr-gate 12

echo "== diff fingerprints =="

# fp9 <scenario> <commit count> <commit>...: the pull request's commits and each commit, a commit
# written <sha>:<parents, comma-separated>:<files json>.
fp9() {
  F9="$WORK/fix9-$1"; rm -rf "$F9"; mkdir -p "$F9"
  python3 - "$F9" "$@" <<'PY'
import json, os, sys
out, _, count = sys.argv[1], sys.argv[2], int(sys.argv[3])
with open(os.path.join(out, "GET_repos_acme_thing_pulls_12_commits__per_page=100.json"), "w") as fh:
    json.dump([{"sha": "c%d" % i} for i in range(count)], fh)
for spec in sys.argv[4:]:
    sha, parents, files = spec.split(":", 2)
    with open(os.path.join(out, "GET_repos_acme_thing_commits_%s.json" % sha), "w") as fh:
        json.dump({"sha": sha, "parents": [{"sha": p} for p in parents.split(",") if p], "files": json.loads(files)}, fh)
PY
}
gh9() { env GH_FIXTURES="$F9" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-fingerprint 12 "$@" 2>&1; }
fpof() { gh9 "$@" | python3 -c 'import json,sys; print(json.load(sys.stdin)["fingerprint"])'; }
sha9() { python3 -c 'import sys; print(sys.argv[1] * 40)' "$1"; }
H9=$(sha9 a); C9=$(sha9 b); P9=$(sha9 c); O9=$(sha9 d); D9=$(sha9 e); Q9=$(sha9 f); M9=$(sha9 9)
A9='[{"filename":"a.ts","status":"modified","sha":"s1","patch":"@@ -1,2 +1,3 @@ fn\n a\n+b"}]'
B9='[{"filename":"b.ts","status":"added","sha":"s2","patch":"@@ -0,0 +1 @@\n+c"}]'
A9MOVED='[{"filename":"a.ts","status":"modified","sha":"s9","patch":"@@ -40,2 +41,3 @@ other\n a\n+b"}]'

fp9 head 2 "$H9:$C9:$B9" "$C9:$P9:$A9"; first=$(fpof "$H9")
check "pr-fingerprint reads the pull request's commits, then each commit along first parents" \
  "GET /repos/acme/thing/pulls/12/commits?per_page=100|GET /repos/acme/thing/commits/$H9|GET /repos/acme/thing/commits/$C9" \
  "$(python3 -c 'import json,sys; print("|".join(json.loads(l)["method"] + " " + json.loads(l)["path"] for l in open(sys.argv[1])))' "$F9/sent.jsonl")"
fp9 stacked 9 "$O9:$D9:$B9" "$D9:$Q9:$A9MOVED"
check "pr-fingerprint is the same for the same commits replayed on a rewritten parent, at other lines" "$first" "$(fpof "$O9" --count 2)"
fp9 changed 2 "$O9:$D9:$(printf '%s' "$B9" | sed 's/+c/+C/')" "$D9:$Q9:$A9"
check "pr-fingerprint differs when a commit's content differs" "yes" "$([ "$(fpof "$O9")" != "$first" ] && echo yes || echo no)"
fp9 spaced 2 "$O9:$D9:$B9" "$D9:$Q9:$(printf '%s' "$A9" | sed 's/+b/+ b/')"
check "pr-fingerprint counts whitespace" "yes" "$([ "$(fpof "$O9")" != "$first" ] && echo yes || echo no)"
fp9 swapped 2 "$O9:$D9:$A9" "$D9:$Q9:$B9"
check "pr-fingerprint counts the commits in their order" "yes" "$([ "$(fpof "$O9")" != "$first" ] && echo yes || echo no)"
fp9 bin1 1 "$O9:$D9:"'[{"filename":"i.png","status":"modified","sha":"blob1"}]'; bin1=$(fpof "$O9")
fp9 bin2 1 "$O9:$D9:"'[{"filename":"i.png","status":"modified","sha":"blob2"}]'
check "pr-fingerprint counts a file with no patch by its blob" "yes" "$([ "$(fpof "$O9")" != "$bin1" ] && echo yes || echo no)"
fp9 merge 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"
check "pr-fingerprint refuses a merge commit" "error: commit bbbbbbb is a merge" "$(gh9 "$H9")"
fp9 short 2 "$H9::$B9"
check "pr-fingerprint refuses a head with fewer first-parent commits than the pull request" \
  "error: aaaaaaa has fewer than 2 commits along its first parents" "$(gh9 "$H9")"
fp9 many 100
check "pr-fingerprint refuses a pull request of 100 commits" "error: pull request 12 has 100 commits or more" "$(gh9 "$H9")"
fp9 files 1 "$H9:$C9:$(python3 -c 'import json; print(json.dumps([{"filename": "f%d" % i, "status": "added", "sha": "x", "patch": "+x"} for i in range(300)]))')"
check "pr-fingerprint refuses a commit of 300 files" "error: commit aaaaaaa reaches 300 files, more may be left out" "$(gh9 "$H9")"

# cmp9 <head> <files json> [mode]: the comparison of the pull request's base with a head, as GitHub lists it, and
# the tree at that head, each file in it with the mode given (a regular file by default).
cmp9() {
  printf '{"base":{"ref":"main"}}' > "$F9/GET_repos_acme_thing_pulls_12.json"
  printf '{"files":%s}' "$2" > "$F9/GET_repos_acme_thing_compare_main...$1__per_page=1.json"
  python3 - "$F9/GET_repos_acme_thing_git_trees_$1__recursive=1.json" "$2" "${3:-100644}" <<'PY2'
import json, sys
with open(sys.argv[1], "w") as fh:
    json.dump({"truncated": False, "tree": [{"path": f["filename"], "mode": sys.argv[3], "type": "blob"} for f in json.loads(sys.argv[2])]}, fh)
PY2
}
dfof() { gh9 "$@" --merges | python3 -c 'import json,sys; print(json.load(sys.stdin).get("diff", "none"))'; }
fpm() { gh9 "$@" --merges | python3 -c 'import json,sys; print(json.load(sys.stdin).get("fingerprint", "none"))'; }

# The pull request's own commits, then the base merged into the branch: the merge commit lists what the base brought.
fp9 plain 1 "$O9:$D9:$A9"; cmp9 "$O9" "$A9"; plaindiff=$(dfof "$O9")
check "pr-fingerprint --merges answers the pull request's diff as a sha-256" "64" "$(printf '%s' "$plaindiff" | wc -c | tr -d ' ')"
check "pr-fingerprint --merges tells a head with no merge by its commits, and by its diff too" "$(fpof "$O9" --count 1)" "$(fpm "$O9")"
check "pr-fingerprint --merges reads the pull request, then the comparison of its base with the head" \
  "GET /repos/acme/thing/pulls/12/commits?per_page=100|GET /repos/acme/thing/commits/$O9|GET /repos/acme/thing/pulls/12|GET /repos/acme/thing/compare/main...$O9?per_page=1|GET /repos/acme/thing/git/trees/$O9?recursive=1" \
  "$(rm -f "$F9/sent.jsonl"; gh9 "$O9" --merges >/dev/null; python3 -c 'import json,sys; print("|".join(json.loads(l)["method"] + " " + json.loads(l)["path"] for l in open(sys.argv[1])))' "$F9/sent.jsonl")"
fp9 merged 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"; cmp9 "$H9" "$A9"
check "pr-fingerprint --merges tells a head holding a merge by its diff: the same diff as the head before the merge" "$plaindiff" "$(dfof "$H9")"
check "pr-fingerprint --merges leaves out the commits' fingerprint when a merge was met" "none" "$(fpm "$H9")"
fp9 merged 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"; cmp9 "$H9" "$A9MOVED"
check "pr-fingerprint --merges tells the diff of a merge that left the hunks elsewhere as the same" "$plaindiff" "$(dfof "$H9")"
fp9 merged 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"; cmp9 "$H9" "$(printf '%s' "$A9" | sed 's/+b/+resolved/')"
check "pr-fingerprint --merges tells a merge that changed a file of the pull request by another diff" "yes" "$([ "$(dfof "$H9")" != "$plaindiff" ] && echo yes || echo no)"
fp9 merged 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"; cmp9 "$H9" "$B9"
check "pr-fingerprint --merges tells a head whose pull request changed another file by another diff" "yes" "$([ "$(dfof "$H9")" != "$plaindiff" ] && echo yes || echo no)"
fp9 chmod 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"; cmp9 "$H9" "$A9" 100755
check "pr-fingerprint --merges tells a head whose pull request file was made executable by another diff" "yes" "$([ "$(dfof "$H9")" != "$plaindiff" ] && echo yes || echo no)"
fp9 cuttree 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"; cmp9 "$H9" "$A9"
printf '{"truncated":true,"tree":[]}' > "$F9/GET_repos_acme_thing_git_trees_${H9}__recursive=1.json"
check "pr-fingerprint --merges refuses a head whose tree is cut" "error: the tree of aaaaaaa lists no complete files, the modes cannot be read" "$(gh9 "$H9" --merges)"
fp9 nocompare 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"
printf '{"base":{"ref":"main"}}' > "$F9/GET_repos_acme_thing_pulls_12.json"
check "pr-fingerprint --merges refuses a head whose comparison lists no files" "error: the comparison of main with aaaaaaa lists no files" "$(gh9 "$H9" --merges)"
fp9 capped 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"
many=$(python3 -c 'import json; print(json.dumps([{"filename": "f%d" % i, "status": "added", "sha": "x", "patch": "+x"} for i in range(300)]))')
cmp9 "$H9" "$many"
check "pr-fingerprint --merges refuses a comparison of 300 files" "error: the comparison of main with aaaaaaa reaches 300 files, more may be left out" "$(gh9 "$H9" --merges)"
fp9 nodiff 1 "$O9:$D9:$A9"
check "pr-fingerprint --merges leaves the diff out of a head with no merge when the comparison cannot be read" "none" "$(dfof "$O9")"
check "pr-fingerprint --merges keeps the commits' fingerprint of that head" "$(fpof "$O9" --count 1)" "$(fpm "$O9")"
fp9 refused 2 "$H9:$C9:$B9" "$C9:$P9,$M9:$A9"; cmp9 "$H9" "$A9"
check "pr-fingerprint without --merges still refuses a merge commit" "error: commit bbbbbbb is a merge" "$(gh9 "$H9")"

echo "== draft and back =="

new7 to-draft
printf '%s' '{"number":7,"node_id":"PR_x"}' > "$F7/GET_repos_acme_thing_pulls_7.json"
gh7 pr-draft 7 >/dev/null
check "pr-draft converts the pull request to a draft" "1" \
  "$(grep -c 'convertPullRequestToDraft' "$F7/sent.jsonl")"
check "a Ready pull request put back to draft stays Ready: pr-draft writes no label" \
  "0" "$(sent7 | grep -c 'labels' || true)"

new7 ready-for-ci
printf '%s' '{"number":7,"node_id":"PR_x"}' > "$F7/GET_repos_acme_thing_pulls_7.json"
gh7 pr-ready 7 --for-ci >/dev/null
check "pr-ready --for-ci leaves draft and touches no label" "0" "$(grep -c 'labels' "$F7/sent.jsonl" || true)"
check "pr-ready --for-ci marks the pull request ready for review" "1" \
  "$(grep -c 'markPullRequestReadyForReview' "$F7/sent.jsonl")"

echo "== records =="

RECORD="$ROOT/engine/record.py"
HEAD40=0123456789abcdef0123456789abcdef01234567
rec() { env -u CLAUDE_CODE_SESSION_ID CLAUDE_CONFIG_DIR="$WORK/cfgrec" python3 "$RECORD" "$@"; }
recbase() { rec --repo Acme/Thing --pr 12 --head "$HEAD40" --producer pr-review "$@"; }

rm -rf "$WORK/cfgrec"
path=$(recbase --kind review --result pass --detail "clean at pass 3")
check "record.py exits 0 on a valid record" "0" "$?"
check "record.py writes under the lowercased repository and the full head" \
  "$WORK/cfgrec/pr-records/acme/thing/$HEAD40/" "$(dirname "$path")/"
check "record.py names the file kind.at.producer.json" "1" \
  "$(basename "$path" | grep -cE '^review\.[0-9]{8}T[0-9]{6}Z\.pr-review\.json$')"
check "record.py prints the path of a file that exists" "yes" "$([ -f "$path" ] && echo yes || echo no)"
check "record.py writes the contract's fields" \
  "v=1 repo=acme/thing pr=12 head=$HEAD40 kind=review result=pass producer=pr-review detail=clean at pass 3 session=" \
  "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(" ".join("%s=%s" % (k, d[k]) for k in ("v","repo","pr","head","kind","result","producer","detail","session")))' "$path")"
check "record.py stamps at in UTC, matching the file name" "1" \
  "$(python3 -c 'import json,sys,os; d=json.load(open(sys.argv[1])); n=os.path.basename(sys.argv[1]).split(".")[1]; print(1 if d["at"].replace("-","").replace(":","") == n else 0)' "$path")"
check "record.py leaves no temporary file behind" "1" \
  "$(ls -A "$(dirname "$path")" | wc -l | tr -d ' ')"
check "record.py writes one JSON object, nothing else" "1" \
  "$(python3 -c 'import json,sys; print(1 if isinstance(json.load(open(sys.argv[1])), dict) else 0)' "$path")"

path=$(env CLAUDE_CODE_SESSION_ID=s-42 CLAUDE_CONFIG_DIR="$WORK/cfgrec" python3 "$RECORD" --repo acme/thing --pr 12 --head "$HEAD40" --kind norms --result fail --producer norms)
check "record.py takes the session from CLAUDE_CODE_SESSION_ID" "s-42" \
  "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["session"])' "$path")"
path=$(recbase --kind e2e --result pass --session given)
check "record.py takes --session over the environment" "given" \
  "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["session"])' "$path")"
check "record.py writes an empty detail when none is given" "" \
  "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["detail"])' "$path")"

path=$(env -u CLAUDE_CONFIG_DIR HOME="$WORK/homerec" python3 "$RECORD" --repo acme/thing --pr 12 --head "$HEAD40" --kind e2e --result pass --producer session-e2e)
check "record.py writes under HOME/.claude without CLAUDE_CONFIG_DIR" \
  "$WORK/homerec/.claude/pr-records/acme/thing/$HEAD40" "$(dirname "$path")"

path=$(recbase --kind e2e --result waived --detail "operator: Accorder (pane, 2026-11-02T10:00:00Z)")
check "record.py accepts an e2e waiver carrying the operator's answer" "0" "$?"
recbase --kind norms --result waived --detail "operator: Accorder" >/dev/null
check "record.py accepts a norms waiver whose detail carries no date" "0" "$?"
check "record.py lowercases an upper-case head" "$WORK/cfgrec/pr-records/acme/thing/$HEAD40" \
  "$(dirname "$(rec --repo acme/thing --pr 12 --head "$(printf %s "$HEAD40" | tr a-f A-F)" --kind review --result pass --producer x)")"

long=$(python3 -c 'print("x" * 501)')
for case in \
  "short head|--repo acme/thing --pr 12 --head 0123456 --kind review --result pass --producer x" \
  "non-hex head|--repo acme/thing --pr 12 --head ${HEAD40%?}g --kind review --result pass --producer x" \
  "unknown kind|--repo acme/thing --pr 12 --head $HEAD40 --kind screenshots --result pass --producer x" \
  "unknown result|--repo acme/thing --pr 12 --head $HEAD40 --kind review --result ok --producer x" \
  "waived review|--repo acme/thing --pr 12 --head $HEAD40 --kind review --result waived --detail 2026-11-02 --producer x" \
  "waiver without detail|--repo acme/thing --pr 12 --head $HEAD40 --kind e2e --result waived --producer x" \
  "repo without owner|--repo thing --pr 12 --head $HEAD40 --kind review --result pass --producer x" \
  "repo with a dot path|--repo acme/.. --pr 12 --head $HEAD40 --kind review --result pass --producer x" \
  "pr not a number|--repo acme/thing --pr x --head $HEAD40 --kind review --result pass --producer x" \
  "pr zero|--repo acme/thing --pr 0 --head $HEAD40 --kind review --result pass --producer x" \
  "producer with a capital|--repo acme/thing --pr 12 --head $HEAD40 --kind review --result pass --producer Bad" \
  "producer with a slash|--repo acme/thing --pr 12 --head $HEAD40 --kind review --result pass --producer a/b" \
  "missing producer|--repo acme/thing --pr 12 --head $HEAD40 --kind review --result pass" \
  "unknown option|--repo acme/thing --pr 12 --head $HEAD40 --kind review --result pass --producer x --force"; do
  name=${case%%|*}
  # shellcheck disable=SC2086
  check_status "record.py refuses a $name with exit 2" 2 rec ${case#*|}
done
path=$(rec --repo acme/thing --pr 12 --head "$HEAD40" --kind tests --result pass --producer light-ci --detail "npm test — 12s")
check "record.py writes a tests record from the light CI" "tests pass light-ci" \
  "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["kind"], d["result"], d["producer"])' "$path")"
for case in \
  "tests record from another producer|--kind tests --result pass --producer session-e2e" \
  "tests record waived|--kind tests --result waived --detail operator --producer light-ci" \
  "tests record not applicable|--kind tests --result not-applicable --detail docs --producer light-ci"; do
  # shellcheck disable=SC2086
  check_status "record.py refuses a ${case%%|*} with exit 2" 2 rec --repo acme/thing --pr 12 --head "$HEAD40" ${case#*|}
done
check_status "record.py refuses a waiver whose detail is blank with exit 2" 2 \
  rec --repo acme/thing --pr 12 --head "$HEAD40" --kind e2e --result waived --detail "  " --producer x
check_status "record.py refuses a detail past 500 characters with exit 2" 2 \
  rec --repo acme/thing --pr 12 --head "$HEAD40" --kind review --result pass --detail "$long" --producer x
check "record.py prints one error line on a usage error" "1" \
  "$(rec --repo acme/thing --pr 12 --head 0123 --kind review --result pass --producer x 2>&1 >/dev/null | grep -c '^error: ')"
check "record.py writes nothing on a usage error" "no" \
  "$(rm -rf "$WORK/cfgrec2"; env CLAUDE_CONFIG_DIR="$WORK/cfgrec2" python3 "$RECORD" --repo acme/thing --pr 12 --head 0123 --kind review --result pass --producer x 2>/dev/null; [ -e "$WORK/cfgrec2/pr-records" ] && echo yes || echo no)"
check "record.py writes under PR_RECORDS_DIR and not under the config dir when it is set" "yes|no" \
  "$(rm -rf "$WORK/cfgrec4" "$WORK/trialrec"; env CLAUDE_CONFIG_DIR="$WORK/cfgrec4" PR_RECORDS_DIR="$WORK/trialrec" python3 "$RECORD" --repo acme/thing --pr 12 --head "$HEAD40" --kind e2e --result fail --producer x >/dev/null 2>&1; [ -d "$WORK/trialrec/acme/thing/$HEAD40" ] && printf yes || printf no; printf '|'; [ -e "$WORK/cfgrec4/pr-records" ] && echo yes || echo no)"
path=$(recbase --kind review --result fail --session forge --at 2026-11-19T10:00:00Z)
check "record.py writes a record copied from the forge at the instant it gives" "2026-11-19T10:00:00Z review.20261119T100000Z.pr-review.json" \
  "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["at"])' "$path") $(basename "$path")"
for at in 2026-11-19 2026-11-19T10:00:00.123Z 2026-13-01T10:00:00Z "2026-11-19 10:00:00" 2099-01-01T00:00:00Z; do
  check_status "record.py refuses --at $at with exit 2" 2 recbase --kind review --result pass --at "$at"
done
check "record.py imports nothing outside the standard library" "" \
  "$(grep -E '^(import|from) ' "$RECORD" | grep -vE '^(import|from) (argparse|datetime|json|os|re|sys|tempfile)( |$)')"
out=$(rm -rf "$WORK/cfgrec3"; env CLAUDE_CONFIG_DIR="$WORK/cfgrec3" python3 "$RECORD" --repo acme/thing --pr 12 --head "$HEAD40" --kind review --result fail --producer pr-review --at 2026-11-19T10:00:00Z --status)
check "record.py --status prints the status that copies the record on the forge, and writes nothing" \
  '{"description": "v1 2026-11-19T10:00:00Z fail pr-review", "state": "failure", "what": "review"}|no' \
  "$out|$([ -e "$WORK/cfgrec3/pr-records" ] && echo yes || echo no)"
# A copy from the forge keeps the record its tool wrote between its status's post and the listing that brought the copy.
path=$(recbase --kind review --result pass --detail "points set aside: x" --at 2026-11-19T11:00:00Z)
recbase --kind review --result pass --detail "copied from the forge" --session forge --at 2026-11-19T11:00:00Z --copy >/dev/null
check "record.py --copy keeps a record of that name and result already there, its detail with it" "points set aside: x" \
  "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["detail"])' "$path")"
recbase --kind review --result fail --detail "copied from the forge" --session forge --at 2026-11-19T11:00:00Z --copy >/dev/null
check "record.py --copy replaces a record of that name with another result" "fail forge" \
  "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["result"], d["session"])' "$path")"
path=$(recbase --kind review --result pass --detail "copied from the forge" --session forge --at 2026-11-19T11:30:00Z --copy)
check "record.py --copy writes a record where none is, and leaves no temporary file" "pass forge|" \
  "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["result"], d["session"])' "$path")|$(ls -A "$(dirname "$path")" | grep '^\.tmp-')"


echo "== forge statuses =="

FORGE="$ROOT/engine/forge_status.py"
FF="$WORK/fixforge"; rm -rf "$FF"; mkdir -p "$FF"
# What GitHub answers a status it created (201): the status, with its id.
printf '%s' '{"id":1}' > "$FF/POST_repos_acme_thing_statuses_$HEAD40.json"
fs() { env GH_FIXTURES="$FF" GH_TOKEN=x python3 "$FORGE" --repo acme/thing --head "$HEAD40" "$@"; }
out=$(fs --what review --state failure --description "v1 2026-11-19T10:00:00Z fail orchestrator")
check "forge_status.py posts the status under readiness/, and says so" "0|readiness/review failure at 0123456 of acme/thing" "$?|$out"
check "forge_status.py posts state, context and description at the head, one request" \
  "1|POST /repos/acme/thing/statuses/$HEAD40 failure readiness/review v1 2026-11-19T10:00:00Z fail orchestrator" \
  "$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]
b = rows[0]["body"]
print("%d|%s %s %s %s %s" % (len(rows), rows[0]["method"], rows[0]["path"], b["state"], b["context"], b["description"]))' "$FF/sent.jsonl")"
fs --what plan --state success --description "v1 2026-11-19T10:00:00Z e2e=none norms=required review=required/2" >/dev/null
check "forge_status.py posts the check plan as readiness/plan" "readiness/plan" \
  "$(python3 -c 'import json,sys; print(json.loads(open(sys.argv[1]).readlines()[-1])["body"]["context"])' "$FF/sent.jsonl")"
rm -f "$FF/sent.jsonl"
long=$(python3 -c 'print("v1 2026-11-19T10:00:00Z " + "x" * 120)')
for case in \
  "context it does not copy|--what lint --state success --description v1-x" \
  "state GitHub has none of|--what review --state ok --description v1-x" \
  "pending state|--what review --state pending --description v1-x" \
  "description of another version|--what review --state success --description v2-x" \
  "short head|--what review --state success --description v1-x --head 0123"; do
  # shellcheck disable=SC2086
  check_status "forge_status.py refuses a ${case%%|*} with exit 2" 2 fs $(printf '%s' "${case#*|}" | sed 's/v1-x/v1 2026-11-19T10:00:00Z pass x/; s/v2-x/v2 2026-11-19T10:00:00Z pass x/')
done
check_status "forge_status.py refuses a description longer than GitHub keeps with exit 2" 2 fs --what review --state success --description "$long"
check "forge_status.py posts nothing on a usage error" "no" "$([ -e "$FF/sent.jsonl" ] && echo yes || echo no)"
printf '%s' '{"__status": 403, "message": "Resource not accessible by integration"}' > "$FF/POST_repos_acme_thing_statuses_$HEAD40.json"
check "forge_status.py names the HTTP status and the message of a refusal" \
  "1|error: cannot post readiness/review at 0123456: HTTP 403: Resource not accessible by integration" \
  "$(fs --what review --state success --description "v1 2026-11-19T10:00:00Z pass x" >/dev/null 2>"$FF/err"; echo "$?|$(cat "$FF/err")")"
# A 2xx that is no created status (a redirect followed as a GET answers a list, a proxy an empty body) is a refusal.
for answer in '[]' ''; do
  printf '%s' "$answer" > "$FF/POST_repos_acme_thing_statuses_$HEAD40.json"
  [ -z "$answer" ] && rm -f "$FF/POST_repos_acme_thing_statuses_$HEAD40.json"
  check "forge_status.py refuses a 2xx answer that is no created status: ${answer:-empty}" "1|1" \
    "$(fs --what review --state success --description "v1 2026-11-19T10:00:00Z pass x" >/dev/null 2>"$FF/err"; echo "$?|$(grep -c 'error: cannot post readiness/review at 0123456: GitHub answered no created status for readiness/review' "$FF/err")")"
done
rm -f "$FF/err"
# An attempt GitHub does not answer in time is a refusal, inside the 30 s the hooks module gives a post, naming the wait.
check "an attempt carries a 20 s timeout, and one that times out, on its read or its connection, is refused naming the wait" \
  "20 [20]|3 GitHub gave no answer within 20 s: the request may still have been applied|3 GitHub gave no answer within 20 s: the request may still have been applied" \
  "$(python3 -c '
import socket, sys, urllib.error
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
from ghlib import errors, http
seen = []
def hang(req, **kw):
    seen.append(kw.get("timeout"))
    raise socket.timeout("timed out")
def connect(req, **kw):
    raise urllib.error.URLError(socket.timeout("timed out"))
out = []
for opener in (hang, connect):
    with patch("urllib.request.urlopen", opener), patch.dict("os.environ", {"GH_TOKEN": "x", "GH_FIXTURES": ""}):
        try:
            http.rest("POST", "/repos/a/b/statuses/x", {})
        except errors.GhError as exc:
            out.append("%d %s" % (exc.code, exc.message))
print("%s %s|%s|%s" % (http.REQUEST_TIMEOUT, seen, out[0], out[1]))' "$GHDIR")"
check "a connection that fails for another reason stays the error it was" "refused" \
  "$(python3 -c '
import sys, urllib.error
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
from ghlib import http
def refused(req, **kw):
    raise urllib.error.URLError(ConnectionRefusedError("refused"))
with patch("urllib.request.urlopen", refused), patch.dict("os.environ", {"GH_TOKEN": "x", "GH_FIXTURES": ""}):
    try:
        http.rest("GET", "/repos/a/b")
    except urllib.error.URLError as exc:
        print(exc.reason.args[0])' "$GHDIR")"
check "a connection cut while the answer is read is one error line and exit 3, no traceback" \
  "error: GitHub could not be reached: [Errno 54] Connection reset by peer|3" \
  "$(out=$(python3 -c '
import sys
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
import gh
class Cut:
    status = 200
    headers = {}
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def read(self): raise ConnectionResetError(54, "Connection reset by peer")
with patch("urllib.request.urlopen", lambda req, **kw: Cut()), patch.dict("os.environ", {"GH_TOKEN": "x", "GH_FIXTURES": "", "GH_REPO": "acme/thing"}):
    sys.exit(gh.main(["pr-status", "7"]))' "$GHDIR" 2>&1); echo "$out|$?")"

echo "== light CI =="

# A checkout of acme/thing whose origin is a local bare repository, so `{base}` reads a real merge base: the
# pull request 12 is feat-b, stacked on feat-a. The pull request is served by fixtures, its head the checkout's.
LIGHT="$ROOT/engine/light_ci.py"
LC="$WORK/lightci"; rm -rf "$LC"; mkdir -p "$LC/fix" "$LC/cfg/light-ci"
git init -q --bare "$LC/origin.git"
git init -q -b feat-a "$LC/co"
lcgit() { git -C "$LC/co" -c user.name=t -c user.email=t@example.com "$@"; }
printf 'a\n' > "$LC/co/a.txt"; lcgit add a.txt; lcgit commit -qm a
lcgit remote add origin "$LC/origin.git"; lcgit push -q origin feat-a
BASESHA=$(lcgit rev-parse HEAD)
lcgit checkout -qb feat-b; printf 'b\n' > "$LC/co/b.txt"; lcgit add b.txt; lcgit commit -qm b
LCHEAD=$(lcgit rev-parse HEAD)
lcpull() { printf '%s' '{"number":12,"state":"open","head":{"sha":"'"$1"'","ref":"feat-b"},"base":{"ref":"feat-a"}}' > "$LC/fix/GET_repos_acme_thing_pulls_12.json"; }
lcpull "$LCHEAD"
printf '%s' '{"id":1}' > "$LC/fix/POST_repos_acme_thing_statuses_$LCHEAD.json"
lcproject() { printf '%s' "$1" > "$LC/cfg/light-ci/acme-thing.json"; }
# The environment of every run of this section: its logs, which light CI keeps, and its trees stay under $LC.
mkdir -p "$LC/tmp"
LCENV=(env -u CLAUDE_CODE_SESSION_ID GH_FIXTURES="$LC/fix" GH_TOKEN=x CLAUDE_CONFIG_DIR="$LC/cfg" TMPDIR="$LC/tmp")
lc() { (cd "$LC/co" && "${LCENV[@]}" python3 "$LIGHT" "$@"); }
lcrun() { lc run --pr 12 --repo acme/thing --session s-1; }
# The newest tests record of the head: its result, producer and detail.
lcrecord() { python3 -c 'import glob,json,sys; f=sorted(glob.glob(sys.argv[1] + "/tests.*.json")); d=json.load(open(f[-1])) if f else {}; print(d.get("result"), d.get("producer"), d.get("detail"))' "$LC/cfg/pr-records/acme/thing/$LCHEAD"; }
lccount() { ls "$LC/cfg/pr-records/acme/thing/$LCHEAD" 2>/dev/null | grep -c '^tests\.' ; }

check "light_ci run with no project file exits 1 and names the file" "1|$LC/cfg/light-ci/acme-thing.json" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$?|$(grep -o "$LC/cfg/light-ci/acme-thing.json" "$LC/err")")"
lcproject '{"off": "non, pas pour ce projet", "at": "2026-11-14T18:30:00Z"}'
check "light_ci run where light CI is off exits 1 and quotes the refusal" "1 1" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'light CI is off for acme/thing (2026-11-14T18:30:00Z: non, pas pour ce projet)' "$LC/err")")"
lcproject '{"command": "npm test"}'
check "light_ci run refuses a command that is no list of words" "1 1" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'command is a non-empty list of words' "$LC/err")")"

lcproject '{"command": ["python3", "-c", "import sys; print(sys.argv[1:]); print(\"# tests 3\")", "a;b $HOME", "{base}"], "timeoutSeconds": 30}'
lcpull "$BASESHA"
check "light_ci run refuses a checkout off the pull request's head, and writes nothing" "1 1 0" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c "the checkout is at ${LCHEAD:0:7}, the head of acme/thing#12 is ${BASESHA:0:7}" "$LC/err") $(lccount)")"
lcpull "$LCHEAD"
printf 'dirty\n' >> "$LC/co/a.txt"
check "light_ci run refuses a checkout whose tracked files changed, and writes nothing" "1 1 0" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'tracked files have changes' "$LC/err") $(lccount)")"
lcgit checkout -q -- a.txt

out=$(lcrun 2>"$LC/err"); code=$?
check "light_ci run exits 0 once its record is written" "0" "$code"
check "light_ci run answers one line" "1" "$(printf '%s\n' "$out" | wc -l | tr -d ' ')"
check "light_ci run records a pass at the head, by light-ci, with the command, its time and its count" "pass light-ci 1" \
  "$(lcrecord | python3 -c 'import sys; r=sys.stdin.read().split(" ", 2); print(r[0], r[1], 1 if r[2].startswith("python3 -c") and " — exit 0 — " in r[2] and r[2].rstrip().endswith("— 3 tests") else r[2])')"
log=$(printf '%s' "$out" | sed -E 's/.*; output ([^;]+); record .*/\1/')
check "light_ci run passes each word as it is, no shell, and {base} as the merge base" "['a;b \$HOME', '$BASESHA']" \
  "$(head -1 "$log")"
rm -f "$log"
check "light_ci run takes the session it is given" "s-1" \
  "$(python3 -c 'import glob,json,sys; print(json.load(open(sorted(glob.glob(sys.argv[1] + "/tests.*.json"))[-1]))["session"])' "$LC/cfg/pr-records/acme/thing/$LCHEAD")"

sleep 1
lcproject '{"command": ["python3", "-c", "import sys; sys.exit(3)"]}'
lcrun >/dev/null 2>&1
check "light_ci run records a failure with the command's exit code" "fail light-ci python3 -c import sys; sys.exit(3) — exit 3" \
  "$(lcrecord | sed -E 's/ — [0-9]+s$//')"
sleep 1
lcproject '{"command": ["python3", "-c", "import time; time.sleep(5)"], "timeoutSeconds": 1}'
lcrun >/dev/null 2>&1
check "light_ci run records a run past its timeout as a failure" "1" "$(lcrecord | grep -c '^fail light-ci .* — timed out after 1s')"
# A timeout ends the command's children with it: the command starts a grandchild and waits; the grandchild must be gone.
printf 'import subprocess, sys, time\nopen(sys.argv[1], "w").write(str(subprocess.Popen(["sleep", "30"]).pid))\ntime.sleep(30)\n' > "$LC/spawn.py"
lcproject '{"command": ["python3", "'"$LC"'/spawn.py", "'"$LC"'/grandchild.pid"], "timeoutSeconds": 1}'
sleep 1
lcrun >/dev/null 2>&1
grandchild=$(cat "$LC/grandchild.pid")
for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$grandchild" 2>/dev/null || break; sleep 0.3; done
alive=$(kill -0 "$grandchild" 2>/dev/null && echo alive || echo gone)
kill "$grandchild" 2>/dev/null
check "light_ci run's timeout ends the command's grandchild too, and records the failure" "gone 1" "$alive $(lcrecord | grep -c '^fail light-ci .* — timed out after 1s')"
# `waits`: the start of the line the command prints when its place is taken. The command starts a grandchild, prints
# the line it is given, then sleeps the seconds it is given.
printf 'import subprocess, sys, time\nopen(sys.argv[1], "w").write(str(subprocess.Popen(["sleep", "30"], stdout=subprocess.DEVNULL).pid))\nprint(sys.argv[2], flush=True)\ntime.sleep(float(sys.argv[3]))\n' > "$LC/waiting.py"
lcwaiting() { # <waits key or empty> <printed line> <seconds slept>
  lcproject '{'"$1"'"command": ["python3", "'"$LC"'/waiting.py", "'"$LC"'/waiting.pid", "'"$2"'", "'"$3"'"], "timeoutSeconds": 30}'
}
lcreap() { # gone or alive: the grandchild of the last waiting command, ended here when it is still there
  local pid; pid=$(cat "$LC/waiting.pid")
  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || { echo gone; return; }; sleep 0.3; done
  echo alive; kill "$pid" 2>/dev/null
}
n=$(lccount)
lcwaiting '' 'Waiting for a slot: taken.' 5
check "light_ci run without waits keeps the budget's answer on a command that prints a waiting line" "1 1 0 $n" \
  "$(lc run --pr 12 --repo acme/thing --budget 2 >/dev/null 2>"$LC/err"; echo "$? $(grep -c "the tests stopped at the tool's budget of 2s, nothing recorded: a light CI runs within it" "$LC/err") $(grep -c 'place taken' "$LC/err") $(lccount)")"
lcreap >/dev/null
lcwaiting '"waits": "Waiting for a slot", ' 'Waiting for a slot: taken.' 30
started=$SECONDS
answer=$(lc run --pr 12 --repo acme/thing --budget 20 >/dev/null 2>"$LC/err"; echo "$? $(grep -cE 'place taken, seen at [0-9]{2}:[0-9]{2} [^:]+: « Waiting for a slot: taken\. », nothing recorded: run it again later; output ' "$LC/err") $(lccount)")
check "light_ci run ends at the waits line, long before the budget, records nothing and leaves no process" "1 1 $n soon gone" \
  "$answer $([ $((SECONDS - started)) -lt 15 ] && echo soon || echo late) $(lcreap)"
sleep 1
lcwaiting '"waits": "Waiting for a slot", ' 'note: Waiting for a slot: taken.' 2
check "light_ci run does not end on the waits text inside a line, and records the run" "0 pass light-ci" \
  "$(lcrun >/dev/null 2>&1; echo "$? $(lcrecord | cut -d' ' -f1,2)")"
lcreap >/dev/null
n=$(lccount)
lcproject '{"command": ["python3", "-c", "import time; time.sleep(5)"], "timeoutSeconds": 30}'
check "light_ci run cut by its budget writes nothing and names no background route" "1 1 0 $n" \
  "$(lc run --pr 12 --repo acme/thing --budget 1 >/dev/null 2>"$LC/err"; echo "$? $(grep -c "stopped at the tool's budget of 1s, nothing recorded: a light CI runs within it" "$LC/err") $(grep -c 'background' "$LC/err") $(lccount)")"
lcproject '{"command": ["python3", "-c", "print(1)"], "prepare": ["python3", "-c", "import sys; sys.exit(1)"]}'
check "light_ci run writes nothing when prepare fails" "1 1 $n" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'prepare python3 -c import sys; sys.exit(1) exited 1, no tests run, nothing recorded' "$LC/err") $(lccount)")"

# prepare then command, each with {base} replaced by the merge base; the command's record is the run's.
printf 'import sys\nprint(sys.argv[1], sys.argv[3], file=open(sys.argv[2], "a"))\n' > "$LC/step.py"
rm -f "$LC/order.txt"
lcproject '{"prepare": ["python3", "'"$LC"'/step.py", "prepare", "'"$LC"'/order.txt", "{base}"], "command": ["python3", "'"$LC"'/step.py", "command", "'"$LC"'/order.txt", "{base}"]}'
sleep 1
lcrun >/dev/null 2>&1; code=$?
check "light_ci run runs prepare then the command, {base} replaced by the merge base in both" "0 prepare ${BASESHA}⏎command ${BASESHA}⏎" \
  "$code $(joinlines < "$LC/order.txt")"
check "light_ci run records the command of a run that had a prepare, by light-ci, as a pass" "pass light-ci 1" \
  "$(lcrecord | python3 -c 'import sys; r=sys.stdin.read().split(" ", 2); print(r[0], r[1], 1 if r[2].startswith("python3 ") and "step.py command " in r[2] else r[2])')"
n=$(lccount)

# The guards of a run: a pull request no longer open, a head that moves while the tests run, a record that cannot be written.
lcproject '{"command": ["python3", "-c", "print(1)"]}'
lcpull_as() { printf '%s' '{"number":12,"state":"'"$1"'","merged_at":'"$2"',"head":{"sha":"'"$LCHEAD"'","ref":"feat-b"},"base":{"ref":"feat-a"}}' > "$LC/fix/GET_repos_acme_thing_pulls_12.json"; }
lcpull_as closed null
check "light_ci run refuses a closed pull request, and writes nothing" "1 1 $n" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'acme/thing#12 is closed' "$LC/err") $(lccount)")"
lcpull_as closed '"2026-11-14T10:00:00Z"'
check "light_ci run refuses a merged pull request, and writes nothing" "1 1 $n" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'acme/thing#12 is merged' "$LC/err") $(lccount)")"
lcpull "$LCHEAD"
lcproject '{"command": ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "moved"]}'
check "light_ci run writes nothing when the checkout moved off the head while the tests ran" "1 1 $n" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c "the checkout moved off ${LCHEAD:0:7} while the tests ran: nothing recorded" "$LC/err") $(lccount)")"
lcgit reset -q --hard "$LCHEAD"
lcproject '{"command": ["python3", "-c", "print(1)"]}'
mv "$LC/cfg/pr-records" "$LC/cfg/pr-records.kept"; : > "$LC/cfg/pr-records"
check "light_ci run exits 1 and says so when its record cannot be written" "1 1" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'error: cannot write the tests record' "$LC/err")")"
check "light_ci run whose record cannot be written once its status is posted says so, with the run's outcome" "1" \
  "$(grep -c "cannot write the tests record (its status is on the forge): .* (tests pass at ${LCHEAD:0:7}: .*; output " "$LC/err")"
rm "$LC/cfg/pr-records"; mv "$LC/cfg/pr-records.kept" "$LC/cfg/pr-records"
# The record's status reaches the forge before its file: a post refused writes nothing; one taken finds no file yet.
n=$(lccount)
printf '%s' '{"__status": 403, "message": "Resource not accessible by integration"}' > "$LC/fix/POST_repos_acme_thing_statuses_$LCHEAD.json"
sleep 1
check "light_ci run whose status the forge refuses writes nothing and names the HTTP status" "1 1 $n" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'cannot post the tests record to the forge, nothing recorded: HTTP 403: Resource not accessible by integration' "$LC/err") $(lccount)")"
check "light_ci run whose status the forge refuses keeps the run's outcome in its line" "1" \
  "$(grep -c "nothing recorded: HTTP 403: Resource not accessible by integration (tests pass at ${LCHEAD:0:7}: .*; output " "$LC/err")"
# A 2xx that is no created status is refused the same way, and a post GitHub does not answer in time too: each
# writes nothing and keeps the run's outcome.
rm -f "$LC/fix/POST_repos_acme_thing_statuses_$LCHEAD.json"
check "light_ci run whose status answer is no created status writes nothing, and keeps the run's outcome" "1 1 1 $n" \
  "$(lcrun >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'cannot post the tests record to the forge, nothing recorded: GitHub answered no created status for readiness/tests' "$LC/err") $(grep -c "(tests pass at ${LCHEAD:0:7}: .*; output " "$LC/err") $(lccount)")"
check "light_ci run whose status post gets no answer in time writes nothing, and keeps the run's outcome" "1 1 1 $n" \
  "$(cd "$LC/co" && "${LCENV[@]}" python3 -c '
import os, socket, sys
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
import light_ci
from ghlib import http
real = http._call
def call(method, path, *rest, **kw):
    if method != "POST" or "/statuses/" not in path:
        return real(method, path, *rest, **kw)
    def hang(req, **opts):
        raise socket.timeout("timed out")
    with patch.dict("os.environ", {"GH_FIXTURES": ""}), patch("urllib.request.urlopen", hang):
        return real(method, path, *rest, **kw)
http._call = call
sys.exit(light_ci.main(["run", "--pr", "12", "--repo", "acme/thing", "--session", "s-1"]))' "$ROOT/engine" >/dev/null 2>"$LC/err"; echo "$? $(grep -c 'cannot post the tests record to the forge, nothing recorded: GitHub gave no answer within 20 s' "$LC/err") $(grep -c "(tests pass at ${LCHEAD:0:7}: .*; output " "$LC/err") $(lccount)")"
printf '%s' '{"id":1}' > "$LC/fix/POST_repos_acme_thing_statuses_$LCHEAD.json"
check "light_ci run posts the tests record's status before its file exists, then writes it" "0 False True readiness/tests success" \
  "$(cd "$LC/co" && "${LCENV[@]}" python3 -c '
import os, sys
sys.path.insert(0, sys.argv[1])
import light_ci
seen = []
real = light_ci.forge.post
def post(owner, name, sha, what, state, description):
    stamp = description.split(" ")[1].replace("-", "").replace(":", "")
    path = os.path.join(sys.argv[2], "tests.%s.light-ci.json" % stamp)
    seen.extend([path, os.path.exists(path), "readiness/" + what, state])
    return real(owner, name, sha, what, state, description)
light_ci.forge.post = post
code = light_ci.main(["run", "--pr", "12", "--repo", "acme/thing", "--session", "s-1"])
print(code, seen[1], os.path.exists(seen[0]), seen[2], seen[3])' "$ROOT/engine" "$LC/cfg/pr-records/acme/thing/$LCHEAD" 2>&1 | tail -1)"
check_status "light_ci run refuses a pull request number of 0 with exit 2" 2 lc run --pr 0 --repo acme/thing
check "light_ci.py imports nothing outside the standard library and the engine" "" \
  "$(grep -E '^(import|from) ' "$LIGHT" | grep -vE '^(import|from) (argparse|json|os|re|signal|subprocess|sys|tempfile|time|record|ghlib)( |$)')"

# The run covers the head's files only. A file the checkout hides from git status (here through .git/info/exclude,
# as workspace.sh copies a source's untracked tests) is not run: the command fails when it sees one.
mkdir -p "$LC/co/tests"; printf 'foreign\n' > "$LC/co/tests/foreign.test"; printf 'tests/\n' >> "$LC/co/.git/info/exclude"
lcproject '{"command": ["python3", "-c", "import os, sys; sys.exit(1 if os.path.exists(\"tests/foreign.test\") or os.environ.get(\"PWD\") != os.getcwd() else 0)"]}'
sleep 1
out=$(lcrun 2>"$LC/err"); log=$(printf '%s' "$out" | sed -E 's/.*; output ([^;]+); record .*/\1/')
tree=$(sed -n 's/^light-ci: ran in \(.*\), a detached worktree of '"$LCHEAD"', removed$/\1/p' "$log")
check "light_ci run covers the head's files only, in a worktree of its own that it names in the log and removes" "pass 1 gone 1" \
  "$(lcrecord | cut -d' ' -f1) $([ -n "$tree" ] && [ "$tree" != "$LC/co" ] && echo 1 || echo 0) $([ -n "$tree" ] && [ ! -e "$tree" ] && echo gone || echo kept) $(lcgit worktree list | wc -l | tr -d ' ')"
written=$(printf '%s' "$out" | sed -E 's/.*; record (.*)$/\1/')
check "light_ci run names its output beside its record, where whoever reads a failed record finds it" "$log" \
  "$(cat "${written%.json}.output" 2>/dev/null)"
rm -f "$log"; rm -rf "$LC/co/tests"

# A run told to end (the host's timeout, a session closing) takes its worktree and its command with it.
lcproject '{"command": ["python3", "'"$LC"'/spawn.py", "'"$LC"'/ended.pid"], "timeoutSeconds": 60}'
n=$(lccount)
(cd "$LC/co" && exec "${LCENV[@]}" python3 "$LIGHT" run --pr 12 --repo acme/thing) >/dev/null 2>&1 &
ended=$!
for _ in $(seq 100); do [ -s "$LC/ended.pid" ] && break; sleep 0.1; done
kill -TERM "$ended"; wait "$ended" 2>/dev/null
grandchild=$(cat "$LC/ended.pid")
for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$grandchild" 2>/dev/null || break; sleep 0.3; done
alive=$(kill -0 "$grandchild" 2>/dev/null && echo alive || echo gone)
kill "$grandchild" 2>/dev/null
check "light_ci run ended by SIGTERM removes its worktree, ends the command and records nothing" "gone 0 1 $n" \
  "$alive $(find "$LC/tmp" -maxdepth 1 -name 'light-ci-tree-*' | wc -l | tr -d ' ') $(lcgit worktree list | wc -l | tr -d ' ') $(lccount)"

# status: what the project file holds.
lcproject '{"command": ["npx", "jest"], "decided": {"at": "2026-11-14T18:30:00Z", "words": "A"}}'
check "light_ci status names a configured command and its decision" \
  "acme/thing: configured: npx jest (decided 2026-11-14T18:30:00Z); $LC/cfg/light-ci/acme-thing.json" "$(lc status --repo acme/thing)"
lcproject '{"off": "non", "at": "2026-11-14T18:30:00Z"}'
check "light_ci status names the refusal and its date" "acme/thing: off: non, 2026-11-14T18:30:00Z; $LC/cfg/light-ci/acme-thing.json" "$(lc status --repo acme/thing)"
rm "$LC/cfg/light-ci/acme-thing.json"
check "light_ci status says a repository with no file has none, and proposes nothing" \
  "acme/thing: none: its stacked pull requests are ready on their review; $LC/cfg/light-ci/acme-thing.json" "$(lc status --repo acme/thing)"
lcproject '{"command": "npx jest"}'
check "light_ci status names a file it cannot read as invalid" "1" "$(lc status --repo acme/thing | grep -c '^acme/thing: invalid (command is a non-empty list of words')"
rm -rf "$LC"


echo "== reads answer what the caller needs =="

# Every read with a compact default answers its few lines; --json (or --format raw) answers the
# full object, which stays what a program parses. Each case below falls when the default is the
# object again.
F9="$WORK/fix9"; mkdir -p "$F9"
gh9() { env GH_FIXTURES="$F9" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
fix9() { printf '%s' "$2" > "$F9/$1.json"; }
H9=0123456789abcdef0123456789abcdef01234567
PULL9='{"number":7,"title":"Fix the thing\nbody","state":"open","draft":true,"merged_at":null,"head":{"ref":"feat","sha":"'$H9'"},"base":{"ref":"main","repo":{"full_name":"acme/thing"}},"labels":[{"name":"Not Ready"},{"name":"bug"}],"user":{"login":"me"},"html_url":"https://github.com/acme/thing/pull/7","_links":{"self":{"href":"x"}}}'
fix9 GET_repos_acme_thing_pulls_7 "$PULL9"
fix9 "GET_repos_acme_thing_pulls__state=open&per_page=100" "[$PULL9]"
fix9 "GET_repos_acme_thing_pulls__head=acme:feat" "[$PULL9]"
check "pr-get answers a count and one line per pull request" \
  "1 pull request|acme/thing#7: Fix the thing [open, draft] feat -> main | labels: Not Ready, bug | me" \
  "$(gh9 pr-get --pr 7 | paste -sd'|' -)"
check "pr-get --json answers the full list" "7 main" \
  "$(gh9 pr-get --pr 7 --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d[0]["number"], d[0]["base"]["ref"])')"
check "pr-list answers a count and one line per open pull request" \
  "1 pull request|acme/thing#7: Fix the thing [open, draft] feat -> main | labels: Not Ready, bug | me" \
  "$(gh9 pr-list | paste -sd'|' -)"
check "pr-list --json answers the full list" "7 feat" \
  "$(gh9 pr-list --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d[0]["number"], d[0]["head"]["ref"])')"
check "pr-list --format raw answers the full list too" "7" \
  "$(gh9 pr-list --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["number"])')"
check "pr-get still answers its number under a format" "7" "$(gh9 pr-get --branch feat --format pr-number)"

ASKED9="${PULL9%\}},\"requested_reviewers\":[{\"login\":\"ana\"}],\"requested_teams\":[{\"slug\":\"core\"}]}"
fix9 POST_repos_acme_thing_pulls_7_requested_reviewers "$ASKED9"
fix9 DELETE_repos_acme_thing_pulls_7_requested_reviewers "$PULL9"
check "reviewer-add answers one line: who is requested now" \
  "acme/thing#7: reviewers requested: ana, team/core" "$(gh9 reviewer-add 7 ana)"
check "reviewer-remove answers one line too" "acme/thing#7: reviewers requested: none" "$(gh9 reviewer-remove 7 ana)"
check "reviewer-add --json answers the full pull request" "7 main ana" \
  "$(gh9 reviewer-add 7 ana --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["number"], d["base"]["ref"], d["requested_reviewers"][0]["login"])')"

fix9 "GET_repos_acme_thing_commits_${H9}_status" '{"statuses":[{"context":"ci/legacy","state":"failure"}]}'
fix9 "GET_repos_acme_thing_commits_${H9}_check-runs__per_page=100" '{"check_runs":[{"name":"lint","status":"completed","conclusion":"failure","app":{"id":1,"name":"a","owner":{"login":"o"}}},{"name":"test","status":"completed","conclusion":"success","app":{"id":1,"name":"a","owner":{"login":"o"}}},{"name":"build","status":"in_progress","conclusion":null}]}'
check "pr-checks answers the verdict, the counts and the failed names" \
  "checks: FAILURE (4 total, 1 running, 2 failed, 0 skipped)|failed: lint, ci/legacy" \
  "$(gh9 pr-checks 7 | paste -sd'|' -)"
check "pr-checks --json answers the statuses and the check runs" "1 3" \
  "$(gh9 pr-checks 7 --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d["statuses"]["statuses"]), len(d["check_runs"]))')"

fix9 "GET_repos_acme_thing_pulls_7_files__per_page=100" '[{"filename":"a.py","status":"modified","additions":3,"deletions":1,"patch":"@@ -1 +1 @@\n-x\n+y"},{"filename":"b.py","previous_filename":"c.py","status":"renamed","additions":0,"deletions":0}]'
check "pr-files answers the totals and one line per file, no patch" \
  "2 files, +3 -1|modified a.py +3 -1|renamed c.py -> b.py +0 -0" \
  "$(gh9 pr-files 7 | paste -sd'|' -)"
check "pr-files --json keeps the patches" "@@ -1 +1 @@" \
  "$(gh9 pr-files 7 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["patch"].splitlines()[0])')"

fix9 "GET_repos_acme_thing_pulls_7_commits__per_page=100" '[{"sha":"abcdef0123456789","author":{"login":"me"},"commit":{"message":"fix: the thing\n\nlong body","author":{"name":"Me"}}},{"sha":"1234567890abcdef","author":null,"commit":{"message":"chore: more","author":{"name":"Someone"}}}]'
check "pr-commits answers the count and sha, author and subject" \
  "2 commits|abcdef0 | me | fix: the thing|1234567 | Someone | chore: more" \
  "$(gh9 pr-commits 7 | paste -sd'|' -)"
check "pr-commits --json keeps the message body" "fix: the thing  long body" \
  "$(gh9 pr-commits 7 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["commit"]["message"].replace("\n", " ").strip())')"

fix9 "GET_repos_acme_thing_pulls_7_comments__per_page=100" '[{"id":11,"pull_request_url":"https://api.github.com/repos/acme/thing/pulls/7","path":"src/a.py","line":12,"user":{"login":"rev"},"body":"Rename this.\nSecond line.","diff_hunk":"@@ big @@"},{"id":12,"pull_request_url":"https://api.github.com/repos/acme/thing/pulls/7","path":"src/b.py","line":null,"original_line":3,"user":{"login":"rev"},"body":"a | b"}]'
check "pr-comments answers the count and one line per comment, no hunk" \
  "2 review comments|11 | acme/thing#7 | src/a.py:12 | rev | Rename this.|12 | acme/thing#7 | src/b.py:3 | rev | a / b" \
  "$(gh9 pr-comments 7 | paste -sd'|' -)"
check "pr-comments --json keeps the diff hunk" "@@ big @@" \
  "$(gh9 pr-comments 7 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["diff_hunk"])')"

fix9 "GET_repos_acme_thing_pulls_7_reviews__per_page=100" '[{"id":21,"state":"APPROVED","user":{"login":"rev"},"body":"Looks good.\nShip it.","_links":{}}]'
check "pr-reviews answers the count and id, state, author and first line" \
  "1 review|21 | APPROVED | rev | Looks good." \
  "$(gh9 pr-reviews 7 | paste -sd'|' -)"
check "pr-reviews --json keeps the whole body" "Looks good.⏎Ship it." \
  "$(gh9 pr-reviews 7 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["body"].replace("\n", "⏎"))')"

fix9 "GET_repos_acme_thing_issues_7_comments__per_page=100" '[{"id":31,"user":{"login":"rev"},"body":"First line\nsecond","reactions":{"total_count":0}}]'
check "pr-issue-comments answers a table, no object" "| id | author | first line |^|---|---|---|^| 31 | rev | First line |" \
  "$(gh9 pr-issue-comments 7 | paste -sd'^' -)"
check "pr-issue-comments --json keeps the whole comment" "second" \
  "$(gh9 pr-issue-comments 7 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["body"].splitlines()[1])')"

fix9 graphql '{"repository":{"pullRequest":{"reviewThreads":{"nodes":[{"id":"PRRT_1","isResolved":false,"path":"a.py","line":4,"comments":{"nodes":[{"id":"c","body":"x","authorAssociation":"MEMBER","author":{"login":"rev"}}]}},{"id":"PRRT_2","isResolved":true,"path":"b.py","line":1,"comments":{"nodes":[]}}]}}}}'
check "pr-threads answers the open threads as a table" \
  "| thread | file | line | author | association |^|---|---|---|---|---|^| PRRT_1 | a.py | 4 | rev | MEMBER |" \
  "$(gh9 pr-threads 7 | paste -sd'^' -)"
check "pr-threads --json keeps the resolved thread and the comments" "2 PRRT_2" \
  "$(gh9 pr-threads 7 --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d), d[1]["id"])')"
check "pr-threads asks each comment's author association and --json keeps it" "authorAssociation MEMBER" \
  "$(grep -o 'authorAssociation' "$GHDIR/ghlib/comments.py" | head -1) $(gh9 pr-threads 7 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["comments"]["nodes"][0]["authorAssociation"])')"

ISSUE9='{"number":3,"title":"An issue","state":"open","user":{"login":"me"},"labels":[{"name":"bug"}],"repository_url":"https://api.github.com/repos/acme/thing","html_url":"https://github.com/acme/thing/issues/3","body":"The body.\nMore.","reactions":{"total_count":0}}'
fix9 GET_repos_acme_thing_issues_3 "$ISSUE9"
fix9 "GET_repos_acme_thing_issues__state=open&per_page=100" "[$ISSUE9]"
fix9 "GET_search_issues__q=repo%3Aacme%2Fthing%20bug" '{"total_count":40,"items":['"$ISSUE9"']}'
check "issue-view answers the header, the body and the link" \
  "acme/thing#3: An issue [open] me | labels: bug^^The body.^More.^https://github.com/acme/thing/issues/3" \
  "$(gh9 issue-view 3 | paste -sd'^' -)"
check "issue-view --json answers the full issue" "3 0" \
  "$(gh9 issue-view 3 --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["number"], d["reactions"]["total_count"])')"
check "issue-list answers a count and one line per issue" \
  "1 issue|acme/thing#3: An issue [open] me | labels: bug" \
  "$(gh9 issue-list | paste -sd'|' -)"
check "issue-search answers how many of how many, then one line per issue" \
  "1 issue of 40|acme/thing#3: An issue [open] me | labels: bug" \
  "$(gh9 issue-search bug | paste -sd'|' -)"
check "issue-search --json answers the search object" "40" \
  "$(gh9 issue-search bug --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["total_count"])')"

fix9 "GET_repos_acme_thing_pulls_comments__sort=created&direction=desc&per_page=100" '[{"id":41,"pull_request_url":"https://api.github.com/repos/acme/thing/pulls/9","path":"x.py","line":2,"user":{"login":"me"},"body":"Please rename.","diff_hunk":"@@"},{"id":42,"pull_request_url":"https://api.github.com/repos/acme/thing/pulls/9","path":"y.py","line":5,"user":{"login":"other"},"body":"No."}]'
check "repo-review-comments answers the count and one line per comment" \
  "1 review comment|41 | acme/thing#9 | x.py:2 | me | Please rename." \
  "$(gh9 repo-review-comments --author me | paste -sd'|' -)"

# The default keeps a read well under the object it replaces.
check "a compact default is under a tenth of its object" "yes" \
  "$(a=$(gh9 pr-list | wc -c); b=$(gh9 pr-list --json | wc -c); [ $((a * 4)) -lt "$b" ] && echo yes || echo "$a of $b")"

echo "== pr-panel: the pane's rows in one GraphQL query =="

FP="$WORK/fixpanel"; mkdir -p "$FP"
ghp() { env GH_FIXTURES="$FP" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
python3 - "$FP/graphql.json" <<'PY'
import json, sys

def pull(number, title, rollup, comments=0, threads=(), draft=False):
    return {
        "number": number, "title": title, "url": "https://github.com/acme/thing/pull/%d" % number, "isDraft": draft,
        "comments": {"totalCount": comments},
        "reviewThreads": {"nodes": [{"comments": {"totalCount": n}} for n in threads]},
        "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]},
    }

def rollup(state, *contexts):
    return {"state": state, "contexts": {"nodes": list(contexts)}}

run = lambda name, status, conclusion: {"__typename": "CheckRun", "name": name, "status": status, "conclusion": conclusion}
status = lambda context, state: {"__typename": "StatusContext", "context": context, "state": state}
nodes = [
    pull(5, "red", rollup("FAILURE", run("lint", "COMPLETED", "FAILURE"), run("test", "COMPLETED", "SUCCESS"), run("old", "COMPLETED", "CANCELLED"), run("docs", "COMPLETED", "SKIPPED"), status("ci/legacy", "ERROR")), comments=2, threads=(1, 3)),
    pull(4, "running", rollup("PENDING", run("build", "IN_PROGRESS", None)), draft=True),
    pull(3, "expected", rollup("EXPECTED")),
    pull(2, "green", rollup("SUCCESS", run("test", "COMPLETED", "NEUTRAL"))),
    pull(1, "nothing yet", None),
    pull(0, "skipped", rollup("SUCCESS", run("test", "COMPLETED", "SUCCESS"), run("docs", "COMPLETED", "SKIPPED"))),
    pull(-1, "draft neutral", rollup("SUCCESS", run("test", "COMPLETED", "NEUTRAL")), draft=True),
    pull(-2, "unknown state", rollup("SOMETHING_NEW")),
    dict(pull(-3, "no commit", None), commits={"nodes": []}),
]
json.dump({"repository": {"pullRequests": {"nodes": nodes}}}, open(sys.argv[1], "w"))
PY
rows=$(ghp pr-panel)
check "pr-panel answers one row a pull request, newest first, with its CI and comments" \
  "5 red FAILURE 6 False|4 running PENDING 0 True|3 expected PENDING 0 False|2 green SUCCESS 0 False|1 nothing yet PENDING 0 False|0 skipped PENDING 0 False|-1 draft neutral PENDING 0 True|-2 unknown state ? 0 False|-3 no commit PENDING 0 False" \
  "$(printf '%s' "$rows" | python3 -c '
import json, sys
print("|".join("%d %s %s %s %s" % (r["number"], r["title"], r["ci"], r["comments"], r["draft"]) for r in json.load(sys.stdin)))')"
check "pr-panel names the checks that failed: a failed or cancelled run and an errored status, not a skipped one" \
  "lint,old,ci/legacy" \
  "$(printf '%s' "$rows" | python3 -c 'import json,sys; print(",".join(json.load(sys.stdin)[0]["failed"]))')"
check "pr-panel counts the comments on the pull request and on its diff" "6" \
  "$(printf '%s' "$rows" | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["comments"])')"
check "pr-panel is one request, a GraphQL one, whatever the number of pull requests" "1 /graphql" \
  "$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]
print(len(rows), rows[0]["path"])' "$FP/sent.jsonl")"

# The pane's CI cell leaves out the readiness/ copies: a failed record with green CI reads green, and is named as no failed check.
FPR="$WORK/fixpanelready"; mkdir -p "$FPR"
python3 - "$FPR/graphql.json" <<'PY'
import json, sys
def pull(number, state, *contexts):
    rollup = {"state": state, "contexts": {"nodes": list(contexts)}}
    return {"number": number, "title": str(number), "url": "", "isDraft": False, "comments": {"totalCount": 0},
            "reviewThreads": {"nodes": []}, "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]}}
status = lambda context, state: {"__typename": "StatusContext", "context": context, "state": state}
run = lambda name, status, conclusion: {"__typename": "CheckRun", "name": name, "status": status, "conclusion": conclusion}
nodes = [
    pull(9, "FAILURE", status("readiness/review", "FAILURE"), run("test", "COMPLETED", "SUCCESS")),
    pull(8, "FAILURE", status("readiness/review", "FAILURE"), status("ci/legacy", "ERROR")),
    pull(7, "FAILURE", status("readiness/review", "FAILURE")),
]
# A head whose contexts run past the page (hasNextPage): GitHub's state is kept, although the page holds only a green record,
# so a real failure past the page is shown, never recomputed away.
truncated = pull(6, "FAILURE", status("readiness/review", "SUCCESS"))
truncated["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]["pageInfo"] = {"hasNextPage": True}
nodes.append(truncated)
json.dump({"repository": {"pullRequests": {"nodes": nodes}}}, open(sys.argv[1], "w"))
PY
check "pr-panel reads the CI cell without the readiness/ statuses: a failed record with green CI is SUCCESS, nothing else is no CI yet, and a truncated page keeps GitHub's state" \
  "9 SUCCESS []|8 FAILURE [ci/legacy]|7 PENDING []|6 FAILURE []" \
  "$(env GH_FIXTURES="$FPR" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel | python3 -c '
import json, sys
print("|".join("%d %s [%s]" % (r["number"], r["ci"], ",".join(r["failed"])) for r in json.load(sys.stdin)))')"

FR="$WORK/fixreconcile"; mkdir -p "$FR"
python3 - "$FR/graphql.json" <<'PY'
import json, sys
def pull(number, head, base, labels, rollup, draft=False):
    return {"number": number, "isDraft": draft, "headRefOid": head, "baseRefName": base, "labels": {"nodes": [{"name": n} for n in labels]},
            "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]}}
nodes = [pull(9, "A" * 40, "develop", ["Ready"], {"state": "SUCCESS"}), pull(8, "b" * 40, "main", [], None, draft=True)]
nodes[0].update({"mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN"})
nodes[1].update({"mergeable": "CONFLICTING", "mergeStateStatus": "DIRTY"})
json.dump({"rateLimit": {"remaining": 4321, "resetAt": "2026-11-19T11:00:00Z", "cost": 1}, "repository": {"pullRequests": {"nodes": nodes}}}, open(sys.argv[1], "w"))
PY
check "pr-panel --reconcile answers each open pull request's head, base, labels and rollup, and the quota left, in one GraphQL request" \
  "9 aaaaaaa develop Ready SUCCESS False|8 bbbbbbb main  None True|4321 1|1 /graphql" \
  "$(env GH_FIXTURES="$FR" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel --reconcile | python3 -c '
import json, sys
a = json.load(sys.stdin)
rows = [json.loads(l) for l in open(sys.argv[1])]
print("|".join("%d %s %s %s %s %s" % (r["number"], r["head"][:7], r["base"], ",".join(r["labels"]), r["rollup"], r["draft"]) for r in a["rows"])
      + "|%d %d|%d %s" % (a["rate"]["remaining"], a["rate"]["cost"], len(rows), rows[0]["path"]))' "$FR/sent.jsonl")"

check "pr-panel --reconcile asks each pull request's mergeability and merge state, and answers them" \
  "9 MERGEABLE CLEAN|8 CONFLICTING DIRTY|True" \
  "$(env GH_FIXTURES="$FR" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel --reconcile | python3 -c '
import json, sys
a = json.load(sys.stdin)
last = json.loads(open(sys.argv[1]).read().splitlines()[-1])
print("|".join("%d %s %s" % (r["number"], r["mergeable"], r["mergeState"]) for r in a["rows"]) + "|" + str("mergeStateStatus" in last["query"]))' "$FR/sent.jsonl")"

# The rollup the reconciler watches leaves out the readiness/ copies: a failed record never reads as a failed or finished CI.
FC="$WORK/fixreconcileci"; mkdir -p "$FC"
python3 - "$FC/graphql.json" <<'PY'
import json, sys
def status(context, state):
    return {"__typename": "StatusContext", "context": context, "state": state}
def run(status, conclusion=None):
    return {"__typename": "CheckRun", "status": status, "conclusion": conclusion}
def pull(number, state, contexts):
    rollup = {"state": state, "contexts": {"nodes": contexts}}
    return {"number": number, "isDraft": False, "headRefOid": str(number) * 40, "baseRefName": "main", "labels": {"nodes": []},
            "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]}}
review_failed = status("readiness/review", "FAILURE")
nodes = [pull(9, "FAILURE", [review_failed, run("IN_PROGRESS")]),
         pull(8, "FAILURE", [review_failed, run("COMPLETED", "SUCCESS")]),
         pull(7, "FAILURE", [review_failed, status("ci/legacy", "ERROR"), run("IN_PROGRESS")]),
         pull(6, "SUCCESS", [status("readiness/plan", "SUCCESS")]),
         pull(5, "PENDING", [run("QUEUED")])]
json.dump({"rateLimit": {"remaining": 4321, "resetAt": "2026-11-19T11:00:00Z", "cost": 1}, "viewer": {"login": "operator"},
           "repository": {"pullRequests": {"nodes": nodes}}}, open(sys.argv[1], "w"))
PY
check "pr-panel --reconcile reads the CI rollup without the readiness/ statuses: a failed record with CI running is PENDING" \
  "9 PENDING|8 SUCCESS|7 FAILURE|6 None|5 PENDING|True" \
  "$(env GH_FIXTURES="$FC" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel --reconcile | python3 -c '
import json, sys
a = json.load(sys.stdin)
query = json.loads(open(sys.argv[1]).read().splitlines()[-1])["query"]
print("|".join("%d %s" % (r["number"], r["rollup"]) for r in a["rows"]) + "|" + str("... on CheckRun { status conclusion }" in query))' "$FC/sent.jsonl")"

# The listing reads the readiness/ statuses at each head, with their creator, and the account that reads: the reconciler
# copies between the machine and the forge only what that account posted.
FS="$WORK/fixforgelist"; mkdir -p "$FS"
python3 - "$FS/graphql.json" <<'PY'
import json, sys
def status(context, state, description, login):
    return {"context": context, "state": state, "description": description, "creator": {"login": login}}
contexts = [status("ci/legacy", "SUCCESS", "build", "ci-bot"), status("readiness/review", "FAILURE", "v1 2026-11-19T10:00:00Z fail orchestrator", "operator")]
nodes = [{"number": 9, "isDraft": False, "headRefOid": "a" * 40, "baseRefName": "main", "labels": {"nodes": []},
          "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE"}, "status": {"contexts": contexts}}}]}},
         {"number": 8, "isDraft": False, "headRefOid": "b" * 40, "baseRefName": "main", "labels": {"nodes": []}, "author": {"login": "colleague"},
          "commits": {"nodes": [{"commit": {"statusCheckRollup": None, "status": None}}]}}]
json.dump({"rateLimit": {"remaining": 4321, "resetAt": "2026-11-19T11:00:00Z", "cost": 1}, "viewer": {"login": "operator"},
           "repository": {"pullRequests": {"nodes": nodes}}}, open(sys.argv[1], "w"))
PY
check "pr-panel --reconcile answers the readiness/ statuses of each head, lowercased, with their creator, and the account that reads" \
  'operator|9 [["readiness/review", "failure", "v1 2026-11-19T10:00:00Z fail orchestrator", "operator"]]|8 []' \
  "$(env GH_FIXTURES="$FS" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel --reconcile | python3 -c '
import json, sys
a = json.load(sys.stdin)
print("|".join([a["viewer"]] + ["%d %s" % (r["number"], json.dumps([[s["context"], s["state"], s["description"], s["creator"]] for s in r["statuses"]])) for r in a["rows"]]))')"
check "pr-panel --reconcile asks and answers each pull request's author, empty when GitHub names none" ":colleague|True" \
  "$(env GH_FIXTURES="$FS" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel --reconcile | python3 -c '
import json, sys
a = json.load(sys.stdin)
query = json.loads(open(sys.argv[1]).read().splitlines()[-1])["query"]
print(":".join(r["author"] for r in a["rows"]) + "|" + str("author { login }" in query))' "$FS/sent.jsonl")"

# The listing says whether the forge holds the repository archived (read-only), in the same request: the reconciler
# reads and posts nothing there.
FA="$WORK/fixreconcilearchived"; mkdir -p "$FA"
python3 - "$FA/graphql.json" <<'PY'
import json, sys
json.dump({"rateLimit": {"remaining": 4321, "resetAt": "2026-11-19T11:00:00Z", "cost": 1}, "viewer": {"login": "operator"},
           "repository": {"isArchived": True, "pullRequests": {"nodes": []}}}, open(sys.argv[1], "w"))
PY
check "pr-panel --reconcile asks whether the repository is archived, in its one request, and answers it" \
  "True|True|1" \
  "$(env GH_FIXTURES="$FA" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel --reconcile | python3 -c '
import json, sys
a = json.load(sys.stdin)
sent = [json.loads(l) for l in open(sys.argv[1])]
print("|".join([str(a["archived"]), str("isArchived" in sent[-1]["query"]), str(len(sent))]))' "$FA/sent.jsonl")"
check "pr-panel --reconcile answers a repository GitHub does not say archived as not archived" "False" \
  "$(env GH_FIXTURES="$FR" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-panel --reconcile | python3 -c 'import json, sys; print(json.load(sys.stdin)["archived"])')"

# --json takes the place of --format raw, and loses to a format named beside it.
check "--json after the subcommand is read as before it" "7" \
  "$(gh9 --json pr-list | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["number"])')"
check "a format named beside --json wins" "7" "$(gh9 pr-get --branch feat --json --format pr-number)"


echo "== pr-merge --stack: the stack a pull request is in, and its landing =="

# stackfix <dir> <default-branch> : acme/thing with pull requests 10 (feat/a on main), 11 (feat/b on feat/a),
# 12 (feat/c on feat/b), 20 (feat/z on main), each head sha its number repeated.
stackfix() {
  python3 - "$1" "$2" <<'PY'
import json, os, sys
d, default = sys.argv[1:3]
os.makedirs(d, exist_ok=True)
for name in os.listdir(d):
    os.remove(os.path.join(d, name))
def pull(n, head, base):
    return {"number": n, "state": "open", "head": {"ref": head, "sha": str(n) * 20, "repo": {"full_name": "acme/thing"}},
            "base": {"ref": base, "repo": {"default_branch": default}}}
pulls = [pull(10, "feat/a", "main"), pull(11, "feat/b", "feat/a"), pull(12, "feat/c", "feat/b"), pull(20, "feat/z", "main")]
for p in pulls:
    json.dump(p, open("%s/GET_repos_acme_thing_pulls_%d.json" % (d, p["number"]), "w"))
    json.dump({"total_count": 0, "check_runs": []}, open("%s/GET_repos_acme_thing_commits_%s_check-runs__per_page=100.json" % (d, p["head"]["sha"]), "w"))
    json.dump({"status": "ahead", "behind_by": 0}, open("%s/GET_repos_acme_thing_compare_main...%s.json" % (d, p["head"]["sha"]), "w"))
json.dump(pulls, open("%s/GET_repos_acme_thing_pulls__state=open&per_page=100.json" % d, "w"))
PY
}
# stacknative <pr:stack-number>... : those pull requests in that stack of GitHub's.
stacknative() {
  python3 - "$SF" "$@" <<'PY'
import json, sys
d, marks = sys.argv[1], dict(m.split(":") for m in sys.argv[2:])
name = d + "/GET_repos_acme_thing_pulls__state=open&per_page=100.json"
pulls = json.load(open(name))
for p in pulls:
    if str(p["number"]) in marks:
        p["stack"] = {"id": 1, "number": int(marks[str(p["number"])]), "position": 1, "size": 3}
    json.dump(p, open("%s/GET_repos_acme_thing_pulls_%d.json" % (d, p["number"]), "w"))
json.dump(pulls, open(name, "w"))
PY
}
SF="$WORK/stackfix"
ghs() { env GH_FIXTURES="$SF" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
# plan <pr> : "<base> <members in order>" of the stack plan, or "none" when the pull request merges alone.
plan() {
  ghs pr-merge "$1" --stack --format raw 2>/dev/null | python3 -c '
import json, sys
text = sys.stdin.read()
try:
    s = json.loads(text)["stack"]
    print(s["base"], " ".join(str(m["pr"]) for m in s["members"]))
except (KeyError, ValueError):
    print("none")'
}

stackfix "$SF" main
check "the stack is the same whichever member is named" "main 10 11 12|main 10 11 12|main 10 11 12" \
  "$(plan 10)|$(plan 11)|$(plan 12)"
check "a pull request in no stack is no plan" "none" "$(plan 20)"

# A stack lands in one merge, its top's: one chain, whose members in one of GitHub's stacks are the bottom ones:
# any other is refused whole, nothing merged; a merge alone (--stack-above) is still planned.
stacknative 11:7
refused=$(ghs pr-merge 10 --stack --format raw 2>&1 >/dev/null)
check "a member of a GitHub stack above one in none is refused whole, nothing merged, the one in none named" "1 1" \
  "$(printf '%s' "$refused" | grep -c 'cannot be landed whole, nothing merged') $(printf '%s' "$refused" | grep -c '#10, below members')"
check "the same stack read for a merge alone (--stack-above) is still planned" "main 10 11 12" \
  "$(ghs pr-merge 10 --stack --stack-above --format raw | python3 -c 'import json,sys; s=json.load(sys.stdin)["stack"]; print(s["base"], " ".join(str(m["pr"]) for m in s["members"]))')"
stackfix "$SF" main
stacknative 10:7 11:8
check "members in two stacks of GitHub's are refused whole" "1" "$(ghs pr-merge 12 --stack --format raw 2>&1 >/dev/null | grep -c 'in 2 stacks of GitHub')"
stackfix "$SF" main
stacknative 10:7 11:7
check "a stack whose bottom members are in a stack of GitHub's is planned" "main 10 11 12" "$(plan 12)"

# land <pr> [args] : the landing's stderr, GH_STACK_WAIT 0 so the members below are read once, GH_STACK_CI_START 0 so a
# head no check starts on is not waited for.
land() { env GH_STACK_WAIT=0 GH_STACK_CI_START=0 GH_FIXTURES="$SF" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" pr-merge "$@" --land-stack --format raw 2>&1 >/dev/null; }
compared() { printf '{"status":"%s","behind_by":%s}' "$3" "$4" > "$SF/GET_repos_acme_thing_compare_$1...$2.json"; }
TOP12=$(printf '12%.0s' {1..20})
# writes : "<retargets> <merges of the top> <merges below> <stacks made>" the landing sent.
writes() {
  echo "$(sent_rows "$SF" PATCH /pulls/12) $(sent_rows "$SF" PUT /pulls/12/merge) $(( $(sent_rows "$SF" PUT /pulls/10/merge) + $(sent_rows "$SF" PUT /pulls/11/merge) )) $(sent_rows "$SF" POST /stacks)"
}
stackfix "$SF" main
compared "$(printf '10%.0s' {1..20})" "$TOP12" behind 1
compared "$(printf '11%.0s' {1..20})" "$TOP12" ahead 0
out=$(land 12 --sha "$TOP12")
check "a member the top's head does not hold refuses the landing, naming it, before any write" "1 0 0 0 0" \
  "$(printf '%s' "$out" | grep -c 'does not hold #10, pushed after it') $(writes)"
compared "$(printf '10%.0s' {1..20})" "$TOP12" ahead 0
printf '%s' '{"merged":true,"sha":"abcdef0123456789abcdef0123456789abcdef01","message":"ok"}' > "$SF/PUT_repos_acme_thing_pulls_12_merge.json"
out=$(land 12 --sha "$TOP12" --method merge)
check "a repository that keeps merged head branches refuses the landing before any write, saying why" "1 0 0 0 0" \
  "$(printf '%s' "$out" | grep -c 'delete_branch_on_merge off') $(writes)"
printf '%s' '{"allow_merge_commit":true,"delete_branch_on_merge":true}' > "$SF/GET_repos_acme_thing.json"
out=$(land 12 --sha "$TOP12" --method merge)
check "the top is retargeted onto the stack's base and merged once, at the head given; nothing below merged, no stack made" "1 1 0 0 main merge $TOP12" \
  "$(writes) $(python3 -c "
import json
for line in open('$SF/sent.jsonl'):
    row = json.loads(line)
    if row['method'] == 'PATCH':
        print(row['body']['base'], end=' ')
    if row['method'] == 'PUT' and row['path'].endswith('/pulls/12/merge'):
        print(row['body']['merge_method'], row['body']['sha'])
")"
check "members GitHub has not marked merged are named, the top's merge with them" "1" \
  "$(printf '%s' "$out" | grep -c "top merged (abcdef0), but GitHub left #10, #11 open")"
stackfix "$SF" main
stacknative 10:7 11:7 12:7
compared "$(printf '10%.0s' {1..20})" "$TOP12" ahead 0
compared "$(printf '11%.0s' {1..20})" "$TOP12" ahead 0
printf '%s' '{"merged":true,"sha":"abcdef0123456789abcdef0123456789abcdef01","message":"ok"}' > "$SF/PUT_repos_acme_thing_pulls_12_merge.json"
land 12 >/dev/null
check "a stack wholly one of GitHub's is merged by its top as it is: no retarget, no stack made" "0 1 0 0" "$(writes)"
stackfix "$SF" main
compared "$(printf '10%.0s' {1..20})" "$TOP12" ahead 0
compared "$(printf '11%.0s' {1..20})" "$TOP12" ahead 0
printf '%s' '{"allow_merge_commit":false,"allow_squash_merge":true,"allow_rebase_merge":false}' > "$SF/GET_repos_acme_thing.json"
out=$(land 12)
check "a repository that allows no merge commit refuses the landing before any write, saying why" "1 0 0 0 0" \
  "$(printf '%s' "$out" | grep -c "top's squash would bring none of the members' commits") $(writes)"
out=$(land 12 --method rebase)
check "a rebase asked refuses the landing before any write" "1 0 0 0 0" \
  "$(printf '%s' "$out" | grep -c "top's rebase would bring none") $(writes)"

# The landing's waits and failures, on a scripted GitHub (landpy.py: <scenario> prints the calls and the outcome), a clock
# only its sleeps advance.
cat > "$WORK/landpy.py" <<'PY'
"""Scenarios of pr.merge_command --land-stack on a scripted GitHub: python3 landpy.py <ghdir> <scenario>.
Prints one line: the calls made, then the outcome."""
import argparse
import os
import sys

sys.path.insert(0, sys.argv[1])
from ghlib import errors, http, pr, repo, stack  # noqa: E402

scenario = sys.argv[2]
TOP = "c" * 40
LOW = "a" * 40
MID = "b" * 40
MERGED = "abcdef0123456789abcdef0123456789abcdef01"


class Clock:
    """A clock that only the sleeps advance."""

    def __init__(self):
        self.now = 0.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


clock = Clock()
pr.time = clock
calls = []
state = {"polls": {}, "ci": [], "ci_reads": 0, "native": False, "behind_base": 0, "fail": {}, "left": None}


def member(number, native=None):
    return {"pr": number, "head": "feat/%d" % number, "base": "main" if number == 10 else "feat/%d" % (number - 1),
            "sha": {10: LOW, 11: MID, 12: TOP}[number], "depth": number - 10, "native": native}


def fake_plan(owner, name, number, below=True, whole=False):
    native = 7 if state["native"] else None
    found = [member(10, native), member(11, native), member(12, native)]
    return {"stack": {"base": "main", "members": found}}


def fake_rest(method, path, body=None, paginate=False, **kw):
    calls.append("%s %s%s" % (method, path.split("/thing/")[-1], " " + str(body) if body else ""))
    for key, exc in state["fail"].items():
        if calls[-1] == key:
            raise exc
    if method == "GET" and path.endswith("/thing"):
        return {"delete_branch_on_merge": True, "allow_merge_commit": True}
    if method == "GET" and "/compare/" in path:
        return {"behind_by": state["behind_base"] if "/compare/main..." in path else 0}
    if method == "GET" and "/check-runs" in path:
        state["ci_reads"] += 1
        return {"total_count": 0, "check_runs": state["ci"](state["ci_reads"], clock.now)}
    if method == "GET" and "/pulls/" in path and path.endswith(("/10", "/11")):
        number = int(path.rsplit("/", 1)[1])
        state["polls"][number] = state["polls"].get(number, 0) + 1
        return {"merged_at": "t" if state["polls"][number] >= state["merge_on_poll"] else None}
    if method == "GET" and path.endswith("/commits?per_page=100"):
        return []
    return {}


def fake_graphql(query, variables):
    calls.append("GQL close" if "closePullRequest" in query else "GQL reopen")
    for key, exc in state["fail"].items():
        if calls[-1] == key:
            raise exc
    return {}


http.graphql = fake_graphql


def run_args(**extra):
    base = dict(pr=12, sha=TOP, method=None, land_stack=True, commit_title=None, commit_message=None)
    base.update(extra)
    return argparse.Namespace(**base)


def fake_pr_merge(args):
    calls.append("MERGE %s" % args.method)
    if "merge" in state["fail"]:
        raise state["fail"]["merge"]
    return {"merged": True, "sha": MERGED}


stack.plan = fake_plan
stack.late = lambda owner, name, found, sha: []
stack.behind_base = lambda owner, name, base, sha: state["behind_base"] > 0
http.rest = fake_rest
repo.owner_repo = lambda: ("acme", "thing")
pr._pull_commits = lambda owner, name, number: state.get("commits", lambda: [])()
pr.pr_merge = fake_pr_merge
pr._check_runs = lambda owner, name, sha: fake_rest("GET", "/repos/acme/thing/commits/%s/check-runs" % sha)
os.environ.update(GH_STACK_WAIT="30", GH_STACK_CI_START="45", GH_STACK_CI_WAIT="300")
state["merge_on_poll"] = 1
state["ci"] = lambda reads, now: []


def run(args=None):
    http.begin()
    try:
        out = pr.merge_command(args or run_args())
        return "ok " + str(out)
    except errors.GhError as exc:
        return "%s %s" % (type(exc).__name__, exc.message)


def check_run(id, status, conclusion=None, name="test"):
    return {"id": id, "name": name, "status": status, "conclusion": conclusion}


writes = lambda: [c for c in calls if not c.startswith("GET")]
result = None

if scenario == "wait_ok":
    state["merge_on_poll"] = 3
    result = run()
    print("polls=%s %s" % (state["polls"], result))
elif scenario == "wait_budget":
    state["merge_on_poll"] = 99
    http.left = lambda: 10
    result = run()
    print("polls=%s %s" % (state["polls"], result))
elif scenario == "wait_read_fails":
    state["fail"]["GET pulls/11"] = errors.ApiError("boom (HTTP 502)")
    result = run()
    print(result)
elif scenario == "retarget_fails":
    state["fail"]["PATCH pulls/12 {'base': 'main'}"] = errors.ApiError("Validation Failed (HTTP 422)")
    result = run()
    print("%s | writes=%s" % (result, len(writes())))
elif scenario == "merge_fails":
    state["fail"]["merge"] = errors.ApiError("Base branch was modified (HTTP 405)")
    result = run()
    print(result)
elif scenario == "commits_unread":
    state["commits"] = lambda: (_ for _ in ()).throw(errors.ApiError("read failed (HTTP 502)"))
    result = run()
    print(result)
elif scenario == "moved":
    result = run(run_args(sha="d" * 40))
    print("%s | writes=%s" % (result, len(writes())))
elif scenario == "not_top":
    result = run(run_args(pr=11))
    print("%s | writes=%s" % (result, len(writes())))
elif scenario == "bad_wait":
    os.environ["GH_STACK_WAIT"] = "soon"
    result = run()
    print(result)
elif scenario == "base_moved":
    state["behind_base"] = 1
    result = run()
    print("%s | writes=%s" % (result, len(writes())))
elif scenario == "ci_green":
    state["ci"] = lambda reads, now: [check_run(5, "completed", "success")] + (
        [] if now < 10 else [check_run(6, "in_progress" if now < 20 else "completed", None if now < 20 else "success")]
    )
    state["seen_ci"] = 5
    result = run()
    order = [c.split(" {")[0] for c in writes()]
    print("%s | %s | clock=%s" % (result, order, clock.now >= 20))
elif scenario == "ci_red":
    state["ci"] = lambda reads, now: [check_run(5, "completed", "success")] + (
        [] if now < 5 else [check_run(6, "completed", "failure", "test")]
    )
    result = run()
    print("%s | %s" % (result, [c.split(" {")[0] for c in writes()]))
elif scenario == "ci_none":
    state["ci"] = lambda reads, now: [check_run(5, "completed", "success")]
    result = run()
    print("%s | %s | clock=%s" % (result, [c.split(" {")[0] for c in writes()], clock.now))
elif scenario == "ci_slow":
    state["ci"] = lambda reads, now: [check_run(5, "completed", "success")] + ([check_run(6, "in_progress")] if now > 0 else [])
    result = run()
    print("%s | %s" % (result, [c.split(" {")[0] for c in writes()]))
elif scenario == "reopen_fails":
    state["fail"]["GQL reopen"] = errors.ApiError("boom (HTTP 502)")
    result = run()
    print(result)
elif scenario == "native_whole":
    state["native"] = True
    result = run()
    print("%s | %s" % (result, writes()))
else:
    raise SystemExit("no scenario " + scenario)
PY
lp() { python3 -I "$WORK/landpy.py" "$GHDIR" "$1" 2>&1; }
check "the members below are polled until GitHub marks them merged, and named in the answer" "polls={10: 3, 11: 3} ok {'merged': True, 'sha': 'abcdef0123456789abcdef0123456789abcdef01', 'members': [10, 11]}" "$(lp wait_ok)"
check "the wait is cut to what is left of the call's budget" "polls={10: 3, 11: 3} ApiError the stack's top merged (abcdef0), but GitHub left #10, #11 open: read them with pr-status" "$(lp wait_budget)"
check "a failed read after the top merged says the top merged and the members are unverified" "ApiError the stack's top #12 merged (abcdef0), but the members below are unverified, read them with pr-status: boom (HTTP 502)" "$(lp wait_read_fails)"
check "a retarget GitHub refuses says so, nothing merged" "ApiError #12 cannot be retargeted onto main, nothing merged: Validation Failed (HTTP 422) | writes=1" "$(lp retarget_fails)"
check "a merge GitHub refuses after the retarget says the top stays retargeted" "ApiError Base branch was modified (HTTP 405); #12 stays retargeted onto main, nothing else merged: merge it once its CI there is green" "$(lp merge_fails)"
check "a failed read of the commits after the retarget says the top stays retargeted" "ApiError read failed (HTTP 502); #12 stays retargeted onto main, nothing else merged: merge it once its CI there is green" "$(lp commits_unread)"
check "a head that moved since the gate refuses the landing before any write" "UsageError the head of #12 moved: ddddddd given, ccccccc now, nothing merged | writes=0" "$(lp moved)"
check "a pull request that is not the top of its stack refuses the landing before any write" "UsageError pull request 11 tops no stack of several, nothing merged | writes=0" "$(lp not_top)"
check "a GH_STACK_WAIT that is no number is refused" "UsageError GH_STACK_WAIT must be a number of seconds, got 'soon'" "$(lp bad_wait)"
check "a base that holds commits the top's head does not refuses the landing before any write, naming the base" "UsageError the stack cannot be landed whole, nothing merged: main holds commits the head of #12 does not, pushed after it; bring the top up to date with main first | writes=0" "$(lp base_moved)"
check "the top is merged once the full CI of its head on the base is green: closed and opened again (GraphQL, the head unchanged), then merged" "ok {'merged': True, 'sha': 'abcdef0123456789abcdef0123456789abcdef01', 'members': [10, 11]} | ['PATCH pulls/12', 'GQL close', 'GQL reopen', 'MERGE merge'] | clock=True" "$(lp ci_green)"
check "a red CI of the top's head on the base stops the landing before the merge, the top left retargeted" "ApiError the CI of #12 at ccccccc on main is red (test: failure); #12 stays retargeted onto main, nothing else merged: merge it once its CI there is green | ['PATCH pulls/12', 'GQL close', 'GQL reopen']" "$(lp ci_red)"
check "a CI still running when GH_STACK_CI_WAIT ends stops the landing before the merge" "ApiError the CI of #12 at ccccccc on main is not done after 300 s (test still running); #12 stays retargeted onto main, nothing else merged: merge it once its CI there is green | ['PATCH pulls/12', 'GQL close', 'GQL reopen']" "$(lp ci_slow)"
check "a head no check starts on after GH_STACK_CI_START is merged on GitHub's own rules" "ok {'merged': True, 'sha': 'abcdef0123456789abcdef0123456789abcdef01', 'members': [10, 11]} | ['PATCH pulls/12', 'GQL close', 'GQL reopen', 'MERGE merge'] | clock=45.0" "$(lp ci_none)"
check "a top that cannot be opened again says it is closed" "ApiError #12 is CLOSED and must be opened again by hand: boom (HTTP 502); #12 stays retargeted onto main, nothing else merged: merge it once its CI there is green" "$(lp reopen_fails)"
check "a stack wholly one of GitHub's is merged as it is, no retarget, no CI wait" "ok {'merged': True, 'sha': 'abcdef0123456789abcdef0123456789abcdef01', 'members': [10, 11]} | ['MERGE None']" "$(lp native_whole)"

# Without the stack named (--stack-above), the stack is the pull request and what stands on it: a pull request open
# from the base of another (an integration one) is no part of merging into that base.
stackfix "$SF" main
planabove() {
  ghs pr-merge "$1" --stack --stack-above --format raw 2>/dev/null | python3 -c '
import json, sys
text = sys.stdin.read()
try:
    s = json.loads(text)["stack"]
    print(s["base"], " ".join(str(m["pr"]) for m in s["members"]))
except (KeyError, ValueError):
    print("none")'
}
check "above only: a pull request takes what stands on it, never what is below" "main 10 11 12|feat/a 11 12|none" \
  "$(planabove 10)|$(planabove 11)|$(planabove 12)"

# A protected branch is no stack base: a release pull request's head is not one.
stackfix "$SF" main
printf '%s' '{"protected":true}' > "$SF/GET_repos_acme_thing_branches_feat%2Fa.json"
check "a protected head is no stacked base: 10 is alone, 11 and 12 stack on it" "none|feat/a 11 12" "$(plan 10)|$(plan 11)"

# The rules of a base a free plan refuses as no rules (403 « Upgrade to GitHub Pro », or 404) are none: feat/a
# stacks as before, silently. Any other error of that read is named, and feat/a reads as long-lived.
stackfix "$SF" main
printf '%s' '{"protected":false}' > "$SF/GET_repos_acme_thing_branches_feat%2Fa.json"
printf '%s' '{"__status":403,"message":"Upgrade to GitHub Pro or make this repository public to enable this feature."}' > "$SF/GET_repos_acme_thing_rules_branches_feat%2Fa__per_page=100.json"
check "a base whose rules a free plan refuses is no protected branch: 11 and 12 stack on feat/a, so 10 stacks them" "main 10 11 12" "$(plan 10)"
printf '%s' '{"__status":404,"message":"Not Found"}' > "$SF/GET_repos_acme_thing_rules_branches_feat%2Fa__per_page=100.json"
check "a base whose rules answer 404 is no protected branch either: 10 stacks 11 and 12 on feat/a" "main 10 11 12" "$(plan 10)"
check "a 404 of the rules is said nowhere" "0" "$(ghs pr-merge 11 --stack --format raw 2>&1 >/dev/null | grep -c 'cannot read whether' || true)"
check "the free plan's refusal of the rules is said nowhere" "0" "$(ghs pr-merge 11 --stack --format raw 2>&1 >/dev/null | grep -c 'cannot read whether' || true)"
printf '%s' '{"__status":500,"message":"boom"}' > "$SF/GET_repos_acme_thing_rules_branches_feat%2Fa__per_page=100.json"
check "a failed rules read of a base names it and reads the base as long-lived: 10 stacks nothing on feat/a" "none" "$(plan 10)"
check "the failed rules read is named on stderr" "1" "$(ghs pr-merge 11 --stack --format raw 2>&1 >/dev/null | grep -c 'cannot read whether' || true)"

# A draft above is left out of the stack with all that stands on it: work stacked on a delivery is opened as
# a draft on purpose, and merges nothing. A draft below stays, the asked pull request needs it.
# stackdraft <drafts> <sibling> : the stack above, the pull requests numbered <drafts> (space separated) drafts,
# and with <sibling> 1 a pull request 13 (feat/d on feat/a, a sibling of 11).
stackdraft() {
  stackfix "$SF" main
  python3 - "$SF" "$1" "$2" <<'PY'
import json, sys
d, drafts, sibling = sys.argv[1], [int(n) for n in sys.argv[2].split()], sys.argv[3] == "1"
listing = "%s/GET_repos_acme_thing_pulls__state=open&per_page=100.json" % d
pulls = json.load(open(listing))
if sibling:
    pulls.append({"number": 13, "state": "open", "head": {"ref": "feat/d", "repo": {"full_name": "acme/thing"}},
                  "base": {"ref": "feat/a", "repo": {"default_branch": "main"}}})
for p in pulls:
    p["draft"] = p["number"] in drafts
    json.dump(p, open("%s/GET_repos_acme_thing_pulls_%d.json" % (d, p["number"]), "w"))
json.dump(pulls, open(listing, "w"))
PY
}
stackdraft "11" 0
check "a draft above is left out with what stands on it: the bottom merges alone" "none" "$(plan 10)"
stackdraft "11" 1
check "a draft above is left out and its non-draft sibling stays" "main 10 13" "$(plan 10)"
stackdraft "12" 0
check "a draft on top of the stack is left out, the rest stays" "main 10 11" "$(plan 10)"
stackdraft "11 12" 1
check "a draft above and its draft descendant are left out together" "main 10 13" "$(plan 10)"
stackdraft "10" 0
check "a draft below the asked pull request stays a member, the walk refuses on it" "main 10 11 12" "$(plan 11)"
stackdraft "11" 0
check "the asked pull request itself a draft: the stack is as before" "main 10 11 12" "$(plan 11)"
stackdraft "" 0
check "no draft: the whole stack" "main 10 11 12" "$(plan 10)"
stackdraft "" 1
check "two pull requests on one branch are no chain: the stack is refused whole" "1" "$(ghs pr-merge 10 --stack --format raw 2>&1 >/dev/null | grep -c '#11, #13 stand on the same branch')"

# Without --stack the merge goes through whatever the stack, as it always did.
stackfix "$SF" main
printf '%s' '{"merged":true,"message":"ok"}' > "$SF/PUT_repos_acme_thing_pulls_10_merge.json"
check "pr-merge without --stack merges the pull request itself" "True" \
  "$(ghs pr-merge 10 --format raw | python3 -c 'import json,sys; print(json.load(sys.stdin)["merged"])')"
check "and reads no stack" "0" "$(grep -c 'state=open' "$SF/sent.jsonl" || true)"

echo "== ci-cost: what a repository's CI costs =="

check "ci-cost's figures, sample, split of a span over the cap and label triggers, case by case" "" \
  "$(python3 "$ROOT/tests/cicost_cases.py" "$GHDIR" | grep -v '^ok ')"

# The command whole, GitHub answered by fixtures at a fixed clock, the quota note read in a HOME of its own.
CC="$WORK/cicost"; mkdir -p "$CC/fix" "$CC/home"
CCNOW=$(python3 "$ROOT/tests/cicost_cases.py" "$GHDIR" fixtures "$CC/fix")
ghcc() { env HOME="$CC/home" GH_FIXTURES="$CC/fix" GH_NOW="$CCNOW" GH_TOKEN=x GH_REPO=acme/thing python3 "$GHDIR/gh.py" "$@"; }
ccread() { python3 -c 'import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))' "$1"; }
check "ci-cost names the window, the runs read and GitHub's count" "acme/thing 2026-12-17T08:00:00Z 2026-12-24T08:00:00Z 7 7 False" \
  "$(ghcc ci-cost | ccread '" ".join(str(d[k]) for k in ("repo", "since", "until", "runs", "total", "truncated"))')"
check "ci-cost lists the workflows by their file, the heaviest first" "CI 6 49.0|Docs 1 1.0" \
  "$(ghcc ci-cost | ccread '"|".join("%s %d %s" % (w["name"], w["runs"], w["wall_min"]) for w in d["workflows"])')"
check "ci-cost bills the heaviest workflow's green runs, whole and by event" "CI 3 3.0 pull_request=2.0 push=12.0" \
  "$(ghcc ci-cost | ccread '"%s %d %s %s" % (d["sample"]["workflow"], d["sample"]["runs"], d["sample"]["billable_median_min"], " ".join("%s=%s" % (e, f["billable_median_min"]) for e, f in sorted(d["sample"]["by_event"].items())))')"
check "ci-cost --sample reads the jobs of that many runs" "1 2" \
  "$(ghcc ci-cost --sample 1 | ccread 'd["sample"]["runs"]') $(ghcc ci-cost --sample 2 | ccread 'd["sample"]["runs"]')"
check "ci-cost names the workflow a label starts, and each file it could not read" \
  ".github/workflows/ci.yml:labeled,unlabeled read=2 unread=.github/workflows/broken.yml,.github/workflows/gone.yml" \
  "$(ghcc ci-cost | ccread '"%s read=%d unread=%s" % (" ".join(f["path"] + ":" + ",".join(f["events"]["pull_request"]) for f in d["listens_to_labels"]["files"]), d["listens_to_labels"]["read"], ",".join(u["path"] for u in d["listens_to_labels"]["unread"]))')"
check "ci-cost writes nothing" "0" "$(grep -vc '"method": "GET"' "$CC/fix/sent.jsonl")"
check "ci-cost --workflow reads that workflow's runs alone, from the tool's JSON too" "CI 6|CI 6" \
  "$(ghcc ci-cost --workflow ci.yml | ccread '" ".join("%s %d" % (w["name"], w["runs"]) for w in d["workflows"])')|$(printf '%s' '{"command":"ci-cost","args":{"workflow":"CI","days":7},"repo":"acme/thing"}' | ghcc --stdin-json | ccread '" ".join("%s %d" % (w["name"], w["runs"]) for w in d["workflows"])')"
check "ci-cost --workflow refuses a name the repository has not, and names those it has" "error: no workflow named nope; known: CI, Docs" \
  "$(ghcc ci-cost --workflow nope 2>&1)"
check_status "ci-cost refuses more than 30 days" 1 ghcc ci-cost --days 31
check_status "ci-cost refuses a sample of none" 1 ghcc ci-cost --sample 0
mkdir -p "$CC/home/.claude/plugins/data/github-lounisbou/rest-cache"
printf '%s' '{"remaining": 10, "reset": 4102444800}' > "$CC/home/.claude/plugins/data/github-lounisbou/rest-cache/rate.json"
check "ci-cost does not start under the quota's reserve" "error: quota: reset 2100-01-01T00:00:00Z" "$(ghcc ci-cost 2>&1)"

echo "== the hooks module's tests =="

# The guards' own tests (hooks/*.test.ts) run only in the host's kit. Without `claude` the check
# fails: it does not skip.
if command -v claude >/dev/null 2>&1; then
  check_status "the module's tests pass in the host's kit" 0 claude plugin test "$ROOT"
else
  check "claude is on PATH, to run the module's tests" "found" "absent"
fi

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
