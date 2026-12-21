import type { KV, SharedKV, Receipt, QueryMode } from "../contracts";
import { isPending, MonidError, type MonidClient } from "../monid/client";
import { receiptFor } from "../monid/execute";
import { assertMicros } from "./money";
export * from "./money";

const prefix = "monid:receipt:";
const hold = "monid:hold:";
const retry = "monid:retry:";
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
function latestCompleted(receipts: Receipt[], tool: string) {
  return receipts
    .filter((row) => row.source === "live" && row.status === "COMPLETED" && row.provider + row.endpoint === tool)
    .sort((a, b) => b.startedAt - a.startedAt || b.finishedAt - a.finishedAt)
    .at(0);
}
function sum(receipts: Receipt[]) {
  return receipts.reduce((amount, row) => (row.source === "live" ? amount + (row.reportedCostMicros ?? 0) : amount), 0);
}

/** A run that would push today's spend past the daily limit. Nothing was run or charged. */
export class DailyLimitError extends Error {
  readonly code = "DAILY_LIMIT";
  constructor() {
    super("This run would exceed the daily spending limit.");
    this.name = "DailyLimitError";
  }
}

export class Ledger {
  private syncing?: Promise<void>;
  constructor(
    private kv: KV,
    private client?: MonidClient,
  ) {}

  /** Recheck accepted runs outside the spending lock. A failed lookup never releases money. */
  async reconcile(signal?: AbortSignal, timeoutMs = 2000) {
    const client = this.client;
    if (!client) return;
    const open = (await rows<Hold>(this.kv, hold)).filter((row) => row.pending);
    if (!open.length) return;
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const guard = new SpendGuard(this.kv, 0);
    const update = async (row: Hold) => {
      const previous = row.pending!;
      const { provider, endpoint, runId } = previous;
      let run;
      try {
        run = await client.getRun(runId, { signal: combined, identity: { provider, endpoint } });
      } catch (error) {
        if (!(error instanceof MonidError) || !error.run) return;
        run = error.run;
      }
      if (!isPending(run)) await guard.settle(row, receiptFor(run, row.maxCostMicros, row.startedAt));
    };
    for (let index = 0; index < open.length && !combined.aborted; index += 4)
      await Promise.all(open.slice(index, index + 4).map(update));
  }
  async latestCompleted(tool: string) {
    return latestCompleted(await rows<Receipt>(this.kv, prefix), tool);
  }
  async reservation(fingerprint: string) {
    return (await rows<Hold>(this.kv, hold)).find((row) => row.fingerprint === fingerprint);
  }
  /** A released reservation is history only. Its creation time still bounds a late run lookup. */
  async releasedPurchase(fingerprint: string) {
    const previous = await this.kv.get<Hold | string>(retry + fingerprint);
    return typeof previous === "string" ? undefined : previous;
  }
  async hasReservation(fingerprint: string) {
    return Boolean(await this.reservation(fingerprint));
  }
  async reservedToday(pinId: string, now = Date.now()) {
    return (await rows<Hold>(this.kv, hold))
      .filter((row) => row.pinId === pinId && day(row.startedAt) === day(now))
      .reduce((total, row) => total + row.maxCostMicros, 0);
  }
  async append(receipt: Receipt) {
    return exclusive(this.kv, () => append(this.kv, receipt));
  }
  async list() {
    if (this.client)
      await (this.syncing ??= this.reconcile().finally(() => {
        this.syncing = undefined;
      }));
    // Pending receipts live on the hold until a single immutable final receipt replaces it.
    const holds = await rows<Hold>(this.kv, hold);
    const receipts = await rows<Receipt>(this.kv, prefix);
    const ids = new Set(receipts.filter((item) => item.source === "live").map((item) => item.runId));
    for (const { pending } of holds) if (pending && !ids.has(pending.runId)) receipts.push(pending);
    return receipts.sort((a, b) => b.finishedAt - a.finishedAt);
  }
  /**
   * Today's spend as SpendGuard.check counts it: reported live charges, the cap of runs Monid has not
   * reported, and open holds. Screens use it to warn before Confirm; the guard still decides.
   */
  async committedToday(now = Date.now()) {
    let total = 0;
    for (const row of await rows<Receipt>(this.kv, prefix))
      if (row.source === "live" && day(row.startedAt) === day(now))
        total += row.reportedCostMicros ?? row.maxCostMicros;
    for (const row of await rows<Hold>(this.kv, hold)) if (day(row.startedAt) === day(now)) total += row.maxCostMicros;
    return total;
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
  pending?: Receipt;
  startedAt: number;
}
interface PurchaseCheck {
  checkedRunId?: string;
  conflict: () => Error;
}

export class SpendGuard {
  constructor(
    private kv: KV,
    private dailyCapMicros: number,
  ) {
    assertMicros(dailyCapMicros);
  }
  /** Check and reserve in the same critical section. Retries share their original hold. */
  async check(request: Reservation, pinDailyCapMicros?: number, purchase?: PurchaseCheck) {
    return (await this.reserve([request], { pinDailyCapMicros, purchase }))[0];
  }

