// Translates Anthropic Messages API stream events into the OpenAI-style chunks Kepler reads.
//
// Channel rules (the fix for thinking/text contamination):
//   text_delta      -> choices[0].delta.content            (visible reply)
//   thinking_delta  -> choices[0].delta.reasoning_content  (kept out of the reply; the UI shows it as reasoning)
//   signature / json deltas, pings and redacted thinking are dropped.
//
// Stream integrity: a stream that ends without message_stop is reported as an error, so the UI can tell an
// interrupted reply from a finished one.

export function createAnthropicTranslator() {
  let finished = false;
  let stopReason = null;
  let failed = false;

  /* Takes one parsed SSE event ({ event, data }) and returns the chunks to send on. */
  function onSse(sse) {
    let ev;
    try { ev = JSON.parse(sse.data); } catch { return []; }
    const type = ev?.type || sse.event;
    switch (type) {
      case 'content_block_delta': {
        const d = ev.delta || {};
        if (d.type === 'text_delta' && d.text) return [{ choices: [{ delta: { content: d.text } }] }];
        if (d.type === 'thinking_delta' && d.thinking) return [{ choices: [{ delta: { reasoning_content: d.thinking } }] }];
        return [];
      }
      case 'message_delta':
        if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
        return [];
      case 'message_stop':
        finished = true;
        return [{ choices: [{ delta: {}, finish_reason: stopReason === 'max_tokens' ? 'length' : 'stop' }] }];
      case 'error':
        failed = true;
        return [{ error: { message: ev.error?.message || 'Anthropic error' } }];
      default:
        return [];
    }
  }

  /* Call once when the upstream body is exhausted. */
  function finish() {
    if (finished || failed) return [];
    failed = true;
    return [{ error: { message: 'The Claude reply was cut off before it finished. Please try again.' } }];
  }

  return { onSse, finish, get finished() { return finished; } };
}
