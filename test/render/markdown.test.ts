import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { displayMarkdown, isBillingLine, sanitizeMarkdown } from "../../src/render/markdown";

beforeAll(() => vi.useFakeTimers({ now: new Date(2026, 11, 20), toFake: ["Date"] }));
afterAll(() => vi.useRealTimers());

it("keeps ordinary Markdown, comparisons and safe HTTPS links", () => {
  const value =
    "## Report\n\n**Total results** 23\n\n1 < 2 and 5 > 4\n\n<https://example.com> [Read](https://example.com/report)";
  expect(sanitizeMarkdown(value)).toBe(value.replace("< 2 and 5 >", "&#60; 2 and 5 &#62;"));
});

it.each([
  "[x](http://example.com)",
  "[x](//example.com)",
  "[x](../file)",
  "[x](mailto:owner@example.com)",
  "[x](tel:123)",
  "![x](file:///private)",
  "[x](RAYCAST://extensions/x)",
  "<raycast://cmd>",
  "[x](https://user:password@example.com)",
  "<https://user@example.com>",
  "![x](data:image/png;base64,blob)",
  "[x](javascript:alert(1))",
  "[x](\nfile:///project\n)",
  "[x][ref]\n\n[ref]: <file:///private>",
  "![x](<file:///private>)",
  '<a\nhref="raycast://a">title</a>',
  "<img src=file:///private>",
  "[x](raycast&#58;//cmd)",
  "[x](<raycast://cmd>)",
  "[x](<http://example.com>)",
])("does not emit active Markdown or HTML for %s", (input) => {
  expect(sanitizeMarkdown(input)).not.toMatch(/[[<]/);
});

it("removes formatted cost claims without losing surrounding lines", () => {
  const input =
    "Hello\n**Repor**ted cost $0\n[Exact](https://example.com) price $1\nRECEIPT\n$1.00\nRun ID: test\nDone";
  expect(sanitizeMarkdown(input)).toBe("Hello\nDone");
});

it("labels only visible amounts with a payment word on the same line", () => {
  const notice = "_These amounts don’t indicate what Monid charged._";
  for (const body of ["Spent today: $0.00", "Billed $0.02", "This lookup costs $0.02", "This lookup COSTS USD 0.02"]) {
    expect.soft(sanitizeMarkdown(body)).toBe(body + "\n\n---\n\n" + notice);
  }
  expect(sanitizeMarkdown("This lookup cost $0.02")).toBe("");
  expect(sanitizeMarkdown("runId: 01MAAQ...")).toBe("");
});

it.each(["Fees: $0.00", "Fees: $2.00", "Charges: $5.00", "You will pay $20", "The user pays $20"])(
  "removes a payment claim without losing adjacent news in %s",
  (line) => {
    expect(isBillingLine(line)).toBe(true);
    expect(sanitizeMarkdown(line + "\nToken Pass now starts at $5")).toBe("Token Pass now starts at $5");
  },
);

it.each([
  "Token Pass now starts at $5",
  "Token Pass now starts at $5\nWhat it costs",
  "[Token Pass now starts at $5](https://example.org/costs)",
  "Prepaid plans start at $10",
  "Amount: $0.00",
  "| Tool | Cost |\n| Search | $0.00 |",
])("omits the charge notice for ordinary prices in %s", (body) => {
  expect(sanitizeMarkdown(body)).toBe(body);
});

it("formats dates in prose and table cells but skips invalid dates", () => {
  const prose = "Trip | 2026-12-20\nSunrise 2026-12-20T07:15";
  const table = "Date | Event\n--- | ---\n2026-12-20 | 2026-12-20T12:15\n2026-02-30 | 2026-12-20T24:00";
  expect(displayMarkdown(prose + "\n\n" + table)).toBe(
    "Trip | Sun, Dec 20\nSunrise Dec 20, 7:15 AM\n\nDate | Event\n--- | ---\nSun, Dec 20 | Dec 20, 12:15 PM\n2026-02-30 | 2026-12-20T24:00",
  );
});

it("keeps dates in URLs, link targets, IDs, words, numbers and paths intact", () => {
  const url = "https://example.com/2026-12-20?start=2026-12-20T00:05Z";
  const raw =
    url +
    " run-2026-12-20-abc ref_2026-12-20 12026-12-20 2026-12-200 ö2026-12-20 2026-12-20abc /2026-12-20/ 2026-12-20.csv";
  expect(displayMarkdown(raw)).toBe(raw);
  expect(displayMarkdown("[View 2026-12-20](" + url + ")")).toBe("[View Sun, Dec 20](" + url + ")");
  expect(displayMarkdown("Starts (2026-12-20T00:05+14:00); ends 2026-12-20T23:55-08:00.")).toBe(
    "Starts (Dec 20, 12:05 AM +14:00); ends Dec 20, 11:55 PM -08:00.",
  );
});

it("skips inline and fenced code while formatting surrounding text", () => {
  const code = [
    "`2026-12-20` and ``x ` 2026-12-20``",
    "`literal",
    "2026-12-20`",
    "~~~txt",
    "2026-12-20",
    "~~~",
    "```",
    "2026-12-20T07:15",
    "```",
    "",
    "    2026-12-20",
  ].join("\n");
  expect(displayMarkdown(sanitizeMarkdown("On 2026-12-20\n" + code + "\nOn 2026-12-21"))).toBe(
    "On Sun, Dec 20\n" + code + "\nOn Mon, Dec 21",
  );
});

it.each([
  ["1969-07-20", "Sun, Jul 20, 1969"],
  ["Founded 1998-04-01", "Founded Wed, Apr 1, 1998"],
  ["2027-01-05", "Tue, Jan 5, 2027"],
  ["2027-01-05T07:15", "Jan 5, 2027, 7:15 AM"],
  ["2027-01-01T00:05+14:00", "Jan 1, 2027, 12:05 AM +14:00"],
  ["2026-12-31T23:59Z", "Dec 31, 11:59 PM UTC"],
])("displays %s relative to the current calendar year", (raw, expected) => {
  expect(displayMarkdown(raw)).toBe(expected);
});

it("leaves dates touching URL delimiters intact without a scheme", () => {
  const input = "api.example.com/q?from=2026-12-21 2026-12-21&to 2026-12-21?from /2026-12-21";
  expect(displayMarkdown(input)).toBe(input);
  const escaped = sanitizeMarkdown("api.example.com/q?x&2026-12-21");
  expect(displayMarkdown(escaped)).toBe(escaped);
});

it("rechecks the local year after New Year without reloading the renderer", () => {
  const before = new Date();
  try {
    vi.setSystemTime(new Date(2027, 0, 1, 0, 1));
    expect(displayMarkdown("2026-12-31 to 2027-01-05")).toBe("Thu, Dec 31, 2026 to Tue, Jan 5");
  } finally {
    vi.setSystemTime(before);
  }
});

it("reduces wide tables to labeled lines and removes unsafe targets", () => {
  const table = "| From | To | Duration | Link |\n|---|---|---|---|\n| JFK | SFO | 6h | [Open](file:///x) |";
  const markdown = sanitizeMarkdown(table);
  expect(markdown).toContain("**Duration** 6h");
  expect(markdown).not.toMatch(/file:|\|/);
});
