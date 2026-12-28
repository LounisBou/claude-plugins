// Generated from packages/core/src by `npm run core`: edit the source, never this copy.
// The work a text names: pull requests, and rows of a dispatch record. What two readers join on: a
// fix names the pull request it corrects, a question the work it decides.
const PULL_URLS = /(?:^|[/@.])github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/g
/** The pull requests a text names: `owner/name#N`, `name#N`, `#N` (each a whole word), their URLs. */
const NAMED_PULLS = [
  /(?<![\w/.#-])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)\b/g,
  /(?<![\w/.#-])([A-Za-z0-9_.-]+)#(\d+)\b/g,
  /(?<![\w/.#-])#(\d+)\b/g,
]
/** A row of a dispatch record, as a question names it in either language. */
const NAMED_ROWS = /(?<![\p{L}\d])(?:lignes?|rows?)\s+(\d{1,5})\b/giu
/** At most this many names of each kind are kept. */
export const NAMED_MAX = 10

/** The pull requests `text` names, as written (a URL as `owner/name#N`), each once, in the order of the patterns. */
export function namedPulls(text: string): string[] {
  const names = [...text.matchAll(PULL_URLS)].map(m => `${m[1]}#${m[2]}`)
  for (const pattern of NAMED_PULLS) names.push(...[...text.matchAll(pattern)].map(m => (m.length === 3 ? `${m[1]}#${m[2]}` : `#${m[1]}`)))
  return [...new Set(names)].slice(0, NAMED_MAX)
}

/** The rows `text` names (« ligne 605 », « row 12 »), each once. */
export function namedRows(text: string): string[] {
  return [...new Set([...text.matchAll(NAMED_ROWS)].map(m => m[1] ?? ''))].slice(0, NAMED_MAX)
}
