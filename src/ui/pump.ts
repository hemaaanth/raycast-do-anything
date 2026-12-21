// Reads one agent session's events. Pure: no Raycast imports, so it is tested directly.
import type { AgentEvent, AgentSession } from "../agent/types";
import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import { errorTitle } from "./errors";
import { receiptFailed } from "./tools";
import { isScript, runStepIds, scriptStepIds } from "./session";
import { chargeToast } from "./wording";

/** `open` is false after the screen closed. The listener still hears how an approved run ends. */
export type PumpListener = (event: AgentEvent, open: boolean) => void;

/**
 * Closing the screen stops the agent, except for runs the user already approved.
 * Those runs are at Monid: each one finishes and records its receipt, and only then does the agent stop.
 * A batch stays in flight until every run step (`<id>:1`, `<id>:2`, …) has its done or failed step.
 * A script may make fewer calls than allowed, so it stays in flight until the agent moves on to anything else.
 */
export class AgentPump {
  private open = true;
  /** Run step ids that were approved and have no done or failed step yet. */
  private readonly pending = new Set<string>();
  /** The last approved run failed: its receipt or error may still follow. Keep the agent alive for that one event. */
  private trailing = false;
  private readonly batches = new Map<string, string[]>();
  private readonly scripts = new Map<string, Set<string>>();
  /** The call step ids of an approved script that may still be running. */
  private script?: Set<string>;

  constructor(
    private readonly session: AgentSession,
    private readonly listener: PumpListener,
    private readonly toErrorEvent: (error: unknown) => AgentEvent,
  ) {}

  /** An approved run has not reached its end yet. */
  get running() {
    return this.pending.size > 0 || this.trailing || !!this.script;
  }

  async start() {
    try {
      for await (const event of this.session.events) {
        if (event.type === "confirm_needed") {
          if (isScript(event)) this.scripts.set(event.id, new Set(scriptStepIds(event)));
          else this.batches.set(event.id, runStepIds(event));
        }
        this.track(event);
        this.listener(event, this.open);
        if (!this.open && !this.running) break;
      }
    } catch (error) {
      this.clear();
      this.listener(this.toErrorEvent(error), this.open);
    }
    this.clear();
    if (!this.open) this.session.cancel();
  }

  private track(event: AgentEvent) {
    if (this.script) {
      if (event.type === "receipt" || event.type === "program_delta") return;
      if (event.type === "step" && this.script.has(event.id)) return;
      this.script = undefined;
    }
    if (event.type === "step" && this.pending.has(event.id)) {
      if (event.status === "active") return;
      this.pending.delete(event.id);
      if (!this.pending.size) this.trailing = event.status === "failed";
      return;
    }
    if (event.type === "program_delta") return;
    if (this.trailing) this.trailing = false;
    else if (event.type === "error" || event.type === "done") this.clear();
  }

  private clear() {
    this.pending.clear();
    this.trailing = false;
    this.script = undefined;
  }

  decide(id: string, approved: boolean) {
    if (approved) {
      this.trailing = false;
      const script = this.scripts.get(id);
      if (script) this.script = script;
      else for (const step of this.batches.get(id) ?? [id]) this.pending.add(step);
    }
    this.session.confirm(id, approved);
  }

  answer(id: string, values: Record<string, string>) {
    this.session.answer(id, values);
  }

  /** The screen closed. Stop now unless approved runs are in flight; then stop right after they end. */
  close() {
    this.open = false;
    if (!this.running) this.session.cancel();
  }

  /** The user pressed Cancel. Only offered before any approval. */
  cancel() {
    this.session.cancel();
  }
}

/** What to do with an approved run's toast. Styles are names so this file stays free of Raycast runtime imports. */
export type ToastUpdate =
  | "hide"
  /** `receipts` asks for a "Show Receipts" action that opens the Receipts command (used for a batch). */
  | { style: "success" | "failure"; title: string; receipt?: Receipt; receipts?: boolean };

