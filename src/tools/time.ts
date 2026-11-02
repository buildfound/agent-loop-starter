import { z } from "zod";
import { defineTool } from "../tool.js";

export function createTimeTool(now: () => Date = () => new Date()) {
  return defineTool({
    name: "get_current_time",
    description: "Get the current time in an IANA timezone, such as Europe/Brussels or UTC.",
    schema: z.object({ timezone: z.string().min(1).max(100) }).strict(),
    execute: ({ timezone }) => {
      if (/^[+-]/.test(timezone)) throw new Error("Use an IANA timezone name, not a numeric offset");
      // Intl rejects unsupported timezone names with RangeError.
      const formatter = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone, dateStyle: "full", timeStyle: "long",
      });
      const date = now();
      return { timezone: formatter.resolvedOptions().timeZone, utc: date.toISOString(), local: formatter.format(date) };
    },
  });
}

export const getCurrentTime = createTimeTool();
