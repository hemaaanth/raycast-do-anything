// Code mode: one script, several tools, each allowed up to `maxCalls` calls behind one Confirm.
// The Confirm shows each tool's cap for all its calls, Working shows every real call, Receipts sum real charges.
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentSession } from "../../src/agent/types";
import type { Receipt, ToolDescriptor } from "../../src/core/contracts";
import { BatchConfirmView, ScriptDetail } from "../../src/ui/ConfirmView";
import { AgentPump, RunToast } from "../../src/ui/pump";
import { receiptLines, receiptTotal } from "../../src/ui/receipts";
import { rememberScript, scriptBody, scriptFence } from "../../src/ui/script";
import { batchPrices, confirmGate, runsFinished, workAccessories } from "../../src/ui/SessionView";
import {
  initialSession,
  isScript,
  runStepIds,
  scriptStepIds,
  sessionReducer,
  type SessionState,
} from "../../src/ui/session";
import { callsText, runLooks, scriptHeading, scriptRunTitle, toolLook, workingRows } from "../../src/ui/tools";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  return {
    List: component("List", { Item: component("Item"), Section: component("Section"), EmptyView: "EmptyView" }),
    Detail: component("Detail", {
      Metadata: component("Metadata", {
        Label: component("Label"),
        Separator: component("Separator"),
        TagList: component("TagList", { Item: component("TagItem") }),
      }),
    }),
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
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (isValidElement(value)) strings(value.props, out);
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) if (key !== "target") strings(item, out);
  return out;
}

const tool = (provider: string, endpoint: string) =>
  ({ provider, endpoint, price: { type: "PER_CALL" } }) as unknown as ToolDescriptor;
const trending = tool("crawl4ai", "/github/trending");
const user = tool("litescrape", "/github/user");

type Run = Extract<AgentEvent, { type: "confirm_needed" }>["runs"][number];
const scriptRun = (t: ToolDescriptor, micros: number, maxCalls: number | undefined, purpose: string): Run => ({
  tool: t,
  input: {},
  purpose: maxCalls === undefined ? purpose : `${purpose}, up to ${maxCalls} ${maxCalls === 1 ? "call" : "calls"}`,
  classification: { kind: "exact", amountMicros: micros },
  maxCostMicros: micros * (maxCalls ?? 1),
  maxCalls,
  isSend: false,
  idempotencyKey: `k-${t.provider}`,
});
const confirmEvent = (runs: Run[], id = "c2") =>
  ({
    type: "confirm_needed",
    id,
    runs,
    totalMaxCostMicros: runs.reduce((sum, r) => sum + r.maxCostMicros, 0),
  }) as Extract<AgentEvent, { type: "confirm_needed" }>;

// The live shape: trending once at $0.00014, then up to three owner lookups at $0.00015 each.
const github = () =>
  confirmEvent([
    scriptRun(trending, 140, 1, "Find trending repositories"),
    scriptRun(user, 150, 3, "Look up each owner"),
  ]);

const budget = { wallet: "$5.00", spentToday: "$0.10", dailyCap: "$2.00", committedMicros: 100000 };

describe("script price gate", () => {
  it("one tool × 1 call is ok", () => {
    expect(confirmGate(confirmEvent([scriptRun(user, 150, 1, "Owner")]), 1_000_000, 0).kind).toBe("ok");
  });

  it("one tool × 3 calls is ok: the cap is price × maxCalls", () => {
    const gate = confirmGate(confirmEvent([scriptRun(user, 150, 3, "Owners")]), 1_000_000, 0);
    expect(gate.kind).toBe("ok");
    expect(gate.kind === "ok" && gate.prices[0]).toMatchObject({ maxCostMicros: 450, maxCalls: 3, short: "$0.00015" });
  });

  it("free × 1 plus paid × 3 is ok", () => {
    const event = confirmEvent([scriptRun(trending, 0, 1, "Trending"), scriptRun(user, 150, 3, "Owners")]);
    expect(confirmGate(event, 1_000_000, 0).kind).toBe("ok");
  });

  it("two paid tools × 1 call is ok", () => {
    const event = confirmEvent([scriptRun(trending, 140, 1, "Trending"), scriptRun(user, 150, 1, "Owner")]);
    expect(confirmGate(event, 1_000_000, 0).kind).toBe("ok");
  });

  it("stays strict for everything else", () => {
    // A cap that is not price × maxCalls.
    const wrongCap = { ...scriptRun(user, 150, 3, "Owners"), maxCostMicros: 400 };
    expect(confirmGate(confirmEvent([wrongCap]), 1_000_000, 0).kind).toBe("mismatch");
    // maxCalls without a script cap is still the per-call price: a run without maxCalls must match exactly.
    const plain = { ...scriptRun(user, 150, undefined, "Owner"), maxCostMicros: 450 };
    expect(batchPrices(confirmEvent([plain]))).toBeUndefined();
    // An estimate can not be multiplied into a hard cap.
    const estimate: Run = {
      ...scriptRun(user, 150, 3, "Owners"),
      classification: { kind: "estimate", unitPriceMicros: 150 } as Run["classification"],
    };
    expect(confirmGate(confirmEvent([estimate]), 1_000_000, 0).kind).toBe("mismatch");
    // A total that is not the sum of the caps.
    expect(confirmGate({ ...github(), totalMaxCostMicros: 300 }, 1_000_000, 0).kind).toBe("mismatch");
  });
});

