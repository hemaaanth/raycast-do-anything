// Pure helpers for the Receipts command. Days are UTC, the same days the ledger uses for the daily limit.
import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import { runLabel, runLooks, toolLook, type ToolLook } from "./tools";
import { isPending } from "./wording";

export interface ReceiptDay {
  key: string;
  title: string;
  subtitle: string;
  receipts: Receipt[];
}

const utcDay = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

function dayTitle(key: string, now: number) {
  if (key === utcDay(now)) return "Today (UTC)";
  if (key === utcDay(now - 86_400_000)) return "Yesterday (UTC)";
  return new Date(key + "T00:00:00Z").toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** One fact: the charges Monid reported on live runs, plus any runs without a reported charge. */
export function daySubtitle(receipts: readonly Receipt[]) {
  const live = receipts.filter((receipt) => receipt.source === "live");
  const pending = live.filter(isPending).length;
  const finished = live.filter((receipt) => !isPending(receipt));
  const total = finished.reduce((sum, receipt) => sum + (receipt.reportedCostMicros ?? 0), 0);
  const unreported = finished.filter((receipt) => receipt.reportedCostMicros === null).length;
  if (!live.length) return "Replay only";
  return [
    `${formatMicros(total)} charged`,
    unreported ? `${unreported} not reported` : "",
    pending ? `${pending} pending` : "",
  ]
    .filter(Boolean)
    .join(" + ");
}

/**
 * Runs that were in flight at the same time, such as the tools of one approved batch, stay next to each other
 * in the order they started. Groups are newest first.
 */
export function togetherFirst(receipts: readonly Receipt[]): Receipt[] {
  const groups: Receipt[][] = [];
  let end = -Infinity;
  for (const receipt of [...receipts].sort((a, b) => a.startedAt - b.startedAt)) {
    if (groups.length && receipt.startedAt <= end) groups[groups.length - 1].push(receipt);
    else groups.push([receipt]);
    end = Math.max(end, receipt.finishedAt);
  }
  return groups.reverse().flat();
}

/** Newest day first. Within a day, newest run first, with runs that ran together kept together. */
export function groupByDay(receipts: readonly Receipt[], now = Date.now()): ReceiptDay[] {
  const days = new Map<string, Receipt[]>();
  for (const receipt of receipts) {
    const key = utcDay(receipt.startedAt);
    days.set(key, [...(days.get(key) ?? []), receipt]);
  }
  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([key, list]) => {
      const ordered = togetherFirst(list);
      return { key, title: dayTitle(key, now), subtitle: daySubtitle(ordered), receipts: ordered };
    });
}

export function spendSubtitle(spentMicros: number, capMicros: number) {
  return capMicros > 0
    ? `${formatMicros(spentMicros)} of ${formatMicros(capMicros)} today`
    : "Paid runs off until you set a daily limit";
}

/** One receipt per run. The same run can reach the answer twice: from the agent and from the answer's data. */
export function uniqueReceipts<T extends Pick<Receipt, "runId">>(receipts: readonly T[]): T[] {
  const seen = new Set<string>();
  return receipts.filter((receipt) => !seen.has(receipt.runId) && !!seen.add(receipt.runId));
}

/** "1.4 s", or "Not finished" while Monid has not finished the run. */
export function receiptDuration(receipt: Receipt) {
  if (isPending(receipt)) return "Not finished";
  const ms = receipt.finishedAt - receipt.startedAt;
  return ms >= 0 ? `${(ms / 1000).toFixed(1)} s` : "Not reported";
}

/** One run's charge as a tag. Only Monid's reported amount; a missing one says so. */
export function receiptCostTag(receipt: Receipt): { value: string; tint: "Green" | "Orange" | "SecondaryText" } {
  if (isPending(receipt)) return { value: "Pending", tint: "Orange" };
  if (receipt.reportedCostMicros === null) return { value: "Cost not reported", tint: "SecondaryText" };
  const amount = formatMicros(receipt.reportedCostMicros);
  return { value: receipt.source === "replay" ? `${amount} (replay)` : amount, tint: "Green" };
}

/**
 * The total of the runs' reported charges, never a guess. A run still in progress counts as pending,
 * for example "$0.0055 + 1 pending". "Cost not reported" is only for a finished run without a reported charge.
 */
export function receiptTotal(receipts: readonly Receipt[]): { value: string; tint: "Green" | "SecondaryText" } {
  const pending = receipts.filter((receipt) => isPending(receipt)).length;
  const finished = receipts.filter((receipt) => !isPending(receipt));
  const reported = finished.filter((receipt) => receipt.reportedCostMicros !== null);
  const missing = finished.length - reported.length;
  const sum = reported.reduce((total, receipt) => total + (receipt.reportedCostMicros ?? 0), 0);
  const parts: string[] = [];
  if (reported.length || (!pending && !missing)) parts.push(formatMicros(sum));
  if (missing)
    parts.push(parts.length ? `Cost not reported (${missing} ${missing === 1 ? "run" : "runs"})` : "Cost not reported");
  if (pending) parts.push(`${pending} pending`);
  const value = parts.join(" + ");
  return { value, tint: missing || pending ? "SecondaryText" : "Green" };
}

export interface ReceiptLine {
  receipt: Receipt;
  title: string;
  /** The same second line the run had on Confirm and Working. */
  subtitle: string;
  look: ToolLook;
}

type RunInfo = Parameters<typeof runLabel>[0] & { maxCalls?: number };

/**
 * Each receipt with the title and icon its run had on Confirm and Working.
 * A receipt is matched to the approved run of the same tool, in order. A script tool that may run more than once
 * matches each of its calls. Others read from the tool id alone.
 */
export function receiptLines(receipts: readonly Receipt[], runs: readonly RunInfo[] = []): ReceiptLine[] {
  const looks = runLooks(runs);
  const used = new Set<number>();
  return receipts.map((receipt) => {
    const same = (run: RunInfo) => run.tool.provider === receipt.provider && run.tool.endpoint === receipt.endpoint;
    let index = runs.findIndex((run, i) => !used.has(i) && same(run));
    if (index < 0) index = runs.findIndex((run) => (run.maxCalls ?? 1) > 1 && same(run));
    if (index >= 0) used.add(index);
    const run = index >= 0 ? runs[index] : { tool: { provider: receipt.provider, endpoint: receipt.endpoint } };
    const label = runLabel(run);
    return {
      receipt,
      title: label.title,
      subtitle: label.subtitle,
      look: index >= 0 ? looks[index] : toolLook(run.tool),
    };
  });
}
