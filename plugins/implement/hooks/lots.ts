// hooks/lots.ts
// The list of ready lots (`mcp__implement__lots`, `/lots`): read and written on a branch of
// the repository's own forge, so every machine sees one list. Each write names the commit it
// was decided on and the forge refuses it when another came first, which is what keeps two
// sessions off one lot. The decisions are lots-core.ts's.
import {
  afterTaking, AT_ONCE, AT_ONCE_MAX, atWork, carrierIn, forAgents, hasRoom, homeOf, isShort, launchedText, launchOf, LIST_BRANCH, LIST_DIR, listText, LOOK_MS, lotText, lotsGiven, NEXT_LOTS, nextLots, parseLot, preparing, standings, takenText, working,
  type Launch, type Lot, type Pull, type Seen, type Standing,
} from './lots-core.ts'
import { CHILD_CWD, fieldsOf, listOf, reasonOf, type Host, type On } from '../core/host.ts'

export const LOTS_TOOL = 'mcp__implement__lots'
const LOTS_COMMAND = 'lots'
const TRIES = 12

export type Agent = { readonly id: string; readonly type: string; readonly status: string }
// The host's calls on its agents, which core's type does not name.
export type Agents = { readonly agent: { list(): Promise<readonly Agent[]>; spawn(input: { prompt: string; description: string; subagentType: string }): Promise<{ readonly agentId?: string; readonly deny?: string }> } }
type Held = Host<'env' | 'fs' | 'process' | 'session' | 'tool' | 'command' | 'clock' | 'state'> & Agents

// Where this session takes its lots, how many it has at work at once, and when its free hands were last looked at.
const TAKING = { plugin: 'implement', key: 'taking' } as const
type Answer = { result: string; isError?: true }
type Fields = Readonly<Record<string, unknown>>

const LOTS_SPEC = {
  name: 'lots',
  description: [
    'The repository\'s list of work ready to take, shared by every session and machine.',
    '"list": what is finished and only to merge, free, to correct, under way, and silent for too long, read from the branches and pull requests.',
    '"take": the next free lots, two at work at once by default, one for you and one for an agent this launches; or the one named. No one else can take them.',
    '"add": prepares lots ("lots"), or rewrites one: cut a large task into parts that touch different files, a few ahead of those who take them.',
    '"back": frees a lot its session no longer works on. "done": closes one that ends with no pull request, "text" its result. A merged lot leaves by itself.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'take', 'add', 'back', 'done'] },
      name: { type: 'string', description: 'take, back, done: the lot' },
      count: { type: 'integer', description: 'take: the lots at work at once, yours included (default 2), each other one given to an agent: more when the machine has room, 1 for no agent' },
      text: { type: 'string', description: 'back: why; done: the result' },
      lots: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'short, in lower case with dashes' },
            title: { type: 'string' },
            brief: { type: 'string', description: 'all its taker needs, or the file that says it' },
            done: { type: 'string', description: 'the sentence that says when it is finished' },
            files: { type: 'array', items: { type: 'string' }, description: 'files or directories it touches' },
            after: { type: 'array', items: { type: 'string' }, description: 'lots that must be merged first' },
            branch: { type: 'string', description: 'default feat/<name>' },
            on: { type: 'string', description: 'only when one machine alone can do it: its host name, or "here"' },
          },
          required: ['name'],
        },
      },
      repo: { type: 'string', description: 'owner/name, overriding origin' },
      public: { type: 'boolean', description: 'add, where the list is in a public repository: nothing in these lots is private' },
    },
    required: ['action'],
  },
  isDeferred: false,
}

// UTF-8 in base 64, as the forge takes a file.
function base64(text: string): string {
  return btoa(encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))))
}

const text = (value: unknown): string => typeof value === 'string' ? value : ''

// One call of the forge: its data, and the text of its refusal when it gave one.
async function forge($: Held, path: string, body: unknown, method = 'POST'): Promise<{ data: Fields; error: string }> {
  const run = await $.process.run(['gh', 'api', path, '--method', method, '--input', '-'], { stdin: JSON.stringify(body), timeoutMs: 30_000, cwd: CHILD_CWD })
  let answer: Fields = {}
  try {
    answer = fieldsOf(JSON.parse(run.stdout)) ?? {}
  } catch { /* the refusal is in stderr */ }
  const said = listOf(answer['errors']).map(error => text(fieldsOf(error)?.['message'])).filter(line => line !== '').join('; ')
  const error = run.exitCode === 0 && said === '' ? '' : said || text(answer['message']) || run.stderr.trim() || `gh answered ${run.exitCode}`
  return { data: fieldsOf(answer['data']) ?? answer, error }
}