describe("script Confirm", () => {
  const items = () => {
    const event = github();
    const prices = batchPrices(event)!;
    return event.runs.map((run, index) => ({
      id: runStepIds(event)[index],
      tool: run.tool,
      input: run.input,
      purpose: run.purpose,
      price: prices[index],
    }));
  };

  it("reads 'Up to $0.00059' and each tool's cap, with the call count on the second row", () => {
    expect(github().totalMaxCostMicros).toBe(590);
    const tree = BatchConfirmView({
      items: items(),
      totalMicros: 590,
      budget,
      script: { body: "return 1;" },
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    });
    const section = elements(tree).find((e) => kind(e) === "Section")!;
    expect(props(section)).toMatchObject({ title: "2 Tools", subtitle: "Up to $0.00059" });
    const rows = elements(tree).filter((e) => kind(e) === "Item" && props(e).id !== "budget");
    expect(rows.map((r) => props(r).title)).toEqual(["Find trending repositories", "Look up each owner"]);
    expect(rows.map((r) => props(r).subtitle)).toEqual(["Crawl4AI", "Litescrape"]);
    const [first, second] = rows.map((r) => props(r).accessories as Record<string, { value: string }>[]);
    // One call reads as a batch row today: the exact price, nothing else.
    expect(first).toHaveLength(1);
    expect(first[0].tag.value).toBe("$0.00014");
    expect(second[0].tag).toEqual({ value: "up to $0.00045", color: "Blue" });
    expect(second[1].text).toEqual({ value: "3 calls × $0.00015", color: "SecondaryText" });
    expect(callsText(items()[0].price)).toBeUndefined();

    const actions = actionsOf(props(rows[1]).actions as ReactElement);
    expect(actions.map((a) => props(a).title)).toEqual([
      "Run Script (up to $0.00059)",
      "Inspect Details",
      "Show Script",
      "Cancel",
    ]);
    expect(props(actions[2]).shortcut).toEqual({ modifiers: ["cmd", "shift"], key: "t" });

    const text = strings(tree).join("\n");
    expect(text).not.toMatch(/ · | \| /);
  });

  it("Show Script has the script in a code fence, each tool's limit and the total", () => {
    const body = "const r = await monid.run('a', {});\n// ```inside```\nreturn r;";
    const detail = ScriptDetail({ items: items(), body, total: "Up to $0.00059" });
    const markdown = props(detail).markdown as string;
    expect(markdown.startsWith("````js\n")).toBe(true);
    expect(markdown.endsWith("\n````")).toBe(true);
    expect(markdown).toContain(body);
    const meta = strings(props(detail).metadata);
    expect(meta).toEqual(
      expect.arrayContaining([
        "Find trending repositories",
        "1 call",
        "$0.00014 per call",
        "Look up each owner",
        "Up to 3 calls",
        "$0.00015 per call",
        "Cap $0.00045",
        "Total",
        "Up to $0.00059",
      ]),
    );
    expect(meta.join("\n")).not.toMatch(/ · | \| /);
    const missing = ScriptDetail({ items: items(), total: "Up to $0.00059" });
    expect(props(missing).markdown).toBe("The script text was not reported.");
    expect(scriptFence("x")).toBe("```js\nx\n```");
  });

  it("keeps the script text by the first run's key until Confirm asks for it", () => {
    const event = github();
    expect(scriptBody(event.runs)).toBeUndefined();
    rememberScript("return 2;", event.runs);
    expect(scriptBody(event.runs)).toBe("return 2;");
  });

  it("labels: heading, run title and free script", () => {
    expect(scriptHeading(1, 450)).toEqual({ title: "1 Tool", subtitle: "Up to $0.00045" });
    expect(scriptRunTitle(590)).toBe("Run Script (up to $0.00059)");
    expect(scriptHeading(2, 0).subtitle).toBe("Free");
    expect(scriptRunTitle(0)).toBe("Run Script (Free)");
    expect(isScript(github())).toBe(true);
    expect(isScript(confirmEvent([{ ...scriptRun(user, 150, undefined, "Owner") }]))).toBe(false);
  });
});

