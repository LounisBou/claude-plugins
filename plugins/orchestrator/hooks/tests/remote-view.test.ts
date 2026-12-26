// hooks/tests/remote-view.test.ts
// The coordinator's views of the remote orchestrators (remote-view.ts): one view per remote home
// server, opened when none is live, reused when one is, opened again when it dropped, a second one
// closed, a live one kept whatever the rows say; one opening of a view at a time, in a module or
// across sessions; a machine the file does not map is a line, never a guess; a view names
// its socket and its session always, attaches and nothing else, and its close only ends this Mac's ssh.
// The fakes play ssh, the process table and iTerm2.
import { expect, test } from 'claude-code/testing'
import {
  PROVEN_FILE,
  LIST_EVERY_MS, candidatesFor, envLogins, listArgv, listedHomes, machinesText, namesMatch, probeArgv, sshAliases,
  MACHINES_FILE, VIEW_RETRY_MS, VIEW_RETRY_CAP_MS, checkArgv, launchScript, liveViews, localHomeTtys, openScript, newViewsMemory, parseMachines, planViews,
  syncViews, openView, showView, tried, viewArgv, withMachine, viewCommand, wantedViews, type Backoff, type LiveView, type ViewsMemory,
  attachTryArgv, endsAtOnce, versionsApart, VIEW_OPENINGS, PROOF_WINDOW_MS, unproven, forProof,
  CLOSED_FILE, parseClosed, startRead, withClosed,
} from '../remote-view.ts'
import { HOME_SHAPE, homeOf, parseRemoteRow, remoteRowOf, rowText, type RemoteRow } from '../remote-row.ts'
import { lockRun, logLineOf } from './fakes.ts'
import { hostOf } from '../../core/capture.ts'
import { VIEW_RELAY } from '../view-relay.ts'
import type { SessionRow } from '../supervision.ts'

const HOME = '/tmp/h'
const STATE = `${HOME}/.claude/claude-orchestrator`
const FILE = `${STATE}/${MACHINES_FILE}`
const PROVEN = `${STATE}/${PROVEN_FILE}`
const SOCKET = 'orch-cdc52505'
const OTHER = 'orch-5af6af6f'
const NOW = Date.parse('2026-11-27T15:00:00Z')

function row(over: Partial<RemoteRow> = {}): RemoteRow {
  return {
    name: 'Orch: far', role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 100,
    waiting: null, blocks: null, waiting_since: null, updated_at: new Date(NOW).toISOString(), machine: 'IznoServer',
    repo: null, prs: [], held: null, account: null, agents: null, home: SOCKET, ...over,
  }
}

const machines = (map: Record<string, string> = { iznoserver: 'izno', Minitech: 'me@minitech' }) => JSON.stringify({ version: 1, machines: map })

// A process table line of a view as ps prints it: its pid, its terminal, the argv joined by spaces.
const psLine = (pid: number, dest: string, socket: string) => `${pid} ttys050 ${viewArgv(dest, socket).join(' ')}`
// A local home tab's tmux client, as the launcher starts it (iterm_agent.py attach_program).
const homeLine = (pid: number, tty: string, socket: string) => `${pid} ${tty}  /opt/homebrew/bin/tmux -u -L ${socket} attach -t home`

// `opensShow`: an opening puts its view's ssh in the table, as iTerm2 does once it runs the file.
// `hold`: the check of that socket waits until `release` is called. `rejects`: the check of that
// socket rejects (a run that timed out). `failWrite`: the launch file of that socket is not renamed.
type World = {
  live: string[]; servers: Set<string>; unreachable: Set<string>; psFails?: boolean; osaFails?: boolean
  opensShow?: boolean; hold?: string; rejects?: string; failWrite?: string
  // What `hostname -s` prints through each destination (none: out of reach), and what the listing
  // of each destination's home servers prints (none: out of reach).
  hosts?: Record<string, string>; homes?: Record<string, string>
  // What another writer does to the files while a destination is probed.
  duringProbe?: (files: Map<string, string>) => void
  // The destinations whose probe and listing throw, as a run past its bound does.
  throws?: Set<string>
  // What the check of each socket prints after has-session: the machine's tmux, then the server's version.
  versions?: Record<string, string>
  // What the attach tried with no tab answers for a socket, in tmux's words: it ends 1.
  refuses?: Record<string, string>
  // What this Mac answers when asked where its tmux and its host's CLI are.
  tools?: string
  // The real path of each path reached through a link: any other is its own.
  real?: Record<string, string>
}

