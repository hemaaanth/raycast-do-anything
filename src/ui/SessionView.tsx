import {
  Action,
  ActionPanel,
  Color,
  Form,
  Icon,
  List,
  Toast,
  openExtensionPreferences,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import type { AgentRequest } from "../agent/types";
import { formatMicros } from "../core/ledger";
import { AnswerView } from "./AnswerView";
import { ConfirmView } from "./ConfirmView";
import { OwnerSetupView } from "./OwnerSetupView";
import { DailyLimitView } from "./DailyLimitView";
import { errorAction, errorMessage, errorTitle, overDailyLimit } from "./errors";
import { OwnerEmailSetupView } from "./OwnerEmailSetupView";
import { isAgentMailSend } from "./plan";
import { ReceiptView } from "./ReceiptView";
import type { Services } from "./services";
import { askFields, sessionView, type AskEvent, type ConfirmEvent, type StepEvent } from "./session";
import { WalletEmptyView } from "./SetupView";
import { useAgentSession } from "./useAgentSession";
import { receiptFailed, runningTitle, workingRows, type WorkRow } from "./tools";
import { useBudget } from "./useBudget";
import { chargeToast, isEmailSend, priceBlock, resultNoun, truncate } from "./wording";

interface Props {
  services: Services;
  request: AgentRequest;
}

/** One agent turn: steps while it works, then Confirm, Ask, Answer or Receipt. */
export function SessionView({ services, request }: Props) {
  const { pop, push } = useNavigation();
  const { state, decide, answer, cancel } = useAgentSession(services, request);
  const view = sessionView(state);
  // One toast per approved run. It starts the moment ↵ is pressed and ends on the receipt, an error or the end.
  const run = useRef<{ id: string; toast: Promise<Toast>; settled: boolean }>(undefined);

  const approve = (event: ConfirmEvent, priceShort: string) => {
    if (run.current?.id === event.id) return;
    decide(event.id, true);
    run.current = {
      id: event.id,
      settled: false,
      toast: showToast({
        style: Toast.Style.Animated,
        title: runningTitle(event.tool, event.isSend),
        message: priceShort,
      }),
    };
  };

  const confirmReceipt = state.confirm && state.receipts.find((r) => r.at > state.confirm!.at);
  useEffect(() => {
    const current = run.current;
    if (!current || current.settled) return;
    const receipt = state.confirm?.id === current.id ? confirmReceipt : undefined;
    const error = state.error;
    if (!receipt && !error && !state.done && !state.cancelled) return;
    current.settled = true;
    void current.toast.then((t) => {
      if (receipt) {
        // The charge text comes only from the receipt.
        t.style = receiptFailed(receipt) ? Toast.Style.Failure : Toast.Style.Success;
        t.title = chargeToast(receipt);
        t.message = undefined;
        t.primaryAction = { title: "Show Receipt", onAction: () => push(<ReceiptView receipt={receipt} />) };
      } else if (error) {
        t.style = Toast.Style.Failure;
        t.title = errorTitle(error.code);
        t.message = undefined;
      } else void t.hide();
    });
  }, [confirmReceipt, state.error, state.done, state.cancelled]);
  // Never leave a spinning toast behind when the screen closes.
  useEffect(
    () => () => {
      if (run.current && !run.current.settled) void run.current.toast.then((t) => t.hide());
    },
    [],
  );

  switch (view.screen) {
    case "confirm":
      return (
        <AgentConfirm
          services={services}
          event={view.event}
          onConfirm={(priceShort) => approve(view.event, priceShort)}
          onCancel={() => {
            decide(view.event.id, false);
            pop();
          }}
        />
      );
    case "ask":
      return <AskUserForm event={view.event} onSubmit={(values) => answer(view.event.id, values)} />;
    case "answer":
      if (!state.program) break;
      return (
        <AnswerView
          services={services}
          request={request.request}
          programText={state.program.text}
          tools={state.program.tools}
          seed={state.program.seed}
          history={request.history}
          receipts={state.receipts}
        />
      );
    case "receipt":
      return <ReceiptView receipt={view.receipt} actions={<Action title="Done" icon={Icon.Check} onAction={pop} />} />;
    case "error":
      if (errorAction(view.code) === "wallet") return <WalletEmptyView />;
      if (view.code === "DAILY_LIMIT") return <DailyLimitView services={services} onCancel={pop} />;
      // Email needs a one-time setup. Show it in place; "Send Email Now" runs this request again.
      if (errorAction(view.code) === "email") return <OwnerEmailSetupView services={services} request={request} />;
      return (
        <List navigationTitle="Do Anything">
          <List.EmptyView
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
            title={errorTitle(view.code)}
            description={errorMessage(view.code, view.message)}
            actions={
              <ActionPanel>
                {errorAction(view.code) === "preferences" ? (
                  <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
                ) : errorAction(view.code) === "imessage" ? (
                  <Action.Push
                    title="Connect Messages"
                    icon={Icon.Message}
                    target={<OwnerSetupView services={services} />}
                  />
                ) : (
                  <Action.Push
                    title="Try Again"
                    icon={Icon.ArrowClockwise}
                    target={<SessionView services={services} request={request} />}
                  />
                )}
                {errorAction(view.code) === "preferences" ? null : (
                  <Action.CopyToClipboard title="Copy Error" content={`${view.code}: ${view.message}`} />
                )}
              </ActionPanel>
            }
          />
        </List>
      );
  }

  return (
    <WorkingList
      request={request.request}
      rows={workingRows(state)}
      // Once a paid run is approved it is at Monid. Closing stops the agent, not the charge.
      approvedPaid={
        !!state.confirm && state.confirm.decision === "approved" && state.confirm.maxCostMicros > 0 && !confirmReceipt
      }
      onCancel={() => {
        cancel();
        pop();
      }}
    />
  );
}

export function stepIcon(status: StepEvent["status"]) {
  switch (status) {
    case "active":
      return { source: Icon.CircleProgress50, tintColor: Color.Blue };
    case "done":
      return { source: Icon.CheckCircle, tintColor: Color.Green };
    case "failed":
      return { source: Icon.XMarkCircle, tintColor: Color.Red };
  }
}

const spinner = [Icon.CircleProgress25, Icon.CircleProgress50, Icon.CircleProgress75, Icon.CircleProgress100];

/** A quarter-turn every 300 ms while something is in flight. It shows motion, not a percentage. */
function useSpinner(active: boolean) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setFrame((current) => (current + 1) % spinner.length), 300);
    return () => clearInterval(timer);
  }, [active]);
  return spinner[frame];
}

