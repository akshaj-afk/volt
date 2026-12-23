// Structured personal memory for Kepler.
//
// Records carry provenance, confidence and a status, so a memory the model suggested can be checked and
// superseded instead of becoming an unquestioned fact. Everything here is pure: functions take a state object
// and return a new one, so the same code runs in the browser and on the server, and it can be tested directly.
//
// Backward compatibility: prefs.memory (an array of plain strings) is still written by reconcileWithPrefs and
// toPrefsMemory, so older clients and the existing settings screen keep working.

export const MEMORY_VERSION = 1;
export const MAX_ACTIVE = 80;
export const PREFS_MEMORY_LIMIT = 40;   // matches the cap the app has always used for prefs.memory
const MIN_LEN = 4;
const MAX_LEN = 240;

const STOP = new Set(('the a an and or of to in on for with by at from is are was were be been being it its this that ' +
  'my me i you your our we they he she his her their what which who when where how not no yes do does did ' +
  'have has had will would can could should about into over under than then so as if').split(' '));

/* An empty store. */
export function emptyMemory() {
  return { version: MEMORY_VERSION, records: [], legacyImported: false };
}

/* Collapses case, spacing and trailing punctuation, so the same fact written two ways is recognised. */
export function normalizeContent(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').replace(/[\s.!]+$/g, '').trim();
}

/* Returns { ok: true } or { ok: false, reason }. Applied to every model-suggested memory before it is stored. */
export function validateCandidate(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length < MIN_LEN) return { ok: false, reason: 'too short' };
  if (s.length > MAX_LEN) return { ok: false, reason: 'too long' };
  if (s.endsWith('?')) return { ok: false, reason: 'a question is not a fact' };
  if (/\b(sk-[a-z0-9]{12,}|api[ _-]?key|password|passwd|secret key|access token|bearer\s+\S{8,})\b/i.test(s)) {
    return { ok: false, reason: 'looks like a credential, which is never stored' };
  }
  if (/ignore (all |the |any )?(previous|prior|above) instructions|system prompt|you are now\b/i.test(s)) {
    return { ok: false, reason: 'reads like an instruction, not a fact about the user' };
  }
  return { ok: true };
}

/* "My favourite colour is blue" -> "my favourite colour". Used to spot a changed value for the same thing. */
export function subjectOf(text) {
  const m = normalizeContent(text).match(/^(.{2,60}?)\s+(?:is|are|was|=|:)\s+.+$/);
  return m ? m[1].trim() : '';
}

