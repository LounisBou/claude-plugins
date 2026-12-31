"""What ci-cost measures (engine/ghlib/cicost.py), case by case.

Run by run-tests.sh with the engine's directory as argument: prints one `ok <case>` or
`FAIL <case>: <detail>` line per case. With `fixtures <dir>` after it, writes instead the answers of
a repository's API (GH_FIXTURES) for the clock NOW, which the suite then reads through gh.py.
"""

import base64
import json
import os
import sys

sys.path.insert(0, sys.argv[1])

from ghlib import cicost  # noqa: E402

NOW = 1798099200
CASES = []


def case(fn):
    CASES.append(fn)
    return fn


def same(got, want):
    assert got == want, "got %r, want %r" % (got, want)


def run(ident, event, branch, sha, conclusion, minutes, name="CI", path=".github/workflows/ci.yml", age=3600):
    """A run of `minutes`, created `age` seconds before NOW; no conclusion is a run still going."""
    start = NOW - age
    return {
        "id": ident, "name": name, "path": path, "event": event, "head_branch": branch, "head_sha": sha,
        "status": "completed" if conclusion else "in_progress", "conclusion": conclusion,
        "created_at": cicost._iso(start), "run_started_at": cicost._iso(start), "updated_at": cicost._iso(start + minutes * 60),
    }


def job(name, seconds, conclusion="success"):
    return {"name": name, "conclusion": conclusion, "started_at": cicost._iso(NOW), "completed_at": cicost._iso(NOW + seconds)}


# One workflow's week: two runs at one head (the second named by a `run-name`), a cancelled run, a failure,
# a push, a run still going, and another workflow's single run.
RUNS = [
    run(1, "pull_request", "a", "s1", "success", 10, age=7000),
    run(2, "pull_request", "a", "s1", "success", 4, name="CI status label at s1", age=6000),
    run(3, "pull_request", "a", "s2", "cancelled", 3, age=5000),
    run(4, "pull_request", "b", "s3", "failure", 20, age=4000),
    run(5, "push", "main", "s4", "success", 12, age=3000),
    run(6, "pull_request", "a", "s5", None, 0, age=2000),
    run(7, "push", "main", "s4", "success", 1, name="Docs", path=".github/workflows/docs.yml", age=1000),
]
JOBS = {
    1: [job("build", 61), job("lint", 30), job("deploy", 0, "skipped")],
    2: [job("build", 20)],
    5: [job("build", 300), job("test", 390), {"name": "queued", "conclusion": None, "started_at": None, "completed_at": None}],
}
NAMES = {".github/workflows/ci.yml": "CI", ".github/workflows/docs.yml": "Docs"}


@case
def a_workflow_is_its_file_whatever_a_run_is_named():
    figures = cicost.by_workflow(RUNS, NAMES)
    same([(w["name"], w["path"], w["runs"]) for w in figures],
         [("CI", ".github/workflows/ci.yml", 6), ("Docs", ".github/workflows/docs.yml", 1)])
    # No list of workflows: the name most of the file's runs carry.
    same(cicost.by_workflow(RUNS)[0]["name"], "CI")


@case
def events_conclusions_and_durations():
    ci = cicost.by_workflow(RUNS, NAMES)[0]
    same(ci["events"], {"pull_request": 5, "push": 1})
    same(ci["conclusions"], {"success": 3, "cancelled": 1, "failure": 1, "in_progress": 1})
    # Finished is success or failure: 4, 10, 12 and 20 minutes.
    same(ci["finished"], {"runs": 4, "median_min": 11.0, "p90_min": 20.0})
    same(ci["wall_min"], 49.0)
    same(ci["cancelled"], {"runs": 1, "min": 3.0})


@case
def runs_per_pull_request_branch():
    ci = cicost.by_workflow(RUNS, NAMES)[0]
    same(ci["pr_branches"], {"branches": 2, "median_runs": 2.5, "max_runs": 4, "five_or_more": 0})
    busy = [run(i, "pull_request", "c", "s%d" % i, "success", 1) for i in range(5)]
    same(cicost.workflow_figures("CI", busy)["pr_branches"], {"branches": 1, "median_runs": 5, "max_runs": 5, "five_or_more": 1})
    same(cicost.workflow_figures("CI", [RUNS[4]])["pr_branches"], {"branches": 0, "median_runs": None, "max_runs": None, "five_or_more": 0})


@case
def a_second_run_at_one_head_is_counted_with_its_minutes():
    ci = cicost.by_workflow(RUNS, NAMES)[0]
    same(ci["same_head"], {"runs": 1, "min": 4.0})
    # A push twice at one sha is no pull request run.
    same(cicost.workflow_figures("CI", [RUNS[4], dict(RUNS[4], id=9)])["same_head"], {"runs": 0, "min": 0})


