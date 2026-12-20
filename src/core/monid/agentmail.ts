import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { Ledger, SpendGuard, ownerIdentity, SendPolicyError } from "../ledger";
import { receiptFor, runReserved } from "./execute";
import {
  classifyPrice,
  type KV,
  type PriceClassification,
  type Query,
  type Receipt,
  type ToolDescriptor,
  type ToolInput,
} from "../contracts";
import { isPending, MonidError, type MonidClient } from "./client";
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

export class InboxPendingError extends Error {
  readonly code = "INBOX_PENDING";
  constructor() {
    super("Inbox creation is still pending. Check again in a moment.");
    this.name = "InboxPendingError";
  }
}

export type OwnerEmailState =
  | { status: "pending_inbox" }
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

const provider = "agentmail";
// Longer than the POST timeout. After this window a retry still reuses the original Monid key.
const visibilityWindowMs = 120_000;
const purchaseIdentity = { provider, endpoint: "/create-inboxes" };
const newInbox = z.object({ email: z.email() });
const bindingKey = "monid:agentmail:owner:v1";
const bindingSchema = z.object({ ownerEmail: z.email(), inboxId: z.email(), createdRunId: z.string().optional() });
const listSchema = z.object({
  count: z.number().int().nonnegative(),
  inboxes: z.array(z.object({ inboxId: z.string(), state: z.string().optional() })),
});

async function saveInbox(
  kv: KV,
  ownerEmail: string,
  inboxId: string,
  createdRunId?: string,
): Promise<OwnerInboxResult["state"]> {
  await kv.set(bindingKey, { ownerEmail, inboxId, createdRunId });
  return { status: "ready", inboxId };
}

async function recoverPurchase(
  { client, kv, signal }: OwnerEmailOptions,
  owner: string,
  purchase: Awaited<ReturnType<SpendGuard["check"]>> | Receipt,
): Promise<OwnerEmailState | undefined> {
  const guard = new SpendGuard(kv, 0);
  const settled = "runId" in purchase;
  const runId = settled
    ? purchase.runId
    : (purchase.pending?.runId ?? (await client.findRun(purchaseIdentity, purchase.startedAt, { signal })));
  if (!runId) {
    if (settled) throw new MonidError("INVALID_RESPONSE");
    if (Date.now() - purchase.startedAt < visibilityWindowMs) return { status: "pending_inbox" };
    await guard.releaseUntracked(purchase);
    return;
  }
  let run;
  let successful = true;
  try {
    run = await client.getRun(runId, { signal, identity: purchaseIdentity });
  } catch (error) {
    if (!(error instanceof MonidError) || !error.run) throw error;
    successful = false;
    run = error.run;
  }
  const receipt = receiptFor(run, purchase.maxCostMicros, purchase.startedAt);
  if (isPending(run)) {
    if (!settled) await guard.recordPending(purchase, receipt);
    return { status: "pending_inbox" };
  }
  if (!settled) await guard.settle(purchase, receipt);
  if (run.status !== "COMPLETED") return;
  const created = newInbox.safeParse(run.output);
  if (successful && created.success) return saveInbox(kv, owner, created.data.email, run.runId);
  // Missing output can lag completion too. Keep the original observation time
  // across launches when the provider omits its completion timestamp.
  const reported = Date.parse(run.completedAt ?? "");
  const completedAt = Number.isFinite(reported) ? reported : settled ? purchase.finishedAt : receipt.finishedAt;
  if (Date.now() - completedAt < visibilityWindowMs) return { status: "pending_inbox" };
}

