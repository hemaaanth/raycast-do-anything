import { Action, ActionPanel, Color, Detail, Icon, List, Toast, showToast, useNavigation } from "@raycast/api";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Receipt, ToolInput } from "../core/contracts";
import { ConfirmController, type ConfirmOutcome } from "./confirm";
import { ConfirmView, confirmMarkdown } from "./ConfirmView";
import { DailyLimitView } from "./DailyLimitView";
import { overDailyLimit, runFailure } from "./errors";
import { planRun, type RunPlan } from "./plan";
import { ReceiptView } from "./ReceiptView";
import type { Services } from "./services";
import { WalletEmptyView } from "./SetupView";
import { receiptToast } from "./pump";
import { WorkingActions, WorkingList, settleToast } from "./SessionView";
import { runLabel, runRow, runningTitle, toastPrice } from "./tools";
import { useBudget } from "./useBudget";

interface Props {
  services: Services;
  provider: string;
  endpoint: string;
  input: ToolInput;
}

/** Confirm + exact price for a Run action inside an answer. One screen, one idempotency key, one run. */
export function RunToolScreen({ services, provider, endpoint, input }: Props) {
  const { pop } = useNavigation();
  const [plan, setPlan] = useState<RunPlan>();
  const [running, setRunning] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [noFunds, setNoFunds] = useState(false);
  const budget = useBudget(services);
  const controller = useRef<ConfirmController>(undefined);
  // The confirm() promise can settle after the user leaves this screen. Never set state then.
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  useEffect(() => {
    const abort = new AbortController();
    services.client
      .inspect(provider, endpoint, { signal: abort.signal })
      .then((tool) => planRun(tool, input, services.owner))
      .then((result) => {
        if (abort.signal.aborted) return;
        setPlan(result);
        if (result.ok)
          controller.current = new ConfirmController(services.execute, {
            query: { tool: provider + endpoint, args: input },
            maxCostMicros: result.price.maxCostMicros,
            maxResults: result.price.kind === "estimate" ? result.price.maxResults : undefined,
          });
      })
      .catch((error) => {
        if (abort.signal.aborted) return;
        const failure = runFailure(error);
        setPlan({
          ok: false,
          title: "Could not read this tool",
          reason: failure.kind === "no-funds" ? "Your Monid wallet needs funds." : failure.message,
        });
      });
    return () => {
      abort.abort();
      controller.current?.cancel();
    };
  }, [services, provider, endpoint, input]);

  const doneActions = useMemo(() => <Action title="Done" icon={Icon.Check} onAction={pop} />, [pop]);

  if (noFunds) return <WalletEmptyView />;
  if (receipt) return <ReceiptView receipt={receipt} actions={doneActions} />;
  if (!plan)
    return (
      <List isLoading navigationTitle="Checking Price…">
        <List.EmptyView icon={Icon.Coins} title="Checking the price with Monid" />
      </List>
    );
  if (!plan.ok)
    return (
      <List navigationTitle="Cannot Run">
        <List.EmptyView
          icon={{ source: Icon.XMarkCircle, tintColor: Color.Red }}
          title={plan.title}
          description={plan.reason + " Nothing was run."}
          actions={
            <ActionPanel>
              <Action title="Go Back" icon={Icon.ArrowLeft} onAction={pop} />
            </ActionPanel>
          }
        />
      </List>
    );

  // Same pre-check as the agent Confirm: the ledger's committed total plus this run's cap.
  if (!running && budget.committedMicros === undefined) return <List isLoading navigationTitle="Checking Price…" />;
  if (
    !running &&
    budget.committedMicros != null &&
    overDailyLimit(budget.committedMicros, plan.price.maxCostMicros, services.dailyCapMicros)
  )
    return <DailyLimitView services={services} committedMicros={budget.committedMicros} onCancel={pop} />;

  const ready = plan;
  function confirm() {
    const current = controller.current;
    if (!current || current.running) return;
    // confirm() marks the controller running before its first await, so a second ↵ is "busy" and runs nothing.
    const outcome = current.confirm();
    setRunning(true);
    const toast = showToast({
      style: Toast.Style.Animated,
      title: runningTitle(ready.tool, ready.isSend),
      message: toastPrice(ready.price),
    });
    void Promise.all([outcome, toast]).then(([result, t]) => finish(result, t));
  }

  // The same toast ends the run: the charge from the receipt, or why it failed. The screen updates only while it is open.
  // "Show Receipt" on the toast opens the Receipts command once this screen is gone; while open, the screen shows it.
  function finish(outcome: ConfirmOutcome, toast: Toast) {
    if (outcome.status === "busy") return;
    const open = mounted.current;
    if (open) setRunning(false);
    const shown = () => mounted.current;
    if (outcome.status === "ran") {
      const r = outcome.result.receipt;
      settleToast(toast, r ? receiptToast(r) : { style: "success", title: "Done" }, shown);
      if (!open) return;
      if (r) setReceipt(r);
      else pop();
      return;
    }
    if (outcome.status !== "failed") {
      void toast.hide();
      return;
    }
    const failure = runFailure(outcome.error);
    toast.style = Toast.Style.Failure;
    toast.message = undefined;
    if (failure.kind === "no-funds") {
      toast.title = "Wallet empty";
      if (open) setNoFunds(true);
    } else if (failure.kind === "receipt") {
      settleToast(toast, { style: "failure", title: failure.message, receipt: failure.receipt }, shown);
      if (open) setReceipt(failure.receipt);
    } else {
      toast.title = failure.title;
      toast.message = failure.message;
    }
  }

  // After ↵ the run is at Monid. Show it in flight, icon first, the same way the agent's Working list does.
  if (running)
    return (
      <WorkingList
        request={runLabel(plan).title}
        rows={[runRow({ id: "run", tool: plan.tool, input: plan.input, isSend: plan.isSend }, "active")]}
        approvedPaid={plan.price.maxCostMicros > 0}
        actions={
          <WorkingActions
            approved
            inspect={<Detail navigationTitle="Approved Run" markdown={confirmMarkdown(plan)} />}
            onClose={pop}
          />
        }
      />
    );

  return (
    <ConfirmView
      tool={plan.tool}
      input={plan.input}
      price={plan.price}
      isSend={plan.isSend}
      recipient={plan.recipient}
      budget={budget}
      onConfirm={confirm}
      onCancel={pop}
    />
  );
}
