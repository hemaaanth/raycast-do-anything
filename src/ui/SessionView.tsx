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
import type { Receipt } from "../core/contracts";
import { formatMicros } from "../core/ledger";
import { AnswerView } from "./AnswerView";
import { ConfirmView } from "./ConfirmView";
import { OwnerSetupView } from "./OwnerSetupView";
import { OwnerEmailSetupView } from "./OwnerEmailSetupView";
import { isAgentMailSend } from "./plan";
import { ReceiptView } from "./ReceiptView";
import type { Services } from "./services";
import { sessionView, type AskEvent, type ConfirmEvent, type StepEvent } from "./session";
import { WalletEmptyView } from "./SetupView";
import { useAgentSession } from "./useAgentSession";
import { useBudget } from "./useBudget";
import { priceBlock, resultNoun, truncate } from "./wording";

interface Props {
  services: Services;
  request: AgentRequest;
  replay: boolean;
}

const noFunds = new Set(["NO_FUNDS", "WALLET_INSUFFICIENT_FUNDS"]);
const setupCodes = new Set(["NO_LLM", "NoLLMError", "BAD_KEY"]);

/** One agent turn: steps while it works, then Confirm, Ask, Answer or Receipt. */
export function SessionView({ services, request, replay: replayPref }: Props) {
  const { pop, push } = useNavigation();
  const { state, decide, answer, cancel } = useAgentSession(services, request);
  const view = sessionView(state);
  const replay = replayPref || state.replay;
  const toasted = useRef(false);

  // After a confirmed run, the answer opens with a toast that leads to the receipt.
  const confirmReceipt = state.confirm && state.receipts.find((r) => r.at > state.confirm!.at);
  useEffect(() => {
    if (view.screen !== "answer" || !confirmReceipt || toasted.current) return;
    toasted.current = true;
    void showToast({
      style: Toast.Style.Success,
      title: (replay ? "Replay · " : "") + chargeToast(confirmReceipt),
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
          replay={replay}
          onConfirm={() => decide(view.event.id, true)}
          onCancel={() => {
            decide(view.event.id, false);
            pop();
          }}
        />
      );
    case "ask":
      return <AskUserForm event={view.event} replay={replay} onSubmit={(values) => answer(view.event.id, values)} />;
    case "answer":
      if (!state.program) break;
      return (
        <AnswerView
          services={services}
          request={request.request}
          programText={state.program.text}
          tools={state.program.tools}
          seed={state.program.seed}
          replay={replay}
          history={request.history}
          receipts={state.receipts}
        />
      );
    case "receipt":
      return <ReceiptView receipt={view.receipt} actions={<Action title="Done" icon={Icon.Check} onAction={pop} />} />;
    case "error":
      if (noFunds.has(view.code)) return <WalletEmptyView />;
      // Email needs a one-time setup. Show it in place; "Send Email Now" runs this request again.
      if (view.code === "OWNER_EMAIL_SETUP")
        return <OwnerEmailSetupView services={services} request={request} replay={replay} />;
      return (
        <List navigationTitle={replay ? "Replay · Do Anything" : "Do Anything"}>
          <List.EmptyView
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
            title={errorTitle(view.code)}
            description={view.message}
            actions={
              <ActionPanel>
                {setupCodes.has(view.code) ? (
                  <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
                ) : view.code === "OWNER_IMESSAGE_SETUP" ? (
                  <Action.Push
                    title="Connect Messages"
                    icon={Icon.Message}
                    target={<OwnerSetupView services={services} />}
                  />
                ) : (
                  <Action.Push
                    title="Try Again"
                    icon={Icon.ArrowClockwise}
                    target={<SessionView services={services} request={request} replay={replayPref} />}
                  />
                )}
                {setupCodes.has(view.code) ? null : (
                  <Action.CopyToClipboard title="Copy Error" content={`${view.code}: ${view.message}`} />
                )}
              </ActionPanel>
            }
          />
        </List>
      );
    case "declined":
      return (
        <List navigationTitle="Cancelled">
          <List.EmptyView icon={Icon.XMarkCircle} title="Cancelled" description="Nothing was run." />
        </List>
      );
  }

  return (
    <WorkingList
      request={request.request}
      steps={state.steps}
      replay={replay}
      onCancel={() => {
        cancel();
        pop();
      }}
    />
  );
}

/** Show a charge only when Monid reported one. */
export function chargeToast(receipt: Pick<Receipt, "reportedCostMicros">) {
  return receipt.reportedCostMicros === null
    ? "Done. Monid did not report a charge"
    : "Charged " + formatMicros(receipt.reportedCostMicros);
}

export function errorTitle(code: string) {
  switch (code) {
    case "NO_LLM":
    case "NoLLMError":
      return "Choose an AI provider";
    case "OWNER_IMESSAGE_SETUP":
      return "Connect your iMessage first";
    case "OWNER_EMAIL_SETUP":
      return "Set up email first";
    case "TIMEOUT":
      return "This took too long";
    case "RUN_LIMIT":
      return "Too many tool runs";
    case "DECLINED":
      return "Cancelled. Nothing was run.";
    case "UNSUPPORTED":
      return "No tool with a supported price";
    case "RATE_LIMIT":
      return "Monid is busy";
    case "BAD_KEY":
      return "Check your Monid API key";
    default:
      return "Could not finish this request";
  }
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

function WorkingList(props: { request: string; steps: StepEvent[]; replay: boolean; onCancel: () => void }) {
  const actions = (
    <ActionPanel>
      <Action title="Cancel" icon={Icon.XMarkCircle} onAction={props.onCancel} />
    </ActionPanel>
  );
  return (
    <List
      isLoading
      navigationTitle={props.replay ? "Replay · Working" : "Working"}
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
              accessories={props.replay ? [{ tag: { value: "Replay", color: Color.Purple } }] : undefined}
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
  replay: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { event, replay } = props;
  const budget = useBudget(props.services, replay);
  const price = priceBlock(event.classification, event.maxResults ?? 1, event.tool.price?.type, resultNoun(event.tool));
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
  if (!replay && event.maxCostMicros > props.services.dailyCapMicros)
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
  return (
    <ConfirmView
      tool={event.tool}
      input={event.input}
      price={price}
      isSend={event.isSend}
      recipient={event.recipient ?? (isAgentMailSend(event.tool) ? props.services.owner.ownerEmail : undefined)}
      replay={replay}
      running={props.running}
      budget={budget}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    />
  );
}

/** The agent needs a few details before it can continue. */
function AskUserForm(props: { event: AskEvent; replay: boolean; onSubmit: (values: Record<string, string>) => void }) {
  const { event } = props;
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <Form
      navigationTitle={props.replay ? "Replay · A Few Details" : "A Few Details"}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Continue"
            icon={Icon.ArrowRight}
            onSubmit={(values: Record<string, string>) => {
              const missing = Object.fromEntries(
                event.fields
                  .filter((field) => field.required && !values[field.id]?.trim())
                  .map((field) => [field.id, "Required"]),
              );
              setErrors(missing);
              if (Object.keys(missing).length) return;
              props.onSubmit(
                Object.fromEntries(event.fields.map((field) => [field.id, values[field.id]?.trim() ?? ""])),
              );
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description text={event.question} />
      {event.fields.map((field) => (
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
