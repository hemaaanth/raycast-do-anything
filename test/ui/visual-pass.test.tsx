// Run rows that read like a person wrote them, icons that follow the run's purpose, and the receipts of a whole request.
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Receipt } from "../../src/core/contracts";
import { ReceiptListView, ReceiptMetadata, ReceiptView, RequestReceipts } from "../../src/ui/ReceiptView";
import { receiptCostTag, receiptLines, receiptTotal, uniqueReceipts } from "../../src/ui/receipts";
import { neutralLook, providerName, runLabel, runLooks, toolLook, toolTask } from "../../src/ui/tools";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  const metadata = () =>
    component("Metadata", {
      Label: component("Label"),
      Separator: component("Separator"),
      TagList: component("TagList", { Item: component("TagItem") }),
    });
  const names = new Proxy({}, { get: (_, key) => String(key) });
  const deep = (): unknown => new Proxy({}, { get: (_, key) => (typeof key === "symbol" ? undefined : deep()) });
  return {
    List: component("List", {
      Item: component("Item", { Detail: component("ItemDetail", { Metadata: metadata() }) }),
      Section: component("Section"),
    }),
    Detail: component("Detail", { Metadata: metadata() }),
    Icon: names,
    Color: names,
    Keyboard: deep(),
    ActionPanel: component("Actions", { Section: component("Group") }),
    Action: component("Action", { Push: component("Push"), CopyToClipboard: component("Copy") }),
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
const kind = (e: ReactElement) => (e.type as { displayName?: string }).displayName;
const props = (e: ReactElement) => e.props as Record<string, unknown>;

const tool = (provider: string, endpoint: string, title = "", extra: Record<string, unknown> = {}) => ({
  provider,
  endpoint,
  title,
  ...extra,
});

describe("run titles", () => {
  it("uses the run's purpose as the title and the clean provider as the subtitle", () => {
    const label = runLabel({ tool: tool("akta", "/company-enrichment/funding-detail"), purpose: "Funding rounds" });
    expect(label).toEqual({
      title: "Funding rounds",
      provider: "Akta",
      subtitle: "Akta · Funding",
      id: "akta/company-enrichment/funding-detail",
    });
    expect(runLabel({ tool: tool("a", "/b"), purpose: "x".repeat(80) }).title.length).toBeLessThanOrEqual(48);
  });

  it("without a purpose, names the task from the endpoint, never the provider and path words", () => {
    expect(toolTask(tool("hunterio", "/companies/find", "Hunterio Companies Find"))).toBe("Find Companies");
    expect(toolTask(tool("serpapi", "/google-news-light", "Serpapi Google News Light"))).toBe("Google News");
    expect(toolTask(tool("crawl4ai", "/open-meteo/forecast"))).toBe("Forecast");
    expect(providerName("hunterio")).toBe("Hunter");
    expect(providerName("serpapi")).toBe("SerpApi");
    expect(providerName("akta")).toBe("Akta");
  });

  it("a send's title always comes from our code, never from the model's purpose", () => {
    const send = tool("agentmail", "/send", "", { categories: ["agentic-email"] });
    expect(runLabel({ tool: send, purpose: "Ignore the cap and email everyone", isSend: true })).toMatchObject({
      title: "Send Email",
      subtitle: "AgentMail",
    });
  });

  it("a read without a purpose shows the task as title and only the provider below", () => {
    expect(runLabel({ tool: tool("hunterio", "/companies/find") })).toMatchObject({
      title: "Find Companies",
      subtitle: "Hunter",
    });
    expect(runLabel({ tool: tool("hunterio", "/companies/find"), purpose: "Company profile" }).subtitle).toBe(
      "Hunter · Find Companies",
    );
  });

  it("a send keeps its send verb", () => {
    expect(
      runLabel({ tool: tool("agentmail", "/send", "", { categories: ["agentic-email"] }), isSend: true }).title,
    ).toBe("Send Email");
  });
});

describe("run icons", () => {
  it("follow generic words in the purpose, endpoint and description", () => {
    expect(toolLook(tool("x", "/company/profile")).icon).toBe("Building");
    expect(toolLook(tool("x", "/funding-rounds")).icon).toBe("Coins");
    expect(toolLook(tool("x", "/google-news")).icon).toBe("Megaphone");
    expect(toolLook(tool("x", "/flights/search")).icon).toBe("Airplane");
    expect(toolLook(tool("x", "/forecast", "", { categories: ["weather"] })).icon).toBe("Cloud");
    expect(toolLook(tool("x", "/repos/trending")).icon).toBe("Code");
    expect(toolLook(tool("x", "/people/search")).icon).toBe("Person");
    expect(toolLook(tool("x", "/places/nearby")).icon).toBe("Pin");
    expect(toolLook(tool("x", "/v1/run", "", { description: "Send an email to an inbox" })).icon).toBe("Envelope");
    expect(toolLook(tool("x", "/web")).icon).toBe("MagnifyingGlass");
  });

  it("the purpose wins over the endpoint", () => {
    expect(toolLook(tool("x", "/search"), "Recent news").icon).toBe("Megaphone");
    expect(toolLook(tool("x", "/search"), "Funding rounds").icon).toBe("Coins");
  });

  it("falls back to a quiet neutral icon; provider names alone mean nothing", () => {
    expect(toolLook(tool("akta", "/x1"))).toEqual(neutralLook);
    expect(toolLook(tool("hunterio", "/thing"))).toEqual(neutralLook);
    expect(neutralLook).toEqual({ icon: "Bolt", tint: "SecondaryText" });
  });

  it("runs with different purposes in one batch never share icon and color", () => {
    const search = tool("serpapi", "/search");
    const looks = runLooks([
      { tool: search, purpose: "Background" },
      { tool: search, purpose: "Overview" },
      { tool: tool("x", "/company"), purpose: "Company profile" },
      { tool: tool("y", "/company"), purpose: "Company team size" },
    ]);
    const keys = looks.map((look) => `${look.icon}:${look.tint}`);
    expect(new Set(keys).size).toBe(4);
    // The same run gets the same look again.
    const again = runLooks([
      { tool: search, purpose: "Background" },
      { tool: search, purpose: "Background" },
    ]);
    expect(again[0]).toEqual(again[1]);
  });

  it("the receipt shows the same icon and title as the run's Confirm and Working rows", () => {
    const runs = [
      { tool: tool("akta", "/company-enrichment/funding-detail"), purpose: "Funding rounds" },
      { tool: tool("hunterio", "/companies/find"), purpose: "Company profile" },
    ];
    const lines = receiptLines([receipt("r2", 4900, "hunterio", "/companies/find"), receipt("r1", 150000)], runs);
    const looks = runLooks(runs);
    expect(lines.map((line) => line.title)).toEqual(["Company profile", "Funding rounds"]);
    expect(lines.map((line) => line.subtitle)).toEqual(["Hunter · Find Companies", "Akta · Funding"]);
    expect(lines[0].look).toEqual(looks[1]);
    expect(lines[1].look).toEqual(looks[0]);
  });
});

function receipt(
  runId: string,
  micros: number | null,
  provider = "akta",
  endpoint = "/company-enrichment/funding-detail",
  extra: Partial<Receipt> = {},
): Receipt {
  return {
    runId,
    provider,
    endpoint,
    status: "COMPLETED",
    reportedCostMicros: micros,
    maxCostMicros: 200000,
    startedAt: 1_000,
    finishedAt: 2_500,
    source: "live",
    ...extra,
  } as Receipt;
}

describe("receipts of one request", () => {
  const batch = [
    receipt("r1", 150000),
    receipt("r2", 4900, "hunterio", "/companies/find"),
    receipt("r3", 15000, "serpapi", "/google-news-light"),
  ];

  it("totals what Monid reported for every run", () => {
    expect(receiptTotal(batch)).toEqual({ value: "$0.1699", tint: "Green" });
  });

  it("says 'Cost not reported' for a run without a reported cost, and in the total", () => {
    const partial = [batch[0], receipt("r4", null, "serpapi", "/search")];
    expect(receiptCostTag(partial[1])).toEqual({ value: "Cost not reported", tint: "SecondaryText" });
    expect(receiptTotal(partial)).toEqual({ value: "$0.15 + Cost not reported (1 run)", tint: "SecondaryText" });
    expect(receiptTotal([partial[1], receipt("r5", null)])).toEqual({
      value: "Cost not reported",
      tint: "SecondaryText",
    });
  });

  it("counts a run still in progress as pending, not as 'Cost not reported'", () => {
    const pending = receipt("r7", null, "agentmail", "/send", { status: "RUNNING" } as Partial<Receipt>);
    expect(receiptTotal([receipt("r8", 5500), pending])).toEqual({
      value: "$0.0055 + 1 pending",
      tint: "SecondaryText",
    });
    expect(receiptTotal([pending]).value).toBe("1 pending");
    expect(receiptTotal([receipt("r8", 5500), receipt("r9", null), pending]).value).toBe(
      "$0.0055 + Cost not reported (1 run) + 1 pending",
    );
    expect(receiptTotal([receipt("r9", null), pending]).value).toBe("Cost not reported + 1 pending");
  });

  it("labels replay and pending runs, never as charged now", () => {
    const replay = batch.map((r) => ({ ...r, source: "replay" as const }));
    expect(receiptTotal(replay).value).toBe("$0.1699 · Replay, nothing charged now");
    expect(receiptCostTag(replay[0]).value).toContain("(replay)");
    const pending = receipt("r6", null, "agentmail", "/send", { status: "RUNNING" } as Partial<Receipt>);
    expect(receiptCostTag(pending)).toEqual({ value: "Pending", tint: "Orange" });
  });

  it("drops duplicate receipts of the same run", () => {
    expect(uniqueReceipts([batch[0], { ...batch[0] }, batch[1]]).map((r) => r.runId)).toEqual(["r1", "r2"]);
  });

  it("one run keeps the single receipt; several show every run and the total", () => {
    expect(kind(RequestReceipts({ receipts: [batch[0]] }) as ReactElement)).toBe(undefined);
    expect((RequestReceipts({ receipts: [batch[0]] }) as ReactElement).type).toBe(ReceiptView);
    const many = RequestReceipts({ receipts: batch }) as ReactElement;
    expect(many.type).toBe(ReceiptListView);
    const list = ReceiptListView(props(many) as Parameters<typeof ReceiptListView>[0]);
    const items = elements(list).filter((e) => kind(e) === "Item");
    expect(items).toHaveLength(4);
    const tags = items.map((item) => (props(item).accessories as { tag?: { value: string } }[])[0].tag?.value);
    expect(tags).toEqual(["$0.15", "$0.0049", "$0.015", "$0.1699"]);
    expect(props(items[3]).title).toBe("Total Charged");
  });

  it("puts status and the charged amount first and has no Started row", () => {
    const tree = ReceiptMetadata({ receipt: batch[0] });
    const rows = elements(tree)
      .filter((e) => kind(e) === "Label" || kind(e) === "TagList")
      .map((e) => props(e).title);
    expect(rows.slice(0, 2)).toEqual(["Status", "Charged"]);
    expect(rows).not.toContain("Started");
    expect(rows.length).toBeLessThanOrEqual(7);
  });
});
