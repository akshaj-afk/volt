// Server route for Pollinations chat models: GET returns the model list, POST sends a chat (streamed).
//   GET  /api/pollinations-chat
//   POST /api/pollinations-chat  body: { "model": "...", "messages": [...], "stream": true }
// Keys are tried in order: POLLINATIONS_API_KEY (main), then POLLINATIONS_VIDEO_KEY. The next key is used only if
// the first one fails. Keys stay on the server.

import { Readable } from 'node:stream';

let modelCache = null;

export default async function handler(req, res) {
  if (req.method === 'GET') {
    try {
      if (!modelCache || Date.now() - modelCache.at > 60 * 60 * 1000) {
        const r = await fetch('https://gen.pollinations.ai/v1/models');
        if (!r.ok) return res.status(502).json({ error: 'Pollinations model list returned ' + r.status });
        const j = await r.json();
        modelCache = { at: Date.now(), list: (j.data || []).map(m => m.id).filter(Boolean) };
      }
      return res.status(200).json({ models: modelCache.list });
    } catch (err) {
      return res.status(502).json({ error: 'Pollinations model list could not be reached' });
    }
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });

  const { model, messages, stream = true, temperature } = req.body || {};
  if (!model || !Array.isArray(messages)) return res.status(400).json({ error: 'model and messages are required' });

  const keys = [
    { name: 'main key', key: process.env.POLLINATIONS_API_KEY },
    { name: 'video key', key: process.env.POLLINATIONS_VIDEO_KEY }
  ].filter(k => k.key);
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
