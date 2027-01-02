// hooks/lots-core.ts
// The pure half of the list of ready lots: a lot's file, where each lot stands
// by its branch and its pull request, the choice of the next one, and the text
// said of them. What a person or an agent writes is what nobody else knows (the
// aim, the files, what it waits on, what ends it); everything else is read from
// the forge, so the list cannot lag behind the work.

// The branch of the repository that holds the list: a history of its own, one
// file a lot, so no checkout, no pull request and no CI goes through it.
export const LIST_BRANCH = 'agents/lots'
export const LIST_DIR = 'lots'

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

/** The repository that holds the list when the project's `.implement.json` names one (`"lots": "owner/name"`), '' when it names none. */
export function homeOf(implementJson: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(implementJson)
  } catch {
    return ''
  }
  const home = typeof parsed === 'object' && parsed !== null && 'lots' in parsed ? parsed.lots : undefined
  if (home === undefined) return ''
  // A name that cannot be read is no reason to write the lots where they were not meant to go.
  if (typeof home !== 'string' || !REPOSITORY.test(home)) throw new Error('.implement.json: "lots" names the repository that holds the list, as owner/name')
  return home
}

// A delivery under way is silent 47 minutes at most in 99 cases of 100 (1 201 gaps
// between commits, 60 merged pull requests, 2027-01-02); those left aside were silent
// for 219 minutes or more.
export const SILENT_MS = 90 * 60_000

export type Lot = {
  name: string
  title: string
  files: readonly string[]
  after: readonly string[]
  branch: string
  on: string          // the machine it needs, '' for any
  done: string        // the sentence that says it is finished
  by: string          // the session that holds it, '' when free
  at: string          // since when, ISO
  added: string       // when it entered the list, ISO: its place in the order
  brief: string
}

export type Pull = {
  number: number
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  isDraft: boolean
  checks: string | null
  merge: string       // mergeStateStatus
  isConflicting: boolean
  at: string
  branch?: string     // its branch, when it is not the lot's own: the pull request that carries it
  carriedBy?: number  // closed unmerged, the pull request its closing words name
}

// What the forge says of a lot: its branch's last commit, its newest pull request.
export type Seen = { branchAt: string | null; pull: Pull | null }

// free: to take. waits: another lot comes first. taken: held, nothing open yet.
// checks: open, its checks running, or still a draft. correct: a check fails or it
// conflicts. merge: nothing is left but the merge. merged: out of the list at the next write.
export type Place = 'free' | 'waits' | 'taken' | 'checks' | 'correct' | 'merge' | 'merged'

export type Standing = { lot: Lot; seen: Seen; place: Place; isFree: boolean; silentMs: number; lastMs: number }

const NAME = /^[a-z0-9][a-z0-9-]{0,49}$/
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/

const oneLine = (value: unknown): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
const listIn = (value: unknown): string[] =>
  (Array.isArray(value) ? value.map(oneLine) : oneLine(value).split(',').map(part => part.trim())).filter(part => part !== '')

