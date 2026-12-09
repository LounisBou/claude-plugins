#!/usr/bin/env python3
"""The remote view's tmux line (remote-view.ts viewCommand), run by sh with no ssh against a tmux
server of its own, on a terminal this probe plays like iTerm2: it answers each query tmux makes when
the client attaches (device attributes, the terminal's name, the colours, the theme) after a delay,
once or twice, and types a few keys. What the pane's program is given is what a prompt box would hold.

usage: view-relay-probe.py <plugin root> <work dir> <mode>
  ontime  every answer at once, once     -> the pane is given nothing; tmux read the terminal's name
  late    every answer 6 s after (tmux gave up at 5 s)  -> the pane is given nothing
  twice   every answer at once, and again 1 s after -> the pane is given nothing; tmux read the terminal's name
  keys    answers at once, then typed keys, a lone ESC and Alt-P among them -> the pane is given them as typed
  paste   answers at once, then three bracketed pastes each holding a raw terminal answer, cut where the relay's
          state crosses a read (the end marker after `ESC[20`; the start marker after `ESC[2`, after `ESC[`),
          a stray answer after the first -> the pane is given the pastes whole, the stray answer not
  theme   answers at once, then, after the 4 s window, the terminal's own notice of a change of theme
          -> tmux reads it (termtype and theme are printed), the pane is given nothing
  plain-<mode>  the same, with the attach alone as the view ran it before the relay (a witness)
It prints `pane=<bytes the pane's program was given>`, `termtype=<what tmux read of the terminal>` and
`theme=<the theme tmux read at the end>`, then `tmuxdir=<the tmux directory it made, removed when it exits>`.
"""
import atexit, fcntl, os, pty, select, shutil, struct, subprocess, sys, tempfile, termios, time

root, work, mode = sys.argv[1:4]
plain = mode.startswith('plain-')
mode = mode.removeprefix('plain-')
sock = 'viewrelay-%d' % os.getpid()
# tmux's socket path must stay under 100 characters: its directory is a short one of its own.
tmuxdir = tempfile.mkdtemp(prefix='vr')
atexit.register(shutil.rmtree, tmuxdir, True)  # removed on every exit, a failed assertion included
env = dict(os.environ, TERM='xterm-256color', TMUX_TMPDIR=tmuxdir)
for var in ('TMUX', 'TMUX_PANE'):
    env.pop(var, None)

SINK = work + '/sink.py'
LOG = work + '/pane-in.log'
open(SINK, 'w').write(
    'import os, sys, tty\n'
    'tty.setraw(0)\n'
    'f = open(%r, "ab", buffering=0)\n'
    'while True:\n'
    '    d = os.read(0, 4096)\n'
    '    if not d: break\n'
    '    f.write(d)\n' % LOG)
open(LOG, 'w').close()

line = subprocess.check_output(
    ['node', '--experimental-strip-types', '--no-warnings', '-e',
     "import('%s/hooks/remote-view.ts').then(m => console.log(m.viewCommand('%s')))" % (root, sock)],
    text=True).strip()
assert line.startswith('zsh -lc "') and line.endswith('"'), line
inner = line[len('zsh -lc "'):-1].replace('\\"', '"')  # the remote shell reads it inside double quotes
if plain:  # the witness: the attach as the view ran it before the relay, the line's own last command
    inner = inner.split('; exec ', 1)[1]

home_conf = root + '/skills/iterm-agents/tmux/home.conf'
subprocess.check_call(['tmux', '-L', sock, '-f', home_conf, 'new-session', '-d', '-s', 'home', '-n', '0',
                       '-x', '200', '-y', '50', 'python3 ' + SINK], env=env)

