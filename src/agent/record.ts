import { open } from "node:fs/promises";
import type { QueryResult } from "../core/contracts";
import { startAgent } from "./session";
import type { AgentEvent, AgentDeps, AgentRequest, AgentSession } from "./types";

export interface Recording {
  events: AgentEvent[];
  results: QueryResult[];
}

/** Capture only events and results. Credentials, prompts and preference objects stay out of the file. */
export function record(path: string, request: AgentRequest, deps: AgentDeps): AgentSession {
  const recording: Recording = { events: [], results: [] };
  const session = startAgent(request, {
    ...deps,
    makeQueryRunner(confirmation) {
      const runner = deps.makeQueryRunner(confirmation);
      return async (query, ctx) => {
        const result = await runner(query, ctx);
        recording.results.push(result);
        return result;
      };
    },
  });
  async function* events() {
    // Refuse existing files before starting a potentially billable session.
    const file = await open(path, "wx", 0o600);
    try {
      for await (const event of session.events) {
        recording.events.push(event);
        if (event.type === "done") await file.writeFile(JSON.stringify(recording, null, 2) + "\n");
        yield event;
      }
    } finally {
      await file.close();
    }
  }
  return { ...session, events: events() };
}
