// End-to-end check of api/anthropic.js with a mocked upstream. The upstream splits a multi-byte emoji across
// two network chunks, which the old decoder handled badly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/anthropic.js';

const frame = (type, obj) => `event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`;

async function runWithUpstream(chunks, { cancelAfter } = {}) {
  const realFetch = globalThis.fetch;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  globalThis.fetch = async () => {
    const enc = new TextEncoder();
    const parts = chunks.map(c => (typeof c === 'string' ? enc.encode(c) : c));
    return new Response(new ReadableStream({
      start(c) { parts.forEach(p => c.enqueue(p)); c.close(); }
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const req = new Request('https://kepler.test/api/anthropic', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-test', messages: [{ role: 'user', content: 'hi' }] })
    });
    const res = await handler(req);
    const text = await res.text();
    return text;
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.ANTHROPIC_API_KEY;
  }
}

test('emoji split across chunks is rendered intact, and thinking stays out of content', async () => {
  const enc = new TextEncoder();
  const full = enc.encode(
    frame('content_block_delta', { delta: { type: 'thinking_delta', thinking: 'plan' } }) +
    frame('content_block_delta', { delta: { type: 'text_delta', text: 'Hi 🚀!' } }) +
    frame('message_stop', {})
  );
  // Cut through the middle of the rocket emoji's UTF-8 bytes.
  const cut = full.indexOf(0xf0);
  const out = await runWithUpstream([full.slice(0, cut + 2), full.slice(cut + 2)]);
  const events = out.split('\n\n').filter(Boolean).map(b => b.replace(/^data: /, ''));
  const contents = events.map(e => (e === '[DONE]' ? '' : JSON.parse(e).choices?.[0]?.delta?.content || '')).join('');
  const reasoning = events.map(e => (e === '[DONE]' ? '' : JSON.parse(e).choices?.[0]?.delta?.reasoning_content || '')).join('');
  assert.equal(contents, 'Hi 🚀!');
  assert.equal(reasoning, 'plan');
  assert.equal(events.at(-1), '[DONE]');
});

test('an interrupted upstream is reported to the client as an error', async () => {
  const out = await runWithUpstream([frame('content_block_delta', { delta: { type: 'text_delta', text: 'half' } })]);
  assert.match(out, /cut off/);
  assert.match(out, /\[DONE\]/);
});

test('a missing key returns 401 without calling upstream', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const res = await handler(new Request('https://kepler.test/api/anthropic', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  }));
  assert.equal(res.status, 401);
});
