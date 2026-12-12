/* No cache: a build replaces another on the same address. Served as /service-worker.js in place of each build's own. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