async function query($: Held, source: string, variables: Fields): Promise<Fields> {
  const { data, error } = await forge($, 'graphql', { query: source, variables })
  if (error !== '') throw new Error(error)
  return fieldsOf(data['repository']) ?? {}
}

// `home` holds the list, in `dir`: the project's own repository, or the one its `.implement.json` names.
type List = { home: string; dir: string; head: string | null; base: string; lots: Lot[]; isPublic: boolean }

const listPart = (dir: string): string => `ref(qualifiedName:"refs/heads/${LIST_BRANCH}"){target{oid}} object(expression:${JSON.stringify(`${LIST_BRANCH}:${dir}`)}){...on Tree{entries{name object{...on Blob{text}}}}}`

async function readList($: Held, repo: string): Promise<List> {
  const [owner, name] = repo.split('/')
  const project = await query($, `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){visibility defaultBranchRef{name} settings:object(expression:"HEAD:.implement.json"){...on Blob{text}} ${listPart(LIST_DIR)}}}`, { owner, name })
  const named = homeOf(text(fieldsOf(project['settings'])?.['text']))
  const isApart = named !== '' && named.toLowerCase() !== repo.toLowerCase()
  const dir = isApart ? `${LIST_DIR}/${name}` : LIST_DIR
  const [homeOwner, homeName] = named.split('/')
  const found = isApart ? await query($, `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){visibility ${listPart(dir)}}}`, { owner: homeOwner, name: homeName }) : project
  const head = text(fieldsOf(fieldsOf(found['ref'])?.['target'])?.['oid']) || null
  const lots = listOf(fieldsOf(found['object'])?.['entries']).flatMap(entry => {
    const file = fieldsOf(entry)
    const path = text(file?.['name'])
    return path.endsWith('.md') ? [parseLot(path.slice(0, -3), text(fieldsOf(file?.['object'])?.['text']))] : []
  })
  return { home: isApart ? named : repo, dir, head, lots, base: text(fieldsOf(project['defaultBranchRef'])?.['name']) || 'the default branch', isPublic: found['visibility'] === 'PUBLIC' }
}

const STATES = ['OPEN', 'MERGED', 'CLOSED'] as const

const PULL_FIELDS = 'number state isDraft mergeable mergeStateStatus updatedAt closedAt headRefName comments(last:1){nodes{body createdAt}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}'
// The pull requests followed from one closed for another, at most.
const CARRIED_DEEP = 6

function pullOf(repo: string, value: unknown, since = ''): Pull | null {
  const pull = fieldsOf(value)
  const state = STATES.find(one => one === pull?.['state'])
  if (!pull || state === undefined) return null
  // A branch name used before: what closed before the lot entered the list is not its work.
  if (state !== 'OPEN' && text(pull['closedAt']) < since) return null
  const said = fieldsOf(listOf(fieldsOf(pull['comments'])?.['nodes'])[0])
  const carriedBy = state === 'CLOSED' ? carrierIn(repo, Number(pull['number']), text(pull['closedAt']), said ? { body: text(said['body']), at: text(said['createdAt']) } : null) : undefined
  const commit = fieldsOf(fieldsOf(listOf(fieldsOf(pull['commits'])?.['nodes'])[0])?.['commit'])
  return {
    number: Number(pull['number']), state, isDraft: pull['isDraft'] === true,
    checks: text(fieldsOf(commit?.['statusCheckRollup'])?.['state']) || null,
    merge: text(pull['mergeStateStatus']), isConflicting: pull['mergeable'] === 'CONFLICTING', at: text(pull['updatedAt']),
    ...(carriedBy === undefined ? {} : { carriedBy }),
  }
}

