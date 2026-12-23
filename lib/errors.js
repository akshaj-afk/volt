// One error shape for every provider proxy:
//   { error: { message, code, retryable, provider? } }
// `code` says what kind of failure it was, and `retryable` says whether trying again (or another provider) might work.
// The page already reads error.message and error.code, and still accepts plain strings from older routes.

export function classifyStatus(status) {
  if (status === 400) return { code: 'bad_request', retryable: false };
  if (status === 401 || status === 403) return { code: 'auth', retryable: false };
  if (status === 402) return { code: 'quota', retryable: false };
  if (status === 404) return { code: 'not_found', retryable: false };
  if (status === 408 || status === 429) return { code: 'rate_limited', retryable: true };
  if (status === 0) return { code: 'network', retryable: true };
  if (status >= 500) return { code: 'upstream', retryable: true };
  return { code: 'unknown', retryable: false };
}

export function providerError({ message, status = 0, provider, code, retryable }) {
  const c = classifyStatus(status);
  return {
    error: {
      message: String(message || 'The provider did not answer.'),
      code: code || c.code,
      retryable: typeof retryable === 'boolean' ? retryable : c.retryable,
      ...(provider ? { provider } : {})
    }
  };
}

/* Sends an error response with the standard body. */
export function sendError(res, status, opts) {
  return res.status(status).json(providerError({ ...opts, status }));
}
