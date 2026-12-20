import { runInNewContext } from "node:vm";
import { createStreamingParser, dataSources } from "@openuidev/lang-core";
import { library } from "./library";
import { OpenUIError, type ParsedProgram } from "./types";

const schema = library.toJSONSchema();

// V8 can interrupt synchronous expansion of cyclic references (#1980). Only
// this constant trampoline is JS. Model text is always data for lang-core.
export function bounded<T>(compute: () => T): T {
  try {
    return runInNewContext("compute()", { compute }, { timeout: 80 });
  } catch (error) {
    if (error instanceof OpenUIError) throw error;
    if ((error as NodeJS.ErrnoException)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT")
      throw new OpenUIError("TIMEOUT", "This answer took too long to interpret. Try a simpler request.");
    throw new OpenUIError("INVALID", "Could not read this answer.");
  }
}

// Keep only assignment statements and their continuation lines (#1978).
function sanitize(text: string) {
  const lines = [];
  let depth = 0,
    quoted = false;
  for (const line of text.split(/\r?\n/)) {
    if (!depth && !quoted && !/^\s*\$?[a-zA-Z_]\w*\s*=(?!=)/.test(line)) continue;
    if (/^\s*```/.test(line)) continue;
    // Run is reserved by lang-core's @Run. Alias only bare component calls.
    let start = 0,
      normalized = "";
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (!quoted && char === "R" && !/[\w@.]/.test(line[i - 1] ?? "") && /^Run\s*\(/.test(line.slice(i))) {
        normalized += line.slice(start, i) + "RunTool";
        start = i + 3;
      }
      if (quoted && char === "\\") i++;
      else if (char === '"') quoted = !quoted;
      else if (!quoted && "([{".includes(char)) depth++;
      else if (!quoted && ")]}".includes(char)) depth--;
      if (depth < 0 || depth > 64) throw new OpenUIError("LIMIT", "Invalid nesting in answer.");
    }
    lines.push(normalized + line.slice(start));
  }
  return { text: lines.join("\n"), incomplete: quoted || depth > 0 };
}

export function parseProgram(text: string, { streaming = false } = {}): ParsedProgram {
  if (text.length > 32768) throw new OpenUIError("LIMIT", "This answer is too long.");
  return bounded(() => {
    const source = sanitize(text);
    const parsed = createStreamingParser(schema).set(source.text, !streaming);
    if (!streaming && (source.incomplete || parsed.meta.incomplete || parsed.meta.unresolved.length))
      throw new OpenUIError("INCOMPLETE", "The answer ended before the screen was complete.");
    if (!streaming && !parsed.root && !parsed.meta.errors.length)
      throw new OpenUIError("INVALID", "No screen found in the answer.");
    if (parsed.mutationStatements.length) throw new OpenUIError("INVALID", "Use a confirmed action for writes.");
    return { parsed, sources: dataSources(parsed), streaming };
  });
}
