"""Turn an API response into the shape a skill wants to read."""

import json
import re

from . import errors


def _first(obj):
    if isinstance(obj, list):
        return obj[0] if obj else None
    return obj


class Lines(str):
    """Plain text lines a subcommand prints as they are, not as JSON."""


def _raw(obj):
    if isinstance(obj, Lines):
        return str(obj)
    return json.dumps(obj, indent=2, sort_keys=True)


def _error_check(obj):
    if isinstance(obj, dict) and "message" in obj and "documentation_url" in obj:
        raise errors.ApiError(obj["message"])
    return ""


def _pr_number(obj):
    item = _first(obj)
    return str(item["number"]) if item and "number" in item else ""


def _pr_url(obj):
    item = _first(obj)
    return item.get("html_url", "") if item else ""


def _pr_merge_status(obj):
    item = _first(obj) or {}
    if item.get("merged"):
        return "merged"
    return "open" if item.get("state") == "open" else "closed"


def _is_id(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _stale_suites(workflows, suite_runs, runs):
    """The check suites of a workflow run older than the latest run of its
    workflow, the greatest run id: a re-run keeps its run id, so it stays the
    latest. A suite whose run id is not an integer is never stale, nor any suite
    of a workflow whose latest run has no check run among runs (queued, waiting
    or failed at startup): it proves nothing yet, so it hides nothing."""
    latest = {}
    for suite, run_id in (suite_runs or {}).items():
        workflow = workflows.get(suite)
        if workflow is not None and _is_id(run_id):
            latest[workflow] = max(latest.get(workflow, run_id), run_id)
    checked = {str((run.get("check_suite") or {}).get("id")) for run in runs}
    proven = {
        workflows.get(suite)
        for suite, run_id in (suite_runs or {}).items()
        if suite in checked and _is_id(run_id) and run_id == latest.get(workflows.get(suite))
    }
    return {
        suite
        for suite, run_id in (suite_runs or {}).items()
        if workflows.get(suite) in proven and _is_id(run_id) and run_id < latest[workflows.get(suite)]
    }


# The states of a workflow run that has not finished, as GitHub names its status.
ACTIVE = ("queued", "in_progress", "waiting", "requested", "pending")
# What a finished run did not decide: a run cancelled or skipped proved nothing.
_UNSETTLED = ("cancelled", "skipped")
# A run started again (a re-run keeps its run id): it goes, but what its earlier attempt did may have failed.
RERUN = "rerun"
# A finished run that passed at the workflow level.
_PASSED = ("success", "neutral")
_GOING = ACTIVE + (RERUN,)
# What a finished check run can have concluded without having failed.
_NOT_FAILED = ("success", "neutral", "skipped", "cancelled")


def _placed(workflows, suite_runs):
    """{workflow id: [(run id, check suite id as a string)], the newest run first}, for the runs
    whose suite is placed and whose run id is an integer."""
    placed = {}
    for suite, run_id in (suite_runs or {}).items():
        workflow = workflows.get(suite)
        if workflow is not None and _is_id(run_id):
            placed.setdefault(workflow, []).append((run_id, suite))
    for entries in placed.values():
        entries.sort(reverse=True)
    return placed


def _after_success(placed, states):
    """The check suites of a workflow run newer than the latest settled run of its workflow,
    when that run succeeded: a run still going, cancelled or skipped after a success at the same
    head (a label write fires one, and a workflow that cancels its in-progress run cancels the
    one before) decides nothing, the success speaks for the workflow. A settled run that failed,
    a run started again (its earlier attempt may have failed) and one whose state is unknown hide
    nothing: a failure is real, and the others prove nothing."""
    hidden = set()
    for entries in placed.values():
        for index, (_, suite) in enumerate(entries):
            state = states.get(suite)
            if state in ACTIVE or state in _UNSETTLED:
                continue
            if state == "success":
                hidden.update(newer for _, newer in entries[:index])
            break
    return hidden


def _stronger(runs, workflows, placed, states, hidden, proved):
    """The suites of `hidden` that run a check the success speaking for their workflow skipped: that
    success proved less than they will, so it does not speak for them. A pull request's draft-time run
    passes with its jobs skipped (an aggregator that always runs: torrent-mate#1467, Ready put while the
    run started at its undraft was still going, its shards running), and the run that follows runs them.
    A newer run that skips the same checks, or has cancelled them, runs nothing more and stays hidden.
    A skipped matrix job keeps its name unexpanded (`shard ${{ matrix.shard }}/4`): it is every job of that shape.
    A check the speaking success skipped that an earlier success of its workflow passed (`proved`) is proved
    at the head all the same: a run that skips its jobs because the head already passed them
    (torrent-mate#1488) leaves nothing for a newer run to prove."""
    speaking = {}
    for workflow, entries in placed.items():
        for _, suite in entries:
            state = states.get(suite)
            if state in ACTIVE or state in _UNSETTLED:
                continue
            if state == "success":
                speaking[suite] = workflow
            break
    idle = ("skipped", "neutral", "cancelled")
    skipped, shapes = {}, {}
    for run in runs:
        workflow = speaking.get(str((run.get("check_suite") or {}).get("id")))
        if workflow is not None and run.get("status") == "completed" and run.get("conclusion") in ("skipped", "neutral"):
            name = run.get("name") or ""
            shape = None
            if "${{" in name:
                shape = re.compile(".+".join(re.escape(part) for part in re.split(r"\$\{\{.*?\}\}", name)) + r"\Z")
            passed = (workflow,) + _check(run) in proved or (
                shape is not None and any(key[0] == workflow and shape.match(key[1] or "") for key in proved)
            )
            if passed:
                continue
            skipped.setdefault(workflow, set()).add(_check(run))
            if shape is not None:
                shapes.setdefault(workflow, []).append(shape)
    stronger = set()
    for run in runs:
        suite = str((run.get("check_suite") or {}).get("id"))
        workflow = workflows.get(suite)
        if suite not in hidden:
            continue
        if _check(run) not in skipped.get(workflow, ()) and not any(shape.match(run.get("name") or "") for shape in shapes.get(workflow, ())):
            continue
        if run.get("status") != "completed" or run.get("conclusion") not in idle:
            stronger.add(suite)
    return stronger


def _unreported(placed, states, runs):
    """The workflow runs that ended without a check run to show for it (a startup failure, a
    workflow file GitHub refused), each named by its state: the latest settled run of a workflow,
    when it did not pass and no check run belongs to it, is a failure no check names."""
    checked = {str((run.get("check_suite") or {}).get("id")) for run in runs}
    failed = []
    for entries in placed.values():
        for _, suite in entries:
            state = states.get(suite)
            if state in ACTIVE or state in _UNSETTLED:
                continue
            if state is not None and state != RERUN and state not in _PASSED and suite not in checked:
                failed.append("workflow run (%s)" % state)
            break
    return failed


def _proved(runs, workflows, suite_runs, states):
    """{(workflow id, check name, app): the newest workflow run that succeeded and in which that check
    succeeded}. A check not finished in an older run of that workflow decides nothing: two label writes
    fire two runs of a workflow at one head, the second may end first, and a job the first creates late
    carries a greater id than the same job of the second, so it passed for the latest and read as CI
    still running at a head that had passed (torrent-mate#1453: Ready off, whose label started CI again).
    Once it finishes it counts as any other, a failure included."""
    proved = {}
    for run in runs:
        suite = str((run.get("check_suite") or {}).get("id"))
        run_id = (suite_runs or {}).get(suite)
        if run.get("status") != "completed" or run.get("conclusion") != "success":
            continue
        if not _is_id(run_id) or (states or {}).get(suite) != "success" or workflows.get(suite) is None:
            continue
        key = (workflows[suite],) + _check(run)
        proved[key] = max(proved.get(key, 0), run_id)
    return proved


def _check(run):
    """A check run's (name, app): app.id, or app.slug when that is all the payload carries."""
    app = run.get("app") or {}
    return run.get("name"), app.get("id", app.get("slug"))


def _latest_runs(runs, workflows, suite_runs=None, states=None):
    """(the latest run of each check, the workflow runs still going that no check run speaks for,
    the failures no check run names).
    A check is its name, its app (app.id, or
    app.slug when that is all the payload carries; no app, the name alone) and
    its workflow: every Actions run shares one app, so a job of one workflow
    would hide the same-named job of another. workflows maps a check suite id
    (as a string) to its workflow id. A run whose suite is not there keys on its
    own check suite, so it is only deduplicated with re-runs of that suite, never
    merged with another workflow's run; a run with no suite keys on its name and
    app. With no mapping at all (None: the call failed) no run is placed, so none
    is dropped. The latest is the greatest id, which grows with creation:
    started_at is kept by a re-run, so a re-run of an old run would pass for the
    newest. A run without an integer id, or tied on the greatest id, is kept:
    nothing here may hide a failure or a running run. A skipped or neutral run
    of an older workflow run (suite_runs maps a check suite id to its workflow
    run id) counts as nothing: it proved nothing, and the latest workflow run of
    its workflow, which has check runs, speaks for it. So does a cancelled one
    (a workflow that cancels its in-progress run when a newer one starts), and also
    while the latest run of its workflow still goes (states maps a check suite id to its
    workflow run's conclusion, or its status while it goes): that run, whose jobs
    are not all created yet, counts as running through the second value. The runs
    newer than the latest settled run of a workflow, when it succeeded, are left
    out altogether (_after_success), those holding a failed job and those running a check that success skipped
    (_stronger) excepted. A check not finished in a run older
    than a successful run of its workflow in which it succeeded is left out too (_proved). A check skipped in
    a later run keeps the conclusion of the latest run that did not skip it: a run that skips its jobs
    because the head already passed them (torrent-mate#1488, on a label) takes no proof away, and no failure either. A run of a suite the mapping
    does not hold (the Actions listing lags the check runs) that was cancelled, skipped or has not
    finished is left out when its check, name and app, passed at the head. Every other conclusion of
    an older run counts."""
    if workflows is None:
        return list(runs), 0, []
    states = states or {}
    placed = _placed(workflows, suite_runs)
    proved = _proved(runs, workflows, suite_runs, states)
    hidden = _after_success(placed, states)
    # A job that failed in a run newer than the success is a failure, whatever its run goes on to do.
    hidden -= {
        str((run.get("check_suite") or {}).get("id"))
        for run in runs
        if run.get("status") == "completed" and run.get("conclusion") not in _NOT_FAILED
    }
    if hidden:
        # Nor does a success hide a run that runs what it skipped.
        hidden -= _stronger(runs, workflows, placed, states, hidden, proved)
    if hidden:
        runs = [run for run in runs if str((run.get("check_suite") or {}).get("id")) not in hidden]
        suite_runs = {suite: run_id for suite, run_id in suite_runs.items() if suite not in hidden}
        placed = _placed(workflows, suite_runs)
    stale = _stale_suites(workflows, suite_runs, runs)
    # The workflows whose latest run still goes: it replaces every older run that was cancelled.
    going = {}
    for entries in placed.values():
        if states.get(entries[0][1]) in _GOING:
            going.update({suite: entries[0][1] for _, suite in entries[1:]})
    incomplete = {str((run.get("check_suite") or {}).get("id")) for run in runs if run.get("status") != "completed"}
    waiting = sum(1 for entries in placed.values() if states.get(entries[0][1]) in _GOING and entries[0][1] not in incomplete)
    passed = {_check(run) for run in runs if run.get("status") == "completed" and run.get("conclusion") == "success"}
    kept = []
    groups = {}
    for run in runs:
        suite = (run.get("check_suite") or {}).get("id")
        completed = run.get("status") == "completed"
        unsettled = not completed or run.get("conclusion") in _UNSETTLED
        if unsettled and suite is not None and str(suite) not in workflows and _check(run) in passed:
            continue
        if completed and run.get("conclusion") in ("skipped", "neutral", "cancelled") and str(suite) in stale:
            continue
        if completed and run.get("conclusion") == "cancelled" and str(suite) in going:
            continue
        if not completed and _is_id((suite_runs or {}).get(str(suite))) and suite_runs[str(suite)] < proved.get(
            (workflows.get(str(suite)),) + _check(run), 0
        ):
            continue
        key = _check(run) + (workflows.get(str(suite)),)
        if key[2] is None and suite is not None:
            key = key[:2] + (("suite", suite),)
        if _is_id(run.get("id")):
            groups.setdefault(key, []).append(run)
        else:
            kept.append(run)
    for group in groups.values():
        # A skip concludes nothing: the latest run of the check that did not skip it counts, when there is one.
        ran = [run for run in group if run.get("status") != "completed" or run.get("conclusion") != "skipped"] or group
        newest = max(run["id"] for run in ran)
        kept.extend(run for run in ran if run["id"] == newest)
    return kept, waiting, _unreported(placed, states, runs)


def gate_ci(statuses, runs, draft, workflows=None, suite_runs=None, required=None, unverified=None, no_ci=False, states=None):
    """CI at one head, as the ready guard reads it. Only the latest run of each
    check counts, and none skipped, neutral or cancelled in an older workflow run, nor any in a run
    newer than the workflow's last settled success (_latest_runs). A completed check passes
    on success, and on neutral out of draft. A skipped one, and on a draft a
    neutral one, did not prove anything: not green when the base branch requires that check
    (required), since its skip proves nothing the base asks, or when nothing else at the head
    passed; a check the base does not require and its own workflow skipped (a path-filtered
    job), beside a check that passed, holds nothing back. Any other conclusion is a
    failure, named by its check. A check still running is not green. No check
    at all is not green either: CI has not started on that head, so the result
    is PENDING, unless the repository has no CI configured (no_ci, read by the caller: no
    workflow, no required check, no check on the default branch): the result is then NONE, which
    the gate reads as no CI to wait for. A check the base branch requires (required: its contexts) that
    has not reported at the head, as a run or a status, is running: its workflow
    may start after another check has passed. A read of the required checks that failed
    (unverified: what it read and why) leaves the result at best PENDING: a check the
    base requires may be missing from the runs, so green cannot be told. `checks` lists each check
    counted, its bucket (pass, fail, pending, skipping) and its link: the one reading its callers
    classify (the orchestrator's ci-watch and draft guard)."""
    commit_statuses = (statuses or {}).get("statuses") or []
    # GitHub may leave a finished job in_progress for good, its conclusion set (torrent-mate#1057): the conclusion
    # ends it. Read as running, it took Ready off, whose label started CI again, in a loop.
    runs = [dict(run, status="completed") if run.get("conclusion") else run for run in runs]
    runs, waiting, unreported_runs = _latest_runs(runs, workflows, suite_runs, states)
    passing = ("success",) if draft else ("success", "neutral")
    unproven = ("skipped", "neutral") if draft else ("skipped",)
    completed = [run for run in runs if run.get("status") == "completed"]
    failed = [
        run.get("name", "?") for run in completed if run.get("conclusion") not in passing + unproven
    ] + unreported_runs + [status.get("context", "?") for status in commit_statuses if status.get("state") in ("failure", "error")]
    running = [run for run in runs if run.get("status") != "completed"] + [
        status for status in commit_statuses if status.get("state") == "pending"
    ] + ["workflow run"] * waiting
    required_names = set(required or ())
    proved = any(run.get("conclusion") in passing for run in completed) or any(
        status.get("state") == "success" for status in commit_statuses
    )
    # A skipped check holds the result when the base requires it, or when nothing at the head proved anything.
    skipped = [
        run.get("name", "?") for run in completed
        if run.get("conclusion") in unproven and (run.get("name") in required_names or not proved)
    ]
    reported = {run.get("name") for run in runs} | {status.get("context") for status in commit_statuses}
    unreported = sorted(required_names - reported)
    running += unreported
    if failed:
        result = "FAILURE"
    elif no_ci and not (runs or commit_statuses or unreported or unverified):
        result = "NONE"
    elif running or skipped or unverified or not (runs or commit_statuses):
        result = "PENDING"
    else:
        result = "SUCCESS"
    return {
        "result": result,
        "failed": failed,
        "running": len(running),
        "skipped": skipped,
        "total": len(runs) + len(commit_statuses) + len(unreported),
        "unverified": list(unverified or ()),
        "checks": [
            {"name": run.get("name", "?"), "bucket": _bucket(run, passing, unproven), "link": run.get("details_url") or run.get("html_url") or ""}
            for run in runs
        ] + [
            {"name": status.get("context", "?"), "link": status.get("target_url") or "",
             "bucket": {"success": "pass", "pending": "pending"}.get(status.get("state"), "fail")}
            for status in commit_statuses
        ],
    }


def _bucket(run, passing, unproven):
    """A counted check run's bucket, as gate_ci reads it: pending until completed, then pass, skipping
    (it proved nothing) or fail."""
    if run.get("status") != "completed":
        return "pending"
    conclusion = run.get("conclusion")
    return "pass" if conclusion in passing else "skipping" if conclusion in unproven else "fail"


def _checks_status(obj):
    # "statuses" is the combined-status API's own response: {"state": ...,
    # "statuses": [{"state": ..., "context": ...}, ...]}. Its inner list is
    # what legacy commit statuses (as opposed to check runs) actually live in.
    # The verdict is the ready guard's, the one pr-gate reads.
    ci = gate_ci(
        obj.get("statuses"),
        obj.get("check_runs", []),
        bool(obj.get("draft")),
        obj.get("workflows"),
        obj.get("workflow_runs"),
        obj.get("required"),
        obj.get("unverified"),
        bool(obj.get("no_ci")),
        obj.get("workflow_states"),
    )
    return json.dumps({"result": ci["result"], "failed_checks": ci["failed"]}, sort_keys=True)


def _pr_summary(obj):
    pull = obj.get("pull") or {}
    ci = obj.get("ci") or {}
    mergeable = pull.get("mergeable")
    mergeable = "unknown" if mergeable is None else str(bool(mergeable)).lower()
    state = "merged" if pull.get("merged_at") else pull.get("state", "")
    labels = [label.get("name", "") for label in pull.get("labels") or []]
    checks = "%s (%d total, %d running, failed: %s)" % (
        ci.get("result"), ci.get("total", 0), ci.get("running", 0), ", ".join(ci.get("failed") or []) or "none"
    )
    return "\n".join([
        "pr %s: %s%s" % (pull.get("number"), state, ", draft" if pull.get("draft") else ""),
        "mergeable: %s" % mergeable,
        "head: %s" % (pull.get("head") or {}).get("sha", ""),
        "labels: %s" % (", ".join(labels) or "none"),
        "checks: %s" % checks,
    ])


def _pr_created(obj):
    pull = obj.get("pull") or {}
    line = "%s#%s %s head %s labels %s" % (
        obj.get("repo"),
        pull.get("number"),
        pull.get("html_url", ""),
        (pull.get("head") or {}).get("sha", ""),
        ", ".join(obj.get("labels") or []) or "none",
    )
    return line + (" related " + ", ".join(obj["related"]) if obj.get("related") else "")


def _threads(obj, resolved):
    items = obj if isinstance(obj, list) else obj.get("threads", [])
    return json.dumps([t for t in items if bool(t.get("isResolved")) is resolved], sort_keys=True)


def _thread_summary(obj):
    items = json.loads(_threads(obj, False))
    if not items:
        return "No open review threads."
    # The first comment's author with their association to the repository (OWNER, MEMBER, COLLABORATOR...).
    lines = ["| thread | file | line | author | association |", "|---|---|---|---|---|"]
    for thread in items:
        first = ((thread.get("comments") or {}).get("nodes") or [{}])[0]
        lines.append(
            "| %s | %s | %s | %s | %s |"
            % (
                thread.get("id", "?"),
                thread.get("path", "?"),
                thread.get("line", "?"),
                (first.get("author") or {}).get("login", "?"),
                first.get("authorAssociation") or "?",
            )
        )
    return "\n".join(lines)


def _resolve_status(obj):
    thread = (obj.get("resolveReviewThread") or {}).get("thread") or {}
    if thread.get("isResolved"):
        return "resolved"
    thread = (obj.get("unresolveReviewThread") or {}).get("thread") or {}
    if thread and not thread.get("isResolved"):
        return "unresolved"
    raise errors.ApiError("thread was not resolved")


def _issue_comments_summary(obj):
    if not isinstance(obj, list) or not obj:
        return "No issue comments."
    lines = ["| id | author | first line |", "|---|---|---|"]
    for comment in obj:
        body = (comment.get("body") or "").strip().splitlines()
        lines.append(
            "| %s | %s | %s |"
            % (
                comment.get("id", "?"),
                (comment.get("user") or {}).get("login", "?"),
                body[0][:60] if body else "",
            )
        )
    return "\n".join(lines)


def _pr_details(obj):
    item = _first(obj) or {}
    return json.dumps(
        {
            "number": item.get("number"),
            "title": item.get("title"),
            "state": item.get("state"),
            "draft": item.get("draft"),
            "head": (item.get("head") or {}).get("ref"),
            "base": (item.get("base") or {}).get("ref"),
            "url": item.get("html_url"),
        },
        sort_keys=True,
    )


def _login(obj):
    item = _first(obj)
    return (item or {}).get("login") or ""


def _comment_bodies(obj):
    if not isinstance(obj, list):
        return ""
    return "\n---\n".join((c.get("body") or "") for c in obj if isinstance(c, dict))


def _pending_review_summary(obj):
    review = (obj or {}).get("review")
    if not review:
        return "none"
    comments = (obj or {}).get("comments") or []
    lines = [
        "id %s" % review.get("id"),
        "node_id %s" % review.get("node_id"),
        "state %s" % review.get("state"),
        "comments %d" % len(comments),
        "",
        "| path | line | commit_id |",
        "|---|---|---|",
    ]
    for comment in comments:
        if not isinstance(comment, dict):
            continue
        # A pending review's comments carry position, not line; show whichever
        # GitHub sent so the table is never blank.
        line = comment.get("line")
        if line is None:
            line = comment.get("position")
        if line is None:
            line = "?"
        lines.append("| %s | %s | %s |" % (comment.get("path") or "?", line, comment.get("commit_id") or "?"))
    return "\n".join(lines)



# ---- The compact defaults: what a reader of the command needs, the full object under --json. ----

_LINE_MAX = 80


def _first_line(text, limit=_LINE_MAX):
    """The first non-empty line of a text, cut at limit characters."""
    for line in str(text or "").splitlines():
        line = line.strip()
        if line:
            return line if len(line) <= limit else line[: limit - 1] + "…"
    return ""


def _cell(value):
    """A table cell: no pipe, no line break."""
    return str(value if value is not None else "?").replace("|", "/").replace("\n", " ")


def _nwo_of(url):
    """owner/name out of a GitHub API or web URL, or empty."""
    match = re.search(r"/repos/([^/]+/[^/]+)", url or "") or re.search(r"github\.com/([^/]+/[^/]+)", url or "")
    return match.group(1) if match else ""


def _items(obj):
    return obj if isinstance(obj, list) else ([obj] if isinstance(obj, dict) else [])


def _pr_line(pull):
    nwo = ((pull.get("base") or {}).get("repo") or {}).get("full_name") or _nwo_of(pull.get("html_url"))
    state = "merged" if pull.get("merged_at") else pull.get("state", "")
    if pull.get("draft"):
        state += ", draft"
    labels = ", ".join(label.get("name", "") for label in pull.get("labels") or [])
    return "%s#%s: %s [%s] %s -> %s%s | %s" % (
        nwo,
        pull.get("number"),
        _first_line(pull.get("title"), 100),
        state,
        (pull.get("head") or {}).get("ref", "?"),
        (pull.get("base") or {}).get("ref", "?"),
        " | labels: " + labels if labels else "",
        (pull.get("user") or {}).get("login", "?"),
    )


def _pr_lines(obj):
    pulls = _items(obj)
    return "\n".join(["%d pull request%s" % (len(pulls), "" if len(pulls) == 1 else "s")] + [_pr_line(p) for p in pulls])


def _pr_reviewers(obj):
    nwo = ((obj.get("base") or {}).get("repo") or {}).get("full_name") or _nwo_of(obj.get("html_url"))
    names = [user.get("login", "?") for user in obj.get("requested_reviewers") or []]
    names += ["team/%s" % team.get("slug", "?") for team in obj.get("requested_teams") or []]
    return "%s#%s: reviewers requested: %s" % (nwo, obj.get("number"), ", ".join(names) or "none")


def _checks_summary(obj):
    ci = gate_ci(
        obj.get("statuses"),
        obj.get("check_runs", []),
        bool(obj.get("draft")),
        obj.get("workflows"),
        obj.get("workflow_runs"),
        obj.get("required"),
        obj.get("unverified"),
        bool(obj.get("no_ci")),
        obj.get("workflow_states"),
    )
    lines = ["checks: %s (%d total, %d running, %d failed, %d skipped)" % (
        ci["result"], ci["total"], ci["running"], len(ci["failed"]), len(ci["skipped"]))]
    if ci["failed"]:
        lines.append("failed: " + ", ".join(ci["failed"]))
    if ci["skipped"]:
        lines.append("skipped: " + ", ".join(ci["skipped"]))
    return "\n".join(lines)


def _review_comments(obj):
    comments = [c for c in _items(obj) if isinstance(c, dict)]
    lines = ["%d review comment%s" % (len(comments), "" if len(comments) == 1 else "s")]
    for comment in comments:
        number = (comment.get("pull_request_url") or "").rsplit("/", 1)[-1]
        line = comment.get("line") or comment.get("original_line") or "?"
        lines.append("%s | %s | %s:%s | %s | %s" % (
            comment.get("id", "?"),
            "%s#%s" % (_nwo_of(comment.get("pull_request_url")), number) if number.isdigit() else "-",
            _cell(comment.get("path")),
            line,
            (comment.get("user") or {}).get("login", "?"),
            _cell(_first_line(comment.get("body"))),
        ))
    return "\n".join(lines)


def _reviews_summary(obj):
    reviews = [r for r in _items(obj) if isinstance(r, dict)]
    lines = ["%d review%s" % (len(reviews), "" if len(reviews) == 1 else "s")]
    for review in reviews:
        lines.append("%s | %s | %s | %s" % (
            review.get("id", "?"),
            review.get("state", "?"),
            (review.get("user") or {}).get("login", "?"),
            _cell(_first_line(review.get("body"))),
        ))
    return "\n".join(lines)


def _files_summary(obj):
    files = [f for f in _items(obj) if isinstance(f, dict)]
    added = sum(int(f.get("additions") or 0) for f in files)
    removed = sum(int(f.get("deletions") or 0) for f in files)
    lines = ["%d file%s, +%d -%d" % (len(files), "" if len(files) == 1 else "s", added, removed)]
    for entry in files:
        name = entry.get("filename", "?")
        if entry.get("previous_filename"):
            name = "%s -> %s" % (entry["previous_filename"], name)
        lines.append("%s %s +%d -%d" % (entry.get("status", "?"), name, int(entry.get("additions") or 0), int(entry.get("deletions") or 0)))
    return "\n".join(lines)


def _commits_summary(obj):
    commits = [c for c in _items(obj) if isinstance(c, dict)]
    lines = ["%d commit%s" % (len(commits), "" if len(commits) == 1 else "s")]
    for commit in commits:
        info = commit.get("commit") or {}
        lines.append("%s | %s | %s" % (
            str(commit.get("sha", "?"))[:7],
            (commit.get("author") or {}).get("login") or (info.get("author") or {}).get("name", "?"),
            _cell(_first_line(info.get("message"))),
        ))
    return "\n".join(lines)


def _issue_line(issue):
    nwo = _nwo_of(issue.get("repository_url")) or _nwo_of(issue.get("html_url"))
    labels = ", ".join(label.get("name", "") for label in issue.get("labels") or [])
    return "%s#%s: %s [%s] %s%s" % (
        nwo,
        issue.get("number"),
        _first_line(issue.get("title"), 100),
        issue.get("state", "?") + (", pr" if issue.get("pull_request") else ""),
        (issue.get("user") or {}).get("login", "?"),
        " | labels: " + labels if labels else "",
    )


def _issue_lines(obj):
    issues = [i for i in (obj.get("items") if isinstance(obj, dict) else _items(obj)) or [] if isinstance(i, dict)]
    total = obj.get("total_count") if isinstance(obj, dict) else None
    head = "%d issue%s" % (len(issues), "" if len(issues) == 1 else "s")
    if total is not None and total != len(issues):
        head += " of %s" % total
    return "\n".join([head] + [_issue_line(i) for i in issues])


def _issue_detail(obj):
    issue = _first(obj) or {}
    body = (issue.get("body") or "").strip()
    return _issue_line(issue) + ("\n\n" + body if body else "") + "\n" + issue.get("html_url", "")


_FORMATTERS = {
    "raw": _raw,
    "error-check": _error_check,
    "pr-number": _pr_number,
    "pr-url": _pr_url,
    "pr-merge-status": _pr_merge_status,
    "pr-details": _pr_details,
    "pr-summary": _pr_summary,
    "pr-created": _pr_created,
    "checks-status": _checks_status,
    "open-threads": lambda obj: _threads(obj, False),
    "resolved-threads": lambda obj: _threads(obj, True),
    "thread-summary": _thread_summary,
    "resolve-status": _resolve_status,
    "issue-comments-summary": _issue_comments_summary,
    "login": _login,
    "pending-review-summary": _pending_review_summary,
    "comment-bodies": _comment_bodies,
    "pr-lines": _pr_lines,
    "pr-reviewers": _pr_reviewers,
    "checks-summary": _checks_summary,
    "review-comments": _review_comments,
    "reviews-summary": _reviews_summary,
    "files-summary": _files_summary,
    "commits-summary": _commits_summary,
    "issue-lines": _issue_lines,
    "issue-detail": _issue_detail,
}

# What a command answers when no --format and no --json is given: the few lines its caller reads. A
# command not listed answers its object. `--json` (or `--format raw`) gives the full object.
DEFAULT_FORMATS = {
    "pr-get": "pr-lines",
    "pr-list": "pr-lines",
    "pr-update": "pr-lines",
    "reviewer-add": "pr-reviewers",
    "reviewer-remove": "pr-reviewers",
    "pr-checks": "checks-summary",
    "pr-threads": "thread-summary",
    "pr-comments": "review-comments",
    "pr-issue-comments": "issue-comments-summary",
    "pr-reviews": "reviews-summary",
    "pr-files": "files-summary",
    "pr-commits": "commits-summary",
    "issue-view": "issue-detail",
    "issue-list": "issue-lines",
    "issue-search": "issue-lines",
    "repo-review-comments": "review-comments",
}


def default_format(command, as_json):
    """The format a read takes when none is named."""
    return "raw" if as_json else DEFAULT_FORMATS.get(command, "raw")


def render(name, obj):
    if obj is None:
        return ""
    handler = _FORMATTERS.get(name)
    if handler is None:
        raise errors.UsageError(
            "unknown --format %r; known: %s" % (name, ", ".join(sorted(_FORMATTERS)))
        )
    return handler(obj)
