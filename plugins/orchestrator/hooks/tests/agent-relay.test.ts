// hooks/tests/agent-relay.test.ts
// An agent's end of turn and its gate crossing, reported by the module to its
// orchestrator (relay.ts, wired in supervision.ts): the status line parsed, one message
// per distinct state, none twice, the orchestrator found in the launcher's chain and never
// in the turn's text, the gate sent once per crossing, nothing from a session that is no
// agent, and a send that fails logged without holding the turn.
import { expect, test } from 'claude-code/testing'
import { DECLARATIONS } from '../wait.ts'
import { parseStatus, relayText, gateText, noStatusText, NO_STATUS_KEY, hostStopOf, stopInTail, stopText, chainOwnerTty, RELAY_CAP, heldReport, deliveryBrief, readDeliveryFacts, keptCi, factsLine, deliveredHead, falseClaims, type DeliveryFacts, type FactsRun, type KeptGate } from '../relay.ts'
import { VERDICT_LIMIT } from '../../core/verdict.ts'
import { register } from '../register.ts'
import { register as registerWaitDeadline } from '../wait-deadline.ts'
import { logLineOf, lockRun } from './fakes.ts'
import { capture, hooksOn, hostOf, type Captured, type HostParts } from '../../core/capture.ts'
import { fieldsOf, type Events, type Host, type Noun } from '../../core/host.ts'

const HOME = '/tmp/h'
const STATE = `${HOME}/.claude/claude-orchestrator`
const ROW = `${STATE}/store/sessions/s-one`
const WAIT = `${STATE}/store/waits/s-one`
const GATE = `${STATE}/store/gates/s-one`
const AGENT = 'Agent: belt-p3'
const ORCH = 'Orch: belt'
const REPLY = `reply with SendMessage to: ${AGENT}`

// --- the pure half ------------------------------------------------------------------------

test('the status line parses into the agent state, the text above it carried', () => {
  expect(parseStatus('Merge first or rebase?\n\nstatus: question — merge order')).toEqual({ kind: 'question', blocks: 'merge order', question: 'Merge first or rebase?' })
  expect(parseStatus('PR #12, head abc, 40/40.\n**status: done — PR #12**')).toEqual({ kind: 'delivered', blocks: 'PR #12', question: 'PR #12, head abc, 40/40.' })
  expect(parseStatus('status: blocked - the fixture is missing')).toEqual({ kind: 'blocked', blocks: 'the fixture is missing', question: '' })
  expect(parseStatus('status: done')).toEqual({ kind: 'delivered', blocks: '', question: '' })
  expect(parseStatus('waiting: operator — blocks: phase 3')).toBeNull()
  expect(parseStatus('status: doneish')).toBeNull()
  expect(parseStatus('I keep working.')).toBeNull()
})

test('the messages: a header, the reply address (none for a delivery, whose agent is closed on it), then the text cut past the cap', () => {
  expect(relayText(AGENT, { kind: 'question', blocks: 'merge order', question: 'Merge first?' }, 'T'))
    .toBe(`[module] ${AGENT} asks — merge order\n${REPLY}\n\nMerge first?`)
  expect(relayText(AGENT, { kind: 'blocked', blocks: 'no fixture', question: '' }, 'T')).toBe(`[module] ${AGENT} is blocked — no fixture\n${REPLY}`)
  expect(relayText(AGENT, { kind: 'delivered', blocks: 'PR #12', question: 'head abc' }, 'T', '120,000 (12%)'))
    .toBe(`[module] ${AGENT} reports its delivery; verify on the artifact — context 120,000 (12%) — PR #12\n\nhead abc`)
  // A wait on background work carries its status line alone: the text above it is the agent's
  // acknowledgment, which the orchestrator acts on nowhere (measured: half the relayed text).
  expect(relayText(AGENT, { kind: 'waiting', blocks: '3 review lenses', question: 'Lenses running, I touch nothing.' }, 'T'))
    .toBe(`[module] ${AGENT} waits on its background work — 3 review lenses\n${REPLY}`)
  // A bare `status: waiting` names nothing: its text is the only word of what it watches.
  expect(relayText(AGENT, { kind: 'waiting', blocks: '', question: 'CI of #12 running.' }, 'T'))
    .toBe(`[module] ${AGENT} waits on its background work\n${REPLY}\n\nCI of #12 running.`)
  const long = relayText(AGENT, { kind: 'question', blocks: '', question: 'x'.repeat(RELAY_CAP + 5) }, 'T')
  expect(long).toContain(`[cut at ${RELAY_CAP} of ${RELAY_CAP + 5} characters]`)
  expect(gateText(AGENT, 312000, 31)).toBe(`[module] ${AGENT} context 312,000 (31%) — at the gate`)
  // Never an order.
  for (const text of [long, gateText(AGENT, 1, 1), relayText(AGENT, { kind: 'delivered', blocks: '', question: '' }, 'T')]) {
    expect(/\b(approve|merge it|undraft|stand down)\b/i.test(text)).toBe(false)
  }
})

// --- the facts of a delivery -------------------------------------------------------------

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const OTHER = '9999999123456789abcdef0123456789abcdef01'
// The gate's answer at a head, as github's `pr-gate --json` gives it and ci-watch keeps it (only what the facts read).
const gateOf = (head: string, result: string) => JSON.stringify({ head, ci: { result, failed: [], running: 0, total: 7 } })
// The pull request as gh reads it: its number, head and URL, which names its repository.
const URL = 'https://github.com/owner/app/pull/12'
const viewOf = (head: string, url = URL) => JSON.stringify({ number: 12, headRefOid: head, url })
// Where ci-watch keeps the gate's last answer for owner/app#12 (core's ciGatePath).
const KEPT = `${STATE}/ci-gate/owner_app-pr12.json`
// A kept reading for owner/app#12 alone, or none.
const keptOf = (text: string | null): KeptGate => async (repo, pr) => (repo === 'owner/app' && pr === 12 ? text : null)
const FACTS: DeliveryFacts = { dirty: 0, unpushed: 0, head: SHA, pr: { number: 12, head: SHA, ci: 'green' }, claimed: { pr: 12, head: 'abcdef0' } }

test('the facts line says each fact, and a false claim of delivery plainly, first', () => {
  expect(factsLine(FACTS)).toBe('facts (read by the module): tree clean, 0 unpushed, head abcdef0 = #12\'s head, CI green at abcdef0')
  expect(falseClaims(FACTS)).toEqual([])
  const wrong: DeliveryFacts = { dirty: 2, unpushed: 1, head: SHA, pr: { number: 12, head: OTHER, ci: 'pending' }, claimed: { pr: 12, head: '9999999' } }
  expect(factsLine(wrong)).toBe('facts (read by the module): FALSE CLAIM of delivery (tree dirty; commits unpushed; local head is not the pull request\'s; named head 9999999 is not the local head) — '
    + 'tree dirty (2 paths), 1 unpushed, head abcdef0 ≠ #12\'s head 9999999, CI pending at 9999999')
  expect(falseClaims({ ...FACTS, pr: { number: 13, head: SHA, ci: 'none' } })).toEqual(['#12 named, #13 read'])
  expect(factsLine({ dirty: null, unpushed: null, head: SHA, pr: null, claimed: null })).toBe('facts (read by the module): tree unread, unpushed unread, head abcdef0, pull request unread')
})

// Seen 2026-12-03 (row 647, a replay delivery): its report named no pull request, gh read the checkout's branch's (#647,
// head 96ac68c) and the line said a FALSE CLAIM of delivery: a delivery naming none gets no comparison with a pull request.
test('a delivery naming no pull request gets no PR comparison and no FALSE CLAIM', () => {
  const unnamed: DeliveryFacts = { dirty: 0, unpushed: 0, head: SHA, pr: { number: 647, head: OTHER, ci: 'green' }, claimed: null }
  expect(falseClaims(unnamed)).toEqual([])
  expect(factsLine(unnamed)).toBe('facts (read by the module): tree clean, 0 unpushed, head abcdef0, no pull request named')
  // A delivery naming a pull request keeps its comparison.
  expect(falseClaims({ ...unnamed, claimed: { pr: 647, head: 'abcdef0' } })).toEqual(['local head is not the pull request\'s'])
})

// Seen 2026-12-09 (row 853): a worker delivered #946 at fc148b4 from its checkout on the branch of #947,
// stacked on it (head 4fcad0c, fc148b4 merged in, both pushed): the line said a FALSE CLAIM.
test('a local head that carries the named pull request\'s head, a stacked branch, is no false claim', () => {
  const stacked: DeliveryFacts = { dirty: 0, unpushed: 0, head: SHA, pr: { number: 12, head: OTHER, ci: 'green' }, claimed: { pr: 12, head: '9999999' }, carries: true }
  expect(falseClaims(stacked)).toEqual([])
  // A head named that is not the pull request's stays false, carried or not.
  expect(falseClaims({ ...stacked, claimed: { pr: 12, head: '1111111' } })).toEqual(["local head is not the pull request's", 'named head 1111111 is not the local head'])
  // Not carried: the comparison stands.
  const { carries: _, ...apart } = stacked
  expect(falseClaims(apart)).toEqual(["local head is not the pull request's", 'named head 9999999 is not the local head'])
})

test('the facts ask git whether the local head carries the pull request\'s, only when they differ', async () => {
  const answers: Record<string, string> = {
    'git status --porcelain': '',
    'git rev-parse HEAD': `${SHA}\n`,
    'git rev-list --count HEAD --not --remotes': '0\n',
    'gh pr view 12 --json number,headRefOid,url': viewOf(OTHER),
    [`git merge-base --is-ancestor ${OTHER} HEAD`]: '',
  }
  const run: FactsRun = async argv => {
    const out = answers[argv.join(' ')]
    return out === undefined ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: out }
  }
  const facts = await readDeliveryFacts(run, `owner/app#12 9999999 — gate green — blocking: none — report: /r.md\nstatus: done`, keptOf(gateOf(OTHER, 'SUCCESS')))
  expect([facts.carries, falseClaims(facts)]).toEqual([true, []])
})

test('the facts are read from git in the checkout, gh on the pull request the verdict line names, and the gate reading ci-watch kept', async () => {
  const calls: string[] = []
  const answers: Record<string, string> = {
    'git status --porcelain': ' M a.ts\n?? b.ts\n',
    'git rev-parse HEAD': `${SHA}\n`,
    'git rev-list --count HEAD --not --remotes': '0\n',
    'gh pr view 12 --json number,headRefOid,url': viewOf(SHA),
  }
  const run: FactsRun = async argv => {
    calls.push(argv.join(' '))
    const out = answers[argv.join(' ')]
    return out === undefined ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: out }
  }
  const facts = await readDeliveryFacts(run, `Done.\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR`, keptOf(gateOf(SHA, 'SUCCESS')))
  expect(facts).toEqual({ dirty: 2, unpushed: 0, head: SHA, pr: { number: 12, head: SHA, ci: 'green' }, claimed: { pr: 12, head: 'abcdef0' } })
  // Four reads and no more: no process is run for CI.
  expect(calls.length).toBe(4)
  // No verdict line: gh reads the branch's pull request; a run that throws is unread.
  calls.length = 0
  const bare = await readDeliveryFacts(async argv => { if (argv[0] === 'gh') throw new Error('no gh'); return run(argv) }, 'status: done', keptOf(null))
  expect(bare.pr).toBeNull()
  expect(bare.claimed).toBeNull()
  expect(calls.includes('gh pr view --json number,headRefOid,url')).toBe(false)
  expect((await readDeliveryFacts(async () => ({ exitCode: 0, stdout: 'not json' }), 'status: done', keptOf(null))).pr).toBeNull()
})

// Seen 2026-11-30 (row 581): a delivery spanning two repositories named its second pull request last; gh read that
// number in the checkout's repository, another pull request, and the line said a FALSE CLAIM of a true delivery.
const NAMED_HEAD = '836b64e123456789abcdef0123456789abcdef01'
const TWO_REPOS = 'Done.\nacme/teltonika#64 abcdef0 — gate green — blocking: none — report: /r.md\nacme/eview#41 836b64e — gate green — blocking: none — report: /r.md\nstatus: done — PRs'
const prAt = (repo: string, head: string) => JSON.stringify({ number: 41, headRefOid: head, url: `https://github.com/${repo}/pull/41` })
// The checkout is acme/teltonika's: gh answers a bare number there (`here`), and in acme/eview when asked for it.
const twoRepos = async (report: string, here: string | null = prAt('acme/teltonika', OTHER)) => {
  const answers: Record<string, string> = {
    'git status --porcelain': '',
    'git rev-parse HEAD': SHA,
    'git rev-list --count HEAD --not --remotes': '0',
    'git remote get-url origin': 'git@github.com:acme/teltonika.git',
    ...(here === null ? {} : { 'gh pr view 41 --json number,headRefOid,url': here }),
    'gh pr view 41 -R acme/eview --json number,headRefOid,url': prAt('acme/eview', NAMED_HEAD),
  }
  const run: FactsRun = async argv => {
    const out = answers[argv.join(' ')]
    return out === undefined ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: out }
  }
  return readDeliveryFacts(run, report, async (repo, pr) => (repo === 'acme/eview' && pr === 41 ? gateOf(NAMED_HEAD, 'SUCCESS') : null))
}
const ELSEWHERE_LINE = 'facts (read by the module): tree clean, 0 unpushed, checkout head abcdef0 (acme/teltonika, not compared), acme/eview#41\'s head 836b64e, CI green at 836b64e'

test("a pull request of another repository than the checkout's is read in its own, the checkout's head not held to it", async () => {
  expect(factsLine(await twoRepos(TWO_REPOS))).toBe(ELSEWHERE_LINE)
  // The checkout's repository has no such number: its origin names it, and the named one is read in its own all the same.
  expect(factsLine(await twoRepos(TWO_REPOS, null))).toBe(ELSEWHERE_LINE)
  // A verdict line naming the repository by its name alone takes the checkout's owner.
  expect(factsLine(await twoRepos('eview#41 836b64e — gate green — blocking: none — report: /r.md\nstatus: done'))).toBe(ELSEWHERE_LINE)
  // A head the verdict line names that is not that pull request's is still a false claim.
  expect(falseClaims(await twoRepos('acme/eview#41 1111111 — gate green — blocking: none — report: /r.md\nstatus: done'))).toEqual(["named head 1111111 is not #41's head"])
})

// A repository the verdict line misspells reads like another one, and its pull request is not read: the line says
// that nothing holds the named head, and never reads as a clean delivery nor, for a true one whose read ran out, as a false one.
test("a named pull request of another repository that is not read is said not checked", async () => {
  for (const named of ['acme/teltonik', 'teltonik']) {
    const facts = await twoRepos(`${named}#41 1111111 — gate green — blocking: none — report: /r.md\nstatus: done`)
    expect(factsLine(facts)).toBe('facts (read by the module): DELIVERY NOT CHECKED (acme/teltonik#41 not read: named head 1111111 is held to nothing) — tree clean, 0 unpushed, checkout head abcdef0 (acme/teltonika, not compared), acme/teltonik#41 unread, CI unread (the pull request was not read)')
    expect(falseClaims(facts)).toEqual([])
  }
  expect(factsLine(await twoRepos(TWO_REPOS))).not.toContain('NOT CHECKED')
})

test("the checkout's own repository, named by its name alone, is never another one: the local head stays held", async () => {
  const own = 'teltonika#41 1111111 — gate green — blocking: none — report: /r.md\nstatus: done'
  const answered = await twoRepos(own)
  expect([answered.elsewhere, falseClaims(answered)]).toEqual([undefined, ["local head is not the pull request's", 'named head 1111111 is not the local head']])
  // gh answers nothing in the checkout: its origin says the repository is the checkout's own all the same.
  const unanswered = await twoRepos(own, null)
  expect([unanswered.elsewhere, falseClaims(unanswered)]).toEqual([undefined, ['named head 1111111 is not the local head']])
})

