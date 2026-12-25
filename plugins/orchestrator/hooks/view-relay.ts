// hooks/view-relay.ts
// The program a remote view runs between its ssh and its tmux client (remote-view.ts viewCommand):
// python3, standard library only, sent in the command line itself since the remote holds no copy of it.
//
// tmux asks the terminal about itself when a client attaches (primary and secondary device attributes,
// the terminal's name, the synchronized-output mode, the colours, the theme) and waits 5 seconds for
// each answer (tty.c TTY_QUERY_TIMEOUT). An answer that comes later, or a second one, is no longer an
// answer to tmux: it is read as typed keys, `ESC [` as Alt-[, the answer to the terminal's name as Alt-P,
// which opens the host's model picker, the rest as text in the prompt box. Seen 2026-12-02 in the
// remote view of a home server on mini-tech2: « ?64;1;2;4;6;17;18;21;22;52c>64;2500;0c » in the box.
//
// The relay runs the tmux client on a terminal of its own and passes every byte both ways, with one
// exception: an answer of the terminal is passed only while a query of its kind is open (asked less than
// WINDOW seconds ago, once per query). Any other answer is dropped. WINDOW is under tmux's 5 seconds
// and the relay stands next to tmux, so what it passes, tmux still takes for an answer. The theme
// report (ESC [ ? 997 ; N n) is no such answer: tmux reads it whenever it comes, as the terminal's
// announcement of a change of theme, never as typed text, so it always passes. A half answer, or an
// ESC [ ending a read, is held up to HOLD seconds for the rest. What lies between a bracketed paste's
// markers (ESC [ 200 ~ and ESC [ 201 ~) is the user's text, whatever it holds, and passes whole, from
// one chunk to the next. The gaps left: a bare ESC ending a read, ahead of the rest of a paste's start
// marker or of an answer, is never held (an Escape key must not wait), nor is ESC P or ESC ] 1: that paste, that answer pass
// unprotected, as before the relay. The relay ends as its tmux client does, with its status; when the
// terminal hangs up, its client is hung up and so detached. Without a terminal on its input, or without
// python3, the view runs tmux alone (remote-view.ts).
//
// The relay also answers the two questions of this Mac's voice relay (voice_view.py). A Space it marks is
// kept, and « start » answered, only where the pane the view shows has an empty prompt box (the cursor in
// its first column of text, a rule above and below, nothing typed). Any other pane is given the Space.
// Before the dictated text or the keys set aside, « empty » is answered only where that same pane still has
// an empty prompt box, else « busy ». Neither question reads a prompt while keys read before it are still
// on their way to tmux: the Space is given, the second answer is « busy ». It says « ready » as it starts,
// which is what lets that relay mark a Space at all.
//
// It also shows what that relay says of a dictation (the recording sign, the words as they are heard, why a
// text was not given) on the bottom line of this view's client and of no other, with tmux's own
// display-message: nothing is written into the terminal's stream nor typed in the pane, a key typed
// meanwhile reaches the pane, and an empty line clears it. One tmux command runs at a time and is never
// waited for; the last line asked for wins. It says « shows » after « ready », which is what lets that relay
// ask for a line at all.
//
// No backtick and no dollar followed by a brace below: this is a template literal read as raw text.
export const VIEW_RELAY = String.raw`import os, sys, pty, select, signal, fcntl, termios, tty, time, re, errno, subprocess

WINDOW = 4.0
HOLD = 0.5
CAP = 1 << 20
argv = sys.argv[2:]
if not os.isatty(0):
    os.execvp(argv[0], argv)

CLASSES = (
    (b'\x1b[c', re.compile(rb'\x1b\[\?[0-9;]*c')),
    (b'\x1b[>c', re.compile(rb'\x1b\[>[0-9;]*c')),
    (b'\x1b[>q', re.compile(rb'\x1bP>\|[^\x1b]*\x1b\\')),
    (b'\x1b[?2026$p', re.compile(rb'\x1b\[\?2026;[0-9]\$y')),
    (b'\x1b]10;?', re.compile(rb'\x1b\]10;[^\x07\x1b]*(?:\x07|\x1b\\)')),
    (b'\x1b]11;?', re.compile(rb'\x1b\]11;[^\x07\x1b]*(?:\x07|\x1b\\)')),
)
HALF = re.compile(rb'\x1b(?:\[(?:[?>][0-9;]*\$?|2(?:0(?:0)?)?)?|P>[^\x1b]*\x1b?|\]1[01];?[^\x07\x1b]*\x1b?|\](?:7(?:7(?:7(?:1(?:;[a-z]*(?:;[0-9a-f]*)?)?)?)?)?)?)')
ASK = b'\x1b]7771;space\x07'
CHECK = b'\x1b]7771;check\x07'
SHOW = re.compile(rb'\x1b\]7771;show;((?:[0-9a-f]{2})*)\x07')
started = None  # the pane 'start' was answered for
client = None  # this view's tmux client, by its name
wanted = None  # the line the client is to show next
showing = None  # the tmux command that shows the line before it
STYLE = re.compile(r'\x1b\[([0-9;:]*)m')
PASTE = b'\x1b[200~'
PASTE_END = b'\x1b[201~'
pasting = False
ptail = b''
slots = [[] for _ in CLASSES]
tail = b''


def asked(chunk):
    global tail
    buf = tail + chunk
    now = time.monotonic()
    for k, (query, _) in enumerate(CLASSES):
        i = buf.find(query, max(0, len(tail) - len(query) + 1))
        while i >= 0:
            slots[k].append(now + WINDOW)
            i = buf.find(query, i + len(query))
    tail = buf[-12:]


def open_query(k):
    now = time.monotonic()
    while slots[k] and slots[k][0] < now:
        slots[k].pop(0)
    if slots[k]:
        slots[k].pop(0)
        return True
    return False


def typed(row):
    # The row's text the user typed: a hint is dimmed, and where the CLI draws its own cursor, the
    # inverse cell right before dimmed text is that cursor on the hint's first letter.
    runs, dim, inverse, at = [], False, False, 0
    for m in STYLE.finditer(row):
        runs.append((row[at:m.start()], dim, inverse))
        at = m.end()
        codes, i = m.group(1).split(';'), 0
        while i < len(codes):
            if codes[i] in ('38', '48'):
                i += 3 if codes[i + 1:i + 2] == ['5'] else 5
                continue
            if codes[i] in ('', '0'):
                dim = inverse = False
            elif codes[i] in ('2', '22'):
                dim = codes[i] == '2'
            elif codes[i] in ('7', '27'):
                inverse = codes[i] == '7'
            i += 1
    runs.append((row[at:], dim, inverse))
    runs = [run for run in runs if run[0]]
    return ''.join(text for k, (text, dim, inverse) in enumerate(runs)
                   if not dim and not (inverse and k + 1 < len(runs) and runs[k + 1][1]))


def blank_prompt():
    # The pane the view shows, where its prompt box is empty; else None.
    try:
        session = argv[argv.index('-t') + 1].split(':')[0] + ':'
        tmux = [argv[0], '-u', '-L', argv[argv.index('-L') + 1]]
        read = subprocess.run(tmux + ['display-message', '-p', '-t', session, '#{pane_id} #{pane_in_mode} #{cursor_x} #{cursor_y}', ';',
                                      'capture-pane', '-p', '-e', '-t', session],
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=2, check=True).stdout
        head, *rows = read.decode('utf-8', 'replace').split('\n')
        pane, mode, x, y = head.split()
        y = int(y)
        if mode != '0' or x != '2' or y < 1:
            return None
        above, row, below = (STYLE.sub('', line) for line in rows[y - 1:y + 2])
        empty = (above.startswith('\u2500') and below.startswith('\u2500') and row.startswith('\u276f\xa0')
                 and not typed(rows[y]).replace('\u276f', '').strip())
        return pane if empty else None
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None


def shown():
    # The line asked for last, on this view's client alone; empty, the line is cleared.
    global client, wanted, showing
    if wanted is None or (showing is not None and showing.poll() is None):
        return
    line, wanted = re.sub(r'[\x00-\x1f\x7f-\x9f]', ' ', wanted).replace('#', '##'), None
    try:
        tmux = [argv[0], '-u', '-L', argv[argv.index('-L') + 1]]
        if client is None:
            rows = subprocess.run(tmux + ['list-clients', '-F', '#{client_pid} #{client_name}'], stdin=subprocess.DEVNULL,
                                  capture_output=True, timeout=2, check=True).stdout.decode('utf-8', 'replace').split('\n')
            client = [row.split(' ', 1)[1] for row in rows if row.split(' ', 1)[0] == str(pid)][0]
        showing = subprocess.Popen(tmux + ['display-message', '-c', client, '-d', '0' if line else '1', '--', line or ' '],
                                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass


def filtered(data):
    global pasting, ptail, started, wanted
    out = bytearray()
    i = 0
    while True:
        if pasting:
            k = (ptail + data[i:]).find(PASTE_END)
            if k < 0:
                out += data[i:]
                ptail = (ptail + data[i:])[-5:]
                return bytes(out), b''
            end = i + k + len(PASTE_END) - len(ptail)
            out += data[i:end]
            i = end
            pasting = False
            ptail = b''
        j = data.find(b'\x1b', i)
        if j < 0:
            out += data[i:]
            return bytes(out), b''
        out += data[i:j]
        if data.startswith(PASTE, j):
            out += PASTE
            i = j + len(PASTE)
            pasting = True
            continue
        if data.startswith(ASK, j):
            # Keys not yet given to tmux are not on its screen: the line they make cannot be read.
            pane = None if out or to_child else blank_prompt()
            if pane:
                started = pane
                to_term.extend(b'\x1b]7771;start\x07')
            else:
                out += b' '
            i = j + len(ASK)
            continue
        if data.startswith(CHECK, j):
            same = started is not None and not out and not to_child and blank_prompt() == started
            to_term.extend(b'\x1b]7771;empty\x07' if same else b'\x1b]7771;busy\x07')
            started = None
            i = j + len(CHECK)
            continue
        m = SHOW.match(data, j)
        if m:
            wanted = bytes.fromhex(m.group(1).decode()).decode('utf-8', 'replace')
            i = m.end()
            continue
        for k, (_, answer) in enumerate(CLASSES):
            m = answer.match(data, j)
            if m:
                if open_query(k):
                    out += m.group()
                i = m.end()
                break
        else:
            if HALF.fullmatch(data, j):
                return bytes(out), data[j:]
            out += b'\x1b'
            i = j + 1


saved = termios.tcgetattr(0)
size = fcntl.ioctl(0, termios.TIOCGWINSZ, b'\0' * 8)
pid, master = pty.fork()
if pid == 0:
    try:
        termios.tcsetattr(0, termios.TCSANOW, saved)
        fcntl.ioctl(0, termios.TIOCSWINSZ, size)
        os.execvp(argv[0], argv)
    except OSError as e:
        sys.stderr.write('%s: %s\n' % (argv[0], e.strerror))
    os._exit(127)

tty.setraw(0)
for fd in (0, 1, master):
    os.set_blocking(fd, False)


def resized(*_):
    fcntl.ioctl(master, termios.TIOCSWINSZ, fcntl.ioctl(0, termios.TIOCGWINSZ, b'\0' * 8))


def hung_up(*_):
    try:
        os.kill(pid, signal.SIGHUP)
    except OSError:
        pass


signal.signal(signal.SIGWINCH, resized)
signal.signal(signal.SIGHUP, hung_up)
signal.signal(signal.SIGTERM, hung_up)

to_term = bytearray(b'\x1b]7771;ready\x07\x1b]7771;shows\x07')
to_child = bytearray()
held = b''
hold_until = 0.0
reading = True
child_open = True
while child_open or to_term:
    rl, wl = [], []
    if child_open and len(to_term) < CAP:
        rl.append(master)
    if reading and len(to_child) < CAP:
        rl.append(0)
    if to_term:
        wl.append(1)
    if to_child:
        wl.append(master)
    shown()
    wait = max(0.0, hold_until - time.monotonic()) if held else None
    if wanted is not None:  # behind a command still running
        wait = 0.05 if wait is None else min(wait, 0.05)
    try:
        r, w, _ = select.select(rl, wl, [], wait)
    except InterruptedError:
        continue
    if held and time.monotonic() >= hold_until:
        to_child += held
        held = b''
    try:
        if master in r:
            try:
                d = os.read(master, 65536)
            except BlockingIOError:
                d = None
            except OSError:
                d = b''
            if d == b'':
                child_open = False
            elif d:
                asked(d)
                to_term += d
        if 0 in r:
            try:
                d = os.read(0, 65536)
            except BlockingIOError:
                d = None
            except OSError:
                d = b''
            if d == b'':
                reading = False
                hung_up()
            elif d:
                passed, held = filtered(held + d)
                to_child += passed
                hold_until = time.monotonic() + HOLD
        if 1 in w:
            try:
                del to_term[:os.write(1, to_term)]
            except BlockingIOError:
                pass
        if master in w:
            try:
                del to_child[:os.write(master, to_child)]
            except BlockingIOError:
                pass
            except OSError:
                to_child.clear()
    except OSError:
        break

try:
    termios.tcsetattr(0, termios.TCSANOW, saved)
except termios.error:
    pass
status = os.waitpid(pid, 0)[1]
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
`
