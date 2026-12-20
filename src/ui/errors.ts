import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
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

/** The one main action on an agent error screen. */
export type ErrorAction = "preferences" | "imessage" | "email" | "wallet" | "retry";

export function errorAction(code: string): ErrorAction {
  switch (code) {
    case "NO_LLM":
    case "NoLLMError":
    case "BAD_KEY":
    case "AUTH":
    case "DAILY_LIMIT":
      return "preferences";
    case "OWNER_IMESSAGE_SETUP":
      return "imessage";
    case "OWNER_EMAIL_SETUP":
      return "email";
    case "NO_FUNDS":
    case "WALLET_INSUFFICIENT_FUNDS":
      return "wallet";
    default:
      return "retry";
  }
}

export function errorTitle(code: string) {
  switch (code) {
    case "NO_LLM":
    case "NoLLMError":
      return "Choose an AI provider";
    case "AUTH":
      return "Check your AI provider key";
    case "RATE_LIMITED":
      return "The AI provider is busy";
    case "PROVIDER_DOWN":
      return "The AI provider is not responding";
    case "MALFORMED_OUTPUT":
      return "The AI returned an answer Do Anything could not read";
    case "OWNER_IMESSAGE_SETUP":
      return "Connect your iMessage first";
    case "OWNER_EMAIL_SETUP":
      return "Set up email first";
    case "TIMEOUT":
      return "This took too long";
    case "RUN_LIMIT":
      return "Too many tool runs";
    case "DECLINED":
      return "Cancelled. Nothing was run.";
    case "UNSUPPORTED":
      return "No tool with a supported price";
    case "RATE_LIMIT":
      return "Monid is busy";
    case "BAD_KEY":
      return "Check your Monid API key";
    case "DAILY_LIMIT":
      return "Daily Spend Limit Reached";
    case "NO_ANSWER":
      return "No answer this time";
    default:
      return "Could not finish this request";
  }
}

/** Turn anything the agent throws, including NoLLMError before a session exists, into an error event. */
export function agentErrorEvent(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : error instanceof Error && error.name !== "Error"
        ? error.name
        : "AGENT";
  const message = error instanceof Error ? error.message : "Something went wrong.";
  return { type: "error" as const, code, message };
}

/**
 * Plain words for an agent error. The iMessage gate reports a state code such as
 * "iMessage waiting_for_owner_text +15550100"; the screen never prints that code.
 */
export function errorMessage(code: string, message: string) {
  if (code !== "OWNER_IMESSAGE_SETUP") return message;
  const match = /^iMessage (\w+)(?: (\S+))?$/.exec(message.trim());
  if (!match) return message;
  switch (match[1]) {
    case "waiting_for_owner_text":
      return match[2]
        ? `Text ${match[2]} once from your iPhone, then try again.`
        : "Text your iMessage number once from your iPhone, then try again.";
    case "needs_assignment":
      return "Get your free iMessage number in iMessage setup, then try again.";
    case "needs_owner_handle":
      return "Set Your Phone or Your Email in preferences, then try again.";
    default:
      return "Finish iMessage setup, then try again.";
  }
}

/** The daily-limit screen copy. Both numbers come from the ledger and preferences, never from the model. */
export function dailyLimitCopy(committedMicros: number, capMicros: number) {
  return `You have used ${formatMicros(committedMicros)} of ${formatMicros(capMicros)} today. Raise the limit in preferences or try tomorrow.`;
}

/** True when this run, on top of today's committed spend, would pass the daily cap. */
export function overDailyLimit(committedMicros: number, maxCostMicros: number, capMicros: number) {
  return committedMicros + maxCostMicros > capMicros;
}