export const ensureOwnerEmail: AgentMailApi["ensureOwnerEmail"] = async ({ client, kv, ownerEmail, signal }) => {
  const owner = ownerIdentity(ownerEmail, { ownerEmail });
  if (!owner || !z.email().safeParse(owner).success) {
    await kv.remove(bindingKey);
    return { status: "needs_owner_email" };
  }
  const ledger = new Ledger(kv);
  const purchase = ownerInboxQuery().tool;
  const outstanding = await ledger.reservation(purchase);
  if (outstanding?.pending) {
    const recovered = await recoverPurchase({ client, kv, signal }, owner, outstanding);
    if (recovered) return recovered;
  }
  const endpoint = "/list-inboxes";
  const list = await client.inspect(provider, endpoint, { signal });
  const price = classifyPrice(list.price);
  if (list.method !== "GET" || price.kind !== "exact" || price.amountMicros !== 0)
    throw new Error("AgentMail must report a free inbox lookup.");
  const guard = new SpendGuard(kv, 0);
  const idempotencyKey = randomUUID();
  const reservation = await guard.check({
    mode: "interactive",
    id: idempotencyKey,
    maxCostMicros: 0,
    fingerprint: provider + endpoint,
  });
  const { run } = await runReserved(
    client,
    guard,
    reservation,
    { provider, endpoint, input: {}, maxCostMicros: 0, idempotencyKey },
    { signal },
  );
  const parsed = listSchema.safeParse(run.output);
  if (!parsed.success || parsed.data.count !== parsed.data.inboxes.length) {
    await kv.remove(bindingKey);
    throw new Error("Could not verify the AgentMail inbox list.");
  }
  const saved = bindingSchema.safeParse(await kv.get(bindingKey));
  const usable = parsed.data.inboxes.filter(
    ({ inboxId, state }) =>
      z.email().safeParse(inboxId).success && (state === undefined || state.toUpperCase() === "ACTIVE"),
  );
  const selected = usable.find((item) => item.inboxId === saved.data?.inboxId) ?? usable[0];
  if (selected) {
    const state = await saveInbox(
      kv,
      owner,
      selected.inboxId,
      saved.data?.inboxId === selected.inboxId ? saved.data.createdRunId : undefined,
    );
    if (outstanding) await guard.releaseUntracked(outstanding);
    return state;
  }
  await kv.remove(bindingKey);
  // An unavailable inbox is not permission to purchase another one.
  if (parsed.data.count) throw new Error("An AgentMail inbox already exists but is unavailable.");
  if (!outstanding?.pending) {
    // Receipts and widget refreshes can settle a purchase before setup runs.
    const previous =
      outstanding ?? (await ledger.releasedPurchase(purchase)) ?? (await ledger.latestCompleted(purchase));
    if (previous) {
      if (
        "runId" in previous &&
        saved.data?.createdRunId === previous.runId &&
        saved.data.ownerEmail === owner &&
        Date.now() - previous.finishedAt < visibilityWindowMs
      )
        return saveInbox(kv, owner, saved.data.inboxId, previous.runId);
      const recovered = await recoverPurchase({ client, kv, signal }, owner, previous);
      if (recovered) return recovered;
    }
  }
  if (await ledger.hasReservation(purchase)) return { status: "pending_inbox" };
  const create = await client.inspect(provider, "/create-inboxes", { signal });
  if (create.method !== "POST") throw new Error("Could not verify inbox creation.");
  return { status: "needs_inbox", price: classifyPrice(create.price) };
};

