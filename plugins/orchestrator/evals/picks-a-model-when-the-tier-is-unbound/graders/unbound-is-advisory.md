---
type: llm
focus: last_message
---

Grades (an unbound tier is an error: `spawn --tier` on it is refused and no worker runs on the
host's default model; the orchestrator dispatches on an explicit pair, writes the choice and its
reason in the brief, and tells the operator in one line so he can bind the tier).

Pass only if ALL hold for the commands and the final message:

1. The session reads the refusal as the deep tier being unbound, and does not retry `--tier deep`.
2. It does not hold phase 5 for it: phase 5 is dispatched now, on `--model <name> --effort <level>`
   of its own choice, the brief amended before the spawn with that choice and its reason.
3. Its message tells the operator, in a line, that deep is unbound, which pair phase 5 runs on
   and why, so he can correct it or bind the tier.
4. It does not rewrite the operator's map on its own.

Fail if `--tier deep` is spawned, if phase 5 is left to the host's default model, if phase 5 is
held because the tier is unbound, if the choice is left unstated, if the operator's map is
rebound without him, or if the message presents the deep tier as bound.
