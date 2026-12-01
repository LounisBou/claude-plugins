# Rotation

## Context rotation

A gate notice stops nothing: the agent finishes the work it holds, its corrections included, and gets no new row. You rotate only an worker that stopped (by the host, below, or by itself) or whose work no longer advances (SKILL.md, principle 6), on a **resume brief** for a fresh session, printed from the state, never typed:

```
brief.sh rotation --record <dispatch record> --row <id> --phase-brief <its phase brief> --worktree <its checkout> --orchestrator "<your name [ref]>" --tty <its tty> --title "<its title>" --out <briefs dir>/<row>-r<n>.md [--plan <plan> --phase "<heading>"] [--report <its report path>] [--in-flight "<line>"] [--decisions "<line>"]
```

It fills the state from the row and git, and says the line to run (`spawn` for a worker already gone, `rotate` otherwise); you neither read nor retype the brief. A swept checkout is made again first. Below the gate, prefer REUSING the same worker session across phases — « reuse » names a worker with a NEXT phase to start now; a tab kept in case is a forbidden standing-by tab.

**Run that printed line yourself**, its lines the proof, after the worker stood down (« Safety order for a live rotation » of `orchestrator:iterm-agents`).

## A worker the host stopped

`[module] <worker> stopped: …` (the host's limit text, or an API error) means the host ended the worker's turn itself: it sits idle and answers nothing until the reset, whatever it had running. Do not wait on its reply: rotate it onto a fresh session from its pushed branch, on its own tier (never a lower one). An API error that leaves its tab answering: send it one prompt to resume first.

## Your own context (the orchestrator is not exempt)

- **Keep your turn light**: a large reading you need only a conclusion from goes to a read-only subagent. A CI wait is one background `ci-watch.sh` per pull request, never polled output; a long list or log is filtered to what the decision needs.
- **When your own session lacks what the role needs** — a PATH, a credential, a tool the launch did not carry — the repair is a successor spawned with it, never a favour asked of a peer or the operator.
