// Server-side image generation providers. Each adapter builds one request and reads one response.
// Keys come from environment variables and never reach the browser. A provider is used only when all of its
// variables are set. `generateWithProviders` tries the configured ones in order and reports every failure.

const b64 = buf => Buffer.from(buf).toString('base64');

async function readBase64Json(r, pick) {
  const j = await r.json();
  const data = pick(j);
  if (!data) throw new Error('no image came back');
  return { mimeType: 'image/png', data };
}

async function readBinary(r) {
  const type = r.headers.get('content-type') || '';
  if (!type.startsWith('image/')) throw new Error('the server did not return an image');
  return { mimeType: type, data: b64(await r.arrayBuffer()) };
}

export const IMAGE_PROVIDERS = [
  {
    /* Your own image server (for example tools/qwen-image-server.py on a GPU you control). Tried first when set.
       Contract: POST { prompt, width, height } -> image bytes, or JSON { mimeType, data } with base64 data. */
    id: 'selfhosted',
    label: 'Your image server',
    keys: ['IMAGE_SERVER_URL'],
    request: (prompt, env) => ({
      url: env.IMAGE_SERVER_URL,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(env.IMAGE_SERVER_TOKEN ? { Authorization: `Bearer ${env.IMAGE_SERVER_TOKEN}` } : {})
        },
        body: JSON.stringify({ prompt, width: 1024, height: 1024 })
      }
    }),
    read: async r => {
      const type = r.headers.get('content-type') || '';
      if (type.startsWith('image/')) return { mimeType: type, data: b64(await r.arrayBuffer()) };
      const j = await r.json();
      if (!j?.data) throw new Error('no image came back');
      return { mimeType: j.mimeType || 'image/png', data: j.data };
    }
  },
  {
    id: 'huggingface',
    label: 'Hugging Face (FLUX.1 schnell)',
    keys: ['HF_TOKEN'],
    request: (prompt, env) => ({
      url: 'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell',
      init: {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.HF_TOKEN}`, 'Content-Type': 'application/json', Accept: 'image/png' },
        body: JSON.stringify({ inputs: prompt })
      }
    }),
    read: readBinary
  },
  {
    id: 'together',
    label: 'Together AI (FLUX.1 schnell)',
    keys: ['TOGETHER_API_KEY'],
    request: (prompt, env) => ({
      url: 'https://api.together.xyz/v1/images/generations',
      init: {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.TOGETHER_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: env.TOGETHER_IMAGE_MODEL || 'black-forest-labs/FLUX.1-schnell-Free',
          prompt, width: 1024, height: 1024, steps: 4, n: 1, response_format: 'b64_json'
        })
      }
    }),
    read: r => readBase64Json(r, j => j?.data?.[0]?.b64_json)
  },
  {
    id: 'openai',
    label: 'OpenAI (gpt-image-1)',
    keys: ['OPENAI_API_KEY'],
    request: (prompt, env) => ({
      url: 'https://api.openai.com/v1/images/generations',
      init: {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-image-1', prompt, size: '1024x1024', n: 1 })
      }
    }),
    read: r => readBase64Json(r, j => j?.data?.[0]?.b64_json)
  },
  {
    id: 'gemini',
    label: 'Google Gemini (image model)',
    keys: ['GEMINI_API_KEY'],
    request: (prompt, env) => ({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image'}:generateContent`,
      init: {
        method: 'POST',
        headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } })
      }
    }),
    read: async r => {
      const j = await r.json();
      const part = (j?.candidates?.[0]?.content?.parts || []).find(p => p?.inlineData?.data);
      if (!part) throw new Error('no image came back');
      return { mimeType: part.inlineData.mimeType || 'image/png', data: part.inlineData.data };
    }
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare Workers AI (FLUX.1 schnell)',
    keys: ['CF_ACCOUNT_ID', 'CF_IMAGE_TOKEN'],
    request: (prompt, env) => ({
      url: `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
      init: {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.CF_IMAGE_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, steps: 4 })
      }
    }),
    read: r => readBase64Json(r, j => j?.result?.image)
  }
];

export const isConfigured = (p, env) => p.keys.every(k => !!env[k]);
export const configuredProviders = env => IMAGE_PROVIDERS.filter(p => isConfigured(p, env)).map(p => ({ id: p.id, label: p.label }));

/*
 * Tries each configured provider in order. Returns
 *   { ok: true, provider, label, mimeType, data }            on success
 *   { ok: false, none: true }                                 when no provider is configured
 *   { ok: false, attempts: [...] }                            when every configured provider failed
 */
export async function generateWithProviders(prompt, env, { fetchImpl = fetch, timeoutMs = 55000 } = {}) {
  const usable = IMAGE_PROVIDERS.filter(p => isConfigured(p, env));
  if (!usable.length) return { ok: false, none: true, attempts: [] };
  const attempts = [];
  for (const p of usable) {
    try {
      const { url, init } = p.request(prompt, env);
      const r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) {
        const detail = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
        attempts.push(`${p.label}: status ${r.status}${detail ? ' ' + detail : ''}`);
        continue;
      }
      const img = await p.read(r);
      if (!img?.data) throw new Error('no image came back');
      return { ok: true, provider: p.id, label: p.label, mimeType: img.mimeType, data: img.data };
    } catch (err) {
      attempts.push(`${p.label}: ${err?.message || 'failed'}`);
    }
  }
  return { ok: false, attempts };
}
