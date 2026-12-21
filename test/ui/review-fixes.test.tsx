// Review fixes after the minimal Confirm: a second ↵ never stops an approved run, closing keeps the run and its
// receipt, and the run's toast always ends honestly.
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentSession } from "../../src/agent/types";
import type { Receipt, ToolDescriptor } from "../../src/core/contracts";
import type { RunnablePrice } from "../../src/ui/ConfirmView";
import { AgentPump, RunToast, receiptToast } from "../../src/ui/pump";
import { WorkingActions, approvedSubtitle, settleToast } from "../../src/ui/SessionView";
import { toastPrice } from "../../src/ui/tools";
import { chargeToast, priceBlock } from "../../src/ui/wording";

const launchCommand = vi.hoisted(() => vi.fn(async () => undefined));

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
    launchCommand,
    showToast: vi.fn(),
    useNavigation: () => ({ pop: () => undefined, push: () => undefined }),
  };
});

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const email = JSON.parse(read("test/core/fixtures/i-agentmail-send.json")) as ToolDescriptor;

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
/** The actions in panel order. Raycast runs the first one on ↵. */
const actionsOf = (panel: ReactElement) => elements(panel).filter((e) => kind(e) === "Action" || kind(e) === "Push");

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    runId: "run_1",
    provider: "agentmail",
    endpoint: "/v0/inboxes/{inbox_id}/messages/send",
    status: "COMPLETED",
    reportedCostMicros: 1000,
    maxCostMicros: 1000,
    startedAt: Date.UTC(2026, 11, 20, 12),
    finishedAt: Date.UTC(2026, 11, 20, 12, 0, 2),
    source: "live",
    ...overrides,
  };
}

