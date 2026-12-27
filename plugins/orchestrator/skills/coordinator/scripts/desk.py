#!/usr/bin/env python3
"""desk.py: the operator's words from a program outside the sessions (the Stream Deck) to the session they
are for. No model decides anything here: the caller names the session (python3, standard library only).

  desk.py listen
  desk.py send --id <request id> --deck <deck.json> --session <its key there>

`listen` records on this Mac with the hidden CLI of the views' relay (hooks/voice_view.py), in a tmux
server of its own that iTerm2 starts: macOS gives the microphone to the application a process was born
of, and the caller's may have no right to it. That server stays, so the next recording starts at once.
One recording at a time on the Mac, the views' included: they share one lock.

`send` types the text in the session as a paste, then Enter, only where its prompt is empty; anywhere
else the text goes to the clipboard. Where a hint cannot be told from typed text (a tab of iTerm2 without
tmux), the text is pasted all the same. Enter is pressed only once the prompt holds the text alone. An id is handed over once: the same one again gets the first answer.

No text is ever written to a file, a log or a command line."""
import argparse
import collections
import fcntl
import glob
import json
import os
import queue
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "..", "hooks"))
import voice_view as vv  # noqa: E402

DECK_VERSION = 3  # core's deck.ts
SOCKET = "desk-voice"
BORN_MAX = 10.0  # iTerm2's tab, its shell and tmux
PROMPT_MAX = 3.0  # a session's box after a paste
SENT_MAX = 10.0  # the same after Enter, on a loaded Mac
LOOK = 0.1
RUN_MAX = 10
VIEW_MAX = 20  # the plugin's own files
KEPT = 24 * 3600  # an answered id
TEXT_MAX = 20000
TOOL_DIRS = ("/opt/homebrew/bin", "/usr/local/bin", os.path.expanduser("~/.local/bin"))
ID = re.compile(r"[A-Za-z0-9-]{8,64}")
KEY = re.compile(r"[^\x00-\x1f\x7f]{1,300}")
TTY = re.compile(r"/dev/ttys\d+")
PANE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_-]*:@\d+(\.%\d+)")
PASTED = re.compile(r"\[Pasted text #\d+[^\]]*\]")  # a long paste, in the CLI's box
# The CLI's box, which a menu takes the place of: the « ❯ » of a menu, or of a message already sent, has a plain space.
# tmux and iTerm2 tell it themselves as Enter is pressed: a question that comes up after a look would take that Enter.
BOX = "❯\xa0"
BOX_SHOWS = "#{C/r:^%s}" % BOX
REFUSED = "refused"
CONTROLS = re.compile(r"[\x00-\x09\x0b-\x1f\x7f-\x9f]")

Target = collections.namedtuple("Target", "kind key tty pane waiting")
Outcome = collections.namedtuple("Outcome", "outcome reason")