// The facts line's CI is the github gate's reading (latest run of each check), never a reduction of
// the head's rollup: geonative-api#1868 at 4a41f0a held four failed `wip-check` runs of a draft
// guard beside the passing runs of the re-triggered workflow, and read « CI failing » where the
// gate read SUCCESS. The rollup below is that shape; gh is asked for none of it.
const REPORT = 'Done.\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR'
const STALE_ROLLUP = [
  { workflowName: 'Application', name: 'wip-check / wip-check', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/a/actions/runs/44148519423/job/1' },
  { workflowName: 'Application', name: 'wip-check / wip-check', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/o/a/actions/runs/44148718394/job/2' },
  { workflowName: 'Application', name: 'build', conclusion: 'CANCELLED', detailsUrl: 'https://github.com/o/a/actions/runs/44148519423/job/3' },
]

const factsWith = async (kept: string | null | 'throws', report = REPORT) => {
  const asked: string[] = []
  const run: FactsRun = async a => {
    asked.push(a.join(' '))
    if (a[0] === 'gh') return { exitCode: 0, stdout: JSON.stringify({ number: 12, headRefOid: SHA, url: URL, statusCheckRollup: STALE_ROLLUP }) }
    return { exitCode: 0, stdout: a[1] === 'status' ? '' : a[1] === 'rev-parse' ? SHA : '0\n' }
  }
  const reader: KeptGate = kept === 'throws' ? async () => { throw new Error('EACCES: permission denied') } : keptOf(kept)
  return { facts: await readDeliveryFacts(run, report, reader), asked }
}

test("the facts line's CI is the gate's reading: an older failed or cancelled run of a re-triggered workflow does not make it failing", async () => {
  const { facts, asked } = await factsWith(gateOf(SHA, 'SUCCESS'))
  expect(facts.pr).toEqual({ number: 12, head: SHA, ci: 'green' })
  expect(factsLine(facts)).toContain(', CI green at abcdef0')
  expect(asked.filter(a => a.startsWith('gh'))).toEqual(['gh pr view 12 --json number,headRefOid,url'])
})

test("the gate's other results stay what the gate says: a failing latest run fails, a rerun going is pending, no CI is none", async () => {
  for (const [result, ci] of [['FAILURE', 'failing'], ['PENDING', 'pending'], ['NONE', 'none'], ['SUCCESS', 'green']] as const) {
    expect((await factsWith(gateOf(SHA, result))).facts.pr?.ci, result).toBe(ci)
  }
})

// No reading kept at the head says CI is unread, with the reason: never the head's rollup reduced again.
test('no reading kept, a reading of another head or one that cannot be read says CI unread with why, never a rollup reading', async () => {
  const unread = async (kept: Parameters<typeof factsWith>[0]) => (await factsWith(kept)).facts.pr
  expect(await unread(null)).toEqual({ number: 12, head: SHA, ci: 'unread', ciWhy: 'no gate reading at abcdef0 yet' })
  expect(await unread('throws')).toMatchObject({ ci: 'unread', ciWhy: 'the gate reading could not be read: EACCES: permission denied' })
  expect(await unread('not json')).toMatchObject({ ci: 'unread', ciWhy: 'the gate reading kept is no JSON' })
  expect(await unread('null')).toMatchObject({ ci: 'unread', ciWhy: 'the gate reading kept names no head' })
  expect(await unread(JSON.stringify({ ci: { result: 'SUCCESS' } }))).toMatchObject({ ci: 'unread', ciWhy: 'the gate reading kept names no head' })
  expect(await unread(JSON.stringify({ head: SHA, ci: {} }))).toMatchObject({ ci: 'unread', ciWhy: 'the gate reading kept has no CI result' })
  expect(await unread(JSON.stringify({ head: SHA, ci: { result: 'constructor' } }))).toMatchObject({ ci: 'unread', ciWhy: 'the gate reading kept has no CI result' })
  expect(await unread(gateOf(OTHER, 'SUCCESS'))).toMatchObject({ ci: 'unread', ciWhy: 'the last gate reading is of head 9999999, not abcdef0' })
  expect(factsLine((await factsWith(null)).facts)).toBe("facts (read by the module): tree clean, 0 unpushed, head abcdef0 = #12's head, CI unread (no gate reading at abcdef0 yet) at abcdef0")
  expect(keptCi(gateOf(SHA.toUpperCase(), 'SUCCESS'), SHA)).toEqual({ ci: 'green' })
})

// The gate is read from what ci-watch kept, for whichever pull request gh read: the verdict line's, or the branch's.
test('a report that names no pull request reads the kept reading of the branch\'s pull request', async () => {
  const { facts, asked } = await factsWith(gateOf(SHA, 'PENDING'), 'status: done')
  expect(facts.pr).toEqual({ number: 12, head: SHA, ci: 'pending' })
  expect(asked.filter(a => a.startsWith('gh'))).toEqual(['gh pr view --json number,headRefOid,url'])
})

// A pull request gh did not read has no head to hold the reading against: CI is unread, said beside it; a view
// with no URL names no repository to find the reading under.
test('a pull request gh failed to read, or one whose repository is unread, still gives the line a CI word', async () => {
  const ran = (view: { exitCode: number; stdout?: unknown }) => readDeliveryFacts(async argv => {
    if (argv[0] === 'gh') return view
    return { exitCode: 0, stdout: argv[1] === 'status' ? '' : argv[1] === 'rev-parse' ? SHA : '0\n' }
  }, REPORT, keptOf(gateOf(SHA, 'SUCCESS')))
  const noView = await ran({ exitCode: 1, stdout: '' })
  expect(noView.pr).toBeNull()
  expect(factsLine(noView)).toBe('facts (read by the module): tree clean, 0 unpushed, head abcdef0, pull request unread, CI unread (the pull request was not read)')
  // A view that is no pull request reads the same way.
  expect((await ran({ exitCode: 0, stdout: 'not json' })).ciWhy).toBe('the pull request was not read')
  const noUrl = await ran({ exitCode: 0, stdout: JSON.stringify({ number: 12, headRefOid: SHA }) })
  expect(noUrl.pr).toEqual({ number: 12, head: SHA, ci: 'unread', ciWhy: 'the pull request\'s repository was not read' })
})

// Seen 2026-11-17: the relay ran `pr-gate` itself at the turn's end, on the
// 4.3 s its 5 s bound left; the gate makes five or so GitHub reads and was cut. CI now comes from
// the reading ci-watch kept, and the relay runs no process for it.
test('a delivery says CI as the gate reading ci-watch kept has it, and runs no process for CI', async () => {
  const report = 'All green.\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'
  const repo = { 'git status --porcelain': '', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA) }
  const failing = fake({ repo, kept: gateOf(SHA, 'FAILURE') })
  await drive(mounted(), 'turn.complete', failing.dollar, turnEnd(report))
  expect(failing.sent[0]!.text.split('\n')[1]).toContain('CI failing at abcdef0')
  expect(failing.ran.filter(argv => argv.startsWith('python3') || argv.includes('pr-gate') || argv.includes('pr checks'))).toEqual([])
  const none = fake({ repo })
  await drive(mounted(), 'turn.complete', none.dollar, turnEnd(report))
  expect(none.sent).toHaveLength(1)
  expect(none.sent[0]!.text.split('\n')[1]).toBe("facts (read by the module): tree clean, 0 unpushed, head abcdef0 = #12's head, CI unread (no gate reading at abcdef0 yet) at abcdef0")
})

// The gate names its repository lowercased, gh its URL as GitHub spells it: one file either way.
test("the kept reading is found under the pull request's repository whatever its case", async () => {
  const report = 'All green.\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'
  const repo = { 'git status --porcelain': '', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA, 'https://github.com/Owner/App/pull/12') }
  const found = fake({ repo, kept: gateOf(SHA, 'PENDING') })
  await drive(mounted(), 'turn.complete', found.dollar, turnEnd(report))
  expect(found.sent[0]!.text.split('\n')[1]).toContain('CI pending at abcdef0')
})

test('a delivery reaches the orchestrator with its facts read on the repository, a false claim said', async () => {
  const report = 'All green.\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'
  const clean = fake({ repo: { 'git status --porcelain': '', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA) }, kept: gateOf(SHA, 'SUCCESS') })
  await drive(mounted(), 'turn.complete', clean.dollar, turnEnd(report))
  expect(clean.sent[0]!.text.split('\n')[1]).toBe('facts (read by the module): tree clean, 0 unpushed, head abcdef0 = #12\'s head, CI green at abcdef0')
  const dirty = fake({ repo: { 'git status --porcelain': ' M a.ts\n', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(OTHER) }, kept: gateOf(OTHER, 'SUCCESS') })
  await drive(mounted(), 'turn.complete', dirty.dollar, turnEnd(report))
  expect(dirty.sent[0]!.text.split('\n')[1]).toContain('FALSE CLAIM of delivery (tree dirty; local head is not the pull request\'s)')
  // A question carries no facts line: nothing is claimed delivered.
  const asks = fake({ repo: { 'git status --porcelain': ' M a.ts\n' } })
  await drive(mounted(), 'turn.complete', asks.dollar, turnEnd(QUESTION))
  expect(asks.sent[0]!.text.includes('facts')).toBe(false)
})

test('a delivery is recorded with its head only when the facts bear it out', async () => {
  const report = 'All green.\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'
  const recorded = async (porcelain: string) => {
    const fx = fake({ repo: { 'git status --porcelain': porcelain, 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA) }, kept: gateOf(SHA, 'SUCCESS') })
    await drive(mounted(), 'turn.complete', fx.dollar, turnEnd(report))
    return (JSON.parse(fx.files.get(WAIT)!) as { delivered_head?: string }).delivered_head
  }
  expect([await recorded(''), await recorded(' M a.ts\n')]).toEqual([SHA, undefined])
  // A clean, pushed tree whose line names another head, or another pull request, is a false claim all the same.
  expect(deliveredHead(FACTS)).toBe(SHA)
  for (const claimed of [{ pr: 12, head: '9999999' }, { pr: 13, head: 'abcdef0' }]) expect(deliveredHead({ ...FACTS, claimed })).toBe(null)
  // A head the checkout did not say is held to nothing.
  expect(deliveredHead({ ...FACTS, head: null })).toBe(null)
})

// Seen 2026-12-03 (Work: trial 856): a peer's message after the delivery opened a second turn, whose `done` named no
// pull request on a pinned checkout; its write took the head of the first one away, and nothing closed the agent.
test('a second delivery that reads and names no pull request keeps the head recorded, while the checkout stands on it', async () => {
  const repo: Record<string, string> = { 'git status --porcelain': '', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA) }
  const fx = fake({ repo, kept: gateOf(SHA, 'SUCCESS') })
  const hooks = mounted()
  const recorded = () => (JSON.parse(fx.files.get(WAIT)!) as { delivered_head?: string }).delivered_head
  await drive(hooks, 'turn.complete', fx.dollar, turnEnd('owner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'))
  delete repo['gh pr view']
  await drive(hooks, 'turn.complete', fx.dollar, turnEnd('The auditor accepts it.\nstatus: done — accepted'))
  expect([recorded(), fx.logged.filter(line => line.includes('records no head'))]).toEqual([SHA, []])
  // A checkout that moved on holds the old head no longer: nothing is recorded, said in the log.
  repo['git rev-parse HEAD'] = OTHER
  await drive(hooks, 'turn.complete', fx.dollar, turnEnd('One more commit.\nstatus: done — pushed'))
  expect(recorded()).toBe(undefined)
  expect(fx.logged.some(line => line.includes('records no head')), fx.logged.join(' | ')).toBe(true)
})

