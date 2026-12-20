import { classifyPrice, type KV, type QueryRunner } from "../core/contracts";
import { Ledger } from "../core/ledger";
import type { PinApproval } from "../core/monid";
import { evaluate, queryKey } from "../openui";
import { toWidgetSpec } from "../render/spec";
import { planPin } from "./program";
import { pinInterval, PinStore, type PinRecord, type PinSlot } from "./store";

const timeoutMs = 25_000;

interface RefreshOptions {
  kv: KV;
  makeQueryRunner: (approval: PinApproval) => QueryRunner;
  now?: () => number;
  signal?: AbortSignal;
  onCached?: (pin: PinRecord | undefined) => void;
  mode: "widget-refresh" | "preview";
}

export interface PinRefresh {
  pin?: PinRecord;
  error?: string;
  spend?: { reportedMicros: number | null; hasUnreported: boolean };
}

export async function refreshPin(
  slot: PinSlot,
  { kv, makeQueryRunner, now = Date.now, signal, mode, onCached }: RefreshOptions,
): Promise<PinRefresh> {
  const store = new PinStore(kv);
  const deadline = new AbortController();
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new Error("Refresh timed out.")), timeoutMs);
  let pin: PinRecord | undefined;
  let spend: PinRefresh["spend"];
  const startedAt = now();

  let onAbort: () => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(combined.reason);
    if (combined.aborted) onAbort();
    else combined.addEventListener("abort", onAbort, { once: true });
  });

  async function todaySpend(id: string) {
    const at = now();
    const date = new Date(at).toISOString().slice(0, 10);
    const ledger = new Ledger(kv);
    const reservedMicros = await ledger.reservedToday(id, at);
    const receipts = (await ledger.list()).filter(
      (receipt) =>
        receipt.source === "live" && receipt.pinId === id && new Date(receipt.startedAt).toISOString().startsWith(date),
    );
    const amounts = receipts.flatMap((receipt) =>
      receipt.reportedCostMicros === null ? [] : [receipt.reportedCostMicros],
    );
    const reported = amounts.reduce((sum, value) => sum + value, 0);
    return {
      reportedMicros: amounts.length && (reported || !reservedMicros) ? reported : null,
      hasUnreported: reservedMicros > 0 || receipts.length > amounts.length,
      ...(reservedMicros > 0 && { reservedMicros }),
    };
  }

  async function run(): Promise<PinRefresh> {
    pin = await store.getPin(slot);
    combined.throwIfAborted();
    onCached?.(pin);
    if (!pin || pin.last?.spec.replay) return { pin };
    if (pin.paid) spend = await todaySpend(pin.id);
    if (pin.last && startedAt - pin.last.fetchedAt < pinInterval(pin) * 1000) {
      return { pin, spend, error: pin.last.error };
    }
    const { parsed, tools, queries } = await planPin(pin);
    if (!queries.length) return { pin, spend };
    const approvals = new Map<string, PinApproval>();
    let total = 0;
    for (const query of queries) {
      const price = classifyPrice(tools.get(query.tool)?.price);
      if (price.kind !== "exact") return { pin, spend, error: "This price cannot refresh." };
      total += price.amountMicros;
      approvals.set(queryKey(query), {
        query,
        id: pin.id,
        maxCostMicros: price.amountMicros,
        dailyCapMicros: pin.paid?.dailyCapMicros ?? 0,
      });
    }
    if (total > 0 && (!pin.paid || total > pin.paid.perRefreshMaxMicros || total > pin.paid.dailyCapMicros)) {
      return { pin, spend, error: "Refresh needs approval." };
    }

    const current = pin;
    if (!(await store.claimRefresh(slot, current.id, startedAt, combined))) {
      pin = await store.getPin(slot);
      return { pin, spend, error: pin?.last?.error };
    }

    try {
      const program = await evaluate(parsed, {
        tools: current.tools,
        // A scheduled refresh uses the stored approval in either Raycast launch context.
        mode: mode === "preview" ? "widget-refresh" : mode,
        signal: combined,
        queryRunner: async (query, context) => {
          const approval = approvals.get(queryKey(query));
          if (!approval) throw new Error("This query was not approved for refresh.");
          context.signal?.throwIfAborted();
          const result = await makeQueryRunner(approval)(query, context);
          if (result.fromCache) throw new Error(result.cacheReason ?? "Using the last saved result.");
          return result;
        },
      });
      if (!program.root) throw new Error("The refreshed answer has no screen.");
      const last = {
        spec: toWidgetSpec(program),
        fetchedAt: Math.min(...program.dataSources.map(({ fetchedAt }) => fetchedAt), now()),
        receipts: program.dataSources.flatMap(({ receipt }) => (receipt ? [receipt] : [])),
      };
      pin = await store.finishRefresh(slot, current.id, startedAt, last, combined);
      if (pin?.paid) spend = await todaySpend(pin.id);
      return { pin, spend };
    } catch (error) {
      combined.throwIfAborted();
      const message = error instanceof Error ? error.message : "Couldn’t refresh.";
      const last = current.last && { ...current.last, error: message };
      pin = await store.finishRefresh(slot, current.id, startedAt, last, combined);
      if (pin?.paid) spend = await todaySpend(pin.id);
      return { pin, spend, error: message };
    }
  }

  try {
    return await Promise.race([run(), stopped]);
  } catch (error) {
    return { pin, spend, error: error instanceof Error ? error.message : "Couldn’t refresh." };
  } finally {
    clearTimeout(timer);
    combined.removeEventListener("abort", onAbort);
  }
}
