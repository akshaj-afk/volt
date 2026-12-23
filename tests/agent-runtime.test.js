import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineTool, validateArgs, runAgent, checkClaims } from '../lib/agent-runtime.js';

const addTool = defineTool({
  name: 'add',
  description: 'adds two integers',
  parameters: { type: 'object', required: ['a', 'b'], additionalProperties: false,
    properties: { a: { type: 'integer' }, b: { type: 'integer' } } },
  run: ({ a, b }) => a + b
});

/* A scripted model: each call returns the next scripted turn. */
const scripted = turns => {
  let i = 0;
  return async () => turns[Math.min(i++, turns.length - 1)];
};

test('arguments are checked against the schema before the tool runs', () => {
  assert.deepEqual(validateArgs(addTool.parameters, { a: 1, b: 2 }), []);
  assert.match(validateArgs(addTool.parameters, { a: 1 }).join(), /b is required/);
  assert.match(validateArgs(addTool.parameters, { a: 1.5, b: 2 }).join(), /integer/);
  assert.match(validateArgs(addTool.parameters, { a: 1, b: 2, c: 3 }).join(), /not allowed/);
});

test('a tool call runs, its result goes back to the model, and the loop finishes', async () => {
  const model = scripted([
    { text: '', toolCalls: [{ id: 'c1', name: 'add', arguments: { a: 2, b: 3 } }] },
    { text: 'The sum is 5.', toolCalls: [] }
  ]);
  const r = await runAgent({ model, messages: [{ role: 'user', content: 'add 2 and 3' }], tools: [addTool] });
  assert.equal(r.status, 'done');
  assert.equal(r.text, 'The sum is 5.');
  assert.equal(r.results[0].value, 5);
});

test('invalid arguments are returned to the model as an error, not executed', async () => {
  let ran = false;
  const tool = defineTool({ ...addTool, run: () => { ran = true; return 0; } });
  const model = scripted([
    { text: '', toolCalls: [{ id: 'c1', name: 'add', arguments: { a: 'x', b: 2 } }] },
    { text: 'done', toolCalls: [] }
  ]);
  const r = await runAgent({ model, messages: [], tools: [tool] });
  assert.equal(ran, false);
  assert.equal(r.results[0].code, 'bad_arguments');
});

test('an unknown tool name is refused', async () => {
  const model = scripted([{ text: '', toolCalls: [{ id: 'c1', name: 'delete_everything', arguments: {} }] }, { text: 'ok', toolCalls: [] }]);
  const r = await runAgent({ model, messages: [], tools: [addTool] });
  assert.equal(r.results[0].code, 'unknown_tool');
});

test('the loop stops at the step limit even if the model keeps calling tools', async () => {
  const model = scripted([{ text: '', toolCalls: [{ id: 'c', name: 'add', arguments: { a: 1, b: 1 } }] }]);
  const r = await runAgent({ model, messages: [], tools: [addTool], maxSteps: 3 });
  assert.equal(r.status, 'step_limit');
  assert.equal(r.results.length, 3);
});

test('a slow tool times out and the failure is reported', async () => {
  const slow = defineTool({ name: 'slow', description: '', timeoutMs: 100, parameters: { type: 'object', properties: {} },
    run: () => new Promise(res => setTimeout(() => res('late'), 1000)) });
  const model = scripted([{ text: '', toolCalls: [{ id: 'c', name: 'slow', arguments: {} }] }, { text: 'gave up', toolCalls: [] }]);
  const r = await runAgent({ model, messages: [], tools: [slow] });
  assert.equal(r.results[0].code, 'timeout');
});

test('a tool that needs confirmation does not run unless the user approves', async () => {
  let runs = 0;
  const risky = defineTool({ name: 'send_email', description: '', permission: 'confirm',
    parameters: { type: 'object', properties: {} }, run: () => { runs++; return 'sent'; } });
  const turns = [{ text: '', toolCalls: [{ id: 'c', name: 'send_email', arguments: {} }] }, { text: 'ok', toolCalls: [] }];
  const denied = await runAgent({ model: scripted(turns), messages: [], tools: [risky], approve: async () => false });
  assert.equal(runs, 0);
  assert.equal(denied.results[0].code, 'denied');
  const approved = await runAgent({ model: scripted(turns), messages: [], tools: [risky], approve: async () => true });
  assert.equal(runs, 1);
  assert.equal(approved.results[0].ok, true);
});

test('cancelling stops the run before the next model call', async () => {
  const ctrl = new AbortController();
  let calls = 0;
  const model = async () => { calls++; ctrl.abort(); return { text: '', toolCalls: [{ id: 'c', name: 'add', arguments: { a: 1, b: 1 } }] }; };
  const r = await runAgent({ model, messages: [], tools: [addTool], signal: ctrl.signal, maxSteps: 5 });
  assert.equal(r.status, 'cancelled');
  assert.equal(calls, 1);
});

test('a model that throws is reported as model_error', async () => {
  const r = await runAgent({ model: async () => { throw new Error('upstream down'); }, messages: [], tools: [] });
  assert.equal(r.status, 'model_error');
  assert.match(r.error, /upstream down/);
});

test('claiming success with no successful tool result is flagged', () => {
  assert.equal(checkClaims('I saved the file and all tests passed.', []).ok, false);
  assert.equal(checkClaims('I saved the file.', [{ ok: true }]).ok, true);
  assert.equal(checkClaims('Here is an explanation.', []).ok, true);
});

test('defineTool rejects a bad definition', () => {
  assert.throws(() => defineTool({ name: 'bad name', run() {}, parameters: { type: 'object' } }));
  assert.throws(() => defineTool({ name: 'ok', run() {}, parameters: { type: 'object' }, permission: 'root' }));
});