describe("Working list after approval: ↵ is harmless", () => {
  it("the primary action only inspects the run; double or held ↵ never cancels or closes", () => {
    const cancel = vi.fn();
    const close = vi.fn();
    const panel = WorkingActions({ approved: true, inspect: <div />, onClose: close });
    const [primary, second] = actionsOf(panel);
    expect(kind(primary)).toBe("Push");
    expect(props(primary).title).toBe("Inspect Run");
    expect(props(primary).onAction).toBeUndefined();
    // ↵, ↵ and a held ↵: the primary pushes a Detail with no actions. Nothing else runs.
    for (let i = 0; i < 5; i++) (props(primary).onAction as (() => void) | undefined)?.();
    expect(cancel).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(props(second).title).toBe("Close");
    expect(actionsOf(panel).map((a) => props(a).title)).not.toContain("Cancel");
  });

  it("before approval Cancel stays the natural ↵ action", () => {
    const cancel = vi.fn();
    const [primary] = actionsOf(WorkingActions({ onCancel: cancel }));
    expect(props(primary).title).toBe("Cancel");
    (props(primary).onAction as () => void)();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("SessionView: after approval Close only pops; Cancel exists only before approval", () => {
    const source = read("src/ui/SessionView.tsx");
    expect(source).toMatch(/<WorkingActions approved inspect=\{<RunDetails[^>]*\/>\} onClose=\{pop\} \/>/);
    expect(approvedSubtitle).toBe("Approved · closing does not stop the charge");
    const runTool = read("src/ui/RunToolScreen.tsx");
    expect(runTool).toMatch(/<WorkingActions\s+approved/);
    expect(runTool).not.toMatch(/onCancel=\{pop\}\s*\/>\s*\)\s*;\s*\n\s*return \(\s*<ConfirmView/);
  });
});

/** A fake agent: Confirm, then the approved run reaches Monid and returns its receipt when `finish` is called. */
function fakeAgent() {
  let approve!: (ok: boolean) => void;
  let finish!: () => void;
  let cancelled!: () => void;
  const approved = new Promise<boolean>((resolve) => (approve = resolve));
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const stopped = new Promise<"cancelled">((resolve) => (cancelled = () => resolve("cancelled")));
  const cancel = vi.fn(() => {
    cancelled();
    approve(false);
  });
  async function* events(): AsyncGenerator<AgentEvent> {
    yield { type: "confirm_needed", id: "r1", runs: [{}], totalMaxCostMicros: 1000 } as AgentEvent;
    if (!(await approved)) {
      yield { type: "error", code: "DECLINED", message: "Run declined." };
      yield { type: "done" };
      return;
    }
    yield { type: "step", kind: "run", id: "r1", status: "active", label: "Running x" };
    // The run is at Monid. A cancel here would abort it and lose the receipt.
    if ((await Promise.race([finished, stopped])) === "cancelled") {
      yield { type: "error", code: "CANCELLED", message: "Request cancelled." };
      yield { type: "done" };
      return;
    }
    yield { type: "receipt", receipt: receipt() };
    yield { type: "step", kind: "run", id: "r1", status: "done", label: "Ran x" };
    await stopped; // The agent plans the next step until it is stopped.
    yield { type: "error", code: "CANCELLED", message: "Request cancelled." };
    yield { type: "done" };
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

describe("closing after approval keeps the run and its receipt", () => {
  it("close() after approval does not cancel; the receipt still arrives, then the agent stops", async () => {
    const agent = fakeAgent();
    const heard: { event: AgentEvent; open: boolean }[] = [];
    const pump = new AgentPump(
      agent.session,
      (event, open) => heard.push({ event, open }),
      () => ({ type: "done" }),
    );
    const done = pump.start();
    await tick();
    pump.decide("r1", true);
    await tick();
    expect(pump.running).toBe(true);
    pump.close(); // Esc, ⌘W or pop while the paid run is at Monid.
    expect(agent.cancel).not.toHaveBeenCalled();
    agent.finish();
    await done;
    const closed = heard.filter((h) => !h.open).map((h) => h.event.type);
    expect(closed[0]).toBe("receipt");
    expect(agent.cancel).toHaveBeenCalledTimes(1);
    expect(heard.map((h) => h.event.type)).not.toContain("error");
  });

  it("the closed screen's toast still ends on the charge with Show Receipt", async () => {
    const agent = fakeAgent();
    // SessionView starts the tracker when ↵ approves the run, after its Confirm event.
    const run: { tracker?: RunToast } = {};
    const toast = { style: "animated", title: "Sending email…", message: "Est. $0.001 for 1 email" } as never as {
      style: string;
      title: string;
      message?: string;
      primaryAction?: { title: string; onAction: () => void };
      hide: () => Promise<void>;
    };
    toast.hide = vi.fn(async () => undefined);
    const pump = new AgentPump(
      agent.session,
      (event) => {
        const update = run.tracker?.next(event);
        // The screen is gone: Show Receipt cannot push, so it opens the Receipts command.
        if (update) settleToast(toast as never, update, () => false);
      },
      () => ({ type: "done" }),
    );
    const done = pump.start();
    await tick();
    pump.decide("r1", true);
    run.tracker = new RunToast("r1");
    await tick();
    pump.close();
    agent.finish();
    await done;
    expect(toast.style).toBe("success");
    expect(toast.title).toBe("Charged $0.001");
    expect(toast.message).toBeUndefined();
    expect(toast.hide).not.toHaveBeenCalled();
    expect(toast.primaryAction?.title).toBe("Show Receipt");
    toast.primaryAction!.onAction();
    expect(launchCommand).toHaveBeenCalledWith({ name: "receipts", type: "userInitiated" });
  });

  it("closing before approval stops the agent at once", async () => {
    const agent = fakeAgent();
    const pump = new AgentPump(
      agent.session,
      () => undefined,
      () => ({ type: "done" }),
    );
    const done = pump.start();
    await tick();
    pump.close();
    expect(agent.cancel).toHaveBeenCalledTimes(1);
    await done;
  });
});

describe("the run toast ends honestly", () => {
  it("receipt, failed receipt, pending receipt and error", () => {
    expect(new RunToast("r1").next({ type: "receipt", receipt: receipt() })).toEqual(receiptToast(receipt()));
    expect(receiptToast(receipt())).toMatchObject({ style: "success", title: "Charged $0.001" });
    expect(receiptToast(receipt({ status: "FAILED" }))).toMatchObject({
      style: "failure",
      title: "Run failed · Charged $0.001",
    });
    expect(receiptToast(receipt({ status: "RUNNING", reportedCostMicros: null }))).toMatchObject({
      title: "Submitted · Check Receipts for the charge",
    });
    expect(new RunToast("r1").next({ type: "error", code: "TIMEOUT", message: "x" })).toMatchObject({
      style: "failure",
    });
  });

  it("a new Confirm hides the earlier run's spinner when that run ended without a receipt", () => {
    const tracker = new RunToast("r1");
    expect(tracker.next({ type: "step", kind: "run", id: "r1", status: "active", label: "Running x" })).toBeUndefined();
    expect(tracker.next({ type: "confirm_needed", id: "r2" } as AgentEvent)).toBe("hide");
    expect(tracker.done).toBe(true);
    expect(tracker.next({ type: "receipt", receipt: receipt() })).toBeUndefined();
  });

  it("a failed run step waits for its receipt, then says the run stopped if none came", () => {
    const withReceipt = new RunToast("r1");
    expect(withReceipt.next({ type: "step", kind: "run", id: "r1", status: "failed", label: "Run stopped" })).toBe(
      undefined,
    );
    expect(
      withReceipt.next({ type: "receipt", receipt: receipt({ status: "FAILED", reportedCostMicros: null }) }),
    ).toMatchObject({ style: "failure", title: "Run failed · Monid did not report a charge" });
    const without = new RunToast("r1");
    without.next({ type: "step", kind: "run", id: "r1", status: "failed", label: "Run stopped" });
    expect(without.next({ type: "step", kind: "inspect", id: "s2", status: "active", label: "x" })).toEqual({
      style: "failure",
      title: "Run stopped",
    });
  });
});

describe("toast wording", () => {
  it("a failed or stopped receipt never says Done", () => {
    expect(chargeToast(receipt({ status: "FAILED", reportedCostMicros: null }))).toBe(
      "Run failed · Monid did not report a charge",
    );
    expect(chargeToast(receipt({ status: "FAILED" }))).toBe("Run failed · Charged $0.001");
    expect(chargeToast(receipt({ status: "TIMED_OUT", reportedCostMicros: null }))).toBe(
      "Run timed out · Monid did not report a charge",
    );
    expect(chargeToast(receipt({ reportedCostMicros: null }))).toBe("Done · Monid did not report a charge");
    expect(chargeToast(receipt({ status: "RUNNING", reportedCostMicros: null }))).toBe(
      "Submitted · Check Receipts for the charge",
    );
  });

  it("the running toast marks an estimate", () => {
    const est = priceBlock({ kind: "estimate", unitPriceMicros: 1000 }, 5, email.price?.type, "email", true);
    expect(toastPrice(est as RunnablePrice)).toBe("Est. $0.005 for 5 emails");
    const exact = priceBlock({ kind: "exact", amountMicros: 950 }, 1, email.price?.type) as RunnablePrice;
    expect(toastPrice(exact)).toBe("$0.00095");
  });
});
