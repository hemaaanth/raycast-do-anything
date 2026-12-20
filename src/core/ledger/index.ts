import type { KV, SharedKV, Receipt, QueryMode } from "../contracts";
import { assertMicros } from "./money";
export * from "./money";

const prefix = "monid:receipt:";
const hold = "monid:hold:";
const day = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const queues = new WeakMap<KV, Promise<void>>();
function exclusive<T>(kv: KV, fn: () => Promise<T>) {
  if ("exclusive" in kv) return (kv as SharedKV).exclusive(fn);
  const task = (queues.get(kv) ?? Promise.resolve()).then(fn);
  queues.set(
    kv,
    task.then(
      () => {},
      () => {},
    ),
  );
  return task;
}
async function rows<T>(kv: KV, keyPrefix: string) {
  const keys = (await kv.keys()).filter((key) => key.startsWith(keyPrefix));
  const values = await Promise.all(keys.map((key) => kv.get<T>(key)));
  return values.filter((row): row is Awaited<T> => row !== undefined);
}
function sum(receipts: Receipt[]) {
  return receipts.reduce((amount, row) => (row.source === "live" ? amount + (row.reportedCostMicros ?? 0) : amount), 0);
}

export class Ledger {
  constructor(private kv: KV) {}
  async append(receipt: Receipt) {
    return exclusive(this.kv, () => append(this.kv, receipt));
  }
  async list() {
    return (await rows<Receipt>(this.kv, prefix)).sort((a, b) => b.finishedAt - a.finishedAt);
  }
  /** Totals include only reported live charges. Day boundaries use UTC run start times. */
  async totalToday(now = Date.now()) {
    return sum((await this.list()).filter((row) => day(row.startedAt) === day(now)));
  }
  async totalForTool(provider: string, endpoint: string) {
    return sum((await this.list()).filter((row) => row.provider === provider && row.endpoint === endpoint));
  }
}
async function append(kv: KV, receipt: Receipt) {
  const key = prefix + receipt.source + ":" + receipt.runId;
  if (!(await kv.get(key))) await kv.set(key, receipt);
}

export interface Reservation {
  id: string;
  fingerprint: string;
  maxCostMicros: number;
  mode: QueryMode;
  pinId?: string;
}
interface Hold extends Reservation {
  startedAt: number;
}
export class SpendGuard {
  constructor(
    private kv: KV,
    private dailyCapMicros: number,
  ) {
    assertMicros(dailyCapMicros);
  }
  /** Check and reserve in the same critical section. Retries share their original hold. */
  async check(request: Reservation, pinDailyCapMicros?: number) {
    const { mode, maxCostMicros, id, pinId } = request;
    assertMicros(maxCostMicros);
    if (mode === "preview") throw new Error("Previews use saved results only.");
    if (mode === "widget-refresh" && (!pinId || pinDailyCapMicros === undefined))
      throw new Error("Approve this pin before refreshing.");
    if (pinDailyCapMicros !== undefined) assertMicros(pinDailyCapMicros);
    return exclusive(this.kv, async () => {
      const now = Date.now();
      const existing = await this.kv.get<Hold>(hold + id);
      if (
        existing &&
        (existing.fingerprint !== request.fingerprint ||
          existing.maxCostMicros !== maxCostMicros ||
          existing.mode !== mode ||
          existing.pinId !== pinId ||
          day(existing.startedAt) !== day(now))
      )
        throw new Error("This approval has changed or expired. Confirm again.");
      const receipts = await new Ledger(this.kv).list();
      let total = 0,
        pinTotal = 0;
      for (const row of receipts) {
        if (row.source !== "live") continue;
        if (row.approvalId === id) throw new Error("This approval was already used. Check Monid Receipts.");
        if (day(row.startedAt) !== day(now)) continue;
        // Unknown charges consume their reserved cap, but never appear as a charge.
        const amount = row.reportedCostMicros ?? row.maxCostMicros;
        total += amount;
        if (row.pinId === pinId) pinTotal += amount;
      }
      for (const row of await rows<Hold>(this.kv, hold)) {
        if (row.id === id || day(row.startedAt) !== day(now)) continue;
        total += row.maxCostMicros;
        if (row.pinId === pinId) pinTotal += row.maxCostMicros;
      }
      if (
        maxCostMicros > 0 &&
        (total + maxCostMicros > this.dailyCapMicros ||
          (pinDailyCapMicros !== undefined && pinTotal + maxCostMicros > pinDailyCapMicros))
      )
        throw new Error("This run would exceed the daily spending limit.");
      const reservation = existing ?? { ...request, startedAt: now };
      if (!existing) await this.kv.set(hold + id, reservation);
      return reservation;
    });
  }
  /** Release without a receipt only when Monid definitively rejected the POST. */
  async settle(reservation: Hold, receipt?: Receipt) {
    await exclusive(this.kv, async () => {
      if (receipt) await append(this.kv, { ...receipt, approvalId: reservation.id, pinId: reservation.pinId });
      await this.kv.remove(hold + reservation.id);
    });
  }
}
export * from "./policy";
