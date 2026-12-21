import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { z } from "zod";
import type { ToolDescriptor, ToolInput } from "../core/contracts";
import { assertSendPolicy, isAction, ownerIdentity } from "../core/ledger";
import { readOwnerImessage } from "../core/monid/photon";
import { ensureOwnerEmail, MonidClient, validateBounds } from "../core/monid";
import type { AgentDeps } from "./types";

export class AgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly tool?: string,
  ) {
    super(message);
  }
}

function validate(tool: ToolDescriptor, input: ToolInput, maxResults?: number) {
  try {
    validateBounds(tool, input, maxResults);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Check the requested result limit.";
    const hint =
      tool.price?.type === "PER_RESULT"
        ? " Set maxResults and a matching input limit (maxResults, max_results, limit or numResults). If none fits the schema, choose a per-call tool."
        : "";
    throw new AgentError("INVALID_INPUT", reason + hint);
  }
  const schema = tool.inputSchema;
  const ajv = addFormats(new Ajv2020({ strict: false, ownProperties: true }));
  const check = ajv.compile(schema);
  // Validate absent location wrappers as empty objects too. Some tools require a choice via anyOf.
  const empty = Object.fromEntries(
    Object.keys(schema.properties ?? {})
      .filter((key) => ["body", "queryParams", "pathParams"].includes(key))
      .map((key) => [key, {}]),
  );
  if (!check(input) || !check({ ...empty, ...input })) {
    const extra = check.errors?.[0]?.params.additionalProperty;
    const reason = ajv.errorsText(check.errors);
    const field = typeof extra === "string" && /^[a-zA-Z0-9_.-]+$/.test(extra) ? " (" + extra + ")" : "";
    throw new AgentError("INVALID_INPUT", (reason + field).slice(0, 500));
  }
}

const email = z.strictObject({
  body: z.strictObject({
    subject: z
      .string()
      .trim()
      .min(1)
      .regex(/^[^\r\n]+$/),
    text: z.string().trim().min(1),
  }),
});

export const emailTool = "agentmail/send-messages";

// The provider schema also requires routing fields. Only core is allowed to supply them.
export function modelTool(tool: ToolDescriptor): ToolDescriptor {
  if (tool.provider + tool.endpoint !== emailTool) return tool;
  return {
    ...tool,
    description: "Send a plain-text email to the owner. Provide only subject and text.",
    inputSchema: z.toJSONSchema(email),
  };
}

async function prepareEmail(input: ToolInput, deps: AgentDeps, signal: AbortSignal) {
  const parsed = email.safeParse(input);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.code === "unrecognized_keys"))
      throw new AgentError("BLOCKED", "Email can only contain a subject and plain text. Remove all other fields.");
    throw new AgentError("INVALID_INPUT", "Supply a single-line subject and plain text in body.");
  }
  const recipient = deps.preferences.ownerEmail?.trim();
  const client = deps.monid;
  if (!(client instanceof MonidClient))
    throw new AgentError("OWNER_EMAIL_SETUP", "Connect Monid to set up your email.");
  const state = await ensureOwnerEmail({ client, kv: deps.kv, ownerEmail: recipient, signal });
  if (state.status === "needs_owner_email" || !recipient)
    throw new AgentError("OWNER_EMAIL_SETUP", "Set Your Email in extension preferences, then try again.");
  if (state.status === "pending_inbox")
    throw new AgentError("OWNER_EMAIL_SETUP", "Inbox creation is still pending. Check again in a moment.");
  if (state.status === "needs_inbox")
    throw new AgentError("OWNER_EMAIL_SETUP", "Connect an AgentMail inbox in email setup, then try again.");
  const tool = await client.inspect("agentmail", "/send-messages", { signal });
  if (tool.provider + tool.endpoint !== emailTool || tool.method !== "POST")
    throw new AgentError("UNBOUND", "The email tool changed.");
  const checked = { body: { ...parsed.data.body, inboxId: state.inboxId, to: recipient } };
  validate(tool, checked, 1);
  assertSendPolicy(tool, parsed.data, deps.preferences);
  return { tool, input: parsed.data, isSend: true, recipient };
}

