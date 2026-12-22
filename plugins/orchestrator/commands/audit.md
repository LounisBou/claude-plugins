---
description: Launch an auditor on the operator's words
argument-hint: <subject>
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/skills/iterm-agents/scripts/iterm-agent.sh:*), Bash(${CLAUDE_PLUGIN_ROOT}/skills/orchestrator/scripts/brief.sh:*)
disable-model-invocation: true
---

Run on the operator's word only: he types this command, in the session whose tab the
auditor should sit beside, or says « yes » to a proposed audit.

Usage: `/orchestrator-audit <subject>`. The subject becomes the title `Audit: <subject>`.

1. **His words are the brief.** The auditor has no mission but what he said. If his words do
   not say why he launches it and what he expects of it, ask him first, one `ask`. Then run,
   his words whole and as he said them:

   ```
   ${CLAUDE_PLUGIN_ROOT}/skills/orchestrator/scripts/brief.sh audit --subject <subject> --repository <repository> --briefs <the project's briefs directory> --words "<his words>"
   ```

   It writes the brief and prints its path and the report's. Add nothing of yours to it.
2. **Spawn**, beside the audited orchestrator: this session, or the one he names,
   with `--of <its tty>` (from `iterm-agent.sh list`) added to the line below:

   ```
   ${CLAUDE_PLUGIN_ROOT}/skills/iterm-agents/scripts/iterm-agent.sh spawn --dir <repository> --auditor --title "Audit: <subject>" --permission-mode auto --trust --prompt "Read and execute <brief path>"
   ```

   `--auditor` opens it as a window of the audited orchestrator's home, directly right of window
   0 (in no home: a tab left of its tab); it joins no chain. The auditor never closes it.
   On a non-zero exit, run the `move` the line on stdout prints and never relaunch; on
   « unverified » or « API is not available », read `list` and move the tab only if misplaced.
3. **The spawn's success line is its proof**, read once.
4. **Tell the operator** in one line: the tab, and the report path. Then carry on with your
   own work.
5. **Close its tab** only on his order:
   `iterm-agent.sh close --tty <its tty> --expect-title "Audit: <subject>"`.

$ARGUMENTS
