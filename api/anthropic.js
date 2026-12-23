import { createSseParser } from '../lib/sse.js';
import { createAnthropicTranslator } from '../lib/anthropic-stream.js';

export const config = { runtime: 'edge' };

export default async function handler(req) {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: { message: 'Method not allowed' } }), {
      status: 405, headers: { 'Content-Type': 'application/json' }
    });
  }

  let body;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: { message: 'Invalid JSON body' } }), {
      status: 400, headers: { 'Content-Type': 'application/json' }
    });
  }

  const key = (req.headers.get('x-anthropic-key') || '').trim() || (process.env.ANTHROPIC_API_KEY || '').trim();
  if (!key) {
    return new Response(JSON.stringify({ error: { message: 'Missing Anthropic API key. Add your key in Settings > BYOK.' } }), {
      status: 401, headers: { 'Content-Type': 'application/json' }
    });
  }

  const model = body.model || 'claude-sonnet-4-20250514';
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const systemParts = [];
  const chat = [];
  for (const m of messages) {
    const role = m?.role === 'assistant' ? 'assistant' : m?.role === 'system' ? 'system' : 'user';
    const content = Array.isArray(m?.content)
      ? m.content.map(p => {
          if (p?.type === 'text') return { type: 'text', text: String(p.text || '') };
          if (p?.type === 'image_url') {
            const url = String(p?.image_url?.url || '');
            const m = url.match(/^data:([^;]+);base64,(.+)$/);
            if (m) return { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } };
          }
          return null;
        }).filter(Boolean)
      : String(m?.content || '');
    if (role === 'system') { if (content) systemParts.push(typeof content === 'string' ? content : content.map(p=>p.text||'').join('\n')); }
    else chat.push({ role, content: content || '' });
  }

  const payload = {
    model,
    max_tokens: Math.min(Number(body.max_tokens) || 4096, 8192),
    stream: true,
    messages: chat.length ? chat : [{ role: 'user', content: 'Hello' }],
    ...(systemParts.length ? { system: systemParts.join('\n\n') } : {}),
    ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {})
  };

  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '');
    return new Response(errText || JSON.stringify({ error: { message: 'Anthropic request failed' } }), {
      status: upstream.status,
      headers: { 'Content-Type': upstream.headers.get('content-type') || 'application/json' }
    });
  }

  // Convert Anthropic SSE to the OpenAI-style SSE Kepler reads. Thinking goes to reasoning_content, never to content.
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let reader = null;
  const stream = new ReadableStream({
    async start(controller) {
      const parser = createSseParser();
      const translator = createAnthropicTranslator();
      const emit = obj => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      const feed = events => { for (const sse of events) for (const chunk of translator.onSse(sse)) emit(chunk); };
      try {
        reader = upstream.body.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          feed(parser.push(decoder.decode(value, { stream: true })));
        }
        feed(parser.push(decoder.decode()));   // flush any UTF-8 bytes still held by the decoder
        feed(parser.end());
        for (const chunk of translator.finish()) emit(chunk);
      } catch (e) {
        emit({ error: { message: e?.message || 'Stream error' } });
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
    /* The browser stopped reading (the user cancelled or a faster provider won): stop the upstream call too. */
    cancel(reason) {
      try { reader?.cancel(reason); } catch { /* already closed */ }
    }
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' }
  });
}
