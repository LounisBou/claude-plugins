#!/usr/bin/env python3
"""This Mac's voice relay (hooks/voice_view.py) and the question it asks the view's remote relay
(hooks/view-relay.ts): its rules alone, then a whole view with no ssh, a tmux server of its own for
the remote, a stand-in pane that draws a prompt box, and a stand-in for the engine that records
nothing. No microphone and no claude.

usage: voice_view_test.py <plugin root>
"""
import fcntl
import json
import os
import pty
import queue
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = os.path.abspath(sys.argv.pop(1) if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(__file__)))
sys.path.insert(0, os.path.join(ROOT, "hooks"))
import voice_view as vv  # noqa: E402

SAID = "bonjour le monde ceci est un essai"

ENGINE = r'''#!%(python)s
# Stands in for the hidden CLI in hold mode: Spaces held record, a release gives a transcript.
import json, os, select, sys, time, tty
open(%(argv)r, "w").write(json.dumps(sys.argv[1:]))
tty.setraw(0)
text, state, run, last = "", "idle", 0, 0.0
def draw():
    line = "❯\xa0" + (text or "\x1b[2mTry \"stub\"\x1b[0m")
    if state == "rec":
        line = "❯\xa0" + text + "▁"
    os.write(1, ("\x1b[H\x1b[2J" + "─" * 20 + "\r\n" + line + "\r\n" + "─" * 20).encode())
draw()
while True:
    wait = max(0, last + 0.25 - time.time()) if state != "idle" else None
    if not select.select([0], [], [], wait)[0]:
        if state == "rec":
            text += %(said)r
        state = "idle"
        draw()
        continue
    for byte in os.read(0, 1024):
        if byte == 32:
            run = run + 1 if time.time() - last < 0.12 else 1
            last = time.time()
            if run >= 5:
                state = "rec"
            elif state == "idle":
                state = "warm"
        elif byte in (21, 27):
            text, state, run = "", "idle", 0
    draw()
'''

PANE = r'''# The remote's program: a prompt box as the CLI draws it, every byte read logged. Ctrl+G opens a
# question with no box, and closes it.
import os, sys, tty
tty.setraw(0)
log = open(sys.argv[1], "ab", buffering=0)
text, dialog = "", False
def draw():
    out = "\x1b[?2004h\x1b[H\x1b[2J remote\r\n"
    if dialog:
        out += "❯ 1. Yes\r\n  2. No"
    else:
        shown = text.replace("\r", "")
        out += "─" * 30 + "\r\n\x1b[38;5;246m❯\xa0\x1b[39m" + (shown or "\x1b[2mTry this\x1b[0m")
        out += "\r\n" + "─" * 30 + "\x1b[3;%%dH" %% (3 + len(shown))
    os.write(1, out.encode())
draw()
while True:
    data = os.read(0, 4096)
    if not data:
        break
    log.write(data)
    plain = data.replace(b"\x1b[200~", b"").replace(b"\x1b[201~", b"")
    if plain == b"\x07" or plain == b"\x1b[103;5u":
        dialog = not dialog
    elif plain.endswith(b"\r"):
        text = ""
    elif plain == b"\x7f":
        text = text[:-1]
    elif not plain.startswith(b"\x1b"):
        text += plain.decode("utf-8", "replace")
    draw()
'''


