// The ready guard's pure decisions: which command is an act, which push moves
// which branch, and what a pull request misses at its head.
import { expect, test } from 'claude-code/testing'
import {
  COMPUTING_ITEM, askedCiUndraft, bashActs, bashPushes, ciOnlyMissing, ciUndraft, gateUndraft, createdPr, gateReadyLine, lightExcuses, missingItems, namesHead, onlyAbsentRecords, parseGate, parseHeadRead, reviewAccepted, pushOf, toolAct,
  recordKindFor, producerSlug, kindRefusal, autoMergeRefusal, notReadyRefusal, labelMove, stackedCi, supersedes, outsideMethod,
  type Gate, type RecordFile,
} from './ready.ts'
import { acceptanceDetail, producersOf } from '../core/pr-record.ts'
import { trialDrawn } from '../core/readiness.ts'

const HEAD = '0123456789abcdef0123456789abcdef01234567'
const OTHER = 'fedcba9876543210fedcba9876543210fedcba98'

function gate(over: Partial<Gate> = {}, ci: Partial<Gate['ci']> = {}): Gate {
  return {
    repo: 'acme/thing', pr: 12, state: 'open', draft: false, head: HEAD, labels: ['Not Ready'],
    ci: { result: 'SUCCESS', failed: [], running: 0, skipped: [], total: 1, ...ci },
    ...over,
  }
}

function record(kind: string, result: string, at = '2026-11-01T10:00:00Z', over: Record<string, unknown> = {}): RecordFile {
  const stamp = at.replace(/[-:]/g, '')
  const body = { v: 1, repo: 'acme/thing', pr: 12, head: HEAD, kind, result, producer: 'p-' + kind, detail: '', session: '', at, ...over }
  return { name: kind + '.' + stamp + '.p-' + kind + '.json', text: JSON.stringify(body) }
}

const ALL = [record('review', 'pass'), record('norms', 'pass'), record('e2e', 'pass')]

test('the three at the head leave nothing missing', () => {
  expect(missingItems(gate(), ALL)).toEqual([])
})

// Norms is on demand: no norms record at the head is not missing, a failed one still is (below).
test('a pull request with no norms record at its head is ready on the rest', () => {
  expect(missingItems(gate(), ALL.filter((r) => !r.name.startsWith('norms')))).toEqual([])
})

test('each missing condition is named alone', () => {
  expect(missingItems(gate(), ALL.filter((r) => !r.name.startsWith('review')))).toEqual(['review: no record at 0123456'])
  expect(missingItems(gate(), ALL.filter((r) => !r.name.startsWith('e2e')))).toEqual(['e2e: no record at 0123456'])
  expect(missingItems(gate({}, { result: 'FAILURE', failed: ['lint', 'test'] }), ALL)).toEqual(['CI failed: lint, test'])
  expect(missingItems(gate({}, { result: 'PENDING', running: 1 }), ALL)).toEqual(['CI still running'])
})

test('a missing list is only absent records when every item names a record absent at the head', () => {
  const none = missingItems(gate(), [])
  expect(none).toEqual(['review: no record at 0123456', 'e2e: no record at 0123456'])
  expect(onlyAbsentRecords(none)).toBe(true)
  // A stacked pull request with neither its tests record nor its checks green: its CI is not green, which refuses.
  const stacked = missingItems(gate({ stacked: true, base: 'feat-a' }, { result: 'PENDING', running: 1 }), ALL)
  expect(stacked.length).toBe(1)
  expect(stacked[0]).toStartWith('tests: no record at 0123456')
  expect(onlyAbsentRecords(stacked)).toBe(false)
  // Nothing missing is no absent record; CI, a record that failed, an unreadable one and a closed pull request are not either.
  expect(onlyAbsentRecords([])).toBe(false)
  expect(onlyAbsentRecords(missingItems(gate({}, { result: 'FAILURE', failed: ['lint'] }), []))).toBe(false)
  expect(onlyAbsentRecords(missingItems(gate({}, { result: 'PENDING', running: 1 }), []))).toBe(false)
  expect(onlyAbsentRecords(missingItems(gate(), [record('review', 'fail')]))).toBe(false)
  expect(onlyAbsentRecords(missingItems(gate(), [{ name: 'review.x.json', text: 'not json' }]))).toBe(false)
  expect(onlyAbsentRecords(missingItems(gate({ state: 'closed' }), []))).toBe(false)
})

test('a later fail overrides an earlier pass, and names its producer and detail', () => {
  const files = [...ALL, record('norms', 'fail', '2026-11-01T11:00:00Z', { producer: 'norms', detail: '2 findings open' })]
  expect(missingItems(gate(), files)).toEqual(['norms: fail at 0123456 by norms, 2 findings open'])
  const back = [...files, record('norms', 'pass', '2026-11-01T12:00:00Z')]
  expect(missingItems(gate(), back)).toEqual([])
})

test('an e2e waiver is accepted, a waived review is not', () => {
  const waived = [record('review', 'pass'), record('norms', 'pass'), record('e2e', 'waived', undefined, { detail: 'waived 2026-11-02' })]
  expect(missingItems(gate(), waived)).toEqual([])
  const review = [record('review', 'waived'), record('norms', 'pass'), record('e2e', 'pass')]
  expect(missingItems(gate(), review)).toEqual(['review: waived at 0123456 by p-review'])
})

// A failed review, then the orchestrator's acceptance with the points it set aside, with norms and E2E passed.
const FAILED = record('review', 'fail', '2026-11-01T11:00:00Z', { producer: 'pr-review', detail: '2 Important' })
const SET_ASIDE = acceptanceDetail([{ point: 'a.ts:3', reason: 'out of scope' }])
const accepted = (at = '2026-11-01T12:00:00Z') => record('review', 'accepted', at, { producer: 'orchestrator', detail: SET_ASIDE })
const PASSED_OTHERS = [record('norms', 'pass'), record('e2e', 'pass')]

