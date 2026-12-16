"""Resolve the owner/name the subcommands act on."""

import os
import re
import subprocess

from . import errors

_OVERRIDE = None
_PATTERN = re.compile(r"(?:git@github\.com:|https://github\.com/)([^/]+)/(.+?)(?:\.git)?$")


def set_override(value):
    global _OVERRIDE
    _OVERRIDE = value


def _inside_config_dir():
    """The plugins' install tree the cwd is in (`deploys/`, `plugins/` of a configuration
    directory), whose origin is the configuration's repository, not a project's. The
    configuration directory itself stays a project a session may work on.
    """
    here = os.path.realpath(os.getcwd())
    for config in (os.path.expanduser("~/.claude"), os.environ.get("CLAUDE_CONFIG_DIR")):
        if not config:
            continue
        for tree in ("deploys", "plugins"):
            root = os.path.realpath(os.path.join(config, tree))
            if here == root or here.startswith(root + os.sep):
                return root
    return None


def owner_repo():
    candidate = _OVERRIDE or os.environ.get("GH_REPO")
    if candidate:
        if "/" not in candidate:
            raise errors.UsageError("--repo expects owner/name, got: " + candidate)
        owner, name = candidate.split("/", 1)
        return owner, name

    config = _inside_config_dir()
    if config:
        raise errors.UsageError(
            "the shell is in %s, where the plugins are installed, whose origin is not the project's: "
            "pass --repo owner/name" % config
        )

    url = subprocess.run(
        ["git", "remote", "get-url", "origin"], capture_output=True, text=True, check=False
    ).stdout.strip()
    match = _PATTERN.search(url)
    if not match:
        raise errors.UsageError("no GitHub origin remote; pass --repo owner/name")
    return match.group(1), match.group(2)


def nwo():
    return "%s/%s" % owner_repo()
