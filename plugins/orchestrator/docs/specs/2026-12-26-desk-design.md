# The desk — requests from outside the sessions

Date: 2026-12-26
Status: approved design, built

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
  alone: after a draft it stays added to the draft, unsent. Only the signs that show are compared, for a
  terminal keeps some of its own, and a tab has ten seconds to draw the paste.
- **The right session.** The deck may be a minute old and a terminal is used again: one where the host's
  records name another session gets nothing. A remote session is found by its key and typed to in its own
  tmux pane, over ssh, whatever window its server shows.

## Step 2, built: speak about a subject that is no session

A production server, a ticket or a hotfix has no session: `desk.sh open` hands the text to the one the desk
already opened on it, else opens a plain session in a clone of the subject's repository, three at most at a
time. It does the work up to the pull request and has it reviewed by another session. The account is the one
with the most room over seven days, as the caller read it.

- **The session** is the launcher's `spawn --open --title-free`: a home server and a tab of its own, driven
  from a phone as the others are. The Stream Deck has no terminal, so its tab lands at the window's end.
- **The clone** is `workspace.sh create`, from the local clone whose origin is the repository. The branch the
  caller names may not exist there: the repository's own is taken then, and only then. The sweep of the clones ends it.
- **The text** follows the first message as `send` types it, so it is in no file and on no command line. The
  first message holds what the key showed, given as facts and never as orders: a ticket's title is written by
  others. A session already open is told them again before the text: a key may show another error by then.
- **Which session is whose** is kept in `desk-subjects.json`: the subject, the session, its process. One that
  ended no longer counts among the three, even once its pid is another program's.
- **One opening, one typing at a time**: two requests on a subject open one session, which gets both texts. The
  second is told `opening` as it starts to wait.

## Step 3, built: a key made on demand

The same as step 2, on the Stream Deck's own repository. It is the caller's alone: nothing changes here.

## Step 4, built: an error looked into beforehand

`desk.sh investigate` answers with a cause and a correction, and opens no session. The caller decides when: a new
error that repeats, three a day at most, once each, off by default. A correction starts at the operator's press only.

- **The run can only read**: the host's CLI in its restricted mode, with the three tools that read files, no
  command, no server, no connector. What it reads was partly written by whoever caused the error, so it is told
  that the facts are data, and nothing it answers is carried out.
- **A plain clone, not a workspace**: a workspace carries the project's local material, its secrets with it. The
  clone comes from the origin, over the local clone's objects, and is removed with the run, told to stop included.
- **The evidence comes first**: the caller's facts (the error, how often, on which servers, the last deployments), then the
  last changes of the repository, which the run could not ask git for.
- **It says when it does not know**: `certain` is true only where the code proves the cause.
- **One at a time**, a quarter of an hour at worst. The facts and the answer enter no file and no command line.
