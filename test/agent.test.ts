import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { runAgent } from "../src/agent.js";
import type { ModelResponse, ToolCall } from "../src/model.js";
import { ScriptedModel } from "../src/models/scripted.js";
import { defineTool } from "../src/tool.js";
import { calculator } from "../src/tools/calculator.js";
import type { TraceEvent } from "../src/trace.js";

const call = (name = "calculator", args: unknown = { expression: "12*7" }, id = "c1"): ToolCall => ({
  id, name, arguments: JSON.stringify(args),
});
const response = (...toolCalls: ToolCall[]): ModelResponse => ({ content: "", toolCalls });
const run = (model: ScriptedModel) => runAgent({ model, tools: [calculator], input: "what is 12*7?" });

test("returns final text without using tools", async () => {
  const result = await run(new ScriptedModel([{ content: "Hello" }]));
  assert.equal(result.output, "Hello");
  assert.equal(result.stopReason, "final");
  assert.equal(result.steps, 1);
});

test("executes a batch of tools and feeds correlated results and definitions back", async () => {
  const model = new ScriptedModel([
    response(call(), call("calculator", { expression: "2+3" }, "c2")),
    ({ messages, tools }) => {
      assert.deepEqual(messages.map(m => m.role), ["user", "assistant", "tool", "tool"]);
      assert.deepEqual(messages[2], { role: "tool", name: "calculator", toolCallId: "c1", content: '{"result":{"value":84}}' });
      assert.deepEqual(messages[3], { role: "tool", name: "calculator", toolCallId: "c2", content: '{"result":{"value":5}}' });
      assert.equal(tools[0]?.parameters.type, "object");
      assert.deepEqual(tools[0]?.parameters.required, ["expression"]);
      return { content: "84 and 5" };
    },
  ]);
  const result = await run(model);
  assert.equal(result.output, "84 and 5");
  assert.equal(result.steps, 2);
  assert.equal(model.calls[0]?.messages.length, 1, "history snapshots must not change later");
});

for (const [label, badCall, expectedError] of [
  ["invalid arguments", call("calculator", { expression: 12 }), /expression/],
  ["unknown tool", call("toString"), /Unknown tool: toString/],
  ["malformed JSON", { ...call(), arguments: "{" }, /JSON|property/i],
  ["execution error", call("calculator", { expression: "1/0" }), /Division by zero/],
] as const) {
  test(`${label} becomes a tool error; the model can retry and recover`, async () => {
    const model = new ScriptedModel([
      response(badCall),
      ({ messages }) => {
        const last = messages.at(-1);
        assert.equal(last?.role, "tool");
        const error = JSON.parse(last!.content) as { error: string };
        assert.match(error.error, expectedError);
        return response(call());
      },
      { content: "84" },
    ]);
    const result = await run(model);
    assert.equal(result.output, "84");
    assert.equal(result.steps, 3);
    assert.equal(result.trace.filter(e => e.type === "tool_error").length, 1);
    assert.equal(result.trace.filter(e => e.type === "tool_result").length, 1);
  });
}

test("maxSteps bounds model calls and never treats intermediate text as final", async () => {
  const model = new ScriptedModel([{ content: "Working...", toolCalls: [call()] }, { content: "unreachable" }]);
  const result = await runAgent({ model, tools: [calculator], input: "calculate", maxSteps: 1 });
  assert.equal(result.stopReason, "max_steps");
  assert.equal(result.output, "");
  assert.equal(result.steps, 1);
  assert.equal(model.calls.length, 1);
  assert.deepEqual(result.trace.at(-1), { type: "stopped", step: 1, durationMs: 0, reason: "max_steps" });
});

test("default maxSteps is eight", async () => {
  const model = new ScriptedModel(Array.from({ length: 9 }, () => response(call())));
  const result = await run(model);
  assert.equal(result.stopReason, "max_steps");
  assert.equal(result.steps, 8);
  assert.equal(model.calls.length, 8);
});

test("a pre-aborted signal skips the model", async () => {
  const model = new ScriptedModel([]);
  const result = await runAgent({ model, tools: [], input: "hi", signal: AbortSignal.abort() });
  assert.equal(result.stopReason, "aborted");
  assert.equal(result.steps, 0);
  assert.equal(model.calls.length, 0);
});

test("abort stops waiting on a model that ignores its signal", { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const model = new ScriptedModel([() => {
    queueMicrotask(() => controller.abort());
    return new Promise<never>(() => {});
  }]);
  const result = await runAgent({ model, tools: [], input: "hi", signal: controller.signal });
  assert.equal(result.stopReason, "aborted");
  assert.equal(result.steps, 1);
  assert.deepEqual(result.trace.map(e => e.type), ["model_call", "stopped"]);
});

test("abort interrupts a tool and prevents remaining tools from starting", { timeout: 1000 }, async () => {
  const controller = new AbortController();
  let executions = 0;
  const waiting = defineTool({
    name: "waiting", description: "test", schema: z.object({}),
    execute: (_, { signal }) => {
      assert.equal(signal, controller.signal);
      executions++;
      queueMicrotask(() => controller.abort());
      return new Promise<never>(() => {});
    },
  });
  const result = await runAgent({
    model: new ScriptedModel([response(call("waiting", {}), call("waiting", {}, "c2"))]),
    tools: [waiting], input: "wait", signal: controller.signal,
  });
  assert.equal(result.stopReason, "aborted");
  assert.equal(executions, 1);
  assert.equal(result.trace.at(-1)?.type, "stopped");
});

test("trace is serializable, streams in order and has a deterministic shape", async () => {
  const streamed: TraceEvent[] = [];
  const result = await runAgent({
    model: new ScriptedModel([response(call()), { content: "84" }]),
    tools: [calculator], input: "12*7", onEvent: event => streamed.push(event),
  });
  assert.deepEqual(streamed, result.trace);
  assert.deepEqual(JSON.parse(JSON.stringify(result.trace)), result.trace);
  for (const event of result.trace) assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
  assert.deepEqual(result.trace.map(({ durationMs: _, ...event }) => event), [
    { type: "model_call", step: 1 },
    { type: "tool_call", step: 1, call: call() },
    { type: "tool_result", step: 1, call: call(), result: { value: 84 } },
    { type: "model_call", step: 2 },
    { type: "final", step: 2, output: "84" },
  ]);
});

test("invalid configuration fails before calling the model", async () => {
  const model = new ScriptedModel([]);
  for (const maxSteps of [0, -1, 1.5, NaN, Infinity]) {
    await assert.rejects(runAgent({ model, tools: [], input: "hi", maxSteps }), /positive integer/);
  }
  await assert.rejects(runAgent({ model, tools: [calculator, calculator], input: "hi" }), /unique/);
  assert.equal(model.calls.length, 0);
});

test("transport errors reject the run and still emit timing", async () => {
  const events: TraceEvent[] = [];
  const model = new ScriptedModel([() => { throw new Error("transport unavailable"); }]);
  await assert.rejects(runAgent({ model, tools: [], input: "hi", onEvent: e => events.push(e) }), /transport unavailable/);
  assert.equal(events[0]?.type, "model_call");
});

test("non-JSON tool output is fed back as an error", async () => {
  const invalid = defineTool({
    name: "invalid", description: "test", schema: z.object({}), execute: () => ({ value: Infinity }),
  });
  const result = await runAgent({
    model: new ScriptedModel([response(call("invalid", {})), { content: "recovered" }]),
    tools: [invalid], input: "hi",
  });
  assert.equal(result.trace[2]?.type, "tool_error");
  assert.equal(result.output, "recovered");
});