class Rules(unittest.TestCase):
    def keys(self, may=True):
        return vv.Keys(lambda: may)

    def test_a_remote_alone_never_opens_the_microphone(self):
        keys = self.keys()
        self.assertEqual(keys.start_said(10.0), [])
        self.assertEqual(keys.feed(b" ", 10.0), [("ask",)])
        self.assertEqual(keys.start_said(10.0 + vv.ARM_WINDOW + 0.1), [])
        self.assertEqual(keys.start_said(10.1), [], "the question is spent by its first answer")
        keys.feed(b" ", 20.0)
        keys.feed(b"a", 20.1)
        self.assertEqual(keys.start_said(20.2), [], "a key typed since withdraws the question")
        keys.feed(b" ", 30.0)
        self.assertEqual(keys.start_said(30.1), [("start",)])
        self.assertEqual(keys.start_said(30.2), [])

    def test_a_typed_sentence_asks_nothing_and_a_terminal_report_is_no_key(self):
        keys = self.keys()
        keys.feed(b"a", 1.0)
        self.assertEqual(keys.feed(b" ", 1.2), [("remote", b" ")])
        keys.feed(b"b", 1.3)
        self.assertEqual(keys.feed(b"\x1b[I", 5.0), [("remote", b"\x1b[I")])
        self.assertEqual(keys.feed(b" ", 5.1), [("ask",)])
        self.assertEqual(self.keys(may=False).feed(b" ", 1.0), [("remote", b" ")])

    def test_a_paste_passes_whole_whatever_its_chunks(self):
        keys = self.keys()
        for chunk in (b"\x1b[200~a", b" ", b"b\x1b[201~"):
            self.assertEqual(keys.feed(chunk, 9.0), [("remote", chunk)])
        self.assertFalse(keys.pasting)

    def test_a_tap_stops_a_held_key_does_not(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.05)
        for at in (1.5, 1.53, 1.56):  # the starting key still held: its first repeat looks like a tap
            self.assertEqual(keys.feed(b" ", at), [])
        self.assertEqual(keys.tick(2.0), [])
        self.assertEqual(keys.feed(b"x", 2.1), [], "a key typed while recording is dropped")
        keys.feed(b" ", 3.0)
        self.assertEqual(keys.tick(3.0 + vv.REPEAT_GAP), [("stop",)])
        keys.feed(b"o", 3.2)
        self.assertEqual(keys.done(4.0), [("remote", b"o")], "typed while transcribing: given after")

    def test_escape_cancels_in_both_encodings_while_recording_and_transcribing(self):
        for cancel in (b"\x1b", b"\x1b[27u", b"\x1b[27;5;99~"):
            keys = self.keys()
            keys.feed(b" ", 1.0)
            keys.start_said(1.0)
            keys.stop()
            self.assertEqual(keys.feed(cancel, 2.0), [("cancel",)])
            self.assertEqual(keys.state, "idle")

    def test_the_relay_words_are_taken_out_and_titles_kept_back_while_ours_shows(self):
        out = vv.Output()
        first, said = out.feed(b"a\x1b]7771;re", False)
        self.assertEqual((first, said), (b"a", []))
        self.assertEqual(out.feed(b"ady\x07b\x1b]0;t\x07", False), (b"b\x1b]0;t\x07", ["ready"]))
        self.assertEqual(out.feed(b"c\x1b]2;busy\x1b\\d", True), (b"cd", []))
        self.assertEqual(out.title, b"\x1b]2;busy\x1b\\")
        self.assertEqual(out.feed(b"e\x1b", False), (b"e", []))
        self.assertEqual(out.flush(), b"\x1b")
        self.assertEqual(out.feed(b"\x1b]52;c;QQ==\x07", True), (b"\x1b]52;c;QQ==\x07", []))

    def test_the_input_line_is_read_by_its_dimming_not_its_colour(self):
        screen = "─" * 9 + "\n\x1b[38;5;2m❯\xa0one\x1b[39m two\x1b[2m three\x1b[0m▃\n" + "─" * 9
        self.assertEqual(vv.input_line(screen), ("one two", "three", True))
        self.assertEqual(vv.input_line("no prompt"), ("", "", False))

    def test_a_dictation_is_sent_as_the_cli_sends_it(self):
        self.assertTrue(vv.submits("un deux trois", "tap", False))
        self.assertFalse(vv.submits("un deux", "tap", False))
        self.assertFalse(vv.submits("un deux trois", "hold", False))


TEMPORARY = []


