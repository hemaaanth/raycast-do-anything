import { evaluate as expression, isElementNode, type ASTNode } from "@openuidev/lang-core";
import { executeBatch, prepareBatch } from "./batch";
import { classifyPrice, type ToolDescriptor, type QueryResult } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import { MonidError } from "../core/monid";
import { evaluate, parseProgram, OpenUIError } from "../openui";
import { bounded } from "../openui/parse";
import { AgentError, prepareInput, modelTool, requiresOwnerApproval } from "./gates";
import { instructions, groupObservation, recentHistory, turn } from "./protocol";
import type { AgentRequest, AgentDeps, AgentSession, AgentEvent, ConfirmRun, Message } from "./types";

function priceLabel(tool: ToolDescriptor) {
  const price = classifyPrice(tool.price);
  if (price.kind === "unsupported") return "Unsupported pricing";
  if (price.kind === "estimate") return `Estimated price, billed per result: ${formatMicros(price.unitPriceMicros)}`;
  return "Price: " + formatMicros(price.amountMicros) + " per call";
}

// Compare like prices only. Preserve discovery relevance for ties.
function comparePrice(left: ToolDescriptor, right: ToolDescriptor) {
  const a = classifyPrice(left.price);
  const b = classifyPrice(right.price);
  if (a.kind === "unsupported") return b.kind === "unsupported" ? 0 : 1;
  if (b.kind === "unsupported") return -1;
  if (a.kind === "exact") return b.kind === "exact" ? a.amountMicros - b.amountMicros : -1;
  return b.kind === "estimate" ? a.unitPriceMicros - b.unitPriceMicros : 1;
}

function candidates(list: ToolDescriptor[], discovered: Map<string, ToolDescriptor>, found = new Set<string>()) {
  return list.toSorted(comparePrice).flatMap((t) => {
    const tool = t.provider + t.endpoint;
    const price = classifyPrice(t.price);
    if (price.kind === "unsupported" || found.has(tool)) return [];
    discovered.set(tool, t);
    found.add(tool);
    return [
      {
        tool,
        description: (modelTool(t).description || t.title).replace(/\s+/g, " ").trim().slice(0, 140),
        price:
          price.kind === "exact"
            ? `exact ${formatMicros(price.amountMicros)} per call`
            : `estimate ${formatMicros(price.unitPriceMicros)} per result`,
        p50Ms: t.p50Ms,
      },
    ];
  });
}

// A search threshold only. The approval and all cost fields use inspected prices.
const comparisonThresholdMicros = 20_000;

// Compare a dominant read once, using the group label rather than argument values.
function priceCheck(runs: ConfirmRun[], total: number, searches: Set<string>) {
  if (runs.length < 2) return;
  const costly = runs.find(
    (r) => r.maxCostMicros > comparisonThresholdMicros && r.maxCostMicros > total - r.maxCostMicros,
  );
  if (!costly) return;
  const query = [costly.purpose, costly.tool.title, costly.tool.description]
    .map((s) => s?.trim().slice(0, 140))
    .find((s) => s && !searches.has(s.toLowerCase()));
  if (query) return { query, tool: costly.tool.provider + costly.tool.endpoint, maxCostMicros: costly.maxCostMicros };
}

// OpenUI stores actions in conditional expressions as Comp nodes until evaluation.
// Check every visible instance, then validate the branches that had no instance.
function* buttons(root: unknown, parsed: unknown): Generator<Record<string, unknown>> {
  const visible = new Set<string>();
  for (const tree of [root, parsed]) {
    const stack = [tree];
    const seen = new Set<object>();
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      if (isElementNode(node)) {
        stack.push(...Object.values(node.props));
        if (node.typeName !== "RunTool") continue;
        if (tree === root && node.componentId) visible.add(node.componentId);
        if (tree === root || !node.componentId || !visible.has(node.componentId)) yield node.props;
        continue;
      }
      if (Array.isArray(node)) {
        for (const child of node) stack.push(child);
        continue;
      }
      // Only the parser produces AST nodes. Plain objects from the seed are data.
      if (tree === root) continue;
      stack.push(...Object.values(node));
      const ast = node as ASTNode;
      if (ast.k !== "Comp" || ast.name !== "RunTool" || (ast.componentId && visible.has(ast.componentId))) continue;
      const [tool, input] = ast.args;
      if (tool?.k !== "Str" || input?.k !== "Obj")
        throw new OpenUIError("INVALID", "Use a fixed tool name and input for a hidden action.");
      const unresolved = (): never => {
        throw new OpenUIError("INVALID", "Use a fixed input for a hidden action.");
      };
      yield { tool: tool.v, input: bounded(() => expression(input, { getState: unresolved, resolveRef: unresolved })) };
    }
  }
}

