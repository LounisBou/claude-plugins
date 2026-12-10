import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { CACHE_FILE, choiceOf, HOSTS_FILE, hostsOf, keyOf, machineOf, main, planOf, quoted, rulesOf, wordsUnder, type Deps, type Machine, type Plan } from './remote-docker.ts'
import type { RunOptions } from './lib/process.ts'
import { shimOf, syncShim } from './shell-profile.ts'

const TOP = '/w/repo'
const same = (p: string): string => p
const plan = (args: string[], cwd = TOP): Plan => planOf(args, cwd, TOP, same)
const why = (args: string[], cwd = TOP): string => {
  const p = plan(args, cwd)
  return p.where === 'local' ? p.why : 'remote'
}
const words = (args: string[], cwd = TOP): string[] => {
  const p = plan(args, cwd)
  assert.equal(p.where, 'remote', p.where === 'local' ? p.why : '')
  return p.where === 'remote' ? wordsUnder(p.words, '/r/run', 'mac/7') : []
}

test('a run that publishes, reaches a device, the host network, a tty, stdin or detaches stays here', () => {
  for (const [args, said] of [
    [['run', '-p', '8080:80', 'img'], 'it publishes a port'],
    [['run', '--publish=80', 'img'], 'it publishes a port'],
    [['run', '-P', 'img'], 'it publishes a port'],
    [['run', '--device', '/dev/x', 'img'], 'it uses a device'],
    [['run', '--network', 'host', 'img'], 'it uses the host network'],
    [['run', '--net=host', 'img'], 'it uses the host network'],
    [['run', '-it', 'img'], 'it reads stdin'],
    [['run', '-qi', 'img'], 'it reads stdin'],
    [['run', '--tty', 'img'], 'it needs a tty'],
    [['run', '-d', 'img'], 'it is detached, a container that outlives the command'],
    [['run', '--rm', '--volumes-from', 'c1', 'img'], "it uses a container of this machine's"],
    [['run', '-e', 'TOKEN', 'img'], "it passes TOKEN from this machine's environment"],
    [['run', '-v', 'data:/data', 'img'], "it mounts a volume of the daemon's"],
    [['run', '--mount', 'type=volume,src=data,dst=/d', 'img'], "it mounts a volume of the daemon's"],
    [['run', '-v', '/Users/me/.ssh:/root/.ssh', 'img'], 'it mounts /Users/me/.ssh, outside the checkout'],
    [['run', '-v', '/var/run/docker.sock:/var/run/docker.sock', 'img'], 'it mounts /var/run/docker.sock, outside the checkout'],
    [['run', '--mount', 'type=bind,source=/etc,target=/e', 'img'], 'it mounts /etc, outside the checkout'],
    [['run', '-v', '../other:/o', 'img'], 'it mounts ../other, outside the checkout'],
    [['run', '--env-file', '/etc/env', 'img'], 'it reads /etc/env, outside the checkout'],
    [['run', '--rm'], 'no image named'],
  ] as const) assert.equal(why([...args]), said, args.join(' '))
})

test('a build that pushes, reads a secret, writes here or builds from outside the checkout stays here', () => {
  for (const [args, said] of [
    [['build', '--push', '-t', 'x', '.'], "it pushes with this machine's credentials"],
    [['build', '--secret', 'id=npm', '.'], 'it reads a secret here'],
    [['build', '-o', 'out', '.'], 'it writes its output here'],
    [['build', '--cache-to', 'type=local,dest=/c', '.'], 'its cache is a directory here'],
    [['build', '-f', '-', '.'], 'it reads a file from stdin'],
    [['build', '-f', '/elsewhere/Dockerfile', '.'], 'it reads /elsewhere/Dockerfile, outside the checkout'],
    [['build', 'https://github.com/o/r.git'], 'its context is not a directory'],
    [['build', '-'], 'its context is not a directory'],
    [['build', '/elsewhere'], 'its context /elsewhere lies outside the checkout'],
    [['build', '-t', 'x'], 'no single build context named'],
    [['build', '--build-context', 'b=/elsewhere', '.'], 'it reads /elsewhere, outside the checkout'],
  ] as const) assert.equal(why([...args]), said, args.join(' '))
})

