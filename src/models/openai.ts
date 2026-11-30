import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { Model, ModelRequest, ModelResponse } from "../model.js";

/** Chat Completions with function tools; importing this module never reads the key. */
export class OpenAIModel implements Model {
  private client: OpenAI | undefined;

  constructor(private readonly model?: string) {}

  async complete({ messages, tools, signal }: ModelRequest): Promise<ModelResponse> {
    this.client ??= new OpenAI(); // The official SDK reads OPENAI_API_KEY here.
    const conversation: ChatCompletionMessageParam[] = messages.map(message => {
      if (message.role === "system") return { role: "system", content: message.content };
      if (message.role === "user") return { role: "user", content: message.content };
      if (message.role === "tool") return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
      return {
        role: "assistant",
        content: message.content || null,
        ...(message.toolCalls?.length ? {
          tool_calls: message.toolCalls.map(call => ({
            id: call.id, type: "function" as const,
            function: { name: call.name, arguments: call.arguments },
          })),
        } : {}),
      };
    });
    const completion = await this.client.chat.completions.create({
      model: this.model ?? (process.env.OPENAI_MODEL || "gpt-4.1-mini"),
      messages: conversation,
      ...(tools.length ? {
        tools: tools.map(tool => ({ type: "function" as const, function: { ...tool, strict: false } })),
      } : {}),
    }, signal ? { signal } : {});
    const choice = completion.choices[0];
    if (!choice) throw new Error("OpenAI returned no choices");
    if (choice.finish_reason !== "stop" && choice.finish_reason !== "tool_calls") {
      throw new Error(`OpenAI response ended with ${choice.finish_reason}`);
    }
    const message = choice.message;
    const toolCalls = message.tool_calls?.map(call => {
      if (call.type !== "function") throw new Error("Only function tools are supported");
      return { id: call.id, name: call.function.name, arguments: call.function.arguments };
    });
    if (!toolCalls?.length && message.content === null) {
      throw new Error(message.refusal ?? "OpenAI returned no text or tool calls");
    }
    const usage = completion.usage
      ? { inputTokens: completion.usage.prompt_tokens, outputTokens: completion.usage.completion_tokens }
      : undefined;
    return {
      content: message.content ?? "",
      ...(toolCalls?.length ? { toolCalls } : {}),
      ...(usage ? { usage } : {}),
    };
  }
}
