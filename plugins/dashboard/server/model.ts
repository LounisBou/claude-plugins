// What the server answers and the pages read: one card per orchestration, and the detail behind it.
// Every field comes from a file the orchestrator writes; nothing here is stored.

/** Where an open row stands: put off by the operator, waiting on its blocker, its date passed, held by an agent, or free to take. */
export const ROW_STATES = ['working', 'due', 'ready', 'waiting', 'deferred'] as const
export type RowState = (typeof ROW_STATES)[number]

export interface Row {
  readonly project: string
  readonly id: number
  readonly label: string
  readonly state: RowState
  /** The record's own phase word (`held`, `blocked`, `unheld`), null for a row written before phases. */
  readonly phase: string | null
  readonly blocker: string | null
  /** Why a dated blocker was chosen. */
  readonly why: string | null
  readonly note: string | null
  readonly deferred: string | null
  readonly agent: string | null
  readonly class: string | null
  readonly opened: string | null
  readonly prs: readonly string[]
}

export interface Pr {
  readonly repo: string
  readonly number: number
  /** `UNREAD`: named by the supervision, absent from the machine's pull request file. */
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED' | 'UNREAD'
  readonly draft: boolean
  readonly labels: readonly string[]
  readonly branch: string | null
  readonly conflict: boolean
  readonly createdAt: string | null
  /** The ledger's line for it (`working`, `waiting`, `parked`, and its detail). */
  readonly ledger: string | null
}

export interface Goal {
  readonly project: string
  readonly id: string
  readonly status: string
  readonly goal: string
  readonly plan: string
  readonly evidence: string
}

export interface Question {
  readonly id: string
  readonly asker: string
  readonly at: string
  readonly status: string
  readonly urgent: boolean
  readonly subject: string | null
  readonly context: string | null
  readonly ask: string
  readonly choices: readonly { readonly letter: string; readonly text: string }[]
  readonly recommended: string | null
  readonly why: string | null
  readonly blocks: string | null
  readonly machine: string | null
  readonly answer: string | null
}

/** A question the operator asked the session, and what it answered. */
export interface Asked {
  readonly id: string
  readonly at: string
  readonly words: string
  readonly status: string
  readonly answer: string | null
}

export interface Todo {
  readonly id: number
  readonly label: string
  readonly words: string
  readonly saidAt: string
  readonly deferred: string | null
  readonly agent: string | null
  readonly rows: readonly number[]
  readonly waits: { readonly on: string; readonly why: string; readonly until: string; readonly deadline: string } | null
}

export interface Report {
  readonly project: string
  /** The id of the card that owns the project. */
  readonly orchestration: string
  readonly file: string
  readonly title: string
  readonly at: string
  readonly size: number
}

/** What a dispatch record holds against what is shown: `counted` is read on the raw text, apart from the parser. */
export interface RecordCount {
  readonly project: string
  readonly counted: number
  readonly shown: number
}

/** `live`: a session of this machine; `remote`: one of another machine, whose files are not read here; `asleep`: put to sleep; `none`: no session. */
export type Presence = 'live' | 'remote' | 'asleep' | 'none'

export interface Card {
  readonly id: string
  readonly name: string
  readonly role: 'orchestrator' | 'auditor' | 'coordinator'
  readonly machine: string
  readonly presence: Presence
  readonly context: number | null
  readonly agents: readonly string[]
  readonly projects: readonly string[]
  readonly rows: Readonly<Record<RowState, number>> & { readonly open: number }
  readonly prs: number
  readonly goals: { readonly met: number; readonly total: number }
  readonly questions: number
  readonly todos: number
  readonly reports: number
}

export interface Detail extends Card {
  readonly aims: readonly string[]
  readonly records: readonly RecordCount[]
  readonly rowList: readonly Row[]
  readonly prList: readonly Pr[]
  readonly goalList: readonly Goal[]
  readonly questionList: readonly Question[]
  readonly askedList: readonly Asked[]
  readonly todoList: readonly Todo[]
}

export interface Overview {
  readonly machine: string
  /** When the orchestrator last wrote its deck, null when no deck could be read. */
  readonly readAt: string | null
  readonly totals: { readonly rows: number; readonly prs: number; readonly questions: number; readonly todos: number; readonly reports: number }
  readonly cards: readonly Card[]
}

export interface Snapshot {
  readonly overview: Overview
  readonly details: ReadonlyMap<string, Detail>
  readonly reports: readonly Report[]
}