test("a run's host paths under the checkout are rewritten under the run's directory, its label added, its command kept", () => {
  assert.deepEqual(words(['run', '--rm', '--platform', 'linux/amd64', '-v', `${TOP}:/workspace`, '-w', '/workspace', 'img:1', 'sh', '-c', 'make test -v']), [
    'run', '--rm', '--platform', 'linux/amd64', '-v', '/r/run:/workspace', '-w', '/workspace', '--label', 'remote-docker.run=mac/7', 'img:1', 'sh', '-c', 'make test -v'])
  assert.deepEqual(words(['run', `--volume=${TOP}/src:/s:ro`, '--mount', `type=bind,src=${TOP}/out,dst=/o,readonly`, '--env-file', `${TOP}/.env`, '-e', 'A=1', '-v', '/cache', 'img']), [
    'run', '--volume', '/r/run/src:/s:ro', '--mount', 'type=bind,src=/r/run/out,dst=/o,readonly', '--env-file', '/r/run/.env', '-e', 'A=1', '-v', '/cache', '--label', 'remote-docker.run=mac/7', 'img'])
  assert.deepEqual(words(['run', '--mount', `source=${TOP}/sub,type=bind,target=/t`, '-v', `./data:/d`, 'img'], `${TOP}/sub`), [
    'run', '--mount', 'source=/r/run/sub,type=bind,target=/t', '-v', '/r/run/sub/data:/d', '--label', 'remote-docker.run=mac/7', 'img'])
  assert.deepEqual(words(['run', '--rm', '--', 'img', 'x']), ['run', '--rm', '--label', 'remote-docker.run=mac/7', '--', 'img', 'x'])
  const p = plan(['run', '-q', '--rm', 'img:2'])
  assert.equal(p.where === 'remote' ? p.image : null, 'img:2')
})

test("a build's context and Dockerfile under the checkout stay relative, or are rewritten when absolute", () => {
  assert.deepEqual(words(['build', '-q', '--platform', 'linux/amd64', '-t', 'img:1', '-f', 'Dockerfile_Ceedling', '.']), ['build', '-q', '--platform', 'linux/amd64', '-t', 'img:1', '-f', 'Dockerfile_Ceedling', '.'])
  assert.deepEqual(words(['build', `--file=${TOP}/d/Dockerfile`, '--build-context', `b=${TOP}/lib`, '--build-context', 'c=docker-image://alpine', TOP]), [
    'build', '--file', '/r/run/d/Dockerfile', '--build-context', 'b=/r/run/lib', '--build-context', 'c=docker-image://alpine', '/r/run'])
})

test('another subcommand is no run or build', () => {
  assert.equal(why(['ps']), 'docker ps is not a run or a build')
})

test('links are resolved before a path is judged under the checkout', () => {
  const real = (p: string): string => p.replace('/link', TOP)
  const p = planOf(['run', '-v', '/link/x:/x', 'img'], TOP, TOP, real)
  assert.deepEqual(p.where === 'remote' ? wordsUnder(p.words, '/r', 'l') : p.why, ['run', '-v', '/r/x:/x', '--label', 'remote-docker.run=l', 'img'])
})

const figures = (level: number, swapGib: number, load: number, cpus = 8, memGib = 16): string =>
  `${level}\ntotal = 2048,00M  used = ${(swapGib * 1024).toFixed(2).replace('.', ',')}M  free = 0,00M  (encrypted)\n${memGib * 1024 ** 3}\n{ ${String(load).replace('.', ',')} 2,28 2,31 }\n${cpus}\n`
const machine = (level: number, swapGib: number, load: number, cpus = 8, memGib = 16): Machine => machineOf(figures(level, swapGib, load, cpus, memGib))!

test("a machine's figures are read from sysctl, and a reading not whole is none", () => {
  assert.deepEqual(machineOf(figures(1, 0.5, 1.92)), { reading: { level: 1, swapBytes: 0.5 * 1024 ** 3, memBytes: 16 * 1024 ** 3 }, load: 1.92, cpus: 8 })
  assert.equal(machineOf('1\n'), null)
  assert.equal(machineOf(figures(1, 0.5, 1.92).replace(/\n8\n$/, '\n0\n')), null)
})

