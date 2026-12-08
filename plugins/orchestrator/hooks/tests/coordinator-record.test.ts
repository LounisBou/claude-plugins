// hooks/tests/coordinator-record.test.ts
// The coordinator's record after a resume: the session that resumes re-registers the record it already holds, when that
// record names it by name and another pid or tty (coordinator-record.ts). A record of another name, or one that already
// names this process, is left alone.
import { expect, test } from 'claude-code/testing'
import { hostOf } from '../../core/capture.ts'
import { refreshRecord } from '../coordinator-record.ts'
import { disk } from './fakes.ts'

const HOME = '/tmp/coord-record-home'
const STATE = `${HOME}/.claude/claude-orchestrator`
const NAME = 'Coord: probe710 [710]'

function over(record: string | null) {
  const files = new Map<string, string>(record === null ? [] : [[`${STATE}/coordinator.json`, record]])
  const d = disk(files)
  const runs: (readonly string[])[] = []
  const $ = hostOf({
    plugin: { root: '/plugins/orch-root' },
    env: { get: async (name: string) => ({ HOME } as Record<string, string | undefined>)[name] },
    fs: d.fs,
    process: {
      run: async (argv: readonly string[]) => {
        runs.push(argv)
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
    clock: d.clock,
  })
  return { $, runs }
}

const recordOf = (name: string, tty: string, pid: number): string =>
  `${JSON.stringify({ name, tty, started: '2026-12-02T23:27:30Z', pid }, null, 2)}\n`

test('a resumed coordinator re-registers its record on its own tty and pid, the record naming it by name with the old ones', async () => {
  const { $, runs } = over(recordOf(NAME, '/dev/ttys020', 98162))
  expect(await refreshRecord($, { name: NAME, tty: '/dev/ttys021', pid: '9454' })).toBe('registered')
  expect(runs).toEqual([['bash', '/plugins/orch-root/skills/coordinator/scripts/coordinator.sh', 'register', '--name', NAME, '--tty', '/dev/ttys021']])
})

test('a record registered with the host\'s reference is the resumed session\'s, whose own name has none: the dead reference leaves it', async () => {
  const { $, runs } = over(recordOf('Coord: general [46346a]', '/dev/ttys001', 5818))
  expect(await refreshRecord($, { name: 'Coord: general', tty: '/dev/ttys002', pid: '99431' })).toBe('registered')
  expect(runs).toEqual([['bash', '/plugins/orch-root/skills/coordinator/scripts/coordinator.sh', 'register', '--name', 'Coord: general', '--tty', '/dev/ttys002']])
})

test('a record that already names this session\'s pid and tty is left alone', async () => {
  const { $, runs } = over(recordOf(NAME, '/dev/ttys021', 9454))
  expect(await refreshRecord($, { name: NAME, tty: '/dev/ttys021', pid: '9454' })).toBe('current')
  expect(runs).toEqual([])
})

test('a record naming another coordinator is not this session\'s: nothing is written', async () => {
  const { $, runs } = over(recordOf('Coord: other [abc]', '/dev/ttys020', 98162))
  expect(await refreshRecord($, { name: NAME, tty: '/dev/ttys021', pid: '9454' })).toBe('not-recorded')
  expect(runs).toEqual([])
})

test('no record at all: nothing is written', async () => {
  const { $, runs } = over(null)
  expect(await refreshRecord($, { name: NAME, tty: '/dev/ttys021', pid: '9454' })).toBe('not-recorded')
  expect(runs).toEqual([])
})
