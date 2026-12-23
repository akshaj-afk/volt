import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler, { config } from '../api/pollinations_chat.js';

function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = c => { r.statusCode = c; return r; };
  r.json = o => { r.body = o; return r; };
  r.setHeader = () => {};
  r.send = o => { r.body = o; return r; };
  return r;
}

test('the image route allows the Hobby plan maximum, so slow models are not cut off', () => {
  assert.equal(config.maxDuration, 60);
});

test('with no extra provider configured, the route says so (503), so the page moves on', async () => {
  const saved = { ...process.env };
  for (const k of ['HF_TOKEN', 'TOGETHER_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'CF_ACCOUNT_ID', 'CF_IMAGE_TOKEN']) delete process.env[k];
  try {
    const res = fakeRes();
    await handler({ method: 'POST', query: { op: 'image-any' }, body: { prompt: 'a fox' } }, res);
    assert.equal(res.statusCode, 503);
  } finally {
    process.env = saved;
  }
});

test('an empty prompt is refused', async () => {
  const res = fakeRes();
  await handler({ method: 'POST', query: { op: 'image-any' }, body: { prompt: '  ' } }, res);
  assert.equal(res.statusCode, 400);
});
