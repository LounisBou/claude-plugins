"""Pull request reads, plus opening and merging one."""

import base64
import binascii
import calendar
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from urllib.parse import quote

from . import attribution, bodies, cache, errors, fmt, forge, http, meta, related, repo, stack, writing


def _current_branch():
    return subprocess.run(
        ["git", "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True, check=False
    ).stdout.strip()


def auth_check(args):
    return http.rest("GET", "/user")


def pr_get(args):
    owner, name = repo.owner_repo()
    if args.pr is not None:
        if args.branch:
            raise errors.UsageError("pass either --pr or --branch, not both")
        try:
            pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, args.pr))
        except errors.NotFound:
            raise errors.NotFound("no pull request #%s in %s/%s" % (args.pr, owner, name))
        # The same shape as for a branch, so every formatter reads both alike.
        return [pull]
    branch = args.branch or _current_branch()
    if not branch:
        raise errors.UsageError("cannot determine the branch; pass --branch")
    return http.rest(
        "GET", "/repos/%s/%s/pulls?head=%s:%s" % (owner, name, owner, quote(branch, safe=""))
    )


def pr_list(args):
    owner, name = repo.owner_repo()
    return http.rest("GET", "/repos/%s/%s/pulls?state=open" % (owner, name), paginate=True)


# The most open pull requests the panel reads, newest first, in one query.
_PANEL_PRS = 100

_PANEL_QUERY = """
query($owner:String!, $name:String!, $first:Int!) {
  repository(owner:$owner, name:$name) {
    pullRequests(states:OPEN, first:$first, orderBy:{field:CREATED_AT, direction:DESC}) {
      nodes {
        number title url isDraft
        comments { totalCount }
        reviewThreads(first:100) { nodes { comments { totalCount } } }
        commits(last:1) {
          nodes {
            commit {
              statusCheckRollup {
                state
                contexts(first:100) {
                  pageInfo { hasNextPage }
                  nodes {
                    __typename
                    ... on CheckRun { name status conclusion }
                    ... on StatusContext { context state }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
"""

# A completed check run that did not pass, in the ready guard's words (fmt.gate_ci): anything but these.
_PANEL_PASSING = ("SUCCESS", "NEUTRAL", "SKIPPED")
_PANEL_ROLLUP = {"SUCCESS": "SUCCESS", "FAILURE": "FAILURE", "ERROR": "FAILURE", "PENDING": "PENDING", "EXPECTED": "PENDING"}


def _panel_failed(contexts):
    failed = []
    for node in contexts:
        if not isinstance(node, dict):
            continue
        if node.get("__typename") == "CheckRun":
            if node.get("status") == "COMPLETED" and node.get("conclusion") not in _PANEL_PASSING:
                failed.append(node.get("name") or "?")
        elif node.get("state") in ("FAILURE", "ERROR") and not forge.is_readiness(node.get("context")):
            failed.append(node.get("context") or "?")
    return failed


def _panel_unproven(contexts, draft):
    """Whether a check run proved nothing, as the ready guard reads it: skipped, and neutral on a draft."""
    unproven = ("SKIPPED", "NEUTRAL") if draft else ("SKIPPED",)
    return any(
        isinstance(n, dict) and n.get("__typename") == "CheckRun" and n.get("status") == "COMPLETED"
        and n.get("conclusion") in unproven
        for n in contexts
    )


def _panel_row(pull):
    commits = (pull.get("commits") or {}).get("nodes") or []
    commit = (commits[0] if commits else None) or {}
    rollup = (commit.get("commit") or {}).get("statusCheckRollup") or {}
    threads = (pull.get("reviewThreads") or {}).get("nodes") or []
    contexts = (rollup.get("contexts") or {}).get("nodes") or []
    # No rollup: CI has not reported on the head yet, PENDING as the ready guard reads it. A state
    # this table does not know reads "?"; a green rollup holding a run that proved nothing is PENDING.
    # The gate's copies on the forge (readiness/) are no CI: the state is read without them (_ci_rollup),
    # and a head that holds nothing else has no CI yet.
    state = _ci_rollup(rollup) if rollup else None
    ci = "PENDING" if state is None else _PANEL_ROLLUP.get(state, "?")
    if ci == "SUCCESS" and _panel_unproven(contexts, bool(pull.get("isDraft"))):
        ci = "PENDING"
    return {
        "number": pull.get("number"),
        "title": pull.get("title") or "",
        "url": pull.get("url") or "",
        "draft": bool(pull.get("isDraft")),
        "comments": ((pull.get("comments") or {}).get("totalCount") or 0)
        + sum(((t or {}).get("comments") or {}).get("totalCount") or 0 for t in threads),
        "ci": ci,
        "failed": _panel_failed(contexts) if ci == "FAILURE" else [],
    }


# The reconciler's listing: what its fingerprint of each open pull request reads, the gate's copies on the forge at
# its head (the commit statuses, their creator) and the account that reads, and the quota left, in one GraphQL query
# lighter than the pane's (no comments, no checks: the gate reads those once something changed).
_RECONCILE_QUERY = """
query($owner:String!, $name:String!, $first:Int!) {
  rateLimit { remaining resetAt cost }
  viewer { login }
  repository(owner:$owner, name:$name) {
    isArchived
    pullRequests(states:OPEN, first:$first, orderBy:{field:CREATED_AT, direction:DESC}) {
      nodes {
        number isDraft headRefOid baseRefName mergeable mergeStateStatus
        author { login }
        labels(first:20) { nodes { name } }
        commits(last:1) { totalCount nodes { commit {
          statusCheckRollup { state contexts(first:100) { pageInfo { hasNextPage } nodes {
            __typename ... on CheckRun { status conclusion } ... on StatusContext { context state }
          } } }
          status { contexts { context state description creator { login } } }
        } } }
      }
    }
  }
}
"""


# A completed check run that failed, as GitHub's rollup counts it; a status's states that fail or wait.
_ROLLUP_FAILED = ("FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE")
_STATUS_FAILED = ("FAILURE", "ERROR")
_STATUS_WAITING = ("PENDING", "EXPECTED")


def _ci_rollup(rollup):
    """The head's CI rollup without the gate's copies on the forge (forge.PREFIX): GitHub's own state when it holds
    none of them; otherwise the state of the other contexts, failed over waiting over passed, None when none is left.
    A context list truncated by the page (hasNextPage) is never recomputed: GitHub's own state is kept, which may show
    a false readiness/ failure, but never hides a real one past the page."""
    contexts = rollup.get("contexts") or {}
    nodes = [n for n in (contexts.get("nodes") or []) if isinstance(n, dict)]
    truncated = bool((contexts.get("pageInfo") or {}).get("hasNextPage"))
    if truncated or not any(n.get("__typename") == "StatusContext" and forge.is_readiness(n.get("context")) for n in nodes):
        return rollup.get("state")
    states = []
    for n in nodes:
        if n.get("__typename") == "CheckRun":
            done = n.get("status") == "COMPLETED"
            states.append("FAILURE" if done and n.get("conclusion") in _ROLLUP_FAILED else "SUCCESS" if done else "PENDING")
        elif not forge.is_readiness(n.get("context")):
            state = n.get("state")
            states.append("FAILURE" if state in _STATUS_FAILED else "PENDING" if state in _STATUS_WAITING else "SUCCESS")
    for state in ("FAILURE", "PENDING", "SUCCESS"):
        if state in states:
            return state
    return None


