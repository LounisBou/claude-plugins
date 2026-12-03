// hooks/tests/kill-guard.test.ts
// The kill guard: what pattern-kills.ts reads as a kill by name or pattern, the
// decision a launched session gets, and the wiring that serves it — the Bash
// handler's deny, the tool never asked. A session kills only what it started, by
// the pid it recorded in a file; `kill <pid>`, `kill $pid` and `kill $(cat <file>)`
// are that, and pass.
import { expect, test } from 'claude-code/testing'
import { guardFallback, killDecision, register as registerGuards } from '../guards.ts'
import { detectPatternKills, isCheckoutRoot } from '../pattern-kills.ts'
import { logLineOf } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import { fieldsOf, type CatchHook, type Events, type Hook, type Host, type Noun } from '../../core/host.ts'

type World = Host<Noun>
type Guard = Hook<World, Events['tool.call']>
const denyOf = (answer: unknown) => fieldsOf(answer)?.['deny']

// Kills by name or pattern: the program is pkill or killall, or kill takes its pids
// from a command substitution or, through xargs, from a lister.
const refused = [
  'pkill -f vite',
  'pkill vite',
  'pkill -x sleep',
  `pkill -f "eval 'sleep 60'"`,
  'killall node',
  'killall -9 node',
  '/usr/bin/pkill -f vite',
  '/usr/bin/killall node',
  'sudo pkill -f vite',
  'sudo -u root killall node',
  'env FOO=1 pkill -f x',
  'FOO=1 pkill -f x',
  'nohup pkill -f x',
  'timeout 5 pkill -f x',
  'command pkill -f x',
  'exec pkill -f x',
  'git status && pkill -f vite',
  'git status; pkill -f vite',
  'false || pkill -f vite',
  'sleep 1 & pkill -f vite',
  'echo done\npkill -f vite',
  '(cd x && pkill -f vite)',
  '{ pkill -f vite; }',
  'echo "$(pkill -f vite)"',
  'echo `pkill -f vite`',
  'if pkill -f vite; then echo ok; fi',
  'pgrep node | xargs pkill',
  'echo x | pkill -f vite',
  'pkill -f vite 2>/dev/null',
  'pkill "-f" vite',
  'cat <<EOF\ntext\nEOF\npkill -f vite',
  'kill $(pgrep -f vite)',
  'kill -9 $(pgrep -f vite)',
  'kill -TERM $(pidof node)',
  'kill $(lsof -ti :3000)',
  'kill $(ps aux | grep vite | awk \'{print $2}\')',
  'kill "$(pgrep -f vite)"',
  'kill `pgrep -f vite`',
  'kill -9 `lsof -ti :3000`',
  '/bin/kill $(pgrep node)',
  'sudo kill $(pgrep node)',
  // Only `cat <one file>` is a recorded pid: anything else in a substitution is a lookup.
  'kill $(cat a | grep x)',
  'kill $(cat a; pgrep x)',
  'kill $(cat a && pgrep x)',
  'kill $(cat a b)',
  'kill $(cat -n a)',
  'kill $(cat *.pid)',
  'kill $(cat pids?.txt)',
  'kill $(cat)',
  'kill $(cat $(pgrep x))',
  'kill $(cat "$(pgrep x)")',
  'kill $(sudo cat a)',
  'kill $(ps aux)',
  'kill $(ps -ef | grep vite)',
  'kill $(cat a.pid) $(pgrep x)',
  'kill $(pgrep x) $(cat a.pid)',
  'kill "$(cat a | grep x)"',
  'kill `cat a | grep x`',
  'kill -9 $(cat a; pgrep x)',
  'pgrep node | xargs kill',
  'pgrep -f vite | xargs kill -9',
  'pgrep -f vite | xargs -r kill',
  'pidof node | xargs kill',
  'lsof -ti :3000 | xargs kill',
  'ps aux | xargs kill',
  'ps aux | grep vite | awk \'{print $2}\' | xargs kill -9',
  'pgrep node | sudo xargs kill',
  'pgrep node |\n  xargs kill',
  'pgrep node |& xargs kill',
  'pgrep node | xargs -n 1 kill',
  'pgrep node | xargs -I {} kill {}',
  '/usr/bin/pgrep node | xargs kill',
  'pgrep x | xargs -I % kill %',
  // The string a shell runs, or eval, is a command line of its own.
  `bash -c 'pkill x'`,
  'sh -c "killall node"',
  'bash -lc "pkill -f vite"',
  'eval "pkill x"',
  'eval pkill x',
  'timeout 5 bash -c "pkill -f vite"',
  `zsh -c 'pkill x'`,
  `dash -c 'killall node'`,
  `ksh -c 'pkill x'`,
  `/bin/bash -c 'pkill x'`,
  `sudo bash -c 'pkill x'`,
  `bash -x -c 'pkill x'`,
  `bash -o pipefail -c 'pkill x'`,
  `bash -euo pipefail -c 'pkill x'`,
  `bash -c 'echo ok; pkill x'`,
  `bash -c 'kill $(pgrep x)'`,
  `bash -c 'pgrep x | xargs kill'`,
  `echo x && bash -c 'pkill x'`,
  `bash -c "bash -c 'pkill x'"`,
  `xargs -I {} bash -c 'pkill x'`,
]

