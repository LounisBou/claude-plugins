"""The stack a pull request belongs to, and how it lands whole.

A stack is the pull request's base chain (each base the head branch of another open pull request of
the repository) and the open pull requests based on its head, transitively. A long-lived branch
(the default branch, a protected one, one under a ruleset) is no stack base: a release pull request's
head is not.

A stack lands in one merge, GitHub's own: the chain is made one of GitHub's stacks (or the one its
bottom is in is completed with the members above it), and the asynchronous merge of its top lands
every member at once, all or none. GitHub starts the full CI of each pull request it adds to a stack.
"""

import sys
from urllib.parse import quote

from . import errors, http


def _same_repo(pull, owner, name):
    head_repo = ((pull.get("head") or {}).get("repo") or {}).get("full_name") or ""
    return head_repo.lower() == ("%s/%s" % (owner, name)).lower()


# The statuses GitHub answers a branch's rules with when there are no rules to read: a private repository
# without them answers 403 « Upgrade to GitHub Pro », and a branch with none may answer 404.
NO_RULES_STATUSES = (403, 404)


def rules_or_none(read):
    """What `read()` gives, the rules of a branch, or [] when GitHub refuses them as no rules (NO_RULES_STATUSES).
    A rate limit is no refusal of the rules: it is raised as it was, a 403 too. Any other error is raised as it was."""
    try:
        return read() or []
    except errors.GhError as exc:
        if isinstance(exc, errors.RateLimited):
            raise
        if exc.status in NO_RULES_STATUSES:
            return []
        raise


def _long_lived(owner, name, branch, default, reads):
    """Whether a branch can be no stack base: the default branch, a protected one, one under a ruleset. A read
    that fails says why on stderr and counts as long-lived, as the gate reads a pull request not stacked then."""
    if branch == default:
        return True
    quoted = quote(branch, safe="")
    try:
        if "protected:" + branch not in reads:
            info = http.rest("GET", "/repos/%s/%s/branches/%s" % (owner, name, quoted)) or {}
            rules = rules_or_none(
                lambda: http.rest("GET", "/repos/%s/%s/rules/branches/%s" % (owner, name, quoted), paginate=True)
            )
            reads["protected:" + branch] = bool(info.get("protected")) or bool(rules)
        return reads["protected:" + branch]
    except (errors.GhError, OSError) as exc:
        why = exc.message if isinstance(exc, errors.GhError) else exc
        print("error: cannot read whether %s is a stacked base: %s" % (branch, why), file=sys.stderr)
        return True


def members(owner, name, number, below=True):
    """The open pull requests of the stack of `number`, bottom first by depth: [{"pr", "head", "base", "depth"}].
    One member when the pull request is in no stack. A draft above is left out with all that stands on it;
    a draft below stays, merging `number` needs it. `below` False: the stack is `number` and what stands on
    it, the pull request open from its base (an integration one) is no part of merging into that base."""
    pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, number))
    if not isinstance(pull, dict) or pull.get("state") != "open":
        raise errors.UsageError("pull request %s is not open" % number)
    default = (((pull.get("base") or {}).get("repo")) or {}).get("default_branch") or ""
    opened = [p for p in (http.rest("GET", "/repos/%s/%s/pulls?state=open" % (owner, name), paginate=True) or []) if isinstance(p, dict)]
    by_head = {(p.get("head") or {}).get("ref"): p for p in opened if _same_repo(p, owner, name)}
    reads = {}

    # Down: the base chain, while each base is the head of another open pull request and no long-lived branch.
    chain = [pull]
    seen = {pull.get("number")}
    while below:
        base = (chain[0].get("base") or {}).get("ref")
        parent = by_head.get(base)
        if parent is None or parent.get("number") in seen or _long_lived(owner, name, base, default, reads):
            break
        chain.insert(0, parent)
        seen.add(parent.get("number"))

    # Up: the open pull requests based on a member's head, transitively.
    found = [(p, depth) for depth, p in enumerate(chain)]
    queue = [(pull, len(chain) - 1)]
    while queue:
        node, depth = queue.pop(0)
        head = (node.get("head") or {}).get("ref")
        if not _same_repo(node, owner, name) or _long_lived(owner, name, head, default, reads):
            continue
        for child in sorted((p for p in opened if (p.get("base") or {}).get("ref") == head), key=lambda p: p.get("number") or 0):
            if child.get("number") in seen:
                continue
            seen.add(child.get("number"))
            if child.get("draft") is True:
                # Work stacked on a delivery is a draft on purpose: it is left out, and all that stands on it.
                continue
            found.append((child, depth + 1))
            queue.append((child, depth + 1))

    return [
        {
            "pr": p.get("number"),
            "head": (p.get("head") or {}).get("ref"),
            "base": (p.get("base") or {}).get("ref"),
            "sha": (p.get("head") or {}).get("sha"),
            "depth": depth,
            "native": ((p.get("stack") or {}).get("number")) if isinstance(p.get("stack"), dict) else None,
        }
        for p, depth in sorted(found, key=lambda pair: (pair[1], pair[0].get("number") or 0))
    ]


