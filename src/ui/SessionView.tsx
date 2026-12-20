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
  const toasted = useRef(false);

  // After a confirmed run, the answer opens with a toast that leads to the receipt.
  const confirmReceipt = state.confirm && state.receipts.find((r) => r.at > state.confirm!.at);
  useEffect(() => {
    if (view.screen !== "answer" || !confirmReceipt || toasted.current) return;
    toasted.current = true;
    void showToast({
      style: Toast.Style.Success,
      title: chargeToast(confirmReceipt),
      primaryAction: { title: "Show Receipt", onAction: () => push(<ReceiptView receipt={confirmReceipt} />) },
    });
  }, [view.screen, confirmReceipt]);

  switch (view.screen) {
    case "confirm":
      return (
        <AgentConfirm
          services={services}
          event={view.event}
          running={view.running}
          onConfirm={() => decide(view.event.id, true)}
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
      steps={state.steps}
      onCancel={() => {
        cancel();
        pop();
      }}
    />
  );
}

/** Show a charge only when Monid reported one. */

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

function WorkingList(props: { request: string; steps: StepEvent[]; onCancel: () => void }) {
  const actions = (
    <ActionPanel>
      <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />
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
      {props.steps.length === 0 ? (
        <List.EmptyView
          icon={Icon.Stars}
          title="Planning"
          description={truncate(props.request, 120)}
          actions={actions}
        />
      ) : (
        <List.Section title={truncate(props.request, 80)}>
          {props.steps.map((step) => (
            <List.Item
              key={step.id}
              icon={stepIcon(step.status)}
              title={step.label}
              subtitle={step.detail}
              actions={actions}
            />
          ))}
        </List.Section>
      )}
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
  running: boolean;
  onConfirm: () => void;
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
  // Once approved, this run's own hold is in the total, so the check runs only before approval.
  if (!props.running && budget.committedMicros === undefined)
    return <List isLoading navigationTitle="Confirm and Run" />;
  if (
    !props.running &&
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
      running={props.running}
      budget={budget}
      onConfirm={props.onConfirm}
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
