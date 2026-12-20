import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { RunStatus, ToolDescriptor, ToolInput } from "../contracts";

const tag = "raycast-do-anything";

const messages = {
  BAD_KEY: "Set a valid Monid API key to use live tools.",
  NO_FUNDS: "Your Monid wallet needs funds. Visit https://app.monid.ai/wallet",
  RATE_LIMIT: "Monid is busy. Wait before trying again.",
  MAX_COST_EXCEEDED: "The price exceeds your approved limit. Review the price again.",
  BLOCKED: "Monid blocked this run. Check your workspace limits.",
  UPSTREAM: "The provider could not complete this request. Check the receipt before retrying.",
  TIMEOUT: "The request timed out. A submitted run may still finish.",
  ABORTED: "Request cancelled. A submitted run may still finish.",
  NETWORK: "Could not reach Monid. Check your connection.",
  INVALID_RESPONSE: "Monid returned an unexpected response.",
  REQUEST: "Monid rejected the request. Check the tool inputs.",
};
export class MonidError extends Error {
  receipt?: import("../contracts").Receipt;
  runId?: string;
  constructor(
    readonly code: keyof typeof messages,
    readonly run?: MonidRun,
    readonly retryAfterMs?: number,
    readonly httpStatus?: number,
    readonly rejectedPost = false,
  ) {
    super(messages[code]);
    this.name = "MonidError";
    this.runId = run?.runId;
  }
}

const object = z.record(z.string(), z.unknown());
const usd = z.object({ value: z.number().nonnegative(), currency: z.literal("USD") });
const endpoint = z.looseObject({
  provider: z.string().min(1),
  method: z.string().optional(),
  categories: z.array(z.string()).optional(),
  notes: z.array(z.string()).optional(),
  endpoint: z.string().startsWith("/"),
  summary: z.string().optional(),
  description: z.string().optional(),
  displayName: z.string().optional(),
  displayDescription: z.string().optional(),
  input: object.optional(),
  inputSchema: object.optional(),
  price: z.looseObject({ type: z.string(), amount: object.optional() }).nullish(),
});
function descriptor(item: z.infer<typeof endpoint>): ToolDescriptor {
  const properties = Object.fromEntries(
    Object.entries(item.input ?? {}).filter(([k]) => ["body", "queryParams", "pathParams"].includes(k)),
  );
  const price = item.price;
  const amount = usd.safeParse(price?.amount);
  return {
    provider: item.provider,
    method: item.method,
    categories: item.categories,
    notes: item.notes,
    endpoint: item.endpoint,
    title: item.displayName || item.description?.split(/[.;] /)[0] || item.provider + item.endpoint,
    description: item.summary || item.displayDescription || item.description || "",
    inputSchema: item.inputSchema ?? { type: "object", properties, additionalProperties: false },
    price: price ? { ...price, amount: amount.success ? amount.data : undefined } : null,
  };
}

const runSchema = z.looseObject({
  runId: z.string().min(1),
  provider: z.string(),
  endpoint: z.string(),
  status: z.enum([
    "READY",
    "RUNNING",
    "STOPPING",
    "COMPLETED",
    "FAILED",
    "BLOCKED",
    "STOPPED",
    "TIMED_OUT",
  ] satisfies RunStatus[]),
  providerResponse: z.object({ httpStatus: z.number().optional(), error: z.unknown().optional() }).optional(),
  cost: z.object({ value: z.number(), currency: z.string() }).nullish(),
  billing: z
    .object({ reportedCost: z.object({ value: z.number(), currency: z.string(), unit: z.string() }).nullish() })
    .nullish(),
  resources: z.array(object).optional(),
  output: z.unknown().optional(),
  createdAt: z.string().optional(),
  completedAt: z.string().nullish(),
});
// The list contains summaries. Use GET /runs/{id} for output and billing.
const runPage = z.object({
  items: z.array(
    z.object({
      runId: z.string().min(1),
      provider: z.string(),
      endpoint: z.string(),
      createdAt: z.iso.datetime({ offset: true }),
      tag: z.string().optional(),
      idempotencyKey: z.string().optional(),
    }),
  ),
  cursor: z.string().nullish(),
});
export type MonidRun = z.infer<typeof runSchema>;
type Options = { signal?: AbortSignal; timeoutMs?: number };
export type RunRequest = {
  provider: string;
  endpoint: string;
  input: ToolInput;
  maxCostMicros: number;
  idempotencyKey: string;
};
export const isPending = (run: MonidRun) => ["READY", "RUNNING", "STOPPING"].includes(run.status);
type Identity = Pick<MonidRun, "provider" | "endpoint">;
function readRun(data: unknown, status: number, retryAfterMs?: number, identity?: Identity, id?: string): MonidRun {
  const run = runSchema.parse(identity && data && typeof data === "object" ? { ...identity, ...data } : data);
  if (
    (identity && (run.provider !== identity.provider || run.endpoint !== identity.endpoint)) ||
    (id && id !== run.runId)
  )
    throw new MonidError("INVALID_RESPONSE");
  if (run.status === "BLOCKED") throw new MonidError("BLOCKED", run);
  if (run.status === "TIMED_OUT") throw new MonidError("TIMEOUT", run);
  if (isPending(run)) return run;
  const { httpStatus, error } = run.providerResponse ?? {};
  if (
    run.status !== "COMPLETED" ||
    status >= 400 ||
    (httpStatus != null && (httpStatus < 200 || httpStatus >= 300)) ||
    error != null
  )
    throw new MonidError("UPSTREAM", run, retryAfterMs, run.providerResponse?.httpStatus ?? status);
  return run;
}

