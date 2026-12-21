import { expect, it } from "vitest";
import { Ledger, SpendGuard } from "../../../src/core/ledger";
import { ScriptContext } from "../../../src/core/monid/script";
import { MonidClient } from "../../../src/core/monid";
import { MemoryKV } from "../../../src/core/storage";
import surf from "../../agent/fixtures/i-surf.json";
import search from "../../agent/fixtures/r-surf-search-web.json";

async function setup() {
  const client = new MonidClient({ apiKey: "fixture", fetch: async () => Response.json(surf) });
  const tool = await client.inspect(surf.provider, surf.endpoint);
  const kv = new MemoryKV();
  const controller = new AbortController();
  const ctx = new ScriptContext([{ tool, maxCalls: 2, idempotencyKey: "first" }], controller.signal);
  const request = {
    mode: "interactive" as const,
    id: "first",
    fingerprint: "query-one",
    maxCostMicros: search.receipt.maxCostMicros,
  };
  return {
    ctx,
    kv,
    controller,
    tool,
    request,
    ledger: new Ledger(kv),
    name: tool.provider + tool.endpoint,
    cap: 2 * request.maxCostMicros,
  };
}

it("only binds an issued slot with the approved tool, amount and ledger", async () => {
  const { ctx, kv, tool, request, ledger, name, cap } = await setup();
  await expect(ctx.reserve(kv, cap, tool, request)).rejects.toThrow(/approved/);
  expect(ctx.take(name)).toBe(request.id);
  await expect(ctx.reserve(kv, cap, { ...tool, endpoint: "/other" }, request)).rejects.toThrow(/approved/);
  await expect(ctx.reserve(kv, cap, tool, { ...request, maxCostMicros: 0 })).rejects.toThrow(/approved/);
  expect(await ledger.committedToday()).toBe(0);
  const hold = await ctx.reserve(kv, cap, tool, request);
  expect(hold.fingerprint).toBe(request.fingerprint);
  expect(await ledger.committedToday()).toBe(cap);
  await expect(ctx.reserve(kv, cap, tool, { ...request, fingerprint: "different" })).rejects.toThrow(/expired/);
  ctx.dispatch(request.id);
  expect(() => ctx.dispatch(request.id)).toThrow(/already/);
  const second = { ...request, id: ctx.take(name) };
  await expect(ctx.reserve(new MemoryKV(), cap, tool, second)).rejects.toThrow(/reservation/);
  await expect(ctx.reserve(kv, cap + 1, tool, second)).rejects.toThrow(/reservation/);
  await ctx.release();
  expect(await ledger.committedToday()).toBe(request.maxCostMicros);
  await new SpendGuard(kv, cap).settle(hold);
  expect(await ledger.committedToday()).toBe(0);
});

it("releases even the bound slot if the deadline expires before dispatch", async () => {
  const { ctx, kv, controller, tool, request, ledger, name, cap } = await setup();
  ctx.take(name);
  await ctx.reserve(kv, cap, tool, request);
  controller.abort();
  expect(() => ctx.dispatch(request.id)).toThrow();
  await ctx.release();
  expect(await ledger.committedToday()).toBe(0);
});
