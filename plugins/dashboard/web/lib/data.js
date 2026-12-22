// What the pages read: the server's answers, kept while they are fresh, and the stream that says they changed.

const kept = new Map()

/** The answer at `path`, from this page's memory until `forget`. Throws the server's status. */
export function read(path) {
  const before = kept.get(path)
  if (before !== undefined) return before
  const asked = fetch(path, { headers: { accept: 'application/json' } }).then(answer => {
    if (!answer.ok) throw Object.assign(new Error(`${path}: ${answer.status}`), { status: answer.status })
    return answer.json()
  })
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
