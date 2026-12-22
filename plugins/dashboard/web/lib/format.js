// The words the panel says, its hours in Paris time.

const PARIS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function paris(iso) {
  const date = new Date(iso ?? '')
  if (Number.isNaN(date.getTime())) return null
  const part = Object.fromEntries(PARIS.formatToParts(date).map(one => [one.type, one.value]))
  return { date: `${part.year}-${part.month}-${part.day}`, day: `${part.day}/${part.month}`, minute: `${part.hour}:${part.minute}` }
}
const minutesSince = (iso, now) => Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000))

/** An instant's hour and minute; `?` for none. */
export const minute = iso => paris(iso)?.minute ?? '?'

/** The hour, its day before it when it is not today's. */
export function when(iso, now = new Date()) {
  const at = paris(iso)
  return at === null ? '?' : at.date === paris(now).date ? at.minute : `${at.day} ${at.minute}`
}

/** The hour today, else the day alone. */
export function hourOrDay(iso, now = new Date()) {
  const at = paris(iso)
  return at === null ? '?' : at.date === paris(now).date ? at.minute : at.day
}

/** `dd/mm à hh:mm`. */
export const dayAt = iso => (paris(iso) === null ? '?' : `${paris(iso).day} à ${paris(iso).minute}`)

/** A proof's date, which may carry no hour: its day alone is then said. */
export const provedAt = at => (at.includes('T') ? `${paris(at)?.day} ${paris(at)?.minute}` : `${at.slice(8, 10)}/${at.slice(5, 7)}`)

/** How long ago, as « Sessions » says it: `now`, `5m`, `3h`. */
export function age(iso, now = new Date()) {
  const minutes = minutesSince(iso, now)
  return Number.isNaN(minutes) ? '' : minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`
}

/** `depuis 14:10 (25 min)`, as the cards of « Questions » and « Décisions » say it. */
export function sinceText(iso, now = new Date()) {
  if (paris(iso) === null) return 'depuis ?'
  const minutes = minutesSince(iso, now)
  const long = minutes < 60 ? `${minutes} min` : minutes < 24 * 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${Math.floor(minutes / (24 * 60))} j`
  return `depuis ${when(iso, now)} (${long})`
}

/** A session's wait in the panel's words, its start said when known. */
export const statusText = wait => {
  const since = minute(wait.since) === '?' ? '' : ` since ${minute(wait.since)}`
  return wait.kind === 'done' ? `done${since}, proposes to be closed` : `waiting for the operator${since}`
}

/** A line of « Nobody works »: who waits, on what, and until when. */
export function stillText({ who, wait, awaits }, now = new Date()) {
  if (wait !== null) return `${who} · ${statusText(wait)}${wait.kind === 'done' ? '' : ` — blocks: ${wait.blocks ?? 'unsaid'}`}`
  if (awaits.on === null) return `no session said what would wake it, since ${minute(awaits.since)}`
  const end = awaits.until === null ? `no end announced, since ${minute(awaits.since)}` : `${new Date(awaits.until) < now ? 'was due at' : 'until'} ${minute(awaits.until)}`
  return `${who} · ${awaits.on} · ${end}`
}

/** `owner/repo#12` as it is spoken: `repo#12`. */
export const shortRef = ref => ref.slice(ref.indexOf('/') + 1)

const ANSWER_LINES = 3
const ANSWER_CHARS = 240

/** An answer's first lines, their marks dropped, and how many are left; `cut` when that is not all of it. */
export function shortAnswer(answer) {
  const lines = answer.replace(/^```.*$/gm, '').split('\n').filter(line => line.trim() !== '')
  const shown = []
  let room = ANSWER_CHARS
  for (const line of lines.slice(0, ANSWER_LINES)) {
    if (room <= 0) break
    shown.push(line.slice(0, room))
    room -= line.length
  }
  const left = lines.length - shown.length
  return { lines: shown.map(line => line.replace(/\*\*|`|^#+ /g, '')), left, cut: left > 0 || room < 0 }
}

/** A French text whose double punctuation never starts a line alone. */
export const joined = text => text.replace(/ ([?!:;»])/g, '\u00a0$1')

/** A text as a search compares it: no accent, no capital. */
export const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
