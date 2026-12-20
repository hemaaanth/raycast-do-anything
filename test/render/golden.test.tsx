import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { evaluate } from "../../src/openui";
import { OpenUIScreen, OpenUITile, toWidgetSpec } from "../../src/render";
import run from "../core/fixtures/r0-photon-platforms-list.json";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  const Metadata = component("Metadata", { Label: "Label" });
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
    Grid: component("Grid", row),
    Detail,
    Widget,
    Icon: { Globe: "globe" },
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
      samples: [8, 13, 21],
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
    `"Item Email / Detail / Metadata / Label Type / Actions / Group / Action Copy / Action Pin to Root Search / Push Show Source and Cost / Detail"`,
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
    `"Detail / Metadata / Label Type / Actions / Group / Action Copy / Push Show Source and Cost / Detail"`,
  );
  expect(descendants(screen).at(-1)?.props.markdown).toContain("not reported");
  expect(tree(OpenUITile({ spec: toWidgetSpec(program) }))).toContain("Replay · Email");
});
it("renders pictures and dispatches an open intent", async () => {
  const program = await evaluate(grid, fixture);
  const onIntent = vi.fn();
  const screen = OpenUIScreen({ program, onIntent });
  expect(tree(screen)).toMatchInlineSnapshot(
    `"Grid / EmptyView No results / Actions / Group / Action Pin to Root Search / Push Show Source and Cost / Detail / Item Sunrise / Actions / Group / Action Open in Browser / Action Pin to Root Search / Push Show Source and Cost / Detail"`,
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
  ["Charts", "q.samples", { points: [8, 13, 21] }],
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
  const markdown = descendants(screen).at(-1)?.props.markdown;
  expect(markdown).toContain("Replay");
  expect(markdown).toContain("$0.00");
  expect(markdown).toContain(run.runId);
});