function fake(world: Partial<World> = {}, file: string | null = machines(), env: Record<string, string> = {}, shared?: Map<string, string>) {
  const w: World = { live: [], servers: new Set([`izno|${SOCKET}`, `me@minitech|${OTHER}`]), unreachable: new Set(), ...world }
  const files = shared ?? new Map<string, string>()
  const state = env['ORCHESTRATOR_STATE_DIR'] ?? STATE
  if (file !== null) files.set(`${state}/${MACHINES_FILE}`, file)
  let release: () => void = () => undefined
  const held = new Promise<void>(resolve => { release = resolve })
  let pid = 900
  const runs: string[][] = []
  const logged: string[] = []
  // The lock files taken, in order.
  const locks: string[] = []
  const dollar = hostOf({
    env: { get: async (name: string) => ({ HOME, ...env } as Record<string, string>)[name] },
    plugin: { root: '/plugins/orch-root' },
    clock: { after: () => ({ cancel: () => undefined }), sleep: async () => undefined },
    fs: {
      read: async (p: string) => {
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return text
      },
      write: async (p: string, text: string) => { files.set(p, text) },
      exists: async (p: string) => files.has(p),
      list: async () => [],
      stat: async (p: string) => { throw new Error(`ENOENT: ${p}`) },
    },
    process: {
      run: async (argv: readonly string[]) => {
        const line = logLineOf(argv)
        if (line !== null) {
          logged.push(line)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        const locked = lockRun(argv, files)
        if (locked) {
          locks.push(String(argv[4]))
          return locked
        }
        runs.push([...argv])
        const ok = { exitCode: 0, stdout: '', stderr: '' }
        if (argv[0] === '/bin/sh') return { ...ok, stdout: w.tools ?? '' }
        if (argv[0] === 'realpath') return { ...ok, stdout: `${w.real?.[argv[1]!] ?? argv[1]}\n` }
        if (argv[0] === 'rm') {
          for (const p of argv.slice(2)) files.delete(p)
          return ok
        }
        if (argv[0] === 'ps') return w.psFails ? { exitCode: 1, stdout: '', stderr: 'no' } : { exitCode: 0, stdout: ['1 ??       /sbin/launchd', '77 ttys002  ssh izno', ...w.live].join('\n') + '\n', stderr: '' }
        if (argv[0] === '/usr/bin/ssh') {
          const dest = argv[argv.length - 2]!
          const remote = argv[argv.length - 1]!
          const answer = (text: string | undefined) => text === undefined ? { exitCode: 255, stdout: '', stderr: 'timeout' } : { ...ok, stdout: text }
          if (w.throws?.has(dest) && (remote === 'hostname -s' || remote.includes("-name 'orch-*'"))) throw new Error('timed out')
          if (remote === 'hostname -s') w.duringProbe?.(files)
          if (remote === 'hostname -s') return answer(w.hosts?.[dest] === undefined ? undefined : `${w.hosts[dest]}\n`)
          if (remote.includes("-name 'orch-*'")) return answer(w.homes?.[dest])
          const socket = /-L (\S+)/.exec(remote)![1]!
          if (w.hold === socket) await held
          if (w.rejects === socket) throw new Error('timed out')
          if (w.unreachable.has(dest)) return { exitCode: 255, stdout: '', stderr: 'timeout' }
          if (!w.servers.has(`${dest}|${socket}`)) return { exitCode: 1, stdout: '', stderr: 'no server running' }
          if (remote.includes('detach-client')) return w.refuses?.[socket] === undefined ? ok : { exitCode: 1, stdout: `${w.refuses[socket]}\r\nConnection to ${dest} closed.\r\n`, stderr: '' }
          return { ...ok, stdout: w.versions?.[socket] ?? '' }
        }
        if (argv[0] === 'mv') {
          if (w.failWrite && argv[3]!.includes(w.failWrite)) return { exitCode: 1, stdout: '', stderr: 'denied' }
          files.set(argv[3]!, files.get(argv[2]!)!)
          files.delete(argv[2]!)
          return ok
        }
        if (argv[0] === 'osascript') {
          if (w.osaFails) return { exitCode: 1, stdout: '', stderr: 'iTerm2 got an error' }
          const launched = /views\/[^-]+-(\S+)\.sh"/.exec(argv[2]!)
          const text = launched ? files.get(`${state}/views/IznoServer-${launched[1]}.sh`) ?? files.get(`${state}/views/Minitech-${launched[1]}.sh`) : undefined
          const dest = text ? /'(izno|me@minitech)'/.exec(text)?.[1] : undefined
          if (w.opensShow && launched && dest) w.live.push(psLine(pid++, dest, launched[1]!))
          return ok
        }
        return ok
      },
    },
  })
  return { dollar, files, runs, logged, locks, world: w, release: () => release() }
}

const opens = (runs: string[][]) => runs.filter(argv => argv[0] === 'osascript')
const kills = (runs: string[][]) => runs.filter(argv => argv[0] === 'kill')
// Every ssh run, so that none goes unseen.
const checks = (runs: string[][]) => runs.filter(argv => argv[0] === '/usr/bin/ssh')

// --- the command -------------------------------------------------------------------------

test('a view names its socket and its session, attaches and nothing else, and lends the remote nothing', () => {
  const argv = viewArgv('izno', SOCKET)
  expect(argv[0]).toBe('/usr/bin/ssh')
  // The attach runs behind the relay where python3 is, and alone where it is not: the same attach, named the same, twice.
  const attach = `tmux -L ${SOCKET} attach -t home:{start}`
  expect(argv[argv.length - 1]).toBe(`zsh -lc "command -v python3 >/dev/null 2>&1 && exec python3 -c \\"import sys,base64;exec(base64.b64decode(sys.argv[1]))\\" ${btoa(VIEW_RELAY)} ${attach}; exec ${attach}"`)
  expect(argv[argv.length - 2]).toBe('izno')
  for (const option of ['BatchMode=yes', 'ForwardAgent=no', 'ClearAllForwardings=yes']) expect(argv).toContain(option)
  for (const word of ['new-session', '-A', 'kill-session', 'kill-server']) expect(argv.join(' ')).not.toContain(word)
  expect(checkArgv('izno', SOCKET)[checkArgv('izno', SOCKET).length - 1]).toBe(`zsh -lc "tmux -L ${SOCKET} has-session -t home && tmux -L ${SOCKET} display-message -p -t home:0 'name=#{window_name}' && tmux -L ${SOCKET} display-message -p 'proof=#{exit-unattached} #{start_time} view=#{?@no-view,no,yes}' && date +now=%s && tmux -V && tmux -L ${SOCKET} display-message -p '#{version}'"`)
  expect(launchScript('me@minitech', SOCKET, 'Orch: far')).toBe(`#!/bin/sh\nprintf '\\033]0;%s\\007' 'Orch: far'\nwhile ${viewArgv('me@minitech', SOCKET).map(w => `'${w}'`).join(' ')}; [ $? -eq 255 ]; do sleep 5; done\n`)
  expect(viewCommand(SOCKET)).not.toMatch(/tmux (?!-L)/)
})

test('both ssh runs carry every option, the view the dead-link bound too', () => {
  const options = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3']
  expect(viewArgv('izno', SOCKET)).toEqual(['/usr/bin/ssh', '-t', ...options, 'izno', viewCommand(SOCKET)])
  expect(checkArgv('izno', SOCKET)).toEqual(['/usr/bin/ssh', ...options, '-o', 'ConnectTimeout=10', 'izno', `zsh -lc "tmux -L ${SOCKET} has-session -t home && tmux -L ${SOCKET} display-message -p -t home:0 'name=#{window_name}' && tmux -L ${SOCKET} display-message -p 'proof=#{exit-unattached} #{start_time} view=#{?@no-view,no,yes}' && date +now=%s && tmux -V && tmux -L ${SOCKET} display-message -p '#{version}'"`])
})

test('the machine file maps labels to destinations, and refuses what is no destination', () => {
  const ok = parseMachines(machines())
  expect(typeof ok).toBe('object')
  expect((ok as Map<string, string>).get('minitech')).toBe('me@minitech')
  for (const dest of ['-oProxyCommand=x', 'me@-oProxyCommand=x', 'a b', 'izno;rm', '', 'x'.repeat(121)]) {
    expect(typeof parseMachines(machines({ izno: dest }))).toBe('string')
  }
  expect(typeof parseMachines('{')).toBe('string')
  expect(typeof parseMachines(JSON.stringify({ version: 2, machines: {} }))).toBe('string')
  expect(typeof parseMachines(JSON.stringify({ version: 1 }))).toBe('string')
  expect(typeof parseMachines(JSON.stringify({ version: 1, machines: { 'a b': 'izno' } }))).toBe('string')
})

test('the process table shows the views alone, and no other ssh', () => {
  const table = [psLine(10, 'izno', SOCKET), '11 ttys001 ssh -t izno zsh -lc "tmux -L orch-cdc52505 attach -t home"', '12 ?? /usr/bin/ssh izno', psLine(13, 'izno', 'nothome'),
    psLine(14, 'izno', OTHER).replaceAll(' attach ', ' -CC attach ')].join('\n')
  expect(liveViews(table)).toEqual([{ pid: '10', dest: 'izno', socket: SOCKET }])
})

// At a deploy, the views already open were started with the session alone as their target: not seen as
// views, each would be opened a second time.
test('a view opened with the session alone as its target is a view still, beside one of the first window', () => {
  const targeting = (pid: number, socket: string, target: string) => psLine(pid, 'izno', socket).replace(/attach -t \S+"$/, `attach -t ${target}"`)
  expect(liveViews([targeting(10, SOCKET, 'home:{start}'), targeting(11, OTHER, 'home'), targeting(12, SOCKET, 'home:1')].join('\n')))
    .toEqual([{ pid: '10', dest: 'izno', socket: SOCKET }, { pid: '11', dest: 'izno', socket: OTHER }])
})

// --- the decision ------------------------------------------------------------------------

test('one view per home server: two rows of one server want one view, and a second live view is closed', () => {
  const machinesMap = parseMachines(machines()) as Map<string, string>
  const { wanted } = wantedViews([row(), row({ name: 'Orch: far2' })], machinesMap)
  expect(wanted.length).toBe(1)
  const live: LiveView[] = [{ pid: '30', dest: 'izno', socket: SOCKET }, { pid: '20', dest: 'izno', socket: SOCKET }]
  const plan = planViews(wanted, live, new Map(), NOW)
  expect(plan.reuse.length).toBe(1)
  expect(plan.check).toEqual([])
  expect(plan.close).toEqual([{ pid: '30', dest: 'izno', socket: SOCKET }])
})

// Seen 2026-12-11 08:01:26Z: pids had wrapped, the ssh of a stray loop showed 4488, the module's tab 94230.
test('a second view of one server keeps the tab, even where a view with its ssh alone shows a smaller pid', () => {
  const wanted = wantedViews([row()], parseMachines(machines()) as Map<string, string>).wanted
  const tab: LiveView = { pid: '94230', dest: 'izno', socket: SOCKET, ssh: '96133', tab: true }
  const stray: LiveView = { pid: '4488', dest: 'izno', socket: SOCKET }
  const plan = planViews(wanted, [stray, tab], new Map(), NOW)
  expect(plan.reuse.length).toBe(1)
  expect(plan.close).toEqual([stray])
})

test('a row without a home, or with a home of another shape, wants no view', () => {
  const machinesMap = parseMachines(machines()) as Map<string, string>
  const bare = row()
  delete bare.home
  expect(wantedViews([bare, row({ home: 'orch-../x' })], machinesMap).wanted).toEqual([])
})

test('a retry bound not passed holds the check back, and one passed lets it run', () => {
  const memory = newViewsMemory()
  const wanted = wantedViews([row()], parseMachines(machines()) as Map<string, string>).wanted
  expect(planViews(wanted, [], memory.backoff, NOW).check.length).toBe(1)
  memory.backoff.set(`izno|${SOCKET}`, { tries: 1, nextAt: NOW + VIEW_RETRY_MS })
  expect(planViews(wanted, [], memory.backoff, NOW + VIEW_RETRY_MS - 1).check.length).toBe(0)
  expect(planViews(wanted, [], memory.backoff, NOW + VIEW_RETRY_MS).check.length).toBe(1)
  expect(VIEW_RETRY_CAP_MS).toBeGreaterThan(VIEW_RETRY_MS)
})

// --- the sync ----------------------------------------------------------------------------

test('a row with no live view opens one, its launch file the view and the front application put back', async () => {
  const fx = fake()
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(opens(fx.runs).length).toBe(1)
  const script = opens(fx.runs)[0]![2]!
  const path = `${STATE}/views/IznoServer-${SOCKET}.sh`
  expect(script).toContain(`create tab with default profile command "/bin/sh ${path}"`)
  expect(script).not.toContain('create window')
  expect(script).toContain('tell application frontPath to activate')
  expect(fx.files.get(path)).toBe(launchScript('izno', SOCKET, 'Orch: far'))
  expect(fx.logged.some(line => line.includes(`opened a view of ${SOCKET}`))).toBe(true)
})

test('a live view is reused: nothing is checked, opened or closed', async () => {
  const fx = fake({ live: [psLine(40, 'izno', SOCKET)] })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(checks(fx.runs)).toEqual([])
  expect(opens(fx.runs)).toEqual([])
  expect(kills(fx.runs)).toEqual([])
})

test('a view that dropped is opened again on the next tick its bound allows, and never twice while it lives', async () => {
  const fx = fake({ live: [psLine(40, 'izno', SOCKET)] })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  fx.world.live = []
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 30000 })
  expect(opens(fx.runs).length).toBe(1)
  // Its ssh shows in the table now: the next tick reuses it.
  fx.world.live = [psLine(41, 'izno', SOCKET)]
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 60000 })
  expect(opens(fx.runs).length).toBe(1)
  // Dropped again: opened again at once, its bound reset by the live view, however long it was.
  memory.backoff.set(`izno|${SOCKET}`, { tries: 6, nextAt: NOW + VIEW_RETRY_CAP_MS })
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 61000 })
  fx.world.live = []
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 62000 })
  expect(opens(fx.runs).length).toBe(2)
})

// Seen 2026-12-01: IznoServer's tmux was upgraded to 3.8 under a home server started with 3.4, no client could attach
// any more, and the coordinator opened a tab that closed at once 68 times in nine hours, one each ten minutes.
test('a view that ends as soon as it opens is opened three times, then no more, the two versions said once', async () => {
  const fx = fake({ versions: { [SOCKET]: 'tmux 3.8\n3.4\n' } })
  const memory = newViewsMemory()
  let now = NOW
  for (let tick = 0; tick < 8; tick++, now += VIEW_RETRY_CAP_MS) await syncViews(fx.dollar, [row()], memory, { now })
  expect(opens(fx.runs).length).toBe(VIEW_OPENINGS)
  expect(fx.logged.filter(line => line.includes('ended as soon as it opened')).length).toBe(1)
  expect(fx.logged.find(line => line.includes('ended as soon as it opened'))).toContain(`the view of ${SOCKET} (Orch: far) on izno ended as soon as it opened, 3 times: its server runs tmux 3.4 and the machine's tmux is 3.8, and a client of one cannot attach to the other until that server starts again: it is opened no more`)
  // A live view of it seen again forgets the count: dropped later, it is opened again.
  fx.world.live = [psLine(50, 'izno', SOCKET)]
  await syncViews(fx.dollar, [row()], memory, { now })
  fx.world.live = []
  await syncViews(fx.dollar, [row()], memory, { now: now + 1000 })
  expect(opens(fx.runs).length).toBe(VIEW_OPENINGS + 1)
})

// The operator, 2026-12-01, of the tab that opened and closed under his eyes: « bug en boucle ! urgence ! ».
test('two versions apart have the attach tried with no tab: refused, no view is ever opened and it is said once', async () => {
  const fx = fake({ versions: { [SOCKET]: 'tmux 3.8\n3.4\n' }, refuses: { [SOCKET]: 'open terminal failed: not a terminal' } })
  const memory = newViewsMemory()
  let now = NOW
  for (let tick = 0; tick < 6; tick++, now += VIEW_RETRY_CAP_MS) await syncViews(fx.dollar, [row()], memory, { now })
  expect(opens(fx.runs)).toEqual([])
  expect(fx.runs.filter(argv => argv.at(-1)!.includes('detach-client'))).toEqual([attachTryArgv('izno', SOCKET)])
  expect(attachTryArgv('izno', SOCKET).at(-1)).toBe(`zsh -lc "TERM=xterm-256color tmux -L ${SOCKET} attach -r -f ignore-size -t home \\; detach-client"`)
  expect(fx.logged.filter(line => line.includes('views |')).map(line => line.split('views | ')[1])).toEqual([
    `no view of ${SOCKET} (Orch: far) is opened on izno: its server runs tmux 3.4 and the machine's tmux is 3.8, and that client cannot attach to it (open terminal failed: not a terminal) until that server starts again`,
  ])
  // Where the attach passes, the view is opened as any other.
  const passes = fake({ versions: { [SOCKET]: 'tmux 3.8\n3.4\n' } })
  await syncViews(passes.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(opens(passes.runs).length).toBe(1)
})

test('the two versions of a check are told apart only when both are read and differ', () => {
  expect(versionsApart('tmux 3.8\n3.4\n')).toBe("its server runs tmux 3.4 and the machine's tmux is 3.8")
  for (const same of ['tmux 3.4\n3.4\n', 'tmux 3.4\n', '3.4\n', '']) expect(versionsApart(same)).toBeUndefined()
  // Openings with no versions apart stop the same way, with no cause to say.
  expect(endsAtOnce(new Map([['k', { tries: 3, nextAt: 0, opened: VIEW_OPENINGS }]]), 'k')).toBe(true)
  expect(endsAtOnce(new Map([['k', { tries: 9, nextAt: 0, opened: VIEW_OPENINGS - 1 }]]), 'k')).toBe(false)
})

test('an opening the table does not show yet is not opened again before its bound', async () => {
  const fx = fake()
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 1000 })
  expect(opens(fx.runs).length).toBe(1)
  await syncViews(fx.dollar, [row()], memory, { now: NOW + VIEW_RETRY_MS })
  expect(opens(fx.runs).length).toBe(2)
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 2 * VIEW_RETRY_MS })
  expect(opens(fx.runs).length).toBe(2)
})

