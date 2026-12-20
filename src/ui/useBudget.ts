import { useEffect, useState } from "react";
import { formatMicros } from "../core/ledger";
import type { Services } from "./services";

export interface Budget {
  wallet: string;
  spentToday: string;
  dailyCap: string;
}

/** Wallet balance (free GET), today's reported spend and the daily cap, for the Confirm screen. */
export function useBudget(services: Services, replay: boolean): Budget {
  const capText = services.dailyCapMicros > 0 ? formatMicros(services.dailyCapMicros) : "Not set, paid runs are off";
  const [budget, setBudget] = useState<Budget>({ wallet: "Loading…", spentToday: "Loading…", dailyCap: capText });
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    services.ledger
      .totalToday()
      .then((micros) => live && setBudget((b) => ({ ...b, spentToday: formatMicros(micros) })))
      .catch(() => live && setBudget((b) => ({ ...b, spentToday: "Unavailable" })));
    if (replay) setBudget((b) => ({ ...b, wallet: "Not used in Replay" }));
    else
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
  }, [services, replay]);
  return budget;
}
