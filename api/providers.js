/* One serverless route for every model provider. API keys stay on the server and never reach the browser.

   GET  /api/providers?action=health   -> key pool status for each provider that has keys (masked)
   GET  /api/providers?action=models   -> gateway providers that have keys, with their model lists
   POST /api/providers?provider=<id>   -> forwards an OpenAI-style chat request and streams the reply back

   Each provider takes several keys. A request that fails because of one key moves on to another key of the
   same provider. A failure caused by the model itself (400 or 404) does not spend the other keys.
   Key health is kept in memory, so it resets when the serverless instance restarts. */

const MAX_ATTEMPTS = 3;            // keys tried per request
const ATTEMPT_TIMEOUT_MS = 30000;  // time allowed for the provider to start answering

const PROVIDERS = {
  openrouter: {
    label: 'OpenRouter',
    keysEnv: ['OPENROUTER_KEYS', 'OPENROUTER_API_KEY'],
    url: () => 'https://openrouter.ai/api/v1/chat/completions',
    /* Free models only, so the keys cannot be used to run paid models. OPENROUTER_MODELS adds more free ids. */
    allows: id => id === 'openrouter/free' || /:free$/i.test(id) || listFrom(process.env.OPENROUTER_MODELS).includes(id),
    headers: () => (process.env.APP_URL ? { 'HTTP-Referer': process.env.APP_URL, 'X-Title': 'Kepler' } : {})
  },
  groq: {
    label: 'Groq',
    keysEnv: ['GROQ_KEYS', 'GROQ_API_KEY'],
    url: () => 'https://api.groq.com/openai/v1/chat/completions',
    modelsEnv: 'GROQ_MODELS',
    defaultModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']
  },
  requesty: {
    label: 'Requesty',
    keysEnv: ['REQUESTY_KEYS', 'REQUESTY_API_KEY'],
    url: () => 'https://router.requesty.ai/v1/chat/completions',
    modelsEnv: 'REQUESTY_MODELS'
  },
  tokenmix: {
    label: 'TokenMix',
    keysEnv: ['TOKENMIX_KEYS', 'TOKENMIX_API_KEY'],
    url: () => 'https://api.tokenmix.ai/v1/chat/completions',
    modelsEnv: 'TOKENMIX_MODELS'
  },
  horde: {
    label: 'AI Horde',
    keysEnv: ['HORDE_KEYS', 'HORDE_API_KEY'],
    defaultKeys: ['0000000000'],  // AI Horde's anonymous key: works without signing up, with lower priority
    url: () => 'https://aihorde.net/api/v2/generate/text/async',
    /* Crowd-sourced volunteers, so models come from the live list, not from env. */
    dynamicModels: true
  },
  cloudflare: {
    label: 'Cloudflare AI Gateway',
    keysEnv: ['CF_UPSTREAM_KEYS', 'CF_UPSTREAM_API_KEY'],
    needs: ['CF_ACCOUNT_ID'],
    url: () => `https://gateway.ai.cloudflare.com/v1/${process.env.CF_ACCOUNT_ID}/${process.env.CF_GATEWAY_ID || 'default'}/compat/chat/completions`,
    headers: () => (process.env.CF_AIG_TOKEN ? { 'cf-aig-authorization': `Bearer ${process.env.CF_AIG_TOKEN}` } : {}),
    modelsEnv: 'CLOUDFLARE_MODELS'
  }
};

function listFrom(v) {
  return String(v || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean);
}

/* A short, stable id for a key, so health survives a change in the order of the list. Never sent anywhere. */
function fingerprint(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}
function keysFor(pid, p) {
  const raw = p.keysEnv.flatMap(name => listFrom(process.env[name]));
  if (!raw.length && p.defaultKeys) raw.push(...p.defaultKeys);
  const seen = new Set();
  return raw.filter(k => !seen.has(k) && seen.add(k)).map((key, i) => ({
    key, id: pid + ':' + fingerprint(key), name: `Key ${i + 1}`, tail: key.slice(-4)
  }));
}
function isReady(p) {
  return keysFor(p.pid, p).length > 0 && (p.needs || []).every(n => !!process.env[n]);
}
function modelsFor(p) {
  if (!p.modelsEnv) return [];
  const fromEnv = listFrom(process.env[p.modelsEnv]);
  return fromEnv.length ? fromEnv : (p.defaultModels || []);
}
function allowsModel(p, id) {
  if (p.allows) return p.allows(id);
  if (p.dynamicModels) return /^[\w.\-:/ ]{1,120}$/.test(String(id || ''));
  return modelsFor(p).includes(id);
}

