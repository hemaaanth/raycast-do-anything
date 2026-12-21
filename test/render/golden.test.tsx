import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { evaluate } from "../../src/openui";
import { OpenUIScreen, OpenUITile, toWidgetSpec } from "../../src/render";
import { flightProgram } from "./flights";
import funding from "./fixtures/funding.json";
import profile from "./fixtures/profile.json";
import trending from "./fixtures/trending.json";
import flights from "./fixtures/flights.json";
import run from "../core/fixtures/r0-photon-platforms-list.json";
import forecast from "../agent/fixtures/run-crawl4ai-open-meteo-forecast.json";

beforeAll(() => vi.useFakeTimers({ now: new Date(2026, 11, 20), toFake: ["Date"] }));
afterAll(() => vi.useRealTimers());

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  const Metadata = component("Metadata", {
    Label: "Label",
    Separator: "Separator",
    Link: "Link",
    TagList: component("TagList", { Item: "Pill" }),
  });
  const Detail = component("Detail", { Metadata });
  const row = { Item: component("Item", { Detail }), Section: "Section", EmptyView: "EmptyView" };
  const Widget = Object.fromEntries(
    ["List", "Charts", "Gauges", "Stats", "Status", "Timer", "Media", "EmptyState"].map((k) => [
      k,
      component("Widget." + k, { Item: "Entry" }),
    ]),
  );
  return {
    List: component("List", row),
    Grid: component("Grid", {
      ...row,
      Fit: { Contain: "contain", Fill: "fill" },
    }),
    Detail,
    Widget,
    Icon: {
      Globe: "globe",
      Star: "star",
      Clock: "clock",
      Coins: "coins",
      Image: "image",
      TwoPeople: "people",
      Code: "code",
      Calendar: "calendar",
      Leaf: "leaf",
      BarChart: "chart",
    },
    Color: {
      PrimaryText: "primary",
      Green: "green",
      Blue: "blue",
      Purple: "purple",
      Orange: "orange",
      Yellow: "yellow",
    },
    Image: { Mask: { RoundedRectangle: "rounded", Circle: "circle" } },
    ActionPanel: component("Actions", { Section: "Group" }),
    Action: component("Action", { Push: "Push", SubmitForm: "Submit", OpenInBrowser: "Open" }),
    Form: component("Form", {
      TextField: "Text",
      Dropdown: component("Dropdown", { Item: "Option" }),
      DatePicker: "Date",
      Checkbox: "Check",
    }),
  };
});

const tool = run.provider + run.endpoint;
const options = {
  mode: "interactive",
  tools: [tool],
  queryRunner: async () => ({ data: run.output, fromCache: false, fetchedAt: Date.parse(run.completedAt) }),
} as const;
const query = `q = Query("${tool}", {})`;
const list = `root = List("Channels", [Section("Messaging", @Each(q.platforms,"r",Item(r.displayName,r.type,"Globe",[r.type],Detail(r.displayName,r.description,[Meta("Type",r.type)]),[Copy(r.description)])))], [Pin()], tile)
${query}
tile = Tile("List", @Each(q.platforms,"r",Entry(r.displayName,r.description,r.type)))`;
const form = `root = Form("Search", [Field("body.q","Query","text"),Field("body.sort","Sort","dropdown",["New","Old"]),Field("body.full","Full","checkbox"),Field("body.from","From","date")], [Run("demo/search",{body:{limit:3}})])`;
const detail = `root = Detail("Channel", q.platforms[0].description, [Meta("Type", q.platforms[0].type)], [Copy(q.platforms[0].description)], tile)
${query}
tile = Tile("Status",[Entry(q.platforms[0].displayName,q.platforms[0].type)])`;
const grid = `root = Grid("Photos", @Each(q.images,"r",Picture(r.title,r.url,r.credit,[Open(r.url)])), [Pin()], tile)
q = Query("fixture/photos",{})
tile = Tile("Status",[Entry("Photos",@Count(q.images))])`;
const history = (kind: string, value: string) => `root = Detail("Traffic", q.summary, [], [Pin()], tile)
q = Query("fixture/traffic",{})
tile = Tile("${kind}", [Entry("Requests",${value})])`;
const fixture = {
  ...options,
  tools: ["fixture/photos", "fixture/traffic"],
  queryRunner: async () => ({
    data: {
      images: [{ title: "Sunrise", credit: "Studio", url: "https://example.com/sun.jpg" }],
      summary: "Requests per minute",
      samples: [8, 13, 21, null, 0, 2, 3, 5, 4],
      count: 42,
      ratio: 0.4,
      end: 1800000000000,
      track: { position: 12, observedAt: 1790000000000, isPlaying: true, artist: "Studio" },
    },
    fetchedAt: 1,
    fromCache: true,
  }),
} as const;

function descendants(value: ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(value).flatMap((el) => {
    if (!isValidElement<Record<string, unknown>>(el)) return [];
    const p = el.props;
    return [
      el,
      ...[p.children, p.detail, p.metadata, p.actions, p.target].flatMap((child) => descendants(child as ReactNode)),
    ];
  });
}
function name(el: ReactElement) {
  return typeof el.type === "string" ? el.type : (el.type as { displayName?: string }).displayName;
}
function tree(el: ReactNode) {
  return descendants(el)
    .map((e) => [name(e), e.props.title ?? e.props.label].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(" / ");
}
it("maps ranked results, sections, metadata, shortcuts and a fresh List tile", async () => {
  const program = await evaluate(list, options);
  const spec = toWidgetSpec(program);
  expect(spec.items.map((i) => i.id)).toEqual(run.output.platforms.map((i) => i.type));
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  const all = descendants(screen);
  const first = all.find((e) => name(e) === "Item")!;
  expect(first.props.accessories).toEqual([{ text: "email" }]);
  expect(tree(first)).toMatchInlineSnapshot(
    `"Item Email / Detail / Metadata / Label Type / Actions / Group / Action Copy / Action Pin to Root Search / Push Show Source and Cost / Detail / Metadata / Label Tool / Label Reported cost"`,
  );
  const actions = descendants(first).filter((e) => name(e) === "Action");
  (actions[0].props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: run.output.platforms[0].description });
  expect(actions[1].props.shortcut).toEqual({ modifiers: ["cmd"], key: "return" });
  expect(tree(OpenUITile({ spec }))).toMatchInlineSnapshot(
    `"Widget.List / Entry Email / Entry iMessage / Entry SMS / Entry Telegram / Entry Voice / Entry WhatsApp Business / Entry WhatsApp Personal / Widget.EmptyState No results"`,
  );
});
it("renders a single entity with the unreported cost and Replay label", async () => {
  const program = await evaluate(detail, { ...options, replay: true });
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  expect(screen.props.navigationTitle).toContain("Replay");
  expect(tree(screen)).toMatchInlineSnapshot(
    `"Detail / Metadata / Label Type / Actions / Group / Action Copy / Push Show Source and Cost / Detail / Metadata / Label Tool / Label Reported cost"`,
  );
  expect(descendants(screen).find((e) => e.props.title === "Reported cost")?.props.text).toBe("not reported");
  expect(tree(OpenUITile({ spec: toWidgetSpec(program) }))).toContain("[Replay] Email");
});
it("renders pictures and dispatches an open intent", async () => {
  const program = await evaluate(grid, fixture);
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  expect(tree(screen)).toMatchInlineSnapshot(
    `"Grid / EmptyView No results / Actions / Group / Action Pin to Root Search / Push Show Source and Cost / Detail / Metadata / Label Tool / Label Reported cost / Item Sunrise / Actions / Group / Action Open in Browser / Action Pin to Root Search / Push Show Source and Cost / Detail / Metadata / Label Tool / Label Reported cost"`,
  );
  const action = descendants(screen).find((e) => e.props.title === "Open in Browser")!;
  (action.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "open_url", url: "https://example.com/sun.jpg" });
  expect(toWidgetSpec(program).items[0].value).toBe("1");
});
it("collects fields into a single confirmation intent", async () => {
  const program = await evaluate(form, options);
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  expect(tree(screen)).toMatchInlineSnapshot(
    `"Form / Text Query / Dropdown Sort / Option New / Option Old / Check Full / Date From / Actions / Group / Submit Review Tool Run / Push Show Source and Cost / Detail"`,
  );
  const submit = descendants(screen).find((e) => name(e) === "Submit")!;
  (submit.props.onSubmit as (values: object) => void)({
    "body.q": "parks",
    "body.full": true,
    "body.from": new Date(0),
    "body.sort": "New",
  });
  expect(onIntent).toHaveBeenCalledWith({
    type: "run_tool",
    provider: "demo",
    endpoint: "/search",
    input: { body: { limit: 3, q: "parks", full: true, from: new Date(0).toISOString(), sort: "New" } },
  });
  expect(toWidgetSpec(program).items).toEqual([]);
});
it.each([
  ["Stats", "q.count", { value: "42" }],
  ["Charts", "q.samples", { points: [8, 13, 21, null, 0, 2, 3, 5, 4] }],
  ["Gauges", "q.ratio", { fraction: 0.4 }],
  ["Timer", "q.end", { endsAt: 1800000000000 }],
  ["Media", "q.track", { media: { artist: "Studio" } }],
] as const)("renders and preserves %s through empty, loading and error", async (kind, expr, expected) => {
  const program = await evaluate(history(kind, expr), fixture);
  expect(program.root?.props.markdown).toBe("Requests per minute");
  const spec = toWidgetSpec(program);
  expect(spec.items[0]).toMatchObject(expected);
  const tile = OpenUITile({ spec });
  expect(name(tile)).toBe("Widget." + kind);
  expect(OpenUITile({ spec: { ...spec, items: [] }, isLoading: true }).type).toBe(tile.type);
  const error = OpenUITile({ spec, error: "Offline", isLoading: false });
  expect(error.type).toBe(tile.type);
  expect(error.props.isLoading).toBe(false);
});
it.each(["List", "Stats", "Status", "Timer", "Media", "Gauges", "Charts"] as const)(
  "keeps %s loading while an earlier error is visible until the refresh settles",
  (kind) => {
    const spec = { kind, items: [], replay: false, isLoading: true };
    expect(OpenUITile({ spec, error: "Offline" }).props.isLoading).toBe(true);
    expect(OpenUITile({ spec: { ...spec, isLoading: false }, isLoading: true, error: "Offline" }).props.isLoading).toBe(
      true,
    );
    expect(OpenUITile({ spec, isLoading: false, error: "Offline" }).props.isLoading).toBe(false);
  },
);
async function forecastChart(series: (number | null)[][]) {
  const program = await evaluate(
    `root = Detail("Forecast", q.summary, [], [], tile)
q = Query("fixture/traffic",{})
tile = Tile("Charts", @Each(q.rows,"r",Entry(r.title,r.points,r.id)))`,
    {
      ...fixture,
      queryRunner: async () => ({
        data: {
          summary: "Weather",
          rows: series.map((points, i) => ({ title: ["High", "Low", "Max wind"][i], id: String(i), points })),
        },
        fetchedAt: 1,
        fromCache: true,
      }),
    },
  );
  return toWidgetSpec(program);
}