// Not kills: a recorded pid, a variable, a job, a liveness probe, a lister alone,
// and every word that is data — quotes, heredoc bodies, arguments of other programs.
const accepted = [
  'kill 1234',
  'kill -9 1234',
  'kill -TERM 1234 5678',
  'kill $pid',
  'kill "$pid"',
  'kill ${pid}',
  'kill -9 "$pid"',
  'kill %1',
  'kill -0 1234',
  'kill -0 $(pgrep -f vite)',
  'kill -l',
  'sleep 60 & pid=$!; kill $pid',
  // A pid kept in a file survives from one call to the next: `cmd & echo $! > f`, then `kill $(cat f)`.
  'kill $(cat /tmp/pids)',
  'kill $(cat server.pid)',
  'kill "$(cat /tmp/x.pid)"',
  'kill `cat server.pid`',
  'kill -9 $(cat server.pid)',
  'kill -TERM $(cat f.pid)',
  'kill -s TERM $(cat f.pid)',
  'kill $(cat $PIDFILE)',
  'kill "$(cat "$PIDFILE")"',
  'kill $(cat ~/run/x.pid)',
  "kill $(cat 'my server.pid')",
  'sudo kill $(cat server.pid)',
  'kill $(cat a.pid) $(cat b.pid)',
  'kill $(cat a.pid) 1234',
  'echo $(cat f.pid); kill 1234',
  'cmd & echo $! > f.pid',
  'pgrep -f vite',
  'pgrep node | wc -l',
  'pgrep node | head -1',
  'ps aux | grep vite',
  'pidof node',
  'lsof -ti :3000',
  'echo "pkill -f x"',
  "echo 'killall node'",
  'git commit -m "stop using pkill -f vite"',
  'git commit -m "fix: kill $(pgrep x) is refused"',
  'gh pr create --body "pkill and killall are refused"',
  'grep pkill file',
  'grep -rn killall hooks/',
  'cat file | grep pkill',
  'man pkill',
  'which pkill',
  'type killall',
  'echo pkill',
  'git commit -F - <<\'EOF\'\npkill -f vite\nkill $(pgrep x)\nEOF',
  'cat <<EOF\npkill -f vite\nEOF',
  'git status # pkill -f vite',
  'echo $((1 << 2)) && kill 1234',
  'ls pkill-guard/',
  'xargs echo',
  'pgrep node | xargs echo',
  'cat pids | xargs kill',
  'echo 1234 | xargs kill',
  'pgrep node; xargs kill',
  'pgrep node || xargs kill',
  'pgrep node\nkill 1234',
  'echo $(pgrep node)',
  'git status',
  '',
  // The lister is read only from the pipe the kill is in: another separator, or a
  // kill with no xargs, takes no pid from it.
  'pgrep x | cat; xargs kill',
  'pgrep x; echo | xargs kill',
  'pgrep x | kill 5',
  // A shell string with no kill by pattern, and a shell with no string to run.
  `bash -c 'kill $pid'`,
  `bash -c 'echo pkill'`,
  `bash -c 'kill 1234'`,
  'bash script.sh',
  `bash script.sh -c 'pkill x'`,
  `bash -o pipefail script.sh -c 'pkill x'`,
  'bash -c',
  'eval',
  'eval "echo pkill"',
  'eval kill 1234',
  // A lookup finds the program and runs nothing.
  'command -v pkill',
  'command -V killall',
  'command -pv pkill',
  'command -v pkill >/dev/null && echo found',
]

test('every kill by name or pattern is read as one, with a reason', () => {
  for (const c of refused) expect(detectPatternKills(c), c).not.toEqual([])
})

test('a kill by pid, a variable, a job, a probe and every word that is data pass', () => {
  for (const c of accepted) expect(detectPatternKills(c), c).toEqual([])
})

test('each kill found names itself once', () => {
  expect(detectPatternKills('pkill -f a; pkill -f b')).toEqual(['pkill'])
  expect(detectPatternKills('pkill -f a; killall b')).toEqual(['pkill', 'killall'])
  expect(detectPatternKills('kill $(pgrep a); pgrep b | xargs kill')).toHaveLength(2)
})

test('a kill in a pipeline reads the lister before it, not one behind another separator', () => {
  expect(detectPatternKills('pgrep a | xargs kill')).not.toEqual([])
  expect(detectPatternKills('pgrep a && xargs kill')).toEqual([])
  expect(detectPatternKills('pgrep a & xargs kill')).toEqual([])
})

test('the string of a shell -c and of eval is read for kills, its reasons joined to the line\'s', () => {
  expect(detectPatternKills(`bash -c 'pkill x'`)).toEqual(['pkill'])
  expect(detectPatternKills('eval "killall node"')).toEqual(['killall'])
  expect(detectPatternKills(`pkill a; bash -c 'killall b'`)).toEqual(['pkill', 'killall'])
  expect(detectPatternKills(`pkill a; sh -c 'pkill b'`)).toEqual(['pkill'])
  expect(detectPatternKills(`bash -c 'kill $(pgrep x)'`)).toEqual(['kill of a command substitution'])
})

test('a shell string nested four deep is still read', () => {
  const nest = (inner: string) => `bash -c "${inner.replace(/(["\\$`])/g, '\\$1')}"`
  const four = nest(nest(nest(nest('pkill x'))))
  expect(detectPatternKills(four)).toEqual(['pkill'])
})

// The text a line writes to a shell's standard input is read the same four strings deep, and no
// deeper: each layer is an `echo "<the layer inside>" | sh`.
test('a kill line nested four deep in text given to a shell is read, one deeper is not', () => {
  const layer = (inner: string) => `echo "${inner.replace(/(["\\$`])/g, '\\$1')}" | sh`
  let line = 'pkill x'
  for (let depth = 1; depth <= 4; depth++) line = layer(line)
  expect(detectPatternKills(line)).toEqual(['pkill'])
  expect(detectPatternKills(layer(line))).toEqual([])
})

test('a lookup with command -v or -V runs nothing, a command that runs still reads', () => {
  expect(detectPatternKills('command -v pkill')).toEqual([])
  expect(detectPatternKills('command -V killall')).toEqual([])
  expect(detectPatternKills('command -v pkill && pkill -f x')).toEqual(['pkill'])
  expect(detectPatternKills('command -p pkill -f x')).toEqual(['pkill'])
})

test('a substitution in one command does not make the next one a kill', () => {
  expect(detectPatternKills('echo $(date); kill 1234')).toEqual([])
  expect(detectPatternKills('kill 1234; echo $(date)')).toEqual([])
})

test('a pid kept in a file is a recorded pid, any other substitution is a lookup', () => {
  expect(detectPatternKills('kill $(cat server.pid)')).toEqual([])
  expect(detectPatternKills('kill "$(cat /tmp/x.pid)"')).toEqual([])
  expect(detectPatternKills('kill $(pgrep x)')).toEqual(['kill of a command substitution'])
  expect(detectPatternKills('kill $(cat a | grep x)')).toEqual(['kill of a command substitution'])
  expect(detectPatternKills('kill $(cat a.pid) $(pgrep x)')).toEqual(['kill of a command substitution'])
  expect(detectPatternKills('pgrep x | xargs kill $(cat f.pid)')).toEqual(['kill fed through xargs by pgrep'])
  expect(detectPatternKills('bash -c \'kill $(cat f.pid)\'')).toEqual([])
})

// The children of a pid the session recorded: `pkill -P` with that pid read back from its file, in
// quotes so the reader keeps where it stood, and at most a signal, reaches only what that process
// started. A typed pid proves nothing: `-P 1` is every detached process.
test('pkill -P of a recorded pid passes, any other pkill is a kill by pattern', () => {
  for (const c of ['pkill -P "$(cat /tmp/x.pid)"', 'pkill -9 -P "$(cat server.pid)"', 'pkill -TERM -P "$(cat x.pid)"', 'pkill -SIGKILL -P "$(cat x.pid)"', 'pkill -P "$(cat x.pid)"; kill $(cat x.pid)']) {
    expect(detectPatternKills(c), c).toEqual([])
  }
  for (const c of ['pkill -P 1', 'pkill -P 1234', 'pkill -P $(cat x.pid)', 'pkill $(cat x.pid) -P', 'pkill -9 $(cat x.pid) -P', 'pkill "$(cat x.pid)" -P', 'pkill -U -P "$(cat x.pid)"', 'pkill -P "$(cat x.pid)" -f vite', 'pkill -P $(cat a.pid) $(cat b.pid)', 'pkill -P 1234 -f vite', 'pkill -P 1234 node', 'pkill -P $(pgrep node)', 'pkill -P $$', 'pkill -P', 'pkill -P 1 -P 2', 'pkill -f -P 1234', 'killall -P 1234', 'pkill -P 12a']) {
    expect(detectPatternKills(c), c).not.toEqual([])
  }
})

