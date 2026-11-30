import type { JsonValue, TokenUsage, ToolCall } from "./model.js";

export type StopReason = "final" | "max_steps" | "max_tokens" | "aborted";

type Timing = { step: number; durationMs: number };
type ToolEvent = Timing & { call: ToolCall };

export type TraceEvent =
  | (Timing & { type: "model_call"; usage?: TokenUsage })
  | (ToolEvent & { type: "tool_call" })
  | (ToolEvent & { type: "tool_result"; result: JsonValue })
  | (ToolEvent & { type: "tool_error"; error: string })
  | (Timing & { type: "final"; output: string })
  | (Timing & { type: "stopped"; reason: Exclude<StopReason, "final"> });
