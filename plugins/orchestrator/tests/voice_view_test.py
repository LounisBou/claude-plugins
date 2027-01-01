#!/usr/bin/env python3
"""This Mac's voice relay (hooks/voice_view.py) and the question it asks the view's remote relay
(hooks/view-relay.ts): its rules alone, then a whole view with no ssh, a tmux server of its own for
the remote, a stand-in pane that draws a prompt box, and a stand-in for the engine that records
nothing. No microphone and no host CLI.

usage: voice_view_test.py <plugin root>
"""
import fcntl
import json
import os
import pty
import queue
import re
import select
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

ROOT = os.path.abspath(sys.argv.pop(1) if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(__file__)))
sys.path.insert(0, os.path.join(ROOT, "hooks"))
import voice_view as vv  # noqa: E402

SAID = "bonjour le monde ceci est un essai"
HEARD = "bonjour le"  # what the engine's box holds, dimmed, while it records

ENGINE = r'''#!%(python)s
# Stands in for the hidden CLI in hold mode: Spaces held record, the words it hears dimmed, and a release gives a
# transcript.
import json, os, select, sys, time, tty
open(%(argv)r, "w").write(json.dumps(sys.argv[1:]))
tty.setraw(0)
text, state, run, last = "", "idle", 0, 0.0
def draw():
    line = "❯\xa0" + (text or "\x1b[2mTry \"stub\"\x1b[0m")
    if state == "rec":
        line = "❯\xa0" + text + "\x1b[2m" + %(heard)r + "\x1b[0m▁"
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

FAULTY = r'''#!%(python)s
# An engine that never shows its level bar: one screen, then another once a Space comes.
import os, tty
tty.setraw(0)
def draw(screen):
    os.write(1, ("\x1b[H\x1b[2J" + screen).encode())
draw(%(screen)r)
while True:
    data = os.read(0, 1024)
    if not data:
        break
    if b"\x15" in data:
        draw(%(screen)r)
    elif b" " in data:
        draw(%(spaced)r)
'''


TRUST = r'''#!%(python)s
# The CLI's question on a new directory, « No » offered first: Enter there ends the program.
import os, tty
tty.setraw(0)
yes = False
def draw(screen):
    os.write(1, ("\x1b[H\x1b[2J" + screen).encode())
def asked():
    first, second = ("  ", "❯ ") if yes else ("❯ ", "  ")
    draw("Quick safety check\r\n " + first + "No, exit\r\n " + second + "Yes, I trust this folder")
asked()
while True:
    data = os.read(0, 1024)
    if not data or (b"\r" in data and not yes):
        break
    if b"\x1b[B" in data:
        yes = not yes  # a list of two, which wraps
        asked()
    elif b"\r" in data:
        draw(%(box)r)
        break
while True:
    if not os.read(0, 1024):
        break
'''


DEAF = r'''#!%(python)s
# A tmux whose client reads nothing, and whose screen is an empty prompt box.
import sys, time, tty
if "display-message" in sys.argv:
    sys.stdout.buffer.write("\n".join(["%%1 0 2 1", "\u2500" * 20, "\u276f\xa0", "\u2500" * 20]).encode())
else:
    tty.setraw(0)
    time.sleep(60)