const step = (id: string, label: string, status: string, extra: Record<string, unknown> = {}) =>
  ({ type: "step", id, kind: "run", label, status, ...extra }) as AgentEvent;
const feed = (state: SessionState, ...events: AgentEvent[]) =>
  events.reduce((s, event) => sessionReducer(s, { type: "event", event }), state);
const approved = () =>
  sessionReducer(feed(initialSession, github()), { type: "decide", id: "c2", approved: true }) as SessionState;

describe("script Working rows", () => {
  it("step ids: the first call uses the run's id, later calls add ':2', ':3'", () => {
    expect(scriptStepIds(github())).toEqual(["c2:1", "c2:2", "c2:2:2", "c2:2:3"]);
    expect(scriptStepIds(confirmEvent([scriptRun(user, 150, 2, "Owners")], "c3"))).toEqual(["c3", "c3:2"]);
  });

  it("shows each real call as its own row with its real charge and time, and tags calls of a repeated tool", () => {
    const state = feed(
      approved(),
      step("c2:1", "Ran crawl4ai/github/trending", "done", { costMicros: 140, ms: 900 }),
      step("c2:2", "Ran litescrape/github/user", "done", { costMicros: 150, ms: 400 }),
      step("c2:2:2", "Ran litescrape/github/user", "done", { costMicros: 150, ms: 1500 }),
      step("c2:2:3", "Running litescrape/github/user", "active"),
    );
    const rows = workingRows(state);
    expect(rows.map((r) => r.id)).toEqual(["c2:1", "c2:2", "c2:2:2", "c2:2:3"]);
    expect(rows.map((r) => r.call)).toEqual([undefined, 1, 2, 3]);
    expect(rows.map((r) => r.tag?.value)).toEqual(["$0.00014", "$0.00015", "$0.00015", undefined]);
    expect(rows[2].note).toBe("1.5 s");
    expect(workAccessories(rows[2], "spin" as never)).toEqual([
      { tag: { value: "call 2", color: "SecondaryText" } },
      { tag: { value: "$0.00015", color: "Green" } },
      { text: { value: "1.5 s", color: "SecondaryText" } },
    ]);
    expect(workAccessories(rows[3], "spin" as never)).toEqual([
      { tag: { value: "call 3", color: "SecondaryText" } },
      { icon: { source: "spin", tintColor: "SecondaryText" } },
    ]);
    expect(workAccessories(rows[0], "spin" as never)[0]).toEqual({ tag: { value: "$0.00014", color: "Green" } });
    expect(runsFinished(state, state.confirm as never)).toBe(false);
    // Never the cap as a charge.
    expect(rows.some((r) => r.tag?.value.includes("0.00045") || r.tag?.value.includes("0.00059"))).toBe(false);
  });

  it("a script that stops early keeps every charge that happened and says which tool was not called", () => {
    const state = feed(
      approved(),
      step("c2:1", "Ran crawl4ai/github/trending", "failed", { detail: "No repositories", ms: 900 }),
      step("r1", "Drawing the answer", "active", { kind: "render" }),
    );
    const rows = workingRows(state);
    expect(rows[0]).toMatchObject({ id: "c2:1", tag: { value: "Failed", tint: "Red" } });
    expect(rows[1]).toMatchObject({ id: "c2:2", active: false, tag: { value: "Not called", tint: "SecondaryText" } });
    expect(runsFinished(state, state.confirm as never)).toBe(true);
  });
});

