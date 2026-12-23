// The page's in-browser model streamer, run against a fake engine (WebLLM itself is not downloaded in tests),
// and checks that the page is wired for the auto model, keyless images and the offline worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(ROOT + 'index.html', 'utf8');

function fnSource(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  return html.slice(start, html.indexOf('\n}\n', start) + 3);
}

function streamerWith(engineChunks) {
  const fakeEngine = {
    chat: { completions: { create: async () => (async function* () {
      for (const c of engineChunks) yield { choices: [{ delta: { content: c } }] };
    })() } }
  };
  const sandbox = {
    console, toast: () => {}, TextEncoder, ReadableStream, Response, AbortController,
    navigator: { gpu: {} },
    getWebLLMEngine: async () => fakeEngine,
    webllmContextTokens: 4096
  };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(ROOT + 'harness.browser.js', 'utf8'), sandbox);
  vm.runInContext(fnSource('webllmSSEResponse'), sandbox);
  return sandbox;
}

test('the in-browser model streams its reply, with its thinking kept out of the reply', async () => {
  const ctx = streamerWith(['<think>weigh it', ' up</think>', 'It is 4.']);
  const text = await ctx.webllmSSEResponse('webllm:auto', [{ role: 'user', content: '2+2?' }], new AbortController().signal).text();
  const deltas = text.split('\n\n').filter(f => f.startsWith('data: {')).map(f => JSON.parse(f.slice(6)).choices[0].delta);
  assert.equal(deltas.map(d => d.content || '').join(''), 'It is 4.');
  assert.equal(deltas.map(d => d.reasoning_content || '').join(''), 'weigh it up');
  assert.equal(text.trimEnd().split('\n\n').at(-1), 'data: [DONE]');
});

test('an engine failure reaches the user as an error line, not an empty reply', async () => {
  const ctx = streamerWith([]);
  ctx.getWebLLMEngine = async () => { throw new Error('not enough GPU memory'); };
  const text = await ctx.webllmSSEResponse('webllm:auto', [], new AbortController().signal).text();
  assert.match(text, /On this device: not enough GPU memory/);
});

test('the picker offers the automatic local model, and it sits with the other local models', () => {
  assert.match(html, /\{ group: 'Local', id: 'webllm:auto', name: 'Auto \(best local model for this device\)' \}/);
});

test('the page resolves the automatic model through the fit check, with a storage check first', () => {
  const engine = fnSource('getWebLLMEngine');
  assert.match(engine, /KeplerHarness\.local\.chooseModel/);
  assert.match(engine, /KeplerHarness\.local\.storageCheck/);
  assert.ok(engine.indexOf('storageCheck') < engine.indexOf('CreateMLCEngine'));
});

test('keyless images try each free model, and the offline worker is registered', () => {
  assert.match(html, /keylessImageUrls\(prompt\)/);
  assert.match(html, /navigator\.serviceWorker\.register\('\/sw\.js'\)/);
  assert.equal((html.match(/function webllmSSEResponse\(/g) || []).length, 1);
});

test('the picker lists the lightweight models, and the engine resolves each one by its key', () => {
  assert.match(html, /\(KeplerHarness\.local\.LITE_CHOICES \|\| \[\]\)\.map\(c => \(\{ group: 'Local', id: 'webllm:lite:' \+ c\.key/);
  assert.match(fnSource('getWebLLMEngine'), /resolveLiteChoice\(id\.slice\('webllm:lite:'\.length\)/);
});

test('the sidebar has a Local AI button that opens a panel with download and delete', () => {
  assert.match(html, /id="navLocal"/);
  assert.match(html, /id="localModelsPanel"/);
  assert.match(html, /\$\('navLocal'\)\?\.addEventListener\('click'/);
  assert.match(fnSource('deleteLocalModel'), /deleteModelAllInfoInCache\(modelId\)/);
  assert.match(fnSource('deleteLocalModel'), /webllmEngine\.unload/);
});

test('the page uses the current WebLLM release from one shared loader', () => {
  assert.match(html, /const WEBLLM_VERSION = '0\.2\.83'/);
  assert.doesNotMatch(html, /web-llm@0\.2\.79/);
  assert.match(fnSource('getWebLLMEngine'), /webllmLibrary\(\)/);
});

test('local replies are fitted to the model window before they are sent', () => {
  const body = fnSource('webllmSSEResponse');
  assert.ok(body.indexOf('fitLocalContext') < body.indexOf('chat.completions.create'));
  assert.match(fnSource('getWebLLMEngine'), /webllmContextTokens = Number\(record\?\.overrides\?\.context_window_size\)/);
});

test('the Local AI panel manages Ollama on this computer: list, download with progress, delete, then refreshes the picker', () => {
  assert.match(html, /id="ollamaList"/);
  assert.match(html, /id="ollamaRefresh"/);
  assert.match(fnSource('pullOllama'), /KeplerHarness\.ollama\.pullRequest|O\.pullRequest/);
  assert.match(fnSource('pullOllama'), /parsePullLine/);
  assert.match(fnSource('deleteOllama'), /O\.deleteRequest/);
  assert.match(fnSource('pullOllama'), /loadProviderModels/);
  assert.match(fnSource('deleteOllama'), /loadProviderModels/);
});

test('the page only talks to Ollama on localhost, and shows setup steps when it cannot reach it', () => {
  assert.match(fnSource('ollamaBase'), /localhost\|127\\\.0\\\.0\\\.1/);
  assert.match(fnSource('renderOllama'), /setupSteps/);
});

test('every on-device model ID is sent to the local streamer, not to a cloud route', () => {
  // The bug: only the two original Qwen IDs matched, so the lightweight and auto models fell through to OpenRouter.
  const dispatch = html.indexOf("useModel.startsWith('webllm:')) {");
  const cloudFallback = html.indexOf("res = await viaProvider(useModel.startsWith('byok:')");
  assert.ok(dispatch > 0, 'the on-device branch is missing');
  assert.ok(dispatch < cloudFallback, 'the on-device branch comes after the cloud fallback');
  assert.doesNotMatch(html, /else if \(WEBLLM_MODELS\[useModel\]\)/);
});