test('a live view no row wants is kept: a row past its stale bound says nothing of its orchestrator\'s end', async () => {
  const fx = fake({ live: [psLine(50, 'izno', SOCKET), psLine(51, 'me@minitech', OTHER)] })
  await syncViews(fx.dollar, [], newViewsMemory(), { now: NOW })
  expect(kills(fx.runs)).toEqual([])
  expect(checks(fx.runs)).toEqual([])
  expect(opens(fx.runs)).toEqual([])
})

test('a view that dropped is opened again with no fresh row, while its server runs', async () => {
  const fx = fake({ live: [psLine(40, 'izno', SOCKET)] })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  // The row passed its stale bound and is gone, then the Mac slept and the ssh died.
  fx.world.live = []
  await syncViews(fx.dollar, [], memory, { now: NOW + 25 * 60 * 60 * 1000 })
  expect(opens(fx.runs).length).toBe(1)
  expect(fx.files.get(`${STATE}/views/IznoServer-${SOCKET}.sh`)).toBe(launchScript('izno', SOCKET, 'Orch: far'))
})

test('with no row, a server out of reach is tried again, and one that answers it runs no more is forgotten', async () => {
  const fx = fake({ unreachable: new Set(['izno']) })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  await syncViews(fx.dollar, [], memory, { now: NOW + VIEW_RETRY_CAP_MS })
  expect(checks(fx.runs).length).toBe(2)
  fx.world.unreachable.clear()
  fx.world.servers.clear()
  await syncViews(fx.dollar, [], memory, { now: NOW + 2 * VIEW_RETRY_CAP_MS })
  expect(checks(fx.runs).length).toBe(3)
  await syncViews(fx.dollar, [], memory, { now: NOW + 3 * VIEW_RETRY_CAP_MS })
  expect(checks(fx.runs).length).toBe(3)
  expect(opens(fx.runs)).toEqual([])
})

test('a second view of a server is closed by ending its ssh alone, never by a tmux command, on each server', async () => {
  const fx = fake({ live: [psLine(50, 'izno', SOCKET), psLine(52, 'izno', SOCKET), psLine(51, 'me@minitech', OTHER), psLine(53, 'me@minitech', OTHER)] })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(kills(fx.runs)).toEqual([['kill', '-TERM', '52'], ['kill', '-TERM', '53']])
  expect(fx.runs.some(argv => argv.join(' ').includes('kill-'))).toBe(false)
  expect(checks(fx.runs)).toEqual([])
})

test('each live orchestrator gets its view: two rows on two servers open two', async () => {
  const fx = fake()
  await syncViews(fx.dollar, [row(), row({ name: 'Orch: mini', machine: 'Minitech', home: OTHER })], newViewsMemory(), { now: NOW })
  expect(opens(fx.runs).length).toBe(2)
  expect(fx.files.get(`${STATE}/views/IznoServer-${SOCKET}.sh`)).toBe(launchScript('izno', SOCKET, 'Orch: far'))
  expect(fx.files.get(`${STATE}/views/Minitech-${OTHER}.sh`)).toBe(launchScript('me@minitech', OTHER, 'Orch: mini'))
})

test('a tick that comes while a sync runs opens no second view: one opening per server', async () => {
  const fx = fake({ hold: SOCKET, opensShow: true })
  const memory = newViewsMemory()
  const rows = [row(), row({ name: 'Orch: mini', machine: 'Minitech', home: OTHER })]
  const first = syncViews(fx.dollar, rows, memory, { now: NOW })
  await new Promise(resolve => setTimeout(resolve, 5))
  await syncViews(fx.dollar, rows, memory, { now: NOW + 31000 })
  fx.release()
  await first
  await syncViews(fx.dollar, rows, memory, { now: NOW + 62000 })
  expect(opens(fx.runs).length).toBe(2)
  expect(kills(fx.runs)).toEqual([])
})

test('every server to check has its bound set before the first wait', async () => {
  const fx = fake({ hold: SOCKET })
  const memory = newViewsMemory()
  const first = syncViews(fx.dollar, [row(), row({ name: 'Orch: mini', machine: 'Minitech', home: OTHER })], memory, { now: NOW })
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(memory.backoff.get(`me@minitech|${OTHER}`)?.nextAt).toBe(NOW + VIEW_RETRY_MS)
  fx.release()
  await first
})