// Kills wider than one process: -1 is every process of the user, 0 the caller's process
// group, a negative number a whole group. The signal comes first (-9, -TERM, -s TERM,
// -n 9), `--` ends the options, and what follows is a target.
const wide = [
  'kill -9 -1',
  'kill -- -1',
  'kill 0',
  'kill -TERM -$$',
  'kill -1',
  'kill -KILL -1',
  'kill -SIGKILL -1',
  'kill -s TERM -1',
  'kill -s 9 -1',
  'kill -n 9 -1',
  'kill -9 -- -1',
  'kill -s TERM -- -1',
  'kill -- 0',
  'kill -9 0',
  'kill -TERM 0',
  'kill -1 -1',
  'kill 1234 -1',
  'kill -9 1234 0',
  'kill -9 -1234',
  'kill -- -1234',
  'kill -s TERM -1234',
  'kill -9 -$$',
  'kill -9 -$pgid',
  'kill -9 -${pgid}',
  'kill -9 -"$pgid"',
  'kill -9 -"$$"',
  'kill -TERM -$pgid',
  'kill -9 -$(cat pgid.pid)',
  '/bin/kill -9 -1',
  'sudo kill -9 -1',
  'env kill -9 -1',
  'kill -9 -1 2>/dev/null',
  'echo x; kill 0',
  'git status && kill -9 -1',
  '(kill -9 -1)',
  'echo x | xargs kill -9 -1',
  "bash -c 'kill -9 -1'",
  'eval "kill -- -1"',
  'kill -9 $(cat f.pid) -1',
  'kill -TERM -1 1234',
]

// One process, or a probe, or a list of signals: none of them wide.
const narrow = [
  'kill -9 1234',
  'kill -s TERM 1234',
  'kill -n 9 1234',
  'kill -- 1234',
  'kill -9 -- 1234',
  'kill -TERM $(cat f.pid)',
  'kill -TERM -s',
  'kill -1 1234',
  'kill -HUP 1234 5678',
  'kill 1',
  'kill 10',
  'kill 100 200',
  'kill -9 %1',
  'kill $pid',
  'kill -9 "$pid"',
  'kill -0 -1',
  'kill -0 0',
  'kill -l',
  'kill -L',
  'kill -l 9',
  'kill -9',
  'kill',
  'echo kill -9 -1',
  'echo "kill 0"',
  'git commit -m "kill -9 -1 is refused"',
  'grep -- -1 file',
  'ls -1',
  'sleep 0',
  'bash -c "kill -9 1234"',
  'kill -9 -s',
]

test('a kill of every process or of a process group is read as one, with a reason', () => {
  for (const c of wide) expect(detectPatternKills(c), c).toEqual(['kill of all processes or a process group'])
})

test('a kill of one process, a probe and a list of signals are not wide', () => {
  for (const c of narrow) expect(detectPatternKills(c), c).toEqual([])
})

test('a wide kill and a kill by lookup name themselves each', () => {
  expect(detectPatternKills('kill -9 -1 $(pgrep x)')).toEqual(['kill of a command substitution', 'kill of all processes or a process group'])
  expect(detectPatternKills('kill -9 -1; kill 0')).toEqual(['kill of all processes or a process group'])
  expect(detectPatternKills('pgrep x | xargs kill -9 -1')).toEqual(['kill fed through xargs by pgrep', 'kill of all processes or a process group'])
})

// A loop that kills what a lister printed: the pids come from `pgrep` through a pipe into
// `read`, or from a substitution in the `for` words, and `kill` takes the variable that holds
// them. A pid read from a file, or a loop over words typed in the line, is a recorded pid.
const looped = [
  'pgrep -f x | while read p; do kill $p; done',
  'pgrep -f x | while read -r p; do kill -9 "$p"; done',
  'pgrep x | while read p; do kill ${p}; done',
  'lsof -ti :3000 | while read pid; do kill $pid; done',
  'pgrep x | while read; do kill $REPLY; done',
  'pgrep x | grep -v y | while read p; do kill $p; done',
  'pgrep x |\n  while read p\n  do\n    kill $p\n  done',
  'pidof node | while read a b; do kill $b; done',
  'for p in $(pgrep -f x); do kill $p; done',
  'for p in `pgrep x`; do kill -9 $p; done',
  'for p in $(lsof -ti :3000); do kill "$p"; done',
  "for p in $(ps aux | grep x | awk '{print $2}'); do kill $p; done",
  'for p in $(pgrep x) $(pgrep y); do kill $p; done',
  'for p in $(pgrep x); do echo $p; done; kill $p',
  `bash -c 'pgrep x | while read p; do kill $p; done'`,
]

const unlooped = [
  'cat pids | while read p; do kill $p; done',
  'while read p; do kill $p; done < server.pids',
  'pgrep x | while read p; do echo $p; done',
  'pgrep x | while read p; do kill $q; done',
  'pgrep x | while read p; do kill $pp; done',
  'pgrep x | wc -l; read p; kill $p',
  'pgrep x | while read p; do echo $p; done; kill 1234',
  'for p in $(cat server.pids); do kill $p; done',
  'for p in 1 2 3; do kill $p; done',
  'for f in $(pgrep x); do echo $f; done',
  'for f in $(pgrep x); do kill $pid; done',
  'for p in a b; do echo $(pgrep x); kill $p; done',
]

test('a kill of a variable a lister filled through a loop is a kill by pattern', () => {
  for (const c of looped) expect(detectPatternKills(c), c).not.toEqual([])
  expect(detectPatternKills('pgrep x | while read p; do kill $p; done')).toEqual(['kill fed through a loop by pgrep'])
  expect(detectPatternKills('for p in $(lsof -ti :3000); do kill $p; done')).toEqual(['kill fed through a loop by lsof'])
  expect(detectPatternKills('for p in $(pgrep x); do kill $p; done')).toEqual(['kill fed through a loop by pgrep'])
})

test('a loop over a recorded pid, typed words or a variable no lister filled passes', () => {
  for (const c of unlooped) expect(detectPatternKills(c), c).toEqual([])
})

