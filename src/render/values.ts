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
