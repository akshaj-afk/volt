// Chess game state owned by the application, not by the model.
//
// The model may describe moves in prose. Only moves validated here change the position. Whose turn it is comes
// from the stored activity and the rules engine (chess.js), never from model output. Each accepted move
// increments `revision`, so a stale write can be detected.

import { Chess } from 'chess.js';

export const CHESS_SCHEMA_VERSION = 1;
const SIDE_OF_COLOR = { w: 'white', b: 'black' };
const COLOR_OF_SIDE = { white: 'w', black: 'b' };

/* A new game. `userSide` says which colour the person plays; Kepler plays the other. */
export function newChessActivity({ activityId, userSide = 'white', now = Date.now() } = {}) {
  if (!activityId) throw new Error('activityId is required');
  if (userSide !== 'white' && userSide !== 'black') throw new Error('userSide must be "white" or "black"');
  const chess = new Chess();
  return {
    activityId: String(activityId),
    type: 'chess',
    status: 'active',
    participants: {
      white: userSide === 'white' ? 'user' : 'kepler',
      black: userSide === 'black' ? 'user' : 'kepler'
    },
    currentTurn: 'white',
    payload: { fen: chess.fen(), moves: [], result: null, reason: null },
    revision: 0,
    updatedAt: now
  };
}

/* Checks a stored activity and returns the list of problems (empty when it is sound). */
export function validateChessActivity(a) {
  const problems = [];
  if (!a || typeof a !== 'object') return ['activity is missing'];
  if (a.type !== 'chess') problems.push('not a chess activity');
  if (!a.activityId) problems.push('activityId is missing');
  if (!Number.isInteger(a.revision) || a.revision < 0) problems.push('revision must be a whole number');
  if (!['active', 'finished'].includes(a.status)) problems.push('status must be active or finished');
  if (!a.participants || !['user', 'kepler'].includes(a.participants.white) || !['user', 'kepler'].includes(a.participants.black)) {
    problems.push('participants must name the user or kepler for each side');
  }
  if (!SIDE_OF_COLOR[COLOR_OF_SIDE[a.currentTurn]]) problems.push('currentTurn must be white or black');
  let chess = null;
  try {
    chess = new Chess(a.payload?.fen);
  } catch {
    problems.push('the stored position is not a legal FEN');
  }
  if (chess && SIDE_OF_COLOR[chess.turn()] !== a.currentTurn) {
    problems.push('currentTurn does not match the stored position');
  }
  return problems;
}

/* Returns the activity as stored, or throws if it is corrupt. Used on reload so a bad record is never resumed. */
export function loadChessActivity(raw) {
  const a = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const problems = validateChessActivity(a);
  if (problems.length) return { ok: false, problems };
  return { ok: true, activity: a };
}

/* Applies one move. `by` is 'user' or 'kepler' and must own the side to move. */
export function applyChessMove(activity, { move, by, now = Date.now() }) {
  const fail = (code, error) => ({ ok: false, code, error });
  const problems = validateChessActivity(activity);
  if (problems.length) return fail('invalid-state', problems.join('; '));
  if (activity.status !== 'active') return fail('not-active', 'This game is already over.');

  const owner = activity.participants[activity.currentTurn];
  if (by !== owner) {
    return fail('not-your-turn', `It is ${owner === 'user' ? 'your' : 'Kepler\'s'} move (${activity.currentTurn}).`);
  }

  const chess = new Chess(activity.payload.fen);
  const mover = chess.turn();
  let played;
  try {
    played = chess.move(normalizeMove(move));
  } catch {
    return fail('illegal-move', `${String(move)} is not a legal move in this position.`);
  }

  let status = 'active';
  let result = null;
  let reason = null;
  if (chess.isGameOver()) {
    status = 'finished';
    if (chess.isCheckmate()) { result = mover === 'w' ? '1-0' : '0-1'; reason = 'checkmate'; }
    else {
      result = '1/2-1/2';
      reason = chess.isStalemate() ? 'stalemate'
        : chess.isThreefoldRepetition() ? 'threefold repetition'
        : chess.isInsufficientMaterial() ? 'insufficient material'
        : 'fifty-move rule';
    }
  }

  const next = {
    ...activity,
    status,
    currentTurn: SIDE_OF_COLOR[chess.turn()],
    payload: {
      fen: chess.fen(),
      moves: [...activity.payload.moves, played.san],
      result,
      reason
    },
    revision: activity.revision + 1,
    updatedAt: now
  };
  return { ok: true, activity: next, san: played.san };
}

/* Legal moves in SAN for the side to move. Empty when the game is over. Give these to the model as the only choices. */
export function legalMoves(activity) {
  if (validateChessActivity(activity).length || activity.status !== 'active') return [];
  return new Chess(activity.payload.fen).moves();
}