def say(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def state_dir():
    """The orchestrator's protected root, and the configuration directory it stands in."""
    config = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    return os.environ.get("ORCHESTRATOR_STATE_DIR") or os.path.join(config, "claude-orchestrator")


def program(name):
    return shutil.which(name) or shutil.which(name, path=":".join(TOOL_DIRS))


# -------------------------------------------------------------------- listening

def voice_config():
    """The relay's configuration (voice_view.py), its lock shared, the tmux server the desk's own."""
    root = state_dir()
    return {"version": 1, "tmux": program("tmux"), "cli": program(os.environ.get("ORCHESTRATOR_HOST_CLI") or "claude"),
            "dir": os.path.join(root, "voice"), "off": os.path.join(root, "views", "voice-off"), "socket": SOCKET,
            "configDir": os.environ.get("CLAUDE_CONFIG_DIR") or None}


def applescript(text):
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def osascript(script):
    """What an AppleScript prints, or None. The script goes on stdin, so what it holds is on no command line."""
    try:
        done = subprocess.run(["/usr/bin/osascript", "-"], input=script.encode(), capture_output=True,
                              check=False, timeout=RUN_MAX)
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.decode("utf-8", "replace") if done.returncode == 0 else None


def birth_script(line):
    """Runs a line in a tab of iTerm2 that ends with it, then puts back the tab and the application shown."""
    return "\n".join([
        'set frontPath to ""',
        "try",
        "  set frontPath to path to frontmost application as text",
        "end try",
        'tell application "iTerm2"',
        "  if (count of windows) is 0 then",
        "    create window with default profile command " + applescript(line),
        "  else",
        "    tell current window",
        "      set shownTab to current tab",
        "      create tab with default profile command " + applescript(line),
        "      try",
        "        select shownTab",
        "      end try",
        "    end tell",
        "  end if",
        "end tell",
        'if frontPath is not "" and frontPath is not (path to application id "com.googlecode.iterm2" as text) then',
        "  tell application frontPath to activate",
        "end if",
    ])


class ITermEngine(vv.Engine):
    """The hidden CLI under a tmux server iTerm2 starts, whose right to the microphone it then has."""

    def start(self, session):
        path = os.path.join(self.config["dir"], "desk-engine.sh")
        words = ["env", "TERM=" + self.env["TERM"]]
        if "CLAUDE_CONFIG_DIR" in self.env:
            words.append("CLAUDE_CONFIG_DIR=" + self.env["CLAUDE_CONFIG_DIR"])
        with open(path, "w", encoding="utf-8") as script:
            script.write("#!/bin/sh\nexec " + " ".join(shlex.quote(word) for word in words + self.base + session) + "\n")
        if osascript(birth_script("/bin/sh " + shlex.quote(path))) is None:
            raise RuntimeError("no engine")
        end = time.monotonic() + BORN_MAX
        while self.tmux("has-session", "-t", "engine").returncode != 0:
            if time.monotonic() > end:
                raise RuntimeError("no engine")
            time.sleep(LOOK)


REASONS = {"busy in another view": "busy", "no engine": "no-engine", "the engine showed no prompt": "no-engine"}


def listen(config, orders, tell, engine=ITermEngine):
    """Records until `stop`, and tells what it hears: `listening`, `words`, then one end, `text` or `failed`.
    `cancel`, or orders that end before `stop`, ends it with nothing told."""
    if os.path.exists(config["off"]) or not vv.usable(config):
        tell({"event": "failed", "reason": "no-voice"})
        return 1
    os.makedirs(config["dir"], exist_ok=True)
    events, cancelled = queue.Queue(), threading.Event()
    dictation = vv.Dictation(engine(config), 0, lambda kind, _number, value=None: events.put((kind, value)))

    def cancel():
        cancelled.set()
        dictation.end(True)

    def obey():
        stopped = False
        for order in orders:
            if order.strip() == "stop":
                stopped = True
                dictation.end(False)
            elif order.strip() == "cancel":
                cancel()
                return
        if not stopped:
            cancel()

    threading.Thread(target=obey, daemon=True).start()
    while True:
        kind, value = events.get()
        if kind == "listening":
            tell({"event": "listening"})
        elif kind == "words":
            tell({"event": "words", "text": value})
        elif kind == "limit":
            dictation.end(False)
        elif kind == "result":
            if value is not None:
                tell({"event": "text", "text": value})
            return 0
        elif kind == "failed" and cancelled.is_set():
            return 0
        elif kind == "failed":
            tell({"event": "failed", "reason": REASONS.get(value, "error")})
            return 1


# -------------------------------------------------------------------- the session

def target_of(deck, key):
    """The session of deck.json (core's deck.ts) under a key, or None: unknown, another version, no way to it."""
    if not isinstance(deck, dict) or deck.get("version") != DECK_VERSION:
        return None
    led = deck.get("orchestrators") if isinstance(deck.get("orchestrators"), list) else []
    lists = [[deck.get("coordinator")], led, deck.get("unattached_agents")] + [one.get("agents") for one in led if isinstance(one, dict)]
    for row in (row for rows in lists if isinstance(rows, list) for row in rows):
        if not isinstance(row, dict) or row.get("key") != key:
            continue
        wait = row.get("waiting")
        waiting = isinstance(wait, dict) and wait.get("kind") == "operator"
        tty, tmux = row.get("tty"), row.get("tmux")
        if isinstance(tty, str) and TTY.fullmatch(tty):
            pane = PANE.fullmatch(tmux) if isinstance(tmux, str) else None
            return Target("tmux" if pane else "tab", key, tty, pane.group(1)[1:] if pane else None, waiting)
        return Target("remote", key, None, None, waiting) if row.get("machine") else None
    return None


def taken(target):
    """Whether another session than the target now runs on its terminal: the deck may be a minute old, and a terminal
    is used again. The host's records say it (`<config>/sessions/<pid>.json`); where they say nothing, it is not."""
    wanted = target.key.rpartition("/")[2]
    held = set()
    for path in glob.glob(os.path.join(os.path.expanduser("~"), '.claude' + "*", "sessions", "*.json")):
        try:
            with open(path, encoding="utf-8") as handle:
                record = json.load(handle)
            shown = subprocess.run(["/bin/ps", "-o", "tty=", "-p", str(int(record["pid"]))], capture_output=True, check=False, timeout=RUN_MAX)
            if "/dev/" + shown.stdout.decode().strip() == target.tty:
                held.add(record["sessionId"])
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
            continue
    return bool(held) and wanted not in held


class Pane:
    """A session in a pane of tmux, which says what is dimmed."""

    dims = True
    wait = 0.0

    def __init__(self, tty, pane):
        self.tmux, self.pane = program("tmux"), pane
        self.server = self.server_of(tty)

    def run(self, args, text=None):
        try:
            return subprocess.run([self.tmux] + args, input=text, capture_output=True, check=False, timeout=RUN_MAX)
        except (OSError, TypeError, subprocess.SubprocessError):
            return None

    def server_of(self, tty):
        """The socket of the server that has this pane on this tty: every home server numbers its panes alike."""
        root = os.path.join(os.environ.get("TMUX_TMPDIR") or "/tmp", "tmux-%d" % os.getuid())
        for socket in sorted(glob.glob(os.path.join(glob.escape(root), "*"))):
            listed = self.run(["-S", socket, "list-panes", "-a", "-F", "#{pane_tty} #{pane_id}"])
            if listed and ("%s %s" % (tty, self.pane)) in listed.stdout.decode().split("\n"):
                return socket
        return None

    def there(self):
        return self.server is not None

    def screen(self):
        done = self.run(["-S", self.server, "capture-pane", "-p", "-e", "-t", self.pane])
        return done.stdout.decode("utf-8", "replace") if done and done.returncode == 0 else ""

    def paste(self, text):
        name = "desk-%d" % os.getpid()
        loaded = self.run(["-S", self.server, "load-buffer", "-b", name, "-"], text.encode())
        if not loaded or loaded.returncode != 0:
            return False
        # Its scrolled-back view would take the paste and swallow Enter. Not in it, this says no and changes nothing.
        self.run(["-S", self.server, "send-keys", "-t", self.pane, "-X", "cancel"])
        done = self.run(["-S", self.server, "paste-buffer", "-p", "-r", "-d", "-b", name, "-t", self.pane])
        if done and done.returncode == 0:
            return True
        self.run(["-S", self.server, "delete-buffer", "-b", name])
        return False

    def enter(self):
        """Presses Enter where the box still shows, in one command: False when it no longer did."""
        done = self.run(["-S", self.server, "if-shell", "-F", "-t", self.pane, BOX_SHOWS,
                         "send-keys -t %s Enter" % self.pane, "display-message -p " + REFUSED])
        return done is None or done.stdout.decode("utf-8", "replace").strip() != REFUSED


class Tab:
    """A session in a tab of iTerm2, whose text comes without its dimming: a hint reads as typed text."""

    dims = False
    wait = 0.0

    def __init__(self, tty):
        self.tty = tty

    def ask(self, action):
        said = osascript("\n".join([
            'tell application "iTerm2"', "  repeat with w in windows", "    repeat with t in tabs of w",
            "      repeat with s in sessions of t", "        if tty of s is %s then" % applescript(self.tty),
            "          " + action, "        end if",
            "      end repeat", "    end repeat", "  end repeat", 'end tell', 'return "missing"']))
        return None if said is None or said.strip() == "missing" else said

    def there(self):
        return self.ask('return "here"') is not None

    def screen(self):
        return self.ask("return (contents of s) as text") or ""

    def paste(self, text):
        return self.ask('tell s to write text (character id 27) & "[200~" & %s & (character id 27) & "[201~" newline no\n'
                        'return "done"' % applescript(text)) is not None

    def enter(self):
        """The same, in one script. The signs are compared by their codes: AppleScript takes one space for another."""
        said = self.ask('set shown to (contents of s) as text\n'
                       'if (id of shown) does not contain {%s} then return "%s"\n'
                       'tell s to write text (character id 13) newline no\nreturn "done"' % (", ".join(str(ord(sign)) for sign in BOX), REFUSED))
        return said is None or said.strip() != REFUSED


class Far(Pane):
    """The pane of a session on another machine, by its id: the window its server shows to all may change at any time."""

    wait = 15.0  # at least, for a box to change: an ssh and a login shell a look

    def __init__(self, argv, pane):
        self.argv, self.pane, self.server = argv, pane, "remote"

    def run(self, args, text=None):
        # The words are this file's own and a pane's id, none with a sign the outer double quotes would read. The server is the ssh's, not a local socket.
        command = self.argv[-1].replace("{}", " ".join(shlex.quote(word) for word in args[2:]))
        try:
            return subprocess.run(self.argv[:-1] + [command], input=text or b"", capture_output=True, check=False, timeout=2 * RUN_MAX)
        except (OSError, subprocess.SubprocessError):
            return None

    def there(self):
        done = self.run(["-S", self.server, "list-panes", "-t", self.pane])
        return done is not None and done.returncode == 0


def far(key):
    """Where a session of another machine types; None when it is not known or does not answer."""
    try:
        done = subprocess.run([os.path.join(HERE, "view-show.sh"), "--pane", key], capture_output=True, check=False, timeout=VIEW_MAX)
        told = json.loads(done.stdout)
        place = Far(told["argv"], told["pane"])
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return None
    return place if place.there() else None


def place_of(target):
    if target.kind == "remote":
        return far(target.key)
    if taken(target):
        return None
    place = Pane(target.tty, target.pane) if target.kind == "tmux" else Tab(target.tty)
    return place if place.there() else None


def prompt(screen):
    """What a session's box holds: "" when empty, None when it shows no box, a question for instance."""
    return vv.input_line(screen)[0] if vv.input_box(screen) else None


def copy(text):
    try:
        subprocess.run(["/usr/bin/pbcopy"], input=text.encode(), env={"LC_CTYPE": "UTF-8"}, check=True, timeout=RUN_MAX)
        return True
    except (OSError, subprocess.SubprocessError):
        return False


def until(place, wanted, most):
    end = time.monotonic() + most
    while time.monotonic() < end:
        if wanted(prompt(place.screen())):
            return True
        time.sleep(LOOK)
    return False


def alone(held, text):
    """Whether a box holds a pasted text and nothing else: whole, wrapped by the box, or told by its size."""
    return "".join(held.split()) == "".join(text.split()) or bool(PASTED.fullmatch(held))


def deliver(target, text):
    """Types the text in a session's empty prompt and sends it; puts it in the clipboard anywhere else."""
    def kept(outcome, reason):
        return Outcome(outcome, reason) if copy(text) else Outcome("failed", "no-clipboard")

    if target is None:
        return kept("failed", "gone")
    if target.waiting:
        return kept("clipboard", "waiting")
    place = place_of(target)
    if place is None:
        return kept("failed", "gone")
    held = prompt(place.screen())
    if held is None:
        return kept("clipboard", "no-prompt")
    # Where a hint reads as typed text, a box that already looks as it would after the paste cannot tell the paste came.
    if held and (place.dims or alone(held, text)):
        return kept("clipboard", "typed")
    if not place.paste(text):
        return kept("failed", "gone")
    if not until(place, lambda now: now and now != held and alone(now, text), max(PROMPT_MAX, place.wait)):
        now = prompt(place.screen())
        return kept("clipboard", "no-prompt" if now is None else "not-sent" if now == held else "added")
    if not place.enter():
        return kept("clipboard", "no-prompt")
    left = until(place, lambda now: now is not None and not alone(now, text), max(SENT_MAX, place.wait))
    return Outcome("delivered", None) if left else kept("clipboard", "unsure")


def clean(text):
    """The words alone: a control character could end the paste and type a key."""
    return CONTROLS.sub(" ", text.replace("\r\n", "\n").replace("\r", "\n")).strip()


def once(directory, request, work):
    """The outcome of a request, worked out the first time its id comes. The id and the outcome are kept, no text."""
    os.makedirs(directory, mode=0o700, exist_ok=True)
    for old in glob.glob(os.path.join(glob.escape(directory), "*.json")):
        try:
            if time.time() - os.path.getmtime(old) > KEPT:
                os.unlink(old)
        except OSError:
            pass
    with open(os.path.join(directory, request + ".json"), "a+", encoding="utf-8") as kept:
        fcntl.flock(kept, fcntl.LOCK_EX)
        kept.seek(0)
        held = kept.read()
        if held:
            return Outcome(**json.loads(held))
        # Written first: a request cut short is never handed over twice.
        def write(outcome):
            kept.truncate(0)
            kept.write(json.dumps(outcome._asdict()))
            kept.flush()
        write(Outcome("failed", "interrupted"))
        outcome = work()
        write(outcome)
        return outcome


def read_deck(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def send(request, deck, key, text):
    text = clean(text)
    if not text or len(text) > TEXT_MAX:
        return Outcome("failed", "text")
    return once(os.path.join(state_dir(), "desk"), request, lambda: deliver(target_of(read_deck(deck), key), text))


def shaped(pattern):
    def check(value):
        if not pattern.fullmatch(value):
            raise argparse.ArgumentTypeError("not of the expected form")
        return value
    return check


def main(args):
    parser = argparse.ArgumentParser(prog="desk.sh")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("listen")
    sending = commands.add_parser("send")
    sending.add_argument("--id", required=True, type=shaped(ID))
    sending.add_argument("--deck", required=True)
    sending.add_argument("--session", required=True, type=shaped(KEY))
    asked = parser.parse_args(args)
    if asked.command == "listen":
        return listen(voice_config(), sys.stdin, say)
    outcome = send(asked.id, asked.deck, asked.session, sys.stdin.buffer.read().decode("utf-8", "replace"))
    say(outcome._asdict())
    return 0 if outcome.outcome != "failed" else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
