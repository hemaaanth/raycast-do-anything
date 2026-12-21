// Price math for pinning an answer. Pure, so the Pin screen rules are testable.
import { classifyPrice, type Query, type ToolDescriptor } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import type { WidgetSpec } from "../render/spec";

export const refreshChoices = [
  { seconds: 900, title: "Every 15 minutes" },
  { seconds: 1800, title: "Every 30 minutes" },
  { seconds: 3600, title: "Every hour" },
  { seconds: 14_400, title: "Every 4 hours" },
  { seconds: 86_400, title: "Once a day" },
] as const;

export type PinPrice =
  { kind: "free" } | { kind: "paid"; perRefreshMicros: number } | { kind: "refused"; reason: string };

/** Paid pins need an exact price for every query. Per-result prices cannot refresh unattended. */
export function pinPrice(queries: Query[], tools: readonly ToolDescriptor[]): PinPrice {
  const byId = new Map(tools.map((tool) => [tool.provider + tool.endpoint, tool]));
  let total = 0;
  for (const query of queries) {
    const price = classifyPrice(byId.get(query.tool)?.price);
    if (price.kind === "estimate")
      return {
        kind: "refused",
        reason: "This answer uses a per-result price, so it cannot refresh on its own. You can still open it here.",
      };
    if (price.kind !== "exact")
      return { kind: "refused", reason: "Monid did not give a fixed price for this answer, so it cannot refresh." };
    total += price.amountMicros;
  }
  return total > 0 ? { kind: "paid", perRefreshMicros: total } : { kind: "free" };
}

export function refreshesPerDay(intervalSeconds: number) {
  return Math.floor(86_400 / intervalSeconds);
}

/** The most this pin can spend in a day at the chosen interval. */
export function dailyMaxMicros(perRefreshMicros: number, intervalSeconds: number) {
  return perRefreshMicros * refreshesPerDay(intervalSeconds);
}

export function pinMath(perRefreshMicros: number, intervalSeconds: number) {
  const count = refreshesPerDay(intervalSeconds);
  return `${formatMicros(perRefreshMicros)} per refresh × ${count} refresh${count === 1 ? "" : "es"} a day = up to ${formatMicros(dailyMaxMicros(perRefreshMicros, intervalSeconds))} a day`;
}

const widgetKinds: Record<WidgetSpec["kind"], string> = {
  List: "List",
  Stats: "Numbers",
  Charts: "Chart",
  Gauges: "Gauges",
  Status: "Status",
  Timer: "Timer",
  Media: "Picture",
};

/** What the pinned widget will show, for example "Chart: High, Low". */
export function widgetSummary(spec: Pick<WidgetSpec, "kind" | "items">) {
  const kind = widgetKinds[spec.kind];
  if (!spec.items.length) return `${kind}: nothing to show yet`;
  const titles = spec.items.slice(0, 4).map((item) => item.title);
  const more = spec.items.length - titles.length;
  return `${kind}: ${titles.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

export interface SnapshotRow {
  id: string;
  title: string;
  value?: string;
  /** For timers: when it ends. */
  endsAt?: number;
  url?: string;
}

/** The pinned widget's saved items as plain rows. Every value comes from the stored spec, never a new run. */
export function snapshotRows(spec: Pick<WidgetSpec, "kind" | "items">): SnapshotRow[] {
  return spec.items.map((item) => {
    const row: SnapshotRow = { id: item.id, title: item.title, url: item.url };
    if (item.points) {
      const latest = item.points.filter((n): n is number => n !== null).at(-1);
      if (latest !== undefined) row.value = `Latest ${latest}`;
    } else if (item.fraction !== undefined) row.value = `${Math.round(item.fraction * 100)}%`;
    else if (item.endsAt !== undefined) row.endsAt = item.endsAt;
    else if (item.media)
      row.value = item.media.artist
        ? item.media.artist + (item.media.isPlaying ? "" : " (paused)")
        : item.media.isPlaying
          ? "Playing"
          : "Paused";
    else if (item.value) row.value = item.value;
    return row;
  });
}

/** The slot a new pin goes to by default: the first empty one, or slot 1 when all are full. */
export function firstEmptySlot(filled: Partial<Record<1 | 2 | 3, string>>): 1 | 2 | 3 {
  return ([1, 2, 3] as const).find((slot) => !filled[slot]) ?? 1;
}
