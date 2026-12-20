import { usdMicros, type Receipt } from "../contracts";
import type { SpendGuard } from "../ledger";
import { isPending, MonidClient, MonidError, type MonidRun, type RunRequest } from "./client";

export function receiptFor(run: MonidRun, maxCostMicros: number, startedAt: number): Receipt {
  const reported = run.billing?.reportedCost;
  // The poll endpoint may report only cost, in dollars, even for a billed run.
  const reportedCostMicros =
    reported == null
      ? usdMicros(run.cost)
      : reported?.currency === "USD" &&
          reported.unit === "MICRO_DOLLAR" &&
          Number.isSafeInteger(reported.value) &&
          reported.value >= 0
        ? reported.value
        : null;
  return {
    runId: run.runId,
    provider: run.provider,
    endpoint: run.endpoint,
    status: run.status,
    reportedCostMicros: isPending(run) ? null : reportedCostMicros,
    costSource: isPending(run) || reportedCostMicros === null ? null : reported ? "billing.reportedCost" : "cost",
    maxCostMicros,
    startedAt,
    finishedAt: Date.now(),
    source: "live",
    resources: run.resources,
  };
}

export async function runReserved(
  client: MonidClient,
  guard: SpendGuard,
  reservation: Awaited<ReturnType<SpendGuard["check"]>>,
  request: RunRequest,
  options: { signal?: AbortSignal; timeoutMs?: number },
) {
  const { maxCostMicros } = request;
  let run: MonidRun;
  let pending: Receipt | undefined;
  try {
    run = await client.run(request, {
      ...options,
      onPending: async (accepted) => {
        pending = receiptFor(accepted, maxCostMicros, reservation.startedAt);
        await guard.recordPending(reservation, pending);
      },
    });
  } catch (error) {
    if (error instanceof MonidError && error.run) {
      error.receipt = receiptFor(error.run, maxCostMicros, reservation.startedAt);
      await guard.settle(reservation, error.receipt);
    } else if (error instanceof MonidError && pending) {
      error.receipt = pending;
    } else if (error instanceof MonidError && error.rejectedPost) {
      await guard.settle(reservation);
    }
    // A lost response is not proof the run failed. Retain its hold for an idempotent retry.
    throw error;
  }
  const receipt = receiptFor(run, maxCostMicros, reservation.startedAt);
  await guard.settle(reservation, receipt);
  return { run, receipt };
}
