import '../../../core/test-tmp.ts'
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { CACHE_FILE, changesScript, choiceOf, cleanScript, HOSTS_FILE, manifestScript, syncsOf, hostsOf, keyOf, machineOf, main, NOT_BACK, planOf, prepareScript, processDeps, quoted, rulesOf, settleScript, unlisted, wordsUnder, type Deps, type Machine, type Plan } from './remote-docker.ts'
import { run, type RunOptions } from './lib/process.ts'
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
  return p.where === 'remote' ? wordsUnder(p.words, '/r/run', 'mac/7', 'k/r') : []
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

test('a build stays here, whatever it names: the image it makes is this machine\'s', () => {
  assert.equal(why(['build', '-t', 'x', '.']), 'docker build is not a run')
})

test('a flag given its value after = stays one word, and the image after it is the image', () => {
  assert.deepEqual(words(['run', '--rm=false', '--init=true', '--sig-proxy=false', 'img', 'ls']), [
    'run', '--rm=false', '--init=true', '--sig-proxy=false', '--label', 'remote-docker.run=mac/7', '--label', 'remote-docker.dir=k/r', 'img', 'ls'])
  const p = plan(['run', '--read-only=true', 'img:3'])
  assert.equal(p.where === 'remote' ? p.image : null, 'img:3')
})

test('a remote plan names the host paths it reads; one git does not list, as a file or a directory holding one, is found', () => {
  const p = plan(['run', '-v', `${TOP}:/w`, '-v', './node_modules:/w/node_modules', '--env-file', '.env', '--mount', `type=bind,src=${TOP}/src,dst=/s`, 'img'])
  assert.deepEqual(p.where === 'remote' ? p.paths : p.why, ['', 'node_modules', '.env', 'src'])
  assert.equal(unlisted(['', 'src', 'a.c'], ['a.c', 'src/b.c']), null)
  assert.equal(unlisted(['', 'node_modules'], ['a.c', 'src/b.c']), 'node_modules')
  assert.equal(unlisted(['.env'], ['a.c', '.envrc']), '.env')
  assert.equal(unlisted(['sr'], ['src/b.c']), 'sr', 'a prefix of a name is no directory')
  assert.equal(unlisted(['node_modules/a', '.env', 'tb'], ['a.c'], ['node_modules/', '.env', 'tb/x.o']), null, 'an ignored path is there')
})

test("a run's host paths under the checkout are rewritten under the run's directory, its label added, its command kept", () => {
  assert.deepEqual(words(['run', '--rm', '--platform', 'linux/amd64', '-v', `${TOP}:/workspace`, '-w', '/workspace', 'img:1', 'sh', '-c', 'make test -v']), [
    'run', '--rm', '--platform', 'linux/amd64', '-v', '/r/run:/workspace', '-w', '/workspace', '--label', 'remote-docker.run=mac/7', '--label', 'remote-docker.dir=k/r', 'img:1', 'sh', '-c', 'make test -v'])
  assert.deepEqual(words(['run', `--volume=${TOP}/src:/s:ro`, '--mount', `type=bind,src=${TOP}/out,dst=/o,readonly`, '--env-file', `${TOP}/.env`, '-e', 'A=1', '-v', '/cache', 'img']), [
    'run', '--volume', '/r/run/src:/s:ro', '--mount', 'type=bind,src=/r/run/out,dst=/o,readonly', '--env-file', '/r/run/.env', '-e', 'A=1', '-v', '/cache', '--label', 'remote-docker.run=mac/7', '--label', 'remote-docker.dir=k/r', 'img'])
  assert.deepEqual(words(['run', '--mount', `source=${TOP}/sub,type=bind,target=/t`, '-v', `./data:/d`, 'img'], `${TOP}/sub`), [
    'run', '--mount', 'source=/r/run/sub,type=bind,target=/t', '-v', '/r/run/sub/data:/d', '--label', 'remote-docker.run=mac/7', '--label', 'remote-docker.dir=k/r', 'img'])
  assert.deepEqual(words(['run', '--rm', '--', 'img', 'x']), ['run', '--rm', '--label', 'remote-docker.run=mac/7', '--label', 'remote-docker.dir=k/r', '--', 'img', 'x'])
  const p = plan(['run', '-q', '--rm', 'img:2'])
  assert.equal(p.where === 'remote' ? p.image : null, 'img:2')
})

test('another subcommand is no run or build', () => {
  assert.equal(why(['ps']), 'docker ps is not a run')
})