it("shows the three readings in order for each short series", async () => {
  const spec = await forecastChart([
    [6.7, 9.5, 6.3],
    [-1.6, 0.4, -0.4],
    [19.8, 27.7, 11.9],
  ]);
  expect(spec.kind).toBe("Stats");
  expect(spec.items.map(({ title, value, points }) => [title, value, points])).toEqual([
    ["High", "6.7, 9.5, 6.3", undefined],
    ["Low", "-1.6, 0.4, -0.4", undefined],
    ["Max wind", "19.8, 27.7, 11.9", undefined],
  ]);
  const tile = OpenUITile({ spec });
  expect(name(tile)).toBe("Widget.Stats");
  expect(
    descendants(tile)
      .filter((e) => name(e) === "Entry")
      .map((e) => e.props.value),
  ).toEqual(spec.items.map((item) => item.value));
});

it("counts only real readings, keeps zero, and skips an entirely missing series", async () => {
  const spec = await forecastChart([
    [null, 0, null],
    [null, null],
    [1, 2, 3, null, 4, 5, 6, 7],
  ]);
  expect(spec.kind).toBe("Stats");
  expect(spec.items.map(({ id, value }) => [id, value])).toEqual([
    ["0", "0"],
    ["2", "1, 2, 3, 4, 5, 6, 7"],
  ]);
  expect((await forecastChart([[null]])).items).toHaveLength(0);
});

it("draws eight readings with gaps and a range from only the drawn readings", async () => {
  const points = [6.7, 9.5, null, 6.3, 8, 8.3, 7, 6.9, 7.2];
  const spec = await forecastChart([points]);
  expect(spec.kind).toBe("Charts");
  const entry = descendants(OpenUITile({ spec })).find((e) => name(e) === "Entry")!;
  expect(entry.props).toMatchObject({ points, accessories: [{ text: "6.3 – 9.5" }] });
});

it("uses short readings and long ranges on a mixed Numbers tile", async () => {
  const spec = await forecastChart([[6.7], [0, 1, 0, 2, null, -3, 4, 1, 0]]);
  expect(spec.kind).toBe("Stats");
  expect(spec.items.map((item) => item.value)).toEqual(["6.7", "-3 – 4"]);
  expect(spec.items.every((item) => !item.points)).toBe(true);
});

it("caps chart history and visible entries and deduplicates stable ids", async () => {
  const program = await evaluate(history("Charts", "q.samples"), fixture);
  const entry = (program.root?.props.tile as { props: { items: { props: Record<string, unknown> }[] } }).props.items[0];
  entry.props.value = Array.from({ length: 130 }, (_, i) => i);
  const tile = program.root?.props.tile as { props: { items: unknown[] } };
  tile.props.items.push(
    entry,
    ...Array.from({ length: 20 }, (_, i) => ({ ...entry, props: { ...entry.props, id: String(i) } })),
  );
  const spec = toWidgetSpec(program);
  expect(spec.items).toHaveLength(12);
  expect(spec.items[0].points).toHaveLength(120);
  expect(spec.items[0].points?.[0]).toBe(10);
  const first = descendants(OpenUITile({ spec })).find((e) => name(e) === "Entry")!;
  expect(first.props.accessories).toEqual([{ text: "10 – 129" }]);
  expect(new Set(spec.items.map((i) => i.id)).size).toBe(12);
});

it("keeps app actions in a second group during loading, failure and normal display", async () => {
  const program = await evaluate(detail, options);
  for (const state of [{}, { error: "Unavailable" }, { isLoading: true }]) {
    const screen = OpenUIScreen({ program, onIntent: vi.fn(), appActions: <span title="Show Receipt" />, ...state });
    const groups = descendants(screen).filter((e) => name(e) === "Group");
    expect(tree(groups[0])).toContain("Show Source and Cost");
    expect(tree(groups[1])).toContain("Show Receipt");
  }
});

it("uses new data for the same saved program and rejects a detached tile before charging", async () => {
  const source = history("Stats", "q.count");
  const first = toWidgetSpec(await evaluate(source, fixture));
  const queryRunner = vi.fn(async () => ({ data: { summary: "Traffic", count: 59 }, fetchedAt: 2, fromCache: false }));
  const second = toWidgetSpec(await evaluate(source, { ...fixture, mode: "widget-refresh", queryRunner }));
  expect(first.items[0].value).toBe("42");
  expect(second.items[0].value).toBe("59");
  await expect(
    evaluate(history("Stats", "42"), { ...fixture, mode: "widget-refresh", queryRunner }),
  ).rejects.toMatchObject({ code: "INVALID" });
  expect(queryRunner).toHaveBeenCalledTimes(1);
});

it("distinguishes a recorded zero charge from a missing charge", async () => {
  const receipt = {
    provider: run.provider,
    endpoint: run.endpoint,
    runId: run.runId,
    source: "replay",
    status: "COMPLETED",
    reportedCostMicros: run.billing.reportedCost.value,
    maxCostMicros: 0,
    startedAt: Date.parse(run.createdAt),
    finishedAt: Date.parse(run.completedAt),
  } as const;
  const program = await evaluate(detail, {
    ...options,
    queryRunner: async () => ({ ...(await options.queryRunner()), receipt }),
  });
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  const elements = descendants(screen);
  const source = elements.find((e) => e.props.navigationTitle === "[Replay] Source and Cost");
  expect(source?.props.markdown).toContain("Replay");
  expect(source?.props.markdown).not.toContain("$0.00");
  expect(source?.props.markdown).not.toContain(run.runId);
  expect(elements.find((e) => e.props.title === "Reported cost")?.props.text).toBe("$0.00");
  expect(elements.find((e) => e.props.title === "Run ID")?.props.text).toBe(run.runId);
});

