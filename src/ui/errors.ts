import type { Receipt } from "../core/contracts";
import { MonidError } from "../core/monid";

export type RunFailure =
  | { kind: "no-funds" }
  | { kind: "receipt"; receipt: Receipt; message: string }
  | { kind: "message"; title: string; message: string };

/** Map a failed confirmed run to what the user should see next. */
export function runFailure(error: unknown): RunFailure {
  if (error instanceof MonidError) {
    if (error.code === "NO_FUNDS") return { kind: "no-funds" };
    if (error.receipt) return { kind: "receipt", receipt: error.receipt, message: error.message };
    const titles: Partial<Record<MonidError["code"], string>> = {
      BAD_KEY: "Check your Monid API key",
      RATE_LIMIT: "Monid is busy",
      MAX_COST_EXCEEDED: "Price above your approved cap",
      TIMEOUT: "Still waiting on Monid",
      NETWORK: "Could not reach Monid",
    };
    return { kind: "message", title: titles[error.code] ?? "Run failed", message: error.message };
  }
  return { kind: "message", title: "Run not started", message: (error as Error)?.message || String(error) };
}
