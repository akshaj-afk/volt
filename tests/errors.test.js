import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerError, classifyStatus } from '../lib/errors.js';

test('rate limits and server errors are retryable, bad requests and auth failures are not', () => {
  assert.equal(classifyStatus(429).retryable, true);
  assert.equal(classifyStatus(503).retryable, true);
  assert.equal(classifyStatus(400).retryable, false);
  assert.equal(classifyStatus(401).code, 'auth');
  assert.equal(classifyStatus(402).code, 'quota');
});

test('the standard body carries message, code, retryable and provider', () => {
  const e = providerError({ status: 429, provider: 'groq', message: 'slow down' });
  assert.deepEqual(e, { error: { message: 'slow down', code: 'rate_limited', retryable: true, provider: 'groq' } });
});

test('an empty upstream answer is an error, never an empty success', () => {
  assert.equal(providerError({ status: 0 }).error.code, 'network');
});