test('the least loaded calm machine is chosen; a host not calm or unread is out; this machine wins a tie', () => {
  const env = {}
  const busy = machine(1, 10.4, 5.1, 14, 24)
  assert.equal(choiceOf(busy, [{ host: 'g@mini', machine: machine(1, 0.7, 1.9) }], env), 'g@mini')
  assert.equal(choiceOf(busy, [{ host: 'g@mini', machine: machine(4, 0.7, 1.9) }], env), null, 'a host at critical pressure')
  assert.equal(choiceOf(busy, [{ host: 'g@mini', machine: machine(1, 9, 1.9) }], env), null, 'a host in alert by its swap')
  assert.equal(choiceOf(busy, [{ host: 'g@mini', machine: machine(1, 6, 1.9) }], env), null, 'a host in alert, even with a lower swap share than this one')
  assert.equal(choiceOf(busy, [{ host: 'g@mini', machine: null }], env), null, 'a host that did not answer')
  const calm = machine(1, 0.5, 1, 14, 24)
  assert.equal(choiceOf(calm, [{ host: 'g@mini', machine: machine(1, 2, 1) }], env), null, 'a bigger swap share')
  assert.equal(choiceOf(calm, [{ host: 'g@mini', machine: machine(1, 0.5 * 16 / 24, 4) }], env), null, 'a tie on swap, more load per core')
  assert.equal(choiceOf(calm, [{ host: 'g@a', machine: machine(1, 1, 1) }, { host: 'g@b', machine: machine(1, 0.1, 1) }], env), 'g@b')
  assert.equal(choiceOf(null, [{ host: 'g@a', machine: machine(1, 0, 0) }], env), null, 'unreadable here: nothing beats zero')
})

test("the operator's host file: user@host lines, comments and blanks skipped, any other line said and left out", () => {
  const said: string[] = []
  assert.deepEqual(hostsOf('# hosts\n\nbuild@mini.local\n-oProxyCommand=x\nhost-only\n', l => said.push(l)), ['build@mini.local'])
  assert.deepEqual(said, ['container-hosts: -oProxyCommand=x is no user@host, left out', 'container-hosts: host-only is no user@host, left out'])
  assert.deepEqual(hostsOf(undefined, () => assert.fail()), [])
})

test('the rsync rules keep exactly the listed files and their directories, wildcards escaped', () => {
  assert.equal(rulesOf(['a.c', 'src/x/y.c', 'src/z.h', 'odd[1]*.c']), '/a.c\n/src/\n/src/x/\n/src/x/y.c\n/src/z.h\n/odd\\[1]\\*.c\n')
})

test("a checkout's directory there is its origin's owner-name, else its own name", () => {
  assert.equal(keyOf('git@github.com:acme/firmware.git\n', '/w/x'), 'acme-firmware')
  assert.equal(keyOf('https://github.com/o/r', '/w/x'), 'o-r')
  assert.equal(keyOf('', '/w/my repo'), 'my_repo')
})

test('a word is quoted for a POSIX shell', () => {
  assert.equal(quoted("it's"), `'it'\\''s'`)
})

