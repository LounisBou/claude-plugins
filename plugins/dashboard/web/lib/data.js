// What the pages read: the server's answers, kept while they are fresh, and the stream that says they changed.

const kept = new Map()

/** A read with no answer by then has failed: the page says so instead of waiting. */
const PATIENCE_MS = 15_000

/** The answer at `path`, from this page's memory until something changes. Throws what failed, with the server's status. */
export function read(path) {
  const before = kept.get(path)
  if (before !== undefined) return before
  const stop = new AbortController()
  const late = setTimeout(() => stop.abort(new Error('no answer')), PATIENCE_MS)
  const asked = fetch(path, { headers: { accept: 'application/json' }, signal: stop.signal }).then(answer => {
    if (!answer.ok) throw Object.assign(new Error(String(answer.status)), { status: answer.status })
    return answer.json()
  }).catch(error => {
    throw Object.assign(new Error(`${path}: ${error.message}`), { status: error.status })
  }).finally(() => clearTimeout(late))
  asked.catch(() => kept.delete(path))
  kept.set(path, asked)
  return asked
}

/** Calls `changed` each time the server says something changed, and `linked` with whether the stream holds. */
export function follow(changed, linked) {
  const stream = new EventSource('/api/events')
  let dropped = false
  stream.addEventListener('open', () => {
    linked(true)
    // What changed while the stream was down was never said: read again.
    if (dropped) refresh()
    dropped = false
  })
  stream.addEventListener('error', () => {
    dropped = true
    linked(false)
  })
  const refresh = () => {
    kept.clear()
    changed()
  }
  stream.addEventListener('change', refresh)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh()
  })
}