/* AI Horde's live text model list, cached for ten minutes. Only models with a volunteer worker are kept. */
let hordeCache = { at: 0, models: [] };
async function hordeModels() {
  if (Date.now() - hordeCache.at < 10 * 60 * 1000 && hordeCache.models.length) return hordeCache.models;
  try {
    const r = await fetch('https://aihorde.net/api/v2/status/models?type=text', { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return hordeCache.models;
    const list = await r.json();
    const models = (Array.isArray(list) ? list : [])
      .filter(m => m && m.name && Number(m.count) > 0)
      .sort((a, b) => Number(b.count) - Number(a.count))
      .slice(0, Number(process.env.HORDE_MODEL_LIMIT) || 12)
      .map(m => m.name);
    hordeCache = { at: Date.now(), models };
    return models;
  } catch {
    return hordeCache.models;
  }
}
function providerById(pid) {
  const p = PROVIDERS[pid];
  return p ? { ...p, pid } : null;
}

/* ---------- Key health ---------- */

const keyHealth = new Map();     // key id -> { until, reason }
const nextKey = new Map();       // provider id -> rotation counter

function isUsable(id) {
  const h = keyHealth.get(id);
  return !h || Date.now() >= h.until;
}
function markKeySuccess(id) { keyHealth.delete(id); }
function markKeyFailure(id, status, retryAfterMs) {
  const prev = keyHealth.get(id);
  const strikes = (prev?.strikes || 0) + 1;
  if (status === 401 || status === 403) {
    keyHealth.set(id, { strikes, until: Date.now() + 60 * 60 * 1000, reason: 'key refused' });
  } else if (status === 402) {
    keyHealth.set(id, { strikes, until: Date.now() + 6 * 60 * 60 * 1000, reason: 'out of credits' });
  } else if (status === 429) {
    const wait = retryAfterMs ?? Math.min(60 * 1000 * 2 ** (strikes - 1), 10 * 60 * 1000);
    keyHealth.set(id, { strikes, until: Date.now() + wait, reason: 'rate limited' });
  }
  /* Other errors (5xx, timeouts) say nothing about the key, so it is not paused. */
}
function retryAfterMsFrom(headers) {
  const h = headers?.get?.('retry-after');
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const when = Date.parse(h);
  return Number.isNaN(when) ? null : Math.max(0, when - Date.now());
}

/* ---------- Upstream call ---------- */

async function tryKey(p, k, payload) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ATTEMPT_TIMEOUT_MS);
  try {
    const up = await fetch(p.url(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k.key}`, ...(p.headers ? p.headers() : {}) },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    if (up.ok) return { ok: true, up };
    const text = await up.text();
    return { ok: false, status: up.status, text: text.slice(0, 2000), retryAfterMs: retryAfterMsFrom(up.headers) };
  } catch (err) {
    return { ok: false, status: 0, text: err?.name === 'AbortError' ? 'timed out' : 'could not be reached' };
  } finally {
    clearTimeout(timer);
  }
}

function upstreamMessage(text) {
  try {
    const j = JSON.parse(text);
    return typeof j.error === 'string' ? j.error : (j.error?.message || j.message || text);
  } catch { return text; }
}

async function routeChat(p, res, body) {
  if (!allowsModel(p, body.model)) {
    return res.status(400).json({ error: `Model ${body.model || '(none)'} is not available on ${p.label} on this server.` });
  }
  const keys = keysFor(p.pid, p);
  if (!keys.length) return res.status(404).json({ error: `${p.label} is not set up on the server.` });

  const start = (nextKey.get(p.pid) || 0) % keys.length;
  nextKey.set(p.pid, start + 1);
  const rotated = [...keys.slice(start), ...keys.slice(0, start)];
  const usable = rotated.filter(k => isUsable(k.id));
  const tryList = (usable.length ? usable : rotated).slice(0, MAX_ATTEMPTS);

  const payload = {
    model: body.model,
    messages: body.messages,
    stream: body.stream !== false,
    ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
    ...(p.pid === 'openrouter' && body.reasoning ? { reasoning: body.reasoning } : {})
  };

  let last = null;
  for (const k of tryList) {
    const r = await tryKey(p, k, payload);
    if (r.ok) {
      markKeySuccess(k.id);
      res.status(200);
      res.setHeader('Content-Type', r.up.headers.get('content-type') || 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      for await (const chunk of r.up.body) res.write(chunk);
      return res.end();
    }
    last = r;
    if (r.status === 400 || r.status === 404) break;  // the model is the problem, so other keys will not help
    markKeyFailure(k.id, r.status, r.retryAfterMs);
  }
  return res.status(last?.status || 502).json({ error: upstreamMessage(last?.text || `${p.label} could not be reached.`) });
}

/* AI Horde takes one prompt string and no chat messages, so the conversation is flattened into a transcript. */
function transcriptFor(messages) {
  const lines = [];
  for (const m of messages || []) {
    const text = typeof m.content === 'string'
      ? m.content
      : (Array.isArray(m.content) ? m.content.filter(x => x.type === 'text').map(x => x.text).join('\n') : '');
    if (!text) continue;
    const who = m.role === 'system' ? 'System' : m.role === 'assistant' ? 'Assistant' : 'User';
    lines.push(`${who}: ${text}`);
  }
  const joined = lines.join('\n\n');
  return (joined.length > 6000 ? joined.slice(-6000) : joined) + '\n\nAssistant:';
}

async function routeHorde(p, res, body) {
  const keys = keysFor(p.pid, p).filter(k => isUsable(k.id));
  const pool = keys.length ? keys : keysFor(p.pid, p);
  const maxWait = (Number(process.env.HORDE_MAX_WAIT_SECONDS) || 55) * 1000;
  const headers = k => ({ 'Content-Type': 'application/json', apikey: k.key, 'Client-Agent': 'Kepler:1.0:web' });
  const payload = {
    prompt: transcriptFor(body.messages),
    models: [body.model],
    n: 1,
    params: {
      max_length: 512,
      max_context_length: 4096,
      temperature: typeof body.temperature === 'number' ? body.temperature : 0.7,
      stop_sequence: ['\nUser:', '\nSystem:', '\n\nUser:']
    }
  };

  let submitted = null;
  let last = null;
  for (const k of pool.slice(0, MAX_ATTEMPTS)) {
    try {
      const r = await fetch(p.url(), { method: 'POST', headers: headers(k), body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
      if (r.ok) { submitted = { k, id: (await r.json()).id }; break; }
      last = { status: r.status, text: (await r.text()).slice(0, 2000) };
      if (r.status === 400 || r.status === 404) break;
      markKeyFailure(k.id, r.status, retryAfterMsFrom(r.headers));
    } catch {
      last = { status: 0, text: 'could not be reached' };
    }
  }
  if (!submitted) return res.status(last?.status || 502).json({ error: upstreamMessage(last?.text || 'AI Horde could not be reached.') });

  const started = Date.now();
  while (Date.now() - started < maxWait) {
    await new Promise(r => setTimeout(r, 2000));
    let st;
    try {
      const r = await fetch(`https://aihorde.net/api/v2/generate/text/status/${submitted.id}`, { headers: { apikey: submitted.k.key }, signal: AbortSignal.timeout(10000) });
      st = await r.json();
    } catch { continue; }
    if (st.faulted) return res.status(502).json({ error: 'The volunteer worker failed on this request. Try again, or pick another model.' });
    if (st.done) {
      const text = st.generations?.[0]?.text || '';
      markKeySuccess(submitted.k.id);
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: text.trim() } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
  }
  return res.status(504).json({ error: 'AI Horde took too long to answer. Try again, or pick another model.' });
}