/* A short, factual block for the system prompt. It states the position and whose move it is, and nothing else. */
export function describeForPrompt(activity) {
  if (validateChessActivity(activity).length) return '';
  const owner = activity.participants[activity.currentTurn];
  const who = owner === 'user' ? 'the user' : 'Kepler';
  const lines = [
    'A chess game is in progress, and the application tracks it. Trust this state over anything earlier in the chat.',
    `Position (FEN): ${activity.payload.fen}`,
    `The user plays ${activity.participants.white === 'user' ? 'White' : 'Black'}. It is ${who}'s move (${activity.currentTurn}).`,
    `Moves so far: ${activity.payload.moves.join(' ') || (activity.unverifiedHistory ? 'unknown (the earlier moves could not be checked)' : 'none')}`
  ];
  if (activity.status === 'active') {
    lines.push(`If it is Kepler's move, choose only from these legal moves: ${legalMoves(activity).join(', ')}.`);
  }
  return lines.join('\n');
}

/*
 * Migration from the older chat field, which the model wrote as free text, e.g. "[volt-state: ...]".
 * The old text is not trusted. A FEN is recovered only if it parses as a legal position. The side to move
 * then comes from the FEN, and the activity is flagged so the UI can confirm who plays which colour.
 */
const FEN_RE = /([pnbrqkPNBRQK1-8]{1,8}(?:\/[pnbrqkPNBRQK1-8]{1,8}){7} [wb] (?:-|[KQkq]{1,4}) (?:-|[a-h][36]) \d+ \d+)/;

export function migrateLegacyGameState(text, { activityId, now = Date.now() } = {}) {
  const s = String(text || '').trim();
  if (!s || /^(none|ended|over)\b/i.test(s)) return { ok: false, reason: 'no game' };
  const match = s.match(FEN_RE);
  if (!match) return { ok: false, reason: 'no position could be recovered from the saved text' };
  let chess;
  try { chess = new Chess(match[1]); } catch { return { ok: false, reason: 'the recovered position is not legal' }; }
  const activity = {
    activityId: String(activityId || 'legacy-' + now),
    type: 'chess',
    status: 'active',
    participants: { white: 'user', black: 'kepler' },
    currentTurn: SIDE_OF_COLOR[chess.turn()],
    payload: { fen: chess.fen(), moves: [], result: null, reason: null },
    revision: 0,
    updatedAt: now,
    migrated: true
  };
  return { ok: true, activity, needsColourConfirmation: true };
}

function normalizeMove(move) {
  if (typeof move === 'string') return move.trim();
  if (move && typeof move === 'object' && typeof move.from === 'string' && typeof move.to === 'string') {
    return { from: move.from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) };
  }
  return String(move ?? '');
}

/* The first four FEN fields describe the position. The clocks change every move, so they are left out. */
const positionKey = fen => String(fen).split(' ').slice(0, 4).join(' ');

/* Finds the one or two legal moves that lead from `fen` to the target position, or null if there are none. */
function pathBetween(fen, targetKey) {
  for (const m1 of new Chess(fen).moves()) {
    const c1 = new Chess(fen);
    c1.move(m1);
    if (positionKey(c1.fen()) === targetKey) return [m1];
    for (const m2 of c1.moves()) {
      const c2 = new Chess(c1.fen());
      c2.move(m2);
      if (positionKey(c2.fen()) === targetKey) return [m1, m2];
    }
  }
  return null;
}

/* Applies SAN moves in order through applyChessMove, so every ply is checked for turn ownership and legality. */
function replayPath(activity, sans, now) {
  let a = activity;
  for (const san of sans) {
    const r = applyChessMove(a, { move: san, by: a.participants[a.currentTurn], now });
    if (!r.ok) return { ok: false, reason: r.error };
    a = r.activity;
  }
  return { ok: true, activity: a };
}

/*
 * Accepts a position the model reports (a FEN) only if it follows from the last saved position by one or two
 * legal moves. Anything else is refused, so the page keeps the last valid game.
 *
 * With no saved game, the position is first checked against the standard start. If it is reachable, the moves
 * are recorded. If it is not, it is kept as the start of a new game and flagged with unverifiedHistory, so the
 * app never claims a move history it could not check.
 */
export function acceptPositionUpdate(prev, fenText, { activityId, now = Date.now() } = {}) {
  let target;
  try { target = new Chess(String(fenText || '').trim()); }
  catch { return { ok: false, reason: 'the reported position is not a legal chess position' }; }
  const targetKey = positionKey(target.fen());

  const active = prev && !validateChessActivity(prev).length && prev.status === 'active' ? prev : null;
  if (!active) {
    const base = newChessActivity({ activityId: activityId || 'game-' + now.toString(36), now });
    const path = targetKey === positionKey(base.payload.fen) ? [] : pathBetween(base.payload.fen, targetKey);
    if (path) {
      const r = replayPath(base, path, now);
      if (r.ok) return { ok: true, created: true, activity: r.activity };
    }
    return {
      ok: true,
      created: true,
      unverifiedHistory: true,
      activity: {
        ...base,
        status: target.isGameOver() ? 'finished' : 'active',
        currentTurn: SIDE_OF_COLOR[target.turn()],
        payload: { fen: target.fen(), moves: [], result: null, reason: null },
        unverifiedHistory: true
      }
    };
  }

  if (positionKey(active.payload.fen) === targetKey) return { ok: true, unchanged: true, activity: active };
  const path = pathBetween(active.payload.fen, targetKey);
  if (!path) return { ok: false, reason: 'that position does not follow from the last saved position within two moves' };
  return replayPath(active, path, now);
}
