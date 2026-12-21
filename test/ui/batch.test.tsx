// Several Monid tools behind one Confirm: the batch list, its total and cap checks, the Working rows per run,
// the pump that keeps every approved run alive, and the batch toast.
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentSession } from "../../src/agent/types";
import type { Receipt, ToolDescriptor } from "../../src/core/contracts";
import { BatchConfirmView, type RunnablePrice } from "../../src/ui/ConfirmView";
import { AgentPump, RunToast, batchToast } from "../../src/ui/pump";
import { RunErrorView, chargedNote, confirmGate, workAccessories } from "../../src/ui/SessionView";
import {
  initialSession,
  isBatch,
  runStepIds,
  sessionReducer,
  sessionView,
  type SessionState,
} from "../../src/ui/session";
import { batchHeading, batchRunTitle, batchTag, runLooks, workingRows } from "../../src/ui/tools";
import { priceBlock } from "../../src/ui/wording";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  return {
    List: component("List", { Item: component("Item"), Section: component("Section"), EmptyView: "EmptyView" }),
    Detail: component("Detail", { Metadata: component("Metadata") }),
    Form: component("Form"),
    Icon: new Proxy({}, { get: (_, key) => String(key) }),
    Color: new Proxy({}, { get: (_, key) => String(key) }),
    Keyboard: { Shortcut: { Common: {} } },
    ActionPanel: component("Actions", { Section: component("Group") }),
    Action: component("Action", { Push: component("Push"), CopyToClipboard: component("Copy") }),
    Toast: { Style: { Animated: "animated", Success: "success", Failure: "failure" } },
    LaunchType: { UserInitiated: "userInitiated" },
    launchCommand: vi.fn(),
    showToast: vi.fn(),
    useNavigation: () => ({ pop: () => undefined, push: () => undefined }),
  };
});

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const surf = read("test/agent/fixtures/i-surf.json") as ToolDescriptor;
const flights = read("test/agent/fixtures/i-flight.json") as ToolDescriptor;
const exa = read("test/core/fixtures/i-exa-search.json") as ToolDescriptor;
const email = read("test/core/fixtures/i-agentmail-send.json") as ToolDescriptor;

function elements(node: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) for (const child of node) elements(child, out);
  else if (isValidElement(node)) {
    out.push(node);
    for (const value of Object.values(node.props as Record<string, unknown>)) elements(value, out);
  }
  return out;
}
const props = (e: ReactElement) => e.props as Record<string, unknown>;
const kind = (e: ReactElement) => (e.type as { displayName?: string }).displayName;
const actionsOf = (panel: ReactElement) => elements(panel).filter((e) => kind(e) === "Action" || kind(e) === "Push");

const exact = (micros: number) => priceBlock({ kind: "exact", amountMicros: micros }, 1, "PER_CALL") as RunnablePrice;
const estimate = (unit: number, count: number) =>
  priceBlock({ kind: "estimate", unitPriceMicros: unit }, count, "PER_RESULT", "result") as RunnablePrice;

const run = (tool: ToolDescriptor, micros: number, purpose: string, isSend = false) => ({
  tool,
  input: { queryParams: { q: "vercel.com" } },
  purpose,
  classification: { kind: "exact", amountMicros: micros },
  maxCostMicros: micros,
  isSend,
  idempotencyKey: `k-${tool.provider}`,
});

const batchEvent = (runs = [run(surf, 60000, "Funding"), run(flights, 4900, "Profile"), run(exa, 6000, "News")]) =>
  ({
    type: "confirm_needed",
    id: "c1",
    runs,
    totalMaxCostMicros: runs.reduce((sum, r) => sum + r.maxCostMicros, 0),
  }) as Extract<AgentEvent, { type: "confirm_needed" }>;

const budget = { wallet: "$5.00", spentToday: "$0.10", dailyCap: "$2.00", committedMicros: 100000 };

