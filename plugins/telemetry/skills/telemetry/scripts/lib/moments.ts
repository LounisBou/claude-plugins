// The key moments of the sessions over a period, for a person to go through in a few minutes: a call
// that fails again and again, a turn far dearer than the session's others, a wait on the operator, a
// context nearly full, a pull request opened or merged. Read from the day files alone, with no model
// and no cursor, so a reading changes nothing and can be done again. What the session wrote just
// before a moment is read from its transcript, redacted, and is never stored.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalise } from './errors.ts'
import { num, record, text } from './manifest.ts'
import { redactText, type EnvSecrets } from './redact.ts'
import { dayFiles, eventsDir, parseEvent } from './store.ts'

/** With no `--since`, the reading starts this long before now: a night. */
export const NIGHT_MS = 12 * 3_600_000
/** The same failure this many times, with no success of the same call between, is a loop. */
export const LOOP_MIN = 3
/** A turn is dear at this many times the median of the session's other turns, and at this cost at least. */
export const DEAR_FACTOR = 3
export const DEAR_MIN_USD = 1
/** A session's median is read from this many other turns at least. */
export const DEAR_MIN_TURNS = 3
/** A session's dear turns are its dearest, this many at most. */
export const DEAR_SHOWN = 3
/** A wait on the operator shorter than this is no moment. */
export const WAIT_MIN_MS = 5 * 60_000
/** The share of its window from which a context is nearly full. */
export const FULL_SHARE = 0.8
/** What was written longer than this before a moment does not explain it. */
export const WORDS_BEFORE_MS = 10 * 60_000
/** What was written is cut to this many characters, once redacted. */
export const WORDS_MAX = 280

export type MomentKind = 'loop' | 'dear' | 'wait' | 'full' | 'delivered'

/** One moment of a session. */
export interface Moment {
  readonly kind: MomentKind
  /** When it began, and when it ended. */
  readonly from: string
  readonly to: string
  /** The subagent it happened in; absent for the session's own loop. */
  readonly agent?: string
  /** What happened, in one line. */
  readonly what: string
  /** The figure of the kind: failures, USD, ms waited, share of the window; absent for a delivery. */
  readonly figure?: number
  /** The last text written before it ended, and the last summary of thinking when the transcript holds one. */
  readonly said?: string
  readonly thought?: string
}

/** A session with what happened in it, oldest moment first. */
export interface SessionMoments {
  readonly session: string
  readonly title?: string
  readonly role?: string
  readonly project?: string
  readonly from: string
  readonly to: string
  /** The cost of the turns that ended in the period. */
  readonly cost_usd: number
  /** Its moments but the deliveries. */
  readonly troubles: number
  readonly moments: readonly Moment[]
}

/** The reading, as `--json` prints it. */
export interface Moments {
  readonly version: 1
  readonly machine: string
  readonly since: string
  /** The time of the last event the store holds in the period; absent when it holds none. */
  readonly last_event?: string
  /** The sessions that have a moment, those with the most troubles first. */
  readonly sessions: readonly SessionMoments[]
  /** How many sessions of the period have none. */
  readonly quiet: number
}

type Fields = Record<string, unknown>

/**
 * Puts a turn's own cost right in place, `costs` holding each session's highest cumulative figure so
 * far: until 2026-12-23 a turn that ended after the module was loaded again carried the whole
 * session's cost as its own. Its own is what it adds to that figure. With no figure read before, the
 * turn may be the session's first, so its cost stands.
 */
export function correctTurnCost(e: Fields, costs: Map<string, number>): void {
  const session = text(e['session'])
  const whole = num(e['cost_usd'])
  if (session === undefined || whole === undefined) return
  const before = costs.get(session)
  if (before !== undefined && before > 0 && whole >= before && num(e['turn_cost_usd']) === whole) e['turn_cost_usd'] = Math.round((whole - before) * 1e9) / 1e9
  costs.set(session, Math.max(before ?? 0, whole))
}

interface Timed {
  readonly at: number
  readonly e: Fields
}

