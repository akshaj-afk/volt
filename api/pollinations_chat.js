// One server route for every Pollinations and Open API call in Kepler. Keys and tokens stay on the server.
// Server environment variables:
//   POLLINATIONS_API_KEY        main Pollinations key (tried first for chat and images, and used for video)
//   POLLINATIONS_VIDEO_KEY      second Pollinations key (tried after the main key for chat and images)
//   POLLINATIONS_VIDEO_MODEL    optional, default "wan-fast" (list at gen.pollinations.ai/video/models)
//   POLLINATIONS_VIDEO_SECONDS  optional default video length, default 5
//   OPENAPI_TOKEN               Bearer token from console.openapi.com
// Requests:
//   GET   /api/pollinations_chat                    list of Pollinations chat models
//   POST  /api/pollinations_chat?op=chat            body { model, messages, stream } (streamed back)
//   POST  /api/pollinations_chat?op=image           body { prompt } -> { mimeType, data } (base64)
//   POST  /api/pollinations_chat?op=openapi-image   body { prompt } -> { mimeType, data } (base64)
//   POST  /api/pollinations_chat?op=video           body { prompt, seconds } -> MP4 file
//   POST  /api/pollinations_chat?op=openapi-chat    body { model, message, session? } -> streamed reply (Open API)
//   POST  /api/pollinations_chat?op=image-any       body { prompt } -> { mimeType, data, provider, label } (HF, Together, OpenAI, Gemini, Cloudflare)
// Video takes minutes to render, so raise the function timeout on your host.

import { Readable } from 'node:stream';
import { generateWithProviders } from '../lib/image-providers.js';

// Image generation can take a minute, so the function is allowed the Hobby plan maximum.
export const config = { maxDuration: 60 };

let modelCache = null;

function pollinationsKeys() {
  return [
    { name: 'main key', key: process.env.POLLINATIONS_API_KEY },
    { name: 'video key', key: process.env.POLLINATIONS_VIDEO_KEY }
  ].filter(k => k.key);
}

/* A model is paid if its pricing says it costs money, or its tier needs Pollen credits. */
function isPaidModel(m) {
  if (m.paid === true || m.isPaid === true) return true;
  const tier = String(m.tier || m.access || '').toLowerCase();
  if (/flower|pollen|paid|credit/.test(tier)) return true;
  const price = m.price ?? m.cost;
  if (typeof price === 'number' && price > 0) return true;
  const p = m.pricing || {};
  if (['prompt', 'completion', 'input', 'output', 'per_token', 'perToken'].some(k => Number(p[k]) > 0)) return true;
  return false;
}

async function listModels(res) {
  try {
    if (!modelCache || Date.now() - modelCache.at > 60 * 60 * 1000) {
      /* The text model list includes pricing, so paid models can be left out. */
      const r = await fetch('https://gen.pollinations.ai/text/models');
      if (!r.ok) return res.status(502).json({ error: 'Pollinations model list returned ' + r.status });
      const j = await r.json();
      const rows = Array.isArray(j) ? j : (j.data || j.models || []);
      const free = [];
      let paidLeftOut = 0;
      for (const m of rows) {
        const id = String(m?.id || m?.name || m?.model || '');
        if (!id || /claude|anthropic/i.test(id)) continue;
        if (isPaidModel(m)) { paidLeftOut++; continue; }
        free.push(id);
      }
      modelCache = { at: Date.now(), list: free, paidLeftOut };
    }
    return res.status(200).json({ models: modelCache.list, paidLeftOut: modelCache.paidLeftOut });
  } catch (err) {
    return res.status(502).json({ error: 'Pollinations model list could not be reached' });
  }
}

async function chat(body, res) {
  const { model, messages, stream = true, temperature } = body;
  if (!model || !Array.isArray(messages)) return res.status(400).json({ error: 'model and messages are required' });
  const keys = pollinationsKeys();
  if (!keys.length) return res.status(503).json({ error: 'No Pollinations key is set on the server' });
  const problems = [];
  for (const k of keys) {
    try {
      const r = await fetch('https://gen.pollinations.ai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + k.key },
        body: JSON.stringify({ model, messages, stream, ...(temperature != null ? { temperature } : {}) })
      });
      if (!r.ok) { problems.push(`${k.name}: status ${r.status}`); continue; }
      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        Readable.fromWeb(r.body).pipe(res);
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      return res.status(200).send(await r.text());
    } catch (err) {
      problems.push(`${k.name}: could not be reached`);
    }
  }
  return res.status(502).json({ error: 'Pollinations chat failed. ' + problems.join(' · ') });
}

async function keyedImage(body, res) {
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return res.status(400).json({ error: 'prompt is required' });
  const keys = pollinationsKeys();
  if (!keys.length) return res.status(503).json({ error: 'No Pollinations key is set on the server (POLLINATIONS_API_KEY or POLLINATIONS_VIDEO_KEY)' });
  const problems = [];
  for (const k of keys) {
    try {
      const url = `https://gen.pollinations.ai/image/${encodeURIComponent(prompt.slice(0, 1000))}?width=1024&height=1024&nologo=true&model=flux`;
      const r = await fetch(url, { headers: { Authorization: 'Bearer ' + k.key } });
      if (!r.ok) { problems.push(`${k.name}: status ${r.status}`); continue; }
      const mimeType = r.headers.get('content-type') || 'image/jpeg';
      const buf = Buffer.from(await r.arrayBuffer());
      return res.status(200).json({ mimeType, data: buf.toString('base64') });
    } catch (err) {
      problems.push(`${k.name}: could not be reached`);
    }
  }
  return res.status(502).json({ error: 'Pollinations image failed. ' + problems.join(' · ') });
}

