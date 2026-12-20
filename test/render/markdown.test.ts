import { expect, it } from "vitest";
import { sanitizeMarkdown } from "../../src/render/markdown";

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
