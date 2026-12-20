import type { KV, PriceClassification, Query, Receipt } from "../contracts";
import type { MonidClient } from "./client";
import type { Confirmation } from "./runner";

export interface OwnerEmailOptions {
  client: MonidClient;
  kv: KV;
  ownerEmail?: string;
  signal?: AbortSignal;
}

export interface OwnerInboxOptions extends OwnerEmailOptions {
  ownerEmail: string;
  confirmation: Confirmation;
  dailyCapMicros: number;
}

export type OwnerEmailState =
  | { status: "needs_owner_email" }
  | { status: "needs_inbox"; price: PriceClassification }
  | { status: "ready"; inboxId: string };

export interface OwnerInboxResult {
  state: Extract<OwnerEmailState, { status: "ready" }>;
  /** Absent when the preflight found an existing inbox. */
  receipt?: Receipt;
}

export interface AgentMailApi {
  ensureOwnerEmail(options: OwnerEmailOptions): Promise<OwnerEmailState>;
  createOwnerInbox(options: OwnerInboxOptions): Promise<OwnerInboxResult>;
}

/** Use this exact query when constructing the inbox confirmation. */
export function ownerInboxQuery(): Query {
  return { tool: "agentmail/create-inboxes", args: { body: { displayName: "Do Anything" } } };
}
