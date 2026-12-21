import { randomUUID } from "node:crypto";
import { classifyPrice, type KV, type QueryContext, type ToolDescriptor } from "../contracts";
import { isAction, SpendGuard, type Reservation } from "../ledger";

export interface ScriptLimit {
  tool: ToolDescriptor;
  maxCalls: number;
  idempotencyKey: string;
}

// The agent also verifies membership in Monid's readonly discovery results.
// Check the inspected method and action names again on the fresh runner inspect.
export function scriptRead(tool: ToolDescriptor): tool is ToolDescriptor & { method: "GET" | "POST" } {
  return (
    (tool.method === "GET" || tool.method === "POST") &&
    !isAction(tool) &&
    !/\/(?:send|create|provision|place|buy|purchase|transfer|submit|book|delete|update)(?:[-_/]|$)/i.test(tool.endpoint)
  );
}

type Hold = Awaited<ReturnType<SpendGuard["check"]>>;

/** Host-side authority for a single, sequential script. The VM never gets a key or a ledger. */
export class ScriptContext implements QueryContext {
  readonly mode = "interactive";
  private slots = new Map<string, { name: string; method: string; request: Reservation; taken: boolean }>();
  private ledger?: { kv: KV; cap: number; guard: SpendGuard; unused: Map<string, Hold> };

  constructor(
    limits: ScriptLimit[],
    readonly signal: AbortSignal,
  ) {
    const seen = new Set<string>();
    for (const { tool, maxCalls, idempotencyKey } of limits) {
      const name = tool.provider + tool.endpoint;
      const price = classifyPrice(tool.price);
      if (price.kind !== "exact" || !scriptRead(tool)) throw new Error("Only exact-price reads can run in scripts.");
      if (seen.has(name) || !Number.isInteger(maxCalls) || maxCalls < 1 || this.slots.size + maxCalls > 6)
        throw new Error("Invalid script call limit.");
      seen.add(name);
      for (let i = 0; i < maxCalls; i++) {
        const id = i === 0 ? idempotencyKey : randomUUID();
        if (this.slots.has(id)) throw new Error("Duplicate script approval key.");
        this.slots.set(id, {
          name,
          method: tool.method,
          taken: false,
          request: { mode: this.mode, id, maxCostMicros: price.amountMicros, fingerprint: "script:" + id },
        });
      }
    }
  }

  take(name: string) {
    this.signal.throwIfAborted();
    const slots = [...this.slots.values()].filter((slot) => slot.name === name);
    if (!slots.length) throw new Error("Tool was not approved for this script.");
    const slot = slots.find((slot) => !slot.taken);
    if (!slot) throw new Error("The approved maxCalls for this tool was reached.");
    slot.taken = true;
    return slot.request.id;
  }

  /** Acquire all holds under the batch lock before the first POST. Only inputs are deferred. */
  async reserve(kv: KV, cap: number, tool: ToolDescriptor, request: Reservation) {
    const slot = this.slots.get(request.id);
    const price = classifyPrice(tool.price);
    if (
      !slot?.taken ||
      slot.name !== tool.provider + tool.endpoint ||
      slot.method !== tool.method ||
      !scriptRead(tool) ||
      price.kind !== "exact" ||
      price.amountMicros !== slot.request.maxCostMicros ||
      request.mode !== this.mode ||
      request.maxCostMicros !== slot.request.maxCostMicros
    )
      throw new Error("This call does not match the approved script.");
    this.signal.throwIfAborted();
    if (!this.ledger) {
      const guard = new SpendGuard(kv, cap);
      const holds = await guard.checkBatch([...this.slots.values()].map((s) => s.request));
      this.ledger = { kv, cap, guard, unused: new Map(holds.map((hold) => [hold.id, hold])) };
    }
    const hold = this.ledger.unused.get(request.id);
    if (!hold || this.ledger.kv !== kv || this.ledger.cap !== cap)
      throw new Error("This script call has no matching reservation.");
    const bound = await this.ledger.guard.bindScriptInput(hold, request.fingerprint);
    this.signal.throwIfAborted();
    return bound;
  }

  // The runner transfers ownership only after its last deadline check. Once
  // dispatched, even a lost response may have been billed.
  dispatch(id: string) {
    this.signal.throwIfAborted();
    if (!this.ledger?.unused.delete(id)) throw new Error("This script slot was already used.");
  }

  async release() {
    const ledger = this.ledger;
    if (!ledger) return;
    await Promise.all([...ledger.unused.values()].map((hold) => ledger.guard.settle(hold)));
    ledger.unused.clear();
  }
}
