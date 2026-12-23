import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideRoute } from '../lib/sw-policy.js';

const origin = 'https://kepler.example';

test('the app page is fetched fresh when online and cached when offline', () => {
  assert.equal(decideRoute({ url: origin + '/', mode: 'navigate', appOrigin: origin }), 'network-first');
  assert.equal(decideRoute({ url: origin + '/index.html', appOrigin: origin }), 'network-first');
});

test('the shell scripts and logo are fresh when online and cached when offline', () => {
  assert.equal(decideRoute({ url: origin + '/harness.browser.js', appOrigin: origin }), 'network-first');
  assert.equal(decideRoute({ url: origin + '/local-ai/engine.js', appOrigin: origin }), 'network-first');
});

test('live API calls are never cached', () => {
  assert.equal(decideRoute({ url: origin + '/api/data', appOrigin: origin }), 'bypass');
  assert.equal(decideRoute({ url: origin + '/api/providers?provider=groq', method: 'POST', appOrigin: origin }), 'bypass');
});

test('other origins, model files and writes are left to the browser', () => {
  assert.equal(decideRoute({ url: 'https://esm.run/@mlc-ai/web-llm@0.2.83', appOrigin: origin }), 'bypass');
  assert.equal(decideRoute({ url: 'https://huggingface.co/model.bin', appOrigin: origin }), 'bypass');
  assert.equal(decideRoute({ url: origin + '/anything', method: 'PUT', appOrigin: origin }), 'bypass');
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('the service worker loads the routing bundle and never names the API in its cache logic', () => {
  const sw = readFileSync(fileURLToPath(new URL('../sw.js', import.meta.url)), 'utf8');
  assert.match(sw, /importScripts\('\/harness\.browser\.js'\)/);
  assert.match(sw, /KeplerHarness\.swPolicy\.decideRoute/);
  assert.doesNotMatch(sw, /'\/api\//);
});
