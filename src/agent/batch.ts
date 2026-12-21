import { randomUUID } from "node:crypto";
import { classifyPrice, type QueryContext, type QueryResult, type ToolDescriptor } from "../core/contracts";
import { assertMicros, maxCostFor } from "../core/ledger";
import { batchContexts, MonidError } from "../core/monid";
import { queryKey } from "../openui";
import { AgentError, emailTool, prepareInput, requiresOwnerApproval } from "./gates";
import type { RunRequest } from "./protocol";
import type { AgentDeps, AgentEvent, ConfirmRun, Confirmation } from "./types";

interface Plan {
  key: string;
  run: ConfirmRun;
  confirmation: Confirmation;
}

export async function prepareBatch(
  requests: RunRequest[],
  inspected: Map<string, ToolDescriptor>,
  executed: Set<string>,
  request: string,
  deps: AgentDeps,
  signal: AbortSignal,
  usedRuns = executed.size,
) {
  if (usedRuns + requests.length > 6)
    throw new AgentError("RUN_LIMIT", "Reached the limit of six tool runs.", requests[6 - usedRuns].tool);
  const descriptors = requests.map(({ tool }) => {
    const descriptor = inspected.get(tool);
    if (!descriptor) throw new AgentError("INVALID_INPUT", "Inspect this tool before running it.", tool);
    return descriptor;
  });
  const mixed = (tool: string) =>
    new AgentError("INVALID_INPUT", "Sends and other writes must run alone. Batch only independent reads.", tool);
  const write = descriptors.findIndex(requiresOwnerApproval);
  if (requests.length > 1 && write !== -1) throw mixed(requests[write].tool);

  const plans: Plan[] = [];
  let totalMaxCostMicros = 0;
  for (const [i, item] of requests.entries()) {
    signal.throwIfAborted();
    const email = item.tool === emailTool;
    const maxResults = email ? 1 : item.maxResults;
    const unsupported = new AgentError(
      "UNSUPPORTED",
      "Unsupported pricing. Choose an exact per-call alternative.",
      item.tool,
    );
    if (!email && classifyPrice(descriptors[i].price).kind === "unsupported") throw unsupported;
    let prepared;
    try {
      prepared = await prepareInput(descriptors[i], item.input, request, deps, signal, maxResults);
    } catch (error) {
      if (error instanceof AgentError) throw new AgentError(error.code, error.message, item.tool);
      throw error;
    }
    if (prepared.isSend && requests.length > 1) throw mixed(item.tool);
    // Owner email setup returns a fresh inspect. Only its price can authorize this send.
    const { price } = prepared.tool;
    const classification = classifyPrice(price);
    if (classification.kind === "unsupported") throw unsupported;
    if (email && (classification.kind !== "estimate" || price?.flatFee))
      throw new AgentError(
        "BLOCKED",
        "Email needs a per-recipient price. Check the tool price before trying again.",
        item.tool,
      );
    if (classification.kind === "estimate" && !maxResults)
      throw new AgentError("INVALID_INPUT", "Set maxResults before using a per-result tool.", item.tool);
    const maxCostMicros = maxCostFor(price, maxResults);
    totalMaxCostMicros += maxCostMicros;
    assertMicros(totalMaxCostMicros);
    const query = { tool: item.tool, args: prepared.input };
    const key = queryKey(query);
    if (executed.has(key) || plans.some((plan) => plan.key === key))
      throw new AgentError("INVALID_INPUT", "Duplicate run. Request each input once.", item.tool);
    const limits = { idempotencyKey: randomUUID(), maxCostMicros, maxResults };
    plans.push({
      key,
      run: { ...prepared, classification, purpose: item.purpose, ...limits },
      confirmation: { query, ...limits },
    });
  }
  const runs = plans.map((plan) => plan.run);
  const needsApproval = totalMaxCostMicros > 0 || runs.some((r) => r.isSend || r.classification.kind === "estimate");
  return { plans, runs, totalMaxCostMicros, needsApproval };
}

async function execute(plan: Plan, index: number, deps: AgentDeps, context: QueryContext) {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const runner = deps.makeQueryRunner(plan.confirmation);
    const result = await runner(plan.confirmation.query, context);
    if (plan.confirmation.query.tool === emailTool && !result.receipt)
      throw new AgentError("MISSING_RECEIPT", "Check Monid Receipts before retrying this email.");
    return { index, result, ms: elapsed(), receipt: result.receipt };
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 180) : "Tool run failed.";
    const code = error instanceof Error && "code" in error ? String(error.code) : "FAILED";
    const receipt = error instanceof MonidError ? error.receipt : undefined;
    return { index, error: new AgentError(code, detail), ms: elapsed(), receipt };
  }
}

// Dispatch together. Stream receipts as calls settle, but preserve request order for the model.
export async function* executeBatch(
  plans: Plan[],
  id: string,
  deps: AgentDeps,
  signal: AbortSignal,
  seed: Record<string, QueryResult>,
  scriptContext?: QueryContext,
) {
  const steps = plans.map(({ confirmation }, i) => ({
    type: "step" as const,
    kind: "run" as const,
    id: plans.length === 1 ? id : id + ":" + (i + 1),
    tool: confirmation.query.tool,
  }));
  for (const step of steps) yield { ...step, status: "active", label: "Running " + step.tool } satisfies AgentEvent;
  signal.throwIfAborted();
  const contexts =
    plans.length > 1
      ? batchContexts(
          plans.map((plan) => plan.confirmation.maxCostMicros),
          signal,
        )
      : [];
  const pending = new Map<number, ReturnType<typeof execute>>();
  for (const [i, plan] of plans.entries()) {
    const context = contexts[i];
    // A failed preflight must wake peers waiting for the shared spending check.
    pending.set(
      i,
      execute(plan, i, deps, scriptContext ?? context ?? { mode: "interactive", signal }).finally(() =>
        context?.finish(),
      ),
    );
  }
  const outcomes: Awaited<ReturnType<typeof execute>>[] = [];
  while (pending.size) {
    const outcome = await Promise.race(pending.values());
    const { index, ms, receipt, error } = outcome;
    if (error?.code === "DAILY_LIMIT") throw error;
    pending.delete(index);
    outcomes[index] = outcome;
    const step = steps[index];
    if (receipt) yield { type: "receipt", receipt } satisfies AgentEvent;
    if (error) {
      yield { ...step, status: "failed", label: "Run failed", detail: error.message, ms } satisfies AgentEvent;
    } else {
      const cost = receipt?.reportedCostMicros;
      yield {
        ...step,
        status: "done",
        label: step.tool === emailTool ? "Email submitted" : "Ran " + step.tool,
        ms,
        ...(cost == null ? {} : { costMicros: cost }),
      } satisfies AgentEvent;
    }
  }
  if (outcomes.every((o) => o.error)) throw outcomes[0].error;
  // Email is always a single run. Its receipt ends the turn without another model call.
  if (steps[0].tool === emailTool) return;
  return outcomes.map(({ error, result }, i) => {
    const tool = steps[i].tool;
    if (error) return { failed: tool, reason: error.message, code: error.code };
    const read = !plans[i].run.isSend;
    if (read) seed[plans[i].key] = result;
    return { completed: tool, read, data: result.data };
  });
}
