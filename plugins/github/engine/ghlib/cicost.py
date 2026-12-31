"""What a repository's CI costs: `ci-cost`, a read of GitHub Actions' runs and jobs.

Figures only, the same on every repository, with no threshold and no judgment: runs by workflow, how
long they last, what was cancelled, how many a pull request takes, how many ran again at a head that
had not moved, what a green run of the heaviest workflow is billed, and which workflows a label event
starts. A filtered list of runs answers at most 1 000 of them: a span that holds more is split in two
until each part holds fewer, and a part that cannot be split further says `truncated`.
"""

import base64
import math
import os
import re
import statistics
import time
import urllib.parse
from datetime import datetime, timezone

from . import cache, errors, http, repo

DAYS = 7
MAX_DAYS = 30
SAMPLE = 12
MAX_SAMPLE = 30
# The workflows listed, the heaviest first by wall minutes, and the jobs named of the one sampled.
_WORKFLOWS = 5
_JOBS = 5
# GitHub's cap on a filtered list of runs, and the shortest span a split still halves.
_CAP = 1000
_MIN_SPAN = 3600
# The workflow files read for their triggers: beyond, a file is named unread.
_FILES = 30
# Seconds of the call's budget kept for what follows the runs; under it, a read stops and says so.
_KEEP = 20
# Calls left before a reset under which the measure does not start (api-get's own reserve).
_RESERVE = 200
_PR_EVENTS = ("pull_request", "pull_request_target")
_LABEL_TYPES = ("labeled", "unlabeled")
_OUT_OF_TIME = "the call's time ran out"


def _now():
    """The clock in seconds, which a fixture run sets (GH_NOW)."""
    fixed = os.environ.get("GH_NOW") if os.environ.get("GH_FIXTURES") else None
    return float(fixed) if fixed else time.time()


def _iso(seconds):
    return datetime.fromtimestamp(int(seconds), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _seconds(text):
    """An ISO instant of the API as seconds, or None when it is none."""
    try:
        return datetime.fromisoformat(str(text).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _short():
    """Whether the call's budget is nearly spent: what is left to read is then left unread, and said."""
    left = http.left()
    return left is not None and left < _KEEP


def _minutes(run, start="run_started_at", end="updated_at"):
    """Minutes between two instants of a run or a job, 0 when either is missing or they are reversed."""
    begun, ended = _seconds(run.get(start)), _seconds(run.get(end))
    return max(0.0, (ended - begun) / 60) if begun is not None and ended is not None else 0.0


def _round(value):
    return round(float(value), 1)


def _median(values):
    values = list(values)
    return _round(statistics.median(values)) if values else None


def _p90(values):
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(len(ordered) * 0.9))]


def read_runs(base, since, until, read=None, size=None, short=_short):
    """The runs created between two instants (seconds), each once: (runs, total, truncated, why).

    `total` is what GitHub counts between the two; `truncated` when a span of an hour or less
    holds more than the list answers, or when the call's time ran out (`why` names which).
    """
    read = read or (lambda path: http.rest("GET", path))
    size = size or int(os.environ.get("GH_PAGE_SIZE", "100"))
    pages = max(1, math.ceil(_CAP / size))
    seen, state = {}, {"total": None, "truncated": False, "why": None}

    def page(start, end, number, per_page=None):
        path = "%s?created=%s..%s&per_page=%d&page=%d" % (base, _iso(start), _iso(end), per_page or size, number)
        body = read(path) or {}
        return body.get("workflow_runs") or [], body.get("total_count") or 0

    def stop():
        if state["why"] != _OUT_OF_TIME and short():
            state["truncated"], state["why"] = True, _OUT_OF_TIME
        return state["why"] == _OUT_OF_TIME

    def span(start, end):
        if stop():
            return
        # One run asked first: the count alone says whether the span is read or split.
        _, total = page(start, end, 1, 1)
        if state["total"] is None:
            state["total"] = total
        if total > _CAP and end - start > _MIN_SPAN:
            middle = start + (end - start) // 2
            # The newer half first: when time runs out, what was read is the most recent.
            span(middle, end)
            span(start, middle - 1)
            return
        for number in range(1, pages + 1):
            if (number - 1) * size >= total or stop():
                return
            chunk, _ = page(start, end, number)
            for run in chunk:
                if isinstance(run, dict) and run.get("id") is not None:
                    seen[run["id"]] = run
            if len(chunk) < size:
                return
        if total > pages * size:
            state["truncated"] = True
            state["why"] = state["why"] or "a span of an hour or less holds more runs than a list answers"

    span(since, until)
    return list(seen.values()), state["total"], state["truncated"], state["why"]


