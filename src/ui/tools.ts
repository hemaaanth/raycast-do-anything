// Pure helpers that make a Monid tool read well on Confirm and Working: a name, an icon, a short input
// summary, the price tag and the run button title. No @raycast/api values here, only names, so tests stay plain.
import type { Color, Icon } from "@raycast/api";
import type { Receipt, ToolDescriptor, ToolInput } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import type { RunnablePrice } from "./ConfirmView";
import { runStepIds, type ConfirmRun, type SessionState, type StepEvent } from "./session";
import { inputRows, isPending, messageRows, subjectOf, truncate } from "./wording";

type ToolLike = Pick<ToolDescriptor, "provider" | "endpoint"> & Partial<Pick<ToolDescriptor, "title" | "categories">>;

export interface ToolLook {
  icon: keyof typeof Icon;
  tint: keyof typeof Color;
}

/** Brand spelling for the providers Do Anything meets most. Others are title-cased. */
const brands: Record<string, string> = {
  agentmail: "AgentMail",
  agentline: "AgentLine",
  crawl4ai: "Crawl4AI",
  dataforseo: "DataForSEO",
  exa: "Exa",
  lob: "Lob",
  photon: "Photon",
};
const verbs = new Set(["send", "create", "list", "get", "search", "update", "delete", "read"]);
/** Path parts that name a protocol or a family, not a source. */
const generic = new Set(["v1", "v2", "api", "x402", "serp"]);
const small = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);

const titleWord = (word: string) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word);

/** True for a short Title Case name such as "Send Email Message"; false for a sentence. */
function readsAsName(title: string) {
  const words = title.trim().split(/\s+/);
  if (!title.trim() || title.length > 32 || words.length > 5 || /[.!?:;]$/.test(title.trim())) return false;
  return words.every((word, i) => !/^[a-z]/.test(word) || (i > 0 && small.has(word)));
}

/** A clean human name: Monid's title when it reads as a name, else provider and endpoint, such as "Open-Meteo Forecast". */
export function toolName(tool: ToolLike): string {
  if (tool.title && readsAsName(tool.title)) return tool.title.trim();
  const parts = tool.endpoint
    .split("/")
    .filter((part) => part && !part.startsWith("{"))
    .map((part) => part.toLowerCase());
  const brand = brands[tool.provider.toLowerCase()] ?? tool.provider.split(/[-_.]/).map(titleWord).join(" ");
  // "/open-meteo/forecast": the first part names the real source, so it replaces the provider.
  const lead = parts.length > 1 && !generic.has(parts[0]) && /[-\d]/.test(parts[0]) ? parts.shift()! : undefined;
  if (parts.length > 1 && generic.has(parts[0])) parts.shift();
  // "/messages/send" reads better as "Send Messages".
  if (parts.length > 1 && verbs.has(parts.at(-1)!)) parts.unshift(parts.pop()!);
  const words = parts.flatMap((part) => part.split(/[-_]+/)).map(titleWord);
  const head = lead ? lead.split("-").map(titleWord).join("-") : brand;
  return [head, ...words].join(" ").trim() || brand;
}

const looks: [RegExp, ToolLook][] = [
  [/weather|forecast|meteo/, { icon: "Cloud", tint: "Blue" }],
  [/flight|airline|airport|travel/, { icon: "Airplane", tint: "Blue" }],
  [/agentic-email|e-?mail|inbox|physical-mail|letter/, { icon: "Envelope", tint: "Blue" }],
  [/agentic-phone|sms|phone|voice|call/, { icon: "Phone", tint: "Green" }],
  [/messag|imessage|telegram|chat/, { icon: "Message", tint: "Green" }],
  [/maps?\b|places?|geo|location|google-maps/, { icon: "Map", tint: "Green" }],
  [/web-search|search|crawl|scrape/, { icon: "Globe", tint: "Purple" }],
  [/stock|finance|crypto|market|price/, { icon: "LineChart", tint: "Orange" }],
  [/image|photo|picture/, { icon: "Image", tint: "Magenta" }],
  [/calendar|event|schedule/, { icon: "Calendar", tint: "Red" }],
];

/** A semantic icon and tint picked from the tool's categories, provider and endpoint. */
export function toolLook(tool: ToolLike): ToolLook {
  const haystack = [...(tool.categories ?? []), tool.provider, tool.endpoint].join(" ").toLowerCase();
  return looks.find(([pattern]) => pattern.test(haystack))?.[1] ?? { icon: "Bolt", tint: "Yellow" };
}

/** Keys that name who a message goes to, or that the recipient row already shows. */
const hiddenKeys = /^(to|cc|bcc|recipients?|phone|phones|phone_?number|subject|inbox_?id)$/i;

/** A compact summary of the input, such as "New York · 3 days". Message text is left out. */
export function inputSummary(input: ToolInput, max = 60): string {
  const parts: string[] = [];
  for (const row of inputRows(input)) {
    const key = row.label.replace(/\s+/g, "_");
    if (hiddenKeys.test(key) || !row.value.trim() || row.value === "false" || row.value === "null") continue;
    if (row.value === "true") parts.push(row.label);
    else if (/^-?\d+(\.\d+)?$/.test(row.value)) parts.push(`${row.value} ${row.label.toLowerCase()}`);
    else parts.push(truncate(row.value, 32));
    if (parts.length === 3) break;
  }
  return truncate(parts.join(" · "), max);
}

