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
const demos = [
  {
    request: "Weather in New York for 3 days",
    inspect: weather,
    args: forecast.input,
    price: 950,
    rows: forecast.output.rows.map((row) => row.date),
    list: '@Each(q.rows, "r", Item(r.date, r.weather))',
    tile: '@Each(q.rows, "r", Entry(r.date, r.weather))',
  },
  {
    request: "Nonstop flights New York to San Francisco on Dec 28",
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
    list: '@Each(q.trips, "t", Item(t.slices[0].segments[0].flight_number, t.slices[0].segments[0].depart.time_local))',
    tile: '@Each(q.trips, "t", Entry(t.slices[0].segments[0].flight_number, t.cabin_class, t.slices[0].segments[0].flight_number + "-" + t.cabin_class))',
  },
  {
    request: "Search the web for best new Raycast extensions",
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
  const program = `root = List("${request}", ${list}, [Pin()], tile)
q = Query("${tool}", ${JSON.stringify(args)}, {})
tile = Tile("List", ${tile})`;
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
      expect(event.classification).toEqual({ kind: "exact", amountMicros: price });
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
  expect(toWidgetSpec(screen).items).toHaveLength(rows.length);
  const history = screenHistory(answer.seed);
  expect(history[0].content).toContain(rows[0]);
  expect(history[0].content).not.toContain("reportedCostMicros");
});

it("keeps forecast labels plain when the tool omits units", () => {
  const prompt = instructions([], 0);
  expect(prompt).toContain("New York · 3-Day Forecast");
  expect(prompt).toContain("Never infer or invent units");
  expect(prompt).toContain("precipitation_mm → mm, precipitation_chance → %");
  expect(prompt).toContain('bare numbers under plain labels like "High", "Low" and "Max wind"');
  expect(prompt).toContain("a bare degree sign as in 6.7° but never °C or °F");
  expect(prompt).toContain("at most one short note in a Detail body");
  expect(prompt).not.toContain("label the unit as not reported");
});

it("projects a temperature column into numeric chart points without adding units", async () => {
  const tool = weather.provider + weather.endpoint;
  const text = `root = List("Weather", @Each(q.rows, "r", Item(r.date, r.weather)), [Pin()], tile)
q = Query("${tool}", ${JSON.stringify(forecast.input)}, {})
tile = Tile("Charts", [Entry("High", q.rows.temp_max)])`;
  const screen = await evaluate(text, {
    tools: [tool],
    mode: "preview",
    queryRunner: async () => ({ data: forecast.output, fetchedAt: 1, fromCache: false }),
  });
  expect(toWidgetSpec(screen)).toMatchObject({
    kind: "Charts",
    items: [{ title: "High", points: forecast.output.rows.map((row) => row.temp_max) }],
  });
});