  /** Interactive reads must fit together, even when another process is spending concurrently. */
  async checkBatch(requests: Reservation[], skippedMicros = 0) {
    assertMicros(skippedMicros);
    if (requests.some((r) => r.mode !== "interactive" || r.pinId !== undefined))
      throw new Error("Only interactive runs can share a batch.");
    if (new Set(requests.map((r) => r.id)).size !== requests.length)
      throw new Error("Each run needs a separate approval key.");
    return this.reserve(requests, { skippedMicros });
  }

  private async reserve(
    requests: Reservation[],
    options: { pinDailyCapMicros?: number; purchase?: PurchaseCheck; skippedMicros?: number },
  ) {
    const { pinDailyCapMicros, purchase, skippedMicros = 0 } = options;
    return exclusive(this.kv, async () => {
      const now = Date.now();
      const reservations = await rows<Hold>(this.kv, hold);
      const receipts = await rows<Receipt>(this.kv, prefix);
      const staged: Hold[] = [];
      const approved: Hold[] = [];
      let consumedRetry: string | undefined;
      for (const request of requests) {
        const { mode, maxCostMicros, pinId } = request;
        assertMicros(maxCostMicros);
        if (mode === "preview") throw new Error("Previews use saved results only.");
        if (mode === "widget-refresh" && (!pinId || pinDailyCapMicros === undefined))
          throw new Error("Approve this pin before refreshing.");
        if (pinDailyCapMicros !== undefined) assertMicros(pinDailyCapMicros);
        // Check for an in-flight resource purchase under the same lock as the new reservation.
        if (purchase && reservations.some((row) => row.fingerprint === request.fingerprint)) throw purchase.conflict();
        // A fresh confirmation retries the same single-resource purchase after a lost response.
        const retryKey = retry + request.fingerprint;
        const previous = purchase ? await this.kv.get<Hold | string>(retryKey) : undefined;
        // Early versions saved just the idempotency key.
        const previousId = typeof previous === "string" ? previous : previous?.id;
        const id = previousId ?? request.id;
        const existing = reservations.find((row) => row.id === id);
        if (
          existing &&
          (existing.fingerprint !== request.fingerprint ||
            existing.maxCostMicros !== maxCostMicros ||
            existing.mode !== mode ||
            existing.pinId !== pinId ||
            day(existing.startedAt) !== day(now))
        )
          throw new Error("This approval has changed or expired. Confirm again.");
        if (existing?.pending) throw new Error("This run is pending. Check Monid Receipts.");
        // A different worker may have finished a purchase during our free preflight.
        if (purchase && latestCompleted(receipts, request.fingerprint)?.runId !== purchase.checkedRunId)
          throw purchase.conflict();
        // Test the full approved amount even if a peer failed its free checks.
        // Only reads still eligible to run need persistent holds.
        let total = skippedMicros,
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
        for (const row of reservations) {
          if (row.id === id || day(row.startedAt) !== day(now)) continue;
          total += row.maxCostMicros;
          if (row.pinId === pinId) pinTotal += row.maxCostMicros;
        }
        if (
          (maxCostMicros > 0 || skippedMicros > 0) &&
          (total + maxCostMicros > this.dailyCapMicros ||
            (pinDailyCapMicros !== undefined && pinTotal + maxCostMicros > pinDailyCapMicros))
        )
          throw new DailyLimitError();
        const reservation = existing ?? { ...request, id, startedAt: now };
        if (!existing) {
          staged.push(reservation);
          reservations.push(reservation);
        }
        if (previousId) consumedRetry = retryKey;
        approved.push(reservation);
      }
      // Validate the whole batch before writing any holds. Never roll back a prior retry's hold.
      try {
        for (const row of staged) await this.kv.set(hold + row.id, row);
      } catch (error) {
        await Promise.all(staged.map((row) => this.kv.remove(hold + row.id)));
        throw error;
      }
      if (consumedRetry) await this.kv.remove(consumedRetry);
      return approved;
    });
  }
  /** Bind a reserved script slot to its concrete query exactly once, before dispatch. */
  async bindScriptInput(slot: Hold, fingerprint: string) {
    return exclusive(this.kv, async () => {
      const key = hold + slot.id;
      const current = await this.kv.get<Hold>(key);
      if (
        !current ||
        current.pending ||
        current.mode !== "interactive" ||
        current.fingerprint !== "script:" + slot.id ||
        current.startedAt !== slot.startedAt ||
        current.maxCostMicros !== slot.maxCostMicros ||
        day(current.startedAt) !== day(Date.now())
      )
        throw new Error("This script approval changed or expired. Confirm again.");
      const bound = { ...current, fingerprint };
      await this.kv.set(key, bound);
      return bound;
    });
  }

