import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { anchoredPaths, anchorsOf, closingRefs, crossings, RETURN_WINDOW_MS, warningLine, type Fix } from './returns.ts'

const diffOf = (path: string, ...hunks: string[]): string => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...hunks].join('\n') + '\n'

const PY = [
  'import os',
  '',
  'LIMIT = 3',
  '',
  'def await_succession(tty,',
  '                     seconds):',
  '    """Waits."""',
  '    return seconds',
  '',
  'class Home:',
  '    def screen(self):',
  '        return 1',
  '',
  'def other():',
  '    return 2',
].join('\n')

test('a changed line is anchored to the top-level function or class holding it, read in the head file', () => {
  const diff = diffOf('app/agent.py',
    '@@ -7,2 +7,2 @@ def await_succession(tty,', '     """Waits."""', '-    return 0', '+    return seconds',
    '@@ -12,1 +12,1 @@ def screen(self):', '-        return 0', '+        return 1')
  assert.deepEqual(anchorsOf(diff, () => PY), ['app/agent.py::Home', 'app/agent.py::await_succession'])
})

test('a changed top-level statement, import, comment or blank line anchors nothing', () => {
  const diff = diffOf('app/agent.py',
    '@@ -1,3 +1,4 @@', ' import os', '+', ' ', '-LIMIT = 2', '+LIMIT = 3',
    '@@ -9,2 +10,3 @@ def await_succession(tty,', ' ', '+# the next class', ' class Home:')
  assert.deepEqual(anchorsOf(diff, () => `import os\n\n\n${PY.split('\n').slice(2).join('\n')}`), [])
})

const TS = [
  'export async function prWake(',
  '  $: Held,',
  '): Promise<void> {',
  '  const a = 1',
  '}',
  '',
  'export const SIZE = 3',
  'export const line = (n: number): string => {',
  '  return `${n}`',
  '}',
  'const wrapped = async (',
  '  n: number,',
  ') => n',
].join('\n')

test('TypeScript: a signature over several lines keeps its function, a closing brace ends it, an arrow constant is a function', () => {
  const diff = diffOf('hooks/ledger.ts',
    '@@ -4,1 +4,1 @@ export async function prWake(', '-  const a = 0', '+  const a = 1',
    '@@ -7,1 +7,1 @@', '-export const SIZE = 2', '+export const SIZE = 3',
    '@@ -9,1 +9,1 @@ export const line = (n: number): string => {', '-  return n', '+  return `${n}`',
    '@@ -12,1 +12,1 @@ const wrapped = async (', '-  n: string,', '+  n: number,')
  assert.deepEqual(anchorsOf(diff, () => TS), ['hooks/ledger.ts::line', 'hooks/ledger.ts::prWake', 'hooks/ledger.ts::wrapped'])
})

test('a function added or removed whole is anchored by its own definition, a deleted file too', () => {
  const added = diffOf('a.ts', '@@ -1,0 +2,3 @@', '+function fresh() {', '+  return 1', '+}')
  assert.deepEqual(anchorsOf(added, () => 'const x = 1\nfunction fresh() {\n  return 1\n}\n'), ['a.ts::fresh'])
  const removed = ['diff --git a/old.py b/old.py', 'deleted file mode 100644', '--- a/old.py', '+++ /dev/null',
    '@@ -1,4 +0,0 @@', '-def gone():', '-    return 1', '-def too():', '-    return 2', ''].join('\n')
  assert.deepEqual(anchorsOf(removed, () => undefined), ['old.py::gone', 'old.py::too'])
})

test('a shell function ends at its closing brace only: a heredoc at column 0 stays inside it', () => {
  const diff = diffOf('run.sh', '@@ -4,1 +4,1 @@', '-  echo b', '+  echo c')
  assert.deepEqual(anchorsOf(diff, () => 'start() {\n  cat <<EOF\ntext\n  echo c\n}\n'), ['run.sh::start'])
  const after = diffOf('run.sh', '@@ -4,1 +4,1 @@', '-start --old', '+start --new')
  assert.deepEqual(anchorsOf(after, () => 'start() {\n  :\n}\nstart --new\n'), [])
})

