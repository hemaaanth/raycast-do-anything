// Plain-text wording shared by the command screens. Every amount goes through formatMicros.
// Nothing here estimates a cost: prices come from Monid inspect, charges from billing.reportedCost.
import {
  classifyPrice,
  type PriceClassification,
  type Receipt,
  type ToolDescriptor,
  type ToolInput,
  type ToolPrice,
} from "../core/contracts";
import { formatMicros } from "../core/ledger";

export type PriceBlock =
  | { kind: "exact"; title: string; short: string; detail: string; confirmTitle: string; maxCostMicros: number }
  | {
      kind: "estimate";
      title: string;
      short: string;
      detail: string;
      confirmTitle: string;
      maxCostMicros: number;
      maxResults: number;
    }
  | { kind: "unsupported"; title: string; detail: string };

/** Price wording for a raw Monid price. "Exact" appears only for PER_CALL prices. */
export function priceFor(
  price: ToolPrice | null | undefined,
  maxResults = 1,
  noun?: string,
  emailSend = false,
): PriceBlock {
  return priceBlock(classifyPrice(price), maxResults, price?.type, noun, emailSend);
}

/** What one billed result is called. An email tool bills one result per address. */
export function resultNoun(tool: Pick<ToolDescriptor, "categories">) {
  return tool.categories?.includes("agentic-email") ? "email" : "result";
}

/** The AgentMail send tool. Its Confirm button says what it does: Send Email. */
export function isEmailSend(tool: Pick<ToolDescriptor, "provider" | "endpoint">) {
  return tool.provider === "agentmail" && tool.endpoint === "/send-messages";
}

export function priceBlock(
  kind: PriceClassification,
  maxResults = 1,
  priceType?: string,
  noun = "result",
  emailSend = false,
): PriceBlock {
  if (kind.kind === "exact") {
    const amount = formatMicros(kind.amountMicros);
    return {
      kind: "exact",
      title: kind.amountMicros === 0 ? "Exact price: $0.00 (free)" : `Exact price: ${amount}`,
      short: kind.amountMicros === 0 ? "$0.00 (free)" : amount,
      detail: "Monid charges this amount once per call.",
      confirmTitle: kind.amountMicros === 0 ? "Confirm and Run (Free)" : `Confirm and Run (${amount})`,
      maxCostMicros: kind.amountMicros,
    };
  }
  if (kind.kind === "estimate") {
    // Monid bills an estimate per result and the run cap does not bind it, so never say "up to" or "capped".
    const count = Math.max(1, Math.floor(maxResults));
    const total = formatMicros(kind.unitPriceMicros * count);
    const amount = `${total} for ${count} ${noun}${count === 1 ? "" : "s"}`;
    return {
      kind: "estimate",
      title: `Estimated price: ${amount}`,
      short: amount,
      detail: "Monid bills per result and reports the final charge. The estimate is not a hard limit.",
      confirmTitle: emailSend ? `Send Email (est. ${total})` : `Confirm and Run (est. ${total})`,
      maxCostMicros: kind.unitPriceMicros * count,
      maxResults: count,
    };
  }
  return {
    kind: "unsupported",
    title: "Price not supported",
    detail: priceType
      ? `This tool is priced “${humanize(priceType)}”, which Do Anything cannot cap safely.`
      : "Monid did not report a price for this tool.",
  };
}

