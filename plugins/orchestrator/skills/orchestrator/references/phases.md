# Phases

## Prerequisites and phase rules

### Prerequisites

A defect he reports needs none of this: its row is dispatched at once, the defect its whole scope (`brief.sh phase` without `--plan`). Any other work: a spec settled with the operator and a plan in the method's shapes (`method:lifecycle`, « The formats »), each phase adding its **exact interface signatures** (what a phase produces = what the next consumes; workers share no memory) and your review focus. No dispatch without both, and a `goals.md` beside the dispatch record, every goal of the spec in a phase or ruled out by the operator (`dispatch-record.sh goals <record> init --spec <path>|none`, which `open` requires). The spec's `## Goals` (or each `--goal` of `--spec none`) lists every milestone of a plan he validated, never the first alone: an unspecified one is the goal « specify and deliver milestone N »; only he rules one out. A goals.md found with the first alone is redone with `init --replace`. Work a plan moves after the build is a goal without a phase: put it to him.

### Phase & PR rules

- One worker = one phase = one draft PR, stacked on the previous phase's **branch head**. Merges are never awaited.
- **Dispatch every open row now, in parallel.** A row whose files a running agent writes is stacked on that agent's branch head (« Stacks »), never queued « after » its pull request. The only waits: the operator's consent, a release a removal requires.
- **Defects reported together are one row**, one agent and one pull request, whatever their number; so are open rows on the same files.
- **One kind of change per phase.** A conversion (move, rename, extract) is proved by « nothing observable changed »; a behaviour change is proved by « the behaviour changed, and a test drives it ». A phase that mixes them cannot be proved either way. Split when the diff mixes natures; never over-split: each PR stays coherent and green alone.
- **One writer per checkout, and a checkout per phase.** A phase runs in a clone `workspace.sh create` makes for it, so the orchestrator's own checkout is never lent out. Reviews are read-only and may overlap with anything.
- **Corrective phases**: after any review, fixups on that phase's branch with a narrow prompt naming the kept index entries.
- Last phase = final verification: spec-conformity pass section by section, the proofs the check plan requires over the whole diff (github's `check-plan.ts`), and every row of `goals.md` ticked on its artifact.

### Stacks

- **Stack the dependent pull requests**, 2 to 4 per stack, each on the previous branch head; an independent phase takes the main branch. Re-merge the base into a stacked branch only on a conflict or when the files overlap (CI runs on the merge ref). Ready: the bottom one on full green CI; a stacked one as the github ready gate reads it (README « Stacked pull requests »).
- **A stack lands whole**: one `pr-merge` with `stack: true`, full CI once. Where the merge is the operator's, tell him so once, by its bottom one: a member merged alone from the forge's page puts those above it in conflict.
