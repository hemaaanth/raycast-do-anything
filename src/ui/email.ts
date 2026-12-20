// Pure rules and words for the one-time email setup screen.
import { InboxPendingError, type OwnerEmailState, type OwnerInboxResult } from "../core/monid/agentmail";
import { dailyLimitCopy, overDailyLimit } from "./errors";
import { priceBlock, type PriceBlock } from "./wording";

export type InboxPlan =
  { ok: true; price: Extract<PriceBlock, { kind: "exact" }> } | { ok: false; title: string; reason: string };

/** The inbox is a one-time paid step. Only an exact Monid price within the daily limit can be confirmed. */
export function inboxPlan(
  state: Extract<OwnerEmailState, { status: "needs_inbox" }>,
  dailyCapMicros: number,
  committedMicros?: number | null,
): InboxPlan {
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
  if (committedMicros != null && overDailyLimit(committedMicros, price.maxCostMicros, dailyCapMicros))
    return { ok: false, title: "Daily Spend Limit Reached", reason: dailyLimitCopy(committedMicros, dailyCapMicros) };
  return { ok: true, price };
}

/**
 * Core reports an unfinished inbox purchase as the "pending_inbox" state, or throws
 * InboxPendingError. Both show the same screen, so the copy comes from the core error.
 */
export const inboxPendingCopy = new InboxPendingError().message;

export function isInboxPending(error: unknown) {
  return error instanceof InboxPendingError;
}

/** The heading of the inbox step. The price comes from Monid's inspect response. */
export function inboxSetupTitle(price: Extract<PriceBlock, { kind: "exact" }>) {
  return `One-Time Setup: Create Your Email Inbox (${price.short})`;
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
