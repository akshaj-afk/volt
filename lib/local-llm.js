// Logic for chatting with a model that runs in the browser (WebLLM). Pure functions, so it is tested here.
// The engine itself lives in local-ai/engine.js and loads only when the user picks a local model.

// Families that do well at chat on a typical PC GPU, best first.
const PREFERRED = [/qwen3/i, /llama-3\.2/i, /llama-3\.1/i, /phi-3/i, /gemma/i, /mistral/i];
export const LOCAL_VRAM_CAP_MB = 6144;

/* Can this browser run a local model at all? WebGPU is required; Chrome and Edge are the tested browsers. */
export function browserSupport({ hasGpu, userAgent = '' } = {}) {
  if (!hasGpu) {
    return { supported: false, reason: 'This browser has no WebGPU support, so local models cannot run here. Use Chrome or Edge on a PC with a graphics card, or pick a cloud model.' };
  }
  const ua = String(userAgent);
  if (!/(Chrome|Edg)\//.test(ua) || /Firefox\//.test(ua)) {
    return { supported: true, warning: 'Local models are only tested in Chrome and Edge. This browser may be slow or fail.' };
  }
  return { supported: true };
}

/* Picks the best model from WebLLM's prebuilt list that fits the memory cap. Returns null when none fits. */
export function chooseModel(list, { capMB = LOCAL_VRAM_CAP_MB } = {}) {
  const fit = (Array.isArray(list) ? list : [])
    .filter(m => m && m.model_id && Number(m.vram_required_MB) > 0 && Number(m.vram_required_MB) <= capMB)
    .filter(m => !/vision|VL|embed/i.test(m.model_id));
  if (!fit.length) return null;
  for (const re of PREFERRED) {
    const hits = fit.filter(m => re.test(m.model_id));
    if (hits.length) return hits.sort((a, b) => b.vram_required_MB - a.vram_required_MB)[0];
  }
  return fit.sort((a, b) => b.vram_required_MB - a.vram_required_MB)[0];
}

/* Turns chat messages (which may hold content arrays) into plain text messages for the engine. */
export function toEngineMessages(messages) {
  return (messages || [])
    .map(m => {
      const text = Array.isArray(m.content)
        ? m.content.filter(x => x && x.type === 'text').map(x => x.text).join('\n')
        : String(m.content ?? '');
      return { role: m.role === 'system' || m.role === 'assistant' ? m.role : 'user', content: text };
    })
    .filter(m => m.content.trim());
}

/*
 * Some models write their reasoning between <think> and </think>. This splits that out so it is shown as
 * reasoning, not as the reply. Feed it text as it streams; it keeps state across chunks.
 */
export function createThinkSplitter() {
  let inside = false;
  let carry = '';
  const OPEN = '<think>', CLOSE = '</think>';
  return {
    push(text) {
      let buf = carry + String(text || '');
      carry = '';
      let content = '', reasoning = '';
      while (buf.length) {
        const tag = inside ? CLOSE : OPEN;
        const at = buf.indexOf(tag);
        if (at !== -1) {
          if (inside) reasoning += buf.slice(0, at); else content += buf.slice(0, at);
          buf = buf.slice(at + tag.length);
          inside = !inside;
          continue;
        }
        // Hold back a partial tag at the end of the buffer until the next chunk shows whether it completes.
        let keep = 0;
        for (let k = Math.min(tag.length - 1, buf.length); k > 0; k--) {
          if (tag.startsWith(buf.slice(-k))) { keep = k; break; }
        }
        const safe = buf.slice(0, buf.length - keep);
        if (inside) reasoning += safe; else content += safe;
        carry = buf.slice(buf.length - keep);
        buf = '';
      }
      return { content, reasoning };
    },
    end() {
      const rest = carry; carry = '';
      return inside ? { content: '', reasoning: rest } : { content: rest, reasoning: '' };
    }
  };
}