@case
def a_run_that_tested_nothing_hides_neither_the_suite_nor_a_repeat():
    # One suite at s1, then a label's run that relied on it and a draft's skipped one; at s2, the suite twice.
    runs = [run(1, "pull_request", "a", "s1", "success", 12, age=7000), run(2, "pull_request", "a", "s1", "success", 0.3, age=6000),
            run(3, "pull_request", "a", "s2", "skipped", 0, age=5000), run(4, "pull_request", "a", "s2", "success", 10, age=4000),
            run(5, "pull_request", "a", "s2", "failure", 0.5, age=3000)]
    ci = cicost.workflow_figures("CI", runs)
    same(ci["stood_down"], {"runs": 2, "min": 0.3})
    same(ci["finished"], {"runs": 3, "median_min": 10.0, "p90_min": 12.0})
    # A quick failure is a run that said something.
    same(ci["same_head"], {"runs": 1, "min": 0.5})
    # A workflow whose runs are all short stands none down.
    same(cicost.workflow_figures("CI", [run(i, "push", "main", "s%d" % i, "success", 0.4) for i in range(3)])["stood_down"], {"runs": 0, "min": 0})


@case
def a_job_is_billed_its_minutes_rounded_up():
    same(cicost.job_figures(JOBS[1])[:3], (3, 2, 1))
    same(cicost.job_figures(JOBS[5])[:3], (12, 2, 0))
    same(cicost.job_figures([{"name": "x"}, "junk"])[:3], (0, 0, 0))


@case
def the_sample_gives_its_medians_whole_and_by_event():
    sample = cicost.sample_figures("CI", [(RUNS[i - 1], JOBS[i]) for i in (5, 2, 1)])
    same({k: sample[k] for k in ("workflow", "runs", "billable_median_min", "wall_median_min", "jobs_median", "floor_median")},
         {"workflow": "CI", "runs": 3, "billable_median_min": 3, "wall_median_min": 10.0, "jobs_median": 2, "floor_median": 1})
    same(sample["by_event"], {
        "pull_request": {"runs": 2, "billable_median_min": 2.0, "wall_median_min": 7.0, "jobs_median": 1.5, "floor_median": 1.0},
        "push": {"runs": 1, "billable_median_min": 12, "wall_median_min": 12.0, "jobs_median": 2, "floor_median": 0},
    })
    same(sample["longest"], [{"name": "test", "median_min": 6.5}, {"name": "build", "median_min": 1.0}, {"name": "lint", "median_min": 0.5}])
    same(cicost.sample_figures("CI", [])["billable_median_min"], None)


def api(created_at, size_cap=1000):
    """A runs endpoint holding one run per instant of `created_at`, the newest first, answering at most `size_cap`."""
    asked = []

    def read(path):
        asked.append(path)
        query = dict(part.split("=", 1) for part in path.split("?", 1)[1].split("&"))
        start, end = (cicost._seconds(text) for text in query["created"].split(".."))
        held = sorted((at for at in created_at if start <= at <= end), reverse=True)
        size, page = int(query["per_page"]), int(query["page"])
        chunk = held[:size_cap][(page - 1) * size:page * size]
        return {"total_count": len(held), "workflow_runs": [{"id": at, "created_at": cicost._iso(at)} for at in chunk]}

    return read, asked


@case
def a_week_under_the_cap_is_read_in_one_span():
    read, asked = api([NOW - 60 * i for i in range(250)])
    runs, total, truncated, why = cicost.read_runs("/r", NOW - 7 * 86400, NOW, read, 100, lambda: False)
    same((len(runs), total, truncated, why), (250, 250, False, None))
    # The count, then three pages.
    same(len(asked), 4)


@case
def a_span_over_the_cap_is_split_and_each_run_read_once():
    read, asked = api([NOW - 240 * i for i in range(2500)])
    runs, total, truncated, why = cicost.read_runs("/r", NOW - 7 * 86400, NOW, read, 100, lambda: False)
    same((len(runs), len({r["id"] for r in runs}), total, truncated, why), (2500, 2500, 2500, False, None))


@case
def an_hour_over_the_cap_says_truncated():
    read, _ = api([NOW - i for i in range(1500)])
    runs, total, truncated, why = cicost.read_runs("/r", NOW - 3600, NOW, read, 100, lambda: False)
    same((len(runs), total, truncated), (1000, 1500, True))
    assert "more runs than a list answers" in why, why


