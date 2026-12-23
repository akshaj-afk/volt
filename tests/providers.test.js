// Failover behaviour of api/providers.js, against a mocked upstream. Each test uses its own key strings,
// because key health is kept in memory for the life of the module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/providers.js';

function fakeRes() {
  const r = { statusCode: 200, headers: {}, body: '', ended: false, headersSent: false };
  r.status = c => { r.statusCode = c; return r; };
  r.json = o => { r.body = JSON.stringify(o); r.headersSent = true; r.ended = true; return r; };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.flushHeaders = () => { r.headersSent = true; };
  r.write = c => { r.body += typeof c === 'string' ? c : Buffer.from(c).toString(); };
  r.end = () => { r.ended = true; return r; };
  r.on = () => r;
  return r;
}

async function withUpstream(env, responses, body = { model: 'llama-3.1-8b-instant', messages: [{ role: 'user', content: 'hi' }] }) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.Authorization });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(next.body ?? '', { status: next.status, headers: next.headers || {} });
  };
  try {
    const res = fakeRes();
    await handler({ method: 'POST', query: { provider: 'groq' }, url: '/api/providers?provider=groq', body, on: () => {} }, res);
    return { res, calls };
  } finally {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test('a rate-limited key hands over to the next key of the same provider', async () => {
  const env = { GROQ_KEYS: 'failover-key-A,failover-key-B' };
  const { res, calls } = await withUpstream(env, [
    { status: 429, body: '{"error":{"message":"rate limit"}}' },
    { status: 200, body: 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', headers: { 'content-type': 'text/event-stream' } }
  ]);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].auth, calls[1].auth);
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /"ok"/);
});

test('a bad request is not retried on another key, because the model is the problem', async () => {
  const { res, calls } = await withUpstream({ GROQ_KEYS: 'bad-request-key-A,bad-request-key-B' }, [
    { status: 400, body: '{"error":{"message":"model not found"}}' }
  ]);
  assert.equal(calls.length, 1);
  assert.equal(res.statusCode, 400);
  const body = JSON.parse(res.body);
  assert.equal(body.error.code, 'bad_request');
  assert.equal(body.error.retryable, false);
  assert.equal(body.error.provider, 'groq');
});

test('when every key is rate limited, the error says it is retryable', async () => {
  const { res } = await withUpstream({ GROQ_KEYS: 'all-limited-A,all-limited-B' }, [
    { status: 429, body: '{"error":{"message":"slow down"}}' }
  ]);
  const body = JSON.parse(res.body);
  assert.equal(res.statusCode, 429);
  assert.equal(body.error.code, 'rate_limited');
  assert.equal(body.error.retryable, true);
  assert.equal(body.error.message, 'slow down');
});

test('a provider with no keys is a clear not-set-up error, not a crash', async () => {
  const { res, calls } = await withUpstream({ GROQ_KEYS: '' , GROQ_API_KEY: '' }, [{ status: 200, body: '' }]);
  assert.equal(calls.length, 0);
  assert.equal(res.statusCode, 404);
});
