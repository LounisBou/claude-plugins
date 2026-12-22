// The pages' engine, the same under every look: it reads the address, fetches what the page needs, asks ui.js to
// draw it, and draws it again when the server says something changed, the reader's place kept.
import { follow, read } from './lib/data.js'
import { needs, routeOf } from './lib/routes.js'
import { draw } from './ui.js'

const root = document.getElementById('app')
let shown = ''
let turn = 0
let linked = null
/** The page as last drawn, before what the reader opened in it. */
let drawn = ''
/** The ages a page says move by themselves. */
const CLOCK_MS = 60_000

const linkState = () => (linked === null ? 'connecting' : linked ? 'live' : 'lost')

/** What the reader opened, typed and scrolled, carried from the page drawn before to the one that replaces it. */
function placeOf() {
  return {
    open: new Set([...root.querySelectorAll('details[data-key][open]')].map(one => one.dataset.key)),
    fields: new Map([...root.querySelectorAll('[name]')].map(one => [one.name, one.value])),
    focus: document.activeElement?.getAttribute('name') ?? null,
    scrolls: new Map([...root.querySelectorAll('[data-scroll]')].map(one => [one.dataset.scroll, [one.scrollLeft, one.scrollTop]])),
    page: window.scrollY,
  }
}

function putBack(place) {
  for (const one of root.querySelectorAll('details[data-key]')) if (place.open.has(one.dataset.key)) one.open = true
  for (const one of root.querySelectorAll('[name]')) {
    const value = place.fields.get(one.name)
    if (value === undefined || value === one.value) continue
    one.value = value
    one.dispatchEvent(new Event('input', { bubbles: true }))
  }
  for (const one of root.querySelectorAll('[data-scroll]')) one.scrollTo(...place.scrolls.get(one.dataset.scroll) ?? [0, 0])
  if (place.focus !== null) root.querySelector(`[name="${place.focus}"]`)?.focus({ preventScroll: true })
  window.scrollTo(0, place.page)
}

async function show() {
  const mine = ++turn
  const address = location.pathname
  const route = routeOf(address)
  const wanted = needs(route)
  let data
  try {
    const answers = await Promise.all(Object.values(wanted).map(read))
    data = Object.fromEntries(Object.keys(wanted).map((name, k) => [name, answers[k]]))
  } catch (error) {
    data = { error: error.status === 404 ? 'missing' : 'unreachable', detail: error.message }
  }
  // A later page was asked for while this one was read.
  if (mine !== turn) return
  const again = shown === address
  // A page already shown stays when the server stops answering: the link's mark says it.
  if (again && data.error === 'unreachable') return
  let page
  try {
    page = draw({ route, data, linked: linkState() })
  } catch (error) {
    // The server answered something these pages do not know: said, never a page left loading.
    page = draw({ route, data: { error: 'unknown', detail: error.message }, linked: linkState() })
  }
  const text = page.nodes.map(node => node.outerHTML).join('')
  // The same words: the page the reader holds is left alone.
  if (again && text === drawn) return
  drawn = text
  const place = again ? placeOf() : null
  document.title = `${page.title} · Supervision`
  root.replaceChildren(...page.nodes)
  root.removeAttribute('aria-busy')
  shown = address
  if (place !== null) putBack(place)
  else page.enter === undefined ? window.scrollTo(0, 0) : page.enter()
}

export function go(path) {
  history.pushState(null, '', path)
  return show()
}

document.addEventListener('click', event => {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (link === null || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  if (link.target === '_blank' || link.origin !== location.origin) return
  event.preventDefault()
  if (link.pathname !== location.pathname) void go(link.pathname)
})
window.addEventListener('popstate', () => void show())

void show()
follow(() => void show(), holds => {
  linked = holds
  for (const one of document.querySelectorAll('[data-link]')) one.dataset.link = linkState()
})
setInterval(() => void show(), CLOCK_MS)
// The worker rules a whole origin: these pages install theirs only on the server that is their own. On an address
// they share with other projects (a preview, their files then under a path), one left there before is removed.
if ('serviceWorker' in navigator) {
  const own = new URL(import.meta.url).pathname === '/app.js'
  const workers = navigator.serviceWorker
  void (own ? workers.register('/service-worker.js') : workers.getRegistration('/').then(one => one?.unregister())).catch(() => {})
}
