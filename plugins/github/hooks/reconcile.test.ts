// The reconciler's pure decisions: its listing, its fingerprint, its schedule and its lease.
import { expect, test } from 'claude-code/testing'
import {
  fingerprintOf, FLAP_UNDONE, flapCheck, flapWrote, FOREIGN_CEILING_MS, foreignGivenUp, foreignHold, FOREIGN_WAIT_MS, IDLE_MAX_MS, LEASE_MS, leaseDue, leaseOf, nextListing, parseLease, parseListing, QUOTA_LOW, QUOTA_WAIT_MS, RECENT_MS, reconciledRepos, parseSeen, seenLabel, seenPath, seenText, seenWrote, listedPath, takenLease, TICK_MS,
  type Flap, type ListedPr, type Local,
} from './reconcile.ts'

const HEAD = 'a'.repeat(40)
const row = (over: Partial<ListedPr> = {}): ListedPr => ({ number: 7, draft: false, head: HEAD, base: 'main', labels: ['Not Ready'], rollup: 'SUCCESS', ...over })
const LOCAL: Local = { records: 1, plan: 0, exemption: 0, expired: false }
const COUNTS = { since: '2026-11-19T10:00:00.000Z', ticks: 1, listings: 1, gates: 0, moves: 0 }
const T0 = Date.parse('2026-11-19T10:00:00Z')

test('the listing keeps each open pull request with a head, and the quota left with its reset', () => {
  const listing = parseListing(JSON.stringify({
    rows: [{ number: 7, draft: true, head: HEAD, base: 'develop', labels: ['Ready', 3], rollup: 'PENDING' }, { number: 8, head: 'nope' }, { number: 0, head: HEAD }],
    rate: { remaining: 42, resetAt: '2026-11-19T11:00:00Z', cost: 1 },
  }))
  expect(listing).toEqual({ rows: [{ number: 7, draft: true, head: HEAD, base: 'develop', labels: ['Ready'], rollup: 'PENDING' }], rate: { remaining: 42, resetAt: Date.parse('2026-11-19T11:00:00Z') } })
  expect(parseListing(JSON.stringify({ rows: [] }))).toEqual({ rows: [], rate: {} })
  expect(() => parseListing('[]')).toThrow('no rows')
})

test('the listing says the repository is archived only when the forge says so', () => {
  expect(parseListing(JSON.stringify({ rows: [], archived: true }))).toEqual({ rows: [], archived: true, rate: {} })
  expect(parseListing(JSON.stringify({ rows: [], archived: false }))).toEqual({ rows: [], rate: {} })
  expect(parseListing(JSON.stringify({ rows: [], archived: 'true' }))).toEqual({ rows: [], rate: {} })
})

test('the listing keeps each pull request\'s mergeability and merge state, when it lists them', () => {
  const listing = parseListing(JSON.stringify({
    rows: [{ number: 7, draft: false, head: HEAD, base: 'main', labels: [], rollup: null, mergeable: 'CONFLICTING', mergeState: 'DIRTY' }, { number: 8, draft: false, head: HEAD, base: 'main', labels: [], rollup: null }],
    rate: {},
  }))
  expect(listing.rows[0]).toMatchObject({ mergeable: 'CONFLICTING', mergeState: 'DIRTY' })
  expect(listing.rows[1]).not.toHaveProperty('mergeable')
})

test('the fingerprint changes with each input of the gate, and not with the labels\' order or case', () => {
  const base = fingerprintOf(row(), LOCAL)
  expect(fingerprintOf(row({ labels: ['not ready'] }), LOCAL)).toBe(base)
  expect(fingerprintOf(row(), LOCAL, ['Not Ready'])).toBe(base)
  for (const changed of [
    fingerprintOf(row({ head: 'b'.repeat(40) }), LOCAL), fingerprintOf(row({ base: 'develop' }), LOCAL), fingerprintOf(row({ draft: true }), LOCAL),
    fingerprintOf(row({ rollup: 'FAILURE' }), LOCAL), fingerprintOf(row({ labels: ['Ready'] }), LOCAL), fingerprintOf(row(), { ...LOCAL, records: 2 }),
    fingerprintOf(row({ mergeable: 'CONFLICTING' }), LOCAL), fingerprintOf(row({ mergeable: 'UNKNOWN' }), LOCAL), fingerprintOf(row({ mergeState: 'DIRTY' }), LOCAL),
    fingerprintOf(row(), { ...LOCAL, plan: 3 }), fingerprintOf(row(), { ...LOCAL, exemption: 4 }), fingerprintOf(row(), { ...LOCAL, expired: true }),
    fingerprintOf(row(), { ...LOCAL, lane: 5 }),
  ]) expect(changed).not.toBe(base)
  // A repository with no lane keeps the fingerprint it had before lanes had a file of their own.
  expect(fingerprintOf(row(), { ...LOCAL, lane: 0 })).toBe(base)
})

