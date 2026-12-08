// api/read.js
// Read public web pages through Jina Reader and return bounded Markdown for the model.
function isPrivateIPv4(host) {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0) || (a === 198 && b === 51) ||
    (a === 203 && b === 0);
}
function isBlockedHost(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h || h === 'localhost' || /\.(?:localhost|local|internal|test|invalid|example)$/.test(h)) return true;
  if (/^\d+(?:\.\d+){3}$/.test(h)) return isPrivateIPv4(h);
  if (h.includes(':')) {
    const v6 = h.toLowerCase();
    if (v6 === '::' || v6 === '::1' || /^(?:fc|fd|fe80)/.test(v6)) return true;
    const mapped = /^(?:::ffff:)(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
    if (mapped) return isPrivateIPv4(mapped[1]);
  }
  return false;
}
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET.' });
  let target;
  try { target = new URL(String(req.query?.url || '')); }
  catch { return res.status(400).json({ error: 'Provide a valid public website URL.' }); }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.href.length > 2048 || isBlockedHost(target.hostname)) {
    return res.status(400).json({ error: 'Only public HTTP or HTTPS website URLs can be read.' });
  }
  target.hash = '';
  try {
    const readerUrl = 'https://r.jina.ai/' + target.toString();
    const headers = { 'Accept': 'application/json', 'X-Preset': 'reader' };
    if (process.env.JINA_API_KEY) headers.Authorization = 'Bearer ' + process.env.JINA_API_KEY;
    const upstream = await fetch(readerUrl, {
      headers,
      signal: AbortSignal.timeout ? AbortSignal.timeout(9000) : undefined
    });
    if (!upstream.ok) return res.status(502).json({ error: 'The page reader could not fetch that website.' });
    let payload;
    try { payload = await upstream.json(); }
    catch { return res.status(502).json({ error: 'The page reader returned unreadable content.' }); }
    const data = payload?.data || payload || {};
    const content = String(data.content || '').trim().slice(0, 9000);
    if (!content) return res.status(422).json({ error: 'No readable page content was found.' });
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({
      requestedUrl: target.toString(),
      url: String(data.url || target.toString()).slice(0, 2048),
      title: String(data.title || '').slice(0, 300),
      content
    });
  } catch {
    return res.status(502).json({ error: 'Could not reach the website reader.' });
  }
}
