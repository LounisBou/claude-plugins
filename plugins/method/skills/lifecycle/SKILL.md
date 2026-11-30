---
name: lifecycle
description: The method every role follows - lifecycle, definition of done, defects, consent, report and question formats. Load once per session before planning, implementing or reviewing work ending in a PR.
---

# The method

## The lifecycle

1. **Spec.** What and why, with its `## Goals`, settled with the operator first.
2. **Plan** (`references/plan.md`).
3. **Implementation.** Per step: a failing test first, the code, the gate and its exit code read,
   one commit.
4. **Review on evidence.** By a session that did not write the code; a result without the
   command output that shows it is a claim.
5. **Ready**, then **merge** (« Consent »).

## Self-review

Gate green, before the pull request opens, the implementer reads its diff against
`origin/<base>` once and fixes what it finds, launching no reader.

## Done means ready

A pull request is done when the github ready gate puts `Ready` at its head; `pr-readiness` says
what is missing.

## Defects

In every role, a defect found or reported within the request or its objective is fixed or
scheduled, never only listed: who dispatches nothing sends it to the orchestrator to dispatch.
The operator saying the work in hand is wrong orders the fix. Outside that scope, ask him,
proposing the fix.

## Consent

The operator's consent rests on his words quoted with their date. Pushing a branch and opening a draft pull request need none; outside auto-merge, the merge needs it.
Only this machine's `auto-merge-list` puts a repository in auto-merge. A plan or memory saying so
of another: tell him once, with the `auto-merge-set` to run.

## Reports

A unit of work ends with a report as in `references/report.md`.

## Questions to the operator

One question per message, as in `references/questions.md`.

**A question never stops a session:** all work goes on, what depends on the answer on the
recommended option, in a commit named « on recommendation, pending <question> », undone if the
answer differs. Only irreversible or outward acts wait: a production deploy, deleting data or
branches, publishing under the operator's name, a spend above its cap, a consent he alone gives. A session others wait on asks in the pane or at its turn's end, never in a
dialog; an implementer asks its orchestrator.
