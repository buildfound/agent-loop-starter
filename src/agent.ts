import { z } from "zod";
import { withAbort } from "./abort.js";
import type { JsonValue, Message, Model, ModelResponse, ToolCall } from "./model.js";
import type { Tool } from "./tool.js";
import type { StopReason, TraceEvent } from "./trace.js";

export type ToolApprovalDecision = { allow: true } | { allow: false; reason: string };

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AgentOptions {
  model: Model;
  tools: readonly Tool[];
  input: string;
  systemPrompt?: string;
  maxSteps?: number;
  maxTokens?: number;
  beforeToolCall?: (call: ToolCall) => ToolApprovalDecision | Promise<ToolApprovalDecision>;
  signal?: AbortSignal;
  onEvent?: (event: TraceEvent) => void;
}

export interface AgentResult {
  output: string;
  stopReason: StopReason;
  steps: number;
  usage: UsageTotals;
  trace: TraceEvent[];
}

export async function runAgent({
  model,
  tools,
  input,
  systemPrompt,
  maxSteps = 8,
  maxTokens,
  beforeToolCall,
  signal,
  onEvent,
}: AgentOptions): Promise<AgentResult> {
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new Error("maxSteps must be a positive integer");
  if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1)) {
    throw new Error("maxTokens must be a positive integer");
  }
  const registry = new Map(tools.map(tool => [tool.definition.name, tool]));
  if (registry.size !== tools.length) throw new Error("Tool names must be unique");
  const definitions = tools.map(tool => tool.definition);
  const messages: Message[] = [
    ...(systemPrompt !== undefined && systemPrompt.length > 0 ? [{ role: "system" as const, content: systemPrompt }] : []),
    { role: "user", content: input },
  ];
  const trace: TraceEvent[] = [];
  const usage: UsageTotals = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  let steps = 0;
  const emit = (event: TraceEvent) => { trace.push(event); onEvent?.(event); };
  const snapshotUsage = (): UsageTotals => ({ ...usage });
  const stopped = (reason: Exclude<StopReason, "final">): AgentResult => {
    emit({ type: "stopped", step: steps, durationMs: 0, reason });
    return { output: "", stopReason: reason, steps, usage: snapshotUsage(), trace };
  };

  while (steps < maxSteps) {
    if (signal?.aborted) return stopped("aborted");
    const step = ++steps;
    const started = performance.now();
    let response: ModelResponse | undefined;
    try {
      try {
        response = await withAbort(() => model.complete({ messages, tools: definitions, ...(signal ? { signal } : {}) }), signal);
      } finally {
        emit({
          type: "model_call",
          step,
          durationMs: performance.now() - started,
          ...(response?.usage ? { usage: response.usage } : {}),
        });
      }
    } catch (error) {
      if (signal?.aborted) return stopped("aborted");
      throw error; // Transport/auth errors are different from recoverable tool errors.
    }
    if (signal?.aborted) return stopped("aborted");
    if (response.usage) {
      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      usage.totalTokens = usage.inputTokens + usage.outputTokens;
    }
    if (maxTokens !== undefined && usage.totalTokens > maxTokens) {
      return stopped("max_tokens");
    }
    messages.push({ role: "assistant", ...response });
    if (!response.toolCalls?.length) {
      emit({ type: "final", step, durationMs: 0, output: response.content });
      return { output: response.content, stopReason: "final", steps, usage: snapshotUsage(), trace };
    }
    if (maxTokens !== undefined && usage.totalTokens >= maxTokens) {
      return stopped("max_tokens");
    }

    for (const call of response.toolCalls) {
      if (signal?.aborted) return stopped("aborted");
      emit({ type: "tool_call", step, durationMs: 0, call });
      const toolStarted = performance.now();
      let outcome: { result: JsonValue } | { error: string };
      try {
        if (beforeToolCall) {
          const decision = await withAbort(() => beforeToolCall(call), signal);
          if (!decision.allow) {
            throw new Error(`Tool call denied: ${decision.reason}`);
          }
        }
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
