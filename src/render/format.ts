import { displayText, element, link, cleanText } from "./values";

const english = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
const currencies = new Set(Intl.supportedValuesOf("currency"));

function numberParts(raw: string) {
  // Accept grouped digits and an existing currency mark. Never strip units or ranges.
  const match = /^([+-]?)(\p{Sc}?)\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/u.exec(raw);
  if (!match || (match[1] && match[3].startsWith("-"))) return;
  const n = Number(match[1] + match[3].replaceAll(",", ""));
  if (Number.isFinite(n)) return { n, mark: match[2], raw };
}

// The built-in @Min treats currency strings as zero. Compare before compacting,
// and never combine different currency marks or quietly discard a non-numeric fare.
function minimum(values: unknown) {
  if (!Array.isArray(values)) return;
  let lowest: ReturnType<typeof numberParts>;
  for (const value of values) {
    const raw = scalar(value);
    if (!raw) continue;
    const part = numberParts(raw);
    if (!part || (lowest && lowest.mark !== part.mark)) return;
    if (!lowest || lowest.n > part.n) lowest = part;
  }
  return lowest;
}

export function tagColor(props: Record<string, unknown>) {
  const color = scalar(props.color);
  if (!Object.hasOwn(props, "lowestOf")) return color;
  const value = props.value;
  const raw = element(value) && value.typeName === "Format" ? value.props.value : value;
  const current = numberParts(scalar(raw));
  const lowest = minimum(props.lowestOf);
  return current && lowest && current.n === lowest.n && current.mark === lowest.mark ? color : "Blue";
}

function numberText(raw: string, money: boolean, currency: string) {
  const parts = numberParts(raw);
  if (!parts) return raw;
  const { n } = parts;
  const magnitude = Math.abs(n);
  const digits = magnitude < 1000 ? String(magnitude) : english.format(magnitude).replace(/K$/, "k");
  let mark = parts.mark;
  if (money && !mark) {
    const code = currency.toUpperCase();
    if (/^\p{Sc}$/u.test(currency)) mark = currency;
    else if (currencies.has(code)) {
      mark =
        new Intl.NumberFormat("en-US", { style: "currency", currency: code })
          .formatToParts(0)
          .find((part) => part.type === "currency")?.value ?? code;
      if (/\w$/.test(mark)) mark += " ";
    }
  }
  return (n < 0 ? "-" : "") + mark + digits;
}

export function scalar(value: unknown) {
  const raw = cleanText(value).trim();
  return /^(?:undefined|null|—)$/i.test(raw) ? "" : raw;
}

function wallTime(value: unknown) {
  const raw = scalar(value);
  const match = /^(?:\d{4}-\d{2}-\d{2}T)?([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
    raw,
  );
  if (!match) return raw;
  const hour = Number(match[1]);
  const zone = match[3];
  return (
    (hour % 12 || 12) + ":" + match[2] + (hour < 12 ? " AM" : " PM") + (zone === "Z" ? " UTC" : zone ? " " + zone : "")
  );
}

export function formatValue(value: unknown, kind: unknown, currency?: unknown) {
  if (kind === "time") return Array.isArray(value) ? value.map(wallTime).filter(Boolean).join(" → ") : wallTime(value);
  if (kind === "minimum") return numberText(minimum(value)?.raw ?? "", true, scalar(currency));
  const raw = scalar(value);
  if (!raw) return "";
  switch (kind) {
    case "count": {
      const parts = numberParts(raw);
      return parts && !parts.mark ? parts.n.toLocaleString("en-US") : raw;
    }
    case "money":
    case "compact":
      return numberText(raw, kind === "money", scalar(currency));
    case "date": {
      const day = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(raw)?.[1];
      if (!day) return raw;
      const d = new Date(day + "T00:00:00Z");
      return Number.isFinite(d.getTime()) && d.toISOString().startsWith(day) ? date.format(d) : raw;
    }
    case "enum":
      return raw
        .toLowerCase()
        .split(/[\s_-]+/)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
    case "host":
      return link(raw) ? new URL(raw).hostname.replace(/^www\./i, "") : "";
    default:
      return raw;
  }
}

// Resolve Format only at display boundaries. Query arguments and actions retain their original values.
export function valueText(value: unknown) {
  if (element(value) && value.typeName === "Format")
    return formatValue(value.props.value, value.props.kind, value.props.currency);
  return scalar(value);
}

export function displayValue(value: unknown) {
  return displayText(valueText(value));
}

export interface IconSpec {
  name: string;
  color?: string;
  mask?: string;
}

export function iconSpec(value: unknown): IconSpec | undefined {
  const props = element(value) && value.typeName === "Icon" ? value.props : undefined;
  const name = scalar(props ? props.name : value);
  if (!name || (!link(name) && !/^[A-Za-z][A-Za-z0-9]*$/.test(name))) return;
  return { name, color: scalar(props?.color) || undefined, mask: scalar(props?.mask) || undefined };
}

// Compact a same-day interval only when its date is already in the heading.
// Keep both dates for an overnight journey and preserve wall-clock offsets.
export function rowText(value: unknown, heading: string) {
  const raw = valueText(value);
  const localRange =
    /\b(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\s*(?:→|->|–|—| to )\s*\1T(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\b/g;
  const converted = raw.replace(localRange, (range, day, start, end) => {
    const dateLabel = formatValue(day, "date").split(",")[0];
    const calendarDay = heading.match(/\b[A-Z][a-z]{2} \d{1,2}\b/g);
    if (!heading.includes(day) && !calendarDay?.includes(dateLabel)) return range;
    return wallTime(start) + " → " + wallTime(end);
  });
  const displayed = displayText(converted);
  if (!displayed.includes("→")) return displayed;
  const parts = displayed.split(/ (?:·|\||—) /);
  const visible = parts.filter((part) => !part.includes("→") || !heading.includes(part));
  return visible.length === parts.length ? displayed : visible.join(" · ");
}
