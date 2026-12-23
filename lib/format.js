// Display helpers for assistant replies. Pure functions, so they are tested and bundled for the page.

const ELEMENTS = new Set(('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr ' +
  'Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir ' +
  'Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og').split(' '));

// Text that must be left alone: code, maths, links and HTML tags.
const PROTECTED = /(```[\s\S]*?```|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|https?:\/\/\S+|<[^>]+>)/g;

// A chemical formula token: element groups with optional counts, optionally followed by a charge.
const FORMULA = /(?<![A-Za-z0-9])((?:[A-Z][a-z]?\d*)+)(\d*[+-])?(?![A-Za-z0-9])/g;

/* Returns true only for things that look like a real formula: every symbol is an element, and the token has
   a count, a charge, or more than one element. That keeps ordinary words such as "Is" or "MP3" out. */
export function looksLikeFormula(token, charge) {
  const groups = [...token.matchAll(/([A-Z][a-z]?)(\d*)/g)];
  if (!groups.length || groups.some(g => !ELEMENTS.has(g[1]))) return false;
  const hasCount = groups.some(g => g[2]);
  return hasCount || !!charge || groups.length > 1;
}

/* Rewrites formulas as HTML: counts become subscripts, charges become superscripts.
   H2O -> H<sub>2</sub>O,  H+ -> H<sup>+</sup>,  Fe2+ -> Fe<sup>2+</sup>,  OH- -> OH<sup>&minus;</sup> */
export function formatChemistry(text) {
  const s = String(text || '').replace(/\^(\d*[+-])(?![A-Za-z0-9])/g, (_, c) => `<sup>${c.replace('-', '&minus;')}</sup>`);
  let out = '';
  let last = 0;
  for (const m of s.matchAll(PROTECTED)) {
    out += formatPlain(s.slice(last, m.index));
    out += m[0];
    last = m.index + m[0].length;
  }
  return out + formatPlain(s.slice(last));
}

/* A single element with digits before its sign (Fe2+, O2-) reads as an ion charge, so the digits go up.
   A longer formula (NH4+) keeps its digits as a count, so they go down. */
function formatPlain(chunk) {
  return chunk.replace(FORMULA, (whole, token, charge) => {
    if (!looksLikeFormula(token, charge)) return whole;
    if (charge && /^[A-Z][a-z]?\d*$/.test(token)) {
      const symbol = token.match(/^[A-Z][a-z]?/)[0];
      const count = token.slice(symbol.length);
      const sign = charge.slice(-1) === '-' ? '&minus;' : '+';
      return `${symbol}<sup>${count}${sign}</sup>`;
    }
    const body = token.replace(/([A-Z][a-z]?)(\d+)/g, '$1<sub>$2</sub>');
    if (!charge) return body;
    const sign = charge.slice(-1) === '-' ? '&minus;' : '+';
    return body + `<sup>${charge.slice(0, -1)}${sign}</sup>`;
  });
}

/* Removes the hidden marker lines the model writes for the app, so they never show as text. */
export function stripMarkers(text) {
  return String(text || '')
    .replace(/\s*\[volt-(?:state|remember)\s*:[^\]]*\]/g, '')
    // A marker still arriving in a stream has no closing bracket yet; hide it until it is complete.
    .replace(/\s*\[volt[^\]]*$/, '');
}

/* Everything a reply needs before it is rendered. */
export function prepareForDisplay(text) {
  return formatChemistry(stripMarkers(text));
}
