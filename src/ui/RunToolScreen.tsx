import { Action, ActionPanel, Color, Icon, List, Toast, showToast, useNavigation } from "@raycast/api";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Receipt, ToolInput } from "../core/contracts";
import { chargeToast } from "./wording";
import { ConfirmController } from "./confirm";
import { ConfirmView } from "./ConfirmView";
import { DailyLimitView } from "./DailyLimitView";
import { overDailyLimit, runFailure } from "./errors";
import { planRun, type RunPlan } from "./plan";
import { ReceiptView } from "./ReceiptView";
import type { Services } from "./services";
import { WalletEmptyView } from "./SetupView";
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
  if (!running && budget.committedMicros === undefined)
    return <List isLoading navigationTitle="Checking Price…" />;
  if (
    !running &&
    budget.committedMicros != null &&
    overDailyLimit(budget.committedMicros, plan.price.maxCostMicros, services.dailyCapMicros)
  )
    return <DailyLimitView services={services} committedMicros={budget.committedMicros} onCancel={pop} />;

  async function confirm() {
    const current = controller.current;
    if (!current || current.running) return;
    setRunning(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Running…" });
    const outcome = await current.confirm();
    if (!mounted.current) return;
    setRunning(false);
    if (outcome.status === "ran") {
      const r = outcome.result.receipt;
      toast.style = Toast.Style.Success;
      toast.title = r ? chargeToast(r) : "Done";
      if (r) setReceipt(r);
      else pop();
      return;
    }
    if (outcome.status !== "failed") {
      toast.hide();
      return;
    }
    const failure = runFailure(outcome.error);
    toast.style = Toast.Style.Failure;
    if (failure.kind === "no-funds") {
      toast.title = "Wallet empty";
      setNoFunds(true);
    } else if (failure.kind === "receipt") {
      toast.title = failure.message;
      setReceipt(failure.receipt);
    } else {
      toast.title = failure.title;
      toast.message = failure.message;
    }
  }

  return (
    <ConfirmView
      tool={plan.tool}
      input={plan.input}
      price={plan.price}
      isSend={plan.isSend}
      recipient={plan.recipient}
      running={running}
      budget={budget}
      onConfirm={confirm}
      onCancel={pop}
    />
  );
}