def _reconcile_row(pull):
    commits = (pull.get("commits") or {}).get("nodes") or []
    commit = ((commits[0] if commits else None) or {}).get("commit") or {}
    rollup = commit.get("statusCheckRollup") or {}
    contexts = (commit.get("status") or {}).get("contexts") or []
    return {
        "number": pull.get("number"),
        "draft": bool(pull.get("isDraft")),
        # The reconciler writes only on the viewer's own; empty for a deleted account.
        "author": (pull.get("author") or {}).get("login") or "",
        "head": (pull.get("headRefOid") or "").lower(),
        "base": pull.get("baseRefName") or "",
        "labels": [(n or {}).get("name") or "" for n in ((pull.get("labels") or {}).get("nodes") or [])],
        # Kept for a head no gate reads here, whose records a later head may carry.
        "commits": (pull.get("commits") or {}).get("totalCount"),
        # The CI the reconciler watches (its fingerprint, whether something runs): the gate's copies are no CI.
        "rollup": _ci_rollup(rollup),
        "statuses": [
            {
                "context": c.get("context"),
                "state": (c.get("state") or "").lower(),
                "description": c.get("description") or "",
                "creator": (c.get("creator") or {}).get("login") or "",
            }
            for c in contexts
            if isinstance(c, dict) and forge.is_readiness(c.get("context"))
        ],
        # GitHub's mergeability against the base (MERGEABLE, CONFLICTING, UNKNOWN) and its merge state: a change re-reads the gate.
        "mergeable": pull.get("mergeable"),
        "mergeState": pull.get("mergeStateStatus"),
    }


def _reconcile_listing(owner, name):
    data = http.graphql(_RECONCILE_QUERY, {"owner": owner, "name": name, "first": _PANEL_PRS})
    repository = data.get("repository") or {}
    nodes = ((repository.get("pullRequests") or {}).get("nodes")) or []
    rate = data.get("rateLimit") or {}
    return {
        "viewer": (data.get("viewer") or {}).get("login") or "",
        # An archived repository is read-only for good: the reconciler reads and posts nothing there.
        "archived": repository.get("isArchived") is True,
        "rows": [_reconcile_row(p) for p in nodes if isinstance(p, dict)],
        "rate": {"remaining": rate.get("remaining"), "resetAt": rate.get("resetAt"), "cost": rate.get("cost")},
    }


def pr_panel(args):
    """What the PR pane shows, one GraphQL query: the open pull requests, newest first, each with its
    CI verdict (the head's status check rollup), the checks that failed and its comment count.
    --reconcile: the reconciler's listing instead, {"rows", "rate"}."""
    owner, name = repo.owner_repo()
    if getattr(args, "reconcile", False):
        return _reconcile_listing(owner, name)
    data = http.graphql(_PANEL_QUERY, {"owner": owner, "name": name, "first": _PANEL_PRS})
    nodes = (((data.get("repository") or {}).get("pullRequests") or {}).get("nodes")) or []
    return [_panel_row(p) for p in nodes if isinstance(p, dict)]


def pr_status(args):
    owner, name = repo.owner_repo()
    pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, args.pr))
    if args.json or args.format:
        return pull
    # The few lines by default; the full pull request with --json, or under a --format that reads it.
    sha = (pull.get("head") or {}).get("sha") or ""
    statuses = http.rest("GET", "/repos/%s/%s/commits/%s/status" % (owner, name, sha))
    runs = _check_runs(owner, name, sha)
    args.format = "pr-summary"
    return {"pull": pull, "ci": _gate_ci(owner, name, pull, sha, statuses, (runs or {}).get("check_runs") or [])}


# GitHub's page size for the check runs of a commit, and the pages read before the gate refuses to guess.
_CHECK_RUNS_PAGE = 100
_CHECK_RUNS_PAGES = 30


def _check_runs(owner, name, sha):
    """Every check run at a head, newest suite first, as one answer ({"check_runs": [...], ...}): a head
    that a label write reruns again and again holds far more than one page, and the success the gate
    reads rests on the older ones. A read that would pass _CHECK_RUNS_PAGES pages fails, so that the
    gate never decides on a part of the runs."""
    path = "/repos/%s/%s/commits/%s/check-runs?per_page=%d" % (owner, name, sha, _CHECK_RUNS_PAGE)
    answer = http.rest("GET", path)
    runs = list(answer.get("check_runs") or [])
    total = answer.get("total_count")
    page = 1
    chunk = len(runs)
    while chunk == _CHECK_RUNS_PAGE and not (_is_count(total) and len(runs) >= total):
        if page >= _CHECK_RUNS_PAGES:
            raise errors.ApiError("more than %d check runs at %s" % (_CHECK_RUNS_PAGE * _CHECK_RUNS_PAGES, sha))
        page += 1
        more = (http.rest("GET", "%s&page=%d" % (path, page)).get("check_runs")) or []
        runs.extend(more)
        chunk = len(more)
    return dict(answer, check_runs=runs)