test('the orchestrator\'s acceptance passes the review over a failed one or on its own, and the gate names it', () => {
  for (const files of [[FAILED, accepted(), ...PASSED_OTHERS], [accepted(), ...PASSED_OTHERS]]) {
    expect(missingItems(gate(), files)).toEqual([])
    expect(reviewAccepted(gate(), files)).toBe(SET_ASIDE)
  }
  expect(gateReadyLine('acme/thing', 12, HEAD, SET_ASIDE))
    .toBe('github: acme/thing#12 Ready at 0123456: review accepted by the orchestrator (' + SET_ASIDE
      + '), passed E2E and green CI hold at its head.')
  expect(reviewAccepted(gate(), ALL)).toBeUndefined()
})

test('a later failed review overrides an acceptance', () => {
  const later = [accepted(), record('review', 'fail', '2026-11-01T13:00:00Z'), ...PASSED_OTHERS]
  expect(missingItems(gate(), later)[0]).toContain('review: fail at 0123456')
  expect(reviewAccepted(gate(), later)).toBeUndefined()
})

test('a record of another head, repository or pull request is skipped and named', () => {
  const files = [
    record('review', 'pass', undefined, { head: OTHER }), record('norms', 'pass'), record('e2e', 'pass'),
  ]
  expect(missingItems(gate(), files)).toEqual(['review: no record at 0123456', 'unreadable record ' + files[0]?.name])
  const pr = [record('review', 'pass', undefined, { pr: 13 }), record('norms', 'pass'), record('e2e', 'pass')]
  expect(missingItems(gate(), pr)[1]).toBe('unreadable record ' + pr[0]?.name)
  const repo = [record('review', 'pass', undefined, { repo: 'acme/other' }), record('norms', 'pass'), record('e2e', 'pass')]
  expect(missingItems(gate(), repo)[1]).toBe('unreadable record ' + repo[0]?.name)
})

test('a file that does not parse, or names another kind than its file, is named', () => {
  const noE2e = ALL.filter((r) => !r.name.startsWith('e2e'))
  const files = [...noE2e, { name: 'review.20261101T120000Z.x.json', text: '{not json' }]
  expect(missingItems(gate(), files)).toEqual(['e2e: no record at 0123456', 'unreadable record review.20261101T120000Z.x.json'])
  const misnamed = { name: 'norms.20261101T120000Z.x.json', text: record('review', 'fail').text }
  expect(missingItems(gate(), [...noE2e, misnamed])).toEqual(['e2e: no record at 0123456', 'unreadable record norms.20261101T120000Z.x.json'])
})

test('an unreadable file beside the three accepted records does not block', () => {
  const bad = { name: 'review.20261101T120000Z.x.json', text: '{not json' }
  expect(missingItems(gate(), [...ALL, bad])).toEqual([])
})

test('an unreadable file is named when a kind is missing too', () => {
  const bad = { name: 'e2e.20261101T120000Z.x.json', text: '{not json' }
  const files = [...ALL.filter((r) => !r.name.startsWith('e2e')), bad]
  expect(missingItems(gate(), files)).toEqual(['e2e: no record at 0123456', 'unreadable record ' + bad.name])
  expect(notReadyRefusal('pr-merge', 'acme/thing', 12, HEAD, missingItems(gate(), files)))
    .toContain('Missing: e2e: no record at 0123456, unreadable record ' + bad.name + '.')
})

test('a commit that carries Claude or Anthropic attribution keeps the pull request from Ready, whoever holds the refusal', () => {
  const attribution = ['932493e (author, message)']
  expect(missingItems(gate({ attribution }), ALL)).toEqual(['AI attribution in commits: 932493e (author, message)'])
  expect(missingItems(gate({ attribution }), ALL, undefined, {}, [], 'gate')).toEqual(['AI attribution in commits: 932493e (author, message)'])
  expect(missingItems(gate({ attribution: [] }), ALL)).toEqual([])
})

test('an attribution does not hide a mergeability GitHub still computes', () => {
  const attribution = ['932493e (message)']
  expect(missingItems(gate({ attribution, mergeable: null, mergeable_state: 'unknown' }), ALL))
    .toEqual([COMPUTING_ITEM, 'AI attribution in commits: 932493e (message)'])
})

test('no check at all is not green: CI has not started', () => {
  expect(missingItems(gate({}, { result: 'PENDING', total: 0, running: 0 }), ALL)).toEqual(['CI still running'])
})

test('a head that conflicts with its base is not ready, and a mergeability GitHub is computing is named too', () => {
  expect(missingItems(gate({ mergeable: false, mergeable_state: 'dirty' }), ALL)).toEqual(['conflict with base'])
  expect(missingItems(gate({ mergeable: false, mergeable_state: 'dirty' }), ALL, undefined, {}, [], 'gate'))
    .toEqual(['conflict with base'])
  expect(missingItems(gate({ mergeable: null, mergeable_state: 'unknown' }), ALL))
    .toEqual(['mergeability unknown: GitHub is computing it, read again'])
  // A merge right after a push is not refused while GitHub computes it; a conflict still is.
  expect(missingItems(gate({ mergeable: null, mergeable_state: 'unknown' }), ALL, undefined, {}, [], 'gate')).toEqual([])
  expect(missingItems(gate({ mergeable: true, mergeable_state: 'clean' }), ALL)).toEqual([])
  expect(missingItems(gate({ mergeable: true, mergeable_state: 'behind' }), ALL)).toEqual([])
  // An absent field is not read at all: a gate answer without mergeability blocks nothing.
  expect(missingItems(gate(), ALL)).toEqual([])
})