def _count(values):
    counted = {}
    for value in values:
        counted[value] = counted.get(value, 0) + 1
    return counted


def stood_down(runs):
    """The runs of one workflow that tested nothing: skipped whole, or green in under a tenth of what the long ones take
    (nine finished runs of ten last less). A workflow that relies on an earlier run at the same head or tree, or that a draft
    holds back, ends so; counted as runs of the suite they hide what the suite takes and what is run twice."""
    finished = [_minutes(run) for run in runs if run.get("status") == "completed" and run.get("conclusion") in ("success", "failure")]
    floor = _p90(finished) / 10 if finished else 0
    return [run for run in runs if run.get("conclusion") == "skipped" or run.get("conclusion") == "success" and _minutes(run) < floor]


def workflow_figures(name, runs):
    """One workflow's figures over its runs."""
    down = stood_down(runs)
    idle = {id(run) for run in down}
    done = [run for run in runs if run.get("status") == "completed"]
    finished = [_minutes(run) for run in done if run.get("conclusion") in ("success", "failure") and id(run) not in idle]
    cancelled = [_minutes(run) for run in done if run.get("conclusion") == "cancelled"]
    measured = [run for run in done if run.get("conclusion") in ("success", "failure", "cancelled")]
    pulls = [run for run in runs if run.get("event") in _PR_EVENTS]
    per_branch = sorted(_count(run.get("head_branch") for run in pulls).values())
    # Runs past the first at one head: started again with no new commit (a label, a reopening, leaving draft, a re-run request).
    heads = {}
    for run in sorted((run for run in pulls if id(run) not in idle), key=lambda run: str(run.get("created_at"))):
        heads.setdefault(run.get("head_sha"), []).append(run)
    again = [run for same in heads.values() for run in same[1:]]
    return {
        "name": name,
        "path": next((run.get("path") for run in runs if run.get("path")), None),
        "runs": len(runs),
        "events": _count(run.get("event") or "unknown" for run in runs),
        "conclusions": _count(run.get("conclusion") or run.get("status") or "unknown" for run in runs),
        "finished": {
            "runs": len(finished),
            "median_min": _median(finished),
            "p90_min": _round(_p90(finished)) if finished else None,
        },
        "stood_down": {"runs": len(down), "min": _round(sum(_minutes(run) for run in down))},
        "wall_min": _round(sum(_minutes(run) for run in measured)),
        "cancelled": {"runs": len(cancelled), "min": _round(sum(cancelled))},
        "pr_branches": {
            "branches": len(per_branch),
            "median_runs": _median(per_branch),
            "max_runs": per_branch[-1] if per_branch else None,
            "five_or_more": sum(1 for count in per_branch if count >= 5),
        },
        "same_head": {"runs": len(again), "min": _round(sum(_minutes(run) for run in again if run.get("status") == "completed"))},
    }


def _key(run):
    """What tells a run's workflow: its file, which a run named by `run-name` keeps."""
    return run.get("path") or run.get("workflow_id") or run.get("name") or "unknown"


def by_workflow(runs, names=None):
    """Every workflow's figures, the heaviest in wall minutes first. `names`: {file: the workflow's name}; a file
    absent from it takes the name most of its runs carry (a `run-name` gives some runs another)."""
    grouped = {}
    for run in runs:
        grouped.setdefault(_key(run), []).append(run)
    figures = []
    for key, own in grouped.items():
        carried = _count(str(run.get("name") or key) for run in own)
        name = (names or {}).get(key) or sorted(carried, key=lambda text: (-carried[text], text))[0]
        figures.append(workflow_figures(name, own))
    return sorted(figures, key=lambda w: (-w["wall_min"], w["name"]))


def job_figures(jobs):
    """One run's jobs that ran: (billable minutes, each rounded up to a minute; how many; how many under a minute; {name: minutes})."""
    billable, ran, under, by_name = 0, 0, 0, {}
    for job in jobs:
        if not isinstance(job, dict) or job.get("conclusion") in ("skipped", None):
            continue
        if _seconds(job.get("started_at")) is None or _seconds(job.get("completed_at")) is None:
            continue
        minutes = _minutes(job, "started_at", "completed_at")
        ran += 1
        billable += math.ceil(minutes)
        under += 1 if minutes < 1 else 0
        by_name.setdefault(job.get("name") or "unknown", []).append(minutes)
    return billable, ran, under, by_name


