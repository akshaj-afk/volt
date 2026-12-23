// Starts the whole page in a DOM simulator, with the network switched off, and checks that it runs to the end
// without an error and still builds the model picker with Auto selected. This catches a page that stops
// halfway through its start-up script, which the unit tests cannot see.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('the page starts without a script error and builds the model picker with Auto', async () => {
  let html = readFileSync(ROOT + 'index.html', 'utf8');
  html = html.replace('<script src="/harness.browser.js"></script>',
    `<script>${readFileSync(ROOT + 'harness.browser.js', 'utf8')}</script>`);
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.detail?.stack || e.message || e).split('\n').slice(0, 2).join(' | ')));
  const dom = new JSDOM(html, {
    url: 'https://kepler.test/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = async () => new Response('{}', { status: 503 });   // no network: provider lists fail, as they may for a user
      w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
      w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      w.scrollTo = () => {};
    }
  });
  await new Promise(r => setTimeout(r, 2500));
  const w = dom.window;
  try {
    assert.deepEqual(errors, [], 'the page script threw an error during start-up');
    assert.equal(w.document.getElementById('modelLabel').textContent, 'Auto');
    const ids = w.eval('MODELS.map(m => m.id)');
    assert.ok(ids.includes('openrouter/free'), 'Auto model is missing from the list');
    assert.ok(ids.includes('webllm:auto'), 'the on-device model is missing from the list');
  } finally {
    w.close();
  }
});

test('the page still builds the full model list when the helper bundle does not load', async () => {
  // The reported failure: /harness.browser.js does not load, so only Auto used to appear.
  const html = readFileSync(ROOT + 'index.html', 'utf8');
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.detail?.message || e.message || e).slice(0, 200)));
  const dom = new JSDOM(html, {
    url: 'https://kepler.test/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = async () => new Response('{}', { status: 503 });
      w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
      w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      w.scrollTo = () => {};
    }
  });
  await new Promise(r => setTimeout(r, 2500));
  const w = dom.window;
  try {
    assert.deepEqual(errors, [], 'the page script threw without the helper bundle');
    const count = w.eval('MODELS.length');
    assert.ok(count > 5, `only ${count} model(s) listed without the helper bundle`);
    assert.equal(w.eval('KeplerHarness.degraded'), true);
  } finally {
    w.close();
  }
});
