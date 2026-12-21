import { expect, it } from "vitest";
import { replay, startAgent, type AgentEvent, type StreamRequest } from "../../src/agent";
import { Ledger, formatMicros } from "../../src/core/ledger";
import { createQueryRunner, MonidClient } from "../../src/core/monid";
import { MemoryKV } from "../../src/core/storage";
import { queryKey } from "../../src/openui";
import free from "../core/fixtures/i-photon-platforms-list.json";
import platforms from "../core/fixtures/r0-photon-platforms-list.json";
import send from "../core/fixtures/i-photon-send.json";
import create from "../core/fixtures/i-agentmail-create-inbox.json";
import tiered from "../core/fixtures/i-exa-search.json";
import estimate from "../core/fixtures/i-agentmail-send.json";
import surf from "./fixtures/i-surf.json";
import search from "./fixtures/r-surf-search-web.json";

const name = (tool: { provider: string; endpoint: string }) => tool.provider + tool.endpoint;
const list = name(free);
const lookup = name(surf);
const price = search.receipt.maxCostMicros;
const tools = [
  { tool: list, maxCalls: 1 },
  { tool: lookup, maxCalls: 3 },
];
const first = 'const list = await monid.run("' + list + '", {});';
const loop =
  'const results = []; for (const row of list.platforms.slice(0,3)) { const hit = await monid.run("' +
  lookup +
  '",{queryParams:{q:row.displayName}}); results.push(hit.data[0].title) } return results;';
const script = (body: string, limits = tools) =>
  JSON.stringify({ action: "script", purpose: "Look up each match", tools: limits }) + "\n" + body;
const render = (program: string) => '{"action":"render"}\n' + program;
const freeScreen = render('root = Detail("Platform", q.platforms[0].displayName)\nq = Query("' + list + '", {}, {})');
const answer = render(
  'root = Detail("Results", q.platforms[0].displayName, [Meta("First",a.data[0].title),Meta("Second",b.data[0].title),Meta("Third",c.data[0].title)], [Pin()], tile)\ntile = Tile("List", [Entry("First", a.data[0].title)])\n' +
    'q = Query("' +
    list +
    '", {}, {})\n' +
    platforms.output.platforms
      .slice(0, 3)
      .map((row, i) => "abc"[i] + ' = Query("' + lookup + '", {queryParams:{q:"' + row.displayName + '"}}, {})')
      .join("\n"),
);
const discover = { action: "discover", q: "find tools" };
const inspect = { action: "inspect", tools: [list, lookup] };

type Options = {
  cap?: number;
  decline?: boolean;
  cancelAfterReceipt?: boolean;
  omitRead?: string;
  priceType?: string;
  change?: "price" | "method" | "action";
  failure?: "rejected" | "unknown";
};