def _is_count(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _run_state(run):
    """A workflow run's conclusion once it finished, else its status; "rerun" while a run started
    again goes (its run id is kept, its earlier attempt may have failed)."""
    if run.get("status") == "completed":
        return run.get("conclusion")
    attempt = run.get("run_attempt")
    if run.get("status") in fmt.ACTIVE and isinstance(attempt, int) and not isinstance(attempt, bool) and attempt > 1:
        return fmt.RERUN
    return run.get("status")


def _suite_workflows(owner, name, sha):
    """The workflow of each check suite at a head, {suite id as a string: workflow
    id}, its workflow run, {suite id as a string: run id}, and that run's state,
    {suite id as a string: its conclusion once finished, else its status (_run_state)}, from the Actions
    runs, and the workflow file of each, {suite id as a string: its path}. (None, None, None, None) when the call
    fails: the gate then counts every run rather than guess which belong together."""
    try:
        data = http.rest("GET", "/repos/%s/%s/actions/runs?head_sha=%s&per_page=100" % (owner, name, sha))
    except errors.GhError as exc:
        print("error: cannot read the Actions runs of %s: %s" % (sha, exc.message), file=sys.stderr)
        return None, None, None, None
    except OSError as exc:
        print("error: cannot read the Actions runs of %s: %s" % (sha, exc), file=sys.stderr)
        return None, None, None, None
    placed = [
        run
        for run in (data or {}).get("workflow_runs") or []
        if run.get("check_suite_id") is not None and run.get("workflow_id") is not None
    ]
    workflows = {str(run["check_suite_id"]): run["workflow_id"] for run in placed}
    suite_runs = {str(run["check_suite_id"]): run.get("id") for run in placed}
    states = {str(run["check_suite_id"]): _run_state(run) for run in placed}
    # Only the runs of a pull_request event: a push at the same head names its checks alike, and fails for its own reasons.
    paths = {str(run["check_suite_id"]): run.get("path") for run in placed if run.get("event") == "pull_request"}
    return workflows, suite_runs, states, paths


_PLAN_REFUSAL = "upgrade to github pro"


def _feature_absent(exc):
    """Whether GitHub refused a read because the repository's plan has no such feature (a 403 « Upgrade
    to GitHub Pro » on a private repository of the free plan): the feature does not exist, so it requires
    nothing. Any other refusal is a failure of the read."""
    return isinstance(exc, errors.AuthError) and _PLAN_REFUSAL in exc.message.lower()


def _read_once(reads, owner, name, path, **kw):
    """A read of the repository, answered from `reads` when this computation made it already: the base
    branch and its rules are read by the stacked test and by the required checks alike. A read that
    fails is not kept."""
    key = (path, bool(kw.get("paginate")))
    if key not in reads:
        reads[key] = http.rest("GET", "/repos/%s/%s/%s" % (owner, name, path), **kw)
    return reads[key]


def _required_checks(owner, name, base, reads=None):
    """(contexts, unverified): the status check contexts the base branch requires, from its
    rulesets and its branch protection, read apart, and the reads that failed. A check GitHub
    has not created yet at a head is in neither list of runs, so only this names it. No contexts
    and nothing unverified when the pull request names no base. A read the plan refuses (the feature
    does not exist for the repository) requires nothing and is not unverified. Any other failed read
    says why on stderr and is named in unverified, one entry per read: the gate never reads green over
    it, and the contexts the other read gave are kept. `reads` is what the computation read already."""
    reads = {} if reads is None else reads
    if not base:
        return set(), []
    branch = quote(base, safe="")
    unverified = []

    def read(what, path, **kw):
        try:
            return _read_once(reads, owner, name, path, **kw)
        except (errors.GhError, OSError) as exc:
            if _feature_absent(exc):
                return None
            why = exc.message if isinstance(exc, errors.GhError) else exc
            print("error: cannot read the checks %s requires: %s" % (base, why), file=sys.stderr)
            unverified.append("%s of %s: %s" % (what, base, why))
            return None

    rules = read("rulesets", "rules/branches/%s" % branch, paginate=True) or []
    protection = (read("branch protection", "branches/%s" % branch) or {}).get("protection") or {}
    required = set()
    for rule in rules:
        if isinstance(rule, dict) and rule.get("type") == "required_status_checks":
            checks = (rule.get("parameters") or {}).get("required_status_checks") or []
            required |= {c.get("context") for c in checks if isinstance(c, dict) and c.get("context")}
    status = protection.get("required_status_checks") or {}
    required |= {c for c in status.get("contexts") or [] if isinstance(c, str) and c}
    required |= {c.get("context") for c in status.get("checks") or [] if isinstance(c, dict) and c.get("context")}
    return required, unverified


def _base(pull):
    return (pull.get("base") or {}).get("ref") or ""


def _no_ci(owner, name, pull, statuses, runs, required, unverified):
    """Whether the repository has no CI configured, read only when the head has no check and no status:
    no active Actions workflow, no check the base requires, and no check run nor status on the default
    branch's head. A head with no check in a repository that has CI is a CI not started yet; any read
    that fails says why on stderr and reads as CI configured, so the gate keeps waiting on it."""
    if runs or ((statuses or {}).get("statuses") or []) or required or unverified:
        return False
    default = ((pull.get("base") or {}).get("repo") or {}).get("default_branch") or ""
    if not default:
        return False
    branch = quote(default, safe="")
    try:
        workflows = (http.rest("GET", "/repos/%s/%s/actions/workflows?per_page=100" % (owner, name)) or {}).get("workflows") or []
        if any(isinstance(w, dict) and w.get("state") == "active" for w in workflows):
            return False
        checked = http.rest("GET", "/repos/%s/%s/commits/%s/check-runs?per_page=1" % (owner, name, branch)) or {}
        if checked.get("total_count") or checked.get("check_runs"):
            return False
        status = http.rest("GET", "/repos/%s/%s/commits/%s/status" % (owner, name, branch)) or {}
        return not (forge.without_readiness(status).get("statuses") or [])
    except (errors.GhError, OSError) as exc:
        why = exc.message if isinstance(exc, errors.GhError) else exc
        print("error: cannot read whether %s/%s has CI: %s" % (owner, name, why), file=sys.stderr)
        return False


_DRAFT_READ = re.compile(r"pull_request\.draft")
# How long a pull request stays untouched, with nothing at its head, before its head is read as one no workflow starts on.
_UNSTARTED_SECONDS = 600


def _now():
    """The clock in seconds, which a fixture run sets (GH_NOW)."""
    fixed = os.environ.get("GH_NOW") if os.environ.get("GH_FIXTURES") else None
    return float(fixed) if fixed else time.time()


def _unstarted(pull, statuses, runs, required, unverified, suite_runs):
    """Whether no workflow starts on this head, in a repository that has CI: a pull request out of draft, no check,
    no status, no Actions run and no check the base requires at its head, and nothing touched it for ten minutes
    (`updated_at`, which every push moves). Workflows held to other paths never report there (seen 2026-12-01:
    two pull requests of five in one repository), and the gate waited on them for ever. A draft is left to the
    gate's own undraft, and a read that failed keeps the wait."""
    if pull.get("draft") or runs or ((statuses or {}).get("statuses") or []) or required or unverified or suite_runs is None or suite_runs:
        return False
    try:
        updated = time.strptime(str(pull.get("updated_at")), "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return False
    return _now() - calendar.timegm(updated) >= _UNSTARTED_SECONDS


_CALLED_WORKFLOW = re.compile(r"^\s*uses:\s*\./(\.github/workflows/[^\s#'\"]+)", re.M)
_FAILING = ("failure", "timed_out", "startup_failure", "action_required")


def _workflow_text(owner, name, path, sha, texts):
    """A workflow file at the head, or None when it cannot be read; each is read once."""
    if path not in texts:
        try:
            answer = http.rest("GET", "/repos/%s/%s/contents/%s?ref=%s" % (owner, name, quote(path, safe="/"), sha))
            raw = answer.get("content") if isinstance(answer, dict) else None
            texts[path] = base64.b64decode(raw).decode("utf-8") if isinstance(raw, str) else None
        except (errors.GhError, OSError, ValueError):
            texts[path] = None
    return texts[path]


def _job_block(text, key):
    """The lines of the job `key` of a workflow file, under its `jobs:` (its key line to the next line of its level), or None."""
    lines = text.splitlines()
    first = next((at for at, line in enumerate(lines) if re.match(r"^jobs:\s*$", line)), len(lines))
    for at in range(first + 1, len(lines)):
        found = re.match(r"^(\s+)%s:\s*$" % re.escape(key), lines[at])
        if found:
            block = []
            for after in lines[at + 1:]:
                if after.strip() and len(after) - len(after.lstrip()) <= len(found.group(1)):
                    break
                block.append(after)
            return "\n".join(block)
    return None


def _draft_failed(owner, name, sha, check_runs, failed, paths):
    """Whether every failed check of a draft's head fails because it is a draft: its job reads the draft state
    (github.event.pull_request.draft), or the reusable workflow it calls does. Read from the workflow files, never
    guessed from a name: a failure whose workflow, job or file cannot be read is a failure of its own."""
    suites = {}
    for run in check_runs:
        if run.get("status") == "completed" and run.get("conclusion") in _FAILING and run.get("name") in failed:
            suites.setdefault(str((run.get("check_suite") or {}).get("id")), []).append(run.get("name") or "")
    # Every failure is one of these runs, by name: a status, or a run of another event, that failed is a failure of its own.
    if not suites or not set(failed) <= {check for names in suites.values() for check in names}:
        return False
    texts = {}
    for suite, names in suites.items():
        path = (paths or {}).get(suite)
        text = _workflow_text(owner, name, path, sha, texts) if path else None
        if text is None:
            return False
        for check in names:
            if not _reads_draft(owner, name, sha, text, check, texts):
                return False
    return True


def _reads_draft(owner, name, sha, text, check, texts):
    """Whether the job of a check, in its workflow's text, reads the draft state, or the job of the reusable workflow it calls does."""
    job, _, called_job = check.partition(" / ")
    block = _job_block(text, job)
    if block is None:
        return False
    if _DRAFT_READ.search(block):
        return True
    called = _CALLED_WORKFLOW.search(block)
    callee = _workflow_text(owner, name, called.group(1), sha, texts) if called and called_job else None
    callee_block = _job_block(callee, called_job) if callee else None
    return bool(callee_block and _DRAFT_READ.search(callee_block))


def _draft_skipped(owner, name, sha, check_runs, paths):
    """Whether a check skipped at a draft's head is a job that reads the draft state: its workflow holds CI back on a
    draft. One such job is enough, as those that need it are skipped without reading anything."""
    texts = {}
    for run in check_runs:
        if run.get("conclusion") == "skipped":
            path = (paths or {}).get(str((run.get("check_suite") or {}).get("id")))
            text = _workflow_text(owner, name, path, sha, texts) if path else None
            if text is not None and _reads_draft(owner, name, sha, text, run.get("name") or "", texts):
                return True
    return False


def _gate_ci(owner, name, pull, sha, statuses, runs, reads=None):
    """CI at the head as the ready guard reads it (fmt.gate_ci), the checks the base requires and whether
    the repository has no CI at all read beside it. The gate's own copies on the forge (forge.PREFIX) are no CI."""
    statuses = forge.without_readiness(statuses)
    workflows, suite_runs, states, paths = _suite_workflows(owner, name, sha)
    required, unverified = _required_checks(owner, name, _base(pull), reads)
    no_ci = _no_ci(owner, name, pull, statuses, runs, required, unverified)
    unstarted = not no_ci and _unstarted(pull, statuses, runs, required, unverified, suite_runs)
    ci = fmt.gate_ci(statuses, runs, bool(pull.get("draft")), workflows, suite_runs, required, unverified, no_ci or unstarted, states)
    if unstarted and ci["result"] == "NONE":
        ci["unstarted"] = True
    # A draft whose only failures are the draft state's own (a job that fails on a draft): said only then, so the other answers are as they were.
    if pull.get("draft") and ci["result"] == "FAILURE" and _draft_failed(owner, name, sha, runs, ci["failed"], paths):
        ci["draft_failed"] = True
    # CI held by checks skipped as a draft: another check of the head may have passed (an always() job), which alone would read as CI run.
    if pull.get("draft") and ci["result"] == "PENDING" and ci["skipped"] and not (ci["running"] or ci["unverified"]) and _draft_skipped(owner, name, sha, runs, paths):
        ci["draft_skipped"] = True
    return ci


def _stacked(owner, name, pull, reads):
    """Whether the pull request is stacked: its base is the head branch of another open pull request of
    the repository, and no long-lived branch: neither the default branch nor one under branch protection or a
    ruleset (main, develop, staging and their kind, which a release pull request heads too). A read that fails
    says why on stderr and reads as not stacked: the gate then asks what the bottom pull request needs, the most."""
    base = _base(pull)
    if not base or base == ((pull.get("base") or {}).get("repo") or {}).get("default_branch"):
        return False
    branch = quote(base, safe="")
    try:
        pulls = http.rest(
            "GET", "/repos/%s/%s/pulls?state=open&head=%s&per_page=100" % (owner, name, quote(owner + ":" + base, safe=""))
        )
        number = pull.get("number")
        if not any(isinstance(p, dict) and p.get("number") != number for p in pulls or []):
            return False
        if (_read_once(reads, owner, name, "branches/%s" % branch) or {}).get("protected"):
            return False
        return not stack.rules_or_none(lambda: _read_once(reads, owner, name, "rules/branches/%s" % branch, paginate=True))
    except (errors.GhError, OSError) as exc:
        why = exc.message if isinstance(exc, errors.GhError) else exc
        print("error: cannot read whether %s is a stacked base: %s" % (base, why), file=sys.stderr)
        return False


def pr_checks(args):
    owner, name = repo.owner_repo()
    pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, args.pr))
    sha = (pull.get("head") or {}).get("sha", "")
    # The gate's own copies on the forge (forge.PREFIX) are no CI.
    statuses = forge.without_readiness(http.rest("GET", "/repos/%s/%s/commits/%s/status" % (owner, name, sha)))
    runs = _check_runs(owner, name, sha)
    workflows, suite_runs, states, _ = _suite_workflows(owner, name, sha)
    required, unverified = _required_checks(owner, name, _base(pull))
    check_runs = runs.get("check_runs", [])
    return {
        "no_ci": _no_ci(owner, name, pull, statuses, check_runs, required, unverified),
        "statuses": statuses,
        "check_runs": runs.get("check_runs", []),
        "draft": bool(pull.get("draft")),
        "workflows": workflows,
        "workflow_runs": suite_runs,
        "workflow_states": states,
        "required": sorted(required),
        "unverified": unverified,
    }


