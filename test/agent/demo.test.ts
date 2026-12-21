import { expect, it, vi } from "vitest";
import { startAgent, screenHistory, type AgentDeps, type AgentEvent, type LLM } from "../../src/agent";
import { instructions } from "../../src/agent/protocol";
import { MonidClient, createQueryRunner } from "../../src/core/monid";
import type { QueryResult, QueryRunner } from "../../src/core/contracts";
import { MemoryKV } from "../../src/core/storage";
import { evaluate } from "../../src/openui";
import { toWidgetSpec } from "../../src/render";
import weather from "../core/fixtures/i-weather.json";
import forecast from "./fixtures/run-crawl4ai-open-meteo-forecast.json";
import flight from "./fixtures/i-flight.json";
import schedule from "./fixtures/r-jinko-flights-schedule.json";
import surf from "./fixtures/i-surf.json";
import search from "./fixtures/r-surf-search-web.json";

// Recorded Monid responses from fixtures/monid-live-shapes. Only the model turns are scripted.
const summary = 'r.weather + " · High " + r.temp_max + " · Low " + r.temp_min';
const forecastDemo = {
  request: "Weather in New York for 3 days",
  title: "New York · 3-Day Forecast",
  inspect: weather,
  args: forecast.input,
  price: 950,
  result: undefined,
  kind: "List",
  rows: forecast.output.rows.map((row) => row.date),
  list: `@Each(q.rows, "r", Item(r.date, ${summary}, "Cloud", [r.precipitation_chance + "%"]))`,
  tile: `@Each(q.rows, "r", Entry(r.date, ${summary}))`,
};

const demos = [
  forecastDemo,
  {
    ...forecastDemo,
    request: "Weather in New York for 3 days with today's numbers on the tile",
    kind: "Stats",
    list: `@Each(q.rows, "r", Item(r.date, null, "Cloud", [r.temp_max + " / " + r.temp_min],
      Detail(r.date, r.weather, [
        Meta("High", r.temp_max), Meta("Low", r.temp_min), Meta("Precipitation", r.precipitation_mm + " mm"),
        Meta("Rain chance", r.precipitation_chance + "%"), Meta("Max wind", r.wind_max)
      ]), [Copy(${summary})]))`,
    tile: '[Entry("High", q.rows[0].temp_max), Entry("Low", q.rows[0].temp_min), Entry("Rain", q.rows[0].precipitation_chance + "%")]',
  },
  {
    request: "Nonstop flights New York to San Francisco on Dec 28",
    title: "New York to San Francisco · Dec 28",
    kind: "List",
    inspect: flight,
    args: {
      body: {
        origin: "NYC",
        destination: "SFO",
        departure_date: "2026-12-28",
        trip_type: "oneway",
        max_stops: 0,
        limit: 5,
      },
    },
    price: 0,
    result: schedule,
    rows: schedule.data.trips.map((t) => t.slices[0].segments[0].flight_number),
    list: '@Each(q.trips, "t", Item(t.slices[0].segments[0].flight_number, t.slices[0].segments[0].depart.time_local + " · " + t.cabin_class))',
    tile: '@Each(q.trips, "t", Entry(t.slices[0].segments[0].flight_number, t.cabin_class, t.slices[0].segments[0].flight_number + "-" + t.cabin_class))',
  },
  {
    request: "Search the web for best new Raycast extensions",
    title: "New Raycast Extensions",
    kind: "List",
    inspect: surf,
    args: { queryParams: { q: "best new Raycast extensions", limit: 5 } },
    price: 6000,
    result: search,
    rows: search.data.data.map((r) => r.title),
    list: '@Each(q.data, "r", Item(r.title, r.description, "Globe", [], null, [Open(r.url)]))',
    tile: '@Each(q.data, "r", Entry(r.title, r.description, r.url, r.url))',
  },
];

