import { mkdtemp, rm } from "node:fs/promises";
import { expect, it } from "vitest";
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
