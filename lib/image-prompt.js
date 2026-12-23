// Turns a chat request into a picture prompt the image models read correctly.
//   "make an image of hall heroult proces"  ->  a labelled Hall-Heroult aluminium cell, not a hall.
// Only known technical topics are rewritten. Everything else keeps the user's own wording, minus the request words.

// Each topic lists the words that identify it (a word may be misspelt by one or two letters) and a visual description.
export const TOPICS = [
  {
    name: 'Hall-Héroult process',
    terms: ['hall', 'heroult', 'process'],
    visual: 'scientific cutaway diagram of an aluminium electrolysis cell for the Hall-Héroult process: a steel shell lined with carbon, ' +
      'carbon anodes hanging into a bath of molten cryolite, a pool of molten aluminium on the carbon cathode floor, ' +
      'alumina being fed in, direct current arrows, clean flat labelled textbook illustration'
  },
  {
    name: 'Haber process',
    terms: ['haber', 'process'],
    visual: 'scientific diagram of the Haber process: a high-pressure reactor with an iron catalyst bed, nitrogen and hydrogen gas in, ammonia gas out, labelled, clean textbook illustration'
  },
  {
    name: 'Contact process',
    terms: ['contact', 'process'],
    visual: 'scientific flow diagram of the Contact process for sulfuric acid: sulfur burner, catalytic converter with vanadium pentoxide, absorption tower, labelled, clean textbook illustration'
  },
  {
    name: 'electrolysis',
    terms: ['electrolysis'],
    visual: 'scientific diagram of an electrolysis cell: a beaker of electrolyte, two electrodes connected to a battery, ions moving toward each electrode, gas bubbles forming, labelled, clean textbook illustration'
  },
  {
    name: 'photosynthesis',
    terms: ['photosynthesis'],
    visual: 'scientific diagram of photosynthesis in a leaf cell: chloroplast, sunlight, water and carbon dioxide in, glucose and oxygen out, labelled, clean textbook illustration'
  }
];

export function levenshtein(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/* Words that count as a match: exact, or within one edit (two for long words). Returns the word it matched, or null. */
function matchWord(term, words) {
  const allowed = term.length >= 8 ? 2 : 1;
  let best = null;
  for (const w of words) {
    const d = levenshtein(term, w);
    if (d <= allowed && (!best || d < best.d)) best = { word: w, d };
  }
  return best;
}

/* The request words that come before the subject, such as "make an image of" or "draw a". */
const REQUEST_LEAD = /^\s*(?:please\s+|can you\s+|could you\s+)?(?:(?:make|create|generate|draw|paint|render|design|give me|produce)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:image|picture|photo|illustration|drawing|painting|artwork|diagram)s?\s+(?:of|showing|about|with|for)\s+|(?:draw|paint)\s+(?:me\s+)?(?:an?\s+|the\s+))/i;

/* Returns { prompt, topic, corrections } where corrections lists words that were read as a known term. */
export function refineImagePrompt(raw) {
  const original = String(raw || '').replace(/\s+/g, ' ').trim();
  const subject = original.replace(REQUEST_LEAD, '').replace(/[.?!]+$/, '').trim() || original;
  // Accents are removed before comparing, so "Héroult" and "heroult" are the same word.
  const words = subject.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/).filter(Boolean);

  for (const topic of TOPICS) {
    const hits = topic.terms.map(t => matchWord(t, words));
    if (hits.every(Boolean)) {
      const corrections = hits.filter((h, i) => h.word !== topic.terms[i]).map(h => h.word);
      return {
        prompt: topic.visual,
        topic: topic.name,
        corrections: [...new Set(corrections)],
        note: `Read "${subject}" as the ${topic.name}.`
      };
    }
  }
  return { prompt: subject, topic: null, corrections: [], note: '' };
}