test('links are resolved before a path is judged under the checkout', () => {
  const real = (p: string): string => p.replace('/link', TOP)
  const p = planOf(['run', '-v', '/link/x:/x', 'img'], TOP, TOP, real)
  assert.deepEqual(p.where === 'remote' ? wordsUnder(p.words, '/r', 'l', 'k/r') : p.why, ['run', '-v', '/r/x:/x', '--label', 'remote-docker.run=l', '--label', 'remote-docker.dir=k/r', 'img'])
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
  assert.equal(rulesOf(['build/out/', 'nm/']), '/build/\n/build/out/***\n/nm/***\n', 'a directory ignored whole is kept whole')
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
function world(over: { ignored?: string; env?: Record<string, string>; hosts?: string | undefined; replies?: (argv: string[]) => { status: number | null; stdout: string } | undefined; attach?: (argv: string[]) => number | null; cache?: string; signal?: NodeJS.Signals; cwd?: string } = {}) {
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
      if (argv[0] === 'git' && argv[1] === '--literal-pathspecs') return { status: 0, stdout: over.ignored ?? '', stderr: '' }
      if (argv[0] === 'git' && argv[1] === 'ls-files') return { status: 0, stdout: 'a.c\0src/b.c\0', stderr: '' }
      if (argv[0] === '/usr/local/bin/docker' && argv[1] === 'image') return { status: 0, stdout: 'sha256:abc\n', stderr: '' }
      if (argv[0] === 'sysctl') return { status: 0, stdout: figures(1, 10.4, 5.1, 14, 24), stderr: '' }
      if (argv.includes('sysctl')) return { status: 0, stdout: figures(1, 0.7, 1.9), stderr: '' }
      if (last.includes('mkdir -p "$HOME/remote-docker')) return { status: 0, stdout: '/home/g\nmac/7\nmac/99\nother/5\nmac/12\n', stderr: '' }
      if (last.includes('delete $b')) return { status: 0, stdout: '+ f - - build/out.txt\0+ f - - x.hex\0', stderr: '' }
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
    stat: () => null,
    remove: () => true,
    alive: pid => pid === 12,
    onSignal: h => {
      handler = h
      return () => { handler = undefined }
    },
    io: { out: () => {}, err: text => void said.push(text) },
  }
  const unquoted = (text: string): string => text.replace(/^sh -c '/, '').replace(/'$/, '').replaceAll(`'\\''`, `'`)
  return { deps, calls, attached, said, files, unquoted, scripts: (): string[] => calls.filter(c => c.argv[0] === 'ssh' && !c.argv.includes('sysctl')).map(c => unquoted(c.argv.at(-1) ?? '')) }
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

test('remotely: the image checked, the clone under the lock, the sync into it, the command in it with its labels, files back, then the cleanup', async () => {
  const w = world({ hosts: 'g@mini\n', attach: a => a[0] === 'ssh' ? 3 : 0 })
  assert.equal(await main(RUN, w.deps), 3, "the command's exit code")
  assert.deepEqual(w.said, ['docker: running on g@mini\n'])
  const [prepare, manifest, wrote, clean] = w.scripts()
  assert.equal(prepare, prepareScript({ key: 'o-r', run: 'run-7-lfls' }, 'img:1', 'sha256:abc'))
  const syncs = w.calls.filter(c => c.argv[0] === 'rsync' && c.argv.includes('--filter=. -'))
  assert.deepEqual(syncs.map(c => [c.argv.slice(-2), c.options?.input]), [[[`${TOP}/`, 'g@mini:remote-docker/o-r/run-7-lfls/'], '+ /a.c\n+ /src/\n+ /src/b.c\n- *\n']], 'nothing ignored: one sync')
  assert.ok(syncs[0]?.argv.includes('--delete-excluded') && syncs[0].argv.includes('-c'), 'a file gone from the checkout is gone there, the listed files compared by content')
  const command = w.attached[0] ?? []
  assert.deepEqual(command.slice(-3, -1), ['-n', 'g@mini'])
  assert.equal(w.unquoted(command.at(-1) ?? ''), `cd '/home/g/remote-docker/o-r/run-7-lfls' && exec docker 'run' '--rm' '-v' '/home/g/remote-docker/o-r/run-7-lfls:/workspace' '-w' '/workspace' '--label' 'remote-docker.run=mac/7' '--label' 'remote-docker.dir=o-r/run-7-lfls' 'img:1' 'ceedling' 'test:all'`)
  assert.equal(manifest, manifestScript({ key: 'o-r', run: 'run-7-lfls' }), "the copy's manifest, after the sync")
  assert.equal(wrote, `${settleScript({ key: 'o-r', run: 'run-7-lfls' })}${changesScript({ key: 'o-r', run: 'run-7-lfls' })}`, 'the run, outputs included, made the next base, then its changes')
  const back = w.calls.find(c => c.argv[0] === 'rsync' && c.argv.includes('--from0'))
  assert.deepEqual([back?.argv.slice(-2), back?.options?.input], [['g@mini:remote-docker/o-r/run-7-lfls/', `${TOP}/`], 'build/out.txt\0x.hex\0'])
  assert.equal(clean, cleanScript({ key: 'o-r', run: 'run-7-lfls' }, ['mac/7', 'mac/99'], false), "a live shim's container and another machine's are left")
})

test('the files git ignores under the paths a run names are sent after the listed ones; a path absent stays here', async () => {
  const w = world({ hosts: 'g@mini\n', ignored: 'node_modules/\0.env\0build/x.o\0' })
  const args = ['run', '-v', `${TOP}:/w`, '--env-file', '.env', 'img:1']
  await main(args, w.deps)
  assert.deepEqual(w.said, ['docker: running on g@mini\n'])
  const asked = w.calls.find(c => c.argv[1] === '--literal-pathspecs')
  assert.deepEqual(asked?.argv.slice(2), ['ls-files', '-oi', '--exclude-standard', '--directory', '-z', '--', '.', '.env'])
  const syncs = w.calls.filter(c => c.argv[0] === 'rsync' && c.argv.includes('--filter=. -'))
  assert.deepEqual(syncs.map(c => c.options?.input), [
    '+ /a.c\n+ /src/\n+ /src/b.c\nP /node_modules/***\nP /.env\nP /build/\nP /build/x.o\n- *\n',
    '+ /node_modules/***\n+ /.env\n+ /build/\n+ /build/x.o\n- *\n',
  ])
  assert.deepEqual([syncs[1]?.argv.includes('-c'), syncs[1]?.argv.includes('--delete-excluded'), syncs[1]?.argv.includes('--delete')], [false, false, true], 'ignored files compared by size and date')
  for (const [run, path] of [
    [['run', '-v', `${TOP}/gone:/g`, 'img:1'], 'gone'],
    [['run', '--label-file', `${TOP}/labels`, 'img:1'], 'labels'],
  ] as const) {
    const absent = world({ hosts: 'g@mini\n' })
    await main([...run], absent.deps)
    assert.deepEqual([absent.said, absent.attached, absent.scripts()], [[`docker: running here: it reads ${path}, which is not there\n`], [['/usr/local/bin/docker', ...run]], []], path)
  }
  const inside = world({ hosts: 'g@mini\n', ignored: 'node_modules/\0' })
  await main(['run', '-v', `${TOP}/node_modules/pkg:/p`, 'img:1'], inside.deps)
  assert.deepEqual(inside.said, ['docker: running on g@mini\n'], 'a path inside a directory git ignores whole is there')
})

test('the two syncs, run for real: listed files by content, ignored ones kept from base then sent by size and date, a gone one removed', () => {
  const root = mkdtempSync(join(tmpdir(), 'sync-'))
  const [top, dest] = [join(root, 'top'), join(root, 'dest')]
  const put = (path: string, text: string, at = 1_700_000_000): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    utimesSync(path, at, at)
  }
  put(join(top, 'a.c'), 'new')
  put(join(dest, 'a.c'), 'old')
  put(join(top, 'tb', 'x.o'), 'here')
  put(join(dest, 'tb', 'x.o'), 'HERE')
  put(join(dest, 'tb', 'stale.o'), 'gone here')
  put(join(dest, 'gone.c'), 'gone here')
  const [listed, ignored] = syncsOf(top, `${dest}/`, ['a.c'], ['tb/'])
  const rsync = (step: { argv: string[]; input: string } | undefined): void => void execFileSync(step?.argv[0] ?? 'rsync', step?.argv.slice(1) ?? [], { input: step?.input })
  rsync(listed)
  assert.deepEqual([readFileSync(join(dest, 'a.c'), 'utf8'), existsSync(join(dest, 'gone.c')), readdirSync(join(dest, 'tb')).sort()], ['new', false, ['stale.o', 'x.o']], 'the ignored entries are kept by the first')
  rsync(ignored)
  assert.deepEqual([readFileSync(join(dest, 'tb', 'x.o'), 'utf8'), readdirSync(join(dest, 'tb'))], ['HERE', ['x.o']], 'same size and date: not sent again; gone here: gone there')
  put(join(top, 'tb', 'x.o'), 'here', 1_700_000_100)
  rsync(ignored)
  assert.equal(readFileSync(join(dest, 'tb', 'x.o'), 'utf8'), 'here', 'a new date: sent')
})

test("an image not here, or there under another id, runs it here", async () => {
  const none = world({ hosts: 'g@mini\n', replies: a => a[0] === '/usr/local/bin/docker' ? { status: 1, stdout: '' } : undefined })
  await main(RUN, none.deps)
  assert.deepEqual([none.said, none.scripts()], [['docker: running here: the image img:1 is not on this machine\n'], []])
  const other = world({ hosts: 'g@mini\n', replies: a => (a.at(-1) ?? '').includes('mkdir -p "$HOME/remote-docker') ? { status: 0, stdout: 'differs\n' } : undefined })
  await main(RUN, other.deps)
  assert.deepEqual([other.said, other.attached], [["docker: running here: the image img:1 on g@mini is not this machine's (another id): docker save img:1 | docker -H ssh://g@mini load\n"], [['/usr/local/bin/docker', ...RUN]]])
})

test('files the run wrote that cannot be listed or brought back: said, 70, the run dir kept there', async () => {
  for (const fails of ['delete $b', '--from0']) {
    const w = world({ hosts: 'g@mini\n', replies: a => a.some(x => x.includes(fails)) ? { status: 1, stdout: '' } : undefined })
    assert.equal(await main(RUN, w.deps), NOT_BACK, fails)
    assert.deepEqual(w.said.at(-1), 'docker: the files the run wrote could not all be brought back from g@mini: they are kept there, in ~/remote-docker/o-r/run-7-lfls\n')
    assert.equal(w.scripts().at(-1), cleanScript({ key: 'o-r', run: 'run-7-lfls' }, ['mac/7', 'mac/99'], true))
    assert.doesNotMatch(w.scripts().at(-1) ?? '', /rm -rf/)
  }
  const failed = world({ hosts: 'g@mini\n', attach: () => 2, replies: a => a.includes('--from0') ? { status: 23, stdout: '' } : undefined })
  assert.equal(await main(RUN, failed.deps), 2, "a command that failed keeps its own code")
})

test('a run in a subdirectory runs in the same subdirectory of the clone', async () => {
  const w = world({ hosts: 'g@mini\n', cwd: `${TOP}/sub` })
  await main(['run', 'img:1'], w.deps)
  assert.match(w.unquoted(w.attached[0]?.at(-1) ?? ''), /cd '\/home\/g\/remote-docker\/o-r\/run-7-lfls\/sub' && exec docker 'run' /)
})

test('an image absent there, or a step before the command that fails, runs it here; nothing is left there', async () => {
  const PREPARE = 'mkdir -p "$HOME/remote-docker'
  const absent = world({ hosts: 'g@mini\n', replies: a => (a.at(-1) ?? '').includes(PREPARE) ? { status: 0, stdout: 'absent\n' } : undefined })
  await main(RUN, absent.deps)
  assert.deepEqual([absent.attached, absent.said], [[['/usr/local/bin/docker', ...RUN]], ['docker: running here: the image img:1 is not on g@mini: docker save img:1 | docker -H ssh://g@mini load\n']])
  const unsynced = world({ hosts: 'g@mini\n', replies: a => a[0] === 'rsync' ? { status: 23, stdout: '' } : undefined })
  await main(RUN, unsynced.deps)
  assert.deepEqual(unsynced.said, ['docker: running here: the checkout could not be copied to g@mini\n'])
  assert.equal(unsynced.scripts().at(-1), cleanScript({ key: 'o-r', run: 'run-7-lfls' }, [], false))
  const locked = world({ hosts: 'g@mini\n', replies: a => (a.at(-1) ?? '').includes(PREPARE) ? { status: 75, stdout: '' } : undefined })
  await main(RUN, locked.deps)
  assert.deepEqual([locked.said, locked.scripts().length], [['docker: running here: g@mini could not be prepared\n'], 2])
  const unreached = world({ hosts: 'g@mini\n', replies: a => (a.at(-1) ?? '').includes(PREPARE) ? { status: 255, stdout: '' } : undefined })
  await main(RUN, unreached.deps)
  assert.deepEqual([unreached.said, unreached.scripts().length], [['docker: running here: g@mini could not be prepared\n'], 1])
})

test('a signal during the run removes its containers and its directory there, and exits 128 + its number', async () => {
  const w = world({ hosts: 'g@mini\n', signal: 'SIGTERM', attach: () => null })
  assert.equal(await main(RUN, w.deps), 143)
  assert.equal(w.scripts().at(-1), cleanScript({ key: 'o-r', run: 'run-7-lfls' }, ['mac/7', 'mac/99'], false))
  assert.ok(!w.calls.some(c => c.argv.includes('--from0')), 'nothing brought back from a stopped run')
})

test('ssh lost during the run: said, not run again, still cleaned', async () => {
  const w = world({ hosts: 'g@mini\n', attach: () => 255 })
  assert.equal(await main(RUN, w.deps), 255)
  assert.deepEqual(w.said, ['docker: running on g@mini\n', "docker: ssh to g@mini failed during the run (255): not run again, nothing applied here; the run's copy is kept there, in ~/remote-docker/o-r/run-7-lfls\n"])
  assert.equal(w.attached.length, 1)
  assert.equal(w.scripts().at(-1), cleanScript({ key: 'o-r', run: 'run-7-lfls' }, ['mac/7', 'mac/99'], true), 'its containers removed, its copy kept')
})

/*
 * The remote scripts, run for real by sh in a home of their own, docker stubbed: `image inspect` prints
 * STUB_ID, `ps -q` prints a container for a label holding STUB_LIVE, `ps -a` a run label, `rm` is logged.
 */
function remoteHome() {
  const home = mkdtempSync(join(tmpdir(), 'remote-home-'))
  const bin = join(home, '.bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'docker'), [
    '#!/bin/sh',
    'case "$1 $2" in',
    '  "image inspect") [ -n "$STUB_ID" ] || exit 1; echo "$STUB_ID" ;;',
    '  "ps -q" | "ps -aq") case "$*" in *"${STUB_LIVE:-none}"*) echo c1 ;; esac ;;',
    '  "ps -a") echo mac/99 ;;',
    '  "rm -f") echo "$*" >> "$HOME/.rm" ;;',
    '  "run "*) for a; do last=$a; done; exec sh -c "$last" ;;',
    'esac',
    '',
  ].join('\n'))
  chmodSync(join(bin, 'docker'), 0o755)
  const sh = (script: string, env: Record<string, string> = {}, timeout?: number) => spawnSync('sh', ['-c', script], {
    cwd: home, encoding: 'utf8', env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, STUB_ID: 'sha256:abc', ...env }, ...(timeout === undefined ? {} : { timeout }),
  })
  const at = (...parts: string[]): string => join(home, 'remote-docker', ...parts)
  const aged = (path: string, minutes: number): void => {
    const t = (Date.now() - minutes * 60_000) / 1000
    utimesSync(path, t, t)
  }
  return { home, sh, at, aged }
}
const PLACE = { key: 'o-r', run: 'run-7-a' }

