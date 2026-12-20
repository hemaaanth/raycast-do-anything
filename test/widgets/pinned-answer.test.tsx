import { expect, it, vi } from "vitest";
import type { PinRecord } from "../../src/pins/store";
import { refreshPin, type PinRefresh } from "../../src/pins/refresh";
import { OpenUITile } from "../../src/render/tile";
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
  Icon: { ArrowRight: "right" },
  Widget: { List: "Widget.List", EmptyState: "Widget.EmptyState" },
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
      expect(pending.type).toBe(OpenUITile);
      expect(OpenUITile(pending.props).props.isLoading).toBe(true);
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