test('two sessions\' modules open one view: the second waits on the view\'s lock, then finds the first one\'s view live', async () => {
  const files = new Map<string, string>()
  const world = { live: [] as string[], opensShow: true, hold: SOCKET }
  const a = fake(world, machines(), {}, files)
  const b = fake({}, machines(), {}, files)
  b.world.live = a.world.live
  const first = syncViews(a.dollar, [row()], newViewsMemory(), { now: NOW })
  await new Promise(resolve => setTimeout(resolve, 5))
  await syncViews(b.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(b.logged.some(line => line.includes('is being opened by another session'))).toBe(true)
  a.release()
  await first
  await syncViews(b.dollar, [row()], newViewsMemory(), { now: NOW + 1000 })
  expect(opens(a.runs).length + opens(b.runs).length).toBe(1)
})

test('a view another session opened between the table read and the lock is kept, not doubled', async () => {
  const fx = fake()
  const read = fx.dollar.process.run
  let tables = 0
  Object.assign(fx.dollar.process, {
    run: async (argv: readonly string[], init?: object) => {
      if (argv[0] === 'ps' && ++tables === 2) fx.world.live.push(psLine(70, 'izno', SOCKET))
      return read(argv, init)
    },
  })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(checks(fx.runs)).toEqual([])
  expect(opens(fx.runs)).toEqual([])
})

// A view's lock left in place, `age` ms old.
function lockedFor(age: number) {
  const fx = fake()
  const lock = `${STATE}/views/IznoServer-${SOCKET}.sh.lock`
  fx.files.set(lock, '1\n')
  const since = Date.now() - age
  Object.assign(fx.dollar.fs, { stat: async (p: string) => { if (p !== lock) throw new Error(`ENOENT: ${p}`); return { kind: 'file', size: 2, mtimeMs: since } } })
  return fx
}

// 45 s: past core's own 30 s, within the holder's bounds summed (a table read, a check, the
// launch file's write, an opening).
test('a lock its holder may still hold is left to it: nothing is opened', async () => {
  const fx = lockedFor(45000)
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(checks(fx.runs)).toEqual([])
  expect(opens(fx.runs)).toEqual([])
  expect(fx.logged.filter(line => line.includes('is being opened by another session')).length).toBe(1)
})

test('every run under the lock is bounded, and a lock aged by the bounds through the opening is left to its holder', async () => {
  const holder = fake()
  const lock = `${STATE}/views/IznoServer-${SOCKET}.sh.lock`
  const run = holder.dollar.process.run
  const under: { program: string; timeoutMs: number | undefined }[] = []
  Object.assign(holder.dollar.process, {
    run: async (argv: readonly string[], init?: { timeoutMs?: number }) => {
      if (holder.files.has(lock)) under.push({ program: argv[0]!, timeoutMs: init?.timeoutMs })
      return run(argv, init)
    },
  })
  await syncViews(holder.dollar, [row()], newViewsMemory(), { now: NOW })
  const opening = under.slice(0, under.findIndex(u => u.program === 'osascript') + 1)
  expect(opening.map(u => u.program)).toEqual(['ps', '/usr/bin/ssh', 'mv', 'osascript'])
  expect(under.filter(u => !(u.timeoutMs! > 0))).toEqual([])
  const fx = lockedFor(opening.reduce((sum, u) => sum + u.timeoutMs!, 0))
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(checks(fx.runs)).toEqual([])
  expect(opens(fx.runs)).toEqual([])
})

test('a lock a killed holder left is taken over, and its view opened', async () => {
  const fx = lockedFor(61000)
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(opens(fx.runs).length).toBe(1)
})

test('a process table that cannot be read again under the lock opens nothing, and is said', async () => {
  for (const second of ['fails', 'rejects']) {
    const fx = fake()
    const run = fx.dollar.process.run
    let tables = 0
    Object.assign(fx.dollar.process, {
      run: async (argv: readonly string[], init?: object) => {
        if (argv[0] === 'ps' && ++tables === 2) {
          if (second === 'rejects') throw new Error('timed out')
          return { exitCode: 1, stdout: '', stderr: 'no' }
        }
        return run(argv, init)
      },
    })
    await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
    expect(tables).toBe(2)
    expect(checks(fx.runs)).toEqual([])
    expect(opens(fx.runs)).toEqual([])
    expect(fx.logged.filter(line => line.includes('the process table could not be read again')).length).toBe(1)
  }
})

test('a home server that runs no more opens no view, said once', async () => {
  const fx = fake({ servers: new Set() })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  await syncViews(fx.dollar, [row()], memory, { now: NOW + VIEW_RETRY_MS })
  expect(checks(fx.runs).length).toBe(2)
  expect(opens(fx.runs)).toEqual([])
  expect(fx.logged.filter(line => line.includes('runs no more')).length).toBe(1)
})

// Seen 2026-12-02: a relaunch on mini-tech2 made a home server, failed to show it a tab there and ended
// it half a minute later; this Mac had opened a view of it meanwhile, then said it ran no more.
test('a home server unarmed and younger than its proof window opens no view, said once; armed or older, it does', async () => {
  const young = fake({ versions: { [SOCKET]: 'proof=0 1000\nnow=1060\n' } })
  const memory = newViewsMemory()
  await syncViews(young.dollar, [row()], memory, { now: NOW })
  await syncViews(young.dollar, [row()], memory, { now: NOW + VIEW_RETRY_MS })
  expect(opens(young.runs)).toEqual([])
  expect(young.logged.filter(line => line.includes('has not yet shown its tab')).length).toBe(1)
  expect(memory.homes.size).toBeGreaterThan(0)
  for (const proof of ['proof=1 1000\nnow=1060\n', 'proof=on 1000\nnow=1060\n', `proof=0 1000\nnow=${1000 + PROOF_WINDOW_MS / 1000}\n`]) {
    const shown = fake({ versions: { [SOCKET]: proof } })
    await syncViews(shown.dollar, [row()], newViewsMemory(), { now: NOW })
    expect(opens(shown.runs).length).toBe(1)
  }
  expect(unproven('proof=0 1000\nnow=1060\ntmux 3.4\n3.4\n')).toBe(true)
  expect(versionsApart('proof=0 1000\nnow=1060\ntmux 3.8\n3.4\n')).toBe("its server runs tmux 3.4 and the machine's tmux is 3.8")
})

// Seen 2026-12-02: each home server of a proof run on mini-tech2 opened, then closed, a view tab on the
// operator's screen. One its launcher marked as launched for a proof opens none, armed or not, said once.
test('a home server launched for a proof opens no view, said once', async () => {
  const fx = fake({ versions: { [SOCKET]: 'proof=1 1000 view=no\nnow=1060\n' } })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  await syncViews(fx.dollar, [row()], memory, { now: NOW + VIEW_RETRY_MS })
  expect(opens(fx.runs)).toEqual([])
  expect(fx.logged.filter(line => line.includes('was launched for a proof: no view of it is opened')).length).toBe(1)
  expect(forProof('proof=1 1000 view=yes\nnow=1060\n')).toBe(false)
  expect(unproven('proof=0 1000 view=yes\nnow=1060\n')).toBe(true)
  const shown = fake({ versions: { [SOCKET]: 'proof=1 1000 view=yes\nnow=1060\n' } })
  await syncViews(shown.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(opens(shown.runs).length).toBe(1)
})

// Seen 2026-12-02: two views were opened again with no line saying what had ended them (their ssh, killed by hand).
test('each view that ends is said once with its cause; a second view the module closes is said where it closes it', async () => {
  const ends = () => fake({ live: [psLine(40, 'izno', SOCKET)] })
  const said = async (fx: ReturnType<typeof fake>, change: () => void) => {
    const memory = newViewsMemory()
    await syncViews(fx.dollar, [row()], memory, { now: NOW })
    change()
    fx.world.live = []
    await syncViews(fx.dollar, [row()], memory, { now: NOW + 1000 })
    await syncViews(fx.dollar, [row()], memory, { now: NOW + 2000 })
    return fx.logged.filter(line => line.includes(', ended: ')).map(line => line.split('views | ')[1])
  }
  const running = ends()
  expect(await said(running, () => undefined)).toEqual([`the view of ${SOCKET} (Orch: far) on izno, pid 40, ended: its ssh ended while its server runs: its tab was closed, its ssh was ended or its link was lost`])
  const gone = ends()
  expect(await said(gone, () => gone.world.servers.clear())).toEqual([`the view of ${SOCKET} (Orch: far) on izno, pid 40, ended: its home server ended`])
  const far = ends()
  expect((await said(far, () => far.world.unreachable.add('izno')))[0]).toContain('ended: its machine could not be reached (exit 255: timeout)')
  const twice = fake({ live: [psLine(50, 'izno', SOCKET), psLine(52, 'izno', SOCKET)] })
  const memory = newViewsMemory()
  await syncViews(twice.dollar, [row()], memory, { now: NOW })
  twice.world.live = [psLine(50, 'izno', SOCKET)]
  await syncViews(twice.dollar, [row()], memory, { now: NOW + 1000 })
  expect(twice.logged.filter(line => line.includes(', ended: '))).toEqual([])
  expect(twice.logged.filter(line => line.includes(`closed a second view of ${SOCKET}`)).length).toBe(1)
})

// Seen 2026-12-02: this Mac slept on battery, each view's ssh ended on « Network is unreachable » and took its tab
// with it; the three opened again at the end of the bar, in another order.
test('a view whose link is lost keeps its tab, which connects again: its waiting shell is the view, never opened beside', async () => {
  const path = `${STATE}/views/IznoServer-${SOCKET}.sh`
  expect(launchScript('izno', SOCKET, 'Orch: far').split('\n')[2]).toBe(`while ${viewArgv('izno', SOCKET).map(w => `'${w}'`).join(' ')}; [ $? -eq 255 ]; do sleep 5; done`)
  const shell = `600 ttys050 /bin/sh ${path}`
  const fx = fake({ live: [shell, psLine(601, 'izno', SOCKET)] })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  fx.world.live = [shell]
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 30000 })
  expect([checks(fx.runs), opens(fx.runs), kills(fx.runs)]).toEqual([[], [], []])
  expect(fx.logged.filter(line => line.includes(', ended: '))).toEqual([])
  // A child the shell has just forked shows the shell's own command until it runs its program: no second tab.
  fx.world.live = [shell, shell.replace('600 ', '602 ')]
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 45000 })
  expect(kills(fx.runs)).toEqual([])
  // A second tab of the same server is closed whole, its shell with its ssh, so that it connects no more.
  fx.world.live = [shell, `700 ttys051 /bin/sh ${path}`, psLine(701, 'izno', SOCKET).replace('ttys050', 'ttys051')]
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 60000 })
  expect(kills(fx.runs)).toEqual([['kill', '-TERM', '700', '701']])
})

// The operator, 2026-12-10: « je peux pas fermer les fenêtres local des orchestrateurs distants elle se ré-ouvre
// systématiquement même quand la fermeture était volontaire ».
const CLOSED = `${STATE}/${CLOSED_FILE}`
const TAB = `${STATE}/views/IznoServer-${SOCKET}.sh`
// A view's tab, its shell and its ssh, and a local home tab that stays when the view's tab is closed.
const viewTab = (shell: number) => [`${shell} ttys050 /bin/sh ${TAB}`, psLine(shell + 1, 'izno', SOCKET)]
const localTab = homeLine(300, 'ttys001', 'orch-0000aaaa')
const started = (start: number) => ({ [SOCKET]: `name=Orch: far\nproof=1 ${start} view=yes\nnow=${start + 600}\n` })

test('a view whose tab he closes is not opened again while its server runs, said once, across a reload too', async () => {
  const fx = fake({ live: [...viewTab(600), localTab], versions: started(1000) })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  fx.world.live = [localTab]
  let now = NOW + 30000
  for (let tick = 0; tick < 4; tick++, now += LIST_EVERY_MS) await syncViews(fx.dollar, [row()], memory, { now })
  expect(opens(fx.runs)).toEqual([])
  expect(parseClosed(fx.files.get(CLOSED))).toEqual(new Map([[`iznoserver|${SOCKET}`, '1000']]))
  expect(fx.logged.filter(line => line.includes(', ended: ')).map(line => line.split('views | ')[1])).toEqual([
    `the view of ${SOCKET} (Orch: far) on izno, pid 600, ended: its tab was closed while its server runs: it is opened again when that server ends and another starts, or by view-reopen.sh iznoserver ${SOCKET}`,
  ])
  expect(fx.logged.filter(line => line.includes('is not opened again')).length).toBe(1)
  // Its server is checked once a minute, never more: a closed view costs one ssh per minute.
  const before = checks(fx.runs).length
  await syncViews(fx.dollar, [row()], memory, { now: now - LIST_EVERY_MS + 1000 })
  expect(checks(fx.runs).length).toBe(before)
  // A module loaded afresh reads the close from its file.
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now })
  expect(opens(fx.runs)).toEqual([])
  // Reopened by view-reopen.sh, which removes the close: opened at its next check.
  fx.files.set(CLOSED, withClosed(fx.files.get(CLOSED), `iznoserver|${SOCKET}`, undefined)!)
  await syncViews(fx.dollar, [row()], memory, { now: now + LIST_EVERY_MS })
  expect(opens(fx.runs).length).toBe(1)
})

