// The minimal Confirm screen and the instant run feedback: names, icons, price tags, and the session path after ↵.
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Receipt, ToolDescriptor } from "../../src/core/contracts";
import type { AgentEvent } from "../../src/agent/types";
import { ConfirmController, type Approval } from "../../src/ui/confirm";
import { ConfirmView, confirmMarkdown, type RunnablePrice } from "../../src/ui/ConfirmView";
import { initialSession, sessionReducer, sessionView, type SessionState } from "../../src/ui/session";
import {
  inputFacts,
  priceTag,
  receiptFailed,
  runTitle,
  runningTitle,
  toolLook,
  toolName,
  workingRows,
} from "../../src/ui/tools";
import { priceBlock } from "../../src/ui/wording";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  const Metadata = component("Metadata", { Label: "Label", Separator: "Separator" });
  const names = [
    "Cloud",
    "Envelope",
    "Person",
    "CheckCircle",
    "XMarkCircle",
    "Eye",
    "Code",
    "Bolt",
    "Globe",
    "Map",
    "Pin",
    "Phone",
    "Message",
    "Building",
    "Coins",
    "Megaphone",
    "MagnifyingGlass",
    "Airplane",
  ];
  return {
    List: component("List", { Item: component("Item"), Section: component("Section"), EmptyView: "EmptyView" }),
    Detail: component("Detail", { Metadata }),
    Icon: Object.fromEntries(names.map((n) => [n, n])),
    Color: {
      Green: "green",
      Orange: "orange",
      Blue: "blue",
      Yellow: "yellow",
      Purple: "purple",
      Red: "red",
      Magenta: "magenta",
      SecondaryText: "secondaryText",
    },
    Keyboard: { Shortcut: { Common: { Copy: { modifiers: ["cmd", "shift"], key: "c" } } } },
    ActionPanel: component("Actions", { Section: component("Group") }),
    Action: component("Action", { Push: component("Push"), CopyToClipboard: component("Copy") }),
    useNavigation: () => ({ pop: () => undefined, push: () => undefined }),
  };
});

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const fixture = (name: string) => JSON.parse(read(`test/core/fixtures/${name}.json`)) as ToolDescriptor;
const weather = fixture("i-weather");
const email = fixture("i-agentmail-send");

const exact = (micros: number, tool = weather) =>
  priceBlock({ kind: "exact", amountMicros: micros }, 1, tool.price?.type) as RunnablePrice;
const estimate = (unit: number, count: number, tool = email) =>
  priceBlock({ kind: "estimate", unitPriceMicros: unit }, count, tool.price?.type, "email", true) as RunnablePrice;

describe("tool name, icon and input summary", () => {
  it("names fixture tools from provider and endpoint when the title is a sentence", () => {
    expect(toolName({ ...weather, title: "Get a daily weather forecast for a place or coordinates." })).toBe(
      "Open-Meteo Forecast",
    );
    expect(toolName(fixture("i-maps"))).toBe("DataForSEO Google Maps");
    expect(toolName(fixture("i-exa-search"))).toBe("Exa Search");
    expect(toolName(email)).toBe("AgentMail Send Messages");
    expect(toolName(fixture("i-photon-send"))).toBe("Photon Send Messages");
    expect(toolName(fixture("i-agentmail-list-inboxes"))).toBe("AgentMail List Inboxes");
  });

  it("keeps a Monid display name that already reads as a name", () => {
    const discovered = JSON.parse(read("test/core/fixtures/d2-email.json")).items[0];
    expect(toolName({ ...email, title: discovered.displayName })).toBe("Send Email Message");
  });

  it("picks a semantic icon from categories, provider and endpoint", () => {
    expect(toolLook(weather).icon).toBe("Cloud");
    expect(toolLook(email).icon).toBe("Envelope");
    expect(toolLook(fixture("i-agentline-send")).icon).toBe("Phone");
    expect(toolLook(fixture("i-photon-send")).icon).toBe("Message");
    expect(toolLook(fixture("i-maps")).icon).toBe("Pin");
    expect(toolLook(fixture("i-exa-search")).icon).toBe("MagnifyingGlass");
    expect(toolLook({ provider: "acme", endpoint: "/thing" })).toEqual({ icon: "Bolt", tint: "SecondaryText" });
  });

  it("summarizes the input in a few words and leaves out recipients and message text", () => {
    expect(inputFacts({ queryParams: { place: "New York", days: 3 } })).toEqual(["New York", "3 days"]);
    expect(inputFacts({ body: { to: "owner@example.com", subject: "Weekly", text: "Hello" } })).toEqual([]);
    const facts = inputFacts({ body: { query: "x".repeat(200), num_results: 5, live: true } });
    expect(facts[0]).toMatch(/^x+…$/);
    expect(facts.slice(1)).toEqual(["5 num results", "Live"]);
    expect(inputFacts({})).toEqual([]);
  });
});