test('prepare: the image checked by id, the clone of base made under the lock, its marker, the lock let go, the home and labels printed', () => {
  const r = remoteHome()
  const first = r.sh(prepareScript(PLACE, 'img:1', 'sha256:abc'))
  assert.deepEqual([first.status, first.stdout], [0, `${r.home}\nmac/99\n`])
  assert.deepEqual(readdirSync(r.at('o-r')).sort(), ['run-7-a', 'run-7-a.start'], 'an empty run dir with no base, no lock left')
  mkdirSync(r.at('o-r', 'base', 'src'), { recursive: true })
  writeFileSync(r.at('o-r', 'base', 'src', 'a.c'), 'x')
  assert.equal(r.sh(prepareScript({ key: 'o-r', run: 'run-8-b' }, 'img:1', 'sha256:abc')).status, 0)
  assert.equal(readFileSync(r.at('o-r', 'run-8-b', 'src', 'a.c'), 'utf8'), 'x', 'the clone holds base, not base inside it')
  assert.equal(existsSync(r.at('o-r', 'run-8-b', 'base')), false)
  for (const [id, said] of [['sha256:other', 'differs'], ['', 'absent']] as const) {
    const off = r.sh(prepareScript({ key: 'o-r', run: 'run-9-c' }, 'img:1', 'sha256:abc'), { STUB_ID: id })
    assert.deepEqual([off.status, off.stdout, existsSync(r.at('o-r', 'run-9-c'))], [0, `${said}\n`, false], said)
  }
})