with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "core", "readiness.json"), encoding="utf-8") as _fh:
    _LIGHT = json.load(_fh)["light"]
_LIGHT_APART = [re.compile(pattern) for pattern in _LIGHT["apart"]]
# The most files GitHub lists for a pull request on one page: one with more is counted whole.
_PR_FILES_PAGE = 100


def _light_changed(owner, name, pull):
    """The lines a pull request's diff changes, additions and deletions together, as the light lane of
    core's readiness contract counts them (`light`): outside its tests and lock files. A diff that fits
    whole is counted whole, with no further read; a larger one is read file by file, one page. Counted
    whole too when it holds more files than a page or the files cannot be read. None when the pull
    request says no size."""
    additions, deletions = pull.get("additions"), pull.get("deletions")
    if not isinstance(additions, int) or not isinstance(deletions, int):
        return None
    total = additions + deletions
    files = pull.get("changed_files")
    if total <= _LIGHT["lines"] or not isinstance(files, int) or files > _PR_FILES_PAGE:
        return total
    try:
        listed = http.rest("GET", "/repos/%s/%s/pulls/%s/files?per_page=%d" % (owner, name, pull.get("number"), _PR_FILES_PAGE))
    except errors.GhError:
        return total
    if not isinstance(listed, list) or len(listed) != files:
        return total
    counted = 0
    for entry in listed:
        path = str(entry.get("filename") or "")
        if not any(apart.search(path) for apart in _LIGHT_APART):
            counted += int(entry.get("additions") or 0) + int(entry.get("deletions") or 0)
    return counted


def _viewer():
    """The login of the token's account, "" when it cannot be read. Asked once per token and kept in rest-cache
    under the /user URL and the token's digest: the login alone, a failed read not at all."""
    key = "%s/user#%s" % (http.API, hashlib.sha256(http.token().encode()).hexdigest())
    entry = cache.get(key)
    if entry:
        return entry["body"]
    try:
        login = (http.rest("GET", "/user") or {}).get("login") or ""
        if login:
            cache.put(key, None, login)
    except (errors.GhError, OSError) as exc:
        why = exc.message if isinstance(exc, errors.GhError) else exc
        print("error: cannot read the token's account: %s" % why, file=sys.stderr)
        return ""
    return login


# GitHub lists at most this many commits of a pull request.
_COMMITS_LISTED_MAX = 250


def _pull_commits(owner, name, number):
    return http.rest("GET", "/repos/%s/%s/pulls/%s/commits" % (owner, name, number), paginate=True)


def _unread_commits(listed, pull):
    """How many commits of the pull request the listing leaves out: GitHub lists at most 250 of them."""
    total = pull.get("commits") if isinstance(pull, dict) else None
    return total - len(listed) if isinstance(total, int) and total > len(listed) else 0