export function parseLot(name: string, text: string): Lot {
  const [, head = '', brief = text] = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n')) ?? []
  const fields: Record<string, string> = {}
  for (const line of head.split('\n')) {
    const at = line.indexOf(':')
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return {
    name,
    title: fields['title'] || name,
    files: listIn(fields['files']),
    after: listIn(fields['after']),
    branch: fields['branch'] && BRANCH.test(fields['branch']) ? fields['branch'] : `feat/${name}`,
    on: fields['on'] ?? '',
    done: fields['done'] ?? '',
    by: fields['by'] ?? '',
    at: fields['at'] ?? '',
    added: fields['added'] ?? '',
    brief: brief.trim(),
  }
}

export function lotText(lot: Lot): string {
  const fields: [string, string][] = [
    ['title', lot.title], ['files', lot.files.join(', ')], ['after', lot.after.join(', ')], ['branch', lot.branch],
    ['on', lot.on], ['done', lot.done], ['by', lot.by], ['at', lot.at], ['added', lot.added],
  ]
  return `---\n${fields.filter(([, value]) => value !== '').map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n\n${lot.brief}\n`
}

/** The lots an `add` names, or what one of them lacks. `held` are those of the list. */
export function lotsGiven(given: unknown, held: readonly Lot[], now: string, here: string): { lots: Lot[] } | { error: string } {
  const items = Array.isArray(given) ? given : []
  if (items.length === 0) return { error: 'add takes "lots": a list of {name, title, files, done, brief}, with after, branch and on when they apply' }
  const lots: Lot[] = []
  for (const [index, item] of items.entries()) {
    const fields: Readonly<Record<string, unknown>> = typeof item === 'object' && item !== null ? { ...item } : {}
    const name = oneLine(fields['name'])
    if (!NAME.test(name)) return { error: `"${name}" is no lot name: lower case letters, digits and dashes, 50 at most` }
    const before = held.find(lot => lot.name === name)
    const title = oneLine(fields['title']) || before?.title || ''
    const done = oneLine(fields['done']) || before?.done || ''
    const brief = typeof fields['brief'] === 'string' && fields['brief'].trim() !== '' ? fields['brief'].trim() : before?.brief ?? ''
    if (title === '' || brief === '') return { error: `${name}: a lot has a title and a brief its taker can start from` }
    if (done === '') return { error: `${name}: "done" is missing, the sentence that says when it is finished` }
    const branch = oneLine(fields['branch']) || before?.branch || `feat/${name}`
    if (!BRANCH.test(branch) || branch.includes('..')) return { error: `${name}: "${branch}" is no branch name` }
    const on = oneLine(fields['on']) || before?.on || ''
    lots.push({
      name, title, done, brief, branch,
      files: 'files' in fields ? listIn(fields['files']) : before?.files ?? [],
      after: 'after' in fields ? listIn(fields['after']) : before?.after ?? [],
      on: on === 'here' ? here : on,
      by: before?.by ?? '', at: before?.at ?? '',
      added: before?.added || new Date(Date.parse(now) + index).toISOString(),
    })
  }
  const names = lots.map(lot => lot.name)
  const all = [...held.filter(lot => !names.includes(lot.name)), ...lots]
  for (const lot of lots) {
    if (names.filter(name => name === lot.name).length > 1) return { error: `${lot.name} is given twice` }
    const unknown = lot.after.find(name => !all.some(other => other.name === name))
    if (unknown !== undefined) return { error: `${lot.name} waits on "${unknown}", which is not in the list: a merged lot leaves it, so drop it from "after"` }
    const twin = all.find(other => other.name !== lot.name && other.branch === lot.branch)
    if (twin) return { error: `${lot.name} and ${twin.name} name the same branch, ${lot.branch}` }
    if (waitsOnItself(lot, all)) return { error: `${lot.name} ends up waiting on itself` }
  }
  return { lots }
}

function waitsOnItself(lot: Lot, all: readonly Lot[]): boolean {
  const seen = new Set<string>()
  const next = [...lot.after]
  while (next.length > 0) {
    const name = next.pop()!
    if (name === lot.name) return true
    if (seen.has(name)) continue
    seen.add(name)
    next.push(...all.find(other => other.name === name)?.after ?? [])
  }
  return false
}

// How close to the closing a comment says why: the two are one gesture, a second apart.
const CLOSING_MS = 5 * 60_000

/**
 * The pull request that carries a closed one: the first its closing comment names, as « Carried by #12 » or « Replaced by
 * owner/name#12 ». Lots joined for one run of the checks are closed so, and on 2027-01-02 four of them, finished, were said
 * silent for three hours, those that waited on them held for good.
 */
export function carrierIn(repo: string, number: number, closedAt: string, comment: { body: string; at: string } | null): number | undefined {
  if (comment === null || !(Math.abs(Date.parse(comment.at) - Date.parse(closedAt)) <= CLOSING_MS)) return undefined
  const [owner, name] = repo.toLowerCase().split('/')
  for (const [, theirs, other, digits] of comment.body.matchAll(/(?:(?:([\w.-]+)\/)?([\w.-]+))?#(\d+)\b/g)) {
    if ((theirs !== undefined && theirs.toLowerCase() !== owner) || (other !== undefined && other.toLowerCase() !== name)) continue
    if (Number(digits) !== number) return Number(digits)
  }
  return undefined
}

// A failing line of a run since replaced leaves the rollup red on a pull request the forge calls
// clean, so the forge's own word on the merge is read first.
function pullPlace(pull: Pull): Place {
  const isClean = pull.merge === 'CLEAN' || pull.merge === 'HAS_HOOKS'
  if (pull.isConflicting) return 'correct'
  if (isClean) return pull.isDraft ? 'checks' : 'merge'
  return pull.checks === 'FAILURE' || pull.checks === 'ERROR' ? 'correct' : 'checks'
}

export function standings(lots: readonly Lot[], seen: Readonly<Record<string, Seen>>, now: number): Standing[] {
  const sightOf = (lot: Lot): Seen => seen[lot.name] ?? { branchAt: null, pull: null }
  const isMerged = (lot: Lot): boolean => sightOf(lot).pull?.state === 'MERGED'
  return [...lots].sort((a, b) => a.added.localeCompare(b.added) || a.name.localeCompare(b.name)).map(lot => {
    const sight = sightOf(lot)
    const open = sight.pull?.state === 'OPEN' ? sight.pull : null
    const waits = lot.after.some(name => { const other = lots.find(one => one.name === name); return other !== undefined && !isMerged(other) })
    const place: Place = isMerged(lot) ? 'merged' : open ? pullPlace(open) : lot.by !== '' ? 'taken' : waits ? 'waits' : 'free'
    const signs = [lot.by === '' ? '' : lot.at, sight.branchAt ?? '', open?.at ?? ''].map(sign => Date.parse(sign)).filter(Number.isFinite)
    const lastMs = signs.length > 0 ? Math.max(0, now - Math.max(...signs)) : 0
    const isHeld = place === 'taken' || place === 'checks' || place === 'correct'
    return {
      lot, seen: sight, place, lastMs,
      isFree: place === 'free' || (lot.by === '' && (place === 'correct' || place === 'checks')),
      silentMs: isHeld && lot.by !== '' && lastMs > SILENT_MS ? lastMs : 0,
    }
  })
}

// The lots under way that name a file of this one. A directory holds the files under it.
export function sharing(lot: Lot, all: readonly Standing[]): Standing[] {
  const clean = (path: string): string => path.toLowerCase().replace(/[/*]+$/, '')
  const touch = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
  return all.filter(one => one.lot.name !== lot.name && ['taken', 'checks', 'correct', 'merge'].includes(one.place)
    && one.lot.files.some(theirs => lot.files.some(ours => touch(clean(ours), clean(theirs)))))
}

const isFor = (lot: Lot, here: string): boolean => lot.on === '' || lot.on.toLowerCase() === here.toLowerCase()

// The lots a session has at work when it says no number: its own, and one an agent does beside it. On the night of
// 2027-01-02 two sessions told in writing to hand parts to agents launched none but reviewers, on cores that were free.
export const AT_ONCE = 2
export const AT_ONCE_MAX = 6

// The lot the tool itself hands when fewer are free than there are sessions at work. Said as a sentence only, it was not
// done: on 2027-01-02 ten lots were all taken within the hour, and each taker told of it went on with its own work.
export const NEXT_LOTS = 'next-lots'

/** The sessions that hold work, those whose pull request only waits for its merge left aside. */
const sessionsOf = (all: readonly Standing[]): number =>
  new Set(all.filter(one => one.place !== 'merge' && one.place !== 'merged' && one.lot.by !== '').map(one => one.lot.by)).size

const freeOf = (all: readonly Standing[]): number => all.filter(one => one.isFree && one.lot.name !== NEXT_LOTS).length

/** Whether the next session to end its work may find nothing to take. */
export const isShort = (all: readonly Standing[]): boolean => freeOf(all) < Math.max(1, sessionsOf(all))

/** The lot that prepares the others, for `by`, null when the list has enough or someone already prepares them. */
export function preparing(all: readonly Standing[], by: string, now: string): Lot | null {
  if (!isShort(all) || all.some(one => one.lot.name === NEXT_LOTS && one.place !== 'merged')) return null
  return {
    name: NEXT_LOTS, title: 'Prepare the next lots', files: [], after: [], branch: 'agents/next-lots', on: '', by, at: now, added: now,
    done: 'the list holds as many free lots as there are sessions at work, or everything worth doing is in it',
    brief: [
      'Whoever ends a lot must find another. Read the list, then add lots with add, from these places and in this order:',
      '1. what the operator asked and is still owed;',
      '2. defects seen in use, or left by the work under way;',
      '3. what the project\'s own plan puts next.',
      'Invent nothing: a lot names where it comes from. Each touches files no other lot touches, and says what its taker needs and when it is finished.',
      'This lot leaves the list by itself once enough are free. When nothing more is worth doing, close it with done and say so.',
    ].join('\n'),
  }
}

/** What `self` still has to write: a lot whose pull request waits on its checks or its merge leaves its taker free. */
export const atWork = (all: readonly Standing[], self: string): Standing[] =>
  all.filter(one => one.lot.by === self && one.lot.name !== NEXT_LOTS && (one.place === 'taken' || one.place === 'correct'))

/** The lots that bring `self` to `count` at work. Past the first, none that shares a file with the work under way: two at once must not meet. */
export function nextLots(all: readonly Standing[], here: string, self: string, count: number): Standing[] {
  const picked: Standing[] = []
  let now = all
  while (atWork(all, self).length + picked.length < count) {
    const one = nextLot(now, here)
    if (one === null || ((picked.length > 0 || atWork(all, self).length > 0) && one.place === 'free' && sharing(one.lot, now).length > 0)) break
    picked.push(one)
    now = now.map(other => other === one ? { ...one, lot: { ...one.lot, by: self }, place: one.place === 'free' ? 'taken' : one.place, isFree: false } : other)
  }
  return picked
}

/** The next lot for this machine: work left without anyone first, then one that shares no file with the work under way. */
export function nextLot(all: readonly Standing[], here: string): Standing | null {
  const free = all.filter(one => one.isFree && isFor(one.lot, here))
  return free.find(one => one.place !== 'free') ?? free.find(one => sharing(one.lot, all).length === 0) ?? free[0] ?? null
}

export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h ${String(minutes % 60).padStart(2, '0')}` : `${Math.floor(hours / 24)} days`
}

const pullName = (repo: string, pull: Pull): string => `${repo.split('/')[1]}#${pull.number}`

function lineOf(one: Standing, all: readonly Standing[], repo: string): string {
  const { lot, seen, place } = one
  const pull = seen.pull
  const parts = [`- ${lot.name}: ${lot.title}`]
  if (place === 'waits') parts.push(`after ${lot.after.filter(name => all.some(other => other.lot.name === name && other.place !== 'merged')).join(', ')}`)
  if (pull?.state === 'OPEN') parts.push(pullName(repo, pull))
  if (place === 'correct' && pull) parts.push(pull.isConflicting ? 'conflicts with its base' : 'a check fails')
  if (place === 'checks' && pull) parts.push(pull.isDraft ? 'draft' : 'its checks are not all green yet')
  if (lot.by !== '') parts.push(lot.by)
  else if (place === 'correct' || place === 'checks') parts.push('nobody holds it')
  if (place === 'merge') parts.push(`green, its last change ${ago(one.lastMs)} ago`)
  else if (one.silentMs > 0) parts.push(`SILENT for ${ago(one.silentMs)}`)
  else if (lot.by !== '') parts.push(`last sign ${ago(one.lastMs)} ago`)
  if (one.isFree) {
    if (lot.on !== '') parts.push(`on ${lot.on}`)
    if (lot.files.length > 0) parts.push(`files: ${lot.files.join(', ')}`)
    const near = sharing(lot, all)
    if (near.length > 0) parts.push(`shares files with ${near.map(other => other.lot.name).join(', ')}`)
  }
  return parts.join(' | ')
}

// Fewer free lots than sessions at work: the next one to end finds nothing.
function fewFree(live: readonly Standing[]): string {
  if (!isShort(live)) return ''
  const preparer = live.find(one => one.lot.name === NEXT_LOTS)?.lot.by
  const how = preparer ? `${preparer} prepares the next ones.` : 'the next ones are to prepare now, with add.'
  return freeOf(live) === 0 ? `No lot is free: ${how}` : `${freeOf(live)} free for ${sessionsOf(live)} sessions at work: ${how}`
}

export function listText(repo: string, all: readonly Standing[]): string {
  const live = all.filter(one => one.place !== 'merged')
  if (live.length === 0) return `${repo}: no lot in the list. Prepare the next ones with add.`
  const groups: [string, Standing[]][] = [
    ['FINISHED, TO MERGE', live.filter(one => one.place === 'merge')],
    ['FREE, TO TAKE', live.filter(one => one.isFree)],
    ['TO CORRECT', live.filter(one => one.place === 'correct' && !one.isFree)],
    ['UNDER WAY', live.filter(one => (one.place === 'taken' || one.place === 'checks') && !one.isFree)],
    ['AFTER ANOTHER', live.filter(one => one.place === 'waits')],
  ]
  const drawn = groups.filter(([, ones]) => ones.length > 0).map(([title, ones]) => `${title} (${ones.length})\n${ones.map(one => lineOf(one, all, repo)).join('\n')}`)
  const notes = [
    live.some(one => one.silentMs > 0) ? 'SILENT: no commit and no change of its pull request. Ask its session; if it runs no more, "back" frees the lot for another.' : '',
    fewFree(live),
  ].filter(note => note !== '')
  return [repo, ...drawn, ...notes].join('\n\n')
}

/** What the taker reads: everything it needs to start, and what comes after. */
export function takenText(repo: string, one: Standing, all: readonly Standing[], base: string): string {
  const { lot, seen } = one
  const pull = seen.pull?.state === 'OPEN' ? seen.pull : null
  const before = all.filter(other => lot.after.includes(other.lot.name) && other.place !== 'merged')
  const near = sharing(lot, all)
  const branchOf = (other: Standing): string => (other.seen.pull?.state === 'OPEN' ? other.seen.pull.branch : undefined) ?? other.lot.branch
  const isStarted = (other: Standing): boolean => other.seen.branchAt !== null || other.seen.pull?.state === 'OPEN'
  if (lot.name === NEXT_LOTS) return `${lot.name} is yours: ${lot.title}.\nFinished when: ${lot.done}\n\n${lot.brief}`
  const lines = [
    `${lot.name} is yours: ${lot.title}`,
    pull ? `${pullName(repo, pull)} is open on ${branchOf(one)}${pull.branch ? ', with other lots' : ''}: finish it.`
      : seen.branchAt ? `${lot.branch} already holds work: go on from it.`
        : `Branch: ${lot.branch}, from ${before.filter(isStarted).map(branchOf)[0] ?? base}.`,
    before.length > 0 ? `Not merged yet: ${before.map(other => isStarted(other) ? other.lot.name : `${other.lot.name}, not started`).join('; ')}.` : null,
    lot.files.length > 0 ? `Files: ${lot.files.join(', ')}` : null,
    near.length > 0 ? `Files shared with ${near.map(other => `${other.lot.name} (${other.lot.by || 'nobody'})`).join(', ')}: agree with that session, the second to merge takes the base in.` : null,
    `Finished when: ${lot.done}`,
    '',
    lot.brief,
  ]
  return lines.filter(line => line !== null).join('\n')
}

/** What follows the briefs: who does which, what comes next, and what stands in the way of the merge. */
export function afterTaking(merge: string, left: number): string {
  return [
    left > 1 ? 'Do one of these yourself. Each other one is an agent\'s, implement:coder in the background, its text the prompt, unless one already has it.' : null,
    'A lot\'s state is read from its branch and its pull request: write it nowhere. Call take again as soon as a pull request is open, without waiting for its checks. A lot that ends with no pull request is closed with done and its result.',
    merge === '' ? null : merge,
  ].filter(line => line !== null).join('\n')
}

// The agents the tool launches itself. Asked in words, it was not done: on 2027-01-02 a lot taken for an agent at 12:14 had
// none at 12:50, and five free lots waited for a session to end its own.
const CODER = 'implement:coder'
const REVIEWER = 'implement:reviewer'

export type Launch = { lot: string; subagentType: string; description: string; prompt: string }

/** Those of the lots just taken that an agent does: all but the session's own one, and the preparation of the next. */
export function forAgents(taken: readonly Standing[], heldBefore: number, count: number): Standing[] {
  const lots = taken.filter(one => one.lot.name !== NEXT_LOTS)
  return [...(count === 1 ? [] : lots.slice(heldBefore > 0 ? 0 : 1)), ...taken.filter(one => one.lot.name === NEXT_LOTS)]
}

export function launchOf(repo: string, one: Standing, all: readonly Standing[], base: string, self: string): Launch {
  return {
    lot: one.lot.name, subagentType: one.lot.name === NEXT_LOTS ? 'general-purpose' : CODER, description: one.lot.title.slice(0, 60),
    prompt: `${takenText(repo, one, all, base)}\n\nThe lot is already taken, by ${self}, who launched you and reads your report: take no other.`,
  }
}

/** What the session reads of a lot an agent has: its text only when the launch was refused. */
export const launchedText = (launch: Launch, agent: string, refusal: string | null): string => refusal === null
  ? `${launch.lot} is at work: an agent${agent && ` (${agent})`} was launched on it, in the background. Leave it to that agent; its report reaches you.`
  : `${launch.lot} is yours and has no agent, the launch was refused (${refusal}): launch one on it, or do it.\n\n${launch.prompt}`

/** The agents that write, or prepare: a reviewer leaves the place of one free. */
export const working = (agents: readonly { readonly type: string; readonly status: string }[]): number =>
  agents.filter(one => one.type !== REVIEWER && ['pending', 'running', 'waiting'].includes(one.status)).length

/** Whether the machine has a core for one more, from the cores' count and `uptime`; true when it cannot be read. */
export function hasRoom(told: string): boolean {
  const cores = Number(/^\s*(\d+)/.exec(told)?.[1])
  const load = /load averages?:\s*(\d+)[.,](\d+)/.exec(told)
  return !(cores > 0) || load === null || Number(`${load[1]}.${load[2]}`) < cores
}

// How often a session's free hands are looked at, at the end of its commands.
export const LOOK_MS = 10 * 60_000