// Seen 2026-12-08 (Work: own window, 23:3x) and every day since (Work: proofs-1214, 12-14, four deliveries): a report
// with no pull request, read and named by none, on a clean pushed tree, recorded no head, so its session was never closed.
test('a first delivery that reads and names no pull request is recorded at the checkout\'s head, and so closed', async () => {
  const report = 'The audit is in /r.md.\nstatus: done — report'
  const fx = fake({ repo: { 'git status --porcelain': '', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0' } })
  await drive(mounted(), 'turn.complete', fx.dollar, turnEnd(report))
  expect([(JSON.parse(fx.files.get(WAIT)!) as { delivered_head?: string }).delivered_head, fx.logged.filter(line => line.includes('records no head'))]).toEqual([SHA, []])
  const facts: DeliveryFacts = { dirty: 0, unpushed: 0, head: SHA, pr: null, claimed: null }
  expect(deliveredHead(facts)).toBe(SHA)
  // Nothing said of the tree, of its commits or of its head is held to nothing; a pull request named and unread is not a report.
  for (const unread of [{ dirty: 1 }, { unpushed: 2 }, { head: null }, { claimed: { pr: 12, head: 'abcdef0' } }]) expect(deliveredHead({ ...facts, ...unread })).toBe(null)
  // A head recorded before stays only while the checkout stands on it.
  expect([deliveredHead(facts, OTHER), deliveredHead(facts, SHA)]).toEqual([null, SHA])
})

// Seen 2026-11-15 (review 395, row 259's delivery): the facts were read in the directory the
// module runs in (the host's configuration directory, head fbece9e, 1 dirty path), never the agent's checkout, and said
// FALSE CLAIM of two clean deliveries.
test("a delivery's facts are read in the agent's own checkout, not in the module's directory", async () => {
  const report = 'All green.\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'
  const clean = fake({
    checkout: '/w/takeoversense',
    kept: gateOf(SHA, 'SUCCESS'),
    repo: { 'git status --porcelain': '', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA) },
    elsewhere: { 'git status --porcelain': ' M settings.json\n', 'git rev-parse HEAD': OTHER, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA) },
  })
  await drive(mounted(), 'turn.complete', clean.dollar, turnEnd(report))
  expect(clean.sent[0]!.text.split('\n')[1]).toBe('facts (read by the module): tree clean, 0 unpushed, head abcdef0 = #12\'s head, CI green at abcdef0')
  // A checkout the host names nowhere: no facts read elsewhere, said in the log.
  const unread = fake({ checkout: '', elsewhere: { 'git status --porcelain': ' M settings.json\n', 'git rev-parse HEAD': OTHER } })
  await drive(mounted(), 'turn.complete', unread.dollar, turnEnd(report))
  expect(unread.sent[0]!.text.includes('facts')).toBe(false)
  expect(unread.logged.some(line => line.includes('checkout is unread: its delivery goes without facts')), unread.logged.join(' | ')).toBe(true)
})

test('the owner is the chain naming the tty, the one written last when two do', () => {
  const entry = (tty: string) => JSON.stringify({ tab_id: 't', tty, owner: 'o' })
  const chains = [
    { name: 'ttys001.jsonl', mtimeMs: 10, text: entry('/dev/ttys005') },
    { name: 'ttys009.jsonl', mtimeMs: 20, text: entry('/dev/ttys005') },
    { name: 'ttys002.jsonl', mtimeMs: 30, text: entry('/dev/ttys006') },
  ]
  expect(chainOwnerTty(chains, '/dev/ttys005')).toBe('/dev/ttys009')
  expect(chainOwnerTty(chains, '/dev/ttys007')).toBeNull()
})

test('a chain whose owner is not live is not counted, however recently it was written', () => {
  const entry = (tty: string) => JSON.stringify({ tab_id: 't', tty, owner: 'o' })
  const chains = [
    { name: 'ttys001.jsonl', mtimeMs: 10, text: entry('/dev/ttys005') },
    { name: 'ttys020.jsonl', mtimeMs: 90, text: entry('/dev/ttys005') },
  ]
  const live = new Set(['/dev/ttys001'])
  expect(chainOwnerTty(chains, '/dev/ttys005', t => live.has(t))).toBe('/dev/ttys001')
  expect(chainOwnerTty(chains, '/dev/ttys005', () => false)).toBeNull()
  expect(chainOwnerTty(chains, '/dev/ttys005')).toBe('/dev/ttys020')
})

// --- the wiring over a faked $ ------------------------------------------------------------

// `walk` serves the process table of the agent's tab and of a headless run started from its
// shell, and writes no row, so the session under test is named by its own walk: `agent`,
// the agent's host process itself; `underneath`, the run — its id the one under test, the
// agent's record carrying another.
// `reportsTo`: the orchestrator the launch recorded. `alive`: the pids the process table lists,
// none read when absent. `registry`: the host's registry records of other sessions.
type Over = { kept?: string; repo?: Record<string, string>; elsewhere?: Record<string, string>; checkout?: string; name?: string; role?: string | null; chain?: boolean; send?: 'reject' | 'refuse'; gateTokens?: string; walk?: 'agent' | 'underneath'; reportsTo?: string; alive?: string[]; exiting?: string[]; registry?: { pid: string; sessionId: string; name: string; startedAt: number }[]; resident?: boolean }

// The tab and the run: the agent's host process (501) on ttys005, launched with its
// --name; its shell (850) and the run (900) on no tty. The module's shell is a child of
// its session's host process, on no tty either.
const UNDERNEATH: Record<string, { ppid: string; tty: string }> = {
  '501': { ppid: '400', tty: 'ttys005' },
  '850': { ppid: '501', tty: '??' },
  '900': { ppid: '850', tty: '??' },
}

function fake(over: Over = {}) {
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  const sent: { to: unknown; text: string }[] = []
  const logged: string[] = []
  const ran: string[] = []
  const usage = { context: { tokens: 120000, window: 1000000, percent: 12 } }
  const env: Record<string, string> = { HOME, ORCHESTRATOR_HOST_CLI: 'hostcli' }
  if (over.gateTokens) env['ORCHESTRATOR_CONTEXT_GATE_TOKENS'] = over.gateTokens
  // The gate's last answer ci-watch kept for owner/app#12, which the facts read CI from.
  if (over.kept !== undefined) files.set(KEPT, over.kept)
  if (over.reportsTo) env['ORCHESTRATOR_REPORTS_TO'] = over.reportsTo
  for (const r of over.registry ?? []) files.set(`${HOME}/.claude/sessions/${r.pid}.json`, JSON.stringify({ pid: Number(r.pid), sessionId: r.sessionId, name: r.name, startedAt: r.startedAt, kind: 'interactive', entrypoint: 'cli' }))
  const name = over.name ?? AGENT
  if (!over.walk) files.set(ROW, JSON.stringify({
    role: over.role ?? 'agent', name, pid: '501', tty: '/dev/ttys005', repo: null,
    context_percent: 12, context_tokens: 120000, window: 1000000, model: 'a-model', busy: false, updated_at: '2026-10-14T09:00:00.000Z',
  }) + '\n')
  if (over.walk) {
    files.set(`${HOME}/.claude/sessions/501.json`, JSON.stringify({ sessionId: over.walk === 'agent' ? 's-one' : 's-agent', kind: 'interactive', entrypoint: 'cli', name, status: 'busy' }))
    files.set(`${HOME}/.claude/sessions/900.json`, JSON.stringify({ sessionId: over.walk === 'agent' ? 's-run' : 's-one', kind: 'interactive', entrypoint: 'sdk-cli', name: 'probe-cwd-17', status: 'busy' }))
  }
  const seed = over.walk === 'underneath' ? '900 ??' : over.walk === 'agent' ? '501 ??' : '123 ttys005'
  // The orchestrator: its row on its own tty, and the launcher's chain naming the agent's.
  files.set(`${STATE}/store/sessions/s-orch`, JSON.stringify({
    role: 'orchestrator', name: ORCH, pid: '400', tty: '/dev/ttys001', repo: null,
    context_percent: 5, context_tokens: 50000, window: 1000000, model: 'a-model', busy: false, updated_at: '2026-10-14T09:00:00.000Z',
  }) + '\n')
  if (over.chain !== false) files.set(`${STATE}/chains/ttys001.jsonl`, JSON.stringify({ tab_id: 'tab-a', tty: '/dev/ttys005', owner: 'own', resident: over.resident }) + '\n')
  const dollar = {
    session: {
      id: async () => 's-one',
      root: async () => over.checkout ?? '/w/agent',
      usage: async () => usage,
      model: async () => 'a-model',
      send: async (args: { to: unknown; text: string }) => {
        if (over.send === 'reject') throw new Error('the send was rejected')
        if (over.send === 'refuse') return { isDelivered: false, reason: 'nobody by that name' }
        sent.push(args)
        return { isDelivered: true }
      },
    },
    env: { get: async (n: string) => env[n] },
    plugin: { root: '/plugins/orch-root' },
    fs: {
      read: async (p: string) => {
        const text = files.get(p)
        if (text === undefined) throw new Error(`ENOENT: ${p}`)
        return text
      },
      write: async (p: string, text: string) => { files.set(p, text) },
      exists: async (p: string) => files.has(p),
      list: async (dir: string) => [...files.keys()].filter(p => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(p => ({ name: p.slice(dir.length + 1), kind: 'file', size: 0, mtimeMs: mtimes.get(p) ?? 0, isLink: false })),
      stat: async (p: string) => { throw new Error(`ENOENT: ${p}`) },
    },
    process: {
      run: async (argv: readonly string[], init?: { cwd?: string; timeoutMs?: number }) => {
        const [verb = '', first = '', second = '', third = ''] = argv
        ran.push(argv.join(' '))
        const locked = lockRun(argv, files)
        if (locked) return locked
        const line = logLineOf(argv)
        if (line !== null) {
          logged.push(line)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (verb === 'mv' && files.has(second)) {
          files.set(third, files.get(second)!)
          files.delete(second)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (argv[0] === 'rm') {
          for (const p of argv.slice(2)) files.delete(p)
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        // The walk: the session's own tty, and its host process on it by name.
        if (argv[0] === 'sh' && argv[2] === 'ps -o ppid=,tty= -p $$') return { exitCode: 0, stdout: `${seed}\n`, stderr: '' }
        const under = verb === 'ps' && first === '-p' ? UNDERNEATH[second] : undefined
        if (under) return { exitCode: 0, stdout: `${under.ppid} ${under.tty}\n`, stderr: '' }
        if (argv[0] === 'ps' && argv[1] === '-A' && (over.alive || over.exiting)) return { exitCode: 0, stdout: (over.alive ?? []).map(pid => `${pid}\n`).join('') + (over.exiting ?? []).map(pid => `${pid} ?Es ??\n`).join(''), stderr: '' }
        if (argv[0] === 'ps' && argv[1] === '-t') return { exitCode: 0, stdout: `  501 hostcli --name ${name}\n`, stderr: '' }
        // The agent's checkout, as git and gh answer for it: by the command's first three words.
        // A run outside it (`elsewhere`) reads the directory the module itself runs in.
        const repo = (over.elsewhere && init?.cwd !== (over.checkout ?? '/w/agent') ? over.elsewhere : over.repo)?.[argv.slice(0, 3).join(' ')]
        if (repo !== undefined) return { exitCode: 0, stdout: repo, stderr: '' }
        return { exitCode: 1, stdout: '', stderr: '' }
      },
    },
    ui: { toast: () => undefined, invalidate: () => undefined },
    command: { run: async () => undefined },
    // The session's state, which the resting module keeps its last stop in: no case here reads it.
    state: { get: async () => undefined, set: async () => undefined },
    prompt: { submit: async () => undefined },
  } satisfies HostParts
  return { dollar, files, mtimes, sent, logged, usage, ran }
}

// The module's hooks as it registers them, in their order.
function mounted(): Array<Captured<Host<Noun>>> {
  return capture<Host<Noun>>(register)
}

// The event through every hook on it, each handing the next its own event, over a host of these parts.
async function drive<K extends keyof Events>(hooks: ReadonlyArray<Captured<Host<Noun>>>, event: K, parts: HostParts, e: Events[K]): Promise<unknown> {
  const chain = hooksOn(hooks, event)
  const $ = hostOf(parts)
  const run = async (i: number, ev: Events[K]): Promise<unknown> => {
    const hook = chain[i]
    return hook === undefined ? ev : hook.handler($, ev, async (x: Events[K]) => run(i + 1, x))
  }
  return run(0, e)
}

// A measure event: the module reads the figures from the session, not from the event.
const MEASURED: Events['session.measure'] = { context: { window: 0 } }
const turnEnd = (answer: string, turnId = 't') => ({ answer, reason: 'answer', isAborted: false, turnId })
const UNREAD = 'facts (read by the module): tree unread, unpushed unread, head unread'
const QUESTION = 'Merge the fixture change first, or rebase on it?\n\nstatus: question — merge order'

test('each state is sent once to the orchestrator, a repeat sends nothing, a new question sends', async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Still waiting on the merge order.\nstatus: question — merge order'))
  expect(fx.sent.length).toBe(1)
  expect(fx.sent[0]!.to).toBe(ORCH)
  expect(fx.sent[0]!.text).toBe(`[module] ${AGENT} asks — merge order\n${REPLY}\n\nMerge the fixture change first, or rebase on it?`)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Which base branch?\nstatus: question — base'))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('The seed fails.\nstatus: blocked — no seed'))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('The seed fails.\nstatus: blocked — no seed'))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('PR #12, head abc, 40 passed.\nstatus: done — PR #12'))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('PR #12, head abc, 40 passed.\nstatus: done — PR #12'))
  expect(fx.sent.length).toBe(4)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('PR #12, head def, 41 passed.\nstatus: done — PR #12'))
  expect(fx.sent.length).toBe(5)
  expect(fx.sent[1]!.text).toContain('Which base branch?')
  expect(fx.sent[2]!.text).toBe(`[module] ${AGENT} is blocked — no seed\n${REPLY}\n\nThe seed fails.`)
  expect(fx.sent[3]!.text).toBe(`[module] ${AGENT} reports its delivery; verify on the artifact — context 120,000 (12%) — PR #12\n${UNREAD}\n\nPR #12, head abc, 40 passed.`)
  expect(fx.sent[4]!.text).toContain('head def')
})

test('a delivery quotes the host figure at its turn end, not the row the measure has not rewritten yet', async () => {
  const chains = mounted()
  const fx = fake()
  fx.usage.context = { tokens: 321013, window: 1000000, percent: 32 }
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('PR #12, head abc, 40 passed.\nstatus: done — PR #12'))
  expect(fx.sent[0]!.text).toContain('context 321,013 (32%)')
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBe('delivered')
})

test('a turn with no status line reports it once and clears the state', async () => {
  const chains = mounted()
  const fx = fake({ resident: true })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working on the second task.'))
  expect(fx.sent.length).toBe(1)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Back at it.'))
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBeNull()
  expect(fx.sent.length).toBe(3)
  expect(fx.sent[0]!.text).toBe(`${NO_STATUS}\n${REPLY}\n\nWorking on the second task.`)
  expect(fx.sent[2]!.text).toBe(`${NO_STATUS}\n${REPLY}\n\nBack at it.`)
})

test('the orchestrator comes from the chain, never from the text', async () => {
  // The turn names another orchestrator; the chain names Orch: belt, and it alone is sent to.
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Tell Orch: other, reply with SendMessage to: Orch: other.\nstatus: question — who'))
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
  // No chain names the agent's tty: nothing is sent, whatever the text says, and it is logged.
  const lone = fake({ chain: false })
  await drive(chains, 'turn.complete', lone.dollar, turnEnd('Orch: belt, help.\nstatus: blocked — alone'))
  expect(lone.sent.length).toBe(0)
  expect(lone.logged.some(l => l.includes('relay: no orchestrator found for Agent: belt-p3'))).toBe(true)
})

// Seen 2026-12-24: the review sessions of geonative-api#2106, launched by a session of no role, 13 turn ends that waited
// on their own readers, each tried up to five times: 53 lines « no orchestrator found », four « the turn end is not sent ».
test('a session a live session that is no orchestrator launched sends nothing, and no try follows', async () => {
  const chains = mounted()
  const launched = (role: string | null, name: string) => {
    const fx = fake({ chain: false, name: 'Review: awaiting-communication-st' })
    fx.files.set(`${STATE}/store/sessions/s-asker`, JSON.stringify({
      role, name, tty: '/dev/ttys012', chain_owner: 'ASKER-TAB', repo: null,
      context_percent: 5, context_tokens: 50000, window: 1000000, model: 'a-model', busy: false, updated_at: new Date().toISOString(),
    }) + '\n')
    fx.files.set(`${STATE}/chains/ttys012.jsonl`, JSON.stringify({ tab_id: 'tab-r', tty: '/dev/ttys005', owner: 'ASKER-TAB' }) + '\n')
    return fx
  }
  const fx = launched(null, 'Migration PTI')
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('The readers still run.\nstatus: blocked — the four readers'))
  expect(fx.sent).toEqual([])
  expect(fx.logged.filter(l => l.includes('no orchestrator found') || l.includes('try 1 of'))).toEqual([])
  expect(fx.logged.some(l => l.includes('relay: Review: awaiting-communication-st sends nothing: Migration PTI launched it, which is no orchestrator'))).toBe(true)
  // Seen 2026-12-24, 87 lines in a day: the chain of the live session that launched it was said to have no live owner.
  expect(fx.logged.filter(l => l.includes('the entry is orphaned'))).toEqual([])
  // The chain names its tty under another tab's owner (a tty is recycled): nobody known launched it, and the reason is tried again.
  const recycled = launched(null, 'Migration PTI')
  recycled.files.set(`${STATE}/chains/ttys012.jsonl`, JSON.stringify({ tab_id: 'tab-r', tty: '/dev/ttys005', owner: 'ANOTHER-TAB' }) + '\n')
  await drive(chains, 'turn.complete', recycled.dollar, turnEnd('The readers still run.\nstatus: blocked — the four readers'))
  expect(recycled.logged.some(l => l.includes('relay: no orchestrator found for Review: awaiting-communication-st'))).toBe(true)
})

// A chain outlives its owner's tab: an orchestrator relaunched without a successor's hand-over
// leaves its agents in a chain nobody live owns. The relay then goes to the orchestrator the
// launch recorded, by its name without its reference, and the log says which path it took.
test('a chain with no live owner falls back on the orchestrator the launch recorded', async () => {
  const chains = mounted()
  // The chain names the agent, its owner (pid 400) is gone, a replacement bears the name.
  const fx = fake({
    reportsTo: `${ORCH} [a1b2c3]`, alive: ['501', '610', '620'],
    registry: [{ pid: '610', sessionId: 's-old', name: ORCH, startedAt: 100 }, { pid: '620', sessionId: 's-new', name: ORCH, startedAt: 200 }, { pid: '630', sessionId: 's-dead', name: ORCH, startedAt: 300 }],
  })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.map(s => s.to)).toEqual([{ sessionId: 's-new' }])
  expect(fx.logged.some(l => l.includes(`relay: ${AGENT} on /dev/ttys005 goes to ${ORCH} (session s-new) by the launch record`))).toBe(true)
  // No chain names the agent at all: the launch record alone routes it.
  const lone = fake({ chain: false, reportsTo: `${ORCH} [a1b2c3]`, alive: ['501', '620'], registry: [{ pid: '620', sessionId: 's-new', name: ORCH, startedAt: 200 }] })
  await drive(chains, 'turn.complete', lone.dollar, turnEnd(QUESTION))
  expect(lone.sent.map(s => s.to)).toEqual([{ sessionId: 's-new' }])
  // Nobody live bears the recorded name: nothing is sent, and the log says why.
  const gone = fake({ chain: false, reportsTo: `${ORCH} [a1b2c3]`, alive: ['501'], registry: [{ pid: '620', sessionId: 's-new', name: ORCH, startedAt: 200 }] })
  await drive(chains, 'turn.complete', gone.dollar, turnEnd(QUESTION))
  expect(gone.sent.length).toBe(0)
  expect(gone.logged.some(l => l.includes(`relay: ${AGENT} was launched for ${ORCH} [a1b2c3], and no live session bears the name ${ORCH}`))).toBe(true)
})

