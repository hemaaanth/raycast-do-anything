// Pure helpers for the Receipts command. Days are UTC, the same days the ledger uses for the daily limit.
import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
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

/** Sum only charges Monid reported on live runs. Say so when some runs had no reported charge. */
export function daySubtitle(receipts: readonly Receipt[]) {
  const live = receipts.filter((receipt) => receipt.source === "live");
  const pending = live.filter(isPending).length;
  const finished = live.filter((receipt) => !isPending(receipt));
  const total = finished.reduce((sum, receipt) => sum + (receipt.reportedCostMicros ?? 0), 0);
  const unreported = finished.filter((receipt) => receipt.reportedCostMicros === null).length;
  const runs = `${receipts.length} ${receipts.length === 1 ? "run" : "runs"}`;
  if (!live.length) return `${runs} · Replay only`;
  return [
    runs,
    `${formatMicros(total)} charged`,
    unreported ? `${unreported} not reported` : "",
    pending ? `${pending} pending` : "",
  ]
    .filter(Boolean)
    .join(" · ");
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
    : `${formatMicros(spentMicros)} today · Paid runs off until you set a daily limit`;
}