test('prepare: a lock held waits, one over 5 minutes old is broken', () => {
  const r = remoteHome()
  mkdirSync(r.at('o-r', '.lock'), { recursive: true })
  const held = r.sh(prepareScript(PLACE, 'img:1', 'sha256:abc'), {}, 2500)
  assert.deepEqual([held.status, existsSync(r.at('o-r', 'run-7-a'))], [null, false], 'still waiting when killed')
  r.aged(r.at('o-r', '.lock'), 6)
  assert.equal(r.sh(prepareScript(PLACE, 'img:1', 'sha256:abc')).status, 0)
  assert.deepEqual([existsSync(r.at('o-r', 'run-7-a')), existsSync(r.at('o-r', '.lock'))], [true, false])
})

test("the sweep removes a dead run over 2 h old and a base unused a week, keeps a live or recent run and a locked base, and never leaves ~/remote-docker", () => {
  const r = remoteHome()
  for (const run of ['run-1-old', 'run-2-live', 'run-3-new']) {
    mkdirSync(r.at('o-r', run), { recursive: true })
    writeFileSync(r.at('o-r', `${run}.start`), '')
    if (run !== 'run-3-new') r.aged(r.at('o-r', `${run}.start`), 180)
  }
  for (const key of ['idle', 'busy']) {
    mkdirSync(r.at(key, 'base'), { recursive: true })
    r.aged(r.at(key, 'base'), 8 * 24 * 60)
  }
  mkdirSync(r.at('busy', '.lock'))
  mkdirSync(join(r.home, 'run-0-mine'))
  writeFileSync(join(r.home, 'run-0-mine.start'), '')
  r.aged(join(r.home, 'run-0-mine.start'), 180)
  mkdirSync(join(r.home, 'base'))
  r.aged(join(r.home, 'base'), 8 * 24 * 60)
  assert.equal(r.sh(prepareScript(PLACE, 'img:1', 'sha256:abc'), { STUB_LIVE: 'remote-docker.dir=o-r/run-2-live' }).status, 0)
  assert.deepEqual(readdirSync(r.at('o-r')).sort(), ['run-2-live', 'run-2-live.start', 'run-3-new', 'run-3-new.start', 'run-7-a', 'run-7-a.start'])
  assert.deepEqual([existsSync(r.at('idle', 'base')), existsSync(r.at('busy', 'base'))], [false, true])
  assert.deepEqual([existsSync(join(r.home, 'run-0-mine')), existsSync(join(r.home, 'base'))], [true, true], "the home's own files are left")
  rmSync(r.at(), { recursive: true })
  writeFileSync(r.at(), 'a file where the directory should be')
  assert.notEqual(r.sh(prepareScript(PLACE, 'img:1', 'sha256:abc')).status, 0, 'no directory to enter: the script stops')
  assert.deepEqual([existsSync(join(r.home, 'run-0-mine')), existsSync(join(r.home, 'base'))], [true, true])
})