/** The one price tag on Confirm: "Exact · $0.00095", "Est. · $0.001" or "$0.00 (free)". */
export function priceTag(price: RunnablePrice): string {
  if (price.kind === "exact") return price.maxCostMicros === 0 ? "$0.00 (free)" : `Exact · ${price.short}`;
  return `Est. · ${formatMicros(price.maxCostMicros)}`;
}

/** The running toast's message: "$0.00095", or "Est. $0.005 for 5 results" so an estimate never reads as a charge. */
export function toastPrice(price: RunnablePrice): string {
  return price.kind === "estimate" ? `Est. ${price.short}` : price.short;
}

/** What a send does, by channel. */
export function sendVerb(tool: ToolLike): string {
  const categories = tool.categories ?? [];
  if (categories.includes("agentic-email")) return "Send Email";
  if (categories.includes("agentic-phone")) return "Send Text";
  if (categories.includes("agentic-messaging")) return "Send Message";
  return "Send";
}

/** The ↵ action on Confirm: "Run ($0.00095)", "Run (about $0.001)", "Run (Free)" or "Send Email (about $0.001)". */
export function runTitle(price: RunnablePrice, tool: ToolLike, isSend: boolean): string {
  const verb = isSend ? sendVerb(tool) : "Run";
  if (price.kind === "exact") return price.maxCostMicros === 0 ? `${verb} (Free)` : `${verb} (${price.short})`;
  return `${verb} (about ${formatMicros(price.maxCostMicros)})`;
}

/** A batch row's price tag: the exact price, "Free" for $0, or "up to $X" for an estimate. */
export function batchTag(price: RunnablePrice): { value: string; tint: "Green" | "Blue" | "Orange" } {
  if (price.kind === "estimate") return { value: `up to ${formatMicros(price.maxCostMicros)}`, tint: "Orange" };
  return price.maxCostMicros === 0 ? { value: "Free", tint: "Green" } : { value: price.short, tint: "Blue" };
}

function totalText(totalMicros: number, estimate: boolean) {
  if (totalMicros === 0) return "Free";
  return estimate ? `up to ${formatMicros(totalMicros)}` : formatMicros(totalMicros);
}

/** "3 tools · Total $0.0709". The total is the event's, never summed in the UI. */
export function batchHeading(count: number, totalMicros: number, estimate: boolean) {
  return `${count} tools · Total ${totalText(totalMicros, estimate)}`;
}

/** "Run 3 Tools · $0.0709". */
export function batchRunTitle(count: number, totalMicros: number, estimate: boolean) {
  return `Run ${count} Tools · ${totalText(totalMicros, estimate)}`;
}

/** The toast title the moment ↵ is pressed. */
export function runningTitle(tool: ToolLike, isSend: boolean): string {
  if (!isSend) return `Running ${toolName(tool)}…`;
  const verb = sendVerb(tool);
  return verb === "Send" ? "Sending…" : `Sending ${verb.slice(5).toLowerCase()}…`;
}

/** The short section title on Confirm. */
export function confirmHeading(tool: ToolLike, isSend: boolean): string {
  if (!isSend) return "Run Once";
  return (
    { "Send Email": "Send an Email", "Send Text": "Send a Text", "Send Message": "Send a Message" }[sendVerb(tool)] ??
    "Send"
  );
}

/** A short preview of the message text for the recipient row. */
export function messagePreview(input: ToolInput, max = 60): string | undefined {
  const text = subjectOf(input) ?? messageRows(input)[0]?.value;
  return text ? truncate(text, max) : undefined;
}

/** A tool id such as "crawl4ai/open-meteo/forecast" back to provider and endpoint. */
export function splitToolId(id: string): ToolLike | undefined {
  const split = id.indexOf("/");
  if (split > 0 && split < id.length - 1) return { provider: id.slice(0, split), endpoint: id.slice(split) };
}

/** Monid ended the run without success. A pending receipt (for example a submitted email) is not a failure. */
export function receiptFailed(receipt: Pick<Receipt, "status">) {
  return !isPending(receipt) && receipt.status !== "COMPLETED";
}

/** One row on the Working list. Icon and tint are Raycast names; the screen maps them. */
export interface WorkRow {
  id: string;
  icon: keyof typeof Icon;
  tint?: keyof typeof Color;
  title: string;
  subtitle?: string;
  active: boolean;
  /** A finished run's real cost, or why it failed. */
  tag?: { value: string; tint: keyof typeof Color };
  /** Quiet text after the tag, such as how long the run took. */
  note?: string;
}

const kindIcon: Record<StepEvent["kind"], keyof typeof Icon> = {
  discover: "MagnifyingGlass",
  inspect: "Coins",
  run: "Bolt",
  render: "AppWindowGrid2x2",
};

