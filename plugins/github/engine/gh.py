#!/usr/bin/env python3
"""GitHub API calls for the github plugin.

Every text body is passed with --body-file, never as an argument, because
multi-line markdown containing backticks and quotes does not survive a shell
argument reliably.
"""

import argparse
import http.client
import json
import os
import re
import sys
import tempfile
import urllib.error

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ghlib import assets, cache, cicost, comments, errors, fmt, http as transport, issues, meta, pending, pr, protect, repo, reviews, stdinjson  # noqa: E402

_MODULES = (pr, comments, reviews, meta, pending, issues, assets, protect, cicost)


# A path of the API: anything else, appended to its address, could name another host.
_API_PATH = re.compile(r"/(?!/)[!-~]*")


def _api_get_line(path, args):
    """One path's line: {"path", "status": 0, "body"} or {"path", "status": 3|4|1, "error"}."""

    def read(_method, url_path, _body, _accept):
        body = transport.cached(url_path, args.max_age, args.reserve)
        if args.paginate and body is not None and not isinstance(body, list):
            raise errors.ApiError("--paginate takes an endpoint that answers a list")
        return body

    try:
        if not _API_PATH.fullmatch(path):
            raise errors.UsageError("a path starts with one / and holds no space")
        body = transport.rest("GET", path, paginate=args.paginate, call=read)
        return {"path": path, "status": 0, "body": body}
    except errors.GhError as exc:
        status = exc.code if exc.code in (errors.UsageError.code, errors.NotFound.code) else errors.ApiError.code
        return {"path": path, "status": status, "error": exc.message}
    except (OSError, ValueError, http.client.HTTPException) as exc:  # ValueError: a body that is not UTF-8
        return {"path": path, "status": errors.ApiError.code, "error": str(exc)}


def api_get(args):
    """Cached REST reads (docs/contracts.md): --path exits with its status, stdin's paths with 0."""
    transport.keep_redirects_on_api()
    cache.purge()
    paths = [args.path] if args.path is not None else filter(None, (line.strip() for line in sys.stdin))
    for path in paths:
        line = _api_get_line(path, args)
        print(json.dumps(line), flush=True)
    if args.path is not None and line["status"]:
        sys.exit(line["status"])


class _ArgumentParser(argparse.ArgumentParser):
    """Routes argparse's own usage failures through the same exit-code
    mapping as every other usage error, instead of argparse's own exit(2).

    Abbreviated flags are refused: `--body-f` would otherwise reach
    --body-file, and the mod relies on that flag being its own to set.
    Subparsers inherit this class, so the rule holds for every subcommand.
    """

    def __init__(self, *args, **kwargs):
        kwargs.setdefault("allow_abbrev", False)
        super().__init__(*args, **kwargs)

    def error(self, message):
        self.print_usage(sys.stderr)
        raise errors.UsageError(message)


def build_parser():
    parser = _ArgumentParser(prog="gh.py", description=__doc__)
    parser.add_argument("--repo", help="owner/name, overriding the origin remote")
    parser.add_argument("--format", default=None, help="output formatter (default: the command's few lines, else raw)")
    parser.add_argument("--json", action="store_true", help="the full object, in place of the few lines (same as --format raw)")
    subparsers = parser.add_subparsers(dest="command")
    for module in _MODULES:
        module.register(subparsers)
    sub = subparsers.add_parser("api-get")
    sub.add_argument("--path")
    sub.add_argument("--paginate", action="store_true")
    sub.add_argument("--max-age", type=int)
    sub.add_argument("--reserve", type=int, default=200)
    sub.set_defaults(handler=api_get)
    # Accept the global flags after the subcommand as well, because
    # `gh.py pr-get --format pr-number` is the form every caller writes and the
    # form the skills document. SUPPRESS is what makes this safe: without it the
    # subparser would overwrite the parent's value with a second default
    # whenever the flag is omitted after the subcommand.
    for sub in subparsers.choices.values():
        sub.add_argument("--repo", default=argparse.SUPPRESS)
        sub.add_argument("--format", default=argparse.SUPPRESS)
        sub.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    return parser


def main_stdin_json():
    """Read {"command", "args", "repo"} on stdin and run it, with the bodies it
    carries written to a private directory removed once the command ends."""
    try:
        request = json.loads(sys.stdin.read())
    except ValueError as exc:
        print("error: stdin is not valid JSON: %s" % exc, file=sys.stderr)
        return errors.UsageError.code
    with tempfile.TemporaryDirectory(prefix="claude-github-") as tmpdir:
        try:
            argv = stdinjson.build_argv(build_parser(), request, tmpdir)
        except errors.GhError as exc:
            print("error: " + exc.message, file=sys.stderr)
            return exc.code
        return main(argv)


def main(argv):
    if argv == ["--stdin-json"]:
        return main_stdin_json()
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
        if not args.command:
            parser.print_help(sys.stderr)
            return 1
        if args.repo:
            repo.set_override(args.repo)
        result = args.handler(args)
        rendered = fmt.render(args.format or fmt.default_format(args.command, args.json), result)
        if rendered:
            print(rendered)
        return 0
    except errors.GhError as exc:
        print("error: " + exc.message, file=sys.stderr)
        return exc.code
    except urllib.error.URLError as exc:
        print("error: GitHub could not be reached: %s" % exc.reason, file=sys.stderr)
        return errors.ApiError.code


if __name__ == "__main__":
    transport.begin()
    sys.exit(main(sys.argv[1:]))
