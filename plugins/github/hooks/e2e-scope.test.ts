// When a pull request needs no E2E record: files that hold no runtime, and a repository's standing exemption.
import { expect, test } from 'claude-code/testing'
import {
  covers, coversReview, expired, expiryLine, exemptionLine, isExpiryLine, isUncoveredLine, exemptionPath, globMatches, isInstant, isRepoName, lanePath, outsidePaths, parseExcepted, parseExemption,
  parsePrFiles, runtimeFiles, uncoveredLine, type Exemption,
} from './e2e-scope.ts'

const VERSION_ONLY = '@@ -2,3 +2,3 @@\n   "name": "github",\n-  "version": "0.19.4",\n+  "version": "0.19.5",\n   "author": {'

test('documentation, tests, CI configuration and prompt text hold no runtime', () => {
  const files = [
    'README.md', 'docs/architecture.md', 'docs/diagram.svg', 'plugins/orchestrator/skills/orchestrator/references/review-verdict.md',
    'plugins/github/tests/run-tests.sh', 'src/__tests__/a.ts', 'hooks/guard.test.ts', 'app/models/user_spec.rb', 'pkg/server_test.go',
    'tests/test_api.py', 'conftest.py', 'scripts/contracts.test.ts', '.github/workflows/ci.yml', 'ci/prompts.json', '.gitlab-ci.yml',
    'LICENSE', 'CHANGELOG', 'Jenkinsfile',
  ].map((filename) => ({ filename }))
  expect(runtimeFiles(files)).toEqual([])
})

test('code, configuration and dependencies hold runtime, and so does a file the diff does not show', () => {
  const files = [
    'hooks/register.ts', 'engine/record.py', 'package.json', 'requirements.txt', 'src/docs/handler.ts', 'plugins/github/hooks/hooks.json',
  ].map((filename) => ({ filename }))
  expect(runtimeFiles(files)).toEqual(files.map((f) => f.filename))
})

test('a plugin manifest whose diff only moves its version holds no runtime, any other change of it does', () => {
  const manifest = 'plugins/github/.claude-plugin/plugin.json'
  expect(runtimeFiles([{ filename: manifest, patch: VERSION_ONLY }, { filename: '.claude-plugin/marketplace.json', patch: VERSION_ONLY }])).toEqual([])
  expect(runtimeFiles([{ filename: manifest, patch: VERSION_ONLY + '\n+  "hooks": "./hooks/hooks.json",' }])).toEqual([manifest])
  expect(runtimeFiles([{ filename: manifest }])).toEqual([manifest])
  expect(runtimeFiles([{ filename: 'package.json', patch: VERSION_ONLY }])).toEqual(['package.json'])
})

test('a file moved out of the code holds runtime: its old path counts too', () => {
  expect(runtimeFiles([{ filename: 'docs/old.md', previous_filename: 'src/old.ts' }])).toEqual(['src/old.ts'])
  expect(runtimeFiles([{ filename: 'docs/new.md', previous_filename: 'docs/old.md' }])).toEqual([])
})

test('the files of a pull request are read from pr-files, and anything else is refused', () => {
  expect(parsePrFiles(JSON.stringify([{ filename: 'a.md', status: 'modified', patch: '+x' }, { filename: 'b.ts', previous_filename: 'c.ts' }])))
    .toEqual([{ filename: 'a.md', patch: '+x' }, { filename: 'b.ts', previous_filename: 'c.ts' }])
  for (const text of ['ok', '{}', '[{"name": "a.md"}]']) expect(() => parsePrFiles(text)).toThrow()
})

test('an empty list of files vouches for nothing: it is refused as an unreadable one', () => {
  expect(() => parsePrFiles('[]')).toThrow('pr-files answered no files')
})

test('a glob takes * within a directory, ** across them and a trailing / for a whole directory', () => {
  expect(globMatches('docs/**', 'docs/a/b.md')).toBe(true)
  expect(globMatches('docs/', 'docs/a/b.md')).toBe(true)
  expect(globMatches('*.md', 'a.md')).toBe(true)
  expect(globMatches('*.md', 'docs/a.md')).toBe(false)
  expect(globMatches('**/*.md', 'docs/a.md')).toBe(true)
  expect(globMatches('src/?.ts', 'src/a.ts')).toBe(true)
  expect(globMatches('src/?.ts', 'src/ab.ts')).toBe(false)
  expect(globMatches('a+b.md', 'aab.md')).toBe(false)
})

