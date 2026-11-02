import { z } from "zod";
import type { JsonValue, ToolDefinition } from "./model.js";

export interface ToolContext {
  signal?: AbortSignal;
}

export interface Tool {
  definition: ToolDefinition;
  invoke(args: unknown, context: ToolContext): Promise<JsonValue>;
}

export function defineTool<S extends z.ZodObject>(options: {
  name: string;
  description: string;
  schema: S;
  execute: (args: z.infer<S>, context: ToolContext) => JsonValue | Promise<JsonValue>;
}): Tool {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(options.name)) {
    throw new Error("Tool names must be 1–64 letters, digits, underscores or hyphens");
  }
  return {
    definition: {
      name: options.name,
      description: options.description,
      parameters: z.toJSONSchema(options.schema, { target: "draft-7", io: "input" }),
    },
    async invoke(args, context) {
      return options.execute(await options.schema.parseAsync(args), context);
    },
  };
}