test("settle makes the run's copy the next base under the lock; clean removes the run's containers, then its directory unless kept", () => {
  const r = remoteHome()
  mkdirSync(r.at('o-r', 'base'), { recursive: true })
  writeFileSync(r.at('o-r', 'base', 'gone.c'), '')
  mkdirSync(r.at('o-r', 'run-7-a'))
  writeFileSync(r.at('o-r', 'run-7-a', 'a.c'), 'new')
  writeFileSync(r.at('o-r', 'run-7-a.start'), '')
  utimesSync(r.at('o-r', 'run-7-a', 'a.c'), 1_700_000_000, 1_700_000_000)
  assert.equal(r.sh(`${settleScript(PLACE)}echo went on`).stdout, 'went on\n')
  assert.equal(lstatSync(r.at('o-r', 'base', 'a.c')).mtimeMs, 1_700_000_000_000, 'dates kept: the next run compares by them')
  assert.deepEqual([readdirSync(r.at('o-r', 'base')), readdirSync(r.at('o-r')).sort()], [['a.c'], ['base', 'run-7-a', 'run-7-a.start']])
  assert.equal(r.sh(cleanScript(PLACE, ['mac/7'], true), { STUB_LIVE: 'mac/7' }).status, 0)
  assert.deepEqual([readFileSync(join(r.home, '.rm'), 'utf8'), existsSync(r.at('o-r', 'run-7-a'))], ['rm -f c1\n', true])
  assert.equal(r.sh(cleanScript(PLACE, ['mac/7'], false)).status, 0)
  assert.deepEqual(readdirSync(r.at('o-r')), ['base'])
})