class Home:
    """A directory of its own: the operator's settings, the relay's configuration, the stand-ins."""

    def __init__(self, voice=True):
        self.dir = tempfile.mkdtemp(prefix="vv")  # short: it holds tmux sockets
        self.argv = os.path.join(self.dir, "argv.json")
        self.off = os.path.join(self.dir, "voice-off")
        with open(os.path.join(self.dir, "settings.json"), "w") as handle:
            json.dump({"voice": {"enabled": voice, "mode": "tap"}, "language": "french"}, handle)
        engine = os.path.join(self.dir, "claude")
        with open(engine, "w", encoding="utf-8") as handle:
            handle.write(ENGINE % {"python": sys.executable, "argv": self.argv, "said": SAID})
        os.chmod(engine, 0o755)
        TEMPORARY.append(self.dir)
        self.socket = "vvengine-%d" % os.getpid()
        self.config = os.path.join(self.dir, "voice.json")
        with open(self.config, "w") as handle:
            json.dump({"version": 1, "tmux": shutil.which("tmux"), "claude": engine, "dir": self.dir + "/voice",
                       "off": self.off, "socket": self.socket, "configDir": self.dir}, handle)
        self.env = dict(os.environ, TERM="xterm-256color", TMUX_TMPDIR=self.dir)
        for name in ("TMUX", "TMUX_PANE"):
            self.env.pop(name, None)

    def tmux(self, socket, *args):
        return subprocess.run(["tmux", "-L", socket, *args], env=self.env, capture_output=True, check=False)


class Program(unittest.TestCase):
    def tearDown(self):
        while TEMPORARY:
            shutil.rmtree(TEMPORARY.pop(), ignore_errors=True)

    def run_relay(self, home, *args):
        return subprocess.run([sys.executable, os.path.join(ROOT, "hooks", "voice_view.py"), *args],
                              env=home.env, capture_output=True, check=False)

    def test_a_view_dictates_only_where_voice_is_on_and_not_switched_off(self):
        home = Home()
        self.assertEqual(self.run_relay(home, "check", home.config).returncode, 0)
        open(home.off, "w").close()
        self.assertEqual(self.run_relay(home, "check", home.config).returncode, 1)
        self.assertEqual(self.run_relay(home, "check", home.config + ".none").returncode, 1)
        silent = Home(voice=False)
        self.assertEqual(self.run_relay(silent, "check", silent.config).returncode, 1)
        self.assertEqual(self.run_relay(home, "nothing").returncode, 2)

    def test_with_no_terminal_or_no_configuration_the_command_runs_alone(self):
        home = Home()
        for config in (home.config, home.config + ".none"):
            ran = self.run_relay(home, "run", config, "sh", "-c", "echo alone; exit 7")
            self.assertEqual((ran.returncode, ran.stdout), (7, b"alone\n"))


