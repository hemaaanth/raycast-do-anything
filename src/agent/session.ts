import { evaluate as expression, isElementNode, type ASTNode } from "@openuidev/lang-core";
import { randomUUID } from "node:crypto";
import { classifyPrice, type ActionIntent, type ToolDescriptor, type QueryResult } from "../core/contracts";
import { maxCostFor, formatMicros } from "../core/ledger";
import { MonidError } from "../core/monid";
import { evaluate, parseProgram, queryKey, OpenUIError } from "../openui";
import { bounded } from "../openui/parse";
import { AgentError, prepareInput, modelTool, emailTool } from "./gates";
import { instructions, observation, recentHistory, turn } from "./protocol";
import type { AgentRequest, AgentDeps, AgentSession, AgentEvent, Message } from "./types";

function priceLabel(tool: ToolDescriptor) {
  const price = classifyPrice(tool.price);
  if (price.kind === "unsupported") return "Unsupported pricing";
  if (price.kind === "estimate") return "Estimated price, billed per result · " + formatMicros(price.unitPriceMicros);
  return "Price: " + formatMicros(price.amountMicros) + " per call";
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
    const content = JSON.stringify({ request: input.request, selection: input.selection?.slice(0, 8000) });
    const messages: Message[] = [...recentHistory(input.history, content.length), { role: "user", content }];
    const discovered = new Map<string, ToolDescriptor>();
    const inspected = new Map<string, ToolDescriptor>();
    const seed: Record<string, QueryResult> = {};
    const executed = new Set<string>();
    let inputRepairs = 0,
      renderRepairs = 0,
      protocolRepairs = 0;
    for (let step = 1; step <= 8; step++) {
      signal.throwIfAborted();
      const id = String(step);
      const tools = [...inspected.values()];
      let action;
      try {
        action = yield* turn(
          deps.llm,
          { system: instructions(tools, deps.now()), messages: [...messages], signal },
          id,
        );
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
      const progress = (status: "active" | "done" | "failed", label: string, detail?: string): AgentEvent => ({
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
          const list = await deps.monid.discover(action.q, { limit: 8, signal });
          for (const tool of list) discovered.set(tool.provider + tool.endpoint, tool);
          messages.push({
            role: "user",
            content: observation(
              list.map((t) => ({
                tool: t.provider + t.endpoint,
                title: t.title,
                description: modelTool(t).description.slice(0, 400),
                price: t.price,
              })),
            ),
          });
          yield progress("done", `Found ${list.length} tool${list.length === 1 ? "" : "s"}`);
          continue;
        }
        if (action.action === "inspect") {
          yield progress("active", "Checking inputs and price");
          const match = discovered.get(action.tool);
          if (!match) throw new AgentError("INVALID_INPUT", "Discover the tool before inspection.");
          const tool = await deps.monid.inspect(match.provider, match.endpoint, { signal });
          if (tool.provider + tool.endpoint !== action.tool) throw new AgentError("UNBOUND", "Tool identity changed.");
          inspected.set(action.tool, tool);
          messages.push({
            role: "user",
            content: observation({
              tool: action.tool,
              inputSchema: modelTool(tool).inputSchema,
              price: tool.price,
              pricing: priceLabel(tool),
            }),
          });
          yield progress("done", priceLabel(tool), action.tool);
          continue;
        }

        yield progress("active", "Checking tool input");
        const descriptor = inspected.get(action.tool);
        if (!descriptor) throw new AgentError("INVALID_INPUT", "Inspect the discovered tool first.");
        if (executed.size >= 3) throw new AgentError("RUN_LIMIT", "Reached the limit of three tool runs.");
        const { tool, ...prepared } = await prepareInput(
          descriptor,
          action.input,
          input.request,
          deps,
          signal,
          action.maxResults,
        );
        const classification = classifyPrice(tool.price);
        const email = action.tool === emailTool;
        if (email && (classification.kind !== "estimate" || tool.price?.flatFee))
          throw new AgentError(
            "BLOCKED",
            "Email needs a per-recipient price. Check the tool price before trying again.",
          );
        if (classification.kind === "unsupported")
          throw new AgentError("UNSUPPORTED", "Unsupported pricing. Pick another tool.");
        const maxResults = email ? 1 : action.maxResults;
        if (classification.kind === "estimate" && !maxResults)
          throw new AgentError("INVALID_INPUT", "Set maxResults before using a per-result tool.");
        const maxCostMicros = maxCostFor(tool.price, maxResults);
        const intent: Extract<ActionIntent, { type: "run_tool" }> = {
          type: "run_tool",
          provider: tool.provider,
          endpoint: tool.endpoint,
          input: prepared.input,
        };
        const query = { tool: intent.provider + intent.endpoint, args: intent.input };
        const key = queryKey(query);
        if (executed.has(key)) throw new AgentError("INVALID_INPUT", "Already run. Render the existing result.");
        const idempotencyKey = randomUUID();
        const needsApproval = prepared.isSend || classification.kind === "estimate" || maxCostMicros > 0;
        if (needsApproval) {
          const approval = new Promise<boolean>((resolve) => {
            pending = { id, resolve };
          });
          pause();
          yield {
            type: "confirm_needed",
            id,
            tool: structuredClone(tool),
            ...structuredClone(prepared),
            classification,
            maxCostMicros,
            maxResults,
            idempotencyKey,
          };
          if (!(await approval)) throw new AgentError("DECLINED", "Run declined.");
        }
        signal.throwIfAborted();
        yield progress("active", "Running " + action.tool);
        signal.throwIfAborted();
        // Keep the agent timer paused through an approved run. The runner owns its deadline.
        let result: QueryResult;
        try {
          const runner = deps.makeQueryRunner({ query, idempotencyKey, maxCostMicros, maxResults });
          result = await runner(query, { mode: "interactive", signal });
        } finally {
          if (needsApproval) resume();
        }
        executed.add(key);
        if (result.receipt) yield { type: "receipt", receipt: result.receipt };
        if (email) {
          // The receipt is the final screen. Do not pass send output back to the model.
          if (!result.receipt)
            throw new AgentError("MISSING_RECEIPT", "Check Monid Receipts before retrying this email.");
          yield progress("done", "Email submitted");
          return;
        }
        if (!prepared.isSend) seed[key] = result;
        messages.push({
          role: "user",
          content: observation({ completed: action.tool, read: !prepared.isSend, data: result.data }),
        });
        yield progress("done", "Ran " + action.tool);
      } catch (error) {
        yield progress(
          "failed",
          {
            run: "Run stopped",
            inspect: "Inspection failed",
            discover: "Discovery failed",
            render: "Screen validation failed",
          }[kind],
        );
        if (
          (error instanceof OpenUIError && renderRepairs++ < 1) ||
          (error instanceof AgentError &&
            (error.code === "UNSUPPORTED" || (error.code === "INVALID_INPUT" && inputRepairs++ < 1)))
        ) {
          messages.push({ role: "user", content: "Correct the last action. " + error.message });
          continue;
        }
        throw error;
      }
    }
    throw new AgentError("STEP_LIMIT", "Reached eight steps. Try a narrower request.");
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
