// The merge of a stack of pull requests: the plan the engine reads from the repository (engine/ghlib/stack.py) and
// what the landing says. Pure functions only: register.ts gates every member, then the engine lands the stack in one
// merge of GitHub's (pr-merge --land-stack).

// head and base: the branch names of the pull request.
export type StackMember = { pr: number; depth: number; head: string; base: string }

export type StackPlan = { base: string; members: StackMember[] }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether the output is an answer about a stack (a plan, valid or not): nothing was merged. */
export function holdsStack(text: string): boolean {
  try {
    const raw: unknown = JSON.parse(text)
    return isRecord(raw) && 'stack' in raw
  } catch {
    return false
  }
}

/** The plan `pr-merge --stack` answered for a pull request in a stack of several, or undefined: the output is no plan. */
export function parseStackPlan(text: string): StackPlan | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  const stack = isRecord(raw) ? raw['stack'] : undefined
  if (!isRecord(stack) || !Array.isArray(stack['members']) || typeof stack['base'] !== 'string') return undefined
  const members: StackMember[] = []
  for (const member of stack['members']) {
    const pr = isRecord(member) ? member['pr'] : undefined
    const depth = isRecord(member) ? member['depth'] : undefined
    const head = isRecord(member) ? member['head'] : undefined
    const base = isRecord(member) ? member['base'] : undefined
    if (typeof pr !== 'number' || !Number.isInteger(pr) || pr < 1 || typeof depth !== 'number' || typeof head !== 'string' || typeof base !== 'string') return undefined
    members.push({ pr, depth, head, base })
  }
  if (members.length < 2) return undefined
  return { base: stack['base'], members }
}

/** The member the stack lands by: the deepest one (the engine refuses a stack that is no chain). */
export function stackTop(plan: StackPlan): number {
  return [...plan.members].sort((a, b) => b.depth - a.depth || b.pr - a.pr)[0]?.pr ?? 0
}

const named = (repo: string, prs: number[]): string => prs.map((pr) => repo + '#' + pr).join(', ')

/** What a merge without `stack` says of the pull requests open on its head (depth 1 of the plan read above it). */
export function stackLeftLine(repo: string, plan: StackPlan): string {
  const on = plan.members.filter((m) => m.depth === 1).map((m) => m.pr)
  return on.length + ' PR reposent sur cette tête : stack: true pour les emporter (' + named(repo, on) + ')'
}

/** What the landing answers when every member merged in the one merge of its top. */
export function stackMergedLine(repo: string, plan: StackPlan, top: number, merged: string): string {
  return 'github: the stack of ' + repo + ' landed in one merge of ' + repo + '#' + top + ' into ' + plan.base + ' ('
    + named(repo, [...plan.members].sort((a, b) => a.depth - b.depth).map((m) => m.pr)) + '):\n' + merged
}

/** What the landing answers when nothing was merged: every member refused, each with why. */
export function stackRefusedLine(repo: string, refusals: Array<{ pr: number; why: string }>): string {
  return 'github: the stack of ' + repo + ' cannot be landed, nothing merged:\n'
    + refusals.map((r) => repo + '#' + r.pr + ': ' + r.why.trim()).join('\n')
}
