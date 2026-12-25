"""REST and GraphQL transport.

When GH_FIXTURES is set, responses are read from that directory and no socket
is opened, which is what lets the suite run offline.
"""

import json
import os
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from http.client import HTTPException
from zoneinfo import ZoneInfo

from . import cache, errors

API = "https://api.github.com"
_MAX_RETRIES = 3
_SERVER_ERRORS = (500, 502, 503, 504)
_MAX_WAIT = 60
# A spent quota resetting closer than this is waited out and asked once more; a caller bounded shorter sets 0.
RESET_WAIT = _MAX_WAIT
# Seconds GitHub gets to answer one attempt: under the 30 s the hooks module gives a status post, so a hang
# comes back as a refusal the caller reports, with the run's outcome still in hand.
REQUEST_TIMEOUT = 20
# Seconds a whole call of gh.py has, under the 120 s the hooks module gives it: the waits and the attempts of every
# request of the call spend it, so a call that cannot finish says why itself instead of being killed unexplained.
CALL_BUDGET = 90
_end = None


def begin(budget=CALL_BUDGET):
    """Starts the call's clock: no wait or attempt of the process goes past `budget` seconds from now."""
    global _end
    _end = time.monotonic() + budget


def _left():
    """Seconds left of the call's budget, None when no clock was started."""
    return None if _end is None else _end - time.monotonic()


def left():
    """Seconds left of the call's budget, None when no clock was started."""
    return _left()


def _wait(seconds):
    """Sleeps `seconds` of a rate limit, or refuses when the call's budget cannot hold them."""
    left = _left()
    if left is not None and seconds > left:
        raise errors.RateLimited(
            "rate limit, retry in %d s: waiting for it would pass the %d s a call has" % (seconds, CALL_BUDGET)
        )
    time.sleep(seconds)


def token():
    tok = os.environ.get("GH_TOKEN")
    if not tok:
        # gh on PATH, else where /github:install puts its release archive.
        gh = shutil.which("gh") or os.path.expanduser("~/.local/bin/gh")
        try:
            tok = subprocess.run(
                [gh, "auth", "token"], capture_output=True, text=True, check=False
            ).stdout.strip()
        except OSError:
            tok = ""
    if not tok:
        raise errors.AuthError("no GitHub token; run /github:install")
    return tok


def _slug(method, path):
    # The path's own leading "/" becomes a leading "_" once slashes are
    # replaced; strip that before joining with "METHOD_" so the separator
    # between method and path is a single underscore, not two.
    body = path.replace("/", "_").replace("?", "__").lstrip("_")
    return method + "_" + body


def _record(payload):
    dirname = os.environ.get("GH_FIXTURES")
    if not dirname:
        return
    with open(os.path.join(dirname, "sent.jsonl"), "a") as fh:
        fh.write(json.dumps(payload, sort_keys=True) + "\n")


def _fixture(slug):
    dirname = os.environ["GH_FIXTURES"]
    try:
        with open(os.path.join(dirname, slug + ".json")) as fh:
            return json.load(fh)
    except FileNotFoundError:
        return None


def _raise_for(status, data):
    # .get substitutes the default only for an absent key; GitHub sends
    # "message": null on some error responses, and a present-but-null value
    # would still reach message.lower() below and raise.
    message = (data.get("message") or "request failed") if isinstance(data, dict) else "request failed"
    if status == 429 or (status in (401, 403) and "rate limit" in message.lower()):
        exc = errors.RateLimited(message)
    elif status in (401, 403):
        exc = errors.AuthError(message)
    elif status == 404:
        exc = errors.NotFound(message)
    else:
        exc = errors.ApiError("%s (HTTP %s)" % (message, status))
    exc.status = status
    raise exc


class _ApiHostOnly(urllib.request.HTTPRedirectHandler):
    """urllib copies Authorization onto a redirect's target: one off API is not followed."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl)[:2] != urllib.parse.urlsplit(API)[:2]:
            raise errors.UsageError("redirected off api.github.com: not followed")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def keep_redirects_on_api():
    """For api-get's process alone, whose paths the caller chooses."""
    urllib.request.install_opener(urllib.request.build_opener(_ApiHostOnly))