'''


# What a terminal says by itself, one of each form.
REPORTS = (b"\x1b[I", b"\x1b[<35;10;10M", b"\x1b[M !!", b"\x1b[?64;1;2c", b"\x1b[>64;2500;0c", b"\x1b[?2026;2$y",
           b"\x1b]11;rgb:0/0/0\x1b\\", b"\x1b]10;rgb:f/f/f\x07", b"\x1bP>|iTerm2 3\x1b\\")


def boxed(text, below=""):
    return "─" * 20 + "\r\n❯\xa0" + text + "\r\n" + "─" * 20 + below


SILENT = r'''# A remote that takes the question and never says what its prompt holds afterwards, or, given a
# delay, says « empty » that long after the first time it is asked.
import os, select, sys, time, tty
tty.setraw(0)
log = open(sys.argv[1], "ab", buffering=0)
late, due = float(sys.argv[2]) if len(sys.argv) > 2 else None, None
os.write(1, b"\x1b]7771;ready\x07 remote")
while True:
    if not select.select([0], [], [], None if due is None else max(0.0, due - time.time()))[0]:
        os.write(1, b"\x1b]7771;empty\x07")
        late = due = None
        continue
    data = os.read(0, 4096)
    if not data:
        break
    log.write(data)
    if b"\x1b]7771;space\x07" in data:
        os.write(1, b"\x1b]7771;start\x07")
    if b"\x1b]7771;check\x07" in data and late is not None and due is None:
        due = time.time() + late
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
        # With a file beside the log, the CLI draws its own cursor, on the hint's first letter.
        drawn = os.path.exists(sys.argv[1] + ".drawn")
        hint = "\x1b[7mT\x1b[0;2mry this\x1b[0m" if drawn else "\x1b[2mTry this\x1b[0m"
        out += "─" * 30 + "\r\n\x1b[38;5;246m❯\xa0\x1b[39m" + (shown or hint)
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
        later = 9.0 + vv.PAUSE + 0.1  # long enough after the paste's start for a typed Space to ask
        for at, chunk in ((9.0, b"\x1b[200~a"), (later, b" "), (later, b"b\x1b[20")):
            self.assertEqual(keys.feed(chunk, at), [("remote", chunk)])
            self.assertTrue(keys.pasting)
        self.assertEqual(keys.feed(b"1~", later), [("remote", b"1~")])
        self.assertFalse(keys.pasting)
        self.assertEqual(keys.feed(b" ", 20.0), [("ask",)])

    def test_a_tap_stops_a_held_key_does_not(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.05)
        keys.heard = True  # the engine records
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

    def test_a_cursor_the_cli_draws_on_its_hint_is_no_typed_text(self):
        # Rows as the CLI draws them where it draws its own cursor.
        row = "─" * 9 + "\n\x1b[39m❯\xa0%s\n" + "─" * 9
        self.assertEqual(vv.input_line(row % '\x1b[7mT\x1b[0;2mry "edit"\x1b[0m'), ("", 'Try "edit"', False))
        self.assertEqual(vv.input_line(row % "\x1b[7ma\x1b[0mbc"), ("abc", "", False))

    def test_a_menu_has_no_input_line(self):
        menu = "❯ 1. Account with subscription\n  2. Console account"
        for screen in ("Choose how to log in\n" + menu, "─" * 9 + "\n" + menu + "\n" + "─" * 9):
            self.assertEqual(vv.input_line(screen), ("", "", False))

    def test_keys_typed_before_anything_records_are_given_back(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.0)
        typed = (b"l", b"s", b" ", b"\r")
        for at, key in zip((1.1, 1.2, 1.5, 1.6), typed):
            self.assertEqual(keys.feed(key, at), [])
        self.assertEqual(keys.tick(2.0), [], "that Space is one of them, no stop")
        self.assertEqual(keys.done(3.0), [("remote", key) for key in typed])
        keys.feed(b" ", 10.0)
        keys.start_said(10.0)
        keys.feed(b"x", 10.1)
        self.assertEqual(keys.feed(b"\x1b", 10.2), [("cancel",), ("remote", b"x")], "given up on before it records")

    def test_a_cancel_after_the_recording_began_gives_back_the_keys_typed_before_it(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.0)
        keys.feed(b"x", 1.1)
        keys.heard = True  # the engine records
        self.assertEqual(keys.feed(b"\x1b", 2.0), [("cancel",), ("remote", b"x")])

    def test_what_is_read_with_a_terminal_report_follows_the_rules(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.0)
        for report, typed in ((b"\x1b[I", b"\r"), (b"\x1b[<35;10;10M", b"\r"), (b"\x1b[I", b"\x1b[200~xyz\x1b[201~")):
            self.assertEqual(keys.feed(report + typed, 1.1), [("remote", report)])
        self.assertEqual(keys.done(1.2), [("remote", b"\r"), ("remote", b"\r")])
        for report in (b"\x1b[?64;1;2c", b"\x1b[?2026;2$y", b"\x1b]11;rgb:0/0/0\x07", b"\x1bP>|iTerm2\x1b\\", b"\x1b[M !!"):
            self.assertEqual(keys.feed(report, 2.0), [("remote", report)])

    def dictating(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.0)
        return keys

    def test_a_report_cut_by_a_read_during_a_dictation_never_reaches_the_view(self):
        for report in REPORTS:
            for at in range(1, len(report)):  # right after its ESC, and inside its end, included
                for between in (None, "heard", "stop", "done"):  # what happens between the two reads
                    keys = self.dictating()
                    got = keys.feed(report[:at], 1.1)
                    if between == "heard":
                        keys.heard = True
                    elif between:
                        got += getattr(keys, between)(*([] if between == "stop" else [1.1]))
                    got += keys.feed(report[at:], 1.1) + keys.done(1.2)
                    self.assertEqual([a for a in got if a[0] == "remote"], [], (report, at, between))
        for read in (b"x", b"\x1b[200~p\x1b[201~"):  # a report cut after something else in the same read
            keys = self.dictating()
            got = keys.feed(read + b"\x1b[<35;1", 1.1) + keys.feed(b"0;10M", 1.1) + keys.done(1.2)
            self.assertEqual(got, [("remote", b"x")] if read == b"x" else [], read)

    def test_a_lone_escape_cancels_at_once_and_what_only_looks_cut_is_kept(self):
        keys = self.dictating()
        self.assertEqual(keys.feed(b"\x1b", 1.1), [("cancel",)])
        self.assertEqual(keys.feed(b"[", 1.5), [("remote", b"[")], "typed later than a report's rest")
        keys = self.dictating()
        keys.feed(b"\x1b", 1.1)
        self.assertEqual(keys.feed(b"a", 1.1), [("remote", b"a")])
        keys = self.dictating()
        keys.feed(b"\x1b[", 1.1)  # an arrow the read cut
        keys.feed(b"A", 1.1)
        self.assertEqual(keys.done(1.2), [("remote", b"\x1b[A")])

    def test_typing_after_the_escape_that_cancels_is_never_swallowed(self):
        # Key by key, then in one read: each could begin as a report does.
        for reads in ([bytes([c]) for c in b"Please"], [b"[", b"x", b"]"], [b"]", b"a"], [b"[OK]"]):
            keys = self.dictating()
            keys.feed(b"\x1b", 2.0)
            got = [action for i, read in enumerate(reads) for action in keys.feed(read, 2.05 + 0.05 * i)]
            self.assertEqual(got, [("remote", read) for read in reads])

    def test_a_report_s_end_read_with_a_key_after_the_escape_goes_without_the_key(self):
        for end in (b"[<35;10;10M", b"[<0;10;10m", b"[>0;95;0c", b"[?64;1;2c", b"[?2026;2$y",
                    b"]10;rgb:ff/ff/ff\x07", b"]11;rgb:00/00/00\x1b\\"):
            for typed in (b"\r", b"a", b"[OK]"):
                keys = self.dictating()
                keys.feed(b"\x1b", 2.0)
                self.assertEqual(keys.feed(end + typed, 2.01), [("remote", typed)], (end, typed))

    def test_a_paste_during_a_dictation_overtakes_no_key_set_aside(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.0)
        keys.feed(b"f", 1.1)
        self.assertEqual(keys.feed(b"\x1b[200~x", 1.2), [])
        self.assertEqual(keys.done(1.3), [("remote", b"f")])
        self.assertEqual(keys.feed(b"y\r\x1b[201~", 1.4), [], "its end, read after the dictation, is dropped with it")
        paste = b"\x1b[200~z\x1b[201~"
        self.assertEqual(keys.feed(paste, 1.5), [("remote", paste)])

    def test_a_key_typed_at_once_after_the_tap_that_stops_is_kept(self):
        keys = self.keys()
        self.assertEqual(keys.feed(b" ", 10.0), [("ask",)])
        self.assertEqual(keys.start_said(10.1), [("start",)])
        keys.heard = True
        self.assertEqual(keys.feed(b"y", 11.0), [], "a key while it records is none of the text")
        self.assertEqual(keys.feed(b" ", 12.0), [])
        self.assertEqual(keys.feed(b"z", 12.05), [("stop",)], "a held Space is followed by a Space alone")
        self.assertEqual(keys.tick(12.2), [], "stopped once")
        self.assertEqual(keys.done(13.0), [("remote", b"z")])

    def test_a_dictation_that_ends_as_it_is_tapped_leaves_no_stop_behind(self):
        keys = self.keys()
        keys.feed(b" ", 1.0)
        keys.start_said(1.0)
        keys.feed(b" ", 3.0)
        keys.done(3.05)
        self.assertEqual(keys.tick(3.0 + vv.REPEAT_GAP), [])

    def test_an_engine_that_cannot_be_ended_ends_no_view(self):
        vv.Engine({"dir": "/nonexistent", "tmux": "/nonexistent/tmux", "socket": "none"}).kill()

    def test_the_words_heard_are_the_box_s_without_its_hint_and_their_end_where_too_long(self):
        self.assertEqual(vv.spoken("bonjour", "le monde", "a hint"), "bonjour le monde")
        self.assertEqual(vv.spoken("", "a hint", "a hint"), "")
        self.assertEqual(vv.spoken("bonjour", 'Try "fix the bug"', ""), "bonjour")
        self.assertEqual(vv.last_words("un deux trois", 20), "un deux trois")
        self.assertEqual(vv.last_words("un deux trois quatre", 12), "…quatre")
        self.assertEqual(vv.last_words("abcdefghij", 5), "…ghij", "a word longer than the room is cut")

    def test_a_dictation_is_sent_as_the_cli_sends_it(self):
        self.assertTrue(vv.submits("un deux trois", "tap", False))
        self.assertFalse(vv.submits("un deux", "tap", False))
        self.assertFalse(vv.submits("un deux trois", "hold", False))


TEMPORARY = []