@unittest.skipUnless(shutil.which("tmux"), "needs tmux")
class Failures(unittest.TestCase):
    def setUp(self):
        self.home = Home()
        os.makedirs(self.home.dir + "/voice")
        before = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(before)))
        os.environ.clear()
        os.environ.update(self.home.env)
        self.engine = vv.Engine(vv.load_config(self.home.config))
        self.addCleanup(shutil.rmtree, self.home.dir, True)
        self.addCleanup(self.engine.kill)

    def said(self, limit):
        events = queue.Queue()
        ready, vv.READY_MAX = vv.READY_MAX, limit
        try:
            vv.Dictation(self.engine, 1, lambda *event: events.put(event)).thread.join(15)
        finally:
            vv.READY_MAX = ready
        return events.get_nowait()

    def test_an_engine_with_no_prompt_is_said_and_one_busy_in_another_view_is_left(self):
        with open(self.home.dir + "/claude", "w") as handle:
            handle.write("#!/bin/sh\nexec sleep 30\n")
        self.assertEqual(self.said(1.0), ("failed", 1, "the engine showed no prompt"))
        with open(self.home.dir + "/voice/dictation.lock", "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            self.assertEqual(self.said(1.0), ("failed", 1, "busy in another view"))


@unittest.skipUnless(shutil.which("tmux") and shutil.which("node"), "needs tmux and node")
class View(unittest.TestCase):
    """One view from end to end, its steps in order on one connection."""

    def setUp(self):
        self.home = Home()
        self.remote = "vvhome-%d" % os.getpid()
        self.log = os.path.join(self.home.dir, "pane.log")
        pane = os.path.join(self.home.dir, "pane.py")
        with open(pane, "w", encoding="utf-8") as handle:
            handle.write(PANE.replace("%%", "%"))
        open(self.log, "wb").close()
        line = subprocess.check_output(
            ["node", "--experimental-strip-types", "--no-warnings", "-e",
             "import('%s/hooks/remote-view.ts').then(m => console.log(m.viewCommand('%s')))" % (ROOT, self.remote)],
            text=True).strip()
        inner = line[len('zsh -lc "'):-1].replace('\\"', '"')
        self.home.tmux(self.remote, "-f", os.path.join(ROOT, "skills/iterm-agents/tmux/home.conf"), "new-session",
                       "-d", "-s", "home", "-x", "80", "-y", "20", "%s %s %s" % (sys.executable, pane, self.log))
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.execve(sys.executable, [sys.executable, os.path.join(ROOT, "hooks", "voice_view.py"), "run",
                                       self.home.config, "sh", "-c", inner], self.home.env)
        self.seen = b""
        self.until(lambda: b"remote" in self.seen)
        self.pause(1.0)

    def tearDown(self):
        self.home.tmux(self.remote, "kill-server")
        self.home.tmux(self.home.socket, "kill-server")
        shutil.rmtree(self.home.dir, ignore_errors=True)

    def pause(self, seconds=0.8):
        end = time.time() + seconds
        while time.time() < end:
            if select.select([self.fd], [], [], 0.05)[0]:
                try:
                    data = os.read(self.fd, 65536)
                except OSError:
                    return
                self.seen += data

    def until(self, done, limit=20.0):
        end = time.time() + limit
        while not done():
            self.assertLess(time.time(), end, "not seen: %r" % self.seen[-600:])
            self.pause(0.1)

    def type(self, data, then=0.05):
        os.write(self.fd, data)
        self.pause(then)

    def logged(self):
        with open(self.log, "rb") as handle:
            return handle.read()

    def given(self):
        data = self.logged()
        open(self.log, "wb").close()
        return data

    def engine_runs(self):
        return self.home.tmux(self.home.socket, "has-session", "-t", "engine").returncode == 0

    def dictate(self):
        self.seen = b""
        self.type(b" ")
        self.until(lambda: "● REC".encode() in self.seen)

    def test_a_view(self):
        for key in (b"a", b"b", b" ", b"c"):
            self.type(key)
        self.pause()
        self.assertEqual(self.given(), b"ab c")
        self.type(b" ", 0.8)
        self.assertEqual(self.given(), b" ", "a Space after a pause on a line not empty is typed")
        self.assertFalse(self.engine_runs(), "no engine before the first dictation")

        for _ in range(5):
            self.type(b"\x7f")
        self.pause()
        self.given()
        self.dictate()
        with open(self.home.argv) as handle:
            argv = json.load(handle)
        self.assertEqual(argv[:2], ["--safe-mode", "--strict-mcp-config"])
        self.assertEqual(json.loads(argv[3]), {
            "disableAllHooks": True, "remoteControlAtStartup": False, "language": "french",
            "voice": {"enabled": True, "mode": "hold", "autoSubmit": False}})
        self.type(b"typed while recording", 0.5)
        self.type(b" ")
        self.until(lambda: SAID.encode() in self.logged())
        self.pause()
        self.assertEqual(self.given().replace(b"\x1b[13u", b"\r"), b"\x1b[200~" + SAID.encode() + b"\x1b[201~\r",
                         "the text alone is given, sent as in tap mode: neither Space, nor what was typed")

        self.pause()
        self.dictate()
        self.type(b"\x1b", 2.5)
        self.assertEqual(self.given(), b"", "a cancelled dictation gives nothing")

        self.type(b"\x07", 0.8)
        self.given()
        self.type(b" ", 0.8)
        self.assertEqual(self.given(), b" ", "with a question open the Space is the question's")
        self.type(b"\x07", 0.8)
        self.given()

        for _ in range(3):
            self.type(b"\x7f")
        open(self.home.off, "w").close()
        self.pause()
        self.given()
        self.type(b" ", 0.8)
        self.assertEqual(self.given(), b" ", "switched off, the Space is typed")
        self.assertFalse(self.engine_runs(), "switched off, the engine is ended")
        os.remove(self.home.off)

        self.type(b"\x7f", 0.8)
        self.dictate()
        self.type(b"\x1b", 1.0)
        self.assertTrue(self.engine_runs())
        os.kill(self.pid, 1)  # the tab closed
        self.pause(3.0)
        os.waitpid(self.pid, 0)
        self.assertFalse(self.engine_runs(), "the last relayed view takes the engine with it")


if __name__ == "__main__":
    unittest.main()
