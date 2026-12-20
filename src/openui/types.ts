import type { ElementNode, ParseResult, ProgramSources } from "@openuidev/lang-core";
import type { Query, QueryContext, QueryResult, QueryRunner, ToolDescriptor } from "../core/contracts";

export interface ParsedProgram {
  parsed: ParseResult;
  sources: ProgramSources | null;
  streaming: boolean;
}
export interface EvaluateOptions extends QueryContext {
  queryRunner: QueryRunner;
  tools: readonly (ToolDescriptor | string)[];
  seed?: Readonly<Record<string, QueryResult>>;
  streaming?: boolean;
  replay?: boolean;
}
export interface EvaluatedProgram {
  root: ElementNode | null;
  queries: Query[];
  dataSources: (Omit<QueryResult, "data"> & { tool: string })[];
  isLoading: boolean;
  replay: boolean;
  warnings: string[];
}
export class OpenUIError extends Error {
  constructor(
    public readonly code: "TIMEOUT" | "INVALID" | "UNBOUND" | "INCOMPLETE" | "LIMIT",
    message: string,
  ) {
    super(message);
    this.name = "OpenUIError";
  }
}
