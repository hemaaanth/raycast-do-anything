import { readFileSync } from "node:fs";
import type { ElementNode } from "@openuidev/lang-core";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../src/agent/types";
import type { ActionIntent, Query, QueryResult, Receipt, ToolDescriptor } from "../../src/core/contracts";
import { MemoryKV } from "../../src/core/storage";
import { answerMarkdown, followUpHistory, routeIntent, type IntentHandlers } from "../../src/ui/answer";
import {
  addRecent,
  buildRequest,
  examples,
  loadRecents,
  rememberRequest,
  selectionDomain,
  selectionLabel,
  selectionSuggestion,
} from "../../src/ui/ask";
import { ConfirmController } from "../../src/ui/confirm";
import { pinMath, pinPrice, refreshesPerDay } from "../../src/ui/pinPlan";
import { planRun } from "../../src/ui/plan";
import { NoLLMError, pickProvider } from "../../src/agent";
import { inboxDoneCopy, inboxPlan } from "../../src/ui/email";
import { agentErrorEvent, errorAction, errorTitle } from "../../src/ui/errors";
import { daySubtitle, groupByDay, spendSubtitle } from "../../src/ui/receipts";
import { initialSession, sessionReducer, sessionView, type SessionState } from "../../src/ui/session";
import { normalizePreferences, setupState } from "../../src/ui/setup";
import { chargeToast, priceBlock, priceFor, receiptCost, resultNoun } from "../../src/ui/wording";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../core/fixtures/${name}.json`, import.meta.url), "utf8")) as ToolDescriptor;
const weather = fixture("i-weather");
const email = fixture("i-agentmail-send");
const imessage = fixture("i-photon-send");
const owner = { ownerEmail: "owner@example.com", ownerPhone: "+14155550123" };

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    runId: "run_1",
    provider: "crawl4ai",
    endpoint: "/open-meteo/forecast",
    status: "COMPLETED",
    reportedCostMicros: 950,
    maxCostMicros: 950,
    startedAt: Date.UTC(2026, 11, 20, 12),
    finishedAt: Date.UTC(2026, 11, 20, 12, 0, 2),
    source: "live",
    ...overrides,
  };
}

describe("price wording", () => {
  it("shows an exact price for a per-call tool", () => {
    const price = priceFor(weather.price);
    expect(price).toMatchObject({ kind: "exact", maxCostMicros: 950, title: "Exact price: $0.00095" });
    expect(price.kind === "exact" && price.confirmTitle).toBe("Confirm and Run ($0.00095)");
  });

  it("never says exact for a per-result price", () => {
    const price = priceFor(email.price, 1, resultNoun(email));
    expect(price.title).toBe("Estimated price: $0.001 for 1 email");
    expect(price.title.toLowerCase()).not.toContain("exact");
    expect(price.detail.toLowerCase()).not.toContain("exact");
    const many = priceBlock({ kind: "estimate", unitPriceMicros: 1000 }, 25);
    expect(many.title).toBe("Estimated price: $0.025 for 25 results");
    expect(many.kind === "estimate" && many.maxCostMicros).toBe(25_000);
  });

  it("calls a free call free", () => {
    const price = priceFor(imessage.price);
    expect(price.kind === "exact" && price.confirmTitle).toBe("Confirm and Run (Free)");
  });

  it("refuses a price it cannot cap", () => {
    expect(priceFor(fixture("i-exa-search").price).kind).toBe("unsupported");
    expect(priceFor(undefined).detail).toBe("Monid did not report a price for this tool.");
  });
});

describe("receipt wording", () => {
  it("says not reported when Monid gave no charge", () => {
    expect(receiptCost(receipt({ reportedCostMicros: null }))).toBe("not reported");
  });
  it("labels replay charges", () => {
    expect(receiptCost(receipt({ source: "replay" }))).toBe("$0.00095 (replay, nothing charged now)");
  });
});

describe("setup states", () => {
  it("asks for a Monid key first", () => {
    expect(setupState({}, "", true)).toEqual({ kind: "missing-monid" });
  });
  it("names the missing AI preference", () => {
    expect(setupState({ llmProvider: "anthropic" }, "key", true)).toEqual({
      kind: "missing-llm",
      preference: "Anthropic API Key",
    });
    expect(setupState({ llmProvider: "openai" }, "key", true)).toEqual({
      kind: "missing-llm",
      preference: "OpenAI API Key",
    });
    expect(setupState({}, "key", false)).toEqual({ kind: "missing-llm", preference: "AI Provider" });
  });
  it("is ready with Raycast AI or an OpenAI key without a base URL", () => {
    expect(setupState({ dailySpendCapUsd: "1" }, "key", true)).toEqual({
      kind: "ready",
      dailyCapMicros: 1_000_000,
    });
    expect(setupState({ llmProvider: "openai", openaiApiKey: "k" }, "key", false).kind).toBe("ready");
  });
  it("treats a stale Replay provider as Auto, so Replay never runs in Raycast", () => {
    const prefs = normalizePreferences({ llmProvider: "replay" } as never);
    expect(prefs.llmProvider).toBe("auto");
    expect(setupState(prefs, "", true).kind).toBe("missing-monid");
  });
  it("reports a bad daily limit", () => {
    expect(setupState({ dailySpendCapUsd: "ten" }, "key", true).kind).toBe("bad-cap");
  });
});

describe("Confirm", () => {
  const query: Query = { id: "q1", tool: "crawl4ai/open-meteo/forecast", input: {}, kind: "query" } as unknown as Query;
  const result = { data: { rows: [] } } as unknown as QueryResult;

  it("runs once per confirm with one key made when the screen opens", async () => {
    let calls = 0;
    const execute = vi.fn(async () => {
      calls++;
      return result;
    });
    const controller = new ConfirmController(execute, { query, maxCostMicros: 950 }, () => "key-1");
    const [first, second] = await Promise.all([controller.confirm(), controller.confirm()]);
    expect(first.status).toBe("ran");
    expect(second.status).toBe("busy");
    expect((await controller.confirm()).status).toBe("done");
    expect(calls).toBe(1);
    expect((execute.mock.calls[0] as unknown[])[0]).toMatchObject({ idempotencyKey: "key-1", maxCostMicros: 950 });
  });

  it("reuses the same key on retry after a failure", async () => {
    const keys: string[] = [];
    let fail = true;
    const controller = new ConfirmController(
      async (approval) => {
        keys.push(approval.idempotencyKey);
        if (fail) {
          fail = false;
          throw new Error("network");
        }
        return result;
      },
      { query, maxCostMicros: 950 },
      () => "key-2",
    );
    expect((await controller.confirm()).status).toBe("failed");
    expect((await controller.confirm()).status).toBe("ran");
    expect(keys).toEqual(["key-2", "key-2"]);
  });

  it("runs nothing after cancel", async () => {
    const execute = vi.fn(async () => result);
    const controller = new ConfirmController(execute, { query, maxCostMicros: 950 });
    controller.cancel();
    expect((await controller.confirm()).status).toBe("cancelled");
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("run plan", () => {
  it("shows the owner as the only email recipient", () => {
    const plan = planRun(
      email,
      { body: { inboxId: "do-anything@example.com", to: "owner@example.com", subject: "Forecast", text: "Sunny" } },
      owner,
    );
    expect(plan).toMatchObject({ ok: true, isSend: true, recipient: "owner@example.com" });
    expect(plan.ok && plan.price.title).toBe("Estimated price: $0.001 for 1 email");
  });

  it("refuses any other recipient", () => {
    const plan = planRun(email, { body: { inboxId: "a@example.com", to: "someone@example.org", text: "Hi" } }, owner);
    expect(plan).toMatchObject({ ok: false, title: "This action can only reach you" });
  });

  it("sends iMessage only to the owner and only when free", () => {
    expect(planRun(imessage, { body: { content: "Hi" } }, owner)).toMatchObject({
      ok: true,
      isSend: true,
      recipient: "+14155550123",
    });
    const paid = { ...imessage, price: { type: "PER_CALL", amount: { value: 0.01, currency: "USD" as const } } };
    expect(planRun(paid, { body: { content: "Hi" } }, owner)).toMatchObject({ ok: false });
    expect(planRun(imessage, { body: { content: "Hi" } }, {})).toMatchObject({ ok: false });
  });

  it("treats a read as a read", () => {
    const plan = planRun(weather, { queryParams: { place: "New York", days: 3 } }, owner);
    expect(plan).toMatchObject({ ok: true, isSend: false });
  });
});

describe("agent session", () => {
  const run = (...events: AgentEvent[]) =>
    events.reduce<SessionState>((state, event) => sessionReducer(state, { type: "event", event }), initialSession);
  const confirmEvent = {
    type: "confirm_needed",
    id: "c1",
    tool: weather,
    input: {},
    classification: { kind: "exact", amountMicros: 950 },
    maxCostMicros: 950,
    isSend: false,
    idempotencyKey: "k",
  } as unknown as AgentEvent;

  it("updates a step in place instead of adding a log line", () => {
    const state = run(
      { type: "step", id: "s1", label: "Finding a tool", status: "active" } as AgentEvent,
      { type: "step", id: "s1", label: "Finding a tool", status: "done" } as AgentEvent,
    );
    expect(state.steps).toHaveLength(1);
    expect(state.steps[0].status).toBe("done");
    expect(sessionView(state).screen).toBe("working");
  });

  it("waits on Confirm, then shows the answer after the receipt", () => {
    let state = run(confirmEvent);
    expect(sessionView(state)).toMatchObject({ screen: "confirm" });
    state = sessionReducer(state, { type: "decide", id: "c1", approved: true });
    // Approval leaves Confirm at once: the Working list shows the run while it is at Monid.
    expect(sessionView(state)).toEqual({ screen: "working" });
    state = sessionReducer(state, { type: "decide", id: "c1", approved: false });
    expect(state.confirm?.decision).toBe("approved");
    state = sessionReducer(state, { type: "event", event: { type: "receipt", receipt: receipt() } as AgentEvent });
    state = sessionReducer(state, {
      type: "event",
      event: { type: "program", text: "root = List([])", tools: [weather], seed: {} } as unknown as AgentEvent,
    });
    expect(sessionView(state).screen).toBe("answer");
  });

  it("ends on the receipt when a send has no answer after it", () => {
    let state = run(confirmEvent);
    state = sessionReducer(state, { type: "decide", id: "c1", approved: true });
    state = sessionReducer(state, { type: "event", event: { type: "receipt", receipt: receipt() } as AgentEvent });
    expect(sessionView(state).screen).toBe("working");
    state = sessionReducer(state, { type: "event", event: { type: "done" } as AgentEvent });
    expect(sessionView(state)).toMatchObject({ screen: "receipt", receipt: { runId: "run_1" } });
  });

  it("never shows Confirm or a receipt again after a decline", () => {
    let state = run(confirmEvent);
    state = sessionReducer(state, { type: "decide", id: "c1", approved: false });
    state = sessionReducer(state, { type: "event", event: { type: "done" } as AgentEvent });
    expect(sessionView(state).screen).not.toMatch(/confirm|receipt/);
  });

  it("shows a form for missing input and returns to work after an answer", () => {
    let state = run({
      type: "ask_user",
      id: "a1",
      question: "Which city?",
      fields: [{ id: "city", label: "City" }],
    } as unknown as AgentEvent);
    expect(sessionView(state).screen).toBe("ask");
    state = sessionReducer(state, { type: "answered", id: "a1" });
    expect(sessionView(state).screen).toBe("working");
  });

  it("shows typed errors", () => {
    const state = run({ type: "error", code: "NO_LLM", message: "Set a key." } as AgentEvent);
    expect(sessionView(state)).toEqual({ screen: "error", code: "NO_LLM", message: "Set a key." });
  });
});

describe("answer intents", () => {
  const handlers = (): IntentHandlers & Record<string, ReturnType<typeof vi.fn>> =>
    ({
      openUrl: vi.fn(),
      copy: vi.fn(),
      followUp: vi.fn(),
      pin: vi.fn(),
      runTool: vi.fn(),
    }) as never;

  it("routes each intent to one handler", () => {
    const h = handlers();
    routeIntent({ type: "open_url", url: "https://example.com" } as ActionIntent, h);
    routeIntent({ type: "copy", text: "hi" } as ActionIntent, h);
    routeIntent({ type: "follow_up", text: "and tomorrow?" } as ActionIntent, h);
    routeIntent({ type: "pin" } as ActionIntent, h);
    routeIntent({ type: "run_tool", tool: "x", input: {} } as unknown as ActionIntent, h);
    expect(h.openUrl).toHaveBeenCalledWith("https://example.com");
    expect(h.copy).toHaveBeenCalledWith("hi");
    expect(h.followUp).toHaveBeenCalledWith("and tomorrow?");
    expect(h.pin).toHaveBeenCalledTimes(1);
    expect(h.runTool).toHaveBeenCalledTimes(1);
  });

  it("keeps follow-up history in order", () => {
    expect(followUpHistory(undefined, "Weather", "root = List([])")).toEqual([
      { role: "user", content: "Weather" },
      { role: "assistant", content: "root = List([])" },
    ]);
  });

  it("copies the visible answer as Markdown without actions", () => {
    const node = (typeName: string, props: Record<string, unknown>): ElementNode =>
      ({ type: "element", typeName, props }) as ElementNode;
    const root = node("List", {
      title: "New York",
      items: [
        node("Section", {
          title: "Forecast",
          items: [node("Item", { title: "Dec 21", subtitle: "Sunny", accessories: ["8° / 2°", "10%"] })],
        }),
        node("Open", { title: "Open", url: "https://example.com" }),
      ],
    });
    expect(answerMarkdown(root)).toBe("# New York\n\n## Forecast\n- Dec 21 — Sunny · 8° / 2° · 10%");
  });
});

describe("pin price", () => {
  const q = (tool: string) => ({ id: "q", tool, input: {} }) as unknown as Query;

  it("shows the daily math for a paid pin", () => {
    const price = pinPrice([q("crawl4ai/open-meteo/forecast")], [weather]);
    expect(price).toEqual({ kind: "paid", perRefreshMicros: 950 });
    expect(refreshesPerDay(900)).toBe(96);
    expect(pinMath(950, 900)).toBe("$0.00095 per refresh × 96 refreshes a day = up to $0.0912 a day");
  });

  it("refuses per-result prices plainly", () => {
    const price = pinPrice([q("agentmail/send-messages")], [email]);
    expect(price.kind).toBe("refused");
    expect(price.kind === "refused" && price.reason).toContain("per-result price");
  });

  it("keeps free pins free", () => {
    expect(pinPrice([q("photon/messages/send")], [imessage])).toEqual({ kind: "free" });
    expect(pinPrice([], [])).toEqual({ kind: "free" });
  });
});

describe("ask", () => {
  it("offers the three demo requests, each with an icon and a tint", () => {
    expect(examples.map((e) => [e.title, e.tool])).toEqual([
      ["Company dossier for vercel.com", "Funding · Profile · News"],
      ["Cheapest nonstop flights JFK to SFO on Jan 15", "Live fares · Pin as widget"],
      ["What is trending on GitHub today", "GitHub Trending"],
    ]);
    for (const example of examples) expect(example.icon && example.tint).toBeTruthy();
  });

  it("suggests a company dossier when the selection is a domain or URL", () => {
    expect(selectionSuggestion("vercel.com")).toBe("Company dossier for vercel.com");
    expect(selectionSuggestion("  https://www.Vercel.com/about?x=1 ")).toBe("Company dossier for vercel.com");
    expect(selectionDomain("http://linear.app")).toBe("linear.app");
    for (const text of [undefined, "", "hello world", "vercel", "Visit vercel.com today", "a@b.co", "1.2"])
      expect(selectionSuggestion(text)).toBeUndefined();
  });

  it("keeps five recent requests, newest first, without duplicates", async () => {
    const kv = new MemoryKV();
    for (const text of ["a", "b", "c", "d", "e", "f", "B"]) await rememberRequest(kv, text);
    expect(await loadRecents(kv)).toEqual(["B", "f", "e", "d", "c"]);
    expect(addRecent(["x"], "  ")).toEqual(["x"]);
  });

  it("uses the selection only when the toggle is on", () => {
    expect(buildRequest("Summarize", "Some text", true)).toEqual({ request: "Summarize", selection: "Some text" });
    expect(buildRequest("Summarize", "Some text", false)).toEqual({ request: "Summarize", selection: undefined });
    expect(buildRequest("", "Some text", true)?.selection).toBe("Some text");
    expect(buildRequest("", undefined, true)).toBeNull();
    expect(selectionLabel("x".repeat(100))).toHaveLength("Use selection: ".length + 80);
  });
});

describe("receipts list", () => {
  const now = Date.UTC(2026, 11, 20, 18);

  it("groups by UTC day, newest first", () => {
    const days = groupByDay(
      [
        receipt({ runId: "old", startedAt: Date.UTC(2026, 11, 19, 23), finishedAt: Date.UTC(2026, 11, 19, 23) }),
        receipt({ runId: "new" }),
      ],
      now,
    );
    expect(days.map((d) => d.title)).toEqual(["Today (UTC)", "Yesterday (UTC)"]);
    expect(days[0].receipts[0].runId).toBe("new");
  });

  it("keeps runs that ran together next to each other, in start order, newest group first", () => {
    const at = (runId: string, start: number, end: number) =>
      receipt({ runId, startedAt: now - 60_000 + start, finishedAt: now - 60_000 + end });
    const days = groupByDay(
      [
        at("earlier", 0, 900),
        // One batch of three: started together, finished out of order.
        at("batch-1", 5_000, 9_000),
        at("batch-2", 5_001, 6_000),
        at("batch-3", 5_002, 7_500),
        at("later", 20_000, 21_000),
      ],
      now,
    );
    expect(days[0].receipts.map((r) => r.runId)).toEqual(["later", "batch-1", "batch-2", "batch-3", "earlier"]);
  });

  it("sums reported live charges and counts unreported ones", () => {
    expect(daySubtitle([receipt(), receipt({ runId: "2", reportedCostMicros: null })])).toBe(
      "2 runs · $0.00095 charged · 1 not reported",
    );
    expect(daySubtitle([receipt({ source: "replay" })])).toBe("1 run · Replay only");
  });

  it("shows today's spend against the limit", () => {
    expect(spendSubtitle(950, 1_000_000)).toBe("$0.00095 of $1.00 today");
    expect(spendSubtitle(0, 0)).toContain("Paid runs off");
  });
});

describe("email setup", () => {
  const needsInbox = (amountMicros: number) =>
    ({ status: "needs_inbox", price: { kind: "exact", amountMicros } }) as const;

  it("confirms the inbox at the exact price Monid reported", () => {
    const plan = inboxPlan(needsInbox(1_000_000), 2_000_000, 0);
    expect(plan.ok && plan.price.title).toBe("Exact price: $1.00");
    expect(plan.ok && plan.price.maxCostMicros).toBe(1_000_000);
    expect(inboxPlan(needsInbox(1_250_000), 2_000_000, 0)).toMatchObject({
      ok: true,
      price: { short: "$1.25" },
    });
  });

  it("refuses estimates, a spent daily limit and prices over the daily limit", () => {
    expect(inboxPlan({ status: "needs_inbox", price: { kind: "estimate", unitPriceMicros: 1 } }, 9e6, 0).ok).toBe(
      false,
    );
    expect(inboxPlan(needsInbox(1_000_000), 2_000_000, 1_500_000)).toMatchObject({
      ok: false,
      title: "Daily Spend Limit Reached",
      reason: "You have used $1.50 of $2.00 today. Raise the limit in preferences or try tomorrow.",
    });
    expect(inboxPlan(needsInbox(1_000_000), 500_000, 0)).toMatchObject({
      ok: false,
      title: "Raise your daily spend limit",
    });
  });

  it("says no charge when the inbox already existed", () => {
    const state = { status: "ready", inboxId: "do-anything@example.com" } as const;
    expect(inboxDoneCopy({ state }).title).toBe("No charge. Inbox already existed.");
    expect(inboxDoneCopy({ state, receipt: receipt() }).title).toBe("Inbox created");
  });

  it("shows the owner as the recipient of a content-only email", () => {
    const plan = planRun(email, { body: { subject: "Forecast", text: "Sunny" } }, owner);
    expect(plan).toMatchObject({ ok: true, isSend: true, recipient: "owner@example.com" });
    expect(plan.ok && plan.price.title).toBe("Estimated price: $0.001 for 1 email");
    expect(planRun(fixture("i-agentmail-create-inbox"), {}, owner)).toMatchObject({
      ok: false,
      title: "Use Email Setup",
    });
  });
});

describe("pending runs", () => {
  const pending = receipt({ status: "RUNNING", reportedCostMicros: 0 });

  it("shows Pending and never a charge number", () => {
    expect(receiptCost(pending)).toBe("Pending");
    expect(chargeToast(pending)).not.toMatch(/\$/);
    expect(chargeToast(receipt())).toBe("Charged $0.00095");
    expect(chargeToast(receipt({ reportedCostMicros: null }))).toBe("Done · Monid did not report a charge");
  });

  it("counts pending runs apart from charges", () => {
    expect(daySubtitle([receipt(), pending])).toBe("2 runs · $0.00095 charged · 1 pending");
  });
});

describe("agent errors", () => {
  it("shows the NO_LLM setup screen when no provider can start", () => {
    let thrown: unknown;
    try {
      pickProvider({ llmProvider: "openai" }, false);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(NoLLMError);
    const event = agentErrorEvent(thrown);
    expect(event.code).toBe("NO_LLM");
    expect(errorAction(event.code)).toBe("preferences");
    expect(errorTitle(event.code)).toBe("Choose an AI provider");
  });

  it("gives each typed error one clear action", () => {
    expect(errorAction("AUTH")).toBe("preferences");
    for (const code of ["RATE_LIMITED", "PROVIDER_DOWN", "MALFORMED_OUTPUT"]) {
      expect(errorAction(code)).toBe("retry");
      expect(errorTitle(code)).not.toBe("Could not finish this request");
    }
    expect(errorAction("OWNER_EMAIL_SETUP")).toBe("email");
    expect(errorAction("OWNER_IMESSAGE_SETUP")).toBe("imessage");
    expect(errorAction("NO_FUNDS")).toBe("wallet");
  });
});