def _send(method, url, body, headers):
    """One attempt: (status, parsed body, response headers). A 304 comes back as a refusal."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    timeout = REQUEST_TIMEOUT
    left = _left()
    if left is not None:
        if left < 1:
            raise errors.ApiError("the %d s a call has are spent: GitHub did not answer in time" % CALL_BUDGET)
        timeout = min(REQUEST_TIMEOUT, left)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode()
            if not raw:
                return resp.status, {}, resp.headers
            try:
                return resp.status, json.loads(raw), resp.headers
            except ValueError:
                # Not every endpoint answers in JSON: the diff and patch media
                # types return plain text. Hand that body back as a string
                # instead of failing to parse it as an object.
                return resp.status, raw, resp.headers
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode()
        try:
            parsed = json.loads(raw) if raw else {}
        except ValueError:
            parsed = {"message": raw[:200]}
        return exc.code, parsed, exc.headers
    except (OSError, HTTPException) as exc:
        reason = exc.reason if isinstance(exc, urllib.error.URLError) else exc
        if isinstance(reason, socket.timeout):
            raise errors.ApiError(
                "GitHub gave no answer within %d s: the request may still have been applied" % timeout
            )
        if isinstance(exc, urllib.error.URLError):
            raise
        # A connection cut while the answer is read is not wrapped by urllib: it leaves as the same error a refused one is.
        raise urllib.error.URLError(exc)


def _rate_limited(status, data):
    """A refusal worth waiting out: a 429, or a 403 that says it is a rate limit. Any other 403 is
    a permission, and asking again changes nothing; a rate-limited request was never applied, so
    a retry of a POST writes nothing twice."""
    if status == 429:
        return True
    message = (data.get("message") or "") if isinstance(data, dict) else ""
    return status == 403 and "rate limit" in message.lower()


def _reset_in(headers):
    """Seconds until a spent primary quota resets, or None when GitHub does not say."""
    try:
        return int(headers.get("x-ratelimit-reset")) - time.time()
    except (TypeError, ValueError, OverflowError):
        return None


def _reset_message(headers):
    """When a spent primary quota can be asked again: its reset, in Paris and UTC."""
    try:
        stamp = datetime.fromtimestamp(int(headers.get("x-ratelimit-reset")), timezone.utc)
    except (TypeError, ValueError, OverflowError, OSError):
        return "reset time unknown"
    text = stamp.strftime("%H:%M UTC")
    try:
        text = stamp.astimezone(ZoneInfo("Europe/Paris")).strftime("%H:%M Paris, ") + text
    except KeyError:
        # No tz database on this machine: the UTC time alone still says when.
        pass
    return "retry at " + text


def _read(method, body):
    """A request that writes nothing: a GET, or a GraphQL query (no mutation)."""
    if method == "GET":
        return True
    query = body.get("query") if isinstance(body, dict) else None
    return isinstance(query, str) and not query.lstrip().startswith("mutation")


def _request(method, url, body, headers, seen=None):
    """(status, body) of a request. A spent primary quota (x-ratelimit-remaining: 0) is asked
    once more after a reset closer than RESET_WAIT, else raises with the reset's time: asking
    before it is refused again. A secondary limit waits Retry-After, at most a minute, else 1 s
    then 2 s, and its last refusal is returned for the caller to map. `seen` is given each
    attempt's response headers."""
    waited_reset = False
    for attempt in range(_MAX_RETRIES):
        status, data, received = _send(method, url, body, headers)
        if seen:
            seen(received)
        if _read(method, body) and status in _SERVER_ERRORS and attempt < _MAX_RETRIES - 1:
            # A read GitHub failed on its side writes nothing: asked again after 1 s, then 2 s.
            time.sleep(2 ** attempt)
            continue
        if not _rate_limited(status, data):
            return status, data
        if received.get("x-ratelimit-remaining") == "0":
            wait = _reset_in(received)
            # abs: a reset just past is this machine's clock ahead; one long past is not to be trusted.
            if not waited_reset and attempt < _MAX_RETRIES - 1 and wait is not None and abs(wait) < RESET_WAIT:
                waited_reset = True
                _wait(max(0, wait) + 1)
                continue
            message = (data.get("message") if isinstance(data, dict) else None) or "rate limit exceeded"
            raise errors.RateLimited("rate limit, %s (%s)" % (_reset_message(received), message))
        if attempt < _MAX_RETRIES - 1:
            try:
                wait = max(0, min(int(received.get("retry-after")), _MAX_WAIT))
            except (TypeError, ValueError):
                wait = 2 ** attempt
            _wait(wait)
    return status, data


