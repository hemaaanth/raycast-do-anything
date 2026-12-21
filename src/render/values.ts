import { brokenText } from "../openui/bindings";
import type { ElementNode } from "@openuidev/lang-core";

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function element(value: unknown): value is ElementNode {
  return record(value) && value.type === "element" && typeof value.typeName === "string" && record(value.props);
}
export function nodes(value: unknown) {
  return Array.isArray(value) ? value.filter(element) : [];
}
export function text(value: unknown) {
  if (typeof value === "string") return value;
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return String(value);
  return "";
}
export function link(value: unknown, { allowHttp = false } = {}) {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  if ((url.protocol === "https:" || (allowHttp && url.protocol === "http:")) && !url.username && !url.password)
    return value;
}

const calendarDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});
const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
// Exclude identifiers, paths, query delimiters and partial timestamps.
// Markdown escapes an ampersand as &#38; before formatting dates.
const iso =
  /(?<![\p{L}\p{M}\p{N}_/\\=?&-])(?<!&#38;)(?<![\p{L}\p{N}]\.)(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?(?![\p{L}\p{M}\p{N}_/\\=?&-]|\.[\p{L}\p{N}]|[:+]\d)/gu;

// Only the calendar date goes through Date. Keep the supplied clock and zone
// separate so neither the host timezone nor an offset can move the day.
function formatDate(raw: string, date: string, hour?: string, minute?: string, zone?: string) {
  const day = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) return raw;
  const year = day.getUTCFullYear() === new Date().getFullYear() ? "" : ", " + date.slice(0, 4);
  if (hour === undefined) return calendarDay.format(day) + year;
  const suffix = zone === "Z" ? " UTC" : zone ? " " + zone : "";
  const h = Number(hour);
  return `${monthDay.format(day)}${year}, ${h % 12 || 12}:${minute} ${h < 12 ? "AM" : "PM"}${suffix}`;
}

// Missing join operands can leave a separator at either edge, or two
// separators between values. Preserve signs, clock times and Markdown syntax.
function tidyLine(line: string, markdown: boolean) {
  if (markdown && (/^\s*(?:\||- )/.test(line) || line.includes("`"))) return line;
  const trimmed = line.trim();
  const result = trimmed
    .replace(/([·|—,:-])(?:[ \t]+\1)+(?=\s|$)/g, "$1")
    .replace(/^(?:[·|—-](?:\s+|$)|[,:]\s*)/, "")
    .replace(/(?:(?:^|\s)[·|—-]|[,:])$/, "")
    .trim();
  return markdown && result === trimmed ? line : result;
}

// Split out code delimiters, link destinations and URLs, including query strings.
const protectedParts = /(`+|\]\([^\n()]*\)|\b(?:[a-z][\w+.-]{0,31}:\/\/|www\.)[^\s<>|`]+)/gi;
export function displayText(value: unknown, markdown = false) {
  const raw = cleanText(value)
    .split("\n")
    .map((line) => tidyLine(line, markdown))
    .join("\n");
  if (!/\d{4}-\d{2}-\d{2}| [·|] /.test(raw)) return raw;
  let ticks = "";
  return raw
    .split(protectedParts)
    .map((part, index) => {
      if (part.startsWith("`")) ticks = ticks === part ? "" : ticks || part;
      if (index % 2 || ticks) return part;
      // Older programs and cached tiles can still contain joined labels.
      return part.replace(markdown ? / · /g : / [·|] /g, ", ").replace(iso, formatDate);
    })
    .join("");
}

export function cleanText(value: unknown) {
  const raw = text(value);
  if (!brokenText.test(raw)) return raw;
  return raw
    .split("\n")
    .filter((line) => !brokenText.test(line))
    .join("\n");
}
