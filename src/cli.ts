import "dotenv/config";
import { parseArgs } from "node:util";
import { runAgent } from "./agent.js";
import { OpenAIModel } from "./models/openai.js";
import { createOfflineModel } from "./models/scripted.js";
import { exampleTools } from "./tools/index.js";

const usage = `Usage: npm run agent -- [--offline] [--max-steps N] [--trace [json]] "question"
  --offline       Scripted arithmetic demo; no API key or network
  --max-steps N   Maximum model calls (default: 8)
  --trace         Print the trace as a JSON array to stderr
  --trace json    Print the full run result as JSON to stdout
  --help          Show this help`;

async function main() {
  // parseArgs has no optional-value flags; normalize the two trace modes first.
  const argv = process.argv.slice(2);
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") { args.push(...argv.slice(i)); break; }
    if (arg === "--trace" && argv[i + 1] === "json") {
      args.push("--json-trace"); i++;
    } else args.push(arg === "--trace=json" ? "--json-trace" : arg);
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      offline: { type: "boolean" }, trace: { type: "boolean" },
      "json-trace": { type: "boolean" }, help: { type: "boolean" },
      "max-steps": { type: "string", default: "8" },
    },
  });
  if (values.help) { console.log(usage); return; }
  const input = positionals.join(" ").trim();
  if (!input) throw new Error(usage);
  const maxSteps = Number(values["max-steps"]);
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new Error("--max-steps must be a positive integer");
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  try {
    const result = await runAgent({
      model: values.offline ? createOfflineModel(input) : new OpenAIModel(),
      tools: exampleTools, input, maxSteps, signal: controller.signal,
    });
    if (values["json-trace"]) console.log(JSON.stringify(result, null, 2));
    else {
      if (result.output) console.log(result.output);
      if (values.trace) console.error(JSON.stringify(result.trace, null, 2));
    }
    if (result.stopReason !== "final") {
      console.error(`Agent stopped: ${result.stopReason} after ${result.steps} model call(s)`);
      process.exitCode = result.stopReason === "aborted" ? 130 : 2;
    }
  } finally {
    process.removeListener("SIGINT", abort);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
