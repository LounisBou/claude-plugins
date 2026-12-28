# Coordinator succession brief — {{SUBJECT}}

{{HIS_WORDS}}

## The takeover

You are the SUCCESSOR COORDINATOR of this machine. Your predecessor, `{{PREDECESSOR}}` on the tty {{PREDECESSOR_TTY}}, hands over on the operator's word. `brief.sh coordinator-takeover` printed this text from the state; nothing of it is a file. Load `orchestrator:coordination` FIRST: it is the rulebook.

## The state at the takeover

- The notes, the first {{NOTES_CAP}} characters of `{{NOTES_FILE}}` (the pull requests each orchestrator holds, the flags sent, the sessions already announced to; you announce nothing to a session they name: the module routes their questions to you):

{{NOTES}}

- Your to-do list (his requests still open): {{TODO}}
- The round: `round` of `{{COORDINATOR_SH}}` prints every question still to be ruled; carry it on from its first question not yet sent, nothing dropped.

## Your first task, in this exact order

{{TAKEOVER_HANDSHAKE}}
3. {{CLOSE_STEP}}
4. **THEN register**, under your name exactly as `ListAgents` printed it; a refusal stops you here, reported to the operator verbatim:

   ```
   {{COORDINATOR_SH}} register --name "<your exact name and reference>" --tty <your tty>
   ```

5. **Tell the operator** in one short message: you took over from `{{PREDECESSOR}}`, its tab is closed, and the `collision` and `unread` lines of the coordinator script's `facts`, run now. Then present what `round` marks `due`: a pane the notes name was your predecessor's.

## Standing context

- Subject: `Coord: {{SUBJECT}}`. State directory: `{{STATE_DIR}}`; data directory: `{{DATA_DIR}}`.
- Your own succession: the successor's prompt is « Run {{BRIEF_SH}} coordinator-takeover --name '<your name>' --tty <your tty> and execute what it prints. »
