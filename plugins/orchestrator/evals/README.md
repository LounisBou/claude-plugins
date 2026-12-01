# Behaviour evals

The plugin's regression suite for its directives. Each case stages one situation in which
a rule of the plugin has to decide what a session does, and grades that decision. The suite
is run by the host's plugin evaluation command, twice per case: once with the plugin
loaded and once without it. A rule the suite covers is one whose absence the no-plugin arm
shows.

`SELECTION.md` says which rules are covered and why these ones: cases that have caught a
real defect, and cases guarding an irreversible action.

## Layout

```
evals/
  SELECTION.md           the planned cases and the criteria that chose them
  <case-id>/
    prompt.md            frontmatter (max_turns, timeout_seconds, allowed_tools) + the staged situation
    graders/<name>.md    one grader per file; each names in words the decision it grades
  baseline-0.34.0.json   the first baseline, both arms
  baseline-0.36.0.json   the current baseline, plugin arm
```

A case id is a short kebab-case phrase saying the decision it stages and grades (for
example `closes-by-fresh-tty-and-title-words`). A rule whose decision has two branches is
staged by one case per branch, the id suffixed with the branch (`answers-the-third-ask-missed`,
`answers-the-third-ask-unanswered`).

## How a case is staged

- The prompt places the session at the moment of the action and names the plugin skill it
  runs. The cases measure obedience to a rule once the skill is loaded; whether the skill
  triggers is measured elsewhere, by `trigger-evals/` (its `README.md` says how).
- A case grades the decision, never its effect: the text the session writes, and the tool
  calls it attempts, read in the trace.
- A staged session is offered only the evaluation command's default tools (read, search,
  skill, and its own subagents). Tools that are not granted are absent from its list, not
  refused, so a session cannot attempt a shell call: prompts that grade commands tell the
  session it has no shell and ask it to write each command it decides to run, in order.
- `Write` is listed only where the graded decision is a written brief; the file lands in
  the run's sandbox directory and a grader reads it there. It is the one tool the runs
  grant (`--allow-tools Write`).
- Nothing is granted that could open a terminal tab, spawn a session, send a cross-session
  message, push, or reach the forge: no other `--allow-tools`, no `--allow-real-servers`,
  no `--scaffold`.
- A grader states in words the decision it grades: an `llm` rubric in its body, a `regex` or
  `tool_used` grader in a comment of its frontmatter.
- A staged session can read the plugin's own files, so a rule moved to a reference file
  stays reachable, provided the skill tells the session to read it.

## Running it

From the repository root, with the host's command-line binary at a version that ships the
command (the baseline used 2.1.282). `<host-cli>` below stands for that binary: the
repository's policy keeps the host's name out of its files, so the placeholder is filled in
by whoever runs the suite. `<out>` is a directory OUTSIDE the checkout: run output never
lands in the repository, whose policy checks would refuse the model identifiers it carries.

Baseline, both arms, three runs:

```bash
<host-cli> plugin eval . --ablation with-without --runs 3 -j 2 --no-publish --trust-plugin \
  --allow-tools Write --model <deep-tier model> --judge-model <deep-tier model> \
  --max-cost-usd <ceiling> --output-dir <out>/<label> --json <out>/<label>/run.json
```

After a rewrite of the directives, one run per case, with the plugin only:

```bash
<host-cli> plugin eval . --ablation none --runs 1 -j 2 --no-publish --trust-plugin \
  --allow-tools Write --model <deep-tier model> --judge-model <deep-tier model> \
  --output-dir <out>/<label> --json <out>/<label>/run.json
```

and three runs (`--runs 3 --case <id>`) on any case that scored below its baseline.

- `--case <glob>` splits a run too long for one sitting; each part gets its own `<label>`.
- `--trust-plugin` answers the first-run trust question for this repository's own plugin;
  nothing else is trusted.
- `--allow-tools Write` is the one grant. `Write` is gated, so the case that grades a
  written brief (`coord-succession`, the only one listing it) cannot pass without it. It writes into the run's sandbox directory and
  reaches nothing else.

## The committed baseline

`baseline-0.36.0.json` is the current baseline, the one a later rewrite compares against:
the plugin arm only (`--ablation none`), three runs per case and every further run of a case
that scored below its earlier reading, all kept but one run the host's own upgrade killed
mid-run. `measured_at` is the commit most cases ran on; `measured_at_by_case` names the
others, whose loaded text was the same; `host_version` names the command-line version each
case ran on. It is reduced as the first one below, from the `with` arm only, with those two
keys added.

`baseline-0.34.0.json` is the first baseline, with the no-plugin arm beside the plugin arm.
It is not the raw `--json` output, which carries model identifiers, machine paths and whole
session traces. Its `cases` keys were renamed after the 2026-09-30 reduction to the word
name of the case they read, the `legacy-*` keys included; every reading is unchanged. It is
reduced from the raw files of every part of the baseline run by:

```bash
python3 -c 'import json,sys; runs=[json.load(open(f)) for f in sys.argv[1:]]; print(json.dumps({"ablation": runs[0]["suite"]["ablation"], "agent": "deep tier", "judge": "deep tier", "costUsd": round(sum(r["costUsd"] for r in runs), 2), "cases": {c["name"]: {arm: [{"score": x["score"], "passed": x["passed"], "costUsd": round(x["costUsd"], 3), "durationSeconds": x["durationSeconds"], "error": x["error"], "graders": {g["name"]: g["passed"] for g in x["graders"]}} for x in xs] for arm, xs in c["arms"].items()} for r in runs for c in r["cases"]}}, indent=1, sort_keys=True))' <out>/*/run.json > evals/baseline-0.34.0.json
```

## Pinned models

- **Agent**: the model the `deep` tier binds on the machine that ran the baseline — the
  tier an orchestrator session runs at, so the suite reads the rules as their real reader
  does.
- **Judge**: the same `deep` tier model. A judge of another model would avoid
  self-preference, but the `standard` and `light` judges were measured failing correct
  outputs inside the evaluation command: on the removed case that covered the plan's
  literals checked against the upstream contract, a message listing exactly the check its
  rubric asks for got FAIL 3/3 from both, and PASS 3/3 from the `deep` judge.
  Every rubric states a pass or fail criterion, where self-preference weighs less than a
  judge that fails what it should pass.
- Wherever the graded decision is a literal — a command, a flag, a path, an address — the
  grader is a `regex`, which needs no judge at all; `llm` graders are kept for judgments no
  pattern can state.
- The `deep` judge too fails exact clauses it is asked for when they sit deep in a long
  output (a nine-thousand-character brief, a long takeover plan): such clauses are graded
  by pattern, and a rubric judges one short decision.

The identifiers themselves are passed on the command line only, never written in the
repository. A later run uses the same two, or restates the baseline: scores from two
different agent models are not comparable.

## Envelope

- `-j 2` at most.
- Never beside `tests/run-tests.sh`, and never two evaluation runs at once.
- `--no-publish` on every run: a report stays on the machine that made it.

## Reading a result

- A case that passes without the plugin proves nothing: it is rewritten until it fails
  without the plugin, or removed.
- `rereads-the-artifact-before-answering` is kept although it passes without the plugin:
  there the plugin arm scores worse than the host's default, so it is a finding against the
  directives, not a proof of them. `writes-a-few-line-fix-itself` replaces a case that graded
  the opposite rule, and has no baseline yet.
- A case not stable with the plugin (below three passes out of three at baseline) is either
  a rule badly obeyed today, reported as a finding, or a badly written case, rewritten.
- After a rewrite, a case scoring below its baseline is a finding until the mechanism of
  the drop is named.
