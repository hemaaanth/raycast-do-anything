import { randomUUID } from "node:crypto";
import { classifyPrice, type QueryResult, type ToolDescriptor } from "../core/contracts";
import { assertMicros } from "../core/ledger";
import { ScriptContext, scriptRead } from "../core/monid/script";
import { executeBatch, prepareBatch } from "./batch";
import { AgentError, requiresOwnerApproval } from "./gates";
import { groupObservation, type ScriptAction } from "./protocol";
import { purpose } from "./purpose";
import { sandbox, scriptDeadlineMs } from "./sandbox";
import type { AgentDeps, AgentEvent, ConfirmRun } from "./types";

type ScriptRun = ConfirmRun & { maxCalls: number };

export async function prepareScript(
  action: ScriptAction,
  inspected: Map<string, ToolDescriptor>,
  searches: Map<string, string>,
  usedRuns: number,
  deps: AgentDeps,
  signal: AbortSignal,
) {
  const count = action.tools.reduce((n, item) => n + item.maxCalls, 0);
  if (usedRuns + count > 6) throw new AgentError("RUN_LIMIT", "Reached the limit of six tool runs.");
  const searchNames = new Set<string>();
  let totalMaxCostMicros = 0;
  const runs: ScriptRun[] = action.tools.map(({ tool: name, maxCalls }) => {
    const tool = inspected.get(name);
    const q = searches.get(name);
    if (!tool || !q) throw new AgentError("INVALID_INPUT", "Inspect this tool before using it in a script.", name);
    if (action.tools.filter((item) => item.tool === name).length > 1)
      throw new AgentError("INVALID_INPUT", "List a tool once with its full maxCalls.", name);
    if (!scriptRead(tool) || requiresOwnerApproval(tool))
      throw new AgentError("BLOCKED", "Sends and writes cannot run inside a script.", name);
    const classification = classifyPrice(tool.price);
    if (classification.kind !== "exact")
      throw new AgentError("UNSUPPORTED", "Scripts require exact per-call pricing.", name);
    const maxCostMicros = classification.amountMicros * maxCalls;
    totalMaxCostMicros += maxCostMicros;
    assertMicros(totalMaxCostMicros);
    searchNames.add(q);
    const suffix = maxCalls === 1 ? "up to 1 call" : "up to " + maxCalls + " calls";
    const label = purpose.safeParse(tool.title.split(/[,.;]/, 1)[0]);
    const description = (label.success && label.data) || action.purpose || "Read";
    const limit = 46 - suffix.length;
    const title =
      description.length <= limit ? description : description.slice(0, limit - 1).replace(/\s+\S*$/, "") + "…";
    return {
      tool,
      maxCalls,
      classification,
      maxCostMicros,
      purpose: title + ", " + suffix,
      input: {},
      isSend: false,
      idempotencyKey: randomUUID(),
    };
  });

  // A POST can be a read. Require positive evidence from the catalog instead of
  // trusting method, description, or the model's interpretation of either.
  const lists = await Promise.all(
    [...searchNames].map((q) => deps.monid.discover(q, { readonly: true, limit: 12, signal })),
  );
  const reads = new Set(lists.flat().map((tool) => tool.provider + tool.endpoint));
  for (const { tool } of runs) {
    const name = tool.provider + tool.endpoint;
    if (!reads.has(name)) throw new AgentError("INVALID_INPUT", "Monid did not verify this tool as read-only.", name);
  }
  return { body: action.body, runs, count, totalMaxCostMicros, needsApproval: totalMaxCostMicros > 0 };
}

export async function* executeScript(
  body: string,
  runs: ScriptRun[],
  id: string,
  request: string,
  deps: AgentDeps,
  parent: AbortSignal,
  executed: Set<string>,
  seed: Record<string, QueryResult>,
): AsyncGenerator<AgentEvent, string> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(scriptDeadlineMs)]);
  const context = new ScriptContext(runs, signal);
  const allowed = new Map(runs.map(({ tool }) => [tool.provider + tool.endpoint, tool]));
  const counts = runs.map(() => 0);
  const script = sandbox(body, signal);
  const successes: { completed: string; input: unknown; read: true; data: unknown }[] = [];
  const failures: { failed: string; reason: string }[] = [];
  try {
    let step = await script.next();
    while (!step.done) {
      const call = step.value;
      const key = context.take(call.tool);
      const index = runs.findIndex(({ tool }) => tool.provider + tool.endpoint === call.tool);
      const base = runs.length === 1 ? id : id + ":" + (index + 1);
      const ordinal = ++counts[index];
      const stepId = ordinal === 1 ? base : base + ":" + ordinal;
      let reply;
      try {
        const {
          plans: [plan],
        } = await prepareBatch([call], allowed, executed, request, deps, signal);
        if (plan.run.isSend || plan.run.classification.kind !== "exact")
          throw new AgentError("BLOCKED", "Only exact-price reads can run in scripts.");
        plan.confirmation.idempotencyKey = key;
        executed.add(plan.key);
        yield* executeBatch([plan], stepId, deps, signal, seed, context);
        const data = seed[plan.key].data;
        successes.push({ completed: call.tool, input: plan.confirmation.query.args, read: true, data });
        reply = { data };
      } catch (error) {
        if (error instanceof AgentError && error.code === "DAILY_LIMIT") throw error;
        signal.throwIfAborted();
        const reason = error instanceof Error ? error.message.slice(0, 180) : "Tool call failed.";
        failures.push({ failed: call.tool, reason });
        reply = { error: reason };
      }
      step = await script.next(reply);
    }
    // Give the model the script's compact answer and the exact arguments it
    // needs for Query. Only the seed retains every original response.
    return groupObservation("results", [
      { script: step.value },
      ...successes.map(({ completed, input, read }) => ({ completed, input, read })),
      ...failures,
    ]);
  } catch (error) {
    parent.throwIfAborted();
    if (error instanceof AgentError && error.code === "DAILY_LIMIT") throw error;
    const reason = signal.aborted
      ? "Script timed out."
      : error instanceof Error
        ? error.message.slice(0, 200)
        : "Script failed.";
    return groupObservation("results", [{ scriptError: reason }, ...successes, ...failures]);
  } finally {
    try {
      await script.return(undefined);
    } finally {
      await context.release();
    }
  }
}