def pr_gate(args):
    owner, name = repo.owner_repo()
    try:
        pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, args.pr))
    except errors.NotFound:
        raise errors.NotFound("no pull request #%s in %s/%s" % (args.pr, owner, name))
    sha = (pull.get("head") or {}).get("sha") or ""
    if not _FULL_SHA.fullmatch(sha):
        raise errors.ApiError("pull request %s has no head sha" % args.pr)
    state = "merged" if pull.get("merged_at") else pull.get("state", "")
    gate = {
        "repo": ("%s/%s" % (owner, name)).lower(),
        "pr": pull.get("number", args.pr),
        "state": state,
        "draft": bool(pull.get("draft")),
        "head": sha.lower(),
        "labels": [label.get("name", "") for label in pull.get("labels") or []],
    }
    if args.head_only:
        return gate
    statuses = http.rest("GET", "/repos/%s/%s/commits/%s/status" % (owner, name, sha))
    runs = _check_runs(owner, name, sha)
    reads = {}
    gate.update(
        {
            # The pull request's commit count at this head, read in the same answer as the head.
            "commits": pull.get("commits"),
            # The title, whose type a feature is told by: the light lane's `except`.
            "title": pull.get("title") or "",
            "base": _base(pull),
            "stacked": _stacked(owner, name, pull, reads),
            "ci": _gate_ci(owner, name, pull, sha, statuses, (runs or {}).get("check_runs") or [], reads),
        }
    )
    changed = _light_changed(owner, name, pull)
    if changed is not None:
        gate["changed"] = changed
    # The commits of base..head that carry a Claude or Anthropic author, committer or trailer: a pull request owes none.
    # Commits the listing leaves out cannot be read: the gate names them unverified, never clean.
    commits = _pull_commits(owner, name, args.pr)
    listed = attribution.found(commits)
    unread = _unread_commits(commits, pull)
    if unread:
        listed.append("unverified: %d of %d commits not listed" % (unread, pull["commits"]))
    if listed:
        gate["attribution"] = listed
    # Whether the pull request is the reader's own, which the module's unasked writes need: absent when unread.
    author = (pull.get("user") or {}).get("login")
    viewer = _viewer() if author else ""
    if viewer:
        gate["mine"] = author == viewer
    # GitHub's mergeability of the head against its base, as the pull request answers it: null while GitHub computes it.
    # Carried only when the answer holds the field, so an answer without it is not read as still computing.
    for key in ("mergeable", "mergeable_state"):
        if key in pull:
            gate[key] = pull[key]
    return gate


# The most files GitHub lists for a commit on one page: a commit that reaches it may hold more.
_COMMIT_FILES_MAX = 300
# The most commits of a pull request read on one page: one that reaches it may hold more.
_PR_COMMITS_MAX = 100
_HUNK_HEADER = re.compile(r"^@@ [^@]* @@.*$", re.M)


def diff_fingerprint(files):
    """The fingerprint of one commit's diff, as GitHub lists its files: the same diff gives the
    same value wherever its hunks stand and in whatever order its files come, as
    `git patch-id --stable` does, but whitespace counts. A file whose patch GitHub leaves out
    (a binary, a diff too large) counts by its blob. None when it changes no file."""
    parts = []
    for entry in files:
        patch = entry.get("patch")
        body = _HUNK_HEADER.sub("@@", patch) if isinstance(patch, str) else "blob " + str(entry.get("sha") or "")
        head = "%s %s %s" % (entry.get("status") or "", entry.get("previous_filename") or "", entry.get("filename") or "")
        # The mode of a file, where the listing holds it: a chmod leaves the patch and the blob as they are.
        if entry.get("mode"):
            head += " " + str(entry["mode"])
        parts.append(hashlib.sha256((head + "\n" + body).encode("utf-8")).hexdigest())
    if not parts:
        return None
    return hashlib.sha256("\n".join(sorted(parts)).encode("utf-8")).hexdigest()


# The most files GitHub lists for a comparison, on its first page only: one that reaches it may hold more.
_COMPARE_FILES_MAX = 300


def _pull_diff_fingerprint(owner, name, pr, head):
    """The fingerprint of the pull request's own diff at a head: the files of base...head, the
    changes since the merge base, with the mode each file holds at the head, fingerprinted as
    `diff_fingerprint` does. Unlike the commits' fingerprint it holds across a merge of the base into the branch, and changes with any change
    of what the pull request alters."""
    pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, pr))
    base = (pull.get("base") or {}).get("ref") if isinstance(pull, dict) else None
    if not isinstance(base, str) or not base:
        raise errors.ApiError("pull request %s has no base branch" % pr)
    # The comparison pages its commits, not its files: they all stand on the first page, up to the cap.
    comparison = http.rest("GET", "/repos/%s/%s/compare/%s...%s?per_page=1" % (owner, name, quote(base, safe="/"), head))
    files = comparison.get("files") if isinstance(comparison, dict) else None
    if not isinstance(files, list):
        raise errors.ApiError("the comparison of %s with %s lists no files" % (base, head[:7]))
    if len(files) >= _COMPARE_FILES_MAX:
        raise errors.ApiError("the comparison of %s with %s reaches %d files, more may be left out" % (base, head[:7], len(files)))
    # The comparison holds no file mode: a chmod leaves its patches and blobs as they are. The tree at the head does.
    tree = http.rest("GET", "/repos/%s/%s/git/trees/%s?recursive=1" % (owner, name, head))
    entries = tree.get("tree") if isinstance(tree, dict) else None
    if not isinstance(entries, list) or tree.get("truncated"):
        raise errors.ApiError("the tree of %s lists no complete files, the modes cannot be read" % head[:7])
    modes = {entry.get("path"): entry.get("mode") for entry in entries if isinstance(entry, dict)}
    listed = []
    for entry in files:
        mode = modes.get(entry.get("filename"))
        if entry.get("status") != "removed" and not mode:
            raise errors.ApiError("%s has no mode in the tree of %s" % (entry.get("filename"), head[:7]))
        listed.append(dict(entry, mode=mode) if mode else entry)
    return hashlib.sha256((diff_fingerprint(listed) or "empty").encode("utf-8")).hexdigest()


def pr_fingerprint(args):
    """The fingerprint of the pull request's own commits at a head: the k commits ending at that
    head along first parents, k the pull request's commit count (or --count), each by its diff,
    in order. A rewrite below them (a rebase, a parent branch rewritten) leaves it as it is.
    A merge met refuses, unless --merges: then the head is told by the pull request's diff, which
    a merge of the base into the branch leaves as it is when it changes nothing of the pull
    request's files (`diff`, answered with --merges for every head, `fingerprint` left out
    when a merge was met)."""
    if not _FULL_SHA.fullmatch(args.head):
        raise errors.UsageError("the head must be the full 40-character sha, got: %s" % args.head)
    owner, name = repo.owner_repo()
    count = args.count
    if count is None:
        commits = http.rest("GET", "/repos/%s/%s/pulls/%s/commits?per_page=%d" % (owner, name, args.pr, _PR_COMMITS_MAX))
        count = len(commits) if isinstance(commits, list) else 0
        if count >= _PR_COMMITS_MAX:
            raise errors.ApiError("pull request %s has %d commits or more" % (args.pr, _PR_COMMITS_MAX))
    if not 0 < count < _PR_COMMITS_MAX:
        raise errors.ApiError("pull request %s counts %d commits" % (args.pr, count))
    prints = []
    sha = args.head.lower()
    for _ in range(count):
        if not sha:
            raise errors.ApiError("%s has fewer than %d commits along its first parents" % (args.head[:7], count))
        commit = http.rest("GET", "/repos/%s/%s/commits/%s" % (owner, name, sha))
        parents = [p.get("sha", "") for p in commit.get("parents") or []] if isinstance(commit, dict) else []
        files = commit.get("files") if isinstance(commit, dict) else None
        if not isinstance(files, list):
            raise errors.ApiError("commit %s lists no files" % sha[:7])
        if len(parents) > 1:
            if not args.merges:
                raise errors.ApiError("commit %s is a merge" % sha[:7])
            return {"head": args.head.lower(), "commits": count, "diff": _pull_diff_fingerprint(owner, name, args.pr, args.head.lower())}
        if len(files) >= _COMMIT_FILES_MAX:
            raise errors.ApiError("commit %s reaches %d files, more may be left out" % (sha[:7], len(files)))
        prints.append(diff_fingerprint(files) or "empty")
        sha = parents[0].lower() if parents else ""
    fingerprint = hashlib.sha256("\n".join(reversed(prints)).encode("utf-8")).hexdigest()
    answer = {"head": args.head.lower(), "commits": count, "fingerprint": fingerprint}
    if args.merges:
        # A head with no merge keeps its carry as it was whatever the comparison answers: the diff is
        # left out, and a head compared by it then reads as having none.
        try:
            answer["diff"] = _pull_diff_fingerprint(owner, name, args.pr, args.head.lower())
        except errors.GhError:
            pass
    return answer