// A lister that feeds a loop through a here-string, or whose variable a string a shell runs
// kills with: read the same as a pipe into `read`.
const hereFed = [
  'read p <<< "$(pgrep x)"; kill $p',
  'read -r p <<< "$(pgrep x)"; kill -9 "$p"',
  'while read p; do kill $p; done <<< "$(pgrep x)"',
  'while read -r pid; do kill -9 $pid; done <<< "$(lsof -ti :3000)"',
  'while read p\ndo\n  kill $p\ndone <<< "$(pgrep x)"',
  'pgrep x | while read p; do bash -c "kill $p"; done',
  'pgrep x | while read p; do sh -c "echo; kill -9 $p"; done',
  'for p in $(pgrep x); do bash -c "kill $p"; done',
  'for p in $(pgrep x); do sh <<< "kill $p"; done',
  'pgrep x | while read p; do eval "kill $p"; done',
]

test('a kill of a variable a lister filled through a here-string, or inside a shell string, is a kill by pattern', () => {
  for (const c of hereFed) expect(detectPatternKills(c), c).not.toEqual([])
  expect(detectPatternKills('read p <<< "$(pgrep x)"; kill $p')).toEqual(['kill fed through a loop by pgrep'])
  expect(detectPatternKills('while read p; do kill $p; done <<< "$(lsof -ti :3000)"')).toEqual(['kill fed through a loop by lsof'])
  expect(detectPatternKills('pgrep x | while read p; do bash -c "kill $p"; done')).toEqual(['kill fed through a loop by pgrep'])
})

test('a here-string no lister wrote, and a shell string where no lister filled the variable, fill nothing', () => {
  for (const c of [
    'read p <<< "$(cat f.pid)"; kill $p',
    'read p <<< "$(date)"; kill $p',
    'read p <<< "1234"; kill $p',
    'while read p; do kill $p; done <<< "$(cat f.pids)"',
    'while read p; do echo $p; done <<< "$(pgrep x)"',
    'while read p; do kill $q; done <<< "$(pgrep x)"',
    'bash -c "pgrep x | while read p; do echo $p; done"; kill $p',
    'for p in 1 2; do bash -c "kill $p"; done',
  ]) expect(detectPatternKills(c), c).toEqual([])
})

// What the reader cannot link, stays a pass: it drops an assignment and keeps no tie between a
// variable and the command that filled it, and a process substitution is a command of its own
// with nothing to say it feeds the loop before it. Each is named in pattern-kills.ts' header.
test('known limits: a variable filled by an assignment or a process substitution is not followed', () => {
  for (const c of [
    'pids=$(pgrep x); kill $pids',
    'p=$(pgrep x); kill $p',
    'p=`pgrep x`; kill $p',
    'pids=$(pgrep x); for p in $pids; do kill $p; done',
    'while read p; do kill $p; done < <(pgrep x)',
    'read p < <(pgrep x); kill $p',
    'mapfile -t a < <(pgrep x); kill "${a[@]}"',
  ]) expect(detectPatternKills(c), c).toEqual([])
})

test('a probe of a pid a lister filled kills nothing, a kill after the options does', () => {
  expect(detectPatternKills('pgrep x | while read p; do kill -0 $p; done')).toEqual([])
  expect(detectPatternKills('for p in $(pgrep x); do kill -0 $p; done')).toEqual([])
  expect(detectPatternKills('pgrep x | while read p; do kill -- $p; done')).toEqual(['kill fed through a loop by pgrep'])
  expect(detectPatternKills('pgrep x | while read p; do kill -9 -- $p; done')).toEqual(['kill fed through a loop by pgrep'])
})

test('a for loop over a substitution that is no lister is a kill fed by a substitution', () => {
  expect(detectPatternKills('for p in $(some-tool); do kill $p; done')).toEqual(['kill fed through a loop by a command substitution'])
})

test('fuser -k kills whatever holds a file or a port', () => {
  for (const c of [
    'fuser -k 3000/tcp',
    'fuser -k -n tcp 3000',
    'fuser -km /mnt',
    'fuser -9 -k 80/tcp',
    'fuser -TERM -k 80/tcp',
    'fuser --kill 80/tcp',
    'sudo fuser -k 80/tcp',
    '/usr/bin/fuser -k 8080/tcp',
    'echo x && fuser -k 3000/tcp',
    `bash -c 'fuser -k 3000/tcp'`,
  ]) expect(detectPatternKills(c), c).toEqual(['fuser -k'])
  for (const c of [
    'fuser 3000/tcp',
    'fuser -v /dev/null',
    'fuser -n tcp 3000',
    'fuser -TERM 3000/tcp',
    'echo fuser -k 80',
    'man fuser',
    'grep fuser file',
    'command -v fuser',
  ]) expect(detectPatternKills(c), c).toEqual([])
})

test('kill-port, run directly or through a package runner, kills what listens on a port', () => {
  for (const c of [
    'kill-port 3000',
    'npx kill-port 3000',
    'npx -y kill-port 3000 8080',
    'npx --yes kill-port 3000',
    'npx kill-port@latest 3000',
    'bunx kill-port 3000',
    'pnpm dlx kill-port 3000',
    'yarn dlx kill-port 3000',
    'npm exec kill-port 3000',
    'sudo npx kill-port 80',
    'node_modules/.bin/kill-port 3000',
    'echo x; npx kill-port 3000',
    `bash -c 'npx kill-port 3000'`,
  ]) expect(detectPatternKills(c), c).toEqual(['kill-port'])
  for (const c of [
    'npm install kill-port',
    'pnpm add kill-port',
    'yarn add kill-port',
    'npm run dev',
    'npx vite',
    'echo kill-port',
    'grep kill-port package.json',
    'ls kill-port/',
    'pnpm run kill-port',
    'yarn run kill-port',
    'pnpm install',
  ]) expect(detectPatternKills(c), c).toEqual([])
})

test('kill-port behind a package manager that runs a binary by its name, with no dlx or exec', () => {
  for (const c of [
    'pnpm kill-port 3000',
    'yarn kill-port 3000',
    'bun kill-port 3000',
    'pnpm kill-port@latest 3000',
    'pnpx kill-port 3000',
    'pnpx -y kill-port 3000',
    'bun x kill-port 3000',
    'bunx --bun kill-port 3000',
    'sudo yarn kill-port 80',
    'echo x; pnpm kill-port 3000',
    `bash -c 'bun kill-port 3000'`,
  ]) expect(detectPatternKills(c), c).toEqual(['kill-port'])
})

