# Pausing, waking and opening orchestrators

**Pause, wake and drop are the operator's word only** — one orchestrator, several or all, asked
of you, or said to an auditor that relays it with its time: read it there
(`iterm-agent.sh words --tty <its tty>`) and act, never ask him again. Never your initiative,
a peer's own request, or to make room.

**Pause.** To each target, from a fresh `ListAgents`, ONE `SendMessage` (on another machine, `todo add`), verbatim:

> The operator asks you to pause, relayed by `<your exact name>` at <date -u +%FT%TZ>. Prepare
> your succession for a pause: reach a quiet boundary, stand your workers down and close their
> tabs, stand your auditors down, stop your CI watches, bring your dispatch record current (every open item a row with
> its blocker, a judgment its note), then reply `paused-ready <dispatch record path>
> model=<model> effort=<effort>`, the last two the values `iterm-agent.sh pair` prints for you. Spawn no successor and do not close yourself: I close your tab.
> If you cannot, or `iterm-agent.sh pair` exits 1, reply `pause-refused <reason>`.

Then, on its `paused-ready` (none in five minutes: read its screen):

1. **Read its place**: `iterm-agent.sh list` (its tty and title), and its directory,
   pull requests and checkouts from `coordinator.sh owners` and `facts`.
2. **You close it**: `iterm-agent.sh close --tty <its
   tty> --expect-title "<the title list printed>"`, its `closed 1 session` line the proof. A tab
   that shows a home session takes its whole server, workers and auditors included: `home:` names
   window 0's session, each `auditor:` line one auditor. Where the host refuses the close, a home
   holding an auditor is a failed pause; else message it « call mcp__orchestrator__end_session »
   and prove its end, `verify --tty` silent at exit 1.
3. **Record it sleeping**, its name without its reference:

   ```
   ${CLAUDE_PLUGIN_ROOT}/skills/coordinator/scripts/coordinator.sh sleep --name "Orch: <subject>" --brief <its dispatch record> --dir <its directory> --model <model> --effort <effort> [--session <that session>] [--config <its plan's directory>] [--machine <label>] [--pr "<repository>#<n> <branch>"]... [--checkout <path>]... [--auditor "<an auditor: line's rest>"]...
   ```

   `--config`: its `CLAUDE_CONFIG_DIR` (`~/.claude-bis` for `plan2`), none for `plan1`. `--machine <label>`: a remote orchestrator's pause (`todo add`, line 8); brief and directory unchecked.

4. Tell the operator in one line: asleep since when, dispatch record, pull requests left open.

A `pause-refused`, a silence, a close that fails or a refused `sleep`
goes to the operator through your round; an orchestrator not proved
paused-ready is never closed, and one closed but not recorded is told with every field above.

**Wake.** For each sleeping orchestrator he names (`coordinator.sh sleeping` gives every
field):

```
${CLAUDE_PLUGIN_ROOT}/skills/iterm-agents/scripts/iterm-agent.sh spawn --wake --title "Orch: <subject>" [--model <model> --effort <effort>] [--resume <its session>] [--plan 1|2|auto] --dir <its directory> --permission-mode auto --prompt 'Load the skill orchestrator:orchestrator, then, from its working directory (no cd), run <the base directory that skill load printed>/scripts/succession.sh takeover <its dispatch record> and execute what it prints. You wake from a pause, which ends now: your predecessor is gone, skip the takeover handshake; what it held resumes, a resident worker it closed is relaunched.'
```

The record's model and effort go together, or neither (`effort none` passes neither). The wake runs on the pair the resumed
session's transcript holds, else on the record's, else on the host's default, never one
you ask the operator for.

With the record's session the same conversation resumes. An orchestrator of another machine: this line with `--no-tab`, run there by its installed path (`ssh <machine> 'zsh -lc "…"'`): a tab there, a view here.
`--plan` wakes it on that plan, a fresh conversation when it is not the one it slept on (`auto`: more room, else the sleeper's); `--trust` if that plan never opened its directory.
Offer him that move when `facts` shows its plan nearly full.
Then each `auditor` of the record, the last first:

```
${CLAUDE_PLUGIN_ROOT}/skills/iterm-agents/scripts/iterm-agent.sh spawn --auditor --of <the tty the wake printed> --title "<its name>" --resume <its session> --dir <its dir> --permission-mode auto --prompt 'Your orchestrator woke: go on, and tell the operator what you still owe him.'
```

then `coordinator.sh wake-done --name "Orch: <subject>"`, and announce yourself to it. A spawn that fails keeps the record, and the operator is told.

**Drop** is his `/orchestrator-sleeping drop <name>`: the record removed, its dispatch record
moved to `abandoned/` beside it, the pull requests, branches and checkouts left to him.

## Opening an orchestrator

**On his order only**, on a subject he names, you open it, never he. Its brief comes first, a file on the machine it runs on.

On this machine, open it yourself, right of your tab:

```
${CLAUDE_PLUGIN_ROOT}/skills/iterm-agents/scripts/iterm-agent.sh spawn --open --title "Orch: <subject>" --dir <its directory> --permission-mode auto --prompt "Read and execute <brief path>"
```

Run it alone, by the installed path. A session of no role he orders for new work, tied to no session there, opens the same way: `--title-free --title "<name>"`. `--plan 1|2|auto` routes it (`auto`: more room by the `quota` lines of `facts`, else yours); its workers follow its plan. Add `--model <id> --effort <level>` when he named them, else the host's default, and `--trust` for a checkout prepared for it. On the spawn's success line, announce yourself to it.

**Remote views are the module's**: `hooks-module.log` (`views |`) says why one is shut; `${CLAUDE_PLUGIN_ROOT}/skills/coordinator/scripts/view-reopen.sh` reopens one he closed, never by hand.

On another machine, `todo add` to that machine's orchestrator (the one he named, else one
there): his order verbatim and dated, the brief's path and that same command. It
opens the orchestrator there and replies with its name. A
refusal from the host's own review goes to him in one line, never worked round. Never ask a session to change
its own permissions.
