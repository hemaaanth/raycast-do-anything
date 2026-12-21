// The owner asked for native Raycast structure, not facts glued together with dots.
// One fact per slot: a second fact goes to its own accessory or is dropped.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Receipt } from "../../src/core/contracts";
import { examples } from "../../src/ui/ask";
import { daySubtitle, receiptTotal } from "../../src/ui/receipts";
import { initialSession, sessionReducer, type SessionState } from "../../src/ui/session";
import { batchHeading, batchRunTitle, plainDetail, workingRows } from "../../src/ui/tools";
import type { AgentEvent } from "../../src/agent/types";
import { followUpSuggestions, threadTurns } from "../../src/ui/followUp";
import { FollowUpList } from "../../src/ui/FollowUpView";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  return {
    List: component("List", {
      Item: component("Item", { Detail: component("ItemDetail") }),
      Section: component("Section"),
      EmptyView: component("EmptyView"),
    }),
    Icon: new Proxy({}, { get: (_, key) => String(key) }),
    Color: new Proxy({}, { get: (_, key) => String(key) }),
    Detail: component("Detail"),
    Keyboard: { Shortcut: { Common: { Copy: { modifiers: ["cmd", "shift"], key: "c" } } } },
    ActionPanel: component("Actions"),
    Action: component("Action", { CopyToClipboard: component("Copy"), Push: component("Push") }),
  };
});

const dot = "·";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

function step(event: Partial<AgentEvent> & { id: string; label: string }): AgentEvent {
  return { type: "step", kind: "inspect", status: "done", ...event } as AgentEvent;
}

function session(events: AgentEvent[], extra: Partial<SessionState> = {}): SessionState {
  const state = events.reduce((s, event) => sessionReducer(s, { type: "event", event }), initialSession);
  return { ...state, ...extra };
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

describe("no middle dot on any screen", () => {
  it("no UI source file draws a middle dot", () => {
    const sources = [...files("src/ui"), "src/do-anything.tsx", "src/receipts.tsx"];
    const offenders = sources.filter((path) => readFileSync(path, "utf8").includes(dot));
    expect(offenders).toEqual([]);
  });

  it("Working rows drop the dots the agent puts in step details", () => {
    const state = session([
      step({
        id: "i1",
        label: "Price: $0.02 per call",
        detail: "hunterio/companies/find",
        tool: "hunterio/companies/find",
      }),
      step({
        id: "i2",
        label: `Estimated price, billed per result ${dot} $0.001`,
        detail: "serpapi/google-news",
        tool: "serpapi/google-news",
      }),
      step({ id: "a1", label: "Adjusting plan", detail: `serpapi/google-news ${dot} Missing field query.` }),
      step({ id: "d1", kind: "discover", label: "Found 3 tools", detail: "crunchbase/funding-rounds" }),
    ]);
    const rows = workingRows(state);
    expect(strings(rows).filter((text) => text.includes(dot))).toEqual([]);
    expect(rows[0]).toMatchObject({ title: "Find Companies", subtitle: "Hunter", note: "$0.02 per call" });
    expect(rows[1]).toMatchObject({ subtitle: "SerpApi", note: "about $0.001 per result" });
    expect(rows[2]).toMatchObject({ title: "Adjusting plan", subtitle: "Missing field query." });
    expect(rows[3].subtitle).toBe("Crunchbase");
  });

  it("totals, headings and starters carry one fact per slot", () => {
    const receipt = (over: Partial<Receipt>) =>
      ({ runId: "r", source: "live", status: "COMPLETED", reportedCostMicros: 5500, ...over }) as Receipt;
    const texts = [
      ...strings(batchHeading(3, 79900, false)),
      batchRunTitle(3, 79900, true),
      receiptTotal([receipt({}), receipt({ runId: "r2", source: "replay" })]).value,
      daySubtitle([receipt({}), receipt({ runId: "r2", reportedCostMicros: null })]),
      ...strings(examples),
    ];
    expect(texts.filter((text) => /[·|]|\s—\s/.test(text))).toEqual([]);
    expect(batchHeading(3, 79900, false)).toEqual({ title: "3 Tools", subtitle: "Total $0.0799" });
  });

  it("keeps the reason when a detail joins tool ids and a reason", () => {
    expect(plainDetail(`a/b, c/d ${dot} Check the tool input.`)).toBe("Check the tool input.");
    expect(plainDetail("Checking 2 reads against 3 searches.")).toBe("Checking 2 reads against 3 searches.");
    expect(plainDetail(undefined)).toBeUndefined();
  });
});

describe("a repaired screen draft is not an error", () => {
  const failed = step({ id: "r1", kind: "render", status: "failed", label: "Screen validation failed" });

  it("reads as a done 'Adjusted screen' row when a later step exists", () => {
    const later = step({ id: "r2", kind: "render", status: "active", label: "Building screen" });
    const [row] = workingRows(session([failed, later]));
    expect(row).toMatchObject({
      title: "Adjusted screen",
      icon: "ArrowClockwise",
      tint: "SecondaryText",
      active: false,
    });
  });

  it("reads as adjusted when the run ended well with a screen", () => {
    const program = { type: "program", at: 1 } as unknown as SessionState["program"];
    const [row] = workingRows(session([failed], { done: true, program }));
    expect(row).toMatchObject({ title: "Adjusted screen", icon: "ArrowClockwise" });
  });

  it("stays red when only a non-render step follows, or the run ended without a screen", () => {
    const other = step({ id: "a1", label: "Adjusting plan" });
    expect(workingRows(session([failed, other]))[0]).toMatchObject({ icon: "XMarkCircle", tint: "Red" });
    expect(workingRows(session([failed], { done: true }))[0]).toMatchObject({ icon: "XMarkCircle", tint: "Red" });
  });

  it("stays a red error when it was the final failure", () => {
    const [row] = workingRows(session([failed]));
    expect(row).toMatchObject({ title: "Screen validation failed", icon: "XMarkCircle", tint: "Red" });
  });
});

describe("the Follow-Up screen has one fact per slot", () => {
  it("draws no dot or bar join in any row, section or detail", () => {
    const root = {
      type: "element",
      typeName: "Detail",
      props: {
        title: "Example Co",
        items: [{ type: "element", typeName: "Meta", props: { title: "Stage", value: "Seed" } }],
        actions: [{ type: "element", typeName: "FollowUp", props: { text: "Who are the founders?" } }],
      },
    } as never;
    const tree = FollowUpList({
      title: "Example Co",
      markdown: "# Example Co\n\n- **Stage:** Seed",
      suggestions: followUpSuggestions(root, "owner"),
      turns: threadTurns([], "tell me about example co", "Example Co"),
      text: "founders",
      onTextChange: () => undefined,
      onSubmit: () => undefined,
    });
    const shown = strings(tree).join("\n");
    expect(shown).toContain("Who are the founders?");
    expect(shown).not.toContain(dot);
    expect(shown).not.toMatch(/ \| | \u2014 /);
  });
});
