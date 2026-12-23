import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchReplace, replaceOnce, applyEdits } from '../lib/patch.js';

const block = (search, replace) => `<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;

test('parses one or more blocks and keeps their text exactly', () => {
  const p = parseSearchReplace(block('a = 1', 'a = 2') + '\n\nsome prose\n\n' + block('b', 'c'));
  assert.equal(p.ok, true);
  assert.deepEqual(p.blocks, [{ search: 'a = 1', replace: 'a = 2' }, { search: 'b', replace: 'c' }]);
});

test('an unterminated block is an error, not a partial edit', () => {
  assert.equal(parseSearchReplace('<<<<<<< SEARCH\nx\n=======\ny').ok, false);
  assert.equal(parseSearchReplace('<<<<<<< SEARCH\nx\n>>>>>>> REPLACE').ok, false);
});

test('an empty SEARCH block is refused, because it would match everywhere', () => {
  const p = parseSearchReplace(block('', 'x'));
  assert.equal(p.ok, false);
});

test('a SEARCH that matches twice is rejected as ambiguous', () => {
  const r = replaceOnce('x = 1\ny = 2\nx = 1\n', 'x = 1', 'x = 9');
  assert.equal(r.ok, false);
  assert.match(r.reason, /ambiguous/);
});

test('a stale SEARCH that no longer matches is rejected', () => {
  const r = replaceOnce('let a = 1;', 'let a = 99;', 'let a = 2;');
  assert.equal(r.ok, false);
  assert.match(r.reason, /not found/);
});

test('trailing whitespace differences are tolerated when the match is still unique', () => {
  const r = replaceOnce('one   \ntwo\nthree\n', 'one\ntwo', 'ONE\nTWO');
  assert.equal(r.ok, true);
  assert.equal(r.text, 'ONE\nTWO\nthree\n');
});

test('CRLF files keep CRLF line endings after an edit', () => {
  const r = replaceOnce('a\r\nb\r\nc\r\n', 'a\nb', 'x\ny\nz');
  assert.equal(r.ok, true);
  assert.equal(r.text, 'x\r\ny\r\nz\r\nc\r\n');
});

test('a set of edits is all-or-nothing: one bad block leaves the file unchanged', () => {
  const original = 'alpha\nbeta\ngamma\n';
  const r = applyEdits(original, [
    { search: 'alpha', replace: 'ALPHA' },
    { search: 'missing line', replace: 'x' }
  ]);
  assert.equal(r.ok, false);
  assert.equal(r.failedIndex, 1);
  assert.equal(r.text, original);
});

test('edits apply in order, so a later block can match text an earlier one wrote', () => {
  const r = applyEdits('count = 1\n', [
    { search: 'count = 1', replace: 'count = 2' },
    { search: 'count = 2', replace: 'count = 3' }
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.text, 'count = 3\n');
});
