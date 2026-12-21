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
export function link(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol === "https:" && !url.username && !url.password) return value;
}

const calendarDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});
const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const iso =
  /^(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

// Only the calendar date goes through Date. Keep the supplied clock and zone
// separate so neither the host timezone nor an offset can move the day.
export function displayText(value: unknown) {
  const raw = text(value);
  const match = iso.exec(raw);
  if (!match) return raw;
  const [, date, hour, minute, zone] = match;
  const day = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) return raw;
  if (hour === undefined) return calendarDay.format(day);
  const h = Number(hour);
  return `${monthDay.format(day)}, ${h % 12 || 12}:${minute} ${h < 12 ? "AM" : "PM"}${zone ? " " + zone : ""}`;
}
