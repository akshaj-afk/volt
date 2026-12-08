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
function field(xml, tag) {
  const match = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(xml);
  return match ? decodeXml(match[1]) : '';
}
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET.' });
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
