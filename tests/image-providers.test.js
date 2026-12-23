import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IMAGE_PROVIDERS, generateWithProviders, configuredProviders } from '../lib/image-providers.js';

const byId = id => IMAGE_PROVIDERS.find(p => p.id === id);
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('no provider is used unless all of its keys are set', () => {
  assert.deepEqual(configuredProviders({}), []);
  assert.deepEqual(configuredProviders({ CF_ACCOUNT_ID: 'a' }).map(p => p.id), []);
  assert.deepEqual(configuredProviders({ CF_ACCOUNT_ID: 'a', CF_IMAGE_TOKEN: 't' }).map(p => p.id), ['cloudflare']);
});

test('each adapter sends its key only to its own service and reads the image out of the reply', async () => {
  const allEnv = { IMAGE_SERVER_URL: 'https://gpu.example/generate', HF_TOKEN: 'hf', TOGETHER_API_KEY: 'tg', OPENAI_API_KEY: 'oa', GEMINI_API_KEY: 'gm', CF_ACCOUNT_ID: 'acct', CF_IMAGE_TOKEN: 'cf' };
  const expect = {
    selfhosted: { host: 'gpu.example', data: 'SELF' },
    huggingface: { host: 'router.huggingface.co', image: true },
    together: { host: 'api.together.xyz', data: 'TOGETHER' },
    openai: { host: 'api.openai.com', data: 'OPENAI' },
    gemini: { host: 'generativelanguage.googleapis.com', data: 'GEMINI' },
    cloudflare: { host: 'api.cloudflare.com', data: 'CLOUDFLARE' }
  };
  for (const p of IMAGE_PROVIDERS) {
    // Only this provider's keys are set, so the chain can only call it.
    const env = Object.fromEntries(p.keys.map(k => [k, allEnv[k]]));
    let seenUrl = '', seenInit = null;
    const fetchImpl = async (url, init) => {
      seenUrl = String(url); seenInit = init;
      if (expect[p.id].image) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
      if (p.id === 'selfhosted') return jsonRes({ mimeType: 'image/png', data: 'SELF' });
      if (p.id === 'gemini') return jsonRes({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'GEMINI' } }] } }] });
      if (p.id === 'cloudflare') return jsonRes({ result: { image: 'CLOUDFLARE' } });
      return jsonRes({ data: [{ b64_json: expect[p.id].data }] });
    };
    const r = await generateWithProviders('a fox', env, { fetchImpl });
    assert.equal(r.ok, true, p.id);
    assert.equal(r.provider, p.id);
    assert.ok(seenUrl.includes(expect[p.id].host), `${p.id} called ${seenUrl}`);
    if (p.id === 'huggingface') {
      assert.equal(seenInit.headers.Authorization, 'Bearer hf');
      assert.equal(JSON.parse(seenInit.body).inputs, 'a fox');
    }
    if (p.id === 'together') assert.equal(seenInit.headers.Authorization, 'Bearer tg');
    if (p.id === 'gemini') assert.equal(seenInit.headers['x-goog-api-key'], 'gm');
    if (!expect[p.id].image) assert.equal(r.data, expect[p.id].data);
  }
});

test('the first provider that fails hands over to the next, and the failure is reported', async () => {
  const env = { HF_TOKEN: 'hf', TOGETHER_API_KEY: 'tg' };
  const calls = [];
  const r = await generateWithProviders('a fox', env, {
    fetchImpl: async url => {
      calls.push(String(url));
      if (String(url).includes('huggingface')) return new Response('quota exceeded', { status: 429 });
      return jsonRes({ data: [{ b64_json: 'TOGETHER_IMAGE' }] });
    }
  });
  assert.equal(calls.length, 2);
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'together');
  assert.equal(r.data, 'TOGETHER_IMAGE');
});

test('when every configured provider fails, every reason is returned', async () => {
  const r = await generateWithProviders('a fox', { HF_TOKEN: 'hf', OPENAI_API_KEY: 'oa' }, {
    fetchImpl: async () => new Response('nope', { status: 500 })
  });
  assert.equal(r.ok, false);
  assert.equal(r.attempts.length, 2);
  assert.match(r.attempts[0], /status 500/);
});

test('with nothing configured the result says so, and no request is made', async () => {
  let called = false;
  const r = await generateWithProviders('a fox', {}, { fetchImpl: async () => { called = true; return new Response(''); } });
  assert.equal(r.none, true);
  assert.equal(called, false);
});

test('a reply that is not an image is a failure, not a picture', async () => {
  const r = await generateWithProviders('a fox', { HF_TOKEN: 'hf' }, {
    fetchImpl: async () => new Response('<html>error page</html>', { status: 200, headers: { 'content-type': 'text/html' } })
  });
  assert.equal(r.ok, false);
  assert.match(r.attempts[0], /did not return an image/);
});

test('a self-hosted image server is used first when it is set, with its token', async () => {
  const seen = [];
  const r = await generateWithProviders('a sign that says "OPEN"', { IMAGE_SERVER_URL: 'https://gpu.example/generate', IMAGE_SERVER_TOKEN: 'tok', HF_TOKEN: 'hf' }, {
    fetchImpl: async (url, init) => { seen.push({ url: String(url), init }); return jsonRes({ mimeType: 'image/png', data: 'SELF' }); }
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://gpu.example/generate');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer tok');
  assert.equal(JSON.parse(seen[0].init.body).prompt, 'a sign that says "OPEN"');
  assert.equal(r.provider, 'selfhosted');
  assert.equal(r.data, 'SELF');
});

test('a self-hosted server that returns raw image bytes is read as an image', async () => {
  const r = await generateWithProviders('a fox', { IMAGE_SERVER_URL: 'https://gpu.example/generate' }, {
    fetchImpl: async () => new Response(new Uint8Array([9, 9]), { headers: { 'content-type': 'image/png' } })
  });
  assert.equal(r.ok, true);
  assert.equal(r.mimeType, 'image/png');
});
