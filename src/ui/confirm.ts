// The one place a confirmed run starts. One Confirm screen holds one idempotency key,
// made when the screen opens and reused by every retry, so Monid never runs it twice.
import { randomUUID } from "node:crypto";
import type { Query, QueryResult } from "../core/contracts";

export interface Approval {
  query: Query;
  maxCostMicros: number;
  idempotencyKey: string;
  maxResults?: number;
}
export type Execute = (approval: Approval, signal: AbortSignal) => Promise<QueryResult>;

export type ConfirmOutcome =
  | { status: "ran"; result: QueryResult }
  | { status: "failed"; error: unknown }
  | { status: "busy" }
  | { status: "done" }
  | { status: "cancelled" };

export class ConfirmController {
  readonly idempotencyKey: string;
  private state: "idle" | "running" | "done" | "cancelled" = "idle";
  private abort = new AbortController();

  constructor(
    private readonly execute: Execute,
    private readonly approval: Omit<Approval, "idempotencyKey">,
    makeKey: () => string = randomUUID,
  ) {
    this.idempotencyKey = makeKey();
  }

  get running() {
    return this.state === "running";
  }

  /** Runs at most once. A second press while running, or after success, does nothing. */
  async confirm(): Promise<ConfirmOutcome> {
    if (this.state === "running") return { status: "busy" };
    if (this.state === "done") return { status: "done" };
    if (this.state === "cancelled") return { status: "cancelled" };
    this.state = "running";
    try {
      const result = await this.execute({ ...this.approval, idempotencyKey: this.idempotencyKey }, this.abort.signal);
      this.state = "done";
      return { status: "ran", result };
    } catch (error) {
      // Failed runs may be retried; the same key lets Monid return the original run.
      if (this.state === "running") this.state = "idle";
      return { status: "failed", error };
    }
  }

  /**
   * Leaving the screen before confirming runs nothing. A run already submitted keeps going,
   * so its receipt still reaches the ledger.
   */
  cancel() {
    if (this.state !== "idle") return;
    this.state = "cancelled";
    this.abort.abort();
  }
}
