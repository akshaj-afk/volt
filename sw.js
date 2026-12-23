// Kepler service worker: keeps the app available offline. The routing rules live in lib/sw-policy.js, which is
// bundled into harness.browser.js and loaded here with importScripts.
importScripts('/harness.browser.js');

const CACHE = 'kepler-shell-v1';
const SHELL = ['/', '/harness.browser.js', '/local-ai/engine.js', '/kepler_logo.png'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // A missing optional asset must not stop the worker from installing.
    await Promise.all(SHELL.map(url => fetch(url).then(r => (r.ok ? cache.put(url, r) : null)).catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const route = KeplerHarness.swPolicy.decideRoute({
    method: event.request.method,
    url: event.request.url,
    mode: event.request.mode,
    appOrigin: self.location.origin
  });
  if (route === 'bypass') return;
  event.respondWith(networkFirst(event.request));
});

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) (await caches.open(CACHE)).put(request, response.clone());
    return response;
  } catch {
    const cached = await caches.match(request);
    return cached || Response.error();
  }
}
