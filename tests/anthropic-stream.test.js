import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnthropicTranslator } from '../lib/anthropic-stream.js';
import { createSseParser } from '../lib/sse.js';

const sse = (type, obj) => `event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`;

function translate(text) {
  const p = createSseParser();
  const t = createAnthropicTranslator();
  const out = [];
  for (const ev of [...p.push(text), ...p.end()]) out.push(...t.onSse(ev));
  out.push(...t.finish());
  return out;
}

test('thinking goes to reasoning_content and never to content', () => {
  const chunks = translate(
    sse('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Let me work out 2+2.' } }) +
    sse('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'It is 4.' } }) +
    sse('message_stop', {})
  );
  const content = chunks.map(c => c.choices?.[0]?.delta?.content || '').join('');
  const reasoning = chunks.map(c => c.choices?.[0]?.delta?.reasoning_content || '').join('');
  assert.equal(content, 'It is 4.');
  assert.equal(reasoning, 'Let me work out 2+2.');
});

test('signature and JSON deltas are dropped', () => {
  const chunks = translate(
    sse('content_block_delta', { delta: { type: 'signature_delta', signature: 'abc' } }) +
    sse('content_block_delta', { delta: { type: 'input_json_delta', partial_json: '{}' } }) +
    sse('message_stop', {})
  );
  assert.equal(chunks.filter(c => c.choices?.[0]?.delta?.content || c.choices?.[0]?.delta?.reasoning_content).length, 0);
});

test('a finished reply reports finish_reason, and max_tokens maps to length', () => {
  const chunks = translate(sse('message_delta', { delta: { stop_reason: 'max_tokens' } }) + sse('message_stop', {}));
  assert.equal(chunks.at(-1).choices[0].finish_reason, 'length');
});

test('a stream that stops before message_stop is reported as an error', () => {
  const chunks = translate(sse('content_block_delta', { delta: { type: 'text_delta', text: 'Partial' } }));
  assert.ok(chunks.at(-1).error, 'expected an error chunk');
  assert.match(chunks.at(-1).error.message, /cut off/);
});

test('an error event from the provider is passed through', () => {
  const chunks = translate(sse('error', { error: { message: 'overloaded' } }));
  assert.deepEqual(chunks, [{ error: { message: 'overloaded' } }]);
});

test('malformed JSON in an event is skipped without stopping the stream', () => {
  const chunks = translate('event: content_block_delta\ndata: {not json\n\n' +
    sse('content_block_delta', { delta: { type: 'text_delta', text: 'ok' } }) + sse('message_stop', {}));
  assert.equal(chunks[0].choices[0].delta.content, 'ok');
});
