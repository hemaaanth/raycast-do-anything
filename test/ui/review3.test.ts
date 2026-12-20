// Regression tests for the third independent review of the Raycast screens.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../src/agent/types";
import type { ToolDescriptor } from "../../src/core/contracts";
import type { WidgetSpec } from "../../src/render/spec";
import { InboxPendingError } from "../../src/core/monid/agentmail";
import { howToPin, plainTextBlock } from "../../src/ui/ask";
import { confirmMarkdown } from "../../src/ui/ConfirmView";
import { inboxPendingCopy, inboxPlan, inboxSetupTitle, isInboxPending } from "../../src/ui/email";
import { dailyLimitCopy, errorAction, errorMessage, errorTitle, overDailyLimit } from "../../src/ui/errors";
import { ownerSetupCopy } from "../../src/ui/OwnerSetupView";
import { firstEmptySlot, snapshotRows } from "../../src/ui/pinPlan";
import { askFields, initialSession, sessionReducer, sessionView, type SessionState } from "../../src/ui/session";
import { chargeToast, isEmailSend, priceBlock, priceFor, resultNoun } from "../../src/ui/wording";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../core/fixtures/${name}.json`, import.meta.url), "utf8")) as ToolDescriptor;
const run = (...events: AgentEvent[]) =>
  events.reduce<SessionState>((state, event) => sessionReducer(state, { type: "event", event }), initialSession);
const confirmEvent = {
  type: "confirm_needed",
  id: "c1",
  tool: fixture("i-weather"),
  input: {},
  classification: { kind: "exact", amountMicros: 950 },
  maxCostMicros: 950,
  isSend: false,
  idempotencyKey: "k",
} as unknown as AgentEvent;
const askEvent = { type: "ask_user", id: "a1", question: "Which city?", fields: [{ id: "city", label: "City" }] };

describe("review 3", () => {
  it("1. offers no Replay provider in Raycast", () => {
    const manifest = JSON.parse(read("package.json")) as {
      preferences: { name: string; data?: { value: string }[] }[];
    };
    const provider = manifest.preferences.find((p) => p.name === "llmProvider");
    expect(provider?.data?.map((d) => d.value)).not.toContain("replay");
    expect(read("src/ui/SetupView.tsx")).not.toMatch(/replay/i);
  });

  it("2. an error or done wins over an undecided confirm or ask", () => {
    const error = { type: "error", code: "PROVIDER_DOWN", message: "Down." } as AgentEvent;
    expect(sessionView(run(confirmEvent, error)).screen).toBe("error");
    expect(sessionView(run(askEvent as unknown as AgentEvent, error)).screen).toBe("error");
    expect(sessionView(run(confirmEvent, { type: "done" } as AgentEvent)).screen).not.toBe("confirm");
    expect(sessionView(run(askEvent as unknown as AgentEvent, { type: "done" } as AgentEvent)).screen).not.toBe("ask");
  });

  it("3. shows a long email body in full as a quote block, with its line breaks", () => {
    const body = "Hi,\n\n" + "Here is the full summary. ".repeat(30) + "\n- last line";
    const md = confirmMarkdown({
      tool: fixture("i-agentmail-send"),
      input: { body: { to: "owner@example.com", subject: "Weekly", text: body } },
      isSend: true,
      recipient: "owner@example.com",
      running: false,
      price: {
        kind: "exact",
        title: "Exact price: $0.001",
        short: "$0.001",
        detail: "",
        confirmTitle: "",
        maxCostMicros: 1000,
      },
    } as never);
    expect(md).toContain("### Text");
    expect(md).toContain("> Hi,\n>\n> Here is the full summary.");
    expect(md).toContain("> \\- last line");
    expect(md.match(/Here is the full summary\./g)).toHaveLength(30);
  });

  it("4. stops before Confirm when today's spend plus this run passes the limit", () => {
    expect(overDailyLimit(1_500_000, 600_000, 2_000_000)).toBe(true);
    expect(overDailyLimit(1_500_000, 500_000, 2_000_000)).toBe(false);
    expect(dailyLimitCopy(1_500_000, 2_000_000)).toBe(
      "You have used $1.50 of $2.00 today. Raise the limit in preferences or try tomorrow.",
    );
    expect(errorTitle("DAILY_LIMIT")).toBe("Daily Spend Limit Reached");
    expect(errorAction("DAILY_LIMIT")).toBe("preferences");
  });

  it("5. pins to the first empty slot", () => {
    expect(firstEmptySlot({})).toBe(1);
    expect(firstEmptySlot({ 1: "Weather" })).toBe(2);
    expect(firstEmptySlot({ 1: "Weather", 2: "Stocks" })).toBe(3);
    expect(firstEmptySlot({ 1: "Weather", 2: "Stocks", 3: "News" })).toBe(1);
  });

  it("6. labels a Replay toast and says nothing was charged now", () => {
    expect(chargeToast({ source: "replay", status: "succeeded", reportedCostMicros: 50_000 } as never)).toBe(
      "Replay · Recorded charge $0.05. Nothing was charged now.",
    );
  });

  it("7. turns iMessage state codes into plain steps", () => {
    expect(errorMessage("OWNER_IMESSAGE_SETUP", "iMessage waiting_for_owner_text +14155550123")).toBe(
      "Text +14155550123 once from your iPhone, then try again.",
    );
    expect(errorMessage("OWNER_IMESSAGE_SETUP", "iMessage needs_assignment")).not.toMatch(/needs_assignment/);
    expect(errorMessage("OWNER_IMESSAGE_SETUP", "iMessage needs_owner_handle")).not.toMatch(/needs_owner_handle/);
  });

  it("8. tells the owner to send one text, then press Check Again", () => {
    const copy = ownerSetupCopy({ state: "waiting_for_owner_text", assignedPhoneNumber: "+14155550123" });
    expect(copy.description).toBe("Send any message once. Then press Check Again.");
  });

  it("9. never asks for a recipient", () => {
    const { shown, droppedRecipient } = askFields([
      { id: "to", label: "To" },
      { id: "cc", label: "Cc" },
      { id: "phone_number", label: "Phone" },
      { id: "subject", label: "Subject" },
    ] as never);
    expect(shown.map((f) => f.id)).toEqual(["subject"]);
    expect(droppedRecipient).toBe(true);
    expect(askFields([{ id: "city", label: "City" }] as never).droppedRecipient).toBe(false);
  });

  it("10. explains how to pin with the real shortcut", () => {
    expect(howToPin).toBe("Ask something, then press ⌘⇧P on the answer.");
  });

  it("11. shows a saved pin snapshot without running anything", () => {
    const spec = {
      kind: "tiles",
      items: [
        { id: "a", title: "Rain", fraction: 0.42 },
        { id: "b", title: "Temp", value: "18°C" },
        { id: "c", title: "BTC", points: [1, 2, 3] },
      ],
    } as unknown as WidgetSpec;
    expect(snapshotRows(spec).map((r) => [r.title, r.value])).toEqual([
      ["Rain", "42%"],
      ["Temp", "18°C"],
      ["BTC", "Latest 3"],
    ]);
  });

  it("12. has no unreachable declined screen", () => {
    let state = run(confirmEvent);
    state = sessionReducer(state, { type: "decide", id: "c1", approved: false });
    state = sessionReducer(state, { type: "event", event: { type: "done" } as AgentEvent });
    expect(sessionView(state).screen).not.toBe("declined");
    expect(read("src/receipts.tsx")).toContain("Ask Do Anything");
  });

  it("13. does not keep the raw program draft", () => {
    const state = run({ type: "program_delta", text: "root = Stack([])" } as unknown as AgentEvent);
    expect(state).not.toHaveProperty("draft");
  });

  it("14. shows the full selection as plain text, even with backticks", () => {
    const block = plainTextBlock("a ``` b\n# not a heading");
    expect(block.startsWith("````text\n")).toBe(true);
    expect(block).toContain("a ``` b\n# not a heading");
    expect(block.endsWith("\n````")).toBe(true);
  });

  it("says 1 email, never 1 results", () => {
    const email = fixture("i-agentmail-send");
    const price = priceFor(email.price, 1, resultNoun(email));
    expect(price.title).toBe("Estimated price: $0.001 for 1 email");
    expect(price.title).not.toMatch(/1 results/);
  });

  it("treats an INBOX_PENDING error as the pending inbox state", () => {
    expect(isInboxPending(new InboxPendingError())).toBe(true);
    expect(isInboxPending(new Error("other"))).toBe(false);
    expect(inboxPendingCopy).toBe("Inbox creation is still pending. Check again in a moment.");
  });
});

