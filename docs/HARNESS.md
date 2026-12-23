# Kepler Harness 2.0: status against the implementation plan

Legend: **Done** (implemented and tested), **Module** (pure logic written and tested, not yet wired into the page),
**Next** (not started).

## Phase 0: baseline and protection
- Done: regression suite (`npm test`, 88 tests), run on every push by `.github/workflows/test.yml`. Deployment structure is checked: function count, every handler
  loading, every endpoint the page calls still served.
- Done: existing sign-in URLs preserved through rewrites; account data path unchanged.
- Next: record provider response samples so provider behaviour can be replayed.

## Phase 1: streaming and provider reliability
- Done: reasoning and reply separated for Anthropic (`thinking_delta` to `reasoning_content`).
- Done: incremental SSE parsing with chunk-boundary handling; decoder flushed at end of stream.
- Done: interrupted Anthropic streams reported as errors, and upstream cancelled when the client leaves.
- Done: `api/llmhub.js` was not loadable (CommonJS `module.exports` inside an ES module). It is now a default export.
- Module: the same SSE parser can be used by `providers.js` and `llmhub.js`, which currently pass bytes through.
- Done: one error shape for the provider proxy (`lib/errors.js`: message, code, retryable, provider). Failover tests cover rate limits, bad requests and exhausted keys.
- Next: apply the error shape to `llmhub.js` and `news.js`; retry rules that do not duplicate partial output.

## Phase 2: state
- Done: `lib/chess-state.js` is connected to the page. A reply's `[volt-state: FEN]` is checked with
  `acceptPositionUpdate()`: it is kept only if it follows from the last saved position by one or two legal moves.
  Otherwise the last valid game stays and the user is told. The model is given the validated position, the legal
  moves and whose turn it is.
- Done: older text-only game records are migrated when a legal FEN can be recovered. Non-chess games (cards,
  tic-tac-toe) keep the text path unchanged.
- Limit: move attribution comes from turn order, not from who typed each move. A position with no recoverable
  history is flagged `unverifiedHistory`, and the model is told that the earlier moves are unknown.

## Phase 3: memory
- Done: `lib/memory.js` is connected to the page. Memories are stored as records (`prefs.memoryRecords`), and
  `prefs.memory` is kept as a plain list for older code. Model suggestions and settings edits go through
  validation, deduplication and supersession. Only memories relevant to the current message go into the prompt.
- Done: records sync across devices, merged by id with the newer copy kept (`mergeMemory`).
- Next: a retention policy for archived and forgotten records; a settings view that shows superseded values.

## Phase 4: agent orchestration
- Module: `lib/agent-runtime.js`. Declared tools with validated arguments, step limits, per-tool timeouts, confirmation for risky tools, cancellation, and `checkClaims()`, which flags a reply that says something was done when no tool succeeded.
- Next: wire the runtime into the page's tool use and persist checkpoints in the state engine.

## Phase 5: coding agent
- Module: `lib/patch.js` for exact-once SEARCH/REPLACE with all-or-nothing application.
- Next: sandboxed build and test execution. This needs an execution environment (for example a separate runner
  with resource limits), which does not fit inside the 12-function budget, so it is a separate decision.

## Phase 6: evaluation
- Done: the test suite covers streaming, provider failover, tool execution, chess, memory, patches and deployment structure.
- Next: end-to-end chess and memory tests through the page, which needs a browser test harness.

## Browser build
- `harness/browser.js` bundles `lib/memory.js` and `lib/chess-state.js` (with chess.js) into `harness.browser.js`,
  which the page loads as a classic script. Run `npm run build:browser` after editing `lib/`. The test suite fails
  if the committed bundle is stale.
- `tests/page-integration.test.js` runs the page's own chess and memory functions, copied out of `index.html`, against the bundle.
- `lib/format.js` (in the bundle as `KeplerHarness.format`) formats chemistry and strips hidden markers before a reply is rendered.
- Saved game records are only sent to the model in chats that have ever mentioned a game.
- `lib/image-prompt.js` (as `KeplerHarness.imagePrompt`) strips request wording from image prompts, corrects misspelt
  technical terms and describes known topics (for example the Hall-Héroult process). The page shows a note when it changes a request.
- `lib/image-providers.js` adds Hugging Face, Together, OpenAI, Gemini and Cloudflare image generation. They run inside
  the existing `pollinations_chat` function (`op=image-any`), so the function count is unchanged. The function's
  time limit is raised to 60 seconds, which image models need.
