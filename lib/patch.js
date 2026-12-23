// SEARCH/REPLACE edits for project files, with validation before anything is written.
//
// Rules:
//   - A SEARCH block must match the file exactly once. Zero matches means the model's copy is stale; two or more
//     means the edit is ambiguous. Both are rejected rather than guessed.
//   - Edits apply in order, and the whole set is all-or-nothing: if any edit fails, the original text is returned
//     unchanged, so a half-applied patch can never be saved.
//   - A line-trimmed fallback tolerates trailing-whitespace differences, but only when it is still unique.
//   - Line endings of the file (LF or CRLF) are preserved.

const OPEN = /^<{5,9}\s*SEARCH\s*$/;
const DIVIDER = /^={5,9}\s*$/;
const CLOSE = /^>{5,9}\s*REPLACE\s*$/;

/* Reads every SEARCH/REPLACE block in a model reply. Returns { ok, blocks } or { ok: false, error }. */
export function parseSearchReplace(text) {
  const lines = String(text || '').split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    if (!OPEN.test(lines[i])) continue;
    const search = [];
    i++;
    while (i < lines.length && !DIVIDER.test(lines[i])) search.push(lines[i++]);
    if (i >= lines.length) return { ok: false, error: 'A SEARCH block has no ======= divider.' };
    const replace = [];
    i++;
    while (i < lines.length && !CLOSE.test(lines[i])) replace.push(lines[i++]);
    if (i >= lines.length) return { ok: false, error: 'A SEARCH/REPLACE block is missing its closing REPLACE marker.' };
    const s = search.join('\n');
    if (!s.trim()) return { ok: false, error: 'A SEARCH block is empty, so it cannot say where to edit.' };
    blocks.push({ search: s, replace: replace.join('\n') });
  }
  if (!blocks.length) return { ok: false, error: 'No SEARCH/REPLACE blocks were found.' };
  return { ok: true, blocks };
}

function indicesOf(haystack, needle) {
  const out = [];
  if (!needle) return out;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return out;
    out.push(at);
    from = at + 1;
    if (out.length > 1) return out;   // two is already ambiguous, no need to count further
  }
}

/* Replaces one block in `text`. Returns { ok, text } or { ok: false, reason }. */
export function replaceOnce(text, search, replace) {
  const crlf = text.includes('\r\n');
  const s = crlf ? search.replace(/\r?\n/g, '\r\n') : search;
  const r = crlf ? replace.replace(/\r?\n/g, '\r\n') : replace;

  const exact = indicesOf(text, s);
  if (exact.length === 1) {
    return { ok: true, text: text.slice(0, exact[0]) + r + text.slice(exact[0] + s.length) };
  }
  if (exact.length > 1) return { ok: false, reason: 'ambiguous: the SEARCH text appears more than once' };

  // Line-trimmed fallback: match whole lines, ignoring trailing spaces.
  const sep = crlf ? '\r\n' : '\n';
  const fileLines = text.split(sep);
  const want = s.split(/\r?\n/).map(l => l.replace(/\s+$/, ''));
  const hits = [];
  for (let i = 0; i + want.length <= fileLines.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length; j++) {
      if (fileLines[i + j].replace(/\s+$/, '') !== want[j]) { ok = false; break; }
    }
    if (ok) { hits.push(i); if (hits.length > 1) break; }
  }
  if (hits.length === 1) {
    const i = hits[0];
    const before = fileLines.slice(0, i);
    const after = fileLines.slice(i + want.length);
    const middle = r === '' ? [] : r.split(/\r?\n/);
    return { ok: true, text: [...before, ...middle, ...after].join(sep) };
  }
  if (hits.length > 1) return { ok: false, reason: 'ambiguous: the SEARCH text matches more than one place' };
  return { ok: false, reason: 'not found: the SEARCH text does not match the file, so the copy the model used is out of date' };
}

/* Applies blocks in order. All-or-nothing. */
export function applyEdits(original, blocks) {
  let text = String(original);
  const applied = [];
  for (let i = 0; i < blocks.length; i++) {
    const r = replaceOnce(text, blocks[i].search, blocks[i].replace);
    if (!r.ok) return { ok: false, text: String(original), failedIndex: i, reason: r.reason, applied };
    text = r.text;
    applied.push(i);
  }
  return { ok: true, text, applied };
}