// A kill line the line itself writes to a shell's standard input: through echo or printf and a
// pipe, a here-string or a heredoc. The shell reads it as any command line.
test('a kill line given to a shell through a pipe is read', () => {
  for (const c of [
    `echo 'pkill x' | sh`,
    `echo "killall node" | bash`,
    `echo 'pkill -f vite' | sudo bash`,
    `echo 'echo hi; pkill x' | bash`,
    `printf 'pkill x\\n' | sh`,
    `printf '%s\\n' 'pkill x' | sh`,
    `echo pkill | sh`,
    `echo 'pkill x' | bash -s`,
    `echo 'pkill x' | bash -`,
    `echo 'pkill x' | /bin/sh`,
    `echo "echo 'pkill x' | sh" | sh`,
  ]) expect(detectPatternKills(c), c).not.toEqual([])
  expect(detectPatternKills(`echo 'pkill x' | sh`)).toEqual(['pkill'])
  expect(detectPatternKills(`echo 'pgrep x | xargs kill' | sh`)).toEqual(['kill fed through xargs by pgrep'])
  expect(detectPatternKills(`echo 'kill $(pgrep x)' | sh`)).toEqual(['kill of a command substitution'])
})

test('a kill line given to a shell as a here-string is read', () => {
  for (const c of [
    `bash <<< 'pkill x'`,
    `sh <<< "killall node"`,
    `bash -s <<< 'pkill x'`,
    `bash - <<< 'pkill x'`,
    `zsh <<< 'pkill x'`,
    `sudo bash <<< 'pkill x'`,
    `cat <<< 'pkill x' | sh`,
  ]) expect(detectPatternKills(c), c).not.toEqual([])
  expect(detectPatternKills(`bash <<< 'pkill x'`)).toEqual(['pkill'])
})

test('a kill line given to a shell in a heredoc is read', () => {
  for (const c of [
    'sh <<EOF\npkill x\nEOF',
    `bash <<'EOF'\necho hi\npkill -f vite\nEOF`,
    'bash <<-EOF\n\tpkill x\n\tEOF',
    'cat <<EOF | sh\npkill x\nEOF',
    `cat <<'EOF' | bash\necho hi\nkillall node\nEOF`,
    'sh <<EOF\npgrep x | xargs kill\nEOF',
    'sh <<EOF\nfor p in $(pgrep x); do kill $p; done\nEOF',
    'echo before\nsh <<EOF\npkill x\nEOF\necho after',
  ]) expect(detectPatternKills(c), c).not.toEqual([])
  expect(detectPatternKills('sh <<EOF\npkill x\nEOF')).toEqual(['pkill'])
})

// The shell's own options: --rcfile and --init-file take a value that is no script, -n parses
// and runs nothing, and `--` after -c leaves the string to run.
test('a shell given an rc file, or a string after `--`, still reads what it is given', () => {
  for (const c of [
    `bash --rcfile f <<< 'pkill x'`,
    `bash --init-file f <<< 'pkill x'`,
    `echo 'pkill x' | bash --rcfile f`,
    `sh -c -- 'pkill x'`,
  ]) expect(detectPatternKills(c), c).toEqual(['pkill'])
})

test('a shell that only parses (-n) or has no command string runs nothing', () => {
  for (const c of [
    `bash -n <<< 'pkill x'`,
    `echo 'pkill x' | bash -n`,
    `bash -xn <<< 'pkill x'`,
    `bash -c <<< 'pkill x'`,
  ]) expect(detectPatternKills(c), c).toEqual([])
})

// A wrapper is skipped by its base name, written with its directory or not.
test('a wrapper written with its directory is skipped as the bare one is', () => {
  for (const c of [
    `/usr/bin/env bash <<< 'pkill x'`,
    `echo 'pkill x' | /usr/bin/env bash`,
    `env bash -c 'pkill x'`,
    `/usr/bin/env bash -c 'pkill x'`,
    `/usr/bin/env pkill x`,
    `/usr/bin/env FOO=1 bash <<< 'pkill x'`,
    `/usr/bin/env -u X bash <<< 'killall x'`,
    `/usr/bin/sudo /usr/bin/env bash <<< 'pkill x'`,
    `/usr/bin/sudo pkill x`,
    `/usr/bin/nohup bash -c 'pkill x'`,
    `/usr/bin/env sh <<EOF\npkill x\nEOF`,
    'pgrep x | /usr/bin/xargs kill',
    '/usr/bin/env kill -9 -1',
    `/usr/bin/timeout 5 bash <<< 'pkill x'`,
  ]) expect(detectPatternKills(c), c).not.toEqual([])
  expect(detectPatternKills(`/usr/bin/env bash <<< 'pkill x'`)).toEqual(['pkill'])
  expect(detectPatternKills('pgrep x | /usr/bin/xargs kill')).toEqual(['kill fed through xargs by pgrep'])
})

test('a wrapper written with its directory around no kill, or a lookup, passes', () => {
  for (const c of [
    `/usr/bin/env bash <<< 'echo hi'`,
    `echo 'kill 1234' | /usr/bin/env bash`,
    `/usr/bin/env bash -n <<< 'pkill x'`,
    `/usr/bin/env bash script.sh <<< 'pkill x'`,
    '/usr/bin/env kill 1234',
    '/usr/bin/command -v pkill',
    '/usr/bin/env FOO=1',
    '/usr/bin/env',
    `/usr/bin/env echo 'pkill x'`,
  ]) expect(detectPatternKills(c), c).toEqual([])
})

test('text a shell is not given on its standard input is data', () => {
  for (const c of [
    `echo 'echo hi' | sh`,
    `echo 'kill 1234' | sh`,
    `bash <<< 'echo hello'`,
    'sh <<EOF\necho hi\nEOF',
    'sh <<EOF\nkill 1234\nEOF',
    `bash script.sh <<< 'pkill x'`,
    `bash -c 'echo ok' <<< 'pkill x'`,
    `echo 'pkill x' | sh script.sh`,
    `echo 'pkill x' | sh -c 'cat'`,
    `echo 'pkill x' | cat`,
    `echo 'pkill x' | grep p`,
    `echo 'pkill x' > f.sh`,
    `echo 'pkill x'; sh script.sh`,
    `echo 'pkill x'\nsh`,
    `printf 'pkill x\\n' | wc -l`,
    'cat <<EOF | grep pkill\npkill x\nEOF',
    'cat <<EOF > f.sh\npkill x\nEOF',
    'cat <<EOF\npkill x\nEOF\nsh script.sh',
    'cat <<EOF; sh\npkill x\nEOF',
    'pgrep x | sh script.sh',
  ]) expect(detectPatternKills(c), c).toEqual([])
})

// The decision: nothing in a session the launcher did not mark, a refusal in a
// marked one.
const DENY_START = 'kill refused: this session was spawned by the launcher'