// Seen 2026-12-11: ~/.claude-bis/claude-orchestrator is a link to ~/.claude/claude-orchestrator; a tab opened by the
// module under one name was no tab for the module under the other, and its close by him read as a lost link.
test('a view whose tab he closes is kept closed, whatever name of its views dir the tab was opened under', async () => {
  const BIS = `${HOME}/.claude-bis/claude-orchestrator`
  const real = { [`${BIS}/views`]: `${STATE}/views` }
  for (const [root, opened] of [[BIS, STATE], [STATE, BIS]] as const) {
    const tab = [`600 ttys050 /bin/sh ${opened}/views/IznoServer-${SOCKET}.sh`, psLine(601, 'izno', SOCKET)]
    const fx = fake({ live: [...tab, localTab], versions: started(1000), real }, machines(), { ORCHESTRATOR_STATE_DIR: root })
    const memory = newViewsMemory()
    await syncViews(fx.dollar, [row()], memory, { now: NOW })
    fx.world.live = [localTab]
    await syncViews(fx.dollar, [row()], memory, { now: NOW + 30000 })
    expect([opens(fx.runs), parseClosed(fx.files.get(`${root}/${CLOSED_FILE}`))]).toEqual([[], new Map([[`iznoserver|${SOCKET}`, '1000']])])
  }
  // A launch file of another dir, one no link ties to it (a trial's own), is no tab of this module: its end is a lost link.
  const other = fake({ live: [`600 ttys050 /bin/sh /elsewhere/views/IznoServer-${SOCKET}.sh`, psLine(601, 'izno', SOCKET), localTab], versions: started(1000), real })
  const memory = newViewsMemory()
  await syncViews(other.dollar, [row()], memory, { now: NOW })
  other.world.live = [localTab]
  await syncViews(other.dollar, [row()], memory, { now: NOW + 30000 })
  expect([opens(other.runs).length, other.files.has(CLOSED)]).toEqual([1, false])
})

test('a lost link, or iTerm2 gone with every tab, is no close: the view connects again, or is opened again', async () => {
  // The link lost: the shell stays and its ssh comes back, nothing is kept closed.
  const lost = fake({ live: [...viewTab(600), localTab], versions: started(1000) })
  const memory = newViewsMemory()
  await syncViews(lost.dollar, [row()], memory, { now: NOW })
  lost.world.live = [viewTab(600)[0]!, localTab]
  await syncViews(lost.dollar, [row()], memory, { now: NOW + 30000 })
  lost.world.live = [viewTab(600)[0]!, psLine(610, 'izno', SOCKET), localTab]
  await syncViews(lost.dollar, [row()], memory, { now: NOW + 60000 })
  expect([opens(lost.runs), lost.files.has(CLOSED)]).toEqual([[], false])
  // Every tab of this Mac gone at once (iTerm2 quit): the view is opened again.
  const quit = fake({ live: [...viewTab(600), localTab], versions: started(1000) })
  const fresh = newViewsMemory()
  await syncViews(quit.dollar, [row()], fresh, { now: NOW })
  quit.world.live = []
  await syncViews(quit.dollar, [row()], fresh, { now: NOW + 30000 })
  expect([opens(quit.runs).length, quit.files.has(CLOSED)]).toEqual([1, false])
})

test('a view with no tab of its own (its ssh alone) that ends is no close, whatever tabs stay: it is opened again', async () => {
  const fx = fake({ live: [psLine(40, 'izno', SOCKET), localTab], versions: started(1000) })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  fx.world.live = [localTab]
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 30000 })
  expect([opens(fx.runs).length, fx.files.has(CLOSED)]).toEqual([1, false])
})

test('his close is kept when the only tabs left are the views of other servers, no local home tab', async () => {
  const near = `${STATE}/views/Minitech-${OTHER}.sh`
  const otherTab = [`700 ttys051 /bin/sh ${near}`, `701 ttys051 ${viewArgv('me@minitech', OTHER).join(' ')}`]
  const versions = { ...started(1000), [OTHER]: 'name=Orch: near\nproof=1 2000 view=yes\nnow=2600\n' }
  const rows = [row(), row({ name: 'Orch: near', machine: 'Minitech', home: OTHER })]
  const fx = fake({ live: [...viewTab(600), ...otherTab], versions })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, rows, memory, { now: NOW })
  fx.world.live = [...otherTab]
  await syncViews(fx.dollar, rows, memory, { now: NOW + 30000 })
  expect(opens(fx.runs)).toEqual([])
  expect(parseClosed(fx.files.get(CLOSED))).toEqual(new Map([[`iznoserver|${SOCKET}`, '1000']]))
})

test('a closed view is opened again once its server ends and a new one starts, and the close is forgotten', async () => {
  const fx = fake({ live: [...viewTab(600), localTab], versions: started(1000) })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  fx.world.live = [localTab]
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 30000 })
  expect(opens(fx.runs)).toEqual([])
  // A new server under the same socket (the orchestrator resumed there): its start differs.
  fx.world.versions = started(5000)
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 30000 + LIST_EVERY_MS })
  expect(opens(fx.runs).length).toBe(1)
  expect(parseClosed(fx.files.get(CLOSED))).toEqual(new Map())
  // A server that ends forgets the close too.
  const gone = fake({ live: [...viewTab(600), localTab], versions: started(1000) })
  const kept = newViewsMemory()
  await syncViews(gone.dollar, [row()], kept, { now: NOW })
  gone.world.live = [localTab]
  await syncViews(gone.dollar, [row()], kept, { now: NOW + 30000 })
  gone.world.servers.clear()
  await syncViews(gone.dollar, [row()], kept, { now: NOW + 30000 + LIST_EVERY_MS })
  expect(parseClosed(gone.files.get(CLOSED))).toEqual(new Map())
})

// The operator, 2026-12-13 (to-do 278): a view marked closed was reopened by view-reopen.sh alone.
test('« open here » reopens a view he closed, and the next tick does not mark it closed again', async () => {
  const fx = fake({ opensShow: true, live: [localTab], versions: started(1000) })
  const memory = newViewsMemory()
  fx.files.set(CLOSED, withClosed(undefined, `iznoserver|${SOCKET}`, '1000')!)
  // Its ended view still the last one seen: a tick that has not read it gone.
  memory.seen!.set('600', { pid: '600', dest: 'izno', socket: SOCKET, tab: true })
  memory.backoff.set(`izno|${SOCKET}`, { tries: 3, nextAt: NOW + VIEW_RETRY_CAP_MS, opened: VIEW_OPENINGS })
  expect(await openView(fx.dollar, row(), memory, { now: NOW })).toBe(`opened a view of ${SOCKET} (Orch: far) on IznoServer`)
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 30000 })
  expect([opens(fx.runs).length, parseClosed(fx.files.get(CLOSED))]).toEqual([1, new Map()])
})

// The operator, 2026-12-25: a press on the Stream Deck shows a remote session, its view opened first where none is.
test("a view shown answers its tab's terminal, opening it first only where none is live", async () => {
  const path = `${STATE}/views/IznoServer-${SOCKET}.sh`
  // The relay runs the ssh on a terminal of its own: the tab's is the shell's.
  const live = fake({ live: [
    `600 ttys050 1 /bin/sh ${path}`,
    `601 ttys050 600 /usr/bin/python3 ${STATE}/views/relay.py ${viewArgv('izno', SOCKET).join(' ')}`,
    `602 ttys099 601 ${viewArgv('izno', SOCKET).join(' ')}`,
  ] })
  expect(await showView(live.dollar, row(), { now: NOW })).toEqual({ tty: '/dev/ttys050' })
  expect(opens(live.runs)).toEqual([])
  const closed = fake({ opensShow: true, live: [localTab], versions: started(1000) })
  closed.files.set(CLOSED, withClosed(undefined, `iznoserver|${SOCKET}`, '1000')!)
  expect(await showView(closed.dollar, row(), { now: NOW })).toEqual({ tty: '/dev/ttys050' })
  expect([opens(closed.runs).length, parseClosed(closed.files.get(CLOSED))]).toEqual([1, new Map()])
})

test("a view shown from outside a session keeps the relay's configuration the coordinator wrote", async () => {
  const fx = fake({ opensShow: true, live: [localTab], tools: '/usr/bin/tmux\n/usr/bin/host-cli\n' })
  fx.files.set('/plugins/orch-root/hooks/voice_view.py', 'new')
  const kept = [`${STATE}/views/voice_view.py`, `${STATE}/views/voice.json`] as const
  for (const path of kept) fx.files.set(path, 'written by the coordinator')
  await showView(fx.dollar, row(), { now: NOW })
  expect(kept.map(path => fx.files.get(path))).toEqual(['written by the coordinator', 'written by the coordinator'])
  expect(fx.files.get(`${STATE}/views/IznoServer-${SOCKET}.sh`)).toContain('voice.json')
})

test('a view that cannot be shown says why', async () => {
  const far = fake({ unreachable: new Set(['izno']) })
  expect(await showView(far.dollar, row(), { now: NOW })).toEqual({ said: `IznoServer could not be reached for ${SOCKET} (exit 255): tried again later` })
  const unmapped = fake({}, machines({}))
  expect(await showView(unmapped.dollar, row(), { now: NOW })).toEqual({ said: `the machine IznoServer of Orch: far is not in ${FILE}: no view of it is opened` })
  const blind = fake({ psFails: true })
  expect(await showView(blind.dollar, row(), { now: NOW })).toEqual({ said: 'the process table could not be read: no view is opened' })
})

test('the closed file keeps each close with its start, and refuses what is not one', () => {
  const one = withClosed(undefined, 'izno|orch-1', '1000')!
  expect(parseClosed(one)).toEqual(new Map([['izno|orch-1', '1000']]))
  expect(withClosed(one, 'izno|orch-1', '1000')).toBeUndefined()
  expect(withClosed(one, 'izno|orch-2', undefined)).toBeUndefined()
  expect(parseClosed(withClosed(one, 'izno|orch-1', undefined))).toEqual(new Map())
  for (const text of [undefined, '', 'nope', '{"version":2,"closed":{}}', '{"version":1,"closed":[]}']) expect(parseClosed(text)).toEqual(new Map())
  expect(parseClosed('{"version":1,"closed":{"a|b":"12","c|d":3,"e|f":"x"}}')).toEqual(new Map([['a|b', '12']]))
  expect([startRead('proof=1 1700 view=yes\n'), startRead('')]).toEqual(['1700', ''])
})

// A relay between a tab's shell and its ssh runs the ssh on a terminal of its own.
test("a view whose ssh runs on another terminal is its tab's by descent: one view, nothing closed", async () => {
  const path = `${STATE}/views/IznoServer-${SOCKET}.sh`
  const fx = fake({ live: [
    `600 ttys050 1 /bin/sh ${path}`,
    `601 ttys050 600 /usr/bin/python3 ${STATE}/views/relay.py ${viewArgv('izno', SOCKET).join(' ')}`,
    `602 ttys099 601 ${viewArgv('izno', SOCKET).join(' ')}`,
  ] })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect([checks(fx.runs), opens(fx.runs), kills(fx.runs)]).toEqual([[], [], []])
  expect(fx.runs.find(argv => argv[0] === 'ps')).toContain('pid=,tty=,ppid=,command=')
})

