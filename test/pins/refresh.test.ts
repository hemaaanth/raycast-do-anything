import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { KV, QueryRunner, Receipt, ToolDescriptor } from "../../src/core/contracts";
import { Ledger, SpendGuard } from "../../src/core/ledger";
import { MonidClient, createQueryRunner, type PinApproval } from "../../src/core/monid";
import { FileKV, MemoryKV } from "../../src/core/storage";
import { refreshPin } from "../../src/pins/refresh";
import { paidPinMinIntervalSeconds, PinStore, type PinRecord } from "../../src/pins/store";
import weather from "../core/fixtures/i-weather.json";
import send from "../core/fixtures/i-agentmail-send.json";
import flight from "./fixtures/i-flight.json";
import forecast from "./fixtures/run-weather.json";

const now = Date.now;
const cap = Math.round(weather.price.amount.value * 1_000_000);
const config = { mode: "widget-refresh", now } as const;
const preview = { ...config, mode: "preview" } as const;

async function fromFixture(fixture: typeof flight | typeof weather | typeof send): Promise<ToolDescriptor> {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(fixture));
  return new MonidClient({ apiKey: "fixture", fetch }).inspect(fixture.provider, fixture.endpoint);
}

function saved(tool: ToolDescriptor, paid: PinRecord["paid"] = null): PinRecord {
  const q = JSON.stringify(tool.provider + tool.endpoint);
  const input = '{body: {origin: "JFK", destination: "LAX"}}';
  return {
    id: "fixture-pin",
    title: "Results",
    programText: `q = Query(${q}, ${input}, {})
duplicate = Query(${q}, ${input}, {})
root = List("Results", [Item(q.label)], [], Tile("Status", [Entry(duplicate.label)]))`,
    tools: [tool],
    createdAt: now() - 7_200_000,
    intervalSeconds: 30,
    paid,
    last: {
      fetchedAt: now() - 3_600_000,
      spec: { kind: "Status", items: [{ id: "saved", title: "Saved result" }], replay: false, isLoading: false },
      receipts: [],
    },
  };
}

const approved = (dailyCapMicros = cap) => ({ perRefreshMaxMicros: cap, dailyCapMicros, approvedAt: now() });

function receiptForPin(pin: PinRecord, reportedCostMicros: number | null): Receipt {
  const { provider, endpoint } = pin.tools[0];
  return {
    runId: "fixture-result",
    provider,
    endpoint,
    source: "live",
    status: "COMPLETED",
    reportedCostMicros,
    maxCostMicros: cap,
    startedAt: now(),
    finishedAt: now(),
    pinId: pin.id,
  };
}

function makeOptions(kv: KV) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("Unexpected Monid request"));
  const client = new MonidClient({ apiKey: "fixture", fetch });
  const makeQueryRunner = vi.fn((pin: PinApproval) => createQueryRunner({ client, kv, dailyCapMicros: 20 * cap, pin }));
  return { ...config, kv, fetch, makeQueryRunner };
}

afterEach(() => vi.useRealTimers());

it("runs each distinct free query once and persists the projected data", async () => {
  const kv = new MemoryKV();
  const store = new PinStore(kv);
  await store.savePin(1, saved(await fromFixture(flight)));
  const runner = vi.fn<QueryRunner>(async () => ({
    data: { label: "Live flight" },
    fetchedAt: now(),
    fromCache: false,
  }));
  const makeQueryRunner = vi.fn(() => runner);
  const result = await refreshPin(1, { ...config, kv, makeQueryRunner });
  expect(result.error).toBeUndefined();
  expect(runner).toHaveBeenCalledOnce();
  expect(makeQueryRunner).toHaveBeenCalledWith(expect.objectContaining({ maxCostMicros: 0, id: "fixture-pin" }));
  expect((await store.getPin(1))?.last).toEqual(result.pin?.last);
  expect(result.pin?.last?.spec.items[0].title).toBe("Live flight");
  await refreshPin(1, { ...config, kv, makeQueryRunner });
  expect(runner).toHaveBeenCalledOnce();
});