describe("price tag and action titles", () => {
  it("exact, free, estimate and send", () => {
    expect(priceTag(exact(950))).toBe("$0.00095");
    expect(runTitle(exact(950), weather, false)).toBe("Run ($0.00095)");
    expect(priceTag(exact(0))).toBe("Free");
    expect(runTitle(exact(0), weather, false)).toBe("Run (Free)");
    expect(priceTag(estimate(1000, 1))).toBe("up to $0.001");
    expect(runTitle(estimate(1000, 1), weather, false)).toBe("Run (about $0.001)");
    expect(runTitle(estimate(1000, 1), email, true)).toBe("Send Email (about $0.001)");
    expect(runTitle(exact(1000, email), email, true)).toBe("Send Email ($0.001)");
    expect(runTitle(exact(1000), fixture("i-agentline-send"), true)).toBe("Send Text ($0.001)");
  });

  it("the estimate total is the same number the spend guard holds", () => {
    const price = estimate(1000, 25);
    expect(price.maxCostMicros).toBe(25_000);
    expect(priceTag(price)).toBe("up to $0.025");
    expect(runTitle(price, weather, false)).toBe("Run (about $0.025)");
  });

  it("the toast title the moment ↵ is pressed", () => {
    expect(runningTitle(weather, false)).toBe("Running Forecast…");
    expect(runningTitle(weather, false, "3-day forecast")).toBe("Running 3-day forecast…");
    expect(runningTitle(email, true)).toBe("Sending email…");
    expect(runningTitle(fixture("i-agentline-send"), true)).toBe("Sending text…");
  });
});

/** Every React element in a tree, including elements passed in props such as `actions`. */
function elements(node: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) for (const child of node) elements(child, out);
  else if (isValidElement(node)) {
    out.push(node);
    for (const value of Object.values(node.props as Record<string, unknown>)) elements(value, out);
  }
  return out;
}
const named = (node: unknown, name: string) =>
  elements(node).filter((e) => (e.type as { displayName?: string }).displayName === name);
const props = (e: ReactElement) => e.props as Record<string, unknown>;

