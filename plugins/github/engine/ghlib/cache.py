"""What api-get keeps on disk: one entry per URL, and the lowest core quota still to reset."""

import hashlib
import json
import os
import tempfile
import time
from datetime import datetime, timezone

from . import errors

_UNREAD = 7 * 24 * 3600
_RATE = "rate.json"


def directory():
    # Never CLAUDE_PLUGIN_DATA: other plugins call api-get, and theirs names their own directory.
    return os.path.expanduser("~/.claude/plugins/data/github-lounisbou/rest-cache")


def _load(name):
    try:
        with open(os.path.join(directory(), name), encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save(name, data):
    os.makedirs(directory(), mode=0o700, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory(), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
    os.replace(tmp, os.path.join(directory(), name))


def _name(url):
    return hashlib.sha1(url.encode()).hexdigest() + ".json"


def get(url):
    """The entry {etag, body, at} of a URL, marked read, or None."""
    entry = _load(_name(url))
    if "body" not in entry or not isinstance(entry.get("at"), (int, float)):
        return None
    try:
        os.utime(os.path.join(directory(), _name(url)))
    except OSError:
        pass  # purged by a concurrent call since it was read
    return entry


def put(url, etag, body):
    _save(_name(url), {"etag": etag, "body": body, "at": time.time()})


def purge():
    """Remove what no call has read or written for seven days; rate.json stays."""
    try:
        names = os.listdir(directory())
    except OSError:
        return
    for name in names:
        path = os.path.join(directory(), name)
        try:
            if name != _RATE and time.time() - os.path.getmtime(path) > _UNREAD:
                os.remove(path)
        except OSError:
            pass  # removed by a concurrent call


def _live_rate():
    """rate.json while its reset is still to come, else None."""
    rate = _load(_RATE)
    whole = isinstance(rate.get("remaining"), int) and isinstance(rate.get("reset"), int)
    return rate if whole and rate["reset"] > time.time() else None


def note_rate(headers):
    # Search and the other resources count their own, far smaller quotas.
    if (headers.get("x-ratelimit-resource") or "core") != "core":
        return
    try:
        rate = {key: int(headers.get("x-ratelimit-" + key)) for key in ("remaining", "reset")}
    except (TypeError, ValueError):
        return
    # GitHub answers one token from more than one counter: a higher one does not hide a lower one.
    held = _live_rate()
    if held is None or rate["remaining"] <= held["remaining"]:
        _save(_RATE, rate)


def check_reserve(reserve):
    """Refuse a read once fewer than `reserve` calls remain before a reset still to come."""
    rate = _live_rate()
    if rate and rate["remaining"] < reserve:
        at = datetime.fromtimestamp(rate["reset"], timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        raise errors.RateLimited("quota: reset " + at)