it("keeps the saved tile when a paid query has no approval", async () => {
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(weather));
  await new PinStore(kv).savePin(1, pin);
  const options = makeOptions(kv);
  const result = await refreshPin(1, options);
  expect(result.pin?.last).toEqual(pin.last);
  expect(result.error).toMatch(/approval/);
  expect(options.makeQueryRunner).not.toHaveBeenCalled();
  expect(options.fetch).not.toHaveBeenCalled();
});

it.each([config, preview])(
  "stores the approved run's receipt and totals today's reported charges in $mode",
  async (context) => {
    const kv = new MemoryKV();
    const pin = saved(await fromFixture(weather), approved());
    await new PinStore(kv).savePin(1, pin);
    const receipt = receiptForPin(pin, cap - 1);
    await new Ledger(kv).append({ ...receipt, runId: "unknown-cost", reportedCostMicros: null });
    const runner = vi.fn<QueryRunner>(async () => {
      await new Ledger(kv).append(receipt);
      return { data: { label: "Live weather" }, fetchedAt: now(), fromCache: false, receipt };
    });
    const makeQueryRunner = vi.fn(() => runner);
    const result = await refreshPin(1, { ...context, kv, makeQueryRunner });
    expect(result.error).toBeUndefined();
    expect(makeQueryRunner).toHaveBeenCalledWith(expect.objectContaining({ maxCostMicros: cap, dailyCapMicros: cap }));
    expect((await new PinStore(kv).getPin(1))?.last?.receipts).toEqual([receipt]);
    expect(result.spend).toEqual({ reportedMicros: cap - 1, hasUnreported: true });
  },
);

it("displays the recorded amount after a paid pin refresh and resets it at UTC midnight", async () => {
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(weather), approved());
  const runStart = Date.parse("2026-12-20T23:59:00Z");
  pin.last!.fetchedAt = runStart - 3_600_000;
  pin.programText = `q = Query("${forecast.provider}${forecast.endpoint}", {body: {place: "New York", days: 3}})
root = List("Forecast", [Item(q.rows[0].weather)], [], Tile("Stats", [Entry("High", q.rows[0].temp_max), Entry("Low", q.rows[0].temp_min)]))`;
  await new PinStore(kv).savePin(1, pin);
  vi.useFakeTimers({ now: runStart, toFake: ["Date"] });
  const options = makeOptions(kv);
  options.fetch.mockResolvedValueOnce(Response.json(weather)).mockResolvedValueOnce(Response.json(forecast));
  const result = await refreshPin(1, { ...options, now: Date.now });
  expect(result.error).toBeUndefined();
  expect(result.pin?.last?.spec.items.map((item) => item.title)).toEqual(["High", "Low"]);
  expect(result.pin?.last?.receipts[0]?.reportedCostMicros).toBe(cap);
  expect(await new Ledger(kv).list()).toEqual([
    expect.objectContaining({ pinId: pin.id, runId: forecast.runId, reportedCostMicros: cap }),
  ]);
  expect(result.spend).toEqual({ reportedMicros: cap, hasUnreported: false });

  vi.setSystemTime(Date.parse("2026-12-21T00:00:00Z"));
  const nextDay = await refreshPin(1, { ...options, now: Date.now });
  expect(nextDay.spend).toEqual({ reportedMicros: null, hasUnreported: false });
  expect(options.fetch).toHaveBeenCalledTimes(2);
});