- Text in images: quoted words are extracted and stated exactly in the prompt (`textToRender`). Free high-quality
  text rendering needs a self-hosted Qwen-Image server (`tools/qwen-image-server.py`), which is untested on a live GPU.
- In-browser models: the existing WebLLM code gained `webllm:auto`, which picks the largest model that fits this
  device's memory (`lib/local-llm.js` `chooseModel`), checks browser storage first, and keeps `<think>` blocks out of
  the reply. Cloud models stay the default; local is optional.
- Offline: `sw.js` serves the app shell network-first, so it works offline after the first visit and updates as soon
  as you are online. `/api` calls are never cached (`lib/sw-policy.js`).
- Keyless images: Pollinations `flux` then `turbo`, tried in turn (`keylessImageUrls`).
- OpenRouter: the server's key is used only for `:free` models and the free router (`lib/free-models.js`). The
  chat route `api/chat.js` previously forwarded any model with the owner's key, which let anyone bill premium models
  to the owner. It now refuses them with a 403 before anything is sent. `OPENROUTER_MODELS` can add specific ids.
- Lightweight local models in the picker: Qwen3 4B, Qwen3 1.7B, Llama 3.2 3B, Llama 3.2 1B, Qwen3 0.6B and SmolLM2 360M
  (`LITE_CHOICES` in `lib/local-llm.js`). Each is matched to an exact WebLLM model ID at load time. If the pinned WebLLM
  version lacks one, the user is told to pick another model instead of a wrong one being loaded.
- Local AI panel: a sidebar button opens the list of lightweight models, showing whether each is downloaded,
  with Download and Delete. Delete uses WebLLM's own cache removal and unloads the model first if it is running.
- WebLLM is pinned to 0.2.83 (the previous 0.2.79 pin was out of date). Errors from local models now begin
  "On this device:" and name the actual failure.
- Local model limits: WebLLM builds have a 4K-token context window, which must also hold the reply. Each request is
  now fitted to that window (`fitLocalContext`): the system prompt and newest messages are kept, the oldest are dropped,
  and the user is told when that happens. Replies are capped at 1,024 tokens.
- Coding: the browser list now starts with Qwen2.5 Coder 7B and 3B (verified WebLLM IDs). All browser builds have a
  4K window, so they suit single functions and short fixes. Larger coding work is directed to a PC server
  (Ollama or LM Studio, with a larger context) through Settings → Local models, which already exists.
- On this computer: the Local AI panel manages Ollama on the user's PC through its local API (`lib/ollama.js`):
  it lists installed models, downloads the picks with a progress percentage, deletes them, and refreshes the model
  picker. The page calls localhost directly, since a cloud server cannot reach the user's machine.
- Not verified here: Ollama's API field names (`model` vs `name` in pull and delete; both are sent) and browser
  access rules. Chrome may block a secure page from calling localhost, and Ollama must allow the site through
  OLLAMA_ORIGINS. The panel shows these steps when the server cannot be reached.
- Start-up check: `tests/page-load.test.js` runs the whole page in a DOM simulator with no network, and fails if the page
  script throws or the model picker does not build. It caught a bug where the Local AI panel's markup sat below the main
  script, so its listeners stopped the script and hid Auto. The panel now comes before the script, and its listeners
  are null-safe.
- Degraded mode: if `/harness.browser.js` fails to load, the page installs safe stand-ins for the helper modules
  and shows a warning. Memory and chess pause, while the model list, chat and the rest of the page keep working. Before
  this, a missing bundle stopped the whole page script, leaving only Auto in the model list.
- The helper code now lives inside index.html (`<script id="kepler-harness">`), so the page needs no second file.
  Run `npm run build` after editing lib/ (it rebuilds the bundle and copies it in). A test fails if the copy is stale.
- The Local AI panel explains why models are unavailable: no WebGPU, or the engine library could not download.
- Routing fix: the chat sent a local model to the local streamer only when its ID was one of the two original Qwen
  Coder entries. The auto and lightweight IDs fell through to the OpenRouter route, so local models never ran. Every
  `webllm:` ID now goes to the local streamer, and a test guards it.
- Verified: WebLLM 0.2.83 exports every function the page calls, and all ten picker model IDs exist in it.
- Not yet tested: the page in a real browser. The integration tests cover the logic, not the layout or the event wiring.

## Function budget
Ten of twelve functions are in use. Two are free. See README for the table.

If a deployment reports more than 12 functions, the usual cause is old files left in the repo. Delete the `api/auth/` folder, or rely on `.vercelignore`, which excludes the six retired sign-in files by name.