test('** crosses directories only as a whole segment: a rule covers no file it does not name', () => {
  expect(globMatches('docs/**/README.md', 'docs/README.md')).toBe(true)
  expect(globMatches('docs/**/README.md', 'docs/a/b/README.md')).toBe(true)
  expect(globMatches('docs/**/README.md', 'docs/notREADME.md')).toBe(false)
  expect(globMatches('docs/**/README.md', 'docs/a/src-README.md')).toBe(false)
  expect(globMatches('**/*.md', 'a.md')).toBe(true)
  expect(globMatches('docs**/a.md', 'docs/x/a.md')).toBe(false)
  expect(globMatches('docs**/a.md', 'docs-old/a.md')).toBe(true)
  expect(globMatches('src/a**', 'src/a/b.ts')).toBe(false)
})

const EXEMPTION: Exemption = {
  v: 1, repo: 'acme/thing', exempt: true, paths: [], labels: [], detail: 'no E2E on thing, 2026-11-13', session: 's', at: '2026-11-13T10:00:00Z',
}

test('an exemption file keeps its shape or is none', () => {
  expect(parseExemption(EXEMPTION)).toEqual(EXEMPTION)
  for (const change of [{ v: 2 }, { repo: 'acme' }, { exempt: 'yes' }, { paths: 'docs/' }, { labels: [3] }, { detail: 4 }, { at: 0 }]) {
    expect(parseExemption({ ...EXEMPTION, ...change })).toBeUndefined()
  }
  expect(parseExemption(null)).toBeUndefined()
  expect(exemptionPath('/data', 'Acme/Thing')).toBe('/data/e2e-exempt/acme/thing.json')
})

test('an exemption with no rule covers every pull request, a revoked one none', () => {
  expect(covers(EXEMPTION, [], undefined)).toBe(true)
  expect(covers({ ...EXEMPTION, exempt: false }, [], undefined)).toBe(false)
})

test('an exemption with rules covers a pull request carrying one of its labels, or whose files all match its paths', () => {
  const ruled = { ...EXEMPTION, paths: ['docs/', '*.md'], labels: ['no-e2e'] }
  expect(covers(ruled, ['No-E2E'], undefined)).toBe(true)
  expect(covers(ruled, ['Not Ready'], [{ filename: 'docs/a.md' }, { filename: 'README.md' }])).toBe(true)
  expect(covers(ruled, ['Not Ready'], [{ filename: 'docs/a.md' }, { filename: 'src/a.ts' }])).toBe(false)
  expect(covers(ruled, ['Not Ready'], [{ filename: 'docs/a.md', previous_filename: 'src/a.ts' }])).toBe(false)
  expect(covers(ruled, ['Not Ready'], undefined)).toBe(false)
  expect(covers(ruled, ['Not Ready'], [])).toBe(false)
})

test('the line of an exemption names its repository, its day and the operator\'s words', () => {
  expect(exemptionLine(EXEMPTION)).toBe('E2E exemption of acme/thing, 2026-11-13: no E2E on thing, 2026-11-13')
  expect(exemptionLine({ ...EXEMPTION, paths: ['docs/'], labels: ['no-e2e'] }))
    .toBe('E2E exemption of acme/thing (labels no-e2e, paths docs/), 2026-11-13: no E2E on thing, 2026-11-13')
})

test('a repository named with a part made of dots only is no repository, and has no exemption file', () => {
  for (const repo of ['../auto-merge', 'o/..', './thing', 'o/.', '.../x']) {
    expect(isRepoName(repo)).toBe(false)
    expect(() => exemptionPath('/data', repo)).toThrow()
    expect(parseExemption({ ...EXEMPTION, repo })).toBeUndefined()
  }
  for (const repo of ['acme/thing', 'o/.github', 'o/a..b', '.o/x']) expect(isRepoName(repo)).toBe(true)
})

test('an expiry is an instant in UTC to the second, a real one', () => {
  expect(isInstant('2026-11-15T22:00:00Z')).toBe(true)
  for (const text of ['', 'tomorrow', '2026-11-15', '2026-11-15T22:00Z', '2026-11-15T22:00:00', '2026-11-15T22:00:00+01:00', '2026-02-31T00:00:00Z', '2026-11-15T25:00:00Z']) {
    expect(isInstant(text), text).toBe(false)
  }
})

