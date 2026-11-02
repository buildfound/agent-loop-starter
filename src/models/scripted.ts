import type { Model, ModelRequest, ModelResponse } from "../model.js";

export type ScriptStep = ModelResponse | ((request: ModelRequest) => ModelResponse | Promise<ModelResponse>);

/** One response/function per call. Exhausting the script is a test failure. */
export class ScriptedModel implements Model {
  readonly calls: Omit<ModelRequest, "signal">[] = [];

  constructor(private readonly script: readonly ScriptStep[]) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    request.signal?.throwIfAborted();
    const next = this.script[this.calls.length];
    this.calls.push(structuredClone({ messages: request.messages, tools: request.tools }));
    if (!next) throw new Error("Scripted model exhausted");
    return typeof next === "function" ? next(request) : structuredClone(next);
  }
}

/** A deliberately small arithmetic demo; it is not an offline language model. */
export function createOfflineModel(input: string): Model {
  const expression = input.match(/[-+]?(?:\d|\.\d|\()[\d\s.+\-*/%()]*/)?.[0]?.trim();
  if (!expression) return new ScriptedModel([{ content: 'Offline demo: try "what is 12*7?"' }]);
  return new ScriptedModel([
    { content: "", toolCalls: [{ id: "offline-1", name: "calculator", arguments: JSON.stringify({ expression }) }] },
    ({ messages }) => {
      const last = messages.at(-1);
      if (last?.role !== "tool") throw new Error("Expected calculator result");
      const outcome = JSON.parse(last.content) as { result?: { value: number }; error?: string };
      return { content: outcome.error ? `Calculator error: ${outcome.error}` : String(outcome.result?.value) };
    },
  ]);
}