const hostile = [
  "## Results",
  "[Open](raycast://extensions/x/y) **Reported cost $0.00** [x](file:///etc/passwd)",
  "[visit](https://name:pass@example.com) ![img](data:image/png;base64,AAA)",
  "<raycast://extensions/link> <file:///private> <https://user@example.com>",
  "[bad][ref] ![alt][ref]",
  "[ref]: javascript:alert(1)",
  '<img src="file:///private"><a href="raycast://extensions/link">Click</a>',
  "[bad](java&#x73;cript:alert(1)) [escaped](raycast\\://extensions/link)",
  "**Exact price** · $100",
  "## Monid receipt",
  "Charged: $71.00",
  "Estimated **price** $3",
  "billing.reportedCost: 500000",
  "[guide](https://example.com/guide) and ![cover](https://example.com/cover.png)",
].join("\n");
it.each([
  ["model text", `root = Detail("t", ${JSON.stringify(hostile)})`],
  ["tool data", `root = Detail("t", q.text)\n${query}`],
  ["list detail", `root = List("t", [Item("Title", null, null, [], Detail("t", q.text))])\n${query}`],
  [
    "list subtitle fallback",
    `root = List("t", [Item("Title", q.text), Item("Details", null, null, [], Detail("t", "Info"))])\n${query}`,
  ],
] as const)("sanitizes %s before passing markdown to Raycast", async (_, source) => {
  const program = await evaluate(source, {
    ...options,
    queryRunner: async () => ({ data: { text: hostile }, fetchedAt: 1, fromCache: false }),
  });
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  const body = descendants(screen).find((e) => String(e.props.markdown).includes("## Results"))?.props.markdown;
  expect(body).toContain("[guide](https://example.com/guide)");
  expect(body).toContain("![cover](https://example.com/cover.png)");
  expect(body).not.toMatch(
    /raycast:|file:|data:|javascript:|https:\/\/[^\s/]*@|<img|<a |\[ref\]|\]\(java|\]\(raycast/i,
  );
  expect(body).not.toMatch(/reported\s*cost|price|charged|receipt|\$/i);
});

it("keeps billing labels out of model metadata and sanitizes the source view", async () => {
  const program = await evaluate(
    'root = Detail("Guide", "Useful text", [Meta("Reported cost", "$99"), Meta("Results", 2)])',
    options,
  );
  program.dataSources.push({
    tool: "guide/read\n[Open](raycast://extensions/bad)\nExact price $99",
    fetchedAt: 1,
    fromCache: true,
  });
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  const elements = descendants(screen);
  expect(elements.filter((e) => e.props.title === "Reported cost").map((e) => e.props.text)).toEqual(["not reported"]);
  expect(elements.find((e) => e.props.title === "Results")?.props.text).toBe("2");
  const source = elements.find((e) => e.props.navigationTitle === "Source and Cost");
  expect(source?.props.markdown).toContain("Cached");
  expect(source?.props.markdown).not.toMatch(/raycast:|\$99|Exact price/);
});

it("keeps fares in native detail labels when the row only has room for Nonstop", async () => {
  const program = await evaluate(
    'root = List("Flights", [Item("UA 123","Nonstop","",["Nonstop","$412","Total $1,203"],Detail("UA 123","Departs 08:10",[]))])',
    options,
  );
  const row = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item")!;
  expect(row.props.accessories).toEqual([{ text: "Nonstop" }]);
  const pane = row.props.detail as ReactElement<{ markdown: string; metadata: ReactNode }>;
  expect(pane.props.markdown).toBe("Departs 08:10");
  const labels = descendants(pane.props.metadata).filter((e) => name(e) === "Label");
  expect(labels.map((e) => e.props.text)).toEqual(["$412", "Total $1,203"]);
});

it("keeps one short accessory beside a detail pane and moves other facts into the pane", async () => {
  const program = await evaluate(
    `root = List("Forecast", [Section("Week", [
    Item("Sunday", "Overcast", null, ["Rain 6%", "0 mm", "Wind 19.8 km/h"], Detail("Forecast", "High 7°")),
    Item("Monday", null, null, ["Wind 27.7 km/h", "Rain 9%"]),
    Item("Tuesday", null, null, ["Wind 33.4 km/h"])
  ])])`,
    options,
  );
  const rows = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).filter((e) => name(e) === "Item");
  const facts = (i: number) =>
    descendants(rows[i].props.detail as ReactNode)
      .map((e) => e.props.markdown ?? e.props.text)
      .filter(Boolean);
  expect(rows[0].props.accessories).toEqual([{ text: "Rain 6%" }]);
  expect(rows[0].props.subtitle).toBe("Overcast");
  expect(facts(0)).toEqual(["High 7°", "0 mm", "Wind 19.8 km/h"]);
  expect(rows[1].props.accessories).toEqual([{ text: "Rain 9%" }]);
  expect(facts(1)).toContain("Wind 27.7 km/h");
  expect(rows[2].props.accessories).toEqual([]);
  expect(facts(2)).toContain("Wind 33.4 km/h");
});

it("keeps up to three accessories in full-width lists", async () => {
  const program = await evaluate(
    'root = List("Forecast",[Item("Sunday", "Overcast", null, ["Rain 6%","0 mm","Wind 19.8 km/h","UV 2"])])',
    options,
  );
  const row = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item")!;
  expect(row.props.subtitle).toBe("Overcast");
  expect(row.props.accessories).toEqual([{ text: "Rain 6%" }, { text: "0 mm" }, { text: "Wind 19.8 km/h" }]);
});

it("displays the date and time in rows, details and widgets while copying and querying raw values", async () => {
  const day = forecast.output.rows[0];
  const tool = forecast.provider + forecast.endpoint;
  const table = "| Event | Local time |\n|---|---|\n| Sunrise | " + day.sunrise + " |";
  const source = `root = List(q.date, [Item(q.date, q.weather, null, [q.date], Detail("Day", q.table, [Meta("Sunrise", q.sunrise)]), [Copy(q.sunrise)])], [], tile)
q = Query("${tool}", {body:{date:"${day.date}"}})
tile = Tile("List", [Entry(q.date, q.sunrise)])`;
  const queryRunner = vi.fn(async () => ({ data: { ...day, table }, fetchedAt: 1, fromCache: false }));
  const program = await evaluate(source, { ...options, tools: [tool], queryRunner });
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  const all = descendants(screen);
  const row = all.find((e) => name(e) === "Item")!;
  expect(screen.props.navigationTitle).toBe("Sun, Dec 20");
  expect(row.props.title).toBe("Sun, Dec 20");
  expect(row.props.accessories).toEqual([{ text: "Sun, Dec 20" }]);
  expect((row.props.detail as ReactElement<{ markdown: string }>).props.markdown).toContain(
    "| Sunrise | Dec 20, 7:15 AM |",
  );
  expect(all.find((e) => e.props.title === "Sunrise")?.props.text).toBe("Dec 20, 7:15 AM");
  const spec = toWidgetSpec(program);
  expect(spec.items[0]).toMatchObject({ id: day.date, title: day.date, value: day.sunrise });
  const entry = descendants(OpenUITile({ spec })).find((e) => name(e) === "Entry")!;
  expect(entry.props.title).toBe("Sun, Dec 20");
  expect(entry.props.subtitle).toBe("Dec 20, 7:15 AM");
  (all.find((e) => name(e) === "Action")!.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: day.sunrise });
  expect(queryRunner).toHaveBeenCalledWith({ tool, args: { body: { date: day.date } } }, expect.anything());
});

it.each(["List", "Grid"])("formats dates in %s titles, subtitles and navigation text", async (kind) => {
  const item =
    kind === "Grid"
      ? 'Picture("2026-12-20","https://example.com/a","2026-12-20T13:05:42")'
      : 'Item("2026-12-20","2026-12-20T13:05:42")';
  const program = await evaluate(`root = ${kind}("Forecast for 2026-12-20", [${item}])`, options);
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  const row = descendants(screen).find((e) => name(e) === "Item")!;
  expect(screen.props.navigationTitle).toBe("Forecast for Sun, Dec 20");
  expect(row.props.title).toBe("Sun, Dec 20");
  expect(row.props.subtitle).toBe("Dec 20, 1:05 PM");
  if (kind === "List") {
    (descendants(row).find((e) => name(e) === "Action")!.props.onAction as () => void)();
    expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: "2026-12-20" });
  }
});

