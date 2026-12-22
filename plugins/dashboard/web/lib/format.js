// The words the pages say: dates in Paris time, a row's blocker in French, short pull request names.

const PARIS = { timeZone: 'Europe/Paris' }
const dayOf = date => date.toLocaleDateString('fr-CA', PARIS)

/** A date as read at `now`: the hour today, else the day and the hour, the year when it is another. */
export function when(iso, now = new Date()) {
  const date = new Date(iso ?? '')
  if (Number.isNaN(date.getTime())) return '—'
  const hour = date.toLocaleTimeString('fr-FR', { ...PARIS, hour: '2-digit', minute: '2-digit' })
  if (dayOf(date) === dayOf(now)) return hour
  const sameYear = dayOf(date).slice(0, 4) === dayOf(now).slice(0, 4)
  return `${date.toLocaleDateString('fr-FR', { ...PARIS, day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })} ${hour}`
}

export const plural = (count, one, many = `${one}s`) => `${count} ${count > 1 ? many : one}`

/** `owner/repo#12` as it is spoken: `repo#12`. */
export const shortRef = ref => ref.slice(ref.indexOf('/') + 1)
export const prRef = pr => `${shortRef(pr.repo)}#${pr.number}`
export const prUrl = pr => `https://github.com/${pr.repo}/pull/${pr.number}`

/** What a row waits on, in French; the forms are the dispatch record's. */
export function blockerText(blocker, now = new Date()) {
  if (blocker === null) return 'rien ne la bloque'
  const until = /^until (\S+)$/.exec(blocker)
  if (until !== null) return `${new Date(until[1]) <= now ? 'échue depuis le' : 'jusqu’au'} ${when(until[1], now).replace(/^(\d\d:)/, `${now.toLocaleDateString('fr-FR', { ...PARIS, day: 'numeric', month: 'short' })} $1`)}`
  const row = /^row (\d+) closed$/.exec(blocker)
  if (row !== null) return `attend la ligne ${row[1]}`
  const pr = /^PR (\S+) merged$/.exec(blocker)
  if (pr !== null) return `attend la fusion de ${shortRef(pr[1])}`
  if (blocker === 'release installed') return 'attend l’installation d’une version'
  return blocker.replace(/^measure /, 'mesure : ')
}

/** What holds a row, in a few words: its agent or its pull request once it is taken, else what blocks it. */
export function holdText(row, now = new Date()) {
  if (row.state === 'deferred') return 'mise de côté'
  if (row.state === 'working') return row.agent ?? row.prs.map(shortRef).join(', ')
  return blockerText(row.blocker, now)
}

/** The first words of a note, its marks dropped: what a row whose label is a bare code word is about. */
export function excerpt(note, max = 160) {
  const words = (note ?? '').replace(/^\s*(?:#+|>) +/gm, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()
  return words.length <= max ? words : `${words.slice(0, words.lastIndexOf(' ', max) || max)}…`
}

/** A label's code word and the rest: `LEAK: the pool leaks` is `LEAK` and `the pool leaks`. */
export function splitLabel(label) {
  const found = /^([A-Z][A-Z0-9_-]{2,})(?: ?: +(.+))?$/s.exec(label)
  return found === null ? { code: null, text: label } : { code: found[1], text: found[2] ?? '' }
}

export const STATES = {
  due: { label: 'Échue', plural: 'Échues', hint: 'sa date est passée' },
  ready: { label: 'À lancer', plural: 'À lancer', hint: 'plus rien ne la bloque, personne dessus' },
  working: { label: 'En cours', plural: 'En cours', hint: 'un agent ou une PR ouverte la tient' },
  waiting: { label: 'En attente', plural: 'En attente', hint: 'son blocage tient encore' },
  deferred: { label: 'Reportée', plural: 'Reportées', hint: 'mise de côté par l’opérateur' },
}
export const STATE_ORDER = Object.keys(STATES)

export const PRESENCE = { live: 'en ligne', remote: 'en ligne', asleep: 'en sommeil', none: 'sans session' }
export const PR_STATE = { OPEN: 'ouverte', MERGED: 'fusionnée', CLOSED: 'fermée', UNREAD: 'non lue' }
export const GOAL_STATE = { met: 'atteint', open: 'ouvert', deferred: 'reporté', 'ruled-out': 'écarté' }

/** A session's name without its role: `Orch: billing` is `billing`. */
export const bareName = name => name.replace(/^(?:Orch|Audit|Coord) ?: */, '')

export const sizeText = bytes => (bytes < 1024 ? `${bytes} o` : `${Math.round(bytes / 1024)} Ko`)
