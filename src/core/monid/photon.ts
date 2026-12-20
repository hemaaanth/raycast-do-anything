import type { KV } from "../contracts";
import type { MonidClient } from "./client";

/** Pass the configured ownerPhone or ownerEmail directly from preferences. */
export interface OwnerImessageOptions {
  client: MonidClient;
  kv: KV;
  ownerHandle?: string;
  signal?: AbortSignal;
}

/** Created by Confirm. Reuse the same idempotency key on transport retries. */
export interface OwnerAssignmentOptions extends OwnerImessageOptions {
  idempotencyKey: string;
}

export type OwnerImessageState =
  | { state: "needs_owner_handle" }
  | { state: "needs_assignment" }
  | { state: "waiting_for_owner_text"; assignedPhoneNumber: string }
  | { state: "ready"; spaceId: string; senderId: string; assignedPhoneNumber: string };

export interface PhotonApi {
  ensureOwnerImessage(options: OwnerImessageOptions): Promise<OwnerImessageState>;
  createOwnerAssignment(options: OwnerAssignmentOptions): Promise<OwnerImessageState>;
}
