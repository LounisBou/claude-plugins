// What the server answers and the pages read: the tabs of the supervision panel, entry by entry, and the
// reports. Every field comes from a file the orchestrator writes; nothing here is stored.

/** A session's wait as the panel reads it: on the operator, or done and to be closed. */
export interface Wait {
  readonly kind: 'operator' | 'done'
  readonly since: string | null
  readonly blocks: string | null
}

/** What a session says would wake it, and until when. */
export interface Awaits {
  readonly since: string
  readonly on: string | null
  readonly until: string | null
}

/** One worker under its orchestrator: `tone` is its place and its colour, `said` its state, `since` when it began. */
export interface Worker {
  readonly name: string
  readonly tone: 'waiting' | 'busy' | 'done' | 'idle'
  readonly said: string
  readonly since: string | null
  readonly detail: string | null
}

/** A line of « Nobody works »: a session and its wait, or what it awaits. */
export interface Still {
  readonly who: string
  readonly wait: Wait | null
  readonly awaits: Awaits | null
}

/** A line on the pull requests nobody attends, as core words them (`unattendedPaneLines`), its time an instant. */
export interface Unattended {
  readonly anomaly: boolean
  readonly label: string
  readonly text: string
  readonly on: string | null
  readonly since: string | null
}

export interface Session {
  readonly key: string
  readonly name: string
  readonly role: 'coordinator' | 'orchestrator' | 'auditor' | 'worker'
  readonly fast: boolean
  /** The other machine it runs on, null for this one. */
  readonly machine: string | null
  readonly account: string | null
  readonly agents: number
  /** Null before its first measure. */
  readonly context: { readonly percent: number; readonly past: boolean; readonly at: string } | null
  readonly wait: Wait | null
  /** What each of its sessions waits on while none works; null while one does. */
  readonly still: readonly Still[] | null
  readonly unattended: readonly Unattended[]
  readonly workers: readonly Worker[]
}

/** What waits on the operator, one entry of « Questions » or « Décisions ». */
export interface Waiting {
  readonly id: string
  readonly kind: 'dialog' | 'question' | 'merge' | 'trial'
  readonly what: string
  readonly detail: string | null
  /** A pull request's address: `what` then follows its name. */
  readonly link: { readonly href: string; readonly text: string } | null
  readonly blocks: string | null
  readonly since: string | null
  readonly tab: string
  readonly machine: string | null
  readonly asked: Asked | null
}

/** The fields of a question asked with `ask`. */
export interface Asked {
  readonly context: string | null
  readonly question: string
  readonly choices: readonly { readonly letter: string; readonly text: string }[]
  readonly recommended: string | null
  readonly why: string | null
  readonly urgent: boolean
}

/** One of the operator's own questions, and its answer. */
export interface Answer {
  readonly id: string
  readonly at: string
  readonly name: string
  readonly machine: string
  readonly words: string
  readonly open: boolean
  readonly nudgedAt: string | null
  readonly answer: string | null
}

export type RequestState = 'reçue' | 'en cours' | 'à confirmer' | 'preuve attendue' | 'à clore' | 'illisible' | 'terminée' | 'prouvée' | 'abandonnée'

export interface RequestRow {
  readonly id: number
  readonly closed: boolean
  readonly prs: readonly { readonly ref: string; readonly state: string | null }[]
  readonly proofs: readonly { readonly machine: string; readonly at: string }[]
}

/** One of the operator's requests and where it stands. */
export interface Request {
  readonly key: string
  readonly holder: string
  readonly label: string
  readonly words: string
  readonly saidAt: string
  readonly closed: boolean
  readonly outcome: string
  readonly state: RequestState
  readonly cause: string | null
  readonly waits: { readonly on: string; readonly him: boolean } | null
  readonly rows: readonly RequestRow[]
}

export interface Report {
  readonly project: string
  readonly file: string
  readonly title: string
  readonly at: string
}

export interface Snapshot {
  /** When the orchestrator last wrote its deck, null when none could be read. */
  readonly readAt: string | null
  readonly sessions: readonly Session[]
  /** « Questions » and « Décisions » together, the oldest first; the tab shows its own kinds. */
  readonly waiting: readonly Waiting[]
  readonly answers: readonly Answer[]
  readonly requests: readonly Request[]
  readonly reports: readonly Report[]
  /** The other machines the panel hears of: their merges and requests do not travel here. */
  readonly machines: readonly string[]
}
