import type {
  KV,
  PriceClassification,
  Query,
  QueryResult,
  QueryRunner,
  Receipt,
  ToolDescriptor,
  ToolInput,
} from "../core/contracts";

export interface Message {
  role: "user" | "assistant";
  content: string;
}
export interface StreamRequest {
  system: string;
  messages: Message[];
  signal: AbortSignal;
}
export interface LLM {
  stream(request: StreamRequest): AsyncIterable<string>;
  replay?: AgentEvent[];
}

export interface AgentPreferences {
  llmProvider?: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  openaiBaseUrl?: string;
  llmModel?: string;
  ownerEmail?: string;
  ownerPhone?: string;
  replay?: AgentEvent[];
}

export interface AgentRequest {
  request: string;
  history?: Message[];
}

export interface Confirmation {
  query: Query;
  maxCostMicros: number;
  idempotencyKey: string;
  maxResults?: number;
}

export interface AgentDeps {
  llm: LLM;
  monid: {
    discover(
      q: string,
      options?: { signal?: AbortSignal; limit?: number; readonly?: boolean },
    ): Promise<ToolDescriptor[]>;
    inspect(provider: string, endpoint: string, options?: { signal?: AbortSignal }): Promise<ToolDescriptor>;
  };
  makeQueryRunner(confirmation: Confirmation): QueryRunner;
  kv: KV;
  preferences: AgentPreferences;
  now: () => number;
  timeoutMs?: number;
  /** CLI preview before approval, including scripts that only use free tools. */
  onScript?(body: string, runs: ConfirmRun[], totalMaxCostMicros: number): void;
}

export interface AskField {
  id: string;
  label: string;
  placeholder?: string;
  required?: boolean;
}
export interface ConfirmRun {
  tool: ToolDescriptor;
  input: ToolInput;
  /** The model's short reason for this tool. Plain text, at most 60 chars. */
  purpose?: string;
  classification: Exclude<PriceClassification, { kind: "unsupported" }>;
  maxCostMicros: number;
  maxResults?: number;
  /** For scripts classification is per call, while maxCostMicros covers this many calls. */
  maxCalls?: number;
  isSend: boolean;
  recipient?: string;
  idempotencyKey: string;
}

export type AgentEvent = { replay?: boolean } & (
  | {
      type: "step";
      id: string;
      kind: "discover" | "inspect" | "run" | "render";
      label: string;
      status: "active" | "done" | "failed";
      detail?: string;
      tool?: string;
      costMicros?: number;
      ms?: number;
    }
  | {
      type: "confirm_needed";
      id: string;
      runs: ConfirmRun[];
      totalMaxCostMicros: number;
    }
  | { type: "ask_user"; id: string; question: string; fields: AskField[] }
  | { type: "program_delta"; text: string }
  | { type: "program"; text: string; tools: ToolDescriptor[]; seed: Record<string, QueryResult> }
  | { type: "receipt"; receipt: Receipt }
  | { type: "error"; code: string; message: string }
  | { type: "done" }
);

export interface AgentSession {
  events: AsyncIterable<AgentEvent>;
  confirm(id: string, approved: boolean): void;
  answer(id: string, values: Record<string, string>): void;
  cancel(): void;
}
