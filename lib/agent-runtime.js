// A bounded tool runtime for agent turns.
//
// The model proposes tool calls; this runtime decides whether they run. Every tool declares a schema, a timeout
// and a permission. Arguments are validated before anything executes. Each run is bounded by a step limit and
// can be cancelled. A tool result is only reported as success when the tool actually returned one.
//
// The model is passed in as a function, so the loop can be tested without a network:
//   model(messages, toolSpecs) -> { text, toolCalls: [{ id, name, arguments }] }

/* ---------- Tool definitions and argument validation ---------- */

export function defineTool(def) {
  if (!def || typeof def.name !== 'string' || !/^[a-zA-Z][\w-]{0,63}$/.test(def.name)) throw new Error('A tool needs a name using letters, digits, _ or -.');
  if (typeof def.run !== 'function') throw new Error(`Tool ${def.name} needs a run function.`);
  if (!def.parameters || def.parameters.type !== 'object') throw new Error(`Tool ${def.name} needs an object parameters schema.`);
  const permission = def.permission || 'none';
  if (!['none', 'confirm'].includes(permission)) throw new Error(`Tool ${def.name} has an unknown permission.`);
  return {
    name: def.name,
    description: String(def.description || ''),
    parameters: def.parameters,
    run: def.run,
    permission,
    timeoutMs: Math.min(Math.max(Number(def.timeoutMs) || 10000, 100), 120000)
  };
}

/* Validates arguments against the subset of JSON Schema the tools use. Returns a list of problems (empty if valid). */
export function validateArgs(schema, value, path = 'arguments') {
  const problems = [];
  const type = schema.type;
  const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (type === 'integer') {
    if (!Number.isInteger(value)) return [`${path} must be an integer`];
  } else if (type && type !== actual) {
    return [`${path} must be ${type}`];
  }
  if (schema.enum && !schema.enum.includes(value)) problems.push(`${path} must be one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) problems.push(`${path} is too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) problems.push(`${path} is too long`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${path} is below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${path} is above ${schema.maximum}`);
  }
  if (type === 'object') {
    const props = schema.properties || {};
    for (const key of schema.required || []) {
      if (!(key in value)) problems.push(`${path}.${key} is required`);
    }
    for (const key of Object.keys(value)) {
      if (props[key]) problems.push(...validateArgs(props[key], value[key], `${path}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${path}.${key} is not allowed`);
    }
  }
  if (type === 'array' && schema.items) {
    value.forEach((v, i) => problems.push(...validateArgs(schema.items, v, `${path}[${i}]`)));
  }
  return problems;
}

/* The shape sent to the model for each tool. */
export function toolSpecs(tools) {
  return tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters }));
}

/* ---------- Execution ---------- */

function withTimeout(promise, ms, signal) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'timeout' })), ms);
  });
  const aborted = new Promise((_, reject) => {
    if (!signal) return;
    const onAbort = () => reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, timeout, aborted]).finally(() => clearTimeout(timer));
}

async function runOne(call, tools, { approve, signal }) {
  const tool = tools.find(t => t.name === call.name);
  if (!tool) return { id: call.id, name: call.name, ok: false, code: 'unknown_tool', error: `There is no tool named ${call.name}.` };
  let args = call.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args || '{}'); } catch { return { id: call.id, name: tool.name, ok: false, code: 'bad_arguments', error: 'The arguments were not valid JSON.' }; }
  }
  const problems = validateArgs(tool.parameters, args ?? {});
  if (problems.length) return { id: call.id, name: tool.name, ok: false, code: 'bad_arguments', error: problems.join('; ') };
  if (tool.permission === 'confirm') {
    const allowed = approve ? await approve({ name: tool.name, arguments: args }) : false;
    if (!allowed) return { id: call.id, name: tool.name, ok: false, code: 'denied', error: 'The user did not approve this action.' };
  }
  try {
    const value = await withTimeout(Promise.resolve().then(() => tool.run(args, { signal })), tool.timeoutMs, signal);
    return { id: call.id, name: tool.name, ok: true, value };
  } catch (err) {
    return { id: call.id, name: tool.name, ok: false, code: err?.code || 'failed', error: String(err?.message || 'The tool failed.') };
  }
}

/*
 * Runs the model and its tools until the model answers without calling a tool, the step limit is reached,
 * or the run is cancelled. Returns { status, text, steps, results } where status is one of
 * 'done', 'step_limit', 'cancelled' or 'model_error'.
 */
export async function runAgent({ model, messages, tools, maxSteps = 6, approve, signal } = {}) {
  const log = [...messages];
  const results = [];
  const specs = toolSpecs(tools);
  for (let step = 1; step <= maxSteps; step++) {
    if (signal?.aborted) return { status: 'cancelled', text: '', steps: step - 1, results };
    let turn;
    try {
      turn = await model(log, specs, { signal });
    } catch (err) {
      return { status: err?.name === 'AbortError' ? 'cancelled' : 'model_error', text: '', steps: step, results, error: String(err?.message || err) };
    }
    const calls = Array.isArray(turn?.toolCalls) ? turn.toolCalls : [];
    if (!calls.length) return { status: 'done', text: String(turn?.text || ''), steps: step, results };

    log.push({ role: 'assistant', content: turn.text || '', tool_calls: calls });
    for (const call of calls) {
      const r = await runOne(call, tools, { approve, signal });
      results.push(r);
      log.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(r.ok ? { ok: true, value: r.value } : { ok: false, error: r.error }) });
    }
  }
  return { status: 'step_limit', text: '', steps: maxSteps, results };
}

/* ---------- Honest completion ---------- */

const SUCCESS_CLAIM = /\b(saved|created|sent|deleted|updated|installed|deployed|ran|passed|all tests pass(?:ed)?|build (?:succeeded|passed)|applied)\b/gi;

/*
 * Checks a final answer against the tool results. If the answer says something was done, the answer must be
 * backed by at least one successful tool result. Returns { ok, unverified } where unverified lists the claims
 * with no evidence. This is a guard against overclaiming, not a full fact check.
 */
export function checkClaims(text, results) {
  const claims = [...new Set((String(text || '').match(SUCCESS_CLAIM) || []).map(s => s.toLowerCase()))];
  if (!claims.length) return { ok: true, unverified: [] };
  const anySuccess = (results || []).some(r => r.ok);
  return anySuccess ? { ok: true, unverified: [] } : { ok: false, unverified: claims };
}
