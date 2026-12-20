import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { classifyPrice, type KV, type ToolInput } from "../contracts";
import { SpendGuard, ownerIdentity } from "../ledger";
import { MonidError, type MonidClient } from "./client";
import { runReserved } from "./execute";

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

const bindingKey = "monid:photon:owner:v1";
const phone = z.string().regex(/^\+[1-9]\d{1,14}$/);
const userId = z.string().startsWith("pho_usr_");
const spaceId = z.string().startsWith("pho_spc_");
const assignment = z.object({
  assignmentId: z.string().min(1),
  assignedPhoneNumber: phone,
  handle: z.string(),
  optIn: z.object({ state: z.enum(["pending", "received"]) }),
  releasedAt: z.string().nullish(),
});
const bindingSchema = z.object({
  ownerHandle: z.string(),
  assignmentId: z.string(),
  assignedPhoneNumber: phone,
  ownerUserId: userId.optional(),
  agentUserId: userId.optional(),
  spaceId: spaceId.optional(),
});
type Binding = z.infer<typeof bindingSchema>;
function normalize(handle?: string) {
  return ownerIdentity(handle, { ownerEmail: handle, ownerPhone: handle });
}
async function readBinding(kv: KV, ownerHandle?: string, clearStale = true) {
  const saved = await kv.get(bindingKey);
  const binding = bindingSchema.safeParse(saved);
  if (binding.success && binding.data.ownerHandle === normalize(ownerHandle)) return binding.data;
  if (clearStale && saved !== undefined) await kv.remove(bindingKey);
}

function ready(binding: Binding): OwnerImessageState | undefined {
  if (binding.spaceId && binding.agentUserId && binding.ownerUserId)
    return {
      state: "ready",
      spaceId: binding.spaceId,
      senderId: binding.agentUserId,
      assignedPhoneNumber: binding.assignedPhoneNumber,
    };
}

/** Read-only preflight. Only setup may establish a missing space. */
export async function readOwnerImessage(kv: KV, ownerHandle?: string): Promise<OwnerImessageState> {
  if (!normalize(ownerHandle)) return { state: "needs_owner_handle" };
  const binding = await readBinding(kv, ownerHandle, false);
  if (!binding) return { state: "needs_assignment" };
  return ready(binding) ?? { state: "waiting_for_owner_text", assignedPhoneNumber: binding.assignedPhoneNumber };
}

function photonCalls({ client, kv, signal, ownerHandle }: OwnerImessageOptions) {
  const guard = new SpendGuard(kv, 0);
  const end = Date.now() + 25000;
  const remaining = () => {
    const timeoutMs = end - Date.now();
    if (timeoutMs <= 0) throw new MonidError("TIMEOUT");
    return { signal, timeoutMs };
  };
  return async (endpoint: string, body: ToolInput, idempotencyKey: string = randomUUID()) => {
    const provider = "photon";
    const tool = await client.inspect(provider, endpoint, remaining());
    const price = classifyPrice(tool.price);
    if (price.kind !== "exact" || price.amountMicros !== 0)
      throw new Error("iMessage setup requires a free Monid call.");
    if (ownerHandle && body.handle && body.handle === normalize(ownerHandle))
      body = { ...body, handle: ownerHandle.trim() };
    const request = { provider, endpoint, input: { body }, maxCostMicros: 0, idempotencyKey };
    const reservation = await guard.check({
      mode: "interactive",
      id: idempotencyKey,
      maxCostMicros: 0,
      fingerprint: JSON.stringify([endpoint, body]),
    });
    const { run } = await runReserved(client, guard, reservation, request, remaining());
    return run.output;
  };
}
type Call = ReturnType<typeof photonCalls>;
function verified<T>(schema: z.ZodType<T>, data: unknown): T {
  const value = schema.safeParse(data);
  if (!value.success) throw new Error("Could not verify the iMessage account details.");
  return value.data;
}

async function findAssignment(call: Call, owner: string) {
  const output = await call("/assignments/list", { includeReleased: false, pageSize: 200 });
  const list = Array.isArray(output) ? output : ((output as ToolInput)?.assignments ?? (output as ToolInput)?.items);
  const matches = verified(z.array(assignment), list).filter(
    (row) => !row.releasedAt && normalize(row.handle) === owner,
  );
  if (matches.length > 1) throw new Error("More than one active assignment matches this owner.");
  return matches[0];
}