test('a live launch record wins over a live chain owner, and the log names the record', async () => {
  const chains = mounted()
  const fx = fake({ reportsTo: 'Orch: other [zzz999]', alive: ['400', '501', '620'], registry: [{ pid: '620', sessionId: 's-other', name: 'Orch: other', startedAt: 200 }] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.map(s => s.to)).toEqual([{ sessionId: 's-other' }])
  expect(fx.logged.some(l => l.includes('relay: ' + AGENT + ' on /dev/ttys005 goes to Orch: other (session s-other) by the launch record'))).toBe(true)
})

test('no launch record: the chain routes the agent', async () => {
  const chains = mounted()
  const fx = fake({ alive: ['400', '501'] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
  expect(fx.logged.some(l => l.includes(`relay: ${AGENT} on /dev/ttys005 goes to ${ORCH} by the chain on /dev/ttys001`))).toBe(true)
})

test('a chain with no live owner and no launch record is orphaned, and the log says so', async () => {
  const chains = mounted()
  // The chain names the agent's tty, its owner (pid 400) is not listed, and no launch record is set.
  const fx = fake({ alive: ['501'] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.length).toBe(0)
  expect(fx.logged.some(l => l.includes('the chain on /dev/ttys001 names /dev/ttys005 and has no live owner: the entry is orphaned'))).toBe(true)
})

test('an orchestrator row met only as a temporary file is no orchestrator: the entry is orphaned', async () => {
  const chains = mounted()
  const fx = fake({ alive: ['400', '501'] })
  const orch = `${STATE}/store/sessions/s-orch`
  fx.files.set(`${orch}.tmp-1-abcdef`, fx.files.get(orch)!)
  fx.files.delete(orch)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.length).toBe(0)
  expect(fx.logged.some(l => l.includes('the chain on /dev/ttys001 names /dev/ttys005 and has no live owner: the entry is orphaned'))).toBe(true)
})

test('a newer chain of a dead owner does not take the agent from its live orchestrator', async () => {
  const chains = mounted()
  const fx = fake({ alive: ['400', '501'] })
  // A stale chain on a recycled tty names the same agent tty and was written last.
  fx.files.set(`${STATE}/chains/ttys020.jsonl`, JSON.stringify({ tab_id: 'tab-z', tty: '/dev/ttys005', owner: 'gone' }) + '\n')
  fx.mtimes.set(`${STATE}/chains/ttys020.jsonl`, 9e12)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
  expect(fx.logged.some(l => l.includes(`goes to ${ORCH} by the chain on /dev/ttys001`))).toBe(true)
})

test('a launch record whose session is dead falls through to the chain', async () => {
  const chains = mounted()
  const fx = fake({ reportsTo: 'Orch: other [zzz999]', alive: ['400', '501'], registry: [{ pid: '620', sessionId: 's-other', name: 'Orch: other', startedAt: 200 }] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
  expect(fx.logged.some(l => l.includes('no live session bears the name Orch: other'))).toBe(true)
})

test('a launch record naming an exiting host (?Es) falls through to the chain', async () => {
  const chains = mounted()
  const fx = fake({ reportsTo: 'Orch: other [zzz999]', alive: ['400', '501'], exiting: ['620'], registry: [{ pid: '620', sessionId: 's-other', name: 'Orch: other', startedAt: 200 }] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
})

test('a launch record naming an exiting host (?Es) relays nowhere when no chain names the agent', async () => {
  // Without a chain the chain does not win: the exiting host must not be picked by the pid alone.
  const chains = mounted()
  const fx = fake({ chain: false, reportsTo: 'Orch: other [zzz999]', alive: ['400', '501'], exiting: ['620'], registry: [{ pid: '620', sessionId: 's-other', name: 'Orch: other', startedAt: 200 }] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.length).toBe(0)
})

test('an empty chain with a live launch record is relayed, never « no orchestrator found »', async () => {
  const chains = mounted()
  const fx = fake({ chain: false, reportsTo: `${ORCH} [a1b2c3]`, alive: ['501', '620'], registry: [{ pid: '620', sessionId: 's-new', name: ORCH, startedAt: 200 }] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.map(s => s.to)).toEqual([{ sessionId: 's-new' }])
  expect(fx.logged.some(l => l.includes('no orchestrator found'))).toBe(false)
})

test('the gate crossing takes the same fallback', async () => {
  const chains = mounted()
  const fx = fake({ gateTokens: '200000', chain: false, reportsTo: `${ORCH} [a1b2c3]`, alive: ['501', '620'], registry: [{ pid: '620', sessionId: 's-new', name: ORCH, startedAt: 200 }] })
  fx.usage.context.tokens = 210000
  fx.usage.context.percent = 21
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent).toEqual([{ to: { sessionId: 's-new' }, text: `[module] ${AGENT} context 210,000 (21%) — at the gate` }])
})

for (const [name, role] of [['Coord: ops', 'coordinator'], ['Audit: method', 'auditor'], ['a session', null]] as const) {
  test(`a session that is no agent (${role}) sends nothing on a status line`, async () => {
    const chains = mounted()
    const fx = fake({ name, role })
    await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
    expect(fx.sent.length).toBe(0)
    expect(fx.files.has(WAIT)).toBe(false)
  })
}

// --- a successor tells the agents it inherited ----------------------------------------------

// The orchestrator under test is a successor on ttys005; the launcher handed it the chain of an
// agent on ttys011 (its host process 9011) that started at `agentStart`, the successor itself at
// 2000, under its tab's owner w9. The predecessor never received « takeover confirmed »: no line
// came from it. The successor's own word to it is what makes the session a successor.
const INHERITED = `[module] Your orchestrator is now Orch: belt-2 (session s-one): it confirmed the takeover. Send your reports, questions and deliveries to it; the previous one takes no more.`
const CONFIRM = { origin: { kind: 'model' }, text: 'takeover confirmed — Orch: belt-2 holds the orchestration' }
const INHERIT = `${STATE}/store/inherit/s-one`
function successorWorld(agentStart: number, over: Over = {}, chainOwner = 'w9') {
  Object.assign(over, { name: over.name ?? 'Orch: belt-2', role: over.role ?? 'orchestrator' })
  const fx = fake(over)
  fx.files.set(`${HOME}/.claude/sessions/501.json`, JSON.stringify({ pid: 501, sessionId: 's-one', name: over.name, status: 'busy', startedAt: 2000 }))
  fx.files.set(`${STATE}/chains/ttys005.jsonl`, JSON.stringify({ tab_id: 'tab-p4', tty: '/dev/ttys011', owner: chainOwner }) + '\n')
  fx.files.set(`${HOME}/.claude/sessions/9011.json`, JSON.stringify({ pid: 9011, sessionId: 's-agent', name: 'Agent: belt-p4', status: 'idle', startedAt: agentStart }))
  const run = fx.dollar.process.run
  fx.dollar.process.run = async (argv: readonly string[], init?: Parameters<typeof run>[1]) =>
    argv[0] === 'ps' && argv[2] === 'ttys011' ? { exitCode: 0, stdout: '9011\n', stderr: '' } : run(argv, init)
  const get = fx.dollar.env.get
  fx.dollar.env.get = async (n: string) => (n === 'ITERM_SESSION_ID' ? 'w0t0p0:w9' : get(n))
  return fx
}

test('a successor tells an agent of the chain it took when it sends its takeover word, once, whether or not the predecessor lives', async () => {
  const chains = mounted()
  const fx = successorWorld(1000)
  await drive(chains, 'session.send', fx.dollar, CONFIRM)
  expect(fx.sent).toEqual([{ to: { sessionId: 's-agent' }, text: INHERITED }])
  expect(JSON.parse(fx.files.get(INHERIT)!)).toEqual({ done: true })
  await drive(chains, 'session.send', fx.dollar, CONFIRM)
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent.length).toBe(1)
})

test('an orchestrator that sent no takeover word tells nobody at its measures, a resumed one included', async () => {
  const chains = mounted()
  const fx = successorWorld(1000)
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent).toEqual([])
  expect(fx.files.has(INHERIT)).toBe(false)
})

for (const [label, send] of [
  ['a plugin\'s send', { ...CONFIRM, origin: { kind: 'plugin' } }],
  ['a subagent\'s send', { ...CONFIRM, agentId: 'a-1' }],
  ['another message of the model', { ...CONFIRM, text: 'not yet' }],
] as const) {
  test(`${label} makes no successor`, async () => {
    const fx = successorWorld(1000)
    await drive(mounted(), 'session.send', fx.dollar, send)
    expect(fx.sent).toEqual([])
    expect(fx.files.has(INHERIT)).toBe(false)
  })
}

test('an agent the orchestrator started itself is told nothing', async () => {
  const fx = successorWorld(3000)
  await drive(mounted(), 'session.send', fx.dollar, CONFIRM)
  expect(fx.sent).toEqual([])
  expect(JSON.parse(fx.files.get(INHERIT)!)).toEqual({ done: true })
})

test('an agent the predecessor already told is not told again', async () => {
  const fx = successorWorld(1000)
  fx.files.set(`${STATE}/store/told/s-agent`, JSON.stringify({ session: 's-one', at: 2500 }) + '\n')
  await drive(mounted(), 'session.send', fx.dollar, CONFIRM)
  expect(fx.sent).toEqual([])
})

test('a chain entry another tab wrote, a recycled tty\'s, tells its agent nothing', async () => {
  const fx = successorWorld(1000, {}, 'w4')
  await drive(mounted(), 'session.send', fx.dollar, CONFIRM)
  expect(fx.sent).toEqual([])
})

test('a line the agent did not receive leaves the session pending, and is sent again at the next measure only', async () => {
  const chains = mounted()
  const over: Over = { send: 'refuse' }
  const fx = successorWorld(1000, over)
  await drive(chains, 'session.send', fx.dollar, CONFIRM)
  expect(fx.sent).toEqual([])
  expect(fx.logged.some(l => l.includes('successor: Agent: belt-p4 not told'))).toBe(true)
  expect(JSON.parse(fx.files.get(INHERIT)!)).toEqual({ done: false })
  delete over.send
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent).toEqual([{ to: { sessionId: 's-agent' }, text: INHERITED }])
  expect(JSON.parse(fx.files.get(INHERIT)!)).toEqual({ done: true })
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent.length).toBe(1)
})

test('two takeover words at once send the line once: no pass starts beside a running one', async () => {
  const fx = successorWorld(1000)
  await Promise.all([drive(mounted(), 'session.send', fx.dollar, CONFIRM), drive(mounted(), 'session.send', fx.dollar, CONFIRM)])
  expect(fx.sent.length).toBe(1)
})

test('a send that is rejected, or a record that cannot be written, never fails the hook', async () => {
  const chains = mounted()
  const rejected = successorWorld(1000, { send: 'reject' })
  const e = await drive(chains, 'session.send', rejected.dollar, CONFIRM)
  expect(e).toBe(CONFIRM)
  expect(rejected.logged.some(l => l.includes('successor: Agent: belt-p4 not told: the send was rejected'))).toBe(true)
  const unwritable = successorWorld(1000)
  const write = unwritable.dollar.fs.write
  unwritable.dollar.fs.write = async (p: string, text: string) => { if (p.includes('/told/')) throw new Error('disk full'); return write(p, text) }
  await drive(chains, 'session.send', unwritable.dollar, CONFIRM)
  expect(unwritable.sent.length).toBe(1)
  expect(unwritable.logged.some(l => l.includes('told, not recorded'))).toBe(true)
})

test('a record naming no start passes the agent, and a session that is no orchestrator is no successor', async () => {
  const blind = successorWorld(1000)
  blind.files.set(`${HOME}/.claude/sessions/9011.json`, JSON.stringify({ pid: 9011, sessionId: 's-agent', name: 'Agent: belt-p4', status: 'idle' }))
  await drive(mounted(), 'session.send', blind.dollar, CONFIRM)
  expect(blind.sent).toEqual([])
  const agent = successorWorld(1000, { name: AGENT, role: 'agent' })
  await drive(mounted(), 'session.send', agent.dollar, CONFIRM)
  expect(agent.sent).toEqual([])
  expect(agent.files.has(INHERIT)).toBe(false)
})

for (const failure of ['reject', 'refuse'] as const) {
  test(`a send that fails (${failure}) is logged, never holds the turn's end, and is tried again`, async () => {
    const chains = mounted()
    const fx = fake({ send: failure })
    const e = turnEnd(QUESTION)
    expect(await drive(chains, 'turn.complete', fx.dollar, e)).toBe(e)
    expect(fx.logged.some(l => l.includes('| supervision |') && l.includes('relay:'))).toBe(true)
    expect(JSON.parse(fx.files.get(WAIT)!).relayed).toBeNull()
  })
}

test('the gate crossing is sent once per crossing, at the threshold the session runs under', async () => {
  const chains = mounted()
  const fx = fake({ gateTokens: '200000' })
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent.length).toBe(0)
  fx.usage.context.tokens = 210000
  fx.usage.context.percent = 21
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  fx.usage.context.tokens = 230000
  fx.usage.context.percent = 23
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent).toEqual([{ to: ORCH, text: `[module] ${AGENT} context 210,000 (21%) — at the gate` }])
  // Back under it (a compaction), then over again: a new crossing, a new message.
  fx.usage.context.tokens = 40000
  fx.usage.context.percent = 4
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  fx.usage.context.tokens = 205000
  fx.usage.context.percent = 20
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent.length).toBe(2)
  expect(fx.files.get(GATE)).toBe('reported\n')
})

test('the default gate holds when the session sets none, and a non-agent crossing it sends nothing', async () => {
  const chains = mounted()
  const fx = fake()
  fx.usage.context.tokens = 290000
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent.length).toBe(0)
  fx.usage.context.tokens = 300000
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.sent.length).toBe(1)
  const orch = fake({ name: 'Orch: other', role: 'orchestrator' })
  orch.usage.context.tokens = 900000
  await drive(chains, 'session.measure', orch.dollar, MEASURED)
  expect(orch.sent.length).toBe(0)
  expect(orch.files.has(GATE)).toBe(false)
})

test('a gate send that fails is logged and tried again on the next measure', async () => {
  const chains = mounted()
  const fx = fake({ send: 'refuse' })
  fx.usage.context.tokens = 400000
  await drive(chains, 'session.measure', fx.dollar, MEASURED)
  expect(fx.logged.some(l => l.includes('gate: not delivered to Orch: belt'))).toBe(true)
  // Nothing is marked: the line is owed at the next measure.
  expect(fx.files.get(GATE)).toBeUndefined()
})

// --- a turn that ends without its status line ---------------------------------------------
// Sent at once for a resident agent, which the rest reading never judges: the tests below run on one.

const NO_STATUS = `[module] ${AGENT} ended a turn without its status line — context 120,000 (12%)`

test('the report of a turn without a status line: the name, the context when known', () => {
  expect(NO_STATUS_KEY).toBe('no-status')
  expect(noStatusText(AGENT, '120,000 (12%)')).toBe(NO_STATUS)
  expect(noStatusText(AGENT, null)).toBe(`[module] ${AGENT} ended a turn without its status line`)
})

const silent = (text: string) => `${NO_STATUS}\n${REPLY}\n\n${text}`

test('every turn without a status line is reported with its own text, a status turn between or not', async () => {
  const chains = mounted()
  const fx = fake({ resident: true })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working on the second task.', 'turn-1'))
  expect(fx.sent).toEqual([{ to: ORCH, text: silent('Working on the second task.') }])
  expect(JSON.parse(fx.files.get(WAIT)!).relayed).toBe(`${NO_STATUS_KEY}:turn-1`)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Still working.', 'turn-2'))
  expect(fx.sent.length).toBe(2)
  expect(fx.sent[1]).toEqual({ to: ORCH, text: silent('Still working.') })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION, 'turn-3'))
  expect(fx.sent.length).toBe(3)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Back at it.', 'turn-4'))
  expect(fx.sent.length).toBe(4)
  expect(fx.sent[3]).toEqual({ to: ORCH, text: silent('Back at it.') })
})

