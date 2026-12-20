import { classifyPrice, type KV, type QueryRunner } from "../core/contracts";
import type { PinApproval } from "../core/monid";
import { evaluate, queryKey } from "../openui";
import { toWidgetSpec } from "../render/spec";
import { planPin } from "./program";
import { PinStore, type PinRecord, type PinSlot } from "./store";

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
  const startedAt = now();

  let onAbort: () => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(combined.reason);
    if (combined.aborted) onAbort();
    else combined.addEventListener("abort", onAbort, { once: true });
  });

  async function run(): Promise<PinRefresh> {
    pin = await store.getPin(slot);
    combined.throwIfAborted();
    onCached?.(pin);
    if (!pin || pin.last?.spec.replay) return { pin };
    const { parsed, tools, queries } = await planPin(pin);
    if (!queries.length) return { pin };
    const approvals = new Map<string, PinApproval>();
    let total = 0;
    for (const query of queries) {
      const price = classifyPrice(tools.get(query.tool)?.price);
      if (price.kind !== "exact") return { pin, error: "This price cannot refresh." };
      total += price.amountMicros;
      approvals.set(queryKey(query), {
        query,
        id: pin.id,
        maxCostMicros: price.amountMicros,
        dailyCapMicros: pin.paid?.dailyCapMicros ?? 0,
      });
    }
    if (total > 0 && (!pin.paid || total > pin.paid.perRefreshMaxMicros || total > pin.paid.dailyCapMicros)) {
      return { pin, error: "Refresh needs approval." };
    }
    if (total > 0 && mode === "preview") return { pin, error: "Paid refresh available from Actions." };

    const current = pin;
    if (!(await store.claimRefresh(slot, current.id, startedAt, combined))) {
      pin = await store.getPin(slot);
      return { pin, error: pin?.last?.error };
    }

    try {
      const program = await evaluate(parsed, {
        tools: current.tools,
        mode: "widget-refresh",
        signal: combined,
        queryRunner: async (query, context) => {
          const approval = approvals.get(queryKey(query));
          if (!approval) throw new Error("This query was not approved for refresh.");
          context.signal?.throwIfAborted();
          const result = await makeQueryRunner(approval)(query, context);
          if (result.fromCache) throw new Error("Using the last saved result.");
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
      return { pin };
    } catch (error) {
      combined.throwIfAborted();
      const message = error instanceof Error ? error.message : "Couldn’t refresh.";
      const last = current.last && { ...current.last, error: message };
      pin = await store.finishRefresh(slot, current.id, startedAt, last, combined);
      return { pin, error: message };
    }
  }

  try {
    return await Promise.race([run(), stopped]);
  } catch (error) {
    return { pin, error: error instanceof Error ? error.message : "Couldn’t refresh." };
  } finally {
    clearTimeout(timer);
    combined.removeEventListener("abort", onAbort);
  }
}
