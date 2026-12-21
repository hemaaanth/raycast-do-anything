import { expect, it } from "vitest";
import { formatValue } from "../../src/render/format";

it.each([
  [863000000, "money", "USD", "$863M"],
  [9300000000, "money", "usd", "$9.3B"],
  ["$21000000", "money", undefined, "$21M"],
  ["$139", "money", "USD", "$139"],
  [863000000, "money", undefined, "863M"],
  [0, "money", "EUR", "€0"],
  ["-1,200.50", "money", "USD", "-$1.2k"],
  [-0.02, "money", "USD", "-$0.02"],
  ["$0.42", "money", undefined, "$0.42"],
  ["251-500", "compact", undefined, "251-500"],
  ["4366", "compact", undefined, "4.4k"],
  [0, "compact", undefined, "0"],
  [-4366, "compact", undefined, "-4.4k"],
  ["2025-09-30T15:04:26.000Z", "date", undefined, "Sep 30, 2025"],
  ["2025-09-30T23:30:00-09:00", "date", undefined, "Sep 30, 2025"],
  ["SERIES_F", "enum", undefined, "Series F"],
  ["https://www.businesswire.com/news/a", "host", undefined, "businesswire.com"],
  ["file:///private", "host", undefined, ""],
] as const)("formats %s as %s using only the supplied currency", (raw, kind, currency, expected) => {
  expect(formatValue(raw, kind, currency)).toBe(expected);
});

it.each(["money", "compact", "date", "enum", "host"])("omits missing %s values", (kind) => {
  for (const empty of [null, undefined, "", "  ", "undefined", "null", "—"])
    expect(formatValue(empty, kind, "USD")).toBe("");
});

it("compares reported amounts before display rounding and omits ambiguous minima", () => {
  expect(formatValue(["$310", "$99", null, "$120"], "minimum", "USD")).toBe("$99");
  expect(formatValue([0, null, 16], "minimum", "USD")).toBe("$0");
  expect(formatValue(["€90", "$25"], "minimum")).toBe("");
  expect(formatValue(["$99", "unavailable"], "minimum")).toBe("");
  expect(formatValue([], "minimum")).toBe("");
});

it("preserves counts and wall clock readings", () => {
  expect(formatValue(1026, "count")).toBe("1,026");
  expect(formatValue("privately held", "enum")).toBe("Privately Held");
  expect(formatValue("2027-01-15T00:01", "time")).toBe("12:01 AM");
  expect(formatValue("2027-01-15T23:59:45+09:00", "time")).toBe("11:59 PM +09:00");
});