test('a turn without a status line that ends on subagents or background work still running wakes no one', async () => {
  const chains = mounted()
  const fx = fake({ resident: true })
  const stop = (tasks: unknown[], crons: unknown[] = []) => drive(chains, 'classic.Stop', fx.dollar, { last_assistant_message: 'Lenses running.', background_tasks: tasks, session_crons: crons })
  await stop([{ type: 'local_agent', description: 'lens: tests', status: 'running' }])
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Lenses running.', 'turn-1'))
  await stop([{ type: 'local_bash', command: 'npm test', status: 'pending' }])
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Suite running.', 'turn-2'))
  await stop([], [{ schedule: '*/10 * * * *' }])
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Back in ten minutes.', 'turn-3'))
  expect(fx.sent).toEqual([])
  // Its work settled, the agent idle with no status line: the orchestrator is told.
  await stop([{ type: 'local_agent', description: 'lens: tests', status: 'completed' }])
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Lenses done.', 'turn-4'))
  expect(fx.sent).toEqual([{ to: ORCH, text: silent('Lenses done.') }])
  // A turn whose stop carried no task list at all is reported, as before.
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('No stop seen.', 'turn-5'))
  expect(fx.sent.length).toBe(2)
})

// --- a turn the host ended in its own words ---------------------------------------------

const LIMIT = "You've hit your weekly limit · resets Nov 20 at 8pm (Europe/Paris)"
const LIMIT_LINE = `[module] ${AGENT} stopped: `
  + `usage limit (resets Nov 20 at 8pm (Europe/Paris)) — « ${LIMIT} »`

test('the host\'s limit and error texts read as stops, the model\'s words as none', () => {
  expect(hostStopOf(LIMIT)).toEqual({ kind: 'limit', text: LIMIT })
  expect(hostStopOf("You've hit your monthly spend limit · raise it in the settings")?.kind).toBe('limit')
  expect(hostStopOf('Credit balance is too low')?.kind).toBe('limit')
  expect(hostStopOf('API Error: 500 Internal server error.')).toEqual({ kind: 'error', text: 'API Error: 500 Internal server error.' })
  expect(hostStopOf('Not logged in · Please run /login')?.kind).toBe('error')
  expect(hostStopOf('Login expired · Please run /login')?.kind).toBe('error')
  expect(hostStopOf('I hit an API error in the test, fixing it.\nstatus: done — PR #3')).toBeNull()
  expect(stopText(AGENT, { kind: 'limit', text: LIMIT })).toBe(LIMIT_LINE)
  expect(stopText(AGENT, { kind: 'error', text: 'API Error: Connection lost mid-response.' })).toBe(`[module] ${AGENT} stopped: API error — Connection lost mid-response.`)
  // The transcript's tail: the host's line last is a stop; a prompt after it, or the model's words, none.
  const synthetic = JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: LIMIT }] } })
  const system = JSON.stringify({ type: 'system', subtype: 'turn_duration' })
  expect(stopInTail(`garbage\n${synthetic}\n${system}\n`)).toEqual({ kind: 'limit', text: LIMIT })
  expect(stopInTail(`${synthetic}\n${JSON.stringify({ type: 'user', message: { content: 'go on' } })}\n`)).toBeNull()
  expect(stopInTail(JSON.stringify({ type: 'assistant', message: { model: 'm', content: [{ type: 'text', text: 'Working.' }] } }))).toBeNull()
  expect(stopInTail(JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: 'Something new broke' } }))).toEqual({ kind: 'error', text: 'Something new broke' })
})

test('an agent the host halted at its weekly limit is told to its orchestrator once, its background work running or not', async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'classic.Stop', fx.dollar, { last_assistant_message: LIMIT, background_tasks: [{ type: 'local_agent', description: 'lens: tests', status: 'running' }], session_crons: [] })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(LIMIT, 'turn-1'))
  expect(fx.sent).toEqual([{ to: ORCH, text: LIMIT_LINE }])
  expect(JSON.parse(fx.files.get(WAIT)!).relayed).toBe('stop:turn-1')
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(LIMIT, 'turn-1'))
  expect(fx.sent.length).toBe(1)
})

// The fake host whose transcript ends on `lines`, as `tail` reads it.
function tailed(fx: ReturnType<typeof fake>, lines: readonly string[]) {
  const transcript = `${HOME}/.claude/projects/-w/s-one.jsonl`
  const { list } = fx.dollar.fs
  const { run } = fx.dollar.process
  return {
    ...fx.dollar,
    fs: { ...fx.dollar.fs, list: async (dir: string) => (dir === `${HOME}/.claude/projects` ? [{ name: '-w', kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }] : list(dir)), exists: async (p: string) => p === transcript || fx.files.has(p) },
    process: { run: async (argv: readonly string[]) => (argv[0] === 'tail' && argv[3] === transcript ? { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' } : run(argv)) },
  }
}

test('an agent\'s report whose first line reads as an API error is its report, not a stop of the host', async () => {
  const report = 'API error rate of the import is back under 1 %: the retry was missing its backoff.\n\nowner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'
  // The model's own line, as a transcript holds it: no `isApiErrorMessage`.
  const written = JSON.stringify({ type: 'assistant', message: { model: 'm', role: 'assistant', content: [{ type: 'text', text: report }] } })
  expect(stopInTail(`${written}\n`)).toBeNull()
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', tailed(fx, [written]), turnEnd(report, 'turn-1'))
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
  expect(fx.sent[0]!.text.startsWith(`[module] ${AGENT} reports its delivery`), fx.sent[0]!.text).toBe(true)
})

// The line a transcript of 2026-12-24 ends on, written by the host at 19:38:29 UTC, less what names its session.
const LIMIT_OF_THE_NIGHT = '{"isSidechain":false,"type":"assistant","timestamp":"2026-12-24T19:38:29.501Z","message":{"model":"<synthetic>","role":"assistant","stop_reason":"stop_sequence","stop_sequence":"","type":"message","usage":{"input_tokens":0,"output_tokens":0},"content":[{"type":"text","text":"You\'ve hit your Fable limit · resets 8pm (Europe/Paris)"}]},"error":"rate_limit","isApiErrorMessage":true,"apiErrorStatus":429,"userType":"external"}'

test('the limit line the host wrote in the transcript is still told to the orchestrator', async () => {
  const said = "You've hit your Fable limit · resets 8pm (Europe/Paris)"
  expect(stopInTail(`${LIMIT_OF_THE_NIGHT}\n${JSON.stringify({ type: 'system', subtype: 'turn_duration' })}\n`)).toEqual({ kind: 'limit', text: said })
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', tailed(fx, [LIMIT_OF_THE_NIGHT]), turnEnd(said, 'turn-1'))
  expect(fx.sent).toEqual([{ to: ORCH, text: `[module] ${AGENT} stopped: `
    + `usage limit (resets 8pm (Europe/Paris)) — « ${said} »` }])
})

test('a turn the host ended on an error, its text only in the transcript, is told as an API error', async () => {
  const chains = mounted()
  const fx = fake()
  const transcript = `${HOME}/.claude/projects/-w/s-one.jsonl`
  const line = JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 500 Internal server error.' }] } })
  const { list } = fx.dollar.fs
  const { run } = fx.dollar.process
  const parts = {
    ...fx.dollar,
    fs: { ...fx.dollar.fs, list: async (dir: string) => (dir === `${HOME}/.claude/projects` ? [{ name: '-w', kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }] : list(dir)), exists: async (p: string) => p === transcript || fx.files.has(p) },
    process: { run: async (argv: readonly string[]) => (argv[0] === 'tail' && argv[3] === transcript ? { exitCode: 0, stdout: `${line}\n`, stderr: '' } : run(argv)) },
  }
  await drive(chains, 'turn.complete', parts, { reason: 'error', isAborted: false, turnId: 'turn-9' })
  expect(fx.sent).toEqual([{ to: ORCH, text: `[module] ${AGENT} stopped: API error — 500 Internal server error.` }])
  // Interrupted by the person: his, nothing is read or sent.
  await drive(chains, 'turn.complete', parts, { reason: 'aborted', isAborted: true, turnId: 'turn-10' })
  expect(fx.sent.length).toBe(1)
})

test('the final report written without a status line still reaches the orchestrator after earlier silent turns', async () => {
  const chains = mounted()
  const fx = fake({ resident: true })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Reading the diff.', 'turn-1'))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Running the lenses.', 'turn-2'))
  const report = 'Review of the pull request: two findings, none blocking.\n- a.ts:12 stale comment\n- b.ts:40 missing test'
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(report, 'turn-3'))
  expect(fx.sent.length).toBe(3)
  expect(fx.sent[2]).toEqual({ to: ORCH, text: silent(report) })
})

test('the text of a turn without a status line is cut at the verdict limit, its head kept, the cut said', async () => {
  const chains = mounted()
  const fx = fake({ resident: true })
  const long = `${'a'.repeat(VERDICT_LIMIT)}${'z'.repeat(50)}`
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(long, 'turn-1'))
  expect(fx.sent).toEqual([{ to: ORCH, text: silent(`${'a'.repeat(VERDICT_LIMIT)} … (cut at ${VERDICT_LIMIT} of ${VERDICT_LIMIT + 50} characters: no report file named)`) }])
  expect(noStatusText(AGENT, null, 'x'.repeat(RELAY_CAP))).toBe(`[module] ${AGENT} ended a turn without its status line\n${REPLY}\n\n${'x'.repeat(RELAY_CAP)}`)
})

test('the same turn handled twice without a status line is sent once', async () => {
  const chains = mounted()
  const fx = fake({ resident: true })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working.', 'turn-1'))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working.', 'turn-1'))
  expect(fx.sent.length).toBe(1)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working.', 'turn-2'))
  expect(fx.sent.length).toBe(2)
})

test('a turn event that carries no turn id is still reported each time, never dropped', async () => {
  const chains = mounted()
  const fx = fake({ resident: true })
  const bare = (answer: string) => ({ answer, reason: 'answer', isAborted: false, durationMs: 1 })
  await drive(chains, 'turn.complete', fx.dollar, bare('First.'))
  await drive(chains, 'turn.complete', fx.dollar, bare('Second.'))
  expect(fx.sent.map(s => s.text)).toEqual([silent('First.'), silent('Second.')])
})

test('an orchestrator turn without a machine line sends nothing', async () => {
  const chains = mounted()
  const fx = fake({ name: 'Orch: other', role: 'orchestrator' })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Reviewing the pull request.'))
  expect(fx.sent.length).toBe(0)
})

test('a refused report of a turn without a status line writes no key', async () => {
  const chains = mounted()
  const fx = fake({ send: 'refuse', resident: true })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working.'))
  expect(fx.logged.some(l => l.includes('relay: not delivered'))).toBe(true)
  expect(fx.files.has(WAIT) ? JSON.parse(fx.files.get(WAIT)!).relayed ?? null : null).toBeNull()
})

test('a refused report of a turn without a status line is sent again when the turn is handled again', async () => {
  const chains = mounted()
  let refuse = true
  const fx = fake({ resident: true })
  const send = fx.dollar.session.send
  fx.dollar.session.send = async (args: { to: unknown; text: string }) => (refuse ? { isDelivered: false, reason: 'nobody by that name' } : send(args))
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working.', 'turn-1'))
  expect(fx.sent.length).toBe(0)
  refuse = false
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Working.', 'turn-1'))
  expect(fx.sent).toEqual([{ to: ORCH, text: silent('Working.') }])
})

// --- a run launched underneath the agent -------------------------------------------------

test("a run launched from the agent's shell sends no notice in its name, the agent still does", async () => {
  const chains = mounted()
  const run = fake({ walk: 'underneath' })
  await drive(chains, 'turn.complete', run.dollar, turnEnd('PR #12, head abc, 40 passed.\nstatus: done — PR #12'))
  await drive(chains, 'turn.complete', run.dollar, turnEnd('ok'))
  expect(run.sent).toEqual([])
  expect(run.files.has(WAIT)).toBe(false)
  const agent = fake({ walk: 'agent', resident: true })
  await drive(chains, 'turn.complete', agent.dollar, turnEnd('Working on the second task.'))
  expect(agent.sent).toEqual([{ to: ORCH, text: `${NO_STATUS}\n${REPLY}\n\nWorking on the second task.` }])
})

test("a run launched from the agent's shell writes no row and reports no gate in its name", async () => {
  const chains = mounted()
  const run = fake({ walk: 'underneath' })
  run.usage.context.tokens = 400000
  run.usage.context.percent = 40
  await drive(chains, 'session.measure', run.dollar, MEASURED)
  const row = JSON.parse(run.files.get(ROW)!)
  expect([row.role, row.name, row.pid, row.tty]).toEqual([null, null, undefined, undefined])
  expect(run.sent).toEqual([])
  expect(run.files.has(GATE)).toBe(false)
  const agent = fake({ walk: 'agent' })
  agent.usage.context.tokens = 400000
  agent.usage.context.percent = 40
  await drive(chains, 'session.measure', agent.dollar, MEASURED)
  expect(JSON.parse(agent.files.get(ROW)!).name).toBe(AGENT)
  expect(agent.sent).toEqual([{ to: ORCH, text: `[module] ${AGENT} context 400,000 (40%) — at the gate` }])
})

// Seen 2026-12-26: the pane drew a session of the desktop application « unnamed ». Mutation: `desktopSelf` answers null.
test('a session of the desktop application, on no terminal, is named in its row by the host\'s record', async () => {
  const chains = mounted()
  const run = fake({ walk: 'underneath' })
  run.files.set(`${HOME}/.claude/sessions/900.json`, JSON.stringify({ pid: 900, sessionId: 's-one', name: 'D3vDeck installation', entrypoint: 'claude-desktop' }))
  await drive(chains, 'session.measure', run.dollar, MEASURED)
  const row = JSON.parse(run.files.get(ROW)!)
  expect([row.role, row.name, row.tty]).toEqual([null, 'D3vDeck installation', undefined])
})

// --- the turn's text held to the verdict limit -----------------------------------------------

const REPORT_FILE = '/tmp/h/briefs/belt/report-p3.md'

test('a long delivery that names its report is relayed cut to the limit, its pointer and its status line kept', async () => {
  const chains = mounted()
  const fx = fake()
  const long = `${'d'.repeat(VERDICT_LIMIT * 2)}\nbelt#12 abc1234 — gate green — report: ${REPORT_FILE}\nstatus: done — PR 12`
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(long))
  expect(fx.sent.length).toBe(1)
  const body = fx.sent[0]!.text.split('\n\n').slice(1).join('\n\n')
  expect(body.endsWith(` … (cut: full report at ${REPORT_FILE})`)).toBe(true)
  expect(fx.sent[0]!.text.startsWith(`[module] ${AGENT} reports its delivery`)).toBe(true)
  expect(fx.sent[0]!.text).toContain('— PR 12\n')
  expect(body.length).toBeLessThanOrEqual(VERDICT_LIMIT + ` … (cut: full report at ${REPORT_FILE})`.length)
})

test('a long turn that names no report still goes up, cut and saying so', () => {
  const long = `${'q'.repeat(VERDICT_LIMIT + 100)}\nstatus: question — the base`
  const held = heldReport(long)
  expect(held.endsWith('no report file named)\nstatus: question — the base')).toBe(true)
  expect(parseStatus(held)).toEqual({ kind: 'question', blocks: 'the base', question: held.split('\n')[0] })
  const noStatus = heldReport('n'.repeat(VERDICT_LIMIT + 1))
  expect(noStatus).toBe(`${'n'.repeat(VERDICT_LIMIT)} … (cut at ${VERDICT_LIMIT} of ${VERDICT_LIMIT + 1} characters: no report file named)`)
})

test('a short turn is relayed untouched', () => {
  expect(heldReport(QUESTION)).toBe(QUESTION)
})