async function openapiImage(body, res) {
  const prompt = String(body.prompt || '').trim().slice(0, 4000);
  if (!prompt) return res.status(400).json({ error: 'prompt is required' });
  const token = process.env.OPENAPI_TOKEN;
  if (!token) return res.status(503).json({ error: 'OPENAPI_TOKEN is not set on the server' });
  try {
    const r = await fetch('https://ai.openapi.com/vision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ model: 'gpt-image-2.5-flare', prompt, aspectRatio: '1:1' })
    });
    const j = await r.json().catch(() => ({}));
    const image = j?.data?.image;
    if (!r.ok || !image?.data) return res.status(r.ok ? 502 : r.status).json({ error: j?.message || 'Open API image failed' });
    return res.status(200).json({ mimeType: image.mimeType || 'image/png', data: image.data });
  } catch (err) {
    return res.status(502).json({ error: 'Open API could not be reached' });
  }
}

async function video(body, res) {
  const prompt = String(body.prompt || '').trim().slice(0, 1000);
  if (!prompt) return res.status(400).json({ error: 'prompt is required' });
  const key = process.env.POLLINATIONS_API_KEY;
  if (!key) return res.status(503).json({ error: 'POLLINATIONS_API_KEY is not set on the server' });
  const model = process.env.POLLINATIONS_VIDEO_MODEL || 'wan-fast';
  const requested = Math.round(Number(body.seconds));
  const fallbackSeconds = Number(process.env.POLLINATIONS_VIDEO_SECONDS) || 5;
  let seconds = Math.min(15, Math.max(1, requested || fallbackSeconds));
  if (/^veo/i.test(model)) {
    seconds = [4, 6, 8].reduce((best, n) => (Math.abs(n - seconds) < Math.abs(best - seconds) ? n : best), 4);
  }
  try {
    const url = `https://gen.pollinations.ai/video/${encodeURIComponent(prompt)}`
      + `?model=${encodeURIComponent(model)}&duration=${seconds}&aspectRatio=16:9`;
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + key } });
    const type = r.headers.get('content-type') || '';
    if (!r.ok) {
      const detail = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      const hint = r.status === 404
        ? `Video model "${model}" was not found. Set POLLINATIONS_VIDEO_MODEL to a model from gen.pollinations.ai/video/models.`
        : `Pollinations video returned ${r.status}.`;
      return res.status(r.status === 404 ? 502 : r.status).json({ error: `${hint} ${detail}`.trim() });
    }
    if (!type.startsWith('video/')) {
      return res.status(502).json({ error: 'Pollinations did not return a video file (got ' + (type || 'no content type') + ').' });
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', type);
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).json({ error: 'Pollinations video could not be reached' });
  }
}

async function openapiChat(body, res) {
  const token = process.env.OPENAPI_TOKEN;
  if (!token) return res.status(503).json({ error: 'OPENAPI_TOKEN is not set on the server' });
  const { model, message, session } = body;
  if (!model || !message) return res.status(400).json({ error: 'model and message are required' });
  const url = session ? 'https://ai.openapi.com/chat/' + encodeURIComponent(session) : 'https://ai.openapi.com/chat';
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ model, message, stream: true, answerFormat: 'markdown' })
    });
    if (!r.ok) {
      /* Keep openapi.com's own error body (for example code 455 for an expired session). */
      const text = await r.text();
      res.setHeader('Content-Type', 'application/json');
      return res.status(r.status).send(text);
    }
    res.setHeader('Content-Type', 'text/event-stream');
    Readable.fromWeb(r.body).pipe(res);
  } catch (err) {
    return res.status(502).json({ error: 'Open API could not be reached' });
  }
}

/* Image providers beyond Pollinations, tried in order. Each one is used only when its keys are set on the server. */
async function imageAny(body, res) {
  const prompt = String(body.prompt || '').trim().slice(0, 1000);
  if (!prompt) return res.status(400).json({ error: 'prompt is required' });
  const r = await generateWithProviders(prompt, process.env);
  if (r.none) return res.status(503).json({ error: 'No extra image provider is set up on the server.' });
  if (!r.ok) return res.status(502).json({ error: 'Image providers failed. ' + r.attempts.join(' · ') });
  return res.status(200).json({ mimeType: r.mimeType, data: r.data, provider: r.provider, label: r.label });
}

export default async function handler(req, res) {
  const op = String(req.query?.op || '');
  if (req.method === 'GET') return listModels(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });
  const body = req.body || {};
  if (op === 'chat') return chat(body, res);
  if (op === 'image') return keyedImage(body, res);
  if (op === 'image-any') return imageAny(body, res);
  if (op === 'openapi-image') return openapiImage(body, res);
  if (op === 'video') return video(body, res);
  if (op === 'openapi-chat') return openapiChat(body, res);
  return res.status(400).json({ error: 'op must be chat, image, openapi-image or video' });
}
