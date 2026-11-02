import { z } from "zod";
import { defineTool } from "../tool.js";

/** Recursive descent: expression -> term -> factor. No JavaScript evaluation. */
export function evaluateExpression(expression: string): number {
  if (expression.length > 512) throw new Error("Expression is too long (max 512 characters)");
  const tokens = expression.match(/\d+(?:\.\d*)?|\.\d+|[()+\-*/%]|\S/g) ?? [];
  let position = 0;

  function factor(depth: number): number {
    if (depth > 64) throw new Error("Expression nesting is too deep");
    const token = tokens[position++];
    if (token === "+") return factor(depth + 1);
    if (token === "-") return -factor(depth + 1);
    if (token === "(") {
      const value = sum(depth + 1);
      if (tokens[position++] !== ")") throw new Error("Expected closing parenthesis");
      return value;
    }
    if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) throw new Error("Expected a number or parenthesis");
    const value = Number(token);
    if (!Number.isFinite(value)) throw new Error("Result must be finite");
    return value;
  }

  function term(depth: number): number {
    let value = factor(depth);
    while (["*", "/", "%"].includes(tokens[position] ?? "")) {
      const operator = tokens[position++];
      const right = factor(depth);
      if ((operator === "/" || operator === "%") && right === 0) throw new Error("Division by zero");
      value = operator === "*" ? value * right : operator === "/" ? value / right : value % right;
      if (!Number.isFinite(value)) throw new Error("Result must be finite");
    }
    return value;
  }

  function sum(depth: number): number {
    let value = term(depth);
    while (tokens[position] === "+" || tokens[position] === "-") {
      const operator = tokens[position++];
      const right = term(depth);
      value = operator === "+" ? value + right : value - right;
      if (!Number.isFinite(value)) throw new Error("Result must be finite");
    }
    return value;
  }

  const result = sum(0);
  if (position !== tokens.length) throw new Error("Unexpected token");
  return result;
}

export const calculator = defineTool({
  name: "calculator",
  description: "Calculate arithmetic with +, -, *, /, %, parentheses, decimals and unary signs. No exponents. Uses JavaScript floating-point numbers.",
  schema: z.object({ expression: z.string().min(1).max(512) }).strict(),
  execute: ({ expression }) => ({ value: evaluateExpression(expression) }),
});