test('a stacked pull request with a check running is not ready when its light CI is off or absent', () => {
  const stacked = gate({ stacked: true, base: 'feat-a' }, { result: 'PENDING', running: 2, total: 2 })
  // Light CI off: the running check alone is named.
  expect(missingItems(stacked, ALL, undefined, {}, [], undefined, 'off by the operator')).toEqual(['CI still running'])
  // A tests record passed, a check running: the running check still blocks.
  expect(missingItems(stacked, [...ALL, record('tests', 'pass')], undefined, {}, [], undefined, 'off')).toEqual(['CI still running'])
  // Light CI on: its tests record passed stands over a pending forge check.
  expect(missingItems(stacked, [...ALL, record('tests', 'pass', '2026-11-01T10:00:00Z', { producer: 'light-ci' })])).toEqual([])
  // A stacked pull request with no check at all stays ready on its review.
  expect(missingItems(gate({ stacked: true, base: 'feat-a' }, { result: 'PENDING', running: 0, total: 0 }), ALL, undefined, {}, [], undefined, 'off')).toEqual([])
  // A stacked pull request with its checks green is ready.
  expect(missingItems(gate({ stacked: true, base: 'feat-a' }, { result: 'SUCCESS', running: 0, total: 2 }), ALL, undefined, {}, [], undefined, 'off')).toEqual([])
  // A failed check blocks as before, and is named once.
  expect(missingItems(gate({ stacked: true, base: 'feat-a' }, { result: 'FAILURE', failed: ['lint'], running: 1, total: 2 }), ALL, undefined, {}, [], undefined, 'off'))
    .toEqual(['CI failed: lint'])
})

// His decision of 2026-12-01: a small correction leaves on its automatic tests alone, with no review and no check plan.
test('the light lane: with no check plan, a diff within the contract\'s lines is ready on its green CI alone', () => {
  const small = gate({ changed: 200 })
  const light = lightExcuses(false, small)
  expect(light).toEqual({ review: 'light lane: 200 changed lines outside tests, at most 200, and no check plan', e2e: 'light lane: 200 changed lines outside tests, at most 200, and no check plan' })
  expect(missingItems(small, [], undefined, light)).toEqual([])
  expect(gateReadyLine('acme/thing', 12, HEAD, undefined, light)).toContain('Ready at 0123456: no review needed (light lane: 200 changed lines outside tests, at most 200, and no check plan), no E2E needed (light lane')
  // Its CI is still owed, and a review that failed at the head still blocks.
  expect(missingItems(gate({ changed: 200 }, { result: 'PENDING', running: 1 }), [], undefined, light)).toEqual(['CI still running'])
  expect(missingItems(small, [record('review', 'fail')], undefined, light)).toEqual(['review: fail at 0123456 by p-review'])
  // A larger diff, a size unread, a check plan, or a repository with no CI: no light lane.
  expect(lightExcuses(false, gate({ changed: 201 }))).toEqual({})
  expect(lightExcuses(false, gate())).toEqual({})
  expect(lightExcuses(true, small)).toEqual({})
  // A feature is no small correction: with no plan its review and E2E are owed, whatever its size.
  for (const title of ['feat: filter items', 'feat(front): filter items', 'feat(front)!: filter items']) {
    expect(lightExcuses(false, gate({ changed: 107, title }))).toEqual({})
    expect(missingItems(gate({ changed: 107, title }), [], undefined, lightExcuses(false, gate({ changed: 107, title })))).toEqual(['review: no record at 0123456', 'e2e: no record at 0123456'])
  }
  expect(lightExcuses(false, gate({ changed: 107, title: 'fix(front): filter items' }))).not.toEqual({})
  expect(lightExcuses(false, gate({ changed: 3 }, { result: 'NONE', total: 0 }))).toEqual({})
})

// His B of 2026-12-16: for one week, half of the light lane's pull requests, drawn, owe one review.
test('the light-lane trial: a drawn pull request owes its review in the window, and none after it', () => {
  const inside = Date.parse('2026-12-17T00:00:00Z')
  const drawn = gate({ changed: 50, pr: 1 })
  expect(lightExcuses(false, drawn, undefined, inside)).toEqual({ e2e: 'light lane: 50 changed lines outside tests, at most 200, and no check plan; drawn for the trial, one review owed' })
  expect(missingItems(drawn, [], undefined, lightExcuses(false, drawn, undefined, inside))).toEqual(['review: no record at 0123456'])
  // Not drawn, or outside the window, or planned: the lane as it was.
  expect(Object.keys(lightExcuses(false, gate({ changed: 50, pr: 2 }), undefined, inside))).toEqual(['review', 'e2e'])
  expect(Object.keys(lightExcuses(false, drawn, undefined, Date.parse('2026-12-23T08:42:00Z')))).toEqual(['review', 'e2e'])
  expect(Object.keys(lightExcuses(false, drawn, undefined, Date.parse('2026-12-16T08:41:59Z')))).toEqual(['review', 'e2e'])
  expect(lightExcuses(true, drawn, undefined, inside)).toEqual({})
  // The draw is the pull request's alone: the same at every moment of the window and in any case of the name, and about half.
  expect(trialDrawn('ACME/Thing', 1, inside + 86_400_000)).toBe(trialDrawn('acme/thing', 1, inside))
  const share = Array.from({ length: 1000 }, (_, i) => trialDrawn('acme/thing', i + 1, inside)).filter(Boolean).length
  expect(share).toBeGreaterThan(450)
  expect(share).toBeLessThan(550)
})

test('a repository with no CI configured is ready on its other conditions, and the Ready line says so', () => {
  const none = gate({}, { result: 'NONE', total: 0, running: 0 })
  expect(missingItems(none, ALL)).toEqual([])
  expect(stackedCi(none, ALL)).toBe('no CI configured')
  expect(gateReadyLine('acme/thing', 12, HEAD, undefined, {}, [], stackedCi(none, ALL))).toContain('no CI configured hold')
  // A head no workflow of the repository starts on holds the same place, under its own name, and has no light lane.
  const unstarted = gate({}, { result: 'NONE', total: 0, running: 0, unstarted: true })
  expect(missingItems(unstarted, ALL)).toEqual([])
  expect(stackedCi(unstarted, ALL)).toBe('no workflow starts on this head')
  expect(missingItems(none, ALL.filter((r) => !r.name.startsWith('e2e')))).toEqual(['e2e: no record at 0123456'])
})

