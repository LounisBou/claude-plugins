"""This Mac's relay in front of a remote view's ssh (python3, standard library only): dictation recorded
on this Mac, with tmux, and the images a paste names copied to the remote.

  voice_view.py check <config>             exit 0 when a view may run behind the relay
  voice_view.py run <config> <command>...  the command (a view's ssh) in a terminal of its own

A bracketed paste typed in the view (a file dropped on the tab is one: iTerm2 pastes its path, escaped)
is held whole. Each word of it that names an image file of this Mac (png, jpg, gif, webp, its signature
read, DROP_MAX at most, DROP_FILES per paste) is copied to the remote by a second connection of the view's
own ssh (its options and destination, no terminal, no attach), into `${TMPDIR:-/tmp}/orchestrator-view-drops`
there, private, where each copy first removes the files older than a day; the word is then replaced by the
copy's path, the rest of the paste kept byte for byte. Keys typed meanwhile wait behind the paste, never
past its deadline (DROP_PASTE_WAIT for its end to come, DROP_WAIT and DROP_MARGIN for its copies). A word
not copied (no such file here, no image, too big, a copy that fails or takes longer than DROP_WAIT) stays as
typed, and the tab's title says so. The relay runs for every view; dictation only where it is usable.

Every byte passes both ways, with two questions to the view's remote relay (view-relay.ts). A Space
typed after a pause is sent as the first: where the remote prompt is empty it keeps the Space and
answers « start »; this Mac then records with a hidden CLI of the host of its own (one for every view,
started at the first dictation, ended with the last relayed view) until the next Space. The second asks,
with the text in hand, whether the same pane still shows an empty prompt: on « empty » the text is
pasted into the view; on « busy », or no answer, it is copied to this Mac's clipboard instead and the
title says so. Keys set aside during a dictation go to the view only on that « empty », else they are
dropped; a paste begun during one is dropped. The remote receives text, never audio, and a « start » that
no typed Space asked for is ignored. With no remote relay, with voice off in the operator's settings, with
no tmux or no host CLI here, or with the `off` file there, no Space is asked about and the keys pass.

What the tab's title says (the recording sign, why a text was not given, a copy that failed) is also sent
to a remote relay that said « shows », which shows it on the view's bottom line. While the engine records,
the sign is followed by the words its box holds so far, read every LOOK_HEARD and said again every
SAY_AGAIN (a click in the view clears its line); the end of them where they are longer than the terminal.

<config> is JSON: version 1, tmux and cli (the host's), each a path or null, dir (this relay's own), off,
socket (the engine's tmux server), configDir (the CLAUDE_CONFIG_DIR of the module that wrote it, or null)
and, if not pbcopy, copy, and if not osascript, level.
"""
import errno
import fcntl
import json
import os
import pty
import queue
import re
import secrets
import select
import shlex
import signal
import struct
import subprocess
import sys
import termios
import threading
import time
import tty
import unicodedata

ASK = b"\x1b]7771;space\x07"
CHECK = b"\x1b]7771;check\x07"
SAID = re.compile(rb"\x1b\]7771;([a-z]+)\x07")
TITLE = re.compile(rb"\x1b\][012];[^\x07\x1b]*(?:\x07|\x1b\\)")
# The start of one of those two, cut at the end of a read.
CUT = re.compile(rb"\x1b(?:\](?:(?:7771|[012])(?:;[^\x07\x1b]{0,1024}\x1b?)?|7(?:7(?:7)?)?)?)?\Z")
CUT_HOLD = 0.05
# What the terminal says by itself, whole (focus, mouse, answers to queries): no key of the user's.
REPORT = re.compile(rb"\x1b(?:\[(?:[IO]|<[0-9;]*[Mm]|M[\s\S]{3}|[?>][0-9;:]*\$?[A-Za-z])"
                    rb"|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\)")
# The start of one, cut at the end of a read, from its ESC on. Its rest comes at once.
PARTIAL = re.compile(rb"\x1b(?:\[(?:<[0-9;]*|M[\s\S]{0,2}|[?>][0-9;:]*\$?)?|\][^\x07\x1b]*\x1b?|P[^\x1b]*\x1b?)?\Z")
REPORT_REST = 0.1
# The ends, their ESC apart, that nobody types: mouse, device and mode answers, colours.
UNTYPED = re.compile(rb"\[(?:<[0-9;]+[Mm]|[?>][0-9][0-9;:]*(?:c|\$y))|\]1[01];[^\x07\x1b]*(?:\x07|\x1b\\)")
PASTE_START = b"\x1b[200~"
PASTE_END = b"\x1b[201~"
# Esc and Ctrl+C, plain or as the extended keys a home server asks the terminal for.
CANCEL = (b"\x1b", b"\x03", b"\x1b[27u", b"\x1b[99;5u", b"\x1b[27;5;99~")

PAUSE = 0.5  # a Space this long after the last key may start a dictation
ARM_WINDOW = 2.0  # how long the remote's « start » answers a typed Space
REPEAT_GAP = 0.12  # two Spaces closer than this are one key held
PUMP = 0.03  # the engine's key held down: a Space this often
# The engine takes a key as held from five repeats at most 120 ms apart, and as released 200 ms
# after the last (read in its code, version 2.1.100). Written five at once, they count however late a loaded machine
# writes the next ones.
HELD = 5
SETTLE_MIN, SETTLE_STABLE, SETTLE_EMPTY, SETTLE_MAX = 0.35, 0.3, 1.5, 10.0
IDLE_LIMIT, TOTAL_LIMIT = 60.0, 600.0  # as the CLI's tap mode: no new word, and in all
READY_MAX = 40.0
LISTEN_MAX = 6.0  # a ready engine that shows no level bar by then does not record
LOOK_HEARD = 0.25  # how often the engine's box is read while it records
SAY_AGAIN = 2.0  # the words unchanged are said again this often
REC = "● REC (Space: stop, Esc: cancel)"
CHECK_MAX = 3.0  # a remote that has not answered by then has said no
CLEARS = 60  # a leftover of several lines goes a line at a time
NOTICE, KEPT_NOTICE = 3.0, 10.0
CUT_OFF = "microphone cut: this Mac's input level is 0"
LEVELS = "▁▂▃▄▅▆▇█"
SGR = re.compile(r"\x1b\[([0-9;:]*)m|\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07")
# What a session this relay was started from would hand its engine.
OF_A_SESSION = ("TMUX", "TMUX_PANE", "CLAUDECODE", "CLAUDE_PID",
                "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION",
                "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
                "CLAUDE_CODE_BRIDGE_SESSION_ID", "CLAUDE_CODE_CHILD_NOTES_DIR",
                "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_SESSION_KIND")