def pr_diff(args):
    owner, name = repo.owner_repo()
    result = http.rest(
        "GET",
        "/repos/%s/%s/pulls/%s" % (owner, name, args.pr),
        accept="application/vnd.github.v3.diff",
    )
    # A diff media type always answers in plain text. Anything else means the
    # response was not what was asked for, and an empty diff would read as
    # "no changes" rather than as a failure.
    if not isinstance(result, str):
        raise errors.ApiError("expected a plain-text diff, got %s" % type(result).__name__)
    return {"diff": result}


def pr_files(args):
    owner, name = repo.owner_repo()
    return http.rest("GET", "/repos/%s/%s/pulls/%s/files" % (owner, name, args.pr), paginate=True)


def pr_commits(args):
    owner, name = repo.owner_repo()
    return http.rest("GET", "/repos/%s/%s/pulls/%s/commits" % (owner, name, args.pr), paginate=True)


def file_at_ref(args):
    owner, name = repo.owner_repo()
    data = http.rest(
        "GET",
        "/repos/%s/%s/contents/%s?ref=%s"
        % (owner, name, quote(args.path, safe="/"), quote(args.ref, safe="")),
    )
    # A directory path makes this endpoint answer with a JSON array, not an object.
    if not isinstance(data, dict):
        raise errors.UsageError("%s is a directory, not a file" % args.path)

    raw = data.get("content") or ""
    binary = False
    if data.get("encoding") == "base64":
        try:
            payload = base64.b64decode(raw)
        except (ValueError, binascii.Error) as exc:
            raise errors.ApiError("cannot decode %s: %s" % (args.path, exc))
        try:
            raw = payload.decode("utf-8")
        except UnicodeDecodeError:
            # Do not decode with "replace": that turns a binary file into
            # replacement characters, exits 0 and looks like a successful read
            # while the content is destroyed. Hand back the base64 and say so.
            raw = base64.b64encode(payload).decode("ascii")
            binary = True
    return {"path": args.path, "ref": args.ref, "content": raw, "binary": binary}


def pr_create(args):
    owner, name = repo.owner_repo()
    payload = {
        "title": args.title,
        "head": args.head or _current_branch(),
        "base": args.base,
        "body": bodies.read(args.body_file) if args.body_file else "",
    }
    if not payload["head"]:
        raise errors.UsageError("cannot determine the head branch; pass --head")
    writing.check(owner, payload["title"], payload["body"] if args.body_file else None)
    if args.draft:
        payload["draft"] = True
    created = http.rest("POST", "/repos/%s/%s/pulls" % (owner, name), payload)
    # A new pull request has no record at its head, so it is never ready: Not Ready, draft or not.
    label = None
    named = []
    if isinstance(created, dict) and created.get("number"):
        label = meta.follow_readiness(owner, name, created["number"], "not-ready")
        # The open pull requests it names under Related PRs name it in return.
        named = related.backfill(created.get("html_url", ""), payload["body"])
    if args.json or args.format:
        return created
    # One line by default; the full pull request with --json, or under a --format that reads it.
    args.format = "pr-created"
    return {"pull": created, "repo": "%s/%s" % (owner, name), "labels": [label] if label else [], "related": named}


_MERGE_POLL = 3
_FULL_SHA = re.compile(r"[0-9a-fA-F]{40}")
# What pr-merge --sha takes: exactly the 40 hex characters of a head, no trailing newline.
_MERGE_SHA = re.compile(r"[0-9a-fA-F]{40}")


_METHOD_FLAGS = (
    ("merge", "allow_merge_commit"),
    ("squash", "allow_squash_merge"),
    ("rebase", "allow_rebase_merge"),
)


def _repo_method(owner, name):
    # Without --method, the first method the repository allows, in merge, squash,
    # rebase order. A read that fails, or allows none, keeps merge: GitHub then
    # answers for it as it always did.
    try:
        info = http.rest("GET", "/repos/%s/%s" % (owner, name))
    except errors.GhError:
        return "merge"
    if not isinstance(info, dict):
        return "merge"
    for method, key in _METHOD_FLAGS:
        if info.get(key) is True:
            return method
    return "merge"


def _check_sha(args):
    # A short or malformed sha would come back from GitHub as a moved head,
    # which reads as a race rather than as a typo.
    if args.sha and not _MERGE_SHA.fullmatch(args.sha):
        raise errors.UsageError("--sha must be the full 40-character head sha")


def pr_merge(args):
    owner, name = repo.owner_repo()
    if getattr(args, "stack", False) or getattr(args, "stack_above", False):
        # The pull request is in a stack of several: the plan, nothing merged (the caller gates each member, then lands it).
        # --stack-above: only the pull request and what stands on it, none below.
        above = getattr(args, "stack_above", False)
        planned = stack.plan(owner, name, args.pr, below=not above, whole=not above)
        if planned is not None:
            return planned
    _check_sha(args)
    method = args.method or _repo_method(owner, name)
    methods = [method]
    if not args.method:
        # The flags do not say all GitHub refuses (a branch rule narrows them, a read may lack them):
        # without --method, each other method is tried once while GitHub refuses the one sent.
        methods += [other for other, _ in _METHOD_FLAGS if other != method]
    for method in methods:
        payload = {"merge_method": method}
        if args.sha:
            payload["sha"] = args.sha
        if method == "squash" and getattr(args, "commit_message", None) is not None:
            payload["commit_title"] = args.commit_title
            payload["commit_message"] = args.commit_message
        try:
            result = _merge(owner, name, args.pr, payload)
            break
        except errors.ApiError as exc:
            if method == methods[-1] or not _is_method_refusal(exc):
                raise
    # The method used travels in the output, whether the caller chose it or the repository did.
    if isinstance(result, dict):
        result["merge_method"] = method
    return result


