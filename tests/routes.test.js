// Structural checks for the deployment: function count, module shape, and that every endpoint the page calls
// still exists after the consolidation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FUNCTION_LIMIT = 12;
const FUNCTION_EXT = /\.(m?js|cjs|ts|tsx|jsx)$/;

function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// Files Vercel would deploy as functions: api/ files, minus anything listed in .vercelignore.
const ignoredPaths = new Set(readFileSync(join(ROOT, '.vercelignore'), 'utf8')
  .split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')));
const apiFiles = walk(join(ROOT, 'api'))
  .filter(f => FUNCTION_EXT.test(f))
  .filter(f => !ignoredPaths.has(relative(ROOT, f).replace(/\\/g, '/')));
const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));

test(`the project has at most ${FUNCTION_LIMIT} serverless functions`, () => {
  const names = apiFiles.map(f => relative(ROOT, f));
  assert.ok(apiFiles.length <= FUNCTION_LIMIT, `found ${apiFiles.length}: ${names.join(', ')}`);
});

test('every serverless function loads and exports a handler', async () => {
  for (const f of apiFiles) {
    const mod = await import(pathToFileURL(f).href);
    assert.equal(typeof mod.default, 'function', `${relative(ROOT, f)} has no default export`);
  }
});

test('every endpoint the page calls is still served', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const called = new Set([...html.matchAll(/['"`(]\/api\/([a-zA-Z0-9_\/-]+)/g)].map(m => m[1].replace(/\/$/, '')));
  const rewrites = (vercel.rewrites || []).map(r => r.source);
  const missing = [...called].filter(path => {
    const file = apiFiles.some(f => relative(join(ROOT, 'api'), f).replace(/\.[a-z]+$/, '').replace(/\\/g, '/') === path);
    const rewritten = rewrites.includes('/api/' + path);
    return !file && !rewritten;
  });
  assert.deepEqual(missing, []);
});

test('every auth rewrite points at a real action in api/auth.js', () => {
  const src = readFileSync(join(ROOT, 'api', 'auth.js'), 'utf8');
  for (const r of vercel.rewrites || []) {
    const action = new URL(r.destination, 'http://x').searchParams.get('action');
    if (!action) continue;
    assert.ok(src.includes(`case '${action}':`), `no case for action "${action}" (from ${r.source})`);
  }
});

test('no retired sign-in function is left where Vercel would deploy it', () => {
  const retired = ['verify', 'send-code', 'signout', 'data', 'github', 'github/callback']
    .map(p => `api/auth/${p}.js`);
  const ignored = readFileSync(join(ROOT, '.vercelignore'), 'utf8');
  for (const file of retired) {
    assert.ok(ignored.split('\n').includes(file), `${file} is not listed in .vercelignore`);
  }
  for (const file of retired) assert.ok(!apiFiles.some(f => relative(ROOT, f).replace(/\\/g, '/') === file));
});