describe("Confirm screen", () => {
  const budget = { wallet: "$4.20", spentToday: "$0.01", dailyCap: "$1.00", committedMicros: 0 };
  const base = { budget, onConfirm: () => undefined, onCancel: () => undefined };

  it("is one List with one tool row: icon, name, input summary and one price tag", () => {
    const tree = ConfirmView({
      ...base,
      tool: weather,
      input: { queryParams: { place: "New York", days: 3 } },
      price: exact(950),
      isSend: false,
    });
    expect((tree.type as { displayName?: string }).displayName).toBe("List");
    // No sidebar and no table on the main screen: a Detail appears only as a pushed target.
    expect(named(tree, "Metadata")).toHaveLength(0);
    const items = named(tree, "Item");
    expect(items).toHaveLength(1);
    const row = props(items[0]);
    expect(row.title).toBe("Forecast");
    expect(row.subtitle).toBe("Crawl4AI");
    expect(row.icon).toEqual({ source: "Cloud", tintColor: "blue" });
    const [facts, tag] = row.accessories as { text?: string; tag: { value: string }; tooltip: string }[];
    expect(facts).toEqual({ text: "New York", tooltip: "New York, 3 days" });
    expect(tag.tag.value).toBe("$0.00095");
    expect(tag.tooltip).toContain("A failed call is free.");
    expect(props(named(tree, "Section")[0]).subtitle).toBe("Today $0.01 of $1.00");
  });

  it("orders actions: Run, Cancel, Inspect Details (⌘I), Show Raw Input (⌘J), Copy Input as JSON", () => {
    const tree = ConfirmView({ ...base, tool: weather, input: {}, price: estimate(1000, 1, weather), isSend: false });
    const panel = named(props(named(tree, "Item")[0]).actions, "Actions")[0];
    const titles = elements(panel)
      .map(props)
      .map((p) => p.title)
      .filter(Boolean);
    expect(titles).toEqual(["Run (about $0.001)", "Cancel", "Inspect Details", "Show Raw Input", "Copy Input as JSON"]);
    const inspect = elements(panel).find((e) => props(e).title === "Inspect Details")!;
    expect(props(inspect).shortcut).toEqual({ modifiers: ["cmd"], key: "i" });
  });

  it("a send always shows the recipient row; the full body is one keypress away", () => {
    const body = "Hi,\n\nLine two of the message.\n- last line";
    const input = { body: { to: "owner@example.com", subject: "Weekly", text: body } };
    const tree = ConfirmView({
      ...base,
      tool: email,
      input,
      price: estimate(1000, 1),
      isSend: true,
      recipient: "owner@example.com",
    });
    const items = named(tree, "Item").map(props);
    expect(items).toHaveLength(2);
    expect(items[1].title).toBe("To owner@example.com (you)");
    expect(items[1].subtitle).toBe("Weekly");
    expect(items[1].accessories).toEqual([
      { text: "Full Message ⌘I", tooltip: "Inspect Details shows the full message" },
    ]);
    expect(items[0].icon).toEqual({ source: "Envelope", tintColor: "blue" });
    expect(props(named(tree, "Section")[0]).title).toBe("Send an Email");
    // Inspect Details renders confirmMarkdown: the whole message with its line breaks, and the estimate warning.
    const md = confirmMarkdown({
      tool: email,
      input,
      isSend: true,
      recipient: "owner@example.com",
      price: estimate(1000, 1),
    });
    expect(md).toContain("> Hi,\n>\n> Line two of the message.\n> \\- last line");
    expect(md).toContain("The estimate is not a hard limit.");
  });
});

const confirmEvent = {
  type: "confirm_needed",
  id: "c1",
  runs: [
    {
      tool: weather,
      input: { queryParams: { place: "New York", days: 3 } },
      classification: { kind: "exact", amountMicros: 950 },
      maxCostMicros: 950,
      isSend: false,
      idempotencyKey: "k",
    },
  ],
  totalMaxCostMicros: 950,
} as unknown as AgentEvent;

const receipt = (status: Receipt["status"] = "COMPLETED") =>
  ({
    runId: "run_1",
    tool: "crawl4ai/open-meteo/forecast",
    status,
    reportedCostMicros: 950,
    source: "live",
    startedAt: 1,
  }) as unknown as Receipt;

const feed = (state: SessionState, ...events: AgentEvent[]) =>
  events.reduce((s, event) => sessionReducer(s, { type: "event", event }), state);
const step = (id: string, kind: string, label: string, status: string, detail?: string) =>
  ({ type: "step", id, kind, label, status, detail }) as AgentEvent;

