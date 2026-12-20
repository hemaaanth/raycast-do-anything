import { createHash, randomUUID } from "node:crypto";
import {
  classifyPrice,
  type KV,
  type Query,
  type QueryRunner,
  type QueryResult,
  type Receipt,
  type ToolDescriptor,
  type ToolInput,
} from "../contracts";
import { SpendGuard, assertSendPolicy, isAction, maxCostFor, ownerIdentity, type Owner } from "../ledger";
import { MonidClient, MonidError, type MonidRun } from "./client";

export interface Confirmation {
  query: Query;
  maxCostMicros: number;
  idempotencyKey: string;
  maxResults?: number;
}
export interface PinApproval {
  query: Query;
  maxCostMicros: number;
  dailyCapMicros: number;
  id: string;
}
export interface RunnerOptions extends Owner {
  client: MonidClient;
  kv: KV;
  dailyCapMicros: number;
  timeoutMs?: number;
  confirmation?: Confirmation;
  pin?: PinApproval;
}

function fingerprint(query: Query) {
  const json = JSON.stringify([query.tool, query.args], (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash("sha256").update(json).digest("hex");
}

export function receiptFor(run: MonidRun, maxCostMicros: number, startedAt: number): Receipt {
  const reported = run.billing?.reportedCost;
  const reportedCostMicros =
    reported?.currency === "USD" &&
    reported.unit === "MICRO_DOLLAR" &&
    Number.isSafeInteger(reported.value) &&
    reported.value >= 0
      ? reported.value
      : null;
  return {
    runId: run.runId,
    provider: run.provider,
    endpoint: run.endpoint,
    status: run.status,
    reportedCostMicros,
    maxCostMicros,
    startedAt,
    finishedAt: Date.now(),
    source: "live",
    resources: run.resources,
  };
}

function validateBounds(tool: ToolDescriptor, args: ToolInput, maxResults?: number) {
  const body = (args.body ?? args.queryParams ?? args) as ToolInput;
  if (
    tool.price?.type === "PER_CALL" &&
    /(?:per page|further page|additional page|extra page)/i.test(JSON.stringify([tool.price.notes, tool.notes]))
  ) {
    const depth = body.depth ?? 100;
    if (typeof depth !== "number" || depth > 100 || (body.max_crawl_pages ?? 1) !== 1 || "page_token" in body)
      throw new Error("Only one page can be approved for this tool.");
  }
  if (tool.price?.type === "PER_RESULT") {
    if (tool.price.flatFee) throw new Error("This tool also has a flat fee. Combined pricing is not supported.");
    if (tool.endpoint === "/send-messages" && typeof body.to === "string") return;
    const limit = body.maxResults ?? body.max_results ?? body.limit ?? body.numResults;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || !maxResults || limit > maxResults)
      throw new Error("Set a result limit in the tool input within the approved maximum.");
  }
}

export function createQueryRunner(options: RunnerOptions): QueryRunner {
  const { kv, client, dailyCapMicros } = options;
  const confirmation = structuredClone(options.confirmation);
  const pin = structuredClone(options.pin);
  const guard = new SpendGuard(kv, dailyCapMicros);
  return async (raw, { mode, signal }) => {
    const query: Query = JSON.parse(JSON.stringify(raw));
    if (!["interactive", "preview", "widget-refresh"].includes(mode)) throw new Error("Invalid query mode.");
    const split = query.tool.indexOf("/");
    if (split < 1) throw new Error("Use a Monid provider and endpoint.");
    const provider = query.tool.slice(0, split),
      endpoint = query.tool.slice(split);
    const hash = fingerprint(query),
      cacheKey = "monid:cache:" + hash;
    const cached = async (reason: Error) => {
      const hit = await kv.get<QueryResult>(cacheKey);
      if (hit) return { ...hit, fromCache: true };
      throw reason;
    };
    const blocked = new Error("Actions require a new interactive confirmation.");
    if (mode === "preview") {
      if (isAction({ endpoint })) throw blocked;
      return cached(new Error("No saved result for this query."));
    }
    if (mode === "widget-refresh" && (!pin || fingerprint(pin.query) !== hash)) {
      if (isAction({ endpoint })) throw blocked;
      return cached(new Error("Approve this query before refreshing."));
    }
    if (mode === "interactive" && confirmation && fingerprint(confirmation.query) !== hash) throw blocked;
    const deadline = Date.now() + (options.timeoutMs ?? 25_000);
    const requestOptions = () => {
      const timeoutMs = deadline - Date.now();
      if (timeoutMs <= 0) throw new MonidError("TIMEOUT");
      return { signal, timeoutMs };
    };
    const tool = await client.inspect(provider, endpoint, requestOptions());
    const input = query.args;
    const body = (input.body ?? input) as ToolInput;
    const spaceId = typeof body.spaceId === "string" ? body.spaceId : undefined;
    const spaceKey = (id: string) => "monid:photon:" + id;
    const approvedSpace = spaceId && ownerIdentity(await kv.get(spaceKey(spaceId)), options) ? spaceId : undefined;
    const action = assertSendPolicy(tool, input, options, approvedSpace);
    if (action && (mode !== "interactive" || !confirmation)) throw blocked;
    const price = classifyPrice(tool.price);
    if (mode === "widget-refresh" && (price.kind !== "exact" || price.amountMicros !== pin?.maxCostMicros))
      return cached(new Error("The refresh price changed. Review the pin again."));
    const maxCostMicros = maxCostFor(tool.price, confirmation?.maxResults);
    validateBounds(tool, input, confirmation?.maxResults);
    if (mode === "interactive") {
      if (!confirmation && (maxCostMicros > 0 || price.kind === "estimate"))
        return cached(new Error("Confirm this run and its price first."));
      if (confirmation && confirmation.maxCostMicros !== maxCostMicros)
        throw new Error("The price changed. Confirm again.");
    }
    const refresh = mode === "widget-refresh";
    const idempotencyKey = refresh || !confirmation ? randomUUID() : confirmation.idempotencyKey;
    if (!/^[!-~]{1,128}$/.test(idempotencyKey)) throw new Error("Invalid confirmation key.");
    let reservation;
    try {
      reservation = await guard.check(
        { mode, id: idempotencyKey, fingerprint: hash, maxCostMicros, pinId: refresh ? pin?.id : undefined },
        refresh ? pin?.dailyCapMicros : undefined,
      );
    } catch (error) {
      if (refresh && error instanceof Error) return cached(error);
      throw error;
    }
    let run: MonidRun;
    try {
      run = await client.run({ provider, endpoint, input, maxCostMicros, idempotencyKey }, requestOptions());
    } catch (error) {
      if (error instanceof MonidError && error.run) {
        error.receipt = receiptFor(error.run, maxCostMicros, reservation.startedAt);
        await guard.settle(reservation, error.receipt);
      } else if (error instanceof MonidError && error.rejectedPost) {
        await guard.settle(reservation);
      }
      // A lost response is not proof the run failed. Retain its hold for an idempotent retry.
      throw error;
    }
    const receipt = receiptFor(run, maxCostMicros, reservation.startedAt);
    await guard.settle(reservation, receipt);
    const result = { data: run.output, fetchedAt: receipt.finishedAt, fromCache: false, receipt };
    if (!action) await kv.set(cacheKey, result);
    if (provider === "photon" && endpoint === "/assignments/create" && action && confirmation) {
      const output = run.output as ToolInput | undefined;
      const owner = ownerIdentity(body.handle, options);
      if (owner && typeof output?.spaceId === "string" && ownerIdentity(output.handle, options) === owner)
        await kv.set(spaceKey(output.spaceId), owner);
    }
    return result;
  };
}
