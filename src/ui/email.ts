// Pure rules and words for the one-time email setup screen.
import type { OwnerEmailState, OwnerInboxResult } from "../core/monid/agentmail";
import { priceBlock, type PriceBlock } from "./wording";

export type InboxPlan =
  { ok: true; price: Extract<PriceBlock, { kind: "exact" }> } | { ok: false; title: string; reason: string };

/** The inbox is a one-time paid step. Only an exact Monid price within the daily limit can be confirmed. */
export function inboxPlan(
  state: Extract<OwnerEmailState, { status: "needs_inbox" }>,
  dailyCapMicros: number,
  replay: boolean,
): InboxPlan {
  if (replay)
    return {
      ok: false,
      title: "Email setup needs a live run",
      reason: "Replay never spends money. Choose a live AI provider, then set up email.",
    };
  const price = priceBlock(state.price);
  if (price.kind !== "exact")
    return {
      ok: false,
      title: "Inbox price not confirmed",
      reason: "Monid did not report an exact price for the inbox, so Do Anything will not create one.",
    };
  if (price.maxCostMicros > dailyCapMicros)
    return {
      ok: false,
      title: "Raise your daily spend limit",
      reason:
        dailyCapMicros > 0
          ? `The inbox costs ${price.short}, more than your daily limit. Nothing was run.`
          : `The inbox costs ${price.short}. Paid runs are off until you set a daily spend limit. Nothing was run.`,
    };
  return { ok: true, price };
}

/** Words for the screen after the inbox step. A missing receipt means nothing was paid. */
export function inboxDoneCopy(result: OwnerInboxResult) {
  return result.receipt
    ? { title: "Inbox created", description: `Email now comes to you from ${result.state.inboxId}.` }
    : {
        title: "No charge. Inbox already existed.",
        description: `Email comes to you from ${result.state.inboxId}.`,
      };
}