test('a line removed under a definition added beside it stays with the function that held it', () => {
  const diff = diffOf('a.py', '@@ -1,3 +1,4 @@', ' def kept():', '+def inserted():', '+    return 9', '     first = 1', '-    gone = 2')
  assert.deepEqual(anchorsOf(diff, () => 'def kept():\ndef inserted():\n    return 9\n    first = 1\n'), ['a.py::inserted', 'a.py::kept'])
})

test('tests, fixtures, evals, files of no code and generated copies are left out', () => {
  const left = ['p/tests/run-tests.sh', 'p/hooks/tests/ledger.test.ts', 'p/scripts/a.spec.ts', 'p/test_a.py', 'p/a_test.py', 'p/fixtures/a.ts', 'p/evals/a.py', 'README.md', 'a.json']
  const diff = left.map(path => diffOf(path, '@@ -1,1 +1,1 @@', '-function a() {}', '+function a() { return 1 }')).join('')
  assert.deepEqual(anchoredPaths(diff), [])
  assert.deepEqual(anchorsOf(diff, () => ''), [])
  const copy = diffOf('p/core/names.ts', '@@ -3,1 +3,1 @@', '-  return 0', '+  return 1')
  assert.deepEqual(anchorsOf(copy, () => '// Generated from packages/core/src: edit the source.\nfunction a() {\n  return 1\n}\n'), [])
})

test('the pull requests that close a row: its surface\'s and its verdict\'s, else those its note says merged', () => {
  assert.deepEqual(closingRefs({ verdict: 'merged claude-plugins#282 (071a)', note: 'claude-plugins#9 merged', surface: { kind: 'ui', pr: 'acme/app#3' } }), ['acme/app#3', 'claude-plugins#282'])
  assert.deepEqual(closingRefs({ verdict: 'accepted', note: 'claude-plugins#635 merged 691443ca; kin of claude-plugins#600' }), ['claude-plugins#635'])
  assert.deepEqual(closingRefs({ verdict: 'no code' }), [])
})

const NOW = Date.parse('2026-11-30T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const fix = (id: number, daysAgo: number, extra: Partial<Fix> = {}): Fix =>
  ({ id, closed: NOW - daysAgo * DAY, escaped: false, prs: [`acme/app#${id}`], anchors: ['app/a.py::f'], ...extra })

test('a return is a fix on an anchor fixed in the 7 days before it: the first fix is none, 3 returns cross', () => {
  assert.deepEqual(crossings([fix(1, 4), fix(2, 3), fix(3, 2)], NOW), [])
  assert.deepEqual(crossings([fix(1, 4), fix(2, 3), fix(3, 2), fix(4, 1)], NOW), [{ anchor: 'app/a.py::f', rows: [2, 3, 4] }])
})

test('an escaped row is a return with no fix before it', () => {
  assert.deepEqual(crossings([fix(1, 3, { escaped: true }), fix(2, 2), fix(3, 1)], NOW), [{ anchor: 'app/a.py::f', rows: [1, 2, 3] }])
})

test('returns count on one anchor, within 7 days of now, and one per pull request', () => {
  const escaped = { escaped: true }
  assert.deepEqual(crossings([fix(1, 8, escaped), fix(2, 2, escaped), fix(3, 1, escaped)], NOW), [])
  assert.deepEqual(crossings([fix(1, 3, escaped), fix(2, 2, escaped), fix(3, 1, { ...escaped, anchors: ['app/a.py::g'] })], NOW), [])
  assert.deepEqual(crossings([fix(1, 3, escaped), fix(2, 2, { ...escaped, prs: ['acme/app#1'] }), fix(3, 1, escaped)], NOW), [])
  // A prior closed by the same pull request is the same fix, and one more than 7 days before is none.
  assert.deepEqual(crossings([fix(1, 5), fix(2, 4, { prs: ['acme/app#1'] }), fix(3, 3), fix(4, 2)], NOW), [])
  assert.equal(RETURN_WINDOW_MS, 7 * DAY)
  assert.deepEqual(crossings([fix(1, 13.5), fix(2, 6), fix(3, 5), fix(4, 4)], NOW), [])
})

test('the warning names the anchor, the rows and the step back', () => {
  assert.equal(warningLine({ anchor: 'app/a.py::f', rows: [524, 558, 604] }),
    'Return signal: 3 returns in 7 days on app/a.py::f (rows 524, 558, 604): step back before a 4th fix (nothing is refused).')
})
