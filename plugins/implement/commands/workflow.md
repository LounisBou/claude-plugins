---
name: workflow
description: Run a large task as a workflow of many agents (audit, migration, cross-checked research)
argument-hint: <task>
---

Run this as a dynamic workflow, with the Workflow tool: $ARGUMENTS

Load the `workflow-authoring` skill first. Say in one line the stages and how many agents, then launch: ten agents at most unless the task names more. Agents that read or write code run on `sonnet`, those that judge on `opus`; a finding counts once a second agent confirmed it; an agent that writes has `isolation: "worktree"` and pushes its branch, with no pull request: you merge the branches into one, for one pull request and one CI.