function healthFor(p) {
  const keys = keysFor(p.pid, p);
  const rows = keys.map(k => {
    const h = keyHealth.get(k.id);
    const paused = h && Date.now() < h.until;
    const state = !paused ? 'ok' : h.reason === 'rate limited' ? 'cooling' : 'disabled';
    return { name: k.name, tail: k.tail, state, until: paused ? h.until : null, reason: paused ? h.reason : null };
  });
  return { label: p.label, total: keys.length, ready: rows.filter(r => r.state === 'ok').length, keys: rows };
}

/* ---------- Route ---------- */

export default async function handler(req, res) {
  const action = req.query?.action;
  const pid = req.query?.provider;

  if (req.method === 'GET' && action === 'health') {
    const providers = {};
    for (const id of Object.keys(PROVIDERS)) {
      const p = providerById(id);
      if (keysFor(id, p).length) providers[id] = healthFor(p);
    }
    return res.status(200).json({ providers });
  }

  if (req.method === 'GET' && action === 'models') {
    const providers = [];
    for (const id of Object.keys(PROVIDERS)) {
      if (id === 'openrouter') continue;
      const p = providerById(id);
      if (!isReady(p)) continue;
      const models = p.dynamicModels ? await hordeModels() : modelsFor(p);
      if (models.length) providers.push({ id, label: p.label, models });
    }
    return res.status(200).json({ providers });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST for chat requests.' });

  let body = req.body || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Request body is not JSON.' }); } }

  const p = providerById(pid);
  if (!p || !isReady(p)) return res.status(404).json({ error: 'This provider is not set up on the server.' });
  if (p.dynamicModels) return routeHorde(p, res, body);
  return routeChat(p, res, body);
}