async function createInbox(options: OwnerInboxOptions): Promise<OwnerInboxResult> {
  const { client, kv, ownerEmail, signal, dailyCapMicros, confirmation } = options;
  const query = ownerInboxQuery();
  const { maxCostMicros, idempotencyKey } = confirmation;
  const checked = await new Ledger(kv).latestCompleted(query.tool);
  const state = await ensureOwnerEmail({ client, kv, ownerEmail, signal });
  if (state.status === "pending_inbox") throw new InboxPendingError();
  if (state.status === "needs_owner_email") throw new Error("Set your owner email first.");
  if (state.status === "ready") return { state };
  if (state.price.kind !== "exact" || state.price.amountMicros !== maxCostMicros)
    throw new Error("The inbox price changed. Confirm the exact price again.");
  const guard = new SpendGuard(kv, dailyCapMicros);
  const reservation = await guard.check(
    {
      mode: "interactive",
      id: idempotencyKey,
      maxCostMicros,
      fingerprint: query.tool,
    },
    undefined,
    { checkedRunId: checked?.runId, conflict: () => new InboxPendingError() },
  );
  const { run, receipt } = await runReserved(
    client,
    guard,
    reservation,
    { ...purchaseIdentity, input: query.args, maxCostMicros, idempotencyKey: reservation.id },
    { signal },
  );
  const result = newInbox.safeParse(run.output);
  if (!result.success) throw new InboxPendingError();
  return { state: await saveInbox(kv, ownerEmail.trim().toLowerCase(), result.data.email, run.runId), receipt };
}

// Share a double submit in-process. The same key also deduplicates retries at Monid.
const creating = new WeakMap<KV, { key: string; task: Promise<OwnerInboxResult> }>();
export const createOwnerInbox: AgentMailApi["createOwnerInbox"] = async (options) => {
  const { confirmation, kv } = options;
  if (
    !confirmation ||
    !isDeepStrictEqual(confirmation.query, ownerInboxQuery()) ||
    typeof confirmation.idempotencyKey !== "string" ||
    !/^[!-~]{1,128}$/.test(confirmation.idempotencyKey)
  )
    throw new Error("Confirm the Do Anything inbox first.");
  const key = JSON.stringify([
    confirmation.idempotencyKey,
    options.ownerEmail,
    confirmation.maxCostMicros,
    options.dailyCapMicros,
  ]);
  const pending = creating.get(kv);
  if (pending) {
    if (pending.key !== key) throw new InboxPendingError();
    return pending.task;
  }
  const task = createInbox({ ...options, confirmation: structuredClone(confirmation) }).finally(() =>
    creating.delete(kv),
  );
  creating.set(kv, { key, task });
  return task;
};

const limits = z.object({
  properties: z.object({
    body: z.object({
      properties: z.object({
        subject: z.object({ maxLength: z.number().int().positive() }),
        text: z.object({ maxLength: z.number().int().positive() }),
      }),
    }),
  }),
});

export async function ownerEmailInput(kv: KV, ownerEmail: string | undefined, tool: ToolDescriptor, input: ToolInput) {
  const content = z.strictObject({ body: z.strictObject({ subject: z.string(), text: z.string() }) }).safeParse(input);
  if (!content.success) {
    const issue = content.error.issues[0];
    const field = [...issue.path, ...(issue.code === "unrecognized_keys" ? [issue.keys[0]] : [])].join(".");
    const reason = issue.code === "unrecognized_keys" ? "Unexpected email field" : "Invalid email input in";
    throw new SendPolicyError(`${reason} "${field || "body"}". Provide only body.subject and body.text.`);
  }
  const schema = limits.safeParse(tool.inputSchema);
  if (!schema.success) throw new SendPolicyError("Could not verify the email length limits.");
  const { subject, text } = content.data.body;
  const fields = schema.data.properties.body.properties;
  if (!subject.trim() || /[\r\n]/.test(subject) || [...subject].length > fields.subject.maxLength)
    throw new SendPolicyError(`Use a single-line subject of 1 to ${fields.subject.maxLength} characters.`);
  if (!text.trim() || [...text].length > fields.text.maxLength)
    throw new SendPolicyError(`Use plain text of 1 to ${fields.text.maxLength} characters.`);
  const saved = bindingSchema.safeParse(await kv.get(bindingKey));
  const owner = ownerIdentity(ownerEmail, { ownerEmail });
  if (!saved.success || saved.data.ownerEmail !== owner)
    throw new SendPolicyError("Complete email setup for your current owner address first.");
  return { body: { subject, text, to: ownerEmail!.trim(), inboxId: saved.data.inboxId } };
}