// Every lot's branch and newest pull request, in one call.
async function readSeen($: Held, repo: string, lots: readonly Lot[]): Promise<Record<string, Seen>> {
  if (lots.length === 0) return {}
  const [owner, name] = repo.split('/')
  const parts = lots.map((lot, i) => `b${i}:ref(qualifiedName:${JSON.stringify(`refs/heads/${lot.branch}`)}){target{...on Commit{committedDate}}} p${i}:pullRequests(headRefName:${JSON.stringify(lot.branch)},first:1,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${PULL_FIELDS}}}`)
  const found = await query($, `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${parts.join(' ')}}}`, { owner, name })
  const seen: Record<string, Seen> = Object.fromEntries(lots.map((lot, i) => [lot.name, {
    branchAt: text(fieldsOf(fieldsOf(found[`b${i}`])?.['target'])?.['committedDate']) || null,
    pull: pullOf(repo, listOf(fieldsOf(found[`p${i}`])?.['nodes'])[0], lot.added),
  }]))
  // A lot closed for a pull request that carries it stands where that one does, itself closed for another perhaps.
  for (let deep = 0; deep < CARRIED_DEEP; deep++) {
    const carried = Object.entries(seen).filter(([, one]) => one.pull?.carriedBy !== undefined)
    if (carried.length === 0) break
    const numbers = [...new Set(carried.map(([, one]) => one.pull!.carriedBy!))]
    const next = await query($, `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${numbers.map(number => `c${number}:issueOrPullRequest(number:${number}){...on PullRequest{${PULL_FIELDS}}}`).join(' ')}}}`, { owner, name })
      // A number that names nothing refuses the whole query: the lots stand as they were read.
      .catch((): Fields => ({}))
    for (const [lot, one] of carried) {
      const raw = next[`c${one.pull!.carriedBy}`]
      const pull = pullOf(repo, raw)
      const { carriedBy: _carriedBy, ...closed } = one.pull!
      seen[lot] = { ...one, pull: pull === null ? closed : { ...pull, branch: text(fieldsOf(raw)?.['headRefName']) } }
    }
  }
  return seen
}

// The list's first commit has no parent: nothing of the project is in it. Another session may have made it first.
async function openList($: Held, repo: string): Promise<void> {
  const readme = `The lots ready to take, one file each under \`${LIST_DIR}/\`, written by \`mcp__implement__lots\`. What is under way is read from the branches and pull requests, never written here.\n`
  const tree = await forge($, `repos/${repo}/git/trees`, { tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: readme }] })
  if (tree.error !== '') throw new Error(tree.error)
  const commit = await forge($, `repos/${repo}/git/commits`, { message: 'docs: open the list of lots', tree: tree.data['sha'], parents: [] })
  if (commit.error !== '') throw new Error(commit.error)
  const ref = await forge($, `repos/${repo}/git/refs`, { ref: `refs/heads/${LIST_BRANCH}`, sha: commit.data['sha'] })
  if (ref.error !== '' && !/already exists/i.test(ref.error)) throw new Error(ref.error)
}

type Change = { message: string; write: readonly Lot[]; remove: readonly string[] }

// Whether the change landed on the list it was decided on. False when another came first.
async function commit($: Held, repo: string, { home, dir, head }: List, change: Change): Promise<boolean> {
  const { error } = await forge($, 'graphql', {
    query: 'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}',
    variables: { input: {
      branch: { repositoryNameWithOwner: home, branchName: LIST_BRANCH }, expectedHeadOid: head, message: { headline: change.message.slice(0, 200) },
      fileChanges: {
        additions: change.write.map(lot => ({ path: `${dir}/${lot.name}.md`, contents: base64(lotText(lot)) })),
        deletions: change.remove.map(name => ({ path: `${dir}/${name}.md` })),
      },
    } },
  })
  if (error === '') return true
  // The list has moved since it was read: another write came first. Else the refusal is the forge's own.
  if ((await readList($, repo)).head !== head) return false
  throw new Error(error)
}

type Facts = { repo: string; list: List; all: Standing[]; now: number; here: string; self: string }
type Decision = { change: Change; say: (after: readonly Standing[]) => string } | Answer

