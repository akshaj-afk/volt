// Runs the page's own chess and memory functions (copied out of index.html unchanged) against the built harness.
// This does not start the page, but it does exercise the code the page now runs for a reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(ROOT + 'index.html', 'utf8');

/* Pulls one top-level function out of index.html by its header and the closing "}" on its own line. */
function fnSource(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found in index.html`);
  const end = html.indexOf('\n}\n', start);
  return html.slice(start, end + 3);
}

function load(names, extras = {}) {
  const sandbox = {
    console, toast: () => {}, esc: s => String(s),
    prefs: { memoryRecords: null, memory: [] },
    chats: {}, currentChat: null,
    current: () => sandbox.currentChat,
    lastUserText: c => c?.lastUser || '',
    ...extras
  };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(ROOT + 'harness.browser.js', 'utf8'), sandbox);
  vm.runInContext(names.map(fnSource).join('\n'), sandbox);
  return sandbox;
}

const fenAfter = (...sans) => { const c = new Chess(); sans.forEach(s => c.move(s)); return c.fen(); };

test('a chess reply that carries a legal position is kept as the saved game', () => {
  const ctx = load(['harvestGameState', 'savedChessGame', 'gameContextFor'], {
    currentChat: { id: 'c1', messages: [] }
  });
  const msg = { content: `Your move was e4, I reply e5.\n[volt-state: ${fenAfter('e4', 'e5')}]` };
  ctx.harvestGameState(msg);
  assert.equal(msg.content, 'Your move was e4, I reply e5.');
  assert.equal(ctx.currentChat.gameActivity.payload.moves.length, 2);
  assert.match(ctx.gameContextFor(ctx.currentChat), /It is the user's move|It is the user's move \(white\)/);
});

test('an impossible position from the model is refused and the last saved game is kept', () => {
  const ctx = load(['harvestGameState', 'savedChessGame', 'gameContextFor'], { currentChat: { id: 'c2' } });
  ctx.harvestGameState({ content: `[volt-state: ${fenAfter('e4')}]` });
  const before = JSON.stringify(ctx.currentChat.gameActivity);
  let toasted = '';
  ctx.toast = m => { toasted = m; };
  ctx.harvestGameState({ content: `[volt-state: ${fenAfter('d4', 'd5', 'c4', 'c6')}]` });
  assert.equal(JSON.stringify(ctx.currentChat.gameActivity), before);
  assert.match(toasted, /not applied/);
});

test('an older text-only game record is migrated when a FEN can be recovered from it', () => {
  const fen = fenAfter('e4');
  const ctx = load(['harvestGameState', 'savedChessGame', 'gameContextFor'], {
    currentChat: { id: 'old', gameState: `Board ${fen}, Black to move.` }
  });
  const prev = ctx.savedChessGame(ctx.currentChat);
  assert.equal(prev.payload.fen, fen);
});

test('non-chess games keep the text record exactly as before', () => {
  const ctx = load(['harvestGameState', 'savedChessGame', 'gameContextFor'], { currentChat: { id: 'ttt' } });
  ctx.harvestGameState({ content: 'Your turn. [volt-state: X at top-left, O at centre, your move]' });
  assert.equal(ctx.currentChat.gameState, 'X at top-left, O at centre, your move');
  assert.match(ctx.gameContextFor(ctx.currentChat), /Trust it over anything else/);
});

test('the end-of-game marker clears the game', () => {
  const ctx = load(['harvestGameState', 'savedChessGame', 'gameContextFor'], { currentChat: { id: 'x' } });
  ctx.harvestGameState({ content: `[volt-state: ${fenAfter('e4')}]` });
  ctx.harvestGameState({ content: '[volt-state: none]' });
  assert.equal(ctx.currentChat.gameActivity, null);
  assert.equal(ctx.gameContextFor(ctx.currentChat), '');
});

test('a remembered fact is stored as a record, and a changed value replaces the old one', () => {
  const ctx = load(['harvestMemory', 'saveMemoryState'], {
    prefs: { memoryRecords: null, memory: [] }
  });
  ctx.prefs.memoryRecords = ctx.KeplerHarness.memory.emptyMemory();
  ctx.harvestMemory({ content: 'Sure. [volt-remember: My favourite colour is blue]' });
  ctx.harvestMemory({ content: 'Noted. [volt-remember: My favourite colour is green]' });
  assert.equal(JSON.stringify(ctx.prefs.memory), JSON.stringify(['My favourite colour is green']));
  assert.ok(ctx.prefs.memoryRecords.records.some(r => r.status === 'superseded'));
});

test('a credential the model tries to remember is never stored', () => {
  const ctx = load(['harvestMemory', 'saveMemoryState'], { prefs: { memoryRecords: null, memory: [] } });
  ctx.prefs.memoryRecords = ctx.KeplerHarness.memory.emptyMemory();
  ctx.harvestMemory({ content: 'OK [volt-remember: my password is hunter2hunter]' });
  assert.equal(JSON.stringify(ctx.prefs.memory), '[]');
});

test('the page still contains the wiring the tests depend on', () => {
  assert.match(html, /<script src="\/harness\.browser\.js"><\/script>/);
  assert.ok(html.indexOf('/harness.browser.js') < html.indexOf('let prefs = JSON.parse'));
});
