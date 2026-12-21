import { expect, it } from "vitest";
import { displayText } from "../../src/render/values";
import { formatValue } from "../../src/render/format";

it.each([
  [863000000, "money", "USD", "$863M"],
  ["863M", "money", "USD", "$863M"],
  ["-5M", "money", "USD", "-$5M"],
  ["-5M", "money", undefined, "-5M"],
  ["-5.20 b", "money", "EUR", "-€5.20B"],
  ["-$5M", "money", "USD", "-$5M"],
  ["9.3B", "money", "USD", "$9.3B"],
  ["1.2k", "money", "USD", "$1.2K"],
  [" 863 M ", "money", "$", "$863M"],
  ["9.30 B", "money", "EUR", "€9.30B"],
  ["1.20 t", "money", "£", "£1.20T"],
  ["$863M", "money", "USD", "$863M"],
  ["$1.20m", "money", "EUR", "$1.20m"],
  ["863M users", "money", "USD", "863M users"],
  ["10-20M", "money", "USD", "10-20M"],
  ["9.3B", "money", undefined, "9.3B"],
  [9300000000, "money", "usd", "$9.3B"],
  ["$21000000", "money", undefined, "$21M"],
  ["$139", "money", "USD", "$139"],
  [863000000, "money", undefined, "863M"],
  [0, "money", "EUR", "€0"],
  ["-1,200.50", "money", "USD", "-$1.2K"],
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
  expect(formatValue(["-4M", "-5M", "3K"], "minimum", "USD")).toBe("-$5M");
  expect(formatValue(["9.3B", "863 M", "990000000"], "minimum", "USD")).toBe("$863M");
  expect(formatValue(["1.20k", "1500"], "minimum", "EUR")).toBe("€1.20K");
  expect(formatValue(["$1.20m", "$9B"], "minimum", "USD")).toBe("$1.20m");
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

it.each([
  [879100000, "$879.1M"],
  [300000000, "$300M"],
  [9300000000, "$9.3B"],
  ["879.1M", "$879.1M"],
  ["300m", "$300M"],
  ["1.5b", "$1.5B"],
  [0.0055, "$0.0055"],
  ["$0.0004", "$0.0004"],
  [-0.000001, "-$0.000001"],
  [0.5, "$0.50"],
  [129.5, "$129.50"],
  [138, "$138"],
  [138.4, "$138.40"],
  ["$138.4", "$138.40"],
  [-138.4, "-$138.40"],
] as const)("keeps USD on %s and uses cents for fractional fares", (value, expected) => {
  expect(formatValue(value, "money", "USD")).toBe(expected);
});
it("formats minutes, seconds and same-day local time pairs", () => {
  expect(formatValue("PT5H30M", "duration")).toBe("5h 30m");
  expect(formatValue("PT45M30S", "duration")).toBe("45m 30s");
  expect(formatValue(399, "duration")).toBe("6h 39m");
  expect(formatValue("399 min", "duration")).toBe("6h 39m");
  expect(formatValue(23940, "duration", "seconds")).toBe("6h 39m");
  expect(formatValue(0, "duration")).toBe("0m");
  expect(formatValue("Fri, Jan 15, 2027 11:30 → Fri, Jan 15, 2027 15:09", "time")).toBe("11:30 AM → 3:09 PM");
});

it.each([" · ", " | ", " - ", " — ", ", ", ": "])("cleans orphaned %s separators", (separator) => {
  expect(displayText(separator + "First" + separator + " " + separator + "Second" + separator)).toBe(
    "First" + ([" · ", " | "].includes(separator) ? ", " : separator) + "Second",
  );
});
