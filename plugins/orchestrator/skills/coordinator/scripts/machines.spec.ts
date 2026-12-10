import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { STALE_MS } from '../../../core/store-io.ts'
import { listArgv, listedHomes } from '../../../hooks/remote-view.ts'
import { fixture, NOW, type Fixture } from './fixture.ts'
import { main } from './machines.ts'
import type { RunResult } from './context.ts'

const DEST = 'me@192.0.2.10'
const ok = (stdout = ''): RunResult => ({ status: 0, stdout, stderr: '' })

// The commands machine-add runs, played on the fixture's disk: the probe answers `answer` (a host
// name, or a refusal), the lock is an exclusive create, the rename and the removal are real.
// `meanwhile` is another writer's change to the file while the probe runs.
function machineFixture(answer: RunResult, meanwhile?: (file: string) => void): Fixture & { file: string; locks: string[] } {
  const locks: string[] = []
  let file = ''
  const f = fixture({
    run: (command, args) => {
      if (command === '/usr/bin/ssh') {
        meanwhile?.(file)
        return answer
      }
      if (command === 'sh') {
        const lock = String(args.at(-1))
        if (existsSync(lock)) return { status: 1, stdout: '', stderr: 'exists' }
        mkdirSync(dirname(lock), { recursive: true })
        writeFileSync(lock, '1\n')
        locks.push(lock)
        return ok()
      }
      if (command === 'mv') {
        renameSync(String(args.at(-2)), String(args.at(-1)))
        return ok()
      }
      if (command === 'rm') {
        for (const path of args.filter(arg => !arg.startsWith('-'))) rmSync(path, { force: true })
        return ok()
      }
      return { status: 1, stdout: '', stderr: '' }
    },
  })
  file = join(f.state, 'remote-machines.json')
  return { ...f, file, locks }
}

const machines = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))

describe('machine-add', () => {
  it('writes the destination once ssh to it answers with the machine\'s host name, under the file\'s lock, beside the others', () => {
    const f = machineFixture(ok('mini-tech2.home\n'), file => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ version: 1, machines: { iznoserver: 'izno' } }))
    })
    assert.equal(main(f.ctx, ['mini-tech2', DEST]), 0)
    assert.deepEqual(f.out, [`added mini-tech2 ${DEST}`])
    assert.deepEqual(machines(f.file), { version: 1, machines: { iznoserver: 'izno', 'mini-tech2': DEST } })
    assert.deepEqual(f.locks, [`${f.file}.lock`])
    assert.equal(existsSync(`${f.file}.lock`), false)
    // The probe asks for no password and runs `hostname -s` alone.
    const probe = f.runs.find(run => run[0] === '/usr/bin/ssh')!
    assert.deepEqual(probe.slice(1, 5), ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'])
    assert.deepEqual(probe.slice(-2), [DEST, 'hostname -s'])
  })

  it('replaces the destination a machine had', () => {
    const f = machineFixture(ok('mini-tech2\n'))
    mkdirSync(f.state, { recursive: true })
    writeFileSync(f.file, JSON.stringify({ version: 1, machines: { 'mini-tech2': 'me@198.51.100.9' } }))
    assert.equal(main(f.ctx, ['mini-tech2', DEST]), 0)
    assert.deepEqual(machines(f.file), { version: 1, machines: { 'mini-tech2': DEST } })
  })

  it('writes nothing for a host that answers as another machine, one that refuses, a refused file or a destination not of its shape', () => {
    const other = machineFixture(ok('other-mac\n'))
    assert.equal(main(other.ctx, ['mini-tech2', DEST]), 1)
    assert.match(other.err.join('\n'), /answers as other-mac, not mini-tech2: nothing written/)
    assert.equal(existsSync(other.file), false)
    const refused = machineFixture({ status: 255, stdout: '', stderr: 'Host key verification failed.\n' })
    assert.equal(main(refused.ctx, ['mini-tech2', DEST]), 1)
    assert.match(refused.err.join('\n'), /did not answer \(exit 255: Host key verification failed\.\)/)
    assert.equal(existsSync(refused.file), false)
    const broken = machineFixture(ok('mini-tech2\n'))
    mkdirSync(broken.state, { recursive: true })
    writeFileSync(broken.file, '{')
    assert.equal(main(broken.ctx, ['mini-tech2', DEST]), 1)
    assert.equal(readFileSync(broken.file, 'utf8'), '{')
    const shape = machineFixture(ok('mini-tech2\n'))
    for (const args of [['mini-tech2', '-oProxyCommand=x'], ['a/b', DEST], ['mini-tech2'], ['mini-tech2', DEST, 'extra']]) assert.equal(main(shape.ctx, args), 1)
    assert.equal(shape.runs.length, 0)
  })

  it('respects a lock another writer holds: refused, nothing written, its lock left', () => {
    const f = machineFixture(ok('mini-tech2\n'))
    mkdirSync(f.state, { recursive: true })
    writeFileSync(`${f.file}.lock`, '1\n')
    assert.equal(main(f.ctx, ['mini-tech2', DEST]), 1)
    assert.match(f.err.join('\n'), /stayed locked by another process/)
    assert.equal(existsSync(f.file), false)
    assert.equal(existsSync(`${f.file}.lock`), true)
  })

  it('takes over a lock older than the store\'s bound, its holder killed, and writes', () => {
    const f = machineFixture(ok('mini-tech2\n'))
    mkdirSync(f.state, { recursive: true })
    writeFileSync(`${f.file}.lock`, '1\n')
    const old = new Date(NOW.getTime() - STALE_MS - 1000)
    utimesSync(`${f.file}.lock`, old, old)
    assert.equal(main(f.ctx, ['mini-tech2', DEST]), 0)
    assert.deepEqual(machines(f.file), { version: 1, machines: { 'mini-tech2': DEST } })
    assert.equal(existsSync(`${f.file}.lock`), false)
  })
})