describe("batch Confirm", () => {
  const items = [
    { id: "c1:1", tool: surf, input: {}, purpose: "Funding and investors", price: exact(60000) },
    { id: "c1:2", tool: flights, input: {}, purpose: "Company profile", price: exact(4900) },
    { id: "c1:3", tool: exa, input: {}, purpose: "Recent news", price: exact(6000) },
  ];

  it("renders one row per run with its icon, purpose and price tag, and the total in the section title", () => {
    const onConfirm = vi.fn();
    const tree = BatchConfirmView({ items, totalMicros: 70900, budget, onConfirm, onCancel: vi.fn() });
    const section = elements(tree).find((e) => kind(e) === "Section")!;
    expect(props(section).title).toBe("3 Tools");
    expect(props(section).subtitle).toBe("Total $0.0709");
    const spend = elements(tree).find((e) => kind(e) === "Item" && props(e).id === "budget")!;
    expect(props(spend).title).toBe("Spent Today");
    expect(props(spend).accessories).toEqual([{ text: "$0.10 of $2.00" }]);
    const sections = elements(tree).filter((e) => kind(e) === "Section");
    expect(props(sections[1]).title).toBe("Daily Limit");
    const noCap = { ...budget, dailyCap: "Not set" };
    const walletTree = BatchConfirmView({ items, totalMicros: 70900, budget: noCap, onConfirm, onCancel: vi.fn() });
    const walletSection = elements(walletTree).filter((e) => kind(e) === "Section")[1];
    expect(props(walletSection).title).toBe("Wallet");
    const walletRow = elements(walletTree).find((e) => kind(e) === "Item" && props(e).id === "budget")!;
    expect(props(walletRow)).toMatchObject({ title: "Wallet", accessories: [{ text: "$5.00" }] });
    const rows = elements(tree).filter((e) => kind(e) === "Item" && props(e).id !== "budget");
    expect(rows.map((r) => props(r).title)).toEqual(["Funding and investors", "Company profile", "Recent news"]);
    expect(rows.map((r) => props(r).subtitle)).toEqual(["Surf", "Jinko", "Exa"]);
    const looks = runLooks(items);
    expect(rows.map((r) => props(r).icon)).toEqual(looks.map((l) => ({ source: l.icon, tintColor: l.tint })));
    expect(looks.map((l) => l.icon)).toEqual(["Coins", "Building", "Megaphone"]);
    const tags = rows.map((r) => (props(r).accessories as { tag: { value: string } }[])[0].tag.value);
    expect(tags).toEqual(["$0.06", "$0.0049", "$0.006"]);
    expect(rows.some((r) => props(r).detail)).toBe(false);
  });

  it("↵ runs all, then Inspect Details for that tool, then Cancel", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const tree = BatchConfirmView({ items, totalMicros: 70900, budget, onConfirm, onCancel });
    const row = elements(tree).filter((e) => kind(e) === "Item")[1];
    const actions = actionsOf(props(row).actions as ReactElement);
    expect(actions.map((a) => props(a).title)).toEqual(["Run 3 Tools ($0.0709)", "Inspect Details", "Cancel"]);
    const details = props(actions[1]).target as ReactElement;
    expect((details.props as { tool: ToolDescriptor; runLabel: string }).tool).toBe(flights);
    expect((details.props as { runLabel: string }).runLabel).toBe("Run 3 Tools ($0.0709)");
    (props(actions[0]).onAction as () => void)();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    (props(actions[2]).onAction as () => void)();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("tags read Free for $0, the exact price, or 'up to' for an estimate", () => {
    expect(batchTag(exact(0))).toEqual({ value: "Free", tint: "Green" });
    expect(batchTag(exact(1000))).toEqual({ value: "$0.001", tint: "Blue" });
    expect(batchTag(estimate(1000, 5))).toEqual({ value: "up to $0.005", tint: "Orange" });
    expect(batchHeading(2, 6000, true)).toEqual({ title: "2 Tools", subtitle: "Total up to $0.006" });
    expect(batchRunTitle(2, 0, false)).toBe("Run 2 Tools (Free)");
  });

  it("one decision: ↵ approves once, a second ↵ or a late cancel is ignored, and Confirm is gone", () => {
    let state = sessionReducer(initialSession, { type: "event", event: batchEvent() });
    expect(sessionView(state).screen).toBe("confirm");
    state = sessionReducer(state, { type: "decide", id: "c1", approved: true });
    expect(state.confirm?.decision).toBe("approved");
    expect(sessionView(state).screen).toBe("working");
    expect(sessionReducer(state, { type: "decide", id: "c1", approved: true })).toBe(state);
    expect(sessionReducer(state, { type: "decide", id: "c1", approved: false })).toBe(state);
  });

  it("cancel declines the whole batch", () => {
    const state = sessionReducer(sessionReducer(initialSession, { type: "event", event: batchEvent() }), {
      type: "decide",
      id: "c1",
      approved: false,
    });
    expect(state.confirm?.decision).toBe("declined");
  });

  it("the daily cap checks the total, not one tool", () => {
    const event = batchEvent();
    // Every tool alone fits under $0.07, the total does not.
    expect(confirmGate(event, 65000, 0).kind).toBe("over-cap");
    expect(confirmGate(event, 80000, 0).kind).toBe("ok");
    expect(confirmGate(event, 80000, 10000)).toEqual({ kind: "daily-limit", committedMicros: 10000 });
    expect(confirmGate(event, 80000, undefined).kind).toBe("loading");
  });

  it("refuses a total that is not the sum of the runs, and a send inside a batch", () => {
    expect(confirmGate({ ...batchEvent(), totalMaxCostMicros: 1 }, 1_000_000, 0).kind).toBe("mismatch");
    const withSend = batchEvent([run(surf, 6000, "News"), run(email, 1000, "Email me", true)]);
    expect(isBatch(withSend)).toBe(false);
    expect(confirmGate(withSend, 1_000_000, 0).kind).toBe("mismatch");
  });

  it("a single run and a send keep the one-tool Confirm", () => {
    const single = batchEvent([run(surf, 6000, "News")]);
    expect(isBatch(single)).toBe(false);
    expect(runStepIds(single)).toEqual(["c1"]);
    expect(isBatch(batchEvent([run(email, 1000, "Email me", true)]))).toBe(false);
    expect(runStepIds(batchEvent())).toEqual(["c1:1", "c1:2", "c1:3"]);
  });
});

const step = (id: string, kind: string, label: string, status: string, extra: Record<string, unknown> = {}) =>
  ({ type: "step", id, kind, label, status, ...extra }) as AgentEvent;
const feed = (state: SessionState, ...events: AgentEvent[]) =>
  events.reduce((s, event) => sessionReducer(s, { type: "event", event }), state);

describe("batch Working rows", () => {
  const approved = () =>
    sessionReducer(feed(initialSession, step("s1", "discover", "Finding tools", "done"), batchEvent()), {
      type: "decide",
      id: "c1",
      approved: true,
    });

  it("show every run in Confirm order the moment ↵ is pressed, with the Confirm row's title", () => {
    const rows = workingRows(approved());
    expect(rows.map((r) => r.title)).toEqual(["Finding tools", "Funding", "Profile", "News"]);
    expect(rows.slice(1).every((r) => r.active)).toBe(true);
    expect(rows[1].subtitle).toBe("Surf");
  });

  it("keep Confirm order when runs finish out of order; done shows real cost and time, failed its reason", () => {
    const state = feed(
      approved(),
      step("c1:3", "run", "Running exa", "active"),
      step("c1:1", "run", "Running surf", "active"),
      step("c1:3", "run", "Ran exa", "done", { costMicros: 6000, ms: 1240 }),
      step("c1:2", "run", "Running flights", "active"),
      step("c1:2", "run", "Ran flights", "failed", { detail: "Monid returned 502" }),
    );
    const rows = workingRows(state);
    expect(rows.map((r) => r.id)).toEqual(["s1", "c1:1", "c1:2", "c1:3"]);
    const [, first, second, third] = rows;
    expect(first).toMatchObject({ active: true, title: "Funding" });
    expect(second).toMatchObject({
      active: false,
      icon: "Building",
      subtitle: "Monid returned 502",
      tag: { value: "Failed", tint: "Red" },
    });
    expect(third).toMatchObject({
      active: false,
      icon: "Megaphone",
      tag: { value: "$0.006", tint: "Green" },
      note: "1.2 s",
    });
    expect(workAccessories(third, "spin" as never)).toEqual([
      { tag: { value: "$0.006", color: "Green" } },
      { text: { value: "1.2 s", color: "SecondaryText" } },
    ]);
    expect(workAccessories(first, "spin" as never)).toEqual([{ icon: { source: "spin", tintColor: "SecondaryText" } }]);
  });

  it("show cost and time for free runs that needed no Confirm", () => {
    const state = feed(
      initialSession,
      step("f1:1", "run", "Running crawl4ai/github/trending", "active", { tool: "crawl4ai/github/trending" }),
      step("f1:2", "run", "Running surf/search/web", "active", { tool: "surf/search/web" }),
      step("f1:2", "run", "Run failed", "failed", { tool: "surf/search/web", detail: "Timed out", ms: 30000 }),
      step("f1:1", "run", "Ran crawl4ai/github/trending", "done", {
        tool: "crawl4ai/github/trending",
        costMicros: 0,
        ms: 640,
      }),
    );
    const rows = workingRows(state);
    expect(rows[0]).toMatchObject({ id: "f1:1", tag: { value: "Free", tint: "Green" }, note: "640 ms" });
    expect(rows[1]).toMatchObject({ id: "f1:2", subtitle: "Timed out", tag: { value: "Failed", tint: "Red" } });
  });

  it("say 'Cost not reported' when the step has no cost, never a guess", () => {
    const rows = workingRows(feed(approved(), step("c1:1", "run", "Ran surf", "done")));
    expect(rows[1].tag).toEqual({ value: "Cost not reported", tint: "SecondaryText" });
  });
});

function receipt(micros: number | null, status: Receipt["status"] = "COMPLETED"): Receipt {
  return {
    runId: `run_${micros}`,
    provider: "surf",
    endpoint: "/search/web",
    status,
    reportedCostMicros: micros,
    maxCostMicros: 60000,
    startedAt: 1,
    finishedAt: 2,
    source: "live",
  };
}

describe("batch pump and toast", () => {
  function fakeBatch() {
    let approve!: (ok: boolean) => void;
    let finish!: () => void;
    const approved = new Promise<boolean>((resolve) => (approve = resolve));
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const cancel = vi.fn(() => approve(false));
    async function* events(): AsyncGenerator<AgentEvent> {
      yield batchEvent([run(surf, 60000, "Funding"), run(exa, 6000, "News")]);
      if (!(await approved)) return;
      yield step("c1:1", "run", "Running surf", "active");
      yield step("c1:2", "run", "Running exa", "active");
      yield { type: "receipt", receipt: receipt(6000) };
      yield step("c1:2", "run", "Ran exa", "done", { costMicros: 6000 });
      await finished;
      yield { type: "receipt", receipt: receipt(60000) };
      yield step("c1:1", "run", "Ran surf", "done", { costMicros: 60000 });
      yield step("p1", "render", "Planning", "active");
    }
    const session: AgentSession = {
      events: events(),
      confirm: (_id, ok) => approve(ok),
      answer: () => undefined,
      cancel,
    };
    return { session, cancel, finish };
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("keeps the approval alive until every run in the batch has ended, even after close", async () => {
    const agent = fakeBatch();
    const heard: { event: AgentEvent; open: boolean }[] = [];
    const pump = new AgentPump(
      agent.session,
      (event, open) => heard.push({ event, open }),
      () => ({ type: "done" }),
    );
    const done = pump.start();
    await tick();
    pump.decide("c1", true);
    await tick();
    // One run finished; the other is still at Monid.
    expect(pump.running).toBe(true);
    pump.close();
    expect(agent.cancel).not.toHaveBeenCalled();
    agent.finish();
    await done;
    const closed = heard.filter((h) => !h.open).map((h) => h.event.type);
    expect(closed).toEqual(["receipt", "step"]);
    expect(agent.cancel).toHaveBeenCalledTimes(1);
    expect(pump.running).toBe(false);
  });

  it("the batch toast ends once, after the last run, with the sum of reported charges", () => {
    const toast = new RunToast("c1", ["c1:1", "c1:2"]);
    expect(toast.next(step("c1:1", "run", "Running", "active"))).toBeUndefined();
    expect(toast.next({ type: "receipt", receipt: receipt(6000) })).toBeUndefined();
    expect(toast.next(step("c1:2", "run", "Ran", "done"))).toBeUndefined();
    expect(toast.next({ type: "receipt", receipt: receipt(60000) })).toBeUndefined();
    expect(toast.next(step("c1:1", "run", "Ran", "done"))).toEqual({
      style: "success",
      title: "Charged $0.066 for 2 runs",
      receipts: true,
    });
    expect(toast.done).toBe(true);
  });

  it("the batch toast says how many runs failed, or sends the user to Receipts when a charge is missing", () => {
    expect(batchToast(3, 1, [receipt(6000), receipt(4900)])).toMatchObject({
      style: "failure",
      title: "1 of 3 runs failed",
    });
    expect(batchToast(2, 0, [receipt(6000), receipt(null)])).toMatchObject({
      style: "success",
      title: "2 runs done. Check Receipts for charges",
    });
  });
});

describe("error screen after runs", () => {
  const base = {
    services: {} as never,
    request: { request: "Company dossier for vercel.com" },
    code: "AGENT_FAILED",
    message: "The model stopped",
  };

  it("says tools ran and were charged, and offers View Receipts (cmd+shift+R) first", () => {
    const paid = [receipt(60000), receipt(4900), receipt(60000)];
    const tree = RunErrorView({ ...base, receipts: paid });
    const empty = elements(tree).find((e) => e.type === "EmptyView")!;
    expect(String(props(empty).description)).toContain(chargedNote);
    expect(chargedNote).toBe("Tools ran and were charged. See Receipts.");
    const actions = actionsOf(props(empty).actions as ReactElement);
    expect(props(actions[0])).toMatchObject({
      title: "View Receipts",
      shortcut: { modifiers: ["cmd", "shift"], key: "r" },
    });
    // The same view as the answer screen, with every receipt once.
    const target = props(actions[0]).target as ReactElement;
    expect((props(target).receipts as Receipt[]).map((r) => r.runId)).toEqual(["run_60000", "run_4900"]);
    expect(props(actions[1]).title).toBe("Try Again");
  });

  it("stays as before when nothing ran", () => {
    const tree = RunErrorView({ ...base, receipts: [] });
    const empty = elements(tree).find((e) => e.type === "EmptyView")!;
    expect(String(props(empty).description)).not.toContain(chargedNote);
    const titles = actionsOf(props(empty).actions as ReactElement).map((a) => props(a).title);
    expect(titles).toEqual(["Try Again"]);
  });
});