test('a read of the required checks that failed is named, not read as green or as running', () => {
  const unverified = ['rulesets of main: boom (HTTP 500)']
  expect(missingItems(gate({}, { result: 'PENDING', total: 1, running: 0, unverified }), ALL))
    .toEqual(['CI unverified: rulesets of main: boom (HTTP 500)'])
  expect(missingItems(gate({}, { result: 'PENDING', total: 2, running: 1, unverified }), ALL))
    .toEqual(['CI unverified: rulesets of main: boom (HTTP 500)', 'CI still running'])
})

test('a skipped check is not green, and says so', () => {
  expect(missingItems(gate({}, { result: 'PENDING', skipped: ['test'], running: 0 }), ALL)).toEqual(['CI did not run: test skipped'])
})

test('the gate\'s share leaves CI to GitHub, which holds it as a required check', () => {
  const red = gate({}, { result: 'FAILURE', failed: ['lint'] })
  expect(missingItems(red, ALL, undefined, {}, [], 'gate')).toEqual([])
  expect(missingItems(red, ALL, undefined, {}, [], 'github')).toEqual(['CI failed: lint'])
  const noReview = ALL.filter((r) => !r.name.startsWith('review'))
  expect(missingItems(red, noReview, undefined, {}, [], 'gate')).toEqual(['review: no record at 0123456'])
  expect(missingItems(red, noReview, undefined, {}, [], 'github')).toEqual(['CI failed: lint'])
  expect(missingItems(gate({ state: 'closed' }, { result: 'PENDING', running: 1 }), ALL, undefined, {}, [], 'gate')).toEqual(['the pull request is closed'])
})

test('a closed pull request and a moved head are named first', () => {
  expect(missingItems(gate({ state: 'closed' }), ALL)).toEqual(['the pull request is closed'])
  expect(missingItems(gate(), ALL, OTHER)).toEqual(['the head moved: ' + OTHER + ' given, ' + HEAD + ' on GitHub'])
  expect(missingItems(gate(), ALL, HEAD.toUpperCase())).toEqual([])
})

test('a sha naming the head by a prefix of 7 hex or more is accepted, a wrong or too short one is a moved head', () => {
  for (const given of [HEAD.slice(0, 7), HEAD.slice(0, 12), HEAD.slice(0, 39), HEAD.slice(0, 7).toUpperCase()]) {
    expect(missingItems(gate(), ALL, given)).toEqual([])
  }
  for (const given of [OTHER.slice(0, 7), HEAD.slice(0, 6), HEAD.slice(0, 6) + 'f', HEAD.slice(1, 8), HEAD + '0', 'zzzzzzz', OTHER]) {
    expect(missingItems(gate(), ALL, given)).toEqual(['the head moved: ' + given + ' given, ' + HEAD + ' on GitHub'])
  }
  expect(namesHead(HEAD, HEAD)).toBe(true)
  expect(namesHead(HEAD.slice(0, 7), HEAD)).toBe(true)
  expect(namesHead(HEAD.slice(0, 6), HEAD)).toBe(false)
})

test('pr-gate\'s answer is read, a malformed one throws', () => {
  expect(parseGate(JSON.stringify(gate())).head).toBe(HEAD)
  expect(() => parseGate('ok')).toThrow()
  expect(() => parseGate('{"head": "abc"}')).toThrow()
})

test('pr-gate --head-only\'s answer gives the head, the draft and the labels, a malformed one throws', () => {
  expect(parseHeadRead(JSON.stringify({ head: HEAD, draft: true, labels: ['Ready'] }))).toEqual({ head: HEAD, draft: true, labels: ['Ready'] })
  expect(parseHeadRead(JSON.stringify({ head: HEAD, labels: [] })).draft).toBe(false)
  expect(() => parseHeadRead('ok')).toThrow()
  expect(() => parseHeadRead(JSON.stringify({ head: 'abc', labels: [] }))).toThrow()
  expect(() => parseHeadRead(JSON.stringify({ head: HEAD }))).toThrow()
})

test('a CI undraft is a Not Ready pull request none of whose checks has passed yet', () => {
  expect(ciUndraft(gate({}, { result: 'PENDING', running: 1 }))).toBe(true)
  expect(ciUndraft(gate({}, { result: 'PENDING', skipped: ['test'] }))).toBe(true)
  expect(ciUndraft(gate({}, { result: 'FAILURE', failed: ['guard'] }))).toBe(true)
  expect(ciUndraft(gate({ labels: ['not ready'] }, { result: 'PENDING', running: 1 }))).toBe(true)
  expect(ciUndraft(gate())).toBe(false)
  expect(ciUndraft(gate({ labels: [] }, { result: 'PENDING', running: 1 }))).toBe(false)
  expect(ciUndraft(gate({ labels: ['Ready'] }, { result: 'PENDING', running: 1 }))).toBe(false)
  // A check of the head already passed: its CI ran, and a red one is no reason to leave draft.
  expect(ciUndraft(gate({}, { result: 'FAILURE', failed: ['test'], total: 2 }))).toBe(false)
  expect(ciUndraft(gate({}, { result: 'PENDING', running: 1, total: 2 }))).toBe(false)
})