def _headers(accept):
    return {
        "Authorization": "Bearer " + token(),
        "Accept": accept,
        "Content-Type": "application/json",
        "User-Agent": "github-plugin",
    }


def cached(path, max_age=None, reserve=0):
    """api-get's read of one URL: the cache's entry when younger than `max_age` seconds or
    answered 304 to its ETag, else GitHub's answer, kept."""
    cache.check_reserve(reserve)
    if os.environ.get("GH_FIXTURES"):
        return _call("GET", path)
    url = API + path
    entry = cache.get(url)
    if entry and max_age is not None and time.time() - entry["at"] < max_age:
        return entry["body"]
    headers = _headers("application/vnd.github+json")
    if entry and entry.get("etag"):
        headers["If-None-Match"] = entry["etag"]
    etags = []

    def seen(received):
        cache.note_rate(received)
        etags.append(received.get("etag"))

    status, data = _request("GET", url, None, headers, seen)
    if status == 304 and entry:
        data, etags = entry["body"], [entry["etag"]]
    elif status >= 400:
        _raise_for(status, data)
    cache.put(url, etags[-1], data)
    return data


def _call(method, path, body=None, accept="application/vnd.github+json"):
    slug = _slug(method, path)
    _record({"method": method, "path": path, "body": body})

    if os.environ.get("GH_FIXTURES"):
        data = _fixture(slug)
        if data is None:
            return None
        if isinstance(data, dict) and "__status" in data:
            status = data.pop("__status")
            if status >= 400:
                _raise_for(status, data)
        return data

    status, data = _request(method, API + path, body, _headers(accept))
    if status >= 400:
        _raise_for(status, data)
    return data


def rest(method, path, body=None, paginate=False, accept="application/vnd.github+json", call=None):
    call = call or _call
    if not paginate:
        result = call(method, path, body, accept)
        return {} if result is None else result

    items = []
    page = 1
    size = int(os.environ.get("GH_PAGE_SIZE", "100"))
    while True:
        sep = "&" if "?" in path else "?"
        # per_page must travel on every request: GitHub's own default is 30,
        # not the value this loop compares chunk lengths against, so without
        # it a full-size first page still looks short and pagination silently
        # truncates.
        suffix = "%sper_page=%d" % (sep, size) if page == 1 else "%sper_page=%d&page=%d" % (sep, size, page)
        chunk = call(method, path + suffix, body, accept)
        if not chunk:
            break
        items.extend(chunk)
        if len(chunk) < size:
            break
        page += 1
    return items


def graphql(query, variables):
    _record({"method": "POST", "path": "/graphql", "query": query, "variables": variables})
    if os.environ.get("GH_FIXTURES"):
        return _fixture("graphql") or {}
    headers = {
        "Authorization": "Bearer " + token(),
        "Content-Type": "application/json",
        "User-Agent": "github-plugin",
    }
    status, data = _request(
        "POST", "https://api.github.com/graphql", {"query": query, "variables": variables}, headers
    )
    if status >= 400:
        _raise_for(status, data)
    if "errors" in data:
        raise errors.ApiError(data["errors"][0].get("message", "graphql error"))
    return data.get("data") or {}
