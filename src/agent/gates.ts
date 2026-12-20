import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { z } from "zod";
import type { ToolDescriptor, ToolInput } from "../core/contracts";
import { assertSendPolicy, isAction, ownerIdentity } from "../core/ledger";
import { ensureOwnerImessage, MonidClient } from "../core/monid";
import type { AgentDeps } from "./types";

export class AgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function validate(tool: ToolDescriptor, input: ToolInput) {
  const schema = tool.inputSchema;
  // Monid supplies separate schemas per location. A missing wrapper must not bypass required children.
  const locations = Object.entries(schema.properties ?? {})
    .filter(([, value]) => value?.required?.length)
    .map(([name]) => name);
  const ajv = addFormats(new Ajv2020({ strict: false, ownProperties: true }));
  const check = ajv.compile({
    ...schema,
    required: [...new Set([...(Array.isArray(schema.required) ? schema.required : []), ...locations])],
  });
  if (!check(input)) throw new AgentError("INVALID_INPUT", ajv.errorsText(check.errors).slice(0, 500));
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

export async function prepareInput(
  tool: ToolDescriptor,
  input: ToolInput,
  request: string,
  deps: AgentDeps,
  signal: AbortSignal,
) {
  const owner = deps.preferences;
  let recipient: string | undefined;
  let checked = input;
  const action =
    isAction(tool) ||
    /\/(?:send|create|provision|place|buy|purchase|transfer|submit|book)(?:[-_/]|$)/i.test(tool.endpoint) ||
    /^(DELETE|PATCH|PUT)$/i.test(tool.method ?? "");
  const permitWrite =
    /\b(send|text|sms|imessage|email|mail|call|dial|notify|deliver|create|provision|order|buy|purchase|book|place|submit|transfer|update|delete)\b/i.test(
      request,
    );
  if (action && !permitWrite) throw new AgentError("BLOCKED", "This request did not ask for an action.");
  if (tool.provider === "photon" && ["/users/create", "/spaces/create", "/assignments/create"].includes(tool.endpoint))
    throw new AgentError("OWNER_IMESSAGE_SETUP", "Use iMessage setup to connect your own number.");
  if (tool.provider === "photon" && tool.endpoint === "/messages/send") {
    const parsed = message.safeParse(input);
    if (!parsed.success)
      throw new AgentError("INVALID_INPUT", "Supply only body.content with type text, text and format plain.");
    input = parsed.data;
    recipient = owner.ownerPhone?.trim() || owner.ownerEmail?.trim();
    if (!(deps.monid instanceof MonidClient)) throw new AgentError("OWNER_IMESSAGE_SETUP", "iMessage needs_assignment");
    const state = await ensureOwnerImessage({ client: deps.monid, kv: deps.kv, ownerHandle: recipient, signal });
    if (state.state !== "ready")
      throw new AgentError(
        "OWNER_IMESSAGE_SETUP",
        "iMessage " + state.state + (state.state === "waiting_for_owner_text" ? " " + state.assignedPhoneNumber : ""),
      );
    checked = { body: { ...parsed.data.body, spaceId: state.spaceId, senderId: state.senderId } };
  } else if (action) {
    const body = z.record(z.string(), z.unknown()).safeParse(input.body);
    const schema = tool.inputSchema.properties as { body?: { properties?: ToolInput } } | undefined;
    if (schema?.body?.properties?.to && body.success) {
      recipient = tool.categories?.includes("agentic-email") ? owner.ownerEmail?.trim() : owner.ownerPhone?.trim();
      if (!recipient || ("to" in body.data && ownerIdentity(body.data.to, owner) !== ownerIdentity(recipient, owner)))
        throw new AgentError("BLOCKED", "Use only your configured email or phone.");
      checked = input = { ...input, body: { ...body.data, to: recipient } };
    }
  }
  const isSend = assertSendPolicy(tool, input, owner) || action;
  if (isSend && !permitWrite) throw new AgentError("BLOCKED", "This request did not ask for an action.");
  validate(tool, checked);
  return { input, isSend, recipient };
}
