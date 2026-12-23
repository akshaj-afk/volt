/* api/llmhub.js
   One relay for every provider Kepler reaches through the server:
     llmfaucet, aihorde, grexlabs, ovhcloud   no key needed
     kilo                                     optional KILO_API_KEY, kept on the server

   The browser calls the keyless providers directly first, so every visitor gets their own allowance.
   This route is the fallback for them, and the only route for Kilo.

   POST /api/llmhub?provider=<id>                  chat completions, streamed through
   GET  /api/llmhub?provider=kilo&path=models      Kilo model list
   GET  /api/llmhub?action=models                  model lists for the picker, all providers

   Optional environment variables: KILO_API_KEY, KILO_GATEWAY_URL */

const KILO_BASE = (process.env.KILO_GATEWAY_URL || 'https://ai-gateway.kilo.ai/api/v1').replace(/\/+$/, '');
const OVH_CATALOG = 'https://catalog.endpoints.ai.ovh.net/rest/v1/models_v2';

const PROVIDERS = {
  llmfaucet: { label: 'LLMFaucet', base: 'https://api.llmfaucet.dev/v1', auth: 'free' },
  aihorde:   { label: 'AI Horde',  base: 'https://oai.aihorde.net/v1', auth: '0000000000' },
  grexlabs:  { label: 'GrexLabs',  base: 'https://api.grexlabs.in/v1', auth: '', allow: id => /:free$/i.test(id) },
  ovhcloud:  { label: 'OVHcloud',  base: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1', auth: '' },
  // Kilo: only its two routes are forwarded, and the request body is passed through unchanged,
  // so reasoning options and other settings from the page reach the model.
  kilo: {
    label: 'Kilo', base: KILO_BASE, auth: () => process.env.KILO_API_KEY || '',
    passthrough: true, routes: { 'models': 'GET', 'chat/completions': 'POST' }
  }
};

const keyFor = p => (typeof p.auth === 'function' ? p.auth() : p.auth);

async function listModels(id, p) {
  try {
    if (id === 'llmfaucet') return []; // its list is fixed in the page (auto, auto:fast, auto:smart, auto:coding)
    if (id === 'ovhcloud') {
      const r = await fetch(OVH_CATALOG);
      if (!r.ok) return [];
      return (await r.json()).filter(m => m && m.id).map(m => ({ id: m.id, category: String(m.category || '') }));
    }
    const headers = p.passthrough && keyFor(p) ? { Authorization: 'Bearer ' + keyFor(p) } : {};
    const r = await fetch(p.base + '/models', { headers });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.data || []).filter(m => m && m.id).map(m => ({ id: m.id }));
  } catch { return []; }
}

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (url.searchParams.get('action') === 'models') {
    const out = [];
    for (const [id, p] of Object.entries(PROVIDERS)) out.push({ id, label: p.label, models: await listModels(id, p) });
    res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=3600');
    res.status(200).json({ providers: out });
    return;
  }

  const p = PROVIDERS[url.searchParams.get('provider')];
  if (!p) { res.status(400).json({ error: { message: 'Unknown provider.' } }); return; }

  const path = (url.searchParams.get('path') || '').replace(/^\/+/, '');
  const route = p.routes ? (path || 'chat/completions') : 'chat/completions';
  if (p.routes) {
    const allowed = p.routes[route];
    if (!allowed) { res.status(404).json({ error: { message: `Unknown route "${route}" for ${p.label}.` } }); return; }
    if (req.method !== allowed) { res.status(405).json({ error: { message: `Use ${allowed} for ${route}.` } }); return; }
  } else if (req.method !== 'POST') {
    res.status(405).json({ error: { message: 'Use POST.' } }); return;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (keyFor(p)) headers.Authorization = 'Bearer ' + keyFor(p);
  const ctrl = new AbortController();
  req.on('close', () => ctrl.abort());

  /* Kilo model list: a plain pass-through of the upstream JSON. */
  if (route === 'models') {
    try {
      const upstream = await fetch(p.base + '/models', { headers, signal: ctrl.signal });
      const text = await upstream.text();
      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
      res.end(text || JSON.stringify({ error: { message: p.label + ' did not answer.' } }));
    } catch {
      res.status(502).json({ error: { message: p.label + ' could not be reached.' } });
    }
    return;
  }

  /* Chat completions. */
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body.model !== 'string' || !Array.isArray(body.messages)) {
    res.status(400).json({ error: { message: 'A model and messages are required.' } });
    return;
  }
  if (p.allow && !p.allow(body.model)) { res.status(403).json({ error: { message: 'Only free models are available here.' } }); return; }

  let payload;
  if (p.passthrough) {
    payload = body;
    headers.Accept = 'text/event-stream';
  } else {
    payload = { model: body.model, messages: body.messages, stream: body.stream !== false };
    if (typeof body.temperature === 'number') payload.temperature = body.temperature;
    if (typeof body.max_tokens === 'number') payload.max_tokens = Math.min(body.max_tokens, 8192);
  }

  try {
    const upstream = await fetch(p.base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal });
    if (!upstream.ok || !upstream.body) {
      /* Upstream errors pass through unchanged, so the real cause shows in Kepler. */
      const text = await upstream.text().catch(() => '');
      res.status(upstream.status || 502);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
      res.end(text || JSON.stringify({ error: { message: p.label + ' did not answer.' } }));
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    const reader = upstream.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
    } finally {
      res.end();
    }
  } catch {
    if (!res.headersSent) res.status(502).json({ error: { message: p.label + ' could not be reached.' } });
    else res.end();
  }
}
export const config = { maxDuration: 60 };
