import { z } from "zod";
import { withAbort } from "./abort.js";
import type { JsonValue, Message, Model } from "./model.js";
import type { Tool } from "./tool.js";
import type { StopReason, TraceEvent } from "./trace.js";

export interface AgentOptions {
  model: Model;
  tools: readonly Tool[];
  input: string;
  maxSteps?: number;
  signal?: AbortSignal;
  onEvent?: (event: TraceEvent) => void;
}

export interface AgentResult {
  output: string;
  stopReason: StopReason;
  steps: number;
  trace: TraceEvent[];
}

export async function runAgent({ model, tools, input, maxSteps = 8, signal, onEvent }: AgentOptions): Promise<AgentResult> {
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new Error("maxSteps must be a positive integer");
  const registry = new Map(tools.map(tool => [tool.definition.name, tool]));
  if (registry.size !== tools.length) throw new Error("Tool names must be unique");
  const definitions = tools.map(tool => tool.definition);
  const messages: Message[] = [{ role: "user", content: input }];
  const trace: TraceEvent[] = [];
  let steps = 0;
  const emit = (event: TraceEvent) => { trace.push(event); onEvent?.(event); };
  const stopped = (reason: "max_steps" | "aborted"): AgentResult => {
    emit({ type: "stopped", step: steps, durationMs: 0, reason });
    return { output: "", stopReason: reason, steps, trace };
  };

  while (steps < maxSteps) {
    if (signal?.aborted) return stopped("aborted");
    const step = ++steps;
    const started = performance.now();
    let response;
    try {
      try {
        response = await withAbort(() => model.complete({ messages, tools: definitions, ...(signal ? { signal } : {}) }), signal);
      } finally {
        emit({ type: "model_call", step, durationMs: performance.now() - started });
      }
    } catch (error) {
      if (signal?.aborted) return stopped("aborted");
      throw error; // Transport/auth errors are different from recoverable tool errors.
    }
    if (signal?.aborted) return stopped("aborted");
    messages.push({ role: "assistant", ...response });
    if (!response.toolCalls?.length) {
      emit({ type: "final", step, durationMs: 0, output: response.content });
      return { output: response.content, stopReason: "final", steps, trace };
    }

    for (const call of response.toolCalls) {
      if (signal?.aborted) return stopped("aborted");
      emit({ type: "tool_call", step, durationMs: 0, call });
      const toolStarted = performance.now();
      let outcome: { result: JsonValue } | { error: string };
      try {
        const tool = registry.get(call.name);
        if (!tool) throw new Error(`Unknown tool: ${call.name}`);
        const args: unknown = JSON.parse(call.arguments);
        const result = await withAbort(() => tool.invoke(args, signal ? { signal } : {}), signal);
        // Reject undefined, non-finite numbers, and other non-JSON results at the boundary.
        outcome = { result: z.json().parse(result) };
      } catch (error) {
        if (signal?.aborted) return stopped("aborted");
        outcome = { error: error instanceof Error ? error.message : String(error) };
      }
      if (signal?.aborted) return stopped("aborted");
      const durationMs = performance.now() - toolStarted;
      emit("error" in outcome
        ? { type: "tool_error", step, durationMs, call, error: outcome.error }
        : { type: "tool_result", step, durationMs, call, result: outcome.result });
      messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: JSON.stringify(outcome) });
    }
  }
  return stopped("max_steps");
}
