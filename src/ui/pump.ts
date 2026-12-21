// Reads one agent session's events. Pure: no Raycast imports, so it is tested directly.
import type { AgentEvent, AgentSession } from "../agent/types";
import type { Receipt } from "../core/contracts";
import { errorTitle } from "./errors";
import { receiptFailed } from "./tools";
import { chargeToast } from "./wording";

/** `open` is false after the screen closed. The listener still hears how an approved run ends. */
export type PumpListener = (event: AgentEvent, open: boolean) => void;

/**
 * True while `event` is still part of the approved run `id`: the run's own step before it is done.
 * A failed run step is not the end yet: the receipt or error that explains it comes next.
 */
export function runContinues(event: AgentEvent, id: string) {
  return event.type === "step" && event.id === id && event.status !== "done";
}

/**
 * Closing the screen stops the agent, except for a run the user already approved.
 * That run is at Monid: it finishes, its receipt is recorded, and only then does the agent stop.
 */
export class AgentPump {
  private open = true;
  private inFlight?: string;

  constructor(
    private readonly session: AgentSession,
    private readonly listener: PumpListener,
    private readonly toErrorEvent: (error: unknown) => AgentEvent,
  ) {}

  /** An approved run has not reached its receipt, error or next step yet. */
  get running() {
    return this.inFlight !== undefined;
  }

  async start() {
    try {
      for await (const event of this.session.events) {
        if (this.inFlight && !runContinues(event, this.inFlight)) this.inFlight = undefined;
        this.listener(event, this.open);
        if (!this.open && !this.inFlight) break;
      }
    } catch (error) {
      this.inFlight = undefined;
      this.listener(this.toErrorEvent(error), this.open);
    }
    this.inFlight = undefined;
    if (!this.open) this.session.cancel();
  }

  decide(id: string, approved: boolean) {
    if (approved) this.inFlight = id;
    this.session.confirm(id, approved);
  }

  answer(id: string, values: Record<string, string>) {
    this.session.answer(id, values);
  }

  /** The screen closed. Stop now unless an approved run is in flight; then stop right after it ends. */
  close() {
    this.open = false;
    if (!this.inFlight) this.session.cancel();
  }

  /** The user pressed Cancel. Only offered before any approval. */
  cancel() {
    this.session.cancel();
  }
}

/** What to do with an approved run's toast. Styles are names so this file stays free of Raycast runtime imports. */
export type ToastUpdate = "hide" | { style: "success" | "failure"; title: string; receipt?: Receipt };

/**
 * Follows the events after one approved run and says once how its toast ends:
 * the charge from the receipt, the error, or hidden when the run ended with nothing to report.
 * A new Confirm, a question or the end of the turn also ends it, so a spinner never sits over the next screen.
 */
export class RunToast {
  private settled = false;
  private failed = false;

  constructor(readonly runId: string) {}

  get done() {
    return this.settled;
  }

  next(event: AgentEvent): ToastUpdate | undefined {
    if (this.settled) return undefined;
    if (event.type === "receipt") return this.end(receiptToast(event.receipt));
    if (event.type === "error") return this.end({ style: "failure", title: errorTitle(event.code) });
    if (event.type === "step" && event.id === this.runId) {
      if (event.status === "done") return this.end("hide");
      if (event.status === "failed") this.failed = true;
      return undefined;
    }
    if (event.type === "program_delta") return undefined;
    return this.end(this.failed ? { style: "failure", title: "Run stopped" } : "hide");
  }

  private end(update: ToastUpdate) {
    this.settled = true;
    return update;
  }
}

/** The receipt's toast. The charge text comes only from the receipt. */
export function receiptToast(receipt: Receipt): ToastUpdate {
  return { style: receiptFailed(receipt) ? "failure" : "success", title: chargeToast(receipt), receipt };
}
