import { classifyPrice, type ToolPrice } from "../contracts";
export function assertMicros(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("Enter a nonnegative USD amount with up to six decimal places.");
}
export function parseUsd(input?: string) {
  const text = input?.trim() || "0";
  if (!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(text))
    throw new Error("Enter a USD amount with up to six decimal places.");
  const [whole, frac = ""] = text.split(".");
  const value = Number(whole + frac.padEnd(6, "0"));
  assertMicros(value);
  return value;
}
export function formatMicros(micros: number | null) {
  if (micros === null) return "not reported";
  assertMicros(micros);
  const digits = String(micros).padStart(7, "0");
  return "$" + digits.slice(0, -6) + "." + digits.slice(-6).replace(/0+$/, "").padEnd(2, "0");
}
export function maxCostFor(price: ToolPrice | null, maxResults?: number) {
  const kind = classifyPrice(price);
  if (kind.kind === "exact") return kind.amountMicros;
  if (kind.kind === "unsupported") throw new Error("This tool’s pricing is not supported yet.");
  if (!maxResults || !Number.isSafeInteger(maxResults) || maxResults < 1)
    throw new Error("Set a maximum result count before confirming.");
  const cap = kind.unitPriceMicros * maxResults;
  assertMicros(cap);
  return cap;
}
