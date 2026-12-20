import type { ToolDescriptor, ToolInput } from "../contracts";

export class SendPolicyError extends Error {
  readonly code = "BLOCKED";
  constructor(message = "Messages can only go to your configured email or phone.") {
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
    .replaceAll("_", "-");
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
    if (!address) throw new Error("Use your configured owner address.");
    routed[field] =
      address.startsWith("+") && !address.includes("@") ? owner.ownerPhone!.trim() : owner.ownerEmail!.trim();
  }
  return body === input ? routed : { ...input, body: routed };
}

// Check complete JSON input even for an unfamiliar endpoint. Strings may contain
// prose, address lists or a formatted number, not just one bare destination.
function checkContactText(text: string, owner: Owner) {
  if (ownerIdentity(text, owner)) return;
  if (text.includes("@") || text.includes("＠")) {
    for (const token of text.split(/[\s<>()[\]{}":,;]+/u)) {
      if (!/[@＠]/.test(token)) continue;
      const address = token.replace(/[.!]+$/, "");
      if (!ownerIdentity(address, owner)) throw new SendPolicyError();
    }
  }

  for (const [candidate] of text.matchAll(/[+＋]?[\p{Nd}](?:[\s()./-]*\p{Nd})+/gu)) {
    // Common ISO dates in flight and weather inputs are not telephone numbers.
    if (/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(candidate)) continue;
    const digits = candidate.replace(/[\s()./-]/g, "");
    if ((digits.startsWith("+") || digits.startsWith("＋") || digits.length >= 7) && !ownerIdentity(digits, owner))
      throw new SendPolicyError();
  }
}

function routingField(name: string, parent: object) {
  // A pair of IATA airport codes describes a route, not a message recipient.
  const { origin, destination } = parent as ToolInput;
  if (
    name === "destination" &&
    typeof origin === "string" &&
    typeof destination === "string" &&
    /^[A-Z]{3}$/.test(origin) &&
    /^[A-Z]{3}$/.test(destination)
  )
    return false;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  if (
    words.some((word) =>
      /^(?:to|cc|bcc|mail|number|mobile|target|address|dest|contact|participants?|users?|sms|chat|webhook|channel|whatsapp|mailbox|inbox|receiver|addressee|reply)$/.test(
        word,
      ),
    )
  )
    return true;
  const compact = words.join("");
  return /recipient|handle|phone|email|addressee|forwardto|replyto|sendto|deliver(?:to|yaddress)|destination|participantid|targetid|userid|spaceid|chatid|channelid|forwarding|notifyto|mobile(?:no|number)|^to(?:address|number|user|id)|^h?(?:cc|bcc)$/.test(
    compact,
  );
}

export function checkContacts(input: ToolInput, owner: Owner) {
  let routing = false;
  const stack: unknown[] = [input];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === "string" || (typeof value === "number" && Number.isInteger(value))) {
      checkContactText(String(value), owner);
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        checkContactText(key, owner);
        if (routingField(key, value)) routing = true;
        stack.push(item);
      }
    }
  }
  return routing;
}

const plainFields = new Set(["to", "handle", "subject", "text", "content", "message", "body"]);
const smsFields = new Set(["to", "body", "fromNumberId", "mediaUrl"]);
const emailFields = new Set(["to", "subject", "text", "inboxId"]);

function sendBody(input: ToolInput) {
  if (typeof input.body !== "object" || input.body === null) return input;
  if (Array.isArray(input.body) || Object.keys(input).length !== 1)
    throw new SendPolicyError("Send only a message body. Remove additional parameters.");
  return input.body as ToolInput;
}

function checkMessage(tool: ToolDescriptor, input: ToolInput, owner: Owner) {
  const body = sendBody(input);
  if (tool.provider === "photon" && tool.endpoint === "/messages/send") {
    const content = body.content as ToolInput | undefined;
    if (
      Object.keys(body).length !== 1 ||
      !content ||
      content.type !== "text" ||
      typeof content.text !== "string" ||
      (content.format !== "plain" && content.format !== "markdown") ||
      Object.keys(content).length !== 3
    )
      throw new SendPolicyError("Provide only plain or Markdown iMessage text.");
    return;
  }

  const email = tool.provider === "agentmail" && tool.endpoint === "/send-messages";
  const sms = tool.provider === "agentline" && tool.endpoint === "/send-messages";
  const allowed = email ? emailFields : sms ? smsFields : plainFields;
  for (const [field, value] of Object.entries(body)) {
    if (!allowed.has(field) || typeof value !== "string")
      throw new SendPolicyError("Remove extra fields and use plain message text.");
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
  if (Object.hasOwn(body, "to") === Object.hasOwn(body, "handle") || !ownerIdentity(body.to ?? body.handle, owner))
    throw new SendPolicyError();
}

/** Returns true for an action requiring interactive approval. Refuse ambiguous destinations. */
export function assertSendPolicy(tool: ToolDescriptor, input: ToolInput, owner: Owner) {
  if (tool.method === "GET") return false;
  // AgentMail's sender is supplied by the stored binding. The runner rejects
  // caller-supplied inboxId before it can construct this expanded body.
  let checked = input;
  if (
    tool.provider === "agentmail" &&
    tool.endpoint === "/send-messages" &&
    input.body &&
    typeof input.body === "object"
  ) {
    checked = { ...input, body: { ...input.body, inboxId: undefined } };
  }
  const action =
    checkContacts(checked, owner) ||
    isAction(tool) ||
    /^(?:send|text|place a call|deliver|mail|call|notify|dial)\b/i.test(tool.title + " " + tool.description);
  if (!action) return false;
  checkMessage(tool, input, owner);
  return true;
}