async function validateProgram(
  text: string,
  tools: ToolDescriptor[],
  seed: Record<string, QueryResult>,
  signal: AbortSignal,
  request: string,
  deps: AgentDeps,
) {
  const parsed = parseProgram(text);
  const invalid = () =>
    new OpenUIError("UNBOUND", "Bind each Query to a successful read using its exact tool and input.");
  const screen = await evaluate(parsed, {
    tools,
    mode: "preview",
    seed,
    signal,
    queryRunner: async () => {
      throw invalid();
    },
  });
  for (const { tool, input } of buttons(screen.root, parsed.parsed)) {
    const descriptor = tools.find((t) => t.provider + t.endpoint === tool);
    if (!descriptor) throw new OpenUIError("UNBOUND", "Use a Run action only for an inspected tool.");
    if (descriptor.provider === "agentmail")
      throw new AgentError("BLOCKED", "Request an email directly so you can review it before sending.");
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new OpenUIError("INVALID", "Supply a valid tool input.");
    await prepareInput(descriptor, input as Record<string, unknown>, request, deps, signal);
  }
  if (!screen.root || screen.warnings.length)
    throw new OpenUIError("INVALID", screen.warnings[0] ?? "No screen found.");
  if (
    (Object.keys(seed).length && !screen.queries.length) ||
    parsed.parsed.queryStatements.length !== screen.queries.length
  )
    throw invalid();
}

