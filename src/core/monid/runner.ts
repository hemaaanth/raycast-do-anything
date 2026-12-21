import { createHash, randomUUID } from "node:crypto";
import {
  classifyPrice,
  type KV,
  type Query,
  type QueryRunner,
  type QueryContext,
  type QueryResult,
  type ToolDescriptor,
  type ToolInput,
} from "../contracts";
import {
  Ledger,
  SpendGuard,
  assertSendPolicy,
  ownerRouting,
  isAction,
  maxCostFor,
  type Owner,
  type Reservation,
} from "../ledger";
import { MonidClient, MonidError } from "./client";
import { ScriptContext, scriptRead } from "./script";
import { runReserved } from "./execute";
import { ownerEmailInput } from "./agentmail";
import { ownerMessageInput } from "./photon";
export { receiptFor } from "./execute";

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

export function validateBounds(tool: ToolDescriptor, args: ToolInput, maxResults?: number) {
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

interface CheckedRun {
  kv: KV;
  dailyCapMicros: number;
  request: Reservation;
  deadline: number;
}

// Each read performs its free checks in parallel. No POST starts until the ledger
// has reserved every eligible read under one lock. A failed inspect leaves no hold.
class BatchContext implements QueryContext {
  readonly mode = "interactive";
  private submitted = false;
  constructor(
    readonly signal: AbortSignal,
    private submit: (run?: CheckedRun) => void,
    private holds: Promise<Awaited<ReturnType<SpendGuard["checkBatch"]>>>,
  ) {}

  async reserve(run: CheckedRun) {
    if (this.submitted) throw new Error("This batch slot has already been used.");
    this.submitted = true;
    this.submit(run);
    const reservation = (await this.holds).find((row) => row.id === run.request.id);
    if (!reservation) throw new Error("Missing batch reservation.");
    return reservation;
  }

  finish() {
    if (!this.submitted) this.submit();
    this.submitted = true;
  }
}

export function batchContexts(caps: number[], signal: AbortSignal) {
  const submit: ((run?: CheckedRun) => void)[] = [];
  const checks = caps.map(() => new Promise<CheckedRun | undefined>((resolve) => submit.push(resolve)));
  const holds = Promise.all(checks).then((entries) => {
    const runs = entries.filter((entry) => entry !== undefined);
    if (!runs.length) return [];
    signal.throwIfAborted();
    const { kv, dailyCapMicros } = runs[0];
    if (runs.some((r) => r.kv !== kv || r.dailyCapMicros !== dailyCapMicros))
      throw new Error("All runs must use the same spending ledger and limit.");
    if (runs.some((r) => r.deadline <= Date.now())) throw new MonidError("TIMEOUT");
    const skippedMicros = entries.reduce((sum, entry, i) => (entry ? sum : sum + caps[i]), 0);
    return new SpendGuard(kv, dailyCapMicros).checkBatch(
      runs.map((r) => r.request),
      skippedMicros,
    );
  });
  return submit.map((resolve) => new BatchContext(signal, resolve, holds));
}

export function createQueryRunner(options: RunnerOptions): QueryRunner {
  const { kv, client, dailyCapMicros } = options;
  const confirmation = structuredClone(options.confirmation);
  const pin = structuredClone(options.pin);
  const guard = new SpendGuard(kv, dailyCapMicros);
  return async (raw, context) => {
    const { mode, signal } = context;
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
      if (hit) {
        return mode === "widget-refresh"
          ? { ...hit, fromCache: true, cacheReason: reason.message }
          : { ...hit, fromCache: true };
      }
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
    await new Ledger(kv, client).reconcile(signal, Math.min(2000, requestOptions().timeoutMs));
    const tool = await client.inspect(provider, endpoint, requestOptions());
    if (context instanceof ScriptContext && (!confirmation || !scriptRead(tool))) throw blocked;
    let input = query.args;
    const price = classifyPrice(tool.price);
    if (provider === "photon" && ["/assignments/create", "/users/create", "/spaces/create"].includes(endpoint))
      throw new Error("Use the iMessage setup screen to connect your own number.");
    if (provider === "agentmail") {
      if (endpoint === "/send-messages") {
        if (mode !== "interactive" || !confirmation) throw blocked;
        if (tool.method !== "POST" || price.kind !== "estimate" || confirmation.maxResults !== 1)
          throw new Error("Confirm a single per-result email with maxResults set to 1.");
        input = await ownerEmailInput(kv, options.ownerEmail, tool, input);
      } else if (
        endpoint === "/create-inboxes" ||
        tool.method !== "GET" ||
        price.kind !== "exact" ||
        price.amountMicros !== 0
      ) {
        throw new Error("Use email setup to create an inbox. Only free AgentMail reads and owner email are supported.");
      }
    }
    const message = provider === "photon" && endpoint === "/messages/send";
    if (message) {
      if (mode !== "interactive" || !confirmation) throw blocked;
      if (price.kind !== "exact" || price.amountMicros !== 0)
        throw new Error("iMessage is available only when Monid reports a free call.");
      assertSendPolicy(tool, input, options);
      input = await ownerMessageInput(kv, options.ownerPhone || options.ownerEmail, input);
    }
    const action = message || assertSendPolicy(tool, input, options);
    if (action && context instanceof ScriptContext) throw blocked;
    if (action && (mode !== "interactive" || !confirmation)) throw blocked;
    if (action && !message) input = ownerRouting(input, options);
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
    if (typeof idempotencyKey !== "string" || !/^[!-~]{1,128}$/.test(idempotencyKey))
      throw new Error("Invalid confirmation key.");
    let reservation;
    try {
      const request = {
        mode,
        id: idempotencyKey,
        fingerprint: fingerprint({ tool: query.tool, args: input }),
        maxCostMicros,
        pinId: refresh ? pin?.id : undefined,
      };
      reservation =
        context instanceof BatchContext
          ? await context.reserve({ kv, dailyCapMicros, request, deadline })
          : context instanceof ScriptContext
            ? await context.reserve(kv, dailyCapMicros, tool, request)
            : await guard.check(request, refresh ? pin?.dailyCapMicros : undefined);
    } catch (error) {
      if (refresh && error instanceof Error) return cached(error);
      throw error;
    }
    const runOptions = requestOptions();
    if (context instanceof ScriptContext) context.dispatch(reservation.id);
    const { run, receipt } = await runReserved(
      client,
      guard,
      reservation,
      { provider, endpoint, input, maxCostMicros, idempotencyKey },
      runOptions,
    );
    const result = { data: run.output, fetchedAt: receipt.finishedAt, fromCache: false, receipt };
    if (!action) await kv.set(cacheKey, result);
    return result;
  };
}
