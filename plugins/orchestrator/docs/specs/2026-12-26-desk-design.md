# The desk — requests from outside the sessions

Date: 2026-12-26
Status: approved design, step 1 built

## Why

A key of the Stream Deck knows what it is about (a session, a server, a ticket) and the operator can
talk to it. Something must take the words to the session they are for. One answer serves every key: a
small program with no model in it, run by the caller. It works with no session open, at once and for
free. The coordinator would have to run, and every request would fill its context.

## Rules

- The key decides who receives a request, never a model.
- Nothing leaves without the operator's press.
- A text is never typed over another, nor where a question is on the screen or a decision awaited. It
  goes to the clipboard there.
- An id is handed over once. The id and its outcome are kept a day, the text never.
- No sound and no dictated text enters a file, a log or a command line.
- A dictated request approves nothing: a merge, a deployment, a decision stay asked in the supervision.

## Step 1, built: speak to a session

`desk.sh listen` records, `desk.sh send` hands the text over (the repository's `contracts.md`, « Desk »).

- **The microphone.** macOS gives it to the application a process was born of, and the Stream Deck's is
  signed without that right. The recorder is therefore started by iTerm2, in a tmux server of its own
  that outlives the recording: 0.3 s to start when it runs, 0.7 s more when it does not.
- **One recording at a time.** The desk shares the lock of the remote views' dictation.
- **An empty prompt.** tmux tells a hint, which is dimmed, from typed text. A tab of iTerm2 does not:
  there the text is pasted all the same. In both, Enter is pressed only once the prompt holds the text
  alone: after a draft it stays added to the draft, unsent.
- **The right session.** The deck may be a minute old and a terminal is used again: one where the host's
  records name another session gets nothing. A remote session is found by its key and typed to in its own
  tmux pane, over ssh, whatever window its server shows.

## Next, each usable alone

1. **A subject that is no session** (production, a ticket, a hotfix): the session the desk already opened
   on it, else a new plain session in a clone of the subject's repository, three at most at a time. It does
   the work up to the pull request and has it reviewed by another session. The account is the one with
   the most room over seven days, as the caller read it.
2. **A key made on demand**: the same, on the Stream Deck's own repository.
3. **An error never seen**: an inquiry that can only read, over what the desk gathered first. Off by default.