class Home:
    """A directory of its own: the operator's settings, the relay's configuration, the stand-ins."""

    def __init__(self, voice=True, tools=True, said=SAID):
        self.dir = tempfile.mkdtemp(prefix="vv")  # short: it holds tmux sockets
        self.argv = os.path.join(self.dir, "argv.json")
        self.off = os.path.join(self.dir, "voice-off")
        with open(os.path.join(self.dir, "settings.json"), "w") as handle:
            json.dump({"voice": {"enabled": voice, "mode": "tap"}, "language": "french"}, handle)
        engine = os.path.join(self.dir, "cli")
        with open(engine, "w", encoding="utf-8") as handle:
            handle.write(ENGINE % {"python": sys.executable, "argv": self.argv, "said": said.format(dir=self.dir),
                                   "heard": HEARD})
        os.chmod(engine, 0o755)
        TEMPORARY.append(self.dir)
        # Stands in for this Mac's clipboard, which no test touches.
        self.copied = os.path.join(self.dir, "copied")
        copy = os.path.join(self.dir, "copy")
        with open(copy, "w") as handle:
            handle.write("#!/bin/sh\ncat > %s\n" % shlex.quote(self.copied))
        os.chmod(copy, 0o755)
        # Stands in for what this Mac says of its microphone's level.
        self.level = os.path.join(self.dir, "level")
        self.microphone(75)
        self.socket = "vvengine-%d" % os.getpid()
        self.config = os.path.join(self.dir, "voice.json")
        with open(self.config, "w") as handle:
            json.dump({"version": 1, "tmux": shutil.which("tmux") if tools else None, "cli": engine if tools else None,
                       "dir": self.dir + "/voice",
                       "off": self.off, "socket": self.socket, "configDir": self.dir, "copy": copy,
                       "level": self.level}, handle)
        self.env = dict(os.environ, TERM="xterm-256color", TMUX_TMPDIR=self.dir)
        for name in ("TMUX", "TMUX_PANE"):
            self.env.pop(name, None)

    def microphone(self, level):
        with open(self.level, "w") as handle:
            handle.write("#!/bin/sh\necho %s\n" % level)
        os.chmod(self.level, 0o755)

    def tmux(self, socket, *args):
        return subprocess.run(["tmux", "-L", socket, *args], env=self.env, capture_output=True, check=False)


