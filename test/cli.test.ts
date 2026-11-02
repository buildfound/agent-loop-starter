import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
  encoding: "utf8", env: { ...process.env, OPENAI_API_KEY: "" },
});

test("offline CLI prints the answer to stdout and trace JSON to stderr", () => {
  const result = cli("--offline", "--trace", "what is 12*7?");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "84");
  assert.ok(Array.isArray(JSON.parse(result.stderr)));
});

test("JSON mode writes a complete parseable result to stdout", () => {
  const result = cli("--offline", "--trace", "json", "what is -12*7?");
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout) as { output: string; stopReason: string };
  assert.equal(parsed.output, "-84");
  assert.equal(parsed.stopReason, "final");
  assert.equal(result.stderr, "");
});

test("CLI signals max_steps and validates limits", () => {
  const limited = cli("--offline", "--max-steps", "1", "12*7");
  assert.equal(limited.status, 2);
  assert.equal(limited.stdout, "");
  assert.match(limited.stderr, /max_steps/);
  const invalid = cli("--offline", "--max-steps", "0", "12*7");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /positive integer/);
});