# -------------------------------------------------------------------- configuration

def load_config(path):
    with open(path, encoding="utf-8") as handle:
        raw = json.load(handle)
    if not isinstance(raw, dict) or raw.get("version") != 1:
        raise ValueError("not a version 1 configuration")
    for key in ("dir", "off", "socket"):
        if not isinstance(raw.get(key), str) or not raw[key]:
            raise ValueError("no " + key)
    for key in ("tmux", "cli"):  # without either, no dictation: the relay still runs
        if raw.get(key) is not None and (not isinstance(raw[key], str) or not raw[key]):
            raise ValueError("no " + key)
    return raw


def voice_settings(config):
    """The operator's own: whether voice is on, its mode, autoSubmit, and the language."""
    root = config.get("configDir") or os.path.join(os.path.expanduser("~"), '.claude')
    try:
        with open(os.path.join(root, "settings.json"), encoding="utf-8") as handle:
            held = json.load(handle)
        voice = held.get("voice") or {}
        return {
            "enabled": bool(voice.get("enabled", held.get("voiceEnabled"))),
            "mode": voice.get("mode", "hold"),
            "auto": bool(voice.get("autoSubmit")),
            "language": held.get("language"),
        }
    except (OSError, ValueError, AttributeError):
        return {"enabled": False, "mode": "hold", "auto": False, "language": None}


def usable(config):
    tools = all(config.get(key) and os.access(config[key], os.X_OK) for key in ("tmux", "cli"))
    return tools and voice_settings(config)["enabled"]  # the `off` file is read at each Space (may_ask)


def spoken(text, dim, placeholder):
    """The words in the engine's box: those it has settled and, dimmed, those it still hears. Its hint is none."""
    heard = "" if dim == placeholder or dim.startswith('Try "') else dim
    return " ".join(part for part in (text, heard) if part)


def last_words(words, room):
    """`words`, or their end cut at a word where they are longer than `room`."""
    if len(words) <= room:
        return words
    kept = words[len(words) - max(room, 2) + 1:]
    return "…" + kept[kept.find(" ") + 1:]


def submits(text, mode, auto):
    """As the CLI: a dictation of three words or more is sent in tap mode, or with autoSubmit."""
    return len(text.split()) >= 3 and (mode == "tap" or auto)


# -------------------------------------------------------------------- keys and output

class Keys:
    """What each keyboard read does. Actions: ("remote", bytes), ("ask",), ("start",), ("stop",),
    ("cancel",). `may_ask` says whether a Space may be a question to the remote now."""

    def __init__(self, may_ask):
        self.may_ask = may_ask
        self.state = "idle"  # idle | recording | transcribing
        self.last_key = float("-inf")
        self.last_space = float("-inf")
        self.armed_until = None
        self.stop_at = None
        self.pasting = False
        self.paste_tail = b""
        self.paste_dropped = False  # begun during a dictation: it would overtake the keys set aside
        self.cut = None  # (a report's start held back during a dictation, taken as a key already, until when)
        self.heard = False  # whether the engine was seen recording
        self.queued = []

    def feed(self, chunk, now):
        if self.cut:
            chunk = self.rest(chunk, now)
        reports = []  # each goes on as it is: what was read with it follows the rules
        while not self.pasting and (report := REPORT.match(chunk)):
            reports.append(("remote", report.group()))
            chunk = chunk[report.end():]
        # A report cut here during a dictation is dropped whole: set aside, its halves could part and be typed.
        cut = PARTIAL.search(chunk) if self.state != "idle" else None
        if cut:
            before = self.paste_tail + chunk[: cut.start()]
            if (self.pasting or PASTE_START in before) and before.rfind(PASTE_END) <= before.rfind(PASTE_START):
                cut = None  # the user's text, within a paste
        if cut:
            escape = chunk == b"\x1b"  # a lone one is the key, taken at once, and may yet start a report
            self.cut = (chunk[cut.start():], escape, now + REPORT_REST)
            if not escape:
                chunk = chunk[: cut.start()]
        return reports + (self.typed(chunk, now) if chunk else [])

    def rest(self, chunk, now):
        """What is left of a read once the report cut before it is taken out."""
        (start, taken, until), self.cut = self.cut, None
        if now > until:
            return chunk
        seen = start + chunk
        report = REPORT.match(seen)
        if taken:  # after the Escape key typing wins: an end that could be typed goes only when alone
            alone = report and seen[report.end():][:1] in (b"", b"\x1b")
            return seen[report.end():] if alone or UNTYPED.match(chunk) else chunk
        if report:
            return seen[report.end():]
        if PARTIAL.fullmatch(seen):
            self.cut = (seen, False, now + REPORT_REST)
            return b""
        return seen  # no report after all: its start was a key's

    def typed(self, chunk, now):
        if self.pasting or PASTE_START in chunk:
            if not self.pasting:
                self.paste_dropped = self.state != "idle"
            seen = self.paste_tail + chunk  # the end marker may be cut between two reads
            self.pasting = seen.rfind(PASTE_END) <= seen.rfind(PASTE_START)
            self.paste_tail = seen[1 - len(PASTE_END):] if self.pasting else b""
            self.last_key = now
            return [] if self.paste_dropped else [("remote", chunk)]
        if self.state != "idle" and chunk in CANCEL:
            kept = self.queued
            self.state, self.stop_at, self.queued = "idle", None, []
            return [("cancel",)] + [("remote", typed) for typed in kept]
        if self.state == "transcribing":
            self.queued.append(chunk)
            return []
        if self.state == "recording":
            # A Space stops, unless other keys came before anything recorded: it is then one of them.
            if chunk == b" " and (self.heard or not self.queued):
                gap, self.last_space = now - self.last_space, now
                # A tap stops, unless a repeat follows at once: then the key is only held.
                self.stop_at = now + REPEAT_GAP if gap >= REPEAT_GAP else None
            elif self.stop_at is not None:  # another key so soon after: the Space was a tap, not one held
                self.queued.append(chunk)
                return self.stop()
            elif not self.heard:  # until the engine records, a key is given once the dictation is over
                self.queued.append(chunk)
            return []
        quiet, self.last_key = now - self.last_key >= PAUSE, now
        if chunk != b" ":
            self.armed_until = None
        elif quiet and self.may_ask():
            self.armed_until, self.last_space = now + ARM_WINDOW, now
            return [("ask",)]
        return [("remote", chunk)]

    def start_said(self, now):
        """The remote's « start »: taken once, and only for a Space typed just before."""
        armed, self.armed_until = self.armed_until, None
        if self.state != "idle" or armed is None or now > armed:
            return []
        self.state, self.stop_at, self.heard = "recording", None, False
        return [("start",)]

    def stop(self):
        self.state, self.stop_at = "transcribing", None
        return [("stop",)]

    def tick(self, now):
        return self.stop() if self.stop_at is not None and now >= self.stop_at else []

    def done(self, now):
        """The dictation is over: what was typed meanwhile, as typed."""
        self.state, self.stop_at, queued, self.queued = "idle", None, self.queued, []
        self.last_key = now
        return [("remote", chunk) for chunk in queued]