test('a mergeability GitHub is still computing keeps the repository listed at the next beat, a settled one does not', () => {
  expect(nextListing({ nextAt: T0, idle: 3 }, T0, false, [row({ mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' })], {})).toEqual({ nextAt: T0 + TICK_MS, idle: 0 })
  expect(nextListing(undefined, T0, false, [row({ mergeable: 'MERGEABLE', mergeState: 'CLEAN' })], {})).toEqual({ nextAt: T0 + 2 * TICK_MS, idle: 1 })
})

test('a repository is listed at the next beat while something changes or a CI runs, later and later while idle', () => {
  expect(nextListing(undefined, T0, true, [row()], {})).toEqual({ nextAt: T0 + TICK_MS, idle: 0 })
  expect(nextListing({ nextAt: T0, idle: 3 }, T0, false, [row({ rollup: 'PENDING' })], {})).toEqual({ nextAt: T0 + TICK_MS, idle: 0 })
  expect(nextListing(undefined, T0, false, [row()], {})).toEqual({ nextAt: T0 + 2 * TICK_MS, idle: 1 })
  expect(nextListing({ nextAt: T0, idle: 1 }, T0, false, [row({ rollup: null })], {})).toEqual({ nextAt: T0 + 4 * TICK_MS, idle: 2 })
  expect(nextListing({ nextAt: T0, idle: 6 }, T0, false, [], {})).toEqual({ nextAt: T0 + IDLE_MAX_MS, idle: 7 })
})

test('a low quota waits for its reset, or QUOTA_WAIT_MS when the reset is unknown or past', () => {
  expect(nextListing(undefined, T0, true, [row()], { remaining: QUOTA_LOW - 1, resetAt: T0 + 1_234_000 })).toEqual({ nextAt: T0 + 1_234_000, idle: 0 })
  expect(nextListing(undefined, T0, true, [row()], { remaining: 0 })).toEqual({ nextAt: T0 + QUOTA_WAIT_MS, idle: 0 })
  expect(nextListing(undefined, T0, true, [row()], { remaining: 3, resetAt: T0 - 1 })).toEqual({ nextAt: T0 + QUOTA_WAIT_MS, idle: 0 })
  expect(nextListing(undefined, T0, true, [row()], { remaining: QUOTA_LOW })).toEqual({ nextAt: T0 + TICK_MS, idle: 0 })
})

test('the repositories followed are those with records changed within thirty days and those named, each once, lowercased', () => {
  const records = [{ repo: 'Acme/App', mtimeMs: T0 - RECENT_MS }, { repo: 'acme/old', mtimeMs: T0 - RECENT_MS - 1 }]
  expect(reconciledRepos(records, ['acme/app', 'Other/Thing'], T0)).toEqual(['acme/app', 'other/thing'])
  expect(reconciledRepos([], [], T0)).toEqual([])
})

test('of two sessions taking the lease, one holds it; the other takes it once it runs out', () => {
  const first = takenLease(undefined, 's1', T0, COUNTS)
  expect(first).toBeDefined()
  expect(takenLease(first, 's2', T0 + 1000, COUNTS)).toBeUndefined()
  expect(leaseOf(parseLease(first), 's1', T0 + 1000)).toBe('mine')
  expect(leaseOf(parseLease(first), 's2', T0 + 1000)).toBe('other')
  expect(leaseOf(parseLease(first), 's2', T0 + LEASE_MS)).toBe('free')
  expect(parseLease(takenLease(first, 's2', T0 + LEASE_MS, COUNTS))?.holder).toBe('s2')
  expect(parseLease(first)).toEqual({ v: 1, holder: 's1', until: T0 + LEASE_MS, counts: COUNTS })
})

test('a running lease of another commit, or of none, goes to the session of the installed commit alone', () => {
  const installed = { commit: 'b'.repeat(40), installed: true }
  const stale = { commit: 'a'.repeat(40), installed: false }
  // Code from before the lease carried a commit, then a session whose commit another was installed over.
  for (const held of [takenLease(undefined, 's1', T0, COUNTS), takenLease(undefined, 's1', T0, COUNTS, stale)]) {
    expect(leaseOf(parseLease(held), 's2', T0 + 1000, stale)).toBe('other')
    expect(takenLease(held, 's2', T0 + 1000, COUNTS, stale)).toBeUndefined()
    expect(leaseOf(parseLease(held), 's2', T0 + 1000, installed)).toBe('free')
    expect(parseLease(takenLease(held, 's2', T0 + 1000, COUNTS, installed))).toEqual({ v: 1, holder: 's2', until: T0 + 1000 + LEASE_MS, counts: COUNTS, commit: installed.commit })
  }
  // Never back, and not between two sessions of the installed commit.
  const taken = takenLease(undefined, 's2', T0, COUNTS, installed)
  expect(takenLease(taken, 's1', T0 + 1000, COUNTS)).toBeUndefined()
  expect(takenLease(taken, 's1', T0 + 1000, COUNTS, stale)).toBeUndefined()
  expect(takenLease(taken, 's3', T0 + 1000, COUNTS, installed)).toBeUndefined()
  // Run out, a session behind may take it first: it has no priority, the installed commit's takes it back at its next beat.
  const grabbed = takenLease(taken, 's1', T0 + LEASE_MS, COUNTS, stale)
  expect(parseLease(grabbed)?.holder).toBe('s1')
  expect(parseLease(takenLease(grabbed, 's2', T0 + LEASE_MS + TICK_MS, COUNTS, installed))?.holder).toBe('s2')
})

test('the holder renews its lease only when it runs low; a lease that does not parse is free', () => {
  const lease = parseLease(takenLease(undefined, 's1', T0, COUNTS))
  expect(leaseDue(lease, 's1', T0 + TICK_MS)).toBe(false)
  expect(leaseDue(lease, 's1', T0 + 2 * TICK_MS + 1)).toBe(true)
  expect(leaseDue(lease, 's2', T0 + TICK_MS)).toBe(false)
  expect(leaseDue(undefined, 's2', T0)).toBe(true)
  for (const text of ['{', '{"v":2,"holder":"x","until":1}', '{"v":1,"holder":3,"until":1}']) expect(parseLease(text)).toBeUndefined()
  expect(parseLease('{"v":1,"holder":"x","until":1,"counts":{"since":"s","ticks":-1}}')).toEqual({ v: 1, holder: 'x', until: 1 })
})

test('a label put again after this machine wrote it is held past FLAP_UNDONE of them, said once, at that head only', () => {
  const OTHER_HEAD = 'b'.repeat(40)
  let flap: Flap = flapWrote(undefined, HEAD, 'ready')
  for (let i = 1; i <= FLAP_UNDONE; i++) {
    expect([i, flapCheck(flap, HEAD, 'ready').hold]).toEqual([i, false])
    flap = flapWrote(flap, HEAD, 'ready')
  }
  // A check counts nothing: a write that fails, or a head that moved, leaves the count where it was.
  expect(flapCheck(flap, HEAD, 'ready')).toEqual({ hold: true, say: true, flap: { ...flap, said: true } })
  expect(flapCheck({ ...flap, said: true }, HEAD, 'ready')).toEqual({ hold: true, say: false, flap: { ...flap, said: true } })
  // Another head, another label (a verdict that changed), or none written before: not held.
  expect(flapCheck(flap, OTHER_HEAD, 'ready')).toEqual({ hold: false, say: false })
  expect(flapCheck(flap, HEAD, 'not-ready')).toEqual({ hold: false, say: false })
  expect(flapCheck(undefined, HEAD, 'ready')).toEqual({ hold: false, say: false })
  // The other label written in between starts the count again.
  expect(flapWrote(flap, HEAD, 'not-ready')).toEqual({ head: HEAD, wrote: 'not-ready', undone: 0, said: false })
  expect(flapWrote(flapWrote(flap, HEAD, 'not-ready'), HEAD, 'ready').undone).toBe(0)
  expect(flapWrote(flap, OTHER_HEAD, 'ready')).toEqual({ head: OTHER_HEAD, wrote: 'ready', undone: 0, said: false })
})

test('a label is the sighting of another machine\'s until this machine wrote it, and a new label or head starts the sighting again', () => {
  const OTHER_HEAD = 'b'.repeat(40)
  const seen = seenLabel(undefined, HEAD, ['Not Ready', 'Bug'], T0)
  expect(seen).toEqual({ head: HEAD, label: 'not-ready', own: false, since: T0 })
  // The same label at the same head is the same sighting, its first instant kept.
  expect(seenLabel(seen, HEAD, ['not ready'], T0 + TICK_MS)).toBe(seen)
  expect(seenLabel(seen, OTHER_HEAD, ['Not Ready'], T0 + TICK_MS)).toEqual({ head: OTHER_HEAD, label: 'not-ready', own: false, since: T0 + TICK_MS })
  expect(seenLabel(seen, HEAD, ['Ready'], T0 + TICK_MS)).toMatchObject({ label: 'ready', own: false, since: T0 + TICK_MS })
  expect(seenLabel(seen, HEAD, ['Ready', 'Not Ready'], T0 + TICK_MS)).toBe(seen)
  expect(seenLabel(seen, HEAD, [], T0 + TICK_MS)).toMatchObject({ label: undefined })
  // What this machine wrote is its own, until the label read differs.
  const wrote = seenWrote(HEAD, 'not-ready', T0)
  expect(seenLabel(wrote, HEAD, ['Not Ready'], T0 + TICK_MS)).toBe(wrote)
  expect(seenLabel(wrote, HEAD, ['Ready'], T0 + TICK_MS).own).toBe(false)
})

test('Ready is held over a Not Ready of another machine, or of unknown origin, until the forge was read FOREIGN_WAIT_MS after it was first seen', () => {
  const foreign = seenLabel(undefined, HEAD, ['Not Ready'], T0)
  const until = T0 + FOREIGN_WAIT_MS
  expect(foreignHold(foreign, 'ready', undefined)).toBe(until)
  expect(foreignHold(foreign, 'ready', until - 1)).toBe(until)
  expect(foreignHold(foreign, 'ready', until)).toBeUndefined()
  // Not Ready, a Not Ready this machine wrote, a pull request with another label or none, or nothing seen: nothing held.
  expect(foreignHold(foreign, 'not-ready', undefined)).toBeUndefined()
  expect(foreignHold(seenWrote(HEAD, 'not-ready', T0), 'ready', undefined)).toBeUndefined()
  expect(foreignHold(seenLabel(undefined, HEAD, ['Ready'], T0), 'ready', undefined)).toBeUndefined()
  expect(foreignHold(seenLabel(undefined, HEAD, [], T0), 'ready', undefined)).toBeUndefined()
  expect(foreignHold(undefined, 'ready', undefined)).toBeUndefined()
})

test('a sighting is kept in a file of the data directory, per pull request, and read back whole or not at all', () => {
  expect(seenPath('/data', 'Acme/App', 7)).toBe('/data/label-seen/acme/app/7.json')
  expect(listedPath('/data', 'Acme/App')).toBe('/data/label-seen/acme/app/.listed')
  for (const seen of [seenWrote('a'.repeat(40), 'ready', T0), seenLabel(undefined, 'b'.repeat(40), [], T0)]) expect(parseSeen(seenText(seen))).toEqual(seen)
  for (const text of [undefined, '', '[]', '{"v":2}', '{"v":1,"head":"a","label":"x","own":true,"since":1}', '{"v":1,"head":"a","label":null,"own":"yes","since":1}', '{"v":1,"head":"a","label":null,"own":true,"since":"1"}']) expect(parseSeen(text)).toBeUndefined()
})

test('a hold whose last import is older than the wait is let go at FOREIGN_CEILING_MS and only then said to be given up, a hold with no import known never', () => {
  const foreign = seenLabel(undefined, HEAD, ['Not Ready'], T0)
  const until = T0 + FOREIGN_WAIT_MS
  expect(foreignHold(foreign, 'ready', until - 1, T0 + FOREIGN_CEILING_MS - 1)).toBe(until)
  expect(foreignHold(foreign, 'ready', until - 1, T0 + FOREIGN_CEILING_MS)).toBeUndefined()
  expect(foreignHold(foreign, 'ready', undefined, T0 + FOREIGN_CEILING_MS + TICK_MS)).toBe(until)
  expect(foreignGivenUp(foreign, 'ready', until - 1, T0 + FOREIGN_CEILING_MS - 1)).toBe(false)
  expect(foreignGivenUp(foreign, 'ready', until - 1, T0 + FOREIGN_CEILING_MS)).toBe(true)
  expect(foreignGivenUp(foreign, 'ready', undefined, T0 + FOREIGN_CEILING_MS)).toBe(false)
  // A listing after the wait ended it before: nothing is given up.
  expect(foreignGivenUp(foreign, 'ready', until, T0 + FOREIGN_CEILING_MS)).toBe(false)
  expect(foreignGivenUp(seenWrote(HEAD, 'not-ready', T0), 'ready', until - 1, T0 + FOREIGN_CEILING_MS)).toBe(false)
})

test('a Not Ready this machine put with no head read is its own at the head the gate first reads under it', () => {
  const wrote = seenWrote('', 'not-ready', T0)
  expect(seenLabel(wrote, HEAD, ['Not Ready'], T0 + TICK_MS)).toEqual({ head: HEAD, label: 'not-ready', own: true, since: T0 })
  // Another label under it, or a Not Ready of another machine's kind (not own), is a new sighting.
  expect(seenLabel(wrote, HEAD, ['Ready'], T0 + TICK_MS).own).toBe(false)
  expect(seenLabel({ ...wrote, own: false }, HEAD, ['Not Ready'], T0 + TICK_MS).since).toBe(T0 + TICK_MS)
})