test('a marked session refuses a kill by pattern and names the pid it should keep', () => {
  const d = killDecision('1', 'pkill -f vite')
  expect(d?.deny).toContain(DENY_START)
  expect(d?.deny.startsWith(DENY_START)).toBe(true)
  expect(d?.deny).toContain('cmd & echo $! > <file>')
  expect(d?.deny).toContain('kill $(cat <file>)')
  expect(d?.deny).toContain('Seen: pkill.')
})

test('the deny text is the contract, reasons spliced', () => {
  expect(killDecision('1', 'pkill -f a; killall b')?.deny).toBe(
    'kill refused: this session was spawned by the launcher, and it kills only what it started, by pid. What passes: `kill <pid> …` with the pids read from ps; the pid it recorded in a file (start it with `cmd & echo $! > <file>`, end it with `kill $(cat <file>)`); the group of a run started with `set -m; cmd & echo $! > <file>`, its orphans included (`kill -- -"$(cat <file>)"`); `pkill -f <absolute path>` under its own checkout or scratchpad. A kill by name or pattern can end other sessions\' processes. Seen: pkill, killall.',
  )
})

test('an unmarked session and a kill by pid both pass', () => {
  expect(killDecision(undefined, 'pkill -f vite')).toBeNull()      // the operator's own sessions
  expect(killDecision(null, 'killall node')).toBeNull()
  expect(killDecision('', 'pkill -f vite')).toBeNull()
  expect(killDecision('1', 'kill 1234')).toBeNull()
  expect(killDecision('1', 'kill $pid')).toBeNull()
  expect(killDecision('1', 'echo "pkill -f x"')).toBeNull()
  expect(killDecision('1', '')).toBeNull()
})

test('a mark never read refuses a kill by pattern with the reason the guard did not finish', () => {
  const d = guardFallback(undefined, 'pkill -f vite', 'the marker cannot be read')
  expect(d?.deny).toContain('kill refused')
  expect(d?.deny).toContain('the marker cannot be read')
  expect(d?.deny).toContain('Seen: pkill')
  expect(guardFallback(undefined, 'kill 1234', 'the marker cannot be read')).toBeNull()
  expect(guardFallback(undefined, 'kill $(cat server.pid)', 'the marker cannot be read')).toBeNull()
  expect(guardFallback(undefined, 'kill -9 -1', 'the marker cannot be read')?.deny).toContain('Seen: kill of all processes or a process group')
  expect(guardFallback(undefined, 'git status', 'the marker cannot be read')).toBeNull()
})

test('a mark as last read decides the fallback: closed when marked, open when the operator\'s own', () => {
  expect(guardFallback('1', 'pkill -f vite', 'x')?.deny).toContain(DENY_START)
  expect(guardFallback(null, 'pkill -f vite', 'x')).toBeNull()
})

// A line the reader cannot read (a brace expansion past its limit) may hide a kill: it is refused
// where a kill by pattern is.
const UNREADABLE = ['{pkill,-f}{1..1001} vite', 'echo ok; kill $(pgrep x){1..100000}', 'echo {1..100000}']

test('a line the reader cannot read is read as a kill, with its reason', () => {
  for (const c of UNREADABLE) expect(detectPatternKills(c), c).toEqual(['a line the reader cannot read'])
})

test('a marked session refuses a line the reader cannot read, an unmarked one does not', () => {
  for (const c of UNREADABLE) {
    expect(killDecision('1', c)?.deny, c).toContain(`${DENY_START}`)
    expect(killDecision('1', c)?.deny, c).toContain('Seen: a line the reader cannot read.')
    expect(killDecision(undefined, c), c).toBeNull()
  }
})

test('a mark never read refuses a line the reader cannot read, and a mark as read decides otherwise', () => {
  for (const c of UNREADABLE) {
    const d = guardFallback(undefined, c, 'the marker cannot be read')
    expect(d?.deny, c).toContain('kill refused')
    expect(d?.deny, c).toContain('Seen: a line the reader cannot read.')
    expect(guardFallback('1', c, 'x')?.deny, c).toContain(DENY_START)
    expect(guardFallback(null, c, 'x'), c).toBeNull()
  }
})

// A `pkill` of a path under the session's own scratchpad. Any other pattern is still a kill that can
// reach another session's processes, a path of the session's checkout included: the project root can
// be the parent of other sessions' clones.
const CHECKOUT = '/work/ws/guardfriction'
const ID = '8128ce6d-2c60-4e1d-b2f2-269b7f03063e'
const SCRATCH = `/private/tmp/claude-501/-work-ws-guardfriction/${ID}`
const OWN = { session: ID }

test("a pkill of a path of the session's own scratchpad is no kill of another's", () => {
  for (const c of [
    `pkill -f ${SCRATCH}/server.js`,
    `pkill -f ${SCRATCH}`,
    `pkill -9 -f ${SCRATCH}/server.js`,
    `pkill -TERM -f "${SCRATCH}/server.js"`,
    `pkill -fx ${SCRATCH}/a/b.c`,
    `pkill -f /tmp/claude-501/p/${ID}/x`,
    `sudo pkill -f ${SCRATCH}/dev.sh`,
    `git status && pkill -f ${SCRATCH}/dev.sh`,
  ]) expect(detectPatternKills(c, OWN), c).toEqual([])
})

test('a pkill of a name, of a path that is not the session\'s scratchpad, or one that widens the match is still a kill', () => {
  for (const c of [
    'pkill node',
    'pkill -f node',
    `pkill -f ${SCRATCH.replace('8128ce6d', 'ffffffff')}/server.js`,           // another session's scratchpad
    `pkill -f ${CHECKOUT}/x`,                                                   // a checkout: the root can hold other sessions' clones
    `pkill -f ${CHECKOUT}/`,
    `pkill -f /work/ws/guardfriction/node_modules/.bin/vite`,
    `pkill -f ${SCRATCH}/`,                                                     // a trailing slash
    `pkill -f ${SCRATCH}/..`,                                                   // a `..` segment
    `pkill -f ${SCRATCH}/../x`,
    `pkill -f ${SCRATCH}/.`,
    `pkill -f ${SCRATCH}/.hidden`,
    `pkill -f ${SCRATCH}//x`,                                                   // an empty segment
    `pkill -f /tmp/claude-501/../${ID}/x`,                                      // a `..` project segment
    `pkill -f /tmp/claude-501/.p/${ID}/x`,                                      // a project segment starting with a dot
    `pkill -f '${SCRATCH}|node'`,                                               // an alternation in the pattern
    `pkill -f '${SCRATCH}/.*'`,
    `pkill -f '${SCRATCH}/a b'`,
    `pkill -u me -f ${SCRATCH}/dev.sh`,
    `pkill -P 1 -f ${SCRATCH}/dev.sh`,
    `pkill -v -f ${SCRATCH}/x`,                                                 // every process but the ones matching
    `pkill -i -f ${SCRATCH}/x`,
    `pkill -f ${SCRATCH}/a ${SCRATCH}/b`,
    `pkill -f ${SCRATCH}/dev.sh node`,
    `pkill -f ${SCRATCH}/dev.sh 1`,                                             // a second pattern, however short
    `pkill -f ${SCRATCH}/dev.sh 2>/dev/null`,                                   // the reader leaves the descriptor as a word
    `pkill ${SCRATCH}/$(pgrep x)`,
    `pgrep node | xargs pkill -f ${SCRATCH}/x`,
    'pkill -f /private/tmp',
    `killall ${SCRATCH}/dev.sh`,
    `killall -9 ${SCRATCH}/server.js`,
    'killall node',
  ]) expect(detectPatternKills(c, OWN), c).not.toEqual([])
})

