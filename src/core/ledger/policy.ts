import type { ToolDescriptor, ToolInput } from "../contracts";

export class SendPolicyError extends Error {
  readonly code = "BLOCKED";
  constructor(message: string) {
    super(message);
    this.name = "SendPolicyError";
  }
}

export interface Owner {
  ownerEmail?: string;
  ownerPhone?: string;
}

export function isAction(tool: Pick<ToolDescriptor, "endpoint" | "method" | "categories">) {
  if (tool.method === "GET") return false;
  const words = tool.endpoint
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .replace(/[_.]/g, "-");
  return (
    tool.categories?.some((c) => ["agentic-email", "agentic-phone", "agentic-messaging"].includes(c)) ||
    /(?:^|[/-])(?:send(?!er)|create|buy(?!er)|dispatch|deliver|notify|forward|mailto|placecall|makecall|dial|textmessage)/i.test(
      words,
    ) ||
    /^\/(?:send-|place-|create-|provision-|messages\/send|assignments\/|spaces\/create|letters\/)/i.test(words) ||
    /(?:^|[/-])(?:send|sms|email|call|calls|dial|deliver|notify|message|messages|invite|reply|forward|post|publish|buy|purchase|order|create|provision|delete|release|update)(?:[/-]|$)/i.test(
      words,
    )
  );
}

