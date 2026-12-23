// Code mode routing and sampling, read from index.html and run in a sandbox with stub globals.
// Checks that Kilo Code is the first coding route, that code mode retries go to Kilo Code,
// and that code mode keeps the temperature low.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(ROOT + 'index.html', 'utf8');

function fnSource(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found in index.html`);
  return html.slice(start, html.indexOf('\n}\n', start) + 3);
}
function blockSource(prefix, closer) {
  const start = html.indexOf(prefix);
  assert.ok(start >= 0, `${prefix} not found in index.html`);
  return html.slice(start, html.indexOf(closer, start) + closer.length);
}

function load() {
  const sandbox = {
    AUTO_MODEL: { id: 'openrouter/free', name: 'Auto' },
    KILO_AUTO_MODEL: { id: 'kilo:kilo-auto/free', name: 'Auto (free)' },
    UNLISTED_RANK: 99,
    prefs: {}, garbleRetry: false,
    visibleModels: () => [], isBlockedModel: () => false, directProviderOf: () => null,
  };
  const src = [
    blockSource('const PROVIDER_RANK = {', '\n};'),
    fnSource('routeProvider'), fnSource('routeRank'), fnSource('sampleTemp'), fnSource('nextAvailableModel')
  ].join('\n');
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox;
}

test('Kilo Code is the first coding route; Pollinations is no longer first for coding', () => {
  const s = load();
  const kilo = vm.runInContext("routeRank('kilo:kilo-auto/free', 'coding')", s);
  const poll = vm.runInContext("routeRank('pollinations:openai-fast', 'coding')", s);
  assert.equal(kilo, 1);
  assert.ok(poll > kilo);
  for (const m of ['openrouter/free', 'llm7:default', 'llmfaucet:auto:coding']) {
    assert.ok(vm.runInContext(`routeRank('${m}', 'coding')`, s) > kilo, `${m} ranks after Kilo`);
  }
});

test('everyday chat order is unchanged', () => {
  const s = load();
  assert.equal(vm.runInContext("routeRank('pollinations:openai-fast', 'general')", s), 1);
  assert.equal(vm.runInContext("routeRank('kilo:kilo-auto/free', 'general')", s), 2);
});

test('code mode keeps temperature low; normal chat keeps its own setting', () => {
  const s = load();
  vm.runInContext("prefs = { codeMode: true, temp: 1.5 }", s);
  assert.equal(vm.runInContext('sampleTemp()', s), 0.3);
  vm.runInContext("garbleRetry = true", s);
  assert.equal(vm.runInContext('sampleTemp()', s), 0.4);
  vm.runInContext("garbleRetry = false; prefs = { temp: 1.5 }", s);
  assert.equal(vm.runInContext('sampleTemp()', s), 0.9);
  vm.runInContext("prefs = { temp: 0.8 }", s);
  assert.equal(vm.runInContext('sampleTemp()', s), 0.8);
});

test('a code mode retry goes to Kilo Code, unless Kilo Code is the one that failed', () => {
  const s = load();
  vm.runInContext("prefs = { codeMode: true, badModels: [] }", s);
  assert.equal(vm.runInContext("nextAvailableModel('openrouter/free')", s), 'kilo:kilo-auto/free');
  assert.notEqual(vm.runInContext("nextAvailableModel('kilo:kilo-auto/free')", s), 'kilo:kilo-auto/free');
});
