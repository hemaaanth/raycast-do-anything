import type { ToolDescriptor, ToolInput } from "../contracts";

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

function checkFields(value: unknown, root: unknown, owner: Owner) {
  if (value === null || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    const field = key.toLowerCase().replace(/[_-]/g, "");
    if (
      [
        "cc",
        "bcc",
        "replyto",
        "headers",
        "recipient",
        "recipients",
        "destination",
        "participantids",
        "tonumber",
        "toemail",
        "phone",
        "email",
      ].includes(field)
    )
      throw new Error("Remove additional recipients and routing fields.");
    if (field === "to" || field === "handle") {
      if (value !== root || key !== field || !ownerIdentity(item, owner))
        throw new Error("Messages can only go to your configured email or phone.");
    }
    checkFields(item, root, owner);
  }
}

/** Returns true for an action requiring interactive approval. Refuse ambiguous destinations. */
export function assertSendPolicy(tool: ToolDescriptor, input: ToolInput, owner: Owner) {
  const body = input.body && typeof input.body === "object" ? (input.body as ToolInput) : input;
  const action =
    isAction(tool) ||
    (tool.method !== "GET" &&
      /^(?:send|text|place a call|deliver|mail|call|notify|dial)\b/i.test(tool.title + " " + tool.description));
  if (!action) return false;
  checkFields(input, body, owner);
  // Before confirmation the agent submits content only. Core supplies routing at execution.
  if (
    tool.provider === "agentmail" &&
    tool.endpoint === "/send-messages" &&
    typeof body.subject === "string" &&
    typeof body.text === "string" &&
    Object.keys(body).length === 2 &&
    ownerIdentity(owner.ownerEmail, owner)
  )
    return true;
  if (tool.provider === "photon" && tool.endpoint === "/messages/send") {
    if (!body.content) throw new Error("Provide iMessage content.");
    return true; // Routing is supplied only by ownerMessageInput.
  }
  if ("spaceId" in body) throw new Error("This conversation has no verified owner assignment.");
  if (/^\/(?:create-inboxes|provision-numbers)$/.test(tool.endpoint)) return true;
  if (tool.endpoint === "/assignments/create" && !ownerIdentity(body.handle, owner))
    throw new Error("Use your own iMessage handle.");
  if (!ownerIdentity(body.to, owner) && !ownerIdentity(body.handle, owner))
    throw new Error("Cannot verify the recipient of this action.");
  return true;
}