class Output:
    """The remote's output on its way to the terminal: the relay's words taken out, the titles
    kept back while this Mac's own is shown."""

    def __init__(self):
        self.held = b""
        self.title = None

    def feed(self, data, ours):
        buf, self.held = self.held + data, b""
        cut = CUT.search(buf)
        if cut:
            buf, self.held = buf[: cut.start()], buf[cut.start():]
        said = [word.decode() for word in SAID.findall(buf)]
        buf = SAID.sub(b"", buf)
        titles = TITLE.findall(buf)
        if titles and ours:
            self.title = titles[-1]
            buf = TITLE.sub(b"", buf)
        return buf, said

    def flush(self):
        held, self.held = self.held, b""
        return held


# -------------------------------------------------------------------- the engine

def input_box(screen):
    """The input box of `capture-pane -p -e`, drawn between two rules: (its lines, the lines below it,
    plain), or None. A menu's « ❯ » is no input box."""
    lines = screen.split("\n")
    shown = [SGR.sub("", line) for line in lines]
    for top in range(len(lines) - 1, 0, -1):
        if shown[top].startswith("❯\xa0") and shown[top - 1].startswith("─"):
            for bottom in range(top + 1, len(lines)):
                if shown[bottom].startswith("─"):
                    return lines[top:bottom], shown[bottom + 1:]
            return None
    return None


def input_line(screen):
    """(text, dimmed text, whether the level bar shows) of the input box of `capture-pane -p -e`."""
    box = input_box(screen)
    texts, dims, level = [], [], False
    for k, line in enumerate(box[0] if box else []):
        text, dim = split_dim(line)
        if k == 0:
            text = text.lstrip()[1:]
        text, dim = text.replace("\xa0", " ").strip(), dim.replace("\xa0", " ").strip()
        if text and text[-1] in LEVELS:
            text, level = text.rstrip(LEVELS).strip(), True
        texts.append(text)
        dims.append(dim)
    return " ".join(t for t in texts if t), " ".join(d for d in dims if d), level


def under_box(screen):
    """What the engine says under its box (all it shows, with no box): where it names a failure."""
    box = input_box(screen)
    words = " ".join(box[1] if box else SGR.sub("", screen).split("\n")).split()
    return " ".join(words)[:80] or "it says nothing"


def split_dim(line):
    """A styled line as (normal text, dimmed text). Where the CLI draws its own cursor, the inverse
    cell right before dimmed text is that cursor on its hint's first letter: dimmed with it."""
    runs, dim, inverse, at = [], False, False, 0
    for match in SGR.finditer(line):
        runs.append((line[at: match.start()], dim, inverse))
        at = match.end()
        if match.group(1) is None:
            continue
        codes = match.group(1).split(";")
        i = 0
        while i < len(codes):
            if codes[i] in ("38", "48"):  # a colour: its own figures say nothing of dim
                i += 3 if codes[i + 1: i + 2] == ["5"] else 5
                continue
            if codes[i] in ("", "0"):
                dim = inverse = False
            elif codes[i] in ("2", "22"):
                dim = codes[i] == "2"
            elif codes[i] in ("7", "27"):
                inverse = codes[i] == "7"
            i += 1
    runs.append((line[at:], dim, inverse))
    runs = [run for run in runs if run[0]]
    normal, dimmed = [], []
    for k, (text, dim, inverse) in enumerate(runs):
        on_hint = inverse and text not in LEVELS and k + 1 < len(runs) and runs[k + 1][1]
        (dimmed if dim or on_hint else normal).append(text)
    return "".join(normal), "".join(dimmed)