type Call = { argv: string[]; options?: RunOptions | undefined }
function world(over: { env?: Record<string, string>; hosts?: string | undefined; replies?: (argv: string[]) => { status: number | null; stdout: string } | undefined; attach?: (argv: string[]) => number | null; cache?: string; signal?: NodeJS.Signals; cwd?: string } = {}) {
  const calls: Call[] = []
  const attached: string[][] = []
  const said: string[] = []
  const files = new Map<string, string>()
  if (over.hosts !== undefined) files.set(`/state/${HOSTS_FILE}`, over.hosts)
  if (over.cache !== undefined) files.set(`/state/${CACHE_FILE}`, over.cache)
  let handler: ((s: NodeJS.Signals) => void) | undefined
  const deps: Deps = {
    env: { ORCHESTRATOR_STATE_DIR: '/state', ORCHESTRATOR_REAL_DOCKER: '/usr/local/bin/docker', ...over.env },
    cwd: over.cwd ?? TOP, home: '/home/me', pid: 7, machine: 'mac', now: () => 1_000_000,
    run: async (argv, options) => {
      calls.push({ argv: [...argv], options })
      const own = over.replies?.([...argv])
      if (own !== undefined) return { ...own, stderr: '' }
      const last = argv[argv.length - 1] ?? ''
      if (argv[0] === 'git' && argv[1] === 'rev-parse') return { status: 0, stdout: `${TOP}\n`, stderr: '' }
      if (argv[0] === 'git' && argv[1] === 'config') return { status: 0, stdout: 'git@github.com:o/r.git\n', stderr: '' }
      if (argv[0] === 'git' && argv[1] === 'ls-files') return { status: 0, stdout: 'a.c\0src/b.c\0', stderr: '' }
      if (argv[0] === 'sysctl') return { status: 0, stdout: figures(1, 10.4, 5.1, 14, 24), stderr: '' }
      if (argv.includes('sysctl')) return { status: 0, stdout: figures(1, 0.7, 1.9), stderr: '' }
      if (last.includes('mkdir -p remote-docker')) return { status: 0, stdout: '/home/g\n', stderr: '' }
      if (last.includes('cp -cR')) return { status: 0, stdout: 'mac/7\nmac/99\nother/5\nmac/12\n', stderr: '' }
      if (last.includes('-newer')) return { status: 0, stdout: './build/out.txt\0./x.hex\0', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    },
    attach: async argv => {
      attached.push([...argv])
      if (over.signal !== undefined) handler?.(over.signal)
      return over.attach?.([...argv]) ?? 0
    },
    read: path => files.get(path),
    write: (path, text) => void files.set(path, text),
    real: same,
    alive: pid => pid === 12,
    onSignal: h => {
      handler = h
      return () => { handler = undefined }
    },
    io: { out: () => {}, err: text => void said.push(text) },
  }
  return { deps, calls, attached, said, files, scripts: (): string[] => calls.filter(c => c.argv[0] === 'ssh' && !c.argv.includes('sysctl')).map(c => (c.argv.at(-1) ?? '').replace(/^sh -c '/, '').replace(/'$/, '').replaceAll(`'\\''`, `'`)) }
}

const RUN = ['run', '--rm', '-v', `${TOP}:/workspace`, '-w', '/workspace', 'img:1', 'ceedling', 'test:all']

test('the opt-out, DOCKER_HOST, DOCKER_CONTEXT and no host file run the real docker here, silently', async () => {
  for (const env of [{ ORCHESTRATOR_CONTAINERS: 'local' }, { DOCKER_HOST: 'tcp://x' }, { DOCKER_CONTEXT: 'c' }, {}]) {
    const w = world({ env, hosts: Object.keys(env).length === 0 ? undefined : 'g@mini\n' })
    assert.equal(await main(RUN, w.deps), 0)
    assert.deepEqual(w.attached, [['/usr/local/bin/docker', ...RUN]], JSON.stringify(env))
    assert.deepEqual(w.said, [])
  }
})

test('outside a checkout, or a run that must stay, runs here with its reason said', async () => {
  const outside = world({ hosts: 'g@mini\n', replies: a => a[1] === 'rev-parse' ? { status: 128, stdout: '' } : undefined })
  await main(RUN, outside.deps)
  assert.deepEqual([outside.attached[0]?.[0], outside.said], ['/usr/local/bin/docker', ['docker: running here: not inside a git checkout\n']])
  const ported = world({ hosts: 'g@mini\n' })
  await main(['run', '-p', '1:1', 'img'], ported.deps)
  assert.deepEqual(ported.said, ['docker: running here: it publishes a port\n'])
})

test('this machine the least loaded: here, said, and the choice cached for a minute', async () => {
  const w = world({ hosts: 'g@mini\n', replies: a => a.includes('sysctl') && a[0] === 'ssh' ? { status: 0, stdout: figures(1, 12, 7) } : undefined })
  await main(RUN, w.deps)
  assert.deepEqual(w.said, ['docker: running here: this machine is the least loaded, or no host answered calm\n'])
  assert.deepEqual(JSON.parse(w.files.get(`/state/${CACHE_FILE}`) ?? ''), { version: 1, at: 1_000_000, host: null, among: ['g@mini'] })
  const cached = world({ hosts: 'g@mini\n', cache: JSON.stringify({ version: 1, at: 1_000_000 - 59_000, host: 'g@mini', among: ['g@mini'] }) })
  await main(RUN, cached.deps)
  assert.equal(cached.calls.filter(c => c.argv.includes('sysctl')).length, 0, 'a fresh cache reads no machine')
  const stale = world({ hosts: 'g@mini\n', cache: JSON.stringify({ version: 1, at: 1_000_000 - 61_000, host: 'g@mini', among: ['g@mini'] }) })
  await main(RUN, stale.deps)
  assert.equal(stale.calls.filter(c => c.argv.includes('sysctl')).length, 2, 'a stale cache reads both machines')
})

test('remotely: lock, sync of the listed files, clone, the command in the clone with its label, files back, then the cleanup', async () => {
  const w = world({ hosts: 'g@mini\n', attach: a => a[0] === 'ssh' ? 3 : 0 })
  assert.equal(await main(RUN, w.deps), 3, "the command's exit code")
  assert.deepEqual(w.said, ['docker: running on g@mini\n'])
  const [lock, clone, wrote, clean] = w.scripts()
  assert.match(lock ?? '', /^docker image inspect 'img:1' >\/dev\/null 2>&1 \|\| \{ echo absent; exit 0; \}; mkdir -p remote-docker\/o-r && .*mkdir remote-docker\/o-r\/\.lock/)
  const sync = w.calls.find(c => c.argv[0] === 'rsync' && c.argv.includes('--include-from=-'))
  assert.deepEqual([sync?.argv.slice(-2), sync?.options?.input], [[`${TOP}/`, 'g@mini:remote-docker/o-r/base/'], '/a.c\n/src/\n/src/b.c\n'])
  assert.ok(sync?.argv.includes('--delete-excluded') && sync.argv.includes('--exclude=*'), 'a file gone from the checkout is gone there')
  assert.match(clone ?? '', /\{ cp -cR base run-7-lfls 2>\/dev\/null \|\| cp -R base run-7-lfls; \} && touch run-7-lfls\.start; s=\$\?; rmdir \.lock;/)
  const command = w.attached[0] ?? []
  assert.deepEqual(command.slice(-3), ['-n', 'g@mini', `cd '/home/g/remote-docker/o-r/run-7-lfls' && exec docker 'run' '--rm' '-v' '/home/g/remote-docker/o-r/run-7-lfls:/workspace' '-w' '/workspace' '--label' 'remote-docker.run=mac/7' 'img:1' 'ceedling' 'test:all'`])
  assert.match(wrote ?? '', /find \. -type f -newer \.\.\/run-7-lfls\.start -print0/)
  const back = w.calls.find(c => c.argv[0] === 'rsync' && c.argv.includes('--from0'))
  assert.deepEqual([back?.argv.slice(-2), back?.options?.input], [['g@mini:remote-docker/o-r/run-7-lfls/', `${TOP}/`], 'build/out.txt\0x.hex\0'])
  assert.match(clean ?? '', /label=remote-docker.run=mac\/7'.*label=remote-docker.run=mac\/99'.*rm -rf remote-docker\/o-r\/run-7-lfls remote-docker\/o-r\/run-7-lfls\.start$/)
  assert.doesNotMatch(clean ?? '', /mac\/12|other\/5/, 'a live shim\'s container and another machine\'s are left')
})

test('a build in a subdirectory runs in the same subdirectory of the clone, and checks no image', async () => {
  const w = world({ hosts: 'g@mini\n', cwd: `${TOP}/sub` })
  await main(['build', '-t', 'x', '.'], w.deps)
  assert.equal(w.attached[0]?.at(-1), `cd '/home/g/remote-docker/o-r/run-7-lfls/sub' && exec docker 'build' '-t' 'x' '.'`)
  assert.doesNotMatch(w.scripts()[0] ?? '', /image inspect/)
})

test('an image absent there, or a step before the command that fails, runs it here; nothing is left there', async () => {
  const absent = world({ hosts: 'g@mini\n', replies: a => (a.at(-1) ?? '').includes('mkdir -p remote-docker') ? { status: 0, stdout: 'absent\n' } : undefined })
  await main(RUN, absent.deps)
  assert.deepEqual([absent.attached, absent.said], [[['/usr/local/bin/docker', ...RUN]], ['docker: running here: the image img:1 is not on g@mini: docker save img:1 | docker -H ssh://g@mini load\n']])
  const unsynced = world({ hosts: 'g@mini\n', replies: a => a[0] === 'rsync' ? { status: 23, stdout: '' } : undefined })
  await main(RUN, unsynced.deps)
  assert.deepEqual(unsynced.said, ['docker: running here: the checkout could not be copied to g@mini\n'])
  assert.match(unsynced.scripts().at(-1) ?? '', /^rmdir remote-docker\/o-r\/\.lock 2>\/dev\/null; rm -rf /)
  const unreached = world({ hosts: 'g@mini\n', replies: a => (a.at(-1) ?? '').includes('mkdir -p remote-docker') ? { status: 255, stdout: '' } : undefined })
  await main(RUN, unreached.deps)
  assert.deepEqual(unreached.said, ['docker: running here: g@mini could not be prepared\n'])
})

test('a signal during the run removes its containers and its directory there, and exits 128 + its number', async () => {
  const w = world({ hosts: 'g@mini\n', signal: 'SIGTERM', attach: () => null })
  assert.equal(await main(RUN, w.deps), 143)
  assert.match(w.scripts().at(-1) ?? '', /label=remote-docker.run=mac\/7'.*rm -rf remote-docker\/o-r\/run-7-lfls /)
  assert.ok(!w.calls.some(c => c.argv.includes('--from0')), 'nothing brought back from a stopped run')
})

test('ssh lost during the run: said, not run again, still cleaned', async () => {
  const w = world({ hosts: 'g@mini\n', attach: () => 255 })
  assert.equal(await main(RUN, w.deps), 255)
  assert.deepEqual(w.said, ['docker: running on g@mini\n', 'docker: ssh to g@mini failed during the run (255): not run again\n'])
  assert.equal(w.attached.length, 1)
})

test('the shim hands run and build to the script and any other subcommand to the next docker on PATH', () => {
  const shim = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'shell', 'docker-shim')
  const bin = mkdtempSync(join(tmpdir(), 'docker-shim-'))
  mkdirSync(join(bin, 'real'))
  writeFileSync(join(bin, 'real', 'docker'), '#!/bin/sh\necho "real $*"\n')
  chmodSync(join(bin, 'real', 'docker'), 0o755)
  const env = { ...process.env, PATH: `${shim}:${join(bin, 'real')}:${process.env['PATH'] ?? ''}`, ORCHESTRATOR_CONTAINERS: 'local' }
  assert.equal(execFileSync(join(shim, 'docker'), ['ps', '-a'], { env, encoding: 'utf8' }), 'real ps -a\n')
  assert.equal(execFileSync(join(shim, 'docker'), ['run', '--rm', 'img'], { env, encoding: 'utf8' }), 'real run --rm img\n')
})

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test("the sync points the link beside the shell file's copy at the plugin's shim, again after a deploy; a user's file of that name is left", () => {
  const state = join(mkdtempSync(join(tmpdir(), 'shim-link-')), 'claude-orchestrator')
  assert.equal(syncShim(PLUGIN, state, false), false, 'no state directory: nothing')
  mkdirSync(state)
  assert.equal(syncShim(PLUGIN, state, true), true)
  assert.equal(existsSync(join(state, 'docker-shim')), false, 'a dry run links nothing')
  assert.equal(syncShim(PLUGIN, state, false), true)
  assert.equal(readlinkSync(join(state, 'docker-shim')), shimOf(PLUGIN))
  assert.equal(syncShim(PLUGIN, state, false), false, 'up to date')
  const moved = join(state, '..', 'old-plugin')
  mkdirSync(join(moved, 'shell', 'docker-shim'), { recursive: true })
  assert.equal(syncShim(moved, state, false), true, 'a deploy elsewhere')
  assert.equal(readlinkSync(join(state, 'docker-shim')), shimOf(moved))
  const mine = join(mkdtempSync(join(tmpdir(), 'shim-mine-')), 'claude-orchestrator')
  mkdirSync(join(mine, 'docker-shim'), { recursive: true })
  assert.equal(syncShim(PLUGIN, mine, false), false)
  assert.equal(lstatSync(join(mine, 'docker-shim')).isSymbolicLink(), false)
})

test("the shell file puts the shim first on PATH in a spawned session's shell only", () => {
  const config = mkdtempSync(join(tmpdir(), 'shim-profile-'))
  mkdirSync(join(config, 'claude-orchestrator'))
  symlinkSync(shimOf(PLUGIN), join(config, 'claude-orchestrator', 'docker-shim'))
  const first = (shell: string, spawned: boolean): string => execFileSync(shell, ['-c', `. '${join(PLUGIN, 'shell', 'profile.sh')}'; printf %s "\${PATH%%:*}"`], {
    env: { PATH: '/usr/bin:/bin', HOME: config, CLAUDE_CONFIG_DIR: config, ...(spawned ? { ORCHESTRATOR_SPAWNED: '1' } : {}) }, encoding: 'utf8',
  })
  for (const shell of ['/bin/bash', '/bin/zsh', '/bin/sh'].filter(s => existsSync(s))) {
    assert.equal(first(shell, true), join(config, 'claude-orchestrator', 'docker-shim'), shell)
    assert.equal(first(shell, false), '/usr/bin', shell)
  }
})
