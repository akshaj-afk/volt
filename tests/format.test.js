import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatChemistry, stripMarkers, prepareForDisplay } from '../lib/format.js';

test('counts in formulas become subscripts', () => {
  assert.equal(formatChemistry('Water is H2O.'), 'Water is H<sub>2</sub>O.');
  assert.equal(formatChemistry('Carbon dioxide is CO2'), 'Carbon dioxide is CO<sub>2</sub>');
  assert.equal(formatChemistry('Glucose C6H12O6'), 'Glucose C<sub>6</sub>H<sub>12</sub>O<sub>6</sub>');
});

test('charges become superscripts, and minus is shown as a true minus sign', () => {
  assert.equal(formatChemistry('H+ and OH-'), 'H<sup>+</sup> and OH<sup>&minus;</sup>');
  assert.equal(formatChemistry('Fe2+ and SO4 2-'), 'Fe<sup>2+</sup> and SO<sub>4</sub> 2-');
  assert.equal(formatChemistry('O2- ion'), 'O<sup>2&minus;</sup> ion');
  assert.equal(formatChemistry('NH4+ ion'), 'NH<sub>4</sub><sup>+</sup> ion');
});

test('a reaction keeps its coefficients and arrows', () => {
  assert.equal(formatChemistry('2 H2O -> 2 H+ + 2 OH-'),
    '2 H<sub>2</sub>O -> 2 H<sup>+</sup> + 2 OH<sup>&minus;</sup>');
});

test('ordinary words and product names are not turned into formulas', () => {
  for (const s of ['Is it ok?', 'The MP3 player', 'Use Go or Rust', 'A co-op in Oslo', 'Hi there', 'Tip 2 of 5']) {
    assert.equal(formatChemistry(s), s);
  }
});

test('code, maths and links are left exactly as written', () => {
  assert.equal(formatChemistry('use `H2O` here'), 'use `H2O` here');
  assert.equal(formatChemistry('```\nH2O\n```'), '```\nH2O\n```');
  assert.equal(formatChemistry('see $H_2O$ now'), 'see $H_2O$ now');
  assert.equal(formatChemistry('https://example.com/H2O'), 'https://example.com/H2O');
});

test('the hidden volt markers are removed from display', () => {
  assert.equal(stripMarkers('Done.\n\n[volt-state: 2 H2O -> 2 H+ + 2 OH-]'), 'Done.');
  assert.equal(stripMarkers('Noted. [volt-remember: I like tea]'), 'Noted.');
});

test('prepareForDisplay strips markers and formats chemistry together', () => {
  assert.equal(prepareForDisplay('H2O splits.\n[volt-state: H2O]'), 'H<sub>2</sub>O splits.');
});

test('a half-written marker at the end of a stream is hidden until it is complete', () => {
  assert.equal(stripMarkers('Water splits. [volt-sta'), 'Water splits.');
  assert.equal(stripMarkers('Water splits. [volt-state: 2 H2O'), 'Water splits.');
  assert.equal(stripMarkers('A [square bracket] stays'), 'A [square bracket] stays');
});

test('caret notation becomes a superscript', () => {
  assert.equal(formatChemistry('sulfate SO4^2-'), 'sulfate SO<sub>4</sub><sup>2&minus;</sup>');
  assert.equal(formatChemistry('Al^3+ ion'), 'Al<sup>3+</sup> ion');
});