describe("review 3, cycle 2", () => {
  it("A. words an estimate as an estimate, never as a cap", () => {
    const email = fixture("i-agentmail-send");
    const send = priceFor(email.price, 1, resultNoun(email), isEmailSend(email));
    expect(send).toMatchObject({
      kind: "estimate",
      title: "Estimated price: $0.001 for 1 email",
      short: "$0.001 for 1 email",
      detail: "Monid bills per result and reports the final charge. The estimate is not a hard limit.",
      confirmTitle: "Send Email (est. $0.001)",
    });
    const one = priceBlock({ kind: "estimate", unitPriceMicros: 1000 }, 1);
    expect(one.title).toBe("Estimated price: $0.001 for 1 result");
    const many = priceBlock({ kind: "estimate", unitPriceMicros: 1000 }, 25);
    expect(many.title).toBe("Estimated price: $0.025 for 25 results");
    expect(many.kind === "estimate" && many.confirmTitle).toBe("Confirm and Run (est. $0.025)");
    for (const block of [send, one, many])
      expect(JSON.stringify(block)).not.toMatch(/up to|capped|billed per result\./i);
    const exact = priceBlock({ kind: "exact", amountMicros: 950 });
    expect(exact.title).toBe("Exact price: $0.00095");
    expect(exact.kind === "exact" && exact.confirmTitle).toBe("Confirm and Run ($0.00095)");
    expect(isEmailSend(fixture("i-weather"))).toBe(false);
  });

  it("B. gives the ready email screen Done and Ask Do Anything", () => {
    const view = read("src/ui/OwnerEmailSetupView.tsx");
    expect(view).toContain('title="Done"');
    expect(view).toContain('title="Ask Do Anything"');
  });

  it("C. keeps the same state object for program text", () => {
    const state = run(confirmEvent);
    const next = sessionReducer(state, {
      type: "event",
      event: { type: "program_delta", text: "root = " } as unknown as AgentEvent,
    });
    expect(next).toBe(state);
  });

  it("D. names the inbox step and its price from Monid", () => {
    const plan = inboxPlan({ status: "needs_inbox", price: { kind: "exact", amountMicros: 1_000_000 } }, 5_000_000, 0);
    expect(plan.ok && inboxSetupTitle(plan.price)).toBe("One-Time Setup: Create Your Email Inbox ($1.00)");
    const other = inboxPlan({ status: "needs_inbox", price: { kind: "exact", amountMicros: 2_500_000 } }, 5_000_000, 0);
    expect(other.ok && inboxSetupTitle(other.price)).toBe("One-Time Setup: Create Your Email Inbox ($2.50)");
  });
});
