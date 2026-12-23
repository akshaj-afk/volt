import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tagsRequest, pullRequest, deleteRequest, parsePullLine, installedNames, isInstalled, OLLAMA_PICKS, setupSteps } from '../lib/ollama.js';

test('requests go to the local Ollama server, with the right method and body', () => {
  assert.equal(tagsRequest('http://localhost:11434/').url, 'http://localhost:11434/api/tags');
  const p = pullRequest('http://localhost:11434', 'qwen2.5-coder:7b');
  assert.equal(p.url, 'http://localhost:11434/api/pull');
  assert.equal(JSON.parse(p.init.body).model, 'qwen2.5-coder:7b');
  const d = deleteRequest('http://localhost:11434', 'qwen3:4b');
  assert.equal(d.init.method, 'DELETE');
  assert.equal(d.url, 'http://localhost:11434/api/delete');
});

test('a download line is read as a percentage, and success is detected', () => {
  assert.deepEqual(parsePullLine('{"status":"downloading","completed":50,"total":200}'), { status: 'downloading', percent: 25, done: false, error: null });
  assert.equal(parsePullLine('{"status":"success"}').done, true);
  assert.equal(parsePullLine('{"status":"pulling manifest"}').percent, null);
  assert.equal(parsePullLine('{"error":"pull model manifest: file does not exist"}').error, 'pull model manifest: file does not exist');
  assert.equal(parsePullLine('not json'), null);
});

test('installed models are matched, including the implicit :latest tag', () => {
  const installed = installedNames({ models: [{ name: 'llama3.2:latest' }, { name: 'qwen3:4b' }] });
  assert.equal(isInstalled('llama3.2', installed), true);
  assert.equal(isInstalled('qwen3:4b', installed), true);
  assert.equal(isInstalled('qwen2.5-coder:7b', installed), false);
  assert.deepEqual(installedNames({}), []);
});

test('the one-click picks are the Ollama tags, and the setup steps mention allowing the page', () => {
  assert.ok(OLLAMA_PICKS.every(p => /^[a-z0-9.\-]+:[a-z0-9.\-]+$/.test(p.name)));
  assert.match(setupSteps('http://localhost:11434').join(' '), /OLLAMA_ORIGINS/);
});
