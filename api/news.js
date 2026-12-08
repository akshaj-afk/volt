// api/news.js
// Keyless current-news search using Google News RSS. Results are cached briefly.
function decodeXml(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, entity) => {
      const e = entity.toLowerCase();
      if (e === 'amp') return '&';
      if (e === 'lt') return '<';
      if (e === 'gt') return '>';
      if (e === 'quot') return '"';
      if (e === 'apos') return "'";
      const code = e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    })
    .replace(/\s+/g, ' ')
    .trim();
}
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
async function handleReadRequest(req, res) {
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
function field(xml, tag) {
  const match = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(xml);
  return match ? decodeXml(match[1]) : '';
}
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET.' });
  if (String(req.query?.read || '') === '1') return handleReadRequest(req, res);
  const q = String(req.query?.q || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!q) return res.status(400).json({ error: 'A search query is required.' });
  const url = new URL('https://news.google.com/rss/search');
  url.searchParams.set('q', q);
  url.searchParams.set('hl', 'en-US');
  url.searchParams.set('gl', 'US');
  url.searchParams.set('ceid', 'US:en');
  try {
    const upstream = await fetch(url, {
      headers: { 'Accept': 'application/rss+xml, application/xml, text/xml', 'User-Agent': 'Kepler/1.0 (news search)' },
      signal: AbortSignal.timeout ? AbortSignal.timeout(7000) : undefined
    });
    if (!upstream.ok) return res.status(502).json({ error: 'Google News search returned HTTP ' + upstream.status + '.' });
    const xml = await upstream.text();
    const results = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 5).map(([, item]) => {
      const sourceMatch = /<source(?:\s+url="([^"]*)")?[^>]*>([\s\S]*?)<\/source>/i.exec(item);
      const published = field(item, 'pubDate');
      const timestamp = Date.parse(published);
      return {
        title: field(item, 'title'),
        url: field(item, 'link'),
        source: sourceMatch ? decodeXml(sourceMatch[2]) : '',
        publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : published,
        text: field(item, 'description').slice(0, 700)
      };
    }).filter(x => x.title && /^https?:\/\//i.test(x.url));
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({ results });
  } catch {
    return res.status(502).json({ error: 'Could not reach Google News.' });
  }
}