def _whole(found):
    """Why the stack cannot land in one merge of GitHub's, or None: it must be one chain (one member per depth), and the
    members already in one of GitHub's stacks must be its bottom ones, in one stack, which then takes the others on top."""
    depths = {}
    for member in found:
        depths.setdefault(member["depth"], []).append(member["pr"])
    forked = [prs for prs in depths.values() if len(prs) > 1]
    if forked:
        return "%s stand on the same branch, and a stack of GitHub's is one chain" % ", ".join("#%s" % pr for pr in forked[0])
    stacks = {m["native"] for m in found if m["native"] is not None}
    if len(stacks) > 1:
        return "its pull requests are in %d stacks of GitHub's (%s)" % (len(stacks), ", ".join(str(n) for n in sorted(stacks)))
    natives = [m["native"] is not None for m in found]
    if True in natives and False in natives[: len(natives) - natives[::-1].index(True)]:
        outside = next(m for m in found if m["native"] is None)
        return "#%s, below members of a stack of GitHub's, is in none, and GitHub adds pull requests on a stack's top only" % outside["pr"]
    return None


def plan(owner, name, number, below=True, whole=False):
    """{"stack": {"base", "members"}} for a pull request in a stack of several, else None.
    `below` False: the stack is the pull request and what stands on it (see `members`).
    `whole`: the plan is for landing the whole stack; one that cannot land in one merge is refused (UsageError), nothing merged."""
    found = members(owner, name, number, below)
    if len(found) < 2:
        return None
    if whole:
        why = _whole(found)
        if why:
            raise errors.UsageError("the stack cannot be landed whole, nothing merged: " + why)
    bottom = min(found, key=lambda m: m["depth"])
    return {"stack": {"base": bottom["base"], "members": found}}


def make_native(owner, name, found):
    """Make the chain one of GitHub's stacks: create it, or add the members above the bottom ones already in one.
    Its number. GitHub starts the full CI of each pull request added."""
    chain = sorted(found, key=lambda m: m["depth"])
    numbers = [m["native"] for m in chain if m["native"] is not None]
    added = [m["pr"] for m in chain if m["native"] is None]
    if not numbers:
        made = http.rest("POST", "/repos/%s/%s/stacks" % (owner, name), {"pull_requests": added})
    elif added:
        made = http.rest("POST", "/repos/%s/%s/stacks/%s/add" % (owner, name, numbers[0]), {"pull_requests": added})
    else:
        return numbers[0]
    number = made.get("number") if isinstance(made, dict) else None
    if number is None:
        raise errors.ApiError("GitHub answered no stack number making %s a stack" % ", ".join("#%s" % pr for pr in added))
    return number


def late(owner, name, found, top_sha):
    """The members whose head the top's head does not hold: [pr]."""
    missing = []
    for member in found:
        if member["sha"] == top_sha:
            continue
        compared = http.rest("GET", "/repos/%s/%s/compare/%s...%s" % (owner, name, member["sha"], top_sha))
        if not isinstance(compared, dict) or compared.get("behind_by") != 0:
            missing.append(member["pr"])
    return missing