it("preserves a reported zero charge alongside an outstanding reservation", async () => {
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(weather), approved());
  pin.last!.fetchedAt = now() - 60_000;
  await new PinStore(kv).savePin(1, pin);
  await new Ledger(kv).append(receiptForPin(pin, 0));
  await new SpendGuard(kv, cap).check(
    { id: "pending", fingerprint: "pending", pinId: pin.id, mode: "widget-refresh", maxCostMicros: cap },
    cap,
  );
  const options = makeOptions(kv);
  const result = await refreshPin(1, options);
  expect(result.spend).toEqual({ reportedMicros: 0, hasUnreported: true, reservedMicros: cap });
  expect(options.fetch).not.toHaveBeenCalled();
});

it("keeps the saved spec when live inspect reports a changed price", async () => {
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(weather), approved());
  await new PinStore(kv).savePin(1, pin);
  const options = makeOptions(kv);
  options.fetch.mockResolvedValueOnce(Response.json({ ...weather, price: flight.price }));
  const result = await refreshPin(1, options);
  expect(result.pin?.last?.spec).toEqual(pin.last?.spec);
  expect(result.error).toMatch(/price changed/);
  expect(options.fetch).toHaveBeenCalledOnce();
  expect(String(options.fetch.mock.calls[0][0])).toMatch(/\/inspect$/);
});

it("keeps the saved spec when the per-pin daily cap is reached", async () => {
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(weather), approved());
  await new PinStore(kv).savePin(1, pin);
  const receipt = receiptForPin(pin, cap);
  await new Ledger(kv).append(receipt);
  const options = makeOptions(kv);
  options.fetch.mockResolvedValueOnce(Response.json(weather));
  const result = await refreshPin(1, options);
  expect(result.pin?.last?.spec).toEqual(pin.last?.spec);
  expect(result.error).toMatch(/daily spending limit/);
  expect(result.spend?.reportedMicros).toBe(cap);
  expect(options.fetch).toHaveBeenCalledOnce();
  expect(String(options.fetch.mock.calls[0][0])).toMatch(/\/inspect$/);
});

it("serves an in-interval paid preview with zero Monid calls", async () => {
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(weather), approved());
  pin.last!.fetchedAt = now() - 60_000;
  const store = new PinStore(kv);
  await store.savePin(1, pin);
  const options = makeOptions(kv);
  const result = await refreshPin(1, { ...options, ...preview });
  expect((await store.getPin(1))?.intervalSeconds).toBe(paidPinMinIntervalSeconds);
  expect(result.pin?.last).toEqual(pin.last);
  expect(options.makeQueryRunner).not.toHaveBeenCalled();
  expect(options.fetch).not.toHaveBeenCalled();
});

it("blocks overlapping paid refreshes from two storage adapters", async () => {
  const dir = await mkdtemp(join(process.cwd(), "node_modules", ".pin-lock-test-"));
  try {
    const kv = new FileKV(dir);
    const pin = saved(await fromFixture(weather), approved());
    await new PinStore(kv).savePin(1, pin);
    const receipt = receiptForPin(pin, cap);
    let release = () => {};
    let runStarted = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      runStarted = resolve;
    });
    const runner = vi.fn<QueryRunner>(async () => {
      runStarted();
      await gate;
      return { data: { label: "Live weather" }, fetchedAt: now(), fromCache: false, receipt };
    });
    const options = { ...config, kv, makeQueryRunner: () => runner };
    const first = refreshPin(1, options);
    await entered;
    const overlap = await refreshPin(1, { ...options, ...preview, kv: new FileKV(dir) });
    release();
    expect(overlap.pin?.last).toEqual(pin.last);
    expect((await first).pin?.last?.receipts).toEqual([receipt]);
    expect(runner).toHaveBeenCalledOnce();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("times out a runner that ignores cancellation and keeps the last good spec", async () => {
  vi.useFakeTimers();
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(flight));
  const store = new PinStore(kv);
  await store.savePin(1, pin);
  const runner = vi.fn<QueryRunner>(() => new Promise(() => undefined));
  const result = refreshPin(1, { ...config, kv, makeQueryRunner: () => runner });
  await vi.advanceTimersByTimeAsync(25_000);
  expect((await result).error).toMatch(/timed out/);
  expect(runner).toHaveBeenCalledOnce();
  expect((await store.getPin(1))?.last).toEqual(pin.last);
});

