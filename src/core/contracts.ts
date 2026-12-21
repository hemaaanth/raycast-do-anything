/** Monid input includes the location wrappers (body, queryParams, pathParams). */
export type ToolInput = Record<string, unknown>;
/** The tool id is the provider followed by its complete endpoint, e.g. exa/search. */
export interface Query {
  tool: string;
  args: ToolInput;
}
export type QueryMode = "interactive" | "widget-refresh" | "preview";
export interface QueryContext {
  mode: QueryMode;
  signal?: AbortSignal;
}
export interface QueryResult {
  data: unknown;
  /** Unix milliseconds of the original fetch, unchanged on cache hits. */
  fetchedAt: number;
  fromCache: boolean;
  /** Why a widget refresh kept the cached result. */
  cacheReason?: string;
  receipt?: Receipt;
}
export type QueryRunner = (query: Query, ctx: QueryContext) => Promise<QueryResult>;

export type RunStatus = "READY" | "RUNNING" | "STOPPING" | "COMPLETED" | "FAILED" | "BLOCKED" | "STOPPED" | "TIMED_OUT";
/** Costs are integer millionths of USD. Timestamps are Unix milliseconds. */
export interface Receipt {
  runId: string;
  provider: string;
  endpoint: string;
  status: RunStatus;
  /** Monid-reported run charge. Missing charges must display as "not reported". */
  reportedCostMicros: number | null;
  costSource?: "billing.reportedCost" | "cost" | null;
  maxCostMicros: number;
  startedAt: number;
  finishedAt: number;
  source: "live" | "replay";
  resources?: Record<string, unknown>[];
  approvalId?: string;
  pinId?: string;
}

/** Raw inspect pricing. Amount values are USD. Only PER_CALL is fixed. */
export interface ToolPrice {
  type: string;
  amount?: { value: number; currency: "USD" };
  [field: string]: unknown;
}
export interface ToolDescriptor {
  /** Median runtime in milliseconds, when Monid supplies it. */
  p50Ms?: number;
  method?: string;
  categories?: string[];
  notes?: string[];
  provider: string;
  endpoint: string;
  title: string;
  description: string;
  /** JSON Schema for the complete input, with location wrappers. */
  inputSchema: Record<string, unknown>;
  price: ToolPrice | null;
}

/** The app handles intents. A run_tool must always show confirmation first. */
export type ActionIntent =
  | { type: "open_url"; url: string }
  | { type: "copy"; text: string }
  | { type: "run_tool"; provider: string; endpoint: string; input: ToolInput }
  | { type: "pin" }
  | { type: "follow_up"; text: string };

/** Store JSON-serializable values. Missing keys return undefined. */
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export type PriceClassification =
  { kind: "exact"; amountMicros: number } | { kind: "estimate"; unitPriceMicros: number } | { kind: "unsupported" };

/** Reject values that cannot round-trip through integer millionths of USD. */
export function usdMicros(amount?: { value: number; currency: string } | null): number | null {
  if (amount?.currency !== "USD") return null;
  const micros = Math.round(amount.value * 1_000_000);
  return Number.isSafeInteger(micros) && micros >= 0 && micros / 1_000_000 === amount.value ? micros : null;
}

export function classifyPrice(price: ToolPrice | null | undefined): PriceClassification {
  const micros = usdMicros(price?.amount);
  if (micros !== null) {
    if (price?.type === "PER_CALL") return { kind: "exact", amountMicros: micros };
    if (price?.type === "PER_RESULT") return { kind: "estimate", unitPriceMicros: micros };
  }
  return { kind: "unsupported" };
}

/** Adapters shared across processes serialize ledger updates with an OS lock. */
export interface SharedKV extends KV {
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
}