/** Steps while the agent works. After an approved paid run, "Cancel" becomes "Close": the charge is already at Monid. */
export function WorkingList(props: { request: string; rows: WorkRow[]; approvedPaid: boolean; onCancel: () => void }) {
  const spin = useSpinner(props.rows.some((row) => row.active));
  const actions = (
    <ActionPanel>
      <Action title={props.approvedPaid ? "Close" : "Cancel"} icon={Icon.XMarkCircle} onAction={props.onCancel} />
    </ActionPanel>
  );
  return (
    <List
      isLoading
      navigationTitle="Working"
      searchBarPlaceholder={truncate(props.request, 80)}
      filtering={false}
      actions={actions}
    >
      <List.Section
        title={truncate(props.request, 80)}
        subtitle={props.approvedPaid ? "Approved · closing does not stop the charge" : undefined}
      >
        {props.rows.map((row) => (
          <List.Item
            key={row.id}
            icon={{ source: Icon[row.icon], tintColor: row.tint ? Color[row.tint] : undefined }}
            title={row.title}
            subtitle={row.subtitle}
            accessories={row.active ? [{ icon: { source: spin, tintColor: Color.SecondaryText } }] : []}
            actions={actions}
          />
        ))}
      </List.Section>
    </List>
  );
}

export function capCopy(priceMicros: number, capMicros: number) {
  return capMicros > 0
    ? `This run can cost up to ${formatMicros(priceMicros)}. Your daily limit is ${formatMicros(capMicros)}. Nothing was run.`
    : `This run can cost up to ${formatMicros(priceMicros)}. Paid runs are off until you set a daily spend limit. Nothing was run.`;
}