test('an undraft for CI asked by a caller passes when checks passed on another event and every failure is the draft state\'s own', () => {
  // geonative-api#1984: its head is staging's, whose push runs passed; only wip-check fails, on the draft.
  expect(askedCiUndraft(gate({}, { result: 'FAILURE', failed: ['wip-check'], total: 4, draft_failed: true }))).toBe(true)
  expect(gateUndraft(gate({}, { result: 'FAILURE', failed: ['wip-check'], total: 4, draft_failed: true }))).toBe(false)
  expect(askedCiUndraft(gate({}, { result: 'FAILURE', failed: ['wip-check', 'test'], total: 4, draft_failed: false }))).toBe(false)
  expect(askedCiUndraft(gate({ labels: ['Ready'] }, { result: 'FAILURE', failed: ['wip-check'], total: 4, draft_failed: true }))).toBe(false)
  expect(askedCiUndraft(gate({}, { result: 'PENDING', running: 1 }))).toBe(true)
})

test('the gate undrafts by itself a draft none of whose checks ran, or whose failures are the draft state\'s own', () => {
  expect(gateUndraft(gate({}, { result: 'PENDING', total: 0 }))).toBe(true)
  expect(gateUndraft(gate({}, { result: 'PENDING', skipped: ['test'], total: 1 }))).toBe(true)
  expect(gateUndraft(gate({}, { result: 'FAILURE', failed: ['wip-check'], total: 1, draft_failed: true }))).toBe(true)
  // A check running: its CI runs. A failure of its own, a failure the engine did not read as the draft's, a check passed, a green CI, no CI at all, no label.
  expect(gateUndraft(gate({}, { result: 'PENDING', running: 1, total: 1 }))).toBe(false)
  expect(gateUndraft(gate({}, { result: 'FAILURE', failed: ['test'], total: 1 }))).toBe(false)
  expect(gateUndraft(gate({}, { result: 'FAILURE', failed: ['wip-check', 'test'], total: 2, draft_failed: false }))).toBe(false)
  expect(gateUndraft(gate({}, { result: 'FAILURE', failed: ['wip-check'], total: 2, draft_failed: true }))).toBe(false)
  expect(gateUndraft(gate({}, { result: 'PENDING', total: 0, unverified: ['required checks unread'] }))).toBe(false)
  expect(gateUndraft(gate())).toBe(false)
  expect(gateUndraft(gate({}, { result: 'NONE', total: 0 }))).toBe(false)
  // The Not Ready label is gateUndraft's own condition; a draft carrying neither label is read as Not Ready where the gate follows it (register.ts undraftForCi).
  expect(gateUndraft(gate({ labels: [] }, { result: 'PENDING', total: 0 }))).toBe(false)
})

test('a draft whose CI is skipped as a draft leaves draft, though another check of its head passed', () => {
  // torrent-mate#1233: an always() aggregator passes on a draft, the required jobs are skipped there.
  expect(gateUndraft(gate({}, { result: 'PENDING', skipped: ['test'], total: 3, draft_skipped: true }))).toBe(true)
})

test('what a pull request misses is CI alone when every item names CI', () => {
  expect(ciOnlyMissing(['CI failed: wip-check', 'CI still running'])).toBe(true)
  expect(ciOnlyMissing(['CI failed: wip-check', 'review: no record at 0123456'])).toBe(false)
  expect(ciOnlyMissing([])).toBe(false)
})

test('the Bash merges and undrafts are recognised with their repository and pull request', () => {
  expect(bashActs('gh pr merge 12 -R o/r --squash')).toEqual([{ kind: 'merge', name: 'gh pr merge', repo: 'o/r', pr: 12 }])
  expect(bashActs('gh pr merge https://github.com/o/r/pull/12')).toEqual([{ kind: 'merge', name: 'gh pr merge', repo: 'o/r', pr: 12 }])
  expect(bashActs('gh pr merge 12 --repo=o/r --auto --match-head-commit ' + HEAD))
    .toEqual([{ kind: 'merge', name: 'gh pr merge', repo: 'o/r', pr: 12, sha: HEAD }])
  expect(bashActs('gh -R github.com/o/r pr ready 3')).toEqual([{ kind: 'undraft', name: 'gh pr ready', repo: 'o/r', pr: 3 }])
  expect(bashActs('gh pr ready feat -R o/r')).toEqual([{ kind: 'undraft', name: 'gh pr ready', repo: 'o/r', branch: 'feat' }])
  expect(bashActs('gh pr ready')).toEqual([{ kind: 'undraft', name: 'gh pr ready' }])
  expect(bashActs('gh api -X PUT repos/o/r/pulls/12/merge')).toEqual([{ kind: 'merge', name: 'gh api', repo: 'o/r', pr: 12 }])
  expect(bashActs('gh api graphql -f query=\'mutation{mergePullRequest(input:{pullRequestId:"x"}){clientMutationId}}\''))
    .toEqual([{ kind: 'merge', name: 'gh api graphql', unnamed: true }])
  expect(bashActs('gh api graphql -f query=\'mutation{markPullRequestReadyForReview(input:{}){clientMutationId}}\'')[0]?.kind).toBe('undraft')
  expect(bashActs('gh api graphql -f query=\'mutation{enablePullRequestAutoMerge(input:{}){clientMutationId}}\'')[0]?.kind).toBe('merge')
  expect(bashActs('gh pr create -t t -b b')).toEqual([{ kind: 'create', name: 'gh pr create' }])
  expect(bashActs('gh pr create -d -t t -R o/r')).toEqual([{ kind: 'create-draft', name: 'gh pr create', repo: 'o/r' }])
  expect(bashActs('gh pr create --draft --label Ready')[0]?.kind).toBe('create-draft')
  expect(bashActs('gh pr ready 3 -R o/r --undo')).toEqual([{ kind: 'redraft', name: 'gh pr ready', repo: 'o/r', pr: 3 }])
})

