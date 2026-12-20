import type { KV, Receipt, SharedKV, ToolDescriptor } from "../core/contracts";
import type { WidgetSpec } from "../render/spec";
import { planPin } from "./program";

export const paidPinMinIntervalSeconds = 900;
export const pinSlots = [1, 2, 3] as const;
export type PinSlot = (typeof pinSlots)[number];

export interface PinRecord {
  id: string;
  title: string;
  programText: string;
  tools: ToolDescriptor[];
  createdAt: number;
  intervalSeconds: number;
  paid: { perRefreshMaxMicros: number; dailyCapMicros: number; approvedAt: number } | null;
  last?: { spec: WidgetSpec; fetchedAt: number; receipts: Receipt[]; error?: string };
}

const keyFor = (slot: PinSlot) => `do-anything:pin:v1:${slot}`;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSpec(value: unknown): boolean {
  return (
    object(value) &&
    ["List", "Stats", "Charts", "Gauges", "Status", "Timer", "Media"].some((kind) => kind === value.kind) &&
    typeof value.replay === "boolean" &&
    typeof value.isLoading === "boolean" &&
    Array.isArray(value.items) &&
    value.items.length <= 12 &&
    value.items.every((item) => object(item) && typeof item.id === "string" && typeof item.title === "string")
  );
}

function isPin(value: unknown): value is PinRecord {
  if (!object(value)) return false;
  const { id, title, programText, tools, createdAt, intervalSeconds, paid, last } = value;
  return (
    typeof id === "string" &&
    id.length > 0 &&
    typeof title === "string" &&
    title.length > 0 &&
    typeof programText === "string" &&
    programText.length > 0 &&
    Array.isArray(tools) &&
    tools.every(
      (tool) =>
        object(tool) &&
        typeof tool.provider === "string" &&
        typeof tool.endpoint === "string" &&
        typeof tool.title === "string" &&
        typeof tool.description === "string" &&
        object(tool.inputSchema) &&
        (tool.price === null || (object(tool.price) && typeof tool.price.type === "string")),
    ) &&
    nonnegativeInteger(createdAt) &&
    nonnegativeInteger(intervalSeconds) &&
    intervalSeconds >= 10 &&
    (paid === null ||
      (object(paid) &&
        nonnegativeInteger(paid.perRefreshMaxMicros) &&
        nonnegativeInteger(paid.dailyCapMicros) &&
        nonnegativeInteger(paid.approvedAt))) &&
    (last === undefined ||
      (object(last) &&
        isSpec(last.spec) &&
        nonnegativeInteger(last.fetchedAt) &&
        Array.isArray(last.receipts) &&
        (last.error === undefined || typeof last.error === "string")))
  );
}

export function pinInterval(pin: PinRecord) {
  return Math.max(pin.intervalSeconds, pin.paid ? paidPinMinIntervalSeconds : 10);
}

interface StoredPin extends PinRecord {
  refresh?: { startedAt: number; pending: boolean };
}

const queues = new WeakMap<KV, Promise<void>>();

export class PinStore {
  constructor(private readonly kv: KV) {}

  async savePin(slot: PinSlot, record: PinRecord): Promise<void> {
    if (!isPin(record)) throw new Error("Invalid pin.");
    await planPin(record);
    const intervalSeconds = pinInterval(record);
    await this.exclusive(() => this.kv.set(keyFor(slot), { ...record, intervalSeconds }));
  }

  getPin(slot: PinSlot): Promise<PinRecord | undefined> {
    return this.read(slot);
  }

  private async read(slot: PinSlot): Promise<StoredPin | undefined> {
    try {
      const record = await this.kv.get<unknown>(keyFor(slot));
      return isPin(record) ? record : undefined;
    } catch {
      return undefined;
    }
  }

  clearPin(slot: PinSlot): Promise<void> {
    return this.exclusive(() => this.kv.remove(keyFor(slot)));
  }

  async listPins(): Promise<{ slot: PinSlot; record: PinRecord }[]> {
    const results = await Promise.all(pinSlots.map(async (slot) => ({ slot, record: await this.getPin(slot) })));
    return results.filter((result): result is { slot: PinSlot; record: PinRecord } => result.record !== undefined);
  }

  claimRefresh(slot: PinSlot, id: string, startedAt: number, signal: AbortSignal) {
    return this.exclusive(async () => {
      const pin = await this.read(slot);
      if (pin?.id !== id) return false;
      const previous = Math.max(pin.last?.fetchedAt ?? -Infinity, pin.refresh?.startedAt ?? -Infinity);
      const interval = Math.max(pinInterval(pin) * 1000, pin.refresh?.pending ? 25_000 : 0);
      if (startedAt - previous < interval) return false;
      signal.throwIfAborted();
      await this.kv.set<StoredPin>(keyFor(slot), { ...pin, refresh: { startedAt, pending: true } });
      return true;
    });
  }

  finishRefresh(slot: PinSlot, id: string, startedAt: number, last: PinRecord["last"], signal: AbortSignal) {
    return this.exclusive(async () => {
      const pin = await this.read(slot);
      if (pin?.id !== id || pin.refresh?.startedAt !== startedAt) return pin;
      signal.throwIfAborted();
      const updated: StoredPin = { ...pin, last, refresh: { startedAt, pending: false } };
      await this.kv.set(keyFor(slot), updated);
      return updated;
    });
  }

  private exclusive<T>(operation: () => Promise<T>) {
    if ("exclusive" in this.kv) return (this.kv as SharedKV).exclusive(operation);
    const task = (queues.get(this.kv) ?? Promise.resolve()).then(operation);
    queues.set(
      this.kv,
      task.then(
        () => undefined,
        () => undefined,
      ),
    );
    return task;
  }
}
