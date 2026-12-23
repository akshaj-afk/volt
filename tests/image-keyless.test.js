import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keylessImageUrls, KEYLESS_IMAGE_MODELS } from '../lib/image-prompt.js';

test('keyless image models are tried in order, each with its own model parameter', () => {
  const urls = keylessImageUrls('a fox', { seed: 7 });
  assert.deepEqual(urls.map(u => u.model), KEYLESS_IMAGE_MODELS);
  assert.ok(urls.every(u => u.url.startsWith('https://image.pollinations.ai/prompt/a%20fox?')));
  assert.match(urls[1].url, /model=turbo/);
  assert.match(urls[0].url, /seed=7/);
});

test('premium models that need a key are never listed as keyless', () => {
  assert.ok(!KEYLESS_IMAGE_MODELS.includes('gptimage'));
  assert.ok(!KEYLESS_IMAGE_MODELS.includes('kontext'));
});