/*
 * A whole remote run, for real: the checkout a git repository of its own, the host a home of its own
 * (remoteHome), each ssh run there by sh and each rsync between the two directories; the docker stub
 * runs the container's command in the run's copy. The checkout: `tracked.c`, `keep.c` and `Makefile`
 * tracked, `untracked.txt` not, `dist/` ignored, all dated in 2023, then `extra`. `signal` interrupts the
 * run once its command is done; `cut` ends it as a dropped ssh does (255).
 */
async function wholeRun(command: string, over: { signal?: boolean; cut?: boolean; extra?: Record<string, string> } = {}) {
  const r = remoteHome()
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'checkout-')))
  const state = mkdtempSync(join(tmpdir(), 'state-'))
  writeFileSync(join(state, HOSTS_FILE), 'g@mini\n')
  const files: Record<string, string> = { '.gitignore': 'dist/\n', 'tracked.c': 'tracked\n', 'keep.c': 'kept\n', 'Makefile': 'all:\n', 'untracked.txt': 'u\n', 'dist/old.o': 'o\n', 'dist/sub/deep.o': 'd\n', ...over.extra }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(top, path)), { recursive: true })
    writeFileSync(join(top, path), text)
    utimesSync(join(top, path), 1_700_000_000, 1_700_000_000)
  }
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: top, encoding: 'utf8' })
  git('init', '-q')
  git('add', '.gitignore', 'tracked.c', 'keep.c', 'Makefile')
  git('commit', '-qm', 'init')
  const env = { HOME: r.home, PATH: `${join(r.home, '.bin')}:/usr/bin:/bin`, STUB_ID: 'sha256:abc', TOP: top }
  const real = processDeps()
  const said: string[] = []
  let handler: ((s: NodeJS.Signals) => void) | undefined
  const deps: Deps = {
    ...real,
    env: { ORCHESTRATOR_STATE_DIR: state, ORCHESTRATOR_REAL_DOCKER: '/usr/local/bin/docker' },
    cwd: top, pid: 7, machine: 'mac', now: () => 1_000_000,
    run: async (argv, options) => {
      if (argv[0] === 'sysctl') return { status: 0, stdout: figures(1, 10.4, 5.1, 14, 24), stderr: '' }
      if (argv.includes('sysctl')) return { status: 0, stdout: figures(1, 0.7, 1.9), stderr: '' }
      if (argv[0] === '/usr/local/bin/docker') return { status: 0, stdout: 'sha256:abc\n', stderr: '' }
      if (argv[0] === 'ssh') return run(['sh', '-c', argv.at(-1) ?? ''], { ...options, cwd: r.home, env })
      if (argv[0] !== 'rsync') return run(argv, options)
      const local = argv.filter((a, k) => a !== '-e' && argv[k - 1] !== '-e').map(a => a.replace(/^g@mini:/, `${r.home}/`))
      return run(['rsync', ...local.slice(1)], options)
    },
    attach: async argv => {
      const ran = await run(['sh', '-c', argv.at(-1) ?? ''], { cwd: r.home, env })
      if (over.cut === true) return 255
      if (over.signal !== true) return ran.status
      handler?.('SIGINT')
      return null
    },
    alive: () => false,
    onSignal: h => {
      handler = h
      return () => { handler = undefined }
    },
    io: { out: () => {}, err: text => void said.push(text) },
  }
  const status = await main(['run', '--rm', '-v', `${top}:/w`, '-w', '/w', 'img:1', 'sh', '-c', command], deps)
  // A directory the command made unreadable is opened again, so that the run's temporary area can be removed.
  execFileSync('chmod', ['-R', 'u+rwx', r.home])
  const at = (path: string): string | null => existsSync(join(top, path)) ? readFileSync(join(top, path), 'utf8') : null
  return { status, said, at, top, there: r.at(basename(top)) }
}