const iso = (ms: number): string => new Date(ms).toISOString()
const minutes = (ms: number): string => `${Math.round(ms / 60_000)} min`
const oneLine = (value: string, max: number): string => {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** A moment, with the fields that have a value. */
function moment(kind: MomentKind, from: number, to: number, what: string, figure?: number, agent?: string): Moment {
  return { kind, from: iso(from), to: iso(to), ...(agent === undefined ? {} : { agent }), what, ...(figure === undefined ? {} : { figure }) }
}

/** What a call runs, as a person names it: the tool, with its subcommand or the first command of its line. */
function callName(e: Fields): string {
  const detail = text(e['command']) ?? text(record(e['bash'])['head'])
  const tool = text(e['mcp_tool']) ?? text(e['tool']) ?? 'unknown'
  return detail === undefined ? tool : `${tool} ${detail}`
}

/** The runs of one same failure, each ended by a success of the same call or by another failure of it. */
export function loops(events: readonly Timed[]): Moment[] {
  const found: Moment[] = []
  const open = new Map<string, { key: string; count: number; from: number; to: number; name: string; message: string; agent: string | undefined }>()
  const close = (call: string): void => {
    const run = open.get(call)
    open.delete(call)
    if (run !== undefined && run.count >= LOOP_MIN) found.push(moment('loop', run.from, run.to, `${run.name} failed ${run.count} times: ${run.message}`, run.count, run.agent))
  }
  for (const { at, e } of events) {
    if (e['event'] !== 'tool_call') continue
    const agent = text(e['agent'])
    const name = callName(e)
    const call = JSON.stringify([agent, name])
    if (e['outcome'] !== 'error' && e['outcome'] !== 'refused') {
      close(call)
      continue
    }
    const message = text(e['error_message']) ?? '(no message)'
    const key = normalise(message)
    if (open.get(call)?.key !== key) close(call)
    const run = open.get(call)
    if (run === undefined) open.set(call, { key, count: 1, from: at, to: at, name, message: oneLine(message, WORDS_MAX), agent })
    else {
      run.count++
      run.to = at
    }
  }
  for (const call of [...open.keys()]) close(call)
  return found
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** The turns of the session's own loop that cost far more than its others, the dearest only. */
export function dearTurns(events: readonly Timed[]): Moment[] {
  const turns = events.flatMap(({ at, e }) => {
    const cost = num(e['turn_cost_usd'])
    return e['event'] === 'turn_end' && e['agent'] === undefined && cost !== undefined ? [{ at, cost, ms: num(e['duration_ms']) ?? 0 }] : []
  })
  const dear = turns.flatMap(turn => {
    const others = turns.filter(other => other !== turn).map(other => other.cost)
    if (others.length < DEAR_MIN_TURNS || turn.cost < DEAR_MIN_USD) return []
    const usual = median(others)
    if (turn.cost < usual * DEAR_FACTOR) return []
    return [moment('dear', turn.at - turn.ms, turn.at, `one turn cost $${turn.cost.toFixed(2)}, against $${usual.toFixed(2)} for its others`, turn.cost)]
  })
  return dear.sort((a, b) => (b.figure ?? 0) - (a.figure ?? 0)).slice(0, DEAR_SHOWN)
}

/** The waits on the operator: a permission or a question answered late, and a permission with no answer. */
export function waits(events: readonly Timed[], now: number): Moment[] {
  const answered = new Set(events.flatMap(({ e }) => (e['event'] === 'tool_call' ? (text(e['tool_use_id']) ?? []) : [])))
  return events.flatMap(({ at, e }) => {
    const agent = text(e['agent'])
    const asked = num(e['ask_ms'])
    if (e['event'] === 'tool_call' && asked !== undefined && asked >= WAIT_MIN_MS) return [moment('wait', at - asked, at, `${callName(e)} waited ${minutes(asked)} for a permission, its own run included`, asked, agent)]
    const waited = num(e['wait_ms'])
    if (e['event'] === 'question' && waited !== undefined && waited >= WAIT_MIN_MS) return [moment('wait', at - waited, at, `a question waited ${minutes(waited)} for its answer`, waited, agent)]
    const id = text(e['tool_use_id'])
    if (e['event'] === 'permission_ask' && id !== undefined && !answered.has(id) && now - at >= WAIT_MIN_MS) return [moment('wait', at, now, `${callName(e)} asked for a permission, with no answer recorded`, now - at, agent)]
    return []
  })
}

/** Each time the session's own context passes the share, once until it falls back under it. */
export function fullContexts(events: readonly Timed[]): Moment[] {
  let over = false
  return events.flatMap(({ at, e }) => {
    const filled = num(e['context_tokens'])
    const window = num(e['window'])
    if (e['event'] !== 'turn_end' || e['agent'] !== undefined || filled === undefined || window === undefined || window <= 0) return []
    const was = over
    const share = filled / window
    over = share >= FULL_SHARE
    return over && !was ? [moment('full', at, at, `its context reached ${Math.round(share * 100)} % of its window`, share)] : []
  })
}

const DELIVERIES: readonly [RegExp, RegExp, string][] = [
  [/^pr-create$/, /\bgh pr create\b/, 'opened'],
  [/^pr-merge$/, /\bgh pr merge\b/, 'merged'],
]

/** A pull request opened or merged: when, and its name when the call gives its number. */
interface Delivery {
  readonly at: number
  readonly done: string
  readonly name: string | undefined
}

function deliveryOf({ at, e }: Timed): Delivery | undefined {
  if (e['event'] !== 'tool_call' || e['outcome'] !== 'ok') return undefined
  const command = text(e['command']) ?? ''
  const line = text(record(e['bash'])['line']) ?? ''
  const done = DELIVERIES.find(([tool, bash]) => tool.test(command) || bash.test(line))?.[2]
  const target = record(e['target'])
  const repo = text(target['repo'])
  const pr = num(target['pr'])
  return done === undefined ? undefined : { at, done, name: repo === undefined || pr === undefined ? undefined : `${repo}#${pr}` }
}

/** What one kind of delivery did: each pull request once by its name, then how many gave none. */
function deliveredWords(done: string, all: readonly Delivery[]): string[] {
  const own = all.filter(one => one.done === done)
  const names = [...new Set(own.flatMap(one => one.name ?? []))]
  const unnamed = own.filter(one => one.name === undefined).length
  const parts = [...names, ...(unnamed === 0 ? [] : [`${unnamed}${names.length === 0 ? '' : ' more'} with no number recorded`])]
  return parts.length === 0 ? [] : [`${done} ${parts.join(', ')}`]
}

/** The pull requests opened and merged, those with no trouble begun between them told as one moment. */
export function deliveries(events: readonly Timed[], troubles: readonly Moment[]): Moment[] {
  const begun = troubles.map(trouble => Date.parse(trouble.from))
  const runs = new Map<number, Delivery[]>()
  for (const one of events.flatMap(event => deliveryOf(event) ?? [])) {
    const after = begun.filter(at => at <= one.at).length
    runs.set(after, [...(runs.get(after) ?? []), one])
  }
  return [...runs.values()].map(run => moment('delivered', run[0]?.at ?? 0, run.at(-1)?.at ?? 0, DELIVERIES.flatMap(([, , done]) => deliveredWords(done, run)).join('; ')))
}

/** What a transcript's assistant wrote last, and thought last, between two times: redacted whole, then cut. */
export function wordsOf(body: string, from: number, to: number, secrets: EnvSecrets): { said?: string; thought?: string } {
  let said = ''
  let thought = ''
  for (const line of body.split('\n')) {
    if (!line.includes('"assistant"')) continue
    let entry: Fields
    try {
      entry = record(JSON.parse(line))
    } catch {
      continue
    }
    const at = Date.parse(text(entry['timestamp']) ?? '')
    const content = record(entry['message'])['content']
    if (entry['type'] !== 'assistant' || !(at >= from && at <= to) || !Array.isArray(content)) continue
    for (const block of content.map(record)) {
      if (block['type'] === 'text') said = text(block['text'])?.trim() || said
      if (block['type'] === 'thinking') thought = text(block['thinking'])?.trim() || thought
    }
  }
  // The second pass redacts what the cut could expose, as the store's writer does.
  const clean = (value: string): string => redactText(oneLine(redactText(value, secrets).text, WORDS_MAX), secrets).text
  return { ...(said === '' ? {} : { said: clean(said) }), ...(thought === '' ? {} : { thought: clean(thought) }) }
}

export interface MomentsInput {
  readonly stateDir: string
  readonly machine: string
  readonly now: number
  readonly since?: number | undefined
  readonly secrets: EnvSecrets
  /** The path of a session's transcript, when this machine has it. */
  readonly transcript: (session: string) => string | undefined
}

/** The transcripts of a session: its own, and its subagents'; each read once, empty when it cannot be. */
function transcriptsOf(path: string | undefined, session: string): (agent: string | undefined) => string {
  const read = new Map<string, string>()
  return agent => {
    if (path === undefined || (agent !== undefined && !/^[\w-]+$/.test(agent))) return ''
    const file = agent === undefined ? path : join(dirname(path), session, 'subagents', `agent-${agent}.jsonl`)
    const known = read.get(file)
    if (known !== undefined) return known
    let body = ''
    try {
      body = readFileSync(file, 'utf8')
    } catch { /* no transcript: the moment stands without its words */ }
    read.set(file, body)
    return body
  }
}

/** The key moments since `since`, by session. */
export function moments(input: MomentsInput): Moments {
  const since = input.since ?? input.now - NIGHT_MS
  const dir = eventsDir(input.stateDir)
  const bySession = new Map<string, Timed[]>()
  const projects = new Map<string, string>()
  const costs = new Map<string, number>()
  for (const name of dayFiles(dir).filter(day => day.slice(0, 10) >= iso(since).slice(0, 10))) {
    for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
      const e = line === '' ? '' : parseEvent(line)
      if (typeof e === 'string') continue
      const project = text(e['project'])
      if (project !== undefined) projects.set(e.session, project)
      const at = Date.parse(e.ts)
      if (e['event'] === 'turn_end') correctTurnCost(e, costs)
      if (!(at >= since && at <= input.now)) continue
      const events = bySession.get(e.session)
      if (events === undefined) bySession.set(e.session, [{ at, e }])
      else events.push({ at, e })
    }
  }
  const sessions: SessionMoments[] = []
  let last = -Infinity
  for (const [session, unsorted] of bySession) {
    const events = unsorted.sort((a, b) => a.at - b.at)
    const from = events[0]?.at ?? since
    const to = events.at(-1)?.at ?? since
    last = Math.max(last, to)
    const troubles = [...loops(events), ...dearTurns(events), ...waits(events, input.now), ...fullContexts(events)]
    const found = [...troubles, ...deliveries(events, troubles)]
    if (found.length === 0) continue
    const bodyOf = transcriptsOf(input.transcript(session), session)
    const latest = (key: string): string | undefined => events.map(({ e }) => text(e[key])).filter(value => value !== undefined).at(-1)
    const title = latest('title')
    const role = latest('role')
    const project = projects.get(session)
    sessions.push({
      session,
      ...(title === undefined ? {} : { title }),
      ...(role === undefined ? {} : { role }),
      ...(project === undefined ? {} : { project }),
      from: iso(from),
      to: iso(to),
      cost_usd: events.reduce((sum, { e }) => sum + (e['event'] === 'turn_end' && e['agent'] === undefined ? (num(e['turn_cost_usd']) ?? 0) : 0), 0),
      troubles: troubles.length,
      moments: found
        .sort((a, b) => a.from.localeCompare(b.from))
        .map(m => ({ ...m, ...wordsOf(bodyOf(m.agent), Date.parse(m.from) - WORDS_BEFORE_MS, Date.parse(m.to), input.secrets) })),
    })
  }
  sessions.sort((a, b) => b.troubles - a.troubles || b.cost_usd - a.cost_usd || a.from.localeCompare(b.from))
  return { version: 1, machine: input.machine, since: iso(since), ...(last === -Infinity ? {} : { last_event: iso(last) }), sessions, quiet: bySession.size - sessions.length }
}

const clock = (time: string): string => time.slice(5, 16).replace('T', ' ') + 'Z'

/** The reading as lines for a person. */
export function render(m: Moments): string[] {
  const header = `moments on ${m.machine} since ${clock(m.since)}: ${m.sessions.length} session(s) with a moment, ${m.quiet} without; last event ${m.last_event === undefined ? 'none' : clock(m.last_event)}`
  return [header, ...m.sessions.flatMap(s => [
    '',
    `${s.title ?? s.session}${s.project === undefined ? '' : ` (${s.project})`}: ${s.troubles} trouble(s), $${s.cost_usd.toFixed(2)}, ${clock(s.from)} → ${clock(s.to)} [${s.session.slice(0, 8)}]`,
    ...s.moments.flatMap(one => [
      `  ${clock(one.from)} ${one.kind}: ${one.what}${one.agent === undefined ? '' : ` (subagent ${one.agent})`}`,
      ...(one.thought === undefined ? [] : [`    thought: ${one.thought}`]),
      ...(one.said === undefined ? [] : [`    said: ${one.said}`]),
    ]),
  ])]
}