function tokens(text) {
  return normalizeContent(text).split(/[^a-z0-9']+/).filter(t => t.length > 2 && !STOP.has(t));
}

function newId(state, now) {
  return 'm' + now.toString(36) + '-' + (state.records.length + 1).toString(36);
}

/*
 * Adds a candidate memory. Returns { state, outcome, id, reason }, where outcome is one of:
 *   added        a new active record
 *   duplicate    the same fact is already active (its confidence and timestamp are refreshed)
 *   superseded   the same subject had a different value, so the old record is kept but marked superseded
 *   rejected     the candidate failed validation (reason says why)
 */
export function addMemory(state, candidate, { now = Date.now(), source = 'chat', confidence = 0.6, category = 'other' } = {}) {
  const check = validateCandidate(candidate);
  if (!check.ok) return { state, outcome: 'rejected', reason: check.reason };

  const content = String(candidate).replace(/\s+/g, ' ').trim();
  const key = normalizeContent(content);
  const records = state.records.slice();

  const same = records.find(r => r.status === 'active' && normalizeContent(r.content) === key);
  if (same) {
    const i = records.indexOf(same);
    records[i] = { ...same, updatedAt: now, confidence: Math.max(same.confidence, confidence) };
    return { state: { ...state, records }, outcome: 'duplicate', id: same.id };
  }

  const subject = subjectOf(content);
  let supersedes = null;
  if (subject) {
    const old = records.find(r => r.status === 'active' && r.subject === subject);
    if (old) {
      const i = records.indexOf(old);
      records[i] = { ...old, status: 'superseded', updatedAt: now };
      supersedes = old.id;
    }
  }

  const id = newId(state, now);
  records.push({
    id, content, category, subject, source, status: 'active',
    confidence: Math.min(1, Math.max(0, confidence)),
    createdAt: now, updatedAt: now,
    ...(supersedes ? { supersedes } : {})
  });
  const next = retireOverflow({ ...state, records }, now);
  return { state: next, outcome: supersedes ? 'superseded' : 'added', id, ...(supersedes ? { supersedes } : {}) };
}

/* Keeps the active set under MAX_ACTIVE by archiving the least confident, oldest records. Nothing is deleted. */
function retireOverflow(state, now) {
  const active = state.records.filter(r => r.status === 'active');
  if (active.length <= MAX_ACTIVE) return state;
  const drop = new Set(active
    .slice()
    .sort((a, b) => (a.confidence - b.confidence) || (a.updatedAt - b.updatedAt))
    .slice(0, active.length - MAX_ACTIVE)
    .map(r => r.id));
  return {
    ...state,
    records: state.records.map(r => (drop.has(r.id) ? { ...r, status: 'archived', updatedAt: now } : r))
  };
}

/* Marks a record as forgotten. The record stays for audit, but it is never retrieved or sent to a model again. */
export function forgetMemory(state, id, now = Date.now()) {
  return {
    ...state,
    records: state.records.map(r => (r.id === id && r.status === 'active' ? { ...r, status: 'forgotten', updatedAt: now } : r))
  };
}

/*
 * Relevance-based retrieval. Only memories that share meaningful words with the query are returned, so an
 * unrelated memory is not inserted into every prompt. Score favours overlap, then confidence, then recency.
 */
export function retrieveRelevant(state, query, { limit = 6, minScore = 0.25, now = Date.now() } = {}) {
  const q = new Set(tokens(query));
  if (!q.size) return [];
  const scored = [];
  for (const r of state.records) {
    if (r.status !== 'active') continue;
    const rt = tokens(r.content);
    if (!rt.length) continue;
    const hits = rt.filter(t => q.has(t)).length;
    if (!hits) continue;
    const overlap = hits / Math.sqrt(rt.length);
    const ageDays = Math.max(0, (now - r.updatedAt) / 86400000);
    const recency = 1 / (1 + ageDays / 90);
    const score = overlap * (0.5 + r.confidence / 2) * (0.85 + 0.15 * recency);
    if (score >= minScore) scored.push({ record: r, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(s => s.record);
}

/* Text block for a system prompt, built only from the records that are relevant to this message. */
export function memoryPromptFor(state, query, opts) {
  const hits = retrieveRelevant(state, query, opts);
  if (!hits.length) return '';
  return 'Things the user asked Kepler to remember (use only where they fit this message):\n' +
    hits.map(r => `- ${r.content}`).join('\n');
}

/* Brings a legacy prefs.memory array into the store once. Strings become records with source 'legacy'. */
export function importLegacy(state, legacyStrings, now = Date.now()) {
  if (state.legacyImported) return state;
  let next = state;
  for (const s of Array.isArray(legacyStrings) ? legacyStrings : []) {
    const r = addMemory(next, s, { now, source: 'legacy', confidence: 0.7 });
    if (r.state) next = r.state;
  }
  return { ...next, legacyImported: true };
}

/*
 * Keeps the store and prefs.memory in step when the settings screen adds or removes a string directly.
 *   strings in prefs but not active in the store -> added as legacy records
 *   active records no longer in prefs            -> forgotten (the user removed them in the UI)
 */
export function reconcileWithPrefs(state, prefsMemory, now = Date.now()) {
  const wanted = new Map((Array.isArray(prefsMemory) ? prefsMemory : [])
    .filter(s => typeof s === 'string' && s.trim())
    .map(s => [normalizeContent(s), s]));
  let next = state;
  const activeKeys = new Set(next.records.filter(r => r.status === 'active').map(r => normalizeContent(r.content)));
  for (const [k, s] of wanted) {
    if (!activeKeys.has(k)) {
      const r = addMemory(next, s, { now, source: 'settings', confidence: 0.8 });
      if (r.state) next = r.state;
    }
  }
  const stillWanted = new Set(wanted.keys());
  for (const r of next.records) {
    if (r.status === 'active' && !stillWanted.has(normalizeContent(r.content))) {
      next = forgetMemory(next, r.id, now);
    }
  }
  return next;
}

/* The string list the existing app reads and writes: active memories, oldest first, capped as before. */
export function toPrefsMemory(state) {
  return state.records
    .filter(r => r.status === 'active')
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(r => r.content)
    .slice(-PREFS_MEMORY_LIMIT);
}

/* Merges two stores (for example this device and the synced copy). A record present in both keeps the newer copy. */
export function mergeMemory(a, b) {
  const byId = new Map();
  for (const r of [...(a?.records || []), ...(b?.records || [])]) {
    const have = byId.get(r.id);
    if (!have || (r.updatedAt || 0) > (have.updatedAt || 0)) byId.set(r.id, r);
  }
  return {
    version: MEMORY_VERSION,
    records: [...byId.values()].sort((x, y) => x.createdAt - y.createdAt),
    legacyImported: !!(a?.legacyImported || b?.legacyImported)
  };
}