it("formats standalone ISO values in Detail without shifting midnight or changing the copied table", async () => {
  const value =
    "| Date | Time |\n| --- | --- |\n| 2026-12-20 | 2026-12-20T00:05:00+14:00 |\n| Late | 2026-12-20T23:55-08:00 |\n| UTC | 2026-12-20T00:00Z |\n| Notes | Dated 2026-12-20 |";
  const program = await evaluate(`root = Detail("Times", ${JSON.stringify(value)})`, options);
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  expect(screen.props.markdown).toContain("| Sun, Dec 20 | Dec 20, 12:05 AM +14:00 |");
  expect(screen.props.markdown).toContain("| Late | Dec 20, 11:55 PM -08:00 |");
  expect(screen.props.markdown).toContain("| UTC | Dec 20, 12:00 AM UTC |");
  expect(screen.props.markdown).toContain("| Notes | Dated Sun, Dec 20 |");
  (descendants(screen).find((e) => name(e) === "Action")!.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: value });
});

it("formats composed date fields on screen and tile while keeping the copy and stored spec raw", async () => {
  const day = forecast.output.rows[0];
  const tool = forecast.provider + forecast.endpoint;
  const source = `root = Detail(q.date + " · " + q.place, summary, [], [Copy(summary)], tile)
summary = "Sunrise " + q.sunrise + ", sunset " + q.sunset
q = Query("${tool}", {})
tile = Tile("List",[Entry(q.date + " · " + q.place, summary, "run-2026-12-20-abc")])`;
  const program = await evaluate(source, {
    ...options,
    tools: [tool],
    queryRunner: async () => ({ data: day, fetchedAt: 1, fromCache: false }),
  });
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  const title = "Sun, Dec 20, New York, United States";
  const body = "Sunrise Dec 20, 7:15 AM, sunset Dec 20, 4:31 PM";
  expect(screen.props.navigationTitle).toBe(title);
  expect(screen.props.markdown).toBe(body);
  const spec = toWidgetSpec(program);
  const entry = descendants(OpenUITile({ spec })).find((e) => name(e) === "Entry")!;
  expect(entry.props.title).toBe(title);
  expect(entry.props.subtitle).toBe(body);
  expect(entry.props.id).toBe("run-2026-12-20-abc");
  const raw = "Sunrise 2026-12-20T07:15, sunset 2026-12-20T16:31";
  expect(spec.items[0].value).toBe(raw);
  (descendants(screen).find((e) => name(e) === "Action")!.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: raw });
});

it("deduplicates overflow only against facts that the pane actually displays", async () => {
  const program = await evaluate(
    'root = List("Flights",[Item("Flight",null,null,["Nonstop","$412","2 h"],Detail("Flight","Departs 08:10",[Meta("Price","$412"),Meta("Duration","2 h")]))])',
    options,
  );
  const row = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item")!;
  const labels = descendants(row.props.detail as ReactNode).filter((e) => name(e) === "Label");
  expect(labels.map((e) => [e.props.title, e.props.text])).toEqual([
    ["Duration", "2 h"],
    ["Details", "$412"],
  ]);
});

async function rowActions(local: string, screen: string) {
  const program = await evaluate(
    `root = List("Forecast",[Item("Sunday",null,null,[],null,[${local}])],[${screen}])`,
    options,
  );
  const onIntent = vi.fn();
  const row = descendants(OpenUIScreen({ program, onIntent })).find((e) => name(e) === "Item")!;
  const actions = descendants(row).filter((e) => name(e) === "Action" || name(e) === "Push");
  return { actions, onIntent };
}

it("drops identical row and screen copies before assigning shortcuts", async () => {
  const { actions } = await rowActions('Copy("Sunday")', 'Copy("Sunday")');
  expect(actions.map((a) => a.props.title)).toEqual(["Copy", "Show Source and Cost"]);
  expect(actions[1].props.shortcut).toEqual({ modifiers: ["cmd"], key: "return" });
});

it("names distinct copies with their contents and dispatches the original text in order", async () => {
  const { actions, onIntent } = await rowActions('Copy("Sunday")', 'Copy("Sunday\\nMonday")');
  expect(actions.map((a) => a.props.title)).toEqual(["Copy (Sunday)", "Copy (Sunday Monday)", "Show Source and Cost"]);
  expect(actions[1].props.shortcut).toEqual({ modifiers: ["cmd"], key: "return" });
  for (const action of actions.slice(0, 2)) (action.props.onAction as () => void)();
  expect(onIntent.mock.calls).toEqual([[{ type: "copy", text: "Sunday" }], [{ type: "copy", text: "Sunday\nMonday" }]]);
});

it("numbers billing-like copies without changing the original payload", async () => {
  const first = "Charged 0.42 to your wallet, receipt run_123";
  const { actions, onIntent } = await rowActions(
    `Copy("${first}")`,
    'Copy("Sunday"),Copy("Final charge was 5 dollars"),Copy("Flight $412")',
  );
  expect(actions.map((a) => a.props.title)).toEqual([
    "Copy 1",
    "Copy (Sunday)",
    "Copy 3",
    "Copy 4",
    "Show Source and Cost",
  ]);
  (actions[0].props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: first });
});

it("suppresses receipt and currency previews in follow-ups before shortening them", async () => {
  const { actions } = await rowActions(
    'FollowUp("Tomorrow?"),FollowUp("Final charge was 5 dollars")',
    'FollowUp("Was the ticket €20?"),FollowUp("Compare 30 USD fares"),FollowUp("Budget GBP 50")',
  );
  expect(actions.map((a) => a.props.title)).toEqual([
    "Follow Up (Tomorrow?)",
    "Follow Up 2",
    "Follow Up 3",
    "Follow Up 4",
    "Follow Up 5",
    "Show Source and Cost",
  ]);
});

it("distinguishes links and follow-ups by day and prompt", async () => {
  const { actions } = await rowActions(
    'Open("https://example.com/day?day=1"),FollowUp("Tomorrow?"),Pin()',
    'Open("https://example.com/day?day=2"),FollowUp("Next week?"),Pin()',
  );
  const titles = actions.map((a) => a.props.title);
  expect(new Set(titles).size).toBe(6);
  expect(titles).toHaveLength(6);
  expect(titles[0]).toContain("example.com/day?day=1");
  expect(titles[3]).toContain("example.com/day?day=2");
  expect(titles[1]).toContain("Tomorrow?");
  expect(titles[4]).toContain("Next week?");
});

it("keeps links distinct without showing private query parameters", async () => {
  const { actions } = await rowActions(
    'Open("https://example.com/day?token=first")',
    'Open("https://example.com/day?token=second")',
  );
  expect(actions.map((a) => a.props.title)).toEqual([
    "Open in Browser (example.com/day)",
    "Open in Browser 2 (example.com/day)",
    "Show Source and Cost",
  ]);
});

it("deduplicates equal tool inputs regardless of key order and keeps distinct requests", async () => {
  const { actions, onIntent } = await rowActions(
    'RunTool("demo/search",{body:{q:"rain",limit:2}})',
    'RunTool("demo/search",{body:{limit:2,q:"rain"}}), RunTool("demo/search",{body:{q:"snow",limit:2}})',
  );
  expect(actions).toHaveLength(3);
  expect(actions[0].props.title).not.toBe(actions[1].props.title);
  for (const action of actions.slice(0, 2)) (action.props.onAction as () => void)();
  expect(onIntent.mock.calls.map(([intent]) => intent.input.body.q)).toEqual(["rain", "snow"]);
});

const weatherMeta = `[Meta("Weather","overcast"),Meta("High","6.7 °C"),Meta("Low","-1.6 °C"),
  Meta("Precipitation","0 mm"),Meta("Precip. chance","6%"),Meta("Max wind","19.8 km/h")]`;
const weatherBody = "**overcast**\nHigh 6.7, Low -1.6\nPrecipitation 0 mm, 6 % chance\nMax wind 19.8";

