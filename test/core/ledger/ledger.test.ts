import { mkdtemp, rm } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { Ledger, SpendGuard, formatMicros, parseUsd } from "../../../src/core/ledger";
import { MemoryKV, FileKV } from "../../../src/core/storage";
import type { Receipt } from "../../../src/core/contracts";
import finished from "../fixtures/r0-photon-platforms-list.json";

const reserve = { mode: "interactive" as const, id: "first", fingerprint: "query", maxCostMicros: 600 };
const receipt: Receipt = {
  provider: finished.provider,
  endpoint: finished.endpoint,
  runId: finished.runId,
  status: "COMPLETED",
  startedAt: Date.now(),
  finishedAt: Date.now(),
  reportedCostMicros: 200,
  maxCostMicros: 600,
  source: "live",
};

it("serializes reservations in independent stores and releases only the unused amount", async () => {
  const dir = await mkdtemp(".ledger-test-");
  try {
    const a = new SpendGuard(new FileKV(dir), 1000);
    const b = new SpendGuard(new FileKV(dir), 1000);
    const attempts = await Promise.allSettled([a.check(reserve), b.check({ ...reserve, id: "second" })]);
    const ok = attempts.filter((result) => result.status === "fulfilled");
    expect(ok).toHaveLength(1);
    await a.settle(ok[0].value, receipt);
    await b.check({ ...reserve, id: "third", maxCostMicros: 800 });
    await expect(a.check({ ...reserve, id: "fourth", maxCostMicros: 1 })).rejects.toThrow(/daily/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("preserves unknown charges, refuses changed retries and never spends on preview", async () => {
  const kv = new MemoryKV(),
    guard = new SpendGuard(kv, 600);
  const reservation = await guard.check(reserve);
  expect(await guard.check(reserve)).toEqual(reservation);
  await expect(guard.check({ ...reserve, fingerprint: "other" })).rejects.toThrow(/changed/);
  await guard.settle(reservation, { ...receipt, reportedCostMicros: null });
  expect(await new Ledger(kv).totalToday()).toBe(0);
  await expect(guard.check({ ...reserve, id: "second" })).rejects.toThrow(/daily/);
  await expect(guard.check({ ...reserve, mode: "preview" })).rejects.toThrow(/Preview/);
});
it("counts live runs once and excludes replay", async () => {
  const ledger = new Ledger(new MemoryKV());
  await ledger.append(receipt);
  await ledger.append({ ...receipt, reportedCostMicros: 400 });
  await ledger.append({ ...receipt, source: "replay" });
  expect(await ledger.list()).toHaveLength(2);
  expect(await ledger.totalToday()).toBe(200);
  expect(await ledger.totalToday(receipt.startedAt + 86400000)).toBe(0);
  expect(await ledger.totalForTool(receipt.provider, receipt.endpoint)).toBe(200);
});
it.each([
  [0, "$0.00"],
  [1, "$0.000001"],
  [999999, "$0.999999"],
  [1000000, "$1.00"],
  [Number.MAX_SAFE_INTEGER, "$9007199254.740991"],
] as const)("preserves %i micros", (micros, text) => {
  expect(formatMicros(micros)).toBe(text);
  expect(parseUsd(text.slice(1))).toBe(micros);
});
it("does not invent or round costs", () => {
  expect(formatMicros(null)).toBe("not reported");
  expect(parseUsd("")).toBe(0);
  for (const value of ["-1", "1.0000001", "NaN", "1e9"]) expect(() => parseUsd(value)).toThrow();
});
it("committedToday is the number the guard checks, and the guard throws a typed DailyLimitError", async () => {
  const kv = new MemoryKV();
  const guard = new SpendGuard(kv, 1000);
  await new Ledger(kv).append({ ...receipt, runId: "unreported", reportedCostMicros: null, maxCostMicros: 300 });
  await new Ledger(kv).append({ ...receipt, runId: "reported", reportedCostMicros: 200 });
  await guard.check({ ...reserve, id: "open", maxCostMicros: 100 });
  const committed = await new Ledger(kv).committedToday();
  expect(committed).toBe(600);
  await expect(guard.check({ ...reserve, id: "over", maxCostMicros: 1000 - committed + 1 })).rejects.toMatchObject({
    code: "DAILY_LIMIT",
  });
  await expect(guard.check({ ...reserve, id: "fits", maxCostMicros: 1000 - committed })).resolves.toBeTruthy();
});

it("reserves one whole batch when concurrent batches compete for the same balance", async () => {
  const kv = new MemoryKV();
  const ledger = new Ledger(kv);
  const guard = new SpendGuard(kv, 1000);
  const batch = (key: string) => [1, 2].map((i) => ({ ...reserve, id: key + i, maxCostMicros: 300 }));
  const results = await Promise.allSettled([guard.checkBatch(batch("a")), guard.checkBatch(batch("b"))]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({ code: "DAILY_LIMIT" });
  expect(await ledger.committedToday()).toBe(600);
  await guard.check({ ...reserve, maxCostMicros: 400 });
});

it("rolls back only new batch holds if storage fails mid-write", async () => {
  const kv = new MemoryKV();
  const guard = new SpendGuard(kv, 2000);
  const prior = await guard.check(reserve);
  const write = kv.set.bind(kv);
  vi.spyOn(kv, "set").mockImplementationOnce(write).mockRejectedValueOnce(new Error("Storage failed"));
  await expect(guard.checkBatch([reserve, { ...reserve, id: "two" }, { ...reserve, id: "three" }])).rejects.toThrow(
    "Storage failed",
  );
  const ledger = new Ledger(kv);
  expect(await ledger.committedToday()).toBe(reserve.maxCostMicros);
  expect(await ledger.reservation(reserve.fingerprint)).toEqual(prior);
});