/* One Server-Sent Events frame in the OpenAI-style shape the page reads. */
export function sseDelta({ content, reasoning }) {
  const delta = {};
  if (content) delta.content = content;
  if (reasoning) delta.reasoning_content = reasoning;
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

export const SSE_DONE = 'data: [DONE]\n\n';

/* Checks the browser has room to store the model. quota and usage come from navigator.storage.estimate(). */
export function storageCheck({ quota, usage, neededMB }) {
  const freeMB = Math.max(0, (Number(quota || 0) - Number(usage || 0)) / (1024 * 1024));
  return { ok: !quota || freeMB >= neededMB * 1.2, freeMB: Math.round(freeMB) };
}

/*
 * Lightweight models for the picker, best quality first. Each pattern matches one exact WebLLM model ID
 * (verified against WebLLM's published model list). The page resolves each choice against the list of the
 * WebLLM version it actually loads, so a model missing from that version is reported, not guessed at.
 */
export const LITE_CHOICES = [
  { key: 'qwen-coder-7b', name: 'Qwen2.5 Coder 7B', size: '≈5.0 GB', note: 'best local model for code (4K window)', pattern: /^Qwen2\.5-Coder-7B-Instruct-q4f16_1-MLC$/ },
  { key: 'qwen-coder-3b', name: 'Qwen2.5 Coder 3B', size: '≈2.4 GB', note: 'code help on smaller PCs (4K window)', pattern: /^Qwen2\.5-Coder-3B-Instruct-q4f16_1-MLC$/ },
  { key: 'qwen3-4b', name: 'Qwen3 4B', size: '≈3.4 GB', note: 'best quality of the small models', pattern: /^Qwen3-4B-q4f16_1-MLC$/ },
  { key: 'qwen3-1.7b', name: 'Qwen3 1.7B', size: '≈2.0 GB', note: 'good balance', pattern: /^Qwen3-1\.7B-q4f16_1-MLC$/ },
  { key: 'llama-3.2-3b', name: 'Llama 3.2 3B', size: '≈2.3 GB', note: 'solid all-rounder', pattern: /^Llama-3\.2-3B-Instruct-q4f16_1-MLC$/ },
  { key: 'llama-3.2-1b', name: 'Llama 3.2 1B', size: '≈0.9 GB', note: 'fast, simple tasks', pattern: /^Llama-3\.2-1B-Instruct-q4f16_1-MLC$/ },
  { key: 'qwen3-0.6b', name: 'Qwen3 0.6B', size: '≈1.4 GB', note: 'tiny, shows its reasoning', pattern: /^Qwen3-0\.6B-q4f16_1-MLC$/ },
  { key: 'smollm2-360m', name: 'SmolLM2 360M', size: '≈0.4 GB', note: 'smallest, for low-memory devices', pattern: /^SmolLM2-360M-Instruct-q4f16_1-MLC$/ }
];

/* Returns the WebLLM model ID for a lightweight choice, or null when that WebLLM version does not have it. */
export function resolveLiteChoice(key, modelList) {
  const choice = LITE_CHOICES.find(c => c.key === key);
  if (!choice) return null;
  const hit = (Array.isArray(modelList) ? modelList : []).find(m => m && choice.pattern.test(String(m.model_id)));
  return hit ? hit.model_id : null;
}

/*
 * What the local-model panel shows for one choice:
 *   'missing'        this WebLLM version does not have the model
 *   'not-downloaded' available, but not in the browser's cache yet
 *   'downloaded'     cached and ready to use offline
 */
export function liteModelStatus({ modelId, cached }) {
  if (!modelId) return { state: 'missing', label: 'Not in this app version' };
  if (cached) return { state: 'downloaded', label: 'Downloaded · works offline' };
  return { state: 'not-downloaded', label: 'Not downloaded' };
}

/*
 * Local models have a fixed context window (4K tokens for most WebLLM builds), and it must also hold the reply.
 * This keeps the system prompt and the newest messages, drops the oldest, and cuts a single oversized message
 * from its start. Token counts are estimated from characters, conservatively, so the request is not refused.
 */
export function fitLocalContext(messages, { contextTokens = 4096, replyTokens = 1024, charsPerToken = 3 } = {}) {
  const budget = Math.max(512, (contextTokens - replyTokens)) * charsPerToken;
  const list = (messages || []).map(m => ({ role: m.role, content: String(m.content || '') }));
  const system = list.filter(m => m.role === 'system');
  const rest = list.filter(m => m.role !== 'system');
  const sysChars = system.reduce((n, m) => n + m.content.length, 0);
  let room = budget - sysChars;
  const kept = [];
  let trimmed = false;
  for (let i = rest.length - 1; i >= 0; i--) {
    const m = rest[i];
    if (m.content.length <= room) {
      kept.unshift(m);
      room -= m.content.length;
    } else if (kept.length === 0 && room > 0) {
      // The newest message alone is too long: keep its end, which is usually the question.
      kept.unshift({ role: m.role, content: m.content.slice(m.content.length - room) });
      room = 0;
      trimmed = true;
      break;
    } else {
      trimmed = true;
      break;
    }
  }
  if (rest.length > kept.length) trimmed = true;
  return { messages: [...system, ...kept], trimmed };
}
