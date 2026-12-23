// The rule for which OpenRouter models the server will call with the owner's key. Shared by every route that
// uses that key, so the rule cannot drift between them.

/* OpenRouter's free models end in ":free", plus the free router. OPENROUTER_MODELS may add ids the owner has checked. */
export function isAllowedOpenRouterModel(id, extraList = '') {
  const model = String(id || '').trim();
  if (!model) return false;
  if (model === 'openrouter/free' || /:free$/i.test(model)) return true;
  return String(extraList || '').split(',').map(s => s.trim()).filter(Boolean).includes(model);
}

/* Reads the model from a request body and says whether it may be sent. Returns { ok, model, reason }. */
export function checkOpenRouterBody(rawBody, extraList = '') {
  let body;
  try { body = JSON.parse(rawBody); } catch { return { ok: false, reason: 'The request is not valid JSON.' }; }
  const model = body && body.model;
  if (!isAllowedOpenRouterModel(model, extraList)) {
    return { ok: false, model, reason: `${model || 'This model'} is not a free model, so the server will not send it with the owner's key.` };
  }
  return { ok: true, model, body };
}
