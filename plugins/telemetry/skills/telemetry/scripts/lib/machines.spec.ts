// The other machines' day files, read against a real logs repository made in a scratch directory
// and the clones the export itself leaves on two machines.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportStore, type Git } from './export.ts'
import { otherMachines } from './machines.ts'
import { append, eventsDir } from './store.ts'

const S = '60ed5626-9879-4041-892a-5db0ff0bad69'
const event = (ts: string): string => JSON.stringify({ v: 1, ts, event: 'turn_end', session: S })
const ENV = { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }

const git: Git = (args, cwd) => {
  const r = spawnSync('git', [...args], { cwd, encoding: 'utf8', env: { ...process.env, ...ENV, HOME: cwd ?? tmpdir() } })
  return { status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr }
}

/** Two machines, `here` and `there`, each with its state directory, exporting to one repository. */
function scratch(work: (state: (machine: string) => string, push: (machine: string, ...stamps: string[]) => void, remote: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'telemetry-machines-'))
  try {
    const remote = join(root, 'logs.git')
    assert.equal(git(['init', '--quiet', '--bare', remote], root).status, 0)
    const state = (machine: string): string => join(root, machine)
    work(state, (machine, ...stamps) => {
      for (const ts of stamps) append(eventsDir(state(machine)), event(ts), new Map())
      assert.equal(exportStore({ stateDir: state(machine), secrets: new Map(), repo: remote, machine, git }).code, 0)
    }, remote)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('the other machines are read from the logs repository as it is now, this machine left out', () => {
  scratch((state, push) => {
    push('here', '2026-11-12T10:00:00Z')
    push('there', '2026-11-12T11:00:00Z', '2026-11-13T09:00:00Z')
    // What `there` pushed after this machine's last export is read too: the clone is fetched first.
    const others = otherMachines(state('here'), 'here', git)
    assert.equal(others.note, undefined)
    assert.deepEqual(others.machines.map(m => [m.machine, m.days]), [['there', ['2026-11-12.jsonl', '2026-11-13.jsonl']]])
    assert.equal(others.machines[0]?.read('2026-11-13.jsonl'), `${event('2026-11-13T09:00:00Z')}\n`)
    assert.equal(others.machines[0]?.read('2026-11-14.jsonl'), undefined)
  })
})

test('a machine that never exported has no clone to read: no other machine, and the reason', () => {
  scratch((state, push) => {
    push('there', '2026-11-12T11:00:00Z')
    assert.deepEqual(otherMachines(state('here'), 'here', git), { machines: [], note: 'this machine has no clone of the logs repository (its first export makes it)' })
  })
})

test('a repository that cannot be fetched leaves the other machines as the last export here saw them, and says so', () => {
  scratch((state, push, remote) => {
    push('there', '2026-11-12T11:00:00Z')
    push('here', '2026-11-12T10:00:00Z')
    rmSync(remote, { recursive: true, force: true })
    const others = otherMachines(state('here'), 'here', git)
    assert.match(others.note ?? '', /^the logs repository could not be fetched \(git exit \d+\): the other machines are read as this machine's last export left them$/)
    assert.deepEqual(others.machines.map(m => [m.machine, m.days]), [['there', ['2026-11-12.jsonl']]])
    assert.ok(!(others.note ?? '').includes(remote))
  })
})
