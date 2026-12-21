/* Fallback relay for the keyless providers: LLMFaucet, AI Horde, GrexLabs and OVHcloud.
   None of them needs a key from you. The page calls them directly from the visitor's browser first, so every
   visitor gets their own per-IP allowance. This route is used only when the browser cannot reach one directly
   (for example a CORS block). Requests that come through it share this server's IP allowance.
   POST /api/llmhub?provider=<id>   chat completions (streamed through)
   GET  /api/llmhub?action=models   model lists for the picker */
const PROVIDERS = {
  llmfaucet: { label: 'LLMFaucet', base: 'https://api.llmfaucet.dev/v1', auth: 'free' },
  aihorde:   { label: 'AI Horde',  base: 'https://oai.aihorde.net/v1', auth: '0000000000' },
  grexlabs:  { label: 'GrexLabs',  base: 'https://api.grexlabs.in/v1', auth: '', allow: id => /:free$/i.test(id) },
  ovhcloud:  { label: 'OVHcloud',  base: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1', auth: '' }
};
const OVH_CATALOG = 'https://catalog.endpoints.ai.ovh.net/rest/v1/models_v2';

async function listModels(id, p) {
  try {
    if (id === 'llmfaucet') return []; // its list is fixed in the page (auto, auto:fast, auto:smart, auto:coding)
    if (id === 'ovhcloud') {
      const r = await fetch(OVH_CATALOG);
      if (!r.ok) return [];
      return (await r.json()).filter(m => m && m.id).map(m => ({ id: m.id, category: String(m.category || '') }));
    }
    const r = await fetch(p.base + '/models');
    if (!r.ok) return [];
    const j = await r.json();
    return (j.data || []).filter(m => m && m.id).map(m => ({ id: m.id }));
  } catch { return []; }
}

module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.searchParams.get('action') === 'models') {
    const out = [];
    for (const [id, p] of Object.entries(PROVIDERS)) out.push({ id, label: p.label, models: await listModels(id, p) });
    res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=3600');
    res.status(200).json({ providers: out });
    return;
  }

  if (req.method !== 'POST') { res.status(405).json({ error: { message: 'Use POST.' } }); return; }
  const p = PROVIDERS[url.searchParams.get('provider')];
  if (!p) { res.status(400).json({ error: { message: 'Unknown provider.' } }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body.model !== 'string' || !Array.isArray(body.messages)) {
    res.status(400).json({ error: { message: 'A model and messages are required.' } });
    return;
  }
  if (p.allow && !p.allow(body.model)) { res.status(403).json({ error: { message: 'Only free models are available here.' } }); return; }

  const payload = { model: body.model, messages: body.messages, stream: body.stream !== false };
  if (typeof body.temperature === 'number') payload.temperature = body.temperature;
  if (typeof body.max_tokens === 'number') payload.max_tokens = Math.min(body.max_tokens, 8192);

  const headers = { 'Content-Type': 'application/json' };
  if (p.auth) headers.Authorization = 'Bearer ' + p.auth;
  const ctrl = new AbortController();
  req.on('close', () => ctrl.abort());
  try {
    const upstream = await fetch(p.base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal });
    if (!upstream.ok || !upstream.body) {
      const text = await upstream.text().catch(() => '');
      res.status(upstream.status || 502).setHeader('Content-Type', 'application/json');
      res.end(text || JSON.stringify({ error: { message: p.label + ' did not answer.' } }));
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch {
    if (!res.headersSent) res.status(502).json({ error: { message: p.label + ' could not be reached.' } });
    else res.end();
  }
};
module.exports.config = { maxDuration: 60 };
