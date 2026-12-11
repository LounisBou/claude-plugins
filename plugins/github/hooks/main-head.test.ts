// The git-flow rule's pure decision: which head may open or merge a pull request into main of which repository.
import { expect, test } from 'claude-code/testing'
import { bashActs } from './ready.ts'
import { guardsRepo, MAIN_HEAD_RULE, mainHeadRefusal } from './main-head.ts'

test('into main of each repository the rule holds, only release/X.Y.Z and hotfix/* pass', () => {
  for (const repo of MAIN_HEAD_RULE.repos) {
    for (const head of ['release/1.2.3', 'release/10.0.12', 'hotfix/login', 'hotfix/1.2.4', 'operator:hotfix/x']) {
      expect(mainHeadRefusal('pr-create', repo, 'main', head), repo + ' ' + head).toBeUndefined()
    }
    for (const head of ['feat/x', 'develop', 'release/1.2', 'release/v1.2.3', 'release/1.2.3-rc1', 'hotfix/', 'myhotfix/x', undefined]) {
      expect(mainHeadRefusal('pr-merge', repo, 'main', head), repo + ' ' + head).toContain('pr-merge into main of ' + repo + ' from ')
    }
  }
  expect(mainHeadRefusal('gh pr create', 'geonativefr/infra', 'main', 'feat/x')).toBe(
    'github: gh pr create into main of geonativefr/infra from feat/x refused: a pull request into main of geonativefr/front-office, '
    + 'geonativefr/back-office, geonativefr/geonative-api, geonativefr/infra comes from release/X.Y.Z or hotfix/* only (git-flow). '
    + 'A working branch opens into develop: give base develop (pr-create base: develop, gh pr create -B develop).',
  )
})

test('another base, or a repository the rule does not hold, is no matter of the rule', () => {
  expect(mainHeadRefusal('pr-create', 'geonativefr/infra', 'develop', 'feat/x')).toBeUndefined()
  expect(mainHeadRefusal('pr-create', 'acme/thing', 'main', 'feat/x')).toBeUndefined()
  expect(guardsRepo('GeonativeFR/Front-Office')).toBe(true)
  expect(guardsRepo('geonativefr/mobile')).toBe(false)
  expect(guardsRepo(undefined)).toBe(false)
})

test('a pull request opened from Bash names the base and the head it gives; the engine opens into main', () => {
  expect(bashActs('gh pr create -R o/r -B main -H feat/x -t t')).toEqual([{ kind: 'create', name: 'gh pr create', repo: 'o/r', base: 'main', head: 'feat/x' }])
  expect(bashActs('gh pr create --base=develop --head=hotfix/y -d')).toEqual([{ kind: 'create-draft', name: 'gh pr create', base: 'develop', head: 'hotfix/y' }])
  expect(bashActs('python3 /p/engine/gh.py pr-create --repo o/r --title t --draft')).toEqual([{ kind: 'create-draft', name: 'gh.py pr-create', repo: 'o/r', base: 'main' }])
  expect(bashActs('python3 /p/engine/gh.py pr-create --title t --base develop --head feat/x')).toEqual([{ kind: 'create', name: 'gh.py pr-create', base: 'develop', head: 'feat/x' }])
})