class Engine:
    """The hidden CLI, in a tmux server of its own that every relayed view shares."""

    def __init__(self, config):
        self.config = config
        self.home = os.path.join(config["dir"], "engine")
        env = {k: v for k, v in os.environ.items() if k not in OF_A_SESSION and not k.startswith("SSH_")}
        env.pop("CLAUDE_CONFIG_DIR", None)
        if config.get("configDir"):
            env["CLAUDE_CONFIG_DIR"] = config["configDir"]
        env["TERM"] = "xterm-256color"
        self.env = env
        self.base = [config["tmux"], "-u", "-L", config["socket"], "-f", "/dev/null"]

    def tmux(self, *args):
        return subprocess.run(self.base + list(args), env=self.env, capture_output=True,
                              check=False, timeout=10)

    def capture(self):
        return self.tmux("capture-pane", "-p", "-e", "-t", "engine").stdout.decode("utf-8", "replace")

    def command(self):
        settings = {"disableAllHooks": True, "remoteControlAtStartup": False,
                    "voice": {"enabled": True, "mode": "hold", "autoSubmit": False}}
        language = voice_settings(self.config)["language"]
        if language:
            settings["language"] = language
        return [self.config["cli"], "--safe-mode", "--strict-mcp-config",
                "--settings", json.dumps(settings)]

    def start(self, session):
        """Runs the tmux command that makes the engine's server, which then holds this process's
        right to the microphone."""
        self.tmux(*session)

    def ensure(self, stop):
        """Whether the engine shows its input box, started if it is not running."""
        if self.tmux("has-session", "-t", "engine").returncode != 0:
            os.makedirs(self.home, exist_ok=True)
            self.start(["new-session", "-d", "-s", "engine", "-x", "500", "-y", "30", "-c", self.home,
                        " ".join(shlex.quote(word) for word in self.command())])
            self.tmux("set-option", "-t", "engine", "window-size", "manual")
        end = time.monotonic() + READY_MAX
        while time.monotonic() < end and not stop.is_set():
            screen = self.capture()
            shown = SGR.sub("", screen)
            if "trust this folder" in shown.lower():
                # The engine's own empty directory. The CLI offers « No, exit » first: Enter only on « Yes ».
                chosen = [row for row in shown.split("\n") if row.lstrip().startswith("❯")]
                self.tmux("send-keys", "-t", "engine", "Enter" if chosen and "yes" in chosen[-1].lower() else "Down")
                time.sleep(0.4)  # read again only once redrawn: a second Down would go back to « No »
            elif input_box(screen):
                return True
            time.sleep(0.2)
        return False

    def kill(self):
        if not self.config.get("tmux"):  # no tmux here: there is no engine to end
            return
        try:
            self.tmux("kill-server")
        except (OSError, subprocess.SubprocessError):  # a view never ends for its engine
            pass

    def clear(self):
        """Empties the engine's box and returns the hint it then shows. A box that will not empty ends
        the engine: what it holds is none of this dictation's."""
        for _ in range(CLEARS):
            self.tmux("send-keys", "-t", "engine", "C-u")  # to the start of one line only
            time.sleep(0.05)
            screen = self.capture()
            typed, hint, level = input_line(screen)
            if input_box(screen) and not typed and not level:
                return hint
        self.kill()
        raise RuntimeError("the engine's line would not clear")

    def cut(self):
        """Whether this Mac's microphone is cut, its input level at 0: it then opens and hears only silence."""
        try:
            told = subprocess.run([self.config.get("level", "/usr/bin/osascript"), "-e", "input volume of (get volume settings)"],
                                  env=self.env, capture_output=True, check=False, timeout=2)
        except (OSError, subprocess.SubprocessError):  # not told: recorded from
            return False
        return told.stdout.strip() == b"0"

    def dictate(self, stop, cancel, post):
        """Records while `stop` is not set, then returns the text ("" when nothing was recorded), or
        None when cancelled."""
        if self.cut():
            raise RuntimeError(CUT_OFF)
        if not self.ensure(stop):
            if cancel.is_set():
                return None
            if stop.is_set():
                return ""
            self.kill()
            raise RuntimeError("the engine showed no prompt")
        placeholder = self.clear()
        keys = subprocess.Popen([self.config["tmux"], "-L", self.config["socket"], "-C", "attach", "-t", "engine"],
                                env=self.env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL)
        try:
            started = changed = look = told = time.monotonic()
            heard, listening, limited = None, False, False
            while not stop.is_set():
                keys.stdin.write(b"send-keys -t engine" + b" Space" * HELD + b"\n")
                keys.stdin.flush()
                now = time.monotonic()
                if now >= look:
                    look = now + (LOOK_HEARD if listening else 0.15)
                    screen = self.capture()
                    text, dim, level = input_line(screen)
                    if level and not listening:
                        listening = True
                        post("listening")
                    if not listening and now - started > LISTEN_MAX:
                        raise RuntimeError("no recording: " + under_box(screen))
                    if (text, dim) != heard:
                        heard, changed = (text, dim), now
                    if listening and (changed == now or now - told >= SAY_AGAIN):
                        told = now
                        post("words", spoken(text, dim, placeholder))
                    if not limited and (now - changed > IDLE_LIMIT or now - started > TOTAL_LIMIT):
                        limited = True
                        post("limit")
                stop.wait(PUMP)
        finally:
            keys.stdin.close()
            keys.terminate()
            keys.wait()
        if cancel.is_set():
            self.tmux("send-keys", "-t", "engine", "Escape")
            time.sleep(0.15)
            self.tmux("send-keys", "-t", "engine", "C-u")
            return None
        # With no level bar ever seen, what the box holds was never said.
        text = self.settle(placeholder, cancel) if listening else ""
        self.tmux("send-keys", "-t", "engine", "C-u")
        return None if cancel.is_set() else text

    def settle(self, placeholder, cancel):
        released = since = time.monotonic()
        last, text = None, ""
        while time.monotonic() - released < SETTLE_MAX and not cancel.is_set():
            time.sleep(0.1)
            text, dim, level = input_line(self.capture())
            now = time.monotonic()
            if text != last or level or spoken("", dim, placeholder):
                last, since = text, now
            elif now - released >= (SETTLE_MIN if text else SETTLE_EMPTY) and now - since >= SETTLE_STABLE:
                break
        return text.strip()


