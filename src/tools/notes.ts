import { z } from "zod";
import { defineTool } from "../tool.js";

const notes = [
  { id: "tools", title: "Adding tools", text: "Define a Zod object schema, write an execute function, then add the tool to the allowlist." },
  { id: "limits", title: "Step limits", text: "Each step is one model call. The default maximum is eight steps, including the final answer." },
  { id: "trace", title: "Run traces", text: "Trace events record model calls, tool arguments, results, errors and stop reasons. Redact sensitive data before logging." },
];

export const searchNotes = defineTool({
  name: "search_notes",
  description: "Search three built-in starter notes by keyword. All query words must appear, ignoring case.",
  schema: z.object({ query: z.string().trim().min(1).max(200) }).strict(),
  execute: ({ query }) => {
    const words = query.toLowerCase().split(/\s+/);
    return notes.filter(note => words.every(word => `${note.title} ${note.text}`.toLowerCase().includes(word)));
  },
});