it("refuses to save a send query", async () => {
  const kv = new MemoryKV();
  const store = new PinStore(kv);
  await expect(store.savePin(1, saved(await fromFixture(send)))).rejects.toThrow(/needs confirmation/);
  expect(await store.getPin(1)).toBeUndefined();
});

it("reads a corrupt record as an empty slot and can clear valid slots", async () => {
  const kv = new MemoryKV();
  const store = new PinStore(kv);
  const pin = saved(await fromFixture(flight));
  await store.savePin(1, pin);
  const [key] = await kv.keys();
  await kv.set(key, { ...pin, last: { ...pin.last, spec: { kind: "Bogus", items: [] } } });
  const options = makeOptions(kv);
  expect((await refreshPin(1, options)).pin).toBeUndefined();
  expect(options.makeQueryRunner).not.toHaveBeenCalled();
  await store.savePin(2, pin);
  expect(await store.listPins()).toEqual([{ slot: 2, record: pin }]);
  await store.clearPin(2);
  expect(await store.listPins()).toEqual([]);
});

it("does not rerun a replay pin", async () => {
  const kv = new MemoryKV();
  const pin = saved(await fromFixture(flight));
  pin.last!.spec.replay = true;
  await new PinStore(kv).savePin(3, pin);
  const options = makeOptions(kv);
  expect((await refreshPin(3, options)).pin?.last?.spec.replay).toBe(true);
  expect(options.makeQueryRunner).not.toHaveBeenCalled();
});

it.each([
  { name: "a free pin", paid: null, eligibleAfterMs: 25_000 },
  { name: "a paid pin", paid: approved(), eligibleAfterMs: paidPinMinIntervalSeconds * 1000 },
])("retakes an abandoned refresh claim for $name once due", async ({ paid, eligibleAfterMs }) => {
  const store = new PinStore(new MemoryKV());
  const pin = saved(await fromFixture(paid ? weather : flight), paid);
  pin.intervalSeconds = 10;
  await store.savePin(1, pin);
  const startedAt = now();
  const signal = new AbortController().signal;
  expect(await store.claimRefresh(1, pin.id, startedAt, signal)).toBe(true);
  const takeoverAt = startedAt + eligibleAfterMs;
  expect(await store.claimRefresh(1, pin.id, takeoverAt - 1, signal)).toBe(false);
  expect(await store.claimRefresh(1, pin.id, takeoverAt, signal)).toBe(true);

  await store.finishRefresh(1, pin.id, startedAt, undefined, signal);
  expect((await store.getPin(1))?.last).toEqual(pin.last);
  const completed = { ...pin.last!, fetchedAt: takeoverAt };
  await store.finishRefresh(1, pin.id, takeoverAt, completed, signal);
  expect((await store.getPin(1))?.last).toEqual(completed);
});

it.each(["Why undefined behavior matters", "Kotlin null safety and NaN handling for teams"])(
  "refreshes a pin with the title %s despite a malformed screen field",
  async (label) => {
    const kv = new MemoryKV();
    const pin = saved(await fromFixture(flight));
    pin.programText = pin.programText.replace("Item(q.label)", "Item(q.label,q.extra)");
    await new PinStore(kv).savePin(1, pin);
    const runner = vi.fn<QueryRunner>(async () => ({
      data: { label, extra: { nested: true } },
      fetchedAt: now(),
      fromCache: false,
    }));
    const result = await refreshPin(1, { ...config, kv, makeQueryRunner: () => runner });
    expect(runner).toHaveBeenCalledOnce();
    expect(result.error).toBeUndefined();
    expect(result.pin?.last?.spec.items[0]?.title).toBe(label);
  },
);
