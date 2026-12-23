import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LITE_CHOICES, resolveLiteChoice } from '../lib/local-llm.js';

const list = [
  { model_id: 'Qwen3-4B-q4f16_1-MLC', vram_required_MB: 3400 },
  { model_id: 'Qwen3-4B-q4f32_1-MLC', vram_required_MB: 4200 },
  { model_id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', vram_required_MB: 900 },
  { model_id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC', vram_required_MB: 2100 }
];

test('each lightweight choice has a unique key, a name, a size, and an anchored pattern', () => {
  const keys = LITE_CHOICES.map(c => c.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const c of LITE_CHOICES) {
    assert.ok(c.name && c.size && c.note, c.key);
    assert.ok(c.pattern.source.startsWith('^') && c.pattern.source.endsWith('$'), c.key);
  }
});

test('a choice resolves to its exact WebLLM ID, not a neighbouring build', () => {
  assert.equal(resolveLiteChoice('qwen3-4b', list), 'Qwen3-4B-q4f16_1-MLC');
  assert.equal(resolveLiteChoice('llama-3.2-1b', list), 'Llama-3.2-1B-Instruct-q4f16_1-MLC');
});

test('a choice missing from the loaded WebLLM version is reported as missing, not guessed', () => {
  assert.equal(resolveLiteChoice('qwen3-1.7b', list), null);
  assert.equal(resolveLiteChoice('no-such-key', list), null);
  assert.equal(resolveLiteChoice('qwen3-4b', []), null);
});

import { liteModelStatus } from '../lib/local-llm.js';

test('the panel shows whether a model is missing, not downloaded, or ready offline', () => {
  assert.equal(liteModelStatus({ modelId: null, cached: false }).state, 'missing');
  assert.equal(liteModelStatus({ modelId: 'Qwen3-4B-q4f16_1-MLC', cached: false }).state, 'not-downloaded');
  assert.equal(liteModelStatus({ modelId: 'Qwen3-4B-q4f16_1-MLC', cached: true }).state, 'downloaded');
});

import { fitLocalContext } from '../lib/local-llm.js';

test('a long chat is cut to fit the model, keeping the system prompt and the newest messages', () => {
  const long = 'x'.repeat(2000);
  const msgs = [
    { role: 'system', content: 'You are Kepler.' },
    ...Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i} ${long}` })),
    { role: 'user', content: 'and now?' }
  ];
  const r = fitLocalContext(msgs, { contextTokens: 4096, replyTokens: 1024 });
  assert.equal(r.trimmed, true);
  assert.equal(r.messages[0].role, 'system');
  assert.equal(r.messages.at(-1).content, 'and now?');
  const chars = r.messages.reduce((n, m) => n + m.content.length, 0);
  assert.ok(chars <= (4096 - 1024) * 3, `kept ${chars} characters`);
});

test('a short chat is sent whole, and reported as not trimmed', () => {
  const msgs = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: 'ok' }];
  const r = fitLocalContext(msgs);
  assert.equal(r.trimmed, false);
  assert.equal(r.messages.length, 3);
});

test('one huge message keeps its end, which is usually the question', () => {
  const r = fitLocalContext([{ role: 'user', content: 'a'.repeat(20000) + ' What is H2O?' }]);
  assert.equal(r.trimmed, true);
  assert.ok(r.messages[0].content.endsWith('What is H2O?'));
});

test('the coding models are listed first, and resolve to their exact WebLLM IDs', () => {
  assert.equal(LITE_CHOICES[0].key, 'qwen-coder-7b');
  const coder = [{ model_id: 'Qwen2.5-Coder-7B-Instruct-q4f16_1-MLC', vram_required_MB: 5000 }, { model_id: 'Qwen2.5-Coder-7B-Instruct-q4f32_1-MLC', vram_required_MB: 5800 }];
  assert.equal(resolveLiteChoice('qwen-coder-7b', coder), 'Qwen2.5-Coder-7B-Instruct-q4f16_1-MLC');
  assert.equal(resolveLiteChoice('qwen-coder-3b', coder), null);
});
