// Pure helpers that make a Monid tool read well on Confirm and Working: a name, an icon, a short input
// summary, the price tag and the run button title. No @raycast/api values here, only names, so tests stay plain.
import type { Color, Icon } from "@raycast/api";
import type { Receipt, ToolDescriptor, ToolInput } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import type { RunnablePrice } from "./ConfirmView";
import {
  isScript,
  runStepIds,
  scriptCall,
  scriptStepIds,
  type ConfirmRun,
  type SessionState,
  type StepEvent,
} from "./session";
import { inputRows, isPending, messageRows, subjectOf, truncate } from "./wording";

type ToolLike = Pick<ToolDescriptor, "provider" | "endpoint"> &
  Partial<Pick<ToolDescriptor, "title" | "categories" | "description">>;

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
  hunterio: "Hunter",
  lob: "Lob",
  photon: "Photon",
  serpapi: "SerpApi",
};
const verbs = new Set(["send", "create", "list", "get", "search", "update", "delete", "read", "find", "lookup"]);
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

/** The provider in clean form, such as "Hunter" or "SerpApi". No endpoint words. */
export function providerName(provider: string): string {
  return brands[provider.toLowerCase()] ?? provider.split(/[-_.]/).map(titleWord).join(" ");
}

/** Endpoint words that add nothing for a person, such as the "light" in "google-news-light". */
const noise = new Set(["light", "lite", "detail", "details", "v1", "v2", "v3", "api", "endpoint"]);

/**
 * What the tool does, in a few words, without the provider: "Funding", "Find Companies", "Google News".
 * Monid's title is used when it reads as a short name.
 */
export function toolTask(tool: ToolLike): string {
  const provider = new RegExp(`^${tool.provider.replace(/[^a-z0-9]/gi, "")}\\s+`, "i");
  // A title that starts with the provider ("Hunterio Companies Find") is the raw id spelled out; read the path instead.
  if (tool.title && readsAsName(tool.title) && !provider.test(tool.title.trim())) return tool.title.trim();
  const parts = tool.endpoint
    .split("/")
    .filter((part) => part && !part.startsWith("{") && !generic.has(part.toLowerCase()))
    .map((part) => part.toLowerCase());
  const last = parts.at(-1);
  if (!last) return providerName(tool.provider);
  // "/companies/find" reads better as "Find Companies".
  const picked = verbs.has(last) ? [last, parts.at(-2) ?? ""] : [last];
  const words = picked.flatMap((part) => part.split(/[-_]+/)).filter((word) => word && !noise.has(word));
  return words.map(titleWord).join(" ") || providerName(tool.provider);
}

/** How one run reads on Confirm, Working and Receipts: what it does, and who does it. */
export interface RunLabel {
  title: string;
  provider: string;
  /** The quiet second line: the provider, plus the tool's task when the title is the run's purpose. */
  subtitle: string;
  /** The full tool id, for the details screens. */
  id: string;
}

/** The ", up to 3 calls" the agent appends to a script run's purpose. */
const scriptLimit = /,\s*up to \d+ calls?\s*$/i;

/**
 * A send's title always comes from our code (sendVerb), never from the model's purpose text.
 * A read's title is the run's purpose when there is one, else what the tool does.
 * The subtitle is only the provider. One fact per slot.
 */
export function runLabel(run: { tool: ToolLike; purpose?: string; isSend?: boolean }): RunLabel {
  const provider = providerName(run.tool.provider);
  const id = run.tool.provider + run.tool.endpoint;
  if (run.isSend) return { title: sendVerb(run.tool), provider, subtitle: provider, id };
  // A script's purpose ends with its call limit, which has its own slot on screen.
  const purpose = run.purpose?.replace(scriptLimit, "").trim();
  const task = toolTask(run.tool);
  return { title: purpose ? truncate(purpose, 48) : task, provider, subtitle: provider, id };
}

/**
 * Icons by purpose, from generic words only. No provider names. Earlier rows win,
 * so "funding" beats "company" and "people" beats "profile".
 */
