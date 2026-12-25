# Review thresholds

Read before a review or comments round, a verdict, recording a round or saying a pull request is ready, and a rebase. A light-lane pull request owes no E2E and no review: no plan, no round, `Ready` on its green CI. Until 2026-12-23 the gate names `review: no record` on half of them (a trial): plan `review: one-pass`, a light-tier reader, a correction round for a critical only. A small one gets a plan for a named risk (security, data, money, an irreversible act). The evidence review is owed on every other agent-produced pull request; the norms check is on demand (`norms: required` in the check plan).

## Thresholds a verdict never crosses

They hold at every step of the loop, whatever the rest of this file adds.

**ONE review round, then ONE correction, and you close it, whatever the check plan's `review` max.** Rounds repeated until nothing is left are the operator's own, by hand, never yours. The review round: ONE independent pass, in ONE review session, its readers sized by its lines outside tests (`review-round.md`); the norms check in it only where the plan requires one (`norms: required`). The review session verifies its findings on the artifact and grades them against the design: critical is what contradicts the design or the architecture. A critical finding is kept and corrected before the merge, and so is an important one a few lines correct; any other important one is opened as a finding (`dispatch-record.sh open`, no `--seen`) for the operator's ruling, or set aside with its one-line reason; a minor is dropped. The correction: ONE phase carrying the kept items only, with no second reading (his ruling, 2026-12-26): the gate's review record is written once, at the reviewed head, and stands at the correction's head, `Ready` on its green CI. No round past it, no over-correction; every other text of this plugin points here for the rounds and states none of its own. A rebase keeps the review; one that changes the diff voids the other records.

**Ready is the github ready gate's, at the current head** (`method:lifecycle`, « Done means ready »): you never declare it. The gate puts `Ready` (a record, or the call `ci-watch.sh`'s green line ends with: run it), and `pr-readiness <n> ready` names what is missing. `Ready` on: in auto-merge you merge; outside it, tell the operator « ready ».

## Scope

- **The scope of a correction is the defect reported, nothing more.** An adjacent case, whoever finds it, is a finding unless seen to happen, never added to the correction in hand. New functional scope is the USER's call: relay, never decide. **Arbitrations are relayed with their context**: what the thing is on the screen or in the data, the two readings, and what each costs — never a bare identifier.
