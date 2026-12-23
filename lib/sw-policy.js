// Routing rules for the service worker. Kept here so they are tested like everything else.
// Fresh when online, cached when offline. Live data (/api) is never served from the cache.

export const SHELL_ASSETS = ['/harness.browser.js', '/local-ai/engine.js', '/kepler_logo.png'];

/*
 * Returns 'bypass' (the browser handles it) or 'network-first' (fresh when online, cached copy when offline).
 * `appOrigin` is the origin the app is served from.
 */
export function decideRoute({ method = 'GET', url, mode = '', appOrigin }) {
  if (String(method).toUpperCase() !== 'GET') return 'bypass';
  const u = new URL(url, appOrigin);
  if (u.origin !== appOrigin) return 'bypass';          // model files, CDNs and images are never intercepted
  if (u.pathname.startsWith('/api/')) return 'bypass';   // live data is never served from the cache
  if (mode === 'navigate' || u.pathname === '/' || u.pathname.endsWith('.html')) return 'network-first';
  if (SHELL_ASSETS.includes(u.pathname)) return 'network-first';
  return 'bypass';
}