// Real transport, validator and ledger with offline inspect and run responses.
async function scenario(actions: (object | string)[], options: Options = {}) {
  const kv = new MemoryKV();
  const ledger = new Ledger(kv);
  const calls: StreamRequest[] = [];
  const dispatches: {
    tool: string;
    input: Record<string, unknown>;
    maxCost: number;
    key: string | null;
    committed: number;
  }[] = [];
  const events: AgentEvent[] = [];
  const catalog = [free, surf, send, create];
  let confirmed = false;
  let checkedReadonly = false;
  const client = new MonidClient({
    apiKey: "fixture",
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (String(url).endsWith("/discover/endpoints")) {
        if (body.readonly) checkedReadonly = true;
        return Response.json({
          items: body.readonly ? [free, surf].filter((t) => name(t) !== options.omitRead) : catalog,
        });
      }
      const tool = name(body);
      if (String(url).endsWith("/inspect")) {
        if (tool === lookup) {
          if (options.priceType)
            return Response.json({ ...surf, price: options.priceType === "estimate" ? estimate.price : tiered.price });
          if (confirmed && options.change === "price") return Response.json({ ...surf, price: free.price });
          if (confirmed && options.change === "method") return Response.json({ ...surf, method: "POST" });
          if (confirmed && options.change === "action") return Response.json({ ...surf, method: "DELETE" });
        }
        return Response.json(catalog.find((t) => name(t) === tool));
      }
      if (!String(url).endsWith("/run")) throw new Error("Unexpected request");
      dispatches.push({
        tool,
        input: body.input,
        maxCost: body.maxCost,
        key: new Headers(init?.headers).get("idempotency-key"),
        committed: await ledger.committedToday(),
      });
      if (tool === list) return Response.json(platforms);
      if (options.failure === "unknown") throw new Error("Lost response");
      if (options.failure === "rejected") return Response.json({}, { status: 402 });
      return Response.json({
        ...platforms,
        provider: surf.provider,
        endpoint: surf.endpoint,
        price: surf.price,
        runId: search.receipt.runId + dispatches.length,
        billing: { reportedCost: { ...platforms.billing.reportedCost, value: search.receipt.reportedCostMicros } },
        output: search.data,
      });
    },
  });
  const session = startAgent(
    { request: "Find matches for each platform" },
    {
      kv,
      monid: client,
      now: Date.now,
      preferences: {},
      makeQueryRunner: (confirmation) =>
        createQueryRunner({ kv, client, dailyCapMicros: options.cap ?? price * 6, confirmation }),
      llm: {
        async *stream(request) {
          calls.push(request);
          const next = actions.shift() ?? { action: "fail", reason: "End of script" };
          const text = typeof next === "string" ? next : JSON.stringify(next);
          yield text.slice(0, 9);
          yield text.slice(9);
        },
      },
    },
  );
  for await (const event of session.events) {
    events.push(event);
    if (event.type === "receipt" && options.cancelAfterReceipt) session.cancel();
    if (event.type === "confirm_needed") {
      expect(dispatches).toHaveLength(0);
      confirmed = !options.decline;
      session.confirm(event.id, confirmed);
    }
  }
  const last = calls.at(-1)?.messages.at(-1)?.content ?? "";
  const results = last.startsWith('{"untrusted_data"')
    ? JSON.parse(JSON.parse(last).untrusted_data).results
    : undefined;
  return {
    events,
    calls,
    dispatches,
    ledger,
    checkedReadonly,
    last,
    results,
    receipts: events.filter((e) => e.type === "receipt"),
    approvals: events.filter((e) => e.type === "confirm_needed"),
    program: events.find((e) => e.type === "program"),
    errors: events.filter((e) => e.type === "error"),
  };
}

it("approves one chain, holds the cap before the free first call, and binds four exact reads", async () => {
  const { events, calls, dispatches, ledger, checkedReadonly, results, receipts, approvals, program, errors } =
    await scenario([discover, inspect, script(first + loop), answer], { cap: price * 3 });
  expect(errors, calls.at(-1)?.messages.at(-1)?.content).toEqual([]);
  expect(checkedReadonly).toBe(true);
  expect(calls).toHaveLength(4);
  expect(approvals).toHaveLength(1);
  expect(approvals[0]).toMatchObject({
    totalMaxCostMicros: price * 3,
    runs: [
      { maxCalls: 1, maxCostMicros: 0, isSend: false },
      {
        maxCalls: 3,
        maxCostMicros: price * 3,
        classification: { kind: "exact", amountMicros: price },
        purpose: expect.stringContaining("up to 3 calls"),
      },
    ],
  });
  expect(dispatches.map((d) => d.tool)).toEqual([list, lookup, lookup, lookup]);
  expect(dispatches.map((d) => d.maxCost)).toEqual([0, ...Array(3).fill(surf.price.amount.value)]);
  expect(new Set(dispatches.map((d) => d.key)).size).toBe(4);
  expect(dispatches.slice(0, 2).map((d) => d.key)).toEqual(approvals[0].runs.map((r) => r.idempotencyKey));
  expect(dispatches.every((d) => d.committed === price * 3)).toBe(true);
  expect(await ledger.totalToday()).toBe(search.receipt.reportedCostMicros * 3);
  expect(receipts.map((e) => e.receipt.reportedCostMicros)).toEqual([
    0,
    ...Array(3).fill(search.receipt.reportedCostMicros),
  ]);
  expect(results[0].script).toEqual(Array(3).fill(search.data.data[0].title));
  for (const [i, row] of platforms.output.platforms.slice(0, 3).entries()) {
    const args = { queryParams: { q: row.displayName } };
    expect(dispatches[i + 1].input).toEqual(args);
    expect(results[i + 2]).toEqual({ completed: lookup, read: true, input: args });
    expect(program?.seed[queryKey({ tool: lookup, args })].data).toEqual(search.data);
  }
  expect(Object.keys(program!.seed)).toHaveLength(4);
  const steps = events.filter((e) => e.type === "step" && e.kind === "run");
  expect(steps).toHaveLength(8);
  expect(steps.filter((e) => e.type === "step" && e.status === "done").map((e) => e.type === "step" && e.id)).toEqual([
    "3:1",
    "3:2",
    "3:2:2",
    "3:2:3",
  ]);
  expect(steps.at(-1)).toMatchObject({
    tool: lookup,
    costMicros: search.receipt.reportedCostMicros,
    ms: expect.any(Number),
  });
  const recording = replay(events).replay!;
  expect(recording.find((e) => e.type === "confirm_needed")).toMatchObject(approvals[0]);
  expect(recording.filter((e) => e.type === "receipt")).toHaveLength(4);
  expect(calls[2].system).toContain("Use script only");
  expect(calls[2].system).not.toContain(formatMicros(price * 3));
});