class Dictation:
    """One recording, on a thread of its own; one at a time across the views."""

    def __init__(self, engine, number, post):
        self.number = number
        self.stop, self.cancel = threading.Event(), threading.Event()
        self.thread = threading.Thread(target=self.run, args=(engine, post), daemon=True)
        self.thread.start()

    def run(self, engine, post):
        def tell(kind, value=None):
            post(kind, self.number, value)

        try:
            with open(os.path.join(engine.config["dir"], "dictation.lock"), "w") as lock:
                for _ in range(20):
                    try:
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        break
                    except OSError:
                        time.sleep(0.1)
                else:
                    tell("failed", "busy in another view")
                    return
                tell("result", engine.dictate(self.stop, self.cancel, tell))
        except Exception as err:  # whatever fails here, the view goes on passing keys
            tell("failed", str(err))

    def end(self, cancel):
        if cancel:
            self.cancel.set()
        self.stop.set()


# -------------------------------------------------------------------- images dropped

DROP_MAX = 20 * 1024 * 1024  # an image bigger than this is left as typed
DROP_FILES = 10  # the images copied from one paste, at most
DROP_WAIT = 10.0  # the copies of one paste, all together: past it, what is left stays as typed
DROP_HOLD = 64 * 1024  # a paste longer than this passes as it comes, unread
DROP_PASTE_WAIT = 2.0  # a paste whose end has not come this long after its start passes as it came
DROP_MARGIN = 2.0  # past DROP_WAIT and this, a paste whose copies have not answered passes as typed
DROP_DIR = "orchestrator-view-drops"
DROP_NAME = 80  # the characters of the original name kept in the copy's
# Each format a session reads as an image, by its extension, and the bytes its file starts with.
SIGNATURES = {
    "png": lambda head: head.startswith(b"\x89PNG\r\n\x1a\n"),
    "jpg": lambda head: head.startswith(b"\xff\xd8\xff"),
    "jpeg": lambda head: head.startswith(b"\xff\xd8\xff"),
    "gif": lambda head: head[:6] in (b"GIF87a", b"GIF89a"),
    "webp": lambda head: head[:4] == b"RIFF" and head[8:12] == b"WEBP",
}
# What separates two words: the ASCII blanks alone. The narrow no-break space of a macOS capture's name
# (« 11.00.00 PM ») is part of its word, and iTerm2 does not escape it.
BLANKS = " \t\r\n"
COPIED = re.compile(r"/[A-Za-z0-9._/-]+")


def words(text):
    """Each word of a paste as a shell reads it, as (start, end, value): a backslash takes the next
    character as it is, '…' everything up to the next ', "…" all but a backslash before one of $`"\\."""
    out, at, n = [], 0, len(text)
    while at < n:
        while at < n and text[at] in BLANKS:
            at += 1
        if at == n:
            break
        start, value = at, []
        while at < n and text[at] not in BLANKS:
            char = text[at]
            if char == "\\" and at + 1 < n:
                value.append(text[at + 1])
                at += 2
            elif char == "'":
                end = text.find("'", at + 1)
                end = n if end < 0 else end
                value.append(text[at + 1:end])
                at = end + 1
            elif char == '"':
                at += 1
                while at < n and text[at] != '"':
                    if text[at] == "\\" and at + 1 < n and text[at + 1] in '$`"\\':
                        at += 1
                    value.append(text[at])
                    at += 1
                at += 1
            else:
                value.append(char)
                at += 1
        out.append((start, min(at, n), "".join(value)))
    return out


def image_bytes(path):
    """The bytes of an image file of this Mac that may be copied, or the reason it is not."""
    extension = path.rsplit(".", 1)[-1].lower() if "." in os.path.basename(path) else ""
    if extension not in SIGNATURES:
        return None, "not an image"
    try:
        if not os.path.isfile(path):
            return None, "no such file here"
        with open(path, "rb") as handle:
            data = handle.read(DROP_MAX + 1)
    except OSError as err:
        return None, err.strerror or "unreadable"
    if len(data) > DROP_MAX:
        return None, "bigger than %d MB" % (DROP_MAX // (1024 * 1024))
    if not SIGNATURES[extension](data[:16]):
        return None, "not an image"
    return data, None


def dropped(text):
    """The images a paste names: (start, end, path, bytes) for each word that is the path of an image of
    this Mac, DROP_FILES at most; with none, the whole paste, its blanks apart, where it is the path of one
    (a path pasted as plain text, its spaces unescaped). Read at once: a capture's file may go soon after."""
    found = []
    for start, end, value in words(text):
        if value.startswith("/") and len(found) < DROP_FILES:
            data, _ = image_bytes(value)
            if data is not None:
                found.append((start, end, value, data))
    whole = text.strip(BLANKS)
    if not found and whole.startswith("/") and any(blank in whole for blank in BLANKS):
        data, _ = image_bytes(whole)
        if data is not None:
            start = text.index(whole)
            found.append((start, start + len(whole), whole, data))
    return found


def copy_name(path, now=None, tag=None):
    """The copy's name: its UTC time, six random hex digits, and the original name in plain letters,
    digits, dots and dashes, its extension kept."""
    plain = "".join(char for char in unicodedata.normalize("NFD", os.path.basename(path)) if not unicodedata.combining(char))
    plain = re.sub(r"[^A-Za-z0-9._-]+", "-", plain).strip("-.") or "image"
    stem, dot, extension = plain.rpartition(".")
    if dot and len(plain) > DROP_NAME:
        plain = stem[: DROP_NAME - len(extension) - 1].rstrip("-.") + "." + extension
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime(now))
    return "%s-%s-%s" % (stamp, tag or secrets.token_hex(3), plain[:DROP_NAME])