test('an exemption file keeps its expiry, or is none when the expiry cannot be read', () => {
  const until = '2026-11-15T22:00:00Z'
  expect(parseExemption({ ...EXEMPTION, until })).toEqual({ ...EXEMPTION, until })
  expect(parseExemption(EXEMPTION)).not.toHaveProperty('until')
  for (const bad of ['tomorrow', 7, null, '2026-11-15']) expect(parseExemption({ ...EXEMPTION, until: bad }), String(bad)).toBeUndefined()
})

test('an exemption with an expiry has run out at that instant, not before; one with none never', () => {
  const limited = { ...EXEMPTION, until: '2026-11-15T22:00:00Z' }
  const at = Date.parse(limited.until)
  expect(expired(limited, at - 1)).toBe(false)
  expect(expired(limited, at)).toBe(true)
  expect(expired(limited, at + 1)).toBe(true)
  expect(expired(EXEMPTION, Number.MAX_SAFE_INTEGER)).toBe(false)
})

// ---- the exemption that excuses the review too: green CI is enough ----

const LANE: Exemption = { ...EXEMPTION, paths: ['webui/'], review: true }

test('an exemption file keeps the review it excuses, only as true, and a revocation keeps none', () => {
  expect(parseExemption(LANE)).toEqual(LANE)
  expect(parseExemption(EXEMPTION)).not.toHaveProperty('review')
  for (const bad of [false, 'yes', 1, null]) expect(parseExemption({ ...LANE, review: bad }), String(bad)).toBeUndefined()
  expect(parseExemption({ ...LANE, exempt: false })).not.toHaveProperty('review')
})

test('a repository\'s lane with no review is a file of its own, beside its E2E exemption', () => {
  expect(lanePath('/data', 'Acme/Thing')).toBe('/data/review-exempt/acme/thing.json')
  expect(exemptionPath('/data', 'Acme/Thing')).toBe('/data/e2e-exempt/acme/thing.json')
  expect(() => lanePath('/data', '../x')).toThrow('no repository named')
})

test('the lines of a lane with no review name it apart from the E2E exemption, the one that ran out too', () => {
  expect(exemptionLine(LANE)).toBe('Review exemption of acme/thing (paths webui/), 2026-11-13: no E2E on thing, 2026-11-13')
  const limited = { ...LANE, until: '2026-11-15T22:00:00Z' }
  expect(expiryLine(limited)).toBe('Review exemption of acme/thing expired at 2026-11-15T22:00:00Z: it no longer excuses the review or E2E')
  expect(isExpiryLine(expiryLine(limited))).toBe(true)
  expect(isExpiryLine(exemptionLine(limited))).toBe(false)
})

test('an exception list goes with the review alone, as a path inside the repository', () => {
  const listed = { ...LANE, except_file: '.github/lane-except.txt' }
  expect(parseExemption(listed)).toEqual(listed)
  expect(parseExemption({ ...EXEMPTION, except_file: '.github/lane-except.txt' })).toBeUndefined()
  for (const bad of ['', '/etc/passwd', '../x', 'a/./b', 'a b', 7, null]) expect(parseExemption({ ...LANE, except_file: bad }), String(bad)).toBeUndefined()
  expect(parseExemption({ ...listed, exempt: false })).not.toHaveProperty('except_file')
  expect(parseExcepted('# what may delete\n\n webui/src/rm/** \nwebui/api.ts\n')).toEqual(['webui/src/rm/**', 'webui/api.ts'])
  expect(parseExcepted('\n# none\n')).toEqual([])
})

test('the files outside an exemption\'s paths are named once each, a moved file\'s old path too', () => {
  const files = [{ filename: 'webui/a.vue' }, { filename: 'src/a.py' }, { filename: 'webui/b.vue', previous_filename: 'src/b.vue' }, { filename: 'src/a.py' }]
  expect(outsidePaths(LANE, files)).toEqual(['src/a.py', 'src/b.vue'])
  expect(outsidePaths(LANE, [{ filename: 'webui/a.vue' }])).toEqual([])
})

