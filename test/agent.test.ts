import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { withAbort } from "../src/abort.js";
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

test("systemPrompt prepends a system message before the user input", async () => {
  const model = new ScriptedModel([
    ({ messages }) => {
      assert.deepEqual(messages, [
        { role: "system", content: "You are a concise math assistant." },
        { role: "user", content: "what is 12*7?" },
      ]);
      return { content: "84" };
    },
  ]);
  const result = await runAgent({
    model,
    tools: [calculator],
    systemPrompt: "You are a concise math assistant.",
    input: "what is 12*7?",
  });
  assert.equal(result.output, "84");
  assert.equal(result.stopReason, "final");
});

test("withAbort attaches a catch handler to losing operations to prevent unhandledRejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const controller = new AbortController();
    const promise = withAbort(async () => {
      await delay(30);
      throw new Error("late operation rejection");
    }, controller.signal);
    controller.abort(new Error("cancelled"));
    await assert.rejects(promise, /cancelled/);
    await delay(50);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("tracks token usage on model_call events and AgentResult.usage, enforcing maxTokens", async () => {
  const okModel = new ScriptedModel([
    { content: "", toolCalls: [call()], usage: { inputTokens: 40, outputTokens: 15 } },
    { content: "84", usage: { inputTokens: 30, outputTokens: 15 } },
  ]);
  const ok = await runAgent({ model: okModel, tools: [calculator], input: "12*7", maxTokens: 100 });
  assert.equal(ok.stopReason, "final");
  assert.equal(ok.output, "84");
  assert.deepEqual(ok.usage, { inputTokens: 70, outputTokens: 30, totalTokens: 100 });
  const modelEvents = ok.trace.filter(event => event.type === "model_call");
  assert.deepEqual(modelEvents.map(event => event.usage), [
    { inputTokens: 40, outputTokens: 15 },
    { inputTokens: 30, outputTokens: 15 },
  ]);

  let toolExecuted = false;
  const guardedTool = defineTool({
    name: "guarded", description: "test", schema: z.object({}),
    execute: () => { toolExecuted = true; return { ok: true }; },
  });
  const overBudgetModel = new ScriptedModel([
    { content: "", toolCalls: [call("guarded", {})], usage: { inputTokens: 80, outputTokens: 20 } },
    { content: "unreachable" },
  ]);
  const stopped = await runAgent({ model: overBudgetModel, tools: [guardedTool], input: "go", maxTokens: 100 });
  assert.equal(stopped.stopReason, "max_tokens");
  assert.equal(stopped.output, "");
  assert.equal(toolExecuted, false);
  assert.deepEqual(stopped.usage, { inputTokens: 80, outputTokens: 20, totalTokens: 100 });
  assert.deepEqual(stopped.trace.at(-1), { type: "stopped", step: 1, durationMs: 0, reason: "max_tokens" });

  for (const maxTokens of [0, -10, 1.5, NaN]) {
    await assert.rejects(runAgent({ model: new ScriptedModel([]), tools: [], input: "hi", maxTokens }), /maxTokens/);
  }
});

test("beforeToolCall approves allowed calls and feeds denials back as tool_error observations", async () => {
  let executed = 0;
  const sensitive = defineTool({
    name: "send_email",
    description: "Send an email",
    schema: z.object({ to: z.string() }),
    execute: ({ to }) => { executed++; return { sentTo: to }; },
  });

  const model = new ScriptedModel([
    response(call("send_email", { to: "ceo@example.com" }, "c1")),
    ({ messages }) => {
      const last = messages.at(-1);
      assert.equal(last?.role, "tool");
      assert.deepEqual(JSON.parse(last!.content), { error: "Tool call denied: External emails require approval" });
      return response(call("send_email", { to: "team@internal.local" }, "c2"));
    },
    { content: "Sent to internal team instead." },
  ]);

  const result = await runAgent({
    model,
    tools: [sensitive],
    input: "Email update",
    beforeToolCall: async toolCall => {
      const parsed = JSON.parse(toolCall.arguments) as { to?: string };
      if (parsed.to?.endsWith("@internal.local")) return { allow: true };
      return { allow: false, reason: "External emails require approval" };
    },
  });

  assert.equal(result.stopReason, "final");
  assert.equal(result.output, "Sent to internal team instead.");
  assert.equal(executed, 1);
  const errors = result.trace.filter(event => event.type === "tool_error");
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.error, /External emails require approval/);
  assert.equal(result.trace.filter(event => event.type === "tool_result").length, 1);
});