test('a gh api merge whose pull request or repository is a shell expansion is an unreadable merge', () => {
  const unreadable = [{ kind: 'merge', name: 'gh api', unreadable: true }]
  for (const line of [
    'gh api repos/o/r/pulls/$PR/merge -X PUT',
    'gh api repos/o/r/pulls/${PR}/merge -X PUT',
    'gh api repos/$REPO/pulls/12/merge -X PUT',
    'gh api repos/o/r/pulls/$(gh pr list -q .[0].number)/merge -X POST',
    'gh api "repos/o/r/pulls/$(echo 12)/merge" -X POST',
    'gh api repos/o/r/pulls/$PR/merge -f merge_method=squash',
  ]) {
    expect(bashActs(line), line).toEqual(unreadable)
  }
  // A read, or another endpoint, is no merge.
  expect(bashActs('gh api repos/o/r/pulls/$PR/merge')).toEqual([])
  expect(bashActs('gh api repos/o/r/pulls/$PR/files -X POST')).toEqual([])
})

test('a merge or an undraft whose pull request is a command substitution is unreadable, never the current branch\'s', () => {
  const at = (kind: string, name: string, extra = {}) => [{ kind, name, repo: 'o/r', unreadable: true, ...extra }]
  expect(bashActs('gh pr merge $(gh pr list -q .[0].number) -R o/r')).toEqual(at('merge', 'gh pr merge'))
  expect(bashActs('gh pr merge `gh pr list -q .[0].number` -R o/r')).toEqual(at('merge', 'gh pr merge'))
  expect(bashActs('gh pr merge "$(cat number)" -R o/r')).toEqual(at('merge', 'gh pr merge', { branch: '' }))
  expect(bashActs('gh pr ready $(cat number) -R o/r')).toEqual(at('undraft', 'gh pr ready'))
  expect(bashActs('bash -c "gh pr merge \\$(cat number) -R o/r"')).toEqual(at('merge', 'gh pr merge'))
  // A substitution elsewhere in the line leaves a number the line shows readable.
  expect(bashActs('gh pr merge 12 -R o/r --body "$(cat body)"')).toEqual([{ kind: 'merge', name: 'gh pr merge', repo: 'o/r', pr: 12 }])
  expect(bashActs('gh pr merge -R o/r')).toEqual([{ kind: 'merge', name: 'gh pr merge', repo: 'o/r' }])
})

test('gh pr ready --undo is read as gh reads a boolean flag: =false leaves draft', () => {
  expect(bashActs('gh pr ready 3 -R o/r --undo')[0]?.kind).toBe('redraft')
  expect(bashActs('gh pr ready 3 -R o/r --undo=true')[0]?.kind).toBe('redraft')
  expect(bashActs('gh pr ready 3 -R o/r --undo=false')).toEqual([{ kind: 'undraft', name: 'gh pr ready', repo: 'o/r', pr: 3 }])
  expect(bashActs('gh pr ready 3 -R o/r --undo --undo=0')[0]?.kind).toBe('undraft')
})

test('a GraphQL query the line does not show is an unread act, on every spelling of the endpoint', () => {
  const opaque = [{ kind: 'undraft', name: 'gh api graphql', unnamed: true, opaque: true }]
  for (const line of [
    'gh api graphql -F query=@mutation.graphql',
    'gh api /graphql --input body.json',
    'gh api https://api.github.com/graphql -f query="$Q"',
    'gh api graphql -f query="mutation { ${OP} }"',
    'gh api graphql -f query="$(cat q.graphql)"',
    'gh api graphql -F owner=o',
  ]) {
    expect(bashActs(line), line).toEqual(opaque)
  }
  for (const endpoint of ['graphql', '/graphql', 'https://api.github.com/graphql']) {
    expect(bashActs('gh api ' + endpoint + ' -f query=\'mutation{markPullRequestReadyForReview(input:{}){clientMutationId}}\''), endpoint)
      .toEqual([{ kind: 'undraft', name: 'gh api graphql', unnamed: true }])
  }
  // A variable the query declares is GraphQL's, not the shell's: the query is read.
  expect(bashActs('gh api graphql -F id=x -f query=\'query($id: ID!){node(id: $id){id}}\'')).toEqual([])
})

test('a Ready label put by hand is no act, on any route: the gate alone decides readiness', () => {
  for (const line of [
    'gh pr edit 12 -R o/r --add-label Ready',
    'gh issue edit 12 -R o/r --add-label bug,ready',
    'gh api --method POST repos/o/r/issues/12/labels -f \'labels[]=Ready\'',
    'python3 /p/engine/gh.py --repo o/r label-add 12 Ready',
    'python3 /p/engine/gh.py --repo o/r pr-readiness 12 ready',
    'gh api -X PATCH repos/o/r/issues/12 -f \'labels[]=Ready\'',
    'gh api --method PATCH repos/o/r/pulls/12 -f labels=\'["Ready"]\'',
    'gh api -X PATCH https://api.github.com/repos/o/r/issues/12 -f \'labels[]=Ready\'',
    'gh api -X PATCH repos/o/r/issues/12 --input body.json',
    'gh api https://api.github.com/repos/o/r/issues/12/labels -f labels=\'["bug","Ready"]\'',
    'gh api repos/o/r/issues/12/labels --input labels.json',
  ]) {
    expect(bashActs(line), line).toEqual([])
  }
  expect(toolAct('pr-readiness', { pr: 3, state: 'ready' })).toBeUndefined()
  expect(toolAct('label-add', { pr: 3, label: ['bug', 'READY'] })).toBeUndefined()
})

test('the engine fed on stdin from Bash is an act of its own, its request unread', () => {
  expect(bashActs('printf %s "$REQ" | python3 /p/engine/gh.py --stdin-json'))
    .toEqual([{ kind: 'merge', name: 'gh.py --stdin-json', stdin: true }])
  expect(bashActs('python3 /p/engine/gh.py --repo o/r pr-merge 12 -- --stdin-json')[0]?.kind).toBe('merge')
})

