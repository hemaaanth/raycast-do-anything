// Decide what the Confirm screen may offer for a run_tool intent. Pure.
import { classifyPrice, type ToolDescriptor, type ToolInput } from "../core/contracts";
import { assertSendPolicy, ownerIdentity, type Owner } from "../core/ledger";
import { priceFor, resultLimit, resultNoun, type PriceBlock } from "./wording";

export type RunPlan =
  | {
      ok: true;
      tool: ToolDescriptor;
      input: ToolInput;
      price: Exclude<PriceBlock, { kind: "unsupported" }>;
      isSend: boolean;
      recipient?: string;
    }
  | { ok: false; title: string; reason: string };

const ownerOnly = "This action can only reach you";

/** Mirrors the core runner's checks so a refused run never reaches the Confirm action. */
export function planRun(tool: ToolDescriptor, input: ToolInput, owner: Owner): RunPlan {
  const price = priceFor(tool.price, resultLimit(input), resultNoun(tool));
  if (price.kind === "unsupported") return { ok: false, title: price.title, reason: price.detail };
  if (tool.provider === "photon" && ["/assignments/create", "/users/create", "/spaces/create"].includes(tool.endpoint))
    return {
      ok: false,
      title: "Use iMessage Setup",
      reason: "Connect your own number from the iMessage setup screen.",
    };
  if (tool.provider === "photon" && tool.endpoint === "/messages/send") {
    const kind = classifyPrice(tool.price);
    if (kind.kind !== "exact" || kind.amountMicros !== 0)
      return { ok: false, title: "iMessage Unavailable", reason: "iMessage runs only when Monid reports a free call." };
    const recipient = owner.ownerPhone?.trim() || owner.ownerEmail?.trim();
    if (!recipient) return { ok: false, title: ownerOnly, reason: "Set your phone or email in preferences first." };
    // Core fills the verified owner space; the UI only shows who receives it.
    return { ok: true, tool, input, price, isSend: true, recipient };
  }
  let isSend: boolean;
  try {
    isSend = assertSendPolicy(tool, input, owner);
  } catch (error) {
    return { ok: false, title: ownerOnly, reason: (error as Error).message };
  }
  const body = (input.body && typeof input.body === "object" ? input.body : input) as ToolInput;
  const recipient = ownerIdentity(body.to, owner) ?? ownerIdentity(body.handle, owner);
  return { ok: true, tool, input, price, isSend, recipient };
}
