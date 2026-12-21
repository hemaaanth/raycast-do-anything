import { Children, isValidElement } from "react";
import { expect, it, vi } from "vitest";
import type { PinRecord } from "../../src/pins/store";
import { refreshPin, type PinRefresh } from "../../src/pins/refresh";
import { PinnedTile } from "../../src/widgets/pinned-tile";
import { PinnedAnswer } from "../../src/widgets/pinned-answer";

const hooks = vi.hoisted(() => ({
  state: [] as unknown[],
  index: 0,
  effect: undefined as (() => void | (() => void)) | undefined,
}));

vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.state)) hooks.state[index] = initial;
    return [hooks.state[index], (value: unknown) => (hooks.state[index] = value)];
  },
  useEffect: (effect: () => void | (() => void)) => {
    hooks.effect = effect;
  },
}));

vi.mock("@raycast/api", () => ({
  Action: "Action",
  ActionPanel: "ActionPanel",
  Icon: { ArrowRight: "right", ExclamationMark: "warning" },
  Widget: {
    List: Object.assign(() => null, { Item: "Widget.List.Item" }),
    Stats: Object.assign(() => null, { Item: "Widget.Stats.Item" }),
    Charts: Object.assign(() => null, { Item: "Widget.Charts.Item" }),
    Gauges: Object.assign(() => null, { Item: "Widget.Gauges.Item" }),
    Status: "Widget.Status",
    Timer: "Widget.Timer",
    Media: "Widget.Media",
    EmptyState: "Widget.EmptyState",
  },
}));

vi.mock("../../src/pins/refresh", () => ({ refreshPin: vi.fn() }));

function render() {
  hooks.index = 0;
  return PinnedAnswer({ slot: 1 });
}

const pin: PinRecord = {
  id: "weather",
  title: "Weather",
  programText: "",
  tools: [],
  createdAt: 1,
  intervalSeconds: 900,
  paid: { perRefreshMaxMicros: 950, dailyCapMicros: 950, approvedAt: 1 },
};
const emptyWithError: PinRecord = {
  ...pin,
  last: {
    spec: { items: [], kind: "List", replay: false, isLoading: false },
    fetchedAt: 1,
    receipts: [],
    error: "The previous refresh failed.",
  },
};

it.each([
  { name: "a cached empty tile with a previous error", cached: emptyWithError },
  { name: "a pin without a snapshot", cached: pin },
  { name: "an empty slot", cached: undefined },
])("keeps $name loading until the refresh resolves", async ({ cached }) => {
  hooks.state = [];
  let finish!: (result: PinRefresh) => void;
  const refresh = new Promise<PinRefresh>((resolve) => {
    finish = resolve;
  });
  const failure = "Refresh timed out.";
  vi.mocked(refreshPin).mockImplementationOnce((_slot, options) => {
    options.onCached?.(cached);
    return refresh;
  });

  expect(render().props.isLoading).toBe(true);
  const cleanup = hooks.effect?.();
  try {
    const pending = render();
    expect(pending.props.isLoading).toBe(true);
    expect(pending.props.error).toBeUndefined();
    if (cached?.last) {
      expect(pending.type).toBe(PinnedTile);
      expect(PinnedTile(pending.props).props.isLoading).toBe(true);
    }

    finish({ pin: cached, error: failure });
    await refresh;
    const complete = render();
    expect(complete.props.isLoading).toBe(false);
    if (cached?.last) expect(complete.props.error).toBe(failure);
  } finally {
    cleanup?.();
  }
});

const entries = [
  { id: "hi", title: "High", value: "6.7", points: [1, 2], fraction: 0.7 },
  { id: "lo", title: "Low", value: "-1.6", points: [0, 1], fraction: 0.2 },
];

it.each(["Stats", "Gauges"] as const)(
  "keeps %s labels and values with the refresh age in the native tooltip",
  (kind) => {
    const tile = PinnedTile({
      spec: { kind, items: entries, replay: false, isLoading: false },
      age: "5m ago",
      spend: { reportedMicros: 950, hasUnreported: true },
      reason: "Daily limit reached.",
    });
    const items = Children.toArray(tile.props.children).filter(isValidElement<Record<string, unknown>>);
    expect(items[0].props.title).toBe("High");
    expect(items[1].props.title).toBe("Low");
    expect(items[1].props.tooltip).toBe("5m ago\nDaily limit reached.\nSpent today $0.00095\nCharge pending");
    expect(items[1].props.isStale).toBe(true);
    if (kind === "Stats") expect(items.map((item) => item.props.value).slice(0, 2)).toEqual(["6.7", "-1.6"]);
  },
);

