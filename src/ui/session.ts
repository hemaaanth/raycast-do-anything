// Pure state for one agent turn. useAgentSession feeds AgentEvents in; screens read the view out.
import type { Receipt } from "../core/contracts";
import type { AgentEvent } from "../agent/types";

type Of<T extends AgentEvent["type"]> = Extract<AgentEvent, { type: T }>;
export type StepEvent = Of<"step">;
/** One decision for one or more runs. `runs` keeps the agent's order; the screens show them in that order. */
export type ConfirmEvent = Of<"confirm_needed">;
export type ConfirmRun = ConfirmEvent["runs"][number];

/** The step id of run `index` (0-based): the Confirm id for a single run, else `<id>:1`, `<id>:2`, … */
export function runStepId(event: Pick<ConfirmEvent, "id" | "runs">, index: number) {
  return event.runs.length === 1 ? event.id : `${event.id}:${index + 1}`;
}

/** Every run step id of one Confirm, in the order of `runs`. */
export function runStepIds(event: Pick<ConfirmEvent, "id" | "runs">) {
  return event.runs.map((_, index) => runStepId(event, index));
}

/** A batch shows the multi-tool Confirm. A single run and any send keep the one-tool Confirm. */
export function isBatch(event: Pick<ConfirmEvent, "runs">) {
  return event.runs.length > 1 && !event.runs.some((run) => run.isSend);
}
/**
 * A script: one plan with several tools, each called up to `maxCalls` times. Its runs always carry `maxCalls`.
 * Each run's classification is the price of one call; its maxCostMicros covers every allowed call.
 */
export function isScript(event: Pick<ConfirmEvent, "runs">) {
  return event.runs.some((run) => run.maxCalls !== undefined) && !event.runs.some((run) => run.isSend);
}

/**
 * The step ids a script may use. The first call of run `index` uses its run step id;
 * later calls of the same tool append `:2`, `:3`, … up to its `maxCalls`.
 */
export function scriptStepIds(event: Pick<ConfirmEvent, "id" | "runs">) {
  return event.runs.flatMap((run, index) => {
    const base = runStepId(event, index);
    return Array.from({ length: Math.max(1, run.maxCalls ?? 1) }, (_, call) => (call ? `${base}:${call + 1}` : base));
  });
}

/** Which call of run `index` a step id is: 1 for the run step id, 2 for `<id>:2`, … Undefined for other ids. */
export function scriptCall(event: Pick<ConfirmEvent, "id" | "runs">, index: number, stepId: string) {
  const base = runStepId(event, index);
  if (stepId === base) return 1;
  const match = stepId.startsWith(base + ":") ? /^\d+$/.exec(stepId.slice(base.length + 1)) : null;
  const call = match ? Number(match[0]) : 0;
  return call >= 2 && call <= (event.runs[index].maxCalls ?? 1) ? call : undefined;
}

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
  | { screen: "confirm"; event: ConfirmEvent }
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
  // Once approved, Confirm is gone: the Working list shows the run in the same frame as the key press.
  if (!ended && confirm && !confirm.decision) return { screen: "confirm", event: confirm };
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