  /** Free only the hold we checked. A late run ID or a newer attempt wins the race. */
  async releaseUntracked(reservation: Hold) {
    await exclusive(this.kv, async () => {
      const key = hold + reservation.id;
      const current = await this.kv.get<Hold>(key);
      if (
        !current ||
        current.pending ||
        current.startedAt !== reservation.startedAt ||
        current.fingerprint !== reservation.fingerprint
      )
        return;
      await this.kv.set(retry + reservation.fingerprint, reservation);
      await this.kv.remove(key);
    });
  }
  async recordPending(reservation: Hold, receipt: Receipt) {
    await exclusive(this.kv, async () => {
      const key = hold + reservation.id;
      const existing = await this.kv.get<Hold>(key);
      if (!existing) {
        const released = await new Ledger(this.kv).releasedPurchase(reservation.fingerprint);
        if (released?.id !== reservation.id) return;
      }
      await this.kv.set(key, {
        ...(existing ?? reservation),
        pending: { ...receipt, approvalId: reservation.id, pinId: reservation.pinId },
      });
      if (!existing) await this.kv.remove(retry + reservation.fingerprint);
    });
  }
  /** Release without a receipt only when Monid definitively rejected the POST. */
  async settle(reservation: Hold, receipt?: Receipt) {
    await exclusive(this.kv, async () => {
      if (receipt) await append(this.kv, { ...receipt, approvalId: reservation.id, pinId: reservation.pinId });
      if (receipt && reservation.fingerprint === receipt.provider + receipt.endpoint) {
        const released = await new Ledger(this.kv).releasedPurchase(reservation.fingerprint);
        if (released?.id === reservation.id) await this.kv.remove(retry + reservation.fingerprint);
      }
      await this.kv.remove(hold + reservation.id);
    });
  }
}
export * from "./policy";
