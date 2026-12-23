// Talks to a local Ollama server on the user's computer. Pure request builders and parsers, so they are tested here.
// The page makes these calls itself: a cloud server cannot reach localhost on someone's PC.

export const OLLAMA_DEFAULT = 'http://localhost:11434';

// Models a user can download with one click. Names are Ollama library tags.
export const OLLAMA_PICKS = [
  { name: 'qwen2.5-coder:7b', label: 'Qwen2.5 Coder 7B', size: '≈4.7 GB', note: 'best for code on a PC with 16 GB RAM' },
  { name: 'qwen2.5-coder:3b', label: 'Qwen2.5 Coder 3B', size: '≈1.9 GB', note: 'code help on smaller PCs' },
  { name: 'qwen3:8b', label: 'Qwen3 8B', size: '≈5.2 GB', note: 'strong general reasoning' },
  { name: 'qwen3:4b', label: 'Qwen3 4B', size: '≈2.5 GB', note: 'good all-rounder, small' },
  { name: 'llama3.2:3b', label: 'Llama 3.2 3B', size: '≈2.0 GB', note: 'fast everyday chat' }
];

const trimBase = base => String(base || OLLAMA_DEFAULT).replace(/\/+$/, '');

/* GET the list of models already on the computer. */
export function tagsRequest(base) {
  return { url: `${trimBase(base)}/api/tags`, init: { method: 'GET' } };
}

/* Streamed download. Each line of the reply is JSON with a status and, while downloading, completed/total bytes. */
export function pullRequest(base, name) {
  return {
    url: `${trimBase(base)}/api/pull`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, name, stream: true })
    }
  };
}

export function deleteRequest(base, name) {
  return {
    url: `${trimBase(base)}/api/delete`,
    init: {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, name })
    }
  };
}

/* Reads one line of a pull stream. Returns { status, percent, done, error }. */
export function parsePullLine(line) {
  let j;
  try { j = JSON.parse(String(line || '').trim()); } catch { return null; }
  if (!j) return null;
  if (j.error) return { status: 'error', percent: null, done: true, error: String(j.error) };
  const total = Number(j.total), completed = Number(j.completed);
  const percent = total > 0 && completed >= 0 ? Math.min(100, Math.round((completed / total) * 100)) : null;
  return { status: String(j.status || ''), percent, done: j.status === 'success', error: null };
}

/* Names from a /api/tags reply, for matching against the picks. */
export function installedNames(tagsJson) {
  return (Array.isArray(tagsJson?.models) ? tagsJson.models : []).map(m => String(m.name || m.model || '')).filter(Boolean);
}

/* Is this pick already on the computer? Ollama writes "name:latest" for untagged names, so both forms count. */
export function isInstalled(pickName, installed) {
  const want = pickName.includes(':') ? pickName : pickName + ':latest';
  return installed.some(n => n === pickName || n === want);
}

/* The steps shown when no Ollama server answers. */
export function setupSteps(base) {
  return [
    'Install Ollama from ollama.com and start it (it runs in the background once installed).',
    `Check it answers at ${trimBase(base)}.`,
    'If this page is on another website, allow it: set OLLAMA_ORIGINS to that address, then restart Ollama.',
    'Come back and press Refresh.'
  ];
}
