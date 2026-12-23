// What the reconciler copies between this machine and the forge at a pull request's head (core's forge-status.ts). A
// record the forge holds that decides over this machine's (ready.ts supersedes) is imported here; for the check plan and
// the repository's E2E exemption and its lane with no review the newer side wins, imported here or posted. A record's status is posted by the tool
// that writes it, before the record is written, so a record is never posted here: when two posts of one kind land out
// of order, the machine holding the later record keeps it and the other judges on the forge's. Only the statuses the
// operator's account created are read. Pure: the module (register.ts) reads, writes and posts.

import {
  FORGE, forgeContext, forgeDescription, parseForgeDescription, parseRecordStatus, trustedStatuses,
  type ForgeName, type ForgePost, type ForgeRecord, type ForgeStatus,
} from '../core/forge-status.ts'
import { KINDS, SCRIPTED, type PrRecord } from '../core/pr-record.ts'
import { planInput, type CheckPlan, type Checks } from './check-plan.ts'
import { parseExemption, type Exemption } from './e2e-scope.ts'
import { supersedes } from './ready.ts'

/** The statuses one beat posts at most; the others at the next. */
export const POSTS_PER_TICK = 8
/** How far ahead of the listing a status's instant may be (two clocks apart); one further ahead is not imported. */
export const AHEAD_MS = 300_000
/** The session a copy imported from the forge is written with. */
export const FORGE_SESSION = 'forge'

// What the plan and the exemption read imported from the forge give in place of the words the forge does not keep.
const COPIED = 'copied from the forge'

/** What the reconciler does at one head: the records, the plan, the exemption and the lane to import, the last three to post. */
export type ForgeSync = {
  readonly records: ForgeRecord[]
  readonly plan?: { readonly checks: Checks; readonly at: string }
  readonly exemption?: Exemption
  readonly lane?: Exemption
  readonly posts: ForgePost[]
  /** What cannot be copied, one line each. */
  readonly unposted: string[]
}

/** What a head holds on each side. `listedAt`: when the listing that read `statuses` was taken (ms). */
export type ForgeSides = {
  readonly repo: string
  readonly statuses: readonly ForgeStatus[]
  readonly viewer: string
  readonly records: readonly PrRecord[]
  readonly plan: CheckPlan | undefined
  readonly exemption: Exemption | undefined
  /** The repository's lane with no review; left out, none. */
  readonly lane?: Exemption | undefined
  readonly listedAt: number
}

/** A plan as its status's body: each need, a required review's rounds after a slash. */
export function planBody(plan: Checks): string {
  return 'e2e=' + plan.e2e.need + ' norms=' + plan.norms.need + ' review=' + plan.review.need + (plan.review.max !== undefined ? '/' + plan.review.max : '')
}

/** The plan a status's body gives, or undefined when it is none. The reasons the forge does not keep read as a copy's. */
export function planFromBody(body: string): Checks | undefined {
  const fields = new Map(body.split(' ').map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)] as const))
  const [e2e, norms, review] = [fields.get('e2e'), fields.get('norms'), fields.get('review')]
  if (fields.size !== 3 || e2e === undefined || norms === undefined || review === undefined) return undefined
  const [need, max] = review.split('/')
  const checks = planInput({ e2e: e2e + ': ' + COPIED, norms: norms + ': ' + COPIED, review: (need ?? '') + (max !== undefined ? ': max ' + max : '') })
  return typeof checks === 'string' ? undefined : checks
}

/** An E2E exemption as its status's body: whether it stands, its rules and its end, as compact JSON. */
export function exemptionBody(exemption: Exemption): string {
  return JSON.stringify({ e: exemption.exempt, p: exemption.paths, l: exemption.labels, ...(exemption.until !== undefined ? { u: exemption.until } : {}) })
}

/** A lane with no review as its status's body: an exemption's, then that it excuses the review (`r`) and its exception list (`x`). */
export function laneBody(lane: Exemption): string {
  return JSON.stringify({
    e: lane.exempt, p: lane.paths, l: lane.labels, ...(lane.until !== undefined ? { u: lane.until } : {}),
    ...(lane.review ? { r: true } : {}), ...(lane.except_file !== undefined ? { x: lane.except_file } : {}),
  })
}

// The fields a status's body gives, or undefined when it is no object.
function bodyFields(body: string): Record<string, unknown> | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    return undefined
  }
  return typeof raw !== 'object' || raw === null || Array.isArray(raw) ? undefined : raw as Record<string, unknown>
}

/** The E2E exemption a status's body gives for `repo`, made at `at`, or undefined when it is none. The operator's words stay on the machine that wrote them. */
export function exemptionFromBody(body: string, repo: string, at: string, creator: string): Exemption | undefined {
  const fields = bodyFields(body)
  if (!fields) return undefined
  const { e, p, l, u } = fields
  return parseExemption({
    v: 1, repo: repo.toLowerCase(), exempt: e, paths: p, labels: l, detail: COPIED + ', posted by ' + creator, session: FORGE_SESSION, at, ...(u !== undefined ? { until: u } : {}),
  })
}