class Program(unittest.TestCase):
    def tearDown(self):
        while TEMPORARY:
            shutil.rmtree(TEMPORARY.pop(), ignore_errors=True)

    def run_relay(self, home, *args):
        return subprocess.run([sys.executable, os.path.join(ROOT, "hooks", "voice_view.py"), *args],
                              env=home.env, capture_output=True, check=False)

    def test_the_relay_runs_for_every_view_whose_configuration_it_reads_dictating_or_not(self):
        home = Home()
        self.assertEqual(self.run_relay(home, "check", home.config).returncode, 0)
        open(home.off, "w").close()
        self.assertEqual(self.run_relay(home, "check", home.config).returncode, 0, "dictation off, the relay runs")
        self.assertEqual(self.run_relay(home, "check", home.config + ".none").returncode, 1)
        silent = Home(voice=False)
        self.assertEqual(self.run_relay(silent, "check", silent.config).returncode, 0, "voice off, the relay runs")
        bare = Home(tools=False)
        self.assertEqual(self.run_relay(bare, "check", bare.config).returncode, 0, "no tmux or CLI, the relay runs")
        self.assertEqual(self.run_relay(home, "nothing").returncode, 2)

    def test_a_configuration_whose_tool_is_neither_a_path_nor_null_is_refused(self):
        home = Home()
        with open(home.config) as handle:
            config = json.load(handle)
        config["cli"] = ""
        with open(home.config, "w") as handle:
            json.dump(config, handle)
        self.assertEqual(self.run_relay(home, "check", home.config).returncode, 1)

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
        with open(self.home.dir + "/cli", "w") as handle:
            handle.write("#!/bin/sh\nexec sleep 30\n")
        self.assertEqual(self.said(1.0), ("failed", 1, "the engine showed no prompt"))
        with open(self.home.dir + "/voice/dictation.lock", "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            self.assertEqual(self.said(1.0), ("failed", 1, "busy in another view"))

    def test_an_engine_records_though_each_look_at_it_is_slow(self):
        capture = self.engine.capture

        def slow():  # a loaded machine: until the level bar shows, a look outlasts a held key's 0.12 s
            screen = capture()
            if not vv.input_line(screen)[2]:
                time.sleep(0.13)
            return screen

        events = queue.Queue()
        with mock.patch.object(self.engine, "capture", slow), mock.patch.object(vv, "LISTEN_MAX", 3.0):
            dictation = vv.Dictation(self.engine, 1, lambda *event: events.put(event))
            self.assertEqual(events.get(timeout=60), ("listening", 1, None))
            dictation.end(cancel=True)  # recording is the point: its text depends on the looks' pace
            dictation.thread.join(15)

    def faulty(self, screen, spaced=None):
        with open(self.home.dir + "/cli", "w", encoding="utf-8") as handle:
            handle.write(FAULTY % {"python": sys.executable, "screen": screen, "spaced": spaced or screen})

    def last(self, stop_after):
        """The dictation's last word, its stop asked after `stop_after` seconds."""
        events = queue.Queue()
        dictation = vv.Dictation(self.engine, 1, lambda *event: events.put(event))
        dictation.thread.join(stop_after)
        dictation.end(cancel=False)
        dictation.thread.join(15)
        said = None
        while not events.empty():
            said = events.get()
        return said

    def runs(self):
        return self.engine.tmux("has-session", "-t", "engine").returncode == 0

    def test_the_engine_trusts_its_own_directory_where_no_is_offered_first(self):
        with open(self.home.dir + "/cli", "w", encoding="utf-8") as handle:
            handle.write(TRUST % {"python": sys.executable, "box": boxed("")})
        with mock.patch.object(vv, "READY_MAX", 6.0):
            self.assertTrue(self.engine.ensure(threading.Event()))

    def test_a_menu_is_no_prompt(self):
        self.faulty("Choose how to log in\r\n❯ 1. Account with subscription\r\n  2. Console account")
        with mock.patch.object(vv, "READY_MAX", 1.0):
            self.assertEqual(self.last(5), ("failed", 1, "the engine showed no prompt"))
        self.assertFalse(self.runs(), "the engine is ended, to be started again")

    def test_a_box_that_will_not_empty_is_never_dictated_into(self):
        self.faulty(boxed("left over words"))
        self.assertEqual(self.last(8), ("failed", 1, "the engine's line would not clear"))
        self.assertFalse(self.runs(), "the engine is ended, to be started again")

    def test_words_with_no_level_bar_were_never_said(self):
        self.faulty(boxed(""), boxed("words never said"))
        self.assertEqual(self.last(1.5), ("result", 1, ""))

    def test_an_engine_that_does_not_record_is_said_with_its_own_line(self):
        self.faulty(boxed("", "\r\n  microphone access denied"))
        with mock.patch.object(vv, "LISTEN_MAX", 1.0, create=True):
            self.assertEqual(self.last(5), ("failed", 1, "no recording: microphone access denied"))

    def test_a_microphone_at_level_zero_is_said_before_a_word_is_lost(self):
        self.home.microphone(0)
        self.assertEqual(self.last(5), ("failed", 1, "microphone cut: this Mac's input level is 0"))
        self.assertFalse(self.runs(), "nothing was started to record silence")

    def test_a_microphone_whose_level_is_not_told_is_recorded_from(self):
        for told in ("missing value", "", "7"):
            self.home.microphone(told)
            self.assertFalse(self.engine.cut(), told)


@unittest.skipUnless(shutil.which("tmux") and shutil.which("node"), "needs tmux and node")
class Viewed(unittest.TestCase):
    """A view on a terminal this test types on, its remote a tmux server of its own."""

    options = {}  # the Home this view's relay is given
    switched_off = False  # whether the `off` file is there as the view opens

    def setUp(self):
        self.home = Home(**self.options)
        if self.switched_off:
            open(self.home.off, "w").close()
        self.remote = "vvhome-%d" % os.getpid()
        self.log = os.path.join(self.home.dir, "pane.log")
        self.pane = os.path.join(self.home.dir, "pane.py")
        with open(self.pane, "w", encoding="utf-8") as handle:
            handle.write(PANE.replace("%%", "%"))
        open(self.log, "wb").close()
        line = subprocess.check_output(
            ["node", "--experimental-strip-types", "--no-warnings", "-e",
             "import('%s/hooks/remote-view.ts').then(m => console.log(m.viewCommand('%s')))" % (ROOT, self.remote)],
            text=True).strip()
        inner = line[len('zsh -lc "'):-1].replace('\\"', '"')
        self.home.tmux(self.remote, "-f", os.path.join(ROOT, "skills/iterm-agents/tmux/home.conf"), "new-session",
                       "-d", "-s", "home", "-x", "80", "-y", "20", "%s %s %s" % (sys.executable, self.pane, self.log))
        command = self.command(inner)
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.execve(command[0], command, self.home.env)
        self.seen = b""
        self.until(lambda: b"remote" in self.seen)
        self.pause(1.0)

    def relayed(self, *argv):
        return [sys.executable, os.path.join(ROOT, "hooks", "voice_view.py"), "run", self.home.config, *argv]

    def command(self, inner):
        return self.relayed("sh", "-c", inner)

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

    def start(self):
        """A Space typed, and the dictation it starts not recording yet."""
        self.seen = b""
        self.type(b" ")
        self.until(lambda: "starting…".encode() in self.seen)

    def silence_engine(self):
        """The engine never shows its prompt from now on: a dictation stays starting until it is cancelled,
        however slow the machine is to type the Escape."""
        self.home.tmux(self.home.socket, "kill-server")
        with open(os.path.join(self.home.dir, "cli"), "w") as handle:
            handle.write("#!/bin/sh\nexec sleep 60\n")

    def kept(self):
        """The text of a dictation the view was not given."""
        self.until(lambda: os.path.exists(self.home.copied))
        self.pause()
        with open(self.home.copied, encoding="utf-8") as handle:
            text = handle.read()
        os.remove(self.home.copied)
        self.assertIn(b"voice: not sent", self.seen)
        return text


class View(Viewed):
    """One view from end to end."""

    def another_view_opens_and_closes(self):
        pid, fd = pty.fork()
        if pid == 0:
            command = self.relayed("sleep", "30")
            os.execve(command[0], command, self.home.env)
        self.pause(1.0)
        os.kill(pid, 1)
        end = time.time() + 5
        while time.time() < end and select.select([fd], [], [], 0.1)[0]:
            try:
                os.read(fd, 65536)
            except OSError:
                break
        os.waitpid(pid, 0)

    def test_what_changed_during_a_dictation_is_given_neither_text_nor_enter(self):
        self.dictate()
        self.home.tmux(self.remote, "send-keys", "-t", "home:", "C-g")  # a question opens meanwhile
        self.pause()
        self.given()
        self.type(b" ")
        self.assertEqual(self.kept(), SAID)
        self.assertEqual(self.given(), b"", "the question is given nothing")

        self.home.tmux(self.remote, "send-keys", "-t", "home:", "C-g")
        self.pause()
        self.given()
        self.dictate()
        other = os.path.join(self.home.dir, "other.log")
        open(other, "wb").close()
        self.home.tmux(self.remote, "new-window", "-t", "home:", "%s %s %s" % (sys.executable, self.pane, other))
        self.pause(1.0)
        self.type(b" ")
        self.assertEqual(self.kept(), SAID)
        with open(other, "rb") as handle:
            self.assertEqual((handle.read(), self.given()), (b"", b""), "another window, its prompt empty, is not it")

    def test_a_dictation_that_fails_gives_the_keys_typed_meanwhile(self):
        os.makedirs(self.home.dir + "/voice", exist_ok=True)
        with open(self.home.dir + "/voice/dictation.lock", "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)  # the engine is another view's
            self.start()
            for key in (b"l", b"s", b" ", b"-", b"a", b"\r"):
                self.type(key)
            self.until(lambda: self.logged().endswith((b"\r", b"\x1b[13u")))
            self.pause()
        self.assertEqual(self.given().replace(b"\x1b[13u", b"\r"), b"ls -a\r")

    def test_keys_set_aside_never_reach_a_prompt_that_changed(self):
        os.makedirs(self.home.dir + "/voice", exist_ok=True)
        other = os.path.join(self.home.dir, "other.log")
        open(other, "wb").close()

        def question():
            self.home.tmux(self.remote, "send-keys", "-t", "home:", "C-g")

        def window():
            self.home.tmux(self.remote, "new-window", "-t", "home:", "%s %s %s" % (sys.executable, self.pane, other))

        def back():  # home.conf refuses kill-window: the first window is shown again, the other stays
            self.home.tmux(self.remote, "select-window", "-t", "home:^")
            shown = self.home.tmux(self.remote, "display-message", "-p", "-t", "home:", "#{window_start_flag}").stdout
            self.assertEqual(shown, b"1\n", "the pane whose log is read is the one shown")

        # The engine is another view's: the dictation fails with a key set aside.
        for change, undo in ((question, question), (window, back)):
            with open(self.home.dir + "/voice/dictation.lock", "w") as held:
                fcntl.flock(held, fcntl.LOCK_EX)
                self.start()
                self.type(b"\r")
                change()
                self.pause(0.5)
                self.given()
                self.until(lambda: b"busy in another view" in self.seen)
                self.pause(1.5)
            self.assertEqual(self.given(), b"", change.__name__)
            undo()
            self.pause(1.0)
            self.given()
        with open(other, "rb") as handle:
            self.assertEqual(handle.read(), b"")

        # A dictation that succeeds, its Enter typed while it is transcribed.
        self.dictate()
        question()
        self.pause()
        self.given()
        self.type(b" ", 0.25)
        self.type(b"\r")
        self.assertEqual(self.kept(), SAID)
        self.assertEqual(self.given(), b"", "the question is given no Enter")
        question()
        self.pause()

        # A dictation cancelled with a key set aside.
        self.silence_engine()
        self.start()
        self.type(b"\r")
        question()
        self.pause()
        self.given()
        self.type(b"\x1b", 1.5)
        self.assertEqual(self.given(), b"", "the question is given neither the Enter nor the Escape")

    def test_escape_gives_back_the_keys_set_aside_where_the_screen_is_unchanged(self):
        self.silence_engine()
        self.given()
        self.start()
        self.type(b"x", 0.3)
        self.type(b"\x1b")
        self.until(self.logged)
        self.pause()
        self.assertEqual(self.given(), b"x")

    def test_keys_set_aside_follow_the_text_given(self):
        self.dictate()
        self.given()
        self.type(b" ", 0.25)
        self.type(b"z")
        self.until(lambda: SAID.encode() in self.logged())
        self.pause()
        self.assertEqual(self.given().replace(b"\x1b[13u", b"\r"), b"\x1b[200~" + SAID.encode() + b"\x1b[201~\rz")

    def test_the_view_s_bottom_line_says_the_recording_and_its_words_to_this_view_alone(self):
        other, fd = pty.fork()  # a second client of the same session
        if other == 0:
            os.execvpe("tmux", ["tmux", "-L", self.remote, "attach", "-t", "home"], self.home.env)
        self.pause(1.0)
        self.dictate()
        sign = re.escape(("%s %s" % (vv.REC, HEARD)).encode())
        self.until(lambda: re.search(rb"(?<!\x1b\]0;)" + sign, self.seen))
        self.assertIn(b"\x1b]0;" + ("%s %s" % (vv.REC, HEARD)).encode() + b"\x07", self.seen, "and in the tab's title")
        self.seen = b""
        self.type(b" ")
        self.until(lambda: SAID.encode() in self.logged())
        tab = b" " + self.home.tmux(self.remote, "display-message", "-p", "-t", "home", "#W").stdout.strip() + b" "
        self.until(lambda: self.seen.rfind(tab) > self.seen.rfind("transcribing".encode()) > 0)  # the line is the tabs' again
        os.kill(other, 1)
        seen = b""
        while select.select([fd], [], [], 0.2)[0]:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            seen += data
        os.waitpid(other, 0)
        self.assertNotIn(b"REC", seen, "another client of the session is shown nothing")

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
        self.another_view_opens_and_closes()
        self.assertTrue(self.engine_runs(), "a view that is not the last leaves the engine")
        os.kill(self.pid, 1)  # the tab closed
        self.pause(3.0)
        os.waitpid(self.pid, 0)
        self.assertFalse(self.engine_runs(), "the last relayed view takes the engine with it")


class RemoteAlone(Viewed):
    """The view's remote relay (view-relay.ts) with this test in the place of this Mac's."""

    def command(self, inner):
        return ["/bin/sh", "-c", inner]

    def say(self, data):
        self.seen = b""
        self.type(data, 1.0)
        return [word for word in (b"start", b"empty", b"busy") if b"\x1b]7771;" + word + b"\x07" in self.seen]

    def test_the_prompt_is_not_read_while_keys_are_still_on_their_way(self):
        ask, check = b"\x1b]7771;space\x07", b"\x1b]7771;check\x07"
        self.given()
        self.assertEqual(self.say(check), [b"busy"], "no dictation was started")
        self.assertEqual(self.say(ask), [b"start"])
        self.assertEqual(self.say(check), [b"empty"])
        self.assertEqual(self.say(ask), [b"start"])
        self.assertEqual(self.say(b"x" + check), [b"busy"])
        self.type(b"\x7f", 0.8)
        self.given()
        self.assertEqual(self.say(b"abc" + ask), [], "read in one piece with the keys before it")
        self.assertEqual(self.given(), b"abc ")

    def test_a_cursor_the_cli_draws_on_its_hint_leaves_the_prompt_empty(self):
        open(self.log + ".drawn", "w").close()
        self.type(b"x", 0.5)
        self.type(b"\x7f", 0.8)
        self.given()
        self.assertEqual(self.say(b"\x1b]7771;space\x07"), [b"start"])


@unittest.skipUnless(shutil.which("node"), "needs node")
class NotYetWritten(unittest.TestCase):
    """The remote relay with a tmux that reads none of its keys, and whose screen shows an empty prompt."""

    def test_no_prompt_is_read_while_keys_of_an_earlier_read_wait_for_tmux(self):
        work = tempfile.mkdtemp(prefix="vv")
        self.addCleanup(shutil.rmtree, work, True)
        tmux = os.path.join(work, "tmux")
        with open(tmux, "w", encoding="utf-8") as handle:
            handle.write(DEAF % {"python": sys.executable})
        os.chmod(tmux, 0o755)
        program = subprocess.check_output(
            ["node", "--experimental-strip-types", "--no-warnings", "-e",
             "import('%s/hooks/view-relay.ts').then(m => process.stdout.write(m.VIEW_RELAY))" % ROOT], text=True)
        pid, fd = pty.fork()
        if pid == 0:
            os.execv(sys.executable, [sys.executable, "-c", program, "-", tmux, "-L", "x", "attach", "-t", "home"])

        def end():
            os.kill(pid, 9)
            os.close(fd)
            os.waitpid(pid, 0)

        self.addCleanup(end)
        seen = bytearray()

        def say(data, then=1.0):
            del seen[:]
            while data:
                data = data[os.write(fd, data[:512]):]
                while select.select([fd], [], [], 0.01)[0]:
                    seen.extend(os.read(fd, 65536))
            until = time.time() + then
            while time.time() < until:
                if select.select([fd], [], [], 0.05)[0]:
                    seen.extend(os.read(fd, 65536))
            return [word for word in (b"start", b"empty", b"busy") if b"\x1b]7771;" + word + b"\x07" in seen]

        say(b"", 2.0)
        self.assertEqual(say(b"\x1b]7771;space\x07"), [b"start"], "nothing waits: the prompt is read")
        say(b"a" * 65536)
        self.assertEqual(say(b"\x1b]7771;check\x07"), [b"busy"])
        self.assertEqual(say(b"\x1b]7771;space\x07"), [])


class Silent(Viewed):
    """A view whose remote says no more once the recording is asked for, or says it late."""

    late = ()

    def command(self, inner):
        program = os.path.join(self.home.dir, "silent.py")
        with open(program, "w") as handle:
            handle.write(SILENT)
        return self.relayed(sys.executable, program, self.log, *self.late)

    def failing(self, held):
        """A dictation whose engine is another view's, a key set aside."""
        fcntl.flock(held, fcntl.LOCK_EX)
        self.type(b" ", 0.8)
        self.type(b"a")


class AnsweredPastTheBound(Silent):
    late = ("4",)  # later than CHECK_MAX

    def test_escape_gives_a_question_already_out_no_new_deadline(self):
        os.makedirs(self.home.dir + "/voice", exist_ok=True)
        with open(self.home.dir + "/voice/dictation.lock", "w") as held:
            self.failing(held)
            self.until(lambda: b"\x1b]7771;check\x07" in self.logged())
            self.given()
            self.pause(2.0)
            self.type(b"\x1b", 3.0)
        self.assertNotIn(b"a", self.given().replace(b"\x1b]7771;check\x07", b""))


class AnsweredInTime(Silent):
    late = ("1.5",)

    def test_a_key_typed_while_the_question_is_out_follows_those_set_aside(self):
        os.makedirs(self.home.dir + "/voice", exist_ok=True)
        with open(self.home.dir + "/voice/dictation.lock", "w") as held:
            self.failing(held)
            self.given()
            self.type(b"\x1b[I\x1b", 0.3)  # the Escape read with a focus report
            self.type(b"b", 2.5)
        self.assertEqual(self.given(), b"\x1b[I\x1b]7771;check\x07ab")


class CancelledWhileAsked(Silent):
    late = ("1.5",)

    def test_escape_while_the_question_is_out_drops_the_text_and_keeps_the_keys_in_order(self):
        self.dictate()
        self.type(b" ", 0.25)
        self.type(b"a")
        self.until(lambda: b"\x1b]7771;check\x07" in self.logged())
        self.given()
        self.type(b"\x1b", 0.3)
        self.type(b"b", 2.5)
        self.assertEqual(self.given(), b"ab")


class Unanswered(Silent):
    def test_a_remote_that_does_not_answer_is_given_no_text(self):
        check = b"\x1b]7771;check\x07"
        self.dictate()
        self.type(b" ")
        self.assertEqual(self.kept(), SAID)
        given = self.given()
        self.assertEqual((b"\x1b[200~" in given, b"\r" in given), (False, False))
        self.dictate()
        self.type(b" ")
        self.until(lambda: check in self.logged())
        self.type(b"\x1b", vv.CHECK_MAX + 0.5)  # given up on while the answer is awaited
        self.given()
        self.type(b"z", 0.5)
        self.assertEqual(self.given(), b"z")
        self.assertFalse(os.path.exists(self.home.copied))


class NoDictation(Viewed):
    """A view behind the relay where dictation is not usable: a Space after a pause is a Space."""

    def spaced(self):
        self.given()
        self.pause(vv.PAUSE + 0.3)
        self.type(b" ", 1.5)
        self.assertEqual(self.given(), b" ")
        self.assertFalse(self.engine_runs())
        self.assertNotIn(b"voice:", self.seen)


class VoiceOff(NoDictation):
    options = {"voice": False}

    def test_voice_off_in_the_settings_starts_no_dictation(self):
        self.spaced()


class SwitchedOff(NoDictation):
    switched_off = True

    def test_the_off_file_there_as_the_view_opens_starts_no_dictation(self):
        self.spaced()


class SwitchedOffLater(NoDictation):
    def test_the_off_file_put_while_the_view_runs_starts_no_dictation(self):
        open(self.home.off, "w").close()
        self.spaced()


class NoTools(NoDictation):
    options = {"tools": False}

    def test_no_tmux_or_no_cli_here_starts_no_dictation(self):
        self.spaced()


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24
CAPTURE = "Capture d’écran 2026-12-10 à 11.00.00 PM.png"  # as macOS names it: NFD, U+202F


def escaped(path):
    """A path as iTerm2 pastes a file dropped on it, by default."""
    return "".join("\\" + char if char in "\\ ()\"&'!$<>;|*?[]#`\t{}^+=@~" else char for char in path)


class DropRules(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="vvdrop")
        self.addCleanup(shutil.rmtree, self.dir, True)

    def file(self, name, data=PNG):
        path = os.path.join(self.dir, name)
        with open(path, "wb") as handle:
            handle.write(data)
        return path

    def test_a_word_is_read_in_each_of_iterm2_s_three_escapes_and_a_narrow_space_is_part_of_it(self):
        path = "/x/" + CAPTURE
        for typed in (escaped(path), "'" + path + "'", '"' + path + '"'):
            text = "see " + typed + " now"
            self.assertEqual(vv.words(text), [(0, 3, "see"), (4, 4 + len(typed), path), (5 + len(typed), 8 + len(typed), "now")])
        self.assertEqual(vv.words("'it'\\''s' \"a\\\"b\\c\""), [(0, 9, "it's"), (10, 18, 'a"b\\c')])

    def test_each_word_naming_an_image_here_is_found_with_its_bytes_and_any_other_left(self):
        image, other = self.file(CAPTURE), self.file("notes.txt", b"text")
        fake = self.file("fake.png", b"not a png")
        text = "a %s %s %s /nowhere/x.png " % (escaped(image), escaped(other), escaped(fake))
        found = vv.dropped(text)
        self.assertEqual([(start, end, path, data) for start, end, path, data in found],
                         [(2, 2 + len(escaped(image)), image, PNG)])

    def test_every_format_is_known_by_its_signature(self):
        for name, data in (("a.jpg", b"\xff\xd8\xff\xe0" + b"\x00" * 8), ("a.JPEG", b"\xff\xd8\xff\xdb"),
                           ("a.gif", b"GIF89a\x01\x00"), ("a.webp", b"RIFF\x00\x00\x00\x00WEBPVP8 ")):
            self.assertEqual(vv.image_bytes(self.file(name, data)), (data, None))
        self.assertEqual(vv.image_bytes(self.file("a.gif.txt", b"GIF89a")), (None, "not an image"))
        self.assertEqual(vv.image_bytes(self.dir + "/none.png"), (None, "no such file here"))

    def test_an_image_bigger_than_the_bound_is_left_as_typed(self):
        path = self.file("big.png", PNG + b"\x00" * 100)
        with mock.patch.object(vv, "DROP_MAX", 64):
            self.assertEqual(vv.image_bytes(path), (None, "bigger than 0 MB"))
            self.assertEqual(vv.dropped(path), [])

    def test_no_more_than_the_bound_of_images_is_taken_from_one_paste(self):
        paths = [self.file("%d.png" % k) for k in range(vv.DROP_FILES + 2)]
        found = vv.dropped(" ".join(paths))
        self.assertEqual([path for _, _, path, _ in found], paths[: vv.DROP_FILES])

    def test_a_path_pasted_as_plain_text_spaces_unescaped_is_taken_whole(self):
        path = self.file(CAPTURE)
        found = vv.dropped("\n" + path + " ")
        self.assertEqual([(start, end, found_path) for start, end, found_path, _ in found], [(1, 1 + len(path), path)])
        self.assertEqual(vv.dropped("look at " + path), [], "a sentence around it is no path")

    def test_the_copy_s_name_is_plain_and_its_own(self):
        name = vv.copy_name("/x/" + CAPTURE, now=0, tag="abc123")
        self.assertEqual(name, "19700101-000000-abc123-Capture-d-ecran-2026-12-10-a-11.00.00-PM.png")
        long = vv.copy_name("/x/" + "é" * 200 + ".png", now=0, tag="abc123")
        self.assertTrue(long.endswith("e.png") and len(long) == len("19700101-000000-abc123-") + vv.DROP_NAME)
        self.assertNotEqual(vv.copy_name("/x/a.png"), vv.copy_name("/x/a.png"))
        self.assertEqual(vv.copy_name("/x/%%%.png", now=0, tag="t"), "19700101-000000-t-png")

    def test_the_copy_runs_the_view_s_ssh_with_no_terminal_and_no_attach(self):
        view = ["/usr/bin/ssh", "-t", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "izno", 'zsh -lc "tmux attach"']
        self.assertEqual(vv.copy_argv(view), ["/usr/bin/ssh", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes",
                                              "-o", "ConnectTimeout=5", "izno"])
        self.assertIsNone(vv.copy_argv(["sh", "-c", "tmux attach"]))
        self.assertIsNone(vv.copy_argv(["/usr/bin/ssh", "-t", "cmd"]))

    def ssh(self, body):
        """A stand-in for the copy's ssh: runs its last word with `body` first, the remote's temp dir here."""
        path = os.path.join(self.dir, "bin", "ssh")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as handle:
            handle.write('#!/bin/sh\nfor last; do :; done\n%s\nTMPDIR=%s/remote exec /bin/sh -c "$last"\n'
                         % (body, shlex.quote(self.dir)))
        os.chmod(path, 0o755)
        os.makedirs(self.dir + "/remote", exist_ok=True)
        return [path, "-o", "BatchMode=yes", "far"]

    def test_a_copy_lands_private_in_the_remote_s_drop_directory_which_loses_its_day_old_files(self):
        argv = self.ssh("")
        drops = os.path.join(self.dir, "remote", vv.DROP_DIR)
        os.makedirs(drops)
        old = os.path.join(drops, "old.png")
        open(old, "w").close()
        os.utime(old, (time.time() - 25 * 3600,) * 2)
        kept = os.path.join(drops, "recent.png")
        open(kept, "w").close()
        image = self.file(CAPTURE)
        [(remote, reason)] = vv.copy_images(argv, vv.dropped(image + " "))
        self.assertIsNone(reason)
        self.assertEqual(os.path.dirname(remote), drops)
        self.assertTrue(remote.endswith("-Capture-d-ecran-2026-12-10-a-11.00.00-PM.png"))
        with open(remote, "rb") as handle:
            self.assertEqual(handle.read(), PNG)
        self.assertEqual(os.stat(remote).st_mode & 0o777, 0o600)
        self.assertEqual(os.stat(drops).st_mode & 0o777, 0o700)
        self.assertEqual(sorted(os.listdir(drops)), sorted(["recent.png", os.path.basename(remote)]))

    def test_a_copy_that_fails_answers_wrong_or_is_slow_says_why(self):
        image = self.file("a.png")
        found = vv.dropped(image)
        self.assertEqual(vv.copy_images(self.ssh("exit 255"), found), [(None, "ssh exit 255")])
        self.assertEqual(vv.copy_images(self.ssh("echo 'not a path'; exit 0"), found), [(None, "ssh exit 0")])
        self.assertEqual(vv.copy_images(self.ssh("sleep 5"), found + found, timeout=0.5), [(None, "too slow")] * 2)
        self.assertEqual(vv.copy_images([self.dir + "/none"], found)[0][0], None)

    def test_a_paste_with_no_image_passes_at_once_and_whole_whatever_its_chunks(self):
        started = []
        drops = vv.Drops(lambda job, found: started.append(found))
        self.assertEqual(drops.feed(b"ab\x1b[200~/x/no.png", True), b"ab")
        self.assertEqual(drops.feed(b" \x1b[20", True), b"")
        self.assertEqual(drops.feed(b"1~cd", True), b"\x1b[200~/x/no.png \x1b[201~cd")
        self.assertEqual(started, [])

    def test_a_paste_naming_images_holds_what_follows_until_its_copies_end(self):
        image, other = self.file(CAPTURE), self.file("b.png")
        typed = ("before %s and %s " % (escaped(image), "'" + other + "'")).encode()
        started = []
        drops = vv.Drops(lambda job, found: started.append(found))
        self.assertEqual(drops.feed(b"x\x1b[200~" + typed + b"\x1b[201~y", True), b"x")
        self.assertEqual([path for _, _, path, _ in started[0]], [image, other])
        self.assertEqual(drops.feed(b"z", True), b"")
        self.assertEqual(drops.feed(b"\x1b]7771;check\x07", False), b"", "the relay's own words wait in their turn")
        self.assertEqual(drops.finish(drops.job, [("/r/1.png", None), (None, "ssh exit 255")]),
                         b"\x1b[200~before /r/1.png and '" + other.encode() + b"' \x1b[201~yz\x1b]7771;check\x07")
        self.assertEqual(drops.feed(b"w", True), b"w")

    def test_a_paste_behind_another_is_read_in_its_turn(self):
        image = self.file("a.png")
        started = []
        drops = vv.Drops(lambda job, found: started.append(found))
        paste = b"\x1b[200~" + image.encode() + b"\x1b[201~"
        self.assertEqual(drops.feed(paste + b"k" + paste + b"m", True), b"")
        self.assertEqual(drops.finish(drops.job, [("/r/1.png", None)]), b"\x1b[200~/r/1.png\x1b[201~k")
        self.assertEqual(len(started), 2)
        self.assertEqual(drops.finish(drops.job, [("/r/2.png", None)]), b"\x1b[200~/r/2.png\x1b[201~m")

    def test_bytes_not_typed_are_never_read_and_keep_their_place(self):
        image = self.file("a.png")
        started = []
        drops = vv.Drops(lambda job, found: started.append(found))
        dictated = b"\x1b[200~" + image.encode() + b"\x1b[201~"
        self.assertEqual(drops.feed(dictated, False), dictated)
        self.assertEqual(drops.feed(b"\x1b[200~ab", True), b"")
        self.assertEqual(drops.feed(b"Q", False), b"", "inside a paste being held, it waits")
        self.assertEqual(drops.feed(b"c\x1b[201~d", True), b"\x1b[200~abc\x1b[201~Qd")
        self.assertEqual(started, [])

    def test_a_paste_longer_than_the_bound_passes_unread(self):
        drops = vv.Drops(lambda job, found: self.fail("nothing is copied"))
        with mock.patch.object(vv, "DROP_HOLD", 8):
            self.assertEqual(drops.feed(b"\x1b[200~0123", True), b"")
            self.assertEqual(drops.feed(b"456789", True), b"\x1b[200~0123456789")
            self.assertEqual(drops.feed(b"\x1b[201~e", True), b"\x1b[201~e")

    def test_a_copy_is_written_only_into_a_directory_made_private_and_its_own(self):
        image = self.file("a.png")
        failing = os.path.join(self.dir, "stub")
        os.makedirs(failing)
        with open(os.path.join(failing, "chmod"), "w") as handle:
            handle.write("#!/bin/sh\nexit 1\n")
        os.chmod(os.path.join(failing, "chmod"), 0o755)
        argv = self.ssh('PATH=%s:$PATH; export PATH' % shlex.quote(failing))
        self.assertEqual(vv.copy_images(argv, vv.dropped(image)), [(None, "ssh exit 1")])
        drops = os.path.join(self.dir, "remote", vv.DROP_DIR)
        self.assertEqual(os.listdir(drops), [], "a directory not made private holds no copy")
        shutil.rmtree(drops)
        elsewhere = os.path.join(self.dir, "elsewhere")
        os.makedirs(elsewhere)
        os.symlink(elsewhere, drops)
        self.assertEqual(vv.copy_images(self.ssh(""), vv.dropped(image)), [(None, "ssh exit 1")])
        self.assertEqual(os.listdir(elsewhere), [], "a link is no drop directory")

    def test_a_copy_cut_short_never_shows_under_its_name(self):
        image = self.file("a.png")
        stub = os.path.join(self.dir, "stub")
        os.makedirs(stub)
        with open(os.path.join(stub, "cat"), "w") as handle:
            handle.write("#!/bin/sh\nhead -c 4\nexit 1\n")  # the link drops after four bytes
        os.chmod(os.path.join(stub, "cat"), 0o755)
        argv = self.ssh('PATH=%s:$PATH; export PATH' % shlex.quote(stub))
        self.assertEqual(vv.copy_images(argv, vv.dropped(image)), [(None, "ssh exit 1")])
        drops = os.path.join(self.dir, "remote", vv.DROP_DIR)
        self.assertEqual([name for name in os.listdir(drops) if not name.endswith(".part")], [])

    def test_the_copies_of_one_paste_share_one_bound_and_one_past_it_is_never_run(self):
        paths = [self.file("%d.png" % k) for k in range(3)]
        calls = os.path.join(self.dir, "calls")
        # The first copy takes a second and answers, the second never does.
        argv = self.ssh("echo x >> %s; [ $(wc -l < %s) -eq 1 ] || exec sleep 30; sleep 1" % ((shlex.quote(calls),) * 2))
        left, run = [], subprocess.run

        def ran(*args, **options):
            left.append(options["timeout"])
            return run(*args, **options)

        with mock.patch.object(vv.subprocess, "run", ran):
            results = vv.copy_images(argv, vv.dropped(" ".join(paths)), timeout=5.0)
        self.assertLessEqual(left[1], left[0] - 1, "the second is given what the first left")
        self.assertIsNotNone(results[0][0])
        self.assertEqual(results[1:], [(None, "too slow")] * 2)
        with open(calls) as handle:
            self.assertEqual(len(handle.read().split()), 2, "the third copy is not run")

    def test_two_images_of_one_paste_are_both_given_their_copy_s_path(self):
        first, second = self.file(CAPTURE), self.file("b.png")
        typed = ("see %s and '%s' " % (escaped(first), second)).encode()
        drops = vv.Drops(lambda job, found: None)
        self.assertEqual(drops.feed(b"\x1b[200~" + typed + b"\x1b[201~", True), b"")
        self.assertEqual(drops.finish(drops.job, [("/r/one.png", None), ("/remote/two-longer.png", None)]),
                         b"\x1b[200~see /r/one.png and /remote/two-longer.png \x1b[201~")

    def test_a_paste_whose_end_never_comes_passes_as_it_came_at_its_deadline(self):
        now = [100.0]
        drops = vv.Drops(lambda job, found: self.fail("nothing is copied"), clock=lambda: now[0])
        self.assertEqual(drops.feed(b"\x1b[200~abc", True), b"")
        self.assertEqual(drops.feed(b"typed\x03", True), b"")
        self.assertEqual(drops.deadline(), 100.0 + vv.DROP_PASTE_WAIT)
        self.assertEqual(drops.expire(), (b"", None))
        now[0] += vv.DROP_PASTE_WAIT
        self.assertEqual(drops.expire(), (b"\x1b[200~abctyped\x03", None))
        self.assertIsNone(drops.deadline())
        self.assertEqual(drops.feed(b"k", True), b"k")

    def test_a_paste_whose_copies_never_answer_passes_as_typed_at_its_deadline(self):
        image = self.file("a.png")
        now = [100.0]
        drops = vv.Drops(lambda job, found: None, clock=lambda: now[0])
        paste = b"\x1b[200~" + image.encode() + b"\x1b[201~"
        self.assertEqual(drops.feed(paste + b"k", True), b"")
        self.assertEqual(drops.deadline(), 100.0 + vv.DROP_WAIT + vv.DROP_MARGIN)
        now[0] += vv.DROP_WAIT + vv.DROP_MARGIN
        self.assertEqual(drops.expire(), (paste + b"k", [(None, "no answer")]))
        self.assertEqual(drops.feed(b"m", True), b"m")
        self.assertEqual(drops.feed(paste, True), b"", "a second paste waits on its own copy")
        self.assertEqual(drops.finish(1, [("/r/late.png", None)]), b"", "the first copy's late answer gives nothing")
        self.assertEqual(drops.finish(2, [("/r/two.png", None)]), b"\x1b[200~/r/two.png\x1b[201~")

    def test_a_copy_that_raises_is_answered_all_the_same(self):
        answered = []
        with mock.patch.object(vv, "copy_images", side_effect=ValueError("broken")):
            vv.copy_thread(["ssh"], [(0, 1, "/a.png", PNG)] * 2, answered.append)
        self.assertEqual(answered, [[(None, "broken")] * 2])
        vv.copy_thread(None, [(0, 1, "/a.png", PNG)], answered.append)
        self.assertEqual(answered[-1], [(None, "no ssh")])

    def test_the_title_says_what_was_copied_and_what_was_not(self):
        self.assertEqual(vv.drop_notice([("/r", None)]), "1 image copied to the remote")
        self.assertEqual(vv.drop_notice([("/r", None)] * 2), "2 images copied to the remote")
        self.assertEqual(vv.drop_notice([("/r", None), (None, "too slow")]), "1 image not copied (too slow), left as typed")


SSH = r'''#!/bin/sh
# Stands in for ssh: the view's (with -t) runs its command here, a copy runs its command with the remote's
# temporary directory this test's. Each call's words are logged.
for last; do :; done
printf '%%s\n' "$*" >> %(calls)s
case " $* " in *" -t "*) exec /bin/sh -c "$last";; esac
TMPDIR=%(tmp)s exec /bin/sh -c "$last"
'''


class Dropped(Viewed):
    """A file dropped on a view: its path pasted, the image copied through the view's ssh, its copy's path given."""

    options = {"voice": False}

    def command(self, inner):
        bin_dir = os.path.join(self.home.dir, "bin")
        os.makedirs(bin_dir)
        self.calls, self.tmp = os.path.join(self.home.dir, "calls"), os.path.join(self.home.dir, "far")
        os.makedirs(self.tmp)
        with open(os.path.join(bin_dir, "ssh"), "w") as handle:
            handle.write(SSH % {"calls": shlex.quote(self.calls), "tmp": shlex.quote(self.tmp)})
        os.chmod(os.path.join(bin_dir, "ssh"), 0o755)
        return self.relayed(os.path.join(bin_dir, "ssh"), "-t", "-o", "BatchMode=yes", "far", inner)

    def test_a_dropped_capture_reaches_the_remote_as_its_copy_and_keys_typed_after_follow(self):
        image = os.path.join(self.home.dir, CAPTURE)
        with open(image, "wb") as handle:
            handle.write(PNG)
        self.given()
        self.seen = b""
        self.type(b"\x1b[200~" + escaped(image).encode() + b" \x1b[201~", 0)
        self.type(b"ok", 0)
        self.until(lambda: b"ok" in self.logged())
        given = self.given()
        copy = os.path.join(self.tmp, vv.DROP_DIR)
        [name] = os.listdir(copy)
        self.assertEqual(given, b"\x1b[200~" + os.path.join(copy, name).encode() + b" \x1b[201~ok")
        with open(os.path.join(copy, name), "rb") as handle:
            self.assertEqual(handle.read(), PNG)
        self.until(lambda: b"view: 1 image copied to the remote" in self.seen)
        with open(self.calls) as handle:
            self.assertEqual(handle.read().split("\n")[1].split(" far ")[0], "-o BatchMode=yes -o ConnectTimeout=5")

    def test_a_paste_whose_end_never_comes_reaches_the_view_with_the_keys_after_it(self):
        self.given()
        self.seen = b""
        self.type(b"\x1b[200~abc", 0.1)
        self.type(b"x", 0.5)
        self.assertNotIn(b"abc", self.logged(), "held while its end may still come")
        self.until(lambda: b"abcx" in self.logged(), vv.DROP_PASTE_WAIT + 3)
        self.until(lambda: b"view: a paste with no end, passed as it came" in self.seen)

    def test_a_path_that_is_no_image_here_reaches_the_remote_as_typed(self):
        self.given()
        paste = b"\x1b[200~/var/folders/none/Capture\\ x.png \x1b[201~"
        self.type(paste, 1.0)
        self.assertEqual(self.given(), paste)
        with open(self.calls) as handle:
            self.assertEqual(len(handle.read().strip().split("\n")), 1, "the view's ssh alone ran")


class DictatedPath(Dropped):
    """A dictation whose text names an image of this Mac: it is the user's words, never read for a path."""

    options = {"said": "{dir}/dictated.png"}

    def test_a_dictated_path_reaches_the_view_as_said_and_nothing_is_copied(self):
        path = os.path.join(self.home.dir, "dictated.png")
        with open(path, "wb") as handle:
            handle.write(PNG)
        self.dictate()
        self.given()
        self.type(b" ", 0.25)
        self.until(lambda: path.encode() in self.logged())
        self.pause()
        self.assertEqual(self.given(), b"\x1b[200~" + path.encode() + b"\x1b[201~")
        self.assertFalse(os.path.exists(os.path.join(self.tmp, vv.DROP_DIR)))
        with open(self.calls) as handle:
            self.assertEqual(len(handle.read().strip().split("\n")), 1, "the view's ssh alone ran")


if __name__ == "__main__":
    unittest.main()
