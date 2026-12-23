import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserSupport, chooseModel, toEngineMessages, createThinkSplitter, sseDelta, SSE_DONE, storageCheck } from '../lib/local-llm.js';

test('local models need WebGPU, and warn outside Chrome and Edge', () => {
  assert.equal(browserSupport({ hasGpu: false }).supported, false);
  assert.match(browserSupport({ hasGpu: false }).reason, /WebGPU/);
  assert.equal(browserSupport({ hasGpu: true, userAgent: 'Mozilla/5.0 Chrome/125.0 Safari' }).supported, true);
  assert.match(browserSupport({ hasGpu: true, userAgent: 'Mozilla/5.0 Firefox/130.0' }).warning, /Chrome and Edge/);
});

const catalog = [
  { model_id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', vram_required_MB: 900 },
  { model_id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC', vram_required_MB: 2100 },
  { model_id: 'Qwen3-4B-q4f16_1-MLC', vram_required_MB: 3400 },
  { model_id: 'Llama-3.1-8B-Instruct-q4f32_1-MLC', vram_required_MB: 6000 },
  { model_id: 'Phi-3.5-vision-instruct-q4f16_1-MLC', vram_required_MB: 2500 },
  { model_id: 'Big-70B-q4', vram_required_MB: 40000 }
];

test('the best family that fits the memory cap is chosen, and vision models are skipped', () => {
  assert.equal(chooseModel(catalog).model_id, 'Qwen3-4B-q4f16_1-MLC');
  assert.equal(chooseModel(catalog.filter(m => !/Qwen3/.test(m.model_id))).model_id, 'Llama-3.2-3B-Instruct-q4f16_1-MLC');
});

test('nothing is chosen when no model fits, or the list is empty', () => {
  assert.equal(chooseModel([{ model_id: 'Big-70B', vram_required_MB: 40000 }]), null);
  assert.equal(chooseModel([]), null);
  assert.equal(chooseModel(undefined), null);
});

test('chat content arrays are flattened, and empty messages are dropped', () => {
  const out = toEngineMessages([
    { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: {} }, { type: 'text', text: 'there' }] },
    { role: 'assistant', content: '   ' },
    { role: 'tool', content: 'x' }
  ]);
  assert.deepEqual(out, [{ role: 'user', content: 'hi\nthere' }, { role: 'user', content: 'x' }]);
});

test('thinking is kept out of the reply, even when the tags are split across chunks', () => {
  const s = createThinkSplitter();
  const parts = ['<thi', 'nk>plan the answer</th', 'ink>It is 4.'].map(p => s.push(p));
  const content = parts.map(p => p.content).join('') + s.end().content;
  const reasoning = parts.map(p => p.reasoning).join('') + s.end().reasoning;
  assert.equal(content, 'It is 4.');
  assert.equal(reasoning, 'plan the answer');
});

test('text with no thinking tags passes straight through', () => {
  const s = createThinkSplitter();
  assert.equal(s.push('Hello ').content, 'Hello ');
  assert.equal(s.push('world').content, 'world');
});

test('a partial tag that never completes is shown rather than lost', () => {
  const s = createThinkSplitter();
  const a = s.push('value is 3 <');
  const b = s.end();
  assert.equal(a.content + b.content, 'value is 3 <');
});

test('SSE frames carry content and reasoning in the shape the page reads', () => {
  assert.equal(sseDelta({ content: 'a' }), 'data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
  assert.equal(sseDelta({ reasoning: 'b' }), 'data: {"choices":[{"delta":{"reasoning_content":"b"}}]}\n\n');
  assert.equal(SSE_DONE, 'data: [DONE]\n\n');
});

test('storage check requires some headroom over the model size', () => {
  const MB = 1024 * 1024;
  assert.equal(storageCheck({ quota: 10000 * MB, usage: 0, neededMB: 3000 }).ok, true);
  assert.equal(storageCheck({ quota: 3500 * MB, usage: 0, neededMB: 3000 }).ok, false);
  assert.equal(storageCheck({ quota: undefined, neededMB: 3000 }).ok, true);
});