async function bind(
  kv: KV,
  call: Call,
  ownerHandle: string,
  row: z.infer<typeof assignment>,
): Promise<OwnerImessageState> {
  if (row.releasedAt || normalize(row.handle) !== ownerHandle)
    throw new Error("The assignment does not belong to you.");
  const { assignmentId, assignedPhoneNumber } = row;
  const binding: Binding = { ownerHandle, assignmentId, assignedPhoneNumber };
  await kv.set(bindingKey, binding);
  if (row.optIn.state === "pending") return { state: "waiting_for_owner_text", assignedPhoneNumber };

  const getUser = async (kind: "agent" | "human") => {
    const handle = kind === "agent" ? binding.assignedPhoneNumber : binding.ownerHandle;
    const result = await call("/users/create", { platform: "imessage", handle });
    const user = verified(
      z.object({ id: userId, handle: z.string(), kind: z.literal(kind), platform: z.literal("imessage") }),
      result,
    );
    if (normalize(user.handle) !== handle) throw new Error("The iMessage user does not match the assignment.");
    return user.id;
  };
  binding.agentUserId = await getUser("agent");
  binding.ownerUserId = await getUser("human");
  if (binding.agentUserId === binding.ownerUserId) throw new Error("The assigned line must differ from the owner.");
  await kv.set(bindingKey, binding);
  const participantIds = [binding.agentUserId, binding.ownerUserId];
  const result = await call("/spaces/create", { platform: "imessage", participantIds });
  const space = verified(
    z.object({
      id: spaceId,
      kind: z.literal("direct"),
      platform: z.literal("imessage"),
      participantIds: z.array(userId).length(2),
    }),
    result,
  );
  if (!participantIds.every((id) => space.participantIds.includes(id)))
    throw new Error("Unexpected iMessage participants.");
  binding.spaceId = space.id;
  await kv.set(bindingKey, binding);
  return ready(binding)!;
}

export const ensureOwnerImessage: PhotonApi["ensureOwnerImessage"] = async (options) => {
  const owner = normalize(options.ownerHandle);
  const binding = await readBinding(options.kv, owner);
  if (!owner) return { state: "needs_owner_handle" };
  if (!binding) return { state: "needs_assignment" };
  const cached = ready(binding);
  if (cached) return cached;
  const call = photonCalls(options);
  const row = await findAssignment(call, owner);
  if (!row || row.assignmentId !== binding.assignmentId || row.assignedPhoneNumber !== binding.assignedPhoneNumber) {
    await options.kv.remove(bindingKey);
    return { state: "needs_assignment" };
  }
  return bind(options.kv, call, owner, row);
};

export const createOwnerAssignment: PhotonApi["createOwnerAssignment"] = async (options) => {
  const owner = normalize(options.ownerHandle);
  if (!owner) return { state: "needs_owner_handle" };
  const { idempotencyKey, kv } = options;
  if (!idempotencyKey || !/^[!-~]{1,110}$/.test(idempotencyKey))
    throw new Error("Confirm the iMessage assignment first.");
  const call = photonCalls(options);
  for (let attempt = 0; ; attempt++) {
    let row;
    try {
      const key = attempt === 0 ? idempotencyKey : idempotencyKey + "-initialized";
      row = verified(assignment, await call("/assignments/create", { handle: owner }, key));
    } catch (error) {
      if (!(error instanceof MonidError) || error.httpStatus !== 409) throw error;
      const reason = JSON.stringify(error.run?.providerResponse?.error ?? error.run?.output ?? "");
      if (reason.includes("PROJECT_INITIALIZING") && !attempt) {
        const delay = error.retryAfterMs ?? 1000;
        if (delay > 10000) throw error;
        await sleep(delay, undefined, { signal: options.signal });
        continue;
      }
      if (!reason.includes("ASSIGNMENT_EXISTS")) throw error;
      row = await findAssignment(call, owner);
      if (!row) throw new Error("The existing assignment could not be verified.");
    }
    return bind(kv, call, owner, row);
  }
};

/** Drop all caller-supplied routing. Only plain or Markdown text can leave this path. */
export async function ownerMessageInput(kv: KV, ownerHandle: string | undefined, input: ToolInput) {
  const binding = await readBinding(kv, ownerHandle);
  const recipient = binding && ready(binding);
  if (recipient?.state !== "ready") throw new Error("Complete iMessage setup and text the assigned line first.");
  const body = (input.body ?? input) as ToolInput;
  const content = verified(
    z.object({ type: z.literal("text"), text: z.string().trim().min(1), format: z.enum(["plain", "markdown"]) }),
    body.content,
  );
  return { body: { spaceId: recipient.spaceId, senderId: recipient.senderId, content } };
}
