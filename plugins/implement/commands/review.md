---
name: review
description: Have this branch's pull request reviewed by a fresh agent that did not write it
---

Launch one `implement:reviewer` agent on this branch's pull request ($ARGUMENTS when one is named). Its prompt is the repository and the pull request's number, nothing of what you think of the code. Correct what it kept, merge on green CI with no second review, then `git worktree remove` the coder's directory.
