#!/usr/bin/env python3
"""iTerm2 session management for the orchestrator, over the app's own API.

The bash entry point beside this file resolves an interpreter and runs launcher.ts, which
hands its request over here.
Every subcommand keeps the name, the options, the output and the exit codes the shell
version had, because skills, commands and briefs call it by those.

Why the API rather than AppleScript. The old path TYPED the launch command into a fresh
shell, and everything expensive came from that: a command truncated past a few hundred
characters while the script reported success, a startup question eating the first
keystroke twice in one night, quoting that died on a non-ASCII byte under a C locale, and
a tab placement that needed Accessibility, the app in front, and a focus flicker per move.
`async_create_tab` takes the command and the index directly, so none of those exist here.

What did not change: the tty is still a claim, and the process on it is still the fact.
A spawn is not done until the host CLI is seen in `ps`.
"""

import argparse
import asyncio
import atexit
import collections
import contextlib
import datetime
import errno
import fcntl
import functools
import glob
import hashlib
import io
import json
import logging
import os
import re
import shlex
import signal
import subprocess
import sys
import uuid
import time

import conversation_tail
import tab_order


class _AsyncioSocketNoise(logging.Filter):
    """Drops the library's own "Task exception was never retrieved" tracebacks (§29):
    getting the app object subscribes it to layout and focus notifications dispatched as
    tasks of their own, and the ones mid-flight when a step's connection closes end on that
    socket and are reported — by the loop's default exception handler, through this logger,
    regardless of which loop owned the task or when it is collected — as noise on every
    spawn. Every other record passes: a diagnosis the stream exists to carry is not of this
    shape."""

    def filter(self, record):
        if not record.getMessage().startswith("Task exception was never retrieved"):
            return True
        exc_info = record.exc_info
        if not exc_info or not exc_info[0]:
            return True
        return not exc_info[0].__name__.startswith("ConnectionClosed")


logging.getLogger("asyncio").addFilter(_AsyncioSocketNoise())

HOST_CLI = os.environ.get("ORCHESTRATOR_HOST_CLI", "claude")
STATE_DIR = os.environ.get("ORCHESTRATOR_STATE_DIR") or os.path.join(
    os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude"),
    "claude-orchestrator",
)
# The data root (core's orchestration.ts, read here as the generated `roots.json`). What runs or
# is trusted stays on STATE_DIR, the protected root: the venv, the launch files under prompts/,
# the server catalogue, the tier map, the coordinator's and the sleepers' records. What any
# session writes (the chains, the auditors' records, the logs) is under
# DATA_DIR, the directory the protected root's data-root file names. Nothing read from DATA_DIR
# decides what runs.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "core", "roots.json"),
          encoding="utf-8") as _fh:
    ROOTS = json.load(_fh)


def data_root_of(root):
    """The data root the protected root `root` places, as core's parseDataRoot reads its file:
    the first group of its `dir` matched in full by roots.json's `dir_pattern`, once its whole text
    matched roots.json's `text_pattern` in full; else `root`, for a file absent, unreadable, not
    that strict JSON, of another version, or whose `dir` the pattern refuses."""
    try:
        with open(os.path.join(root, ROOTS["file"]), encoding="utf-8") as fh:
            text = fh.read()
        if not re.fullmatch(ROOTS["text_pattern"], text):
            return root
        value = json.loads(text)
    except (OSError, ValueError):
        return root
    if not isinstance(value, dict):
        return root
    version, directory = value.get("version"), value.get("dir")
    if isinstance(version, bool) or version != ROOTS["file_version"] or not isinstance(directory, str):
        return root
    match = re.fullmatch(ROOTS["dir_pattern"], directory)
    return match.group(1) if match else root


DATA_DIR = data_root_of(STATE_DIR)


def open_data_file(path, flags, mode=0o600):
    """A file of the data root opened by `os.open`, refusing a link. A session may plant a
    symlink in a directory any session writes; a write through it would truncate or append to
    the file it points at, a protected one included. The last component is opened with
    O_NOFOLLOW, and no directory between the data root and the file may be a link (the data
    root itself may be one: the operator names it). Raises OSError (ELOOP) on a link."""
    below = os.path.relpath(os.path.dirname(path), DATA_DIR)
    walked = DATA_DIR
    for part in [] if below == "." else below.split(os.sep):
        walked = os.path.join(walked, part)
        if os.path.islink(walked):
            raise OSError(errno.ELOOP, "a link in the data root, refused", walked)
    return os.open(path, flags | os.O_NOFOLLOW | os.O_CLOEXEC, mode)


PROMPTS_DIR = os.path.join(STATE_DIR, "prompts")
# The tabs' order of the app as the last read of it found it, what a restart keeps when iTerm2 does
# not answer; and the record of each tab's place (tab_order.py), what a reopened session goes back to.
ORDER_FILE = os.path.join(STATE_DIR, "iterm-order.json")
# The commands that move, open, close or list a tab: each keeps the order after it, when it reached the app.
ORDER_CHANGERS = ("spawn", "close", "move", "rotate", "home", "home-release", "list")
# The most a read of the app's order may take, and whether this process's API calls have answered.
LAYOUT_WAIT = 15
ANSWERED = False
CHAINS_DIR = os.path.join(DATA_DIR, "chains")
AUDITORS_DIR = os.path.join(DATA_DIR, "auditors")
# The pair an auditor given none runs on: the newest Fable by its family alias, at the effort
# every Fable auditor was launched with by hand before.
AUDITOR_MODEL, AUDITOR_EFFORT = "fable", "high"
SELF_TTY = os.environ.get("ORCHESTRATOR_SELF_TTY", "")


def tmux_owner():
    """The chain owner of a caller inside a tmux pane, or "" outside one.

    Every window of a tmux server inherits the server's ITERM_SESSION_ID, so the app's
    session id names no one session there; the pane does. The owner is
    `tmux:<socket path>:<pane id>`, the socket being the first comma-separated field of TMUX.
    The hooks module states the same rule (stop-gate.ts, `chainOwner`)."""
    tmux, pane = os.environ.get("TMUX", ""), os.environ.get("TMUX_PANE", "")
    return "tmux:%s:%s" % (tmux.split(",")[0], pane) if tmux and pane else ""


# The caller's chain owner, for a dry run that has no app to ask (§26).
SELF_ID = tmux_owner() or os.environ.get("ORCHESTRATOR_SELF_ID", "")
# The shell the tab runs the launch through. A LOGIN shell, so the session inherits the
# operator's environment — the package manager's binaries included — instead of the bare
# default the app hands a program run directly (§22). Non-interactive `-l` reads the
# profile files and not the interactive ones: the environment without the prompt.
LOGIN_SHELL = os.environ.get("ORCHESTRATOR_LOGIN_SHELL") or os.environ.get("SHELL") or "/bin/zsh"
# The operator's server catalogue, beside the tier map and owned the same way: named
# definitions in the host's own shape, and a `default` list of the elementary ones every
# agent gets. The plugin writes an empty one at install and never guesses a definition —
# what a machine offers is the operator's to say (§42).
MCP_CATALOGUE = os.environ.get("ORCHESTRATOR_MCP_CATALOGUE") or os.path.join(STATE_DIR, "mcp.json")
SPAWN_TIMEOUT = int(os.environ.get("ORCHESTRATOR_SPAWN_TIMEOUT", "30"))
# Where the host keeps one directory per checkout and one transcript per session. The mode
# a session actually came up in is read there: the process line says what was ASKED for,
# and the two are not the same thing for every model (§43).
PROJECTS_DIR = os.environ.get("ORCHESTRATOR_PROJECTS_DIR") or os.path.join(
    os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude"), "projects")
# The transcript appears when the session takes its first prompt: about three seconds after
# the launch on a quiet machine. Measured on the 1 449 spawns of 2026-11-13 to 11-21 that were
# not refused (a few read under a wait the caller had raised by hand, which is how starts of
# 25 to 61 s were read at all): 22 s at the 99th percentile, 29 to 37 s on the loaded days
# 11-20 and 11-21, 61 s at the slowest. Ninety seconds is that slowest with half again as much
# room: a slow start is waited for, not refused with its tab closed (§29). A session truly
# parked is told apart by its screen, read when the wait ends (`unread_refusal`). A refusal
# comes after SPAWN_TIMEOUT + this wait + the screen read + the close, about 150 s: a caller's
# deadline is core's SPAWN_TIMEOUT_MS (180 s), held above it by scripts/contracts.test.ts.
MODE_TIMEOUT = int(os.environ.get("ORCHESTRATOR_MODE_TIMEOUT", "90"))
DRY_RUN = bool(os.environ.get("ORCHESTRATOR_DRY_RUN"))
# The host's effort levels. A tier may bind one with its model: effort moves token spend
# as much as the model family does.
EFFORTS = ("low", "medium", "high", "xhigh", "max")
# The effort an agent's tier runs at when the operator's map binds the tier a model alone
# (decision 3 of docs/agent-dispatches.md, dated there). Every tier has one, the deep tier
# included: an agent never takes its calling orchestrator's effort, which was medium on a deep
# agent. An effort the map binds wins over it.
SHIPPED_TIER_EFFORTS = {"deep": "medium", "standard": "high", "light": "medium"}
EFFORT_LIST = "low, medium, high, xhigh or max"
# The session-name shape is core's (names.ts), read here as the data `npm run core` writes beside
# the plugin's copy of core: the role words, in the order a listing shows them, and the subject's
# pattern (1 to 25 characters, no blank at either end). A missing or broken file stops the
# launcher: a title it cannot check is never launched.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "core", "names.json"),
          encoding="utf-8") as _fh:
    NAMES = json.load(_fh)
ROLE_WORDS = tuple(NAMES["roles"])
_WORD = {role: word for word, role in NAMES["roles"].items()}
ORCH, COORD, AUDIT, WORKER = (_WORD[role] for role in ("orchestrator", "coordinator", "auditor", "worker"))
# The words read beside those, former ones and the review session's, each standing for the written
# word of its role: a title carrying one is decided on as that word's.
_FORMER_WORD = {word: _WORD[role] for key in ("former", "review") for word, role in NAMES[key].items()}
READ_WORDS = ROLE_WORDS + tuple(_FORMER_WORD)
WORKER_WORDS = (WORKER,) + tuple(word for word, written in _FORMER_WORD.items() if written == WORKER)
# The resume window and the plans' directories, data the checkouts' sweep (workspace.ts) reads too.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "orchestrator",
                       "scripts", "lib", "resume-window.json")) as _fh:
    RESUME = json.load(_fh)
# The launcher's argument set is core's (launcher.ts), read here as the generated `launcher.json`:
# the request's version, and each option's default for a request that leaves it out.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "core", "launcher.json"),
          encoding="utf-8") as _fh:
    LAUNCHER_ARGS = json.load(_fh)


def args_of(command, options=None, **given):
    """The attributes a command reads: each option of `command` in core's argument set at its
    default, then `options` (a request's), then `given`."""
    spec = LAUNCHER_ARGS["commands"][command]
    values = {}
    for option in spec["options"]:
        kind = option["kind"]
        values[option["dest"]] = (False if kind == "flag" else True if kind == "off"
                                  else [] if kind == "list" else option.get("default", ""))
    for name in spec.get("positionals", []):
        values[name] = ""
    values.update(options or {})
    values.update(given)
    # `ps` takes a tty's bare name (ttys005, pts/3), the app and tmux only its device path.
    for name in ("tty", "old_tty", "left_of", "right_of"):
        if re.fullmatch(r"tty\w+|pts/\d+", values.get(name) or ""):
            values[name] = "/dev/" + values[name]
    return argparse.Namespace(**values)


def args_from_line(command, words):
    """The attributes a command line makes, read by the launcher's entry (the suite's cases that
    call a command in this process); a line it refuses exits as the entry does."""
    sys.stdout.flush()
    sys.stderr.flush()
    done = subprocess.run(["bash", LAUNCHER_SH, command] + list(words), stdout=subprocess.PIPE,
                          env=dict(os.environ, ORCHESTRATOR_PRINT_REQUEST="1"))
    if done.returncode:
        sys.exit(done.returncode)
    request = json.loads(done.stdout)
    args = args_of(command, request.get("options") or {})
    rest = request.get("rest")
    if rest:
        args.spawn = args_of(rest["command"], rest.get("options") or {},
                             unknown=rest.get("unknown") or [])
    return args


def request_of(command, **options):
    """A request of the argument set's version, for a command this adapter starts itself."""
    return {"version": LAUNCHER_ARGS["version"], "command": command, "options": options}


def name_shape(*words):
    """A name of one of `words`, written the current way: the word, its colon, a blank, then the
    subject. It ends on `\\Z` and not on `$`, which in this language matches before a trailing
    newline as well: a name is one line."""
    return re.compile(r"^(%s): %s\Z" % ("|".join(words), NAMES["subject"]))


# A title reads `Orch: <subject>` or `Work: <subject>`: two roles, and a subject held to the
# shape. It is the session's NAME (§24), so it is the operator's format or it is nothing an
# orchestrator can recognise in a listing — a successor once came up as `steward-successor`
# because the launcher took whatever was typed (§39). The roles are SHORT and the subject is
# capped because the operator read his window and could not tell one agent from another at a
# glance (§42); a derived name is held to the same shape, which is also what stops a successor
# coming up under a whole launch line — a session the older launcher named carries the prompt
# in its own process line, measured live at 366 characters. The title travels through a launch
# file and back out of the process table, where a second line is not part of a name; a name
# that reads as empty, or as its trimmed twin, never reaches a listing (§45).
TITLE_SHAPE = name_shape(ORCH, *WORKER_WORDS)
# An auditor's title, and ONLY an auditor's (§52). An auditor reads an orchestrator's method
# and results; it is neither that orchestrator's successor nor one of its agents, and the
# operator tells the three apart in his window by the role word. So `Audit:` is accepted
# under --auditor alone and refused everywhere else, the way `Orch:` is refused on a plain
# anchor: a title is a claim about what a session is, and the launcher holds it to that.
# An auditor's NAME, as a succession derives it from the caller: the strict title above, or
# one whose role word carries a qualifier, « Audit neutre : <subject> », the name an auditor
# the operator launches by hand may take. Accepted only where the name is read, never typed:
# a typed audit title is still the strict one, under --auditor alone.
AUDIT_NAME_SHAPE = re.compile(r"^%s(?: [^\s:]+)* ?: %s\Z" % (AUDIT, NAMES["subject"]))
# The coordinator's own successor's title, and ONLY that spawn's. The coordinator sits above
# every orchestrator on the machine, so the operator tells its tab apart from an auditor's or
# an agent's the same way: by the role word. `Coord:` is accepted under
# --coordinator-successor alone and refused everywhere else, the way `Audit:` is refused
# outside --auditor.
COORD_TITLE_SHAPE = name_shape(COORD)
COORD_ROLE = COORD + ":"
ORCH_ROLE = ORCH + ":"
# A title that reads none of the role words (a probe's, a hand-named tab) has no role and gets
# the narrowest tool set.
ROLE_PREFIX = re.compile(r"^(%s) ?:" % "|".join(READ_WORDS))
# A name of the former shape, `Orch : x`, a blank before the colon: sessions started, and
# briefs and records written, before the change carry it until they are replaced. Every name
# that comes in, typed or read, is taken the current way, `Orch: x`, so a title is always
# written the current way and two spellings of one name are one name.
FORMER_ROLE = re.compile(r"^(%s) : " % "|".join(READ_WORDS))


def current_name(name):
    """`name` with a former-shape role written the current way; any other name as given."""
    return FORMER_ROLE.sub(r"\1: ", name, count=1) if name else name
# What a session of a role is not given: tools no such session has ever called, each
# one a schema the host sends on EVERY call (§65). Artifact is removed by name and never
# through the host's `enableArtifact` setting, which also drops the « Scratchpad
# directory » line every agent brief relies on.
LEAN_REMOVED = ("Artifact", "SendFeedback", "Workflow", "ScheduleWakeup", "ReportFindings")
# The tools only an orchestrator calls, registered in every session too: an implementer agent
# is never given them, a title of no role being read as an agent's. `settle` is not one of them:
# a session of no role asks the operator with `ask` and closes what it asked with `settle`, and
# the module registers neither for an agent.
ORCH_TOOLS = ("mcp__orchestrator__review", "mcp__orchestrator__supervision",
              "mcp__orchestrator__declare_wait")
ORCH_TOOLS_KEPT = (ORCH, COORD, AUDIT)
# The servers an orchestrator never calls, about 8.5 thousand tokens of schemas on every call:
# its agents run them. A server's name removes each of its tools; `--keep-tool` brings one back.
PR_REVIEW_SERVER = "mcp__pr-review"
ORCH_SERVERS_UNUSED = ("mcp__cloudflare", "mcp__bugs-bot", "mcp__norms", "mcp__implement")
ORCH_UNUSED = ORCH_SERVERS_UNUSED + (PR_REVIEW_SERVER, "ReadNotifications")
# What a coordinator or an auditor never calls beyond those servers: they review, fix and record
# nothing.
WATCHER_UNUSED = ORCH_SERVERS_UNUSED + (PR_REVIEW_SERVER, "mcp__orchestrator__review",
                                        "mcp__github__light_ci", "mcp__github__record")
# What an implementer never calls: it asks its orchestrator, never the operator by dialog, and
# deploys, triages bugs and runs pr-review's loop nowhere. The spawns that do keep theirs: the
# bugs-bot agent `mcp__bugs-bot`, a comments agent `mcp__pr-review`.
AGENT_UNUSED = ("AskUserQuestion", "mcp__cloudflare", "mcp__bugs-bot", PR_REVIEW_SERVER)
# The plugins a role never uses, by name, set false in the launch's own --settings
# `enabledPlugins` under each key the host's install record holds for that name: their skills,
# commands, agent types and hooks leave that session, and the operator's settings are not touched
# (probed on host 2.1.325: pr-review and pr-review-toolkit off took 2,995 tokens off the first
# call). A spawn that keeps `mcp__pr-review` keeps both pr-review plugins too. A plugin goes off
# with the one it depends on (implement with superpowers): left on, the host does not load it and
# counts an error.
PR_REVIEW_PLUGINS = ("pr-review", "pr-review-toolkit")
# A review session and an auditor implement nothing: superpowers (its start text, read again after
# every compaction, and its skills) and implement go (his word, 2026-12-22; 122 review sessions in
# 24 hours on three machines carried that text). A review keeps norms, which its round may run.
REVIEW_SESSION = "review"
ROLE_PLUGINS_OFF = {WORKER: PR_REVIEW_PLUGINS,
                    REVIEW_SESSION: PR_REVIEW_PLUGINS + ("superpowers", "implement"),
                    AUDIT: ("superpowers", "implement"),
                    ORCH: PR_REVIEW_PLUGINS + ("superpowers", "implement", "norms")}
# The host's own switches for what it adds to a session's context on its own. The first is
# internal and undocumented, the second too: a probe proves each on the host version that
# ships with a change to this list, and a launcher test keeps the keys passed.
TOTAL_TOKENS_ENV = "CLAUDE_CODE_TOTAL_TOKENS_REMINDER"
COMPACT_WINDOW_ENV = "CLAUDE_CODE_AUTO_COMPACT_WINDOW"
SILENT_TURN_ENV = "CLAUDE_CODE_SILENT_TURN_REMINDER"
# A `Work:` agent's compaction window comes from the preparation (spawn-prep.ts), an orchestrator's and an
# auditor's from the module (hooks/compaction.ts); any other role's is the operator's own setting unless the launch is
# given one.
# The skills the account syncs from the web app are listed under this prefix, thirteen of
# them on this machine, about 2.1 thousand tokens on every call, and no session has invoked
# one. The host's `syncClaudeAiSkills: false`, passed in a launch's own --settings, hides
# them for that invocation only and moves nothing: the same key in the operator's user
# settings would move the synced directory to the trash.
SYNCED_SKILLS_PREFIX = "anthropic-skills:"
SYNCED_SKILLS_SETTING = "syncClaudeAiSkills"
# The coordinator's bar counts the round's open questions, and the host re-runs a bar at rest
# only every `refreshInterval` seconds (the statusbar sets 30). The coordinator alone re-runs it
# every 2 s, about 5 % of one core (row 898). A `statusLine` in a launch's --settings replaces the
# user's whole object (probed on the host: a partial one leaves no bar), so the launch carries a
# copy of the one the session would run, read at launch, and none when there is none.
COORD_BAR_SECONDS = 2
# Tokens per character of a tool schema, measured on this host: 19,429 tokens for the 87,706
# characters the first probe removed (the P0/P1 pair of the token analysis, 2026-10-18).
TOKENS_PER_CHAR = 0.2215


# Said where the session reads it, just before the refusal, which stays the last line: an orchestrator
# refused every launch did the auditor's work by a read-only subagent and told the operator the audit was done.
REFUSED_LAUNCH_TOLD = ("The launch is refused below. Tell the operator now, quoting the refusal; never stand in for the "
                       "session it was to open (auditor, worker, review) with a subagent or your own reading without his word. "
                       "That session's work stays its own, a correction of a few lines included unless the fast lane is "
                       "on: relaunch it, or ask him.")


def die(msg):
    if msg.startswith(("spawn:", "bench-open:", "rotate:", "takeover:")):
        print(REFUSED_LAUNCH_TOLD, file=sys.stderr)
    print("ERROR: " + msg, file=sys.stderr)
    sys.exit(1)


def created_at(path):
    """When a transcript was CREATED, where the platform records it.

    The host writes to a session's transcript for as long as that session lives, so « last
    modified » answers a different question: an older session in the same checkout is
    modified constantly, and so is the caller's own. Measured live: two spawns into one
    checkout seconds apart, and the second read the mode of the first — refused a moment
    earlier, its closing write landing after the second launch began; and a spawn into a
    checkout where a session was already running read that session's mode. Creation is the
    reading that answers « is this the session I just made ». A filesystem that does not
    record it leaves modification as the best available answer."""
    st = os.stat(path)
    return getattr(st, "st_birthtime", st.st_mtime)


def find_transcript(dir_, since):
    """The transcript of the session just launched into `dir_`, or None.

    Found by READING the entries, never by computing the host's directory slug: the slug is
    the host's own encoding of a path, and a plugin that reproduced it would be wrong the
    day the encoding changes. The file is the newest one CREATED since the launch whose
    first entry carrying `cwd` names this checkout — an older session in the same checkout
    is not the one this spawn made.

    The first entries carry no `cwd`: it arrives several entries in, after the one that
    carries the mode. So the caller polls on this function rather than on the mode — a
    transcript that exists but does not yet name its checkout is not yet an answer."""
    want = os.path.realpath(dir_)
    found = []
    for path in glob.glob(os.path.join(PROJECTS_DIR, "*", "*.jsonl")):
        try:
            born = created_at(path)
            if born < since:
                continue
            with open(path) as fh:
                for line in fh:
                    try:
                        entry = json.loads(line)
                    except Exception:
                        continue
                    if isinstance(entry, dict) and "cwd" in entry:
                        if entry["cwd"] == want:
                            found.append((born, path))
                        break
        except Exception:
            # A file being written while it is read is not a reason to refuse a launch.
            continue
    return max(found)[1] if found else None


def mode_of_transcript(path):
    """The mode the session announced when it came up: the FIRST `permissionMode` the
    transcript carries. A later one is the operator changing it by hand, which is not what
    the launch is being judged on."""
    try:
        with open(path) as fh:
            for line in fh:
                try:
                    entry = json.loads(line)
                except Exception:
                    continue
                if isinstance(entry, dict) and "permissionMode" in entry:
                    return entry["permissionMode"] or ""
    except Exception:
        return ""
    return ""


def mode_refusal(asked, got, model):
    """Both modes, the model, and the two repairs: which one applies depends on all three.
    The operator rebinds the tier, or spawns that agent in a mode the host does honour for
    that model — `acceptEdits` carried, and ran edits and allow-listed commands without a
    prompt, on the very model that ignored the decision mode (§43)."""
    return ("spawn: refused: the session came up in mode '%s' and not '%s' (model %s): the "
            "host ignores the mode asked for this model; bind the tier to another model, or "
            "pass --permission-mode acceptEdits for a worker that only edits"
            % (got, asked, model or "the host default"))


def trust_refusal(what, dir_, timeout):
    """The refusal of a session found stopped on the host's workspace-trust dialog: named, with
    the record that would have answered it."""
    # What the record says now, read again: a refusal that claimed « does not hold the
    # directory » of a directory it held sent its reader after the wrong cause.
    held = directory_is_trusted(dir_) if os.path.isdir(dir_) else None
    says = ("holds the directory, its main checkout for a linked worktree, so the host asks for "
            "another reason: "
            "open the directory once yourself and read its dialog" if held
            else "does not hold the directory, or its main checkout for a linked worktree; pass "
            "--trust for a checkout you prepared, or open the directory once yourself")
    return ("%s: refused: %s is stopped on the host's workspace-trust dialog (« Quick safety "
            "check ») for %s after %ss: the trust record %s %s"
            % (what, HOST_CLI, dir_, timeout, TRUST_FILE, says))


def unread_refusal(dir_, timeout, made=None):
    """What was checked, for how long, why it may have happened, and what to look at next.
    A named exception to "a gate that cannot measure lets the run through and says so"
    (§29): a session whose mode is unread may be parked on a dialog or hung at start, which
    the plugin already calls "not launched" (§43) — so the tab this spawn made is closed
    rather than left for the operator to find blank; whether that close happened is said
    after this text, by `refuse_made`. A dialog the screen shows is named, not guessed."""
    screen = screen_text(made) if made is not None else None
    if screen is not None and TRUST_DIALOG.search(screen):
        return trust_refusal("spawn", dir_, timeout)
    return ("spawn: refused: no transcript for %s carrying a mode after %ss: the session may "
            "be parked on a dialog or hung at start. %s"
            % (dir_, timeout, screen_clause(screen)))


def verify_mode(dir_, launch_epoch, asked_mode, model, made, timeout=None, sleep=time.sleep):
    """Poll for the session's own transcript and the first mode it carries, up to `timeout`
    seconds (MODE_TIMEOUT by default); the line to print once it is read and matches.

    A mode that never gets read is now refused exactly like a mismatch: the tab this spawn
    made is closed and the process dies on the same exit status, because a session nobody
    can read is a session waiting for a click, which is not launched either (§43)."""
    timeout = MODE_TIMEOUT if timeout is None else timeout
    waited, mode = 0, ""
    while waited < timeout:
        path = find_transcript(dir_, launch_epoch)
        if path:
            mode = mode_of_transcript(path)
            if mode:
                break
        sleep(1)
        waited += 1
    if not mode:
        refuse_made(made, unread_refusal(dir_, timeout, made))
    elif mode != asked_mode:
        refuse_made(made, mode_refusal(asked_mode, mode, model))
    return "spawn: mode %s read on the transcript" % mode


def transcript_of(session_id):
    """`(path, size)` of a session's transcript, by its id, or ("", 0)."""
    for path in glob.glob(os.path.join(PROJECTS_DIR, "*", "%s.jsonl" % session_id)):
        try:
            return path, os.path.getsize(path)
        except OSError:
            continue
    return "", 0


def verify_resumed(session_id, offset, asked_mode, model, made, timeout=None, sleep=time.sleep,
                   dir_=""):
    """The mode a resumed session came up in, read on what its transcript gained since the
    launch (`offset`, its size then): the first mode it carries is the conversation's first
    launch's, not this one's. Refused like a spawn's reading (§43)."""
    timeout = MODE_TIMEOUT if timeout is None else timeout
    waited, mode = 0, ""
    while waited < timeout:
        path, _ = transcript_of(session_id)
        if path:
            try:
                with open(path) as fh:
                    fh.seek(offset)
                    for line in fh:
                        try:
                            entry = json.loads(line)
                        except Exception:
                            continue
                        if isinstance(entry, dict) and entry.get("permissionMode"):
                            mode = entry["permissionMode"]
                            break
            except OSError:
                pass
            if mode:
                break
        sleep(1)
        waited += 1
    if not mode:
        screen = screen_text(made)
        if TRUST_DIALOG.search(screen or ""):
            refuse_made(made, trust_refusal("spawn", dir_ or "the session's directory", timeout))
        refuse_made(made, "spawn: refused: the transcript of session %s gained no entry carrying "
                    "a mode after %ss: the resume may be parked on a dialog or hung at start. %s"
                    % (session_id, timeout, screen_clause(screen)))
    elif mode != asked_mode:
        refuse_made(made, mode_refusal(asked_mode, mode, model))
    return "spawn: mode %s read on the resumed transcript" % mode


def closed_clause(closed, tty):
    """What became of the tab a refused spawn made — only what is true of it."""
    if closed:
        return "the tab was closed"
    if tty:
        return "the tab on %s was NOT closed: close it with close --tty %s" % (tty, tty)
    return "the tab was NOT closed: find it with list and close it"


def refuse_made(made, msg, shown=""):
    """Refuse a spawn whose tab exists: close that tab, print its tty on stdout, and die
    saying whether the close happened.

    A refusal used to say « the tab was closed » whatever the close did, and the « never
    started » refusal closed nothing at all and kept the tty to its stderr line: the
    operator was told of a failure over a tab still open, possibly holding a running agent
    nobody would now stop.

    `shown` is what the screen showed, read by the caller before the close: said last, by this
    refusal or, inside a rotation, by the rotation's line.

    The refusal is recorded in `made` before the close: an interrupt during that close then
    finds what it interrupted, and a rotation does not take the session being closed for a
    replacement it keeps.

    The tty's write is guarded as `settle_stdout` guards it: a reader gone from stdout must not
    lose the refusal to a traceback. Inside a rotation (`made["creating"]`) the refusal is the
    rotation's to say, on its one line: it is raised, not printed."""
    made["refusing"], made["shown"] = msg, shown
    closed = close_made(made)
    made["refused_closed"] = closed
    tty = made.get("tty") or ""
    if tty:
        try:
            print(tty)
            sys.stdout.flush()
        except (OSError, ValueError, AttributeError):
            mute_stdout()
    if made.get("creating"):
        raise SpawnFailed(msg)
    said = "%s; %s" % (msg, closed_clause(closed, tty))
    die(then_shown(said, made))


def then_shown(line, made):
    """A refused spawn's `line`, then what its screen showed when that was read apart."""
    shown = made.get("shown")
    return "%s. %s" % (line, shown) if shown else line


def await_host(tty, dir_, launch_epoch, made, what):
    """Wait up to SPAWN_TIMEOUT seconds for the session just launched on `tty` to start, and
    say how it was seen; the launch is refused, as `refuse_made` refuses one, when it never
    started. `what` names the command in the lines it prints.

    The process table is one reading of « it started », not the only one: a session that
    wrote its transcript in the launch directory since the launch has started, whatever its
    process line says. Declaring it dead there closed a working agent."""
    waited = 0
    pid = None
    while waited < SPAWN_TIMEOUT:
        pid = cli_pid_on_tty(tty)
        if pid:
            break
        time.sleep(1)
        waited += 1
    if pid:
        made["pid"] = pid
        print("%s: %s running on %s (pid %s)" % (what, HOST_CLI, tty, pid), file=sys.stderr)
        return
    transcript = find_transcript(dir_, launch_epoch)
    if not transcript:
        refuse_made(made, "%s: %s never started on %s after %ss"
                    % (what, HOST_CLI, tty, SPAWN_TIMEOUT),
                    screen_clause(screen_text(made), "ORCHESTRATOR_SPAWN_TIMEOUT"))
    print("%s: no process on %s matched %s, but the session wrote %s since the launch: it "
          "started" % (what, tty, HOST_CLI, transcript), file=sys.stderr)


def screen_lines(strings):
    """The lines of a screen as text: a cell the terminal never wrote, which iTerm2 hands back as
    NUL, is a space. A NUL in the output made `screen | grep` read it as binary and print nothing:
    a view showing its orchestrator was taken for empty (2026-12-02)."""
    return [s.replace("\0", " ").rstrip() for s in strings]


def last_lines(lines, n):
    """The last `n` lines of a reading, its trailing blanks dropped.

    `screen --lines N` returned the FIRST N lines of the tab, which on a tall terminal are
    blank: a blocked agent's prompt sits at the bottom, and three reads out of four came
    back empty while the tooling reported success. An interior blank stays — a blank line
    between two of an agent's messages is part of what it is showing."""
    trimmed = list(lines)
    while trimmed and trimmed[-1] == "":
        trimmed.pop()
    return trimmed[-n:] if n > 0 else []


def read_catalogue():
    """The catalogue, or None when there is no file.

    A file that does not read as one is NOT an empty catalogue: reading the two alike would
    send every agent out with no server while the caller believes it named some — the same
    reasoning the tier map's reader (tier.ts) refuses an unreadable map on."""
    if not os.path.isfile(MCP_CATALOGUE):
        return None
    try:
        with open(MCP_CATALOGUE) as fh:
            data = json.load(fh)
        if not isinstance(data, dict) or not isinstance(data.get("servers"), dict) \
                or not isinstance(data.get("default"), list):
            raise ValueError("shape")
    except Exception:
        die('spawn: refused: %s does not read as a server catalogue (a "servers" object '
            'and a "default" list)' % MCP_CATALOGUE)
    for name in data["default"]:
        if name not in data["servers"]:
            die("spawn: refused: the catalogue %s lists '%s' in default but not in servers"
                % (MCP_CATALOGUE, name))
    return data


def select_servers(asked, catalogue):
    """The names this session gets: the catalogue's default set plus every name asked for,
    in catalogue order and each once. `none` anywhere selects nothing — an agent that needs
    no server should not carry the default set to get none of it wrong.

    A refusal here happens before any file is written and before any tab exists: a name the
    catalogue does not hold is a typo or a server the operator has not written yet, and
    either way the agent would come up without it and nobody would know until it reached
    for a tool."""
    names = []
    for value in asked:
        names += [n.strip() for n in value.split(",") if n.strip()]
    asked_servers = [n for n in names if n != "none"]
    if catalogue is None:
        if asked_servers:
            die("spawn: refused: --mcp needs a server catalogue at %s; the installer "
                "creates one" % MCP_CATALOGUE)
        if "none" in names:
            # Asked for nothing, so nothing is needed to give it: no catalogue is required
            # and no line is printed — the caller said what it wants.
            return []
        # A caller that said nothing, on a machine that offers nothing: the launch goes
        # through and says so, rather than deciding in silence (§31).
        print("spawn: no server catalogue at %s: the session loads no server"
              % MCP_CATALOGUE, file=sys.stderr)
        return []
    servers = catalogue["servers"]
    # Every asked name is checked BEFORE `none` short-circuits the selection: a typo beside
    # `none` is still a typo, and a caller who mistyped one name among several should learn
    # it rather than get silently sent out with nothing.
    for name in asked_servers:
        if name not in servers:
            die("spawn: refused: --mcp '%s' is not in the catalogue %s (names: %s)"
                % (name, MCP_CATALOGUE, ", ".join(servers) or "none"))
    if "none" in names:
        return []
    wanted = set(catalogue["default"]) | set(names)
    return [name for name in servers if name in wanted]


def state_file_path(kind, title, ext):
    """Where a launch keeps a file of its own: under the state directory's prompts/, the
    kind first so the files sort by kind, then the title and the time."""
    safe = re.sub(r"[^A-Za-z0-9._-]", "-", title)[:40] or "agent"
    return os.path.join(PROMPTS_DIR, "%s-%s-%d.%s" % (kind, safe, int(time.time() * 1000), ext))


def write_mcp_file(names, catalogue, title):
    """The selected definitions, in a file of this session's own, beside its prompt file.

    Inline JSON would do the same job and cost the process line its length: the host's
    `--mcp-config` takes SEVERAL values, so whatever follows it is read as another file —
    the prompt placed there was read as one — and the line `ps` shows is where a successor
    reads its predecessor's name from (§24)."""
    os.makedirs(PROMPTS_DIR, exist_ok=True)
    path = state_file_path("mcp", title, "json")
    with open(path, "w") as fh:
        json.dump({"mcpServers": {n: catalogue["servers"][n] for n in names}}, fh, indent=2)
    return path


# --- iTerm2 answers, or it is said why (§46) ---------------------------------------
#
# The fault this section exists for: one right-click left a context menu open in the app,
# and for four hours every AppleScript to it timed out while its terminals kept scrolling.
# A menu runs a NESTED, modal event loop; while one runs the main thread never returns to
# its default run loop mode and AppleEvents are NOT dispatched — they queue and expire on
# their own two-minute timeout, one after another, with nothing written to any log. The
# API library authenticates by asking the app for a cookie THROUGH AppleScript, in a
# subprocess it never bounds, so the launcher inherited an unkillable wait: `list`, `close`
# and `spawn` all hung, and a `close` printed « closed 1 session » over a session whose
# process was still running.
#
# Three answers, and each of them is a rule the rest of this file keeps:
#   - no AppleScript is ever run unbounded, here or anywhere else in this file;
#   - the app is asked the cheapest question there is BEFORE the library is entered, so a
#     wedged app is never asked for a cookie at all;
#   - when it does not answer, the cause is NAMED from a main-thread sample instead of the
#     caller being left to guess — the fault above is cleared by one keystroke, and saying
#     so is the difference between a minute and an afternoon.

# Where the AppleScripts go, what samples the app, and which app. All three are overridable
# so the suite can stand a wedged app and a healthy one side by side with no window server.
OSASCRIPT = os.environ.get("ORCHESTRATOR_OSASCRIPT") or "/usr/bin/osascript"
SAMPLE = os.environ.get("ORCHESTRATOR_SAMPLE") or "/usr/bin/sample"
APP_PID = os.environ.get("ORCHESTRATOR_APP_PID", "")
# The preflight's deadline: long for an app that answers in milliseconds, short against the
# two MINUTES an unanswered AppleEvent costs.
PROBE_TIMEOUT = int(os.environ.get("ORCHESTRATOR_PROBE_TIMEOUT", "8"))
# How long a close waits for the process to leave the table before it calls the close a
# failure. A host CLI takes a moment to unwind; ten seconds is room for that and nothing
# like room for a session that is not going.
CLOSE_TIMEOUT = int(os.environ.get("ORCHESTRATOR_CLOSE_TIMEOUT", "10"))
# How long a predecessor's transcript stays untouched before a takeover that read no « handed
# over » on it closes it all the same: an idle prompt, nothing in flight.
TAKEOVER_IDLE = int(os.environ.get("ORCHESTRATOR_TAKEOVER_IDLE", "300"))
# Once that wait is over, how long a host is given to die of SIGTERM before it is sent
# SIGKILL, and then to leave the table after SIGKILL.
TERM_GRACE = int(os.environ.get("ORCHESTRATOR_TERM_GRACE", "5"))
KILL_GRACE = int(os.environ.get("ORCHESTRATOR_KILL_GRACE", "5"))
BACKENDS = ("api", "applescript")
# The rungs, in order. AppleScript is the fallback and the ONLY one: it drove this plugin
# before the API existed and it covers what the API alone does not — the module missing, the
# environment unbuilt, the API server switched off, a cookie refused.
#
# There is deliberately no third rung in another terminal (§48). One was built, in tmux, and
# the operator struck it out: an agent is a window of its orchestrator's home session or an
# iTerm2 tab, and no OTHER terminal is a rung, since a session elsewhere is not one he can see,
# place or close in the window he reads. A launcher that quietly hands him one has hidden
# the fault instead of repairing it. When BOTH rungs are down the app itself is wedged, and
# that has a one-keystroke remedy — so the launcher NAMES it and stops. Stopping loudly on a
# fault with a known remedy is the repair; routing around it is not.
DEFAULT_CHAIN = ("api", "applescript")

# Frames that mean the main thread is inside a nested modal loop: a context menu, the menu
# bar, a sheet, a modal dialog. Read from the live fault (a context menu) plus the shapes
# next to it in AppKit, because they all block the same way. A sheet check does NOT find a
# context menu — the previous diagnosis asked for sheets, got zero, and looked elsewhere
# for four hours.
MODAL_FRAMES = (
    "NSMenuTrackingSession",
    "_NSPopUpMenu",
    "_popUpContextMenu",
    "NSCarbonMenuImpl",
    "runModalSession",
    "runModalForWindow",
    "_NSModalSession",
    "NSMenuTrackingRunLoopMode",
)


class Unreachable(Exception):
    """A rung cannot serve, with the reason already worded for a human.

    `advice` is the half that is about the MACHINE rather than about the rung — the
    main-thread diagnosis and its remedy — and it travels apart so that both rungs failing
    over one wedged app say it once instead of twice."""

    def __init__(self, reason, advice=""):
        super().__init__(reason)
        self.advice = advice


# True while a rotation's replacement is being made: the terminal's own children (the tmux
# client, the AppleScript runner) are then started in a session of their own, out of the
# launcher's process group, so that an interrupt sent to that group (a Ctrl-C at the terminal)
# reaches the launcher alone, which holds it until the creation returns. A client killed with
# the group after the server made the window would leave a replacement nothing names.
CHILDREN_APART = False


def osascript_run(script, timeout=None):
    """One AppleScript under a deadline THIS process holds.

    Returns `("ok", text)`, `("timeout", "")` or `("error", message)`.

    The library's own runner calls `communicate()` with no timeout at all, which is how a
    single unanswered AppleEvent became an unkillable launcher. Here the child is ours: on
    the deadline it is killed and reaped, and the caller is told it timed out rather than
    waiting behind it. Every AppleScript in this file goes through here."""
    timeout = PROBE_TIMEOUT if timeout is None else timeout
    try:
        proc = subprocess.Popen([OSASCRIPT, "-"], stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                start_new_session=CHILDREN_APART)
    except OSError as exc:
        return "error", str(exc)
    try:
        out, err = proc.communicate(script, timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            proc.communicate(timeout=5)
        except Exception:
            pass
        return "timeout", ""
    if proc.returncode != 0:
        lines = [l for l in (err or "").strip().splitlines() if l.strip()]
        return "error", lines[-1] if lines else "osascript exited %d" % proc.returncode
    return "ok", (out or "").strip()


def app_pid():
    """The running app's pid as a string, or "". Read from `ps`: `pgrep` leaves its own ancestors
    out, the app among them for a caller in a plain tab. ORCHESTRATOR_APP_PID stands in for the
    lookup where there is no app to find."""
    if APP_PID:
        return APP_PID
    try:
        out = subprocess.run(["ps", "-A", "-o", "pid=,comm="], capture_output=True,
                             text=True, timeout=10).stdout
    except Exception:
        return ""
    rows = [l.split(None, 1) for l in out.splitlines()]
    return next((r[0] for r in rows if len(r) == 2 and os.path.basename(r[1]) == "iTerm2"), "")


def app_responsive(timeout=None):
    """Is the app dispatching AppleEvents right now? `(True, version)` or `(False, reason)`.

    The cheapest question that proves the main thread is alive, asked BEFORE the API
    library is entered. It has to be asked from outside: the library's cookie request is a
    blocking read inside the connection's own setup, and no timeout this file could set
    would reach it. An app that cannot answer `version` in eight seconds is never asked for
    a cookie, and that is what makes the hang impossible rather than merely shorter."""
    status, text = osascript_run('tell application "iTerm2" to return version', timeout)
    if status == "ok" and text:
        return True, text
    return False, status


def cause_from_sample(text):
    """What a main-thread sample says about an app that will not answer, in one sentence.

    A sample is the only reading that tells « busy » from « wedged in a modal loop », and
    the modal loop is the one an operator clears with a single keystroke without restarting
    anything or opening any settings pane. The remedy travels with the cause because that
    is the part that was missing: the fault took four hours to find and one Escape to fix."""
    if not text.strip():
        return ("iTerm2 does not answer AppleEvents and its main thread could not be "
                "sampled. Check the app is still running.")
    if any(frame in text for frame in MODAL_FRAMES):
        return ("iTerm2's main thread is inside a MODAL event loop: a context menu, a menu "
                "or a dialog is open in the app. AppleEvents are not dispatched while one "
                "runs, so neither the API nor AppleScript can reach it. Dismiss it — press "
                "Escape in the iTerm2 window, or click elsewhere. No restart and no change "
                "of settings is needed, and no session is lost.")
    return ("iTerm2 is running but its main thread is not dispatching AppleEvents. Sample "
            "it to see what holds it: `sample %s 3`." % (app_pid() or "<iTerm2 pid>"))


_diagnosis = {}


def diagnose_app():
    """The sentence to print when the app will not answer. Never raises, never hangs.

    Read ONCE per run: an app does not change state between two rungs of the same ladder,
    and a sample costs a second and a half that would otherwise be spent per rung."""
    if "text" in _diagnosis:
        return _diagnosis["text"]
    _diagnosis["text"] = _diagnose_app()
    return _diagnosis["text"]


def _diagnose_app():
    pid = app_pid()
    if not pid:
        return "iTerm2 is not running."
    try:
        text = subprocess.run([SAMPLE, pid, "1"], capture_output=True,
                              text=True, timeout=30).stdout
    except Exception:
        text = ""
    return cause_from_sample(text)


def backend_chain():
    """The rungs to try, in order, for this run.

    ORCHESTRATOR_BACKEND names one and only that one — a caller debugging the API wants its
    failure, not a fallback that hides it. Anything else is refused rather than quietly
    read as the default: a misspelt backend that silently became `auto` would be a fallback
    nobody asked for, discovered the day it mattered."""
    asked = (os.environ.get("ORCHESTRATOR_BACKEND") or "auto").strip().lower()
    if asked in ("", "auto"):
        return DEFAULT_CHAIN
    if asked not in BACKENDS:
        die("unknown backend: %s (expected auto, %s)" % (asked, ", ".join(BACKENDS)))
    return (asked,)


def ps_rows(tty, strict=False):
    """`(pid, command)` for every process on a tty, from `ps` or from the suite's stand-in.
    A table that cannot be read reads as no process, or with `strict` raises.

    ORCHESTRATOR_PS_TABLE names a file that replaces `ps`, one `<tty> [<pid>] <command>`
    line per process; a table written to check a name carries no pid, so the pid is empty
    there, and one written to check the host's registry carries it as an all-digit second
    field. Both readers below are built on this, and so is the close's proof, because they
    were asking the process table the same question in three different ways."""
    if not tty:
        # iTerm2 gives no tty for a session it has not attached: no tty, no process on it.
        return []
    short = tty.replace("/dev/", "")
    table = os.environ.get("ORCHESTRATOR_PS_TABLE", "")
    try:
        if table:
            rows = []
            with open(table) as fh:
                for l in fh:
                    r = l.strip().split(None, 1)
                    if len(r) != 2 or r[0].replace("/dev/", "") != short:
                        continue
                    rest = r[1].split(None, 1)
                    if len(rest) == 2 and rest[0].isdigit():
                        rows.append((rest[0], rest[1]))
                    else:
                        rows.append(("", r[1]))
            return rows
        out = subprocess.run(["ps", "-t", short, "-o", "pid=,command="],
                             capture_output=True, text=True, timeout=10).stdout
    except Exception:
        if strict:
            raise
        return []
    rows = []
    for line in out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) == 2:
            rows.append((parts[0], parts[1]))
    return rows


def host_config_dir():
    """The host's configuration directory, where its session registry lives."""
    return os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")


def host_registry(pid):
    """The host's own record of the session a pid runs, as a dict, or None.

    The host writes `<config dir>/sessions/<pid>.json` for every session it runs and keeps
    the session's current name there. It is the one reading of « this process is the host »
    that does not depend on how the process was started: a wrapper that `exec`s the binary,
    a session typed as a bare command, a launch through a path the operator never set."""
    if not pid or not str(pid).isdigit():
        return None
    try:
        with open(os.path.join(host_config_dir(), "sessions", "%s.json" % pid)) as fh:
            entry = json.load(fh)
    except Exception:
        return None
    return entry if isinstance(entry, dict) else None


def host_cli_names():
    """The program names the host CLI answers to in the process table: the basename of
    HOST_CLI, and the basename of what it resolves to once PATH and every link are
    followed."""
    import shutil
    names = {os.path.basename(HOST_CLI)}
    try:
        names.add(os.path.basename(os.path.realpath(shutil.which(HOST_CLI) or HOST_CLI)))
    except Exception:
        pass
    return {n for n in names if n}


def is_host_process(pid, command, names=None):
    """Whether one process-table row is the host session.

    Matched on the full HOST_CLI path, this missed every session the operator typed as a
    bare command whenever HOST_CLI was set to an absolute path, and every session a wrapper
    started by `exec`: a live session read « not running », and every spawn through the
    wrapper died « never started » after its tab existed. A row is the host when the host
    registered its pid, or when its program's basename is HOST_CLI's or the basename of
    what HOST_CLI resolves to."""
    if host_registry(pid) is not None:
        return True
    words = command.split()
    if not words:
        return False
    return os.path.basename(words[0]) in (names if names is not None else host_cli_names())


def host_clis_on(tty, strict=False):
    """Every host CLI on a tty, in table order: each one's pid, or its command line where the
    suite's table carries no pid. A session that runs a nested host CLI shows two. With
    `strict`, a process table that cannot be read raises rather than reading as none."""
    names = host_cli_names()
    return [pid or command for pid, command in ps_rows(tty, strict)
            if is_host_process(pid, command, names)]


def host_cli_on(tty):
    """What the first host CLI on a tty is — its pid, or its command line where the suite's
    table carries no pid — or None when it is not there. Truthy means « still running »."""
    every = host_clis_on(tty)
    return every[0] if every else None


def wait_gone(tty, timeout=None):
    """Wait for the host CLI to leave a tty. None when it is gone, otherwise what survived.

    `close` used to print « closed 1 session » as soon as the API acknowledged the request,
    and the operator read that line as a fact. It is not one: the acknowledgement says the
    request was TAKEN. The session whose close first exposed this kept running for minutes
    afterwards and had to be ended by hand, while the launcher had already reported success
    and moved on. The process table is the only thing that answers « is it gone »."""
    timeout = CLOSE_TIMEOUT if timeout is None else timeout
    deadline = time.time() + timeout
    while True:
        alive = host_cli_on(tty)
        if alive is None:
            return None
        if time.time() >= deadline:
            return alive
        time.sleep(0.3)


# --- the end of the host a close closes ---------------------------------------------
#
# The app's close used to be the whole of it: the tab went, the terminal hung up the tty, the
# host saw the hangup and exited. Then a close was accepted, the tab went, and the host ran on
# for a day: the terminal's session-keeping daemon still held the tty's master side, so no
# hangup came, and the host, blocked since the close (a child it started then was never
# reaped), ignored the SIGTERM sent by hand. Four sessions survived that way, a predecessor
# among them, so a succession left two orchestrators. The launcher now ends the host itself:
# the process read BEFORE the close, named by its pid AND its start time (a pid is handed out
# again), is waited for, then sent SIGTERM, then SIGKILL, each step logged, and a close is
# reported only once the process table shows that process gone. The title guard stays first:
# the terminal refuses a session whose title does not match before anything is read or sent.

UNREADABLE = "unreadable"


def process_state(pid):
    """`(start time, state)` of a process from the real process table, None when the table
    has no such pid (an empty answer, exit 1), UNREADABLE when it could not be read (a
    timeout, an error, an answer that does not parse): a table that did not answer says
    nothing about the pid."""
    try:
        done = subprocess.run(["ps", "-o", "stat=,lstart=", "-p", str(pid)],
                              capture_output=True, text=True, timeout=10)
    except Exception:
        return UNREADABLE
    out = done.stdout.strip()
    if not out:
        return None if done.returncode == 1 else UNREADABLE
    parts = out.split(None, 1)
    if done.returncode != 0 or len(parts) != 2:
        return UNREADABLE
    return parts[1].strip(), parts[0]


def host_identity(tty):
    """`(pid, start time)` of the first host on a tty, read before a close, or None when no
    host with a readable pid is there (the suite's tables without pids, a shell)."""
    pid = host_cli_on(tty)
    if not pid or not str(pid).isdigit():
        return None
    state = process_state(pid)
    if not state or state == UNREADABLE:
        return None
    return str(pid), state[0]


_READ = object()


def process_gone(pid, start, state=_READ):
    """Whether the process `pid` started at `start` is gone: no longer in the table, its pid
    held by a process started at another time, or exited and only waiting for its parent to
    reap it (a zombie, or the « exiting » state the terminal's daemon leaves unreaped). A
    table that could not be read does not say it is gone. `state` is a reading of
    `process_state` already taken, so one reading answers both questions."""
    if state is _READ:
        state = process_state(pid)
    if state == UNREADABLE:
        return False
    if state is None or state[0] != start:
        return True
    # The table prints the exiting state as `?Es`, `UE` or `SE`: an `E` among the flags after
    # the state letter. A `Z` as the state letter is a zombie.
    flags = state[1].lstrip("?")
    return flags[:1] in ("Z", "E") or "E" in flags[1:]


def module_dir():
    """The hooks module's own directory, where its store lives, as the module reads it:
    ORCHESTRATOR_MODULE_DIR when set, else the data root of the config dir's claude-orchestrator."""
    return (os.environ.get("ORCHESTRATOR_MODULE_DIR")
            or data_root_of(os.path.join(host_config_dir(), "claude-orchestrator")))


def process_table():
    """Every process on the machine by pid, each with its state flags and its tty
    (`{"stat": ..., "tty": ...}`), the module's livePids over one `ps -A -o pid=,stat=,tty=`;
    None when the listing failed or listed no pid — unknown, never « none alive ». A line
    carrying the pid alone has no state and no tty.

    ORCHESTRATOR_PS_TABLE names the suite's stand-in for `ps` (ps_rows), one
    `<tty> [<pid>] <command>` line per process: each line with a pid gives that pid its tty
    and no state, the others are skipped."""
    table = {}
    stand_in = os.environ.get("ORCHESTRATOR_PS_TABLE", "")
    try:
        if stand_in:
            with open(stand_in) as fh:
                for l in fh:
                    r = l.split()
                    if len(r) >= 3 and r[1].isdigit():
                        table[r[1]] = {"stat": None, "tty": r[0].replace("/dev/", "", 1)}
            return table or None
        done = subprocess.run(["ps", "-A", "-o", "pid=,stat=,tty="],
                              capture_output=True, text=True, timeout=5)
    except Exception:
        return None
    if done.returncode != 0:
        return None
    for line in done.stdout.splitlines():
        parts = line.split()
        if parts and parts[0].isdigit():
            table[parts[0]] = {"stat": parts[1] if len(parts) > 1 else None,
                               "tty": parts[2] if len(parts) > 2 else None}
    return table or None


def runs_live(table, pid, tty=None):
    """Whether `pid` still runs a session, the module's runsLive: listed in `table`
    (process_table), neither exiting (an `E` among its flags) nor a zombie (state `Z`), and,
    when `tty` is given and the table knows the process's tty, on that tty. A table that could
    not be read (None) proves no death: True, as every reader of the module takes it."""
    if table is None:
        return True
    listed = table.get(str(pid))
    if listed is None:
        return False
    flags = (listed.get("stat") or "").lstrip("?")
    if flags.startswith("Z") or "E" in flags:
        return False
    if not tty or listed.get("tty") is None:
        return True
    return listed["tty"] == (tty[5:] if tty.startswith("/dev/") else tty)


def recorded_pids(ttys):
    """The host pids the hooks module's store records for sessions on `ttys`, in file order.

    Read BEFORE a close: the row names the session's own host, which the close's proof
    reads by tty alone. A host whose tab went under the terminal's session-keeping daemon
    stays listed for hours, exiting and never reaped, its tty released: the tty's proof
    passed, and the pane drew the session as live. A row unreadable is no row."""
    shorts = {t.replace("/dev/", "") for t in ttys if t}
    store = os.path.join(module_dir(), "store", "sessions")
    try:
        names = sorted(os.listdir(store))
    except OSError:
        return []
    pids = []
    for name in names:
        # A temporary file is a row write in flight (the module's writeAtomic).
        if ".tmp-" in name:
            continue
        try:
            with open(os.path.join(store, name)) as fh:
                row = json.loads(fh.read())
        except (OSError, ValueError):
            continue
        if not isinstance(row, dict):
            continue
        pid, tty = str(row.get("pid") or ""), str(row.get("tty") or "")
        if pid.isdigit() and tty.replace("/dev/", "") in shorts and pid not in pids:
            pids.append(pid)
    return pids


def name_lingering(pids):
    """Name on stderr, and in close.log, every pid of `pids` the process table still lists,
    with its state: a close proved on its tty that leaves its host behind says so. A table
    that could not be read names nothing. The close's outcome is not changed."""
    for pid in pids:
        state = process_state(pid)
        if state and state != UNREADABLE:
            close_log("close", "pid %s lingers (%s)" % (pid, state[1]))


def close_log(what, line, echo=True):
    """Say one step of a host's end on stderr (unless `echo` is off) and append it,
    timestamped, to close.log in the data root, where a close that went wrong is read
    afterwards."""
    if echo:
        print("%s: %s" % (what, line), file=sys.stderr)
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        fd = open_data_file(os.path.join(DATA_DIR, "close.log"), os.O_WRONLY | os.O_APPEND | os.O_CREAT)
        with os.fdopen(fd, "a") as fh:
            fh.write("%s %s: %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                                      what, line))
    except OSError:
        pass


def wait_process_gone(pid, start, timeout):
    """Wait up to `timeout` seconds for a process to be gone; True when it is."""
    deadline = time.time() + timeout
    while not process_gone(pid, start):
        if time.time() >= deadline:
            return False
        time.sleep(0.2)
    return True


# Why the last end_host of a pid returned False, where it is not « still running after SIGKILL ».
_END_FAILURES = {}


def end_failure(pid, tty):
    """The tail of the message of a host that was not ended: what the launcher did and saw, so
    that a signal never sent is not reported as sent."""
    return _END_FAILURES.get(str(pid)) or "after SIGTERM and SIGKILL"


def end_host(pid, start, tty, what):
    """End the host `pid` started at `start`, once its session's close was accepted: waited
    for, then SIGTERM, then SIGKILL. True once the process table shows it gone. A process
    whose identity no longer matches is not signalled: it is gone, and its pid another's.
    When it returns False, `end_failure` says why."""
    _END_FAILURES.pop(str(pid), None)
    if wait_process_gone(pid, start, CLOSE_TIMEOUT):
        return True
    close_log(what, "host %s (started %s) still running on %s after %ds"
              % (pid, start, tty, CLOSE_TIMEOUT))
    for sig, grace in ((signal.SIGTERM, TERM_GRACE), (signal.SIGKILL, KILL_GRACE)):
        if process_gone(pid, start):
            return True
        if process_state(pid) == UNREADABLE:
            # The identity cannot be checked: nothing is signalled, and nothing is reported ended.
            unsent = ("nothing was signalled" if sig is signal.SIGTERM
                      else "SIGKILL was not sent after SIGTERM")
            close_log(what, "the process table could not be read for %s: %s" % (pid, unsent))
            _END_FAILURES[str(pid)] = ("and its entry in the process table could not be read, "
                                       "so %s" % unsent)
            return False
        try:
            os.kill(int(pid), sig)
        except ProcessLookupError:
            return True
        except OSError as exc:
            close_log(what, "%s to %s refused: %s" % (sig.name, pid, exc))
            # Read again: the host may have gone while the signal was refused.
            if process_gone(pid, start):
                return True
            _END_FAILURES[str(pid)] = "and %s was refused (%s)" % (sig.name, exc)
            return False
        close_log(what, "%s sent to %s" % (sig.name, pid))
        if wait_process_gone(pid, start, grace):
            close_log(what, "host %s gone after %s" % (pid, sig.name))
            return True
    close_log(what, "host %s still running after SIGKILL and %ds" % (pid, KILL_GRACE))
    return False


def others_on(tty, ended):
    """Host CLIs still on a tty once the host `ended` is proved gone, that one left out: the
    stand-in table keeps listing a process the real one has dropped."""
    return [p for p in host_clis_on(tty) if str(p) != str(ended)]


# --- the checkout a close leaves behind (§61) --------------------------------------

WORKSPACE_SH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..",
                            "orchestrator", "scripts", "workspace.sh")


def host_cli_cwd(tty):
    """The working directory of the host CLI on a tty, or None when it cannot be read.

    ORCHESTRATOR_CWD_TABLE names a file that replaces the process table's answer, one
    `<tty> <cwd>` line per session, because a suite has no live session to ask. Read BEFORE
    a close: once the session is gone there is no process to ask."""
    short = tty.replace("/dev/", "")
    table = os.environ.get("ORCHESTRATOR_CWD_TABLE", "")
    if table:
        try:
            with open(table) as fh:
                for line in fh:
                    parts = line.strip().split(None, 1)
                    if len(parts) == 2 and parts[0].replace("/dev/", "") == short:
                        return parts[1]
        except OSError:
            pass
        return None
    pid = host_cli_on(tty)
    if not pid or not str(pid).isdigit():
        return None
    try:
        out = subprocess.run(["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
                             capture_output=True, text=True, timeout=10).stdout
    except Exception:
        return None
    for line in out.splitlines():
        if line.startswith("n"):
            return line[1:]
    return None


def checkout_of(cwd):
    """The checkout or pin under the workspaces root that a directory is in, or None.

    A checkout lives at <root>/<project>/<name>; a session that `cd`'d into a subdirectory is
    still in that checkout. The orchestrator's own checkout is never under the root, so it is
    never one."""
    root = os.environ.get("ORCHESTRATOR_WORKSPACES") or os.path.expanduser("~/dev/workspaces")
    try:
        root = os.path.realpath(root)
        real = os.path.realpath(cwd)
    except (OSError, ValueError):
        return None
    if not real.startswith(root + os.sep):
        return None
    parts = real[len(root) + 1:].split(os.sep)
    if len(parts) < 2:
        return None
    path = os.path.join(root, parts[0], parts[1])
    return path if os.path.exists(os.path.join(path, ".git")) else None


def keeps_clone(path, expect):
    """Whether a close leaves the checkout in place: an agent's own clone (a directory `.git`),
    which `spawn --resume` needs within the hour, left unmarked as a rotation leaves it so the
    sweep ends it as it ends any. The title is read as the close's guard reads it, its leading
    activity glyph stripped. A review's pin (a worktree: `.git` is a file) and the checkout
    of any other session are deleted at the close."""
    return title_role(stable_title(expect)) == WORKER and os.path.isdir(os.path.join(path, ".git"))


def delete_checkout(path):
    """Ask `workspace.sh delete` (never --discard) to remove a checkout and report it on
    stderr. A refusal is not an error of the close: it says why the checkout stays."""
    try:
        done = subprocess.run(["bash", WORKSPACE_SH, "delete", path, "--by", "close"],
                              capture_output=True, text=True, timeout=120)
    except Exception as exc:
        print("close: kept checkout %s: workspace.sh did not run: %s" % (path, exc),
              file=sys.stderr)
        return
    if done.returncode != 0 or os.path.exists(path):
        reason = (done.stderr.strip().splitlines() or ["unknown"])[-1]
        reason = re.sub(r"^workspace: (delete: )?", "", reason)
        reason = re.sub(r" \(pass --discard.*$", "", reason)
        print("close: kept checkout %s: %s" % (path, reason), file=sys.stderr)
        return
    first = True
    for line in done.stdout.splitlines():
        if line.startswith("deleted "):
            what = "deleted checkout " if first else "deleted "
            print("close: %s%s" % (what, line[len("deleted "):]), file=sys.stderr)
            first = False
    for line in done.stderr.splitlines():
        print("close: " + re.sub(r"^workspace: ", "", line), file=sys.stderr)


def mark_kept(path):
    """Ask `workspace.sh keep` to mark a checkout the operator or an orchestrator closed with
    `--keep-checkout`: once its orchestrator and agent are gone the sweep never ends it. A sweep
    once ended the clone of a dead predecessor minutes after a close that said to keep it. A mark
    that is not made is said, for the sweep would take the checkout; a mark made is silent, as a
    `--keep-checkout` close has always been."""
    try:
        done = subprocess.run(["bash", WORKSPACE_SH, "keep", path],
                              capture_output=True, text=True, timeout=120)
    except Exception as exc:
        print("close: the checkout %s is NOT marked kept, a sweep may end it: workspace.sh did "
              "not run: %s" % (path, exc), file=sys.stderr)
        return
    if done.returncode != 0:
        reason = (done.stderr.strip().splitlines() or ["unknown"])[-1]
        print("close: the checkout %s is NOT marked kept, a sweep may end it: %s"
              % (path, re.sub(r"^workspace: ", "", reason)), file=sys.stderr)
        return


# --- the ladder: the rung that can serve, and it says which one did (§46) -----------

_api_probe = {}


def as_quote(s):
    """One AppleScript string literal. A path or a title with a quote in it is not a
    syntax error to be discovered on a live spawn."""
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def api_ready():
    """The library, or `Unreachable` saying why this rung cannot be used.

    Three gates, in the order that costs least: the module has to be installed, the app
    has to be ANSWERING, and it has to give its cookie. The second is the one that matters, and it is asked from outside
    the library on purpose — see `app_responsive`. A successful probe is remembered for the
    life of this process, because a single run asks several times and an app that answered
    a moment ago is answering; a failure is never cached, so a menu dismissed between two
    calls is seen immediately."""
    try:
        import iterm2  # noqa: F401
    except ImportError:
        raise Unreachable(
            "the iterm2 module is not installed for %s; run /orchestrator:install"
            % sys.executable)
    if not _api_probe.get("ok"):
        ok, reason = app_responsive()
        if not ok:
            raise Unreachable(
                "iTerm2 did not answer a version request within %ds (%s)"
                % (PROBE_TIMEOUT, reason), diagnose_app())
        api_cookie()
        _api_probe["ok"] = True
    return sys.modules["iterm2"]


def api_cookie():
    """Ask for the API's cookie under OUR deadline, and hand it to the library.

    An app that answers `version` can still leave the cookie request unanswered: over ssh it
    shows its consent on that machine's screen and waits, and the library's own `osascript`
    waited with it, forever. The library skips its request when ITERM2_COOKIE is set."""
    auth = sys.modules["iterm2"].auth
    if os.environ.get("ITERM2_COOKIE") or auth.applescript_auth_disabled():
        return
    status, text = osascript_run('tell %s to request cookie and key for app named %s'
                                 % (auth._applescript_target(), as_quote(str(auth.get_script_name()))))
    parts = text.split(" ") if status == "ok" else []
    if len(parts) != 2:
        raise Unreachable(
            "iTerm2 answered a version request but not the API's cookie request within %ds "
            "(%s): it may be waiting for a consent on its own screen, which no ssh session sees"
            % (PROBE_TIMEOUT, text if status == "error" else status))
    os.environ["ITERM2_COOKIE"], os.environ["ITERM2_KEY"] = parts


def served_by(what, rungs):
    """Run `what` on the first rung that can serve it, and SAY which one did.

    `rungs` maps a backend name to a callable; a name absent from it does not serve this
    command and is skipped with a word. Every fall is reported on stderr with the reason
    the rung above refused, because a fallback nobody is told about is a tool that behaves
    differently on two machines for reasons nobody can see."""
    chain = backend_chain()
    troubles = []
    advice = []
    for name in chain:
        fn = rungs.get(name)
        if fn is None:
            troubles.append("%s does not serve %s" % (name, what))
            continue
        try:
            value = fn()
        except Unreachable as exc:
            troubles.append("%s: %s" % (name, exc))
            if exc.advice and exc.advice not in advice:
                advice.append(exc.advice)
            continue
        if troubles:
            print("%s: served by the %s rung. %s"
                  % (what, name, said(troubles, advice)), file=sys.stderr)
        return value
    die("%s: no terminal backend could serve this. %s" % (what, said(troubles, advice)))


def said(troubles, advice):
    return "; ".join(troubles) + ("." if troubles else "") + \
        ("".join(" " + a for a in advice))


# --- the AppleScript rung ----------------------------------------------------------
#
# It survives what the API alone does not: the module missing, the environment unbuilt,
# the API server switched off, a cookie refused. It does NOT survive a wedged main thread
# — it needs the same run loop.

def as_run(script, what):
    status, text = osascript_run(script, PROBE_TIMEOUT)
    if status == "timeout":
        raise Unreachable("iTerm2 did not answer %s within %ds" % (what, PROBE_TIMEOUT),
                          diagnose_app())
    if status == "error":
        raise Unreachable("iTerm2 refused %s: %s" % (what, text))
    return text


def as_list():
    rows = as_run('''
        set out to ""
        tell application "iTerm2"
          set wi to 0
          repeat with w in windows
            set wi to wi + 1
            set ti to 0
            repeat with t in tabs of w
              set ti to ti + 1
              repeat with s in sessions of t
                set out to out & wi & " " & ti & " " & (tty of s) & " " & (name of s) & linefeed
              end repeat
            end repeat
          end repeat
        end tell
        return out''', "a listing")
    lines = []
    for line in rows.splitlines():
        parts = line.split(None, 3)
        if len(parts) < 3:
            continue
        wi, ti, tty = parts[:3]
        title = parts[3] if len(parts) > 3 else ""
        socket = tmux_client_socket(tty)
        if socket:
            lines.append(client_row(int(wi), int(ti), tty, socket, False, False))
        else:
            lines.append(row_for(int(wi), int(ti), tty, title, session_name_on(tty), False, False))
    return lines


def as_close_script(tty, closing):
    """The script that finds the session on `tty` and returns its name, closing it first
    only when `closing` is set."""
    return '''
        tell application "iTerm2"
          repeat with w in windows
            repeat with t in tabs of w
              repeat with s in sessions of t
                if (tty of s) is %s then
                  set n to name of s
                  %s
                  return n
                end if
              end repeat
            end repeat
          end repeat
        end tell
        return ""''' % (as_quote(tty), "close s" if closing else "")


def as_close(tty, expect):
    # The guard is the API rung's own, applied here too: a rung that closed what the rung
    # above would have refused is a fallback that is not the same tool. The title is read
    # first and compared in Python, and the close is sent only once it matches, so a refused
    # title closes nothing.
    if expect:
        name = as_run(as_close_script(tty, False), "a title read")
        if not name:
            die("close: no session found on %s" % tty)
        refuse_title("close", tty, name, expect)
    KILL_SENT.add(tty)
    name = as_run(as_close_script(tty, True), "a close")
    if not name:
        die("close: no session found on %s" % tty)
    return name


# A window the app makes activates it, and macOS switches Space to it: the application frontmost
# before is read, then put back. Each is a script of its own, bounded and its failure ignored, so
# neither can lose what the creation between them answered.
FRONT_READ = '''
set frontPath to ""
try
  set frontPath to path to frontmost application as text
end try
return frontPath'''
FRONT_BACK = '''
set frontPath to %s
if frontPath is not "" and frontPath is not (path to application id "com.googlecode.iterm2" as text) then
  tell application frontPath to activate
end if'''


@contextlib.contextmanager
def front_kept():
    """The frontmost application put back after the block, however it ends. A block that learns
    it made no window sets `window` False, and nothing is put back."""
    status, front = osascript_run(FRONT_READ)
    kept = {"window": True}
    try:
        yield kept
    finally:
        if kept["window"] and status == "ok" and front:
            osascript_run(FRONT_BACK % as_quote(front))


def as_spawn(command):
    # `create tab` selects the tab it makes, where the API rung creates it unselected: the
    # operator's tab is remembered and selected again, so a launch does not pull them away.
    # A new window has no tab to go back to. The re-selection is guarded: the agent's tab
    # already runs, so the operator's tab closing meanwhile must not fail the spawn.
    # The script says « window » before the tty of a window it made.
    # The system's osascript reaches the app; a test's stand-in (ORCHESTRATOR_OSASCRIPT) does not.
    if os.environ.get(TEST_TMUX_ROOT) and OSASCRIPT == "/usr/bin/osascript":
        raise Unreachable(TEST_TAB_REFUSAL)
    with front_kept() as kept:
        said = as_run('''
        tell application "iTerm2"
          if (count of windows) is 0 then
            set w to (create window with default profile command %s)
            return "window " & (tty of current session of current tab of w)
          end if
          set w to current window
          tell w
            set prev to current tab
            set t to (create tab with default profile command %s)
            set newTty to tty of current session of t
            try
              select prev
            end try
            return newTty
          end tell
        end tell''' % (as_quote(command), as_quote(command)), "a new tab")
        tty = said.removeprefix("window ")
        kept["window"] = tty != said
    return tty


# --- the tier map ----------------------------------------------------------------

# What the host may name in place of a model it could not read: a sentinel, never a model to
# type, and typed as `--model` it starts the successor on a guess or not at all.
UNAVAILABLE_MODEL = "unavailable"
# What marks the main thread's requests in a transcript: the host logs every request it
# sends with its pair, and only these are the session's own conversation; a compaction, a
# title or a subagent sends its own requests, on pairs of their own.
MAIN_THREAD = "repl_main_thread"


class PairUnreadable(Exception):
    """A session's model and effort could not be read: the message names the transcript read,
    or where it was looked for, and what was missing."""


def read_pair(session_id, any_plan=False):
    """`(model, effort, path)` of the session `session_id` NOW: the last main-thread request
    its transcript holds, its `params.model` and `params.output_config.effort`.

    The transcript, and not the launch line, the measure file or the host's settings: the
    host writes each request there with its pair as it sends it, so the reading follows a
    `/model` or an `/effort` typed since the launch, exists for a session launched by hand or
    without the plugin, and is current within the turn that asks (the measure file is
    written only when a turn ends). It is the host's own format, not a documented one: so
    nothing here falls back on anything. No transcript, no main-thread request, no model or
    no effort, and PairUnreadable says which, naming the file."""
    if not session_id:
        raise PairUnreadable("no session id to read a pair for (CLAUDE_CODE_SESSION_ID unset)")
    # The newest of its transcripts: a session resumed from another checkout has one under
    # each, and its requests go to the one written last.
    path = transcript_of_session(session_id, any_plan)
    if not path:
        raise PairUnreadable("no transcript for session %s under %s" % (session_id, PROJECTS_DIR))
    last = None
    try:
        with open(path, errors="replace") as fh:
            for line in fh:
                # Most lines are not requests: the cheap test first, the parse only for those.
                if MAIN_THREAD not in line or "api-request" not in line:
                    continue
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if (isinstance(entry, dict) and entry.get("type") == "api-request"
                        and entry.get("querySource") == MAIN_THREAD):
                    last = entry
    except OSError as exc:
        raise PairUnreadable("%s cannot be read (%s)" % (path, exc.strerror or exc))
    if last is None:
        raise PairUnreadable("%s holds no main-thread request" % path)
    params = last.get("params") if isinstance(last.get("params"), dict) else {}
    model = params.get("model")
    config = params.get("output_config") if isinstance(params.get("output_config"), dict) else {}
    effort = config.get("effort")
    if not isinstance(model, str) or model.strip() in ("", UNAVAILABLE_MODEL):
        raise PairUnreadable("%s: its last main-thread request names no model" % path)
    if effort not in EFFORTS:
        raise PairUnreadable("%s: its last main-thread request names no effort (got %r, "
                             "expected %s)" % (path, effort, EFFORT_LIST))
    return model.strip(), effort, path


def caller_pair(session_id):
    """`(model, effort)` the session `session_id` runs on now (read_pair); raises
    PairUnreadable with the transcript path and what was missing."""
    model, effort, _ = read_pair(session_id)
    return model, effort


def own_pair(what):
    """`(model, effort, path)` of the CALLING session, or a refusal of `what` saying why: a
    succession must not guess a pair, and none is a default (decision 3)."""
    try:
        return read_pair(os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    except PairUnreadable as exc:
        die("spawn: refused: %s runs on your live model and effort, and they cannot be read: "
            "%s" % (what, exc))


# --- ps, which the API does not answer -------------------------------------------

def cli_pid_on_tty(tty):
    """The pid of the host CLI on a tty, or None. The API knows tabs; only the process
    table knows whether the thing we launched is actually running."""
    return host_cli_on(tty)


# What a row shows for a session that WAS launched with a name the process table cannot
# give back. Distinct from None, which means no name was given at all: an orchestrator acts
# differently on the two, and a listing that merged them would be lying about one of them.
UNREADABLE_NAME = "\x00unreadable"
# Past this, a reconstruction is not a name but the launch line behind it. The same forty
# characters the successor's refusal already quotes, for the same reason: measured live at
# 366 characters, and a launch line must not fill a terminal.
NAME_READABLE_MAX = 40


# Both kinds a name may arrive wrapped in: the straight ones a shell leaves, the curly ones
# a typed rename can carry.
NAME_QUOTES = "\"'\u201c\u201d\u2018\u2019"


def registry_name_on(tty, rows=None):
    """The name the host registry holds for the session on a tty, or None. `rows` is the tty's
    process table when the caller has read it already.

    A rename — the host's own command, or the module's tool — changes the registry and never
    the process line: read from argv alone, an orchestrator renamed by hand listed as
    « (host default) », its successor was refused for having no name, and a coordinator that
    named itself was not one to `rotate`."""
    for pid, _ in ps_rows(tty) if rows is None else rows:
        entry = host_registry(pid)
        if entry is None:
            continue
        name = entry.get("name")
        if isinstance(name, str):
            name = name.strip().strip(NAME_QUOTES).strip()
            if name:
                return name
    return None


def session_name_on(tty, rows=None):
    """The name of the host session on a tty: the one the host registry holds, else the one
    it was launched with (`--name`). `rows` is the tty's process table when the caller has read
    it already, so that a name and what was proved of the table come from one reading.

    None when neither gives one, `UNREADABLE_NAME` when a launch name was given and the
    table cannot give it back, the name itself otherwise.

    The tab title is the host's summary of the conversation and it is rewritten as the
    session works: a listing showing one of those named nothing an orchestrator could
    recognise, which is how a stranger's tab was taken for one's own (§38). The name is
    fixed at launch, and the API does not carry it, so it is read from the process table.

    ORCHESTRATOR_PS_TABLE names a file that stands in for `ps`, one line per process,
    `<tty> [<pid>] <command>`. The suite sets it; a live run never does.

    **`ps` hands back a FLAT command line**: the quoting that made the name one argument is
    gone, and the words after `--name` run on until the next option or the end of the line.
    The launcher puts `--name` last, or before `--remote-control` alone, so that the next
    option or the end of the line is the end of the name (§48). A launch that does otherwise — a prompt placed after it — leaves a boundary
    nothing here can recover.

    The bound is LENGTH, not shape. A name under another convention is still a name and is
    still what the operator sees, so `Orchestrator : f` reads back whole and the shape check
    stays where it belongs, on the successor that derives from it (§39); what cannot be a
    name at all is a reconstruction longer than any name — the forty characters this file
    already refuses to let a launch line fill a terminal with. Observed on three sessions a
    hand-rolled launch had made: the listing's « who is this session » column carried a
    whole brief path and the sentence naming another orchestrator (§48). A name invented by
    wherever the words happened to stop would be worse than saying it cannot be read: it is
    a name an orchestrator would then address."""
    rows = ps_rows(tty) if rows is None else rows
    registered = registry_name_on(tty, rows)
    if registered:
        return current_name(registered)
    for _, command in rows:
        words = command.split()
        if "--name" not in words:
            continue
        name = []
        for word in words[words.index("--name") + 1:]:
            if word.startswith("--"):
                break
            name.append(word)
        if not name:
            continue
        joined = current_name(" ".join(name))
        return joined if len(joined) <= NAME_READABLE_MAX else UNREADABLE_NAME
    return None


def self_tty():
    """This process's controlling tty, found by walking up the process tree: the caller
    that wants a tab beside ITS OWN should not have to know which tab that is.

    ORCHESTRATOR_SELF_TTY overrides the walk, so the chain can be tested where there is no
    terminal."""
    if SELF_TTY:
        return SELF_TTY
    pid = os.getpid()
    for _ in range(12):
        try:
            out = subprocess.run(["ps", "-p", str(pid), "-o", "ppid=,tty="],
                                 capture_output=True, text=True, timeout=10).stdout.strip()
        except Exception:
            return None
        if not out:
            return None
        ppid, tty = (out.split() + ["", ""])[:2]
        # No terminal reads « ?? » on macOS, « ? » on Linux.
        if tty and tty not in ("?", "??", "-"):
            return "/dev/" + tty
        pid = int(ppid)
        if pid <= 1:
            return None
    return None


# --- the chain: an orchestrator's agents, in launch order -------------------------

def chain_path(tty):
    return os.path.join(CHAINS_DIR, os.path.basename(tty) + ".jsonl")


def chain_tty(name):
    """The tty the chain file `name` stands for: /dev/<name>, a number being a Linux pty's."""
    stem = name[:-len(".jsonl")]
    return ("/dev/pts/" if stem.isdigit() else "/dev/") + stem


def chain_read(tty):
    """The chain as a list of {"tab_id", "tty"}; empty when absent or unreadable. A chain
    that cannot be read anchors on the orchestrator itself, which is where the first agent
    went before the chain existed."""
    try:
        with open(chain_path(tty)) as fh:
            lines = [l for l in fh.read().splitlines() if l.strip()]
        entries = [json.loads(l) for l in lines]
        return [e for e in entries if isinstance(e, dict) and e.get("tab_id") and e.get("tty")]
    except Exception:
        return []


def live_host_ttys():
    """The ttys a host session runs on, from one reading of the whole process table (or the
    suite's stand-in for it); None when the table cannot be read, which proves nothing."""
    table = os.environ.get("ORCHESTRATOR_PS_TABLE", "")
    rows = []
    try:
        if table:
            with open(table) as fh:
                for l in fh:
                    r = l.strip().split(None, 1)
                    if len(r) != 2:
                        continue
                    rest = r[1].split(None, 1)
                    if len(rest) == 2 and rest[0].isdigit():
                        rows.append((r[0], rest[0], rest[1]))
                    else:
                        rows.append((r[0], "", r[1]))
        else:
            done = subprocess.run(["ps", "-A", "-o", "tty=,pid=,command="],
                                  capture_output=True, text=True, timeout=10)
            if done.returncode != 0 or not done.stdout.strip():
                return None
            for line in done.stdout.splitlines():
                parts = line.strip().split(None, 2)
                if len(parts) == 3:
                    rows.append(tuple(parts))
    except Exception:
        return None
    names = host_cli_names()
    return {"/dev/" + tty.replace("/dev/", "") for tty, pid, command in rows
            if tty not in ("??", "-") and is_host_process(pid, command, names)}


_PRUNED = []


def chain_host_on(tty, live):
    """Whether a host that can own a chain runs on `tty`: a live host whose name does not read
    as an agent's, an orchestrator, an auditor and a coordinator each launching agents of their
    own. A host with no readable name counts, so that a name the table cannot give back never
    costs a chain."""
    if tty not in live:
        return False
    return title_role(session_name_on(tty) or "") != WORKER


def chain_owner_lives(tty, live):
    """Whether the owner of the chain file named after `tty` still runs: a host that can own a
    chain on that tty, or the tmux client of a home server on it whose window 0 holds one. A tty
    is recycled within minutes, so an agent's tty carrying some host proves nothing about the
    session that wrote the file. None when the tab's processes or the server's panes cannot be
    read, which proves nothing."""
    if chain_host_on(tty, live):
        return True
    try:
        socket = home_of_tab(tty, strict=True)
    except Exception:
        return None
    if not socket:
        return False
    panes, _ = home_panes(socket)
    if panes is None:
        return None
    return any(index == "0" and chain_host_on(pane, live) for index, pane in panes)


def chain_prune(keep):
    """Remove the chain files whose owner no longer runs, once per run. The owner is the tty
    the file is named after: a file is kept while a host that can own a chain runs there (or the
    client of a home server whose window 0 holds one), whatever its agents' ttys carry now.
    Those piled up under dead and recycled ttys, and a file kept because one of its agents'
    ttys had been recycled by a stranger was read, and rewritten, as a live chain.
    `keep`, the file being written and the caller's own, are never touched, nor is anything
    when the process table cannot be read, nor a file whose owner could not be read."""
    if _PRUNED or not os.path.isdir(CHAINS_DIR):
        return
    _PRUNED.append(True)
    live = live_host_ttys()
    if live is None:
        return
    for name in os.listdir(CHAINS_DIR):
        if not name.endswith(".jsonl"):
            continue
        tty = chain_tty(name)
        if tty in keep:
            continue
        if chain_owner_lives(tty, live) is False:
            try:
                os.remove(chain_path(tty))
            except OSError:
                pass


# Core's store convention, read as data (core/store.json): a file several processes rewrite is
# changed under the lock `<path>.lock` holding the holder's pid, a lock older than the stale age
# being a holder that died, and written through a temporary file of a unique name, renamed into
# place. The module's writers of the same files keep the same names.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "core", "store.json"),
          encoding="utf-8") as _fh:
    STORE = json.load(_fh)
_HELD = set()
LOCK_WAIT_S = 5.0


class path_lock:
    """Holds the lock of `path` for the length of a `with`; a path this process already holds
    is held again without waiting. Gives up after LOCK_WAIT_S, raising: the change is not made."""

    def __init__(self, path):
        self.path = path
        self.mine = False

    def __enter__(self):
        if self.path in _HELD:
            return self
        lock = self.path + STORE["lock_suffix"]
        os.makedirs(os.path.dirname(lock) or ".", exist_ok=True)
        deadline = time.time() + LOCK_WAIT_S
        while True:
            try:
                fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                os.write(fd, b"%d\n" % os.getpid())
                os.close(fd)
                break
            except FileExistsError:
                try:
                    age = time.time() - os.stat(lock).st_mtime
                except FileNotFoundError:
                    continue
                if age * 1000 > STORE["stale_ms"]:
                    try:
                        os.remove(lock)
                    except FileNotFoundError:
                        pass
                    continue
                if time.time() >= deadline:
                    raise RuntimeError("%s stayed locked by another process" % self.path)
                time.sleep(0.02)
        _HELD.add(self.path)
        self.mine = True
        return self

    def __exit__(self, *exc):
        if self.mine:
            _HELD.discard(self.path)
            try:
                os.remove(self.path + STORE["lock_suffix"])
            except FileNotFoundError:
                pass
        return False


CHAINS_WRITER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "chains.ts")


def adapter_node():
    """The node the adapter runs a script beside it on: the one the entry ran on
    (ORCHESTRATOR_ADAPTER_NODE), else the first on PATH."""
    node = os.environ.get("ORCHESTRATOR_ADAPTER_NODE") or "node"
    if os.path.isabs(node) and not os.access(node, os.X_OK):
        # A versioned node a session was born with, removed by an upgrade since.
        node = "node"
    return node


def node_answer(script, argv):
    """What a script beside this file answers over the data root, `argv` its command and words: one
    JSON object. Raises when it did not answer."""
    done = subprocess.run([adapter_node(), "--experimental-strip-types", "--no-warnings", script,
                           argv[0], DATA_DIR] + [str(a) for a in argv[1:]],
                          capture_output=True, text=True, timeout=30)
    if done.returncode != 0:
        raise RuntimeError((done.stderr or "").strip()
                           or "%s: exit %d" % (os.path.basename(script), done.returncode))
    return json.loads(done.stdout)


def chain_store(*argv):
    """One change of the chains, made by core's store (chains.ts beside this file): the lock, the
    atomic replace and the line format are core's. Answers {"written": [ttys], "count": n};
    raises when the change was not made. The chain files whose owner no longer runs are then
    pruned (chain_prune), the ones just written and the caller's own kept."""
    result = node_answer(CHAINS_WRITER, argv)
    if result.get("written"):
        chain_prune(set(result["written"]) | {self_tty() or ""})
    return result


def chain_drop(tty, tab_ids):
    """The entries naming those tabs removed from the chain; an entry written meanwhile stays."""
    gone = sorted(set(tab_ids))
    if gone:
        chain_store("drop", tty, *gone)


def chain_append(tty, tab_id, new_tty, owner, resident=False):
    chain_store("append", tty, tab_id, new_tty, owner or "", *(["resident"] if resident else []))


def chain_transfer(old_tty, old_owner, new_tty, new_owner, merge=False):
    """The predecessor's agents become the successor's (§34).

    A successor spawned after the last agent, and appended to the predecessor's chain as
    if it were one, inherited nothing: its own file was empty or a dead session's, so its
    first `--right-of self` landed left of the agents it had just taken over. The entries
    the predecessor wrote move under the successor's tty and session id; whatever a recycled
    tty's file held on the successor's side is replaced, never appended to. A takeover
    (`merge`) comes after the successor has launched agents of its own: they are kept, and the
    predecessor's follow them. The predecessor's file is removed: its tty's other occupants
    are gone, and a file left behind is a chain no live session owns."""
    return chain_store("transfer", old_tty, old_owner or "", new_tty, new_owner or "",
                       *(["merge"] if merge else []))["count"]


def chain_owned(entries, owner):
    """The entries this session wrote. A tty is recycled minutes after a close and the
    chain file named after it outlives its occupant: a successor on the same tty once
    inherited an entry naming its predecessor's tab, still open, and anchored on it. With
    no owner known (a dry run without ORCHESTRATOR_SELF_ID) nothing is filtered."""
    if not owner:
        return entries
    return [e for e in entries if e.get("owner") == owner]


def chain_effect(successor, auditor, coordinator_successor=False, auditor_successor=False,
                 wake=False, open_=False):
    """What a spawn does to its caller's chain: `append`, `transfer` or `none`.

    An agent joins the chain, so the next agent lands after it. A successor takes the
    chain, because it takes the predecessor's place (§34). An auditor does neither (§52):
    the orchestrator it audits keeps its agents, and the auditor is nobody's agent — written
    into the chain, it would become the anchor the orchestrator's next agent lands after,
    and the operator's window would read the audit as part of the build. The coordinator's
    successor is the same kind of nobody's-agent: it takes over no orchestrator's build, so
    it joins none of them. An auditor's successor is the auditor again: it has no chain to
    take, and written into one it would be the anchor the orchestrator's next agent lands
    after. A woken orchestrator is nobody's agent either: its caller only relaunched it, and
    its own agents, stood down before it slept, left no chain to take. Nor is an orchestrator
    opened on the operator's order: it starts a build of its own."""
    if auditor_successor or wake or open_:
        return "none"
    if successor:
        return "transfer"
    if auditor or coordinator_successor:
        return "none"
    return "append"


def audit_name_on(tty):
    """The name of the session on a tty when it is an auditor's, None otherwise.

    Read by NAME in the process table, never by the chain: an auditor is written into no
    chain, so « not in the chain » cannot tell it from a stranger's tab, and a stale entry
    on a recycled tty could make it look like an agent (§52)."""
    name = session_name_on(tty)
    if name and name != UNREADABLE_NAME and title_role(name) == AUDIT:
        return name
    return None


def auditor_record_path(tty):
    return os.path.join(AUDITORS_DIR, os.path.basename(tty) + ".json")


def write_json(path, value):
    """`value` written whole to `path` in one rename, readable by its owner alone; its directory
    made when absent."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s%s%d-%s" % (path, STORE["temporary_mark"], os.getpid(), uuid.uuid4().hex[:8])
    try:
        with os.fdopen(os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as fh:
            json.dump(value, fh)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def auditor_record_write(tty, session, launcher):
    """Remember that `launcher` placed the auditor whose app session is `session` on `tty`.

    An auditor is in no chain, so nothing else says whose placement a tab is: the record is
    what lets `move` repair the place of an auditor its own launcher made, and still refuse
    a stranger's. The app's session id is the identity: a tty is recycled minutes after a
    close, and the record of a closed auditor must not open a later session on it."""
    write_json(auditor_record_path(tty), {"tty": tty, "session": session, "launcher": launcher})


def auditor_placed_by(tty, session, launcher):
    """Whether the auditor on `tty` is one `launcher` placed. `session` None is a dry run,
    which has no app to ask: the record is then read on the tty alone."""
    try:
        with open(auditor_record_path(tty)) as fh:
            record = json.load(fh)
    except Exception:
        return False
    if not isinstance(record, dict) or not launcher or record.get("launcher") != launcher:
        return False
    return session is None or (bool(session) and record.get("session") == session)


def coord_name_on(tty):
    """The name of the session on a tty when it is the coordinator's, None otherwise.

    Read by NAME, exactly like an auditor's tab: the coordinator is written into no chain
    either, so a stale chain entry on a recycled tty must not be read as its own."""
    name = session_name_on(tty)
    if name and name != UNREADABLE_NAME and name.startswith(COORD_ROLE):
        return name
    return None


class Overdue(Exception):
    """A call to the app that did not answer within its deadline."""


@contextlib.contextmanager
def deadline(seconds):
    """The block cut at `seconds`: a call the library waits on for ever raises Overdue instead."""
    def late(signum, frame):
        raise Overdue("iTerm2 did not answer in %ds" % seconds)
    previous = signal.signal(signal.SIGALRM, late)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def app_layout():
    """The app's windows, each its tabs in order, each its sessions' ttys and titles, with the
    app's ids of their tab and window."""
    async def go(iterm2, connection):
        app, windows = await iterm2.async_get_app(connection), []
        for window in app.windows:
            windows.append([])
            for tab in window.tabs:
                windows[-1].append([{"tty": await session_tty(s), "title": await s.async_get_variable(
                    "autoName") or "", "tab": tab.tab_id, "window": window.window_id}
                    for s in tab.all_sessions])
        return windows
    with deadline(LAYOUT_WAIT):
        return run(go)


def seen_session(session):
    """What tells one session of the app from another, tty apart: its name and, for a tab showing
    a home server, the server's socket and its window 0's name (the tab's title follows the window
    the operator looks at), else the host's session id."""
    name = key = ""
    with contextlib.suppress(Exception, SystemExit):
        socket = home_of_tab(session["tty"]) if session["tty"] else ""
        if socket:
            key = socket
            done = tmux_call(["-L", socket, "display-message", "-p", "-t", HOME_SESSION + ":0",
                              "#{window_name}"])
            name = done.stdout.strip() if done.returncode == 0 else ""
        elif session["tty"]:
            pid = host_cli_on(session["tty"])
            # Under the tab's own plan, whose registry holds it: this command may have moved to
            # another one.
            with on_plan(process_config(pid) if str(pid).isdigit() else None):
                key = ((host_registry(pid) if pid else None) or {}).get("sessionId") or ""
                name = session_name_on(session["tty"]) or ""
    if name == UNREADABLE_NAME:
        name = ""
    return {"name": stable_title(name or session.get("title") or ""), "session": key,
            "tab": session.get("tab", "")}


def seen_windows(windows):
    """`app_layout`'s read as the record reads it: a split tab is the session that has an id, else
    a name."""
    seen = []
    for tabs in windows:
        entries = [[seen_session(s) for s in tab] for tab in tabs if tab]
        seen.append({"window": next((tab[0].get("window", "") for tab in tabs if tab), ""),
                     "tabs": [max(tab, key=lambda e: (bool(e["session"]), bool(e["name"])))
                              for tab in entries]})
    return seen


def keep_order(windows=None):
    """The app's order of tabs, kept for a restart whose iTerm2 does not answer, and woven into the
    record of each tab's place. `windows` is a read just made; without it, the order is read now, and
    only when this process's calls reached the app (a dry run keeps nothing). An empty order is not
    kept over one. Returns `(record, the windows read)`, or None when nothing was kept. Never
    raises."""
    if DRY_RUN or windows is None and not ANSWERED:
        return None
    with contextlib.suppress(Exception, SystemExit):
        windows = app_layout() if windows is None else windows
        if any(windows):
            seen = seen_windows(windows)
            with path_lock(ORDER_FILE):
                places = tab_order.merge(kept_places(), seen, time.time())
                write_json(ORDER_FILE, {"version": 1, "at": time.time(), "windows": windows,
                                        "places": places})
            return places, seen
    return None


def kept_places():
    """The record of the tabs' places kept, empty when there is none that reads."""
    try:
        with open(ORDER_FILE, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return []
    return tab_order.valid(data.get("places")) if isinstance(data, dict) else []


def read_order():
    """The order on screen read now and kept, before a tab is closed or made: `keep_order`'s
    answer. Quiet, and by the API alone: a command the app cannot answer this way keeps nothing."""
    if DRY_RUN:
        return None
    with contextlib.suppress(Exception, SystemExit), contextlib.redirect_stderr(io.StringIO()):
        if "api" in backend_chain():
            return keep_order(app_layout())
    return None


def put_beside(tty, anchor, side, what):
    """Put the tab on `tty` on `side` of the tab of `anchor`, a tty or the app's tab id: the
    window's other tabs keep their order. The place is read back, repaired once, and said on
    stderr if it is still not the one. Never raises: the session it places is up."""
    async def go(iterm2, connection):
        async def read():
            app = await iterm2.async_get_app(connection)
            _, tab, _ = await find_tab(app, tty)
            if anchor.startswith("/dev/"):
                _, other, _ = await find_tab(app, anchor)
            else:
                other = next((t for w in app.windows for t in w.tabs if t.tab_id == anchor), None)
            window = next((w for w in app.windows if other is not None
                           and other.tab_id in [t.tab_id for t in w.tabs]), None)
            return tab, other, window

        def beside(window, tab, other):
            ids = [t.tab_id for t in window.tabs]
            return tab.tab_id in ids and \
                ids.index(tab.tab_id) - ids.index(other.tab_id) == (1 if side == "right" else -1)

        for attempt in range(3):
            tab, other, window = await read()
            if tab is None or window is None or tab.tab_id == other.tab_id:
                return False
            if beside(window, tab, other):
                return True
            if attempt < 2:
                tabs = [t for t in window.tabs if t.tab_id != tab.tab_id]
                at = [t.tab_id for t in tabs].index(other.tab_id) + (side == "right")
                tabs.insert(at, tab)
                await window.async_set_tabs(tabs)
        return False

    why = ""
    try:
        with deadline(LAYOUT_WAIT):
            if run(go):
                return
    except (Exception, SystemExit) as exc:
        why = " (%s)" % (" ".join(str(exc).split()) or type(exc).__name__)
    print("%s: the tab on %s could not be put %s of the tab %s%s: its place is not the one the "
          "operator's order gives it; see iterm-agent.sh list" % (what, tty, side, anchor, why),
          file=sys.stderr)


def reopened_place(order, title, session, replaces):
    """The place a new tab takes over the default one, from the order read before it was made:
    right of the open tab it replaces (`replaces`: a session of its name, still on screen), else
    where its closed session was. `(tab id, side)` or None."""
    if not order:
        return None
    record, seen = order
    name = stable_title(title)
    replaced = tab_order.open_tab_named(seen, name) if replaces else ""
    return (replaced, "right") if replaced else tab_order.place_of(record, name, session)


def predecessor_of_caller(own, tty):
    """Whether closing the tab on `tty` ends the caller's own predecessor: the registered
    coordinator's, closed by a coordinator, or an auditor of the caller's name, by that auditor."""
    if not own or own == tty:
        return False
    mine = session_name_on(own) or ""
    role = title_role(mine)
    if role == COORD:
        return registered_coord_on(tty) is not None
    return role == AUDIT and stable_title(audit_name_on(tty) or "") == stable_title(mine)


def take_predecessors_place(tty, what, host=""):
    """Put the caller's tab beside the tab of `tty` when that is its own predecessor's, and keep
    the order: a successor takes its predecessor's place, however its tab was opened. `host`: the
    predecessor's own tty where the tab only shows it, window 0 of a home server."""
    own = self_tty() or ""
    if predecessor_of_caller(own, host or tty) and terminal_for(tty) is ITERM:
        # A successor born in window 0 of a home server of its own is shown by that server's tab.
        put_beside(shown_tab(own, what), tty, "right", what)
        read_order()


def kept_order():
    """`(windows, at)` of the order kept, or None: a file of this launcher's, read through a validator."""
    try:
        with open(ORDER_FILE, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("version") != 1 or type(data.get("at")) not in (int, float):
        return None
    windows = data.get("windows")
    if not isinstance(windows, list) or not all(
            isinstance(tabs, list) and all(
                isinstance(tab, list) and all(
                    isinstance(s, dict) and isinstance(s.get("tty"), str) and isinstance(s.get("title"), str)
                    for s in tab)
                for tab in tabs)
            for tabs in windows):
        return None
    return windows, data["at"]


def registered_coord_on(tty):
    """The coordinator's name when the coordinator's own record places it on this tty, None
    otherwise.

    The record is the one `coordinator.sh register` writes, under the same state directory.
    A coordinator opened by hand that named itself through a rename carries no `--name`, and
    a host registry that cannot be read leaves it nameless here too: the record still says
    which tty it holds, so a rotation that would close it is refused on that."""
    try:
        with open(os.path.join(STATE_DIR, "coordinator.json")) as fh:
            record = json.load(fh)
    except Exception:
        return None
    if not isinstance(record, dict) or record.get("tty") != tty:
        return None
    name = record.get("name")
    return current_name(name) if isinstance(name, str) and name else COORD_ROLE


def opener_name():
    """The name the calling session reads, for the rule that only a coordinator or an
    orchestrator opens an orchestrator tab: the host registry or launch name, else the
    coordinator's own record; empty when neither gives one."""
    caller = session_name_on(self_tty() or "") or ""
    if caller == UNREADABLE_NAME:
        caller = ""
    if not caller:
        caller = registered_coord_on(self_tty() or "") or ""
    return caller


def no_role(name):
    """Whether the calling session has no role: a name that reads none, or no name at all,
    and not an auditor's launch. The method does not see it, and it launches any session,
    of a role or of none (his word, 2026-12-22)."""
    if not name and os.environ.get("SSH_CONNECTION"):
        # A line over ssh on a tty no session holds: its wake is `--no-tab`'s (remote_caller).
        return False
    return (name != UNREADABLE_NAME and not title_role(name or "")
            and os.environ.get("ORCHESTRATOR_AUDITOR") != "1")


def chain_drop_tab(tab_id):
    """Every chain, every entry naming this tab. `close` does not know which orchestrator
    the tab belonged to, and a tab id names exactly one tab."""
    chain_store("drop-tab", tab_id)


def chain_repoint_tab(old_tab_id, new_tab_id, new_tty):
    """Every chain, every entry naming the old tab now names the new one; returns how many.

    A resident agent's succession hands over the agent's OWN chain (`chain_transfer`), but
    the entry naming the agent's tab sits in its orchestrator's chain, written when the
    orchestrator spawned it. Left alone it names a tab about to be closed — and once the
    tty is recycled, a stranger's — as the orchestrator's resident agent. Owner and the
    resident mark are kept; no other entry and no file that holds none is touched."""
    return chain_store("repoint-tab", old_tab_id, new_tab_id, new_tty)["count"]


async def move_is_owned(app, tty, own, owner=None):
    """Whether the tab on `tty` is the caller's own tab or one its session launched.

    Matched on the TAB id, never on the tty: a tty is recycled minutes after a close and
    the chain file named after it outlives its occupant, so an entry whose tty now belongs
    to a stranger's tab must not make that tab movable — the reading §26 already gave the
    anchor. The owner is the caller's chain owner (`own_session_id`): the session sitting on
    the caller's tty right now, read from the app, or the tmux pane the caller runs in, which
    the app does not know. A caller whose owner cannot be read owns nothing here: moving a
    stranger's tab is the harm the warning that replaces the refusal exists to trace."""
    if not own:
        return False
    if tty == own:
        return True
    _, tab, _ = await find_tab(app, tty)
    if tab is None:
        return False
    if owner is None:
        owner = await own_session_id(app, own)
    if not owner:
        return False
    mine = {e["tab_id"] for e in chain_owned(chain_read(own), owner)}
    return tab.tab_id in mine


async def chain_anchor(app, own_tty, owner=None):
    """The tty of the last agent still open in the orchestrator's window, or None.

    Checked on tab id, never on tty: a tty is recycled minutes after a close, and an entry
    whose tty now belongs to a stranger's tab must not anchor a launch on it. Entries whose
    tab is gone are dropped on this read. A caller the app has no tab for (a tmux pane) has
    no window of its own: its agents are looked for in every window, by the owner its pane
    names, and a caller with no owner at all anchors on nothing."""
    if owner is None:
        owner = await own_session_id(app, own_tty)
    win, own_tab, _ = await find_tab(app, own_tty)
    windows = [win] if win is not None else (app.windows if owner else [])
    if not windows:
        return None
    live = {t.tab_id: t for w in windows for t in w.tabs}
    # A window of a tmux server is no tab of the app's: its entry is not this reading's to judge
    # (the agents of a session in no home session, which its next launch drops once their
    # server is gone).
    entries = [e for e in chain_read(own_tty) if not e["tab_id"].startswith("tmux:")]
    kept = [e for e in chain_owned(entries, owner) if e["tab_id"] in live]
    if len(kept) != len(entries):
        chain_drop(own_tty, {e["tab_id"] for e in entries} - {e["tab_id"] for e in kept})
    group = None
    if win is not None:
        group = chain_group(win.tabs, own_tab.tab_id, {e["tab_id"] for e in kept})
    for e in reversed(kept):
        tty = await tty_of(live[e["tab_id"]])
        if tty:
            if group is not None and e["tab_id"] not in group:
                # This agent was moved away from its orchestrator, or the tabs between
                # them are someone else's: after it, the new agent would sit beside another
                # orchestrator. The last agent still in the group anchors instead, and with
                # none there, directly right of the caller keeps the group whole.
                continue
            return tty
    return None


def chain_group(tabs, own_tab_id, mine):
    """The tab ids of the caller's group: the run of the caller's own agents immediately
    right of its tab, in the window's order. Empty when the caller's tab is not in `tabs`."""
    ids = [t.tab_id for t in tabs]
    if own_tab_id not in ids:
        return set()
    group = set()
    for tab_id in ids[ids.index(own_tab_id) + 1:]:
        if tab_id not in mine:
            break
        group.add(tab_id)
    return group


# --- the API ---------------------------------------------------------------------

def run(coro_fn):
    """Drive the API, having first PROVED the app answers.

    The preflight is the whole repair: the library authenticates by asking the app for a
    cookie through an `osascript` it never bounds, so once the app stops dispatching
    AppleEvents nothing inside this call can ever return, and no timeout set here could
    reach it. Asking `version` from outside, under our own deadline, is what turns an
    unkillable wait into a sentence (§46)."""
    iterm2 = api_ready()
    result = {}

    async def main(connection):
        result["value"] = await coro_fn(iterm2, connection)

    iterm2.run_until_complete(main)
    global ANSWERED
    ANSWERED = True
    return result.get("value")


async def tab_index_of(app, window, tab_id):
    """Always re-read the app after a mutation: the window object caches its tab list, and
    a reorder read back through the stale copy looks like a reorder that did not happen."""
    for w in app.windows:
        if w.window_id == window.window_id:
            ids = [t.tab_id for t in w.tabs]
            return (ids.index(tab_id) if tab_id in ids else None), w
    return None, window


async def tty_of(tab, connection=None, tries=10):
    """The tty of a tab's current session, waited for rather than assumed.

    A tab comes back from creation before its session is necessarily attached to the object
    handed over: `current_session` reads None, and the attribute error that follows names
    nothing useful. It is a race, so it is intermittent — the first probes never saw it, and
    a rotation found it on the fourth spawn of one run. Where a connection is available the
    app is re-fetched, because the tab we hold may be the stale copy.

    The tty itself is set by the app once the session's job is forked, after the tab is handed
    back: on a busy app the first read is empty (measured live), and a tab read once was a home
    tab refused for « no tty » while its session was starting. An empty read is waited out too.
    """
    for attempt in range(tries):
        sess = tab.current_session
        if sess is not None:
            try:
                tty = await session_tty(sess)
                if tty:
                    return tty
            except Exception:
                pass
        await asyncio.sleep(0.3)
        if connection is not None:
            import iterm2 as _i
            fresh = await _i.async_get_app(connection)
            for w in fresh.windows:
                for t in w.tabs:
                    if t.tab_id == tab.tab_id:
                        tab = t
    return None


async def own_session_id(app, tty):
    """The app's id for the session on the caller's own tty, or "" when it has none.

    The caller is not always IN the app. A session running in another terminal — a
    multiplexer, a plain shell, a remote one — still has a tty, `self_tty` still resolves
    it, and the app simply has no session on it. The chain is the app's and cannot be kept
    for a tab the app does not know: that is a fact to state once, not a reason to fail.
    Before this, the lookup indexed straight into the result and a spawn from such a session
    died on `AttributeError: 'NoneType' object has no attribute 'session_id'` — a traceback
    where the answer was « your terminal is not one of mine, so I kept no chain » (§49)."""
    if not tty:
        return ""
    if tmux_owner():
        return tmux_owner()
    _, _, sess = await find_tab(app, tty)
    return sess.session_id if sess is not None else ""


async def session_tty(sess):
    """The tty of an iTerm2 session, or "" when neither the app nor the process table gives one.

    The app's `tty` variable is empty for a session iTerm2 restored after a restart (a tab that
    re-attached a tmux client, for one), while the session still carries the pid of its job and
    the process table still says which tty that process runs on. The tty is a claim, the process
    is the fact: the variable first, then the tty of the job's pid."""
    tty = await sess.async_get_variable("tty")
    if tty:
        return tty
    for name in ("jobPid", "pid"):
        pid = await sess.async_get_variable(name)
        table = process_table() if pid else None
        # A pid that is exiting or a zombie proves no tty: the table's own liveness reading.
        if table and runs_live(table, pid) and table[str(pid)].get("tty") not in (
                None, "", "?", "??", "-"):
            return "/dev/" + table[str(pid)]["tty"].replace("/dev/", "", 1)
    return ""


async def find_tab(app, tty):
    """A session behind a maximized sibling is in all_sessions and not in sessions (§25).
    No tty names no session: a restored session with no tty is not the one an empty tty asks
    for."""
    if not tty:
        return None, None, None
    for w in app.windows:
        for t in w.tabs:
            for s in t.all_sessions:
                if await session_tty(s) == tty:
                    return w, t, s
    return None, None, None


async def anchor_position(app, anchor, side):
    """The window that holds `anchor` and the index a new tab takes to sit on `side` of it.

    Every window is searched, not the one in front: the window in front is whatever the
    operator is looking at, and a launch happens precisely when they are looking elsewhere.
    The first implementation took `app.current_window` and searched only its tabs, so an
    anchor in another window was not found and the tab was appended to the wrong one, with
    the script reporting success. (None, None) when the anchor is not there."""
    win, tab, _ = await find_tab(app, anchor)
    if tab is None:
        return None, None
    idx, win = await tab_index_of(app, win, tab.tab_id)
    if idx is None:
        return None, None
    return win, idx + (1 if side == "right" else 0)


def tab_of_row(rows, tty):
    """(window, tab) a listing names `tty` in, or None. The tab, not the row: a hidden pane
    shares its tab's number, and « left of » is a statement about tabs."""
    for row in rows:
        fields = [f.strip() for f in row.split("|")]
        if len(fields) >= 2 and fields[1] == tty:
            w, _, t = fields[0].partition("/")
            return int(w[1:]), int(t[1:])
    return None


def placed_left_of(rows, tty, anchor):
    """True when `tty`'s tab is the one immediately before `anchor`'s, in the same window."""
    mine, theirs = tab_of_row(rows, tty), tab_of_row(rows, anchor)
    return bool(mine and theirs and mine[0] == theirs[0] and mine[1] == theirs[1] - 1)


def settle_auditor(read, move, auditor, audited):
    """Read the real tab order, repair once, read again: (line, exit code).

    The auditor lands immediately left of the orchestrator it audits by construction when
    the terminal's API answers, and nowhere in particular when it does not (§52); a launch
    reported as done with the tab elsewhere is the operator finding it by hand. So the order
    is READ, and a wrong one is repaired by the launcher's own move, never by a relaunch.
    Still wrong after that, the line names both ttys and the remedy, and the session stays:
    an auditor that runs misplaced is moved, not killed.

    `read` returns None when it could not read, and the line then says what was NOT read —
    an order nobody saw is not an order found wrong. `move` returns False when the terminal
    cannot serve a move at all, and the line then offers no `move` command that cannot work."""
    rows = read()
    if rows is None:
        return unverified_line(auditor), 1
    if placed_left_of(rows, auditor, audited):
        return "", 0
    served = move(auditor, audited)
    rows = read()
    if rows is None:
        return unverified_line(auditor), 1
    if placed_left_of(rows, auditor, audited):
        return "", 0
    mine, theirs = tab_of_row(rows, auditor), tab_of_row(rows, audited)
    if mine and theirs and mine[0] != theirs[0]:
        return ("spawn: the auditor on %s is in another window than its orchestrator on %s; "
                "see iterm-agent.sh list" % (auditor, audited)), 1
    if served is False:
        return ("spawn: the auditor on %s is not immediately left of %s, and could not be "
                "moved because the terminal's API is not available; read iterm-agent.sh list "
                "and move the tab by hand only if it is misplaced" % (auditor, audited)), 1
    return ("spawn: the auditor on %s is not immediately left of %s; repair it with: "
            "iterm-agent.sh move --tty %s --left-of %s" % (auditor, audited, auditor, audited)), 1


def unverified_line(auditor):
    return ("spawn: could not read the tab order, so the auditor's place on %s is unverified; "
            "check with: iterm-agent.sh list" % auditor)


async def move_beside(iterm2, connection, tty, anchor, right):
    """Put `tty`'s tab immediately after `anchor`'s (`right`) or before it, in their window, on
    a fresh app: the window object a caller holds is a cached copy (§14). Silent when either
    is not in one window, which the caller's next reading turns into the sentence.

    The anchor is found the way `anchor_position` finds it, by any of its panes: an
    orchestrator in a split tab whose current pane is another one is still in its tab, and
    `tty_of` reads only the current pane."""
    app = await iterm2.async_get_app(connection)
    win, tab, _ = await find_tab(app, tty)
    if tab is None:
        return
    target_win, target, _ = await find_tab(app, anchor)
    if target is None or target_win.window_id != win.window_id or target.tab_id == tab.tab_id:
        return
    tabs = [t for t in win.tabs if t.tab_id != tab.tab_id]
    tabs.insert([t.tab_id for t in tabs].index(target.tab_id) + (1 if right else 0), tab)
    await win.async_set_tabs(tabs)


def launcher_identity(term, own):
    """Who a session is, for the record of an auditor it placed: a pane of a home session is
    named by its tmux pane, any other caller by the app's session id on its tty. The same
    reading on both sides, the spawn that writes the record and the move that reads it."""
    return tmux_owner() or (term.owner(own) if own else "")


def home_tab_tty(term):
    """The tty of the iTerm2 tab that shows the caller's home session: the tmux client
    attached to its server, the one the app has a tab for. "" when none can be read.

    An orchestrator in a home session runs in window 0 of its server, and that pane's tty is
    no tab of the app's: the tab the operator sees, and the auditor must sit left of, is the
    one running the server's client."""
    try:
        done = tmux_call(["list-clients", "-t", HOME_SESSION, "-F", "#{client_tty}"])
    except TmuxError:
        return ""
    if done.returncode != 0:
        return ""
    for tty in done.stdout.split():
        if term.find(tty):
            return tty
    return ""


def shown_tab(own, what):
    """The tab that shows `own`: the home session's tab when `own` is its window 0 and that tab
    can be read, else `own`."""
    return own_home_tab(what, own, strict=False) or own


def own_home_tab(what, own, strict=True):
    """The tty of the tab that shows the caller's home session when `own`, the caller's tty, is
    window 0 of it; "" for a caller in no home session or in another window of one. A window 0
    whose tab cannot be read is a refusal when `strict`: its window is no tab of the app's to
    act on; else it is ""."""
    if not own or not in_home_session():
        return ""
    term = TmuxTerminal()
    if strict:
        pane = term.window_of(own, what)
    else:
        try:
            pane = term.lookup(own)
        except Exception:
            return ""
    if pane is None or pane.index != "0":
        return ""
    # The tab is the app's: only the app finds it, a pane list never does.
    tab = home_tab_tty(ITERM)
    if not tab and strict:
        die("%s: refused: %s is window 0 of a home session whose tab cannot be read; nothing "
            "was moved" % (what, own))
    return tab


def remember_auditor(term, auditor, launcher_tty):
    """Record that this session placed the auditor on `auditor`, for `move`'s guard. Nothing
    in here may end the launch: the session is up. A record that cannot be written is said on
    stderr in one line, and `move` then asks for --force, as it always did."""
    try:
        session, _ = term.identity(auditor, fresh=True)
        launcher = launcher_identity(term, launcher_tty)
        if not (session and launcher):
            print("spawn: the auditor on %s could not be recorded as yours (no session id "
                  "read), so move will ask for --force to place it" % auditor, file=sys.stderr)
            return
        auditor_record_write(auditor, session, launcher)
    except Exception as exc:
        print("spawn: the auditor on %s could not be recorded as yours: %s"
              % (auditor, " ".join(str(exc).split()) or type(exc).__name__), file=sys.stderr)


def repair_auditor_place(auditor, audited, term=None):
    """§52: read the listing `list` prints, repair with the launcher's own move, read again.
    `audited` is the orchestrator's tty, the tab the auditor must sit immediately left of.

    Nothing in here may end the launch: the session is up and its tty is what the caller
    reads next. A reading or a move that fails, for whatever reason, is said on stderr in
    one line and the second reading decides; a repair that itself breaks leaves the place
    unverified, and says so. The reading and the move go through the terminal that made the
    auditor's session."""
    term = term or terminal()

    def note(what, exc):
        reason = (" ".join(str(exc).split()) or type(exc).__name__) if exc else ""
        print("spawn: %s%s" % (what, ": " + reason if reason else ""), file=sys.stderr)

    def read():
        try:
            return term.rows()
        except SystemExit:
            return None
        except Exception as exc:
            note("the tab order of the auditor on %s could not be read" % auditor, exc)
            return None

    def move(tty, anchor):
        try:
            term.move_beside(tty, anchor, False)
        except SystemExit:
            return False
        except Exception as exc:
            note("the auditor on %s could not be moved" % tty, exc)
        return True

    try:
        return settle_auditor(read, move, auditor, audited)
    except Exception as exc:
        note("the auditor's place on %s could not be settled" % auditor, exc)
        return unverified_line(auditor), 1


# --- an auditor in its orchestrator's home ---------------------------------------------
#
# The operator's order of 2026-11-30: an orchestrator's auditor is a window of that
# orchestrator's home server, directly right of window 0, so its bar reads the orchestrator,
# the auditor, then the agents; it has no tab of its own. An auditor whose orchestrator runs in
# no home server keeps a home server of its own, shown by a tab left of the one it audits.

def orchestrator_home(socket):
    """`(socket, "")` when window 0 of that home server runs an orchestrator, read by its name;
    `("", "")` when it runs another session; `("", why)` when it cannot be read."""
    panes, why = home_panes(socket) if socket else ([], "")
    if panes is None:
        return "", "the windows of %s cannot be listed (%s)" % (socket, why)
    tty = next((t for index, t in panes if index == "0"), "")
    name = session_name_on(tty) if tty else ""
    if name == UNREADABLE_NAME:
        return "", "the name of window 0 of %s cannot be read" % socket
    return (socket if name and title_role(name) == ORCH else ""), ""


def home_of_window0(tty):
    """`(home server whose window 0 runs on tty, why)`: why names the servers whose windows
    could not be listed when none matched. A dry run asks no server."""
    if DRY_RUN:
        return "", ""
    unread = []
    for socket in home_sockets():
        panes, why = home_panes(socket)
        if panes is None:
            unread.append("%s (%s)" % (socket, why))
        elif any(index == "0" and pane == tty for index, pane in panes):
            return socket, ""
    return "", ("the windows of %s cannot be listed" % ", ".join(unread)) if unread else ""


_home_windows = {}
# Whether this run is a close or a screen by a caller in no tmux (over ssh, a cron), the one
# caller outside a home server that an agent's window of it is found for: set once, by `main`.
FROM_NO_TMUX = False
# Whether this run is a close or a screen, whoever calls: what finds the window of a session of no
# role in another home than the caller's. Set with the other.
CLOSE_OR_SCREEN = False


def found_by_name(tty):
    """Whether a caller outside its home server reads or closes the window on `tty`, an auditor's
    aside: an agent's from no tmux alone, its own orchestrator's otherwise; that of a session of no
    role from anywhere, since whoever opens it puts it in its project's home (`project_home`)."""
    server, _, role = home_window_home(tty)
    return bool(server) and (FROM_NO_TMUX or (CLOSE_OR_SCREEN and not role))


def home_window_home(tty):
    """`(home server, whether its name is an auditor's, its role)` for a `tty` that is a window past
    window 0 of a home server, or `("", False, "")`: what lets a caller outside that server read
    or close it by its tty (`terminal_for`). Seen 2026-12-24: a close run over ssh took a
    worker's window for a tab the app did not show, and refused on a prompt it could not
    read. A dry run asks no server."""
    if DRY_RUN or not tty:
        return "", False, ""
    if tty not in _home_windows:
        _home_windows[tty] = ("", False, "")
        for socket in home_sockets():
            try:
                done = tmux_call(["-L", socket, "list-panes", "-a", "-F",
                                  "#{window_index}\t#{pane_tty}\t#{window_name}"])
            except TmuxError:
                continue
            for line in done.stdout.splitlines() if done.returncode == 0 else []:
                index, _, rest = line.partition("\t")
                pane, _, name = rest.partition("\t")
                if pane == tty and index != "0":
                    role = title_role(name)
                    _home_windows[tty] = (socket, role == AUDIT, role)
                    return _home_windows[tty]
    return _home_windows[tty]


def socket_inside(server):
    """The socket of `server` as tmux resolves it, which a session inside reads in TMUX: a
    window has one id from inside and from outside, the one its chain entry holds."""
    return os.path.join(os.path.realpath(os.path.dirname(home_socket_path(server))), server)


def home_sockets(prefix=None):
    """The names of the home servers that answer on this machine, or with `prefix` those of
    another kind of server (the agents' of a session in no home)."""
    prefix = prefix or HOME_SOCKET_PREFIX
    folder = os.path.dirname(home_socket_path(prefix))
    try:
        names = sorted(n for n in os.listdir(folder) if n.startswith(prefix))
    except OSError:
        return []
    return [n for n in names if home_answers(n)]


# --- the agents of a session in no home session ---------------------------------------
#
# A session in no home session (one with no role, in a plain tab) had each agent it launched
# open as an iTerm2 tab of its own, scattered beside the tmux tabs of the orchestrators: the
# reviewers of /implement:review, 2026-12-24, and the operator's order that day, « tous les
# agents qui lancent soient dans son propre serveur Tmux avec le système de sous-onglets
# comme pour le reste ». Its agents are the windows of one server of their own, named after
# the launching session and shown by one tab right of it: the first agent starts the server
# in window 0, each later one is a window after the last. The launching session stays in its
# own tab: moving it would end it in the middle of the turn that launches. The server is no
# orchestrator's home, by its name: nothing that lists the homes (views, heirs, auditors,
# window 0's guards) reads it.
AGENTS_SOCKET_PREFIX = "agents-"


def agents_socket():
    """The server the agents of the calling session are windows of, named after its session
    id, or "" for a caller that is no host session, or on a machine with no tmux: its agents
    stay tabs. A dry run asks the machine nothing."""
    import shutil
    session = re.sub(r"[^0-9A-Za-z]", "", os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    if not session or not (DRY_RUN or shutil.which(TMUX_BIN)):
        return ""
    return AGENTS_SOCKET_PREFIX + session[:8]


_agent_windows = {}


def agents_home_of(tty):
    """The agents' server in which `tty` is a window, or "": what lets the session that
    launched it, or any other, read or close it by its tty. A dry run asks no server."""
    if DRY_RUN or not tty:
        return ""
    if tty not in _agent_windows:
        _agent_windows[tty] = ""
        for socket in home_sockets(AGENTS_SOCKET_PREFIX):
            try:
                done = tmux_call(["-L", socket, "list-panes", "-a", "-F", "#{pane_tty}"])
            except TmuxError:
                continue
            if done.returncode == 0 and tty in done.stdout.split():
                _agent_windows[tty] = socket
    return _agent_windows[tty]


def home_auditor(socket):
    """`(tty, name)` of the auditor in window 0 of the home server `socket`, whose tty no session
    of the app carries (its tab is the server's tmux client), or None when window 0 runs no
    auditor or cannot be read."""
    panes, _ = home_panes(socket)
    tty = next((t for index, t in panes or [] if index == "0"), "")
    name = (session_name_on(tty) if tty else "") or ""
    return (tty, name) if title_role(name) == AUDIT else None


def audited_home(anchor, own):
    """`(home server, why)` of the orchestrator an auditor audits: the caller's own when the
    caller is its window 0, else the server whose tab or window 0 is `anchor`. No server when
    that orchestrator runs in none; `why` says what could not be read, so the place the auditor
    gets instead is said.

    A caller that is itself an auditor launches the next auditor of the orchestrator it audits:
    the home it is a window of, else the one home whose orchestrator carries its subject."""
    if anchor == own:
        try:
            pane = TmuxTerminal().lookup(own) if own and in_home_session() else None
        except SystemExit:
            return "", "this session's home cannot be read"
        socket = os.path.basename(os.environ.get("TMUX", "").split(",")[0]) if pane else ""
        name = (session_name_on(own) if own and not DRY_RUN else "") or ""
        if title_role(name) == AUDIT:
            inside = orchestrator_home(socket) if pane is not None and pane.index != "0" else ("", "")
            return inside if inside[0] or inside[1] else subject_home(name)
        if pane is None or pane.index != "0":
            return "", ""
    else:
        socket = home_of_tab(anchor)
        if not socket:
            socket, why = home_of_window0(anchor)
            if why:
                return "", why
    return orchestrator_home(socket)


def subject_home(name):
    """`(home server, why)`: the server whose window 0 runs the orchestrator of the subject `name`
    carries (« Audit: x » audits « Orch: x »), when exactly one does. `why` names the servers whose
    windows could not be listed when none was found."""
    subject = name.partition(":")[2].strip()
    found, unread = [], []
    for socket in home_sockets():
        panes, why = home_panes(socket)
        if panes is None:
            unread.append("%s (%s)" % (socket, why))
            continue
        tty = next((t for index, t in panes if index == "0"), "")
        other = (session_name_on(tty) if tty else "") or ""
        if title_role(other) == ORCH and other.partition(":")[2].strip() == subject:
            found.append(socket)
    if len(found) == 1:
        return found[0], ""
    return "", ("the windows of %s cannot be listed" % ", ".join(unread)) if unread and not found else ""


def project_of(directory):
    """What the directories of one project share: the repository their worktrees belong to, else
    the directory itself."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    try:
        done = subprocess.run(["git", "-C", directory, "rev-parse", "--path-format=absolute",
                               "--git-common-dir"], env=env, capture_output=True, text=True,
                              check=False, timeout=10)
    except (OSError, subprocess.SubprocessError):
        done = None
    shared = done.stdout.strip() if done is not None and done.returncode == 0 else ""
    return os.path.realpath(shared or directory)


def project_home(directory, mine):
    """The home server where a session of no role runs in the project of `directory`, or "": the
    caller's own (`mine`) first, else the oldest. A home whose first window has a role is that
    role's, its workers' or its own, and is never joined. A dry run asks no server."""
    if DRY_RUN:
        return ""
    project, found = project_of(directory), []
    for socket in home_sockets():
        try:
            done = tmux_call(["-L", socket, "list-panes", "-a", "-F",
                              "#{session_created} #{pane_tty} #{pane_current_path}"])
        except TmuxError:
            continue
        panes = [l.split(" ", 2) for l in done.stdout.splitlines()] if done.returncode == 0 else []
        panes = [p for p in panes if len(p) == 3]
        first = session_name_on(panes[0][1]) if panes else UNREADABLE_NAME
        if first == UNREADABLE_NAME or title_role(first or ""):
            continue
        for created, tty, path in panes:
            name = session_name_on(tty) if project_of(path) == project else ""
            if name and name != UNREADABLE_NAME and not title_role(name):
                found.append((socket != mine, int(created), socket))
                break
    return min(found)[2] if found else ""


# How long an opening waits for one under way in the same project, whose every step is bounded.
OPENING_WAIT = 90


def opening_turn(directory):
    """The turn of an opening in the project of `directory`, held until the file returned is closed
    or this process ends: two started together each found no home and made two. Past OPENING_WAIT
    the opening goes on without it."""
    name = hashlib.sha256(project_of(directory).encode()).hexdigest()[:16]
    path = os.path.join(DATA_DIR, "home-opening", name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    turn, end = open(path, "a"), time.time() + OPENING_WAIT
    while time.time() < end:
        try:
            fcntl.flock(turn, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            time.sleep(0.2)
    return turn


def window_named(tty):
    """`(home server, window)` of the session on `tty`, for an opening that names it."""
    for socket in home_sockets():
        index = next((i for i, pane in home_panes(socket)[0] or [] if pane == tty), "")
        if index:
            return socket, "%s:%s" % (HOME_SESSION, index)
    return die("spawn: refused: no home server of this machine has a window on %s: --right-of "
               "names a session of a home, see iterm-agent.sh list" % tty)


def successor_window(own):
    """`(home server, window)` an auditor's successor opens right of: its predecessor's own
    window, when that is a window past 0 of a home server, its orchestrator's. `("", "")`
    otherwise: an auditor in window 0 of a home of its own hands over there, as before."""
    pane = TmuxTerminal().lookup(own) if own else None
    if pane is not None and pane.index != "0":
        return os.path.basename(os.environ.get("TMUX", "").split(",")[0]), pane.window
    return "", ""


class AuditWindow:
    """The window an auditor runs in inside its orchestrator's home server: a refusal kills it
    by its id, on that server."""

    def __init__(self, socket):
        self.socket = socket

    def close_made(self, made):
        window = made.get("window") or ""
        try:
            return bool(window) and tmux_call(["-L", self.socket, KILL_WINDOW, "-t",
                                               window]).returncode == 0
        except TmuxError:
            return False


def audit_window_ids(socket):
    """The ids of the windows of the home session of `socket`, in their order on the bar."""
    return tmux_on(socket, ["list-windows", "-t", HOME_SESSION, "-F", "#{window_id}"],
                   "spawn").split()


def open_audit_window(socket, after, title, cwd, command, made):
    """Open the window of an auditor, or of a session of no role opened from that home, in the
    home server `socket`, directly right of the window `after`: tmux moves every window after it one index right,
    the agents already open included. `-d` keeps the operator's view. `(tty, line)`: the line
    says, on stdout, a window read back anywhere else."""
    after = tmux_on(socket, ["display-message", "-p", "-t", after, "#{window_id}"],
                    "spawn").strip()
    made.update(terminal=AuditWindow(socket))
    out = tmux_on(socket, ["new-window", "-d", "-a", "-t", after, "-n", title, "-c", cwd,
                           "-P", "-F", "#{window_id} #{pane_tty}", command], "spawn").split()
    if len(out) != 2 or not out[0].startswith("@"):
        if out and out[0].startswith("@"):
            made.update(window=out[0])
            AuditWindow(socket).close_made(made)
        die("spawn: tmux made a window in %s and answered '%s', not its id and tty"
            % (socket, " ".join(out)))
    window, tty = out
    made.update(window=window, tty=tty)
    ids = audit_window_ids(socket)
    if after in ids and window in ids and ids.index(window) == ids.index(after) + 1:
        return tty, ""
    return tty, ("spawn: the window %s is not directly right of %s in the home server "
                 "%s; see iterm-agent.sh list" % (window, after, socket))


# --- the terminal seam ---------------------------------------------------------------
#
# Everything the launcher asks of the terminal goes through ONE object: find a session by its
# tty, make one, list them, read a screen, close one, put one elsewhere, and say who owns a
# chain. The subcommands below call `terminal()` for the caller's and `terminal_for()` for a tty
# they are given; where the target is known beforehand they take the object itself: the iTerm one
# for the tab of a home session, a server's windows for a server they found themselves (a home
# server, or `AgentsHome` for the agents of a session in no home). A second terminal can stand
# beside the iTerm one by implementing the same methods.
#
# A chain entry's `tab_id` is whatever the terminal hands back for the session it made. The
# launcher stores it, compares it and writes it as an opaque string; only the terminal that
# issued it reads it as anything more. The chain FILE is the launcher's: a terminal reads it
# to answer, and never writes an entry or drops one — the subcommand that made or closed the
# session does, once it knows the outcome.
#
# `made` is what a refusal needs to close a session a spawn made, filled as soon as each part
# is known. Its keys every terminal shares: `tty`, `tab_id` (the stable id `create` returns),
# `error` (what failed once the session existed) and `terminal` (the one that made it, set by
# the caller). Any other key belongs to the terminal that wrote it; the rotation reads two of
# them, `unmade` and `window_killed`.

# Where `create` puts a new session. `at` is `beside` (on `side` of the session on `anchor`),
# `first` (the first place of the window holding `anchor`) or `anywhere` (where the terminal
# puts it). `read_back` says the caller reads the placement back and repairs it itself (an
# auditor's, §52), so a terminal that cannot place it need not say so.
Place = collections.namedtuple("Place", "at anchor side read_back")


class Terminal:
    """What the launcher needs of a terminal. Every method answers for the terminal it is."""

    def find(self, tty):
        """Whether a session sits on `tty`."""
        raise NotImplementedError

    def can_place(self, anchor, side):
        """Whether a new session can be put on `side` of the one on `anchor`."""
        raise NotImplementedError

    def owner(self, own):
        """The chain owner the caller on `own` writes its entries under — the id its hooks
        read for the same session — or "" when none names it."""
        raise NotImplementedError

    def identity(self, tty, fresh=False):
        """`(chain owner, stable id)` of the session on `tty`, ("", "") when there is none.
        `fresh`: the session was made a moment ago, and a terminal that attaches a new
        session late is given the time to."""
        raise NotImplementedError

    def chain_anchor(self, own):
        """The tty of the caller's last agent still open beside it, or None."""
        raise NotImplementedError

    def chain_state(self, own):
        """`(chain_anchor, tab ids to drop or None)`: a terminal never writes the chain, so
        what its reading of the live sessions drops is handed to the launcher, which does."""
        return self.chain_anchor(own), None

    def survives(self, stable_id):
        """Whether the session `close` returned `stable_id` for is still there, asked of the
        terminal itself; False where the process table is the only proof there is."""
        return False

    def create(self, command, title, place, chain, made):
        """Make a session named `title` running `command` at `place`: (its tty, its stable id).

        `chain` is what the spawn will do to its caller's chain once the session is verified,
        `append`, `transfer` or "" for nothing, so a terminal that can keep no chain says so
        before it makes anything. A tty is None when the session was made and then could not
        be read, the reason being in `made["error"]` when a failure gave one; a stable id is "" when the terminal
        cannot name the session, and then no chain entry can be written for it."""
        raise NotImplementedError

    def rows(self):
        """One listing line per session, in the shape `row_for` writes."""
        raise NotImplementedError

    def screen(self, tty, lines):
        """The last `lines` lines the session on `tty` shows."""
        raise NotImplementedError

    def prompt_lines(self, tty):
        """The lines the session on `tty` shows, what the host draws faint left out (its
        placeholder and its suggestions; what the operator types is plain); none when no session
        is there. A terminal that cannot read them raises: its prompt is never taken for empty."""
        raise RuntimeError("this terminal reads no screen")

    def close(self, tty, expect):
        """Close the session on `tty`, after checking its name holds `expect`: its stable id,
        or "" when the terminal cannot name what it closed."""
        raise NotImplementedError

    def close_made(self, made):
        """Close the session a spawn just made; True only when it was closed."""
        raise NotImplementedError

    def owns(self, tty, own):
        """Whether the session on `tty` is the caller's own or one its chain holds, matched on
        the stable id; None when no session sits on `tty`."""
        raise NotImplementedError

    def move(self, tty, anchor, right, leftmost):
        """Put the session on `tty` beside `anchor` (or first); its new position."""
        raise NotImplementedError

    def move_beside(self, tty, anchor, right):
        """Put the session on `tty` immediately after (`right`) or before `anchor`'s, quietly."""
        raise NotImplementedError


class ItermTerminal(Terminal):
    """iTerm2: the API rung and, where the API does not serve, the AppleScript rung.

    Its own key in `made`: `session_id`, the app's id of the session it made."""

    def find(self, tty):
        async def probe(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            win, _, _ = await find_tab(app, tty)
            return win is not None
        return bool(run(probe))

    def can_place(self, anchor, side):
        async def probe(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            win, _ = await anchor_position(app, anchor, side)
            return win is not None
        return run(probe)

    def owner(self, own):
        async def owner(iterm2, connection):
            return await own_session_id(await iterm2.async_get_app(connection), own)
        return run(owner) or ""

    def identity(self, tty, fresh=False):
        async def ids(iterm2, connection):
            # Read on a FRESH app each time: the tab handed back by a creation may be the
            # stale copy whose `current_session` is still None.
            for attempt in range(10 if fresh else 1):
                app = await iterm2.async_get_app(connection)
                _, tab, sess = await find_tab(app, tty)
                if sess is not None:
                    return sess.session_id, tab.tab_id
                if fresh:
                    await asyncio.sleep(0.3)
            return "", ""
        return run(ids) or ("", "")

    def chain_anchor(self, own):
        async def last(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            return await chain_anchor(app, own)
        return run(last)

    def create(self, command, title, place, chain, made):
        async def go(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            index = None
            if place.at == "first":
                # No neighbour tab to resolve against: the target is the caller's own window,
                # at its very first place, whatever tab happens to sit there today.
                win, _, _ = await find_tab(app, place.anchor)
                if win is None:
                    made["unmade"] = True
                    die("spawn: no session found on %s" % place.anchor)
                index = 0
            elif place.at == "beside":
                # Resolved again on a fresh app: the probe above ran on another connection,
                # and a window object is a cached copy (§14).
                win, index = await anchor_position(app, place.anchor, place.side)
                if win is None:
                    made["unmade"] = True
                    die("spawn: no session found on %s" % place.anchor)
            else:
                win = app.current_window
                if win is None:
                    made["unmade"] = True
                    die("spawn: iTerm2 has no current window")
            # select=False: the operator is working in another tab, and a spawn that pulls the
            # window to the new one interrupts them every time an agent is launched.
            tab = await win.async_create_tab(command=command, index=index, select=False)
            # Kept for every refusal: it closes the session THIS spawn made, by its own id,
            # never by a tty another session could hold by then.
            made["tab_id"] = tab.tab_id
            try:
                new = await tty_of(tab, connection)
                made["tty"] = new or ""
                # The session is read on a FRESH app: the tab handed back by the creation may
                # be the stale copy whose `current_session` is still None, and an id read
                # there is an empty one — a refusal that then closes nothing.
                new_sess = None
                for _ in range(10 if new else 0):
                    fresh = await iterm2.async_get_app(connection)
                    _, _, new_sess = await find_tab(fresh, new)
                    if new_sess is not None:
                        break
                    await asyncio.sleep(0.3)
                made["session_id"] = (new_sess.session_id if new_sess is not None else
                                      tab.current_session.session_id if tab.current_session
                                      else "")
            except Exception as exc:
                # The tab exists: whatever failed after it, the refusal closes it.
                made["error"] = (str(exc).splitlines() or [type(exc).__name__])[0]
                return None
            return new

        def fallback_tab(make):
            """A real iTerm2 tab, made without the API. It places nothing and keeps no chain:
            the app's AppleScript exposes `index` in its dictionary but does not implement it
            (`-1728` on every form, measured on 3.7.0), and the only placement left there
            drives the menu bar through the accessibility layer — a grant, the app brought to
            the front and a focus flicker per move, which is what the API replaced. A tab that
            lands in the wrong place is an agent that runs; a placement bought at that price
            is not. Said out loud rather than assumed — the placement and the chain both."""
            if place.at != "anywhere" and not place.read_back:
                print("spawn: this rung cannot place a tab; the new session lands where the "
                      "terminal puts it, not beside %s."
                      % ("leftmost" if place.at == "first" else place.anchor), file=sys.stderr)
            if chain:
                print("spawn: this rung keeps no chain, so the chain was not updated (the %s "
                      "was skipped)%s." % (chain, "; your workers stay in your own chain"
                                           if chain == "transfer" else ""), file=sys.stderr)
            return make()

        new_tty = served_by("spawn", {
            "api": lambda: run(go),
            "applescript": lambda: fallback_tab(lambda: as_spawn(command)),
        })
        return new_tty, made.get("tab_id", "")

    def rows(self):
        async def rows(iterm2, connection):
            return await list_rows(await iterm2.async_get_app(connection))
        return served_by("list", {"api": lambda: run(rows), "applescript": as_list})

    def screen(self, tty, lines):
        async def go(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            _, _, sess = await find_tab(app, tty)
            if sess is None:
                die("screen: no session found on %s" % tty)
            contents = await sess.async_get_screen_contents()
            drawn = [contents.line(i) for i in range(contents.number_of_lines)]
            shown = screen_lines(line.string for line in drawn)
            if typed_input(shown):
                shown = box_as_typed(shown, [plain_cells(line) for line in drawn])
            return last_lines(shown, lines)
        return run(go)

    def prompt_lines(self, tty):
        async def go(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            _, _, sess = await find_tab(app, tty)
            if sess is None:
                return []
            contents = await sess.async_get_screen_contents()
            return [plain_cells(contents.line(i)) for i in range(contents.number_of_lines)]
        return run(go)

    def close(self, tty, expect):
        async def go(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            _, tab, _ = await find_tab(app, tty)
            await close_session(app, tty, expect)
            return tab.tab_id
        # The AppleScript rung names no tab, so what it closed drops no chain entry.
        return served_by("close", {"api": lambda: run(go),
                                   "applescript": lambda: as_close(tty, expect) and ""})

    def close_made(self, made):
        """By the session's own id, never a tty another session could hold by then. The tab's
        id stands in when the session's could not be read; the tty only when the AppleScript
        rung made the tab, which hands back nothing else, and then seconds after it did.

        The call is wrapped: `run()` catches nothing, and a refusal path that ends on a
        traceback is never an answer — the caller dies with its refusal either way, so a
        close that fails must be SAID, not thrown."""
        session_id = made.get("session_id") or ""
        tab_id = made.get("tab_id") or ""
        tty = made.get("tty") or ""
        if not session_id and not tab_id:
            if not tty:
                return False
            try:
                return bool(as_close(tty, ""))
            except (Exception, SystemExit) as exc:
                print("spawn: the refused session could not be closed: %s"
                      % (str(exc).splitlines() or ["unknown error"])[0], file=sys.stderr)
                return False

        async def go(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            for window in app.windows:
                for tab in window.tabs:
                    hit = [sess for sess in tab.sessions
                           if (session_id and sess.session_id == session_id)
                           or (not session_id and tab.tab_id == tab_id)]
                    if hit:
                        for sess in hit:
                            await sess.async_close(force=True)
                        return True
            return False

        try:
            return bool(run(go))
        except Exception as exc:
            print("spawn: the refused session could not be closed: %s"
                  % (str(exc).splitlines() or ["unknown error"])[0], file=sys.stderr)
            return False

    def owns(self, tty, own):
        async def owned(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            _, tab, _ = await find_tab(app, tty)
            if tab is None:
                return None
            return await move_is_owned(app, tty, own)
        return run(owned)

    def move(self, tty, anchor, right, leftmost):
        async def go(iterm2, connection):
            app = await iterm2.async_get_app(connection)
            win, tab, _ = await find_tab(app, tty)
            if tab is None:
                die("move: no session found on %s" % tty)
            tabs = list(win.tabs)
            if leftmost:
                tabs.remove(tab)
                at = 0
            else:
                target = None
                for i, t in enumerate(tabs):
                    if await tty_of(t) == anchor:
                        target = t
                        break
                if target is None:
                    die("move: no session found on %s" % anchor)
                tabs.remove(tab)
                at = tabs.index(target) + (1 if right else 0)
            tabs.insert(at, tab)
            await win.async_set_tabs(tabs)
            # Re-read the APP, not the window we already hold: both carry a cached tab list,
            # and a reorder read back through either looks like a reorder that never happened
            # — or, worse, reports the position the tab used to have.
            fresh = await iterm2.async_get_app(connection)
            idx, _ = await tab_index_of(fresh, win, tab.tab_id)
            return idx
        return run(go)

    def move_beside(self, tty, anchor, right):
        return served_by("move", {"api": lambda: run(
            lambda iterm2, connection: move_beside(iterm2, connection, tty, anchor, right))})


ITERM = ItermTerminal()


class NoTab:
    """What made a home server whose tab the terminal seam did not make (a wake or an open with
    --no-tab, ORCHESTRATOR_HOME_NO_TAB in a test run, a bench opening): a refusal has its
    server to end and closes nothing in the app."""
    def close_made(self, made):
        return True


NO_TAB = NoTab()


# --- a home session's windows ----------------------------------------------------------
#
# Inside a tmux session the home command marked, an agent is a window of that session, the
# orchestrator sitting in window 0: the operator's tab stays a real terminal, and his agents
# are one keystroke away in the same tab. Every call goes to the caller's own server, the one
# its TMUX names, or to the server the terminal was given, and is answered on the window's own ids: a pane's tty is recycled within a
# minute of a window's death, measured, and a window id is never reused in a server's life.

# The tmux to run, overridable so the suite can stand a recorder in for it.
TMUX_BIN = os.environ.get("ORCHESTRATOR_TMUX") or "tmux"
# Set by the test scripts (tests/e2e-host.sh) to the one directory their tmux sockets live in,
# never by a launch.
TEST_TMUX_ROOT = "ORCHESTRATOR_TEST_TMUX_ROOT"
# A test run opens no tab: one opened by the app or by the graphic session is outside its
# environment, on the operator's screen.
TEST_TAB_REFUSAL = "refused: %s is set, and a test run opens no tab on the screen" % TEST_TMUX_ROOT
# What a test hands the launcher and no launch does: its stand-ins, and the mark node's test
# runner sets. Any one says a test drives this process, whether or not it took a tmux directory.
# ORCHESTRATOR_DRY_RUN is not one: a launch is dry-run by hand too.
TEST_SIGNS = ("ORCHESTRATOR_SELF_TTY", "ORCHESTRATOR_SELF_ID", "ORCHESTRATOR_PS_TABLE",
              "ORCHESTRATOR_CWD_TABLE", "ORCHESTRATOR_HOST_ARGV", "ORCHESTRATOR_HOST_ENV",
              "ORCHESTRATOR_NEW_SESSION_ID", "ORCHESTRATOR_TEST_RUN", "ORCHESTRATOR_TRUST_FILE",
              "NODE_TEST_CONTEXT")
# The word the launcher kills a window with, tmux's own short name: a home server aliases
# kill-window, the name a client sends, to a refusal (home.conf), and no alias covers this one.
# Every tmux reads it, so a server made before the refusal is ended by it too.
KILL_WINDOW = "killw"
# The session option the home command sets on the session it makes.
HOME_MARK = "@orchestrator-home"
# One line per pane, tab-separated; the title is last because the host rewrites it freely.
PANE_FORMAT = "\t".join(("#{session_id}", "#{window_index}", "#{window_id}", "#{pane_id}",
                         "#{pane_tty}", "#{window_name}", "#{pane_title}"))
Pane = collections.namedtuple("Pane", "session index window pane tty name title")


class TmuxError(Exception):
    """A tmux call that never finished: the cause, in words."""


class GuardRefusal(BaseException):
    """The test guard's refusal of a tmux server, its message the reason. Neither a SystemExit
    nor an Exception, which the best-effort readers catch: a refused command exits non-zero."""


def tmux_call(args, env=None, cwd=None):
    """One tmux call, in UTF-8 whatever the caller's locale says: under a C locale tmux
    hands back every byte past ASCII as `_`, the host's activity glyph included, and stores
    a window name given with one the same way (measured). The finished call, or a TmuxError
    saying why tmux could not be run: it timed out, or its binary is absent or not
    runnable. `env` replaces the caller's environment, for a call that starts a server;
    `cwd` is the directory it runs from, which a server it starts keeps for its life."""
    if list(args[:1]) == ["-L"]:
        refuse_server_outside_test(args[1])
    else:
        refuse_callers_server_outside_test()
    try:
        return subprocess.run([TMUX_BIN, "-u"] + list(args), capture_output=True, text=True,
                              timeout=PROBE_TIMEOUT, env=env, cwd=cwd,
                              start_new_session=CHILDREN_APART)
    except subprocess.TimeoutExpired:
        raise TmuxError("timed out after %ds" % PROBE_TIMEOUT)
    except OSError as exc:
        raise TmuxError("%s could not be run (%s)" % (
            TMUX_BIN, "binary absent" if isinstance(exc, FileNotFoundError)
            else exc.strerror or type(exc).__name__))


def tmux_refusal(done):
    """What a finished tmux call that failed said: its last stderr line, else its exit code."""
    lines = [l for l in (done.stderr or "").strip().splitlines() if l.strip()]
    return lines[-1] if lines else "exit %d" % done.returncode


def tmux_out(args, what):
    """What tmux printed for one call, or a death that says what it refused."""
    try:
        done = tmux_call(args)
    except TmuxError as exc:
        die("%s: tmux %s: %s" % (what, args[0], exc))
    if done.returncode < 0:
        # Killed by a signal, the client says nothing of what the server did with the call.
        die("%s: the tmux client of %s was killed by %s, so whether tmux carried it out is not "
            "known: a window it was making may exist, and list shows it"
            % (what, args[0], signal_name(-done.returncode)))
    if done.returncode != 0:
        die("%s: tmux refused %s: %s" % (what, args[0], tmux_refusal(done)))
    return done.stdout


def signal_name(number):
    """A signal's name, or its number when it has none."""
    try:
        return signal.Signals(number).name
    except ValueError:
        return "signal %d" % number


def in_home_session():
    """Whether the caller runs in a session the home command marked, asked of the caller's
    own pane on its own server. A pane outside tmux (no TMUX or TMUX_PANE) and a session the
    operator made by hand are « no »: their spawns stay tabs, exactly as before.

    A caller that IS in a tmux pane and whose tmux cannot answer — a timeout, a refusal, a
    binary gone — is no « no »: the answer is unknown, and a tab spawned on an unknown would
    leave the home session's agents scattered over two terminals. The call is made once more,
    then the launch dies saying why."""
    if not (os.environ.get("TMUX") and os.environ.get("TMUX_PANE")):
        return False
    cause = ""
    for _ in range(2):
        try:
            done = tmux_call(["show", "-qv", "-t", os.environ["TMUX_PANE"], HOME_MARK])
        except TmuxError as exc:
            cause = str(exc)
            continue
        if done.returncode == 0:
            return done.stdout.strip() == "1"
        cause = "refused: %s" % tmux_refusal(done)
    die("tmux: the home session's mark cannot be read from pane %s (%s); no iTerm2 tab is "
        "made in its place" % (os.environ["TMUX_PANE"], cause))


class TmuxTerminal(Terminal):
    """The windows of a home session, the caller's or the given server's. A window goes after the session's last one
    and is never selected, so the operator's view stays where he put it; window 0 is the
    orchestrator's, and is neither placed before nor moved.

    Its own key in `made`: `window`, the tmux id of the window it made."""

    def __init__(self, server=""):
        # `server`: another home server than the caller's, named as -L names it, its session
        # read by name (an auditor's window closed from outside its orchestrator's home).
        self.server = server
        self.socket = server or os.environ.get("TMUX", "").split(",")[0]
        self.pane = HOME_SESSION if server else os.environ.get("TMUX_PANE", "")
        self._session = None

    def on(self, args):
        """`args` aimed at this terminal's server."""
        return (["-L", self.server] if self.server else []) + list(args)

    def stable_id(self, window):
        """A window id qualified by its server: `@1` exists in every server."""
        return "tmux:%s:%s" % (self.socket, window)

    def session(self):
        """The id of the home session: the one the caller's pane is in, or the given server's."""
        if self._session is None:
            found = tmux_out(self.on(["display-message", "-p", "-t", self.pane,
                              "#{session_id}"]), "tmux").strip()
            # An empty id, or one that is no session's, would be passed on as `-t ':'`: the
            # CURRENT session, which is whichever the operator last looked at.
            if not found.startswith("$"):
                die("tmux: the session of pane %s was answered '%s', not a session id"
                    % (self.pane, found))
            self._session = found
        return self._session

    def panes(self, every=False):
        """The home session's panes, or with `every` the whole server's."""
        where = ["-a"] if every else ["-s", "-t", self.session()]
        found, unread = [], []
        listing = tmux_out(self.on(["list-panes"] + where + ["-F", PANE_FORMAT]), "tmux")
        for line in listing.splitlines():
            fields = line.split("\t", 6)
            if len(fields) == 7:
                found.append(Pane(*fields))
            elif line.strip():
                unread.append(line)
        if unread and not found:
            die("tmux: the pane listing cannot be read: %d line(s), none with the %d fields "
                "asked for (first: '%s')" % (len(unread), len(Pane._fields), unread[0]))
        if unread:
            print("tmux: %d line(s) of the pane listing were skipped, not in the %d fields "
                  "asked for (first: '%s')" % (len(unread), len(Pane._fields), unread[0]),
                  file=sys.stderr)
        return found

    def lookup(self, tty):
        """The home session's pane on `tty`, or None."""
        for pane in self.panes():
            if pane.tty == tty:
                return pane
        return None

    def window_of(self, tty, what):
        """The home session's pane on `tty`, or a death that says where the tty is instead:
        a window of another session is not this home session's to read, close or move."""
        pane = self.lookup(tty)
        if pane is not None:
            return pane
        for other in self.panes(every=True):
            if other.tty == tty:
                die("%s: refused: %s is a window of another tmux session (%s), not of this "
                    "home session" % (what, tty, other.session))
        die("%s: no window of this home session runs on %s" % (what, tty))

    def find(self, tty):
        return self.lookup(tty) is not None

    def can_place(self, anchor, side):
        return self.lookup(anchor) is not None

    def owner(self, own):
        return tmux_owner()

    def identity(self, tty, fresh=False):
        pane = self.lookup(tty)
        if pane is None:
            return "", ""
        return "tmux:%s:%s" % (self.socket, pane.pane), self.stable_id(pane.window)

    def chain_state(self, own):
        """`(anchor tty, tab ids to drop)`, checked on the window id, never the tty, like
        the iTerm anchor. A terminal never writes the chain: the drop is the launcher's to
        make (chain_drop), and is None when nothing is to change. Only an entry the caller wrote, whose
        id is a tmux window's and whose window is gone, is dropped: an entry another occupant
        wrote, or one naming an iTerm2 tab, is not this listing's to judge. A listing with
        no pane in it proves nothing, and drops nothing."""
        panes = self.panes()
        live = {}
        for pane in panes:
            live.setdefault(self.stable_id(pane.window), pane.tty)
        owner = self.owner(own)
        entries = chain_read(own)
        mine = chain_owned(entries, owner)

        def gone(entry):
            # A window of another server is not in this listing, and may well be open there.
            return (entry in mine and entry["tab_id"].startswith("tmux:%s:" % self.socket)
                    and entry["tab_id"] not in live)
        kept = [e for e in entries if not gone(e)] if panes else entries
        anchor = None
        for entry in reversed(chain_owned(kept, owner)):
            if entry["tab_id"] in live:
                anchor = live[entry["tab_id"]]
                break
        return anchor, ({e["tab_id"] for e in entries if gone(e)} if len(kept) != len(entries) else None)

    def create(self, command, title, place, chain, made):
        # Named with -n: unnamed, tmux renames the window after the program it runs, which
        # reads the host's version number. -d: the operator's window stays the current one.
        if place.at == "first" or (place.at == "beside" and place.side == "left"):
            print("spawn: a window of a home session goes after the session's last window; the "
                  "new session is not placed %s." % ("first" if place.at == "first" else
                                                     "left of %s" % place.anchor),
                  file=sys.stderr)
        # `{end}` is the session's highest-index window: -a places the new one right after it,
        # so it goes after the orchestrator's and every agent's, whatever index a closed window
        # left free.
        out = tmux_out(self.on(["new-window", "-d", "-a", "-t", self.session() + ":{end}", "-n",
                                title, "-P", "-F", "#{window_id} #{pane_id} #{pane_tty}",
                                command]), "spawn")
        fields = out.split()
        if len(fields) != 3:
            # A window whose id was answered exists, whatever else was: killed before the
            # death, so a refusal leaves no window running a session nobody will start.
            if fields and fields[0].startswith("@"):
                try:
                    done = tmux_call(self.on([KILL_WINDOW, "-t", fields[0]]))
                    killed = done.returncode == 0
                except TmuxError:
                    killed = False
                # Kept for a rotation's line, which the death below leaves to name it.
                made.update(window=fields[0], window_killed=killed)
                print("spawn: the window %s %s" % (fields[0], "was killed" if killed else
                                                   "could not be killed"), file=sys.stderr)
            die("spawn: tmux made a window and answered '%s', not its ids and tty"
                % out.strip())
        window, _, tty = fields
        made.update(window=window, tab_id=self.stable_id(window), tty=tty)
        return tty, made["tab_id"]

    def rows(self):
        own = self_tty() or ""
        panes = self.panes()
        return [row_for(1, int(p.index), p.tty, p.title, session_name_on(p.tty),
                        bool(own) and p.tty == own, False) for p in panes] + \
            orphan_lines([("w1/t%s" % p.index, p.tty, self.stable_id(p.window)) for p in panes])

    def screen(self, tty, lines):
        pane = self.window_of(tty, "screen")
        capture = self.on(["capture-pane", "-p", "-t", pane.pane, "-S", "-%d" % max(lines, 0)])
        shown = tmux_out(capture, "screen").split("\n")
        if typed_input(shown):
            # A box holding text: read again with its styles, which tell a suggestion from typing.
            styled = tmux_out(capture + ["-e"], "screen")
            shown = box_as_typed(ESCAPE.sub("", styled).split("\n"), unfaint(styled).split("\n"))
        return last_lines([l.rstrip() for l in shown], lines)

    def prompt_lines(self, tty):
        pane = self.lookup(tty)
        return captured(pane.pane, self.server) if pane else []

    def close_refusals(self, what, tty, expect):
        """What a close of the window on `tty` refuses, read before anything is killed or
        spawned, and the window when nothing is refused. `what` names the command that
        speaks: a rotation reads it before its spawn, so a refusal leaves no replacement.

        Guarded on the window's name, fixed at its making, rather than on a title the host
        rewrites as it works. Window 0 is the orchestrator's place: only a takeover puts a
        successor there, so a close of it is refused."""
        pane = self.window_of(tty, what)
        # In a server made for the agents of a session in no home, window 0 is the first agent.
        if pane.index == "0" and not os.path.basename(self.socket).startswith(AGENTS_SOCKET_PREFIX):
            refuse_window_zero(what, tty, pane.name)
        if expect and stable_title(expect) not in stable_title(pane.name):
            die("%s: refused: the window on %s is named '%s', which does not contain '%s'"
                % (what, tty, pane.name, expect))
        return pane

    def close(self, tty, expect):
        pane = self.close_refusals("close", tty, expect)
        KILL_SENT.add(tty)
        self.kill(pane.window, "close")
        return self.stable_id(pane.window)

    def kill(self, window, what):
        """Kill a window by its id. A window tmux cannot find is already closed, which is
        what was asked; any other refusal dies with its message."""
        try:
            done = tmux_call(self.on([KILL_WINDOW, "-t", window]))
        except TmuxError as exc:
            die("%s: tmux kill-window: %s" % (what, exc))
        if done.returncode == 0:
            return
        refusal = tmux_refusal(done)
        if "can't find window" in refusal:
            print("%s: window %s was already gone" % (what, window), file=sys.stderr)
            return
        die("%s: tmux refused kill-window: %s" % (what, refusal))

    def survives(self, stable_id):
        """Whether the window is still in the server's panes: the proof a close is made on,
        a pane's tty being recycled within a minute of a window's death."""
        def read():
            return any(self.stable_id(p.window) == stable_id for p in self.panes(every=True))
        if not self.server:
            return read()
        # The close of another server's last window ends it: nothing answers, and nothing survives.
        try:
            return home_answers(self.server) and quietly(read)
        except Unread as exc:
            # A server that was ending when it was asked.
            if home_answers(self.server):
                die("close: %s" % exc)
            return False

    def close_made(self, made):
        """By the window's own id, never a tty another window could hold by then."""
        window = made.get("window") or ""
        if not window:
            return False
        try:
            self.kill(window, "spawn")
        except SystemExit:
            print("spawn: the refused session's window %s could not be killed" % window,
                  file=sys.stderr)
            return False
        return True

    def owns(self, tty, own):
        # A tty no window of this session runs on is not None here: the death says where it
        # is instead, another session's window or none at all.
        pane = self.window_of(tty, "move")
        if tty == own:
            return True
        mine = {e["tab_id"] for e in chain_owned(chain_read(own), self.owner(own))}
        return self.stable_id(pane.window) in mine

    def move(self, tty, anchor, right, leftmost):
        """Before or after the anchor's window, the session's indexes closed up after; -d
        keeps the operator's window current, which a bare move takes (measured)."""
        source = self.window_of(tty, "move")
        if source.index == "0":
            die("move: refused: the window on %s is window 0, the orchestrator's, and it is "
                "not moved" % tty)
        if leftmost:
            die("move: refused: the first place of a home session is window 0, and window 0 "
                "is the orchestrator's")
        target = self.window_of(anchor, "move")
        if target.index == "0" and not right:
            die("move: refused: window 0 is the orchestrator's: nothing is placed before it")
        # On this terminal's server: window ids are the same in every server, and a move run on
        # the caller's would reorder its own windows.
        tmux_out(self.on(["move-window", "-d", "-a" if right else "-b", "-s", source.window,
                          "-t", target.window]), "move")
        try:
            tmux_out(self.on(["move-window", "-r", "-t", self.session()]), "move")
        except SystemExit:
            die("move: the window %s was already moved %s %s, but the session's indexes could "
                "not be closed up after it" % (source.window, "after" if right else "before",
                                                target.window))
        for pane in self.panes():
            if pane.window == source.window:
                return int(pane.index)
        die("move: the window %s was moved %s %s, and is no longer in the session's listing"
            % (source.window, "after" if right else "before", target.window))

    def move_beside(self, tty, anchor, right):
        self.move(tty, anchor, right, False)


class AgentsHome(TmuxTerminal):
    """The windows of the server that holds the agents of a session in no home session, driven
    from outside it: by that session, whose own tab is the app's, or by any session that names
    one of its windows. The chain entries are the launching session's, under the owner the app
    gives its tab."""

    def __init__(self, server):
        super().__init__(server)
        self._owners = {}
        # One id from inside and from outside: the one the module looks a launched session up by.
        self.socket = socket_inside(server)

    def owner(self, own):
        if own not in self._owners:
            self._owners[own] = tmux_owner() or ITERM.owner(own)
        return self._owners[own]

    def chain_state(self, own):
        # A caller the app cannot name owns no entry: none is read as its own, none dropped.
        return super().chain_state(own) if self.owner(own) else (None, None)

    def can_place(self, anchor, side):
        # A window goes after the server's last one, whatever tab the caller sits in.
        return True

    def create(self, command, title, place, chain, made):
        made["terminal"] = self
        return super().create(command, title, Place("anywhere", "", place.side, False), chain,
                              made)


def drop_ended_agents(own):
    """Take off the chain of `own` the entries naming a window of an agents' server that no
    longer answers: its windows ended with it, and a server started again under the same name
    counts its windows from the same id. One that answers keeps its entries, whichever session
    id of this tab it was started under."""
    answers, gone = {}, set()
    for entry in chain_read(own):
        found = re.match(r"tmux:(?:.*/)?(%s[0-9A-Za-z]+):@\d+$" % AGENTS_SOCKET_PREFIX,
                         entry["tab_id"])
        if not found:
            continue
        if found.group(1) not in answers:
            answers[found.group(1)] = home_answers(found.group(1))
        if not answers[found.group(1)]:
            gone.add(entry["tab_id"])
    chain_drop(own, gone)


def start_agents_home(socket, title, cwd, command, tab_title, place):
    """Start the agents' server `socket` with `command` in window 0 and open the one tab that
    shows it, titled `tab_title` whatever window is looked at: the tty of window 0. None when
    another launch of the same session started the server meanwhile (tmux refuses a session that
    exists), which the caller adds a window to; "" when the server or its tab could not be made,
    said, the server ended, and the caller opens a tab as before. A tmux that fails blocks no
    launch."""
    try:
        tty = quietly(lambda: make_home(socket, title, cwd, command, "spawn"))
    except Unread as exc:
        if "duplicate session" in str(exc) and home_answers(socket):
            return None
        # A start that died after its new-session left the agent in window 0, shown by no tab.
        kill_home(socket)
        print("spawn: the agents' server %s could not be started (%s): this agent opens as a "
              "tab" % (socket, exc), file=sys.stderr)
        return ""
    try:
        # home.conf titles the tab after the pane looked at: this tab is the server's.
        quietly(lambda: tmux_out(["-L", socket, "set-option", "-g", "set-titles-string",
                                  tab_title.replace("#", "##")], "spawn"))
        tab_tty, _ = quietly(lambda: open_home_tab(socket, tab_title, place.anchor, "spawn",
                                                   place))
    except Unread as exc:
        # The tab's own failure ended the server already; the title's did not.
        kill_home(socket)
        print("spawn: the tab of the agents' server %s could not be opened (%s): the server "
              "was ended and this agent opens as a tab" % (socket, exc), file=sys.stderr)
        return ""
    print("spawn: agents' server %s, window 0 on %s, shown in the tab on %s"
          % (socket, tty, tab_tty), file=sys.stderr)
    return tty


def agents_tab_title(own):
    """The title of the tab that shows a session's agents: the session's name after « Agents: »."""
    name = (session_name_on(own) if own else "") or ""
    return "Agents: %s" % name if name and name != UNREADABLE_NAME else "Agents"


_chosen = {}


def terminal(agent=True):
    """The terminal this launcher drives, chosen by the caller; `terminal_for` chooses by a tty.

    A caller in a home session gets its windows; any other gets iTerm2. Only an agent's
    spawn and a successor are windows (`agent` True): the successor takes the predecessor's
    window 0 in the same session, where its agents are. A woken or opened orchestrator, and an
    auditor of no home, start in a home session of their own, shown by a tab (`agent` False). The
    mark is read once per run."""
    if not agent:
        return ITERM
    if "terminal" not in _chosen:
        _chosen["terminal"] = TmuxTerminal() if in_home_session() else ITERM
    return _chosen["terminal"]


def terminal_for(tty):
    """The terminal a command that names a tty acts on: found by the target, not by the
    caller. A home caller still has iTerm2 tabs it did not make as windows — the
    coordinator's, an auditor's, a woken orchestrator's — and a close, a read or a move of
    one goes to the app, as before. A tty that is a pane of the caller's own server is a
    window, and so is an auditor's window of any home server, and for a close or a screen that
    of a session of no role, or an agent's by a caller in no tmux; any other tty is a tab."""
    chosen = terminal()
    if isinstance(chosen, TmuxTerminal):
        if any(p.tty == tty for p in chosen.panes(every=True)):
            return chosen
        chosen = ITERM
    # An auditor's window in another home server than the caller's, or one closed or read by its
    # name: that server's windows.
    server, audit, _ = home_window_home(tty)
    if server and (audit or found_by_name(tty)):
        home = TmuxTerminal(server)
        if not audit:
            # An agent's window is in a chain, under the id a session inside its server gave it.
            home.socket = socket_inside(server)
        return home
    # An agent of a session in no home: a window of that session's agents' server.
    server = agents_home_of(tty)
    return AgentsHome(server) if server else chosen


def orchestrator_outside_home(own, named):
    """The name of the orchestrator the caller is, when it runs outside a home session; ""
    for any other caller. Read on the host session on the caller's own tty: an operator's
    plain shell has none, and keeps its tabs. Its name reads « Orch: », or, before the rename
    asked at its start is taken at the turn's end, the orchestrator `named` by --orchestrator
    reads « Orch: » or no role at all (the session's own former name) while the session
    carries no role name of its own. A coordinator, an auditor or an agent is never one,
    whatever it names."""
    if not own or host_cli_on(own) is None or os.environ.get("ORCHESTRATOR_AUDITOR") == "1":
        return ""
    caller = session_name_on(own) or ""
    if caller == UNREADABLE_NAME:
        caller = ""
    role = title_role(caller)
    if role == ORCH:
        return caller
    if role or registered_coord_on(own):
        return ""
    named = re.sub(r" \[[0-9A-Za-z]+\]\Z", "", current_name(named.strip()))
    return named if title_role(named) in (ORCH, "") else ""


def refuse_window_zero(what, tty, name):
    """The refusal of a close or a rotation of window 0 of a home session, said before anything
    is killed or spawned: only a takeover puts a successor at index 0, and it is named."""
    die("%s: refused: the window on %s is window 0, the orchestrator's place in this home "
        "session: a successor takes it with takeover --tty %s --expect-title %s, which also "
        "puts its own window at index 0" % (what, tty, shlex.quote(tty), shlex.quote(name)))


# --- the orchestrator's home session ------------------------------------------------

# Read by home servers alone, through -f: the operator's own tmux setup is never touched.
HOME_CONF = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                                          "tmux", "home.conf"))
HOME_SESSION = "home"
# One server per orchestrator, named after its session id: a server's death ends one
# orchestration and its agents, never every orchestration of the machine.
HOME_SOCKET_PREFIX = "orch-"
LAUNCHER_SH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "iterm-agent.sh")
# How long window 0 waits for the session it resumes to end in its old place.
HOME_WAIT = int(os.environ.get("ORCHESTRATOR_HOME_WAIT", "120"))
# What a home server is started with: the operator's own variables, never the caller's whole
# environment, which is a host's (a session's id, its nesting marks) and would pass to every
# window of the server.
HOME_ENV_KEPT = ("HOME", "USER", "LOGNAME", "PATH", "SHELL", "LANG", "LC_ALL", "LC_CTYPE",
                 "TMPDIR", "TMUX_TMPDIR", "CLAUDE_CONFIG_DIR")
# The host's variables of a session's identity and nesting (its id, its messaging socket and
# token, its bridge, its children's notes), named one by one: the operator's own configuration
# under the same prefix (a provider switch, a token) is never in it. The one list the two kinds
# of launch read: a home server is started without them (`home_env`), and a plain tab, opened in
# an app that may have been started from a session and so carries them, has them unset by its
# launch line (`nesting_unset`): a session launched there took itself for that session's child
# and wrote no transcript (row 451). The account's CLAUDE_CONFIG_DIR is kept, by the list above.
NESTING_ENV = ("CLAUDECODE", "CLAUDE_PID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION",
               "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_BRIDGE_SESSION_ID",
               "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
               "CLAUDE_CODE_SESSION_ATTENDED")


def nesting_unset():
    """The shell words that unset the variables of `NESTING_ENV` in the tab's own environment,
    which is the app's and not the caller's."""
    return "unset " + " ".join(NESTING_ENV)


# The suite's stand-ins: a test's, never a home server's.
HOME_ENV_DROPPED = ("ORCHESTRATOR_DRY_RUN", "ORCHESTRATOR_SELF_TTY", "ORCHESTRATOR_SELF_ID",
                    "ORCHESTRATOR_PS_TABLE", "ORCHESTRATOR_CWD_TABLE", "ORCHESTRATOR_HOST_ARGV",
                    "ORCHESTRATOR_HOST_ENV",
                    "ORCHESTRATOR_HOME_NO_TAB", "ORCHESTRATOR_NEW_SESSION_ID",
                    "ORCHESTRATOR_TEST_RUN")
# Set by the suite and by the live test script, never by a launch: ORCHESTRATOR_HOME_NO_TAB
# is honoured only beside it. Left in a shell alone, it would move an orchestrator into a
# server no tab shows.
TEST_MARK = "ORCHESTRATOR_TEST_RUN"
_no_tab_said = []
# A wake or an open asked with --no-tab: the launch of an orchestrator on a machine nobody sits
# at, run there over ssh, where the app answers no script. Its home server is made first, then
# its tab from the graphic session (graphic_home_tab); the view of it opens from the operator's machine.
_no_tab_asked = []


def home_no_tab():
    """Whether a move, a wake or an open makes its server before any tab: asked on the line
    (`spawn --wake --no-tab`, whose tab the graphic session then opens), or by ORCHESTRATOR_HOME_NO_TAB, allowed by the test marker. The
    variable without the marker is ignored, with one line on stderr."""
    if _no_tab_asked:
        return True
    if not os.environ.get("ORCHESTRATOR_HOME_NO_TAB"):
        return False
    if os.environ.get(TEST_MARK):
        return True
    if not _no_tab_said:
        _no_tab_said.append(True)
        print("home: ORCHESTRATOR_HOME_NO_TAB is ignored: it is honoured only in a test run "
              "(%s set); a tab will show the home server" % TEST_MARK, file=sys.stderr)
    return False
# The host's options, by what each takes, for the resume of a running session: its launch is
# replayed, less what named the conversation or its first prompt. An option this table does
# not know refuses the move: replayed blind, it could swallow the resume's own words.
HOST_ONE_VALUE = {
    "--agent", "--agents", "--append-system-prompt", "--append-system-prompt-file",
    "--autocompact", "--debug-file", "--effort", "--fallback-model", "--input-format",
    "--json-schema", "--max-budget-usd", "--model", "--output-format", "--permission-mode",
    "--permission-prompts", "--permission-prompt-tool", "--plugin-dir", "--plugin-url",
    "--remote-control-session-name-prefix", "--setting-sources", "--settings",
    "--system-prompt", "--system-prompt-file", "--system-prompt-snapshot"}
HOST_MANY_VALUES = {"--add-dir", "--allowedTools", "--allowed-tools", "--disallowedTools",
                    "--disallowed-tools", "--mcp-config", "--tools", "--betas", "--file"}
HOST_OPTIONAL_VALUE = {"--remote-control", "--debug", "-d", "--prompt-suggestions"}
HOST_FLAGS = {"--allow-dangerously-skip-permissions", "--dangerously-skip-permissions",
              "--strict-mcp-config", "--verbose", "--ide", "--chrome", "--no-chrome",
              "--ax-screen-reader", "--brief", "--disable-slash-commands",
              "--exclude-dynamic-system-prompt-sections", "--forward-subagent-text",
              "--include-hook-events", "--include-partial-messages", "--restricted",
              "--safe-mode", "--bare"}
# Dropped, the resume naming the conversation and the name itself.
HOST_DROPPED_ONE = {"--name", "-n", "--session-id"}
HOST_DROPPED_OPTIONAL = {"--resume", "-r"}
HOST_DROPPED_FLAGS = {"--continue", "-c", "--fork-session"}
# A session started so has no terminal of its own to move, or a place the move would lose.
HOST_REFUSED = {"-p", "--print", "--bg", "--background", "--cloud", "--desktop", "--tmux",
                "--worktree", "-w", "--teleport", "--from-pr", "--environment",
                "--no-session-persistence"}


PLUGIN_ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                                            "..", ".."))


def plugin_path(path):
    """A path of the plugin's, as the plugin's root reads it: the same on every machine."""
    return os.path.relpath(path, PLUGIN_ROOT)


def home_socket(session_id):
    """The home server's socket name: the orchestrator's session id, its first characters."""
    return HOME_SOCKET_PREFIX + re.sub(r"[^0-9A-Za-z]", "", session_id)[:8]


# Where launchd keeps the ssh agent's socket of the user's login, on the systems that have one.
AGENT_SOCKETS = ("/var/run/com.apple.launchd.*/Listeners", "/private/tmp/com.apple.launchd.*/Listeners")


def agent_socket(env=None, patterns=AGENT_SOCKETS):
    """The socket of the ssh agent the windows of a home server reach, or "": the launcher's
    own, unless it runs over ssh, whose agent is forwarded and ends with that connection; else
    the newest one launchd keeps for this user's login."""
    env = os.environ if env is None else env
    own = env.get("SSH_AUTH_SOCK", "")
    if own and not env.get("SSH_CONNECTION") and os.path.exists(own):
        return own
    found = []
    for pattern in patterns:
        for path in glob.glob(pattern):
            try:
                made = os.stat(path)
            except OSError:
                continue
            if made.st_uid == os.getuid():
                found.append((made.st_mtime, path))
    return max(found)[1] if found else ""


def home_env():
    """The environment a home server starts with, and so every window it makes: the
    operator's own variables, the ssh agent of his login and this plugin's settings, the suite's
    stand-ins left out."""
    env = {k: v for k, v in os.environ.items()
           if k not in NESTING_ENV
           and (k in HOME_ENV_KEPT or (k.startswith("ORCHESTRATOR_") and k not in HOME_ENV_DROPPED))}
    env["TERM"] = "xterm-256color"
    agent = agent_socket()
    if agent:
        env["SSH_AUTH_SOCK"] = agent
    return env


def resume_words(args, session_id, name, prompt):
    """The words that resume `session_id` under `name` with `prompt`, from the words its
    running process was started with (`args`, its program left out): the same options, the
    model, the effort, the mode, the settings and the servers among them, less what named a
    conversation or carried a first prompt. Raises ValueError naming an option it cannot
    replay."""
    kept, i = [], 0
    while i < len(args):
        word = args[i]
        i += 1
        if not word.startswith("-") or word == "-":
            continue  # the first prompt: the conversation holds it already
        option, eq, _ = word.partition("=")
        if option in HOST_REFUSED:
            raise ValueError("the session was started with %s, which a home session does not "
                             "replay" % option)
        if option in HOST_DROPPED_FLAGS:
            continue
        if option in HOST_DROPPED_ONE or option in HOST_DROPPED_OPTIONAL:
            if not eq and i < len(args) and (option in HOST_DROPPED_ONE
                                              or not args[i].startswith("-")):
                i += 1
            continue
        if option in HOST_FLAGS:
            kept.append(word)
        elif option in HOST_ONE_VALUE:
            kept.append(word)
            if not eq:
                if i >= len(args):
                    raise ValueError("%s has no value" % option)
                kept.append(args[i])
                i += 1
        elif option in HOST_OPTIONAL_VALUE:
            kept.append(word)
            if not eq and i < len(args) and not args[i].startswith("-"):
                kept.append(args[i])
                i += 1
        elif option in HOST_MANY_VALUES:
            kept.append(word)
            while not eq and i < len(args) and not args[i].startswith("-"):
                kept.append(args[i])
                i += 1
        else:
            raise ValueError("the session was started with %s, an option the move does not "
                             "know how to replay" % option)
    return kept + ["--resume", session_id] + ([prompt] if prompt else []) + ["--name", name]


def with_pair(words, model, effort):
    """`words` with every `--model` and `--effort` they carry replaced by `model` and `effort`,
    typed first."""
    kept, i = [], 0
    while i < len(words):
        option, eq, _ = words[i].partition("=")
        if option in ("--model", "--effort"):
            i += 1 if eq else 2
            continue
        kept.append(words[i])
        i += 1
    return ["--model", model, "--effort", effort] + kept


def remote_control_due(name, had, tty):
    """Whether a session started again comes up under remote control: one that had it (`had`, the
    `bridgeSessionId` of the host's record), a coordinator, an orchestrator, an auditor, and a
    primary session of no role. A session of no role is secondary, an agent of the session that
    launched it, where it was launched: a window past window 0 of a home server, or a window of
    an agents' server. One whose tty is not known is taken for an agent."""
    role = title_role(name or "")
    if had or role in (ORCH, COORD, AUDIT):
        return True
    return not (role or not tty or home_window_home(tty)[0] or agents_home_of(tty))


def with_remote_control(words, name):
    """`words` with `--remote-control`, last under `name` when they carry none, and with no
    `remoteControlAtStartup` in a `--settings` they carry inline: the host takes the flag or the
    setting, never both."""
    kept, i, flagged = [], 0, False
    while i < len(words):
        option, eq, value = words[i].partition("=")
        flagged = flagged or option == "--remote-control"
        if option == "--settings" and not eq and i + 1 < len(words):
            value, i = words[i + 1], i + 1
        if option == "--settings":
            try:
                settings = json.loads(value)
            except ValueError:
                settings = None
            if isinstance(settings, dict) and "remoteControlAtStartup" in settings:
                del settings["remoteControlAtStartup"]
                value = json.dumps(settings, separators=(",", ":"))
            kept += ["--settings", value]
        else:
            kept.append(words[i])
        i += 1
    return kept if flagged else kept + ["--remote-control", name]


def host_argv(pid):
    """The words the process `pid` was started with, its program first, read from the kernel
    (`ps` joins them with spaces, and a value holding one could not be told from two), or
    None. ORCHESTRATOR_HOST_ARGV, a JSON list, stands in for the suite."""
    stand_in = os.environ.get("ORCHESTRATOR_HOST_ARGV")
    if stand_in:
        return json.loads(stand_in)
    words, _ = kernel_procargs(pid)
    return words


def kernel_procargs(pid):
    """`(words, environment)` of the process `pid` as the kernel holds them, the environment a
    list of `NAME=value` strings, or `(None, None)` where they cannot be read."""
    if sys.platform != "darwin":
        return None, None
    import ctypes
    import ctypes.util
    libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
    ctl_kern, kern_argmax, kern_procargs2 = 1, 8, 49
    argmax = ctypes.c_int(0)
    size = ctypes.c_size_t(ctypes.sizeof(argmax))
    if libc.sysctl((ctypes.c_int * 2)(ctl_kern, kern_argmax), 2, ctypes.byref(argmax),
                   ctypes.byref(size), None, 0) != 0:
        return None, None
    buf = ctypes.create_string_buffer(argmax.value)
    size = ctypes.c_size_t(argmax.value)
    if libc.sysctl((ctypes.c_int * 3)(ctl_kern, kern_procargs2, int(pid)), 3, buf,
                   ctypes.byref(size), None, 0) != 0:
        return None, None
    raw = buf.raw[:size.value]
    argc = int.from_bytes(raw[:4], sys.byteorder)
    # The executable's path, its padding, then the words, then the environment.
    _, _, rest = raw[4:].partition(b"\0")
    fields = rest.lstrip(b"\0").split(b"\0")
    words = [w.decode("utf-8", "replace") for w in fields[:argc]]
    environment = [w.decode("utf-8", "replace") for w in fields[argc:] if w]
    return (words, environment) if len(words) == argc else (None, None)


def host_environment(pid):
    """The environment of the process `pid`, a list of `NAME=value`, or None where it cannot be
    read. ORCHESTRATOR_HOST_ENV, a JSON list, stands in for the suite."""
    stand_in = os.environ.get("ORCHESTRATOR_HOST_ENV")
    if stand_in is not None:
        return json.loads(stand_in)
    return kernel_procargs(pid)[1]


def session_record(session_id):
    """`(pid, record)` of the running process the host registered for `session_id`, or
    (None, None)."""
    folder = os.path.join(host_config_dir(), "sessions")
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return None, None
    for entry in names:
        pid = entry[:-len(".json")] if entry.endswith(".json") else ""
        record = host_registry(pid)
        if not record or record.get("sessionId") != session_id:
            continue
        try:
            os.kill(int(pid), 0)
        except (OSError, ValueError):
            continue
        return pid, record
    return None, None


def tmux_on(socket, args, what):
    """One call to the home server `socket`: what it printed, or a death saying what tmux
    refused."""
    return tmux_out(["-L", socket] + list(args), what)


# How long a home server started by a job of the graphic session is waited for.
GRAPHIC_START = 15


def graphic_job(name, argv, env, ready, wait):
    """Run `argv` once as a launchd job of this user's graphic session, then remove the job:
    what a launch over ssh cannot do from the ssh session (read the keychain, open a tab of the
    app). `ready` is polled for `wait` seconds. `(ready, what the job wrote)`; a TmuxError when
    no job can start there, nobody being logged in at the machine's screen. A tab's job is refused
    in a test run (TEST_TAB_REFUSAL)."""
    if name.startswith("tab.") and os.environ.get(TEST_TMUX_ROOT):
        raise TmuxError(TEST_TAB_REFUSAL)
    import plistlib
    domain = "gui/%d" % os.getuid()
    label = "orchestrator.%s" % name
    plist, said = state_file_path("job", name, "plist"), state_file_path("job", name, "err")
    os.makedirs(os.path.dirname(plist), exist_ok=True)
    with open(plist, "wb") as fh:
        plistlib.dump({"Label": label, "RunAtLoad": True, "AbandonProcessGroup": True,
                       "ProgramArguments": list(argv), "EnvironmentVariables": env,
                       "StandardErrorPath": said, "StandardOutPath": said}, fh)
    try:
        try:
            loaded = subprocess.run(["launchctl", "bootstrap", domain, plist],
                                    capture_output=True, text=True, timeout=PROBE_TIMEOUT)
        except (subprocess.TimeoutExpired, OSError) as exc:
            raise TmuxError("launchctl could not be run (%s)" % type(exc).__name__)
        if loaded.returncode != 0:
            raise TmuxError("no job could be started in this user's graphic session (launchctl "
                            "bootstrap %s: %s): nobody is logged in at this machine's screen"
                            % (domain, tmux_refusal(loaded)))
        deadline, up = time.time() + wait, False
        while not up and time.time() < deadline:
            up = ready()
            if not up:
                time.sleep(0.3)
        subprocess.run(["launchctl", "bootout", "%s/%s" % (domain, label)],
                       capture_output=True, text=True, timeout=PROBE_TIMEOUT)
        try:
            with open(said, errors="replace") as fh:
                words = fh.read()
        except OSError:
            words = ""
        return up, words
    finally:
        for path in (plist, said):
            try:
                os.remove(path)
            except OSError:
                pass


def graphic_new_session(socket, args, env):
    """Start the home server `socket` from this user's graphic session, for a launch run over
    ssh. A server started in the ssh session reads no keychain, and its host comes up logged
    out (measured 2026-12-01: « Not logged in », the same account logged in from a job of
    `gui/<uid>`). The server the job started stays. The finished call, as `tmux_call` gives
    one, or a TmuxError."""
    import shutil
    refuse_server_outside_test(socket)
    # A server already there is tmux's own refusal on the direct path; here it would answer the
    # wait below in place of the one asked for (a paused orchestrator whose server was never
    # ended), so it is said first, in tmux's words.
    if tmux_call(["-L", socket, "has-session", "-t", HOME_SESSION]).returncode == 0:
        return subprocess.CompletedProcess(args, 1, "", "duplicate session: %s" % HOME_SESSION)
    try:
        up, words = graphic_job(
            "home.%s" % socket, [shutil.which(TMUX_BIN) or TMUX_BIN, "-u"] + list(args), env,
            lambda: tmux_call(["-L", socket, "has-session", "-t", HOME_SESSION]).returncode == 0,
            GRAPHIC_START)
    except TmuxError as exc:
        raise TmuxError("%s, and a server started over ssh reads no keychain, so its host would "
                        "come up logged out" % exc)
    return subprocess.CompletedProcess(args, 0 if up else 1, "", words if words.strip() else
                                       "the server did not come up in %ds" % GRAPHIC_START)


# The directory a home server is started from. A tmux server keeps the directory it was started
# in for its life, and once that directory is deleted it ignores every later `-c`: each new
# window's shell fails « getcwd: cannot access parent directories » and no agent starts (seen
# 2026-12-02 on orch-9e913b6e, started from a checkout deleted after). The home directory stays.
SERVER_CWD = os.path.expanduser("~")


def make_home(socket, title, cwd, program, what):
    """Start the home server `socket` with its session, window 0 named `title` running
    `program` in `cwd`; the tty of window 0. A server already there is refused by tmux
    itself (its session already exists), and the death says so. A home no tab shows, made
    over ssh, starts from the graphic session (`graphic_new_session`)."""
    argv = ["-L", socket, "-f", HOME_CONF, "new-session", "-d", "-s",
            HOME_SESSION, "-n", title, "-c", cwd, program]
    try:
        done = (graphic_new_session(socket, argv, home_env())
                if _no_tab_asked and os.environ.get("SSH_CONNECTION")
                else tmux_call(argv, env=home_env(), cwd=SERVER_CWD))
    except TmuxError as exc:
        die("%s: tmux new-session: %s" % (what, exc))
    if done.returncode != 0:
        die("%s: tmux refused to start the home server %s: %s"
            % (what, socket, tmux_refusal(done)))
    tty = tmux_on(socket, ["display-message", "-p", "-t", HOME_SESSION + ":0",
                           "#{pane_tty}"], what).strip()
    if not tty.startswith("/dev/"):
        die("%s: the home server %s answered '%s' for window 0's tty; %s"
            % (what, socket, tty, ended_clause(socket)))
    if os.environ.get(NO_VIEW_VAR):
        try:
            marked = tmux_call(["-L", socket, "set-option", "-s", NO_VIEW_OPTION, "on"])
            refusal = tmux_refusal(marked) if marked.returncode != 0 else ""
        except TmuxError as exc:
            refusal = str(exc)
        if refusal:
            print("%s: the home server %s could not be marked as launched for a proof (%s): the "
                  "coordinator's machine may open a view of it" % (what, socket, refusal),
                  file=sys.stderr)
    return tty


# A home server launched for a proof, ORCHESTRATOR_NO_VIEW set on its launch line: marked by this
# server option, which the coordinator's machine reads before it opens a view (remote-view.ts
# checkArgv) and opens none of it. Seen 2026-12-02: each server of a proof run on mini-tech2 opened,
# then closed, a view tab on the operator's screen.
NO_VIEW_VAR = "ORCHESTRATOR_NO_VIEW"
NO_VIEW_OPTION = "@no-view"


# How long the watcher waits for a server that is not there yet before it gives up: a server
# is up by the time its watcher starts.
HOME_WATCH_UP = 3


def home_end_marker(socket):
    """The file a launcher command leaves before it ends the home server `socket`: the
    server's watcher then knows the end was traced by that command and says nothing."""
    return os.path.join(DATA_DIR, "home-ended", socket)


def trace_home(socket, ended, cause, tty):
    """One dated line in close.log for an end of a home server, or of its window 0: what
    ended, on which socket, from which cause, on which tty."""
    close_log("home", "%s %s ended: cause=%s tty=%s" % (ended, socket, cause, tty or "-"),
              echo=False)


def unmark_home(socket):
    """Take back the file `kill_watched_home` left: the server was not ended, so its watcher
    still has an end to say."""
    try:
        os.remove(home_end_marker(socket))
    except OSError:
        pass


def trace_home_unproved(socket, cause, why, tty):
    """One dated line for an end of a home server that was asked and not proved: the kill went
    out, and what was left to see says why the end cannot be called done."""
    close_log("home", "server %s end not proved: cause=%s tty=%s (%s)"
              % (socket, cause, tty or "-", why), echo=False)


def in_test_run():
    """Whether a test drives this process: its tmux directory's marker, or one of TEST_SIGNS."""
    return any(os.environ.get(name) for name in (TEST_TMUX_ROOT,) + TEST_SIGNS)


def refuse_socket_outside_test(path, placed, source):
    """In a test run, refuse the socket file `path` outside the marked directory (TEST_TMUX_ROOT)
    and, with no marker, in tmux's default directory, the user's. `placed` is false for a path no
    variable led to, refused whatever it reads; `source` says which variable did, and its value."""
    root = os.environ.get(TEST_TMUX_ROOT)
    if root:
        if not (placed and under(os.path.realpath(root), os.path.realpath(path))):
            why = ("tmux: refused: this test run's sockets live under %s=%s, and %s is outside "
                   "it (%s)" % (TEST_TMUX_ROOT, root, path, source))
            raise GuardRefusal(why)
    elif in_test_run() and (not placed or under(
            os.path.realpath("/tmp/tmux-%d" % os.getuid()), os.path.realpath(path))):
        why = ("tmux: refused: this test run took no tmux directory of its own (own_tmux_root, "
               "tests/e2e-host.sh), and %s is in the user's (%s)" % (path, source))
        raise GuardRefusal(why)


def home_socket_path(socket):
    """The file tmux listens on for the server `socket`, where tmux itself puts it; refused in a
    test run where refuse_socket_outside_test says."""
    tmpdir = os.environ.get("TMUX_TMPDIR")
    path = os.path.join(tmpdir or "/tmp", "tmux-%d" % os.getuid(), socket)
    refuse_socket_outside_test(path, bool(tmpdir), "TMUX_TMPDIR=%s" % (tmpdir or "unset"))
    return path


def refuse_server_outside_test(socket):
    """In a test run, refuse a server named to tmux that would not be looked for where its
    socket is resolved: tmux falls back to /tmp when TMUX_TMPDIR names no directory."""
    if not in_test_run():
        return
    path = home_socket_path(socket)
    if not os.path.isdir(os.environ.get("TMUX_TMPDIR", "")):
        why = ("tmux: refused: this test run's TMUX_TMPDIR is no directory, and tmux would look "
               "for %s under /tmp instead of %s" % (socket, path))
        raise GuardRefusal(why)


def refuse_callers_server_outside_test():
    """The same refusal for a call that names no server: tmux takes it to the file TMUX names,
    and, when TMUX names none, to the server `default`, looked for as -L would. Like the two
    it calls, it refuses nothing outside a test run."""
    named = os.environ.get("TMUX", "").split(",")[0]
    if named:
        refuse_socket_outside_test(named, True, "TMUX=%s" % os.environ["TMUX"])
    else:
        refuse_server_outside_test("default")


def home_answers(socket):
    """Whether the server `socket` still answers on its file: asked of the file itself, so
    no tmux is run."""
    import socket as sockets
    probe = sockets.socket(sockets.AF_UNIX)
    try:
        probe.connect(home_socket_path(socket))
        return True
    except OSError:
        return False
    finally:
        probe.close()


def remove_exited_home_socket(socket):
    """Remove the socket file tmux left behind for the server `socket`, once nothing answers
    there: asked again right before the remove, since a server restarted on the same name
    since the last probe owns the file."""
    if home_answers(socket):
        return
    try:
        os.remove(home_socket_path(socket))
    except OSError:
        pass


def kill_home(socket):
    """End the home server `socket`, every window it holds with it; True when tmux did. The
    socket file goes with it once nothing answers there: tmux leaves it behind on a kill
    (measured on 3.8)."""
    try:
        ended = tmux_call(["-L", socket, "kill-server"]).returncode == 0
    except TmuxError:
        return False
    if ended and not home_answers(socket):
        try:
            os.remove(home_socket_path(socket))
        except OSError:
            pass
    return ended


def kill_watched_home(socket):
    """End the home server `socket` that a watcher watches, and leave the file that tells the
    watcher this command traces the end: taken back when tmux did not end the server, so the
    next real end is not silent. True when tmux ended it."""
    try:
        os.makedirs(os.path.dirname(home_end_marker(socket)), exist_ok=True)
        os.close(open_data_file(home_end_marker(socket), os.O_WRONLY | os.O_CREAT))
    except OSError:
        pass
    ended = kill_home(socket)
    if not ended:
        unmark_home(socket)
    return ended


def ended_clause(socket):
    """End the home server `socket` and say what became of it — only what is true."""
    if kill_home(socket):
        return "the server was ended"
    return ("the server was NOT ended: end it with %s -L %s kill-server" % (TMUX_BIN, socket))


def attach_program(socket, title):
    """What the iTerm2 tab of a home session runs: the tmux client of its server, as a launch
    file through the login shell like every tab the launcher makes (§22)."""
    import shutil
    command = ("printf '\\033]0;%%s\\007' %s && exec env -u TMUX -u TMUX_PANE %s -u -L %s "
               "attach -t %s" % (shq(title), shq(shutil.which(TMUX_BIN) or TMUX_BIN),
                                 shq(socket), HOME_SESSION))
    return "%s -l %s" % (LOGIN_SHELL, write_launch_script(command, title, "attach"))


def client_on(socket, tty):
    """Whether a client of the home server `socket` runs on `tty`, waited for: the proof the
    tab shows the home session."""
    deadline = time.time() + SPAWN_TIMEOUT
    while True:
        try:
            done = tmux_call(["-L", socket, "list-clients", "-F", "#{client_tty}"])
            if done.returncode == 0 and tty in done.stdout.split():
                return True
        except TmuxError:
            pass
        if time.time() >= deadline:
            return False
        time.sleep(0.3)


def open_home_tab(socket, title, anchor, what, place=None):
    """The iTerm2 tab that shows the home server, right of `anchor` or at `place`, proved by its
    client: `(its tty, what was made)`. Any failure ends the server and closes the tab, or says
    the one it could not, then dies: a home session nobody can see is not left running."""
    made = {"terminal": ITERM}
    if place is None:
        place = Place("beside", anchor, "right", False) if anchor else Place("anywhere", "",
                                                                             "right", False)
    try:
        tty, _ = ITERM.create(attach_program(socket, title), title, place, "", made)
    except SystemExit:
        if not kill_home(socket):
            print("%s: the server %s was NOT ended: end it with %s -L %s kill-server"
                  % (what, socket, TMUX_BIN, socket), file=sys.stderr)
        raise
    if made.get("error") or not tty:
        closed = ITERM.close_made(made)
        die("%s: the tab for the home server %s %s; %s; %s"
            % (what, socket, "failed: %s" % made["error"] if made.get("error")
               else "returned no tty", closed_clause(closed, tty), ended_clause(socket)))
    if not client_on(socket, tty):
        closed = ITERM.close_made(made)
        die("%s: the tab on %s shows no client of the home server %s after %ds; %s; %s"
            % (what, tty, socket, SPAWN_TIMEOUT, closed_clause(closed, tty),
               ended_clause(socket)))
    if not arm_home(socket, what, [tty]):
        closed = ITERM.close_made(made)
        die("%s: the home server %s could not be told to exit with its tab, so closing the tab "
            "would not end it; %s; %s" % (what, socket, closed_clause(closed, tty),
                                         ended_clause(socket)))
    start_home_watch(socket, tty)
    return tty, made


# The app a tab opened from the graphic session runs in, by LaunchServices' name, and the size it
# asks of its window: one of the app's default size (80x25) is the latest client, and every window
# of the server shrinks to it (seen 2026-12-02 on IznoServer). The app holds the window to the screen.
GRAPHIC_APP = "iTerm"
GRAPHIC_SIZE = (54, 214)


def graphic_home_tab(socket, title, what):
    """The tab that shows a home server made with --no-tab, on the machine it runs on: made by
    AppleScript where the app answers one run over ssh, else opened by LaunchServices from the
    user's graphic session, which answers where the app answers no such script. Proved by its
    client and armed as any home tab: an orchestrator relaunched on a machine is never left
    running there with no window (the operator's rule, 2026-12-02). Its tty; any failure ends the
    server and dies."""
    import shutil
    marker = state_file_path("attach", title, "tty")
    path = state_file_path("attach", title, "command")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        fh.write("#!/bin/sh\n%s\ntty > %s\nprintf '\\033]0;%%s\\007\\033[8;%d;%dt' %s\n"
                 "exec env -u TMUX -u TMUX_PANE %s -u -L %s attach -t %s\n"
                 % (nesting_unset(), shq(marker), GRAPHIC_SIZE[0], GRAPHIC_SIZE[1], shq(title),
                    shq(shutil.which(TMUX_BIN) or TMUX_BIN), shq(socket), HOME_SESSION))
    os.chmod(path, 0o700)

    def shown():
        try:
            with open(marker) as fh:
                return fh.read().strip().startswith("/dev/")
        except OSError:
            return False

    def scripted():
        """Whether the tab was made by AppleScript, where the app answers one run over ssh:
        `open -a` of a file runs it only once the operator answered iTerm2's « Run? »
        confirmation at that screen, never answered on a machine nobody sits at (seen
        2026-12-02 on mini-tech2). A tab it made is waited for, never opened a second time."""
        if not app_responsive()[0]:
            return False
        try:
            as_spawn("/bin/sh %s" % shq(path))
        except Unreachable:
            return False
        deadline = time.time() + SPAWN_TIMEOUT
        while not shown() and time.time() < deadline:
            time.sleep(0.3)
        return True
    try:
        by_script = scripted()
        up = by_script and shown()
        words = "" if up or not by_script else "the tab AppleScript made ran nothing in %ds" % (
            SPAWN_TIMEOUT)
        if not by_script:
            try:
                up, words = graphic_job("tab.%s" % socket,
                                        ["/usr/bin/open", "-a", GRAPHIC_APP, path], {}, shown,
                                        SPAWN_TIMEOUT)
            except TmuxError as exc:
                up, words = False, str(exc)
        tty = ""
        if up:
            with open(marker) as fh:
                tty = fh.read().strip()
    finally:
        for done in (marker, path):
            with contextlib.suppress(OSError):
                os.remove(done)
    if not tty or not client_on(socket, tty) or not arm_home(socket, what, [tty]):
        die("%s: no tab of this machine shows the home server %s (%s): an orchestrator nobody can "
            "see here is not left running; %s"
            % (what, socket, words.strip() or ("its tab on %s shows no client" % tty if tty else
                                               "%s opened no tab in %ds: a confirmation of "
                                               "iTerm2 may wait on this machine's screen"
                                               % (GRAPHIC_APP, SPAWN_TIMEOUT)),
               ended_clause(socket)))
    start_home_watch(socket, tty)
    return tty


# The arm of a home server: the clients of this machine that own it, and the two hooks that keep
# the list and end the server once its last owner leaves. A client attached over ssh from another
# machine (a remote view) is never an owner: its leaving ends nothing, and no owner left ends the
# server, so no server runs with no window of its own machine (the operator's rule, 2026-11-27).
# Local is read on the attaching client's own environment: tmux copies its SSH_CONNECTION into the
# session's at the attach (update-environment), set over ssh and removed otherwise. The list is
# written with a space on each side of every tty, so a match is never part of another tty. Only
# the format operators of tmux 3.4 are used (`#{!:…}` is not one: it reads as text there).
# `exit-unattached` stays on with the hooks, and the hook ends the server only while it is on: a
# launcher of before, which reads the arm on that option alone and suspends it by turning it off,
# sees the server armed and its suspension holds, the server never ended under it.
HOME_OWNERS = "@home-owners"
HOME_ATTACHED_HOOK = (
    'if -F "#{&&:#{==:#{SSH_CONNECTION},},#{==:#{m:* #{hook_client} *,#{%s}},0}}" '
    '"set -sF %s \\"#{%s}#{hook_client} \\""' % (HOME_OWNERS, HOME_OWNERS, HOME_OWNERS))
HOME_DETACHED_HOOK = (
    'if -F "#{m:* #{hook_client} *,#{%s}}" '
    '"set -sF %s \\"#{s/ #{hook_client} / :%s}\\" ; '
    'if -F \\"#{||:#{m/r:[^ ],#{%s}},#{==:#{exit-unattached},0}}\\" \\"\\" kill-server"'
    % (HOME_OWNERS, HOME_OWNERS, HOME_OWNERS, HOME_OWNERS))
# The arm writes and removes these two indices alone: set with no index, a hook empties every other
# one, and home.conf keeps its own client-detached beside the arm's.
HOME_ATTACHED = "client-attached[0]"
HOME_DETACHED = "client-detached[0]"
# The arm suspended, a restart's alone: no hook of the arm, no owner, and the option off.
HOME_DISARM = ["set-hook", "-gu", HOME_ATTACHED, ";", "set-hook", "-gu", HOME_DETACHED,
               ";", "set-option", "-s", HOME_OWNERS, "", ";",
               "set-option", "-s", "exit-unattached", "off"]


def home_arm_words(owners):
    """The tmux words that arm a home server for `owners`, one call: the owners, the hooks, and
    the option, which also ends at once a server no client is attached to."""
    return ["set-option", "-s", HOME_OWNERS, " %s " % " ".join(owners), ";",
            "set-hook", "-g", HOME_ATTACHED, HOME_ATTACHED_HOOK, ";",
            "set-hook", "-g", HOME_DETACHED, HOME_DETACHED_HOOK, ";",
            "set-option", "-s", "exit-unattached", "on"]


def home_drop_words(tty):
    """The tmux words that take `tty` off the owners of a home server and end it when no owner is
    left: the detached hook's own, for an owner that left before the arm listed it. The slash ends
    the substitution's pattern, so each one of the tty is matched as any character."""
    return ["set-option", "-sF", HOME_OWNERS,
            "#{s/ %s / :%s}" % (re.escape(tty).replace("/", "."), HOME_OWNERS), ";",
            "if-shell", "-F", "#{m/r:[^ ],#{%s}}" % HOME_OWNERS, "", "kill-server"]


def home_armed(said):
    """Whether a home server ends with its tab, from its answer to HOME_ARM_READ: the option on,
    which the arm sets with its hooks and an older launcher set alone."""
    return said.split("\n")[0].strip() == "on"


HOME_ARM_READ = ["show-options", "-sv", "exit-unattached", ";", "show-options", "-sqv", HOME_OWNERS]


def home_listed(said):
    """The owners a home server lists, from its answer to HOME_ARM_READ."""
    lines = said.split("\n")
    return lines[1].split() if len(lines) > 1 else []


def home_owners(socket):
    """The ttys that own the home server `socket`, as its arm lists them; [] when it lists none
    or cannot be read."""
    try:
        done = tmux_call(["-L", socket, "show-options", "-sqv", HOME_OWNERS])
    except TmuxError:
        return []
    return done.stdout.split() if done.returncode == 0 else []


def arm_home(socket, what, owners):
    """Tell the home server `socket` to end once the last of `owners`, the ttys of its tabs on
    this machine, leaves: closing its tab then ends the server, its orchestrator and every agent
    window (the operator's order: the tab's close ends them all), and a client of another machine
    leaving ends nothing. A client of this machine that attaches later becomes an owner too.
    An owner that left before the arm listed it never leaves again: once armed, every listed
    owner no longer attached is taken off, and a server left with none is ended, as a server
    with no client is by the option. True when tmux took the arm and an owner is attached."""
    if not owners:
        print("%s: no tab of this machine to arm the home server %s with" % (what, socket),
              file=sys.stderr)
        return False
    try:
        done = tmux_call(["-L", socket] + home_arm_words(owners))
    except TmuxError as exc:
        print("%s: tmux set-hook: %s" % (what, exc), file=sys.stderr)
        return False
    if done.returncode != 0:
        print("%s: tmux refused the arm: %s" % (what, tmux_refusal(done)), file=sys.stderr)
        return False
    attached = home_clients(socket, None)
    for tty in [t for t in owners if attached is not None and t not in attached]:
        with contextlib.suppress(TmuxError):
            tmux_call(["-L", socket] + home_drop_words(tty))
    if not set(home_owners(socket)) & set(home_clients(socket)):
        print("%s: no tab of this machine is attached to the home server %s: %s"
              % (what, socket, "it is still up" if home_answers(socket) else "it ended"),
              file=sys.stderr)
        return False
    return True


def start_home_watch(socket, tty):
    """Start the watcher of the home server `socket`, shown by the tab `tty`: the server
    exits by itself when its tab closes, with no launcher command to say so, and the watcher
    is what writes that end. It outlives this command and ends with the server."""
    try:
        os.makedirs(os.path.dirname(home_end_marker(socket)), exist_ok=True)
        if os.path.exists(home_end_marker(socket)):
            os.remove(home_end_marker(socket))
        subprocess.Popen([sys.executable, os.path.abspath(__file__), "--request",
                          json.dumps(request_of("home-watch", socket=socket, tty=tty))], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
    except OSError as exc:
        print("home: the end of the server %s will not be traced: %s" % (socket, exc),
              file=sys.stderr)


def cmd_home_watch(args):
    """Wait for the home server to end, then write its end when no launcher command did:
    run in the background by the start of a home tab, never by hand."""
    if not args.socket:
        die("home-watch: --socket is required")
    poll = float(os.environ.get("ORCHESTRATOR_HOME_WATCH_POLL", "0.5"))

    def alive():
        return home_answers(args.socket)
    deadline = time.time() + HOME_WATCH_UP
    while not alive():
        if time.time() >= deadline:
            return
        time.sleep(poll)
    while alive():
        time.sleep(poll)
    # The server exited by itself and nothing answered on its file: tmux leaves it behind.
    remove_exited_home_socket(args.socket)
    marker = home_end_marker(args.socket)
    if os.path.exists(marker):
        os.remove(marker)
        return
    if args.socket.startswith(AGENTS_SOCKET_PREFIX):
        # Such a server ends with its last agent too, and nothing left tells which it was.
        trace_home(args.socket, "server", "last-agent-or-tab (its last agent ended, or its tab "
                   "closed; no launcher command ended it)", args.tty)
        return
    trace_home(args.socket, "server", "tab-closed (its last tab of this machine closed; no "
               "launcher command ended it)", args.tty)


def home_of_tab(tty, strict=False):
    """The home server whose client runs on the tab `tty`, or "": read from the client's own
    command line, which names its server with -L. With `strict`, a process table that cannot be
    read raises rather than reading as no server."""
    return server_of_tab(tty, strict, HOME_SOCKET_PREFIX)


def server_of_tab(tty, strict, prefix):
    """`home_of_tab` for the servers named with `prefix`: the homes, or the agents' servers."""
    for _, command in ps_rows(tty, strict):
        words = command.split()
        if not words or os.path.basename(words[0]) != os.path.basename(TMUX_BIN):
            continue
        for i, word in enumerate(words[:-1]):
            if word == "-L" and words[i + 1].startswith(prefix):
                return words[i + 1]
    return ""


def refuse_agents_tab(tty, end_agents):
    """Refuse the close of the tab that shows an agents' server while a host runs in one of its
    windows: the tab's close ends the server and every agent in it, as a home tab's would, and
    `--end-agents` says that is meant. True when `tty` is such a tab, read as a home tab is: a
    process table that cannot be read shows none. Once it is one, its close fails closed: a pane
    list or a process table that cannot be read refuses."""
    socket = server_of_tab(tty, False, AGENTS_SOCKET_PREFIX)
    if not socket or end_agents:
        return bool(socket)
    try:
        panes, _ = home_panes(socket)
        live = None if panes is None else [t for _, t in panes if host_clis_on(t, strict=True)]
    except Exception as exc:
        die("close: refused: whether %s shows an agents' server with an agent running cannot be "
            "read (%s): nothing was closed" % (tty, str(exc) or type(exc).__name__))
    if live is None or live:
        die("close: refused: %s is the tab that shows the agents' server %s, and its close ends "
            "%s: close each agent by its own tty, or pass --end-agents to end them all; nothing "
            "was closed" % (tty, socket, "the %d agent(s) running there (%s)"
                            % (len(live), " ".join(live)) if live else
                            "its agents, which could not be listed"))
    return True


def home_client_of_pane(tty):
    """`(client tty, why, unread)` for a tty that may be the pane of window 0 of a home server.

    A home session's tab is the tmux client of its server and its host is the server's window
    0, on a pane tty no iTerm2 session carries: a close that names that pane means the tab. Read
    from the servers' own files and panes. The client is "" with `why` empty when `tty` is no
    window 0 of a server; "" with the reason when it is one and its tab cannot be told (the
    clients cannot be listed, none is attached, or several are: which tab is meant is not
    guessed); else the one client's tty, a server's owners alone counted when it lists some. `unread` names the servers whose panes could not be
    listed, whether or not another matched."""
    unread = []
    if not tty:
        return "", "", unread
    folder = os.path.dirname(home_socket_path(HOME_SOCKET_PREFIX))
    try:
        names = sorted(n for n in os.listdir(folder) if n.startswith(HOME_SOCKET_PREFIX))
    except OSError:
        return "", "", unread
    for socket in names:
        if not home_answers(socket):
            continue
        panes, why = home_panes(socket)
        if panes is None:
            unread.append("%s: %s" % (socket, why))
            continue
        if not any(index == "0" and pane == tty for index, pane in panes):
            continue
        try:
            done = tmux_call(["-L", socket, "list-clients", "-F", "#{client_tty}"])
        except TmuxError as exc:
            return "", "the clients of %s cannot be listed (%s)" % (socket, exc), unread
        if done.returncode != 0:
            return "", "the clients of %s cannot be listed (%s)" % (socket, tmux_refusal(done)), \
                unread
        clients = done.stdout.split()
        # A server that lists its owners is shown by them, a view from another machine never.
        owners = home_owners(socket)
        clients = [c for c in clients if c in owners] if owners else clients
        if len(clients) != 1:
            return "", ("%s has %d tmux clients (%s): which tab is meant is not guessed"
                        % (socket, len(clients), ", ".join(clients) or "none")), unread
        return clients[0], "", unread
    return "", "", unread


def pane_tab_tty(tty):
    """The tty `close` acts on for `tty`: the tab's own when `tty` is the pane of window 0 of a
    home server that one iTerm2 tab shows, `tty` itself when it is no such pane. A pane whose
    tab cannot be told, or whose one client is no tab of iTerm2's, is refused: nothing is closed
    and no server ended. A caller whose terminal is not iTerm2's keeps its own refusals (window
    0 of its own server is its orchestrator's place: `refuse_window_zero`), and a tty that is a
    client tab's own needs no mapping; neither is mapped here."""
    if terminal_for(tty) is not ITERM or home_of_tab(tty):
        return tty
    client, why, unread = home_client_of_pane(tty)
    for line in unread:
        print("close: a home server's panes could not be read (%s)" % line, file=sys.stderr)
    if why:
        die("close: refused: %s is window 0 of a home server whose tab cannot be told: %s; "
            "nothing was closed and no server ended" % (tty, why))
    if not client:
        return tty
    if not ITERM.find(client):
        die("close: refused: %s is window 0 of a home server whose one client, on %s, is no tab "
            "of iTerm2's; nothing was closed and no server ended" % (tty, client))
    print("close: %s is window 0 of a home server: closing its tab, on %s" % (tty, client),
          file=sys.stderr)
    return client


def tabless_home(tty):
    """`(server, its panes)` when `tty` is window 0 of a home server that no iTerm2 tab of this
    machine shows: no owner listed, and no client attached, or the
    caller over ssh, where the app answers no script and its clients are views of another
    machine. Else `("", None)`. Read from tmux alone: the app is never asked."""
    folder = os.path.dirname(home_socket_path(HOME_SOCKET_PREFIX))
    try:
        names = sorted(n for n in os.listdir(folder) if n.startswith(HOME_SOCKET_PREFIX))
    except OSError:
        return "", None
    for socket in names:
        if not home_answers(socket):
            continue
        listed = home_panes(socket)
        if not listed[0] or not any(i == "0" and pane == tty for i, pane in listed[0]):
            continue
        if home_owners(socket):
            return "", None
        try:
            done = tmux_call(["-L", socket, "list-clients", "-F", "#{client_tty}"])
        except TmuxError:
            return "", None
        if done.returncode != 0 or (done.stdout.split() and not os.environ.get("SSH_CONNECTION")):
            return "", None
        return socket, listed
    return "", None


def home_panes(socket):
    """The panes of the home server `socket`: `([(window index, tty)], "")`, or `(None, why)`
    when the server cannot be listed."""
    try:
        done = tmux_call(["-L", socket, "list-panes", "-a", "-F",
                          "#{window_index} #{pane_tty}"])
    except TmuxError as exc:
        return None, "tmux could not be asked (%s)" % exc
    if done.returncode != 0:
        return None, "tmux refused to list its panes (%s)" % tmux_refusal(done)
    return [l.split() for l in done.stdout.splitlines() if len(l.split()) == 2], ""


def window0_session(what, socket, listed=None, bench=False):
    """`(panes, session id of window 0)` of the home server `socket`, read and never changed:
    a server whose window 0 session cannot be read dies, saying it was NOT ended, because a
    pause that recorded no session would wake a fresh conversation, the orchestrator's own
    lost. `listed` is `home_panes`' answer, when the caller has asked already. A rotation
    reads it before its spawn, as the close it ends with reads it before the server is. A
    bench's home (`bench`) holds no conversation to resume: window 0's session is not read."""
    panes, why = listed if listed is not None else home_panes(socket)
    session_id = ""
    if panes is not None:
        why = "no host of window 0 was found on the server"
        for index, tty in panes:
            if index == "0":
                pid = cli_pid_on_tty(tty)
                record = host_registry(pid) if pid else None
                session_id = (record or {}).get("sessionId", "")
                if session_id:
                    break
                why = "window 0 on %s runs no host whose session can be read" % tty
    # A server answering with no pane at all holds no conversation to lose.
    if not session_id and (panes is None or panes) and not bench:
        die("%s: refused: the session of the orchestrator in window 0 of the home server %s "
            "cannot be read: %s; the server was NOT ended and the orchestrator stays where it "
            "is: its conversation would be lost" % (what, socket, why))
    return panes, session_id


def end_home(socket, what, listed=None, tab="", bench=False):
    """End a home server and prove it: no host left on any of its windows' ttys, and no tmux
    server left on its socket. `(session id of window 0, the ttys it held)`. A server whose
    window 0 session id cannot be read is NOT ended, and the death says why: a pause that
    recorded no session would wake a fresh conversation, the orchestrator's own lost. `listed`
    is `home_panes`' answer, when the caller has asked already. `tab` is the tab's tty, for the
    line that says an end was not proved, and marked in KILL_SENT before the server is ended.
    A bench's home (`bench`) holds no conversation to resume and has no watcher: window 0's
    session is not read, and the server is ended plainly."""
    panes, session_id = window0_session(what, socket, listed, bench)
    ttys = [tty for _, tty in panes or []]
    # Read before the server is ended, as for a tab: a host the end of its pane does not end
    # is ended by its pid and start time.
    hosts = {tty: host_identity(tty) for tty in ttys}
    if bench:
        kill_home(socket)
    else:
        if tab:
            KILL_SENT.add(tab)
        kill_watched_home(socket)

    def survives(tty):
        host = hosts.get(tty)
        if not host:
            return wait_gone(tty) is not None
        return not end_host(host[0], host[1], tty, what) or bool(others_on(tty, host[0]))
    survivors = [tty for tty in ttys if survives(tty)]
    if survivors:
        trace_home_unproved(socket, what, "a host still runs on %s" % ", ".join(survivors), tab)
        die("%s: the home server %s was asked to end, and a host still runs on %s"
            % (what, socket, ", ".join(survivors)))
    deadline = time.time() + CLOSE_TIMEOUT
    while True:
        try:
            alive = tmux_call(["-L", socket, "has-session"]).returncode == 0
        except TmuxError:
            alive = False
        if not alive:
            break
        if time.time() >= deadline:
            unmark_home(socket)
            trace_home_unproved(socket, what, "the server still answers", tab)
            die("%s: the home server %s still answers after %ds" % (what, socket, CLOSE_TIMEOUT))
        time.sleep(0.3)
    return session_id, ttys


def session_title(tty, what):
    """The title of the iTerm2 session on `tty`, or None when there is none: a read, served
    by the rung the close would be, and nothing closed. `what` names the command that reads
    it, and speaks for it when a rung falls."""
    return served_by(what, {
        "api": lambda: iterm_title(tty),
        "applescript": lambda: as_run(as_close_script(tty, False), "a title read") or None})


def iterm_title(tty):
    """The name iTerm2 shows for the session on `tty`, or None when it has none there."""
    async def go(iterm2, connection):
        app = await iterm2.async_get_app(connection)
        _, _, sess = await find_tab(app, tty)
        return None if sess is None else (await sess.async_get_variable("autoName") or "")
    return run(go)


def refuse_home_title(what, tty, expect):
    """The title check of a close of a tab that shows a home session, read-only: with no
    `expect` there is nothing to compare, and the server is what the close is about. The title
    read, or None when none was."""
    if not expect:
        return None
    name = session_title(tty, what)
    if name is None:
        die("%s: no session found on %s" % (what, tty))
    refuse_title(what, tty, name, expect)
    return name


def home_agents(what, socket, panes):
    """The live agents of the home server `socket`: `[(window index, tty, window name)]` of
    every window but window 0 whose tty runs a host, an auditor's left out: it is nobody's
    agent, and ends with its orchestrator's server. `panes` is `home_panes`' answer. Fails
    closed: panes tmux could not list, or a process table that cannot be read, say nothing of
    whether an agent lives, so they die saying the server was NOT ended and nothing was killed.
    The names are asked of tmux and are only the words of a line: one it does not give is empty."""
    if panes is None:
        die("%s: refused: the panes of the home server %s cannot be listed, so whether a worker "
            "runs beside window 0 is not known: the server was NOT ended and nothing was killed"
            % (what, socket))
    live = []
    for index, tty in panes:
        if index == "0":
            continue
        try:
            running = host_clis_on(tty, strict=True)
        except Exception as exc:
            die("%s: refused: the process table cannot be read for %s (%s), so whether a worker "
                "runs there is not known: the server %s was NOT ended and nothing was killed"
                % (what, tty, str(exc) or type(exc).__name__, socket))
        if running and not audit_name_on(tty):
            live.append((index, tty))
    if not live:
        return []
    names = {}
    try:
        done = tmux_call(["-L", socket, "list-windows", "-F", "#{window_index}\t#{window_name}"])
        if done.returncode == 0:
            for line in done.stdout.splitlines():
                index, _, name = line.partition("\t")
                names[index] = name
    except TmuxError:
        pass
    return [(index, tty, names.get(index, "")) for index, tty in live]


def home_auditors(what, socket, panes):
    """The auditors of the home server `socket`, in the order of its bar: `[(name without its
    reference, session id, directory)]` of every window past 0 whose host is an auditor's. A
    pause records them for the wake, which resumes each right of window 0 (the operator's order
    of 2026-11-30, to-do 130). One whose session or directory cannot be read refuses, saying the
    server was NOT ended: its conversation would be lost. So does what cannot say whether a
    window is an auditor's: panes tmux could not list, a process table that cannot be read, a
    name the table cannot give back; each window's name is read from the one table proved
    readable. `panes` is `home_panes`' answer."""
    if panes is None:
        die("%s: refused: the panes of the home server %s cannot be listed, so whether an auditor "
            "runs beside window 0 is not known: the server was NOT ended and nothing was killed"
            % (what, socket))
    found = []
    for index, tty in sorted(panes, key=lambda pane: int(pane[0])):
        if index == "0":
            continue
        try:
            rows = ps_rows(tty, strict=True)
        except Exception as exc:
            die("%s: refused: the process table cannot be read for %s (%s), so whether an auditor "
                "runs there is not known: the server %s was NOT ended and nothing was killed"
                % (what, tty, str(exc) or type(exc).__name__, socket))
        name = session_name_on(tty, rows)
        if name == UNREADABLE_NAME:
            die("%s: refused: the name of the session on %s cannot be read, so whether it is an "
                "auditor is not known: the server %s was NOT ended and nothing was killed"
                % (what, tty, socket))
        if not name or title_role(name) != AUDIT:
            continue
        pid = cli_pid_on_tty(tty)
        record = host_registry(pid) if pid else None
        session, cwd = (record or {}).get("sessionId", ""), (record or {}).get("cwd", "")
        if not session or not cwd:
            die("%s: refused: the session of the auditor %s on %s cannot be read: the server %s "
                "was NOT ended and the orchestrator stays where it is: its auditor's "
                "conversation would be lost" % (what, name, tty, socket))
        found.append((re.sub(r" \[[0-9A-Za-z]+\]\Z", "", name), session, cwd))
    return found


def auditor_line(auditor):
    """One auditor of a home server ended, as `coordinator.sh sleep --auditor` takes it."""
    return "auditor: %s | session %s | dir %s" % auditor


def agent_line(socket, agent):
    """One live agent of a home server, with the command that attaches to its window."""
    index, tty, name = agent
    return ("worker: %s on %s: %s -L %s attach -t %s:%s"
            % (name or "(unnamed)", tty, TMUX_BIN, socket, HOME_SESSION, index))


def refuse_home_agents(what, socket, panes, tty=""):
    """The refusal of a rotation of a home tab while another window than window 0 runs a host:
    the close that ends the old session would keep the server for them, and the replacement
    would stand beside agents it does not own. Each is named with the line that attaches to it.
    Read-only, so a refusal changes nothing."""
    agents = home_agents(what, socket, panes)
    if agents:
        die("%s: refused: the home server %s still runs %d worker(s) beside window 0: close the "
            "tab itself first with close --tty %s, which keeps the server for them (or "
            "--end-agents to end them); nothing was spawned. %s"
            % (what, socket, len(agents), tty or "<its tty>",
               " ".join(agent_line(socket, a) for a in agents)))


def home_clients(socket, unread=()):
    """The ttys of the clients the home server `socket` lists; `unread` when it cannot be read."""
    try:
        done = tmux_call(["-L", socket, "list-clients", "-F", "#{client_tty}"])
    except TmuxError:
        return unread
    return done.stdout.split() if done.returncode == 0 else unread


def home_heir(socket, tty, agents):
    """A new tab of this machine right of `tty`, showing the home server `socket`, proved by its
    client: the tab its agents stay on once `tty` closes. `(its tty, what was made)`. Any failure
    closes what it made and dies; the server is not touched."""
    title = agents[0][2] if agents and agents[0][2] else "Home: %s" % socket
    made = {"terminal": ITERM}
    nothing = "the server %s keeps its tab %s and nothing was closed" % (socket, tty)
    try:
        new, _ = ITERM.create(attach_program(socket, title), title,
                              Place("beside", tty, "right", False), "", made)
    except SystemExit:
        print("close: the tab its workers would stay on could not be opened; %s" % nothing,
              file=sys.stderr)
        raise
    if made.get("error") or not new:
        closed = ITERM.close_made(made)
        die("close: the tab its workers would stay on %s; %s; %s"
            % ("failed: %s" % made["error"] if made.get("error") else "returned no tty",
               closed_clause(closed, new), nothing))
    if not client_on(socket, new):
        closed = ITERM.close_made(made)
        die("close: the tab on %s shows no client of the home server %s after %ds; %s; %s"
            % (new, socket, SPAWN_TIMEOUT, closed_clause(closed, new), nothing))
    return new, made


def keep_home(tty, socket, listed):
    """Close a home tab and window 0 and keep the server for its agents (what every close of a
    home tab does while an agent runs, a takeover's included), never with no tab of this machine
    to show it: a server runs with no window of its own machine nowhere (the operator's rule,
    2026-11-27). While another tab of this machine owns the server, it is that tab's; else a new
    tab is opened right of the old one, proved attached and made an owner before anything is
    killed. Then window 0 is killed and its host proved gone, and the old tab closed, whose
    client leaves the owners. A failure before the old tab closes closes the new tab; window 0
    may be killed by then. Prints the close's contract line and one line per agent, with its attach command."""
    panes, session_id = window0_session("close", socket, listed)
    agents = home_agents("close", socket, panes)
    ttys = [t for i, t in panes or [] if i == "0"]
    host = host_identity(ttys[0]) if ttys else None
    attached = home_clients(socket)
    others = [t for t in home_owners(socket) if t != tty and t in attached]
    heir, made = "", {}
    if not others:
        heir, made = home_heir(socket, tty, agents)

    def refuse(why):
        tab = ""
        if heir:
            tab = "; the tab opened on %s %s" % (heir, "was closed" if ITERM.close_made(made)
                                                 else "was NOT closed: close it by hand")
        die("close: %s%s; the server %s keeps its tab %s and nothing else was closed"
            % (why, tab, socket, tty))
    if heir and not arm_home(socket, "close", [tty, heir]):
        refuse("the tab on %s could not be made an owner of the home server %s" % (heir, socket))
    if ttys:
        KILL_SENT.add(ttys[0])
        try:
            done = tmux_call(["-L", socket, KILL_WINDOW, "-t", "%s:0" % HOME_SESSION])
        except TmuxError as exc:
            refuse("tmux could not kill window 0 (%s)" % exc)
        if done.returncode != 0:
            refuse("tmux refused to kill window 0 (%s)" % tmux_refusal(done))
        if host:
            if not end_host(host[0], host[1], ttys[0], "close"):
                refuse("%s still runs on %s" % (host[0], ttys[0]))
        else:
            survivor = wait_gone(ttys[0])
            if survivor is not None:
                refuse("%s still runs on %s" % (survivor, ttys[0]))
    trace_home(socket, "window 0 of", "close", tty)
    # The client of the tab moves to a surviving agent window and does not exit by itself: the
    # tab is closed at once, which detaches it, and the server stays with its other owner.
    ITERM.close(tty, "")
    deadline = time.time() + CLOSE_TIMEOUT
    while ITERM.find(tty):
        if time.time() >= deadline:
            die("close: window 0 of the home server %s is gone and its host with it, but the "
                "tab %s did not close: the server stays for its workers; close the tab by hand"
                % (socket, tty))
        time.sleep(0.3)
    CLOSE_DONE.add(tty)
    print("closed 1 session on %s" % tty)
    print("home: kept the server %s for %d worker(s)%s, shown on %s"
          % (socket, len(agents), ", session %s" % session_id if session_id else "",
             heir or " ".join(others)))
    for agent in agents:
        print(agent_line(socket, agent))
    sys.stdout.flush()


def close_home_tab(tty, socket, expect, listed=None, end_agents=False, tabless=False):
    """Close a tab that shows a home session: its title checked first, then, while another
    window than window 0 runs a host, the server kept for them (`keep_home`, which prints each
    agent with its attach line), never ended with them unless `--end-agents` says so; else the
    server ended, every window of it proved gone, then the tab if it outlived its client. A pane
    list or a process table that cannot be read refuses. Prints each auditor before the server
    is ended, then the close's contract line, then the server and the session window 0 ran, all
    of which a pause records for the wake. A home no tab shows (`tabless`) is titled by its
    window 0, and the end of its server never asks the app."""
    if tabless:
        done = tmux_call(["-L", socket, "display-message", "-p", "-t", HOME_SESSION + ":0",
                          "#{window_name}"])
        refuse_title("close", tty, done.stdout.strip() if done.returncode == 0 else "", expect)
    else:
        refuse_home_title("close", tty, expect)
    # Listed once and handed on, so what is read for the agents and the auditors is what the end
    # or the keep works on; a server that cannot be listed refuses, saying it was NOT ended.
    listed = listed if listed is not None else home_panes(socket)
    window0_session("close", socket, listed)
    if not end_agents and home_agents("close", socket, listed[0]):
        return keep_home(tty, socket, listed)
    auditors = home_auditors("close", socket, listed[0])
    # Whose costs the end of the server writes besides window 0's, the close's own: every
    # worker it ends with it, read while their hosts run.
    ended_with_it = [spender(cli_pid_on_tty(t), "") for index, t in listed[0] or [] if index != "0"]
    # Printed before the server is ended: once it is, nothing can list them again, and an end
    # that dies after the kill must not take the lines the wake resumes them from.
    for auditor in auditors:
        print(auditor_line(auditor))
    sys.stdout.flush()
    session_id, ttys = end_home(socket, "close", listed, tty)
    trace_home(socket, "server", "close", tty)
    deadline = time.time() + CLOSE_TIMEOUT
    while not tabless and ITERM.find(tty):
        if time.time() >= deadline:
            ITERM.close(tty, "")
            break
        time.sleep(0.3)
    CLOSE_DONE.add(tty)
    print("closed 1 session on %s" % tty)
    print("home: ended the server %s and its %d window(s)%s"
          % (socket, len(ttys), ", session %s" % session_id if session_id else ""))
    sys.stdout.flush()
    for spent in filter(None, ended_with_it):
        write_cost(spent)


# --- his hold on a succession (hooks/succession-hold.ts, read by succession-state.ts) ---------

SUCCESSION_STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "succession-state.ts")
SUCCESSION_SCRIPT = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "..", "orchestrator", "scripts", "succession.sh"))
# What the takeover, or the close of a predecessor, in progress watches, or None: the hold and the
# flight of an orchestration (watch_hold), and what he types in this session's own tab (watch_own_tab).
HOLD_WATCH = None
OWN_WATCH = None


def read_succession(what, *argv):
    """His hold or the succession in flight, read for a guard: what cannot be read refuses `what`."""
    try:
        return node_answer(SUCCESSION_STATE, argv)
    except Exception as exc:
        die("%s: refused: whether his hold on a succession stands cannot be read (%s): nothing was "
            "done" % (what, str(exc) or type(exc).__name__))


def held_words(hold):
    return "his hold on this succession: « %s » (recorded %s)" % (hold["words"], hold["at"])


def file_stamp(path):
    """What tells that the file at `path` changed, or None when there is none."""
    try:
        stat = os.stat(path)
    except OSError:
        return None
    return (stat.st_mtime_ns, stat.st_size, stat.st_ino)


def cancelled_in_air(flight):
    """Whether `flight` is still in the air and his hold cancelled it."""
    return bool(flight and not flight["landed"] and flight.get("cancelled"))


def watch_hold(what, name, path=None):
    """Watch the hold of the orchestration `name`, at `path` when already read, and its flight from
    here on, and refuse at once where one stands against this session; no name watches nothing."""
    global HOLD_WATCH, OWN_WATCH
    HOLD_WATCH = OWN_WATCH = None
    if name:
        HOLD_WATCH = {"what": what, "name": name, "tty": self_tty() or "", "seen": None,
                      "hold": path or read_succession(what, "read", name)["holdPath"],
                      "flight": read_succession(what, "flight", name)["flightPath"]}
    check_hold()


def refuse_watched(what, why):
    """The refusal of the watched command, nothing closed (UNSENT_EXIT)."""
    print("ERROR: %s: refused: %s" % (what, why), file=sys.stderr)
    sys.exit(UNSENT_EXIT)


def check_hold():
    """Refuses, nothing closed, once the watched hold stands, once this session is the cancelled
    successor of the watched flight, or once he typed in its own tab (check_own_tab)."""
    watch = HOLD_WATCH
    if watch is not None:
        what, name = watch["what"], watch["name"]
        hold = read_succession(what, "read", name)["hold"] if os.path.lexists(watch["hold"]) else None
        if hold is not None:
            refuse_watched(what, "%s. The predecessor's tab is kept, nothing was closed: run `bash "
                           "%s hold \"<those words>\"` and do what it prints (`release` alone "
                           "lifts it)" % (held_words(hold), SUCCESSION_SCRIPT))
        # The cancel outlives the release: the flight is read again only when its file changed.
        stamp = file_stamp(watch["flight"])
        if stamp != watch["seen"]:
            flight = read_succession(what, "flight", name)["flight"]
            if cancelled_in_air(flight) and watch["tty"] \
                    and os.path.basename(flight["to"]) == os.path.basename(watch["tty"]):
                refuse_watched(what, "this successor was cancelled by %s, and its release does not "
                               "resume it. The predecessor's tab is kept, nothing was closed: your "
                               "predecessor closes this one" % held_words(flight["cancelled"]))
            watch["seen"] = stamp
    check_own_tab()


def read_up_to(path):
    """The time up to which the session of the transcript `path` has read: its last tool result
    written before this command started, else the command's start. What he queued since is unread."""
    try:
        lines, _ = conversation_tail.read_tail(path)
    except OSError:
        return LAUNCHED
    read = []
    for line in lines:
        if '"tool_result"' not in line:
            continue
        try:
            entry = json.loads(line)
            content = entry["message"]["content"]
        except (ValueError, KeyError, TypeError):
            continue
        if entry.get("type") == "user" and not entry.get("isSidechain") and isinstance(content, list) \
                and any(isinstance(part, dict) and part.get("type") == "tool_result" for part in content):
            moment = conversation_tail.stamp(entry)
            if moment is not None and moment.timestamp() <= LAUNCHED:
                read.append(moment.timestamp())
    return max(read) if read else LAUNCHED


def watch_own_tab(what):
    """Watch what he types in this session's own tab from here on: the session runs this command in
    the foreground and reads none of it before the command returns."""
    global OWN_WATCH
    session = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    path = transcript_of_session(session) if session else None
    if not path:
        print("%s: no transcript of this session was found: what he types in this tab while the "
              "command runs is not read" % what, file=sys.stderr)
        return
    OWN_WATCH = {"what": what, "path": path, "since": read_up_to(path), "seen": None}
    check_own_tab()


def check_own_tab():
    """Refuses, nothing closed, once his input in this session's own tab waits unread: the command
    returns, so the session reads it, a stop included. « vas-y » and « patiente » alone are left to
    his schedule (own_words), but a « patiente » typed once it let the predecessor go."""
    watch = OWN_WATCH
    if watch is None:
        return
    stamp = file_stamp(watch["path"])
    if stamp is not None and stamp == watch["seen"]:
        return
    what = watch["what"]
    inputs = operator_inputs(watch["path"])
    if inputs is None:
        refuse_watched(what, "this session's transcript cannot be read, so whether he typed in this "
                       "tab is not known: nothing was closed")
    unread = [text for at, text in inputs if at > watch["since"] and not (
        GO_WORD.match(text) or HOLD_WORD.match(text) and at <= watch.get("let_go", float("inf")))]
    if unread:
        refuse_watched(what, "he typed in this tab and this session has not read it: «%s». Nothing "
                       "was closed. Read it: if it stops, holds or cancels the succession, run `bash "
                       "%s hold \"<those words>\"` and do what it prints; else run this command again: "
                       "at « succession engagée », « vas-y » alone, typed in either tab, closes at "
                       "once and « patiente » alone holds"
                       % (" ⏎ ".join(UNPRINTABLE.sub("?", part)
                                     for part in "\n".join(unread).split("\n")), SUCCESSION_SCRIPT))
    watch["seen"] = stamp


def own_words():
    """His « vas-y » and « patiente » in this session's own tab, unread by it, as operator_inputs."""
    watch = OWN_WATCH
    if watch is None:
        return []
    return [(at, text) for at, text in operator_inputs(watch["path"]) or []
            if at > watch["since"] and (GO_WORD.match(text) or HOLD_WORD.match(text))]


def watched(lines_of):
    """A wait's reading of a prompt (prompt_text), the watched hold read at each poll before it."""
    def read():
        check_hold()
        return prompt_text(lines_of)
    return read


def await_own_box(what, tty, lines_of):
    """Wait, before a successor's kill, until its own prompt on `tty` holds nothing he typed and
    has not sent; a screen that cannot be read, or shows no prompt box, holds the kill on nothing."""
    def read():
        check_hold()
        try:
            return prompt_text(lines_of) or ""
        except Exception:
            return ""
    await_unsent(what, tty, read)


def refuse_held_spawn(name):
    """No successor starts under his hold, nor beside one his hold cancelled that still runs."""
    hold = read_succession("spawn", "read", name)["hold"]
    if hold is not None:
        die("spawn: refused: %s: no successor starts until he releases it (`bash %s release "
            "\"<his words>\"`)" % (held_words(hold), SUCCESSION_SCRIPT))
    flight = read_succession("spawn", "flight", name)["flight"]
    if cancelled_in_air(flight) and host_cli_on(flight["to"]) \
            and live_name_on(flight["to"]) in ("", name):
        die("spawn: refused: the successor on %s, cancelled by %s, still runs: close it first with "
            "close --tty %s --expect-title \"%s\"" % (flight["to"], held_words(flight["cancelled"]),
                                                      flight["to"], name))


def record_flight(term, own, new, tab_id, name):
    """The succession in flight, written once its successor runs: both ttys, the predecessor's
    session, and the chain's keys and tab ids a cancel hands back. A failure is said, the spawn
    stands: his hold still refuses the takeover."""
    session = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    unflown = ("his hold still refuses the takeover and a close of the orchestrator, a cancel hands "
               "nothing back by itself, and no hook rests the successor")
    if not own or not session:
        print("spawn: the succession in flight was not recorded (this session's %s is not known): %s"
              % ("tty" if not own else "id", unflown), file=sys.stderr)
        return
    try:
        node_answer(SUCCESSION_STATE, ("fly", name, own, new, session, term.owner(own) or "",
                                       term.identity(new, fresh=True)[0] or "",
                                       term.identity(own)[1] or "", tab_id or ""))
    except Exception as exc:
        print("spawn: the succession in flight was not recorded (%s): %s"
              % (str(exc) or type(exc).__name__, unflown), file=sys.stderr)


def land_succession(name):
    """The succession of `name` over, one of its two tabs proved closed; a failure is said, the
    close stands."""
    try:
        node_answer(SUCCESSION_STATE, ("land", name))
    except Exception as exc:
        print("succession: the succession of %s was not recorded as over (%s)"
              % (name, str(exc) or type(exc).__name__), file=sys.stderr)


def hand_back(flight):
    """A cancelled successor's chain back to its predecessor, and the entry naming the
    predecessor's tab in its own orchestrator's chain; a failure is said, the close stands."""
    try:
        if flight["fromOwner"] and flight["toOwner"]:
            moved = chain_transfer(flight["to"], flight["toOwner"], flight["from"],
                                   flight["fromOwner"], merge=True)
            print("close: the held succession is cancelled: chain of %d worker(s) back on %s"
                  % (moved, flight["from"]), file=sys.stderr)
        if flight["fromTab"] and flight["toTab"]:
            chain_repoint_tab(flight["toTab"], flight["fromTab"], flight["from"])
    except Exception as exc:
        print("close: the cancelled successor's chain was not handed back to %s (%s)"
              % (flight["from"], str(exc) or type(exc).__name__), file=sys.stderr)


def succession_closed(flying, cancelled):
    """What the proved close of a side of a succession in flight records."""
    if cancelled:
        hand_back(flying["flight"])
    if flying["side"]:
        land_succession(flying["flight"]["name"])


def handed_over(path):
    """Whether a transcript carries the predecessor's « handed over »: an assistant entry naming
    it after the last entry that carries « takeover confirmed » (anywhere in the transcript when
    none does). A line that is not JSON is skipped."""
    seen = False
    try:
        with open(path, errors="replace") as fh:
            for line in fh:
                low = line.lower()
                if "handed over" not in low and "takeover confirmed" not in low:
                    continue
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(entry, dict):
                    continue
                said = json.dumps(entry.get("message", ""), ensure_ascii=False).lower()
                if entry.get("type") == "assistant" and "handed over" in said:
                    seen = True
                elif "takeover confirmed" in low:
                    seen = False
    except OSError:
        return False
    return seen


def transcript_on(tty):
    """The transcript of the session on `tty`, or None, its registry and its folder read under
    that process's own plan, which a successor moved to another one is not on."""
    pid = host_cli_on(tty)
    with on_plan(process_config(pid) if str(pid).isdigit() else None):
        sid = rotated_session(tty)
        return transcript_of_session(sid) if sid else None


def await_handover(tty, idle=None, sleep=time.sleep, clock=time.time):
    """Wait, before a takeover's kill, for the predecessor's « handed over » on its transcript
    (the session its host on `tty` registered), or for that transcript to stay untouched `idle`
    seconds. Answers the line that says which: a hand-over is said only where it was read."""
    idle = TAKEOVER_IDLE if idle is None else idle
    path = transcript_on(tty)
    if not path:
        return ("takeover: no transcript of the session on %s was found: no « handed over » read"
                % tty)
    while True:
        if handed_over(path):
            return "takeover: « handed over » read on %s" % path
        check_hold()
        try:
            quiet = clock() - os.path.getmtime(path)
        except OSError:
            return "takeover: the transcript %s is gone: no « handed over » read" % path
        if quiet >= idle:
            return ("takeover: no « handed over » on %s; its transcript was idle %ds"
                    % (path, int(quiet)))
        sleep(min(5, max(1, idle - quiet)))


def live_name_on(tty):
    """The name the session on `tty` runs under now, its registry read under that process's own
    plan, or "" when none can be read."""
    pid = host_cli_on(tty)
    with on_plan(process_config(pid) if str(pid).isdigit() else None):
        name = session_name_on(tty)
    return "" if name in (None, UNREADABLE_NAME) else stable_title(name)


def conversation_of(tty):
    """The end of the conversation of the session on `tty`, as its transcript holds it now
    (conversation_tail.section), or "" when it has none (the takeover line already says so) or
    cannot be read (said on stderr): read before a kill, printed by the caller, and never a
    reason to refuse one."""
    try:
        path = transcript_on(tty)
        if path:
            return conversation_tail.section(path, datetime.datetime.now(datetime.timezone.utc))
    except Exception as exc:
        print("conversation: not read (%s)" % (str(exc) or type(exc).__name__), file=sys.stderr)
    return ""


def cmd_takeover(args):
    """A successor's close of its predecessor inside their home session: the predecessor's
    « handed over » waited for on its transcript (or an idle transcript), then its window 0
    killed, guarded by its name or its session's and proved on the process table and the server, then
    the successor's own window moved to index 0 without taking the operator's view; window 0
    is selected only if the operator was on it."""
    if not args.tty:
        die("takeover: --tty is required")
    if not in_home_session():
        die("takeover: refused: this session is not in a home session; close the predecessor's "
            "tab with close --tty")
    term = TmuxTerminal()
    own = self_tty() or ""
    mine = term.window_of(own, "takeover")
    pred = term.window_of(args.tty, "takeover")
    if pred.window == mine.window:
        die("takeover: refused: %s is this session's own window" % args.tty)
    if pred.index != "0":
        die("takeover: refused: the window on %s is window %s, not window 0: the predecessor's "
            "is the orchestrator's place" % (args.tty, pred.index))
    if not args.expect:
        die("takeover: --expect-title is required: the predecessor's window is killed only "
            "when its name holds the title `list` printed")
    # A rename changes the session's name, never its window's: the title may be either one.
    live = live_name_on(args.tty)
    wanted = stable_title(args.expect)
    if wanted not in stable_title(pred.name) and wanted not in live:
        die("takeover: refused: the window on %s is named '%s', which does not contain '%s'"
            % (args.tty, pred.name, args.expect))
    # His hold, read now, at every poll of the waits below and just before the kill: said in
    # either tab, it ends the takeover wherever it is. `hold` writes under the session's name.
    holder = live or stable_title(pred.name)
    watch_hold("takeover", holder)
    # What he types in this tab meanwhile reaches the session only once this command returns.
    watch_own_tab("takeover")
    # The predecessor may still be writing its last turn: its « handed over », or a transcript
    # left idle, comes before the kill, and the line says which was seen.
    print(await_handover(args.tty))
    sys.stdout.flush()
    _, last_look = await_leave("takeover", args.tty, watched(lambda: captured(pred.pane)),
                               holder, window_banner(pred.window))
    tail = conversation_of(args.tty)
    if tail:
        print(tail)
    sys.stdout.flush()
    viewed = tmux_out(["display-message", "-p", "-t", pred.window, "#{window_active}"],
                      "takeover").strip() == "1"
    # Read once the name is checked and before the kill: the process the succession ends,
    # and the owner its chain entries carry, which the pane gone no longer names.
    host = host_identity(args.tty)
    own_owner = tmux_owner()
    pred_owner = ("tmux:%s:%s" % (os.environ.get("TMUX", "").split(",")[0], pred.pane)
                  if own_owner else "")
    await_own_box("takeover", own, lambda: captured(mine.pane))
    check_hold()
    last_look()
    term.kill(pred.window, "takeover")
    if host:
        if not end_host(host[0], host[1], args.tty, "takeover"):
            die("takeover: the window %s was killed and %s still runs on %s, %s; window 0 was "
                "not taken" % (pred.window, host[0], args.tty, end_failure(host[0], args.tty)))
        others = others_on(args.tty, host[0])
        survivor = others[0] if others else None
    else:
        survivor = wait_gone(args.tty)
    if survivor is not None:
        die("takeover: the window %s was killed and %s still runs on %s; window 0 was not taken"
            % (pred.window, survivor, args.tty))
    if term.survives(term.stable_id(pred.window)):
        die("takeover: the window %s is still there; window 0 was not taken" % pred.window)
    land_succession(holder)
    home = os.path.basename(os.environ.get("TMUX", "").split(",")[0])
    if home:
        trace_home(home, "window 0 of", "takeover", args.tty)
    chain_drop_tab(term.stable_id(pred.window))
    # The predecessor's agents follow it to its successor: what it launched after the
    # succession's spawn handed its chain over would otherwise be nobody's.
    if pred_owner and own_owner:
        chain_transfer(args.tty, pred_owner, own, own_owner, merge=True)
    tmux_out(["move-window", "-d", "-s", mine.window, "-t", "%s:0" % term.session()], "takeover")
    if viewed:
        tmux_out(["select-window", "-t", mine.window], "takeover")
    print("took window 0: the predecessor's window %s on %s was closed" % (pred.window, args.tty))


def home_role_name(name):
    """Whether `name` is a session that runs in a home session of its own: an orchestrator's,
    the coordinator's or an auditor's (the operator's order of 2026-11-27: every agent runs in
    tmux, and none outlives its last tab of this machine)."""
    name = name or ""
    if name.startswith(ORCH_ROLE + " "):
        return bool(TITLE_SHAPE.match(name))
    return bool(COORD_TITLE_SHAPE.match(name) or AUDIT_NAME_SHAPE.match(name))


def cmd_home(args):
    """Move a running orchestrator into a home session of its own, in its own place: a home
    server whose window 0 resumes the same conversation once the session has ended where it
    runs now, and a tab right of the caller's that shows it. Run by the hooks module at the
    end of the turn that named the session, or that ran a successor's takeover; prints
    `moved: <server>` (the module then ends the session, and window 0 closes the old tab once
    the session is gone) or `stay: <why>`. Without --name, the name is the session's own, read
    on its tty: a successor the launcher named has no rename to give one. Nothing is ended
    here, and any failure leaves the session running where it is."""
    if not args.session:
        die("home: --session is required")
    own_name = args.name or session_name_on(self_tty() or "") or ""
    args.name = current_name("" if own_name == UNREADABLE_NAME else own_name)
    if not home_role_name(args.name):
        print("stay: only an orchestrator moves into a home session, or a coordinator or an "
              "auditor, and this session is named '%s'" % args.name[:40])
        return
    if in_home_session():
        print("stay: this session already runs in a home session")
        return
    pid, record = session_record(args.session)
    if not pid:
        die("home: no running process of session %s is in the host's registry; the session "
            "stays where it is" % args.session)
    words = host_argv(pid)
    if not words:
        die("home: the launch of process %s cannot be read; the session stays where it is"
            % pid)
    try:
        resume = resume_words(words[1:], args.session, args.name, args.prompt)
    except ValueError as exc:
        die("home: %s; the session stays where it is" % exc)
    # The launch line says what was asked at the launch; a `/model` or an `/effort` typed
    # since is on the transcript alone. The move resumes on the pair the session runs on now.
    try:
        model, effort = caller_pair(args.session)
    except PairUnreadable as exc:
        print("stay: the session's model and effort cannot be read (%s)" % exc)
        return
    # Only a coordinator, an orchestrator or an auditor moves: each is under remote control.
    resume = with_remote_control(with_pair(resume, model, effort), args.name)
    cwd = record.get("cwd") or ""
    if not os.path.isdir(cwd):
        die("home: the session's directory '%s' is not there; the session stays where it is"
            % cwd)
    import shlex
    import shutil
    cli = shutil.which(HOST_CLI) or HOST_CLI
    socket = home_socket(args.session)
    own = self_tty() or ""
    no_tab = home_no_tab()
    # The old tab's own session id, read before anything is made: once the session ends, its
    # title is the shell's, and the id is what names that tab and no other.
    old_id = ""
    if not no_tab and not DRY_RUN:
        try:
            old_id, _ = ITERM.identity(own)
        except Exception as exc:
            die("home: this session's tab cannot be read (%s); the session stays where it is"
                % (str(exc).splitlines() or [type(exc).__name__])[0])
        if not old_id:
            die("home: this session is not a tab of iTerm2's (%s), so no tab can take its "
                "place; the session stays where it is" % own)
    if DRY_RUN and not no_tab:
        old_id = "<old-tab-session-id>"
    # The move ends this session in its tab, and with it what the operator typed in its prompt
    # and has not sent: a prompt holding text, or one that cannot be read, keeps it there.
    if old_id and not DRY_RUN:
        try:
            held = prompt_text(lambda: ITERM.prompt_lines(own))
            why = "shows no prompt box" if held is None else "holds text"
        except Exception as exc:
            held, why = None, "cannot be read (%s)" % (
                str(exc) or type(exc).__name__).replace("\n", " ")
        if held != "":
            print("stay: the prompt on %s %s, so the move, which ends the session there, would "
                  "destroy what the operator typed and has not sent" % (own, why))
            return
    # The plan the session runs on, read on its own process: the home server starts with it, so
    # window 0 and every window after resume on it, whoever runs the move.
    config = process_config(pid)
    if config is None:
        print("home: the plan of process %s cannot be read: the resume runs on this caller's"
              % pid, file=sys.stderr)
    use_config(os.environ.get("CLAUDE_CONFIG_DIR", "") if config is None else config)
    # A coordinator's bar is read on the plan it runs on, now in force, not on its runner's.
    resume = with_coord_bar(resume, args.name, cwd)
    resume_line = " ".join(shlex.quote(w) for w in [cli] + resume)
    # The old tab is released by a watcher of the launcher, started beside the resume and
    # closing it only once the resumed host is proved running on this pane: a resume that
    # fails leaves both tabs, and the pane says so and stays open.
    release = ("pane=$(tty); %s home-release --tty %s --session-id %s --pane-tty \"$pane\" "
               "--resumed %s >> %s 2>&1 & watcher=$!; "
               % (shq(LAUNCHER_SH), shq(own), shq(old_id), shq(args.session),
                  shq(os.path.join(STATE_DIR, "home-release.log")))) if old_id else ""
    # The old session did not end in its wait: the launcher closes this server and its tab, so
    # no empty tab is left, and the hooks module of the old session says so there.
    abandon = ("%s home-release --abandon %s >> %s 2>&1 || echo 'the home server could not be "
               "closed: close this tab by hand'; "
               % (shq(LAUNCHER_SH), shq(socket), shq(os.path.join(STATE_DIR, "home-release.log"))))
    launch = ("cd %s && i=0 && while kill -0 %s 2>/dev/null; do "
              "if [ $i -ge %d ]; then echo 'the session did not end in its old place: it "
              "goes on there'; %ssleep 10; exit 1; fi; sleep 0.2; i=$((i+1)); done; "
              "%s%s; rc=$?; [ $rc -eq 0 ] && exit 0; %sprintf 'the resume of session %%s failed "
              "(exit %%s); resume it by hand: %%s\\n' %s \"$rc\" %s; "
              "exec \"${SHELL:-/bin/sh}\" -l"
              % (shq(cwd), pid, HOME_WAIT * 5, abandon, release, resume_line,
                 "kill $watcher 2>/dev/null; " if old_id else "", shq(args.session),
                 shq("cd %s && %s" % (shq(cwd), resume_line))))
    if DRY_RUN:
        print("home_server=%s" % socket)
        print("home_conf=%s" % plugin_path(HOME_CONF))
        print("home_window0=%s" % args.name)
        print("home_config=%s" % (os.environ.get("CLAUDE_CONFIG_DIR") or "none"))
        print("home_launch=%s" % launch)
        print("home_tab=%s" % ("none" if no_tab else "right of %s" % own))
        return
    program = "%s -l %s" % (LOGIN_SHELL, write_launch_script(launch, args.name, "home"))
    make_home(socket, args.name, cwd, program, "home")
    if no_tab:
        print("moved: %s (no tab: attach with %s -L %s attach)" % (socket, TMUX_BIN, socket))
        print("wait: %d" % HOME_WAIT)
        return
    tty, _ = open_home_tab(socket, args.name, own, "home")
    print("moved: %s, shown on %s" % (socket, tty))
    # How long window 0 waits for the session to end where it runs: the module holds what the
    # operator types until then, and says the move failed past it.
    print("wait: %d" % HOME_WAIT)


def resumed_host_running(pane_tty, session_id):
    """Whether the resumed host runs: its process on window 0's tty, or the host's registry
    entry for the session id naming a live process."""
    if host_cli_on(pane_tty) is not None:
        return True
    pid, _ = session_record(session_id)
    return bool(pid)


def abandon_home(socket):
    """Window 0's own failure, run by its script once the session did not end in its old place
    within HOME_WAIT: the home server `socket` is ended and the tab that shows it closed, so the
    move leaves nothing for the operator to close, and the session, still where it was, can be
    moved again by the next naming turn. Detached from the server it ends: the server's end
    hangs up every process of its windows, this one included."""
    if not socket.startswith(HOME_SOCKET_PREFIX):
        die("home-release: --abandon names a home server (%s...), not '%s'"
            % (HOME_SOCKET_PREFIX, socket))
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    # The tab's tty is the client's, read before the server ends: afterwards no client is listed.
    ttys = []
    try:
        done = tmux_call(["-L", socket, "list-clients", "-F", "#{client_tty}"])
        if done.returncode == 0:
            ttys = done.stdout.split()
    except TmuxError:
        pass
    ended = kill_watched_home(socket)
    closed = 0
    for tty in ttys:
        try:
            if ITERM.find(tty):
                ITERM.close(tty, "")
                closed += 1
        except SystemExit:
            print("home-release: the tab on %s could not be closed: close it by hand" % tty,
                  file=sys.stderr)
        trace_home(socket, "server", "abandoned (the session did not end in its old place)", tty)
    print("home-release: the session did not end in its old place; the server %s was %s and %d "
          "tab(s) closed" % (socket, "ended" if ended else "NOT ended", closed))
    if not ended:
        die("home-release: the home server %s was NOT ended: end it with %s -L %s kill-server"
            % (socket, TMUX_BIN, socket))


def cmd_home_release(args):
    """Close the tab a moved orchestrator left, once its resumed session is proved running:
    run by a watcher of window 0, beside the resume. Guarded by the proof (the resumed host on
    window 0's tty, or in the host's registry), by the tab's own session id, read before the
    move, and by the process table: a tab with a host still on it, or whose session is
    another's by then, is left as it is."""
    if args.abandon:
        return abandon_home(args.abandon)
    if not args.tty or not args.session_id or not args.pane_tty or not args.resumed:
        die("home-release: --tty, --session-id, --pane-tty and --resumed are required")
    if host_cli_on(args.tty) is not None:
        die("home-release: a host still runs on %s; the tab is left open" % args.tty)
    deadline = time.time() + SPAWN_TIMEOUT
    while not resumed_host_running(args.pane_tty, args.resumed):
        if time.time() >= deadline:
            die("home-release: the resumed session %s never showed on %s after %ds; the tab on "
                "%s is left open" % (args.resumed, args.pane_tty, SPAWN_TIMEOUT, args.tty))
        time.sleep(0.3)
    # The one line that says « moved »: written only now that window 0 runs the session.
    close_log("home", "session %s moved into its home session: resumed on %s" % (args.resumed, args.pane_tty),
              echo=False)

    async def go(iterm2, connection):
        app = await iterm2.async_get_app(connection)
        _, _, sess = await find_tab(app, args.tty)
        if sess is None:
            return "gone"
        if sess.session_id != args.session_id:
            return "other"
        await sess.async_close(force=True)
        return "closed"
    said = run(go)
    if said == "other":
        die("home-release: the tab on %s is no longer the one the move left (%s); it is left "
            "open" % (args.tty, args.session_id))
    print("home-release: the tab on %s was %s" % (args.tty, "already closed" if said == "gone"
                                                  else "closed"))


# --- a new deploy: the home servers read its conf ---------------------------------------
#
# A deploy installs a new commit of the plugins in a directory of its own, and a running session
# keeps the commit it started on. A home server takes nothing else from a commit than its conf, so
# the hooks module of a session that sees the newer install runs that commit's `home-reload`: every
# live home server reads the new conf, with no restart. No server is replaced and no agent moves.


def live_homes():
    """The socket names of the home servers that answer, in order."""
    try:
        names = os.listdir(os.path.dirname(home_socket_path(HOME_SOCKET_PREFIX)))
    except OSError:
        names = []
    return sorted(n for n in names if n.startswith(HOME_SOCKET_PREFIX) and home_answers(n))


def cmd_home_reload(_args):
    """Every live home server reads this commit's conf again, with no restart: run by the
    hooks module of a session that sees this commit installed over its own. One line per
    server; exit 1 when one was not reloaded."""
    failed = 0
    for socket in live_homes():
        try:
            done = tmux_call(["-L", socket, "source-file", HOME_CONF])
        except TmuxError as exc:
            print("home-reload: %s not reloaded: %s" % (socket, exc))
            failed += 1
            continue
        if done.returncode != 0:
            print("home-reload: %s not reloaded: %s" % (socket, tmux_refusal(done)))
            failed += 1
            continue
        print("home-reload: %s reloaded %s" % (socket, HOME_CONF))
        agent = agent_socket()
        if agent:
            # A server started without the agent, or whose session lost it to a client attached
            # over ssh: its next windows reach it again.
            try:
                tmux_call(["-L", socket, "set-environment", "-g", "SSH_AUTH_SOCK", agent, ";",
                           "set-environment", "-t", HOME_SESSION, "-u", "SSH_AUTH_SOCK"])
            except TmuxError as exc:
                print("home-reload: %s keeps its ssh agent variable: %s" % (socket, exc))
    if failed:
        sys.exit(1)


# --- subcommands -----------------------------------------------------------------

def row_with_flags(row, is_self, hidden):
    """A listing row with its trailing marks: `self` for the caller's own, `hidden` for a pane
    behind a maximized sibling."""
    if is_self:
        row += " | self"
    if hidden:
        row += " | hidden"
    return row


def row_for(w, t, tty, title, name, is_self, hidden):
    """One listing row, formatted and nothing else, so its shape is read without an app.

    The session name sits beside the tab title because they answer different questions:
    the title says what the session is doing right now, the name says who it is. A caller
    launched by hand carries no name, and `(host default)` says that rather than leaving
    a column an orchestrator would read as a name."""
    if name == UNREADABLE_NAME:
        shown = "(name unreadable)"
    else:
        shown = name or "(host default)"
    return row_with_flags("w%d/t%d | %s | %s | %s" % (w, t, tty, title, shown), is_self, hidden)


def tmux_client_socket(tty):
    """The home server whose tmux client runs on a tty, or "" when no such client does.

    A home session's tab runs `tmux -L orch-<id> attach -t home` and nothing else: it displays
    the server's windows, and its host is in window 0 of that server, not on this tty. Read
    from the process table, so a listing never takes it for a session."""
    if not tty:
        return ""
    client = os.path.basename(TMUX_BIN)
    for _, command in ps_rows(tty):
        words = command.split()
        if len(words) < 2 or os.path.basename(words[0]) != client or "attach" not in words:
            continue
        if "-L" in words and words.index("-L") + 1 < len(words):
            socket = words[words.index("-L") + 1]
            if socket.startswith(HOME_SOCKET_PREFIX):
                return socket
    return ""


def client_row(w, t, tty, socket, is_self, hidden):
    """The listing row of a tab that shows a home server's windows: the tab is named as the
    client it is, and carries neither the title of the window it shows nor a host's name, so
    no reader takes it for a session of its own."""
    return row_with_flags("w%d/t%d | %s | tmux client | tmux client of home (%s) — displays "
                          "its windows" % (w, t, tty, socket), is_self, hidden)


def chain_holders():
    """Every chain entry's tab id, mapped to the tty of the chain file that holds it."""
    held = {}
    if not os.path.isdir(CHAINS_DIR):
        return held
    for name in sorted(os.listdir(CHAINS_DIR)):
        if name.endswith(".jsonl"):
            tty = chain_tty(name)
            for e in chain_read(tty):
                held.setdefault(e["tab_id"], tty)
    return held


def orphan_lines(listed):
    """One line per listed agent whose orchestrator has ended, saying whose it was.

    An orchestrator that ended before any successor took its chain leaves agents whose tabs
    no live session claims, and nothing on screen tells whose they are. `listed` is
    `(place, tty, stable id)` per row. The line holds no ` | `, so a reader of the rows (the
    stop gate's) skips it."""
    held, lines = chain_holders(), []
    live = live_host_ttys()
    if live is None:
        # An unreadable process table proves nothing: reading it as « nobody runs » named
        # every orchestrator ended.
        return lines
    for place, tty, stable in listed:
        holder = held.get(stable)
        if not holder:
            continue
        if holder not in live:
            lines.append("orphan: %s (%s) is a worker of the orchestrator on %s, which has "
                         "ended" % (tty, place, holder))
    return lines


async def list_rows(app):
    """One row per session, hidden panes included and marked. A pane behind a maximized
    sibling is what the host extension's review views make of an agent's tab; a listing
    that dropped it made a live agent unfindable and unclosable (§25).

    The caller's own row is marked `self`, read the way `--right-of self` reads it, so an
    orchestrator knows which tab is its own BEFORE it anchors, moves or closes anything —
    the reading a layout repair once went without (§38)."""
    own = self_tty() or ""
    own_server = os.path.basename(os.environ.get("TMUX", "").split(",")[0])
    lines, listed = [], []
    for wi, w in enumerate(app.windows, 1):
        for ti, t in enumerate(w.tabs, 1):
            visible = {s.session_id for s in t.sessions}
            for s in t.all_sessions:
                tty = await session_tty(s)
                # A session with no tty from the app nor from its job's pid (not attached yet)
                # has no process to read its name from: listed with a dash, its name unreadable.
                shown = tty or "-"
                title = await s.async_get_variable("autoName") or ""
                is_self, hidden = bool(own) and tty == own, s.session_id not in visible
                socket = tmux_client_socket(tty)
                if socket:
                    lines.append(client_row(wi, ti, shown, socket, is_self, hidden))
                    # An auditor behind this tab is listed too, on its own tty; the caller's own
                    # server is left out, its windows being listed already.
                    auditor = None if socket == own_server else home_auditor(socket)
                    if auditor:
                        lines.append(row_for(wi, ti, auditor[0], title, auditor[1],
                                             bool(own) and auditor[0] == own, hidden))
                else:
                    name = session_name_on(tty) if tty else UNREADABLE_NAME
                    lines.append(row_for(wi, ti, shown, title, name, is_self, hidden))
                listed.append(("w%d/t%d" % (wi, ti), shown, t.tab_id))
    lines += orphan_lines(listed)
    return lines


def cmd_list(_args):
    chosen = terminal()
    for line in chosen.rows() or []:
        print(line)
    if chosen is ITERM and agents_socket() and not DRY_RUN and home_answers(agents_socket()):
        # The agents of a session in no home are the windows of a server of their own.
        for line in AgentsHome(agents_socket()).rows() or []:
            print(line)
    if chosen is not ITERM:
        # The tabs a home caller did not make as windows are still its to see: the
        # coordinator's, an auditor's. An app that cannot answer does not hide the windows.
        try:
            lines = ITERM.rows() or []
        except SystemExit:
            print("list: the iTerm2 tabs could not be listed; only the home session's windows "
                  "are shown", file=sys.stderr)
            return
        for line in lines:
            print(line)


def write_prompt_file(prompt, title):
    os.makedirs(PROMPTS_DIR, exist_ok=True)
    path = state_file_path("prompt", title, "txt")
    with open(path, "w") as fh:
        fh.write(prompt)
    return path


def title_role(title):
    """`Orch`, `Coord`, `Audit` or `Work`, the written word of the role the title names, else
    empty. A qualified auditor's name (« Audit neutre : <subject> ») is an auditor's too."""
    found = ROLE_PREFIX.match(title)
    if found:
        return _FORMER_WORD.get(found.group(1), found.group(1))
    return AUDIT if AUDIT_NAME_SHAPE.match(title) else ""


def default_removed(role):
    """The tools a session of this role is not given unless its spawn keeps them. An agent
    (or a title of no role) loses the three an orchestrator alone calls and what an
    implementer never calls, an orchestrator the servers it never calls, and a coordinator or
    an auditor those and the review tools. A session of no role keeps `Workflow`
    (`/implement:workflow`)."""
    if role not in ORCH_TOOLS_KEPT:
        lean = LEAN_REMOVED if role else tuple(n for n in LEAN_REMOVED if n != "Workflow")
        return lean + ORCH_TOOLS + AGENT_UNUSED
    return LEAN_REMOVED + (ORCH_UNUSED if role == ORCH else WATCHER_UNUSED)


def plugins_off(role, keep=()):
    """The `enabledPlugins` entries that turn off what this role never uses, one per key of the
    host's install record; a spawn that keeps `mcp__pr-review` keeps the pr-review plugins. A
    record that cannot be read turns nothing off: a spawn is never refused for it."""
    names = ROLE_PLUGINS_OFF.get(role, ())
    if PR_REVIEW_SERVER in keep:
        names = tuple(name for name in names if name not in PR_REVIEW_PLUGINS)
    if not names:
        return {}
    try:
        with open(os.path.join(host_config_dir(), "plugins", "installed_plugins.json")) as fh:
            record = json.load(fh)
    except (OSError, ValueError):
        return {}
    plugins = record.get("plugins") if isinstance(record, dict) else None
    if not isinstance(plugins, dict):
        return {}
    return {key: False for key in plugins if key.partition("@")[0] in names}


def carried_tools(words, title):
    """`(keep, drop)`: what a running session's launch line (`words`, its host's argv) removed
    beyond, or left out of, the default set of `title`'s role, so a rotation's replacement is
    given the same tools. A launch that removed nothing by `--disallowedTools` carries nothing:
    it was not made by this launcher."""
    words = list(words or [])
    if "--disallowedTools" not in words:
        return [], []
    at = words.index("--disallowedTools") + 1
    removed = []
    while at < len(words) and not words[at].startswith("-"):
        removed.append(words[at])
        at += 1
    default = default_removed(title_role(title))
    return ([n for n in default if n not in removed], [n for n in removed if n not in default])


# A review session's title: the review word (core's names.ts), or, as sessions already running
# carry it, a title of any role word whose subject starts with « review » (hooks/review.ts,
# isReviewSessionName, reads a worker's alone).
REVIEW_TITLE = re.compile(r"^(?:(?:%s) ?:|\S+ ?: review) \S" % "|".join(NAMES["review"]))
REVIEW_TOOL = "mcp__orchestrator__review"


def removed_tools(title, keep=(), drop=()):
    """The default set for this title's role, less what the spawn keeps, plus what it drops;
    each name once, in the order they were first given. A review session keeps the review tool:
    on a head its orchestrator pushed itself, the forge refuses the orchestrator's verdict (a
    review is made by another session), and the review session records its own pass or fail."""
    if REVIEW_TITLE.match(title):
        keep = tuple(keep) + (REVIEW_TOOL,)
    names = [n for n in default_removed(title_role(title)) if n not in keep]
    for name in drop:
        if name not in names:
            names.append(name)
    return names


_plugin_dir_said = []


def caller_plugin_launch(plugin_set=False):
    """`(plugin_dirs, enabled_plugins)` of the calling host's own launch: each `--plugin-dir`
    it was started with, and the `enabledPlugins` entries of its `--settings`. A session run
    on a plugin directory is tested on it, and an agent it spawns would otherwise load the
    installed plugin, whose hooks write none of what the tested one writes. Empty for a caller
    that is not a registered host session or has no plugin directory, which leaves the launch
    as it always was. A launch that cannot be read is said once on stderr and also leaves it
    so: a spawn is never refused for it.

    `plugin_set` is an auditor's successor's: it keeps its predecessor's plugin set with or
    without a plugin directory, as it keeps its pair. An auditor the operator runs without
    the plugin stays neutral across its successions."""
    sid = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    pid, record = session_record(sid) if sid else (None, None)
    if not pid:
        return [], {}
    words = host_argv(pid)
    if not words:
        if not _plugin_dir_said:
            _plugin_dir_said.append(True)
            print("spawn: the launch of process %s cannot be read, so the agent does not "
                  "inherit its plugin directory" % pid, file=sys.stderr)
        return [], {}
    args = words[1:]
    cwd = record.get("cwd") or ""
    dirs, settings_words = [], []
    i = 0
    while i < len(args):
        option, eq, value = args[i].partition("=")
        i += 1
        if option not in ("--plugin-dir", "--settings"):
            continue
        if not eq:
            if i >= len(args):
                break
            value = args[i]
            i += 1
        if option == "--settings":
            settings_words.append(value)
        elif value:
            dirs.append(value if os.path.isabs(value) or not cwd
                        else os.path.normpath(os.path.join(cwd, value)))
    if not dirs and not plugin_set:
        return [], {}
    enabled = {}
    for word in settings_words:
        try:
            parsed = json.loads(word)
        except ValueError:
            try:
                with open(word) as fh:
                    parsed = json.load(fh)
            except (OSError, ValueError):
                continue
        plugins = parsed.get("enabledPlugins") if isinstance(parsed, dict) else None
        if isinstance(plugins, dict):
            enabled.update(plugins)
    return dirs, enabled


def host_cuts(role):
    """The settings that stop the host adding to a session what nobody reads there. An agent
    is read by its orchestrator alone, so it loses the away recap and the silent-turn
    reminder too; every other role is read by the operator, who keeps both, and only the
    token countdown goes (its figure is not the gate the module measures)."""
    env = {TOTAL_TOKENS_ENV: "off"}
    cuts = {}
    if role == WORKER:
        cuts["awaySummaryEnabled"] = False
        env[SILENT_TURN_ENV] = "0"
    cuts["env"] = env
    return cuts


def status_line_of(dir_):
    """The `statusLine` a session in `dir_` runs under: the last of the user's settings, the
    project's and the project's local ones that sets it, or None. A file that cannot be read is
    skipped: a spawn is never refused for it."""
    line = None
    project = os.path.join(dir_, '.claude')
    for path in (os.path.join(host_config_dir(), "settings.json"),
                 os.path.join(project, "settings.json"),
                 os.path.join(project, "settings.local.json")):
        try:
            with open(path) as fh:
                value = json.load(fh).get("statusLine")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(value, dict):
            line = value
    return line


def with_coord_bar(words, name, dir_):
    """The resume `words` of a coordinator carry its 2 s bar, as its launch does, whether or not
    the session it resumes was launched with it: the bar goes into the `--settings` JSON they
    replay, or into a new one before `--resume`. A settings file is replayed as it is."""
    line = status_line_of(dir_) if title_role(name) == COORD else None
    if not line:
        return words
    bar = dict(line, refreshInterval=COORD_BAR_SECONDS)
    words = list(words)
    if "--settings" in words[:-1]:
        at = words.index("--settings") + 1
        try:
            settings = json.loads(words[at])
        except ValueError:
            return words
        if isinstance(settings, dict):
            words[at] = json.dumps(dict(settings, statusLine=bar), separators=(",", ":"))
        return words
    at = words.index("--resume")
    return words[:at] + ["--settings", json.dumps({"statusLine": bar}, separators=(",", ":"))] + words[at:]


def build_command(dir_, title, model, mode, prompt_file, remote_control="", mcp_file="",
                  account_connectors=False, effort="", keep_tools=(),
                  drop_tools=(), keep_synced_skills=False, session=(), plugin_dirs=(),
                  caller_plugins=None, reports_to="", brief="", extra_settings=None, tier="",
                  compact_window=0, predecessor=""):
    """The command iTerm2 runs in the new tab. It is HANDED to the app, never typed, so
    its length and its bytes stop being a hazard. No model argument at all when neither a
    tier nor an explicit identifier says which: the host's own default is the right
    answer, and a name hardcoded here would be a routing decision taken for every
    operator."""
    # The ABSOLUTE path, resolved from the environment the orchestrator has. The tab runs
    # the launch through a login shell now (§22), so a bare name would usually resolve —
    # but finding the program must not depend on the operator's dotfiles: a profile that
    # breaks PATH would kill the launch, and the session would die before its tty could be
    # read, which is how the first spawn under the bare default died.
    import shutil
    cli_path = shutil.which(HOST_CLI) or HOST_CLI
    parts = ["cd %s" % shq(dir_),
             # Marks this session as launcher-spawned: the module's kill guard (hooks/guards.ts)
             # is active only where this is set, and the operator's own sessions never carry it.
             "export ORCHESTRATOR_SPAWNED=1",
             "printf '\\033]0;%%s\\007' %s" % shq(title),
             None]
    if prompt_file:
        # The file of the prompt this launch types: the module reads it to tell that prompt, a
        # brief, from words the operator types in the session (hooks/op-question.ts).
        parts.insert(2, "export ORCHESTRATOR_PROMPT_FILE=%s" % shq(prompt_file))
    # The plan the session runs on is the command's: a tab's login shell, or a home server
    # started before, would otherwise give it another one. Plan 1 is the variable unset.
    config = os.environ.get("CLAUDE_CONFIG_DIR", "")
    parts.insert(2, "export CLAUDE_CONFIG_DIR=%s" % shq(config) if config
                 else "unset CLAUDE_CONFIG_DIR")
    if title_role(title) == AUDIT:
        # A marker the session carries in its own environment. The auditor's name is read
        # from the process table, which cannot give it back for a session launched without
        # one, and that session must still be known for an auditor.
        parts.insert(2, "export ORCHESTRATOR_AUDITOR=1")
    if reports_to:
        # The orchestrator the brief names, read by the hooks module's relay when no chain
        # names a live owner for this session's tty: a chain outlives its owner's tab, and an
        # orchestrator relaunched without --successor leaves its agents in a dead one.
        parts.insert(2, "export ORCHESTRATOR_REPORTS_TO=%s" % shq(reports_to))
    if predecessor:
        # The session a successor takes over from: it still runs, under the successor's own name,
        # while the successor starts, and the module's twin check (hooks/background.ts) leaves it out.
        parts.insert(2, "export ORCHESTRATOR_SUCCEEDS=%s" % shq(predecessor))
    if tier:
        # The capability tier the session was launched on, for what records its events
        # (telemetry reads it by the name core's ENV declares). A launch by a model's name,
        # or on the caller's own pair, exports none.
        parts.insert(2, "export ORCHESTRATOR_TIER=%s" % shq(tier))
    if brief:
        # The brief the session starts on, measured by the module's gauge at its first measure
        # beside the starting context (the measure file's `start`).
        parts.insert(2, "export ORCHESTRATOR_BRIEF=%s" % shq(brief))
    cli = [shq(cli_path)]
    if model:
        cli += ["--model", shq(model)]
    # Right after the model, which it qualifies; none typed leaves the host's own default.
    if effort:
        cli += ["--effort", shq(effort)]
    # The plugin directories the caller runs on, ahead of the many-valued options below.
    for plugin_dir in plugin_dirs:
        cli += ["--plugin-dir", shq(plugin_dir)]
    # The lean tool set (§65). `--disallowedTools` takes several values like `--mcp-config`,
    # so whatever follows it is read as another tool name: it goes before another option and
    # never last, ahead of the strict flag and the server file so that pair stays closed by
    # `--permission-mode`.
    removed = removed_tools(title, keep_tools, drop_tools)
    if removed:
        cli += ["--disallowedTools"] + [shq(name) for name in removed]
    # The launch is strict by DEFAULT, and hands the session a configuration file of its
    # own when it has servers to load (§42). Strict alone would leave an agent with no
    # server of any scope — not the project's, but not the operator's or the account's
    # either, which is what the first answer to this section got wrong; the file puts back
    # exactly the ones the orchestrator chose. `--account-connectors` drops strict for ONE
    # chosen spawn, so the session also loads the account's own connectors — the ones
    # sessions the operator opens by hand already load, and which strict excludes from
    # every other spawn — while the chosen servers below still travel exactly as before.
    # The pair goes BEFORE --permission-mode: the host's --mcp-config takes several values,
    # so whatever follows it is read as another file, and the prompt placed there was read
    # as one.
    if not account_connectors:
        cli += ["--strict-mcp-config"]
    if mcp_file:
        cli += ["--mcp-config", shq(mcp_file)]
    cli += ["--permission-mode", shq(mode)]
    # The session an orchestrator's home server is named after: the one it resumes, or the id
    # a new one is given, so the server's name is known before the session starts.
    cli += [shq(word) for word in session]
    # An agent is driven by its orchestrator alone (§39): remote control comes up OFF for
    # everyone but a successor, an auditor and an orchestrator woken or opened, which the
    # operator also drives from the host's remote client (§52). The setting and the flag below
    # are mutually exclusive — only those carry the flag, and they carry no such setting.
    # A settings file the caller gives (a bench opening's) comes first: every key the launcher
    # sets below replaces the file's.
    settings = dict(extra_settings or {})
    # The host's ← on an empty prompt moves a busy session to the background once its tool ends,
    # as a fork that loses its name and the message he had just typed (mini-tech2, 2026-12-11 to
    # 12-15: he typed, then switched panes, and a bare ← reached the session). Agent view off
    # for every launched session, as the operator asked on 2026-12-11; his own sessions keep it.
    settings["disableAgentView"] = True
    if not remote_control:
        settings["remoteControlAtStartup"] = False
    # Dropping strict reopens the project's own "enable these MCP servers?" dialog that
    # strict had made moot — a fresh session parked on it never reads its brief, and nobody
    # sits at that keyboard (§42's own reasoning). Pre-answered here, for this spawn only,
    # the way every launch pre-answered it before the catalogue existed.
    if account_connectors:
        settings["enableAllProjectMcpServers"] = True
    if not keep_synced_skills:
        settings[SYNCED_SKILLS_SETTING] = False
    # The plugins this role never uses, off; then the caller's enabledPlugins, so the tested
    # plugin stays the one that loads (or, for an auditor's successor, the plugin set its
    # predecessor ran on). Both under a settings file's entries for the same plugin, and no
    # other key of the caller's settings.
    off_for = REVIEW_SESSION if REVIEW_TITLE.match(title) else title_role(title)
    plugins = dict(plugins_off(off_for, keep_tools), **(caller_plugins or {}))
    if plugins:
        settings["enabledPlugins"] = dict(plugins, **settings.get("enabledPlugins", {}))
    settings.update(host_cuts(title_role(title)))
    line = status_line_of(dir_) if title_role(title) == COORD else None
    if line:
        settings["statusLine"] = dict(line, refreshInterval=COORD_BAR_SECONDS)
    if compact_window:
        # The launch's own compaction window: --compact-window, else a `Work:` agent's default (the operator's
        # answer of 2026-12-12T09:39:15Z). It rides in the launch's --settings env: a shell export loses
        # to the operator's settings.json env in this version of the host.
        settings["env"][COMPACT_WINDOW_ENV] = str(compact_window)
    cli += ["--settings", shq(json.dumps(settings, separators=(",", ":")))]
    # The prompt goes BEFORE the options that follow it, and --name is the LAST of them or
    # next to last. `ps` shows a command line with the shell's quoting gone, so whatever
    # follows --name runs into the name: with the prompt there, every spawned session's
    # name read the title followed by the whole brief, and the listing that was meant to
    # say who a session is said that instead. The host takes the prompt before its options.
    if prompt_file:
        cli.append('"$(cat %s)"' % shq(prompt_file))
    # The title is the session's name: the host shows it in its prompt, its resume picker
    # and the terminal title, and applies a variant when a live session already holds it.
    # Without it two sessions in one checkout share the host's stem and differ only by a
    # reference (§24).
    cli += ["--name", shq(title)]
    # Only a successor, an auditor and an orchestrator woken or opened get it: the operator drives his orchestrators and
    # their auditors from the host's remote client as well as from the tab, and an agent is
    # driven by its orchestrator alone (§39, §52). A first instantiation is the operator's
    # own hand, and his launch line.
    if remote_control:
        cli += ["--remote-control", shq(remote_control)]
    parts[-1] = "exec " + " ".join(cli)
    return " && ".join(parts)


def write_launch_script(command, title, kind="launch"):
    """The launch goes to a FILE and the app is asked to run `<login shell> -l <file>`.

    The app executes what it is given as the session's program, splitting it into words
    itself: a compound command handed over raw is not run by any shell, the session dies
    the moment it is born, and the tty read a breath later belongs to nothing — observed
    as SESSION_NOT_FOUND on the first live spawn. Quoting the whole thing for that
    tokenizer is the same losing game the typed version played. A path has no quoting."""
    os.makedirs(PROMPTS_DIR, exist_ok=True)
    path = state_file_path(kind, title, "sh")
    with open(path, "w") as fh:
        # The caller's session identity and nesting marks stay out of the tab, in the file and not
        # in the command, which a launch prints and a test bounds: the app's environment may be
        # a session's, and a session launched there took itself for that session's child (no
        # transcript of its own: row 451).
        fh.write("#!/bin/sh\n" + nesting_unset() + "\n" + command + "\n")
    return path


def shq(s):
    """`shlex.quote` treats `-` as a safe character and leaves a value starting with it
    bare — `--title-free --title=--evil` then emitted `--name --evil`, which the host read
    as its own option instead of the name's value. Force the quotes whenever the first
    character is a dash, whatever `shlex.quote` would otherwise decide."""
    import shlex
    q = shlex.quote(s)
    if s.startswith("-") and q == s:
        q = "'" + s.replace("'", "'\\''") + "'"
    return q


# The host's record of the directories it trusts: its own `.claude.json`, which lives in the account's
# configuration directory when CLAUDE_CONFIG_DIR names one (a second account), else in the home.
TRUST_FILE = os.environ.get("ORCHESTRATOR_TRUST_FILE") or os.path.join(
    os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~"), ".claude.json")


def use_config(config):
    """Run the rest of this command on the plan whose configuration directory is `config`
    ("" is plan 1, the host's default): the variable the launch exports and the home server
    starts with, the trust record and the transcripts' folder follow it, unless the suite's own
    overrides name them."""
    global TRUST_FILE, PROJECTS_DIR
    if config:
        os.environ["CLAUDE_CONFIG_DIR"] = config
    else:
        os.environ.pop("CLAUDE_CONFIG_DIR", None)
    TRUST_FILE = os.environ.get("ORCHESTRATOR_TRUST_FILE") or os.path.join(
        config or os.path.expanduser("~"), ".claude.json")
    PROJECTS_DIR = os.environ.get("ORCHESTRATOR_PROJECTS_DIR") or (
        os.path.join(config, "projects") if config else os.path.expanduser("~/.claude/projects"))


@contextlib.contextmanager
def on_plan(config):
    """The launcher's readings on the plan (configuration directory) of another process; None, a
    plan that cannot be read, leaves them on the command's own."""
    if config is None:
        yield
        return
    before = os.environ.get("CLAUDE_CONFIG_DIR", "")
    use_config(config)
    try:
        yield
    finally:
        use_config(before)


def sleeper_config(title):
    """The configuration directory the orchestrator `title` slept on, from the sleeping record
    (`config`; absent is plan 1, ""), or None when no record names it or the record cannot be
    read: a wake without a record runs on its caller's plan."""
    try:
        with open(os.path.join(STATE_DIR, "sleeping.json")) as fh:
            records = json.load(fh)
    except (OSError, ValueError):
        return None
    wanted = current_name(title)
    for record in records if isinstance(records, list) else []:
        if isinstance(record, dict) and isinstance(record.get("name"), str) \
                and current_name(record["name"]) == wanted:
            config = record.get("config")
            return config if isinstance(config, str) else ""
    return None


def switched_plan():
    """The plan, "1" or "2", of the operator's last switch order (`coordinator.sh facts --switch`)
    when the calling session was launched before it, else "": one launched since was put on its
    plan after the order."""
    try:
        with open(os.path.join(STATE_DIR, "plan-switch.json")) as fh:
            order = json.load(fh)
        plan, at = order["plan"], datetime.datetime.strptime(order["at"], "%Y-%m-%dT%H:%M:%SZ")
        record = session_record(os.environ.get("CLAUDE_CODE_SESSION_ID", ""))[1]
        older = record["startedAt"] / 1000 < at.replace(tzinfo=datetime.timezone.utc).timestamp()
    except (OSError, ValueError, KeyError, TypeError):
        return ""
    return plan if older and plan in ("1", "2") else ""


# The plans: plan 1 is the host's default configuration directory, plan 2 the second account's,
# both under the home (`resume-window.json`).
PLAN1_DIRNAME, PLAN2_DIRNAME = RESUME["CLAUDE_CONFIG_DIR_of_plans"]
# A quota reading older than this is no reading (core's QUOTA_STALE_AFTER_MS).
QUOTA_STALE_AFTER = 30 * 60
# The length of each quota window, in seconds.
WINDOW_SPANS = {"five_hour": 5 * 3600, "seven_day": 7 * 86400}


def plan_of_config(config):
    """`1` for plan 1 (a CLAUDE_CONFIG_DIR unset or the default's), `2` for plan 2's, else None."""
    path = (config or "").rstrip("/")
    home = os.path.expanduser("~")
    if path in ("", os.path.join(home, PLAN1_DIRNAME)):
        return "1"
    return "2" if path == os.path.join(home, PLAN2_DIRNAME) else None


def same_plan(first, second):
    """Whether two configuration directories are one plan: the same plan number, else the same path."""
    plans = plan_of_config(first), plan_of_config(second)
    return plans[0] == plans[1] if None not in plans else first.rstrip("/") == second.rstrip("/")


def config_of_plan(plan):
    """The configuration directory of plan 1 ("") or plan 2."""
    return "" if plan == "1" else os.path.join(os.path.expanduser("~"), PLAN2_DIRNAME)


def quota_window(value):
    """The used percentage of a window of a quota file, or None when it is no window: core's
    parseQuota asks both figures, finite numbers."""
    if not isinstance(value, dict):
        return None
    used, resets = value.get("used_percentage"), value.get("resets_at")
    for figure in (used, resets):
        if isinstance(figure, bool) or not isinstance(figure, (int, float)) \
                or figure != figure or figure in (float("inf"), float("-inf")):
            return None
    return float(used)


def quota_readings(now=None):
    """`{plan: [(used, resets_at, span)]}` of each plan whose quota file under `<state>/quota/` is a
    fresh reading, `span` the window's length in seconds. A file core's parseQuota refuses (another
    version, a missing field, a window that is no window, no window at all), a stale one and an
    account of no known plan are skipped; the newest reading of a plan counts."""
    now = time.time() if now is None else now
    newest = {}
    directory = os.path.join(STATE_DIR, "quota")
    try:
        names = sorted(os.listdir(directory))
    except OSError:
        return {}
    for name in names:
        if not name.endswith(".json"):
            continue
        try:
            with open(os.path.join(directory, name)) as fh:
                record = json.load(fh)
            at = datetime.datetime.strptime(record["at"], "%Y-%m-%dT%H:%M:%SZ").replace(
                tzinfo=datetime.timezone.utc).timestamp()
            version, account, config = record["version"], record["account"], record["config"]
            windows = [(w, record[w]) for w in ("five_hour", "seven_day") if w in record]
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
        used = [quota_window(value) for _, value in windows]
        if isinstance(version, bool) or version != 1 or not windows or None in used \
                or not isinstance(account, str) or not re.match(r"^[A-Za-z0-9-]{1,64}\Z", account) \
                or not isinstance(config, str) or not config or now - at > QUOTA_STALE_AFTER:
            continue
        plan = plan_of_config(config)
        if plan is None:
            continue
        if plan not in newest or at > newest[plan][0]:
            newest[plan] = (at, [(u, float(value["resets_at"]), WINDOW_SPANS[label])
                                 for u, (label, value) in zip(used, windows)])
    return {plan: readings for plan, (_, readings) in newest.items()}


def quota_room(now=None):
    """`{plan: percent left}` of each plan whose quota file is a fresh reading: the room of a plan
    is what its fuller window leaves."""
    return {plan: 100 - max(used for used, _, _ in readings)
            for plan, readings in quota_readings(now).items()}


# The pace of a window is read as the status line reads it (statusline.sh `window_pace`): once a
# tenth of the window has gone, its projected use at the reset is used * span / elapsed, and it is
# « short » from 105 % on, the quota gone before the reset.
PACE_SHORT_FROM = 105


def projected_use(reading, now):
    """The use, in %, a window `(used, resets_at, span)` reaches at its reset at its pace so far, and
    whether that pace could be read: not before a tenth of the window has gone, nor with a reset
    outside the window, where the use as it stands is given instead."""
    used, resets, span = reading
    remaining = resets - now
    if not 0 < remaining <= span or (span - remaining) * 10 < span:
        return used, False
    return used * span / (span - remaining), True


def pace_plan(config, now=None):
    """The configuration directory a fresh worker or reviewer is launched on, instead of its
    caller's `config`, or None to leave it there: its plan's pace is « short » in either window,
    and the other plan's windows are all projected under 100 % at their reset. Both plans need a
    fresh reading; one missing, or a caller on no known plan, leaves the session where it is."""
    mine = plan_of_config(config)
    if mine is None:
        return None
    now = time.time() if now is None else now
    readings = quota_readings(now)
    other = "2" if mine == "1" else "1"
    if mine not in readings or other not in readings:
        return None
    mine_pace = [projected_use(r, now) for r in readings[mine]]
    # A pace not readable yet is short only when the window is already used up.
    if not any(projected >= (PACE_SHORT_FROM if read else 100) for projected, read in mine_pace):
        return None
    if any(projected >= 100 for projected, _ in (projected_use(r, now) for r in readings[other])):
        return None
    return config_of_plan(other)


def route_plan(choice):
    """The configuration directory a new orchestrator is born on, or None: `1` or `2` name it,
    `auto` takes the plan with the most room by the quota files, and gives None, said on stderr,
    when it has no fresh reading of both plans or they leave equal room: the session then stays
    on the plan it would run on anyway (its caller's, a wake's sleeper's)."""
    if choice in ("1", "2"):
        return config_of_plan(choice)
    room = quota_room()
    if "1" in room and "2" in room and room["1"] != room["2"]:
        return config_of_plan("1" if room["1"] > room["2"] else "2")
    print("spawn: --plan auto has no fresh quota reading of both plans, or they leave equal "
          "room: it stays on the plan it would run on without --plan", file=sys.stderr)
    return None


# The key either answer to the host's browser extension dialog writes in the account's record,
# and the host's command whose default toggle writes it too, with no dialog.
BROWSER_DIALOG_ANSWER = 'claudeInChromeDefaultEnabled'
BROWSER_SETTINGS_COMMAND = '/chrome'


def unpassed_first_start(record, mode):
    """The first-start step of the host that a session launched in `mode` on the account of
    `record`, its own state file, would stop on, named with its key, or "". Read on the host's own
    code: the onboarding shows until `hasCompletedOnboarding` is true; the browser extension
    dialog is offered, outside bypassPermissions, while neither answer is recorded, the record
    carries the extension and the host's cached gate is on. The host then looks for the extension
    again and offers nothing when the record is stale, which only its own run can tell."""
    if record.get("hasCompletedOnboarding") is not True:
        return "the onboarding (hasCompletedOnboarding)"
    if mode == "bypassPermissions":
        return ""
    paired, gates = record.get("chromeExtension"), record.get("cachedGrowthBookFeatures")
    detected = (record.get("cachedChromeExtensionInstalled") is True
                or (isinstance(paired, dict) and bool(paired.get("pairedDeviceId"))))
    offered = isinstance(gates, dict) and gates.get("tengu_chrome_auto_enable") is True
    if detected and offered and BROWSER_DIALOG_ANSWER not in record:
        return "the browser extension dialog (%s absent)" % BROWSER_DIALOG_ANSWER
    return ""


def refuse_unpassed_account(config, mode):
    """Refuse a launch onto the account of configuration directory `config` ("" is plan 1's) that
    would stop on a first-start dialog nobody answers. A record that cannot be read, or carries
    neither key the host writes from its first starts, says nothing: a warning, and the launch
    goes on, its own verification reporting a dialog that blocks it. Read only."""
    path = os.path.join(config or os.path.expanduser("~"), ".claude.json")
    try:
        with open(path) as fh:
            record = json.load(fh)
        if not isinstance(record, dict) \
                or not {"hasCompletedOnboarding", "numStartups"} & set(record):
            raise ValueError("it carries neither hasCompletedOnboarding nor numStartups")
    except (OSError, ValueError) as exc:
        print("spawn: warning: whether the account of %s passed its first-start dialogs is "
              "unknown (%s); launching anyway" % (path, exc), file=sys.stderr)
        return
    missing = unpassed_first_start(record, mode)
    if missing:
        environment = ("CLAUDE_CONFIG_DIR=%s" % shq(config) if config
                       else "env -u CLAUDE_CONFIG_DIR")
        unshown = ("; if it shows none, type %s there and select « Turn on by default », which "
                   "records the answer" % BROWSER_SETTINGS_COMMAND
                   if BROWSER_DIALOG_ANSWER in missing else "")
        die("spawn: refused: the account of %s has not passed %s: run once by hand on this "
            "machine `%s %s --permission-mode %s` and answer the dialog%s"
            % (path, missing, environment, HOST_CLI, mode, unshown))


def process_config(pid):
    """The CLAUDE_CONFIG_DIR in the environment of process `pid`, "" when it has none (plan 1),
    None when it cannot be read: the plan a session runs on is a fact of its own process, whoever
    asks. Read from the kernel's own record, which tells the words from the environment; `ps`,
    which joins them, is the fallback and takes the last assignment."""
    environment = host_environment(pid)
    if environment is not None:
        found = [e.partition("=")[2] for e in environment if e.startswith("CLAUDE_CONFIG_DIR=")]
        return found[-1] if found else ""
    try:
        text = subprocess.run(["ps", "eww", "-o", "command=", "-p", str(pid)],
                              capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    if not text.strip():
        return None
    found = re.findall(r"(?:^|\s)CLAUDE_CONFIG_DIR=(\S*)", text)
    return found[-1] if found else ""


# What the host shows when it asks whether to trust a folder: the session stopped there has
# started, reads nothing, and waits for a click nobody gives.
TRUST_DIALOG = re.compile(r"Quick safety check|trust this folder|Do you trust the files")


def screen_text(made):
    """What the session a spawn just made shows (a home session's window 0, else its tab), or
    None when it cannot be read."""
    if not made.get("home") and not made.get("tty"):
        return None
    try:
        if made.get("home"):
            return tmux_on(made["home"], ["capture-pane", "-p", "-t", HOME_SESSION + ":0"],
                           "screen")
        return "\n".join(terminal_for(made.get("tty") or "").screen(made.get("tty"), 40) or [])
    except (Exception, SystemExit):
        return None


# How much of a screen a refusal quotes: the last lines are where a dialog or a prompt sits.
SCREEN_LINES = 12
SCREEN_WIDTH = 160
# What a quoted screen may not carry: escape sequences and other controls would reach the
# reader's terminal and the logs that keep the refusal.
UNPRINTABLE = re.compile(r"[^\x20-\x7e\u00a0-\uffff]")


def screen_clause(screen, knob="ORCHESTRATOR_MODE_TIMEOUT"):
    """What a refused spawn's tab showed, said instead of advising a retry in the dark: the last
    lines of its screen, or that it was blank, or that it could not be read, each with what
    to do on the next spawn (the tab is closed by the refusal, so nothing is done on it).
    `knob` is the variable of the wait that ran out."""
    if screen is None:
        return ("The screen could not be read. Next time, raise %s if the machine is only slow"
                % knob)
    lines = [UNPRINTABLE.sub("?", ln.strip())[:SCREEN_WIDTH] for ln in screen.split("\n")
             if ln.strip()]
    if not lines:
        return ("The tab showed nothing: the host had not drawn its screen, so it was hung at "
                "start or the machine is slow. Next time, raise %s to wait longer" % knob)
    return ("The tab showed: %s. A dialog there is one this launch cannot answer; a start "
            "banner or an empty prompt means the session was up and slow, so next time raise "
            "%s" % (" | ".join(lines[-SCREEN_LINES:]), knob))


def trust_paths(path):
    """The directories a trust is recorded under for `path`: `path` itself and, for a linked git
    worktree, its main checkout, which is the one the host asks about and the last here. Seen
    2026-12-24: of twelve review worktrees whose own path the record held, the two the host
    stopped on its trust dialog were the two whose main checkout it did not hold."""
    real = os.path.realpath(path)
    try:
        with open(os.path.join(real, ".git")) as fh:
            linked = re.match(r"gitdir: (.+)/\.git/worktrees/[^/]+$", fh.readline().strip())
    except Exception:
        # A main checkout (`.git` is a directory) or no repository: the path alone.
        return [real]
    main = os.path.realpath(linked.group(1)) if linked else real
    return [real] if main == real else [real, main]


def directory_is_trusted(path):
    """Whether the host will open this directory without asking.

    A directory it has never seen stops the session on a workspace-trust question whose
    highlighted answer is "exit". Nobody sits at that keyboard: the session either waits
    for ever, having never read its brief, or takes a stray keystroke and quits. Both look
    like a launched agent from outside, because the process is genuinely running."""
    try:
        with open(TRUST_FILE) as fh:
            data = json.load(fh)
    except Exception:
        return None  # unknown: the record is not readable, so do not claim either way
    projects = data.get("projects") or {}
    # The host keeps a linked worktree's record under its main checkout's path and reads its
    # trust there alone (trust_paths): the worktree's own path decides nothing. Seen 2026-12-24:
    # three worktrees a session made beside main checkouts the record held were refused a
    # reviewer because their own path was not in it.
    paths = trust_paths(path)
    held = projects.get(paths[-1]) if len(paths) > 1 else (
        projects.get(os.path.realpath(path)) or projects.get(path))
    return bool(held and held.get("hasTrustDialogAccepted"))


# The copy of the record kept beside it before a change, replaced by each change.
TRUST_BACKUP_SUFFIX = ".orchestrator-bak"


def grant_directory_trust(path, what="spawn"):
    """Record the trust the operator would otherwise be asked for, for one directory and, when
    it is a linked worktree, its main checkout, where the host reads it.

    Only ever for a checkout the orchestrator prepared itself, which is why it takes an
    explicit flag: preparing the environment is the orchestrator's housekeeping, and
    granting trust to a tree it did not prepare is not.

    The record is the operator's (docs/conventions.md): changed under its lock, the record it
    replaces kept beside it, in one rename, and only for the keys this adds: the directory's
    and, for a linked worktree, its main checkout's (trust_paths), the caller's own too."""
    real = os.path.realpath(path)
    try:
        with path_lock(TRUST_FILE):
            try:
                with open(TRUST_FILE, "rb") as fh:
                    kept = fh.read()
                data = json.loads(kept)
            except FileNotFoundError:
                kept, data = None, {}
            except Exception as exc:
                die("%s: cannot read %s to grant trust: %s" % (what, TRUST_FILE, exc))
            projects = data.setdefault("projects", {})
            for held in trust_paths(path):
                projects.setdefault(held, {})["hasTrustDialogAccepted"] = True
            if kept is not None:
                fd = os.open(TRUST_FILE + TRUST_BACKUP_SUFFIX,
                             os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "wb") as fh:
                    fh.write(kept)
                os.chmod(TRUST_FILE + TRUST_BACKUP_SUFFIX, 0o600)
            tmp = TRUST_FILE + ".orchestrator-tmp"
            with open(tmp, "w") as fh:
                json.dump(data, fh, indent=2)
            os.chmod(tmp, 0o600)
            os.replace(tmp, TRUST_FILE)
    except RuntimeError as exc:
        die("%s: cannot record trust for %s: %s" % (what, real, exc))


def settle_trust(path, grant, what):
    """What the host's trust record says of `path`, for a launch that must not stop on the
    workspace question: `already`, `recorded` (granted, for a directory the caller prepared),
    `unread` (the record cannot be read, said on stderr), else a refusal. `what` names the
    command in the lines it prints. The one ladder every launch into a directory climbs."""
    trusted = directory_is_trusted(path)
    if trusted is True:
        # Never rewrite a record that already says yes: the host writes this file too, and
        # a rewrite for nothing is a window in which one of the two loses an entry.
        return "already"
    if grant:
        # A dry run names what a real launch would record and writes nothing.
        if not DRY_RUN:
            grant_directory_trust(path, what)
        return "recorded"
    real = os.path.realpath(path)
    if trusted is None:
        # A gate that cannot measure lets the launch through AND says so (§31).
        print("%s: the trust record %s cannot be read, so whether the host trusts %s is "
              "unknown; launching anyway. Pass --trust for a directory you prepared, or open "
              "the directory once yourself." % (what, TRUST_FILE, real), file=sys.stderr)
        return "unread"
    die("%s: the host has not been told to trust %s, so the session would stop on its "
        "workspace question and never read its prompt. Pass --trust for a directory you "
        "prepared, or open the directory once yourself." % (what, real))


def anchor_after_probe(found, anchor, own):
    """The anchor to use once the app has been asked whether it knows it.

    Two refusals that look alike and are not. A NAMED anchor the app does not know is a tab
    the caller got wrong, and refusing it is right. The caller's OWN tty is a different
    reading: when the app has no session on it, the caller is running in ANOTHER TERMINAL —
    a multiplexer, a plain shell, a remote one — and « place the new tab beside me » has no
    meaning there. Nobody named a wrong tab; there is simply no tab.

    Refusing that case blocked the one spawn that exists to end it. A session outside the app
    could not spawn its own successor at all — `--successor` anchors on self — so the
    succession ordered precisely to bring such a session back into the app was the one thing
    it could not do (§51). The anchor is dropped, the new tab lands where the app puts it,
    and the reason is said."""
    if found:
        return anchor
    if anchor and anchor == own:
        print("spawn: this session is not a tab of the app's (%s), so the new tab cannot be "
              "placed beside it; it lands where the app puts it." % own, file=sys.stderr)
        return ""
    die("spawn: no session found on %s" % anchor)


def tier_pair(tier, effort_flag, bound):
    """`(model, effort, source)` of an agent's tier: the model of the map's binding `bound`
    (what the entry's tier.ts answered for it), with the effort of the flag, else the
    binding's, else the plugin's shipped effort for the tier. Never the calling orchestrator's
    own effort: an orchestrator at medium spawned its deep agents at medium."""
    model, effort = bound
    if effort_flag:
        return model, effort_flag, "flag"
    return model, effort or SHIPPED_TIER_EFFORTS.get(tier, ""), "tier %s" % tier


def pair_of_launch(args, auditor_successor, pair_from=""):
    """`(model, effort, source)` the launch types, for every way in (decision 3). An empty
    model and effort is the host's default, typed as nothing, and only an opening or a wake
    with nothing to read gets it."""
    if args.auditor and args.resume:
        # An auditor woken with its orchestrator resumes on the pair its conversation ran on.
        try:
            model, effort, path = read_pair(args.resume, any_plan=True)
        except PairUnreadable as exc:
            die("spawn: refused: the pair of the auditor's session %s cannot be read (%s)"
                % (args.resume, exc))
        return model, effort, "transcript %s" % path
    if args.auditor and args.model:
        # An auditor given its pair runs on it.
        return args.model, args.effort, pair_from or "flag"
    if args.auditor and not args.inherit:
        # Given none, on the newest Fable, whatever its caller runs on (his ruling, 2026-12-22).
        return AUDITOR_MODEL, AUDITOR_EFFORT, "the auditor's own pair"
    roles = (args.successor or auditor_successor or args.auditor or args.coordinator_successor)
    if args.resume and not args.wake and not roles:
        # A closed agent resumed reads its cache only on the model and effort it ran on: its
        # transcript's pair, whatever a tier or a model would say.
        given = [flag for flag, value in (("--tier", args.tier), ("--model", args.model),
                                          ("--effort", args.effort),
                                          ("--inherit-model", args.inherit)) if value]
        if given:
            print("spawn: %s is not read for a resume: it runs on its session's own model and "
                  "effort" % "/".join(given), file=sys.stderr)
        try:
            model, effort, path = read_pair(args.resume, any_plan=True)
        except PairUnreadable as exc:
            die("spawn: refused: the pair of session %s cannot be read (%s): %s"
                % (args.resume, exc, FRESH_AGENT))
        return model, effort, "transcript %s" % path
    succession = roles or args.inherit
    if succession:
        # A succession of any role runs on its caller's live pair, with or without the flag:
        # the successor of an orchestrator or of an auditor, the coordinator's successor, and
        # an agent or an auditor spawned with --inherit-model.
        model, effort, path = args.caller_pair or own_pair(
            "a successor or an inheriting spawn")
        return model, effort, "transcript %s" % path
    if args.wake:
        if args.resume:
            try:
                model, effort, path = read_pair(args.resume)
                return model, effort, "transcript %s" % path
            except PairUnreadable as exc:
                print("spawn: the resumed session's pair cannot be read (%s)" % exc,
                      file=sys.stderr)
        if args.model:
            return args.model, args.effort, "record"
        return "", "", "host default"
    if args.tier:
        return tier_pair(args.tier, args.effort, args.tier_bound)
    if args.model:
        if not args.effort:
            die("spawn: refused: --model needs --effort: a worker's effort is the "
                "orchestrator's to name")
        return args.model, args.effort, pair_from or "flag"
    if args.open_:
        return "", "", "host default"
    die("spawn: refused: a worker needs --tier or --model (with --effort): a worker's model "
        "and effort are its orchestrator's to name")


def cmd_spawn(args, pair_from="", old_tty="", made=None):
    """`pair_from` is a rotation's: the source of the model and effort it passes on as flags,
    read on the rotated agent's transcript, so the launch says where they came from. `old_tty`
    is a rotation's too: the session it replaces, named when what follows the verification
    fails. So is `made`, filled as the terminal makes the new session, so that an interrupt
    once it exists still knows what to name. Returns `made`, what the terminal recorded of the
    new session, for `rotate` to name."""
    # What the line decides on its own was refused and normalized by the entry (spawn-prep.ts):
    # the title, the tool names, the gate, the startup prompt and the brief built into it. What
    # reads who the caller is stays here: an opening's caller, an Orch title's, a wake's.
    brief_prompt = getattr(args, "brief_prompt", "")
    lint_verdict = getattr(args, "lint_verdict", "")
    start_brief = getattr(args, "start_brief", "")
    if getattr(args, "no_tab", False):
        _no_tab_asked.append(True)
    # A line run over ssh on a tty no session holds is a coordinator's or an orchestrator's of
    # another machine: its name is not read here, and it makes a home no tab shows.
    remote_caller = (bool(_no_tab_asked) and bool(os.environ.get("SSH_CONNECTION"))
                     and not opener_name())
    # A session of no role opens and wakes as a coordinator does.
    free_caller = no_role(session_name_on(self_tty() or ""))
    if args.open_ and not remote_caller:
        caller = opener_name()
        if not (caller.startswith(ORCH_ROLE + " ") or caller.startswith(COORD_ROLE) or free_caller):
            die("spawn: refused: --open is a coordinator's or an orchestrator's, and this "
                "session reads '%s': a worker never opens an orchestrator"
                % (caller[:40] or "no name"))
    if args.title.startswith(ORCH_ROLE) and not args.open_:
        # --open already refuses every caller but a coordinator, an orchestrator or a session
        # with no role. An
        # auditor's one successor is its own audit session, `--successor` without a title.
        # Read on the session's role, not on the `Audit:` prefix: an auditor named
        # otherwise ("Audit neutre : ...") carries no such prefix and still is no orchestrator.
        # An orchestrator, the coordinator and a plain agent are not read as auditors here.
        caller = session_name_on(self_tty() or "")
        if caller == UNREADABLE_NAME or (caller and (caller.startswith(ORCH_ROLE + " ")
                                                     or caller.startswith(COORD_ROLE)
                                                     or title_role(caller) == WORKER
                                                     or registered_coord_on(self_tty() or "")
                                                     or free_caller)):
            caller = None
        if not caller and os.environ.get("ORCHESTRATOR_AUDITOR") == "1":
            caller = "unnamed"
        if caller:
            die("spawn: refused: this session is not an orchestrator's or a coordinator's "
                "('%s'): it opens no orchestrator tab with --wake or an Orch title, and "
                "--open is a coordinator's or an orchestrator's; its only successor is its "
                "own audit session, --successor without --title" % caller[:40])
    if args.wake and not remote_caller:
        # --open's caller rule, after the auditor's own refusal above has had its say.
        caller = opener_name()
        if not (caller.startswith(ORCH_ROLE + " ") or caller.startswith(COORD_ROLE) or free_caller):
            die("spawn: refused: --wake is a coordinator's or an orchestrator's, and this "
                "session reads '%s': a worker never wakes an orchestrator"
                % (caller[:40] or "no name"))
    # The tier's binding, read by the entry (tier.ts) after the line's refusals.
    args.tier_bound = tuple(getattr(args, "tier_bound", None) or ("", "")) if args.tier else None
    # So is the caller's pair, for the launches that always read it there: an inheriting
    # agent or auditor and the coordinator's successor.
    args.caller_pair = (own_pair("a successor or an inheriting spawn")
                        if (args.inherit and not args.resume)
                        or args.coordinator_successor
                        else None)
    # The anchor first, before a prompt file is written or a trust record changed: an
    # anchor that is not there is a refusal, and a refusal must leave nothing behind.
    side = "right" if args.right_of else "left"
    anchor = args.right_of or args.left_of
    own = self_tty() or ""
    # The title, before a prompt file is written or a trust record changed: it is the
    # session's name, and a refusal on it must leave nothing behind either.
    title = args.title
    auditor_successor = False
    if args.title_free:
        # The escape, for a probe or a test that names its tab otherwise. `agent` was the
        # old default and it stays one HERE, where the caller has said the shape is not
        # wanted, and nowhere else.
        title = title or "agent"
    elif args.successor and not title:
        # A successor carries the predecessor's own name, so every brief that cites an
        # orchestrator by name still cites this one; the host applies its variant when a
        # live session already holds it, which is where the reference comes from (§39).
        title = session_name_on(own) or ""
        if not title:
            die("spawn: refused: --successor without --title needs the caller's session "
                "name, and this session was launched without one; pass "
                '--title "Orch: <subject>"')
        if title == UNREADABLE_NAME:
            die("spawn: refused: the caller's session name cannot be read from the process "
                "table — a launch that places its prompt after --name loses the boundary "
                'between the two; pass --title "Orch: <subject>"')
        if AUDIT_NAME_SHAPE.match(title):
            # An auditor kept on past its report succeeds on the operator's word (§9.4): its successor
            # carries its name, as an orchestrator's does. Only a DERIVED audit title gets
            # here; a typed one was refused above, so `Audit:` is still no one's to claim.
            # The qualified form (« Audit neutre : <subject> ») is an auditor's name too.
            auditor_successor = True
        elif not TITLE_SHAPE.match(title):
            # The derived name answers to the same shape as a typed one: a caller named
            # under an older convention derives nothing, and neither does one whose name
            # is a whole launch line. Only the first forty characters are quoted back —
            # the rest of a launch line has no business filling a terminal.
            die("spawn: refused: the caller's session name '%s' does not read "
                '"Orch: <subject>"; pass --title "Orch: <subject>"' % title[:40])
    elif not args.auditor and not args.coordinator_successor and not TITLE_SHAPE.match(title):
        die("spawn: refused: a title reads \"Orch: <subject>\" or \"Work: <subject>\", "
            "the subject at most 25 characters and neither starting nor ending with a "
            "space, got '%s' (pass --title-free for a tab named otherwise)" % title)
    # An orchestrator's succession is what his hold stops, and what a cancel takes back: refused
    # before anything is read further or written.
    succeeds = bool(args.successor and title.startswith(ORCH_ROLE + " "))
    if succeeds:
        refuse_held_spawn(title)
    if (args.successor or args.coordinator_successor) and not args.dir:
        # The successor starts where its caller was launched, which the host already runs in,
        # never where the caller's shell has `cd`'d since. Read before a plan is routed.
        session = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
        record = session_record(session)[1] if session else None
        args.dir = (record or {}).get("cwd") or ""
        if not os.path.isdir(args.dir):
            die("spawn: refused: this session's launch directory cannot be read; pass --dir "
                "<directory>")
    if args.successor:
        # A successor is not an agent: immediately right of this session, the chain
        # ignored, and it takes the chain with it once its session can be read (§34).
        side, anchor = "right", "self"
    elif args.auditor:
        # An auditor sits directly right of window 0 of the home of the orchestrator it audits,
        # or, that orchestrator in no home, its tab left of the orchestrator's; the chain
        # ignored, and it takes nothing with it (§52). That orchestrator is the caller, or
        # the one --of names: a coordinator launching an audit an orchestrator proposed is no
        # orchestrator, and its own tab is not where the auditor belongs.
        side, anchor = "left", args.of or "self"
        if anchor in ("self", own) and own and (coord_name_on(own) or registered_coord_on(own)):
            die("spawn: refused: the coordinator's own tab is not an orchestrator's: an "
                "auditor it launches takes --of <the audited orchestrator's tty>")
    elif (args.wake or args.open_) and _no_tab_asked:
        # No tab is placed: there is no place to give it.
        side, anchor = "right", ""
    elif args.wake or args.open_:
        side, anchor = "right", "self"
    elif args.coordinator_successor:
        # The coordinator's successor is placed at the FIRST place of the caller's window,
        # not immediately beside it: unlike an auditor or a successor, no other tab anchors
        # it, so the sentinel below is resolved against the caller's own window, never
        # against a neighbour tab.
        side, anchor = "left", "leftmost"
    effect = chain_effect(args.successor, args.auditor, args.coordinator_successor,
                          auditor_successor, args.wake, args.open_)
    # A coordinator's or an auditor's successor takes its predecessor's place as an orchestrator's
    # does: from a home session, a window of it, which takes window 0 by the takeover; from a
    # tab, window 0 of a home server of its own, shown by a tab where the successor would sit.
    role_successor = bool(args.coordinator_successor or auditor_successor)
    caller_home = role_successor and in_home_session()
    # An orchestrator's auditor is a window of that orchestrator's home, right of window 0, and
    # its successor opens right of it (the operator's order of 2026-11-30).
    inside, after, unplaced, turn = "", "", "", None
    if args.auditor:
        inside, why = audited_home(own if anchor == "self" else anchor, own)
        after = HOME_SESSION + ":0"
        if why:
            unplaced = ("spawn: the auditor gets a tab left of its orchestrator, not a window of "
                        "its home: %s" % why)
    elif auditor_successor and caller_home:
        inside, after = successor_window(own)
    elif args.open_ and not args.title.startswith(ORCH_ROLE) and not os.environ.get(NO_VIEW_VAR):
        # A session of no role is a window of the home its project's sessions run in, whoever opens
        # it, or of its opener's own when that one has no role either: in a server of its own, the
        # operator read it as a stranger's (2027-01-01, twice).
        mine = os.path.basename(os.environ["TMUX"].split(",")[0]) if in_home_session() else ""
        if args.right_of and not DRY_RUN:
            inside, after = window_named(args.right_of)
        else:
            turn = None if DRY_RUN else opening_turn(args.dir)
            inside = (project_home(args.dir, mine)
                      or (mine if free_caller and not _no_tab_asked else ""))
            after = HOME_SESSION + ":{end}" if inside else ""
    caller_home = caller_home and not inside
    # A woken or opened orchestrator, an auditor of none, and a coordinator's or an auditor's
    # successor spawned from a tab start in window 0 of a home session of their own, shown by a
    # tab where the session would sit: its server is named after its session, the one it
    # resumes or the id it is given.
    home = (args.wake or (args.open_ and not inside) or (args.auditor and not inside)
            or (role_successor and not caller_home and not inside))
    defaulted = effect == "append" and not anchor
    if defaulted:
        # An agent given no place sits in its orchestrator's group, to its right: unanchored,
        # it landed at the window's end, beside whoever sat there, and was still written into
        # the caller's chain.
        side, anchor = "right", "self"
    # Chosen once, and only for a launch that reaches a terminal: a dry run asks none. An agent,
    # which joins its caller's chain, and a successor of any role may be windows of a home
    # session; nothing else is.
    windowed = effect in ("append", "transfer") or caller_home
    term = None if DRY_RUN else terminal(agent=windowed)
    if home and anchor == "self" and term is not None and in_home_session():
        # A caller of a home session is shown by a tab of its own, not by the pane it runs in:
        # an auditor sits left of THAT tab, the one the operator reads, and an orchestrator the
        # coordinator wakes or opens right of it.
        anchor = home_tab_tty(ITERM) or "self"
    if term is ITERM and effect == "append":
        # An orchestrator's agents are windows of its home session. Spawned from its tab
        # before the move into its home, at the end of the turn that named it, they stayed
        # tabs the move left behind; refused here, before anything is read or made.
        outside = orchestrator_outside_home(own, args.orchestrator)
        if outside:
            # A session the launcher opened has no rename_session (naming.ts): the end of its
            # takeover's turn is all that moves it.
            remedy = ("the launcher opened this session, which has no rename_session: if you "
                      "ran takeover in this turn, end the turn: its end moves you into your "
                      "home session; spawn from there; else"
                      if os.environ.get("ORCHESTRATOR_SPAWNED") else
                      "if mcp__orchestrator__rename_session was not called in this turn, call "
                      "it with your name, then end the turn: its end moves you into your home "
                      "session; spawn from there; if you are still here after that turn, the "
                      "move failed:")
            die("spawn: refused: this session is an orchestrator ('%s') outside its home "
                "session, and its workers are windows there, never iTerm2 tabs: %s report "
                "this refusal to the operator and spawn nothing until he answers"
                % (outside[:40], remedy))
    # The agent of any other session in no home session is a window of that session's agents'
    # server: the first one starts it, shown by one tab beside the caller's.
    agents, first_agent = "", False
    outside_home = (term is ITERM if not DRY_RUN
                    else not (os.environ.get("TMUX") and os.environ.get("TMUX_PANE")))
    if outside_home and effect == "append" and not inside and not home:
        agents = agents_socket()
        first_agent = bool(agents) and (DRY_RUN or not home_answers(agents))
        if agents and own and not DRY_RUN:
            drop_ended_agents(own)
        if agents and not first_agent:
            term = AgentsHome(agents)
    if auditor_successor:
        for flag, given in (("--tier", args.tier), ("--model", args.model),
                            ("--effort", args.effort),
                            ("--no-remote-control", not args.remote_control)):
            if given:
                die("spawn: refused: %s is not an auditor's successor's: it runs on your "
                    "model and effort and comes up under remote control under your name" % flag)
    if args.successor:
        # A succession of any role runs on its caller's live pair (decision 3): a tier, a
        # model or an effort beside it would replace the predecessor's with another.
        for flag, given in (("--tier", args.tier), ("--model", args.model),
                            ("--effort", args.effort)):
            if given:
                die("spawn: refused: %s is not a successor's: a successor runs on your live "
                    "model and effort, read on your transcript" % flag)
    # A succession of a session older than a plan switch takes the switched plan.
    if not args.plan and (args.successor or args.coordinator_successor):
        args.plan = switched_plan()
    # The caller's launch is read in the caller's own plan, before a routed plan replaces it: a
    # successor's pair too, which is on its caller's transcript.
    if args.plan and args.successor:
        args.caller_pair = own_pair("a successor or an inheriting spawn")
    plugin_dirs, caller_plugins = caller_plugin_launch(auditor_successor)
    caller_config = os.environ.get("CLAUDE_CONFIG_DIR", "")
    routed = route_plan(args.plan) if args.plan else None
    # A fresh worker or reviewer, asked for no plan, leaves its caller's account when that one's pace
    # is short and the other is not: a resume keeps the plan its cache lives on.
    fresh = not (args.plan or args.resume or args.wake or args.open_ or args.auditor
                 or args.successor or args.coordinator_successor)
    if fresh and title_role(args.title or "") == WORKER:
        routed = pace_plan(caller_config)
        if routed is not None:
            print("spawn: the pace of plan %s is short and plan %s is not: this session is "
                  "launched on plan %s" % (plan_of_config(caller_config), plan_of_config(routed),
                                           plan_of_config(routed)), file=sys.stderr)
    if args.wake:
        # A woken orchestrator runs on the plan it slept on, whoever wakes it: its transcripts
        # (the pair is read there), its trust record and every window of its home server follow.
        # A plan asked with --plan replaces it: a move across plans.
        slept_on = sleeper_config(title)
        if slept_on is None and not args.plan:
            print("spawn: no sleeping record names %s: it wakes on its caller's plan" % title,
                  file=sys.stderr)
        if routed is not None:
            if args.resume and slept_on is not None and not same_plan(slept_on, routed):
                # The conversation's transcript is in the configuration directory it ran on.
                print("spawn: the move to the other plan starts a fresh conversation: the "
                      "transcript of session %s is in the plan it slept on" % args.resume,
                      file=sys.stderr)
                args.resume = ""
            use_config(routed)
        elif slept_on is not None:
            use_config(slept_on)
    elif routed is not None:
        use_config(routed)
    if args.resume and not args.wake:
        # An auditor resumed at its orchestrator's wake is woken as its orchestrator is: past
        # the hour of its cache too. So is a session of no role opened again, his own to carry on.
        if not (args.auditor or args.open_):
            refuse_stale_resume(args.resume)
        elif transcript_of_session(args.resume, any_plan=True) is None:
            die("spawn: refused: no transcript for the %ssession %s under %s: nothing "
                "to resume" % ("auditor's " if args.auditor else "", args.resume, PROJECTS_DIR))
        settle_resume_plan(args.resume, routed)
    # Routed to an account, by --plan or by a move across plans: before anything is written.
    config = os.environ.get("CLAUDE_CONFIG_DIR", "")
    if routed is not None or not same_plan(caller_config, config):
        refuse_unpassed_account(config, args.mode)
    model, effort, pair_source = pair_of_launch(args, auditor_successor, pair_from)
    owner_moved = move_session_owner(args.resume, config, write=not DRY_RUN) if args.resume else None
    if owner_moved and not DRY_RUN:
        print("spawn: session %s belonged to the account of plan %s: its owner record is moved to the "
              "account it resumes on, so the host asks no question and the session keeps its id and "
              "its name" % (args.resume, owner_moved), file=sys.stderr)
    if anchor == "self" and (defaulted or args.open_) and not own and not DRY_RUN:
        # The default must not turn a spawn that worked into a refusal: a caller with no
        # readable tty (a plain shell, or the desk, which the Stream Deck runs) gets the old
        # placement, and is told why. An explicit --right-of self keeps dying below.
        print("spawn: this session's own tty cannot be resolved, so the new tab cannot be "
              "placed right of it; it lands at the window's end.", file=sys.stderr)
        anchor = ""
    if anchor == "self":
        if not own and not DRY_RUN:
            die("spawn: --right-of self: cannot resolve this session's own tty")
        anchor = own or "self"
        if side == "right" and own and effect == "append":
            # After the orchestrator's LAST agent, not immediately after the orchestrator:
            # orchestrator, agent 1, agent 2, … in launch order.
            if DRY_RUN:
                chain = chain_owned(chain_read(own), SELF_ID)
                anchor = chain[-1]["tty"] if chain else "self"
            else:
                anchor, gone = term.chain_state(own)
                anchor = anchor or own
                if gone is not None:
                    chain_drop(own, gone)
    elif anchor == "leftmost":
        if not own and not DRY_RUN:
            die("spawn: --coordinator-successor: cannot resolve this session's own tty")
        if not DRY_RUN:
            if not term.find(own):
                # Same reading as anchor_after_probe's for "self": the caller is running
                # outside the app (a multiplexer, a plain shell), so there is no window to
                # place a first tab of — the new tab lands where the app puts it instead.
                print("spawn: this session is not a tab of the app's (%s), so the new tab "
                      "cannot be placed at the first place of your window; it lands where "
                      "the app puts it." % own, file=sys.stderr)
                anchor = ""
    if home and home_no_tab():
        # No tab is placed: there is no place to probe.
        anchor = ""
    if anchor and anchor not in ("self", "leftmost") and not DRY_RUN and not inside:
        anchor = anchor_after_probe(term.can_place(anchor, side), anchor, own)
    # BEFORE the tab exists, and BEFORE the prompt file is written: a refusal on the trust
    # question must leave nothing behind — a prompt file written ahead of it survived every
    # refusal and piled up under the state directory's prompts/ for a directory that was
    # never launched into.
    trust_state = settle_trust(args.dir, args.trust, "spawn")

    # After the trust check and before the prompt file, in the order a refusal wants: the
    # catalogue and the names are read first, so a refusal on either leaves no file behind.
    catalogue = read_catalogue()
    servers = select_servers(args.mcp, catalogue)
    # A dry run touches nothing: it names the file a real spawn would write, and writes none.
    mcp_file = ""
    if servers:
        mcp_file = (state_file_path("mcp", title, "json") if DRY_RUN
                    else write_mcp_file(servers, catalogue, title))

    prompt_file = args.prompt_file
    if prompt_file and not os.path.isfile(prompt_file):
        die("spawn: prompt file not found: %s" % prompt_file)
    prompt = brief_prompt or args.prompt
    if prompt:
        prompt_file = (state_file_path("prompt", title, "txt") if DRY_RUN
                       else write_prompt_file(prompt, title))

    remote_control = title if ((args.successor and args.remote_control) or args.auditor
                                or args.coordinator_successor or args.wake
                                or args.open_) else ""
    session_words, socket = (), ""
    if args.resume and not home:
        # A closed agent resumed in its own checkout: the same conversation, its next work as the prompt.
        session_words = ("--resume", args.resume)
    if home:
        if args.resume:
            session_words = ("--resume", args.resume)
        else:
            new_id = (os.environ.get("ORCHESTRATOR_NEW_SESSION_ID")
                      or ("<new-session-id>" if DRY_RUN else str(uuid.uuid4())))
            session_words = ("--session-id", new_id)
        socket = home_socket(session_words[1]) if not session_words[1].startswith("<") \
            else HOME_SOCKET_PREFIX + "<new>"
    launch = build_command(args.dir, title, model, args.mode, prompt_file, remote_control,
                           mcp_file, args.account_connectors, effort,
                           args.keep_tool, args.drop_tool, args.keep_synced_skills,
                           session_words, plugin_dirs, caller_plugins, args.orchestrator,
                           start_brief, tier=args.tier or "",
                           compact_window=int(getattr(args, "compact_window", 0) or 0),
                           predecessor=(os.environ.get("CLAUDE_CODE_SESSION_ID", "")
                                        if args.successor or args.coordinator_successor else ""))

    if DRY_RUN:
        print("launch=%s" % launch)
        print("effort=%s" % (effort or "none"))
        print("pair_source=%s" % pair_source)
        print("prompt_file=%s" % prompt_file)
        if args.brief:
            print("prompt=%s" % brief_prompt)
            print("lint=%s" % lint_verdict)
        print("self=%s" % own)
        print("anchor=%s" % ("self" if anchor == own else anchor))
        print("side=%s" % side)
        print("trust=%s" % trust_state)
        if owner_moved:
            print("session_owner=moved from plan %s" % owner_moved)
        print("successor=%s" % ("yes" if args.successor else "no"))
        print("auditor=%s" % ("yes" if args.auditor else "no"))
        print("coordinator_successor=%s" % ("yes" if args.coordinator_successor else "no"))
        print("wake=%s" % ("yes" if args.wake else "no"))
        print("open=%s" % ("yes" if args.open_ else "no"))
        if args.plan or (routed is not None and fresh):
            print("plan=%s" % (os.environ.get("CLAUDE_CONFIG_DIR") or "default"))
        print("chain=%s" % effect)
        if effect != "none" and tmux_owner():
            print("chain_owner=%s" % tmux_owner())
        print("resident=%s" % ("yes" if args.resident else "no"))
        print("name=%s" % title)
        print("title_free=%s" % ("yes" if args.title_free else "no"))
        print("mcp=%s" % (",".join(servers) or "none"))
        print("mcp_file=%s" % (mcp_file or "none"))
        print("account_connectors=%s" % ("yes" if args.account_connectors else "no"))
        print("synced_skills=%s" % ("kept" if args.keep_synced_skills else "removed"))
        print("tools_removed=%s" % (",".join(removed_tools(title, args.keep_tool,
                                                           args.drop_tool)) or "none"))
        print("remote_control=%s" % ("yes" if remote_control else "no"))
        print("mode_check=skipped")
        print("program=%s -l <launch-file>" % LOGIN_SHELL)
        if agents:
            print("agents_server=%s" % agents)
        if home:
            print("home_server=%s" % socket)
            print("home_conf=%s" % plugin_path(HOME_CONF))
            print("home_window0=%s" % title)
            if args.open_ and args.title_free:
                print("home_unless=a window of the home --right-of names, or its project's sessions "
                      "already run in")
            if _no_tab_asked:
                print("home_graphic_tab=opened by %s from the graphic session" % GRAPHIC_APP)
            print("home_tab=%s" % ("none" if _no_tab_asked
                                   else "first of the window" if anchor == "leftmost"
                                   else "%s of %s" % (side, "self" if anchor == own else anchor)
                                   if anchor else "where the app puts it"))
        elif caller_home:
            print("home_window=a window of the caller's home session, which takes window 0 "
                  "by the takeover")
        elif inside:
            print("home_window=right of %s in the home server %s" % (after, inside))
        return

    script = write_launch_script(launch, title)
    command = "%s -l %s" % (LOGIN_SHELL, script)
    # A successor closes the tab this command runs in, where the operator may be typing: he
    # reads it first, in that tab.
    if args.successor or args.coordinator_successor or auditor_successor:
        print("succession: this tab is closed once its successor takes over, never while its "
              "prompt holds text you typed and have not sent: what you type here is kept",
              file=sys.stderr)
    print("spawn: model %s, effort %s, from %s" % (model or "the host's default",
                                                    effort or "the host's default", pair_source),
          file=sys.stderr)

    made = {} if made is None else made
    made["terminal"] = term
    if caller_home:
        # A window goes after the session's last one, and the takeover moves it to window 0.
        place = Place("anywhere", "", side, False)
    elif anchor == "leftmost":
        place = Place("first", own, side, args.auditor)
    elif anchor:
        place = Place("beside", anchor, side, args.auditor)
    else:
        place = Place("anywhere", "", side, args.auditor)

    # The order on screen before the tab is made: where a session replaced or reopened goes. A
    # successor and an auditor have a place of their own, and so does a line that names one.
    reopened = None
    if term is ITERM and not (home and home_no_tab()) and not inside and not agents:
        order = read_order()
        if home or (args.resume and not (args.right_of or args.left_of)):
            reopened = reopened_place(order, title, socket if home else args.resume, bool(home))
    # Before the tab exists, so no transcript older than this launch can be taken for its.
    launch_epoch = time.time()
    _, resumed_from = transcript_of(args.resume) if args.resume else ("", 0)
    # A rotation's interrupts wait for the creation to end: one in its middle would leave a
    # tab or window made whose tty nothing names.
    with interrupts_deferred(bool(old_tty)):
        if old_tty:
            # From here a replacement may exist: whatever ends the spawn is the rotation's to say,
            # on its one line, the replacement named by its tty or, before one is known, by the
            # name it was given.
            made["creating"] = title
        started = ""
        if first_agent and not DRY_RUN:
            started = start_agents_home(agents, title, args.dir, command, agents_tab_title(own),
                                        place)
            if started is None:
                term = AgentsHome(agents)
        if isinstance(term, AgentsHome) and (args.left_of or (args.right_of or "self") != "self"):
            print("spawn: a window of the agents' server goes after its last window; the new "
                  "session is placed beside none.", file=sys.stderr)
        if home:
            # The host runs in window 0 and the tab shows the server: what is verified is window
            # 0's tty, and a refusal ends the server with the tab.
            pane_tty = make_home(socket, title, args.dir, command, "spawn")
            if home_no_tab() and _no_tab_asked:
                made = {"terminal": NO_TAB, "home": socket, "tty": pane_tty}
                made["tab_tty"] = graphic_home_tab(socket, title, "spawn")
                print("spawn: home server %s, window 0 on %s, shown in the tab on %s opened from "
                      "the graphic session" % (socket, pane_tty, made["tab_tty"]), file=sys.stderr)
            elif home_no_tab():
                made = {"terminal": NO_TAB, "home": socket, "tty": pane_tty}
                print("spawn: home server %s, window 0 on %s, no tab: attach with %s -L %s attach"
                      % (socket, pane_tty, TMUX_BIN, socket), file=sys.stderr)
            else:
                tab_tty, made = open_home_tab(socket, title, place.anchor, "spawn", place)
                made.update(home=socket, tty=pane_tty, tab_tty=tab_tty)
                if reopened:
                    put_beside(tab_tty, reopened[0], reopened[1], "spawn")
                print("spawn: home server %s, window 0 on %s, shown in the tab on %s"
                      % (socket, pane_tty, tab_tty), file=sys.stderr)
            new_tty, tab_id = pane_tty, ""
        elif inside:
            new_tty, inside_line = open_audit_window(inside, after, title, args.dir, command, made)
            tab_id = ""
            if args.open_:
                print("spawn: a window of the home server %s, on %s" % (inside, new_tty), file=sys.stderr)
        elif started:
            # Window 0 of the agents' server, an agent like the next ones: a refusal closes that
            # window alone, and the server ends by itself when it was the last.
            term = AgentsHome(agents)
            new_tty, pane = started, term.lookup(started)
            made.update(terminal=term, tty=new_tty)
            if pane is not None:
                made.update(window=pane.window, tab_id=term.stable_id(pane.window))
            tab_id = made.get("tab_id", "")
        else:
            # The stable id is written into the chain only once the session is verified running:
            # a spawn that dies unverified must leave the chain as it found it, and a successor
            # that never started must not take the predecessor's agents.
            def create():
                return term.create(command, title, place,
                                   effect if own and effect != "none" else "", made)
            if old_tty:
                # The creation's own death (a timeout, a client killed, an error of the app's
                # connection) is held back and raised with its words, for the rotation's line.
                try:
                    new_tty, tab_id = quietly(create)
                except Unread as exc:
                    raise SpawnFailed(str(exc))
            else:
                new_tty, tab_id = create()
        if made.get("error"):
            refuse_made(made, "spawn: the tab was made, then the terminal failed: %s"
                        % made["error"])
        if not new_tty:
            refuse_made(made, "spawn: the terminal returned no tty for the new tab")
        made.setdefault("tty", new_tty)
        if reopened and not home:
            put_beside(new_tty, reopened[0], reopened[1], "spawn")

    # Before the verification below, which may wait or die: an auditor's place is settled as
    # soon as its tab exists, and said on stdout, where the orchestrator reads the launch.
    misplaced = 0
    if inside and inside_line:
        print(inside_line)
        misplaced = 1
    if args.auditor and made.get("tab_tty"):
        # The auditor runs in window 0 of its home server: the tab that shows it is what sits
        # beside its orchestrator, and what the operator moves.
        line, misplaced = repair_auditor_place(made["tab_tty"], anchor or own, ITERM)
        if line:
            print(line)
        remember_auditor(ITERM, made["tab_tty"], own)
    if unplaced and not DRY_RUN:
        print(unplaced)
        misplaced = 1

    if args.verify:
        await_host(new_tty, args.dir, launch_epoch, made, "spawn")
        if turn:
            turn.close()  # its name is read from here on: the next opening finds this home
        # « The host CLI runs on the tty » is not « the session is launched »: a session
        # that runs and waits for a click is not. The mode asked for is carried on the
        # process line and honoured for some models and not others, so the mode the session
        # actually came up in is read on its own transcript (§43).
        if args.resume:
            print(verify_resumed(args.resume, resumed_from, args.mode, model, made,
                                 dir_=args.dir),
                  file=sys.stderr)
        else:
            print(verify_mode(args.dir, launch_epoch, args.mode, model, made), file=sys.stderr)
        made["verified"] = True
    # From here the session runs: whatever fails names it, never on a traceback, and a rotation
    # (`old_tty`, the session it replaces) leaves that old session as it is.
    try:
        if succeeds:
            record_flight(term, own, new_tty, tab_id, title)
        apply_chain_plan(term, own, new_tty, tab_id, effect, args.resident)
        print(new_tty)
    except (Exception, SystemExit) as exc:
        if isinstance(exc, SystemExit) and not exc.code:
            raise
        why = ("the error above" if isinstance(exc, SystemExit)
               else str(exc) or type(exc).__name__)
        runs = "runs on %s%s" % (new_tty, ", verified," if args.verify else "")
        if old_tty:
            # The rotation writes the line: what is left of the old session is read by the
            # identity it had before the spawn, and no close is named of a tty the replacement
            # may have been given.
            raise AfterSpawn(new_tty, runs, why)
        die("spawn: the session %s but what followed its spawn failed (%s); it is kept, its "
            "chain entry may be missing" % (runs, why))
    if misplaced:
        sys.exit(misplaced)
    return made


# --- a bench opening ------------------------------------------------------------------
#
# A harness (the outcome evals') opens an orchestrator it drives with no operator, on a bench
# of its own: a directory the caller names. The home server and its socket, in the bench's own
# tmux directory, and the orchestrator's working directory sit inside the bench, so no server
# of the machine is touched and a tab is never asked for. The launch script, the prompt and the
# servers' file go to the launcher's state directory, `close.log` to its data root, as for any
# launch. The orchestrator runs in window 0 of a home session marked like any other, so the agents it
# spawns are windows of that session. The caller gives the plugin directories and the settings
# the orchestrator runs on, since it is no host session whose launch they could be read from.
# No remote control. `close --bench --socket` ends the home, every window of it. This is not an
# opening on the operator's order (`spawn --open`), whose guards are untouched: it is the
# caller's own bench, and it refuses anything outside.

# The bench's own tmux directory, where its home server's socket is made.
BENCH_TMUX = "tmux"
# A unix socket's address holds 104 bytes on macOS (108 on Linux), the terminating one included:
# a path is counted in bytes, whatever the characters that make them.
SOCKET_PATH_MAX = 103
BENCH_SOCKET_SHAPE = re.compile(r"^%s[0-9A-Za-z]{1,8}\Z" % re.escape(HOME_SOCKET_PREFIX))


def under(parent, child):
    """Whether the real path `child` is strictly inside the real path `parent`."""
    return child != parent and os.path.commonpath([parent, child]) == parent


def bench_root(path, what):
    """The real path of the bench `path`: an absolute path to a directory a run owns. A bench
    sits at least two levels below the root and never at or above the operator's home, so the
    root, a top-level directory (the temporary directory among them, where it is a link to
    one), the home and every directory above it are refused."""
    if not path:
        die("%s: --bench is required" % what)
    if not os.path.isabs(path):
        die("%s: refused: --bench must be an absolute path, got '%s'" % (what, path))
    real = os.path.realpath(path)
    if not os.path.isdir(real):
        die("%s: refused: --bench '%s' is not a directory" % (what, path))
    home = os.path.realpath(os.path.expanduser("~"))
    top_levels = {os.path.realpath(os.path.join(os.sep, name)) for name in os.listdir(os.sep)}
    if real in top_levels or os.path.commonpath([real, home]) == real:
        die("%s: refused: '%s' is not a bench: it holds more than a run's files" % (what, real))
    return real


def bench_server(bench, socket, what):
    """Aim every tmux call of this process at the bench's own tmux directory, and prove the
    socket of `socket` sits inside the bench and fits a socket's address: the real path of the
    socket's file, a link of the bench's tmux directory followed. The path of the socket."""
    os.environ["TMUX_TMPDIR"] = os.path.join(bench, BENCH_TMUX)
    path = home_socket_path(socket)
    if not under(bench, os.path.realpath(path)):
        die("%s: refused: the socket %s leads out of the bench %s" % (what, path, bench))
    size = len(os.fsencode(path))
    if size > SOCKET_PATH_MAX:
        die("%s: refused: the socket path is too long for a socket's address (%d > %d): %s; "
            "name a shorter bench" % (what, size, SOCKET_PATH_MAX, path))
    return path


def cmd_bench_open(args):
    """Open an orchestrator on a bench: its home server on a socket inside the bench, the
    orchestrator in window 0, no tab, no remote control, the plugin directories and the
    settings it is given. Prints `socket=`, `tty=` (window 0's) and `session=` (its id, which
    names its transcript); `close --bench <dir> --socket <socket>` ends it."""
    bench = bench_root(args.bench, "bench-open")
    if not args.dir:
        die("bench-open: --dir is required")
    work = os.path.realpath(args.dir)
    if not under(bench, work) or not os.path.isdir(work):
        die("bench-open: refused: --dir '%s' must be inside the bench %s, an existing "
            "directory below it" % (args.dir, bench))
    title = args.title
    if (title_role(title) != ORCH or not TITLE_SHAPE.match(title)
            or re.search(r" \[[0-9A-Za-z]+\]\Z", title)):
        die("bench-open: refused: --title needs the orchestrator's name, in the shape of an "
            "orchestrator's title with a subject of at most 25 characters and no reference, "
            "got '%s'" % title[:40])
    if not args.plugin_dir:
        die("bench-open: refused: the orchestrator runs on plugin directories, and it needs a "
            "--plugin-dir")
    for plugin_dir in args.plugin_dir:
        if not os.path.isabs(plugin_dir):
            die("bench-open: refused: --plugin-dir '%s' is not an absolute path" % plugin_dir)
        if not os.path.isfile(os.path.join(plugin_dir, ".claude-plugin", "plugin.json")):
            die("bench-open: refused: --plugin-dir '%s' is not a plugin: it has no "
                ".claude-plugin/plugin.json" % plugin_dir)
    extra = {}
    if args.settings:
        try:
            with open(args.settings) as fh:
                extra = json.load(fh)
        except (OSError, ValueError) as exc:
            die("bench-open: refused: --settings '%s' cannot be read as JSON (%s)"
                % (args.settings, exc))
        if not isinstance(extra, dict):
            die("bench-open: refused: --settings '%s' is not a JSON object" % args.settings)
    if bool(args.prompt) == bool(args.prompt_file):
        die("bench-open: refused: an orchestrator needs a startup prompt, one of --prompt or "
            "--prompt-file")
    if args.prompt_file and not os.path.isfile(args.prompt_file):
        die("bench-open: prompt file not found: %s" % args.prompt_file)
    session = os.environ.get("ORCHESTRATOR_NEW_SESSION_ID") or str(uuid.uuid4())
    socket = home_socket(session)
    path = bench_server(bench, socket, "bench-open")
    catalogue = read_catalogue()
    servers = select_servers(args.mcp, catalogue)

    # The trust question is asked before any file is written, as for a spawn: a refusal leaves
    # nothing behind. A dry run touches nothing, and names the files a real opening would write.
    if not DRY_RUN:
        trust_state = settle_trust(work, args.trust, "bench-open")
    mcp_file = ""
    if servers:
        mcp_file = (state_file_path("mcp", title, "json") if DRY_RUN
                    else write_mcp_file(servers, catalogue, title))
    prompt_file = args.prompt_file
    if not prompt_file:
        prompt_file = (state_file_path("prompt", title, "txt") if DRY_RUN
                       else write_prompt_file(args.prompt, title))
    launch = build_command(work, title, args.model, args.mode, prompt_file, "", mcp_file, False,
                           args.effort, (), (), False, ("--session-id", session),
                           args.plugin_dir, None, "", "", extra)

    if DRY_RUN:
        print("bench=%s" % bench)
        print("launch=%s" % launch)
        print("home_server=%s" % socket)
        print("socket_path=%s" % path)
        print("home_conf=%s" % plugin_path(HOME_CONF))
        print("home_window0=%s" % title)
        print("session=%s" % session)
        print("mcp=%s" % (",".join(servers) or "none"))
        print("tab=none")
        print("remote_control=no")
        return

    script = write_launch_script(launch, title)
    os.makedirs(os.path.join(bench, BENCH_TMUX), mode=0o700, exist_ok=True)
    print("bench-open: model %s, effort %s, trust %s"
          % (args.model or "the host's default", args.effort or "the host's default",
             trust_state), file=sys.stderr)
    launch_epoch = time.time()
    pane_tty = make_home(socket, title, work, "%s -l %s" % (LOGIN_SHELL, script), "bench-open")
    made = {"terminal": NO_TAB, "home": socket, "tty": pane_tty}
    if args.verify:
        await_host(pane_tty, work, launch_epoch, made, "bench-open")
        print(verify_mode(work, launch_epoch, args.mode, args.model, made), file=sys.stderr)
    print("socket=%s" % socket)
    print("tty=%s" % pane_tty)
    print("session=%s" % session)


def close_bench(args):
    """End a bench's home server and every window of it, proved: no host left on any of its
    windows' ttys and no server left on its socket. A home that is not running is closed
    already."""
    for flag, given in (("--tty", args.tty), ("--expect-title", args.expect),
                        ("--keep-checkout", args.keep_checkout)):
        if given:
            die("close: refused: a bench close takes no %s: it ends the home server named by "
                "--socket, every window of it" % flag)
    if not args.socket:
        die("close: --bench needs --socket, the home server it opened")
    if not args.bench:
        die("close: --socket needs --bench, the bench it opened in")
    if not BENCH_SOCKET_SHAPE.match(args.socket):
        die("close: refused: '%s' is not the name of a home server the plugin makes" % args.socket)
    bench = bench_root(args.bench, "close")
    path = bench_server(bench, args.socket, "close")
    if DRY_RUN:
        print("close_bench=%s socket_path=%s" % (bench, path))
        return
    panes, why = home_panes(args.socket)
    if panes is None:
        if not home_answers(args.socket):
            print("closed 0 session(s): the home server %s is not running" % args.socket)
            return
        die("close: the home server %s cannot be listed: %s; it was NOT ended"
            % (args.socket, why))
    _, ttys = end_home(args.socket, "close", (panes, why), bench=True)
    trace_home(args.socket, "server", "close", "")
    remove_exited_home_socket(args.socket)
    print("closed %d session(s) of the home server %s" % (len(ttys), args.socket))
    sys.stdout.flush()


def cmd_screen(args):
    """What a tab is showing, right now.

    An agent that has gone quiet is inspected, not waited for — and inspecting it
    means reading what it is stopped on. The typed-command era read this through a
    scripting bridge; dropping that bridge dropped the reading with it, and the round that
    followed spent its sessions parked on a question nobody could see."""
    if not args.tty:
        die("screen: --tty is required")

    term, tty = terminal_for(args.tty), args.tty
    if term is ITERM:
        # The pane itself, from its server: its tab shows whichever window of it is viewed, and a
        # home tab is named for the session in window 0, the one a close reads.
        socket, _, host_tty = close_host_tty(tty)
        if host_tty != tty:
            term, tty = TmuxTerminal(socket), host_tty
        else:
            server = home_of_window0(tty)[0]
            if server and home_auditor(server):
                term = TmuxTerminal(server)
    for line in term.screen(tty, args.lines) or []:
        print(line)


def cmd_words(args):
    """`words --tty <tty>`: every message the operator sent the session on `tty`, read from its
    transcript, as one JSON line a takeover prints from (conversation_tail.words_masked)."""
    if not args.tty:
        die("words: --tty is required")
    path = transcript_on(args.tty)
    if not path:
        die("words: no transcript of the session on %s was found" % args.tty)
    try:
        print(json.dumps(conversation_tail.words_masked(path), ensure_ascii=False))
    except OSError as exc:
        die("words: the transcript %s cannot be read (%s)" % (path, exc.__class__.__name__))


def cmd_verify(args):
    if not args.tty:
        die("verify: --tty is required")
    # A home session's tab carries only the tmux client: its host runs in window 0 of the
    # server that client shows, so that is where the host is read. A read that fails is said,
    # never answered « not running »: the caller reads exit 1 with nothing said as a dead session.
    host_tty = args.tty
    try:
        socket = home_of_tab(args.tty, strict=True)
        if socket:
            panes, why = home_panes(socket)
            if panes is None:
                raise RuntimeError(why)
            host_tty = next((tty for index, tty in panes if index == "0"), args.tty)
        every = host_clis_on(host_tty, strict=True)
    except Exception as exc:
        die("verify: whether %s runs on %s cannot be read (%s)"
            % (HOST_CLI, args.tty, str(exc) or type(exc).__name__))
    # With --pid, only that process counts, whichever host CLI of the tty it is: another one
    # on a reused tty is « not running ».
    if args.pid is None:
        pid = every[0] if every else None
    else:
        pid = str(args.pid) if str(args.pid) in every else None
    if not pid:
        # With no --pid, nothing runs on the tty at all: the proof of a successor whose close of
        # its predecessor the host refused. The tab left on a shell keeps the place, so the
        # successor takes it here, no close ever running.
        if args.pid is None and not DRY_RUN:
            take_predecessors_place(args.tty, "verify")
        sys.exit(1)
    print("%s running on %s (pid %s)" % (HOST_CLI, args.tty, pid))


def stable_title(name):
    """A session's title without its leading activity glyph.

    The first character reflects whether the session is busy and flips on its own — `◑`
    while it works, `✳` once it idles. A rotation stands the old agent down and then takes
    ten seconds to bring up its replacement, so a title captured before it and compared
    after it is guaranteed to differ: the guard meant to make a close unambiguous refused
    every rotation instead. Both sides are stripped, so a caller that captured the glyph
    still matches."""
    return current_name(name.lstrip().lstrip("".join(c for c in name if not (c.isalnum() or c.isspace()))).strip())


def refuse_title(what, tty, name, expect):
    """The refusal of a close whose expected words are not in the session's title. With no
    `expect` there is nothing to compare."""
    if expect and stable_title(expect) not in stable_title(name):
        die("%s: refused: session on %s is titled '%s', which does not contain '%s'"
            % (what, tty, name, expect))


def close_made(made):
    """Close the session a spawn just made, by its own id; True only when it was closed.

    A refusal after the tab exists must leave no tab: an agent nobody can use, in a window
    the operator reads, is worse than a spawn that failed. The close goes through the
    terminal that made it, and any chain entry naming the session goes with it."""
    closed = (made.get("terminal") or terminal()).close_made(made)
    if made.get("home"):
        # The home server goes with its tab: every window of it, the session in window 0.
        watched = made.get("terminal") is not NO_TAB
        ended = kill_watched_home(made["home"]) if watched else kill_home(made["home"])
        if ended and watched:
            trace_home(made["home"], "server", "spawn-failed", made.get("tty"))
        closed = ended and closed
    if closed and made.get("tab_id"):
        chain_drop_tab(made["tab_id"])
    return closed


def apply_chain_plan(term, own, new, tab_id, effect, resident):
    """Write what a verified spawn does to the chain (§34): an agent appended to its
    caller's, or a successor handed the caller's agents and the entry naming the caller's tab.

    Called only once the session is verified running, or at once under --no-verify. The
    stable id is the one `create` returned, and the owners are asked of the terminal that
    made the session: an id it could not name writes nothing, the terminal having said why. A
    caller the terminal has no owner for writes nothing either: an empty owner reads every
    entry of a chain file, a recycled tty's strangers included, and a transfer would hand
    them all over."""
    if not own or effect == "none" or not tab_id:
        return
    own_owner = term.owner(own)
    if not own_owner:
        print("spawn: this session is not a tab of the app's (%s), so no session id names "
              "its chain entries; the chain was not updated (the %s was skipped)."
              % (own, effect), file=sys.stderr)
        return
    if effect == "append":
        chain_append(own, tab_id, new, own_owner, resident)
        return
    new_owner, _ = term.identity(new, fresh=True)
    if not new_owner:
        # A gate that cannot measure lets the launch through and says so.
        print("spawn: the successor's session on %s could not be read, so the chain "
              "stays with %s; place its next worker with --right-of <last worker tty>."
              % (new, own), file=sys.stderr)
        return
    n = chain_transfer(own, own_owner, new, new_owner)
    print("spawn: chain of %d worker(s) handed to the successor on %s" % (n, new),
          file=sys.stderr)
    # The caller's own entry in its orchestrator's chain follows the successor.
    _, own_tab_id = term.identity(own)
    if not own_tab_id:
        print("spawn: your own tab on %s could not be read, so no chain entry "
              "naming it was re-pointed to the successor." % own, file=sys.stderr)
        return
    repointed = chain_repoint_tab(own_tab_id, tab_id, new)
    if repointed:
        print("spawn: the entry naming your tab in %d chain(s) now names the "
              "successor on %s" % (repointed, new), file=sys.stderr)


async def close_session(app, tty, expect):
    """Close the SESSION on that tty, never its tab: with the host extension in use the
    tab also holds the review pane the operator is reading, and a session closed alone
    leaves its siblings; when it was the last one the app removes the tab itself (§25)."""
    _, tab, sess = await find_tab(app, tty)
    if tab is None:
        die("close: no session found on %s" % tty)
    name = await sess.async_get_variable("autoName") or ""
    refuse_title("close", tty, name, expect)
    KILL_SENT.add(tty)
    await sess.async_close(force=True)
    return name


def close_note(tty, was_running):
    """What the close's proof is worth, or "" when it is worth what it says.

    `wait_gone` watches the HOST CLI and nothing else, which is the process the fault was
    about. A tab holding only a shell has none, so the wait returns at once and the close
    is reported on the app's word alone — true of the close, and no evidence whatever about
    an agent. Saying which of the two happened costs one line and stops the stronger claim
    being read into the weaker case."""
    if was_running is None:
        return ("close: no process matching %s was found on %s, so this close is the app's "
                "word, not a reading of the process table." % (HOST_CLI, tty))
    return ""


# The ttys whose close went past its own checks: each close path, home tab, tab and window
# alike, marks its tty here before its first signal or close, an ordinary tab's once the
# terminal took its close. A close that fails after the mark
# may have ended the session, its window or its host; one that fails before it refused with the
# session as it was. The line of a rotation whose close failed says which.
KILL_SENT = set()
# The ttys whose close went through, marked before the « closed » line is printed: what fails
# after, that line's own write included, fails after the session was closed.
CLOSE_DONE = set()

# How long a close waits for what the operator typed in the session's prompt, and has not
# sent, to be sent or cleared, reading the prompt every INPUT_POLL seconds; under the bound of
# the module's close of an agent (60 s) and of a host's command (120 s). The module's close
# runs with 0: text there refuses at once, and the close is tried again at a later tick.
INPUT_WAIT = int(os.environ.get("ORCHESTRATOR_INPUT_WAIT", "45"))
INPUT_POLL = 2
# The exit code of a close refused for the session's prompt, one holding his text or one that
# cannot be read: nothing was closed, and the same close can be run again later.
UNSENT_EXIT = 3
# What every such refusal says of the way out.
UNSENT_WAY = ("Run this close again once he has sent or cleared it and the prompt can be read; "
              "this refusal is the launcher's, no refusal of the host's: never ask the session "
              "to call end_session, which would destroy his text")
UNSENT_KEPT = "the tab is kept, nothing was closed"
# What a refusal that shows his text says before the way out: a session that took the text for
# the host's own sent Ctrl-U to the pane (2026-12-21).
UNSENT_NEVER = ("Never clear it yourself, keys sent to its tab included, whoever seems to have "
                "put it there: only his order discards it (close --discard-typed \"<his words>\")")
# The host's prompt box: a rule above and below, its first line led by its mark and a no-break
# space: ❯, ! in bash mode, or no mark where it is drawn faint (a busy host on a theme of ANSI
# colours). The rules start at the first column, his own lines two further, so a rule he typed is
# no edge. A narrow window keeps of the upper one the session's name and its last cell.
PROMPT_TOP = re.compile("^\u2500{8,}| \u2500$")
PROMPT_RULE = re.compile("^\u2500{8,}")
PROMPT_FIRST = re.compile("^\\S?\u00a0")
# The edge of a box taller than its room, saying how many of his lines are past it: « ─── ↑ 37
# more ─── » above, his mark then out of sight, « ─── ↓ 24 more ─── » below.
PROMPT_MORE = re.compile("^\u2500+ ([\u2191\u2193] [0-9]+ more)(?: |$)")
# What the host draws of his text outside its box: on the row above it, that Ctrl+S put a draft
# aside; and, under the messages he sent during a turn that has not taken them, how to send them
# at once. It draws neither for a peer's message, a plugin's prompt or a task's notification.
STASH_SHOWN = re.compile("(?:^\\s*|\u00b7 )draft stashed(?:\\s*$| \u00b7 )", re.M)
QUEUE_SHOWN = re.compile("^\\s*(?:\u23bf\\s+)?(?:Queued \u00b7 \\S.*|(?:ctrl\\+\\S+ )+to send now)\\s*$", re.M)
# The placeholders of an empty box while a message of his waits, whatever the conversation above
# shows. Only one drawn faint right after the box's mark is the host's, never these words typed: a
# reading holds QUEUE_HINTED in its place, a NUL, which no screen carries.
QUEUE_HINTS = ("Press up to edit queued messages",
               "Press up to edit queued messages, Enter to send them now")
QUEUE_HINTED = "\x00"
QUEUED = "(a message of his waits for the turn's end: its words are not on the screen)"
STASHED = "(a draft put aside with Ctrl+S: its words are not on the screen)"
# What the host draws below its box while a dictation (/voice) records or is transcribed: « REC »
# in tap mode and « Transcribing… » once he stops, not faint; « listening… », « keep holding… »
# and, in fullscreen, « processing… », faint, which VOICE_FAINT keeps in a capture read as text.
VOICE_FAINT = re.compile("(?:^|\\s)(?:listening|keep holding|processing|Transcribing)\u2026")
# « REC » counts as the first word of its row or after its dot: a status bar may name one.
VOICE_SHOWN = re.compile("(?:^\\s*(?:\\S\\s)?|\\s\u25cf\\s)REC(?:\\s|$)|" + VOICE_FAINT.pattern)
# What tells of his text and is drawn faint, always or on a theme of ANSI colours: kept.
# So is a busy host's mark there, with its no-break space: without it the line shows no box.
FAINT_KEPT = (VOICE_FAINT, STASH_SHOWN, QUEUE_SHOWN,
              re.compile("^(?:[\u2191\u2193] [0-9]+ more|[\u276f!]\u00a0)$"))
# What a box read empty under a dictation holds, for the refusal that shows him his text.
DICTATING = "(a dictation in progress: its words are not on the screen yet)"
# The escape sequences a pane's capture carries: a style (SGR), any other CSI, an OSC (a link).
ESCAPE = re.compile(r"\x1b(?:\[([0-9;:?<>=]*)([ -/]*[@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)?|.)")
# SGR parameters that take arguments: a colour of 256 (5;n) or of the RGB (2;r;g;b).
SGR_COLOURS = ("38", "48", "58")


def sgr_words(params):
    """The attribute words of an SGR whose parameters are `params`, a colour's own arguments
    left out; an empty list is one reset."""
    words = params.split(";") if params else [""]
    i = 0
    while i < len(words):
        word = words[i]
        yield word
        if word in SGR_COLOURS and i + 1 < len(words):
            i += {"5": 2, "2": 4}.get(words[i + 1], 0)
        i += 1


def faint_after(params, faint):
    """Whether text is faint after an SGR whose parameters are `params`: 2 sets it, 0, 22 and
    an empty list reset it; a colour's own arguments are skipped, a 2 among them is no faint."""
    for word in sgr_words(params):
        if word in ("", "0", "22"):
            faint = False
        elif word == "2":
            faint = True
    return faint


def inverse_after(params, inverse):
    """Whether text is inverse after an SGR whose parameters are `params`: 7 sets it, 0, 27
    and an empty list reset it."""
    for word in sgr_words(params):
        if word in ("", "0", "27"):
            inverse = False
        elif word == "7":
            inverse = True
    return inverse


def queue_hint(cells, run):
    """QUEUE_HINTED when the faint `run` of `cells` is a placeholder of QUEUE_HINTS, whole or cut to
    the window's width, with nothing between the box's mark and it but the cursor on its first
    letter; else ""."""
    before = [cell for cell in cells[:run[0]] if cell[0]]
    row = "".join(cell[0] for cell in before).rpartition("\n")[2]
    mark = PROMPT_FIRST.match(row)
    ahead = row[mark.end():] if mark else ""
    if not mark or ahead and not (before[-1][2] and ahead == before[-1][0]):
        return ""
    words = ahead + "".join(cells[j][0] for j in run).partition("\n")[0].rstrip()
    cut = words[:-1] if len(words) > 1 and words[-1] == "\u2026" else None
    return QUEUE_HINTED if any(words == hint or cut and hint.startswith(cut)
                               for hint in QUEUE_HINTS) else ""


def placeholder_cursor(cells):
    """`cells`, as `(text, faint, inverse)`, with what the host draws faint left out: its
    placeholder and its suggestions, and the inverse cell right before one, its cursor on the
    placeholder's first letter (the rest of it faint). A faint run that tells of text of his
    (FAINT_KEPT) is kept: a dictation's words still heard, a draft put aside, a queued message.
    The placeholder that says one waits leaves its sign (`queue_hint`)."""
    kept, hints, run = set(), {}, []
    for i, cell in enumerate(cells + [("end", False, False)]):
        if cell[1]:
            run.append(i)
            continue
        if cell[0] and run:
            said = "".join(cells[j][0] for j in run)
            if any(kept_faint.search(said) for kept_faint in FAINT_KEPT):
                kept.update(run)
            else:
                hints[run[0]] = queue_hint(cells, run)
            run = []
    out = []
    for i, (text, faint, inverse) in enumerate(cells):
        if faint:
            # A line's break stays: a capture resets faint only on the line after.
            out.append(text if i in kept else hints.get(i, "") + "\n" * text.count("\n"))
            continue
        if inverse and text and not text.endswith("\n"):
            after = next((cell for cell in cells[i + 1:] if cell[0]), None)
            if after is not None and after[1] and not after[0].startswith("\n"):
                text = text[:-1]
        out.append(text)
    return "".join(out)


def unfaint(text):
    """A pane's capture with its escape sequences (`capture-pane -e`) as plain text, what the
    host draws faint left out (`placeholder_cursor`)."""
    runs, faint, inverse, at = [], False, False, 0
    for found in ESCAPE.finditer(text):
        runs.append((text[at:found.start()], faint, inverse))
        if found.group(2) == "m":
            params = found.group(1) or ""
            faint, inverse = faint_after(params, faint), inverse_after(params, inverse)
        at = found.end()
    runs.append((text[at:], faint, inverse))
    return placeholder_cursor(runs)


def plain_cells(line):
    """An iTerm2 screen line as text, what the host draws faint left out (`placeholder_cursor`)
    and its empty cells, which the app answers as NUL where the host moved the cursor over
    them, as spaces."""
    cells = []
    x = 0
    while True:
        try:
            cell = line.string_at(x)
        except IndexError:
            break
        style = line.style_at(x)
        cells.append((cell.replace("\x00", " "), bool(style is not None and style.faint),
                      bool(style is not None and getattr(style, "inverse", False))))
        x += 1
    # Spaces alone: the no-break space after the mark is what tells an empty box.
    return placeholder_cursor(cells).rstrip(" ")


def queued_text(above):
    """The messages he sent during a turn that has not taken them, as the lines `above` the box
    draw them, marks kept, "" when none is seen. A message sent just before them, with nothing
    drawn since, reads as one of them: only its colour tells it. A row « ⎿ » is a tool's result
    once a message is read, unless the rows right above it lead to a mark: he pasted that one."""
    at = next((i for i in range(len(above) - 1, -1, -1) if QUEUE_SHOWN.search(above[i])), 0)
    queue, first, read, result = [], 0, False, False
    for line in reversed(above[:at]):
        if not line.strip():
            if read and result:
                break
            continue
        marked = re.match("[\u276f!\u203a] ", line)
        if not (marked or line.startswith("  ")):
            break
        queue.insert(0, line.strip())
        first = 0 if marked else first + 1
        read = read or bool(marked)
        result = not marked and (result or line.lstrip().startswith("\u23bf"))
    else:
        # Up to the screen's first row: his lines there go on from a mark scrolled out of it.
        first = 0
    return "\n".join(queue[first:])


def typed_input(lines):
    """What the host's prompt box among `lines` (faint cells left out) holds: the text after
    its mark and the lines down to the edge below, "" when the box is empty; None when no box
    is drawn (a dialog in its place, a host still drawing, a shell), never taken for empty.
    An edge that hides lines of his (PROMPT_MORE) stands in the text for them.
    A dictation in progress holds text even where the box reads empty: the host draws the words
    it still hears faint, as it draws its placeholder, and says it records below the box.
    So do a draft he put aside, and a message of his that waits for the turn's end; a succession's
    guard (NOTICE_NAME) leaves the latter to the transcript, where his « vas-y » is one."""
    for start in range(len(lines) - 2, -1, -1):
        first = PROMPT_FIRST.match(lines[start + 1])
        more = PROMPT_MORE.match(lines[start])
        if not (first and PROMPT_TOP.search(lines[start]) or more and "\u2191" in more.group(1)):
            continue
        body = [more.group(1)] if more else []
        body.append(lines[start + 1][first.end() if first else 0:])
        below = len(lines)
        for at in range(start + 2, len(lines)):
            more = PROMPT_MORE.match(lines[at])
            if more or PROMPT_RULE.match(lines[at]):
                body += [more.group(1)] if more else []
                below = at + 1
                break
            body.append(lines[at])
        text = "\n".join(line.replace("\u00a0", " ").strip() for line in body).strip()
        waits = QUEUE_HINTED in text
        text = text.replace(QUEUE_HINTED, "").strip()
        if not text and any(VOICE_SHOWN.search(line) for line in lines[below:]):
            text = DICTATING
        aside = STASHED if start and STASH_SHOWN.search(lines[start - 1]) else ""
        queued = "" if NOTICE_NAME else queued_text(lines[:start]) or (QUEUED if waits else "")
        return "\n".join(part for part in (queued, aside, text) if part)
    return None


# What a screen that was read and shows no prompt box may be: the launcher cannot tell which.
NO_BOX = "a dialog, a host still drawing, or a pane that is not the host's"
# What a prompt box shows in place of text of his the screen does not hold, and what each stands
# for: a file of discarded text names them, so that none passes for the text itself.
NOT_ON_SCREEN = (
    (re.compile(r"\[Pasted text #[0-9]+(?: \+[0-9]+ lines)?\]"),
     "a paste, of which the box shows a label"),
    (re.compile(r"\[Image #[0-9]+\]"), "an image, of which the box shows a label"),
    (re.compile("^[\u2191\u2193] [0-9]+ more$", re.M),
     "lines past the edge of a box taller than its room"),
    (re.compile(re.escape(DICTATING)), "the words of a dictation in progress"),
    (re.compile(re.escape(QUEUED)), "a message of his that waits for the turn's end"),
    (re.compile(re.escape(STASHED)), "a draft he put aside"),
)


def not_on_screen(text):
    """What `text`, a prompt box as read, holds only a label or a placeholder of: one line each,
    the label as shown and what it stands for."""
    return ["« %s »: %s" % (shown, what) for pattern, what in NOT_ON_SCREEN
            for shown in dict.fromkeys(pattern.findall(text))]


# What `screen` says under a box it drew without the host's suggestion.
SUGGESTION_LEFT_OUT = "(the host's suggestion in this box, not typed, is left out)"


def box_as_typed(shown, bare):
    """`shown`, a screen's lines, its prompt box drawn as the close guard reads it, from `bare`,
    the same lines without what the host draws faint; where that takes text out of the box, a
    line under it says so. A box under a dictation stays as drawn: its faint words are his."""
    if typed_input(shown) == typed_input(bare):
        return shown
    for start in range(len(bare) - 2, -1, -1):
        if PROMPT_RULE.match(bare[start]) and PROMPT_FIRST.match(bare[start + 1]):
            end = next((at for at in range(start + 2, len(bare)) if PROMPT_RULE.match(bare[at])),
                       len(bare))
            if any(VOICE_SHOWN.search(line) for line in bare[end + 1:]):
                return shown
            return shown[:start + 1] + bare[start + 1:end] + shown[end:end + 1] \
                + [SUGGESTION_LEFT_OUT] + shown[end + 1:]
    return shown


def captured(pane, socket=""):
    """The capture of the tmux pane `pane`, of the home server `socket` when one is named, its
    faint runs left out, as lines."""
    where = ["-L", socket] if socket else []
    return unfaint(tmux_out(where + ["capture-pane", "-p", "-e", "-t", pane],
                            "close")).split("\n")


def prompt_text(lines_of):
    """What the operator typed in a host's prompt and has not sent, on the lines `lines_of()`
    reads: "" when nothing, None when they show no prompt box; raises, its reason said, when
    they cannot be read, or when no tab or pane was found to read (a terminal's `prompt_lines`
    then gives none): that is no screen without a box."""
    try:
        lines = lines_of()
    except SystemExit:
        raise RuntimeError("the reading died, its reason above")
    if not lines:
        raise RuntimeError("no tab or pane was found on that tty")
    return typed_input(lines)


def refuse_unsent(msg, text=None):
    """A close's refusal for its session's prompt, nothing closed (UNSENT_EXIT), on one line:
    `msg`, the way out, then that the tab is kept, or, with his `text`, that text last, its line
    breaks shown as ⏎ (`msg` then says the tab is kept), and never to clear it before the way
    out. A refusal with no text says nothing of keys: a dialog nobody answers may need them."""
    if text is None:
        line = "%s. %s: %s" % (msg, UNSENT_WAY, UNSENT_KEPT)
    else:
        line = "%s. %s. %s. His text: «%s»" % (msg, UNSENT_NEVER, UNSENT_WAY, " ⏎ ".join(
            UNPRINTABLE.sub("?", part) for part in text.split("\n")))
    print("ERROR: " + line, file=sys.stderr)
    sys.exit(UNSENT_EXIT)


def discard_typed(what, tty, read, words):
    """His explicit order to close past his unsent text: `words` are his, quoted word for word.
    Reads the prompt once; text there is copied to a file of the data root, headed by his words
    and the time, and the path is printed before the close goes on. Answers whether text was
    saved. What the box showed only a label or a placeholder of (not_on_screen) is named in the
    file and after the path: its content was never read. A prompt that holds nothing, shows no
    box or cannot be read saves nothing and answers False: the guard (await_unsent) then runs as
    it does without the order."""
    try:
        text = read()
    except Exception:
        return False
    if not text:
        return False
    missing = not_on_screen(text)
    now = time.gmtime()
    directory = os.path.join(DATA_DIR, "discarded-text")
    os.makedirs(directory, mode=0o700, exist_ok=True)
    path = os.path.join(directory, "%s-%s.txt" % (time.strftime("%Y%m%dT%H%M%SZ", now),
                                                  os.path.basename(tty)))
    fd = open_data_file(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write("%s: the operator's order to close %s past the text he typed there, at %s:\n"
                 "« %s »\n\nThe text, as it stood in the prompt:\n%s\n"
                 % (what, tty, time.strftime("%Y-%m-%dT%H:%M:%SZ", now), words, text))
        if missing:
            fh.write("\nNot in this file, the screen did not hold it:\n%s\n"
                     % "\n".join("- " + line for line in missing))
    print("%s: his text typed on %s and not sent is lost by his order, « %s »: it is saved in %s"
          % (what, tty, words, path), file=sys.stderr)
    if missing:
        print("%s: that file does not hold all of it, the screen showed only a label or a "
              "placeholder of: %s" % (what, "; ".join(missing)), file=sys.stderr)
    sys.stderr.flush()
    return True


def await_unsent(what, tty, read, bound=None, sleep=time.sleep, clock=time.time, hold=None):
    """Wait, before a close kills the session on `tty`, until `read()` says its prompt holds
    nothing the operator typed: what he typed is sent or cleared, never destroyed. Answers
    whether text was seen, so the caller prints what he sent. A prompt that cannot be read is
    not known empty: the close refuses at once. A screen with no prompt box (`read()` None) is
    not known empty either: waited for as text is. Past `bound` seconds with text still there,
    or unread since, it refuses too, the line carrying his text, on one line, for the caller to
    show him. A refusal keeps the tab: nothing was killed. Once text is seen, `hold(left)` is
    called on each poll of the wait with the seconds left of it."""
    bound = INPUT_WAIT if bound is None else bound
    end = clock() + bound
    seen, last, said = False, "", set()
    while True:
        try:
            text = read()
        except Exception as exc:
            if not seen:
                refuse_unsent("%s: refused: the prompt on %s cannot be read (%s), so whether it "
                              "holds text the operator typed and has not sent is not known"
                              % (what, tty, (str(exc) or type(exc).__name__).replace("\n", " ")))
            text = None
        if text == "":
            return seen
        kind = "box" if text is None else "text"
        if kind not in said and not (kind == "box" and seen):
            print("%s: the prompt on %s %s: waiting up to %ds for it to be sent or cleared"
                  % (what, tty, "shows no prompt box (%s), so what it holds is not known" % NO_BOX
                     if kind == "box" else "holds text the operator typed and has not sent",
                     bound), file=sys.stderr)
            sys.stderr.flush()
            said.add(kind)
        if text is not None:
            seen, last = True, text
        now = clock()
        if now >= end:
            if not seen:
                refuse_unsent("%s: refused: the screen on %s showed no prompt box for %ds (%s), "
                              "so whether it holds text the operator typed and has not sent is "
                              "not known" % (what, tty, bound, NO_BOX))
            refuse_unsent("%s: refused: the prompt on %s still holds text the operator typed and "
                          "has not sent, after %ds: %s. Show him his text verbatim and say it "
                          "waits in that tab" % (what, tty, bound, UNSENT_KEPT), last)
        # Under a second left, none: a delay of 0 is a message kept until a key.
        if seen and hold is not None and end - now >= 1:
            hold(end - now)
        sleep(INPUT_POLL)


# His order of 2026-11-28, for every succession, whatever the role and the verb that closes
# (await_leave): the predecessor is closed only after three minutes
# with no input of his sent to it and its box empty, then « succession engagée » shown in its tab,
# then a minute in which a prompt of « patiente » alone holds it and « vas-y » alone, or silence, lets
# it go. Any other prompt of his, or his box busy past the minute, starts the three minutes again.
# Both words are read in either tab of the succession, and « vas-y » after other words of his too.
# Both 0: no schedule, only what he typed and has not sent is waited for (the suite's default).
SUCCESSION_QUIET = int(os.environ.get("ORCHESTRATOR_SUCCESSION_QUIET", "180"))
SUCCESSION_NOTICE = int(os.environ.get("ORCHESTRATOR_SUCCESSION_NOTICE", "60"))
# The origins a transcript gives a prompt of his: typed at the terminal, or through the bridge.
OPERATOR_ORIGINS = conversation_tail.WORD_ORIGINS
# A prompt queued while a turn runs is written at once as an `enqueue` with no origin, and as an
# attachment only when the turn takes it: the host's own messages there are one wrapping tag.
QUEUED_WRAPPER = re.compile(r"^\s*<([A-Za-z][\w-]*)[\s>][\s\S]*</\1>\s*$")
GO_WORD = re.compile(r"^vas?[\s-]*y[\s.!]*$", re.I)
HOLD_WORD = re.compile(r"^patiente?[\s.!]*$", re.I)
# What each word does and what silence does. The name of the session it closes is set before it
# (notice_text); on a client too narrow for both, NOTICE_SHORT and the name cut: never the words.
NOTICE_SHORT = "fermée dans 1 min, « patiente » garde, « vas-y » ferme"
NOTICE_TEXT = "succession engagée, fermée dans 1 min : « patiente » la garde, « vas-y » ferme"
# The guard in progress (await_leave): the session it would close, and the verb that runs it.
NOTICE_NAME = ""
SUCCESSION_VERB = "takeover"


# The guard's banner: the home server its tmux calls go to ("" the caller's own), and why it
# refuses where it could not be shown.
NOTICE_SERVER = ""
NOTICE_UNSHOWN = ""
UNSHOWN = "« succession engagée » reached no client of the home server, so his silence is no answer"


def notice_text(width=None):
    """The notice, whole where a status line of `width` columns holds it (its two blanks
    counted); else the short one, the name cut in its middle, its last characters kept."""
    whole = "%s — %s" % (NOTICE_NAME, NOTICE_TEXT) if NOTICE_NAME else NOTICE_TEXT
    if width is None or not NOTICE_NAME or len(whole) + 2 <= width:
        return whole
    name, room = NOTICE_NAME, width - len(NOTICE_SHORT) - 5
    if len(name) > room:
        name = name[:max(room - 10, 6)] + "…" + name[-9:]
    return "%s — %s" % (name, NOTICE_SHORT)


def on_notice(args):
    """`args` aimed at the server the banner is shown on."""
    return (["-L", NOTICE_SERVER] if NOTICE_SERVER else []) + list(args)


def notice_width():
    """The columns of the narrowest client of the banner's server, or None when tmux says none."""
    said = tmux_quiet(on_notice(["list-clients", "-F", "#{client_width}"])) or ""
    return min((int(word) for word in said.split() if word.isdigit()), default=None)


# A takeover's own deadline, under the 600 s of the tool call that runs it.
TAKEOVER_DEADLINE = int(os.environ.get("ORCHESTRATOR_TAKEOVER_DEADLINE", "570"))
LAUNCHED = time.time()


# What the host writes where he interrupts a turn.
INTERRUPTED = "[Request interrupted"


def message_text(content):
    """His message's text, its images named: a screenshot sent with no word is a message."""
    return conversation_tail.with_images(conversation_tail.parts_text(content).strip(), content)


def transcript_events(path, replies=False):
    """`(events, whole)` of the tail of the transcript `path`, `whole` when it is the whole file,
    each event as `(kind, epoch seconds, text)` in order. `his`: a prompt of his that a turn took
    (typed, or through the bridge). `queued`: one waiting for a turn. `answer`: his answer to a
    dialog. With `replies`, also `reply`: a reply that ends its turn; `cut`: a turn ended with no
    answer (interrupted, an error); `other`: a prompt not his that opens a turn (a peer, a
    notification, a plugin). None when it cannot be read, or an input of his or a reply has no
    time that can be read: nothing is known old then."""
    try:
        lines, whole = conversation_tail.read_tail(path)
    except OSError:
        return None
    marks = ('"origin"', '"answers"', '"enqueue"') + (('"assistant"', INTERRUPTED) if replies else ())
    out = []
    for line in lines:
        if not any(mark in line for mark in marks):
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict) or entry.get("isSidechain"):
            continue
        found, text, meta = None, "", entry.get("isMeta")
        kind = entry.get("type")
        message = entry.get("message") if isinstance(entry.get("message"), dict) else {}
        if kind == "user":
            origin = entry.get("origin")
            answered = entry.get("toolUseResult")
            if isinstance(origin, dict):
                text = message_text(message.get("content"))
                found = ("his" if not meta and origin.get("kind") in OPERATOR_ORIGINS
                         and entry.get("promptSource") != "system" else "other")
            elif not meta and isinstance(answered, dict) and "answers" in answered:
                found = "answer"
            elif conversation_tail.parts_text(message.get("content")).startswith(INTERRUPTED):
                found = "cut"
        elif kind == "attachment" and not meta:
            queued = entry.get("attachment")
            origin = queued.get("origin") if isinstance(queued, dict) else None
            if isinstance(origin, dict) and queued.get("type") == "queued_command" \
                    and origin.get("kind") in OPERATOR_ORIGINS and not queued.get("isMeta"):
                found, text = "his", message_text(queued.get("prompt"))
        elif kind == "queue-operation" and not meta and entry.get("operation") == "enqueue":
            content = entry.get("content")
            if isinstance(content, str) and not QUEUED_WRAPPER.match(content):
                found, text = "queued", content
        elif kind == "assistant" and replies:
            # Words before a tool call end no turn; an interrupted reply has a null stop reason.
            stop = message.get("stop_reason", "")
            said = conversation_tail.reply_text(entry) is not None
            if said and stop not in ("tool_use", None):
                found = "reply"
            elif stop is None or entry.get("isApiErrorMessage") or message.get("model") == "<synthetic>":
                found = "cut"
        if found is None or (not replies and found in ("other", "cut")):
            continue
        moment = conversation_tail.stamp(entry)
        if moment is None and found not in ("other", "cut"):
            return None
        out.append((found, moment.timestamp() if moment else None, text.strip()))
    return out, whole


def operator_inputs(path):
    """His inputs in the transcript `path`, as `(epoch seconds, text)` in their order: his prompts,
    sent or queued while a turn runs, and his answers to a dialog (text ""). None as
    transcript_events."""
    found = transcript_events(path)
    return None if found is None else [(at, text) for _, at, text in found[0]]


# What a successor quotes of a long message of his to take it up.
TAKEN_UP_HEAD = 200


def unanswered(path):
    """His last message in the transcript `path` that has no answer, as `(epoch seconds, text)`,
    or None; raises when the transcript cannot be read. Only the reply that ends a turn which took
    his message answers it: not that of a turn another opened, nor of one that ran while his
    message waited in the queue. A launcher's startup prompt, the first message of the file, and a
    dialog's answer are no message of his."""
    found = transcript_events(path, replies=True)
    if found is None:
        raise OSError("the transcript %s cannot be read" % path)
    events, first = found
    last = before = None
    taken, queued = False, ""
    for kind, at, text in events:
        if kind in ("his", "queued") and text:
            startup = first and conversation_tail.STARTUP.match(text)
            first = False
            if startup:
                continue
            if kind == "queued":
                before, queued = last, text
            else:
                queued = ""
            last, taken = (at, text), kind == "his"
        elif kind == "reply":
            if taken:
                last = None
            taken = False
        elif kind == "cut":
            taken = False
        elif kind == "other":
            # What was queued comes as another's prompt: a plugin's command, none of his.
            if queued and queued in text:
                last, queued = before, ""
            taken = False
    return last


def quoted_form(text):
    """`text` as a quote is compared: line breaks and blanks one space, none inside « », one
    apostrophe."""
    text = re.sub(r"[\s⏎]+", " ", text.replace("’", "'"))
    return text.replace("« ", "«").replace(" »", "»").strip()


def taken_up(at, text):
    """Whether this session quoted his message `text` between « » in a reply written after `at`:
    it took it up in front of him, in its own tab."""
    session = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    path = transcript_of_session(session) if session else None
    if not path:
        return False
    try:
        found = conversation_tail.messages(path)
    except OSError:
        return False
    # Whole between its marks: «ok» is not taken up by a quote that only starts so.
    form = quoted_form(text)
    quote = "«" + (form + "»" if len(form) <= TAKEN_UP_HEAD else form[:TAKEN_UP_HEAD])
    return any(who == "reply" and moment.timestamp() > at and quote in quoted_form(said)
               for moment, who, said in found)


def refuse_unanswered(what, tty, ordered=None, scheduled=False, noticed=None):
    """Refuses, nothing closed (UNSENT_EXIT), while his last message in the session on `tty` has
    no answer and this session did not take it up, or while that cannot be read of a host that
    runs there. `ordered` is when he said « vas-y » to the notice: his order to close, over that
    message and what came before. A « vas-y » after the notice shown at `noticed` holds nothing.
    With his schedule off (`scheduled` False: a test's setting), a session with no transcript
    holds none."""
    pending, why = None, ""
    try:
        path = transcript_on(tty)
        if path:
            pending = unanswered(path)
        elif scheduled:
            why = "no transcript of it was found"
    except Exception as exc:
        why = str(exc) or type(exc).__name__
    if why:
        try:
            running = bool(host_clis_on(tty, strict=True))
        except Exception:
            running = True
        if not running:
            return
        print("ERROR: %s: refused: whether his last message in the session on %s has its answer "
              "cannot be read (%s): %s. Run this %s again once it can; never ask the session to "
              "call end_session" % (what, tty, why, UNSENT_KEPT, what), file=sys.stderr)
        sys.exit(UNSENT_EXIT)
    if pending is None or taken_up(*pending):
        return
    if ordered is not None and (pending[0] <= ordered or GO_WORD.match(pending[1])):
        return
    if noticed is not None and pending[0] > noticed and GO_WORD.match(pending[1]):
        return
    print("ERROR: %s: refused: his last message in the session on %s has no answer: %s. Run this "
          "%s again once that session has answered it, or take it up: quote it between « » in the "
          "reply that ends your turn in your own tab (text before a tool call is not kept), saying "
          "you hold it, then run it again in your next turn; never ask the session to "
          "call end_session. His message: «%s»" % (what, tty, UNSENT_KEPT, what, " ⏎ ".join(
              UNPRINTABLE.sub("?", part) for part in pending[1].split("\n"))), file=sys.stderr)
    sys.exit(UNSENT_EXIT)


# Whether this tmux draws a pane under a message (display-message -C, from tmux 3.6), read once.
NOTICE_LIVE = None


def notice_live():
    """Whether the home server's tmux takes display-message -C, read on its version once: tmux 3.6
    and later. An answer that spells no version is taken as an older one: its notice is shown once,
    never refused; a tmux that does not answer ends the command."""
    global NOTICE_LIVE
    if NOTICE_LIVE is None:
        found = re.search(r"([0-9]+)\.([0-9]+)", tmux_out(["-V"], "takeover"))
        NOTICE_LIVE = bool(found) and (int(found.group(1)), int(found.group(2))) >= (3, 6)
    return NOTICE_LIVE


# While a second status line is held: its session, the tab line to set at [0] (None where the
# session has its own), and the options clear_notice puts back, in order, as (option, the
# session's own value or None when it had none).
NOTICE_HELD = None
# The SIGTERM and SIGHUP handlers found while a notice is held, for clear_notice to put back.
NOTICE_SIGNALS = {}
# The notice and the sign are held on a second status line of their own: it takes no key,
# freezes no pane and leaves the line of the window tabs whole.
STATUS_SIGN = "#[fg=#000000,bg=#ffaf5f,bold] %s #[default]"
NOTICE_STATUS = STATUS_SIGN % NOTICE_TEXT
# Shown in his tab while a takeover waits on text in his box (show_held).
HELD_TEXT = "succession retenue"
HELD_STATUS = STATUS_SIGN % HELD_TEXT
# While that sign is up: its window, the clients its message went to (None when it is on the
# status line), and whether it replaced a notice there.
HELD_SIGN = None


def tmux_quiet(args):
    """What tmux printed for one call, or None when it could not be run or refused it: for a
    call whose failure is never fatal."""
    try:
        done = tmux_call(args)
    except TmuxError:
        return None
    return done.stdout if done.returncode == 0 else None


def second_line_kept(session):
    """What a second status line on `session` replaces, as (the tab line to set at [0] or None,
    the options to put back); None when tmux does not say. A session with no status-format of
    its own is given a copy of the global tab line, and its whole array is unset after: an array
    set at [1] alone would leave the tabs' line empty."""
    tabs = tmux_quiet(on_notice(["show-options", "-gv", "status-format[0]"]))
    status = tmux_quiet(on_notice(["show-options", "-t", session, "status"]))
    value = tmux_quiet(on_notice(["show-options", "-v", "-t", session, "status"]))
    formats = tmux_quiet(on_notice(["show-options", "-t", session, "status-format"]))
    if None in (tabs, status, value, formats) or not tabs.strip():
        return None
    # Shown without -g, an option the session does not set itself prints nothing.
    status = value.rstrip("\n") if status.strip() else None
    own = [line for line in formats.split("\n") if line.startswith("status-format[")]
    second = None
    if any(line.startswith("status-format[1] ") for line in own):
        second = tmux_quiet(on_notice(["show-options", "-v", "-t", session, "status-format[1]"]))
        if second is None:
            return None
        second = second.rstrip("\n")
    # A notice or a sign a run killed before its clear left there is not the session's own,
    # nor are the line count and the array it set with it.
    if second and (second in (NOTICE_STATUS, HELD_STATUS) or second.endswith(
            tuple(" — %s #[default]" % said for said in (NOTICE_TEXT, NOTICE_SHORT)))):
        own, status = [], None
    # The line count first: the second line goes before what it showed.
    if own:
        return None, [("status", status), ("status-format[1]", second)]
    return tabs.rstrip("\n"), [("status", status), ("status-format", None)]


def hold_notice(window, text=None):
    """`text`, the notice by default, set on a second status line of `window`'s session until
    clear_notice, what the session had kept; answers whether tmux took it."""
    global NOTICE_HELD
    # A status line and a message are tmux formats: « # » is doubled there.
    text = (notice_text(notice_width()) if text is None else text).replace("#", "##")
    session = tmux_quiet(on_notice(["display-message", "-p", "-t", window, "#{session_id}"]))
    session = (session or "").strip()
    if not session.startswith("$"):
        return False
    if NOTICE_HELD is None:
        kept = second_line_kept(session)
        if kept is None:
            return False
        NOTICE_HELD = (session,) + kept
        clear_at_end()
    tabs = NOTICE_HELD[1]
    lines = [] if tabs is None else [("status-format[0]", tabs)]
    for option, value in lines + [("status-format[1]", STATUS_SIGN % text), ("status", "2")]:
        if tmux_quiet(on_notice(["set-option", "-t", session, option, value])) is None:
            clear_notice()
            return False
    return True


def clear_at_end():
    """clear_notice run at the takeover's end too: a refusal or a death exits through sys.exit,
    and a signal runs no atexit (notice_signals)."""
    atexit.register(clear_notice)
    notice_signals()


def show_held(window, left):
    """« succession retenue » in his tab while the takeover waits on text in his box, `left`
    seconds of that wait left, until release_held or clear_notice: on the second status line.
    Where tmux refuses that line, from tmux 3.6 a -C message, shown again on each poll since a
    key of his clears it; before, nothing: a message without -C would freeze the pane he types
    in. A refusal of the sign's own draw is never fatal; the read of tmux's version and of its
    clients before it is."""
    global HELD_SIGN
    if HELD_SIGN is None:
        replaced = NOTICE_HELD is not None
        if hold_notice(window, HELD_TEXT):
            HELD_SIGN = (window, None, replaced)
            return
    elif HELD_SIGN[1] is None:
        return
    if notice_live():
        clients = notice_clients()
        if HELD_SIGN is None:
            clear_at_end()
        HELD_SIGN = (window, clients, False)
        for client in clients:
            tmux_quiet(on_notice(["display-message", "-c", client, "-C", "-d",
                                  str(int(left) * 1000), "-t", window, HELD_TEXT]))


def release_held():
    """His text sent or cleared, the wait on his box over: « succession retenue » goes, and the
    notice it replaced on the status line goes back there until his schedule takes it down."""
    global HELD_SIGN
    if HELD_SIGN is None:
        return
    window, _, replaced = HELD_SIGN
    if replaced:
        HELD_SIGN = None
        hold_notice(window)
    else:
        clear_notice()


def clear_notice():
    """The options a held notice or sign replaced put back, its second line gone, and a sign's
    message taken down; never fatal. SIGTERM and SIGHUP are held back from before the notice is
    taken to the end of the restore, then raised: the launcher forwards a signal sent to the
    process group, so a second one may land in the restore. Its tmux calls run apart from the
    group meanwhile."""
    global NOTICE_HELD, HELD_SIGN, CHILDREN_APART, BADGE_HELD
    pending, found = [], {}
    try:
        for sig in (signal.SIGTERM, signal.SIGHUP):
            handler = signal.getsignal(sig)
            if handler is not None:
                found[sig] = handler
                signal.signal(sig, lambda signum, frame: pending.append(signum))
    except ValueError:
        pass
    apart, CHILDREN_APART = CHILDREN_APART, True
    try:
        badge, BADGE_HELD = BADGE_HELD, None
        if badge is not None:
            try:
                set_badge(*badge)
            except (Exception, SystemExit) as exc:
                print("%s: the badge of %s was not put back (%s)"
                      % (SUCCESSION_VERB, badge[0], str(exc) or type(exc).__name__), file=sys.stderr)
        sign, HELD_SIGN = HELD_SIGN, None
        if sign is not None and sign[1] is not None:
            for client in sign[1]:
                # tmux takes a message down only under another: an empty one of 1 ms.
                tmux_quiet(on_notice(["display-message", "-c", client, "-C", "-d", "1", "-t",
                                      sign[0], ""]))
        held, NOTICE_HELD = NOTICE_HELD, None
        if held is not None:
            session, _, kept = held
            for option, value in kept:
                tmux_quiet(on_notice(["set-option", "-t", session, option, value]
                                     if value is not None
                                     else ["set-option", "-u", "-t", session, option]))
    finally:
        CHILDREN_APART = apart
        put_back(found)
        put_back(NOTICE_SIGNALS)
        NOTICE_SIGNALS.clear()
    if pending:
        signal.raise_signal(pending[0])


def notice_signals():
    """SIGTERM and SIGHUP take a held notice down before they end the takeover, which runs no
    atexit on a signal's default action; a signal ignored stays ignored. Only the main thread
    can set them: elsewhere nothing is changed."""
    try:
        for sig in (signal.SIGTERM, signal.SIGHUP):
            found = signal.getsignal(sig)
            if sig not in NOTICE_SIGNALS and found not in (signal.SIG_IGN, None):
                NOTICE_SIGNALS[sig] = found
                signal.signal(sig, clear_on_signal)
    except ValueError:
        pass


def clear_on_signal(signum, frame):
    """A held notice taken down on SIGTERM or SIGHUP, then the signal raised again through the
    handler found before it, which ends the process as it would have."""
    clear_notice()
    if signal.getsignal(signum) is clear_on_signal:
        signal.signal(signum, signal.SIG_DFL)
    signal.raise_signal(signum)


def notice_clients():
    """The names of the home server's clients."""
    return tmux_out(on_notice(["list-clients", "-F", "#{client_name}"]), "takeover").split()


def message_notice(window, clients, left):
    """The notice as a tmux message on each of `clients` for `left` seconds, `window` the target
    its format is read in: where tmux refused the second status line. Measured on tmux 3.8:
    without -C his pane is no longer drawn while a message is up; a key he presses clears it and
    still reaches the pane, which -N would swallow (« patiente » could not be typed): -C, never
    -N, and reshow_succession shows it again on each poll. A tmux before 3.6 refuses -C: there
    it is shown once without it."""
    live = ["-C"] if notice_live() else []
    text = notice_text(notice_width()).replace("#", "##")
    for client in clients:
        tmux_out(on_notice(["display-message", "-c", client] + live
                           + ["-d", str(int(left) * 1000), "-t", window, text]), "takeover")


def notify_succession(window):
    """« succession engagée » shown to the home server's clients: held on a second status line
    until clear_notice, or, when tmux refuses that, as a message for the notice's minute
    (message_notice). Answers how many clients were shown it, or None when no client is
    attached to that server: nobody to read it, and nobody typing there."""
    clients = notice_clients()
    if not clients:
        return None
    if not hold_notice(window):
        message_notice(window, clients, SUCCESSION_NOTICE)
    return len(clients)


def reshow_succession(window, left):
    """The notice's message shown again for the `left` seconds of its minute, where it is one
    (no status line held) and the pane is drawn under it (notice_live): re-shown without -C, it
    would freeze his pane for the whole minute."""
    if NOTICE_HELD is None and notice_live():
        message_notice(window, notice_clients(), left)


def refuse_succession(tty, why, late=False):
    """A refusal from his schedule, the predecessor kept (UNSENT_EXIT), `why` its cause, `late`
    at the guard's deadline."""
    verb = SUCCESSION_VERB
    print("ERROR: %s: refused: the predecessor on %s was not let go%s (%s). Run the %s again: his "
          "three minutes are read from his transcript: %s is kept, nothing was closed"
          % (verb, tty, " before the %s's deadline" % verb if late else "", why, verb,
             "window 0" if verb == "takeover" else "its tab"), file=sys.stderr)
    sys.exit(UNSENT_EXIT)


# While a plain tab's badge holds the notice: its tty and the badge it had.
BADGE_HELD = None


def set_badge(tty, text):
    """The badge of the iTerm2 session on `tty` set to `text`; answers the one it had."""
    async def go(iterm2, connection):
        app = await iterm2.async_get_app(connection)
        _, _, sess = await find_tab(app, tty)
        if sess is None:
            die("no session found on %s" % tty)
        had = (await sess.async_get_profile()).badge_text
        profile = iterm2.LocalWriteOnlyProfile()
        profile.set_badge_text(text)
        await sess.async_set_profile_properties(profile)
        return had
    return run(go)


def badge_notice(tty):
    """The notice as the badge of a tab with no status line, seen in that tab alone, until
    clear_notice; answers how many were shown it."""
    global BADGE_HELD
    try:
        had = set_badge(tty, notice_text())
    except (Exception, SystemExit) as exc:
        print("%s: the badge of %s was not set (%s)"
              % (SUCCESSION_VERB, tty, str(exc) or type(exc).__name__), file=sys.stderr)
        return 0
    BADGE_HELD = (tty, had or "")
    clear_at_end()
    return 1


def await_succession(tty, transcript, read, notify, state, sleep=time.sleep, clock=time.time,
                     end=None, refresh=None, clear=None):
    """Wait, before a succession ends its predecessor on `tty`, for his schedule to let it go: three
    minutes with no input of his (`transcript()`, its path) and its box empty (`read()`, as
    prompt_text answers), then `notify()`, then a minute for his answer. `state` keeps the notice
    across calls. Answers the line that says why it went, or None as soon as his box is not empty:
    the caller waits for what he typed (await_unsent), then calls again. Refuses, the window kept,
    to be run again, when no transcript is found, when the notice could not be shown, and at `end`
    (the takeover's deadline less a wait on his box), which never cuts a notice's minute: no
    notice is shown that its minute would pass. `notify()` None, no client attached: gone with no
    notice's minute, the box and the transcript checks being the guard. `refresh(left)` shows the
    notice again on each poll of its minute, with the seconds left of it: a key of his, or another
    message, clears it. `clear()` takes it down once his input answers it. His « vas-y » and
    « patiente » in this session's own tab (own_words) count as in the predecessor's, its « vas-y »
    only once a notice was shown."""
    end = LAUNCHED + TAKEOVER_DEADLINE - INPUT_WAIT if end is None else end
    said = set()
    while True:
        now = clock()
        # His « vas-y » read first: the host answering it may draw no box.
        path = transcript()
        if not path:
            refuse_succession(tty, "no transcript of it was found, so his last input there is "
                                   "not known")
        inputs = operator_inputs(path)
        unread = inputs is None
        own = own_words()
        heard = sorted((inputs or []) + own)
        notice = state.get("notice")
        # His « vas-y » to a notice: his last word since the first one shown, in the latest one's
        # minute or after other words of his.
        shown = state.get("shown") or notice
        since = [(at, text) for at, text in heard
                 if shown is not None and at > (state.get("first") or shown)]
        if since and GO_WORD.match(since[-1][1]) and (
                0 < since[-1][0] - shown <= SUCCESSION_NOTICE
                or not all(GO_WORD.match(text) for _, text in since)):
            state["go"], state["ordered"] = True, since[-1][0]
            return "%s: he said « vas-y » to « succession engagée »" % SUCCESSION_VERB
        answer = next((text for at, text in heard if notice is not None and at > notice), None)
        try:
            box = read()
        except Exception:
            box = None
        if box != "":
            state["busy"] = now
            return None
        last = now if unread else max([at for at, _ in inputs] + [state.get("busy", 0)]
                                      + [at for at, text in own if HOLD_WORD.match(text)])
        if notice is not None:
            if answer is not None or unread or (now - notice >= SUCCESSION_NOTICE
                                                and state.get("busy", 0) > notice):
                print("%s: %s: three minutes from his input again" % (
                    SUCCESSION_VERB, "his answer to « succession engagée » cannot be read, its "
                    "transcript is unreadable" if answer is None and unread
                    else "he answered « succession engagée »%s" % (
                        " with « patiente »" if answer and HOLD_WORD.match(answer) else "")),
                    file=sys.stderr)
                notice = state["notice"] = None
                if clear is not None:
                    clear()
            elif now - notice >= SUCCESSION_NOTICE:
                return "%s: no answer %ds after « succession engagée »" % (SUCCESSION_VERB,
                                                                           now - notice)
        if notice is None:
            quiet = now - last
            if now + SUCCESSION_NOTICE > end:
                refuse_succession(tty, "its transcript cannot be read, so his last input there is "
                                       "not known" if unread else "his last input is %ds old, under "
                                  "%ds" % (quiet, SUCCESSION_QUIET) if quiet < SUCCESSION_QUIET
                                  else "his last input is %ds old, and the %ds his answer to "
                                  "« succession engagée » may take no longer fit" % (
                                      quiet, SUCCESSION_NOTICE), late=True)
            if not unread and quiet >= SUCCESSION_QUIET:
                shown = notify()
                if shown is None:
                    return ("%s: no client is attached to the predecessor's tmux server: nobody "
                            "to read « succession engagée » or to type there" % SUCCESSION_VERB)
                if not shown:
                    refuse_succession(tty, NOTICE_UNSHOWN or UNSHOWN)
                print("%s: « succession engagée » shown on %d client(s)%s: a minute for his "
                      "answer" % (SUCCESSION_VERB, shown, " of window 0"
                                  if SUCCESSION_VERB == "takeover" else ""), file=sys.stderr)
                state["notice"] = state["shown"] = now
                state["first"] = state.get("first") or now
                continue
            why = ("its transcript cannot be read, so his last input there is not known" if unread
                   else "his last input is %ds old, under %ds" % (quiet, SUCCESSION_QUIET))
        else:
            why = "« succession engagée » shown %ds ago, waiting for his answer" % (now - notice)
            left = int(SUCCESSION_NOTICE - (now - notice))
            # Under a second left, none: a delay of 0 is a message kept until a key.
            if refresh is not None and now > notice and left >= 1:
                refresh(left)
        kind = re.sub(r"[0-9]+", "#", why)
        if kind not in said:
            print("%s: the predecessor on %s is kept: %s" % (SUCCESSION_VERB, tty, why),
                  file=sys.stderr)
            sys.stderr.flush()
            said.add(kind)
        sleep(INPUT_POLL)


def window_banner(window, server=""):
    """A guard's banner on the status line of the tmux window `window`, of the home server
    `server` when it is not the caller's: `(notify, refresh, hold)`."""
    global NOTICE_SERVER
    NOTICE_SERVER = server
    return (lambda: notify_succession(window), lambda left: reshow_succession(window, left),
            lambda left: show_held(window, left))


def badge_banner(tty):
    """A guard's banner for a tab with no status line: the badge of the tab on `tty`."""
    global NOTICE_UNSHOWN
    NOTICE_UNSHOWN = ("the badge of its tab could not be set, its reason above, so « succession "
                      "engagée » was shown nowhere and his silence is no answer")
    return (lambda: badge_notice(tty), None, None)


def await_leave(what, tty, read, name, banner):
    """His guard of every succession, run by `what` (`takeover`, or the `close` of a predecessor's
    tab) before it ends the session `name` on `tty`: his schedule (await_succession), what he typed
    and has not sent (`read()`), and the answer to his last message (refuse_unanswered). Answers
    `(typed, last_look)`: whether text of his was seen in the box, and the check to run just
    before the kill, whatever was waited for since."""
    global NOTICE_NAME, SUCCESSION_VERB
    NOTICE_NAME, SUCCESSION_VERB = name, what
    notify, refresh, hold = banner
    # Both durations 0 turn his schedule off: what he typed alone is waited for.
    schedule = {} if SUCCESSION_QUIET or SUCCESSION_NOTICE else None
    typed = False
    while True:
        # After his « vas-y », the host answering it may draw no box: only text of his there waits.
        if schedule and schedule.get("go"):
            try:
                left = read()
            except Exception:
                left = None
            if not left:
                break
        # « succession retenue » shown while text of his waits, down at the wait's end.
        try:
            seen = await_unsent(what, tty, read, hold=hold)
        except BaseException:
            # A refusal ends the guard: the line goes now, no notice put back under it.
            clear_notice()
            raise
        release_held()
        typed = typed or seen
        if schedule is None or (schedule.get("went") and not seen):
            break
        # His box was busy until now: the three minutes run from here; text after the schedule
        # let it go (silence, or his « vas-y ») starts them again, a notice with them.
        if seen:
            schedule["busy"] = time.time()
            if schedule.get("went"):
                schedule.update(went=False, go=False, notice=None, shown=None, first=None)
                if OWN_WATCH is not None:
                    OWN_WATCH.pop("let_go", None)
                clear_notice()
        went = await_succession(tty, lambda: transcript_on(tty), read, notify, schedule,
                                refresh=refresh, clear=clear_notice)
        if went is not None:
            print(went)
            sys.stdout.flush()
            schedule["went"] = True
            if OWN_WATCH is not None:
                OWN_WATCH["let_go"] = schedule["ordered"] if schedule.get("go") else time.time()
    # A notice comes down before the kill (a refusal, at its exit).
    clear_notice()
    ordered = (schedule or {}).get("ordered")
    # His last message has its answer, or its tab is kept.
    scheduled = schedule is not None
    noticed = (schedule or {}).get("shown")
    refuse_unanswered(what, tty, ordered, scheduled, noticed)

    def last_look():
        try:
            left = read()
        except Exception:
            left = None
        # After his « vas-y », the host answering it may draw no box.
        if left or (left is None and not (schedule or {}).get("go")):
            refuse_unsent("%s: refused: just before the kill, the prompt on %s %s: %s" % (
                what, tty, "holds text the operator typed and has not sent" if left else
                "cannot be read", UNSENT_KEPT), left)
        refuse_unanswered(what, tty, ordered, scheduled, noticed)
    return typed, last_look


def succession_role(own, tty, expect):
    """Whether the session on `own` bears the role of the one it closes on `tty` (orchestrator,
    auditor, coordinator): its successor, whether or not a flight was recorded. A caller whose
    own name cannot be read is taken for it, and told: the guard is never skipped unsaid. A tty
    proved to run no host is a shell's, and a caller with no tty and no session id is a script:
    no successor."""
    role = title_role(live_name_on(tty) or stable_title(expect))
    if role not in (ORCH, AUDIT, COORD):
        return False
    if own:
        name = live_name_on(own)
        if name:
            return title_role(name) == role
        try:
            if not host_clis_on(own, strict=True):
                return False
        except Exception:
            pass
    elif not os.environ.get("CLAUDE_CODE_SESSION_ID"):
        return False
    print("close: this session's own name cannot be read, and %s runs a session of role %s: "
          "guarded as its succession" % (tty, role), file=sys.stderr)
    return True


# What the close in progress records once it is proved, set by cmd_close, or None.
CLOSE_PROVED = None


def close_tab(tty, expect):
    """The ordinary close of a tab or a window, proved on the process table and, where the
    terminal can name what it closed, on the terminal. CLOSE_PROVED
    runs once it is proved, while the chains still name what was closed."""
    term = terminal_for(tty)
    # Read before the close: once it is accepted, nothing else names the process to end.
    host = host_identity(tty)
    closed_id = term.close(tty, expect)
    KILL_SENT.add(tty)
    # The close is not what was asked for, it is what the process table shows. The line
    # below used to print the moment the request was acknowledged, over a session that
    # kept running for minutes and had to be ended by hand (§46).
    if host:
        if not end_host(host[0], host[1], tty, "close"):
            die("close: the request was accepted but %s is still running on %s, %s. The "
                "session was NOT closed." % (host[0], tty, end_failure(host[0], tty)))
        others = others_on(tty, host[0])
        survivor = others[0] if others else None
    else:
        survivor = wait_gone(tty)
    if survivor is not None:
        die("close: the request was accepted but %s is still running on %s after %ds. "
            "The session was NOT closed." % (survivor, tty, CLOSE_TIMEOUT))
    # A tty is not the session: it can be handed to another within a minute. The terminal
    # that can name what it closed proves that too.
    if closed_id and term.survives(closed_id):
        die("close: the request was accepted but %s is still there after the process on %s "
            "ended. The session was NOT closed." % (closed_id, tty))
    if CLOSE_PROVED is not None:
        CLOSE_PROVED()
    # Dropped once the process is proved gone, never before: a session that survived its
    # close is still the agent its chain names.
    if closed_id:
        chain_drop_tab(closed_id)


def close_host_tty(tty, strict=False):
    """`(home server, its panes, host tty)` of a close of `tty`. A tab that shows a home
    session runs no host of its own: the orchestrator runs in window 0 of the server behind
    it, and that pane is what a close's proof is about. With `strict`, a process table that
    cannot be read raises rather than reading as no home server."""
    socket = home_of_tab(tty, strict)
    listed = home_panes(socket) if socket else None
    host_tty = tty
    if listed and listed[0]:
        host_tty = next((t for index, t in listed[0] if index == "0"), tty)
    return socket, listed, host_tty


def role_host_tty(tty):
    """The tty a role's name is read on for `tty`: window 0's pane when `tty` is the tab of a home
    session, whose own process is only the tmux client; `tty` itself otherwise."""
    try:
        return close_host_tty(tty)[2]
    except Exception:
        return tty


def host_fate(host):
    """What became of a host read before a rotation's spawn, by its pid and its start time:
    "runs" while that same process runs, "ended" once it is gone (its pid free, or held by a
    process started at another time), "unknown" when the process table could not be read."""
    try:
        state = process_state(host[0])
    except Exception:
        return "unknown"
    if state == UNREADABLE:
        return "unknown"
    return "ended" if process_gone(host[0], host[1], state) else "runs"


def host_unknown(host):
    """The words for a host whose fate the process table could not tell: its kill is named
    only for the process started when it was read, which the reader checks first."""
    return ("whether its host (pid %s, started %s) still runs is not known (the process table "
            "could not be read): if pid %s still shows that start time, end it with kill %s"
            % (host[0], host[1], host[0], host[0]))


def host_reading(host_tty, host):
    """What became of the host a rotation's old session ran, `(gone, words, note)`: gone True,
    False, or None when it cannot be told, the words of the rotation's line, and a note on
    another host found on its tty, or "". A pid is named for a kill only when it is `host`,
    the old host read before the spawn by its pid and start time, and still that process: what
    else runs on its tty (a stranger given the tty, the replacement itself) is described and
    never named for a kill, and with no host read before the spawn none is named at all."""
    if not host:
        try:
            listed = host_clis_on(host_tty, strict=True)
        except Exception:
            return None, ("whether a host runs on %s is not known (the process table could not "
                          "be read)" % host_tty), ""
        if not listed:
            return True, "no host is listed on %s" % host_tty, ""
        return None, ("a host runs on %s, but the old one's pid was not read before the spawn, "
                      "so it cannot be told from another session's: no kill is named"
                      % host_tty), ""
    fate = host_fate(host)
    if fate == "unknown":
        return None, host_unknown(host), ""
    if fate == "runs":
        return False, ("its host (pid %s) still runs on %s, and no command of this tool ends it: "
                       "end it with kill %s" % (host[0], host_tty, host[0])), ""
    try:
        others = others_on(host_tty, host[0])
    except Exception:
        others = []
    note = ("another host runs on %s now, not the one read before the spawn, and no step here "
            "ends it" % host_tty if others else "")
    return True, "its host ended", note


def host_words(reading):
    """A `host_reading`'s words with its note, as the rotation's line carries them."""
    _, words, note = reading
    return "%s; %s" % (words, note) if note else words


def close_watch(host_tty, expect):
    """The succession in flight on `host_tty` and the orchestration whose hold a close of it
    watches, refused at once where that hold stands. A side of a succession in flight: under his
    hold its predecessor is kept, and the close of its successor takes back what it was handed.
    Read whatever title the line gives."""
    flying = read_succession("close", "closing", host_tty)
    if flying["side"] == "predecessor":
        watched_name = flying["flight"]["name"]
    elif flying["side"] is None:
        # No flight in the air names this tty: his hold is found by the orchestrator it runs.
        named = live_name_on(host_tty) or stable_title(expect)
        watched_name = named if named.startswith(ORCH_ROLE) else ""
    else:
        watched_name = ""
    watch_hold("close", watched_name)
    return flying, watched_name


def cmd_close(args):
    global CLOSE_PROVED
    if args.bench or args.socket:
        close_bench(args)
        return
    if not args.tty:
        die("close: --tty is required")
    # A title given empty, an unset variable's, would match every tab and close whatever
    # holds the tty now.
    if args.expect is not None and not args.expect.strip():
        die("close: refused: --expect-title is empty: give the title `list` printed for %s"
            % args.tty)
    args.expect = args.expect or ""
    # An argument set built by hand (the suite's) may carry no such option: no order.
    discarding = getattr(args, "discard_typed", None)
    if discarding is not None and not discarding.strip():
        die("close: refused: --discard-typed is empty: give the operator's order to close past his "
            "unsent text, his words as he said them")
    if DRY_RUN:
        print("close=%s expect_title=%s" % (args.tty, args.expect))
        return

    # His hold answers before any other refusal: read first on the tty as given, then on the host's.
    close_watch(args.tty, args.expect)
    # The host's own tty, the pane of window 0 of a home server, names the tab that shows it:
    # the close is the home tab's, server and agents handled as for the tab's own tty.
    tabless, listed = tabless_home(args.tty)
    if tabless:
        socket, host_tty = tabless, args.tty
    else:
        args.tty = pane_tab_tty(args.tty)
        socket, listed, host_tty = close_host_tty(args.tty)
    agents_tab = not socket and refuse_agents_tab(args.tty, args.end_agents)
    flying, watched_name = close_watch(host_tty, args.expect)
    own = self_tty() or ""
    # A successor closing its predecessor's tab, named by their flight or by their shared role:
    # his guard of a succession, and what he types in its own tab ends it too. A cancel closes
    # its own successor: no succession.
    succeeding = (os.path.basename(own) != os.path.basename(host_tty)
                  and flying["side"] != "successor"
                  and ((bool(own) and flying["side"] == "predecessor"
                        and os.path.basename(flying["flight"]["to"]) == os.path.basename(own))
                       or succession_role(own, host_tty, args.expect)))
    if succeeding:
        if discarding is not None:
            die("close: refused: --discard-typed does not apply to a succession's close, which "
                "waits for his text and his schedule; nothing was closed")
        watch_own_tab("close")
    cancelled = flying["side"] == "successor" and bool(flying["hold"] or flying["flight"].get("cancelled"))
    if not tabless and (socket or terminal_for(args.tty) is ITERM):
        take_predecessors_place(args.tty, "close", host_tty)
        # Once the tab is gone nothing says where it was.
        read_order()
    # Read BEFORE the close: what the proof below is a proof ABOUT.
    was_running = host_cli_on(host_tty)
    # Whose cost the proved close writes, for the same reason.
    spent = spender(was_running, args.expect)
    # And the same for the checkout the session works in: once it is gone nothing says where.
    # A rotation keeps it without marking it: its replacement works there, and the sweep ends it as any.
    checkout = None
    marking = bool(args.keep_checkout) and not getattr(args, "rotating", False)
    # A cancelled successor's checkout may be its predecessor's own: neither deleted nor marked.
    if not cancelled and (not args.keep_checkout or marking):
        cwd = host_cli_cwd(host_tty)
        checkout = checkout_of(cwd) if cwd else None
    # And the host pids the hooks module's store records on it: the close's proof reads the
    # tty, and these are named afterwards when the process table still lists them.
    recorded = recorded_pids({host_tty, args.tty})
    # What the operator typed in its prompt and has not sent is never destroyed: the close
    # waits for it to be sent or cleared, and past its bound refuses, the tab kept.
    lines_of = ((lambda: captured(HOME_SESSION + ":0", socket)) if socket
                else (lambda: terminal_for(host_tty).prompt_lines(host_tty)))
    # Read strictly: a process table that cannot be read is no proof that no host is there.
    try:
        guarded = bool(host_clis_on(host_tty, strict=True))
    except Exception:
        guarded = True
    # A window found in another home is closed by its name, as a rotation closes a window.
    if not args.expect and found_by_name(args.tty) and not home_window_home(args.tty)[1]:
        name = terminal_for(args.tty).window_of(args.tty, "close").name
        if stable_title(name):
            die(title_required("close", args.tty, name, "closed"))
    # A window's own refusals (window 0, its name, another session's window) come before the
    # wait: a close they refuse waits for nothing, and reads no stranger's prompt.
    if guarded and not socket and isinstance(terminal_for(host_tty), TmuxTerminal):
        terminal_for(host_tty).close_refusals("close", args.tty, args.expect)
    last_look = None
    if guarded and succeeding:
        # His banner: the status line of its home server or window, else the badge of its tab.
        term = None if socket else terminal_for(host_tty)
        if socket:
            banner = window_banner(HOME_SESSION + ":0", socket)
        elif isinstance(term, TmuxTerminal):
            banner = window_banner(term.window_of(host_tty, "close").window,
                                   getattr(term, "server", ""))
        else:
            banner = badge_banner(args.tty)
        typed, last_look = await_leave("close", host_tty, watched(lines_of),
                                       live_name_on(host_tty) or stable_title(args.expect), banner)
    elif guarded and discarding is not None and discard_typed(
            "close", args.tty, watched(lines_of), discarding):
        typed = False
    else:
        typed = guarded and await_unsent("close", args.tty, watched(lines_of))
    if succeeding and own:
        await_own_box("close", own, lambda: terminal_for(own).prompt_lines(own))
    check_hold()
    # An orchestrator's conversation is read before the kill and printed after the contract
    # line, and any session's where the operator typed during the close: what he sent is in it.
    tail = conversation_of(host_tty) if args.expect.startswith(ORCH_ROLE) or typed else ""
    if typed:
        print("close: the operator sent or cleared what he typed in the prompt on %s: show him "
              "what the conversation section below leaves pending" % args.tty, file=sys.stderr)

    note = close_note(host_tty, was_running)
    if last_look is not None:
        last_look()
    if socket:
        # Closing the tab alone would end the client and leave the server running unseen, its
        # orchestrator and agents with it. The server is ended, every window it holds, and
        # proved gone; then the tab, if it outlived its client. It prints the close's
        # contract line itself.
        close_home_tab(args.tty, socket, args.expect, listed, args.end_agents, bool(tabless))
        succession_closed(flying, cancelled)
        if note:
            print(note, file=sys.stderr)
    else:
        if args.end_agents and not agents_tab:
            print("close: %s is no home tab: --end-agents was ignored" % args.tty,
                  file=sys.stderr)
        CLOSE_PROVED = lambda: succession_closed(flying, cancelled)
        close_tab(args.tty, args.expect)
        CLOSE_DONE.add(args.tty)
        if note:
            print(note, file=sys.stderr)
        # This line is the contract every skill, command and brief parses (a succession's own
        # line may come before it); the reading
        # that qualifies it goes to stderr rather than changing it.
        print("closed 1 session on %s" % args.tty)
        sys.stdout.flush()
    if tail:
        print(tail)
    name_lingering(recorded)
    if spent:
        write_cost(spent)
    # The session's purpose is over and its process is proved gone: its checkout goes with
    # it, unless it holds work (`workspace.sh delete` refuses that, and says why), or is an
    # agent's clone, which a resume within the hour needs (`keeps_clone`).
    if checkout:
        if marking:
            mark_kept(checkout)
        elif keeps_clone(checkout, args.expect):
            print("close: left checkout %s: a resume finds it within the hour, then the sweep ends it"
                  % checkout, file=sys.stderr)
        elif os.environ.get("ORCHESTRATOR_LEAVE_PIN") and os.path.isfile(os.path.join(checkout, ".git")):
            # The module's close: a review's verdicts and records name this pin after its session
            # is gone. The sweep ends it when its pull request ends or its head moves.
            print("close: left pin %s: the round's records still name it, then the sweep ends it"
                  % checkout, file=sys.stderr)
        else:
            delete_checkout(checkout)


def cmd_move(args):
    if not args.tty:
        die("move: --tty is required")
    if not args.left_of and not args.right_of and not args.leftmost:
        die("move: --left-of, --right-of or --leftmost is required")
    if args.leftmost and (args.left_of or args.right_of):
        die("move: --leftmost is exclusive with --left-of and --right-of")
    if args.left_of and args.right_of:
        die("move: --left-of and --right-of are mutually exclusive")
    own = self_tty() or ""
    # No anchor to resolve for --leftmost: the target is a place in the tab's own window,
    # never a neighbour tab, so "leftmost" stands in as the printed field's sentinel below.
    anchor = "leftmost" if args.leftmost else (args.right_of or args.left_of)
    if anchor == "self":
        anchor = own
    if not args.leftmost and anchor == args.tty:
        die("move: --tty and its anchor are the same session")
    def guard(is_ours, launched):
        """A session the caller did not launch is not its to place. An orchestrator that
        had never measured its own tty read the listing, took the last tab for its own and
        moved a stranger's session out from between itself and its agents; the script
        obeyed, because `move` moved anything it was told to (§38).

        An auditor's tab, and the coordinator's, are read first, by their NAME: each is in
        no chain, so each is nobody's to place but its own session's, whatever a stale chain
        entry on its tty says (§52). An auditor the caller itself launched is the exception:
        the launch recorded it, and the caller that placed it is the one that repairs it."""
        # The coordinator and an auditor run in window 0 of a home session: their tab runs only
        # its client, and their name is read on that window's pane.
        host = role_host_tty(args.tty) if args.tty != own else ""
        coord = (coord_name_on(host) or registered_coord_on(host)) if host else None
        if coord:
            if not args.force:
                die("move: refused: %s is the coordinator's tab ('%s'), not this session's "
                    "to place (pass --force to move it anyway)" % (args.tty, coord))
            print("move: forced: %s is the coordinator's tab ('%s')" % (args.tty, coord),
                  file=sys.stderr)
            return
        audit = audit_name_on(host) if host else None
        if audit:
            if launched():
                # The auditor's own launcher placed it, and a place that comes out wrong is
                # repaired by that launcher's move (§52): the refusal is for a stranger's.
                return
            if not args.force:
                die("move: refused: %s is an auditor's tab ('%s'), not this session's to "
                    "place (pass --force to move it anyway)" % (args.tty, audit))
            print("move: forced: %s is an auditor's tab ('%s')" % (args.tty, audit),
                  file=sys.stderr)
            return
        if is_ours:
            return
        # Warned, not refused: the move still happens, and the warning (stderr and close.log)
        # is what an orchestrator finds afterwards when it looks for a tab moved out of place.
        close_log("move", "warning: %s is not in this session's chain: moved anyway" % args.tty)

    if DRY_RUN:
        # No app, so no session id and no tab id: the dry run reads the chain the way the
        # rest of the dry run does, on ORCHESTRATOR_SELF_ID and the tty.
        guard(args.tty == own
              or args.tty in [e["tty"] for e in chain_owned(chain_read(own), SELF_ID)],
              lambda: auditor_placed_by(args.tty, None, SELF_ID))
        print("move=%s %s=%s" % (args.tty, "right_of" if args.right_of else "left_of", anchor))
        return

    # Only a place among the app's tabs is the home tab's: the first of its window, or beside a
    # tab that is no pane of this server. A place among the session's own windows is window 0's,
    # and its guard below refuses it.
    shown = own_home_tab("move", own) if args.tty == own and (
        args.leftmost or terminal_for(anchor) is ITERM) else ""
    if shown:
        # The caller's own window 0 is shown by the tab of its home server: its own place, the
        # coordinator's leftmost one among them, is that tab's.
        idx = ITERM.move(shown, anchor, bool(args.right_of), args.leftmost)
        print("moved %s to position %s" % (shown, idx))
        return
    # The guard rules BEFORE anything moves: a refusal must find the layout as it was.
    term = terminal_for(args.tty)
    owned = term.owns(args.tty, own)
    if owned is None:
        die("move: no session found on %s" % args.tty)
    guard(owned, lambda: auditor_placed_by(args.tty, term.identity(args.tty)[0],
                                           launcher_identity(term, own)))
    idx = term.move(args.tty, anchor, bool(args.right_of), args.leftmost)
    print("moved %s to position %s" % (args.tty, idx))


def rotated_session(tty):
    """The session id of the host on `tty`, from the host's own registry of its pid, or
    empty."""
    pid = host_cli_on(tty)
    record = host_registry(pid) if pid and str(pid).isdigit() else None
    sid = record.get("sessionId") if record else ""
    return sid if isinstance(sid, str) else ""


def rotated_pair(tty):
    """The live model, effort and transcript of the host on `tty`; PairUnreadable says why not."""
    sid = rotated_session(tty)
    if not sid:
        raise PairUnreadable("the host's registry names no session for the host on %s" % tty)
    return read_pair(sid)


def cmd_pair(_words):
    """The calling session's model and effort now, read on its transcript (read_pair):
    `model=<m> effort=<e>`, or exit 1 with the reason. Read-only: an orchestrator answers a
    pause with it, rather than declaring either."""
    try:
        model, effort = caller_pair(os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    except PairUnreadable as exc:
        die("pair: %s" % exc)
    print("model=%s effort=%s" % (model, effort))


ROW_COST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "row-cost.ts")
# The close's own bound in the module is a minute: the measure of a session's cost stays under it.
ROW_COST_TIMEOUT = 30


def spender(pid, title):
    """`(session id, name, brief)` of the host `pid`, or None when it registered no session or
    carries no name. The name is the host's, else `title`; the brief the one it was launched on
    (ORCHESTRATOR_BRIEF), "" when it exports none, a resumed worker's."""
    record = host_registry(pid) or {}
    sid = record.get("sessionId")
    if not isinstance(sid, str) or not sid:
        return None
    brief = next((v.partition("=")[2] for v in host_environment(pid) or []
                  if v.startswith("ORCHESTRATOR_BRIEF=")), "")
    name = record.get("name") or title
    return (sid, str(name), brief) if name else None


def write_cost(spent):
    """The closed session's cost written on its row (row-cost.ts). The session is closed: what
    cannot be written is said, and the close stands."""
    try:
        done = subprocess.run([adapter_node(), "--experimental-strip-types", "--no-warnings",
                               ROW_COST] + list(spent),
                              capture_output=True, text=True, timeout=ROW_COST_TIMEOUT)
        sys.stderr.write(done.stderr)
        if done.returncode != 0:
            print("close: warning: the cost of %s (session %s) is not written: %s exited %d"
                  % (spent[1], spent[0], os.path.basename(ROW_COST), done.returncode),
                  file=sys.stderr)
    except (OSError, subprocess.SubprocessError) as exc:
        print("close: warning: the cost of %s (session %s) is not written: %s"
              % (spent[1], spent[0], exc), file=sys.stderr)


def title_required(what, tty, name, left):
    """The refusal of a window of a home session named by its tty alone, which another agent may
    hold by the time the command runs: its name, fixed at its making, tells it from a stranger."""
    return ("%s: refused: --expect-title is required for a window of a home session: give the name "
            "`list` printed for %s (the window is named '%s'); nothing was %s" % (what, tty, name, left))


def no_session(what, tty):
    """The refusal of a tty with no session behind it. A rotation's names the way out: its old
    worker is gone, and the fresh one is spawned by brief.sh rotation, not by the rotation."""
    said = "%s: no session found on %s" % (what, tty)
    if what == "rotate":
        said += "; the session is gone: spawn a fresh worker with brief.sh rotation and spawn --brief"
    return said


def close_refusals(what, tty, expect):
    """Everything a close of the session on `tty` refuses before it kills, read and never
    changed, dying with the refusal in `what`'s name. A rotation spawns its replacement
    first and closes the old session after: asked here before the spawn, a refusal leaves no
    replacement running beside the session it was meant to replace. What only the close can
    learn (a host that outlives its window) cannot be asked here. A dry run has no app and
    no home server to ask: only a window of a home session, which tmux answers, is read.
    Returns `(terminal, title, window)`: the terminal the session was found on, None for a home
    tab; the title read (a window's name), or None when none was; a window's tmux id, or "".
    A process table that cannot be read says nothing of whether the tab shows a home server:
    the refusals of a home tab would then be skipped, so it refuses."""
    try:
        socket = home_of_tab(tty, strict=True)
    except Exception as exc:
        die("%s: refused: whether %s shows a home server cannot be read (%s): nothing was "
            "spawned" % (what, tty, str(exc) or type(exc).__name__))
    if socket:
        name = None
        if not DRY_RUN:
            name = refuse_home_title(what, tty, expect)
            # Read with no expected words too: a rotation guards the steps it prints on it.
            if name is None:
                name = session_title(tty, what)
                if name is None:
                    die(no_session(what, tty))
            refuse_home_agents(what, socket, (window0_session(what, socket) or ([], ""))[0], tty)
        return None, name, ""
    term = terminal_for(tty)
    if isinstance(term, TmuxTerminal):
        pane = term.close_refusals(what, tty, expect)
        return term, pane.name, pane.window
    if DRY_RUN:
        return term, None, ""
    name = session_title(tty, what)
    if name is None:
        die(no_session(what, tty))
    refuse_title(what, tty, name, expect)
    return term, name, ""


def cmd_rotate(args):
    if not args.old_tty:
        die("rotate: --old-tty is required")
    # A rotation replaces an agent with a titled agent; none of these are that. A successor
    # is spawned with `spawn --successor`, not smuggled through the replacement a rotation
    # makes, and neither is an auditor or the coordinator's own successor. Each is read as the
    # spawn reads it, by what it sets and not by its spelling: the spawn takes a flag's prefix
    # for the flag, and a refusal by exact words let --no-ver through as --no-verify.
    asked = args.spawn
    for flag, taken in (("--successor", asked.successor), ("--auditor", asked.auditor),
                        ("--coordinator-successor", asked.coordinator_successor),
                        ("--wake", asked.wake), ("--open", asked.open_),
                        ("--title-free", asked.title_free),
                        ("--no-remote-control", not asked.remote_control)):
        if taken:
            die("rotate: refused: %s is not a rotation's (a rotation replaces a worker with "
                "a titled worker; a successor is spawned with spawn --successor)" % flag)
    # The verification is the rotation's whole guarantee: without it the old agent is closed
    # on a replacement nobody saw start, and a replacement that never started leaves none.
    if not asked.verify:
        die("rotate: refused: --no-verify is not a rotation's (the old worker is closed only "
            "once its replacement is verified running)")
    # Nor is the tab it closes the coordinator's or an auditor's: neither is an agent of the
    # caller's, and a rotation that closed one would end an audit nobody ended, or drop the
    # machine's coordinator, without anyone having asked for either (§52). Read before the
    # spawn, so a refusal leaves no replacement behind.
    # Read on window 0's pane for the tab of a home session, where the role runs.
    host = role_host_tty(args.old_tty)
    coord = coord_name_on(host) or registered_coord_on(host)
    if coord:
        if not args.force:
            die("rotate: refused: %s is the coordinator's tab ('%s'): the coordinator is "
                "not a worker and is not rotated (pass --force to rotate it anyway)"
                % (args.old_tty, coord))
        print("rotate: forced: %s is the coordinator's tab ('%s')" % (args.old_tty, coord),
              file=sys.stderr)
    audit = audit_name_on(host)
    if audit:
        if not args.force:
            die("rotate: refused: %s is an auditor's tab ('%s'): an auditor is not a worker "
                "and is not rotated (pass --force to rotate it anyway)" % (args.old_tty, audit))
        print("rotate: forced: %s is an auditor's tab ('%s')" % (args.old_tty, audit),
              file=sys.stderr)
    # The tab that shows the caller's own home server: the replacement is made as a window of
    # that server, and the close of the tab ends the server, the replacement and the caller with
    # it. Read before the spawn, so nothing is made.
    refuse_own_home("rotate", args.old_tty)
    # The close below refuses window 0 of a home session, a window of another session, a title
    # that does not match, a session that does not exist, but only after the replacement has
    # spawned, which would leave that replacement running with nothing to close the old
    # session: every refusal the close can give is read here, before the spawn.
    found_on, title, window = close_refusals("rotate", args.old_tty, args.expect)
    # A tty is not the agent: the one a brief printed may be another agent's by the time the
    # rotation runs. A tmux window's name is fixed at its making, so it tells the agent from
    # a stranger and is required, unless its name is glyphs alone, which guards nothing; an
    # iTerm tab's title is rewritten by a working host, so a tab goes without and is said.
    if not args.expect:
        if window and stable_title(title or ""):
            die(title_required("rotate", args.old_tty, title or "", "spawned"))
        if not DRY_RUN:
            print("rotate: warning: no --expect-title: the session on %s is told from "
                  "another's by its id alone" % args.old_tty, file=sys.stderr)
    # And who the old session is, read before the spawn too: after it, the tty may hold another.
    old = old_session(args.old_tty, found_on, title, window, args.expect)
    # The tools the old agent's launch kept or dropped beyond its role's default set follow it to
    # the replacement, read on its host's launch line; a --keep-tool or --drop-tool given to the
    # rotation wins over what is carried.
    if old["host"]:
        keep, drop = carried_tools(host_argv(old["host"][0]), asked.title or old["title"])
        given = set(asked.keep_tool or []) | set(asked.drop_tool or [])
        keep = [n for n in keep if n not in given]
        drop = [n for n in drop if n not in given]
        asked.keep_tool = list(asked.keep_tool or []) + keep
        asked.drop_tool = list(asked.drop_tool or []) + drop
        if keep or drop:
            print("rotate: tools carried from the old launch: kept %s; dropped %s"
                  % (", ".join(keep) or "none", ", ".join(drop) or "none"), file=sys.stderr)
    # A rotation is a succession: given no pair, the replacement runs on the ROTATED agent's
    # live model and effort, read on that agent's transcript — not on its tier's, which its
    # orchestrator may have escalated since. A tier, or a model with its effort, is the
    # orchestrator naming the pair, and the spawn types it as named.
    pair_from = ""
    if not (asked.tier or asked.model or asked.effort or asked.inherit):
        try:
            model, effort, path = rotated_pair(args.old_tty)
        except PairUnreadable as exc:
            die("rotate: refused: the worker on %s runs on a model and an effort that cannot be "
                "read (%s); pass --tier, or --model with --effort" % (args.old_tty, exc))
        asked.model, asked.effort = model, effort
        pair_from = "transcript %s" % path
    # The spawn verifies the replacement is RUNNING before anything is closed: a rotation
    # that killed the old agent on a spawn that never started would leave zero agents,
    # which is the one outcome this order exists to prevent.
    # The interrupts are raised from before the replacement is made, and the spawn fills
    # `spawned` as the terminal makes it: from its creation on, the replacement is closed only by
    # the spawn's own refusal, never once the spawn has returned, and whatever fails, an error,
    # a death of the spawn or an interrupt, ends on one line that names it.
    # Whatever ends the span, stdout is settled last: the spawn printed its tty on it, and a
    # reader gone would make the interpreter's own flush at exit fail and change the exit code.
    made, after, spawned = None, None, {}
    with interrupts_raised():
        try:
            try:
                try:
                    made = cmd_spawn(asked, pair_from, args.old_tty, made=spawned)
                except AfterSpawn as exc:
                    made, after = {"tty": exc.tty}, exc
                except (Exception, SystemExit) as exc:
                    # Before the creation began nothing was made: the spawn's refusal stands.
                    if not spawned.get("creating") or (isinstance(exc, SystemExit)
                                                       and not exc.code):
                        raise
                    spawn_failed(spawned, old, exc)
                finish_rotation(made, old, after)
            except (KeyboardInterrupt, Interrupted) as exc:
                hold_signals()
                name = "SIGINT" if isinstance(exc, KeyboardInterrupt) else str(exc)
                if made is None:
                    spawn_interrupted(spawned, old, name)
                refuse_recycled(made, old, after)
                late_refusal(made, old, False, "interrupted by %s" % name, interrupted=True)
        finally:
            settle_stdout()


class SpawnFailed(Exception):
    """A rotation's spawn that failed once its replacement may exist, with the reason in the
    spawn's words: the line is the rotation's to write, naming both sessions."""

    def __init__(self, why):
        super().__init__(why)
        self.why = why


class AfterSpawn(Exception):
    """A rotation's spawn that failed once its replacement was verified running: the line is the
    rotation's to write, with what is left of the old session."""

    def __init__(self, tty, runs, why):
        super().__init__(why)
        self.tty, self.runs, self.why = tty, runs, why


class Interrupted(BaseException):
    """SIGTERM or SIGHUP, raised where it lands once a rotation's replacement runs, so that the
    rotation still writes its line. A BaseException, as KeyboardInterrupt is: no `except
    Exception` of a close takes it for a failure of its own."""


@contextlib.contextmanager
def interrupts_raised():
    """SIGTERM and SIGHUP raised as `Interrupted` for the span of a rotation's spawn and close,
    SIGINT left to raise its KeyboardInterrupt; the handlers found are put back after, whatever
    ends the span. A signal the caller ignores (a hangup under nohup) stays ignored. Only the
    main thread can set them: elsewhere nothing is changed."""
    saved = {}
    def raise_it(signum, frame):
        raise Interrupted(signal.Signals(signum).name)
    try:
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            saved[sig] = signal.getsignal(sig)
        for sig in (signal.SIGTERM, signal.SIGHUP):
            if saved[sig] != signal.SIG_IGN:
                signal.signal(sig, raise_it)
    except ValueError:
        pass
    try:
        yield
    finally:
        put_back(saved)


@contextlib.contextmanager
def interrupts_deferred(active):
    """SIGINT, SIGTERM and SIGHUP held back while a rotation's replacement is being made, then
    raised through the handlers found once it is made and its tty known. A span that ends on a
    death drops what it held, the death being what is said. Nothing is held when not `active`,
    nor outside the main thread. The terminal's children run apart from the launcher's process
    group for the span (CHILDREN_APART), so that a signal sent to that group is held here and
    does not kill them halfway."""
    global CHILDREN_APART
    saved, pending = {}, []
    if active:
        try:
            for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                saved[sig] = signal.getsignal(sig)
                signal.signal(sig, lambda signum, frame: pending.append(signum))
        except ValueError:
            pass
    apart = CHILDREN_APART
    CHILDREN_APART = apart or bool(active)
    try:
        yield
    finally:
        CHILDREN_APART = apart
        put_back(saved)
    if pending:
        signal.raise_signal(pending[0])


def put_back(saved):
    """The signal handlers in `saved`, put back; one that cannot be set is left."""
    for sig, handler in saved.items():
        try:
            signal.signal(sig, handler)
        except (ValueError, TypeError):
            pass


def hold_signals():
    """Ignore the interrupts while a rotation's line is read and written: an interrupt then
    would leave it half-written. `interrupts_raised` puts the handlers back."""
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        try:
            signal.signal(sig, signal.SIG_IGN)
        except ValueError:
            pass


def mute_stdout():
    """Point stdout at the null device once a write to it failed on a reader gone: the
    interpreter flushes stdout again at exit, and that flush would fail too, print its own
    complaint and change the exit status."""
    try:
        null = os.open(os.devnull, os.O_WRONLY)
        os.dup2(null, sys.stdout.fileno())
        os.close(null)
    except (OSError, ValueError, AttributeError):
        pass


def settle_stdout():
    """Flush stdout, and mute it when its reader is gone (`mute_stdout`): what it holds then
    goes to the null device at exit instead of failing a second time."""
    try:
        sys.stdout.flush()
    except (OSError, ValueError, AttributeError):
        mute_stdout()


def refuse_own_home(what, tty):
    """Refuse the rotation of the tab that shows the caller's own home server: the replacement
    is made as a window of that server, and a close of the tab ends the server, every window
    of it with the replacement, and the caller in window 0. A caller in no tmux pane has no
    server of its own; for one that has, a tab whose processes cannot be read is refused too,
    for it may be that server's."""
    own = os.path.basename(os.environ.get("TMUX", "").split(",")[0]) if tmux_owner() else ""
    if not own:
        return
    try:
        socket = home_of_tab(tty, strict=True)
    except Exception as exc:
        die("%s: refused: whether %s shows this session's own home server %s cannot be read "
            "(%s): nothing was spawned" % (what, tty, own, str(exc) or type(exc).__name__))
    if socket == own:
        die("%s: refused: %s is the tab that shows this session's own home server %s, where the "
            "replacement would be made as a window: the close of that tab ends the server, the "
            "replacement and this session with it" % (what, tty, socket))


class Unread(Exception):
    """A reading of a rotation's old session that could not be made, with the reason."""


def quietly(read):
    """`read()`, its stderr kept back while it runs: a death of its own becomes `Unread` with
    its words, for the rotation's one line to carry; what a read that succeeded said is passed
    on. Interrupts go through."""
    held = io.StringIO()
    try:
        with contextlib.redirect_stderr(held):
            value = read()
    except (Exception, SystemExit) as exc:
        said = [l for l in held.getvalue().splitlines() if l.strip()]
        why = said[-1] if isinstance(exc, SystemExit) and said else (str(exc) or
                                                                   type(exc).__name__)
        for prefix in ("ERROR: ", "rotate: "):
            if why.startswith(prefix):
                why = why[len(prefix):]
        raise Unread(why.rstrip(". "))
    sys.stderr.write(held.getvalue())
    return value


def session_id_on(tty, what):
    """The app's id of the session on `tty`, "" when it has none there; no rung serving it
    ends the command. Read by the API rung alone: the AppleScript rung names no session."""
    return served_by(what, {"api": lambda: ITERM.identity(tty)[0]})


def tab_id_on(tty, what):
    """The app's id of the tab on `tty`, which a chain entry is keyed on; no rung serving it
    ends the command."""
    return served_by(what, {"api": lambda: ITERM.identity(tty)[1]})


def ended_since(old):
    """Whether the old session's host is proved ended, read after the spawn: the process read
    before it, by pid and start time, is gone, and no host is listed on its tty. Anything that
    cannot be read is no proof."""
    if not old["host"] or host_fate(old["host"]) != "ended":
        return False
    try:
        return not host_clis_on(old["host_tty"], strict=True)
    except Exception:
        return False


def old_session(tty, found_on, title, window, expect):
    """Who a rotation's old session is, read before the spawn: after it, its tty may have been
    handed to another session, and a reading of « what is on the tty » then would take that one
    for it. A window of a home session by its tmux id; a tab, a home tab included, by the app's
    id of its session or, when the app gives none, by its title, on which its close is then
    guarded. Its host's tty and its host by pid and start time, for the same reason. A reading
    that fails refuses the rotation, nothing spawned, and so does a tab with neither an id nor a
    title that holds a word character: no close of it could be guarded once the replacement
    runs."""
    old = {"tty": tty, "host_tty": tty, "host": None, "closing": False, "term": found_on,
           "window": window, "session": "", "tab": "", "why": "", "expect": expect,
           "title": stable_title(expect or title or "")}
    if DRY_RUN:
        return old
    try:
        _, _, old["host_tty"] = close_host_tty(tty, strict=True)
        old["host"] = host_identity(old["host_tty"])
    except Exception as exc:
        die("rotate: refused: the old session on %s cannot be read before the spawn (%s): "
            "nothing was spawned" % (tty, str(exc) or type(exc).__name__))
    if window:
        return old
    try:
        sid = quietly(lambda: session_id_on(tty, "rotate"))
    except Unread as exc:
        sid, old["why"] = None, str(exc)
    if sid == "":
        die(no_session("rotate", tty))
    if sid:
        old["session"] = sid
        try:
            old["tab"] = quietly(lambda: tab_id_on(tty, "rotate")) or ""
        except Unread:
            pass
        return old
    old["why"] = old["why"] or "the app gave no id for it"
    if not re.search(r"\w", old["title"]):
        try:
            name = quietly(lambda: session_title(tty, "rotate"))
        except Unread as exc:
            die("rotate: refused: the session on %s can be told from another neither by its id "
                "(%s) nor by its title (%s): nothing was spawned" % (tty, old["why"], exc))
        if name is None:
            die(no_session("rotate", tty))
        old["title"] = stable_title(name)
        if not re.search(r"\w", old["title"]):
            die("rotate: refused: the session on %s can be told from another neither by its id "
                "(%s) nor by its title ('%s'), which holds no word a close could be guarded on: "
                "nothing was spawned" % (tty, old["why"], name))
    return old


def presence(old):
    """What is on the old session's tty now: `(state, words)`. « same », the window or session
    read before the spawn, named in the words; « gone », nothing there; « other », another
    session, named; « untold », a session whose identity was never read (the words are its
    title); « unread », with the reason."""
    tty = old["tty"]

    def read():
        if old["window"]:
            term = old["term"]
            pane = next((p for p in term.panes(every=True) if p.tty == tty), None)
            if pane is None:
                return "gone", ""
            if pane.window == old["window"]:
                old["named"] = stable_title(pane.name)
                return "same", "window %s" % pane.window
            return "other", "window %s, named '%s'" % (pane.window, pane.name)
        if old["session"]:
            sid = session_id_on(tty, "rotate")
            if sid is None:
                return "unread", "the app gave no id for the session on it"
            if not sid:
                return "gone", ""
            if sid == old["session"]:
                return "same", "session %s" % sid
            return "other", "session %s" % sid
        name = session_title(tty, "rotate")
        return ("gone", "") if name is None else ("untold", name)
    try:
        return quietly(read)
    except Unread as exc:
        return "unread", str(exc)


def old_identity(old):
    """The old session's identity as it was read before the spawn, in the line's words."""
    return "window %s" % old["window"] if old["window"] else "session %s" % old["session"]


def spawn_interrupted(spawned, old, name):
    """A rotation interrupted by `name` inside its spawn. Before the replacement was made,
    nothing was. Once it was, it is kept, verified or not, and the line names both."""
    tty = spawned.get("tty")
    if not tty:
        hold_signals()
        die("rotate: the rotation was interrupted by %s before its replacement was made: nothing "
            "was spawned, and the old session on %s was left as it was" % (name, old["tty"]))
    if spawned.get("refusing"):
        refused_interrupted(spawned, old, name)
    refuse_recycled(spawned, old, None)
    late_refusal(spawned, old, False, "", lead=(
        "the rotation was interrupted by %s during the spawn, once its replacement was made on "
        "%s, so the old session on %s was not closed" % (name, tty, old["tty"])), kept=(
        "the replacement runs on %s, verified, and is kept, its chain entry may be missing"
        if spawned.get("verified") else "the replacement made on %s is kept, though whether it "
        "started was not verified, and its chain entry may be missing") % tty,
        unverified=not spawned.get("verified"))


def spawn_failed(spawned, old, exc):
    """A rotation whose spawn failed by `exc` once its replacement may exist: an error or a death
    inside the creation (a timeout, a client killed, the app's connection lost), the spawn's own
    refusal of what it made, or anything after. A replacement the spawn refused and closed leaves
    the old session the one agent, untouched, and so does a creation that made nothing or whose
    window was killed. Otherwise the replacement is kept, named by its tty or, before one was
    known, by the id or the name it was made with. The old session's step is given only with
    the replacement's tty, to take once the replacement is seen running: that start was never
    verified."""
    hold_signals()
    if isinstance(exc, BrokenPipeError):
        mute_stdout()
    tty = spawned.get("tty") or ""
    why = (exc.why if isinstance(exc, SpawnFailed) else "the spawn's error above"
           if isinstance(exc, SystemExit) else str(exc) or type(exc).__name__)
    for prefix in ("spawn: ", "refused: "):
        if why.startswith(prefix):
            why = why[len(prefix):]
    refused = bool(spawned.get("refusing"))
    if refused and spawned.get("refused_closed"):
        die(then_shown("rotate: the spawn refused the replacement it made%s (%s) and closed it; "
                       "the old session on %s was not touched, and nothing is left to close"
                       % (" on %s" % tty if tty else "", why, old["tty"]), spawned))
    if tty:
        refuse_recycled(spawned, old, None)
        lead = ("the spawn refused the replacement it made on %s (%s) and could not close it"
                % (tty, why) if refused else
                "the spawn failed once its replacement was made on %s (%s)" % (tty, why))
        kept = ("the replacement made on %s is kept, though %s, and its chain entry may be "
                "missing" % (tty, "it was refused" if refused else
                             "whether it started was not verified"))
        late_refusal(spawned, old, False, "", lead="%s, so the old session on %s was not closed"
                     % (lead, old["tty"]), kept=kept, unverified=True)
    # No tty: the replacement, if any, carries the old session's title, and a step taken on what
    # list shows under it could end the only agent. Nothing that ends the old session is given.
    if spawned.get("unmade"):
        die("rotate: the spawn failed before its replacement was made (%s): nothing was made, and "
            "the old session on %s was left as it was" % (why, old["tty"]))
    window, tab = spawned.get("window") or "", spawned.get("tab_id") or ""
    if window and spawned.get("window_killed"):
        die("rotate: the spawn failed once tmux made the window %s for its replacement (%s), and "
            "that window was killed: nothing of the replacement is left, and the old session on "
            "%s was left as it was" % (window, why, old["tty"]))
    name = shlex.quote(spawned.get("creating") or "")
    made_one = "the window %s" % window if window else "the tab %s" % tab if tab else ""
    kept = ("%s it made, named %s, may still run, which list shows" % (made_one, name) if made_one
            else "a window may exist, named %s, which list shows" % name)
    die("rotate: the spawn failed while its replacement was being made (%s), so the old session "
        "on %s was not closed; %s; the old session is left as it was, and no step here ends it "
        "while no replacement's tty is known" % (why, old["tty"], kept))


def refused_interrupted(made, old, name):
    """A rotation interrupted by `name` while its spawn closed the session it had just made and
    refused (it never started, or came up in another mode): that session is no replacement, the
    close of it was under way, and the old session was never touched. An interrupt that lands
    once that close returned says what it did. The close step printed is guarded on the title
    the session was made with: the tty may be given to another session once the close went
    through."""
    hold_signals()
    if "refused_closed" in made:
        spawn_failed(made, old, SpawnFailed(made["refusing"]))
    tty = made["tty"]
    why = made["refusing"]
    for prefix in ("spawn: ", "refused: "):
        if why.startswith(prefix):
            why = why[len(prefix):]
    title = stable_title(made.get("creating") or "")
    step = ("close it with close --tty %s --expect-title %s --keep-checkout"
            % (shlex.quote(tty), shlex.quote(title)) if re.search(r"\w", title) else
            "no close of it is named, for its title holds no word a close could be guarded on")
    die(then_shown(
        "rotate: the rotation was interrupted by %s while the spawn closed the replacement it "
        "made on %s, which it refused (%s): whether that close went through is not known: if "
        "list still shows a session on %s, %s; the old session on %s was not touched"
        % (name, tty, why, tty, step, old["tty"]), made))


def refuse_recycled(made, old, after):
    """A tty is handed to another session once its own has let it go: a replacement given the
    old session's tty means that session is no longer on it, and a close of that tty would end
    the replacement. So with the tty its host ran on, window 0's behind a home tab: that host is
    gone, and what runs there now is the replacement's. Nothing is closed then, no kill is
    named, and the line says why."""
    tty, host_tty = old["tty"], old["host_tty"]
    new_tty = (made or {}).get("tty") or ""
    failed = ("; what followed its spawn failed too (%s): its own chain entry may be missing"
              % after.why if after else "")
    if new_tty and new_tty == host_tty and host_tty != tty:
        hold_signals()
        die("rotate: the replacement was given %s, the tty the host of the old session on %s ran "
            "on: that host is no longer on it, so nothing was closed, for a kill of what runs on "
            "%s would end the replacement; the replacement runs on %s and is kept, and the tab "
            "on %s and the chain entry of the old session are left%s"
            % (new_tty, tty, new_tty, new_tty, tty, failed))
    if new_tty and new_tty == tty:
        hold_signals()
        die("rotate: the replacement was given %s, the tty of the old session on %s: that "
            "session is no longer on it, so nothing was closed, for a close --tty %s would end "
            "the replacement; the replacement runs on %s and is kept, and the chain entry of "
            "the old session is left%s" % ((tty,) * 4 + (failed,)))


def finish_rotation(made, old, after):
    """The close of a rotation's old session, once its replacement runs. Once the spawn has
    returned, the replacement is never closed: a recycled tty, a spawn that failed after its
    verification, an old session no longer on its tty, a close that refuses, fails or raises,
    each ends on one `rotate:` line. An old session proved already closed is no failure."""
    tty = old["tty"]
    refuse_recycled(made, old, after)
    if after:
        late_refusal(made, old, False, "", lead=(
            "the replacement %s but what followed its spawn failed (%s), so the old session on "
            "%s was not closed" % (after.runs, after.why, tty)),
            kept="the replacement is kept, its chain entry may be missing")
    # The old session is closed only while the session read before the spawn is still on its
    # tty: one that left it, and a stranger given it since, are not.
    if (old["window"] or old["session"]) and not DRY_RUN:
        reading = presence(old)
        state, words = reading
        if state == "gone" and ended_since(old):
            # Closed by another during the spawn (the module, on a delivery) or gone with its
            # host: nothing is left to close, and its chain entry goes, as a close drops it.
            entry = old["term"].stable_id(old["window"]) if old["window"] else old["tab"]
            try:
                if entry:
                    chain_drop_tab(entry)
            except Exception as exc:
                print("rotate: the chain entry of the old session on %s was not removed (%s)"
                      % (tty, exc), file=sys.stderr)
            print("the old session on %s was already closed" % tty)
            return
        if state == "gone":
            late_refusal(made, old, False, "", reading=reading, lead=(
                "the old session on %s was not closed: its window or tab is gone since the "
                "spawn" % tty))
        if state == "other":
            late_refusal(made, old, False, "", reading=reading, lead=(
                "the old session on %s was not closed: %s now holds another session (%s), not "
                "the %s read before the spawn" % (tty, tty, words, old_identity(old))))
        if state == "unread":
            late_refusal(made, old, False, "", reading=reading, lead=(
                "the old session on %s could not be read after the spawn (%s), so it was not "
                "closed" % (tty, words)))
    # A tab with no id is known by its title alone, which a stranger given its tty may carry too:
    # once the old host read before the spawn has ended, nothing tells the session on it from
    # another's, and nothing is closed.
    if not (old["window"] or old["session"]) and not DRY_RUN and untold_left(old):
        late_refusal(made, old, False, "", lead=(
            "the old session on %s was not closed: its tab is known by its title alone, and its "
            "host read before the spawn has ended" % tty))
    # The replacement works in the same checkout: a rotation deletes nothing. A session whose
    # identity was never read is closed only while its title holds the one it had.
    close_args = args_of("close", tty=tty, keep_checkout=True, rotating=True)
    if old["expect"]:
        close_args.expect = old["expect"]
    elif old["title"] and not (old["window"] or old["session"]) and not DRY_RUN:
        close_args.expect = old["title"]
    if not DRY_RUN and made.get("terminal") is ITERM and not old["window"]:
        # The replacement takes the old tab's place, read now: right of it, then the old one goes.
        put_beside(made["tty"], tty, "right", "rotate")
    old["closing"] = True
    told = io.StringIO()
    try:
        with tee_stderr(told):
            cmd_close(close_args)
    except SystemExit as exc:
        if not exc.code:
            raise
        # A close refused for the session's prompt or the operator's schedule (UNSENT_EXIT) says
        # why on a line of its own, which a reader of this line alone does not see.
        late_refusal(made, old, True,
                     refusal_cause(told.getvalue()) if exc.code == UNSENT_EXIT else "")
    except Exception as exc:
        if isinstance(exc, BrokenPipeError):
            mute_stdout()
        late_refusal(made, old, False, str(exc) or type(exc).__name__)


@contextlib.contextmanager
def tee_stderr(into):
    """Everything written to stderr inside the block is also written to `into`."""
    real = sys.stderr

    class Tee:
        def write(self, text):
            into.write(text)
            return real.write(text)

        def __getattr__(self, name):
            return getattr(real, name)
    sys.stderr = Tee()
    try:
        yield
    finally:
        sys.stderr = real


def refusal_cause(told):
    """Why a close refused, from the last `ERROR:` line it printed: its first sentence, the
    `close: refused:` words left off. What follows (his text, the way out) is not carried."""
    lines = [line for line in told.splitlines() if line.startswith("ERROR: ")]
    if not lines:
        return ""
    cause = re.sub(r"^ERROR: (?:\w+: )?(?:refused: )?", "", lines[-1])
    return re.split(r"\.(?: |$)", cause, maxsplit=1)[0]


def late_refusal(made, old, refused, error, interrupted=False, lead="", reading=None,
                 kept="", unverified=False):
    """A rotation whose old session was not closed after its replacement was spawned, by a
    refusal its close printed itself (`refused`), by `error`, by an interrupt, or for `lead`.
    A replacement whose start was not verified (`unverified`) is to be checked before the old
    session's step is taken: with none running, that step would leave no agent.
    Once the spawn has returned, the replacement is never closed, whatever the close did: two
    agents can be recovered by hand, none cannot. The rotation dies with one line on stderr that names both
    sessions, what the close of the old one did, and the step the tool accepts to finish by
    hand. Nothing raised here escapes: each reading of the old session says what it could not
    read, and the interrupts are held until the line is written."""
    hold_signals()
    tty = (made or {}).get("tty") or "the tty the spawn printed"
    old_tty = old["tty"]
    cause = " (%s)" % error if error else ""
    kept = kept or "the replacement runs on %s and is kept" % tty
    if lead:
        pass
    elif not old["closing"]:
        lead = ("the rotation was %s after the spawn, before the close of the old session on %s, "
                "so it was not closed" % (error, old_tty) if interrupted else
                "the old session on %s could not be read after the spawn%s, so it was not closed"
                % (old_tty, cause))
    elif old_tty in CLOSE_DONE:
        die("rotate: the old session on %s was closed, but what followed failed%s; %s; nothing "
            "left to close" % (old_tty, cause, kept))
    elif (refused or interrupted) and old_tty not in KILL_SENT:
        lead = ("the old session on %s was not closed: its close %s before it ended anything%s"
                % (old_tty, "was %s" % error if interrupted else "refused",
                   "" if interrupted else cause))
    else:
        lead = "the close of the old session on %s failed%s" % (old_tty, cause)
    steps = old_steps(old, reading)
    if unverified:
        steps = "%s before ending the old session: %s" % (replacement_check(made or {}), steps)
    die(then_shown("rotate: %s; %s; %s" % (lead, kept, steps), made or {}))


def replacement_check(made):
    """How to check that a replacement whose start was not verified runs, in the rotation's words:
    by its host's pid, the spawn's or the one on its tty as the line is written, for a verify of
    the tty alone passes any host on it, a stranger given that tty included."""
    tty = made.get("tty") or ""
    pid = made.get("pid")
    if not pid:
        try:
            pid = next(iter(host_clis_on(tty)), None)
        except Exception:
            pid = None
    if pid:
        return "check that it runs with verify --tty %s --pid %s" % (shlex.quote(tty), pid)
    return ("no host was seen on %s as this line was written: check that the replacement runs "
            "there, which list shows," % tty)


def old_steps(old, reading=None):
    """What is left of a rotation's old session after a close that did not go through, in the
    words of the rotation's line, with the step that ends each part and nothing else: a close
    of its tty while the window or session read before the spawn is still on it, guarded on its
    name or title, and for a tab the kill of its host should that title have been rewritten; a
    kill of its host's pid when no window is left and a host lingers; nothing when both are
    gone. A tty that now holds another session gets no step, and only the old host is named
    then, by the pid read before the spawn; nor does a tty another host was just seen on, a tab
    known by its title alone whose old host has ended, or an unread one whose host was never
    read while one may run there. A host the close of the window does not end is read too: the
    window or tab gone or unread, or a home tab, whose host runs in window 0. Every close named
    keeps the checkout, which the replacement works in, and every value a step carries is quoted
    for the shell, so the step is safe to paste. `reading` is `presence`'s, when it was just
    taken."""
    tty = old["tty"]
    q = shlex.quote
    state, words = reading or presence(old)
    guard = " --expect-title %s" % q(old["title"]) if old["title"] else ""
    if state == "other":
        return ("%s; its window or tab is gone, and its chain entry is left; no close of %s is "
                "to be made: it would end the session now on it" % (old_host(old), tty))
    if state == "same":
        # A window keeps the name its spawn gave it, read again with its id just now; a tab's
        # title is the one read before the spawn. The step is guarded on it, so the tty taken
        # later by another session is refused. A name or title of glyphs alone guards nothing:
        # the host read before the spawn is then the one thing named.
        named = (old.get("named") or old["title"]) if old["window"] else old["title"]
        if not named:
            return untitled_steps(old)
        step = ("its window or tab is still there, the same %s as before the spawn: close it with "
                "close --tty %s --expect-title %s --keep-checkout (its chain entry is left for "
                "that close)" % (words, q(tty), q(named)))
    elif state == "untold":
        left = untold_left(old)
        if left:
            return ("%s; a session titled '%s' is on %s, and the old one's id could not be read "
                    "before the spawn (%s): nothing tells it from another session's, so no close "
                    "of %s is named; its chain entry is left" % (left, words, tty, old["why"], tty))
        step = ("a session titled '%s' is on %s, and the old one's id could not be read before "
                "the spawn (%s): close it with close --tty %s%s --keep-checkout, which closes it "
                "only while its title holds the old one's (its chain entry is left for that close)"
                % (words, tty, old["why"], q(tty), guard))
    if state in ("same", "untold"):
        # A home tab's close ends its server and window 0's host with it: the close is its step,
        # alone, unless that close began and left the host running. A tab's title is its host's
        # to rewrite, which makes the guarded close refuse: the kill of that host follows.
        if old["host_tty"] == tty or tty not in KILL_SENT:
            return step + (retitled_step(old) if not old["window"] else "")
        return "%s; %s" % (host_words(host_reading(old["host_tty"], old["host"])), step)
    reading = host_reading(old["host_tty"], old["host"])
    gone, host = reading[0], host_words(reading)
    if state == "gone":
        if gone is True:
            return ("its window or tab and its host are gone: nothing left to close (its chain "
                    "entry is left)%s" % ("; %s" % reading[2] if reading[2] else ""))
        return "%s; its window or tab is gone, and its chain entry is left" % host
    if reading[2]:
        # Another host was just seen on the tty: a title guard is a substring match, and a
        # rotation's titles are alike, so no close of that tty is named at all.
        return ("%s; whether its window or tab is still there could not be read (%s), and "
                "another host runs on %s: no close of %s is named; its chain entry is left"
                % (host, words, old["host_tty"], tty))
    if not old["host"] and gone is None:
        # No host was read before the spawn, and one may run on the tty now: it cannot be told
        # from another session's, so no close is named either.
        return ("%s; whether its window or tab is still there could not be read (%s), and nothing "
                "tells the session on %s from another's: no close of %s is named; its chain entry "
                "is left" % (host, words, tty, tty))
    if not guard:
        return ("%s; whether its window or tab is still there could not be read (%s), and its title "
                "holds no word a close could be guarded on: no close of %s is named; its chain "
                "entry is left" % (host, words, tty))
    return ("%s; whether its window or tab is still there could not be read (%s): if it is, close "
            "it with close --tty %s%s --keep-checkout; its chain entry is left"
            % (host, words, q(tty), guard))


def untold_left(old):
    """For an old session known by its title alone: the words of its host's fate when the host
    read before the spawn has ended, a stranger seen on its tty described and never named for a
    kill; "" while it runs, or when none was read."""
    if not old["host"]:
        return ""
    reading = host_reading(old["host_tty"], old["host"])
    return host_words(reading) if reading[0] is True else ""


def untitled_steps(old):
    """What is left of an old session with no identity a close could be guarded on, a window
    named with glyphs alone or a tab titled so, in the rotation's line: no close of its tty,
    which nothing tells from another session's; its host alone, by the pid and start time read
    before the spawn."""
    left = "its %s and its chain entry are left" % ("window" if old["window"] else "tab")
    host = old["host"]
    if not host:
        return "no host of it was read before the spawn, so no kill is named; %s" % left
    fate = host_fate(host)
    if fate == "unknown":
        return "%s; %s" % (host_unknown(host), left)
    if fate == "ended":
        return "its host (pid %s) read before the spawn has ended; %s" % (host[0], left)
    return ("end the old session alone with kill %s, its host (pid %s) read before the spawn, "
            "which still runs; %s" % (host[0], host[0], left))


def retitled_step(old):
    """The step that ends a rotation's old session alone whatever its title reads now, after a
    close guarded on its title: a host that rewrote that title during the spawn makes the close
    refuse. A kill of the host by the pid read before the spawn, while the process started then
    still runs; "" when no pid was read or that process has ended."""
    host = old["host"]
    if not host:
        return ""
    fate = host_fate(host)
    if fate == "unknown":
        return "; should that close refuse on a title rewritten since, %s" % host_unknown(host)
    if fate == "ended":
        return ""
    return ("; should that close refuse on a title rewritten since, end the old session alone "
            "with kill %s, its host (pid %s) read before the spawn, which still runs"
            % (host[0], host[0]))


def old_host(old):
    """The old host, when another session holds the old tty: by the pid and start time read
    before the spawn, and never by what runs on that tty, which is the other session's."""
    if old["host_tty"] != old["tty"]:
        return host_words(host_reading(old["host_tty"], old["host"]))
    host = old["host"]
    if not host:
        return ("its host's pid was not read before the spawn, and what runs on %s now is the "
                "other session's: no host is named" % old["tty"])
    fate = host_fate(host)
    if fate == "unknown":
        return host_unknown(host)
    if fate == "ended":
        return "its host ended"
    return ("its host (pid %s) still runs on %s, and no command of this tool ends it: end it "
            "with kill %s" % (host[0], old["tty"], host[0]))


# How long after its last turn a closed agent is resumed: the host's prompt cache lives an hour
# from the last turn, so a resume within it reads the cache and one past it pays the whole
# context again, no less than a fresh agent from the resume brief does. The bound is
# `resume-window.json`'s, which the checkouts' sweep reads too.
try:
    RESUME_WITHIN = float(os.environ.get(RESUME["env"], RESUME["within_seconds"]))
except ValueError:
    RESUME_WITHIN = float(RESUME["within_seconds"])


def refuse_stale_resume(session_id):
    """Die unless the conversation `session_id` spoke within RESUME_WITHIN seconds: past it, a
    fresh agent from `brief.sh rotation` costs no more and starts clean."""
    path = transcript_of_session(session_id, any_plan=True)
    if path is None:
        die("spawn: refused: no transcript for session %s under %s: nothing to resume, start a "
            "fresh worker from `brief.sh rotation`" % (session_id, PROJECTS_DIR))
    age = time.time() - os.path.getmtime(path)
    if age > RESUME_WITHIN:
        die("spawn: refused: session %s spoke last %d minutes ago, past the hour its cache "
            "lives: a fresh worker from `brief.sh rotation` costs no more" % (session_id, age // 60))


# What a refused resume says it costs no more than: a fresh agent from the rotation brief.
FRESH_AGENT = "start a fresh worker from `brief.sh rotation`"


def organization_of_transcript(path):
    """The organization of the account a session last ran on: the `organizationUuid` of the last
    `credential_org` record its transcript holds, or None when it holds none."""
    found = None
    try:
        with open(path, errors="replace") as fh:
            for line in fh:
                if '"credential_org"' not in line:
                    continue
                try:
                    attachment = json.loads(line).get("attachment")
                except (ValueError, AttributeError):
                    continue
                if isinstance(attachment, dict) and attachment.get("type") == "credential_org" \
                        and isinstance(attachment.get("organizationUuid"), str):
                    found = attachment["organizationUuid"]
    except OSError:
        return None
    return found


@functools.lru_cache(maxsize=None)
def stored_login_organization(config):
    """The organization of the login the host itself holds for configuration directory `config`
    ("" is plan 1's, the home's): `storedLoginOrganizationUuid` of its `auth status`, which reads the
    stored credential the host checks a session against, or None when it says none. Asked once a
    command for a directory: a second or more each time."""
    env = dict(os.environ)
    if config:
        env["CLAUDE_CONFIG_DIR"] = config
    else:
        env.pop("CLAUDE_CONFIG_DIR", None)
    try:
        done = subprocess.run([HOST_CLI, "auth", "status", "--json"], env=env, capture_output=True,
                              text=True, timeout=15, stdin=subprocess.DEVNULL)
        organization = json.loads(done.stdout).get("storedLoginOrganizationUuid")
    except (OSError, ValueError, AttributeError, subprocess.SubprocessError):
        return None
    return organization if isinstance(organization, str) and organization else None


def file_organization_of_config(config):
    """The organization the `oauthAccount` of configuration directory `config`'s `.claude.json`
    names, or None. The file is the host's cache of the last profile it fetched: it can be a
    stale copy of another plan's (measured 2026-12-16: both plans' files named one account while
    the plans' logins were two)."""
    try:
        with open(os.path.join(config or os.path.expanduser("~"), ".claude.json")) as fh:
            organization = json.load(fh)["oauthAccount"]["organizationUuid"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return organization if isinstance(organization, str) and organization else None


def organization_of_config(config):
    """The organization the account of configuration directory `config` really runs on: its stored
    login's, which the host checks a session's owner against, else what its `.claude.json` names."""
    return stored_login_organization(config) or file_organization_of_config(config)


def plan_of_organization(organization):
    """`1` or `2`, the plan whose account belongs to `organization`, or None."""
    for plan in ("1", "2"):
        if organization_of_config(config_of_plan(plan)) == organization:
            return plan
    return None


def account_of_config(config):
    """`(accountUuid, organizationUuid)` of the account of configuration directory `config` ("" is
    plan 1's, the home's), read in its `.claude.json`, or None: also None when the stored login
    is of another organization than the file names, the file being then a stale copy whose
    account is not the one the host runs."""
    try:
        with open(os.path.join(config or os.path.expanduser("~"), ".claude.json")) as fh:
            account = json.load(fh)["oauthAccount"]
        pair = (account["accountUuid"], account["organizationUuid"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not all(isinstance(part, str) and part for part in pair):
        return None
    stored = stored_login_organization(config)
    return pair if stored in (None, pair[1]) else None


def owner_of_transcript(path):
    """The last `session-owner` record a transcript holds (the account the host last wrote it for),
    or None."""
    found = None
    try:
        with open(path, errors="replace") as fh:
            for line in fh:
                if '"session-owner"' not in line:
                    continue
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if isinstance(entry, dict) and entry.get("type") == "session-owner":
                    found = entry
    except OSError:
        return None
    return found


def owner_write(path, record):
    """The shell words that append `record` to the transcript `path`, on a line of its own."""
    return '[ -z "$(tail -c 1 %s)" ] || echo >> %s; printf \'%%s\\n\' %s >> %s' % (
        shq(path), shq(path), shq(json.dumps(record)), shq(path))


def move_session_owner(session_id, config, write=True):
    """Hand a session of the operator's other plan to the account of `config`, which resumes it:
    the host stops a resume on a session another account started at a dialog (« This session
    belongs to another account ») that nobody answers, and its « Copy to … and continue » makes a
    new session, named after its first prompt, which loses `--name` and the session's id (measured
    2026-12-15: the copy of a role's session came back as « <first prompt> (Branch) »). The record
    the host writes itself at every start is written ahead, once: the resume then runs in the
    same session under its own name. Only between the two plans' accounts, whose operator is the
    same one; a session of any other account keeps the host's dialog. Returns the plan the session
    belonged to when it moved, else None; `write="words"` returns the shell words that write it, for
    a session whose host still runs and writes its own record once more as it ends."""
    path = transcript_of_session(session_id, any_plan=True)
    owner = owner_of_transcript(path) if path else None
    target = account_of_config(config)
    if not owner or not target or owner.get("via") != "login" or owner.get("accountUuid") == target[0]:
        return None
    plan = next((p for p in ("1", "2")
                 if (account_of_config(config_of_plan(p)) or ("",))[0] == owner.get("accountUuid")), None)
    if plan is None:
        return None
    record = {"type": "session-owner", "accountUuid": target[0], "organizationUuid": target[1],
              "via": "login", "sessionId": session_id}
    if write == "words":
        return owner_write(path, record)
    if write:
        # Appended: the host of a live session writes the same file.
        with open(path, "ab+") as fh:
            size = fh.seek(0, os.SEEK_END)
            if size:
                fh.seek(size - 1)
                lead = b"" if fh.read(1) == b"\n" else b"\n"
            else:
                lead = b""
            fh.write(lead + json.dumps(record).encode() + b"\n")
    return plan


def settle_resume_plan(session_id, explicit):
    """Run the resume of `session_id` on the plan its conversation lived on: the host's prompt
    cache belongs to the account's organization, and a session resumed on the caller's other
    plan writes its whole context again. `explicit` is the configuration directory --plan
    named, already applied: it wins, and the line says what that costs. A transcript that names
    no organization leaves the caller's plan; one that names the organization of neither plan,
    or a plan with no room left, is refused."""
    organization = organization_of_transcript(transcript_of_session(session_id, any_plan=True))
    lived = plan_of_organization(organization) if organization else None
    if explicit is not None:
        if lived and lived != plan_of_config(explicit):
            print("spawn: --plan %s is not the plan session %s lived on (%s): its cache is "
                  "lost, its whole context is written again"
                  % (plan_of_config(explicit), session_id, lived), file=sys.stderr)
        return
    if organization is None:
        return
    if lived is None:
        die("spawn: refused: session %s lived on an account of neither plan: a resume on "
            "either writes its whole context again, so %s" % (session_id, FRESH_AGENT))
    if plan_of_config(os.environ.get("CLAUDE_CONFIG_DIR", "")) == lived:
        return
    if quota_room().get(lived, 1) <= 0:
        die("spawn: refused: plan %s, where session %s lived, has no room left: %s"
            % (lived, session_id, FRESH_AGENT))
    use_config(config_of_plan(lived))
    print("spawn: the resume runs on plan %s, the one session %s lived on: its cache is per "
          "account" % (lived, session_id), file=sys.stderr)


def transcript_of_session(sid, any_plan=False):
    """The transcript the host keeps for a session id, or None: one directory per checkout,
    and the file is named by the id, so the id alone finds it wherever the session ran.
    `any_plan` looks under both plans' folders too: a resume is found before its plan moves."""
    if not re.fullmatch(r"[0-9A-Za-z._-]+", sid):
        return None
    folders = [PROJECTS_DIR]
    if any_plan and not os.environ.get("ORCHESTRATOR_PROJECTS_DIR"):
        folders += [os.path.join(os.path.expanduser("~"), dirname, "projects")
                    for dirname in (PLAN1_DIRNAME, PLAN2_DIRNAME)]
    dated = []
    for path in (found for folder in folders
                 for found in glob.glob(os.path.join(folder, "*", sid + ".jsonl"))):
        try:
            dated.append((os.path.getmtime(path), path))
        except OSError:
            # Removed between the listing and the read of its time: not a transcript any more.
            continue
    return max(dated)[1] if dated else None


def read_offered(path):
    """What the host gave the session at start, read from its transcript: the schemas it
    sends on every call (`loaded`), the names it lists until one is searched for
    (`deferred`), and the skill, agent-type and server-instruction lines it adds to the
    context. Each item is its name and its size in characters.

    The first snapshot that carries tools is the session's own: a later one is the same
    session after a tool changed. Anything the transcript lacks is simply absent."""
    offered = {"loaded": {}, "deferred": {}, "skills": {}, "agent-types": {}, "mcp": {}}
    kinds = ("prompt_snapshot", "deferred_tools", "skill_listing", "agent_listing_delta",
             "mcp_instructions_delta")
    with open(path, errors="replace") as fh:
        for line in fh:
            if not any(kind in line for kind in kinds):
                continue
            try:
                entry = json.loads(line)
            except Exception:
                continue
            att = entry.get("attachment") if isinstance(entry, dict) else None
            if not isinstance(att, dict):
                continue
            kind = att.get("type")
            if kind == "prompt_snapshot" and att.get("tools") and not offered["loaded"]:
                for tool in att["tools"]:
                    if isinstance(tool, dict) and tool.get("name"):
                        offered["loaded"][tool["name"]] = len(json.dumps(tool, ensure_ascii=False))
            elif kind == "deferred_tools_delta":
                for name in att.get("addedNames") or []:
                    offered["deferred"][name] = len(name)
                for name in att.get("removedNames") or []:
                    offered["deferred"].pop(name, None)
            elif kind == "skill_listing" and not offered["skills"]:
                # A name may itself hold a colon (`plugin:skill`); the line's own separator is
                # a colon followed by a space.
                for found in re.finditer(r"^- (\S+?): .*?(?=^- \S+?: |\Z)",
                                         att.get("content") or "", re.S | re.M):
                    offered["skills"][found.group(1)] = len(found.group(0))
            elif kind == "agent_listing_delta":
                for item in att.get("addedLines") or []:
                    found = re.match(r"- (\S+?): ", item)
                    if found:
                        offered["agent-types"][found.group(1)] = len(item)
            elif kind == "mcp_instructions_delta":
                for block in att.get("addedBlocks") or []:
                    found = re.match(r"## (.+)", block)
                    if found:
                        offered["mcp"][found.group(1).strip()] = len(block)
    return offered


def tool_rows(offered, catalogue):
    """The listing, one `kind | name | characters | tokens | roles` row per item. A `?` is a
    figure this transcript cannot give: a name the default removes from at least one role
    (the five unused tools from every role, the three only an orchestrator calls from `Work`) is listed even when the reader's own session lacks it (a
    lean caller never received it), and a catalogue server has no size unless this session
    loaded it. The last field names the roles whose default removes the item, `-` when none
    does."""
    removed = {role: set(default_removed(role)) for role in ROLE_WORDS}

    def roles(name):
        if name.startswith(SYNCED_SKILLS_PREFIX):
            return ",".join(ROLE_WORDS)
        return ",".join(role for role in ROLE_WORDS if name in removed[role]) or "-"

    def row(kind, name, chars):
        if chars is None:
            size, tokens = "?", "?"
        else:
            size, tokens = str(chars), str(int(round(chars * TOKENS_PER_CHAR)))
        return " | ".join([kind, name, size, tokens, roles(name) if kind != "mcp" else "-"])

    rows = []
    for kind in ("loaded", "deferred", "skills", "agent-types"):
        items = dict(offered[kind])
        if kind == "loaded":
            every = set().union(*removed.values()) | set(ORCH_TOOLS)
            missing = sorted(every - set(offered["loaded"]) - set(offered["deferred"]))
        else:
            missing = []
        rows += [row(kind, name, chars) for name, chars in
                 sorted(items.items(), key=lambda item: (-item[1], item[0]))]
        rows += [row(kind, name, None) for name in missing]
    if catalogue:
        # The catalogue's order, the default set first: what a spawn gets with no `--mcp`,
        # then what `--mcp <name>` adds.
        order = list(catalogue["default"]) + [n for n in catalogue["servers"]
                                              if n not in catalogue["default"]]
        rows += [row("mcp", name, offered["mcp"].get(name)) for name in order]
    return rows


def cmd_tools(args):
    """`tools [--transcript <path>]`: what a session on this machine is given and what each
    item costs on every call, read from a transcript and nothing launched (§65). By default
    the caller's own, found through the session id the host sets in its environment."""
    path = args.transcript
    if not path:
        sid = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
        if not sid:
            die("tools: no transcript to read: CLAUDE_CODE_SESSION_ID is unset; pass "
                "--transcript <path>")
        path = transcript_of_session(sid)
        if not path:
            die("tools: no transcript for session %s under %s; pass --transcript <path>"
                % (sid, PROJECTS_DIR))
    if not os.path.isfile(path):
        die("tools: transcript not found: %s" % path)
    for line in tool_rows(read_offered(path), read_catalogue()):
        print(line)


def cmd_trust(args):
    """`trust prune [--apply]`: the record's entries whose directory no longer exists.

    A trust entry outlives its directory, and a checkout per phase adds one per dispatch,
    so the record only grows. An entry for a directory that is gone holds nothing the host
    can use. Listing is the default; only --apply writes, with the same temporary file,
    replace and owner-only mode as the writer that made the entries."""
    if args.action != "prune":
        die("trust: usage: trust prune [--apply]")
    try:
        with open(TRUST_FILE) as fh:
            data = json.load(fh)
    except Exception as exc:
        die("trust: cannot read %s: %s" % (TRUST_FILE, exc))
    projects = data.get("projects") or {}
    gone = sorted(path for path in projects if not os.path.isdir(path))
    for path in gone:
        print(path)
    if not args.apply:
        print("trust: %d of %d entries name a directory that no longer exists; pass --apply "
              "to remove them" % (len(gone), len(projects)), file=sys.stderr)
        return
    for path in gone:
        del projects[path]
    tmp = TRUST_FILE + ".orchestrator-tmp"
    with open(tmp, "w") as fh:
        json.dump(data, fh, indent=2)
    os.chmod(tmp, 0o600)
    os.replace(tmp, TRUST_FILE)
    print("trust: removed %d entries, %d kept" % (len(gone), len(projects)), file=sys.stderr)


def cmd_restart(args):
    """The restart of iTerm2, which is iterm_restart.py's."""
    import iterm_restart
    iterm_restart.main(sys.modules[__name__], args)


def cmd_resume_line(args):
    """`resume-line --pid <pid>`: the line that starts a running session again once it has
    ended, as a restart builds it."""
    import iterm_restart
    iterm_restart.resume_line(sys.modules[__name__], args.pid)


def cmd_switch(args):
    """The move of a session to the other plan's account, in its pane, which is iterm_restart.py's."""
    import iterm_restart
    iterm_restart.switch(sys.modules[__name__], args)


COMMANDS = {
    "list": cmd_list, "spawn": cmd_spawn, "verify": cmd_verify, "close": cmd_close,
    "move": cmd_move, "rotate": cmd_rotate,
    "screen": cmd_screen, "trust": cmd_trust, "tools": cmd_tools,
    "home": cmd_home, "home-release": cmd_home_release, "takeover": cmd_takeover,
    "home-watch": cmd_home_watch, "pair": cmd_pair, "bench-open": cmd_bench_open,
    "home-reload": cmd_home_reload, "restart": cmd_restart, "resume-line": cmd_resume_line,
    "words": cmd_words, "switch": cmd_switch,
}


def main():
    """The adapter's one way in: the request the launcher's entry (launcher.ts) read from the
    command line by core's argument set, as `--request <json>`."""
    if len(sys.argv) != 3 or sys.argv[1] != "--request":
        die(LAUNCHER_ARGS["usage"])
    try:
        request = json.loads(sys.argv[2])
    except ValueError as exc:
        die("the launcher's request does not read as JSON: %s" % exc)
    if not isinstance(request, dict) or request.get("version") != LAUNCHER_ARGS["version"]:
        die("the launcher's request is not of version %s of its argument set"
            % LAUNCHER_ARGS["version"])
    global FROM_NO_TMUX, CLOSE_OR_SCREEN
    command = request.get("command")
    if command not in COMMANDS:
        die(LAUNCHER_ARGS["usage"])
    CLOSE_OR_SCREEN = command in ("close", "screen")
    FROM_NO_TMUX = CLOSE_OR_SCREEN and not tmux_owner()
    if "words" in request:
        COMMANDS[command](request["words"])
    else:
        args = args_of(command, request.get("options") or {})
        rest = request.get("rest")
        if rest:
            args.spawn = args_of(rest["command"], rest.get("options") or {},
                                 unknown=rest.get("unknown") or [])
        COMMANDS[command](args)
    if command in ORDER_CHANGERS:
        keep_order()


if __name__ == "__main__":
    try:
        main()
    except GuardRefusal as refusal:
        # Said here, where no reader holds stderr back.
        die(str(refusal))