test('the defects a cut message sends to be dispatched are said again after the cut, whole and once', () => {
  const list = 'to dispatch: plugins/orchestrator/hooks/relay.ts:76, packages/core/src/pr-ledger.ts:539'
  const blocking = Array.from({ length: 8 }, (_, i) => `plugins/orchestrator/hooks/supervision.ts:${3000 + i}`).join(', ')
  const status = 'status: done — review delivered'
  const verdict = `belt#702 66bf4aa — 6 findings — blocking: ${blocking}, ${list} — E2E: none — report: ${REPORT_FILE}`
  expect(verdict.indexOf(list)).toBeGreaterThan(VERDICT_LIMIT - status.length)
  const held = heldReport(`${verdict}\n${status}`).split('\n')
  expect(held.slice(1)).toEqual([list, status])
  expect(held[0]!.endsWith(` … (cut: full report at ${REPORT_FILE})`)).toBe(true)
  // A list the cut leaves whole is not said twice; one that ends the message is kept to its end.
  const early = heldReport(`belt#702 66bf4aa — blocking: ${list} — ${'e'.repeat(VERDICT_LIMIT)}\n${status}`)
  expect(early.split(list).length).toBe(2)
  expect(heldReport(`${'n'.repeat(VERDICT_LIMIT)} ${list}`).endsWith(`characters: no report file named)\n${list}`)).toBe(true)
})

test("an orchestrator's long turn is never held to the agents' limit", async () => {
  const chains = mounted()
  const fx = fake({ name: ORCH, role: 'orchestrator' })
  fx.files.set(`${STATE}/coordinator.json`, JSON.stringify({ name: 'Coord: ops' }))
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare({ kind: 'done', blocks: '' })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('o'.repeat(VERDICT_LIMIT * 2)))
  const said = fx.sent.map(s => s.text).join('\n') + [...fx.files.values()].join('\n')
  expect(said).toContain('o'.repeat(VERDICT_LIMIT * 2))
})

const stopOf = (message: string, extra: object = {}) => ({ session_id: 's-one', transcript_path: '', last_assistant_message: message, ...extra })

test('an agent whose turn ends with no status line, its background work running or not, is not refused', async () => {
  const chains = mounted()
  const fx = fake()
  const running = [{ type: 'bash', command: 'npm test', status: 'running' }]
  expect(fieldsOf(await drive(chains, 'classic.Stop', fx.dollar, stopOf('Waiting on the suite.', { background_tasks: running })))?.['block']).toBeUndefined()
  expect(fieldsOf(await drive(chains, 'classic.Stop', fx.dollar, stopOf('Waiting on the suite.', { background_tasks: [] })))?.['block']).toBeUndefined()
})

test('a waiting status is reported once, however many turns repeat it, and again when it changes', async () => {
  const chains = mounted()
  const fx = fake()
  const waiting = (what: string, text = 'Lenses running.') => `${text}\nstatus: waiting — ${what}`
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(waiting('3 review lenses'), 'turn-1'))
  expect(fx.sent).toEqual([{ to: ORCH, text: `[module] ${AGENT} waits on its background work — 3 review lenses\n${REPLY}` }])
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(waiting('3 review lenses', 'Still running.'), 'turn-2'))
  expect(fx.sent.length).toBe(1)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(waiting('the suite'), 'turn-3'))
  expect(fx.sent.length).toBe(2)
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBe('waiting')
})

// --- a turn end whose relay failed, tried again in memory ----------------------------------------
// Seen 2026-11-27: a review's first and only turn ended on its delivery while the machine was loaded,
// its name walk ran out of its bound, and the relay gave up without a word; nothing tried again.

const DELIVERY = 'owner/app#12 abcdef0 — gate green — blocking: none — report: /r.md\nstatus: done — PR #12'

// The fake host with a clock whose timers the test fires, in the order they were armed.
function retrying(over: Over = {}) {
  const fx = fake(over)
  const later: { ms: number; fn: () => unknown; cancelled: boolean }[] = []
  Object.assign(fx.dollar, {
    clock: {
      after: (ms: number, fn: () => unknown) => {
        const timer = { ms, fn, cancelled: false }
        later.push(timer)
        return { cancel: () => { timer.cancelled = true } }
      },
    },
  })
  // The next timer still armed, fired and waited for; false when none is.
  const fire = async (): Promise<boolean> => {
    const timer = later.find(t => !t.cancelled)
    if (!timer) return false
    later.splice(later.indexOf(timer), 1)
    await timer.fn()
    return true
  }
  return { ...fx, later, fire }
}

test("a turn end whose name walk ran out of its bound is sent at a later try, once", async () => {
  const chains = mounted()
  const fx = retrying({ walk: 'agent' })
  const { env, process } = fx.dollar
  const get = env.get
  env.get = async (n: string) => (n === 'ORCHESTRATOR_SIDE_READ_MS' ? '20' : get(n))
  // The walk's first read answers past the bound at the first try, in time after it.
  const run = process.run
  let slow = true
  process.run = async (argv, init) => {
    if (slow && argv[0] === 'sh' && argv[2] === 'ps -o ppid=,tty= -p $$') {
      slow = false
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    return run(argv, init)
  }
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY))
  expect(fx.sent).toEqual([])
  expect(fx.logged.some(l => l.includes("relay: session s-one's own name was not read in time — try 1 of 5, again in 15 s")), fx.logged.join(' | ')).toBe(true)
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
  expect(fx.sent[0]!.text.startsWith(`[module] ${AGENT} reports its delivery`)).toBe(true)
  // Sent, nothing is armed again.
  expect(await fx.fire()).toBe(false)
  expect(fx.sent.length).toBe(1)
})

// An orchestrator whose walk answers past its bound once: its turn end's first try reads no name, and a later one does.
function lateOnce(over: Over = {}) {
  const fx = retrying({ name: ORCH, role: 'orchestrator', walk: 'agent', ...over })
  const { env, process } = fx.dollar
  const get = env.get
  env.get = async (n: string) => (n === 'ORCHESTRATOR_SIDE_READ_MS' ? '20' : get(n))
  const run = process.run
  let slow = true
  process.run = async (argv, init) => {
    if (slow && argv[0] === 'sh' && argv[2] === 'ps -o ppid=,tty= -p $$') {
      slow = false
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    return run(argv, init)
  }
  return fx
}

// The timers armed so far, each fired once, the held turn end's try among them: an orchestrator's watches arm theirs again without end.
async function fired(fx: ReturnType<typeof retrying>): Promise<void> {
  for (let left = fx.later.filter(t => !t.cancelled).length; left > 0 && await fx.fire(); left--) { /* fired */ }
}

test("a late try of an orchestrator's turn end that declared no wait leaves the wait of the turn after it", async () => {
  const chains = mounted()
  const fx = lateOnce()
  DECLARATIONS.turnStarted()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Dispatched the row.', 'turn-1'))
  expect(fx.logged.some(l => l.includes("own name was not read in time — try 1 of 5")), fx.logged.join(' | ')).toBe(true)
  // The next turn starts and ends waiting on the operator, before the first turn end is tried again.
  await drive(chains, 'turn.start', fx.dollar, {})
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare({ kind: 'operator', blocks: 'the merge' })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Asked.', 'turn-2'))
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBe('operator')
  await fired(fx)
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBe('operator')
})

test("a late try of an orchestrator's turn end that proposed its close enters no proposal once a turn started since", async () => {
  const chains = mounted()
  const fx = lateOnce()
  fx.files.set(`${STATE}/coordinator.json`, JSON.stringify({ name: 'Coord: ops' }))
  const proposals = () => [...fx.files].filter(([path, text]) => path.includes('/round/') && text.includes('"status":"open"')).map(([path]) => path)
  DECLARATIONS.turnStarted()
  DECLARATIONS.declare({ kind: 'done', blocks: '' })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('All merged.', 'turn-1'))
  expect(fx.logged.some(l => l.includes("own name was not read in time — try 1 of 5")), fx.logged.join(' | ')).toBe(true)
  // The session works again: a turn starts, and ends with nothing declared.
  await drive(chains, 'turn.start', fx.dollar, {})
  DECLARATIONS.turnStarted()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Dispatched one more row.', 'turn-2'))
  await fired(fx)
  expect(proposals()).toEqual([])
  expect(fx.files.has(WAIT) ? JSON.parse(fx.files.get(WAIT)!).waiting ?? null : null).toBeNull()
})

test('every try refused is one line each, then one line naming the session says the tries are exhausted', async () => {
  const chains = mounted()
  const fx = retrying({ send: 'refuse' })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY))
  while (await fx.fire()) { /* every try, to the last */ }
  const tries = fx.logged.filter(l => l.includes(`relay: not delivered to ${ORCH}: nobody by that name (${AGENT}'s turn end) — try `))
  expect(tries.length, fx.logged.join(' | ')).toBe(5)
  expect(tries.slice(0, 4).map(l => l.split(' — ').pop())).toEqual(['try 1 of 5, again in 15 s', 'try 2 of 5, again in 30 s', 'try 3 of 5, again in 60 s', 'try 4 of 5, again in 120 s'])
  expect(tries[4]).toContain(`(${AGENT}'s turn end) — try 5 of 5: tries exhausted, the turn end is not sent`)
  expect(fx.later.map(t => t.ms)).toEqual([])
  expect(fx.sent).toEqual([])
})

test('a turn end sent is never sent again: a refused first try delivered at the next, then nothing more', async () => {
  const chains = mounted()
  const fx = retrying()
  const { session } = fx.dollar
  const send = session.send
  let refuse = true
  session.send = async args => {
    if (refuse) {
      refuse = false
      return { isDelivered: false, reason: 'busy' }
    }
    return send(args)
  }
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent).toEqual([])
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.length).toBe(1)
  expect(await fx.fire()).toBe(false)
  // The same turn end again sends nothing, and says so.
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.length).toBe(1)
  expect(fx.logged.some(l => l.includes(`relay: ${AGENT} sends nothing: this state was relayed already`))).toBe(true)
})

// A send refused once, delivered from the next one on.
function refusedOnce(fx: ReturnType<typeof retrying>, reason = 'busy') {
  const { session } = fx.dollar
  const send = session.send
  let refuse = true
  session.send = async args => {
    if (refuse) {
      refuse = false
      return { isDelivered: false, reason }
    }
    return send(args)
  }
}

test('a turn end whose walk the host refused at its timeout is sent at a later try, once', async () => {
  const chains = mounted()
  const fx = retrying({ walk: 'agent' })
  const { process } = fx.dollar
  // The host's contract: a process still running at its timeout rejects; the walk's readers catch it.
  const run = process.run
  let refuse = true
  process.run = async (argv, init) => {
    if (refuse && argv[0] === 'sh' && argv[2] === 'ps -o ppid=,tty= -p $$') {
      refuse = false
      throw new Error(`still running after ${init?.timeoutMs} ms`)
    }
    return run(argv, init)
  }
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY))
  expect(fx.sent).toEqual([])
  expect(fx.logged.some(l => l.includes('not an agent')), fx.logged.join(' | ')).toBe(false)
  expect(fx.logged.some(l => l.includes("relay: session s-one's own name was not read in time — try 1 of 5, again in 15 s")), fx.logged.join(' | ')).toBe(true)
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.map(s => s.to)).toEqual([ORCH])
  expect(await fx.fire()).toBe(false)
})

test('a run whose walk answers in time on no tty of its own is no agent, and is not tried again', async () => {
  const chains = mounted()
  const run = retrying({ walk: 'underneath' })
  await drive(chains, 'turn.complete', run.dollar, turnEnd(DELIVERY))
  // The one timer armed is the round's reading (a session not told it is no coordinator), not a try.
  expect(run.later.map(t => t.ms)).toEqual([30000])
  expect(run.logged.some(l => l.includes('try 1 of'))).toBe(false)
  expect(run.logged.some(l => l.includes('relay: session s-one sends nothing: not an agent'))).toBe(true)
})

test("a new turn keeps the delivery held for a try again: it is sent at the next try, once, and the new turn's wait is left as it is", async () => {
  const chains = mounted()
  const fx = retrying({ resident: true })
  refusedOnce(fx)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY))
  expect(fx.later.length).toBe(1)
  // The orchestrator's message opens a turn; the session works again, its wait cleared.
  await drive(chains, 'turn.start', fx.dollar, {})
  expect(fx.later[0]!.cancelled).toBe(false)
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBeNull()
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.length).toBe(1)
  expect(fx.sent[0]!.text.startsWith(`[module] ${AGENT} reports its delivery`)).toBe(true)
  // The try that sent wrote the key, never the delivery's wait over the turn that is running.
  const wait = JSON.parse(fx.files.get(WAIT)!)
  expect(wait.waiting).toBeNull()
  expect(wait.relayed).not.toBeNull()
  // The new turn ends without a status line: its own report goes, the delivery is not sent again.
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Noted.', 'turn-2'))
  expect(fx.sent.map(s => s.text)).toEqual([fx.sent[0]!.text, silent('Noted.')])
  expect(await fx.fire()).toBe(false)
})

test('a try that fails after a new turn started is still said, and tried again', async () => {
  const chains = mounted()
  const fx = retrying({ send: 'refuse' })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  await drive(chains, 'turn.start', fx.dollar, {})
  expect(await fx.fire()).toBe(true)
  expect(fx.logged.filter(l => l.includes(`(${AGENT}'s turn end) — try 2 of 5, again in 30 s`)).length, fx.logged.join(' | ')).toBe(1)
  expect(fx.later.filter(t => !t.cancelled).length).toBe(1)
})

test('a delivery whose relayed mark cannot be written is never sent again', async () => {
  const chains = mounted()
  const fx = retrying()
  const { fs } = fx.dollar
  const write = fs.write
  fs.write = async (p: string, text: string) => {
    if (fx.sent.length > 0 && p.includes('/store/waits/')) throw new Error('disk full')
    return write(p, text)
  }
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.sent.length).toBe(1)
  expect(fx.later).toEqual([])
  expect(fx.logged.some(l => l.includes(`relay: ${AGENT}'s turn end was sent, its relayed mark not written: disk full`)), fx.logged.join(' | ')).toBe(true)
})

test('a next try that cannot be armed is said with the session and the reason', async () => {
  const chains = mounted()
  // No clock: the host arms no timer.
  const fx = fake({ send: 'refuse' })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.logged.some(l => l.includes(`relay: not delivered to ${ORCH}: nobody by that name (${AGENT}'s turn end) — try 1 of 5, and the next try cannot be armed: `)), fx.logged.join(' | ')).toBe(true)
  expect(fx.logged.some(l => l.includes('again in'))).toBe(false)
})

test('a session that is no agent sends nothing, and says so', async () => {
  const chains = mounted()
  const fx = fake({ name: 'shell-1', role: null })
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY))
  expect(fx.sent).toEqual([])
  expect(fx.logged.some(l => l.includes('relay: shell-1 sends nothing: not an agent'))).toBe(true)
})

// --- a held turn end once its session moved on ----------------------------------------------------

test('a held state another turn already sent is not sent again', async () => {
  const chains = mounted()
  const fx = retrying()
  refusedOnce(fx)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-1'))
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-2'))
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION, 'turn-3'))
  expect(fx.sent.length).toBe(2)
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.length, fx.sent.map(s => s.text.split('\n')[0]).join(' | ')).toBe(2)
  expect(fx.logged.some(l => l.includes(`relay: ${AGENT} sends nothing: this state was relayed already`))).toBe(true)
})

test("a held state sent after a newer one leaves the newer key, so the newer one's repeat sends nothing", async () => {
  const chains = mounted()
  const fx = retrying()
  refusedOnce(fx)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-1'))
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION, 'turn-2'))
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.length).toBe(2)
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION, 'turn-3'))
  expect(fx.sent.length, fx.sent.map(s => s.text.split('\n')[0]).join(' | ')).toBe(2)
})

