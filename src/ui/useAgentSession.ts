// The only place the command talks to the agent. Screens read state and call these callbacks.
import { useCallback, useEffect, useReducer, useRef } from "react";
import { startAgent } from "../agent";
import type { AgentRequest } from "../agent/types";
import { agentErrorEvent } from "./errors";
import { AgentPump, type PumpListener } from "./pump";
import { initialSession, sessionReducer } from "./session";
import type { Services } from "./services";

/** `onEvent` hears every event, also after the screen closed (`open` is false), so a run's toast can still settle. */
export function useAgentSession(services: Services, request: AgentRequest, onEvent?: PumpListener) {
  const [state, dispatch] = useReducer(sessionReducer, initialSession);
  const pump = useRef<AgentPump>(undefined);
  const listener = useRef(onEvent);
  listener.current = onEvent;

  useEffect(() => {
    let current: AgentPump;
    try {
      current = new AgentPump(
        startAgent(request, services.agentDeps()),
        (event, open) => {
          if (open) dispatch({ type: "event", event });
          listener.current?.(event, open);
        },
        agentErrorEvent,
      );
    } catch (error) {
      dispatch({ type: "event", event: agentErrorEvent(error) });
      return;
    }
    pump.current = current;
    void current.start();
    // Closing never stops an approved run: the pump keeps it until its receipt, then stops the agent.
    return () => current.close();
    // One session per mounted screen. A follow-up mounts a new screen.
  }, []);

  const decide = useCallback((id: string, approved: boolean) => {
    dispatch({ type: "decide", id, approved });
    pump.current?.decide(id, approved);
  }, []);

  const cancel = useCallback(() => {
    dispatch({ type: "cancel" });
    pump.current?.cancel();
  }, []);

  const answer = useCallback((id: string, values: Record<string, string>) => {
    dispatch({ type: "answered", id });
    pump.current?.answer(id, values);
  }, []);

  /** True while an approved run is at Monid and has not ended yet. */
  const runInFlight = useCallback(() => pump.current?.running ?? false, []);

  return { state, decide, answer, cancel, runInFlight };
}
