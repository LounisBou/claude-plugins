// Installed, the dashboard opens without the network on what it last read. The network always comes
// first: a page never shows an older copy while the server answers. The event stream is never kept.
const CACHE = 'dashboard-1'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(names => Promise.all(names.filter(name => name.startsWith('dashboard-') && name !== CACHE).map(name => caches.delete(name)))).then(() => self.clients.claim()),
))

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname === '/api/events') return
  // Every page is the same document.
  const key = request.mode === 'navigate' ? '/' : request
  event.respondWith(fetch(request).then(answer => {
    if (answer.ok) {
      const copy = answer.clone()
      event.waitUntil(caches.open(CACHE).then(cache => cache.put(key, copy)))
    }
    return answer
  }, async error => {
    const before = await caches.match(key)
    if (before === undefined) throw error
    return before
  }))
})
