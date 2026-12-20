import { isAction } from "../core/ledger/policy";
import { evaluate as expression, evaluateRoot } from "@openuidev/lang-core";
import type { Query, QueryResult } from "../core/contracts";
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

export async function evaluate(program: string | ParsedProgram, options: EvaluateOptions): Promise<EvaluatedProgram> {
  const { parsed, sources, streaming } = typeof program === "string" ? parseProgram(program, options) : program;
  const { mode, signal, seed, queryRunner, tools } = options;
  const bound = new Map<string, Parameters<typeof isAction>[0]>(
    tools.map((t) =>
      typeof t === "string"
        ? ([t, { endpoint: t.slice(t.indexOf("/")), method: undefined }] as const)
        : ([t.provider + t.endpoint, t] as const),
    ),
  );
  const values = new Map<string, unknown>();
  const ctx = {
    getState: (name: string) => parsed.stateDeclarations[name],
    resolveRef: (name: string) => values.get(name),
  };
  const referenced = sources?.components[parsed.root?.componentId ?? "root"]?.queries ?? [];
  // Validate the whole plan before handing even the first query to the caller.
  const plan = bounded(() => {
    const queries = new Map<string, { query: Query; names: string[] }>();
    for (const { statementId, toolAST, argsAST, complete, waitFor } of parsed.queryStatements) {
      if (!complete && streaming) continue;
      const tool = toolAST?.k === "Str" && bound.get(toolAST.v);
      if (!tool) throw new OpenUIError("UNBOUND", "The answer requested a tool that is not connected.");
      if (
        isAction(tool) ||
        /^(DELETE|PATCH|PUT)$/i.test(tool.method ?? "") ||
        /\/(?:transfer|submit|book)(?:[-_/]|$)/i.test(tool.endpoint)
      )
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
  const root = bounded(() => evaluateRoot(parsed, { ctx, library, store: null }));
  return {
    root,
    queries: Array.from(plan.values(), (entry) => entry.query),
    dataSources,
    isLoading: streaming,
    replay: !!options.replay || dataSources.some((s) => s.receipt?.source === "replay"),
    warnings: parsed.meta.errors.map((e) => "Could not show " + (e.component || "part of this answer")),
  };
}