def sample_figures(name, sampled):
    """The sample's figures: `sampled` holds one (run, jobs) per green run read. `by_event` gives the same
    medians for each event's runs: a workflow that runs less on a push has two bills, not one."""
    rows, by_name = [], {}
    for run, jobs in sampled:
        billed, ran, under, names = job_figures(jobs)
        rows.append((run.get("event") or "unknown", billed, ran, under, _minutes(run)))
        for job, minutes in names.items():
            by_name.setdefault(job, []).extend(minutes)

    def medians(own):
        return {
            "runs": len(own),
            "billable_median_min": _median(row[1] for row in own),
            "wall_median_min": _median(row[4] for row in own),
            "jobs_median": _median(row[2] for row in own),
            "floor_median": _median(row[3] for row in own),
        }

    longest = sorted(((statistics.median(minutes), job) for job, minutes in by_name.items()), key=lambda pair: (-pair[0], pair[1]))
    out = {"workflow": name}
    out.update(medians(rows))
    out["by_event"] = {event: medians([row for row in rows if row[0] == event]) for event in sorted({row[0] for row in rows})}
    out["longest"] = [{"name": job, "median_min": _round(minutes)} for minutes, job in longest[:_JOBS]]
    return out


def _sample(owner, name, heaviest, runs, size):
    """The last green runs of the heaviest workflow (its figures) with their jobs, read until the call's time runs short."""
    own = [run for run in runs if _key(run) == (heaviest["path"] or heaviest["name"])]
    idle = {id(run) for run in stood_down(own)}
    green = [run for run in own if run.get("conclusion") == "success" and id(run) not in idle]
    green.sort(key=lambda run: str(run.get("created_at")), reverse=True)
    sampled = []
    for run in green[:size]:
        if _short():
            break
        jobs = http.rest("GET", "/repos/%s/%s/actions/runs/%s/jobs?filter=latest&per_page=100" % (owner, name, run["id"])) or {}
        sampled.append((run, jobs.get("jobs") or []))
    return sample_figures(heaviest["name"], sampled)


_COMMENT = re.compile(r"(^|\s)#.*$")
_ON = re.compile(r"""^(?:on|"on"|'on')\s*:(.*)$""")
_FLOW = re.compile(r"\b(pull_request(?:_target)?)\s*:\s*\{[^{}]*?\btypes\s*:\s*\[([^\]]*)\]")
_ITEM = re.compile(r"^-\s*(.+)$")


def _indent(line):
    return len(line) - len(line.lstrip(" "))


def _items(text):
    return [item.strip().strip("'\"") for item in text.strip().strip("[]").split(",") if item.strip()]


def _block(lines, at):
    """The lines under line `at`: those that follow it, more indented than it."""
    depth, end = _indent(lines[at]), at + 1
    while end < len(lines) and _indent(lines[end]) > depth:
        end += 1
    return lines[at + 1:end]


def _types(lines, at):
    """The `types` of the event whose line is `at`: inline, or the list under the key (items may sit at the key's own indent)."""
    under = _block(lines, at)
    for index, line in enumerate(under):
        match = re.match(r"^\s*types\s*:(.*)$", line)
        if not match:
            continue
        after, inline = under[index + 1:], match.group(1).strip()
        if inline.startswith("[") and "]" not in inline or not inline and after and after[0].strip().startswith("["):
            # A flow list written over several lines, read up to its closing bracket.
            return _items((inline + " " + " ".join(line.strip() for line in after)).split("]", 1)[0])
        if inline:
            return _items(inline)
        found = []
        for item in after:
            if _indent(item) < _indent(line):
                break
            listed = _ITEM.match(item.strip())
            if not listed:
                break
            found.append(listed.group(1).strip().strip("'\""))
        return found
    return []


def label_triggers(text):
    """The pull request events of a workflow file that a label starts, {event: [types]}, or None when its
    triggers cannot be read: read as text, the file's `on` key then each event's `types`."""
    lines = [_COMMENT.sub("", line).rstrip() for line in text.replace("\t", "    ").splitlines()]
    lines = [line for line in lines if line.strip()]
    start = next((i for i, line in enumerate(lines) if _ON.match(line)), None)
    if start is None:
        return None
    found = {}
    inline = _ON.match(lines[start]).group(1).strip()
    if inline:
        # `on: push`, `on: [push, pull_request]` (no types: the default ones), or a flow mapping.
        for event, types in _FLOW.findall(inline):
            found[event] = _items(types)
    else:
        under = _block(lines, start)
        for index, line in enumerate(under):
            match = re.match(r"^\s*(pull_request|pull_request_target)\s*:(.*)$", line)
            if not match:
                continue
            rest = match.group(2).strip()
            flow = _FLOW.findall(match.group(1) + ": " + rest) if rest else []
            found[match.group(1)] = _items(flow[0][1]) if flow else _types(under, index)
    return {event: [kind for kind in types if kind in _LABEL_TYPES] for event, types in found.items() if any(kind in _LABEL_TYPES for kind in types)}


