import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser } from '../lib/sse.js';

const run = chunks => {
  const p = createSseParser();
  const out = [];
  for (const c of chunks) out.push(...p.push(c));
  out.push(...p.end());
  return out;
};

test('joins an event that arrives in pieces', () => {
  const ev = run(['da', 'ta: {"a":', '1}\n', '\n']);
  assert.deepEqual(ev, [{ event: 'message', data: '{"a":1}' }]);
});

test('accepts CRLF and bare CR endings', () => {
  assert.deepEqual(run(['data: one\r\n\r\ndata: two\r\r']).map(e => e.data), ['one', 'two']);
});

test('a CR at the end of a chunk waits for its LF', () => {
  const p = createSseParser();
  assert.deepEqual(p.push('data: x\r'), []);
  assert.deepEqual(p.push('\n\n'), [{ event: 'message', data: 'x' }]);
});

test('multi-line data is joined with newlines', () => {
  assert.deepEqual(run(['data: a\ndata: b\n\n'])[0].data, 'a\nb');
});

test('comments and unknown fields are ignored; event name is kept', () => {
  assert.deepEqual(run([': keep-alive\nid: 9\nevent: ping\ndata: {}\n\n']), [{ event: 'ping', data: '{}' }]);
});

test('end() flushes a final event that has no blank line after it', () => {
  assert.deepEqual(run(['data: last']), [{ event: 'message', data: 'last' }]);
});
