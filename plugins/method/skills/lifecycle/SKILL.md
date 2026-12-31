---
name: lifecycle
description: Lifecycle, done, defects, consent, report and question formats. Load once per session before planning, implementing or reviewing work ending in a PR.
---

## Lifecycle

1. **Spec** (`references/plan.md`), settled with the operator first.
2. **Plan** (`references/plan.md`).
3. **Implementation.** Per step: a failing test first, the code, the tests of what it touched, one commit.
   The whole suite is CI's, once, on finished work; a trial plays what changed. In auto-merge, a batch
   shares one PR. Explain a red run before any rerun.
   Self-review: before the PR, read its diff once, fix what it shows.
4. **Review on evidence.** By an agent or session that did not write the code; a result without its
   command output is a claim.
5. **Ready**, then **merge** (« Consent »).

## Done means ready

A PR is done at the github ready gate's `Ready` on its head (`pr-readiness`).

## Defects

A defect seen (in service, a test, his report) within the request or its objective is
fixed or scheduled. One only read in code is listed for his ruling. A fix of at most 30 lines outside
tests, in no running agent's files, is the seeing session's: own branch, one test failing
without it, merge on green CI (« Consent »), one line to him. In an orchestration, who dispatches nothing sends it to the orchestrator. His saying the work in hand
is wrong orders the fix. Outside that scope, ask him.
Every fix weighs its cost in its report, « Fix cost »: what it adds (code, prompts,
checks, nags, wakes), lets through, worsens or breaks. Remove or narrow before adding.

## Consent

The operator's consent rests on his words quoted with their date. Pushing a branch and opening a draft PR need none; outside auto-merge, the merge needs it.
Only this machine's `auto-merge-list` puts a repository in auto-merge; a plan or memory naming
another: tell him once, with the `auto-merge-set` to run.

## Reports and questions

A unit of work ends with its report (`references/report.md`). One question to the operator per message
(`references/questions.md`).

**A question never stops a session:** work goes on on the recommended option, in a commit
named « on recommendation, pending <question> », undone if the answer differs. Only irreversible or outward acts wait: a production deploy, deleting data or
branches, publishing under the operator's name, a spend above its cap, a consent he alone gives. An agent asks its session, in its report; an orchestration's implementer, its orchestrator.