def _land_prepare(owner, name, args):
    """Make `args.pr`, the top of a stack, the one merge that lands it, writing nothing before every check holds: the top's
    head holds every member's and the stack's base, then the top is retargeted onto the stack's base, unless the whole
    stack is already one of GitHub's, whose own merge lands every member. Answers {"below": the members below, bottom
    first, "onto": the base retargeted onto or None, "sha": the top's head, "seen": the newest check run it had before}."""
    planned = stack.plan(owner, name, args.pr, whole=True)
    found = planned["stack"]["members"] if planned else []
    top = max(found, key=lambda m: m["depth"]) if found else None
    if top is None or top["pr"] != args.pr:
        raise errors.UsageError("pull request %s tops no stack of several, nothing merged" % args.pr)
    if args.sha and top["sha"] != args.sha:
        raise errors.UsageError("the head of #%s moved: %s given, %s now, nothing merged" % (args.pr, args.sha[:7], (top["sha"] or "")[:7]))
    behind = stack.late(owner, name, found, top["sha"])
    if behind:
        raise errors.UsageError(
            "the stack cannot be landed whole, nothing merged: the head of #%s does not hold %s, pushed after it"
            % (args.pr, ", ".join("#%s" % pr for pr in behind))
        )
    base = planned["stack"]["base"]
    if stack.behind_base(owner, name, base, top["sha"]):
        raise errors.UsageError(
            "the stack cannot be landed whole, nothing merged: %s holds commits the head of #%s does not, pushed after it; "
            "bring the top up to date with %s first" % (base, args.pr, base)
        )
    below = [m["pr"] for m in sorted(found, key=lambda m: m["depth"]) if m is not top]
    landing = {"below": below, "onto": None, "sha": top["sha"], "seen": 0}
    if any(m["native"] is None for m in found):
        # Only a merge commit brings the members' own commits onto the base, by which GitHub marks them merged.
        method = args.method or _repo_method(owner, name)
        if method != "merge":
            raise errors.UsageError(
                "the stack cannot be landed in one merge, nothing merged: its top's %s would bring none of the members' "
                "commits onto %s, so GitHub would mark none merged; a merge commit does" % (method, base)
            )
        args.method = "merge"
        # GitHub marks a member below merged once its base branch is gone and it is retargeted onto the base: that
        # cascade runs only where a merged pull request's head branch is deleted.
        info = http.rest("GET", "/repos/%s/%s" % (owner, name))
        if not (isinstance(info, dict) and info.get("delete_branch_on_merge") is True):
            raise errors.UsageError(
                "the stack cannot be landed in one merge, nothing merged: %s/%s keeps the head branches of merged pull "
                "requests (delete_branch_on_merge off), so GitHub would mark none of the members below merged" % (owner, name)
            )
        landing["seen"] = _newest_check_run(owner, name, top["sha"])
        try:
            http.rest("PATCH", "/repos/%s/%s/pulls/%s" % (owner, name, args.pr), {"base": base})
        except errors.GhError as exc:
            raise errors.ApiError("#%s cannot be retargeted onto %s, nothing merged: %s" % (args.pr, base, exc.message))
        landing["onto"] = base
    return landing


def _seconds(variable, default):
    raw = os.environ.get(variable, default)
    try:
        seconds = float(raw)
    except ValueError:
        seconds = -1
    if seconds < 0:
        raise errors.UsageError("%s must be a number of seconds, got %r" % (variable, raw))
    return seconds


def _stack_wait():
    return _seconds("GH_STACK_WAIT", "45")


def _newest_check_run(owner, name, sha):
    """The id of the newest check run a head has, 0 when it has none: what runs after it are the ones a trigger started."""
    return max([run.get("id") or 0 for run in _check_runs(owner, name, sha).get("check_runs") or []] or [0])


_CI_GREEN = ("success", "neutral", "skipped")
_CLOSE = "mutation($id:ID!) { closePullRequest(input: {pullRequestId: $id}) { pullRequest { state } } }"
_REOPEN = "mutation($id:ID!) { reopenPullRequest(input: {pullRequestId: $id}) { pullRequest { state } } }"


def _land_ci(owner, name, pr, landing):
    """The full CI of the top's head on the stack's base, run once before the merge: a base change starts no pull_request
    run, so the top is closed and opened again (its head unchanged, so its gate and its records hold), which starts one
    against the base it now has. Waits GH_STACK_CI_START seconds (default 45) for the first check run, and GH_STACK_CI_WAIT
    (default 300, from the reopening) for them all, and refuses a red one. A head no check starts on is merged on GitHub's own rules. Answers
    how many check runs ran."""
    start = _seconds("GH_STACK_CI_START", "45")
    wait = _seconds("GH_STACK_CI_WAIT", "300")
    # The call's own clock: the wait is longer than the merge's budget, which restarts after it.
    http.begin(wait + http.CALL_BUDGET)
    node = (http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, pr)) or {}).get("node_id")
    http.graphql(_CLOSE, {"id": node})
    try:
        http.graphql(_REOPEN, {"id": node})
    except errors.GhError as exc:
        raise errors.ApiError("#%s is CLOSED and must be opened again by hand: %s" % (pr, exc.message))
    began = time.monotonic()
    settled = 0
    while True:
        runs = [r for r in _check_runs(owner, name, landing["sha"]).get("check_runs") or [] if (r.get("id") or 0) > landing["seen"]]
        red = [r for r in runs if r.get("status") == "completed" and r.get("conclusion") not in _CI_GREEN]
        if red:
            raise errors.ApiError(
                "the CI of #%s at %s on %s is red (%s)"
                % (pr, landing["sha"][:7], landing["onto"], ", ".join("%s: %s" % (r.get("name"), r.get("conclusion")) for r in red))
            )
        running = [r for r in runs if r.get("status") != "completed"]
        elapsed = time.monotonic() - began
        if runs and not running:
            # Settled when two reads in a row see them all finished: a run may start another.
            settled += 1
            if settled >= 2:
                return len(runs)
        else:
            settled = 0
            if not runs and elapsed >= start:
                return 0
            if runs and elapsed >= wait:
                raise errors.ApiError(
                    "the CI of #%s at %s on %s is not done after %g s (%s still running)"
                    % (pr, landing["sha"][:7], landing["onto"], wait, ", ".join(str(r.get("name")) for r in running))
                )
        time.sleep(_MERGE_POLL)


def _land_wait(owner, name, top, merged, below):
    """The merge of the top, once GitHub marked each member below merged (their heads reachable from the base), at most
    GH_STACK_WAIT seconds (default 45) and what is left of the call's budget. A member left open is an error naming it,
    the top's merge named too; so is any failure of the reads, the top having merged."""
    sha = merged.get("sha") if isinstance(merged, dict) else None
    spent = http.left()
    wait = _stack_wait() if spent is None else min(_stack_wait(), max(spent - 5, 0))
    deadline = time.monotonic() + wait
    left = list(below)
    try:
        while True:
            for pr in list(left):
                pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, pr))
                if isinstance(pull, dict) and pull.get("merged_at"):
                    left.remove(pr)
            remaining = deadline - time.monotonic()
            if not left or remaining <= 0:
                break
            time.sleep(min(_MERGE_POLL, remaining))
    except (errors.GhError, OSError) as exc:
        raise errors.ApiError(
            "the stack's top #%s merged (%s), but the members below are unverified, read them with pr-status: %s"
            % (top, (sha or "no sha")[:7], exc.message if isinstance(exc, errors.GhError) else exc)
        )
    if left:
        raise errors.ApiError(
            "the stack's top merged (%s), but GitHub left %s open: read them with pr-status"
            % ((sha or "no sha")[:7], ", ".join("#%s" % pr for pr in left))
        )
    if isinstance(merged, dict):
        merged["members"] = below
    return merged