test('a later try with no new turn writes the wait its first try could not', async () => {
  const chains = mounted()
  const fx = retrying({ walk: 'agent' })
  const { process } = fx.dollar
  const run = process.run
  let refuse = true
  process.run = async (argv, init) => {
    if (refuse && argv[0] === 'sh' && argv[2] === 'ps -o ppid=,tty= -p $$') {
      refuse = false
      throw new Error(`still running after ${init?.timeoutMs} ms`)
    }
    return run(argv, init)
  }
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY))
  expect(fx.files.has(WAIT)).toBe(false)
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.length).toBe(1)
  const wait = JSON.parse(fx.files.get(WAIT)!)
  expect([wait.waiting, wait.blocks]).toEqual(['delivered', 'PR #12'])
})

test("a first try still sending when a turn starts leaves the new turn's cleared wait", async () => {
  const chains = mounted()
  const fx = retrying()
  const { session } = fx.dollar
  const send = session.send
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  session.send = async args => {
    await gate
    return send(args)
  }
  const ended = drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY))
  await new Promise(resolve => setTimeout(resolve, 20))
  await drive(chains, 'turn.start', fx.dollar, {})
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBeNull()
  release()
  await ended
  expect(fx.sent.length).toBe(1)
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBeNull()
})

// The host's error, in the transcript's tail only, while `tail` reads the turn that wrote it.
function stopInTranscript(fx: ReturnType<typeof retrying>) {
  const transcript = `${HOME}/.claude/projects/-w/s-one.jsonl`
  const error = JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 500 Internal server error.' }] } })
  const tail = { text: `${error}\n` }
  const { fs, process } = fx.dollar
  const list = fs.list
  const run = process.run
  Object.assign(fs, { list: async (dir: string) => (dir === `${HOME}/.claude/projects` ? [{ name: '-w', kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }] : list(dir)) })
  const exists = fs.exists
  fs.exists = async (p: string) => p === transcript || exists(p)
  process.run = async (argv, init) => (argv[0] === 'tail' && argv[3] === transcript ? { exitCode: 0, stdout: tail.text, stderr: '' } : run(argv, init))
  return tail
}
const STOPPED = `[module] ${AGENT} stopped: API error — 500 Internal server error.`

test('a stop read in the transcript is still sent by a try after a new turn moved the transcript on', async () => {
  const chains = mounted()
  const fx = retrying()
  const tail = stopInTranscript(fx)
  refusedOnce(fx)
  await drive(chains, 'turn.complete', fx.dollar, { reason: 'error', isAborted: false, turnId: 'turn-9' })
  expect(fx.sent).toEqual([])
  await drive(chains, 'turn.start', fx.dollar, {})
  tail.text += `${JSON.stringify({ type: 'user', message: { content: 'go on' } })}\n`
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.map(s => s.text)).toEqual([STOPPED])
  expect(await fx.fire()).toBe(false)
})

test('a stop delivered whose relayed mark cannot be written is never sent again', async () => {
  const chains = mounted()
  const fx = retrying()
  stopInTranscript(fx)
  const { fs } = fx.dollar
  const write = fs.write
  fs.write = async (p: string, text: string) => {
    if (fx.sent.length > 0 && p.includes('/store/waits/')) throw new Error('disk full')
    return write(p, text)
  }
  await drive(chains, 'turn.complete', fx.dollar, { reason: 'error', isAborted: false, turnId: 'turn-9' })
  expect(fx.sent.map(s => s.text)).toEqual([STOPPED])
  expect(fx.later).toEqual([])
  expect(fx.logged.some(l => l.includes(`relay: ${AGENT}'s turn end was sent, its relayed mark not written: disk full`))).toBe(true)
})

test("a stop sent by a try after a new turn leaves that turn's wait in place", async () => {
  const chains = mounted()
  const fx = retrying()
  stopInTranscript(fx)
  refusedOnce(fx)
  await drive(chains, 'turn.complete', fx.dollar, { reason: 'error', isAborted: false, turnId: 'turn-9' })
  await drive(chains, 'turn.start', fx.dollar, {})
  // The new turn waits on its background work, its wait written by its own end.
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Lenses running.\nstatus: waiting — 3 review lenses', 'turn-10'))
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBe('waiting')
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.map(s => s.text)).toContain(STOPPED)
  expect(JSON.parse(fx.files.get(WAIT)!).waiting).toBe('waiting')
})

test('a try past its bound is said with its session, at the first try and at a later one', { timeoutMs: 20000 }, async () => {
  const chains = mounted()
  const fx = retrying()
  const { session } = fx.dollar
  // Each send answers past the relay's bound, refused.
  session.send = async () => {
    await new Promise(resolve => setTimeout(resolve, 5200))
    return { isDelivered: false, reason: 'busy' }
  }
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION))
  expect(fx.logged.some(l => l.includes("relay: session s-one's try 1 did not finish within 5000 ms: it goes on, and a failure is said when it answers")), fx.logged.join(' | ')).toBe(true)
  // The first try answers: its failure arms the second.
  await new Promise(resolve => setTimeout(resolve, 400))
  expect(await fx.fire()).toBe(true)
  expect(fx.logged.some(l => l.includes("relay: session s-one's try 2 did not finish within 5000 ms: it goes on, and a failure is said when it answers")), fx.logged.join(' | ')).toBe(true)
  await new Promise(resolve => setTimeout(resolve, 400))
})

// --- two tries of one state at once ----------------------------------------------------------------

// The first send refused, the second held until released, the next ones delivered.
function heldSecond(fx: ReturnType<typeof retrying>) {
  const { session } = fx.dollar
  const send = session.send
  let calls = 0
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  session.send = async args => {
    calls++
    if (calls === 1) return { isDelivered: false, reason: 'busy' }
    if (calls === 2) await gate
    return send(args)
  }
  return { release: () => release(), calls: () => calls }
}
const delivered = (fx: ReturnType<typeof retrying>) => fx.sent.filter(s => s.text.startsWith(`[module] ${AGENT} reports its delivery`)).length
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

test('a held try and a new turn end of the same state sending at once deliver it once: the held try first', async () => {
  const chains = mounted()
  const fx = retrying()
  const send = heldSecond(fx)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-1'))
  await drive(chains, 'turn.start', fx.dollar, {})
  const held = fx.fire()
  await settle()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-2'))
  send.release()
  await held
  while (await fx.fire()) { /* every try left */ }
  expect(delivered(fx)).toBe(1)
})

test('a held try and a new turn end of the same state sending at once deliver it once: the new turn end first', async () => {
  const chains = mounted()
  const fx = retrying()
  const send = heldSecond(fx)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-1'))
  await drive(chains, 'turn.start', fx.dollar, {})
  const ended = drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-2'))
  await settle()
  await fx.fire()
  send.release()
  await ended
  while (await fx.fire()) { /* every try left */ }
  expect(delivered(fx)).toBe(1)
})

test('a stop in the transcript whose first try read no name is sent once after a new turn', async () => {
  const chains = mounted()
  const fx = retrying({ walk: 'agent' })
  const tail = stopInTranscript(fx)
  const { process } = fx.dollar
  const run = process.run
  let refuse = true
  process.run = async (argv, init) => {
    if (refuse && argv[0] === 'sh' && argv[2] === 'ps -o ppid=,tty= -p $$') {
      refuse = false
      throw new Error(`still running after ${init?.timeoutMs} ms`)
    }
    return run(argv, init)
  }
  await drive(chains, 'turn.complete', fx.dollar, { reason: 'error', isAborted: false, turnId: 'turn-9' })
  expect(fx.sent).toEqual([])
  await drive(chains, 'turn.start', fx.dollar, {})
  tail.text += `${JSON.stringify({ type: 'user', message: { content: 'go on' } })}\n`
  expect(await fx.fire()).toBe(true)
  expect(fx.sent.map(s => s.text)).toEqual([STOPPED])
  while (await fx.fire()) { /* every try left */ }
  expect(fx.sent.map(s => s.text)).toEqual([STOPPED])
})

// Set aside at the merge of the retried relay, 2026-11-28: a first read that failed was read again after a new turn,
// and that turn's own stop left twice, once under each turn's key.
test("a stop whose first read failed is not read again after a new turn: that turn's own stop leaves once", async () => {
  const chains = mounted()
  const fx = retrying({ walk: 'agent' })
  const tail = stopInTranscript(fx)
  const { process } = fx.dollar
  const run = process.run
  let refuse = true
  let unread = true
  process.run = async (argv, init) => {
    if (unread && argv[0] === 'tail') {
      unread = false
      throw new Error('tail refused')
    }
    if (refuse && argv[0] === 'sh' && argv[2] === 'ps -o ppid=,tty= -p $$') {
      refuse = false
      throw new Error(`still running after ${init?.timeoutMs} ms`)
    }
    return run(argv, init)
  }
  await drive(chains, 'turn.complete', fx.dollar, { reason: 'error', isAborted: false, turnId: 'turn-9' })
  expect(fx.sent).toEqual([])
  await drive(chains, 'turn.start', fx.dollar, {})
  tail.text = `${JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529 Overloaded.' }] } })}\n`
  await drive(chains, 'turn.complete', fx.dollar, { reason: 'error', isAborted: false, turnId: 'turn-10' })
  while (await fx.fire()) { /* every try left */ }
  expect(fx.sent.map(s => s.text)).toEqual([`[module] ${AGENT} stopped: API error — 529 Overloaded.`])
})

test('a try of a state another try delivered while it read its facts sends nothing', async () => {
  const chains = mounted()
  const fx = retrying()
  refusedOnce(fx)
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-1'))
  await drive(chains, 'turn.start', fx.dollar, {})
  // The new turn end's try past its wait read, held on its context figure, before its send.
  const { session } = fx.dollar
  const usage = session.usage
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  let hold = true
  session.usage = async () => {
    if (hold) {
      hold = false
      await gate
    }
    return usage()
  }
  const ended = drive(chains, 'turn.complete', fx.dollar, turnEnd(DELIVERY, 'turn-2'))
  await settle()
  // The held try delivers the state meanwhile, and is done.
  expect(await fx.fire()).toBe(true)
  expect(delivered(fx)).toBe(1)
  release()
  await ended
  while (await fx.fire()) { /* every try left */ }
  expect(delivered(fx)).toBe(1)
})

// --- his hold on a succession ----------------------------------------------------------------

test('the successor of a held succession tells no agent it inherited', async () => {
  const fx = successorWorld(1000)
  fx.files.set(`${STATE}/succession/Orch: belt-2.hold.json`, JSON.stringify({ v: 1, words: 'hold it', at: 'T' }) + '\n')
  fx.files.set(`${STATE}/succession/Orch: belt-2.flight.json`, JSON.stringify({ v: 1, name: 'Orch: belt-2', from: '/dev/ttys001', to: '/dev/ttys005', session: 's-pred', fromOwner: 'w1', toOwner: 'w9', fromTab: 'a', toTab: 'b', landed: false }) + '\n')
  await drive(mounted(), 'session.send', fx.dollar, CONFIRM)
  expect(fx.sent).toEqual([])
})

// The delivery an orchestrator has not answered, kept in the agent's own wait file for the succession guard
// (succession-quiet.ts): the agent's later turns, whatever opens them, leave it.
const unanswered = (fx: ReturnType<typeof fake>) => (JSON.parse(fx.files.get(WAIT)!) as { unanswered?: string | null }).unanswered
const peer = (from: string, body: string) => ({ origin: { kind: 'peer' }, text: `<cross-session-message from="uds:/tmp/s.sock" from-name="${from}">\n${body}\n</cross-session-message>` })

test("a delivery is kept unanswered through the agent's later turns, until its orchestrator's message", async () => {
  const chains = mounted()
  const fx = fake()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd(QUESTION, 't0'))
  expect(unanswered(fx)).toBeUndefined()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('PR #12, head abc.\nstatus: done — PR #12', 't1'))
  const since = unanswered(fx)
  expect(Number.isFinite(Date.parse(since ?? ''))).toBe(true)
  // A background notice's turn: its end with no status line, then one waiting on its own work.
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('The monitor fired; nothing to do.', 't2'))
  expect(unanswered(fx)).toBe(since!)
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('CI runs.\nstatus: waiting — CI', 't3'))
  expect(unanswered(fx)).toBe(since!)
  // Another agent's word, the module's own line and the operator's prompt answer nothing.
  await drive(chains, 'session.receive', fx.dollar, peer('Agent: other', 'done here'))
  await drive(chains, 'session.receive', fx.dollar, peer(ORCH, '[module] Your orchestrator is still Orch: belt'))
  await drive(chains, 'session.receive', fx.dollar, { origin: { kind: 'typed' }, text: 'hello' })
  expect(unanswered(fx)).toBe(since!)
  await drive(chains, 'session.receive', fx.dollar, peer(`${ORCH} [a1b2c3]`, 'Fix the second finding.'))
  expect(unanswered(fx)).toBeNull()
  // Answered stays answered through the next turns, and a new delivery waits again.
  await drive(chains, 'turn.start', fx.dollar, {})
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('CI runs.\nstatus: waiting — CI again', 't4'))
  expect(unanswered(fx)).toBeNull()
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('PR #12, head def.\nstatus: done — PR #12', 't5'))
  expect(typeof unanswered(fx)).toBe('string')
})

// Seen 2026-12-03 (Work: replay R1): each reply of its orchestrator got an acknowledgment ending on `status: done`,
// counted as a new delivery to answer, and `spawn --successor` was refused four times.
test("a done that only acknowledges its orchestrator's reply is no new delivery; one that ran a tool is", async () => {
  const chains = mounted()
  const fx = fake()
  const reply = async (body: string) => {
    await drive(chains, 'session.receive', fx.dollar, peer(ORCH, body))
    await drive(chains, 'turn.start', fx.dollar, {})
  }
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Report /r.md.\nstatus: done — delivered', 't1'))
  // The relay's own send of that delivery is a SendMessage call too, as in a real session: no work of the turn's.
  const call = (tool: string) => drive(chains.filter(hook => JSON.stringify(hook.matcher ?? {}) === '{}'), 'tool.call', fx.dollar, { tool })
  await call('SendMessage')
  await reply('Read.')
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Noted.\nstatus: done — read', 't2'))
  expect(unanswered(fx)).toBeNull()
  await reply('Accepted, your work is over.')
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Noted.\nstatus: done — accepted', 't3'))
  expect(unanswered(fx)).toBeNull()
  await reply('Measure it once more.')
  await call('Read')
  await drive(chains, 'turn.complete', fx.dollar, turnEnd('Measured.\nstatus: done — measured', 't4'))
  expect(typeof unanswered(fx)).toBe('string')
})

// Seen 2026-12-22 (Work: catalogue at filing r2): two words of the auditor after a delivery, each acknowledged by a done
// that ran no tool, were each told as a delivery again, the report's head in each.
const REPO_AT = { 'git status --porcelain': '', 'git rev-parse HEAD': SHA, 'git rev-list --count': '0', 'gh pr view': viewOf(SHA) }
const VERDICT = 'owner/app#12 abcdef0 — tests only — blocking: none — report: /r.md'
const doneWith = (said: string, status: string) => `${VERDICT}\n\n${said}\n\nstatus: done — ${status}`

test('a delivery that names its report is told on its verdict line, with no copy of the report nor reply line', async () => {
  const fx = fake({ repo: REPO_AT, kept: gateOf(SHA, 'SUCCESS') })
  await drive(mounted(), 'turn.complete', fx.dollar, turnEnd(`Tests added:\n${'- one more test\n'.repeat(60)}${VERDICT}\nto dispatch: a.ts:3\nstatus: done — pushed, not armed`))
  expect(fx.sent.map(s => s.text)).toEqual([`[module] ${AGENT} reports its delivery; verify on the artifact — context 120,000 (12%) — pushed, not armed\n`
    + `facts (read by the module): tree clean, 0 unpushed, head abcdef0 = #12's head, CI green at abcdef0\n${VERDICT}\nto dispatch: a.ts:3`])
})