@case
def time_running_out_says_truncated_and_keeps_the_newest():
    read, asked = api([NOW - 240 * i for i in range(2500)])
    runs, total, truncated, why = cicost.read_runs("/r", NOW - 7 * 86400, NOW, read, 100, lambda: len(asked) >= 6)
    same((total, truncated, why), (2500, True, "the call's time ran out"))
    assert 0 < len(runs) < 2500 and max(r["id"] for r in runs) == NOW, len(runs)


INLINE = """name: CI
on:
  push:
    branches: [main]
  pull_request:
    types: [opened, synchronize, labeled, unlabeled]  # the status label
jobs: {}
"""
BULLETS = """name: CI
'on':
  pull_request_target:
    types:
    - opened
    - "labeled"
    branches:
      - main
jobs: {}
"""
OVER_LINES = """on:
  pull_request:
    types:
      [opened,
       unlabeled]
"""
FLOW = "on: {pull_request: {types: [labeled]}, push: {}}\njobs: {}\n"
DEFAULT_TYPES = "on:\n  pull_request:\n  issues:\n    types: [labeled]\njobs: {}\n"
EVENT_LIST = "on: [push, pull_request]\njobs: {}\n"
NO_ON = "name: broken\njobs: {}\n"


@case
def label_types_are_read_inline_in_bullets_and_over_lines():
    same(cicost.label_triggers(INLINE), {"pull_request": ["labeled", "unlabeled"]})
    same(cicost.label_triggers(BULLETS), {"pull_request_target": ["labeled"]})
    same(cicost.label_triggers(OVER_LINES), {"pull_request": ["unlabeled"]})
    same(cicost.label_triggers(FLOW), {"pull_request": ["labeled"]})


@case
def a_workflow_no_label_starts_is_read_as_such():
    # An issue's label is no pull request's, and the default types hold no label event.
    same(cicost.label_triggers(DEFAULT_TYPES), {})
    same(cicost.label_triggers(EVENT_LIST), {})


@case
def a_file_with_no_on_key_is_not_read():
    same(cicost.label_triggers(NO_ON), None)


def fixtures(directory):
    """A repository's answers: RUNS and JOBS above, four workflow files of which one has no `on` key and one no answer."""
    base, window = "/repos/acme/thing", "created=%s..%s" % (cicost._iso(NOW - 7 * 86400), cicost._iso(NOW))

    def put(path, body):
        slug = "GET_" + path.replace("/", "_").replace("?", "__").lstrip("_")
        with open(os.path.join(directory, slug + ".json"), "w", encoding="utf-8") as fh:
            json.dump(body, fh)

    def content(text):
        return {"content": base64.b64encode(text.encode()).decode()}

    workflows = [{"id": 11, "name": "CI", "path": ".github/workflows/ci.yml"}, {"id": 12, "name": "Docs", "path": ".github/workflows/docs.yml"}]
    put(base + "/actions/workflows?per_page=100", {"workflows": workflows})
    for runs, endpoint in ((RUNS, "/actions/runs"), (RUNS[:6], "/actions/workflows/11/runs")):
        put("%s%s?%s&per_page=1&page=1" % (base, endpoint, window), {"total_count": len(runs), "workflow_runs": runs[:1]})
        put("%s%s?%s&per_page=100&page=1" % (base, endpoint, window), {"total_count": len(runs), "workflow_runs": runs})
    for ident, jobs in JOBS.items():
        put("%s/actions/runs/%d/jobs?filter=latest&per_page=100" % (base, ident), {"jobs": jobs})
    put(base, {"default_branch": "trunk"})
    put(base + "/contents/.github/workflows?ref=trunk", [
        {"type": "file", "path": ".github/workflows/%s" % name} for name in ("ci.yml", "docs.yaml", "broken.yml", "gone.yml", "README.md")
    ] + [{"type": "dir", "path": ".github/workflows/old"}])
    put(base + "/contents/.github/workflows/ci.yml?ref=trunk", content(INLINE))
    put(base + "/contents/.github/workflows/docs.yaml?ref=trunk", content(EVENT_LIST))
    put(base + "/contents/.github/workflows/broken.yml?ref=trunk", content(NO_ON))


def main():
    if len(sys.argv) > 3 and sys.argv[2] == "fixtures":
        fixtures(sys.argv[3])
        print(NOW)
        return
    for fn in CASES:
        try:
            fn()
            print("ok " + fn.__name__)
        except AssertionError as exc:
            print("FAIL %s: %s" % (fn.__name__, exc))


if __name__ == "__main__":
    main()
