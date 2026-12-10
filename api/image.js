// Server route for image generation: POST /api/image?provider=pollinations  or  POST /api/image?provider=openapi
// Body: { "prompt": "..." }. Returns { mimeType, data } with the image as base64.
// Server environment variables (never sent to the browser):
//   POLLINATIONS_API_KEY        main Pollinations key (tried first)
//   POLLINATIONS_VIDEO_KEY      second Pollinations key (tried if the main one fails)
//   OPENAPI_TOKEN         Bearer token from console.openapi.com
// Written for a Node host that parses JSON bodies (Vercel-style handler). Adapt req/res if your server differs.

async function pollinations(prompt, res) {
  /* Main key first, then the video key as the second keyed attempt. */
  const keys = [
    { name: 'main key', key: process.env.POLLINATIONS_API_KEY },
    { name: 'video key', key: process.env.POLLINATIONS_VIDEO_KEY }
  ].filter(k => k.key);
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

async function openapi(prompt, res) {
  const token = process.env.OPENAPI_TOKEN;
  if (!token) return res.status(503).json({ error: 'OPENAPI_TOKEN is not set on the server' });
  try {
    const r = await fetch('https://ai.openapi.com/vision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ model: 'gpt-image-2.5-flare', prompt: prompt.slice(0, 4000), aspectRatio: '1:1' })
    });
    const j = await r.json().catch(() => ({}));
    const image = j?.data?.image;
    if (!r.ok || !image?.data) return res.status(r.ok ? 502 : r.status).json({ error: j?.message || 'Open API image failed' });
    return res.status(200).json({ mimeType: image.mimeType || 'image/png', data: image.data });
  } catch (err) {
    return res.status(502).json({ error: 'Open API could not be reached' });
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt) return res.status(400).json({ error: 'prompt is required' });
  const provider = String(req.query?.provider || '').toLowerCase();
  if (provider === 'pollinations') return pollinations(prompt, res);
  if (provider === 'openapi') return openapi(prompt, res);
  return res.status(400).json({ error: 'provider must be pollinations or openapi' });
}
