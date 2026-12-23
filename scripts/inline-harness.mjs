// Copies the built helper bundle into index.html, so the page does not depend on a second file loading.
// Run after `npm run build:browser` (npm run build does both).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PAGE = fileURLToPath(new URL('../index.html', import.meta.url));
export const BUNDLE = fileURLToPath(new URL('../harness.browser.js', import.meta.url));
const OPEN = '<script id="kepler-harness">';
const CLOSE = '</script>';

export function inlineInto(html, bundle) {
  const start = html.indexOf(OPEN);
  if (start === -1) throw new Error('index.html has no <script id="kepler-harness"> block');
  const from = start + OPEN.length;
  const end = html.indexOf(CLOSE, from);
  if (end === -1) throw new Error('the kepler-harness block is not closed');
  if (bundle.includes('</script')) throw new Error('the bundle would end the script block early');
  return html.slice(0, from) + '\n' + bundle.trimEnd() + '\n' + html.slice(end);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const next = inlineInto(readFileSync(PAGE, 'utf8'), readFileSync(BUNDLE, 'utf8'));
  writeFileSync(PAGE, next);
  console.log('inlined harness into index.html');
}