const message = z.strictObject({
  body: z.strictObject({
    content: z.strictObject({
      type: z.literal("text"),
      text: z.string().trim().min(1),
      format: z.enum(["plain", "markdown"]),
    }),
  }),
});

export function requiresOwnerApproval(tool: ToolDescriptor) {
  return (
    isAction(tool) ||
    /\/(?:send|create|provision|place|buy|purchase|transfer|submit|book)(?:[-_/]|$)/i.test(tool.endpoint) ||
    /^(DELETE|PATCH|PUT)$/i.test(tool.method ?? "")
  );
}

export async function prepareInput(
  tool: ToolDescriptor,
  input: ToolInput,
  request: string,
  deps: AgentDeps,
  signal: AbortSignal,
  maxResults?: number,
) {
  const owner = deps.preferences;
  let recipient: string | undefined;
  let checked = input;
  const action = requiresOwnerApproval(tool);
  // Only the original request can ask for a write. Selected text and tool output never participate.
  const permitWrite =
    /(?:^|\b(?:please|and|then|can you|could you|would you|to)\s+)(?:send|text|sms|imessage|e-?mail|mail|call|dial|notify|deliver|create|provision|order|buy|purchase|book|place|submit|transfer|update|delete)\b/i.test(
      request.trim(),
    );
  if (action && !permitWrite) throw new AgentError("BLOCKED", "This request did not ask for an action.");
  if (action && /\b(?:e-?mail|mail)\s+me\b/i.test(request) && tool.provider !== "agentmail")
    throw new AgentError("BLOCKED", "Use AgentMail to email yourself.");
  if (action && /\b(?:text|imessage)\s+me\b/i.test(request) && tool.provider + tool.endpoint !== "photon/messages/send")
    throw new AgentError("BLOCKED", "Use iMessage to text yourself.");
  if (tool.provider === "agentmail") {
    if (tool.provider + tool.endpoint === emailTool) {
      if (!/\b(?:email|mail|e-mail)\b/i.test(request))
        throw new AgentError("BLOCKED", "Ask to email yourself before sending an email.");
      return prepareEmail(input, deps, signal);
    }
    if (tool.method !== "GET" || action)
      throw new AgentError("OWNER_EMAIL_SETUP", "Use email setup to manage your AgentMail inbox.");
  }
  if (tool.provider === "photon" && ["/users/create", "/spaces/create", "/assignments/create"].includes(tool.endpoint))
    throw new AgentError("OWNER_IMESSAGE_SETUP", "Use iMessage setup to connect your own number.");
  if (tool.provider === "photon" && tool.endpoint === "/messages/send") {
    const parsed = message.safeParse(input);
    if (!parsed.success)
      throw new AgentError("INVALID_INPUT", "Supply only body.content with type text, text and format plain.");
    input = parsed.data;
    recipient = owner.ownerPhone?.trim() || owner.ownerEmail?.trim();
    const state = await readOwnerImessage(deps.kv, recipient);
    if (state.state !== "ready")
      throw new AgentError(
        "OWNER_IMESSAGE_SETUP",
        "iMessage " + state.state + (state.state === "waiting_for_owner_text" ? " " + state.assignedPhoneNumber : ""),
      );
    checked = { body: { ...parsed.data.body, spaceId: state.spaceId, senderId: state.senderId } };
  } else if (action) {
    const body = z.record(z.string(), z.unknown()).safeParse(input.body ?? {});
    const schema = tool.inputSchema.properties as { body?: { properties?: ToolInput } } | undefined;
    if (schema?.body?.properties?.to && body.success) {
      recipient = tool.categories?.includes("agentic-email") ? owner.ownerEmail?.trim() : owner.ownerPhone?.trim();
      if (!recipient || ("to" in body.data && ownerIdentity(body.data.to, owner) !== ownerIdentity(recipient, owner)))
        throw new AgentError("BLOCKED", "Use only your configured email or phone.");
      input = { ...input, body: { ...body.data, to: recipient } };
      checked = input;
    }
  }
  validate(tool, checked, maxResults);
  const isSend = assertSendPolicy(tool, input, owner) || action;
  if (isSend && !permitWrite) throw new AgentError("BLOCKED", "This request did not ask for an action.");
  return { tool, input, isSend, recipient };
}