test('with nothing known of the session, a pkill of a path is a kill as before', () => {
  expect(detectPatternKills(`pkill -f ${SCRATCH}/server.js`)).toEqual(['pkill'])
  expect(detectPatternKills(`pkill -f ${SCRATCH}/server.js`, { session: '' })).toEqual(['pkill'])
  expect(detectPatternKills(`pkill -f /tmp/claude-501/p/x/y`, { session: 'a/b' })).toEqual(['pkill'])
})

// The wiring half: the whole of the reduced $ faked.
const HOME = '/tmp/h'

function fakeDollar(setup: { spawned?: string; noEnv?: boolean; own?: boolean }): { dollar: World; written: string[] } {
  const written: string[] = []
  const env: Record<string, string> = { HOME, ...(setup.spawned === undefined ? {} : { ORCHESTRATOR_SPAWNED: setup.spawned }) }
  const dollar = hostOf({
    env: {
      get: async (name: string) => {
        if (name === 'ORCHESTRATOR_SPAWNED' && setup.noEnv) throw new Error('the marker cannot be read')
        return env[name]
      },
    },
    fs: {
      read: async (p: string) => { throw new Error(`unread: ${p}`) },
      write: async () => undefined,
    },
    plugin: { root: '/plugins/orch-root' },
    ...(setup.own ? { session: { id: async () => OWN.session } } : {}),
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) written.push(line)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  })
  return { dollar, written }
}

// The last tool-call hook the guards register, by its event: the Bash guard.
function mounted(): { handlers: { 'tool.call': Guard } } {
  return { handlers: { 'tool.call': hooksOn(capture<World>(on => registerGuards(on)), 'tool.call').at(-1)!.handler } }
}

const bashCall = (command: string) => ({ tool: 'Bash', tool_use_id: 't1', command })

async function callBash(handler: Guard, dollar: World, e: Events['tool.call']) {
  let passedThrough: unknown = null
  const answer = await handler(dollar, e, async (x: unknown) => { passedThrough = x; return x })
  return { answer, passedThrough }
}

test("a marked session's kill by pattern is denied, the tool never asked", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({ spawned: '1' })
  for (const c of ['pkill -f vite', 'killall node', 'kill $(pgrep -f vite)', 'pgrep node | xargs kill']) {
    const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, bashCall(c))
    expect(denyOf(answer), c).toContain(DENY_START)
    expect(passedThrough, c).toBeNull()
  }
})

test("a marked session's pkill of its own scratchpad reaches the tool, a pkill of a name is still denied", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({ spawned: '1', own: true })
  const own = bashCall(`pkill -f ${SCRATCH}/server.js`)
  const let1 = await callBash(handlers['tool.call'], dollar, own)
  expect(let1.passedThrough).toBe(own)
  for (const c of ['pkill node', 'killall node', `pkill -f ${CHECKOUT}/x`, `killall ${SCRATCH}/server.js`, `pkill -f ${SCRATCH.replace('8128ce6d', 'ffffffff')}/x`]) {
    const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, bashCall(c))
    expect(denyOf(answer), c).toContain(DENY_START)
    expect(passedThrough, c).toBeNull()
  }
})

test("a marked session whose own paths cannot be read keeps denying a pkill of a path", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({ spawned: '1' })
  const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, bashCall(`pkill -f ${SCRATCH}/server.js`))
  expect(denyOf(answer)).toContain(DENY_START)
  expect(passedThrough).toBeNull()
})

test("a marked session's wide kill is denied, the tool never asked", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({ spawned: '1' })
  for (const c of ['kill -9 -1', 'kill -- -1', 'kill 0', 'kill -TERM -$$']) {
    const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, bashCall(c))
    expect(denyOf(answer), c).toContain(DENY_START)
    expect(denyOf(answer), c).toContain('Seen: kill of all processes or a process group.')
    expect(passedThrough, c).toBeNull()
  }
})

test("a marked session's line the reader cannot read is denied, the tool never asked", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({ spawned: '1' })
  for (const c of UNREADABLE) {
    const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, bashCall(c))
    expect(denyOf(answer), c).toContain(DENY_START)
    expect(passedThrough, c).toBeNull()
  }
})

test("a marked session's kill by pid reaches the tool untouched", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({ spawned: '1' })
  for (const c of ['kill 1234', 'kill $pid', 'kill -0 $(pgrep x)', 'kill $(cat server.pid)', 'kill -TERM "$(cat /tmp/x.pid)"', 'kill -9 1234']) {
    const e = bashCall(c)
    const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, e)
    expect(passedThrough, c).toBe(e)
    expect(answer, c).toBe(e)
  }
})

test("an unmarked session's kill by pattern reaches the tool untouched", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({})                       // no marker: the operator's own session
  const e = bashCall('pkill -f vite')
  const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, e)
  expect(passedThrough).toBe(e)
  expect(answer).toBe(e)
})

test("a marked session's forced push reaches the tool: the forge refuses it, not a reading of its text", async () => {
  const { handlers } = mounted()
  const { dollar } = fakeDollar({ spawned: '1' })
  const e = bashCall('git push --force origin main')
  const { answer, passedThrough } = await callBash(handlers['tool.call'], dollar, e)
  expect(passedThrough).toBe(e)
  expect(answer).toBe(e)
})

test('a handler that cannot read its marker refuses a kill by pattern alone, with the reason', async () => {
  const { handlers } = mounted()
  const { dollar, written } = fakeDollar({ noEnv: true })
  const killed = await callBash(handlers['tool.call'], dollar, bashCall('pkill -f vite'))
  expect(denyOf(killed.answer)).toContain('kill refused')
  expect(denyOf(killed.answer)).toContain('the marker cannot be read')
  expect(killed.passedThrough).toBeNull()
  expect(written.length).toBe(1)
  const e = bashCall('kill 1234')
  const byPid = await callBash(handlers['tool.call'], dollar, e)
  expect(byPid.answer).toBe(e)
})