/** The agent asked to run something paid or a send. The agent owns the idempotency key. */
function AgentConfirm(props: {
  services: Services;
  event: ConfirmEvent;
  onConfirm: (priceShort: string) => void;
  onCancel: () => void;
}) {
  const { event } = props;
  const budget = useBudget(props.services);
  const price = priceBlock(
    event.classification,
    event.maxResults ?? 1,
    event.tool.price?.type,
    resultNoun(event.tool),
    isEmailSend(event.tool),
  );
  // Never show a price that differs from the cap the agent will send.
  if (price.kind === "unsupported" || price.maxCostMicros !== event.maxCostMicros)
    return (
      <List navigationTitle="Cannot Run">
        <List.EmptyView
          icon={{ source: Icon.XMarkCircle, tintColor: Color.Red }}
          title="The price did not match"
          description="Nothing was run. Ask again to get a fresh price."
          actions={
            <ActionPanel>
              <Action title="Go Back" icon={Icon.ArrowLeft} onAction={props.onCancel} />
            </ActionPanel>
          }
        />
      </List>
    );
  if (event.maxCostMicros > props.services.dailyCapMicros)
    return (
      <List navigationTitle="Daily Limit">
        <List.EmptyView
          icon={{ source: Icon.Gauge, tintColor: Color.Orange }}
          title="Raise your daily spend limit"
          description={capCopy(event.maxCostMicros, props.services.dailyCapMicros)}
          actions={
            <ActionPanel>
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
              <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />
            </ActionPanel>
          }
        />
      </List>
    );
  // The ledger's committed total is what the spend guard checks. Wait for it so Confirm never shows a run it will refuse.
  if (budget.committedMicros === undefined) return <List isLoading navigationTitle="Confirm" />;
  if (
    budget.committedMicros != null &&
    overDailyLimit(budget.committedMicros, event.maxCostMicros, props.services.dailyCapMicros)
  )
    return (
      <DailyLimitView services={props.services} committedMicros={budget.committedMicros} onCancel={props.onCancel} />
    );
  return (
    <ConfirmView
      tool={event.tool}
      input={event.input}
      price={price}
      isSend={event.isSend}
      recipient={event.recipient ?? (isAgentMailSend(event.tool) ? props.services.owner.ownerEmail : undefined)}
      budget={budget}
      onConfirm={() => props.onConfirm(price.short)}
      onCancel={props.onCancel}
    />
  );
}

/** The agent needs a few details before it can continue. */
function AskUserForm(props: { event: AskEvent; onSubmit: (values: Record<string, string>) => void }) {
  const { event } = props;
  const { shown, droppedRecipient } = askFields(event.fields);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <Form
      navigationTitle="A Few Details"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Continue"
            icon={Icon.ArrowRight}
            onSubmit={(values: Record<string, string>) => {
              const missing = Object.fromEntries(
                shown
                  .filter((field) => field.required && !values[field.id]?.trim())
                  .map((field) => [field.id, "Required"]),
              );
              setErrors(missing);
              if (Object.keys(missing).length) return;
              props.onSubmit(Object.fromEntries(shown.map((field) => [field.id, values[field.id]?.trim() ?? ""])));
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description text={event.question} />
      {droppedRecipient && <Form.Description title="Recipient" text="Sends only go to you." />}
      {shown.map((field) => (
        <Form.TextField
          key={field.id}
          id={field.id}
          title={field.label}
          placeholder={field.placeholder}
          error={errors[field.id]}
          onChange={() => setErrors((current) => ({ ...current, [field.id]: "" }))}
        />
      ))}
    </Form>
  );
}