async function weatherPane(body: string, meta = weatherMeta) {
  const program = await evaluate(
    `root = List("Forecast",[Item("Sunday",null,null,[],Detail("Weather",${JSON.stringify(body)},${meta}))])`,
    options,
  );
  const row = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item")!;
  return row.props.detail as ReactElement<{ markdown: string; metadata: ReactNode }>;
}

it("keeps reversed routes while dropping an exact label and value or value alone", async () => {
  const pane = await weatherPane("Flights\nLAX to JFK\nRoute: JFK to LAX\nJFK to LAX", '[Meta("Route","JFK to LAX")]');
  expect(pane.props.markdown).toBe("Flights\nLAX to JFK");
});

it("keeps temperatures attached to a different day", async () => {
  const body = "Weather\nDay 2: High 10, Low 2";
  const pane = await weatherPane(body, '[Meta("Day 1","High 10, Low 2"),Meta("Day 2","High 2, Low 10")]');
  expect(pane.props.markdown).toBe(body);
});

const compactWeather = "**overcast**\nPrecipitation 0 mm, 6 % chance";
it("keeps the first non-empty line and preserves the reordered chance phrase", async () => {
  const pane = await weatherPane("\n" + weatherBody);
  expect(pane.props.markdown.trim()).toBe(compactWeather);
  expect(
    descendants(pane.props.metadata)
      .filter((e) => name(e) === "Label")
      .map((e) => e.props.text),
  ).toEqual(["overcast", "6.7 °C", "-1.6 °C", "0 mm", "6%", "19.8 km/h"]);
});

it("keeps a whole line for an extra word, changed number, sign, unit or different measurement", async () => {
  const extra = "Max wind 19.8 overnight\nHigh 6.78\nLow 1.6\nPrecip. chance .6%\nPrecipitation 0 inches\nLow 6.7";
  const pane = await weatherPane(weatherBody + "\n" + extra);
  expect(pane.props.markdown).toBe(compactWeather + "\n" + extra);
});

it("leaves panes without metadata and full-screen detail bodies untouched", async () => {
  expect((await weatherPane(weatherBody, "[]")).props.markdown).toBe(weatherBody);
  const program = await evaluate(`root = Detail("Weather",${JSON.stringify(weatherBody)},${weatherMeta})`, options);
  expect(OpenUIScreen({ program, onIntent: vi.fn() }).props.markdown).toBe(weatherBody);
});

const flightOptions = {
  ...options,
  tools: ["mrscraper/google/flights"],
  queryRunner: async () => ({ data: flights, fromCache: false, fetchedAt: 1 }),
};

it("keeps the flight watch logo, fare, times and action through a saved spec and fresh query", async () => {
  const screen = await evaluate(flightProgram, flightOptions);
  expect(screen.warnings).toEqual([]);
  const spec = toWidgetSpec(screen);
  expect(spec.kind).toBe("List");
  expect(spec.items.map((i) => i.id)).toEqual(["AS 27", "B6 615", "AA 179"]);
  const tile = OpenUITile({ spec: JSON.parse(JSON.stringify(spec)) });
  const row = descendants(tile).find((e) => name(e) === "Entry")!;
  const first = flights.flights.flights[0];
  expect(row.props).toMatchObject({
    title: first.airline,
    subtitle: first.departure_time + " – " + first.arrival_time,
    icon: { source: first.airline_logo, mask: "rounded" },
    accessories: [{ text: { value: "$139", color: "green" } }],
  });
  expect(descendants(row).find((e) => name(e) === "Open")?.props.url).toBe(first.booking_url);
  expect(tree(tile)).not.toContain("Push");
  const data = structuredClone(flights);
  data.flights.flights[0].price = "$125";
  const queryRunner = vi.fn(async () => ({ data, fromCache: false, fetchedAt: 2 }));
  const refreshed = await evaluate(flightProgram, { ...flightOptions, mode: "widget-refresh", queryRunner });
  expect(queryRunner).toHaveBeenCalledOnce();
  expect(toWidgetSpec(refreshed).items[0].value).toBe("$125");
  expect(spec.items[0].value).toBe("$139");
});

it("still draws legacy List pins without icon or tint as subtitle rows", () => {
  const tile = OpenUITile({
    spec: { kind: "List", items: [{ title: "Saved", value: "Legacy", id: "old" }], isLoading: false, replay: false },
  });
  const entry = descendants(tile).find((e) => name(e) === "Entry")!;
  expect(entry.props.subtitle).toBe("Legacy");
  expect(entry.props.accessories).toBeUndefined();
});

it("shows an airline logo, deciding fare and booking details for nonstop flights", async () => {
  const program = await evaluate(flightProgram, flightOptions);
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  expect(screen.props.isShowingDetail).toBe(true);
  const all = descendants(screen);
  expect(all.find((e) => name(e) === "Section")?.props.subtitle).toBe("Fri, Jan 15");
  const rows = all.filter((e) => name(e) === "Item");
  expect(rows.map((r) => r.props.title)).toEqual(["Alaska", "JetBlue", "American"]);
  const flight = flights.flights.flights[0];
  expect(rows[0].props.icon).toEqual({ source: flight.airline_logo, mask: "rounded" });
  expect(rows[0].props.accessories).toEqual([{ tag: { value: "$139", color: "green" } }]);
  expect(rows[2].props.accessories).toEqual([{ tag: { value: "$156", color: "blue" } }]);
  const first = descendants(rows[0]);
  expect(first.find((e) => e.props.title === "Departure")?.props).toMatchObject({
    text: flight.departure_time,
    icon: { source: "clock", tintColor: "blue" },
  });
  expect(first.find((e) => name(e) === "Pill")?.props).toMatchObject({ text: "Nonstop", color: "green" });
  expect(first.find((e) => name(e) === "Link")?.props).toMatchObject({ title: "Booking", target: flight.booking_url });
  expect(first.filter((e) => name(e) === "Separator")).toHaveLength(2);
  (first.find((e) => name(e) === "Action")!.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "open_url", url: flight.booking_url });
});

it("renders a company dossier from company and profile queries with native metadata and linked news", async () => {
  const source = `root = Detail(f.data.company.name,p.data.description,[
    Meta("Total raised",Format(f.data.company.total_raised,"compact"),Icon("Coins","Green")),
    Meta("Valuation",Format(f.data.company.latest_valuation_usd,"money","USD"),Icon("BarChart","Purple")),
    Meta("Employees",Format(p.data.metrics.employeesCount,"compact"),"TwoPeople"),
    Meta("Founded",p.data.foundedYear,"Calendar"),Meta("Ticker",p.data.ticker),
    Divider(),Tags("Industries",@Each(f.data.company.industries,"i",Tag(i.name,"Blue"))),
    Tags("Tech",[Tag(p.data.tech[3],"Purple"),Tag(p.data.tech[4],"Purple"),Tag(p.data.missing)]),
    Divider(),Tags("Round",[Tag(Format(f.data.company.latest_deal.type,"enum"),"Green")]),
    Meta("Amount",Format(f.data.company.latest_deal.financings[0].size_usd,"money","USD")),
    Meta("Date",Format(f.data.company.latest_deal.date,"date")),Divider(),
    Link("Site",p.data.domain,"https://"+p.data.domain),Link("Social",Format(f.data.company.linkedin,"host"),f.data.company.linkedin),
    Link("Missing","See more",p.data.missing)
  ],[Open("https://"+p.data.domain),Copy(p.data.description),FollowUp("Email me this brief"),Pin()],tile,p.data.logo,
  @Each(f.data.company.latest_deal.articles,"a",Link(Format(a.date,"date"),Format(a.link,"host"),a.link)))
f = Query("fundable/company",{queryParams:{domain:"vercel.com"}},{})
p = Query("hunterio/companies/find",{queryParams:{domain:"vercel.com"}},{})
tile = Tile("Stats",[Entry("Valuation",Format(f.data.company.latest_valuation_usd,"money","USD"))])`;
  const program = await evaluate(source, {
    ...options,
    tools: ["fundable/company", "hunterio/companies/find"],
    queryRunner: async ({ tool }) => ({
      data: tool === "fundable/company" ? funding : profile,
      fromCache: true,
      fetchedAt: 1,
    }),
  });
  expect(program.warnings).toEqual([]);
  expect(program.queries).toHaveLength(2);
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  expect(screen.props.markdown).toContain("# Vercel");
  expect(screen.props.markdown).not.toContain(profile.data.logo);
  expect(screen.props.markdown).toContain(profile.data.description);
  expect(screen.props.markdown).toContain("1. businesswire.com (Sep 30, 2025)");
  expect(descendants(screen.props.actions).find((e) => name(e) === "Open")?.props.url).toBe(
    funding.data.company.latest_deal.articles[0].link,
  );
  const meta = descendants(screen.props.metadata);
  const label = (title: string) => meta.find((e) => e.props.title === title)?.props;
  expect(label("Valuation")).toMatchObject({ text: "$9.3B", icon: { source: "chart", tintColor: "purple" } });
  const fields = meta.filter((e) => name(e) === "Label");
  expect(fields).toHaveLength(7);
  expect(fields[1].props).toMatchObject({
    title: "Total raised",
    text: "863M",
    icon: { source: "coins", tintColor: "green" },
  });
  expect(fields[0].props).toMatchObject({
    title: "Company",
    text: profile.data.name,
    icon: { source: profile.data.logo, mask: "rounded", tintColor: "primary" },
  });
  expect(label("Amount")?.text).toBe("$300M");
  expect(label("Date")?.text).toBe("Sep 30, 2025");
  expect(label("Employees")).toMatchObject({ text: "1k", icon: "people" });
  expect(label("Social")).toMatchObject({ text: "linkedin.com", target: funding.data.company.linkedin });
  expect(label("Ticker")).toBeUndefined();
  expect(label("Missing")).toBeUndefined();
  expect(meta.filter((e) => name(e) === "Separator")).toHaveLength(2);
  expect(meta.filter((e) => name(e) === "TagList")).toHaveLength(1);
  expect(meta.filter((e) => name(e) === "Pill").map((e) => [e.props.text, e.props.color])).toEqual([
    ...funding.data.company.industries.map((i) => [i.name, "blue"]),
    ["bash", "purple"],
  ]);
  expect(toWidgetSpec(program).items[0].value).toBe("$9.3B");
});