/**
 * Follows the events after one approval and says once how its toast ends:
 * the charge from the receipt, the error, or hidden when the run ended with nothing to report.
 * A batch ends when every run has its done or failed step; its toast sums only what the receipts report.
 * A new Confirm, a question or the end of the turn also ends it, so a spinner never sits over the next screen.
 */
export class RunToast {
  private settled = false;
  private failed = 0;
  private readonly pending: Set<string>;
  private readonly receipts: Receipt[] = [];
  /** Script calls that ended, by step id. */
  private readonly calls = new Set<string>();

  /**
   * `options.script`: `stepIds` are every call the script may make. It may make fewer, so the toast ends
   * when the agent moves on, with the calls and charges that really happened.
   */
  constructor(
    readonly runId: string,
    private readonly stepIds: readonly string[] = [runId],
    private readonly options: { script?: boolean } = {},
  ) {
    this.pending = new Set(stepIds);
  }

  get done() {
    return this.settled;
  }

  private get batch() {
    return this.stepIds.length > 1;
  }

  next(event: AgentEvent): ToastUpdate | undefined {
    if (this.settled) return undefined;
    if (event.type === "error") return this.end({ style: "failure", title: errorTitle(event.code) });
    if (this.options.script) return this.scriptNext(event);
    if (event.type === "receipt") {
      if (!this.batch) return this.end(receiptToast(event.receipt));
      this.receipts.push(event.receipt);
      return undefined;
    }
    if (event.type === "step" && this.pending.has(event.id)) {
      if (event.status === "active") return undefined;
      if (event.status === "failed") this.failed += 1;
      if (!this.batch) return event.status === "done" ? this.end("hide") : undefined;
      this.pending.delete(event.id);
      return this.pending.size ? undefined : this.end(batchToast(this.stepIds.length, this.failed, this.receipts));
    }
    if (event.type === "program_delta") return undefined;
    // In a batch, other steps may arrive while runs are still out. They do not end it.
    if (this.batch && event.type === "step" && this.pending.size) return undefined;
    if (this.batch && this.receipts.length)
      return this.end(batchToast(this.stepIds.length, this.failed, this.receipts));
    return this.end(this.failed ? { style: "failure", title: "Run stopped" } : "hide");
  }

  private scriptNext(event: AgentEvent): ToastUpdate | undefined {
    if (event.type === "program_delta") return undefined;
    if (event.type === "receipt") {
      this.receipts.push(event.receipt);
      return undefined;
    }
    if (event.type === "step" && this.pending.has(event.id)) {
      if (event.status !== "active" && !this.calls.has(event.id)) {
        this.calls.add(event.id);
        if (event.status === "failed") this.failed += 1;
      }
      return undefined;
    }
    const count = Math.max(this.calls.size, this.receipts.length);
    return this.end(count ? batchToast(count, this.failed, this.receipts) : "hide");
  }

  private end(update: ToastUpdate) {
    this.settled = true;
    return update;
  }
}

/** A batch's toast. The total is the sum of reported charges only; any missing charge sends the user to Receipts. */
export function batchToast(count: number, failed: number, receipts: readonly Receipt[]): ToastUpdate {
  const failedCount = Math.max(failed, receipts.filter(receiptFailed).length);
  if (failedCount) return { style: "failure", title: `${failedCount} of ${count} runs failed`, receipts: true };
  if (receipts.length && receipts.every((receipt) => receipt.source === "replay"))
    return { style: "success", title: `Replay of ${count} runs, nothing charged now`, receipts: true };
  const reported = receipts.map((receipt) => receipt.reportedCostMicros);
  if (receipts.length === count && reported.every((micros): micros is number => micros !== null))
    return {
      style: "success",
      title: `Charged ${formatMicros(reported.reduce((sum, micros) => sum + micros, 0))} for ${count} runs`,
      receipts: true,
    };
  return { style: "success", title: `${count} runs done. Check Receipts for charges`, receipts: true };
}

/** The receipt's toast. The charge text comes only from the receipt. */
export function receiptToast(receipt: Receipt): ToastUpdate {
  return { style: receiptFailed(receipt) ? "failure" : "success", title: chargeToast(receipt), receipt };
}