def copy_command(name):
    """The remote's command that keeps a copy, each step only once the one before it held: its directory
    made, proven no link, made private (which fails on a directory of another user's), what it holds since
    more than a day removed, the bytes written under a name of their own then renamed, the copy's path said."""
    return ('umask 077; d="${TMPDIR:-/tmp}"; d="${d%%/}/%s"; mkdir -p "$d" && [ ! -L "$d" ] && chmod 700 "$d" && '
            '{ find "$d" -type f -mmin +1440 -delete; :; } && f="$d/%s" && '
            'cat > "$f.part" && mv "$f.part" "$f" && '
            "printf '%%s\\n' \"$f\"" % (DROP_DIR, name))


def copy_argv(view):
    """The view's own ssh, its options and its destination, without a terminal or the view's command;
    none when the view's command is no ssh."""
    if len(view) < 3 or os.path.basename(view[0]) != "ssh":
        return None
    words_ = [word for word in view[1:-1] if word not in ("-t", "-tt")]
    if not words_ or words_[-1].startswith("-"):
        return None
    return [view[0], *words_[:-1], "-o", "ConnectTimeout=5", words_[-1]]


def copy_images(argv, found, timeout=DROP_WAIT):
    """Each image copied to the remote, in order, within `timeout` in all: (its remote path or None, the
    reason it was not copied)."""
    end, results = time.monotonic() + timeout, []
    for _, _, path, data in found:
        left = end - time.monotonic()
        if left <= 0:
            results.append((None, "too slow"))
            continue
        try:
            ran = subprocess.run(argv + [copy_command(copy_name(path))], input=data, capture_output=True, timeout=left,
                                 check=False)
        except subprocess.TimeoutExpired:
            results.append((None, "too slow"))
            continue
        except OSError as err:
            results.append((None, err.strerror or "ssh did not run"))
            continue
        said = ran.stdout.decode("utf-8", "replace").strip().split("\n")[-1]
        if ran.returncode == 0 and COPIED.fullmatch(said):
            results.append((said, None))
        else:
            results.append((None, "ssh exit %d" % ran.returncode))
    return results


class Drops:
    """The keys on their way to the view: a bracketed paste typed is held whole and read; where it names
    images, `start` is given them with the copy's number and everything after it waits for `finish`. Bytes
    that are not typed (a dictation's own paste, the relay's questions) are never read, only kept in order.
    Nothing is held past `deadline`: `expire` then gives the paste as it came, and what waited behind it."""

    def __init__(self, start, clock=time.monotonic):
        self.start = start
        self.clock = clock
        self.pasting = None  # the paste held, its start marker included
        self.waiting = None  # (the paste's text, the images found), while their copies run
        self.held = []  # (bytes, typed), behind a paste being held or copied
        self.until = None  # when what is held passes all the same
        self.job = 0  # the number of the last copy started: an answer of another is too late

    def feed(self, data, typed):
        if self.waiting is not None or (self.pasting is not None and not typed):
            self.held.append((data, typed))
            return b""
        if not typed:
            return data
        out = bytearray()
        while data:
            if self.pasting is None:
                at = data.find(PASTE_START)
                if at < 0:
                    out += data
                    break
                out += data[:at]
                self.pasting, data = bytearray(), data[at + len(PASTE_START):]
                self.until = self.clock() + DROP_PASTE_WAIT
                continue
            seen = len(self.pasting)
            self.pasting += data
            at = self.pasting.find(PASTE_END, max(0, seen - len(PASTE_END) + 1))
            if at < 0:
                if len(self.pasting) > DROP_HOLD:  # passes unread; its end marker follows as it comes
                    out += PASTE_START + self.pasting
                    self.pasting = self.until = None
                    out += self.drain()
                break
            text, rest = bytes(self.pasting[:at]), bytes(self.pasting[at + len(PASTE_END):])
            self.pasting = self.until = None
            if rest:
                self.held.append((rest, True))  # after what came while the paste was held
            found = dropped(text.decode("utf-8", "surrogateescape"))
            if found:
                self.waiting = (text.decode("utf-8", "surrogateescape"), found)
                self.job += 1
                self.until = self.clock() + DROP_WAIT + DROP_MARGIN
                self.start(self.job, found)
            else:
                out += PASTE_START + text + PASTE_END + self.drain()
            break
        return bytes(out)

    def drain(self):
        """What waited, fed again in order: a paste among it may be held in turn."""
        held, self.held, out = self.held, [], bytearray()
        for data, typed in held:
            out += self.feed(data, typed)
        return bytes(out)

    def deadline(self):
        return self.until

    def expire(self):
        """Past the deadline, what is held, as it came: (its bytes, the copies' results where a paste waited
        on them, else None). Before it, nothing."""
        if self.until is None or self.clock() < self.until:
            return b"", None
        if self.waiting is not None:
            results = [(None, "no answer")] * len(self.waiting[1])
            return self.finish(self.job, results), results
        held, self.pasting, self.until = PASTE_START + bytes(self.pasting), None, None
        return held + self.drain(), None

    def finish(self, job, results):
        """The paste, each image copied replaced by its copy's path, then what waited behind it. The answer
        of a copy no longer waited on gives nothing."""
        if self.waiting is None or job != self.job:
            return b""
        (text, found), self.waiting, self.until = self.waiting, None, None
        for (start, end, _, _), (remote, _) in sorted(zip(found, results), key=lambda pair: -pair[0][0]):
            if remote is not None:
                text = text[:start] + remote + text[end:]
        return PASTE_START + text.encode("utf-8", "surrogateescape") + PASTE_END + self.drain()


