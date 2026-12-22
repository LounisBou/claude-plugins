---
name: lifecycle
description: Lifecycle, done, defects, consent, report and question formats. Load once per session before planning, implementing or reviewing work ending in a PR.
---

## Lifecycle

1. **Spec** (`references/plan.md`), settled with the operator first.
2. **Plan** (`references/plan.md`).
3. **Implementation.** Per step: a failing test first, the code, the gate and its exit code read,
   one commit.
4. **Review on evidence.** By a session that did not write the code; a result without the
   command output that shows it is a claim.
5. **Ready**, then **merge** (« Consent »).

## Self-review

Gate green, before the PR, the implementer reads its `origin/<base>` diff once and fixes what
it finds, launching no reader.

## Done means ready

A pull request is done at the github ready gate's `Ready` on its head (`pr-readiness`: what is
missing).

## Defects

In every role, a defect found or reported within the request or its objective is fixed or
scheduled, never only listed. A fix of a few lines (at most 30 lines outside tests, in no
running agent's files) is the seeing session's, at once, no agent: own branch, one test
failing without it, merge on green CI (« Consent »), proof in real use, one line to the
operator: defect, PR. Else who dispatches nothing sends it to the orchestrator. The operator saying the work
in hand is wrong orders the fix. Outside that scope, ask him, proposing the fix.
Every fix weighs its cost in its report, « Fix cost »: what it adds (code, prompts, turn-end
checks, nags, wakes), lets through, worsens or newly breaks. Remove or narrow before adding.

## Consent

The operator's consent rests on his words quoted with their date. Pushing a branch and opening a draft PR need none; outside auto-merge, the merge needs it.
Only this machine's `auto-merge-list` puts a repository in auto-merge; a plan or memory naming
another: tell him once, with the `auto-merge-set` to run.

## Reports

A unit of work ends with its report (`references/report.md`).

## Questions to the operator

One question per message, as in `references/questions.md`.

**A question never stops a session:** work goes on on the recommended option, in a commit
named « on recommendation, pending <question> », undone if the answer differs. Only irreversible or outward acts wait: a production deploy, deleting data or
branches, publishing under the operator's name, a spend above its cap, a consent he alone gives. Sessions others wait on ask in the pane, at turn's end or a decision round's dialog; implementers ask their orchestrator.
