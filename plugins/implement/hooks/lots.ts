// hooks/lots.ts
// The list of ready lots (`mcp__implement__lots`, `/lots`): read and written on a branch of
// the repository's own forge, so every machine sees one list. Each write names the commit it
// was decided on and the forge refuses it when another came first, which is what keeps two
// sessions off one lot. The decisions are lots-core.ts's.
import {
  afterTaking, AT_ONCE, AT_ONCE_MAX, atWork, homeOf, isShort, LIST_BRANCH, LIST_DIR, listText, lotText, lotsGiven, NEXT_LOTS, nextLots, parseLot, preparing, standings, takenText,
  type Lot, type Pull, type Seen, type Standing,
} from './lots-core.ts'
import { CHILD_CWD, fieldsOf, listOf, reasonOf, type Host, type On } from '../core/host.ts'

export const LOTS_TOOL = 'mcp__implement__lots'
const LOTS_COMMAND = 'lots'
const TRIES = 12

type Held = Host<'env' | 'fs' | 'process' | 'session' | 'tool' | 'command' | 'clock'>
type Answer = { result: string; isError?: true }
type Fields = Readonly<Record<string, unknown>>

const LOTS_SPEC = {
  name: 'lots',
  description: [
    'The repository\'s list of work ready to take, shared by every session and machine.',
    '"list": what is finished and only to merge, free, to correct, under way, and silent for too long, read from the branches and pull requests.',
    '"take": the next free lots, two at work at once by default, one for you and one for an agent you launch; or the one named. No one else can take them.',
    '"add": prepares lots ("lots"), or rewrites one: cut a large task into parts that touch different files, a few ahead of those who take them.',
    '"back": frees a lot its session no longer works on. "done": closes one that ends with no pull request, "text" its result. A merged lot leaves by itself.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'take', 'add', 'back', 'done'] },
      name: { type: 'string', description: 'take, back, done: the lot' },
      count: { type: 'integer', description: 'take: the lots at work at once, yours included (default 2): more when the machine has room, 1 when the work cannot be shared' },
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

function pullOf(lot: Lot, value: unknown): Pull | null {
  const pull = fieldsOf(value)
  const state = STATES.find(one => one === pull?.['state'])
  if (!pull || state === undefined) return null
  // A branch name used before: what closed before the lot entered the list is not its work.
  if (state !== 'OPEN' && text(pull['closedAt']) < lot.added) return null
  const commit = fieldsOf(fieldsOf(listOf(fieldsOf(pull['commits'])?.['nodes'])[0])?.['commit'])
  return {
    number: Number(pull['number']), state, isDraft: pull['isDraft'] === true,
    checks: text(fieldsOf(commit?.['statusCheckRollup'])?.['state']) || null,
    merge: text(pull['mergeStateStatus']), isConflicting: pull['mergeable'] === 'CONFLICTING', at: text(pull['updatedAt']),
  }
}

// Every lot's branch and newest pull request, in one call.
async function readSeen($: Held, repo: string, lots: readonly Lot[]): Promise<Record<string, Seen>> {
  if (lots.length === 0) return {}
  const [owner, name] = repo.split('/')
  const parts = lots.map((lot, i) => `b${i}:ref(qualifiedName:${JSON.stringify(`refs/heads/${lot.branch}`)}){target{...on Commit{committedDate}}} p${i}:pullRequests(headRefName:${JSON.stringify(lot.branch)},first:1,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number state isDraft mergeable mergeStateStatus updatedAt closedAt commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}`)
  const found = await query($, `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${parts.join(' ')}}}`, { owner, name })
  return Object.fromEntries(lots.map((lot, i) => [lot.name, {
    branchAt: text(fieldsOf(fieldsOf(found[`b${i}`])?.['target'])?.['committedDate']) || null,
    pull: pullOf(lot, listOf(fieldsOf(found[`p${i}`])?.['nodes'])[0]),
  }]))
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

function take(facts: Facts, name: string, count: number, merge: string): Decision {
  const { all, here, self, repo, list, now } = facts
  const brief = (ones: readonly Standing[], after: readonly Standing[]): string =>
    [...ones.map(one => takenText(repo, one, after, list.base)), afterTaking(after, self, merge)].join('\n\n---\n\n')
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
      say: after => brief(after.filter(one => names.includes(one.lot.name)), after),
    }
  }
  if (name === '') {
    const held = atWork(all, self)
    if (held.length >= count) return { result: `You already have ${held.length} at work, ${held.map(one => one.lot.name).join(' and ')}. For another, call take with count ${held.length + 1}.\n\n${brief(held, all)}` }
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
    return writing($, repo, here, self, facts => take(facts, name, count, merge))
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

  on('command.run', { command: LOTS_COMMAND }, async ($) => {
    try {
      return { text: (await serve($, { action: 'list' })).result }
    } catch (err) {
      return { text: `lots: ${reasonOf(err)}` }
    }
  }).catch(async ($, e, next) => next(e))
}
