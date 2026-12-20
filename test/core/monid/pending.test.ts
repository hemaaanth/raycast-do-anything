import { expect, it, vi } from "vitest";
import { Ledger, SpendGuard } from "../../../src/core/ledger";
import { MonidClient, createQueryRunner } from "../../../src/core/monid";
import { MemoryKV } from "../../../src/core/storage";
import weather from "../fixtures/i-weather.json";
import finished from "../fixtures/r0-photon-platforms-list.json";
import polled from "../fixtures/get-weather-charge.json";

const query = { tool: weather.provider + weather.endpoint, args: { body: { place: "London" } } };
const pin = { id: "saved", query, maxCostMicros: 950, dailyCapMicros: 1000 };
const { runId } = finished;
const pending = { runId, status: "RUNNING" };
const done = { ...finished, provider: weather.provider, endpoint: weather.endpoint, ...polled };
async function timedOut() {
  const kv = new MemoryKV();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(weather))
    .mockResolvedValueOnce(Response.json(pending, { status: 202, headers: { "Retry-After": "0" } }))
    .mockResolvedValueOnce(Response.json(pending, { headers: { "Retry-After": "60" } }));
  const client = new MonidClient({ apiKey: "fixture", fetch });
  const runner = createQueryRunner({ kv, client, pin, dailyCapMicros: 1000 });
  await expect(runner(query, { mode: "widget-refresh" })).rejects.toMatchObject({
    code: "TIMEOUT",
    runId,
    receipt: { runId, status: "RUNNING", reportedCostMicros: null, costSource: null },
  });
  expect(fetch).toHaveBeenCalledTimes(3);
  return { kv, client, fetch, runner };
}

it("keeps a timed-out run pending, counts the hold once and settles on a later launch", async () => {
  const { kv, client, fetch } = await timedOut();
  const ledger = new Ledger(kv);
  expect(await ledger.list()).toMatchObject([{ runId, status: "RUNNING", pinId: pin.id, reportedCostMicros: null }]);
  expect(await ledger.reservedToday(pin.id)).toBe(950);
  const guard = new SpendGuard(kv, 1000);
  const another = { mode: "interactive" as const, id: "another", fingerprint: "different", maxCostMicros: 50 };
  await guard.check(another);
  await expect(guard.check({ ...another, id: "too much", maxCostMicros: 1 })).rejects.toThrow(/daily/);
  fetch.mockResolvedValueOnce(Response.json(done));
  const later = new Ledger(kv, client);
  const [receipts, total] = await Promise.all([later.list(), later.totalToday()]);
  expect(total).toBe(950);
  expect(receipts).toMatchObject([
    { runId, status: "COMPLETED", costSource: "cost", reportedCostMicros: 950, pinId: pin.id },
  ]);
  expect(await later.reservedToday(pin.id)).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(fetch.mock.calls.at(-1)?.[0]).toMatch(new RegExp("/runs/" + runId + "$"));
  expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("GET");
});
it("never reconciles previews, preserves failed lookups and rechecks before the next live query", async () => {
  const { kv, client, fetch, runner } = await timedOut();
  await expect(runner(query, { mode: "preview" })).rejects.toThrow(/No saved/);
  expect(fetch).toHaveBeenCalledTimes(3);
  fetch.mockRejectedValueOnce(new Error("offline"));
  expect(await new Ledger(kv, client).list()).toMatchObject([{ status: "RUNNING" }]);
  fetch
    .mockResolvedValueOnce(Response.json({ ...done, billing: finished.billing }))
    .mockResolvedValueOnce(Response.json(weather));
  const next = createQueryRunner({ kv, client, dailyCapMicros: 1000 });
  await expect(next(query, { mode: "interactive" })).rejects.toThrow(/Confirm/);
  expect(await new Ledger(kv).list()).toMatchObject([
    { status: "COMPLETED", reportedCostMicros: 0, costSource: "billing.reportedCost" },
  ]);
  expect(await new Ledger(kv).reservedToday(pin.id)).toBe(0);
});

it("tracks a pin's reserved maximum separately from the charges Monid reported", async () => {
  const { refreshPin } = await import("../../../src/pins/refresh");
  const { PinStore } = await import("../../../src/pins/store");
  const { kv } = await timedOut();
  const now = Date.now();
  const tool = await new MonidClient({ apiKey: "fixture", fetch: async () => Response.json(weather) }).inspect(
    weather.provider,
    weather.endpoint,
  );
  await new PinStore(kv).savePin(1, {
    id: pin.id,
    title: "Forecast",
    tools: [tool],
    createdAt: now,
    intervalSeconds: 900,
    programText: `q = Query("${query.tool}", {body:{place:"London"}}, {})
root = List("Weather", [Item(q.label)], [], Tile("Status", [Entry(q.label)]))`,
    paid: { perRefreshMaxMicros: 950, dailyCapMicros: 1000, approvedAt: now },
    last: {
      fetchedAt: now,
      spec: { kind: "Status", items: [{ id: "day", title: "Forecast" }], replay: false, isLoading: false },
      receipts: [],
    },
  });
  const makeQueryRunner = vi.fn();
  const result = await refreshPin(1, { kv, mode: "preview", now: () => now, makeQueryRunner });
  expect(result.spend).toEqual({ reservedMicros: 950, reportedMicros: null, hasUnreported: true });
  expect(makeQueryRunner).not.toHaveBeenCalled();
});
