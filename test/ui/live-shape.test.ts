import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import type { ToolDescriptor } from "../../src/core/contracts";
import { evaluate } from "../../src/openui";
import { planPin } from "../../src/pins/program";
import { toWidgetSpec } from "../../src/render/spec";
import { answerMarkdown } from "../../src/ui/answer";
import { pinMath, pinPrice, widgetSummary } from "../../src/ui/pinPlan";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const run = read("../agent/fixtures/run-crawl4ai-open-meteo-forecast.json");
const weather = read("../core/fixtures/i-weather.json") as ToolDescriptor;
const tool = run.provider + run.endpoint;
const programText = `root = List("Weather in New York", @Each(q.rows,"r",Item(r.date, r.weather,"Cloud",[r.temp_max,r.temp_min],null,[Copy(r.weather),FollowUp("Will it rain on " + r.date + "?")])),[Pin(),FollowUp("Email me this forecast")], tile)
q = Query("${tool}", ${JSON.stringify(run.input)}, {})
tile = Tile("Charts",[Entry("High", q.rows.temp_max, "high"),Entry("Low", q.rows.temp_min, "low")])`;

it("the live weather program shape gives clean Markdown, a Numbers tile and an exact pin price", async () => {
  const program = await evaluate(programText, {
    mode: "interactive",
    tools: [tool],
    queryRunner: async () => ({ data: run.output, fromCache: false, fetchedAt: Date.parse(run.completedAt) }),
  });
  // Markdown dates read as on screen. A date in the current year shows no year, so fix the clock.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
  const markdown = answerMarkdown(program.root);
  vi.useRealTimers();
  expect(markdown).toBe(
    [
      "# Weather in New York",
      "",
      "- Sun, Dec 20: overcast, 6.7, -1.6",
      "- Mon, Dec 21: overcast, 9.5, 0.4",
      "- Tue, Dec 22: overcast, 6.4, -0.4",
    ].join("\n"),
  );
  expect(toWidgetSpec(program)).toMatchObject({
    kind: "Stats",
    replay: false,
    items: [
      { title: "High", value: "6.7, 9.5, 6.4" },
      { title: "Low", value: "-1.6, 0.4, -0.4" },
    ],
  });
  expect(widgetSummary(toWidgetSpec(program))).toBe("Numbers: High, Low");
  expect(widgetSummary({ kind: "List", items: [] })).toBe("List: nothing to show yet");
  const { queries } = await planPin({
    id: "p",
    title: "Weather",
    programText,
    tools: [weather],
    createdAt: 0,
    intervalSeconds: 900,
    paid: null,
  });
  const price = pinPrice(queries, [weather]);
  expect(price).toEqual({ kind: "paid", perRefreshMicros: 950 });
  expect(pinMath(950, 900)).toBe("$0.00095 per refresh × 96 refreshes a day = up to $0.0912 a day");
});