if mode == 'paste':
    # The pieces of a cut marker come 0.2 s apart, and tmux keeps a cut key only for its escape-time (10 ms; 500 ms
    # in some states, by version: 3.7 waits for a cut paste end, 3.8 for a cut start too) before it hands the
    # pieces on as text, with or without the relay. Held longer than the gaps, tmux joins them as the terminal sent
    # them, on every version, and what is left to see is what the relay did with them.
    subprocess.check_call(['tmux', '-L', sock, 'set-option', '-s', 'escape-time', '3000'], env=env)

QUERIES = [
    (b'\x1b[c', b'\x1b[?64;1;2;4;6;17;18;21;22;52c'),
    (b'\x1b[>c', b'\x1b[>64;2500;0c'),
    (b'\x1b[>q', b'\x1bP>|iTerm2 3.7.8\x1b\\'),
    (b'\x1b[?2026$p', b'\x1b[?2026;2$y'),
    (b'\x1b]10;?\x1b\\', b'\x1b]10;rgb:ffff/ffff/ffff\x1b\\'),
    (b'\x1b]11;?\x1b\\', b'\x1b]11;rgb:0000/0000/0000\x1b\\'),
    (b'\x1b[?996n', b'\x1b[?997;1n'),
]
# when each copy of an answer is sent after its query: the second copy of a twice comes after tmux has them all
delays = [6.0] if mode == 'late' else [0.0, 1.0] if mode == 'twice' else [0.0]
DA = b'\x1b[?64;1;2;4;6;17;18;21;22;52c'
typed = {
    'keys': [(2.0, b'hello'), (2.3, b'\x1b'), (2.6, b'\x1bP'), (2.9, b'\x1b[A'), (3.2, b'a\x1b[1;5Cb')],
    'paste': [
        (2.0, b'\x1b[200~before '), (2.2, DA + b' after\x1b[20'), (2.4, b'1~'),   # the end marker cut in two
        (2.6, b'\x1b[?64;1;2c'),                                                   # a stray answer: dropped
        (2.8, b'\x1b[2'), (3.0, b'00~mid ' + DA + b' end\x1b[201~'),               # the start marker cut after 3 bytes
        (3.2, b'\x1b['), (3.4, b'200~in ' + DA + b' out\x1b[201~'),                # and after 2
        (3.6, b'z')],
    'theme': [(5.4, b'\x1b[?997;2n')],
}.get(mode, [])
pid, fd = pty.fork()
if pid == 0:
    os.execvpe('sh', ['sh', '-c', inner], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, 200, 0, 0))

start = time.time()
duration = 8.0 if mode == 'late' else 7.0 if mode == 'theme' else 5.0
seen = {}
buf = b''
pending = []
termtype = None
theme = None
while time.time() - start < duration:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        buf += data
        for query, answer in QUERIES:
            n = buf.count(query)
            for _ in range(n - seen.get(query, 0)):
                pending.extend((time.time() + delay, answer) for delay in delays)
            seen[query] = n
    now = time.time()
    for item in [p for p in pending if p[0] <= now]:
        pending.remove(item)
        os.write(fd, item[1])
    for item in [t for t in typed if t[0] <= now - start]:
        typed.remove(item)
        os.write(fd, item[1])
    if theme is None and mode == 'theme' and now - start >= 6.5:
        theme = subprocess.run(['tmux', '-L', sock, 'list-clients', '-F', '#{client_theme}'],
                               env=env, capture_output=True, text=True).stdout.strip()
    if termtype is None and now - start >= 4.0:
        termtype = subprocess.run(['tmux', '-L', sock, 'list-clients', '-F', '#{client_termtype}'],
                                  env=env, capture_output=True, text=True).stdout.strip()

os.write(fd, b'\x02d')
time.sleep(1.0)
status = os.waitpid(pid, os.WNOHANG)
subprocess.run(['tmux', '-L', sock, 'kill-server'], env=env, capture_output=True)
print('pane=%r' % open(LOG, 'rb').read())
print('termtype=%s' % (termtype or ''))
print('theme=%s' % (theme or ''))
print('tmuxdir=%s' % tmuxdir)