it("runs an entirely free script without approval and keeps the full result for render", async () => {
  const { dispatches, approvals, program, results } = await scenario(
    [discover, inspect, script(first + "return list.platforms.length;", tools.slice(0, 1)), freeScreen],
    { cap: 0 },
  );
  expect(approvals).toHaveLength(0);
  expect(dispatches).toHaveLength(1);
  expect(results[0].script).toBe(platforms.output.platforms.length);
  expect(program?.seed[queryKey({ tool: list, args: {} })].data).toEqual(platforms.output);
});

it.each([
  { label: "uninspected", extra: name(send), reason: "Inspect this tool" },
  { label: "send", extra: name(send), reason: "BLOCKED", checked: true },
  { label: "create", extra: name(create), reason: "BLOCKED", checked: true },
  { label: "estimate", extra: lookup, reason: "exact per-call", priceType: "estimate" },
  { label: "unsupported", extra: lookup, reason: "exact per-call", priceType: "unsupported" },
  { label: "not verified as a read", extra: lookup, reason: "read-only", omitRead: lookup },
  { label: "duplicate tool", extra: list, reason: "List a tool once" },
])("refuses the whole script before approval for $label", async ({ extra, reason, checked, priceType, omitRead }) => {
  const { events, dispatches, approvals, last } = await scenario(
    [
      discover,
      checked ? { ...inspect, tools: [list, extra] } : inspect,
      script(first + "return list;", [tools[0], { tool: extra, maxCalls: 1 }]),
    ],
    { priceType, omitRead },
  );
  expect(approvals).toHaveLength(0);
  expect(dispatches).toHaveLength(0);
  expect(JSON.stringify(events) + last).toContain(reason);
});

it.each([0, -1, 1.5, 7])("refuses malformed maxCalls %s", async (maxCalls) => {
  const action = script(first + "return list;", [{ tool: list, maxCalls }]);
  const { dispatches, approvals, errors } = await scenario([discover, inspect, action, action]);
  expect(approvals).toHaveLength(0);
  expect(dispatches).toHaveLength(0);
  expect(errors[0].code).toBe("MALFORMED_OUTPUT");
});

it("charges the session limit for all declared calls even when some are unused", async () => {
  const { dispatches, errors } = await scenario([
    discover,
    inspect,
    script(first + "return list;", [{ tool: list, maxCalls: 6 }]),
    { action: "run", tool: lookup, input: { queryParams: { q: "next" } } },
  ]);
  expect(dispatches).toHaveLength(1);
  expect(errors[0].code).toBe("RUN_LIMIT");
});

it("counts a previous batch and rejects a script exceeding the remaining call count", async () => {
  const { dispatches, errors, approvals } = await scenario([
    discover,
    inspect,
    { action: "run", tool: list, input: {} },
    script("return [];", [{ tool: lookup, maxCalls: 6 }]),
  ]);
  expect(dispatches).toHaveLength(1);
  expect(approvals).toHaveLength(0);
  expect(errors[0].code).toBe("RUN_LIMIT");
});