test('gh pr create --draft=false and --draft=0 open a pull request out of draft, --draft=true and a bare --draft a draft', () => {
  expect(bashActs('gh pr create --draft=false -t t')).toEqual([{ kind: 'create', name: 'gh pr create' }])
  expect(bashActs('gh pr create --draft=0 -t t -R o/r')).toEqual([{ kind: 'create', name: 'gh pr create', repo: 'o/r' }])
  expect(bashActs('gh pr create --draft=true -t t')).toEqual([{ kind: 'create-draft', name: 'gh pr create' }])
  expect(bashActs('gh pr create --draft -t t')).toEqual([{ kind: 'create-draft', name: 'gh pr create' }])
})

test('what only looks like an act is none', () => {
  for (const line of [
    'gh pr merge 12 -R o/r --disable-auto',
    'git commit -m "run gh pr merge later"',
    'echo gh pr ready 3',
    'gh pr edit 12 -R o/r --add-label "Not Ready"',
    'gh pr edit 12 -R o/r --remove-label Ready',
    'gh pr edit 12 -R o/r --title Ready',
    'gh api repos/o/r/pulls/12/merge',
    'gh api -X POST repos/o/r/issues/12/labels -f labels[]=bug',
    'gh api graphql -f query=\'query{viewer{login}}\'',
    'gh pr view 12',
    'cat <<EOF\ngh pr merge 1\nEOF',
  ]) {
    expect(bashActs(line), line).toEqual([])
  }
})

test('a text quoting a gh.py act is no act', () => {
  for (const line of [
    'echo "python3 engine/gh.py pr-merge 12 --repo o/r"',
    'cat <<EOF\npython3 engine/gh.py pr-merge 12 --repo o/r\nEOF',
    'git commit -m "stop running python3 engine/gh.py pr-merge 12 twice"',
    'gh pr comment 3 -b "run python3 engine/gh.py pr-ready 12 --repo o/r later"',
    'printf %s "python3 engine/gh.py label-add 12 Ready" > note.txt',
  ]) {
    expect(bashActs(line), line).toEqual([])
  }
})

test('an act inside bash -c is recognised', () => {
  expect(bashActs('bash -c \'gh pr merge 1 -R o/r\'')).toEqual([{ kind: 'merge', name: 'gh pr merge', repo: 'o/r', pr: 1 }])
})

test('the tool\'s acts are recognised', () => {
  expect(toolAct('pr-ready', { pr: 3 })).toEqual({ kind: 'undraft', name: 'pr-ready', pr: 3 })
  expect(toolAct('pr-merge', { pr: 3, sha: HEAD })).toEqual({ kind: 'merge', name: 'pr-merge', pr: 3, sha: HEAD })
  expect(toolAct('pr-readiness', { pr: 3, state: 'not-ready' })).toBeUndefined()
  expect(toolAct('label-add', { pr: 3, label: ['bug'] })).toBeUndefined()
  expect(toolAct('pr-create', { title: 't', draft: false })?.kind).toBe('create')
  expect(toolAct('pr-create', { title: 't', draft: true })?.kind).toBe('create-draft')
  expect(toolAct('pr-draft', { pr: 3 })?.kind).toBe('redraft')
  expect(toolAct('pr-comment', { pr: 3, body: 'Ready' })).toBeUndefined()
})

test('a push names its remote and the branches it moves', () => {
  expect(pushOf(['git', 'push', 'origin', 'feat'])).toEqual({ remote: 'origin', branches: ['feat'] })
  expect(pushOf(['git', 'push', 'https://github.com/o/r.git', 'HEAD:feat'])).toEqual({ remote: 'https://github.com/o/r.git', branches: ['feat'] })
  expect(pushOf(['git', 'push', '-u', 'origin', '+a:refs/heads/b', 'c'])).toEqual({ remote: 'origin', branches: ['b', 'c'] })
  expect(pushOf(['git', 'push', 'origin', 'HEAD'])).toEqual({ remote: 'origin', branches: [], current: 'branch' })
  expect(pushOf(['git', 'push', 'origin'])).toEqual({ remote: 'origin', branches: [], current: 'branch' })
  expect(pushOf(['git', 'push'])).toEqual({ branches: [], current: 'upstream' })
  expect(pushOf(['git', 'push', 'origin', ':gone'])).toEqual({ remote: 'origin', branches: [] })
  expect(pushOf(['git', 'push', '--tags', 'origin'])?.unsure).toContain('--tags')
  expect(pushOf(['git', '-C', '/x', 'push', 'origin', 'feat'])?.unsure).toContain('another checkout')
  expect(pushOf(['git', 'commit', '-m', 'push'])).toBeUndefined()
  expect(bashPushes('cd /x && git push origin feat').moves).toBe(true)
  expect(bashPushes('git push origin feat').pushes.length).toBe(1)
})

test('a redirection after a push is neither its remote nor a branch it moves', () => {
  expect(bashPushes('git push 2>&1 | tail -1').pushes).toEqual([{ branches: [], current: 'upstream' }])
  expect(bashPushes('git push origin feat/x 2>&1').pushes).toEqual([{ remote: 'origin', branches: ['feat/x'] }])
  expect(bashPushes('git push -u origin HEAD 2>/dev/null').pushes).toEqual([{ remote: 'origin', branches: [], current: 'branch' }])
  expect(bashPushes('git push origin main >out.txt 2>&1').pushes).toEqual([{ remote: 'origin', branches: ['main'] }])
})

test('the pull request gh pr create printed is read from its URL', () => {
  expect(createdPr('https://github.com/o/r/pull/7\n')).toEqual({ repo: 'o/r', pr: 7 })
  expect(createdPr('Creating pull request\nhttps://github.com/o/r/pull/7')).toEqual({ repo: 'o/r', pr: 7 })
  expect(createdPr('nothing')).toBeUndefined()
})

test('each producer plugin writes only its own kind, every other caller E2E', () => {
  expect(recordKindFor('pr-review')).toBe('review')
  expect(recordKindFor('orchestrator')).toBe('review')
  expect(recordKindFor('norms')).toBe('norms')
  expect(recordKindFor('engine')).toBe('e2e')
  expect(producerSlug('engine')).toBe('session-e2e')
  expect(producerSlug('pr-review')).toBe('pr-review')
})

