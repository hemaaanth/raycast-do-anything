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

const compactAmount = /^(-?)(\p{Sc}?)\s*(\d+(?:\.\d+)?)\s*([KMBT])$/iu;

// Compare in base units, retaining the original digits for display.
function amountParts(raw: string) {
  const compact = compactAmount.exec(raw);
  if (!compact) return numberParts(raw);
  const [, sign, mark, digits, suffix] = compact;
  const exponent = 3 * ("KMBT".indexOf(suffix.toUpperCase()) + 1);
  const n = Number(sign + digits + "e" + exponent);
  if (Number.isFinite(n)) return { n, mark, raw };
}

// The built-in @Min treats currency strings as zero. Compare before compacting,
// and never combine different currency marks or quietly discard a non-numeric fare.
function minimum(values: unknown) {
  if (!Array.isArray(values)) return;
  let lowest: ReturnType<typeof numberParts>;
  for (const value of values) {
    const raw = scalar(value);
    if (!raw) continue;
    const part = amountParts(raw);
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
  const current = amountParts(scalar(raw));
  const lowest = minimum(props.lowestOf);
  return current && lowest && current.n === lowest.n && current.mark === lowest.mark ? color : "Blue";
}

function currencyMark(currency: string) {
  const code = currency.toUpperCase();
  if (code === "USD") return "$";
  if (/^\p{Sc}$/u.test(currency)) return currency;
  if (!currencies.has(code)) return "";
  const mark =
    new Intl.NumberFormat("en-US", { style: "currency", currency: code })
      .formatToParts(0)
      .find((part) => part.type === "currency")?.value ?? code;
  return /\w$/.test(mark) ? mark + " " : mark;
}

function numberText(raw: string, money: boolean, currency: string) {
  const compact = money && compactAmount.exec(raw);
  if (compact) {
    const [, sign, existingMark, digits, suffix] = compact;
    if (existingMark) return raw;
    const mark = currencyMark(currency);
    return mark ? sign + mark + digits + suffix.toUpperCase() : raw;
  }
  const parts = numberParts(raw);
  if (!parts) return raw;
  const { n } = parts;
  const magnitude = Math.abs(n);
  const mark = parts.mark || (money ? currencyMark(currency) : "");
  let digits = String(magnitude);
  if (magnitude >= 1000) digits = english.format(magnitude).replace(/K$/, money ? "K" : "k");
  else if (mark === "$" && !Number.isInteger(magnitude))
    digits = magnitude.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: magnitude < 1 ? 6 : 2,
    });
  return (n < 0 ? "-" : "") + mark + digits;
}

export function scalar(value: unknown) {
  const raw = cleanText(value).trim();
  return /^(?:undefined|null|—)$/i.test(raw) ? "" : raw;
}

const calendarPrefix = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?[A-Z][a-z]{2} \d{1,2}, \d{4} /;

function wallTime(value: unknown) {
  const raw = scalar(value).replace(calendarPrefix, "");
  const match = /^(?:\d{4}-\d{2}-\d{2}T)?([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
    raw,
  );
  if (!match) return raw;
  const hour = Number(match[1]);
  const zone = match[3];
  return (
    (hour % 12 || 12) + ":" + match[2] + (hour < 12 ? " AM" : " PM") + (zone === "Z" ? " UTC" : zone ? " " + zone : "")
  );
}

function duration(raw: string, unit: string) {
  const iso = /^PT(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(raw);
  if (iso) {
    raw = String(Number(iso[1] ?? 0) * 3600 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0));
    unit = "seconds";
  }
  const match = /^(\d+(?:\.\d+)?)\s*(minutes?|mins?|m|seconds?|secs?|s)?$/i.exec(raw);
  if (!match) return raw;
  const scale = (match[2] || unit || "minutes").toLowerCase();
  if (!/^(?:m|mins?|minutes?|s|secs?|seconds?)$/.test(scale)) return raw;
  const seconds = Math.round(Number(match[1]) * (scale.startsWith("s") ? 1 : 60));
  if (!Number.isSafeInteger(seconds)) return raw;
  const hours = Math.floor(seconds / 3600),
    minutes = Math.floor(seconds / 60) % 60,
    rest = seconds % 60;
  return [hours && hours + "h", minutes && minutes + "m", rest && rest + "s"].filter(Boolean).join(" ") || "0m";
}

export function formatValue(value: unknown, kind: unknown, currency?: unknown) {
  if (kind === "time") {
    const parts = Array.isArray(value) ? value : scalar(value).split(/\s*(?:→|->|–|—)\s*/);
    return parts.map(wallTime).filter(Boolean).join(" → ");
  }
  if (kind === "minimum") return numberText(minimum(value)?.raw ?? "", true, scalar(currency));
  const raw = scalar(value);
  if (!raw) return "";
  switch (kind) {
    case "duration":
      return duration(raw, scalar(currency));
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
  const raw = scalar(value);
  if (/^[-+]?\$-?\d+\.\d+$/.test(raw)) return numberText(raw, true, "");
  if (/^\d+\s*(?:minutes?|mins?)$/i.test(raw)) return duration(raw, "minutes");
  return raw;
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

// Local dates are labels, not instants. Never apply the host time zone.
const stamp =
  /\b(\d{4}-\d{2}-\d{2}|(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?[A-Z][a-z]{2} \d{1,2}, \d{4})[T ]((?:[01]?\d|2[0-3]):[0-5]\d(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\b(?!\s*[AP]M)/g;

export function scheduleText(raw: string, heading = "") {
  if (!raw.includes(":") || /https?:\/\/|`/.test(raw)) return raw;
  const matches = Array.from(raw.matchAll(stamp));
  const calendarDays = heading.match(/\b[A-Z][a-z]{2} \d{1,2}\b/g);
  let index = 0;
  return raw.replace(stamp, (full, day, time, offset) => {
    const previous = matches[index - 1];
    const next = matches[index + 1];
    index++;
    const delimiter = /^\s*(?:→|->|–|—|to)\s*$/;
    const end =
      previous && previous[1] === day && delimiter.test(raw.slice(previous.index + previous[0].length, offset));
    const start = next && next[1] === day && delimiter.test(raw.slice(offset + full.length, next.index));
    const namedTime = / · $/.test(raw.slice(0, offset)) || day.includes(",");
    const dateLabel = formatValue(day, "date")
      .replace(/^[A-Z][a-z]{2}, /, "")
      .split(",")[0];
    const clock = wallTime(time);
    if (end || ((start || namedTime) && (heading.includes(day) || calendarDays?.includes(dateLabel)))) return clock;
    return day.includes(",") ? day + " at " + clock : full;
  });
}

// Split legacy composed titles only when there is a free subtitle slot.
export function splitTitle(title: string, subtitle?: string): [string, string?] {
  if (!subtitle) {
    const parts = title.split(/ [·|] /);
    if (parts.length === 2 && parts.every((part) => displayText(part))) return [parts[0], parts[1]];
  }
  return [title, subtitle];
}

export function rowText(raw: string, heading: string) {
  if (!raw.includes("→")) return displayText(raw);
  const parts = raw.split(/ (?:·|\||—) /).map((part) => displayText(part));
  const visible = parts.filter((part) => !part.includes("→") || !heading.includes(part));
  return visible.length === parts.length ? displayText(raw) : visible.join(", ");
}
