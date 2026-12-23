import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refineImagePrompt, levenshtein } from '../lib/image-prompt.js';

test('the reported request is read as the Hall-Héroult process, with the misspellings noted', () => {
  const r = refineImagePrompt('make an image of hall heroult proces');
  assert.equal(r.topic, 'Hall-Héroult process');
  assert.match(r.prompt, /aluminium electrolysis cell/);
  assert.match(r.prompt, /cryolite/);
  assert.ok(r.corrections.includes('proces'));
  assert.match(r.note, /Read "hall heroult proces" as the Hall-Héroult process/);
});

test('the correct spelling is recognised too, with no corrections', () => {
  const r = refineImagePrompt('draw a diagram of the Hall-Héroult process');
  assert.equal(r.topic, 'Hall-Héroult process');
  assert.deepEqual(r.corrections, []);
});

test('the request words are removed from an ordinary subject', () => {
  assert.equal(refineImagePrompt('make an image of a fox in snow').prompt, 'a fox in snow');
  assert.equal(refineImagePrompt('draw me a lighthouse at dusk').prompt, 'lighthouse at dusk');
});

test('a hall on its own is not mistaken for the process', () => {
  const r = refineImagePrompt('make an image of a concert hall');
  assert.equal(r.topic, null);
  assert.equal(r.prompt, 'a concert hall');
});

test('other known topics are expanded', () => {
  assert.equal(refineImagePrompt('make a picture of the haber proces').topic, 'Haber process');
  assert.equal(refineImagePrompt('illustrate photosynthesis').topic, 'photosynthesis');
  assert.equal(refineImagePrompt('make an image of photosynthesis').topic, 'photosynthesis');
});

test('the edit-distance helper behaves', () => {
  assert.equal(levenshtein('proces', 'process'), 1);
  assert.equal(levenshtein('cat', 'cat'), 0);
  assert.equal(levenshtein('kitten', 'sitting'), 3);
});

test('quoted text is pulled out and stated exactly in the prompt', () => {
  const r = refineImagePrompt('make an image of a shop sign that says "OPEN 24 HOURS"');
  assert.deepEqual(r.texts, ['OPEN 24 HOURS']);
  assert.match(r.prompt, /spelled exactly as written.*"OPEN 24 HOURS"/);
});

test('a picture with no text to render is unchanged', () => {
  assert.equal(refineImagePrompt('make an image of a fox').prompt, 'a fox');
});
