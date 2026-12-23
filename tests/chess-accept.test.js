import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { newChessActivity, acceptPositionUpdate, applyChessMove } from '../lib/chess-state.js';

const fenAfter = (...sans) => { const c = new Chess(); sans.forEach(s => c.move(s)); return c.fen(); };
const start = () => newChessActivity({ activityId: 'g', userSide: 'white' });

test('a reported position one legal move ahead is accepted and recorded', () => {
  const r = acceptPositionUpdate(start(), fenAfter('e4'));
  assert.equal(r.ok, true);
  assert.deepEqual(r.activity.payload.moves, ['e4']);
  assert.equal(r.activity.currentTurn, 'black');
});

test('a reply that carries the user move and Kepler\'s move (two plies) is accepted', () => {
  const r = acceptPositionUpdate(start(), fenAfter('e4', 'e5'));
  assert.equal(r.ok, true);
  assert.deepEqual(r.activity.payload.moves, ['e4', 'e5']);
  assert.equal(r.activity.revision, 2);
});

test('a position four plies away is refused, so the last valid game is kept', () => {
  const r = acceptPositionUpdate(start(), fenAfter('e4', 'e5', 'Nf3', 'Nc6'));
  assert.equal(r.ok, false);
  assert.match(r.reason, /within two moves/);
});

test('a position that is not reachable from the saved one is refused', () => {
  const r = acceptPositionUpdate(start(), fenAfter('d4', 'd5', 'c4'));
  assert.equal(r.ok, false);
});

test('an illegal FEN is refused', () => {
  assert.equal(acceptPositionUpdate(start(), 'this is not a position').ok, false);
});

test('the same position reported again changes nothing', () => {
  const a = acceptPositionUpdate(start(), fenAfter('e4')).activity;
  const r = acceptPositionUpdate(a, a.payload.fen);
  assert.equal(r.unchanged, true);
  assert.equal(r.activity.revision, a.revision);
});

test('with no saved game, the reported position starts one', () => {
  const r = acceptPositionUpdate(null, fenAfter('e4'), { activityId: 'new' });
  assert.equal(r.created, true);
  assert.equal(r.activity.currentTurn, 'black');
});

test('moves in an accepted update still go through turn ownership', () => {
  const a = acceptPositionUpdate(start(), fenAfter('e4', 'e5')).activity;
  assert.equal(applyChessMove(a, { move: 'd4', by: 'kepler' }).code, 'not-your-turn');
});

test('with no saved game, a position that cannot be reached from the start is kept but marked unverified', () => {
  const r = acceptPositionUpdate(null, fenAfter('d4', 'd5', 'c4', 'c6'));
  assert.equal(r.created, true);
  assert.equal(r.unverifiedHistory, true);
  assert.equal(r.activity.unverifiedHistory, true);
});

test('a new game gets an id even when the caller gives none', () => {
  assert.ok(acceptPositionUpdate(null, fenAfter('e4')).activity.activityId);
});