export function ownerIdentity(value: unknown, owner: Owner) {
  if (typeof value !== "string" || /[^ -~]/.test(value)) return;
  const email = owner.ownerEmail;
  const phone = owner.ownerPhone;
  const normalized = value.trim().toLowerCase();
  if (
    /^[a-z0-9.!$%&'*+_=^-]+@[a-z0-9.-]+\.[a-z]+$/.test(normalized) &&
    email &&
    !/[^ -~]/.test(email) &&
    normalized === email.trim().toLowerCase()
  )
    return normalized;
  if (/^\+[1-9]\d{1,14}$/.test(value) && phone && !/[^ -~]/.test(phone) && value === phone.trim()) return value;
}

/** Use the configured spelling on the wire, even when an ASCII comparison ignored case. */
export function ownerRouting(input: ToolInput, owner: Owner) {
  const body = input.body && typeof input.body === "object" ? (input.body as ToolInput) : input;
  const routed = { ...body };
  for (const field of ["to", "handle"]) {
    if (!Object.hasOwn(body, field)) continue;
    const address = ownerIdentity(body[field], owner);
    if (!address) throw new SendPolicyError(`Invalid recipient in ${field}. Use your configured owner address.`);
    routed[field] =
      address.startsWith("+") && !address.includes("@") ? owner.ownerPhone!.trim() : owner.ownerEmail!.trim();
  }
  return body === input ? routed : { ...input, body: routed };
}

// Unknown POST tools may also accept routing. Match field names first, so
// arbitrary content, coordinates, dates and identifiers never become contacts.
const routingNames = new Set([
  "to",
  "from",
  "dst",
  "dest",
  "destination",
  "target",
  "address",
  "contact",
  "email",
  "phone",
  "mobile",
  "mail",
  "peer",
  "members",
  "participants",
  "receiver",
  "addressee",
  "user",
  "channel",
  "whatsapp",
  "sms",
  "chat",
  "inbox",
  "mailbox",
  "reply",
  "replyto",
  "hreplyto",
  "bcc",
  "hbcc",
  "cc",
  "hcc",
  "recipient",
  "recipients",
  "recipientid",
  "recipientlist",
  "recipientemail",
  "recipientphone",
  "sendto",
  "forwardto",
  "deliverto",
  "notifyto",
  "toaddress",
  "emailaddress",
  "phonenumber",
  "handle",
  "webhook",
  "listid",
  "groupid",
  "conversationid",
]);
function contactValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(contactValue);
  if (typeof value !== "string") return false;
  // These fields can also hold airport codes, dates or enums. Require contact syntax.
  return (
    /[@＠]|%40|&#(?:0*64|x0*40);|\[\s*at\s*\]|\(\s*at\s*\)|^\s*(?:[+＋]|tel:|mailto:)/i.test(value) ||
    (/^[(\d][\d() .-]+$/.test(value.trim()) && /[() ]/.test(value.trim()))
  );
}

function findRoutingField(input: ToolInput) {
  const stack = [{ value: input, path: "" }];
  while (stack.length) {
    const { value, path } = stack.pop()!;
    for (const [key, item] of Object.entries(value)) {
      const field = path ? path + "." + key : key;
      if (routingNames.has(key.toLowerCase().replace(/[^a-z0-9]/g, "")) && contactValue(item)) return field;
      if (item && typeof item === "object") stack.push({ value: item as ToolInput, path: field });
    }
  }
}

const plainFields = new Set(["to", "handle", "subject", "text", "content", "message", "body"]);
const smsFields = new Set(["to", "body", "fromNumberId", "mediaUrl"]);
const emailFields = new Set(["to", "subject", "text", "inboxId"]);

function sendBody(input: ToolInput) {
  if (typeof input.body !== "object" || input.body === null) return input;
  if (Array.isArray(input.body)) throw new SendPolicyError("Found an array in body. Send one message.");
  const extra = Object.keys(input).find((key) => key !== "body");
  if (extra !== undefined) throw new SendPolicyError(`Unexpected message field "${extra}" outside body.`);
  return input.body as ToolInput;
}

function checkMessage(tool: ToolDescriptor, input: ToolInput, owner: Owner) {
  const body = sendBody(input);
  if (tool.provider === "photon" && tool.endpoint === "/messages/send") {
    const content = body.content as ToolInput | undefined;
    // Legacy callers can supply these IDs. ownerMessageInput always replaces them.
    const extra = Object.keys(body).find((key) => !["content", "spaceId", "senderId"].includes(key));
    if (extra !== undefined) throw new SendPolicyError(`Unexpected iMessage field "body.${extra}".`);
    if (
      !content ||
      content.type !== "text" ||
      typeof content.text !== "string" ||
      (content.format !== "plain" && content.format !== "markdown") ||
      Object.keys(content).length !== 3
    )
      throw new SendPolicyError("Invalid body.content. Provide only plain or Markdown iMessage text.");
    return;
  }

  const email = tool.provider === "agentmail" && tool.endpoint === "/send-messages";
  const sms = tool.provider === "agentline" && tool.endpoint === "/send-messages";
  const allowed = email ? emailFields : sms ? smsFields : plainFields;
  for (const [field, value] of Object.entries(body)) {
    if (!allowed.has(field)) throw new SendPolicyError(`Unexpected message field "${field}".`);
    if (typeof value !== "string")
      throw new SendPolicyError(
        `Expected plain text in "${field}", found ${Array.isArray(value) ? "an array" : typeof value}.`,
      );
  }
  // AgentMail input is content-only at review. Core binds both routing fields at execution.
  if (
    email &&
    typeof body.subject === "string" &&
    typeof body.text === "string" &&
    Object.keys(body).length === 2 &&
    ownerIdentity(owner.ownerEmail, owner)
  )
    return;
  if (Object.hasOwn(body, "to") === Object.hasOwn(body, "handle"))
    throw new SendPolicyError('Expected one recipient field, either "to" or "handle".');
  const field = Object.hasOwn(body, "to") ? "to" : "handle";
  if (!ownerIdentity(body[field], owner))
    throw new SendPolicyError(`Unverified recipient in "${field}". Use your configured email or E.164 phone number.`);
}

/** Returns true for an action requiring interactive approval. Refuse ambiguous destinations. */
export function assertSendPolicy(tool: ToolDescriptor, input: ToolInput, owner: Owner) {
  if (tool.method === "GET") return false;
  const action =
    isAction(tool) ||
    /^(?:send|text|place a call|deliver|mail|call|notify|dial)\b/i.test(tool.title + " " + tool.description);
  const route = action ? undefined : findRoutingField(input);
  if (!action && !route) return false;
  if (route && !["to", "handle", "body.to", "body.handle"].includes(route))
    throw new SendPolicyError(`Found a contact in "${route}". This tool has no verified owner route there.`);
  checkMessage(tool, input, owner);
  return true;
}