// Seen 2026-12-11 07:59:52Z-08:01:26Z: a stray loop's ssh, closed alone, came back 5 s later at each tick.
test('a second view that is an ssh alone ends with the /bin/sh loop that runs it, and with no other parent', async () => {
  const path = `${STATE}/views/IznoServer-${SOCKET}.sh`
  const tab = [`94230 ttys050 1 /bin/sh ${path}`, `96133 ttys050 94230 ${viewArgv('izno', SOCKET).join(' ')}`]
  const stray = (parent: string) => [`4400 ttys060 1 ${parent}`, `4488 ttys060 4400 ${viewArgv('izno', SOCKET).join(' ')}`]
  const fx = fake({ live: [...tab, ...stray('/bin/sh /elsewhere/views/IznoServer-orch-cdc52505.sh')] })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(kills(fx.runs)).toEqual([['kill', '-TERM', '4488', '4400']])
  // A parent no /bin/sh, a login shell or the relay, is never ended: the ssh alone is.
  for (const parent of ['-zsh', `/usr/bin/python3 ${STATE}/views/voice_view.py run x`]) {
    const other = fake({ live: [...tab, ...stray(parent)] })
    await syncViews(other.dollar, [row()], newViewsMemory(), { now: NOW })
    expect(kills(other.runs)).toEqual([['kill', '-TERM', '4488']])
  }
})

test("a view is opened behind this Mac's relay where it has the relay's program, dictating where tmux and the host's CLI are here", async () => {
  const program = '/plugins/orch-root/hooks/voice_view.py'
  const path = `${STATE}/views/IznoServer-${SOCKET}.sh`
  const env = { CLAUDE_CONFIG_DIR: `${HOME}/.claude` }
  const fx = fake({ tools: '/opt/bin/tmux\n/opt/bin/hostcli\n' }, machines(), env, new Map([[program, '# relay']]))
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  const relay = `/usr/bin/python3 ${STATE}/views/voice_view.py`
  expect(fx.files.get(path)!.split('\n').slice(2, 5)).toEqual([
    'relay=',
    `/usr/bin/python3 '${STATE}/views/voice_view.py' check '${STATE}/views/voice.json' 2>/dev/null && relay='${relay} run ${STATE}/views/voice.json'`,
    `while $relay ${viewArgv('izno', SOCKET).map(w => `'${w}'`).join(' ')}; [ $? -eq 255 ]; do sleep 5; done`,
  ])
  expect(fx.files.get(`${STATE}/views/voice_view.py`)).toBe('# relay')
  expect(JSON.parse(fx.files.get(`${STATE}/views/voice.json`)!)).toEqual({
    version: 1, tmux: '/opt/bin/tmux', cli: '/opt/bin/hostcli', dir: `${STATE}/voice`, off: `${STATE}/views/voice-off`, socket: 'voice-relay', configDir: env.CLAUDE_CONFIG_DIR,
  })
  // Without the host's CLI the relay runs all the same, to copy the images a paste names, and dictates nothing.
  const lacking = fake({ tools: '/opt/bin/tmux\n' }, machines(), {}, new Map([[program, '# relay']]))
  await syncViews(lacking.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(lacking.files.get(path)).toBe(fx.files.get(path))
  expect(JSON.parse(lacking.files.get(`${STATE}/views/voice.json`)!)).toMatchObject({ tmux: null, cli: null })
})

test("a view is opened alone where this Mac lacks the relay's program", async () => {
  const fx = fake({ tools: '/opt/bin/tmux\n/opt/bin/hostcli\n' }, machines())
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(fx.files.get(`${STATE}/views/IznoServer-${SOCKET}.sh`)).toBe(launchScript('izno', SOCKET, 'Orch: far'))
})

test('a machine out of reach opens nothing, and is tried again after its bound', async () => {
  const fx = fake({ unreachable: new Set(['izno']) })
  const memory: ViewsMemory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 1000 })
  expect(checks(fx.runs).length).toBe(1)
  expect(opens(fx.runs)).toEqual([])
  expect(fx.logged.some(line => line.includes('could not be reached'))).toBe(true)
})

test('a machine the file does not map is a line, said once, and no ssh is run', async () => {
  const fx = fake()
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row({ machine: 'Elsewhere' })], memory, { now: NOW })
  await syncViews(fx.dollar, [row({ machine: 'Elsewhere' })], memory, { now: NOW + 30000 })
  expect(checks(fx.runs)).toEqual([])
  expect(fx.logged.filter(line => line.includes('the machine Elsewhere of Orch: far is not in')).length).toBe(1)
})

test('no machine file, or a refused one, opens and closes nothing', async () => {
  for (const file of [null, '{']) {
    const fx = fake({ live: [psLine(60, 'izno', OTHER)] }, file)
    await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
    expect(fx.runs).toEqual([])
    expect(fx.logged.length).toBe(1)
  }
})

test('a process table that cannot be read opens and closes nothing', async () => {
  const fx = fake({ psFails: true })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(checks(fx.runs)).toEqual([])
  expect(opens(fx.runs)).toEqual([])
})

test('an opening iTerm2 refused is said and tried again after its bound', async () => {
  const fx = fake({ osaFails: true })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  expect(fx.logged.some(line => line.includes('iTerm2 did not open the view'))).toBe(true)
  await syncViews(fx.dollar, [row()], memory, { now: NOW + 1000 })
  expect(opens(fx.runs).length).toBe(1)
})

test('a bench names its own socket shape: a test server is opened, a home server of that bench is not', async () => {
  const fx = fake({ servers: new Set(['izno|remoteview-b-e2e']) })
  await syncViews(fx.dollar, [row({ home: 'remoteview-b-e2e' }), row({ name: 'Orch: other' })], newViewsMemory(), { now: NOW, socketShape: /^remoteview-b-[0-9a-z]+$/ })
  expect(opens(fx.runs).length).toBe(1)
  expect(checks(fx.runs).length).toBe(1)
})

test('the opening runs the launcher\'s osascript stand-in when one is named', async () => {
  const fx = fake({}, machines(), { ORCHESTRATOR_OSASCRIPT: '/usr/bin/false' })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(opens(fx.runs)).toEqual([])
  expect(fx.runs.filter(argv => argv[0] === '/usr/bin/false').length).toBe(1)
})

test('a launch file\'s path iTerm2 would split is refused: nothing handed to it, one line', async () => {
  const fx = fake({}, machines(), { ORCHESTRATOR_STATE_DIR: '/tmp/a b/state' })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(opens(fx.runs)).toEqual([])
  expect(fx.logged.filter(line => line.includes('cannot be handed to iTerm2')).length).toBe(1)
})

test('one view that fails leaves the next to open, and waits for its own bound', async () => {
  const fx = fake({ failWrite: SOCKET })
  const memory = newViewsMemory()
  const rows = [row(), row({ name: 'Orch: mini', machine: 'Minitech', home: OTHER })]
  await syncViews(fx.dollar, rows, memory, { now: NOW })
  expect(opens(fx.runs).length).toBe(1)
  expect(opens(fx.runs)[0]![2]).toContain(OTHER)
  delete fx.world.failWrite
  await syncViews(fx.dollar, rows, memory, { now: NOW + 1000 })
  expect(checks(fx.runs).length).toBe(2)
  await syncViews(fx.dollar, rows, memory, { now: NOW + VIEW_RETRY_MS })
  expect(opens(fx.runs).length).toBe(3)
})

test('a check with no answer opens nothing, and sets its bound', async () => {
  const fx = fake({ rejects: SOCKET })
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row()], memory, { now: NOW })
  expect(opens(fx.runs)).toEqual([])
  expect([...fx.files.keys()].some(p => p.endsWith('.sh'))).toBe(false)
  expect(fx.logged.filter(line => line.includes('no answer')).length).toBe(1)
  expect(memory.backoff.get(`izno|${SOCKET}`)?.nextAt).toBe(NOW + VIEW_RETRY_MS)
})

test('the retry bound doubles at each try and stops at its cap', () => {
  const backoff: Backoff = new Map()
  const bounds: number[] = []
  for (let i = 0; i < 10; i++) {
    tried(backoff, 'k', NOW)
    bounds.push(backoff.get('k')!.nextAt - NOW)
  }
  expect(bounds.slice(0, 4)).toEqual([VIEW_RETRY_MS, 2 * VIEW_RETRY_MS, 4 * VIEW_RETRY_MS, 8 * VIEW_RETRY_MS])
  expect(bounds[9]).toBe(VIEW_RETRY_CAP_MS)
  expect(VIEW_RETRY_CAP_MS).toBe(10 * 60 * 1000)
})

// --- where the view opens, and what never holds it back -------------------------------------

test('the local home tabs are the tmux clients of home servers on a terminal, never a view, a server or another session', () => {
  const table = [
    homeLine(1, 'ttys001', SOCKET), homeLine(2, 'ttys005', OTHER),
    `3 ??       tmux -u -L ${SOCKET} -f /p/home.conf new-session -d -s home -n Orch: x`,
    `4 ??       /opt/homebrew/bin/tmux -u -L ${SOCKET} attach -t home`,
    '5 ttys007  /opt/homebrew/bin/tmux -u -L default attach -t home',
    `6 ttys008  /opt/homebrew/bin/tmux -u -L ${SOCKET} attach -t other`,
    psLine(7, 'izno', SOCKET),
  ].join('\n')
  expect(localHomeTtys(table)).toEqual(['/dev/ttys001', '/dev/ttys005'])
})

test('the view opens as a tab of the window holding the local home tabs, the shown tab selected again', async () => {
  const fx = fake({ live: [homeLine(80, 'ttys001', 'orch-00000001'), homeLine(81, 'ttys005', 'orch-00000002')] })
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  const path = `${STATE}/views/IznoServer-${SOCKET}.sh`
  expect(opens(fx.runs)[0]![2]).toBe(openScript(path, ['/dev/ttys001', '/dev/ttys005']))
  const script = openScript(path, ['/dev/ttys001', '/dev/ttys005'])
  expect(script).toContain('set homeTtys to {"/dev/ttys001", "/dev/ttys005"}')
  expect(script).toContain('select shownTab')
  // A tab made in another window makes that window iTerm2's current one: the one before is put back.
  const steps = ['set heldWindow to id of current window', 'create tab with default profile command', 'select window id heldWindow'].map(step => script.indexOf(step))
  expect(steps.every((at, i) => at > (i === 0 ? -1 : steps[i - 1]!))).toBe(true)
  expect(script).not.toContain('create window')
})