test('a remote run that removes a tracked, an untracked and an ignored file, renames one and copies one with its date: the same here', async () => {
  const w = await wholeRun('rm tracked.c untracked.txt && rm -rf dist && mv keep.c renamed.c && cp -p Makefile Makefile.copy && mkdir -p made/empty && echo w > written.txt')
  assert.deepEqual([w.status, w.said], [0, ['docker: running on g@mini\n']])
  assert.deepEqual(['tracked.c', 'untracked.txt', 'dist/old.o', 'keep.c'].map(w.at), [null, null, null, null], 'removed here, as a run here would')
  assert.equal(existsSync(join(w.top, 'dist')), false, 'the directory the run removed is gone here')
  assert.deepEqual(['renamed.c', 'Makefile.copy', 'written.txt'].map(w.at), ['kept\n', 'all:\n', 'w\n'], 'a rename and a copy with its old date come back')
  assert.equal(lstatSync(join(w.top, 'Makefile.copy')).mtimeMs, 1_700_000_000_000, 'with their date')
  assert.equal(lstatSync(join(w.top, 'made', 'empty')).isDirectory(), true, 'a directory the run made comes back')
})

test('a remote run over files changed here during it: here\'s kept, named on stderr; the rest applied', async () => {
  const w = await wholeRun('echo there >> tracked.c && rm keep.c && echo there > new.txt && rm untracked.txt && echo here > "$TOP/tracked.c" && echo here > "$TOP/keep.c" && echo here > "$TOP/new.txt"')
  assert.equal(w.status, 0)
  assert.deepEqual(['tracked.c', 'keep.c', 'new.txt', 'untracked.txt'].map(w.at), ['here\n', 'here\n', 'here\n', null])
  assert.equal(w.said.length, 2, w.said.join(''))
  assert.match(w.said[1] ?? '', /^docker: changed here during the run, kept here: /)
  assert.deepEqual((w.said[1] ?? '').replace(/^.*kept here: /, '').trim().split(', ').sort(), ['keep.c', 'new.txt', 'tracked.c'])
})

test('an interrupted remote run changes nothing here, and leaves nothing there', async () => {
  const w = await wholeRun('rm tracked.c && rm -rf dist && echo w > written.txt', { signal: true })
  assert.equal(w.status, 130)
  assert.deepEqual(['tracked.c', 'dist/old.o', 'written.txt'].map(w.at), ['tracked\n', 'o\n', null])
  assert.deepEqual(readdirSync(w.there), [], 'no copy, no marker')
})

