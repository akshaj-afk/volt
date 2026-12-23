// Browser entry for the harness modules. Built into harness.browser.js by `npm run build:browser`, which the page
// loads as a classic script and then reads as window.KeplerHarness. Only pure logic is exposed here.
import * as memory from '../lib/memory.js';
import * as chess from '../lib/chess-state.js';
import * as format from '../lib/format.js';
import * as imagePrompt from '../lib/image-prompt.js';
import * as local from '../lib/local-llm.js';
import * as swPolicy from '../lib/sw-policy.js';
import * as ollama from '../lib/ollama.js';

globalThis.KeplerHarness = Object.freeze({ memory, chess, format, imagePrompt, local, swPolicy, ollama, version: 5 });
