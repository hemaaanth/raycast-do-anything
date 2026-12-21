import { isAction, assertSendPolicy } from "../core/ledger/policy";
import { evaluate as expression, evaluateRoot, isElementNode } from "@openuidev/lang-core";
import type { Query, QueryResult, ToolDescriptor } from "../core/contracts";
import { checkBindings, checkRows, checkText } from "./bindings";
import { library } from "./library";
import { bounded, parseProgram } from "./parse";
import { OpenUIError, type ParsedProgram, type EvaluateOptions, type EvaluatedProgram } from "./types";

export function queryKey(query: Query): string {
  return JSON.stringify([query.tool, query.args], (_, value) => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new OpenUIError("INVALID", "Invalid query number.");
    if (value && typeof value === "object" && !Array.isArray(value))
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, value[key]]),
      );
    return value;
  });
}

function requiresConfirmation(tool: ToolDescriptor | string) {
  const endpoint = typeof tool === "string" ? tool.slice(tool.indexOf("/")) : tool.endpoint;
  if (/\/(?:transfer|submit|book)(?:[-_/]|$)/i.test(endpoint)) return true;
  if (typeof tool === "string") return isAction({ endpoint });
  if (/^(DELETE|PATCH|PUT)$/i.test(tool.method ?? "")) return true;
  // An action may throw when there is no approved recipient. Queries have none.
  try {
    return assertSendPolicy(tool, {}, {});
  } catch {
    return true;
  }
}

export async function evaluate(program: string | ParsedProgram, options: EvaluateOptions): Promise<EvaluatedProgram> {
  const input = typeof program === "string" ? parseProgram(program, options) : program;
  const { parsed, sources } = input;
  const streaming = input.streaming || options.streaming === true;
  const { mode, signal, seed, queryRunner, tools } = options;
  const bound = new Map(tools.map((t) => [typeof t === "string" ? t : t.provider + t.endpoint, t]));
  const values = new Map<string, unknown>();
  const ctx = {
    getState: (name: string) => parsed.stateDeclarations[name],
    resolveRef: (name: string) => values.get(name),
  };
  const referenced = sources?.components[parsed.root?.componentId ?? "root"]?.queries ?? [];
  const tile = parsed.root?.props.tile;
  if (
    !streaming &&
    referenced.length &&
    isElementNode(tile) &&
    tile.componentId &&
    !sources?.components[tile.componentId]?.queries.length
  ) {
    throw new OpenUIError("INVALID", "Bind the tile to the result query so it can refresh.");
  }
  // Validate the whole plan before handing even the first query to the caller.
  const plan = bounded(() => {
    const queries = new Map<string, { query: Query; names: string[] }>();
    for (const { statementId, toolAST, argsAST, complete, waitFor } of parsed.queryStatements) {
      if (!complete && streaming) continue;
      const tool = toolAST?.k === "Str" && bound.get(toolAST.v);
      if (!tool) throw new OpenUIError("UNBOUND", "The answer requested a tool that is not connected.");
      if (requiresConfirmation(tool))
        throw new OpenUIError("INVALID", "This tool needs confirmation. Use a Run action instead.");
      if (!referenced.includes(statementId)) continue;
      if (waitFor?.length || argsAST?.k !== "Obj")
        throw new OpenUIError("INVALID", "Use a fixed object for query input.");
      const query = { tool: toolAST.v, args: expression(argsAST, ctx) as Query["args"] };
      const key = queryKey(query);
      const entry = queries.get(key) ?? { query, names: [] as string[] };
      entry.names.push(statementId);
      queries.set(key, entry);
    }
    return queries;
  });
  const dataSources: EvaluatedProgram["dataSources"] = [];
  for (const [key, { query, names }] of plan) {
    signal?.throwIfAborted();
    let result: QueryResult | undefined = seed?.[key];
    if (!result && !streaming) result = await queryRunner(query, { mode, signal });
    for (const name of names) values.set(name, result?.data);
    if (result) {
      const { fetchedAt, fromCache, receipt } = result;
      dataSources.push({ tool: query.tool, fetchedAt, fromCache, receipt });
    }
  }
  signal?.throwIfAborted();
  const root = bounded(() => {
    // Only the agent's preview has a repair turn. Reopening a saved answer
    // may legitimately return an empty set, even after a successful refresh.
    const validate = !streaming && mode === "preview" && values.size > 0;
    if (validate) checkBindings(parsed.root, values, ctx);
    const screen = evaluateRoot(parsed, { ctx, library, store: null });
    if (!streaming && mode !== "widget-refresh") checkText(screen);
    if (validate) checkRows(screen, values);
    return screen;
  });
  // The parser already omits null display nodes. Do not turn those omissions into error rows.
  const optionalDisplay = new Set([
    "Item",
    "Picture",
    "Meta",
    "Tags",
    "Tag",
    "Icon",
    "Accessory",
    "Format",
    "Link",
    "Entry",
  ]);
  const warnings = parsed.meta.errors
    .filter((e) => e.code !== "null-required" || !optionalDisplay.has(e.component ?? ""))
    .map((e) => "Could not show " + (e.component || "part of this answer"));
  if (root && !["List", "Detail", "Grid", "Form"].includes(root.typeName))
    warnings.push("Use a List, Detail, Grid or Form as the screen.");
  return {
    root,
    queries: Array.from(plan.values(), (entry) => entry.query),
    dataSources,
    isLoading: streaming,
    replay: !!options.replay || dataSources.some((s) => s.receipt?.source === "replay"),
    warnings,
  };
}