function retryDelay(response: Response) {
  const value = response.headers.get("retry-after");
  if (!value) return;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (Number.isFinite(ms)) return Math.max(0, ms);
}

export class MonidClient {
  constructor(private readonly config: { apiKey: string; fetch?: typeof fetch }) {}

  private async request<T>(
    path: string,
    parse: (data: unknown, status: number, retryAfterMs?: number) => T,
    options: Options,
    body?: unknown,
    key?: string,
  ) {
    if (!this.config.apiKey.trim()) throw new MonidError("BAD_KEY");
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 25_000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
      signal.throwIfAborted();
      const res = await (this.config.fetch ?? fetch)("https://api.monid.ai/v1/" + path, {
        method: body ? "POST" : "GET",
        signal,
        redirect: "error",
        headers: {
          Authorization: "Bearer " + this.config.apiKey,
          ...(!!body && { "Content-Type": "application/json" }),
          ...(key && { "idempotency-key": key }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const retryAfterMs = retryDelay(res);
      const data = await res.json().catch(() => null);
      signal.throwIfAborted();
      // A finished run can have the provider's non-2xx HTTP status and still be billed.
      if (!res.ok && !data?.runId) {
        const code =
          data?.errorCode === "MAX_COST_EXCEEDED"
            ? "MAX_COST_EXCEEDED"
            : res.status === 401 || res.status === 403
              ? "BAD_KEY"
              : res.status === 402
                ? "NO_FUNDS"
                : res.status === 429
                  ? "RATE_LIMIT"
                  : res.status >= 500
                    ? "UPSTREAM"
                    : "REQUEST";
        throw new MonidError(
          code,
          undefined,
          retryAfterMs,
          res.status,
          path === "run" && [400, 401, 402, 403, 404, 422, 429].includes(res.status),
        );
      }
      return { value: parse(data, res.status, retryAfterMs), retryAfterMs };
    } catch (err) {
      if (err instanceof MonidError) throw err;
      if (signal.aborted) throw new MonidError(options.signal?.aborted ? "ABORTED" : "TIMEOUT");
      throw new MonidError(err instanceof z.ZodError ? "INVALID_RESPONSE" : "NETWORK");
    }
  }

  async discover(query: string, options: Options & { limit?: number; readonly?: boolean } = {}) {
    return (
      await this.request(
        "discover/endpoints",
        (data) =>
          z
            .object({ items: z.array(endpoint) })
            .parse(data)
            .items.map(descriptor),
        options,
        { q: query, limit: options.limit ?? 10, readonly: options.readonly },
      )
    ).value;
  }
  async inspect(provider: string, path: string, options: Options = {}) {
    const tool = (
      await this.request("inspect", (data) => descriptor(endpoint.parse(data)), options, { provider, endpoint: path })
    ).value;
    if (tool.provider !== provider || tool.endpoint !== path) throw new MonidError("INVALID_RESPONSE");
    return tool;
  }
  async walletBalance(options: Options = {}) {
    return (
      await this.request("wallet/balance", (data) => z.looseObject({ balance: usd, held: usd }).parse(data), options)
    ).value;
  }
  /** Tagged runs are newest first. Never treat an incomplete search as an empty history. */
  async findRun(identity: Identity, key: string, startedAt: number, options: Options = {}) {
    const params = new URLSearchParams({ tag });
    const deadline = Date.now() + (options.timeoutMs ?? 5000);
    // Allow a small difference between the device and server clocks.
    const earliest = startedAt - 5000;
    const seen = new Set<string>();
    for (;;) {
      const timeoutMs = deadline - Date.now();
      if (timeoutMs <= 0) throw new MonidError("TIMEOUT");
      const { value: page } = await this.request("runs?" + params, (data) => runPage.parse(data), {
        ...options,
        timeoutMs,
      });
      for (const row of page.items) {
        if (row.provider !== identity.provider || row.endpoint !== identity.endpoint) continue;
        if (
          row.idempotencyKey
            ? row.idempotencyKey === key
            : (!row.tag || row.tag === tag) && Date.parse(row.createdAt) >= earliest
        )
          return row.runId;
      }
      if (!page.cursor || page.items.some((row) => Date.parse(row.createdAt) < earliest)) return;
      if (seen.has(page.cursor)) throw new MonidError("INVALID_RESPONSE");
      seen.add(page.cursor);
      params.set("cursor", page.cursor);
    }
  }
  private poll(id: string, options: Options & { identity?: Identity }) {
    return this.request(
      "runs/" + encodeURIComponent(id),
      (data, status, retryAfterMs) => readRun(data, status, retryAfterMs, options.identity, id),
      options,
    );
  }
  async getRun(id: string, options: Options & { identity?: Identity } = {}) {
    return (await this.poll(id, options)).value;
  }

  /** Low-level transport. Commands and widgets use createQueryRunner for policy and accounting. */
  async run(req: RunRequest, options: Options & { onPending?: (run: MonidRun) => Promise<void> } = {}) {
    const { provider, endpoint, input, maxCostMicros, idempotencyKey } = req;
    if (
      !Number.isSafeInteger(maxCostMicros) ||
      maxCostMicros < 0 ||
      !/^([ -~]){1,255}$/.test(idempotencyKey) ||
      !idempotencyKey.trim()
    )
      throw new MonidError("REQUEST");
    const deadline = Date.now() + (options.timeoutMs ?? 25_000);
    const { value, retryAfterMs } = await this.request(
      "run",
      (data, status, retry) => readRun(data, status, retry, { provider, endpoint }),
      options,
      {
        provider,
        endpoint,
        input,
        maxCost: maxCostMicros / 1_000_000,
        tag,
      },
      idempotencyKey,
    );
    if (!isPending(value)) return value;
    await options.onPending?.(value);
    return this.waitForRun(value.runId, {
      signal: options.signal,
      identity: { provider, endpoint },
      timeoutMs: Math.max(0, deadline - Date.now()),
      retryAfterMs,
    });
  }
  async waitForRun(id: string, options: Options & { retryAfterMs?: number; identity?: Identity } = {}) {
    try {
      return await this.wait(id, options);
    } catch (error) {
      if (error instanceof MonidError) error.runId = id;
      throw error;
    }
  }
  private async wait(id: string, options: Options & { retryAfterMs?: number; identity?: Identity }) {
    const deadline = Date.now() + (options.timeoutMs ?? 25_000);
    let delay = options.retryAfterMs ?? 300;
    let backoff = 300;
    while (true) {
      if (options.signal?.aborted) throw new MonidError("ABORTED");
      if (Date.now() + delay >= deadline) throw new MonidError("TIMEOUT");
      try {
        await sleep(delay, undefined, { signal: options.signal });
        const timeoutMs = deadline - Date.now();
        if (timeoutMs <= 0) throw new MonidError("TIMEOUT");
        const { value, retryAfterMs } = await this.poll(id, { ...options, timeoutMs });
        if (!isPending(value)) return value;
        delay = retryAfterMs ?? backoff;
      } catch (err) {
        if (options.signal?.aborted) throw new MonidError("ABORTED");
        if (!(err instanceof MonidError) || err.code !== "RATE_LIMIT") throw err;
        delay = err.retryAfterMs ?? backoff;
      }
      backoff = Math.min(3000, backoff * 2);
    }
  }
}