/** The same result-count keys the core runner validates. One send to one address is one result. */
const countKeys = ["maxResults", "max_results", "limit", "numResults"];
export function resultLimit(input: ToolInput): number {
  for (const location of ["body", "queryParams"]) {
    const values = input[location];
    if (!values || typeof values !== "object") continue;
    for (const key of countKeys) {
      const value = (values as Record<string, unknown>)[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
    }
  }
  return 1;
}

/** Monid has not finished these runs, so any charge is unknown. Never show a number for them. */
export function isPending(receipt: Pick<Receipt, "status">) {
  return receipt.status === "READY" || receipt.status === "RUNNING" || receipt.status === "STOPPING";
}

export function receiptCost(receipt: Pick<Receipt, "reportedCostMicros" | "source" | "status">): string {
  if (isPending(receipt)) return "Pending";
  const amount = formatMicros(receipt.reportedCostMicros);
  return receipt.source === "replay" ? `${amount} (replay, nothing charged now)` : amount;
}

export const statusText: Record<Receipt["status"], string> = {
  READY: "Pending",
  RUNNING: "Pending",
  STOPPING: "Pending",
  COMPLETED: "Completed",
  FAILED: "Failed",
  BLOCKED: "Blocked",
  STOPPED: "Stopped",
  TIMED_OUT: "Timed out",
};

export function toolId(tool: Pick<ToolDescriptor, "provider" | "endpoint">) {
  return tool.provider + tool.endpoint;
}

export function humanize(key: string) {
  const words = key
    .replace(/^(body|queryParams|pathParams)\./, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Long message text the user must read in full before approving a send. */
const messageKeys = new Set(["text", "body", "content", "message"]);

/** Flatten body, queryParams and pathParams into readable label/value rows. */
export function inputRows(input: ToolInput): { label: string; value: string }[] {
  return allRows(input).filter((row) => !row.message);
}

/** Message fields such as an email text, in full and with their line breaks. */
export function messageRows(input: ToolInput): { label: string; value: string }[] {
  return allRows(input).filter((row) => row.message);
}

/** A Markdown quote block that keeps every line of the text and renders none of it as Markdown. */
export function quoteBlock(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      line.trim()
        ? "> " +
          escapeMarkdown(line)
            .replace(/~/g, "\\~")
            .replace(/^(\s*)([-+=]|\d+[.)])/, "$1\\$2")
        : ">",
    )
    .join("\n");
}

function allRows(input: ToolInput): { label: string; value: string; message: boolean }[] {
  const rows: { label: string; value: string; message: boolean }[] = [];
  const visit = (value: unknown, path: string[]) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, inner] of Object.entries(value)) visit(inner, [...path, key]);
      return;
    }
    if (value === undefined) return;
    const text = Array.isArray(value)
      ? value.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))).join(", ")
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
    const key = path.slice(-1)[0] ?? "Value";
    rows.push({ label: humanize(key), value: text, message: typeof value === "string" && messageKeys.has(key) });
  };
  for (const location of ["pathParams", "queryParams", "body"]) visit(input[location], []);
  return rows;
}

/** Markdown-safe text for a table cell or paragraph. */
export function escapeMarkdown(text: string) {
  return text.replace(/([\\`*_{}[\]<>|#])/g, "\\$1").replace(/\r?\n/g, " ");
}

/** The subject line of an email or message, if the input has one. */
export function subjectOf(input: ToolInput) {
  return field(input, "subject");
}

export function truncate(text: string, max: number) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + "…" : flat;
}

export function relativeTime(timestamp: number, now = Date.now()) {
  const seconds = Math.round((now - timestamp) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function clockTime(timestamp: number) {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

function field(input: ToolInput, key: string) {
  const body = input.body && typeof input.body === "object" ? (input.body as Record<string, unknown>) : input;
  const value = body[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** One plain sentence saying what will happen. Recipients come from the owner preference only. */
export function actionSentence(
  tool: Pick<ToolDescriptor, "provider" | "endpoint" | "title" | "categories">,
  input: ToolInput,
  send: { isSend: boolean; recipient?: string },
): string {
  const categories = tool.categories ?? [];
  const to = send.recipient ?? "you";
  const subject = field(input, "subject");
  if (send.isSend && /send/i.test(tool.endpoint)) {
    if (categories.includes("agentic-email")) {
      const from = field(input, "inboxId");
      return `Send an email to ${to}${from ? ` from ${from}` : ""}${subject ? `, subject “${truncate(subject, 60)}”` : ""}.`;
    }
    if (categories.includes("agentic-phone")) return `Send a text message to ${to}.`;
    if (categories.includes("agentic-messaging")) return `Send a message to ${to}.`;
    return `Send to ${to} with ${toolId(tool)}.`;
  }
  if (send.isSend) return `${truncate(tool.title, 80).replace(/\.$/, "")} with ${toolId(tool)}.`;
  return `Run ${toolId(tool)} once with the input below.`;
}

/** The toast after a confirmed run. The number comes only from the core receipt. */
export function chargeToast(receipt: Pick<Receipt, "reportedCostMicros" | "status" | "source">) {
  if (receipt.source === "replay")
    return receipt.reportedCostMicros === null
      ? "Replay · No recorded charge. Nothing was charged now."
      : `Replay · Recorded charge ${formatMicros(receipt.reportedCostMicros)}. Nothing was charged now.`;
  if (isPending(receipt)) return "Submitted · Check Receipts for the charge";
  const charge =
    receipt.reportedCostMicros === null
      ? "Monid did not report a charge"
      : "Charged " + formatMicros(receipt.reportedCostMicros);
  if (receipt.status === "COMPLETED") return receipt.reportedCostMicros === null ? "Done · " + charge : charge;
  // A run that did not complete says so first. The amount, if any, is still only the receipt's.
  return `Run ${statusText[receipt.status].toLowerCase()} · ${charge}`;
}