def merge_command(args):
    """pr-merge as the command line runs it. A squash's message is GitHub's default, built from the pull request's
    commits: when they carry Claude or Anthropic lines it is built here without them, and sent instead."""
    _check_sha(args)
    owner, name = repo.owner_repo()
    # A stack's top is made the merge that lands it first: its commits are then the stack's.
    landing = _land_prepare(owner, name, args) if getattr(args, "land_stack", False) else None
    onto = landing["onto"] if landing else None
    try:
        if onto is not None:
            _land_ci(owner, name, args.pr, landing)
            # The merge has a call budget of its own after a wait that spent the first.
            http.begin()
        commits = _pull_commits(owner, name, args.pr)
        # A listing at GitHub's cap may leave commits out: the pull request's own count says, and a merge that cannot read
        # them all would copy their lines unseen.
        if attribution.found(commits) or len(commits) >= _COMMITS_LISTED_MAX:
            pull = http.rest("GET", "/repos/%s/%s/pulls/%s" % (owner, name, args.pr))
            if _unread_commits(commits, pull):
                raise errors.ApiError("pull request %s has commits GitHub does not list: their attribution is unverified" % args.pr)
        if attribution.found(commits):
            args.commit_title = "%s (#%s)" % ((pull.get("title") if isinstance(pull, dict) else None) or "", args.pr)
            args.commit_message = attribution.squash_message(commits)
        merged = pr_merge(args)
    except errors.GhError as exc:
        if onto is not None:
            # The retarget stands: the top, now on the base, merges alone on its CI there, and GitHub marks the members below.
            exc.message += "; #%s stays retargeted onto %s, nothing else merged: merge it once its CI there is green" % (args.pr, onto)
            exc.args = (exc.message,)
        raise
    return merged if landing is None else _land_wait(owner, name, args.pr, merged, landing["below"])


def _merge(owner, name, number, payload):
    try:
        return http.rest("PUT", "/repos/%s/%s/pulls/%s/merge" % (owner, name, number), payload)
    except errors.AuthError as exc:
        # GitHub answers 403 for a PR that is part of a stack and names the
        # asynchronous endpoint. That refusal is the only one followed: any
        # other 403 is a real refusal and surfaces as it is.
        if not _is_stacked_refusal(exc):
            raise
        return _merge_async(owner, name, number, payload)


def _is_method_refusal(exc):
    return exc.status == 405 and "not allowed on this repository" in exc.message.lower()


def _is_stacked_refusal(exc):
    text = exc.message.lower()
    return "stacked" in text and "asynchronous merge" in text


def _merge_wait():
    raw = os.environ.get("GH_MERGE_WAIT", "60")
    try:
        seconds = float(raw)
    except ValueError:
        seconds = -1
    if seconds < 0:
        raise errors.UsageError("GH_MERGE_WAIT must be a number of seconds, got %r" % raw)
    return seconds


def _async_state(base, uuid):
    try:
        status = http.rest("GET", "%s/merge-async/%s" % (base, uuid))
    except errors.GhError:
        # The status read is a shortcut to an early failure, not the authority:
        # the PR's own merged_at decides, so a status that does not answer, or
        # answers with any error, leaves the wait to the PR and its timeout.
        return None
    return status.get("status") if isinstance(status, dict) else None


def _merge_async(owner, name, number, payload):
    wait = _merge_wait()
    base = "/repos/%s/%s/pulls/%s" % (owner, name, number)
    accepted = http.rest("PUT", base + "/merge-async", payload)
    details = accepted.get("details") if isinstance(accepted, dict) else None
    uuid = details.get("uuid") if isinstance(details, dict) else None
    if not uuid:
        raise errors.ApiError(
            "merge-async did not return a uuid under details; read the PR with pr-status %s" % number
        )

    deadline = time.monotonic() + wait
    while True:
        pull = http.rest("GET", base)
        if pull.get("merged_at"):
            return {
                "merged": True,
                "sha": pull.get("merge_commit_sha"),
                "message": "Pull Request merged asynchronously",
                "uuid": uuid,
            }
        if _async_state(base, uuid) == "failed":
            raise errors.ApiError("the asynchronous merge failed (uuid %s)" % uuid)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise errors.ApiError(
                "timed out after %g seconds without seeing PR %s merged (uuid %s); "
                "read it with pr-status %s" % (wait, number, uuid, number)
            )
        time.sleep(min(_MERGE_POLL, remaining))


def register(subparsers):
    parser = subparsers.add_parser("auth-check", help="verify the token works")
    parser.set_defaults(handler=auth_check)

    parser = subparsers.add_parser("pr-get", help="get the PR for a branch, or by its number")
    parser.add_argument("--branch", default=None, help="defaults to the current branch")
    parser.add_argument("--pr", type=int, default=None, help="the PR's number, in place of a branch")
    parser.set_defaults(handler=pr_get)

    parser = subparsers.add_parser("pr-list", help="list open PRs")
    parser.set_defaults(handler=pr_list)

    parser = subparsers.add_parser("pr-panel", help="the open PRs with CI and comment counts, one GraphQL query")
    parser.add_argument("--reconcile", action="store_true", help="the reconciler's listing: head, base, labels, rollup and the quota left")
    parser.set_defaults(handler=pr_panel)

    parser = subparsers.add_parser("pr-status", help="get PR state")
    parser.add_argument("pr", type=int)
    parser.set_defaults(handler=pr_status)

    parser = subparsers.add_parser("pr-gate", help="state, head, labels and CI, as the ready guard reads them")
    parser.add_argument("pr", type=int)
    parser.add_argument("--head-only", dest="head_only", action="store_true", help="the head, state, draft and labels, from the pull request alone")
    parser.set_defaults(handler=pr_gate)

    parser = subparsers.add_parser("pr-fingerprint", help="the fingerprint of the pull request's own commits at a head")
    parser.add_argument("pr", type=int)
    parser.add_argument("head")
    parser.add_argument("--count", type=int, default=None, help="the commits to take, by default the pull request's")
    parser.add_argument("--merges", action="store_true", help="a merge met answers the pull request's diff in place of a refusal, and every head answers it too")
    parser.set_defaults(handler=pr_fingerprint)

    parser = subparsers.add_parser("pr-checks", help="combined status and check runs")
    parser.add_argument("pr", type=int)
    parser.set_defaults(handler=pr_checks)

    for cmd, handler in (("pr-diff", pr_diff), ("pr-files", pr_files), ("pr-commits", pr_commits)):
        parser = subparsers.add_parser(cmd)
        parser.add_argument("pr", type=int)
        parser.set_defaults(handler=handler)

    parser = subparsers.add_parser("file-at-ref", help="read a file at a ref")
    parser.add_argument("path")
    parser.add_argument("ref")
    parser.set_defaults(handler=file_at_ref)

    parser = subparsers.add_parser("pr-create", help="open a PR from the current branch")
    parser.add_argument("--title", required=True)
    parser.add_argument("--body-file", dest="body_file", default=None)
    parser.add_argument("--base", default="main")
    parser.add_argument("--head", default=None, help="defaults to the current branch")
    parser.add_argument("--draft", action="store_true", help="open as a draft (the house default)")
    parser.set_defaults(handler=pr_create)

    parser = subparsers.add_parser("pr-merge", help="merge a PR")
    parser.add_argument("pr", type=int)
    parser.add_argument(
        "--method",
        default=None,
        choices=("merge", "squash", "rebase"),
        help="defaults to the first method the repository allows, merge first",
    )
    parser.add_argument(
        "--sha", default=None, help="full head sha that was verified; the merge is refused if the head moved"
    )
    parser.add_argument("--stack", action="store_true", help="answer the plan of the stack the PR is in, merging nothing, when it is in one of several")
    parser.add_argument("--stack-above", dest="stack_above", action="store_true", help="with --stack: the stack is the PR and what stands on it, none below")
    parser.add_argument("--land-stack", dest="land_stack", action="store_true", help="the PR tops a stack: retarget it onto the stack's base (unless the stack is one of GitHub's) and land it in one merge")
    parser.set_defaults(handler=merge_command)