// The registered net: a re-entered call, or one past its budget, decides on the mark
// the guard read last.
function mountedNet(): { body: Guard; net: CatchHook<World, Events['tool.call']> } {
  const last = hooksOn(capture<World>(on => registerGuards(on)), 'tool.call').at(-1)!
  return { body: last.handler, net: last.net ?? (async () => undefined) }
}

// A next past its budget, the call beneath not run.
const pastBudget = () => Object.assign(async (x: unknown) => x, { called: false, error: { kind: 'budget', message: 'the hook ran past its budget' } })

test("the net refuses a spawned session's kill by pattern when the guard could not finish", async () => {
  const { body, net } = mountedNet()
  const marked = fakeDollar({ spawned: '1' })
  await callBash(body, marked.dollar, bashCall('git status'))
  const failed = pastBudget()
  const refused = await net(marked.dollar, bashCall('pkill -f vite'), failed)
  expect(denyOf(refused)).toContain(DENY_START)
  const e = bashCall('kill 1234')
  expect(await net(marked.dollar, e, failed)).toBe(e)
})

test("the net refuses a spawned session's line the reader cannot read when the guard could not finish", async () => {
  const { body, net } = mountedNet()
  const marked = fakeDollar({ spawned: '1' })
  await callBash(body, marked.dollar, bashCall('git status'))
  const failed = pastBudget()
  for (const c of UNREADABLE) expect(denyOf(await net(marked.dollar, bashCall(c), failed)), c).toContain(DENY_START)
})

test("the net lets an operator's own session kill by pattern when the guard could not finish", async () => {
  const { body, net } = mountedNet()
  const own = fakeDollar({})
  await callBash(body, own.dollar, bashCall('git status'))
  const failed = pastBudget()
  const e = bashCall('pkill -f vite')
  expect(await net(own.dollar, e, failed)).toBe(e)
})

// A pkill of a path under the session's own checkout, probed clear by the guard, and the group of a
// recorded pid: the orphans a run leaves behind (a jest its killed yarn left at ppid 1).
const CLONE = '/work/ws/orphan-reap'
const JEST = `${CLONE}/node_modules/.bin/jest`
const CLEAR = { session: ID, checkout: CLONE, clear: new Set([JEST]) }

test("a pkill of a path probed clear under the session's own checkout passes; a sibling, a path not probed, a relative pattern do not", () => {
  for (const c of [`pkill -f ${JEST}`, `pkill -9 -f '${JEST}'`]) expect(detectPatternKills(c, CLEAR), c).toEqual([])
  for (const c of [
    `pkill -f /work/ws/orphan-reap-2/node_modules/.bin/jest`,                   // a checkout whose path the own one prefixes
    `pkill -f ${CLONE}/node_modules`,                                           // under the checkout, not probed
    `pkill -f ${CLONE}`,
    `pkill -f '${JEST} tests/unit/x'`,
    "pkill -f 'device-account-switch/node_modules/.bin/jest tests/unit/router/device-of-another-account'",
    `killall ${JEST}`,
  ]) expect(detectPatternKills(c, CLEAR), c).not.toEqual([])
  expect(detectPatternKills(`pkill -f ${JEST}`, { session: ID, checkout: CLONE })).toEqual(['pkill'])
})

test('a kill of the group of a recorded pid passes; of another group still does not', () => {
  for (const c of ['kill -- -"$(cat /tmp/run.pid)"', 'kill -TERM -"$(cat run.pid)"', 'kill -9 -- "-$(cat run.pid)"']) expect(detectPatternKills(c), c).toEqual([])
  for (const c of ['kill -- -1234', 'kill -- -"$(pgrep jest)"', 'kill -- -$$', 'kill -- -"$(cat a.pid)" -1', 'kill -- -"$(cat *.pid)"']) expect(detectPatternKills(c), c).not.toEqual([])
})

test('a root bounds a pkill unless it is /, the home or above it, or the configuration directory', () => {
  expect(isCheckoutRoot(CLONE, '/Users/me', '/Users/me/.claude')).toBe(true)
  for (const root of ['/', '/Users', '/Users/me', '/Users/me/.claude', '/Users/me/.claude/x', 'work/x', '/work/../x', '']) {
    expect(isCheckoutRoot(root, '/Users/me', '/Users/me/.claude'), root).toBe(false)
  }
  expect(isCheckoutRoot('/cfg', '/Users/me', '/cfg/inner')).toBe(false)
})

// The wiring: the guard reads the root, probes the path for a nested clone and its ancestors'
// command lines (the hooks' process 500, its parent the CLI 400, the terminal 300).
function cloneDollar(setup: { nested?: string; cli?: string; root?: string }): World {
  return hostOf({
    env: { get: async (name: string) => ({ HOME, ORCHESTRATOR_SPAWNED: '1' } as Record<string, string>)[name] },
    fs: {
      read: async (p: string) => { throw new Error(`unread: ${p}`) },
      write: async () => undefined,
      exists: async (p: string) => p === `${setup.nested}/.git`,
    },
    plugin: { root: '/plugins/orch-root' },
    session: { id: async () => ID, root: async () => setup.root ?? CLONE, cwd: async () => CLONE },
    process: {
      run: async (argv: readonly string[]) => (argv[0] === '/bin/sh'
        ? { exitCode: 0, stdout: `500\n  500   400 node module\n  400   300 ${setup.cli ?? 'claude --name Work'}\n  300     1 -zsh\n`, stderr: '' }
        : { exitCode: 0, stdout: '', stderr: '' }),
    },
  })
}

test("a marked session's pkill under its own checkout reaches the tool; under a nested clone, held by its CLI, or from a home root it is denied", async () => {
  const { handlers } = mounted()
  const e = bashCall(`pkill -f ${JEST}`)
  expect((await callBash(handlers['tool.call'], cloneDollar({}), e)).passedThrough).toBe(e)
  for (const [setup, c] of [
    [{ nested: `${CLONE}/node_modules` }, `pkill -f ${JEST}`],
    [{ cli: `claude --add-dir ${CLONE}/node_modules/.bin/jest` }, `pkill -f ${JEST}`],
    [{ root: HOME }, `pkill -f ${HOME}/x`],
    [{}, 'pkill -f /work/ws/orphan-reap-2/node_modules/.bin/jest'],
  ] as const) {
    const { answer, passedThrough } = await callBash(handlers['tool.call'], cloneDollar(setup), bashCall(c))
    expect(denyOf(answer), c).toContain(DENY_START)
    expect(passedThrough, c).toBeNull()
  }
})
