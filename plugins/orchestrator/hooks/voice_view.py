"""Dictation in a remote view, recorded on this Mac (python3, standard library only, with tmux).

  voice_view.py check <config>             exit 0 when a view may run behind the relay
  voice_view.py run <config> <command>...  the command (a view's ssh) in a terminal of its own

Every byte passes both ways, with one exchange: a Space typed after a pause is sent to the view's
remote relay (view-relay.ts) as a question. Where the remote prompt is empty it keeps the Space and
answers « start »; this Mac then records with a hidden CLI of the host of its own (one for every view,
started at the first dictation, ended with the last relayed view) until the next Space, and pastes the
text into the view. The remote receives text, never audio, and a « start » that no typed Space asked
for is ignored. With no remote relay, or with the `off` file there, every byte passes.

<config> is JSON: version 1, tmux, cli (the host's), dir (this relay's own), off, socket (the engine's tmux
server) and configDir (the CLAUDE_CONFIG_DIR of the module that wrote it, or null).
"""
import errno
import fcntl
import json
import os
import pty
import queue
import re
import select
import shlex
import signal
import subprocess
import sys
import termios
import threading
import time
import tty

ASK = b"\x1b]7771;space\x07"
SAID = re.compile(rb"\x1b\]7771;([a-z]+)\x07")
TITLE = re.compile(rb"\x1b\][012];[^\x07\x1b]*(?:\x07|\x1b\\)")
# The start of one of those two, cut at the end of a read.
CUT = re.compile(rb"\x1b(?:\](?:(?:7771|[012])(?:;[^\x07\x1b]{0,1024}\x1b?)?|7(?:7(?:7)?)?)?)?\Z")
CUT_HOLD = 0.05
# What the terminal says by itself (focus, mouse, answers to queries): no key of the user's.
REPORT = re.compile(rb"\x1b(?:\[[IO<M?>]|\]|P)")
PASTE_START = b"\x1b[200~"
PASTE_END = b"\x1b[201~"
# Esc and Ctrl+C, plain or as the extended keys a home server asks the terminal for.
CANCEL = (b"\x1b", b"\x03", b"\x1b[27u", b"\x1b[99;5u", b"\x1b[27;5;99~")

PAUSE = 0.5  # a Space this long after the last key may start a dictation
ARM_WINDOW = 2.0  # how long the remote's « start » answers a typed Space
REPEAT_GAP = 0.12  # two Spaces closer than this are one key held
PUMP = 0.03  # the engine's key held down: a Space this often
SETTLE_MIN, SETTLE_STABLE, SETTLE_EMPTY, SETTLE_MAX = 0.35, 0.3, 1.5, 10.0
IDLE_LIMIT, TOTAL_LIMIT = 60.0, 600.0  # as the CLI's tap mode: no new word, and in all
READY_MAX = 40.0
NOTICE = 3.0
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
    for key in ("tmux", "cli", "dir", "off", "socket"):
        if not isinstance(raw.get(key), str) or not raw[key]:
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
    tools = all(os.access(config[key], os.X_OK) for key in ("tmux", "cli"))
    return tools and voice_settings(config)["enabled"] and not os.path.exists(config["off"])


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
        self.queued = []

    def feed(self, chunk, now):
        if REPORT.match(chunk):
            return [("remote", chunk)]
        if self.pasting or PASTE_START in chunk:
            self.pasting = chunk.rfind(PASTE_END) <= chunk.rfind(PASTE_START)
            self.last_key = now
            return [("remote", chunk)]
        if self.state != "idle" and chunk in CANCEL:
            self.state, self.stop_at, self.queued = "idle", None, []
            return [("cancel",)]
        if self.state == "transcribing":
            self.queued.append(chunk)
            return []
        if self.state == "recording":
            if chunk == b" ":
                gap, self.last_space = now - self.last_space, now
                # A tap stops, unless a repeat follows at once: then the key is only held.
                self.stop_at = now + REPEAT_GAP if gap >= REPEAT_GAP else None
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
        self.state, self.stop_at = "recording", None
        return [("start",)]

    def stop(self):
        self.state, self.stop_at = "transcribing", None
        return [("stop",)]

    def tick(self, now):
        return self.stop() if self.stop_at is not None and now >= self.stop_at else []

    def done(self, now):
        """The dictation is over: what was typed meanwhile, as typed."""
        self.state, queued, self.queued = "idle", self.queued, []
        self.last_key = now
        return [action for chunk in queued for action in self.feed(chunk, now)]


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

def input_line(screen):
    """(text, dimmed text, whether the level bar shows) of the prompt of `capture-pane -p -e`."""
    lines = screen.split("\n")
    starts = [i for i, line in enumerate(lines) if SGR.sub("", line).lstrip().startswith("❯")]
    if not starts:
        return "", "", False
    texts, dims, level = [], [], False
    for k, line in enumerate(lines[starts[-1]:]):
        shown = SGR.sub("", line).strip()
        if k and (not shown or shown.startswith("─")):
            break
        text, dim = split_dim(line)
        if k == 0:
            text = text.lstrip()[1:]
        text, dim = text.replace("\xa0", " ").strip(), dim.replace("\xa0", " ").strip()
        if text and text[-1] in LEVELS:
            text, level = text.rstrip(LEVELS).strip(), True
        texts.append(text)
        dims.append(dim)
    return " ".join(t for t in texts if t), " ".join(d for d in dims if d), level


