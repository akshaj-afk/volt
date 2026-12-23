import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/chat.js';
import { isAllowedOpenRouterModel, checkOpenRouterBody } from '../lib/free-models.js';

test(':free models and the free router are allowed; premium models are not', () => {
  assert.equal(isAllowedOpenRouterModel('openrouter/free'), true);
  assert.equal(isAllowedOpenRouterModel('meta-llama/llama-3.3-70b-instruct:free'), true);
  assert.equal(isAllowedOpenRouterModel('anthropic/claude-sonnet-4.5'), false);
  assert.equal(isAllowedOpenRouterModel('openai/gpt-5'), false);
  assert.equal(isAllowedOpenRouterModel(''), false);
});

test('an owner can add a specific model through OPENROUTER_MODELS, and only that one', () => {
  assert.equal(isAllowedOpenRouterModel('openai/gpt-oss-20b', 'openai/gpt-oss-20b, x/y'), true);
  assert.equal(isAllowedOpenRouterModel('openai/gpt-5', 'openai/gpt-oss-20b'), false);
});

test('a request body is checked for its model before anything is sent', () => {
  assert.equal(checkOpenRouterBody('{"model":"anthropic/claude-opus-4"}').ok, false);
  assert.equal(checkOpenRouterBody('{"model":"openrouter/free","messages":[]}').ok, true);
  assert.equal(checkOpenRouterBody('not json').ok, false);
});

test('the chat route refuses a premium model without calling OpenRouter', async () => {
  const saved = { KEY: process.env.OPENROUTER_API_KEY };
  process.env.OPENROUTER_API_KEY = 'test-key';
  const realFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response('{}'); };
  try {
    const res = await handler(new Request('https://k.test/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'anthropic/claude-opus-4', messages: [] })
    }));
    assert.equal(res.status, 403);
    assert.equal(called, false);
    assert.match((await res.json()).error.message, /not a free model/);
  } finally {
    globalThis.fetch = realFetch;
    process.env.OPENROUTER_API_KEY = saved.KEY;
  }
});

test('the chat route forwards a free model with the owner\'s key', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key';
  const realFetch = globalThis.fetch;
  let auth = null;
  globalThis.fetch = async (url, init) => { auth = init.headers.Authorization; return new Response('data: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } }); };
  try {
    const res = await handler(new Request('https://k.test/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'openrouter/free', messages: [] })
    }));
    assert.equal(res.status, 200);
    assert.equal(auth, 'Bearer test-key');
  } finally {
    globalThis.fetch = realFetch;
  }
});