// Reads, decides and writes, again from the reading when another session wrote in between.
async function writing($: Held, repo: string, here: string, self: string, decide: (facts: Facts) => Decision): Promise<Answer> {
  let seen: Record<string, Seen> = {}
  for (let attempt = 0; attempt < TRIES; attempt++) {
    // Spread out, so that sessions starting together do not meet again at each try.
    if (attempt > 0) await $.clock.sleep(Math.floor(Math.random() * 500 * Math.min(attempt, 4)))
    const list = await readList($, repo)
    const unread = list.lots.filter(lot => !(lot.name in seen))
    seen = { ...seen, ...await readSeen($, repo, unread) }
    const now = await $.clock.now()
    const all = standings(list.lots, seen, now)
    const decision = decide({ repo, list, all, now, here, self })
    if ('result' in decision) return decision
    if (list.head === null) {
      await openList($, list.home)
      continue
    }
    const merged = all.filter(one => one.place === 'merged').map(one => one.lot.name)
    const gone = [...new Set([...decision.change.remove, ...merged])].filter(name => !decision.change.write.some(lot => lot.name === name) && list.lots.some(lot => lot.name === name))
    if (!await commit($, repo, list, { ...decision.change, remove: gone })) continue
    const written = [...list.lots.filter(lot => !gone.includes(lot.name) && !decision.change.write.some(one => one.name === lot.name)), ...decision.change.write]
    return { result: decision.say(standings(written, seen, now)) }
  }
  return { result: `${repo}: the list changed at each of ${TRIES} tries, call again`, isError: true }
}

async function repoOf($: Held, given: unknown): Promise<string> {
  const named = text(given).trim()
  const origin = named !== '' ? named : (await $.process.run(['git', 'config', '--get', 'remote.origin.url'], { timeoutMs: 10_000 })).stdout.trim()
  const found = /^(?:.*github\.com[:/])?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(origin)
  if (!found) throw new Error('no repository of GitHub here: pass "repo" as owner/name')
  return `${found[1]}/${found[2]}`
}

async function machineOf($: Held): Promise<string> {
  const run = await $.process.run(['hostname', '-s'], { timeoutMs: 5_000, cwd: CHILD_CWD }).catch(() => null)
  return run?.stdout.trim() || 'this machine'
}

// The session's name and machine, as another session can find it; its id when the host records no name.
async function selfOf($: Held, here: string): Promise<string> {
  const id = await $.session.id()
  const dir = `${await $.env.get('CLAUDE_CONFIG_DIR') || `${await $.env.get('HOME')}/.claude`}/sessions`
  const entries = await $.fs.list(dir).catch(() => [])
  for (const entry of entries) {
    if (!/^\d+\.json$/.test(entry.name)) continue
    const record = await $.fs.read(`${dir}/${entry.name}`).then(raw => fieldsOf(JSON.parse(raw)), () => undefined)
    const name = text(record?.['name']).replace(/\s+/g, ' ').trim()
    if (record?.['sessionId'] === id && name !== '') return `${name} (${here})`
  }
  return `session ${id.slice(0, 8)} (${here})`
}

// Whether this machine may merge there, told as the work starts: on 2027-01-02 a finished pull request waited nine hours on
// a setting one machine had and the other lacked. Empty when it may, or when the github plugin cannot say.
async function mergeNote($: Held, repo: string): Promise<string> {
  const out = fieldsOf(await $.tool.call({ tool: 'mcp__github__gh', command: 'auto-merge-list', args: {} }).catch(() => undefined))
  const listed = text(out?.['result'])
  if (listed === '' || out?.['isError'] === true || listed.toLowerCase().split('\n').some(line => line.trim() === repo.toLowerCase())) return ''
  return `On this machine a merge in ${repo} is the operator's: its auto-merge-list does not name it. If he put this project in auto-merge, have it set now and not at the merge. Otherwise deliver, and go on with the next lot.`
}