const looks: [RegExp, ToolLook][] = [
  [/weather|forecast|meteo|climate|temperature/, { icon: "Cloud", tint: "Blue" }],
  [/flight|airline|airport|travel|\bfares?\b|hotel|trip/, { icon: "Airplane", tint: "Blue" }],
  [/e-?mail|inbox|letter|physical-mail|\bmail\b/, { icon: "Envelope", tint: "Blue" }],
  [/sms|phone|voice|\bcalls?\b|\btext message/, { icon: "Phone", tint: "Green" }],
  [/messag|chat/, { icon: "Message", tint: "Green" }],
  [/fund|financ|invest|valuation|revenue|raised|\brounds?\b|acquisition/, { icon: "Coins", tint: "Yellow" }],
  [/stock|crypto|market|ticker|\bprices?\b|quote/, { icon: "LineChart", tint: "Orange" }],
  [/news|headline|article|press|blog/, { icon: "Megaphone", tint: "Red" }],
  [/people|person|contact|employee|founder|team|hiring|\bjobs?\b/, { icon: "Person", tint: "Magenta" }],
  [/compan|business|organi[sz]ation|\bfirms?\b|enrich|domain|profile|dossier/, { icon: "Building", tint: "Purple" }],
  [/\bcode|repo|commit|pull-request|developer|package|trending/, { icon: "Code", tint: "Orange" }],
  [/\bmaps?\b|places?|geo|location|address|nearby|restaurant|directions/, { icon: "Pin", tint: "Green" }],
  [/image|photo|picture/, { icon: "Image", tint: "Magenta" }],
  [/calendar|event|schedule/, { icon: "Calendar", tint: "Red" }],
  [/\bsend\b/, { icon: "Envelope", tint: "Blue" }],
  [/search|crawl|scrape|serp|\bweb\b|lookup|\bfind\b/, { icon: "MagnifyingGlass", tint: "Purple" }],
];

/** The neutral look when no word matches. */
export const neutralLook: ToolLook = { icon: "Bolt", tint: "SecondaryText" };

const sameLook = (a: ToolLook, b: ToolLook) => a.icon === b.icon && a.tint === b.tint;

/** Every look that fits, best first: the purpose, then the tool id and categories, then Monid's text. */
function lookCandidates(tool: ToolLike, purpose?: string): ToolLook[] {
  const texts = [
    // A script's ", up to 3 calls" is a limit, not what the tool does: it must not pick the phone look.
    purpose?.replace(scriptLimit, "") ?? "",
    [...(tool.categories ?? []), tool.endpoint.replace(/[/_]/g, " ")].join(" "),
    [tool.provider, tool.title ?? ""].join(" "),
    tool.description ?? "",
  ].map((text) => text.toLowerCase());
  const found: ToolLook[] = [];
  for (const text of texts)
    for (const [pattern, look] of looks)
      if (pattern.test(text) && !found.some((item) => sameLook(item, look))) found.push(look);
  return found.length ? found : [neutralLook];
}

/** A semantic icon and tint for one tool, picked from its purpose, id, categories and description. */
export function toolLook(tool: ToolLike, purpose?: string): ToolLook {
  return lookCandidates(tool, purpose)[0];
}

const spareTints: (keyof typeof Color)[] = ["Blue", "Green", "Purple", "Orange", "Magenta", "Red", "Yellow"];

/**
 * One look per run of one Confirm. Two runs with different purposes never share icon and tint:
 * the second takes its next fitting icon, else the same icon in a free tint.
 */
export function runLooks(runs: readonly { tool: ToolLike; purpose?: string }[]): ToolLook[] {
  const taken: { look: ToolLook; key: string }[] = [];
  return runs.map((run) => {
    const key = (run.purpose?.trim() || run.tool.provider + run.tool.endpoint).toLowerCase();
    const clash = (look: ToolLook) => taken.some((item) => item.key !== key && sameLook(item.look, look));
    const candidates = lookCandidates(run.tool, run.purpose);
    let look = candidates.find((candidate) => !clash(candidate));
    if (!look) {
      const tint = spareTints.find((spare) => !clash({ icon: candidates[0].icon, tint: spare }));
      look = { icon: candidates[0].icon, tint: tint ?? candidates[0].tint };
    }
    taken.push({ look, key });
    return look;
  });
}

/** Keys that name who a message goes to, or that the recipient row already shows. */
const hiddenKeys = /^(to|cc|bcc|recipients?|phone|phones|phone_?number|subject|inbox_?id)$/i;

