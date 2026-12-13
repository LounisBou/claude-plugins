import '../packages/core/src/test-tmp.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SETUP = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'core', 'src', 'test-tmp.ts')

// A test file that makes a directory under the temporary area, as most of the suite's do, and does
// not remove it; the run it is part of says where it made it.
const LEAKY = [
  "import { mkdtempSync } from 'node:fs'",
  "import { tmpdir } from 'node:os'",
  "import { join } from 'node:path'",
  "import { test } from 'node:test'",
  "test('leaves a directory', () => { console.log('MADE ' + mkdtempSync(join(tmpdir(), 'leaky-'))) })",
].join('\n')

// The environment of a run of its own: the outer run's markers make a nested one report to it instead of printing,
// and take its directory for its own.
const ownRun = (): NodeJS.ProcessEnv => {
  const { NODE_TEST_CONTEXT: _context, PLUGINS_TEST_TMP: _run, ...env } = process.env
  return env
}

it('leaves nothing when a test file is run on its own, without --import', () => {
  const area = mkdtempSync(join(tmpdir(), 'area-'))
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'core', 'src', 'journal.test.ts')
  const ran = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', file], {
    env: { ...ownRun(), TMPDIR: area },
    encoding: 'utf8',
  })
  assert.equal(ran.status, 0, ran.stdout + ran.stderr)
  // node's own compile cache is not the file's.
  assert.deepEqual(readdirSync(area).filter(name => name !== 'node-compile-cache'), [])
})

it('removes what the test files leave in the temporary area when the run ends', () => {
  const area = mkdtempSync(join(tmpdir(), 'area-'))
  const file = join(area, 'leaky.test.ts')
  writeFileSync(file, LEAKY)
  const ran = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', `--import=${SETUP}`, file], {
    env: { ...ownRun(), TMPDIR: area },
    encoding: 'utf8',
  })
  const made = /MADE (\S+)/.exec(ran.stdout)?.[1] ?? ''
  assert.equal(ran.status, 0, ran.stdout + ran.stderr)
  assert.ok(made.startsWith(area), `the test file worked under the run's own directory, not ${made}`)
  assert.ok(!existsSync(made), 'the directory the test file left is gone')
  assert.deepEqual(readdirSync(area).filter(name => name !== 'leaky.test.ts'), [], 'nothing else is left in the area')
})