test('the review is excused only where every rule given holds, and the first that fails is the reason', () => {
  const lane: Exemption = { ...LANE, labels: ['screen-lane'], except_file: '.github/lane-except.txt' }
  const inside = [{ filename: 'webui/a.vue' }, { filename: 'webui/src/b.ts' }]
  const list = ['webui/src/rm/**']
  expect(coversReview(lane, ['Screen-Lane'], inside, 'fix: a screen', list)).toEqual({ excused: true })
  // E2E alone, a revocation, or no scope: none.
  expect(coversReview({ ...EXEMPTION, paths: ['webui/'] }, [], inside, 'fix: x')).toEqual({ excused: false })
  expect(coversReview({ ...lane, exempt: false }, ['screen-lane'], inside, 'fix: x', list)).toEqual({ excused: false })
  expect(coversReview({ ...EXEMPTION, review: true }, [], inside, 'fix: x')).toEqual({ excused: false, why: 'it names neither paths nor labels' })
  // Files outside its paths, three named at most; a moved file's old path counts.
  const outside = [...inside, { filename: 'a' }, { filename: 'webui/c.vue', previous_filename: 'b' }, { filename: 'c' }, { filename: 'd' }]
  expect(coversReview(lane, ['screen-lane'], outside, 'fix: x', list)).toEqual({ excused: false, why: 'outside its paths, a, b, c and 1 more' })
  // A file its exception list names, an old path too.
  expect(coversReview(lane, ['screen-lane'], [...inside, { filename: 'webui/src/rm/x.ts' }], 'fix: x', list))
    .toEqual({ excused: false, why: 'webui/src/rm/x.ts is in its exception list .github/lane-except.txt' })
  expect(coversReview(lane, ['screen-lane'], [{ filename: 'webui/x.ts', previous_filename: 'webui/src/rm/x.ts' }], 'fix: x', list).excused).toBe(false)
  // None of its labels, where one is enough for E2E.
  expect(coversReview(lane, ['Not Ready'], inside, 'fix: x', list)).toEqual({ excused: false, why: 'it carries none of its labels (screen-lane)' })
  expect(covers(lane, ['Not Ready'], inside)).toBe(true)
  // A title that opens a feature; one unread excuses nothing and names nothing.
  expect(coversReview(lane, ['screen-lane'], inside, 'feat(webui): a screen', list)).toEqual({ excused: false, why: 'its title opens a feature' })
  expect(coversReview(lane, ['screen-lane'], inside, undefined, list)).toEqual({ excused: false })
  // Its exception list unread or empty, said last: every other rule holds.
  const unread = { excused: false, why: 'its exception list .github/lane-except.txt cannot be read on its base branch, or is empty', list: true }
  expect(coversReview(lane, ['screen-lane'], inside, 'fix: x')).toEqual(unread)
  expect(coversReview(lane, ['screen-lane'], inside, 'fix: x', [])).toEqual(unread)
  expect(coversReview(lane, ['Not Ready'], inside, 'fix: x')).not.toHaveProperty('list')
  // Files unread or none: nothing excused, nothing named.
  expect(coversReview(lane, ['screen-lane'], undefined, 'fix: x', list)).toEqual({ excused: false })
  expect(coversReview(lane, ['screen-lane'], [], 'fix: x', list)).toEqual({ excused: false })
  // Labels alone need no file; paths alone no label.
  expect(coversReview({ ...LANE, paths: [], labels: ['screen-lane'] }, ['screen-lane'], undefined, 'fix: x')).toEqual({ excused: true })
  expect(coversReview(LANE, [], inside, 'fix: x')).toEqual({ excused: true })
})

test('the line of a review the exemption does not stand for says why, and is told from the others', () => {
  const line = uncoveredLine(LANE, 'outside its paths, src/a.py')
  expect(line).toBe('Review exemption of acme/thing does not cover its review: outside its paths, src/a.py')
  expect(isUncoveredLine(line)).toBe(true)
  expect(isUncoveredLine(exemptionLine(LANE))).toBe(false)
  expect(isUncoveredLine('review: no record at 0123456')).toBe(false)
  expect(isExpiryLine(line)).toBe(false)
})

test('the lines of an exemption with an expiry name it, the one that ran out says it no longer excuses E2E', () => {
  const limited = { ...EXEMPTION, until: '2026-11-15T22:00:00Z' }
  expect(exemptionLine(limited)).toBe('E2E exemption of acme/thing, 2026-11-13, until 2026-11-15T22:00:00Z: no E2E on thing, 2026-11-13')
  expect(expiryLine(limited)).toBe('E2E exemption of acme/thing expired at 2026-11-15T22:00:00Z: it no longer excuses E2E')
  expect(isExpiryLine(expiryLine(limited))).toBe(true)
  expect(isExpiryLine(exemptionLine(limited))).toBe(false)
  expect(isExpiryLine('e2e: no record at 0123456')).toBe(false)
})