// A view and a home tab are read by the columns before the command: ps is asked for the terminal and the parent.
test('both readings of the process table ask ps for each process\'s pid, terminal, parent and command', async () => {
  const fx = fake()
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  const read = ['ps', '-axww', '-o', 'pid=,tty=,ppid=,command=']
  expect(fx.runs.filter(argv => argv[0] === 'ps')).toEqual([read, read])
})

// The script runs on iTerm2 alone: the lines that choose the window and put the current one back are
// read here as written.
test('the tab is made in the window holding the most home tabs, else the current one, and another current window is put back', () => {
  const lines = openScript('/tmp/v.sh', ['/dev/ttys001']).split('\n').map(line => line.trim()).join('\n')
  expect(lines).toContain([
    'set homeWindow to missing value',
    'set mostHeld to 0',
    'repeat with w in windows',
    'set held to 0',
    'repeat with t in tabs of w',
    'repeat with s in sessions of t',
    'if homeTtys contains ((tty of s) as text) then set held to held + 1',
    'end repeat',
    'end repeat',
    'if held > mostHeld then',
    'set mostHeld to held',
    'set homeWindow to id of w',
    'end if',
    'end repeat',
    'if homeWindow is missing value then set homeWindow to id of current window',
    'tell window id homeWindow',
    'set shownTab to current tab',
    'create tab with default profile command "/bin/sh /tmp/v.sh"',
  ].join('\n'))
  expect(lines).toContain([
    'if heldWindow is not missing value and heldWindow is not homeWindow then',
    'try',
    'select window id heldWindow',
  ].join('\n'))
})

test('the tab\'s title is the orchestrator\'s name, quoted for the shell and holding no control character', () => {
  const script = launchScript('izno', SOCKET, 'Orch: l\'été\u0007\u001b]0;x\n')
  expect(script.split('\n')[1]).toBe(`printf '\\033]0;%s\\007' 'Orch: l'\\''été]0;x'`)
})

// The server's clients are the remote's own affair: a control-mode client a dead ssh left holds
// nothing back, and no list of clients is read.
test('an opening asks its server whether it runs and nothing else, whatever clients it holds', async () => {
  const fx = fake()
  await syncViews(fx.dollar, [row()], newViewsMemory(), { now: NOW })
  expect(checks(fx.runs)).toEqual([checkArgv('izno', SOCKET)])
  expect(opens(fx.runs).length).toBe(1)
})

// --- the row's home ----------------------------------------------------------------------

const sessionRow: SessionRow = {
  role: 'orchestrator', name: 'Orch: belt', repo: null, context_percent: 1, context_tokens: 1, window: 100,
  model: '', busy: false, updated_at: new Date(NOW).toISOString(), waiting: null, blocks: null, waiting_since: null,
}

test('the row carries the home server its orchestrator runs in, and none outside one', () => {
  expect(homeOf(`/private/tmp/tmux-501/${SOCKET},123,0`)).toBe(SOCKET)
  expect(homeOf('/private/tmp/tmux-501/default,123,0')).toBeNull()
  expect(homeOf(undefined)).toBeNull()
  const carried = remoteRowOf(sessionRow, 'iznoserver', [], null, undefined, homeOf(`/tmp/tmux-501/${SOCKET},1,0`))!
  expect(parseRemoteRow(rowText(carried))!.home).toBe(SOCKET)
  const none = remoteRowOf(sessionRow, 'iznoserver', [], null, undefined, null)!
  expect('home' in none).toBe(false)
  expect('home' in parseRemoteRow(rowText(none))!).toBe(false)
})

test('a row whose home is not a home server is refused whole', () => {
  const carried = remoteRowOf(sessionRow, 'iznoserver', [], null, undefined, SOCKET)!
  for (const home of ['orch-../../x', 'default', 'orch-CDC52505', 1, `${SOCKET};x`, `x${SOCKET}`, `${SOCKET}0`, `${SOCKET}\n`]) {
    expect(parseRemoteRow(rowText({ ...carried, home } as unknown as RemoteRow))).toBeNull()
  }
  expect(HOME_SHAPE.test(SOCKET)).toBe(true)
  for (const home of [`${SOCKET};x`, `x${SOCKET}`, `${SOCKET}0`]) expect('home' in remoteRowOf(sessionRow, 'iznoserver', [], null, undefined, home)!).toBe(false)
  expect(homeOf(`/tmp/tmux-501/x${SOCKET},1,0`)).toBeNull()
})

test('a row with a home carries its account and agent count too, each still checked', () => {
  const carried = remoteRowOf(sessionRow, 'iznoserver', [], null, { account: 'compte 2', agents: 3 }, SOCKET)!
  expect(parseRemoteRow(rowText(carried))).toEqual(carried)
  expect(parseRemoteRow(rowText({ ...carried, account: 'a;b' }))).toBeNull()
  expect(parseRemoteRow(rowText({ ...carried, agents: -1 }))).toBeNull()
})

// --- the machine file written by the module, the home servers listed ------------------------

const FAR = 'mini-tech2'
// The destinations ~/.env's MINITECH_LOGIN gives mini-tech2, in the order they are tried.
const FAR_DEST = 'geo@mini-tech2'
const FAR_LOCAL = 'geo@mini-tech2.local'
const probes = (runs: string[][]) => runs.filter(argv => argv[0] === '/usr/bin/ssh' && argv.at(-1) === 'hostname -s').map(argv => argv.at(-2))
const listings = (runs: string[][]) => runs.filter(argv => argv[0] === '/usr/bin/ssh' && argv.at(-1)!.includes("-name 'orch-*'"))
const DISCOVER = { now: NOW, discover: true, listHomes: true }
// The machine file's locks among those taken (each view opening takes its own).
const fileLocks = (locks: string[]) => locks.filter(lock => lock === `${FILE}.lock`)
function withLogin<T extends { files: Map<string, string> }>(fx: T): T {
  fx.files.set(`${HOME}/.env`, 'MINITECH_LOGIN=geo\n')
  return fx
}

test('no machine file: a destination ~/.env gives, proved by its host name, is written in it under its lock, and the view opens', async () => {
  const fx = withLogin(fake({ servers: new Set([`${FAR_LOCAL}|${SOCKET}`]), hosts: { [FAR_DEST]: 'other-mac', [FAR_LOCAL]: `${FAR}.home` } }, null))
  await syncViews(fx.dollar, [row({ machine: FAR })], newViewsMemory(), DISCOVER)
  expect(probes(fx.runs)).toEqual([FAR_DEST, FAR_LOCAL])
  expect(parseMachines(fx.files.get(FILE)!)).toEqual(new Map([[FAR, FAR_LOCAL]]))
  expect(fileLocks(fx.locks)).toEqual([`${FILE}.lock`])
  expect(opens(fx.runs).length).toBe(1)
  expect(fx.logged.some(line => line.includes(`the machine ${FAR} answers as ${FAR_LOCAL}`))).toBe(true)
})

test('a machine the file lacks is added beside the others, found by an alias or a login whose name is the machine\'s, never by another host', async () => {
  const fx = fake({ hosts: { izno: 'IznoServer', [FAR_LOCAL]: FAR } }, machines({ minitech: 'me@minitech' }))
  fx.files.set(`${HOME}/.ssh/config`, 'Host *\n  ServerAliveInterval 60\nHost prod01 geo-prod01\n  HostName 192.0.2.1\nHost izno\n  User izno\n')
  fx.files.set(`${HOME}/.env`, 'MINITECH_LOGIN=geo\nMINITECH_HOST=not-a-login\nPROD_LOGIN=root\n')
  await syncViews(fx.dollar, [row(), row({ name: 'Orch: two', machine: FAR, home: OTHER })], newViewsMemory(), { now: NOW, discover: true })
  expect(probes(fx.runs)).toEqual(['izno', FAR_DEST, FAR_LOCAL])
  expect(parseMachines(fx.files.get(FILE)!)).toEqual(new Map([['iznoserver', 'izno'], ['minitech', 'me@minitech'], [FAR, FAR_LOCAL]]))
  expect(fx.runs.flat().some(word => word.includes('not-a-login') || word.includes('prod'))).toBe(false)
})

test('a machine no candidate proves is a line with each candidate\'s answer, the file is left absent, and it is looked for again only after its bound', async () => {
  const fx = withLogin(fake({ hosts: { [FAR_DEST]: 'someone-else' } }, null))
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [row({ machine: FAR })], memory, DISCOVER)
  await syncViews(fx.dollar, [row({ machine: FAR })], memory, { ...DISCOVER, now: NOW + 1000 })
  expect(probes(fx.runs)).toEqual([FAR_DEST, FAR_LOCAL])
  expect(fx.files.has(FILE)).toBe(false)
  expect(fx.logged.some(line => line.includes(`no destination answers as ${FAR} (2 tried: ${FAR_DEST}: answered as someone-else; ${FAR_LOCAL}: exit 255: timeout): tried again later`))).toBe(true)
  await syncViews(fx.dollar, [row({ machine: FAR })], memory, { ...DISCOVER, now: NOW + VIEW_RETRY_MS })
  expect(probes(fx.runs).length).toBe(4)
})

test('a probe that throws is that candidate\'s answer: the next one is probed and written', async () => {
  const fx = withLogin(fake({ hosts: { [FAR_LOCAL]: FAR }, throws: new Set([FAR_DEST]) }, null))
  await syncViews(fx.dollar, [row({ machine: FAR })], newViewsMemory(), DISCOVER)
  expect(probes(fx.runs)).toEqual([FAR_DEST, FAR_LOCAL])
  expect(parseMachines(fx.files.get(FILE)!)).toEqual(new Map([[FAR, FAR_LOCAL]]))
})

test('a listing that throws on one machine leaves the views of another machine to open', async () => {
  const fx = fake({ homes: { 'me@minitech': `${OTHER}\n` }, throws: new Set(['izno']) }, machines({ iznoserver: 'izno', minitech: 'me@minitech' }))
  await syncViews(fx.dollar, [], newViewsMemory(), DISCOVER)
  expect(opens(fx.runs).length).toBe(1)
  expect(fx.logged.some(line => line.includes('the home servers of iznoserver could not be listed on izno (no answer)'))).toBe(true)
})