it("dispatches nothing on decline or if the full cap cannot be reserved", async () => {
  for (const options of [{ decline: true }, { cap: price * 2 }]) {
    const { dispatches, ledger, errors, receipts } = await scenario([discover, inspect, script(first + loop)], options);
    expect(dispatches).toHaveLength(0);
    expect(receipts).toHaveLength(0);
    expect(errors[0].code).toBe(options.decline ? "DECLINED" : "DAILY_LIMIT");
    expect(await ledger.committedToday()).toBe(0);
  }
});

const one = 'await monid.run("' + lookup + '", {queryParams:{q:"first"}});';
const again = 'await monid.run("' + lookup + '", {queryParams:{q:"second"}});';
const paidScreen = render(
  'root = Detail("First", q.data[0].title)\nq = Query("' + lookup + '", {queryParams:{q:"first"}}, {})',
);

it.each([
  { body: 'throw new Error("missing field")', reason: "missing field" },
  { body: again, reason: "maxCalls", maxCalls: 1 },
  { body: first, reason: "not approved" },
  { body: 'await monid.run("' + lookup + '", {});', reason: "required" },
])("retains receipts, seed and unused budget on script error ($reason)", async ({ body, reason, maxCalls = 3 }) => {
  const { ledger, results, dispatches, program, receipts, errors } = await scenario([
    discover,
    inspect,
    script(one + body, [{ tool: lookup, maxCalls }]),
    paidScreen,
  ]);
  expect(errors).toEqual([]);
  expect(dispatches).toHaveLength(1);
  expect(await ledger.committedToday()).toBe(search.receipt.reportedCostMicros);
  expect(receipts).toHaveLength(1);
  expect(results[0].scriptError).toContain(reason);
  expect(JSON.stringify(results[1])).toContain(lookup);
  expect(Object.keys(program!.seed)).toHaveLength(1);
});

it.each(["price", "method", "action"] as const)("blocks a changed %s on the final inspect", async (change) => {
  const { ledger, dispatches, results } = await scenario([discover, inspect, script(one + "return [];", [tools[1]])], {
    change,
  });
  expect(dispatches).toHaveLength(0);
  expect(results[0].scriptError).toBeTruthy();
  expect(await ledger.committedToday()).toBe(0);
});

it.each(["rejected", "unknown"] as const)(
  "releases only unused or definitively rejected holds after a %s POST",
  async (failure) => {
    const { ledger, dispatches, results } = await scenario(
      [discover, inspect, script(one + "return [];", [tools[1]])],
      { failure },
    );
    expect(dispatches).toHaveLength(1);
    expect(results[0].scriptError).toBeTruthy();
    expect(await ledger.committedToday()).toBe(failure === "unknown" ? price : 0);
  },
);

it("keeps the script preview inside the observation budget and releases unused holds on success", async () => {
  const { ledger, program, last } = await scenario([
    discover,
    inspect,
    script(one + 'return Array(2000).fill("large result");', [tools[1]]),
    paidScreen,
  ]);
  expect(last.length).toBeLessThanOrEqual(16000);
  expect(JSON.parse(last).truncated).toBe(true);
  expect(last).toContain(lookup);
  expect(program).toBeDefined();
  expect(await ledger.committedToday()).toBe(search.receipt.reportedCostMicros);
});

it("cancels between calls, retaining one charge and releasing the rest", async () => {
  const { dispatches, ledger, receipts, errors } = await scenario(
    [discover, inspect, script(one + again + "return [];", [tools[1]])],
    { cancelAfterReceipt: true },
  );
  expect(dispatches).toHaveLength(1);
  expect(receipts).toHaveLength(1);
  expect(errors[0].code).toBe("CANCELLED");
  await expect.poll(() => ledger.committedToday()).toBe(search.receipt.reportedCostMicros);
});

it("refuses a duplicate read and never issues a second charge", async () => {
  const { dispatches, receipts, results, errors } = await scenario([
    discover,
    inspect,
    script(one + one + "return [];", [tools[1]]),
    paidScreen,
  ]);
  expect(errors).toEqual([]);
  expect(dispatches).toHaveLength(1);
  expect(receipts).toHaveLength(1);
  expect(results[0].scriptError).toContain("Duplicate");
});
