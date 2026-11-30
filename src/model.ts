export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON: parsing failures belong in tool results, too. */
  arguments: string;
}

export interface ModelResponse {
  content: string;
  toolCalls?: readonly ToolCall[];
  usage?: TokenUsage;
}

export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | ({ role: "assistant" } & ModelResponse)
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface ModelRequest {
  messages: readonly Message[];
  tools: readonly ToolDefinition[];
  signal?: AbortSignal;
}

export interface Model {
  complete(request: ModelRequest): Promise<ModelResponse>;
}