/** The lane a status's body gives for `repo`, made at `at`, or undefined when it is none: one that stands says it excuses the review. */
export function laneFromBody(body: string, repo: string, at: string, creator: string): Exemption | undefined {
  const fields = bodyFields(body)
  if (!fields) return undefined
  const { e, p, l, u, r, x } = fields
  if (e === true && r !== true) return undefined
  return parseExemption({
    v: 1, repo: repo.toLowerCase(), exempt: e, paths: p, labels: l, detail: COPIED + ', posted by ' + creator, session: FORGE_SESSION, at,
    ...(u !== undefined ? { until: u } : {}), ...(e === true ? { review: true } : {}), ...(e === true && x !== undefined ? { except_file: x } : {}),
  })
}

// Which side is newer, by the instants both write (ISO UTC to the second, so their text orders as their time).
function newer(here: string | undefined, there: string | undefined): 'import' | 'post' | undefined {
  if (there !== undefined && (here === undefined || there > here)) return 'import'
  if (here !== undefined && (there === undefined || here > there)) return 'post'
  return undefined
}

// Whether the forge holds the record that decides (ready.ts supersedes): the later instant, and on the same second the failure.
const forgeDecides = (here: PrRecord | undefined, there: ForgeRecord | undefined): boolean =>
  there !== undefined && (here === undefined || supersedes(there, here))

// The record of each kind this machine holds that decides.
function newestByKind(records: readonly PrRecord[]): Map<string, PrRecord> {
  const newest = new Map<string, PrRecord>()
  for (const record of records) {
    const kept = newest.get(record.kind)
    if (!kept || supersedes(record, kept)) newest.set(record.kind, record)
  }
  return newest
}

/*
 * The post that replaces the failed light CI status of a head whose checks are green: the gate reads them over the failed
 * run (core's readiness.ts), so a red status would say the opposite. Its body is no record: it is never copied as a pass,
 * and the failed record stays on the machine that wrote it. Undefined when the forge shows no such failure.
 */
export function supersededTests(statuses: readonly ForgeStatus[], viewer: string, head: string): ForgePost | undefined {
  const status = trustedStatuses(statuses, viewer).get(SCRIPTED.kind)
  const failed = status && parseRecordStatus(status)
  if (failed?.result !== 'fail') return undefined
  const description = forgeDescription(failed.at, 'superseded: green checks at ' + head.slice(0, 7) + ', ' + failed.producer + ' failed ' + failed.at)
  return description ? { name: SCRIPTED.kind, state: FORGE.states.pass, description } : undefined
}

/** What to import and what to post at one head: the records of the forge that decide here, the newer side of the plan, the exemption and the lane. */
export function forgeSync(sides: ForgeSides): ForgeSync {
  const trusted = trustedStatuses(sides.statuses, sides.viewer)
  const out: { records: ForgeRecord[]; plan?: NonNullable<ForgeSync['plan']>; exemption?: Exemption; lane?: Exemption; posts: ForgePost[]; unposted: string[] } = { records: [], posts: [], unposted: [] }
  // A status dated ahead of the listing would win over every copy made after it, on both machines: it is not read.
  const ahead = (name: ForgeName, at: string | undefined) => {
    if (at === undefined || Date.parse(at) <= sides.listedAt + AHEAD_MS) return false
    out.unposted.push('github: ' + forgeContext(name) + ' of ' + sides.repo + ' on the forge is dated ' + at + ', ahead of this machine\'s clock: it is not copied here')
    return true
  }
  const newest = newestByKind(sides.records)
  for (const kind of KINDS) {
    const status = trusted.get(kind)
    const read = status ? parseRecordStatus(status) : undefined
    const there = read && !ahead(kind, read.at) ? read : undefined
    if (there && forgeDecides(newest.get(kind), there)) out.records.push(there)
  }
  const planStatus = trusted.get(FORGE.plan)
  const planDescribed = planStatus ? parseForgeDescription(planStatus.description) : undefined
  const planRead = planDescribed && !ahead(FORGE.plan, planDescribed.at) ? planDescribed : undefined
  const planThere = planRead ? planFromBody(planRead.body) : undefined
  const planSide = newer(sides.plan?.at, planThere && planRead ? planRead.at : undefined)
  if (planSide === 'import' && planThere && planRead) out.plan = { checks: planThere, at: planRead.at }
  if (planSide === 'post' && sides.plan) {
    const description = forgeDescription(sides.plan.at, planBody(sides.plan))
    if (description) out.posts.push({ name: FORGE.plan, state: 'success', description })
  }
  // The E2E exemption and the lane with no review, each its own status: the newer side of each wins.
  const standing = [
    { name: FORGE.exemption, here: sides.exemption, read: exemptionFromBody, body: exemptionBody, said: 'the E2E exemption' },
    { name: FORGE.lane, here: sides.lane, read: laneFromBody, body: laneBody, said: 'the lane with no review' },
  ] as const
  for (const { name, here, read, body, said } of standing) {
    const status = trusted.get(name)
    const described = status ? parseForgeDescription(status.description) : undefined
    const kept = described && !ahead(name, described.at) ? described : undefined
    const there = kept && status ? read(kept.body, sides.repo, kept.at, status.creator) : undefined
    const side = newer(here?.at, there?.at)
    if (side === 'import' && there) out[name] = there
    if (side === 'post' && here) {
      const description = forgeDescription(here.at, body(here))
      if (description) out.posts.push({ name, state: 'success', description })
      else out.unposted.push('github: ' + said + ' of ' + sides.repo + ' is too long for the forge (' + FORGE.description_max + ' characters): the other machine does not see it')
    }
  }
  return out
}