def _listens(owner, name):
    """The workflow files of the default branch a label event starts, and those that could not be read."""
    out = {"files": [], "read": 0, "unread": []}
    if _short():
        out["unread"].append({"path": ".github/workflows", "why": _OUT_OF_TIME})
        return out
    branch = http.rest("GET", "/repos/%s/%s" % (owner, name)).get("default_branch") or "main"
    try:
        entries = http.rest("GET", "/repos/%s/%s/contents/.github/workflows?ref=%s" % (owner, name, urllib.parse.quote(branch, safe="")))
    except errors.NotFound:
        return out
    files = sorted(
        entry.get("path") for entry in entries or []
        if isinstance(entry, dict) and entry.get("type") == "file" and str(entry.get("path")).endswith((".yml", ".yaml"))
    )
    for index, path in enumerate(files):
        if index >= _FILES:
            out["unread"].append({"path": path, "why": "past the %d files read" % _FILES})
            continue
        if _short():
            out["unread"].append({"path": path, "why": _OUT_OF_TIME})
            continue
        try:
            body = http.rest("GET", "/repos/%s/%s/contents/%s?ref=%s" % (owner, name, urllib.parse.quote(path), urllib.parse.quote(branch, safe="")))
            text = base64.b64decode(body.get("content") or "").decode("utf-8")
            if not text.strip():
                raise ValueError("empty")
        except (errors.GhError, ValueError, AttributeError) as exc:
            out["unread"].append({"path": path, "why": getattr(exc, "message", None) or str(exc) or "unreadable"})
            continue
        triggers = label_triggers(text)
        if triggers is None:
            out["unread"].append({"path": path, "why": "no `on` key read"})
            continue
        out["read"] += 1
        if triggers:
            out["files"].append({"path": path, "events": triggers})
    return out


def _workflows(owner, name):
    return (http.rest("GET", "/repos/%s/%s/actions/workflows?per_page=100" % (owner, name)) or {}).get("workflows") or []


def _workflow_base(owner, name, wanted, listed):
    """The runs endpoint of one workflow, named as GitHub shows it or by its file."""
    for workflow in listed:
        path = str(workflow.get("path") or "")
        if wanted in (workflow.get("name"), path, path.rsplit("/", 1)[-1]):
            return "/repos/%s/%s/actions/workflows/%s/runs" % (owner, name, workflow["id"])
    raise errors.UsageError("no workflow named %s; known: %s" % (wanted, ", ".join(sorted(str(w.get("name")) for w in listed)) or "none"))


def ci_cost(args):
    days, size = args.days, args.sample
    if not 1 <= days <= MAX_DAYS:
        raise errors.UsageError("--days is 1 to %d" % MAX_DAYS)
    if not 1 <= size <= MAX_SAMPLE:
        raise errors.UsageError("--sample is 1 to %d" % MAX_SAMPLE)
    cache.check_reserve(_RESERVE)
    owner, name = repo.owner_repo()
    until = _now()
    since = until - days * 86400
    listed = _workflows(owner, name)
    base = _workflow_base(owner, name, args.workflow, listed) if args.workflow else "/repos/%s/%s/actions/runs" % (owner, name)
    runs, total, truncated, why = read_runs(base, since, until)
    workflows = by_workflow(runs, {w.get("path"): w.get("name") for w in listed if isinstance(w, dict) and w.get("path") and w.get("name")})
    created = sorted(str(run.get("created_at")) for run in runs if run.get("created_at"))
    return {
        "repo": "%s/%s" % (owner, name),
        "since": _iso(since),
        "until": _iso(until),
        "runs": len(runs),
        "total": total,
        "truncated": truncated,
        "truncated_why": why,
        "oldest_read": created[0] if created else None,
        "workflows": workflows[:_WORKFLOWS],
        "sample": _sample(owner, name, workflows[0], runs, size) if workflows else None,
        "listens_to_labels": _listens(owner, name),
    }


def register(subparsers):
    parser = subparsers.add_parser("ci-cost", help="what the repository's CI costs: runs, minutes, runs per pull request, a green run's bill")
    parser.add_argument("--days", type=int, default=DAYS, help="the days measured, up to %d (default %d)" % (MAX_DAYS, DAYS))
    parser.add_argument("--workflow", help="one workflow alone, by its name or its file")
    parser.add_argument("--sample", type=int, default=SAMPLE, help="the green runs whose jobs are read, up to %d (default %d)" % (MAX_SAMPLE, SAMPLE))
    parser.set_defaults(handler=ci_cost)
