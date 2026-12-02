---
description: Live sessions with their measured context fill
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/skills/coordinator/scripts/coordinator.sh:*), Bash(ls:*), Bash(jq:*), Bash(date:*), Bash(cat:*), ListAgents
---

Show the orchestrator who is near the rotation gate.

The hooks module answers, typed or called: an orchestrator reads itself and its workers
alone. The steps below run only when that answer fails.

1. Your sessions: yourself and the live workers you launched (`ListAgents`), never another
   orchestration's. A coordinator keeps every live one.
2. Read each `<module>/measure/<id>.json` (`<module>`: `module=` of `${CLAUDE_PLUGIN_ROOT}/skills/coordinator/scripts/coordinator.sh roots`).
   Your id is `$CLAUDE_CODE_SESSION_ID`; a worker's, the `sessionId` of the
   `sessions/*.json` of your config directory bearing its name.
3. One table: name, context %, updated. Mark sessions past their gate with ⚠.

$ARGUMENTS
