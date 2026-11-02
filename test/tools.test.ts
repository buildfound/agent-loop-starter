import assert from "node:assert/strict";
import { test } from "node:test";
import { calculator, evaluateExpression } from "../src/tools/calculator.js";
import { searchNotes } from "../src/tools/notes.js";
import { createTimeTool } from "../src/tools/time.js";

test("calculator respects precedence, grouping, unary signs, decimals and remainder", async () => {
  for (const [expression, expected] of [
    ["12*7", 84], ["2+3*4", 14], ["(2+3)*4", 20], ["-2 * -(3+1)", 8],
    [".5 + 1.25", 1.75], ["10 % 3", 1], ["8/2/2", 2], ["1-2-3", -4],
    ["+4", 4], ["1.", 1],
  ] as const) assert.equal(evaluateExpression(expression), expected, expression);
  assert.deepEqual(await calculator.invoke({ expression: "12*7" }, {}), { value: 84 });
});

test("calculator rejects invalid syntax, code, non-finite results and excessive nesting", () => {
  for (const expression of [
    "", "1 2", "1 +", "(2+3", "2(3)", "2**3", "1e3", "Math.random()",
    "process.exit()", "1/0", "1%0", "9".repeat(400), "-".repeat(70) + "1", "1".repeat(513),
  ]) assert.throws(() => evaluateExpression(expression), expression);
});

test("tool validation rejects wrong types and unexpected fields", async () => {
  await assert.rejects(calculator.invoke({ expression: 12 }, {}));
  await assert.rejects(calculator.invoke({ expression: "1+1", extra: true }, {}));
});

test("time tool returns UTC and formats the requested zone including DST", async () => {
  const winter = createTimeTool(() => new Date("2026-01-15T12:00:00.000Z"));
  const summer = createTimeTool(() => new Date("2026-07-15T12:00:00.000Z"));
  assert.deepEqual(await winter.invoke({ timezone: "UTC" }, {}), {
    timezone: "UTC", utc: "2026-01-15T12:00:00.000Z", local: "Thursday, 15 January 2026 at 12:00:00 UTC",
  });
  const w = await winter.invoke({ timezone: "Europe/Brussels" }, {}) as { local: string };
  const s = await summer.invoke({ timezone: "Europe/Brussels" }, {}) as { local: string };
  assert.match(w.local, /13:00:00/);
  assert.match(s.local, /14:00:00/);
});

test("time tool rejects unsupported zones, numeric offsets and invalid args", async () => {
  const tool = createTimeTool();
  for (const timezone of ["Mars/Olympus", "+01:00", ""]) await assert.rejects(tool.invoke({ timezone }, {}));
  await assert.rejects(tool.invoke({}, {}));
});

test("notes search is case insensitive, requires every word and handles no matches", async () => {
  const matches = await searchNotes.invoke({ query: "ZOD allowlist" }, {}) as { id: string }[];
  assert.deepEqual(matches.map(note => note.id), ["tools"]);
  assert.deepEqual(await searchNotes.invoke({ query: "nonexistent" }, {}), []);
  await assert.rejects(searchNotes.invoke({ query: "   " }, {}));
});