test('the records refusals name only the producers the record contract declares', () => {
  for (const kind of ['review', 'norms']) {
    for (const producer of producersOf(kind)) {
      expect(kindRefusal(kind, 'engine', 'e2e')).toContain(producer.plugin + ', ' + producer.tool)
    }
  }
  expect(kindRefusal('e2e', 'pr-review', 'review')).toBe('github: e2e records are written by their producer: pr-review writes review only.')
})

test('the refusals read as the guard documents them', () => {
  expect(notReadyRefusal('pr-merge', 'o/r', 12, HEAD, ['review: no record at 0123456', 'CI still running'])).toBe(
    'github: pr-merge refused on o/r#12 at 0123456: not ready. Missing: review: no record at 0123456, CI still running.'
    + ' What Ready needs is core\'s readiness contract (core/readiness.ts).')
  expect(autoMergeRefusal('o/r', 12)).toBe(
    'github: gh pr merge refused on o/r: this repository is not in auto-merge, so a merge needs the'
    + ' operator\'s explicit word. When they gave it, run mcp__github__gh pr-merge {"pr": 12} on o/r: it checks that'
    + ' the pull request is ready, then asks them in the conversation.')
})

test('the gate moves the label: Ready when the three hold, Not Ready back when Ready no longer holds', () => {
  expect(labelMove(gate(), [])).toBe('ready')
  expect(labelMove(gate({ labels: ['Ready'] }), [])).toBeUndefined()
  expect(labelMove(gate({ labels: ['Ready', 'Not Ready'] }), [])).toBe('ready')
  expect(labelMove(gate({ labels: [] }), [])).toBe('ready')
  expect(labelMove(gate({ labels: ['ready'] }), ['CI still running'])).toBe('not-ready')
  expect(labelMove(gate(), ['CI still running'])).toBeUndefined()
  // The reconciler's: a pull request carrying neither label gets Not Ready, one carrying it keeps it.
  expect(labelMove(gate({ labels: [] }), ['CI still running'])).toBeUndefined()
  expect(labelMove(gate({ labels: ['bug'] }), ['CI still running'], true)).toBe('not-ready')
  expect(labelMove(gate(), ['CI still running'], true)).toBeUndefined()
  expect(labelMove(gate({ state: 'closed', labels: [] }), ['the pull request is closed'], true)).toBeUndefined()
  // A draft is never put Ready, whatever it carries (speculoos#67: a Not Ready left on a draft), but for the act that leaves draft.
  expect(labelMove(gate({ draft: true }), [])).toBeUndefined()
  expect(labelMove(gate({ draft: true, labels: [] }), [])).toBeUndefined()
  expect(labelMove(gate({ draft: true }), [], false, true)).toBe('ready')
  expect(labelMove(gate({ draft: true, labels: ['Ready'] }), ['CI still running'])).toBe('not-ready')
  // A closed or merged pull request keeps its labels.
  expect(labelMove(gate({ state: 'merged' }), [])).toBeUndefined()
  expect(labelMove(gate({ state: 'closed', labels: ['Ready'] }), ['the pull request is closed'])).toBeUndefined()
})

// A check plan that requires norms keeps them as E2E is kept; with no plan, or a plan that does not, norms stay on demand.
test('a plan that requires norms makes a missing norms record missing', () => {
  const noNorms = ALL.filter((r) => !r.name.startsWith('norms'))
  expect(missingItems(gate(), noNorms, undefined, { required: ['norms'] })).toEqual(['norms: no record at 0123456'])
  expect(missingItems(gate(), noNorms, undefined, { required: ['e2e'] })).toEqual([])
})

test('with no plan nothing changes: norms on demand, E2E required', () => {
  expect(missingItems(gate(), [record('review', 'pass')], undefined, {})).toEqual(['e2e: no record at 0123456'])
})

// Two machines holding a pass and a fail of one second must read the same one, whatever order their files are read in.
test('two records of one kind dated the same second: the failure decides, in whatever order they are read', () => {
  const pass = { ...record('review', 'pass'), name: 'review.20261101T100000Z.p-a.json' }
  const fail = { ...record('review', 'fail'), name: 'review.20261101T100000Z.p-b.json' }
  expect(missingItems(gate(), [pass, fail, record('e2e', 'pass')])).toEqual(missingItems(gate(), [fail, pass, record('e2e', 'pass')]))
  expect(missingItems(gate(), [pass, fail, record('e2e', 'pass')])).not.toEqual([])
})

test('a record decides over another by its instant, then a failure, then the result\'s name; the same result decides nothing', () => {
  const at = '2026-11-01T10:00:00Z'
  const later = '2026-11-01T10:00:01Z'
  expect(supersedes({ at: later, result: 'pass' }, { at, result: 'fail' })).toBe(true)
  expect(supersedes({ at, result: 'fail' }, { at: later, result: 'pass' })).toBe(false)
  expect(supersedes({ at, result: 'fail' }, { at, result: 'pass' })).toBe(true)
  expect(supersedes({ at, result: 'pass' }, { at, result: 'fail' })).toBe(false)
  expect([supersedes({ at, result: 'pass' }, { at, result: 'waived' }), supersedes({ at, result: 'waived' }, { at, result: 'pass' })]).toEqual([false, true])
  expect(supersedes({ at, result: 'pass' }, { at, result: 'pass' })).toBe(false)
})

test('the repository that builds the method is outside it, whatever its case', async () => {
  expect(outsideMethod('LounisBou/claude-plugins')).toBe(true)
  expect(outsideMethod(' lounisbou/Claude-Plugins ')).toBe(true)
  expect(outsideMethod('acme/thing')).toBe(false)
  expect(outsideMethod(undefined)).toBe(false)
})
