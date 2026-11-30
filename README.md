# Agent Loop Starter

A small TypeScript tool-calling agent you can read in one sitting and fork. It has a provider-agnostic loop, typed tools, approval hooks, token budgets, a JSON run trace, an OpenAI adapter, and a scripted model for offline examples and tests. MIT licensed; Node.js 20 or newer required (CI runs Node 22).

There is no agent framework. The control flow is in [`src/agent.ts`](src/agent.ts): you can see when the model runs, which tools it can call, how approvals and errors return to the conversation, and why execution stops.

## Agent loop

```mermaid
flowchart TD
  U["Input (+ optional systemPrompt)"] --> M["Model.complete(messages, tools)"]
  M --> B{"Token budget exceeded?"}
  B -- Yes --> ST["Stop (max_tokens)"]
  B -- No --> TC{"Tool calls requested?"}
  TC -- No --> F["Emit final + return AgentResult"]
  TC -- Yes --> G["beforeToolCall approval hook"]
  G -- Denied --> E["Emit tool_error + feed denial back"]
  G -- Allowed --> X["Validate args with Zod + execute tool"]
  X -- Error --> E
  X -- OK --> R["Emit tool_result + append JSON observation"]
  E --> L{"steps < maxSteps and not aborted?"}
  R --> L
  L -- Yes --> M
  L -- No --> SM["Stop (max_steps / aborted)"]
```

## Quick start

```sh
git clone https://github.com/buildfound/agent-loop-starter.git
cd agent-loop-starter
npm install
npm run agent -- --offline "what is 12*7?"
# 84
```

The offline mode is a deterministic arithmetic demonstration, not a local language model. It extracts an expression, requests the calculator, then formats the real tool result. It requires neither a key nor network access. Try `"what is (12+3)*7?"` too.

To use OpenAI:

```sh
cp .env.example .env
# Set OPENAI_API_KEY in .env. Optionally change OPENAI_MODEL.
npm run agent -- "What time is it in Europe/Brussels?"
```

