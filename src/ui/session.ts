// Pure state for one agent turn. useAgentSession feeds AgentEvents in; screens read the view out.
import type { Receipt } from "../core/contracts";
import type { AgentEvent } from "../agent/types";

type Of<T extends AgentEvent["type"]> = Extract<AgentEvent, { type: T }>;
export type StepEvent = Of<"step">;
export type ConfirmEvent = Of<"confirm_needed">;
export type AskEvent = Of<"ask_user">;
export type ProgramEvent = Of<"program">;

export interface SessionState {
  seq: number;
  steps: StepEvent[];
  confirm?: ConfirmEvent & { decision?: "approved" | "declined"; at: number };
  ask?: AskEvent;
  draft: string;
  program?: ProgramEvent & { at: number };
  receipts: (Receipt & { at: number })[];
  error?: { code: string; message: string };
  done: boolean;
  cancelled: boolean;
  replay: boolean;
}

export const initialSession: SessionState = {
  seq: 0,
  steps: [],
  draft: "",
  receipts: [],
  done: false,
  cancelled: false,
  replay: false,
};

export type SessionAction =
  | { type: "event"; event: AgentEvent }
  | { type: "decide"; id: string; approved: boolean }
  | { type: "answered"; id: string }
  | { type: "cancel" };

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  if (action.type === "cancel") return { ...state, cancelled: true, done: true };
  if (action.type === "decide") {
    if (state.confirm?.id !== action.id || state.confirm.decision) return state;
    return { ...state, confirm: { ...state.confirm, decision: action.approved ? "approved" : "declined" } };
  }
  if (action.type === "answered") return state.ask?.id === action.id ? { ...state, ask: undefined } : state;
  const event = action.event;
  const seq = state.seq + 1;
  const next = { ...state, seq, replay: state.replay || !!event.replay };
  switch (event.type) {
    case "step": {
      const index = state.steps.findIndex((step) => step.id === event.id);
      const steps = [...state.steps];
      if (index === -1) steps.push(event);
      else steps[index] = event;
      return { ...next, steps };
    }
    case "confirm_needed":
      return { ...next, confirm: { ...event, at: seq } };
    case "ask_user":
      return { ...next, ask: event };
    case "program_delta":
      return { ...next, draft: state.draft + event.text };
    case "program":
      return { ...next, program: { ...event, at: seq }, draft: "" };
    case "receipt":
      return { ...next, receipts: [...state.receipts, { ...event.receipt, at: seq }] };
    case "error":
      return { ...next, error: { code: event.code, message: event.message } };
    case "done":
      return { ...next, done: true };
    default:
      return next;
  }
}

export type SessionView =
  | { screen: "working" }
  | { screen: "confirm"; event: ConfirmEvent; running: boolean }
  | { screen: "ask"; event: AskEvent }
  | { screen: "answer" }
  | { screen: "receipt"; receipt: Receipt }
  | { screen: "error"; code: string; message: string }
  | { screen: "declined" };

/** One clear path: a pending decision first, then the newest answer, then the finished run's receipt. */
export function sessionView(state: SessionState): SessionView {
  const { confirm } = state;
  const confirmReceipt = confirm && state.receipts.find((r) => r.at > confirm.at);
  if (confirm && !confirm.decision) return { screen: "confirm", event: confirm, running: false };
  if (confirm?.decision === "approved" && !confirmReceipt && !state.error && !state.done && !state.program)
    return { screen: "confirm", event: confirm, running: true };
  if (state.ask) return { screen: "ask", event: state.ask };
  const programIsNewest = state.program && (!confirmReceipt || state.program.at > confirmReceipt.at);
  if (programIsNewest) return { screen: "answer" };
  // A finished run with no answer after it ends on its receipt. Until then the steps keep showing.
  if (confirmReceipt && (state.done || state.error)) return { screen: "receipt", receipt: confirmReceipt };
  if (state.error) return { screen: "error", ...state.error };
  if (confirm?.decision === "declined" && state.done) return { screen: "declined" };
  return { screen: "working" };
}