export function startAgent(input: AgentRequest, deps: AgentDeps): AgentSession {
  const controller = new AbortController();
  const { signal } = controller;
  let form: { id: string; resolve: (values: Record<string, string>) => void } | undefined;
  let pending: { id: string; resolve: (approved: boolean) => void } | undefined;

  let timer: ReturnType<typeof setTimeout>;
  let remaining: number;
  let started: number;
  function resume() {
    if (signal.aborted) return;
    started = performance.now();
    timer = setTimeout(
      () => cancel(new AgentError("TIMEOUT", "Request timed out. Check receipts before retrying.")),
      remaining,
    );
  }
  function pause() {
    clearTimeout(timer);
    remaining -= performance.now() - started;
  }

  async function* loop(): AsyncGenerator<AgentEvent> {
    if (deps.llm.replay) {
      // Check all screens before emitting even the first recorded preview or approval.
      for (const event of deps.llm.replay) {
        if (event.type === "program")
          await validateProgram(event.text, event.tools, event.seed, signal, input.request, deps);
      }
      for (const event of deps.llm.replay) if (event.type !== "done") yield event;
      return;
    }
    const content = JSON.stringify({ request: input.request });
    const messages: Message[] = [...recentHistory(input.history, content.length), { role: "user", content }];
    const discovered = new Map<string, ToolDescriptor>();
    const inspected = new Map<string, ToolDescriptor>();
    const seed: Record<string, QueryResult> = {};
    const executed = new Set<string>();
    const broadRequest = /\b(?:dossier|overview|comparison|brief\s+(?:for|on|about|covering))\b/i.test(input.request);
    let plannedFacts = 1;
    let reviewedCoverage = false;
    let reviewedPrice = false;
    const searches = new Set<string>();
    let inputRepairs = 0,
      renderRepairs = 0,
      protocolRepairs = 0;
    for (let step = 1; step <= 10; step++) {
      signal.throwIfAborted();
      const id = String(step);
      const tools = [...inspected.values()];
      let action;
      try {
        // Discovery and inspection already supply the planning data. Keep screen
        // examples out of tool choice and include them for rendering and repairs.
        const system = instructions(executed.size || renderRepairs ? tools : [], deps.now());
        action = yield* turn(deps.llm, { system, messages: [...messages], signal }, id);
      } catch (error) {
        if (error instanceof AgentError && error.code === "MALFORMED_OUTPUT" && !protocolRepairs++) {
          messages.push({
            role: "user",
            content: "Return one valid JSON action. For render, put the raw program after the JSON header.",
          });
          continue;
        }
        throw error;
      }
      signal.throwIfAborted();
      messages.push({
        role: "assistant",
        content: action.action === "render" ? '{"action":"render"}\n' + action.program : JSON.stringify(action),
      });
      if (action.action === "ask_user") {
        const answer = new Promise<Record<string, string>>((resolve) => {
          form = { id, resolve };
        });
        pause();
        yield { type: "ask_user", id, question: action.question, fields: action.fields };
        const values = await answer;
        resume();
        signal.throwIfAborted();
        messages.push({ role: "user", content: JSON.stringify({ answers: values }) });
        continue;
      }
      if (action.action === "fail") throw new AgentError("FAILED", action.reason);
      const kind = action.action;
      let dispatched = false;
      let comparing: { id: string; tool: string } | undefined;
      const progress = (
        status: "active" | "done" | "failed",
        label: string,
        detail?: string,
      ): Extract<AgentEvent, { type: "step" }> => ({
        type: "step",
        kind,
        id,
        status,
        label,
        detail,
      });
      try {
        if (action.action === "render") {
          await validateProgram(action.program, tools, seed, signal, input.request, deps);
          yield progress("done", "Screen ready");
          yield { type: "program", text: action.program, tools, seed };
          return;
        }
        if (action.action === "discover") {
          yield progress("active", "Finding tools");
          const queries = [...new Set(action.queries)];
          for (const query of queries) searches.add(query.toLowerCase());
          const lists = await Promise.all(queries.map((q) => deps.monid.discover(q, { limit: 12, signal })));
          // A narrower follow-up search must not erase the original research plan.
          plannedFacts = Math.max(plannedFacts, queries.length);
          const found = new Set<string>();
          const groups = lists.map((list, i) => ({
            query: queries[i],
            tools: candidates(list, discovered, found),
          }));
          messages.push({ role: "user", content: groupObservation("discovered", groups) });
          yield progress("done", `Found ${found.size} tool${found.size === 1 ? "" : "s"}`);
          continue;
        }
        if (action.action === "inspect") {
          const names = [...new Set(action.tools)];
          const matches = names.map((name) => {
            const match = discovered.get(name);
            if (!match) throw new AgentError("INVALID_INPUT", "Discover " + name + " before inspection.");
            return match;
          });
          const checks = names.map((tool, i) => ({ id: names.length === 1 ? id : id + ":" + (i + 1), tool }));
          for (const check of checks) yield { ...progress("active", "Checking inputs and price"), ...check };
          const details = await Promise.all(matches.map((t) => deps.monid.inspect(t.provider, t.endpoint, { signal })));
          const schemas = details.map((tool, i) => {
            const name = names[i];
            if (tool.provider + tool.endpoint !== name) throw new AgentError("UNBOUND", "Tool identity changed.");
            inspected.set(name, tool);
            const model = modelTool(tool);
            return {
              tool: name,
              description: model.description,
              notes: model.notes,
              inputSchema: model.inputSchema,
              price: tool.price,
              pricing: priceLabel(tool),
            };
          });
          messages.push({ role: "user", content: groupObservation("inspected", schemas) });
          for (const [i, check] of checks.entries())
            yield { ...progress("done", schemas[i].pricing, check.tool), ...check };
          continue;
        }

        const { plans, runs, totalMaxCostMicros, needsApproval } = await prepareBatch(
          action.runs,
          inspected,
          executed,
          input.request,
          deps,
          signal,
        );
        // One output can cover several facts. Ask once before approval and never
        // add paid calls automatically or combine a write with reads.
        const checkCoverage = runs.length < plannedFacts || (broadRequest && runs.length === 1);
        if (checkCoverage && !reviewedCoverage && !executed.size && !runs.some((run) => run.isSend)) {
          reviewedCoverage = true;
          const detail =
            plannedFacts > 1
              ? `Checking ${runs.length} ${runs.length === 1 ? "read" : "reads"} against ${plannedFacts} searches.`
              : "Checking whether one read covers the full request.";
          yield { ...progress("done", "Adjusting plan", detail), kind: "inspect" };
          messages.push({
            role: "user",
            content:
              detail +
              " Nothing ran. Check each requested fact and discovery query against the inspected outputs. Discover and inspect the cheapest suitable tools for missing facts, then resubmit all independent reads in ONE run action. Skip redundant calls and keep sends separate.",
          });
          continue;
        }
        const review = !reviewedPrice && !executed.size && priceCheck(runs, totalMaxCostMicros, searches);
        if (review) {
          reviewedPrice = true;
          const { query, tool } = review;
          comparing = { id: id + ":price", tool };
          const check = { type: "step" as const, kind: "discover" as const, ...comparing };
          yield { ...check, status: "active", label: "Checking lower prices" };
          const list = await deps.monid.discover(query, { limit: 12, signal });
          // A per-result rate alone cannot establish a lower total for the same work.
          const alternatives = list.filter((t) => {
            if (requiresOwnerApproval(t) || inspected.has(t.provider + t.endpoint)) return false;
            const price = classifyPrice(t.price);
            return price.kind === "exact" && price.amountMicros < review.maxCostMicros;
          });
          const choices = candidates(alternatives, discovered);
          comparing = undefined;
          yield { ...check, status: "done", label: "Checked lower prices" };
          if (choices.length) {
            messages.push({
              role: "user",
              content:
                "Nothing ran. This second search is for the most expensive read. Compare the results with the original candidates. Inspect only the cheapest suitable alternative. If none fits, keep the original. Resubmit all groups together without another search.\n" +
                groupObservation("discovered", [{ query, replacing: tool, tools: choices }]),
            });
            continue;
          }
        }
        if (needsApproval) {
          const approval = new Promise<boolean>((resolve) => {
            pending = { id, resolve };
          });
          pause();
          yield { type: "confirm_needed", id, runs: structuredClone(runs), totalMaxCostMicros };
          if (!(await approval)) throw new AgentError("DECLINED", "Run declined.");
        }
        signal.throwIfAborted();
        dispatched = true;
        for (const plan of plans) executed.add(plan.key);
        try {
          const results = yield* executeBatch(plans, id, deps, signal, seed);
          if (!results) return;
          messages.push({ role: "user", content: groupObservation("results", results) });
        } finally {
          if (needsApproval) resume();
        }
      } catch (error) {
        if (dispatched) throw error;
        if (comparing) {
          yield { ...progress("failed", "Price check failed"), ...comparing, kind: "discover" };
          throw error;
        }
        const tool =
          (error instanceof AgentError ? error.tool : undefined) ??
          (action.action === "run" ? action.runs.map((r) => r.tool).join(", ") : undefined);
        const reason = error instanceof Error ? error.message : "Check the tool input.";
        const detail = tool ? `Check ${tool}. ${reason}` : reason;
        if (kind === "run") {
          // No runner started. Keep the reason in the recording without marking a tool as failed.
          if (error instanceof AgentError && error.code === "DECLINED") throw error;
          yield { ...progress("done", "Adjusting plan", detail), kind: "inspect", tool };
        } else {
          yield progress(
            "failed",
            {
              inspect: "Inspection failed",
              discover: "Discovery failed",
              render: "Screen validation failed",
            }[kind],
          );
        }
        if (
          (error instanceof OpenUIError && renderRepairs++ < 1) ||
          (error instanceof AgentError &&
            (error.code === "UNSUPPORTED" || (error.code === "INVALID_INPUT" && inputRepairs++ < 1)))
        ) {
          const correction =
            kind === "run"
              ? "Nothing in this batch ran. Fix the named tool or replace it and resubmit the batch. "
              : "Correct the last action. ";
          messages.push({ role: "user", content: correction + detail });
          continue;
        }
        throw error;
      }
    }
    throw new AgentError("STEP_LIMIT", "Reached ten steps. Try a narrower request.");
  }

  function cancel(reason = new AgentError("CANCELLED", "Request cancelled.")) {
    controller.abort(reason);
    form?.resolve({});
    form = undefined;
    pending?.resolve(false);
    pending = undefined;
  }
  async function* events(): AsyncGenerator<AgentEvent> {
    remaining = deps.timeoutMs ?? 120000;
    resume();
    const replay = deps.llm.replay ? { replay: true } : {};
    const iterator = loop();
    // An injected provider may ignore its signal. Stop waiting even then.
    const aborted = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
    try {
      while (true) {
        signal.throwIfAborted();
        const item = await Promise.race([iterator.next(), aborted]);
        if (item.done) break;
        yield item.value;
      }
    } catch (error) {
      if (error instanceof MonidError && error.receipt) yield { type: "receipt", receipt: error.receipt };
      const code = error instanceof Error && "code" in error ? String(error.code) : "FAILED";
      yield {
        type: "error",
        code,
        message: error instanceof Error ? error.message : "Could not finish the request.",
        ...replay,
      };
    } finally {
      clearTimeout(timer);
      cancel();
      void iterator.return(undefined);
    }
    yield { type: "done", ...replay };
  }
  return {
    events: events(),
    cancel: () => cancel(),
    answer(id, values) {
      if (form?.id !== id) return;
      form.resolve({ ...values });
      form = undefined;
    },
    confirm(id, approved) {
      if (pending?.id !== id) return;
      pending.resolve(approved === true);
      pending = undefined;
    },
  };
}