test('a remote run whose ssh dropped (255) changes nothing here, its copy kept there', async () => {
  const w = await wholeRun('rm tracked.c && rm -rf dist && echo w > written.txt', { cut: true })
  assert.equal(w.status, 255)
  assert.deepEqual(['tracked.c', 'dist/old.o', 'written.txt'].map(w.at), ['tracked\n', 'o\n', null])
  assert.match(w.said.at(-1) ?? '', /^docker: ssh to g@mini failed during the run \(255\): not run again, nothing applied here; the run's copy is kept there, in ~\/remote-docker\/.*\/run-7-lfls\n$/)
  assert.equal(readFileSync(join(w.there, 'run-7-lfls', 'written.txt'), 'utf8'), 'w\n', 'the half-done copy is there')
  assert.equal(existsSync(join(w.there, 'base')), false, 'and is no base')
})

test('a remote run whose copy cannot be walked after the command: nothing applied here, 70, its copy kept there', async () => {
  const w = await wholeRun('rm tracked.c && mkdir locked && echo x > locked/f && chmod 000 locked')
  assert.equal(w.status, NOT_BACK)
  assert.deepEqual([w.at('tracked.c'), w.at('locked/f')], ['tracked\n', null], 'no removal from a manifest cut short')
  assert.match(w.said.at(-1) ?? '', /^docker: the files the run wrote could not all be brought back from g@mini: they are kept there/)
  assert.equal(existsSync(join(w.there, 'run-7-lfls')), true)
})

test('a remote run that leaves a directory listable but not searchable: nothing applied here, 70, its copy kept there', async () => {
  const w = await wholeRun('rm tracked.c && mkdir ro && echo x > ro/f && chmod 444 ro')
  assert.equal(w.status, NOT_BACK)
  assert.deepEqual([w.at('tracked.c'), w.at('ro/f')], ['tracked\n', null], 'no removal from a manifest whose entries could not be read')
  assert.match(w.said.at(-1) ?? '', /^docker: the files the run wrote could not all be brought back from g@mini: they are kept there/)
  assert.equal(existsSync(join(w.there, 'run-7-lfls')), true)
})

test('a remote run that makes a directory a file and a file a directory: the same here, nothing said kept', async () => {
  const w = await wholeRun('rm -rf dist && echo x > dist && rm keep.c && mkdir keep.c && echo y > keep.c/inner')
  assert.deepEqual([w.status, w.said], [0, ['docker: running on g@mini\n']])
  assert.deepEqual([w.at('dist'), w.at('keep.c/inner')], ['x\n', 'y\n'])
})

test('a remote run over names holding a newline: each one path, a removed one removed, a made one back, a file named like its first line untouched', async () => {
  const w = await wholeRun(`rm "$(printf 'dist/n\\nl.o')" && printf q > "$(printf 'q\\n- f 1700000000 7 q')"`, { extra: { 'dist/n\nl.o': 'nl\n', q: 'here-q\n' } })
  assert.deepEqual([w.status, w.said], [0, ['docker: running on g@mini\n']])
  assert.deepEqual(['dist/n\nl.o', 'q\n- f 1700000000 7 q', 'q', 'dist/old.o'].map(w.at), [null, 'q', 'here-q\n', 'o\n'])
})

const SHIM = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'shell', 'docker-shim')
/** A directory holding a stub of the real docker that names the docker the script was given, and exits STUB_EXIT. */
function realDocker(): string {
  const bin = mkdtempSync(join(tmpdir(), 'docker-real-'))
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\necho "real $* via=${ORCHESTRATOR_REAL_DOCKER:-none}"\nexit ${STUB_EXIT:-0}\n')
  chmodSync(join(bin, 'docker'), 0o755)
  return bin
}
const shimEnv = (path: string, more: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const { ORCHESTRATOR_REAL_DOCKER: _, ...env } = process.env
  return { ...env, PATH: path, ORCHESTRATOR_CONTAINERS: 'local', ...more }
}

test('the shim hands run alone to the script and any other subcommand, build too, straight to the next docker on PATH, its code kept', () => {
  const real = realDocker()
  const env = shimEnv(`${SHIM}:${real}:${process.env['PATH'] ?? ''}`)
  const shim = (args: string[], more: Record<string, string> = {}) => spawnSync(join(SHIM, 'docker'), args, { env: { ...env, ...more }, encoding: 'utf8' })
  assert.equal(shim(['ps', '-a']).stdout, 'real ps -a via=none\n')
  assert.equal(shim(['build', '-t', 'x', '.']).stdout, 'real build -t x . via=none\n')
  assert.equal(shim(['run', '--rm', 'img']).stdout, `real run --rm img via=${join(real, 'docker')}\n`, 'the run went through the script')
  assert.deepEqual([shim(['run', 'img'], { STUB_EXIT: '3' }).status, shim(['ps'], { STUB_EXIT: '4' }).status], [3, 4])
})

test('the shim with no docker after it exits 127; with no node able to run the script, a run goes to the real docker, said', () => {
  const tools = mkdtempSync(join(tmpdir(), 'docker-tools-'))
  symlinkSync(execFileSync('sh', ['-c', 'command -v dirname'], { encoding: 'utf8' }).trim(), join(tools, 'dirname'))
  const none = spawnSync(join(SHIM, 'docker'), ['ps'], { env: shimEnv(`${SHIM}:${tools}`), encoding: 'utf8' })
  assert.deepEqual([none.status, none.stderr], [127, `docker: no docker on PATH after ${SHIM}\n`])
  writeFileSync(join(tools, 'node'), '#!/bin/sh\necho 20.0.0\n')
  chmodSync(join(tools, 'node'), 0o755)
  const real = realDocker()
  const old = spawnSync(join(SHIM, 'docker'), ['run', 'img'], { env: shimEnv(`${SHIM}:${real}:${tools}`, { NODE_TS_FALLBACKS: '', STUB_EXIT: '5' }), encoding: 'utf8' })
  assert.deepEqual([old.status, old.stdout], [5, 'real run img via=none\n'])
  assert.match(old.stderr, /docker: no node able to run TypeScript: found 20\.0\.0 .*\ndocker: running here: no node runs remote-docker\.ts\n$/)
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
