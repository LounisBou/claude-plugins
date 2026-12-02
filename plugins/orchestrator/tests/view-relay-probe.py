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
  paste   answers at once, then a bracketed paste holding a raw terminal answer, sent in two pieces, then a stray
          answer with no query open -> the pane is given the paste whole, the stray answer not
  plain-<mode>  the same, with the attach alone as the view ran it before the relay (a witness)
It prints `pane=<bytes the pane's program was given>` and `termtype=<what tmux read of the terminal>`.
"""
import fcntl, os, pty, select, struct, subprocess, sys, tempfile, termios, time

root, work, mode = sys.argv[1:4]
plain = mode.startswith('plain-')
mode = mode.removeprefix('plain-')
sock = 'viewrelay-%d' % os.getpid()
# tmux's socket path must stay under 100 characters: its directory is a short one of its own.
tmuxdir = tempfile.mkdtemp(prefix='vr')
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
typed = [(2.0, b'hello'), (2.3, b'\x1b'), (2.6, b'\x1bP'), (2.9, b'\x1b[A'), (3.2, b'a\x1b[1;5Cb')] if mode == 'keys' else [
    (2.0, b'\x1b[200~before '), (2.4, b'\x1b[?64;1;2;4;6;17;18;21;22;52c after\x1b[201~'),
    (2.8, b'\x1b[?64;1;2c'), (3.2, b'z')] if mode == 'paste' else []

pid, fd = pty.fork()
if pid == 0:
    os.execvpe('sh', ['sh', '-c', inner], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, 200, 0, 0))

start = time.time()
duration = 8.0 if mode == 'late' else 5.0
seen = {}
buf = b''
pending = []
termtype = None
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
    if termtype is None and now - start >= 4.0:
        termtype = subprocess.run(['tmux', '-L', sock, 'list-clients', '-F', '#{client_termtype}'],
                                  env=env, capture_output=True, text=True).stdout.strip()

os.write(fd, b'\x02d')
time.sleep(1.0)
status = os.waitpid(pid, os.WNOHANG)
subprocess.run(['tmux', '-L', sock, 'kill-server'], env=env, capture_output=True)
print('pane=%r' % open(LOG, 'rb').read())
print('termtype=%s' % (termtype or ''))