// `launches` receives what is left to agents, once the list holds it.
function take(facts: Facts, name: string, count: number, merge: string, launches: Launch[] | null): Decision {
  const { all, here, self, repo, list, now } = facts
  const brief = (ones: readonly Standing[], after: readonly Standing[]): string =>
    [...ones.map(one => takenText(repo, one, after, list.base)), afterTaking(merge, ones.length)].join('\n\n---\n\n')
  const before = atWork(all, self)
  // The lots given to `self`, with the one that prepares the next when few are left: the last ones taken, or nothing found.
  const handed = (lots: readonly Lot[]): Decision | null => {
    const at = new Date(now).toISOString()
    const mine = lots.map(lot => ({ ...lot, by: self, at }))
    const seen = Object.fromEntries(all.map(one => [one.lot.name, one.seen]))
    const then = standings([...list.lots.filter(lot => !mine.some(one => one.name === lot.name)), ...mine], seen, now)
    const next = list.head === null ? null : preparing(then, self, at)
    const taken = next === null ? mine : [...mine, next]
    if (taken.length === 0) return null
    const names = taken.map(lot => lot.name)
    return {
      change: { message: `chore: ${self} takes ${names.join(', ')}`, write: taken, remove: [] },
      say: after => {
        const ones = after.filter(one => names.includes(one.lot.name))
        // Work named that has begun is taken up by whoever names it: no agent starts beside it.
        const begun = name !== '' ? ones.filter(one => one.lot.name === name && one.seen.branchAt !== null) : []
        const given = launches === null ? [] : forAgents(ones, before.length, count).filter(one => !begun.includes(one))
        launches?.splice(0, launches.length, ...given.map(one => launchOf(repo, one, after, list.base, self)))
        return brief(ones.filter(one => !given.includes(one)), after)
      },
    }
  }
  if (name === '') {
    if (before.length >= count) return { result: `You already have ${before.length} at work, ${before.map(one => one.lot.name).join(' and ')}. For another, call take with count ${before.length + 1}.\n\n${brief(before, all)}` }
    const taken = handed(nextLots(all, here, self, count).map(one => one.lot))
    if (taken !== null) return taken
  }
  const one = all.find(other => other.lot.name === name)
  if (one === undefined) {
    const elsewhere = all.filter(other => other.isFree)
    const why = name !== '' ? `${name} is not in the list.` : elsewhere.length > 0 ? `Nothing free names this machine, ${here}: take one by its name if this is the machine it means.` : 'Nothing is free.'
    return { result: `${why}\n\n${listText(repo, all)}`, ...(name !== '' ? { isError: true as const } : {}) }
  }
  if (one.place === 'merged') return { result: `${name} is merged.`, isError: true }
  const lot = one.lot
  if (lot.by === self) return { result: brief([one], all) }
  if (lot.by !== '') return { result: `${lot.name} is held by ${lot.by}.\n\n${listText(repo, all)}`, isError: true }
  return handed([lot]) ?? { result: `${lot.name} could not be taken.`, isError: true }
}

// Launches the agents, and says of each lot who has it. The launch comes after the list's write: no two sessions launch one.
async function launched($: Held, launches: readonly Launch[]): Promise<string[]> {
  const said: string[] = []
  for (const launch of launches) {
    const { lot: _lot, ...input } = launch
    const answer: { readonly agentId?: string; readonly deny?: string } = await $.agent.spawn(input).catch(err => ({ deny: reasonOf(err) }))
    said.push(launchedText(launch, answer.agentId ?? '', answer.deny === undefined ? null : answer.deny || 'no reason given'))
  }
  return said
}

/** At the end of a command: when no agent of a session that takes lots is at work, the next free lot is taken and an agent starts on it. */
async function topUp($: Held): Promise<string | null> {
  const taking = fieldsOf((await $.state.get(TAKING))?.value)
  const repo = text(taking?.['repo'])
  const count = Number(taking?.['count'])
  const now = await $.clock.now()
  if (repo === '' || !(count > 1) || now - Number(taking?.['at']) < LOOK_MS) return null
  await $.state.set(TAKING, { repo, count, at: now })
  if (working(await $.agent.list()) >= count - 1) return null
  const room = await $.process.run(['sh', '-c', 'getconf _NPROCESSORS_ONLN; uptime'], { timeoutMs: 5_000, cwd: CHILD_CWD }).catch(() => null)
  if (!hasRoom(room?.stdout ?? '')) return null
  const here = await machineOf($)
  const self = await selfOf($, here)
  const launches: Launch[] = []
  await writing($, repo, here, self, facts => {
    // A session with nothing at work has ended, or was given something else: it takes again when it says so.
    const held = atWork(facts.all, self).length
    return held === 0 || held >= count ? { result: '' } : take(facts, '', count, '', launches)
  })
  return launches.length === 0 ? null : `implement: no agent of this session was at work and lots were free. ${(await launched($, launches)).join('\n')}`
}