it.each(["Stats", "Gauges"] as const)("marks all 12 %s readings stale when refresh is blocked", (kind) => {
  const readings = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    title: `T${index}`,
    value: String(index),
    fraction: index / 12,
  }));
  const tile = PinnedTile({
    spec: { kind, items: readings, replay: false, isLoading: false },
    age: "3h ago",
    reason: "Daily limit reached.",
  });

  const items = Children.toArray(tile.props.children).filter(isValidElement<Record<string, unknown>>);
  expect(items.slice(0, 12).map(({ props: { title, isStale, tooltip } }) => ({ title, isStale, tooltip }))).toEqual(
    readings.map(({ title }) => ({
      title,
      isStale: true,
      tooltip: "3h ago\nDaily limit reached.",
    })),
  );
  expect(items[12].props.isStale).toBeUndefined();
});

it("uses a single accessory to keep all List titles intact", () => {
  const tile = PinnedTile({
    spec: { kind: "List", items: entries, replay: false, isLoading: false },
    age: "5m ago",
    reason: "Price changed. Open to approve again.",
    spend: { reportedMicros: null, hasUnreported: true },
  });
  const items = Children.toArray(tile.props.children).filter(isValidElement<Record<string, unknown>>);
  expect(items.map((item) => item.props.title).slice(0, 2)).toEqual(["High", "Low"]);
  expect(items[0].props.accessories).toEqual([
    { text: "5m ago", tooltip: "Price changed. Open to approve again.\nCharge pending", icon: "warning" },
  ]);
  expect(items[1].props.accessories).toBeUndefined();
});

it("adds age after the range on the first chart and keeps the long note in its tooltip", () => {
  const tile = PinnedTile({
    spec: {
      kind: "Charts",
      items: [
        { id: "hi", title: "High", points: [6.7, 9.5, 6.3, null, 8, 8.3, 7, 6.9, 7.2] },
        { id: "lo", title: "Low", points: [-1.6, 0.4, -0.4, 0, 1, -1, 0, -0.3] },
      ],
      replay: false,
      isLoading: false,
    },
    age: "5m ago",
    reason: "Price changed. Open to approve again.",
    spend: { reportedMicros: null, hasUnreported: true },
  });
  const items = Children.toArray(tile.props.children).filter(isValidElement<Record<string, unknown>>);
  expect(items[0].props.title).toBe("High");
  expect(items[0].props.accessories).toEqual([
    { text: "6.3 – 9.5" },
    { text: "5m ago", tooltip: "Price changed. Open to approve again.\nCharge pending", icon: "warning" },
  ]);
  expect(items[1].props.accessories).toEqual([{ text: "-1.6 – 1" }]);
});

it("shows numbers and age for a short chart cached before the next refresh", () => {
  const tile = PinnedTile({
    spec: {
      kind: "Charts",
      items: [{ id: "hi", title: "High", points: [6.7, 9.5, 6.3] }],
      replay: false,
      isLoading: false,
    },
    age: "5m ago",
  });
  const [first] = Children.toArray(tile.props.children).filter(isValidElement<Record<string, unknown>>);
  expect(first.type).toBe("Widget.Stats.Item");
  expect(first.props).toMatchObject({ title: "High", value: "6.7, 9.5, 6.3", tooltip: "5m ago" });
});

it("puts today's reported total and freshness in the native Status subtitle", () => {
  const spec = { kind: "Status", items: entries.slice(0, 1), replay: false, isLoading: false } as const;
  const props = { spec: { ...spec, items: [...spec.items] }, age: "5m ago" };
  expect(PinnedTile({ ...props, spend: { reportedMicros: 3800, hasUnreported: false } }).props).toMatchObject({
    title: "High",
    subtitle: "6.7 (5m ago). Spent today $0.0038",
  });
  expect(PinnedTile({ ...props, spend: { reportedMicros: null, hasUnreported: false } }).props.subtitle).toBe(
    "6.7 (5m ago)",
  );
});

it("renders older cached Stats with clean labels and a separate age without rewriting the pin", () => {
  const item = { id: "offer", title: "Cheapest", value: "6.7 · 9.5 · 6.4" };
  const tile = PinnedTile({
    spec: { kind: "Stats", items: [item], replay: false, isLoading: false },
    age: "1m ago",
  });
  const [first] = Children.toArray(tile.props.children).filter(isValidElement<Record<string, unknown>>);
  expect(first.props).toMatchObject({ title: "Cheapest", value: "6.7, 9.5, 6.4", tooltip: "1m ago" });
  expect(item.value).toBe("6.7 · 9.5 · 6.4");
});