// A destination proven once, kept by the module beside the machine file.
const PROVEN_DEST = 'me@far-host'

test('a machine file deleted is written back from the proven destinations by code alone, that destination proven again first', async () => {
  const fx = fake({ hosts: { [PROVEN_DEST]: FAR } }, null)
  fx.files.set(PROVEN, machinesText(new Map([[FAR, PROVEN_DEST]])))
  await syncViews(fx.dollar, [], newViewsMemory(), DISCOVER)
  expect(probes(fx.runs)).toEqual([PROVEN_DEST])
  expect(parseMachines(fx.files.get(FILE)!)).toEqual(new Map([[FAR, PROVEN_DEST]]))
})

test('a proven destination that no longer answers as its machine is not written back', async () => {
  const fx = fake({ hosts: { [PROVEN_DEST]: 'someone-else' } }, null)
  fx.files.set(PROVEN, machinesText(new Map([[FAR, PROVEN_DEST]])))
  await syncViews(fx.dollar, [], newViewsMemory(), DISCOVER)
  expect(probes(fx.runs)).toEqual([PROVEN_DEST])
  expect(fx.files.has(FILE)).toBe(false)
  expect(fx.logged.some(line => line.includes(`${PROVEN_DEST}: answered as someone-else`))).toBe(true)
})

test('each destination of the machine file is kept in the proven file, which a reading that changes nothing leaves as it is', async () => {
  const fx = fake({}, machines({ iznoserver: 'izno', [FAR]: PROVEN_DEST }))
  await syncViews(fx.dollar, [], newViewsMemory(), DISCOVER)
  expect(parseMachines(fx.files.get(PROVEN)!)).toEqual(new Map([['iznoserver', 'izno'], [FAR, PROVEN_DEST]]))
  const locks = fx.locks.filter(lock => lock === `${PROVEN}.lock`).length
  await syncViews(fx.dollar, [], newViewsMemory(), DISCOVER)
  expect(fx.locks.filter(lock => lock === `${PROVEN}.lock`).length).toBe(locks)
})

test('a refused machine file is never written over, and no destination is probed for it', async () => {
  const fx = withLogin(fake({ hosts: { [FAR_DEST]: FAR } }, '{'))
  await syncViews(fx.dollar, [row({ machine: FAR })], newViewsMemory(), DISCOVER)
  expect(fx.files.get(FILE)).toBe('{')
  expect(probes(fx.runs)).toEqual([])
})

test('the file is written under its lock over what it holds then: a file refused meanwhile, a machine or the same one added meanwhile', async () => {
  const added = machinesText(new Map([['iznoserver', 'izno']]))
  const refused = withLogin(fake({ hosts: { [FAR_DEST]: FAR }, duringProbe: files => files.set(FILE, '{') }, null))
  await syncViews(refused.dollar, [row({ machine: FAR })], newViewsMemory(), { now: NOW, discover: true })
  expect(refused.files.get(FILE)).toBe('{')
  expect(fileLocks(refused.locks)).toEqual([`${FILE}.lock`])
  const other = withLogin(fake({ hosts: { [FAR_DEST]: FAR }, duringProbe: files => files.set(FILE, added) }, null))
  await syncViews(other.dollar, [row({ machine: FAR })], newViewsMemory(), { now: NOW, discover: true })
  expect(parseMachines(other.files.get(FILE)!)).toEqual(new Map([['iznoserver', 'izno'], [FAR, FAR_DEST]]))
  const same = withLogin(fake({ hosts: { [FAR_DEST]: FAR }, duringProbe: files => files.set(FILE, machinesText(new Map([[FAR, 'me@192.0.2.10']]))) }, null))
  await syncViews(same.dollar, [row({ machine: FAR })], newViewsMemory(), { now: NOW, discover: true })
  expect(parseMachines(same.files.get(FILE)!)).toEqual(new Map([[FAR, 'me@192.0.2.10']]))
})

test('no production or staging host is ever probed: an alias whose name only begins as the machine\'s, a login of a server\'s name', async () => {
  const fx = fake({ hosts: { izno: 'IznoServer' } }, null)
  fx.files.set(`${HOME}/.ssh/config`, 'Host iznoserver-prod iznoserver-staging geo-prod01 iznoserver-backup izno-mail\n  HostName 192.0.2.1\nHost prod01\n  HostName 192.0.2.2\nHost izno\n  User izno\n')
  fx.files.set(`${HOME}/.env`, 'PROD_LOGIN=root\nIZNOSERVERPROD_LOGIN=root\n')
  await syncViews(fx.dollar, [row()], newViewsMemory(), DISCOVER)
  expect(probes(fx.runs)).toEqual(['izno'])
  expect([namesMatch('iznoserver-prod', 'IznoServer'), namesMatch('iznoserver-staging', 'IznoServer'), namesMatch('geo-prod01', 'geo'), namesMatch('prod01', 'prod'), namesMatch('iznoserver-backup', 'IznoServer'), namesMatch('izno-mail', 'IznoServer')]).toEqual([false, false, false, false, false, false])
  expect([namesMatch('izno', 'IznoServer'), namesMatch('iznoserver2', 'IznoServer'), namesMatch('MINITECH', 'mini-tech2')]).toEqual([true, true, true])
})

// Seen 2026-12-01 at a real wake: « opened a view of orch-84a7bd60 (orch-84a7bd60) on izno ».
test('a home found by its machine\'s listing is named after its window 0, in its tab and its line', async () => {
  const fx = fake({ homes: { izno: `${SOCKET}\n` }, versions: { [SOCKET]: 'name=Orch: TorrentMate\ntmux 3.8\n3.8\n' } }, machines({ iznoserver: 'izno' }))
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [], memory, DISCOVER)
  expect(fx.logged.some(line => line.includes(`opened a view of ${SOCKET} (Orch: TorrentMate) on izno`))).toBe(true)
  expect([...memory.homes.values()].map(home => home.name)).toEqual(['Orch: TorrentMate'])
  expect(versionsApart('name=Orch: a\ntmux 3.8\n3.4\n')).toBe("its server runs tmux 3.4 and the machine's tmux is 3.8")
  expect(versionsApart('name=3.4\ntmux 3.8\n3.8\n')).toBeUndefined()
})

test('a machine of the file shows its home servers with no row at all: an idle orchestrator stays visible', async () => {
  const fx = fake({ homes: { izno: `${SOCKET}\nnot-a-home\n` } }, machines({ iznoserver: 'izno' }))
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [], memory, DISCOVER)
  expect(listings(fx.runs).length).toBe(1)
  expect(opens(fx.runs).length).toBe(1)
  expect(fx.runs.some(argv => argv.join(' ') === checkArgv('izno', SOCKET).join(' '))).toBe(true)
  // Listed again only once its bound has passed.
  await syncViews(fx.dollar, [], memory, { ...DISCOVER, now: NOW + 1000 })
  expect(listings(fx.runs).length).toBe(1)
  await syncViews(fx.dollar, [], memory, { ...DISCOVER, now: NOW + LIST_EVERY_MS })
  expect(listings(fx.runs).length).toBe(2)
})

test('a listing that fails is a line with ssh\'s answer and is tried again after its bound; without listHomes no listing runs', async () => {
  const fx = fake({}, machines({ iznoserver: 'izno' }))
  const memory = newViewsMemory()
  await syncViews(fx.dollar, [], memory, DISCOVER)
  await syncViews(fx.dollar, [], memory, { ...DISCOVER, now: NOW + 1000 })
  expect(listings(fx.runs).length).toBe(1)
  expect(opens(fx.runs)).toEqual([])
  expect(fx.logged.some(line => line.includes('the home servers of iznoserver could not be listed on izno (exit 255: timeout)'))).toBe(true)
  const quiet = fake({ homes: { izno: `${SOCKET}\n` } }, machines({ iznoserver: 'izno' }))
  await syncViews(quiet.dollar, [], newViewsMemory(), { now: NOW })
  expect(listings(quiet.runs)).toEqual([])
})

test('the probe and the listing ask for no password, start nothing and read the remote only', () => {
  expect(probeArgv('izno')).toEqual(['/usr/bin/ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
    '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=8', 'izno', 'hostname -s'])
  const listing = listArgv('izno').at(-1)!
  expect(listing).toContain('has-session -t home')
  // Each dollar escaped from the login shell that hands the line to zsh: expanded there, not before.
  expect(listing).toContain("for s in \\$(find \\${TMUX_TMPDIR:-/tmp}/tmux-\\$(id -u) -maxdepth 1 -name 'orch-*' 2>/dev/null); do n=\\${s##*/}; tmux -L \\$n ")
  expect(listing.match(/(?<!\\)\$/g)).toBeNull()
  expect(listing).not.toMatch(/new-session|kill|attach/)
  expect(listedHomes(`${SOCKET}\n${OTHER}\n${SOCKET}\n-oProxyCommand=x\n`)).toEqual([SOCKET, OTHER])
})

test('the sources of the candidates: aliases without patterns, logins only, names matched on their letters', () => {
  expect(sshAliases('Host *\nHost staging geo-staging api.example.dev\n  HostName x\nhost izno\nHost !bad -oX\n')).toEqual(['staging', 'geo-staging', 'api.example.dev', 'izno'])
  expect(envLogins('export A_LOGIN="ann"\nB_PORT=2222\nC_LOGIN=bad value\nD_LOGIN=dee\n')).toEqual([{ name: 'A', login: 'ann' }, { name: 'D', login: 'dee' }])
  expect([namesMatch('prod01', 'mini-tech2'), namesMatch('mi', 'mini-tech2')]).toEqual([false, false])
  expect(candidatesFor(FAR, ['minitech', 'izno'], [{ name: 'MINITECH', login: 'geo' }])).toEqual(['minitech', FAR_DEST, FAR_LOCAL])
  expect(machinesText(new Map([['b', 'y'], ['a', 'x']]))).toBe('{\n  "version": 1,\n  "machines": {\n    "a": "x",\n    "b": "y"\n  }\n}\n')
  expect(withMachine(machinesText(new Map([['a', 'x']])), 'A', 'y')).toBeUndefined()
  expect(parseMachines(withMachine(machinesText(new Map([['a', 'x']])), 'A', 'y', true)!)).toEqual(new Map([['a', 'y']]))
  expect(withMachine('{', 'a', 'y', true)).toBeUndefined()
})
