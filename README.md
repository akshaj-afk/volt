# Volt / Kepler

Kepler is MANEX Labs' chat assistant. The page is a single `index.html`; the server side is a set of Vercel
serverless functions in `api/`, with shared logic in `lib/`.

## Serverless function budget

Each file in `api/` is one serverless function. The plan allows **12**, and `tests/routes.test.js` fails the
build if the project goes over.

| Function | Serves |
|---|---|
| `api/auth.js` | sign-in: `send-code`, `verify`, `signout`, `github`, `github/callback` (rewritten in `vercel.json`) |
| `api/data.js` | account sync (`GET`/`PUT /api/data`) |
| `api/providers.js` | keyed model providers (OpenRouter, Cerebras, Groq, Gemini, Mistral, and others) |
| `api/llmhub.js` | keyless providers and Kilo |
| `api/news.js` | web search, page reading, Pollinations and LLM7 proxies |
| `api/pollinations_chat.js` | Pollinations chat, images and video; Open API |
| `api/cation.js` | Cation chat |
| `api/chat.js` | OpenRouter pass-through |
| `api/anthropic.js` | Anthropic Messages API proxy (server-held key or `x-anthropic-key`) |
| `api/voice.js` | speech-to-text, text-to-speech and voice chat |

Public URLs did not change. The five sign-in paths are rewritten in `vercel.json` to `api/auth.js?action=…`.

## Harness modules (`lib/`)

| Module | Responsibility |
|---|---|
| `sse.js` | Incremental SSE parser: chunk boundaries, CRLF/CR endings, unterminated final events |
| `anthropic-stream.js` | Anthropic events to Kepler chunks. Thinking goes to `reasoning_content`, never to the reply. Interrupted streams are reported as errors |
| `chess-state.js` | Chess game state owned by the app. Uses `chess.js` as the rules engine. Turn ownership and revisions are enforced in code. Migrates legacy `[volt-state]` text only when a legal FEN can be recovered |
| `memory.js` | Structured memory records: validation, deduplication, supersession on conflicting values, relevance-based retrieval, legacy import, and two-way sync with `prefs.memory` |
| `patch.js` | SEARCH/REPLACE edits: exact-once matching, ambiguity and staleness rejected, all-or-nothing application, CRLF preserved |
| `agent-runtime.js` | Bounded tool runtime: validated arguments, step limits, timeouts, confirmation for risky tools, cancellation, and a check that success claims have tool evidence |
| `errors.js` | One error shape for provider proxies: message, code, retryable, provider |
| `harness/browser.js` → `harness.browser.js` | Browser bundle of `memory.js` and `chess-state.js`, loaded by `index.html`. Rebuild with `npm run build:browser` |
| `format.js` | Display helpers: chemical formulas get subscripts and superscripts, and hidden `[volt-…]` markers are removed before rendering |
| `store.js`, `auth.js`, `github-session.js`, `email-template.js` | Storage, sessions and email, unchanged |

## Tests

After changing anything in `lib/`, run `npm run build:browser` and commit `harness.browser.js`. The tests fail if it is stale.

```
npm install
npm test
```

The suite uses Node's built-in test runner (no extra test dependency). It covers the SSE parser, the Anthropic
translator and handler (including a multi-byte character split across chunks and an interrupted upstream),
chess state transitions and position checks, memory rules and sync, the page's own chess and memory functions, patch application, and the deployment structure (function count, every
handler loading, and every endpoint the page calls still being served), agent tool execution, and provider failover
against a mocked upstream. GitHub Actions runs it on every push.

## Image providers

**Best text in images, free:** run Qwen-Image on a GPU you control and point the app at it. `tools/qwen-image-server.py`
is a reference server. Set `IMAGE_SERVER_URL` and `IMAGE_SERVER_TOKEN`, and this provider is tried first. It needs
an NVIDIA GPU (about 24 GB VRAM, or CPU offload, which is slower), and the server must be reachable over HTTPS.
The server script has not been run against a live GPU yet.

Pictures are tried in this order. A provider is used only when its variables are set, and keys stay on the server.

0. Your own image server: `IMAGE_SERVER_URL` (optional `IMAGE_SERVER_TOKEN`)
1. Pollinations (`POLLINATIONS_API_KEY`), through `/api/pollinations_chat?op=image`
2. Hugging Face, FLUX.1 schnell: `HF_TOKEN`
3. Together AI, FLUX.1 schnell: `TOGETHER_API_KEY` (optional `TOGETHER_IMAGE_MODEL`)
4. OpenAI, gpt-image-1: `OPENAI_API_KEY`
5. Google Gemini image model: `GEMINI_API_KEY` (optional `GEMINI_IMAGE_MODEL`)
6. Cloudflare Workers AI, FLUX.1 schnell: `CF_ACCOUNT_ID` and `CF_IMAGE_TOKEN`
7. Open API (`OPENAPI_TOKEN`), Puter (signed-in users only), then Pollinations without a key

Each provider's free allowance and pricing change, so check them before relying on one. A paid key that is set will be used.
Google's Gemini API free tier does not include image generation models, so `GEMINI_API_KEY` will only work with billing enabled.

## Environment variables

Unchanged from before. Keys stay on the server. The main ones are `DATABASE_URL`, `AUTH_SECRET`, `SESSION_SECRET`,
`BREVO_API_KEY`, `EMAIL_FROM`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `APP_URL`, and the per-provider
`*_API_KEY` / `*_KEYS` variables read by `api/providers.js`, `api/voice.js`, `api/cation.js` and `api/llmhub.js`.