it.each(demos)("$request", async (demo) => {
  const { request, inspect, args, price, list, tile, rows, result } = demo;
  const tool = inspect.provider + inspect.endpoint;
  const client = new MonidClient({
    apiKey: "fixture",
    fetch: async (url) => {
      if (String(url).endsWith("/inspect")) return Response.json(inspect);
      if (!result && String(url).endsWith("/run")) return Response.json(forecast);
      throw new Error("Unexpected request");
    },
  });
  vi.spyOn(client, "discover").mockResolvedValue([await client.inspect(inspect.provider, inspect.endpoint)]);
  const kv = new MemoryKV();
  const program = `root = List("${demo.title}", ${list}, [Pin()], tile)
q = Query("${tool}", ${JSON.stringify(args)}, {})
tile = Tile("${demo.kind}", ${tile})`;
  const script = [
    JSON.stringify({ action: "discover", q: request }),
    JSON.stringify({ action: "inspect", tool }),
    JSON.stringify({ action: "run", tool, input: args }),
    '{"action":"render"}\n' + program,
  ];
  const llm: LLM = {
    async *stream() {
      yield script.shift() ?? '{"action":"fail","reason":"Unexpected step"}';
    },
  };
  const makeQueryRunner = vi.fn<AgentDeps["makeQueryRunner"]>((confirmation) => {
    if (result) return async () => result as QueryResult;
    return createQueryRunner({ client, kv, dailyCapMicros: price, confirmation });
  });
  const session = startAgent(
    { request },
    { monid: client, kv, llm, preferences: {}, now: () => Date.parse(forecast.createdAt), makeQueryRunner },
  );
  const events: AgentEvent[] = [];
  for await (const event of session.events) {
    events.push(event);
    if (event.type === "confirm_needed") {
      expect(makeQueryRunner).not.toHaveBeenCalled();
      expect(event.runs[0].classification).toEqual({ kind: "exact", amountMicros: price });
      session.confirm(event.id, true);
    }
  }
  expect(events.find((event) => event.type === "error")).toBeUndefined();
  expect(events.filter((event) => event.type === "confirm_needed")).toHaveLength(price ? 1 : 0);
  expect(makeQueryRunner).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ query: { tool, args }, maxCostMicros: price }),
  );
  expect(events.find((event) => event.type === "receipt")?.receipt).toMatchObject({
    reportedCostMicros: price,
    runId: result?.receipt.runId ?? forecast.runId,
  });
  const answer = events.find((event) => event.type === "program")!;
  const queryRunner = vi.fn<QueryRunner>();
  const screen = await evaluate(answer.text, { ...answer, mode: "preview", queryRunner });
  expect(queryRunner).not.toHaveBeenCalled();
  expect(screen.root?.props.items).toMatchObject(rows.map((title) => ({ props: { title } })));
  const spec = toWidgetSpec(screen);
  if (inspect === weather) {
    const expected = forecast.output.rows.map((row) => ({
      title: row.date,
      subtitle: `${row.weather} · High ${row.temp_max} · Low ${row.temp_min}`,
      accessories: [row.precipitation_chance + "%"],
    }));
    if (demo.kind === "Stats") {
      expect(screen.root?.props.actions).toMatchObject([{ typeName: "Pin" }]);
      expect(screen.root?.props.items).toMatchObject(
        forecast.output.rows.map((row, i) => ({
          props: {
            title: row.date,
            accessories: [`${row.temp_max} / ${row.temp_min}`],
            actions: [{ typeName: "Copy", props: { text: expected[i].subtitle } }],
            detail: {
              props: {
                markdown: row.weather,
                metadata: [
                  { props: { title: "High", value: row.temp_max } },
                  { props: { title: "Low", value: row.temp_min } },
                  { props: { title: "Precipitation", value: row.precipitation_mm + " mm" } },
                  { props: { title: "Rain chance", value: row.precipitation_chance + "%" } },
                  { props: { title: "Max wind", value: row.wind_max } },
                ],
              },
            },
          },
        })),
      );
      expect(spec).toMatchObject(firstRowStats(forecast.output.rows[0]));
      const next = forecast.output.rows.slice(1);
      const refreshed = await evaluate(answer.text, {
        tools: answer.tools,
        mode: "widget-refresh",
        queryRunner: async () => ({ data: { rows: next }, fetchedAt: 2, fromCache: false }),
      });
      expect(toWidgetSpec(refreshed)).toMatchObject(firstRowStats(next[0]));
    } else {
      expect(screen.root?.props.items).toMatchObject(expected.map((props) => ({ props })));
      expect(spec).toMatchObject({
        kind: "List",
        items: expected.map(({ title, subtitle }) => ({ title, value: subtitle })),
      });
    }
  } else {
    expect(spec.items).toHaveLength(rows.length);
  }
  const history = screenHistory(answer.seed);
  expect(history[0].content).toContain(rows[0]);
  expect(history[0].content).not.toContain("reportedCostMicros");
});

it("keeps forecast labels plain when the tool omits units", () => {
  const prompt = instructions([], 0);
  expect(prompt).toContain("New York · 3-Day Forecast");
  expect(prompt).toContain("Never add unreported units or unit symbols such as °");
  expect(prompt).toContain("precipitation_mm → mm, precipitation_chance → %");
  expect(prompt).toContain('bare numbers under plain labels like "High", "Low" and "Max wind"');
  expect(prompt).not.toContain("may use a bare degree sign");
  expect(prompt).toContain("at most one short note in a standalone Detail body");
  expect(prompt).not.toContain("label the unit as not reported");
});

function firstRowStats(row: (typeof forecast.output.rows)[number]) {
  return {
    kind: "Stats",
    items: [
      { title: "High", value: String(row.temp_max) },
      { title: "Low", value: String(row.temp_min) },
      { title: "Rain", value: row.precipitation_chance + "%" },
    ],
  };
}

it("keeps List details and actions free of duplicates", () => {
  const prompt = instructions([], 0);
  expect(prompt).toContain("one short headline");
  expect(prompt).toContain("each remaining fact once as a Meta row");
  expect(prompt).toContain("Never repeat Meta facts in the body");
  expect(prompt).toContain("at most one action of each kind per item");
  expect(prompt).toContain("Never repeat screen actions on items");
});

it("asks for useful row subtitles and query values on every tile", () => {
  const prompt = instructions([], 0);
  expect(prompt).toContain("row label as the Item title");
  expect(prompt).toContain("With a detail pane, only the title and one accessory are visible");
  expect(prompt).toContain("most important fact in that accessory");
  expect(prompt).toContain("Without a detail pane, put 2 or 3 key facts in the subtitle");
  expect(prompt).toContain("up to three accessories");
  expect(prompt).toContain("Every tile must show at least one real Query value as text");
  expect(prompt).toContain("Stats with 2 to 4");
  expect(prompt).toContain('Entry("High", q.rows[0].temp_max)');
  expect(prompt).toContain("List tiles for ranked or dated rows");
  expect(prompt).toContain("Charts only for series with at least 8 points");
});
