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
