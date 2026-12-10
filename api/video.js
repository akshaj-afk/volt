// Server route for video generation: POST /api/video  with body { "prompt": "...", "seconds": 8 }.
// Returns the video file (MP4) as binary.
// Server environment variables (never sent to the browser):
//   POLLINATIONS_VIDEO_KEY      Pollinations key for video
//   POLLINATIONS_VIDEO_MODEL    optional, default "wan-fast" (list at gen.pollinations.ai/video/models)
//   POLLINATIONS_VIDEO_SECONDS  optional default length, default 5
// Video takes a while to render, so raise the function timeout on your host (aim for several minutes).
// Length is clamped to 1-15 seconds here. The model may allow less, so check its limit at gen.pollinations.ai/video/models.

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const prompt = String(req.body?.prompt || '').trim().slice(0, 1000);
  if (!prompt) return res.status(400).json({ error: 'prompt is required' });

  const requested = Math.round(Number(req.body?.seconds));
  const fallbackSeconds = Number(process.env.POLLINATIONS_VIDEO_SECONDS) || 5;
  const seconds = Math.min(15, Math.max(1, requested || fallbackSeconds));
  const model = process.env.POLLINATIONS_VIDEO_MODEL || 'wan-fast';

  const key = process.env.POLLINATIONS_VIDEO_KEY;
  if (!key) return res.status(503).json({ error: 'POLLINATIONS_VIDEO_KEY is not set on the server' });
  const attempts = [{ name: 'video key', key }];

  const problems = [];
  for (const a of attempts) {
    try {
      const url = `https://gen.pollinations.ai/video/${encodeURIComponent(prompt)}`
        + `?model=${encodeURIComponent(model)}&duration=${seconds}&aspectRatio=16:9`;
      const r = await fetch(url, { headers: { Authorization: 'Bearer ' + a.key } });
      if (!r.ok) { problems.push(`${a.name}: status ${r.status}`); continue; }
      const buf = Buffer.from(await r.arrayBuffer());
      res.setHeader('Content-Type', r.headers.get('content-type') || 'video/mp4');
      return res.status(200).send(buf);
    } catch (err) {
      problems.push(`${a.name}: could not be reached`);
    }
  }
  return res.status(502).json({ error: 'Video could not be made. ' + problems.join(' · ') });
}
