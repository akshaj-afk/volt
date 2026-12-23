// The page loads harness.browser.js as committed. These checks make sure it matches the sources and works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildBrowserBundle, OUT } from '../scripts/build-browser.mjs';

test('the committed harness.browser.js matches a fresh build (run npm run build:browser after editing lib/)', async () => {
  const fresh = await buildBrowserBundle({ write: false });
  assert.equal(readFileSync(OUT, 'utf8'), fresh);
});

test('the bundle runs as a plain script and exposes the harness', () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(readFileSync(OUT, 'utf8'), ctx);
  const h = ctx.KeplerHarness;
  assert.ok(h, 'window.KeplerHarness is missing');
  assert.equal(typeof h.memory.addMemory, 'function');
  assert.equal(typeof h.chess.acceptPositionUpdate, 'function');
  assert.equal(h.chess.acceptPositionUpdate(null, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1').ok, true);
});

import { inlineInto } from '../scripts/inline-harness.mjs';

test('the helper code inside index.html matches the committed bundle', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const bundle = readFileSync(OUT, 'utf8');
  assert.equal(inlineInto(html, bundle), html, 'run npm run build to refresh the inlined helper');
});
