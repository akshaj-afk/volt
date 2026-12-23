import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newChessActivity, applyChessMove, legalMoves, validateChessActivity,
  loadChessActivity, migrateLegacyGameState, describeForPrompt
} from '../lib/chess-state.js';

const play = (a, moves) => moves.reduce((acc, [m, by]) => {
  const r = applyChessMove(acc, { move: m, by });
  assert.ok(r.ok, `expected ${m} by ${by} to be accepted: ${r.error}`);
  return r.activity;
}, a);

test('a new game starts with White to move and revision 0', () => {
  const a = newChessActivity({ activityId: 'g1', userSide: 'white' });
  assert.equal(a.currentTurn, 'white');
  assert.equal(a.revision, 0);
  assert.equal(validateChessActivity(a).length, 0);
});

test('the model cannot move on the user\'s turn', () => {
  const a = newChessActivity({ activityId: 'g1', userSide: 'white' });
  const r = applyChessMove(a, { move: 'e4', by: 'kepler' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'not-your-turn');
});

test('illegal moves are rejected and leave the game untouched', () => {
  const a = newChessActivity({ activityId: 'g1' });
  const r = applyChessMove(a, { move: 'e5', by: 'user' });   // Black's pawn cannot move on White's turn
  assert.equal(r.ok, false);
  assert.equal(r.code, 'illegal-move');
  assert.equal(a.revision, 0);
  assert.equal(a.payload.fen, newChessActivity({ activityId: 'g1' }).payload.fen);
});

test('turns alternate, the revision increases, and the move list grows', () => {
  const a = play(newChessActivity({ activityId: 'g1' }), [['e4', 'user'], ['e5', 'kepler'], ['Nf3', 'user']]);
  assert.equal(a.currentTurn, 'black');
  assert.equal(a.revision, 3);
  assert.deepEqual(a.payload.moves, ['e4', 'e5', 'Nf3']);
});

test('accepts coordinate moves as well as SAN', () => {
  const r = applyChessMove(newChessActivity({ activityId: 'g1' }), { move: { from: 'e2', to: 'e4' }, by: 'user' });
  assert.equal(r.ok, true);
  assert.equal(r.san, 'e4');
});

test('Fool\'s mate ends the game with a result for Black', () => {
  const a = play(newChessActivity({ activityId: 'g1', userSide: 'white' }), [
    ['f3', 'user'], ['e5', 'kepler'], ['g4', 'user'], ['Qh4#', 'kepler']
  ]);
  assert.equal(a.status, 'finished');
  assert.equal(a.payload.result, '0-1');
  assert.equal(a.payload.reason, 'checkmate');
  const after = applyChessMove(a, { move: 'a3', by: 'user' });
  assert.equal(after.code, 'not-active');
});

test('a reloaded game restores the same position and turn', () => {
  const a = play(newChessActivity({ activityId: 'g1' }), [['d4', 'user'], ['d5', 'kepler']]);
  const reloaded = loadChessActivity(JSON.stringify(a));
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.activity.payload.fen, a.payload.fen);
  assert.equal(reloaded.activity.currentTurn, 'white');
});

test('a tampered record whose turn does not match the position is refused on load', () => {
  const a = play(newChessActivity({ activityId: 'g1' }), [['e4', 'user']]);
  const tampered = { ...a, currentTurn: 'white' };
  const r = loadChessActivity(tampered);
  assert.equal(r.ok, false);
  assert.match(r.problems.join(' '), /does not match/);
});

test('an invalid FEN in storage is refused', () => {
  const a = { ...newChessActivity({ activityId: 'g1' }), payload: { fen: 'not a fen', moves: [] } };
  assert.equal(loadChessActivity(a).ok, false);
});

test('legal moves list matches the position and is empty after the game ends', () => {
  const start = newChessActivity({ activityId: 'g1' });
  assert.equal(legalMoves(start).length, 20);
  const mated = play(start, [['f3', 'user'], ['e5', 'kepler'], ['g4', 'user'], ['Qh4#', 'kepler']]);
  assert.deepEqual(legalMoves(mated), []);
});

test('the prompt block states the position and whose move it is, and lists legal moves for Kepler', () => {
  const a = play(newChessActivity({ activityId: 'g1', userSide: 'white' }), [['e4', 'user']]);
  const text = describeForPrompt(a);
  assert.match(text, /It is Kepler's move \(black\)/);
  assert.match(text, /Position \(FEN\)/);
  assert.match(text, /e5/);
});

test('legacy [volt-state] text yields a position only when a legal FEN is inside it', () => {
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
  const ok = migrateLegacyGameState(`Board: ${fen}. Kepler is Black. Your move.`, { activityId: 'old1' });
  assert.equal(ok.ok, true);
  assert.equal(ok.activity.payload.fen, fen);
  assert.equal(ok.activity.currentTurn, 'white');
  assert.equal(ok.activity.migrated, true);
  assert.equal(ok.needsColourConfirmation, true);
  assert.equal(validateChessActivity(ok.activity).length, 0);
});

test('legacy text with no recoverable position is not turned into a game', () => {
  assert.equal(migrateLegacyGameState('We were playing the Italian game, I think.').ok, false);
  assert.equal(migrateLegacyGameState('none').ok, false);
});
