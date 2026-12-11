// The heads a pull request into main of the operator's git-flow repositories may come from: a release or a
// hotfix (his answer of 2026-12-11, q-405827ac-5c6-mxj4dtxl-2w7w). Pure functions only: register.ts reads the
// repository, the base and the head of a pull request opened or merged, and asks mainHeadRefusal.

// The rule, in one place: the repositories it holds, the base it guards, and the heads allowed into it.
export const MAIN_HEAD_RULE = {
  base: 'main',
  // The base a working branch opens into.
  work: 'develop',
  repos: ['geonativefr/front-office', 'geonativefr/back-office', 'geonativefr/geonative-api', 'geonativefr/infra'],
  heads: [
    { shape: 'release/X.Y.Z', pattern: /^release\/\d+\.\d+\.\d+$/ },
    { shape: 'hotfix/*', pattern: /^hotfix\/.+$/ },
  ],
} as const

// Whether the rule holds a repository (owner/name, any case).
export function guardsRepo(repo: string | undefined): boolean {
  return repo !== undefined && (MAIN_HEAD_RULE.repos as readonly string[]).includes(repo.trim().toLowerCase())
}

// The refusal of a pull request opened or merged into main of a repository the rule holds from a head it does
// not allow, or undefined. `act` names the call (`pr-create`, `gh pr merge`); a head undefined is one that
// cannot be read, refused as such. A head `owner:branch` (a fork's, as gh names it) is read as its branch.
export function mainHeadRefusal(act: string, repo: string, base: string, head: string | undefined): string | undefined {
  if (!guardsRepo(repo) || base !== MAIN_HEAD_RULE.base) return undefined
  const branch = head?.replace(/^[^:/]+:/, '')
  if (branch !== undefined && MAIN_HEAD_RULE.heads.some(({ pattern }) => pattern.test(branch))) return undefined
  const from = branch === undefined ? 'a head that cannot be read' : branch
  return 'github: ' + act + ' into ' + MAIN_HEAD_RULE.base + ' of ' + repo + ' from ' + from + ' refused: a pull request into '
    + MAIN_HEAD_RULE.base + ' of ' + MAIN_HEAD_RULE.repos.join(', ') + ' comes from '
    + MAIN_HEAD_RULE.heads.map(({ shape }) => shape).join(' or ') + ' only (git-flow). A working branch opens into '
    + MAIN_HEAD_RULE.work + ': give base ' + MAIN_HEAD_RULE.work + ' (pr-create base: ' + MAIN_HEAD_RULE.work + ', gh pr create -B ' + MAIN_HEAD_RULE.work + ').'
}
