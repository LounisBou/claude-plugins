// Generated from packages/core/src by `npm run core`: edit the source, never this copy.
// The shapes of the session names the plugins read: a role and its colon, then a subject of at most
// 25 characters that neither starts nor ends with a blank. Every plugin asks here, never its own regex;
// another language reads the same shape from NAMES_CONTRACT (`names.json` in each plugin's copy).
// A name is written `Orch: billing`; the former `Orch : billing`, a blank before the colon, still
// reads as the same name: sessions started before the change carry it until they restart. A role
// is also read under its former prefix (FORMER_PREFIXES), which records, archives and running
// sessions carry: every decision is taken on the role, never on the word.

/** The role each prefix names, in the order a listing shows them. */
export const ROLES = { Orch: 'orchestrator', Coord: 'coordinator', Audit: 'auditor', Work: 'worker' } as const

/** The prefixes read beside ROLES's, each naming one of its roles: every reader takes them. */
export const FORMER_PREFIXES = { Agent: 'worker' } as const

/** The stored role values read beside ROLES's own, each meaning one of its roles. */
const FORMER_VALUES = { agent: 'worker' } as const

/**
 * The prefix of a session launched to review: a worker by its role, with a worker's rights, whose
 * name is never read as that of another prefix of the role: « Review: x » is not « Work: x ».
 */
export const REVIEW_PREFIXES = { Review: 'worker' } as const

const READ = { ...ROLES, ...FORMER_PREFIXES, ...REVIEW_PREFIXES } as const

export type Prefix = keyof typeof READ
export type Role = (typeof ROLES)[keyof typeof ROLES]

export interface SessionName {
  readonly role: Role
  readonly subject: string
}

/** A subject: 1 to 25 characters, no blank at either end, as a pattern both languages compile. */
const SUBJECT = '\\S(?:.{0,23}\\S)?'

/** The shape as data, for a reader in another language. */
export const NAMES_CONTRACT = { version: 2, roles: ROLES, former: FORMER_PREFIXES, review: REVIEW_PREFIXES, subject: SUBJECT } as const

const PREFIXES = Object.keys(READ).join('|')
const SHAPE = new RegExp(`^(${PREFIXES}) ?: (${SUBJECT})$`, 'u')
const PREFIX = new RegExp(`^(${PREFIXES}) ?:`, 'u')
const SPACED = new RegExp(`^(${PREFIXES}) : `, 'u')

function isPrefix(value: string): value is Prefix {
  return Object.hasOwn(READ, value)
}

const isReviewPrefix = (value: string): boolean => Object.hasOwn(REVIEW_PREFIXES, value)

/** The role and subject a name carries, or null for a name of no role. */
export function parseSessionName(name: string): SessionName | null {
  const match = SHAPE.exec(name)
  const prefix = match?.[1]
  const subject = match?.[2]
  if (prefix === undefined || subject === undefined || !isPrefix(prefix)) return null
  return { role: READ[prefix], subject }
}

/**
 * The role a name's prefix names, whatever follows the colon: a session the operator renamed by
 * hand, its subject past the shape, is of its role all the same. Null for a name of no role.
 */
export function roleOf(name: string | null): Role | null {
  const prefix = name ? PREFIX.exec(name)?.[1] : undefined
  return prefix !== undefined && isPrefix(prefix) ? READ[prefix] : null
}

/** The prefixes that stand for one another as `role`'s, the written one first; a review's stands for none. */
export function prefixesOf(role: Role): Prefix[] {
  return Object.keys(READ).filter(isPrefix).filter(prefix => READ[prefix] === role && !isReviewPrefix(prefix))
}

/** `name` without the prefix of `role`, whatever follows the colon; a review's name and any other as given. */
export function withoutPrefix(name: string, role: Role): string {
  return roleOf(name) === role && !isReviewPrefix(PREFIX.exec(name)?.[1] ?? '') ? name.replace(PREFIX, '').trimStart() : name
}

/**
 * A name carrying its role's written prefix, whichever of that role's it had: for comparing two
 * names only, never shown, stored or sent, a session's name being its address.
 */
export function comparableName(name: string): string {
  return name.replace(PREFIX, (whole, prefix: string) => (isPrefix(prefix) && !isReviewPrefix(prefix) ? `${prefixesOf(READ[prefix])[0]}:` : whole))
}

/** A role as stored: a value of FORMER_VALUES is the role it means, any other is given back. */
export function currentRole(value: string): string {
  return Object.hasOwn(FORMER_VALUES, value) ? FORMER_VALUES[value as keyof typeof FORMER_VALUES] : value
}

/** The name of a session of `prefix`'s role about `subject`; throws when the subject does not fit. */
export function sessionName(prefix: Prefix, subject: string): string {
  const name = `${prefix}: ${subject}`
  if (parseSessionName(name) === null) throw new Error(`not a session subject: ${JSON.stringify(subject)} (1 to 25 characters, no blank at either end)`)
  return name
}

/** A name of the former shape, `Orch : x`, written the current way, `Orch: x`; any other name as given. */
export function currentSessionName(name: string): string {
  return name.replace(SPACED, '$1: ')
}

const ORCH: Prefix = 'Orch'
const ORCH_TYPED = new RegExp(`^${ORCH} ?: *(\\S.*)$`, 's')

/**
 * A session name in the house shape: blanks and the ` [reference]` the host appends left off, a
 * hand-typed « Orch:x » or a former « Orch : x » spelled « Orch: x ». A name the shape does not
 * read as an orchestrator's stays as it was given, trimmed.
 */
export function orchForm(raw: string): string {
  const name = raw.trim().replace(/ \[[^\]\s]+\]$/, '').replace(/\s+$/, '')
  const typed = ORCH_TYPED.exec(name)
  if (typed?.[1] !== undefined) {
    const canonical = `${ORCH}: ${typed[1]}`
    if (parseSessionName(canonical)?.role === 'orchestrator') return canonical
  }
  return name
}

const REFERENCE = / \[[^\]\s]+\]$/

/**
 * The orchestration a session's name says it runs: the name in the house shape, without its reference, which is
 * what a successor keeps; null for a name of any other role. A hand-typed « Orch:x », or the former « Orch : x »,
 * is spelled the current way first.
 */
export function orchestrationOf(name: string | null | undefined): string | null {
  const bare = (name ?? '').trim().replace(REFERENCE, '').trim().replace(/^(\S+?) ?: */u, '$1: ')
  const parsed = parseSessionName(bare)
  return parsed?.role === 'orchestrator' ? sessionName('Orch', parsed.subject) : null
}

/** The owner a dispatch record's owner file (`<record>.owner`) names: its first line, as the orchestration when it reads as one, null when the file is blank. */
export function ownerOf(text: string): string | null {
  const line = (text.split('\n')[0] ?? '').trim()
  return line === '' ? null : orchestrationOf(line) ?? line
}
