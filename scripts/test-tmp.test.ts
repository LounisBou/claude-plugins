import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SETUP = join(dirname(fileURLToPath(import.meta.url)), 'lib', 'test-tmp.ts')

// A test file that makes a directory under the temporary area, as most of the suite's do, and does
// not remove it; the run it is part of says where it made it.
const LEAKY = [
  "import { mkdtempSync } from 'node:fs'",
  "import { tmpdir } from 'node:os'",
  "import { join } from 'node:path'",
  "import { test } from 'node:test'",
  "test('leaves a directory', () => { console.log('MADE ' + mkdtempSync(join(tmpdir(), 'leaky-'))) })",
].join('\n')

it('removes what the test files leave in the temporary area when the run ends', () => {
  const area = mkdtempSync(join(tmpdir(), 'area-'))
  const file = join(area, 'leaky.test.ts')
  writeFileSync(file, LEAKY)
  // The outer run's markers make a nested one report to it instead of printing, and take its directory for its own.
  const { NODE_TEST_CONTEXT: _context, PLUGINS_TEST_TMP: _run, ...env } = process.env
  const ran = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', `--import=${SETUP}`, file], {
    env: { ...env, TMPDIR: area },
    encoding: 'utf8',
  })
  const made = /MADE (\S+)/.exec(ran.stdout)?.[1] ?? ''
  assert.equal(ran.status, 0, ran.stdout + ran.stderr)
  assert.ok(made.startsWith(area), `the test file worked under the run's own directory, not ${made}`)
  assert.ok(!existsSync(made), 'the directory the test file left is gone')
  assert.deepEqual(readdirSync(area).filter(name => name !== 'leaky.test.ts'), [], 'nothing else is left in the area')
})