def copy_thread(copier, found, done):
    """The copies of a paste, then `done` given their results, whatever happens: a copy that raises is one
    not made, and so is every copy with no ssh to copy by."""
    results = [(None, "copy failed")] * len(found)
    try:
        results = copy_images(copier, found) if copier else [(None, "no ssh")] * len(found)
    except Exception as err:  # the paste is given as typed, never held
        results = [(None, str(err) or type(err).__name__)] * len(found)
    finally:
        done(results)


def drop_notice(results):
    """What the title says of a paste's copies."""
    copied = sum(1 for remote, _ in results if remote is not None)
    failed = [reason for remote, reason in results if remote is None]
    if not failed:
        return "%d image%s copied to the remote" % (copied, "" if copied == 1 else "s")
    return "%d image%s not copied (%s), left as typed" % (len(failed), "" if len(failed) == 1 else "s", failed[0])


# -------------------------------------------------------------------- the relay

def copy_size(master):
    try:
        fcntl.ioctl(master, termios.TIOCSWINSZ, fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8))
    except OSError:
        pass


def run(config, argv):
    pid, master = pty.fork()
    if pid == 0:
        try:
            os.execvp(argv[0], argv)
        except OSError as err:
            os.write(2, ("%s: %s\n" % (argv[0], err.strerror)).encode())
        os._exit(127)
    copy_size(master)
    os.makedirs(config["dir"], exist_ok=True)
    alive = open(os.path.join(config["dir"], "relays.lock"), "w")
    fcntl.flock(alive, fcntl.LOCK_SH)

    wake_read, wake_write = os.pipe()
    os.set_blocking(wake_write, False)
    events = queue.SimpleQueue()  # put from a signal handler

    def post(kind, number=None, value=None):
        events.put((kind, number, value))
        try:
            os.write(wake_write, b"x")
        except OSError:
            pass

    signal.signal(signal.SIGWINCH, lambda *_: post("winch"))
    signal.signal(signal.SIGHUP, lambda *_: post("hangup"))
    signal.signal(signal.SIGTERM, lambda *_: post("hangup"))

    saved = termios.tcgetattr(0)
    tty.setraw(0)
    for fd in (0, 1, master):
        os.set_blocking(fd, False)

    engine = Engine(config)
    settings = voice_settings(config)
    output = Output()
    to_term, to_child = bytearray(), bytearray()
    voice = usable(config)  # read once, as the view opens: dictation or none, for its whole life
    copier = copy_argv(argv)

    def copy(job, found):
        """The images of a paste, copied on a thread of their own (copy_thread); with no ssh to copy by,
        none is. A thread that cannot start leaves the paste to its deadline."""
        try:
            threading.Thread(target=copy_thread, args=(copier, found, lambda results: post("copied", job, results)),
                             daemon=True).start()
        except RuntimeError:
            pass

    drops = Drops(copy)

    def send(data, typed=False):
        to_child.extend(drops.feed(data, typed))
    remote_relay = False
    remote_shows = False  # the remote relay shows a line in the view
    off_seen = False

    def may_ask():
        nonlocal off_seen
        if not voice:
            return False
        off = os.path.exists(config["off"])
        if off and not off_seen:
            engine.kill()
        off_seen = off
        return remote_relay and not off

    keys = Keys(may_ask)
    current = None  # the dictation whose events count
    pending = None  # (text, until when): dictated, the remote's word on its prompt awaited
    number = 0
    titled = False
    notice_until = None
    cut_until = None

    def title(label):
        nonlocal titled
        if not titled:
            to_term.extend(b"\x1b[22;0t")
            output.title = None
            titled = True
        label = re.sub(r"[\x00-\x1f\x7f-\x9f]", " ", label)  # an engine's words end no title
        to_term.extend(b"\x1b]0;" + label.encode() + b"\x07")
        show(label)

    def show(label):
        """The title's words on the view's bottom line too, where its remote relay shows them; none clears it."""
        if remote_shows:
            send(b"\x1b]7771;show;" + label.encode().hex().encode() + b"\x07")

    def recording(words=""):
        """The sign, and after it the words heard so far, their end where the terminal is narrower."""
        try:
            columns = struct.unpack("HHHH", fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8))[1] or 80  # no size: 80
        except OSError:
            columns = 80
        title(REC + (" " + last_words(words, columns - len(REC) - 2) if words else ""))

    def untitle():
        nonlocal titled, notice_until
        notice_until = None
        if titled:
            to_term.extend(b"\x1b[23;0t" + (output.title or b""))
            titled = False
            show("")

    def notice(label, seconds=NOTICE, kind="voice"):
        nonlocal notice_until
        title(kind + ": " + label)
        notice_until = time.monotonic() + seconds

    def keep(text):
        """Text the view is not given stays at hand: on this Mac's clipboard, or else in a file."""
        try:
            subprocess.run([config.get("copy", "/usr/bin/pbcopy")], input=text.encode(), check=True, timeout=5,
                           env=dict(os.environ, LC_ALL="en_US.UTF-8"), capture_output=True)
            return "not sent, copied (Cmd+V)"
        except (OSError, subprocess.SubprocessError):
            pass
        path = os.path.join(config["dir"], "not-sent.txt")
        try:
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(text)
        except OSError as err:
            return "not sent, and not kept: %s" % err.strerror
        return "not sent, kept in " + path

    def end(text):
        """Nothing of a dictation, its text or a key set aside, goes to the view before the remote's word."""
        nonlocal pending
        if not text and not keys.queued:
            keys.done(time.monotonic())
            return
        keys.stop()  # keys go on being set aside until the answer
        pending = (text, time.monotonic() + CHECK_MAX)
        send(CHECK)

    def give(empty):
        """Into the view where its prompt is still the empty one it started on. Else the text is kept on
        this Mac and the keys set aside are dropped."""
        nonlocal pending
        text, pending = pending[0], None
        if text:
            untitle()
            if empty:
                enter = b"\r" if submits(text, settings["mode"], settings["auto"]) else b""
                send(PASTE_START + text.encode() + PASTE_END + enter)
            else:
                notice(keep(text), KEPT_NOTICE)
        kept = keys.done(time.monotonic())
        if empty:
            apply(kept)

    def apply(actions):
        nonlocal current, number, notice_until, pending
        for at, action in enumerate(actions):
            if action[0] == "remote":
                send(action[1], typed=True)
            elif action[0] == "ask":
                send(ASK)
            elif action[0] == "start":
                number += 1
                notice_until = None
                title("voice: starting…")
                current = Dictation(engine, number, post)
            elif action[0] == "stop":
                title("voice: transcribing…")
                current.end(cancel=False)
            else:
                if current is not None:
                    current.end(cancel=True)
                current = None
                untitle()
                keys.queued = [typed for _, typed in actions[at + 1:]]  # set aside: they follow a cancel
                if not keys.queued:
                    pending = None
                elif pending is None:
                    end("")
                else:  # the question already out keeps its deadline, only its text is dropped
                    keys.stop()
                    pending = ("", pending[1])
                return

    reading = child_open = True
    try:
        while child_open or to_term:
            now = time.monotonic()
            waits = [at for at in (keys.stop_at, notice_until, cut_until, pending[1] if pending else None,
                                   drops.deadline()) if at is not None]
            readable = ([master] if child_open else []) + ([0] if reading else []) + [wake_read]
            writable = ([1] if to_term else []) + ([master] if to_child else [])
            ready, writing, _ = select.select(readable, writable, [], max(0.0, min(waits) - now) if waits else None)
            now = time.monotonic()
            if master in ready:
                try:
                    data = os.read(master, 65536)
                except OSError as err:
                    data = None if err.errno == errno.EAGAIN else b""
                if data == b"":
                    child_open = False
                    untitle()  # a link lost while recording leaves no « REC » behind
                    if pending is not None:
                        give(False)
                    to_term.extend(output.flush())
                elif data:
                    shown, said = output.feed(data, titled)
                    to_term.extend(shown)
                    cut_until = now + CUT_HOLD if output.held else None
                    for word in said:
                        if word == "ready":
                            remote_relay = True
                        elif word == "shows":
                            remote_shows = True
                        elif word == "start":
                            apply(keys.start_said(now))
                        elif word in ("empty", "busy") and pending is not None:
                            give(word == "empty")
            if 0 in ready:
                try:
                    data = os.read(0, 65536)
                except OSError as err:
                    data = None if err.errno == errno.EAGAIN else b""
                if data == b"":
                    reading = False
                    os.kill(pid, signal.SIGHUP)
                elif data:
                    apply(keys.feed(data, now))
            if wake_read in ready:
                os.read(wake_read, 1024)
                while not events.empty():
                    kind, which, value = events.get()
                    if kind == "winch":
                        copy_size(master)
                    elif kind == "hangup":
                        reading = False
                        os.kill(pid, signal.SIGHUP)
                    elif kind == "copied":
                        given = drops.finish(which, value)
                        to_child.extend(given)
                        if given and current is None:  # a dictation's title is never covered
                            notice(drop_notice(value), KEPT_NOTICE, "view")
                    elif current is None or which != current.number:
                        continue
                    elif kind == "listening":
                        keys.heard = True
                        recording()
                    elif kind == "words":
                        if keys.state == "recording":
                            recording(value)
                    elif kind == "limit":
                        if keys.state == "recording":
                            apply(keys.stop())
                    elif kind == "result" and value:
                        current = None
                        end(value)
                    else:
                        current = None
                        untitle()
                        if kind == "failed":
                            notice(value)
                        elif value is not None:
                            notice("nothing heard")
                        end("")
            apply(keys.tick(now))
            released, results = drops.expire()
            if released:
                to_child.extend(released)
                if current is None:
                    notice(drop_notice(results) if results else "a paste with no end, passed as it came", KEPT_NOTICE, "view")
            if pending is not None and now >= pending[1]:
                give(False)
            if notice_until is not None and now >= notice_until:
                untitle()
            if cut_until is not None and now >= cut_until:
                to_term.extend(output.flush())
                cut_until = None
            if 1 in writing:
                try:
                    del to_term[:os.write(1, to_term)]
                except BlockingIOError:
                    pass
                except OSError:
                    break
            if master in writing:
                try:
                    del to_child[:os.write(master, to_child)]
                except BlockingIOError:
                    pass
                except OSError:
                    to_child.clear()
    finally:
        if current is not None:
            current.end(cancel=True)
            current.thread.join(2)
        if pending is not None and pending[0]:
            keep(pending[0])
        try:
            termios.tcsetattr(0, termios.TCSADRAIN, saved)
        except termios.error:
            pass
        # The last relayed view takes the engine with it.
        try:
            fcntl.flock(alive, fcntl.LOCK_EX | fcntl.LOCK_NB)
            engine.kill()
        except (OSError, subprocess.SubprocessError):
            pass
        os.close(master)
    status = os.waitpid(pid, 0)[1]
    return os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)


def main(args):
    if len(args) >= 2 and args[0] == "check":
        try:
            load_config(args[1])
            return 0
        except (OSError, ValueError):
            return 1
    if len(args) < 3 or args[0] != "run":
        sys.stderr.write(__doc__)
        return 2
    command = args[2:]
    try:
        config = load_config(args[1])
        load_config(args[1])
        passing = os.isatty(0)
    except (OSError, ValueError):
        passing = False
    if not passing:
        os.execvp(command[0], command)
    return run(config, command)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