/** The input's first facts, such as ["New York", "3 days"]. Message text is left out. */
export function inputFacts(input: ToolInput, max = 32): string[] {
  const parts: string[] = [];
  for (const row of inputRows(input)) {
    const key = row.label.replace(/\s+/g, "_");
    if (hiddenKeys.test(key) || !row.value.trim() || row.value === "false" || row.value === "null") continue;
    if (row.value === "true") parts.push(row.label);
    else if (/^-?\d+(\.\d+)?$/.test(row.value)) parts.push(`${row.value} ${row.label.toLowerCase()}`);
    else parts.push(truncate(row.value, max));
    if (parts.length === 3) break;
  }
  return parts;
}

/** The one price tag on Confirm: "$0.00095", "up to $0.001" or "Free". The tooltip says exact or estimate. */
export function priceTag(price: RunnablePrice): string {
  return batchTag(price).value;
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

/**
 * A batch row's price tag: the exact price, "Free" for $0, or "up to $X" for an estimate.
 * A script tool that may run more than once shows its cap for all calls: "up to $0.00045".
 */
export function batchTag(price: RunnablePrice): { value: string; tint: "Green" | "Blue" | "Orange" } {
  if (price.kind === "estimate") return { value: `up to ${formatMicros(price.maxCostMicros)}`, tint: "Orange" };
  if (price.maxCostMicros === 0) return { value: "Free", tint: "Green" };
  return (price.maxCalls ?? 1) > 1
    ? { value: `up to ${formatMicros(price.maxCostMicros)}`, tint: "Blue" }
    : { value: price.short, tint: "Blue" };
}

/** A script tool's parts of its cap: "3 calls × $0.00015". None for one call, so that row reads as a batch row. */
export function callsText(price: RunnablePrice): string | undefined {
  const calls = price.maxCalls ?? 1;
  return calls > 1 && price.kind === "exact" ? `${calls} calls × ${price.short}` : undefined;
}

/** A script's total is a limit, never a charge: "Up to $0.00059", or "Free". */
function scriptTotal(totalMicros: number) {
  return totalMicros === 0 ? "Free" : `up to ${formatMicros(totalMicros)}`;
}

/** The script section: title "2 Tools", subtitle "Up to $0.00059". The total is the event's, never summed here. */
export function scriptHeading(count: number, totalMicros: number) {
  const total = scriptTotal(totalMicros);
  return { title: `${count} ${count === 1 ? "Tool" : "Tools"}`, subtitle: total[0].toUpperCase() + total.slice(1) };
}

/** "Run Script (up to $0.00059)". */
export function scriptRunTitle(totalMicros: number) {
  return `Run Script (${scriptTotal(totalMicros)})`;
}

function totalText(totalMicros: number, estimate: boolean) {
  if (totalMicros === 0) return "Free";
  return estimate ? `up to ${formatMicros(totalMicros)}` : formatMicros(totalMicros);
}

/** The batch section: title "3 Tools", subtitle "Total $0.0709". The total is the event's, never summed in the UI. */
export function batchHeading(count: number, totalMicros: number, estimate: boolean) {
  return { title: `${count} Tools`, subtitle: `Total ${totalText(totalMicros, estimate)}` };
}

/** "Run 3 Tools ($0.0709)". */
export function batchRunTitle(count: number, totalMicros: number, estimate: boolean) {
  return `Run ${count} Tools (${totalText(totalMicros, estimate)})`;
}

/** The toast title the moment ↵ is pressed. */
export function runningTitle(tool: ToolLike, isSend: boolean, purpose?: string): string {
  if (!isSend) return `Running ${runLabel({ tool, purpose }).title}…`;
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
  /** Which call of a script tool this row is, when the tool may run more than once. */
  call?: number;
  /** Quiet text after the tag, such as how long the run took. */
  note?: string;
}

const kindIcon: Record<StepEvent["kind"], keyof typeof Icon> = {
  discover: "MagnifyingGlass",
  inspect: "Coins",
  run: "Bolt",
  render: "AppWindowGrid2x2",
};

/** "Running serpapi/google-news-light" reads as "Running Google News". */
function prettyLabel(label: string) {
  const match = /^(Running|Ran) (\S+\/\S*)$/.exec(label);
  const tool = match && splitToolId(match[2]);
  return tool ? `${match[1]} ${toolTask(tool)}` : label;
}

/** A bare tool id, or a comma list of them, as the agent puts in step details. */
function isToolIds(text: string) {
  return text.split(/,\s*/).every((part) => !/\s/.test(part) && !!splitToolId(part));
}

/**
 * A step detail as one plain fact. The agent joins a tool id and a reason with a dot;
 * the UI keeps the reason. A detail that is only a tool id becomes the provider name.
 */
export function plainDetail(detail?: string): string | undefined {
  if (!detail) return undefined;
  const parts = detail
    .split(/\s*[\u00b7|]\s*|\s+[\u2014\u2013]\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const facts = parts.filter((part) => !isToolIds(part));
  if (facts.length) return facts.join(". ");
  const tool = splitToolId(parts[0]?.split(/,\s*/)[0] ?? "");
  return tool ? providerName(tool.provider) : undefined;
}

/** The inspect step's price label as a quiet accessory: "$0.02 per call", "about $0.001 per result". */
function priceNote(label: string) {
  const exact = /^Price: (.+)$/.exec(label);
  if (exact) return exact[1];
  const estimate = /^Estimated price.*?[\u00b7:]\s*(\S+)\s*$/.exec(label);
  if (estimate) return `about ${estimate[1]} per result`;
  return label;
}

const priceLabel = /^(Price: |Estimated price|Unsupported pricing)/;

/** "820 ms", "14.2 s". */
export function formatMs(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The cost a finished run reports: "$0.06", "Free", or "Cost not reported". Never a guess. */
export function costTag(micros: number | null | undefined): NonNullable<WorkRow["tag"]> {
  if (micros === null || micros === undefined) return { value: "Cost not reported", tint: "SecondaryText" };
  return { value: micros === 0 ? "Free" : formatMicros(micros), tint: "Green" };
}

type RunLike = Pick<ConfirmRun, "input" | "isSend"> & { id: string; tool: ToolLike; purpose?: string; look?: ToolLook };

/**
 * The row for a run. Title and icon are the Confirm row's, so the row stays in place and only its state changes:
 * a spinner while it runs, then the real cost (or "Failed") as a tag. The provider is the quiet subtitle.
 */
export function runRow(
  run: RunLike,
  status: StepEvent["status"],
  options: { step?: StepEvent; receipt?: Receipt } = {},
): WorkRow {
  const { step, receipt } = options;
  const label = runLabel(run);
  const look = run.look ?? toolLook(run.tool, run.purpose);
  const base = { id: run.id, icon: look.icon, tint: look.tint, title: label.title, subtitle: label.subtitle };
  const note = step?.ms !== undefined ? formatMs(step.ms) : undefined;
  if (status === "done")
    return { ...base, active: false, tag: costTag(step?.costMicros ?? receipt?.reportedCostMicros), note };
  if (status === "failed") {
    const detail = step?.detail ? truncate(plainDetail(step.detail) ?? step.detail, 60) : undefined;
    return {
      ...base,
      subtitle: detail ?? label.subtitle,
      active: false,
      tag: { value: "Failed", tint: "Red" },
      note,
    };
  }
  return { ...base, active: true };
}

/**
 * The Working list, icon first. The approved runs' rows are built from the Confirm event itself,
 * so they show in the same frame as the key press, in Confirm order, before the agent's next step arrives.
 * Discover, inspect and render steps stay as quiet rows above and below.
 */
/**
 * A screen draft that failed validation is not an error when the agent went on: a later step
 * exists, or the run ended without an error. Only a final failure stays red.
 */
function repairedLater(state: SessionState, step: StepEvent) {
  const index = state.steps.indexOf(step);
  if (state.steps.slice(index + 1).some((later) => later.kind === "render" && later.id !== step.id)) return true;
  return !!state.done && !!state.program && !state.error && !state.cancelled;
}

/**
 * True once an approved script can make no more calls: the turn ended, a newer answer exists,
 * or the agent moved on to a step that is not one of the script's calls.
 */
export function scriptOver(state: SessionState, approved: NonNullable<SessionState["confirm"]>) {
  if (state.done || state.cancelled || state.error) return true;
  if (state.program && state.program.at > approved.at) return true;
  const ids = new Set(scriptStepIds(approved));
  const last = state.steps.findLastIndex((step) => ids.has(step.id));
  return last >= 0 && state.steps.slice(last + 1).some((step) => !ids.has(step.id));
}

/**
 * A script's rows: one row per real call, with that call's own charge and time.
 * A tool that may run more than once tags each call ("call 2"). A tool that was never called says so
 * once the script is over. Charges come only from the steps; the cap is never shown as a charge.
 */
function scriptRows(state: SessionState, approved: NonNullable<SessionState["confirm"]>): WorkRow[] {
  const ids = runStepIds(approved);
  const looks = runLooks(approved.runs);
  const over = scriptOver(state, approved);
  return approved.runs.flatMap((run, index) => {
    const look = looks[index];
    const many = (run.maxCalls ?? 1) > 1;
    const calls = state.steps
      .map((step) => ({ step, call: scriptCall(approved, index, step.id) }))
      .filter((item): item is { step: StepEvent; call: number } => item.call !== undefined)
      .sort((a, b) => a.call - b.call);
    if (!calls.length) {
      const row = runRow({ ...run, id: ids[index], look }, "active");
      return [over ? { ...row, active: false, tag: { value: "Not called", tint: "SecondaryText" } } : row];
    }
    return calls.map(({ step, call }) => ({
      ...runRow({ ...run, id: step.id, look }, step.status, { step }),
      ...(many ? { call } : {}),
    }));
  });
}

export function workingRows(state: SessionState): WorkRow[] {
  const approved = state.confirm?.decision === "approved" ? state.confirm : undefined;
  if (approved && isScript(approved))
    return withPlanning(
      state,
      placeRows(state, scriptStepIds(approved), () => scriptRows(state, approved)),
    );
  const ids = approved ? runStepIds(approved) : [];
  const batch = ids.length > 1;
  const receipt = approved && !batch ? state.receipts.find((r) => r.at > approved.at) : undefined;
  const looks = approved ? runLooks(approved.runs) : [];
  const runRows = () =>
    approved!.runs.map((run, index) => {
      const step = state.steps.find((item) => item.id === ids[index]);
      // For one run the receipt is the truth: it ends the run row even before the agent's "done" step.
      const status = receipt ? (receiptFailed(receipt) ? "failed" : "done") : (step?.status ?? "active");
      return runRow({ ...run, id: ids[index], look: looks[index] }, status, { step, receipt });
    });
  return withPlanning(state, placeRows(state, ids, approved ? runRows : undefined));
}

/**
 * Every step as a row. The approved runs' rows replace their steps, in one block, where the first of them was;
 * they come last when none of their steps has arrived yet.
 */
function placeRows(state: SessionState, ids: readonly string[], runRows?: () => WorkRow[]): WorkRow[] {
  const rows: WorkRow[] = [];
  let placed = false;
  for (const step of state.steps) {
    if (ids.includes(step.id)) {
      if (!placed && runRows) rows.push(...runRows());
      placed = true;
      continue;
    }
    // A free run needs no Confirm, and an earlier batch's runs outlive its Confirm. Show their real cost the same way.
    const tool = step.kind === "run" && step.tool ? splitToolId(step.tool) : undefined;
    if (tool) {
      rows.push(runRow({ id: step.id, tool, input: {}, isSend: false }, step.status, { step }));
      continue;
    }
    const checked = step.kind === "inspect" && step.tool ? splitToolId(step.tool) : undefined;
    if (checked && step.status === "done" && priceLabel.test(step.label)) {
      // One fact per slot: what the tool does, who runs it, and its price as quiet text.
      rows.push({
        id: step.id,
        icon: "Coins",
        tint: "SecondaryText",
        title: toolTask(checked),
        subtitle: providerName(checked.provider),
        note: priceNote(step.label),
        active: false,
      });
      continue;
    }
    const subtitle = plainDetail(step.detail) ?? (checked ? providerName(checked.provider) : undefined);
    const base = { id: step.id, title: prettyLabel(step.label), subtitle };
    const repaired = step.status === "failed" && step.kind === "render" && repairedLater(state, step);
    if (repaired)
      rows.push({ ...base, title: "Adjusted screen", icon: "ArrowClockwise", tint: "SecondaryText", active: false });
    else if (step.status === "done") rows.push({ ...base, icon: "CheckCircle", tint: "Green", active: false });
    else if (step.status === "failed") rows.push({ ...base, icon: "XMarkCircle", tint: "Red", active: false });
    else rows.push({ ...base, icon: kindIcon[step.kind], tint: "Blue", active: true });
  }
  if (runRows && !placed) rows.push(...runRows());
  return rows;
}

/** While the turn runs and nothing spins, a planning row shows the agent is still working. */
function withPlanning(state: SessionState, rows: WorkRow[]): WorkRow[] {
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
