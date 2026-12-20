// The only place the command talks to the agent. Screens read state and call these callbacks.
import { useCallback, useEffect, useReducer, useRef } from "react";
import { startAgent } from "../agent";
import type { AgentRequest, AgentSession } from "../agent/types";
import { initialSession, sessionReducer } from "./session";
import type { Services } from "./services";

export function useAgentSession(services: Services, request: AgentRequest) {
  const [state, dispatch] = useReducer(sessionReducer, initialSession);
  const session = useRef<AgentSession>(undefined);

  useEffect(() => {
    let stopped = false;
    let current: AgentSession;
    try {
      current = startAgent(request, services.agentDeps());
    } catch (error) {
      dispatch({ type: "event", event: { type: "error", code: errorCode(error), message: errorMessage(error) } });
      return;
    }
    session.current = current;
    (async () => {
      try {
        for await (const event of current.events) {
          if (stopped) break;
          dispatch({ type: "event", event });
        }
      } catch (error) {
        if (!stopped)
          dispatch({ type: "event", event: { type: "error", code: errorCode(error), message: errorMessage(error) } });
      }
    })();
    return () => {
      stopped = true;
      current.cancel();
    };
    // One session per mounted screen. A follow-up mounts a new screen.
  }, []);

  const decide = useCallback((id: string, approved: boolean) => {
    dispatch({ type: "decide", id, approved });
    session.current?.confirm(id, approved);
  }, []);

  const cancel = useCallback(() => {
    dispatch({ type: "cancel" });
    session.current?.cancel();
  }, []);

  const answer = useCallback((id: string, values: Record<string, string>) => {
    dispatch({ type: "answered", id });
    session.current?.answer(id, values);
  }, []);

  return { state, decide, answer, cancel };
}

function errorCode(error: unknown) {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
  return error instanceof Error && error.name !== "Error" ? error.name : "AGENT";
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}
