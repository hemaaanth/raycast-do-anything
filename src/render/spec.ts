import type { EvaluatedProgram } from "../openui";
import { iconSpec, scalar, tagColor, valueText, type IconSpec } from "./format";
import { element, link, nodes, record, text } from "./values";

const kinds = ["List", "Stats", "Charts", "Gauges", "Status", "Timer", "Media"] as const;
type Kind = (typeof kinds)[number];
interface TileItem {
  id: string;
  title: string;
  value?: string;
  url?: string;
  icon?: IconSpec;
  color?: string;
  fraction?: number;
  endsAt?: number;
  points?: (number | null)[];
  media?: {
    title: string;
    artist?: string;
    artwork?: string;
    position: number;
    observedAt: number;
    isPlaying: boolean;
    duration?: number;
  };
}

export interface WidgetSpec {
  kind: Kind;
  items: TileItem[];
  isLoading: boolean;
  replay: boolean;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function chartPoints(value: unknown): (number | null)[] {
  return Array.isArray(value) ? value.filter((n) => n === null || Number.isFinite(n)).slice(-120) : [];
}

const minimumReadings = 8;

// Apply this both when saving and when drawing pins cached before the first refresh.
export function withChartValues(spec: WidgetSpec): WidgetSpec {
  if (spec.kind !== "Charts") return spec;
  const series = spec.items
    .map(({ points, ...item }) => {
      const drawn = chartPoints(points);
      return { item, drawn, readings: drawn.filter((n) => n !== null) };
    })
    .filter(({ readings }) => readings.length);
  // A widget has one template. Mixed tiles show the long series as ranges.
  const stats = series.some(({ readings }) => readings.length < minimumReadings);
  const items = series.map(({ item, drawn, readings }) => {
    const value =
      readings.length < minimumReadings
        ? readings.map(text).join(" · ")
        : text(Math.min(...readings)) + " – " + text(Math.max(...readings));
    return stats ? { ...item, value } : { ...item, value, points: drawn };
  });
  return { ...spec, kind: stats ? "Stats" : "Charts", items };
}

function item(kind: Kind, props: Record<string, unknown>): TileItem | undefined {
  const title = valueText(props.title);
  if (!title) return;
  const url = link(props.url);
  const base = { title, url, id: text(props.id) || url || title };
  const value = props.value;
  switch (kind) {
    case "Charts": {
      const points = chartPoints(value);
      if (points.some((n) => n !== null)) return { ...base, points };
      return;
    }
    case "Gauges":
      if (positive(value) && value <= 1) return { ...base, fraction: value };
      return;
    case "Timer":
      if (positive(value) && value <= 8.64e15) return { ...base, endsAt: value };
      return;
    case "Media":
      if (
        record(value) &&
        positive(value.position) &&
        positive(value.observedAt) &&
        typeof value.isPlaying === "boolean"
      )
        return {
          ...base,
          media: {
            title,
            artist: text(value.artist) || undefined,
            artwork: link(value.artwork),
            position: value.position,
            observedAt: value.observedAt,
            isPlaying: value.isPlaying,
            duration: positive(value.duration) && value.duration > 0 ? value.duration : undefined,
          },
        };
      return;
    case "Stats":
    case "List": {
      const tag = element(value) && value.typeName === "Tag" ? value.props : undefined;
      const label = valueText(tag ? tag.value : value);
      if (!label && (kind === "Stats" || Object.hasOwn(props, "value"))) return;
      return kind === "List"
        ? {
            ...base,
            value: label || undefined,
            icon: iconSpec(props.icon),
            color: (tag ? tagColor(tag) : scalar(props.color)) || undefined,
          }
        : { ...base, value: label };
    }
    default:
      return { ...base, value: valueText(value) || undefined };
  }
}

// Query data is already bound in the evaluated tree. Project only display
// fields so a cached spec contains neither tool inputs nor the response body.
export function toWidgetSpec(program: EvaluatedProgram, data: unknown = program.root?.props.tile): WidgetSpec {
  const tile = element(data) && data.typeName === "Tile" ? data.props : undefined;
  const kind = kinds.find((k) => k === tile?.kind) ?? "Status";
  const items: TileItem[] = [];
  const ids = new Set<string>();
  for (const entry of nodes(tile?.items)) {
    if (entry.typeName !== "Entry") continue;
    const next = item(kind, entry.props);
    if (!next || ids.has(next.id)) continue;
    ids.add(next.id);
    items.push(next);
    if (items.length === 12 || ["Media", "Status", "Timer"].includes(kind)) break;
  }
  return withChartValues({ kind, items, isLoading: program.isLoading, replay: program.replay });
}
