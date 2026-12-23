// Snow in the text boxes: the drawing and the on/off rules, read from index.html and run with a stub canvas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(ROOT + 'index.html', 'utf8');

function fnSource(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found in index.html`);
  return html.slice(start, html.indexOf('\n}\n', start) + 3);
}

function fakeCtx() {
  const c = { arcs: 0, fillStyle: '', globalAlpha: 1 };
  c.clearRect = () => {}; c.beginPath = () => {}; c.setTransform = () => {};
  c.arc = () => { c.arcs++; }; c.fill = () => {};
  return c;
}

function load(prefs = {}, motion = false) {
  const line = html.split('\n').find(l => l.startsWith('const snowOn ='));
  const sandbox = {
    prefs, Math, performance: { now: () => 0 },
    snowMotion: { matches: motion },
    document: { hidden: false, documentElement: { dataset: { theme: 'light' } } },
    window: { devicePixelRatio: 2 },
    requestAnimationFrame: () => 1
  };
  const src = [line, ...['newSnowFlake', 'placeSnow', 'drawSnow', 'snowFrame', 'startSnow'].map(fnSource)].join('\n');
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox;
}

test('snow is on by default, and off when Settings or reduced motion says so', () => {
  assert.equal(vm.runInContext('snowOn()', load({})), true);
  assert.equal(vm.runInContext('snowOn()', load({ snow: false })), false);
  assert.equal(vm.runInContext('snowOn()', load({}, true)), false);
});

test('the canvas is sized to its box at device pixel ratio', () => {
  const s = load();
  const cv = { style: {}, width: 0, height: 0 };
  const host = { clientWidth: 600, clientHeight: 80, clientLeft: 0, clientTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const state = { el: host, host, cv, ctx: fakeCtx(), w: 0, h: 0, flakes: [] };
  s.state = state;
  vm.runInContext('placeSnow(state)', s);
  assert.equal(cv.width, 1200);
  assert.equal(cv.height, 160);
  assert.ok(state.flakes.length >= 8 && state.flakes.length <= 40);
});

test('the task box canvas sits over the textarea inside its footer', () => {
  const s = load();
  const cv = { style: {}, width: 0, height: 0 };
  const el = { getBoundingClientRect: () => ({ left: 30, top: 50, width: 300, height: 42 }) };
  const host = { clientWidth: 500, clientHeight: 90, clientLeft: 1, clientTop: 1, getBoundingClientRect: () => ({ left: 0, top: 8 }) };
  s.state = { el, host, cv, ctx: fakeCtx(), w: 0, h: 0, flakes: [] };
  vm.runInContext('placeSnow(state)', s);
  assert.equal(cv.style.left, '29px');
  assert.equal(cv.style.top, '41px');
  assert.equal(cv.style.width, '300px');
  assert.equal(cv.style.height, '42px');
});

test('falling flakes stay in the box and wrap back to the top', () => {
  const s = load();
  const ctx = fakeCtx();
  s.state = { ctx, w: 200, h: 100, last: 0, flakes: [] };
  for (let i = 0; i < 12; i++) s.state.flakes.push(vm.runInContext('newSnowFlake(200, 100, true)', s));
  s.state.flakes[0].y = 99; s.state.flakes[0].v = 500;
  vm.runInContext('drawSnow(state, 100)', s);
  assert.equal(ctx.arcs, 12);
  assert.ok(s.state.flakes[0].y < 0, 'a flake that leaves the bottom restarts above the top');
  for (let i = 0; i < 200; i++) vm.runInContext(`drawSnow(state, ${100 + i * 33})`, s);
  assert.ok(s.state.flakes.every(f => f.x >= -4 && f.x <= 204));
});

test('the frame loop stops when switched off or scrolled out of view', () => {
  const s = load({ snow: false });
  const state = { visible: true, raf: 0, lastDraw: 0, cv: { hidden: false }, ctx: fakeCtx(), w: 0, h: 0, flakes: [] };
  s.state = state;
  vm.runInContext('snowFrame(state, 1000)', s);
  assert.equal(state.raf, 0, 'off in Settings');
  s.prefs.snow = true; state.visible = false;
  vm.runInContext('snowFrame(state, 2000)', s);
  assert.equal(state.raf, 0, 'scrolled out of view');
});