/** "Running crawl4ai/open-meteo/forecast" reads as "Running Open-Meteo Forecast". */
function prettyLabel(label: string) {
  const match = /^(Running|Ran) (\S+\/\S*)$/.exec(label);
  const tool = match && splitToolId(match[2]);
  return tool ? `${match[1]} ${toolName(tool)}` : label;
}

/** A detail that is only a tool id reads as the tool's name. */
function prettyDetail(detail?: string) {
  const tool = detail && !/\s/.test(detail) ? splitToolId(detail) : undefined;
  return tool ? toolName(tool) : detail;
}

/** "820 ms", "14.2 s". */
export function formatMs(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The cost a finished run reports: "$0.06", "Free", or "Cost not reported". Never a guess. */
export function costTag(micros: number | null | undefined): NonNullable<WorkRow["tag"]> {
  if (micros === null || micros === undefined) return { value: "Cost not reported", tint: "SecondaryText" };
  return { value: micros === 0 ? "Free" : formatMicros(micros), tint: "Green" };
}

type RunLike = Pick<ConfirmRun, "input" | "isSend"> & { id: string; tool: ToolLike; purpose?: string };

/**
 * The row for an approved run, built from what Confirm showed.
 * In a batch the title and subtitle are the Confirm row's, so the row stays in place and only its state changes.
 */
export function runRow(
  run: RunLike,
  status: StepEvent["status"],
  options: { step?: StepEvent; receipt?: Receipt; batch?: boolean } = {},
): WorkRow {
  const { step, receipt, batch } = options;
  const name = toolName(run.tool);
  const subtitle = (batch && run.purpose) || inputSummary(run.input) || undefined;
  const base = { id: run.id, subtitle };
  const note = step?.ms !== undefined ? formatMs(step.ms) : undefined;
  if (status === "done")
    return {
      ...base,
      icon: "CheckCircle",
      tint: "Green",
      title: batch ? name : run.isSend ? `Sent with ${name}` : `Ran ${name}`,
      active: false,
      tag: costTag(step?.costMicros ?? receipt?.reportedCostMicros),
      note,
    };
  if (status === "failed")
    return {
      ...base,
      icon: "XMarkCircle",
      tint: "Red",
      title: batch ? name : `${name} Failed`,
      subtitle: step?.detail ? truncate(prettyDetail(step.detail) ?? step.detail, 60) : subtitle,
      active: false,
      tag: { value: "Failed", tint: "Red" },
      note,
    };
  const look = toolLook(run.tool);
  return {
    ...base,
    icon: look.icon,
    tint: look.tint,
    title: batch ? name : run.isSend ? `Sending with ${name}` : `Running ${name}`,
    active: true,
  };
}

/**
 * The Working list, icon first. The approved runs' rows are built from the Confirm event itself,
 * so they show in the same frame as the key press, in Confirm order, before the agent's next step arrives.
 * Discover, inspect and render steps stay as quiet rows above and below.
 */
export function workingRows(state: SessionState): WorkRow[] {
  const approved = state.confirm?.decision === "approved" ? state.confirm : undefined;
  const ids = approved ? runStepIds(approved) : [];
  const batch = ids.length > 1;
  const receipt = approved && !batch ? state.receipts.find((r) => r.at > approved.at) : undefined;
  const runRows = () =>
    approved!.runs.map((run, index) => {
      const step = state.steps.find((item) => item.id === ids[index]);
      // For one run the receipt is the truth: it ends the run row even before the agent's "done" step.
      const status = receipt ? (receiptFailed(receipt) ? "failed" : "done") : (step?.status ?? "active");
      return runRow({ ...run, id: ids[index] }, status, { step, receipt, batch });
    });
  const rows: WorkRow[] = [];
  let placed = false;
  for (const step of state.steps) {
    if (ids.includes(step.id)) {
      if (!placed) rows.push(...runRows());
      placed = true;
      continue;
    }
    // A free run needs no Confirm, and an earlier batch's runs outlive its Confirm. Show their real cost the same way.
    const tool = step.kind === "run" && step.tool ? splitToolId(step.tool) : undefined;
    if (tool) {
      rows.push(runRow({ id: step.id, tool, input: {}, isSend: false }, step.status, { step }));
      continue;
    }
    const base = { id: step.id, title: prettyLabel(step.label), subtitle: prettyDetail(step.detail) };
    if (step.status === "done") rows.push({ ...base, icon: "CheckCircle", tint: "Green", active: false });
    else if (step.status === "failed") rows.push({ ...base, icon: "XMarkCircle", tint: "Red", active: false });
    else rows.push({ ...base, icon: kindIcon[step.kind], tint: "Blue", active: true });
  }
  if (approved && !placed) rows.push(...runRows());
  const ended = state.done || state.cancelled || !!state.error;
  if (!ended && !rows.some((row) => row.active))
    rows.push({
      id: "planning",
      icon: "Stars",
      tint: "Purple",
      title: rows.length ? "Planning Next Step" : "Planning",
      active: true,
    });
  return rows;
}