The CLI loads `.env` with dotenv. The default model is `gpt-4.1-mini`. The adapter uses the official `openai` SDK and [Chat Completions function tools](https://developers.openai.com/api/docs/guides/function-calling). It reads the API key only on the first model call. SDK 6.x keeps this starter compatible with Node 20+. API calls can incur charges.

## Layout

```text
src/
  agent.ts            Loop, systemPrompt, beforeToolCall hook, token budget, run result
  model.ts            Provider-agnostic messages (system/user/assistant/tool) and Model interface
  tool.ts             defineTool, Zod validation and JSON Schema conversion
  trace.ts            TraceEvent union (with model_call usage) and stop reasons
  abort.ts            Abort-aware waiting with unhandled-rejection protection
  models/openai.ts    Chat Completions adapter (default gpt-4.1-mini, usage extraction)
  models/scripted.ts  Scripted fake and offline arithmetic demo
  tools/              Calculator, current time and keyword notes search
  cli.ts              Command-line entry point
test/                 Network-free loop, tool, adapter and CLI tests
.github/workflows/    Node 22 CI (typecheck, test, build, offline CLI smoke check)
```

## How the loop works

1. Start the conversation with an optional `systemPrompt` message followed by the user input, and send it to the model with the allowed tool definitions.
2. Record per-call token usage (`inputTokens`, `outputTokens`) on the `model_call` trace event and accumulate totals into `AgentResult.usage`. Stop with `"max_tokens"` if `maxTokens` is exhausted.
3. If the reply has tool calls, append that assistant message and execute the calls sequentially, preserving their IDs.
4. For each tool call, run the optional `beforeToolCall` approval hook first. If denied, feed the denial reason back as a `tool_error` observation instead of crashing. Otherwise parse the JSON, validate it with its tool's Zod schema, execute it, and append a JSON tool message containing `{ result: ... }` or `{ error: ... }`.
5. Call the model again with those messages. A reply without tool calls is the final answer.
6. Stop when the model finishes, `maxSteps` or `maxTokens` is reached, or `signal` is aborted.

Each step is one model call, including the final answer. A response can request multiple tools in one step. Calls on the last allowed step still execute, but there is no extra model call to summarize their results.

## Use it in TypeScript

```ts
import "dotenv/config";
import { runAgent } from "./src/agent.js";
import { OpenAIModel } from "./src/models/openai.js";
import { exampleTools } from "./src/tools/index.js";

const result = await runAgent({
  model: new OpenAIModel(),
  tools: exampleTools,
  systemPrompt: "Answer concisely and show the final number first.",
  input: "Calculate 12*7, then find notes about step limits.",
  maxSteps: 8,
  maxTokens: 4000,
  beforeToolCall: async call => {
    if (call.name === "calculator" || call.name === "search_notes") {
      return { allow: true };
    }
    return { allow: false, reason: `Tool "${call.name}" requires manual approval` };
  },
  signal: AbortSignal.timeout(30_000),
  onEvent: event => console.error(JSON.stringify(event)),
});

console.log(result.output, result.stopReason, result.steps, result.usage);
```

Imports use `.js` extensions so TypeScript's NodeNext output runs as ESM. Adjust the relative paths to your calling file. The library itself does not load `.env`.

### System prompt, approval hook and token budgets

- **`systemPrompt`:** Optional string prepended as `{ role: "system", content: systemPrompt }` before the user message. Mapped directly to OpenAI system messages in `OpenAIModel`.
- **`beforeToolCall(call)`:** Optional sync or async policy hook returning `{ allow: true }` or `{ allow: false; reason: string }`. When denied, the tool never runs; the loop records a `tool_error` trace event and returns `{"error":"Tool call denied: <reason>"}` to the model so it can recover or explain the restriction without crashing.
- **`usage` and `maxTokens`:** Models can return `usage: { inputTokens, outputTokens }` on each `ModelResponse`. The loop records it on each `model_call` trace event and sums totals in `result.usage` (`{ inputTokens, outputTokens, totalTokens }`). When `maxTokens` is set, the loop stops cleanly with `stopReason: "max_tokens"` once the budget is hit or exceeded.

## Add a tool

```ts
import { z } from "zod";
import { defineTool } from "./src/tool.js";

const wordCount = defineTool({
  name: "word_count",
  description: "Count whitespace-separated words in text.",
  schema: z.object({ text: z.string().max(10_000) }).strict(),
  execute: ({ text }) => ({
    count: text.trim() ? text.trim().split(/\s+/).length : 0,
  }),
});
```

Pass it in `tools: [...exampleTools, wordCount]`. `text` is inferred from the schema. Execute functions may be async and receive `{ signal }` as their second argument; pass it through to cancellable I/O. Return JSON values, not `undefined`, dates, or class instances. Zod v4's `z.toJSONSchema` exports the input schema; use JSON-compatible object schemas. Runtime validation still runs for every invocation. The example tools reject extra fields with `.strict()`.

The calculator supports `+ - * / %`, parentheses, decimals, and unary signs. It has input and nesting limits, uses floating-point arithmetic, and never evaluates JavaScript. The time tool validates zones through `Intl`. Notes search uses three built-in records and requires every query word to match.

## Limits, errors and traces

`runAgent` returns `{ output, stopReason, steps, usage, trace }`. `stopReason` is `"final"`, `"max_steps"`, `"max_tokens"`, or `"aborted"`. The default step limit is eight; `maxSteps` and `maxTokens` (when set) must be positive integers. A stopped run has empty `output`; inspect its trace for completed work. Ctrl+C aborts the CLI.

Unknown tool names, denied approvals, malformed JSON, invalid arguments, execution failures and non-JSON outputs become `tool_error` events and error messages the model can use to recover. Model transport/authentication errors reject the run. Synchronous exceptions from `onEvent` also propagate; keep that callback short and avoid mutating events.

Trace events are JSON-serializable discriminated unions: `model_call` (with optional `usage`), `tool_call`, `tool_result`, `tool_error`, `final`, and `stopped`. Steps start at one; a pre-aborted run stops at step zero. Model events are emitted after the attempt settles. `durationMs` measures model/tool execution; start and terminal events use zero. `onEvent` receives each event in order.

```sh
# Answer on stdout; trace JSON array on stderr
npm run agent -- --offline --trace "12*7"

# Full result JSON on stdout; suppress npm's own banner for piping
npm run --silent agent -- --offline --trace json "12*7"

npm run agent -- --offline --max-steps 1 "12*7"
```

Real output from `node dist/cli.js --offline --trace json "12*7"`:

```json
{
  "output": "84",
  "stopReason": "final",
  "steps": 2,
  "usage": {
    "inputTokens": 0,
    "outputTokens": 0,
    "totalTokens": 0
  },
  "trace": [
    {
      "type": "model_call",
      "step": 1,
      "durationMs": 0.1838329999999928
    },
    {
      "type": "tool_call",
      "step": 1,
      "durationMs": 0,
      "call": {
        "id": "offline-1",
        "name": "calculator",
        "arguments": "{\"expression\":\"12*7\"}"
      }
    },
    {
      "type": "tool_result",
      "step": 1,
      "durationMs": 1.994957999999997,
      "call": {
        "id": "offline-1",
        "name": "calculator",
        "arguments": "{\"expression\":\"12*7\"}"
      },
      "result": {
        "value": 84
      }
    },
    {
      "type": "model_call",
      "step": 2,
      "durationMs": 0.06795799999999019
    },
    {
      "type": "final",
      "step": 2,
      "durationMs": 0,
      "output": "84"
    }
  ]
}
```

CLI exit codes: `0` for final, `2` for `max_steps` or `max_tokens`, `130` for aborted, `1` for configuration/provider errors. Diagnostics go to stderr. `--trace=json` also selects JSON result output.

## Swap providers and test

Implement `Model.complete({ messages, tools, signal })`, returning `{ content, toolCalls?, usage? }`. Tool calls carry `{ id, name, arguments }`, with `arguments` as raw JSON text. Translate messages (including `system`) and tool definitions inside your adapter; the loop and tools need no provider-specific changes. The bundled adapter supports text and function tools, not multimodal messages or provider-hosted tools.

`ScriptedModel` accepts a sequence of responses or functions that inspect each request. Tests use it to force retries, approvals, token limits, unknown tools, step limits, and aborts. Trace assertions strip durations rather than depending on wall-clock timing. The OpenAI adapter tests mock fetch; the suite makes no network requests.

```sh
npm run typecheck
npm test
npm run build
node dist/cli.js --offline "12*7"
```

`.github/workflows/ci.yml` runs those checks on Node 22 for every push and pull request with no secrets required.

## Safety

The supplied `tools` array is the allowlist. Validate arguments, bound input/output sizes, and treat tool results as untrusted data. Trace arguments, results and errors may contain secrets; redact them before storing or sharing logs.

Use `beforeToolCall` to gate tools that send messages, spend money, or modify external state behind explicit policy checks or human approval. Combine `maxSteps`, `maxTokens`, and `AbortSignal.timeout(...)` to bound calls, token spend, and elapsed time. Abort stops the loop from waiting and prevents unhandled rejections on losing operations, though underlying tools must still honor `signal` to cancel background I/O. Never give an agent shell access without sandboxing.

Built by [BuildFound](https://buildfound.com). AI consulting and custom AI development. We put AI to work inside companies and build products for founders.

## License

[MIT](LICENSE), copyright 2026 Fekri Darkaoui.