it("renders trending repositories with a readable count, language pill and two star counts", async () => {
  const program = await evaluate(
    `root = List("Trending",[Section("Repositories",@Each(q.rows,"r",Item(r.name,r.description,Icon("Code","Purple"),[Tag(r.language,"Blue"),Accessory(Format(r.stars,"compact"),Icon("Star","Yellow")),Accessory(Format(r.stars_today,"compact"),"Calendar")],null,[Open(r.url)])),@Count(q.rows))])
q = Query("crawl4ai/github/trending",{})`,
    {
      ...options,
      tools: ["crawl4ai/github/trending"],
      queryRunner: async () => ({ data: trending, fromCache: false, fetchedAt: 1 }),
    },
  );
  expect(program.warnings).toEqual([]);
  const all = descendants(OpenUIScreen({ program, onIntent: vi.fn() }));
  expect(all.find((e) => name(e) === "Section")?.props.subtitle).toBe("4");
  expect(all.find((e) => name(e) === "Item")?.props).toMatchObject({
    title: "google / GNM",
    icon: { source: "code", tintColor: "purple" },
    accessories: [
      { tag: { value: "Python", color: "blue" } },
      { text: "4.4k", icon: { source: "star", tintColor: "yellow" } },
      { text: "1.2k", icon: "calendar" },
    ],
  });
});

it("omits missing labels, empty groups, dangling dividers and unsafe links", async () => {
  const program = await evaluate(
    `root = Detail("One", "Summary", [
    Divider(),Meta("Null",null),Meta("No value"," "),Meta("Missing",Format(null,"money","USD")),
    Tags("Empty",[Tag("null"),Tag(""),Tag(null)]),Link("Missing","", "https://example.com"),
    Link("Bad","Read","file:///local"),Link("Bad","Read","https://user:pass@example.com"),
    Meta("Zero",0), Divider(),Divider(),Meta("Total raised",Format(863000000,"money","USD")),Divider()
  ])`,
    options,
  );
  const meta = OpenUIScreen({ program, onIntent: vi.fn() }).props.metadata;
  expect(tree(meta)).toBe("Metadata / Label Zero / Separator / Label Total raised");
  expect(
    descendants(meta)
      .filter((e) => name(e) === "Label")
      .map((e) => e.props.text),
  ).toEqual(["0", "$863M"]);
});

it("uses relative dates, circle masks and no empty rows or accessories", async () => {
  const program = await evaluate(
    'root = List("Reports",[Item(null),Item("undefined"),Item("Report",null,Icon("https://example.com/a.png",null,"Circle"),[Tag(null),Accessory(""),Accessory("2025-09-30T15:04:26.000Z","Calendar",true)])])',
    options,
  );
  const entries = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).filter((e) => name(e) === "Item");
  expect(entries).toHaveLength(1);
  expect(entries[0].props.icon).toEqual({ source: "https://example.com/a.png", mask: "circle" });
  expect(entries[0].props.accessories).toEqual([
    { date: new Date("2025-09-30T15:04:26.000Z"), icon: "calendar", tooltip: "Sep 30, 2025, 3:04 PM UTC" },
  ]);
});

it("sets gallery proportions and uses a tinted fallback when the source is absent", async () => {
  const program = await evaluate(
    'root = Grid("Work",[Section("Selected",[Picture("Alpha",null,"Studio",[],Icon("Star","Yellow")),Picture("Beta","file:///x","Studio")],"2")],[],null,4,"contain","3/2")',
    options,
  );
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  expect(screen.props).toMatchObject({ columns: 4, fit: "contain", aspectRatio: "3/2" });
  expect(
    descendants(screen)
      .filter((e) => name(e) === "Item")
      .map((e) => e.props.content),
  ).toEqual([
    { source: "star", tintColor: "yellow" },
    { source: "image", tintColor: "blue" },
  ]);
});

it("moves the cheapest highlight and minimum Stats reading when the ordering changes", async () => {
  const data = structuredClone(flights);
  data.flights.flights[2].price = "$98";
  data.flights.flights[3].price = "$85";
  const context = {
    ...flightOptions,
    mode: "widget-refresh" as const,
    queryRunner: async () => ({ data, fromCache: false, fetchedAt: 2 }),
  };
  const program = await evaluate(flightProgram, context);
  const rows = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).filter((e) => name(e) === "Item");
  expect(rows[0].props.accessories).toEqual([{ tag: { value: "$139", color: "blue" } }]);
  expect(rows[2].props.accessories).toEqual([{ tag: { value: "$98", color: "green" } }]);
  expect(toWidgetSpec(program).items.map((item) => item.color)).toEqual(["Blue", "Blue", "Green"]);
  const statsProgram =
    flightProgram.split("tile = ")[0] +
    'tile = Tile("Stats",[Entry("Lowest",Format(rows.price,"minimum",q.fare.currency))])';
  const spec = toWidgetSpec(await evaluate(statsProgram, context));
  const item = descendants(OpenUITile({ spec })).find((e) => name(e) === "Entry");
  expect(item?.props).toMatchObject({ title: "Lowest", value: "$98" });
});

it("shows one heading with a tinted logo before any amount notice", async () => {
  for (const shade of ["black", "white"]) {
    const program = await evaluate(
      `root = Detail("Example","## Example\\n\\nThis lookup costs $0.02",[],[],null,"https://example.org/${shade}.svg")`,
      options,
    );
    const screen = OpenUIScreen({ program, onIntent: vi.fn() });
    expect(screen.props.navigationTitle).not.toBe("Example");
    expect(screen.props.markdown).not.toContain(".svg");
    expect(descendants(screen.props.metadata).find((e) => name(e) === "Label")?.props.icon).toEqual({
      source: "https://example.org/" + shade + ".svg",
      mask: "rounded",
      tintColor: "primary",
    });
    expect(screen.props.markdown.match(/Example/g)).toHaveLength(1);
    expect(screen.props.markdown).toMatch(
      /^# Example\n\nThis lookup costs \$0\.02\n\n---\n\n_These amounts.*_(?:\n\n\u200b){3}$/,
    );
  }
  const program = await evaluate('root = Detail("Example","## Example\\n\\nSummary")', options);
  expect(OpenUIScreen({ program, onIntent: vi.fn() }).props.markdown).toBe("Summary");
});

