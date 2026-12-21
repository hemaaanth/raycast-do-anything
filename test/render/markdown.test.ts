import { expect, it } from "vitest";
import { displayMarkdown, sanitizeMarkdown } from "../../src/render/markdown";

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

it("labels amounts in tool text and tables and omits a runId field", () => {
  const notice = "**Tool text** · These amounts don’t indicate what Monid charged.";
  for (const body of [
    "Spent today: $0.00",
    "Billed $0.02",
    "Fees: $0.00",
    "Costs $0.01 per run",
    "Amount: $0.00",
    "| Tool | Cost |\n| Weather | $0.00 |",
  ]) {
    expect.soft(sanitizeMarkdown(body)).toBe(notice + "\n\n" + body);
  }
  expect.soft(sanitizeMarkdown("runId: 01MAAQ...")).toBe("");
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
