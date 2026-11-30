import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenAIModel } from "../src/models/openai.js";
import { ScriptedModel } from "../src/models/scripted.js";

test("scripted model fails clearly when its script is exhausted", async () => {
  const model = new ScriptedModel([]);
  await assert.rejects(model.complete({ messages: [], tools: [] }), /exhausted/);
});

test("OpenAI adapter maps function calls and results with a mocked fetch, no network", async t => {
  const oldKey = process.env.OPENAI_API_KEY;
  const oldModel = process.env.OPENAI_MODEL;
  delete process.env.OPENAI_API_KEY;
  const model = new OpenAIModel(); // Construction must work without a key.
  process.env.OPENAI_API_KEY = "test-only-key";
  process.env.OPENAI_MODEL = "test-model";
  t.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = oldModel;
  });
  const bodies: Record<string, unknown>[] = [];
  const responses = [
    { finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [
      { id: "c1", type: "function", function: { name: "calculator", arguments: '{"expression":"12*7"}' } },
    ] } },
    { finish_reason: "stop", message: { role: "assistant", content: "84" } },
    { finish_reason: "length", message: { role: "assistant", content: "cut off" } },
  ];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    bodies.push(await request.json() as Record<string, unknown>);
    return new Response(JSON.stringify({ choices: [responses.shift()] }), { headers: { "content-type": "application/json" } });
  });
  const first = await model.complete({
    messages: [{ role: "user", content: "12*7?" }],
    tools: [{ name: "calculator", description: "Arithmetic", parameters: { type: "object" } }],
  });
  assert.deepEqual(first, { content: "", toolCalls: [{ id: "c1", name: "calculator", arguments: '{"expression":"12*7"}' }] });
  assert.equal(bodies[0]?.model, "test-model");
  assert.deepEqual(bodies[0]?.tools, [{ type: "function", function: {
    name: "calculator", description: "Arithmetic", parameters: { type: "object" }, strict: false,
  } }]);
  const second = await model.complete({ messages: [
    { role: "user", content: "12*7?" }, { role: "assistant", ...first },
    { role: "tool", toolCallId: "c1", name: "calculator", content: '{"result":{"value":84}}' },
  ], tools: [] });
  assert.equal(second.content, "84");
  assert.deepEqual(bodies[1]?.messages, [
    { role: "user", content: "12*7?" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "calculator", arguments: '{"expression":"12*7"}' } }] },
    { role: "tool", tool_call_id: "c1", content: '{"result":{"value":84}}' },
  ]);
  await assert.rejects(model.complete({ messages: [], tools: [] }), /ended with length/);
});

test("OpenAI adapter defaults to gpt-4.1-mini, maps system messages, and returns usage", async t => {
  const oldKey = process.env.OPENAI_API_KEY;
  const oldModel = process.env.OPENAI_MODEL;
  process.env.OPENAI_API_KEY = "test-only-key";
  delete process.env.OPENAI_MODEL;
  t.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = oldModel;
  });

  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    bodies.push(await request.json() as Record<string, unknown>);
    return new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "84" } }],
      usage: { prompt_tokens: 25, completion_tokens: 4, total_tokens: 29 },
    }), { headers: { "content-type": "application/json" } });
  });

  const model = new OpenAIModel();
  const result = await model.complete({
    messages: [
      { role: "system", content: "Be terse." },
      { role: "user", content: "12*7?" },
    ],
    tools: [],
  });
  assert.equal(bodies[0]?.model, "gpt-4.1-mini");
  assert.deepEqual(bodies[0]?.messages, [
    { role: "system", content: "Be terse." },
    { role: "user", content: "12*7?" },
  ]);
  assert.deepEqual(result, { content: "84", usage: { inputTokens: 25, outputTokens: 4 } });
});