function receipt(provider: string, endpoint: string, micros: number, runId: string): Receipt {
  return {
    runId,
    provider,
    endpoint,
    status: "COMPLETED",
    reportedCostMicros: micros,
    maxCostMicros: micros,
    startedAt: 1,
    finishedAt: 2,
    source: "live",
  };
}

const receipts = [
  receipt("crawl4ai", "/github/trending", 140, "r1"),
  receipt("litescrape", "/github/user", 150, "r2"),
  receipt("litescrape", "/github/user", 150, "r3"),
  receipt("litescrape", "/github/user", 150, "r4"),
];

describe("script receipts and toast", () => {
  it("one receipt row per call with its own charge; the total is the sum of real charges", () => {
    const lines = receiptLines(receipts, github().runs);
    expect(lines.map((line) => line.title)).toEqual([
      "Find trending repositories",
      "Look up each owner",
      "Look up each owner",
      "Look up each owner",
    ]);
    expect(lines.map((line) => line.receipt.reportedCostMicros)).toEqual([140, 150, 150, 150]);
    expect(receiptTotal(receipts)).toEqual({ value: "$0.00059", tint: "Green" });
    // Two calls of three: the total is what was charged, never the cap.
    expect(receiptTotal(receipts.slice(0, 3)).value).toBe("$0.00044");
  });

  it("the toast waits for the agent to move on, then sums the receipts of the calls made", () => {
    const toast = new RunToast("c2", scriptStepIds(github()), { script: true });
    expect(toast.next(step("c2:1", "Ran", "done"))).toBeUndefined();
    expect(toast.next({ type: "receipt", receipt: receipts[0] })).toBeUndefined();
    expect(toast.next(step("c2:2", "Ran", "done"))).toBeUndefined();
    expect(toast.next({ type: "receipt", receipt: receipts[1] })).toBeUndefined();
    expect(toast.next(step("r1", "Drawing", "active", { kind: "render" }))).toEqual({
      style: "success",
      title: "Charged $0.00029 for 2 runs",
      receipts: true,
    });
    const idle = new RunToast("c2", scriptStepIds(github()), { script: true });
    expect(idle.next({ type: "done" } as AgentEvent)).toBe("hide");
  });

  it("the pump keeps an approved script alive after close until the agent moves on", async () => {
    let approve!: (ok: boolean) => void;
    let finish!: () => void;
    const decided = new Promise<boolean>((resolve) => (approve = resolve));
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const cancel = vi.fn();
    async function* events(): AsyncGenerator<AgentEvent> {
      yield github();
      if (!(await decided)) return;
      yield step("c2:1", "Ran", "done", { costMicros: 140 });
      await finished;
      yield { type: "receipt", receipt: receipts[0] };
      yield step("c2:2", "Ran", "done", { costMicros: 150 });
      yield step("r1", "Drawing", "active", { kind: "render" });
      yield step("r2", "Never heard", "active", { kind: "render" });
    }
    const session: AgentSession = { events: events(), confirm: (_id, ok) => approve(ok), answer: vi.fn(), cancel };
    const heard: AgentEvent[] = [];
    const pump = new AgentPump(
      session,
      (event, open) => !open && heard.push(event),
      () => ({ type: "done" }),
    );
    const done = pump.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    pump.decide("c2", true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pump.running).toBe(true);
    pump.close();
    expect(cancel).not.toHaveBeenCalled();
    finish();
    await done;
    expect(heard.map((event) => (event.type === "step" ? event.id : event.type))).toEqual(["receipt", "c2:2", "r1"]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe("script looks", () => {
  it("the call limit in a script purpose never picks the phone look", () => {
    const purpose = "List the repositories trending on GitHub today, up to 1 call";
    expect(toolLook(trending, purpose).icon).toBe("Code");
    expect(toolLook(trending, purpose)).toEqual(toolLook(trending, "List the repositories trending on GitHub today"));
    const [first, second] = runLooks([
      { tool: trending, purpose },
      { tool: user, purpose: "Look up the owner profile of each repository, up to 3 calls" },
    ]);
    expect(first.icon).toBe("Code");
    expect(second.icon).not.toBe("Phone");
  });

  it("a real phone or SMS tool still gets the phone look", () => {
    expect(toolLook(tool("twilio", "/sms/send"), "Text me the summary, up to 1 call")).toEqual({
      icon: "Phone",
      tint: "Green",
    });
  });
});
