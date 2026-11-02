# Agent Loop Starter

A small TypeScript tool-calling agent you can read in one sitting and fork. It has a provider-agnostic loop, typed tools, a JSON run trace, an OpenAI adapter, and a scripted model for offline examples and tests. MIT licensed; Node.js 20 or newer required.

There is no agent framework. The control flow is in [`src/agent.ts`](src/agent.ts): you can see when the model runs, which tools it can call, how errors return to the conversation, and why execution stops.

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

The CLI loads `.env` with dotenv. The default model is `gpt-4o-mini`. The adapter uses the official `openai` SDK and [Chat Completions function tools](https://developers.openai.com/api/docs/guides/function-calling). It reads the API key only on the first model call. SDK 6.x keeps this starter compatible with Node 20. API calls can incur charges.

## Layout

```text
src/
  agent.ts          Loop and run result
  model.ts          Provider-agnostic messages and Model interface
  tool.ts           defineTool, Zod validation and JSON Schema conversion
  trace.ts          TraceEvent union and stop reasons
  abort.ts          Abort-aware waiting
  models/openai.ts  Chat Completions adapter
  models/scripted.ts  Scripted fake and offline arithmetic demo
  tools/            Calculator, current time and keyword notes search
  cli.ts            Command-line entry point
test/               Network-free loop, tool, adapter and CLI tests
```

## How the loop works

1. Start the conversation with the input and send it to the model with the allowed tool definitions.
2. If the reply has tool calls, append that assistant message. Execute the calls sequentially, preserving their IDs.
3. Parse each call's JSON, validate it with its tool's Zod schema, and execute it. Append a JSON tool message containing either `{ result: ... }` or `{ error: ... }`.
4. Call the model again with those messages. A reply without tool calls is the final answer.
5. Stop when the model finishes, the step limit is reached, or the signal is aborted.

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
  input: "Calculate 12*7, then find notes about step limits.",
  maxSteps: 8,
  signal: AbortSignal.timeout(30_000),
  onEvent: event => console.error(JSON.stringify(event)),
});

console.log(result.output, result.stopReason, result.steps);
```

Imports use `.js` extensions so TypeScript's NodeNext output runs as ESM. Adjust the relative paths to your calling file. The library itself does not load `.env`.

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

`runAgent` returns `{ output, stopReason, steps, trace }`. `stopReason` is `"final"`, `"max_steps"`, or `"aborted"`. The default limit is eight; `maxSteps` must be a positive integer. A stopped run has empty `output`; inspect its trace for completed work. Ctrl+C aborts the CLI.

Unknown tool names, malformed JSON, invalid arguments, execution failures and non-JSON outputs become `tool_error` events and error messages the model can use to recover. Model transport/authentication errors reject the run. Synchronous exceptions from `onEvent` also propagate; keep that callback short and avoid mutating events.

Trace events are JSON-serializable discriminated unions: `model_call`, `tool_call`, `tool_result`, `tool_error`, `final`, and `stopped`. Steps start at one; a pre-aborted run stops at step zero. Model events are emitted after the attempt settles. `durationMs` measures model/tool execution; start and terminal events use zero. `onEvent` receives each event in order.

```sh
# Answer on stdout; trace JSON array on stderr
npm run agent -- --offline --trace "12*7"

# Full result JSON on stdout; suppress npm's own banner for piping
npm run --silent agent -- --offline --trace json "12*7"

npm run agent -- --offline --max-steps 1 "12*7"
```

CLI exit codes: `0` for final, `2` for max steps, `130` for aborted, `1` for configuration/provider errors. Diagnostics go to stderr. `--trace=json` also selects JSON result output.

## Swap providers and test

Implement `Model.complete({ messages, tools, signal })`, returning `{ content, toolCalls? }`. Tool calls carry `{ id, name, arguments }`, with `arguments` as raw JSON text. Translate messages and tool definitions inside your adapter; the loop and tools need no provider-specific changes. The bundled adapter supports text and function tools, not multimodal messages or provider-hosted tools.

`ScriptedModel` accepts a sequence of responses or functions that inspect each request. Tests use it to force retries, unknown tools, limits, and aborts. Trace assertions strip durations rather than depending on wall-clock timing. The OpenAI adapter test mocks fetch; the suite makes no network requests.

```sh
npm run typecheck
npm test
npm run build
node dist/cli.js --offline "12*7"
```

## Safety

The supplied `tools` array is the allowlist. Validate arguments, bound input/output sizes, and treat tool results as untrusted data. Trace arguments, results and errors may contain secrets; redact them before storing or sharing logs.

Step limits bound model calls, not tool fan-out, total tokens, cost, or elapsed time. Add those budgets for your application. Abort stops the loop from waiting; underlying work must honor its signal to actually stop. Never give an agent shell access without sandboxing. Add explicit approval boundaries before tools that send messages, spend money, or modify external state.

Built by [BuildFound](https://buildfound.com), a founder-led AI product studio.

## License

[MIT](LICENSE), copyright 2026 Fekri Darkaoui.