describe('view-reopen', () => {
  const SOCKET = 'orch-0a0b0c0d'
  const closedFile = (f: Fixture) => join(f.state, 'remote-views-closed.json')
  const closed = (f: Fixture, map: Record<string, string>) => {
    mkdirSync(f.state, { recursive: true })
    writeFileSync(closedFile(f), JSON.stringify({ version: 1, closed: map }))
  }

  it('forgets the close of that view alone, under the file\'s lock, whatever case its machine is named in', () => {
    const f = machineFixture(ok())
    closed(f, { [`iznoserver|${SOCKET}`]: '1000', 'mini-tech2|orch-1b2c3d4e': '2000' })
    assert.equal(main(f.ctx, ['--reopen', 'IznoServer', SOCKET]), 0)
    assert.match(f.out.join('\n'), new RegExp(`^reopened iznoserver ${SOCKET}: `))
    assert.deepEqual(JSON.parse(readFileSync(closedFile(f), 'utf8')), { version: 1, closed: { 'mini-tech2|orch-1b2c3d4e': '2000' } })
    assert.deepEqual(f.locks, [`${closedFile(f)}.lock`])
    assert.equal(existsSync(`${closedFile(f)}.lock`), false)
  })

  it('refuses a view not kept closed, naming those that are, and what is no machine or no home server', () => {
    const f = machineFixture(ok())
    closed(f, { 'mini-tech2|orch-1b2c3d4e': '2000' })
    assert.equal(main(f.ctx, ['--reopen', 'iznoserver', SOCKET]), 1)
    assert.match(f.err.join('\n'), /^view-reopen: no closed view of orch-0a0b0c0d on iznoserver; closed: mini-tech2\|orch-1b2c3d4e$/)
    const none = machineFixture(ok())
    assert.equal(main(none.ctx, ['--reopen', 'iznoserver', SOCKET]), 1)
    assert.match(none.err.join('\n'), /closed: none$/)
    assert.equal(existsSync(closedFile(none)), false)
    for (const args of [['iznoserver'], ['a/b', SOCKET], ['iznoserver', 'other'], ['iznoserver', SOCKET, 'extra']]) assert.equal(main(none.ctx, ['--reopen', ...args]), 1)
    assert.match(none.err.at(-1)!, /usage: view-reopen.sh <machine> <socket>/)
  })
})

// The listing of a machine's home servers as the remote runs it: ssh hands its last word to the
// user's shell, which hands the line to a login zsh. A stand-in tmux answers has-session for the
// one server that holds `home`. The line is POSIX sh: it runs through bash standing in for zsh, so
// on every machine, and through the real zsh where there is one.
describe('the home servers listing', () => {
  it('names the orch servers that hold a home session, and no other', () => {
    const root = mkdtempSync(join(tmpdir(), 'list-homes-'))
    const bin = join(root, 'bin')
    const asBash = join(root, 'as-bash')
    mkdirSync(bin)
    mkdirSync(asBash)
    writeFileSync(join(bin, 'tmux'), '#!/bin/sh\n[ "$1 $2 $3 $4 $5" = "-L orch-0a0b0c0d has-session -t home" ]\n')
    writeFileSync(join(asBash, 'zsh'), '#!/bin/sh\nexec bash "$@"\n')
    chmodSync(join(bin, 'tmux'), 0o755)
    chmodSync(join(asBash, 'zsh'), 0o755)
    // Each login shell's own profile, read after the system's, puts the stand-in tmux first.
    writeFileSync(join(root, '.zprofile'), `path=(${bin} $path)\n`)
    writeFileSync(join(root, '.bash_profile'), `PATH=${bin}:$PATH\n`)
    const uid = spawnSync('id', ['-u'], { encoding: 'utf8' }).stdout.trim()
    const sockets = join(root, 'sockets', `tmux-${uid}`)
    mkdirSync(sockets, { recursive: true })
    for (const name of ['orch-0a0b0c0d', 'orch-1b2c3d4e', 'other']) writeFileSync(join(sockets, name), '')
    const zsh = spawnSync('sh', ['-c', 'command -v zsh'], { encoding: 'utf8' }).status === 0
    const paths = [`${asBash}:${bin}:/usr/bin:/bin`, ...(zsh ? [`${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`] : [])]
    const line = listArgv('izno').at(-1)!
    for (const PATH of paths) {
      for (const shell of ['sh', 'bash']) {
        const ran = spawnSync(shell, ['-c', line], { encoding: 'utf8', env: { PATH, HOME: root, TMUX_TMPDIR: join(root, 'sockets') } })
        assert.equal(ran.status, 0, ran.stderr)
        assert.deepEqual(listedHomes(ran.stdout), ['orch-0a0b0c0d'])
      }
    }
    // No server at all: nothing listed, and the line still ends well.
    rmSync(join(root, 'sockets'), { recursive: true, force: true })
    const none = spawnSync('sh', ['-c', line], { encoding: 'utf8', env: { PATH: paths[0]!, HOME: root, TMUX_TMPDIR: join(root, 'sockets') } })
    assert.deepEqual([none.status, none.stdout], [0, ''])
    rmSync(root, { recursive: true, force: true })
  })
})
