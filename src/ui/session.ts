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
  program?: ProgramEvent & { at: number };
  receipts: (Receipt & { at: number })[];
  error?: { code: string; message: string };
  done: boolean;
  cancelled: boolean;
}

export const initialSession: SessionState = {
  seq: 0,
  steps: [],
  receipts: [],
  done: false,
  cancelled: false,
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
  // Program text arrives in many small pieces. Nothing shows it, so keep the same state and skip a render.
  if (event.type === "program_delta") return state;
  const seq = state.seq + 1;
  const next = { ...state, seq };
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
    case "program":
      return { ...next, program: { ...event, at: seq } };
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
  | { screen: "error"; code: string; message: string };

/**
 * One clear path: a pending decision first, then the newest answer, then the finished run's receipt.
 * A run that already ended (error or done) never shows a live Confirm or Ask: nothing can act on it.
 */
export function sessionView(state: SessionState): SessionView {
  const { confirm } = state;
  const ended = !!state.error || state.done;
  const confirmReceipt = confirm && state.receipts.find((r) => r.at > confirm.at);
  if (!ended && confirm && !confirm.decision) return { screen: "confirm", event: confirm, running: false };
  if (!ended && confirm?.decision === "approved" && !confirmReceipt && !state.program)
    return { screen: "confirm", event: confirm, running: true };
  if (!ended && state.ask) return { screen: "ask", event: state.ask };
  const programIsNewest = state.program && (!confirmReceipt || state.program.at > confirmReceipt.at);
  if (programIsNewest) return { screen: "answer" };
  // A finished run with no answer after it ends on its receipt. Until then the steps keep showing.
  if (confirmReceipt && ended) return { screen: "receipt", receipt: confirmReceipt };
  if (state.error) return { screen: "error", ...state.error };
  // Done with no answer and no error. A declined Confirm pops the screen, so this is an unexpected end.
  if (state.done && !state.cancelled)
    return {
      screen: "error",
      code: "NO_ANSWER",
      message: "The request ended without an answer. Nothing more will run.",
    };
  return { screen: "working" };
}

/** Field ids that would name who a message goes to. Sends only ever go to the owner, so the form never asks. */
const recipientField = /^(to|recipients?|email|emails|phone|phones|phone_?number|cc|bcc)$/i;

/** The ask-user fields the form shows, and whether any recipient-like field was dropped. */
export function askFields(fields: AskEvent["fields"]) {
  const shown = fields.filter((field) => !recipientField.test(field.id.trim()));
  return { shown, droppedRecipient: shown.length < fields.length };
}