def split_dim(line):
    """A styled line as (normal text, dimmed text)."""
    normal, dimmed, dim, at = [], [], False, 0
    for match in SGR.finditer(line):
        (dimmed if dim else normal).append(line[at: match.start()])
        at = match.end()
        if match.group(1) is None:
            continue
        codes = match.group(1).split(";")
        i = 0
        while i < len(codes):
            if codes[i] in ("38", "48"):  # a colour: its own figures say nothing of dim
                i += 3 if codes[i + 1: i + 2] == ["5"] else 5
                continue
            if codes[i] in ("", "0", "22"):
                dim = False
            elif codes[i] == "2":
                dim = True
            i += 1
    (dimmed if dim else normal).append(line[at:])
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

    def ensure(self, stop):
        """Whether the engine shows its prompt, started if it is not running."""
        if self.tmux("has-session", "-t", "engine").returncode != 0:
            os.makedirs(self.home, exist_ok=True)
            line = " ".join(shlex.quote(word) for word in self.command())
            self.tmux("new-session", "-d", "-s", "engine", "-x", "500", "-y", "30", "-c", self.home, line)
            self.tmux("set-option", "-t", "engine", "window-size", "manual")
        end = time.monotonic() + READY_MAX
        while time.monotonic() < end and not stop.is_set():
            screen = SGR.sub("", self.capture())
            if "trust this folder" in screen.lower():
                self.tmux("send-keys", "-t", "engine", "Enter")  # the engine's own empty directory
            elif any(line.lstrip().startswith("❯") for line in screen.split("\n")):
                return True
            time.sleep(0.2)
        return False

    def kill(self):
        self.tmux("kill-server")

    def dictate(self, stop, cancel, post):
        """Records while `stop` is not set, then returns the text, or None when cancelled."""
        if not self.ensure(stop):
            if cancel.is_set():
                return None
            if stop.is_set():
                return ""
            raise RuntimeError("the engine showed no prompt")
        self.tmux("send-keys", "-t", "engine", "C-u")
        time.sleep(0.05)
        typed, hint, _ = input_line(self.capture())
        placeholder = "" if typed else hint
        keys = subprocess.Popen([self.config["tmux"], "-L", self.config["socket"], "-C", "attach", "-t", "engine"],
                                env=self.env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL)
        try:
            started = changed = look = time.monotonic()
            heard, listening, limited = None, False, False
            while not stop.is_set():
                keys.stdin.write(b"send-keys -t engine Space\n")
                keys.stdin.flush()
                now = time.monotonic()
                if now >= look:
                    look = now + (0.5 if listening else 0.15)
                    text, dim, level = input_line(self.capture())
                    if level and not listening:
                        listening = True
                        post("listening")
                    if (text, dim) != heard:
                        heard, changed = (text, dim), now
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
        text = self.settle(placeholder, cancel)
        self.tmux("send-keys", "-t", "engine", "C-u")
        return None if cancel.is_set() else text

    def settle(self, placeholder, cancel):
        released = since = time.monotonic()
        last, text = None, ""
        while time.monotonic() - released < SETTLE_MAX and not cancel.is_set():
            time.sleep(0.1)
            text, dim, level = input_line(self.capture())
            now = time.monotonic()
            if text != last or level or (dim and dim != placeholder and not dim.startswith('Try "')):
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
    remote_relay = False
    off_seen = False

    def may_ask():
        nonlocal off_seen
        off = os.path.exists(config["off"])
        if off and not off_seen:
            engine.kill()
        off_seen = off
        return remote_relay and not off

    keys = Keys(may_ask)
    current = None  # the dictation whose events count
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
        to_term.extend(b"\x1b]0;" + label.encode() + b"\x07")

    def untitle():
        nonlocal titled, notice_until
        notice_until = None
        if titled:
            to_term.extend(b"\x1b[23;0t" + (output.title or b""))
            titled = False

    def notice(label):
        nonlocal notice_until
        title("voice: " + label)
        notice_until = time.monotonic() + NOTICE

    def apply(actions):
        nonlocal current, number, notice_until
        for action in actions:
            if action[0] == "remote":
                to_child.extend(action[1])
            elif action[0] == "ask":
                to_child.extend(ASK)
            elif action[0] == "start":
                number += 1
                notice_until = None
                title("voice: starting…")
                current = Dictation(engine, number, post)
            elif action[0] == "stop":
                title("voice: transcribing…")
                current.end(cancel=False)
            else:
                current.end(cancel=True)
                current = None
                untitle()

    reading = child_open = True
    try:
        while child_open or to_term:
            now = time.monotonic()
            waits = [at for at in (keys.stop_at, notice_until, cut_until) if at is not None]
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
                    to_term.extend(output.flush())
                elif data:
                    shown, said = output.feed(data, titled)
                    to_term.extend(shown)
                    cut_until = now + CUT_HOLD if output.held else None
                    for word in said:
                        if word == "ready":
                            remote_relay = True
                        elif word == "start":
                            apply(keys.start_said(now))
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
                    elif current is None or which != current.number:
                        continue
                    elif kind == "listening":
                        title("● REC (Space: stop, Esc: cancel)")
                    elif kind == "limit":
                        if keys.state == "recording":
                            apply(keys.stop())
                    else:
                        current = None
                        untitle()
                        if kind == "failed":
                            notice(value)
                        elif value:
                            enter = b"\r" if submits(value, settings["mode"], settings["auto"]) else b""
                            to_child.extend(PASTE_START + value.encode() + PASTE_END + enter)
                        elif value is not None:
                            notice("nothing heard")
                        apply(keys.done(now))
            apply(keys.tick(now))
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
            return 0 if usable(load_config(args[1])) else 1
        except (OSError, ValueError):
            return 1
    if len(args) < 3 or args[0] != "run":
        sys.stderr.write(__doc__)
        return 2
    command = args[2:]
    try:
        config = load_config(args[1])
        passing = os.isatty(0) and usable(config)
    except (OSError, ValueError):
        passing = False
    if not passing:
        os.execvp(command[0], command)
    return run(config, command)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