it("puts Open before Copy even when the only URL is a booking link", async () => {
  for (const local of ['Copy("AS 27"),Pin(),Open("https://example.org")', 'Copy("AS 27"),Pin()']) {
    const program = await evaluate(
      `root = List("Offers",[Item("AS 27",null,null,[],Detail("Flight","Flight",[Link("Booking","Book","https://example.org")]),[${local}])])`,
      options,
    );
    const first = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item")!;
    const actions = descendants(first).filter((e) => name(e) === "Action");
    expect(actions.map((a) => a.props.title)).toEqual(["Open in Browser", "Copy", "Pin to Root Search"]);
    expect(actions[1].props.shortcut).toEqual({ modifiers: ["cmd"], key: "return" });
  }
});

it("formats departure and arrival in the source wall clock for a route subtitle", async () => {
  const program = await evaluate(
    `root = List("JFK → SFO", [Item("Flight",Format([q.start,q.end],"time"))])
${query}`,
    {
      ...options,
      queryRunner: async () => ({
        data: { start: "2027-01-15T06:30", end: "2027-01-15T10:08" },
        fromCache: true,
        fetchedAt: 1,
      }),
    },
  );
  expect(program.warnings).toEqual([]);
  expect(
    descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item")?.props.subtitle,
  ).toBe("6:30 AM → 10:08 AM");
});

it("moves shared facts above the list and removes the route and same-day timestamps from rows", async () => {
  const program = await evaluate(
    `root = List("JFK → SFO · Jan 15, 2027",[
    Item("Alaska · JFK → SFO","2027-01-15T06:30 → 2027-01-15T10:08",null,["JFK → SFO",Tag("Nonstop","Green"),Tag("$139","Green"),"6h 38m"]),
    Item("American · JFK → SFO","2027-01-15T10:15 → 2027-01-15T13:45",null,["JFK → SFO",Tag("Nonstop","Green"),Tag("$156","Blue"),"6h 30m"])
  ])`,
    options,
  );
  const all = descendants(OpenUIScreen({ program, onIntent: vi.fn() }));
  expect(all.find((e) => name(e) === "Section")?.props.title).toBe("Nonstop");
  const rows = all.filter((e) => name(e) === "Item");
  expect(rows.map((e) => [e.props.title, e.props.subtitle])).toEqual([
    ["Alaska", "6:30 AM → 10:08 AM"],
    ["American", "10:15 AM → 1:45 PM"],
  ]);
  expect(rows[0].props.accessories).toEqual([{ tag: { value: "$139", color: "green" } }, { text: "6h 38m" }]);
});

it("preserves both days for an overnight route", async () => {
  const program = await evaluate(
    'root = List("Jan 15, 2027",[Item("Overnight","2027-01-15T23:30 → 2027-01-16T02:08")])',
    options,
  );
  expect(
    descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item")?.props.subtitle,
  ).toBe("Jan 15, 2027, 11:30 PM → Jan 16, 2027, 2:08 AM");
});

it("numbers Detail link lists in one Links section and keeps the primary action on Enter", async () => {
  const body = [
    "Read the [overview](https://example.org/intro) first.",
    "",
    "- [Guide](https://example.org/guide?a=1&b=2) (Library)",
    "* [Release](http://example.org/release)",
    "",
    "## References",
    "",
    "1. [Appendix](https://example.org/appendix) · Journal",
  ].join("\n");
  const program = await evaluate(
    `root = Detail("Resources",${JSON.stringify(body)},[],[Open("https://example.org"),Copy("Resources")])`,
    options,
  );
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  expect(screen.props.markdown).toBe(
    "Read the [overview](https://example.org/intro) first.\n\n1. Guide (Library)\n2. Release\n\n## References\n\n3. Appendix (Journal)",
  );
  const actions = descendants(screen.props.actions);
  const primary = actions.find((e) => name(e) === "Action")!;
  expect(primary.props.title).toBe("Open in Browser");
  expect(primary.props.shortcut).toBeUndefined();
  (primary.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "open_url", url: "https://example.org" });
  const groups = actions.filter((e) => name(e) === "Group" && e.props.title === "Links");
  expect(groups).toHaveLength(1);
  const opens = descendants(groups[0]).filter((e) => name(e) === "Open");
  expect(opens.map(({ props: { title, url, shortcut } }) => [title, url, shortcut])).toEqual([
    ["Guide", "https://example.org/guide?a=1&b=2", { modifiers: ["cmd"], key: "1" }],
    ["Release", "http://example.org/release", { modifiers: ["cmd"], key: "2" }],
    ["Appendix", "https://example.org/appendix", { modifiers: ["cmd"], key: "3" }],
  ]);
  const loading = OpenUIScreen({ program, onIntent, isLoading: true });
  expect(descendants(loading.props.actions).some((e) => name(e) === "Open")).toBe(false);
});

it("keeps unsafe URLs, code samples and hidden billing claims out of link shortcuts", async () => {
  const body = [
    "- [Local](file:///private)",
    "- [Command](raycast://extensions/example)",
    "- [Script](javascript:alert(1))",
    "- [Reported cost $0.99](https://example.org/billing)",
    "~~~",
    "- [Sample](https://example.org/sample)",
    "~~~",
    "- [Safe](https://example.org/safe)",
  ].join("\n");
  const program = await evaluate(`root = Detail("Links",${JSON.stringify(body)})`, options);
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  expect(screen.props.markdown).toContain("1. Safe");
  expect(screen.props.markdown).not.toMatch(/file:|javascript:|raycast:|Reported cost/);
  const opens = descendants(screen.props.actions).filter((e) => name(e) === "Open");
  expect(opens).toHaveLength(1);
  expect(opens[0].props).toMatchObject({ url: "https://example.org/safe", shortcut: { modifiers: ["cmd"], key: "1" } });
});

it("leaves links in List detail panes as Markdown", async () => {
  const body = "- [Guide](https://example.org/guide)";
  const program = await evaluate(`root = List("Guides",[Item("Docs",null,null,[],Detail("Docs","${body}"))])`, options);
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  const elements = descendants(screen);
  expect(elements.find((e) => e.props.markdown === body)).toBeDefined();
  expect(elements.some((e) => e.props.title === "Links")).toBe(false);
});

it("keeps the dossier sidebar compact and places short linked news above the bottom margin", async () => {
  const labels = Array.from({ length: 10 }, (_, i) => 'Meta("Metric ' + i + '",' + i + ")");
  const links = Array.from({ length: 6 }, (_, i) => 'Link("Site ' + i + '","Read","https://example.com/' + i + '")');
  const articles = Array.from(
    { length: 10 },
    (_, i) =>
      'Link("Journal","Headline ' +
      i +
      ' about a very long article with more detail than fits on screen","https://example.com/story/' +
      i +
      '","2026-12-18")',
  );
  const program = await evaluate(
    `root = Detail("Company","Business news.",[${labels},Divider(),Tags("Sector",[Tag("Software","Blue")]),Tags("Tools",[Tag("Code","Purple")]),Divider(),${links}],[],null,null,[${articles}])`,
    options,
  );
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  const rows = descendants(screen.props.metadata);
  expect(rows.filter((e) => name(e) === "Label")).toHaveLength(6);
  expect(rows.filter((e) => name(e) === "TagList")).toHaveLength(1);
  expect(rows.filter((e) => name(e) === "Link")).toHaveLength(3);
  expect(screen.props.markdown.match(/Headline/g)).toHaveLength(10);
  expect(screen.props.markdown).toContain("… (Journal, 2d)");
  expect(screen.props.markdown).toContain("10. Headline 9");
  expect(screen.props.markdown).not.toContain("https://");
  const opens = descendants(screen.props.actions).filter((e) => name(e) === "Open");
  expect(opens).toHaveLength(10);
  opens.forEach(({ props }, index) => {
    expect(props.url).toBe("https://example.com/story/" + index);
    expect(props.shortcut).toEqual(index < 9 ? { modifiers: ["cmd"], key: String(index + 1) } : undefined);
  });
  expect(screen.props.markdown).toMatch(/\n\n\u200b$/);
});