async function serve($: Held, e: Fields): Promise<Answer> {
  const action = text(e['action'])
  const repo = await repoOf($, e['repo'])
  const name = text(e['name']).trim()
  if (action === 'list') {
    const list = await readList($, repo)
    return { result: listText(repo, standings(list.lots, await readSeen($, repo, list.lots), await $.clock.now())) }
  }
  const here = await machineOf($)
  const self = await selfOf($, here)
  const why = text(e['text']).replace(/\s+/g, ' ').trim()
  if (action === 'take') {
    const asked = Math.floor(Number(e['count'] ?? AT_ONCE))
    const count = Number.isFinite(asked) ? Math.min(AT_ONCE_MAX, Math.max(1, asked)) : AT_ONCE
    const merge = await mergeNote($, repo)
    // An agent works in a worktree of this directory's repository, and launches none of its own.
    const isHere = typeof e['agentId'] !== 'string' && (await repoOf($, '').catch(() => '')).toLowerCase() === repo.toLowerCase()
    const launches: Launch[] | null = isHere ? [] : null
    const taken = await writing($, repo, here, self, facts => take(facts, name, count, merge, launches))
    if (launches === null) return taken
    await $.state.set(TAKING, { repo, count, at: await $.clock.now() })
    return launches.length === 0 ? taken : { ...taken, result: [...await launched($, launches), taken.result].join('\n\n---\n\n') }
  }
  if (action === 'add') {
    return writing($, repo, here, self, ({ list, now, all }) => {
      if (list.isPublic && e['public'] !== true) return { result: `${list.home} is public: everyone would read these lots. Name a private repository that holds them in ${repo}'s .implement.json, "lots": "owner/name", on its default branch; or pass public true when nothing in them is private.`, isError: true }
      const given = lotsGiven(e['lots'], list.lots, new Date(now).toISOString(), here)
      if ('error' in given) return { result: given.error, isError: true }
      // Enough are free again: the lot that prepared them is over.
      const then = standings([...list.lots.filter(lot => !given.lots.some(one => one.name === lot.name)), ...given.lots], Object.fromEntries(all.map(one => [one.lot.name, one.seen])), now)
      const isOver = list.lots.some(lot => lot.name === NEXT_LOTS) && !isShort(then)
      return { change: { message: `docs: add ${given.lots.map(lot => lot.name).join(', ')}`, write: given.lots, remove: isOver ? [NEXT_LOTS] : [] }, say: after => listText(repo, after) }
    })
  }
  if (action !== 'back' && action !== 'done') return { result: `unknown action: ${action}; use list, take, add, back or done`, isError: true }
  if (why === '') return { result: action === 'back' ? 'back takes "text": why the lot is free again' : 'done takes "text": the result it ends on', isError: true }
  return writing($, repo, here, self, ({ list }) => {
    const lot = list.lots.find(one => one.name === name)
    if (!lot) return { result: `"${name}" is not in the list.`, isError: true }
    const change: Change = action === 'back'
      ? { message: `chore: ${name} is free again: ${why}`, write: [{ ...lot, by: '', at: '' }], remove: [] }
      : { message: `docs: ${name} is done: ${why}`, write: [], remove: [name] }
    return { change, say: after => listText(repo, after) }
  })
}

/** The tool and its command, listed from the first turn: a plugin has one session.start, register.ts's. */
export async function announceLots($: Held): Promise<void> {
  await $.tool.register(LOTS_SPEC)
  // Another plugin may hold the name: the tool is enough without it.
  await $.command.register({ name: LOTS_COMMAND, description: 'The work ready to take, under way and to merge in this repository' }).catch(() => undefined)
}

export function registerLots(on: On<Held>): void {
  on('tool.call', { tool: LOTS_TOOL }, async ($, e) => {
    // Answering in place of next skips the host's permission check: a rule that denies the tool is honoured.
    const verdict = await $.tool.check({ tool: LOTS_TOOL, input: { action: e['action'], name: e['name'], repo: e['repo'] } })
    if (verdict?.decision === 'deny') return { deny: verdict.reason || 'refused by a permission rule' }
    try {
      return await serve($, e)
    } catch (err) {
      return { result: `lots: ${reasonOf(err)}`, isError: true }
    }
  }).catch(async () => ({ deny: 'the list of lots failed' }))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const out = await next(e)
    if (e.agentId || typeof out !== 'object' || out === null || 'deny' in out) return out
    const line = await topUp($).catch(() => null)
    const told = out as { context?: readonly string[] }
    return line === null ? out : { ...told, context: [...(told.context ?? []), line] } as typeof out
  }).catch(async (_$, e, next) => next(e))

  on('command.run', { command: LOTS_COMMAND }, async ($) => {
    try {
      return { text: (await serve($, { action: 'list' })).result }
    } catch (err) {
      return { text: `lots: ${reasonOf(err)}` }
    }
  }).catch(async ($, e, next) => next(e))
}
