import { useEffect, useState } from "react";
import { formatMicros } from "../core/ledger";
import type { Services } from "./services";

export interface Budget {
  wallet: string;
  spentToday: string;
  dailyCap: string;
  /** Today's spend as the spend guard counts it. Undefined while loading, null if it could not be read. */
  committedMicros?: number | null;
}

/** Wallet balance (free GET), today's committed spend and the daily cap, for the Confirm screen. */
export function useBudget(services: Services): Budget {
  const capText = services.dailyCapMicros > 0 ? formatMicros(services.dailyCapMicros) : "Not set, paid runs are off";
  const [budget, setBudget] = useState<Budget>({ wallet: "Loading…", spentToday: "Loading…", dailyCap: capText });
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    // The same number the spend guard checks: reported charges, unreported caps and open holds.
    services.ledger
      .committedToday()
      .then(
        (micros) => live && setBudget((b) => ({ ...b, spentToday: formatMicros(micros), committedMicros: micros })),
      )
      .catch(() => live && setBudget((b) => ({ ...b, spentToday: "Unavailable", committedMicros: null })));
    services.client
      .walletBalance({ signal: controller.signal })
      .then(({ balance, held }) => {
        const toMicros = (usd: number) => Math.round(usd * 1_000_000);
        const text =
          formatMicros(toMicros(balance.value)) +
          (held.value > 0 ? ` (${formatMicros(toMicros(held.value))} held)` : "");
        if (live) setBudget((b) => ({ ...b, wallet: text }));
      })
      .catch(() => live && setBudget((b) => ({ ...b, wallet: "Unavailable" })));
    return () => {
      live = false;
      controller.abort();
    };
  }, [services]);
  return budget;
}