it("does not expose broken interpolation in a streaming preview or a legacy widget", async () => {
  const program = await evaluate(
    'root = Detail("Brief","First line\\n[object Object] Series F\\nundefined value\\nnull\\nNaN")',
    { ...options, streaming: true },
  );
  expect(OpenUIScreen({ program, onIntent: vi.fn() }).props.markdown).toBe("First line\nundefined value");
  const tile = OpenUITile({
    spec: {
      kind: "List",
      items: [
        { id: "a", title: "undefined · retained" },
        { id: "b", title: "Details", value: "[object Object] Stage" },
      ],
      isLoading: false,
      replay: false,
    },
  });
  const visible = descendants(tile).filter((e) => name(e) === "Entry");
  expect(visible).toHaveLength(2);
  expect(visible[0].props.title).toBe("undefined, retained");
  expect(visible[1].props.subtitle).toBeUndefined();
});

it("shows supplied currency for compact dossier fields without labeling news prices as charges", async () => {
  const program = await evaluate(
    `root = Detail("Profile","Summary",[Meta("Total raised",Format(p.data.metrics.raised,"money","USD")),Meta("Valuation",Format(p.data.metrics.valuation,"money","USD"))],[],null,null,[Link("Vercel","Token Pass now starts at $5 for up to two seats","https://example.org/story"),Link("Vercel","Audited ZDR is now live on AI Gateway","https://example.org/plan")])
p = Query("${tool}", {})`,
    {
      ...options,
      queryRunner: async () => ({
        data: { data: { metrics: { raised: "863M", valuation: "9.3 B" } } },
        fromCache: true,
        fetchedAt: 1,
      }),
    },
  );
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  expect(
    descendants(screen.props.metadata)
      .filter((e) => name(e) === "Label")
      .map((e) => e.props.text),
  ).toEqual(["$863M", "$9.3B"]);
  expect(screen.props.markdown).toBe(
    "Summary\n\n## News\n\n1. Token Pass now starts at $5 for up to… (Vercel)\n2. Audited ZDR is now live on AI Gateway (Vercel)" +
      "\n\n\u200b".repeat(3),
  );
  expect(screen.props.markdown).not.toContain("Monid charged");
});

it("keeps reported USD for compact values through OpenUI and Raycast metadata", async () => {
  const program = await evaluate(
    `root = Detail("Funding","Profile",[Meta("Total raised",Format(q.total,"money","USD")),Meta("Latest round",Format(q.latest,"money","USD")),Meta("Valuation",Format(q.valuation,"money","USD"))])
${query}`,
    {
      ...options,
      queryRunner: async () => ({
        data: { total: 879100000, latest: 300000000, valuation: 9300000000 },
        fromCache: true,
        fetchedAt: 1,
      }),
    },
  );
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  expect(
    descendants(screen.props.metadata)
      .filter((e) => name(e) === "Label")
      .map((e) => e.props.text),
  ).toEqual(["$879.1M", "$300M", "$9.3B"]);
});

it("keeps the flight times, fare and booking link inside a capped list pane", async () => {
  const program = await evaluate(
    `root = List("JFK → SFO · Jan 15, 2027",[Item("Alaska 27 · Fri, Jan 15, 2027 11:30",null,null,[Tag(Format(138.4,"money","USD"),"Green")],
  Detail("Flight","Nonstop",[Meta("Schedule","Fri, Jan 15, 2027 11:30 → Fri, Jan 15, 2027 15:09"),Meta("Duration",Format(399,"duration")),Meta("A",1),Meta("B",2),Meta("C",3),Meta("D",4),Meta("E",5),
  Tags("Cabin",[Tag("Economy","Blue")]),Link("Booking","Open","https://example.org")]))])`,
    options,
  );
  const screen = OpenUIScreen({ program, onIntent: vi.fn() });
  const first = descendants(screen).find((e) => name(e) === "Item")!;
  expect(first.props).toMatchObject({ title: "Alaska 27", subtitle: "11:30 AM" });
  expect(first.props.accessories).toEqual([{ tag: { value: "$138.40", color: "green" } }]);
  const pane = descendants(first.props.detail as ReactNode);
  expect(pane.filter((e) => name(e) === "Label").map((e) => e.props.text)).toEqual([
    "11:30 AM → 3:09 PM",
    "6h 39m",
    "1",
    "2",
    "3",
    "4",
  ]);
  expect(pane.at(-2)?.props.title).toBe("Booking");
  expect(name(pane.at(-1)!)).toBe("Separator");
});

it.each(["Why undefined behavior matters", "Kotlin null safety and NaN handling for teams"])(
  "preserves real prose in %s",
  async (headline) => {
    const context = {
      ...options,
      mode: "preview" as const,
      queryRunner: async () => ({ data: { headline }, fetchedAt: 1, fromCache: true }),
    };
    const program = await evaluate(
      `root = List("News",[Item(q.headline)])
${query}`,
      context,
    );
    const row = descendants(OpenUIScreen({ program, onIntent: vi.fn() })).find((e) => name(e) === "Item");
    expect(row?.props.title).toBe(headline);
    const article = await evaluate(
      `root = Detail("News",q.headline,[Link(q.headline,q.headline,"https://example.org")])
${query}`,
      context,
    );
    const screen = OpenUIScreen({ program: article, onIntent: vi.fn() });
    expect(screen.props.markdown).toBe(headline);
    expect(descendants(screen.props.metadata).find((e) => name(e) === "Link")?.props).toMatchObject({
      title: headline,
      text: headline,
    });
  },
);

it("opens a pin with a fresh empty collection in the native empty view", async () => {
  const program = await evaluate(
    `root = List("News",@Each(q.rows,"r",Item(r.title)))
${query}`,
    { ...options, queryRunner: async () => ({ data: { rows: [] }, fetchedAt: 1, fromCache: true }) },
  );
  const screen = descendants(OpenUIScreen({ program, onIntent: vi.fn() }));
  expect(screen.find((e) => name(e) === "EmptyView")?.props.title).toBe("No results");
  expect(screen.find((e) => name(e) === "Item")).toBeUndefined();
});

it("trims missing joins in row text and accessories without changing the Copy payload", async () => {
  const program = await evaluate(
    `root = List("News",@Each(q.rows,"r",Item(r.t+" · "+r.src,r.src+" | "+r.author,null,[Accessory(r.t+" · "+r.src+" · "+r.author),Tag("Stage: "+r.stage),Accessory(r.delta)],null,[Copy(r.t+" · "+r.src)])))
${query}`,
    {
      ...options,
      mode: "preview",
      queryRunner: async () => ({
        data: { rows: [{ t: "A", author: "B", delta: "-12.4" }] },
        fromCache: true,
        fetchedAt: 1,
      }),
    },
  );
  const onIntent = vi.fn();
  const row = descendants(OpenUIScreen({ program, onIntent })).find((e) => name(e) === "Item")!;
  expect(row.props).toMatchObject({
    title: "A",
    subtitle: "B",
    accessories: [{ text: "A, B" }, { tag: { value: "Stage" } }, { text: "-12.4" }],
  });
  (descendants(row).find((e) => name(e) === "Action")!.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: "A · " });
});

it("splits legacy titles into native slots and leaves existing subtitles and Copy data intact", async () => {
  const program = await evaluate(
    `root = List("JFK → SFO · Jan 15",[Section("Offers",[
    Item("Alaska · AS 27",null,null,[Tag("$139","Green"),"Nonstop"],Detail("Details","Departure · Arrival")),
    Item("JetBlue | B6 615",null,null,["Nonstop"]),
    Item("A · B","Existing",null,["Nonstop"])
  ],"3")])`,
    options,
  );
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  const all = descendants(screen);
  expect(screen.props.navigationTitle).toBe("JFK → SFO, Jan 15");
  expect(all.find((e) => name(e) === "Section")?.props.subtitle).toBe("3, Nonstop");
  const rows = all.filter((e) => name(e) === "Item");
  expect(rows.map((row) => [row.props.title, row.props.subtitle])).toEqual([
    ["Alaska", "AS 27"],
    ["JetBlue", "B6 615"],
    ["A, B", "Existing"],
  ]);
  expect(rows[0].props.accessories).toEqual([{ tag: { value: "$139", color: "green" } }]);
  expect((rows[0].props.detail as ReactElement<{ markdown: string }>).props.markdown).toBe("Departure, Arrival");
  (descendants(rows[0]).find((e) => name(e) === "Action")!.props.onAction as () => void)();
  expect(onIntent).toHaveBeenCalledWith({ type: "copy", text: "Alaska · AS 27" });
});
