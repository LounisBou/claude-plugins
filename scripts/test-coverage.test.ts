import '../packages/core/src/test-tmp.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json')

// A test may run code from outside the repository (an installed plugin, a library's driver), and node
// counts it in the run's coverage unless the run says which files it measures.
it('holds the coverage floor to the files of the repository', () => {
  const script = (JSON.parse(readFileSync(PACKAGE, 'utf8')) as { scripts: { test: string } }).scripts.test
  const coverage = script.split(' ').filter(flag => flag.includes('test-coverage')).map(flag => flag.replaceAll("'", ''))
  const area = mkdtempSync(join(tmpdir(), 'area-'))
  const repository = join(area, 'repository')
  mkdirSync(join(repository, 'scripts'), { recursive: true })
  const uncalled = Array.from({ length: 40 }, (_, n) => `export function f${n}() {\n  return ${n}\n}`)
  writeFileSync(join(area, 'outside.mjs'), uncalled.join('\n'))
  writeFileSync(join(repository, 'scripts', 'inside.mjs'), 'export const inside = () => 1\n')
  writeFileSync(join(repository, 'scripts', 'inside.test.mjs'), [
    "import { test } from 'node:test'",
    "import '../../outside.mjs'",
    "import { inside } from './inside.mjs'",
    "test('calls the code of the repository', () => { inside() })",
  ].join('\n'))
  // The outer run's markers make a nested one report to it, and its coverage directory takes this run's figures.
  const { NODE_TEST_CONTEXT: _context, NODE_V8_COVERAGE: _coverage, ...env } = process.env
  const ran = spawnSync(process.execPath, ['--test', ...coverage, 'scripts/inside.test.mjs'], { cwd: repository, env, encoding: 'utf8' })
  assert.equal(ran.status, 0, ran.stdout + ran.stderr)
})