describe("session after ↵", () => {
  const confirmed = () => {
    const state = feed(
      initialSession,
      step("s1", "discover", "Finding tools", "done"),
      step("c1", "run", "Checking tool input", "active"),
      confirmEvent,
    );
    expect(sessionView(state)).toMatchObject({ screen: "confirm" });
    return sessionReducer(state, { type: "decide", id: "c1", approved: true });
  };

  it("approve goes straight to Working with 'Running <Tool>' in the same state, never a frozen Confirm", () => {
    const state = confirmed();
    expect(sessionView(state)).toEqual({ screen: "working" });
    const rows = workingRows(state);
    expect(rows.map((r) => r.title)).toEqual(["Finding tools", "Forecast"]);
    expect(rows[1]).toMatchObject({ icon: "Cloud", subtitle: "Crawl4AI", active: true });
    expect(rows[0]).toMatchObject({ icon: "CheckCircle", tint: "Green", active: false });
  });

  it("the run row turns green on the receipt; then the agent plans the screen", () => {
    let state = feed(confirmed(), step("c1", "run", "Running crawl4ai/open-meteo/forecast", "active"));
    expect(workingRows(state)[1]).toMatchObject({ title: "Forecast", active: true });
    state = feed(state, { type: "receipt", receipt: receipt() } as AgentEvent);
    expect(sessionView(state)).toEqual({ screen: "working" });
    const rows = workingRows(state);
    expect(rows[1]).toMatchObject({ title: "Forecast", icon: "Cloud", active: false });
    expect(rows[1].tag).toBeDefined();
    expect(rows.at(-1)).toMatchObject({ title: "Planning Next Step", active: true });
    state = feed(state, step("r1", "render", "Building screen", "active"));
    expect(workingRows(state).at(-1)).toMatchObject({ title: "Building screen", icon: "AppWindowGrid2x2" });
    state = feed(state, {
      type: "program",
      text: "root = List([])",
      tools: [weather],
      seed: {},
    } as unknown as AgentEvent);
    expect(sessionView(state).screen).toBe("answer");
  });

  it("receipt and error endings are unchanged", () => {
    const sent = feed(
      confirmed(),
      { type: "receipt", receipt: receipt() } as AgentEvent,
      {
        type: "done",
      } as AgentEvent,
    );
    expect(sessionView(sent)).toMatchObject({ screen: "receipt", receipt: { runId: "run_1" } });
    const failed = feed(confirmed(), { type: "error", code: "NO_FUNDS", message: "Empty" } as AgentEvent);
    expect(sessionView(failed)).toMatchObject({ screen: "error", code: "NO_FUNDS" });
  });

  it("a failed receipt marks the run row red; a pending one (a submitted email) does not", () => {
    expect(receiptFailed(receipt("FAILED"))).toBe(true);
    expect(receiptFailed(receipt("RUNNING"))).toBe(false);
    const state = feed(confirmed(), { type: "receipt", receipt: receipt("FAILED") } as AgentEvent);
    expect(workingRows(state)[1]).toMatchObject({ icon: "Cloud", tag: { value: "Failed", tint: "Red" } });
  });

  it("shows a Planning row while nothing is in flight, and none after the end", () => {
    expect(workingRows(initialSession)).toEqual([expect.objectContaining({ title: "Planning", active: true })]);
    expect(workingRows({ ...initialSession, done: true })).toEqual([]);
  });

  it("prettifies tool ids in other steps", () => {
    const state = feed(
      initialSession,
      step("i1", "inspect", "$0.00095 per call", "done", "crawl4ai/open-meteo/forecast"),
    );
    expect(workingRows(state)[0].subtitle).toBe("Crawl4AI");
  });
});

describe("double confirm runs once", () => {
  it("the reducer keeps the first decision", () => {
    let state = feed(initialSession, confirmEvent);
    state = sessionReducer(state, { type: "decide", id: "c1", approved: true });
    const again = sessionReducer(state, { type: "decide", id: "c1", approved: true });
    expect(again).toBe(state);
  });

  it("ConfirmController runs execute once for two quick presses, with one idempotency key", async () => {
    const execute = vi.fn(async (approval: Approval) => ({
      data: { key: approval.idempotencyKey },
      fromCache: false,
      fetchedAt: 1,
    }));
    const controller = new ConfirmController(
      execute,
      { query: { tool: "crawl4ai/open-meteo/forecast", args: {} }, maxCostMicros: 950 },
      () => "key-1",
    );
    const first = controller.confirm();
    expect(controller.running).toBe(true);
    const second = await controller.confirm();
    expect(second).toEqual({ status: "busy" });
    expect((await first).status).toBe("ran");
    expect(await controller.confirm()).toEqual({ status: "done" });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toMatchObject({ idempotencyKey: "key-1" });
  });

  it("SessionView guards ↵ per confirm id before it shows the toast", () => {
    const source = read("src/ui/SessionView.tsx");
    expect(source).toContain("if (run.current?.tracker.runId === event.id) return;");
    expect(source).not.toContain("running={");
  });
});