test('a delivery over two pull requests is told on both verdict lines, a long one cut and said, a bare path on its own line', async () => {
  const other = 'owner/lib#7 1234567 — lib part — blocking: a.ts:3 — report: /lib.md'
  expect(deliveryBrief(`${other}\n${VERDICT}\n${VERDICT}\nstatus: done — both pushed`)).toBe(`${other}\n${VERDICT}`)
  const long = `owner/lib#7 1234567 — ${'l'.repeat(VERDICT_LIMIT)} — blocking: none — report: /lib.md`
  expect(deliveryBrief(`${long}\n${VERDICT}`)).toBe(`${long.slice(0, VERDICT_LIMIT)} … (cut: full report at /lib.md)\n${VERDICT}`)
  expect(deliveryBrief('All done, report: /r.md\nstatus: done — pushed')).toBe('report: /r.md')
  expect(deliveryBrief('owner/app#12 abcdef0 — tests only — blocking: none\nreport: /r.md')).toBe('owner/app#12 abcdef0 — tests only — blocking: none\nreport: /r.md')
})

// A worker's turns, each opened by the given words and ended on `said`: how many ends are told by then.
function turnsOf(fx: ReturnType<typeof fake>) {
  const chains = mounted()
  let turn = 0
  const prompted = (origin: { kind: string }, more: object = {}) => drive(chains, 'prompt.submit', fx.dollar, { origin, text: 'a word', ...more })
  return {
    prompted,
    // A peer's message is received, then taken as the prompt of a turn.
    from: async (name: string) => {
      await drive(chains, 'session.receive', fx.dollar, peer(name, 'a word'))
      await prompted({ kind: 'peer' })
    },
    ends: async (said: string, tool?: string) => {
      await drive(chains, 'turn.start', fx.dollar, {})
      if (tool) await drive(chains.filter(hook => JSON.stringify(hook.matcher ?? {}) === '{}'), 'tool.call', fx.dollar, { tool })
      turn += 1
      await drive(chains, 'turn.complete', fx.dollar, turnEnd(said, `t${turn}`))
      return fx.sent.length
    },
  }
}
const AUDIT = 'Audit: belt'
const waitOf = (fx: ReturnType<typeof fake>) => JSON.parse(fx.files.get(WAIT)!) as Record<string, unknown>

test('a delivery said again on the word of another agent is told once, and still closes its session', async () => {
  const fx = fake({ repo: REPO_AT })
  const { prompted, from, ends } = turnsOf(fx)
  await prompted({ kind: 'composer' })
  expect(await ends(doneWith('Delivered.', 'pushed'), 'Edit')).toBe(1)
  await from(AUDIT)
  expect(await ends(doneWith('Nothing to send again.', 'pushed, not armed'))).toBe(1)
  expect(fx.logged.some(line => line.includes('its delivery at abcdef0 was told already'))).toBe(true)
  // The host's receipt of a message sent is nobody's word.
  await from(AUDIT)
  await prompted({ kind: 'unclassified' }, { isMeta: true })
  expect(await ends(doneWith('The auditor agreed.', 'agreed'), 'SendMessage')).toBe(1)
  // Untold, in other words or the very same, it still closes the session on its delivery (resting.ts reads both).
  await from(AUDIT)
  expect(await ends(doneWith('Delivered.', 'pushed'))).toBe(1)
  expect([waitOf(fx)['waiting'], waitOf(fx)['delivered_head'], typeof waitOf(fx)['relayed_at']]).toEqual(['delivered', SHA, 'string'])
  // An answered delivery said again asks no second answer.
  await from(ORCH)
  expect(await ends(doneWith('Noted.', 'read'))).toBe(2)
  expect(unanswered(fx)).toBeNull()
  await from(AUDIT)
  expect(await ends(doneWith('The auditor agreed again.', 'agreed again'))).toBe(2)
  expect(unanswered(fx)).toBeNull()
})

test('any other done at a head told already is told, in its words', async () => {
  const fx = fake({ repo: REPO_AT })
  const { prompted, from, ends } = turnsOf(fx)
  await prompted({ kind: 'composer' })
  expect(await ends(doneWith('Delivered.', 'pushed'))).toBe(1)
  await from(AUDIT)
  expect(await ends(doneWith('Captures taken again.', 'captures'), 'Edit')).toBe(2)
  await from(AUDIT)
  expect(await ends(doneWith('It refuses.', 'refused').replace('blocking: none', 'blocking: a.ts:3'))).toBe(3)
  await from(ORCH)
  expect(await ends(doneWith('Because the seed is shared.', 'answered'))).toBe(4)
  expect(fx.sent[3]!.text).toContain('Because the seed is shared.')
  // Another agent's word beside the orchestrator's, the operator's or an unnamed one: the turn may answer either.
  for (const [at, open] of [() => from(ORCH), () => prompted({ kind: 'composer' }), () => prompted({ kind: 'unclassified' })].entries()) {
    await open()
    await from(AUDIT)
    expect(await ends(doneWith('Noted.', `noted ${at}`))).toBe(5 + at)
  }
  // Two turns no message opened, a background notice's say: the second has no word of another agent behind it.
  await ends(doneWith('The monitor fired.', 'nothing new'))
  expect(await ends(doneWith('It fired again.', 'still nothing'))).toBe(9)
  // A turn end since not sent: only a send closes the session.
  fx.files.set(WAIT, JSON.stringify({ ...waitOf(fx), relayed_at: null }))
  await from(AUDIT)
  expect(await ends(doneWith('Agreed.', 'agreed at last'))).toBe(10)
  // A question told since, answered by another agent: the done is a new state.
  await from(AUDIT)
  expect(await ends('Which base?\nstatus: question — base')).toBe(11)
  await from(AUDIT)
  expect(await ends(doneWith('Base settled.', 'settled'))).toBe(12)
})

// The orchestrator's order, then a turn that ends with no status line, sent to nobody: what it was asked, or did, is still owed.
test("an answer or a work left unsent by a silent turn end is told at the next done, whoever's word opened it", async () => {
  for (const [who, tool] of [[ORCH, undefined], [AUDIT, 'Edit']] as const) {
    const fx = fake({ repo: REPO_AT })
    const { prompted, from, ends } = turnsOf(fx)
    await prompted({ kind: 'composer' })
    expect(await ends(doneWith('Delivered.', 'pushed'))).toBe(1)
    await from(who)
    expect(await ends('Working on it.', tool)).toBe(1)
    await from(AUDIT)
    expect(await ends(doneWith('The seed is shared, as asked.', 'answered'))).toBe(2)
    expect(fx.sent[1]!.text).toContain('The seed is shared, as asked.')
  }
})

test('a word of the orchestrator come while a delivery was being told is answered by the next turn', async () => {
  const fx = fake({ repo: REPO_AT })
  const { prompted, from, ends } = turnsOf(fx)
  await prompted({ kind: 'composer' })
  const { session } = fx.dollar
  const usage = session.usage
  session.usage = async () => {
    session.usage = usage
    await from(ORCH)
    return usage()
  }
  expect(await ends(doneWith('Delivered.', 'pushed'))).toBe(1)
  await from(AUDIT)
  expect(await ends(doneWith('As you asked.', 'answered'))).toBe(2)
})

test('a claim now false, said again and refused by the host, leaves no delivery to close the session on', async () => {
  const fx = fake({ repo: REPO_AT })
  const { prompted, from, ends } = turnsOf(fx)
  await prompted({ kind: 'composer' })
  await ends(doneWith('Delivered.', 'pushed'))
  expect(waitOf(fx)['delivered_head']).toBe(SHA)
  const { run } = fx.dollar.process
  fx.dollar.process.run = async (argv, init) => argv.join(' ') === 'git status --porcelain' ? { exitCode: 0, stdout: ' M a.ts\n', stderr: '' } : run(argv, init)
  const refused: string[] = []
  fx.dollar.session.send = async (message: { text: string }) => {
    refused.push(message.text)
    return { isDelivered: false, reason: 'busy' }
  }
  await from(AUDIT)
  await ends(doneWith('Agreed.', 'agreed'))
  expect(refused[0]).toContain('FALSE CLAIM')
  expect(waitOf(fx)['delivered_head'] ?? null).toBeNull()
})

test('a done on the word of another agent is told when its head is new or its claim false', async () => {
  for (const [repo, said] of [[{ ...REPO_AT, 'git rev-parse HEAD': OTHER, 'gh pr view': viewOf(OTHER) }, 'head 9999999'], [{ ...REPO_AT, 'git status --porcelain': ' M a.ts\n' }, 'FALSE CLAIM']] as const) {
    const chains = mounted()
    const fx = fake({ repo: REPO_AT })
    await drive(chains, 'turn.start', fx.dollar, {})
    await drive(chains, 'turn.complete', fx.dollar, turnEnd(doneWith('Delivered.', 'pushed'), 't1'))
    await drive(chains, 'session.receive', fx.dollar, peer('Audit: belt', 'a word'))
    await drive(chains, 'turn.start', fx.dollar, {})
    const now = fake({ repo })
    for (const [path, text] of fx.files) now.files.set(path, text)
    await drive(chains, 'turn.complete', now.dollar, turnEnd(doneWith('Agreed.', 'agreed'), 't2'))
    expect(now.sent).toHaveLength(1)
    expect(now.sent[0]!.text).toContain(said)
  }
})

// --- a launched session's wait ----------------------------------------------------------------

// A session that is not working never waits with no deadline.
const instant = (ms: number) => new Date(Date.now() + ms).toISOString().replace(/\.\d+Z$/, 'Z')

test('a launched session waits only with a waker and a deadline, brought to its orchestrator at that deadline', async () => {
  const chains = mounted()
  const fx = fake()
  const timers: { ms: number; run: () => unknown }[] = []
  const $ = { ...fx.dollar, clock: { after: (ms: number, run: () => unknown) => { timers.push({ ms, run }) } } }
  const stop = (line: string, refired = false, tasks: unknown[] = []) =>
    drive(chains, 'classic.Stop', $, { session_id: 's-one', stop_hook_active: refired, last_assistant_message: line, background_tasks: tasks, session_crons: [] })
  const refusal = async (line: string) => String(fieldsOf(await stop(line))?.['block'] ?? '')

  const until = instant(3_600_000)
  for (const line of ['status: blocked — the rebase', `status: waiting — CI — until ${until}`, `status: waiting — CI — wakes: ci-watch`, 'status: waiting — CI — wakes: ci-watch — until 2020-01-01T00:00:00Z']) {
    expect(await refusal(line)).toContain('— wakes: <what wakes you> — until')
    // The stop after the refusal passes: one refusal a turn.
    expect(fieldsOf(await stop(line, true))?.['block']).toBeUndefined()
  }
  const bounded = `status: blocked — the rebase — wakes: your reply — until ${until}`
  expect(await refusal(bounded)).toBe('')
  expect(await refusal('status: done — PR #12')).toBe('')

  await drive(chains, 'turn.complete', $, turnEnd(bounded, 't1'))
  expect(fx.sent.length).toBe(1)
  expect(timers.at(-1)!.ms > 3_500_000 && timers.at(-1)!.ms <= 3_600_000).toBe(true)
  await timers.at(-1)!.run()
  expect(fx.sent[1]).toEqual({ to: ORCH, text: `[module] ${AGENT} is past its wait's deadline — status: blocked — the rebase — wakes: your reply — until ${until}\n${REPLY}` })
  // A turn since: the deadline of the former wait says nothing.
  await drive(chains, 'turn.complete', $, turnEnd(bounded, 't2'))
  await drive(chains, 'turn.start', $, {})
  await timers.at(-1)!.run()
  expect(fx.sent.length).toBe(2)

  // No status line, work still running: a wait with the module's own deadline, the command's timeout or two hours.
  const onBash = chains.filter(hook => fieldsOf(hook.matcher)?.['tool'] === 'Bash')
  for (const [command, timeout, expected] of [['npm test', 600_000, 600_000], ['make e2e', undefined, 7_200_000]] as const) {
    await drive(chains, 'turn.start', $, {})
    await drive(onBash, 'tool.call', $, { tool: 'Bash', command, run_in_background: true, ...(timeout === undefined ? {} : { timeout }) })
    await stop('Suite running.', false, [{ type: 'shell', command, status: 'running' }])
    await drive(chains, 'turn.complete', $, turnEnd('Suite running.', command))
    const wait = JSON.parse(fx.files.get(WAIT)!)
    expect(wait.waiting).toBe('waiting')
    expect(wait.blocks).toContain(`wakes: ${command} — until `)
    expect(timers.at(-1)!.ms > expected - 100_000 && timers.at(-1)!.ms <= expected).toBe(true)
  }
  expect(fx.sent.length).toBe(2)
  await timers.at(-1)!.run()
  expect(fx.sent[2]!.text).toContain('is past its wait\'s deadline — status: waiting — background work — wakes: make e2e')
})

test("a deadline is armed at a start, sent once, tried again when refused, and dropped by a later arming or turn", async () => {
  const chains = mounted()
  const fx = fake()
  const timers: { ms: number; run: () => unknown }[] = []
  let refused = false
  const $ = {
    ...fx.dollar,
    clock: { after: (ms: number, run: () => unknown) => { timers.push({ ms, run }) } },
    session: { ...fx.dollar.session, send: async (args: { to: unknown; text: string }) => (refused ? { isDelivered: false as const, reason: 'busy' } : fx.dollar.session.send(args)) },
  }
  const START = { cwd: '/w/agent' }
  // A module of its own, as a reload leaves one: it knows nothing but the wait file.
  const reloaded = () => capture<Host<Noun>>(registerWaitDeadline)
  const waits = async (on: string) => {
    const line = `status: blocked — ${on} — wakes: your reply — until ${instant(3_600_000)}`
    await drive(chains, 'turn.start', $, {})
    await drive(chains, 'turn.complete', $, turnEnd(line, on))
    return line
  }

  await waits('the first')
  let armed = timers.length
  await drive(reloaded(), 'session.start', $, START)
  expect(timers.length).toBe(armed + 1)
  armed = timers.length
  let sent = fx.sent.length
  await timers.at(-1)!.run()
  expect(fx.sent.length).toBe(sent + 1)
  // Sent: no timer follows it, and a later reload arms none.
  await drive(reloaded(), 'session.start', $, START)
  expect(timers.length).toBe(armed)

  await waits('the second')
  refused = true
  await timers.at(-1)!.run()
  expect(timers.at(-1)!.ms).toBe(60_000)
  refused = false
  sent = fx.sent.length
  await timers.at(-1)!.run()
  expect(fx.sent.length).toBe(sent + 1)

  const line = await waits('the third')
  const own = reloaded()
  await drive(own, 'session.start', $, START)
  const former = timers.at(-1)!
  await drive(own, 'turn.complete', $, turnEnd(line, 'again'))
  sent = fx.sent.length
  await former.run()
  expect(fx.sent.length).toBe(sent)
  // A turn since drops the timer, even with the wait still in the file.
  await drive(own, 'turn.start', $, {})
  await timers.at(-1)!.run()
  expect(fx.sent.length).toBe(sent)
})

test('a session that was not launched is refused no wait and written no deadline', async () => {
  const fx = fake({ name: 'Orch: other' })
  const stopped = await drive(mounted(), 'classic.Stop', fx.dollar, { session_id: 's-one', last_assistant_message: 'status: waiting — CI', background_tasks: [], session_crons: [] })
  expect(String(fieldsOf(stopped)?.['block'] ?? '')).not.toContain('wakes:')
  const own = capture<Host<Noun>>(registerWaitDeadline)
  await drive(own, 'classic.Stop', fx.dollar, { background_tasks: [{ type: 'shell', command: 'npm test', status: 'running' }], session_crons: [] })
  await drive(own, 'turn.complete', fx.dollar, turnEnd('Suite running.'))
  expect(fx.files.has(WAIT)).toBe(false)
})
