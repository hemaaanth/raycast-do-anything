import { expect, it, vi } from "vitest";
import { startAgent, screenHistory, type AgentDeps, type AgentEvent, type LLM } from "../../src/agent";
import { instructions } from "../../src/agent/protocol";
import { MonidClient } from "../../src/core/monid";
import type { QueryResult, QueryRunner } from "../../src/core/contracts";
import { MemoryKV } from "../../src/core/storage";
import { evaluate } from "../../src/openui";
import { toWidgetSpec } from "../../src/render";
import flight from "./fixtures/i-flight.json";
import schedule from "./fixtures/r-jinko-flights-schedule.json";
import surf from "./fixtures/i-surf.json";
import search from "./fixtures/r-surf-search-web.json";

// Recorded Monid responses from fixtures/monid-live-shapes. Only the model turns are scripted.
const demos = [
  {
    request: "Nonstop flights New York to San Francisco on Dec 28",
    title: "New York to San Francisco",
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
    list: '@Each(q.trips, "t", Item(t.slices[0].segments[0].flight_number, t.slices[0].segments[0].depart.time_local, null, [Tag(t.cabin_class)]))',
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
  const makeQueryRunner = vi.fn<AgentDeps["makeQueryRunner"]>(() => async () => result as QueryResult);
  const session = startAgent(
    { request },
    { monid: client, kv, llm, preferences: {}, now: () => result.fetchedAt, makeQueryRunner },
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
    runId: result.receipt.runId,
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

it("plans broad research from the request without prescribing a subject or a set of fields", () => {
  const prompt = instructions([], 0);
  expect(prompt).toContain("dossier, brief, comparison or overview");
  expect(prompt).toContain("default to three distinct groups");
  expect(prompt).toContain("a fourth only when the user asks for more depth");
  expect(prompt).toMatch(/defining facts.*financial measures.*distinguishing features.*recent developments/);
  expect(prompt).toContain("one discover query per group");
  expect(prompt).toContain("Cover each group with one read");
  expect(prompt).toContain("discover together, inspect together");
  expect(prompt).toContain("ONE run action (1 to 4 entries) for one Confirm");
  expect(prompt).toContain("Inspect the cheapest matching tool first");
  expect(prompt).toContain("Inspect just one per group unless it proves unusable");
  expect(prompt).toContain("If each group has an inexpensive match, go straight to run");
  expect(prompt).toContain("Keep the other reads");
  expect(prompt).toContain("exact per-call prices over per-result estimates");
  expect(prompt).toContain("require a price field in the results");
  expect(prompt).toContain("10 steps and 6 runs");
  expect(prompt).not.toMatch(
    /company|funding|valuation|investors|profile|headcount|logo|news|airport|flight|weather|forecast/i,
  );
});

it("asks for specific purpose titles and one fact per field", () => {
  const prompt = instructions([], 0);
  expect(prompt).toContain("noun phrase naming the specific facts");
  expect(prompt).toContain("one fact per display field");
  expect(prompt).not.toContain("·");
  expect(prompt).toContain("Every tile must show a real Query value as text");
  expect(prompt).toContain("Never invent facts, prices, costs, recipients, receipts, units or unit symbols");
});
